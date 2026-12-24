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
    const regressions=[]
    for(const scenario of ['old-html','missing-text','normal','late']){
      const s=await browser.newPage(),r=await browser.newPage()
      const errors=[],events=[]
      r.on('pageerror',e=>errors.push(e.message))
      r.on('console',m=>{if(m.text().startsWith('[Dropbeam]'))events.push(m.text())})
      await r.addInitScript(scenario=>{
        // Exercise terminal RTC failure when the browser also lacks WebSocket.
        window.WebSocket=undefined
        const timer=window.setTimeout
        window.setTimeout=(fn,ms,...args)=>{
          if(ms===40000)window.testTimeout=fn
          return timer(fn,ms,...args)
        }
        window.RTCPeerConnection=class {
          constructor(){
            window.testRTC=this
            this.connectionState='connecting'
            this.iceConnectionState='checking'
            this.iceGatheringState='gathering'
            this.localDescription={type:'answer',sdp:'a=candidate:1 1 udp 1 192.0.2.1 1234 typ host\r\n'}
          }
          setRemoteDescription(){}
          setLocalDescription(){
            this.onicecandidateerror({errorCode:701,url:'stun:stun.l.google.com:19302'})
            this.onicecandidate({candidate:{type:'host'}})
            timer(()=>{
              if(scenario==='late'){
                this.localDescription.sdp+='a=candidate:2 1 udp 2 192.0.2.2 4567 typ srflx\r\n'
                this.onicecandidate({candidate:{type:'srflx'}})
              }
              this.iceGatheringState='complete'
              this.onicegatheringstatechange?.()
            },scenario==='late'?4500:10)
          }
          close(){this.closed=true}
        }
      },scenario)
      await s.goto(url)
      await s.setInputFiles('#pick',{name:'case.bin',mimeType:'application/octet-stream',buffer:randomBytes(1)})
      await s.waitForSelector('#link')
      const connected=r.waitForEvent('console',{predicate:m=>m.text().includes('receiver ICE_CONNECT'),timeout:15000})
      await r.goto(await s.inputValue('#link'))
      await connected
      await r.evaluate(scenario=>{
        if(scenario==='old-html')document.querySelector('#diagnostics').remove()
        if(scenario==='missing-text')document.querySelector('#logText').remove()
        testRTC.connectionState='failed'
        setTimeout(()=>testRTC.onconnectionstatechange(),0)
        setTimeout(()=>window.testTimeout(),20)
      },scenario)
      await r.waitForFunction(()=>window.testRTC.closed===true,null,{timeout:1200}).catch(()=>{})
      const result=await r.innerText('#status')
      if(errors.length||!result.includes('RTC_FAILED')||!await r.evaluate(()=>!!testRTC.closed)||events.filter(x=>x.includes(' END ')).length!==1)
        regressions.push([scenario,errors,result])
      if(!await r.isVisible('#diagnostics')||!(await r.inputValue('#logText')).includes('RTC_FAILED'))regressions.push('missing final journal')
      if(scenario==='late'&&!events.some(x=>x.includes('answer candidates=2 types=host,srflx')))regressions.push('late candidate lost')
      if(scenario!=='late'&&!result.includes('STUN'))regressions.push('no host-only explanation')
      await s.close();await r.close()
    }
    assert.deepEqual(regressions,[])
  }
  if(!process.env.SITE){
    // A real recipient joins but the answer never reaches the sender.
    const stuck=await browser.newPage(), entered=await browser.newPage()
    const logs=[]
    for(const p of [stuck,entered]){
      p.on('console',m=>{if(m.text().startsWith('[Dropbeam]'))logs.push(m.text())})
      await p.addInitScript(()=>{
        const original=window.setTimeout
        window.setTimeout=(fn,ms,...args)=>{
          if(ms===40000)window.expireConnection=fn
          return original(fn,ms,...args)
        }
      })
    }
    await entered.route('http://127.0.0.1:8790/**',r=>r.request().postDataJSON().op==='answer'?
      r.fulfill({status:200,headers:{'Access-Control-Allow-Origin':'*'},json:{ok:true}}):r.continue())
    await stuck.goto(url)
    await stuck.setInputFiles('#pick',{name:'private-probe.bin',mimeType:'application/octet-stream',buffer:randomBytes(10)})
    await stuck.waitForSelector('#link')
    const invitation=await stuck.inputValue('#link')
    const answer=entered.waitForResponse(r=>r.request().postDataJSON()?.op==='answer')
    await entered.goto(invitation)
    await answer
    await entered.waitForFunction(()=>window.expireConnection!==undefined)
    for(const p of [stuck,entered])await p.evaluate(()=>window.expireConnection())
    const statuses=await Promise.all([stuck,entered].map(p=>p.innerText('#status')))
    console.log('Timeout regression',statuses)
    assert.match(statuses[0],/WAIT_ANSWER/)
    assert.match(statuses[1],/ICE_CONNECT/)
    assert.ok(logs.some(l=>l.includes('sender')&&l.includes('WAIT_ANSWER')&&l.includes('TIMEOUT')))
    assert.ok(logs.some(l=>l.includes('receiver')&&l.includes('ICE_CONNECT')&&l.includes('TIMEOUT')))
    assert.ok(!logs.some(l=>l.includes(invitation.split('#')[1])||/private-probe|candidate:|ice-pwd|[0-9a-f]{8}-[0-9a-f]{4}-|\d+\.\d+\.\d+\.\d+/i.test(l)))
    await stuck.close()
    await entered.close()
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
  for(const mode of process.env.SITE?['relay','pin','scan','race']:['relay','noRTC','relayReject','relayEmpty','pin','race','reject','scan','wrong','blocked','empty','invalid']){
    const viaSocket=mode.startsWith('relay')||mode==='noRTC'
    const a=await browser.newPage()
    let b=await browser.newPage()
    const frames=[]
    for(const page of [a,b]){
      if(viaSocket){
        page.on('websocket',ws=>ws.on('framesent',e=>{if(Buffer.isBuffer(e.payload))frames.push(e.payload)}))
        await page.addInitScript(mode=>{
          if(mode==='noRTC'){window.RTCPeerConnection=undefined;return}
          // Gather real SDP, but make a direct connection impossible on both sides.
          const set=RTCPeerConnection.prototype.setRemoteDescription
          RTCPeerConnection.prototype.setRemoteDescription=function(desc){
            return set.call(this,{...desc,sdp:desc.sdp.replace(/^a=(candidate:.*|end-of-candidates)\r?\n/gm,'')})
          }
        },mode)
      }
      page.setDefaultTimeout(24000)
      if(mode==='blocked'){
        await page.routeWebSocket(/peerjs\.com/,socket=>socket.close())
        await page.route(/peerjs\.com/,route=>route.abort())
      }
      page.on('pageerror',e=>console.error(e.message))
      page.on('console',m=>{if(m.type()==='error')console.log(m.text().split('#')[0])})
    }
    const bytes=randomBytes(mode==='empty'||mode==='relayEmpty'?0:1048579)
    if(mode==='invalid')await b.addInitScript(()=>{
      const original=crypto.subtle.encrypt.bind(crypto.subtle)
      crypto.subtle.encrypt=async(params,key,data)=>{
        if(new TextDecoder().decode(params.additionalData).includes('/WebRTC/'))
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
        await Promise.all([b.goto(link),c.goto(link)])
        const winner=await Promise.race([b,c].map(async p=>{await p.waitForSelector('#verify');return p}))
        const loser=winner===b?c:b
        await loser.getByText('Код не подошёл',{exact:false}).waitFor()
        assert.equal(await loser.isVisible('#save'),false)
        await loser.close()
        b=winner
      }else await b.goto(scan.data)
      if(mode==='wrong'){
        await b.getByText('Код не подошёл',{exact:false}).waitFor()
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
        if(mode==='relay'){
          const third=await browser.newPage()
          await third.goto(link)
          await third.getByText('Код не подошёл',{exact:false}).waitFor()
          assert.equal(await third.isVisible('#save'),false)
          await third.close()
          assert.ok(frames.every(f=>f.length<4096))
        }
        if(mode==='reject'||mode==='relayReject'){
          await a.click('#deny')
          await b.getByText('Передача прервана',{exact:false}).waitFor()
          assert.equal(await b.isVisible('#save'),false)
          continue
        }
        await a.click('#approve')
        await b.getByText('Принять файл').click()
        await b.waitForSelector('#save')
        await a.getByText('Получатель подтвердил',{exact:false}).waitFor()
        const journal=await a.inputValue('#logText')
        for(const event of ['WAIT_JOIN',viaSocket?'RELAY_READY':'WAIT_ANSWER','CHANNEL_OPEN','VERIFY','TRANSFER','END'])
          assert.ok(journal.includes(event),'Missing journal entry '+event)
        assert.ok(!journal.includes('пример.bin')&&!journal.includes(link.split('#')[1]))
        assert.ok(await a.isVisible('#diagnostics'))
        assert.equal(await b.textContent('#mode'),viaSocket?'WSS · Cloudflare':'WebRTC')
        if(viaSocket){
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

