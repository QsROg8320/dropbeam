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
export async function pair(endpoint,pin,invite){
  const receiver=!!pin
  const auth=crypto.randomUUID()
  const deadline=Date.now()+180000
  const {instance}=await WebAssembly.instantiate(await (await fetch('./pake.wasm')).arrayBuffer(),{'./index_bg.js':spake})
  spake.init(instance.exports)
  let room,state,own,other,closed=false
  async function request(op,data){
    if(Date.now()>deadline||closed)throw Error('expired')
    const r=await fetch(endpoint,{method:'POST',body:JSON.stringify({op,auth,room,data}),cache:'no-store',
      keepalive:op==='cancel',signal:AbortSignal.timeout(9000)})
    if(r.status===409&&op==='create')return null
    if(!r.ok)throw Error('pair')
    const result=await r.json()
    if(op==='readAnswer'&&result.data)closed=true
    return result
  }
  async function wait(op){
    for(;;){
      const {data}=await request(op)
      if(data)return data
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
    state=spake.start('dropbeam/v3/'+room,pin)
    own=btoa(String.fromCharCode(...spake.msg(state)))
    const r=await request(receiver?'join':'create',own)
    if(r){other=r.data;break}
    state.free()
    if(i===5)throw Error('busy')
  }
  window.addEventListener('pagehide',cancel,{once:true})
  if(!receiver){
    invite(pin)
    other=await wait('share')
  }
  if(other===own||other.length!==44)throw Error('share')
  const shared=spake.finish(state,Uint8Array.from(atob(other),c=>c.charCodeAt(0)))
  if(shared.length!==32)throw Error('key')
  const root=await crypto.subtle.importKey('raw',shared,'HKDF',false,['deriveBits'])
  const raw=await crypto.subtle.deriveBits({name:'HKDF',hash:'SHA-256',salt:enc.encode('dropbeam-v3'),info:enc.encode('aes-gcm/'+room)},root,256)
  const key=await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt','decrypt'])
  const check=await crypto.subtle.deriveBits({name:'HKDF',hash:'SHA-256',salt:enc.encode('dropbeam-v3'),info:enc.encode('verify/'+room)},root,64)
  const verify=String(new DataView(check).getBigUint64(0)%1000000n).padStart(6,'0')
  return {key,room,request,wait,cancel,verify}
}
