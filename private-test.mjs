import {chromium} from 'playwright'
import {randomBytes,createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'

const live=process.env.PRIVATE_SITE
const url=live||'https://127.0.0.1:8792/'
if(live)assert.equal(url,'https://dropbeam-private.qsrog8320.workers.dev/')
const password=live?process.env.ACCESS_PASSWORD:randomBytes(24).toString('hex')
assert.ok(password)
let worker,sender,recipient
try{
  if(!live){
    const {unstable_dev}=await import('wrangler')
    worker=await unstable_dev('private.js',{config:'wrangler.private.jsonc',local:true,
      port:8792,localProtocol:'https',vars:{ACCESS_PASSWORD:password}})
  }
  sender=await chromium.launch({channel:'chrome'})
  recipient=await chromium.launch({channel:'chrome'})
  const options={ignoreHTTPSErrors:!live}
  const guest=await sender.newContext(options)
  for(const path of ['','app.js','pake.wasm','index.html','pair.js','qr.js','pake.js']){
    const response=await guest.request.get(url+path)
    assert.equal(response.status(),401,path+' unauthenticated '+response.status())
  }
  for(const path of ['','packet/01']){
    assert.equal((await guest.request.post(url+path)).status(),401)
  }
  assert.equal((await guest.request.get(url,{headers:{Authorization:'Basic '+Buffer.from('dropbeam:wrong').toString('base64')}})).status(),401)
  console.log('All private routes denied to guests')
  const auth={...options,httpCredentials:{username:'dropbeam',password,origin:new URL(url).origin}}
  const a=await sender.newPage(auth),b=await recipient.newPage(auth)
  for(const page of [a,b]){
    await page.addInitScript(()=>{window.RTCPeerConnection=window.WebSocket=undefined})
    page.on('console',m=>{if(m.text().startsWith('[Dropbeam]'))console.log(m.text())})
  }
  const bytes=randomBytes(5*1048576+17)
  await a.goto(url)
  await a.setInputFiles('#pick',{name:'https-test.bin',mimeType:'application/octet-stream',buffer:bytes})
  await a.waitForSelector('#link')
  await b.goto(url)
  await b.fill('#digits',await a.textContent('#pin'))
  await b.click('#join button')
  await b.waitForSelector('#verify')
  assert.equal(await a.innerText('#verify'),await b.innerText('#verify'))
  await a.click('#approve')
  await b.getByText('Принять файл').click()
  await b.waitForSelector('#save',{timeout:90000})
  await a.getByText('Получатель подтвердил',{exact:false}).waitFor()
  const download=b.waitForEvent('download')
  await b.click('#save')
  const saved=readFileSync(await (await download).path())
  assert.ok(bytes.equals(saved))
  console.log('HTTPS OK',saved.length,createHash('sha256').update(saved).digest('hex'))
}finally{
  await sender?.close()
  await recipient?.close()
  await worker?.stop()
}
