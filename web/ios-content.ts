import {symbol,title,type Element,type Scene,type SceneArgs} from './ios-scene'
import {iosGlass} from './ios-symbols'
import {drawText,measureText,monospace} from './ios-text'

type Page=Scene['tree'][number]
const controls=(e:Element)=>e.kind==='button'||e.kind==='link'
const icon=(e:Element)=>e.system||e.children?.find(n=>n.system)?.system
const field=(e:Element)=>e.kind==='field'||e.kind==='secure'
export const hasInputBar=(pages:Page[])=>pages.some(p=>!p.owner&&p.column!=='sidebar'&&p.column!=='supplementary'&&p.elements.some(e=>e.placement==='bottomBar'&&field(e)))

const thumbnails=new WeakMap<Element,HTMLImageElement>()
function preview(item:Element,ready:()=>void) {
  let value=thumbnails.get(item)
  if(!value&&item.thumbnail?.startsWith('data:image/png;base64,')){
    value=new Image()
    value.onload=ready
    value.src=item.thumbnail
    thumbnails.set(item,value)
  }
  return value?.complete&&value.naturalWidth?value:undefined
}

function inlineItems(tree:Page[],owner:Page) {
  const items:{image?:Element,caption:Element[],remove:Element}[]=[]
  const seen=new Set<Page>()
  for(const page of tree) {
    if(page.parent===undefined||page.owner)continue
    const stack=tree[page.parent]
    if(!stack||stack.parent===undefined||tree[stack.parent]!==owner||stack.axis!==1)continue
    const remove=page.elements.find(n=>n.kind==='button'&&icon(n)==='xmark')
    if(!remove)continue
    const nested=tree.filter(n=>n.parent!==undefined&&tree[n.parent]===page&&!n.owner)
    const children=[...page.elements,...nested.flatMap(p=>p.elements)]
    const image=children.find(n=>n.kind==='image')
    const caption=children.filter(n=>n.kind==='text'&&!n.hidden)
    if(!image&&!caption.length)continue
    items.push({image,caption,remove})
    seen.add(page)
    nested.forEach(n=>seen.add(n))
  }
  return {items,seen}
}

// SwiftUI can evaluate child bodies after all their siblings. Walk parents
// in display order so a delayed child stays beside its original row.
function inOrder(pages:Page[]) {
  const children=new Map<number|undefined,number[]>()
  pages.forEach((page,i)=>{
    if(page.owner)return
    const key=page.parent!==undefined&&page.parent<i&&!pages[page.parent].owner?page.parent:undefined
    const list=children.get(key)||[]
    list.push(i);children.set(key,list)
  })
  const result:Page[]=[]
  function walk(key?:number) {
    for(const index of children.get(key)||[]) {
      result.push(pages[index])
      walk(index)
    }
  }
  walk()
  return result
}

export function panelRail(args:SceneArgs) {
  const {m}=args.paint
  if(m.right<72||m.height<=450)return []
  const actions=args.scene.tree.filter(page=>!page.owner&&page.column==='supplementary')
    .flatMap(page=>page.elements.filter(e=>!e.hidden&&controls(e)&&
      (e.placement==='bottomBar'||e.placement==='topBarTrailing')))
  return actions.some(e=>e.placement==='bottomBar')?actions:[]
}
function glassButton(args:SceneArgs,item:Element,x:number,y:number,w=44,round=true) {
  const {paint:p,pressed,dark,repaint}=args
  const label=title(item),image=icon(item)
  const ink=item.disabled?dark?'#818184':'#97979d':dark?'#eaeaed':'#1b1b1d'
  const active=!item.disabled&&pressed===label
  if(round||active)iosGlass(p,x-w/2,y-w/2,w,w,dark,active)
  if(image){
    const size=image.startsWith('sidebar.')?(w===48?23.5:25):image==='ellipsis'&&w<48?20:22
    symbol(p,image,x-size/2,y-size/2,size,ink,repaint)
  }else p.label(label,x,y,13,550,ink,'center',w-6)
  if(item.disabled||!item.action&&!item.menu?.length)return
  p.hit(label,x-w/2,y-w/2,w,w,()=>{if(item.action)args.activate(item.action)})
  if(item.menu?.length)args.row?.(item)
}

