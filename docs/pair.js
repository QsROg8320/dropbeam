import * as spake from './pake.js'
const enc=new TextEncoder()
const randomDigits=n=>{
  let digits=''
  while(digits.length<n){
    const x=crypto.getRandomValues(new Uint8Array(1))[0]
    if(x<250)digits+=x%10
  }
  return digits
}
export async function pair(endpoint,pin,invite,stage,log){
  const receiver=!!pin
  stage('CRYPTO')
  const auth=crypto.randomUUID()
  const deadline=Date.now()+180000
  stage('WASM_LOAD')
  let binary
  for(let attempt=0;attempt<3;attempt++){
    try{
      const response=await fetch(attempt?'./pake.wasm?retry='+attempt:'./pake.wasm',{cache:attempt?'reload':'default'})
      if(!response.ok)throw Object.assign(Error(),{http:response.status})
      binary=await response.arrayBuffer()
      if(WebAssembly.validate(binary)||attempt===2)break
    }catch(error){
      if(attempt===2||error.http&&error.http<500)throw error
    }
    log('RETRY','WASM '+(attempt+1),true)
  }
  stage('WASM')
  const {instance}=await WebAssembly.instantiate(binary,{'./index_bg.js':spake})
  spake.init(instance.exports)
  let room,state,own,other,closed=false
  async function request(op,data){
    if((op!=='cancel'&&Date.now()>deadline)||closed)throw Error('expired')
    if(op!=='cancel')stage('SIGNAL_NETWORK',op)
    const controller=new AbortController()
    const timeout=setTimeout(()=>controller.abort(),15000)
    let r
    try{
      r=await fetch(endpoint,{method:'POST',body:JSON.stringify({op,auth,room,data}),cache:'no-store',
        keepalive:op==='cancel',signal:controller.signal})
    }finally{clearTimeout(timeout)}
    if(!r.ok)log('HTTP',op+' '+r.status,true)
    if(r.status===409&&op==='create')return null
    if(!r.ok)throw Object.assign(Error(),{http:r.status})
    if(op!=='cancel')stage('SIGNAL_FORMAT',op)
    const result=await r.json()
    if(!result||(['create','cancel'].includes(op)?result.ok!==true:typeof result.data!=='string'))throw Error()
    if(result.ok||result.data)log('HTTP',op+' '+r.status+' OK')
    return result
  }
  async function wait(op){
    let polls=0
    for(;;){
      const {data}=await request(op)
      if(data)return data
      if(++polls===1||polls%10===0)log('POLL',op+' · ожидание, запросов '+polls)
      await new Promise(resolve=>setTimeout(resolve,op==='share'?1500:650))
    }
  }
  function cancel(){
    if(!closed&&!receiver)request('cancel').catch(()=>{})
    closed=true
  }
  for(let i=0;i<6;i++){
    if(!receiver){
      const alphabet='23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
      pin=randomDigits(2)+Array.from(crypto.getRandomValues(new Uint8Array(6)),n=>alphabet[n%32]).join('')
    }
    room=pin.slice(0,2)
    stage('SPAKE2')
    state=spake.start('dropbeam/v3/'+room,pin)
    own=btoa(String.fromCharCode(...spake.msg(state)))
    const r=await request(receiver?'join':'create',own)
    if(r){other=r.data;break}
    state.free()
    if(i===5){stage('BUSY');throw Error('busy')}
  }
  window.addEventListener('pagehide',cancel,{once:true})
  if(!receiver){
    invite(pin)
    other=await wait('share')
  }
  stage('KEY')
  if(other===own||other.length!==44)throw Error('share')
  const shared=spake.finish(state,Uint8Array.from(atob(other),c=>c.charCodeAt(0)))
  if(shared.length!==32)throw Error('key')
  const root=await crypto.subtle.importKey('raw',shared,'HKDF',false,['deriveBits'])
  const raw=await crypto.subtle.deriveBits({name:'HKDF',hash:'SHA-256',salt:enc.encode('dropbeam-v3'),info:enc.encode('aes-gcm/'+room)},root,256)
  const key=await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt','decrypt'])
  const check=await crypto.subtle.deriveBits({name:'HKDF',hash:'SHA-256',salt:enc.encode('dropbeam-v3'),info:enc.encode('verify/'+room)},root,64)
  const verify=String(new DataView(check).getBigUint64(0)%1000000n).padStart(6,'0')
  async function packet(n,data){
    // UUID and big-endian sequence stay in the POST body, never in URLs.
    const body=new Uint8Array(40+(data?.byteLength||0))
    body.set(enc.encode(auth))
    new DataView(body.buffer).setUint32(36,n)
    if(data)body.set(new Uint8Array(data),40)
    const label=(data?'send ':'read ')+n
    if(data&&body.length>4096&&(n===2||n%32===0))log('BLOCK',label+' bytes='+body.length)
    for(let attempt=0;!closed;attempt++){
      const start=performance.now()
      const controller=new AbortController()
      const timer=setTimeout(()=>controller.abort(),15000)
      try{
        const response=await fetch(endpoint+'packet/'+room,{
          method:'POST',body,cache:'no-store',redirect:'error',signal:controller.signal
        })
        if(response.status===204)return null
        if(!data&&response.status===200)return await response.arrayBuffer()
        throw Object.assign(Error(),{http:response.status})
      }catch(e){
        const terminal=closed||attempt>=2||e.http&&e.http<500
        log(terminal?'REQUEST_FAILED':'RETRY',label+' attempt='+(attempt+1)+' ms='+Math.round(performance.now()-start)+' '+(e.http||e.name),true)
        if(terminal)throw e
        await new Promise(resolve=>setTimeout(resolve,300*(attempt+1)))
      }finally{clearTimeout(timer)}
    }
    throw Error('closed')
  }
  return {key,room,cancel,verify,packet}
}
