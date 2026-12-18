import { time } from './launcher'
import type { Paint } from './paint'
import type { Hardware } from './services'

export type StatusHardware = Pick<Hardware, 'battery'|'charging'|'online'|'wifi'|'airplane'>

// Draw into the captured framebuffer without introducing guest text or
// controls into the app's accessibility tree.
function text(p:Paint, value:string, x:number, y:number, size:number, ink:string, width:number) {
  const c=p.ctx
  c.font=(size<12?750:660)+' '+size+'px Inter, sans-serif'
  c.textAlign='center'
  c.fillStyle=ink
  c.fillText(value,x,y,width)
}
function arc(p:Paint,x:number,y:number,r:number,start:number,end:number,ink:string,weight:number) {
  const c=p.ctx
  c.beginPath()
  c.arc(x,y,r,start,end)
  c.lineWidth=weight
  c.strokeStyle=ink
  c.stroke()
}
function wifi(p:Paint,x:number,y:number,ink:string) {
  for(const r of [6.6,10.6])arc(p,x,y+5.5,r,1.27*Math.PI,1.73*Math.PI,ink,2.3)
  p.box(x-1.8,y+1.5,3.6,3.6,1.8,ink)
}
function bars(p:Paint,x:number,y:number,ink:string,available:boolean) {
  for(let i=0;i<4;i++) {
    const h=4+i*2.4
    p.box(x-8.5+i*4.6,y+5.5-h,3.3,h,1,available?ink:ink+'45')
  }
}
function batteryInk(hw:StatusHardware,ink:string) {
  return hw.charging?'#30d158':hw.battery<=20?'#ff453a':ink
}
function column(p:Paint,ink:string,hw?:StatusHardware) {
  // The foldable's 84 pt trailing inset leaves the action group below
  // y=216 to the app. The island stays empty without a Live Activity.
  const x=p.m.width-48, y=186, radius=18.8
  p.box(x-20,23,40,86,20,'#000000','#ffffff18')
  text(p,time(),x,151,15.5,ink,59)
  if(!hw)return
  const level=Math.round(Math.max(0,Math.min(100,hw.battery)))
  const accent=batteryInk(hw,ink)
  text(p,String(level),x,y-16.5,level===100?9.5:11,ink,17)
  // The gap above the two arcs fits the reading. The gap below leaves
  // room for four cellular dots, following the same circle.
  const gap=(level===100?38:33)*Math.PI/180
  const sweep=Math.PI*2/3-gap
  for(const side of [0,1]) {
    const start=side?Math.PI*1.5+gap:Math.PI*5/6
    const fill=Math.max(0,Math.min(1,level/50-side))
    arc(p,x,y,radius,start,start+sweep,ink+'44',3.15)
    if(fill)arc(p,x,y,radius,start,start+fill*sweep,accent,3.15)
  }
  for(const angle of [30,10,-10,-30]) {
    const a=angle*Math.PI/180
    p.box(x-1.95-radius*Math.sin(a),y-1.95+radius*Math.cos(a),3.9,3.9,2,
      hw.online&&!hw.airplane?ink:ink+'44')
  }
  if(hw.wifi&&hw.online)wifi(p,x,y,ink)
  else if(!hw.airplane)bars(p,x,y,ink,hw.online)
  if(hw.airplane)text(p,'✈',x,hw.online&&hw.wifi?128:y,16,ink,19)
}
function topBar(p:Paint,ink:string,hw?:StatusHardware) {
  const {width:w,top,pad}=p.m
  if(!top)return
  const y=top/2, modern=top>40
  const edge=modern?(top>=59?30:18):pad?20:10
  const clock=modern?Math.round(w*.184):pad?edge+24:w/2
  text(p,time(),clock,y,modern?16.5:13,ink,modern?64:50)
  if(!hw)return
  const level=Math.round(Math.max(0,Math.min(100,hw.battery)))
  const x=w-edge-27, h=modern?12.5:11
  p.box(x,y-h/2,24,h,3.5,ink+'94')
  p.box(x,y-h/2,24*level/100,h,3.5,batteryInk(hw,ink))
  p.box(x+25,y-2,1.8,4,1,ink+'90')
  text(p,String(level),x+12,y+.2,9.8,ink==='#ffffff'?'#101012':'#ffffff',20)
  const cellular=modern||pad?x-(hw.wifi&&hw.online?35:15):edge+10
  if(hw.airplane)text(p,'✈',cellular,y,15,ink,17)
  else bars(p,cellular,y,ink,hw.online)
  if(hw.wifi&&hw.online)wifi(p,modern||pad?x-14:cellular+22,y,ink)
}

export function iosStatus(p:Paint,dark:boolean,hw?:StatusHardware) {
  const ink=dark?'#ffffff':'#101012'
  p.ctx.save()
  try {
    p.ctx.lineCap='round'
    p.ctx.textBaseline='middle'
    if(p.m.right===84)column(p,ink,hw)
    else topBar(p,ink,hw)
  } finally {p.ctx.restore()}
}
