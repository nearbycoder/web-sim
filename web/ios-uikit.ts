import {canvas,drawing,oilCall,oilPin} from './ios-draw'
import {fixed} from './ios-oil'
import {loadPicture} from './launcher'
import type {Element,Scene,SceneArgs} from './ios-scene'
import type {Paint,Rect} from './paint'
import type {Point} from './types'

export type UIKitScrollView={
  id:number
  bounds:Rect
  contentSize:{width:number,height:number}
  contentOffset:{x:number,y:number}
  scrollEnabled?:boolean
}

type GradientSpec={
  colors:string[]
  locations?:number[]
  startPoint?:{x:number,y:number}
  endPoint?:{x:number,y:number}
  type?:string
}

type ShapeSpec={
  segments?:Array<[string,...number[]]>
  fillColor?:string
  strokeColor?:string
  lineWidth?:number
  strokeStart?:number
  strokeEnd?:number
  lineCap?:CanvasLineCap
  lineJoin?:CanvasLineJoin
  lineDashPattern?:number[]
  lineDashPhase?:number
  fillRule?:string
}

type TextLayerSpec={
  string?:string
  fontSize?:number
  foregroundColor?:string
  alignmentMode?:string
  wrapped?:boolean
}

type UIKitAlert={
  title?:string
  message?:string
  style?:number
  elements:Array<Element & {title?:string,role?:string,alertStyle?:number,placeholder?:string,secure?:boolean,controlKind?:string}>
}

type UIKitActivitySheet={
  items:string[]
  copyText?:string
  copyAction?:number
  closeAction?:number
}

type DrawRectImage={
  width:number
  height:number
  scale?:number
  rgba:Uint8Array
  png?:Uint8Array
}

type SwipeActionSpec={
  title:string
  style?:string
  styleCode?:number
  background?:string
  action?:number
  editingStyle?:number
}

type ToolbarItemSpec={
  title?:string
  systemItem?:number
  flexible?:boolean
  fixed?:boolean
  width?:number
  style?:number
  color?:string
  disabled?:boolean
  system?:string
  action?:number
  accessibility?:string
  identifier?:string
}

type ContextMenuItem={text?:string,kind?:string,action?:number,disabled?:boolean,role?:string,selected?:boolean,hidden?:boolean}
type PickerComponent={rowCount?:number,selectedRow?:number,titles?:string[],rowActions?:number[]}
type ColorPreset={title?:string,color?:string,action?:number}
type ColorChannel={name?:string,channel?:number,value?:number,actions?:number[]}

type UIKitNode=Element & {
  controlKind?:string
  layerKind?:string
  gradient?:GradientSpec
  shape?:ShapeSpec
  textLayer?:TextLayerSpec
  transform?:number[]
  opacity?:number
  cornerRadius?:number
  radius?:number
  borderWidth?:number
  borderColor?:string
  background?:string
  barTintColor?:string
  color?:string
  onTintColor?:string
  thumbTintColor?:string
  progressTintColor?:string
  trackTintColor?:string
  progress?:number
  animating?:boolean
  refreshing?:boolean
  indicatorStyle?:number
  translucent?:boolean
  items?:ToolbarItemSpec[]
  accessoryType?:number
  accessoryAction?:number
  cellStyle?:number
  separatorStyle?:number
  swipeActions?:SwipeActionSpec[]
  revealedSwipe?:boolean
  cellId?:number
  fullSwipe?:boolean
  section?:number
  tableStyle?:number
  placeholder?:string
  secure?:boolean
  borderStyle?:number
  showsCancelButton?:boolean
  cancelAction?:number
  datePickerMode?:string
  datePickerModeCode?:number
  dateSeconds?:number
  blurStyle?:string
  blurStyleCode?:number
  vibrancy?:boolean
  drawImage?:DrawRectImage
  clipsToBounds?:boolean
  min?:number
  max?:number
  step?:number
  wraps?:boolean
  minusAction?:number
  plusAction?:number
  numberOfPages?:number
  currentPage?:number
  pageIndicatorTintColor?:string
  pageActions?:number[]
  font?:{family?:string,size?:number}
  rtl?:boolean
  editing?:boolean
  canDeleteRow?:boolean
  editDeleteRevealed?:boolean
  canMoveRow?:boolean
  editMinusAction?:number
  editDeleteAction?:number
  reorderAction?:number
  deleteTitle?:string
  ctxMenu?:ContextMenuItem[]
  largeTitle?:string
  largeTitleActive?:boolean
  largeTitleCollapsed?:boolean
  prefersLargeTitles?:boolean
  scrollOffset?:number
  titleFontSize?:number
  largeTitleFontSize?:number
  barTop?:number
  barHeight?:number
  largeTitleHeight?:number
  titleStyle?:string
  badge?:string
  badgeColor?:string
  multiline?:boolean
  editable?:boolean
  selectable?:boolean
  scrollOffsetY?:number
  componentCount?:number
  pickerComponents?:PickerComponent[]
  selectedRows?:number[]
  selectedColor?:string
  supportsAlpha?:boolean
  presets?:ColorPreset[]
  channels?:ColorChannel[]
  closeAction?:number
  source?:string
  title?:string
}

type UIKitPage={
  framework?:string
  background?:string
  elements:UIKitNode[]
  alert?:UIKitAlert
  activitySheet?:UIKitActivitySheet
  colorPicker?:UIKitNode
  scrollViews?:UIKitScrollView[]
}

export function spriteTarget(scene:Scene,point:Point):number {
  const page=scene.tree.at(-1) as UIKitPage|undefined
  if(page?.alert||page?.activitySheet)return 0
  return oilCall(canvas.sprite_target,scene,point)
}

export function sliderTarget(scene:Scene,point:Point):{id:number,bounds:Rect}|undefined {
  const page=scene.tree.at(-1) as UIKitPage|undefined
  if(!page||page.framework!=='UIKit'||scene.alert||page.alert||page.activitySheet||scene.menu)return
  for(let i=page.elements.length-1;i>=0;i--) {
    const node=page.elements[i]
    const b=node?.bounds
    if(!b||node.hidden||node.disabled||!node.action)continue
    const padY=node.controlKind==='slider'?8:0
    if(point.x>=b.x&&point.x<b.x+b.width&&point.y>=b.y-padY&&point.y<b.y+b.height+padY) {
      return node.controlKind==='slider'?{id:node.action,bounds:b}:undefined
    }
  }
}

export function scrollViewTarget(scene:Scene,point?:Point):UIKitScrollView|undefined {
  const page=scene.tree.at(-1) as UIKitPage|undefined
  if(!page||page.framework!=='UIKit'||scene.alert||page.alert||page.activitySheet||scene.menu||!page.scrollViews?.length)return
  if(point) {
    for(let i=page.scrollViews.length-1;i>=0;i--) {
      const sv=page.scrollViews[i],b=sv?.bounds
      if(!sv||sv.scrollEnabled===false||!b)continue
      if(point.x>=b.x&&point.x<=b.x+b.width&&point.y>=b.y&&point.y<=b.y+b.height)return sv
    }
  }
  return page.scrollViews.find(sv=>sv&&sv.scrollEnabled!==false)
}

const textured=(node:UIKitNode&{textureBounds?:Rect},move:(r:Rect)=>Rect)=>node.textureBounds?{textureBounds:move(node.textureBounds)}:{}
const swipeWidth=(width:number,count:number)=>Math.min(width*0.7,Math.min(78,Math.max(56,width*0.24))*count)
export type SwipeRow={id:number,bounds:Rect,total:number,open:boolean,full?:number}
// The row a horizontal drag would move: an open row anywhere on the page
// first, then the topmost row under the finger.
export function swipeRowTarget(scene:Scene,point:Point):SwipeRow|undefined {
  const page=scene.tree.at(-1) as unknown as UIKitPage|undefined
  if(!page||page.framework!=='UIKit'||scene.alert||page.alert||page.activitySheet||scene.menu)return
  const rows=(page.elements||[]).filter(n=>n.controlKind==='tablecell'&&n.cellId&&n.bounds&&!n.hidden&&!n.disabled&&n.swipeActions?.length)
  const row=rows.find(n=>n.revealedSwipe)??rows.findLast(({bounds:b})=>
    point.x>=b!.x&&point.x<=b!.x+b!.width&&point.y>=b!.y&&point.y<=b!.y+b!.height)
  if(!row)return
  return {id:row.cellId!,bounds:row.bounds!,open:!!row.revealedSwipe,total:swipeWidth(row.bounds!.width,row.swipeActions!.length),
    full:row.fullSwipe===false?undefined:row.swipeActions![0].action}
}

// Keep lazy decodes scoped to this verified program. A guest supplies only
// a key into the installed resources, never a fetch URL or host filename.
export function bundlePictures(resources:Record<string,string>,repaint:()=>void) {
  const pictures=new Map<string,HTMLImageElement>()
  return (key:string)=>{
    let image=pictures.get(key)
    if(!image) {
      if(!Object.hasOwn(resources,key)||typeof resources[key]!=='string'||!/\.png$/i.test(key))return
      image=new Image()
      pictures.set(key,image)
      image.onload=repaint
      image.src='data:image/png;base64,'+resources[key]
    }
    if(image.complete&&image.naturalWidth)return image
  }
}

function hasCustomTransform(m?:number[]):boolean {
  if(!Array.isArray(m)||m.length<6)return false
  return Math.abs((m[0]??1)-1)>1e-6||Math.abs(m[1]??0)>1e-6||Math.abs(m[2]??0)>1e-6||
    Math.abs((m[3]??1)-1)>1e-6||Math.abs(m[4]??0)>1e-4||Math.abs(m[5]??0)>1e-4
}

function isCustomNode(node:UIKitNode):boolean {
  if(!node||node.hidden)return false
  const kind=node.controlKind
  return !!(node.gradient||node.shape||node.textLayer||node.drawImage||hasCustomTransform(node.transform)||
    kind==='textfield'||kind==='searchbar'||kind==='datepicker'||
    kind==='visualeffect'||kind==='stepper'||kind==='pagecontrol'||
    kind==='switch'||kind==='spinner'||kind==='progress'||
    kind==='refreshcontrol'||kind==='toolbar'||
    kind==='tableheader'||kind==='tablefooter'||kind==='tablecell'||
    kind==='textview'||kind==='picker'||kind==='colorwell'||
    kind==='navbar'||kind==='navback'||kind==='tabbar'||kind==='tabitem'||
    kind==='colorpicker'||!!node.ctxMenu?.length)
}

