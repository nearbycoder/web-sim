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
import makeSceneCore from '../runtime/wasm/web-ios-scene-core.mjs'

const sceneCore=makeSceneCore({})
const sceneCells=new Float64Array(sceneCore.cells.buffer,sceneCore.cells.byteOffset,sceneCore.cells.length)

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
const activeWebViewBounds=new Map<number,Rect>()
export function beginWebViewPass():void { activeWebViewBounds.clear() }
export function collectWebViewBounds():Map<number,Rect> { return new Map(activeWebViewBounds) }

// Lightweight frame-to-frame interpolation for animated SwiftUI elements
// carrying stable IDs/keys when withAnimation flags a transition (~220ms
// cubic-out when reduceMotion is false; instant snap when reduceMotion is true).
export const DEFAULT_ANIMATION_MS=220
export function easeOutCubic(t:number):number {
  const c=Math.max(0,Math.min(1,t))
  const inv=1-c
  return 1-inv*inv*inv
}
export function parseCssColor(raw:string):[number,number,number,number]|null {
  const s=raw.trim().toLowerCase()
  if(!s)return null
  if(s==='transparent')return [0,0,0,0]
  if(s.startsWith('#')){
    const h=s.slice(1)
    if(h.length===3||h.length===4){
      const r=parseInt(h[0]+h[0],16),g=parseInt(h[1]+h[1],16),b=parseInt(h[2]+h[2],16)
      const a=h.length===4?parseInt(h[3]+h[3],16)/255:1
      return Number.isFinite(r)&&Number.isFinite(g)&&Number.isFinite(b)?[r,g,b,a]:null
    }
    if(h.length===6||h.length===8){
      const r=parseInt(h.slice(0,2),16),g=parseInt(h.slice(2,4),16),b=parseInt(h.slice(4,6),16)
      const a=h.length===8?parseInt(h.slice(6,8),16)/255:1
      return Number.isFinite(r)&&Number.isFinite(g)&&Number.isFinite(b)?[r,g,b,a]:null
    }
  }
  const m=s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/)
  if(m){
    const r=Number(m[1]),g=Number(m[2]),b=Number(m[3]),a=m[4]!==undefined?Number(m[4]):1
    if(Number.isFinite(r)&&Number.isFinite(g)&&Number.isFinite(b)&&Number.isFinite(a))return [r,g,b,a]
  }
  return null
}
export function lerpColor(from:string,to:string,t:number):string {
  if(!from||!to||from===to)return t<0.5&&from?from:to
  const a=parseCssColor(from),b=parseCssColor(to)
  if(!a||!b)return t<0.5?from:to
  const c=Math.max(0,Math.min(1,t))
  const r=Math.round(a[0]+(b[0]-a[0])*c)
  const g=Math.round(a[1]+(b[1]-a[1])*c)
  const bl=Math.round(a[2]+(b[2]-a[2])*c)
  const al=a[3]+(b[3]-a[3])*c
  return al>=0.999?`rgb(${r},${g},${bl})`:`rgba(${r},${g},${bl},${Number(al.toFixed(3))})`
}
type AnimSnapshot={x:number,y:number,w:number,h:number,opacity:number,bg:string}
type AnimTrack={from:AnimSnapshot,to:AnimSnapshot,current:AnimSnapshot,startMs:number,durationMs:number,animating:boolean,seq:number}
const surfaceAnims=new WeakMap<object,Map<string,AnimTrack>>()
const fallbackAnims=new Map<string,AnimTrack>()
const animOut:[number,number,number,number,number]=[0,0,0,0,1000]
let animBgOut=''
export function resetAnimationState(surface?:object):void {
  asyncFades=new WeakMap()
  if(surface)surfaceAnims.delete(surface)
  else fallbackAnims.clear()
}
function animStore():Map<string,AnimTrack> {
  const owner=(pen?.ctx?.canvas&&typeof pen.ctx.canvas==='object')?pen.ctx.canvas:pen
  if(!owner||typeof owner!=='object')return fallbackAnims
  let map=surfaceAnims.get(owner)
  if(!map)surfaceAnims.set(owner,map=new Map())
  return map
}
function resolveReduceMotion():boolean {
  const args=handles?.frame?.args as {reduceMotion?:boolean,scene?:{reduceMotion?:boolean,tree?:Array<{reduceMotion?:boolean}>}}|undefined
  if(typeof args?.reduceMotion==='boolean')return args.reduceMotion
  if(typeof args?.scene?.reduceMotion==='boolean')return args.scene.reduceMotion
  if(typeof args?.scene?.tree?.[0]?.reduceMotion==='boolean')return args.scene.tree[0].reduceMotion
  return false
}
function resolveSceneAnimation():{seq:number,durationMs:number}|null {
  const scene=handles?.frame?.args?.scene as {animation?:{seq?:number,durationMs?:number},tree?:Array<{animation?:{seq?:number,durationMs?:number}}>}|undefined
  const a=scene?.animation||scene?.tree?.find(p=>p?.animation)?.animation
  if(!a)return null
  const seq=typeof a.seq==='number'?a.seq:1
  const durationMs=typeof a.durationMs==='number'&&Number.isFinite(a.durationMs)&&a.durationMs>0?Math.max(80,Math.min(1000,a.durationMs)):DEFAULT_ANIMATION_MS
  return {seq,durationMs}
}
function animKeyFor(node:Record<string,unknown>|undefined):string {
  if(!node)return ''
  const raw=node.animKey??node.id??node.identifier??node.glassGroupId
  if(typeof raw==='string'&&raw.length>0)return raw
  if(typeof raw==='number'&&Number.isFinite(raw))return String(raw)
  return ''
}
function snapEqual(a:AnimSnapshot,b:AnimSnapshot):boolean {
  return Math.abs(a.x-b.x)<0.01&&Math.abs(a.y-b.y)<0.01&&Math.abs(a.w-b.w)<0.01&&
    Math.abs(a.h-b.h)<0.01&&Math.abs(a.opacity-b.opacity)<0.001&&a.bg===b.bg
}
function stepElementAnimation(node:Record<string,unknown>|undefined,x:number,y:number,w:number,h:number,bg:string,opacity:number,scroll:number):boolean {
  const key=animKeyFor(node)
  if(!key)return false
  const store=animStore()
  const target:AnimSnapshot={x,y:y+scroll,w,h,opacity:Math.max(0,Math.min(1,opacity)),bg}
  const now=typeof performance!=='undefined'?performance.now():Date.now()
  const reduced=resolveReduceMotion()
  const sceneAnim=resolveSceneAnimation()
  const seq=sceneAnim?.seq??0
  const nodeAnimated=!!(node?.animated||node?.withAnimation)
  const nodeDur=typeof node?.animDuration==='number'&&Number.isFinite(node.animDuration)&&node.animDuration>0?Math.max(80,Math.min(1000,node.animDuration)):0
  const durationMs=nodeDur||sceneAnim?.durationMs||DEFAULT_ANIMATION_MS
  const existing=store.get(key)
  if(!existing){
    if(store.size>=512)store.clear()
    store.set(key,{from:{...target},to:{...target},current:{...target},startMs:now,durationMs,animating:false,seq})
    return false
  }
  if(reduced){
    existing.from={...target};existing.to={...target};existing.current={...target}
    existing.animating=false;existing.seq=seq
    return false
  }
  const changed=!snapEqual(existing.to,target)
  if(changed){
    const shouldAnimate=nodeAnimated||(seq>0&&seq!==existing.seq)||(seq>0&&existing.animating)
    if(shouldAnimate){
      existing.from={...existing.current}
      existing.to={...target}
      existing.startMs=now
      existing.durationMs=durationMs
      existing.animating=true
      existing.seq=seq
    }else{
      existing.from={...target};existing.to={...target};existing.current={...target}
      existing.animating=false;existing.seq=seq
      return false
    }
  }
  if(!existing.animating)return false
  const rawT=existing.durationMs>0?(now-existing.startMs)/existing.durationMs:1
  if(rawT>=1){
    existing.current={...existing.to}
    existing.animating=false
  }else{
    const e=easeOutCubic(Math.max(0,rawT))
    existing.current={
      x:existing.from.x+(existing.to.x-existing.from.x)*e,
      y:existing.from.y+(existing.to.y-existing.from.y)*e,
      w:existing.from.w+(existing.to.w-existing.from.w)*e,
      h:existing.from.h+(existing.to.h-existing.from.h)*e,
      opacity:existing.from.opacity+(existing.to.opacity-existing.from.opacity)*e,
      bg:lerpColor(existing.from.bg,existing.to.bg,e),
    }
    if(handles?.animate)handles.animate()
    else{const a=handles?.frame?.args;if(a?.animate)a.animate();else a?.repaint?.()}
  }
  const cur=existing.current
  animOut[0]=fixed(cur.x)
  animOut[1]=fixed(cur.y-scroll)
  animOut[2]=fixed(cur.w)
  animOut[3]=fixed(cur.h)
  animOut[4]=Math.max(0,Math.min(1000,Math.round(cur.opacity*1000)))
  animBgOut=cur.bg
  return true
}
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
// SwiftUI mirrors a row or bar as a unit in a right-to-left layout. While an
// axis is set, every coordinate reflects between the two edges it sums, so
// ordinary leading-to-trailing drawing code covers both directions.
let axis:number|undefined
let sceneRtl=false
const directional:Record<string,string>={
  'chevron.left':'chevron.right','chevron.right':'chevron.left',
  'chevron.left.2':'chevron.right.2','chevron.right.2':'chevron.left.2',
  'chevron.backward':'chevron.forward','chevron.forward':'chevron.backward',
  'arrow.left':'arrow.right','arrow.right':'arrow.left',
  'arrow.backward':'arrow.forward','arrow.forward':'arrow.backward',
  'arrow.left.circle':'arrow.right.circle','arrow.right.circle':'arrow.left.circle',
  'arrow.backward.circle':'arrow.forward.circle','arrow.forward.circle':'arrow.backward.circle',
  'arrow.up.left':'arrow.up.right','arrow.up.right':'arrow.up.left',
  'arrow.down.left':'arrow.down.right','arrow.down.right':'arrow.down.left',
}
const reflections:Record<string,{x:number,width?:number}>={
  box:{x:0,width:2},fill_ref:{x:0,width:2},stroke_ref:{x:0,width:2},gradient:{x:0,width:2},
  glass:{x:0,width:2},glass_styled:{x:0,width:2},glass_styled_ref:{x:0,width:2},clip:{x:0,width:2},mask:{x:0,width:2},
  target:{x:1,width:3},bitmap:{x:1,width:3},chart_surface:{x:1,width:3},async_image_surface:{x:1,width:3},
  show_attachment:{x:1,width:3},icon:{x:2,width:4},icon_ref:{x:2,width:4},
  label:{x:1},arc:{x:0},arc_ref:{x:0},color_well_ring:{x:0},status_text:{x:2},line:{x:0},
}
function mirrored<T extends object>(host:T):T {
  const table=host as Record<string,(...args:unknown[])=>unknown>
  for(const [name,{x,width}] of Object.entries(reflections)){
    const draw=table[name]
    table[name]=(...args)=>{
      if(axis!==undefined){
        args[x]=axis-(args[x] as number)-(width===undefined?0:args[width] as number)
        if(name==='line')args[2]=axis-(args[2] as number)
        if(name==='label')args[6]=2-(args[6] as number)
        if(name==='icon'||name==='icon_ref'){
          const symbol=args[1]||(handles.icons?handles.icons[args[0] as number]:item(args[0] as number).icon)
          args[1]=directional[symbol as string]||args[1]
        }
      }
      return draw(...args)
    }
  }
  return host
}
function strokeArc(x:number,y:number,r:number,a:number,b:number,ink:string,weight:number):void {
  const c=pen.ctx
  if(typeof c?.arc!=='function'||typeof c?.stroke!=='function')return
  c.beginPath();c.arc(points(x),points(y),points(r),a*Math.PI/180000,b*Math.PI/180000)
  if(pen.setLineWidth){pen.setLineWidth(points(weight));pen.setStroke(ink)}else{c.lineWidth=points(weight);c.strokeStyle=ink}
  c.stroke()
}
const skeleton='rgba(142,142,147,0.28)'
const flipDirectional=(name:string):string=>directional[name]||name
type AsyncImageNode={url?:string,contentMode?:string,placeholder?:{kind?:string,text?:string}[],
  redacted?:boolean,hasPhases?:boolean,fadeIn?:boolean,fadeDuration?:number,
  phaseEmpty?:unknown[],phaseSuccess?:unknown[],phaseFailure?:unknown[]}
