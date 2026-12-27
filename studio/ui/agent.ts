import type { Preview } from './preview'
import { $, ask, notice, message } from './view'
import { hash, paths, source, type Platform, type Workspace } from './project'
import makeStudioUiBridge from '../../runtime/wasm/studio-ui-bridge.mjs'

const core=makeStudioUiBridge({})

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
    $('agentBadge').textContent=core.agent_badge(0)
    $('agent').ariaPressed=core.agent_pressed(0)
  }
  async function toggle(){
    if(socket){close();notice(core.agent_notice_off());return}
    const current=hooks.workspace()
    if(!current.trusted)throw new Error(core.agent_error_trusted())
    if(!await ask(core.agent_confirm_title(),core.agent_confirm_description(),core.agent_confirm_yes())||hooks.workspace()!==current)return
    const ws=socket=new WebSocket(core.agent_socket_url(location.host))
    $('agentBadge').textContent=core.agent_badge(1)
    ws.onopen=()=>{
      if(socket!==ws)return
      ws.send(core.agent_ready(current.app.name))
      $('agentBadge').classList.add('on')
      $('agentBadge').textContent=core.agent_badge(2)
      $('agent').ariaPressed=core.agent_pressed(2)
      notice(core.agent_notice_on(current.app.name))
    }
    ws.onclose=()=>{if(socket===ws){close();notice(core.agent_notice_disconnected())}}
    const active=()=>socket===ws&&ws.readyState===1&&hooks.workspace()===current
    async function dispatch(method:string,p:Payload){
      const action=core.agent_command(method)
      if(!active())throw new Error(core.agent_error_disconnected())
      if(action==='status')return JSON.parse(core.agent_status(current.app.id,current.app.name,hooks.target(),
        current.focus,!!preview.build,preview.build?.platform??'',preview.device.name,preview.running,preview.paused))
      if(action==='files')return {files:paths(current)}
      if(action==='events')return hooks.events()
      if(action==='run')return await hooks.run(p.platform)
      if(action==='write'||action==='read'){
        const text=source(current,p.path)
        if(typeof text!=='string')throw new Error(core.agent_error_missing_file())
        const sha256=await hash(text)
        if(!active()||source(current,p.path)!==text)throw new Error(core.agent_error_file_changed())
        if(action==='read')return {text,sha256}
        if(p.expected!==sha256)throw new Error(core.agent_error_stale_digest())
        await hooks.write(p.path,p.text)
        return {path:p.path,sha256:await hash(p.text)}
      }
      if(!preview.running)throw new Error(core.agent_error_not_running())
      if(action==='inspect'){
        const {text,controls}=preview.inspect()
        const {px,py,width,height}=preview.display
        return {text,width,height,controls:controls.map(c=>({...c,x:c.x*width/px,y:c.y*height/py,
          width:c.width*width/px,height:c.height*height/py}))}
      }
      if(action==='screenshot')return {base64:(await preview.snapshot()).split(',')[1]}
      if(action==='restart')preview.restart()
      else if(action==='tap')await preview.tap(p.label??{x:p.x,y:p.y})
      else if(action==='type'){
        if(!preview.session?.text||preview.paused)throw new Error(core.agent_error_text_unavailable())
        preview.session.text(p.text)
      }else throw new Error(core.agent_error_unknown_command())
      return {ok:true}
    }
    ws.onmessage=event=>{
      const {id,method,params}=JSON.parse(event.data)
      const idJson=id===undefined?'':JSON.stringify(id)
      const reply=(encoded:string)=>{if(active())ws.send(encoded)}
      void dispatch(method,params).then(result=>reply(core.agent_reply(idJson,JSON.stringify(result)??'')),
        e=>reply(core.agent_error_reply(idJson,message(e))))
    }
  }
  return {close,toggle,enabled:()=>!!socket}
}
