import { observations } from '../runtime/agent.mjs'
import { supportsPlatform } from '../runtime/platforms.mjs'
import { newShell, readShell, runShell, shell, compose, pageNames, type SystemPage } from './launcher'
import { Paint } from './paint'
import {
  DYNAMIC_TYPE_PRESETS,
  SIMULATOR_LOCATIONS,
  Services,
  type BiometricKind,
  type BiometricOutcome,
  type Notification,
  type ShakeEvent,
  type SimulatedLocation,
} from './services'
import type { App, Device, Display, Session, Touch } from './types'

type Host = {
  get:()=>{device:Device,display:Display,apps:App[],available:App[],app?:App,session?:Session,tasks:App[]}
  screen:(page:SystemPage,old:SystemPage)=>void
  launch:(app:App,message?:Notification)=>void
  install:(app:App)=>void
  close:(app:App)=>void
  preview:(id:string)=>HTMLCanvasElement|null
  update:()=>void
  receive:(message:Notification)=>void
  importBuild:()=>void
  shake?:(event:ShakeEvent)=>void
  location?:(loc:SimulatedLocation)=>void
}
type View = SystemPage|'permission'
const milli=(value:number)=>Math.round(value*1000)
const SVG_NS = 'http://www.w3.org/2000/svg'

function svgIcon(paths:string[], size = 18, viewBox = '0 0 24 24') {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', viewBox)
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, 'path')
    p.setAttribute('d', d)
    svg.appendChild(p)
  }
  return svg
}

const ICONS = {
  faceId: [
    'M7 3H5a2 2 0 0 0-2 2v2',
    'M17 3h2a2 2 0 0 1 2 2v2',
    'M7 21H5a2 2 0 0 1-2-2v-2',
    'M17 21h2a2 2 0 0 0 2-2v-2',
    'M9 9v2',
    'M15 9v2',
    'M12 9v4h-1',
    'M9 16c1.5 1.3 4.5 1.3 6 0',
  ],
  touchId: [
    'M12 10a2 2 0 0 0-2 2c0 1.02-.1 2.51-.26 4',
    'M14 13.12c0 2.38 0 6.38-1 8.88',
    'M17.29 21.02c.12-.6.43-2.3.5-3.02',
    'M2 12a10 10 0 0 1 18-6',
    'M2 16h.01',
    'M21.8 16c.2-2 .131-5.354 0-6',
    'M5 19.5C5.5 18 6 15 6 12a6 6 0 0 1 .34-2',
    'M8.65 22c.21-.66.45-1.32.57-2',
    'M9 6.8a6 6 0 0 1 9 5.2v2',
  ],
  check: ['M5 12.5l4.2 4.2L19 7'],
  cross: ['M18 6L6 18', 'M6 6l12 12'],
  shift: ['M12 4l8 8h-5v8H9v-8H4l8-8z'],
  backspace: ['M21 5H9l-7 7 7 7h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2z', 'M12 9l6 6', 'M18 9l-6 6'],
  dismiss: ['M6 9l6 6 6-6'],
}

export type KeyboardMode = 'letters'|'numbers'|'symbols'
  |'pad-number'|'pad-signed'|'pad-decimal'|'pad-signed-decimal'|'pad-phone'|'pad-date'|'pad-time'|'pad-datetime'
export type ShiftState = 'off'|'once'|'caps'
export type KeySpec = {
  id:string, label:string, kind:'char'|'shift'|'backspace'|'mode'|'space'|'return'|'dismiss',
  value?:string, targetMode?:KeyboardMode, ariaLabel?:string,
}

export const KEYBOARD_LAYOUTS:Record<KeyboardMode,KeySpec[][]>=readShell(shell.keyboard_layouts)

function hasClass(el:HTMLElement,name:string) {
  if (typeof el.classList?.contains==='function') return el.classList.contains(name)
  return typeof el.className==='string' && el.className.split(/\s+/).includes(name)
}

export function isGuestTextInput(node:unknown):node is HTMLInputElement|HTMLTextAreaElement {
  if (!node || typeof node !== 'object') return false
  const el = node as HTMLElement
  const tag = el.tagName?.toUpperCase?.()
  if (tag !== 'INPUT' && tag !== 'TEXTAREA') return false
  return hasClass(el,'guest-text-input')
}

