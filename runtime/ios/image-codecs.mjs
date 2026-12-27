import jpeg from 'jpeg-js'
import {encode,decode as decodePNGFast} from 'fast-png'
import {unzlibSync} from 'fflate'
import {assetRules as oil,imageInput,pixelBuffer} from '../assets.mjs'
import {encodedResource} from './resources.mjs'
import {doubleBits} from './oil.mjs'
import makeIoSCodecs from '../wasm/ios-codecs.mjs'

import {decodeImage as bitmapDecodeImage,valid} from '../bitmap.mjs'
export {valid} from '../bitmap.mjs'

// The Blood image codec owns format probing, header metadata, EXIF transforms
// and PNG encode/decode. Its 8 MiB byte workspace is shared by every call, so
// results are copied out before the next invocation. Larger inputs fall back
// to the host codecs; the Wasm scratch buffer is sized once when first needed.
const codecs=makeIoSCodecs({})
const WS_PTR=codecs.bytes.byteOffset
const WS_BYTES=codecs.bytes.length
let scratch=0,scratchCap=0

function asUint8Array(value) {
  if(value instanceof Uint8Array)return value
  if(ArrayBuffer.isView(value)&&value.BYTES_PER_ELEMENT===1)
    return new Uint8Array(value.buffer,value.byteOffset,value.byteLength)
  return null
}

function scratchFor(input) {
  const n=input.length
  if(n>WS_BYTES)return 0
  if(!scratch||n>scratchCap) {
    const cap=n>65536?WS_BYTES:65536
    let ptr=0
    try {ptr=codecs.raw.blood_alloc(cap,16)>>>0} catch {return 0}
    if(!ptr)return 0
    scratch=ptr
    scratchCap=cap
  }
  if(n) {
    try {new Uint8Array(codecs.raw.memory.buffer).set(input,scratch)} catch {return 0}
  }
  return scratch
}

function workspaceBytes(length) {
  const n=Number(length)
  if(!Number.isSafeInteger(n)||n<0||n>WS_BYTES)return null
  return codecs.bytes.slice(0,n)
}

function rawImageFormat(bytes) {
  const input=asUint8Array(bytes)
  if(!input||input.length>WS_BYTES)return 0
  const ptr=scratchFor(input)
  if(!ptr)return 0
  try {return Number(codecs.raw.image_format(ptr,input.length))} catch {return 0}
}

function rawImageDimensions(bytes) {
  const input=asUint8Array(bytes)
  if(!input||input.length>WS_BYTES)return {width:0,height:0}
  const ptr=scratchFor(input)
  if(!ptr)return {width:0,height:0}
  try {
    const packed=codecs.raw.image_dimensions(ptr,input.length)
    return {width:Number(packed>>32n),height:Number(packed&0xffffffffn)}
  } catch {return {width:0,height:0}}
}

function rawImageMeta(bytes,fn) {
  const input=asUint8Array(bytes)
  if(!input||input.length>WS_BYTES)return 0
  const ptr=scratchFor(input)
  if(!ptr)return 0
  try {return Number(codecs.raw[fn](ptr,input.length))} catch {return 0}
}

function rawImageValid(bytes) {
  const input=asUint8Array(bytes)
  if(!input||input.length>WS_BYTES)return false
  const ptr=scratchFor(input)
  if(!ptr)return false
  try {return !!codecs.raw.image_valid(ptr,input.length)} catch {return false}
}

function rawOrientationDimensions(width,height,orientation) {
  try {
    const packed=codecs.raw.orientation_dimensions(BigInt(width),BigInt(height),BigInt(orientation))
    return {width:Number(packed>>32n),height:Number(packed&0xffffffffn)}
  } catch {return null}
}

function rawBytesPerRow(width,bitsPerPixel) {
  if(!Number.isSafeInteger(width)||!Number.isSafeInteger(bitsPerPixel)||width<0||bitsPerPixel<0)
    return null
  try {
    return Number(codecs.raw.bytes_per_row(BigInt(width),BigInt(bitsPerPixel)))
  } catch {return null}
}

export function parseJpegExifOrientation(bytes) {
  if(!(bytes instanceof Uint8Array)||bytes.length<4)return 1
  if(bytes.length<=WS_BYTES) {
    const ptr=scratchFor(bytes)
    if(ptr) {
      try {return Number(codecs.raw.parse_jpeg_exif_orientation(ptr,bytes.length))} catch {}
    }
  }
  return parseJpegExifOrientationFast(bytes)
}