function approxSegmentsLength(segments:Array<[string,...number[]]>):number {
  let total=0,cx=0,cy=0,sx=0,sy=0
  for(const seg of segments) {
    const op=seg[0]
    if(op==='M'){cx=sx=seg[1]||0;cy=sy=seg[2]||0}
    else if(op==='L'){const nx=seg[1]||0,ny=seg[2]||0;total+=Math.hypot(nx-cx,ny-cy);cx=nx;cy=ny}
    else if(op==='Q'){
      const x1=seg[1]||0,y1=seg[2]||0,nx=seg[3]||0,ny=seg[4]||0
      total+=(Math.hypot(x1-cx,y1-cy)+Math.hypot(nx-x1,ny-y1)+Math.hypot(nx-cx,ny-cy))*0.5
      cx=nx;cy=ny
    } else if(op==='C'){
      const x1=seg[1]||0,y1=seg[2]||0,x2=seg[3]||0,y2=seg[4]||0,nx=seg[5]||0,ny=seg[6]||0
      total+=(Math.hypot(x1-cx,y1-cy)+Math.hypot(x2-x1,y2-y1)+Math.hypot(nx-x2,ny-y2)+Math.hypot(nx-cx,ny-cy))*0.5
      cx=nx;cy=ny
    } else if(op==='Z'){total+=Math.hypot(sx-cx,sy-cy);cx=sx;cy=sy}
  }
  return total
}

function drawGradientNode(c:CanvasRenderingContext2D,b:Rect,grad:GradientSpec,radius:number) {
  const colors=grad.colors||[]
  if(!colors.length)return
  const sp=grad.startPoint??{x:0.5,y:0},ep=grad.endPoint??{x:0.5,y:1}
  const sx=b.x+sp.x*b.width,sy=b.y+sp.y*b.height
  const ex=b.x+ep.x*b.width,ey=b.y+ep.y*b.height
  let style:CanvasGradient|string=colors[0]
  const kind=grad.type||'axial'
  if(kind==='radial'&&typeof c.createRadialGradient==='function') {
    const r=Math.max(1,Math.hypot(ex-sx,ey-sy))
    style=c.createRadialGradient(sx,sy,0,sx,sy,r)
  } else if(kind==='conic'&&typeof (c as CanvasRenderingContext2D & {createConicGradient?:(a:number,x:number,y:number)=>CanvasGradient}).createConicGradient==='function') {
    const angle=Math.atan2(ey-sy,ex-sx)
    style=(c as CanvasRenderingContext2D & {createConicGradient:(a:number,x:number,y:number)=>CanvasGradient}).createConicGradient(angle,sx,sy)
  } else if(typeof c.createLinearGradient==='function') {
    style=c.createLinearGradient(sx,sy,ex,ey)
  }
  if(typeof style!=='string') {
    const locs=grad.locations
    const denom=Math.max(1,colors.length-1)
    for(let i=0;i<colors.length;i++) {
      const stop=locs&&i<locs.length&&Number.isFinite(locs[i])?Math.max(0,Math.min(1,locs[i])):i/denom
      style.addColorStop(stop,colors[i])
    }
  }
  c.beginPath()
  if(radius>0&&typeof c.roundRect==='function')c.roundRect(b.x,b.y,b.width,b.height,radius)
  else c.rect(b.x,b.y,b.width,b.height)
  c.fillStyle=style
  c.fill()
}

function drawShapeNode(c:CanvasRenderingContext2D,b:Rect,shape:ShapeSpec) {
  const segs=shape.segments||[]
  if(!segs.length)return
  c.beginPath()
  for(const seg of segs) {
    const op=seg[0]
    if(op==='M')c.moveTo(b.x+(seg[1]||0),b.y+(seg[2]||0))
    else if(op==='L')c.lineTo(b.x+(seg[1]||0),b.y+(seg[2]||0))
    else if(op==='Q')c.quadraticCurveTo(b.x+(seg[1]||0),b.y+(seg[2]||0),b.x+(seg[3]||0),b.y+(seg[4]||0))
    else if(op==='C')c.bezierCurveTo(b.x+(seg[1]||0),b.y+(seg[2]||0),b.x+(seg[3]||0),b.y+(seg[4]||0),b.x+(seg[5]||0),b.y+(seg[6]||0))
    else if(op==='Z')c.closePath()
  }
  if(shape.fillColor) {
    c.fillStyle=shape.fillColor
    if(shape.fillRule==='even-odd')c.fill('evenodd')
    else c.fill()
  }
  const lw=shape.lineWidth??1
  const sStart=Math.max(0,Math.min(1,shape.strokeStart??0))
  const sEnd=Math.max(0,Math.min(1,shape.strokeEnd??1))
  if(shape.strokeColor&&lw>0&&sEnd>sStart) {
    c.strokeStyle=shape.strokeColor
    c.lineWidth=lw
    if(shape.lineCap)c.lineCap=shape.lineCap
    if(shape.lineJoin)c.lineJoin=shape.lineJoin
    if(Array.isArray(shape.lineDashPattern)&&shape.lineDashPattern.length) {
      c.setLineDash?.(shape.lineDashPattern)
      c.lineDashOffset=shape.lineDashPhase||0
    } else if(sStart>0||sEnd<1) {
      const len=approxSegmentsLength(segs)
      if(len>0) {
        c.setLineDash?.([Math.max(0,(sEnd-sStart)*len),len+1])
        c.lineDashOffset=-sStart*len
      }
    }
    c.stroke()
    c.setLineDash?.([])
    c.lineDashOffset=0
  }
}

function drawTextLayerNode(p:Paint,b:Rect,tl:TextLayerSpec,dark:boolean) {
  const txt=tl.string||''
  if(!txt)return
  const size=tl.fontSize||36
  const color=tl.foregroundColor||(dark?'#ffffff':'#000000')
  const mode=tl.alignmentMode||'natural'
  const align=mode==='center'?'center':mode==='right'?'right':'left'
  const anchor=align==='center'?b.x+b.width/2:align==='right'?b.x+b.width:b.x
  p.label(txt,anchor,b.y+b.height/2,size,400,color,align,b.width)
}

function drawTextFieldNode(p:Paint,node:UIKitNode,dark:boolean,focused:number|undefined,query:string|undefined,
    focus:SceneArgs['focus'],activate:(id:number)=>void,blocked:boolean) {
  const b=node.bounds!
  const isFocused=!!(focused&&node.action&&focused===node.action)
  const radius=node.cornerRadius??node.radius??(node.borderStyle===3?8:6)
  const bg=node.background||(dark?'rgba(44,44,46,0.95)':'rgba(255,255,255,0.98)')
  const borderCol=isFocused?(dark?'#0a84ff':'#007aff'):(node.borderColor||(dark?'rgba(255,255,255,0.22)':'rgba(60,60,67,0.22)'))
  p.box(b.x,b.y,b.width,b.height,radius,bg)
  const c=p.ctx
  if(c.stroke) {
    c.save()
    c.beginPath()
    if(radius>0&&typeof c.roundRect==='function')c.roundRect(b.x,b.y,b.width,b.height,radius)
    else c.rect(b.x,b.y,b.width,b.height)
    c.strokeStyle=borderCol
    c.lineWidth=isFocused?2:1
    c.stroke()
    c.restore()
  }
  const raw=isFocused&&query!==undefined?query:(node.value||'')
  const display=raw?(node.secure?'•'.repeat(raw.length):raw):(node.placeholder||node.text||'')
  const ink=raw?(node.color||(dark?'#ffffff':'#000000')):(dark?'rgba(235,235,245,0.38)':'rgba(60,60,67,0.38)')
  const size=node.font?.size||16
  p.label(display,b.x+10,b.y+b.height/2,size,400,ink,'left',Math.max(16,b.width-20))
  if(!blocked&&!node.disabled&&node.action) {
    const lbl=node.accessibility||node.placeholder||node.identifier||'Text Field'
    p.hit(lbl,b.x,b.y,b.width,b.height,()=>focus?focus(node):activate(node.action!))
  }
}

function drawStepperNode(p:Paint,node:UIKitNode,dark:boolean,activate:(id:number)=>void,blocked:boolean) {
  const b=node.bounds!
  const radius=Math.min(8,b.height/2)
  const bg=node.background||(dark?'rgba(118,118,128,0.28)':'rgba(118,118,128,0.14)')
  const ink=node.color||(dark?'#ffffff':'#000000')
  const div=dark?'rgba(255,255,255,0.2)':'rgba(60,60,67,0.18)'
  p.box(b.x,b.y,b.width,b.height,radius,bg)
  const midX=b.x+b.width/2
  const c=p.ctx
  if(c.moveTo&&c.lineTo&&c.stroke) {
    c.save();c.beginPath();c.moveTo(midX,b.y+6);c.lineTo(midX,b.y+b.height-6)
    c.strokeStyle=div;c.lineWidth=1;c.stroke();c.restore()
  }
  const val=typeof node.value==='number'?node.value:Number(node.value||0)
  const lo=typeof node.min==='number'?node.min:0
  const hi=typeof node.max==='number'?node.max:100
  const minusDisabled=!!node.disabled||(!node.wraps&&val<=lo)
  const plusDisabled=!!node.disabled||(!node.wraps&&val>=hi)
  const muted=dark?'rgba(255,255,255,0.3)':'rgba(60,60,67,0.3)'
  p.label('−',b.x+b.width*0.25,b.y+b.height/2,18,500,minusDisabled?muted:ink,'center',b.width/2)
  p.label('+',b.x+b.width*0.75,b.y+b.height/2,18,500,plusDisabled?muted:ink,'center',b.width/2)
  if(!blocked&&!node.disabled) {
    const minusId=node.minusAction??node.action
    const plusId=node.plusAction??node.action
    if(minusId)p.hit((node.accessibility||node.identifier||'Stepper')+' −',b.x,b.y,b.width/2,b.height,()=>activate(minusId))
    if(plusId)p.hit((node.accessibility||node.identifier||'Stepper')+' +',midX,b.y,b.width/2,b.height,()=>activate(plusId))
  }
}

