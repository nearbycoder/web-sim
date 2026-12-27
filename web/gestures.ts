import type { Device, Display, PinchEvent, Point, Session, Touch } from './types'
import type { SystemPage } from './launcher'
import { project } from './display'
import { deviceRules as oil } from '../runtime/devices.mjs'
import makeDevice from '../runtime/wasm/device.mjs'
import makeWebLauncherCore from '../runtime/wasm/web-launcher-core.mjs'

export type Edge = 'top'|'bottom'|'left'|'right'
type Mode = 'app'|'home'|'recents'|'next'|'previous'|'back'|'notifications'|'quick'|'cancel'
type PinchDispatchMode = 'pointer'|'multiTouch'|'pinch'|'scroll'
const core = makeWebLauncherCore({})
const milli = (value:number) => Math.round(value*1000)
const stamp = (e:PointerEvent) => milli(e.timeStamp||0)
const clamp = (value:number, low:number, high:number) => core.clamp_f64(value, low, high)

export function mirrorPoint(p:Point, center:Point, display:Pick<Display,'px'|'py'>):Point {
  return {
    x: core.mirror_point_x(p.x, center.x, display.px),
    y: core.mirror_point_y(p.y, center.y, display.py),
  }
}

export function pinchPoints(center:Point, radius:number, angleRad:number, display:Pick<Display,'px'|'py'>):[Point,Point] {
  return JSON.parse(core.pinch_points(center.x, center.y, radius, angleRad, display.px, display.py)) as [Point,Point]
}

export type PinchStep = { t:number, scale:number, rotation:number, p1:Point, p2:Point }

export function computePinchSequence(opts:{
  scale:number, center:Point, display:Pick<Display,'px'|'py'>, steps?:number, rotationDeg?:number
}):PinchStep[] {
  return JSON.parse(core.compute_pinch_sequence(
    opts.scale, opts.center.x, opts.center.y, opts.display.px, opts.display.py,
    opts.steps ?? 12, opts.rotationDeg ?? 0,
  )) as PinchStep[]
}

// Pure pointer velocity, fling/inertia integration and page snapping adapters.
export function pointerVelocity(dx:number, dy:number, dtMs:number) {
  const vx=core.pointer_velocity_x(dx, dy, dtMs), vy=core.pointer_velocity_y(dx, dy, dtMs)
  return { vx, vy, active:Math.abs(vx)>0 || Math.abs(vy)>0 }
}
export function flingStep(velocity:number, dtSeconds:number, rate=core.deceleration_rate()) {
  return {
    delta:core.fling_delta(velocity, dtSeconds, rate),
    velocity:core.fling_next_velocity(velocity, dtSeconds, rate),
    active:core.fling_active(velocity, dtSeconds, rate),
  }
}
export function inertiaStep(position:number, velocity:number, dtSeconds:number,
  rate=core.deceleration_rate(), stop=core.fling_stop_velocity()) {
  return {
    position:core.inertia_position(position, velocity, dtSeconds, rate, stop),
    velocity:core.inertia_velocity(velocity, dtSeconds, rate, stop),
    active:Math.abs(core.inertia_velocity(velocity, dtSeconds, rate, stop))>0,
  }
}
export const pageSnapIndex=(offset:number,velocity:number,pageSize:number,count:number,projection=.16)=>
  core.page_snap_index(offset,velocity,pageSize,count,projection)

export function navigationEdge(p:Point,d:Display,apple:boolean,legacy:boolean):Edge|undefined {
  const b=d.exact
  return (b
    ? oil.navigation_edge(milli(p.x*d.px/d.width),milli(p.y*d.py/d.height),milli(d.px),milli(d.py),
        milli(b.gestureTop),milli(b.gestureBottom),milli(b.gestureSide),apple,legacy,true)
    : oil.navigation_edge(milli(p.x),milli(p.y),milli(d.width),milli(d.height),milli(d.top),
        milli(d.bottom),milli(d.left),apple,legacy,false)) || undefined
}
export function recognize(edge:Edge,start:Point,end:Point,m:Display,apple:boolean,pauseMs:number):Mode {
  return oil.navigation_gesture(edge,milli(start.x),milli(end.x-start.x),milli(end.y-start.y),
    milli(m.width),milli(m.height),apple,milli(pauseMs))
}

function selectPinchMode(session:Session):PinchDispatchMode {
  if (typeof session.pointer === 'function') return 'pointer'
  if (session.multiTouch?.() && typeof session.secondTouch === 'function') return 'multiTouch'
  if (typeof session.pinch === 'function') return 'pinch'
  return 'scroll'
}

