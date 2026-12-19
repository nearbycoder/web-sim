import { recordScope, fullWord, doubleBits } from './oil.mjs'
import makeGraphics from '../wasm/graphics.mjs'
import makeUIKit from '../wasm/uikit.mjs'
import { encode } from 'fast-png'
import {
  createCGImage,
  decodePixels,
  imageFromData,
  imagePixelDimensions,
  imageRepresentation,
  tintImage,
} from './image-codecs.mjs'

// Oil decodes the RGB bytes and locates the untouched decimal suffix.
// Only conversion to and from a host IEEE double happens on this side.
function channels(value,packed) {
  const alpha=packed>>>24
  return [packed&255,(packed>>>8)&255,(packed>>>16)&255,
    alpha<2?1-alpha:Number(value.slice(alpha,-1))]
}
export const rgba=(value='')=>Array.isArray(value)?[value[0]??0,value[1]??0,value[2]??0,value[3]??1]:channels(typeof value==='string'?value:'',traits.decode_color(typeof value==='string'?value:''))
const css=color=>'rgba('+color.join(',')+')'
const {host,refs,pin,get}=recordScope(()=>request.g)
export const traits=makeUIKit({
  named_color(selector) {
    const {g}=request
    const ref=g.sharedObject('UIColor.'+selector),record=g.objects.get(ref)
    // A retained UIColor resolves against the receiving guest's live style.
    if(!('value' in record)||record.value===undefined)
      Object.defineProperty(record,'value',{get:()=>traits.color(selector,g.options.dark)})
    reply(ref)
  },
  cg_color:()=>reply(request.g.object('CGColor',request.value)),
  color_register:host.reg,reply_color:reply,
  store_component:(p,lo,hi)=>request.g.put(p,fullWord(lo,hi)),
  decimal_alpha:offset=>doubleBits(Number(request.value.slice(offset,-1))),
  context_color(stroke,packed) {
    const {ctx,value}=request
    if(ctx)ctx[stroke?'stroke':'fill']=channels(value,packed)
  },
  alpha_bits:()=>request.g.reg('D0'),
  adjusted_color(rgb,alpha) {
    const {g,obj}=request,a=alpha===2?g.double(0):alpha
    const parent=g.objects.get(obj)
    const desc=parent&&Object.getOwnPropertyDescriptor(parent,'value')
    if(desc?.get) {
      const ref=g.object('UIColor')
      Object.defineProperty(g.objects.get(ref),'value',{
        configurable:true,enumerable:true,
        get:()=>{const c=rgba(parent.value);c[3]=a;return css(c)}
      })
      return reply(ref)
    }
    const color=channels('',rgb)
    color[3]=a
    reply(g.object('UIColor',css(color)))
  },
})

// Oil's fixed-point ABI preserves six decimal places for coordinates
// and opacity. Non-finite guest doubles become an out-of-range sentinel.
const payload=1024,output=262144
let job,decoder
function canvasString(start,count) {
  decoder??=new TextDecoder('utf-16le',{ignoreBOM:true})
  return decoder.decode(graphics.bytes.subarray(payload*8+2*start,payload*8+2*(start+count)))
}

// A draw block can enter another renderer. Keep the current receiver on
// the JS call stack, with no partially rendered output in the workspace.
let request
function withGuest(g,obj,value,action,...args) {
  const previous=request,mark=refs.length
  request={g,obj,value,ctx:g.graphics}
  try {return action(...args)===false?false:request.result}
  finally {request=previous;refs.length=mark}
}
function reply(ref) {request.result=request.g.ret(ref)}
const graphics=makeGraphics({
  ...host,
  receiver_value:()=>pin(request.value),current_context:()=>pin(request.ctx),
  argument_object:()=>pin(request.g.objects.get(request.g.x(2))),
  assign_value:i=>{request.g.objects.get(request.obj).value=get(i)},
  reply,reply_self:()=>reply(request.obj),
  double_result:(i,v)=>request.g.double(i,get(v)),
  reply_scalar:(i,value)=>request.g.double(i,value/1e6),
  stored_double:slot=>pin(doubles[slot-payload]),
  decimal:(value,scale)=>pin(value/scale),
  rgba:i=>pin(rgba(get(i))),decode_image:i=>pin(imageFromData(get(i))),
  draw_block(i,object) {
    const {g}=request,previous=g.graphics,block=g.x(2)
    const ctx=get(i)
    ensureContextState(ctx)
    const rec=g.objects.get(object)
    if(rec?.name==='UIGraphicsPDFRendererContext')ctx._isPDF=true
    g.graphics=ctx
    if(rec)rec.value=ctx
    try {g.call(g.ptr(block+16),{0:block,1:object,21:0})}
    finally {g.graphics=previous}
  },
  replay_pages:(renderer,pages,pdf)=>pin(replay(get(renderer),pdf?get(pages):[get(pages)[0]],pdf)),
  select_command:op=>{job.op=get(op)},
  canvas_path() {
    job.ctx.fillStyle=job.ctx.strokeStyle=css(job.op.color)
    job.ctx.beginPath()
  },
  canvas_rect:radius=>job.ctx.roundRect(...job.op.rect,radius/1e6),
  canvas_move:(x,y)=>job.ctx.moveTo(x/1e6,y/1e6),
  canvas_line:(x,y)=>job.ctx.lineTo(x/1e6,y/1e6),
  canvas_fill:()=>job.ctx.fill(),
  canvas_stroke(width) {
    job.ctx.lineWidth=width/1e6
    job.ctx.stroke()
  },
  canvas_gradient:()=>{job.gradient=job.ctx.createLinearGradient(...job.op.line)},
  canvas_stop:(i,offset)=>job.gradient.addColorStop(offset/1e9,css(job.op.gradient[i].color)),
  canvas_shade() {
    const {x=0,y=0,width,height}=job.renderer
    job.ctx.fillStyle=job.gradient
    job.ctx.fillRect(x,y,width,height)
  },
  canvas_font(size) {
    job.ctx.fillStyle=css(job.op.color)
    job.ctx.font=size/1e6+'px '+(job.op.family==='monospace'?'monospace':'sans-serif')
    job.ctx.textBaseline='top'
  },
  canvas_measure:(start,count)=>{
    const n=Math.round(job.ctx.measureText(canvasString(start,count)).width*1e6)
    return Number.isSafeInteger(n)?n:Number.MAX_SAFE_INTEGER
  },
  canvas_text:(start,count,x,y)=>job.ctx.fillText(canvasString(start,count),x/1e6,y/1e6),
})
const doubles=new Float64Array(graphics.bytes.buffer,graphics.bytes.byteOffset+payload*8,8192*3)

// --- Affine transforms, CGContext state & Bezier path geometry ---

const IDENTITY_CTM=[1,0,0,1,0,0]
const KAPPA=0.5522847498307936

function cloneCTM(m) {return [m[0],m[1],m[2],m[3],m[4],m[5]]}
function isIdentityCTM(m) {
  return !m||(m[0]===1&&m[1]===0&&m[2]===0&&m[3]===1&&m[4]===0&&m[5]===0)
}
// CoreGraphics concat: C' = T * C (applies T in user space, then C).
function concatCTM(c,t) {
  return [
    c[0]*t[0]+c[2]*t[1],
    c[1]*t[0]+c[3]*t[1],
    c[0]*t[2]+c[2]*t[3],
    c[1]*t[2]+c[3]*t[3],
    c[0]*t[4]+c[2]*t[5]+c[4],
    c[1]*t[4]+c[3]*t[5]+c[5],
  ]
}
function invertCTM(m) {
  const det=m[0]*m[3]-m[1]*m[2]
  if(!Number.isFinite(det)||Math.abs(det)<1e-12)return cloneCTM(IDENTITY_CTM)
  const inv=1/det
  return [
    m[3]*inv,-m[1]*inv,-m[2]*inv,m[0]*inv,
    (m[2]*m[5]-m[3]*m[4])*inv,
    (m[1]*m[4]-m[0]*m[5])*inv,
  ]
}
function transformPoint(m,x,y) {
  if(isIdentityCTM(m))return [x,y]
  return [m[0]*x+m[2]*y+m[4],m[1]*x+m[3]*y+m[5]]
}
function isAxisAligned(m) {return !m||(m[1]===0&&m[2]===0)}

function ensureContextState(ctx) {
  if(!ctx)return null
  ctx.pages??=[[]]
  ctx.ops??=0
  ctx.fill??=[0,0,0,1]
  ctx.stroke??=[0,0,0,1]
  ctx.ctm??=cloneCTM(IDENTITY_CTM)
  ctx.clipRects??=[]
  ctx.clipPaths??=[]
  ctx.lineWidth??=1
  ctx.lineCap??=0
  ctx.lineJoin??=0
  ctx.miterLimit??=10
  ctx.alpha??=1
  ctx.shadow??=null
  ctx.blendMode??=0
  ctx.allowsAntialiasing??=true
  ctx.shouldAntialias??=true
  ctx.path??=[]
  ctx.gstateStack??=[]
  return ctx
}

function saveGState(ctx) {
  ensureContextState(ctx)
  ctx.gstateStack.push({
    ctm:cloneCTM(ctx.ctm),
    clipRects:ctx.clipRects.map(r=>[...r]),
    clipPaths:ctx.clipPaths.map(p=>({polygons:p.polygons,fillRule:p.fillRule})),
    fill:[...ctx.fill],
    stroke:[...ctx.stroke],
    lineWidth:ctx.lineWidth,
    lineCap:ctx.lineCap,
    lineJoin:ctx.lineJoin,
    miterLimit:ctx.miterLimit,
    alpha:ctx.alpha,
    shadow:ctx.shadow?{...ctx.shadow,color:[...ctx.shadow.color]}:null,
    blendMode:ctx.blendMode,
    allowsAntialiasing:ctx.allowsAntialiasing,
    shouldAntialias:ctx.shouldAntialias,
  })
}

