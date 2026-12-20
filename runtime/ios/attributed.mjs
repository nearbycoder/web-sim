import { views, viewCall } from './views-wasm.mjs'
import { InlineContent } from './inline-content.mjs'
import { calendarMessage } from './calendar.mjs'
import { numberMessage } from './numbers.mjs'
import { bundleMessage } from './resources.mjs'
import { pasteboardMessage } from './clipboard.mjs'
import { activityMessage } from './activity.mjs'

// Foundation's inline Markdown options preserve the input's line breaks.
// Block structure (headings, tables and code cells) belongs to the caller.
// Store formatting as spans so Text can be inspected without Markdown marks.
const encoder=new TextEncoder()
export function inlineMarkdown(input) {
  const result={},source=encoder.encode(input),start=2097152
  if(source.length>views.bytes.length-start)throw new Error('Attributed text exceeds the guest buffer')
  views.bytes.set(source,start)
  try {viewCall({result},views.inline_markdown,source.length)}
  finally {views.bytes.fill(0,start,start+source.length)}
  return result
}

// Enter the same implementation as a direct Foundation message. UIKit
// subclasses still get their virtual text storage callbacks through super.
export function attributedStringMessage(g,obj,name,selector) {
  return g.foundation.run('attributed_message',obj,name,selector)
}

// Resilient Foundation values are indirect. A copied attributed string
// shares its immutable runs until the guest modifies a particular range.
export class Attributed extends InlineContent {
  inlineMarkdown(text) {return inlineMarkdown(text)}

  message(superclass=false) {
    const input=this.x(0),obj=superclass?this.ptr(input):input
    if(!obj||this.uiKit?.classes.has(obj))return super.message(superclass)
    const selector=this.string(this.x(1))
    const name=this.objName(obj)
    const handled=
      attributedStringMessage(this,obj,name,selector)||
      calendarMessage(this,obj,name,selector)||
      numberMessage(this,obj,name,selector)||
      bundleMessage(this,obj,name,selector)||
      pasteboardMessage(this,obj,name,selector)||
      activityMessage(this,obj,name,selector)
    if(handled) {
      this.foundation.run('observe_message',obj,name,selector,true)
      return
    }
    return super.message(superclass)
  }
}
