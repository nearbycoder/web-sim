import makeUI from '../wasm/foundation-ui.mjs'

export const uiClasses=makeUI()

const extraViewClasses=new Set([
  'UISwitch','UISlider','UISegmentedControl','UIActivityIndicatorView','UIProgressView',
  'UITableView','UITableViewCell','UINavigationBar','UITabBar','UIWindow',
])
const extraHostedReceivers=new Set([
  ...extraViewClasses,
  'UIViewController','UINavigationController','UITabBarController',
  'UINavigationItem','UITabBarItem','UIScreen','NSIndexPath','NSArray','NSMutableArray',
  'CAGradientLayer','CAShapeLayer','CATextLayer',
  'UIImpactFeedbackGenerator','UINotificationFeedbackGenerator','UISelectionFeedbackGenerator','UIFeedbackGenerator',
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
export function hostedMessage(g,obj,selector) {
  const name=g.objName(obj)
  if(!g.foundation.run('hosted_message',obj,name,selector,uiClasses.view_class(name)||extraViewClasses.has(name),uiClasses.gesture_class(name)))return false
}
