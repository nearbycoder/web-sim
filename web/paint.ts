import type { Control, Display, Inspection, Point } from './types'

export type Rect = { x:number, y:number, width:number, height:number }
export type Hit = Control & { perform:()=>void }
export function inside(p:Point,b:Rect) {
  return p.x>=b.x && p.y>=b.y && p.x<b.x+b.width && p.y<b.y+b.height
}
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
  constructor(public canvas:HTMLCanvasElement,public m:Display) {
    if (canvas.width!==m.px || canvas.height!==m.py) { canvas.width=m.px; canvas.height=m.py }
    this.ctx=canvas.getContext('2d')!
    this.ctx.setTransform(m.px/m.width,0,0,m.py/m.height,0,0)
    this.ctx.clearRect(0,0,m.width,m.height)
    this.ctx.textBaseline='middle'
    this.ctx.imageSmoothingQuality='high'
  }
  box(x:number,y:number,w:number,h:number,r:number,color:Pen,stroke?:string) {
    const c=this.ctx
    if (w<=0 || h<=0) return
    c.beginPath()
    c.roundRect(x,y,w,h,Math.max(0,r))
    c.fillStyle=color
    c.fill()
    if (stroke) { c.strokeStyle=stroke; c.lineWidth=.8; c.stroke() }
  }
  line(x:number,y:number,x2:number,y2:number,color:string,stroke=1) {
    const c=this.ctx
    c.beginPath()
    c.moveTo(x,y); c.lineTo(x2,y2)
    c.strokeStyle=color; c.lineWidth=stroke; c.lineCap='round'
    c.stroke()
  }
  label(value:string,x:number,y:number,size:number,weight:number,ink:string,align:CanvasTextAlign='left',maxWidth=2000) {
    if (!value || maxWidth<2) return
    this.text.push(value)
    const c=this.ctx
    c.textAlign=align
    c.font=weight+' '+size+'px Inter, sans-serif'
    c.fillStyle=ink
    let line=value
    if (c.measureText(line).width > maxWidth*1.15) {
      while (line.length>1 && c.measureText(line+'…').width > maxWidth) line=line.slice(0,-1)
      line+='…'
    }
    c.fillText(line,x,y,maxWidth)
  }
  wrap(value:string,x:number,y:number,w:number,size:number,weight:number,color:string,maxLines=3) {
    this.ctx.font=weight+' '+size+'px Inter, sans-serif'
    let row='', count=0
    for (const word of value.split(' ')) {
      if (row && this.ctx.measureText(row+' '+word).width>w) {
        this.label(row,x,y+count*(size+5),size,weight,color,'center',w)
        if (++count>=maxLines) return
        row=''
      }
      row+= (row?' ':'')+word
    }
    this.label(row,x,y+count*(size+5),size,weight,color,'center',w)
  }
  image(img:CanvasImageSource,x:number,y:number,w:number,h:number,r=0) {
    const c=this.ctx
    c.save()
    c.beginPath(); c.roundRect(x,y,w,h,r); c.clip()
    c.drawImage(img,x,y,w,h)
    c.restore()
  }
  hit(label:string,x:number,y:number,width:number,height:number,perform:()=>void) {
    this.controls.push({label,x,y,width,height,perform})
  }
  inspect():Inspection {
    const m=this.m, sx=m.px/m.width, sy=m.py/m.height
    return {
      text:[...new Set(this.text)],
      controls:this.controls.map(c=>({label:c.label,x:Math.round(c.x*sx),y:Math.round(c.y*sy),
        width:Math.round(c.width*sx),height:Math.round(c.height*sy)})),
    }
  }
}

