import {DurableObject} from 'cloudflare:workers'

export class Room extends DurableObject {
  async fetch(req){
    // The opaque credentials were issued independently by the two browsers.
    // Never put them in a URL or forward them to the other participant.
    const protocols=(req.headers.get('Sec-WebSocket-Protocol')||'').split(',').map(x=>x.trim())
    const credential=protocols[1]
    if(protocols[0]!=='dropbeam-v1'||!credential)return new Response(null,{status:403})
    const db=this.ctx.storage
    const r=await db.get('pair')
    if(!r?.relay||!r.b||r.until<=Date.now())return new Response(null,{status:410})
    const role=credential===r.a?'a':credential===r.b?'b':null
    if(!role||this.links?.[role])return new Response(null,{status:403})
    const links=this.links??={ready:false}
    const [client,server]=Object.values(new WebSocketPair())
    server.binaryType='arraybuffer'
    server.accept()
    links[role]=server
    const other=role==='a'?'b':'a'
    let remaining=role==='a'?257*1048576:1048576
    let frames=1200
    server.addEventListener('message',({data})=>{
      if(this.links!==links)return
      if(!links.ready||!(data instanceof ArrayBuffer)||data.byteLength<28||
        data.byteLength>(role==='a'?262144+28:4096)||--frames<0||(remaining-=data.byteLength)<0){
        this.closeLinks(4003)
        return
      }
      try{links[other].send(data)}catch{this.closeLinks(4002)}
    })
    const close=()=>{if(this.links===links)this.closeLinks(1000)}
    server.addEventListener('close',close)
    server.addEventListener('error',close)
    if(links.a&&links.b){
      // Consume the one-time credentials. No file data is written to storage.
      await db.deleteAll()
      clearTimeout(links.timer)
      links.ready=true
      links.timer=setTimeout(()=>this.closeLinks(4001),30*60000)
      try{links.a.send('ready');links.b.send('ready')}catch{close()}
    }else{
      links.timer=setTimeout(()=>this.closeLinks(4001),Math.min(45000,r.until-Date.now()))
    }
    return new Response(null,{status:101,webSocket:client,headers:{'Sec-WebSocket-Protocol':'dropbeam-v1'}})
  }
  closeLinks(code){
    const links=this.links
    if(!links)return
    this.links=null
    clearTimeout(links.timer)
    for(const ws of [links.a,links.b])if(ws?.readyState===1)ws.close(code,'session ended')
  }
  async alarm(){
    const r=await this.ctx.storage.get('pair')
    if(r && r.until<=Date.now())await this.ctx.storage.deleteAll()
  }
  async exchange({op,auth,data,relay}){
    const db=this.ctx.storage
    const r=await db.get('pair')
    const live=r && r.until>Date.now()
    if(op==='create'){
      if(live||this.links)return {error:409}
      const until=Date.now()+180000
      await Promise.all([db.put('pair',{a:auth,first:data,until,relay}),db.setAlarm(until)])
      return {ok:true}
    }
    if(!live)return {error:410}
    if(op==='join'&&!r.b&&auth!==r.a){
      const enabled=!!(relay&&r.relay)
      await db.put('pair',{...r,b:auth,second:data,relay:enabled})
      return {data:r.first,relay:enabled}
    }
    if(auth===r.a){
      if(op==='cancel'){this.closeLinks(1000);await db.deleteAll();return {ok:true}}
      if(op==='share')return {data:r.second||'',relay:r.relay}
      if(op==='offer'&&r.second&&!r.offer){
        await db.put('pair',{...r,offer:data})
        return {ok:true}
      }
      if(op==='readAnswer'){
        if(!r.answer)return {data:''}
        if(r.relay)await db.put('pair',{a:r.a,b:r.b,until:r.until,relay:true,consumed:true})
        else await db.deleteAll()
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
    const path=new URL(req.url).pathname
    if(req.headers.get('Origin')!==env.ORIGIN)return reply({},403)
    if(req.method==='GET'&&req.headers.get('Upgrade')?.toLowerCase()==='websocket'&&/^\/relay\/\d{2}$/.test(path)){
      if(!(await env.LIMIT.limit({key:'ws:'+req.headers.get('CF-Connecting-IP')})).success)return reply({},429)
      return env.ROOMS.getByName(path.slice(-2)).fetch(req)
    }
    if(req.method!=='POST'||path!=='/')return reply({},403)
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
    const result=await env.ROOMS.getByName(room).exchange({op,data,auth,relay:body.relay===true})
    return reply(result,result.error||200)
  }
}
