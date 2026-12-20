import makeUI from '../runtime/wasm/iosui.mjs'
import {fixed,points} from './ios-oil'
import type {Hit,Rect} from './paint'
import type {Element,Scene} from './ios-scene'
import type {Point,Touch} from './types'

export const DECELERATION_RATE_NORMAL=0.998
export const FLING_MIN_VELOCITY=60
export const FLING_STOP_VELOCITY=8
export const MAX_FLING_VELOCITY=6000
export const VELOCITY_WINDOW_MS=80
export const EDGE_BACK_WIDTH=28
export const EDGE_BACK_COMMIT_PROGRESS=0.35
export const EDGE_BACK_COMMIT_VELOCITY=450

export type SheetReleaseAction='expand'|'collapse'|'dismiss'|'snap'

const defaultNow=()=>typeof performance!=='undefined'?performance.now():Date.now()

type VelocitySample={x:number,y:number,t:number}

// Rolling pointer velocity tracker over the last ~80 ms for scroll flings,
// interactive left-edge swipe-back, and velocity-driven sheet detents.
export class VelocityTracker {
  private samples:VelocitySample[]=[]
  constructor(private windowMs=VELOCITY_WINDOW_MS,private now:()=>number=defaultNow) {}
  reset(){this.samples.length=0}
  add(x:number,y:number,t=this.now()) {
    const prev=this.samples.at(-1)
    if(prev&&t-prev.t>this.windowMs)this.samples.length=0
    this.samples.push({x,y,t})
    this.prune(t)
  }
  private prune(t:number) {
    const cutoff=t-this.windowMs
    let drop=0
    while(drop<this.samples.length-1&&this.samples[drop].t<cutoff)drop++
    if(drop>0)this.samples.splice(0,drop)
  }
  velocity(t=this.now()):{vx:number,vy:number} {
    this.prune(t)
    let end=this.samples.length-1
    while(end>0&&this.samples[end].x===this.samples[end-1].x&&this.samples[end].y===this.samples[end-1].y)end--
    if(end<1)return {vx:0,vy:0}
    const first=this.samples[0],last=this.samples[end]
    if(t-last.t>Math.min(this.windowMs,40))return {vx:0,vy:0}
    const dtMs=last.t-first.t
    if(dtMs<4)return {vx:0,vy:0}
    const dt=dtMs/1000
    const clamp=(v:number)=>Math.max(-MAX_FLING_VELOCITY,Math.min(MAX_FLING_VELOCITY,v))
    return {vx:clamp((last.x-first.x)/dt),vy:clamp((last.y-first.y)/dt)}
  }
}

// Frame-rate independent continuous integration of Apple's
// UIScrollViewDecelerationRateNormal exponential decay (v *= 0.998^dtMs).
export function stepDeceleration(velocity:number,dtSeconds:number,rate=DECELERATION_RATE_NORMAL):{delta:number,velocity:number,active:boolean} {
  if(Math.abs(velocity)<FLING_STOP_VELOCITY)return {delta:0,velocity:0,active:false}
  const dt=Math.min(Math.max(dtSeconds,0),0.05)
  if(dt<=0)return {delta:0,velocity,active:true}
  const dtMs=dt*1000
  const decay=Math.pow(rate,dtMs)
  const k=Math.log(rate)*1000
  const delta=velocity*(decay-1)/k
  const nextVelocity=velocity*decay
  if(Math.abs(nextVelocity)<FLING_STOP_VELOCITY)return {delta,velocity:0,active:false}
  return {delta,velocity:nextVelocity,active:true}
}

export function resolveSheetDetent(offset:number,velocityY:number,adjustable:boolean,expanded:boolean):SheetReleaseAction {
  const projected=offset+velocityY*0.16
  if(adjustable&&!expanded) {
    if(offset<-45||velocityY<-420||(offset<-18&&projected<-50))return 'expand'
  }
  if(adjustable&&expanded) {
    if(velocityY<-300)return 'snap'
    if((offset>=220&&velocityY>=0)||(offset>90&&velocityY>1100))return 'dismiss'
    if(offset>=55||velocityY>420||(offset>20&&projected>=60))return 'collapse'
    return 'snap'
  }
  if(velocityY<-300)return 'snap'
  if(offset>=72||velocityY>480||(offset>24&&projected>=80))return 'dismiss'
  return 'snap'
}

