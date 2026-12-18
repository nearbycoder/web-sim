import jpeg from 'jpeg-js'
import { encode,hasPngSignature } from 'fast-png'
import { unzlibSync } from 'fflate'
import { encodedResource } from './resources.mjs'

const maxPixels=1_048_576,maxBytes=8*1024*1024
const valid=(w,h)=>w>0&&h>0&&w<=4096&&h<=4096&&w*h<=maxPixels

// These codecs run synchronously inside the iOS worker. Reject oversized
// images before allocating pixels or expanding compressed metadata.
export function imageFromData(bytes) {
  if(!(bytes instanceof Uint8Array)||bytes.length<24||bytes.length>maxBytes)return
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
  if(hasPngSignature(bytes)) {
    const width=view.getUint32(16),height=view.getUint32(20)
    if(valid(width,height)&&view.getUint32(8)===13&&view.getUint32(12)===0x49484452)
      return {png:bytes,width,height}
    return
  }
  if(view.getUint16(0)!==0xffd8)return
  for(let p=2;p+9<bytes.length;){
    if(bytes[p++]!==255)return
    const marker=bytes[p++],length=view.getUint16(p)
    if(length<2||p+length>bytes.length)return
    if(marker===0xc0||marker===0xc1||marker===0xc2) {
      const width=view.getUint16(p+5),height=view.getUint16(p+3)
      if(valid(width,height))return {jpeg:bytes,width,height}
      return
    }
    p+=length
  }
}

function paeth(a,b,c) {
  const pa=Math.abs(b-c),pb=Math.abs(a-c),pc=Math.abs(a+b-2*c)
  return pa<=pb&&pa<=pc?a:pb<=pc?b:c
}

// Non-interlaced 8-bit PNGs. Only IDAT is decompressed, into a fixed budget
// derived from the validated IHDR. Ignore EXIF, profiles and other metadata.
function pixels({png,width,height}) {
  const view=new DataView(png.buffer,png.byteOffset,png.length)
  const channels=({0:1,2:3,4:2,6:4})[png[25]]
  if(!channels||png[24]!==8||png[26]||png[27]||png[28])return
  const compressed=new Uint8Array(png.length)
  let n=0
  for(let p=8;p+12<=png.length;){
    const length=view.getUint32(p),tag=view.getUint32(p+4)
    if(p+length+12>png.length)return
    if(tag===0x49444154) {
      compressed.set(png.subarray(p+8,p+8+length),n)
      n+=length
    }
    p+=length+12
  }
  if(!n)return
  const stride=width*channels+1,total=height*stride
  const raw=unzlibSync(compressed.subarray(0,n),{out:new Uint8Array(total+1)})
  if(raw.length!==total)return
  const data=new Uint8Array(4*width*height)
  for(let y=0,out=0;y<height;y++) {
    const row=y*stride,filter=raw[row]
    if(filter>4)return
    for(let x=1;x<stride;x++) {
      const pos=row+x,a=x>channels?raw[pos-channels]:0,b=y?raw[pos-stride]:0
      const c=y&&x>channels?raw[pos-stride-channels]:0
      raw[pos]+=filter===4?paeth(a,b,c):filter===3?(a+b)>>>1:filter===2?b:filter===1?a:0
    }
    for(let p=row+1;p<row+stride;p+=channels) {
      data[out++]=raw[p]
      data[out++]=channels>2?raw[p+1]:raw[p]
      data[out++]=channels>2?raw[p+2]:raw[p]
      data[out++]=channels===2||channels===4?raw[p+channels-1]:255
    }
  }
  return {data,width,height}
}

function decodeImage(image) {
  try {
    return image.png?pixels(image):jpeg.decode(image.jpeg,{
      useTArray:true,maxMemoryUsageInMB:32,maxResolutionInMP:maxPixels/1e6,tolerantDecoding:false,
    })
  }catch{
    // An unsupported or corrupt image fails through UIKit's nil result.
  }
}

export function imageThumbnail(image,limit=4096,reencode=false) {
  if(!image||!valid(image.width,image.height)||!Number.isFinite(limit)||limit<1)return
  const decoded=decodeImage(image)
  if(!decoded)return
  const ratio=Math.min(1,limit/Math.max(image.width,image.height))
  if(ratio===1&&!reencode)return image
  const width=Math.max(1,Math.round(image.width*ratio)),height=Math.max(1,Math.round(image.height*ratio))
  const data=new Uint8Array(4*width*height)
  for(let y=0,i=0;y<height;y++) {
    const row=Math.floor((y+0.5)*image.height/height)*image.width
    for(let x=0;x<width;x++,i+=4) {
      const from=4*(row+Math.floor((x+0.5)*image.width/width))
      data.set(decoded.data.subarray(from,from+4),i)
    }
  }
  return {width,height,png:encode({width,height,channels:4,depth:8,data})}
}

// The display receives small re-encoded pixels only. Discard original bytes,
// EXIF and other metadata, even for images smaller than the thumbnail limit.
export function displayThumbnail(image) {
  const thumb=imageThumbnail(image,96,true)
  if(thumb)return 'data:image/png;base64,'+encodedResource(thumb.png)
}

export function imageRepresentation(image,png,quality=0.8) {
  if(!image||!valid(image.width,image.height))return
  if(png&&image.png)return image.png
  try {
    const decoded=decodeImage(image)
    if(!decoded)return
    if(png)return encode({...decoded,channels:4,depth:8})
    const q=Math.max(1,Math.min(100,Math.round(quality*100)))
    const data=jpeg.encode(decoded,q).data
    if(data.length<=maxBytes)return data
  }catch{
    // UIKit's failable image conversion returns nil for bad input.
  }
}
