import type {Paint} from './paint'
import type {Attachment,Element,TextRun} from './ios-scene'
import {canvas,drawing,oilCall,oilPin} from './ios-draw'
import {fixed,points} from './ios-oil'

export type Span={text:string,font:string,color?:string,code?:boolean,strike?:boolean,attachment?:Attachment}
type Paragraph={width:number,height:number,spans:Span[],geometry:BigUint64Array,last:number,leading:number}
export let textRevision=1
let cache=new WeakMap<object,Map<string,Paragraph>>()
let byText=new WeakMap<object,Map<string,Paragraph>>()
if(typeof document!=='undefined')document.fonts?.addEventListener?.('loadingdone',()=>{cache=new WeakMap();byText=new WeakMap();textRevision++})
export const monospace=(item:Element|TextRun):boolean=>oilCall(canvas.is_monospace,item)

// Oil selects line breaks, combines runs and emits a reusable span geometry buffer.
export function measureText(p:Paint,node:Element,width:number,base=15):Paragraph {
  // Two notes with identical replacement characters may have different
  // attachments. Scope those layouts to this immutable worker snapshot.
  const photos=node.attachments,identity=photos||node
  const key=width.toFixed(1)+'/'+base+(photos?'|'+node.text:''),found=cache.get(identity)
  if(found?.has(key))return found.get(key)!
  const owner=p.ctx.canvas
  const simple=!photos&&!node.runs&&typeof node.text==='string'&&typeof owner==='object'&&owner!==null
  let contentKey='',textMap:Map<string,Paragraph>|undefined
  if(simple) {
    textMap=byText.get(owner)
    if(!textMap)byText.set(owner,textMap=new Map())
    contentKey=key+'|'+(node.font?.family||'')+'|'+(node.font?.size||0)+'|'+node.text
    const hit=textMap.get(contentKey)
    if(hit) {
      const data=found||new Map<string,Paragraph>()
      if(data.size>=4)data.clear()
      data.set(key,hit)
      if(!found)cache.set(identity,data)
      return hit
    }
  }
  const data=found||new Map<string,Paragraph>(),spans:Span[]=[]
  const layout=drawing(p,a=>{
    a.measure_runs(oilPin(node),fixed(width),fixed(base),oilPin(spans))
    const start=a.text_start()
    return {width:points(a.text_width()),height:points(a.text_height()),last:points(a.text_last()),
      leading:points(a.text_leading()),geometry:a.cells.slice(start,start+a.text_size()),spans}
  })
  if(data.size>=4)data.clear()
  data.set(key,layout)
  if(!found)cache.set(identity,data)
  if(textMap) {
    if(textMap.size>=512)textMap.clear()
    textMap.set(contentKey,layout)
  }
  return layout
}

export function drawText(p:Paint,node:Element,layout:Paragraph,x:number,y:number,ink:string,dark:boolean,repaint?:()=>void,align=0) {
  if (p.setTextAlign) p.setTextAlign('left'); else p.ctx.textAlign = 'left'
  if(node.text)p.text.push(node.text)
  drawing(p,a=>{
    a.cells.set(layout.geometry,a.text_start())
    if(align)a.text_align(layout.spans.length,fixed(layout.width),align)
    a.text_draw(layout.spans.length,fixed(x),fixed(y),fixed(layout.leading),fixed(p.m.height),ink,dark,!!node.strikethrough)
  },{spans:layout.spans,repaint})
}
