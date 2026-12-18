import {symbol,title,type SceneArgs} from './ios-scene'
import type {IOSGestures,Menu} from './ios-gestures'

export function iosMenu(args:SceneArgs,menu:Menu) {
  const {paint:p,dark,pressed,activate,repaint}=args
  const {ctx:c,m}=p
  const ink=dark?'#fafafa':'#18181a',secondary=dark?'#aaaab1':'#696972'
  const line=dark?'#4e4e53':'#d2d2d7',paper=dark?'#29292c':'#fafafc'
  const left=m.left+12,right=m.width-m.right-12,top=m.top+10,bottom=m.height-m.bottom-10
  const anchor=menu.anchor??{x:right-44,y:top,width:44,height:44}
  const rowHeight=(item:Menu['items'][number])=>item.kind==='divider'?9:item.action?46:36
  const content=menu.items.reduce((sum,item)=>sum+rowHeight(item),0)
  const width=Math.min(276,right-left),height=Math.min(content,bottom-top)
  const x=Math.max(left,Math.min(right-width,anchor.x+anchor.width/2-width/2))
  const below=anchor.y+anchor.height+8,above=anchor.y-height-8
  const y=Math.max(top,Math.min(bottom-height,below+height<=bottom||below-top<bottom-anchor.y?below:above))
  menu.bounds={x,y,width,height}
  menu.limit=content-height
  menu.scroll=Math.min(menu.scroll,menu.limit)

  // A popover is modal. The agent and the touch recognizer see the same
  // clipped targets, with no selectable controls underneath the menu.
  p.controls=[]
  p.text=[]
  c.save()
  c.beginPath()
  c.rect(0,0,m.width,m.height)
  if(!menu.worker)c.roundRect(anchor.x+3,anchor.y,Math.max(0,anchor.width-6),anchor.height,14)
  c.fillStyle=menu.worker?'rgba(0,0,0,.12)':dark?'rgba(0,0,0,.5)':'rgba(0,0,0,.23)'
  c.fill('evenodd')
  c.shadowBlur=17*m.scale
  c.shadowOffsetY=5*m.scale
  c.shadowColor='rgba(0,0,0,.24)'
  p.box(x,y,width,height,17,paper,line)
  c.restore()
  c.save()
  c.beginPath();c.roundRect(x,y,width,height,17);c.clip()
  let cursor=y-menu.scroll
  for(const item of menu.items) {
    const h=rowHeight(item),cy=cursor+h/2
    const a=Math.max(cursor,y),b=Math.min(cursor+h,y+height)
    cursor+=h
    if(b<=a)continue
    if(item.kind==='divider'){p.box(x,cy-h/2,width,h,0,line);continue}
    const text=title(item)
    const icon=item.system||item.children?.find(n=>n.system&&!n.hidden)?.system
    const enabled=item.action&&!item.disabled
    const tint=!enabled?secondary:icon?.startsWith('trash')?(dark?'#ff6961':'#ce2d23'):ink
    if(enabled&&pressed===text)p.box(x,cy-h/2,width,h,0,dark?'#48484f':'#dedee3')
    const indent=item.selected||item.kind==='toggle'?42:17
    if(item.kind==='toggle'&&!item.selected)p.box(x+17,cy-7,14,14,7,paper,secondary)
    if(item.selected)symbol(p,'checkmark',x+14,cy-9,18,tint,repaint)
    p.label(text,x+indent,cy,item.action?16:13,item.action?450:550,tint,'left',width-indent-(icon?50:16))
    if(icon)symbol(p,icon,x+width-36,cy-10,20,tint,repaint)
    if(cursor<y+height)p.line(x+16,cursor,x+width,cursor,line,.6)
    if(enabled)p.hit(text,x,a,width,b-a,()=>activate(item.action!))
  }
  if(menu.limit>0){
    const bar=Math.max(16,height*height/content)
    p.box(x+width-5,y+(height-bar)*menu.scroll/menu.limit,3,bar,1.5,secondary)
  }
  c.restore()
}

export function iosPull(args:SceneArgs,gesture:IOSGestures) {
  const {paint:p,dark,repaint}=args
  const space=gesture.overscroll
  if(space<8)return
  const first=gesture.rows.keys().next().value
  const x=first?first.x+first.width/2:p.m.width/2
  const y=p.m.top+(p.m.height<520?46:62)+space/2
  const color=dark?'#e5e5ea':'#676770',radius=Math.min(10,space*.37)
  const spokes=gesture.refreshing?10:Math.ceil(10*gesture.progress)
  const angle=gesture.refreshing?Math.floor(performance.now()/70):0
  p.ctx.save()
  for(let i=0;i<spokes;i++){
    const a=(angle+i)*Math.PI/5
    p.ctx.globalAlpha=gesture.refreshing?.15+.085*i:.8
    const dx=Math.cos(a)*radius,dy=Math.sin(a)*radius
    p.line(x+dx*.53,y+dy*.53,x+dx,y+dy,color,2.3)
  }
  p.ctx.restore()
  if(gesture.refreshing)repaint()
}