function isEditableTarget(node:unknown):boolean {
  if (!node || typeof node !== 'object') return false
  if (typeof HTMLInputElement !== 'undefined' && node instanceof HTMLInputElement) return true
  if (typeof HTMLTextAreaElement !== 'undefined' && node instanceof HTMLTextAreaElement) return true
  if (typeof HTMLSelectElement !== 'undefined' && node instanceof HTMLSelectElement) return true
  const tag = (node as HTMLElement).tagName?.toUpperCase?.()
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
}

function dispatchInputEvent(target:HTMLElement, data:string|null, inputType:string) {
  const evt = typeof InputEvent === 'function'
    ? new InputEvent('input', { bubbles:true, cancelable:false, data, inputType })
    : typeof Event === 'function'
      ? new Event('input', { bubbles:true })
      : ({ type:'input', bubbles:true, data, inputType, isComposing:false } as unknown as Event)
  if (typeof target.dispatchEvent === 'function') target.dispatchEvent(evt)
  else (target as HTMLInputElement).oninput?.(evt as InputEvent)
}

function dispatchKeyEvent(target:HTMLElement, type:'keydown'|'keyup', key:string, code:string) {
  let evt:KeyboardEvent
  if (typeof KeyboardEvent === 'function') {
    evt = new KeyboardEvent(type, { key, code, bubbles:true, cancelable:true })
  } else {
    const mock = {
      type, key, code, bubbles:true, cancelable:true, defaultPrevented:false,
      metaKey:false, ctrlKey:false, shiftKey:false, isComposing:false,
      preventDefault() { mock.defaultPrevented = true },
      stopPropagation() {},
    }
    evt = mock as unknown as KeyboardEvent
  }
  if (typeof target.dispatchEvent === 'function') target.dispatchEvent(evt)
  else if (type === 'keydown') (target as HTMLInputElement).onkeydown?.(evt)
  else (target as HTMLInputElement).onkeyup?.(evt)
  return evt
}

type Editor = HTMLInputElement|HTMLTextAreaElement
const keyboardEvents={
  androidFocused:()=>androidEditor(activeEditor()),
  input(target:Editor,data:string|undefined,kind:string){dispatchInputEvent(target,data??null,kind)},
  key(target:Editor,type:'keydown'|'keyup',code:string){return dispatchKeyEvent(target,type,code,code)},
}
export function applyKeyToInput(target:Editor,action:'insert'|'backspace'|'return'|'dismiss',text='') {
  const submitted=runShell(shell.apply_key,keyboardEvents,target,action,text)
  return {value:target.value,submitted}
}
function activeEditor() {
  const active=document.activeElement
  return isGuestTextInput(active)?active:undefined
}
const androidEditor=(input?:Editor)=>!!input && hasClass(input,'android-text-input')
const prevent=(e:Event)=>{e.preventDefault();e.stopPropagation()}

type KeyboardView={
  rows:HTMLElement[],chars:[HTMLButtonElement,string][],enter:HTMLButtonElement,shift?:HTMLButtonElement,
  shifted?:boolean,
}
export class SoftKeyboard {
  readonly root=document.createElement('div')
  private readonly dock=document.createElement('div')
  private readonly oil=newShell()
  private readonly views=new Map<KeyboardMode,KeyboardView>()
  private current?:KeyboardView
  private lastTarget?:Editor
  private androidField?:WeakRef<Editor>

  constructor(host:HTMLElement,private options:{isIOS?:()=>boolean,onChange?:(state:{visible:boolean,enabled:boolean})=>void}={}) {
    this.root.id=this.root.className='ios-soft-keyboard'
    this.root.setAttribute('role','region')
    this.root.setAttribute('aria-label','iOS software keyboard')
    this.root.hidden=true
    this.dock.className='ios-kbd-dock'
    this.root.appendChild(this.dock)
    this.root.addEventListener('pointerdown',prevent)
    this.root.addEventListener('mousedown',prevent)
    this.root.addEventListener('pointerup',e=>e.stopPropagation())
    this.root.addEventListener('click',e=>e.stopPropagation())
    host.appendChild(this.root)
    this.render()
    document.addEventListener?.('focusin',this.onFocusIn,true)
    document.addEventListener?.('focusout',this.onFocusOut,true)
  }
  get visible():boolean { return this.oil.keyboard_visible() }
  get enabled():boolean { return this.oil.keyboard_enabled() }
  get shift():ShiftState { return this.oil.keyboard_shift() }
  get mode():KeyboardMode { return this.oil.keyboard_mode() }
  get androidFocused():boolean { return keyboardEvents.androidFocused() }

