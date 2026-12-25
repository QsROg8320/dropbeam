import {DurableObject} from 'cloudflare:workers'

const credential=/^[a-f0-9-]{36}$/
const batch=16
const maxPacket=15*1024+28
const maxBlocks=Math.ceil(256*1024/15)
const slots=Array.from({length:batch},(_,i)=>'part'+i)
export class Room extends DurableObject {
  async alarm(){
    const db=this.ctx.storage
    const r=await db.get('pair')
    if(r && r.until<=Date.now())await db.deleteAll()
    else if(r)await db.setAlarm(r.until)
  }

  async exchange({op,auth,data}){
    const db=this.ctx.storage
    const r=await db.get('pair')
    const live=r && r.until>Date.now()
    if(op==='create'){
      if(live)return {error:409}
      // An expired alarm may still be queued. Never inherit old packets.
      const until=Date.now()+180000
      await Promise.all([db.delete(['check','a','b',...slots]),db.put('pair',{a:auth,first:data,until}),db.setAlarm(until)])
      return {ok:true}
    }
    if(!live)return {error:410}
    if(op==='join'&&!r.b&&auth!==r.a){
      const until=Date.now()+1800000
      await Promise.all([db.put('pair',{a:r.a,b:auth,second:data,until}),db.setAlarm(until)])
      return {data:r.first}
    }
    if(auth===r.a){
      if(op==='cancel'){await db.deleteAll();return {ok:true}}
      if(op==='share')return {data:r.second||''}
    }
    return {error:403}
  }

  async packet(auth,n,bytes){
    const db=this.ctx.storage
    const r=await db.get('pair')
    if(!r?.b||r.until<=Date.now())return {status:410}
    const own=auth===r.a?'a':auth===r.b?'b':null
    if(!own)return {status:403}
    const side=bytes?own:(own==='a'?'b':'a')
    // A bounded ring allows out-of-order delivery within one group.
    // Every slot has its own sequence; duplicate POSTs never replace ciphertext.
    if(side==='a'&&n>=2){
      const index=(n-2)%batch
      const slot=slots[index]
      const next=r[slot]??(index+2)
      if(!bytes){
        if(n===next)return {status:204}
        if(n!==next-batch)return {status:409}
        return {status:200,data:await db.get(slot)}
      }
      if(n===next-batch)return {status:204}
      if(n!==next||n>maxBlocks+1||r.aNext!==2)return {status:409}
      if(bytes.byteLength<28||bytes.byteLength>maxPacket)return {status:413}
      r[slot]=n+batch
      await db.put({pair:r,[slot]:bytes})
      return {status:204}
    }
    // The sender can approve before the recipient has read the check.
    // The receiver acknowledges each verified group.
    const slot=side==='a'&&n===0?'check':side
    const next=r[side+'Next']||0
    if(!bytes){
      if(n===next)return {status:204}
      if(n>=next||slot!=='check'&&n!==next-1)return {status:409}
      return {status:200,data:await db.get(slot)}
    }
    if(n===next-1)return {status:204} // Lost response, never overwrite.
    if(n!==next||n>Math.ceil(maxBlocks/batch)+1)return {status:409}
    if(bytes.byteLength<28||bytes.byteLength>4096)return {status:413}
    r[side+'Next']=next+1
    await db.put({pair:r,[slot]:bytes})
    return {status:204}
  }
}

export default {
  async fetch(req,env){
    const headers={'Access-Control-Allow-Origin':env.ORIGIN,'Cache-Control':'no-store'}
    const reply=(value,status=200)=>Response.json(value,{status,headers})
    const path=new URL(req.url).pathname
    if(req.headers.get('Origin')!==env.ORIGIN||req.method!=='POST')return reply({},403)
    const length=Number(req.headers.get('Content-Length'))
    if(/^\/packet\/\d{2}$/.test(path)){
      if(!(length>=40&&length<=40+maxPacket))return reply({},413)
      const body=await req.arrayBuffer()
      const auth=new TextDecoder().decode(body.slice(0,36))
      if(!credential.test(auth))return reply({},400)
      const n=new DataView(body).getUint32(36)
      const result=await env.ROOMS.getByName(path.slice(-2)).packet(auth,n,length===40?null:body.slice(40))
      return new Response(result.data??null,{headers,status:result.status})
    }
    if(path!=='/'||!(length>0&&length<1024))return reply({},413)
    const body=await req.json().catch(()=>null)
    if(!body||typeof body.room!=='string'||!/^\d{2}$/.test(body.room)||typeof body.auth!=='string'||!credential.test(body.auth))return reply({},400)
    const {op,data,room,auth}=body
    if(!['create','join','share','cancel'].includes(op))return reply({},400)
    if(['create','join'].includes(op)){
      if(typeof data!=='string'||!/^[-_A-Za-z0-9+/]{44}$/.test(data))return reply({},400)
      if(!(await env.LIMIT.limit({key:req.headers.get('CF-Connecting-IP')||'local'})).success)return reply({},429)
    }
    const result=await env.ROOMS.getByName(room).exchange({op,data,auth})
    return reply(result,result.error||200)
  }
}
