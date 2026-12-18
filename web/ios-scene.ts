import type {IOSScroll,Area} from './ios-scroll'
import {iosSymbol} from './ios-symbols'
import {createElement,MessageSquareText,HardDrive,CodeXml,FileCode2,FileDiff,ChevronsLeftRight,Mic,ChevronDown,ChevronUp,SquareDashed,Info,Terminal,Minus,File,ArrowUpRight,KeyRound,CircleX,MessageSquare,MessagesSquare,Sparkles,Waypoints,Server,Globe,Bell,SlidersHorizontal,
  Folder,CheckCircle2,CircleDashed,GitPullRequest,Search,Archive,MailPlus,ChevronRight,ChevronLeft,Check,
  Cpu,ChevronsUpDown,Activity,Square,SquareCheck,ThumbsUp,ThumbsDown,GitFork,SquarePlus,Camera,Image as ImageIcon,CheckCheck,
  Inbox,CornerDownRight,FileText,Zap,ArrowUpDown,ArrowUp,Star,Paperclip,User,Users,Settings,Trash2,Pencil,Copy,Share,ExternalLink,LogOut,Clock3,X,MailOpen,ListFilter,Pin,PinOff} from 'lucide'
import {hasInputBar,iosActionRail,iosContentBar,panelRail} from './ios-content'
import {iosList} from './ios-list'
import {iosAlert,iosSheet} from './ios-modal'
import {iosUIKit} from './ios-uikit'
import {loadPicture} from './launcher'
import type {Paint} from './paint'

export type TextRun={text:string,strong?:boolean,emphasis?:boolean,code?:boolean,link?:string,strike?:boolean,font?:{family:string,size:number},color?:string}
export type Element={
  kind:string,glass?:boolean,text?:string,thumbnail?:string,strikethrough?:boolean,attributed?:boolean,runs?:TextRun[],system?:string,name?:string,accessibility?:string,identifier?:string,
  children?:Element[],menu?:Element[],leading?:Element[],trailing?:Element[],leadingFullSwipe?:boolean,trailingFullSwipe?:boolean,color?:string,width?:number,height?:number,font?:{family:string,size:number},
  multiline?:boolean,role?:string,style?:string,action?:number,selected?:boolean,disabled?:boolean,hidden?:boolean,value?:string,placement?:string,
  bounds?:{x:number,y:number,width:number,height:number},align?:'left'|'center'|'right',background?:string,radius?:number
}
export type Scene={canGoBack?:boolean,menu?:Element[],alert?:{kind:string,title:string,message?:string,elements:Element[]},tree:{type:string,direct?:boolean,parent?:number,axis?:number,sheet?:number,detents?:string[],dismissDisabled?:boolean,column?:string,columnWidth?:number,refreshable?:boolean,owner?:number,framework?:string,leading?:string,background?:string,collection?:string,elements:Element[]}[],colors:string[]}
export type SceneArgs={paint:Paint,scene:Scene,images:Record<string,string>,scroll:number,scrolls?:IOSScroll,panelWidth?:number,sheetOffset?:number,dark:boolean,pressed?:string,
  repaint:()=>void,activate:(id:number)=>void,focus?:(field:Element)=>void,focused?:number,query?:string,
  row?:(node:Element)=>void,swipe?:{id:number,offset:number},menu?:Element[],hideMenu?:()=>void,back?:()=>void}
