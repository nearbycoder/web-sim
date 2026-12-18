import {symbol,title,type SceneArgs,type Element} from './ios-scene'
import {measureText,drawText,monospace} from './ios-text'

export function iosField(args:SceneArgs,item:Element,x:number,y:number,w:number,h:number) {
  const {paint:p,dark}=args
  const active=!!item.action&&item.action===args.focused
  const value=active?args.query:item.value
  const text=item.kind==='secure'?'•'.repeat(Math.min(40,value?.length||0)):value
  const ink=dark?'#f6f6fa':'#222328',muted=dark?'#99999f':'#73747e'
  const search=item.kind==='search',start=x+(search?36:12),right=x+w-12
  p.box(x,y,w,h,search?12:10,dark?'#29292e':'#fff',active?'#3184f9':search?'transparent':dark?'#56565c':'#d3d3d8')
  if(search)symbol(p,'magnifyingglass',x+11,y+h/2-9,18,muted,args.repaint)
  p.ctx.font='420 15px Inter, sans-serif'
  const actual=p.ctx.measureText(text||'').width
  const end=active&&actual>right-start
  if(end){
    p.ctx.save()
    p.ctx.beginPath();p.ctx.rect(start,y,right-start,h);p.ctx.clip()
  }
  p.label(text||title(item),end?right:start,y+h/2,15,420,text?ink:muted,end?'right':'left',end?actual:right-start)
  if(end)p.ctx.restore()
  if(active) {
    const cursor=Math.min(right+1,start+1+actual)
    p.line(cursor,y+h/2-10,cursor,y+h/2+10,'#2387fb',1.6)
  }
  if(!item.disabled)p.hit(title(item)||'Text field',x,y,w,h,()=>args.focus?.(item))
}

export function iosAlert(args:SceneArgs) {
  const {scene,paint:p,pressed,activate,dark}=args
  const alert=scene.alert!
  const {m,ctx:c}=p
  const ink=dark?'#fff':'#15151a',secondary=dark?'#dedee3':'#414147'
  const line=dark?'#4c4d54':'#cfcfd4',accent=dark?'#56a5ff':'#0573ee'
  const sheet=alert.kind==='dialog'
  const buttons=alert.elements.filter(n=>n.kind==='button'&&!n.hidden)
  const fields=alert.elements.filter(n=>n.kind==='field'||n.kind==='secure')
  const compact=!sheet&&buttons.length===2&&buttons.every(n=>title(n).length<14)
  const width=Math.min(m.width-m.left-m.right-32,sheet?410:300)
  const x=m.left+(m.width-m.left-m.right-width)/2,cx=x+width/2
  const rows=compact?1:buttons.length
  const lines=(s:string,size:number)=>{
    c.font='500 '+size+'px Inter,sans-serif'
    const list:string[]=[]
    for(const paragraph of s.split('\n')){
      let part=''
      for(const word of paragraph.split(/\s+/)){
        if(part&&c.measureText(part+' '+word).width>width-40){list.push(part);part=''}
        part+= (part?' ':'')+word
      }
      if(part)list.push(part)
    }
    return list
  }
  const heading=lines(alert.title||'',17),message=lines(alert.message||'',14)
  const height=39+heading.length*22+(message.length?6+message.length*18:0)+fields.length*45+rows*48
  const y=sheet?Math.max(m.top+8,m.height-m.bottom-height-10):m.top+(m.height-m.bottom-m.top-height)/2
  p.controls=[]
  p.text=[]
  p.box(0,0,m.width,m.height,0,'#0000005f')
  p.box(x,y,width,height,21,dark?'#2c2c30':'#f7f7fa')
  let cy=y+18
  for(const s of heading){p.label(s,cx,cy+11,17,650,ink,'center',width-34);cy+=22}
  if(message.length)cy+=6
  for(const s of message){p.label(s,cx,cy+9,14,420,secondary,'center',width-34);cy+=18}
  for(const field of fields){iosField(args,field,x+16,cy+11,width-32,36);cy+=45}
  cy=y+height-48*rows
  buttons.forEach((item,i)=>{
    const w=compact?width/2:width,left=x+(compact?i*w:0),top=cy+(compact?0:i*48)
    const text=title(item)
    p.line(left,top,left+w,top,line,.75)
    if(compact&&i)p.line(cx,top,cx,top+48,line,.75)
    if(text===pressed)p.box(left+4,top+3,w-8,42,12,dark?'#46464e':'#dedee6')
    p.label(text,left+w/2,top+24,16,item.role==='cancel'?630:480,item.disabled?'#8e8e93':item.role==='destructive'?'#e83a33':accent,'center',w-20)
    if(!item.disabled)p.hit(text,left,top,w,48,()=>item.action?activate(item.action):args.back?.())
  })
}