function restoreGState(ctx) {
  ensureContextState(ctx)
  const saved=ctx.gstateStack.pop()
  if(!saved)return
  Object.assign(ctx,saved)
}

function pushCommand(ctx,op) {
  ensureContextState(ctx)
  if(!ctx.pages.length)ctx.pages.push([])
  const cost=op.segments?Math.max(1,op.segments.length):1
  ctx.ops=graphics.command_count(ctx.ops,cost)
  ctx.pages.at(-1).push(op)
}

function stateSnapshot(ctx) {
  ensureContextState(ctx)
  const snap={}
  if(!isIdentityCTM(ctx.ctm))snap.ctm=cloneCTM(ctx.ctm)
  if(ctx.clipRects.length)snap.clipRects=ctx.clipRects.map(r=>[...r])
  if(ctx.clipPaths.length)snap.clipPaths=ctx.clipPaths.map(p=>({polygons:p.polygons,fillRule:p.fillRule}))
  if(ctx.alpha!==1)snap.alpha=ctx.alpha
  if(ctx.shadow)snap.shadow={...ctx.shadow,color:[...ctx.shadow.color]}
  if(ctx.lineCap)snap.lineCap=ctx.lineCap
  if(ctx.lineJoin)snap.lineJoin=ctx.lineJoin
  return snap
}

function appendRectSegments(segs,x,y,w,h) {
  if(w<0){x+=w;w=-w}
  if(h<0){y+=h;h=-h}
  segs.push(['M',x,y],['L',x+w,y],['L',x+w,y+h],['L',x,y+h],['Z'])
}

function appendRoundedRectSegments(segs,x,y,w,h,rx,ry=rx) {
  if(w<0){x+=w;w=-w}
  if(h<0){y+=h;h=-h}
  const rX=Math.max(0,Math.min(rx||0,w/2)),rY=Math.max(0,Math.min(ry||0,h/2))
  if(rX<=0||rY<=0){appendRectSegments(segs,x,y,w,h);return}
  const kx=rX*KAPPA,ky=rY*KAPPA
  segs.push(
    ['M',x+rX,y],
    ['L',x+w-rX,y],
    ['C',x+w-rX+kx,y,x+w,y+rY-ky,x+w,y+rY],
    ['L',x+w,y+h-rY],
    ['C',x+w,y+h-rY+ky,x+w-rX+kx,y+h,x+w-rX,y+h],
    ['L',x+rX,y+h],
    ['C',x+rX-kx,y+h,x,y+h-rY+ky,x,y+h-rY],
    ['L',x,y+rY],
    ['C',x,y+rY-ky,x+rX-kx,y,x+rX,y],
    ['Z'],
  )
}

function appendEllipseSegments(segs,x,y,w,h) {
  if(w<0){x+=w;w=-w}
  if(h<0){y+=h;h=-h}
  const cx=x+w/2,cy=y+h/2,rx=w/2,ry=h/2
  const kx=rx*KAPPA,ky=ry*KAPPA
  segs.push(
    ['M',cx+rx,cy],
    ['C',cx+rx,cy+ky,cx+kx,cy+ry,cx,cy+ry],
    ['C',cx-kx,cy+ry,cx-rx,cy+ky,cx-rx,cy],
    ['C',cx-rx,cy-ky,cx-kx,cy-ry,cx,cy-ry],
    ['C',cx+kx,cy-ry,cx+rx,cy-ky,cx+rx,cy],
    ['Z'],
  )
}

function appendArcSegments(segs,cx,cy,r,startAngle,endAngle,clockwise) {
  if(r<=0)return
  let sweep=endAngle-startAngle
  if(clockwise) {
    if(sweep>=0)sweep-=Math.PI*2*(Math.floor(sweep/(Math.PI*2))+1)
    if(sweep<-Math.PI*2)sweep=-Math.PI*2
  } else {
    if(sweep<=0)sweep+=Math.PI*2*(Math.floor(-sweep/(Math.PI*2))+1)
    if(sweep>Math.PI*2)sweep=Math.PI*2
  }
  const steps=Math.max(1,Math.ceil(Math.abs(sweep)/(Math.PI/2)))
  const delta=sweep/steps
  const k=(4/3)*Math.tan(delta/4)
  const sx=cx+r*Math.cos(startAngle),sy=cy+r*Math.sin(startAngle)
  segs.push([segs.length?'L':'M',sx,sy])
  for(let i=0;i<steps;i++) {
    const a1=startAngle+i*delta,a2=a1+delta
    const c1=Math.cos(a1),s1=Math.sin(a1),c2=Math.cos(a2),s2=Math.sin(a2)
    segs.push([
      'C',
      cx+r*(c1-k*s1),cy+r*(s1+k*c1),
      cx+r*(c2+k*s2),cy+r*(s2-k*c2),
      cx+r*c2,cy+r*s2,
    ])
  }
}

function pathToSegments(pathObj) {
  if(!pathObj)return []
  if(pathObj.segments?.length)return pathObj.segments.map(s=>[...s])
  const segs=[]
  if(pathObj.oval)appendEllipseSegments(segs,...pathObj.oval)
  else if(pathObj.rect) {
    const [x,y,w,h]=pathObj.rect
    if(pathObj.radius>0)appendRoundedRectSegments(segs,x,y,w,h,pathObj.radius,pathObj.radiusY??pathObj.radius)
    else appendRectSegments(segs,x,y,w,h)
  }
  if(pathObj.points?.length) {
    for(const [move,x,y] of pathObj.points)segs.push([move?'M':'L',x,y])
    if(pathObj.closed)segs.push(['Z'])
  }
  return segs
}

function pathBounds(segs) {
  let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity
  const add=(x,y)=>{
    if(x<minX)minX=x;if(x>maxX)maxX=x
    if(y<minY)minY=y;if(y>maxY)maxY=y
  }
  for(const s of segs) {
    if(s[0]==='M'||s[0]==='L')add(s[1],s[2])
    else if(s[0]==='Q'){add(s[1],s[2]);add(s[3],s[4])}
    else if(s[0]==='C'){add(s[1],s[2]);add(s[3],s[4]);add(s[5],s[6])}
  }
  if(!Number.isFinite(minX))return [0,0,0,0]
  return [minX,minY,maxX-minX,maxY-minY]
}

function flattenSegments(segs,ctm) {
  const polys=[]
  let cur=null,cx=0,cy=0,sx=0,sy=0
  const pushPt=(x,y)=>{
    const [tx,ty]=transformPoint(ctm,x,y)
    cur.points.push([tx,ty])
  }
  for(const s of segs) {
    const k=s[0]
    if(k==='M') {
      cur={points:[],closed:false}
      polys.push(cur)
      cx=sx=s[1];cy=sy=s[2]
      pushPt(cx,cy)
    } else if(k==='L') {
      if(!cur){cur={points:[],closed:false};polys.push(cur);sx=s[1];sy=s[2]}
      cx=s[1];cy=s[2]
      pushPt(cx,cy)
    } else if(k==='Q') {
      if(!cur){cur={points:[],closed:false};polys.push(cur);pushPt(cx,cy)}
      const [x0,y0,x1,y1,x2,y2]=[cx,cy,s[1],s[2],s[3],s[4]]
      const steps=16
      for(let i=1;i<=steps;i++) {
        const t=i/steps,mt=1-t
        pushPt(mt*mt*x0+2*mt*t*x1+t*t*x2,mt*mt*y0+2*mt*t*y1+t*t*y2)
      }
      cx=x2;cy=y2
    } else if(k==='C') {
      if(!cur){cur={points:[],closed:false};polys.push(cur);pushPt(cx,cy)}
      const [x0,y0,x1,y1,x2,y2,x3,y3]=[cx,cy,s[1],s[2],s[3],s[4],s[5],s[6]]
      const steps=20
      for(let i=1;i<=steps;i++) {
        const t=i/steps,mt=1-t,mt2=mt*mt,t2=t*t
        pushPt(
          mt2*mt*x0+3*mt2*t*x1+3*mt*t2*x2+t2*t*x3,
          mt2*mt*y0+3*mt2*t*y1+3*mt*t2*y2+t2*t*y3,
        )
      }
      cx=x3;cy=y3
    } else if(k==='Z') {
      if(cur){cur.closed=true;cx=sx;cy=sy}
    }
  }
  return polys.filter(p=>p.points.length>0)
}

// --- Extended Software Rasterizer ---

function hasExtendedOps(pages,canvas=false) {
  for(const page of pages) {
    if(!page)continue
    for(const op of page) {
      if(!op)continue
      if(op.extended||op.ctm||op.clipRects?.length||op.clipPaths?.length||
        op.radial||op.shadow||op.alpha!==undefined||op.segments||
        op.fillRule||op.drawImage||op.clearRect||op.oval||(!canvas&&op.radius>0&&op.rect)) {
        return true
      }
    }
  }
  return false
}

function pointInPolygons(px,py,polys,evenOdd) {
  let winding=0
  for(const poly of polys) {
    const pts=poly.points,n=pts.length
    if(n<2)continue
    for(let i=0;i<n;i++) {
      const [x1,y1]=pts[i],[x2,y2]=pts[(i+1)%n]
      if(y1<=py) {
        if(y2>py&&(x2-x1)*(py-y1)-(px-x1)*(y2-y1)>0)winding++
      } else {
        if(y2<=py&&(x2-x1)*(py-y1)-(px-x1)*(y2-y1)<0)winding--
      }
    }
  }
  return evenOdd?(winding&1)!==0:winding!==0
}

