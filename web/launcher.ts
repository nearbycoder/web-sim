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
    const c=current.p.ctx
    for (const r of [3,6,9]) {
      c.beginPath();c.arc(pt(x),pt(y),r,Math.PI*1.235,Math.PI*1.765);c.lineCap='round';c.lineWidth=1.65;c.strokeStyle=ink;c.stroke()
    }
  },
  hit(route:SystemPage,title:string,x:number,y:number,w:number,h:number) {
    const {p,go}=current
    p.hit(title||layout.page_name(route),pt(x),pt(y),pt(w),pt(h),()=>go!(route))
  },
  clip(top:number,bottom:number) {
    const c=current.p.ctx
    c.save();c.beginPath();c.rect(0,pt(top),current.p.m.width,pt(bottom-top));c.clip()
  },
  restore:()=>current.p.ctx.restore(),
  icon(index:number,x:number,y:number,size:number) {
    const {p,model}=current,c=p.ctx,app=model!.apps[index]
    c.save();c.shadowColor='rgba(3,10,30,.28)';c.shadowOffsetY=2;c.shadowBlur=8
    appArt(p,app,pt(x),pt(y),pt(size),model!.apple,model!.refresh);c.restore()
    return !!model!.badges[app.id]
  },
  app_text(index:number,badge:boolean,x:number,y:number,size:number,w:number) {
    const {p,model}=current,c=p.ctx,app=model!.apps[index]
    c.save()
    if (!badge) { c.shadowColor='#0e1432b0';c.shadowBlur=4;c.shadowOffsetY=1 }
    p.label(badge?String(model!.badges[app.id]):app.title,pt(x),pt(y),pt(size),badge?550:500,'white','center',pt(w))
    c.restore()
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
