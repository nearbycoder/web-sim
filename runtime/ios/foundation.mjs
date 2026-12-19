import { GuestCookies } from '../guest-cookies.mjs'
import { cookieMessage } from './cookies.mjs'
import { Clipboard } from './clipboard.mjs'
import { hostedHost } from './hosted.mjs'
import { calendarHost } from './calendar.mjs'
import { numberHost } from './numbers.mjs'
import makeFoundation from '../wasm/foundation.mjs'
import { authHost } from './auth.mjs'
import { serviceHost } from './services.mjs'
import { BundleResources,decodedResource } from './resources.mjs'
import { graphicsMessage,traits } from './graphics.mjs'
import { recordScope } from './oil.mjs'
import { hex } from './image.mjs'
const encoder = new TextEncoder(), decoder = new TextDecoder()
const unicode={Uppercase:/^\p{Uppercase}/u,L:/^\p{L}/u,N:/^\p{N}/u}
const strBuf = new Uint8Array(16)
const strView = new DataView(strBuf.buffer)
const nonSimpleText = /[^\x00-\x7f]|\r\n/

function graphemeTable(g, cache, s) {
  let t = cache.get(s)
  if (t !== undefined) return t
  if (!nonSimpleText.test(s)) {
    t = { simple: true, s, len: s.length }
  } else {
    g.segmenter ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    const chars = []
    const offsets = [0]
    let pos = 0
    for (const part of g.segmenter.segment(s)) {
      const ch = part.segment
      chars.push(ch)
      for (let j = 0; j < ch.length; j++) {
        const c = ch.charCodeAt(j)
        if (c < 128) pos += 1
        else if (c < 2048) pos += 2
        else if (c >= 0xd800 && c <= 0xdbff) {
          const next = ch.charCodeAt(j + 1)
          pos += (next >= 0xdc00 && next <= 0xdfff) ? 2 : 3
        } else if (c >= 0xdc00 && c <= 0xdfff && j > 0) {
          const prev = ch.charCodeAt(j - 1)
          pos += (prev >= 0xd800 && prev <= 0xdbff) ? 2 : 3
        } else pos += 3
      }
      offsets.push(pos)
    }
    t = { simple: false, s, chars, offsets, len: chars.length }
  }
  if (cache.size >= 32) cache.clear()
  cache.set(s, t)
  return t
}
function graphemeIndex(t, raw) {
  const off = Number(raw >> 16n)
  if (t.simple) return off
  const b = t.offsets
  let lo = 0, hi = b.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (b[mid] < off) lo = mid + 1
    else hi = mid
  }
  return lo < b.length && b[lo] === off ? lo : -1
}