function buildClipTest(op,ox,oy,scale,width,height) {
  let minX=0,minY=0,maxX=width,maxY=height
  if(op.clipRects?.length) {
    for(const [rx,ry,rw,rh] of op.clipRects) {
      const x0=Math.max(0,Math.round((rx-ox)*scale))
      const y0=Math.max(0,Math.round((ry-oy)*scale))
      const x1=Math.min(width,Math.round((rx+rw-ox)*scale))
      const y1=Math.min(height,Math.round((ry+rh-oy)*scale))
      if(x0>minX)minX=x0;if(y0>minY)minY=y0
      if(x1<maxX)maxX=x1;if(y1<maxY)maxY=y1
    }
  }
  const clipPaths=op.clipPaths?.length?op.clipPaths:null
  const test=(px,py)=>{
    if(px<minX||px>=maxX||py<minY||py>=maxY)return false
    if(clipPaths) {
      const ux=(px+0.5)/scale+ox,uy=(py+0.5)/scale+oy
      for(const cp of clipPaths) {
        if(!pointInPolygons(ux,uy,cp.polygons,cp.fillRule==='evenodd'))return false
      }
    }
    return true
  }
  return {minX,minY,maxX,maxY,test}
}

function blendPixel(buf,idx,r,g,b,a) {
  if(a<=0)return
  if(a>=1) {
    buf[idx]=r&255;buf[idx+1]=g&255;buf[idx+2]=b&255;buf[idx+3]=255
    return
  }
  const over=a*255
  const under=buf[idx+3]*(1-a)
  const alpha=over+under
  if(alpha<=0)return
  buf[idx]=Math.round((r*over+buf[idx]*under)/alpha)
  buf[idx+1]=Math.round((g*over+buf[idx+1]*under)/alpha)
  buf[idx+2]=Math.round((b*over+buf[idx+2]*under)/alpha)
  buf[idx+3]=Math.round(alpha)
}

function interpolateStops(stops,t) {
  if(!stops?.length)return [0,0,0,0]
  if(t<=stops[0].offset)return stops[0].color
  const last=stops.at(-1)
  if(t>=last.offset)return last.color
  for(let i=0;i<stops.length-1;i++) {
    const a=stops[i],b=stops[i+1]
    if(t>=a.offset&&t<=b.offset) {
      const span=b.offset-a.offset
      const f=span>0?(t-a.offset)/span:1
      return [
        Math.round(a.color[0]*(1-f)+b.color[0]*f),
        Math.round(a.color[1]*(1-f)+b.color[1]*f),
        Math.round(a.color[2]*(1-f)+b.color[2]*f),
        a.color[3]*(1-f)+b.color[3]*f,
      ]
    }
  }
  return last.color
}

function fillPolygons(buf,width,height,polys,color,evenOdd,clip,ox,oy,scale) {
  let bMinX=Infinity,bMinY=Infinity,bMaxX=-Infinity,bMaxY=-Infinity
  for(const p of polys) {
    for(const [x,y] of p.points) {
      const px=(x-ox)*scale,py=(y-oy)*scale
      if(px<bMinX)bMinX=px;if(px>bMaxX)bMaxX=px
      if(py<bMinY)bMinY=py;if(py>bMaxY)bMaxY=py
    }
  }
  const x0=Math.max(clip.minX,Math.floor(bMinX))
  const y0=Math.max(clip.minY,Math.floor(bMinY))
  const x1=Math.min(clip.maxX,Math.ceil(bMaxX))
  const y1=Math.min(clip.maxY,Math.ceil(bMaxY))
  const [r,g,b,a]=color
  for(let py=y0;py<y1;py++) {
    const uy=(py+0.5)/scale+oy
    for(let px=x0;px<x1;px++) {
      if(!clip.test(px,py))continue
      const ux=(px+0.5)/scale+ox
      if(pointInPolygons(ux,uy,polys,evenOdd)) {
        blendPixel(buf,(py*width+px)*4,r,g,b,a)
      }
    }
  }
}

function strokePolygons(buf,width,height,polys,color,lineWidth,clip,ox,oy,scale) {
  const half=Math.max(0.5,lineWidth*scale/2)
  const r2=half*half
  const [r,g,b,a]=color
  // Stamp coverage mask per op so overlapping segments don't double-blend translucent strokes.
  const hit=new Uint8Array(width*height)
  for(const poly of polys) {
    const pts=poly.points,n=pts.length
    if(n<2)continue
    const segCount=poly.closed?n:n-1
    for(let i=0;i<segCount;i++) {
      const [ax,ay]=pts[i],[bx,by]=pts[(i+1)%n]
      const x0=(ax-ox)*scale,y0=(ay-oy)*scale
      const x1=(bx-ox)*scale,y1=(by-oy)*scale
      const minX=Math.max(clip.minX,Math.floor(Math.min(x0,x1)-half-1))
      const maxX=Math.min(clip.maxX,Math.ceil(Math.max(x0,x1)+half+1))
      const minY=Math.max(clip.minY,Math.floor(Math.min(y0,y1)-half-1))
      const maxY=Math.min(clip.maxY,Math.ceil(Math.max(y0,y1)+half+1))
      const dx=x1-x0,dy=y1-y0,len2=dx*dx+dy*dy
      for(let py=minY;py<maxY;py++) {
        const cy=py+0.5
        for(let px=minX;px<maxX;px++) {
          const idx=py*width+px
          if(hit[idx]||!clip.test(px,py))continue
          const cx=px+0.5
          let t=len2>0?((cx-x0)*dx+(cy-y0)*dy)/len2:0
          t=t<0?0:t>1?1:t
          const ex=cx-(x0+t*dx),ey=cy-(y0+t*dy)
          if(ex*ex+ey*ey<=r2)hit[idx]=1
        }
      }
    }
  }
  for(let py=clip.minY;py<clip.maxY;py++) {
    for(let px=clip.minX;px<clip.maxX;px++) {
      if(hit[py*width+px])blendPixel(buf,(py*width+px)*4,r,g,b,a)
    }
  }
}

function renderShadow(buf,width,height,polys,evenOdd,shadow,clip,ox,oy,scale) {
  if(!shadow||!polys.length)return
  const [sr,sg,sb,sa]=shadow.color
  if(sa<=0)return
  const mask=new Float32Array(width*height)
  const dx=shadow.offsetX||0,dy=shadow.offsetY||0
  const shifted=polys.map(p=>({closed:p.closed,points:p.points.map(([x,y])=>[x+dx,y+dy])}))
  for(let py=0;py<height;py++) {
    const uy=(py+0.5)/scale+oy
    for(let px=0;px<width;px++) {
      const ux=(px+0.5)/scale+ox
      if(pointInPolygons(ux,uy,shifted,evenOdd))mask[py*width+px]=1
    }
  }
  const radius=Math.min(24,Math.max(0,Math.round((shadow.blur||0)*scale/2)))
  let finalMask=mask
  if(radius>0) {
    const tmp=new Float32Array(width*height)
    const blurred=new Float32Array(width*height)
    const k=2*radius+1
    for(let y=0;y<height;y++) {
      for(let x=0;x<width;x++) {
        let sum=0
        for(let i=-radius;i<=radius;i++) {
          const sx=Math.max(0,Math.min(width-1,x+i))
          sum+=mask[y*width+sx]
        }
        tmp[y*width+x]=sum/k
      }
    }
    for(let y=0;y<height;y++) {
      for(let x=0;x<width;x++) {
        let sum=0
        for(let i=-radius;i<=radius;i++) {
          const sy=Math.max(0,Math.min(height-1,y+i))
          sum+=tmp[sy*width+x]
        }
        blurred[y*width+x]=sum/k
      }
    }
    finalMask=blurred
  }
  for(let py=clip.minY;py<clip.maxY;py++) {
    for(let px=clip.minX;px<clip.maxX;px++) {
      const m=finalMask[py*width+px]
      if(m>0&&clip.test(px,py))blendPixel(buf,(py*width+px)*4,sr,sg,sb,sa*m)
    }
  }
}

