const $ = id => document.getElementById(id)
const base = location.origin + location.pathname
const token=location.hash.slice(1)
const receiving = !!token
const local = location.hostname === 'localhost' || location.hostname === '127.0.0.1'
const endpoint=local&&location.protocol==='http:'?'http://127.0.0.1:8790/':location.origin+'/'
let session
const enc = new TextEncoder(), dec = new TextDecoder()
const limit = 256*1024*1024
let id,key,file,active,timer,started,done=false,ready=false
const status = s => $('status').textContent=s
let phase='MODULE',operation='',step='START'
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
const waits={
  START:'Не удалось начать обмен с сервисом подключения.',
  WAIT_JOIN:'Вход получателя не подтверждён. Проверьте код на втором устройстве.',
  KEY:'Не завершилось согласование ключа.',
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
  log('TIMEOUT',step+' '+phase+' '+operation,true)
  stop(waits[step]+' ['+step+']')
}
function report(error){
  if(done)return
  if(error.message==='expired'||error.http===410&&operation!=='join')return timeout()
  const label=phase+(operation?' · '+operation:'')+(error.http?' · HTTP '+error.http:'')
  const messages={
    MODULE:'Не удалось загрузить модуль подключения. Обновите страницу.',
    CRYPTO:'В браузере недоступна Web Crypto. Откройте сайт по HTTPS в актуальном браузере.',
    WASM_LOAD:'Не удалось загрузить pake.wasm.',
    WASM:'Не удалось запустить WebAssembly. Проверьте поддержку WebAssembly в браузере.',
    SPAKE2:'Не удалось создать ключи SPAKE2. Обновите страницу.',
    BUSY:'Все выбранные комнаты заняты. Повторите попытку через минуту.',
    KEY:'Не удалось согласовать ключ. Создайте новый код.',
    SIGNAL_NETWORK:error.name==='AbortError'?'Cloudflare не ответил за 15 секунд.':'Браузер не получил доступ к сервису передачи. Проверьте доступность сервиса.',
    SIGNAL_FORMAT:'Сервис подключения вернул неожиданный ответ вместо данных сеанса.',
  }
  const http={429:'Слишком много подключений. Подождите минуту.',410:'Код не подошёл или истёк. Запросите новый код.',403:operation==='join'?'Код не подошёл или уже занят. Запросите новый код.':'Доступ к сервису подключения отклонён.'}
  const message=error.http?(http[error.http]||'Сервер отклонил запрос. Повторите попытку позже.'):messages[phase]
  log('ERROR',step+' '+label,true)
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
  status(message)
  $('check').hidden=true
  session?.cancel()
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
async function connect(){
  const block=15*1024,batch=16
  const transport='HTTPS'
  $('mode').textContent=transport
  hideInvite()
  $('action').hidden=true
  watch(40000)
  log('CHANNEL_OPEN',transport)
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
  let tx=0,rx=0,offset=0,meta,parts=[],challenge
  const params=(iv,direction,n)=>({name:'AES-GCM',iv,additionalData:enc.encode([id,transport,direction,n].join('/'))})
  async function write(bytes){
    const iv=crypto.getRandomValues(new Uint8Array(12))
    const seq=tx++
    const raw=await crypto.subtle.encrypt(params(iv,+receiving,seq),key,bytes)
    const packet=new Uint8Array(12+raw.byteLength)
    packet.set(iv);packet.set(new Uint8Array(raw),12)
    await session.packet(seq,packet.buffer)
  }
  const control=obj=>write(enc.encode(JSON.stringify(obj)))
  function select(){
    active=write
    $('action').hidden=$('link').hidden=true
    hideInvite()
    watch(300000)
  }
  function fail(error){
    if(done)return
    log('HTTP_ERROR',step+' '+(error.http||error.name),true)
    if(error.http===410)return stop('Передача прервана. Сеанс закрыт или истёк. Проверьте журнал отправителя и создайте новый код. [HTTPS 410]')
    stop(error.http===429?'Исчерпан лимит запросов. [HTTP 429]':
      'Передача прервана. Проверьте соединение и ссылку. [HTTPS '+(error.http||error.name)+']')
  }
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
        if(meta.block!==block||meta.batch!==batch)throw Error()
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
          try{await control({challenge,name:file.name,size:file.size,block,batch})}catch(e){fail(e)}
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
      const group=await file.slice(offset,end).arrayBuffer()
      // Assign sequence numbers synchronously, before encryption can reorder requests.
      const uploads=[]
      do{
        const start=uploads.length*block
        uploads.push(write(group.slice(start,start+block)))
      }while(uploads.length*block<group.byteLength)
      await Promise.all(uploads)
      offset=end
    }else{
      if(!started||bytes.byteLength!==Math.min(block,meta.size-offset))throw Error()
      if(offset===0||parts.length%32===0)log('BLOCK','read '+(rx-1)+' bytes='+bytes.byteLength)
      parts.push(bytes)
      offset+=bytes.byteLength
      progress(offset,meta.size)
      if(offset===meta.size){
        $('save').href=URL.createObjectURL(new Blob(parts,{type:'application/octet-stream'}))
        $('save').download=meta.name.replace(/[\\/\x00-\x1f\u202a-\u202e]/g,'_')
        $('save').hidden=false
        parts=[]
        await control({complete:offset})
        stop('Файл получен и проверен ✓')
      }else if(parts.length%batch===0)await control({next:offset})
    }
  }
  try{
    if(receiving){
      challenge=crypto.randomUUID()
      await control({hello:challenge})
    }
    let delay=100
    while(!done){
      const data=await session.packet(rx)
      if(done)return
      if(!data){
        await new Promise(resolve=>setTimeout(resolve,delay))
        delay=Math.min(1500,delay*2)
        continue
      }
      delay=100
      try{
        // Poll only the first packet while waiting for the next group.
        const count=receiving&&started?Math.min(batch,Math.ceil((meta.size-offset)/block)):1
        const rest=Array.from({length:count-1},(_,i)=>rx+i+1)
        const packets=await Promise.all(rest.map(async n=>{
          let wait=100
          while(!done){
            const part=await session.packet(n)
            if(part)return part
            await new Promise(resolve=>setTimeout(resolve,wait))
            wait=Math.min(1500,wait*2)
          }
        }))
        for(const part of [data,...packets]){
          if(done)return
          await receive(part)
        }
      }
      catch(e){
        if(e.name==='OperationError'||e.name==='SyntaxError'||e.message===''){
          log('INVALID_PACKET','packet '+(rx-1),true)
          stop('Ошибка проверки данных. Код не подошёл или пакет повреждён.')
        }else fail(e)
      }
    }
  }catch(e){fail(e)}
}
async function begin(){
  log('START','Версия 10')
  $('reset').hidden=false
  $('action').disabled=true
  status('Подключаемся…')
  watch(180000)
  if(receiving)history.replaceState(null,'',base)
  if(receiving&&!/^[0-9]{2}[2-9A-HJ-NP-Z]{6}$/.test(token))return stop('Неверный код. Попросите новый.')
    try{
      const {pair}=await import('./pair.js?v=10')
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
      await connect()
    }catch(error){
      report(error)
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
