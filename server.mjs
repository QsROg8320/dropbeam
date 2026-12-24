import {createServer} from 'node:http'
import {readFileSync} from 'node:fs'
const host='127.0.0.1'
const server=createServer((req,res)=>{
  const path=req.url==='/'?'/index.html':req.url
  if(!['/index.html','/app.js','/qr.js','/pair.js','/pake.js','/pake.wasm'].includes(path))return res.writeHead(404).end()
  res.setHeader('Content-Type',path.endsWith('.js')?'text/javascript':path.endsWith('.wasm')?'application/wasm':'text/html')
  res.end(readFileSync(new URL('./docs'+path,import.meta.url)))
})
server.listen(8787,host,()=>console.log('http://127.0.0.1:8787'))
