import { $, button, click, el, icon, notice, message, changeIcon, menu } from './view'
import { relative, type Issue, type Workspace } from './project'
import type {Preview} from './preview'
import { networkEntry, inspectStorage } from './inspector'
import makeStudioUiPanels from '../../runtime/wasm/studio-ui-panels.mjs'

const uiPanels = makeStudioUiPanels({})

export const clampPaneWidth = (value:number,mainWidth:number,explorerWidth:number) =>
  uiPanels.clamp_preview_width(value,mainWidth,explorerWidth)
export const clampPaneHeight = (value:number,mainHeight:number) =>
  uiPanels.clamp_console_height(value,mainHeight)
export const paneHeight = (value:number,mainHeight:number,folded:boolean) =>
  uiPanels.console_height(value,mainHeight,folded)
export const previewWidthByKey = (value:number,key:string,mainWidth:number,explorerWidth:number) =>
  uiPanels.preview_resize_by_key(value,key,mainWidth,explorerWidth)
export const consoleHeightByKey = (value:number,key:string,mainHeight:number) =>
  uiPanels.console_resize_by_key(value,key,mainHeight)
export const defaultPreviewPercent = (viewportWidth:number) => uiPanels.preview_default_percent(viewportWidth)
export const defaultConsoleHeight = (viewportHeight:number,viewportWidth:number) =>
  uiPanels.console_default_height(viewportHeight,viewportWidth)
export const clearPreviewAt = (workWidth:number) => uiPanels.should_clear_preview(workWidth)

type Entry={time:string,text:string,level:'ok'|'warn'|'error'|'muted'|''}
type DebugEvent={type:string,message?:string,path?:string,line?:number,stack?:string[],locals?:Record<string,string>,threads?:string[]}
type Tools={workspace:()=>Workspace,preview:Preview,go:(path:string,line:number,column?:number)=>void,deploy:()=>unknown}

