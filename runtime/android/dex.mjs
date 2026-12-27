// One private Oil instance per Activity task. No IPC, dynamic dispatch to
// host properties, executable code generation, or Android service handles.
import makeDex from '../wasm/dex.mjs'
import makeDexHost from '../wasm/dexhost.mjs'
import { androidHttps } from './https.mjs'
import { browserIntent } from './browser.mjs'
import { androidKeys } from './keys.mjs'
import { androidKeyStore } from './keystore.mjs'
import { androidSQLite } from './sqlite.mjs'
import { GuestCookies } from '../guest-cookies.mjs'
import { decodeImage, imageFromData, valid } from '../bitmap.mjs'
import { assetRules, imageInput, pixelBuffer } from '../assets.mjs'

const dexHost = makeDexHost()
const utf16 = new TextDecoder('utf-16le')

const tzFormatters = new Map()
function resolveTimeZoneOffset(name, epochMs) {
  if (typeof name !== 'string' || !name || name.length > 64) return 0
  if (name === 'UTC' || name === 'GMT' || name === 'Etc/UTC' || name === 'Etc/GMT' || name === 'Z') {
    return 0x100000000
  }
  const fixed = /^(?:GMT|UTC)([+-])(\d{1,2})(?::?(\d{2}))?$/.exec(name)
  if (fixed) {
    const hh = Number(fixed[2]), mm = Number(fixed[3] ?? '0')
    if (hh > 23 || mm > 59) return 0
    const offset = (fixed[1] === '-' ? -1 : 1) * ((hh * 60 + mm) * 60000)
    return 0x100000000 + (offset >>> 0)
  }
  try {
    let fmt = tzFormatters.get(name)
    if (!fmt) {
      fmt = new Intl.DateTimeFormat('en-US', {
        timeZone: name, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
      })
      if (tzFormatters.size >= 64) tzFormatters.clear()
      tzFormatters.set(name, fmt)
    }
    const ms = Number.isFinite(epochMs) ? epochMs : Date.now()
    const parts = fmt.formatToParts(new Date(ms))
    let y = 0, mo = 1, d = 1, h = 0, mi = 0, s = 0
    for (const p of parts) {
      if (p.type === 'year') y = Number(p.value)
      else if (p.type === 'month') mo = Number(p.value)
      else if (p.type === 'day') d = Number(p.value)
      else if (p.type === 'hour') h = Number(p.value) % 24
      else if (p.type === 'minute') mi = Number(p.value)
      else if (p.type === 'second') s = Number(p.value)
    }
    const localUtc = Date.UTC(y, mo - 1, d, h, mi, s)
    const refUtc = Math.floor(ms / 1000) * 1000
    const offset = Math.round((localUtc - refUtc) / 60000) * 60000
    return 0x100000000 + (offset >>> 0)
  } catch {
    return 0
  }
}

export function parseWebPHeader(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 30) return undefined
  if (bytes[0] !== 0x52 || bytes[1] !== 0x49 || bytes[2] !== 0x46 || bytes[3] !== 0x46 ||
      bytes[8] !== 0x57 || bytes[9] !== 0x45 || bytes[10] !== 0x42 || bytes[11] !== 0x50) return undefined
  const c0 = bytes[12], c1 = bytes[13], c2 = bytes[14], c3 = bytes[15]
  if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x58) {
    const flags = bytes[20]
    const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16))
    const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16))
    if (width > 0 && height > 0 && width <= 65535 && height <= 65535) {
      return { width, height, hasAlpha: !!(flags & 0x10) }
    }
    return undefined
  }
  if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x4c) {
    if (bytes[20] !== 0x2f) return undefined
    const bits = (bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | (bytes[24] << 24)) >>> 0
    const width = (bits & 0x3fff) + 1
    const height = ((bits >>> 14) & 0x3fff) + 1
    return { width, height, hasAlpha: !!((bits >>> 28) & 1) }
  }
  if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x20) {
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return undefined
    const width = (bytes[26] | (bytes[27] << 8)) & 0x3fff
    const height = (bytes[28] | (bytes[29] << 8)) & 0x3fff
    if (width > 0 && height > 0) return { width, height, hasAlpha: false }
  }
  return undefined
}

// Keep only immutable file spans and a copy of the small Oil header alive
// across a deferred save, even if the task closes before encryption starts.
function fileSnapshot(metadata, files, payload) {
  return () => {
    const bytes = new Uint8Array(metadata.length + payload)
    bytes.set(metadata)
    let offset = metadata.length
    for (const file of files) {
      bytes.set(file, offset)
      offset += file.length
    }
    return bytes
  }
}

// Unicode general categories in java.lang.Character order. Unicode's
// binary case properties also cover characters outside Lu and Ll.
const categories = [
  /\p{Cn}/u,/\p{Lu}/u,/\p{Ll}/u,/\p{Lt}/u,/\p{Lm}/u,/\p{Lo}/u,/\p{Mn}/u,/\p{Me}/u,
  /\p{Mc}/u,/\p{Nd}/u,/\p{Nl}/u,/\p{No}/u,/\p{Zs}/u,/\p{Zl}/u,/\p{Zp}/u,/\p{Cc}/u,
  /\p{Cf}/u,null,/\p{Co}/u,/\p{Cs}/u,/\p{Pd}/u,/\p{Ps}/u,/\p{Pe}/u,/\p{Pc}/u,
  /\p{Po}/u,/\p{Sm}/u,/\p{Sc}/u,/\p{Sk}/u,/\p{So}/u,/\p{Pi}/u,/\p{Pf}/u,
]
function unicodeProperty(value) {
  const ch = String.fromCodePoint(value)
  return categories.findIndex(test=>test?.test(ch)) | (/\p{Uppercase}/u.test(ch) ? 32 : /\p{Lowercase}/u.test(ch) ? 64 : 0)
}

// WebAssembly has no floating remainder or trigonometric instructions.
// All other float operations stay inside the Oil module.
function floats() {
  const bits = new Uint32Array(1), f32 = new Float32Array(bits.buffer)
  const encode = n => { f32[0] = n; return bits[0] }
  const decode = n => { bits[0] = n; return f32[0] }
  return (operation, left, right) => {
    const x = decode(left), y = decode(right)
    switch (operation) {
      case 7: return encode(x % y)
      case 13: return encode(Math.sin(x))
      case 14: return encode(Math.cos(x))
      default: throw new Error('Invalid DEX floating-point operation.')
    }
  }
}

// Remainder and transcendentals still use two raw words per argument.
function doubles() {
  const bits = new BigUint64Array(1), f64 = new Float64Array(bits.buffer)
  const encode = n => { f64[0] = n; return bits[0] }
  const decode = n => { bits[0] = n; return f64[0] }
  return (operation,a,b,c,d) => {
    const left = BigInt(a) | BigInt(b) << 32n
    const x = decode(left), y = decode(BigInt(c) | BigInt(d) << 32n)
    switch (operation) {
      case 4: return encode(x % y)
      case 13: return encode(Math.sin(x))
      case 14: return encode(Math.cos(x))
      case 17: return encode(Math.pow(x,y))
      case 18: return encode(Math.acos(x))
      case 19: return encode(Math.atan2(x,y))
      case 20: return encode(Math.cbrt(x))
      case 21: return encode(Math.exp(x))
      case 22: return encode(Math.hypot(x,y))
      case 23: return encode(Math.log(x))
      case 24: return encode(Math.log10(x))
      case 25: return encode(Math.tan(x))
      case 26: return encode(Math.asin(x))
      case 27: return encode(Math.atan(x))
      case 28: return encode(Math.expm1(x))
      case 29: return encode(Math.log1p(x))
      case 30: return encode(Math.sinh(x))
      case 31: return encode(Math.cosh(x))
      case 32: return encode(Math.tanh(x))
      default: throw new Error('Invalid DEX wide floating-point operation.')
    }
  }
}

