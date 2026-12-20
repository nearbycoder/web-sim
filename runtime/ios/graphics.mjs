import { recordScope, fullWord, doubleBits } from './oil.mjs'
import makeGraphics from '../wasm/graphics.mjs'
import makeUIKit from '../wasm/uikit.mjs'
import { encode } from 'fast-png'
import {
  createCGImage,
  decodePixels,
  imageFromData,
  imagePixelDimensions,
  imageRepresentation,
  tintImage,
} from './image-codecs.mjs'

// Oil decodes the RGB bytes and locates the untouched decimal suffix.
// Only conversion to and from a host IEEE double happens on this side.
function channels(value,packed) {
  const alpha=packed>>>24
  return [packed&255,(packed>>>8)&255,(packed>>>16)&255,
    alpha<2?1-alpha:Number(value.slice(alpha,-1))]
}
export const rgba=(value='')=>Array.isArray(value)?[value[0]??0,value[1]??0,value[2]??0,value[3]??1]:channels(typeof value==='string'?value:'',traits.decode_color(typeof value==='string'?value:''))
const css=color=>'rgba('+color.join(',')+')'
const {host,refs,pin,get}=recordScope(()=>request.g)
export const traits=makeUIKit({
  named_color(selector) {
    const {g}=request
    const ref=g.sharedObject('UIColor.'+selector),record=g.objects.get(ref)
    // A retained UIColor resolves against the receiving guest's live style.
    if(!('value' in record)||record.value===undefined)
      Object.defineProperty(record,'value',{get:()=>traits.color(selector,g.options.dark)})
    reply(ref)
  },
  cg_color:()=>reply(request.g.object('CGColor',request.value)),
  color_register:host.reg,reply_color:reply,
  store_component:(p,lo,hi)=>request.g.put(p,fullWord(lo,hi)),
  decimal_alpha:offset=>doubleBits(Number(request.value.slice(offset,-1))),
  context_color(stroke,packed) {
    const {ctx,value}=request
    if(ctx)ctx[stroke?'stroke':'fill']=channels(value,packed)
  },
  alpha_bits:()=>request.g.reg('D0'),
  adjusted_color(rgb,alpha) {
    const {g,obj}=request,a=alpha===2?g.double(0):alpha
    const parent=g.objects.get(obj)
    const desc=parent&&Object.getOwnPropertyDescriptor(parent,'value')
    if(desc?.get) {
      const ref=g.object('UIColor')
      Object.defineProperty(g.objects.get(ref),'value',{
        configurable:true,enumerable:true,
        get:()=>{const c=rgba(parent.value);c[3]=a;return css(c)}
      })
      return reply(ref)
    }
    const color=channels('',rgb)
    color[3]=a
    reply(g.object('UIColor',css(color)))
  },
})

// Oil's fixed-point ABI preserves six decimal places for coordinates
// and opacity. Non-finite guest doubles become an out-of-range sentinel.
const payload=1024,output=262144
let job,decoder
function canvasString(start,count) {
  decoder??=new TextDecoder('utf-16le',{ignoreBOM:true})
  return decoder.decode(graphics.bytes.subarray(payload*8+2*start,payload*8+2*(start+count)))
}

