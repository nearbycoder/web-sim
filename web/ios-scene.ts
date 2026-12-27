import type {IOSScroll,Area} from './ios-scroll'
import {iosActionRail,iosContentBar,panelRail} from './ios-content'
import {iosDetail,iosList} from './ios-list'
import {iosAlert,iosSheet} from './ios-modal'
import {iosUIKit} from './ios-uikit'
import type {Paint} from './paint'
import type {AsyncPicture} from './ios-async-image'
import {fixed,points} from './ios-oil'
import {canvas,oilValue} from './ios-draw'
import {type Frame,project} from './ios-handles'
import makeSceneCore from '../runtime/wasm/web-ios-scene-core.mjs'

const sceneCore=makeSceneCore({})
const sceneCells=new Float64Array(sceneCore.cells.buffer,sceneCore.cells.byteOffset,sceneCore.cells.length)
export type SceneRect={x:number,y:number,width:number,height:number}
const sceneRect=(x:number,y:number,width:number,height:number):SceneRect=>({x,y,width,height})
export function sceneRectVisible(rect:SceneRect,viewport:SceneRect):boolean {
  return sceneCore.cull_rect(rect.x,rect.y,rect.width,rect.height,viewport.x,viewport.y,viewport.width,viewport.height)
}
export function sceneCullMargin(rect:SceneRect,viewport:SceneRect,margin:number):boolean {
  return sceneCore.cull_rect_margin(rect.x,rect.y,rect.width,rect.height,viewport.x,viewport.y,viewport.width,viewport.height,margin)
}
export function sceneClipRect(rect:SceneRect,clip:SceneRect):SceneRect|null {
  return sceneCore.clip_rect(rect.x,rect.y,rect.width,rect.height,clip.x,clip.y,clip.width,clip.height)
    ?sceneRect(sceneCells[0],sceneCells[1],sceneCells[2],sceneCells[3]):null
}
export function sceneDirtyUnion(a:SceneRect,b:SceneRect):SceneRect|null {
  return sceneCore.dirty_union(a.x,a.y,a.width,a.height,b.x,b.y,b.width,b.height)
    ?sceneRect(sceneCells[0],sceneCells[1],sceneCells[2],sceneCells[3]):null
}
export function sceneDirtyIntersect(a:SceneRect,b:SceneRect):SceneRect|null {
  return sceneCore.dirty_intersect(a.x,a.y,a.width,a.height,b.x,b.y,b.width,b.height)
    ?sceneRect(sceneCells[0],sceneCells[1],sceneCells[2],sceneCells[3]):null
}

export class Spring {
  value:number
  target:number
  velocity=0
  active=false
  constructor(initial=1,public stiffness=420,public damping=34,public precision=0.001) {
    this.value=this.target=initial
  }
  snap(v:number) { this.value=this.target=v; this.velocity=0; this.active=false }
  to(target:number,instant=false,from?:number,stiffness?:number,damping?:number) {
    if(stiffness!==undefined)this.stiffness=stiffness
    if(damping!==undefined)this.damping=damping
    if(instant){this.snap(target);return}
    if(from!==undefined){this.value=from;this.velocity=0}
    this.target=target
    this.active=Math.abs(this.value-target)>=this.precision||Math.abs(this.velocity)>=this.precision*10
    if(!this.active){this.value=target;this.velocity=0}
  }
  step(dtSeconds:number):number {
    if(!this.active)return this.value
    let rem=Math.min(Math.max(dtSeconds,0),0.05)
    while(rem>0){
      const h=rem>0.004?0.004:rem
      const force=-this.stiffness*(this.value-this.target)-this.damping*this.velocity
      this.velocity+=force*h
      this.value+=this.velocity*h
      rem-=h
    }
    if(Math.abs(this.value-this.target)<this.precision&&Math.abs(this.velocity)<this.precision*10){
      this.value=this.target;this.velocity=0;this.active=false
    }
    return this.value
  }
}