type AsyncFade={phase:number,readyAt:number}
let asyncFades=new WeakMap<object,AsyncFade>()
function nowMs():number {
  return typeof performance!=='undefined'&&typeof performance.now==='function'?performance.now():Date.now()
}
type PhaseElement={
  kind?:string,text?:string,system?:string,hidden?:boolean,children?:PhaseElement[],
  layout?:string,alignment?:string,background?:string,color?:string,height?:number,
  font?:{size?:number,family?:string},value?:number,total?:number,min?:number,max?:number,
  contentMode?:string,lineLimit?:number,spacing?:number
}
function phaseChildren(el:PhaseElement|undefined):PhaseElement[] {
  return Array.isArray(el?.children)?el.children.filter(Boolean):[]
}
function phaseText(el:PhaseElement):string {
  if(typeof el?.text==='string')return el.text
  return phaseChildren(el).map(phaseText).filter(Boolean).join(' ')
}
function paintPhaseElement(el:PhaseElement,x:number,y:number,w:number,h:number,dark:boolean,alpha:number):void {
  if(!el||el.hidden)return
  const ink=dark?'#f5f5f7':'#1c1c1e',muted=dark?'#98989d':'#8e8e93'
  const kind=el.kind||''
  if(el.background&&typeof el.background==='string'){
    pen.box(x,y,w,h,kind==='container'?10:0,el.background)
  }
  if(kind==='container'){
    const kids=phaseChildren(el)
    if(!kids.length)return
    const spacing=typeof (el as {spacing?:number}).spacing==='number'?((el as {spacing?:number}).spacing as number):8
    if(el.layout==='hstack'){
      const cw=Math.max(1,(w-spacing*Math.max(0,kids.length-1))/kids.length)
      kids.forEach((child,i)=>paintPhaseElement(child,x+i*(cw+spacing),y,cw,h,dark,alpha))
    }else if(el.layout==='zstack'){
      kids.forEach(child=>paintPhaseElement(child,x,y,w,h,dark,alpha))
    }else{
      let cursor=y
      const total=kids.reduce((sum,child)=>sum+phaseHeight(child,18),0)+spacing*Math.max(0,kids.length-1)
      if(total<h)cursor=y+(h-total)/2
      for(const child of kids){
        const ch=phaseHeight(child,18)
        paintPhaseElement(child,x,cursor,w,ch,dark,alpha)
        cursor+=ch+spacing
      }
    }
    return
  }
  if(kind==='progress'){
    const cx=x+w/2,cy=y+h/2
    const ratio=typeof el.value==='number'&&typeof el.total==='number'&&el.total>0?Math.max(0,Math.min(1,(el.value-(el.min||0))/(el.total-(el.min||0)||1))):undefined
    if(ratio===undefined){
      const r=Math.min(10,Math.max(6,Math.min(w,h)/4))
      const c=pen.ctx
      if(typeof c?.arc==='function'&&typeof c?.stroke==='function'){
        c.save();c.beginPath();c.arc(cx,cy,r,0,Math.PI*1.5)
        c.strokeStyle=muted;c.lineWidth=2.4;c.stroke();c.restore()
      }else pen.box(cx-r,cy-r,r*2,r*2,r,muted)
      handles.frame?.args.animate?.()
    }else{
      const bw=Math.max(24,Math.min(w-16,120)),bx=cx-bw/2
      pen.box(bx,cy-2,bw,4,2,dark?'rgba(120,120,128,0.24)':'rgba(120,120,128,0.20)')
      pen.box(bx,cy-2,bw*ratio,4,2,dark?'#0a84ff':'#007aff')
    }
    return
  }
  if(kind==='image'||el.system){
    const size=Math.min(32,Math.max(16,Math.min(w,h)*0.5))
    const color=el.color||ink
    if(el.system)iosSymbol(pen,el.system,x+(w-size)/2,y+(h-size)/2,size,color)
    else pen.box(x+(w-size)/2,y+(h-size)/2,size,size,6,muted)
    return
  }
  const txt=phaseText(el)
  if(!txt)return
  const size=typeof el.font?.size==='number'&&Number.isFinite(el.font.size)?Math.max(9,el.font.size):(kind==='title'?20:kind==='subtitle'?14:15)
  const weight=el.font?.family&&/Bold/i.test(el.font.family)?650:kind==='title'?600:480
  const color=el.color&&!/^(primary|secondary|tertiary)$/.test(el.color)?el.color:(kind==='subtitle'?muted:ink)
  const align=el.alignment==='leading'?'left':el.alignment==='trailing'?'right':'center'
  const lx=align==='left'?x+8:align==='right'?x+w-8:x+w/2
  pen.label(txt,lx,y+h/2,size,weight,color,align,Math.max(24,w-12))
}
function phaseHeight(el:PhaseElement|undefined,fallback:number):number {
  if(!el||el.hidden)return 0
  if(typeof el.height==='number'&&Number.isFinite(el.height)&&el.height>0)return el.height
  if(el.kind==='container'){
    const kids=phaseChildren(el)
    if(!kids.length)return fallback
    if(el.layout==='hstack'||el.layout==='zstack')return Math.max(fallback,kids.reduce((m,c)=>Math.max(m,phaseHeight(c,fallback)),0))
    const spacing=typeof (el as {spacing?:number}).spacing==='number'?((el as {spacing?:number}).spacing as number):8
    return kids.reduce((sum,c)=>sum+phaseHeight(c,fallback),0)+spacing*Math.max(0,kids.length-1)
  }
  if(el.kind==='progress')return 34
  if(el.kind==='button'||el.kind==='link')return 38
  if(el.kind==='title')return 28
  return fallback
}
function paintPhaseList(list:unknown,b:Rect,dark:boolean,alpha:number):boolean {
  const nodes=Array.isArray(list)?list.filter((v):v is PhaseElement=>typeof v==='object'&&!!v):[]
  if(!nodes.length)return false
  pen.save()
  if(pen.setAlpha)pen.setAlpha(alpha);else if(pen.ctx)pen.ctx.globalAlpha=alpha
  let cursor=b.y+6
  const availH=Math.max(12,b.height-12)
  const heights=nodes.map(n=>phaseHeight(n,24))
  const total=heights.reduce((a,b)=>a+b,0)
  if(total<availH)cursor=b.y+(b.height-total)/2
  nodes.forEach((node,i)=>{
    const h=Math.min(Math.max(12,heights[i]),Math.max(12,availH))
    paintPhaseElement(node,b.x+6,cursor,Math.max(12,b.width-12),h,dark,alpha)
    cursor+=h
  })
  pen.restore()
  return true
}

