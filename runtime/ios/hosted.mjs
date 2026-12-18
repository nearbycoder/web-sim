// SwiftUI apps can instantiate UIKit subclasses without UIApplicationMain.
// Register only actual view classes from the guest's Objective-C class list.
// Other Objective-C objects continue through Foundation's ordinary bridge.
const nativeView=/^UI(?:View|ScrollView|StackView|InputView|TextView|ImageView|Control|Button|Label|TextField|VisualEffectView)$/
const gesture=/^UI(?:Tap|LongPress|Pan|Pinch|Swipe)GestureRecognizer$/
const helper=/^(?:CADisplayLink|CALayer|NSRunLoop|NSLayoutAnchor|NSLayoutConstraint|UILayoutGuide|UITextInputAssistantItem)$/

export function registerHostedView(g,cls) {
  if(cls<g.image.base||cls>=g.image.base+g.image.image.length)return false
  if(!g.viewCandidates) {
    const list=g.image.sections.get('__objc_classlist')
    g.viewCandidates=new Set()
    g.hostedClasses=new Map()
    if(!list||list.size%8||list.size>8*16384)return false
    for(let i=0;i<list.size;i+=8)g.viewCandidates.add(g.ptr(list.addr+i))
  }
  if(g.hostedClasses.has(cls))return true
  const chain=new Map()
  let parent=cls
  while(g.viewCandidates.has(parent)) {
    if(chain.has(parent)||chain.size>=64)throw new Error('Invalid hosted class hierarchy')
    const info=g.uiClassInfo(parent)
    if(info.size>1048576)throw new Error('Invalid UIKit instance size')
    chain.set(parent,info)
    parent=info.parent
  }
  if(!chain.size||!nativeView.test(g.objName(parent)))return false
  for(const [address,info] of chain) {
    info.name=g.objName(address)
    g.hostedClasses.set(address,info)
  }
  return true
}

export function hostedReceiver(name) {
  return nativeView.test(name)||gesture.test(name)||helper.test(name)
}

// Store UIKit's registration state in the guest. No target, selector or
// display link may schedule a callback in the host browser on its own.
export function hostedMessage(g,obj,selector) {
  const record=g.objects.get(obj),name=record?.name||g.objName(obj),arg=g.x(2)
  if(name==='NSRunLoop'&&(selector==='mainRunLoop'||selector==='currentRunLoop'))
    return g.ret(g.sharedObject('NSRunLoop'))
  if(name==='CADisplayLink') {
    if(selector==='displayLinkWithTarget:selector:')
      return g.ret(g.object(name,{target:arg,selector:g.x(3)}))
    const link=record?.value
    if(!link)return false
    switch(selector) {
      case 'addToRunLoop:forMode:':link.runLoop=arg;link.mode=g.x(3);return
      case 'setPaused:':link.paused=!!arg;return
      case 'isPaused':return g.ret(+!!link.paused)
      case 'invalidate':link.target=link.runLoop=0;return
    }
  }
  if(name==='NSLayoutConstraint'&&selector==='activateConstraints:') {
    const items=g.property(arg)
    if(!Array.isArray(items))return false
    for(const item of items) {
      const constraint=g.objects.get(item)
      if(constraint?.name==='NSLayoutConstraint')constraint.active=true
    }
    return
  }
  if(!record)return false
  if(gesture.test(name)) {
    switch(selector) {
      case 'initWithTarget:action:':record.target=arg;record.selector=g.x(3);return g.ret(obj)
      case 'setMinimumPressDuration:':record.duration=g.double(0);return
      case 'setNumberOfTapsRequired:':record.taps=arg;return
      case 'setNumberOfTouchesRequired:':record.touches=arg;return
      case 'requireGestureRecognizerToFail:':(record.requireFailure??=new Set()).add(arg);return
    }
  }
  if(name==='CALayer') {
    switch(selector) {
      case 'addSublayer:':(record.layers??=new Set()).add(arg);return
      case 'setOpaque:':record.opaque=!!arg;return
      case 'setOpacity:':record.opacity=new Float32Array(new Uint32Array([g.x('S0')]).buffer)[0];return
      case 'setMasksToBounds:':record.masksToBounds=!!arg;return
      case 'removeAllAnimations':record.animations?.clear();return
    }
  }
  if(name==='NSLayoutAnchor') {
    if(selector==='constraintEqualToAnchor:'||selector==='constraintEqualToConstant:')
      return g.ret(g.object('NSLayoutConstraint',{first:obj,second:selector.endsWith('Anchor:')?arg:0,
        constant:selector.endsWith('Constant:')?g.double(0):0}))
  }
  if(name==='NSLayoutConstraint'&&selector==='setActive:'){record.active=!!arg;return}
  if(name==='UITextInputAssistantItem') {
    if(selector==='setLeadingBarButtonGroups:'){record.leading=arg;return}
    if(selector==='setTrailingBarButtonGroups:'){record.trailing=arg;return}
  }
  if(!record.hosted&&name!=='UILayoutGuide'&&!nativeView.test(name))return false
  if(/^(?:width|height|top|bottom|leading|trailing|left|right|centerX|centerY)Anchor$/.test(selector))
    return g.ret((record.anchors??={})[selector]??=g.object('NSLayoutAnchor',{owner:obj,selector}))
  switch(selector) {
    case 'initWithFrame:inputViewStyle:':record.inputStyle=arg;return g.uiMessage(obj,'initWithFrame:')
    case 'frameLayoutGuide':case 'contentLayoutGuide':case 'safeAreaLayoutGuide':
      return g.ret(record[selector]??=g.object('UILayoutGuide',{owner:obj,selector}))
    case 'traitCollection':return g.ret(g.sharedObject('UITraitCollection'))
    case 'window':return g.ret(g.uiKit?.window||0)
    case 'isHidden':return g.ret(+!!record.hidden)
    case 'isFirstResponder':return g.ret(+(g.firstResponder===obj))
    case 'setShowsHorizontalScrollIndicator:':record.horizontalIndicator=!!arg;return
    case 'setShowsVerticalScrollIndicator:':record.verticalIndicator=!!arg;return
    case 'setIndicatorStyle:':record.indicatorStyle=arg;return
    case 'setContentSize:':record.contentSize={width:g.double(0),height:g.double(1)};return
    case 'setContentOffset:':record.contentOffset={x:g.double(0),y:g.double(1)};return
    case 'setAllowsSelfSizing:':record.selfSizing=!!arg;return
    case 'setTranslatesAutoresizingMaskIntoConstraints:':record.translatesAutoresizing=!!arg;return
    case 'inputAssistantItem':return g.ret(record.inputAssistantItem??=g.object('UITextInputAssistantItem'))
    case 'addGestureRecognizer:':(record.gestures??=new Set()).add(arg);return
    case 'setNeedsDisplay':case 'setNeedsDisplayInRect:':record.needsDisplay=true;return
    case 'sizeToFit':case 'layoutIfNeeded':record.needsLayout=false;return
  }
  return false
}
