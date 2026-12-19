import { Foundation } from './foundation.mjs'
import { createGradient,linearGradient } from './graphics.mjs'
import { imageFromData,imageRepresentation,imageThumbnail } from './image-codecs.mjs'
import { hostedMessage,hostedReceiver,registerHostedView } from './hosted.mjs'
import { recordScope } from './oil.mjs'
import makeUIKit from '../wasm/uiview.mjs'

const utf16=new TextDecoder('utf-16le')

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
    send_action(target,control,i,id) {
      const selector=get(i)
      if(!ui.perform(target,control,id,selector))throw new Error('Missing control action '+selector)
    },
    emit_node:i=>g.options.element?.(get(i),g),
    put_double:(i,n)=>g.double(i,get(n)),
    real_at:i=>pin(reals[i]),
    format_string:p=>ui.format(object(p).value),
    argument_word:index=>g.word(g.x('SP')+index*8),
    format_number:(slot,negative)=>pin((negative?'-':'')+ui.cells[slot]),
    hosted_receiver:p=>hostedReceiver(g.objName(p)),
    hosted_message:(p,s)=>hostedMessage(g,p,s)!==false,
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
    if(!(this.uiKit||this.hostedClasses?.size))return super.message(superclass)
    const input=this.x(0),obj=superclass?this.ptr(input):input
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
