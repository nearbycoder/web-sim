import { sha224, sha256, sha384, sha512 } from '@noble/hashes/sha2.js'
import { sha1, md5 } from '@noble/hashes/legacy.js'
import { hmac } from '@noble/hashes/hmac.js'
import { pbkdf2 } from '@noble/hashes/pbkdf2.js'
import { GuestCookies } from '../guest-cookies.mjs'
import { cookieMessage } from './cookies.mjs'
import { Clipboard, pasteboardMessage } from './clipboard.mjs'
import { hostedHost, motionMessage } from './hosted.mjs'
import { calendarDispatch, calendarHost, calendarMessage } from './calendar.mjs'
import { numberHost } from './numbers.mjs'
import makeFoundation from '../wasm/foundation.mjs'
import makeIosRuntimeHelpers from '../wasm/ios-runtime-helpers.mjs'
import { authHost } from './auth.mjs'
import { closeWebSockets, serviceHost, webSocketMessage } from './services.mjs'
import { BundleResources,bundleMessage,decodedResource } from './resources.mjs'
import { graphicsMessage,traits } from './graphics.mjs'
import { recordScope } from './oil.mjs'
import { hex } from './image.mjs'
import { animationImport, stepDisplayLinks } from './animation.mjs'
import { spriteKitImport } from './spritekit.mjs'
import { audioImport, audioMessage, cleanupAudio, isAudioClass } from './audio.mjs'
import { isLocationClass, locationImport, locationMessage } from './location.mjs'
import { isStoreKitClass, storeKitImport, storeKitMessage } from './storekit.mjs'
import { isWebViewClass, webViewImport, webViewMessage } from './webview.mjs'
import { combineImport, combineMessage, isCombineClass, resumeCombineWaiter } from './combine.mjs'
import { isSwiftDataClass, swiftDataImport, swiftDataMessage } from './swiftdata.mjs'
import { isUTTypeClass, uttypeImport, uttypeMessage } from './uttype.mjs'
import { isPhotosUIClass, photosUIImport, photosUIMessage } from './photosui.mjs'
import { cryptoKitImport, cryptoKitMessage, isCryptoKitClass } from './cryptokit.mjs'
import { cleanupNetwork, isNetworkClass, networkImport, networkMessage } from './network.mjs'
import { cleanupSqlite, sqlite3Import } from './sqlite3.mjs'
const encoder = new TextEncoder(), decoder = new TextDecoder()
// Pure normalization/lookup rules shared with UIKit live in Blood. Memoize
// the small flag tables so repeated regex construction stays allocation-light.
const iosHelpers = makeIosRuntimeHelpers({})
const regexFlagCache = new Map()
const regexMatchFlagCache = new Map()
function normalizedRegexFlags(flags) {
  let normalized = regexFlagCache.get(flags)
  if (normalized === undefined) {
    normalized = iosHelpers.regex_normalize_flags(flags)
    if (normalized === '!') normalized = flags
    if (regexFlagCache.size < 256) regexFlagCache.set(flags, normalized)
  }
  return normalized
}
function iteratorRegexFlags(flags) {
  let normalized = regexMatchFlagCache.get(flags)
  if (normalized === undefined) {
    normalized = iosHelpers.regex_match_flags(flags)
    if (normalized === '!') normalized = flags
    if (regexMatchFlagCache.size < 256) regexMatchFlagCache.set(flags, normalized)
  }
  return normalized
}
function expandReplacement(template, match, captures, input, offset) {
  let out = ''
  for (let i = 0; i < template.length; i++) {
    const c = template[i]
    if (c === '\\') {
      const next = template[++i]
      if (next === undefined) { out += '\\'; break }
      if (next >= '0' && next <= '9') {
        const index = Number(next)
        out += index === 0 ? match : (captures[index - 1] ?? '')
      } else if (next === '\\') out += '\\'
      else if (next === 'n') out += '\n'
      else if (next === 't') out += '\t'
      else out += next
    } else if (c === '$') {
      const next = template[++i]
      if (next === undefined) { out += '$'; break }
      if (next === '$') out += '$'
      else if (next === '&') out += match
      else if (next === '`') out += input.slice(0, offset)
      else if (next === "'") out += input.slice(offset + match.length)
      else if (next >= '0' && next <= '9') {
        let digits = next
        while (i + 1 < template.length && template[i + 1] >= '0' && template[i + 1] <= '9') {
          digits += template[++i]
        }
        const index = Number(digits)
        out += index === 0 ? match : (captures[index - 1] ?? '')
      } else out += '$' + next
    } else out += c
  }
  return out
}