  private onFocusIn=(e:Event)=>{
    if (isGuestTextInput(e.target)) this.transition('focus',false,e.target)
  }
  private onFocusOut=(event?:Event)=>{
    const input = event?.target
    const lostAndroid = isGuestTextInput(input) && androidEditor(input)
    queueMicrotask(()=>this.transition(lostAndroid?'blur-android':'blur'))
  }
  private target() {
    const active=activeEditor()
    // A pinned iOS keyboard can recover its editor after a toolbar click.
    // Android fields belong to a guest scene and must still hold focus.
    if (active) return active.isConnected===false?undefined:active
    if (this.lastTarget?.isConnected===false) this.lastTarget=undefined
    return this.lastTarget
  }
  private transition(event:string,pin=false,active=activeEditor(),ios=this.options.isIOS?.()??true) {
    const android=androidEditor(active)
    if (!ios || android) this.lastTarget=undefined
    else if (active) this.lastTarget=active
    const command=this.oil.keyboard_event(event,ios,!!active,android,pin)
    if (command==='show') {
      // A DEX connection owns a single field. Remember its identity across
      // refocuses without keeping it or its contents alive after retirement.
      if (android && active && this.androidField?.deref()!==active) {
        this.androidField=new WeakRef(active)
        this.oil.keyboard_input(Number(active.getAttribute('data-android-input-type'))>>>0)
      } else if (!android) this.androidField=undefined
      this.root.setAttribute('data-os',android?'android':'ios')
      this.root.setAttribute('aria-label',android?'Android software keyboard':'iOS software keyboard')
      this.render()
    }
    if (command) {
      const visible=this.visible
      this.root.hidden=!visible
      this.root.setAttribute('data-visible',String(visible))
      this.options.onChange?.({visible,enabled:this.enabled})
    }
    return command==='show'
  }
  syncDevice(isIOS:boolean,reduceMotion=false) {
    this.root.setAttribute('data-reduced-motion',String(reduceMotion))
    this.transition('device',false,activeEditor(),isIOS)
  }
  show(pinned=false) { return this.transition('show',pinned) }
  hide() { this.transition('hide') }
  toggle() { return this.transition('toggle') }
  pressKey(spec:KeySpec) {
    const command=runShell(this.oil.press_key,keyboardEvents,this.target(),spec)
    if (command==='render') this.render()
    if (command==='hide') this.hide()
  }

  // Bind a button once, even when a shift tap, submit hint, or page switch
  // updates the keys. Preventing pointer defaults keeps the guest focused.
  private createView(mode:KeyboardMode):KeyboardView {
    const chars:KeyboardView['chars']=[]
    let enter!:HTMLButtonElement,shift:HTMLButtonElement|undefined
    const rows=KEYBOARD_LAYOUTS[mode].map((keys,index)=>{
      const row=document.createElement('div')
      row.className=index===1 && mode==='letters'?'ios-kbd-row ios-kbd-row-inset':'ios-kbd-row'
      for (const spec of keys) {
        const button=document.createElement('button'),kind=spec.kind
        button.type='button'
        button.tabIndex=-1
        button.className=this.oil.key_style(kind)
        button.setAttribute('data-key',spec.id)
        button.setAttribute('data-kind',kind)
        if (kind==='shift'||kind==='backspace'||kind==='dismiss') {
          button.appendChild(svgIcon(ICONS[kind],kind==='shift'?16:17))
          if (kind==='shift') shift=button
        } else {
          button.textContent=spec.label
          if (kind==='return') enter=button
          if (kind==='char' && mode==='letters') chars.push([button,spec.label])
        }
        button.setAttribute('aria-label',spec.ariaLabel||spec.label)
        button.addEventListener('pointerdown',e=>{prevent(e);this.pressKey(spec)})
        button.addEventListener('mousedown',prevent)
        row.appendChild(button)
      }
      return row
    })
    const view={rows,chars,enter,shift}
    this.views.set(mode,view)
    return view
  }
  render() {
    const mode=this.mode,shift=this.shift,shifted=shift!=='off'
    const view=this.views.get(mode)??this.createView(mode)
    this.dock.setAttribute('data-mode',mode)
    this.dock.setAttribute('data-shift',shift)
    if (view.shift) {
      view.shift.setAttribute('aria-pressed',String(shifted))
      view.shift.setAttribute('aria-label',this.oil.shift_label())
      if (view.shifted!==shifted) {
        for (const [button,raw] of view.chars) {
          const label=shifted?raw.toUpperCase():raw
          button.textContent=label
          button.setAttribute('aria-label',label)
        }
        view.shifted=shifted
      }
    }
    const label=runShell(this.oil.return_label,this.target())
    view.enter.textContent=label
    view.enter.setAttribute('aria-label',label)
    if (this.current!==view) {
      this.current=view
      this.dock.replaceChildren(...view.rows)
    }
  }
  dispose() {
    document.removeEventListener?.('focusin',this.onFocusIn,true)
    document.removeEventListener?.('focusout',this.onFocusOut,true)
    this.lastTarget=undefined
    this.androidField=undefined
    this.root.remove?.()
  }
}