function parseJpegExifOrientationFast(bytes) {
  if(bytes[0]!==0xff||bytes[1]!==0xd8)return 1
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
  let offset=2
  while(offset+1<bytes.length) {
    if(bytes[offset]!==0xff)break
    while(offset<bytes.length&&bytes[offset]===0xff)offset++
    if(offset>=bytes.length)break
    const marker=bytes[offset++]
    if(marker===0xd9||marker===0xda)break
    if((marker>=0xd0&&marker<=0xd7)||marker===0x01)continue
    if(offset+2>bytes.length)break
    const segLen=view.getUint16(offset,false)
    if(segLen<2||offset+segLen>bytes.length)break
    const payloadStart=offset+2
    const payloadEnd=offset+segLen
    if(marker===0xe1&&payloadEnd-payloadStart>=14&&
       bytes[payloadStart]===0x45&&bytes[payloadStart+1]===0x78&&
       bytes[payloadStart+2]===0x69&&bytes[payloadStart+3]===0x66&&
       bytes[payloadStart+4]===0x00&&bytes[payloadStart+5]===0x00) {
      const tiffStart=payloadStart+6
      if(tiffStart+8<=payloadEnd) {
        const b0=bytes[tiffStart],b1=bytes[tiffStart+1]
        const little=b0===0x49&&b1===0x49?true:(b0===0x4d&&b1===0x4d?false:null)
        if(little!==null&&view.getUint16(tiffStart+2,little)===0x002a) {
          const ifdRel=view.getUint32(tiffStart+4,little)
          const ifd=tiffStart+ifdRel
          if(ifd>=tiffStart&&ifd+2<=payloadEnd) {
            const count=view.getUint16(ifd,little)
            for(let i=0;i<count;i++) {
              const entry=ifd+2+i*12
              if(entry+12>payloadEnd)break
              if(view.getUint16(entry,little)===0x0112) {
                const type=view.getUint16(entry+2,little)
                const val=type===3?view.getUint16(entry+8,little)
                  :(type===4?view.getUint32(entry+8,little):0)
                if(val>=1&&val<=8)return val
              }
            }
          }
        }
      }
    }
    offset=payloadEnd
  }
  return 1
}

export function applyExifOrientation(decoded,orientation) {
  if(!decoded||!decoded.data||!decoded.width||!decoded.height)return decoded
  if(!orientation||orientation===1||orientation<1||orientation>8)return decoded
  const w=decoded.width,h=decoded.height,src=decoded.data
  const pixels=w*h
  const input=asUint8Array(src)
  if(Number.isInteger(orientation)&&Number.isInteger(w)&&Number.isInteger(h)&&
     w>0&&h>0&&w<=100000&&h<=100000&&Number.isSafeInteger(pixels)&&pixels>0&&
     pixels<=16777216&&pixels*4<=WS_BYTES&&input&&input.length>=pixels*4) {
    const dims=rawOrientationDimensions(w,h,orientation)
    const ptr=scratchFor(input)
    if(dims&&ptr) {
      try {
        const len=Number(codecs.raw.apply_exif_orientation(
          WS_PTR,WS_BYTES,ptr,input.length,BigInt(w),BigInt(h),BigInt(orientation)
        ))
        if(len===pixels*4) {
          const out=workspaceBytes(len)
          if(out)return {width:dims.width,height:dims.height,channels:decoded.channels??4,data:out}
        }
      } catch {}
    }
  }
  return applyExifOrientationFast(decoded,orientation)
}

function applyExifOrientationFast(decoded,orientation) {
  const w=decoded.width,h=decoded.height,src=decoded.data
  const swap=orientation>=5
  const outW=swap?h:w,outH=swap?w:h
  const out=new Uint8Array(outW*outH*4)
  for(let sy=0;sy<h;sy++) {
    for(let sx=0;sx<w;sx++) {
      let dx,dy
      switch(orientation) {
        case 2: dx=w-1-sx; dy=sy; break
        case 3: dx=w-1-sx; dy=h-1-sy; break
        case 4: dx=sx; dy=h-1-sy; break
        case 5: dx=sy; dy=sx; break
        case 6: dx=h-1-sy; dy=sx; break
        case 7: dx=h-1-sy; dy=w-1-sx; break
        case 8: dx=sy; dy=w-1-sx; break
        default: dx=sx; dy=sy; break
      }
      const sOff=(sy*w+sx)*4,dOff=(dy*outW+dx)*4
      out[dOff]=src[sOff]
      out[dOff+1]=src[sOff+1]
      out[dOff+2]=src[sOff+2]
      out[dOff+3]=src[sOff+3]
    }
  }
  return {width:outW,height:outH,channels:decoded.channels??4,data:out}
}

