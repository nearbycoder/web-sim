import { project } from './display'
import { delay, FrameMeter } from './performance'
import type { Device, Display, Session } from './types'
import type { Phone } from './system'
import type { SystemPage } from './launcher'
import type { Gestures } from './gestures'
import type { App,Quality } from './types'
import type { Decision, Hardware, Payload, Permission } from './services'

export type Selection = { app?:string, device?:string, fold?:'open'|'closed', orientation?:'landscape'|'portrait' }
type Args = Selection & {
  launch?:boolean,
  units: 'normalized'|'points'|'px', x:number, y:number, toX:number, toY:number, duration:number,
  maxWidth?:number, code:string, value:string, angle:number, text?:string, label?:string, delay:number,
  timeout:number, width?:number, height?:number, runtime?:string,
  action:'down'|'move'|'up'|'cancel',hold:number,screen:SystemPage|'unlock',settings:Partial<Hardware>,mode:Quality,
  decision?:Decision|'request',permission:Permission,payload:Payload,id?:string,after:number,limit:number,
}
type Bridge = {
  get: () => {app:string,device:Device,display:Display,state:string,runtime:string,angle:number,session?:Session,
    meter:FrameMeter,screen:string, error?:string}
  key:(code:string,up?:boolean)=>void
  select: (next:Selection) => void
  fold: (degrees:number) => void
  restart: () => void
  connected: (id:string)=>void
  phone:Phone
  gestures:Gestures
  apps:()=>App[]
  install:(id:string)=>Promise<void>
}

function capture(surface:HTMLCanvasElement, limit?:number) {
  if (limit && surface.width > limit) {
    const small = document.createElement('canvas')
    small.width = limit
    small.height = Math.round(limit * surface.height / surface.width)
    small.getContext('2d')!.drawImage(surface,0,0,small.width,small.height)
    surface = small
  }
  return {width:surface.width,height:surface.height,png:surface.toDataURL('image/png').slice(22)}
}

