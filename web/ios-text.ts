import type {Paint} from './paint'
import type {Attachment,Element,TextRun} from './ios-scene'
import {canvas,drawing,oilCall,oilPin} from './ios-draw'
import {fixed,points} from './ios-oil'
import makeUnicodeCore from '../runtime/wasm/unicode-core.mjs'

export type Span={text:string,font:string,color?:string,code?:boolean,strike?:boolean,attachment?:Attachment}
export type UnicodeCompareFlags={caseInsensitive?:boolean,diacriticInsensitive?:boolean,numeric?:boolean}

// Text measurement and editing use Foundation's UTF-16 code-unit offsets while
// guest byte ranges are UTF-8. The pure Blood Unicode engine owns the mapping,
// validation and property helpers for both coordinate systems.
let core
const unicode=()=>core??=makeUnicodeCore({})
export const utf16Length=(text:string):number=>unicode().utf16_units(text)
export const utf8Length=(text:string):number=>unicode().utf8_index_from_utf16(text,text.length)
export const utf8IndexFromUTF16=(text:string,index:number):number=>unicode().utf8_index_from_utf16(text,index)
export const utf16IndexFromUTF8=(text:string,offset:number):number=>unicode().utf16_index_from_byte(text,offset)
export const sliceUTF16=(text:string,start:number,end:number):string=>unicode().utf16_slice(text,start,end)
export const upperText=(text:string):string=>unicode().to_upper(text)
export const lowerText=(text:string):string=>unicode().to_lower(text)
export const foldText=(text:string):string=>unicode().case_fold(text)
export const stripDiacritics=(text:string):string=>unicode().strip_diacritics(text)
export const compareText=(left:string,right:string,flags:number|UnicodeCompareFlags=0):number=>{
  const bits=typeof flags==='number'?flags
    :(flags.caseInsensitive?1:0)|(flags.diacriticInsensitive?2:0)|(flags.numeric?4:0)
  return unicode().compare_str(left,right,bits)
}
export const isLetter=(codePoint:number):boolean=>unicode().is_letter(codePoint)
export const isDigit=(codePoint:number):boolean=>unicode().is_digit(codePoint)
export const isWhitespace=(codePoint:number):boolean=>unicode().is_whitespace(codePoint)
export const isCombining=(codePoint:number):boolean=>unicode().is_combining(codePoint)
export const isUppercase=(codePoint:number):boolean=>unicode().is_uppercase(codePoint)
export const isLowercase=(codePoint:number):boolean=>unicode().is_lowercase(codePoint)
export const isAlphanumeric=(codePoint:number):boolean=>unicode().is_alphanumeric(codePoint)
export const isPunctuation=(codePoint:number):boolean=>unicode().is_punctuation(codePoint)
export const unicodeBlock=(codePoint:number):string=>unicode().unicode_block(codePoint)
type Paragraph={width:number,height:number,spans:Span[],geometry:BigUint64Array,last:number,leading:number}
export let textRevision=1
let cache=new WeakMap<object,Map<string,Paragraph>>()
let byText=new WeakMap<object,Map<string,Paragraph>>()
if(typeof document!=='undefined')document.fonts?.addEventListener?.('loadingdone',()=>{cache=new WeakMap();byText=new WeakMap();textRevision++})
export const monospace=(item:Element|TextRun):boolean=>oilCall(canvas.is_monospace,item)

// Oil selects line breaks, combines runs and emits a reusable span geometry buffer.
export function measureText(p:Paint,node:Element,width:number,base=15):Paragraph {
  // Two notes with identical replacement characters may have different
  // attachments. Scope those layouts to this immutable worker snapshot.
  const photos=node.attachments,identity=photos||node
  const key=width.toFixed(1)+'/'+base+(photos?'|'+node.text:''),found=cache.get(identity)
  if(found?.has(key))return found.get(key)!
  const owner=p.ctx.canvas
  const simple=!photos&&!node.runs&&typeof node.text==='string'&&typeof owner==='object'&&owner!==null
  let contentKey='',textMap:Map<string,Paragraph>|undefined
  if(simple) {
    textMap=byText.get(owner)
    if(!textMap)byText.set(owner,textMap=new Map())
    contentKey=key+'|'+(node.font?.family||'')+'|'+(node.font?.size||0)+'|'+node.text
    const hit=textMap.get(contentKey)
    if(hit) {
      const data=found||new Map<string,Paragraph>()
      if(data.size>=4)data.clear()
      data.set(key,hit)
      if(!found)cache.set(identity,data)
      return hit
    }
  }
  const data=found||new Map<string,Paragraph>(),spans:Span[]=[]
  const layout=drawing(p,a=>{
    a.measure_runs(oilPin(node),fixed(width),fixed(base),oilPin(spans))
    const start=a.text_start()
    return {width:points(a.text_width()),height:points(a.text_height()),last:points(a.text_last()),
      leading:points(a.text_leading()),geometry:a.cells.slice(start,start+a.text_size()),spans}
  })
  if(data.size>=4)data.clear()
  data.set(key,layout)
  if(!found)cache.set(identity,data)
  if(textMap) {
    if(textMap.size>=512)textMap.clear()
    textMap.set(contentKey,layout)
  }
  return layout
}

export function drawText(p:Paint,node:Element,layout:Paragraph,x:number,y:number,ink:string,dark:boolean,repaint?:()=>void,align=0) {
  if (p.setTextAlign) p.setTextAlign('left'); else p.ctx.textAlign = 'left'
  if(node.text)p.text.push(node.text)
  drawing(p,a=>{
    a.cells.set(layout.geometry,a.text_start())
    if(align)a.text_align(layout.spans.length,fixed(layout.width),align)
    a.text_draw(layout.spans.length,fixed(x),fixed(y),fixed(layout.leading),fixed(p.m.height),ink,dark,!!node.strikethrough)
  },{spans:layout.spans,repaint})
}
