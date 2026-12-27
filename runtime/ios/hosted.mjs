import makeUI from '../wasm/foundation-ui.mjs'
import { animationHostNames, animationMessage } from './animation.mjs'
import { emitSpriteKitScene, spriteKitHostNames, spriteKitMessage } from './spritekit.mjs'
import { audioHostNames } from './audio.mjs'
import { locationHostNames } from './location.mjs'
import { storeKitHostNames } from './storekit.mjs'
import { webViewHostNames } from './webview.mjs'
import { combineHostNames } from './combine.mjs'
import { swiftDataHostNames } from './swiftdata.mjs'
import { uttypeHostNames } from './uttype.mjs'
import { photosUIHostNames } from './photosui.mjs'
import { cryptoKitHostNames } from './cryptokit.mjs'
import { networkHostNames } from './network.mjs'
import { pencilKitMessage } from './pencilkit.mjs'
import makeHostedCore from '../wasm/ios-hosted-core.mjs'

export const uiClasses=makeUI()
const hostedCore=makeHostedCore()
const ROLE_VIEW=1,ROLE_GESTURE=2,ROLE_LAYER=64,ROLE_RECEIVER=512
const classRoleCache=new Map()
function classRoles(name) {
  if(typeof name!=='string')return 0
  let mask=classRoleCache.get(name)
  if(mask===undefined) {
    mask=hostedCore.class_role_mask(name)
    if(classRoleCache.size<2048)classRoleCache.set(name,mask)
  }
  return mask
}

const extraViewClasses=new Set([
  'UISwitch','UISlider','UISegmentedControl','UIActivityIndicatorView','UIProgressView',
  'UITextField','UIStepper','UIPageControl',
  'UITableView','UITableViewCell','UINavigationBar','UITabBar','UIWindow',
  'SKView','WKWebView','PKCanvasView',
])
const extraHostedReceivers=new Set([
  ...extraViewClasses,
  'PKDrawing','PKToolPicker','PKInkingTool','PKEraserTool','PKTool',
  'UIViewController','UINavigationController','UITabBarController',
  'UIAlertController','UIAlertAction',
  'UINavigationItem','UITabBarItem','UIScreen','NSIndexPath','NSArray','NSMutableArray',
  'CAGradientLayer','CAShapeLayer','CATextLayer',
  'UIImpactFeedbackGenerator','UINotificationFeedbackGenerator','UISelectionFeedbackGenerator','UIFeedbackGenerator',
  ...animationHostNames,...spriteKitHostNames,...audioHostNames,...locationHostNames,
  ...storeKitHostNames,...webViewHostNames,...combineHostNames,...swiftDataHostNames,
  ...uttypeHostNames,...photosUIHostNames,...cryptoKitHostNames,...networkHostNames,
])

// UIKit keeps the registered classes and layout objects in the same graph
// as native views. A registration never schedules host events or timers.
export function hostedHost(g,pin,get) {
  return {
    view_class:cls=>{
      const name=g.objName(cls)
      return (classRoles(name)&ROLE_VIEW)!==0||uiClasses.view_class(name)||extraViewClasses.has(name)
    },
    ui_class_info:cls=>pin(g.uiClassInfo(cls)),
    register_class:(cls,i)=>{
      const info=get(i)
      info.name=g.objName(cls)
      g.hostedClasses.set(cls,info)
    },
    float_reg:i=>pin(new Float32Array(new Uint32Array([g.x('S'+i)]).buffer)[0]),
    ui_frame:obj=>g.uiMessage(obj,'initWithFrame:'),
    capture_view:(type,p)=>g.captureView(type,p),
    solve_layout:root=>solveAutoLayout(g,root),
    track_constraint:(id,active)=>{
      g.activeConstraints??=new Set()
      if(active)g.activeConstraints.add(id)
      else g.activeConstraints.delete(id)
    },
    return_double_ref:i=>{
      const v=get(i)
      g.double(0,typeof v==='number'?hostedCore.finite_or_zero(v):0)
    },
    return_float_ref:i=>{
      const v=get(i)
      const bits=typeof v==='number'?hostedCore.float_bits(v):0
      g.reg('S0',BigInt(bits))
    },
  }
}

