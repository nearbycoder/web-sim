import { Foundation } from './foundation.mjs'
import { createGradient,linearGradient } from './graphics.mjs'
import { imageFromData,imageRepresentation,imageThumbnail } from './image-codecs.mjs'
import { hostedMessage,hostedReceiver,registerHostedView } from './hosted.mjs'
import { presentPhotosPicker } from './photosui.mjs'
import { hex } from './image.mjs'
import { recordScope } from './oil.mjs'
import makeUIKit from '../wasm/uiview.mjs'

const utf16=new TextDecoder('utf-16le')
const f32=new Float32Array(1),u32=new Uint32Array(f32.buffer)
const readFloat=(g,i)=>{u32[0]=g.x('S'+i)>>>0;return f32[0]}
const writeFloat=(g,i,v)=>{f32[0]=Number(v??0);g.reg('S'+i,u32[0])}
const signedInt=v=>{
  const b=typeof v==='bigint'?v:BigInt(v)
  return Number(BigInt.asIntN(64,b))
}
const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v))

const LAYER_TYPES=new Set(['CALayer','CAGradientLayer','CAShapeLayer','CATextLayer'])
const SCROLL_TYPES=new Set(['UIScrollView','UITableView','UITextView'])
const FEEDBACK_TYPES=new Set(['UIImpactFeedbackGenerator','UINotificationFeedbackGenerator','UISelectionFeedbackGenerator','UIFeedbackGenerator'])
const IMPACT_STYLES=['light','medium','heavy','soft','rigid']
const NOTIFICATION_TYPES=['success','warning','error']
const UIControlEventTouchUpInside=1<<6
const UIControlEventValueChanged=1<<12
const UIControlEventPrimaryActionTriggered=1<<13

function typeName(g,obj) {
  const rec=g.objects.get(obj)
  return rec?.base||rec?.name||g.objName(obj)
}

function ensureLiteral(g,p) {
  if(!p||g.objects.has(p))return
  const strings=g.image?.sections?.get('__cfstring')
  if(!strings)return
  const base=strings.addr,rel=p-base
  if(base&&p>=base&&rel%32===0&&rel+32<=strings.size) {
    const count=Number(g.word(p+24))
    if(count>1048576)throw new Error('Oversized Objective-C string')
    const wide=(g.u32(p+8)&16)!==0
    const data=Number(g.word(p+16))
    const value=wide?utf16.decode(g.read(data,count*2)):g.string(data,count)
    g.objects.set(p,{name:'NSString',value})
  }
}

function readString(g,p) {
  if(!p)return ''
  ensureLiteral(g,p)
  const v=g.objects.get(p)?.value
  return typeof v==='string'?v:v==null?'':String(v)
}

function readArray(g,p) {
  if(!p)return []
  const v=g.objects.get(p)?.value
  return Array.isArray(v)?v:[]
}

function resolveColor(g,refOrRec) {
  if(!refOrRec)return undefined
  const rec=typeof refOrRec==='number'?g.objects.get(refOrRec):refOrRec
  const v=rec?.value
  return typeof v==='string'?v:undefined
}

function lookupGuestMethod(g,receiver,selector) {
  if(!receiver)return null
  const classes=g.uiKit?.classes||g.hostedClasses
  if(!classes?.size)return null
  const rec=g.objects.get(receiver)
  let cls=rec?.cls||(classes.has(receiver)?Number(g.word(receiver)):0)
  for(let i=0;i<64&&cls&&classes.has(cls);i++) {
    const info=classes.get(cls)
    if(!info.methods.has(selector))info.methods.set(selector,g.method(cls,selector))
    const entry=info.methods.get(selector)
    if(entry)return entry
    cls=info.parent
  }
  return null
}

function invokeGuestMethod(g,receiver,selector,...args) {
  const entry=lookupGuestMethod(g,receiver,selector)
  if(!entry)return {found:false,value:0n}
  const regs={0:receiver,1:entry.sel}
  for(let i=0;i<args.length;i++)regs[i+2]=args[i]
  const value=g.call(entry.imp,regs)[0]
  return {found:true,value}
}

function invokeBlock(g,block,...args) {
  if(!block)return
  const fn=g.ptr(block+16)
  if(!fn)return
  const regs={0:block,21:0}
  for(let i=0;i<args.length;i++)regs[i+1]=args[i]
  g.call(fn,regs)
}

function allocateClassInstance(g,cls,fallbackName='UIView') {
  const classes=g.uiKit?.classes||g.hostedClasses
  if(cls&&classes?.has(cls)) {
    const info=classes.get(cls)
    let cur=info.parent
    for(let i=0;i<64&&cur&&classes.has(cur);i++)cur=classes.get(cur).parent
    const base=cur?g.objName(cur):fallbackName
    const bytes=Math.max(8,info.size||8)
    const p=g.alloc(bytes)
    g.put(p,cls)
    g.objects.set(p,{name:info.name,cls,base,hosted:!g.uiKit})
    return p
  }
  const name=cls?g.objName(cls):fallbackName
  return g.object(name,undefined,cls||0)
}

function ensureLayer(g,viewPtr) {
  const view=g.objects.get(viewPtr)
  if(!view)return 0
  if(view.layer)return view.layer
  const layerPtr=g.object('CALayer')
  const layer=g.objects.get(layerPtr)
  layer.ownerView=viewPtr
  if(view.clipsToBounds!==undefined)layer.masksToBounds=view.clipsToBounds
  view.layer=layerPtr
  return layerPtr
}

function removeChildView(g,childPtr) {
  const child=g.objects.get(childPtr)
  if(!child)return
  const oldParent=child.parent
  if(oldParent) {
    const parent=g.objects.get(oldParent)
    if(parent?.children) {
      const idx=parent.children.indexOf(childPtr)
      if(idx>=0)parent.children.splice(idx,1)
    }
    if(parent?.arrangedSubviews) {
      const idx=parent.arrangedSubviews.indexOf(childPtr)
      if(idx>=0)parent.arrangedSubviews.splice(idx,1)
    }
  }
  child.parent=0
}

function addChildView(g,parentPtr,childPtr) {
  const parent=g.objects.get(parentPtr),child=g.objects.get(childPtr)
  if(!parent||!child)throw new Error('Invalid UIKit subview')
  let cur=parentPtr
  for(let i=0;i<129&&cur;i++) {
    if(i>=128||cur===childPtr)throw new Error('Invalid UIKit subview')
    cur=g.objects.get(cur)?.parent||0
  }
  removeChildView(g,childPtr)
  parent.children??=[]
  parent.children.push(childPtr)
  child.parent=parentPtr
}

function removeFromSuperlayer(g,layerPtr) {
  const layer=g.objects.get(layerPtr)
  if(!layer)return
  const parentPtr=layer.superlayer
  if(parentPtr) {
    const parent=g.objects.get(parentPtr)
    if(parent?.sublayers) {
      const idx=parent.sublayers.indexOf(layerPtr)
      if(idx>=0)parent.sublayers.splice(idx,1)
    }
  }
  layer.superlayer=0
}

function addSublayer(g,parentPtr,childPtr) {
  const parent=g.objects.get(parentPtr),child=g.objects.get(childPtr)
  if(!parent||!child)return
  let cur=parentPtr
  for(let i=0;i<129&&cur;i++) {
    if(i>=128||cur===childPtr)return
    cur=g.objects.get(cur)?.superlayer||0
  }
  removeFromSuperlayer(g,childPtr)
  parent.sublayers??=[]
  parent.sublayers.push(childPtr)
  child.superlayer=parentPtr
  g.dirty=true
}

function isViewHidden(g,p) {
  const view=g.objects.get(p)
  if(!view)return true
  if(view.hidden)return true
  if(view.layer&&g.objects.get(view.layer)?.hidden)return true
  return false
}

function layoutStackView(g,stackPtr) {
  const stack=g.objects.get(stackPtr)
  if(!stack?.arrangedSubviews?.length)return
  const visible=stack.arrangedSubviews.filter(p=>!isViewHidden(g,p))
  if(!visible.length)return
  const frame=stack.frame||{x:0,y:0,width:0,height:0}
  const width=frame.width||0,height=frame.height||0
  const vertical=(stack.axis??0)===1
  const spacing=stack.spacing??0
  const distribution=stack.distribution??0
  const alignment=stack.alignment??0
  const n=visible.length
  const totalGap=spacing*Math.max(0,n-1)
  const mainAvail=Math.max(0,(vertical?height:width)-totalGap)
  const crossAvail=vertical?width:height

  const frames=visible.map(p=>{
    const rec=g.objects.get(p)
    const f=rec.frame||{x:0,y:0,width:0,height:0}
    return {rec,f,main:vertical?(f.height||0):(f.width||0),cross:vertical?(f.width||0):(f.height||0)}
  })

  const mainSizes=new Array(n).fill(0)
  let gap=spacing
  if(distribution===1) { // FillEqually
    const each=mainAvail/n
    mainSizes.fill(each)
  } else if(distribution===2) { // FillProportionally
    const sum=frames.reduce((a,c)=>a+c.main,0)
    if(sum>0&&mainAvail>0) {
      for(let i=0;i<n;i++)mainSizes[i]=frames[i].main*(mainAvail/sum)
    } else {
      mainSizes.fill(mainAvail/n)
    }
  } else if(distribution===3) { // EqualSpacing
    const sum=frames.reduce((a,c)=>a+c.main,0)
    if(sum>0) {
      for(let i=0;i<n;i++)mainSizes[i]=frames[i].main>0?frames[i].main:(mainAvail/n)
      const used=mainSizes.reduce((a,c)=>a+c,0)
      if(n>1&&(vertical?height:width)>used)gap=Math.max(spacing,((vertical?height:width)-used)/(n-1))
    } else {
      mainSizes.fill(mainAvail/n)
    }
  } else { // Fill (0) or EqualCentering (4)
    let explicitSum=0,unsized=0
    for(const c of frames) {
      if(c.main>0)explicitSum+=c.main
      else unsized++
    }
    if(unsized===n) {
      mainSizes.fill(mainAvail/n)
    } else if(unsized>0) {
      const rem=Math.max(0,mainAvail-explicitSum)/unsized
      for(let i=0;i<n;i++)mainSizes[i]=frames[i].main>0?frames[i].main:rem
    } else {
      for(let i=0;i<n;i++)mainSizes[i]=frames[i].main
    }
  }

  let cursor=0
  for(let i=0;i<n;i++) {
    const item=frames[i]
    const mSize=mainSizes[i]
    let cSize,cPos
    if(alignment===0) { // Fill
      cSize=crossAvail>0?crossAvail:item.cross
      cPos=0
    } else if(alignment===3) { // Center
      cSize=item.cross>0?item.cross:crossAvail
      cPos=(crossAvail-cSize)/2
    } else if(alignment===4) { // Trailing / Bottom
      cSize=item.cross>0?item.cross:crossAvail
      cPos=crossAvail-cSize
    } else { // Leading / Top / Baseline
      cSize=item.cross>0?item.cross:crossAvail
      cPos=0
    }
    item.rec.frame=vertical
      ?{x:cPos,y:cursor,width:cSize,height:mSize}
      :{x:cursor,y:cPos,width:mSize,height:cSize}
    cursor+=mSize+gap
  }
}