export function control(host: Bridge) {
  let ws: WebSocket | undefined, stopped = false
  const fragment = new URLSearchParams(location.hash.slice(1))
  if (fragment.has('agent')) {
    sessionStorage.setItem('owner',fragment.get('agent')!)
    history.replaceState(null,'',location.pathname + location.search)
  }
  function status() {
    const {app,device,display:d,state,runtime,angle,session,meter,error} = host.get()
    const canvas = session?.capture()
    return {
      state, app, screen:host.get().screen, device:device.id, runtime, error,
      ready:state === 'live' && !!canvas?.width && !!canvas.height,
      orientation:d.landscape ? 'landscape' : 'portrait', fold:device.inner ? d.open ? 'open' : 'closed' : undefined,
      angle:device.inner ? angle : undefined,
      width:d.px,height:d.py,framebuffer:canvas ? [canvas.width,canvas.height] : null,
      layout:[d.width,d.height],panel:[d.panelWidth,d.panelHeight],scale:d.scale,densityDpi:d.dpi,
      insets:{top:d.top,right:d.right,bottom:d.bottom,left:d.left},
      fps:host.get().screen==='app'?meter.fps:undefined, visible:!document.hidden, touch:host.gestures.state,
      quality:session?.quality?.(),
    }
  }
  function announce() {
    if (ws?.readyState !== WebSocket.OPEN) return
    const {app,device,state,runtime} = host.get()
    ws.send(JSON.stringify({type:'status',token:sessionStorage.getItem('owner'),app,device:device.id,state,runtime}))
  }

  async function execute(name:string, a:Args) {
    const {display,session,meter} = host.get()
    const {phone,gestures}=host
    const {services}=phone
    function required() {
      const app=host.apps().find(item=>item.id===a.app)
      if (!app) throw new Error('App is unavailable on this device. Check apps and supported platforms.')
      return app
    }
    switch (name) {
      case 'status': return status()
      case 'quality':
        if (!session?.quality) throw new Error('Render quality is adjustable on Unity apps.')
        return session.quality(a.mode)
      case 'system':
        if(a.screen==='unlock') phone.unlock()
        else phone.go(a.screen)
        return status()
      case 'events': return {events:services.events.filter(e=>e.sequence>a.after&&(!a.app||e.app===a.app)).slice(-a.limit)}
      case 'permission': {
        const app=required()
        if(a.decision==='request') services.request(app,a.permission,()=>{})
        else if(a.decision) return services.decide(app,a.permission,a.decision)
        return {app:app.id, permission:a.permission,decision:services.decision(app.id,a.permission),prompt:!!services.prompt}
      }
      case 'push': return services.deliver(required(),a.payload)
      case 'notifications': {
        const apps=new Set(host.apps().map(app=>app.id))
        const badges=Object.fromEntries(Object.entries(services.state.badges).filter(([id])=>apps.has(id)))
        return {notifications:phone.notifications,badges}
      }
      case 'open_notification': phone.openNotification(a.id);return status()
      case 'configure': return services.configure(a.settings)
      case 'install':
        if(!a.app)throw new Error('Missing installed build ID.')
        await host.install(a.app)
        if(a.launch)host.select({app:a.app})
        return {app:a.launch ? host.get().app : a.app,device:host.get().device.id,launched:!!a.launch && host.get().app===a.app}
      case 'launch': host.select(a); return status()
      case 'rotate':
        host.select({orientation:a.orientation || (display.landscape ? 'portrait':'landscape')})
        return status()
      case 'fold':
        if (!host.get().device.inner) throw new Error('This device has no hinge.')
        host.fold(a.angle)
        return status()
      case 'restart': host.restart(); return status()
      case 'wait': {
        if (a.delay) await delay(a.delay)
        const until = performance.now() + a.timeout
        do {
          const s = status()
          if (s.state === 'error') throw new Error(s.error || 'App failed.')
          const expected = (['app','device','runtime','fold','orientation','width','height','screen'] as const)
            .every(key => a[key] === undefined || a[key] === s[key])
          const tree = a.text ? host.get().session?.inspect?.() : null
          const matchesText = !a.text || (tree && [...tree.text,...tree.controls.map(c=>c.label)].some(t => t.includes(a.text!)))
          if (s.ready && expected && matchesText && s.framebuffer &&
              ((s.quality && s.quality.mode!=='native') ||
              (Math.abs(s.framebuffer[0]-s.width) <= 8 && Math.abs(s.framebuffer[1]-s.height) <= 8))) return s
          await delay(55)
        } while (performance.now() < until)
        throw new Error('Wait timed out. Last observation ' + JSON.stringify(status()))
      }
    }
    const canvas = session?.capture()
    if (!session || !canvas || host.get().state !== 'live') throw new Error('No active framebuffer. Use wait before interacting.')
    if (name === 'screenshot') {
      const image=await session.snapshot?.() || canvas
      return {...capture(image,a.maxWidth), source:[image.width,image.height]}
    }
    if (name === 'performance') {
      const sample = await meter.sample(a.duration)
      if (session !== host.get().session) throw new Error('App changed during sampling.')
      return {...status(),...sample}
    }
    if (name === 'inspect') return {...status(),...(session.inspect?.() ?? {
      description:canvas.getAttribute('aria-label') || 'Canvas app. Use screenshot to find coordinates.',
      text:[],controls:[],
    })}
    if (name === 'text') {
      if (!session.text) throw new Error('This app does not support text entry.')
      session.text(a.value)
    } else if (name === 'key') {
      host.key(a.code)
      try { await delay(a.duration) } finally { host.key(a.code,true) }
    } else if (name === 'tap' || name === 'swipe' || name==='touch') {
      const xy = (x:number,y:number) => {
        const [w,h] = a.units === 'points' ? [display.width,display.height] :
          a.units === 'normalized' ? [1,1] : [display.px,display.py]
        if (x<0 || y<0 || x>w || y>h || (a.units !== 'normalized' && (x===w || y===h))) throw new Error('Coordinates outside screen.')
        return {x:project(x,w,display.px),y:project(y,h,display.py)}
      }
      const point = () => {
        if (a.label === undefined) return xy(a.x,a.y)
        const hits = session.inspect?.().controls.filter(c => !c.disabled && c.label.split('\n').includes(a.label!) || !c.disabled && c.label === a.label) || []
        if (hits.length !== 1) throw new Error('Expected one visible, enabled control named "' + a.label + '", found ' + hits.length)
        const c = hits[0]
        return {x:c.x+c.width/2,y:c.y+c.height/2}
      }
      if (name==='touch') {
        if (a.action==='cancel') gestures.cancel()
        else {
          if (!gestures.state && a.action!=='down') throw new Error('No finger is down.')
          gestures.touch(a.action,a.x===undefined ? gestures.state! : xy(a.x,a.y))
        }
        return {touch:gestures.state||null}
      }
      let current = point()
      const from = current, to = name === 'swipe' ? xy(a.toX,a.toY) : from
      gestures.touch('down', from)
      try {
        if (name === 'tap') await delay(a.duration)
        else {
          const start = performance.now()
          let k = 0
          while (k<1) {
            await delay(8)
            if (session !== host.get().session) throw new Error('App changed during gesture.')
            k = Math.min(1,(performance.now()-start)/Math.max(1,a.duration))
            current = {x:from.x+k*(to.x-from.x),y:from.y+k*(to.y-from.y)}
            gestures.touch('move',current)
          }
          if (a.hold) await delay(a.hold)
        }
      } finally { gestures.touch('up',current) }
      return {from,to,units:'px'}
    } else throw new Error('Unknown command.')
    return {ok:true}
  }

  function connect() {
    if (stopped) return
    const client = ws = new WebSocket('ws://' + location.host + '/control')
    client.onopen = announce
    client.onmessage = async event => {
      const {id,name,args,type,session} = JSON.parse(event.data)
      if (type === 'connected') return host.connected(session)
      try {
        const result = await execute(name,args)
        if (client.readyState === 1) client.send(JSON.stringify({id,result}))
      } catch (error) {
        if (client.readyState === 1) client.send(JSON.stringify({id,error:String(error)}))
      }
    }
    client.onclose = () => { host.connected(''); if (!stopped) setTimeout(connect,1200) }
  }
  connect()
  window.addEventListener('pagehide',()=>{ stopped=true; ws?.close() },{once:true})
  return announce
}
