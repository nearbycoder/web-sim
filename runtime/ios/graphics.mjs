import { encode } from 'fast-png'
import { imageFromData } from './image-codecs.mjs'

// UIKit runs its drawing block synchronously. Keep only the commands for the
// current object, so nesting a renderer cannot overwrite a parent context.
const rgba=(color='')=>{
  if(color.startsWith('#')&&/^#[0-9a-f]{6}$/i.test(color))return [...color.slice(1).match(/../g).map(x=>parseInt(x,16)),1]
  const components=color.match(/[\d.]+/g)?.map(Number)
  return components?.length===4?components:[0,0,0,color==='transparent'?0:1]
}
const css=color=>'rgba('+color.join(',')+')'
const clamp=(value,max)=>Math.min(max,Math.max(0,value))
const black=[0,0,0,1]
const palette={whiteColor:'#ffffff',blackColor:'#000000',darkGrayColor:'#555555',clearColor:'transparent'}

function size(renderer) {
  const scale=renderer.scale||1
  const width=Math.ceil(renderer.width*scale),height=Math.ceil(renderer.height*scale)
  if(!(width>0&&height>0&&width<=8192&&height<=8192&&width*height<=4194304))
    throw new Error('UIGraphics renderer exceeds the image size limit')
  return {width,height,scale}
}

function textLines(op,measure) {
  const lines=[]
  for(const row of op.text.split(/\r?\n/)) {
    if(!op.width||measure(row)<=op.width)lines.push(row)
    else {
      let current=''
      for(const word of row.split(/\s+/)) {
        const next=current?current+' '+word:word
        if(current&&measure(next)>op.width){lines.push(current);current=word}
        else current=next
      }
      lines.push(current)
    }
  }
  return op.height?lines.slice(0,Math.floor(op.height/(op.size*1.2))):lines
}

function canvasImage(canvas,renderer,commands) {
  const ctx=canvas.getContext('2d',{willReadFrequently:true})
  ctx.scale(renderer.scale||1,renderer.scale||1)
  ctx.translate(-renderer.x,-renderer.y)
  for(const op of commands) {
    if(op.gradient){
      const gradient=ctx.createLinearGradient(...op.line)
      for(const {offset,color} of op.gradient)gradient.addColorStop(offset,css(color))
      ctx.fillStyle=gradient
      ctx.fillRect(renderer.x,renderer.y,renderer.width,renderer.height)
      continue
    }
    ctx.fillStyle=ctx.strokeStyle=css(op.color)
    if(op.text!==undefined) {
      ctx.font=op.size+'px '+(op.family==='monospace'?'monospace':'sans-serif')
      ctx.textBaseline='top'
      let y=op.y
      for(const line of textLines(op,t=>ctx.measureText(t).width)) {
        ctx.fillText(line,op.x,y)
        y+=op.size*1.2
      }
    } else {
      ctx.beginPath()
      if(op.rect)ctx.roundRect(...op.rect,op.radius||0)
      for(const [move,x,y] of op.points||[])move?ctx.moveTo(x,y):ctx.lineTo(x,y)
      if(op.stroke){ctx.lineWidth=op.stroke;ctx.stroke()}
      else ctx.fill()
    }
  }
  const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data
  return new Uint8Array(pixels.buffer,pixels.byteOffset,pixels.byteLength)
}

// Standalone Node tests have no OffscreenCanvas or system fonts. Preserve
// bitmap dimensions, fills and straight strokes for these headless callers.
function rasterImage({width,height,scale},renderer,commands) {
  const pixels=new Uint8Array(width*height*4)
  let budget=16777216
  for(const op of commands) {
    if(op.gradient){
      if((budget-=width*height)<0)throw new Error('Excessive image overdraw')
      const [x,y,u,v]=op.line,dx=u-x,dy=v-y,den=dx*dx+dy*dy||1
      for(let j=0;j<height;j++)for(let i=0;i<width;i++){
        const t=clamp((((i+.5)/scale+renderer.x-x)*dx+((j+.5)/scale+renderer.y-y)*dy)/den,1)
        let k=1
        while(k<op.gradient.length-1&&op.gradient[k].offset<t)k++
        const a=op.gradient[k-1],b=op.gradient[k],f=clamp((t-a.offset)/(b.offset-a.offset||1),1)
        for(let c=0;c<4;c++)pixels[4*(j*width+i)+c]=Math.round((a.color[c]+(b.color[c]-a.color[c])*f)*(c===3?255:1))
      }
      continue
    }
    const [r,g,b,a]=op.color
    const paint=(x,y,w,h)=>{
      const left=clamp(Math.round((x-renderer.x)*scale),width),right=clamp(Math.round((x+w-renderer.x)*scale),width)
      const top=clamp(Math.round((y-renderer.y)*scale),height),bottom=clamp(Math.round((y+h-renderer.y)*scale),height)
      budget-=(right-left)*(bottom-top)
      if(budget<0)throw new Error('Excessive image overdraw')
      for(let j=top;j<bottom;j++)for(let i=left;i<right;i++){
        const p=4*(j*width+i),under=pixels[p+3]/255*(1-a),alpha=a+under
        if(!alpha)continue
        pixels[p]=Math.round((r*a+pixels[p]*under)/alpha)
        pixels[p+1]=Math.round((g*a+pixels[p+1]*under)/alpha)
        pixels[p+2]=Math.round((b*a+pixels[p+2]*under)/alpha)
        pixels[p+3]=Math.round(alpha*255)
      }
    }
    if(op.rect)paint(...op.rect)
    if(op.points&&op.stroke)for(let i=1;i<op.points.length;i++) {
      const [move,x,y]=op.points[i], [,u,v]=op.points[i-1]
      if(move)continue
      const steps=Math.max(1,Math.ceil(Math.max(Math.abs(x-u),Math.abs(y-v))*scale))
      if((budget-=steps)<0)throw new Error('Excessive path length')
      for(let p=0;p<=steps;p++)paint(u+(x-u)*p/steps-op.stroke/2,v+(y-v)*p/steps-op.stroke/2,op.stroke,op.stroke)
    }
  }
  return pixels
}

export function renderPNG(renderer,commands) {
  const dims=size(renderer),{width,height}=dims
  const data=typeof OffscreenCanvas==='undefined'?rasterImage(dims,renderer,commands):
    canvasImage(new OffscreenCanvas(width,height),renderer,commands)
  return encode({width,height,channels:4,depth:8,data})
}

function pdfPage(renderer,commands) {
  const lines=['q','1 0 0 -1 '+(-renderer.x)+' '+(renderer.height+renderer.y)+' cm']
  for(const op of commands) {
    const rgb=op.color.slice(0,3).map(v=>(v/255).toFixed(4)).join(' ')
    lines.push(rgb+(op.stroke?' RG':' rg'))
    if(op.text!==undefined) {
      let y=op.y+op.size
      for(const line of textLines(op,t=>t.length*op.size*0.52)) {
        const text=line.replace(/[^\x20-\x7E]/g,'?').replace(/[()\\]/g,'\\$&')
        lines.push('BT /F1 '+op.size+' Tf 1 0 0 -1 '+op.x+' '+y+' Tm ('+text+') Tj ET')
        y+=op.size*1.2
      }
    } else {
      if(op.rect)lines.push(op.rect.join(' ')+' re')
      for(const [move,x,y] of op.points||[])lines.push(x+' '+y+(move?' m':' l'))
      lines.push(op.stroke?op.stroke+' w S':'f')
    }
  }
  return lines.join('\n')+'\nQ\n'
}

// Use ASCII throughout so stream lengths and xref offsets are byte offsets.
// Each page references the same standard PDF font and needs no external files.
export function renderPDF(renderer,pages) {
  size(renderer)
  const children=pages.map((_,i)=>(4+i*2)+' 0 R').join(' ')
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids ['+children+'] /Count '+pages.length+' >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']
  for(const commands of pages) {
    const stream=pdfPage(renderer,commands),contents=objects.length+2
    objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 '+renderer.width+' '+renderer.height+
      '] /Resources << /Font << /F1 3 0 R >> >> /Contents '+contents+' 0 R >>',
      '<< /Length '+stream.length+' >>\nstream\n'+stream+'endstream')
  }
  let pdf='%PDF-1.4\n',xref='xref\n0 '+(objects.length+1)+'\n0000000000 65535 f \n'
  objects.forEach((body,i)=>{
    xref+=String(pdf.length).padStart(10,'0')+' 00000 n \n'
    pdf+=(i+1)+' 0 obj\n'+body+'\nendobj\n'
  })
  return new TextEncoder().encode(pdf+xref+'trailer\n<< /Size '+(objects.length+1)+' /Root 1 0 R >>\nstartxref\n'+pdf.length+'\n%%EOF\n')
}

