import jpeg from 'jpeg-js'
import {encode} from 'fast-png'
import {assetRules as oil,imageInput,pixelBuffer} from '../assets.mjs'
import {encodedResource} from './resources.mjs'
import {doubleBits} from './oil.mjs'

import {decodeImage as bitmapDecodeImage,imageFromData as bitmapImageFromData,valid} from '../bitmap.mjs'
export {valid} from '../bitmap.mjs'

export function parseJpegExifOrientation(bytes) {
  if(!(bytes instanceof Uint8Array)||bytes.length<4)return 1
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

export function imageFromData(bytes) {
  const result=bitmapImageFromData(bytes)
  if(!result||!result.jpeg)return result
  const orientation=parseJpegExifOrientation(bytes)
  if(orientation===1)return result
  if(orientation>=5) {
    return {
      jpeg:result.jpeg,
      width:result.height,
      height:result.width,
      rawWidth:result.width,
      rawHeight:result.height,
      exifOrientation:orientation,
    }
  }
  return {...result,exifOrientation:orientation}
}

export function decodeImage(image) {
  if(!image||typeof image!=='object')return
  if(!image.jpeg)return bitmapDecodeImage(image)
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
    const t=image.png[25]
    return t===4||t===6?1:0
  }
  if(image.rgba)return 1
  return 0
}

export function imageBitsPerComponent(image) {
  if(!image||typeof image!=='object')return 0
  if(typeof image.bitsPerComponent==='number')return image.bitsPerComponent
  if(image.png&&image.png.length>24)return image.png[24]||8
  return 8
}

export function imageBitsPerPixel(image) {
  if(!image||typeof image!=='object')return 0
  if(typeof image.bitsPerPixel==='number')return image.bitsPerPixel
  const bpc=imageBitsPerComponent(image)
  if(image.png&&image.png.length>25) {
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
  const png=encode({width:cw,height:ch,data:out,channels:4,depth:8})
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
  const png=encode({width:decoded.width,height:decoded.height,data:out,channels:4,depth:8})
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
  if(!image.png)oil.bytes.set(decoded.data,oil.rgba_offset())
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
    if(png)return encode({...decoded,channels:4,depth:8})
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
      g.ret(width*(imageBitsPerPixel(img)>>3))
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
      const png=encode({width,height,data:rgba,channels:4,depth:8})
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
