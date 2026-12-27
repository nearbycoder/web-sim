import makeTasks from '../runtime/wasm/tasks.mjs'
import makeFilePickerCore from '../runtime/wasm/web-file-picker-core.mjs'
import { oilRefs } from '../runtime/oil-refs.mjs'
import { assertCompatible } from '../runtime/platforms.mjs'
import { library } from '../runtime/library.mjs'
import { apkProgram } from './packages'
import { FrameMeter } from './performance'
import { el, notice } from './dom'
import { Paint } from './paint'
import { status } from './launcher'
import type { BiometricRequest, Services } from './services'
import type { App, Device, Display, Launch, Session } from './types'

const {refs,pin,access,methods,value,call}=oilRefs()
const core=makeFilePickerCore({})
type Mount = (launch:Launch)=>Session
type Rules = ReturnType<typeof makeTasks>
export type Runtime = 'android'|'compose'|'unity'|'ios'|'swift'|'apk'
export type Task = {
  app:App, mount:HTMLElement, engine:Runtime, meter:FrameMeter, session?:Session,
  state:'loading'|'live'|'error', message:string, foreground:boolean, pending:Array<[string,string]>,
}

// These imports are deliberately independent. Home and the other engines
// never need to download the DEX VM, Swift reactor or iOS framework.
const engines:Record<Runtime,(app:App,signal:AbortSignal,launch:Launch,rules:Rules)=>Promise<Mount>>={
  android:async()=> (await import('./android')).android,
  compose:async()=> (await import('./compose')).compose,
  unity:async()=> (await import('./unity')).unity,
  ios:async()=> (await import('./ios')).ios,
  swift:async()=> (await import('./swiftsource')).swiftsource,
  apk:async(app,signal,initial,rules)=>{
    call(rules.check_apk,app)
    const [{dexActivity},{dex,resources,issuers,...verified},{openDexPreferences}]=await Promise.all([
      import('./dex'),apkProgram(app,signal,initial.display.dpi ?? 160,initial.dark),import('./dex-preferences.mjs'),
    ])
    // The digest and manifest must match before opening a build's sandbox.
    signal.throwIfAborted()
    const preferences=await openDexPreferences(app,notice)
    if(signal.aborted)void preferences.dispose()
    else signal.addEventListener('abort',()=>void preferences.dispose(),{once:true})
    signal.throwIfAborted()
    return launch=>{
      call(rules.prepare_apk,app,launch,verified,issuers)
      try { return dexActivity(launch,dex,resources,preferences) }
      catch(error) { throw new Error(value(rules.apk_failure,error)) }
    }
  },
}

// Keep a mounted view and an independent execution context for each app. A
// paused task keeps its model, page and scroll offset across home / resume.
export class TaskList {
  private tasks=new Map<number,Task>()
  private rules:Rules
  get current() { return this.tasks.get(this.services.oil.current_task()) }
  private tick=0
  private composite=el('canvas')
  constructor(private root:HTMLElement,private services:Services,private changed:()=>void,private home:()=>void,
    private indicators:HTMLCanvasElement) {
    const {oil}=services
    this.rules=makeTasks({
      ...access,...methods,...oil, changed, clock_ms:Date.now,
      tasks_map:()=>pin(this.tasks), services_ref:()=>pin(services),
      set_key:(i:number,k:number,v:number)=>{refs[i][refs[k]]=refs[v]},
      fail:(i:number)=>{throw new Error(refs[i])},
      apk_issue:(a:boolean,d:number,u:boolean,s:boolean)=>pin(library.apk_issue(a,d,u,s)),
      activity_stopped:()=>pin(library.activity_stopped()),
      mount_session:(factory:number,launch:number)=>pin((refs[factory] as Mount)(refs[launch])),
      capture_layer:(token:number)=>pin(oil.capture_layer(token)),
      wrap_capture:(run:number,i:number)=>{
        const attempt=refs[run],session:Session=refs[i],capture=session.capture.bind(session)
        session.capture=()=>value(this.rules.overlay,attempt,capture(),indicators,this.composite)??null
      },
      paint_status:(layer:number,d:number,apple:boolean,hardware:number,dark:boolean)=>
        status(new Paint(refs[layer],refs[d]),refs[d],apple,refs[hardware],oil.indicator_color(dark)),
      draw_layers:(canvas:number,surface:number,layer:number)=>{
        const ctx:CanvasRenderingContext2D=refs[canvas].getContext('2d')
        ctx.drawImage(refs[surface],0,0); ctx.drawImage(refs[layer],0,0)
      },
      app_handle:(i:number)=>services.handle(refs[i]),
      task_event:(token:number)=>pin(oil.task_event(token)),
      open_task:(token:number,e:number)=>oil.open_task(token,refs[e]),
      replace_task:(token:number,e:number,force:boolean)=>oil.replace_task(token,refs[e],force),
      configuration:(i:number)=>pin(JSON.stringify(services.describe(refs[i].id))),
    })
  }

