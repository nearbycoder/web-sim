import { Foundation } from './foundation.mjs'
import { createGradient,linearGradient } from './graphics.mjs'
import { imageFromData,imageRepresentation,imageThumbnail } from './image-codecs.mjs'
import { hostedMessage,hostedReceiver,registerHostedView } from './hosted.mjs'
import { hex } from './image.mjs'

const utf16 = new TextDecoder('utf-16le')
const tapEvents = (1 << 6) | (1 << 13) // touchUpInside and primaryActionTriggered
const colors = {
  systemBackgroundColor:['#ffffff','#000000'], labelColor:['#000000','#ffffff'],
  secondaryLabelColor:['#68686e','#ababaf'], systemBlueColor:['#007aff','#0a84ff'],
  systemGrayColor:['#8e8e93'], grayColor:['#808080'], darkGrayColor:['#555555'], lightGrayColor:['#aaaaaa'],
  blueColor:['#0000ff'], redColor:['#ff0000'], greenColor:['#00ff00'], yellowColor:['#ffff00'],
  cyanColor:['#00ffff'], magentaColor:['#ff00ff'], orangeColor:['#ff8000'], purpleColor:['#800080'],
  whiteColor:['#ffffff'], blackColor:['#000000'], clearColor:['transparent'],
}
const zero = {x:0,y:0,width:0,height:0}