function layoutTableCell(g,cellPtr,y,tableWidth,rowHeight) {
  const cell=g.objects.get(cellPtr)
  if(!cell)return
  cell.frame={x:0,y,width:tableWidth,height:rowHeight}
  if(cell.contentView) {
    const cv=g.objects.get(cell.contentView)
    if(cv)cv.frame={x:0,y:0,width:tableWidth,height:rowHeight}
  }
  const titlePtr=cell.textLabel,detailPtr=cell.detailTextLabel
  const titleRec=titlePtr?g.objects.get(titlePtr):null
  const detailRec=detailPtr?g.objects.get(detailPtr):null
  const hasDetail=Boolean(detailRec&&detailRec.text)
  const labelW=Math.max(0,tableWidth-32)
  if(titleRec&&(!titleRec.explicitFrame)) {
    titleRec.frame=hasDetail
      ?{x:16,y:4,width:labelW,height:Math.max(18,Math.round(rowHeight*0.52))}
      :{x:16,y:0,width:labelW,height:rowHeight}
  }
  if(detailRec&&(!detailRec.explicitFrame)) {
    detailRec.frame={x:16,y:Math.max(22,Math.round(rowHeight*0.52)),width:labelW,height:Math.max(16,Math.round(rowHeight*0.42))}
  }
}

function makeIndexPath(g,row,section) {
  const p=g.object('NSIndexPath',{row,item:row,section})
  const rec=g.objects.get(p)
  rec.row=row
  rec.item=row
  rec.section=section
  return p
}

function reloadTableView(g,tablePtr) {
  const table=g.objects.get(tablePtr)
  if(!table)return
  if(table.reloading)return
  table.reloading=true
  try {
    // Remove previously populated table cells
    if(table.tableCells?.length) {
      for(const cellPtr of table.tableCells)removeChildView(g,cellPtr)
    }
    table.tableCells=[]
    table.cellMap=new Map()
    table.sectionCounts=[]
    const ds=table.dataSource
    if(!ds) {
      table.dataLoaded=true
      g.dirty=true
      return
    }
    const secCall=invokeGuestMethod(g,ds,'numberOfSectionsInTableView:',tablePtr)
    const sections=secCall.found?clamp(signedInt(secCall.value),0,256):1
    const tableWidth=table.frame?.width||g.options?.display?.width||393
    const defaultHeight=table.rowHeight>0?table.rowHeight:44
    let y=0,totalCells=0
    for(let s=0;s<sections&&totalCells<512;s++) {
      const rowCall=invokeGuestMethod(g,ds,'tableView:numberOfRowsInSection:',tablePtr,s)
      const rows=rowCall.found?clamp(signedInt(rowCall.value),0,512-totalCells):0
      table.sectionCounts.push(rows)
      for(let r=0;r<rows&&totalCells<512;r++) {
        const ip=makeIndexPath(g,r,s)
        const cellCall=invokeGuestMethod(g,ds,'tableView:cellForRowAtIndexPath:',tablePtr,ip)
        const cellPtr=Number(cellCall.value)
        if(cellPtr&&g.objects.has(cellPtr)) {
          let rh=defaultHeight
          if(table.delegate) {
            const hCall=invokeGuestMethod(g,table.delegate,'tableView:heightForRowAtIndexPath:',tablePtr,ip)
            if(hCall.found) {
              const h=g.double(0)
              if(Number.isFinite(h)&&h>0)rh=h
            }
          }
          const cellRec=g.objects.get(cellPtr)
          cellRec.tableView=tablePtr
          cellRec.indexPath=ip
          cellRec.rowHeight=rh
          layoutTableCell(g,cellPtr,y,tableWidth,rh)
          addChildView(g,tablePtr,cellPtr)
          table.tableCells.push(cellPtr)
          table.cellMap.set(s+':'+r,cellPtr)
          y+=rh
          totalCells++
        }
      }
    }
    table.contentSize={width:tableWidth,height:y}
    table.dataLoaded=true
    g.dirty=true
  } finally {
    table.reloading=false
  }
}

function relayoutTableCells(g,tablePtr) {
  const table=g.objects.get(tablePtr)
  if(!table?.tableCells?.length)return
  const tableWidth=table.frame?.width||0
  if(!tableWidth)return
  let y=0
  for(const cellPtr of table.tableCells) {
    const cell=g.objects.get(cellPtr)
    if(!cell)continue
    const rh=cell.rowHeight||(table.rowHeight>0?table.rowHeight:44)
    layoutTableCell(g,cellPtr,y,tableWidth,rh)
    y+=rh
  }
  table.contentSize={width:tableWidth,height:y}
}

function ensureCellContentView(g,cellPtr) {
  const cell=g.objects.get(cellPtr)
  if(!cell)return 0
  if(cell.contentView)return cell.contentView
  const cv=g.object('UIView')
  cell.contentView=cv
  addChildView(g,cellPtr,cv)
  return cv
}

function ensureCellLabel(g,cellPtr,key) {
  const cell=g.objects.get(cellPtr)
  if(!cell)return 0
  if(cell[key])return cell[key]
  const cv=ensureCellContentView(g,cellPtr)
  const lbl=g.object('UILabel')
  cell[key]=lbl
  addChildView(g,cv,lbl)
  return lbl
}

function ensureCellImageView(g,cellPtr) {
  const cell=g.objects.get(cellPtr)
  if(!cell)return 0
  if(cell.imageView)return cell.imageView
  const cv=ensureCellContentView(g,cellPtr)
  const iv=g.object('UIImageView')
  cell.imageView=iv
  addChildView(g,cv,iv)
  return iv
}

function dequeueCell(g,tablePtr,idPtr,requireCell) {
  const table=g.objects.get(tablePtr)
  if(!table)return 0
  const idStr=readString(g,idPtr)
  const pool=table.reusePool?.get(idStr)
  if(pool?.length) {
    const cell=pool.pop()
    invokeGuestMethod(g,cell,'prepareForReuse')
    return cell
  }
  const cls=table.registeredClasses?.get(idStr)
  if(!cls&&!requireCell)return 0
  const cell=allocateClassInstance(g,cls||0,'UITableViewCell')
  const rec=g.objects.get(cell)
  rec.reuseIdentifier=idStr
  rec.reuseIdentifierRef=idPtr
  const idObj=idPtr||g.object('NSString',idStr)
  const initRes=invokeGuestMethod(g,cell,'initWithStyle:reuseIdentifier:',0,idObj)
  if(!initRes.found)invokeGuestMethod(g,cell,'init')
  return cell
}

function activeController(g,controllerPtr) {
  let cur=controllerPtr
  const seen=new Set()
  for(let i=0;i<16&&cur&&!seen.has(cur);i++) {
    seen.add(cur)
    const rec=g.objects.get(cur)
    if(!rec)break
    const kind=rec.base||rec.name||g.objName(cur)
    if(kind==='UINavigationController') {
      const stack=rec.viewControllers
      if(stack?.length) {
        cur=stack[stack.length-1]
        continue
      }
      break
    }
    if(kind==='UITabBarController') {
      const tabs=rec.viewControllers
      if(tabs?.length) {
        const idx=clamp(rec.selectedIndex??0,0,tabs.length-1)
        cur=tabs[idx]
        continue
      }
      break
    }
    break
  }
  return cur
}

function allocActionId(g,p,view) {
  const prev=view.action||0
  let id=prev
  if(!id) {
    if(g.uiKit) {
      id=g.uiKit.nextAction=(g.uiKit.nextAction||1)
      g.uiKit.nextAction=id+1
    } else {
      g._nextAction=(g._nextAction||1)
      id=g._nextAction++
    }
    view.action=id
  }
  g.actions??=new Map()
  g.actions.set(id,p)
  return id
}

function hasTargetMask(view,mask) {
  const targets=view.targets
  if(!targets?.length)return false
  return targets.some(e=>(e.events&mask)!==0)
}

function applyVisualProps(g,node,view,layer,effectiveOpacity,hasExplicitOpacity) {
  const radius=layer?.cornerRadius??layer?.radius
  if(radius!==undefined) {
    node.radius=radius
    node.cornerRadius=radius
  }
  if(layer?.borderWidth!==undefined&&layer.borderWidth>0)node.borderWidth=layer.borderWidth
  const borderColor=resolveColor(g,layer?.borderColor)
  if(borderColor)node.borderColor=borderColor
  if(!node.background) {
    const layerBg=resolveColor(g,layer?.backgroundColor)
    if(layerBg)node.background=layerBg
  }
  if(hasExplicitOpacity||effectiveOpacity<1)node.opacity=effectiveOpacity
  const clips=view.clipsToBounds??layer?.masksToBounds
  if(clips!==undefined)node.clipsToBounds=Boolean(clips)
  const shadowColor=resolveColor(g,layer?.shadowColor)
  if(layer?.shadowRadius!==undefined&&(layer.shadowRadius>0||shadowColor||layer.shadowOpacity>0)) {
    node.shadowRadius=layer.shadowRadius
  } else if(layer?.shadowOpacity>0) {
    node.shadowRadius=3
  }
  if(shadowColor)node.shadowColor=shadowColor
  else if(layer?.shadowOpacity>0)node.shadowColor=`rgba(0,0,0,${layer.shadowOpacity})`
}

