import makeUnicodeCore from '../wasm/unicode-core.mjs'
import { views, viewCall, setMarkdownSpan } from './views-wasm.mjs'
import { InlineContent } from './inline-content.mjs'
import { calendarMessage } from './calendar.mjs'
import { numberMessage } from './numbers.mjs'
import { bundleMessage } from './resources.mjs'
import { pasteboardMessage } from './clipboard.mjs'
import { activityMessage } from './activity.mjs'

// Pure Unicode operations live in the zero-import Blood Wasm engine. UTF-16
// offsets follow JavaScript/Foundation NSRange units; UTF-8 offsets follow
// the byte ranges used by the guest's inline Markdown workspace.
let core
const unicode=()=>core??=makeUnicodeCore({})
export const UnicodeCompareFlags={caseInsensitive:1,diacriticInsensitive:2,numeric:4}
export const utf16Length=text=>unicode().utf16_units(String(text))
export const utf8Length=text=>{const s=String(text);return unicode().utf8_index_from_utf16(s,s.length)}
export const utf8IndexFromUTF16=(text,index)=>unicode().utf8_index_from_utf16(String(text),index)
export const utf16IndexFromUTF8=(text,offset)=>unicode().utf16_index_from_byte(String(text),offset)
export const sliceUTF16=(text,start,end)=>unicode().utf16_slice(String(text),start,end)
export const upperText=text=>unicode().to_upper(String(text))
export const lowerText=text=>unicode().to_lower(String(text))
export const foldText=text=>unicode().case_fold(String(text))
export const stripDiacritics=text=>unicode().strip_diacritics(String(text))
export const compareText=(left,right,flags=0)=>unicode().compare_str(String(left),String(right),flags)
export const isLetter=codePoint=>unicode().is_letter(codePoint)
export const isDigit=codePoint=>unicode().is_digit(codePoint)
export const isWhitespace=codePoint=>unicode().is_whitespace(codePoint)
export const isCombining=codePoint=>unicode().is_combining(codePoint)
export const isUppercase=codePoint=>unicode().is_uppercase(codePoint)
export const isLowercase=codePoint=>unicode().is_lowercase(codePoint)
export const isAlphanumeric=codePoint=>unicode().is_alphanumeric(codePoint)
export const isPunctuation=codePoint=>unicode().is_punctuation(codePoint)
export const unicodeBlock=codePoint=>unicode().unicode_block(codePoint)

// Foundation's inline Markdown options preserve the input's line breaks.
// Block structure (headings, tables and code cells) belongs to the caller.
// Store formatting as spans so Text can be inspected without Markdown marks.
const encoder=new TextEncoder()
export function inlineMarkdown(input) {
  const result={},source=encoder.encode(input),start=2097152
  if(source.length>views.bytes.length-start)throw new Error('Attributed text exceeds the guest buffer')
  views.bytes.set(source,start)
  setMarkdownSpan(start,source.length)
  try {viewCall({result},views.inline_markdown,source.length)}
  finally {setMarkdownSpan(0,0);views.bytes.fill(0,start,start+source.length)}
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