function legacyImageKind(bytes) {
  if(!(bytes instanceof Uint8Array)||bytes.length<24||bytes.length>oil.max_bytes())return
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
  if(bytes[0]===137&&bytes[1]===80&&bytes[2]===78&&bytes[3]===71&&
     bytes[4]===13&&bytes[5]===10&&bytes[6]===26&&bytes[7]===10) {
    if(view.getUint32(8)===13&&view.getUint32(12)===0x49484452) {
      const width=view.getUint32(16),height=view.getUint32(20)
      if(oil.valid(width,height))return {kind:'png',width,height}
    }
    return
  }
  if(view.getUint16(0)===0xffd8) {
    let pos=2
    while(pos+9<bytes.length) {
      if(bytes[pos]!==255)break
      const marker=bytes[pos+1]
      const size=view.getUint16(pos+2,false)
      if(size<2||pos+2+size>bytes.length)break
      if(marker>=192&&marker<=194) {
        if(size>=8) {
          const width=view.getUint16(pos+7,false),height=view.getUint16(pos+5,false)
          if(oil.valid(width,height))return {kind:'jpeg',width,height}
        }
        break
      }
      pos+=2+size
    }
  }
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
  return 'data:image/png;base64,'+encodedResource(encode({width:tw,height:th,channels:4,depth:8,data:out}))
}

function largePngFromData(bytes) {
  if(bytes.length<24||bytes.length>oil.max_bytes())return
  if(bytes[0]!==0x89||bytes[1]!==0x50||bytes[2]!==0x4e||bytes[3]!==0x47||
     bytes[4]!==0x0d||bytes[5]!==0x0a||bytes[6]!==0x1a||bytes[7]!==0x0a)return
  const view=new DataView(bytes.buffer,bytes.byteOffset,24)
  if(view.getUint32(8)!==13||view.getUint32(12)!==0x49484452)return
  const width=view.getUint32(16),height=view.getUint32(20)
  if(!(width>0&&width<=4096&&height>0&&height<=4096&&width*height<=4194304))return
  try {
    const decoded=decodePngFull(bytes)
    if(!decoded||decoded.width!==width||decoded.height!==height)return
    const rgba=decoded.channels===4?decoded.data:pngToRGBA(decoded)
    return {png:bytes,width,height,thumbnail:scaledThumbnail(rgba,width,height)}
  } catch {
    return
  }
}

export function imageFromData(bytes) {
  if(!(bytes instanceof Uint8Array)||bytes.length<24||bytes.length>oil.max_bytes())return
  let kind,width,height
  const format=rawImageFormat(bytes)
  if(format===1) {
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
    if(view.getUint32(8)===13) {
      const dims=rawImageDimensions(bytes)
      if(dims.width>0&&dims.height>0&&oil.valid(dims.width,dims.height)) {
        kind='png';width=dims.width;height=dims.height
      }
    }
  } else if(format===2) {
    const dims=rawImageDimensions(bytes)
    if(dims.width>0&&dims.height>0&&oil.valid(dims.width,dims.height)) {
      kind='jpeg';width=dims.width;height=dims.height
    }
  }
  if(!kind) {
    const legacy=legacyImageKind(bytes)
    if(legacy) {kind=legacy.kind;width=legacy.width;height=legacy.height}
  }
  if(!kind)return largePngFromData(bytes)
  if(kind==='png')return {png:bytes,width,height}
  const orientation=parseJpegExifOrientation(bytes)
  if(orientation===1)return {jpeg:bytes,width,height}
  if(orientation>=5) {
    return {
      jpeg:bytes,
      width:height,
      height:width,
      rawWidth:width,
      rawHeight:height,
      exifOrientation:orientation,
    }
  }
  return {jpeg:bytes,width,height,exifOrientation:orientation}
}