function drawPageControlNode(p:Paint,node:UIKitNode,dark:boolean,activate:(id:number)=>void,blocked:boolean) {
  const b=node.bounds!
  const count=Math.max(0,node.numberOfPages||0)
  if(!count)return
  const current=Math.max(0,Math.min(count-1,node.currentPage||0))
  const activeCol=node.color||(dark?'#ffffff':'#007aff')
  const inactiveCol=node.pageIndicatorTintColor||(dark?'rgba(255,255,255,0.32)':'rgba(0,0,0,0.22)')
  const spacing=14,r=3.5
  const totalW=(count-1)*spacing
  const startX=b.x+b.width/2-totalW/2
  const cy=b.y+b.height/2
  const c=p.ctx
  for(let i=0;i<count;i++) {
    const cx=startX+i*spacing
    if(c.arc&&c.fill) {
      c.save();c.beginPath();c.arc(cx,cy,r,0,Math.PI*2);c.fillStyle=i===current?activeCol:inactiveCol;c.fill();c.restore()
    } else {
      p.box(cx-r,cy-r,r*2,r*2,r,i===current?activeCol:inactiveCol)
    }
  }
  if(!blocked&&!node.disabled) {
    if(Array.isArray(node.pageActions)&&node.pageActions.length===count) {
      for(let i=0;i<count;i++) {
        const cx=startX+i*spacing
        const act=node.pageActions[i]
        if(act)p.hit('Page '+(i+1),cx-spacing/2,b.y,spacing,b.height,()=>activate(act))
      }
    } else if(node.action) {
      p.hit(node.accessibility||node.identifier||'Page Control',b.x,b.y,b.width,b.height,()=>activate(node.action!))
    }
  }
}

function drawSearchBarNode(p:Paint,node:UIKitNode,dark:boolean,focused:number|undefined,query:string|undefined,
    focus:SceneArgs['focus'],activate:(id:number)=>void,blocked:boolean) {
  const b=node.bounds!
  const isFocused=!!(focused&&node.action&&focused===node.action)
  if(node.barTintColor||node.background) {
    p.box(b.x,b.y,b.width,b.height,0,node.barTintColor||node.background!)
  }
  const showCancel=!!node.showsCancelButton
  const cancelW=showCancel?Math.min(64,Math.max(48,b.width*0.22)):0
  const padX=8
  const padY=Math.max(4,Math.min(8,(b.height-36)/2))
  const pillH=Math.max(24,b.height-padY*2)
  const pillX=b.x+padX
  const pillY=b.y+(b.height-pillH)/2
  const pillW=Math.max(40,b.width-padX*2-(showCancel?cancelW+6:0))
  const pillR=Math.min(pillH/2,18)
  const pillBg=dark?'rgba(118,118,128,0.26)':'rgba(118,118,128,0.14)'
  p.box(pillX,pillY,pillW,pillH,pillR,pillBg)
  const c=p.ctx
  if(isFocused&&c.stroke) {
    c.save()
    c.beginPath()
    if(typeof c.roundRect==='function')c.roundRect(pillX,pillY,pillW,pillH,pillR)
    else c.rect(pillX,pillY,pillW,pillH)
    c.strokeStyle=dark?'rgba(10,132,255,0.85)':'rgba(0,122,255,0.85)'
    c.lineWidth=1.5
    c.stroke()
    c.restore()
  }
  // Magnifying glass glyph
  const iconX=pillX+15,iconY=pillY+pillH/2-1,iconR=4.5
  const iconCol=dark?'rgba(235,235,245,0.6)':'rgba(60,60,67,0.6)'
  if(c.arc&&c.moveTo&&c.lineTo&&c.stroke) {
    c.save()
    c.beginPath()
    c.arc(iconX,iconY,iconR,0,Math.PI*2)
    c.moveTo(iconX+iconR*0.72,iconY+iconR*0.72)
    c.lineTo(iconX+iconR*1.55,iconY+iconR*1.55)
    c.strokeStyle=iconCol
    c.lineWidth=1.6
    c.lineCap='round'
    c.stroke()
    c.restore()
  }
  const raw=isFocused&&query!==undefined?query:(node.value||'')
  const display=raw||(node.placeholder||node.text||'Search')
  const ink=raw?(dark?'#ffffff':'#000000'):(dark?'rgba(235,235,245,0.52)':'rgba(60,60,67,0.52)')
  p.label(display,pillX+28,pillY+pillH/2,16,400,ink,'left',Math.max(16,pillW-38))
  if(!blocked&&!node.disabled&&node.action) {
    const lbl=node.accessibility||node.placeholder||node.identifier||'Search'
    p.hit(lbl,pillX,pillY,pillW,pillH,()=>focus?focus(node):activate(node.action!))
  }
  if(showCancel) {
    const cancelX=pillX+pillW+6
    const tint=node.color||(dark?'#0a84ff':'#007aff')
    p.label('Cancel',cancelX+cancelW/2,b.y+b.height/2,16,400,tint,'center',cancelW)
    if(!blocked&&!node.disabled&&node.cancelAction) {
      p.hit('Cancel',cancelX,b.y,cancelW,b.height,()=>activate(node.cancelAction!))
    }
  }
}

function colorWithAlpha(color:string,alpha:number):string {
  const a=Math.max(0,Math.min(1,alpha))
  const s=color.trim()
  if(s.startsWith('#')) {
    const hex=s.slice(1)
    if(hex.length===3) {
      const r=parseInt(hex[0]+hex[0],16),g=parseInt(hex[1]+hex[1],16),b=parseInt(hex[2]+hex[2],16)
      if(!Number.isNaN(r)&&!Number.isNaN(g)&&!Number.isNaN(b))return `rgba(${r},${g},${b},${a.toFixed(3)})`
    } else if(hex.length===6) {
      const r=parseInt(hex.slice(0,2),16),g=parseInt(hex.slice(2,4),16),b=parseInt(hex.slice(4,6),16)
      if(!Number.isNaN(r)&&!Number.isNaN(g)&&!Number.isNaN(b))return `rgba(${r},${g},${b},${a.toFixed(3)})`
    }
  }
  const m=s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)$/)
  if(m) {
    const baseA=m[4]!==undefined?Number(m[4]):1
    return `rgba(${m[1]},${m[2]},${m[3]},${(baseA*a).toFixed(3)})`
  }
  return s
}

function drawRadialSpinner(p:Paint,cx:number,cy:number,outerR:number,baseColor:string,animating:boolean,spokes=10) {
  const c=p.ctx
  const innerR=outerR*0.48
  const strokeW=2.1
  const now=typeof performance!=='undefined'&&typeof performance.now==='function'?performance.now():Date.now()
  const phase=animating?Math.floor((now/90)%spokes):0
  const hasLine=typeof (p as Paint & {line?:(x1:number,y1:number,x2:number,y2:number,col:string,w?:number)=>void}).line==='function'
  const hasCtxLine=typeof c.moveTo==='function'&&typeof c.lineTo==='function'&&typeof c.stroke==='function'
  if(!hasLine&&!hasCtxLine)return
  for(let i=0;i<spokes;i++) {
    const angle=((i-phase+spokes)%spokes)*(Math.PI*2/spokes)-Math.PI/2
    const x1=cx+Math.cos(angle)*innerR
    const y1=cy+Math.sin(angle)*innerR
    const x2=cx+Math.cos(angle)*outerR
    const y2=cy+Math.sin(angle)*outerR
    const step=(i-phase+spokes)%spokes
    const alpha=animating?(0.18+0.82*((step+1)/spokes)):0.45
    const spokeColor=colorWithAlpha(baseColor,alpha)
    if(hasLine) {
      ;(p as Paint & {line:(x1:number,y1:number,x2:number,y2:number,col:string,w?:number)=>void}).line(x1,y1,x2,y2,spokeColor,strokeW)
    } else {
      c.save()
      c.beginPath()
      c.moveTo(x1,y1)
      c.lineTo(x2,y2)
      c.strokeStyle=spokeColor
      c.lineWidth=strokeW
      c.lineCap='round'
      c.stroke()
      c.restore()
    }
  }
}

function drawSwitchNode(p:Paint,node:UIKitNode,dark:boolean,activate:(id:number)=>void,blocked:boolean) {
  const b=node.bounds!
  const pillW=51,pillH=31
  const pillX=b.x+(b.width-pillW)/2
  const pillY=b.y+(b.height-pillH)/2
  const isOn=!!node.selected
  const onCol=node.onTintColor||node.color||(dark?'#30d158':'#34c759')
  const offCol=dark?'rgba(120,120,128,0.36)':'rgba(120,120,128,0.16)'
  const trackCol=isOn?onCol:offCol
  const thumbCol=node.thumbTintColor||'#ffffff'
  const thumbD=27
  const thumbX=isOn?(pillX+pillW-thumbD-2):(pillX+2)
  const thumbY=pillY+2
  const c=p.ctx
  if(node.disabled&&typeof c.globalAlpha==='number')c.globalAlpha*=0.45
  p.box(pillX,pillY,pillW,pillH,pillH/2,trackCol)
  p.box(thumbX,thumbY,thumbD,thumbD,thumbD/2,thumbCol)
  if(!blocked&&!node.disabled&&node.action) {
    const lbl=node.accessibility||node.text||node.identifier||'Switch'
    p.hit(lbl,b.x,b.y,b.width,b.height,()=>activate(node.action!))
  }
}

function drawActivityIndicatorNode(p:Paint,node:UIKitNode,dark:boolean,animate?:()=>void) {
  const b=node.bounds!
  const animating=node.animating!==false
  const large=node.indicatorStyle===101||node.indicatorStyle===0
  const maxR=large?18:12
  const outerR=Math.max(6,Math.min(maxR,Math.min(b.width,b.height)*0.42))
  const col=node.color||(dark?'#ebebf5':'#3c3c43')
  drawRadialSpinner(p,b.x+b.width/2,b.y+b.height/2,outerR,col,animating,10)
  if(animating)animate?.()
}

function drawRefreshControlNode(p:Paint,node:UIKitNode,dark:boolean,animate?:()=>void) {
  const b=node.bounds!
  const title=node.text||''
  const col=node.color||(dark?'#ebebf5':'#3c3c43')
  const cx=b.x+b.width/2
  const cy=title?b.y+15:b.y+b.height/2
  drawRadialSpinner(p,cx,cy,9.5,col,true,12)
  if(title) {
    p.label(title,cx,b.y+b.height-9,12,400,dark?'rgba(235,235,245,0.65)':'rgba(60,60,67,0.65)','center',Math.max(40,b.width-32))
  }
  animate?.()
}