export class BiometricPill {
  readonly root:HTMLElement
  private readonly iconSlot:HTMLElement
  private readonly titleEl:HTMLElement
  private readonly subtitleEl:HTMLElement
  private timer = 0

  constructor(host:HTMLElement) {
    this.root = document.createElement('div')
    this.root.id = 'ios-biometric-pill'
    this.root.className = 'ios-biometric-pill'
    this.root.setAttribute('role', 'status')
    this.root.setAttribute('aria-live', 'polite')
    this.root.hidden = true

    this.iconSlot = document.createElement('span')
    this.iconSlot.className = 'ios-biometric-icon'
    const copy = document.createElement('span')
    copy.className = 'ios-biometric-copy'
    this.titleEl = document.createElement('strong')
    this.subtitleEl = document.createElement('small')
    copy.append(this.titleEl, this.subtitleEl)
    this.root.append(this.iconSlot, copy)
    host.append(this.root)
  }

  show(outcome:BiometricOutcome, reduceMotion = false) {
    clearTimeout(this.timer)
    const view:{title:string,subtitle:string,glyph:keyof typeof ICONS,delay:number}=readShell(shell.biometric_feedback,outcome)
    this.root.setAttribute('data-state', outcome.result)
    this.root.setAttribute('data-kind', outcome.kind)
    this.root.setAttribute('data-reduced-motion', reduceMotion ? 'true' : 'false')
    this.titleEl.textContent=view.title
    this.subtitleEl.textContent=view.subtitle
    this.iconSlot.replaceChildren(svgIcon(ICONS[view.glyph],20))
    this.root.hidden = false
    this.timer = window.setTimeout(() => { this.root.hidden = true },view.delay)
  }

  hide() {
    clearTimeout(this.timer)
    this.root.hidden = true
  }
}

export type FpsHudTier = 'good'|'warn'|'poor'|'idle'

export function fpsHudTier(fps:number):FpsHudTier { return runShell(shell.fps_tier,fps) }
export function formatFpsHud(fps:number,frameTimeMs:number):string {
  return readShell(shell.fps_caption,fps,frameTimeMs)
}

export class FpsHud {
  readonly root:HTMLElement
  private readonly dotEl:HTMLElement
  private readonly readoutEl:HTMLElement
  private readonly oil=newShell()
  private readonly stats=new Float64Array(this.oil.cells.buffer,this.oil.cells.byteOffset,3)
  private rafId=0
  private onChange?:(enabled:boolean)=>void
  private onVisibility:()=>void

  constructor(host:HTMLElement, options:{ onChange?:(enabled:boolean)=>void } = {}) {
    this.onChange = options.onChange
    this.root = document.createElement('div')
    this.root.id = 'ios-fps-hud'
    this.root.className = 'ios-fps-hud'
    this.root.setAttribute('role', 'status')
    this.root.setAttribute('aria-live', 'off')
    this.root.setAttribute('aria-label', 'Performance HUD')
    this.root.setAttribute('data-tier', 'idle')
    this.root.setAttribute('data-visible', 'false')
    this.root.hidden = true

    this.dotEl = document.createElement('span')
    this.dotEl.className = 'ios-fps-dot'
    this.dotEl.setAttribute('aria-hidden', 'true')
    this.readoutEl = document.createElement('span')
    this.readoutEl.className = 'ios-fps-readout'
    this.readoutEl.textContent = formatFpsHud(0, 0)
    this.root.append(this.dotEl, this.readoutEl)
    host.append(this.root)

    this.onVisibility = () => {
      if (typeof document !== 'undefined' && document.hidden) {
        this.stopLoop()
      } else if (this.visible) {
        this.startLoop()
      }
    }
    if (typeof document !== 'undefined') {
      document.addEventListener?.('visibilitychange', this.onVisibility)
    }
  }

