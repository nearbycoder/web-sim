import makeUI from '../runtime/wasm/iosui.mjs'
import {fixed,points} from './ios-oil'
import type {Hit,Rect} from './paint'
import type {Element,Scene} from './ios-scene'
import type {Point,Touch} from './types'

export type Menu={items:Element[],anchor?:Rect,bounds?:Rect,worker:boolean,scroll:number,limit:number}
type Host={
  controls:()=>Hit[],scroll:()=>number,pan:(offset:number)=>void,repaint:()=>void,
  activate:(id:number)=>void,refresh:(id:number)=>void,back:()=>void,resizeSheet?:(expanded:boolean)=>void
}

// The device recognizer owns system edges. Oil recognizes application
// gestures and returns the operations to perform on the current scene.
export class IOSGestures {
  readonly rows=new Map<Hit,Element>()
  menu?:Menu; pressed?:Hit; private timer?:number; private anchor?:Rect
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
  refreshArea=(id:number,x:number,y:number,w:number,bottom:number)=>this.ui.list_region(id,x,y,w,bottom)
  private inRect(x:number,y:number,r:Rect){return this.ui.in_rect(x,y,fixed(r.x),fixed(r.y),fixed(r.width),fixed(r.height))}
  private hit(p:Point){const x=fixed(p.x),y=fixed(p.y);return this.host.controls().find(c=>!c.disabled&&this.inRect(x,y,c))}

  frame(scene:Scene,previous?:Scene) {
    if(previous&&previous.tree.length===scene.tree.length&&previous.menu?.length===scene.menu?.length&&!!previous.alert===!!scene.alert&&
       this.ui.retain_contact(!!this.menu,scene.canGoBack===previous.canGoBack)&&
       JSON.stringify([scene.tree,scene.menu,scene.alert])===JSON.stringify([previous.tree,previous.menu,previous.alert]))return
    const anchor=this.anchor
    this.cancel();this.refreshing=false;this.beginPaint()
    const items=scene.menu?.filter(n=>!n.hidden).flatMap(n=>n.kind==='picker'?[n,...(n.children||[]).filter(c=>!c.hidden)]:[n])
    if(items?.length)this.menu={items,anchor,worker:true,scroll:0,limit:0}
  }
  cancel(){clearTimeout(this.timer);this.ui.cancel_finger();this.pressed=this.menu=this.anchor=undefined}
  dismiss() {
    const route=this.ui.dismiss_contact(!!this.menu,this.menu?.worker)
    if(!route)return false
    this.cancel();if(route===2)this.host.back();this.host.repaint()
    return true
  }
  wheel(dy:number) {
    if(this.menu){this.menu.scroll=points(this.ui.wheel(fixed(this.menu.scroll),fixed(dy),fixed(this.menu.limit)));this.host.repaint()}
    else{this.cancel();this.host.pan(this.host.scroll()+dy)}
  }
  private down(start:Point) {
    clearTimeout(this.timer)
    const ui=this.ui,hit=this.hit(start),row=hit&&this.rows.get(hit),x=fixed(start.x),y=fixed(start.y),id=ui.swipe_id()
    let over=false
    if(id)for(const [r,node] of this.rows)if(node.action===id){over=ui.over_reveal(x,y,fixed(r.x),fixed(r.y),fixed(r.width),fixed(r.height));break}
    const items=row?.menu?.filter(n=>!n.hidden)
    const press=ui.touch_start(x,y,fixed(this.menu?.scroll??this.host.scroll()),fixed(hit?.width||0),row?.action||0,
      !!this.menu,row?.kind||'',row?.style||'',!!this.host.resizeSheet,!!row?.selected,over,!!items?.length,
      !!hit||!!(this.menu?.bounds&&this.inRect(x,y,this.menu.bounds)))
    if(!press){this.dismiss();return}
    for(const leading of [true,false]){
      const visible=(leading?row?.leading:row?.trailing)?.filter(n=>!n.hidden),first=visible?.[0]
      ui.row_actions(leading,visible?.length||0,leading?row?.leadingFullSwipe:row?.trailingFullSwipe,first?.action||0,first?.disabled)
    }
    this.pressed=press===3?undefined:hit
    if(press===2&&items&&hit)this.timer=window.setTimeout(()=>{
      if(ui.hold()){this.menu={items,anchor:hit,worker:false,scroll:0,limit:0};this.pressed=undefined;this.host.repaint()}
    },ui.hold_delay())
    this.host.repaint()
  }
  touch:Touch=(action,p)=>{
    if(action==='down')return this.down(p)
    const ui=this.ui,up=action==='up',x=fixed(p.x),y=fixed(p.y)
    const event=ui.touch_move(x,y,up,fixed(this.menu?.limit||0))
    if(!event)return
    if(ui.dragged()){clearTimeout(this.timer);this.pressed=event===3&&this.menu?.bounds?this.hit(p):undefined}
    if(event===4&&this.menu)this.menu.scroll=points(ui.scroll_target())
    else if(event===6)this.host.activate(ui.swipe_action())
    else if(event===7||event===8){this.host.pan(points(ui.scroll_target()));if(event===8)this.host.refresh(ui.refresh_id())}
    else if(event===10||event===11)this.host.resizeSheet?.(event===10)
    else if(event===12)this.host.back()
    if(up){
      const chosen=this.pressed
      clearTimeout(this.timer);this.pressed=undefined
      if(ui.finish_contact(!!(chosen&&this.inRect(x,y,chosen)),!!this.menu?.limit)&&chosen){
        this.cancel();this.anchor={x:chosen.x,y:chosen.y,width:chosen.width,height:chosen.height};chosen.perform()
      }
    }
    this.host.repaint()
  }
}