export function registerHostedView(g,cls) {
  return g.foundation.run('register_view',cls,g.image.base,g.image.image.length)
}
export function hostedReceiver(name) {return (classRoles(name)&ROLE_RECEIVER)!==0||uiClasses.hosted_receiver(name)||extraHostedReceivers.has(name)}
// A custom scene's class object is an address in the app, and a named
// node's Objective-C class can differ from its SpriteKit name. Let the
// framework resolve those receivers using the same class map as UIKit.
export function motionMessage(g,obj,name,selector) {
  const record=g.objects.get(obj),base=record?.base||name
  if(record?.skKind||spriteKitHostNames.has(base)||base==='UITouch'||record?.isSKTouchSet||
      (g.uiKit?.classes??g.hostedClasses)?.has(obj)) {
    if(spriteKitMessage(g,obj,selector))return true
  }
  if((animationHostNames.has(base)||(classRoles(base)&ROLE_LAYER)!==0||base==='CALayer'||base==='CAGradientLayer'||base==='CAShapeLayer'||base==='CATextLayer')&&
      animationMessage(g,obj,selector)) {
    // Preserve the run-loop registration visible to hosted UIKit clients.
    if(base==='CADisplayLink'&&(selector==='addToRunLoop:forMode:'||selector==='invalidate'))
      g.foundation.run('hosted_message',obj,base,selector,false,false)
    return true
  }
  return false
}
export function hostedMessage(g,obj,selector) {
  const name=g.objName(obj)
  const kind=g.objects.get(obj)?.base??name
  if((kind==='PKCanvasView'||kind==='PKToolPicker'||kind==='PKDrawing'||kind==='PKInkingTool'||kind==='PKEraserTool'||kind==='PKTool')&&pencilKitMessage(g,obj,kind,selector))return
  if(motionMessage(g,obj,name,selector))return
  const nameRoles=classRoles(name),kindRoles=classRoles(kind)
  const isView=(nameRoles&ROLE_VIEW)!==0||uiClasses.view_class(name)||extraViewClasses.has(name)||(kindRoles&ROLE_VIEW)!==0||uiClasses.view_class(kind)||extraViewClasses.has(kind)
  const isGesture=(nameRoles&ROLE_GESTURE)!==0||(kindRoles&ROLE_GESTURE)!==0||uiClasses.gesture_class(name)||uiClasses.gesture_class(kind)
  if(!g.foundation.run('hosted_message',obj,name,selector,isView,isGesture))return false
}

const ANCHOR_ATTRS={
  leftAnchor:'left',leadingAnchor:'left',
  rightAnchor:'right',trailingAnchor:'right',
  topAnchor:'top',firstBaselineAnchor:'top',
  bottomAnchor:'bottom',lastBaselineAnchor:'bottom',
  centerXAnchor:'centerX',centerYAnchor:'centerY',
  widthAnchor:'width',heightAnchor:'height',
}
const ENUM_ATTRS={
  1:'left',2:'right',3:'top',4:'bottom',5:'left',6:'right',
  7:'width',8:'height',9:'centerX',10:'centerY',
  11:'bottom',12:'top',13:'left',14:'right',15:'top',16:'bottom',
  17:'left',18:'right',19:'centerX',20:'centerY',
}
const H_ATTRS=new Set(['left','right','centerX','width'])
const V_ATTRS=new Set(['top','bottom','centerY','height'])

function usesAutoLayout(rec) {
  return !!rec&&(rec.translatesAutoresizing===false||rec.translatesAutoresizingMaskIntoConstraints===false)
}

