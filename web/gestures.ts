import type { Device, Display, Point, Session, Touch } from './types'
import type { SystemPage } from './launcher'
import { project } from './display'

export type Edge = 'top'|'bottom'|'left'|'right'
type Mode = 'app'|'home'|'recents'|'next'|'previous'|'back'|'notifications'|'quick'|'cancel'
export function navigationEdge(p:Point,d:Display,apple:boolean,legacy:boolean):Edge|undefined {
  if (p.y<Math.max(14,Math.min(d.top,26))) return 'top'
  if (!legacy && p.y>=d.height-Math.max(18,d.bottom*.77)) return 'bottom'
  if (p.x<Math.max(12,d.left*.5)) return 'left'
  if (!apple && p.x>d.width-14) return 'right'
}
export function recognize(edge:Edge,start:Point,end:Point,m:Display,apple:boolean,pauseMs:number):Mode {
  const dx=end.x-start.x,dy=end.y-start.y
  if (Math.hypot(dx,dy)<9) return 'app'
  if (edge==='bottom') {
    if (Math.abs(dx)>48 && Math.abs(dx)>Math.abs(dy)) return dx>0?'previous':'next'
    if (dy< -Math.min(62,m.height*.12)) return pauseMs>=245?'recents':'home'
  } else if (edge==='top' && dy>43 && dy>Math.abs(dx)) {
    return apple && start.x>m.width*.56?'quick':'notifications'
  } else if ((edge==='left'?dx:-dx)>49 && Math.abs(dx)>Math.abs(dy)*1.18) return 'back'
  return 'cancel'
}

type Host = {
  get:()=>{device:Device,display:Display,session?:Session,app:boolean,active:boolean,reduce:boolean}
  go:(mode:SystemPage)=>void
  cycle:(reverse:boolean)=>void
  back:()=>void
  log:(name:string,value:unknown)=>void
}

type Finger = {start:Point,last:Point,anchor:Point,lastMove:number,t0:number,edge?:Edge,session:Session,display:Display}
export class Gestures {
  private input=document.createElement('div')
  private ring=document.createElement('div')
  private finger?:Finger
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
    let active:number|undefined
    const point=(e:MouseEvent)=>{
      const r=pad.getBoundingClientRect()
      const {display:m}=host.get()
      return {x:project(e.clientX-r.left,r.width,m.px),y:project(e.clientY-r.top,r.height,m.py)}
    }
    pad.onpointerdown=e=>{
      if (active!==undefined || e.button!==0) return
      e.preventDefault()
      active=e.pointerId
      pad.setPointerCapture(active)
      this.cancel()
      this.touch('down',point(e))
    }
    pad.onpointermove=e=>{
      if (e.pointerId===active) this.touch('move',point(e))
      else if (active===undefined && !this.finger && e.pointerType==='mouse') this.show(point(e),false)
    }
    pad.onpointerup=e=>{
      if (e.pointerId!==active) return
      active=undefined
      this.touch('up',point(e))
      if (e.pointerType!=='mouse') this.hide()
    }
    pad.onlostpointercapture=pad.onpointercancel=e=>{
      if (e.pointerId===active) { active=undefined;this.cancel() }
    }
    pad.onpointerleave=()=>{if (!this.finger)this.hide()}
    pad.oncontextmenu=e=>e.preventDefault()
    pad.onwheel=e=>{
      const {session}=host.get()
      if (session?.scroll) { e.preventDefault();session.scroll(e.deltaY,e.deltaX,point(e)) }
    }
    window.addEventListener('blur',()=>{if(active!==undefined){this.cancel();active=undefined}this.hide()})
  }
  enable(value:boolean) { this.input.hidden=!value }
  get state() { return this.finger ? {x:Math.round(this.finger.last.x),y:Math.round(this.finger.last.y),down:true,edge:this.finger.edge} : undefined }
  private show(p:Point,down:boolean) {
    const {display:m}=this.host.get()
    clearTimeout(this.fade)
    this.ring.classList.add('visible')
    this.ring.classList.toggle('pressed',down)
    this.ring.style.transform='translate3d('+p.x*m.width/m.px+'px,'+p.y*m.height/m.py+'px,0)'
    if (!down) this.fade=window.setTimeout(()=>this.hide(),1250)
  }
  private hide() {this.ring.classList.remove('visible','pressed')}
  private reset() {
    this.surface.style.removeProperty('transform')
    this.surface.style.removeProperty('border-radius')
    this.surface.style.removeProperty('opacity')
    this.input.removeAttribute('data-edge')
  }
  cancel() {
    const f=this.finger
    this.finger=undefined
    if (f && !f.edge) {
      if (f.session.cancel) f.session.cancel()
      else f.session.touch('up',f.last)
    }
    this.reset()
    this.hide()
  }
  touch:Touch=(action,p)=>{
    const {device,display:m,session,app,active,reduce}=this.host.get()
    if (!session) return
    const apple=device.os==='ios'
    const logical=(v:Point)=>({x:v.x*m.width/m.px,y:v.y*m.height/m.py})
    const now=performance.now()
    this.show(p,action!=='up')
    if (action==='down') {
      if (this.finger) throw new Error('A finger is already down. Lift or cancel it first.')
      const edge=app && !active ? navigationEdge(logical(p),m,apple,device.shell==='home') : undefined
      this.finger={start:p,last:p,anchor:p,lastMove:now,t0:now,edge,session,display:m}
      if (!edge) session.touch('down',p)
      else this.input.dataset.edge=edge
      return
    }
    const f=this.finger
    if (!f) return
    if (f.session!==session || f.display!==m) return this.cancel()
    const start=logical(f.start),end=logical(p)
    f.last=p
    if (Math.hypot(p.x-f.anchor.x,p.y-f.anchor.y)>m.scale*4) {
      f.lastMove=now;f.anchor=p
    }
    if (action==='move') {
      if (!f.edge) return f.session.touch('move',p)
      const dist=f.edge==='bottom'?start.y-end.y:f.edge==='top'?end.y-start.y:f.edge==='left'?end.x-start.x:start.x-end.x
      const factor=Math.min(1, Math.max(0,dist/(m.height*.45)))
      if (!reduce && factor>0) {
        const surface=this.surface.style
        if (f.edge==='bottom') {
          surface.transform='translateY('+(-factor*26)+'px) scale('+(1-factor*.25)+')'
          surface.borderRadius=factor*34+'px'
        } else if (f.edge==='top') surface.opacity=String(1-.45*factor)
        else surface.transform='translateX('+(f.edge==='left'?1:-1)*factor*60+'px)'
      }
      return
    }
    this.finger=undefined
    this.reset()
    const result=f.edge ? recognize(f.edge,start,end,m,apple,now-f.lastMove) : 'app'
    if (result==='app') {
      if(f.edge) f.session.touch('down',f.start)
      f.session.touch('up',p)
    } else if (result==='back') this.host.back()
    else if (result==='next'||result==='previous') this.host.cycle(result==='previous')
    else if (result!=='cancel') this.host.go(result)
    this.host.log('gesture',{result,from:f.start,to:p,duration:Math.round(now-f.t0)})
  }
}