function drawProgressViewNode(p:Paint,node:UIKitNode,dark:boolean) {
  const b=node.bounds!
  const barH=4
  const barY=b.y+(b.height-barH)/2
  const barR=barH/2
  const trackCol=node.trackTintColor||node.background||(dark?'rgba(120,120,128,0.32)':'rgba(120,120,128,0.2)')
  const fillCol=node.progressTintColor||node.color||(dark?'#0a84ff':'#007aff')
  const ratio=Math.max(0,Math.min(1,Number(node.progress??node.value??0)))
  p.box(b.x,barY,b.width,barH,barR,trackCol)
  if(ratio>0) {
    const fillW=Math.min(b.width,b.width*ratio)
    p.box(b.x,barY,fillW,barH,barR,fillCol)
  }
}

function drawTableHeaderFooterNode(p:Paint,node:UIKitNode,dark:boolean) {
  const b=node.bounds!
  const isFooter=node.controlKind==='tablefooter'
  const grouped=(node.tableStyle??0)!==0
  const rawText=node.text||''
  const ink=dark?'rgba(235,235,245,0.6)':'rgba(60,60,67,0.6)'
  if(!isFooter&&!grouped) {
    const bg=node.background||(dark?'rgba(44,44,46,0.92)':'rgba(242,242,247,0.95)')
    p.box(b.x,b.y,b.width,b.height,0,bg)
    const c=p.ctx
    if(c.moveTo&&c.lineTo&&c.stroke) {
      c.save()
      c.beginPath()
      c.moveTo(b.x,b.y+b.height-0.5)
      c.lineTo(b.x+b.width,b.y+b.height-0.5)
      c.strokeStyle=dark?'rgba(255,255,255,0.12)':'rgba(60,60,67,0.16)'
      c.lineWidth=0.5
      c.stroke()
      c.restore()
    }
  } else if(node.background) {
    p.box(b.x,b.y,b.width,b.height,0,node.background)
  }
  if(rawText) {
    const display=isFooter?rawText:rawText.toUpperCase()
    const size=13
    const weight=isFooter?400:(grouped?400:600)
    const labelY=isFooter?(b.y+Math.min(14,b.height/2)):(grouped?(b.y+b.height-10):(b.y+b.height/2))
    p.label(display,b.x+16,labelY,size,weight,ink,'left',Math.max(24,b.width-32))
  }
}

function taggedMenuPerform(perform:()=>void,menu:Element[]):()=>void {
  ;(perform as unknown as {__contextMenu?:Element}).__contextMenu={kind:'view',menu} as unknown as Element
  return perform
}

function contextMenuElements(items:ContextMenuItem[]):Element[] {
  return items.map(item=>({
    kind:item.kind||'button',
    text:item.text||'',
    action:item.action,
    disabled:item.disabled,
    role:item.role,
    selected:item.selected,
    hidden:item.hidden,
  }) as Element)
}

function drawTableCellNode(p:Paint,node:UIKitNode,dark:boolean,activate:(id:number)=>void,blocked:boolean,offset=0) {
  const b=node.bounds!
  const radius=node.cornerRadius??node.radius??0
  if(node.background)p.box(b.x,b.y,b.width,b.height,radius,node.background)
  const c=p.ctx
  if((node.separatorStyle??1)!==0&&c.moveTo&&c.lineTo&&c.stroke) {
    c.save()
    c.beginPath()
    c.moveTo(b.x+16,b.y+b.height-0.5)
    c.lineTo(b.x+b.width,b.y+b.height-0.5)
    c.strokeStyle=dark?'rgba(255,255,255,0.14)':'rgba(60,60,67,0.16)'
    c.lineWidth=0.5
    c.stroke()
    c.restore()
  }
  const rtl=!!node.rtl
  const acc=node.accessoryType??0
  const cy=b.y+b.height/2
  const tint=dark?'#0a84ff':'#007aff'
  const chevCol=dark?'rgba(235,235,245,0.34)':'rgba(60,60,67,0.34)'
  let rightReserved=0
  if(acc===1) {
    p.label(rtl?'‹':'›',rtl?b.x+18:b.x+b.width-18,cy,20,600,chevCol,'center',20)
  } else if(acc===3) {
    p.label('✓',rtl?b.x+20:b.x+b.width-20,cy,17,600,tint,'center',22)
  } else if(acc===4) {
    p.label('ⓘ',rtl?b.x+22:b.x+b.width-22,cy,18,400,tint,'center',24)
    rightReserved=36
  } else if(acc===2) {
    if(rtl) {
      p.label('ⓘ',b.x+40,cy,18,400,tint,'center',24)
      p.label('‹',b.x+18,cy,20,600,chevCol,'center',20)
    } else {
      p.label('ⓘ',b.x+b.width-40,cy,18,400,tint,'center',24)
      p.label('›',b.x+b.width-18,cy,20,600,chevCol,'center',20)
    }
    rightReserved=52
  }
  const editing=!!node.editing
  const hasMinus=editing&&!!node.canDeleteRow
  const revealed=hasMinus&&!!node.editDeleteRevealed&&!!node.editDeleteAction
  const delW=Math.min(96,Math.max(64,b.width*0.3))
  const delX=rtl?b.x:b.x+b.width-delW
  if(hasMinus) {
    const minusCx=rtl?b.x+b.width-22:b.x+22
    p.box(minusCx-11,cy-11,22,22,11,'#ff3b30')
    p.label('−',minusCx,cy,18,700,'#ffffff','center',20)
    if(!blocked&&!node.disabled&&node.editMinusAction) {
      const hitX=rtl?b.x+b.width-40:b.x
      p.hit('Delete Control',hitX,b.y,40,b.height,()=>activate(node.editMinusAction!))
    }
    if(revealed) {
      p.box(delX,b.y,delW,b.height,0,'#ff3b30')
      const title=node.deleteTitle||'Delete'
      p.label(title,delX+delW/2,cy,17,600,'#ffffff','center',Math.max(20,delW-8))
      if(!blocked&&!node.disabled&&node.editDeleteAction) {
        p.hit(title,delX,b.y,delW,b.height,()=>activate(node.editDeleteAction!))
      }
    }
  }
  if(editing&&node.canMoveRow) {
    const gx=rtl?b.x+18:b.x+b.width-18
    const muted=dark?'rgba(235,235,245,0.42)':'rgba(60,60,67,0.42)'
    p.label('≡',gx,cy,20,600,muted,'center',24)
    if(!blocked&&!node.disabled&&node.reorderAction) {
      p.hit('Reorder',gx-18,b.y,36,b.height,()=>activate(node.reorderAction!))
    }
  }
  if(!blocked&&!node.disabled) {
    let mainX=b.x+offset,mainW=Math.max(0,b.width-Math.max(offset,node.accessoryAction?rightReserved:0))
    if(rtl||editing) {
      let left=b.x,right=b.x+b.width
      if(rtl) {
        right-=offset
        if(node.accessoryAction)left+=rightReserved
      } else {
        left+=offset
        if(node.accessoryAction)right-=rightReserved
      }
      if(hasMinus) { if(rtl)right-=44; else left+=44 }
      if(revealed) { if(rtl)left+=delW; else right-=delW }
      mainX=left
      mainW=Math.max(0,right-left)
    }
    if(node.accessoryAction&&rightReserved>0&&!offset) {
      const ax=rtl?b.x:b.x+b.width-rightReserved
      p.hit('More Info',ax,b.y,rightReserved,b.height,()=>activate(node.accessoryAction!))
    }
    if((node.action||node.ctxMenu?.length)&&mainW>0) {
      const menu=node.ctxMenu?.length?contextMenuElements(node.ctxMenu):undefined
      let perform=()=>{ if(node.action)activate(node.action) }
      if(menu)perform=taggedMenuPerform(perform,menu)
      p.hit(node.accessibility||node.identifier||'Table Row',mainX,b.y,mainW,b.height,perform)
    }
  }
}

function drawSwipeActions(p:Paint,node:UIKitNode,offset:number,activate:(id:number)=>void,blocked:boolean) {
  const b=node.bounds!,actions=node.swipeActions||[]
  const eachW=offset/actions.length,ready=offset>=swipeWidth(b.width,actions.length)*0.9
  actions.forEach((sa,i)=>{
    const sx=b.x+b.width-(i+1)*eachW
    p.box(sx,b.y,eachW,b.height,0,sa.background||(sa.style==='destructive'?'#ff3b30':'#8e8e93'))
    if(eachW>30)p.label(sa.title||'',sx+eachW/2,b.y+b.height/2,15,500,'#ffffff','center',Math.max(20,eachW-8))
    if(ready&&!blocked&&!node.disabled&&sa.action)p.hit(sa.title||'Action',sx,b.y,eachW,b.height,()=>activate(sa.action!))
  })
}

function drawToolbarNode(p:Paint,node:UIKitNode,dark:boolean,activate:(id:number)=>void,blocked:boolean) {
  const b=node.bounds!
  const bg=node.barTintColor||node.background||(dark?'rgba(28,28,30,0.94)':'rgba(249,249,251,0.94)')
  p.box(b.x,b.y,b.width,b.height,0,bg)
  const c=p.ctx
  if(c.moveTo&&c.lineTo&&c.stroke) {
    c.save()
    c.beginPath()
    c.moveTo(b.x,b.y+0.5)
    c.lineTo(b.x+b.width,b.y+0.5)
    c.strokeStyle=dark?'rgba(255,255,255,0.16)':'rgba(60,60,67,0.18)'
    c.lineWidth=0.5
    c.stroke()
    c.restore()
  }
  const items=Array.isArray(node.items)?node.items:[]
  if(!items.length)return
  const padX=12
  const innerW=Math.max(0,b.width-padX*2)
  const flexCount=items.filter(it=>it.flexible).length
  const defaultTint=node.color||(dark?'#0a84ff':'#007aff')
  const muted=dark?'rgba(235,235,245,0.3)':'rgba(60,60,67,0.3)'
  const cy=b.y+b.height/2
  const widths=items.map(it=>{
    if(it.flexible)return 0
    if(it.fixed)return Math.max(4,Number(it.width)||16)
    const explicit=Number(it.width)||0
    if(explicit>0)return explicit
    const titleLen=(it.title||'').length
    return Math.max(44,Math.min(140,titleLen*10+18))
  })
  const fixedSum=widths.reduce((a,w)=>a+w,0)
  let curX=b.x+padX
  if(flexCount>0) {
    const flexW=Math.max(0,(innerW-fixedSum)/flexCount)
    for(let i=0;i<items.length;i++) {
      const it=items[i]
      const w=it.flexible?flexW:widths[i]
      if(!it.flexible&&!it.fixed) {
        const col=it.disabled||node.disabled?muted:(it.color||defaultTint)
        const weight=it.style===2?600:400
        const lbl=it.title||''
        if(lbl)p.label(lbl,curX+w/2,cy,17,weight,col,'center',Math.max(20,w-4))
        if(!blocked&&!node.disabled&&!it.disabled&&it.action) {
          p.hit(it.accessibility||lbl||it.identifier||'Toolbar Item',curX,b.y,Math.max(44,w),b.height,()=>activate(it.action!))
        }
      }
      curX+=w
    }
  } else {
    const visible=items.filter(it=>!it.fixed)
    const slotW=visible.length?innerW/visible.length:innerW
    let idx=0
    for(const it of items) {
      if(it.fixed)continue
      const sx=b.x+padX+idx*slotW
      idx++
      const col=it.disabled||node.disabled?muted:(it.color||defaultTint)
      const weight=it.style===2?600:400
      const lbl=it.title||''
      if(lbl)p.label(lbl,sx+slotW/2,cy,17,weight,col,'center',Math.max(20,slotW-8))
      if(!blocked&&!node.disabled&&!it.disabled&&it.action) {
        p.hit(it.accessibility||lbl||it.identifier||'Toolbar Item',sx,b.y,slotW,b.height,()=>activate(it.action!))
      }
    }
  }
}

