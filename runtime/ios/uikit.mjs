import { Foundation } from './foundation.mjs'
import { createGradient,graphicsDispatch,linearGradient,renderPNG,renderRGBA } from './graphics.mjs'
import { imageFromData,imageRepresentation,imageThumbnail } from './image-codecs.mjs'
import { hostedMessage,hostedReceiver,registerHostedView,solveAutoLayout } from './hosted.mjs'
import { recordUIViewAnimation,retainBlock } from './animation.mjs'
import { pencilKitImport } from './pencilkit.mjs'
import { photosUIMessage,presentPhotosPicker } from './photosui.mjs'
import { doubleBits,recordScope } from './oil.mjs'
import { calendarInput,calendarWallValue } from './calendar.mjs'
import { assetRules } from '../assets.mjs'
import makeUIKit from '../wasm/uiview.mjs'
import makeIosRuntimeHelpers from '../wasm/ios-runtime-helpers.mjs'

// Pure color/font/geometry/selector rules compiled from blood/ios-runtime-helpers.
const iosHelpers=makeIosRuntimeHelpers({})
const colorParseCache=new Map()
const selectorKeyCache=new Map()
function normalizedSelectorKey(className,selector) {
  const left=String(className),right=String(selector)
  const cacheKey=left+'\0'+right
  let key=selectorKeyCache.get(cacheKey)
  if(key===undefined) {
    key=iosHelpers.selector_key(left,right)
    if(selectorKeyCache.size<4096)selectorKeyCache.set(cacheKey,key)
  }
  return key
}

const APPLE_EPOCH_SEC=978307200
const MONTH_NAMES=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']

function extractActivityItemsFromList(g,list) {
  if(!Array.isArray(list))return []
  const out=[]
  for(const item of list) {
    if(typeof item==='string'){if(item)out.push(item);continue}
    if(typeof item==='number') {
      const rec=g.objects.get(item)
      if(!rec)continue
      const val=rec.value
      if(typeof val==='string')out.push(val)
      else if(typeof val==='number'||typeof val==='boolean')out.push(String(val))
      else if(rec.name==='UIImage'||val?.png||val?.width) {
        const w=Math.round(val?.width||val?.pixelWidth||0),h=Math.round(val?.height||val?.pixelHeight||0)
        out.push(w&&h?`Image (${w}×${h})`:'Image')
      } else if(val!=null)out.push(String(val))
    } else if(item!=null)out.push(String(item))
  }
  return out
}

function extractActivityItems(g,arrPtr) {
  return extractActivityItemsFromList(g,g.objects.get(arrPtr)?.value)
}

function callSizeMethod3(g,imp,obj,sel,a,b,c) {
  let width=0,height=0
  const origRun=g.run
  g.run=function(addr) {
    const res=origRun.call(this,addr)
    if(addr===imp) {
      width=this.double(0)
      height=this.double(1)
    }
    return res
  }
  try {
    g.call(imp,{0:obj,1:sel,2:a,3:b,4:c})
  } finally {
    g.run=origRun
  }
  return {width,height}
}

function callDoubleMethod(g,imp,obj,sel,count,a,b) {
  let result=NaN,depth=0
  const origRun=g.run
  g.run=function(addr) {
    const top=depth++===0
    try {
      const res=origRun.call(this,addr)
      if(top)result=this.double(0)
      return res
    } finally {
      depth--
    }
  }
  try {
    const regs={0:obj,1:sel}
    if(count>=1)regs[2]=a
    if(count>=2)regs[3]=b
    g.call(imp,regs)
  } finally {
    g.run=origRun
  }
  return result
}

const swipeCompletionSymbol='__uikit_swipe_action_completion'
function makeSwipeCompletionBlock(g,cellPtr) {
  const block=g.alloc(40),descriptor=g.alloc(16)
  g.put(descriptor,0,40)
  g.put(block,g.symbol('__NSConcreteGlobalBlock'),0,g.symbol(swipeCompletionSymbol),descriptor,cellPtr||0)
  return block
}

function formatDatePickerDisplay(g,rec,mode) {
  const nowMs=typeof g.options?.clock==='function'?g.options.clock():Date.now()
  const secs=typeof rec?.dateSeconds==='number'&&Number.isFinite(rec.dateSeconds)
    ?rec.dateSeconds:(nowMs/1000-APPLE_EPOCH_SEC)
  const ms=(secs+APPLE_EPOCH_SEC)*1000
  const d=new Date(ms)
  const valid=Number.isFinite(d.getTime())
  const month=valid?MONTH_NAMES[d.getUTCMonth()]:'Jan'
  const day=valid?d.getUTCDate():1
  const year=valid?d.getUTCFullYear():2001
  const h24=valid?d.getUTCHours():0
  const min=valid?d.getUTCMinutes():0
  const ampm=h24>=12?'PM':'AM'
  const h12=h24%12||12
  const minStr=String(min).padStart(2,'0')
  const datePart=`${month} ${day}, ${year}`
  const timePart=`${h12}:${minStr} ${ampm}`
  let value=datePart
  let components=3
  if(mode===0) {
    value=timePart
    components=2
  } else if(mode===1) {
    value=datePart
    components=1
  } else if(mode===3) {
    const dur=Math.max(0,Math.round(typeof rec?.countDownDuration==='number'?rec.countDownDuration:60))
    const hh=Math.floor(dur/3600),mm=Math.floor((dur%3600)/60)
    value=`${hh} hr ${mm} min`
    components=2
  } else {
    value=`${datePart}, ${timePart}`
    components=3
  }
  const wallValue=valid?calendarWallValue(g,ms):''
  const out={value,wallValue,components,dateSeconds:secs}
  if(typeof rec?.minimumDateSeconds==='number'&&Number.isFinite(rec.minimumDateSeconds)) {
    out.minWall=calendarWallValue(g,(rec.minimumDateSeconds+APPLE_EPOCH_SEC)*1000)
  }
  if(typeof rec?.maximumDateSeconds==='number'&&Number.isFinite(rec.maximumDateSeconds)) {
    out.maxWall=calendarWallValue(g,(rec.maximumDateSeconds+APPLE_EPOCH_SEC)*1000)
  }
  return out
}

function parseDatePickerInput(g,input) {
  if(input instanceof Date)return input.getTime()/1000-APPLE_EPOCH_SEC
  if(typeof input==='number'&&Number.isFinite(input)) {
    return Math.abs(input)>1e11?(input/1000-APPLE_EPOCH_SEC):input
  }
  if(typeof input==='string'&&input.trim()) {
    const trimmed=input.trim()
    const num=Number(trimmed)
    if(Number.isFinite(num))return Math.abs(num)>1e11?(num/1000-APPLE_EPOCH_SEC):num
    const calMs=calendarInput(g,trimmed)
    if(typeof calMs==='number'&&Number.isFinite(calMs))return calMs/1000-APPLE_EPOCH_SEC
    const parsed=Date.parse(trimmed)
    if(Number.isFinite(parsed))return parsed/1000-APPLE_EPOCH_SEC
  }
  return NaN
}