const DURATION_UNITS = [
  { key: 'year', bit: 4, seconds: 31557600, abbr: 'y', short: 'yr', full: 'year' },
  { key: 'month', bit: 8, seconds: 2629800, abbr: 'mo', short: 'mo', full: 'month' },
  { key: 'week', bit: 8192, seconds: 604800, abbr: 'w', short: 'wk', full: 'week' },
  { key: 'day', bit: 16, seconds: 86400, abbr: 'd', short: 'day', full: 'day' },
  { key: 'hour', bit: 32, seconds: 3600, abbr: 'h', short: 'hr', full: 'hour' },
  { key: 'minute', bit: 64, seconds: 60, abbr: 'm', short: 'min', full: 'minute' },
  { key: 'second', bit: 128, seconds: 1, abbr: 's', short: 'sec', full: 'second' },
]
function spellNumber(n) {
  if (!Number.isInteger(n) || n < 0 || n > Number.MAX_SAFE_INTEGER) return String(n)
  return iosHelpers.spell_number(n)
}
function formatDuration(seconds, cfg = {}) {
  if (!Number.isFinite(seconds)) return ''
  const negative = seconds < 0
  const total = Math.round(Math.abs(seconds))
  const style = Number(cfg.unitsStyle) || 0
  const rawMask = Number(cfg.allowedUnits) || 0
  const mask = Number(iosHelpers.duration_mask(rawMask || 0))
  const zeroBehavior = cfg.zeroFormattingBehavior === undefined ? 2 : Number(cfg.zeroFormattingBehavior)
  if (total === 0 && (zeroBehavior & 8) !== 0) return ''
  const selected = DURATION_UNITS.filter(unit => (mask & unit.bit) !== 0)
  if (!selected.length) return ''
  let remaining = total
  const values = selected.map(unit => {
    const value = Math.floor(remaining / unit.seconds)
    remaining -= value * unit.seconds
    return { unit, value }
  })
  const maxUnits = Number(cfg.maximumUnitCount) || 0
  if (style === 0) {
    // Positional: express the value from the largest applicable allowed unit
    // through the smallest allowed unit, padding every component after the first.
    const allowedKeys = selected.map(u => u.key)
    let firstKey = null
    if (total >= 3600 && allowedKeys.includes('hour')) firstKey = 'hour'
    else if (allowedKeys.includes('minute')) firstKey = 'minute'
    else firstKey = allowedKeys[allowedKeys.length - 1]
    const order = ['hour', 'minute', 'second']
    let start = order.indexOf(firstKey)
    if (start < 0) start = order.length - 1
    const chosen = []
    for (let i = start; i < order.length; i++) {
      const unit = DURATION_UNITS.find(u => u.key === order[i])
      if (allowedKeys.includes(order[i])) chosen.push(unit)
    }
    if (!chosen.length) chosen.push(selected[selected.length - 1])
    const parts = chosen.map(unit => {
      let v = Math.floor(total / unit.seconds)
      if (unit.key === 'hour') v = Math.floor(total / 3600)
      else if (unit.key === 'minute') v = Math.floor((total % 3600) / 60)
      else v = total % 60
      return v
    })
    let text = parts.map((v, i) => i === 0 ? String(v) : String(v).padStart(2, '0')).join(':')
    if (maxUnits > 0 && parts.length > maxUnits) {
      text = parts.slice(0, maxUnits).map((v, i) => i === 0 ? String(v) : String(v).padStart(2, '0')).join(':')
    }
    return (negative ? '-' : '') + text
  }
  // Non-positional: omit zero-valued components and separate labels.
  let terms = values.filter(entry => entry.value !== 0)
  if (maxUnits > 0 && terms.length > maxUnits) terms = terms.slice(0, maxUnits)
  if (!terms.length) {
    const smallest = selected[selected.length - 1]
    terms = [{ unit: smallest, value: 0 }]
  }
  const spell = style === 4
  const labels = terms.map(({ unit, value }, i) => {
    if (spell) {
      const words = spellNumber(value)
      return `${words} ${unit.full}${value === 1 ? '' : 's'}`
    }
    if (style === 1) return `${value}${unit.abbr}`
    if (style === 2) return `${value} ${unit.short}`
    return `${value} ${unit.full}${value === 1 ? '' : 's'}`
  })
  const separator = style === 1 ? ' ' : ', '
  return (negative ? '-' : '') + labels.join(separator)
}
// A Swift sequence of code units may start with a literal U+FEFF.
const unitDecoders=['utf-8','utf-16le'].map(encoding=>
  [true,false].map(fatal=>new TextDecoder(encoding,{fatal,ignoreBOM:true})))
