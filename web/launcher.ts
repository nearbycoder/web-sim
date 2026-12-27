import {oilRefs} from '../runtime/oil-refs.mjs'
import makeLauncher from '../runtime/wasm/launcher.mjs'
import makeWebLauncherCore from '../runtime/wasm/web-launcher-core.mjs'
import { Bell, Boxes, Settings, Wifi, LockKeyhole, CloudDownload, createElement } from 'lucide'
import type { App, Display } from './types'
import type { Phone } from './system'
import { Paint, vertical, wallpaper } from './paint'
import type { Hardware } from './services'

const glyphs = { settings:Settings, notifications:Bell, library:Boxes, wifi:Wifi, lock:LockKeyhole, install:CloudDownload }
type Symbol = keyof typeof glyphs
const launcherCore=makeWebLauncherCore({})
const pictures = new Map<string,HTMLImageElement>()
export function loadPicture(src:string,ready:()=>void) {
  let image = pictures.get(src)
  if (!image) { image = new Image(); pictures.set(src,image); image.onload=ready; image.src=src }
  return image.complete && image.naturalWidth ? image : null
}
const glyphSources=new Map<string,string>()
export function glyph(p:Paint,kind:Symbol,x:number,y:number,size:number,ink:string,ready:()=>void) {
  const key=kind+' '+ink
  let src=glyphSources.get(key)
  if (!src) {
    const icon=createElement(glyphs[kind],{width:120,height:120,stroke:ink,'stroke-width':kind==='settings'?2.25:1.8})
    src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(new XMLSerializer().serializeToString(icon))
    glyphSources.set(key,src)
  }
  const image=loadPicture(src,ready)
  if (image) p.image(image,x-size/2,y-size/2,size,size)
}
function appArt(p:Paint,app:App,x:number,y:number,size:number,apple:boolean,ready:()=>void) {
  const image=loadPicture(app.icon || '/builds/'+app.id+'/icon.png',ready), r=size*(apple?.235:.5)
  if (image) p.image(image,x,y,size,size,r)
  else p.box(x,y,size,size,r,'#485b98')
}

// Pure home-screen grid, dock, badge, search and page-snap math lives in the
// web-launcher-core Wasm engine; expose small adapters for browser callers.
export const badgeVisible=(count:number)=>launcherCore.badge_visible(count)
export const badgeText=(count:number)=>launcherCore.badge_text(count)
export const gridColumns=(area:number,short:boolean,landscape:boolean)=>launcherCore.grid_columns(area,short,landscape)
export const searchMatches=(title:string,query:string)=>launcherCore.search_matches(title,query)
export const searchInput=(query:string,key:string,command='insert',limit=80)=>launcherCore.search_input(query,key,command,limit)
export const pageSnapIndex=(offset:number,velocity:number,pageSize:number,count:number,projection=.16)=>
  launcherCore.page_snap_index(offset,velocity,pageSize,count,projection)
export function homeLayout(width:number,height:number,left:number,right:number,top:number,bottom:number,
  apple:boolean,count:number,offset:number) {
  const limit=launcherCore.home_layout(width,height,left,right,top,bottom,apple,count,offset)
  const cells=launcherCore.cells
  return {
    limit,columns:Number(cells[0]),gridX:Number(cells[1]),span:Number(cells[2]),size:Number(cells[3]),
    rowHeight:Number(cells[4]),first:Number(cells[5]),last:Number(cells[6]),dockCenterX:Number(cells[7]),
    dockY:Number(cells[8]),dockWidth:Number(cells[9]),dockHeight:Number(cells[10]),dockRadius:Number(cells[11]),
    rows:Number(cells[13]),scroll:Number(cells[14]),widgetKind:Number(cells[21]),
  }
}

export type GlassStyle =
  | 'dock' | 'pill' | 'widget-light' | 'widget-dark'
  | 'notice' | 'notice-read' | 'notice-dark' | 'notice-read-dark'
  | 'alert-light' | 'alert-dark'
  | 'control-light' | 'control-dark'
  | 'row-light' | 'row-dark'
  | 'card-focus' | 'card' | 'rim-focus' | 'rim'
  | 'header-focus' | 'header' | 'close' | 'scrim-blur'