function validatePngForEngine(bytes) {
  if(!(bytes instanceof Uint8Array)||bytes.length<33||bytes.length>WS_BYTES)return null
  if(bytes[0]!==137||bytes[1]!==80||bytes[2]!==78||bytes[3]!==71||
     bytes[4]!==13||bytes[5]!==10||bytes[6]!==26||bytes[7]!==10)return null
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
  if(view.getUint32(8)!==13||view.getUint32(12)!==0x49484452)return null
  const width=view.getUint32(16),height=view.getUint32(20)
  if(!width||!height||width>100000||height>100000)return null
  if(width*height>16777216)return null
  if(bytes[24]!==8||bytes[26]!==0||bytes[27]!==0||bytes[28]!==0)return null
  const color=bytes[25]
  // Palette images and color-key transparency are handled by the host PNG
  // decoder so palette bounds and color-key validation stay identical.
  if(!(color===0||color===2||color===4||color===6))return null
  const channels=color===6?4:color===2?3:color===4?2:1
  const pixels=width*height
  if(pixels*4>WS_BYTES)return null
  const stride=width*channels
  const expected=height*(stride+1)
  const parts=[]
  let idatLen=0,pos=8
  while(pos+12<=bytes.length) {
    const length=view.getUint32(pos)
    const tag=view.getUint32(pos+4)
    if(length>bytes.length-pos-12)return null
    const body=pos+8
    if(tag===0x49444154) {
      parts.push(bytes.subarray(body,body+length))
      idatLen+=length
    } else if(tag===0x74524e53) {
      return null
    } else if(tag===0x49454e44) {
      break
    }
    pos=body+length+4
  }
  if(!parts.length||!idatLen)return null
  let compressed
  if(parts.length===1)compressed=parts[0]
  else {
    compressed=new Uint8Array(idatLen)
    let offset=0
    for(const part of parts) {compressed.set(part,offset);offset+=part.length}
  }
  let raw
  try {raw=unzlibSync(compressed,{out:new Uint8Array(expected+1)})} catch {return null}
  if(raw.length!==expected)return null
  for(let y=0;y<height;y++) {
    if(raw[y*(stride+1)]>4)return null
  }
  return {width,height}
}

function decodePngBytes(bytes) {
  const info=validatePngForEngine(bytes)
  if(!info)return null
  const ptr=scratchFor(bytes)
  if(!ptr)return null
  try {
    const len=Number(codecs.raw.png_decode(WS_PTR,WS_BYTES,ptr,bytes.length))
    const expected=info.width*info.height*4
    if(len!==expected)return null
    const data=workspaceBytes(len)
    if(!data)return null
    return {width:info.width,height:info.height,channels:4,data}
  } catch {
    return null
  }
}

function decodePngFull(bytes) {
  const engine=decodePngBytes(bytes)
  if(engine)return engine
  const parsed=decodePNGFast(bytes)
  if(!parsed||!parsed.width||!parsed.height||!parsed.data)return null
  return {width:parsed.width,height:parsed.height,channels:4,data:pngToRGBA(parsed)}
}

export function decodeImage(image) {
  if(!image||typeof image!=='object')return
  if(!image.jpeg) {
    if(image.png) {
      if(oil.valid(image.width,image.height)||
         (image.width>0&&image.height>0&&image.width*image.height<=4194304)) {
        const decoded=decodePngBytes(image.png)
        if(decoded&&decoded.width===image.width&&decoded.height===image.height)return decoded
      }
    }
    return bitmapDecodeImage(image)
  }
  try {
    if(image.jpeg.length>oil.max_bytes())return
    const raw=jpeg.decode(image.jpeg,{
      useTArray:true,maxMemoryUsageInMB:32,maxResolutionInMP:oil.max_pixels()/1e6,tolerantDecoding:false,
    })
    if(!raw)return
    const orientation=image.exifOrientation??parseJpegExifOrientation(image.jpeg)
    const oriented=applyExifOrientation(raw,orientation)
    const dimsMatch=(oriented.width===image.width&&oriented.height===image.height)||
      (orientation>=5&&raw.width===image.width&&raw.height===image.height)
    if(dimsMatch)return oriented
  } catch {
    // A malformed or unsupported image has no decoded representation.
  }
}