// Keep the trailing toolbar in the device inset even when expanding a
// supplementary column has removed the editor and its navigation bar.
export function iosActionRail(args:SceneArgs,trailing:Element[]) {
  const {paint:p,dark}=args
  const {m}=p,x=m.width-48
  const tools=trailing.filter(n=>n.placement!=='bottomBar')
  const bottom=trailing.filter(n=>n.placement==='bottomBar').reverse()
  const available=m.height-224-24
  const scale=Math.min(1,available/Math.max(1,bottom.length*55+tools.length*50))
  const pitch=50*scale,size=48*scale
  if(tools.length)iosGlass(p,x-size/2,224,size,tools.length*pitch,dark)
  tools.forEach((e,i)=>glassButton(args,e,x,224+pitch*(i+.5),size,false))
  bottom.forEach((e,i)=>glassButton(args,e,x,m.height-24-size/2-i*55*scale,size))
}

export function iosContentBar(args:SceneArgs) {
  const {paint:p,scene,dark,scroll,pressed,repaint,activate}=args
  const {ctx:c,m}=p
  const ordered=inOrder(scene.tree).filter(page=>page.column!=='sidebar'&&page.column!=='supplementary')
  const editor=ordered.find(v=>v.elements.some(n=>field(n)&&n.placement==='bottomBar'))!
  const chips=inlineItems(scene.tree,editor)
  const pages=ordered.filter(page=>!chips.seen.has(page))
  const values=pages.flatMap(v=>v.elements.filter(e=>!e.hidden))
  const bar=editor.elements.filter(n=>!n.hidden)
  const input=bar.find(field)!
  const buttons=bar.filter(controls)
  const principal=values.filter(e=>e.kind==='text'&&e.placement==='principal'&&e.text)
  const heading=principal[0]||values.find(e=>e.kind==='title')
  const subtitle=principal[1]||values.find(e=>e.kind==='subtitle')
  const nav=values.filter(e=>e.placement&&!buttons.includes(e)&&controls(e))
  const leading=nav.filter(e=>e.placement==='principal'||e.placement?.includes('Leading'))
  const trailing=nav.filter(e=>!leading.includes(e))
  if(args.panelWidth)trailing.push(...panelRail(args))
  const strip=m.right>=72&&m.height>450&&trailing.some(e=>e.placement==='bottomBar')
  const bg=dark?'#121212':'#fcfcfd',ink=dark?'#eaeaed':'#1b1b1d'
  const line=dark?'#353537':'#e1e2e6',shade=dark?'#262629':'#f1f1f4',paper=dark?'#1c1c1d':'#fff'
  const muted=dark?'#aaaaaf':'#66686f',accent=dark?'#61aaff':'#1671df'
  const edge=args.panelWidth||(strip?12:0)
  const width=Math.min(780,m.width-m.left-m.right-edge),left=m.left+(m.width-m.left-m.right-edge-width)/2
  const pad=width<370?14:16,inner=width-pad*2,right=left+width
  const header=m.top+(strip?82:m.height<520?47:59),center=strip?48:(header+m.top)/2
  const value=input.action===args.focused?args.query??'':input.value||''
  const content={text:value||title(input),kind:'text'}
  const expanded=buttons.length>2
  const inset=expanded?0:buttons.length*44
  const boxWidth=width-26
  const draft=measureText(p,content,boxWidth-inset-14,15)
  const textHeight=Math.max(49,Math.min(draft.height+20,draft.leading*4+20))
  const bottom=m.height-m.bottom-10-textHeight-(expanded?43:0)
  const columns=Math.max(1,Math.min(chips.items.length,Math.floor((boxWidth+6)/145)))
  const rows=Math.ceil(chips.items.length/columns)
  const chipHeight=Math.min(62,Math.max(38,(bottom-header-75)/Math.max(1,rows)))
  const top=header+1,limit=bottom-10-rows*chipHeight
  const drawIcon=(name:string,x:number,y:number,size:number,color:string)=>symbol(p,name,x-size/2,y-size/2,size,color,repaint)
  function hit(node:Element,x:number,y:number,w:number,h:number,clip=false) {
    const start=clip?Math.max(top,y):y,end=clip?Math.min(limit,y+h):y+h
    if((!node.action&&!node.menu?.length)||node.disabled||start>=end)return
    const label=title(node)
    p.hit(label,x,start,w,end-start,()=>{if(node.action&&node.kind!=='text')activate(node.action)})
    if(node.menu?.length)args.row?.(node)
  }
  function button(node:Element,x:number,y:number,w:number,filled=false,clip=false) {
    const label=title(node),image=icon(node),color=filled?bg:ink
    const cy=y+21
    c.globalAlpha=node.disabled?.45:pressed===label?.6:1
    if(filled)p.box(x+(w-34)/2,cy-17,34,34,9,ink)
    const text=node.children?.find(n=>n.text)?.text
    if(image)drawIcon(image,text?x+17:x+w/2,cy,filled?19:20,color)
    if(text||!image)p.label(text||label,image?x+32:x+w/2,cy,13,520,color,image?'left':'center',w-(image?39:4))
    c.globalAlpha=1
    hit(node,x,y,w,42,clip)
  }
  p.box(m.left,0,m.width-m.left,m.height,0,bg)
  let start=left+pad
  if(scene.canGoBack&&!leading.length){
    drawIcon('chevron.left',start+8,center,24,ink)
    p.hit('Back',start-12,center-22,44,44,()=>args.back?.())
    start+=33
  }
  if(strip)start+=8
  leading.forEach(e=>{glassButton(args,e,start+22,center);start+=56})
  let end=right-pad
  if(strip) {
    iosActionRail(args,trailing)
  }else if(trailing.length) {
    end-=trailing.length*42+8
    iosGlass(p,end,center-21,trailing.length*42+4,42,dark)
    trailing.forEach((e,i)=>glassButton(args,e,end+23+i*42,center,42,false))
    end-=9
  }
  if(heading)p.label(title(heading),start,center-(subtitle?8:0),strip?17:16,630,ink,'left',end-start)
  if(subtitle)p.label(title(subtitle),start,center+11,12,440,muted,'left',end-start)
  p.line(m.left,header,m.width-m.right,header,line,.7)
  c.save()
  c.beginPath();c.rect(left,top,width,Math.max(0,limit-top));c.clip()
  let y=top+17-scroll
  const visible=(height:number)=>y+height>top&&y<limit
  const x=left+pad
  function paragraph(e:Element,dx=0,gap=12){
    const bubble=e.attributed&&!!e.menu?.length
    const w=bubble?inner*.87-27:inner-dx
    const text=measureText(p,e,w)
    const h=text.height+(bubble?23:0)
    if(visible(h)) {
      const offset=bubble?x+inner-text.width-28:x+dx
      if(bubble)p.box(offset,y,text.width+28,h,17,shade)
      drawText(p,e,text,offset+(bubble?14:0),y+(bubble?11:0),ink,dark)
      hit(e,offset,y,bubble?text.width+28:w,h,true)
    }
    y+=h+gap
  }
  for(const page of pages) {
    const nodes=page.elements.filter(e=>!e.hidden&&!e.placement&&!['title','subtitle'].includes(e.kind))
    if(!nodes.length)continue
    if(nodes[0]?.kind==='image'&&nodes[0].thumbnail) {
      const image=preview(nodes[0],repaint)
      const h=Math.min(150,nodes[0].height||96)
      if(visible(h)&&image)p.image(image,x,y,h,h,12)
      y+=h+9
      continue
    }
    if(nodes.length===3&&nodes[0].kind==='image'&&nodes[0].width&&nodes[1].kind==='text'&&nodes[2].kind==='text') {
      const w=Math.min(236,inner)
      if(visible(52)){
        p.box(x,y,w,52,12,shade)
        if(nodes[0].system)drawIcon(nodes[0].system,x+22,y+26,23,accent)
        p.label(title(nodes[1]),x+43,y+17,13,580,ink,'left',w-55)
        p.label(title(nodes[2]),x+43,y+35,11,450,muted,'left',w-55)
      }
      y+=61
      continue
    }
    if(page.axis===1&&nodes.some(monospace)){
      const code=nodes.find(monospace)!,language=nodes.find(n=>n.kind==='text'&&n!==code)
      const action=nodes.find(controls),layout=measureText(p,code,inner-24)
      const h=layout.height+54
      if(visible(h)){
        p.box(x,y,inner,h,13,shade,line)
        if(language)p.label(title(language),x+12,y+18,13,550,muted,'left',inner-68)
        if(action)button(action,x+inner-44,y-3,43,false,true)
        p.line(x,y+36,x+inner,y+36,line)
        drawText(p,code,layout,x+12,y+44,ink,dark)
        hit(code,x+12,y+44,inner-24,layout.height,true)
      }
      y+=h+14
      continue
    }
    if(page.axis===1&&nodes.every(n=>n.kind==='text')) {
      const n=nodes.findIndex(node=>!node.font?.family?.includes('Bold'))
      if(n>0&&nodes.length%n===0) {
        const w=inner/n
        for(let i=0;i<nodes.length;i+=n){
          const row=nodes.slice(i,i+n),layouts=row.map(node=>measureText(p,node,w-17,13))
          const height=Math.max(...layouts.map(t=>t.height))+18
          if(visible(height)){
            p.box(x,y,inner,height,0,i?paper:shade,line)
            row.forEach((node,j)=>{
              if(j)p.line(x+w*j,y,x+w*j,y+height,line)
              drawText(p,node,layouts[j],x+w*j+8,y+9,ink,dark)
            })
          }
          y+=height
        }
        y+=15
        continue
      }
    }
    if(nodes.length>1&&nodes.every(n=>controls(n)&&icon(n)&&!n.children?.some(c=>c.text))) {
      if(visible(42))nodes.forEach((node,i)=>button(node,x+i*43-9,y,42,false,true))
      y+=48
      continue
    }
    for(let i=0;i<nodes.length;i++){
      const e=nodes[i],next=nodes[i+1]
      if((e.kind==='image'||(e.kind==='text'&&/^(?:\d+\.|•|-)$/.test(title(e))))&&next?.kind==='text') {
        if(visible(23)){
          if(e.system)drawIcon(e.system,x+10,y+11,17,muted)
          else p.label(title(e),x,y+11,15,460,muted)
        }
        paragraph(next,27,9);i++
      } else if(e.kind==='text'&&e.text)paragraph(e)
      else if(controls(e)){
        if(visible(42)){
          const glyph=icon(e),label=title(e),arrow=e.children?.some(c=>c.system==='chevron.right')
          if(pressed===label)p.box(x-6,y,inner+12,42,9,shade)
          if(glyph)drawIcon(glyph,x+10,y+21,18,muted)
          p.label(label,x+(glyph?27:0),y+21,14,480,muted,'left',inner-(arrow?50:30))
          if(arrow)drawIcon('chevron.right',x+inner-10,y+21,16,muted)
          hit(e,x,y,inner,42,true)
        }
        y+=50
      }else if(e.kind==='progress'){
        if(visible(24))for(let j=0;j<3;j++)p.box(x+j*9,y+7,5,5,2.5,muted)
        y+=26
      }else if(e.kind==='label')paragraph(e)
    }
  }
  c.restore()
  const fieldX=left+13,indent=!expanded&&buttons.length>1?44:0
  const textX=fieldX+indent+(indent?4:13),textWidth=boxWidth-inset
  const active=input.action===args.focused
  const chipWidth=Math.min(207,(boxWidth+6)/columns-6)
  chips.items.forEach(({image,caption,remove},i)=>{
    const x=fieldX+(i%columns)*(chipWidth+6),y=limit+10+Math.floor(i/columns)*chipHeight
    const h=chipHeight-6,thumb=image&&preview(image,repaint)
    p.box(x,y,chipWidth,h,12,shade,line)
    if(thumb)p.image(thumb,x+4,y+4,h-8,h-8,8)
    else if(image?.system)drawIcon(image.system,x+20,y+h/2,21,accent)
    const inset=thumb?h+4:36,free=chipWidth-inset-32
    p.label(caption[0]?.text||remove.accessibility||'',x+inset,y+h/2-(caption[1]&&h>=40?8:0),12,570,ink,'left',free)
    if(caption[1]&&h>=40)p.label(title(caption[1]),x+inset,y+h/2+9,11,430,muted,'left',free)
    drawIcon('xmark',x+chipWidth-17,y+h/2,15,muted)
    hit(remove,x+chipWidth-35,y,35,h)
  })
  p.box(fieldX,bottom,boxWidth,textHeight,16,paper,active?accent:line)
  c.save();c.beginPath();c.rect(textX-2,bottom+6,textWidth-7,textHeight-12);c.clip()
  const dy=bottom+Math.min((textHeight-draft.height)/2,textHeight-draft.height-10)
  drawText(p,content,draft,textX,dy,value?ink:muted,dark)
  if(active) {
    const cursorX=textX+1+(value?draft.last:0)
    const cursorY=dy+(value?draft.height-draft.leading:0)
    p.line(cursorX,cursorY+1,cursorX,cursorY+21,accent,1.5)
  }
  c.restore()
  p.hit(title(input)||'Text field',fieldX+indent,bottom,textWidth,textHeight,()=>args.focus?.(input))
  buttons.forEach((e,i)=>{
    const last=i===buttons.length-1
    const x=last?right-58:left+15+i*44
    const send=last&&icon(e)==='arrow.up'
    button(send&&!value.trim()?{...e,disabled:true}:e,x,expanded?bottom+textHeight+2:bottom+textHeight/2-21,expanded&&i>0&&!last?inner-85:43,last)
  })
  return Math.max(0,y+scroll+9-limit)
}