const utf16=new TextDecoder('utf-16le')
const f64Buf=new DataView(new ArrayBuffer(8))
function readDoubleAt(g,addr) {
  f64Buf.setBigUint64(0,BigInt.asUintN(64,g.word(addr)),true)
  return f64Buf.getFloat64(0,true)
}
function writeDoubleAt(g,addr,val) {
  f64Buf.setFloat64(0,Number.isFinite(val)?val:0,true)
  g.put(addr,f64Buf.getBigUint64(0,true))
}
function isIdentityAffine(m) {
  if(!Array.isArray(m)||m.length<6)return true
  return iosHelpers.is_identity_affine(
    Number(m[0]??1),Number(m[1]??0),Number(m[2]??0),
    Number(m[3]??1),Number(m[4]??0),Number(m[5]??0))
}
function resolveColorArray(g,arrPtr) {
  const list=g.objects.get(arrPtr)?.value
  if(!Array.isArray(list))return []
  const out=[]
  for(const item of list) {
    if(typeof item==='string'){out.push(item);continue}
    const rec=typeof item==='number'?g.objects.get(item):item
    if(typeof rec?.value==='string')out.push(rec.value)
  }
  return out
}
function resolveNumberArray(g,arrPtr) {
  const list=g.objects.get(arrPtr)?.value
  if(!Array.isArray(list))return []
  const out=[]
  for(const item of list) {
    if(typeof item==='number') {
      const rec=g.objects.get(item)
      const v=rec&&typeof rec.value==='number'?rec.value:item
      if(Number.isFinite(v))out.push(v)
    } else if(typeof item==='string'&&Number.isFinite(Number(item))) {
      out.push(Number(item))
    }
  }
  return out
}
function extractPathSegments(g,pathPtr) {
  const val=g.objects.get(pathPtr)?.value
  if(!val)return []
  if(Array.isArray(val.segments)&&val.segments.length)return val.segments.map(s=>[...s])
  if(Array.isArray(val.points)&&val.points.length) {
    const segs=val.points.map((pt,i)=>[i===0?'M':'L',pt.x??pt[0]??0,pt.y??pt[1]??0])
    if(val.closed)segs.push(['Z'])
    return segs
  }
  return []
}

function padField(prefix,body,width,left,zeroPad) {
  const total=prefix.length+body.length
  if(total>=width)return prefix+body
  const fill=(zeroPad?'0':' ').repeat(width-total)
  if(left)return prefix+body+fill
  return zeroPad?prefix+fill+body:fill+prefix+body
}

function formatExp(abs,prec,alt) {
  const raw=abs.toExponential(prec)
  const [mantissa,exp]=raw.split('e')
  const sign=exp[0]
  const digits=exp.slice(1).padStart(2,'0')
  const head=alt&&prec===0&&!mantissa.includes('.')?mantissa+'.':mantissa
  return head+'e'+sign+digits
}

function formatFloat(num,kind,flags,width,prec,hasPrec) {
  const left=!!(flags&1),plus=!!(flags&2),space=!!(flags&4),zero=!!(flags&8)&&!left,alt=!!(flags&16)
  const upper=kind===70||kind===69||kind===71
  const neg=Object.is(num,-0)||num<0
  const prefix=neg?'-':plus?'+':space?' ':''
  if(!Number.isFinite(num)) {
    const body=Number.isNaN(num)?(upper?'NAN':'nan'):(upper?'INF':'inf')
    return padField(Number.isNaN(num)?'':prefix,body,width,left,false)
  }
  const abs=Math.abs(num)
  const p=hasPrec?Math.min(prec,100):6
  let body=''
  if(kind===102||kind===70) {
    body=abs.toFixed(p)
    if(alt&&p===0&&!body.includes('.'))body+='.'
  } else if(kind===101||kind===69) {
    body=formatExp(abs,p,alt)
  } else {
    const sig=p===0?1:p
    const probe=abs.toExponential(sig-1)
    const exp=Number.parseInt(probe.split('e')[1],10)
    if(exp<-4||exp>=sig) {
      body=formatExp(abs,sig-1,alt)
      if(!alt) {
        const [m,e]=body.split('e')
        const trimmed=m.includes('.')?m.replace(/\.?0+$/,''):m
        body=trimmed+'e'+e
      }
    } else {
      const frac=Math.max(0,sig-1-exp)
      body=abs.toFixed(frac)
      if(!alt&&body.includes('.'))body=body.replace(/\.?0+$/,'')
      else if(alt&&!body.includes('.'))body+='.'
    }
  }
  if(upper)body=body.toUpperCase()
  return padField(prefix,body,width,left,zero)
}

function formatScalarValue(raw,floatVal,kind,flags,width,prec,hasPrec,wide) {
  const left=!!(flags&1),plus=!!(flags&2),space=!!(flags&4),zero=!!(flags&8)&&!left,alt=!!(flags&16)
  if(kind===102||kind===70||kind===101||kind===69||kind===103||kind===71) {
    return formatFloat(floatVal,kind,flags,width,prec,hasPrec)
  }
  if(kind===99) {
    return padField('',String.fromCharCode(Number(raw&0xffn)),width,left,false)
  }
  if(kind===112) {
    return padField('','0x'+BigInt.asUintN(64,raw).toString(16),width,left,false)
  }
  const bits=wide===3?64:wide===2?16:wide===1?8:32
  if(kind===100||kind===105) {
    const val=BigInt.asIntN(bits,raw)
    const neg=val<0n
    const abs=neg?-val:val
    const prefix=neg?'-':plus?'+':space?' ':''
    let body=hasPrec&&prec===0&&abs===0n?'':abs.toString(10)
    if(hasPrec&&body.length<prec)body='0'.repeat(prec-body.length)+body
    return padField(prefix,body,width,left,zero&&!hasPrec)
  }
  const val=BigInt.asUintN(bits,raw)
  const radix=kind===117?10:kind===111?8:16
  let body=hasPrec&&prec===0&&val===0n?'':val.toString(radix)
  if(kind===88)body=body.toUpperCase()
  let prefix=''
  if(alt&&val!==0n) {
    if(kind===120)prefix='0x'
    else if(kind===88)prefix='0X'
    else if(kind===111&&!body.startsWith('0'))body='0'+body
  } else if(alt&&kind===111&&body==='') {
    body='0'
  }
  if(hasPrec&&body.length<prec)body='0'.repeat(prec-body.length)+body
  return padField(prefix,body,width,left,zero&&!hasPrec)
}

function formatTextValue(str,flags,width,prec,hasPrec,isCStr) {
  let out=String(str??'')
  if(isCStr&&hasPrec)out=out.slice(0,prec)
  if(out.length>=width)return out
  const pad=' '.repeat(width-out.length)
  return (flags&1)?out+pad:pad+out
}

