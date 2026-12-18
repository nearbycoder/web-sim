import {inside,type Hit,type Rect} from './paint'
import type {Element,Scene} from './ios-scene'
import type {Point,Touch} from './types'

export type Menu={items:Element[],anchor?:Rect,bounds?:Rect,worker:boolean,scroll:number,limit:number}
type Host={
  controls:()=>Hit[],scroll:()=>number,pan:(offset:number)=>void,repaint:()=>void,
  activate:(id:number)=>void,refresh:()=>void,back:()=>void,resizeSheet?:(expanded:boolean)=>void
}
type Finger={
  start:Point,hit?:Hit,row?:Element,scroll:number,offset:number,width:number,
  mode:'tap'|'slide'|'pan'|'sheet'|'held'|'menu',moved?:boolean,refreshable?:boolean
}
const clamp=(n:number,max:number)=>Math.min(max,Math.max(0,n))
const slop=9,refreshDistance=78

// The outer device recognizer already owns system edges. Work in logical
// points here, where a CLI hold and a pointer hold follow the same path.
export class IOSGestures {
  readonly rows=new Map<Hit,Element>()
  menu?:Menu
  swipe?:{id:number,offset:number}
  pressed?:Hit
  refreshing=false
  pull=0
  sheetOffset=0
  private finger?:Finger
  private timer?:number
  private anchor?:Rect
  private refreshable=false
  private host:Host
  constructor(host:Host) {this.host=host}
  get overscroll(){return this.refreshing?46:Math.min(66,this.pull*.6)}
  get progress(){return Math.min(1,this.pull/refreshDistance)}

