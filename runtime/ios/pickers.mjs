import { views, viewCall, viewValue } from './views-wasm.mjs'
import { Readers } from './readers.mjs'
import { displayThumbnail } from './image-codecs.mjs'
import { deliverPhotosSelection } from './photosui.mjs'
import makePickersCore from '../wasm/ios-pickers-core.mjs'

const pickersCore=makePickersCore({})
const u64 = value => BigInt(Math.max(0,Math.min(0xffffffff,Math.trunc(Number(value)||0))))

// The same immutable UIImage can appear on many successive editor frames.
// Let each preview disappear with that image, independently of the guest.
const previews=new WeakMap()

// The picker transports bytes selected by this browser session. It never
// accepts a host path. Imported URLs refer only to these guest-owned objects.
export class Pickers extends Readers {
  pickerSequence=0
  get activePicker() {
    return this.modifiers?.findLast(m=>m.name==='picker'&&m.level===this.sheets.length&&m.shown)
  }
  get picker() {
    const picker=this.activePicker
    if(picker)return viewValue({picker},views.picker_snapshot)
  }

  refresh() {
    if(this.lastPicker)viewCall(this,views.moving_picker)
    return super.refresh()
  }

  advance() {
    // A split view can populate its columns over several synchronous
    // invalidations. Keep the pending request until the display settles.
    try{return super.advance()}
    finally {
      this.movingPicker=undefined
      if(this.lastPicker)this.lastPicker=this.activePicker
    }
  }

  registerSheet(item) {
    const meta=this.x(item?5:7),ref=this.typesByAddress.get(meta)?.typeref
    const type=this.descriptors.get(ref?.parts.at(-1)?.ref)
    if(type)viewCall({guest:this},views.picker_modifier,meta,ref.key,type.name,type.desc,type.flags??0,type.offsets??0)
    return super.registerSheet(item)
  }

  pickerThumbnail(ref,limit=96) {
    const object=this.objects.get(ref),image=object?.name==='UIImage'&&object.value
    if(!image||typeof image!=='object')return
    const requested=Number.isFinite(limit)?Math.max(0,Math.min(0xffffffff,Math.trunc(limit))):96
    const target=Number(pickersCore.thumbnail_target(u64(image.width),u64(image.height),u64(requested)))
    if(target===96)return image.thumbnail??=displayThumbnail(image)
    let cached=previews.get(image)
    if(!cached)previews.set(image,cached=new Map())
    if(!cached.has(target))cached.set(target,displayThumbnail(image,target))
    return cached.get(target)
  }

  pickerImage(ref) {
    const thumbnail=this.pickerThumbnail(ref)
    return this.element('image',thumbnail?{thumbnail}:{})
  }

  pickerResult(id,files=[]) {
    const picker=this.activePicker
    if(picker&&picker.id===id&&picker.kind!=='photo'&&Array.isArray(files)) {
      const limit=Number.isInteger(picker.limit)&&picker.limit>0?picker.limit:32
      if(!pickersCore.picker_count_ok(BigInt(files.length),BigInt(limit))) {
        throw new RangeError('Invalid picker selection count')
      }
    }
    this.bumpMutation?.()
    if(deliverPhotosSelection(this,id,files))return true
    return viewCall({guest:this,id,files,picker:this.activePicker},views.complete_picker)
  }
}