export function imagePixelDimensions(image) {
  if(!image||typeof image!=='object')return {width:0,height:0}
  if(image.pixelWidth>0&&image.pixelHeight>0)return {width:image.pixelWidth,height:image.pixelHeight}
  if(image.png&&image.png.length>=24&&image.png[0]===137&&image.png[1]===80) {
    if(rawImageFormat(image.png)===1) {
      const dims=rawImageDimensions(image.png)
      if(dims.width>0&&dims.height>0)return dims
    }
    const view=new DataView(image.png.buffer,image.png.byteOffset,image.png.byteLength)
    const width=view.getUint32(16,false),height=view.getUint32(20,false)
    if(width>0&&height>0)return {width,height}
  }
  const scale=image.scale>0?image.scale:1
  const width=Math.round((image.width||0)*(image.png||image.jpeg||image.rgba?1:scale))
  const height=Math.round((image.height||0)*(image.png||image.jpeg||image.rgba?1:scale))
  return {width,height}
}

export function imageAlphaInfo(image) {
  if(!image||typeof image!=='object')return 0
  if(typeof image.alphaInfo==='number')return image.alphaInfo
  if(image.png&&image.png.length>25) {
    if(rawImageFormat(image.png)===1)return rawImageMeta(image.png,'image_alpha_info')
    const t=image.png[25]
    return t===4||t===6?1:0
  }
  if(image.rgba)return 1
  return 0
}

export function imageBitsPerComponent(image) {
  if(!image||typeof image!=='object')return 0
  if(typeof image.bitsPerComponent==='number')return image.bitsPerComponent
  if(image.png&&image.png.length>24) {
    if(rawImageFormat(image.png)===1) {
      const bpc=rawImageMeta(image.png,'image_bits_per_component')
      if(bpc)return bpc
    }
    return image.png[24]||8
  }
  return 8
}

export function imageBitsPerPixel(image) {
  if(!image||typeof image!=='object')return 0
  if(typeof image.bitsPerPixel==='number')return image.bitsPerPixel
  const bpc=imageBitsPerComponent(image)
  if(image.png&&image.png.length>25) {
    if(rawImageFormat(image.png)===1&&rawImageValid(image.png)) {
      const channels=rawImageMeta(image.png,'image_channels')
      if(channels>0)return channels*bpc
    }
    const t=image.png[25]
    const channels=t===6?4:t===2?3:t===4?2:1
    return channels*bpc
  }
  return imageAlphaInfo(image)?bpc*4:bpc*3
}

export function createCGImage(image) {
  if(!image||typeof image!=='object')return null
  const {width,height}=imagePixelDimensions(image)
  const cg={
    ...image,
    width:width||image.width||0,
    height:height||image.height||0,
    pixelWidth:width||image.width||0,
    pixelHeight:height||image.height||0,
    bitsPerComponent:imageBitsPerComponent(image),
    alphaInfo:imageAlphaInfo(image),
  }
  return cg
}

export function decodePixels(image) {
  if(!image||typeof image!=='object')return null
  const dims=imagePixelDimensions(image)
  if(image.rgba&&dims.width>0&&dims.height>0) {
    return {width:dims.width,height:dims.height,data:image.rgba}
  }
  const probe=dims.width>0&&dims.height>0&&(dims.width!==image.width||dims.height!==image.height)
    ? {...image,width:dims.width,height:dims.height}
    : image
  return valid(probe)?decodeImage(probe):null
}

function encodePng(options) {
  try {
    if(options&&typeof options==='object') {
      const {width,height,channels=4,depth=8,data}=options
      const bytes=asUint8Array(data)
      if(bytes&&channels===4&&depth===8&&Number.isSafeInteger(width)&&Number.isSafeInteger(height)&&
         width>0&&height>0&&width<=100000&&height<=100000) {
        const pixels=width*height
        if(Number.isSafeInteger(pixels)&&pixels>0&&pixels<=16777216&&bytes.length===pixels*4) {
          const rawBytes=pixels*4+height
          const bound=rawBytes+Math.ceil(rawBytes/65535)*5+128
          if(rawBytes<=WS_BYTES&&bound<=WS_BYTES) {
            const ptr=scratchFor(bytes)
            if(ptr) {
              let len=0
              try {
                len=Number(codecs.raw.png_encode(
                  WS_PTR,WS_BYTES,BigInt(width),BigInt(height),ptr,bytes.length
                ))
              } catch {len=0}
              if(len>0&&len<=WS_BYTES) {
                const out=workspaceBytes(len)
                if(out)return out
              }
            }
          }
        }
      }
    }
  } catch {}
  return encode(options)
}

