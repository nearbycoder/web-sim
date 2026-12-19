import {oilRefs} from '../runtime/oil-refs.mjs'
import makePaint from '../runtime/wasm/paint.mjs'
import {fixed} from './ios-oil'
import type { Control, Display, Inspection, Point } from './types'

export type Rect = { x:number, y:number, width:number, height:number }
export type Hit = Control & { perform:()=>void, action?:string }
const {refs,access,value:resolve}=oilRefs()
type Draw=(line:string,index:number)=>void
let run:{ctx:CanvasRenderingContext2D,font:string,parts:string[],draw?:Draw}
const prefix=(end:number)=>run.parts.slice(0,end).join('')+'…'
const words=(start:number,end:number)=>run.parts.slice(start,end).join(' ')
let widths=new WeakMap<Function,Map<string,Map<string,number>>>()
if (typeof document!=='undefined') document.fonts?.addEventListener?.('loadingdone',()=>{widths=new WeakMap()})
function measure(ctx:CanvasRenderingContext2D,font:string,text:string) {
  let byFont=widths.get(ctx.measureText)
  if (!byFont) widths.set(ctx.measureText,byFont=new Map())
  let map=byFont.get(font)
  if (!map) { if (byFont.size>=64) byFont.clear(); byFont.set(font,map=new Map()) }
  let w=map.get(text)
  if (w===undefined) { if (map.size>=512) map.clear(); w=ctx.measureText(text).width; map.set(text,w) }
  return w
}
// A wrapped line can itself need ellipsis fitting. Always restore the
// caller's shaping context, including if a Canvas callback throws.
function fit(ctx:CanvasRenderingContext2D,font:string,text:string,width:number,draw?:Draw,limit=0):string {
  const previous=run,parts=draw ? text.split(' ') : Array.from(text)
  run={ctx,font,parts,draw}
  try {
    if (!draw) return prefix(brush.ellipsis(parts.length,width))
    brush.paragraph(parts.length,width,limit)
    return ''
  } finally { run=previous }
}
let backdrop:CanvasRenderingContext2D|undefined
const brush=makePaint({
  ...access,
  field:(i:number,key:string)=>fixed(refs[i][key]),
  add_control:(out:number,i:number,x:number,y:number,width:number,height:number)=>refs[out].push({label:refs[i].label,x,y,width,height}),
  prefix_width:(n:number)=>fixed(measure(run.ctx,run.font,prefix(n))),
  words_width:(start:number,end:number)=>fixed(measure(run.ctx,run.font,words(start,end))),
  draw_words:(start:number,end:number,row:number)=>run.draw!(words(start,end),row),
  colors(stops:string) {
    const c=backdrop!
    c.fillStyle=vertical(c,900,stops.split(' '))
    c.fillRect(0,0,420,900)
  },
  layer(d:string,palette:string,x:number,y:number,x2:number,y2:number,edge:string) {
    const c=backdrop!,path=new Path2D(d),g=c.createLinearGradient(x,y,x2,y2),colors=palette.split(' ')
    colors.forEach((v,i)=>g.addColorStop(i/(colors.length-1),v))
    c.fillStyle=g;c.fill(path)
    if (edge) { c.lineWidth=1; c.strokeStyle=edge; c.stroke(path) }
  },
})
export const inside=(p:Point,b:Rect):boolean=>brush.hit(fixed(p.x),fixed(p.y),fixed(b.x),fixed(b.y),fixed(b.width),fixed(b.height))
type Pen = string | CanvasGradient
export function vertical(ctx:CanvasRenderingContext2D, height:number, stops:string[], start=0) {
  const g=ctx.createLinearGradient(0,start,0,start+height)
  stops.forEach((c,i)=>g.addColorStop(i/(stops.length-1),c))
  return g
}

