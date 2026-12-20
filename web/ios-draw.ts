import makeDraw from '../runtime/wasm/iosdraw.mjs'
import {oilRefs} from '../runtime/oil-refs.mjs'
import {fixed,points} from './ios-oil'
import type {GlassOptions,Paint,Rect} from './paint'
import {titleWords,type Frame} from './ios-handles'
import {loadPicture} from './launcher'
import {drawText,measureText,textRevision,type Span} from './ios-text'
import {preview} from './ios-content'
import {paintSurface} from './ios-scene'
import {iosSymbol} from './ios-symbols'
import {paintDrawing} from './ios-pencil'
import type {Menu} from './ios-gestures'

// Oil invokes only these synchronous Canvas and browser-cache operations.
// Save the active pen and oilRefs stack across nested drawing calls.
let pen:Paint
type Handles={
  frame?:Frame,texts?:string[],colors?:string[],icons?:string[],spans?:Span[],
  target?:(id:number,rect:Rect)=>void,menu?:Menu,animate?:()=>void,repaint?:()=>void
}
let handles:Handles
const {refs,pin,call,value,access,methods}=oilRefs()
const alignments:CanvasTextAlign[]=['left','center','right']
const rect=(x:number,y:number,w:number,h:number)=>({x:points(x),y:points(y),width:points(w),height:points(h)})
const paths=new Map<string,Path2D>()
let measureWidths=new WeakMap<object,Map<string,Map<string,number>>>()
let measureRev=0
function measureCached(ctx:CanvasRenderingContext2D,text:string):number {
  const owner=ctx.canvas
  if(typeof owner!=='object'||!owner)return fixed(ctx.measureText(text).width)
  if(measureRev!==textRevision){measureWidths=new WeakMap();measureRev=textRevision}
  let byFont=measureWidths.get(owner)
  if(!byFont)measureWidths.set(owner,byFont=new Map())
  const font=ctx.font||pen.currentFont||''
  let map=byFont.get(font)
  if(!map){if(byFont.size>=64)byFont.clear();byFont.set(font,map=new Map())}
  let w=map.get(text)
  if(w===undefined){if(map.size>=1024)map.clear();w=fixed(ctx.measureText(text).width);map.set(text,w)}
  return w
}
const item=(id:number)=>handles.frame!.plan.items[id]
const labelText=(id:number)=>handles.texts?handles.texts[id]:item(id).text||''
const isRedacted=(id:number):boolean=>{
  if(handles.texts||!handles.frame)return false
  const entry=handles.frame.plan.items[id] as {node?:{redacted?:boolean},redacted?:boolean}|undefined
  return !!(entry?.redacted||entry?.node?.redacted)
}
export const canvas=makeDraw({
  ...access,...methods,
  // Resolve through the current frame, including nested panes. Repeated
  // lookups avoid a chain of Wasm calls and temporary JS references.
  plan:()=>pin(handles.frame?.plan),
  frame_args:()=>pin(handles.frame?.args),
  ref_at:(id:number)=>pin(handles.frame!.plan.refs[id]),
  item_at:(id:number)=>pin(item(id)),
  put_item:(entry:number)=>handles.frame!.plan.items.push(refs[entry])-1,
  item_flags(id:number){
    const flags=item(id)?.flags
    return Number.isSafeInteger(flags)?flags:0
  },
  item_has_node:(id:number)=>!!item(id)?.node,
  item_label_matches_press:(id:number)=>(item(id)?.label??undefined)===(handles.frame!.args.pressed??undefined),
  ctx_frame:()=>pin(handles.frame),
  ctx_pen:()=>pin(pen),
  ctx_handles:()=>pin(handles),
  ref_mark:()=>refs.length,
  ref_free(mark:number){refs.length=mark},
  int_val:(i:number)=>Number.isSafeInteger(refs[i])?refs[i]:0,
  fixed_val:(i:number)=>fixed(refs[i]||0),
  has_number:(i:number)=>typeof refs[i]==='number'&&Number.isFinite(refs[i]),
  parse_fixed(i:number){
    const v=refs[i]
    if(typeof v==='number')return Number.isFinite(v)?fixed(v):0
    if(typeof v==='string'){const n=Number(v);return Number.isFinite(n)?fixed(n):0}
    return 0
  },
  points_ref:(v:number)=>pin(points(v)),
  put_points(i:number,k:string,v:number){refs[i][k]=points(v)},
  item_preview:(id:number)=>handles.frame!.preview(id),
  load_picture:(src:number)=>pin(loadPicture(refs[src],handles.frame!.args.repaint)),
  title_words:(node:number)=>pin(titleWords(refs[node])),
  focus_action:(node:number)=>{const n=refs[node],a=handles.frame!.args;return pin(()=>a.focus?.(n))},
  split_space:(s:number)=>pin((refs[s]||'').split(/\s+/)),
  tokenize_run:(s:number)=>pin((refs[s]||'').replaceAll('\t','    ').match(/\n|[^\S\n]+|[^\s]+/gu)||[]),
  split_token:(s:number,chars:boolean)=>pin(chars?Array.from(refs[s]):refs[s].split(/(?<=[/‐-])/u)),
  range_error(){throw new RangeError('iOS view range is too large')},
  batch_save:(at:number,n:number)=>handles.frame!.plan.batches.push(canvas.cells.slice(at,at+n)),
  batch_load(i:number,at:number){
    const batch=handles.frame!.plan.batches[i]
    if(batch)canvas.cells.set(batch,at)
    return batch?.length??0
  },
  batch_update(index:number,at:number){
    const batch=handles.frame!.plan.batches[index]
    batch.set(canvas.cells.subarray(at,at+batch.length))
  },
  refresh_area:(id:number,x:number,y:number,w:number,bottom:number)=>handles.frame!.args.refreshArea?.(id,x,y,w,bottom),
  paint_surface:(kind:number,pane:number,selector:number,x:number,panel:number)=>
    fixed(paintSurface(handles.frame!,kind,refs[pane],selector,points(x),points(panel))),
  ctx_measure:(s:number)=>measureCached(pen.ctx,refs[s]||''),
  show_span(id:number,x:number,y:number,w:number,ink:string,custom:boolean,strike:boolean){
    const c=pen.ctx,span=handles.spans![id],color=custom&&span.color||ink
    if(pen.setFont){pen.setFont(span.font);pen.setFill(color)}else{c.font=span.font;c.fillStyle=color}
    c.fillText(span.text,points(x),points(y))
    if(strike)pen.line(points(x),points(y),points(x+w),points(y),color)
  },
  show_attachment(id:number,x:number,y:number,w:number,h:number){
    const image=preview(handles.spans![id].attachment!,handles.repaint||(()=>{}))
    if(image)pen.image(image,points(x),points(y),points(w),points(h))
  },
  measure(id:number,w:number,base:number) {
    const entry=item(id)
    entry.layout=measureText(pen,entry.node!,points(w),points(base))
    if(entry.node?.multiline)canvas.cells.set(entry.layout.geometry,canvas.text_start())
    return fixed(entry.layout.height)
  },
  paragraph(id:number,x:number,y:number,ink:string){
    const entry=item(id),layout=entry.layout!
    if(isRedacted(id)){
      const lx=points(x),ly=points(y),lineH=Math.max(12,layout.leading||18)
      const count=Math.max(1,Math.round(layout.height/lineH)),ph=Math.max(10,lineH*0.62),r=Math.min(6,ph/2)
      for(let k=0;k<count;k++){
        const pw=k===count-1&&count>1?Math.max(36,layout.width*0.65):Math.max(36,layout.width)
        pen.box(lx,ly+k*lineH+(lineH-ph)/2,pw,ph,r,'rgba(142,142,147,0.28)')
      }
      return
    }
    drawText(pen,entry.node!,layout,points(x),points(y),ink,handles.frame!.args.dark,handles.frame!.args.repaint)
  },
  bitmap:(id:number,x:number,y:number,w:number,h:number,r:number)=>pen.image(item(id).image!,points(x),points(y),points(w),points(h),points(r)),
  label(id:number,x:number,y:number,size:number,weight:number,color:string,align:number,max:number){
    const txt=labelText(id)
    if(isRedacted(id)){
      const lx=points(x),ly=points(y),ls=points(size),lm=points(max)
      const spec=weight+' '+ls+'px Inter, sans-serif'
      if(pen.setFont)pen.setFont(spec);else if(pen.ctx)pen.ctx.font=spec
      const measured=typeof pen.ctx?.measureText==='function'?points(measureCached(pen.ctx,txt)):txt.length*ls*0.54
      const pw=Math.max(0,Math.min(lm,Math.max(28,measured||64))),ph=Math.max(10,ls*0.82),r=Math.min(6,ph/2)
      const px=align===1?lx-pw/2:align===2?lx-pw:lx
      if(pw>0)pen.box(px,ly-ph/2,pw,ph,r,'rgba(142,142,147,0.28)')
      return
    }
    pen.label(txt,points(x),points(y),points(size),weight,
      handles.colors?.[id]||handles.frame?.plan.items[id].color||color,alignments[align],points(max))
  },
  icon(id:number,name:string,x:number,y:number,size:number,ink:string){
    if(typeof pen.ctx?.translate!=='function'||typeof pen.ctx?.scale!=='function')return
    const sym=name||(handles.icons?handles.icons[id]:item(id).icon!)
    if(!sym)return
    iosSymbol(pen,sym,points(x),points(y),points(size),ink)
    pen.invalidate?.()
  },
  drawing_surface(node:number,x:number,y:number,w:number,h:number,top:number,bottom:number,interactive:boolean){
    paintDrawing(pen,refs[node],rect(x,y,w,h),points(top),points(bottom),interactive,handles.frame?.args.pencil)
  },
  target(id:number,x:number,y:number,w:number,h:number){
    if(handles.target)return handles.target(id,rect(x,y,w,h))
    const {label,text,action,node,row}=item(id),{args}=handles.frame!
    const perform=typeof action==='function'?action:()=>{
      const code=action||(node?.kind!=='text'&&node?.action)
      if(code)args.activate(code)
    }
    pen.hit(label??text??'',points(x),points(y),points(w),points(h),perform)
    if(row)args.row?.(row)
  },
  push(){if(pen.save)pen.save();else pen.ctx.save()},
  pop(){if(pen.restore)pen.restore();else pen.ctx.restore()},
  alpha(v:number){const a=points(v);if(pen.setAlpha)pen.setAlpha(a);else if(pen.ctx)pen.ctx.globalAlpha=a},
  shadow(color:string,blur:number,offset:number){
    const c=pen.ctx,scale=pen.m?.scale??1
    c.shadowBlur=points(blur)*scale;c.shadowOffsetY=points(offset)*scale;c.shadowColor=color
  },
  shadow_ref(color:number,blur:number,offset:number){
    const c=pen.ctx,col=refs[color]||'rgba(0,0,0,0.22)',scale=pen.m?.scale??1
    c.shadowBlur=points(blur)*scale;c.shadowOffsetY=points(offset)*scale;c.shadowColor=col
  },
  mask(x:number,y:number,w:number,h:number,r:number,color:string){
    const c=pen.ctx
    c.beginPath();c.rect(-pen.m.width,-pen.m.height,pen.m.width*3,pen.m.height*3)
    if(w>0)c.roundRect(points(x),points(y),points(w),points(h),points(r))
    if(pen.setFill)pen.setFill(color);else c.fillStyle=color
    c.fill('evenodd')
  },
  clip(x:number,y:number,w:number,h:number,r:number){
    const c=pen.ctx
    if(pen.save)pen.save();else c.save()
    c.beginPath()
    if(r&&typeof c.roundRect==='function')c.roundRect(points(x),points(y),points(w),points(h),points(r))
    else c.rect(points(x),points(y),points(w),points(h))
    c.clip()
  },
  box(x:number,y:number,w:number,h:number,r:number,color:string,stroke:string){
    pen.box(points(x),points(y),points(w),points(h),points(r),color,stroke||undefined)
  },
  fill_ref(x:number,y:number,w:number,h:number,r:number,color:number){
    pen.box(points(x),points(y),points(w),points(h),points(r),refs[color])
  },
  stroke_ref(x:number,y:number,w:number,h:number,r:number,color:number,weight:number){
    const c=pen.ctx,col=refs[color]
    if(!col||w<=0||h<=0||weight<=0)return
    const lx=points(x),ly=points(y),lw=points(w),lh=points(h),lr=Math.min(points(r),lw/2,lh/2),sw=points(weight)
    if(typeof c?.stroke==='function'&&(typeof c.roundRect==='function'||typeof c.rect==='function')){
      c.beginPath()
      if(lr>0&&typeof c.roundRect==='function')c.roundRect(lx,ly,lw,lh,lr)
      else c.rect(lx,ly,lw,lh)
      if(pen.setStroke)pen.setStroke(col);else c.strokeStyle=col
      if(pen.setLineWidth)pen.setLineWidth(sw);else c.lineWidth=sw
      c.stroke()
    }else{
      pen.box(lx,ly,lw,lh,lr,'rgba(0,0,0,0)',col)
    }
  },
  line(x:number,y:number,x2:number,y2:number,color:string,weight:number){
    if(typeof pen.line==='function')pen.line(points(x),points(y),points(x2),points(y2),color,points(weight))
    else if(typeof pen.ctx?.moveTo==='function'&&typeof pen.ctx?.lineTo==='function'&&typeof pen.ctx?.stroke==='function'){
      const c=pen.ctx
      c.beginPath();c.moveTo(points(x),points(y));c.lineTo(points(x2),points(y2))
      if(pen.setStroke)pen.setStroke(color);else c.strokeStyle=color
      if(pen.setLineWidth)pen.setLineWidth(points(weight));else c.lineWidth=points(weight)
      c.stroke()
    }
  },
  arc(x:number,y:number,r:number,a:number,b:number,ink:string,weight:number){
    const c=pen.ctx
    if(typeof c?.arc!=='function'||typeof c?.stroke!=='function')return
    c.beginPath();c.arc(points(x),points(y),points(r),a*Math.PI/180000,b*Math.PI/180000)
    if(pen.setLineWidth){pen.setLineWidth(points(weight));pen.setStroke(ink)}else{c.lineWidth=points(weight);c.strokeStyle=ink}
    c.stroke()
  },
  status_text(v:string,level:number,x:number,y:number,size:number,weight:number,ink:string,width:number){
    const c=pen.ctx,font=weight+' '+points(size)+'px Inter, sans-serif'
    if(pen.setFont){pen.setFont(font);pen.setTextAlign('center');pen.setFill(ink)}else{c.font=font;c.textAlign='center';c.fillStyle=ink}
    c.fillText(v||String(level),points(x),points(y),points(width))
  },
  vector(d:string,weight:number){
    if(typeof Path2D==='undefined')return
    const c=pen.ctx
    let path=paths.get(d)
    if(!path)paths.set(d,path=new Path2D(d))
    if(weight){if(pen.setLineWidth)pen.setLineWidth(points(weight));else c.lineWidth=points(weight);c.stroke(path)} else c.fill(path,'evenodd')
  },
  gradient(x:number,y:number,w:number,h:number,r:number,a:string,b:string,c:string,edge:string){
    const g=pen.ctx.createLinearGradient?.(points(x),points(y),points(x),points(y+h))
    g?.addColorStop(0,a);g?.addColorStop(.5,b);g?.addColorStop(1,c)
    pen.box(points(x),points(y),points(w),points(h),points(r),g||b,edge)
  },
  glass(x:number,y:number,w:number,h:number,r:number,dark:boolean,elevation:number){
    const lx=points(x),ly=points(y),lw=points(w),lh=points(h),lr=points(r),el=points(elevation)
    if(typeof pen.glass==='function')pen.glass(lx,ly,lw,lh,lr,dark,el)
    else pen.box?.(lx,ly,lw,lh,lr,dark?'rgba(34,34,38,0.62)':'rgba(250,250,253,0.72)',dark?'rgba(255,255,255,0.22)':'rgba(0,0,0,0.08)')
  },
  glass_styled(x:number,y:number,w:number,h:number,r:number,dark:boolean,elevation:number,style:string,tint:string,pressed:boolean){
    const lx=points(x),ly=points(y),lw=points(w),lh=points(h),lr=points(r),el=points(elevation)
    if(style==='identity')return
    const opts:GlassOptions={
      style:style==='clear'?'clear':'regular',
      tint:tint||undefined,
      interactive:pressed||undefined,
      pressed:pressed||undefined,
    }
    if(typeof pen.glass==='function')pen.glass(lx,ly,lw,lh,lr,dark,el,opts)
    else pen.box?.(lx,ly,lw,lh,lr,tint||(opts.style==='clear'?(dark?'rgba(34,34,40,0.14)':'rgba(250,250,255,0.22)'):(dark?'rgba(34,34,38,0.62)':'rgba(250,250,253,0.72)')),dark?'rgba(255,255,255,0.22)':'rgba(0,0,0,0.08)')
  },
  glass_styled_ref(x:number,y:number,w:number,h:number,r:number,dark:boolean,elevation:number,style:string,tint:number,interactive:boolean,pressed:boolean){
    const lx=points(x),ly=points(y),lw=points(w),lh=points(h),lr=points(r),el=points(elevation)
    if(style==='identity')return
    const raw=tint?refs[tint]:undefined
    const tintStr=typeof raw==='string'&&raw?raw:undefined
    const opts:GlassOptions={
      style:style==='clear'?'clear':'regular',
      tint:tintStr,
      interactive:interactive||pressed||undefined,
      pressed:pressed||undefined,
    }
    if(typeof pen.glass==='function')pen.glass(lx,ly,lw,lh,lr,dark,el,opts)
    else pen.box?.(lx,ly,lw,lh,lr,tintStr||(opts.style==='clear'?(dark?'rgba(34,34,40,0.14)':'rgba(250,250,255,0.22)'):(dark?'rgba(34,34,38,0.62)':'rgba(250,250,253,0.72)')),dark?'rgba(255,255,255,0.22)':'rgba(0,0,0,0.08)')
  },
  clock_ms:()=>typeof performance!=='undefined'?Math.floor(performance.now()):Date.now(),
  request_animation(){
    if(handles.animate){handles.animate();return}
    const a=handles.frame?.args;if(a?.animate)a.animate();else a?.repaint?.()
  },
})

export type Drawing=typeof canvas
export function editorIndex(p:Paint,entry:unknown,x:number,y:number):number {
  return drawing(p,a=>{
    a.cells.set((entry as {layout:{geometry:BigUint64Array}}).layout.geometry,a.text_start())
    return a.editor_index(pin(entry),fixed(x),fixed(y))
  })
}
export {call as oilCall,value as oilValue,pin as oilPin}
export const actionName=(name:string):string=>name&&name.length<128?canvas.action_name(name):''
export function drawing<T>(paint:Paint,run:(api:typeof canvas)=>T,context?:Handles):T {
  const previous=pen,outer=handles,mark=refs.length
  pen=paint
  if(context)handles=context
  try{return run(canvas)}finally{refs.length=mark;pen=previous;handles=outer}
}