function drawDatePickerNode(p:Paint,node:UIKitNode,dark:boolean,focus:SceneArgs['focus'],activate:(id:number)=>void,blocked:boolean) {
  const b=node.bounds!
  if(node.background)p.box(b.x,b.y,b.width,b.height,node.cornerRadius??node.radius??0,node.background)
  const pillH=Math.min(b.height,36)
  const pillY=b.y+(b.height-pillH)/2
  const radius=Math.min(10,pillH/2)
  const pillBg=dark?'rgba(118,118,128,0.24)':'rgba(118,118,128,0.12)'
  const ink=node.color||(dark?'#ffffff':'#000000')
  const mode=node.datePickerMode||'dateAndTime'
  const rawVal=node.value||''
  if(mode==='dateAndTime'&&rawVal.includes(', ')) {
    const sep=rawVal.lastIndexOf(', ')
    const dateStr=rawVal.slice(0,sep),timeStr=rawVal.slice(sep+2)
    const gap=8
    const dateW=Math.max(64,Math.round((b.width-gap)*0.62))
    const timeW=Math.max(48,b.width-gap-dateW)
    p.box(b.x,pillY,dateW,pillH,radius,pillBg)
    p.box(b.x+dateW+gap,pillY,timeW,pillH,radius,pillBg)
    p.label(dateStr,b.x+dateW/2,pillY+pillH/2,15,500,ink,'center',Math.max(24,dateW-16))
    p.label(timeStr,b.x+dateW+gap+timeW/2,pillY+pillH/2,15,500,ink,'center',Math.max(24,timeW-12))
  } else {
    p.box(b.x,pillY,b.width,pillH,radius,pillBg)
    p.label(rawVal||'Select Date',b.x+b.width/2,pillY+pillH/2,15,500,ink,'center',Math.max(24,b.width-20))
  }
  if(!blocked&&!node.disabled&&node.action) {
    const lbl=node.accessibility||node.identifier||rawVal||'Date Picker'
    p.hit(lbl,b.x,b.y,b.width,b.height,()=>focus?focus(node):activate(node.action!))
  }
}

function drawVisualEffectNode(p:Paint,node:UIKitNode,dark:boolean,activate:(id:number)=>void,blocked:boolean) {
  const b=node.bounds!
  const radius=node.cornerRadius??node.radius??0
  const style=node.blurStyle||'regular'
  const isLightStyle=style==='extraLight'||style==='light'||style.endsWith('Light')
  const isDarkStyle=style==='dark'||style.endsWith('Dark')
  const effDark=isDarkStyle?true:isLightStyle?false:dark
  const ultraThin=style.includes('UltraThin')
  const thin=style.includes('Thin')&&!ultraThin
  const thick=style.includes('Thick')||style==='prominent'||style==='extraLight'||style.includes('Chrome')
  const alpha=ultraThin?0.42:thin?0.56:thick?0.80:0.68
  if(typeof p.glass==='function') {
    p.glass(b.x,b.y,b.width,b.height,radius,effDark,0,{style:ultraThin?'clear':'regular'})
  }
  const c=p.ctx
  const topTint=effDark?`rgba(44,44,48,${alpha})`:`rgba(255,255,255,${alpha})`
  const botTint=effDark?`rgba(28,28,32,${Math.min(0.92,alpha+0.08)})`:`rgba(242,244,248,${Math.min(0.92,alpha+0.06)})`
  const borderCol=node.borderColor||(effDark?'rgba(255,255,255,0.18)':'rgba(255,255,255,0.65)')
  const grad=c.createLinearGradient?.(b.x,b.y,b.x,b.y+b.height)
  if(grad) {
    grad.addColorStop(0,topTint)
    grad.addColorStop(1,botTint)
    c.beginPath()
    if(radius>0&&typeof c.roundRect==='function')c.roundRect(b.x,b.y,b.width,b.height,radius)
    else c.rect(b.x,b.y,b.width,b.height)
    c.fillStyle=grad
    c.fill()
  } else {
    p.box(b.x,b.y,b.width,b.height,radius,topTint)
  }
  if(c.stroke) {
    c.save()
    c.beginPath()
    if(radius>0&&typeof c.roundRect==='function')c.roundRect(b.x,b.y,b.width,b.height,radius)
    else c.rect(b.x,b.y,b.width,b.height)
    c.strokeStyle=borderCol
    c.lineWidth=node.borderWidth&&node.borderWidth>0?node.borderWidth:0.8
    c.stroke()
    c.restore()
  }
  if(!blocked&&!node.disabled&&node.action) {
    p.hit(node.accessibility||node.identifier||'Visual Effect View',b.x,b.y,b.width,b.height,()=>activate(node.action!))
  }
}

const drawRectCache=new WeakMap<Uint8Array,{canvas:HTMLCanvasElement|OffscreenCanvas}>()

function drawCustomDrawImage(c:CanvasRenderingContext2D,b:Rect,img:DrawRectImage,radius:number,clip:boolean) {
  if(!img?.rgba||!(img.width>0&&img.height>0))return
  c.save()
  if(radius>0||clip) {
    c.beginPath()
    if(radius>0&&typeof c.roundRect==='function')c.roundRect(b.x,b.y,b.width,b.height,radius)
    else c.rect(b.x,b.y,b.width,b.height)
    c.clip?.()
  }
  let cached=drawRectCache.get(img.rgba)
  if(!cached) {
    let surface:HTMLCanvasElement|OffscreenCanvas|undefined
    if(typeof OffscreenCanvas!=='undefined') {
      surface=new OffscreenCanvas(img.width,img.height)
    } else if(typeof document!=='undefined'&&typeof document.createElement==='function') {
      const el=document.createElement('canvas')
      el.width=img.width;el.height=img.height
      surface=el
    }
    if(surface) {
      const sctx=surface.getContext('2d') as CanvasRenderingContext2D|OffscreenCanvasRenderingContext2D|null
      if(sctx&&typeof ImageData!=='undefined') {
        const clamped=new Uint8ClampedArray(img.width*img.height*4)
        clamped.set(img.rgba.subarray(0,clamped.length))
        sctx.putImageData(new ImageData(clamped,img.width,img.height),0,0)
        cached={canvas:surface}
        drawRectCache.set(img.rgba,cached)
      }
    }
  }
  if(cached&&typeof c.drawImage==='function') {
    c.drawImage(cached.canvas as CanvasImageSource,b.x,b.y,b.width,b.height)
  } else if(typeof c.drawImage==='function') {
    c.drawImage({width:img.width,height:img.height,rgba:img.rgba,data:img.rgba} as unknown as CanvasImageSource,b.x,b.y,b.width,b.height)
  } else if(typeof c.putImageData==='function') {
    const data=new Uint8ClampedArray(img.width*img.height*4)
    data.set(img.rgba.subarray(0,data.length))
    c.putImageData({width:img.width,height:img.height,data} as ImageData,b.x,b.y)
  }
  c.restore()
}

function drawUIKitActivitySheet(p:Paint,sheet:UIKitActivitySheet,dark:boolean,activate:(id:number)=>void) {
  const w=p.m.width,h=p.m.height
  p.box(0,0,w,h,0,'rgba(0,0,0,0.42)')
  const items=(sheet.items||[]).filter(Boolean)
  const previewLines=items.length?items.slice(0,3):['Shared Item']
  const cardW=Math.min(w-16,380)
  const cardX=(w-cardW)/2
  const headerH=52
  const previewH=24+previewLines.length*22
  const copyRowH=50
  const closeRowH=48
  const sheetH=headerH+previewH+copyRowH+closeRowH+44
  const sheetY=Math.max(40,h-sheetH-12)
  const sheetBg=dark?'rgba(28,28,30,0.97)':'rgba(242,242,247,0.97)'
  const rowBg=dark?'rgba(44,44,46,0.98)':'rgba(255,255,255,0.98)'
  const ink=dark?'#ffffff':'#000000'
  const muted=dark?'rgba(235,235,245,0.62)':'rgba(60,60,67,0.62)'
  const tint=dark?'#0a84ff':'#007aff'

  p.box(cardX,sheetY,cardW,sheetH,16,sheetBg)
  // Top grabber pill
  p.box(cardX+(cardW-36)/2,sheetY+8,36,4.5,2.25,dark?'rgba(255,255,255,0.28)':'rgba(60,60,67,0.28)')
  // Header title + Close icon
  p.label('Share',cardX+18,sheetY+32,17,600,ink,'left',cardW-76)
  const closeBtnR=14,closeCx=cardX+cardW-28,closeCy=sheetY+32
  p.box(closeCx-closeBtnR,closeCy-closeBtnR,closeBtnR*2,closeBtnR*2,closeBtnR,dark?'rgba(118,118,128,0.34)':'rgba(118,118,128,0.16)')
  p.label('✕',closeCx,closeCy,13,600,muted,'center',24)
  if(sheet.closeAction) {
    p.hit('Close Share',closeCx-closeBtnR-4,closeCy-closeBtnR-4,closeBtnR*2+8,closeBtnR*2+8,()=>activate(sheet.closeAction!))
  }

  // Shared items preview card
  let curY=sheetY+headerH+4
  const innerW=cardW-28,innerX=cardX+14
  p.box(innerX,curY,innerW,previewH,12,rowBg)
  for(let i=0;i<previewLines.length;i++) {
    p.label(previewLines[i],innerX+14,curY+20+i*22,15,i===0?500:400,i===0?ink:muted,'left',innerW-28)
  }
  curY+=previewH+12

  // Copy action row
  p.box(innerX,curY,innerW,copyRowH,12,rowBg)
  p.label('Copy',innerX+16,curY+copyRowH/2,16,500,ink,'left',innerW-64)
  p.label('⧉',innerX+innerW-24,curY+copyRowH/2,16,400,tint,'center',28)
  if(sheet.copyAction) {
    p.hit('Copy',innerX,curY,innerW,copyRowH,()=>activate(sheet.copyAction!))
  }
  curY+=copyRowH+10

  // Close action button
  p.box(innerX,curY,innerW,closeRowH,12,rowBg)
  p.label('Close',innerX+innerW/2,curY+closeRowH/2,16,600,tint,'center',innerW-24)
  if(sheet.closeAction) {
    p.hit('Close',innerX,curY,innerW,closeRowH,()=>activate(sheet.closeAction!))
  }
}

