import { Auth } from './auth.mjs'

// The guest's general pasteboard is private to its running process. It is
// intentionally absent from persistent app storage and browser clipboard APIs.
export class Clipboard extends Auth {
  clipboard=''
  clipboardChanges=0

  writeClipboard(text) {
    this.clipboard=typeof text==='string'?text:''
    this.clipboardChanges++
    this.info('clipboard.write',{changeCount:this.clipboardChanges,length:this.clipboard.length})
  }

  pasteboardMessage(selector) {
    switch(selector) {
      case 'generalPasteboard':return this.ret(this.sharedObject('UIPasteboard'))
      case 'setString:':return this.writeClipboard(this.objects.get(this.x(2))?.value)
      case 'string':return this.ret(this.clipboard?this.object('NSString',this.clipboard):0)
      case 'changeCount':return this.ret(this.clipboardChanges)
      case 'numberOfItems':case 'hasStrings':return this.ret(+!!this.clipboard)
      default:throw new Error('Unsupported Objective-C message UIPasteboard.'+selector)
    }
  }
}
