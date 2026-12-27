import {oilRefs} from '../runtime/oil-refs.mjs'
import makePaint from '../runtime/wasm/paint.mjs'
import makeSvgPath from '../runtime/wasm/svg-path.mjs'
import {fixed} from './ios-oil'
import type { Control, Display, Inspection, Point } from './types'

export type Rect = { x:number, y:number, width:number, height:number }
export type Hit = Control & { perform:()=>void, action?:string }
export type GlassOptions = {
  style?: 'regular' | 'clear' | 'identity'
  tint?: string
  interactive?: boolean
  pressed?: boolean
}
type RGBA = { r:number, g:number, b:number, a:number }
const namedColors:Record<string,[number,number,number]> = {
  blue:[10,132,255],red:[255,69,58],green:[48,209,88],orange:[255,159,10],
  yellow:[255,214,10],purple:[191,90,242],pink:[255,55,95],teal:[64,200,224],
  indigo:[94,92,230],mint:[102,212,207],cyan:[100,210,255],brown:[172,142,104],
  gray:[142,142,147],grey:[142,142,147],white:[255,255,255],black:[0,0,0],
  accent:[10,132,255],tint:[10,132,255],
}
function clampByte(n:number):number { return Math.max(0,Math.min(255,Math.round(n))) }
function clampAlpha(n:number):number { return Math.max(0,Math.min(1,n)) }
function rgbaStr(r:number,g:number,b:number,a:number):string {
  return `rgba(${clampByte(r)},${clampByte(g)},${clampByte(b)},${Number(clampAlpha(a).toFixed(3))})`
}
const svgPath=makeSvgPath({})
const pathCells=new Float64Array(svgPath.cells.buffer,svgPath.cells.byteOffset,svgPath.cells.length)
function exactCssAlpha(s:string):number|undefined {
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
  return clampAlpha(percent?value/100:value)
}
export function parseCssColor(input?:string):RGBA|undefined {
  if (typeof input!=='string') return
  const s=input.trim().toLowerCase()
  if (!s || s==='none' || s==='transparent') return
  const named=namedColors[s]
  if (named) return {r:named[0],g:named[1],b:named[2],a:1}
  if (!svgPath.color_valid(s)) return
  const packed=svgPath.parse_css_color(s)
  return {
    r:svgPath.color_r(packed),
    g:svgPath.color_g(packed),
    b:svgPath.color_b(packed),
    a:exactCssAlpha(s) ?? svgPath.color_alpha(packed),
  }
}
function layerPath(d:string):Path2D {
  const path=new Path2D()
  if (typeof path.moveTo!=='function'||typeof path.lineTo!=='function'||
      typeof path.bezierCurveTo!=='function'||typeof path.closePath!=='function') return new Path2D(d)
  const count=svgPath.parse_svg_path(d)
  if (pathCells[16]!==0) return new Path2D(d)
  for (let i=0;i<count;i++) {
    const base=64+i*7,op=pathCells[base],x1=pathCells[base+1],y1=pathCells[base+2]
    if (op===0) path.moveTo(x1,y1)
    else if (op===1) path.lineTo(x1,y1)
    else if (op===2) path.bezierCurveTo(x1,y1,pathCells[base+3],pathCells[base+4],pathCells[base+5],pathCells[base+6])
    else if (op===3) path.closePath()
  }
  return path
}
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
    const c=backdrop!,path=layerPath(d),g=c.createLinearGradient(x,y,x2,y2),colors=palette.split(' ')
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

