import {canvas,drawing,oilCall,oilValue,type Drawing} from './ios-draw'
import {preview} from './ios-content'
import {fixed,points} from './ios-oil'
import type {measureText} from './ios-text'
import {title,type SceneArgs,type Element,type Scene} from './ios-scene'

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
