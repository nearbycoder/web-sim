import { views, viewCall, viewValue } from './views-wasm.mjs'
import { swift, swiftCall } from './swift-wasm.mjs'
import { Split } from './split.mjs'

export const textSizes=Object.fromEntries(Array.from({length:11},(_,i)=>[views.style_name(i+1),views.style_size(i+1)]))

export class Sheets extends Split {
  sheets=[]
  get activeSheet(){return this.sheets.at(-1)}
  get presentedDestination(){
    return this.modifiers.findLast(m=>m.name==='presented'&&m.level===this.sheets.length)
  }
  get directDestination() {
    const root=this.views?.[this.activeSheet?.start??0]
    return root?.presenter&&root
  }

  pushDirect({direct,value}) {this.bumpMutation?.();viewCall(this,views.push_direct,direct,value)}
  hasPresentedItem(item,meta) {
    return swiftCall(this,swift.presented_item,item,meta,this.handlers[6])
  }

  registerSheet(item) {
    const binding=item?this.ptr(this.x(0)+8):this.x(1)
    if(binding&&this.states?.has(binding))this.noteStateRead?.(binding)
    viewCall(this,views.register_sheet,item)
  }

  // Redrawing a nested child keeps the original parent NavigationStack.
  // Rebuilding its presenter may replace the whole subtree.
  beginSheets(start) {
    if(this.sheets.length)return viewValue(this,views.begin_sheets,start)
  }
  renderSheets(start,replaced) {
    const parent=this.replacing
    try {viewCall({guest:this,replaced},views.render_layers,start)}
    finally {this.replacing=parent}
  }

  sectionStarts=new WeakMap()
}
