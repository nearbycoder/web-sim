import { Auth } from './auth.mjs'
import makeCodecs from '../wasm/ios-codecs.mjs'

const codecs = makeCodecs({})
const TEXT_UTI = codecs.normalize_uti('public.utf8-plain-text')
const URL_UTI = codecs.normalize_uti('public.url')
const IMAGE_UTI = codecs.normalize_uti('public.png')
const CAT_NONE = 0
const CAT_TEXT = 2
const CAT_IMAGE = 3
const CAT_URL = 4
const MAX_CLIP_ITEMS = 32

function codecCount(count) {
  if (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0) {
    codecs.clipboard_set_change_count(count)
    return codecs.clipboard_change_count()
  }
  return count
}

function mirrorClipboardText(text, g) {
  try {
    codecs.clipboard_reset()
    codecs.clipboard_set_text(text == null ? '' : String(text))
    const count = g?.clipboardChanges
    if (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0) {
      codecs.clipboard_set_change_count(count)
    }
  } catch {}
}

function itemMatches(key, category, target) {
  if (typeof key !== 'string' || !key) return false
  const kind = codecs.clipboard_uti_category(key)
  if (kind === CAT_NONE) return false
  return kind === category || codecs.uti_conforms(key, target)
}

function itemValue(item, keys, category, target) {
  for (const key of keys) {
    if (Object.hasOwn(item, key)) {
      const value = item[key]
      if (value !== undefined && value !== null) return value
    }
  }
  for (const key in item) {
    if (!Object.hasOwn(item, key)) continue
    if (!itemMatches(key, category, target)) continue
    const value = item[key]
    if (value !== undefined && value !== null) return value
  }
  return undefined
}

function hasCodecItems(values, uti, query, fallback) {
  if (values.length > MAX_CLIP_ITEMS) return fallback()
  try {
    codecs.clipboard_reset()
    for (const value of values) {
      const isBytes = ArrayBuffer.isView(value) && value.BYTES_PER_ELEMENT === 1
      if (typeof value !== 'string' && !isBytes) return fallback()
      if (codecs.clipboard_add_item(uti, value) === 0) return fallback()
    }
    return query()
  } catch {
    return fallback()
  }
}

function codecTextValue(value) {
  if (typeof value !== 'string') return value
  try {
    codecs.clipboard_reset()
    codecs.clipboard_set_text(value)
    const result = codecs.clipboard_string()
    if (result === value) return result
  } catch {}
  return value
}

function codecUrlValue(value) {
  if (typeof value !== 'string') return value
  try {
    codecs.clipboard_reset()
    codecs.clipboard_set_url(value)
    const result = codecs.clipboard_url()
    if (result === value) return result
  } catch {}
  return value
}

function codecImageValue(value) {
  const isBytes = ArrayBuffer.isView(value) && value.BYTES_PER_ELEMENT === 1
  if (!isBytes && typeof value !== 'string') return value
  try {
    codecs.clipboard_reset()
    codecs.clipboard_set_image(value)
    const length = codecs.clipboard_image()
    if (isBytes) {
      if (length !== value.byteLength) return value
      const found = codecs.bytes.subarray(0, length)
      const source = new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
      for (let i = 0; i < length; i++) if (found[i] !== source[i]) return value
      return value
    }
    if (typeof value === 'string') {
      const text = new TextDecoder().decode(codecs.bytes.subarray(0, length))
      if (text === value) return value
    }
  } catch {}
  return value
}

function readChangeCount(g) {
  return codecCount(g?.clipboardChanges)
}

function ensurePasteboard(g) {
  if(!g._pasteboard) {
    g._pasteboard={strings:g.clipboard?[g.clipboard]:[],urls:[],images:[],items:[],lastSynced:g.clipboard}
  }
  // If Foundation updated g.clipboard directly (e.g. via Oil write_clipboard), resync strings.
  if(g._pasteboard.lastSynced!==g.clipboard) {
    g._pasteboard.strings=g.clipboard?[g.clipboard]:[]
    g._pasteboard.urls=[]
    g._pasteboard.images=[]
    g._pasteboard.items=g.clipboard?[{ [TEXT_UTI]: g.clipboard }]:[]
    g._pasteboard.lastSynced=g.clipboard
  }
  return g._pasteboard
}

function commitPasteboard(g,pb,primaryText='') {
  g.foundation.run('write_clipboard',{text:primaryText})
  pb.lastSynced=g.clipboard
  mirrorClipboardText(primaryText,g)
}

function unwrapArray(g,ref) {
  const val=g.objects.get(ref)?.value
  if(!Array.isArray(val))return []
  return val.map(item=>typeof item==='number'&&g.objects.has(item)?g.objects.get(item).value:item)
}