function renderExtendedSoftware(renderer,ops,width,height) {
  const ox=renderer.x||0,oy=renderer.y||0,scale=renderer.scale||1
  const buf=new Uint8Array(width*height*4)
  for(const op of ops) {
    if(!op)continue
    const clip=buildClipTest(op,ox,oy,scale,width,height)
    const globalAlpha=op.alpha??1
    if(op.clearRect) {
      const [rx,ry,rw,rh]=op.clearRect
      const segs=[];appendRectSegments(segs,rx,ry,rw,rh)
      const polys=flattenSegments(segs,op.ctm)
      for(let py=clip.minY;py<clip.maxY;py++) {
        const uy=(py+0.5)/scale+oy
        for(let px=clip.minX;px<clip.maxX;px++) {
          if(!clip.test(px,py))continue
          const ux=(px+0.5)/scale+ox
          if(pointInPolygons(ux,uy,polys,false)) {
            const idx=(py*width+px)*4
            buf[idx]=buf[idx+1]=buf[idx+2]=buf[idx+3]=0
          }
        }
      }
      continue
    }
    if(op.drawImage) {
      const img=op.drawImage,rect=op.rect
      const decoded=decodePixels(img)
      if(decoded&&rect&&rect[2]>0&&rect[3]>0) {
        const inv=invertCTM(op.ctm||IDENTITY_CTM)
        const [rx,ry,rw,rh]=rect
        for(let py=clip.minY;py<clip.maxY;py++) {
          const uy=(py+0.5)/scale+oy
          for(let px=clip.minX;px<clip.maxX;px++) {
            if(!clip.test(px,py))continue
            const [lx,ly]=transformPoint(inv,(px+0.5)/scale+ox,uy)
            const u=(lx-rx)/rw,v=(ly-ry)/rh
            if(u>=0&&u<1&&v>=0&&v<1) {
              const sx=Math.min(decoded.width-1,Math.floor(u*decoded.width))
              const sy=Math.min(decoded.height-1,Math.floor(v*decoded.height))
              const si=(sy*decoded.width+sx)*4
              blendPixel(buf,(py*width+px)*4,decoded.data[si],decoded.data[si+1],decoded.data[si+2],(decoded.data[si+3]/255)*globalAlpha)
            }
          }
        }
      }
      continue
    }
    if(op.gradient&&op.radial) {
      const [x0,y0,r0,x1,y1,r1]=op.radial
      const [tx0,ty0]=transformPoint(op.ctm,x0,y0)
      const [tx1,ty1]=transformPoint(op.ctm,x1,y1)
      const sc=op.ctm?Math.hypot(op.ctm[0],op.ctm[1]):1
      const tr0=r0*sc,tr1=r1*sc
      const dx=tx1-tx0,dy=ty1-ty0,dr=tr1-tr0
      const A=dx*dx+dy*dy-dr*dr
      for(let py=clip.minY;py<clip.maxY;py++) {
        const uy=(py+0.5)/scale+oy
        for(let px=clip.minX;px<clip.maxX;px++) {
          if(!clip.test(px,py))continue
          const ux=(px+0.5)/scale+ox
          let t
          if(Math.abs(dx)<1e-9&&Math.abs(dy)<1e-9) {
            const d=Math.hypot(ux-tx0,uy-ty0)
            t=Math.abs(dr)>1e-9?(d-tr0)/dr:0
          } else {
            const fx=ux-tx0,fy=uy-ty0
            const B=-2*(fx*dx+fy*dy+tr0*dr)
            const C=fx*fx+fy*fy-tr0*tr0
            if(Math.abs(A)<1e-9)t=Math.abs(B)>1e-9?-C/B:0
            else {
              const disc=B*B-4*A*C
              if(disc<0)continue
              const sq=Math.sqrt(disc)
              const t1=(-B+sq)/(2*A),t2=(-B-sq)/(2*A)
              const rAt1=tr0+t1*dr,rAt2=tr0+t2*dr
              t=rAt1>=0&&(rAt2<0||t1>=t2)?t1:t2
            }
          }
          if(!Number.isFinite(t))continue
          const clamped=Math.max(0,Math.min(1,t))
          const [r,g,b,a]=interpolateStops(op.gradient,clamped)
          blendPixel(buf,(py*width+px)*4,r,g,b,a*globalAlpha)
        }
      }
      continue
    }
    if(op.gradient&&op.line) {
      const [x0,y0,x1,y1]=op.line
      const [tx0,ty0]=transformPoint(op.ctm,x0,y0)
      const [tx1,ty1]=transformPoint(op.ctm,x1,y1)
      const dx=tx1-tx0,dy=ty1-ty0,len2=dx*dx+dy*dy
      for(let py=clip.minY;py<clip.maxY;py++) {
        const uy=(py+0.5)/scale+oy
        for(let px=clip.minX;px<clip.maxX;px++) {
          if(!clip.test(px,py))continue
          const ux=(px+0.5)/scale+ox
          const t=len2>0?Math.max(0,Math.min(1,((ux-tx0)*dx+(uy-ty0)*dy)/len2)):0
          const [r,g,b,a]=interpolateStops(op.gradient,t)
          blendPixel(buf,(py*width+px)*4,r,g,b,a*globalAlpha)
        }
      }
      continue
    }
    if(op.text!==undefined)continue
    const segs=pathToSegments(op)
    if(!segs.length)continue
    const polys=flattenSegments(segs,op.ctm)
    const evenOdd=op.fillRule==='evenodd'
    if(op.shadow)renderShadow(buf,width,height,polys,evenOdd,op.shadow,clip,ox,oy,scale)
    const strokeWidth=op.stroke||0
    const fillCol=op.fillColor||(!strokeWidth?op.color:null)
    const strokeCol=op.strokeColor||(strokeWidth?op.color:null)
    if(fillCol) {
      const c=[fillCol[0],fillCol[1],fillCol[2],(fillCol[3]??1)*globalAlpha]
      fillPolygons(buf,width,height,polys,c,evenOdd,clip,ox,oy,scale)
    }
    if(strokeCol&&strokeWidth>0) {
      const sc=op.ctm?Math.hypot(op.ctm[0],op.ctm[1]):1
      const c=[strokeCol[0],strokeCol[1],strokeCol[2],(strokeCol[3]??1)*globalAlpha]
      strokePolygons(buf,width,height,polys,c,strokeWidth*sc,clip,ox,oy,scale)
    }
  }
  return buf
}

function replay(renderer,pages,pdf) {
  const {x=0,y=0}=renderer,scale=renderer.scale||1
  const canvas=!pdf&&typeof OffscreenCanvas!=='undefined'
  const previous=job,mark=refs.length
  job={renderer,pages}
  try {
    const rendererRef=pin(renderer),dims=graphics.surface_dimensions(rendererRef)
    const width=dims>>>16,height=dims&65535
    if(!pdf&&hasExtendedOps(pages,canvas)) {
      const data=renderExtendedSoftware(renderer,pages[0]||[],width,height)
      return encode({width,height,channels:4,depth:8,data})
    }
    if(canvas) {
      job.ctx=new OffscreenCanvas(width,height).getContext('2d',{willReadFrequently:true})
      job.ctx.scale(scale,scale)
      job.ctx.translate(-x,-y)
    }
    const length=graphics.replay_surface(pdf?2:canvas?1:0,rendererRef,pin(pages),dims)
    if(pdf)return graphics.bytes.slice(output,output+length)
    const pixels=canvas?job.ctx.getImageData(0,0,width,height).data:
      graphics.bytes.subarray(output,output+4*width*height)
    const data=new Uint8Array(pixels.buffer,pixels.byteOffset,pixels.byteLength)
    return encode({width,height,channels:4,depth:8,data})
  } finally {job=previous;refs.length=mark}
}

export const renderPNG=(renderer,commands)=>replay(renderer,[commands],false)
export const renderPDF=(renderer,pages)=>replay(renderer,pages,true)

// --- Extended Objective-C message handlers for UIImage, UIBezierPath, UIGraphics ---

function extendedUIImageMessage(g,obj,selector,value) {
  switch(selector) {
    case 'renderingMode':
      g.ret(value?.renderingMode??0)
      return true
    case 'imageWithRenderingMode:': {
      const mode=g.x(2)
      const next=value&&typeof value==='object'?{...value,renderingMode:mode}:{renderingMode:mode}
      g.ret(g.object('UIImage',next))
      return true
    }
    case 'imageWithTintColor:':
    case 'imageWithTintColor:renderingMode:': {
      const colorObj=g.objects.get(g.x(2))?.value
      const tint=rgba(colorObj)
      const mode=selector==='imageWithTintColor:renderingMode:'?g.x(3):(value?.renderingMode??2)
      const tinted=value?tintImage(value,tint):{tintColor:tint}
      tinted.renderingMode=mode
      g.ret(g.object('UIImage',tinted))
      return true
    }
    case 'resizableImageWithCapInsets:':
    case 'resizableImageWithCapInsets:resizingMode:': {
      const capInsets={top:g.double(0),left:g.double(1),bottom:g.double(2),right:g.double(3)}
      const resizingMode=selector==='resizableImageWithCapInsets:resizingMode:'?g.x(2):0
      const next=value&&typeof value==='object'?{...value,capInsets,resizingMode}:{capInsets,resizingMode}
      g.ret(g.object('UIImage',next))
      return true
    }
    case 'capInsets': {
      const ci=value?.capInsets||{top:0,left:0,bottom:0,right:0}
      g.double(0,ci.top||0);g.double(1,ci.left||0);g.double(2,ci.bottom||0);g.double(3,ci.right||0)
      return true
    }
    case 'resizingMode':
      g.ret(value?.resizingMode??0)
      return true
    case 'imageOrientation':
      g.ret(value?.orientation??0)
      return true
    case 'CGImage': {
      if(!value){g.ret(0);return true}
      g.ret(g.object('CGImage',createCGImage(value)))
      return true
    }
    case 'pngData': {
      const bytes=imageRepresentation(value,true)
      g.ret(bytes?g.object('NSData',bytes):0)
      return true
    }
    case 'jpegDataWithCompressionQuality:': {
      const bytes=imageRepresentation(value,false,g.double(0))
      g.ret(bytes?g.object('NSData',bytes):0)
      return true
    }
    case 'initWithData:scale:':
    case 'imageWithData:':
    case 'imageWithData:scale:': {
      const data=g.objects.get(g.x(2))?.value
      const scale=selector.endsWith('scale:')?(g.double(0)||1):1
      const decoded=imageFromData(data)
      if(!decoded){g.ret(0);return true}
      const img={
        ...decoded,
        pixelWidth:decoded.width,
        pixelHeight:decoded.height,
        width:decoded.width/scale,
        height:decoded.height/scale,
        scale,
      }
      if(selector.startsWith('init')) {
        g.objects.get(obj).value=img
        g.ret(obj)
      } else {
        g.ret(g.object('UIImage',img))
      }
      return true
    }
    case 'initWithCGImage:scale:orientation:':
    case 'imageWithCGImage:':
    case 'imageWithCGImage:scale:orientation:': {
      const cgRec=g.objects.get(g.x(2))
      if(!cgRec||!cgRec.value){g.ret(0);return true}
      const scale=selector.includes('scale:')?(g.double(0)||1):1
      const orientation=selector.includes('orientation:')?g.x(3):0
      const src=cgRec.value
      const dims=imagePixelDimensions(src)
      const img={
        ...src,
        pixelWidth:dims.width||src.width||0,
        pixelHeight:dims.height||src.height||0,
        width:(dims.width||src.width||0)/scale,
        height:(dims.height||src.height||0)/scale,
        scale,
        orientation,
      }
      if(selector.startsWith('init')) {
        g.objects.get(obj).value=img
        g.ret(obj)
      } else {
        g.ret(g.object('UIImage',img))
      }
      return true
    }
    case 'imageNamed:':
    case 'imageNamed:inBundle:compatibleWithTraitCollection:': {
      const name=g.objects.get(g.x(2))?.value
      if(!name){g.ret(0);return true}
      const scale=g.options.scale||g.options.display?.scale||1
      const res=g.bundleResources?.resource(name,'png','',g.options.locale,scale)
        ||g.bundleResources?.resource(name,'jpg','',g.options.locale,scale)
        ||g.bundleResources?.resource(name,'','',g.options.locale,scale)
      if(res) {
        const bytes=g.bundleResources.read(res.path)
        const decoded=bytes?imageFromData(bytes):null
        if(decoded) {
          const detectedScale=res.scale||1
          g.ret(g.object('UIImage',{
            ...decoded,
            pixelWidth:decoded.width,pixelHeight:decoded.height,
            width:decoded.width/detectedScale,height:decoded.height/detectedScale,
            scale:detectedScale,name,
          }))
          return true
        }
      }
      g.ret(0)
      return true
    }
    case 'systemImageNamed:':
    case 'systemImageNamed:withConfiguration:': {
      const name=g.objects.get(g.x(2))?.value
      if(!name){g.ret(0);return true}
      const scale=g.options.scale||1
      g.ret(g.object('UIImage',{symbol:name,width:24,height:24,scale,renderingMode:2}))
      return true
    }
    default:
      return false
  }
}

