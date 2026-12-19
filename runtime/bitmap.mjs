import jpeg from 'jpeg-js'
import {decode as decodePNG,encode as encodePNG} from 'fast-png'
import {assetRules as oil,imageInput,pixelBuffer} from './assets.mjs'

const MAX_DISPLAY_PIXELS = 4194304

function toBase64(bytes) {
  let value=bytes.toBase64?.()
  if(value!==undefined)return value
  value=''
  for(let i=0;i<bytes.length;i+=12288)value+=btoa(String.fromCharCode(...bytes.subarray(i,i+12288)))
  return value
}

function pngToRGBA(decoded) {
  const {width,height,channels,data}=decoded
  const out=new Uint8Array(width*height*4)
  if(channels===4) {out.set(data);return out}
  for(let i=0,p=0,q=0;i<width*height;i++,p+=channels,q+=4) {
    if(channels===3) {out[q]=data[p];out[q+1]=data[p+1];out[q+2]=data[p+2];out[q+3]=255}
    else if(channels===2) {out[q]=out[q+1]=out[q+2]=data[p];out[q+3]=data[p+1]}
    else {out[q]=out[q+1]=out[q+2]=data[p];out[q+3]=255}
  }
  return out
}

function scaledThumbnail(rgba,width,height,limit=96) {
  const scale=Math.min(1,limit/Math.max(width,height))
  const tw=Math.max(1,Math.round(width*scale)),th=Math.max(1,Math.round(height*scale))
  const out=new Uint8Array(tw*th*4)
  for(let y=0;y<th;y++) {
    const sy=Math.min(height-1,Math.floor(y*height/th))
    for(let x=0;x<tw;x++) {
      const sx=Math.min(width-1,Math.floor(x*width/tw))
      const src=(sy*width+sx)*4,dst=(y*tw+x)*4
      out[dst]=rgba[src];out[dst+1]=rgba[src+1];out[dst+2]=rgba[src+2];out[dst+3]=rgba[src+3]
    }
  }
  return 'data:image/png;base64,'+toBase64(encodePNG({width:tw,height:th,channels:4,depth:8,data:out}))
}

function largePngFromData(bytes) {
  if(bytes.length<24||bytes.length>oil.max_bytes())return
  if(bytes[0]!==0x89||bytes[1]!==0x50||bytes[2]!==0x4e||bytes[3]!==0x47||
     bytes[4]!==0x0d||bytes[5]!==0x0a||bytes[6]!==0x1a||bytes[7]!==0x0a)return
  const view=new DataView(bytes.buffer,bytes.byteOffset,24)
  if(view.getUint32(8)!==13||view.getUint32(12)!==0x49484452)return
  const width=view.getUint32(16),height=view.getUint32(20)
  if(!(width>0&&width<=4096&&height>0&&height<=4096&&width*height<=MAX_DISPLAY_PIXELS))return
  try {
    const decoded=decodePNG(bytes)
    if(decoded.width!==width||decoded.height!==height)return
    const rgba=pngToRGBA(decoded)
    return {png:bytes,width,height,thumbnail:scaledThumbnail(rgba,width,height)}
  } catch {
    return
  }
}

// A decoded PNG borrows the shared Oil staging area. Consume the pixels
// synchronously or copy them before making another image request.
export function imageFromData(bytes) {
  if(!(bytes instanceof Uint8Array))return
  const kind=imageInput(bytes,oil.image_kind)
  if(kind)return {[kind]:bytes,width:oil.width(),height:oil.height()}
  return largePngFromData(bytes)
}

export function valid(image) {
  return image&&Number.isSafeInteger(image.width)&&Number.isSafeInteger(image.height)&&oil.valid(image.width,image.height)
}

export function decodeImage(image) {
  try {
    let decoded
    if(image.png) {
      if(oil.valid(image.width,image.height)) {
        imageInput(image.png,oil.decode_png,false)
        decoded=pixelBuffer()
      } else if(image.width>0&&image.height>0&&image.width*image.height<=MAX_DISPLAY_PIXELS) {
        const parsed=decodePNG(image.png)
        decoded={width:parsed.width,height:parsed.height,channels:4,data:pngToRGBA(parsed)}
      }
    } else if(image.jpeg?.length<=oil.max_bytes()) {
      decoded=jpeg.decode(image.jpeg,{
        useTArray:true,maxMemoryUsageInMB:32,maxResolutionInMP:oil.max_pixels()/1e6,tolerantDecoding:false,
      })
    }
    if(decoded?.width===image.width&&decoded.height===image.height)return decoded
  } catch {
    // A malformed or unsupported image has no decoded representation.
  }
}
