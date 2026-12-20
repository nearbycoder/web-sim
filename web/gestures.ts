import type { Device, Display, Point, Session, Touch } from './types'
import type { SystemPage } from './launcher'
import { project } from './display'
import { deviceRules as oil } from '../runtime/devices.mjs'
import makeDevice from '../runtime/wasm/device.mjs'

export type Edge = 'top'|'bottom'|'left'|'right'
type Mode = 'app'|'home'|'recents'|'next'|'previous'|'back'|'notifications'|'quick'|'cancel'
const milli = (value:number) => Math.round(value*1000)
const stamp = (e:PointerEvent) => milli(e.timeStamp||0)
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

type Host = {
  get:()=>{device:Device,display:Display,session?:Session,app:boolean,active:boolean,reduce:boolean}
  go:(mode:SystemPage)=>void, cycle:(reverse:boolean)=>void, back:()=>void, input?:()=>void
  log:(name:string,value:unknown)=>void
}
type Finger = {edge?:Edge,session:Session,display:Display}
export class Gestures {
  private input=document.createElement('div')
  private ring=document.createElement('div')
  private finger?:Finger
  private second?:Finger & {point:Point}
  private secondRing?:HTMLDivElement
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
      const slot=Number(this.motion.raw.pointer_motion(BigInt(e.pointerId),BigInt(stamp(e)),+!!this.finger,+(e.pointerType==='mouse'),+!!e.buttons,+pad.hidden))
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
    window.addEventListener('blur',()=>this.pointer('blur'))
  }
  private position(e:MouseEvent) {
    const r=this.input.getBoundingClientRect(),{display:m}=this.host.get()
    return {x:project(e.clientX-r.left,r.width,m.px),y:project(e.clientY-r.top,r.height,m.py)}
  }
  private pointer(kind:'down'|'up'|'cancel'|'leave'|'blur'|'disable',e?:PointerEvent) {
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
    this.ring.style.transform='translate3d('+p.x*m.width/m.px+'px,'+p.y*m.height/m.py+'px,0)'
    if (!down) this.fade=window.setTimeout(()=>this.hide(),1250)
  }
  private hide() { this.ring.classList.remove('visible','pressed') }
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
    this.secondRing?.classList.remove('visible','pressed')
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
      if (!this.secondRing) {
        this.secondRing=document.createElement('div')
        this.secondRing.id='finger-2'
        this.input.append(this.secondRing)
      }
      this.secondRing.classList.add('visible','pressed')
      this.secondRing.style.transform='translate3d('+p.x*display.width/display.px+'px,'+p.y*display.height/display.py+'px,0)'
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
      const step=Number(this.motion.raw.move_step(BigInt(px),BigInt(py),BigInt(now),+reduce))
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