export function wallpaper(m:Display,apple:boolean) {
  const canvas=document.createElement('canvas')
  // This layer is static until a display change.
  const p=new Paint(canvas,m), c=p.ctx, w=m.width,h=m.height
  c.scale(w/420,h/900)
  c.fillStyle=vertical(c,900,apple ? ['#202451','#496dba','#194583','#122546'] : ['#132c43','#395368','#111e32'])
  c.fillRect(0,0,420,900)
  const fill=(d:string,colors:string[],x:number,y:number,x2:number,y2:number,edge?:string)=>{
    const path=new Path2D(d), g=c.createLinearGradient(x,y,x2,y2)
    colors.forEach((v,i)=>g.addColorStop(i/(colors.length-1),v))
    c.fillStyle=g; c.fill(path)
    if (edge) { c.lineWidth=1; c.strokeStyle=edge;c.stroke(path) }
  }
  if (apple) {
    fill('M-20 0H450V350C204 260 169 487 -20 433Z',['#3f4499','#508fe4','#97e6fa'],30,0,195,400)
    fill('M-15 109C112 233 80 600 449 305L449 676C171 468 78 798 -15 530Z',
      ['#9ebdfa','#669bf5','#263eb3','#141946','#020e30'],35,150,180,680,'#ffffff75')
    fill('M-25 247C164 399 128 626 352 547C434 513 476 356 478 318L450 834L-25 830Z',
      ['#2a6fc6','#90e3fd','#7689ee','#3944a6','#182161','#121646'],29,276,184,800,'#eefaff66')
    fill('M450 74C333 275 222 365 202 477C163 684 358 811 474 787Z',
      ['#dad7fe','#91b0ff','#416cdb','#091e5b','#020c31'],165,216,440,578,'#bddbff77')
    fill('M455 197C336 400 211 437 180 539C142 650 284 828 452 716Z',
      ['#35499f','#7a88f8','#b4ddff','#4280d5','#123372','#071335'],138,419,444,715,'#b6e5ff96')
    fill('M-14 434C183 529 92 817 463 640V919H-14Z',
      ['#b8f4ff','#6890fc','#465ccd','#222e8e','#131e5c'],0,438,100,878,'#d2faffcc')
    fill('M-9 578C165 777 295 810 449 558V930H-9Z',
      ['#e0f3ff','#63bcf8','#3b58bb','#242366','#0d1137'],30,581,114,926,'#dcffffb3')
    fill('M-20 732C154 802 334 722 451 501V931H-20Z',
      ['#6466c6','#637be1','#203986','#0c123b'],130,648,249,912,'#b0e7ffa3')
  } else {
    fill('M435 59C373 130 185 139 98 316C17 512 240 545 443 401Z',['#233848','#23484a','#438c83'],143,169,337,459)
    fill('M-3 72C14 241 300 266 413 433C280 514 83 503 -4 436Z',['#5a9b93','#7cb7aa','#dae8af'],5,128,219,484)
    fill('M-8 251C93 394 260 359 334 534C343 564 132 575 -8 482Z',['#275767','#538880','#cfe5c7'],0,319,258,490)
    fill('M434 160C287 242 212 459 257 683C340 691 434 519 434 453Z',['#9bb78c','#c5d6a4','#5f916f','#36536d'],340,193,370,678)
    fill('M-6 422C120 431 252 537 301 640C228 708 24 722 -10 670Z',['#e5c7a1','#bea48e','#986181'],79,439,155,679)
    fill('M433 378C350 427 286 580 164 612C144 641 186 712 262 735C331 775 408 758 444 702Z',['#4e786e','#83b6a9','#263d4c'],292,456,403,795)
    fill('M-10 495C150 502 290 619 335 840L-16 930Z',['#243247','#455e6b','#83b19f'],21,545,256,844)
    fill('M428 611C289 675 122 651 -7 567V918H435Z',['#669089','#2c5b62','#112b3f','#101e30'],80,628,119,939)
    fill('M433 664C256 712 225 926 17 820L-8 913H465Z',['#d5bf7b','#92b281','#48766a','#193746'],229,687,350,901)
  }
  return canvas
}