  frame(scene:Scene,previous?:Scene) {
    // Keep a held finger and swiped row across equivalent background frames.
    // Compare only during an interaction. Actions belong to a specific tree.
    if(previous&&!this.refreshing&&(this.finger||this.menu||this.swipe)&&
       scene.canGoBack===previous.canGoBack&&
       JSON.stringify([scene.tree,scene.menu,scene.alert])===JSON.stringify([previous.tree,previous.menu,previous.alert]))return
    // Guest actions are numbered afresh when SwiftUI recomputes its body.
    this.cancel()
    this.refreshing=false
    const depth=scene.tree.reduce((level,p)=>Math.max(level,p.sheet||0),0)
    this.refreshable=!scene.alert&&!!scene.tree.findLast(p=>
      (p.sheet||0)===depth&&p.collection==='list'&&!p.owner)?.refreshable
    const items=scene.menu?.filter(n=>!n.hidden).flatMap(n=>n.kind==='picker'?[n,...(n.children||[]).filter(child=>!child.hidden)]:[n])
    if(items?.length)this.menu={items,anchor:this.anchor,worker:true,scroll:0,limit:0}
  }
  private hit(p:Point){return this.host.controls().find(c=>!c.disabled&&inside(p,c))}
  private clearFinger() {
    clearTimeout(this.timer)
    this.finger=this.pressed=undefined
    this.pull=0
    this.sheetOffset=0
  }
  cancel() {
    this.clearFinger()
    this.swipe=this.menu=undefined
  }
  dismiss() {
    if(!this.menu&&!this.swipe)return false
    const worker=this.menu?.worker
    this.cancel()
    if(worker)this.host.back()
    this.host.repaint()
    return true
  }
  wheel(dy:number) {
    if(this.menu){
      this.menu.scroll=clamp(this.menu.scroll+dy,this.menu.limit)
      this.host.repaint()
    }else{
      this.cancel()
      this.host.pan(this.host.scroll()+dy)
    }
  }
  private onAction(p:Point) {
    if(!this.swipe)return false
    const {id,offset}=this.swipe
    for(const [hit,row] of this.rows)if(row.action===id) {
      return inside(p,{...hit,x:offset<0?hit.x+hit.width:hit.x-offset,width:Math.abs(offset)})
    }
    return false
  }
  private down(start:Point) {
    this.clearFinger()
    const hit=this.hit(start),row=hit&&this.rows.get(hit)
    if(this.menu&&!hit&&(!this.menu.bounds||!inside(start,this.menu.bounds))){this.dismiss();return}
    const offset=row&&row.action===this.swipe?.id?this.swipe?.offset||0:0
    const outside=this.swipe&&!this.onAction(start)
    if(outside)this.swipe=undefined
    const first=this.rows.keys().next().value
    const refreshable=this.refreshable&&!this.refreshing&&(!first ||
      (start.x>=first.x&&start.x<first.x+first.width&&start.y>=first.y))
    const finger:Finger=this.finger={start,hit,row,width:(hit?.width||0)+Math.abs(offset),offset,
      scroll:this.menu?.scroll??this.host.scroll(),mode:this.menu?'menu':'tap',refreshable}
    this.pressed=outside?undefined:hit
    if(!outside&&hit&&row?.menu?.some(n=>!n.hidden)) {
      this.timer=window.setTimeout(()=>{
        if(this.finger!==finger||finger.mode!=='tap')return
        this.menu={items:row.menu!.filter(n=>!n.hidden),anchor:hit,worker:false,scroll:0,limit:0}
        finger.mode='held'
        this.pressed=undefined
        this.host.repaint()
      },480)
    }
    this.host.repaint()
  }
  private slide(f:Finger,dx:number,up:boolean) {
    const row=f.row!,total=f.offset+dx
    const leading=total>0
    const options=(leading?row.leading:row.trailing)?.filter(n=>!n.hidden)
    const full=leading?row.leadingFullSwipe:row.trailingFullSwipe
    this.swipe=undefined
    if(!options?.length||!row.action)return
    const distance=Math.abs(total),direction=Math.sign(total)
    const rest=Math.min(f.width*.78,options.length*Math.min(88,Math.max(68,f.width*.22)))
    const first=options[0]
    if(full&&first.action&&!first.disabled&&distance>f.width*.75) {
      if(up){this.host.activate(first.action);return}
    }else if(up&&distance<Math.min(42,rest*.45))return
    const offset=up?rest:Math.min(f.width-1,distance<=rest||full?distance:rest+Math.sqrt(distance-rest)*2)
    this.swipe={id:row.action,offset:direction*offset}
  }
  touch:Touch=(action,p)=>{
    if(action==='down')return this.down(p)
    const f=this.finger
    if(!f)return
    const up=action==='up',dx=p.x-f.start.x,dy=p.y-f.start.y
    if(!f.moved&&Math.hypot(dx,dy)>slop) {
      f.moved=true
      clearTimeout(this.timer)
      this.pressed=undefined
      if(f.mode==='tap') {
        f.mode=f.row?.kind==='grabber'?'sheet':(f.row?.trailing?.length||f.row?.leading?.length)&&Math.abs(dx)>Math.abs(dy)*1.2?'slide':'pan'
        this.swipe=undefined
      }
    }
    if(f.mode==='slide')this.slide(f,dx,up)
    if(f.mode==='sheet'){
      const adjustable=f.row?.style==='adjustable'&&!!this.host.resizeSheet
      this.sheetOffset=adjustable?dy:Math.max(0,dy)
      if(up&&Math.abs(dy)>Math.abs(dx)) {
        if(adjustable&&dy<-45)this.host.resizeSheet?.(true)
        else if(adjustable&&f.row?.selected&&dy>=55)this.host.resizeSheet?.(false)
        else if(dy>=72)this.host.back()
      }
    }
    if(f.mode==='pan') {
      this.host.pan(f.scroll-dy)
      if(f.refreshable)this.pull=Math.max(0,dy-f.scroll)
      if(up&&this.progress===1){
        this.refreshing=true
        this.host.refresh()
      }
    }
    if(this.menu&&f.moved){
      if(f.mode==='menu'&&this.menu.limit>0) {
        this.menu.scroll=clamp(f.scroll-dy,this.menu.limit)
      }else if(this.menu.bounds)this.pressed=this.hit(p)
    }
    if(up) {
      const chosen=this.pressed
      this.clearFinger()
      if(chosen&&inside(p,chosen)) {
        this.anchor=chosen
        this.swipe=this.menu=undefined
        chosen.perform()
      }
    }
    this.host.repaint()
  }
}