// The system draws and hit-tests in logical points. Both screenshots and
// accessibility coordinates are projected onto the exact app pixel grid.
export class Paint {
  ctx:CanvasRenderingContext2D
  controls:Hit[] = []
  text:string[] = []
  private _font:string|undefined
  private _fill:Pen|undefined
  private _stroke:string|undefined
  private _lw:number|undefined
  private _lc:CanvasLineCap|undefined
  private _ta:CanvasTextAlign|undefined
  private _alpha:number|undefined
  private _sp=0
  private _sFont:(string|undefined)[]=[]
  private _sFill:(Pen|undefined)[]=[]
  private _sStroke:(string|undefined)[]=[]
  private _sLw:(number|undefined)[]=[]
  private _sLc:(CanvasLineCap|undefined)[]=[]
  private _sTa:(CanvasTextAlign|undefined)[]=[]
  private _sAlpha:(number|undefined)[]=[]
  constructor(public canvas:HTMLCanvasElement,public m:Display) {
    if (canvas.width!==m.px || canvas.height!==m.py) { canvas.width=m.px; canvas.height=m.py }
    const c=this.ctx=canvas.getContext('2d')!
    c.setTransform(m.px/m.width,0,0,m.py/m.height,0,0)
    c.clearRect(0,0,m.width,m.height)
    c.textBaseline='middle'
    if (c.imageSmoothingQuality!=='high') c.imageSmoothingQuality='high'
  }
  get currentFont():string|undefined { return this._font }
  save() {
    const i=this._sp++
    this._sFont[i]=this._font
    this._sFill[i]=this._fill
    this._sStroke[i]=this._stroke
    this._sLw[i]=this._lw
    this._sLc[i]=this._lc
    this._sTa[i]=this._ta
    this._sAlpha[i]=this._alpha
    this.ctx.save()
  }
  restore() {
    this.ctx.restore()
    if (this._sp>0) {
      const i=--this._sp
      this._font=this._sFont[i]
      this._fill=this._sFill[i]
      this._stroke=this._sStroke[i]
      this._lw=this._sLw[i]
      this._lc=this._sLc[i]
      this._ta=this._sTa[i]
      this._alpha=this._sAlpha[i]
    } else this.invalidate()
  }
  invalidate() {
    this._font=this._fill=this._stroke=this._lw=this._lc=this._ta=this._alpha=undefined
  }
  setFont(spec:string) {
    if (this._font===spec) return spec
    this.ctx.font=spec
    this._font=spec
    return spec
  }
  setFill(color:Pen) {
    if (this._fill===color) return
    this.ctx.fillStyle=color
    this._fill=color
  }
  setStroke(color:string) {
    if (this._stroke===color) return
    this.ctx.strokeStyle=color
    this._stroke=color
  }
  setLineWidth(w:number) {
    if (this._lw===w) return
    this.ctx.lineWidth=w
    this._lw=w
  }
  setLineCap(cap:CanvasLineCap) {
    if (this._lc===cap) return
    this.ctx.lineCap=cap
    this._lc=cap
  }
  setTextAlign(align:CanvasTextAlign) {
    if (this._ta===align) return
    this.ctx.textAlign=align
    this._ta=align
  }
  setAlpha(alpha:number) {
    if (this._alpha===alpha) return
    this.ctx.globalAlpha=alpha
    this._alpha=alpha
  }
  box(x:number,y:number,w:number,h:number,r:number,color:Pen,stroke?:string) {
    if (!brush.can_box(fixed(w),fixed(h))) return
    const c=this.ctx,radius=brush.clamp_radius(fixed(r))/1000
    if (radius<=0 && !stroke && c.fillRect) {
      this.setFill(color); c.fillRect(x,y,w,h)
      return
    }
    c.beginPath(); c.roundRect(x,y,w,h,radius)
    this.setFill(color); c.fill()
    if (stroke) { this.setStroke(stroke); this.setLineWidth(.8); c.stroke() }
  }
  line(x:number,y:number,x2:number,y2:number,color:string,stroke=1) {
    const c=this.ctx
    c.beginPath(); c.moveTo(x,y); c.lineTo(x2,y2)
    this.setStroke(color); this.setLineWidth(stroke); this.setLineCap('round'); c.stroke()
  }
  label(value:string,x:number,y:number,size:number,weight:number,ink:string,align:CanvasTextAlign='left',maxWidth=2000,font?:string) {
    const width=fixed(maxWidth)
    if (!brush.can_label(value.length,width)) return
    this.text.push(value)
    const c=this.ctx,spec=this.setFont(font ?? weight+' '+size+'px Inter, sans-serif')
    this.setTextAlign(align); this.setFill(ink)
    const line=brush.should_trim(fixed(measure(c,spec,value)),width) ? fit(c,spec,value,width) : value
    c.fillText(line,x,y,maxWidth)
  }
  wrap(value:string,x:number,y:number,w:number,size:number,weight:number,color:string,maxLines=3) {
    const spec=this.setFont(weight+' '+size+'px Inter, sans-serif')
    fit(this.ctx,spec,value,fixed(w),(line,row)=>this.label(line,x,y+row*(size+5),size,weight,color,'center',w),maxLines)
  }
  image(img:CanvasImageSource,x:number,y:number,w:number,h:number,r=0) {
    const c=this.ctx
    this.save(); c.beginPath(); c.roundRect(x,y,w,h,r); c.clip(); c.drawImage(img,x,y,w,h); this.restore()
  }
  hit(label:string,x:number,y:number,width:number,height:number,perform:()=>void,action?:string) {
    this.controls.push({label,x,y,width,height,perform,action})
  }
  target(point:Point):Hit|undefined { return resolve(brush.target,this.controls,point) }
  inspect():Inspection { return {text:[...new Set(this.text)],controls:resolve(brush.project,this.controls,this.m)} }
}

export function wallpaper(m:Display,apple:boolean) {
  const canvas=document.createElement('canvas'),p=new Paint(canvas,m),c=p.ctx,previous=backdrop
  c.scale(m.width/420,m.height/900)
  backdrop=c
  try { brush.landscape(apple) } finally { backdrop=previous }
  return canvas
}