  // The overlay is static between clock or device changes. Only screenshot
  // and recording requests need an actual composite at panel resolution.
  statusBar(display:Display,visible:boolean) {
    clearTimeout(this.tick)
    const delay=call(this.rules.indicators,display,visible,this.services.state.hardware,this.indicators,this.composite)
    if (delay) this.tick=window.setTimeout(()=>this.statusBar(display,visible),delay)
  }
  get recent():App[] { return value(this.rules.recent) }
  get(id:string) { return this.tasks.get(this.services.handle(id)) }
  event(id:string,name:string,data='') {
    const slot=this.tasks.get(this.services.handle(id))
    if (!slot||!core.task_event_action(slot.state)) return
    call(this.rules.event,id,name,data)
  }
  broadcast() { call(this.rules.broadcast) }
  close(app:App) { call(this.rules.close,app) }
  shutdown() { clearTimeout(this.tick); call(this.rules.shutdown) }
  focus(foreground:boolean,muted:boolean) {
    const quiet=core.task_quiet(foreground,muted) as boolean
    call(()=>this.rules.focus(foreground,quiet))
  }
  open(app:App,device:Device,display:Display,engine:Runtime,muted:boolean,force=false) {
    assertCompatible(app,device)
    const token=this.services.handle(app.id)
    const existing=this.tasks.get(token)
    const replace=existing?core.task_should_replace(true,existing.state,existing.engine===engine,force) as boolean:force
    const ticket=call(this.rules.select,app,device,display,engine,muted,replace)
    if (!ticket) return
    const oil=this.services.oil,mount=el('div',undefined,'app-slot')
    this.root.append(mount)
    const slot:Task={app,mount,engine,meter:new FrameMeter(),pending:[],
      get foreground() { return oil.foreground(token) },get state() { return oil.task_state(token) },
      message:oil.task_message(token)}
    this.tasks.set(token,slot)
    // A replacement session starts without the old one's prompt.
    this.services.onBiometricRequest?.(app.id)
    const attempt={token,ticket},current=()=>oil.task_matches(token,ticket)
    const indicators=oil.needs_indicators(token),identity=oil.notice_identity(token)
    const launch:Launch={
      app,mount,device,display,muted,notice,dark:this.services.state.hardware.dark,
      home:()=>{ if (current()&&slot.foreground) this.home() },
      isActive:()=>current()&&slot.foreground,
      request:(key,reply)=>{ if (current()) this.services.request(app,key,r=>{ if (current()) reply(r) }) },
      post:(title,body,data,badge,identifier)=>current() && this.services.deliver(app,
        {title,body,data,badge},identity==='tag',identity==='identifier'?identifier:undefined).delivered,
      cancelNotification:(id,tag)=>{ if (identity && current()) this.services.cancel(app,id,tag) },
      log:(kind,data)=>{
        if (!current()) return
        this.services.log(app.id,kind,data)
        if (kind.endsWith('.biometrics.prompt')) this.services.onBiometricRequest?.(app.id,data as BiometricRequest)
        else if (kind.endsWith('.biometrics.dismiss')) this.services.onBiometricRequest?.(app.id)
      },
      source:()=>slot.meter.source(),
      frame:()=>{ if (!current()) return; if (indicators) oil.invalidate_capture(token); slot.meter.frame() },
      ready:()=>call(this.rules.signal,attempt,undefined),
      error:message=>call(this.rules.signal,attempt,message),
    }
    // Resizing or muting during an import changes the launch parameters.
    // No guest input goes to a task until its first real frame.
    const controller=new AbortController()
    slot.session={
      resize(device,display){ Object.assign(launch,{device,display}) }, sound(muted){ launch.muted=muted },
      dispose(){ controller.abort() }, restart(){}, key(){}, touch(){}, capture:()=>null,
    }
    engines[engine](app,controller.signal,launch,this.rules)
      .then(mount=>call(this.rules.mount,attempt,launch,mount,this.services))
      .catch(error=>{ controller.abort(); if (current()) launch.error(error instanceof Error?error.message:String(error)) })
    this.changed()
  }
}
