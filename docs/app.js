const $ = id => document.getElementById(id)
const base = location.origin + location.pathname
const token=location.hash.slice(1)
let pc,ws,backupTimer,chosen=''
const receiving = !!token
const local = location.hostname === 'localhost' || location.hostname === '127.0.0.1'
const endpoint=local?'http://127.0.0.1:8790/':'https://dropbeam-pair.qsrog8320.workers.dev/'
let session
const enc = new TextEncoder(), dec = new TextDecoder()
const limit = 256*1024*1024
let id,key,file,active,timer,started,done=false,ready=false
const status = s => $('status').textContent=s
let phase='MODULE',operation='',step='START',dcState='none'
const logStart=performance.now(),lines=[]
function log(event,detail='',warn=false){
  if(done)return
  const elapsed=((performance.now()-logStart)/1000).toFixed(1)
  const line='[Dropbeam] '+new Date().toISOString()+' +'+elapsed+'s '+(receiving?'receiver':'sender')+' '+event+' '+detail
  lines.push(line)
  if(lines.length>100)lines.shift()
  if(warn)console.warn(line)
  else console.info(line)
}
const states=()=>pc?'ICE='+pc.iceConnectionState+' gathering='+pc.iceGatheringState+' RTC='+pc.connectionState+' data='+dcState:'WebRTC ещё не запущен'
const waits={
  RELAY:'Не удалось подключить оба устройства через WebSocket. Проверьте доступность Cloudflare в обеих сетях.',
  START:'Не удалось начать обмен с сервисом подключения.',
  WAIT_JOIN:'Вход получателя не подтверждён. Проверьте код на втором устройстве.',
  KEY:'Не завершилось согласование ключа.',
  GATHER:'Браузер не завершил сбор сетевых адресов.',
  WAIT_OFFER:'Код принят, но от отправителя не пришли параметры WebRTC.',
  WAIT_ANSWER:'Получатель вошёл, но его ответ WebRTC не получен. Проверьте журнал получателя.',
  ICE_CONNECT:'Параметры WebRTC обменяны, но прямой канал не открылся. Проверьте доступность WebRTC в обеих сетях.',
  HANDSHAKE:'Канал открыт, но проверка защищённого соединения не завершилась.',
  VERIFY:'Отправитель не подтвердил проверочное число вовремя.',
  ACCEPT:'Получатель не подтвердил приём файла вовремя.',
  TRANSFER:'Нет новых блоков или подтверждения приёма в течение минуты.'
}
function mark(next,detail=''){
  if(done||step===next)return
  step=next
  log(next,detail)
}
function stage(next,op=''){
  if(done)return
  phase=next
  operation=op
  if(next==='KEY')mark('KEY','Ответ второго устройства получен')
  if(next==='SIGNAL_NETWORK'||next==='SIGNAL_FORMAT')return
  log(next,op)
}
function timeout(){
  if(done)return
  log('TIMEOUT',step+' '+phase+' '+operation+' '+states(),true)
  stop(waits[step]+' ['+step+']')
}
function report(error){
  if(done)return
  if(error.message==='expired'||error.http===410&&operation!=='join')return timeout()
  const label=phase+(operation?' · '+operation:'')+(error.http?' · HTTP '+error.http:'')
  const messages={
    MODULE:'Не удалось загрузить модуль подключения. Обновите страницу.',
    CRYPTO:'В браузере недоступна Web Crypto. Откройте сайт по HTTPS в актуальном браузере.',
    WASM_LOAD:'Не удалось загрузить pake.wasm с GitHub Pages.',
    WASM:'Не удалось запустить WebAssembly. Проверьте поддержку WebAssembly в браузере.',
    SPAKE2:'Не удалось создать ключи SPAKE2. Обновите страницу.',
    BUSY:'Все выбранные комнаты заняты. Повторите попытку через минуту.',
    KEY:'Не удалось согласовать ключ. Создайте новый код.',
    SIGNAL_NETWORK:error.name==='AbortError'?'Cloudflare не ответил за 15 секунд.':'Браузер не получил доступ к dropbeam-pair.qsrog8320.workers.dev. Проверьте доступность сервиса.',
    SIGNAL_FORMAT:'Сервис подключения вернул неожиданный ответ вместо данных сеанса.',
    WEBRTC:'Не удалось запустить WebRTC. Проверьте поддержку браузера.',
    SDP:'Код не подошёл или параметры соединения повреждены. Запросите новый код.'
  }
  const http={429:'Слишком много подключений. Подождите минуту.',410:'Код не подошёл или истёк. Запросите новый код.',403:operation==='join'?'Код не подошёл или уже занят. Запросите новый код.':'Доступ к сервису подключения отклонён.'}
  const message=error.http?(http[error.http]||'Сервер отклонил запрос. Повторите попытку позже.'):messages[phase]
  log('ERROR',step+' '+label+' '+states(),true)
  stop((message||'Не удалось начать передачу.')+' ['+label+']')
}
const show = (name,size) => {
  $('name').textContent=name
  $('size').textContent=size.toLocaleString('ru')+' байт'
}
$('reset').href=base
function hideInvite(){
  $('ticket').hidden=true
  $('pin').textContent=''
  $('qr').hidden=$('link').hidden=true
  $('qr').replaceChildren()
  $('link').value=''
}
function stop(message){
  if(done)return
  log('END',step+' '+message)
  done=true
  clearTimeout(timer)
  clearTimeout(backupTimer)
  status(message)
  $('check').hidden=true
  session?.cancel()
  ws?.close()
  pc?.close()
  hideInvite()
  $('action').hidden=$('link').hidden=true
  $('reset').hidden=false
  $('reset').textContent='Новая передача'
  // Older cached HTML can lack the journal. Never make cleanup depend on it.
  let details=$('diagnostics')
  if(!details){
    details=document.createElement('details')
    details.id='diagnostics'
    const summary=document.createElement('summary')
    summary.textContent='Журнал подключения'
    details.append(summary)
    $('status').after(details)
  }
  let output=$('logText')
  if(!output){
    output=document.createElement('textarea')
    output.id='logText'
    output.readOnly=true
    output.setAttribute('aria-label','Журнал подключения')
    details.append(output)
  }
  output.value=lines.join('\n')
  details.hidden=false
}
function watch(ms=60000){
  clearTimeout(timer)
  timer=setTimeout(timeout,ms)
}
function publish(){
  if(ready||done||receiving)return
  ready=true
  mark('WAIT_JOIN','Комната создана, ожидается получатель')
  $('link').hidden=false
  try{
    const code=qrcode(0,'M')
    code.addData($('link').value)
    code.make()
    $('qr').innerHTML=code.createImgTag(5,20,'QR-код для получения файла')
    $('qr').append('Наведите камеру телефона')
    $('qr').hidden=false
  }catch{$('qr').hidden=true}
  $('action').disabled=false
  $('action').textContent='Скопировать ссылку'
  $('action').onclick=async()=>{
    try{await navigator.clipboard.writeText($('link').value);$('action').textContent='Ссылка скопирована ✓'}
    catch{$('link').select();status('Скопируйте выделенную ссылку вручную.')}
  }
  status($('qr').hidden?'QR недоступен. Передайте код или ссылку. [QR_UNAVAILABLE]':'Покажите QR-код или сообщите код лично.')
  watch(180000)
}
function progress(n,total){
  $('bar').hidden=false
  $('bar').value=total?n/total:1
  const speed=n/Math.max(1,performance.now()-started)*1000/1048576
  status(Math.floor($('bar').value*100)+'% · '+speed.toFixed(1)+' МиБ/с')
}
function channel(transport,send,onData,onClose){
  if(done||active)return
  const block=transport==='WSS'?262144:12288
  const batch=transport==='WSS'?4:32
  mark('HANDSHAKE','Канал данных открыт')
  let approved=false,checking=false
  function verify(number){
    mark('VERIFY','Ждём сверки числа')
    hideInvite()
    $('action').hidden=true
    $('verify').textContent=number
    $('check').hidden=false
    $('decision').hidden=receiving
    $('intro').textContent=receiving?'Назовите проверочное число отправителю лично или по знакомому номеру.':'Попросите нужного получателя назвать число с его экрана лично или по знакомому номеру. Не подсказывайте число.'
    status(receiving?'Ждём разрешения отправителя.':'Если получатель не подтвердил число, отклоните запрос.')
    watch(180000)
  }
  let verified=false,tx=0,rx=0,offset=0,meta,parts=[],chain=Promise.resolve(),challenge
  const params=(iv,direction,n)=>({name:'AES-GCM',iv,additionalData:enc.encode([id,transport,direction,n].join('/'))})
  async function write(bytes){
    const iv=crypto.getRandomValues(new Uint8Array(12))
    const raw=await crypto.subtle.encrypt(params(iv,+receiving,tx++),key,bytes)
    const packet=new Uint8Array(12+raw.byteLength)
    packet.set(iv);packet.set(new Uint8Array(raw),12)
    send(packet.buffer)
  }
  const control=obj=>write(enc.encode(JSON.stringify(obj)))
  function select(){
    active=write
    $('mode').textContent=transport==='WSS'?'WSS · Cloudflare':transport
    $('action').hidden=$('link').hidden=true
    hideInvite()
    watch(300000)
  }
  const fail=()=>{if(active===write||!active)stop('Передача прервана. Проверьте соединение и ссылку.')}
  onClose(()=>{if(active===write||checking){if(verified)stop('Файл получен и проверен ✓');else fail()}})
  async function receive(data){
    if(done||(active&&active!==write))return
    const packet=new Uint8Array(data)
    const bytes=await crypto.subtle.decrypt(params(packet.slice(0,12),+!receiving,rx++),key,packet.slice(12))
    if(done||(active&&active!==write))return
    const json=()=>JSON.parse(dec.decode(bytes))
    if(!active){
      if(receiving){
        meta=json()
        if(meta.check){
          if(checking||meta.challenge!==challenge||!/^[0-9]{6}$/.test(meta.check)||(session&&meta.check!==session.verify))throw Error()
          checking=true
          verify(meta.check)
          return
        }
        if(!checking)throw Error()
        if(meta.challenge!==challenge||typeof meta.name!=='string'||!Number.isSafeInteger(meta.size)||meta.size<0||meta.size>limit)throw Error()
        select()
        mark('ACCEPT','Отправитель подтвердил соединение')
        $('check').hidden=true
        $('intro').textContent='Отправитель разрешил передачу. Проверьте имя и размер файла.'
        show(meta.name,meta.size)
        status('Принимайте файлы только от знакомых отправителей.')
        $('action').hidden=false
        $('action').disabled=false
        $('action').textContent='Принять файл'
        $('action').onclick=()=>{
          $('action').hidden=true
          started=performance.now()
          mark('TRANSFER','Начат приём')
          watch()
          control({next:0}).catch(fail)
        }
      }else{
        challenge=json().hello
        if(typeof challenge!=='string')throw Error()
        select()
        const check=session.verify
        await control({challenge,check})
        if(done)return
        verify(check)
        $('deny').onclick=()=>stop('Вы отклонили запрос. Файл не отправлен.')
        $('approve').onclick=async()=>{
          if(done||approved||active!==write)return
          approved=true
          mark('ACCEPT','Ждём согласия получателя')
          $('check').hidden=true
          $('intro').textContent='Соединение подтверждено. Оставьте вкладку открытой.'
          status('Ждём согласия получателя…')
          watch(300000)
          try{await control({challenge,name:file.name,size:file.size})}catch{fail()}
        }
      }
      return
    }
    watch()
    if(!receiving){
      if(!approved)throw Error()
      const ack=json()
      if(ack.complete===file.size && offset===file.size){
        progress(offset,file.size)
        return stop('Получатель подтвердил приём файла ✓')
      }
      if(ack.next!==offset)throw Error()
      mark('TRANSFER','Начата отправка')
      started??=performance.now()
      progress(offset,file.size)
      const end=Math.min(offset+block*batch,file.size)
      do{
        await write(await file.slice(offset,Math.min(offset+block,end)).arrayBuffer())
        offset=Math.min(offset+block,end)
      }while(offset<end&&!done)
    }else{
      if(!started||bytes.byteLength!==Math.min(block,meta.size-offset))throw Error()
      parts.push(bytes)
      offset+=bytes.byteLength
      progress(offset,meta.size)
      if(offset===meta.size){
        $('save').href=URL.createObjectURL(new Blob(parts,{type:'application/octet-stream'}))
        $('save').download=meta.name.replace(/[\\/\x00-\x1f\u202a-\u202e]/g,'_')
        $('save').hidden=false
        parts=[]
        verified=true
        await control({complete:offset})
        status('Файл получен и проверен ✓')
        setTimeout(()=>stop('Файл получен и проверен ✓'),800)
      }else if(parts.length%batch===0)await control({next:offset})
    }
  }
  onData(data=>{chain=chain.then(()=>receive(data)).catch(()=>stop('Ошибка проверки данных. Передача остановлена.'))})
  if(receiving){
    challenge=crypto.randomUUID()
    control({hello:challenge}).catch(fail)
  }
}
function useRelay(reason){
  if(done||chosen||ws)return
  if(!session.openSocket)return stop(reason)
  clearTimeout(backupTimer)
  mark('RELAY',reason)
  status('Прямой канал недоступен. Подключаем зашифрованную передачу через Cloudflare…')
  watch(42000)
  const unavailable=()=>stop('Не удалось открыть резервный WebSocket Cloudflare. [WSS_UNAVAILABLE]')
  try{ws=session.openSocket()}catch{return unavailable()}
  ws.binaryType='arraybuffer'
  ws.onopen=()=>log('RELAY_OPEN','Ждём второе устройство')
  ws.onerror=()=>log('RELAY_ERROR','WebSocket',true)
  ws.onclose=e=>{
    if(done||chosen==='WebRTC')return
    log('RELAY_CLOSE','code='+e.code,true)
    unavailable()
  }
  ws.onmessage=e=>{
    if(done||chosen)return
    if(e.data!=='ready')return unavailable()
    chosen='WSS'
    session.consume()
    pc?.close()
    $('mode').textContent='WSS · Cloudflare'
    log('RELAY_READY','Оба участника подключены')
    log('CHANNEL_OPEN','WSS')
    watch(40000)
    channel('WSS',data=>ws.send(data),f=>ws.onmessage=e=>f(e.data),f=>ws.onclose=e=>{
      log('RELAY_CLOSE','code='+e.code)
      if(!active&&step==='HANDSHAKE')return unavailable()
      f()
    })
  }
}
function planRelay(ms){
  if(done||chosen||ws||!session.openSocket)return
  clearTimeout(backupTimer)
  backupTimer=setTimeout(()=>useRelay('Нет прямого соединения · '+step),ms)
}
async function connect(pairing){
  stage('WEBRTC')
  hideInvite()
  $('action').hidden=true
  watch(40000)
  status("Подключение…")
  planRelay(27000)
  try{pc=new RTCPeerConnection({iceServers:local?[]:[
    {urls:'stun:stun.cloudflare.com:3478'},
    {urls:'stun:stun.l.google.com:19302'}
  ]})}catch{return useRelay('Браузер не запустил WebRTC. [WEBRTC]')}
  let unreachable=false,hostOnly=false
  const candidateTypes=sdp=>[...new Set([...sdp.matchAll(/^a=candidate:.*? typ (host|srflx|prflx|relay)\b/gm)].map(m=>m[1]))]
  pc.oniceconnectionstatechange=()=>log('ICE',states())
  pc.onicecandidateerror=e=>{
    if(e.errorCode===701)unreachable=true
    const service=e.url?.startsWith('stun:stun.cloudflare.com')?'Cloudflare':e.url?.startsWith('stun:stun.l.google.com')?'Google':'STUN'
    log('ICE_ERROR',service+' code='+Number(e.errorCode)+' '+states(),true)
  }
  pc.onicecandidate=e=>{if(e.candidate)log('CANDIDATE',e.candidate.type||'unknown')}
  pc.onsignalingstatechange=()=>log('SIGNALING',pc.signalingState)
  const attach=dc=>{
    dc.binaryType='arraybuffer'
    dcState=dc.readyState
    dc.onerror=()=>log('CHANNEL_ERROR',states(),true)
    dc.onopen=()=>{
      if(done||chosen)return
      chosen='WebRTC'
      clearTimeout(backupTimer)
      ws?.close()
      if(session.openSocket)session.cancel()
      dcState=dc.readyState
      log('CHANNEL_OPEN',states())
      channel('WebRTC',b=>dc.send(b),f=>dc.onmessage=e=>f(e.data),f=>dc.onclose=()=>{
        dcState=dc.readyState
        log('CHANNEL_CLOSE',states())
        f()
      })
    }
  }
  pc.onconnectionstatechange=()=>{
    log('RTC',states())
    if(pc.connectionState==='failed'&&chosen!=='WSS'){
      const reason=hostOnly&&unreachable&&dcState!=='open'?
        'STUN недоступен (701). Переданы только локальные адреса. Прямое соединение не установлено.':
        'WebRTC не установил прямое соединение или потерял связь.'
      const message=reason+' [RTC_FAILED · '+step+']'
      if(chosen)stop(message)
      else useRelay(message)
    }
  }
  const auth=(iv,type)=>({name:'AES-GCM',iv,additionalData:enc.encode('manual/'+id+'/'+type)})
  async function apply(code,type){
    stage('SDP')
    if(!code||code.length>24000)throw Error()
    const bytes=Uint8Array.from(atob(code.trim().replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0))
    const packed=await crypto.subtle.decrypt(auth(bytes.slice(0,12),type),key,bytes.slice(12))
    const stream=new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip'))
    const reader=stream.getReader()
    let sdp=''
    for(;;){
      const chunk=await reader.read()
      if(chunk.done)break
      sdp+=dec.decode(chunk.value)
      if(sdp.length>64000){await reader.cancel();throw Error()}
    }
    stage('WEBRTC')
    await pc.setRemoteDescription({type,sdp})
    log('REMOTE',type+' принят · '+candidateTypes(sdp).join(','))
  }
  if(receiving){
    pc.ondatachannel=e=>attach(e.channel)
    mark('WAIT_OFFER','Вход подтверждён, ждём предложение')
    const offer=await pairing.wait('readOffer')
    if(chosen||done)return
    await apply(offer,'offer')
  }else attach(pc.createDataChannel('file'))
  mark('GATHER','Сбор адресов WebRTC')
  await pc.setLocalDescription()
  if(pc.iceGatheringState!=='complete')await new Promise(resolve=>{
    // SDP is exchanged once. Allow slow STUN responses before sending host-only SDP.
    const finish=()=>{
      clearTimeout(limitTimer)
      clearTimeout(earlyTimer)
      pc.onicegatheringstatechange=null
      resolve()
    }
    const earlyTimer=setTimeout(()=>{
      if(candidateTypes(pc.localDescription?.sdp||'').some(kind=>kind!=='host'))finish()
      else log('ICE_GATHER_WAIT','Пока нет внешнего адреса. Ждём STUN до 12 секунд.')
    },4000)
    const limitTimer=setTimeout(()=>{log('ICE_GATHER_LIMIT',states(),true);finish()},12000)
    pc.onicegatheringstatechange=()=>{
      if(pc.iceGatheringState==='complete')finish()
    }
  })
  if(done||chosen)return
  const {type,sdp}=pc.localDescription
  const types=candidateTypes(sdp)
  hostOnly=types.length===1&&types[0]==='host'
  log('LOCAL',type+' candidates='+(sdp.match(/^a=candidate:/gm)||[]).length+' types='+types.join(',')+' '+states())
  if(!sdp.includes('a=candidate:'))return useRelay('Браузер не предоставил адрес для прямого соединения.')
  const stream=new Blob([sdp]).stream().pipeThrough(new CompressionStream('gzip'))
  const iv=crypto.getRandomValues(new Uint8Array(12))
  const bytes=await crypto.subtle.encrypt(auth(iv,type),key,await new Response(stream).arrayBuffer())
  const code=btoa(String.fromCharCode(...iv,...new Uint8Array(bytes))).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')
  {
    if(receiving){
      await pairing.request('answer',code)
      if(step==='GATHER')mark('ICE_CONNECT','Ответ отправлен, ждём канал WebRTC')
    }
    else{
      await pairing.request('offer',code)
      mark('WAIT_ANSWER','Предложение отправлено, ждём ответ')
      const answer=await pairing.wait('readAnswer')
      if(chosen||done)return
      await apply(answer,'answer')
      if(step==='WAIT_ANSWER')mark('ICE_CONNECT','Ответ получен, ждём канал WebRTC')
    }
    planRelay(8000)
    return
  }
 }
