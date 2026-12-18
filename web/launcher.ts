import { AlarmClock, Bell, Boxes, Settings, Wifi, LockKeyhole, CloudDownload, createElement } from 'lucide'
import type { App, Display } from './types'
import { Paint, vertical } from './paint'
import type { Hardware } from './services'

const glyphs = { clock:AlarmClock, settings:Settings, notifications:Bell, library:Boxes, wifi:Wifi, lock:LockKeyhole, install:CloudDownload }
type Symbol = keyof typeof glyphs
const pictures = new Map<string,HTMLImageElement>()
export function loadPicture(src:string,ready:()=>void) {
  let image = pictures.get(src)
  if (!image) {
    image = new Image()
    pictures.set(src,image)
    image.onload=ready
    image.src=src
  }
  return image.complete && image.naturalWidth ? image : null
}
export function glyph(p:Paint,kind:Symbol,x:number,y:number,size:number,ink:string,ready:()=>void) {
  const icon=createElement(glyphs[kind],{width:120,height:120,stroke:ink,'stroke-width':kind==='settings'?2.25:1.8})
  const image=loadPicture('data:image/svg+xml;charset=utf-8,'+encodeURIComponent(new XMLSerializer().serializeToString(icon)),ready)
  if (image) p.image(image,x-size/2,y-size/2,size,size)
}
export function appArt(p:Paint,app:App,x:number,y:number,size:number,apple:boolean,ready:()=>void) {
  const image=loadPicture(app.icon || '/builds/'+app.id+'/icon.png',ready)
  const r=size*(apple?.235:.5)
  if (image) p.image(image,x,y,size,size,r)
  else p.box(x,y,size,size,r,'#485b98')
}
export function time(now=new Date()) {
  return (now.getHours()%12 || 12)+':'+String(now.getMinutes()).padStart(2,'0')
}
export function status(p:Paint,m:Display,apple:boolean,hw:Hardware,ink:string,locked=false) {
  const {width:w,height:h}=m
  const y=m.right===84 ? 0 : m.top/2
  if (y>=10) {
    const edge = apple && m.top>40 ? Math.round(w*.115) : 22
    const font=apple && !m.pad && m.top>=40?15:13
    if (!locked || !apple) p.label(time(),edge,y,font,650,ink)
    const bx=w-edge-22
    p.box(bx,y-5,22,10,2.8,'transparent',ink)
    p.box(bx+1.4,y-3.6,Math.max(1,19.2*hw.battery/100),7.2,1.5,hw.charging?'#46d16a':hw.battery<=15?'#f45246':ink)
    p.box(bx+23,y-1.75,1.5,3.5,1,ink)
    let x=bx-14
    if (hw.wifi && hw.online) {
      for (const r of [3,6,9]) {
        const c=p.ctx
        c.beginPath(); c.arc(x,y+4,r,Math.PI*1.235,Math.PI*1.765); c.lineCap='round'; c.lineWidth=1.65; c.strokeStyle=ink; c.stroke()
      }
      x-=19
    }
    if (hw.airplane || !hw.online) p.label(hw.airplane?'✈':'×',x,y,14,600,ink,'center')
    else for(let i=0;i<4;i++) p.box(x-7+i*4,y+2.6-i*2.3,2.7,2.4+i*2.3,.8,ink)
  } else if (m.right===84) {
    const ty=m.open ? 30 : 82
    p.label(time(),w-42,ty,15,660,ink,'center')
    p.box(w-53,ty+19,22,10,3,'transparent',ink)
    p.box(w-51,ty+21,18*hw.battery/100,6,1.6,ink)
  }
  if (m.bottom>=16) {
    const width= Math.min(apple?147:122,w*.34)
    p.box((w-width)/2,h-10,width,apple?5:4,3,ink)
  }
}
function clockFace(p:Paint,x:number,y:number,d:number,now:Date,dark:boolean) {
  const r=d/2
  p.box(x-r,y-r,d,d,r,dark?'#16161a':'#fff')
  const angle=(n:number)=>n*Math.PI*2-Math.PI/2
  const ink=dark?'#fff':'#131317'
  for(let i=0;i<60;i++){
    const a=angle(i/60), len=i%5===0?.891:.937
    p.line(x+r*len*Math.cos(a),y+r*len*Math.sin(a),x+r*.979*Math.cos(a),y+r*.979*Math.sin(a),i%5===0?ink:'#909097',Math.max(.45,d/150))
    if(i%5===0 && d>=95) p.label(String(i/5||12),x+r*.738*Math.cos(a),y+r*.738*Math.sin(a),d*.118,530,ink,'center')
  }
  const hand=(n:number,len:number,color:string,weight:number)=>{
    const a=angle(n)
    p.line(x-r*.09*Math.cos(a),y-r*.09*Math.sin(a),x+r*len*Math.cos(a),y+r*len*Math.sin(a),color,weight)
  }
  hand((now.getHours()+now.getMinutes()/60)/12,.46,ink,d*.042)
  hand(now.getMinutes()/60,.655,ink,d*.03)
  hand(now.getSeconds()/60,.9,'#ff8d25',Math.max(1,d*.01))
  p.box(x-d*.021,y-d*.021,d*.042,d*.042,d*.021,'#ff8d25')
}