export function cropImage(image,x,y,width,height) {
  if(!image||typeof image!=='object')return
  if(!Number.isFinite(x)||!Number.isFinite(y)||!Number.isFinite(width)||!Number.isFinite(height))return
  const rx=width<0?x+width:x,ry=height<0?y+height:y
  const rw=Math.abs(width),rh=Math.abs(height)
  if(rw<=0||rh<=0)return
  const decoded=decodePixels(image)
  if(!decoded||!decoded.width||!decoded.height)return
  const x0=Math.max(0,Math.floor(rx)),y0=Math.max(0,Math.floor(ry))
  const x1=Math.min(decoded.width,Math.ceil(rx+rw)),y1=Math.min(decoded.height,Math.ceil(ry+rh))
  const cw=x1-x0,ch=y1-y0
  if(cw<=0||ch<=0)return
  const out=new Uint8Array(cw*ch*4)
  for(let row=0;row<ch;row++) {
    const srcOff=((y0+row)*decoded.width+x0)*4
    out.set(decoded.data.subarray(srcOff,srcOff+cw*4),row*cw*4)
  }
  const png=encodePng({width:cw,height:ch,data:out,channels:4,depth:8})
  return {
    width:cw,height:ch,pixelWidth:cw,pixelHeight:ch,
    rgba:out,png,bitsPerComponent:8,alphaInfo:imageAlphaInfo(image)||1,
  }
}

export function tintImage(image,color) {
  if(!image||typeof image!=='object')return
  const [tr=0,tg=0,tb=0,ta=1]=color||[0,0,0,1]
  const decoded=decodePixels(image)
  if(!decoded||!decoded.width||!decoded.height) {
    return {...image,tintColor:[tr,tg,tb,ta]}
  }
  const out=new Uint8Array(decoded.data.length)
  for(let i=0;i<decoded.data.length;i+=4) {
    const a=decoded.data[i+3]
    if(a>0) {
      out[i]=tr&255
      out[i+1]=tg&255
      out[i+2]=tb&255
      out[i+3]=Math.max(0,Math.min(255,Math.round(a*ta)))
    }
  }
  const png=encodePng({width:decoded.width,height:decoded.height,data:out,channels:4,depth:8})
  return {
    ...image,
    rgba:out,
    png,
    jpeg:undefined,
    pixelWidth:decoded.width,
    pixelHeight:decoded.height,
    tintColor:[tr,tg,tb,ta],
  }
}

export function imageThumbnail(image,limit=4096,reencode=false) {
  if(!Number.isFinite(limit)||limit<1)return
  const large=!valid(image)
  if(large) {
    // Only the validated display-PNG fallback supplies a large image with
    // its own preview. Recheck dimensions before re-entering the codec.
    if(!image?.thumbnail||!(image.png instanceof Uint8Array)||image.png.length>oil.max_bytes())return
    const {width,height}=imagePixelDimensions({png:image.png})
    if(!width||!height||width!==image.width||height!==image.height||width>4096||height>4096||width*height>4194304)return
    if(!reencode&&Math.max(width,height)<=limit)return image
  }
  const decoded=decodeImage(image)
  if(!decoded)return
  if(decoded.data.buffer!==oil.bytes.buffer||decoded.data.byteOffset!==oil.rgba_offset())
    oil.bytes.set(decoded.data,oil.rgba_offset())
  const scaled=large
    ?imageInput(decoded.data,oil.display_thumbnail,decoded.width,decoded.height,doubleBits(limit),reencode)
    :oil.thumbnail(decoded.width,decoded.height,doubleBits(limit),reencode)
  if(!scaled)return image
  const pixels=pixelBuffer()
  const result={width:pixels.width,height:pixels.height,png:encode({...pixels,depth:8})}
  if(large&&!valid(result))result.thumbnail=image.thumbnail
  return result
}

// Always re-encode display pixels to omit original metadata and EXIF.
export function displayThumbnail(image,limit=96) {
  const thumb=imageThumbnail(image,limit,true)
  if(thumb)return 'data:image/png;base64,'+encodedResource(thumb.png)
}