async function begin(){
  log('START','Версия 7')
  $('reset').hidden=false
  $('action').disabled=true
  status('Подключаемся…')
  watch(180000)
  if(receiving)history.replaceState(null,'',base)
  if(receiving&&!/^[0-9]{2}[2-9A-HJ-NP-Z]{6}$/.test(token))return stop('Неверный код. Попросите новый.')
    try{
      const {pair}=await import('./pair.js?v=7')
      session=await pair(endpoint,token,pin=>{
        $('link').value=base+'#'+pin
        $('ticket').hidden=false
        $('pin').textContent=pin.slice(0,2)+'-'+pin.slice(2,6)+'-'+pin.slice(6)
        publish()
        watch(180000)
      },stage,log)
      if(done)return session.cancel()
      id=session.room
      key=session.key
      await connect(session)
    }catch(error){
      if(chosen||done||ws)return
      if(session&&phase==='WEBRTC')useRelay('Не удалось согласовать WebRTC.')
      else report(error)
    }
}
function choose(f){
  if(!f||file||receiving)return
  if(f.size>limit)return status('Файл больше 256 МиБ. Выберите другой.')
  file=f
  $('join').hidden=true
  show(f.name,f.size)
  begin().catch(()=>stop('Не удалось начать передачу.'))
}
if(receiving){
  $('title').textContent='Получить файл'
  $('intro').textContent='Проверьте имя и размер перед приёмом. Не закрывайте вкладку до сохранения файла.'
  show('Ожидаем данные…',0)
  $('size').textContent=''
  $('action').hidden=true
  begin().catch(()=>stop('Не удалось открыть ссылку.'))
}else{

    $('join').hidden=false
    $('join').onsubmit=e=>{
      e.preventDefault()
      location.replace(base+'#'+$('digits').value)
      location.reload()
    }
    $('digits').oninput=e=>e.target.value=e.target.value.toUpperCase().replace(/[-\s]/g,'').slice(0,8)

  $('action').onclick=()=>$('pick').click()
  if(location.search==='?check'){
    $('action').textContent='Проверить создание кода'
    $('intro').textContent='Проверка с пустым тестовым файлом. Доступ к вашим файлам не требуется.'
    $('action').onclick=()=>choose(new File([],'test.txt'))
  }
  $('pick').onchange=e=>choose(e.target.files[0])
  $('zone').ondragover=e=>{e.preventDefault();$('zone').classList.add('over')}
  $('zone').ondragleave=()=>$('zone').classList.remove('over')
  $('zone').ondrop=e=>{e.preventDefault();$('zone').classList.remove('over');choose(e.dataTransfer.files[0])}
}