function drawUIKitAlert(p:Paint,alert:UIKitAlert,dark:boolean,focused:number|undefined,query:string|undefined,
    focus:SceneArgs['focus'],activate:(id:number)=>void) {
  const w=p.m.width,h=p.m.height
  p.box(0,0,w,h,0,'rgba(0,0,0,0.42)')
  const cardW=Math.min(270,Math.max(200,w-48))
  const tfs=alert.elements.filter(e=>e.controlKind==='textfield'||e.kind==='field'||e.kind==='secure')
  const btns=alert.elements.filter(e=>e.kind==='button')
  const hasTitle=!!alert.title,hasMsg=!!alert.message
  const headerH=20+(hasTitle?22:0)+(hasMsg?22:0)+12
  const tfH=tfs.length*38
  const twoSideBySide=alert.style!==0&&btns.length===2
  const btnAreaH=twoSideBySide?44:btns.length*44
  const cardH=headerH+tfH+btnAreaH
  const cardX=(w-cardW)/2
  const cardY=alert.style===0?Math.max(40,h-cardH-34):(h-cardH)/2
  const cardBg=dark?'rgba(44,44,46,0.96)':'rgba(255,255,255,0.96)'
  const sepCol=dark?'rgba(255,255,255,0.16)':'rgba(60,60,67,0.18)'
  p.box(cardX,cardY,cardW,cardH,14,cardBg)
  let curY=cardY+18
  if(hasTitle) {
    p.label(alert.title!,cardX+cardW/2,curY+10,17,600,dark?'#ffffff':'#000000','center',cardW-32)
    curY+=24
  }
  if(hasMsg) {
    p.label(alert.message!,cardX+cardW/2,curY+8,13,400,dark?'#ebebf5':'#3c3c43','center',cardW-32)
    curY+=22
  }
  curY=cardY+headerH
  for(const tf of tfs) {
    const tfNode:UIKitNode={...tf,bounds:{x:cardX+14,y:curY+2,width:cardW-28,height:30}}
    drawTextFieldNode(p,tfNode,dark,focused,query,focus,activate,false)
    curY+=38
  }
  const c=p.ctx
  const strokeSep=(x1:number,y1:number,x2:number,y2:number)=>{
    if(c.moveTo&&c.lineTo&&c.stroke) {
      c.save();c.beginPath();c.moveTo(x1,y1);c.lineTo(x2,y2);c.strokeStyle=sepCol;c.lineWidth=1;c.stroke();c.restore()
    }
  }
  if(twoSideBySide) {
    strokeSep(cardX,curY,cardX+cardW,curY)
    strokeSep(cardX+cardW/2,curY,cardX+cardW/2,curY+44)
    for(let i=0;i<2;i++) {
      const btn=btns[i],bx=cardX+i*(cardW/2),bw=cardW/2
      const col=btn.disabled?(dark?'#636366':'#aeaeb2'):btn.role==='destructive'?'#ff3b30':(dark?'#0a84ff':'#007aff')
      const weight=btn.role==='cancel'?600:400
      const label=btn.title||btn.text||''
      p.label(label,bx+bw/2,curY+22,17,weight,col,'center',bw-12)
      if(!btn.disabled&&btn.action)p.hit(label,bx,curY,bw,44,()=>activate(btn.action!))
    }
  } else {
    for(const btn of btns) {
      strokeSep(cardX,curY,cardX+cardW,curY)
      const col=btn.disabled?(dark?'#636366':'#aeaeb2'):btn.role==='destructive'?'#ff3b30':(dark?'#0a84ff':'#007aff')
      const weight=btn.role==='cancel'?600:400
      const label=btn.title||btn.text||''
      p.label(label,cardX+cardW/2,curY+22,17,weight,col,'center',cardW-24)
      if(!btn.disabled&&btn.action)p.hit(label,cardX,curY,cardW,44,()=>activate(btn.action!))
      curY+=44
    }
  }
}

// The guest supplies layoutSubviews' window coordinates. Oil clips the
// visible area before sending the matching label and target to Canvas.
function wrapTextViewLines(raw:string,width:number,size:number):string[] {
  const maxChars=Math.max(1,Math.floor(width/Math.max(1,size*0.56)))
  const out:string[]=[]
  for(const para of raw.split('\n')) {
    if(!para){out.push('');continue}
    let line=''
    for(const word of para.split(/\s+/)) {
      if(!line){line=word}
      else if((line+' '+word).length<=maxChars){line+=' '+word}
      else {out.push(line);line=word}
    }
    out.push(line)
  }
  return out
}

function drawTextViewNode(p:Paint,node:UIKitNode,dark:boolean,focused:number|undefined,query:string|undefined,
    focus:SceneArgs['focus'],activate:(id:number)=>void,blocked:boolean) {
  const b=node.bounds!
  const isFocused=!!(focused&&node.action&&focused===node.action)
  const radius=node.cornerRadius??node.radius??6
  const bg=node.background||(dark?'rgba(28,28,30,0.55)':'rgba(255,255,255,0.85)')
  p.box(b.x,b.y,b.width,b.height,radius,bg)
  const c=p.ctx
  if(isFocused&&c.save&&c.stroke) {
    c.save()
    c.beginPath()
    if(radius>0&&typeof c.roundRect==='function')c.roundRect(b.x,b.y,b.width,b.height,radius)
    else c.rect(b.x,b.y,b.width,b.height)
    c.strokeStyle=dark?'#0a84ff':'#007aff'
    c.lineWidth=1.5
    c.stroke()
    c.restore()
  }
  const value=isFocused&&query!==undefined?query:(node.value||'')
  const raw=value||node.placeholder||node.text||''
  const ink=value?(node.color||(dark?'#ffffff':'#000000')):(dark?'rgba(235,235,245,0.38)':'rgba(60,60,67,0.38)')
  const size=node.font?.size||16
  const pad=10
  const offset=Math.max(0,Number(node.scrollOffsetY)||0)
  if(raw) {
    const lines=wrapTextViewLines(raw,Math.max(16,b.width-pad*2),size)
    let y=b.y+pad+size/2-offset
    for(const line of lines) {
      if(y-size/2>b.y+b.height)break
      if(y+size/2>=b.y) p.label(line,b.x+pad,y,size,400,ink,'left',Math.max(16,b.width-pad*2))
      y+=size+4
    }
  }
  if(!blocked&&!node.disabled&&node.action) {
    const label=node.accessibility||node.placeholder||node.identifier||'Text View'
    p.hit(label,b.x,b.y,b.width,b.height,()=>focus?focus(node):activate(node.action!))
  }
}

function drawPickerNode(p:Paint,node:UIKitNode,dark:boolean,activate:(id:number)=>void,blocked:boolean) {
  const b=node.bounds!
  p.box(b.x,b.y,b.width,b.height,10,dark?'rgba(44,44,46,0.76)':'rgba(255,255,255,0.9)')
  const comps=node.pickerComponents||[]
  const count=Math.max(1,node.componentCount||comps.length||1)
  const colW=b.width/count
  const rowH=Math.max(18,Math.min(32,b.height/5))
  const cy=b.y+b.height/2
  const selectedBg=dark?'rgba(118,118,128,0.26)':'rgba(118,118,128,0.14)'
  const ink=dark?'#ffffff':'#000000'
  const muted=dark?'rgba(235,235,245,0.42)':'rgba(60,60,67,0.42)'
  const c=p.ctx
  for(let ci=0;ci<comps.length;ci++) {
    const comp=comps[ci],x0=b.x+ci*colW,titles=comp.titles||[],sel=Math.max(0,Math.min(Math.max(0,titles.length-1),comp.selectedRow??0))
    p.box(x0+2,cy-rowH/2,colW-4,rowH,8,selectedBg)
    if(ci>0&&c.moveTo&&c.lineTo&&c.stroke) {
      c.save();c.beginPath();c.moveTo(x0,cy-rowH*1.4);c.lineTo(x0,cy+rowH*1.4)
      c.strokeStyle=dark?'rgba(255,255,255,0.12)':'rgba(60,60,67,0.12)';c.lineWidth=1;c.stroke();c.restore()
    }
    for(let off=-2;off<=2;off++) {
      const row=sel+off
      if(row<0||row>=titles.length)continue
      const y=cy+off*rowH
      if(y+rowH/2<b.y||y-rowH/2>b.y+b.height)continue
      const title=titles[row]||''
      p.label(title,x0+colW/2,y,17,row===sel?600:400,row===sel?ink:muted,'center',Math.max(16,colW-10))
      const act=comp.rowActions?.[row]
      if(act&&!blocked&&!node.disabled) {
        p.hit(title,x0+2,y-rowH/2,colW-4,rowH,()=>activate(act))
      }
    }
  }
}