  get visible():boolean { return this.oil.hud_enabled() }
  get active():boolean { return this.rafId!==0 }
  get fps():number { return this.stats[1] }
  get frameTimeMs():number { return this.stats[2] }

  setEnabled(on:boolean):boolean {
    const next=!!on
    this.oil.hud_enable(next)
    this.root.hidden=!next
    this.root.setAttribute('data-visible',String(next))
    if (next) {
      this.renderReadout(0,0)
      this.startLoop()
    } else this.stopLoop()
    this.onChange?.(next)
    return next
  }
  toggle():boolean { return this.setEnabled(!this.visible) }
  show():boolean { return this.setEnabled(true) }
  hide():boolean { return this.setEnabled(false) }

  private renderReadout(fps:number, frameMs:number) {
    this.readoutEl.textContent = formatFpsHud(fps, frameMs)
    this.root.setAttribute('data-tier', fpsHudTier(fps))
  }

  private startLoop() {
    if (this.rafId || !this.visible) return
    if (typeof document !== 'undefined' && document.hidden) return
    if (typeof requestAnimationFrame !== 'function') return
    this.rafId = requestAnimationFrame(this.tick)
  }

  private stopLoop() {
    if (this.rafId) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.rafId)
      this.rafId = 0
    }
    this.oil.hud_suspend()
  }

  private tick=(now:number)=>{
    this.rafId=0
    if (!this.visible || document.hidden) return
    this.stats[0]=now
    if (this.oil.hud_sample()) this.renderReadout(this.fps,this.frameTimeMs)
    this.startLoop()
  }

  dispose() {
    this.setEnabled(false)
    if (typeof document !== 'undefined') {
      document.removeEventListener?.('visibilitychange', this.onVisibility)
    }
    this.root.remove?.()
  }
}

export type SimulatorControlsHost = {
  services:Services
  getDevice:()=>Device
  getApp:()=>App|undefined
  biometricKind:()=>BiometricKind
  onScreenshot:()=>void
  onShake:()=>void
  onToggleKeyboard:()=>void
  isKeyboardVisible:()=>boolean
  onBiometrics:(matched:boolean)=>BiometricOutcome
  onNotice?:(message:string)=>void
  onLocation?:(location:SimulatedLocation)=>SimulatedLocation|void
  isMuted?:()=>boolean
  onToggleAudio?:()=>void
  isFpsHudVisible?:()=>boolean
  onToggleFpsHud?:(visible:boolean)=>void
}

const locations=new Map(Object.entries(SIMULATOR_LOCATIONS))

export class SimulatorControls {
  readonly root:HTMLElement
  private readonly view:{root:HTMLElement}
  constructor(parent:HTMLElement,host:SimulatorControlsHost) {
    this.view=readShell(shell.mount_controls,parent,host,locations,DYNAMIC_TYPE_PRESETS)
    this.root=this.view.root
  }
  applyLocation():SimulatedLocation|null { return readShell(shell.apply_location,this.view)??null }
  sendPush():ReturnType<Services['deliver']>|{delivered:false,reason:'no_app'} {
    return readShell(shell.test_push,this.view)
  }
  sync() { runShell(shell.sync_controls,this.view) }
}

