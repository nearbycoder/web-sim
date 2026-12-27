import makeLocationCore from '../wasm/ios-location-core.mjs'
import { views, viewCall } from './views-wasm.mjs'
import { Activity } from './activity.mjs'

// Inline Markdown spans, links and token metadata are parsed by the pure
// zero-import Blood Wasm engine. The result is copied into ordinary JS values
// before returning so later calls cannot observe the shared workspace.
const core=makeLocationCore({})
const encoder=new TextEncoder()
const decoder=new TextDecoder('utf-8',{ignoreBOM:true})
const ORIGIN_BASE=Number(core.link_origin_offset())

const STYLE_EMPHASIS=1
const STYLE_STRONG=2
const STYLE_CODE=4
const STYLE_STRIKE=32
const STYLE_LINK=64
const KIND_NAMES=['text','escape','code','link','strong','emphasis','strike']

function sourceBytes(input) {
  if(typeof input==='string')return encoder.encode(input)
  if(input instanceof Uint8Array)return input
  if(ArrayBuffer.isView(input)&&input.BYTES_PER_ELEMENT===1)
    return new Uint8Array(input.buffer,input.byteOffset,input.byteLength)
  if(input instanceof ArrayBuffer)return new Uint8Array(input)
  return encoder.encode(input==null?'':String(input))
}

function decodeSlice(source,start,end) {
  if(end<=start)return ''
  return decoder.decode(source.subarray(start,end))
}

function applyStyle(target,style) {
  if(style&STYLE_EMPHASIS)target.emphasis=true
  if(style&STYLE_STRONG)target.strong=true
  if(style&STYLE_CODE)target.code=true
  if(style&STYLE_STRIKE)target.strike=true
  return target
}

export function parseInlineMarkdown(input) {
  const source=sourceBytes(input)
  const count=core.parse_inline_markdown(source)
  const runs=[]
  const parts=[]
  for(let i=0;i<count;i++) {
    const start=Number(core.markdown_run_start(i))
    const end=Number(core.markdown_run_end(i))
    const style=Number(core.markdown_run_style(i))
    const text=decodeSlice(source,start,end)
    const run={text}
    applyStyle(run,style)
    if(style&STYLE_LINK) {
      const linkStart=Number(core.markdown_run_link_start(i))
      const linkEnd=Number(core.markdown_run_link_end(i))
      run.link=decodeSlice(source,linkStart,linkEnd)
    }
    parts.push(text)
    runs.push(run)
  }
  return {text:parts.join(''),runs}
}

export function inlineMarkdown(input) {
  return parseInlineMarkdown(input)
}
export const parseMarkdown=parseInlineMarkdown
export const parseInlineContent=parseInlineMarkdown
export const parseInlineSpans=input=>parseInlineMarkdown(input).runs
export const splitInlineSpans=parseInlineSpans
export const inlineSpans=parseInlineSpans

export function parseInlineTokens(input) {
  const source=sourceBytes(input)
  const count=core.parse_inline_markdown(source)
  const tokens=[]
  for(let i=0;i<count;i++) {
    const start=Number(core.markdown_run_start(i))
    const end=Number(core.markdown_run_end(i))
    const style=Number(core.markdown_run_style(i))
    const kind=Number(core.markdown_run_kind(i))
    const depth=Number(core.markdown_run_depth(i))
    const token={type:KIND_NAMES[kind]??'text',kind:KIND_NAMES[kind]??'text',text:decodeSlice(source,start,end),start,end,depth}
    applyStyle(token,style)
    if(style&STYLE_LINK) {
      const linkStart=Number(core.markdown_run_link_start(i))
      const linkEnd=Number(core.markdown_run_link_end(i))
      token.link=decodeSlice(source,linkStart,linkEnd)
      token.url=token.link
    }
    tokens.push(token)
  }
  return tokens
}
export const tokenizeInline=parseInlineTokens
export const tokenizeInlineMarkdown=parseInlineTokens
export const tokenizeMarkdown=parseInlineTokens

export function parseInlineLink(input) {
  const source=sourceBytes(input)
  core.parse_inline_markdown(source)
  if(!core.markdown_link_found())return null
  const start=Number(core.markdown_link_start())
  const labelStart=Number(core.markdown_link_label_start())
  const labelEnd=Number(core.markdown_link_label_end())
  const urlStart=Number(core.markdown_link_url_start())
  const urlEnd=Number(core.markdown_link_url_end())
  const end=Number(core.markdown_link_end())
  const label=decodeSlice(source,labelStart,labelEnd)
  const url=decodeSlice(source,urlStart,urlEnd)
  return {start,end,labelStart,labelEnd,urlStart,urlEnd,label,url,text:label,link:url}
}
export const parseLink=parseInlineLink
export const findInlineLink=parseInlineLink

export function parseInlineLinks(input) {
  const source=sourceBytes(input)
  const count=core.parse_inline_markdown(source)
  const links=[]
  const byRange=new Map()
  for(let i=0;i<count;i++) {
    const style=Number(core.markdown_run_style(i))
    if(!(style&STYLE_LINK))continue
    const start=Number(core.markdown_run_start(i))
    const end=Number(core.markdown_run_end(i))
    const linkStart=Number(core.markdown_run_link_start(i))
    const linkEnd=Number(core.markdown_run_link_end(i))
    const key=linkStart+':'+linkEnd
    let entry=byRange.get(key)
    if(!entry) {
      entry={url:decodeSlice(source,linkStart,linkEnd),label:'',textStart:start,textEnd:end,urlStart:linkStart,urlEnd:linkEnd}
      byRange.set(key,entry)
      links.push(entry)
    }
    entry.label+=decodeSlice(source,start,end)
    if(start<entry.textStart)entry.textStart=start
    if(end>entry.textEnd)entry.textEnd=end
  }
  return links
}
export const findInlineLinks=parseInlineLinks

export function linkOrigin(url) {
  const source=sourceBytes(url)
  const length=Number(core.link_origin(source))
  if(!length)return ''
  return decodeSlice(core.bytes,ORIGIN_BASE,ORIGIN_BASE+length)
}
export const parseLinkOrigin=linkOrigin
export function linkOriginOrNull(url) {
  return linkOrigin(url)||null
}

// A result builder can write the members of a stack's TupleContent in place.
// No SwiftUI initializer is called for an inline custom View. The guest uses
// offsets supplied by three different metadata accessors to build this value.
export class InlineContent extends Activity {
  captureInlineTail(meta,source) {viewCall(this,views.capture_tail,meta,source)}
  captureInlineInsets(meta,source) {viewCall(this,views.inline_insets,meta,source)}
  captureInlineControl(meta,source) {
    const {page,building}=this
    try {viewCall(this,views.inline_control,meta,source)}
    finally {this.page=page;this.building=building}
  }
}