const unicode={Uppercase:/^\p{Uppercase}/u,L:/^\p{L}/u,N:/^\p{N}/u,Nd:/^\p{Nd}/u}
const STRING=360 // Swift String transfer cells in the guest's Oil workspace
const CC_HMAC_HASHES = { 0: sha1, 1: md5, 2: sha256, 3: sha384, 4: sha512, 5: sha224 }
const CC_PBKDF_PRFS = { 1: sha1, 2: sha224, 3: sha256, 4: sha384, 5: sha512 }

function foundationRuntime(g) {
  const {refs,pin,get,host,invoke}=recordScope(()=>g)
  const preserve=value=>value===null?refs.push(null)-1:pin(value)
  const strings=new Map()
  const oil=makeFoundation({
    ...host,
    cookie_message:(obj,name,s)=>cookieMessage(g,name,s,g.objects.get(obj)?.value,i=>g.objects.get(g.x(i))?.value)!==false,
    graphics_message:(obj,name,s,color)=>{g.noteDarkRead?.();return graphicsMessage(g,name,obj,s,g.objects.get(obj)?.value,color)!==false},
    interface_style:dark=>{g.noteDarkRead?.();return traits.interface_style(dark)},
    bind_name:(i,p)=>oil.bind_symbol(get(i),p),virtual_message:superclass=>g.message(superclass),
    make_witness:(size,p)=>g.makeVWT(size,p),
    result_pair:(a,b)=>g.ret(a,b),
    set_dynamic_color:(p,light,dark)=>{
      const record=g.objects.get(p),lightCss=get(light),darkCss=get(dark)
      if(lightCss===darkCss)record.value=lightCss
      else Object.defineProperty(record,'value',{configurable:true,enumerable:true,get:()=>{g.noteDarkRead?.();return g.options.dark?darkCss:lightCss}})
    },
    uptime_ms:()=>pin(performance.now()),
    real_le:(a,b)=>get(a)<=get(b),real_max:(a,b)=>pin(Math.max(get(a),get(b))),
    call_once:(pc,r)=>g.call(pc,{0:g.reg(r)}),
    call_provider:(pc,block,traits)=>g.call(pc,{0:block,1:traits})[0],
    selector_literal:s=>g.cstring(s),
    call_closure:(pc,r)=>pin(g.call(pc,{8:g.reg(8),20:g.reg(r),21:0})),
    note_body:date=>g.noteBodyDynamic?.(date),note_dark:()=>g.noteDarkRead?.(),
    note_read:i=>g.noteStateRead?.(get(i)),note_write:i=>g.noteStateMutation?.(get(i)),
    trace_objc:i=>g.options.objc?.(get(i),g),
    step_links:i=>stepDisplayLinks(g,get(i)),resume_combine:i=>resumeCombineWaiter(g,get(i)),
    invalidate_observation:()=>g.invalidateObservation(),
    guest_hash:(start,value)=>g.hash(oil.cells[start],value?get(value):oil.cells[start+1]),
    // CommonCrypto and CryptoKit share the installed @noble/hashes primitives.
    cc_digest:(alg,i)=>pin(CC_HMAC_HASHES[alg](get(i))),
    cc_start:(alg,key)=>pin(key?hmac.create(CC_HMAC_HASHES[alg],get(key)):CC_HMAC_HASHES[alg].create()),
    cc_update:(state,i)=>get(state).update(get(i)),
    cc_finish:state=>pin(get(state).digest()),
    cc_mac:(alg,key,i)=>pin(hmac(CC_HMAC_HASHES[alg],get(key),get(i))),
    cc_derive:(alg,input,salt,c,dkLen)=>pin(pbkdf2(CC_PBKDF_PRFS[alg],get(input),get(salt),{c,dkLen})),
    read_block:(p,n)=>pin(g.read(p,n)),publish_table:(dict,n,original)=>g.allocateTable(dict,n,original),
    record_name:p=>pin(g.objects.get(p)?.name||undefined),
    store_record:(p,i)=>g.objects.set(p,get(i)),
    guest_symbol:i=>g.symbol(get(i)),suspend_task:reason=>g.suspend(reason),
    queue_block:block=>g.workQueue.push(block),
    queue_timer:i=>{const timer=get(i);g.workQueue.push(()=>oil.run('fire_timer',timer,true))},
    starts_with_ref:(i,prefix)=>get(i).startsWith(get(prefix)),set_has_ref:(i,v)=>get(i).has(get(v)),
    set_add_ref:(i,v)=>get(i).add(get(v)),set_delete_ref:(i,v)=>get(i).delete(get(v)),
    items_array:i=>pin(Array.from(get(i))),
    item_index:(i,v)=>get(i).indexOf(get(v)),
    try_c_string:p=>{try{return p?pin(g.string(p)):0}catch{return 0}},
    try_method:(cls,i)=>{try{return pin(g.method(cls,get(i)))}catch{return 0}},
    number_ref:i=>pin(Number(get(i))),set_single:n=>g.reg('D0',n),
    format_duration:(seconds,cfg)=>pin(formatDuration(Number(get(seconds)),get(cfg)||{})),
    date_ms:i=>pin(get(i).getTime()),date_value:i=>pin(new Date(get(i))),
    try_word:(p,fallback)=>{try{return g.word(p)}catch{return fallback}},
    byte_slice:(i,start)=>pin(get(i).slice(start)),
    set_data_byte:(i,index,b)=>{get(i)[index]=b},
    decode_text:(i,encoding)=>pin(new TextDecoder(encoding).decode(get(i))),
    call_action:(pc,target,ctx)=>g.call(pc,{0:target,20:ctx,21:0}),
    call_flagged:(i,flag,pc,target,ctx)=>{
      const owner=get(i)
      owner[flag]=true
      try {g.call(pc,{0:target,20:ctx,21:0})}
      finally {owner[flag]=false}
    },
    write_words:(p,start,n)=>{
      // Keep common ABI transfers full-width without a view and iterator per write.
      const c=oil.cells
      if(n===1)return g.put(p,c[start])
      if(n===2)return g.put(p,c[start],c[start+1])
      if(n===4)return g.put(p,c[start],c[start+1],c[start+2],c[start+3])
      g.put(p,...c.subarray(start,start+n))
    },
    return_words:(start,n)=>g.ret(...oil.cells.subarray(start,start+n)),
    string_reg:i=>pin(g.str(i)),
    read_data:()=>pin(g.data()),
    as_text:(start,n)=>pin(decoder.decode(oil.bytes.subarray(start,start+n))),
    encode_text:i=>pin(encoder.encode(get(i))),
    store_data:(p,i)=>g.write(p,get(i)),
    read_utf8:(p,n)=>pin(g.string(p,n,unitDecoders[0][1])),decode_utf8:i=>pin(decoder.decode(get(i))),
    decode_code_units:(p,n,wide,repair)=>{
      const bytes=g.read(p,n)
      try{return pin(unitDecoders[+wide][+repair].decode(bytes))}
      catch(error){if(error instanceof TypeError)return 0;throw error}
    },
    scalar_text:cp=>pin(String.fromCodePoint(cp)),
    decode_strict:i=>pin(decodeURIComponent(get(i))),
    resolve_relative:(i,base)=>URL.canParse(get(i),get(base))?pin(new URL(get(i),get(base))):0,
    remove_percent_encoding:i=>{
      try{return pin(decodeURIComponent(get(i)))}
      catch{return 0}
    },
    segments:i=>{
      g.segmenter??=new Intl.Segmenter(undefined,{granularity:'grapheme'})
      return pin(Array.from(g.segmenter.segment(get(i)),part=>part.segment))
    },
    is_regex:i=>get(i) instanceof RegExp,
    code_point:(i,j)=>get(i).codePointAt(j),
    segment_iterator:(i,locale,granularity)=>pin(new Intl.Segmenter(get(locale),{granularity}).segment(get(i))[Symbol.iterator]()),
    call_line:(pc,context,i,stop)=>{
      const [lo,hi]=g.pair(get(i))
      g.call(pc,{0:lo,1:hi,2:stop,20:context,21:0})
    },
    call_substring:(pc,context,i,start,end,fullEnd,stop)=>{
      const [lo,hi]=i?g.pair(get(i)):[0n,0n]
      g.call(pc,{0:lo,1:hi,2:start,3:end,4:start,5:fullEnd,6:stop,20:context,21:0})
    },
    make_regex:(i,flags,recover)=>{
      const rawFlags=get(flags)
      const normalized=typeof rawFlags==='string'?normalizedRegexFlags(rawFlags):rawFlags
      try{return pin(new RegExp(get(i),normalized))}
      catch(error){if(!recover)throw error;return 0}
    },
    regex_iterator:(i,pattern)=>{
      const input=get(i)
      const p=get(pattern)
      const flags=iteratorRegexFlags(p.flags)
      const compiled=flags===p.flags?p:new RegExp(p.source,flags)
      return pin(input.matchAll(compiled))
    },
    regex_next:i=>pin(get(i).next().value),regex_exec:(pattern,i)=>pin(get(pattern).exec(get(i))),
    replace_all:(i,pattern,value)=>pin(get(i).replaceAll(get(pattern),get(value))),
    replace_template:(i,pattern,value)=>{
      const template=get(value)
      return pin(get(i).replace(get(pattern),(...args)=>{
        const match=args[0]
        const rest=args.slice(1)
        if(rest.length && typeof rest[rest.length-1]==='object')rest.pop()
        const input=rest.pop()
        const offset=rest.pop()
        return expandReplacement(template,match,rest,input,offset)
      }))
    },
    replace_matches:(i,pattern,value,n)=>pin(get(i).replace(get(pattern),m=>n-->0?get(value):m)),
    set_register:(i,key,index)=>{get(i)[key]=g.reg(index)},
    get_register:(i,key)=>get(i)[key]??0n,
    unicode_category:(i,kind)=>unicode[kind].test(get(i)),
    normalize_text:(i,form)=>pin(get(i).normalize(form)),
    remove_marks:i=>pin(get(i).replace(/\p{M}/gu,'')),locale_lower:i=>pin(get(i).toLocaleLowerCase()),
    collate:(a,b,numeric)=>get(a).localeCompare(get(b),undefined,{sensitivity:'accent',numeric}),
    text_less:(a,b)=>get(a)<get(b),contains_text:(i,v)=>get(i).includes(get(v)),
    any_value:(p,t)=>pin(g.anyValue(p,t||undefined)),
    bundle_has:i=>!!g.bundleResources.key(get(i)),bundle_contains:i=>g.bundleResources.contains(get(i)),
    bundle_dir:i=>g.bundleResources.hasDirectory(get(i)),
    bundle_list:(i,urls,skip)=>pin(g.bundleResources.listDirectory(get(i),urls,skip)),
    null_value:()=>refs.push(null)-1,
    copy_bytes:i=>pin(new Uint8Array(get(i))),json_string:i=>pin(JSON.stringify(get(i))),
    bundle_read:i=>pin(g.bundleResources.read(get(i))),
    bundle_file:(name,ext,folder)=>pin(g.bundleResources.resource(get(name),get(ext),get(folder),g.options.locale)),
    resolve_type:i=>g.resolveType(get(i)),
    dictionary_key_type:meta=>pin(g.dictionaryKeyType(meta)),
    dictionary_value:(p,strings,key)=>pin(g.dictionary(p,strings?16:32,strings?q=>g.strAt(q):undefined,get(key))),
    bridge_dictionary:(i,member,key)=>g.bridgeDictionary(get(i),member,get(key)),
    collection_value:(p,type)=>pin(g.collection(p,get(type))),
    dictionary_copy:i=>pin(Object.fromEntries(get(i))),
    return_numeric:i=>g.ret(Number(get(i)||0)),return_double:i=>g.double(0,Number(get(i)||0)),
    ask_permission:name=>g.options.permission(name),
    permission_callback:(i,pc,block,granted)=>{
      const parent=g.currentTask
      g.currentTask=get(i)
      try {g.call(pc,{0:block,1:+granted,2:0,21:0})}
      finally {g.currentTask=parent}
    },
    queue_notice_block:(block,first)=>g.workQueue.push(()=>g.call(g.ptr(block+16),{0:block,1:first,2:0,21:0})),
    cancel_local_notices:i=>g.options.cancelNotification(get(i)),
    copy_notice_data:i=>{
      const data=get(i)
      if(!data || (Object.getPrototypeOf(data)!==Object.prototype && Object.getPrototypeOf(data)!==null))return 0
      try{return pin(JSON.parse(JSON.stringify(data)))}catch{return 0}
    },
    queue_local_reply:(block,status)=>g.workQueue.push(()=>g.foundation.run('notice_completion',block,status)),
    post_local:(i,ack)=>{try{return pin(g.options.post(get(i),ack))}catch{return 0}},
    object_keys:i=>pin(Object.keys(get(i))),sorted_keys:i=>pin(Object.keys(get(i)).sort()),
    identical:(a,b)=>Object.is(get(a),get(b)),
    member:(i,k)=>preserve(get(i)?.[get(k)]),string_cache:()=>pin(strings),
    define_property:(i,k,v)=>Object.defineProperty(get(i),get(k),{value:get(v),writable:true,enumerable:true,configurable:true}),
    range_error:i=>{throw new RangeError(get(i))},
    read_json_data:i=>{
      try{return refs.push(JSON.parse(decoder.decode(g.data(g.reg(i),g.reg(i+1)))))-1}catch{return 0}
    },
    encode_swift:(p,meta,table)=>preserve(g.encodable(p,meta,table)),
    decode_swift:(i,meta,table,out,snake)=>g.decode(get(i),meta,table,out,snake),
    encoding_container:(i,meta)=>g.encodingContainer(get(i),meta),
    decoding_container:(i,snake,meta)=>g.decodingContainer(get(i),snake,meta),
    base64_decode:i=>{try{return pin(decodedResource(get(i)))}catch{return 0}},
    parse_json_text:i=>{try{return pin(JSON.parse(get(i)))}catch{return 0}},
    parse_json:i=>{try{return refs.push(JSON.parse(decoder.decode(get(i))))-1}catch{return 0}},
    encode_json:(i,spaces=0)=>pin(encoder.encode(JSON.stringify(get(i),null,spaces))),
    ...hostedHost(g,pin,get),...calendarHost(g,pin,get),...numberHost(g,pin,get),...serviceHost(g,pin,get),...authHost(g,pin,get),
  })
  oil.run=(name,...args)=>invoke(oil[name],args,false,true)
  oil.value=(name,...args)=>invoke(oil[name],args,true,true)
  // The transfer slot is fixed for the life of this Wasm instance.
  oil.shortBytes=Array.from({length:16},(_,n)=>oil.bytes.subarray(STRING*8,STRING*8+n))
  oil.readName=p=>invoke(oil.object_name,[p??0],true)
  oil.readHeap=()=>invoke(oil.read_heap_string,[],true)
  const bindings=new Map()
  oil.dispatch=name=>{
    let status=bindings.get(name)
    if(status===undefined) {
      status=invoke(oil.foundation_import,[name])
      if(!status||status>=3)bindings.set(name,status)
    }
    if(status>=3)invoke(oil.invoke_adapter,[status])
    return status===1||status>=3
  }
  return oil
}