type GlassSpec = {
  blur?:string, bleed?:number,
  shadow?:{color:string,blur:number,y:number,base:string},
  fill?:[number,string][], fillFallback?:string,
  sheen?:[string,string], sheenRatio?:number,
  outer?:string,
  rim?:[number,string][], rimFallback?:string, rimWidth?:number,
}

let shellGlassScratch:HTMLCanvasElement|undefined
let shellGlassCtx:CanvasRenderingContext2D|null=null
function glassScratch(w:number,h:number):{canvas:HTMLCanvasElement,ctx:CanvasRenderingContext2D}|undefined {
  if (typeof document==='undefined'||typeof document.createElement!=='function') return
  if (!shellGlassScratch) {
    shellGlassScratch=document.createElement('canvas')
    shellGlassCtx=shellGlassScratch.getContext?.('2d')??null
  }
  if (!shellGlassCtx) return
  if (shellGlassScratch.width<w) shellGlassScratch.width=Math.max(w,shellGlassScratch.width*2,128)
  if (shellGlassScratch.height<h) shellGlassScratch.height=Math.max(h,shellGlassScratch.height*2,128)
  return {canvas:shellGlassScratch,ctx:shellGlassCtx}
}
function glassPath(c:CanvasRenderingContext2D,x:number,y:number,w:number,h:number,r:number) {
  c.beginPath()
  if (r>0 && typeof c.roundRect==='function') c.roundRect(x,y,w,h,r)
  else if (typeof c.rect==='function') c.rect(x,y,w,h)
}
function glassGradient(c:CanvasRenderingContext2D,x0:number,y0:number,x1:number,y1:number,stops:[number,string][],fallback:string) {
  if (typeof c.createLinearGradient!=='function') return fallback
  const g=c.createLinearGradient(x0,y0,x1,y1)
  if (!g || typeof g.addColorStop!=='function') return fallback
  for (const [offset,color] of stops) g.addColorStop(offset,color)
  return g
}
function sampleBackdrop(p:Paint,x:number,y:number,w:number,h:number,bleed:number) {
  const c=p.ctx
  if (typeof HTMLCanvasElement==='undefined'||!(p.canvas instanceof HTMLCanvasElement)) return
  if (p.canvas.width<=0 || p.canvas.height<=0 || typeof c.drawImage!=='function' || typeof c.clip!=='function') return
  if (!('filter' in c)) return
  const scaleX=p.m?.width ? p.m.px/p.m.width : 1, scaleY=p.m?.height ? p.m.py/p.m.height : 1
  const t=typeof c.getTransform==='function' ? c.getTransform() : {a:scaleX,b:0,c:0,d:scaleY,e:0,f:0}
  if (!(t.a>0 && t.d>0 && t.b===0 && t.c===0)) return
  const area=backdropArea
  area[0]=t.a;area[1]=t.d;area[2]=t.e;area[3]=t.f
  area[4]=x;area[5]=y;area[6]=w;area[7]=h
  area[8]=p.canvas.width;area[9]=p.canvas.height;area[10]=bleed
  if (!layout.backdrop_region()) return
  // Copy the output before any canvas callbacks can request a nested sample.
  const sx=area[0],sy=area[1],sw=area[2],sh=area[3],gw=area[4],gh=area[5]
  const dx=area[6],dy=area[7],dw=area[8],dh=area[9]
  const buf=glassScratch(gw,gh)
  if (!buf) return
  try {
    buf.ctx.filter='none'
    buf.ctx.clearRect(0,0,gw,gh)
    buf.ctx.drawImage(p.canvas,sx,sy,sw,sh,0,0,gw,gh)
    return {canvas:buf.canvas,gw,gh,dx,dy,dw,dh}
  } catch { return }
}
// iOS 26 Liquid Glass renderer for SpringBoard, Dock, App Switcher and
// system overlays. Samples live canvas backdrop when Canvas2D filter &
// offscreen canvases are available, and falls back gracefully on mock/headless contexts.
export function drawLiquidGlass(p:Paint,x:number,y:number,w:number,h:number,r:number,style:string) {
  if (!(w>0 && h>0)) return
  const spec=GLASS_SPECS[style as GlassStyle] ?? GLASS_SPECS.pill
  const c=p.ctx,rad=Math.max(0,Math.min(r,w/2,h/2)),scale=p.m?.scale ?? 1
  const sampled=spec.blur ? sampleBackdrop(p,x,y,w,h,spec.bleed ?? 14) : undefined
  const save=()=>typeof p.save==='function' ? p.save() : c.save?.()
  const restore=()=>typeof p.restore==='function' ? p.restore() : c.restore?.()
  save()
  try {
    if (spec.shadow) {
      save()
      try {
        c.shadowColor=spec.shadow.color
        c.shadowBlur=spec.shadow.blur*scale
        c.shadowOffsetX=0
        c.shadowOffsetY=spec.shadow.y*scale
        glassPath(c,x,y,w,h,rad)
        c.fillStyle=spec.shadow.base
        c.fill()
      } finally { restore() }
    }
    if (sampled && spec.blur) {
      save()
      try {
        glassPath(c,x,y,w,h,rad)
        c.clip()
        c.filter=spec.blur
        c.drawImage(sampled.canvas,0,0,sampled.gw,sampled.gh,sampled.dx,sampled.dy,sampled.dw,sampled.dh)
      } finally {
        c.filter='none'
        restore()
      }
    }
    if (spec.fill) {
      glassPath(c,x,y,w,h,rad)
      c.fillStyle=glassGradient(c,x,y,x+w*.25,y+h,spec.fill,spec.fillFallback ?? spec.fill[0][1])
      c.fill()
    }
    if (spec.sheen) {
      glassPath(c,x,y,w,h,rad)
      c.fillStyle=glassGradient(c,x,y,x,y+Math.max(1,h*(spec.sheenRatio ?? .4)),[[0,spec.sheen[0]],[1,spec.sheen[1]]],spec.sheen[0])
      c.fill()
    }
    if (spec.outer) {
      glassPath(c,x,y,w,h,rad)
      c.strokeStyle=spec.outer
      c.lineWidth=.65
      c.stroke()
    }
    if (spec.rim && w>1 && h>1) {
      glassPath(c,x+.5,y+.5,w-1,h-1,Math.max(0,rad-.5))
      c.strokeStyle=glassGradient(c,x,y,x+w,y+h,spec.rim,spec.rimFallback ?? spec.rim[0][1])
      c.lineWidth=spec.rimWidth ?? 1
      c.stroke()
    }
  } finally { restore() }
}