function emitStandaloneSublayers(g,elements,layerPtr,parentBounds,parentOpacity) {
  const layer=g.objects.get(layerPtr)
  if(!layer?.sublayers?.length)return
  for(const subPtr of layer.sublayers) {
    const sub=g.objects.get(subPtr)
    if(!sub||sub.hidden||sub.ownerView)continue
    const bg=resolveColor(g,sub.backgroundColor)
    const borderColor=resolveColor(g,sub.borderColor)
    const shadowColor=resolveColor(g,sub.shadowColor)
    const radius=sub.cornerRadius??sub.radius
    const styled=Boolean(bg||(sub.borderWidth>0)||borderColor||(radius>0)||(sub.shadowRadius>0)||shadowColor||(sub.shadowOpacity>0))
    const sf=sub.frame||{x:0,y:0,width:0,height:0}
    const subBounds={
      x:(parentBounds?.x||0)+(sf.x||0),
      y:(parentBounds?.y||0)+(sf.y||0),
      width:sf.width||0,
      height:sf.height||0,
    }
    const subOpacity=parentOpacity*(sub.opacity??1)
    if(styled) {
      const node={kind:'view',bounds:subBounds}
      if(bg)node.background=bg
      applyVisualProps(g,node,{},sub,subOpacity,sub.opacity!==undefined)
      elements.push(node)
      g.options.element?.(node,g)
    }
    emitStandaloneSublayers(g,elements,subPtr,subBounds,subOpacity)
  }
}

function emitViewNode(g,elements,p,bounds,active,isRoot,parentOpacity) {
  const view=g.objects.get(p)
  if(!view)return parentOpacity??1
  const layer=view.layer?g.objects.get(view.layer):null
  const baseOpacity=parentOpacity??1
  const ownOpacity=(view.alpha??1)*(layer?.opacity??1)
  const effectiveOpacity=baseOpacity*ownOpacity
  const hasExplicitOpacity=view.alpha!==undefined||layer?.opacity!==undefined||baseOpacity<1
  const kind=view.base||view.name||g.objName(p)
  const bg=resolveColor(g,view.background)
  const emit=node=>{
    if(view.identifier!==undefined)node.identifier=view.identifier
    if(view.accessibility!==undefined)node.accessibility=view.accessibility
    applyVisualProps(g,node,view,layer,effectiveOpacity,hasExplicitOpacity)
    elements.push(node)
    g.options.element?.(node,g)
  }

  if(kind==='UIButton'||kind==='UILabel') {
    const button=kind==='UIButton'
    const titleRec=button&&view.titleLabel?g.objects.get(view.titleLabel):null
    const font=titleRec?.font||view.font
    const color=resolveColor(g,view.color)
    const align=button?'center':(view.align||'left')
    const node={
      kind:button?'button':'text',
      bounds,
      align,
      color,
      background:bg,
      radius:layer?.cornerRadius??layer?.radius,
      font,
    }
    if(button) {
      node.disabled=Boolean(view.disabled)
      node.children=[{kind:'text',text:view.title||'',font,color}]
      if(view.background)node.style='Prominent'
      if(active&&hasTargetMask(view,UIControlEventTouchUpInside|UIControlEventPrimaryActionTriggered)) {
        node.action=allocActionId(g,p,view)
      }
    } else {
      node.text=view.text||''
    }
    emit(node)
  } else if(kind==='UISwitch') {
    const node={
      kind:'control',
      controlKind:'switch',
      bounds,
      selected:Boolean(view.isOn),
      disabled:Boolean(view.disabled),
    }
    const tint=resolveColor(g,view.onTintColor)||resolveColor(g,view.tintColor)
    if(tint)node.color=tint
    if(bg)node.background=bg
    if(active)node.action=allocActionId(g,p,view)
    emit(node)
  } else if(kind==='UISlider') {
    const min=view.minimumValue??0
    const max=view.maximumValue??1
    const val=view.sliderValue??clamp(0,min,max)
    const node={
      kind:'control',
      controlKind:'slider',
      bounds,
      value:val,
      min,
      max,
      disabled:Boolean(view.disabled),
    }
    const tint=resolveColor(g,view.minimumTrackTintColor)||resolveColor(g,view.tintColor)
    if(tint)node.color=tint
    if(bg)node.background=bg
    if(active&&hasTargetMask(view,UIControlEventValueChanged|UIControlEventPrimaryActionTriggered|UIControlEventTouchUpInside)) {
      node.action=allocActionId(g,p,view)
    }
    emit(node)
  } else if(kind==='UISegmentedControl') {
    const segments=view.segments?[...view.segments]:[]
    const selectedSegment=view.selectedSegmentIndex??-1
    const node={
      kind:'control',
      controlKind:'segmented',
      bounds,
      segments,
      selectedSegment,
      disabled:Boolean(view.disabled),
    }
    const tint=resolveColor(g,view.selectedSegmentTintColor)||resolveColor(g,view.tintColor)
    if(tint)node.color=tint
    if(bg)node.background=bg
    if(active&&segments.length>0)node.action=allocActionId(g,p,view)
    emit(node)
  } else if(kind==='UIActivityIndicatorView') {
    const animating=Boolean(view.animating)
    const hidesWhenStopped=view.hidesWhenStopped??true
    if(animating||!hidesWhenStopped) {
      const node={
        kind:'control',
        controlKind:'spinner',
        bounds,
        animating,
      }
      const color=resolveColor(g,view.indicatorColor)||resolveColor(g,view.tintColor)
      if(color)node.color=color
      if(bg)node.background=bg
      emit(node)
    }
  } else if(kind==='UIProgressView') {
    const node={
      kind:'control',
      controlKind:'progress',
      bounds,
      progress:view.progress??0,
    }
    const tint=resolveColor(g,view.progressTintColor)||resolveColor(g,view.tintColor)
    const track=resolveColor(g,view.trackTintColor)
    if(tint)node.color=tint
    if(bg||track)node.background=bg||track
    emit(node)
  } else if(kind==='UIImageView') {
    const node={
      kind:'image',
      controlKind:'image',
      bounds,
    }
    if(view.contentMode!==undefined)node.contentMode=view.contentMode
    const tint=resolveColor(g,view.tintColor)
    if(tint)node.color=tint
    if(bg)node.background=bg
    if(view.imageRef) {
      const img=g.objects.get(view.imageRef)?.value
      if(img&&typeof img==='object') {
        if(img.width)node.imageWidth=img.width
        if(img.height)node.imageHeight=img.height
      }
    }
    emit(node)
  } else if(!isRoot) {
    const layerBg=resolveColor(g,layer?.backgroundColor)
    const borderColor=resolveColor(g,layer?.borderColor)
    const shadowColor=resolveColor(g,layer?.shadowColor)
    const radius=layer?.cornerRadius??layer?.radius
    const styled=Boolean(bg||layerBg||(layer?.borderWidth>0)||borderColor||(radius>0)||(layer?.shadowRadius>0)||shadowColor||(layer?.shadowOpacity>0))
    const cellSelectable=kind==='UITableViewCell'&&active&&view.tableView&&g.objects.get(view.tableView)?.delegate&&
      lookupGuestMethod(g,g.objects.get(view.tableView).delegate,'tableView:didSelectRowAtIndexPath:')
    if(styled||cellSelectable) {
      const node={kind:'view',bounds}
      if(bg)node.background=bg
      if(cellSelectable)node.action=allocActionId(g,p,view)
      emit(node)
    }
  }

  if(view.layer)emitStandaloneSublayers(g,elements,view.layer,bounds,effectiveOpacity)
  return effectiveOpacity
}

function fireControlTargets(g,controlPtr,mask,id) {
  const view=g.objects.get(controlPtr)
  const targets=view?.targets
  if(!targets?.length)return
  for(const entry of targets) {
    if((entry.events&mask)!==0) {
      const receiver=entry.target||g.uiKit?.controller||0
      const method=lookupGuestMethod(g,receiver,entry.selector)
      if(!method)throw new Error('Missing control action '+entry.selector)
      g.info('action',{id,callback:hex(method.imp)})
      g.call(method.imp,{0:receiver,1:method.sel,2:controlPtr,3:0})
    }
  }
}

function activateControl(g,id) {
  const control=g.actions?.get(id)||0
  if(!control)throw new Error('The selected control is no longer visible')
  const view=g.objects.get(control)
  const kind=typeName(g,control)
  if(kind==='UISwitch') {
    view.isOn=!view.isOn
    fireControlTargets(g,control,UIControlEventValueChanged|UIControlEventPrimaryActionTriggered|UIControlEventTouchUpInside,id)
    return
  }
  if(kind==='UISegmentedControl') {
    if(view.segments?.length) {
      const cur=view.selectedSegmentIndex??-1
      view.selectedSegmentIndex=cur<0?0:(cur+1)%view.segments.length
    }
    fireControlTargets(g,control,UIControlEventValueChanged|UIControlEventPrimaryActionTriggered|UIControlEventTouchUpInside,id)
    return
  }
  if(kind==='UISlider') {
    fireControlTargets(g,control,UIControlEventValueChanged|UIControlEventPrimaryActionTriggered|UIControlEventTouchUpInside,id)
    return
  }
  if(kind==='UITableViewCell'&&view.tableView) {
    const table=g.objects.get(view.tableView)
    if(table?.delegate&&view.indexPath) {
      invokeGuestMethod(g,table.delegate,'tableView:didSelectRowAtIndexPath:',view.tableView,view.indexPath)
    }
    return
  }
  fireControlTargets(g,control,UIControlEventTouchUpInside|UIControlEventPrimaryActionTriggered,id)
}

function findViewWithTag(g,rootPtr,tag) {
  const stack=[rootPtr]
  const seen=new Set()
  while(stack.length) {
    const cur=stack.pop()
    if(!cur||seen.has(cur))continue
    seen.add(cur)
    const rec=g.objects.get(cur)
    if(!rec)continue
    if((rec.tag??0)===tag)return cur
    if(rec.children?.length) {
      for(let i=rec.children.length-1;i>=0;i--)stack.push(rec.children[i])
    }
  }
  return 0
}