const weight=(n:Element)=>/Bold/.test(n.font?.family||'')?630:/Medium/.test(n.font?.family||'')?530:430
const iconFor=(n:Element)=>n.system||n.children?.find(c=>!c.hidden&&c.system)?.system
const rowTitle=(n:Element)=>n.accessibility||n.text||n.children?.find(c=>!c.hidden&&c.text)?.text||title(n)
const isCell=(n?:Element)=>!!n&&(['link','button','toggle'].includes(n.kind)||n.role==='term'||n.role==='definition')

// Inline text buttons can be part of a single heading. Keep each fragment
// intact, balancing two lines when the complete sentence does not fit.
function inlineHeading(nodes:Element[],start:number) {
  const before=nodes[start],button=nodes[start+1],after=nodes[start+2]
  if(before.kind!=='text'||button?.kind!=='button'||after?.kind!=='text')return
  const label=button.children?.filter(e=>!e.hidden)
  const size=before.font?.size
  if(!size||size<18||size!==after.font?.size||label?.length!==1||label[0].kind!=='text'||label[0].font?.size!==size)return
  if(!before.text?.trim()||!label[0].text?.trim()||!after.text?.trim())return
  return {before,button,after,size}
}

const counts=(a?:Element,b?:Element)=>!!a&&!!b&&a.kind==='text'&&b.kind==='text'&&
  /^\+\d[\d,]*$/.test(a.text||'')&&/^[−-]\d[\d,]*$/.test(b.text||'')

// A compact horizontal stack of line numbers and text represents a single
// source row. Keep its gutters together while the source itself wraps.
function groupedElements(elements:Element[]) {
  const items=elements.filter(e=>!e.hidden)
  const text=items.every(e=>e.kind==='text')
  const numbers=(nodes:Element[])=>nodes.every(n=>monospace(n)&&/^\d*$/.test(n.text||''))
  if(text&&(items.length===2&&numbers(items.slice(0,1))&&monospace(items[1])||
      items.length===4&&numbers(items.slice(0,2))&&/^[+− -]$/.test(items[2].text||'')))
    return [{kind:'numbered',children:items}]
  for(let i=0;i<items.length-2;i++) {
    if(items[i].kind==='text'&&counts(items[i+1],items[i+2])) {
      const children=items.slice(i,i+3)
      items.splice(i,3,{kind:'summary',children})
    }
  }
  // A row of metadata often has a symbol, two short labels separated by
  // a middle dot, and a trailing value. Keep the path out of the title bar.
  const dot=items.findIndex(n=>n.text==='·')
  if(dot>0&&items[dot-1].kind==='text'&&items[dot+1]?.kind==='text') {
    const start=dot>=2&&items[dot-2].kind==='image'?dot-2:dot-1
    const end=dot+(items[dot+2]?.kind==='text'?3:2)
    items.splice(start,end-start,{kind:'metadata',children:items.slice(start,end)})
  }
  return items
}