function resolveAnchorEndpoint(g,anchorPtr) {
  if(!anchorPtr)return null
  const anchorRec=g.objects?.get(anchorPtr)
  if(!anchorRec||anchorRec.name!=='NSLayoutAnchor'||!anchorRec.value)return null
  const attr=ANCHOR_ATTRS[anchorRec.value.selector]
  if(!attr)return null
  let owner=anchorRec.value.owner,guide=null
  const ownerRec=g.objects?.get(owner)
  if(ownerRec?.name==='UILayoutGuide'&&ownerRec.value?.owner) {
    guide=ownerRec.value.selector||'safeAreaLayoutGuide'
    owner=ownerRec.value.owner
  }
  return owner?{item:owner,attr,guide}:null
}

function parseConstraint(g,cPtr) {
  const rec=g.objects?.get(cPtr)
  if(!rec||rec.name!=='NSLayoutConstraint'||!rec.active||!rec.value)return null
  const v=rec.value
  let first,second=null
  if(v.first) {
    first=resolveAnchorEndpoint(g,v.first)
    if(!first)return null
    if(v.second) {
      second=resolveAnchorEndpoint(g,v.second)
      if(!second)return null
    }
  } else if(v.firstItem) {
    const a1=ENUM_ATTRS[v.firstAttribute]
    if(!a1)return null
    let item1=v.firstItem,guide1=null
    const r1=g.objects?.get(item1)
    if(r1?.name==='UILayoutGuide'&&r1.value?.owner) {
      guide1=r1.value.selector||'safeAreaLayoutGuide'
      item1=r1.value.owner
    }
    first={item:item1,attr:a1,guide:guide1}
    if(v.secondItem) {
      const a2=ENUM_ATTRS[v.secondAttribute]
      if(!a2)return null
      let item2=v.secondItem,guide2=null
      const r2=g.objects?.get(item2)
      if(r2?.name==='UILayoutGuide'&&r2.value?.owner) {
        guide2=r2.value.selector||'safeAreaLayoutGuide'
        item2=r2.value.owner
      }
      second={item:item2,attr:a2,guide:guide2}
    }
  } else {
    return null
  }
  const multiplier=typeof v.multiplier==='number'&&Number.isFinite(v.multiplier)?v.multiplier:1
  let constant=typeof v.constant==='number'&&Number.isFinite(v.constant)?v.constant:0
  if(typeof v.systemSpacingMultiplier==='number'&&Number.isFinite(v.systemSpacingMultiplier)) {
    constant=8*v.systemSpacingMultiplier
  }
  const relation=v.relation===1?1:v.relation===2?-1:0
  const priority=typeof v.priority==='number'&&Number.isFinite(v.priority)?v.priority:1000
  return {first,second,multiplier,constant,relation,priority}
}

function collectSubtree(g,root) {
  const order=[],seen=new Set()
  const stack=[root]
  while(stack.length&&order.length<4096) {
    const ptr=stack.pop()
    if(!ptr||seen.has(ptr))continue
    const rec=g.objects?.get(ptr)
    if(!rec)continue
    seen.add(ptr)
    order.push(ptr)
    const children=rec.children
    if(Array.isArray(children)) {
      for(let i=children.length-1;i>=0;i--)stack.push(children[i])
    }
  }
  return {order,seen}
}

function intrinsicSize(rec) {
  const kind=rec?.base||rec?.name||''
  if(kind==='UISwitch')return {w:51,h:31}
  if(kind==='UISlider')return {w:120,h:34}
  if(kind==='UIStepper')return {w:94,h:32}
  if(kind==='UIPageControl')return {w:Math.max(44,(rec.numberOfPages||1)*16),h:28}
  if(kind==='UITextField')return {w:160,h:34}
  if(kind==='UILabel'||kind==='UIButton') {
    const text=String(rec.text||rec.title||'')
    const fontSize=typeof rec.font?.size==='number'&&rec.font.size>0?rec.font.size:17
    const w=text?Math.ceil(text.length*fontSize*0.56)+(kind==='UIButton'?24:0):0
    const h=Math.ceil(fontSize*1.3)+(kind==='UIButton'?12:0)
    return {w,h}
  }
  return {w:0,h:0}
}