function handleLayerMessage(g,obj,rec,s) {
  switch(s) {
    case 'layer': {
      g.ret(g.object(g.objName(obj)||'CALayer'))
      return true
    }
    case 'cornerRadius':
      g.double(0,rec?.cornerRadius??rec?.radius??0)
      return true
    case 'setCornerRadius:': {
      const v=g.double(0)
      rec.cornerRadius=v
      rec.radius=v
      g.dirty=true
      return true
    }
    case 'masksToBounds':
      g.ret((rec?.masksToBounds??g.objects.get(rec?.ownerView)?.clipsToBounds??false)?1:0)
      return true
    case 'setMasksToBounds:': {
      const v=g.x(2)!==0
      rec.masksToBounds=v
      if(rec.ownerView) {
        const owner=g.objects.get(rec.ownerView)
        if(owner)owner.clipsToBounds=v
      }
      g.dirty=true
      return true
    }
    case 'borderWidth':
      g.double(0,rec?.borderWidth??0)
      return true
    case 'setBorderWidth:':
      rec.borderWidth=g.double(0)
      g.dirty=true
      return true
    case 'borderColor':
      g.ret(rec?.borderColor??0)
      return true
    case 'setBorderColor:':
      rec.borderColor=g.x(2)
      g.dirty=true
      return true
    case 'backgroundColor':
      g.ret(rec?.backgroundColor??0)
      return true
    case 'setBackgroundColor:':
      rec.backgroundColor=g.x(2)
      g.dirty=true
      return true
    case 'opacity':
      writeFloat(g,0,rec?.opacity??1.0)
      return true
    case 'setOpacity:':
      rec.opacity=clamp(readFloat(g,0),0,1)
      g.dirty=true
      return true
    case 'hidden':
    case 'isHidden':
      g.ret(rec?.hidden?1:0)
      return true
    case 'setHidden:':
      rec.hidden=g.x(2)!==0
      g.dirty=true
      return true
    case 'shadowColor':
      g.ret(rec?.shadowColor??0)
      return true
    case 'setShadowColor:':
      rec.shadowColor=g.x(2)
      g.dirty=true
      return true
    case 'shadowOpacity':
      writeFloat(g,0,rec?.shadowOpacity??0.0)
      return true
    case 'setShadowOpacity:':
      rec.shadowOpacity=clamp(readFloat(g,0),0,1)
      g.dirty=true
      return true
    case 'shadowOffset': {
      const off=rec?.shadowOffset||{width:0,height:-3}
      g.double(0,off.width??0)
      g.double(1,off.height??-3)
      return true
    }
    case 'setShadowOffset:':
      rec.shadowOffset={width:g.double(0),height:g.double(1)}
      g.dirty=true
      return true
    case 'shadowRadius':
      g.double(0,rec?.shadowRadius??3.0)
      return true
    case 'setShadowRadius:':
      rec.shadowRadius=g.double(0)
      g.dirty=true
      return true
    case 'zPosition':
      g.double(0,rec?.zPosition??0)
      return true
    case 'setZPosition:':
      rec.zPosition=g.double(0)
      g.dirty=true
      return true
    case 'frame': {
      const owner=rec?.ownerView?g.objects.get(rec.ownerView):null
      const f=rec?.frame||owner?.frame||{x:0,y:0,width:0,height:0}
      g.double(0,f.x||0);g.double(1,f.y||0);g.double(2,f.width||0);g.double(3,f.height||0)
      return true
    }
    case 'setFrame:': {
      const x=g.double(0),y=g.double(1),width=g.double(2),height=g.double(3)
      rec.frame={x,y,width,height}
      rec.bounds={x:rec.bounds?.x??0,y:rec.bounds?.y??0,width,height}
      if(rec.ownerView) {
        const owner=g.objects.get(rec.ownerView)
        if(owner)owner.frame={x,y,width,height}
      }
      g.dirty=true
      return true
    }
    case 'bounds': {
      const owner=rec?.ownerView?g.objects.get(rec.ownerView):null
      const f=rec?.frame||owner?.frame||{x:0,y:0,width:0,height:0}
      const b=rec?.bounds||{x:0,y:0,width:f.width||0,height:f.height||0}
      g.double(0,b.x||0);g.double(1,b.y||0);g.double(2,b.width||0);g.double(3,b.height||0)
      return true
    }
    case 'setBounds:': {
      const x=g.double(0),y=g.double(1),width=g.double(2),height=g.double(3)
      rec.bounds={x,y,width,height}
      if(rec.frame)rec.frame={...rec.frame,width,height}
      else rec.frame={x:0,y:0,width,height}
      g.dirty=true
      return true
    }
    case 'sublayers':
      g.ret(g.object('NSArray',[...(rec?.sublayers||[])]))
      return true
    case 'superlayer':
      g.ret(rec?.superlayer??0)
      return true
    case 'addSublayer:':
      addSublayer(g,obj,g.x(2))
      return true
    case 'removeFromSuperlayer':
      removeFromSuperlayer(g,obj)
      g.dirty=true
      return true
    case 'setNeedsDisplay':
    case 'setNeedsDisplayInRect:':
      rec.needsDisplay=true
      g.dirty=true
      return true
    case 'setNeedsLayout':
      rec.needsLayout=true
      g.dirty=true
      return true
    case 'layoutIfNeeded':
      rec.needsLayout=false
      return true
    case 'removeAllAnimations':
      rec.animations?.clear?.()
      return true
    default:
      return false
  }
}

