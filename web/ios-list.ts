import {iosGlass} from './ios-symbols'
import {symbol,title,type SceneArgs,type Element,type Scene} from './ios-scene'

const iconName=(e:Element)=>e.system||e.children?.find(n=>n.system)?.system
const strength=(e:Element)=>/Bold/.test(e.font?.family||'')?650:/Medium/.test(e.font?.family||'')?540:420
const primary=(children:Element[])=>children.filter(n=>n.kind==='text'&&n.text)
  .sort((a,b)=>(b.font?.size||0)-(a.font?.size||0))[0]
export function rowLabel(element:Element) {
  return element.accessibility||primary(element.children||[])?.text||title(element)
}

// Lists keep a fixed navigation bar and toolbar while the guest's row
// content scrolls. Only visible parts of a cell participate in hit testing.
export function iosList(args:SceneArgs,page:Scene['tree'][number]) {
  const {paint:p,dark,pressed,scroll,activate,repaint,swipe}=args
  const {ctx:c,m}=p
  const bg=dark?'#121212':'#fcfcfd',surface=dark?'#343435':'#fff',ink=dark?'#f8f8fa':'#1b1b1d'
  const secondary=dark?'#96969b':'#606065',muted=dark?'#89898e':'#727277'
  const line=dark?'#313133':'#e5e5e8',highlight=dark?'#323237':'#eeeeef'
  const split=page.column==='sidebar'&&!!page.columnWidth
  const left=m.left+(split?0:Math.max(0,(m.width-m.left-m.right-740)/2))
  const width=split?page.columnWidth!:m.width-2*left+m.left-m.right
  const right=left+width,pad=width<325?14:20
  const buttons=page.elements.filter(n=>n.placement&&n.kind==='button'&&!n.hidden)
  const top=buttons.filter(n=>n.placement!=='bottomBar')
  const bottom=buttons.filter(n=>n.placement==='bottomBar')
  const search=page.elements.find(n=>n.kind==='search'||n.kind==='field'&&n.placement==='bottomBar')
  const inline=search?.kind==='field'
  const heading=page.elements.find(n=>n.kind==='text'&&n.placement==='topBar')||page.elements.find(n=>n.kind==='title')
  const subtitle=page.elements.find(n=>n.kind==='subtitle')
  const rows=page.elements.filter(n=>!n.placement&&!n.hidden&&(
    n.kind==='link'||n.kind==='button'&&!!title(n)||n.kind==='text'||n.kind==='label'||n.kind==='progress'))
  const short=m.height<520
  const toolbar=bottom.length||search?short?52:68:0
  const header=m.top+(short?46:inline?82:62)
  const end=m.height-m.bottom-toolbar
  function icon(system:string|undefined,x:number,y:number,size:number,color=ink) {
    if(system)symbol(p,system,x-size/2,y-size/2,size,color,repaint)
  }
  function roundButton(e:Element,x:number,y:number,round=true){
    const label=title(e)
    if(round||label===pressed)iosGlass(p,x-22,y-22,44,44,dark,label===pressed)
    const system=iconName(e)
    if(system)icon(system,x,y,21)
    else p.label(label,x,y,13,550,ink,'center',42)
    if(system==='bell'&&/\d/.test(label))p.box(x+4,y-12,7,7,3.5,ink,surface)
    if(e.action)p.hit(label,x-22,y-22,44,44,()=>activate(e.action!))
  }
  p.box(0,0,m.width,m.height,0,bg)
  if(split){
    const detail=args.scene.tree.filter(v=>v.column==='detail'&&!v.owner)
    const body=detail.flatMap(v=>v.elements)
    const center=(right+m.width-m.right)/2
    let position=m.height/2-body.length*16
    p.line(right,0,right,m.height,line)
    for(const node of body){
      const text=title(node)
      if(node.kind==='text'){
        p.label(text,center,position,node.font?.size||16,strength(node),node.color?secondary:ink,'center',2*(center-right)-32)
        position+=25
      }
      if(node.kind==='button'&&node.action){
        const side=Math.min(195,2*(center-right)-30)
        p.box(center-side/2,position,side,42,15,pressed===text?secondary:ink)
        p.label(text,center,position+21,15,580,bg,'center',side-16)
        p.hit(text,center-side/2,position,side,42,()=>activate(node.action!))
        position+=54
      }
    }
  }
  const navY=m.top+(inline&&!short?48:(header-m.top)/2)
  const back=!!args.scene.canGoBack && !args.scene.menu && !args.scene.alert && page.column!=='sidebar'
  const captionStart=left+(inline?14:pad)+(back?32:0)
  if(back) {
    icon('chevron.left',left+pad+6,navY,24)
    p.hit('Back',left+pad-14,navY-22,42,44,()=>args.back?.())
  }
  const itemWidth=(e:Element)=>iconName(e)?44:Math.max(50,Math.min(140,title(e).length*7.7+24))
  const topWidth=top.reduce((n,item)=>n+itemWidth(item),0)
  const captionWidth=right-pad-captionStart-topWidth-6
  if(heading)p.label(title(heading),captionStart,navY-(subtitle?7:0),short||width<350?21:29,700,ink,'left',captionWidth)
  if(subtitle)p.label(title(subtitle),captionStart,navY+15,12,450,secondary,'left',captionWidth)
  if(inline&&top.length)top.forEach((node,i)=>roundButton(node,right-36-(top.length-1-i)*52,navY))
  else if(top.length) {
    let x=right-pad-topWidth
    p.box(x,navY-21,topWidth,42,21,surface,line)
    for(const node of top) {
      const width=itemWidth(node)
      if(iconName(node))roundButton(node,x+22,navY,false)
      else {
        const text=title(node)
        p.label(text,x+width/2,navY,14,550,node.disabled?muted:ink,'center',width-16)
        if(node.action&&!node.disabled)p.hit(text,x,navY-22,width,44,()=>activate(node.action!))
      }
      x+=width
    }
  }
  if(scroll>0)p.line(left,header,right,header,line,.75)
  c.save()
  c.beginPath();c.rect(left,header,width,Math.max(0,end-header));c.clip()
  let y=header-scroll
  for(const node of rows) {
    const body=(node.children||[node]).filter(e=>!e.hidden)
    const main=primary(body)||body.find(n=>n.kind==='label')
    const mid=main?body.indexOf(main):-1
    const before=body.slice(0,Math.max(0,mid)),after=body.slice(mid+1).filter(n=>n.text||n.system)
    const head=before.find(n=>n.kind==='text'&&n.text)
    const status=before.find(n=>n.kind==='text'&&n!==head&&n.text)
    const leading=before[0]?.system,mark=before.find((n,i)=>i>0&&n.system)?.system
    const label=rowLabel(node)
    const tall=!!head,detail=after.some(n=>n.text||n.accessibility)
    const subtitleRows=after.filter(n=>n.text)
    const stacked=!tall&&!!main?.font&&subtitleRows.length>1&&node.kind==='button'
    const mainSize=main?.font?.size||16
    const lines:string[]=[]
    if(tall&&main) {
      c.font=strength(main)+' '+mainSize+'px Inter, sans-serif'
      const words=title(main).split(' ')
      let line=''
      for(const word of words){
        if(line&&c.measureText(line+' '+word).width>width-pad*2&&!lines.length){lines.push(line);line=''}
        line+=(line?' ':'')+word
      }
      if(line)lines.push(line)
    }
    const extra=Math.max(0,lines.length-1)*20
    const h=tall?(detail?78:60)+extra:stacked?50+subtitleRows.length*21:45
    if(y+h<=header||y>=end){y+=h;continue}
    const a=Math.max(y,header),b=Math.min(end,y+h)
    const offset=swipe&&swipe.id===node.action?swipe.offset:0
    const options=(offset<0?node.trailing:node.leading)?.filter(n=>!n.hidden)
    if(offset&&options?.length) {
      const w=Math.abs(offset)/options.length
      options.forEach((item,i)=>{
        const sx=(offset<0?right+offset:left)+w*i
        p.box(sx,y,w,h,0,offset<0?'#cb5a32':'#237dc2')
        if(w>32)icon(iconName(item),sx+w/2,y+h/2-8,19,'#fff')
        if(w>52)p.label(title(item),sx+w/2,y+h/2+13,12,600,'#fff','center',w-6)
        if(item.action&&!item.disabled)p.hit(title(item),sx,a,w,b-a,()=>activate(item.action!))
      })
    }
    const x=left+pad+offset,r=right-pad+offset
    p.box(left+offset,y,width,h,0,pressed===label?highlight:node.selected?dark?'#232326':'#e8e9ed':bg)
    if(leading)icon(leading,x+8,y+(tall||stacked?19:h/2),16,secondary)
    const gap=leading?22:0
    const contentStart=x+(tall?0:gap)
    if(head)p.label(title(head),x+gap,y+18,Math.min(13.5,head.font?.size||14),strength(head),secondary,'left',r-x-gap-(status?mark?100:43:0))
    if(status) {
      const tint=mark==='checkmark.circle'?(dark?'#5cd387':'#25825f'):mark==='circle.dashed'?(dark?'#70a7ff':'#3676cb'):mark==='xmark.circle'?'#f4544d':muted
      const size=status.font?.size||13
      p.label(title(status),r,y+19,size,strength(status),tint,'right',110)
      if(mark)icon(mark,r-c.measureText(title(status)).width-12,y+19,15,tint)
    }
    const accessory=after.find(n=>n.system)
    if(stacked) {
      const time=subtitleRows[0]
      p.label(title(time),r,y+19,13,440,secondary,'right',68)
      p.label(title(main!),contentStart,y+19,main!.font?.size||15,620,ink,'left',r-contentStart-58)
      subtitleRows.slice(1).forEach((line,i)=>{
        const last=i===subtitleRows.length-2
        p.label(title(line),contentStart,y+44+i*21,line.font?.size||14,last?560:420,last?'#347ccd':secondary,'left',r-contentStart)
      })
    } else if(tall) {
      lines.forEach((line,i)=>p.label(line,x,y+39+i*20,Math.min(15.5,mainSize),main?strength(main):430,ink,'left',r-x))
      const caption=subtitleRows.map(n=>n.text).join(' · '),badge=accessory?.accessibility?.match(/\d+$/)?.[0]
      const cy=y+(detail?60:39)+extra
      if(caption)p.label(caption,x,cy,13,440,muted,'left',r-x-(badge?71:accessory?20:0))
      const tint=badge?(dark?'#5bd984':'#25825f'):secondary
      if(accessory)icon(accessory.system,r-(badge?53:8),cy,14,tint)
      if(badge)p.label('#'+badge,r,cy,12,520,tint,'right',46)
    } else if(main) {
      // ViewThatFits contributes progressively shorter variants. Display
      // one copy of each visible fragment and fit the longest usable line.
      const labels=[...new Set([main,...subtitleRows].map(title).filter(t=>t!=='·'))]
      const size=main.font?.size||(node.kind==='button'&&leading?13:16)
      const available=r-contentStart-(accessory?22:0)
      c.font=strength(main)+' '+size+'px Inter,sans-serif'
      while(labels.length>1&&c.measureText(labels.join(' · ')).width>available)labels.pop()
      p.label(labels.join(' · '),contentStart,y+h/2,size,strength(main),leading?secondary:ink,'left',available)
      if(accessory)icon(accessory.system,r-8,y+h/2,15,secondary)
    }
    p.line(left+pad,y+h,right-pad,y+h,line,.75)
    if(node.action&&label){
      p.hit(label,Math.max(left,left+offset),a,width-Math.abs(offset),b-a,()=>activate(node.action!))
      args.row?.(node)
    }
    y+=h
  }
  c.restore()
  const limit=Math.max(0,y+scroll-end)
  if(toolbar){
    const cy=end+toolbar/2
    if(!inline)p.line(left,end,right,end,line,.7)
    const first=bottom.length&&!inline?1:0
    if(first)roundButton(bottom[0],left+pad+21,cy)
    bottom.slice(first).forEach((node,i)=>roundButton(node,right-(inline?12:pad)-21-50*i,cy))
    if(search){
      const margin=inline?12:pad
      const x=left+margin+first*52,w=width-2*margin-bottom.length*52
      const focused=search.action===args.focused,value=focused?args.query:search.value
      p.box(x,cy-21,w,42,21,dark&&inline?'#050506':surface,focused?'#5287cc':line)
      icon('magnifyingglass',x+21,cy,17,secondary)
      p.label(value||title(search),x+36,cy,16,420,value?ink:muted,'left',w-48)
      if(focused) {
        const caret=Math.min(x+w-12,x+37+(value?c.measureText(value).width:0))
        p.line(caret,cy-10,caret,cy+10,'#357cec',1.6)
      }
      p.hit(title(search),x,cy-22,w,44,()=>args.focus?.(search))
    }
  }
  return limit
}