function extendedBezierPathMessage(g,obj,selector,value) {
  switch(selector) {
    case 'bezierPath':
      g.ret(g.object('UIBezierPath',{points:[],segments:[]}))
      return true
    case 'bezierPathWithOvalInRect:': {
      const rect=[g.double(0),g.double(1),g.double(2),g.double(3)]
      const segs=[];appendEllipseSegments(segs,...rect)
      g.ret(g.object('UIBezierPath',{oval:rect,segments:segs}))
      return true
    }
    case 'bezierPathWithRoundedRect:byRoundingCorners:cornerRadii:': {
      const x=g.double(0),y=g.double(1),w=g.double(2),h=g.double(3)
      const rx=Math.max(0,g.double(4)),ry=Math.max(0,g.double(5))
      const segs=[];appendRoundedRectSegments(segs,x,y,w,h,rx,ry)
      g.ret(g.object('UIBezierPath',{rect:[x,y,w,h],radius:rx,radiusY:ry,segments:segs}))
      return true
    }
    case 'addCurveToPoint:controlPoint1:controlPoint2:': {
      const path=value||(g.objects.get(obj).value={points:[],segments:[]})
      path.segments=pathToSegments(path)
      path.segments.push(['C',g.double(2),g.double(3),g.double(4),g.double(5),g.double(0),g.double(1)])
      path.points=[]
      return true
    }
    case 'addQuadCurveToPoint:controlPoint:': {
      const path=value||(g.objects.get(obj).value={points:[],segments:[]})
      path.segments=pathToSegments(path)
      path.segments.push(['Q',g.double(2),g.double(3),g.double(0),g.double(1)])
      path.points=[]
      return true
    }
    case 'addArcWithCenter:radius:startAngle:endAngle:clockwise:': {
      const path=value||(g.objects.get(obj).value={points:[],segments:[]})
      path.segments=pathToSegments(path)
      appendArcSegments(path.segments,g.double(0),g.double(1),g.double(2),g.double(3),g.double(4),!!g.x(2))
      path.points=[]
      return true
    }
    case 'closePath': {
      const path=value||(g.objects.get(obj).value={points:[],segments:[]})
      if(path.segments?.length)path.segments.push(['Z'])
      else path.closed=true
      return true
    }
    case 'appendPath:': {
      const other=g.objects.get(g.x(2))?.value
      const path=value||(g.objects.get(obj).value={points:[],segments:[]})
      path.segments=[...pathToSegments(path),...pathToSegments(other)]
      path.points=[]
      return true
    }
    case 'lineWidth':
      g.double(0,value?.lineWidth??1)
      return true
    case 'usesEvenOddFillRule':
      g.ret(value?.usesEvenOddFillRule?1:0)
      return true
    case 'setUsesEvenOddFillRule:': {
      const path=value||(g.objects.get(obj).value={points:[],segments:[]})
      path.usesEvenOddFillRule=!!g.x(2)
      return true
    }
    case 'addClip': {
      const ctx=ensureContextState(g.graphics)
      if(ctx&&value) {
        const segs=pathToSegments(value)
        const polys=flattenSegments(segs,ctx.ctm)
        ctx.clipPaths.push({polygons:polys,fillRule:value.usesEvenOddFillRule?'evenodd':'nonzero'})
      }
      return true
    }
    case 'CGPath':
      g.ret(g.object('CGPath',{segments:pathToSegments(value)}))
      return true
    case 'bounds': {
      const [bx,by,bw,bh]=pathBounds(pathToSegments(value))
      g.double(0,bx);g.double(1,by);g.double(2,bw);g.double(3,bh)
      return true
    }
    case 'isEmpty':
      g.ret(pathToSegments(value).length===0?1:0)
      return true
    case 'fill':
    case 'stroke': {
      // Only intercept if path has curves/oval/closed-fill or active CGContext state (CTM, clip, alpha, shadow, evenOdd).
      const ctx=g.graphics
      const hasComplexState=ctx&&(!isIdentityCTM(ctx.ctm)||ctx.clipRects?.length||ctx.clipPaths?.length||
        ctx.alpha!==undefined&&ctx.alpha!==1||ctx.shadow)
      const isPDF=ctx&&ctx._isPDF
      const hasComplexPath=value&&(value.segments?.length||value.oval||value.closed||value.usesEvenOddFillRule||
        (!isPDF&&value.radius>0)||(selector==='fill'&&value.points?.length))
      if(!hasComplexState&&!hasComplexPath)return false
      if(!ctx)return true
      ensureContextState(ctx)
      const segs=pathToSegments(value)
      const isStroke=selector==='stroke'
      const width=isStroke?(value?.lineWidth||ctx.lineWidth||1):0
      const op={
        extended:true,
        segments:segs,
        ...stateSnapshot(ctx),
        ...(isStroke?{stroke:width,strokeColor:[...ctx.stroke]}:{fillColor:[...ctx.fill],fillRule:value?.usesEvenOddFillRule?'evenodd':'nonzero'}),
      }
      pushCommand(ctx,op)
      return true
    }
    default:
      return false
  }
}

function extendedRendererMessage(g,name,obj,selector,value) {
  if(name==='UIGraphicsImageRendererFormat') {
    if(selector==='defaultFormat'||selector==='preferredFormat') {
      g.ret(g.object('UIGraphicsImageRendererFormat',{scale:g.options.scale||1,opaque:false}))
      return true
    }
    if(selector==='scale') {
      g.double(0,value?.scale??(g.options.scale||1))
      return true
    }
    if(selector==='opaque') {
      g.ret(value?.opaque?1:0)
      return true
    }
    if(selector==='setOpaque:') {
      const rec=g.objects.get(obj)
      rec.value={...(rec.value||{}),opaque:!!g.x(2)}
      return true
    }
    return false
  }
  if(name==='UIGraphicsImageRenderer') {
    if(selector==='format') {
      g.ret(g.object('UIGraphicsImageRendererFormat',{scale:value?.scale||1,opaque:!!value?.opaque}))
      return true
    }
    if(selector==='JPEGDataWithCompressionQuality:actions:') {
      const quality=g.double(0),block=g.x(2)
      const renderer=value||{x:0,y:0,width:1,height:1,scale:1}
      const ctx=ensureContextState({pages:[],ops:0,fill:[0,0,0,1],stroke:[0,0,0,1]})
      const prev=g.graphics
      g.graphics=ctx
      const ctxObj=g.object('UIGraphicsImageRendererContext',ctx)
      try {g.call(g.ptr(block+16),{0:block,1:ctxObj,21:0})}
      finally {g.graphics=prev}
      if(!ctx.pages.length)ctx.pages.push([])
      const pngBytes=replay(renderer,[ctx.pages[0]],false)
      const img=imageFromData(pngBytes)
      const jpegBytes=imageRepresentation(img,false,quality)
      g.ret(jpegBytes?g.object('NSData',jpegBytes):0)
      return true
    }
  }
  if(name==='UIGraphicsImageRendererContext'||name==='UIGraphicsPDFRendererContext') {
    if(selector==='fillRect:') {
      const ctx=g.graphics
      if(ctx&&(!isIdentityCTM(ctx.ctm)||ctx.clipRects?.length||ctx.clipPaths?.length||
          (ctx.alpha!==undefined&&ctx.alpha!==1)||ctx.shadow)) {
        const segs=[];appendRectSegments(segs,g.double(0),g.double(1),g.double(2),g.double(3))
        pushCommand(ctx,{extended:true,segments:segs,fillColor:[...ctx.fill],fillRule:'nonzero',...stateSnapshot(ctx)})
        return true
      }
      return false
    }
    if(selector==='strokeRect:') {
      const ctx=ensureContextState(g.graphics)
      if(ctx) {
        const segs=[];appendRectSegments(segs,g.double(0),g.double(1),g.double(2),g.double(3))
        pushCommand(ctx,{extended:true,segments:segs,stroke:ctx.lineWidth||1,strokeColor:[...ctx.stroke],...stateSnapshot(ctx)})
      }
      return true
    }
    if(selector==='clipToRect:') {
      const ctx=ensureContextState(g.graphics)
      if(ctx)applyClipRect(ctx,g.double(0),g.double(1),g.double(2),g.double(3))
      return true
    }
  }
  return false
}