export class Phone {
  services = new Services(sessionStorage)
  private oil=this.services.oil
  get page():SystemPage { return this.oil.page() }
  canvas=document.createElement('canvas')
  readonly biometricPill:BiometricPill
  private background={}
  private paint?:Paint
  private timer=0
  private updateTimer=0
  private query=''
  private summary?:string
  private pendingFrame=0
  private hits=document.createElement('div')
  constructor(private host:Host,root:HTMLElement) {
    const c=this.canvas
    c.id='system'; c.hidden=true; c.tabIndex=0; c.setAttribute('aria-label','Simulated operating system')
    this.hits.id='system-actions'
    root.append(c,this.hits)
    this.biometricPill=new BiometricPill(root)
    this.services.active=app=>supportsPlatform(app,host.get().device.os)
    this.services.changed=()=>{ this.draw(); host.update() }
    this.services.onBiometrics=outcome=>runShell(shell.device_event,this,'biometrics',outcome)
    this.services.onShake=event=>runShell(shell.device_event,this,'device.shake',event)
    this.services.onLocation=loc=>runShell(shell.device_event,this,'location',loc)
    this.services.receive=(message,alert,token)=>{
      const duration=runShell(shell.receive_message,this,message,alert,token)
      if (!duration) return
      clearTimeout(this.timer)
      this.timer=window.setTimeout(()=>this.dismissBanner(token),duration)
      this.draw()
    }
    window.addEventListener('keydown',e=>runShell(shell.search_keydown,this,e,isEditableTarget(e.target)),true)
  }
  biometricKind():BiometricKind { return runShell(shell.biometric_kind,this) }
  triggerBiometrics(matched:boolean):BiometricOutcome { return readShell(shell.trigger_biometrics,this,matched) }
  triggerShake(source:ShakeEvent['source']='ui'):ShakeEvent { return readShell(shell.trigger_shake,this,source) }
  setLocation(loc:Partial<SimulatedLocation>|string):SimulatedLocation { return readShell(shell.change_location,this,loc) }
  get notifications():Notification[] {
    return observations.notifications(this.host.get().apps,this.services.state.notifications)
  }
  deviceChanged() { runShell(shell.reset_display,this) }
  get view():View { return this.oil.shell_view() }
  get active():boolean { return this.oil.shell_active() }
  private dismissBanner(token=this.oil.banner_id()) {
    if (this.oil.dismiss_banner(token)) { clearTimeout(this.timer); this.draw() }
  }
  refresh=()=>{
    if (!this.pendingFrame) this.pendingFrame=requestAnimationFrame(()=>{this.pendingFrame=0; this.draw()})
  }
  go=(page:SystemPage)=>runShell(shell.change_page,this,page)
  unlock() { runShell(shell.unlock_phone,this) }
  answer(granted:boolean) { runShell(shell.answer_prompt,this,granted) }
  openNotification(id?:string) { runShell(shell.open_notification,this,id) }
  key=(code:string,up=false)=>runShell(shell.dispatch,this,this.oil.shell_key(code,up),undefined)
  private search(value:string) { runShell(shell.search_apps,this,value) }
  private touch:Touch=(action,point)=>{
    const {display:m,device}=this.host.get(),pt={x:point.x*m.width/m.px,y:point.y*m.height/m.py}
    runShell(shell.dispatch,this,this.oil.shell_touch(action,milli(pt.x),milli(pt.y),milli(m.width),milli(m.height),device.os==='ios'),pt)
  }
  readonly session:Session={
    cancel:()=>this.oil.cancel_touch(),
    scroll:dy=>{this.oil.scroll_by(milli(dy));this.refresh()},
    restart:()=>this.go('home'),resize:()=>this.draw(),framebuffer:()=>this.canvas,
    capture:()=>readShell(shell.capture_phone,this)??null,
    inspect:()=>({...this.paint!.inspect(),description:this.summary}),
    key:this.key,touch:this.touch,sound:()=>{},dispose:()=>{},text:v=>this.search(v),
  }
  draw() {
    const c=this.canvas
    clearTimeout(this.updateTimer)
    c.hidden=this.hits.hidden=!this.active
    this.hits.replaceChildren()
    this.oil.set_max(0)
    if (c.hidden) { this.paint=undefined; return }
    const {device,display,apps}=this.host.get(),{hardware:hw,badges,notifications}=this.services.state
    const p=this.paint=new Paint(c,display)
    const summary=this.summary=shell.view_summary(this.view,this.page)
    c.setAttribute('aria-label',summary)
    c.style.clipPath=''
    compose(p,this,this.background,{
      apps,apple:device.os==='ios',hw,badges,go:this.go,launch:app=>this.host.launch(app),refresh:this.refresh,
    },page=>{
      const data=observations.panel(page,this.host.get(),this.query,notifications,this.services.banner)
      return {rows:{...data,phone:this,hw,prompt:this.services.prompt,names:pageNames},preview:i=>this.host.preview(data.tasks[i].id)}
    })
    for (const control of p.controls) {
      const button=document.createElement('button')
      button.setAttribute('aria-label',control.label)
      Object.assign(button.style,{left:control.x+'px',top:control.y+'px',width:control.width+'px',height:control.height+'px'})
      button.onclick=control.perform
      this.hits.append(button)
    }
    const tick=this.oil.refresh_delay(Date.now())
    if (tick) this.updateTimer=window.setTimeout(this.refresh,tick)
  }
}
