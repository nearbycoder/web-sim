import jpeg from 'jpeg-js'
import {decode as decodePNG,encode as encodePNG} from 'fast-png'
import {assetRules as oil,imageInput,pixelBuffer} from './assets.mjs'
import makeRuntimeHelpers from './wasm/runtime-helpers.mjs'

const MAX_DISPLAY_PIXELS = 4194304
// runtime/wasm/runtime-helpers.mjs exposes a 16 MiB scratch input and a
// 16 MiB byte workspace. Larger inputs use the pure JS fallback so they can
// neither overflow the scratch area nor be silently truncated on output.
const MAX_HELPER_BYTES = 16777216

let runtimeHelpers, textDecoder
function helpers() {
  return runtimeHelpers ??= makeRuntimeHelpers({})
}
function decodeText(bytes) {
  return (textDecoder ??= new TextDecoder()).decode(bytes)
}

function toBase64(bytes) {
  if(bytes instanceof Uint8Array) {
    const expected=Math.ceil(bytes.length/3)*4
    if(bytes.length<=MAX_HELPER_BYTES&&expected<=MAX_HELPER_BYTES) {
      try {
        const helper=helpers()
        const length=helper.base64_encode(bytes)
        if(length===expected)return decodeText(helper.bytes.subarray(0,length))
      } catch {
        // Fall through to the browser/Node-compatible encoder.
      }
    }
  }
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
  const outputBytes=tw*th*4
  if(rgba instanceof Uint8Array&&Number.isSafeInteger(width)&&Number.isSafeInteger(height)&&
     width>0&&height>0&&width*height<=MAX_DISPLAY_PIXELS&&
     rgba.length<=MAX_HELPER_BYTES&&outputBytes<=MAX_HELPER_BYTES) {
    try {
      const helper=helpers()
      const scaledLength=helper.rgba_scale(rgba,width,height,tw,th)
      if(scaledLength===outputBytes&&scaledLength<=helper.bytes.length) {
        const scaled=helper.bytes.slice(0,scaledLength)
        const pngLength=helper.png_from_rgba(tw,th,scaled)
        if(pngLength>0&&pngLength<=helper.bytes.length) {
          const png=helper.bytes.slice(0,pngLength)
          const base64Length=helper.base64_encode(png)
          if(base64Length===Math.ceil(png.length/3)*4&&base64Length<=helper.bytes.length) {
            return 'data:image/png;base64,'+decodeText(helper.bytes.subarray(0,base64Length))
          }
        }
      }
    } catch {
      // Oversized or unavailable helper: fall back to the JS encoder.
    }
  }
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
  if(bytes instanceof Uint8Array&&bytes.length<=MAX_HELPER_BYTES) {
    try {
      const helper=helpers()
      const length=helper.png_thumbnail_data_url(bytes,96)
      if(length>0&&length<=helper.bytes.length) {
        return {png:bytes,width,height,thumbnail:decodeText(helper.bytes.subarray(0,length))}
      }
    } catch {
      // Fall back to the JS codec for oversized or unsupported inputs.
    }
  }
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
        let parsed
        if(image.png instanceof Uint8Array&&Number.isSafeInteger(image.width)&&Number.isSafeInteger(image.height)&&
           image.png.length<=MAX_HELPER_BYTES&&image.width*image.height*4<=MAX_HELPER_BYTES) {
          try {
            const helper=helpers()
            const length=helper.png_decode(image.png)
            if(length===image.width*image.height*4&&length<=helper.bytes.length&&
               helper.png_width(image.png)===image.width&&helper.png_height(image.png)===image.height) {
              parsed={width:image.width,height:image.height,channels:4,data:helper.bytes.slice(0,length)}
            }
          } catch {
            // Fall back to the JS decoder for oversized or unsupported PNGs.
          }
        }
        if(!parsed) {
          const raw=decodePNG(image.png)
          parsed={width:raw.width,height:raw.height,channels:4,data:pngToRGBA(raw)}
        }
        decoded=parsed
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