// Select the active AsyncImagePhase (0 empty, 1 success, 2 failure).
// Phase content closures are evaluated by the guest once per phase and
// stored as elements on the node.
function paintAsyncImage(node:AsyncImageNode|undefined,b:Rect,radius:number,dark:boolean):number {
  const args=handles.frame?.args,url=node?.url
  if(node?.redacted){
    pen.box(b.x,b.y,b.width,b.height,radius,skeleton)
    return 0
  }
  const picture=url?args?.asyncImage?.(url):undefined
  const phase=picture?.state==='ready'&&picture.image?1:picture?.state==='failed'||!url?2:0
  const hasPhases=!!(node?.hasPhases||node?.phaseEmpty!==undefined||node?.phaseSuccess!==undefined||node?.phaseFailure!==undefined)
  if(hasPhases){
    let alpha=1
    if(node?.fadeIn&&phase===1&&!resolveReduceMotion()){
      const now=nowMs(),previous=asyncFades.get(node)
      const duration=typeof node.fadeDuration==='number'&&Number.isFinite(node.fadeDuration)?Math.max(80,Math.min(1000,node.fadeDuration)):DEFAULT_ANIMATION_MS
      const readyAt=previous&&previous.phase===1?previous.readyAt:now
      asyncFades.set(node,{phase:1,readyAt})
      const t=duration>0?(now-readyAt)/duration:1
      if(t<1){
        alpha=easeOutCubic(Math.max(0,t))
        if(handles.animate)handles.animate()
        else args?.animate?.()
      }
    }else if(phase!==1&&asyncFades.has(node))asyncFades.set(node,{phase,readyAt:0})
    const list=phase===1?node?.phaseSuccess:phase===2?node?.phaseFailure:node?.phaseEmpty
    if(list!==undefined){
      const c=pen.ctx
      if(typeof c?.save==='function'&&typeof c?.beginPath==='function'&&typeof c?.clip==='function'){
        const clipRadius=sceneCore.clamp_corner_radius(radius,b.width,b.height)
        c.save();c.beginPath()
        if(typeof c.roundRect==='function')c.roundRect(b.x,b.y,b.width,b.height,clipRadius)
        else c.rect(b.x,b.y,b.width,b.height)
        c.clip()
        paintPhaseList(list,b,dark,alpha)
        c.restore()
      }else paintPhaseList(list,b,dark,alpha)
      return phase
    }
  }
  const cx=b.x+b.width/2,cy=b.y+b.height/2
  const image=picture?.image
  if(picture?.state==='ready'&&image){
    const iw=image.naturalWidth,ih=image.naturalHeight
    const scale=(node?.contentMode==='fill'?Math.max:Math.min)(b.width/iw,b.height/ih)
    const w=iw*scale,h=ih*scale,c=pen.ctx
    pen.save()
    c.beginPath();c.roundRect(b.x,b.y,b.width,b.height,sceneCore.clamp_corner_radius(radius,b.width,b.height));c.clip()
    c.drawImage(image,cx-w/2,cy-h/2,w,h)
    pen.restore()
    return 0
  }
  const muted=dark?'#98989d':'#8e8e93'
  pen.box(b.x,b.y,b.width,b.height,sceneCore.clamp_corner_radius(radius,b.width,b.height),dark?'#2c2c2e':'#e9e9ee')
  if(!url||picture?.state==='failed'){
    const side=Math.min(28,b.height*0.4)
    iosSymbol(pen,'photo',cx-side/2,cy-side/2,side,muted)
    return 0
  }
  const caption=node?.placeholder?.find(item=>typeof item?.text==='string'&&item.text)?.text
  if(caption){pen.label(caption,cx,cy,13,450,muted,'center',Math.max(20,b.width-16));return 0}
  const turn=Math.floor((typeof performance!=='undefined'?performance.now():Date.now())/2.5)%360*1000
  strokeArc(fixed(cx),fixed(cy),10000,turn,turn+270000,muted,2200)
  if(picture)args?.animate?.()
  return 0
}
export const canvas=makeDraw(mirrored({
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
    const c=pen.ctx,span=handles.spans![id],color=(custom||(!span.code&&!!span.color))&&span.color||ink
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
  paragraph(id:number,x:number,y:number,ink:string,align=0){
    const entry=item(id),layout=entry.layout!
    if(axis!==undefined){x=axis-x-fixed(layout.width);align=2-align}
    if(isRedacted(id)){
      const lx=points(x),ly=points(y),lineH=Math.max(12,layout.leading||18)
      const count=Math.max(1,Math.round(layout.height/lineH)),ph=Math.max(10,lineH*0.62),r=sceneCore.clamp_corner_radius(6,12,ph)
      for(let k=0;k<count;k++){
        const pw=k===count-1&&count>1?Math.max(36,layout.width*0.65):Math.max(36,layout.width)
        pen.box(lx,ly+k*lineH+(lineH-ph)/2,pw,ph,r,'rgba(142,142,147,0.28)')
      }
      return
    }
    drawText(pen,entry.node!,layout,points(x),points(y),ink,handles.frame!.args.dark,handles.frame!.args.repaint,align)
  },
  bitmap:(id:number,x:number,y:number,w:number,h:number,r:number)=>{
    const lx=points(x),ly=points(y),lw=points(w),lh=points(h),lr=sceneCore.clamp_corner_radius(points(r),lw,lh)
    if(isRedacted(id)){pen.box(lx,ly,lw,lh,sceneCore.clamp_corner_radius(8,16,lh),skeleton);return}
    pen.image(item(id).image!,lx,ly,lw,lh,lr)
  },
  label(id:number,x:number,y:number,size:number,weight:number,color:string,align:number,max:number){
    const txt=labelText(id)
    if(isRedacted(id)){
      const lx=points(x),ly=points(y),ls=points(size),lm=points(max)
      const spec=weight+' '+ls+'px Inter, sans-serif'
      if(pen.setFont)pen.setFont(spec);else if(pen.ctx)pen.ctx.font=spec
      const measured=typeof pen.ctx?.measureText==='function'?points(measureCached(pen.ctx,txt)):txt.length*ls*0.54
      const pw=Math.max(0,Math.min(lm,Math.max(28,measured||64))),ph=Math.max(10,ls*0.82),r=sceneCore.clamp_corner_radius(6,12,ph)
      const px=align===1?lx-pw/2:align===2?lx-pw:lx
      if(pw>0)pen.box(px,ly-ph/2,pw,ph,r,'rgba(142,142,147,0.28)')
      return
    }
    pen.label(txt,points(x),points(y),points(size),weight,
      handles.colors?.[id]||handles.frame?.plan.items[id].color||color,alignments[align],points(max))
  },
  icon(id:number,name:string,x:number,y:number,size:number,ink:string){
    if(typeof pen.ctx?.translate!=='function'||typeof pen.ctx?.scale!=='function')return
    let sym=name||(handles.icons?handles.icons[id]:item(id).icon!)
    if(!sym)return
    if(isRedacted(id)){
      const s=points(size)
      pen.box(points(x),points(y),s,s,sceneCore.clamp_corner_radius(6,s,s),skeleton)
      return
    }
    if(axis===undefined&&sceneRtl&&id)sym=flipDirectional(sym)
    iosSymbol(pen,sym,points(x),points(y),points(size),ink)
    pen.invalidate?.()
  },
  icon_ref(id:number,name:string,x:number,y:number,size:number,ink:number){
    if(typeof pen.ctx?.translate!=='function'||typeof pen.ctx?.scale!=='function')return
    let sym=name||(handles.icons?handles.icons[id]:item(id).icon!)
    const col=ink&&typeof refs[ink]==='string'&&refs[ink]?refs[ink]:'#007aff'
    if(!sym)return
    if(isRedacted(id)){
      const s=points(size)
      pen.box(points(x),points(y),s,s,sceneCore.clamp_corner_radius(6,s,s),skeleton)
      return
    }
    if(axis===undefined&&sceneRtl&&id)sym=flipDirectional(sym)
    iosSymbol(pen,sym,points(x),points(y),points(size),col)
    pen.invalidate?.()
  },
  color_well_ring(cx:number,cy:number,r:number,dark:boolean){
    const c=pen.ctx,lx=points(cx),ly=points(cy),lr=points(r)
    const segs=['#ff3b30','#ff9500','#ffcc00','#34c759','#32ade6','#007aff','#af52de','#ff2d55']
    if(typeof c?.arc==='function'&&typeof c?.stroke==='function'){
      const step=(Math.PI*2)/segs.length
      if(pen.setLineWidth)pen.setLineWidth(2.6);else c.lineWidth=2.6
      for(let i=0;i<segs.length;i++){
        c.beginPath()
        c.arc(lx,ly,lr-1.3,i*step-Math.PI/2,(i+1)*step-Math.PI/2+0.06)
        if(pen.setStroke)pen.setStroke(segs[i]);else c.strokeStyle=segs[i]
        c.stroke()
      }
    } else {
      pen.box(lx-lr,ly-lr,lr*2,lr*2,lr,dark?'rgba(255,255,255,0.22)':'rgba(0,0,0,0.14)')
    }
  },
  chart_surface(node:number,x:number,y:number,w:number,h:number,dark:boolean){
    paintChart(pen,refs[node],rect(x,y,w,h),dark)
  },
  drawing_surface(node:number,x:number,y:number,w:number,h:number,top:number,bottom:number,interactive:boolean){
    paintDrawing(pen,refs[node],rect(x,y,w,h),points(top),points(bottom),interactive,handles.frame?.args.pencil)
  },
  async_image_surface(node:number,x:number,y:number,w:number,h:number,r:number,dark:boolean){
    if(w>0&&h>0)return paintAsyncImage(refs[node],rect(x,y,w,h),points(r),dark)
    return 0
  },
  webview_surface(node:number,x:number,y:number,w:number,h:number){
    const id=refs[node]?.webViewId
    if(typeof id==='number'&&id>0&&w>0&&h>0)activeWebViewBounds.set(id,rect(x,y,w,h))
  },
  target(id:number,x:number,y:number,w:number,h:number){
    if(handles.target)return handles.target(id,rect(x,y,w,h))
    const entry=item(id) as ReturnType<typeof item> & {trackLeft?:number,trackWidth?:number,trackReversed?:boolean}
    const {label,text,action,node,row}=entry,{args}=handles.frame!
    const perform=typeof action==='function'?action:()=>{
      const code=action||(node?.kind!=='text'&&node?.action)
      if(code)args.activate(code)
    }
    pen.hit(label??text??'',points(x),points(y),points(w),points(h),perform)
    if(row) {
      if(row.kind==='slider'&&typeof entry.trackLeft==='number'&&typeof entry.trackWidth==='number') {
        args.row?.({...row,bounds:{x:entry.trackLeft,y:points(y),width:entry.trackWidth,height:points(h),reversed:!!entry.trackReversed}})
      } else {
        args.row?.(row)
      }
    }
  },
  push(){if(pen.save)pen.save();else pen.ctx.save()},
  pop(){if(pen.restore)pen.restore();else pen.ctx.restore()},
  alpha(v:number){const a=points(v);if(pen.setAlpha)pen.setAlpha(a);else if(pen.ctx)pen.ctx.globalAlpha=a},
  shadow(color:string,blur:number,offset:number){
    const c=pen.ctx,scale=pen.m?.scale??1
    sceneCore.shadow_geometry(points(blur),0,points(offset),scale)
    c.shadowBlur=sceneCells[0];c.shadowOffsetY=sceneCells[2];c.shadowColor=color
  },
  shadow_ref(color:number,blur:number,offset:number){
    const c=pen.ctx,col=refs[color]||'rgba(0,0,0,0.22)',scale=pen.m?.scale??1
    sceneCore.shadow_geometry(points(blur),0,points(offset),scale)
    c.shadowBlur=sceneCells[0];c.shadowOffsetY=sceneCells[2];c.shadowColor=col
  },
  mask(x:number,y:number,w:number,h:number,r:number,color:string){
    const c=pen.ctx
    const hole=sceneCore.mask_geometry(points(x),points(y),points(w),points(h),points(r),pen.m.width,pen.m.height)
    c.beginPath();c.rect(sceneCells[0],sceneCells[1],sceneCells[2],sceneCells[3])
    if(hole&&sceneCells[9]>0)c.roundRect(sceneCells[4],sceneCells[5],sceneCells[6],sceneCells[7],sceneCells[8])
    if(pen.setFill)pen.setFill(color);else c.fillStyle=color
    c.fill('evenodd')
  },
  clip(x:number,y:number,w:number,h:number,r:number){
    const c=pen.ctx
    if(pen.save)pen.save();else c.save()
    c.beginPath()
    const valid=sceneCore.clip_geometry(points(x),points(y),points(w),points(h),points(r))
    if(valid&&sceneCells[5]>0&&typeof c.roundRect==='function')c.roundRect(sceneCells[0],sceneCells[1],sceneCells[2],sceneCells[3],sceneCells[4])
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
    const lx=points(x),ly=points(y),lw=points(w),lh=points(h),lr=sceneCore.clamp_corner_radius(points(r),lw,lh),sw=points(weight)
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
  arc:strokeArc,
  arc_ref(x:number,y:number,r:number,a:number,b:number,ink:number,weight:number){
    const color=refs[ink]
    if(typeof color==='string'&&color)strokeArc(x,y,r,a,b,color,weight)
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
    const valid=sceneCore.gradient_geometry(points(x),points(y),points(w),points(h),points(r),0)
    const g=pen.ctx.createLinearGradient?.(valid?sceneCells[0]:points(x),valid?sceneCells[1]:points(y),valid?sceneCells[2]:points(x),valid?sceneCells[3]:points(y+h))
    g?.addColorStop(0,a);g?.addColorStop(.5,b);g?.addColorStop(1,c)
    pen.box(valid?sceneCells[4]:points(x),valid?sceneCells[5]:points(y),valid?sceneCells[6]:points(w),valid?sceneCells[7]:points(h),valid?sceneCells[8]:points(r),g||b,edge)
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
  anim_begin(node:number,x:number,y:number,w:number,h:number,bg:number,opacity:number,scroll:number){
    const bgStr=bg&&typeof refs[bg]==='string'?refs[bg]:''
    return stepElementAnimation(refs[node],points(x),points(y),points(w),points(h),bgStr,opacity/1000,points(scroll))
  },
  anim_val:(slot:number)=>animOut[slot]??0,
  anim_bg_ref:()=>animBgOut?pin(animBgOut):0,
  mirror(on:boolean,edges:number){axis=on?edges:undefined},
  layout_direction(rtl:boolean){sceneRtl=!!rtl;handles.frame?.args.direction?.(rtl)},
}))

export type Drawing=typeof canvas
export function hitTestPriority(px:number,py:number,x:number,y:number,width:number,height:number,index:number,count:number,disabled=false,hidden=false):number {
  return sceneCore.hit_test_priority(px,py,x,y,width,height,index,count,(disabled?1:0)|(hidden?2:0))
}
export function editorIndex(p:Paint,entry:unknown,x:number,y:number):number {
  return drawing(p,a=>{
    a.cells.set((entry as {layout:{geometry:BigUint64Array}}).layout.geometry,a.text_start())
    return a.editor_index(pin(entry),fixed(x),fixed(y))
  })
}
export {call as oilCall,value as oilValue,pin as oilPin}
export const actionName=(name:string):string=>name&&name.length<128?canvas.action_name(name):''
export function drawing<T>(paint:Paint,run:(api:typeof canvas)=>T,context?:Handles):T {
  const previous=pen,outer=handles,mark=refs.length,edges=axis
  pen=paint;axis=undefined
  if(context)handles=context
  try{return run(canvas)}finally{refs.length=mark;pen=previous;handles=outer;axis=edges}
}

type ChartMark={
  mark:'bar'|'line'|'point'|'area',x:string|number,y:number,
  yStart?:number,xLabel?:string,yLabel?:string,series?:string,color?:string,
  cornerRadius?:number,opacity?:number,interpolation?:string,showSymbol?:boolean
}
type ChartNode={
  marks?:ChartMark[],xLabel?:string,yLabel?:string,legend?:string,
  hideXAxis?:boolean,hideYAxis?:boolean,tint?:string,color?:string
}

const CHART_PALETTE_LIGHT=['#007aff','#34c759','#ff9500','#af52de','#ff2d55','#30b0c7','#5856d6','#ffcc00']
const CHART_PALETTE_DARK=['#0a84ff','#30d158','#ff9f0a','#bf5af2','#ff375f','#40c8e0','#5e5ce6','#ffd60a']

function chartColorWithAlpha(color:string,alpha:number):string {
  const hex=color.trim()
  if(hex.startsWith('#')&&(hex.length===7||hex.length===4)){
    const full=hex.length===4?'#'+hex[1]+hex[1]+hex[2]+hex[2]+hex[3]+hex[3]:hex
    const r=parseInt(full.slice(1,3),16),g=parseInt(full.slice(3,5),16),b=parseInt(full.slice(5,7),16)
    if(Number.isFinite(r)&&Number.isFinite(g)&&Number.isFinite(b))return `rgba(${r},${g},${b},${alpha})`
  }
  const m=hex.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/)
  if(m)return `rgba(${m[1]},${m[2]},${m[3]},${alpha})`
  return color
}

function niceTickStep(span:number,targetTicks:number):number {
  if(!Number.isFinite(span)||span<=0)return 1
  const rough=span/Math.max(1,targetTicks)
  const pow=Math.pow(10,Math.floor(Math.log10(rough)))
  const norm=rough/pow
  const nice=norm<=1?1:norm<=2?2:norm<=2.5?2.5:norm<=5?5:10
  return nice*pow
}

function formatTickValue(v:number):string {
  if(Math.abs(v)<1e-9)return '0'
  const abs=Math.abs(v)
  if(abs>=1e6)return (v/1e6).toFixed(abs>=1e7?0:1).replace(/\.0$/,'')+'M'
  if(abs>=1e4)return (v/1e3).toFixed(abs>=1e5?0:1).replace(/\.0$/,'')+'K'
  if(Number.isInteger(v))return String(v)
  return Number(v.toFixed(abs<1?2:1)).toString()
}

function paintChart(p:Paint,node:ChartNode|undefined,bounds:Rect,dark:boolean):void {
  const c=p.ctx
  const marks=Array.isArray(node?.marks)?node!.marks.filter(m=>m&&typeof m.y==='number'&&Number.isFinite(m.y)):[]
  const gridCol=dark?'rgba(255,255,255,0.12)':'rgba(60,60,67,0.12)'
  const axisCol=dark?'rgba(255,255,255,0.22)':'rgba(60,60,67,0.22)'
  const tickCol=dark?'#98989d':'#6e6e73'
  const cardBg=dark?'#222226':'#ffffff'
  const palette=dark?CHART_PALETTE_DARK:CHART_PALETTE_LIGHT

  if(!marks.length){
    p.label('No chart data',bounds.x+bounds.width/2,bounds.y+bounds.height/2,13,500,tickCol,'center',Math.max(20,bounds.width-24))
    return
  }

  // Assign deterministic colors per named series (or fallback to explicit color / tint / palette[0]).
  const seriesOrder:string[]=[]
  const seriesColor=new Map<string,string>()
  const defaultColor=node?.tint||node?.color||palette[0]
  for(const m of marks){
    const key=m.series??''
    if(key&&!seriesColor.has(key)){
      seriesOrder.push(key)
      seriesColor.set(key,m.color||palette[(seriesOrder.length-1)%palette.length])
    } else if(key&&m.color&&!seriesColor.get(key)){
      seriesColor.set(key,m.color)
    }
  }
  const colorOf=(m:ChartMark):string=>m.color||(m.series?seriesColor.get(m.series):undefined)||defaultColor

  const showLegend=seriesOrder.length>1&&node?.legend!=='hidden'
  const legendH=showLegend?22:0
  const showXAxis=!node?.hideXAxis
  const showYAxis=!node?.hideYAxis

  const padL=14
  const padR=showYAxis?42:14
  const padT=14+legendH
  const padB=showXAxis?26:12
  const plotX=bounds.x+padL
  const plotY=bounds.y+padT
  const plotW=Math.max(24,bounds.width-padL-padR)
  const plotH=Math.max(24,bounds.height-padT-padB)

  // Draw optional multi-series legend at top.
  if(showLegend){
    let lx=plotX
    const ly=bounds.y+15
    for(const name of seriesOrder){
      const col=seriesColor.get(name)||defaultColor
      p.box(lx,ly-4,8,8,4,col)
      const labelW=Math.min(96,Math.max(28,name.length*6.8+6))
      p.label(name,lx+12,ly,11,500,tickCol,'left',labelW)
      lx+=12+labelW+10
      if(lx>bounds.x+bounds.width-24)break
    }
  }

  // Compute Y domain & nice ticks.
  const hasBarOrArea=marks.some(m=>m.mark==='bar'||m.mark==='area')
  let rawMin=Infinity,rawMax=-Infinity
  for(const m of marks){
    if(m.y<rawMin)rawMin=m.y
    if(m.y>rawMax)rawMax=m.y
    if(typeof m.yStart==='number'&&Number.isFinite(m.yStart)){
      if(m.yStart<rawMin)rawMin=m.yStart
      if(m.yStart>rawMax)rawMax=m.yStart
    }
  }
  if(hasBarOrArea){
    if(rawMin>0)rawMin=0
    if(rawMax<0)rawMax=0
  }
  if(rawMin===rawMax){
    const bump=Math.abs(rawMax)>0?Math.abs(rawMax)*0.2:10
    rawMin=hasBarOrArea&&rawMin>=0?0:rawMin-bump
    rawMax=rawMax+bump
  }
  const step=niceTickStep(rawMax-rawMin,4)
  const yMin=Math.floor(rawMin/step)*step
  const yMax=Math.ceil(rawMax/step)*step
  const ySpan=Math.max(1e-9,yMax-yMin)
  const yToPx=(v:number)=>plotY+plotH-((v-yMin)/ySpan)*plotH
  const zeroY=yToPx(Math.max(yMin,Math.min(yMax,0)))

  // Draw horizontal gridlines & trailing Y-axis tick labels.
  const ticks:number[]=[]
  const maxTicks=8
  for(let v=yMin;v<=yMax+step*0.001&&ticks.length<maxTicks;v+=step)ticks.push(v)
  for(const tv of ticks){
    const ty=yToPx(tv)
    const isZero=Math.abs(tv)<1e-9
    p.line(plotX,ty,plotX+plotW,ty,isZero?axisCol:gridCol,isZero?1:0.75)
    if(showYAxis){
      p.label(formatTickValue(tv),plotX+plotW+6,ty,10.5,480,tickCol,'left',Math.max(18,padR-8))
    }
  }

  // Compute ordered X categories / positions.
  const categories:string[]=[]
  const catIndex=new Map<string,number>()
  for(const m of marks){
    const key=String(m.x)
    if(!catIndex.has(key)){catIndex.set(key,categories.length);categories.push(key)}
  }
  const catCount=Math.max(1,categories.length)
  const bandW=plotW/catCount
  const xCenter=(key:string)=>plotX+((catIndex.get(key)??0)+0.5)*bandW

  // Draw X-axis labels (automatically thin labels when crowded).
  if(showXAxis){
    const maxLabels=Math.max(2,Math.floor(plotW/46))
    const labelStride=Math.max(1,Math.ceil(catCount/maxLabels))
    const labelY=plotY+plotH+14
    for(let i=0;i<catCount;i++){
      if(i%labelStride!==0&&i!==catCount-1)continue
      p.label(categories[i],plotX+(i+0.5)*bandW,labelY,10.5,480,tickCol,'center',Math.max(22,bandW*labelStride-4))
    }
  }

  // Group marks by (markType, series) for series-ordered rendering.
  const groupSeries=(kind:ChartMark['mark'])=>{
    const map=new Map<string,ChartMark[]>()
    for(const m of marks){
      if(m.mark!==kind)continue
      const key=m.series??'__default__'
      let arr=map.get(key)
      if(!arr)map.set(key,arr=[])
      arr.push(m)
    }
    return [...map.entries()]
  }

  // 1. AreaMarks (shaded vertical gradient fill + top stroke).
  for(const [,pts] of groupSeries('area')){
    if(!pts.length)continue
    const col=colorOf(pts[0])
    const coords=pts.map(m=>({
      x:xCenter(String(m.x)),
      y:yToPx(m.y),
      y0:typeof m.yStart==='number'&&Number.isFinite(m.yStart)?yToPx(m.yStart):zeroY,
    }))
    if(coords.length>=2&&typeof c?.beginPath==='function'&&typeof c?.fill==='function'){
      if(p.save)p.save();else c.save()
      if(typeof pts[0].opacity==='number'){if(p.setAlpha)p.setAlpha((c.globalAlpha??1)*pts[0].opacity);else c.globalAlpha*=pts[0].opacity}
      c.beginPath()
      c.moveTo(coords[0].x,coords[0].y)
      for(let i=1;i<coords.length;i++)c.lineTo(coords[i].x,coords[i].y)
      for(let i=coords.length-1;i>=0;i--)c.lineTo(coords[i].x,coords[i].y0)
      c.closePath?.()
      const grad=c.createLinearGradient?.(plotX,plotY,plotX,plotY+plotH)
      if(grad){
        grad.addColorStop(0,chartColorWithAlpha(col,dark?0.36:0.28))
        grad.addColorStop(1,chartColorWithAlpha(col,0.03))
        if(p.setFill)p.setFill(grad);else c.fillStyle=grad
      } else {
        const fillCol=chartColorWithAlpha(col,0.22)
        if(p.setFill)p.setFill(fillCol);else c.fillStyle=fillCol
      }
      c.fill()
      if(p.restore)p.restore();else c.restore()
    }
    for(let i=1;i<coords.length;i++){
      p.line(coords[i-1].x,coords[i-1].y,coords[i].x,coords[i].y,col,2)
    }
  }

  // 2. BarMarks (grouped rounded bars per category).
  const barSeries=groupSeries('bar')
  if(barSeries.length){
    const nSeries=barSeries.length
    const groupPad=Math.min(12,bandW*0.18)
    const innerBand=Math.max(6,bandW-groupPad)
    const gap=nSeries>1?Math.min(4,innerBand*0.08):0
    const barW=Math.max(4,Math.min(48,(innerBand-gap*(nSeries-1))/nSeries))
    const totalBarsW=barW*nSeries+gap*(nSeries-1)
    barSeries.forEach(([,items],sIdx)=>{
      for(const m of items){
        const idx=catIndex.get(String(m.x))??0
        const bx=plotX+idx*bandW+(bandW-totalBarsW)/2+sIdx*(barW+gap)
        const topVal=yToPx(m.y)
        const baseVal=typeof m.yStart==='number'&&Number.isFinite(m.yStart)?yToPx(m.yStart):zeroY
        const by=Math.min(topVal,baseVal)
        const bh=Math.max(2,Math.abs(baseVal-topVal))
        const rad=sceneCore.clamp_corner_radius(typeof m.cornerRadius==='number'?m.cornerRadius:Math.min(5,barW*0.28),barW,bh)
        const col=colorOf(m)
        if(typeof m.opacity==='number'&&m.opacity<1&&typeof c?.save==='function'){
          if(p.save)p.save();else c.save()
          if(p.setAlpha)p.setAlpha((c.globalAlpha??1)*m.opacity);else c.globalAlpha*=m.opacity
          p.box(bx,by,barW,bh,rad,col)
          if(p.restore)p.restore();else c.restore()
        } else {
          p.box(bx,by,barW,bh,rad,col)
        }
      }
    })
  }

  // 3. LineMarks (crisp rounded polylines / smooth curves).
  for(const [,pts] of groupSeries('line')){
    if(!pts.length)continue
    const col=colorOf(pts[0])
    const coords=pts.map(m=>({x:xCenter(String(m.x)),y:yToPx(m.y),m}))
    if(coords.length>=2&&typeof c?.beginPath==='function'&&typeof c?.stroke==='function'){
      if(p.save)p.save();else c.save()
      if(typeof pts[0].opacity==='number'){if(p.setAlpha)p.setAlpha((c.globalAlpha??1)*pts[0].opacity);else c.globalAlpha*=pts[0].opacity}
      c.beginPath()
      c.moveTo(coords[0].x,coords[0].y)
      const smooth=pts[0].interpolation==='catmullRom'||pts[0].interpolation==='monotone'
      if(smooth&&coords.length>=3&&typeof c.quadraticCurveTo==='function'){
        for(let i=1;i<coords.length-1;i++){
          const mx=(coords[i].x+coords[i+1].x)/2,my=(coords[i].y+coords[i+1].y)/2
          c.quadraticCurveTo(coords[i].x,coords[i].y,mx,my)
        }
        const last=coords[coords.length-1]
        c.lineTo(last.x,last.y)
      } else {
        for(let i=1;i<coords.length;i++)c.lineTo(coords[i].x,coords[i].y)
      }
      if(p.setStroke)p.setStroke(col);else c.strokeStyle=col
      if(p.setLineWidth)p.setLineWidth(2.5);else c.lineWidth=2.5
      c.lineCap='round';c.lineJoin='round'
      c.stroke()
      if(p.restore)p.restore();else c.restore()
    }
    if(pts[0].showSymbol||coords.length===1){
      for(const pt of coords){
        p.box(pt.x-3.5,pt.y-3.5,7,7,3.5,col,cardBg)
      }
    }
  }

  // 4. PointMarks (crisp circular dots with halo).
  for(const m of marks){
    if(m.mark!=='point')continue
    const px=xCenter(String(m.x)),py=yToPx(m.y),col=colorOf(m)
    if(typeof c?.arc==='function'&&typeof c?.fill==='function'){
      if(p.save)p.save();else c.save()
      if(typeof m.opacity==='number'){if(p.setAlpha)p.setAlpha((c.globalAlpha??1)*m.opacity);else c.globalAlpha*=m.opacity}
      c.beginPath();c.arc(px,py,4.5,0,Math.PI*2)
      if(p.setFill)p.setFill(col);else c.fillStyle=col
      c.fill()
      if(p.setStroke)p.setStroke(cardBg);else c.strokeStyle=cardBg
      if(p.setLineWidth)p.setLineWidth(1.5);else c.lineWidth=1.5
      c.stroke()
      if(p.restore)p.restore();else c.restore()
    } else {
      p.box(px-4.5,py-4.5,9,9,4.5,col,cardBg)
    }
  }
}