function rectAttr(rect,attr) {
  switch(attr) {
    case 'left': return rect.x
    case 'right': return rect.x+rect.width
    case 'centerX': return rect.x+rect.width/2
    case 'width': return rect.width
    case 'top': return rect.y
    case 'bottom': return rect.y+rect.height
    case 'centerY': return rect.y+rect.height/2
    case 'height': return rect.height
    default: return 0
  }
}

function solveAxis(state,origPos,origSize,intrinsicSizeVal) {
  let pos=origPos,size=origSize
  const {minEdge,maxEdge,center,extent,geMin,leMax,geExtent,leExtent}=state
  const hasMin=minEdge!==undefined,hasMax=maxEdge!==undefined,hasCenter=center!==undefined,hasExt=extent!==undefined
  if(hasMin&&hasMax) {
    pos=minEdge
    size=Math.max(0,maxEdge-minEdge)
  } else if(hasMin&&hasExt) {
    pos=minEdge
    size=Math.max(0,extent)
  } else if(hasMax&&hasExt) {
    size=Math.max(0,extent)
    pos=maxEdge-size
  } else if(hasCenter&&hasExt) {
    size=Math.max(0,extent)
    pos=center-size/2
  } else if(hasMin&&hasCenter) {
    pos=minEdge
    size=Math.max(0,2*(center-minEdge))
  } else if(hasMax&&hasCenter) {
    size=Math.max(0,2*(maxEdge-center))
    pos=maxEdge-size
  } else if(hasMin) {
    size=origSize>0?origSize:intrinsicSizeVal
    pos=minEdge
  } else if(hasMax) {
    size=origSize>0?origSize:intrinsicSizeVal
    pos=maxEdge-size
  } else if(hasCenter) {
    size=origSize>0?origSize:intrinsicSizeVal
    pos=center-size/2
  } else if(hasExt) {
    size=Math.max(0,extent)
  }
  if(geExtent!==undefined&&size<geExtent)size=geExtent
  if(leExtent!==undefined&&size>leExtent)size=Math.max(0,leExtent)
  if(geMin!==undefined&&pos<geMin)pos=geMin
  if(leMax!==undefined&&pos+size>leMax) {
    if(hasMin)size=Math.max(0,leMax-pos)
    else pos=leMax-size
  }
  if(!hasMin&&hasMax)pos=maxEdge-size
  else if(!hasMin&&!hasMax&&hasCenter)pos=center-size/2
  return {pos,size,resolved:hasMin||hasMax||hasCenter||hasExt||geExtent!==undefined||leExtent!==undefined||geMin!==undefined||leMax!==undefined}
}

