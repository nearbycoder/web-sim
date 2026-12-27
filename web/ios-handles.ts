import {canvas,drawing,oilCall,oilValue,type Drawing} from './ios-draw'
import {preview} from './ios-content'
import {fixed,points} from './ios-oil'
import type {measureText} from './ios-text'
import {title,type SceneArgs,type Element,type Scene} from './ios-scene'
import makeHandlesCore from '../runtime/wasm/web-ios-handles-core.mjs'

const handlesCore=makeHandlesCore({})

// Pure selection-handle and loupe hit-testing/clamping runs in Blood Wasm.
export const pointDistance=(dx:number,dy:number):number=>handlesCore.point_distance(dx,dy)
export const clampValue=(value:number,low:number,high:number):number=>handlesCore.clamp_f64(value,low,high)
export const clampUnit=(value:number):number=>handlesCore.clamp_unit(value)

export const selectionHandleHit=(px:number,py:number,startX:number,startY:number,endX:number,endY:number,radius=22):number=>
  handlesCore.selection_handle_hit(px,py,startX,startY,endX,endY,radius)
export const selectionHandleHitPoint=selectionHandleHit
export const selectionHandleHitRect=(px:number,py:number,startX:number,startY:number,endX:number,endY:number,width:number,height:number):number=>
  handlesCore.selection_handle_hit_rect(px,py,startX,startY,endX,endY,width,height)
export const selectionHandleHitBox=selectionHandleHitRect
export const selectionHandleNear=(px:number,py:number,handleX:number,handleY:number,radius:number):boolean=>
  handlesCore.selection_handle_near(px,py,handleX,handleY,radius)
export const selectionHandleDistance=(px:number,py:number,handleX:number,handleY:number):number=>
  handlesCore.selection_handle_distance(px,py,handleX,handleY)
export const clampSelectionHandleX=(x:number,minX:number,maxX:number):number=>
  handlesCore.clamp_selection_handle_x(x,minX,maxX)
export const clampSelectionHandleY=(y:number,minY:number,maxY:number):number=>
  handlesCore.clamp_selection_handle_y(y,minY,maxY)
export const clampHandleXToWidth=(x:number,left:number,width:number):number=>
  handlesCore.clamp_handle_x_to_width(x,left,width)
export const clampHandleYToHeight=(y:number,top:number,height:number):number=>
  handlesCore.clamp_handle_y_to_height(y,top,height)
export function clampSelectionHandle(x:number,y:number,minX:number,minY:number,maxX:number,maxY:number) {
  handlesCore.clamp_handle_position(x,y,minX,minY,maxX,maxY)
  return {x:handlesCore.result_f64(0),y:handlesCore.result_f64(1)}
}

export const loupeHitTest=(px:number,py:number,x:number,y:number,width:number,height:number):boolean=>
  handlesCore.loupe_hit_test(px,py,x,y,width,height)
export const loupeContains=loupeHitTest
export const clampLoupeX=(x:number,viewWidth:number,loupeWidth:number):number=>
  handlesCore.clamp_loupe_x(x,viewWidth,loupeWidth)
export const clampLoupeY=(y:number,viewHeight:number,loupeHeight:number):number=>
  handlesCore.clamp_loupe_y(y,viewHeight,loupeHeight)
export const loupeRectX=(centerX:number,loupeWidth:number):number=>
  handlesCore.loupe_rect_x(centerX,loupeWidth)
export const loupeRectY=(centerY:number,loupeHeight:number):number=>
  handlesCore.loupe_rect_y(centerY,loupeHeight)
export function clampLoupe(x:number,y:number,viewWidth:number,viewHeight:number,loupeWidth:number,loupeHeight:number) {
  handlesCore.clamp_loupe_position(x,y,viewWidth,viewHeight,loupeWidth,loupeHeight)
  return {x:handlesCore.result_f64(0),y:handlesCore.result_f64(1)}
}

type Item={
  id?:number,node?:Element,text?:string,label?:string,icon?:string,flags?:number,color?:string,
  image?:CanvasImageSource,action?:number|(()=>void),row?:Element,words?:string[],separator?:string,hints?:string[],
  layout?:ReturnType<typeof measureText>
}

export const fieldText=(node:Element,value?:string):string=>oilValue(canvas.field_text,node,value)
export const viewKind=(node:Element):number=>oilCall(canvas.view_kind,node)
export const columnId=(page:Scene['tree'][number]):number=>oilCall(canvas.column_id,page)

// Reuse only structural decisions across immutable worker frames.
export function prepared<T>({layout}:SceneArgs,key:object|number,read:()=>T):T {
  if(!layout)return read()
  if(layout.has(key))return layout.get(key) as T
  const result=read()
  layout.set(key,result)
  return result
}

// Keep guest strings weakly referenced by node for stable Wasm cache IDs.
let seq=0
const tokens=new WeakMap<Element,{id:number,text:string,words:string[]}>()
export function titleWords(n:Element) {
  const text=title(n),current=tokens.get(n)
  if(current?.text===text)return current
  const result={id:++seq,text,words:text.split(' ')}
  tokens.set(n,result)
  return result
}

class Plan {
  refs:Element[]=[{kind:''}]
  items:Item[]=[{}]
  sections:number[][]=[]
  batches:BigUint64Array[]=[]
  staticCount=0
  underlay?:Scene
  cached:Item[]=[]
  captions:Item[]=[]
  append(nodes?:Element[]):number {return oilCall(canvas.append_views,this.refs,nodes)}
}

// Only the immutable prefix belongs to a scene. Live fields and transient
// hits are rebound on every paint, including after nested draw calls.
export function project(args:SceneArgs,key:object|number,prepare:(a:Drawing,f:Frame)=>void,paint:(a:Drawing)=>number) {
  const plan=prepared(args,key,()=>{
    const f=new Frame(args)
    f.run(a=>prepare(a,f))
    f.plan.staticCount=f.plan.refs.length
    return f.plan
  })
  const refs=plan.refs.length,items=plan.items.length,{m}=args.paint
  try{return points(new Frame(args,plan).run(a=>{
    a.viewport(fixed(m.width),fixed(m.height),fixed(args.left??m.left),fixed(m.right),fixed(m.top),fixed(m.bottom),
      fixed(args.scroll),fixed(args.panelWidth||0),args.dark)
    return paint(a)
  }))}
  finally{plan.refs.length=refs;plan.items.length=items}
}

export class Frame {
  constructor(public args:SceneArgs,readonly plan=new Plan()) {}
  readonly rows:{parts:Element[],traits:number}[]=[]
  preview(id:number) {
    const entry=this.plan.items[id]
    return !!(entry.image=preview(entry.node!,this.args.repaint))
  }
  run<T>(run:(api:Drawing)=>T) {return drawing(this.args.paint,run,{frame:this})}
}