const icons:Record<string,typeof Server>={
  'folder.fill':Folder,'text.bubble':MessageSquareText,'bubble.left.fill':MessageSquare,'ellipsis.bubble':MessageSquareText,
  'externaldrive.badge.icloud':HardDrive,'externaldrive':HardDrive,'internaldrive':HardDrive,
  'chevron.left.forwardslash.chevron.right':CodeXml,'chevron.left.chevron.right':ChevronsLeftRight,
  'doc.richtext':FileText,'doc.text.fill':FileText,'doc.fill':File,'doc.plaintext':FileText,'doc.badge.gearshape':FileCode2,
  'doc.badge.plus':FileDiff,'chevron.up':ChevronUp,'chevron.down':ChevronDown,'mic':Mic,'mic.fill':Mic,
  'globe':Globe,'bell.badge':Bell,'bell.badge.fill':Bell,'info.circle':Info,'info.circle.fill':Info,terminal:Terminal,'terminal.fill':Terminal,
  minus:Minus,'xmark.circle':CircleX,'xmark.circle.fill':CircleX,'bubble.left':MessageSquare,
  doc:File,'arrow.up.right':ArrowUpRight,key:KeyRound,'line.3.horizontal.decrease.circle':ListFilter,
  cpu:Cpu,'chevron.up.chevron.down':ChevronsUpDown,'checkmark.circle.fill':CheckCircle2,'waveform.path.ecg':Activity,
  'arrow.triangle.branch':GitFork,'hand.thumbsup':ThumbsUp,'hand.thumbsdown':ThumbsDown,'checkmark.square.fill':SquareCheck,
  square:Square,'plus.square':SquarePlus,photo:ImageIcon,camera:Camera,'checkmark.checkmark':CheckCheck,
  'arrow.up':ArrowUp,'stop.fill':Square,'star.fill':Star,'paperclip':Paperclip,
  'arrow.turn.down.right':CornerDownRight,'doc.text':FileText,'bolt.trianglebadge.exclamationmark':Zap,
  'arrow.up.arrow.down':ArrowUpDown,'person.2.fill':Users,'person.fill':User,'person.crop.circle':User,
  pin:Pin,'pin.slash':PinOff,'bell.fill':Bell,
  folder:Folder,'checkmark.circle':CheckCircle2,'circle.dashed':CircleDashed,'arrow.triangle.pull':GitPullRequest,
  magnifyingglass:Search,archivebox:Archive,'envelope.badge':MailPlus,'envelope.open':MailOpen,
  'chevron.right':ChevronRight,'chevron.left':ChevronLeft,checkmark:Check,tray:Inbox,person:User,
  'person.2':Users,gear:Settings,gearshape:Settings,trash:Trash2,pencil:Pencil,'doc.on.doc':Copy,'square.and.arrow.up':Share,
  'arrow.up.right.square':ExternalLink,'rectangle.portrait.and.arrow.right':LogOut,clock:Clock3,xmark:X,'slider.horizontal.3':SlidersHorizontal,
  'bubble.left.and.text.bubble.right':MessagesSquare,'sparkles':Sparkles,
  'point.3.filled.connected.trianglepath.dotted':Waypoints,'server.rack':Server,
}
const pictures=new Map<string,string>()
export function symbol(p:Paint,name:string,x:number,y:number,size:number,color:string,redraw:()=>void) {
  if(iosSymbol(p,name,x,y,size,color))return
  const key=name+color
  if(!pictures.has(key)){
    const svg=createElement(icons[name]||SquareDashed,{width:96,height:96,stroke:color,'stroke-width':1.8})
    pictures.set(key,'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(new XMLSerializer().serializeToString(svg)))
  }
  const image=loadPicture(pictures.get(key)!,redraw)
  if(image)p.image(image,x,y,size,size)
}
const actionNames:Record<string,string>={
  'sidebar.left':'Toggle sidebar','sidebar.leading':'Toggle sidebar','sidebar.trailing':'Toggle details','sidebar.right':'Toggle details',
  'info.circle':'Show details','square.and.pencil':'Compose',ellipsis:'More','line.3.horizontal.decrease':'Filter',xmark:'Close',
  'doc.on.doc':'Copy','square.and.arrow.up':'Share','hand.thumbsup':'Thumbs up','hand.thumbsdown':'Thumbs down',
}
export function title(node:Element):string {
  return node.text || node.accessibility || node.children?.filter(n=>n.kind!=='image').map(title).filter(Boolean).join(' ') ||
    (node.kind==='button'&&actionNames[node.children?.find(n=>n.system)?.system||'']) || node.identifier || (node.system||node.children?.find(n=>n.system)?.system||'').replaceAll('.',' ')
}

// The compact renderer lays out only values emitted by the running guest.
// Inlined SwiftUI stack spacing, symbol artwork and effects are approximations.
export function iosScene(args:SceneArgs) {
  const {paint:p,scene}=args
  const depth=scene.tree.reduce((n,v)=>Math.max(n,v.sheet||0),0)
  const pages=depth?scene.tree.filter(v=>!v.sheet):scene.tree
  const {scrolls}=args
  const {m,ctx:c}=p
  const sidebar=pages.find(v=>v.column==='sidebar'&&v.columnWidth&&v.collection==='list')
  const detail=pages.find(v=>v.column==='detail'&&v.collection==='list')
  const extra=pages.find(v=>v.column==='supplementary')
  const hiddenContent=pages.some(v=>v.column==='detail'&&v.columnWidth===0)
  const inputBar=hasInputBar(pages)&&!hiddenContent
  const boundary=m.left+(sidebar?.columnWidth||0)
  const span=m.width-m.right-boundary
  const contentWidth=pages.find(v=>v.column==='detail'&&v.columnWidth!=null)?.columnWidth
  const panelWidth=extra?Math.max(0,Math.min(span,extra.columnWidth??(span-(contentWidth??0)))):0
  const base={...args,panelWidth,scene:depth?{...scene,tree:pages,canGoBack:false}:scene,row:depth?undefined:args.row}
  let limit=0
  function region(area:Area,paint:(scroll:number)=>number) {
    const current=area===scrolls?.active
    const scroll=current?args.scroll:scrolls?.position(area)??(depth&&area!=='sheet'?0:args.scroll)
    const range=paint(scroll)
    if(current||!scrolls)limit=range
    scrolls?.limit(area,range)
  }
  if(sidebar&&(detail||inputBar||panelWidth)) {
    region('sidebar',scroll=>iosList({...base,scroll,scene:{...base.scene,tree:pages.filter(v=>v.column==='sidebar')}},sidebar))
  }
  if(inputBar||sidebar&&detail) {
    c.save()
    c.beginPath();c.rect(boundary,0,m.width-boundary,m.height);c.clip()
    p.m={...m,left:boundary}
    try {
      region('content',scroll=>inputBar?iosContentBar({...base,scroll}):iosList({...base,scroll},detail!))
    } finally {p.m=m;c.restore()}
    if(sidebar)p.line(boundary,0,boundary,m.height,args.dark?'#37373a':'#dcdce1')
  } else if(!panelWidth)region(sidebar?'sidebar':'content',scroll=>iosContent({...base,scroll}))
  else p.box(boundary,0,m.width-boundary,m.height,0,args.dark?'#121212':'#fcfcfd')
  if(panelWidth) {
    const actions=panelRail(base)
    const pane={x:m.width-m.right-panelWidth,width:panelWidth,rail:actions.length>0}
    if(!inputBar&&actions.length)iosActionRail(base,actions)
    region('supplementary',scroll=>iosSheet({...base,scroll},0,pane))
  }
  for(let level=1;level<=depth;level++){
    if(level===depth)region('sheet',scroll=>iosSheet({...args,scroll},level))
    else iosSheet({...args,scroll:0},level)
  }
  if(scene.alert)iosAlert(args)
  return limit
}
function iosContent(args:SceneArgs) {
  const {paint:p,scene,images,scroll,dark,pressed,repaint,activate}=args
  if(scene.tree.some(page=>page.framework==='UIKit'))return iosUIKit(args)
  const listing=scene.tree.findLast(page=>page.collection==='list'&&!page.owner)
  if(listing)return iosList(args,listing)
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
