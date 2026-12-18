import type { Device, Display, Inspection, Launch, Session } from './types'
import { openAppStorage, profileId } from './storage.mjs'
import { createTransport } from './transport.mjs'

type ActivityWindow = Window & typeof globalThis & {
  webSim?: {
    resize:()=>void
    send:(name:string,value?:string)=>void
  }
}
declare global {
  interface Window { webSimActivities: WeakMap<Window, object> }
}
const activities = window.webSimActivities = new WeakMap<Window, object>()

export function compose(launch: Launch): Session {
  const frame = document.createElement('iframe')
  frame.title = launch.app.title
  const page = () => frame.contentWindow as ActivityWindow
  const scene = () => frame.contentDocument?.querySelector('compose-component > div')?.shadowRoot
  const canvas = () => scene()?.querySelector('canvas')
  const result = document.createElement('canvas')
  const ctx = result.getContext('2d',{alpha:false})!
  const profile = profileId()
  const transport = createTransport({profile, app:launch.app, log:launch.log})
  const preferences = new Map<string,string>()
  let store:Awaited<ReturnType<typeof openAppStorage>>|undefined
  let warned = false
  function storageError() {
    if (!disposed && !warned) launch.notice('App preferences could not be saved in this browser.')
    warned = true
  }
  // Kotlin calls read() synchronously during its first composition.
  const restored = openAppStorage(profile,launch.app).then(async source => {
    const state = await source.load(['preferences'])
    for (const [key,value] of state.preferences) preferences.set(key,value)
    store = source
  }).catch(storageError)
  let screen = launch.display, disposed = false, ready = false, changed = true, dark = true
  let activePage = ''
  const send = (name:string,value?:string) => page()?.webSim?.send(name,value)

  function resize(_device:Device,next:Display) {
    screen = next
    frame.style.width = screen.width+'px'
    frame.style.height = screen.height+'px'
    page()?.webSim?.resize()
    changed = true
  }
  function capture() {
    const source = canvas()
    if (!ready || !source || !source.width) return null
    if (!changed) return result
    if (result.width !== screen.px || result.height !== screen.py) {
      result.width = screen.px
      result.height = screen.py
    }
    ctx.fillStyle = dark ? '#0b0c10' : '#f4f5f7'
    ctx.fillRect(0,0,result.width,result.height)
    const left = Math.round(screen.left*screen.scale), top = Math.round(screen.top*screen.scale)
    ctx.drawImage(source,left,top,screen.px-left-Math.round(screen.right*screen.scale),screen.py-top-Math.round(screen.bottom*screen.scale))
    changed = false
    return result
  }
  function inspect(): Inspection {
    const root = scene()!
    const controls: Inspection['controls'] = []
    const text = new Set<string>()
    const fx = screen.px/screen.width, fy = screen.py/screen.height
    for (const node of root.querySelectorAll<HTMLElement>('[aria-label], [role], button, input, textarea')) {
      const label = (node.getAttribute('aria-label') || node.getAttribute('placeholder') || node.innerText || '').trim()
      if (!label || node.getAttribute('aria-hidden') === 'true') continue
      const box = node.getBoundingClientRect()
      if (box.width<=0 || box.height<=0 || box.bottom<=0 || box.top>=screen.height || box.right<=0 || box.left>=screen.width) continue
      text.add(label)
      if (node.matches('button,input,textarea,[role=button],[role=checkbox],[role=textbox],[role=link],[tabindex="0"]')) {
        controls.push({label,x:Math.round(box.left*fx),y:Math.round(box.top*fy),width:Math.round(box.width*fx),height:Math.round(box.height*fy),
          disabled:node.matches('[disabled],[aria-disabled=true]')})
      }
    }
    return {text:Array.from(text),controls,description:activePage}
  }

  async function start() {
    ready = false
    await restored
    if (!disposed) frame.src = '/builds/'+launch.app.id+'/web/'
  }
  const host = {
    display:()=>screen,
    request:transport,
    read:(key:string)=>preferences.get(key) ?? '',
    write:(key:string,value:string)=>{
      if (disposed || preferences.get(key) === value) return
      preferences.set(key,value)
      store?.save({preferences:[...preferences]}).catch(storageError)
      launch.log('preferences',{changed:true})
    },
    permission:(name:string,reply:(granted:boolean)=>void)=>launch.request(name,reply),
    post:(name:string)=>launch.post('Thumb Potato','Ready to play '+name+'?',{game:name}),
    report(message:string) {
      if (message === 'home') return launch.home()
      if (message.startsWith('page:') && activePage !== message.slice(5)) {
        activePage = message.slice(5)
        launch.log('navigation',activePage)
      }
    },
    error:(message:string)=>{ if (!disposed) launch.error(message) },
    register() { send('dark',String(dark)) },
    frame() {
      if (disposed) return
      launch.source()
      changed = true
      launch.frame()
      if (!ready && canvas()?.width) { ready=true; launch.ready() }
    },
  }
  resize(launch.device,screen)
  launch.mount.append(frame)
  activities.set(page(),host)
  start()
  return {
    resize, capture, inspect, restart:start,
    scroll(dy,dx) {
      canvas()?.dispatchEvent(new (page().WheelEvent)('wheel',{
        view:page(),clientX:screen.width/2,clientY:screen.height/2,
        deltaX:dx,deltaY:dy,bubbles:true,cancelable:true,
      }))
    },
    event(type,value) {
      if (type === 'dark') dark = value === 'true'
      send(type,value)
    },
    sound() {},
    text(value) { send('text',value) },
    key(code,up) {
      if (code === 'Back' || code === 'Escape') { if (!up) send('back'); return }
      const target = frame.contentDocument?.activeElement || canvas()
      target?.dispatchEvent(new (page().KeyboardEvent)(up ? 'keyup' : 'keydown',{bubbles:true,cancelable:true,view:page(),code,key:code}))
    },
    touch(action,point) {
      const target = canvas()
      if (!target) return
      const clientX = point.x * screen.width / screen.px, clientY = point.y * screen.height / screen.py
      target.dispatchEvent(new (page().PointerEvent)('pointer'+action,{
        view:page(), pointerId:42, pointerType:'touch', isPrimary:true, clientX, clientY,
        button:action === 'move' ? -1 : 0, buttons:action === 'up' ? 0 : 1, bubbles:true, cancelable:true,
      }))
    },
    dispose() {
      disposed = true
      transport.close()
      activities.delete(page())
      frame.remove()
    },
  }
}
