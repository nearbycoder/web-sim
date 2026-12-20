import { observations } from '../runtime/agent.mjs'
import { agent as oil } from '../agent/rules.mjs'
import { delay, FrameMeter, micros } from './performance'
import type { AccessibilityAction, Device, Display, Session, App, Quality } from './types'
import type { Phone } from './system'
import type { SystemPage } from './launcher'
import type { Gestures } from './gestures'
import type { Decision, Hardware, Payload, Permission } from './services'

export type Selection = { app?:string, device?:string, fold?:'open'|'closed', orientation?:'landscape'|'portrait' }
type Args = Selection & {
  launch?:boolean,
  units: 'normalized'|'points'|'px', x:number, y:number, toX:number, toY:number, duration:number,
  maxWidth?:number, finger?:1|2, code:string, value:string, angle:number, text?:string, label?:string, delay:number,
  timeout:number, width?:number, height?:number, runtime?:string,
  action:'down'|'move'|'up'|'cancel'|AccessibilityAction,hold:number,screen:SystemPage|'unlock',settings:Partial<Hardware>,mode:Quality,
  decision?:Decision|'request',permission:Permission,payload:Payload,id?:string,after:number,limit:number,
  enrolled?:boolean,match?:boolean,
}
type Bridge = {
  get: () => {app:string,device:Device,display:Display,state:string,runtime:string,angle:number,session?:Session,
    meter:FrameMeter,screen:string, error?:string}
  key:(code:string,up?:boolean)=>void
  select: (next:Selection) => void
  fold: (degrees:number) => void
  restart: () => void
  connected: (id:string)=>void
  shake?: (source?:'ui'|'shortcut'|'agent') => void
  biometrics?: (args:{ enrolled?:boolean, match?:boolean }) => unknown
  phone:Phone
  gestures:Gestures
  apps:()=>App[]
  install:(id:string)=>Promise<void>
}

const draw = (dst:HTMLCanvasElement, src:HTMLCanvasElement) =>
  dst.getContext('2d')!.drawImage(src,0,0,dst.width,dst.height)

export function control(host: Bridge) {
  let ws: WebSocket | undefined, stopped = false
  const touch: {held?: object, second?: object} = {}
  const clean = observations.command('owner',new URLSearchParams(location.hash.slice(1)),sessionStorage,location)
  if (clean) history.replaceState(null,'',clean)
  const announce = () => {
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(observations.command('announce',host,sessionStorage)))
  }

  async function execute(name:string, a:Args) {
    const snapshot = {...host.get()}, {display,session,meter} = snapshot
    if (name === 'shake') {
      if (host.shake) host.shake('agent')
      else if (typeof host.phone?.triggerShake === 'function') host.phone.triggerShake('agent')
      else {
        host.phone?.services?.log?.(snapshot.app || 'system', 'device.shake', { source:'agent' })
        session?.event?.('device.shake', JSON.stringify({ source:'agent' }))
      }
      return { ok:true, event:'device.shake' }
    }
    if (name === 'biometrics') {
      if (host.biometrics) return host.biometrics({ enrolled:a?.enrolled, match:a?.match })
      const services = host.phone?.services
      if (typeof a?.enrolled === 'boolean') services?.setBiometricsEnrolled?.(a.enrolled, host.phone?.biometricKind?.())
      if (typeof a?.match === 'boolean') {
        if (typeof host.phone?.triggerBiometrics === 'function') return host.phone.triggerBiometrics(a.match)
        return services?.authenticateBiometrics?.(a.match, snapshot.app || 'system')
      }
      return { ok:true, biometrics:services?.biometrics }
    }
    const {op,needs,size,canvas} = observations.prepare(name,a,snapshot)
    if (op === 'wait') {
      if (a.delay) await delay(a.delay)
      for (const start = micros(performance.now());;) {
        const {done,pause} = observations.command('wait_poll',host,a,{start,now:micros(performance.now()),json:JSON},!document.hidden)
        if (done) return done
        await delay(pause)
      }
    }
    if (oil.install_op(op)) await host.install(a.app!)
    const ctx = {snapshot,size,touch}
    if (!needs || oil.sync_frame_op(op)) return observations.command(op,host,a,ctx,!document.hidden)
    if (!session || !size) throw new Error(op)
    if (op === 'capture') {
      const image = await session.snapshot?.(a.maxWidth) || canvas || session.capture()
      return observations.command('finish_capture',host,a,image,{snapshot,doc:document,draw})
    }
    if (op === 'sample') return observations.command('finish_sample',host,await meter.sample(a.duration),ctx,!document.hidden)
    if (op === 'key') {
      host.key(a.code)
      try { await delay(a.duration) } finally { host.key(a.code,true) }
      return {ok:true}
    }
    if (op === 'press' || op === 'drag') {
      const {from,to,id} = observations.command('begin_gesture',host,a,ctx,op === 'drag')
      const owner = touch.held, start = performance.now()
      try {
        for (;;) {
          const pause = oil.path_delay(id)
          if (pause) await delay(pause)
          const live = host.get()
          const action = oil.path_step(id,Math.round((performance.now()-start)*1000),
            !!owner && host.gestures.contact === owner && session === live.session && display === live.display)
          if (action === 'cancel') throw new Error(oil.tab_error('gesture_changed'))
          host.gestures.touch(action,{x:oil.path_x()/1e6,y:oil.path_y()/1e6})
          if (action === 'up') break
        }
      } finally { observations.command('cancel_touch',host,touch,owner) }
      return {from,to,units:'px'}
    }
    throw new Error(op)
  }

  function connect() {
    if (stopped) return
    const client = ws = new WebSocket('ws://' + location.host + '/control')
    client.onopen = announce
    client.onmessage = async event => {
      const {id,name,args,type,session} = JSON.parse(event.data)
      if (type === 'connected') return host.connected(session)
      let reply: unknown
      try { reply = {id,result:await execute(name,args)} }
      catch (error) { reply = {id,error:String(error)} }
      if (client.readyState === 1) client.send(JSON.stringify(reply))
    }
    client.onclose = () => {
      if (touch.second) observations.command('cancel_second',host,touch,touch.second)
      observations.command('cancel_touch',host,touch,touch.held)
      host.connected('')
      if (!stopped) setTimeout(connect,oil.reconnect_ms())
    }
  }
  connect()
  window.addEventListener('pagehide',()=>{ stopped=true; ws?.close() },{once:true})
  return announce
}
