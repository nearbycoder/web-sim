import {
  ArrowLeftRight, ArrowRight, AudioLines, BadgeCheck, Book, BookOpen, BookText, Calculator, ChartColumn,
  ChartPie, Check, ChevronDown, ChevronRight, ChevronsUpDown, Circle, CircleCheck, CircleX, Clock, Crown,
  Delete, Flame, Grid2X2, Hand, Hash, Heart, House, Image, Leaf, Library, Lightbulb, Lock, LogOut, Map as MapIcon,
  Mic, Minus, Pause, Pencil, Play, Plus, RotateCcw, Settings, ShieldCheck, SkipForward, Sparkles, Square,
  Star, Trash2, Triangle, Trophy, UserPlus, Users, Volume2, X, Zap,
} from 'lucide'
import createLayout from '../runtime/wasm/swiftsource.mjs'
import makeSwiftSourceCore from '../runtime/wasm/web-swiftsource-core.mjs'
import { fixed, points } from './ios-oil'
import type { Control, Display, Inspection } from './types'

const sourceCore = makeSwiftSourceCore({})

const vectors = {
  ArrowLeftRight, ArrowRight, AudioLines, BadgeCheck, Book, BookOpen, BookText, Calculator, ChartColumn,
  ChartPie, Check, ChevronDown, ChevronRight, ChevronsUpDown, Circle, CircleCheck, CircleX, Clock, Crown,
  Delete, Flame, Grid2X2, Hand, Hash, Heart, House, Image, Leaf, Library, Lightbulb, Lock, LogOut, Map:MapIcon,
  Mic, Minus, Pause, Pencil, Play, Plus, RotateCcw, Settings, ShieldCheck, SkipForward, Sparkles, Square,
  Star, Trash2, Triangle, Trophy, UserPlus, Users, Volume2, X, Zap,
}
type Vector = keyof typeof vectors
const paths = new Map<Vector,Path2D[]>()
function vector(name:Vector) {
  let parts = paths.get(name)
  if (parts) return parts
  parts = vectors[name].map(([kind,a]) => {
    const path = kind==='path' ? new Path2D(String(a.d)) : new Path2D()
    if (kind==='circle') { path.moveTo(Number(a.cx) + Number(a.r),Number(a.cy)); path.arc(Number(a.cx),Number(a.cy),Number(a.r),0,2*Math.PI) }
    if (kind==='rect') path.roundRect(Number(a.x),Number(a.y),Number(a.width),Number(a.height),+(a.rx||0))
    if (kind==='line') { path.moveTo(Number(a.x1),Number(a.y1)); path.lineTo(Number(a.x2),Number(a.y2)) }
    return path
  })
  paths.set(name,parts)
  return parts
}

export type SwiftExports = {
  memory:WebAssembly.Memory
  uiInstall():void
  uiRender():void
  uiAction(id:number):void
  uiBack():number
  uiResume(job:number):void
  uiText(scalar:number):number
  uiPaint(id:number,w:number,h:number):void
  uiLayout(id:number,w:number,h:number):void
}

