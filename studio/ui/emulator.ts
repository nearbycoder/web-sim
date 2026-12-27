import { $, btn, click, notice, dialog, actions, detail, open, close, el, input as field, button } from './view'
import { download, type Build } from './project'
import makeStudioUiSimulator from '../../runtime/wasm/studio-ui-simulator.mjs'

const core = makeStudioUiSimulator({})

type Hooks={
  ready:(grant:string)=>void, closed:()=>void, changed:()=>void,
  log:(text:string,level?:'error'|'ok'|'muted')=>void,
}
type Point={x:number,y:number}
type Request={action:'input'|'start'|'install'|'logs',payload:string}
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
      output.textContent=page.message||(lines.join('\n')||core.logs_empty(term.length>0))
      count.textContent=core.logs_count(lines.length,page.lines.length,!!page.truncated)
      output.scrollTop=output.scrollHeight
    }
    query.oninput=render
    const refresh=button('Refresh',()=>{
      if(!live||refresh.disabled)return
      refresh.disabled=true
      count.textContent='Reading app logs…'
      queue.push({action:'logs',payload:core.command_logs()})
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
      ws.send(next.payload)
    }else if(live&&!document.hidden&&$('stage').clientHeight){
      waiting=true
      ws.send(core.command_frame())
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
      const size=core.resolution_label(probe.naturalWidth,probe.naturalHeight)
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
          $('sdkName').textContent=core.sdk_session_name(reply.name)
          hooks.log(reply.detail,'ok')
          hooks.ready(reply.grant)
          status(core.status_opening(build.app.name))
          ui(true)
        }
        if(reply.type==='wait'){
          if(reply.code==='APP_NOT_FOREGROUND'){
            status(core.status_wait_foreground())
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
    status(first?core.status_connecting():core.status_updating())
    queue=[{action:first?'start':'install',payload:first?core.command_start(build.id):core.command_install(build.id)}]
    pump()
  }
  function inputPayload(payload:string){
    if(!live||img.hidden)return
    if(queue.length>=24){notice('The emulator is still processing input.');return}
    queue.push({action:'input',payload})
    pump()
  }
  const point=(e:PointerEvent)=>{
    const r=img.getBoundingClientRect()
    return {
      x:core.unit_coordinate((e.clientX-r.left)/r.width),
      y:core.unit_coordinate((e.clientY-r.top)/r.height),
    }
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
    const to=point(e)
    inputPayload(core.command_pointer(at.x,at.y,to.x,to.y,e.timeStamp-time))
  }
  img.onpointercancel=img.onlostpointercapture=()=>{pointer=undefined}
  img.onkeydown=e=>{
    if(e.ctrlKey||e.altKey||e.metaKey||e.key==='Tab')return
    const payload=core.command_key(e.key)
    if(!payload)return
    e.preventDefault()
    inputPayload(payload)
  }
  click('sdkExit',end)
  click('sdkLogs',viewLogs)
  click('sdkBack',()=>inputPayload(core.command_key('Back')))
  click('sdkShot',()=>{if(url)download(url,'Android-emulator.png')})
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)pump()})
  window.addEventListener('pagehide',end)
  return {active:()=>!!connection,ready:()=>live,end,install,
    state:()=>state||core.status_fallback(),resolution:()=>resolution}
}