export function createPanels(tools:Tools){
  const {preview}=tools, panel=$('console'), out=$('output')
  const logs:Entry[]=[], traffic:NonNullable<ReturnType<typeof networkEntry>>[]=[]
  let current='log',issues:Issue[]=[],seq=0,refreshTimer=0
  let socket:WebSocket|undefined,grant:string|undefined,debug:DebugEvent|undefined
  const row=(text:string,value:string)=>{
    const item=el('div','kv')
    item.append(el('span','muted',text),el('span','',value))
    out.append(item)
  }
  const note=(text:string)=>out.append(el('small','',text))
  function addLine(entry:Entry){
    const line=el('div','entry')
    line.append(el('time','',entry.time),el('span',entry.level,entry.text))
    out.append(line)
    while(out.childElementCount>300)out.firstElementChild?.remove()
  }
  function log(text:string,level:Entry['level']=''){
    const entry={time:new Date().toTimeString().slice(0,8),text:text.slice(0,8192),level}
    logs.push(entry)
    if(logs.length>300)logs.shift()
    if(current==='log'){
      const follow=out.scrollHeight-out.scrollTop-out.clientHeight<30
      if(logs.length===1)out.replaceChildren()
      addLine(entry)
      if(follow)out.scrollTop=out.scrollHeight
    }
  }
  function event(kind:string,data:unknown){
    const record=networkEntry(kind,data)
    if(record){
      traffic.push(record)
      if(traffic.length>150)traffic.shift()
      if(current==='network')render()
      return
    }
    if(/^(?:ios\.)?(?:log|console|stdout|stderr|exception|warning|error|storage|audio)$/.test(kind)){
      const line=typeof data==='string'?data:(data as {message?:string})?.message
      if(typeof line==='string')log(line,kind.endsWith('error')?'error':'')
    }
  }
  function setProblems(next:Issue[]){
    issues=next
    $('count').textContent=String(next.length)
    $('count').classList.toggle('bad',next.some(issue=>issue.severity==='error'))
    if(current==='problems')render()
  }
  function fold(collapse:boolean){
    panel.classList.toggle('folded',collapse)
    panel.style.height=collapse?uiPanels.console_folded_height()+'px':''
    changeIcon('collapse',collapse?'ChevronUp':'ChevronDown',collapse?'Show developer tools':'Collapse developer tools')
  }
  function show(name:string){
    current=name
    fold(false)
    for(const b of $('panels').querySelectorAll('button'))b.classList.toggle('active',b.dataset.tab===current)
    $('panels').querySelector('.active')?.scrollIntoView({block:'nearest',inline:'nearest'})
    preview.highlight()
    render()
  }
  function render(){
    const token=++seq
    const previous=out.scrollTop
    out.replaceChildren()
    const clearable=current==='log'||current==='network'
    changeIcon('clear',clearable?'Trash2':'RefreshCw',clearable?'Clear '+(current==='log'?'console':'network history'):'Refresh '+current)
    if(current==='log'){
      for(const entry of logs)addLine(entry)
      if(!logs.length)note('Build results and runtime messages appear here.')
      out.scrollTop=out.scrollHeight
    }else if(current==='problems'){
      if(!issues.length)note('No compiler diagnostics.')
      for(const i of issues){
        const b=button('',()=>tools.go(i.path,i.line,i.column),undefined,'row')
        const badge=el('span',i.severity==='error'?'error':'warn')
        badge.append(icon('CircleAlert'))
        b.append(badge,el('span','',i.message),el('em','',relative(i.path)+' · '+i.line+':'+i.column))
        out.append(b)
      }
    }else if(current==='inspect'){
      if(!preview.running)return note('Run an app to inspect its controls.')
      const {controls,text}=preview.inspect()
      if(!controls.length&&!text.length)note('This screen does not expose any controls yet.')
      for(const c of controls){
        const b=button(c.label||c.role||'Control',()=>preview.tap(c),'Crosshair','row')
        b.disabled=!!c.disabled||preview.paused
        b.onpointerenter=b.onfocus=()=>preview.highlight(c)
        b.onpointerleave=b.onblur=()=>preview.highlight()
        out.append(b)
      }
      for(const value of text)if(!controls.some(c=>c.label===value))note(value)
      out.scrollTop=previous
    }else if(current==='network'){
      if(!traffic.length)note('No requests captured. Request bodies and credentials stay hidden.')
      for(const item of traffic)row(item.method+'  '+item.status,item.url+'  '+item.detail)
    }else if(current==='storage'){
      const app=preview.app
      if(!app)return note('Run the app to see its saved data.')
      note('Reading saved app data…')
      void inspectStorage(app).then(report=>{
        if(token!==seq||preview.app!==app)return
        out.replaceChildren()
        if(!report.rows.length)note('No supported saved values yet.')
        for(const {key,value} of report.rows)row(key,value)
        for(const text of report.notes)note(text)
        out.scrollTop=previous
      }).catch(e=>{if(token===seq)out.textContent=message(e)})
    }else renderDebug()
  }
  function schedule(){
    if(current!=='inspect'&&current!=='storage')return
    clearTimeout(refreshTimer)
    refreshTimer=window.setTimeout(()=>{if(current==='inspect'||current==='storage')render()},current==='storage'?380:100)
  }
  function breakpoints(){
    return Object.entries(tools.workspace().breakpoints).flatMap(([path,lines])=>
      /^android\/.+\.(kt|java)$/.test(path)?lines.map(line=>({path:relative(path),line})):[])
  }
  function detach(clearGrant=false){
    if(clearGrant)grant=undefined
    const old=socket
    socket=undefined
    debug=undefined
    old?.close()
    if(current==='debug')render()
  }
  function send(action:string){
    if(socket?.readyState!==1)throw new Error('Attach the Android debugger first.')
    socket.send(JSON.stringify({action}))
  }
  function attach(){
    if(!grant||socket)return
    const ws=socket=new WebSocket('ws://'+location.host+'/studio/debug')
    ws.onopen=()=>ws.send(JSON.stringify({action:'attach',grant,breakpoints:breakpoints()}))
    ws.onmessage=e=>{
      if(ws!==socket)return
      const info=JSON.parse(e.data) as DebugEvent
      if(info.message)log(info.message,info.type==='error'?'error':'muted')
      if(info.type==='log')return
      debug=info
      if(info.type==='paused'){
        const paths=Object.keys(tools.workspace().android||{}).filter(p=>p===info.path||p.endsWith('/'+info.path))
        if(paths.length===1&&info.line)tools.go('android/'+paths[0],info.line)
        show('debug')
      }else if(current==='debug')render()
      if(info.type==='error'||info.type==='end'){
        if(info.type==='error')notice(info.message||'Unable to attach',true)
        detach()
      }
    }
    ws.onclose=()=>{
      if(socket!==ws)return
      log('Android debugger disconnected.','muted')
      detach()
    }
    render()
  }
  function renderDebug(){
    const points=breakpoints()
    const controls=el('div','debug')
    if(!grant)controls.append(button('Deploy',tools.deploy,'SmartphoneCharging','outlined'))
    else if(!socket)controls.append(button('Attach debugger',attach,'Bug','outlined'))
    else{
      if(debug?.type==='paused'){
        controls.append(button('Resume',()=>send('resume'),'Play'),button('Step over',()=>send('step'),'StepForward'))
      }else if(debug)controls.append(button('Pause',()=>send('pause'),'Pause'))
      controls.append(button('Detach',()=>detach(),'Power'))
    }
    out.append(controls)
    if(!tools.workspace().android)note('Use Xcode to debug a native iOS target.')
    else if(!grant)note('Choose Android, then deploy to an emulator or phone to debug. Click a Java or Kotlin line number to set a breakpoint.')
    else if(!socket)note('Attach to the installed Android build. A breakpoint applies when you attach.')
    else note(debug?.message||'Connecting to Android…')
    if(debug?.locals)for(const [key,value]of Object.entries(debug.locals))row(key,value)
    if(debug?.stack)for(const text of debug.stack)note(text)
    for(const p of points)out.append(button(p.path+' · '+p.line,()=>tools.go('android/'+p.path,p.line),'Crosshair','row'))
  }
  for(const item of $('panels').querySelectorAll('button'))click(item,()=>show(item.dataset.tab!))
  click('panelMenu',()=>menu($('panelMenu'),[
    ['Console','SquareTerminal',()=>show('log')],['Problems','CircleAlert',()=>show('problems')],
    ['Inspect','Crosshair',()=>show('inspect')],['Storage','Database',()=>show('storage')],
    ['Network','Globe',()=>show('network')],['Debug','Bug',()=>show('debug')]
  ]))
  click('collapse',()=>fold(!panel.classList.contains('folded')))
  click('clear',()=>{
    if(current==='log')logs.length=0
    if(current==='network')traffic.length=0
    render()
  })
  return {
    log,show,event,render,detach,schedule,setProblems,fold,
    recent:()=>logs.slice(-80),
    forPath:(path:string)=>issues.filter(i=>i.path===path),
    clearPlatform:(os:string)=>setProblems(issues.filter(i=>!i.path.startsWith(os+'/'))),
    installed:(id:string)=>{detach();grant=id;show('debug')},
    breakpointsChanged:()=>{
      if(socket){detach();notice('Reattach to use the new breakpoints.')}
      if(current==='debug')render()
    },
    reset:()=>{
      detach(true);logs.length=0;traffic.length=0;setProblems([]);show('log')
    }
  }
}
