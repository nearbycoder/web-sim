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

export const uiClasses=makeUI()

const extraViewClasses=new Set([
  'UISwitch','UISlider','UISegmentedControl','UIActivityIndicatorView','UIProgressView',
  'UITableView','UITableViewCell','UINavigationBar','UITabBar','UIWindow',
  'SKView','WKWebView','PKCanvasView',
])
const extraHostedReceivers=new Set([
  ...extraViewClasses,
  'PKDrawing','PKToolPicker',
  'UIViewController','UINavigationController','UITabBarController',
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
      return uiClasses.view_class(name)||extraViewClasses.has(name)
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
  }
}

export function registerHostedView(g,cls) {
  return g.foundation.run('register_view',cls,g.image.base,g.image.image.length)
}
export function hostedReceiver(name) {return uiClasses.hosted_receiver(name)||extraHostedReceivers.has(name)}
// A custom scene's class object is an address in the app, and a named
// node's Objective-C class can differ from its SpriteKit name. Let the
// framework resolve those receivers using the same class map as UIKit.
export function motionMessage(g,obj,name,selector) {
  const record=g.objects.get(obj),base=record?.base||name
  if(record?.skKind||spriteKitHostNames.has(base)||base==='UITouch'||record?.isSKTouchSet||
      (g.uiKit?.classes??g.hostedClasses)?.has(obj)) {
    if(spriteKitMessage(g,obj,selector))return true
  }
  if((animationHostNames.has(base)||base==='CALayer'||base==='CAGradientLayer'||base==='CAShapeLayer'||base==='CATextLayer')&&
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
  if((kind==='PKCanvasView'||kind==='PKToolPicker'||kind==='PKDrawing')&&pencilKitMessage(g,obj,kind,selector))return
  if(motionMessage(g,obj,name,selector))return
  if(!g.foundation.run('hosted_message',obj,name,selector,uiClasses.view_class(name)||extraViewClasses.has(name),uiClasses.gesture_class(name)))return false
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
