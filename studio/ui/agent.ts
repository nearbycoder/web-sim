import type { Preview } from './preview'
import { $, ask, notice, message } from './view'
import { hash, paths, source, type Platform, type Workspace } from './project'

type Hooks={
  workspace:()=>Workspace, target:()=>Platform, preview:Preview, events:()=>unknown,
  run:(platform:Platform)=>Promise<unknown>, write:(path:string,text:string)=>Promise<void>,
}
type Payload={path:string,expected:string,text:string,platform:Platform,x:number,y:number,label?:string}

export function agentAccess(hooks:Hooks) {
  let socket:WebSocket|undefined
  const {preview}=hooks
  function close(){
    const ws=socket
    socket=undefined
    ws?.close()
    $('agentBadge').classList.remove('on')
    $('agentBadge').textContent='Off'
    $('agent').ariaPressed='false'
  }
  async function toggle(){
    if(socket){close();notice('Agent access is off.');return}
    const current=hooks.workspace()
    if(!current.trusted)throw new Error('Review and run the imported project before enabling access.')
    if(!await ask('Enable local agent access?',
      'Local tools running under your account can read and edit this project, build it, and interact with its preview. This tab disconnects when you switch projects or close it. Agents cannot deploy to a device or publish an app.',
      'Enable access')||hooks.workspace()!==current)return
    const ws=socket=new WebSocket('ws://'+location.host+'/studio/agent/browser')
    $('agentBadge').textContent='…'
    ws.onopen=()=>{
      if(socket!==ws)return
      ws.send(JSON.stringify({type:'ready',name:current.app.name}))
      $('agentBadge').classList.add('on')
      $('agentBadge').textContent='On'
      $('agent').ariaPressed='true'
      notice('Local agents can now use '+current.app.name+'.')
    }
    ws.onclose=()=>{if(socket===ws){close();notice('The local agent disconnected. Access is off.')}}
    const active=()=>socket===ws&&ws.readyState===1&&hooks.workspace()===current
    async function dispatch(method:string,p:Payload){
      if(!active())throw new Error('Tab disconnected.')
      if(method==='status')return {app:current.app,platform:hooks.target(),file:current.focus,
        preview:preview.build?.platform,device:preview.device.name,running:preview.running,paused:preview.paused}
      if(method==='files')return {files:paths(current)}
      if(method==='events')return hooks.events()
      if(method==='run')return await hooks.run(p.platform)
      if(method==='write'||method==='read'){
        const text=source(current,p.path)
        if(typeof text!=='string')throw new Error('File not found.')
        const sha256=await hash(text)
        if(!active()||source(current,p.path)!==text)throw new Error('The file changed. Read it again.')
        if(method==='read')return {text,sha256}
        if(p.expected!==sha256)throw new Error('Stale source digest. Read the latest file.')
        await hooks.write(p.path,p.text)
        return {path:p.path,sha256:await hash(p.text)}
      }
      if(!preview.running)throw new Error('Build and run the app first.')
      if(method==='inspect'){
        const {text,controls}=preview.inspect()
        const {px,py,width,height}=preview.display
        return {text,width,height,controls:controls.map(c=>({...c,x:c.x*width/px,y:c.y*height/py,
          width:c.width*width/px,height:c.height*height/py}))}
      }
      if(method==='screenshot')return {base64:(await preview.snapshot()).split(',')[1]}
      if(method==='restart')preview.restart()
      else if(method==='tap')await preview.tap(p.label??{x:p.x,y:p.y})
      else if(method==='type'){
        if(!preview.session?.text||preview.paused)throw new Error('This session cannot accept text right now.')
        preview.session.text(p.text)
      }else throw new Error('Unknown command.')
      return {ok:true}
    }
    ws.onmessage=event=>{
      const {id,method,params}=JSON.parse(event.data)
      const reply=(value:object)=>{if(active())ws.send(JSON.stringify({id,...value}))}
      void dispatch(method,params).then(result=>reply({result}),e=>reply({error:message(e)}))
    }
  }
  return {close,toggle,enabled:()=>!!socket}
}