function uikitMessage(g,obj,s) {
  const rec=g.objects.get(obj)
  const kind=typeName(g,obj)

  // UIView animation class methods
  switch(s) {
    case 'animateWithDuration:animations:': {
      const animations=g.x(2)
      invokeBlock(g,animations)
      g.dirty=true
      return true
    }
    case 'animateWithDuration:animations:completion:': {
      const animations=g.x(2),completion=g.x(3)
      invokeBlock(g,animations)
      invokeBlock(g,completion,1)
      g.dirty=true
      return true
    }
    case 'animateWithDuration:delay:options:animations:completion:':
    case 'animateWithDuration:delay:usingSpringWithDamping:initialSpringVelocity:options:animations:completion:': {
      const animations=g.x(3),completion=g.x(4)
      invokeBlock(g,animations)
      invokeBlock(g,completion,1)
      g.dirty=true
      return true
    }
    case 'transitionWithView:duration:options:animations:completion:': {
      const animations=g.x(4),completion=g.x(5)
      invokeBlock(g,animations)
      invokeBlock(g,completion,1)
      g.dirty=true
      return true
    }
    case 'performWithoutAnimation:': {
      const animations=g.x(2)
      invokeBlock(g,animations)
      g.dirty=true
      return true
    }
  }

  // NSIndexPath
  if(kind==='NSIndexPath') {
    switch(s) {
      case 'indexPathForRow:inSection:':
      case 'indexPathForItem:inSection:':
        g.ret(makeIndexPath(g,signedInt(g.reg(2)),signedInt(g.reg(3))))
        return true
      case 'section':
        g.ret(rec?.section??0)
        return true
      case 'row':
        g.ret(rec?.row??0)
        return true
      case 'item':
        g.ret(rec?.item??rec?.row??0)
        return true
      case 'isEqual:': {
        const other=g.objects.get(g.x(2))
        g.ret(other&&other.name==='NSIndexPath'&&other.section===rec.section&&other.row===rec.row?1:0)
        return true
      }
    }
  }

  // NSArray / NSMutableArray
  if(kind==='NSArray'||kind==='NSMutableArray') {
    switch(s) {
      case 'arrayWithObjects:count:': {
        const ptr=g.x(2),count=clamp(g.x(3),0,65536)
        const items=[]
        for(let i=0;i<count;i++) {
          const elem=Number(g.word(ptr+i*8))
          ensureLiteral(g,elem)
          items.push(elem)
        }
        g.ret(g.object('NSArray',items))
        return true
      }
      case 'arrayWithObject:': {
        const elem=g.x(2)
        ensureLiteral(g,elem)
        g.ret(g.object('NSArray',[elem]))
        return true
      }
      case 'array':
        g.ret(g.object(kind,[]))
        return true
      case 'count':
        g.ret(Array.isArray(rec?.value)?rec.value.length:0)
        return true
      case 'objectAtIndex:':
      case 'objectAtIndexedSubscript:': {
        const arr=Array.isArray(rec?.value)?rec.value:[]
        const idx=g.x(2)
        const val=arr[idx]
        g.ret(typeof val==='string'?g.object('NSString',val):(val??0))
        return true
      }
      case 'firstObject': {
        const arr=Array.isArray(rec?.value)?rec.value:[]
        const val=arr[0]
        g.ret(typeof val==='string'?g.object('NSString',val):(val??0))
        return true
      }
      case 'lastObject': {
        const arr=Array.isArray(rec?.value)?rec.value:[]
        const val=arr[arr.length-1]
        g.ret(typeof val==='string'?g.object('NSString',val):(val??0))
        return true
      }
      case 'addObject:': {
        if(!Array.isArray(rec.value))rec.value=[]
        const elem=g.x(2)
        ensureLiteral(g,elem)
        rec.value.push(elem)
        return true
      }
      case 'removeAllObjects':
        rec.value=[]
        return true
    }
  }

  // Haptic Feedback Generators
  if(FEEDBACK_TYPES.has(kind)) {
    switch(s) {
      case 'initWithStyle:':
        rec.style=g.x(2)
        g.ret(obj)
        return true
      case 'prepare':
        if(rec)rec.prepared=true
        return true
      case 'impactOccurred': {
        const code=rec?.style??1
        g.info('haptic',{generator:'impact',style:IMPACT_STYLES[code]||'medium',styleCode:code,intensity:1})
        return true
      }
      case 'impactOccurredWithIntensity:': {
        const code=rec?.style??1
        const intensity=clamp(g.double(0),0,1)
        g.info('haptic',{generator:'impact',style:IMPACT_STYLES[code]||'medium',styleCode:code,intensity})
        return true
      }
      case 'notificationOccurred:': {
        const code=g.x(2)
        g.info('haptic',{generator:'notification',type:NOTIFICATION_TYPES[code]||'success',typeCode:code})
        return true
      }
      case 'selectionChanged':
        g.info('haptic',{generator:'selection'})
        return true
    }
  }

  // CALayer
  if(LAYER_TYPES.has(kind)) {
    return handleLayerMessage(g,obj,rec,s)
  }

  if(!rec)return false

  // UISwitch
  if(kind==='UISwitch') {
    switch(s) {
      case 'isOn':
      case 'on':
        g.ret(rec.isOn?1:0)
        return true
      case 'setOn:':
      case 'setOn:animated:':
        rec.isOn=g.x(2)!==0
        g.dirty=true
        return true
      case 'onTintColor':
        g.ret(rec.onTintColorRef??0)
        return true
      case 'setOnTintColor:':
        rec.onTintColorRef=g.x(2)
        rec.onTintColor=g.objects.get(g.x(2))
        g.dirty=true
        return true
      case 'thumbTintColor':
        g.ret(rec.thumbTintColorRef??0)
        return true
      case 'setThumbTintColor:':
        rec.thumbTintColorRef=g.x(2)
        rec.thumbTintColor=g.objects.get(g.x(2))
        g.dirty=true
        return true
    }
  }

  // UISlider
  if(kind==='UISlider') {
    switch(s) {
      case 'value': {
        const min=rec.minimumValue??0,max=rec.maximumValue??1
        writeFloat(g,0,rec.sliderValue??clamp(0,min,max))
        return true
      }
      case 'setValue:':
      case 'setValue:animated:': {
        const min=rec.minimumValue??0,max=rec.maximumValue??1
        rec.sliderValue=clamp(readFloat(g,0),min,max)
        g.dirty=true
        return true
      }
      case 'minimumValue':
        writeFloat(g,0,rec.minimumValue??0)
        return true
      case 'setMinimumValue:': {
        const min=readFloat(g,0)
        rec.minimumValue=min
        const max=rec.maximumValue??1
        if(rec.sliderValue!==undefined)rec.sliderValue=clamp(rec.sliderValue,min,max)
        g.dirty=true
        return true
      }
      case 'maximumValue':
        writeFloat(g,0,rec.maximumValue??1)
        return true
      case 'setMaximumValue:': {
        const max=readFloat(g,0)
        rec.maximumValue=max
        const min=rec.minimumValue??0
        if(rec.sliderValue!==undefined)rec.sliderValue=clamp(rec.sliderValue,min,max)
        g.dirty=true
        return true
      }
      case 'minimumTrackTintColor':
        g.ret(rec.minimumTrackTintColorRef??0)
        return true
      case 'setMinimumTrackTintColor:':
        rec.minimumTrackTintColorRef=g.x(2)
        rec.minimumTrackTintColor=g.objects.get(g.x(2))
        g.dirty=true
        return true
      case 'maximumTrackTintColor':
        g.ret(rec.maximumTrackTintColorRef??0)
        return true
      case 'setMaximumTrackTintColor:':
        rec.maximumTrackTintColorRef=g.x(2)
        rec.maximumTrackTintColor=g.objects.get(g.x(2))
        g.dirty=true
        return true
      case 'thumbTintColor':
        g.ret(rec.thumbTintColorRef??0)
        return true
      case 'setThumbTintColor:':
        rec.thumbTintColorRef=g.x(2)
        rec.thumbTintColor=g.objects.get(g.x(2))
        g.dirty=true
        return true
      case 'isContinuous':
      case 'continuous':
        g.ret((rec.continuous??true)?1:0)
        return true
      case 'setContinuous:':
        rec.continuous=g.x(2)!==0
        return true
    }
  }

  // UISegmentedControl
  if(kind==='UISegmentedControl') {
    switch(s) {
      case 'initWithItems:': {
        const raw=readArray(g,g.x(2))
        rec.segments=raw.map(item=>typeof item==='string'?item:readString(g,item))
        rec.selectedSegmentIndex=-1
        g.ret(obj)
        return true
      }
      case 'numberOfSegments':
        g.ret(rec.segments?.length??0)
        return true
      case 'selectedSegmentIndex':
        g.ret(BigInt.asUintN(64,BigInt(rec.selectedSegmentIndex??-1)))
        return true
      case 'setSelectedSegmentIndex:': {
        const idx=signedInt(g.reg(2))
        rec.selectedSegmentIndex=idx<0?-1:idx
        g.dirty=true
        return true
      }
      case 'titleForSegmentAtIndex:': {
        const idx=g.x(2)
        const title=rec.segments?.[idx]
        g.ret(title!==undefined?g.object('NSString',title):0)
        return true
      }
      case 'setTitle:forSegmentAtIndex:': {
        const title=readString(g,g.x(2)),idx=g.x(3)
        if(rec.segments&&idx>=0&&idx<rec.segments.length)rec.segments[idx]=title
        g.dirty=true
        return true
      }
      case 'insertSegmentWithTitle:atIndex:animated:': {
        const title=readString(g,g.x(2))
        rec.segments??=[]
        const idx=clamp(g.x(3),0,rec.segments.length)
        rec.segments.splice(idx,0,title)
        if((rec.selectedSegmentIndex??-1)>=idx)rec.selectedSegmentIndex++
        g.dirty=true
        return true
      }
      case 'removeSegmentAtIndex:animated:': {
        const idx=g.x(2)
        if(rec.segments&&idx>=0&&idx<rec.segments.length) {
          rec.segments.splice(idx,1)
          const sel=rec.selectedSegmentIndex??-1
          if(sel===idx)rec.selectedSegmentIndex=-1
          else if(sel>idx)rec.selectedSegmentIndex=sel-1
        }
        g.dirty=true
        return true
      }
      case 'removeAllSegments':
        rec.segments=[]
        rec.selectedSegmentIndex=-1
        g.dirty=true
        return true
      case 'selectedSegmentTintColor':
        g.ret(rec.selectedSegmentTintColorRef??0)
        return true
      case 'setSelectedSegmentTintColor:':
        rec.selectedSegmentTintColorRef=g.x(2)
        rec.selectedSegmentTintColor=g.objects.get(g.x(2))
        g.dirty=true
        return true
    }
  }

  // UIActivityIndicatorView
  if(kind==='UIActivityIndicatorView') {
    switch(s) {
      case 'initWithActivityIndicatorStyle:':
        rec.indicatorStyle=g.x(2)
        rec.hidesWhenStopped=true
        rec.animating=false
        g.ret(obj)
        return true
      case 'activityIndicatorViewStyle':
        g.ret(rec.indicatorStyle??0)
        return true
      case 'setActivityIndicatorViewStyle:':
        rec.indicatorStyle=g.x(2)
        g.dirty=true
        return true
      case 'startAnimating':
        rec.animating=true
        g.dirty=true
        return true
      case 'stopAnimating':
        rec.animating=false
        g.dirty=true
        return true
      case 'isAnimating':
        g.ret(rec.animating?1:0)
        return true
      case 'hidesWhenStopped':
        g.ret((rec.hidesWhenStopped??true)?1:0)
        return true
      case 'setHidesWhenStopped:':
        rec.hidesWhenStopped=g.x(2)!==0
        g.dirty=true
        return true
      case 'color':
        g.ret(rec.indicatorColorRef??0)
        return true
      case 'setColor:':
        rec.indicatorColorRef=g.x(2)
        rec.indicatorColor=g.objects.get(g.x(2))
        g.dirty=true
        return true
    }
  }

  // UIProgressView
  if(kind==='UIProgressView') {
    switch(s) {
      case 'initWithProgressViewStyle:':
        rec.progressStyle=g.x(2)
        rec.progress=0
        g.ret(obj)
        return true
      case 'progress':
        writeFloat(g,0,rec.progress??0)
        return true
      case 'setProgress:':
      case 'setProgress:animated:':
        rec.progress=clamp(readFloat(g,0),0,1)
        g.dirty=true
        return true
      case 'progressTintColor':
        g.ret(rec.progressTintColorRef??0)
        return true
      case 'setProgressTintColor:':
        rec.progressTintColorRef=g.x(2)
        rec.progressTintColor=g.objects.get(g.x(2))
        g.dirty=true
        return true
      case 'trackTintColor':
        g.ret(rec.trackTintColorRef??0)
        return true
      case 'setTrackTintColor:':
        rec.trackTintColorRef=g.x(2)
        rec.trackTintColor=g.objects.get(g.x(2))
        g.dirty=true
        return true
    }
  }

  // UIImageView
  if(kind==='UIImageView') {
    switch(s) {
      case 'initWithImage:': {
        const imgPtr=g.x(2)
        rec.imageRef=imgPtr
        const img=g.objects.get(imgPtr)?.value
        if(!rec.frame&&img?.width&&img?.height)rec.frame={x:0,y:0,width:img.width,height:img.height}
        g.ret(obj)
        return true
      }
      case 'image':
        g.ret(rec.imageRef??0)
        return true
      case 'setImage:':
        rec.imageRef=g.x(2)
        g.dirty=true
        return true
      case 'highlightedImage':
        g.ret(rec.highlightedImageRef??0)
        return true
      case 'setHighlightedImage:':
        rec.highlightedImageRef=g.x(2)
        return true
      case 'isHighlighted':
      case 'highlighted':
        g.ret(rec.highlighted?1:0)
        return true
      case 'setHighlighted:':
        rec.highlighted=g.x(2)!==0
        g.dirty=true
        return true
    }
  }

  // UIStackView
  if(kind==='UIStackView') {
    switch(s) {
      case 'initWithArrangedSubviews:': {
        const items=readArray(g,g.x(2))
        rec.arrangedSubviews=[]
        for(const viewPtr of items) {
          if(typeof viewPtr==='number'&&g.objects.has(viewPtr)) {
            rec.arrangedSubviews.push(viewPtr)
            addChildView(g,obj,viewPtr)
          }
        }
        g.ret(obj)
        return true
      }
      case 'arrangedSubviews':
        g.ret(g.object('NSArray',[...(rec.arrangedSubviews||[])]))
        return true
      case 'addArrangedSubview:': {
        const child=g.x(2)
        rec.arrangedSubviews??=[]
        if(!rec.arrangedSubviews.includes(child))rec.arrangedSubviews.push(child)
        if(g.objects.get(child)?.parent!==obj)addChildView(g,obj,child)
        g.dirty=true
        return true
      }
      case 'removeArrangedSubview:': {
        const child=g.x(2)
        if(rec.arrangedSubviews) {
          const idx=rec.arrangedSubviews.indexOf(child)
          if(idx>=0)rec.arrangedSubviews.splice(idx,1)
        }
        g.dirty=true
        return true
      }
      case 'insertArrangedSubview:atIndex:': {
        const child=g.x(2),idx=g.x(3)
        rec.arrangedSubviews??=[]
        const old=rec.arrangedSubviews.indexOf(child)
        if(old>=0)rec.arrangedSubviews.splice(old,1)
        rec.arrangedSubviews.splice(clamp(idx,0,rec.arrangedSubviews.length),0,child)
        if(g.objects.get(child)?.parent!==obj)addChildView(g,obj,child)
        g.dirty=true
        return true
      }
      case 'axis':
        g.ret(rec.axis??0)
        return true
      case 'setAxis:':
        rec.axis=g.x(2)
        g.dirty=true
        return true
      case 'spacing':
        g.double(0,rec.spacing??0)
        return true
      case 'setSpacing:':
        rec.spacing=g.double(0)
        g.dirty=true
        return true
      case 'alignment':
        g.ret(rec.alignment??0)
        return true
      case 'setAlignment:':
        rec.alignment=g.x(2)
        g.dirty=true
        return true
      case 'distribution':
        g.ret(rec.distribution??0)
        return true
      case 'setDistribution:':
        rec.distribution=g.x(2)
        g.dirty=true
        return true
      case 'isLayoutMarginsRelativeArrangement':
        g.ret(rec.layoutMarginsRelativeArrangement?1:0)
        return true
      case 'setLayoutMarginsRelativeArrangement:':
        rec.layoutMarginsRelativeArrangement=g.x(2)!==0
        return true
    }
  }

  // UITableView
  if(kind==='UITableView') {
    switch(s) {
      case 'initWithFrame:style:': {
        const x=g.double(0),y=g.double(1),width=g.double(2),height=g.double(3)
        if(Number.isFinite(x)&&Number.isFinite(y)&&Number.isFinite(width)&&Number.isFinite(height)) {
          rec.frame={x,y,width,height}
        }
        rec.tableStyle=g.x(2)
        g.ret(obj)
        return true
      }
      case 'dataSource':
        g.ret(rec.dataSource??0)
        return true
      case 'setDataSource:':
        rec.dataSource=g.x(2)
        rec.dataLoaded=false
        g.dirty=true
        return true
      case 'rowHeight':
        g.double(0,rec.rowHeight??44)
        return true
      case 'setRowHeight:':
        rec.rowHeight=g.double(0)
        g.dirty=true
        return true
      case 'estimatedRowHeight':
        g.double(0,rec.estimatedRowHeight??0)
        return true
      case 'setEstimatedRowHeight:':
        rec.estimatedRowHeight=g.double(0)
        return true
      case 'separatorStyle':
        g.ret(rec.separatorStyle??1)
        return true
      case 'setSeparatorStyle:':
        rec.separatorStyle=g.x(2)
        return true
      case 'separatorColor':
        g.ret(rec.separatorColorRef??0)
        return true
      case 'setSeparatorColor:':
        rec.separatorColorRef=g.x(2)
        return true
      case 'tableHeaderView':
        g.ret(rec.tableHeaderView??0)
        return true
      case 'setTableHeaderView:':
        rec.tableHeaderView=g.x(2)
        g.dirty=true
        return true
      case 'tableFooterView':
        g.ret(rec.tableFooterView??0)
        return true
      case 'setTableFooterView:':
        rec.tableFooterView=g.x(2)
        g.dirty=true
        return true
      case 'registerClass:forCellReuseIdentifier:': {
        const cls=g.x(2),idStr=readString(g,g.x(3))
        rec.registeredClasses??=new Map()
        rec.registeredClasses.set(idStr,cls)
        return true
      }
      case 'dequeueReusableCellWithIdentifier:':
        g.ret(dequeueCell(g,obj,g.x(2),false))
        return true
      case 'dequeueReusableCellWithIdentifier:forIndexPath:':
        g.ret(dequeueCell(g,obj,g.x(2),true))
        return true
      case 'reloadData':
        reloadTableView(g,obj)
        return true
      case 'numberOfSections':
        g.ret(rec.sectionCounts?.length??(rec.dataSource?1:0))
        return true
      case 'numberOfRowsInSection:':
        g.ret(rec.sectionCounts?.[g.x(2)]??0)
        return true
      case 'cellForRowAtIndexPath:': {
        const ip=g.objects.get(g.x(2))
        g.ret(ip?rec.cellMap?.get(ip.section+':'+ip.row)??0:0)
        return true
      }
      case 'visibleCells':
        g.ret(g.object('NSArray',[...(rec.tableCells||[])]))
        return true
      case 'selectRowAtIndexPath:animated:scrollPosition:':
        rec.selectedIndexPath=g.x(2)
        return true
      case 'deselectRowAtIndexPath:animated:':
        rec.selectedIndexPath=0
        return true
    }
  }

  // UITableViewCell
  if(kind==='UITableViewCell') {
    switch(s) {
      case 'initWithStyle:reuseIdentifier:':
        rec.cellStyle=g.x(2)
        rec.reuseIdentifierRef=g.x(3)
        rec.reuseIdentifier=readString(g,g.x(3))
        ensureCellContentView(g,obj)
        g.ret(obj)
        return true
      case 'reuseIdentifier':
        g.ret(rec.reuseIdentifierRef||(rec.reuseIdentifier?g.object('NSString',rec.reuseIdentifier):0))
        return true
      case 'contentView':
        g.ret(ensureCellContentView(g,obj))
        return true
      case 'textLabel':
        g.ret(ensureCellLabel(g,obj,'textLabel'))
        return true
      case 'detailTextLabel':
        g.ret(ensureCellLabel(g,obj,'detailTextLabel'))
        return true
      case 'imageView':
        g.ret(ensureCellImageView(g,obj))
        return true
      case 'accessoryType':
        g.ret(rec.accessoryType??0)
        return true
      case 'setAccessoryType:':
        rec.accessoryType=g.x(2)
        g.dirty=true
        return true
      case 'selectionStyle':
        g.ret(rec.selectionStyle??3)
        return true
      case 'setSelectionStyle:':
        rec.selectionStyle=g.x(2)
        return true
      case 'prepareForReuse':
        return true
    }
  }

  // UIScrollView (including UITableView)
  if(SCROLL_TYPES.has(kind)) {
    switch(s) {
      case 'contentSize': {
        const sz=rec.contentSize||{width:0,height:0}
        g.double(0,sz.width??0);g.double(1,sz.height??0)
        return true
      }
      case 'setContentSize:':
        rec.contentSize={width:g.double(0),height:g.double(1)}
        g.dirty=true
        return true
      case 'contentOffset': {
        const off=rec.contentOffset||{x:0,y:0}
        g.double(0,off.x??0);g.double(1,off.y??0)
        return true
      }
      case 'setContentOffset:':
      case 'setContentOffset:animated:':
        rec.contentOffset={x:g.double(0),y:g.double(1)}
        g.dirty=true
        return true
      case 'contentInset': {
        const ins=rec.contentInset||{top:0,left:0,bottom:0,right:0}
        g.double(0,ins.top??0);g.double(1,ins.left??0);g.double(2,ins.bottom??0);g.double(3,ins.right??0)
        return true
      }
      case 'setContentInset:':
        rec.contentInset={top:g.double(0),left:g.double(1),bottom:g.double(2),right:g.double(3)}
        g.dirty=true
        return true
      case 'isScrollEnabled':
      case 'scrollEnabled':
        g.ret((rec.scrollEnabled??true)?1:0)
        return true
      case 'setScrollEnabled:':
        rec.scrollEnabled=g.x(2)!==0
        return true
      case 'isPagingEnabled':
      case 'pagingEnabled':
        g.ret(rec.pagingEnabled?1:0)
        return true
      case 'setPagingEnabled:':
        rec.pagingEnabled=g.x(2)!==0
        return true
      case 'bounces':
        g.ret((rec.bounces??true)?1:0)
        return true
      case 'setBounces:':
        rec.bounces=g.x(2)!==0
        return true
      case 'showsHorizontalScrollIndicator':
        g.ret((rec.horizontalIndicator??true)?1:0)
        return true
      case 'setShowsHorizontalScrollIndicator:':
        rec.horizontalIndicator=g.x(2)!==0
        return true
      case 'showsVerticalScrollIndicator':
        g.ret((rec.verticalIndicator??true)?1:0)
        return true
      case 'setShowsVerticalScrollIndicator:':
        rec.verticalIndicator=g.x(2)!==0
        return true
      case 'bounds': {
        const f=rec.frame||{x:0,y:0,width:0,height:0}
        const off=rec.contentOffset||{x:0,y:0}
        g.double(0,off.x||0);g.double(1,off.y||0);g.double(2,f.width||0);g.double(3,f.height||0)
        return true
      }
    }
  }

  // UINavigationController
  if(kind==='UINavigationController') {
    switch(s) {
      case 'initWithRootViewController:': {
        const rootVC=g.x(2)
        rec.viewControllers=rootVC?[rootVC]:[]
        if(rootVC&&g.objects.has(rootVC))g.objects.get(rootVC).navigationController=obj
        g.dirty=true
        g.ret(obj)
        return true
      }
      case 'pushViewController:animated:': {
        const vc=g.x(2)
        if(vc) {
          rec.viewControllers??=[]
          const prev=rec.viewControllers[rec.viewControllers.length-1]||0
          rec.viewControllers.push(vc)
          if(g.objects.has(vc))g.objects.get(vc).navigationController=obj
          if(prev)invokeGuestMethod(g,prev,'viewWillDisappear:',g.x(3))
          g.dirty=true
        }
        return true
      }
      case 'popViewControllerAnimated:': {
        const stack=rec.viewControllers||[]
        if(stack.length>1) {
          const popped=stack.pop()
          if(g.objects.has(popped))g.objects.get(popped).navigationController=0
          invokeGuestMethod(g,popped,'viewWillDisappear:',g.x(2))
          g.dirty=true
          g.ret(popped)
        } else {
          g.ret(0)
        }
        return true
      }
      case 'popToRootViewControllerAnimated:': {
        const stack=rec.viewControllers||[]
        if(stack.length>1) {
          const popped=stack.splice(1)
          for(const vc of popped)if(g.objects.has(vc))g.objects.get(vc).navigationController=0
          g.dirty=true
          g.ret(g.object('NSArray',popped))
        } else {
          g.ret(0)
        }
        return true
      }
      case 'popToViewController:animated:': {
        const target=g.x(2),stack=rec.viewControllers||[]
        const idx=stack.indexOf(target)
        if(idx>=0&&idx<stack.length-1) {
          const popped=stack.splice(idx+1)
          for(const vc of popped)if(g.objects.has(vc))g.objects.get(vc).navigationController=0
          g.dirty=true
          g.ret(g.object('NSArray',popped))
        } else {
          g.ret(0)
        }
        return true
      }
      case 'viewControllers':
        g.ret(g.object('NSArray',[...(rec.viewControllers||[])]))
        return true
      case 'setViewControllers:':
      case 'setViewControllers:animated:': {
        const next=readArray(g,g.x(2)).filter(v=>typeof v==='number'&&v!==0)
        for(const vc of (rec.viewControllers||[]))if(g.objects.has(vc))g.objects.get(vc).navigationController=0
        rec.viewControllers=next
        for(const vc of next)if(g.objects.has(vc))g.objects.get(vc).navigationController=obj
        g.dirty=true
        return true
      }
      case 'topViewController': {
        const stack=rec.viewControllers||[]
        g.ret(stack.length?stack[stack.length-1]:0)
        return true
      }
      case 'visibleViewController': {
        const stack=rec.viewControllers||[]
        g.ret(rec.presentedViewController||(stack.length?stack[stack.length-1]:0))
        return true
      }
      case 'navigationBar': {
        if(!rec.navigationBar)rec.navigationBar=g.object('UINavigationBar')
        g.ret(rec.navigationBar)
        return true
      }
    }
  }

  // UITabBarController
  if(kind==='UITabBarController') {
    switch(s) {
      case 'viewControllers':
        g.ret(g.object('NSArray',[...(rec.viewControllers||[])]))
        return true
      case 'setViewControllers:':
      case 'setViewControllers:animated:': {
        const next=readArray(g,g.x(2)).filter(v=>typeof v==='number'&&v!==0)
        for(const vc of (rec.viewControllers||[]))if(g.objects.has(vc))g.objects.get(vc).tabBarController=0
        rec.viewControllers=next
        for(const vc of next)if(g.objects.has(vc))g.objects.get(vc).tabBarController=obj
        rec.selectedIndex=next.length?clamp(rec.selectedIndex??0,0,next.length-1):0
        g.dirty=true
        return true
      }
      case 'selectedIndex':
        g.ret(rec.selectedIndex??0)
        return true
      case 'setSelectedIndex:': {
        const idx=g.x(2)
        const count=rec.viewControllers?.length||0
        if(count===0||idx<count)rec.selectedIndex=idx
        g.dirty=true
        return true
      }
      case 'selectedViewController': {
        const tabs=rec.viewControllers||[]
        const idx=rec.selectedIndex??0
        g.ret(tabs[idx]??0)
        return true
      }
      case 'setSelectedViewController:': {
        const vc=g.x(2),tabs=rec.viewControllers||[]
        const idx=tabs.indexOf(vc)
        if(idx>=0){rec.selectedIndex=idx;g.dirty=true}
        return true
      }
      case 'tabBar': {
        if(!rec.tabBar)rec.tabBar=g.object('UITabBar')
        g.ret(rec.tabBar)
        return true
      }
    }
  }

  // UINavigationItem / UITabBarItem / UINavigationBar / UITabBar
  if(kind==='UINavigationItem'||kind==='UITabBarItem'||kind==='UINavigationBar'||kind==='UITabBar') {
    switch(s) {
      case 'initWithTitle:image:tag:':
        rec.titleRef=g.x(2);rec.title=readString(g,g.x(2));rec.imageRef=g.x(3);rec.tag=signedInt(g.reg(4))
        g.ret(obj)
        return true
      case 'initWithTabBarSystemItem:tag:':
        rec.systemItem=g.x(2);rec.tag=signedInt(g.reg(3))
        g.ret(obj)
        return true
      case 'title':
        g.ret(rec.titleRef||(rec.title?g.object('NSString',rec.title):0))
        return true
      case 'setTitle:':
        rec.titleRef=g.x(2);rec.title=readString(g,g.x(2));g.dirty=true
        return true
      case 'prompt':
        g.ret(rec.promptRef??0)
        return true
      case 'setPrompt:':
        rec.promptRef=g.x(2);return true
      case 'leftBarButtonItem':
        g.ret(rec.leftBarButtonItem??0);return true
      case 'setLeftBarButtonItem:':
        rec.leftBarButtonItem=g.x(2);return true
      case 'rightBarButtonItem':
        g.ret(rec.rightBarButtonItem??0);return true
      case 'setRightBarButtonItem:':
        rec.rightBarButtonItem=g.x(2);return true
      case 'hidesBackButton':
        g.ret(rec.hidesBackButton?1:0);return true
      case 'setHidesBackButton:':
        rec.hidesBackButton=g.x(2)!==0;return true
      case 'largeTitleDisplayMode':
        g.ret(rec.largeTitleDisplayMode??0);return true
      case 'setLargeTitleDisplayMode:':
        rec.largeTitleDisplayMode=g.x(2);return true
      case 'prefersLargeTitles':
        g.ret(rec.prefersLargeTitles?1:0);return true
      case 'setPrefersLargeTitles:':
        rec.prefersLargeTitles=g.x(2)!==0;return true
      case 'barTintColor':
        g.ret(rec.barTintColorRef??0);return true
      case 'setBarTintColor:':
        rec.barTintColorRef=g.x(2);return true
      case 'isTranslucent':
      case 'translucent':
        g.ret((rec.translucent??true)?1:0);return true
      case 'setTranslucent:':
        rec.translucent=g.x(2)!==0;return true
      case 'badgeValue':
        g.ret(rec.badgeValueRef??0);return true
      case 'setBadgeValue:':
        rec.badgeValueRef=g.x(2);return true
    }
  }

  // Common UIView / UIControl / UILabel / UIButton / UIViewController selectors
  switch(s) {
    case 'layer':
      g.ret(ensureLayer(g,obj))
      return true
    case 'alpha':
      g.double(0,rec.alpha??1.0)
      return true
    case 'setAlpha:':
      rec.alpha=clamp(g.double(0),0,1)
      g.dirty=true
      return true
    case 'clipsToBounds':
      g.ret((rec.clipsToBounds??(rec.layer?g.objects.get(rec.layer)?.masksToBounds:false)??false)?1:0)
      return true
    case 'setClipsToBounds:': {
      const v=g.x(2)!==0
      rec.clipsToBounds=v
      if(rec.layer) {
        const layer=g.objects.get(rec.layer)
        if(layer)layer.masksToBounds=v
      }
      g.dirty=true
      return true
    }
    case 'hidden':
    case 'isHidden':
      g.ret(rec.hidden?1:0)
      return true
    case 'isEnabled':
    case 'enabled':
      g.ret(rec.disabled?0:1)
      return true
    case 'isUserInteractionEnabled':
    case 'userInteractionEnabled':
      g.ret(rec.ignoresTouches?0:1)
      return true
    case 'isSelected':
    case 'selected':
      g.ret(rec.selected?1:0)
      return true
    case 'setSelected:':
      rec.selected=g.x(2)!==0
      g.dirty=true
      return true
    case 'backgroundColor':
      g.ret(rec.backgroundRef??0)
      return true
    case 'setBackgroundColor:': {
      const arg=g.x(2)
      rec.backgroundRef=arg
      rec.background=g.objects.get(arg)
      g.dirty=true
      return true
    }
    case 'tintColor':
      g.ret(rec.tintColorRef??0)
      return true
    case 'setTintColor:':
      rec.tintColorRef=g.x(2)
      rec.tintColor=g.objects.get(g.x(2))
      g.dirty=true
      return true
    case 'contentMode':
      g.ret(rec.contentMode??0)
      return true
    case 'setContentMode:':
      rec.contentMode=g.x(2)
      g.dirty=true
      return true
    case 'tag':
      g.ret(BigInt.asUintN(64,BigInt(rec.tag??0)))
      return true
    case 'setTag:':
      rec.tag=signedInt(g.reg(2))
      return true
    case 'viewWithTag:':
      g.ret(findViewWithTag(g,obj,signedInt(g.reg(2))))
      return true
    case 'subviews':
      g.ret(g.object('NSArray',[...(rec.children||[])]))
      return true
    case 'insertSubview:atIndex:': {
      const child=g.x(2),idx=g.x(3)
      addChildView(g,obj,child)
      const list=rec.children
      const pos=list.indexOf(child)
      if(pos>=0)list.splice(pos,1)
      list.splice(clamp(idx,0,list.length),0,child)
      g.dirty=true
      return true
    }
    case 'bringSubviewToFront:': {
      const child=g.x(2),list=rec.children
      const idx=list?.indexOf(child)??-1
      if(idx>=0){list.splice(idx,1);list.push(child);g.dirty=true}
      return true
    }
    case 'sendSubviewToBack:': {
      const child=g.x(2),list=rec.children
      const idx=list?.indexOf(child)??-1
      if(idx>=0){list.splice(idx,1);list.unshift(child);g.dirty=true}
      return true
    }
    case 'center': {
      const f=rec.frame||{x:0,y:0,width:0,height:0}
      g.double(0,(f.x||0)+(f.width||0)/2)
      g.double(1,(f.y||0)+(f.height||0)/2)
      return true
    }
    case 'setCenter:': {
      const cx=g.double(0),cy=g.double(1)
      const f=rec.frame||{x:0,y:0,width:0,height:0}
      rec.frame={x:cx-(f.width||0)/2,y:cy-(f.height||0)/2,width:f.width||0,height:f.height||0}
      g.dirty=true
      return true
    }
    case 'setBounds:': {
      const w=g.double(2),h=g.double(3)
      const f=rec.frame||{x:0,y:0,width:0,height:0}
      rec.frame={...f,width:w,height:h}
      g.dirty=true
      return true
    }
    case 'setFrame:': {
      if(kind==='UILabel')rec.explicitFrame=true
      return false // let builtin_message validate finite & store frame
    }
    case 'setDelegate:':
      rec.delegate=g.x(2)
      return true
    case 'setNeedsDisplay':
    case 'setNeedsDisplayInRect:':
      rec.needsDisplay=true
      g.dirty=true
      return true
    case 'accessibilityLabel':
      g.ret(rec.accessibility?g.object('NSString',rec.accessibility):0)
      return true
    case 'accessibilityIdentifier':
      g.ret(rec.identifier?g.object('NSString',rec.identifier):0)
      return true
    case 'textColor':
      g.ret(rec.colorRef??0)
      return true
    case 'setTextColor:': {
      const arg=g.x(2)
      rec.colorRef=arg
      rec.color=g.objects.get(arg)
      g.dirty=true
      return true
    }
    case 'textAlignment':
      g.ret(rec.align==='center'?1:rec.align==='right'?2:0)
      return true
    case 'font':
      g.ret(rec.fontRef??0)
      return true
    case 'setFont:': {
      const arg=g.x(2)
      rec.fontRef=arg
      rec.font=g.objects.get(arg)?.value
      g.dirty=true
      return true
    }
    case 'numberOfLines':
      g.ret(rec.numberOfLines??1)
      return true
    case 'setNumberOfLines:':
      rec.numberOfLines=signedInt(g.reg(2))
      return true
    case 'lineBreakMode':
      g.ret(rec.lineBreakMode??4)
      return true
    case 'setLineBreakMode:':
      rec.lineBreakMode=g.x(2)
      return true
    case 'titleForState:':
    case 'currentTitle':
      g.ret(rec.title?g.object('NSString',rec.title):0)
      return true
    case 'removeTarget:action:forControlEvents:': {
      const target=g.x(2),selPtr=g.x(3),events=g.x(4)
      const selName=selPtr?g.string(selPtr):null
      if(rec.targets) {
        rec.targets=rec.targets.filter(e=>!(
          (!target||e.target===target)&&(!selName||e.selector===selName)&&((e.events&events)!==0)
        ))
      }
      return true
    }
    case 'sendActionsForControlEvents:':
      fireControlTargets(g,obj,g.x(2),rec.action||0)
      return true
    case 'navigationController':
      g.ret(rec.navigationController??0)
      return true
    case 'tabBarController':
      g.ret(rec.tabBarController??0)
      return true
    case 'navigationItem':
      if(!rec.navigationItem)rec.navigationItem=g.object('UINavigationItem')
      g.ret(rec.navigationItem)
      return true
    case 'tabBarItem':
      if(!rec.tabBarItem)rec.tabBarItem=g.object('UITabBarItem')
      g.ret(rec.tabBarItem)
      return true
    case 'title':
      g.ret(rec.titleRef||(rec.title?g.object('NSString',rec.title):0))
      return true
    case 'setTitle:':
      rec.titleRef=g.x(2)
      rec.title=readString(g,g.x(2))
      if(rec.navigationItem) {
        const ni=g.objects.get(rec.navigationItem)
        if(ni){ni.titleRef=rec.titleRef;ni.title=rec.title}
      }
      g.dirty=true
      return true
    case 'presentViewController:animated:completion:': {
      const vc=g.x(2)
      rec.presentedViewController=vc
      if(g.objName(vc)==='PHPickerViewController')presentPhotosPicker(g,vc)
      invokeBlock(g,g.x(4))
      g.dirty=true
      return true
    }
    case 'dismissViewControllerAnimated:completion:': {
      rec.presentedViewController=0
      invokeBlock(g,g.x(3))
      g.dirty=true
      return true
    }
    default:
      return false
  }
}