function foundationRuntime(g) {
  const {refs,pin,get,host,invoke}=recordScope(()=>g)
  const oil=makeFoundation({
    ...host,
    cookie_message:(obj,name,s)=>cookieMessage(g,name,s,g.objects.get(obj)?.value,i=>g.objects.get(g.x(i))?.value)!==false,
    graphics_message:(obj,name,s,color)=>{g.noteDarkRead?.();return graphicsMessage(g,name,obj,s,g.objects.get(obj)?.value,color)!==false},
    interface_style:dark=>{g.noteDarkRead?.();return traits.interface_style(dark)},
    bind_name:(i,p)=>oil.bind_symbol(get(i),p),virtual_message:superclass=>g.message(superclass),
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
    call_closure:(pc,r)=>pin(g.call(pc,{8:g.reg(8),20:g.reg(r),21:0})),
    invalidate_observation:()=>g.invalidateObservation(),
    guest_hash:(start,value)=>g.hash(oil.cells[start],value?get(value):oil.cells[start+1]),
    read_block:(p,n)=>pin(g.read(p,n)),publish_table:(dict,n,original)=>g.allocateTable(dict,n,original),
    guest_symbol:i=>g.symbol(get(i)),suspend_task:reason=>g.suspend(reason),
    queue_block:block=>g.workQueue.push(block),
    write_words:(p,start,n)=>g.put(p,...oil.cells.subarray(start,start+n)),
    return_words:(start,n)=>g.ret(...oil.cells.subarray(start,start+n)),
    string_reg:i=>pin(g.str(i)),
    read_data:()=>pin(g.data()),
    as_text:(start,n)=>pin(decoder.decode(oil.bytes.subarray(start,start+n))),
    encode_text:i=>pin(encoder.encode(get(i))),
    store_data:(p,i)=>g.write(p,get(i)),
    read_utf8:(p,n)=>pin(g.string(p,n)),decode_utf8:i=>pin(decoder.decode(get(i))),
    scalar_text:cp=>pin(String.fromCodePoint(cp)),
    remove_percent_encoding:i=>{
      try{return pin(decodeURIComponent(get(i)))}
      catch{return 0}
    },
    segments:i=>{
      g.segmenter??=new Intl.Segmenter(undefined,{granularity:'grapheme'})
      return pin(Array.from(g.segmenter.segment(get(i)),part=>part.segment))
    },
    make_regex:(i,flags,recover)=>{
      try{return pin(new RegExp(get(i),get(flags)))}
      catch(error){if(!recover)throw error;return 0}
    },
    regex_iterator:(i,pattern)=>pin(get(i).matchAll(get(pattern))),
    regex_next:i=>pin(get(i).next().value),regex_exec:(pattern,i)=>pin(get(pattern).exec(get(i))),
    replace_all:(i,pattern,value)=>pin(get(i).replaceAll(get(pattern),get(value))),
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
    null_value:()=>refs.push(null)-1,
    copy_bytes:i=>pin(get(i).slice()),json_string:i=>pin(JSON.stringify(get(i))),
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
    object_keys:i=>pin(Object.keys(get(i))),
    read_json_data:i=>{
      try{return refs.push(JSON.parse(decoder.decode(g.data(g.reg(i),g.reg(i+1)))))-1}catch{return 0}
    },
    encode_swift:(p,meta,table)=>pin(g.encodable(p,meta,table)),
    decode_swift:(i,meta,table,out,snake)=>g.decode(get(i),meta,table,out,snake),
    encoding_container:(i,meta)=>g.encodingContainer(get(i),meta),
    decoding_container:(i,snake,meta)=>g.decodingContainer(get(i),snake,meta),
    base64_decode:i=>{try{return pin(decodedResource(get(i)))}catch{return 0}},
    parse_json:i=>{try{return refs.push(JSON.parse(decoder.decode(get(i))))-1}catch{return 0}},
    encode_json:i=>pin(encoder.encode(JSON.stringify(get(i)))),
    ...hostedHost(g,pin,get),...calendarHost(g,pin,get),...numberHost(g,pin,get),...serviceHost(g,pin,get),...authHost(g,pin,get),
  })
  oil.run=(name,...args)=>invoke(oil[name],args,false,true)
  oil.value=(name,...args)=>invoke(oil[name],args,true,true)
  const strCache=new Map()
  const fastCharAt=(base)=>{
    const s=g.str(base),t=graphemeTable(g,strCache,s)
    const i=graphemeIndex(t,g.reg(0))
    if(i<0||i>=t.len){g.ret(0n,0n);return true}
    if(t.simple){g.ret(BigInt(s.charCodeAt(i)),0xe100000000000000n);return true}
    g.ret(...g.pair(t.chars[i]));return true
  }
  const fastIndexAfter=(base)=>{
    const s=g.str(base),t=graphemeTable(g,strCache,s)
    const i=graphemeIndex(t,g.reg(0))
    const next=i<0?t.len+1:i+1
    if(next>t.len){g.ret(0n,1n);return true}
    const off=t.simple?next:t.offsets[next]
    g.ret((BigInt(off)<<16n)|(next===0?15n:7n),0n);return true
  }
  const fastFoundation=new Map([
    ['_$s10Foundation11JSONDecoderC6decode_4fromxxm_AA4DataVtKSeRzlFTj',()=>{
      let parsed
      try{parsed=JSON.parse(decoder.decode(g.data(g.reg(1),g.reg(2))))}
      catch{g.decodingError();return true}
      g.decode(parsed,g.x(0),g.x(4),g.x(8),!!g.objects.get(g.x(20))?.snake)
      return true
    }],
    ['_$ss7DecoderP9container7keyedBys22KeyedDecodingContainerVyqd__Gqd__m_tKs9CodingKeyRd__lFTj',()=>{
      const dec=g.objects.get(g.ptr(g.x(20)))?.value
      g.decodingContainer(dec?.input,!!dec?.snake,g.x(0))
      return true
    }],
    ['_$sSe4fromxs7Decoder_p_tKcfCTj',()=>{
      const dec=g.objects.get(g.ptr(g.x(0)))?.value
      g.decode(dec?.input,g.x(1),g.x(2),g.x(8),!!dec?.snake)
      return true
    }],
    ['_$sSSySJSS5IndexVcig',()=>fastCharAt(1)],
    ['_$sSsySJSS5IndexVcig',()=>fastCharAt(3)],
    ['_$sSS5index5afterSS5IndexVAD_tF',()=>fastIndexAfter(1)],
    ['_$sSs5index5afterSS5IndexVAD_tF',()=>fastIndexAfter(3)],
    ['_$sSS5countSivg',()=>{g.ret(graphemeTable(g,strCache,g.str(0)).len);return true}],
    ['_$sSS10FoundationE36_unconditionallyBridgeFromObjectiveCySSSo8NSStringCSgFZ',()=>{
      const val=g.objects.get(g.x(0))?.value
      g.ret(...g.pair(val||''))
      return true
    }],
    ['_$sSS10FoundationE19_bridgeToObjectiveCSo8NSStringCyF',()=>{
      g.ret(g.object('NSString',g.str(0)))
      return true
    }],
  ])
  const bindings=new Map()
  oil.dispatch=name=>{
    const fast=fastFoundation.get(name)
    if(fast)return fast()
    let status=bindings.get(name)
    if(status===undefined) {
      status=oil.run('foundation_import',name)
      if(!status||status>=3)bindings.set(name,status)
    }
    if(status>=3)oil.run('invoke_adapter',status)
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
    const lo=typeof a==='bigint'?a:BigInt(a),hi=typeof b==='bigint'?b:BigInt(b)
    if((lo|hi)===0n)return ''
    const tag=Number((hi>>56n)&0xffn)
    if((tag&0xa0)===0xa0) {
      const n=tag&0xf
      if(n===0)return ''
      strView.setBigUint64(0,lo,true)
      strView.setBigUint64(8,hi,true)
      if(tag&0x40) {
        let ascii=true,out=''
        for(let i=0;i<n;i++) {
          const c=strBuf[i]
          if(c>=128){ascii=false;break}
          out+=String.fromCharCode(c)
        }
        if(ascii)return out
      }
      return decoder.decode(strBuf.subarray(0,n))
    }
    const len=Number(lo&0xffffffffffffn),ptr=Number(hi&0xffffffffffffn)
    if(len>1048576||!ptr)throw new Error('Unsupported Swift string storage '+hex(hi))
    const object=this.objects.get(ptr)
    return object?.name==='NSString'?object.value:this.string(ptr+32,len)
  }
  str(i=0) {return this.swiftString(this.reg(i),this.reg(i+1))}
  strAt(p) {return this.swiftString(this.word(p),this.word(p+8))}
  stringProtocol(p,type) {return this.foundation.value('string_protocol',p,type)}
  pair(s) {
    if(s==null)return [0n,0n]
    const value=String(s),len=value.length
    if(len<=15) {
      let ascii=true
      for(let i=0;i<len;i++) {
        const c=value.charCodeAt(i)
        if(c>=128){ascii=false;break}
        strBuf[i]=c
      }
      if(ascii) {
        for(let i=len;i<15;i++)strBuf[i]=0
        strBuf[15]=224|len
        return [strView.getBigUint64(0,true),strView.getBigUint64(8,true)]
      }
    }
    const data=encoder.encode(value)
    if(data.length<=15) {
      strBuf.fill(0)
      strBuf.set(data,0)
      strBuf[15]=160|data.length
      return [strView.getBigUint64(0,true),strView.getBigUint64(8,true)]
    }
    const oil=this.foundation
    oil.run('pack_large',data,len)
    return [oil.cells[360],oil.cells[361]]
  }
  retPair(s) {
    if(s==null){this.ret(0n,0n);return}
    const value=String(s),len=value.length
    if(len<=15) {
      let ascii=true
      for(let i=0;i<len;i++) {
        const c=value.charCodeAt(i)
        if(c>=128){ascii=false;break}
        strBuf[i]=c
      }
      if(ascii) {
        for(let i=len;i<15;i++)strBuf[i]=0
        strBuf[15]=224|len
        this.ret(strView.getBigUint64(0,true),strView.getBigUint64(8,true))
        return
      }
    }
    const data=encoder.encode(value)
    if(data.length<=15) {
      strBuf.fill(0)
      strBuf.set(data,0)
      strBuf[15]=160|data.length
      this.ret(strView.getBigUint64(0,true),strView.getBigUint64(8,true))
      return
    }
    const oil=this.foundation
    oil.run('pack_large',data,len)
    this.ret(oil.cells[360],oil.cells[361])
  }
  stringIndices(s) {
    const t=this.foundation.value('string_indices',{s})
    t.index??=i=>{
      const at=this.foundation.run('grapheme_position',t,i)
      return Number.isSafeInteger(at)?at:-1
    }
    t.at??=i=>BigInt(this.foundation.run('grapheme_at',t,i))
    return t
  }
  object(name,value,cls=0) {
    const addr=this.alloc(256)
    const isa=cls||this.symbol('_OBJC_CLASS_$_'+name)
    this.put(addr,isa,3)
    this.objects.set(addr,{name,value})
    return addr
  }
  sharedObject(name,value) {
    const existing=this.shared.get(name)
    if(existing!==undefined)return existing
    const addr=this.object(name,value)
    this.shared.set(name,addr)
    return addr
  }
  objName(addr) {
    const obj=this.objects.get(addr)
    if(obj?.name)return obj.name
    const sym=this.names.get(addr)
    if(sym) {
      if(sym.startsWith('_OBJC_CLASS_$_'))return sym.slice(14)
      if(sym.startsWith('_OBJC_METACLASS_$_'))return sym.slice(18)
      return sym
    }
    const type=this.typesByAddress.get(addr)
    if(type?.name)return type.name
    if(!addr)return 'nil'
    return this.foundation.value('object_name',addr)
  }
  message(superclass=false,obj=superclass?this.ptr(this.x(0)):this.x(0),selector=this.string(this.x(1))) {
    const name=this.objName(obj)
    if(name==='NSCache') {
      if(selector==='objectForKey:') {
        const keyObj=this.objects.get(this.x(2))?.value??this.x(2)
        this.noteStateRead?.('cache:'+obj)
        this.noteStateRead?.('cache:'+obj+':'+keyObj)
      } else if(selector==='setObject:forKey:'||selector==='setObject:forKey:cost:'||selector==='removeObjectForKey:') {
        const regIdx=selector==='removeObjectForKey:'?2:3
        const keyObj=this.objects.get(this.x(regIdx))?.value??this.x(regIdx)
        this.noteStateMutation?.('cache:'+obj+':'+keyObj)
        const cache=this.objects.get(obj)
        if(cache&&(cache.limit||cache.maxCost))this.noteStateMutation?.('cache:'+obj)
      } else if(selector==='removeAllObjects'||selector==='setCountLimit:'||selector==='setTotalCostLimit:') {
        this.noteStateMutation?.('cache:'+obj)
      }
    } else if(name==='NSDate'||name==='NSCalendar'||name==='NSDateFormatter'||name==='NSRelativeDateTimeFormatter') {
      this.noteBodyDynamic?.(true)
    } else if(name==='UIColor'||name==='UITraitCollection') {
      this.noteDarkRead?.()
    } else if(name!=='UIFontMetrics'&&name!=='UIFont'&&name!=='UIFontDescriptor'&&
        name!=='NSString'&&name!=='NSCharacterSet'&&name!=='NSParagraphStyle'&&
        name!=='NSNumber'&&name!=='NSValue'&&name!=='NSNull'&&
        name!=='NSURL'&&name!=='NSRegularExpression'&&name!=='NSLock') {
      this.noteBodyDynamic?.(false)
    }
    const key=name+'.'+selector
    if(this.options.objc)this.options.objc(key,this)
    this.objcCalls.add(key)
    if(!obj){this.ret(0n,0n);return}
    if((selector==='lock'||selector==='unlock'||selector==='release'||selector==='dealloc')&&name!=='UIPasteboard')return
    if(name==='NSJSONSerialization') {
      if(selector==='dataWithJSONObject:options:error:') {
        this.ret(this.object('NSData',encoder.encode(JSON.stringify(this.objects.get(this.x(2))?.value))))
        return
      }
      if(selector==='JSONObjectWithData:options:error:') {
        let json
        try{json=JSON.parse(decoder.decode(this.objects.get(this.x(2))?.value))}catch{json=undefined}
        if(json!==undefined) {
          this.ret(this.object(Array.isArray(json)?'NSArray':'NSDictionary',json))
        } else {
          const errOut=this.x(4)
          if(errOut)this.put(errOut,this.object('NSError',{code:3840}))
          this.ret(0)
        }
        return
      }
    }
    if(!this.foundation.run('objc_message',obj,name,selector))throw new Error('Unsupported Objective-C message '+key)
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
    this.pendingNotices?.clear()
    this.foundation?.run('clear_permissions')
    super.close()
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
    if(!this.foundation.dispatch(name))return super.dispatch(name)
  }
}