export type Menu={items:Element[],anchor?:Rect,bounds?:Rect,worker:boolean,scroll:number,limit:number}
type Host={
  controls:()=>Hit[],scroll:()=>number,pan:(offset:number,options?:{bounce?:boolean})=>void,repaint:()=>void,
  activate:(id:number)=>void,refresh:(id:number)=>void,back:()=>void,resizeSheet?:(expanded:boolean)=>void,
  onTouchDown?:()=>void,onPanEnd?:(velocity:number,editor?:boolean)=>void,
  onSheetRelease?:(action:SheetReleaseAction,offset:number,velocityY:number)=>void,
  canEdgeBack?:()=>boolean,viewportWidth?:()=>number,
  onEdgeBackStart?:()=>void,onEdgeBackEnd?:(commit:boolean,progress:number,velocityX:number)=>void,
}

// The device recognizer owns system edges. Oil recognizes application
// gestures and returns the operations to perform on the current scene.
export class IOSGestures {
  readonly rows=new Map<Hit,Element>()
  menu?:Menu; pressed?:Hit; tapPoint?:Point; private timer?:number; private anchor?:Rect
  private tracker=new VelocityTracker()
  private edgeArmed=false; private edgeStartX=0; private edgeStartY=0
  private touchStartX=0; private touchStartY=0
  private sheetAdjustable=false; private sheetExpanded=false
  private sceneCanGoBack=false; private sceneBlocked=false
  edgeBackActive=false
  edgeBackProgress=0
  constructor(private host:Host,private ui=makeUI()) {}
  get overscroll(){return points(this.ui.overscroll())}
  get progress(){return points(this.ui.pull_progress())}
  get sheetOffset(){return points(this.ui.sheet_offset())}
  get refreshing():boolean{return this.ui.refreshing()}
  set refreshing(value:boolean){this.ui.set_refreshing(value)}
  get refreshX():number{return this.ui.refresh_x()}
  get refreshTop():number{return this.ui.refresh_top()}
  get swipe(){const id:number=this.ui.swipe_id();return id?{id,offset:points(this.ui.swipe_offset())}:undefined}
  beginPaint(){this.rows.clear();this.ui.clear_regions()}
  get sourceOffset(){return points(this.ui.source_offset())}
  sourceRegion=(r:Rect&{limit:number})=>points(this.ui.source_region(fixed(r.x),fixed(r.y),fixed(r.width),fixed(r.height),fixed(r.limit)))
  accessoryRegion=(r:Rect&{limit:number})=>points(this.ui.accessory_region(fixed(r.x),fixed(r.y),fixed(r.width),fixed(r.height),fixed(r.limit)))
  editorRegion=(r:Rect&{limit:number,caret:number,leading:number,index:number,initial:number})=>points(
    this.ui.editor_region(fixed(r.x),fixed(r.y),fixed(r.width),fixed(r.height),fixed(r.limit),fixed(r.caret),fixed(r.leading),r.index,fixed(r.initial)))
  refreshArea=(id:number,x:number,y:number,w:number,bottom:number)=>this.ui.list_region(id,x,y,w,bottom)
  private inRect(x:number,y:number,r:Rect){return this.ui.in_rect(x,y,fixed(r.x),fixed(r.y),fixed(r.width),fixed(r.height))}
  private hit(p:Point){const x=fixed(p.x),y=fixed(p.y);return this.host.controls().find(c=>!c.disabled&&this.inRect(x,y,c))}
  private allowEdgeBack():boolean {
    if(this.menu)return false
    return this.host.canEdgeBack?this.host.canEdgeBack():(this.sceneCanGoBack&&!this.sceneBlocked)
  }