// A draw block can enter another renderer. Keep the current receiver on
// the JS call stack, with no partially rendered output in the workspace.
let request
function withGuest(g,obj,value,action,...args) {
  const previous=request,mark=refs.length
  request={g,obj,value,ctx:g.graphics}
  try {return action(...args)===false?false:request.result}
  finally {request=previous;refs.length=mark}
}
function reply(ref) {request.result=request.g.ret(ref)}
const graphics=makeGraphics({
  ...host,
  receiver_value:()=>pin(request.value),current_context:()=>pin(request.ctx),
  argument_object:()=>pin(request.g.objects.get(request.g.x(2))),
  assign_value:i=>{request.g.objects.get(request.obj).value=get(i)},
  reply,reply_self:()=>reply(request.obj),
  double_result:(i,v)=>request.g.double(i,get(v)),
  stored_double:slot=>pin(doubles[slot]),
  device_rgb:()=>request.g.sharedObject('CGColorSpace','DeviceRGB'),
  cg_image:i=>pin(createCGImage(get(i))),
  decode_pixels:i=>pin(decodePixels(get(i))),
  stage_pixels:(i,start,n,dest)=>graphics.bytes.set(get(i).subarray(start,start+n),dest),
  image_size:i=>pin(imagePixelDimensions(get(i))),
  tinted_image:(i,c)=>pin(tintImage(get(i),get(c))),
  encode_image:(i,png,quality)=>pin(imageRepresentation(get(i),png,get(quality))),
  bundle_entry:(i,ext,locale,scale)=>pin(request.g.bundleResources?.resource(get(i),ext,'',get(locale),get(scale))),
  bundle_bytes:path=>pin(request.g.bundleResources?.imageBytes(get(path))),
  assign_fields:(dest,src)=>Object.assign(get(dest),get(src)),
  cosine:i=>doubleBits(Math.cos(get(i))),
  sine:i=>doubleBits(Math.sin(get(i))),
  tangent:i=>doubleBits(Math.tan(get(i))),
  decimal:(value,scale)=>pin(value/scale),
  rgba:i=>pin(rgba(get(i))),decode_image:i=>pin(imageFromData(get(i))),
  draw_block(i,object) {
    const {g}=request,previous=g.graphics,block=g.x(2)
    g.graphics=get(i)
    try {g.call(g.ptr(block+16),{0:block,1:object,21:0})}
    finally {g.graphics=previous}
  },
  replay_pages:(renderer,pages,pdf)=>pin(replay(get(renderer),pdf?get(pages):[get(pages)[0]],pdf)),
  select_command:op=>{job.op=get(op)},
  canvas_path() {
    job.ctx.fillStyle=job.ctx.strokeStyle=css(job.op.color)
    job.ctx.beginPath()
  },
  canvas_rect:radius=>job.ctx.roundRect(...job.op.rect,radius/1e6),
  canvas_move:(x,y)=>job.ctx.moveTo(x/1e6,y/1e6),
  canvas_line:(x,y)=>job.ctx.lineTo(x/1e6,y/1e6),
  canvas_fill:()=>job.ctx.fill(),
  canvas_stroke(width) {
    job.ctx.lineWidth=width/1e6
    job.ctx.stroke()
  },
  canvas_gradient:()=>{job.gradient=job.ctx.createLinearGradient(...job.op.line)},
  canvas_stop:(i,offset)=>job.gradient.addColorStop(offset/1e9,css(job.op.gradient[i].color)),
  canvas_shade() {
    const {x=0,y=0,width,height}=job.renderer
    job.ctx.fillStyle=job.gradient
    job.ctx.fillRect(x,y,width,height)
  },
  canvas_layer(width,height) {
    if(typeof OffscreenCanvas==='undefined')return false
    const {x=0,y=0,scale=1}=job.renderer
    const ctx=job.ctx??=new OffscreenCanvas(width,height).getContext('2d',{willReadFrequently:true})
    ctx.resetTransform()
    ctx.clearRect(0,0,width,height)
    ctx.scale(scale||1,scale||1)
    ctx.translate(-x,-y)
    if(job.op.ctm)ctx.transform(...job.op.ctm)
    return true
  },
  canvas_pixels:(x,y,w,h,to)=>graphics.bytes.set(job.ctx.getImageData(x,y,w,h).data,to),
  canvas_font(size) {
    job.ctx.fillStyle=css(job.op.color)
    job.ctx.font=size/1e6+'px '+(job.op.family==='monospace'?'monospace':'sans-serif')
    job.ctx.textBaseline='top'
  },
  canvas_measure:(start,count)=>{
    const n=Math.round(job.ctx.measureText(canvasString(start,count)).width*1e6)
    return Number.isSafeInteger(n)?n:Number.MAX_SAFE_INTEGER
  },
  canvas_text:(start,count,x,y)=>job.ctx.fillText(canvasString(start,count),x/1e6,y/1e6),
})
const doubles=new Float64Array(graphics.bytes.buffer,graphics.bytes.byteOffset,payload+8192*3)

function replay(renderer,pages,pdf,raw=false) {
  const {x=0,y=0}=renderer,scale=renderer.scale||1
  const canvas=!pdf&&typeof OffscreenCanvas!=='undefined'
  const previous=job,mark=refs.length
  job={renderer,pages}
  try {
    const rendererRef=pin(renderer),dims=graphics.surface_dimensions(rendererRef)
    const width=dims>>>16,height=dims&65535
    const page=pin(pages[0])
    const software=!pdf&&graphics.requires_software(page,canvas)
    if(canvas&&!software) {
      job.ctx=new OffscreenCanvas(width,height).getContext('2d',{willReadFrequently:true})
      job.ctx.scale(scale,scale)
      job.ctx.translate(-x,-y)
    }
    const length=software?graphics.replay_software(rendererRef,page,dims):
      graphics.replay_surface(pdf?2:canvas?1:0,rendererRef,pin(pages),dims)
    if(pdf)return graphics.bytes.slice(output,output+length)
    const pixels=job.ctx&&!software?job.ctx.getImageData(0,0,width,height).data:
      graphics.bytes.subarray(output,output+4*width*height)
    const data=new Uint8Array(pixels.buffer,pixels.byteOffset,pixels.byteLength)
    // The target may outlive the shared Oil workspace and a second draw.
    if(raw)return data.slice()
    return encode({width,height,channels:4,depth:8,data})
  } finally {job=previous;refs.length=mark}
}

export const renderPNG=(renderer,commands)=>replay(renderer,[commands],false)
export const renderRGBA=(renderer,commands)=>replay(renderer,[commands],false,true)
export const renderPDF=(renderer,pages)=>replay(renderer,pages,true)

export function graphicsMessage(g,name,obj,selector,value,color=traits.color_receiver(name)) {
  if(color) {
    const available=typeof value==='string'
    return withGuest(g,obj,value,traits.color_message,name,selector,available?value:'',available,g.options.dark)
  }
  return withGuest(g,obj,value,graphics.message,name,selector,g.graphics?.ops||0,value?.points?.length??value?.length??0)
}

export function createGradient(g) {
  return withGuest(g,0,g.objects.get(g.x(1))?.value,graphics.create_gradient,g.x(2))
}

export function linearGradient(g) {
  const gradient=g.objects.get(g.x(1))?.value
  return withGuest(g,0,gradient,graphics.linear_gradient,g.graphics?.ops||0)
}

export function graphicsDispatch(g,name) {
  // This hook runs for every import. Skip unrelated frameworks before
  // marshalling the symbol into the synchronous Oil entry.
  if(!name.startsWith('_CG')&&!name.startsWith('_UIGraphics')&&!name.startsWith('_$sSo12CGContextRef'))return false
  return withGuest(g,0,undefined,graphics.dispatch,name)!==false
}