export function graphicsMessage(g,name,obj,selector,value,color=traits.color_receiver(name)) {
  if(color) {
    const available=typeof value==='string'
    return withGuest(g,obj,value,traits.color_message,name,selector,available?value:'',available,g.options.dark)
  }
  if(name==='UIImage'&&extendedUIImageMessage(g,obj,selector,value))return
  if(name==='UIBezierPath'&&extendedBezierPathMessage(g,obj,selector,value))return
  if(name.startsWith('UIGraphics')&&extendedRendererMessage(g,name,obj,selector,value))return
  return withGuest(g,obj,value,graphics.message,name,selector,g.graphics?.ops||0,value?.points?.length??value?.length??0)
}

// --- CoreGraphics C API & Swift CGContext Extensions ---

function resolveContext(g,argIndex=0) {
  const ref=g.x(argIndex)
  const val=ref?g.objects.get(ref)?.value:null
  if(val&&typeof val==='object'&&('pages' in val||'ops' in val))return ensureContextState(val)
  return ensureContextState(g.graphics)
}

function applyClipRect(ctx,x,y,w,h) {
  ensureContextState(ctx)
  if(w<0){x+=w;w=-w}
  if(h<0){y+=h;h=-h}
  if(isAxisAligned(ctx.ctm)) {
    const [x0,y0]=transformPoint(ctx.ctm,x,y)
    const [x1,y1]=transformPoint(ctx.ctm,x+w,y+h)
    ctx.clipRects.push([Math.min(x0,x1),Math.min(y0,y1),Math.abs(x1-x0),Math.abs(y1-y0)])
  } else {
    const segs=[];appendRectSegments(segs,x,y,w,h)
    ctx.clipPaths.push({polygons:flattenSegments(segs,ctx.ctm),fillRule:'nonzero'})
  }
}

export function createGradient(g) {
  return withGuest(g,0,g.objects.get(g.x(1))?.value,graphics.create_gradient,g.x(2))
}

export function linearGradient(g) {
  const gradient=g.objects.get(g.x(1))?.value
  if(!gradient)return
  const ctx=resolveContext(g,0)
  if(ctx&&(!isIdentityCTM(ctx.ctm)||ctx.clipRects.length||ctx.clipPaths.length||ctx.alpha!==1||ctx.shadow)) {
    const line=[g.double(0),g.double(1),g.double(2),g.double(3)]
    pushCommand(ctx,{extended:true,gradient,line,...stateSnapshot(ctx)})
    return
  }
  return withGuest(g,0,gradient,graphics.linear_gradient,g.graphics?.ops||0)
}

function readCGAffineTransform(g,startReg=0) {
  return [g.double(startReg),g.double(startReg+1),g.double(startReg+2),g.double(startReg+3),g.double(startReg+4),g.double(startReg+5)]
}
function writeCGAffineTransform(g,m) {
  for(let i=0;i<6;i++)g.double(i,m[i])
}

