import {fixed,points} from './ios-oil'
import makeSvgPath from '../runtime/wasm/svg-path.mjs'
import type {IOSScroll} from './ios-scroll'
import type {Element} from './ios-scene'
import type {Hit,Paint,Rect} from './paint'
import type {Point,Touch} from './types'

export type InkStroke={
  points:number[],
  color:string,
  width:number,
  inkType?:string,
  alpha?:number,
  cap?:CanvasLineCap,
  eraser?:boolean,
}
type CanvasElement=Element&{inkType?:string,alpha?:number,cap?:CanvasLineCap,eraser?:boolean}
type Surface={node:CanvasElement,box:Rect}
type Submission={id:number,serial:number,points:number[]}

type InkKind='pen'|'pencil'|'marker'|'eraser'
function inkKind(inkType?:string,eraser?:boolean):InkKind{
  if(eraser||inkType==='eraser')return 'eraser'
  if(inkType==='marker'||inkType?.endsWith('.marker')||inkType?.includes('marker'))return 'marker'
  if(inkType==='pencil'||inkType?.endsWith('.pencil')||inkType?.includes('pencil'))return 'pencil'
  return 'pen'
}
const svgPath=makeSvgPath({})
const inkCache=new Map<string,string>()
function parseInkAlpha(s:string):number|undefined {
  if (!/^(?:rgba?|hsla?)\(/.test(s)) return
  const body=s.slice(s.indexOf('(')+1,-1).trim()
  let token:string|undefined
  const slash=body.lastIndexOf('/')
  if (slash>=0) token=body.slice(slash+1).trim()
  else {
    const parts=body.split(',')
    if (parts.length===4) token=parts[3].trim()
    else if (!body.includes(',')) {
      const words=body.split(/\s+/)
      if (words.length===4) token=words[3]
    }
  }
  if (!token) return
  const percent=token.endsWith('%')
  const value=parseFloat(percent?token.slice(0,-1):token)
  if (!Number.isFinite(value)) return
  return Math.max(0,Math.min(1,percent?value/100:value))
}
function parseInk(color:string):string {
  const cached=inkCache.get(color)
  if (cached!==undefined) return cached
  let ink=color
  const s=color.trim().toLowerCase()
  if (s&&svgPath.color_valid(s)) {
    const packed=svgPath.parse_css_color(s)
    const alpha=parseInkAlpha(s)??svgPath.color_alpha(packed)
    ink=`rgba(${svgPath.color_r(packed)},${svgPath.color_g(packed)},${svgPath.color_b(packed)},${alpha})`
  }
  if (inkCache.size>=256) inkCache.clear()
  inkCache.set(color,ink)
  return ink
}
// Catmull-Rom curve through every sample. Converting each span to a cubic
// Bézier keeps the path smooth without changing the original endpoints.
function traceSmooth(ctx:CanvasRenderingContext2D,curve:number[]) {
  const n=curve.length/2
  if(n<3||!('bezierCurveTo' in ctx)){ctx.moveTo(curve[0],curve[1]);for(let i=2;i<curve.length;i+=2)ctx.lineTo(curve[i],curve[i+1]);return}
  ctx.moveTo(curve[0],curve[1])
  for(let i=0;i<n-1;i++){
    const i0=Math.max(0,i-1),i1=i,i2=i+1,i3=Math.min(n-1,i+2)
    const p0x=curve[2*i0],p0y=curve[2*i0+1]
    const p1x=curve[2*i1],p1y=curve[2*i1+1]
    const p2x=curve[2*i2],p2y=curve[2*i2+1]
    const p3x=curve[2*i3],p3y=curve[2*i3+1]
    const c1x=p1x+(p2x-p0x)/6,c1y=p1y+(p2y-p0y)/6
    const c2x=p2x-(p3x-p1x)/6,c2y=p2y-(p3y-p1y)/6
    ctx.bezierCurveTo(c1x,c1y,c2x,c2y,p2x,p2y)
  }
}
// Points stay in the canvas's logical coordinate space, independent of
// the device pixel ratio. A tap with no displacement is a single dot.
function trace(ctx:CanvasRenderingContext2D,{points:curve,color,width,inkType,alpha,cap,eraser}:InkStroke) {
  if(curve.length<2||!(width>0))return
  const kind=inkKind(inkType,eraser)
  const erasing=kind==='eraser'
  const defaultAlpha=kind==='marker'?0.5:kind==='pencil'?0.75:1
  const lineCap:CanvasLineCap=cap==='square'||cap==='butt'?cap:(kind==='marker'?'square':'round')
  const opacity=erasing?1:(typeof alpha==='number'&&Number.isFinite(alpha)?Math.max(0,Math.min(1,alpha)):defaultAlpha)
  const ink=erasing?'#000000':parseInk(color)
  const strokePath=()=>{
    ctx.beginPath()
    traceSmooth(ctx,curve)
    ctx.stroke()
  }
  ctx.save()
  try{
    ctx.globalCompositeOperation=erasing?'destination-out':'source-over'
    ctx.globalAlpha*=opacity
    ctx.lineCap=lineCap
    ctx.lineJoin=lineCap==='square'?'bevel':'round'
    if(curve.length===2){
      ctx.fillStyle=ink
      if(kind==='marker'){
        const pad=width*0.18
        ctx.fillRect(curve[0]-width/2-pad,curve[1]-width/2+pad,width+pad*2,width-pad*2)
      }else if(lineCap==='square'){
        ctx.fillRect(curve[0]-width/2,curve[1]-width/2,width,width)
      }else{
        ctx.arc(curve[0],curve[1],width/2,0,Math.PI*2)
        ctx.fill()
      }
    }else{
      ctx.strokeStyle=ink
      ctx.lineWidth=width
      strokePath()
      if(kind==='pencil'&&!erasing){
        // Dry graphite grain: a faint broken inner pass over the soft core.
        ctx.save()
        ctx.globalAlpha*=0.28
        ctx.lineWidth=Math.max(1,width*0.42)
        ctx.setLineDash([Math.max(1,width*0.35),Math.max(1.2,width*0.55)])
        ctx.lineDashOffset=(curve[0]+curve[1])%7
        strokePath()
        ctx.restore()
      }else if(kind==='marker'&&!erasing){
        // Translucent highlighter leaves a slightly cooler edge band.
        ctx.save()
        ctx.globalAlpha*=0.65
        ctx.lineWidth=Math.max(1,width*0.72)
        ctx.lineJoin='round'
        ctx.lineCap='round'
        strokePath()
        ctx.restore()
      }
    }
  }finally{ctx.restore()}
}

export function paintDrawing(p:Paint,node:Element,box:Rect,top:number,bottom:number,interactive:boolean,input?:PencilInput) {
  const ctx=p.ctx
  ctx.save()
  try{
    ctx.translate(box.x,box.y)
    ctx.lineCap=ctx.lineJoin='round'
    for(const stroke of node.strokes??[])trace(ctx,stroke)
    if(interactive&&input&&node.action){
      p.hit(node.accessibility||'Drawing area',box.x,top,box.width,bottom-top,()=>input.dot(node,box.width/2,(top+bottom)/2-box.y))
      input.surface(ctx,p.controls.at(-1)!,node,box)
    }
  }finally{ctx.restore()}
}

// Only the live Paint controls can receive input. Rebuilding a sheet or
// placing a dialog over it removes its drawing targets from that set.
export class PencilInput {
  private surfaces=new Map<Hit,Surface>()
  private pending=new Map<number,Submission>()
  private serial=0
  private tracking=false
  constructor(private ui:IOSScroll['ui'],private commit:(s:Submission)=>void,private repaint:()=>void){}
  begin(){this.surfaces.clear()}
  cancel(){if(this.tracking){this.tracking=false;this.ui.ink_cancel()}}
  reset(){this.cancel();this.begin();this.pending.clear()}
  acknowledge(serial:number){this.pending.delete(serial)}
  private matches({node,box}:Surface){
    return this.ui.ink_matches(node.action,fixed(box.x),fixed(box.y),fixed(box.width),fixed(box.height))
  }
  private curve(){
    const start=this.ui.ink_start()
    return Array.from(this.ui.cells.subarray(start,start+2*this.ui.ink_count()),n=>points(Number(n)))
  }
  private submit(id:number,curve:number[]){
    const message={id,serial:++this.serial,points:curve}
    // Only previews are bounded. A blocked frame must not retain an
    // unbounded history, and each completed stroke still reaches the guest.
    if(this.pending.size>=32)this.pending.delete(this.pending.keys().next().value!)
    this.pending.set(message.serial,message)
    this.commit(message)
  }
  dot(node:Element,x:number,y:number){
    if(node.action&&[...this.surfaces.values()].some(s=>s.node===node))this.submit(node.action,[x,y])
  }
  surface(ctx:CanvasRenderingContext2D,hit:Hit,node:CanvasElement,box:Rect){
    const surface={node,box}
    this.surfaces.set(hit,surface)
    const draw=(curve:number[])=>trace(ctx,{
      points:curve,
      width:node.lineWidth??3,
      color:node.color??'#111111',
      inkType:node.inkType,
      alpha:node.alpha,
      cap:node.cap,
      eraser:node.eraser,
    })
    for(const stroke of this.pending.values())if(stroke.id===node.action)draw(stroke.points)
    if(this.tracking&&this.matches(surface))draw(this.curve())
  }
  end(p:Paint){
    if(!this.tracking)return
    for(const [hit,surface] of this.surfaces)if(p.controls.includes(hit)&&this.matches(surface))return
    this.cancel()
  }
  touch(p:Paint,action:Parameters<Touch>[0],pos:Point){
    if(action==='down'){
      this.cancel()
      if(!this.surfaces.size)return false
      const hit=p.target(pos),s=hit&&this.surfaces.get(hit)
      if(!s)return false
      const {x,y,width,height}=s.box
      if(!this.ui.ink_begin(s.node.action,fixed(x),fixed(y),fixed(width),fixed(height),fixed(pos.x),fixed(pos.y)))return false
      this.tracking=true
    }else{
      if(!this.tracking)return false
      const id=this.ui.ink_owner()
      if(!id){this.tracking=false;return false}
      this.ui.ink_sample(fixed(pos.x),fixed(pos.y))
      if(action==='up'){
        const curve=this.curve()
        this.cancel()
        this.submit(id,curve)
      }
    }
    this.repaint()
    return true
  }
}