// Only the CPU owns guest memory, registers and calls. Share Objective-C
// object identities with Foundation and hosted SwiftUI controls. Oil owns
// class walks, lifecycle, message semantics, actions and view traversal.
function bind(g) {
  const {pin,get,host,invoke}=recordScope(()=>g)
  const object=p=>g.objects.get(p)
  const ui=makeUIKit({
    ...host,
    object_name:p=>pin(g.objName(p)),
    system_object:cls=>g.object(g.objName(cls),undefined,cls),
    shared:name=>g.sharedObject(name),
    read_text:(p,n,wide)=>pin(wide?utf16.decode(g.read(p,n*2)):g.string(p,n)),
    find_method:(cls,s)=>pin(g.method(cls,s)),
    put_double:(i,n)=>g.double(i,get(n)),
    real_at:i=>pin(reals[i]),
    format_string:p=>ui.format(object(p).value),
    argument_word:index=>g.word(g.x('SP')+index*8),
    format_number:(slot,negative)=>pin((negative?'-':'')+ui.cells[slot]),
    hosted_receiver:p=>hostedReceiver(g.objName(p)),
    hosted_message:(p,s)=>hostedMessage(g,p,s)!==false,
    uikit_message:(p,s)=>uikitMessage(g,p,s),
    active_controller:p=>activeController(g,p),
    view_hidden:p=>isViewHidden(g,p),
    prepare_view:(p)=>{
      const kind=typeName(g,p)
      if(kind==='UIStackView')layoutStackView(g,p)
      else if(kind==='UITableView') {
        const rec=object(p)
        if(rec?.dataSource&&!rec.dataLoaded)reloadTableView(g,p)
        else relayoutTableCells(g,p)
      }
    },
    child_origin:(p,bRef)=>{
      const bounds=get(bRef)
      const rec=object(p)
      if(rec?.contentOffset&&(rec.contentOffset.x||rec.contentOffset.y)) {
        return pin({
          x:(bounds?.x||0)-(rec.contentOffset.x||0),
          y:(bounds?.y||0)-(rec.contentOffset.y||0),
          width:bounds?.width||0,
          height:bounds?.height||0,
        })
      }
      return bRef
    },
    view_children:p=>{
      const children=object(p)?.children
      if(!children?.length)return 0
      const hasZ=children.some(c=>{
        const rec=object(c)
        return rec?.layer&&(object(rec.layer)?.zPosition??0)!==0
      })
      if(!hasZ)return pin(children)
      const sorted=children.map((c,i)=>({c,i,z:object(object(c)?.layer)?.zPosition??0}))
      sorted.sort((a,b)=>(a.z-b.z)||(a.i-b.i))
      return pin(sorted.map(e=>e.c))
    },
    emit_view_node:(elRef,p,bRef,active,isRoot,opRef)=>{
      const op=opRef?get(opRef):1
      return pin(emitViewNode(g,get(elRef),p,get(bRef),active,isRoot,op))
    },
    activate_control:id=>activateControl(g,id),
    on_remove_subview:(parent,child)=>{
      const rec=object(parent)
      if(rec?.arrangedSubviews) {
        const idx=rec.arrangedSubviews.indexOf(child)
        if(idx>=0)rec.arrangedSubviews.splice(idx,1)
      }
    },
    page_background:root=>{
      const rec=object(root)
      const bg=resolveColor(g,rec?.background)||resolveColor(g,rec?.layer?object(rec.layer)?.backgroundColor:0)
      return bg?pin(bg):0
    },
    power:()=>g.double(0,Math.pow(g.double(0),g.double(1))),
    color_space:()=>g.sharedObject('CGColorSpace','DeviceRGB'),
    gradient:linear=>linear?linearGradient(g):createGradient(g),
    image_decode:i=>pin(imageFromData(get(i))),
    image_scale:(i,options)=>pin(imageThumbnail(get(i),get(options)?.kCGImageSourceThumbnailMaxPixelSize)),
    image_encode:(i,png)=>pin(imageRepresentation(get(i),png,g.double(0))),
    register_view:cls=>registerHostedView(g,cls),
  })
  const reals=new Float64Array(ui.cells.buffer,ui.cells.byteOffset,9)
  const scoped=(fn,unbox=false)=>(...args)=>invoke(fn,args,unbox)
  for(const name of ['dispatch','send','message','perform','refresh','activate','format'])ui[name]=scoped(ui[name])
  ui.classInfo=ui.class_info=scoped(ui.class_info,true)
  const forwarded=new Set()
  ui.import=name=>{
    if(forwarded.has(name))return false
    const status=ui.dispatch(name,!!g.uiKit)
    if(!status)forwarded.add(name)
    return status===1
  }
  return ui
}