// A sheet owns the entire focus and hit-test order. Lower layers remain
// visible through the scrim but cannot consume touches or scroll with it.
export function iosSheet(args:SceneArgs,level:number,pane?:{x:number,width:number,rail:boolean}) {
  const {paint:p,scene,pressed,dark,activate,repaint}=args
  const {m,ctx:c}=p
  const pages=scene.tree.filter(v=>!v.owner&&(pane?!v.sheet&&v.column==='supplementary':v.sheet===level))
  const elements=pages.flatMap(page=>groupedElements(page.elements))
  const resizable=pages.some(page=>page.detents?.includes('medium')&&page.detents.includes('large'))
  const expanded=resizable&&args.scrolls?.expanded
  const medium=!expanded&&pages.some(page=>page.detents?.includes('medium'))
  const direct=pages.some(page=>page.direct)
  const layered=scene.tree.some(page=>(page.sheet||0)>level)
  const scroll=layered?0:args.scroll
  const tabs=elements.filter(n=>n.placement==='header'&&n.kind==='button')
  const actions=elements.filter(n=>n.placement&&n.kind==='button'&&n.placement!=='header'&&
    !(pane?.rail&&['topBarTrailing','bottomBar'].includes(n.placement)))
  const heading=elements.findLast(n=>n.kind==='title'),subtitle=elements.findLast(n=>n.kind==='subtitle')
  const content=elements.filter(n=>!n.placement&&!['title','subtitle','image'].includes(n.kind))
  const body=[...content.filter(n=>n.kind==='search'),...content.filter(n=>n.kind!=='search')]
  const span=m.width-m.left-m.right,wide=span>600&&m.height>520
  const w=pane?.width??Math.min(span,wide?560:650),x=pane?.x??m.left+(span-w)/2,cx=x+w/2
  const room=m.height-m.top-8
  const h=pane?m.height-m.top:expanded?room:Math.min(room,medium?Math.max(390,m.height*.56):Math.max(500,m.height*.88),820)
  const drag=layered||pane?0:Math.max(resizable?h-room:0,Math.min(h-84,args.sheetOffset||0))
  const top=pane?m.top:(wide?m.top+(room-h)/2:m.height-h)+drag,bottom=top+h-Math.min(0,drag)
  const navHeight=pane&&m.right>=72?82:62
  const header=top+navHeight+(tabs.length?54:0),boundary=bottom-(wide&&!pane?17:Math.max(12,m.bottom))
  const limit=Math.min(boundary,m.height-m.bottom)
  const ink=dark?'#f7f7fb':'#191a20',muted=dark?'#aaaab2':'#676873'
  const paper=dark?'#222226':'#fff',panel=dark?'#111115':'#f2f2f7',accent=dark?'#62aeff':'#006ede'
  const line=dark?'#3c3c42':'#e1e1e7',highlight=dark?'#3e3e45':'#e4e4eb'
  const left=x+(w<350?13:18),width=w-2*(left-x),right=left+width
  const measure=(s:string,size:number,strong:number)=>{
    c.font=strong+' '+size+'px Inter, sans-serif'
    return c.measureText(s).width
  }
  const icon=(system:string|undefined,x:number,y:number,size:number,color:string)=>{
    if(system)symbol(p,system,x-size/2,y-size/2,size,color,repaint)
  }
  function hit(item:Element,label:string,x:number,y:number,w:number,h:number) {
    const a=Math.max(y,header),b=Math.min(y+h,limit)
    if((!item.action&&!item.menu?.length)||item.disabled||a>=b)return
    p.hit(label,x,a,w,b-a,()=>{if(item.action)activate(item.action)})
    if(item.menu?.length)args.row?.(item)
  }
  if(pane) {
    p.box(x,0,w,m.height,0,panel)
    p.line(x,0,x,m.height,line)
  } else {
    p.controls=[];p.text=[]
    p.box(0,0,m.width,m.height,0,'#0000004c')
    p.box(x,top,w,bottom-top+(wide?0:24),25,panel)
  }
  if(!pane&&!pages.some(page=>page.dismissDisabled)) {
    p.box(cx-18,top+7,36,4,2,dark?'#616167':'#c9c9cf')
    if(!direct&&!layered){
      p.hit('Dismiss sheet',cx-52,top,104,24,()=>args.back?.())
      args.row?.({kind:'grabber',selected:!!expanded,style:resizable?'adjustable':undefined})
    }
  }

  const navY=top+(pane?navHeight===82?48:31:37)
  let leading=x+9,trailing=x+w-9
  if(direct) {
    icon('chevron.left',leading+12,navY,22,accent)
    p.label('Back',leading+25,navY,16,480,accent,'left',45)
    p.hit('Back',leading,navY-22,72,44,()=>args.back?.())
    leading+=72
  }
  const maxAction=Math.max(44,Math.min(122,(trailing-leading-(heading?.text?85:0))/Math.max(1,actions.length)))
  for(const action of actions) {
    const start=/Leading|cancellation|navigation/.test(action.placement||'')
    const label=title(action),system=iconFor(action),iconOnly=system&&(!action.text&&!action.children?.some(n=>n.text)||!!pane||action.children?.some(n=>n.kind==='label'))
    const bold=action.placement==='confirmationAction'?600:480
    const side=iconOnly?44:Math.min(maxAction,Math.max(48,measure(label,16,bold)+22))
    const offset=start?leading:trailing-side
    const color=action.disabled?muted:accent
    if(pressed===label)p.box(offset,navY-18,side,36,18,highlight)
    if(iconOnly)icon(system,offset+side/2,navY,20,color)
    else p.label(label,offset+side/2,navY,16,bold,color,'center',side-14)
    if(!action.disabled&&action.action)p.hit(label,offset,navY-22,side,44,()=>activate(action.action!))
    if(start)leading+=side
    else trailing-=side
  }
  const caption=Math.max(0,trailing-leading-10)
  const ideal=heading?Math.min(caption,measure(title(heading),17,640)):0
  const captionX=pane&&!direct?left:Math.max(leading+5+ideal/2,Math.min(cx,trailing-5-ideal/2))
  const align=pane&&!direct?'left':'center'
  if(heading)p.label(title(heading),captionX,navY-(subtitle?8:0),pane&&!direct?20:17,640,ink,align,caption)
  if(subtitle)p.label(title(subtitle),captionX,navY+11,12,440,muted,align,caption)
  if(tabs.length){
    const inset=w<330?5:10,side=(w-2*inset)/tabs.length
    tabs.forEach((tab,index)=>{
      const nodes=tab.children?.filter(n=>!n.hidden&&n.text)||[]
      const label=nodes[0]?.text||rowTitle(tab),badge=nodes[1]?.text
      const selected=tab.selected??/Bold/.test(nodes[0]?.font?.family||'')
      const color=tab.disabled?muted:selected?ink:muted
      const tx=x+inset+index*side,ty=top+navHeight-2
      if(selected||pressed===label)p.box(tx+1,ty,side-2,47,11,pressed===label?highlight:paper)
      const center=tx+side/2
      const system=iconFor(tab)
      if(system)icon(system,center,ty+14,17,color)
      if(badge) {
        p.box(center+6,ty+3,15,13,6.5,selected?accent:highlight)
        p.label(badge,center+13.5,ty+9.5,9,600,selected?'#fff':ink,'center',12)
      }
      p.label(label,center,ty+(system?34:23),side<60?9.5:12,selected?630:490,color,'center',side-4)
      if(!tab.disabled&&tab.action)p.hit(label,tx,ty,side,47,()=>activate(tab.action!))
    })
  }
  if(scroll>0||tabs.length)p.line(x,header-1,x+w,header-1,line,.75)
  let y=header+5-scroll
  const visible=(height:number)=>y+height>header&&y<limit
  c.save()
  c.beginPath();c.rect(x,header,w,Math.max(0,limit-header));c.clip()

  function cell(item:Element,height:number,prev?:Element,next?:Element) {
    const color=pressed===rowTitle(item)?highlight:paper
    const radius=Math.min(15,height/2)
    p.box(left,y,width,height,radius,color)
    if(isCell(prev))p.box(left,y,width,radius,0,color)
    if(isCell(next)){
      p.box(left,y+height-radius,width,radius,0,color)
      p.line(left+15,y+height-.5,right,y+height-.5,line,.65)
    }
  }

  const measureCount=(item:Element)=>measure(title(item),12,600)
  function trailingCounts(items:Element[],x:number,y:number,space:number) {
    const [plus,minus]=items
    const scale=Math.min(1,(space-6)/Math.max(1,measureCount(plus)+measureCount(minus)))
    const a=measureCount(plus)*scale,b=measureCount(minus)*scale
    p.label(title(plus),x-b-6,y,12,600,dark?'#7bdf99':'#167239','right',a+1)
    p.label(title(minus),x,y,12,600,dark?'#ff9d99':'#a22128','right',b+1)
  }

  for(let i=0;i<body.length;i++){
    const item=body[i],next=body[i+1],prev=body[i-1]
    const label=rowTitle(item)
    if(item.kind==='divider'){y+=12;continue}
    if(item.kind==='summary') {
      const [caption,...values]=item.children!
      if(visible(34)){
        p.label(title(caption),left+9,y+17,13,510,muted,'left',width*.52-14)
        trailingCounts(values,right-10,y+17,width*.48-12)
      }
      y+=34
      continue
    }
    if(item.kind==='metadata') {
      const nodes=item.children!,iconNode=nodes.find(n=>n.system)
      const [label,,path,caption]=nodes.filter(n=>n.kind==='text')
      const layout=measureText(p,path,width-12,12)
      const h=layout.height+32
      if(visible(h)){
        if(iconNode)icon(iconNode.system,left+12,y+11,16,muted)
        p.label(title(label),left+(iconNode?25:6),y+11,12,530,muted,'left',width-95)
        if(caption)p.label(title(caption),right-6,y+11,12,420,muted,'right',84)
        drawText(p,path,layout,left+6,y+24,muted,dark)
        p.line(left,y+h,right,y+h,line,.6)
      }
      y+=h+9
      continue
    }
    if(item.kind==='numbered'){
      const nodes=item.children!,diff=nodes.length===4
      const glyph=diff?nodes[2].text:undefined
      const added=glyph==='+',removed=glyph==='−'||glyph==='-'
      const col=w<350?20:25,indent=diff?col*2+19:col+9
      const code=nodes.at(-1)!
      const source=monospace(code)?code:{...code,font:{family:'Mono',size:12}}
      const layout=measureText(p,source,width-indent-4,12)
      const h=Math.max(20,layout.height+4)
      if(visible(h)) {
        const tint=added?dark?'#7bdf99':'#167239':removed?dark?'#ff9d99':'#a22128':muted
        const bg=added?dark?'#143322':'#e0f5e7':removed?dark?'#421f23':'#ffebed':paper
        p.box(left-5,y,width+10,h,0,bg)
        const lineY=y+layout.leading/2+2
        nodes.slice(0,diff?2:1).forEach((n,j)=>p.label(n.text||'',left+(j+1)*col,lineY,10,460,tint,'right',col-1))
        if(glyph)p.label(glyph,left+2*col+9,lineY,13,600,tint,'center',12)
        drawText(p,source,layout,left+indent,y+2,ink,dark)
        hit(code,code.text||'Text',left,y,width,h)
      }
      y+=h
      continue
    }
    if(item.kind==='picker'&&item.children?.length) {
      const values=item.children.filter(n=>!n.hidden)
      const side=width/Math.max(1,values.length)
      const font=Math.max(10,Math.min(14,...values.map(n=>14*(side-10)/Math.max(1,measure(title(n),14,560)))))
      if(visible(40)){
        p.box(left,y,width,36,10,dark?'#38383d':'#dedee3')
        values.forEach((option,i)=>{
          const text=title(option),offset=left+i*side
          if(option.selected)p.box(offset+2,y+2,side-4,32,8,paper)
          p.label(text,offset+side/2,y+18,font,option.selected?600:450,option.disabled?muted:ink,'center',side-8)
          hit(option,text,offset,y,side,40)
        })
      }
      y+=50
      continue
    }
    const run=inlineHeading(body,i)
    if(run) {
      const {before,button,after,size}=run
      const parts=[before,button,after].map(node=>{
        const text=title(node).trim(),strong=node===button?600:weight(node)
        return {node,text,strong,w:Math.min(width,measure(text,size,strong))}
      })
      const gap=measure(' ',size,500)
      const total=parts.reduce((n,part)=>n+part.w+gap,-gap)
      const split=parts[0].w<parts[2].w?2:1
      const lines=total<=width?[parts]:[parts.slice(0,split),parts.slice(split)]
      const row=Math.ceil(size*1.36)
      y+=6
      for(const line of lines) {
        const scale=Math.min(1,(width-gap*(line.length-1))/line.reduce((n,p)=>n+p.w,0))
        let cursor=cx-(line.reduce((n,p)=>n+p.w*scale+gap,-gap))/2
        for(const part of line) {
          const action=button===part.node,span=part.w*scale
          if(visible(row)){
            if(action&&pressed===part.text)p.box(cursor-4,y,span+8,row,7,highlight)
            p.label(part.text,cursor,y+row/2,size,part.strong,action&&!button.disabled?accent:ink,'left',span)
            if(action)hit(button,part.text,cursor-4,y-6,span+8,row+12)
          }
          cursor+=span+gap
        }
        y+=row
      }
      y+=20
      i+=2
      continue
    }
    if(item.kind==='text'&&next?.kind==='field'&&next.multiline&&!next.text&&!next.value&&(!item.font||item.font.size<18))continue
    if(item.kind==='field'&&item.multiline) {
      const placeholder=item.text||(!item.value&&prev?.kind==='text'&&(prev.font?.size||0)<18?prev.text:'')
      const controls:Element[]=[]
      for(const node of body.slice(i+1,i+5)) {
        if(node.kind!=='button'||!iconFor(node)||!node.accessibility)break
        controls.push(node)
      }
      const focus=!layered&&item.action===args.focused
      const value=focus?args.query:item.value
      const text={kind:'text',text:value||placeholder}
      const layout=measureText(p,text,width-32,16)
      const height=Math.max(96,Math.min(255,(bottom-top)*.28,boundary-y-scroll-78))
      const bar=controls.length?60:0
      if(visible(height+bar)){
        p.box(left,y,width,height+bar,18,paper,focus?accent:line)
        const offset=focus&&value?Math.max(0,layout.height-height+28):0
        c.save()
        c.beginPath();c.rect(left,y+10,width,height-20);c.clip()
        drawText(p,text,layout,left+16,y+14-offset,value?ink:muted,dark)
        if(focus){
          const cursor=left+16+(value?layout.last:0)
          const baseline=y+14+(value?layout.height:layout.leading)-layout.leading/2-offset
          p.line(cursor,baseline-10,cursor,baseline+10,accent,1.6)
        }
        c.restore()
        const a=Math.max(y,header),b=Math.min(y+height,limit)
        if(!item.disabled&&a<b)p.hit(placeholder||item.identifier||'Text field',left,a,width,b-a,()=>args.focus?.(item))
        const cy=y+height+bar/2-2
        const flexible=controls.filter(n=>n.children?.some(c=>c.text)).length
        const free=width-20-(controls.length-flexible)*46
        let cursor=left+10
        for(const [index,node] of controls.entries()) {
          const label=rowTitle(node),system=iconFor(node)
          const text=node.children?.find(e=>e.text&&!e.hidden)?.text
          const primary=index===controls.length-1&&!text
          const size=text?free/flexible:46
          const center=primary?right-33:cursor+size/2
          const color=node.disabled?muted:primary?'#fff':ink
          if(!text){
            p.box(center-20,cy-20,40,40,20,node.disabled?highlight:primary?(pressed===label?'#0056ba':'#0976ec'):pressed===label?highlight:panel)
            icon(system,center,cy,primary?23:21,color)
          }else{
            const pill=Math.min(size-8,measure(text,14,520)+56)
            p.box(center-pill/2,cy-18,pill,36,18,pressed===label?highlight:panel)
            icon(system,center-pill/2+17,cy,16,muted)
            p.label(text,center,cy,14,520,color,'center',pill-51)
            const suffix=node.children?.findLast(e=>e.system&&e.system!==system)
            if(suffix)icon(suffix.system,center+pill/2-15,cy,14,muted)
          }
          hit(node,label,center-size/2,cy-22,size,44)
          cursor+=size
        }
      }
      i+=controls.length
      y+=height+bar+12
      continue
    }
    if(item.kind==='field'||item.kind==='secure'||item.kind==='search'){
      const height=item.kind==='search'?40:46
      if(visible(height)){
        iosField(layered?{...args,focused:undefined}:args,item,left,y,width,height)
        if(!item.disabled) {
          const hit=p.controls.at(-1)!
          hit.y=Math.max(y,header);hit.height=Math.min(y+height,limit)-hit.y
        }
      }
      y+=height+10
      continue
    }
    if(item.kind==='progress'){
      if(visible(36)){
        c.beginPath();c.arc(cx,y+18,9,0,Math.PI*1.55);c.strokeStyle=muted;c.lineWidth=2;c.stroke()
      }
      y+=36
      continue
    }
    if(item.kind==='text'&&next?.kind==='text'&&/^(?:•|[-*]|\d+\.)$/.test(item.text||'')){
      const layout=measureText(p,next,width-28,15)
      if(visible(layout.height+10)){
        p.label(item.text!,left+9,y+layout.leading/2+3,14,480,ink,'center',18)
        drawText(p,next,layout,left+23,y+3,ink,dark)
        hit(next,next.text||'Text',left,y,width,layout.height+10)
      }
      i++
      y+=layout.height+11
      continue
    }
    if(item.kind==='text'&&item.role!=='term'){
      const note=item.role==='note',heading=item.role==='heading'
      const pad=note||heading?12:6
      const layout=measureText(p,item,width-pad*2,note?13:heading?14:15)
      const center=!note&&!heading&&!pages.some(v=>v.collection)&&!item.runs?.length&&!direct&&!pane
      if(heading)y+=9
      if(visible(layout.height+10)){
        drawText(p,item,layout,center?cx-layout.width/2:left+pad,y+5,note||heading||(item.font?.size||16)<=14?muted:ink,dark)
        hit(item,item.text||'Text',left,y,width,layout.height+10)
      }
      y+=layout.height+(note?18:10)
      continue
    }
    const value=item.role==='term'&&next?.role==='definition'?next:undefined
    if(value)i++
    const children=item.children?.filter(n=>!n.hidden)||[]
    const terms=children.filter(n=>n.text),images=children.filter(n=>n.system)
    const definition=value||terms.find(n=>n.role==='definition')
    const numbers=!definition&&terms.length>=3&&counts(terms.at(-2),terms.at(-1))?terms.slice(-2):[]
    const second=!definition&&terms.length>1+numbers.length?terms[1]:undefined
    const first=item.kind==='label'&&item.system?item:images.find(n=>n===children[0]&&(n.kind==='label'||terms.length>0))
    const end=images.findLast(n=>n!==first&&n===children.at(-1))
    const detail=end?.system||(item.kind==='link'?'chevron.right':undefined)
    const badge=images.find(n=>n!==first&&n!==end)
    const toggle=item.kind==='toggle'
    const outset=left+15+(first?28:0),inset=right-15-(detail?22:toggle?58:0)
    const detailWidth=definition?Math.min((inset-outset)*.48,measure(title(definition),15,430)):0
    const available=inset-outset-(definition?detailWidth+13:0)
    const numberWidth=numbers.length?Math.min(available*.45,measureCount(numbers[0])+measureCount(numbers[1])+8):0
    const headingWidth=available-(badge?22:0)-(numberWidth?numberWidth+9:0)
    const main=value?measureText(p,item,headingWidth,15):undefined
    const description=second?measureText(p,second,available,13):undefined
    const height=Math.max(50,(main?.height||20)+(description?description.height+6:0)+22)
    if(visible(height)){
      const primary=item.style?.includes('Prominent')
      if(primary)p.box(left,y,width,height,14,item.disabled?highlight:accent)
      else cell(item,height,prev,body[i+1])
      const cy=y+height/2,baseline=description?y+22:cy
      const tint=item.disabled?muted:item.role==='destructive'?'#ef3d36':primary?'#fff':item.kind==='button'&&!definition&&!second&&!item.style?accent:ink
      if(first)icon(first.system,left+24,cy,19,tint)
      if(main)drawText(p,item,main,outset,y+(height-main.height)/2,ink,dark)
      else p.label(label,primary?cx:outset,baseline,terms[0]?.font?.size||16,terms[0]?.font?weight(terms[0]):480,tint,primary?'center':'left',headingWidth)
      if(badge){
        const offset=Math.min(headingWidth,measure(label,terms[0]?.font?.size||16,600))
        icon(badge.system,outset+offset+13,baseline,14,muted)
      }
      if(numbers.length)trailingCounts(numbers,inset,baseline,numberWidth)
      if(description&&second)drawText(p,second,description,outset,y+36,muted,dark)
      if(definition)p.label(title(definition),inset,cy,15,430,muted,'right',detailWidth+1)
      if(detail)icon(detail,right-22,cy,19,detail.includes('checkmark')?accent:muted)
      if(toggle){
        p.box(right-64,cy-15,50,30,15,item.selected?'#30b95e':highlight)
        p.box(right-(item.selected?42:62),cy-13,26,26,13,'#fff')
      }
      for(const image of images)if(image.accessibility)p.text.push(image.accessibility)
      hit(item,label,left,y,width,height)
    }
    y+=height+(isCell(body[i+1])?0:6)
  }
  c.restore()
  return Math.max(0,y+scroll-boundary)
}
