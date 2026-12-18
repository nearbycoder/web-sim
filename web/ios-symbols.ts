import type {Paint} from './paint'

// Mobile system images are requested by name. These original vector marks
// use a 24 pt coordinate system, so narrow strokes stay crisp on 2× and 3×
// screens, in snapshots and after the device is folded or rotated.
type SymbolPen=(c:CanvasRenderingContext2D)=>void
function stroke(c:CanvasRenderingContext2D,x:number,y:number,u:number,v:number) {
  c.beginPath();c.moveTo(x,y);c.lineTo(u,v);c.stroke()
}
function dot(c:CanvasRenderingContext2D,x:number,y:number,r:number) {
  c.beginPath();c.arc(x,y,r,0,Math.PI*2);c.fill()
}
function sidebar(c:CanvasRenderingContext2D,trailing=false) {
  if(trailing){c.translate(24,0);c.scale(-1,1)}
  c.lineWidth=1.55
  c.beginPath();c.roundRect(.75,3.35,22.5,17.3,3.1);c.stroke()
  stroke(c,8.25,3.7,8.25,20.3)
  c.lineWidth=1.08
  for(const y of [7.45,10.15,12.85])stroke(c,3.4,y,5.6,y)
}
function bell(c:CanvasRenderingContext2D,badge=false) {
  c.lineWidth=1.55
  c.beginPath()
  c.moveTo(badge?17.8:12, badge?10:3.7)
  if(!badge)c.bezierCurveTo(16.1,3.7,17.5,6.6,17.8,10)
  c.bezierCurveTo(18,14.3,18.7,14.6,20,16)
  c.bezierCurveTo(21.4,17.6,20.7,18.6,19.1,18.6)
  c.lineTo(4.9,18.6)
  c.bezierCurveTo(3.3,18.6,2.6,17.6,4,16)
  c.bezierCurveTo(5.3,14.6,6,14.3,6.2,10)
  c.bezierCurveTo(6.4,6.7,8.3,4.3,10,4)
  c.quadraticCurveTo(10.2,2.1,12.4,2.2);c.stroke()
  c.beginPath();c.arc(12,18.9,2.97,.05,Math.PI-.05);c.stroke()
  if(badge)dot(c,17.1,4.9,3.3)
}
function compose(c:CanvasRenderingContext2D) {
  c.lineWidth=1.85
  c.beginPath();c.moveTo(15.4,4.4);c.lineTo(7.1,4.4)
  c.quadraticCurveTo(2.6,4.4,2.6,8.9);c.lineTo(2.6,17.3)
  c.quadraticCurveTo(2.6,21.8,7.1,21.8);c.lineTo(15.5,21.8)
  c.quadraticCurveTo(20,21.8,20,17.3);c.lineTo(20,9);c.stroke()
  c.beginPath();c.moveTo(9.1,15.4);c.lineTo(10.05,12.68)
  c.lineTo(19.65,3.08);c.lineTo(21.42,4.85);c.lineTo(11.82,14.45);c.closePath();c.fill()
  c.lineWidth=2.5
  stroke(c,21.9,2.6,22.15,2.35)
}
const right:SymbolPen=c=>sidebar(c,true)
const marks:Record<string,SymbolPen>={
  'sidebar.left':sidebar,'sidebar.leading':sidebar,'sidebar.trailing':right,'sidebar.right':right,
  'rectangle.leadinghalf.inset.filled':sidebar,'rectangle.trailinghalf.inset.filled':right,
  ellipsis:c=>{for(const x of [5,12,19])dot(c,x,12,1.84)},
  'line.3.horizontal.decrease':c=>{
    c.lineWidth=1.45
    for(const i of [0,1,2])stroke(c,3.7+2*i,7.4+4.6*i,20.3-2*i,7.4+4.6*i)
  },
  'square.and.pencil':compose,bell,'bell.badge':c=>bell(c,true),
  'folder.fill':c=>{
    c.beginPath()
    c.moveTo(1,6);c.quadraticCurveTo(1,3.4,3.5,3.4);c.lineTo(8.6,3.4)
    c.lineTo(11.3,6);c.lineTo(20.5,6);c.quadraticCurveTo(23,6,23,8.5)
    c.lineTo(1,8.5);c.closePath();c.fill()
    c.beginPath();c.moveTo(1,9.7);c.lineTo(23,9.7);c.lineTo(23,18.6)
    c.quadraticCurveTo(23,21.1,20.5,21.1);c.lineTo(3.5,21.1)
    c.quadraticCurveTo(1,21.1,1,18.6);c.closePath();c.fill()
  },
  'plusminus':c=>{
    c.lineWidth=2
    stroke(c,1.5,8.5,12,8.5);stroke(c,6.75,3.25,6.75,13.75);stroke(c,11.75,16.5,22.25,16.5)
  },
  'arrow.up.left.and.arrow.down.right':c=>{
    c.lineWidth=1.9
    for(let i=0;i<2;i++){
      stroke(c,3,3,11.8,11.8);stroke(c,3,3,11.1,3);stroke(c,3,3,3,11.1)
      c.translate(24,24);c.rotate(Math.PI)
    }
  },
  'arrow.down.right.and.arrow.up.left':c=>{
    c.lineWidth=1.9
    for(let i=0;i<2;i++){
      stroke(c,2,2,10,10);stroke(c,10,10,10,3);stroke(c,10,10,3,10)
      c.translate(24,24);c.rotate(Math.PI)
    }
  },
  'stop.fill':c=>{c.beginPath();c.roundRect(4,4,16,16,3);c.fill()},
  plus:c=>{c.lineWidth=2.3;stroke(c,4.8,12,19.2,12);stroke(c,12,4.8,12,19.2)},
}
export function iosSymbol(p:Paint,name:string,x:number,y:number,size:number,color:string) {
  if(!Object.hasOwn(marks,name))return false
  const c=p.ctx
  c.save()
  try{
    c.translate(x,y)
    c.scale(size/24,size/24)
    c.strokeStyle=c.fillStyle=color
    c.lineJoin=c.lineCap='round'
    marks[name](c)
  }finally{c.restore()}
  return true
}

// A translucent edge and a faint top reflection distinguish an interactive
// toolbar from the flat surface behind it.
export function iosGlass(p:Paint,x:number,y:number,w:number,h:number,dark:boolean,pressed=false) {
  const c=p.ctx
  const gradient=c.createLinearGradient?.(x,y,x,y+h)
  const stops=dark?pressed?['#555557','#47474b','#515153']:['#3b3b3c','#303031','#343435']
    :pressed?['#dbdce0','#d6d7db','#e2e2e5']:['#fff','#f8f8fb','#fefefe']
  stops.forEach((s,i)=>gradient?.addColorStop(i/2,s))
  p.box(x,y,w,h,Math.min(w,h)/2,gradient||stops[1],dark?'#525253':'#dedee4')
}