function drawColorWellNode(p:Paint,node:UIKitNode,dark:boolean,activate:(id:number)=>void,blocked:boolean) {
  const b=node.bounds!
  const radius=Math.min(10,Math.min(b.width,b.height)*0.28)
  const color=node.selectedColor||'#007aff'
  p.box(b.x,b.y,b.width,b.height,radius,color)
  const c=p.ctx
  if(c.save&&c.beginPath&&c.stroke) {
    c.save();c.beginPath()
    if(radius>0&&typeof c.roundRect==='function')c.roundRect(b.x,b.y,b.width,b.height,radius)
    else c.rect(b.x,b.y,b.width,b.height)
    c.strokeStyle=dark?'rgba(255,255,255,0.28)':'rgba(0,0,0,0.16)'
    c.lineWidth=1;c.stroke();c.restore()
  }
  if(node.title) p.label(node.title,b.x+b.width+8,b.y+b.height/2,15,400,dark?'#ffffff':'#000000','left',160)
  if(!blocked&&!node.disabled&&node.action) {
    const label=node.accessibility||node.identifier||node.title||'Color Well'
    p.hit(label,b.x,b.y,b.width,b.height,()=>activate(node.action!))
  }
}

function drawColorPickerNode(p:Paint,node:UIKitNode,dark:boolean,activate:(id:number)=>void) {
  const b=node.bounds!
  const w=b.width||p.m.width,h=b.height||p.m.height
  p.box(b.x,b.y,w,h,0,'rgba(0,0,0,0.28)')
  const cardW=Math.min(292,Math.max(220,w-32))
  const cardH=Math.min(430,Math.max(300,h-72))
  const cx=b.x+(w-cardW)/2,cy=b.y+(h-cardH)/2
  p.box(cx,cy,cardW,cardH,18,dark?'rgba(36,36,38,0.98)':'rgba(255,255,255,0.98)')
  const ink=dark?'#ffffff':'#000000'
  const muted=dark?'rgba(235,235,245,0.6)':'rgba(60,60,67,0.6)'
  const title=node.title||'Colors'
  p.label(title,cx+18,cy+26,17,600,ink,'left',cardW-96)
  const selected=node.selectedColor||'#007aff'
  p.box(cx+cardW-50,cy+13,28,28,14,selected)
  const presets=node.presets||[]
  const cell=Math.min(54,(cardW-24)/4)
  const startX=cx+(cardW-cell*4)/2
  const startY=cy+62
  for(let i=0;i<presets.length;i++) {
    const preset=presets[i]
    const col=i%4,row=Math.floor(i/4)
    const sx=startX+col*cell,sy=startY+row*cell
    const px=sx+cell/2,py=sy+cell/2
    if((preset.color||'')===selected) {
      const c=p.ctx
      if(c.save&&c.beginPath&&c.stroke) {
        c.save();c.beginPath();c.arc?.(px,py,18,0,Math.PI*2)
        c.strokeStyle=dark?'#ffffff':'#007aff';c.lineWidth=2;c.stroke();c.restore()
      }
    }
    p.box(px-15,py-15,30,30,15,preset.color||'#007aff')
    if(preset.action) p.hit(preset.title||preset.color||'Color',sx,sy,cell,cell,()=>activate(preset.action!))
  }
  const rows=node.channels||[]
  const chY=startY+3*cell+16
  for(let ri=0;ri<rows.length;ri++) {
    const row=rows[ri],y=chY+ri*34
    if(y+12>cy+cardH-54)break
    p.label(row.name||'RGB'[ri]||'?',cx+18,y,13,600,muted,'left',22)
    const tx=cx+40,tw=cardW-74
    p.box(tx,y-4,tw,8,4,dark?'rgba(118,118,128,0.34)':'rgba(118,118,128,0.18)')
    const actions=row.actions||[]
    const segW=tw/Math.max(1,actions.length)
    for(let si=0;si<actions.length;si++) {
      const act=actions[si]
      const value=(row.value??0)/255
      if(si<=Math.floor(value*(actions.length-1))) p.box(tx+si*segW,y-4,segW+0.5,8,0,dark?'#0a84ff':'#007aff')
      if(act) p.hit((row.name||'Channel')+' '+(si+1),tx+si*segW,y-12,segW,24,()=>activate(act))
    }
  }
  const closeX=cx+cardW-72,closeY=cy+cardH-42
  p.box(closeX,closeY,56,30,10,dark?'#0a84ff':'#007aff')
  p.label('Done',closeX+28,closeY+15,15,600,'#ffffff','center',48)
  if(node.closeAction) p.hit('Done',closeX,closeY,56,30,()=>activate(node.closeAction!))
  if(node.closeAction) p.hit('Dismiss Color Picker',b.x,b.y,w,h,()=>activate(node.closeAction!))
}

function drawNavBarNode(p:Paint,node:UIKitNode,dark:boolean) {
  const b=node.bounds!
  const bg=node.background||(dark?'rgba(28,28,30,0.94)':'rgba(249,249,251,0.94)')
  p.box(b.x,b.y,b.width,b.height,0,bg)
  const c=p.ctx
  if(c.save&&c.moveTo&&c.lineTo&&c.stroke) {
    c.save();c.beginPath();c.moveTo(b.x,b.y+b.height-0.5);c.lineTo(b.x+b.width,b.y+b.height-0.5)
    c.strokeStyle=dark?'rgba(255,255,255,0.16)':'rgba(0,0,0,0.14)';c.lineWidth=0.5;c.stroke();c.restore()
  }
  const title=node.text||''
  if(!title)return
  const barTop=Number(node.barTop??0)
  const barH=Number(node.barHeight??44)
  const ink=dark?'#ffffff':'#000000'
  const rtl=!!node.rtl
  if(node.largeTitleActive) {
    const size=Number(node.largeTitleFontSize??node.titleFontSize??34)
    const height=Number(node.largeTitleHeight??52)
    const lx=rtl?b.x+b.width-16:b.x+16
    p.label(title,lx,barTop+barH+height/2,size,700,ink,rtl?'right':'left',Math.max(40,b.width-32))
  } else {
    p.label(title,b.x+b.width/2,barTop+barH/2,Number(node.titleFontSize??17),600,ink,'center',Math.max(60,b.width-180))
  }
}

function drawNavBackNode(p:Paint,node:UIKitNode,dark:boolean,activate:(id:number)=>void,blocked:boolean) {
  const b=node.bounds!
  const cy=b.y+b.height/2
  const tint=node.color||(dark?'#0a84ff':'#007aff')
  const rtl=!!node.rtl
  const title=node.text||'Back'
  if(rtl) {
    p.label('›',b.x+b.width-10,cy,20,600,tint,'center',20)
    p.label(title,b.x+b.width-24,cy,16,480,tint,'right',Math.max(24,b.width-28))
  } else {
    p.label('‹',b.x+10,cy,20,600,tint,'center',20)
    p.label(title,b.x+24,cy,16,480,tint,'left',Math.max(24,b.width-28))
  }
  if(!blocked&&!node.disabled&&node.action) {
    p.hit(node.accessibility||'Back',b.x,b.y,b.width,b.height,()=>activate(node.action!))
  }
}

function drawTabBarNode(p:Paint,node:UIKitNode,dark:boolean) {
  const b=node.bounds!
  const bg=node.background||(dark?'rgba(28,28,30,0.94)':'rgba(249,249,251,0.94)')
  p.box(b.x,b.y,b.width,b.height,0,bg)
  const c=p.ctx
  if(c.save&&c.moveTo&&c.lineTo&&c.stroke) {
    c.save();c.beginPath();c.moveTo(b.x,b.y+0.5);c.lineTo(b.x+b.width,b.y+0.5)
    c.strokeStyle=dark?'rgba(255,255,255,0.16)':'rgba(0,0,0,0.14)';c.lineWidth=0.5;c.stroke();c.restore()
  }
}

function drawTabItemNode(p:Paint,node:UIKitNode,dark:boolean,activate:(id:number)=>void,blocked:boolean) {
  const b=node.bounds!
  const selected=!!node.selected
  const tint=selected?(dark?'#0a84ff':'#007aff'):'#8e8e93'
  const sys=node.system
  const hasIcon=!!sys
  const cx=b.x+b.width/2
  if(hasIcon) {
    p.box(cx-10,b.y+7,20,20,5,tint)
    p.label(node.text||'',cx,b.y+38,10.5,selected?620:500,tint,'center',Math.max(16,b.width-8))
  } else {
    p.label(node.text||'',cx,b.y+b.height/2,10.5,selected?620:500,tint,'center',Math.max(16,b.width-8))
  }
  const badge=node.badge
  if(badge&&badge!=='0') {
    const text=String(badge)
    const pillW=Math.max(18,text.length*6+10),pillH=16
    const pillX=Math.min(b.x+b.width-pillW-4,cx+8),pillY=b.y+4
    p.box(pillX,pillY,pillW,pillH,8,node.badgeColor||'#ff3b30')
    p.label(text,pillX+pillW/2,pillY+pillH/2,10,700,'#ffffff','center',Math.max(8,pillW-4))
  }
  if(!blocked&&!node.disabled&&node.action) {
    const label=node.text||node.accessibility||node.identifier||'Tab'
    p.hit(label,b.x,b.y,b.width,b.height,()=>activate(node.action!))
  }
}

function drawContextMenuHostNode(p:Paint,node:UIKitNode,dark:boolean,activate:(id:number)=>void,blocked:boolean) {
  const b=node.bounds!
  if(node.background)p.box(b.x,b.y,b.width,b.height,node.cornerRadius??node.radius??0,node.background)
  const childText=node.children?.find(c=>c.text)?.text
  const text=node.text||childText||''
  if(text) {
    const ink=node.color||(dark?'#ffffff':'#000000')
    const align=node.kind==='button'?'center':(node.align==='right'?'right':node.align==='center'?'center':'left')
    const x=align==='center'?b.x+b.width/2:align==='right'?b.x+b.width:b.x
    p.label(text,x,b.y+b.height/2,node.font?.size||17,node.kind==='button'?500:400,ink,align,Math.max(16,b.width-8))
  }
  if(!blocked&&!node.disabled) {
    const label=node.accessibility||node.identifier||text||'Context Menu View'
    const menu=node.ctxMenu?.length?contextMenuElements(node.ctxMenu):undefined
    let perform=()=>{ if(node.action)activate(node.action) }
    if(menu)perform=taggedMenuPerform(perform,menu)
    p.hit(label,b.x,b.y,b.width,b.height,perform)
  }
}

