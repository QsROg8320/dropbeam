import {chromium} from 'playwright'
import jsQR from 'jsqr'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
const url=process.env.SITE||'http://127.0.0.1:8787/'
if(!process.env.SITE)await import('./server.mjs')
let browser
try{
  browser=await chromium.launch({channel:'chrome'})
  for(const mode of process.env.SITE?['pin','scan','manual']:['pin','scan','wrong','blocked','WebRTC','Relay','empty','invalid']){
    const pairing=['pin','scan','wrong'].includes(mode)
    const a=await browser.newPage(), b=await browser.newPage()
    for(const page of [a,b]){
      page.setDefaultTimeout(24000)
      if(mode==='blocked'){
        if(!process.env.SITE)await page.route('https://dropbeam.test/**',route=>{
          const name=new URL(route.request().url()).pathname.slice(1)||'index.html'
          return ['app.js','qr.js','peerjs.min.js','index.html'].includes(name)?route.fulfill({path:'docs/'+name}):route.abort()
        })
        await page.routeWebSocket(/peerjs\.com/,socket=>socket.close())
        await page.route(/peerjs\.com/,route=>route.abort())
      }
      page.on('pageerror',e=>console.error(e.message))
      page.on('console',m=>{if(m.type()==='error')console.log(m.text().split('#')[0])})
    }
    if(mode==='Relay')await b.addInitScript(()=>document.addEventListener('DOMContentLoaded',()=>{Peer.prototype.connect=()=>({on(){}})}))
    const bytes=randomBytes(mode==='empty'?0:1048579)
    if(mode==='invalid')await b.addInitScript(()=>{
      const original=crypto.subtle.importKey.bind(crypto.subtle)
      crypto.subtle.importKey=(format,data,algorithm,...args)=>
        original(format,algorithm==='AES-GCM'?new Uint8Array(32):data,algorithm,...args)
    })
    try{
      await a.goto(mode==='blocked'?'https://dropbeam.test/':pairing&&!process.env.SITE?url+'#_send':url)
      if(mode==='manual')await a.check('#direct')
      await a.setInputFiles('#pick',{name:'пример.bin',mimeType:'application/octet-stream',buffer:bytes})
      await a.waitForSelector('#link',{timeout:mode==='blocked'?14000:24000})
      const link=await a.inputValue('#link')
      if(pairing)assert.match(new URL(link).hash,/^#\d{6}$/)
      else if(!['manual','blocked'].includes(mode))assert.equal(new URL(link).hash.length,23)
      const pixels=await a.locator('#qr img').evaluate(async img=>{
        await img.decode()
        const canvas=document.createElement('canvas')
        const w=canvas.width=canvas.height=img.naturalWidth
        const ctx=canvas.getContext('2d')
        ctx.drawImage(img,0,0)
        return {w,data:Array.from(ctx.getImageData(0,0,w,w).data)}
      })
      const scan=jsQR(Uint8ClampedArray.from(pixels.data),pixels.w,pixels.w)
      assert.ok(scan?.data===link,'QR does not match link')
      if(mode==='pin'||mode==='wrong'){
        await b.goto(url)
        const pin=await a.textContent('#pin')
        await b.fill('#digits',mode==='pin'?pin:pin.slice(0,5)+(Number(pin[5])+1)%10)
        await b.click('#join button')
      }else await b.goto(scan.data)
      if(mode==='wrong'){
        await b.getByText('Код не подошёл',{exact:false}).waitFor()
        assert.equal(await b.isVisible('#save'),false)
        continue
      }
      if(['blocked','manual'].includes(mode)){
        await b.waitForSelector('#answer')
        await a.fill('#reply','invalid')
        await a.click('#apply')
        await a.getByText('Код не подошёл',{exact:false}).waitFor()
        await a.fill('#reply',await b.inputValue('#answer'))
        await a.click('#apply')
      }
      if(mode==='invalid'){
        await a.getByText('Ошибка проверки',{exact:false}).waitFor()
        assert.equal(await b.isVisible('#save'),false)
      }else{
        await b.getByText('Принять файл').click()
        await b.waitForSelector('#save')
        await a.getByText('Получатель подтвердил',{exact:false}).waitFor()
        assert.equal(await b.textContent('#mode'),mode==='Relay'?'Relay':'WebRTC')
        const downloaded=b.waitForEvent('download')
        await b.click('#save')
        const file=await downloaded
        assert.equal(file.suggestedFilename(),'пример.bin')
        assert.ok(readFileSync(await file.path()).equals(bytes))
        if(mode==='pin'){
          const replay=await browser.newPage()
          await replay.goto(link)
          await replay.getByText('Код не подошёл',{exact:false}).waitFor({timeout:10000})
          await replay.close()
        }
        await b.getByText('Файл получен и проверен',{exact:false}).waitFor({timeout:2000})
      }
      assert.equal(await a.locator('#qr img').count(),0)
      assert.equal(await a.inputValue('#link'),'')
      console.log(mode,'QR OK')
    }finally{
      for(const page of [a,b]){
        console.log(await page.locator('#status').textContent({timeout:1000}).catch(()=>'-'))
        await page.close()
      }
    }
  }
}catch(e){console.error(e.message);process.exitCode=1}
finally{await browser?.close();process.exit(process.exitCode||0)}