export function solveAutoLayout(g,root) {
  if(!g||!root)return false
  const activeSet=g.activeConstraints
  const constraintIds=activeSet&&activeSet.size>0?[...activeSet]:[]
  if(!constraintIds.length&&g.objects) {
    for(const [ptr,rec] of g.objects) {
      if(rec?.name==='NSLayoutConstraint'&&rec.active)constraintIds.push(ptr)
    }
  }
  if(!constraintIds.length)return false
  // Climb to top-most view ancestor so sibling/safeArea constraints resolve coherently.
  let top=root
  for(let i=0;i<64;i++) {
    const p=g.objects?.get(top)?.parent
    if(!p||!g.objects?.has(p))break
    top=p
  }
  const {order,seen}=collectSubtree(g,top)
  if(!order.length)return false
  const parsed=[]
  for(const cPtr of constraintIds) {
    const c=parseConstraint(g,cPtr)
    if(!c)continue
    if(!seen.has(c.first.item)&&(c.second&&!seen.has(c.second.item)))continue
    parsed.push(c)
  }
  if(!parsed.length)return false
  parsed.sort((a,b)=>b.priority-a.priority)

  const disp=g.options?.display||{}
  const safeTop=Number.isFinite(disp.top)?disp.top:0
  const safeLeft=Number.isFinite(disp.left)?disp.left:0
  const safeBottom=Number.isFinite(disp.bottom)?disp.bottom:0
  const safeRight=Number.isFinite(disp.right)?disp.right:0
  const topFrame=g.objects.get(top)?.frame||{x:0,y:0,width:disp.width||393,height:disp.height||852}
  const screenSafe={
    x:safeLeft,y:safeTop,
    right:Math.max(safeLeft,(topFrame.width||disp.width||393)-safeRight),
    bottom:Math.max(safeTop,(topFrame.height||disp.height||852)-safeBottom),
  }

  const resolvedH=new Set(),resolvedV=new Set()
  for(const ptr of order) {
    const rec=g.objects.get(ptr)
    if(!usesAutoLayout(rec)) {
      resolvedH.add(ptr)
      resolvedV.add(ptr)
    }
  }
  let anyChanged=false
  const MAX_PASSES=4
  for(let pass=0;pass<MAX_PASSES;pass++) {
    // Recompute absolute rects in top-view space for every view in order.
    const absRects=new Map()
    for(const ptr of order) {
      const rec=g.objects.get(ptr)
      const f=rec.frame||{x:0,y:0,width:0,height:0}
      const parentAbs=rec.parent?absRects.get(rec.parent):null
      const x=(parentAbs?parentAbs.x:0)+(Number.isFinite(f.x)?f.x:0)
      const y=(parentAbs?parentAbs.y:0)+(Number.isFinite(f.y)?f.y:0)
      const w=Number.isFinite(f.width)?f.width:0
      const h=Number.isFinite(f.height)?f.height:0
      absRects.set(ptr,{x,y,width:w,height:h})
    }
    const endpointRectInParent=(endpoint,parentPtr)=>{
      const abs=absRects.get(endpoint.item)
      if(!abs)return null
      let rx=abs.x,ry=abs.y,rw=abs.width,rh=abs.height
      if(endpoint.guide==='safeAreaLayoutGuide') {
        const x1=Math.max(rx,screenSafe.x),y1=Math.max(ry,screenSafe.y)
        const x2=Math.min(rx+rw,screenSafe.right),y2=Math.min(ry+rh,screenSafe.bottom)
        rx=x1;ry=y1;rw=Math.max(0,x2-x1);rh=Math.max(0,y2-y1)
      }
      const pAbs=parentPtr?absRects.get(parentPtr):null
      return {x:rx-(pAbs?pAbs.x:0),y:ry-(pAbs?pAbs.y:0),width:rw,height:rh}
    }
    let passChanged=false
    for(const ptr of order) {
      const rec=g.objects.get(ptr)
      if(!usesAutoLayout(rec))continue
      const parentPtr=rec.parent||0
      const hState={},vState={}
      const applyEquation=(targetAttr,value,rel)=>{
        const isH=H_ATTRS.has(targetAttr)
        const st=isH?hState:vState
        const norm=targetAttr==='left'||targetAttr==='top'?'min'
          :targetAttr==='right'||targetAttr==='bottom'?'max'
          :targetAttr==='centerX'||targetAttr==='centerY'?'center':'extent'
        if(rel===0) {
          if(norm==='min'&&st.minEdge===undefined)st.minEdge=value
          else if(norm==='max'&&st.maxEdge===undefined)st.maxEdge=value
          else if(norm==='center'&&st.center===undefined)st.center=value
          else if(norm==='extent'&&st.extent===undefined)st.extent=value
        } else if(rel>0) {
          if(norm==='min')st.geMin=st.geMin===undefined?value:Math.max(st.geMin,value)
          else if(norm==='extent')st.geExtent=st.geExtent===undefined?value:Math.max(st.geExtent,value)
        } else {
          if(norm==='max')st.leMax=st.leMax===undefined?value:Math.min(st.leMax,value)
          else if(norm==='extent')st.leExtent=st.leExtent===undefined?value:Math.min(st.leExtent,value)
        }
      }
      for(const c of parsed) {
        if(c.first.item===ptr) {
          if(!c.second) {
            applyEquation(c.first.attr,c.constant,c.relation)
          } else {
            const refItem=c.second.item,refIsH=H_ATTRS.has(c.second.attr)
            const refReady=refItem===ptr
              ?(refIsH?resolvedH.has(ptr):resolvedV.has(ptr))
              :(refIsH?resolvedH.has(refItem):resolvedV.has(refItem))
            if(refReady||pass>=2) {
              const refRect=endpointRectInParent(c.second,parentPtr)
              if(refRect) {
                const refVal=rectAttr(refRect,c.second.attr)
                applyEquation(c.first.attr,refVal*c.multiplier+c.constant,c.relation)
              }
            }
          }
        } else if(c.second&&c.second.item===ptr&&Math.abs(c.multiplier)>1e-9) {
          const refItem=c.first.item,refIsH=H_ATTRS.has(c.first.attr)
          // Never reverse a child/descendant constraint back onto its ancestor.
          let isDescendant=false,cur=g.objects.get(refItem)?.parent||0
          for(let hop=0;hop<64&&cur;hop++) {
            if(cur===ptr){isDescendant=true;break}
            cur=g.objects.get(cur)?.parent||0
          }
          const refReady=!isDescendant&&(refIsH?resolvedH.has(refItem):resolvedV.has(refItem))
          if(refReady) {
            const refRect=endpointRectInParent(c.first,parentPtr)
            if(refRect) {
              const refVal=rectAttr(refRect,c.first.attr)
              const val=(refVal-c.constant)/c.multiplier
              let rel=-c.relation
              if(c.multiplier<0)rel=-rel
              applyEquation(c.second.attr,val,rel)
            }
          }
        }
      }
      const cur=rec.frame||{x:0,y:0,width:0,height:0}
      const intr=intrinsicSize(rec)
      const hSol=solveAxis(hState,cur.x||0,cur.width||0,intr.w)
      const vSol=solveAxis(vState,cur.y||0,cur.height||0,intr.h)
      if(hSol.resolved)resolvedH.add(ptr)
      if(vSol.resolved)resolvedV.add(ptr)
      const nx=hSol.pos,ny=vSol.pos,nw=hSol.size,nh=vSol.size
      if(!rec.frame||Math.abs(nx-(cur.x||0))>1e-4||Math.abs(ny-(cur.y||0))>1e-4||
          Math.abs(nw-(cur.width||0))>1e-4||Math.abs(nh-(cur.height||0))>1e-4) {
        rec.frame={x:nx,y:ny,width:nw,height:nh}
        const pAbs=parentPtr?absRects.get(parentPtr):null
        absRects.set(ptr,{x:(pAbs?pAbs.x:0)+nx,y:(pAbs?pAbs.y:0)+ny,width:nw,height:nh})
        passChanged=true
        anyChanged=true
      }
    }
    if(!passChanged)break
  }
  return anyChanged
}

// Only the live UIKit traversal knows which SKViews are mounted and their
// absolute positions. The framework emitter supplies parent-local bounds.
export function presentSprites(g) {
  if(!g.uiKit?.sprites?.size)return
  for(const {view,surface} of g.uiKit.sprites.values()) {
    const frame=g.objects.get(view)?.frame
    const dx=surface.bounds.x-(frame?.x||0),dy=surface.bounds.y-(frame?.y||0)
    surface.children=emitSpriteKitScene(g,view)
    for(const child of surface.children) {
      delete child.node
      child.bounds.x+=dx
      child.bounds.y+=dy
      child.opacity*=surface.opacity
    }
  }
}
