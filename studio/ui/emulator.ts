import { $, btn, click, notice, dialog, actions, detail, open, close, el, input as field, button } from './view'
import { download, type Build } from './project'

type Hooks={
  ready:(grant:string)=>void, closed:()=>void, changed:()=>void,
  log:(text:string,level?:'error'|'ok'|'muted')=>void,
}
type Point={x:number,y:number}
type Action=(Point&{type:'tap'})|(Point&{type:'swipe',toX:number,toY:number,duration:number})|{type:'key',key:string}
type Request={action:'input',input:Action}|{action:'start'|'install',id:string,confirm:true}|{action:'logs'}
type LogPage={lines:string[],truncated?:boolean,message?:string}

export function sdkView(hooks:Hooks){
  const img=$<HTMLImageElement>('sdkScreen')
  let connection:WebSocket|undefined,url='',timer=0,waiting=false,live=false,decoding=false
  let pointer:{id:number,at:Point,time:number}|undefined
  let queue:Request[]=[]
  let state='',resolution=''
  let showLogs:((page:LogPage)=>void)|undefined
  function viewLogs(){
    if(!live||dialog.open)return
    open('Android app logs','Recent Logcat entries for this app on the temporary emulator. Refresh for new entries.')
    const query=field('Filter logs','','Search messages or tags')
    const count=el('small')
    const output=el('pre','appLogs')
    detail.append(count,output)
    let page:LogPage={lines:[]}
    function render(){
      const term=query.value.trim().toLowerCase()
      const lines=term?page.lines.filter(line=>line.toLowerCase().includes(term)):page.lines
      output.textContent=page.message||(lines.join('\n')||(term?'No matching entries.':'No recent entries for this app.'))
      count.textContent=lines.length+' of '+page.lines.length+' lines'+(page.truncated?' · Older entries omitted':'')
      output.scrollTop=output.scrollHeight
    }
    query.oninput=render
    const refresh=button('Refresh',()=>{
      if(!live||refresh.disabled)return
      refresh.disabled=true
      count.textContent='Reading app logs…'
      queue.push({action:'logs'})
      pump()
    },'RefreshCw','outlined')
    actions.append(refresh,button('Done',close,undefined,'primary'))
    showLogs=result=>{page=result;refresh.disabled=false;render()}
    dialog.addEventListener('close',()=>{
      showLogs=undefined
      output.remove()
      page={lines:[]}
      query.value=''
      queue=queue.filter(item=>item.action!=='logs')
    },{once:true})
    refresh.click()
  }
  function status(text:string){
    state=text
    $('sdkState').hidden=!text
    $('sdkState').querySelector('span')!.textContent=text
    hooks.changed()
  }
  function ui(enabled:boolean){
    for(const id of ['sdk','sdkName','sdkControls'])$(id).hidden=!enabled
    $('preview').classList.toggle('deviceSession',enabled)
    btn('sdkBack').disabled=!live
    btn('sdkLogs').disabled=!live
    btn('sdkShot').disabled=!url
  }
  function end(){
    if(!connection)return
    const old=connection
    connection=undefined
    clearTimeout(timer)
    old.close()
    if(showLogs)close()
    pointer=undefined
    queue=[]
    state='';resolution=''
    waiting=live=decoding=false
    img.hidden=true
    img.removeAttribute('src')
    if(url)URL.revokeObjectURL(url)
    url=''
    ui(false)
    hooks.closed()
  }
  function fail(message:string){
    end()
    hooks.log(message,'error')
    notice(message,true)
  }
  // At most one ADB operation in flight. Input takes priority over the next
  // frame and the tab only requests frames while the screen is visible.
  function pump(){
    clearTimeout(timer)
    const ws=connection
    if(!ws||ws.readyState!==1||waiting||decoding)return
    const next=queue.shift()
    if(next){
      waiting=true
      ws.send(JSON.stringify(next))
    }else if(live&&!document.hidden&&$('stage').clientHeight){
      waiting=true
      ws.send(JSON.stringify({action:'frame'}))
    }else if(live)timer=window.setTimeout(pump,600)
  }
  async function draw(ws:WebSocket,blob:Blob){
    const next=URL.createObjectURL(blob)
    const probe=new Image()
    probe.src=next
    decoding=true
    try{
      await probe.decode()
      if(ws!==connection){URL.revokeObjectURL(next);return}
      const old=url
      url=next
      img.src=next;img.hidden=false
      if(old)URL.revokeObjectURL(old)
      const size=probe.naturalWidth+' × '+probe.naturalHeight+' px'
      if(state||size!==resolution){resolution=size;status('')}
      btn('sdkShot').disabled=false
    }catch{
      URL.revokeObjectURL(next)
      if(ws===connection)fail('Could not decode the Android screen.')
    }finally{
      if(ws===connection){
        decoding=false
        if(queue.length)pump()
        else timer=window.setTimeout(pump,175)
      }
    }
  }
  function install(build:Build){
    if(build.platform!=='android'||build.format!=='apk'||build.external)throw new Error('Build the Android app from source first.')
    const first=!connection
    if(first){
      const ws=connection=new WebSocket('ws://'+location.host+'/studio/emulator')
      $('sdkName').textContent='Android SDK emulator'
      ws.onopen=pump
      ws.onclose=()=>{if(connection===ws)fail('The SDK emulator session ended.')}
      ws.onmessage=e=>{
        if(connection!==ws)return
        waiting=false
        if(e.data instanceof Blob){void draw(ws,e.data);return}
        const reply=JSON.parse(e.data)
        if(reply.type==='error')return fail(reply.message)
        if(reply.type==='logs')showLogs?.(reply)
        if(reply.type==='progress'){
          waiting=true;status(reply.message);hooks.log(reply.message,'muted');return
        }
        if(reply.type==='ready'){
          live=true
          $('sdkName').textContent=reply.name+' · SDK emulator'
          hooks.log(reply.detail,'ok')
          hooks.ready(reply.grant)
          status('Opening '+build.app.name+'…')
          ui(true)
        }
        if(reply.type==='wait'){
          if(reply.code==='APP_NOT_FOREGROUND'){
            status('Waiting for the app to return. Run to reopen it.')
            img.hidden=true
            queue=queue.filter(item=>item.action!=='input')
          }else notice(reply.message,true)
          if(!queue.length){timer=window.setTimeout(pump,1200);return}
        }
        pump()
      }
    }
    live=false
    ui(true)
    status(first?'Connecting to Android…':'Updating app…')
    queue=[{action:first?'start':'install',id:build.id,confirm:true}]
    pump()
  }
  function input(action:Action){
    if(!live||img.hidden)return
    if(queue.length>=24){notice('The emulator is still processing input.');return}
    queue.push({action:'input',input:action})
    pump()
  }
  const point=(e:PointerEvent)=>{
    const r=img.getBoundingClientRect()
    const bound=(n:number)=>Math.max(0,Math.min(1,n))
    return {x:bound((e.clientX-r.left)/r.width),y:bound((e.clientY-r.top)/r.height)}
  }
  img.onpointerdown=e=>{
    if(!e.isPrimary||e.button!==0||!live)return
    e.preventDefault()
    img.focus({preventScroll:true})
    img.setPointerCapture(e.pointerId)
    pointer={id:e.pointerId,at:point(e),time:e.timeStamp}
  }
  img.onpointerup=e=>{
    if(!pointer||e.pointerId!==pointer.id)return
    const {at,time}=pointer
    pointer=undefined
    const to=point(e),duration=Math.min(2000,Math.max(1,Math.round(e.timeStamp-time)))
    if(duration<450&&Math.hypot(at.x-to.x,at.y-to.y)<.012)input({type:'tap',...at})
    else input({type:'swipe',...at,toX:to.x,toY:to.y,duration})
  }
  img.onpointercancel=img.onlostpointercapture=()=>{pointer=undefined}
  img.onkeydown=e=>{
    if(e.ctrlKey||e.altKey||e.metaKey||e.key==='Tab')return
    const key=e.key==='Escape'?'Back':e.key
    if(!/^[a-z0-9 .,/=-]$/.test(key)&&!['Enter','Backspace','Back','Delete','ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(key))return
    e.preventDefault()
    input({type:'key',key})
  }
  click('sdkExit',end)
  click('sdkLogs',viewLogs)
  click('sdkBack',()=>input({type:'key',key:'Back'}))
  click('sdkShot',()=>{if(url)download(url,'Android-emulator.png')})
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)pump()})
  window.addEventListener('pagehide',end)
  return {active:()=>!!connection,ready:()=>live,end,install,
    state:()=>state||'Android SDK',resolution:()=>resolution}
}
