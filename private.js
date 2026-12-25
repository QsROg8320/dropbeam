import api from './worker.js'
export {Room} from './worker.js'

export default {
  async fetch(req,env){
    const headers={'Cache-Control':'private, no-store','X-Frame-Options':'DENY'}
    if(req.method==='GET'||req.method==='HEAD'){
      const asset=await env.ASSETS.fetch(new Request(req.url,{method:req.method}))
      const response=new Response(asset.body,asset)
      for(const [k,v] of Object.entries(headers))response.headers.set(k,v)
      return response
    }
    return api.fetch(req,{ORIGIN:new URL(req.url).origin,ROOMS:env.ROOMS,LIMIT:env.LIMIT})
  }
}