export function imageRepresentation(image,png,quality=0.8) {
  if(!image||typeof image!=='object')return
  if(png&&image.png)return image.png
  try {
    const decoded=decodePixels(image)
    if(!decoded)return
    if(png)return encodePng({...decoded,channels:4,depth:8})
    const percent=Math.round(quality*100)
    const q=Number.isNaN(percent)?undefined:oil.jpeg_quality(Math.max(Number.MIN_SAFE_INTEGER,Math.min(Number.MAX_SAFE_INTEGER,percent)))
    const data=jpeg.encode(decoded,q).data
    if(data.length<=oil.max_bytes())return data
  }catch{
    // UIKit's failable image conversion returns nil for bad input.
  }
}

export function imageDispatch(g,name) {
  switch(name) {
    case '_CGImageGetWidth': {
      const img=g.objects.get(g.x(0))?.value
      g.ret(img?imagePixelDimensions(img).width:0)
      return true
    }
    case '_CGImageGetHeight': {
      const img=g.objects.get(g.x(0))?.value
      g.ret(img?imagePixelDimensions(img).height:0)
      return true
    }
    case '_CGImageGetBitsPerComponent': {
      const img=g.objects.get(g.x(0))?.value
      g.ret(img?imageBitsPerComponent(img):0)
      return true
    }
    case '_CGImageGetBitsPerPixel': {
      const img=g.objects.get(g.x(0))?.value
      g.ret(img?imageBitsPerPixel(img):0)
      return true
    }
    case '_CGImageGetBytesPerRow': {
      const img=g.objects.get(g.x(0))?.value
      if(!img){g.ret(0);return true}
      const {width}=imagePixelDimensions(img)
      const bpp=imageBitsPerPixel(img)
      const row=rawBytesPerRow(width,bpp)
      g.ret(row!==null?row:width*(bpp>>3))
      return true
    }
    case '_CGImageGetAlphaInfo': {
      const img=g.objects.get(g.x(0))?.value
      g.ret(img?imageAlphaInfo(img):0)
      return true
    }
    case '_CGImageGetColorSpace': {
      const img=g.objects.get(g.x(0))?.value
      g.ret(img?g.sharedObject('CGColorSpace','DeviceRGB'):0)
      return true
    }
    case '_CGImageCreateWithImageInRect': {
      const img=g.objects.get(g.x(0))?.value
      const cropped=cropImage(img,g.double(0),g.double(1),g.double(2),g.double(3))
      g.ret(cropped?g.object('CGImage',cropped):0)
      return true
    }
    case '_CGImageCreate': {
      const width=g.x(0),height=g.x(1),bpc=g.x(2)||8,bpp=g.x(3)||32,bitmapInfo=g.x(6)
      if(!width||!height||width>8192||height>8192||width*height>4194304){g.ret(0);return true}
      const alphaInfo=bitmapInfo&0x1f
      const rgba=new Uint8Array(width*height*4)
      const png=encodePng({width,height,data:rgba,channels:4,depth:8})
      g.ret(g.object('CGImage',{width,height,pixelWidth:width,pixelHeight:height,rgba,png,bitsPerComponent:bpc,bitsPerPixel:bpp,alphaInfo}))
      return true
    }
    case '_CGImageRelease':
      g.ret(0)
      return true
    case '_CGImageRetain':
      g.ret(g.x(0))
      return true
    case '_CGImageSourceGetCount': {
      const src=g.objects.get(g.x(0))?.value
      g.ret(src?1:0)
      return true
    }
    case '_CGImageSourceCreateImageAtIndex': {
      const src=g.objects.get(g.x(0))?.value,idx=g.x(1)
      const cg=idx===0&&src?createCGImage(src):null
      g.ret(cg?g.object('CGImage',cg):0)
      return true
    }
    case '_CGImageSourceCopyPropertiesAtIndex': {
      const src=g.objects.get(g.x(0))?.value,idx=g.x(1)
      if(!src||idx!==0){g.ret(0);return true}
      const {width,height}=imagePixelDimensions(src)
      g.ret(g.object('NSDictionary',{
        PixelWidth:width,PixelHeight:height,
        kCGImagePropertyPixelWidth:width,kCGImagePropertyPixelHeight:height,
      }))
      return true
    }
    default:
      return false
  }
}