// Only the CPU owns guest memory, registers and calls. Share Objective-C
// object identities with Foundation and hosted SwiftUI controls. Oil owns
// class walks, lifecycle, message semantics, actions and view traversal.
function parseCssColor(value) {
  const source=typeof value==='string'?value:(value&&typeof value.value==='string'?value.value:'')
  let parsed=colorParseCache.get(source)
  if(parsed===undefined) {
    parsed=JSON.parse(iosHelpers.parse_css_color(source))
    if(colorParseCache.size<512)colorParseCache.set(source,parsed)
  }
  return parsed.slice()
}
function formatCssColor(color) {
  const [r,g,b,a]=color
  return iosHelpers.format_css_color(Number(r),Number(g),Number(b),Number(a))
}
function bind(g) {
  const {pin,get,host,invoke}=recordScope(()=>g)
  const object=p=>g.objects.get(p)
  const ui=makeUIKit({
    ...host,
    // Oil passes doubles. NSNotFound (2^63-1) arrives rounded up to 2^63.
    signed_result:n=>g.ret(n>=2**63?0x7fffffffffffffffn:n),
    float_register:()=>g.reg('S0'),
    float_result:n=>g.reg('S0',n),
    insert_item:(list,index,value)=>get(list).splice(index,0,get(value)),
    index_of:(list,value)=>get(list)?.indexOf(get(value))??-1,
    object_name:p=>pin(g.objName(p)),
    system_object:cls=>g.object(g.objName(cls),undefined,cls),
    shared:name=>g.sharedObject(name),
    read_text:(p,n,wide)=>pin(wide?utf16.decode(g.read(p,n*2)):g.string(p,n)),
    find_method:(cls,s)=>pin(g.method(cls,s)),
    put_double:(i,n)=>g.double(i,get(n)),
    real_at:i=>pin(reals[i]),
    format_string:p=>ui.format(object(p).value),
    argument_word:index=>g.word(g.x('SP')+index*8),
    format_scalar:(slot,kind,flags,width,prec,hasPrec,wide)=>pin(formatScalarValue(ui.cells[slot],reals[slot],kind,flags,width,prec,hasPrec,wide)),
    format_text:(value,flags,width,prec,hasPrec,isCStr)=>pin(formatTextValue(get(value),flags,width,prec,hasPrec,isCStr)),
    hosted_receiver:p=>hostedReceiver(g.objName(p)),
    hosted_message:(p,s)=>hostedMessage(g,p,s)!==false,
    present_picker:p=>presentPhotosPicker(g,p),
    picker_message:(p,s)=>photosUIMessage(g,p,'PHPickerViewController',s),
    call_block:(imp,block,completed)=>g.call(imp,completed?{0:block,1:1,21:0}:{0:block,21:0}),
    call_block_arg:(imp,block,arg)=>{g.call(imp,{0:block,1:arg,21:0})},
    call_block_result:(imp,block,arg)=>Number(g.call(imp,{0:block,1:arg,21:0})[0]||0),
    call_point_method:(imp,obj,sel,interaction,xRef,yRef)=>{
      const x=Number(get(xRef))||0,y=Number(get(yRef))||0
      const result=g.call(imp,{0:obj,1:sel,2:interaction,D0:doubleBits(x),D1:doubleBits(y),21:0})[0]
      return Number(result||0)
    },
    color_rgba:ref=>{
      const [r,g1,b,a]=parseCssColor(get(ref))
      return (Math.round(r)&255)|((Math.round(g1)&255)<<8)|((Math.round(b)&255)<<16)|((Math.round(a*255)&255)<<24)
    },
    color_channel:(ref,channel)=>{
      const color=parseCssColor(get(ref))
      const index=Number(channel)||0
      return Math.round(color[index>=0&&index<3?index:0]??0)
    },
    color_with_channel:(ref,channel,step)=>{
      const color=parseCssColor(get(ref))
      const index=Number(channel)||0
      if(index>=0&&index<3)color[index]=Math.max(0,Math.min(255,Math.round(Number(step)||0)*255/7))
      return pin(formatCssColor(color))
    },
    make_color_css:(r,g,b,a)=>pin(formatCssColor([
      Number(r)||0,Number(g)||0,Number(b)||0,
      Math.max(0,Math.min(1,Number(a)>=0?Number(a)/255:0)),
    ])),
    retain_block:block=>retainBlock(g,block),
    run_uiview_animation:(kind,animations,completion,options)=>{
      const duration=kind===0?0:g.double(0)
      const delay=(kind===2||kind===3)?g.double(1):0
      const damping=kind===3?g.double(2):1
      const velocity=kind===3?g.double(3):0
      recordUIViewAnimation(g,{
        duration,delay,damping,velocity,options,
        withoutAnimation:kind===0,
        spring:kind===3,
        transition:kind===4,
      },animations,completion)
    },
    read_affine:ptr=>{
      if(!ptr)return pin([1,0,0,1,0,0])
      return pin(Array.from({length:6},(_,i)=>readDoubleAt(g,ptr+i*8)))
    },
    write_affine:(dst,matrix)=>{
      if(!dst)return
      const m=get(matrix)
      const vals=Array.isArray(m)&&m.length>=6?m:[1,0,0,1,0,0]
      for(let i=0;i<6;i++)writeDoubleAt(g,dst+i*8,vals[i])
    },
    read_transform3d:ptr=>{
      if(!ptr)return pin([1,0,0,1,0,0])
      const m16=Array.from({length:16},(_,i)=>readDoubleAt(g,ptr+i*8))
      return pin([m16[0],m16[1],m16[4],m16[5],m16[12],m16[13]])
    },
    write_transform3d:(dst,matrix)=>{
      if(!dst)return
      const m=get(matrix)
      const vals=Array.isArray(m)&&m.length===16?m
        :(Array.isArray(m)&&m.length>=6?[m[0],m[1],0,0,m[2],m[3],0,0,0,0,1,0,m[4],m[5],0,1]
        :[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1])
      for(let i=0;i<16;i++)writeDoubleAt(g,dst+i*8,vals[i])
    },
    is_identity_transform:matrix=>isIdentityAffine(get(matrix)),
    layer_colors:p=>pin(resolveColorArray(g,p)),
    layer_numbers:p=>pin(resolveNumberArray(g,p)),
    path_segments:p=>pin(extractPathSegments(g,p)),
    bind_text_field_action:(id,p)=>{
      g.actions??=new Map()
      g.actions.set(id,{input:true,textView:p,textField:p,owner:0})
    },
    bind_date_picker_action:(id,p)=>{
      g.actions??=new Map()
      g.actions.set(id,{input:true,datePicker:true,textView:p,uikitDatePicker:p,owner:0})
    },
    format_date_picker:(recRef,mode)=>pin(formatDatePickerDisplay(g,get(recRef),mode)),
    now_reference_seconds:()=>pin((typeof g.options?.clock==='function'?g.options.clock():Date.now())/1000-APPLE_EPOCH_SEC),
    extract_activity_items:p=>pin(extractActivityItems(g,p)),
    prepare_activity_sheet:vc=>{
      const rec=g.objects.get(vc)
      if(!rec)return
      if(!Array.isArray(rec.activityItems)||!rec.activityItems.length) {
        const raw=rec.value?.activityItems
        if(Array.isArray(raw))rec.activityItems=extractActivityItemsFromList(g,raw)
        else if(rec.activityItemsRef)rec.activityItems=extractActivityItems(g,rec.activityItemsRef)
      }
      const rawHandler=rec.completionWithItemsHandler||rec.value?.completionWithItemsHandler||0
      if(rawHandler) {
        const retained=retainBlock(g,rawHandler)
        rec.completionWithItemsHandler=retained
        if(rec.value&&typeof rec.value==='object')rec.value.completionWithItemsHandler=retained
      }
    },
    copy_activity_text:val=>{
      const text=String(get(val)??'')
      if(typeof g.writeClipboard==='function')g.writeClipboard(text)
      else if(g.foundation?.run)g.foundation.run('write_clipboard',{text})
      else g.clipboard=text
    },
    call_activity_completion:(block,activityType,completed)=>{
      if(!block)return
      const imp=g.ptr(block+16)
      if(imp)g.call(imp,{0:block,1:activityType||0,2:completed?1:0,3:0,4:0,21:0})
    },
    call_size_method3:(imp,obj,sel,a,b,c)=>pin(callSizeMethod3(g,imp,obj,sel,a,b,c)),
    call_double_method:(imp,obj,sel,count,a,b)=>pin(callDoubleMethod(g,imp,obj,sel,count,a,b)),
    call_method3:(imp,obj,sel,a,b,c)=>g.call(imp,{0:obj,1:sel,2:a,3:b,4:c})[0],
    call_contextual_action_handler:(block,action,sourceView,cell)=>{
      if(!block)return
      const imp=g.ptr(block+16)
      if(imp) {
        const comp=makeSwipeCompletionBlock(g,cell)
        g.call(imp,{0:block,1:action,2:sourceView,3:comp,21:0})
      }
    },
    ui_rect_draw:stroke=>{
      const d0=g.double(0),d1=g.double(1),d2=g.double(2),d3=g.double(3),x0=g.reg(0)
      try {
        graphicsDispatch(g,'_UIGraphicsGetCurrentContext')
        g.double(0,d0);g.double(1,d1);g.double(2,d2);g.double(3,d3)
        graphicsDispatch(g,stroke?'_CGContextStrokeRect':'_CGContextFillRect')
      } finally {
        g.reg(0,x0)
        g.double(0,d0);g.double(1,d1);g.double(2,d2);g.double(3,d3)
      }
    },
    render_draw_rect:(p,wRef,hRef)=>{
      const rec=g.objects.get(p)
      if(!rec||!rec.cls)return 0
      let m
      try { m=g.method(rec.cls,'drawRect:') } catch { m=null }
      if(!m?.imp)return 0
      const w=Number(get(wRef))||0,h=Number(get(hRef))||0
      if(!(w>0&&h>0))return 0
      const rawScale=Number(g.options?.display?.scale)||1
      const effScale=iosHelpers.render_scale(rawScale,w,h)
      const layer=rec.layer?g.objects.get(rec.layer):null
      const needsDraw=!!rec.needsDisplay||!!layer?.needsDisplay||!rec._drawnOnce||
        Math.abs((rec._drawnWidth||0)-w)>0.5||Math.abs((rec._drawnHeight||0)-h)>0.5||
        (rec._drawnScale||0)!==effScale
      if(!needsDraw&&rec._drawImage)return pin(rec._drawImage)
      rec.needsDisplay=false
      if(layer)layer.needsDisplay=false
      rec._drawnOnce=true
      rec._drawnWidth=w
      rec._drawnHeight=h
      rec._drawnScale=effScale
      const prevD0=g.double(0),prevD1=g.double(1),prevD2=g.double(2),prevD3=g.double(3),prevX0=g.reg(0)
      let drawImage=null
      try {
        g.double(0,w);g.double(1,h);g.double(2,effScale);g.reg(0,rec.opaque?1:0)
        graphicsDispatch(g,'_UIGraphicsBeginImageContextWithOptions')
        try {
          g.call(m.imp,{
            0:p,1:m.sel,21:0,
            D0:doubleBits(0),D1:doubleBits(0),D2:doubleBits(w),D3:doubleBits(h),
          })
          const ctx=g.graphics
          if(ctx?.renderer) {
            const pages=Array.isArray(ctx.pages)&&ctx.pages.length?ctx.pages:[[]]
            const rgba=renderRGBA(ctx.renderer,pages[0])
            const scaleVal=ctx.renderer.scale||effScale
            const pw=Math.max(1,Math.ceil((ctx.renderer.width||w)*scaleVal))
            const ph=Math.max(1,Math.ceil((ctx.renderer.height||h)*scaleVal))
            const png=renderPNG(ctx.renderer,pages[0])
            drawImage={width:pw,height:ph,scale:scaleVal,rgba,png}
          }
        } finally {
          graphicsDispatch(g,'_UIGraphicsEndImageContext')
        }
      } finally {
        g.reg(0,prevX0)
        g.double(0,prevD0);g.double(1,prevD1);g.double(2,prevD2);g.double(3,prevD3)
      }
      rec._drawImage=drawImage
      return drawImage?pin(drawImage):0
    },
    register_uikit_scroll:scrolls=>{
      const list=get(scrolls)||[]
      if(g.uiKit)g.uiKit.scrollViews=list
      if(list.length>0) {
        g.modifiers??=[]
        if(!g.modifiers.some(m=>m?.name==='scrollGeometry'&&m.uikit)) {
          g.modifiers.push({name:'scrollGeometry',uikit:true})
        }
        if(!g._uikitScrollHooked) {
          g._uikitScrollHooked=true
          let gen=g._scrollGen||0
          Object.defineProperty(g,'_scrollGen',{
            configurable:true,
            get(){return gen},
            set(v){
              gen=v
              if(this.uiKit&&this.scrollMetrics&&this._lastUIKitScrollGen!==v) {
                this._lastUIKitScrollGen=v
                this.applyUIKitScroll(this.scrollMetrics)
              }
            },
          })
        }
      }
    },
    send_action:(p,control,id,selector)=>ui.perform(p,control,id,get(selector)),
    populate_guarded:(p,i)=>{
      try {ui.populate_table(p)} finally {get(i).reloading=false}
    },
    populate_collection_guarded:(p,i)=>{
      try {ui.populate_collection(p)} finally {get(i).reloading=false}
    },
    observe_element:i=>g.options.element?.(get(i),g),
    ordered_values:(items,keys)=>{
      const order=get(keys),values=get(items)
      const indices=values.map((_,i)=>i).sort((a,b)=>(order[a]??0)-(order[b]??0))
      return pin(indices.map(i=>values[i]))
    },
    power:()=>g.double(0,Math.pow(g.double(0),g.double(1))),
    color_space:()=>g.sharedObject('CGColorSpace','DeviceRGB'),
    gradient:linear=>linear?linearGradient(g):createGradient(g),
    image_decode:i=>pin(imageFromData(get(i))),
    local_image_data:p=>pin(g.foundation.value('local_file_data',p,assetRules.max_bytes())),
    image_scale:(i,options)=>pin(imageThumbnail(get(i),get(options)?.kCGImageSourceThumbnailMaxPixelSize)),
    image_encode:(i,png)=>pin(imageRepresentation(get(i),png,g.double(0))),
    register_view:cls=>registerHostedView(g,cls),
    solve_layout:root=>solveAutoLayout(g,root),
  })
  const reals=new Float64Array(ui.cells.buffer,ui.cells.byteOffset,9)
  const scoped=(fn,unbox=false)=>(...args)=>invoke(fn,args,unbox)
  for(const name of ['dispatch','send','message','perform','refresh','activate','format','populate_table','populate_collection','set_slider','fire_gesture'])ui[name]=scoped(ui[name])
  ui.setSlider=(id,ratio)=>{
    reals[6]=iosHelpers.clamp_unit(ratio)
    return ui.set_slider(id)
  }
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
  setUIKitSlider(id,ratio) {
    this.begin()
    const ok=this.ui.setSlider(id,ratio)
    if(ok) {
      if(this.advance)this.advance()
      else this.refreshUIKit()
    }
    return ok
  }
  syncUIKitTextFields() {
    if(!this.uiKit||!this.objects)return
    for(const [ptr,rec] of this.objects) {
      const kind=rec?.base||rec?.name
      if(kind==='UIDatePicker') {
        if(typeof rec.text==='string'&&rec.text!==rec._lastSyncedDateText) {
          rec._lastSyncedDateText=rec.text
          const secs=parseDatePickerInput(this,rec.text)
          if(Number.isFinite(secs)) {
            let clamped=secs
            if(typeof rec.minimumDateSeconds==='number'&&clamped<rec.minimumDateSeconds)clamped=rec.minimumDateSeconds
            if(typeof rec.maximumDateSeconds==='number'&&clamped>rec.maximumDateSeconds)clamped=rec.maximumDateSeconds
            rec.dateSeconds=clamped
            rec.dateRef=this.object('NSDate',clamped)
            const VALUE_CHANGED=1<<12
            if(Array.isArray(rec.targets)) {
              for(const entry of rec.targets) {
                if((entry.events&VALUE_CHANGED)!==0) {
                  const receiver=entry.target||this.uiKit.controller
                  if(receiver&&entry.selector)this.ui.perform(receiver,ptr,rec.action||0,entry.selector)
                }
              }
            }
          }
        }
        continue
      }
      if(kind==='UISearchBar') {
        const cur=typeof rec.text==='string'?rec.text:''
        const prev=typeof rec._lastSyncedText==='string'?rec._lastSyncedText:''
        if(cur===prev)continue
        rec._lastSyncedText=cur
        rec.textRef=this.object('NSString',cur)
        if(rec.delegate) {
          const dCls=this.objects.get(rec.delegate)?.cls
          if(dCls) {
            try {
              const m=this.method(dCls,'searchBar:textDidChange:')
              if(m?.imp)this.call(m.imp,{0:rec.delegate,1:m.sel,2:ptr,3:rec.textRef,21:0})
            } catch {}
          }
        }
        continue
      }
      if(kind!=='UITextField')continue
      const cur=typeof rec.text==='string'?rec.text:''
      const prev=typeof rec._lastSyncedText==='string'?rec._lastSyncedText:''
      if(cur===prev)continue
      let allowed=true
      if(rec.delegate) {
        const dRec=this.objects.get(rec.delegate)
        const dCls=dRec?.cls
        if(dCls) {
          let m
          try { m=this.method(dCls,'textField:shouldChangeCharactersInRange:replacementString:') } catch { m=null }
          if(m?.imp) {
            const rep=this.object('NSString',cur)
            const [r0]=this.call(m.imp,{0:rec.delegate,1:m.sel,2:ptr,3:0,4:prev.length,5:rep,21:0})
            if((r0&1n)===0n)allowed=false
          }
        }
      }
      if(!allowed) {
        rec.text=prev
        rec.textRef=this.object('NSString',prev)
        continue
      }
      rec._lastSyncedText=cur
      rec.textRef=this.object('NSString',cur)
      if(this.firstResponder===ptr&&!rec._didBeginEditing&&rec.delegate) {
        rec._didBeginEditing=true
        const dCls=this.objects.get(rec.delegate)?.cls
        if(dCls) {
          try {
            const m=this.method(dCls,'textFieldDidBeginEditing:')
            if(m?.imp)this.call(m.imp,{0:rec.delegate,1:m.sel,2:ptr,21:0})
          } catch {}
        }
      }
      // Fire UIControlEventEditingChanged (1 << 17 = 131072) targets
      const EDITING_CHANGED=131072
      if(Array.isArray(rec.targets)) {
        for(const entry of rec.targets) {
          if((entry.events&EDITING_CHANGED)!==0) {
            const receiver=entry.target||this.uiKit.controller
            if(receiver&&entry.selector)this.ui.perform(receiver,ptr,rec.action||0,entry.selector)
          }
        }
      }
    }
  }
  editUIKitTextField(id,text,submit=false) {
    const entry=this.actions?.get(id)
    const ptr=typeof entry==='number'?entry:entry?.textField
    if(!ptr)return false
    const rec=this.objects.get(ptr)
    const kind=rec?.base||rec?.name
    if(kind==='UISearchBar')return this.editUIKitSearchBar(id,text,submit)
    if(kind==='UITextView')return this.editUIKitTextView(id,text,submit)
    if(!rec||kind!=='UITextField'||rec.disabled||rec.hidden)return false
    this.begin()
    this.firstResponder=ptr
    rec.text=String(text??'')
    this.syncUIKitTextFields()
    if(submit) {
      if(rec.delegate) {
        const dCls=this.objects.get(rec.delegate)?.cls
        if(dCls) {
          try {
            const m=this.method(dCls,'textFieldShouldReturn:')
            if(m?.imp)this.call(m.imp,{0:rec.delegate,1:m.sel,2:ptr,21:0})
          } catch {}
        }
      }
      const DID_END_ON_EXIT=1<<19,PRIMARY_ACTION=1<<13
      if(Array.isArray(rec.targets)) {
        for(const e of rec.targets) {
          if((e.events&(DID_END_ON_EXIT|PRIMARY_ACTION))!==0) {
            const receiver=e.target||this.uiKit?.controller
            if(receiver&&e.selector)this.ui.perform(receiver,ptr,rec.action||id,e.selector)
          }
        }
      }
    }
    this.dirty=true
    this.refreshUIKit()
    return true
  }
  editUIKitSearchBar(id,text,submit=false) {
    const entry=this.actions?.get(id)
    const ptr=typeof entry==='number'?entry:(entry?.textField||entry?.textView)
    if(!ptr)return false
    const rec=this.objects.get(ptr)
    if(!rec||(rec.base||rec.name)!=='UISearchBar'||rec.disabled||rec.hidden)return false
    this.begin()
    this.firstResponder=ptr
    rec.text=String(text??'')
    this.syncUIKitTextFields()
    if(submit&&rec.delegate) {
      const dCls=this.objects.get(rec.delegate)?.cls
      if(dCls) {
        try {
          const m=this.method(dCls,'searchBarSearchButtonClicked:')
          if(m?.imp)this.call(m.imp,{0:rec.delegate,1:m.sel,2:ptr,21:0})
        } catch {}
      }
    }
    this.dirty=true
    this.refreshUIKit()
    return true
  }
  editUIKitTextView(id,text,end=false) {
    const ptr=this.controlPointer(id)
    if(!ptr)return false
    const rec=this.objects.get(ptr)
    if(!rec||(rec.base||rec.name)!=='UITextView'||rec.disabled||rec.hidden||rec.readOnly)return false
    this.begin()
    const ok=this.foundation.run('edit_text_view',ptr,{text:String(text??'')})
    if(end)this.foundation.run('end_text_editing',ptr)
    if(ok) {
      this.dirty=true
      if(this.advance)this.advance()
      else this.refreshUIKit()
    }
    return ok
  }
  endUIKitTextEditing(id=0) {
    let ptr=0
    if(id)ptr=this.controlPointer(id)
    if(!ptr)ptr=this.firstResponder||0
    const rec=ptr&&this.objects.get(ptr)
    if(!rec)return false
    const kind=rec.base||rec.name
    if(kind!=='UITextView'&&kind!=='UITextField'&&kind!=='UISearchBar')return false
    this.begin()
    this.firstResponder=0
    if(kind==='UITextView') {
      this.foundation.run('end_text_editing',ptr)
    } else if(rec.delegate) {
      const sel=kind==='UITextField'?'textFieldDidEndEditing:':'searchBarTextDidEndEditing:'
      const dCls=this.objects.get(rec.delegate)?.cls
      if(dCls) {
        try {
          const m=this.method(dCls,sel)
          if(m?.imp)this.call(m.imp,{0:rec.delegate,1:m.sel,2:ptr,21:0})
        } catch {}
      }
    }
    this.dirty=true
    if(this.advance)this.advance()
    else this.refreshUIKit()
    return true
  }
  controlPointer(arg) {
    if(typeof arg!=='number'||!Number.isFinite(arg))return 0
    const entry=this.actions?.get(arg)
    if(entry!=null) {
      if(typeof entry==='number')return entry
      return entry.textView||entry.textField||entry.uikitDatePicker||entry.colorPicker||entry.control||0
    }
    return this.objects?.has(arg)?arg:0
  }
  selectUIKitPickerRow(id,component=0,row=0,notify=true) {
    const ptr=this.controlPointer(id)
    if(!ptr)return false
    this.begin()
    const ok=this.ui.select_picker_row(ptr,component,row,notify?1:0)
    if(ok) {
      if(this.advance)this.advance()
      else this.refreshUIKit()
    }
    return ok
  }
  setUIKitColorRGBA(id,r,g,b,a=255,notify=true) {
    const ptr=this.controlPointer(id)
    if(!ptr)return false
    this.begin()
    const ok=this.ui.select_color_rgba(ptr,r,g,b,a,notify?1:0)
    if(ok) {
      if(this.advance)this.advance()
      else this.refreshUIKit()
    }
    return ok
  }
  setUIKitColorPickerComponent(id,channel,value,notify=true) {
    const ptr=this.controlPointer(id)
    if(!ptr)return false
    const rec=this.objects.get(ptr)
    const color=parseCssColor(rec?.selectedColorCSS)
    const index=Number(channel)
    if(index<0||index>2)return false
    color[index]=iosHelpers.clamp_channel(Number(value)||0)
    return this.setUIKitColorRGBA(ptr,color[0],color[1],color[2],Math.round(color[3]*255),notify)
  }
  setUIKitDatePicker(id,value) {
    const entry=this.actions?.get(id)
    const ptr=typeof entry==='number'?entry:(entry?.uikitDatePicker||entry?.textView)
    if(!ptr)return false
    const rec=this.objects.get(ptr)
    if(!rec||(rec.base||rec.name)!=='UIDatePicker'||rec.disabled||rec.hidden)return false
    const secs=parseDatePickerInput(this,value)
    if(!Number.isFinite(secs))return false
    this.begin()
    let clamped=secs
    if(typeof rec.minimumDateSeconds==='number'&&clamped<rec.minimumDateSeconds)clamped=rec.minimumDateSeconds
    if(typeof rec.maximumDateSeconds==='number'&&clamped>rec.maximumDateSeconds)clamped=rec.maximumDateSeconds
    rec.dateSeconds=clamped
    rec.dateRef=this.object('NSDate',clamped)
    const VALUE_CHANGED=1<<12
    if(Array.isArray(rec.targets)) {
      for(const e of rec.targets) {
        if((e.events&VALUE_CHANGED)!==0) {
          const receiver=e.target||this.uiKit?.controller
          if(receiver&&e.selector)this.ui.perform(receiver,ptr,rec.action||id,e.selector)
        }
      }
    }
    this.dirty=true
    this.refreshUIKit()
    return true
  }
  _finishUikitScroll(metrics) {
    const stored=this.scrollMetrics
    const inGeometry=!!(stored&&typeof stored==='object'&&stored.viewId===(metrics.viewId||stored.viewId)&&stored.phase===metrics.phase)
    if(inGeometry)return
    if(this.advance)this.advance()
    else this.refreshUIKit()
  }
  _handleUIKitPickerDrag(metrics,targetPtr,rec) {
    if(!rec||!Array.isArray(rec.pickerRowCounts)||!this.ui?.select_picker_row)return false
    const kind=rec.base||rec.name
    if(kind!=='UIPickerView')return false
    const phase=typeof metrics.phase==='string'?metrics.phase:(Number.isFinite(metrics.phase)?String(metrics.phase):'')
    const hasPoint=typeof metrics.x==='number'&&Number.isFinite(metrics.x)&&typeof metrics.y==='number'&&Number.isFinite(metrics.y)
    const frame=rec.frame||{}
    const fx=Number(frame.x)||0,fy=Number(frame.y)||0,fw=Number(frame.width)||0,fh=Number(frame.height)||0
    const counts=rec.pickerRowCounts
    const rowH=iosHelpers.picker_row_height(fh)
    const state=this._uikitPickerDrag
    if(state) {
      if(state.ptr!==targetPtr){this._uikitPickerDrag=undefined;return false}
      if(!hasPoint||phase==='idle'||metrics.reorderEnd) {
        if(hasPoint) {
          const rows=Math.max(0,Number(counts[state.comp])||0)
          if(rows>0) {
            const delta=Math.round((state.startY-metrics.y)/rowH)
            const row=Math.max(0,Math.min(rows-1,state.startRow+delta))
            if(row!==state.last) {
              this.begin?.()
              this.ui.select_picker_row(targetPtr,state.comp,row,1)
              state.last=row
              this.dirty=true
            }
          }
        }
        this._uikitPickerDrag=undefined
        if(this.dirty)this._finishUikitScroll(metrics)
        return true
      }
      const rows=Math.max(0,Number(counts[state.comp])||0)
      if(rows>0) {
        const delta=Math.round((state.startY-metrics.y)/rowH)
        const row=Math.max(0,Math.min(rows-1,state.startRow+delta))
        if(row!==state.last) {
          this.begin?.()
          this.ui.select_picker_row(targetPtr,state.comp,row,1)
          state.last=row
          this.dirty=true
        }
      }
      return true
    }
    if(!hasPoint||phase==='idle')return false
    if(fw<=0||fh<=0||metrics.x<fx||metrics.x>fx+fw||metrics.y<fy||metrics.y>fy+fh)return false
    const compCount=counts.length
    if(compCount<=0)return false
    const comp=Math.max(0,Math.min(compCount-1,Math.floor((metrics.x-fx)/(fw/compCount))))
    const rows=Math.max(0,Number(counts[comp])||0)
    if(rows<=0)return false
    const selected=Math.max(0,Math.min(rows-1,Number(rec.pickerSelectedRows?.[comp])||0))
    const startY=metrics.y+(Number(metrics.deltaY)||0)
    this._uikitPickerDrag={ptr:targetPtr,comp,startY,startRow:selected,last:selected}
    const delta=Math.round((startY-metrics.y)/rowH)
    const row=Math.max(0,Math.min(rows-1,selected+delta))
    if(row!==selected) {
      this.begin?.()
      this.ui.select_picker_row(targetPtr,comp,row,1)
      this._uikitPickerDrag.last=row
      this.dirty=true
    }
    return true
  }
  _uikitTableRows(tablePtr,table) {
    const raw=Array.isArray(table?.tableCells)?table.tableCells:(Array.isArray(table?.children)?table.children:[])
    const rows=[]
    for(const ptr of raw) {
      if(!Number.isFinite(ptr))continue
      const cell=this.objects.get(ptr)
      if(!cell||!cell.frame||!Number.isFinite(cell.frame.y))continue
      const name=cell.base||cell.name
      if(name!=='UITableViewCell')continue
      if(cell.tableView!==undefined&&cell.tableView!==0&&cell.tableView!==tablePtr)continue
      rows.push({ptr,cell,section:Number(cell.cellSection)||0,row:Number(cell.cellRow)||0,
        top:Number(cell.frame.y)||0,height:Number(cell.frame.height)||0})
    }
    rows.sort((a,b)=>a.top-b.top)
    return rows
  }
  _uikitRowScreenTop(table,row) {
    const ty=Number(table?.frame?.y)||0
    const oy=Number(table?.contentOffset?.y)||0
    return ty+row.top-oy
  }
  _handleUIKitReorder(metrics,targetPtr,rec) {
    if(!rec||!this.ui?.move_table_row)return false
    const phase=typeof metrics.phase==='string'?metrics.phase:(Number.isFinite(metrics.phase)?String(metrics.phase):'')
    const hasPoint=typeof metrics.x==='number'&&Number.isFinite(metrics.x)&&typeof metrics.y==='number'&&Number.isFinite(metrics.y)
    const state=this._uikitReorder
    if(state) {
      if(phase==='idle'||metrics.reorderEnd) {
        if(!hasPoint) { this._uikitReorder=undefined; return true }
        const table=this.objects.get(state.tablePtr)
        if(!table) { this._uikitReorder=undefined; return true }
        const rows=state.rows
        let target=null,best=Infinity
        for(const row of rows) {
          const top=this._uikitRowScreenTop(table,row),mid=top+row.height/2
          const dist=Math.abs(mid-metrics.y)
          if(metrics.y>=top&&metrics.y<=top+row.height){target=row;break}
          if(dist<best){best=dist;target=row}
        }
        this._uikitReorder=undefined
        if(target) {
          this.begin?.()
          const moved=this.ui.move_table_row(state.tablePtr,state.from.section,state.from.row,target.section,target.row)
          this.dirty=true
          if(moved)this._finishUikitScroll(metrics)
          return true
        }
        return true
      }
      if(hasPoint)state.last={x:metrics.x,y:metrics.y}
      return true
    }
    if(!hasPoint||phase==='idle'||!rec.editing)return false
    const tablePtr=targetPtr
    const table=this.objects.get(tablePtr)
    if(!table||!table.editing)return false
    const rows=this._uikitTableRows(tablePtr,table)
    const movable=rows.filter(r=>!!r.cell.canMoveRow)
    if(!movable.length)return false
    const dx=Number(metrics.deltaX)||0,dy=Number(metrics.deltaY)||0
    const startX=metrics.x+dx,startY=metrics.y+dy
    const tf=table.frame||{}
    const tx=Number(tf.x)||0,tw=Number(tf.width)||0
    const rtl=Number(table.semanticContentAttribute)===2
    const inGrabberX=rtl?(startX>=tx&&startX<=tx+48):(startX>=tx+tw-48&&startX<=tx+tw)
    if(!inGrabberX)return false
    let hit=null
    for(const row of movable) {
      const top=this._uikitRowScreenTop(table,row)
      if(startY>=top&&startY<=top+row.height){hit=row;break}
    }
    if(!hit)return false
    this._uikitReorder={tablePtr,rows,from:{section:hit.section,row:hit.row},last:{x:metrics.x,y:metrics.y}}
    this.dirty=true
    return true
  }
  applyUIKitScroll(metrics) {
    if(!this.uiKit||!metrics)return false
    const list=this.uiKit.scrollViews||[]
    let targetPtr=metrics.viewId||0
    if(!targetPtr&&typeof metrics.x==='number'&&typeof metrics.y==='number') {
      for(let i=list.length-1;i>=0;i--) {
        const sv=list[i],b=sv?.bounds
        if(b&&metrics.x>=b.x&&metrics.x<=b.x+b.width&&metrics.y>=b.y&&metrics.y<=b.y+b.height) {
          targetPtr=sv.id;break
        }
      }
    }
    if(!targetPtr&&list.length)targetPtr=list[0].id
    if(!targetPtr)return false
    const rec=this.objects.get(targetPtr)
    if(!rec)return false
    if(this._handleUIKitReorder(metrics,targetPtr,rec))return true
    if(this._handleUIKitPickerDrag(metrics,targetPtr,rec))return true
    if(rec.scrollEnabled===false)return false
    const frame=rec.frame||{width:0,height:0}
    const cs=rec.contentSize||{width:frame.width||0,height:frame.height||0}
    const maxX=Math.max(0,(cs.width||0)-(frame.width||0))
    const maxY=Math.max(0,(cs.height||0)-(frame.height||0))
    const cur=rec.contentOffset||{x:0,y:0}
    const hasDelta=typeof metrics.deltaX==='number'||typeof metrics.deltaY==='number'
    const rawX=hasDelta?(cur.x||0)+(metrics.deltaX||0):(typeof metrics.offsetX==='number'?metrics.offsetX:(cur.x||0))
    const rawY=hasDelta?(cur.y||0)+(metrics.deltaY||0):(typeof metrics.offsetY==='number'?metrics.offsetY:(cur.y||0))
    if(rec.refreshControl&&this._pullToRefresh(rec,(cur.y||0)<=0,rawY-(cur.y||0)))return this._fireRefreshControl(rec.refreshControl)
    const nx=iosHelpers.clamp_scroll(rawX,maxX)
    const ny=iosHelpers.clamp_scroll(rawY,maxY)
    if(Math.abs(nx-(cur.x||0))<1e-4&&Math.abs(ny-(cur.y||0))<1e-4)return false
    rec.contentOffset={x:nx,y:ny}
    if(rec.delegate) {
      const dCls=this.objects.get(rec.delegate)?.cls
      if(dCls) {
        try {
          const m=this.method(dCls,'scrollViewDidScroll:')
          if(m?.imp){this.begin();this.call(m.imp,{0:rec.delegate,1:m.sel,2:targetPtr,21:0})}
        } catch {}
      }
    }
    this.dirty=true
    return true
  }
  // A pull arrives as many small moves. Add them up from the top edge and
  // fire once. The contact's closing event carries no movement.
  _pullToRefresh(rec,atTop,delta) {
    const now=performance.now()
    let pull=this._uikitPull
    if(!pull||pull.rec!==rec||now-pull.at>400||!atTop||!(delta<0)) {
      this._uikitPull=pull={rec,distance:0,fired:false,at:now}
      if(!atTop||!(delta<0))return false
    }
    pull.at=now
    pull.distance-=delta
    if(pull.fired||pull.distance<60||this.objects.get(rec.refreshControl)?.refreshing)return false
    return pull.fired=true
  }
  _fireRefreshControl(rcPtr) {
    if(!rcPtr)return false
    const rc=this.objects.get(rcPtr)
    if(!rc||rc.hidden||rc.disabled)return false
    rc.refreshing=true
    const VALUE_CHANGED=1<<12
    if(Array.isArray(rc.targets)) {
      for(const e of rc.targets) {
        if((e.events&VALUE_CHANGED)!==0) {
          const receiver=e.target||this.uiKit?.controller
          if(receiver&&e.selector)this.ui.perform(receiver,rcPtr,rc.action||0,e.selector)
        }
      }
    }
    this.dirty=true
    return true
  }
  triggerUIKitRefresh(targetPtr=0) {
    if(!this.uiKit)return false
    let rcPtr=0
    if(targetPtr) {
      const r=this.objects.get(targetPtr)
      if(r&&(r.base||r.name)==='UIRefreshControl')rcPtr=targetPtr
      else if(r?.refreshControl)rcPtr=r.refreshControl
    }
    if(!rcPtr) {
      const sv=(this.uiKit.scrollViews||[]).find(s=>s?.refreshControlId)
      if(sv)rcPtr=sv.refreshControlId
    }
    if(!rcPtr) {
      for(const [ptr,r] of this.objects) {
        if((r?.base||r?.name)==='UIRefreshControl'){rcPtr=ptr;break}
      }
    }
    if(!rcPtr)return false
    this.begin()
    const ok=this._fireRefreshControl(rcPtr)
    if(ok) {
      if(this.advance)this.advance()
      else this.refreshUIKit()
    }
    return ok
  }
  revealUIKitSwipeActions(cellPtr,revealed=true) {
    const rec=this.objects.get(cellPtr)
    if(!rec||rec.disabled||!(rec.canDeleteRow||rec.trailingSwipeActions?.length))return false
    const open=this.objects.get(this._revealedCell)
    if(open&&open!==rec)open.swipeRevealed=false
    this._revealedCell=revealed?cellPtr:0
    rec.swipeRevealed=!!revealed
    this.begin()
    this.dirty=true
    this.refreshUIKit()
    return true
  }
  scrollUIKit(deltaY,deltaX=0,point) {
    this.begin()
    const changed=this.applyUIKitScroll({deltaX,deltaY,...(point?{x:point.x,y:point.y}:{})})
    if(changed)this.refreshUIKit()
    return changed
  }
  _collectGestureRecognizers(cx,cy,kinds) {
    if(!this.uiKit)return []
    const controller=this.uiKit.controller
    const root=controller?this.objects.get(controller)?.view:0
    if(!root)return []
    const allowed=new Set(kinds)
    const eligible=gPtr=>{
      const rec=this.objects.get(gPtr)
      if(!rec||rec.gestureEnabled===false)return false
      const k=rec.base||rec.name
      return allowed.has(k)&&Array.isArray(rec.gestureTargets)&&rec.gestureTargets.length>0
    }
    const views=[]
    const walk=(ptr,ox,oy)=>{
      const rec=this.objects.get(ptr)
      if(!rec||rec.hidden||rec.disabled||rec.ignoresTouches)return
      const layer=rec.layer?this.objects.get(rec.layer):null
      if(layer?.hidden)return
      const f=rec.frame||{x:0,y:0,width:0,height:0}
      const x=ox+(Number(f.x)||0),y=oy+(Number(f.y)||0)
      const w=Number(f.width)||0,h=Number(f.height)||0
      views.push({ptr,rec,x,y,w,h})
      const off=rec.contentOffset||{x:0,y:0}
      const cxOff=x-(Number(off.x)||0),cyOff=y-(Number(off.y)||0)
      if(Array.isArray(rec.children)) {
        for(const child of rec.children)walk(child,cxOff,cyOff)
      }
    }
    walk(root,0,0)
    const hasPoint=typeof cx==='number'&&Number.isFinite(cx)&&typeof cy==='number'&&Number.isFinite(cy)
    const out=[]
    const seen=new Set()
    const addFrom=vPtr=>{
      const rec=this.objects.get(vPtr)
      if(!rec||!Array.isArray(rec.gestureRecognizers))return
      for(const gPtr of rec.gestureRecognizers) {
        if(!seen.has(gPtr)&&eligible(gPtr)){seen.add(gPtr);out.push(gPtr)}
      }
    }
    if(hasPoint) {
      let hit=null
      for(let i=views.length-1;i>=0;i--) {
        const v=views[i]
        if(cx>=v.x&&cx<=v.x+v.w&&cy>=v.y&&cy<=v.y+v.h){hit=v;break}
      }
      if(hit) {
        for(let cur=hit.ptr,hop=0;cur&&hop<128;hop++) {
          addFrom(cur)
          cur=this.objects.get(cur)?.parent||0
        }
      }
      if(!out.length) {
        for(let i=views.length-1;i>=0;i--) {
          const v=views[i]
          if(cx>=v.x&&cx<=v.x+v.w&&cy>=v.y&&cy<=v.y+v.h)addFrom(v.ptr)
        }
      }
    }
    if(!out.length) {
      for(let i=views.length-1;i>=0;i--)addFrom(views[i].ptr)
    }
    return out
  }
  dispatchUIKitGesture(opts={}) {
    if(!this.uiKit)return false
    const phaseMap={start:1,began:1,move:2,changed:2,end:3,ended:3,cancel:4,cancelled:4}
    const state=typeof opts.phase==='number'?opts.phase:(phaseMap[opts.phase]??2)
    const cx=typeof opts.cx==='number'?opts.cx:opts.center?.x
    const cy=typeof opts.cy==='number'?opts.cy:opts.center?.y
    const kinds=opts.kind==='pinch'?['UIPinchGestureRecognizer']
      :opts.kind==='rotation'?['UIRotationGestureRecognizer']
      :['UIPinchGestureRecognizer','UIRotationGestureRecognizer']
    let list
    if(state===1||!this._activeGestures?.length) {
      list=this._collectGestureRecognizers(cx,cy,kinds)
      if(state===1)this._activeGestures=list.slice()
    } else {
      const allowed=new Set(kinds)
      list=this._activeGestures.filter(p=>{
        const r=this.objects.get(p)
        return r&&r.gestureEnabled!==false&&allowed.has(r.base||r.name)
      })
      if(!list.length)list=this._collectGestureRecognizers(cx,cy,kinds)
    }
    if(state>=3)this._activeGestures=undefined
    if(!list.length)return false
    const now=typeof performance!=='undefined'?performance.now():Date.now()
    let fired=false
    for(const gPtr of list) {
      const rec=this.objects.get(gPtr)
      if(!rec||rec.gestureEnabled===false)continue
      const kind=rec.base||rec.name
      if(typeof cx==='number'&&Number.isFinite(cx))rec.gestureX=cx
      if(typeof cy==='number'&&Number.isFinite(cy))rec.gestureY=cy
      rec.gestureTouchCount=state<=2?2:0
      if(kind==='UIPinchGestureRecognizer') {
        const rawScale=typeof opts.scale==='number'&&Number.isFinite(opts.scale)&&opts.scale>0?opts.scale:1
        if(state===1) {
          rec.gestureScale=rawScale
          rec._lastRawScale=rawScale
          rec._lastGestureTime=now
          rec.gestureVelocity=typeof opts.velocity==='number'&&Number.isFinite(opts.velocity)?opts.velocity:0
        } else {
          const prevRaw=typeof rec._lastRawScale==='number'&&rec._lastRawScale>0?rec._lastRawScale:1
          const curScale=typeof rec.gestureScale==='number'&&Number.isFinite(rec.gestureScale)?rec.gestureScale:prevRaw
          rec.gestureScale=curScale*(rawScale/prevRaw)
          const dt=Math.max(0.001,(now-(rec._lastGestureTime??now))/1000)
          rec.gestureVelocity=typeof opts.velocity==='number'&&Number.isFinite(opts.velocity)?opts.velocity:(rawScale-prevRaw)/dt
          rec._lastRawScale=rawScale
          rec._lastGestureTime=now
        }
      } else if(kind==='UIRotationGestureRecognizer') {
        const rawRot=typeof opts.rotation==='number'&&Number.isFinite(opts.rotation)?opts.rotation:0
        if(state===1) {
          rec.gestureRotation=rawRot
          rec._lastRawRotation=rawRot
          rec._lastGestureTime=now
          rec.gestureVelocity=typeof opts.velocity==='number'&&Number.isFinite(opts.velocity)?opts.velocity:0
        } else {
          const prevRaw=typeof rec._lastRawRotation==='number'?rec._lastRawRotation:0
          const curRot=typeof rec.gestureRotation==='number'&&Number.isFinite(rec.gestureRotation)?rec.gestureRotation:prevRaw
          rec.gestureRotation=curRot+(rawRot-prevRaw)
          const dt=Math.max(0.001,(now-(rec._lastGestureTime??now))/1000)
          rec.gestureVelocity=typeof opts.velocity==='number'&&Number.isFinite(opts.velocity)?opts.velocity:(rawRot-prevRaw)/dt
          rec._lastRawRotation=rawRot
          rec._lastGestureTime=now
        }
      }
      this.begin()
      if(this.ui.fire_gesture(gPtr,state))fired=true
      if(state>=3) {
        delete rec._lastRawScale
        delete rec._lastRawRotation
        delete rec._lastGestureTime
      }
    }
    if(fired) {
      if(this.advance)this.advance()
      else this.refreshUIKit()
    }
    return fired
  }
  dispatchUIKitPinch(opts={}) {
    return this.dispatchUIKitGesture({...opts,kind:'pinch'})
  }
  dispatchUIKitRotation(opts={}) {
    return this.dispatchUIKitGesture({...opts,kind:'rotation'})
  }
  refreshUIKit() {
    this.syncUIKitTextFields()
    if(this.scrollMetrics&&this._lastUIKitScrollGen!==this._scrollGen) {
      this._lastUIKitScrollGen=this._scrollGen
      this.applyUIKitScroll(this.scrollMetrics)
    }
    this.ui.refresh()
  }
  message(superclass=false) {
    const input=this.x(0),obj=superclass?this.ptr(input):input
    if(!(this.uiKit||this.hostedClasses?.size||(obj&&hostedReceiver(this.objName(obj)))))return super.message(superclass)
    const selector=this.string(this.x(1))
    if(!obj||!this.ui.send(obj,selector,superclass,!!this.uiKit))return super.message(superclass,obj,selector)
    const key=normalizedSelectorKey(this.uiKit?.classes.get(obj)?.name||this.objName(obj),selector)
    this.objcCalls.add(key)
    this.options.objc?.(key,this)
  }
  uiMessage(obj,selector) {
    if(!this.ui.message(obj,selector))return false
  }
  normalizeSelector(selector) {
    return iosHelpers.normalize_selector(String(selector??''))
  }
  selectorArity(selector) {
    return Number(iosHelpers.selector_arity(String(selector??'')))
  }
  resolveEdgeInsets(top=0,right=top,bottom=top,left=right) {
    return JSON.parse(iosHelpers.resolve_edge_insets(
      Number(top)||0,Number(right)||0,Number(bottom)||0,Number(left)||0))
  }
  resolveFontMetrics(font={}) {
    const source=font&&typeof font==='object'?font:{}
    let weight=400
    if(typeof source.weight==='string') {
      weight=Number(iosHelpers.font_weight(source.weight))
    } else if(typeof source.weight==='number'&&Number.isFinite(source.weight)) {
      weight=Number(iosHelpers.font_weight_clamp(Math.round(source.weight)))
    } else if(source.traits?.bold) {
      weight=Number(iosHelpers.font_weight_clamp(700))
    }
    const size=Number(source.size??source.pointSize??17)
    const style=typeof source.style==='string'?source.style:(source.traits?.italic?'italic':'normal')
    const styleCode=Number(iosHelpers.font_style_kind(style))
    const scale=Number(source.scale)
    return JSON.parse(iosHelpers.font_metrics(
      Number.isFinite(size)?size:17,
      weight,
      styleCode,
      Number.isFinite(scale)&&scale>0?scale:1))
  }
  defaultFontSize(styleTag=0) {
    return Number(iosHelpers.font_default_size(styleTag))
  }
  dispatch(name) {
    if(name===swipeCompletionSymbol) {
      const block=this.x(0)
      const performed=Number(this.reg(1))!==0
      const cellPtr=block?this.ptr(block+32):0
      this._lastSwipeActionCompleted={cellPtr,performed}
      if(cellPtr) {
        const rec=this.objects.get(cellPtr)
        if(rec)rec.swipeRevealed=false
      }
      this.dirty=true
      return
    }
    if(name.startsWith('_$s9PencilKit')&&pencilKitImport(this,name))return
    if(!this.ui.import(name))return super.dispatch(name)
  }
}