export function pasteboardMessage(g,obj,name,selector) {
  if(name!=='UIPasteboard')return false
  if(selector==='generalPasteboard') {
    g.ret(g.sharedObject('UIPasteboard'))
    return true
  }
  const pb=ensurePasteboard(g)
  switch(selector) {
    case 'setString:': {
      const val=g.objects.get(g.x(2))?.value
      const str=typeof val==='string'?val:''
      pb.strings=str?[str]:[]
      pb.urls=[]
      pb.images=[]
      pb.items=str?[{ [TEXT_UTI]: str }]:[]
      commitPasteboard(g,pb,str)
      return true
    }
    case 'string': {
      const first=pb.strings[0]
      g.ret(first&&first.length>0?g.object('NSString',codecTextValue(first)):0)
      return true
    }
    case 'setStrings:': {
      const arr=g.x(2)?unwrapArray(g,g.x(2)).filter(v=>typeof v==='string'):[]
      pb.strings=arr
      pb.urls=[]
      pb.images=[]
      pb.items=arr.map(s=>({ [TEXT_UTI]: s }))
      commitPasteboard(g,pb,arr[0]||'')
      return true
    }
    case 'strings': {
      if(!pb.strings.length){g.ret(0);return true}
      g.ret(g.object('NSArray',pb.strings.map(s=>g.object('NSString',s))))
      return true
    }
    case 'setURL:': {
      const val=g.objects.get(g.x(2))?.value
      const url=typeof val==='string'&&val.length>0?val:null
      pb.urls=url?[url]:[]
      pb.strings=[]
      pb.images=[]
      pb.items=url?[{ [URL_UTI]: url }]:[]
      commitPasteboard(g,pb,'')
      return true
    }
    case 'URL': {
      const first=pb.urls[0]
      g.ret(first?g.object('NSURL',codecUrlValue(first)):0)
      return true
    }
    case 'setURLs:': {
      const arr=g.x(2)?unwrapArray(g,g.x(2)).filter(v=>typeof v==='string'&&v.length>0):[]
      pb.urls=arr
      pb.strings=[]
      pb.images=[]
      pb.items=arr.map(u=>({ [URL_UTI]: u }))
      commitPasteboard(g,pb,'')
      return true
    }
    case 'URLs': {
      if(!pb.urls.length){g.ret(0);return true}
      g.ret(g.object('NSArray',pb.urls.map(u=>g.object('NSURL',u))))
      return true
    }
    case 'setImage:': {
      const val=g.objects.get(g.x(2))?.value
      pb.images=val?[val]:[]
      pb.strings=[]
      pb.urls=[]
      pb.items=val?[{ [IMAGE_UTI]: val }]:[]
      commitPasteboard(g,pb,'')
      return true
    }
    case 'image': {
      const first=pb.images[0]
      g.ret(first?g.object('UIImage',codecImageValue(first)):0)
      return true
    }
    case 'hasStrings':
      g.ret(hasCodecItems(pb.strings,TEXT_UTI,()=>codecs.clipboard_has_strings(),()=>pb.strings.some(s=>s.length>0))?1:0)
      return true
    case 'hasURLs':
      g.ret(hasCodecItems(pb.urls,URL_UTI,()=>codecs.clipboard_has_urls(),()=>pb.urls.length>0)?1:0)
      return true
    case 'hasImages':
      g.ret(hasCodecItems(pb.images,IMAGE_UTI,()=>codecs.clipboard_has_images(),()=>pb.images.length>0)?1:0)
      return true
    case 'changeCount':
      g.ret(readChangeCount(g))
      return true
    case 'numberOfItems':
      g.ret(Math.max(pb.items.length,pb.strings.length,pb.urls.length,pb.images.length))
      return true
    case 'items':
      g.ret(g.object('NSArray',pb.items.map(item=>g.object('NSDictionary',{...item}))))
      return true
    case 'setItems:': {
      const raw=g.x(2)?unwrapArray(g,g.x(2)):[]
      pb.items=raw.filter(v=>v&&typeof v==='object').map(v=>({...v}))
      pb.strings=pb.items.map(i=>itemValue(i,[TEXT_UTI,'public.text'],CAT_TEXT,'public.text')).filter(v=>typeof v==='string')
      pb.urls=pb.items.map(i=>itemValue(i,[URL_UTI],CAT_URL,'public.url')).filter(v=>typeof v==='string')
      pb.images=pb.items.map(i=>itemValue(i,[IMAGE_UTI,'public.image'],CAT_IMAGE,'public.image')).filter(Boolean)
      commitPasteboard(g,pb,pb.strings[0]||'')
      return true
    }
    default:
      return false
  }
}

export function getHostPasteboardText(g) {
  if(!g||typeof g!=='object')return ''
  const pb=ensurePasteboard(g)
  if(pb.strings.length>0&&typeof pb.strings[0]==='string')return codecTextValue(pb.strings[0])
  return typeof g.clipboard==='string'?codecTextValue(g.clipboard):''
}

export function setHostPasteboardText(g,text) {
  if(!g||typeof g!=='object')return ''
  const s=text==null?'':String(text)
  if(typeof g.writeClipboard==='function') {
    g.writeClipboard(s)
  } else {
    g.clipboard=s
    const pb=ensurePasteboard(g)
    pb.strings=s?[s]:[]
    pb.urls=[]
    pb.images=[]
    pb.items=s?[{ [TEXT_UTI]: s }]:[]
    pb.lastSynced=s
    mirrorClipboardText(s,g)
  }
  return s
}

// This private string belongs to one simulated process. Neither persistent
// app storage nor browser clipboard APIs participate in pasteboard access.
export class Clipboard extends Auth {
  clipboard=''
  get clipboardChanges() {return codecCount(this.foundation.clipboard_count())}
  writeClipboard(text) {
    const s=text==null?'':String(text)
    this.foundation.run('write_clipboard',{text:s})
    mirrorClipboardText(s,this)
    if(this._pasteboard) {
      this._pasteboard.strings=s?[s]:[]
      this._pasteboard.urls=[]
      this._pasteboard.images=[]
      this._pasteboard.items=s?[{ [TEXT_UTI]: s }]:[]
      this._pasteboard.lastSynced=this.clipboard
    }
  }
  getHostPasteboardText() {return getHostPasteboardText(this)}
  setHostPasteboardText(text) {return setHostPasteboardText(this,text)}
}