let glassScratch:HTMLCanvasElement|undefined
let glassCtx:CanvasRenderingContext2D|null=null
function scratchSurface(w:number,h:number):{canvas:HTMLCanvasElement,ctx:CanvasRenderingContext2D}|undefined {
  if (typeof document==='undefined'||typeof document.createElement!=='function') return
  if (!glassScratch) {
    glassScratch=document.createElement('canvas')
    glassCtx=glassScratch.getContext?.('2d')??null
  }
  if (!glassCtx) return
  if (glassScratch.width<w) glassScratch.width=Math.max(w,glassScratch.width*2,128)
  if (glassScratch.height<h) glassScratch.height=Math.max(h,glassScratch.height*2,128)
  return {canvas:glassScratch,ctx:glassCtx}
}
// The system draws and hit-tests in logical points. Both screenshots and
// accessibility coordinates are projected onto the exact app pixel grid.
export class Paint {
  ctx:CanvasRenderingContext2D
  controls:Hit[] = []
  text:string[] = []
  private _font:string|undefined
  private _fill:Pen|undefined
  private _stroke:Pen|undefined
  private _lw:number|undefined
  private _lc:CanvasLineCap|undefined
  private _ta:CanvasTextAlign|undefined
  private _alpha:number|undefined
  private _sp=0
  private _sFont:(string|undefined)[]=[]
  private _sFill:(Pen|undefined)[]=[]
  private _sStroke:(Pen|undefined)[]=[]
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
  setStroke(color:Pen) {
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
  // True iOS 26 Liquid Glass: samples the live backdrop behind the rounded
  // surface into a pooled half-res scratch buffer, blurs with saturation
  // boost, layers translucent (regular / clear / tinted) glass + curved top
  // dome sheen + interactive specular bloom + prismatic diagonal rim.
  glass(x:number,y:number,w:number,h:number,r:number,dark:boolean,elevation=1,opts?:GlassOptions) {
    if (!brush.can_box(fixed(w),fixed(h))) return
    if (opts?.style==='identity') return
    const c=this.ctx
    if (!c || typeof c.beginPath!=='function' || typeof c.fill!=='function') return
    const clear=opts?.style==='clear'
    const tint=opts?.tint?parseCssColor(opts.tint):undefined
    const pressed=Boolean(opts?.pressed)
    const radius=Math.min(brush.clamp_radius(fixed(r))/1000,w/2,h/2)
    const scale=this.m?.scale??1
    const trace=(rx:number,ry:number,rw:number,rh:number,rr:number)=>{
      c.beginPath()
      if (typeof c.roundRect==='function') c.roundRect(rx,ry,rw,rh,rr)
      else if (typeof c.rect==='function') c.rect(rx,ry,rw,rh)
    }
    let sampled: {canvas:HTMLCanvasElement,gw:number,gh:number,dx:number,dy:number,dw:number,dh:number}|undefined
    const realCanvas=typeof HTMLCanvasElement!=='undefined' && this.canvas instanceof HTMLCanvasElement &&
      this.canvas.width>0 && this.canvas.height>0 && typeof c.drawImage==='function'
    if (realCanvas) {
      const mW=this.m?.width||1,mH=this.m?.height||1
      const t=typeof c.getTransform==='function'?c.getTransform():{a:(this.m?.px||mW)/mW,b:0,c:0,d:(this.m?.py||mH)/mH,e:0,f:0}
      if (t.a>0 && t.d>0 && t.b===0 && t.c===0) {
        const bleedX=18*t.a,bleedY=18*t.d
        svgPath.matrix_multiply(1,0,0,1,0,0,t.a,t.b,t.c,t.d,t.e,t.f)
        const left=svgPath.matrix_apply_x(x,y),top=svgPath.matrix_apply_y(x,y)
        const right=svgPath.matrix_apply_x(x+w,y+h),bottom=svgPath.matrix_apply_y(x+w,y+h)
        const sx=Math.max(0,Math.floor(left-bleedX))
        const sy=Math.max(0,Math.floor(top-bleedY))
        const sx2=Math.min(this.canvas.width,Math.ceil(right+bleedX))
        const sy2=Math.min(this.canvas.height,Math.ceil(bottom+bleedY))
        const sw=sx2-sx,sh=sy2-sy
        if (sw>0 && sh>0) {
          const gw=Math.max(1,Math.round(sw*.5)),gh=Math.max(1,Math.round(sh*.5))
          const buf=scratchSurface(gw,gh)
          if (buf) {
            buf.ctx.filter='none'
            buf.ctx.clearRect(0,0,gw,gh)
            buf.ctx.drawImage(this.canvas,sx,sy,sw,sh,0,0,gw,gh)
            if (svgPath.matrix_invert(t.a,t.b,t.c,t.d,t.e,t.f)) {
              const dx=svgPath.matrix_apply_x(sx,sy),dy=svgPath.matrix_apply_y(sx,sy)
              const dx2=svgPath.matrix_apply_x(sx+sw,sy+sh),dy2=svgPath.matrix_apply_y(sx+sw,sy+sh)
              sampled={canvas:buf.canvas,gw,gh,dx,dy,dw:dx2-dx,dh:dy2-dy}
            } else {
              sampled={canvas:buf.canvas,gw,gh,dx:(sx-t.e)/t.a,dy:(sy-t.f)/t.d,dw:sw/t.a,dh:sh/t.d}
            }
          }
        }
      }
    }
    if (elevation>0) {
      this.save()
      const high=elevation>=1.5
      c.shadowBlur=(high?42:18*elevation)*scale
      c.shadowOffsetY=(high?18:7*elevation)*scale
      c.shadowColor=dark?(high?'rgba(0,0,0,0.44)':'rgba(0,0,0,0.28)'):(high?'rgba(0,0,0,0.16)':'rgba(0,0,0,0.10)')
      trace(x,y,w,h,radius)
      this.setFill(clear?(dark?'rgba(24,24,28,0.12)':'rgba(255,255,255,0.18)'):(dark?'rgba(24,24,28,0.24)':'rgba(255,255,255,0.34)'))
      c.fill()
      this.restore()
    }
    if (sampled && typeof c.clip==='function') {
      this.save()
      trace(x,y,w,h,radius); c.clip()
      c.filter=clear
        ?'blur(8px) saturate(155%) brightness(1.08)'
        :(dark?'blur(14px) saturate(185%) brightness(1.06)':'blur(14px) saturate(185%) brightness(1.04)')
      c.drawImage(sampled.canvas,0,0,sampled.gw,sampled.gh,sampled.dx,sampled.dy,sampled.dw,sampled.dh)
      c.filter='none'
      this.restore()
    }
    const fillGrad=c.createLinearGradient?.(x,y,x+w*.18,y+h)
    if (fillGrad) {
      if (clear) {
        if (dark) {
          fillGrad.addColorStop(0,'rgba(44,44,50,0.16)')
          fillGrad.addColorStop(.5,'rgba(34,34,40,0.14)')
          fillGrad.addColorStop(1,'rgba(26,26,32,0.12)')
        } else {
          fillGrad.addColorStop(0,'rgba(255,255,255,0.26)')
          fillGrad.addColorStop(.5,'rgba(250,250,255,0.22)')
          fillGrad.addColorStop(1,'rgba(244,246,252,0.18)')
        }
      } else if (dark) {
        fillGrad.addColorStop(0,'rgba(44,44,48,0.62)')
        fillGrad.addColorStop(.5,'rgba(34,34,38,0.58)')
        fillGrad.addColorStop(1,'rgba(26,26,30,0.56)')
      } else {
        fillGrad.addColorStop(0,'rgba(255,255,255,0.72)')
        fillGrad.addColorStop(.5,'rgba(250,250,253,0.68)')
        fillGrad.addColorStop(1,'rgba(244,244,248,0.64)')
      }
    }
    trace(x,y,w,h,radius)
    const fallbackFill=clear
      ?(dark?'rgba(34,34,40,0.14)':'rgba(250,250,255,0.22)')
      :(dark?'rgba(34,34,38,0.60)':'rgba(250,250,253,0.68)')
    this.setFill(fillGrad||fallbackFill)
    c.fill()
    if (tint) {
      const topA=(clear?.28:.36)*tint.a,midA=(clear?.22:.31)*tint.a,botA=(clear?.18:.26)*tint.a
      const tintGrad=c.createLinearGradient?.(x,y,x+w*.12,y+h)
      if (tintGrad) {
        tintGrad.addColorStop(0,rgbaStr(tint.r,tint.g,tint.b,topA))
        tintGrad.addColorStop(.5,rgbaStr(tint.r,tint.g,tint.b,midA))
        tintGrad.addColorStop(1,rgbaStr(tint.r,tint.g,tint.b,botA))
      }
      trace(x,y,w,h,radius)
      this.setFill(tintGrad||rgbaStr(tint.r,tint.g,tint.b,midA))
      c.fill()
    }
    const baseSheen=clear?(dark?.20:.52):(dark?.09:.42)
    const sheenAlpha=clampAlpha(baseSheen+(pressed?.14:0))
    const sheen=c.createLinearGradient?.(x,y,x,y+Math.min(h,h*(pressed?.56:.42)))
    if (sheen) {
      sheen.addColorStop(0,rgbaStr(255,255,255,sheenAlpha))
      if (pressed) sheen.addColorStop(.45,rgbaStr(255,255,255,clampAlpha(sheenAlpha*.45)))
      sheen.addColorStop(1,'rgba(255,255,255,0)')
      trace(x,y,w,h,radius)
      this.setFill(sheen)
      c.fill()
    }
    if (pressed) {
      const bloomR=Math.max(w,h)*.65
      const bloom=typeof c.createRadialGradient==='function'
        ?c.createRadialGradient(x+w*.5,y+h*.36,0,x+w*.5,y+h*.36,bloomR)
        :c.createLinearGradient?.(x,y,x,y+h)
      const br=tint?Math.round(tint.r+(255-tint.r)*.65):255
      const bg=tint?Math.round(tint.g+(255-tint.g)*.65):255
      const bb=tint?Math.round(tint.b+(255-tint.b)*.65):255
      if (bloom) {
        bloom.addColorStop(0,rgbaStr(br,bg,bb,dark?.22:.26))
        bloom.addColorStop(.55,rgbaStr(br,bg,bb,.14))
        bloom.addColorStop(1,rgbaStr(br,bg,bb,0))
      }
      trace(x,y,w,h,radius)
      this.setFill(bloom||rgbaStr(br,bg,bb,.14))
      c.fill()
    }
    if (typeof c.stroke==='function') {
      if (!dark && !clear && !tint) {
        trace(x,y,w,h,radius)
        this.setStroke('rgba(0,0,0,0.08)'); this.setLineWidth(.6); c.stroke()
      }
      const boost=pressed?.16:0
      const rim=c.createLinearGradient?.(x,y,x+w,y+h)
      if (rim) {
        if (tint) {
          const lr=Math.round(tint.r+(255-tint.r)*.55)
          const lg=Math.round(tint.g+(255-tint.g)*.55)
          const lb=Math.round(tint.b+(255-tint.b)*.55)
          rim.addColorStop(0,rgbaStr(lr,lg,lb,(dark?.72:.88)+boost))
          rim.addColorStop(.48,rgbaStr(tint.r,tint.g,tint.b,(dark?.32:.38)+boost*.75))
          rim.addColorStop(1,rgbaStr(lr,lg,lb,(dark?.48:.56)+boost*.85))
        } else if (clear) {
          if (dark) {
            rim.addColorStop(0,rgbaStr(255,255,255,.58+boost))
            rim.addColorStop(.46,rgbaStr(210,232,255,.22+boost*.5))
            rim.addColorStop(1,rgbaStr(255,255,255,.38+boost*.75))
          } else {
            rim.addColorStop(0,rgbaStr(255,255,255,.98))
            rim.addColorStop(.48,rgbaStr(220,236,255,.54+boost*.5))
            rim.addColorStop(1,rgbaStr(255,255,255,.64+boost*.75))
          }
        } else if (dark) {
          rim.addColorStop(0,rgbaStr(255,255,255,.36+boost))
          rim.addColorStop(.45,rgbaStr(255,255,255,.08+boost*.5))
          rim.addColorStop(1,rgbaStr(255,255,255,.20+boost*.75))
        } else {
          rim.addColorStop(0,rgbaStr(255,255,255,.92+boost))
          rim.addColorStop(.48,rgbaStr(255,255,255,.38+boost))
          rim.addColorStop(1,'rgba(0,0,0,0.08)')
        }
      }
      if (w>1 && h>1) {
        trace(x+.5,y+.5,w-1,h-1,Math.max(0,radius-.5))
        const fallbackStroke=tint
          ?rgbaStr(Math.round(tint.r+(255-tint.r)*.5),Math.round(tint.g+(255-tint.g)*.5),Math.round(tint.b+(255-tint.b)*.5),.65+boost)
          :(clear?'rgba(255,255,255,0.55)':(dark?'rgba(255,255,255,0.22)':'rgba(0,0,0,0.08)'))
        this.setStroke(rim||fallbackStroke)
        this.setLineWidth(clear||tint?1.1:1); c.stroke()
      }
    }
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
