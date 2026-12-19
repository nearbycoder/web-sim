// One private Oil instance per Activity task. No IPC, dynamic dispatch to
// host properties, executable code generation, or Android service handles.
import makeDex from '../wasm/dex.mjs'
import makeDexHost from '../wasm/dexhost.mjs'
import { androidHttps } from './https.mjs'
import { GuestCookies } from '../guest-cookies.mjs'
import { decodeImage, imageFromData, valid } from '../bitmap.mjs'

const dexHost = makeDexHost()
const utf16 = new TextDecoder('utf-16le')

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
 * @param {Uint8Array} dex
 * @param {{android?:{activity:string,application?:string,target?:number,applicationFlags?:number,widgetProviders?:string[],permissions?:string[],internet?:boolean,networkSecurityConfig?:boolean},revision?:string,bundle:string,title:string,version?:string,build?:string}} app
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
 * @param {{profile:string,update:(action:()=>void)=>void,log?:(kind:string,value:unknown)=>void,store?:object,fetcher?:typeof fetch,issuers?:Uint8Array[]}} [network]
 * @param {{snapshot?:Uint8Array,save:(bytes:Uint8Array)=>void,invalid:()=>void}} [preferences]
 * @param {{
 *   resourceNames?:ReadonlyMap<number,readonly [string,string]>,
 *   resourceXML?:(id:number)=>object|undefined,
 *   selectResources?:(dpi:number,dark:boolean)=>boolean,
 *   resourceFont?:(id:number,index:number)=>{bytes:Uint8Array,weight:number,slant:number}|undefined,
 *   resourceFile?:(id:number)=>Uint8Array|undefined,
 *   resourceValues?:ReadonlyMap<number,{type:number,data:number,string?:string,density?:number}>,
 *   refreshRate?:()=>number,
 *   feedback?:(haptic:boolean,effect:number)=>boolean,
 *   permissions?:Record<string,string>,
 *   request?:(name:string,reply:(granted:boolean)=>void)=>void,
 *   post?:(title:string,body:string,data:Record<string,unknown>)=>boolean|void,
 *   cancelNotification?:(id?:number,tag?:string)=>void,
 *   isActive?:()=>boolean, update?:(action:()=>unknown)=>void,
 * }} [services]
 */