export type SystemPage = 'app'|'home'|'recents'|'lock'|'settings'|'notifications'|'library'|'clock'|'quick'
export type Launcher = {
  apps:App[],apple:boolean, hw:Hardware,badges:Record<string,number>,
  go:(page:SystemPage)=>void, launch:(app:App)=>void, refresh:()=>void,
}

// Wasm chooses positions, visibility, labels and hit areas. Keep canvas,
// localization and click callbacks inside this synchronous browser adapter.
type Panel={
  apple:boolean,refresh:()=>void,preview:(index:number)=>HTMLCanvasElement|null,
  icons:Record<string,(index:number)=>App|undefined>,labels:Record<string,(index:number)=>string>,
  checked:(key:string,index:number)=>boolean,actions:Record<string,(index:number)=>void>,toggle:(key:string)=>void,
}
type BoundPanel=Pick<Panel,'apple'|'preview'|'refresh'>&{rows:object,handle:number}
type LoadPanel=(page:string)=>{rows:object,preview:Panel['preview']}
type Surface={p:Paint,now:Date,hw?:Partial<Hardware>,model?:Launcher,panel?:Panel|BoundPanel,go?:Launcher['go'],load?:LoadPanel}
let current:Surface
const milli=(value:number)=>Math.round(value*1000), pt=(n:number)=>n/1000
const dateFormatters:Record<string,Intl.DateTimeFormat>={}
const dates:Record<string,Intl.DateTimeFormatOptions>={
  '@weekday':{weekday:'long'}, '@month':{month:'long',year:'numeric'}, '@date':{weekday:'short',month:'short',day:'numeric'},
  '@lockdate':{weekday:'long',month:'long',day:'numeric'}, '@full':{dateStyle:'full'},
}
export function simulatedDate(hw?:Partial<Hardware>):Date {
  return typeof hw?.clockMs === 'number' && Number.isFinite(hw.clockMs) ? new Date(hw.clockMs) : new Date()
}
function activeHardware():Partial<Hardware>|undefined {
  return current?.hw ?? current?.model?.hw
}
function clockParts(now:Date,hw?:Partial<Hardware>):{hour:number,minute:number,second:number} {
  const tz = hw?.timeZone && hw.timeZone !== 'system' ? hw.timeZone : undefined
  if (!tz) return { hour:now.getHours(), minute:now.getMinutes(), second:now.getSeconds() }
  try {
    const parts = new Intl.DateTimeFormat('en-US',{
      hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',timeZone:tz,
    }).formatToParts(now)
    const get = (t:string) => Number(parts.find(p=>p.type===t)?.value ?? 0)
    return { hour:get('hour')%24, minute:get('minute'), second:get('second') }
  } catch {
    return { hour:now.getHours(), minute:now.getMinutes(), second:now.getSeconds() }
  }
}
function label(value:string,index=0):string {
  const {now,model,panel}=current
  const hw = activeHardware()
  if (value==='@time') return time(now,hw)
  if (value==='@day') {
    const tz = hw?.timeZone && hw.timeZone !== 'system' ? hw.timeZone : undefined
    if (tz) {
      try { return new Intl.DateTimeFormat(hw?.locale || 'en-US',{day:'numeric',timeZone:tz}).format(now) } catch {}
    }
    return String(now.getDate())
  }
  if (value==='@battery') return read(()=>layout.battery_label(model!.hw.charging,model!.hw.battery))
  if (dates[value]) {
    const locale = hw?.locale || 'en-US'
    const tz = hw?.timeZone && hw.timeZone !== 'system' ? hw.timeZone : undefined
    const key = value+'|'+locale+'|'+(tz ?? 'system')
    let format = dateFormatters[key]
    if (!format) {
      try { format = dateFormatters[key] = new Intl.DateTimeFormat(locale,{...dates[value],...(tz?{timeZone:tz}:{})}) }
      catch { format = dateFormatters[key] = new Intl.DateTimeFormat('en-US',dates[value]) }
    }
    const s=format.format(now)
    return value==='@weekday'?s.toUpperCase():s
  }
  return panel && value.includes('@') ? value.replace(/@([a-z]+)/g,(_,key)=>
    'rows' in panel ? refs[layout.row_label(panel.handle,key,index)] : panel.labels[key](index)) : value
}
function rowAction(model:Panel|BoundPanel,key:string,i:number) {
  if ('rows' in model) return ()=>call((r:number)=>layout.select_row(r,key,i),model.rows)
  const perform=model.actions[key]
  return perform ? ()=>perform(i) : ()=>model.toggle(key)
}
// Synchronous shell commands borrow their models. Nested redraws and
// exceptions retire just the inner handles, without invalidating the caller.
const {refs,pin,call,value:read,access,methods}=oilRefs()
export {call as runShell,read as readShell,layout as shell}
const floats=new Float64Array(1),words=new BigUint64Array(floats.buffer)
const launcherHost={
  now_ms:()=>Date.now(),
  create_node(parent:number,tag:string,css:string,label:string) {
    const node=document.createElement(tag)
    if (css) node.className=css
    if (label) node.textContent=label
    if (parent) refs[parent].append(node)
    return pin(node)
  },
  bind_control(view:number,field:number,event:string,command:string) {
    const owner=refs[view],node=refs[field]
    node[event]=(e:Event)=>call((v:number,n:number,ev:number)=>layout.control_event(v,n,ev,command),owner,node,e)
  },
  attribute:(i:number,name:string,value:string)=>refs[i].setAttribute(name,value),
  active_element:()=>pin(document.activeElement),
  set_active:(i:number,on:boolean)=>refs[i].classList?.toggle?.('active',on),
  numeric:(i:number)=>pin(Number(refs[i])),is_finite:(i:number)=>Number.isFinite(refs[i]),
  json_text:(i:number)=>pin(JSON.stringify(refs[i])),
  fraction:(n:number)=>pin(pt(n)),
  float_bits:(i:number)=>{floats[0]=refs[i];return words[0]},
  fixed_text:(i:number,places:number)=>pin(refs[i].toFixed(places)),
  rounded_text:(i:number)=>pin(String(Math.round(refs[i]))),
  ...access,...methods,literal:pin,unsigned_value:(i:number)=>refs[i],
  signed_value:(i:number)=>refs[i],fixed_field:(i:number,key:string)=>milli(refs[i][key]),
  prepare_panel(page:string) {
    const {apple,refresh}=current.model!,{rows,preview}=current.load!(page),handle=pin(rows)
    current.panel={apple,refresh,rows,preview,handle}
    return handle
  },
  backdrop:(m:number,apple:boolean)=>pin(wallpaper(refs[m],apple)),
  draw_image:(i:number,x:number,y:number,w:number,h:number,r:number)=>current.p.image(refs[i],pt(x),pt(y),pt(w),pt(h),pt(r)),
  clip_banner:(height:number)=>{current.p.canvas.style.clipPath='inset(0 0 calc(100% - '+pt(height)+'px) 0)'},
  monotonic_time:()=>milli(performance.now()),
  pretty_time:(i:number)=>pin(time(new Date(refs[i]),activeHardware())),
  digits:(n:number)=>pin(String(n).padStart(2,'0')),
  visible_ids:(i:number)=>pin(new Set(refs[i].keys())),
  fail:(message:string)=>{throw new Error(message)},
  active_rows:()=>current.panel && 'handle' in current.panel ? current.panel.handle : 0,
  compose_capture(under:number,over:number) {
    const a:HTMLCanvasElement=refs[under],b:HTMLCanvasElement=refs[over],out=document.createElement('canvas')
    out.width=b.width; out.height=b.height
    const c=out.getContext('2d')!
    c.drawImage(a,0,0,out.width,out.height); c.drawImage(b,0,0)
    return pin(out)
  },
  draw_caption(value:string,i:number,x:number,y:number,size:number,weight:number,ink:string,align:CanvasTextAlign|'wrap',width:number,app:number) {
    const {p}=current,title=app ? refs[app].title : label(value,i)
    if (align==='wrap') p.wrap(title,pt(x),pt(y),pt(width),pt(size),weight,ink)
    else p.label(title,pt(x),pt(y),pt(size),weight,ink,align,pt(width))
  },
  bind_action(key:string,i:number,title:string,x:number,y:number,w:number,h:number,app:number) {
    const {p}=current,model=current.panel!,name=app ? title.replace(/@[a-z]+/g,()=>refs[app].title) : label(title,i)
    p.hit(name,pt(x),pt(y),pt(w),pt(h),rowAction(model,key,i),key)
  },
  draw_art(source:string,i:number,x:number,y:number,size:number,entry:number) {
    const model=current.panel!,app=entry ? refs[entry] : 'rows' in model ? refs[layout.row_icon(model.handle,source,i)] : model.icons[source](i)
    if (app) appArt(current.p,app,pt(x),pt(y),pt(size),model.apple,model.refresh)
  },
  checked:(key:string,i:number)=>'rows' in current.panel! ? layout.row_checked(current.panel.handle,key,i) : current.panel!.checked(key,i),
  preview_image:(i:number)=>pin(current.panel!.preview(i)),
  box(x:number,y:number,w:number,h:number,r:number,fill:string,stroke:string) {
    const {p}=current,ink=fill.includes(' ')?vertical(p.ctx,pt(h),fill.split(' '),pt(y)):fill
    p.box(pt(x),pt(y),pt(w),pt(h),pt(r),ink,stroke||undefined)
  },
  glass(x:number,y:number,w:number,h:number,r:number,style:string) {
    drawLiquidGlass(current.p,pt(x),pt(y),pt(w),pt(h),pt(r),style)
  },
  line:(x:number,y:number,u:number,v:number,ink:string,weight:number)=>current.p.line(pt(x),pt(y),pt(u),pt(v),ink,pt(weight)),
  text:(value:string,x:number,y:number,size:number,weight:number,ink:string,center:boolean)=>
    current.p.label(label(value),pt(x),pt(y),pt(size),weight,ink,center?'center':'left'),
  symbol:(name:Symbol,x:number,y:number,size:number,ink:string)=>glyph(current.p,name,pt(x),pt(y),pt(size),ink,(current.model||current.panel)!.refresh),
  local_seconds:()=>{const p=clockParts(current.now,activeHardware());return p.hour*3600+p.minute*60+p.second},
  radial_line(x:number,y:number,angle:number,start:number,end:number,ink:string,weight:number) {
    const a=angle*Math.PI/360,dx=Math.sin(a),dy=-Math.cos(a)
    current.p.line(pt(x+dx*start),pt(y+dy*start),pt(x+dx*end),pt(y+dy*end),ink,pt(weight))
  },
  radial_number(x:number,y:number,angle:number,r:number,n:number,size:number,ink:string) {
    const a=angle*Math.PI/360
    current.p.label(String(n),pt(x+r*Math.sin(a)),pt(y-r*Math.cos(a)),pt(size),530,ink,'center')
  },
  wifi(x:number,y:number,ink:string) {
    const p=current.p,c=p.ctx
    if (p.setLineCap) p.setLineCap('round'); else c.lineCap='round'
    if (p.setLineWidth) p.setLineWidth(1.65); else c.lineWidth=1.65
    if (p.setStroke) p.setStroke(ink); else c.strokeStyle=ink
    for (const r of [3,6,9]) {
      c.beginPath();c.arc(pt(x),pt(y),r,Math.PI*1.235,Math.PI*1.765);c.stroke()
    }
  },
  hit(route:SystemPage,title:string,x:number,y:number,w:number,h:number) {
    const {p,go}=current
    p.hit(title||layout.page_name(route),pt(x),pt(y),pt(w),pt(h),()=>go!(route))
  },
  clip(top:number,bottom:number) {
    const p=current.p,c=p.ctx
    if (p.save) p.save(); else c.save()
    c.beginPath();c.rect(0,pt(top),p.m.width,pt(bottom-top));c.clip()
  },
  restore:()=>{const p=current.p;if (p.restore) p.restore(); else p.ctx.restore()},
  icon(index:number,x:number,y:number,size:number) {
    const {p,model}=current,c=p.ctx,app=model!.apps[index]
    const lx=pt(x),ly=pt(y),ld=pt(size)
    if (p.save) p.save(); else c.save()
    c.shadowColor='rgba(3,10,30,.28)';c.shadowOffsetY=2;c.shadowBlur=8
    appArt(p,app,lx,ly,ld,model!.apple,model!.refresh)
    if (p.restore) p.restore(); else c.restore()
    if (model!.apple && ld>2) {
      const r=ld*.235
      if (p.save) p.save(); else c.save()
      glassPath(c,lx+.5,ly+.5,ld-1,ld-1,Math.max(0,r-.5))
      c.strokeStyle=glassGradient(c,lx,ly,lx+ld,ly+ld,[[0,'rgba(255,255,255,0.34)'],[.5,'rgba(255,255,255,0.06)'],[1,'rgba(255,255,255,0.18)']],'rgba(255,255,255,0.20)')
      c.lineWidth=.75
      c.stroke()
      if (p.restore) p.restore(); else c.restore()
    }
    return launcherCore.badge_visible(model!.badges[app.id] ?? 0)
  },
  app_text(index:number,badge:boolean,x:number,y:number,size:number,w:number) {
    const {p,model}=current,c=p.ctx,app=model!.apps[index]
    if (p.save) p.save(); else c.save()
    if (!badge) { c.shadowColor='#0e1432b0';c.shadowBlur=4;c.shadowOffsetY=1 }
    p.label(badge?launcherCore.badge_text(model!.badges[app.id] ?? 0):app.title,pt(x),pt(y),pt(size),badge?550:500,'white','center',pt(w))
    if (p.restore) p.restore(); else c.restore()
  },
  app_hit(index:number,x:number,y:number,w:number,h:number) {
    const {p,model}=current,app=model!.apps[index]
    p.hit(app.title,pt(x),pt(y),pt(w),pt(h),()=>model!.launch(app))
  },
}
// Stateful controls get independent Wasm cells but reuse the compiled module
// and synchronous host bindings. No active component is kept in a global.
export const newShell=()=>makeLauncher(launcherHost)
const layout=newShell()
const backdropArea=new Float64Array(layout.cells.buffer,layout.cells.byteOffset+64*8,11)
export const GLASS_SPECS:Record<GlassStyle,GlassSpec>=read(layout.glass_materials)
export const pageNames = Object.fromEntries(layout.page_ids().split('|').map((k:SystemPage)=>[k,layout.page_name(k)])) as Record<SystemPage,string>
export function time(now?:Date,hw?:Partial<Hardware>):string {
  const d = now ?? simulatedDate(hw)
  const locale = hw?.locale || 'en-US'
  const tz = hw?.timeZone && hw.timeZone !== 'system' ? hw.timeZone : undefined
  const h24 = hw?.hour24
  if (!hw || (locale === 'en-US' && !tz && h24 == null)) {
    return read(()=>layout.format_time(d.getHours(),d.getMinutes()))
  }
  try {
    const opts:Intl.DateTimeFormatOptions = {
      hour: h24 === true ? '2-digit' : 'numeric',
      minute: '2-digit',
      ...(h24 === true ? { hourCycle: 'h23' } : h24 === false ? { hourCycle: 'h12' } : {}),
      ...(tz ? { timeZone: tz } : {}),
    }
    const parts = new Intl.DateTimeFormat(locale, opts).formatToParts(d)
    const formatted = parts
      .filter(p => p.type === 'hour' || p.type === 'minute' || (p.type === 'literal' && p.value.trim() === ':'))
      .map(p => p.value)
      .join('')
    if (formatted) return formatted
  } catch {}
  return read(()=>layout.format_time(d.getHours(),d.getMinutes()))
}
function draw<T>(surface:Omit<Surface,'now'>,paint:()=>T):T {
  const previous=current; current={...surface,now:simulatedDate(surface.hw ?? surface.model?.hw)}
  try { return paint() } finally { current=previous }
}
export function compose(p:Paint,phone:Phone,cache:object,model:Launcher,load:LoadPanel) {
  const oil=phone.services.oil
  draw({p,model,hw:model.hw,go:model.go,load},()=>call((owner:number,m:number,hw:number,bg:number)=>
    layout.compose(owner,m,hw,bg,model.apple,model.apps.length,phone.page,oil.overlay(),phone.services.prompt?.permission??'',oil.shell_ink()),
    phone,p.m,model.hw,cache))
}
export function launcher(p:Paint,model:Launcher,offset:number):number {
  const m=p.m
  return draw({p,model,hw:model.hw,go:model.go},()=>layout.home(milli(m.width),milli(m.height),milli(m.left),milli(m.right),milli(m.top),milli(m.bottom),
    model.apple,model.apps.length,milli(offset))/1000)
}
export function status(p:Paint,m:Display,apple:boolean,hw:Hardware,ink:string,page:SystemPage='app',go?:Launcher['go']) {
  const effectiveOnline = hw.online && !hw.airplane && hw.networkProfile !== 'offline'
  draw({p,hw,go},()=>layout.status(milli(m.width),milli(m.height),milli(m.top),milli(m.bottom),m.pad,m.right===84,m.open,apple,
    page,hw.battery,hw.charging,effectiveOnline,hw.wifi,hw.airplane,!!hw.lowPower,ink))
}
type Layout = {
  page:SystemPage|'permission'|'banner', dark:boolean, scroll:number, apps:number, offers:number, notes:number,
  tasks:number, focus:number, permission?:string
}
export function panel(p:Paint,model:Panel,values:Layout):number {
  const m=p.m
  return draw({p,panel:model},()=>layout.panel(values.page,milli(m.width),milli(m.height),milli(m.left),milli(m.right),milli(m.top),milli(m.bottom),
    model.apple,values.dark,milli(values.scroll),values.apps,values.offers,values.notes,values.tasks,values.focus,values.permission??'')/1000)
}
