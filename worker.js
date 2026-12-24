import {DurableObject} from 'cloudflare:workers'

export class Room extends DurableObject {
  async alarm(){
    const r=await this.ctx.storage.get('pair')
    if(r && r.until<=Date.now())await this.ctx.storage.deleteAll()
  }
  async exchange({op,auth,data}){
    const db=this.ctx.storage
    const r=await db.get('pair')
    const live=r && r.until>Date.now()
    if(op==='create'){
      if(live)return {error:409}
      const until=Date.now()+180000
      await Promise.all([db.put('pair',{a:auth,first:data,until}),db.setAlarm(until)])
      return {ok:true}
    }
    if(!live)return {error:410}
    if(op==='join'&&!r.b){
      await db.put('pair',{...r,b:auth,second:data})
      return {data:r.first}
    }
    if(auth===r.a){
      if(op==='cancel'){await db.deleteAll();return {ok:true}}
      if(op==='share')return {data:r.second||''}
      if(op==='offer'&&r.second&&!r.offer){
        await db.put('pair',{...r,offer:data})
        return {ok:true}
      }
      if(op==='readAnswer'){
        if(!r.answer)return {data:''}
        await db.deleteAll()
        return {data:r.answer}
      }
    }
    if(auth===r.b){
      if(op==='readOffer')return {data:r.offer||''}
      if(op==='answer'&&r.offer&&!r.answer){
        await db.put('pair',{...r,answer:data})
        return {ok:true}
      }
    }
    return {error:403}
  }
}
export default {
  async fetch(req,env){
    const headers={'Access-Control-Allow-Origin':env.ORIGIN,'Cache-Control':'no-store'}
    const reply=(value,status=200)=>Response.json(value,{status,headers})
    if(req.headers.get('Origin')!==env.ORIGIN||req.method!=='POST'||new URL(req.url).pathname!=='/')return reply({},403)
    if(!(Number(req.headers.get('Content-Length'))>0&&Number(req.headers.get('Content-Length'))<26000))return reply({},413)
    const body=await req.json().catch(()=>null)
    if(!body||typeof body.room!=='string'||!/^\d{2}$/.test(body.room)||typeof body.auth!=='string'||!/^[a-f0-9-]{36}$/.test(body.auth))return reply({},400)
    const {op,data,room,auth}=body
    if(!['create','join','share','offer','answer','readOffer','readAnswer','cancel'].includes(op))return reply({},400)
    if(['create','join'].includes(op)){
      if(typeof data!=='string'||!/^[-_A-Za-z0-9+/]{44}$/.test(data))return reply({},400)
      if(!(await env.LIMIT.limit({key:req.headers.get('CF-Connecting-IP')||'local'})).success)return reply({},429)
    }
    if(['offer','answer'].includes(op)&&!(typeof data==='string'&&data.length<=24000&&/^[A-Za-z0-9_-]+$/.test(data)))return reply({},400)
    const result=await env.ROOMS.getByName(room).exchange({op,data,auth})
    return reply(result,result.error||200)
  }
}