export function openDex(dex, app, canvas, strings, network, preferences, services) {
  const activity = app.android?.activity
  if (!activity || !dexHost.valid_class_len(activity.length, true)) throw new Error('Missing or invalid Android launcher activity.')
  const application = app.android?.application
  if (application && !dexHost.valid_class_len(application.length, false)) throw new Error('Invalid Android application class.')
  const readUtf16 = (offset, count, vm = oil) => {
    if (!count) return ''
    if (count <= 32) {
      const b = vm.bytes
      let value = ''
      for (let i = 0; i < count; i++) value += String.fromCharCode(b[offset + i * 2] | (b[offset + i * 2 + 1] << 8))
      return value
    }
    return utf16.decode(vm.bytes.subarray(offset, offset + count * 2))
  }
  const string = (span,vm=oil) => {
    if (!span) return ''
    return readUtf16(span >>> 0, Math.floor(span / 0x100000000), vm)
  }
  const symbol = span => string(span).slice(0, 128).replace(/[\x00-\x1f\x7f]/g, '')
  const displayText = (span, caps) => caps ? string(span).toUpperCase() : string(span)
  let closed=false, paused=false, deferred
  const active = () => !closed && !paused && !oil.finished() && (services?.isActive?.() ?? true)
  // Oil serializes Android requests. A single pending continuation can
  // therefore wait for resume without invoking a paused or replaced task.
  function dispatch(action) {
    queueMicrotask(()=>{
      if (closed || oil.finished()) return
      if (!active()) { deferred=action; return }
      if (services?.update) services.update(action)
      else action()
    })
  }
  const random = new Uint32Array(1)
  const segmenters = []
  const words = new Uint32Array(1), scalar = new Float32Array(words.buffer)
  // Paired native command words are valid for the duration of one draw.
  // Cache the views instead of allocating arrays for each primitive.
  let command, geometry, memU32, memF32, resourceIndex
  const batchU32 = new Uint32Array(26), batchF32 = new Float32Array(batchU32.buffer)
  // A browser owns each Canvas2D backing store. A host without Canvas
  // can still exercise the pixel APIs against an isolated RGBA buffer.
  const rasterIds = new Set(), cpuPixels = new Map()
  // WebKit has a separate, task-local store. Never consult the browser's
  // own cookies or the app's native HTTPS session.
  let webKitCookies
  // These read-only host operations may also serve a detached inspection.
  // Resolve every pointer against the VM that supplied it.
  function readServices(instance) {
    const decode = span => string(span,instance())
    return {
      refresh_rate: () => services?.refreshRate?.() ?? 0,
      monotonic_ms: () => Math.floor(performance.now()),
      wall_time_ms: () => Date.now(),
      resource_xml(id, parser) {
        const tree = services?.resourceXML?.(id)
        if (!tree) return false
        // Copy only this resource. The VM bounds depth and stores the cursor,
        // node relationships, attributes and parser state in its own heap.
        const ref = value => value == null ? 0 : instance().import_text(value)
        function append(node) {
          instance().xml_begin(parser,ref(node.name),ref(node.namespace),ref(node.text),node.line ?? 0)
          const attribute = (name,a) => instance().xml_attribute(parser,ref(name),ref(a.namespace),a.resourceId ?? 0,
            a.type,a.data,ref(a.string),ref(a.raw))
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
        const n = index === 0 ? value.type : index === 1 ? value.data : value.density ?? 0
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
  const oil = makeDex({
    ...readServices(()=>oil),
    accessibility_node() {},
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
    bitmap_resource(id, remaining, slot) {
      const bytes = services?.resourceFile?.(id)
      if (!bytes) return 0
      try {
        const image = imageFromData(bytes)
        if (!valid(image)) return 0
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
    save_preferences(size) {
      if (!preferences) return false
      const start = oil.preference_start()
      const bytes = oil.bytes.subarray(start, start + (size || oil.preference_limit()))
      try {
        if (!size) { preferences.invalid(); return false }
        preferences.save(bytes)
        return true
      } finally { bytes.fill(0) }
    },
    issuer_bytes:(i,t)=>oil.import_der(t,network?.issuers?.[i]),
    https_url: (spec, base) => https.url(spec, base),
    request_https: (...args) => https.request(...args),
    cancel_https: id => https.cancel(id),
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
  const imageSize=dex.byteLength
  if (imageSize > oil.image_limit()) throw new Error('classes.dex exceeds the 16 MiB browser runtime limit.')
  oil.bytes.set(dex, oil.image_start())
  oil.read_dex(imageSize, 'L' + activity.replaceAll('.', '/') + ';')
  oil.identify(app.bundle, app.title)
  oil.package_version(app.version ?? '', Number(app.build ?? 0), app.android?.target ?? 0, app.android?.applicationFlags ?? 0)
  for (const name of app.android?.widgetProviders ?? []) oil.widget_provider(name)
  for (const name of app.android?.permissions ?? []) {
    if (typeof name === 'string' && dexHost.valid_permission_name(name.length)) oil.declare_permission(name)
  }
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
      if (source) bytes.set(source)
      oil.restore_preferences(source?.length ?? 0)
    } catch (error) {
      if (!source) throw error
      preferences.invalid()
      return openDex(dex, app, canvas, strings, network, { ...preferences, snapshot:undefined }, services)
    } finally { bytes.fill(0, 0, source?.length ?? 0) }
  }
  const https = androidHttps(oil, string, app, network)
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
    const start=oil.image_start()
    vm.bytes.set(oil.bytes.subarray(start,start+imageSize),start)
    return vm
  }
  function accessibility() {
    if (!active() || !oil.accessibility_available?.()) return []
    inspector ??= isolatedInspector()
    // Objects grow downwards, UTF-16 and value storage grow upwards.
    // Clear the previous scan's excess before overwriting the bounds in
    // the VM header. A collection can also switch the active value bank.
    const heap=inspector.bytes
    const textEnd=oil.snapshot_edge(1), start=oil.snapshot_edge(2), end=oil.snapshot_edge(3)
    const objects=oil.snapshot_edge(4), oldStart=inspector.snapshot_edge(2)
    heap.fill(0,textEnd,inspector.snapshot_edge(1))
    heap.fill(0,start===oldStart ? end : oldStart,inspector.snapshot_edge(3))
    heap.fill(0,inspector.snapshot_edge(4),objects)
    heap.set(oil.bytes.subarray(0,textEnd))
    heap.set(oil.bytes.subarray(start,end),start)
    heap.set(oil.bytes.subarray(objects),objects)
    nodes=[]
    try {
      inspector.accessibility()
      return nodes
    } finally { nodes=undefined }
  }
  function close() {
    inspector=undefined
    closed=true
    deferred=undefined
    https.close()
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
          dark, Math.round(fontScale * 1000))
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
    wake: () => !closed && !paused && oil.wake(),
    wakeDelay: () => closed || paused ? 0 : oil.wake_delay(),
    frameDelay: () => closed || paused ? 0 : oil.frame_delay(),
    frame: ms => !closed && !paused && oil.frame_tick(Math.round(ms*1e6)),
    permissions,
    reduceMotion: oil.reduce_motion,
    connectivity(online, wifi) {
      if (!online) https.offline()
      oil.connectivity(online, wifi)
    },
    pointer: (action, x, y) => oil.pointer(action, Math.round(x), Math.round(y)),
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
      if (!paused && deferred) {
        const action=deferred
        deferred=undefined
        dispatch(action)
      }
    },
    back: oil.back,
    finished: oil.finished,
    close,
    destroy() {
      close()
      try { oil.destroy() }
      finally {
        for (const id of rasterIds) canvas.raster?.(2,id,0,0,0,0)
        rasterIds.clear()
        cpuPixels.clear()
      }
    },
  }
}