export function graphicsDispatch(g,name) {
  switch(name) {
    // --- GState ---
    case '_CGContextSaveGState': {
      const ctx=resolveContext(g,0)
      if(ctx)saveGState(ctx)
      g.ret(0)
      return true
    }
    case '_CGContextRestoreGState': {
      const ctx=resolveContext(g,0)
      if(ctx)restoreGState(ctx)
      g.ret(0)
      return true
    }
    // --- CTM ---
    case '_CGContextTranslateCTM': {
      const ctx=resolveContext(g,0)
      if(ctx)ctx.ctm=concatCTM(ctx.ctm,[1,0,0,1,g.double(0),g.double(1)])
      g.ret(0)
      return true
    }
    case '_CGContextScaleCTM': {
      const ctx=resolveContext(g,0)
      if(ctx)ctx.ctm=concatCTM(ctx.ctm,[g.double(0),0,0,g.double(1),0,0])
      g.ret(0)
      return true
    }
    case '_CGContextRotateCTM': {
      const ctx=resolveContext(g,0)
      if(ctx) {
        const a=g.double(0),c=Math.cos(a),s=Math.sin(a)
        ctx.ctm=concatCTM(ctx.ctm,[c,s,-s,c,0,0])
      }
      g.ret(0)
      return true
    }
    case '_CGContextConcatCTM': {
      const ctx=resolveContext(g,0)
      if(ctx) {
        const ptr=g.x(1)
        const m=ptr?Array.from(new Float64Array(g.read(ptr,48).buffer)):readCGAffineTransform(g,0)
        ctx.ctm=concatCTM(ctx.ctm,m)
      }
      g.ret(0)
      return true
    }
    case '_CGAffineTransformConcat': {
      const p1=g.x(0),p2=g.x(1)
      const m1=p1?Array.from(new Float64Array(g.read(p1,48).buffer)):readCGAffineTransform(g,0)
      const m2=p2?Array.from(new Float64Array(g.read(p2,48).buffer)):IDENTITY_CTM
      const res=concatCTM(m2,m1)
      const out=g.x(8);if(out)g.write(out,new Uint8Array(new Float64Array(res).buffer))
      writeCGAffineTransform(g,res)
      return true
    }
    case '_CGContextGetCTM': {
      const ctx=resolveContext(g,0)
      const m=ctx?ctx.ctm:IDENTITY_CTM
      const out=g.x(8)
      if(out)g.write(out,new Uint8Array(new Float64Array(m).buffer))
      writeCGAffineTransform(g,m)
      return true
    }
    // --- CGAffineTransform helpers ---
    case '_CGAffineTransformMakeTranslation': {
      const m=[1,0,0,1,g.double(0),g.double(1)]
      const out=g.x(8);if(out)g.write(out,new Uint8Array(new Float64Array(m).buffer))
      writeCGAffineTransform(g,m)
      return true
    }
    case '_CGAffineTransformMakeScale': {
      const m=[g.double(0),0,0,g.double(1),0,0]
      const out=g.x(8);if(out)g.write(out,new Uint8Array(new Float64Array(m).buffer))
      writeCGAffineTransform(g,m)
      return true
    }
    case '_CGAffineTransformMakeRotation': {
      const a=g.double(0),c=Math.cos(a),s=Math.sin(a),m=[c,s,-s,c,0,0]
      const out=g.x(8);if(out)g.write(out,new Uint8Array(new Float64Array(m).buffer))
      writeCGAffineTransform(g,m)
      return true
    }
    case '_CGAffineTransformInvert': {
      const p=g.x(0)
      const m=p?Array.from(new Float64Array(g.read(p,48).buffer)):readCGAffineTransform(g,0)
      const inv=invertCTM(m)
      const out=g.x(8);if(out)g.write(out,new Uint8Array(new Float64Array(inv).buffer))
      writeCGAffineTransform(g,inv)
      return true
    }
    case '_CGAffineTransformIsIdentity': {
      const p=g.x(0)
      const m=p?Array.from(new Float64Array(g.read(p,48).buffer)):readCGAffineTransform(g,0)
      g.ret(isIdentityCTM(m)?1:0)
      return true
    }
    // --- Clipping ---
    case '_CGContextClipToRect': {
      const ctx=resolveContext(g,0)
      if(ctx)applyClipRect(ctx,g.double(0),g.double(1),g.double(2),g.double(3))
      g.ret(0)
      return true
    }
    case '_CGContextClipToRects': {
      const ctx=resolveContext(g,0),rectsPtr=g.x(1),count=g.x(2)
      if(ctx&&rectsPtr&&count>0) {
        const segs=[]
        const n=Math.min(count,1024)
        for(let i=0;i<n;i++) {
          const dv=g.view(rectsPtr+i*32,32)
          appendRectSegments(segs,dv.getFloat64(0,true),dv.getFloat64(8,true),dv.getFloat64(16,true),dv.getFloat64(24,true))
        }
        ctx.clipPaths.push({polygons:flattenSegments(segs,ctx.ctm),fillRule:'nonzero'})
      }
      g.ret(0)
      return true
    }
    case '_CGContextClip':
    case '_CGContextEOClip': {
      const ctx=resolveContext(g,0)
      if(ctx&&ctx.path.length) {
        ctx.clipPaths.push({
          polygons:flattenSegments(ctx.path,ctx.ctm),
          fillRule:name==='_CGContextEOClip'?'evenodd':'nonzero',
        })
        ctx.path=[]
      }
      g.ret(0)
      return true
    }
    case '_CGContextGetClipBoundingBox': {
      const ctx=resolveContext(g,0)
      if(ctx&&ctx.clipRects.length) {
        let x0=-Infinity,y0=-Infinity,x1=Infinity,y1=Infinity
        for(const [rx,ry,rw,rh] of ctx.clipRects) {
          x0=Math.max(x0,rx);y0=Math.max(y0,ry)
          x1=Math.min(x1,rx+rw);y1=Math.min(y1,ry+rh)
        }
        g.double(0,x0);g.double(1,y0);g.double(2,Math.max(0,x1-x0));g.double(3,Math.max(0,y1-y0))
      } else {
        g.double(0,0);g.double(1,0);g.double(2,0);g.double(3,0)
      }
      return true
    }
    // --- Colors, Line Style, Alpha, Shadows ---
    case '_CGContextSetFillColorWithColor': {
      const ctx=resolveContext(g,0),col=g.objects.get(g.x(1))?.value
      if(ctx&&col!==undefined)ctx.fill=rgba(col)
      g.ret(0)
      return true
    }
    case '_CGContextSetStrokeColorWithColor': {
      const ctx=resolveContext(g,0),col=g.objects.get(g.x(1))?.value
      if(ctx&&col!==undefined)ctx.stroke=rgba(col)
      g.ret(0)
      return true
    }
    case '_CGContextSetRGBFillColor': {
      const ctx=resolveContext(g,0)
      if(ctx)ctx.fill=[Math.round(g.double(0)*255),Math.round(g.double(1)*255),Math.round(g.double(2)*255),g.double(3)]
      g.ret(0)
      return true
    }
    case '_CGContextSetRGBStrokeColor': {
      const ctx=resolveContext(g,0)
      if(ctx)ctx.stroke=[Math.round(g.double(0)*255),Math.round(g.double(1)*255),Math.round(g.double(2)*255),g.double(3)]
      g.ret(0)
      return true
    }
    case '_CGContextSetGrayFillColor': {
      const ctx=resolveContext(g,0),v=Math.round(g.double(0)*255)
      if(ctx)ctx.fill=[v,v,v,g.double(1)]
      g.ret(0)
      return true
    }
    case '_CGContextSetGrayStrokeColor': {
      const ctx=resolveContext(g,0),v=Math.round(g.double(0)*255)
      if(ctx)ctx.stroke=[v,v,v,g.double(1)]
      g.ret(0)
      return true
    }
    case '_CGContextSetFillColorSpace':
    case '_CGContextSetStrokeColorSpace':
    case '_CGContextSetAllowsAntialiasing':
    case '_CGContextSetShouldAntialias':
      g.ret(0)
      return true
    case '_CGContextSetLineWidth': {
      const ctx=resolveContext(g,0)
      if(ctx)ctx.lineWidth=Math.max(0,g.double(0))
      g.ret(0)
      return true
    }
    case '_CGContextSetLineCap': {
      const ctx=resolveContext(g,0)
      if(ctx)ctx.lineCap=g.x(1)
      g.ret(0)
      return true
    }
    case '_CGContextSetLineJoin': {
      const ctx=resolveContext(g,0)
      if(ctx)ctx.lineJoin=g.x(1)
      g.ret(0)
      return true
    }
    case '_CGContextSetMiterLimit': {
      const ctx=resolveContext(g,0)
      if(ctx)ctx.miterLimit=g.double(0)
      g.ret(0)
      return true
    }
    case '_CGContextSetAlpha': {
      const ctx=resolveContext(g,0)
      if(ctx)ctx.alpha=Math.max(0,Math.min(1,g.double(0)))
      g.ret(0)
      return true
    }
    case '_CGContextSetBlendMode': {
      const ctx=resolveContext(g,0)
      if(ctx)ctx.blendMode=g.x(1)
      g.ret(0)
      return true
    }
    case '_CGContextSetShadow': {
      const ctx=resolveContext(g,0)
      if(ctx) {
        const blur=g.double(2)
        ctx.shadow=blur>=0?{offsetX:g.double(0),offsetY:g.double(1),blur,color:[0,0,0,1/3]}:null
      }
      g.ret(0)
      return true
    }
    case '_CGContextSetShadowWithColor': {
      const ctx=resolveContext(g,0),colRef=g.x(1)
      if(ctx) {
        if(!colRef)ctx.shadow=null
        else {
          const col=rgba(g.objects.get(colRef)?.value)
          ctx.shadow={offsetX:g.double(0),offsetY:g.double(1),blur:Math.max(0,g.double(2)),color:col}
        }
      }
      g.ret(0)
      return true
    }
    // --- Path Construction on CGContext ---
    case '_CGContextBeginPath': {
      const ctx=resolveContext(g,0)
      if(ctx)ctx.path=[]
      g.ret(0)
      return true
    }
    case '_CGContextMoveToPoint': {
      const ctx=resolveContext(g,0)
      if(ctx)ctx.path.push(['M',g.double(0),g.double(1)])
      g.ret(0)
      return true
    }
    case '_CGContextAddLineToPoint': {
      const ctx=resolveContext(g,0)
      if(ctx)ctx.path.push(['L',g.double(0),g.double(1)])
      g.ret(0)
      return true
    }
    case '_CGContextAddCurveToPoint': {
      const ctx=resolveContext(g,0)
      if(ctx)ctx.path.push(['C',g.double(0),g.double(1),g.double(2),g.double(3),g.double(4),g.double(5)])
      g.ret(0)
      return true
    }
    case '_CGContextAddQuadCurveToPoint': {
      const ctx=resolveContext(g,0)
      if(ctx)ctx.path.push(['Q',g.double(0),g.double(1),g.double(2),g.double(3)])
      g.ret(0)
      return true
    }
    case '_CGContextAddArc': {
      const ctx=resolveContext(g,0)
      if(ctx)appendArcSegments(ctx.path,g.double(0),g.double(1),g.double(2),g.double(3),g.double(4),!!g.x(1))
      g.ret(0)
      return true
    }
    case '_CGContextAddRect': {
      const ctx=resolveContext(g,0)
      if(ctx)appendRectSegments(ctx.path,g.double(0),g.double(1),g.double(2),g.double(3))
      g.ret(0)
      return true
    }
    case '_CGContextAddEllipseInRect': {
      const ctx=resolveContext(g,0)
      if(ctx)appendEllipseSegments(ctx.path,g.double(0),g.double(1),g.double(2),g.double(3))
      g.ret(0)
      return true
    }
    case '_CGContextAddPath': {
      const ctx=resolveContext(g,0),pathVal=g.objects.get(g.x(1))?.value
      if(ctx&&pathVal)ctx.path.push(...pathToSegments(pathVal))
      g.ret(0)
      return true
    }
    case '_CGContextClosePath': {
      const ctx=resolveContext(g,0)
      if(ctx)ctx.path.push(['Z'])
      g.ret(0)
      return true
    }
    // --- Path & Rect Painting ---
    case '_CGContextFillRect': {
      const ctx=resolveContext(g,0)
      if(ctx) {
        const segs=[];appendRectSegments(segs,g.double(0),g.double(1),g.double(2),g.double(3))
        pushCommand(ctx,{extended:true,segments:segs,fillColor:[...ctx.fill],fillRule:'nonzero',...stateSnapshot(ctx)})
      }
      g.ret(0)
      return true
    }
    case '_CGContextStrokeRect':
    case '_CGContextStrokeRectWithWidth': {
      const ctx=resolveContext(g,0)
      if(ctx) {
        const w=name==='_CGContextStrokeRectWithWidth'?g.double(4):(ctx.lineWidth||1)
        const segs=[];appendRectSegments(segs,g.double(0),g.double(1),g.double(2),g.double(3))
        pushCommand(ctx,{extended:true,segments:segs,stroke:w,strokeColor:[...ctx.stroke],...stateSnapshot(ctx)})
      }
      g.ret(0)
      return true
    }
    case '_CGContextClearRect': {
      const ctx=resolveContext(g,0)
      if(ctx)pushCommand(ctx,{extended:true,clearRect:[g.double(0),g.double(1),g.double(2),g.double(3)],...stateSnapshot(ctx)})
      g.ret(0)
      return true
    }
    case '_CGContextFillEllipseInRect': {
      const ctx=resolveContext(g,0)
      if(ctx) {
        const segs=[];appendEllipseSegments(segs,g.double(0),g.double(1),g.double(2),g.double(3))
        pushCommand(ctx,{extended:true,segments:segs,fillColor:[...ctx.fill],fillRule:'nonzero',...stateSnapshot(ctx)})
      }
      g.ret(0)
      return true
    }
    case '_CGContextStrokeEllipseInRect': {
      const ctx=resolveContext(g,0)
      if(ctx) {
        const segs=[];appendEllipseSegments(segs,g.double(0),g.double(1),g.double(2),g.double(3))
        pushCommand(ctx,{extended:true,segments:segs,stroke:ctx.lineWidth||1,strokeColor:[...ctx.stroke],...stateSnapshot(ctx)})
      }
      g.ret(0)
      return true
    }
    case '_CGContextFillPath':
    case '_CGContextEOFillPath':
    case '_CGContextStrokePath':
    case '_CGContextDrawPath': {
      const ctx=resolveContext(g,0)
      if(ctx&&ctx.path.length) {
        const mode=name==='_CGContextDrawPath'?g.x(1):
          name==='_CGContextFillPath'?0:name==='_CGContextEOFillPath'?1:2
        const doFill=mode===0||mode===1||mode===3||mode===4
        const doStroke=mode===2||mode===3||mode===4
        const evenOdd=mode===1||mode===4
        const op={
          extended:true,
          segments:ctx.path.map(s=>[...s]),
          ...stateSnapshot(ctx),
          ...(doFill?{fillColor:[...ctx.fill],fillRule:evenOdd?'evenodd':'nonzero'}:{}),
          ...(doStroke?{stroke:ctx.lineWidth||1,strokeColor:[...ctx.stroke]}:{}),
        }
        pushCommand(ctx,op)
        ctx.path=[]
      }
      g.ret(0)
      return true
    }
    // --- Gradients ---
    case '_CGContextDrawRadialGradient': {
      const ctx=resolveContext(g,0),gradient=g.objects.get(g.x(1))?.value
      if(ctx&&gradient) {
        pushCommand(ctx,{
          extended:true,
          gradient,
          radial:[g.double(0),g.double(1),g.double(2),g.double(3),g.double(4),g.double(5)],
          ...stateSnapshot(ctx),
        })
      }
      g.ret(0)
      return true
    }
    case '_CGGradientCreateWithColorComponents': {
      const compPtr=g.x(1),locPtr=g.x(2),count=g.x(3)
      if(!compPtr||count<2||count>64){g.ret(0);return true}
      const stops=[]
      for(let i=0;i<count;i++) {
        const dv=g.view(compPtr+i*32,32)
        const color=[
          Math.round(Math.max(0,Math.min(1,dv.getFloat64(0,true)))*255),
          Math.round(Math.max(0,Math.min(1,dv.getFloat64(8,true)))*255),
          Math.round(Math.max(0,Math.min(1,dv.getFloat64(16,true)))*255),
          Math.max(0,Math.min(1,dv.getFloat64(24,true))),
        ]
        const offset=locPtr?g.view(locPtr+i*8,8).getFloat64(0,true):i/(count-1)
        stops.push({offset,color})
      }
      g.ret(g.object('CGGradient',stops))
      return true
    }
    case '_CGGradientRelease':
      g.ret(0)
      return true
    // --- Draw Image ---
    case '_CGContextDrawImage': {
      const ctx=resolveContext(g,0),img=g.objects.get(g.x(1))?.value
      if(ctx&&img) {
        pushCommand(ctx,{
          extended:true,
          drawImage:img,
          rect:[g.double(0),g.double(1),g.double(2),g.double(3)],
          ...stateSnapshot(ctx),
        })
      }
      g.ret(0)
      return true
    }
    // --- CGColor helpers ---
    case '_CGColorGetAlpha': {
      const col=g.objects.get(g.x(0))?.value
      g.double(0,col!==undefined?rgba(col)[3]:0)
      return true
    }
    case '_CGColorGetColorSpace':
      g.ret(g.x(0)?g.sharedObject('CGColorSpace','DeviceRGB'):0)
      return true
    case '_CGColorGetNumberOfComponents':
      g.ret(g.x(0)?4:0)
      return true
    case '_CGColorCreateCopyWithAlpha': {
      const col=g.objects.get(g.x(0))?.value
      if(col===undefined){g.ret(0);return true}
      const c=rgba(col)
      c[3]=Math.max(0,Math.min(1,g.double(0)))
      g.ret(g.object('CGColor',css(c)))
      return true
    }
    case '_CGColorRelease':
      g.ret(0)
      return true
    case '_CGColorRetain':
      g.ret(g.x(0))
      return true
    // --- CGPath C API ---
    case '_CGPathCreateMutable':
      g.ret(g.object('CGPath',{segments:[]}))
      return true
    case '_CGPathCreateCopy':
    case '_CGPathCreateMutableCopy': {
      const src=g.objects.get(g.x(0))?.value
      g.ret(g.object('CGPath',{segments:pathToSegments(src)}))
      return true
    }
    case '_CGPathCreateWithRect': {
      const segs=[];appendRectSegments(segs,g.double(0),g.double(1),g.double(2),g.double(3))
      g.ret(g.object('CGPath',{segments:segs}))
      return true
    }
    case '_CGPathCreateWithRoundedRect': {
      const segs=[];appendRoundedRectSegments(segs,g.double(0),g.double(1),g.double(2),g.double(3),g.double(4),g.double(5))
      g.ret(g.object('CGPath',{segments:segs}))
      return true
    }
    case '_CGPathCreateWithEllipseInRect': {
      const segs=[];appendEllipseSegments(segs,g.double(0),g.double(1),g.double(2),g.double(3))
      g.ret(g.object('CGPath',{segments:segs}))
      return true
    }
    case '_CGPathMoveToPoint': {
      const p=g.objects.get(g.x(0))?.value
      if(p){p.segments??=[];p.segments.push(['M',g.double(0),g.double(1)])}
      g.ret(0)
      return true
    }
    case '_CGPathAddLineToPoint': {
      const p=g.objects.get(g.x(0))?.value
      if(p){p.segments??=[];p.segments.push(['L',g.double(0),g.double(1)])}
      g.ret(0)
      return true
    }
    case '_CGPathAddCurveToPoint': {
      const p=g.objects.get(g.x(0))?.value
      if(p){p.segments??=[];p.segments.push(['C',g.double(0),g.double(1),g.double(2),g.double(3),g.double(4),g.double(5)])}
      g.ret(0)
      return true
    }
    case '_CGPathAddQuadCurveToPoint': {
      const p=g.objects.get(g.x(0))?.value
      if(p){p.segments??=[];p.segments.push(['Q',g.double(0),g.double(1),g.double(2),g.double(3)])}
      g.ret(0)
      return true
    }
    case '_CGPathAddRect': {
      const p=g.objects.get(g.x(0))?.value
      if(p){p.segments??=[];appendRectSegments(p.segments,g.double(0),g.double(1),g.double(2),g.double(3))}
      g.ret(0)
      return true
    }
    case '_CGPathAddRoundedRect': {
      const p=g.objects.get(g.x(0))?.value
      if(p){p.segments??=[];appendRoundedRectSegments(p.segments,g.double(0),g.double(1),g.double(2),g.double(3),g.double(4),g.double(5))}
      g.ret(0)
      return true
    }
    case '_CGPathAddEllipseInRect': {
      const p=g.objects.get(g.x(0))?.value
      if(p){p.segments??=[];appendEllipseSegments(p.segments,g.double(0),g.double(1),g.double(2),g.double(3))}
      g.ret(0)
      return true
    }
    case '_CGPathAddArc': {
      const p=g.objects.get(g.x(0))?.value
      if(p){p.segments??=[];appendArcSegments(p.segments,g.double(0),g.double(1),g.double(2),g.double(3),g.double(4),!!g.x(2))}
      g.ret(0)
      return true
    }
    case '_CGPathCloseSubpath': {
      const p=g.objects.get(g.x(0))?.value
      if(p){p.segments??=[];p.segments.push(['Z'])}
      g.ret(0)
      return true
    }
    case '_CGPathGetBoundingBox': {
      const p=g.objects.get(g.x(0))?.value
      const [bx,by,bw,bh]=pathBounds(pathToSegments(p))
      g.double(0,bx);g.double(1,by);g.double(2,bw);g.double(3,bh)
      return true
    }
    case '_CGPathIsEmpty': {
      const p=g.objects.get(g.x(0))?.value
      g.ret(pathToSegments(p).length===0?1:0)
      return true
    }
    case '_CGPathRelease':
      g.ret(0)
      return true
    case '_CGPathRetain':
      g.ret(g.x(0))
      return true
    // --- Legacy UIGraphics Image Context Stack ---
    case '_UIGraphicsBeginImageContext':
    case '_UIGraphicsBeginImageContextWithOptions': {
      const width=g.double(0),height=g.double(1)
      const opaque=name==='_UIGraphicsBeginImageContextWithOptions'?!!g.x(0):false
      const rawScale=name==='_UIGraphicsBeginImageContextWithOptions'?g.double(2):1
      const scale=rawScale>0?rawScale:(g.options.scale||1)
      g._graphicsStack??=[]
      g._graphicsStack.push(g.graphics)
      const ctx=ensureContextState({
        pages:[[]],ops:0,fill:[0,0,0,1],stroke:[0,0,0,1],
        renderer:{x:0,y:0,width,height,scale,opaque},
      })
      g.graphics=ctx
      g.ret(0)
      return true
    }
    case '_UIGraphicsGetCurrentContext': {
      if(!g.graphics){g.ret(0);return true}
      g.graphics._ref??=g.object('CGContext',g.graphics)
      g.ret(g.graphics._ref)
      return true
    }
    case '_UIGraphicsGetImageFromCurrentImageContext': {
      const ctx=g.graphics
      if(!ctx?.renderer){g.ret(0);return true}
      const png=replay(ctx.renderer,[ctx.pages[0]||[]],false)
      const dims=imagePixelDimensions({png})
      g.ret(g.object('UIImage',{
        png,width:ctx.renderer.width,height:ctx.renderer.height,
        pixelWidth:dims.width,pixelHeight:dims.height,scale:ctx.renderer.scale||1,
      }))
      return true
    }
    case '_UIGraphicsEndImageContext': {
      if(g._graphicsStack?.length)g.graphics=g._graphicsStack.pop()
      else g.graphics=undefined
      g.ret(0)
      return true
    }
    case '_UIGraphicsPushContext': {
      const ctx=resolveContext(g,0)
      g._graphicsStack??=[]
      g._graphicsStack.push(g.graphics)
      g.graphics=ctx
      g.ret(0)
      return true
    }
    case '_UIGraphicsPopContext': {
      if(g._graphicsStack?.length)g.graphics=g._graphicsStack.pop()
      else g.graphics=undefined
      g.ret(0)
      return true
    }
    // --- Swift CoreGraphics CGContext Extensions ---
    case '_$sSo12CGContextRefa12CoreGraphicsE4move2toySo7CGPointV_tF': {
      const ctx=resolveContext(g,20)
      if(ctx)ctx.path.push(['M',g.double(0),g.double(1)])
      return true
    }
    case '_$sSo12CGContextRefa12CoreGraphicsE7addLine2toySo7CGPointV_tF': {
      const ctx=resolveContext(g,20)
      if(ctx)ctx.path.push(['L',g.double(0),g.double(1)])
      return true
    }
    case '_$sSo12CGContextRefa12CoreGraphicsE8fillPath5usingyAC14CGPathFillRuleO_tF': {
      const ctx=resolveContext(g,20),evenOdd=g.x(0)===1
      if(ctx&&ctx.path.length) {
        pushCommand(ctx,{
          extended:true,segments:ctx.path.map(s=>[...s]),
          fillColor:[...ctx.fill],fillRule:evenOdd?'evenodd':'nonzero',
          ...stateSnapshot(ctx),
        })
        ctx.path=[]
      }
      return true
    }
    case '_$sSo12CGContextRefa12CoreGraphicsE4draw_2in8byTilingySo07CGImageB0a_So6CGRectVSbtF': {
      const ctx=resolveContext(g,20),img=g.objects.get(g.x(0))?.value
      if(ctx&&img) {
        pushCommand(ctx,{
          extended:true,drawImage:img,
          rect:[g.double(0),g.double(1),g.double(2),g.double(3)],
          ...stateSnapshot(ctx),
        })
      }
      return true
    }
    default:
      return false
  }
}
