import { views, viewCall } from './views-wasm.mjs'
import { SwiftUI } from './swiftui.mjs'

// Alerts have their own control surface. Evaluate nonescaping Swift builders
// during the modifier call, before their temporary stack captures disappear.
export class Alerts extends SwiftUI {
  get activeAlert() {
    return this.pendingNotice||this.pendingShare||this.modifiers.findLast(m=>m.alert&&m.shown&&m.level===this.sheets.length)
  }
  get alert() {return this.activeAlert?.alert}

  presentShare(action) {
    viewCall({guest:this,action},views.present_share)
  }

  alertBuilder(fn,context,item) {
    const page=this.page
    const output={type:'Alert',elements:[]}
    this.page=output
    try {
      this.call(fn,{0:item,8:this.resultBuffer(),20:context,21:0})
      return output.elements
    } finally {this.page=page}
  }
}
