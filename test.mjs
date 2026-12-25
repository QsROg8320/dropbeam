import {chromium} from 'playwright'
import jsQR from 'jsqr'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
const url=process.env.SITE||'http://127.0.0.1:8787/'
if(!process.env.SITE)await import('./server.mjs')
let browser,worker
try{
  browser=await chromium.launch({channel:'chrome'})
  if(!process.env.SITE){
    const {unstable_dev}=await import('wrangler')
    worker=await unstable_dev('worker.js',{env:'local',port:8790,local:true})
    // A usable HTTP path must suffice even if both streaming transports fail.
    for(const fault of ['failed','absent','old-html','missing-text']){
      const a=await browser.newPage(), b=await browser.newPage()
      for(const page of [a,b]){
        await page.addInitScript(fault=>{
          window.RTCPeerConnection=fault==='absent'?undefined:class {constructor(){throw Error('RTC_FAILED')}}
          window.WebSocket=fault==='absent'?undefined:class {constructor(){throw Error('WSS_UNAVAILABLE')}}
        },fault)
      }
      await a.goto(url)
      await a.setInputFiles('#pick',{name:'private-probe.bin',mimeType:'application/octet-stream',buffer:randomBytes(8)})
      await a.waitForSelector('#link')
      await b.goto(await a.inputValue('#link'))
      if(fault==='old-html')await b.locator('#diagnostics').evaluate(e=>e.remove())
      if(fault==='missing-text')await b.locator('#logText').evaluate(e=>e.remove())
      await b.waitForSelector('#verify',{timeout:6000}).catch(()=>{})
      assert.ok(await b.isVisible('#verify'),await b.innerText('#status'))
      await a.click('#deny')
      await b.waitForSelector('#diagnostics')
      assert.match(await b.inputValue('#logText'),/END/)
      await a.close();await b.close()
    }
    const failures=[]
    for(const [fault,expected] of [['html','SIGNAL_FORMAT'],['limit','HTTP 429'],['wasm','WASM'],['network','SIGNAL_NETWORK'],['qr','QR_UNAVAILABLE'],['timeoutAPI','Код для получателя']]){
      const p=await browser.newPage()
      if(fault==='wasm')await p.route('**/pake.wasm*',r=>r.fulfill({status:200,body:'<html>invalid</html>'}))
      if(['html','limit','network'].includes(fault))await p.route('http://127.0.0.1:8790/**',r=>fault==='network'?r.abort():r.fulfill({status:fault==='limit'?429:200,headers:{'Access-Control-Allow-Origin':'*'},body:'<html>unexpected</html>'}))
      await p.goto(url)
      if(fault==='qr')await p.evaluate(()=>{window.qrcode=()=>{throw Error('QR failed')}})
      if(fault==='timeoutAPI')await p.evaluate(()=>{AbortSignal.timeout=undefined})
      await p.setInputFiles('#pick',{name:'probe.txt',mimeType:'text/plain',buffer:Buffer.from('test')})
      await p.waitForFunction(()=>document.querySelector('#reset').textContent==='Новая передача'||!document.querySelector('#link').hidden)
      const actual=await p.innerText('#status')
      if(!(await p.innerText('body')).includes(expected))failures.push([fault,actual])
      if(await p.isVisible('#link')!==['qr','timeoutAPI'].includes(fault))failures.push([fault,'invite visibility'])
      await p.close()
    }
    assert.deepEqual(failures,[])
    const sender=await browser.newPage()
    await sender.goto(url)
    await sender.evaluate(()=>{
      const send=window.fetch
      window.fetch=(input,init)=>{
        if(init?.body && JSON.parse(init.body).op==='cancel')window.cancelSurvives=!!init.keepalive
        return send(input,init)
      }
    })
    await sender.setInputFiles('#pick',{name:'cancel.bin',mimeType:'application/octet-stream',buffer:randomBytes(8)})
    await sender.waitForSelector('#link')
    const room=(await sender.inputValue('#link')).split('#')[1].slice(0,2)
    const cancelled=sender.waitForResponse(r=>r.request().postDataJSON()?.op==='cancel',{timeout:6000})
    await sender.evaluate(()=>window.dispatchEvent(new Event('pagehide')))
    assert.equal((await cancelled).status(),200)
    assert.equal(await sender.evaluate(()=>window.cancelSurvives),true,'Cancel request must survive page unload')
    const probe=await sender.evaluate(async room=>(await fetch('http://127.0.0.1:8790/',{method:'POST',body:JSON.stringify({room,op:'share',auth:crypto.randomUUID()})})).status,room)
    assert.equal(probe,410)
    await sender.close()
    console.log('Cancel cleanup OK')
  }
  for(const mode of ['limited','outage','https','retry','tamper','pin','race','reject','scan','wrong','blocked','empty','invalid']){
    const a=await browser.newPage()
    let b=await browser.newPage()
    const frames=[]
    let injected=false
    async function instrument(page){
      await page.addInitScript(()=>{
        window.RTCPeerConnection=undefined
        window.WebSocket=undefined
      })
      await page.route('**/packet/*',async route=>{
        const body=route.request().postDataBuffer()
        if(body.length>40)frames.push(body.subarray(40))
        if((mode==='limited'&&body.length>16384)||(mode==='outage'&&body.length>4096)){
          injected=true
          return route.abort('connectionreset')
        }
        if(!injected&&body.length>4096){
          if(mode==='retry'){
            injected=true
            await route.fetch()
            return route.abort()
          }
          if(mode==='tamper'){
            injected=true
            body[50]^=1
            return route.continue({postData:body})
          }
        }
        return route.continue()
      })
      page.setDefaultTimeout(24000)
      if(mode==='blocked'){
        await page.routeWebSocket(/peerjs\.com/,socket=>socket.close())
        await page.route(/peerjs\.com/,route=>route.abort())
      }
      page.on('pageerror',e=>console.error(e.message))
      page.on('console',m=>{if(m.type()==='error')console.log(m.text().split('#')[0])})
    }
    await Promise.all([instrument(a),instrument(b)])
    const bytes=randomBytes(mode==='empty'?0:1048579)
    if(mode==='invalid')await b.addInitScript(()=>{
      const original=crypto.subtle.encrypt.bind(crypto.subtle)
      crypto.subtle.encrypt=async(params,key,data)=>{
        if(new TextDecoder().decode(params.additionalData).includes('/HTTPS/'))
          key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt'])
        return original(params,key,data)
      }
    })
    try{
      await a.goto(url)
      assert.equal(await a.locator('#manual,#offline,#exchange').count(),0)
      await a.setInputFiles('#pick',{name:'пример.bin',mimeType:'application/octet-stream',buffer:bytes})
      await a.waitForSelector('#link',{timeout:mode==='blocked'?14000:24000})
      const link=await a.inputValue('#link')
      assert.match(new URL(link).hash,/^#\d{2}[2-9A-HJ-NP-Z]{6}$/)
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
        assert.equal(pin.replaceAll('-',''),new URL(link).hash.slice(1))
        await b.fill('#digits',mode==='pin'?pin.toLowerCase():pin.slice(0,-1)+(pin.endsWith('A')?'B':'A'))
        await b.click('#join button')
      }else if(mode==='race'){
        const c=await browser.newPage()
        await instrument(c)
        await Promise.all([b.goto(link),c.goto(link)])
        const winner=await Promise.race([b,c].map(async p=>{await p.waitForSelector('#verify');return p}))
        const loser=winner===b?c:b
        await loser.getByText('Код не подошёл',{exact:false}).waitFor()
        assert.equal(await loser.isVisible('#save'),false)
        await loser.close()
        b=winner
      }else await b.goto(scan.data)
      if(mode==='wrong'){
        await a.getByText('Код не подошёл',{exact:false}).waitFor()
        assert.equal(await b.isVisible('#save'),false)
        continue
      }
      if(mode==='invalid'){
        await a.getByText('Ошибка проверки',{exact:false}).waitFor()
        assert.equal(await b.isVisible('#save'),false)
      }else{
        await a.waitForSelector('#approve',{timeout:40000})
        await b.waitForSelector('#verify')
        assert.equal(await b.isVisible('#link'),false)
        assert.equal(await a.textContent('#verify'),await b.textContent('#verify'))
        assert.match(await b.textContent('#verify'),/^\d{6}$/)
        assert.ok(!(await b.textContent('body')).includes('пример.bin'))
        assert.equal(await b.isVisible('#save'),false)
        if(mode==='https'){
          const third=await browser.newPage()
          await third.goto(link)
          await third.getByText('Код не подошёл',{exact:false}).waitFor()
          assert.equal(await third.isVisible('#save'),false)
          await third.close()
          assert.ok(frames.every(f=>f.length<4096))
        }
        if(mode==='reject'){
          await a.click('#deny')
          await b.getByText('Передача прервана',{exact:false}).waitFor()
          assert.equal(await b.isVisible('#save'),false)
          continue
        }
        await a.click('#approve')
        await b.getByText('Принять файл').click()
        if(mode==='limited'||mode==='outage'){
          await b.waitForFunction(()=>!document.querySelector('#save').hidden||!document.querySelector('#diagnostics').hidden)
          if(mode==='outage'){
            assert.ok(injected)
            assert.match(await b.inputValue('#logText'),/HTTP_ERROR TRANSFER 410/)
            assert.match(await a.inputValue('#logText'),/send 2/)
            assert.ok(!await b.isVisible('#save'))
            continue
          }
          assert.ok(await b.isVisible('#save'),await b.inputValue('#logText'))
          assert.ok(!injected&&frames.every(frame=>frame.length+40<=16384))
        }
        if(mode==='tamper'){
          await b.getByText('Ошибка проверки',{exact:false}).waitFor()
          assert.ok(injected&&!await b.isVisible('#save'))
          continue
        }
        await b.waitForSelector('#save')
        await a.getByText('Получатель подтвердил',{exact:false}).waitFor()
        const journal=await a.inputValue('#logText')
        if(mode==='retry')assert.ok(injected&&journal.includes('RETRY'))
        for(const event of ['WAIT_JOIN','CHANNEL_OPEN','VERIFY','TRANSFER','END'])
          assert.ok(journal.includes(event),'Missing journal entry '+event)
        assert.ok(!journal.includes('пример.bin')&&!journal.includes(link.split('#')[1]))
        assert.ok(await a.isVisible('#diagnostics'))
        assert.equal(await b.textContent('#mode'),'HTTPS')
        {
          assert.ok(frames.length>=5)
          assert.ok(frames.every(f=>!f.includes('пример.bin')&&(!bytes.length||!f.includes(bytes.subarray(0,64)))))
        }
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
finally{await browser?.close();await worker?.stop();process.exit(process.exitCode||0)}
