import jpeg from 'jpeg-js'
import {encode} from 'fast-png'
import {assetRules as oil,pixelBuffer} from '../assets.mjs'
import {encodedResource} from './resources.mjs'
import {doubleBits} from './oil.mjs'

import {decodeImage,valid} from '../bitmap.mjs'
export {imageFromData} from '../bitmap.mjs'

export function imageThumbnail(image,limit=4096,reencode=false) {
  if(!valid(image)||!Number.isFinite(limit)||limit<1)return
  const decoded=decodeImage(image)
  if(!decoded)return
  if(!image.png)oil.bytes.set(decoded.data,oil.rgba_offset())
  if(!oil.thumbnail(image.width,image.height,doubleBits(limit),reencode))return image
  const pixels=pixelBuffer()
  return {width:pixels.width,height:pixels.height,png:encode({...pixels,depth:8})}
}

// Always re-encode display pixels to omit original metadata and EXIF.
export function displayThumbnail(image) {
  const thumb=imageThumbnail(image,96,true)
  if(thumb)return 'data:image/png;base64,'+encodedResource(thumb.png)
}

export function imageRepresentation(image,png,quality=0.8) {
  if(!valid(image))return
  if(png&&image.png)return image.png
  try {
    const decoded=decodeImage(image)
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