// This is a Canvas/Wasm handle table. The Oil instance makes all layout,
// line-breaking, clipping, visibility, style, input and inspection decisions.
export function swiftCanvas(surface:HTMLCanvasElement, pictures:Map<string,ImageBitmap>, guest:()=>SwiftExports) {
  const c=surface.getContext('2d')!
  const strings=[''],spans:RegExpMatchArray[][]=[[]],labels=new Map<string,number>()
  let text=new Set<string>(),controls:Control[]=[],scale=1,input='',nextLabel=0
  const string=(value:string)=>{ spans.push(Array.from(value.matchAll(/\n|[^\s]+/gu))); return strings.push(value)-1 }
  function range(id:number,start:number,end:number) {
    if (end<=start) return ''
    const tokens=spans[id],last=tokens[end-1]
    return strings[id].slice(tokens[start].index,last.index!+last[0].length)
  }
  const box=(x:number,y:number,w:number,h:number,r:number)=>{ c.beginPath(); c.roundRect(points(x),points(y),points(w),points(h),points(r)) }
  const oil=createLayout({
    reactor_call:(method:'uiAction'|'uiResume'|'uiBack',id:number)=>guest()[method](id),
    reactor_text:(code:number)=>guest().uiText(code),
    reactor_scalar:(i:number)=>input.codePointAt(i),
    aspect(id:number) { const img=pictures.get(strings[id]); return img ? fixed(img.width/img.height) : 1000 },
    single_char:(id:number)=>strings[id].length===1 ? strings[id].charCodeAt(0) : 0,
    token_count(id:number) {
      const value=strings[id],existing=labels.get(value)??0
      const packed=Number(sourceCore.pack_tokens(existing,nextLabel,value.length,spans[id].length,value.includes('\n')))
      const assigned=Number(sourceCore.token_label(packed))
      if (assigned && !existing) {
        if (labels.size>=2048) labels.clear()
        labels.set(value,assigned)
        if (assigned>nextLabel) nextLabel=assigned
      }
      return packed
    },
    newline:(id:number,index:number)=>spans[id][index][0]==='\n',
    measure(id:number,start:number,end:number,size:number,weight:number,design:number,tracking:number) {
      typeface(size,weight,design,tracking)
      return fixed(c.measureText(range(id,start,end)).width)
    },
    custom_layout:(id:number,w:number,h:number)=>guest().uiLayout(id,points(w),points(h)),
    control(label:number,x:number,y:number,width:number,height:number,disabled:boolean) {
      controls.push({label:strings[label],x,y,width,height,disabled})
    },
    describe(label:number,detail:number) { if (label) text.add(strings[label]); if (detail) text.add(strings[detail]) },
    push:()=>c.save(),pop:()=>c.restore(),
    rotate(x:number,y:number,radians:number) {
      c.translate(points(x),points(y)); c.rotate(points(radians)); c.translate(-points(x),-points(y))
    },
    alpha(opacity:number,gray:number) {
      c.globalAlpha*=points(opacity)
      if (gray) c.filter=String(sourceCore.grayscale_css(gray))
    },
    shadow(ink:number,blur:number,x:number,y:number) {
      c.shadowBlur=scale*points(blur); c.shadowOffsetX=scale*points(x); c.shadowOffsetY=scale*points(y); c.shadowColor=color(ink)
    },
    clip(x:number,y:number,w:number,h:number,r:number) { box(x,y,w,h,r); c.clip() },
    rect(x:number,y:number,w:number,h:number,r:number,ink:number,line:number,dash:number,gap:number,gradient:number) {
      box(x,y,w,h,r)
      if (line) {
        c.lineWidth=points(line); c.strokeStyle=color(ink)
        if (dash) c.setLineDash([points(dash),points(gap)])
        c.stroke()
        if (dash) c.setLineDash([])
      } else {
        if (gradient) {
          const g=c.createRadialGradient(points(x),points(y),0,points(x),points(y),points(w))
          g.addColorStop(0,color(ink)); g.addColorStop(1,color(gradient))
          c.fillStyle=g
        } else c.fillStyle=color(ink)
        c.fill()
      }
    },
    icon(id:number,x:number,y:number,size:number,ink:number,weight:number) {
      const key=strings[id],parts=vector(oil.symbol_name(key)),filled=oil.filled_symbol(key)
      c.save(); c.translate(points(x),points(y)); c.scale(points(size)/24,points(size)/24)
      c.strokeStyle=c.fillStyle=color(ink); c.lineCap=c.lineJoin='round'; c.lineWidth=points(Number(sourceCore.icon_stroke(weight)))
      for (const path of parts) { if (filled) c.fill(path); c.stroke(path) }
      c.restore()
    },
    image(id:number,x:number,y:number,w:number,h:number) {
      const bitmap=pictures.get(strings[id])
      if (bitmap) c.drawImage(bitmap,points(x),points(y),points(w),points(h))
    },
    canvas(id:number,x:number,y:number,w:number,h:number,zoom:number) {
      c.save(); c.translate(points(x),points(y)); c.scale(points(zoom),points(zoom))
      try { guest().uiPaint(id,points(w),points(h)) } finally { c.restore() }
    },
    text_run(id:number,start:number,end:number,x:number,y:number,w:number,size:number,weight:number,design:number,
             tracking:number,ink:number,split:number,accent:number) {
      const s=range(id,start,end),at=Number(sourceCore.text_split(w,split,spans[id][start]?.index??0,s.length,accent))
      if (at<-1) return
      typeface(size,weight,design,tracking); c.textAlign='left'; c.fillStyle=color(at<0 ? accent : ink)
      if (at>0) {
        const before=s.slice(0,at),dx=c.measureText(before).width
        c.fillText(before,points(x),points(y),points(w)); c.fillStyle=color(accent)
        c.fillText(s.slice(at),points(x)+dx,points(y),points(w)-dx)
      } else c.fillText(s,points(x),points(y),points(w))
    },
  })
  const color=(n:number)=>String(sourceCore.color_css(n>>>0))
  const font=(s:number,w:number,d:number)=>String(sourceCore.font_css(s,w,d))
  const typeface=(size:number,weight:number,design:number,tracking:number)=>{
    c.font=font(size,weight,design); c.letterSpacing=String(sourceCore.tracking_css(tracking))
  }
  // Swift Canvas and custom Shape implementations provide individual paths.
  function graphics(op:number,a:number,b:number,d:number,e:number,f:number,g:number) {
    if (!sourceCore.canvas_command_valid(op)) return
    switch(op) {
      case 0:c.beginPath();break
      case 1:c.roundRect(a,b,d,e,f);break
      case 2:c.ellipse(a,b,d,e,0,0,2*Math.PI);break
      case 3:c.moveTo(a,b);break
      case 4:c.lineTo(a,b);break
      case 5:c.quadraticCurveTo(a,b,d,e);break
      case 6:c.arc(a,b,d,e,f,!!g);break
      case 7:c.closePath();break
      case 8:c.fillStyle=color(a);c.fill();break
      case 9:c.strokeStyle=color(a);c.lineWidth=b;c.lineJoin=c.lineCap='round';c.stroke();break
      case 11:
        c.font=font(fixed(e),Math.trunc(f),1); c.letterSpacing='0px'; c.fillStyle=color(g); c.textAlign='center'
        c.fillText(strings[a],b,d)
        break
    }
  }
  function configure(m:Display) {
    oil.viewport(fixed(m.width),fixed(m.height),m.px,m.py,fixed(m.left),fixed(m.top),fixed(m.right),fixed(m.bottom))
    if (surface.width!==m.px || surface.height!==m.py) { surface.width=m.px; surface.height=m.py }
    scale=m.px/m.width
    c.setTransform(scale,0,0,m.py/m.height,0,0)
    c.textBaseline='middle'; c.imageSmoothingQuality='high'
  }
  function draw(layout:boolean):Inspection {
    if (layout) { strings.length=spans.length=1; guest().uiRender() }
    const count=strings.length
    text=new Set(); controls=[]
    try { oil.paint() } finally { strings.length=spans.length=count }
    return {text:[...text],controls}
  }
  function commit(value:string):number {
    const previous=input; input=value
    try { return oil.reactor_input(value.length) } finally { input=previous }
  }
  function clear() { strings.length=spans.length=1; labels.clear(); text.clear(); controls=[] }
  return {oil,configure,draw,graphics,string,commit,clear}
}