// Local, in-memory objects. No selectors are forwarded to a host Objective-C
// runtime. Preferences, notifications and input belong to one simulation.
export class Foundation extends Clipboard {
  constructor(uc,bytes,options={}) {
    super(uc,bytes,options)
    // Scratch is never a GC root. Persistent references live in the guest's
    // object records and task maps where the arena can trace them.
    Object.defineProperty(this,'foundation',{value:foundationRuntime(this)})
    this.bundleResources=new BundleResources(options.resources)
    this.cookies=options.cookieStore??new GuestCookies(options.storage?.cookies)
    this.foundation.run('prepare_foundation')
  }
  swiftString(a,b) {
    const oil=this.foundation,n=oil.unpack_string(a,b)
    if(n===17)throw new Error('Unsupported Swift string storage '+hex(BigInt(b)))
    if(n===16)return oil.readHeap()
    return n?unitDecoders[0][1].decode(oil.shortBytes[n]):''
  }
  str(i=0) {return this.swiftString(this.reg(i),this.reg(i+1))}
  strAt(p) {return this.swiftString(this.word(p),this.word(p+8))}
  stringProtocol(p,type) {return this.foundation.value('string_protocol',p,type)}
  pair(s) {
    if(s==null)return [0n,0n]
    const value=String(s),oil=this.foundation
    if(value.length>15||!oil.try_pack_short(value))oil.run('pack_large',encoder.encode(value),value.length)
    return [oil.cells[STRING],oil.cells[STRING+1]]
  }
  retPair(s) {this.ret(...this.pair(s))}
  stringIndices(s) {
    const t=this.foundation.value('string_indices',{s})
    t.index??=i=>{
      const at=this.foundation.run('grapheme_position',t,i)
      return Number.isSafeInteger(at)?at:-1
    }
    t.at??=i=>BigInt(this.foundation.run('grapheme_at',t,i))
    return t
  }
  object(name,value,cls=0) {return this.foundation.run('store_object',{name,value},cls)}
  sharedObject(name,value) {return this.foundation.run('shared_record',{name,value})}
  objName(addr) {return this.foundation.readName(addr)}
  message(superclass=false,obj=superclass?this.ptr(this.x(0)):this.x(0),selector=this.string(this.x(1))) {
    const name=this.objName(obj)
    if(this.foundation.run('observe_message',obj,name,selector,false))return
    if(calendarMessage(this,obj,name,selector))return
    if(bundleMessage(this,obj,name,selector))return
    if(pasteboardMessage(this,obj,name,selector))return
    if(webSocketMessage(this,obj,name,selector))return
    if(motionMessage(this,obj,name,selector))return
    if(isAudioClass(name)&&audioMessage(this,obj,selector))return
    if(isLocationClass(name)&&locationMessage(this,obj,selector))return
    if(isStoreKitClass(name)&&storeKitMessage(this,obj,selector))return
    if(isWebViewClass(name)&&webViewMessage(this,obj,selector))return
    if(isCombineClass(name)&&combineMessage(this,obj,selector))return
    if(isSwiftDataClass(name)&&swiftDataMessage(this,obj,selector))return
    if(isUTTypeClass(name)&&uttypeMessage(this,obj,selector))return
    if(isPhotosUIClass(name)&&photosUIMessage(this,obj,selector))return
    if(isCryptoKitClass(name)&&cryptoKitMessage(this,obj,selector))return
    if(isNetworkClass(name)&&networkMessage(this,obj,selector))return
    if(!this.foundation.run('objc_message',obj,name,selector))throw new Error('Unsupported Objective-C message '+name+'.'+selector)
  }
  resume(waiter,registers={}) {
    this.bumpMutation?.()
    if(waiter?.reason!=='dispatch')return super.resume(waiter,registers)
    return this.foundation.run('resume_dispatch',waiter)
  }
  permissionResult(permission,granted) {
    this.bumpMutation?.()
    return this.foundation.run('permission_result',permission,granted)?this.resumeReady():0
  }
  notificationResult(id,delivered) {
    this.bumpMutation?.()
    return this.foundation.run('notification_result',{id,delivered})
  }
  close() {
    closeWebSockets(this)
    cleanupAudio(this)
    cleanupNetwork(this)
    cleanupSqlite(this)
    this.foundation?.run('clear_foundation')
    super.close()
  }
  normalizeLocale(tag=this.options?.locale) {
    const source=String(tag??'')
    const normalized=iosHelpers.normalize_locale(source)||source
    return {
      locale:normalized,
      language:iosHelpers.locale_language(normalized),
      region:iosHelpers.locale_region(normalized),
      script:iosHelpers.locale_script(normalized),
      rtl:iosHelpers.locale_is_rtl(normalized),
    }
  }
  urlKind(url) {
    return iosHelpers.url_kind(String(url??''))
  }
  snapshotKeychain() {
    const out=[]
    if(!this.keychain)return out
    for(const [key,val] of this.keychain.entries()) {
      if(val instanceof Uint8Array) {
        out.push([key,new Uint8Array(val)])
      } else if(val&&typeof val==='object'&&val.data instanceof Uint8Array) {
        const attrs=val.attrs&&typeof val.attrs==='object'?structuredClone(val.attrs):undefined
        out.push([key,attrs?{data:new Uint8Array(val.data),attrs}:{data:new Uint8Array(val.data)}])
      } else {
        out.push([key,structuredClone(val)])
      }
    }
    return out
  }
  restoreKeychain(entries) {
    if(!this.keychain)this.keychain=new Map()
    else this.keychain.clear()
    if(!Array.isArray(entries))return
    for(const row of entries) {
      if(!Array.isArray(row)||row.length<2)continue
      const [key,val]=row
      if(val instanceof Uint8Array) {
        this.keychain.set(key,new Uint8Array(val))
      } else if(val&&typeof val==='object'&&val.data instanceof Uint8Array) {
        const attrs=val.attrs&&typeof val.attrs==='object'?structuredClone(val.attrs):undefined
        this.keychain.set(key,attrs?{data:new Uint8Array(val.data),attrs}:{data:new Uint8Array(val.data)})
      } else {
        this.keychain.set(key,structuredClone(val))
      }
    }
  }
  allocateTable(dict,capacity=this.x(0),original=0) {
    const obj=this.foundation.run('allocate_table',dict,capacity,original,this.x(20))
    this.freshCollections.add(obj)
    return this.ret(obj)
  }
  // Hashes are private to this guest heap. Stable hashes keep runs reproducible.
  hash(seed,value) {
    return this.oil.hash(seed,value)
  }
  invalidateView(owner=0) {this.bumpMutation?.();this.foundation.run('mark_dirty',owner)}
  invalidateState(owner=0,id) {
    if(!this.foundation)return this.invalidateView(owner)
    if(id!==undefined)this.noteStateMutation?.(id)
    else this.bumpMutation?.()
    this.foundation.run('mark_dirty',owner)
  }
  invalidatePref(key) {
    if(!this.foundation)return this.invalidateView(0)
    if(key!==undefined)this.notePrefMutation?.(key)
    else this.bumpMutation?.()
    this.foundation.run('mark_dirty',0)
  }
  invalidateObservation() {
    const reg=this.x(20)?this.ptr(this.x(20)):0
    if(reg)this.noteObservationMutation?.(reg)
    else this.bumpMutation?.()
    this.foundation.run('mark_dirty',this.foundation.run('observed_owner'))
  }
  dispatch(name) {
    if(calendarDispatch(this,name)||this.foundation.dispatch(name))return
    if(animationImport(this,name)||spriteKitImport(this,name)||audioImport(this,name)||
      locationImport(this,name)||storeKitImport(this,name)||webViewImport(this,name)||
      combineImport(this,name)||swiftDataImport(this,name)||uttypeImport(this,name)||
      photosUIImport(this,name)||cryptoKitImport(this,name)||networkImport(this,name)||
      sqlite3Import(this,name))return
    return super.dispatch(name)
  }
}