// UIKit applications enter through UIApplicationMain. Their Objective-C
// methods, including target/action handlers and layout, run in the ARM64 CPU.
// Only the framework side of each message is represented by host objects.
export class UIKit extends Foundation {
  constructor(...args) {
    super(...args)
    const mask=this.symbols.get('_swift_isaMask')
    if(mask)this.put(mask,0x0000fffffffffff8n)
  }
  uiClassInfo(cls) {
    // class_t.data is a tagged pointer to class_ro_t in an unregistered image.
    const data=this.ptr(cls+32), ro=data-data%8
    if(!ro)throw new Error('Missing Objective-C class metadata')
    return {name:this.string(this.ptr(ro+24)),size:this.u32(ro+8),parent:this.ptr(cls+8),methods:new Map()}
  }
  uiLiteral(addr) {
    if(this.objects.has(addr))return this.objects.get(addr).value
    const section=this.image.sections.get('__cfstring')
    if(!section || addr<section.addr || addr+32>section.addr+section.size || (addr-section.addr)%32)return
    const bytes=this.ptr(addr+16),length=this.ptr(addr+24)
    if(length>1048576)throw new Error('Oversized Objective-C string')
    const value=(this.u32(addr+8)&16)?utf16.decode(this.read(bytes,length*2)):this.string(bytes,length)
    this.objects.set(addr,{name:'NSString',value})
    return value
  }
  uiAlloc(cls,init=false) {
    const classes=this.uiKit?.classes||this.hostedClasses
    const info=classes?.get(cls)
    if(!info)return this.object(this.objName(cls),undefined,cls)
    // Guest ivars can start immediately after isa. They must not contain a
    // synthetic Swift reference count or be truncated to a host object size.
    const obj=this.alloc(Math.max(8,info.size))
    this.put(obj,cls)
    let parent=info.parent
    for(let i=0;classes.has(parent);i++) {
      if(i>=64)throw new Error('Invalid Objective-C class hierarchy')
      parent=classes.get(parent).parent
    }
    this.objects.set(obj,{name:info.name,cls,base:this.objName(parent),hosted:!this.uiKit})
    return init?this.uiCall(obj,'init')??obj:obj
  }
  uiMethod(obj,selector,start) {
    const classes=this.uiKit?.classes||this.hostedClasses
    let cls=start??this.objects.get(obj)?.cls
    if(cls===undefined && classes.has(obj))cls=this.ptr(obj)
    for(let i=0;classes.has(cls);i++) {
      if(i>=64)throw new Error('Invalid Objective-C class hierarchy')
      const {methods,parent}=classes.get(cls)
      if(!methods.has(selector))methods.set(selector,this.method(cls,selector))
      const method=methods.get(selector)
      if(method)return method
      cls=parent
    }
  }
  uiCall(obj,selector,...args) {
    const method=this.uiMethod(obj,selector)
    if(!method)return
    const regs={0:obj,1:method.sel}
    args.forEach((value,index)=>regs[index+2]=value)
    return Number(this.call(method.imp,regs)[0])
  }
  uiMain() {
    const principalName=this.uiLiteral(this.x(2)),name=this.uiLiteral(this.x(3))
    const classes=new Map(),named=new Map()
    this.uiKit={classes,named,nextAction:1}
    const list=this.image.sections.get('__objc_classlist')
    if(!list || list.size%8 || list.size>8*16384)throw new Error('Unsupported Objective-C class list')
    for(let i=0;i<list.size;i+=8) {
      const cls=this.ptr(list.addr+i),meta=this.ptr(cls),info=this.uiClassInfo(cls)
      classes.set(cls,info)
      classes.set(meta,this.uiClassInfo(meta))
      named.set(info.name,cls)
    }
    const cls=named.get(name)
    if(!cls)throw new Error('UIApplicationMain needs a programmatic application delegate')
    this.actions=new Map()
    this.windows=[]
    this.tree=[]
    this.colors=[]
    this.info('app.main',{type:name,framework:'UIKit'})
    const principal=named.get(principalName)
    const app=principal?this.uiAlloc(principal,true):this.sharedObject('UIApplication')
    this.shared.set('UIApplication',app)
    const delegate=this.uiAlloc(cls,true)
    this.app={type:name,meta:cls,instance:delegate}
    this.objects.get(app).delegate=delegate
    this.uiCall(delegate,'application:willFinishLaunchingWithOptions:',app,0)
    if(this.uiCall(delegate,'application:didFinishLaunchingWithOptions:',app,0)===undefined)
      this.uiCall(delegate,'applicationDidFinishLaunching:',app)
    this.info('app.init',{type:name})
    this.refreshUIKit()
    this.uiCall(delegate,'applicationDidBecomeActive:',app)
    return this.ret(0)
  }
  uiScreen() {
    const {width=393,height=852}=this.options.display||{}
    return {x:0,y:0,width,height}
  }
  uiView(controller) {
    const record=this.objects.get(controller)
    if(!record.loaded) {
      record.loaded=true
      if(!record.view)this.uiCall(controller,'loadView')
      record.view||=this.object('UIView')
      this.objects.get(record.view).frame=this.uiScreen()
      this.uiCall(controller,'viewDidLoad')
    }
    return record.view
  }
  uiRemove(obj) {
    const record=this.objects.get(obj),parent=this.objects.get(record.parent)
    if(parent)parent.children=parent.children.filter(child=>child!==obj)
    record.parent=0
  }
  uiTap(control,id) {
    const record=this.objects.get(control)
    for(const event of record.targets||[]) {
      if(!(event.events&tapEvents))continue
      const target=event.target||this.uiKit.controller
      const method=this.uiMethod(target,event.selector)
      if(!method)throw new Error('Missing control action '+event.selector)
      this.info('action',{id,callback:hex(method.imp)})
      this.call(method.imp,{0:target,1:method.sel,2:control,3:0})
    }
  }
  activateUIKit(id) {
    const control=this.actions.get(id)
    if(!control)throw new Error('The selected control is no longer visible')
    this.begin()
    this.uiTap(control,id)
    this.dirty=true
    if(this.advance)this.advance()
    else this.refreshUIKit()
  }
  refreshUIKit() {
    const win=this.objects.get(this.uiKit.window)
    const controller=win?.controller
    if(!controller)throw new Error('No supported UIKit window and root view controller were presented')
    const first=this.uiKit.controller!==controller
    this.uiKit.controller=controller
    win.frame=this.uiScreen()
    const root=this.uiView(controller),view=this.objects.get(root)
    view.frame=win.frame
    if(first)this.uiCall(controller,'viewWillAppear:',0)
    this.uiCall(controller,'viewWillLayoutSubviews')
    this.uiCall(root,'layoutSubviews')
    this.uiCall(controller,'viewDidLayoutSubviews')
    if(first)this.uiCall(controller,'viewDidAppear:',0)
    this.actions.clear()
    const page={type:this.objName(controller),framework:'UIKit',background:view.background,elements:[]}
    this.uiCollect(root,page,0,0,true,0)
    this.tree=[page]
    this.dirty=false
  }
  uiCollect(obj,page,x,y,interactive,depth) {
    if(depth>128 || page.elements.length>=4096)throw new Error('UIKit hierarchy exceeds the view limit')
    const view=this.objects.get(obj)
    if(view.hidden)return
    const frame=view.frame||zero
    x+=frame.x
    y+=frame.y
    interactive=interactive && !view.disabled && !view.ignoresTouches
    const type=view.base||view.name
    if(type==='UIButton' || type==='UILabel') {
      const title=this.objects.get(view.titleLabel)
      const font=title?.font||view.font
      const node={kind:'text',bounds:{...frame,x,y},align:view.align||'left',
        color:view.color,background:view.background,radius:this.objects.get(view.layer)?.radius,
        font,identifier:view.identifier,accessibility:view.accessibility}
      if(type==='UILabel')node.text=view.text||''
      else {
        node.kind='button'
        node.align='center'
        node.disabled=!!view.disabled
        node.children=[{kind:'text',text:view.title||'',font,color:view.color}]
        if(view.background)node.style='Prominent'
        if(interactive && view.targets?.some(t=>t.events&tapEvents)) {
          node.action=view.action??=this.uiKit.nextAction++
          this.actions.set(node.action,obj)
        }
      }
      page.elements.push(node)
      this.options.element?.(node,this)
    }
    for(const child of view.children||[])this.uiCollect(child,page,x,y,interactive,depth+1)
  }
  // On Apple ARM64 the variadic arguments, including the first one, are
  // passed on the stack. Keep unsupported conversions explicit.
  uiFormat(format) {
    let cursor=this.x('SP')
    return format.replace(/%(?:(ll?|z))?([\s\S]|$)/g,(spec,width,kind)=>{
      if(spec==='%%')return '%'
      const word=this.word(cursor)
      cursor+=8
      if(kind==='@')return this.uiLiteral(Number(word))??'(null)'
      if(kind==='d' || kind==='i')return String(BigInt.asIntN(width?64:32,word))
      if(kind==='u')return String(BigInt.asUintN(width?64:32,word))
      throw new Error('Unsupported NSString format '+spec)
    })
  }
  message(superclass=false) {
    if(!(this.uiKit||this.hostedClasses?.size)||!this.x(0))return super.message(superclass)
    const obj=superclass?this.ptr(this.x(0)):this.x(0)
    const selector=this.string(this.x(1))
    if(!this.uiKit&&!this.objects.get(obj)?.hosted) {
      const name=this.objName(obj)
      if(!hostedReceiver(name)&&!(name==='UIColor'&&Object.hasOwn(colors,selector)))
        return super.message(superclass)
    }
    const start=superclass?this.ptr(this.ptr(this.x(0)+8)+8):undefined
    const method=this.uiMethod(obj,selector,start)
    if(method) {
      // Tail-dispatch into the original implementation, preserving all ABI
      // arguments, including vector registers, stack values and indirect results.
      this.reg(0,obj)
      this.continuation=method.imp
    } else {
      this.uiLiteral(obj)
      this.uiLiteral(this.x(2))
      this.uiLiteral(this.x(3))
      if(this.uiMessage(obj,selector)===false)return super.message(superclass)
    }
    const key=(this.uiKit?.classes.get(obj)?.name||this.objName(obj))+'.'+selector
    this.objcCalls.add(key)
    this.options.objc?.(key,this)
  }
  uiMessage(obj,selector) {
    const record=this.objects.get(obj),arg=this.x(2),value=this.objects.get(arg)?.value
    const {top=0,left=0,bottom=0,right=0,scale=1}=this.options.display||{}
    if(Object.hasOwn(colors,selector)) {
      const palette=colors[selector]
      return this.ret(this.sharedObject('UIColor.'+selector,palette[+!!this.options.dark]||palette[0]))
    }
    switch(selector) {
      case 'alloc':case 'new':return this.ret(this.uiAlloc(obj,selector==='new'))
      case 'stringWithFormat:':return this.ret(this.object('NSString',this.uiFormat(value)))
      case 'delegate':return this.ret(record.delegate||0)
      case 'keyWindow':return this.ret(this.uiKit.window||0)
      case 'setRootViewController:':record.controller=arg;return
      case 'rootViewController':return this.ret(record.controller||0)
      case 'makeKeyAndVisible':
        this.uiKit.window=obj
        this.windows=[{id:'main',instance:obj}]
        return
      case 'view':return this.ret(this.uiView(obj))
      case 'setView:':record.view=arg;return
      case 'viewDidLoad':case 'viewWillAppear:':case 'viewDidAppear:':
      case 'viewWillLayoutSubviews':case 'viewDidLayoutSubviews':case 'layoutSubviews':return
      case 'setNeedsLayout':this.dirty=true;return
      case 'bounds':case 'frame':{
        const frame=record.name==='UIScreen'?this.uiScreen():record.frame||zero
        this.double(0,selector==='bounds'?0:frame.x)
        this.double(1,selector==='bounds'?0:frame.y)
        this.double(2,frame.width)
        this.double(3,frame.height)
        return
      }
      case 'safeAreaInsets':
        ;[top,left,bottom,right].forEach((n,i)=>this.double(i,n))
        return
      case 'scale':return this.double(0,scale)
      case 'initWithFrame:':case 'setFrame:':{
        const [x,y,width,height]=[0,1,2,3].map(i=>this.double(i))
        if(![x,y,width,height].every(Number.isFinite))throw new Error('Invalid UIKit frame')
        record.frame={x,y,width,height}
        return this.ret(obj)
      }
      case 'addSubview:':{
        const child=this.objects.get(arg)
        if(!child || arg===obj)throw new Error('Invalid UIKit subview')
        this.uiRemove(arg)
        record.children??=[]
        record.children.push(arg)
        child.parent=obj
        return
      }
      case 'removeFromSuperview':return this.uiRemove(obj)
      case 'superview':return this.ret(record.parent||0)
      case 'setHidden:':record.hidden=!!arg;return
      case 'setEnabled:':record.disabled=!arg;return
      case 'setUserInteractionEnabled:':record.ignoresTouches=!arg;return
      case 'layer':return this.ret(record.layer??=this.object('CALayer'))
      case 'setCornerRadius:':record.radius=this.double(0);return
      case 'setAccessibilityLabel:':record.accessibility=value;return
      case 'setAccessibilityIdentifier:':record.identifier=value;return
      case 'setBackgroundColor:':record.background=value;return
      case 'setTextColor:':record.color=value;return
      case 'setTextAlignment:':record.align=['left','center','right'][arg];return
      case 'setText:':record.text=value;record.textRef=arg;return
      case 'text':return this.ret(record.textRef||0)
      case 'setFont:':record.font=value;return
      case 'systemFontOfSize:':case 'boldSystemFontOfSize:':
        return this.ret(this.object('UIFont',{family:selector.startsWith('bold')?'Inter-Bold':'Inter',size:this.double(0)}))
      case 'buttonWithType:':return this.ret(this.uiAlloc(obj))
      case 'titleLabel':return this.ret(record.titleLabel??=this.object('UILabel'))
      case 'setTitle:forState:':if(!this.x(3))record.title=value;return
      case 'setTitleColor:forState:':if(!this.x(3))record.color=value;return
      case 'addTarget:action:forControlEvents:':
        record.targets??=[]
        record.targets.push({target:arg,selector:this.string(this.x(3)),events:this.x(4)})
        return
      default:return hostedMessage(this,obj,selector)
    }
  }
  dispatch(name) {
    switch(name) {
      case '_pow':return this.double(0,Math.pow(this.double(0),this.double(1)))
      case '_CTLineCreateWithAttributedString':return this.ret(this.object('CTLine',this.property(this.x(0))))
      case '_CTFontGetAscent':case '_CTFontGetDescent':case '_CTFontGetLeading':{
        // Use the nominal em square until a matching CoreText font is available.
        const points=this.property(this.x(0))?.size??17
        return this.double(0,points*(name.endsWith('Ascent')?0.8:name.endsWith('Descent')?0.2:0))
      }
      case '_CGColorSpaceCreateDeviceRGB':return this.ret(this.sharedObject('CGColorSpace','DeviceRGB'))
      case '_CGGradientCreateWithColors':return createGradient(this)
      case '_CGContextDrawLinearGradient':return linearGradient(this)
      case '_CGImageSourceCreateWithData':{
        const image=imageFromData(this.property(this.x(0)))
        return this.ret(image?this.object('CGImageSource',image):0)
      }
      case '_CGImageSourceCreateThumbnailAtIndex':{
        if(this.x(1))return this.ret(0)
        const options=this.property(this.x(2))
        const thumbnail=imageThumbnail(this.property(this.x(0)),options?.kCGImageSourceThumbnailMaxPixelSize)
        return this.ret(thumbnail?this.object('CGImage',thumbnail):0)
      }
      case '_CGImageGetAlphaInfo':{
        const image=this.property(this.x(0))
        return this.ret([4,6].includes(image?.png?.[25])?1:0)
      }
      case '_CGImageGetWidth':return this.ret(this.property(this.x(0))?.width||0)
      case '_CGImageGetHeight':return this.ret(this.property(this.x(0))?.height||0)
      case '_UIImagePNGRepresentation':case '_UIImageJPEGRepresentation':{
        const image=this.objects.get(this.x(0))?.value,png=name==='_UIImagePNGRepresentation'
        const data=png&&image?.png?image.png:imageRepresentation(image,png,this.double(0))
        return this.ret(data?this.object('NSData',data):0)
      }
      case '_CGRectGetMinX':case '_CGRectGetMaxX':case '_CGRectGetMidX':case '_CGRectGetWidth':
      case '_CGRectGetMinY':case '_CGRectGetMaxY':case '_CGRectGetMidY':case '_CGRectGetHeight':{
        const dim=name.endsWith('Y')||name.endsWith('Height')?1:0
        const start=this.double(dim),length=this.double(dim+2),end=start+length
        return this.double(0,name.includes('Min')?Math.min(start,end):name.includes('Max')?Math.max(start,end):
          name.includes('Mid')?start+length/2:Math.abs(length))
      }
      case '_UIApplicationMain':return this.uiMain()
      case '_NSStringFromClass':{
        const cls=this.x(0)
        if(!cls)return this.ret(0)
        const type=this.names.has(cls)?this.objName(cls):this.uiClassInfo(cls).name
        return this.ret(this.object('NSString',type))
      }
      case '_objc_autoreleasePoolPush':return this.ret(0)
      case '_objc_autoreleasePoolPop':return
      case '_objc_alloc':case '_objc_allocWithZone':case '_objc_alloc_init':
        if(this.uiKit||registerHostedView(this,this.x(0)))return this.ret(this.uiAlloc(this.x(0),name==='_objc_alloc_init'))
        break
      case '_objc_getClass':case '_objc_lookUpClass':{
        const cls=this.uiKit?.named.get(this.string(this.x(0)))
        if(cls)return this.ret(cls)
        break
      }
    }
    return super.dispatch(name)
  }
}