export type SystemPage = 'app'|'home'|'recents'|'lock'|'settings'|'notifications'|'library'|'clock'|'quick'
export const pageNames = {app:'App',home:'Home Screen',recents:'App Switcher',lock:'Lock Screen',settings:'Settings',notifications:'Notifications',library:'Apps',clock:'Clock',quick:'Quick Settings'}
export type Launcher = {
  apps:App[],apple:boolean, hw:Hardware,badges:Record<string,number>,
  go:(page:SystemPage)=>void, launch:(app:App)=>void, refresh:()=>void,
}
export function launcher(p:Paint,model:Launcher,offset:number) {
  const m=p.m,w=m.width,h=m.height, {apple,hw,apps,go,launch,refresh}=model
  const now=new Date()
  const left=m.left, area=w-left-m.right, short=h<540
  const roomy=area>=640, top=Math.max(14,m.top+10)
  const columns=roomy ? Math.max(5,Math.min(8,Math.floor(area/116))) : short && m.landscape ? 6 : 4
  const usable=Math.min(area - (roomy?56:16),columns*(roomy?130:104))
  const x0=left+(area-usable)/2,cell=usable/columns
  const icon=Math.min(short?48:roomy?68:apple?61:58,cell*.72)
  const row=icon+(short?28:roomy?46:35)
  const dockH=short?62:icon+27
  const dockY=h-Math.max(apple?18:26,m.bottom*.9)-dockH
  const maxRows=Math.ceil(apps.length/columns)
  let start=top
  const c=p.ctx
  const lead= Math.max(0,Math.min(180,dockY-start-row*Math.min(2,maxRows)-42))
  if (apple && lead>=118) {
    const gap=roomy?30:18
    const size=Math.min(lead, (usable-gap-22)/2,roomy?175:158)
    const widgetX=left+(area-2*size-gap)/2
    const y=start+5,x=widgetX+size+gap
    p.box(widgetX,y,size,size,size*.155,'#fcfbfaf5','#ffffff60')
    p.label(now.toLocaleDateString('en-US',{weekday:'long'}).toUpperCase(),widgetX+size*.1,y+size*.16,size*.077,680,'#e44847')
    p.label(String(now.getDate()),widgetX+size*.085,y+size*.38,size*.299,410,'#22232b')
    p.label(now.toLocaleDateString('en-US',{month:'long',year:'numeric'}),widgetX+size*.095,y+size*.756,size*.092,620,'#22232b')
    p.label('Today',widgetX+size*.095,y+size*.878,size*.08,500,'#797980')
    p.hit('Today',widgetX,y,size,size,()=>go('clock'))
    p.box(x,y,size,size,size*.155,'#17181de8','#ffffff3d')
    clockFace(p,x+size/2,y+size/2,size*.92,now,false)
    p.hit('Show clock',x,y,size,size,()=>go('clock'))
    start+=size+(short?14:32)
  } else if (!apple && lead>=70) {
    const date=now.toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric'})
    p.label(date,x0+12,start+27,17,550,'#fff')
    p.label(hw.charging?'Charging · '+hw.battery+'%':hw.battery+'% battery',x0+12,start+52,13,450,'#d9e9e9')
    p.hit('At a glance',x0,start,175,68,()=>go('clock'))
    start+=Math.max(78,lead-5)
  }
  const bottom=dockY-(short?8:42)
  const max=Math.max(0,start+maxRows*row-bottom)
  const scroll=Math.min(max,offset)
  c.save()
  c.beginPath();c.rect(0,start-12,w,bottom-start+12);c.clip()
  apps.forEach((app,index)=>{
    const cx=x0+cell*(index%columns+.5), y=start+row*Math.floor(index/columns)-scroll
    if (y+icon<start-8 || y>bottom) return
    const x=cx-icon/2
    c.save()
    c.shadowColor='rgba(3,10,30,.28)';c.shadowOffsetY=2;c.shadowBlur=8
    appArt(p,app,x,y,icon,apple,refresh)
    c.restore()
    const badge=model.badges[app.id]
    if (badge) {
      const radius=apple ? 10.5:5
      p.box(x+icon-radius-2,y-radius+5,2*radius,2*radius,radius,apple?'#fa403e':'#abf4d3')
      if (apple) p.label(String(badge),x+icon-2,y+5,12,550,'#fff','center',18)
    }
    c.save()
    c.shadowColor='#0e1432b0';c.shadowBlur=4;c.shadowOffsetY=1
    const label=app.title.replace('There Was Traffic','Traffic').replace('LiliPad ','')
    p.label(label,cx,y+icon+13,apple?12:12.6,500,'white','center',cell-5)
    c.restore()
    if (y>=start-8 && y+icon<=bottom+1) p.hit(app.title,cx-cell*.46,y-3,cell*.92,icon+21,()=>launch(app))
  })
  c.restore()
  if (!short) {
    const center=left+area/2
    if (apple) {
      p.box(center-37,dockY-38,74,25,13,'#ffffff38','#ffffff3d')
      p.label('Search',center+4,dockY-25,11.5,560,'white','center')
      p.box(center-25,dockY-29,6.8,6.8,4,'transparent','#fff')
      p.line(center-19,dockY-23,center-17,dockY-21,'#fff',1.2)
      p.hit('Search apps',center-45,dockY-43,90,34,()=>go('library'))
    } else {
      p.line(center-6,dockY-13,center,dockY-18,'#fff',2)
      p.line(center,dockY-18,center+6,dockY-13,'#fff',2)
      p.hit('All apps',center-48,dockY-36,96,34,()=>go('library'))
    }
  }
  const width=Math.min(usable,4*(icon+30)+10)
  const dx=left+(area-width)/2
  if (apple) p.box(dx,dockY,width,dockH,Math.min(33,dockH*.39),vertical(c,dockH,['#9bb7ffe0','#8e9de786'],dockY),'#ffffff69')
  const options=['clock','notifications','library','settings'] as const
  options.forEach((name,i)=>{
    const cx=dx+(i+.5)*width/4,cy=dockY+dockH/2
    const d=icon,r=apple?d*.235:d/2
    const fills=apple?['#111115','#ff4354','#1585f8','#aab2bd']:['#d5e5ff','#c1ecd9','#d6e6fe','#c5ede2']
    p.box(cx-d/2,cy-d/2,d,d,r,vertical(c,d,[fills[i],['#111115','#ee274b','#014deb','#657080'][i]],cy-d/2))
    if (!apple) p.box(cx-d/2,cy-d/2,d,d,r,fills[i])
    if (name==='clock') clockFace(p,cx,cy,d*.91,now,!apple)
    else glyph(p,name,cx,cy,d*(name==='settings'?.83:.59),apple?'white':'#193e47',refresh)
    p.hit(pageNames[name],cx-d/2,cy-d/2,d,d,()=>go(name))
  })
  return max
}