  frame(scene:Scene,previous?:Scene) {
    if(this.ui.source_offset()&&!scene.tree.some((p,i)=>p.axis===3&&previous?.tree[i]?.axis===3&&
      previous.tree[i].type===p.type&&previous.tree[i].sheet===p.sheet))this.ui.source_reset()
    this.sceneCanGoBack=!!scene.canGoBack
    this.sceneBlocked=!!scene.alert||scene.tree.some(p=>(p.sheet||0)>0)
    if(previous&&previous.tree.length===scene.tree.length&&previous.menu?.length===scene.menu?.length&&!!previous.alert===!!scene.alert&&
       ((this.edgeBackActive&&scene.canGoBack===previous.canGoBack)||this.ui.retain_contact(!!this.menu,scene.canGoBack===previous.canGoBack))&&
       JSON.stringify([scene.tree,scene.menu,scene.alert])===JSON.stringify([previous.tree,previous.menu,previous.alert]))return
    const anchor=this.anchor
    this.cancel();this.refreshing=false;this.beginPaint()
    const items=scene.menu?.filter(n=>!n.hidden).flatMap(n=>n.kind==='picker'?[n,...(n.children||[]).filter(c=>!c.hidden)]:[n])
    if(items?.length)this.menu={items,anchor,worker:true,scroll:0,limit:0}
  }
  cancel(){
    clearTimeout(this.timer);this.ui.cancel_finger();this.tracker.reset()
    this.pressed=this.menu=this.anchor=undefined
    this.edgeArmed=this.edgeBackActive=false;this.edgeBackProgress=0
    this.sheetAdjustable=this.sheetExpanded=false
  }
  dismiss() {
    const route=this.ui.dismiss_contact(!!this.menu,this.menu?.worker)
    if(!route)return false
    this.cancel();if(route===2)this.host.back();this.host.repaint()
    return true
  }
  wheel(dy:number,dx=0,x?:number,y?:number) {
    if(this.menu){this.menu.scroll=points(this.ui.wheel(fixed(this.menu.scroll),fixed(dy),fixed(this.menu.limit)));this.host.repaint()}
    else if(x!==undefined&&y!==undefined&&(this.ui.accessory_wheel(x,y,fixed(dx),fixed(dy))||
      this.ui.source_wheel(x,y,fixed(dx),fixed(dy))||this.ui.editor_wheel(x,y,fixed(dy)))){
      this.host.onTouchDown?.();this.cancel();this.host.repaint()
    }
    else{this.host.onTouchDown?.();this.cancel();this.host.pan(this.host.scroll()+dy)}
  }
  private down(start:Point) {
    clearTimeout(this.timer)
    this.host.onTouchDown?.()
    this.tracker.reset();this.tracker.add(start.x,start.y)
    this.touchStartX=start.x;this.touchStartY=start.y
    this.edgeBackActive=false;this.edgeBackProgress=0
    this.edgeStartX=start.x;this.edgeStartY=start.y
    const ui=this.ui,hit=this.hit(start),row=hit&&this.rows.get(hit),x=fixed(start.x),y=fixed(start.y),id=ui.swipe_id()
    this.edgeArmed=start.x<=EDGE_BACK_WIDTH&&this.allowEdgeBack()&&!ui.over_accessory(x,y)
    this.sheetAdjustable=row?.kind==='grabber'&&row?.style==='adjustable'&&!!this.host.resizeSheet
    this.sheetExpanded=!!row?.selected
    let over=false
    if(id)for(const [r,node] of this.rows)if(node.action===id){over=ui.over_reveal(x,y,fixed(r.x),fixed(r.y),fixed(r.width),fixed(r.height));break}
    const items=row?.menu?.filter(n=>!n.hidden)
    const press=ui.touch_start(x,y,fixed(this.menu?.scroll??this.host.scroll()),fixed(hit?.width||0),row?.action||0,
      !!this.menu,row?.kind||'',row?.style||'',!!this.host.resizeSheet,!!row?.selected,over,!!items?.length,
      !!hit||!!(this.menu?.bounds&&this.inRect(x,y,this.menu.bounds)))
    if(!press){this.edgeArmed=false;this.dismiss();return}
    for(const leading of [true,false]){
      const visible=(leading?row?.leading:row?.trailing)?.filter(n=>!n.hidden),first=visible?.[0]
      ui.row_actions(leading,visible?.length||0,leading?row?.leadingFullSwipe:row?.trailingFullSwipe,first?.action||0,first?.disabled)
    }
    this.pressed=press===3?undefined:hit
    if(press===2&&items&&hit)this.timer=window.setTimeout(()=>{
      if(ui.hold()){this.edgeArmed=false;this.menu={items,anchor:hit,worker:false,scroll:0,limit:0};this.pressed=undefined;this.host.repaint()}
    },ui.hold_delay())
    this.host.repaint()
  }
  touch:Touch=(action,p)=>{
    if(action==='down')return this.down(p)
    const ui=this.ui,up=action==='up',x=fixed(p.x),y=fixed(p.y)
    this.tracker.add(p.x,p.y)
    if(this.edgeBackActive) {
      const width=Math.max(1,this.host.viewportWidth?.()??390)
      this.edgeBackProgress=Math.max(0,Math.min(1,(p.x-this.edgeStartX)/width))
      if(up) {
        const {vx}=this.tracker.velocity()
        const progress=this.edgeBackProgress
        const commit=progress>EDGE_BACK_COMMIT_PROGRESS||vx>EDGE_BACK_COMMIT_VELOCITY
        this.edgeBackActive=false;this.edgeArmed=false;this.edgeBackProgress=0
        if(this.host.onEdgeBackEnd)this.host.onEdgeBackEnd(commit,progress,vx)
        else if(commit)this.host.back()
      }
      this.host.repaint()
      return
    }
    if(this.edgeArmed) {
      const dx=p.x-this.edgeStartX,dy=p.y-this.edgeStartY
      if(up) {
        this.edgeArmed=false
      } else if(dx>8&&dx>Math.abs(dy)*1.2) {
        this.edgeArmed=false;this.edgeBackActive=true
        clearTimeout(this.timer);this.pressed=undefined;ui.cancel_finger()
        this.host.onEdgeBackStart?.()
        const width=Math.max(1,this.host.viewportWidth?.()??390)
        this.edgeBackProgress=Math.max(0,Math.min(1,dx/width))
        this.host.repaint()
        return
      } else if(Math.abs(dy)>9||dx<-6) {
        this.edgeArmed=false
      }
    }
    const event=ui.touch_move(x,y,up,fixed(this.menu?.limit||0))
    if(!event)return
    if(ui.dragged()){clearTimeout(this.timer);this.pressed=event===3&&this.menu?.bounds?this.hit(p):undefined}
    if(event===4&&this.menu)this.menu.scroll=points(ui.scroll_target())
    else if(event===6)this.host.activate(ui.swipe_action())
    else if((event===13||event===14)&&up){
      const {vx,vy}=this.tracker.velocity()
      this.host.onPanEnd?.(event===13?-vx:-vy,true)
    }
    else if(event===7||event===8){
      this.host.pan(points(ui.scroll_target()),{bounce:true})
      if(event===8)this.host.refresh(ui.refresh_id())
      else if(up)this.host.onPanEnd?.(-this.tracker.velocity().vy)
    }
    else if(event>=9&&event<=12){
      if(up){
        const offset=this.sheetOffset
        const {vx,vy}=this.tracker.velocity()
        const dx=p.x-this.touchStartX,dy=p.y-this.touchStartY
        const vertical=Math.abs(dy)>Math.abs(dx)||(Math.abs(vy)>420&&Math.abs(vy)>Math.abs(vx))
        const sheetAction:SheetReleaseAction=vertical?resolveSheetDetent(offset,vy,this.sheetAdjustable,this.sheetExpanded):'snap'
        if(sheetAction==='expand')this.host.resizeSheet?.(true)
        else if(sheetAction==='collapse')this.host.resizeSheet?.(false)
        else if(sheetAction==='dismiss')this.host.back()
        this.host.onSheetRelease?.(sheetAction,offset,vy)
      }
    }
    if(up){
      const chosen=this.pressed
      clearTimeout(this.timer);this.pressed=undefined
      if(ui.finish_contact(!!(chosen&&this.inRect(x,y,chosen)),!!this.menu?.limit)&&chosen){
        this.cancel();this.anchor={x:chosen.x,y:chosen.y,width:chosen.width,height:chosen.height}
        this.tapPoint=p
        try{chosen.perform()}finally{this.tapPoint=undefined}
      }
    }
    this.host.repaint()
  }
}