/**
 * @param {Uint8Array|Uint8Array[]} dex
 * @param {{android?:{activity:string,browserReturns?:{activity:string,scheme:string,host:string,path?:string}[],application?:string,target?:number,applicationFlags?:number,processLifecycle?:boolean,workManager?:boolean,components?:{name:string,receiver:boolean,enabled:boolean}[],widgetProviders?:string[],services?:{name:string,types:number}[],servicePermissions?:string[],permissions?:string[],internet?:boolean,networkSecurityConfig?:boolean},revision?:string,bundle:string,title:string,version?:string,build?:string}} app
 * @param {{
 *   measure:(value:string,size:number,bold:boolean,face?:number)=>number,
 *   fontMetric?:(size:number,bold:boolean,slot:number,face?:number)=>number,
 *   font?:(slot:number,bytes:Uint8Array,weight:number,slant:number)=>void,
 *   bitmap?:(id:number,width:number,height:number,pixels:Uint8Array)=>void,
 *   raster?:(action:number,id:number,x:number,y:number,w:number,h:number,rgba?:Uint8Array)=>void,
 *   operation?:(code:number,words:Uint32Array,scalars:Float32Array,label:string,target?:number)=>void,
 *   batch?:(words:Uint32Array,scalars:Float32Array,start:number,end:number,read:(offset:number,count:number)=>string)=>void,
 *   box:(x:number,y:number,w:number,h:number,radius:number,color:number)=>void,
 *   label:(value:string,x:number,y:number,w:number,size:number,bold:boolean,color:number,align:number,face?:number)=>void,
 *   control:(id:number,label:string,x:number,y:number,w:number,h:number,disabled:boolean)=>void,
 * }} canvas
 * @param {{get:(id:number)=>string|undefined}} [strings]
 * @param {{profile:string,update:(action:()=>void)=>void,log?:(kind:string,value:unknown)=>void,store?:object,fetcher?:typeof fetch,issuers?:Uint8Array[],verifiedBaseConfig?:boolean,localHttp?:number}} [network]
 * @param {{snapshot?:Uint8Array,save:(bytes:Uint8Array)=>void,saveDeferred?:(assemble:()=>Uint8Array)=>void,invalid:()=>void,
 *   keystore?:{snapshot?:Uint8Array,save:(bytes:Uint8Array)=>void,invalid:()=>void}}} [preferences]
 * @param {{
 *   resourceNames?:ReadonlyMap<number,readonly [string,string]>,
 *   resourceXML?:(id:number)=>object|undefined,
 *   selectResources?:(dpi:number,dark:boolean)=>boolean,
 *   resourceFont?:(id:number,index:number)=>{bytes:Uint8Array,weight:number,slant:number}|undefined,
 *   resourceFile?:(id:number)=>Uint8Array|undefined,
 *   classResource?:(path:string)=>Uint8Array|undefined,
 *   assetFile?:(path:string)=>Uint8Array|undefined,
 *   assetList?:(path:string)=>string[],
 *   resourceValues?:ReadonlyMap<number,{type:number,data:number,string?:string,density?:number,window?:ReadonlyMap<number,number>}>,
 *   refreshRate?:()=>number,
 *   feedback?:(haptic:boolean,effect:number)=>boolean,
 *   permissions?:Record<string,string>,
 *   request?:(name:string,reply:(granted:boolean)=>void)=>void,
 *   post?:(title:string,body:string,data:Record<string,unknown>)=>boolean|void,
 *   cancelNotification?:(id?:number,tag?:string)=>void,
 *   offerURL?:(request:{type:"external"|"authentication",url:string,callback?:{scheme:string,host:string,path:string}},reply:(value?:string)=>void)=>void,
 *   pickerUnavailable?:(reason:'directory'|'capacity'|'busy'|'unsupported')=>void,
 *   webview?:{
 *     load?:(id:number,op:number,url:string,html:string,baseUrl:string)=>boolean,
 *     eval?:(id:number,evalId:number,script:string)=>boolean,
 *     jsInterface?:(id:number,add:boolean,name:string)=>void,
 *   },
 *   media?:{
 *     vibrate?:(durationMs:number,amplitude:number)=>void,
 *     audio?:(op:number,id:number,a:number,b:number,data:string)=>number|void,
 *   },
 *   onClipboard?:(text:string)=>void,
 *   onShare?:(payload:{mime:string,title:string,text:string})=>void,
 *   decodeWebP?:(id:number,bytes:Uint8Array,w:number,h:number)=>Uint8Array|boolean|undefined,
 *   isActive?:()=>boolean, update?:(action:()=>unknown)=>void, cooperativeIO?:boolean,
 * }} [services]
 */