type Host = {
  get:()=>{device:Device,display:Display,session?:Session,app:boolean,active:boolean,reduce:boolean}
  go:(mode:SystemPage)=>void, cycle:(reverse:boolean)=>void, back:()=>void, input?:()=>void
  log:(name:string,value:unknown)=>void
}
type Finger = {edge?:Edge,session:Session,display:Display}
type AltPinch = {
  pointerId:number
  session:Session
  display:Display
  mode:PinchDispatchMode
  center:Point
  lastPointer:Point
  startDist:number
  startAngle:number
  lastScale:number
  scale:number
  rotation:number
  p1:Point
  p2:Point
}
export class Gestures {
  private input=document.createElement('div')
  private ring=document.createElement('div')
  private finger?:Finger
  private second?:Finger & {point:Point}
  private secondRing?:HTMLDivElement
  private altPinch?:AltPinch
  private altHover?:{ center:Point, lastPointer:Point, p1:Point, p2:Point }
  private motion=makeDevice({})
  private preview=new BigInt64Array(this.motion.cells.buffer,this.motion.cells.byteOffset+8*this.motion.motion_output(),3)
  private fade=0
  private surface:HTMLElement
  constructor(private host:Host,root:HTMLElement) {
    const pad=this.input
    this.surface=root.querySelector('#surface')!
    pad.id='touch-plane'
    pad.setAttribute('aria-hidden','true')
    this.ring.id='finger'
    pad.append(this.ring)
    root.append(pad)
    pad.onpointerdown=e=>this.pointer('down',e)
    pad.onpointermove=e=>{
      if (this.altPinch) {
        if (e.pointerId === this.altPinch.pointerId) this.moveAltPinch(e)
        return
      }
      if (e.altKey && !this.finger && !this.second && !pad.hidden) {
        this.previewAltReticles(e)
        return
      }
      if (this.altHover) this.clearAltPreview()
      const slot=Number(this.motion.pointer_motion(BigInt(e.pointerId),BigInt(stamp(e)),+!!this.finger,+(e.pointerType==='mouse'),+!!e.buttons,+pad.hidden))
      if (!slot) return
      if (slot===2) return this.secondTouch('move',this.position(e))
      if (this.finger) this.touch('move',this.position(e))
      else this.show(this.position(e),false)
    }
    pad.onpointerup=e=>this.pointer('up',e)
    pad.onlostpointercapture=pad.onpointercancel=e=>this.pointer('cancel',e)
    pad.onpointerleave=()=>this.pointer('leave')
    pad.oncontextmenu=e=>e.preventDefault()
    pad.onwheel=e=>{
      const {session,active}=host.get()
      if (!session?.scroll) return
      e.preventDefault()
      if (!active) host.input?.()
      session.scroll(e.deltaY,e.deltaX,this.position(e))
    }
    window.addEventListener('keyup',e=>{
      if (e.key === 'Alt' && !this.altPinch && this.altHover) this.clearAltPreview()
    })
    window.addEventListener('blur',()=>this.pointer('blur'))
  }
  private ensureSecondRing():HTMLDivElement {
    if (!this.secondRing) {
      this.secondRing=document.createElement('div')
      this.secondRing.id='finger-2'
      this.input.append(this.secondRing)
    }
    return this.secondRing
  }
  private positionRing(el:HTMLElement, p:Point, m:Display, pressed:boolean, reticle=false) {
    el.classList.add('visible')
    el.classList.toggle('pressed', pressed)
    el.classList.toggle('alt-reticle', reticle)
    el.style.transform='translate3d('+p.x*m.width/m.px+'px,'+p.y*m.height/m.py+'px,0)'
  }
  private showDualReticles(p1:Point, p2:Point, m:Display, pressed:boolean) {
    clearTimeout(this.fade)
    this.positionRing(this.ring, p1, m, pressed, true)
    this.positionRing(this.ensureSecondRing(), p2, m, pressed, true)
  }
  private clearDualReticles() {
    this.ring.classList.remove('visible','pressed','alt-reticle')
    this.secondRing?.classList.remove('visible','pressed','alt-reticle')
  }
  private clearAltPreview() {
    this.altHover=undefined
    if (!this.finger && !this.second && !this.altPinch) this.clearDualReticles()
  }
  private previewAltReticles(e:PointerEvent) {
    const {display:m}=this.host.get()
    const p=this.position(e)
    let center:Point
    let p1:Point
    let p2:Point
    if (e.shiftKey && this.altHover) {
      const dx=p.x - this.altHover.lastPointer.x
      const dy=p.y - this.altHover.lastPointer.y
      center={ x:clamp(this.altHover.center.x + dx, 0, m.px), y:clamp(this.altHover.center.y + dy, 0, m.py) }
      p1={ x:clamp(this.altHover.p1.x + dx, 0, m.px), y:clamp(this.altHover.p1.y + dy, 0, m.py) }
      p2={ x:clamp(this.altHover.p2.x + dx, 0, m.px), y:clamp(this.altHover.p2.y + dy, 0, m.py) }
    } else {
      center=this.altHover?.center ?? { x:m.px/2, y:m.py/2 }
      p1=p
      p2=mirrorPoint(p, center, m)
    }
    this.altHover={ center, lastPointer:p, p1, p2 }
    this.showDualReticles(p1, p2, m, false)
  }
  private dispatchPinch(
    session:Session,
    mode:PinchDispatchMode,
    phase:'start'|'move'|'end'|'cancel',
    p1:Point,
    p2:Point,
    center:Point,
    scale:number,
    rotation:number,
    deltaScale:number,
  ) {
    const {app,active}=this.host.get()
    if (app && !active) this.host.input?.()
    const action = phase==='start' ? 'down' : phase==='move' ? 'move' : phase==='end' ? 'up' : 'cancel'
    if (mode === 'pointer') {
      session.pointer?.(action, p1, 1)
      session.pointer?.(action, p2, 2)
      return
    }
    if (mode === 'multiTouch') {
      if (action === 'cancel') {
        session.cancel ? session.cancel() : (session.touch('up', p1), session.secondTouch?.('cancel', p2))
      } else {
        session.touch(action, p1)
        session.secondTouch?.(action, p2)
      }
      return
    }
    const payload:PinchEvent = { phase, scale, rotation, center, points:[p1, p2] }
    if (mode === 'pinch') {
      session.pinch?.(payload)
      return
    }
    session.event?.('pinch', JSON.stringify(payload))
    if (phase === 'move' && Math.abs(deltaScale) > 1e-4 && session.scroll) {
      // Negative deltaY zooms in (wheel up), positive deltaY zooms out (wheel down).
      session.scroll(-deltaScale * 240, 0, center)
    }
  }
  private startAltPinch(e:PointerEvent) {
    const {session,display:m}=this.host.get()
    if (!session) return
    e.preventDefault()
    if (this.finger || this.second) this.cancel()
    const p=this.position(e)
    const center=this.altHover?.center ?? { x:m.px/2, y:m.py/2 }
    const p1=this.altHover && e.shiftKey ? this.altHover.p1 : p
    const p2=this.altHover && e.shiftKey ? this.altHover.p2 : mirrorPoint(p, center, m)
    const startDist=Math.max(1, core.pinch_distance(p1.x, p1.y, p2.x, p2.y))
    const startAngle=core.pinch_angle(p1.x, p1.y, p2.x, p2.y)
    const mode=selectPinchMode(session)
    this.input.setPointerCapture?.(e.pointerId)
    this.altHover=undefined
    this.altPinch={
      pointerId:e.pointerId, session, display:m, mode, center, lastPointer:p,
      startDist, startAngle, lastScale:1, scale:1, rotation:0, p1, p2,
    }
    this.showDualReticles(p1, p2, m, true)
    try {
      this.dispatchPinch(session, mode, 'start', p1, p2, center, 1, 0, 0)
    } catch (error) {
      this.endAltPinch('cancel')
      throw error
    }
  }
  private moveAltPinch(e:PointerEvent) {
    const active=this.altPinch
    if (!active) return
    const {session,display:m}=this.host.get()
    if (session !== active.session || m !== active.display) return this.endAltPinch('cancel')
    const p=this.position(e)
    if (e.shiftKey) {
      const dx=p.x - active.lastPointer.x
      const dy=p.y - active.lastPointer.y
      active.center={ x:clamp(active.center.x + dx, 0, m.px), y:clamp(active.center.y + dy, 0, m.py) }
      active.p1={ x:clamp(active.p1.x + dx, 0, m.px), y:clamp(active.p1.y + dy, 0, m.py) }
      active.p2={ x:clamp(active.p2.x + dx, 0, m.px), y:clamp(active.p2.y + dy, 0, m.py) }
    } else {
      active.p1=p
      active.p2=mirrorPoint(p, active.center, m)
    }
    active.lastPointer=p
    const geometry=JSON.parse(core.pinch_geometry(active.p1.x, active.p1.y, active.p2.x, active.p2.y,
      active.startDist, active.startAngle)) as {scale:number,rotation:number}
    const nextScale=geometry.scale
    const deltaScale=nextScale - active.lastScale
    active.lastScale=nextScale
    active.scale=nextScale
    active.rotation=geometry.rotation
    this.showDualReticles(active.p1, active.p2, m, true)
    try {
      this.dispatchPinch(active.session, active.mode, 'move', active.p1, active.p2, active.center, active.scale, active.rotation, deltaScale)
    } catch (error) {
      this.endAltPinch('cancel')
      throw error
    }
  }
  private endAltPinch(phase:'end'|'cancel') {
    const active=this.altPinch
    if (!active) return
    this.altPinch=undefined
    this.altHover=undefined
    if (this.input.hasPointerCapture?.(active.pointerId)) {
      this.input.releasePointerCapture?.(active.pointerId)
    }
    this.clearDualReticles()
    try {
      this.dispatchPinch(active.session, active.mode, phase, active.p1, active.p2, active.center, active.scale, active.rotation, 0)
    } finally {
      this.host.log('pinch', {
        phase,
        scale: core.round_scale(active.scale),
        rotation: core.round_rotation_deg(active.rotation),
        center: { x: core.round_js(active.center.x), y: core.round_js(active.center.y) },
        mode: active.mode,
      })
    }
  }
  async pinch(opts:{ scale:number, center?:Point, duration?:number, rotation?:number }) {
    const {session,display:m}=this.host.get()
    if (!session) throw new Error('No active session for pinch.')
    if (this.finger || this.second || this.altPinch) this.cancel()
    const center:Point = opts.center
      ? { x: clamp(opts.center.x, 0, m.px), y: clamp(opts.center.y, 0, m.py) }
      : { x: m.px / 2, y: m.py / 2 }
    const duration = Math.max(0, Math.min(10000, Math.round(opts.duration ?? 320)))
    const steps = duration === 0 ? 4 : Math.max(4, Math.min(24, Math.round(duration / 20)))
    const seq = computePinchSequence({
      scale: opts.scale,
      center,
      display: m,
      steps,
      rotationDeg: opts.rotation ?? 0,
    })
    const mode = selectPinchMode(session)
    const stepMs = duration > 0 ? duration / (seq.length - 1) : 0
    let prevScale = 1
    try {
      const first = seq[0]
      this.showDualReticles(first.p1, first.p2, m, true)
      this.dispatchPinch(session, mode, 'start', first.p1, first.p2, center, first.scale, first.rotation, 0)
      for (let i = 1; i < seq.length; i++) {
        if (stepMs > 0) await new Promise<void>(resolve => setTimeout(resolve, stepMs))
        const live = this.host.get()
        if (live.session !== session || live.display !== m) {
          this.dispatchPinch(session, mode, 'cancel', seq[i - 1].p1, seq[i - 1].p2, center, prevScale, seq[i - 1].rotation, 0)
          throw new Error('Pinch interrupted by screen change.')
        }
        const cur = seq[i]
        const delta = cur.scale - prevScale
        prevScale = cur.scale
        this.showDualReticles(cur.p1, cur.p2, m, true)
        this.dispatchPinch(session, mode, 'move', cur.p1, cur.p2, center, cur.scale, cur.rotation, delta)
      }
      const last = seq[seq.length - 1]
      this.dispatchPinch(session, mode, 'end', last.p1, last.p2, center, last.scale, last.rotation, 0)
      this.host.log('pinch', {
        phase: 'end',
        scale: core.round_scale(last.scale),
        rotation: core.round_rotation_deg(last.rotation),
        center: { x: core.round_js(center.x), y: core.round_js(center.y) },
        mode,
      })
      return {
        scale: last.scale,
        rotation: opts.rotation ?? 0,
        center,
        from: [first.p1, first.p2] as [Point, Point],
        to: [last.p1, last.p2] as [Point, Point],
        mode,
      }
    } finally {
      this.clearDualReticles()
    }
  }
  private position(e:MouseEvent) {
    const r=this.input.getBoundingClientRect(),{display:m}=this.host.get()
    return {x:project(e.clientX-r.left,r.width,m.px),y:project(e.clientY-r.top,r.height,m.py)}
  }
  private pointer(kind:'down'|'up'|'cancel'|'leave'|'blur'|'disable',e?:PointerEvent) {
    if (this.altPinch) {
      if (kind === 'up' && e && e.pointerId === this.altPinch.pointerId) return this.endAltPinch('end')
      if (kind === 'cancel' && e && e.pointerId === this.altPinch.pointerId) return this.endAltPinch('cancel')
      if (kind === 'blur' || kind === 'disable') return this.endAltPinch('cancel')
      return
    }
    if (kind === 'down' && e?.altKey && e.button === 0 && !this.input.hidden) {
      return this.startAltPinch(e)
    }
    if ((kind === 'leave' || kind === 'blur' || kind === 'disable') && this.altHover) {
      this.clearAltPreview()
    }
    const dual=kind==='down' && e?.pointerType==='touch' && !this.finger?.edge &&
      !!(this.finger ?? this.second)?.session.multiTouch?.()
    const action=this.motion.pointer_event(kind,e?.pointerId??0,e?stamp(e):0,e?.button===0,e?.isPrimary!==false,!!this.finger,this.input.hidden,dual)
    if (action==='hide') return this.hide()
    if (action==='cancel_all') return this.cancel()
    if (action==='cancel') return this.cancelFirst()
    if (action==='second_cancel') return this.cancelSecond()
    if (!action || !e) return
    if (action==='second_up') return this.secondTouch('up',this.position(e))
    if (action==='second') {
      e.preventDefault()
      this.input.setPointerCapture(e.pointerId)
      this.motion.capture_second(e.pointerId,stamp(e))
      return this.secondTouch('down',this.position(e))
    }
    if (action==='down') {
      e.preventDefault()
      if (this.finger || this.second && !this.motion.second_captured()) this.cancel()
      if (this.finger) return // Cancellation can synchronously start another contact.
      this.input.setPointerCapture(e.pointerId)
      this.motion.capture_pointer(e.pointerId,stamp(e))
    }
    this.touch(action,this.position(e))
    if (action==='up' && !this.finger && e.pointerType!=='mouse') this.hide()
  }
  enable(value:boolean) { this.input.hidden=!value; if (!value) this.pointer('disable') }
  // Opaque identity for canceling only the contact a controller started.
  get contact():object|undefined { return this.finger }
  get secondContact():object|undefined { return this.second }
  get secondState() {
    if (!this.second) return
    const {x,y}=this.second.point
    return {x:Math.round(x),y:Math.round(y),down:true}
  }
  private point(start:boolean) { return {x:this.motion.contact_x(start)/1000,y:this.motion.contact_y(start)/1000} }
  get state() {
    if (!this.finger) return
    const {x,y}=this.point(false)
    return {x:Math.round(x),y:Math.round(y),down:true,edge:this.finger.edge}
  }
  private show(p:Point,down:boolean,m=this.host.get().display) {
    clearTimeout(this.fade)
    this.ring.classList.add('visible')
    this.ring.classList.toggle('pressed',down)
    this.ring.classList.remove('alt-reticle')
    this.ring.style.transform='translate3d('+p.x*m.width/m.px+'px,'+p.y*m.height/m.py+'px,0)'
    if (!down) this.fade=window.setTimeout(()=>this.hide(),1250)
  }
  private hide() { this.ring.classList.remove('visible','pressed','alt-reticle') }
  private reset(end=true) {
    for (const k of ['transform','border-radius','opacity']) this.surface.style.removeProperty(k)
    if (end) this.input.removeAttribute('data-edge')
  }
  private release() {
    this.reset()
    if (!this.motion.detach_pointer()) return
    const id=this.motion.captured_pointer()
    if (this.input.hasPointerCapture?.(id)) this.input.releasePointerCapture(id)
  }
  private releaseSecond() {
    this.second=undefined
    this.secondRing?.classList.remove('visible','pressed','alt-reticle')
    if (!this.motion.detach_second()) return
    const id=this.motion.second_pointer()
    if (this.input.hasPointerCapture?.(id)) this.input.releasePointerCapture(id)
  }
  cancelSecond() {
    const second=this.second
    this.releaseSecond()
    second?.session.secondTouch?.('cancel',second.point)
  }
  cancelFirst() {
    if (!this.second) return this.cancel()
    const f=this.finger
    this.finger=undefined
    this.release()
    this.hide()
    if (f && !f.edge) f.session.cancelFirst?.()
  }
  cancel() {
    if (this.altPinch) this.endAltPinch('cancel')
    if (this.altHover) this.clearAltPreview()
    const f=this.finger,second=this.second
    this.finger=undefined
    this.releaseSecond()
    this.release()
    this.hide()
    if (second) second.session.cancel?.()
    else if (f && !f.edge) f.session.cancel ? f.session.cancel() : f.session.touch('up',this.point(false))
  }
  // The extra contact stays with the game. Only the first finger can
  // start system navigation, so using both sticks never starts a swipe.
  secondTouch(action:'down'|'move'|'up',p:Point) {
    const {session,display,app,active}=this.host.get()
    const owner=this.second ?? this.finger
    if (owner && (owner.session!==session || owner.display!==display)) return this.cancel()
    if (action==='down') {
      if (this.second) throw new Error('The second finger is already down.')
      if (this.finger?.edge || !session?.multiTouch?.() || !session.secondTouch) {
        this.releaseSecond()
        throw new Error('A second finger requires an active touch-enabled game.')
      }
      this.second={session,display,point:p}
    }
    const f=this.second
    if (!f) return
    f.point=p
    if (action==='up') this.releaseSecond()
    else {
      const ring=this.ensureSecondRing()
      ring.classList.add('visible','pressed')
      ring.classList.remove('alt-reticle')
      ring.style.transform='translate3d('+p.x*display.width/display.px+'px,'+p.y*display.height/display.py+'px,0)'
    }
    try {
      if (app && !active) this.host.input?.()
      if (action==='up'||this.second===f) f.session.secondTouch?.(action,p)
    } catch (error) {
      if (this.second===f) this.cancelSecond()
      throw error
    }
  }
  touch:Touch=(action,p)=>{
    const {device,display:m,session,app,active,reduce}=this.host.get()
    if (!session) return this.cancel()
    const apple=device.os==='ios',now=milli(performance.now()),px=milli(p.x),py=milli(p.y)
    const deliver:Touch=(event,point)=>{
      const owner=this.finger
      try {
        if (app && !active) this.host.input?.()
        if (this.finger===owner) session.touch(event,point)
      } catch (error) {
        if (owner && this.finger===owner) this.cancel()
        throw error
      }
    }
    if (action==='down') {
      if (this.finger) throw new Error('A finger is already down. Lift or cancel it first.')
      this.show(p,true,m)
      const b=m.exact,flags=(+apple)|((+(device.shell==='home'))<<1)|((+!!b)<<2)|((+(app && !active))<<3)
      const edge=(this.motion.start_contact(px,py,now,m.width,m.height,m.px,m.py,milli(m.scale),
        milli(b?b.gestureTop:m.top),milli(b?b.gestureBottom:m.bottom),milli(b?b.gestureSide:m.left),flags) || undefined) as Edge|undefined
      this.finger={edge,session,display:m}
      if (!edge) deliver('down',p)
      else this.input.dataset.edge=edge
      return
    }
    const f=this.finger
    if (!f) return
    if (f.session!==session || f.display!==m) return this.cancel()
    this.show(p,action!=='up',m)
    if (action==='move') {
      const step=Number(this.motion.move_step(BigInt(px),BigInt(py),BigInt(now),+reduce))
      if (step===1) return deliver('move',p)
      if (!step) return this.reset(false)
      const style=this.surface.style,v=(i:number)=>Number(this.preview[i])/1e6
      if (step===2) style.opacity=String(v(1))
      else if (step===3) { style.transform='translateY('+v(0)+'px) scale('+v(1)+')'; style.borderRadius=v(2)+'px' }
      else style.transform='translateX('+v(0)+'px)'
      return
    }
    const result:Mode=this.motion.finish_contact(px,py,now,apple),from=this.point(true)
    const duration=this.motion.contact_duration(now),effect=this.motion.gesture_delivery(result)
    this.release()
    if (effect==='tap') {
      // The guest owns this finger during replay. It may cancel the tap,
      // switch tasks or start a new contact synchronously from its down.
      f.edge=undefined
      deliver('down',from)
      if (this.finger!==f) return
      const live=this.host.get()
      if (live.session!==session || live.display!==m) return this.cancel()
    }
    this.finger=undefined
    if (effect==='tap' || effect==='lift') deliver('up',p)
    else if (effect==='back') this.host.back()
    else if (effect==='cycle') this.host.cycle(result==='previous')
    else if (effect==='go') this.host.go(result as SystemPage)
    this.host.log('gesture',{result,from,to:p,duration})
  }
}