export class UIKit extends Foundation {
  constructor(...args) {
    super(...args)
    this.ui=bind(this)
    const mask=this.symbols.get('_swift_isaMask')
    if(mask)this.put(mask,0x0000fffffffffff8n)
  }
  uiClassInfo(cls) {return this.ui.classInfo(cls)}
  activateUIKit(id) {
    this.begin()
    this.ui.activate(id)
    if(this.advance)this.advance()
    else this.refreshUIKit()
  }
  refreshUIKit() {this.ui.refresh()}
  message(superclass=false) {
    const input=this.x(0),obj=superclass?this.ptr(input):input
    if(!(this.uiKit||this.hostedClasses?.size||(obj&&hostedReceiver(this.objName(obj)))))return super.message(superclass)
    const selector=this.string(this.x(1))
    if(!obj||!this.ui.send(obj,selector,superclass,!!this.uiKit))return super.message(superclass,obj,selector)
    const key=(this.uiKit?.classes.get(obj)?.name||this.objName(obj))+'.'+selector
    this.objcCalls.add(key)
    this.options.objc?.(key,this)
  }
  uiMessage(obj,selector) {
    if(!this.ui.message(obj,selector))return false
  }
  dispatch(name) {
    if(!this.ui.import(name))return super.dispatch(name)
  }
}
