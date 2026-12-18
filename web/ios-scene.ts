import {createElement,MessagesSquare,Sparkles,Waypoints,Server,Globe} from 'lucide'
import {loadPicture} from './launcher'
import type {Paint} from './paint'

type Element={
  kind:string,text?:string,system?:string,name?:string,accessibility?:string,identifier?:string,
  children?:Element[],color?:string,width?:number,height?:number,font?:{family:string,size:number},
  style?:string,action?:number,selected?:boolean
}
export type Scene={tree:{type:string,leading?:string,elements:Element[]}[],colors:string[]}
type Layout={paint:Paint,scene:Scene,images:Record<string,string>,scroll:number,dark:boolean,pressed?:string,
  repaint:()=>void,activate:(id:number)=>void}
const icons:Record<string,typeof Server>={
  'bubble.left.and.text.bubble.right':MessagesSquare,'sparkles':Sparkles,
  'point.3.filled.connected.trianglepath.dotted':Waypoints,'server.rack':Server,
}
const pictures=new Map<string,string>()
function symbol(p:Paint,name:string,x:number,y:number,size:number,color:string,redraw:()=>void) {
  const key=name+color
  if(!pictures.has(key)){
    const svg=createElement(icons[name]||Globe,{width:96,height:96,stroke:color,'stroke-width':1.8})
    pictures.set(key,'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(new XMLSerializer().serializeToString(svg)))
  }
  const image=loadPicture(pictures.get(key)!,redraw)
  if(image)p.image(image,x,y,size,size)
}
function title(node:Element):string {
  return node.text || node.accessibility || node.children?.map(title).filter(Boolean).join(' ') || ''
}

// The compact renderer lays out only values emitted by the running guest.
// Inlined SwiftUI stack spacing, symbol artwork and effects are approximations.
export function iosScene({paint:p,scene,images,scroll,dark,pressed,repaint,activate}:Layout) {
  const {ctx:c,m}=p
  const ink=dark?'#f8f8fa':'#1b1b1b',bg=dark?'#161617':'#fcfcfd',line=dark?'#424246':'#e3e3e6'
  const paper=dark?'#242426':'#fff',secondary=dark?'#b0b0b6':'#5b5b5d'
  p.box(0,0,m.width,m.height,0,bg)
  const left=m.left+24,right=m.width-m.right-24,w=right-left
  const top=m.top+16,bottom=m.height-m.bottom-14,h=bottom-top
  const mark=(v:Scene['tree'][number])=>!!v.leading||v.elements.length===1&&v.elements[0].kind==='image'&&!!v.elements[0].name
  const leading=scene.tree.filter(mark).flatMap(v=>v.elements)
  const items=scene.tree.filter(v=>!mark(v)).flatMap(v=>v.elements)
  const controls=items.filter(n=>n.kind==='picker'||n.kind==='button')
  const content=items.filter(n=>!controls.includes(n))
  const picture=(e:Element,x:number,y:number)=>{
    if(!e.name||!images[e.name])return
    const img=loadPicture(images[e.name],repaint)
    const width=e.width||44,height=e.height||width
    if(img)p.image(img,x,y,width,height,width*.225)
  }
  const progress=content.some(e=>e.kind==='progress')
  if(progress && !controls.length) {
    const cx=m.width/2,cy=m.height/2
    for(const img of leading)picture(img,cx-(img.width||44)/2,cy-53)
    c.beginPath();c.arc(cx,cy+38,10,0,Math.PI*1.65);c.lineWidth=2;c.strokeStyle=secondary;c.stroke()
    return 0
  }
  const wide=w>=650&&controls.length>0
  const subhead=wide?content.findIndex((n,i)=>i>0 && n.kind==='text' && (n.font?.size||0)>=19):-1
  const intro=subhead>0&&content.slice(subhead).every(n=>n.kind==='text')?content.splice(subhead):[]
  const gap=wide?Math.min(78,w*.07):0
  const a=wide?Math.min((w-gap)*.54,384):Math.min(w,466)
  const b=wide?Math.min(w-gap-a,354):a
  const x=left+(w-(wide?a+b+gap:a))/2
  const controlX=wide?x+a+gap:x
  const groups:Array<{y:number,draw:(y:number)=>void}>=[]
  let height=0
  function row(size:number,draw:(y:number)=>void) {
    groups.push({y:height,draw})
    height+=size
  }
  for (const img of leading)row((img.height||44)+18,y=>picture(img,x,y))
  function lines(n:Element,dx:number,size:number,after:number) {
    const font=n.font,body=n.text||''
    size=font?.size||size
    const weight=font?.family.includes('SemiBold')?600:font?.family.includes('Bold')?700:font?.family.includes('Medium')?500:400
    const leading=Math.ceil(size*1.29)
    c.font=weight+' '+size+'px Inter,sans-serif'
    const rows:string[]=[]
    let current=''
    for(const part of body.split(/\s+/)) {
      const next=current?current+' '+part:part
      if(current&&c.measureText(next).width>a-dx-1){rows.push(current);current=part}
      else current=next
    }
    rows.push(current)
    row(rows.length*leading+after,y=>{
      const color=n.color&&n.color.startsWith('rgba')?n.color:ink
      rows.forEach((text,i)=>p.label(text,x+dx,y+leading*(i+.5),size,weight,color,'left',a-dx))
      p.text.push(body)
    })
  }
  for(let i=0;i<content.length;i++){
    const n=content[i]
    if(n.kind==='image'&&n.system){
      const side=n.width||30
      row(0,y=>{
        p.box(x,y,side,side,9,paper,line)
        symbol(p,n.system!,x+6,y+6,side-12,ink,repaint)
      })
      if(content[i+1]?.kind==='text')lines(content[++i],side+12,14,2)
      if(content[i+1]?.kind==='text')lines(content[++i],side+12,13,16)
    }else if(n.kind==='text')lines(n,0,16,(n.font?.size||0)>=22?6:22)
    else if(n.kind==='image')row((n.height||44)+10,y=>picture(n,x,y))
  }
  const buttons=controls.filter(n=>n.kind==='button'),pickers=controls.filter(n=>n.kind==='picker')
  const primary=buttons.filter(n=>n.style?.includes('Prominent'))
  const others=buttons.filter(n=>!primary.includes(n))
  const paired=others.length===2&&b>270
  const buttonsH=pickers.length*50+primary.length*60+(paired?1:others.length)*60+intro.length*32
  const total=wide?Math.max(height,buttonsH):height+buttonsH
  const start=top+Math.max(0,(h-total)*.48)-scroll
  let y=wide?start+(total-buttonsH)/2:start+height+Math.max(0,(h-total)*.44)
  c.save();c.beginPath();c.rect(0,m.top,m.width,m.height-m.top-m.bottom);c.clip()
  for(const group of groups)group.draw(start+group.y+(wide?(total-height)/2:0))
  function hit(e:Element,x:number,y:number,width:number,height:number) {
    if(!e.action||y+height<=m.top||y>=m.height-m.bottom)return
    const min=Math.max(m.top,y),max=Math.min(m.height-m.bottom,y+height)
    p.hit(title(e),x,min,width,max-min,()=>activate(e.action!))
  }
  for(const item of intro) {
    const size=item.font?.size||15
    p.label(title(item),controlX,y+size/2,size,size>=19?700:400,item.color||ink,'left',b)
    y+=32
  }
  for(const picker of pickers){
    const children=picker.children||[]
    p.box(controlX,y,b,34,10,dark?'#333336':'#ebebee')
    const width=(b-4)/Math.max(1,children.length)
    children.forEach((node,i)=>{
      const sx=controlX+2+width*i
      if(node.selected||pressed===title(node))p.box(sx,y+2,width,30,8,paper,line)
      p.label(title(node),sx+width/2,y+17,13,node.selected?600:500,ink,'center',width-8)
      hit(node,sx,y,width,34)
    })
    y+=50
  }
  function button(n:Element,x:number,y:number,width:number,filled:boolean) {
    const label=title(n),color=filled?bg:ink
    c.globalAlpha=pressed===label ? .63:1
    p.box(x,y,width,48,13,filled?ink:paper,filled?undefined:line)
    const icon=n.children?.find(child=>child.system)?.system
    c.font='600 15px Inter,sans-serif'
    if(icon)symbol(p,icon,x+(width-c.measureText(label).width)/2-17,y+16,16,color,repaint)
    p.label(label,x+width/2+(icon?10:0),y+24,15,600,color,'center',width-(icon?36:16))
    c.globalAlpha=1
    hit(n,x,y,width,48)
  }
  for(const item of primary){button(item,controlX,y,b,true);y+=60}
  for(let i=0;i<others.length;i++) {
    const width=paired?(b-12)/2:b
    button(others[i],controlX+(paired?i*(width+12):0),y,width,false)
    if(!paired)y+=60
  }
  c.restore()
  return Math.max(0,total-h)
}