export type TextRun={text:string,strong?:boolean,emphasis?:boolean,code?:boolean,link?:string,strike?:boolean,font?:{family:string,size:number},color?:string}
export type Attachment={location:number,length:1,width:number,height:number,thumbnail:string}
type ScrollTarget={sequence:number,anchorX?:number,anchorY?:number}
export type Element={
  kind:string,glass?:boolean,text?:string,thumbnail?:string,strikethrough?:boolean,attributed?:boolean,runs?:TextRun[],system?:string,name?:string,accessibility?:string,identifier?:string,
  children?:Element[],menu?:Element[],leading?:Element[],trailing?:Element[],leadingFullSwipe?:boolean,trailingFullSwipe?:boolean,color?:string,width?:number,height?:number,font?:{family:string,size:number},
  multiline?:boolean,role?:string,style?:string,action?:number,selected?:boolean,disabled?:boolean,hidden?:boolean,value?:string,placement?:string,
  wallValue?:string,minWall?:string,maxWall?:string,components?:1|2|3,
  inputAccessoryView?:Element[],selectedRange?:{location:number,length:number},resignedFirstResponder?:boolean,
  attachments?:Attachment[],
  scrollTarget?:ScrollTarget,
  strokes?:import('./ios-pencil').InkStroke[],lineWidth?:number,
  bounds?:{x:number,y:number,width:number,height:number,reversed?:boolean},align?:'left'|'center'|'right',background?:string,radius?:number
}
export type Scene={canGoBack?:boolean,menu?:Element[],alert?:{kind:string,title:string,message?:string,elements:Element[]},tree:{type:string,direct?:boolean,parent?:number,axis?:number,sheet?:number,detents?:string[],dismissDisabled?:boolean,column?:string,columnWidth?:number,refreshable?:boolean,refreshID?:number,owner?:number,framework?:string,leading?:string,background?:string,collection?:string,stackPair?:1|2|3,scrollTarget?:ScrollTarget,scrollChild?:number,elements:Element[]}[],colors:string[]}
export type SceneArgs={paint:Paint,scene:Scene,layout?:Map<object|number,unknown>,images:Record<string,string>,asyncImage?:(url:string)=>AsyncPicture,scroll:number,scrolls?:IOSScroll,left?:number,panelWidth?:number,sheetOffset?:number,sheetProgress?:number,alertProgress?:number,dark:boolean,pressed?:string,
  bundleImage?:(key:string)=>HTMLImageElement|undefined,
  pencil?:import('./ios-pencil').PencilInput,keyboardHeight?:number,revealFocus?:(offset:number)=>void,
  selectionStart?:number|null,selectionEnd?:number|null,
  repaint:()=>void,animate?:()=>void,activate:(id:number)=>void,focus?:(field:Element)=>void,focused?:number,query?:string,
  refreshArea?:(id:number,left:number,top:number,width:number,bottom:number)=>void,
  accessory?:Pick<import('./ios-gestures').IOSGestures,'accessoryRegion'|'editorRegion'|'sourceOffset'|'sourceRegion'>,
  row?:(node:Element)=>void,direction?:(rtl:boolean)=>void,swipe?:{id:number,offset:number},tableRow?:{id:number,offset:number},back?:()=>void}
export const iconFor=(n:Element):string|undefined=>oilValue(canvas.icon_for,n)
export function title(node:Element):string {return oilValue(canvas.view_title,node)}

const areas:Area[]=['sidebar','content','supplementary','sheet']

export function iosScene(args:SceneArgs) {
  const {scene,scrolls}=args
  return project(args,scene,a=>a.prepare_scene(scene.tree.length),
    a=>a.paint_scene(!!scene.alert,scrolls?areas.indexOf(scrolls.active):4))
}

export function paintSurface(frame:Frame,kind:number,pane:SceneArgs,selector:number,x:number,panelWidth:number):number {
  if((kind===5||kind===6)&&panelWidth>0){
    const m=pane.paint.m,viewport={x:0,y:0,width:m.width,height:m.height}
    if(!sceneRectVisible({x,y:0,width:panelWidth,height:m.height},viewport))return 0
  }
  switch(kind) {
    case 1:return iosList(pane,frame.args.scene.tree[selector-1])
    case 2:return iosContentBar(pane)
    case 4:return iosContent(pane)
    case 5:{
      const actions=panelRail(pane)
      if(!selector&&actions.length)iosActionRail(pane,actions)
      return iosSheet(pane,0,{x,width:panelWidth,rail:!!actions.length})
    }
    case 6:return iosSheet(pane,selector)
    case 7:iosAlert(pane);return 0
    case 8:return iosUIKit(pane)
    case 9:return iosDetail(pane)
    default:return 0
  }
}

export function scenePart(frame:Frame,kind:number,index:number,x:number,panelWidth:number,selector:number,mode:number,policy:number) {
  return points(frame.run(a=>a.scene_pane(kind,index,fixed(x),fixed(panelWidth),selector,mode,policy)))
}

function iosContent(args:SceneArgs) {
  const {width,left,right}=args.paint.m
  return project(args,args.scene.tree,a=>a.prepare_landing(args.scene.tree.length,fixed(width-left-right)),
    a=>a.paint_landing())
}