export function iosUIKit({paint:p,scene,dark,pressed,activate,animate,repaint,images,bundleImage,focus,focused,query,tableRow,row:observeRow}:SceneArgs):number {
  const pages=scene.tree as unknown as UIKitPage[]
  const pictures={
    texture(node:{texture:string,bounds:Rect,textureBounds?:Rect,bundleImage?:boolean}) {
      const src=images?.[node.texture],b=node.textureBounds??node.bounds
      const image=node.bundleImage ? bundleImage?.(node.texture) : typeof src==='string'&&loadPicture(src,repaint)
      if(image)p.image(image,b.x,b.y,b.width,b.height)
    },
  }
  const needsCustom=pages.some(page=>!!page.alert||!!page.activitySheet||page.elements?.some(isCustomNode))
  if(!needsCustom) {
    const texts:string[]=[],labels:string[]=[],colors:string[]=[],actions:number[]=[],icons:string[]=[],targets:{id:number,r:Rect}[]=[]
    drawing(p,ui=>ui.paint_uikit(oilPin(scene),fixed(p.m.width),fixed(p.m.height),dark,oilPin(pressed),
      oilPin(texts),oilPin(labels),oilPin(colors),oilPin(actions),oilPin(icons),oilPin(pictures)),
      {texts,colors,icons,animate:animate??repaint,target:(id,r)=>targets.push({id,r})})
    for(const {id,r} of targets.reverse())p.hit(labels[id],r.x,r.y,r.width,r.height,()=>activate(actions[id]))
    return 0
  }

  const paintStandardRun=(page:UIKitPage,run:UIKitNode[],registerHits:boolean)=>{
    if(!run.length)return
    const texts:string[]=[],labels:string[]=[],colors:string[]=[],actions:number[]=[],icons:string[]=[],targets:{id:number,r:Rect}[]=[]
    const subScene={...scene,tree:[{...page,background:'rgba(0,0,0,0)',elements:run}]}
    drawing(p,ui=>ui.paint_uikit(oilPin(subScene),fixed(p.m.width),fixed(p.m.height),dark,oilPin(pressed),
      oilPin(texts),oilPin(labels),oilPin(colors),oilPin(actions),oilPin(icons),oilPin(pictures)),
      {texts,colors,icons,animate:animate??repaint,target:(id,r)=>targets.push({id,r})})
    if(registerHits) {
      for(const {id,r} of targets.reverse())p.hit(labels[id],r.x,r.y,r.width,r.height,()=>activate(actions[id]))
    }
  }

  for(const page of pages) {
    const blocked=!!(page.alert||page.activitySheet||page.colorPicker)
    p.box(0,0,p.m.width,p.m.height,0,page.background||(dark?'#000':'#fff'))
    // Controls resolve first to last. Hold each node's targets and register
    // the topmost node first, so a switch wins over the row containing it.
    const layers:Parameters<Paint['hit']>[][]=[],own=Object.hasOwn(p,'hit'),hit=p.hit
    p.hit=(...target)=>{layers.at(-1)!.push(target)}
    let run:UIKitNode[]=[]
    const flushRun=()=>{if(run.length){layers.push([]);paintStandardRun(page,run,!blocked);run=[]}}
    // Views inside a dragged or open row move with it. Its actions fill the
    // space behind.
    let row:{node:UIKitNode,offset:number}|undefined
    const closeRow=()=>{
      if(!row)return
      flushRun()
      p.ctx.restore()
      layers.push([])
      drawSwipeActions(p,row.node,row.offset,activate,blocked)
      row=undefined
    }
    try {
    for(let node of page.elements||[]) {
      if(!node||node.hidden)continue
      if(row&&(node.controlKind?.startsWith('table')||!node.bounds||
        node.bounds.y+node.bounds.height/2<row.node.bounds!.y||node.bounds.y+node.bounds.height/2>row.node.bounds!.y+row.node.bounds!.height))closeRow()
      if(node.controlKind==='tablecell'&&node.bounds&&node.swipeActions?.length) {
        const offset=tableRow&&tableRow.id===node.cellId?tableRow.offset:node.revealedSwipe?swipeWidth(node.bounds.width,node.swipeActions.length):0
        if(offset>0) {
          flushRun()
          const {x,y,width,height}=node.bounds
          p.ctx.save();p.ctx.beginPath();p.ctx.rect(x,y,width,height);p.ctx.clip()
          row={node,offset}
        }
      }
      if(row&&node.bounds) {
        const dx=row.offset,move=(r:Rect)=>({...r,x:r.x-dx})
        node={...node,bounds:move(node.bounds),...textured(node,move)}
      }
      if(!isCustomNode(node)){run.push(node);continue}
      flushRun()
      layers.push([])
      const b=node.bounds
      if(!b||b.width<=0||b.height<=0)continue
      const c=p.ctx
      c.save()
      if(typeof node.opacity==='number'&&node.opacity<1)c.globalAlpha*=Math.max(0,node.opacity)
      if(hasCustomTransform(node.transform)) {
        const [a,b2,c2,d,tx,ty]=node.transform!
        const cx=b.x+b.width/2,cy=b.y+b.height/2
        c.translate?.(cx,cy)
        c.transform?.(a,b2,c2,d,tx,ty)
        c.translate?.(-cx,-cy)
      }
      const radius=node.cornerRadius??node.radius??0
      const hasCustomPaint=!!(node.gradient||node.shape||node.textLayer||node.drawImage||
        node.controlKind==='textfield'||node.controlKind==='searchbar'||node.controlKind==='datepicker'||
        node.controlKind==='visualeffect'||node.controlKind==='stepper'||node.controlKind==='pagecontrol'||
        node.controlKind==='switch'||node.controlKind==='spinner'||node.controlKind==='progress'||
        node.controlKind==='refreshcontrol'||node.controlKind==='toolbar'||
        node.controlKind==='tableheader'||node.controlKind==='tablefooter'||node.controlKind==='tablecell'||
        node.controlKind==='textview'||node.controlKind==='picker'||node.controlKind==='colorwell'||
        node.controlKind==='navbar'||node.controlKind==='navback'||node.controlKind==='tabbar'||
        node.controlKind==='tabitem'||node.controlKind==='colorpicker'||!!node.ctxMenu?.length)
      if(node.drawImage&&node.background&&node.controlKind!=='visualeffect') {
        p.box(b.x,b.y,b.width,b.height,radius,node.background)
      }
      if(node.gradient)drawGradientNode(c,b,node.gradient,radius)
      if(node.shape)drawShapeNode(c,b,node.shape)
      if(node.textLayer)drawTextLayerNode(p,b,node.textLayer,dark)
      if(node.controlKind==='textfield')drawTextFieldNode(p,node,dark,focused,query,focus,activate,blocked)
      else if(node.controlKind==='searchbar')drawSearchBarNode(p,node,dark,focused,query,focus,activate,blocked)
      else if(node.controlKind==='datepicker')drawDatePickerNode(p,node,dark,focus,activate,blocked)
      else if(node.controlKind==='visualeffect')drawVisualEffectNode(p,node,dark,activate,blocked)
      else if(node.controlKind==='stepper')drawStepperNode(p,node,dark,activate,blocked)
      else if(node.controlKind==='pagecontrol')drawPageControlNode(p,node,dark,activate,blocked)
      else if(node.controlKind==='switch')drawSwitchNode(p,node,dark,activate,blocked)
      else if(node.controlKind==='spinner')drawActivityIndicatorNode(p,node,dark,animate)
      else if(node.controlKind==='refreshcontrol')drawRefreshControlNode(p,node,dark,animate)
      else if(node.controlKind==='progress')drawProgressViewNode(p,node,dark)
      else if(node.controlKind==='toolbar')drawToolbarNode(p,node,dark,activate,blocked)
      else if(node.controlKind==='tableheader'||node.controlKind==='tablefooter')drawTableHeaderFooterNode(p,node,dark)
      else if(node.controlKind==='tablecell')drawTableCellNode(p,node,dark,activate,blocked,row?.offset)
      else if(node.controlKind==='textview')drawTextViewNode(p,node,dark,focused,query,focus,activate,blocked)
      else if(node.controlKind==='picker')drawPickerNode(p,node,dark,activate,blocked)
      else if(node.controlKind==='colorwell')drawColorWellNode(p,node,dark,activate,blocked)
      else if(node.controlKind==='colorpicker')drawColorPickerNode(p,node,dark,activate)
      else if(node.controlKind==='navbar')drawNavBarNode(p,node,dark)
      else if(node.controlKind==='navback')drawNavBackNode(p,node,dark,activate,blocked)
      else if(node.controlKind==='tabbar')drawTabBarNode(p,node,dark)
      else if(node.controlKind==='tabitem')drawTabItemNode(p,node,dark,activate,blocked)
      else if(node.ctxMenu?.length)drawContextMenuHostNode(p,node,dark,activate,blocked)
      else if(node.drawImage) {
        drawCustomDrawImage(c,b,node.drawImage,radius,!!node.clipsToBounds)
        if(!blocked&&!node.disabled&&node.action) {
          p.hit(node.accessibility||node.identifier||'Custom View',b.x,b.y,b.width,b.height,()=>activate(node.action!))
        }
      } else if(!hasCustomPaint) {
        paintStandardRun(page,[{...node,transform:undefined}],!blocked)
      }
      if((node.gradient||node.shape||node.drawImage)&&node.borderWidth&&node.borderWidth>0&&c.stroke) {
        c.beginPath()
        if(radius>0&&typeof c.roundRect==='function')c.roundRect(b.x,b.y,b.width,b.height,radius)
        else c.rect(b.x,b.y,b.width,b.height)
        c.strokeStyle=node.borderColor||(dark?'rgba(255,255,255,0.25)':'rgba(0,0,0,0.2)')
        c.lineWidth=node.borderWidth
        c.stroke()
      }
      c.restore()
    }
    closeRow()
    flushRun()
    } finally {
      if(own)p.hit=hit
      else delete (p as {hit?:unknown}).hit
      for(const targets of layers.reverse())for(const target of targets) {
        p.hit(...target)
        const perform=target[5]
        const menu=typeof perform==='function'?(perform as unknown as {__contextMenu?:Element}).__contextMenu:undefined
        if(menu&&observeRow)observeRow(menu)
      }
    }
    if(page.alert) {
      drawUIKitAlert(p,page.alert,dark,focused,query,focus,activate)
    } else if(page.activitySheet) {
      drawUIKitActivitySheet(p,page.activitySheet,dark,activate)
    }
  }
  return 0
}
