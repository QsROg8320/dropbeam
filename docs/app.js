const $ = id => document.getElementById(id)
const base = location.origin + location.pathname
const token = location.hash.slice(1)
const receiving = !!token
const local = location.hostname === 'localhost' || location.hostname === '127.0.0.1'
// Set only to a trusted WSS endpoint operated by your organization.
const relay = local ? 'ws://' + location.host : ''
const options = local ? {host:location.hostname,port:9000,path:'/peer',secure:false,config:{iceServers:[]}} :
  {secure:true,config:{iceServers:[{urls:'stun:stun.l.google.com:19302'}]}}
const enc = new TextEncoder(), dec = new TextDecoder()
const limit = 256*1024*1024, block = 12288
let id,key,file,peer,socket,active,timer,started,done=false,ready=false
const status = s => $('status').textContent=s
const show = (name,size) => {
  $('name').textContent=name
  $('size').textContent=size.toLocaleString('ru')+' байт'
}
$('reset').href=base
function stop(message){
  if(done)return
  done=true
  clearTimeout(timer)
  status(message)
  $('action').hidden=$('link').hidden=true
  $('reset').hidden=false
  $('reset').textContent='Новая передача'
  socket?.close()
  peer?.destroy()
}
function watch(ms=60000){
  clearTimeout(timer)
  timer=setTimeout(()=>stop('Время ожидания истекло. Создайте новую ссылку.'),ms)
}
function publish(){
  if(ready||done||receiving)return
  ready=true
  $('link').hidden=false
  $('action').disabled=false
  $('action').textContent='Скопировать ссылку'
  $('action').onclick=async()=>{
    try{await navigator.clipboard.writeText($('link').value);$('action').textContent='Ссылка скопирована ✓'}
    catch{$('link').select();status('Скопируйте выделенную ссылку вручную.')}
  }
  status('Ожидаем получателя. У кого есть ссылка, у того есть ключ.')
  watch(900000)
}
function progress(n,total){
  $('bar').hidden=false
  $('bar').value=total?n/total:1
  const speed=n/Math.max(1,performance.now()-started)*1000/1048576
  status(Math.floor($('bar').value*100)+'% · '+speed.toFixed(1)+' МиБ/с')
}
function channel(transport,send,onData,onClose){
  if(done||active)return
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
    $('mode').textContent=transport
    $('action').hidden=$('link').hidden=true
    $('link').value=''
    watch(300000)
    if(transport==='WebRTC')socket?.close()
    else peer?.destroy()
  }
  const fail=()=>{if(active===write||!active)stop('Передача прервана. Проверьте соединение и ссылку.')}
  onClose(()=>{if(active===write){if(verified)stop('Файл получен и проверен ✓');else fail()}})
  async function receive(data){
    if(done||(active&&active!==write))return
    const packet=new Uint8Array(data)
    const bytes=await crypto.subtle.decrypt(params(packet.slice(0,12),+!receiving,rx++),key,packet.slice(12))
    if(done||(active&&active!==write))return
    const json=()=>JSON.parse(dec.decode(bytes))
    if(!active){
      if(receiving){
        meta=json()
        if(meta.challenge!==challenge||typeof meta.name!=='string'||!Number.isSafeInteger(meta.size)||meta.size<0||meta.size>limit)throw Error()
        select()
        show(meta.name,meta.size)
        status('Принимайте файлы только от знакомых отправителей.')
        $('action').hidden=false
        $('action').disabled=false
        $('action').textContent='Принять файл'
        $('action').onclick=()=>{
          $('action').hidden=true
          started=performance.now()
          watch()
          control({next:0}).catch(fail)
        }
      }else{
        challenge=json().hello
        if(typeof challenge!=='string')throw Error()
        select()
        status('Ждём согласия получателя…')
        await control({challenge,name:file.name,size:file.size})
      }
      return
    }
    watch()
    if(!receiving){
      const ack=json()
      if(ack.complete===file.size && offset===file.size){
        progress(offset,file.size)
        return stop('Получатель подтвердил приём файла ✓')
      }
      if(ack.next!==offset)throw Error()
      started??=performance.now()
      progress(offset,file.size)
      const end=Math.min(offset+block*32,file.size)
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
      }else if(parts.length%32===0)await control({next:offset})
    }
  }
  onData(data=>{chain=chain.then(()=>receive(data)).catch(()=>stop('Ошибка проверки данных. Передача остановлена.'))})
  if(receiving){
    challenge=crypto.randomUUID()
    control({hello:challenge}).catch(fail)
  }
}
function fallback(){
  if(!relay||active||done||socket)return
  socket=new WebSocket(relay+'/'+id+'/'+(receiving?'get':'put'))
  socket.binaryType='arraybuffer'
  socket.onopen=()=>{
    channel('Relay',b=>socket.send(b),f=>socket.onmessage=e=>f(e.data),f=>socket.onclose=f)
    publish()
  }
}
function connect(c){
  c.on('error',fallback)
  c.on('open',()=>channel('WebRTC',b=>c.send(b),f=>c.on('data',f),f=>c.on('close',f)))
}
async function begin(){
  $('reset').hidden=false
  $('action').disabled=true
  status('Подключаемся…')
  watch(35000)
  let secret
  if(receiving){
    if(!/^[a-f0-9-]{36}\.[A-Za-z0-9_-]{43}$/.test(token))return stop('Неверная ссылка.')
    ;[id,secret]=token.split('.')
    history.replaceState(null,'',base)
  }else{
    id=crypto.randomUUID()
    secret=btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replaceAll('+','-').replaceAll('/','_').slice(0,43)
    $('link').value=base+'#'+id+'.'+secret
  }
  key=await crypto.subtle.importKey('raw',Uint8Array.from(atob(secret.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0)),'AES-GCM',false,['encrypt','decrypt'])
  if(!receiving)fallback()
  else setTimeout(fallback,8000)
  peer=new Peer(receiving?crypto.randomUUID():id,options)
  peer.on('error',()=>{if(relay)fallback();else if(!active)stop('Соединение недоступно. Проверьте сеть и вкладку отправителя.')})
  peer.on('open',()=>receiving?connect(peer.connect(id,{reliable:true,serialization:'raw'})):publish())
  if(!receiving)peer.on('connection',connect)
}
function choose(f){
  if(!f||file||receiving)return
  if(f.size>limit)return status('Файл больше 256 МиБ. Выберите другой.')
  file=f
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
  $('action').onclick=()=>$('pick').click()
  $('pick').onchange=e=>choose(e.target.files[0])
  $('zone').ondragover=e=>{e.preventDefault();$('zone').classList.add('over')}
  $('zone').ondragleave=()=>$('zone').classList.remove('over')
  $('zone').ondrop=e=>{e.preventDefault();$('zone').classList.remove('over');choose(e.dataTransfer.files[0])}
}