function render(g,renderer,block,pdf) {
  size(renderer)
  const previous=g.graphics,context={pages:[],ops:0,fill:black,stroke:black}
  const object=g.object(pdf?'UIGraphicsPDFRendererContext':'UIGraphicsImageRendererContext')
  g.graphics=context
  try {g.call(g.ptr(block+16),{0:block,1:object,21:0})}
  finally {g.graphics=previous}
  const pages=context.pages.length?context.pages:[[]]
  return pdf?g.object('NSData',renderPDF(renderer,pages)):
    g.object('UIImage',{png:renderPNG(renderer,pages[0]),width:renderer.width,height:renderer.height})
}

const scalars=(g,n)=>Array.from({length:n},(_,i)=>{
  const number=g.double(i)
  if(!Number.isFinite(number)||Math.abs(number)>1e6)throw new Error('Invalid UIKit drawing coordinate')
  return number
})

function draw(ctx,op) {
  if(!ctx)return
  if((ctx.ops+=op.points?.length||op.text?.length||1)>65536)throw new Error('UIGraphics command limit reached')
  if(!ctx.pages.length)ctx.pages.push([])
  ctx.pages.at(-1).push(op)
}

export function graphicsMessage(g,name,obj,selector,value) {
  const ctx=g.graphics
  if(name==='UIImage') {
    if(selector==='initWithData:'||selector==='initWithCGImage:'){
      const source=g.objects.get(g.x(2))
      const image=selector==='initWithData:'?imageFromData(source?.value):source?.name==='CGImage'&&source.value
      if(!image)return g.ret(0)
      g.objects.get(obj).value=image
      return g.ret(obj)
    }
    if(selector==='size'){g.double(0,value?.width||0);g.double(1,value?.height||0);return}
    if(selector==='scale')return g.double(0,1)
  }
  if(name==='UIColor'||name.startsWith('UIColor.')) {
    if(selector==='CGColor')return g.ret(g.object('CGColor',value))
    if(selector==='getRed:green:blue:alpha:') {
      if(typeof value!=='string')return g.ret(0)
      const color=rgba(value)
      for(let i=0;i<4;i++) {
        const out=g.x(2+i)
        if(out)g.write(out,new Uint8Array(new Float64Array([i===3?color[i]:color[i]/255]).buffer))
      }
      return g.ret(1)
    }
    if(Object.hasOwn(palette,selector))return g.ret(g.object('UIColor',palette[selector]))
    if(selector==='colorWithAlphaComponent:'){
      const color=rgba(value)
      color[3]=clamp(g.double(0),1)
      return g.ret(g.object('UIColor',css(color)))
    }
    if(selector==='setFill'||selector==='setStroke') {
      if(ctx)ctx[selector==='setFill'?'fill':'stroke']=rgba(value)
      return
    }
  }
  if(name==='UIGraphicsImageRendererFormat'&&selector==='setScale:') {
    g.objects.get(obj).value={scale:g.double(0)}
    return
  }
  if(name==='UIGraphicsImageRenderer'||name==='UIGraphicsPDFRenderer') {
    if(['initWithSize:','initWithSize:format:','initWithBounds:','initWithBounds:format:'].includes(selector)) {
      const [x,y,width,height]=selector.startsWith('initWithSize')?[0,0,...scalars(g,2)]:scalars(g,4)
      const scale=selector.endsWith('format:')?g.objects.get(g.x(2))?.value?.scale:1
      g.objects.get(obj).value={x,y,width,height,scale:scale||1}
      return g.ret(obj)
    }
    if(selector==='imageWithActions:'||selector==='PNGDataWithActions:'||selector==='PDFDataWithActions:'){
      const output=render(g,value,g.x(2),selector==='PDFDataWithActions:')
      return g.ret(selector==='PNGDataWithActions:'?g.object('NSData',g.objects.get(output).value.png):output)
    }
  }
  if(name==='UIGraphicsPDFRendererContext'&&selector==='beginPage'){
    if(ctx.pages.length>=64)throw new Error('UIGraphics page limit reached')
    ctx.pages.push([])
    return
  }
  if(name.startsWith('UIGraphics')&&selector==='CGContext')return g.ret(obj)
  if(name.startsWith('UIGraphics')&&selector==='fillRect:')return draw(ctx,{color:ctx?.fill,rect:scalars(g,4)})
  if(name==='UIBezierPath') {
    switch(selector) {
      case 'init':g.objects.get(obj).value={points:[]};return g.ret(obj)
      case 'bezierPathWithRoundedRect:cornerRadius:':
      case 'bezierPathWithRect:':
        return g.ret(g.object(name,{rect:scalars(g,4),radius:selector.includes('Radius')?Math.max(0,g.double(4)):0}))
      case 'setLineWidth:':value.lineWidth=scalars(g,1)[0];return
      case 'moveToPoint:':case 'addLineToPoint:':
        if(value.points.length>=8192)throw new Error('UIBezierPath point limit reached')
        value.points.push([selector==='moveToPoint:',...scalars(g,2)])
        return
      case 'fill':case 'stroke':
        return draw(ctx,{...value,points:value.points?.slice(),stroke:selector==='stroke'?(value.lineWidth||1):0,color:ctx?.[selector]})
    }
  }
  if(name==='NSString'&&(selector==='drawAtPoint:withAttributes:'||selector==='drawInRect:withAttributes:')) {
    const attrs=g.objects.get(g.x(2))?.value||{},font=attrs.NSFontAttributeName
    const [x,y,width,height]=scalars(g,selector.startsWith('drawAt')?2:4)
    return draw(ctx,{text:value,x,y,width,height,size:clamp(font?.size||12,1024),family:font?.family,
      color:rgba(attrs.NSForegroundColorAttributeName)})
  }
  return false
}

export function createGradient(g) {
  const colors=g.objects.get(g.x(1))?.value,locations=g.x(2)
  if(!Array.isArray(colors)||colors.length<2||colors.length>64)return g.ret(0)
  const stops=colors.map((color,i)=>({
    color:rgba(color),offset:locations?g.view(locations+i*8,8).getFloat64(0,true):i/(colors.length-1),
  }))
  if(stops.some(({offset},i)=>!(offset>=0&&offset<=1)||i&&stops[i-1].offset>offset))return g.ret(0)
  return g.ret(g.object('CGGradient',stops))
}

export function linearGradient(g) {
  const gradient=g.objects.get(g.x(1))?.value
  if(!gradient)return
  draw(g.graphics,{gradient,line:scalars(g,4),color:gradient[0].color})
}
