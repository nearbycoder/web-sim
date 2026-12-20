import { views, viewCall, viewValue } from './views-wasm.mjs'
import { Readers } from './readers.mjs'
import { displayThumbnail } from './image-codecs.mjs'
import { deliverPhotosSelection } from './photosui.mjs'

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

  pickerImage(ref) {
    const object=this.objects.get(ref),image=object?.name==='UIImage'&&object.value
    const thumbnail=image&&typeof image==='object'&&(image.thumbnail??=displayThumbnail(image))
    return this.element('image',thumbnail?{thumbnail}:{})
  }

  pickerResult(id,files=[]) {
    this.bumpMutation?.()
    if(deliverPhotosSelection(this,id,files))return true
    return viewCall({guest:this,id,files,picker:this.activePicker},views.complete_picker)
  }
}
