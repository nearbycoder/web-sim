import {oilRefs} from '../runtime/oil-refs.mjs'
import makeLauncher from '../runtime/wasm/launcher.mjs'
import { Bell, Boxes, Settings, Wifi, LockKeyhole, CloudDownload, createElement } from 'lucide'
import type { App, Display } from './types'
import type { Phone } from './system'
import { Paint, vertical, wallpaper } from './paint'
import type { Hardware } from './services'

const glyphs = { settings:Settings, notifications:Bell, library:Boxes, wifi:Wifi, lock:LockKeyhole, install:CloudDownload }
type Symbol = keyof typeof glyphs
const pictures = new Map<string,HTMLImageElement>()
export function loadPicture(src:string,ready:()=>void) {
  let image = pictures.get(src)
  if (!image) { image = new Image(); pictures.set(src,image); image.onload=ready; image.src=src }
  return image.complete && image.naturalWidth ? image : null
}
export function glyph(p:Paint,kind:Symbol,x:number,y:number,size:number,ink:string,ready:()=>void) {
  const icon=createElement(glyphs[kind],{width:120,height:120,stroke:ink,'stroke-width':kind==='settings'?2.25:1.8})
  const image=loadPicture('data:image/svg+xml;charset=utf-8,'+encodeURIComponent(new XMLSerializer().serializeToString(icon)),ready)
  if (image) p.image(image,x-size/2,y-size/2,size,size)
}
function appArt(p:Paint,app:App,x:number,y:number,size:number,apple:boolean,ready:()=>void) {
  const image=loadPicture(app.icon || '/builds/'+app.id+'/icon.png',ready), r=size*(apple?.235:.5)
  if (image) p.image(image,x,y,size,size,r)
  else p.box(x,y,size,size,r,'#485b98')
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

export const GLASS_SPECS:Record<GlassStyle,GlassSpec>={
  dock:{
    blur:'blur(18px) saturate(190%) brightness(1.08)',bleed:18,
    shadow:{color:'rgba(8,14,38,0.24)',blur:22,y:8,base:'rgba(255,255,255,0.18)'},
    fill:[[0,'rgba(255,255,255,0.34)'],[.5,'rgba(226,236,255,0.24)'],[1,'rgba(202,216,255,0.20)']],
    fillFallback:'rgba(232,240,255,0.26)',
    sheen:['rgba(255,255,255,0.30)','rgba(255,255,255,0)'],sheenRatio:.42,
    outer:'rgba(255,255,255,0.16)',
    rim:[[0,'rgba(255,255,255,0.78)'],[.46,'rgba(255,255,255,0.20)'],[1,'rgba(255,255,255,0.52)']],
    rimFallback:'rgba(255,255,255,0.55)',rimWidth:1.1,
  },
  pill:{
    blur:'blur(14px) saturate(180%) brightness(1.08)',bleed:14,
    shadow:{color:'rgba(8,14,38,0.18)',blur:14,y:4,base:'rgba(255,255,255,0.14)'},
    fill:[[0,'rgba(255,255,255,0.30)'],[1,'rgba(230,238,255,0.20)']],
    fillFallback:'rgba(240,244,255,0.24)',
    sheen:['rgba(255,255,255,0.26)','rgba(255,255,255,0)'],sheenRatio:.48,
    rim:[[0,'rgba(255,255,255,0.72)'],[.48,'rgba(255,255,255,0.18)'],[1,'rgba(255,255,255,0.44)']],
    rimFallback:'rgba(255,255,255,0.48)',rimWidth:1,
  },
  'widget-light':{
    blur:'blur(16px) saturate(165%) brightness(1.05)',bleed:16,
    shadow:{color:'rgba(10,14,32,0.20)',blur:22,y:8,base:'rgba(255,255,255,0.38)'},
    fill:[[0,'rgba(255,255,255,0.88)'],[.55,'rgba(250,251,255,0.82)'],[1,'rgba(244,246,252,0.78)']],
    fillFallback:'rgba(250,251,255,0.84)',
    sheen:['rgba(255,255,255,0.45)','rgba(255,255,255,0)'],sheenRatio:.38,
    outer:'rgba(16,20,40,0.08)',
    rim:[[0,'rgba(255,255,255,0.96)'],[.48,'rgba(255,255,255,0.44)'],[1,'rgba(255,255,255,0.70)']],
    rimFallback:'rgba(255,255,255,0.72)',rimWidth:1,
  },
  'widget-dark':{
    blur:'blur(16px) saturate(175%) brightness(0.95)',bleed:16,
    shadow:{color:'rgba(4,6,18,0.34)',blur:24,y:8,base:'rgba(20,22,30,0.36)'},
    fill:[[0,'rgba(30,32,40,0.80)'],[.55,'rgba(22,24,31,0.76)'],[1,'rgba(16,18,24,0.72)']],
    fillFallback:'rgba(22,24,31,0.76)',
    sheen:['rgba(255,255,255,0.14)','rgba(255,255,255,0)'],sheenRatio:.36,
    rim:[[0,'rgba(255,255,255,0.44)'],[.46,'rgba(255,255,255,0.10)'],[1,'rgba(255,255,255,0.26)']],
    rimFallback:'rgba(255,255,255,0.28)',rimWidth:1,
  },
  notice:{
    blur:'blur(18px) saturate(180%) brightness(1.06)',bleed:16,
    shadow:{color:'rgba(10,14,32,0.16)',blur:20,y:7,base:'rgba(255,255,255,0.34)'},
    fill:[[0,'rgba(255,255,255,0.86)'],[.55,'rgba(249,250,254,0.80)'],[1,'rgba(242,245,252,0.75)']],
    fillFallback:'rgba(250,251,255,0.82)',
    sheen:['rgba(255,255,255,0.42)','rgba(255,255,255,0)'],sheenRatio:.40,
    outer:'rgba(14,18,36,0.08)',
    rim:[[0,'rgba(255,255,255,0.94)'],[.48,'rgba(255,255,255,0.38)'],[1,'rgba(255,255,255,0.68)']],
    rimFallback:'rgba(255,255,255,0.68)',rimWidth:1,
  },
  'notice-read':{
    blur:'blur(16px) saturate(165%) brightness(1.03)',bleed:14,
    shadow:{color:'rgba(10,14,32,0.11)',blur:14,y:5,base:'rgba(235,239,248,0.26)'},
    fill:[[0,'rgba(238,242,250,0.76)'],[1,'rgba(226,232,244,0.68)']],
    fillFallback:'rgba(232,237,247,0.72)',
    sheen:['rgba(255,255,255,0.30)','rgba(255,255,255,0)'],sheenRatio:.36,
    outer:'rgba(14,18,36,0.07)',
    rim:[[0,'rgba(255,255,255,0.82)'],[.5,'rgba(255,255,255,0.28)'],[1,'rgba(255,255,255,0.52)']],
    rimFallback:'rgba(255,255,255,0.54)',rimWidth:.9,
  },
  'notice-dark':{
    blur:'blur(18px) saturate(185%) brightness(1.02)',bleed:16,
    shadow:{color:'rgba(0,0,0,0.36)',blur:22,y:8,base:'rgba(32,34,42,0.34)'},
    fill:[[0,'rgba(50,52,62,0.80)'],[.55,'rgba(38,40,48,0.76)'],[1,'rgba(28,30,38,0.72)']],
    fillFallback:'rgba(38,40,48,0.76)',
    sheen:['rgba(255,255,255,0.12)','rgba(255,255,255,0)'],sheenRatio:.38,
    rim:[[0,'rgba(255,255,255,0.38)'],[.46,'rgba(255,255,255,0.10)'],[1,'rgba(255,255,255,0.22)']],
    rimFallback:'rgba(255,255,255,0.24)',rimWidth:1,
  },
  'notice-read-dark':{
    blur:'blur(16px) saturate(170%) brightness(0.98)',bleed:14,
    shadow:{color:'rgba(0,0,0,0.26)',blur:16,y:5,base:'rgba(24,26,33,0.28)'},
    fill:[[0,'rgba(38,40,48,0.68)'],[1,'rgba(26,28,35,0.62)']],
    fillFallback:'rgba(32,34,42,0.65)',
    sheen:['rgba(255,255,255,0.08)','rgba(255,255,255,0)'],sheenRatio:.34,
    rim:[[0,'rgba(255,255,255,0.28)'],[.5,'rgba(255,255,255,0.07)'],[1,'rgba(255,255,255,0.16)']],
    rimFallback:'rgba(255,255,255,0.18)',rimWidth:.9,
  },
  'alert-light':{
    blur:'blur(20px) saturate(185%) brightness(1.06)',bleed:20,
    shadow:{color:'rgba(8,10,24,0.24)',blur:34,y:14,base:'rgba(255,255,255,0.40)'},
    fill:[[0,'rgba(255,255,255,0.90)'],[.55,'rgba(248,250,254,0.85)'],[1,'rgba(242,245,252,0.82)']],
    fillFallback:'rgba(250,251,255,0.86)',
    sheen:['rgba(255,255,255,0.48)','rgba(255,255,255,0)'],sheenRatio:.36,
    outer:'rgba(14,18,36,0.09)',
    rim:[[0,'rgba(255,255,255,0.98)'],[.46,'rgba(255,255,255,0.45)'],[1,'rgba(255,255,255,0.74)']],
    rimFallback:'rgba(255,255,255,0.76)',rimWidth:1.1,
  },
  'alert-dark':{
    blur:'blur(20px) saturate(190%) brightness(1.02)',bleed:20,
    shadow:{color:'rgba(0,0,0,0.50)',blur:38,y:16,base:'rgba(28,30,38,0.40)'},
    fill:[[0,'rgba(48,50,60,0.86)'],[.55,'rgba(36,38,46,0.82)'],[1,'rgba(28,30,37,0.80)']],
    fillFallback:'rgba(36,38,46,0.84)',
    sheen:['rgba(255,255,255,0.14)','rgba(255,255,255,0)'],sheenRatio:.34,
    rim:[[0,'rgba(255,255,255,0.42)'],[.46,'rgba(255,255,255,0.11)'],[1,'rgba(255,255,255,0.26)']],
    rimFallback:'rgba(255,255,255,0.28)',rimWidth:1.1,
  },
  'control-light':{
    shadow:{color:'rgba(12,14,32,0.08)',blur:10,y:3,base:'rgba(255,255,255,0.34)'},
    fill:[[0,'rgba(255,255,255,0.82)'],[1,'rgba(238,242,250,0.72)']],
    fillFallback:'rgba(244,247,252,0.78)',
    sheen:['rgba(255,255,255,0.42)','rgba(255,255,255,0)'],sheenRatio:.46,
    outer:'rgba(14,18,36,0.08)',
    rim:[[0,'rgba(255,255,255,0.94)'],[.5,'rgba(255,255,255,0.38)'],[1,'rgba(120,126,148,0.18)']],
    rimFallback:'rgba(255,255,255,0.65)',rimWidth:.9,
  },
  'control-dark':{
    shadow:{color:'rgba(0,0,0,0.28)',blur:12,y:4,base:'rgba(38,40,50,0.30)'},
    fill:[[0,'rgba(56,58,70,0.78)'],[1,'rgba(40,42,52,0.70)']],
    fillFallback:'rgba(48,50,60,0.74)',
    sheen:['rgba(255,255,255,0.12)','rgba(255,255,255,0)'],sheenRatio:.44,
    rim:[[0,'rgba(255,255,255,0.34)'],[.5,'rgba(255,255,255,0.10)'],[1,'rgba(255,255,255,0.20)']],
    rimFallback:'rgba(255,255,255,0.22)',rimWidth:.9,
  },
  'row-light':{
    shadow:{color:'rgba(14,18,36,0.05)',blur:8,y:2,base:'rgba(255,255,255,0.50)'},
    fill:[[0,'rgba(255,255,255,0.96)'],[1,'rgba(251,252,255,0.92)']],
    fillFallback:'rgba(255,255,255,0.95)',
    sheen:['rgba(255,255,255,0.50)','rgba(255,255,255,0)'],sheenRatio:.32,
    outer:'rgba(14,18,36,0.06)',
    rim:[[0,'rgba(255,255,255,0.95)'],[1,'rgba(14,18,36,0.05)']],
    rimFallback:'rgba(255,255,255,0.70)',rimWidth:.8,
  },
  'row-dark':{
    shadow:{color:'rgba(0,0,0,0.22)',blur:10,y:2,base:'rgba(34,35,44,0.34)'},
    fill:[[0,'rgba(42,43,52,0.90)'],[1,'rgba(34,35,43,0.86)']],
    fillFallback:'rgba(38,39,48,0.88)',
    sheen:['rgba(255,255,255,0.07)','rgba(255,255,255,0)'],sheenRatio:.30,
    rim:[[0,'rgba(255,255,255,0.20)'],[.5,'rgba(255,255,255,0.06)'],[1,'rgba(255,255,255,0.12)']],
    rimFallback:'rgba(255,255,255,0.14)',rimWidth:.8,
  },
  'card-focus':{
    blur:'blur(16px) saturate(180%) brightness(1.06)',bleed:16,
    shadow:{color:'rgba(4,6,20,0.44)',blur:34,y:14,base:'rgba(255,255,255,0.14)'},
    fill:[[0,'rgba(255,255,255,0.24)'],[.5,'rgba(220,232,255,0.14)'],[1,'rgba(200,215,255,0.10)']],
    fillFallback:'rgba(230,238,255,0.16)',
    rim:[[0,'rgba(255,255,255,0.74)'],[.46,'rgba(255,255,255,0.18)'],[1,'rgba(255,255,255,0.46)']],
    rimFallback:'rgba(255,255,255,0.48)',rimWidth:1.2,
  },
  card:{
    blur:'blur(12px) saturate(160%) brightness(1.02)',bleed:12,
    shadow:{color:'rgba(4,6,20,0.26)',blur:18,y:6,base:'rgba(255,255,255,0.08)'},
    fill:[[0,'rgba(255,255,255,0.14)'],[1,'rgba(200,215,255,0.06)']],
    fillFallback:'rgba(220,230,255,0.10)',
    rim:[[0,'rgba(255,255,255,0.38)'],[.5,'rgba(255,255,255,0.09)'],[1,'rgba(255,255,255,0.22)']],
    rimFallback:'rgba(255,255,255,0.24)',rimWidth:1,
  },
  'rim-focus':{
    sheen:['rgba(255,255,255,0.14)','rgba(255,255,255,0)'],sheenRatio:.14,
    rim:[[0,'rgba(255,255,255,0.72)'],[.42,'rgba(255,255,255,0.14)'],[1,'rgba(255,255,255,0.42)']],
    rimFallback:'rgba(255,255,255,0.44)',rimWidth:1.15,
  },
  rim:{
    rim:[[0,'rgba(255,255,255,0.36)'],[.46,'rgba(255,255,255,0.08)'],[1,'rgba(255,255,255,0.20)']],
    rimFallback:'rgba(255,255,255,0.22)',rimWidth:.9,
  },
  'header-focus':{
    blur:'blur(14px) saturate(180%) brightness(1.06)',bleed:12,
    shadow:{color:'rgba(4,6,20,0.24)',blur:14,y:4,base:'rgba(255,255,255,0.10)'},
    fill:[[0,'rgba(255,255,255,0.24)'],[1,'rgba(220,230,255,0.13)']],
    fillFallback:'rgba(235,242,255,0.18)',
    sheen:['rgba(255,255,255,0.20)','rgba(255,255,255,0)'],sheenRatio:.46,
    rim:[[0,'rgba(255,255,255,0.64)'],[.48,'rgba(255,255,255,0.16)'],[1,'rgba(255,255,255,0.36)']],
    rimFallback:'rgba(255,255,255,0.38)',rimWidth:1,
  },
  header:{
    blur:'blur(12px) saturate(165%) brightness(1.02)',bleed:10,
    fill:[[0,'rgba(255,255,255,0.14)'],[1,'rgba(220,230,255,0.07)']],
    fillFallback:'rgba(230,238,255,0.10)',
    rim:[[0,'rgba(255,255,255,0.34)'],[.5,'rgba(255,255,255,0.08)'],[1,'rgba(255,255,255,0.18)']],
    rimFallback:'rgba(255,255,255,0.20)',rimWidth:.9,
  },
  close:{
    blur:'blur(14px) saturate(180%) brightness(1.06)',bleed:12,
    shadow:{color:'rgba(4,6,20,0.24)',blur:12,y:4,base:'rgba(255,255,255,0.12)'},
    fill:[[0,'rgba(255,255,255,0.26)'],[1,'rgba(230,238,255,0.14)']],
    fillFallback:'rgba(240,244,255,0.20)',
    sheen:['rgba(255,255,255,0.22)','rgba(255,255,255,0)'],sheenRatio:.5,
    rim:[[0,'rgba(255,255,255,0.68)'],[.48,'rgba(255,255,255,0.18)'],[1,'rgba(255,255,255,0.40)']],
    rimFallback:'rgba(255,255,255,0.42)',rimWidth:1,
  },
  'scrim-blur':{
    blur:'blur(12px) saturate(150%) brightness(0.92)',bleed:0,
    fill:[[0,'rgba(12,16,34,0.58)'],[1,'rgba(8,11,26,0.66)']],
    fillFallback:'rgba(10,14,30,0.62)',
  },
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
  const bx=bleed*t.a,by=bleed*t.d
  const sx=Math.max(0,Math.floor(t.a*x+t.e-bx))
  const sy=Math.max(0,Math.floor(t.d*y+t.f-by))
  const sx2=Math.min(p.canvas.width,Math.ceil(t.a*(x+w)+t.e+bx))
  const sy2=Math.min(p.canvas.height,Math.ceil(t.d*(y+h)+t.f+by))
  const sw=sx2-sx,sh=sy2-sy
  if (sw<=0 || sh<=0) return
  const gw=Math.max(1,Math.round(sw*.5)),gh=Math.max(1,Math.round(sh*.5))
  const buf=glassScratch(gw,gh)
  if (!buf) return
  try {
    buf.ctx.filter='none'
    buf.ctx.clearRect(0,0,gw,gh)
    buf.ctx.drawImage(p.canvas,sx,sy,sw,sh,0,0,gw,gh)
    return {canvas:buf.canvas,gw,gh,dx:(sx-t.e)/t.a,dy:(sy-t.f)/t.d,dw:sw/t.a,dh:sh/t.d}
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
      c.shadowColor=spec.shadow.color
      c.shadowBlur=spec.shadow.blur*scale
      c.shadowOffsetX=0
      c.shadowOffsetY=spec.shadow.y*scale
      glassPath(c,x,y,w,h,rad)
      c.fillStyle=spec.shadow.base
      c.fill()
      restore()
    }
    if (sampled && spec.blur) {
      save()
      glassPath(c,x,y,w,h,rad)
      c.clip()
      c.filter=spec.blur
      c.drawImage(sampled.canvas,0,0,sampled.gw,sampled.gh,sampled.dx,sampled.dy,sampled.dw,sampled.dh)
      c.filter='none'
      restore()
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
type Surface={p:Paint,now:Date,model?:Launcher,panel?:Panel|BoundPanel,go?:Launcher['go'],load?:LoadPanel}
let current:Surface
const milli=(value:number)=>Math.round(value*1000), pt=(n:number)=>n/1000
const dates:Record<string,Intl.DateTimeFormatOptions>={
  '@weekday':{weekday:'long'}, '@month':{month:'long',year:'numeric'}, '@date':{weekday:'short',month:'short',day:'numeric'},
  '@lockdate':{weekday:'long',month:'long',day:'numeric'}, '@full':{dateStyle:'full'},
}
function label(value:string,index=0):string {
  const {now,model,panel}=current
  if (value==='@time') return time(now)
  if (value==='@day') return String(now.getDate())
  if (value==='@battery') return read(()=>layout.battery_label(model!.hw.charging,model!.hw.battery))
  if (dates[value]) { const s=now.toLocaleDateString('en-US',dates[value]); return value==='@weekday'?s.toUpperCase():s }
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
const layout=makeLauncher({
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
  pretty_time:(i:number)=>{const d=new Date(refs[i]);return layout.format_time(d.getHours(),d.getMinutes())},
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
  local_seconds:()=>{const {now}=current;return now.getHours()*3600+now.getMinutes()*60+now.getSeconds()},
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
    return !!model!.badges[app.id]
  },
  app_text(index:number,badge:boolean,x:number,y:number,size:number,w:number) {
    const {p,model}=current,c=p.ctx,app=model!.apps[index]
    if (p.save) p.save(); else c.save()
    if (!badge) { c.shadowColor='#0e1432b0';c.shadowBlur=4;c.shadowOffsetY=1 }
    p.label(badge?String(model!.badges[app.id]):app.title,pt(x),pt(y),pt(size),badge?550:500,'white','center',pt(w))
    if (p.restore) p.restore(); else c.restore()
  },
  app_hit(index:number,x:number,y:number,w:number,h:number) {
    const {p,model}=current,app=model!.apps[index]
    p.hit(app.title,pt(x),pt(y),pt(w),pt(h),()=>model!.launch(app))
  },
})
export const pageNames = Object.fromEntries(layout.page_ids().split('|').map((k:SystemPage)=>[k,layout.page_name(k)])) as Record<SystemPage,string>
export function time(now=new Date()):string { return read(()=>layout.format_time(now.getHours(),now.getMinutes())) }
function draw<T>(surface:Omit<Surface,'now'>,paint:()=>T):T {
  const previous=current; current={...surface,now:new Date()}
  try { return paint() } finally { current=previous }
}
export function compose(p:Paint,phone:Phone,cache:object,model:Launcher,load:LoadPanel) {
  const oil=phone.services.oil
  draw({p,model,go:model.go,load},()=>call((owner:number,m:number,hw:number,bg:number)=>
    layout.compose(owner,m,hw,bg,model.apple,model.apps.length,phone.page,oil.overlay(),phone.services.prompt?.permission??'',oil.shell_ink()),
    phone,p.m,model.hw,cache))
}
export function launcher(p:Paint,model:Launcher,offset:number):number {
  const m=p.m
  return draw({p,model,go:model.go},()=>layout.home(milli(m.width),milli(m.height),milli(m.left),milli(m.right),milli(m.top),milli(m.bottom),
    model.apple,model.apps.length,milli(offset))/1000)
}
export function status(p:Paint,m:Display,apple:boolean,hw:Hardware,ink:string,page:SystemPage='app',go?:Launcher['go']) {
  draw({p,go},()=>layout.status(milli(m.width),milli(m.height),milli(m.top),milli(m.bottom),m.pad,m.right===84,m.open,apple,
    page,hw.battery,hw.charging,hw.online,hw.wifi,hw.airplane,ink))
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