export function openDex(dex, app, canvas, strings, network, preferences, services) {
  const activity = app.android?.activity
  if (!activity || !dexHost.valid_class_len(activity.length, true)) throw new Error('Missing or invalid Android launcher activity.')
  const application = app.android?.application
  if (application && !dexHost.valid_class_len(application.length, false)) throw new Error('Invalid Android application class.')
  const readUtf16 = (offset, count, vm = oil, exact = false) => {
    if (!count) return ''
    // Editor offsets count every Java char, including a leading BOM and
    // unpaired surrogates that TextDecoder would strip or replace.
    if (count <= 32 || exact) {
      const b = vm.bytes
      let value = ''
      for (let i = 0; i < count; i++) value += String.fromCharCode(b[offset + i * 2] | (b[offset + i * 2 + 1] << 8))
      return value
    }
    return utf16.decode(vm.bytes.subarray(offset, offset + count * 2))
  }
  const string = (span,vm=oil,exact=false) => {
    if (!span) return ''
    return readUtf16(span >>> 0, Math.floor(span / 0x100000000), vm, exact)
  }
  const symbol = span => string(span).slice(0, 128).replace(/[\x00-\x1f\x7f]/g, '')
  const displayText = (span, caps) => caps ? string(span).toUpperCase() : string(span)
  let closed=false, paused=false, pendingURL
  /** @type {number|null} */
  let clockOverride = null
  const rpcF32Buf = new ArrayBuffer(8)
  const rpcU32 = new Uint32Array(rpcF32Buf), rpcF32 = new Float32Array(rpcF32Buf), rpcF64 = new Float64Array(rpcF32Buf)

  const deferred=[]
  const active = () => !closed && !paused && !oil.finished() && (services?.isActive?.() ?? true)
  // Permission replies and independent guest workers can finish while
  // paused. Resume them in order and discard them on task replacement.
  function dispatch(action) {
    queueMicrotask(()=>{
      if (closed || oil.finished()) return
      if (!active()) { deferred.push(action); return }
      if (services?.update) services.update(action)
      else action()
    })
  }
  const random = new Uint32Array(1)
  const segmenters = []
  const collators = []
  const words = new Uint32Array(1), scalar = new Float32Array(words.buffer)
  // Paired native command words are valid for the duration of one draw.
  // Cache the views instead of allocating arrays for each primitive.
  let command, geometry, memU32, memF32, resourceIndex
  const batchU32 = new Uint32Array(26), batchF32 = new Float32Array(batchU32.buffer)
  // A browser owns each Canvas2D backing store. A host without Canvas
  // can still exercise the pixel APIs against an isolated RGBA buffer.
  const rasterIds = new Set(), cpuPixels = new Map()
  // The picker receives copies of explicit selections, never paths or
  // browser File handles. Keep them separate from both file volumes.
  /** @type {Uint8Array[]} */
  const picked = []
  let pickerId = 0, pickerNotice = false
  // Byte storage only. Oil owns the two volumes' names, handles, quotas
  // and inode lifetimes. The keys include the VM's object generation.
  const cache = new Map()
  let cacheBytes = 0
  /** @type {Uint8Array|undefined} */
  let restoring
  /** @type {Uint8Array[]} */
  let files = []
  let staged = 0
  function clearCache() {
    cache.clear()
    picked.length = 0
    pickerId = 0
    cacheBytes = 0
    files = []
    staged = 0
  }
  // WebKit has a separate, task-local store. Never consult the browser's
  // own cookies or the app's native HTTPS session.
  let webKitCookies
  // These read-only host operations may also serve a detached inspection.
  // Resolve every pointer against the VM that supplied it.
  // Only class paths too large to reside in the Wasm image have a
  // backing buffer. The two VMs share immutable bytes, never cache tags.
  let dexTail
  function readServices(instance) {
    const decode = span => string(span,instance())
    return {
      picker_read(id, dest, count) {
        const bytes = picked[id - 1]
        if (!bytes || count !== bytes.byteLength) throw new Error('Invalid Android document grant.')
        instance().bytes.set(bytes, dest)
      },
      cache_read(id, at, dest, count) {
        const data = cache.get(id)
        if (!data || at + count > data.length) throw new Error('Invalid Android file read.')
        instance().bytes.set(data.subarray(at, at + count), dest)
      },
      dex_page(offset,dest,n) {
        if (!dexTail || offset+n > dexTail.length) throw new Error('Truncated DEX page.')
        instance().bytes.set(dexTail.subarray(offset,offset+n),dest)
      },
      refresh_rate: () => services?.refreshRate?.() ?? 0,
      monotonic_ms: () => Math.floor(performance.now()),
      wall_time_ms: () => clockOverride !== null ? clockOverride : Date.now(),
      tz_offset_ms: (nameSpan, epochMs) => resolveTimeZoneOffset(decode(nameSpan), Number(epochMs)),
      resource_xml(id, parser) {
        const tree = services?.resourceXML?.(id)
        if (!tree) return false
        // Copy only this resource. The VM bounds depth and stores the cursor,
        // node relationships, attributes and parser state in its own heap.
        const ref = value => value == null ? 0 : instance().import_text(value)
        function append(node) {
          instance().xml_begin(parser,ref(node.name),ref(node.namespace),ref(node.text),node.line ?? 0)
          const attribute = (name,a) => instance().xml_attribute(parser,ref(name),ref(a.namespace),a.resourceId ?? 0,
            a.type,a.data ?? 0,ref(a.string),ref(a.raw))
          if (node.attributeList) for (const a of node.attributeList) attribute(a.name,a)
          else for (const [name,a] of Object.entries(node.attributes ?? {})) attribute(name,a)
          for (const child of node.children ?? []) append(child)
          instance().xml_end(parser)
        }
        append(tree)
        return true
      },
      resource_id(kind,name) {
        if (!resourceIndex) {
          resourceIndex = new Map()
          for (const [id,[type,key]] of services?.resourceNames ?? []) {
            let byName = resourceIndex.get(type)
            if (!byName) resourceIndex.set(type,byName=new Map())
            byName.set(key,id)
          }
        }
        return resourceIndex.get(decode(kind))?.get(decode(name)) ?? 0
      },
      resource_value(id, index) {
        const value = services?.resourceValues?.get(id)
        if (!value) return 0
        if (index === 2) {
          if (value.string === undefined) return 0
          if (typeof value.string !== 'string' || !dexHost.valid_resource_text(value.string.length)) throw new Error('Invalid Android resource text.')
          return instance().import_text(value.string)
        }
        const n = index >= 4 ? value.window?.get(index) ?? 0
          : index === 0 ? value.type : index === 1 ? value.data : value.density ?? 0
        if (!Number.isInteger(n) || n < 0 || !dexHost.valid_resource_value(index, n)) throw new Error('Invalid Android resource value.')
        return n
      },
      resource_component(id, index) {
        const value = services?.resourceNames?.get(id)?.[index]
        if (!value) return 0
        if (typeof value !== 'string' || !dexHost.valid_resource_text(value.length)) throw new Error('Invalid Android resource name.')
        return instance().import_text(value)
      },
      resource_text(id) {
        const value = strings?.get(id)
        if (value === undefined) return 0
        if (typeof value !== 'string') throw new Error('Invalid Android string resource.')
        if (!dexHost.valid_resource_text(value.length)) throw new Error('Oversized Android string resource.')
        return instance().import_text(value)
      },
      segment_units(span,mode,out) {
        const value = decode(span)
        const flags = new Uint16Array(instance().bytes.buffer,instance().bytes.byteOffset + out,value.length)
        flags.fill(0)
        const iterator = segmenters[mode] ??= new Intl.Segmenter('en-US',{granularity:['grapheme','word','sentence'][mode]})
        for (const part of iterator.segment(value)) flags[part.index + part.segment.length - 1] = 1
      },
      unicode_compare(left,right,strength) {
        const sensitivity = ['base','accent','variant'][strength]
        if (!sensitivity) throw new Error('Unsupported Android collation strength.')
        const collator = collators[strength] ??= new Intl.Collator('en-US',{sensitivity})
        const vm = instance()
        return Math.sign(collator.compare(string(left,vm,true),string(right,vm,true))) >>> 0
      },
      unicode_property: unicodeProperty,
      unicode_transform(span, mode) {
        const src = decode(span)
        const out = mode === 0 ? src.toLowerCase() : mode === 1 ? src.toUpperCase()
          : src.normalize(['NFD','NFC','NFKD','NFKC'][mode-2])
        const ref = instance().allocate_utf16(out.length)
        const view = new Uint16Array(instance().bytes.buffer,instance().bytes.byteOffset + instance().utf16_start(ref),out.length)
        for (let i=0; i<out.length; i++) view[i] = out.charCodeAt(i)
        return ref
      },
      float_extra: floats(),
      double_extra: doubles(),
      font_metric(size, bold, slot, face) {
        if (!canvas.fontMetric) return 0
        words[0] = size
        scalar[0] = canvas.fontMetric(scalar[0],bold,slot,face) || 0
        return words[0]
      },
      measure_paint(value, size, bold, face) {
        words[0] = size
        scalar[0] = canvas.measure(decode(value),scalar[0],bold,face)
        return words[0]
      },
      measure_text(value, size, bold, caps, face) {
        return Math.ceil(canvas.measure(caps ? decode(value).toUpperCase() : decode(value), size, bold, face))
      },
    }
  }
  const sqlite = androidSQLite(()=>oil)
  const oil = makeDex({
    ...sqlite.imports,
    ...readServices(()=>oil),
    cache_resize(id, capacity) {
      const old = cache.get(id)
      const total = cacheBytes - (old?.length ?? 0) + capacity
      // Geometric growth retains less than twice the logical byte quota.
      if (capacity > oil.cache_limit() || total > 2 * (oil.cache_limit() + oil.durable_limit())) return false
      if (capacity) {
        const data = new Uint8Array(capacity)
        if (old) data.set(old.subarray(0, capacity))
        cache.set(id, data)
      } else cache.delete(id)
      cacheBytes = total
      return true
    },
    cache_write(id, at, src, count) {
      const data = cache.get(id)
      if (!data || at + count > data.length || src + count > oil.bytes.length) throw new Error('Invalid Android file write.')
      data.set(oil.bytes.subarray(src, src + count), at)
    },
    accessibility_node() {},
    webview_load(id, op, urlSpan, htmlSpan, baseSpan) {
      if (!services?.webview?.load) return false
      return !!services.webview.load(id, op,
        urlSpan ? string(urlSpan, oil, true) : '',
        htmlSpan ? string(htmlSpan, oil, true) : '',
        baseSpan ? string(baseSpan, oil, true) : '')
    },
    webview_eval(id, evalId, scriptSpan) {
      if (!services?.webview?.eval) return false
      return !!services.webview.eval(id, evalId, scriptSpan ? string(scriptSpan, oil, true) : '')
    },
    webview_js_iface(id, add, nameSpan) {
      services?.webview?.jsInterface?.(id, !!add, nameSpan ? string(nameSpan, oil, true) : '')
    },
    host_clipboard_changed(valueSpan) {
      services?.onClipboard?.(valueSpan ? string(valueSpan, oil, true) : '')
    },
    host_share(mimeSpan, titleSpan, textSpan) {
      services?.onShare?.({
        mime: mimeSpan ? string(mimeSpan, oil, true) : '',
        title: titleSpan ? string(titleSpan, oil, true) : '',
        text: textSpan ? string(textSpan, oil, true) : '',
      })
    },
    webkit_cookie(op,urlSpan,lineSpan) {
      const jar=webKitCookies??=new GuestCookies()
      if (op===1) {
        const stored=jar.set(string(urlSpan),[string(lineSpan)])
        if (stored) jar.save()
        return +stored
      }
      if (op===2) {
        const header=jar.header(string(urlSpan))
        return header && header.length<=8192 ? oil.import_text(header) : 0
      }
      if (op===6) { jar.save(); return 0 }
      const all=jar.all()
      if (op===3) return +!!all.length
      if (op===4) {
        const session=all.filter(cookie=>!cookie.isPersistent())
        for (const item of session) jar.remove(item)
        return +!!session.length
      }
      if (op===5) { jar.clear(); return +!!all.length }
      return 0
    },
    failure(message, detail) {
      const value = message === 'Unsupported DEX opcode' ? '0x' + detail.toString(16).padStart(2, '0') : detail
      throw new Error(message + (value ? ' (' + value + ')' : '') + '.')
    },
    unsupported(kind, type, name) {
      const owner = symbol(type).replace(/^L|;$/g, '').replaceAll('/', '.')
      if (kind === 'reflection') throw new Error('Unsupported Android reflection via java.lang.Class.' + symbol(name) + ' on ' + owner + '.')
      throw new Error('Unsupported Android ' + kind + ' ' + owner + (name ? '.' + symbol(name) : '') + '.')
    },
    view_feedback: (haptic,effect) => active() && (services?.feedback?.(haptic,effect) ?? false),
    media_vibrate(durationMs, amplitude) {
      if (active()) services?.media?.vibrate?.(durationMs, amplitude)
    },
    media_audio(op, id, a, b, data) {
      if (!active()) return 0
      const res = services?.media?.audio?.(op, id, a, b, data ? string(data) : '')
      return typeof res === 'number' && Number.isFinite(res) && res > 0 ? Math.min(600000, Math.round(res)) : 0
    },
    random_word: () => crypto.getRandomValues(random)[0],
    select_resources(dpi,dark) {
      const changed = services?.selectResources?.(dpi,dark) ?? false
      if (changed) resourceIndex = undefined
      return changed
    },
    font_resource(id, index, remaining, slot) {
      const font = services?.resourceFont?.(id,index)
      if (!font) return 0
      const {bytes,weight,slant} = font
      if (!(bytes instanceof Uint8Array) || !Number.isInteger(weight) || weight < 0 || !Number.isInteger(slant) || slant < 0) return 0
      const packed = dexHost.pack_font_resource(bytes.length, remaining, weight, slant)
      if (!packed) return 0
      canvas.font?.(slot,bytes,weight,slant)
      return packed
    },
    class_resource(name) {
      const data = services?.classResource?.(string(name))
      if (!(data instanceof Uint8Array)) return 0
      const ref = oil.class_stream(data.byteLength)
      if (ref && data.byteLength) oil.bytes.set(data, oil.class_stream_start(ref))
      return ref
    },
    asset_file(name) {
      const data = services?.assetFile?.(string(name))
      if (!(data instanceof Uint8Array)) return 0
      const ref = oil.asset_stream(data.byteLength)
      if (ref && data.byteLength) oil.bytes.set(data, oil.asset_stream_start(ref))
      return ref
    },
    asset_list(path, arrayType) {
      const names = services?.assetList?.(string(path))
      const list = Array.isArray(names) ? names : []
      const count = Math.min(list.length, 4096)
      const arr = oil.asset_list_new(arrayType, count)
      for (let i = 0; i < count; i++) oil.asset_list_set(arr, i, String(list[i]))
      return arr
    },
    // ImageDecoder passes only a bounded span of private VM bytes. Probe
    // dimensions first, then decode into an already budgeted raster after
    // the guest's onHeaderDecoded callback has selected its output size.
    decode_raster(offset,size,id,w,h,bitmap) {
      const bytes = oil.bytes.subarray(offset,offset+size)
      if (bytes.length !== size || !size || size > 1048576) return 0
      const kind = imageInput(bytes,bitmap ? assetRules.bitmap_factory_kind : assetRules.image_decoder_kind)
      const sampled = kind === 'sampled-jpeg'
      const largePNG = kind === 'bitmap-png'
      if (!largePNG && !sampled && kind !== 'jpeg' && kind !== 'png') {
        if (!services?.decodeWebP) return 0
        const webp = parseWebPHeader(bytes)
        if (!webp) return 0
        const maxPx = assetRules.max_pixels()
        const header = dexHost.pack_bitmap_resource(webp.width, webp.height, maxPx, true, webp.hasAlpha ? 6 : 2)
        if (!id || !header) return header
        if (!rasterIds.has(id) || !w || !h || w * h > maxPx) return 0
        const decoded = services.decodeWebP(id, bytes.slice(), w, h)
        if (decoded instanceof Uint8Array && decoded.length === w * h * 4) {
          if (canvas.raster) canvas.raster(5, id, 0, 0, w, h, decoded)
          else cpuPixels.get(id).data.set(decoded)
          return header
        }
        return decoded === true ? header : 0
      }
      const width = assetRules.width(), height = assetRules.height()
      const outputLimit = largePNG ? assetRules.bitmap_png_limit() : assetRules.max_pixels()
      const limit = sampled ? assetRules.jpeg_source_limit() : outputLimit
      const header = dexHost.pack_bitmap_resource(width,height,limit,largePNG || kind === 'png',bytes[25])
      if (!id || !header) return header
      if (!rasterIds.has(id) || !w || !h || w*h > outputLimit) return 0
      let decoded
      if (sampled || largePNG) {
        try {
          if (largePNG) {
            if (!imageInput(bytes,assetRules.decode_bitmap_png)) return 0
          } else imageInput(bytes,assetRules.decode_sampled_jpeg,w,h)
          decoded = pixelBuffer()
        } catch { return 0 }
      } else decoded = decodeImage({[kind]:bytes,width,height})
      if (!decoded || decoded.data.length !== (sampled ? w*h : width*height)*4) return 0
      let rgba = decoded.data
      if (!sampled && (w !== width || h !== height)) {
        const pixels = new Uint8Array(w*h*4)
        for (let y=0; y<h; y++) {
          const row = Math.floor((y+0.5)*height/h)*width
          for (let x=0; x<w; x++) {
            const src = (row+Math.floor((x+0.5)*width/w))*4, dst = (y*w+x)*4
            pixels[dst] = rgba[src]; pixels[dst+1] = rgba[src+1]
            pixels[dst+2] = rgba[src+2]; pixels[dst+3] = rgba[src+3]
          }
        }
        rgba = pixels
      }
      if (canvas.raster) canvas.raster(5,id,0,0,w,h,rgba)
      else cpuPixels.get(id).data.set(rgba)
      return header
    },
    bitmap_resource(id, remaining, slot) {
      const bytes = services?.resourceFile?.(id)
      if (!bytes) return 0
      try {
        const image = imageFromData(bytes)
        if (!valid(image)) {
          if (!services?.decodeWebP) return 0
          const webp = parseWebPHeader(bytes)
          if (!webp) return 0
          const packed = dexHost.pack_bitmap_resource(webp.width, webp.height, remaining, true, webp.hasAlpha ? 6 : 2)
          if (!packed) return 0
          const decoded = services.decodeWebP(slot, bytes.slice(), webp.width, webp.height)
          const rgba = decoded instanceof Uint8Array && decoded.length === webp.width * webp.height * 4
            ? decoded
            : (decoded === true ? new Uint8Array(webp.width * webp.height * 4) : undefined)
          if (!rgba) return 0
          canvas.bitmap?.(slot, webp.width, webp.height, rgba)
          if (!canvas.raster) cpuPixels.set(slot, { width: webp.width, data: new Uint8Array(rgba) })
          return packed
        }
        const packed = dexHost.pack_bitmap_resource(image.width, image.height, remaining, !!image.png, image.png ? bytes[25] : 2)
        if (!packed) return 0
        const decoded = decodeImage(image)
        if (!decoded) return 0
        const {width,height,data} = decoded
        canvas.bitmap?.(slot,width,height,data)
        if (!canvas.raster) cpuPixels.set(slot,{width,data:new Uint8Array(data)})
        return packed
      } catch { return 0 }
    },
    restore_file(id, at, size) {
      const data = cache.get(id)
      if (!restoring || at + size > restoring.length || !data || size !== data.length)
        throw new Error('Invalid Android file payload.')
      data.set(restoring.subarray(at, at + size))
    },
    save_file(id, at, size) {
      if (!at) { files = []; staged = 0 }
      const data = cache.get(id)
      if (!data || !size || size > data.length || at !== staged || at + size > oil.durable_limit())
        throw new Error('Invalid Android file snapshot.')
      files.push(data.subarray(0, size))
      staged += size
      return !!preferences?.saveDeferred
    },
    save_preferences(size, payload) {
      if (!preferences) return false
      const start = oil.preference_start()
      const limit = oil.preference_limit()
      const bytes = oil.bytes.subarray(start, start + Math.min(size || limit, limit))
      try {
        // The Oil encoder reports an over-quota edit with a zero length.
        // Keep the last accepted snapshot and any pending write intact.
        if (!size) return false
        if (size > limit || payload && payload !== staged) { preferences.invalid(); return false }
        if (payload) {
          const assemble = fileSnapshot(bytes.slice(), files, payload)
          if (preferences.saveDeferred) preferences.saveDeferred(assemble)
          else preferences.save(assemble())
        } else preferences.save(bytes)
        return true
      } finally {
        files = []
        staged = 0
        bytes.fill(0)
      }
    },
    issuer_bytes:(i,t)=>oil.import_der(t,network?.issuers?.[i]),
    https_url: (spec, base) => https.url(spec, base),
    request_https: (...args) => https.request(...args),
    ws_open: (id, url, protos) => https.wsOpen(id, url, protos),
    ws_send: (id, binary, ptr, size) => https.wsSend(id, binary, ptr, size),
    ws_close: (id, code, reason, cancel) => https.wsClose(id, code, reason, cancel),
    keystore_entry: (alias,operation) => keystore.entry(string(alias,oil,true),operation),
    keystore_init: (id,mode,iv) => keystore.init(id,mode,iv),
    keystore_gcm: (...args) => keystore.finish(...args),
    request_key: (...args) => keys.request(...args),
    request_digest: (...args) => keys.requestDigest(...args),
    request_certificate: (...args) => keys.requestCertificate(...args),
    cancel_https: id => https.cancel(id),
    picker_status(id,reason) {
      if (!reason) { pickerId = id; return }
      if (pickerNotice || !services?.pickerUnavailable) return
      pickerNotice = true
      queueMicrotask(()=>{
        pickerNotice = false
        if (active()) services.pickerUnavailable?.(reason)
      })
    },
    offer_url(spec) {
      if (!services?.offerURL || pendingURL || !active() || Math.floor(spec/0x100000000) > 8192) return false
      const link = browserIntent(string(spec,oil,true), app.android?.browserReturns)
      if (!link) return false
      pendingURL = link
      dispatch(()=>{
        if (pendingURL !== link) return false
        services.offerURL(link.request, value=>{
          if (pendingURL !== link || closed) return
          pendingURL = undefined
          const result = link.accept?.(value)
          if (result) dispatch(()=>oil.browser_return(result.activity,result.url))
        })
        return false
      })
      return true
    },
    prompt_permission(ticket,name) {
      // Never re-enter an executing Activity, even for immediate decisions.
      dispatch(()=>{
        if (!name || !services?.request) return oil.permission_reply(ticket,false)
        let answered=false
        services.request(name,granted=>{
          if (answered || closed) return
          answered=true
          dispatch(()=>oil.permission_reply(ticket,granted))
        })
        return false
      })
    },
    publish_notification(title,body,tag,id,channel,importance,smallIcon,autoCancel,ongoing,onlyAlertOnce) {
      if (!active() || !services?.post) return false
      return services.post(string(title),string(body),{android:{
        id:id|0,tag:tag ? string(tag) : undefined,channelId:string(channel),
        importance,smallIcon,autoCancel,ongoing,onlyAlertOnce,
      }}) !== false
    },
    cancel_notification(all,id,tag) {
      if (!active()) return
      if (all) services?.cancelNotification?.()
      else services?.cancelNotification?.(id|0,tag ? string(tag) : undefined)
    },
    raster_io(action,id,x,y,w,h,offset) {
      if (action===1) rasterIds.add(id)
      if (action===2) rasterIds.delete(id)
      const rgba = offset ? oil.bytes.subarray(offset,offset+w*h*4) : undefined
      if (canvas.raster) return canvas.raster(action,id,x,y,w,h,rgba)
      if (action===1) {
        const data = new Uint8Array(w*h*4)
        if (x) for (let i=3; i<data.length; i+=4) data[i]=255
        cpuPixels.set(id,{width:w,data})
      } else if (action===2) cpuPixels.delete(id)
      else if (rgba) {
        const {width,data} = cpuPixels.get(id)
        for (let i=0; i<h; i++) {
          const dest = ((y+i)*width+x)*4, row = i*w*4
          if (action===4) rgba.set(data.subarray(dest,dest+w*4),row)
          else data.set(rgba.subarray(row,row+w*4),dest)
        }
      }
    },
    canvas_op(code,offset,label,target) {
      if (code === 255) {
        if (!memU32 || memU32.buffer !== oil.bytes.buffer) {
          memU32 = new Uint32Array(oil.bytes.buffer)
          memF32 = new Float32Array(oil.bytes.buffer)
        }
        const start = (oil.bytes.byteOffset + offset) >>> 2
        const end = start + label * 2
        if (canvas.batch) {
          canvas.batch(memU32, memF32, start, end, readUtf16)
          return
        }
        for (let i = start; i < end; ) {
          const h0 = memU32[i], opTarget = memU32[i + 1]
          const opCode = h0 & 255, cells = (h0 >>> 8) & 255
          const next = i + 2 + cells * 2
          if (!canvas.operation || opTarget && !canvas.raster) {
            if (dexHost.needs_canvas_host(opCode)) throw new Error('Custom Android drawing needs a Canvas host.')
            i = next
            continue
          }
          const p = opCode === 12 ? i + 4 : i + 2
          const wordCount = opCode === 12 ? 26 : cells * 2
          for (let k = 0; k < wordCount; k++) batchU32[k] = memU32[p + k]
          canvas.operation(opCode, batchU32, batchF32, opCode === 12 ? readUtf16(memU32[i + 2], memU32[i + 3]) : '', opTarget)
          i = next
        }
        return
      }
      if (!canvas.operation || target && !canvas.raster) {
        if (dexHost.needs_canvas_host(code)) throw new Error('Custom Android drawing needs a Canvas host.')
        return
      }
      if (!command || command.buffer !== oil.bytes.buffer || command.byteOffset !== oil.bytes.byteOffset+offset) {
        command = new Uint32Array(oil.bytes.buffer,oil.bytes.byteOffset+offset,26)
        geometry = new Float32Array(command.buffer,command.byteOffset,26)
      }
      canvas.operation(code,command,geometry,code===12 ? string(label) : '',target)
    },
    draw_box(x, y, width, height, radius, color) {
      canvas.box(x|0, y|0, width, height, radius, color)
    },
    draw_text(value, x, y, width, size, bold, caps, color, align, face) {
      if (face) canvas.label(displayText(value, caps), x|0, y|0, width, size, bold, color, align, face)
      else canvas.label(displayText(value, caps), x|0, y|0, width, size, bold, color, align)
    },
    draw_control(id, label, x, y, width, height, disabled) {
      canvas.control(id, string(label), x, y, width, height, disabled)
    },
  })
  const launcher = 'L' + activity.replaceAll('.', '/') + ';'
  if (Array.isArray(dex)) {
    let total = 0
    for (const image of dex) {
      if (!ArrayBuffer.isView(image) || Object.prototype.toString.call(image)!=='[object Uint8Array]') throw new Error('Invalid DEX file.')
      total += image.byteLength
    }
    const resident = oil.plan_dex(total,dex.length)
    const offsets = dex.map(image=>oil.reserve_dex(image.byteLength))
    if (resident < total) dexTail = new Uint8Array(total-resident)
    let copied = 0
    for (let i=0; i<dex.length; i++) {
      const image = dex[i]
      const end = Math.min(copied+image.byteLength,resident)
      if (copied < end) oil.bytes.set(image.subarray(0,end-copied),offsets[i])
      if (copied+image.byteLength > resident) {
        dexTail.set(image.subarray(Math.max(0,resident-copied)),Math.max(0,copied-resident))
      }
      copied += image.byteLength
    }
    // Unaligned eight-byte reads may straddle the direct/paged boundary.
    if (dexTail) oil.bytes.set(dexTail.subarray(0,8),offsets[0]+resident)
    oil.link_dex(launcher)
  } else {
    if (dex.byteLength > oil.image_limit()) throw new Error('classes.dex exceeds the 16 MiB single-image limit.')
    oil.bytes.set(dex, oil.image_start())
    oil.read_dex(dex.byteLength, launcher)
  }
  oil.identify(app.bundle, app.title)
  oil.package_version(app.version ?? '', Number(app.build ?? 0), app.android?.target ?? 0, app.android?.applicationFlags ?? 0)
  if (app.android?.workManager === true) oil.work_startup()
  for (const {name,receiver,enabled} of app.android?.components ?? []) oil.declare_component(name,receiver === true,enabled === true)
  for (const name of app.android?.widgetProviders ?? []) oil.widget_provider(name)
  for (const {name,types} of app.android?.services ?? []) oil.declare_service(name,types)
  for (const name of app.android?.servicePermissions ?? []) oil.service_permission(name)
  for (const name of app.android?.permissions ?? []) {
    if (typeof name === 'string' && dexHost.valid_permission_name(name.length)) oil.declare_permission(name)
  }
  if (network?.verifiedBaseConfig === true && Number.isInteger(network.localHttp)) oil.set_local_http(network.localHttp)
  function permissions(state) {
    for (const [name,value] of Object.entries(state ?? {})) {
      if (typeof value === 'string' && dexHost.valid_permission_entry(name.length, value.length)) oil.permission_state(name,value)
    }
  }
  permissions(services?.permissions)
  if (application) oil.application_type('L' + application.replaceAll('.', '/') + ';')
  if (preferences) {
    // Restore before Application.onCreate and clear the shared GC scratch.
    // A corrupt record cannot leak partially restored values into the app.
    const source = preferences.snapshot
    const start = oil.preference_start()
    const bytes = oil.bytes.subarray(start, start + oil.preference_limit())
    try {
      if (source) {
        restoring = source
        bytes.set(source.subarray(0, bytes.length))
      }
      oil.restore_preferences(source?.length ?? 0)
    } catch (error) {
      if (!source) throw error
      clearCache()
      preferences.invalid()
      return openDex(dex, app, canvas, strings, network, { ...preferences, snapshot:undefined }, services)
    } finally {
      restoring = undefined
      bytes.fill(0, 0, source?.length ?? 0)
    }
  }
  const https = androidHttps(oil, string, app, network)
  if (services?.cooperativeIO) oil.cooperative_io()
  const keys = androidKeys(oil, dispatch)
  const keystore = androidKeyStore(oil, preferences?.keystore)
  let inspector
  /** @type {Array<{host:number,virtual:number,label:string,role:string,x:number,y:number,width:number,height:number,disabled:boolean,actions:number}>} */
  let nodes
  function isolatedInspector() {
    const denied=()=>{ throw new Error('Android accessibility inspection requires an unavailable service.') }
    const safe={
      ...readServices(()=>inspector),
      failure(message, value) { throw new Error('Android accessibility inspection failed. '+message+(value ? ' ('+value+')' : '')) },
      unsupported(kind, type, name) {
        const sym = span => string(span,inspector).slice(0, 128).replace(/[\x00-\x1f\x7f]/g, '')
        const owner = sym(type).replace(/^L|;$/g, '').replaceAll('/', '.')
        throw new Error('Unsupported Android ' + kind + ' ' + owner + (name ? '.' + sym(name) : '') + '.')
      },
      accessibility_node(host,virtual,label,role,x,y,width,height,disabled,actions) {
        nodes.push({host,virtual:virtual|0,label:string(label,inspector),role:string(role,inspector),
          x:x|0,y:y|0,width,height,disabled,actions})
      },
    }
    // No network, permission prompts, storage writes, timers or drawing.
    const vm=makeDex(new Proxy(safe,{get:(table,key)=>Object.hasOwn(table,key) ? table[key] : denied}))
    const start=oil.index_end()
    vm.bytes.set(oil.bytes.subarray(start,oil.image_end()),start)
    return vm
  }
  function accessibility() {
    if (!active() || !oil.accessibility_available?.()) return []
    inspector ??= isolatedInspector()
    // Objects and overflow string spans grow downwards, UTF-16 and
    // value storage grow upwards.
    // Clear the previous scan's excess before overwriting the bounds in
    // the VM header. A collection can also switch the active value bank.
    const heap=inspector.bytes
    const textEnd=oil.snapshot_edge(1), start=oil.snapshot_edge(2), end=oil.snapshot_edge(3)
    const objects=oil.snapshot_edge(4), oldStart=inspector.snapshot_edge(2)
    const spans=oil.snapshot_edge(5)
    heap.fill(0,textEnd,inspector.snapshot_edge(1))
    heap.fill(0,inspector.snapshot_edge(5),spans)
    heap.fill(0,start===oldStart ? end : oldStart,inspector.snapshot_edge(3))
    heap.fill(0,inspector.snapshot_edge(4),objects)
    heap.set(oil.bytes.subarray(0,textEnd))
    heap.set(oil.bytes.subarray(spans,oil.index_end()),spans)
    heap.set(oil.bytes.subarray(start,end),start)
    heap.set(oil.bytes.subarray(objects),objects)
    nodes=[]
    try {
      inspector.accessibility()
      return nodes
    } finally { nodes=undefined }
  }
  function editorId(id) {
    if (!active()) return 0
    if (id === undefined) return oil.editor_id()
    return Number.isSafeInteger(id) && id > 0 ? id : 0
  }
  function stopServices() {
    inspector=undefined
    closed=true
    pendingURL=undefined
    deferred.length=0
    keys.close()
    https.close()
  }
  function pendingPicker() {
    const id = pickerId && active() && !oil.response_pending() && oil.picker_field(0)
    if (!id) return undefined
    const limit = oil.picker_field(2)
    const accept = []
    for (let i = 5; ; i++) {
      const item = oil.picker_field(i)
      if (!item) break
      accept.push(string(item,oil,true))
    }
    /** @type {'media'|'document'} */
    const kind = oil.picker_field(1) ? 'media' : 'document'
    return { id, kind, limit, multiple:limit > 1, accept,
      maxBytes:oil.picker_field(4), maxTotalBytes:oil.picker_field(3) }
  }
  function pendingBiometric() {
    const id = active() && !oil.response_pending() && oil.biometric_field(0)
    if (!id) return undefined
    const part = i => { const span = oil.biometric_field(i); return span ? string(span,oil,true) : '' }
    return { id, title:part(1), subtitle:part(2), description:part(3), negative:part(4) }
  }
  /** A mismatch keeps the prompt open. Other outcomes end it.
   * @param {number} id
   * @param {'matched'|'failed'|'cancelled'} result */
  function biometricResult(id, result) {
    if (!active() || oil.response_pending() || oil.biometric_field(0) !== id) return false
    return oil.biometric_result(id, result === 'matched' ? 1 : result === 'failed' ? 2 : 3)
  }
  /** @param {number} id
   * @param {Array<{name:string,type:string,bytes:Uint8Array}>} files */
  function pickerResult(id, files) {
    const request = pendingPicker()
    if (!request || request.id !== id || !Array.isArray(files) || files.length > request.limit) return false
    const entries = []
    let total = 0
    for (let i = 0; i < files.length; i++) {
      const { name, type, bytes } = files[i] ?? {}
      if (typeof name !== 'string' || name.length > 255 || /[\\\x00-\x1f\x7f]/.test(name) ||
          typeof type !== 'string' || type.length > 127 ||
          type && !/^[a-z0-9!#$&^_+.-]+\/[a-z0-9!#$&^_+.-]+$/i.test(type) ||
          !(bytes instanceof Uint8Array) || bytes.length > request.maxBytes ||
          (total += bytes.length) > request.maxTotalBytes) return false
      let copy
      try { copy = new Uint8Array(bytes) } catch { return false } // Detached buffer
      entries.push({ name, type:type.toLowerCase() || 'application/octet-stream', bytes:copy })
    }
    if (!active() || !oil.picker_begin(id)) return false
    for (let i = 0; i < entries.length; i++) {
      const {name,type,bytes} = entries[i]
      const uri = 'content://websim.picker/' + crypto.randomUUID()
      if (!oil.picker_add(id,picked.length + i + 1,uri,name,type,bytes.length)) return false
    }
    // onActivityResult can immediately open the returned URI.
    for (const entry of entries) picked.push(entry.bytes)
    return oil.picker_finish(id)
  }
  function close() {
    stopServices()
    dexTail=undefined
    clearCache()
    keystore.close()
    sqlite.close()
  }
  return {
    configure(display, dark, fontScale = 1) {
      const { px, py, dpi, left, top, right, bottom, width, height, exact } = display
      const x = n => dexHost.scale_axis(Math.max(0, Math.round(n)), px, width)
      const y = n => dexHost.scale_axis(Math.max(0, Math.round(n)), py, height)
      try {
        oil.folding(display.hinges ?? 0, !!display.open, !!display.rotated, display.angle ?? (display.open ? 180 : 0))
        oil.panel_edges(exact?.gestureTop ?? 0, exact?.gestureSide ?? 0, exact?.gestureBottom ?? 0,
          exact?.cutoutWidth ?? 0, exact?.cutoutHeight ?? 0)
        return oil.configure(px, py, dpi, x(left), exact?.top ?? y(top), x(right), exact?.bottom ?? y(bottom),
          dark, Math.round(fontScale * 1000), app.android?.processLifecycle === true)
      } catch (error) {
        close()
        throw error
      }
    },
    fontsReady: () => !closed && oil.fonts_ready(),
    render: oil.render,
    motionPending: () => !closed && oil.motion_pending(),
    touchDelay: () => closed || paused ? 0 : oil.touch_delay(),
    workerDelay: () => closed || paused ? 0 : oil.worker_delay(),
    slicedWork: () => !closed && !paused && oil.sliced_work(),
    responsePending: () => !closed && oil.response_pending(),
    continueResponse: () => !closed && oil.continue_response(),
    wake: () => !closed && !paused && oil.wake(),
    wakeDelay: () => closed || paused ? 0 : oil.wake_delay(),
    displayClock: () => closed || paused ? 0 : oil.display_clock(),
    displayWake: pending => !closed && !paused && oil.display_wake(pending),
    frameDelay: () => closed || paused ? 0 : oil.frame_delay(),
    frame: ms => !closed && !paused && oil.frame_tick(Math.round(ms*1e6)),
    permissions,
    reduceMotion: oil.reduce_motion,
    connectivity(online, wifi) {
      if (!online) https.offline()
      oil.connectivity(online, wifi)
    },
    pointer: (action, x, y) => oil.pointer(action, Math.round(x), Math.round(y)),
    pointer2: (action, x1, y1, x2, y2) => oil.pointer2(action, Math.round(x1), Math.round(y1), Math.round(x2), Math.round(y2)),
    heapUsed: () => closed ? 0 : oil.heap_used(),
    heapCapacity: () => closed ? 0 : oil.heap_capacity(),
    memory: () => closed ? { runtime: 'apk', guestBytes: 0, guestCapacityBytes: 0 }
      : { runtime: 'apk', guestBytes: oil.heap_used(), guestCapacityBytes: oil.heap_capacity() },
    keyEvent: (action, code, meta = 0) => !closed && !paused && oil.key_event(action, code, meta),
    openURL: url => !closed && !paused && typeof url === 'string' && url.length > 0 && oil.open_url(url),
    clipboardGet: () => closed ? '' : string(oil.clipboard_get(), oil, true),
    clipboardSet(text) {
      if (closed) return
      oil.clipboard_set(String(text ?? ''))
    },
    setLocale(tag) {
      if (closed) return
      oil.set_host_locale(typeof tag === 'string' ? tag.trim() : '')
    },
    setTimeZone(id) {
      if (closed) return
      const clean = typeof id === 'string' ? id.trim() : ''
      if (!clean || clean.toLowerCase() === 'system') {
        const sysTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
        const r = resolveTimeZoneOffset(sysTz, clockOverride !== null ? clockOverride : Date.now())
        if (r) oil.set_host_timezone(sysTz, r >>> 0)
        else oil.set_host_timezone('', 0)
        return
      }
      const r = resolveTimeZoneOffset(clean, clockOverride !== null ? clockOverride : Date.now())
      if (r) oil.set_host_timezone(clean, r >>> 0)
    },
    setHour24(hour24) {
      if (closed) return
      oil.set_host_hour24(hour24 === true ? 2 : hour24 === false ? 1 : 0)
    },
    setClock(ms) {
      clockOverride = typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 ? Math.trunc(ms) : null
    },
    setLowPower(enabled) {
      if (closed) return
      oil.set_host_low_power(!!enabled)
    },
    setLocation(latitude, longitude) {
      if (closed) return
      if (typeof latitude === 'number' && Number.isFinite(latitude) && typeof longitude === 'number' && Number.isFinite(longitude)) {
        rpcF64[0] = latitude
        const latLo = rpcU32[0], latHi = rpcU32[1]
        rpcF64[0] = longitude
        const lngLo = rpcU32[0], lngHi = rpcU32[1]
        oil.set_host_location(latLo, latHi, lngLo, lngHi, true)
      } else {
        oil.set_host_location(0, 0, 0, 0, false)
      }
    },
    setBiometrics(enrolled, result) {
      if (closed) return
      const code = result === 'matched' ? 1 : result === 'failed' ? 2 : result === 'cancelled' ? 3 : 0
      oil.set_host_biometrics(!!enrolled, code)
    },
    webviews() {
      if (closed) return []
      const count = oil.webview_count()
      const list = []
      for (let i = 0; i < count; i++) {
        const id = oil.webview_info(i, 0)
        if (!id) continue
        const ifaceCount = oil.webview_info(i, 15)
        const interfaces = []
        for (let j = 0; j < ifaceCount; j++) {
          const s = oil.webview_iface_name(i, j)
          if (s) interfaces.push(string(s, oil, true))
        }
        const urlSpan = oil.webview_info(i, 10)
        const htmlSpan = oil.webview_info(i, 11)
        const baseSpan = oil.webview_info(i, 12)
        list.push({
          id,
          attached: !!oil.webview_info(i, 1),
          visible: !!oil.webview_info(i, 2),
          x: oil.webview_info(i, 3) | 0,
          y: oil.webview_info(i, 4) | 0,
          width: oil.webview_info(i, 5) >>> 0,
          height: oil.webview_info(i, 6) >>> 0,
          background: oil.webview_info(i, 7) >>> 0,
          jsEnabled: !!oil.webview_info(i, 8),
          revision: oil.webview_info(i, 9) >>> 0,
          url: urlSpan ? string(urlSpan, oil, true) : '',
          html: htmlSpan ? string(htmlSpan, oil, true) : '',
          baseUrl: baseSpan ? string(baseSpan, oil, true) : '',
          canGoBack: !!oil.webview_info(i, 13),
          canGoForward: !!oil.webview_info(i, 14),
          interfaces,
        })
      }
      return list
    },
    webviewPageFinished(id, url = '') {
      if (closed || paused) return false
      return oil.webview_page_finished(id, String(url ?? ''))
    },
    webviewMeta(id, title = '', progress = 100) {
      if (closed || paused) return false
      return oil.webview_meta(id, String(title ?? ''), Math.max(0, Math.min(100, progress | 0)))
    },
    webviewEvalResult(evalId, value) {
      if (closed || paused) return false
      const text = value === undefined ? 'null' : String(value)
      const ref = oil.webview_alloc_text(text.length)
      if (text.length) {
        const units = new Uint16Array(oil.bytes.buffer, oil.bytes.byteOffset + oil.utf16_start(ref), text.length)
        for (let i = 0; i < text.length; i++) units[i] = text.charCodeAt(i)
      }
      return oil.webview_eval_result(evalId, ref)
    },
    webviewInvokeInterface(id, iface, method, args = []) {
      if (closed || paused || !Array.isArray(args)) return false
      const m = oil.webview_rpc_begin(id, String(iface ?? ''), String(method ?? ''), args.length)
      if (!m) return false
      let slot = 1
      for (let i = 0; i < args.length; i++) {
        const kind = oil.webview_rpc_param(i)
        const v = args[i]
        if (kind === 76) { // 'L' (String / Object)
          if (v === null || v === undefined) {
            oil.webview_rpc_arg(slot++, 0, 0, false)
          } else {
            const s = String(v)
            const ref = oil.webview_alloc_text(s.length)
            if (s.length) {
              const units = new Uint16Array(oil.bytes.buffer, oil.bytes.byteOffset + oil.utf16_start(ref), s.length)
              for (let k = 0; k < s.length; k++) units[k] = s.charCodeAt(k)
            }
            oil.webview_rpc_arg(slot++, ref, 0, false)
          }
        } else if (kind === 90) { // 'Z'
          oil.webview_rpc_arg(slot++, v ? 1 : 0, 0, false)
        } else if (kind === 70) { // 'F'
          rpcF32[0] = Number(v ?? 0)
          oil.webview_rpc_arg(slot++, rpcU32[0], 0, false)
        } else if (kind === 68) { // 'D'
          rpcF64[0] = Number(v ?? 0)
          oil.webview_rpc_arg(slot, rpcU32[0], rpcU32[1], true)
          slot += 2
        } else if (kind === 74) { // 'J'
          const n = BigInt(Math.trunc(Number(v ?? 0)))
          oil.webview_rpc_arg(slot, Number(n & 0xffffffffn), Number((n >> 32n) & 0xffffffffn), true)
          slot += 2
        } else { // 'I', 'S', 'B', 'C'
          const n = kind === 67 && typeof v === 'string' ? (v.charCodeAt(0) || 0) : (Number(v ?? 0) | 0)
          oil.webview_rpc_arg(slot++, n >>> 0, 0, false)
        }
      }
      return oil.webview_rpc_call(slot)
    },
    pendingPicker,
    pickerResult,
    pendingBiometric,
    biometricResult,
    editor() {
      const id = active() && oil.editor_id()
      if (!id) return undefined
      return { id, value:string(oil.editor_part(0),oil,true), start:oil.editor_part(1), end:oil.editor_part(2),
        multiline:!!oil.editor_part(3), secure:!!oil.editor_part(4), action:oil.editor_part(5) }
    },
    editorInputType(id) {
      const current = editorId(id)
      return current ? oil.editor_input_type(current) : 0
    },
    edit(value,start,end,id) {
      if (typeof value !== 'string' || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < 0) return false
      id = editorId(id)
      if (!id) return false
      const ref = oil.prepare_edit(id,value.length,start,end)
      if (!ref) return false
      const units = new Uint16Array(oil.bytes.buffer,oil.bytes.byteOffset + oil.utf16_start(ref),value.length)
      for (let i=0; i<value.length; i++) units[i] = value.charCodeAt(i)
      return oil.edit_editor(id,ref,start,end)
    },
    submitEditor(id) {
      const current = editorId(id)
      return !!current && oil.submit_editor(current)
    },
    hideEditor(id) {
      const current = editorId(id)
      return !!current && oil.hide_editor(current)
    },
    keyboardHeight(px) {
      return active() && Number.isFinite(px) && px >= 0 && px <= Number.MAX_SAFE_INTEGER && oil.keyboard_height(Math.round(px))
    },
    accessibility,
    actionMask: action => oil.requested_action(action),
    accessibilityAction(host,virtual,action,label) {
      if (!active() || !Number.isInteger(action) || action <= 0 || !dexHost.valid_action_mask(action)) return false
      const targets = accessibility().filter(node=>dexHost.node_eligible(node.disabled, node.actions, action) &&
        (label === undefined ? node.host === host && node.virtual === virtual : node.label === label))
      return targets.length === 1 && targets[0].host === host && targets[0].virtual === virtual &&
        oil.accessibility_action(host,virtual>>>0,action)
    },
    activate: oil.activate,
    focusNext: oil.focus_next,
    suspend(value) {
      if (value) inspector=undefined
      paused=value
      oil.suspend(value)
      if (!paused) for (const action of deferred.splice(0)) dispatch(action)
    },
    back: oil.back,
    finished: oil.finished,
    close,
    destroy() {
      // Guest onPause/onDestroy callbacks can still commit app data.
      stopServices()
      // A discarded task may still own the looper stack. Never reenter
      // guest lifecycle code in the middle of another Java instruction.
      try { if (!oil.response_pending()) oil.destroy() }
      finally {
        dexTail=undefined
        clearCache()
        keystore.close()
        sqlite.close()
        for (const id of rasterIds) canvas.raster?.(2,id,0,0,0,0)
        rasterIds.clear()
        cpuPixels.clear()
      }
    },
  }
}
