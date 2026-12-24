import {createServer} from 'node:http'
import {readFileSync} from 'node:fs'
import {WebSocketServer} from 'ws'
import {PeerServer} from 'peer'
const host='127.0.0.1'
PeerServer({host,port:9000,path:'/peer'})
const server=createServer((req,res)=>{
  const path=req.url==='/'?'/index.html':req.url
  if(!['/index.html','/app.js','/qr.js','/peerjs.min.js','/pair.js','/pake.js','/pake.wasm'].includes(path))return res.writeHead(404).end()
  res.setHeader('Content-Type',path.endsWith('.js')?'text/javascript':'text/html')
  res.end(readFileSync(new URL('./docs'+path,import.meta.url)))
})
const rooms=new Map()
const ws=new WebSocketServer({server,maxPayload:16384})
ws.on('connection',(client,req)=>{
  const match=/^\/([a-f0-9-]{36})\/(put|get)$/.exec(req.url)
  if(!match || req.headers.origin!==(process.env.ORIGIN||'http://127.0.0.1:8787'))return client.close()
  const [,id,role]=match
  if(role==='put'){
    if(rooms.has(id)||rooms.size>=100)return client.close()
    rooms.set(id,{put:client})
  }
  const room=rooms.get(id)
  if(!room||role==='get'&&room.get)return client.close()
  room[role]=client
  const other=()=>room[role==='put'?'get':'put']
  const timer=setTimeout(()=>client.close(),1800000)
  client.on('error',()=>client.terminate())
  client.on('message',(data,binary)=>{
    if(!binary||!other()||other().bufferedAmount>2097152)return client.close()
    other().send(data)
  })
  client.on('close',()=>{
    clearTimeout(timer)
    if(rooms.get(id)===room)rooms.delete(id)
    other()?.close()
  })
})
server.listen(8787,host,()=>console.log('http://127.0.0.1:8787'))
