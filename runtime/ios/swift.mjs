import { Arm64 } from './cpu.mjs'
import { align, hex } from './image.mjs'

// Swift's value witness tables describe how ARM64 code lays out, copies and
// destroys values. Platform types here have a browser-side representation.
// Guest-defined types use their own completion functions and field offsets.
const witnesses = ['buffer','destroy','copy','assign','take','assignTake','getTag','setTag','size','stride','flags','enumTag','project','inject']
const sizes = {
  Bi8_:1,Bi16_:2,Bi32_:4,Bi64_:8,Bi128_:16,Bo:8,BO:8,Bb:8,yt:0,yyc:16,
  SS:16,Ss:32,SJ:16,Si:8,Sb:1,Sd:8,Su:8,Sf:4,yp:32,yXl:8,SS8UTF8ViewV:16,
  String:16,Int8:1,Int16:2,Int32:4,Int64:8,UInt8:1,UInt16:2,UInt32:4,UInt64:8,
  Bool:1,CGFloat:8,Data:16,Date:8,URL:8,UUID:16,ScenePhase:1,DisplayStyle:1,UserInterfaceSizeClass:1,Color:8,Image:8,Text:32,
  EmptyView:0,EmptyAnimatableData:0,Never:0,Circle:0,Rectangle:0,AnyView:8,
  Registrar:8,ObservationRegistrar:8,LazyState:32,Storage:24,UIApplicationDelegateAdaptor:16,
  Environment:16,Content:16,WindowGroup:64,Binding:32,State:16,AppStorage:16,
  _TaskModifier2:48,TaskPriority:1,ScP:1,OpacityTransition:1,Alignment:16,
  Optional:8,Array:8,Dictionary:8,Set:8,MainActor:8,Void:0,AnyHashable:40,
  _StringGuts:16,DefaultStringInterpolation:16,_FrameLayout:48,_PaddingLayout:41,
  _FlexFrameLayout:112,Spacer:16,LinearGradient:40,
}
function short(symbol) {
  const clean = symbol.replace(/^_\$s/,'').replace(/(M[na]|N|WV)$/,'')
  if (Object.hasOwn(sizes,clean)) return clean
  const matches = [...clean.matchAll(/(\d+)([A-Za-z_])/g)]
  const last = matches.at(-1)
  return last ? clean.slice(last.index+last[1].length,last.index+last[1].length+Number(last[1])) : clean
}
const objectRef = /^_(?:swift_(?:retain|release|bridgeObjectRetain|bridgeObjectRelease|unownedRetain|unownedRelease|unknownObjectRetain|unknownObjectRelease|nonobjc_retain|nonobjc_release)|objc_(?:retain|release|retainAutoreleasedReturnValue|autoreleaseReturnValue|opt_self|autorelease|retainAutoreleaseReturnValue|retainAutorelease)|_Block_(?:copy|release))(?:_x\d+|_n|_N)?$/
const noop = new Set(['_swift_setDeallocating','_swift_arrayDestroy','___chkstk_darwin','_swift_beginAccess','_swift_endAccess','_swift_endAccess_noNestedConflict',
  '_swift_deallocObject','_swift_deallocClassInstance','_swift_deallocPartialClassInstance','_swift_deallocBox',
  '_swift_getObjCClassMetadata','_swift_getObjCClassFromMetadata','_swift_bridgeObjectRetain_n',
  '_objc_claimAutoreleasedReturnValue','_objc_unsafeClaimAutoreleasedReturnValue','_objc_retainBlock',
  '_swift_unknownObjectWeakDestroy','_swift_weakDestroy','_objc_destroyWeak','_swift_willThrow','_free'])
export class Swift extends Arm64 {
  constructor(uc,bytes,opts) {
    super(uc,bytes,opts)
    this.types = new Map()
    this.descriptors = new Map()
    this.typesByAddress = new Map()
    this.metadata = new Map()
    this.conformances = new Map()
    this.tables = new Map()
    this.vwt = new Map()
    this.keypaths = new Map()
    this.events = []
    this.continuations = new Map()
    this.tasks = []
    this.workQueue = []
    this.waiters = []
    for(const [name,addr] of [...this.symbols]) {
      if(name.startsWith('_$s') && name.endsWith('Tu'))
        this.put32(addr,this.symbol(name.slice(0,-2))-addr,128)
    }
    this.copies = new Map()
    this.handlers = witnesses.map(k=>this.symbol('witness.'+k))
    for (const [s,addr] of this.symbols) {
      if (s.startsWith('_$s') && s.endsWith('WV')) this.makeVWT(sizes[short(s)]??8,addr)
      else if (s.startsWith('_$s') && s.endsWith('N')) this.frameworkType(short(s),addr)
      else if (s.startsWith('_$s') && s.endsWith('FWC')) this.put32(addr,s.includes('background')?2:s.includes('inactive')||s.includes('regular')?1:0)
    }
    this.index()
  }
  info(kind,data) {
    const event={kind,...data}
    this.events.push(event)
    if (this.events.length>256) this.events.shift()
    this.options.event?.(event)
  }
  index() {
    const types=this.image.sections.get('__swift5_types')
    if (!types) return
    for(let i=0;i<types.size;i+=4) {
      const p=this.rel(types.addr+i)
      if (!p || p<this.image.base || p>=this.image.base+this.image.image.length) continue
      const flags=this.u32(p)
      const kind=flags&31
      if (kind<16 || kind>18) continue
      const name = this.string(this.rel(p+8))
      const fields = this.rel(p+16)
      const t={name,desc:p,flags,kind,access:this.rel(p+12),fields,offsets:kind===17?this.u32(p+24)*8:kind===16?this.u32(p+40)*8:0}
      this.descriptors.set(p,t)
      this.types.set(name,t)
    }
    const conformances=this.image.sections.get('__swift5_proto')
    if (!conformances) return
    for(let i=0;i<conformances.size;i+=4) {
      const p=this.rel(conformances.addr+i)
      if (!p) continue
      const proto=this.rel(p,true)
      const ref=(this.u32(p+12)>>>3)&7
      const type=this.rel(p+4)
      if (!type || ref>1) continue
      const desc=ref ? this.ptr(type) : type
      const name=this.names.get(proto)
      if (name && this.descriptors.has(desc)) {
        if(!this.conformances.has(desc)) this.conformances.set(desc,new Map())
        this.conformances.get(desc).set(name,p)
      }
    }
  }
  fields(t) {
    if (!t?.fields) return []
    const n=this.u32(t.fields+12), stride=this.u16(t.fields+10)
    if (n>2048 || stride<12) return []
    return Array.from({length:n},(_,i)=>{
      const f=t.fields+16+i*stride
      return {name:this.string(this.rel(f+8)),type:this.rel(f+4)}
    })
  }
  makeVWT(size,v=this.alloc(128),alignment=size>=8?8:size>=4?4:size>=2?2:1,extra=0) {
    if (size<0 || size>0x400000) throw new Error('Invalid Swift value size '+size)
    const flags=(alignment-1) | (size>24 ? 0x20000:0)
    this.put(v,...this.handlers.slice(0,8),size,Math.max(align(size,alignment),1),(BigInt(extra)<<32n)|BigInt(flags),...this.handlers.slice(11))
    this.vwt.set(v,size)
    return v
  }
  frameworkType(key,addr=0,size) {
    if (!addr && this.metadata.has(key)) return this.metadata.get(key)
    const name=key.split(/[<:[ ]/)[0]
    const p=addr||this.alloc(192)+16
    size ??= sizes[name] ?? 32
    this.put(p-8,this.makeVWT(size),0x200,0)
    if (name==='LazyState') this.put32(p+16,0,24,0,24)
    if (name==='UIApplicationDelegateAdaptor') this.put32(p+16,0,8,0,8)
    if (name==='Environment' || name==='State') this.put32(p+16,0,8,0,8)
    this.typesByAddress.set(p,{name,key,size})
    this.metadata.set(key,p)
    return p
  }
  describe(p) {
    return this.typesByAddress.get(p)?.key || this.names.get(p) || this.descriptors.get(p)?.name || hex(p)
  }
  sizeOf(type) {
    const t=this.typesByAddress.get(type)
    if (t?.size!==undefined) return t.size
    const s=this.ptr(this.ptr(type-8)+64)
    if (s>0x400000) throw new Error('Unknown size for '+this.describe(type))
    return s
  }
  singleton(desc) {
    const t=this.descriptors.get(desc)
    if (!t) throw new Error('Missing Swift descriptor '+hex(desc))
    if (t.meta) return t.meta
    const d=desc+(t.kind===16?44:28)
    if (((t.flags>>16)&3)!==1 || (t.flags&0x80)) throw new Error('Unsupported Swift metadata for '+t.name)
    const meta=this.rel(d+4), completion=this.rel(d+8), cache=this.rel(d)
    t.meta=meta
    t.key=t.name
    this.typesByAddress.set(meta,t)
    this.metadata.set(t.name,meta)
    if (cache) this.put(cache,meta)
    if (this.options.type) this.options.type(t,this)
    if (completion) this.call(completion,{0:meta,1:0,2:0,3:0})
    return meta
  }
  resolveType(t) {
    if (t.meta) return t.meta
    if(t.access && !(t.flags&0x80)) {
      const ptr=Number(this.call(t.access,{0:0})[0])
      this.typesByAddress.set(ptr,t)
      t.meta=ptr
      t.key=t.name
      return ptr
    }
    return this.frameworkType(t.name)
  }
  // Symbolic references in the __swift5_typeref section are signed, relative
  // to the byte after the control code. 0x02 points through a dyld slot.
  typeName(p,n) {
    const parts=[]
    if(!p) return {key:'()',parts}
    const limit=n??4096
    if (limit>65536 || limit<0) throw new Error('Invalid Swift typeref length '+limit)
    let key=''
    for (let i=0;i<limit;) {
      const c=this.byte(p+i++)
      if (!c) break
      if (c<=31) {
        let ref=this.rel(p+i)
        if(c===2 || c===4 || c===6 || c===8 || c===10 || c===12)ref=this.ptr(ref)
        const name=this.names.has(ref)?short(this.names.get(ref)):this.descriptors.get(ref)?.name||hex(ref)
        parts.push({ref,name,c})
        key+='['+name+']'
        i+=4
      } else {
        key+=String.fromCharCode(c)
      }
    }
    return {key,parts}
  }
  genericWrapper(type,argument) {
    if(!(type?.flags&0x80)||type.kind!==17||!argument)return
    const fields=this.fields(type)
    if(fields.length!==1||!['x','xSg'].includes(this.typeName(fields[0].type).key))return
    const key=type.name+'<'+argument.name+'@'+hex(argument.desc)+'>'
    if(this.metadata.has(key))return this.metadata.get(key)
    const param=this.resolveType(argument)
    const witness=this.conformances.get(argument.desc)?.get('_$sSeMp')
    const optional=this.typeName(fields[0].type).key==='xSg'
    const size=this.sizeOf(param)+(optional&&!this.u32(this.ptr(param-8)+84)?1:0)
    const meta=this.frameworkType(key,0,size)
    this.put(meta+16,param,witness?this.witness(witness,param):0)
    this.put32(meta+type.offsets,0)
    return meta
  }
  lookup(p,n) {
    const {key,parts}=this.typeName(p,n)
    if (this.options.mangled) this.options.mangled(key,p)
    if (this.metadata.has(key)) return this.metadata.get(key)
    const first=parts[0]
    let meta
    if (!first) {
      const type = key.startsWith('Say')?'Array':key.endsWith('Sg')?'Optional':key
      meta=this.frameworkType(key,0,type==='Array'||key.startsWith('SDy')||key.startsWith('Shy')?8:undefined)
    } else if (key==='['+first.name+']' && this.descriptors.has(first.ref)) {
      meta=this.resolveType(this.descriptors.get(first.ref))
    } else if (key==='['+first.name+']') {
      meta=this.frameworkType(first.name)
    } else {
      const name=key.startsWith('[')?first.name:key.startsWith('Say')?'Array':'Opaque'
      const optional=key.endsWith('Sg')
      let size=optional ? (sizes[name]??8) : undefined
      let stateOffset=24
      const inner=this.descriptors.get(parts[1]?.ref)
      if(['LazyState','Storage','State','Binding'].includes(name)&&inner&&inner.kind!==16&&
         !(inner.flags&0x80)&&/^\[\w+\]y\[\w+\](Sg)?_?G/.test(key)) {
        const metadata=this.resolveType(inner)
        const bytes=this.sizeOf(metadata)+(key.includes('Sg')&&!this.u32(this.ptr(metadata-8)+84)?1:0)
        stateOffset=Math.max(24,align(bytes+1,8))
        size=name==='Storage'?stateOffset:name==='Binding'?Math.max(32,16+bytes):stateOffset+8
      }
      if(optional&&parts.length===1&&this.descriptors.has(first.ref)&&key==='['+first.name+']Sg') {
        const t=this.descriptors.get(first.ref)
        if(t.kind!==16&&!(t.flags&0x80)) {
          const meta=this.resolveType(t)
          size=this.sizeOf(meta)+(+!this.u32(this.ptr(meta-8)+84))
        }
      }
      if(name==='Storage' && key.endsWith('_yXlSgt')) size=stateOffset+8
      if(key.startsWith('ScCy'))size=8
      const heading=/^\[ModifiedContent\]y\[\w+\]\[_PaddingLayout\]G_\[Text\].+\[_FixedSizeLayout\].+t$/.test(key)
      if(key.includes('ModifiedContent') || key.includes('ConditionalContent'))size=512
      // Images wrapped in a font, a foreground style and a fixed frame are
      // built inline. Their frozen prefix is a 4-word value plus the frame.
      if(name==='ModifiedContent' && key.includes('[Image]') && key.endsWith('[_FrameLayout]G') && parts.length<9)
        size=80
      if(name==='ModifiedContent'&&parts.length===3&&sizes[parts[1].name]!==undefined&&sizes[parts[2].name]!==undefined) {
        const fields=parts.slice(1).map(p=>({size:sizes[p.name],mask:sizes[p.name]>1?7:0}))
        size=this.oil.layout(fields,false).size
      }
      if(heading)size=688
      if(key.match(/^\[(?:DisplayStyle|UserInterfaceSizeClass)\]Sg_.*t$/))size=16
      const wrapper=key.startsWith('[')?this.genericWrapper(this.descriptors.get(first.ref),this.descriptors.get(parts[1]?.ref)):undefined
      meta=wrapper || this.frameworkType(name+'<'+key+'>',0,size)
      if(heading) {
        const {offsets}=this.oil.layout([49,32,81,512].map(size=>({size,mask:7})),false)
        offsets.forEach((offset,i)=>this.put32(meta+32+i*16,offset))
      }
      if (key.endsWith('t') && parts[0]?.ref && this.conformances.get(parts[0].ref)?.has('_$s7SwiftUI4ViewMp') && parts[1]?.name==='ProgressView')this.put32(meta+48,8)
      if(name==='Storage' && key.endsWith('_yXlSgt')) this.put32(meta+48,stateOffset)
      if(name==='LazyState')this.put32(meta+16,0,stateOffset,0,stateOffset)
      if(key.match(/^\[(?:DisplayStyle|UserInterfaceSizeClass)\]Sg_.*t$/))this.put32(meta+48,8)
    }
    const entry=this.typesByAddress.get(meta)
    if(entry)entry.typeref={key,parts}
    this.metadata.set(key,meta)
    return meta
  }
  initLayout(isClass=false) {
    const p=this.x(0),count=this.x(2),layouts=this.x(3),dest=this.x(4)
    if (count>4096) throw new Error('Invalid field count')
    const records=Array.from({length:count},(_,i)=>{
      const field=this.ptr(layouts+i*8)
      return {size:this.ptr(field),mask:this.u32(field+16)&255}
    })
    const {size,alignment,offsets}=this.oil.layout(records,isClass)
    if (isClass) {
      this.put(dest,...offsets)
      this.put32(p+48,size,alignment-1)
      // ObjC ivar records include the writable offset globals used by Swift
      // when a preceding field has a resilient type such as Foundation.URL.
      const ro = this.ptr(p+32)
      const records = ro ? this.ptr(ro-ro%8+48) : 0
      if (records && this.u32(records+4)===count) {
        const stride=this.u32(records)&0xffff
        if (stride===32) offsets.forEach((offset,i)=>{
          const field=this.ptr(records+8+i*stride)
          if (field && this.image.segments.some(s=>(s.protection&2) && field>=s.addr && field+4<=s.addr+s.size))
            this.put32(field,offset)
        })
      }
    } else {
      this.put32(dest,...offsets)
      const v=this.ptr(p-8)
      this.put(v+64,size,Math.max(1,align(size,alignment)),alignment-1 | (size>24?0x20000:0))
      this.vwt.set(v,size)
    }
    const type=this.typesByAddress.get(p)
    if (type) {
      type.size=isClass?8:size
      type.layout=offsets
      if (isClass)type.instanceSize=size
    }
    this.ret(0,0)
  }
  witness(desc,meta) {
    if (this.tables.has(desc)) return this.tables.get(desc).addr
    const imported=this.names.get(desc)
    const proto=imported || this.names.get(this.rel(desc,true))
    const pattern=imported?0:this.rel(desc+8)
    const table={proto,desc,meta,addr:pattern||this.alloc(256),requirements:new Map()}
    this.tables.set(desc,table)
    if (!pattern) this.put(table.addr,desc)
    if (!imported) {
      const flags=this.u32(desc+12)
      let p=desc+16
      if (flags & 64) p+=4
      p+=((flags>>>8)&0xff)*12
      if (flags & 0x10000) {
        const count=this.u32(p)
        if(count>2048) throw new Error('Unsupported conformance '+proto)
        for (let i=0; i<count; i++) {
          const req=this.rel(p+4+8*i,true)
          const fn=this.rel(p+8+8*i)
          const name=this.names.get(req)||hex(req)
          table.requirements.set(name,fn)
          if (!pattern && i<31) this.put(table.addr+8+i*8,fn)
        }
      }
    }
    return table.addr
  }
  value(op) {
    const target=this.x(0),src=this.x(1),meta=this.x(2)
    switch (op) {
      case 'destroy': case 'project':return
      case 'getTag':return this.ret(this.sizeOf(meta)===1?+(this.byte(target)>2):+(this.ptr(target)===0))
      case 'setTag': if (src) {
        if (this.sizeOf(this.x(3))===1) this.put8(target,3)
        else this.put(target,0)
      }
      return
      case 'enumTag':return this.ret(this.byte(target))
      case 'inject':return this.put8(target,src)
      default:{
        const size=this.sizeOf(meta)
        if (op==='buffer' && size>24) this.copy(target,src,8)
        else this.copy(target,src,size)
        return this.ret(target)
      }
    }
  }
  runTask(task) {
    if (task.status) return
    task.status='running'
    const frame=this.alloc(Math.max(task.size,32))
    task.result??=this.alloc(256)
    this.put(frame,0,this.returnAddress)
    const parent=this.currentTask
    this.currentTask=task
    this.call(task.address,{0:task.result,8:task.result,20:task.context,21:0,22:frame})
    if (task.status==='running') task.status='complete'
    this.currentTask=parent
    this.info('task.'+task.status,{address:hex(task.address)})
  }
  suspend(reason) {
    if(!this.currentTask)throw new Error('Suspension outside a task')
    this.currentTask.status='waiting'
    this.waiters.push({reason,task:this.currentTask,frame:this.x(22),out:this.x(0)})
    this.continuation=this.returnAddress
  }
  dispatch(name) {
    if (name.startsWith('_objc_retain_x'))return this.ret(this.reg(Number(name.slice(14))))
    if (noop.has(name) || objectRef.test(name)) return
    if (name.startsWith('witness.'))return this.value(name.slice(8))
    if (name.startsWith('_$s') && name.endsWith('Ma')) {
      if (name==='_$s7SwiftUI9LazyStateVMa'||name==='_$s7SwiftUI7BindingVMa') {
        const param=this.x(1),state=name.includes('LazyState')
        const offset=Math.max(24,align(this.sizeOf(param)+1,8))
        const meta=this.frameworkType(short(name)+'<'+hex(param)+'>',0,state?offset+8:Math.max(32,this.sizeOf(param)+16))
        const info=this.typesByAddress.get(meta)
        info.parameter=param
        if(state)this.put32(meta+16,0,offset,0,offset)
        return this.ret(meta,0)
      }
      if (name==='_$sSqMa') {
        const param=this.x(1)
        const key='Optional<'+this.describe(param)+'>'
        return this.ret(this.frameworkType(key,0,this.sizeOf(param)),0)
      }
      const key=short(name)
      return this.ret(this.frameworkType(key),0)
    }
    switch(name) {
      case '_$sSQ2eeoiySbx_xtFZTj':{
        const a=this.x(0),b=this.x(1),meta=this.x(2)
        const compare=this.tables.get(this.ptr(this.x(3)))?.requirements.get('_$sSQ2eeoiySbx_xtFZTq')
        if(compare)return this.ret(this.call(compare,{0:a,1:b,2:meta,3:this.reg(3),20:meta})[0])
        const size=this.sizeOf(meta),lhs=this.read(a,size),rhs=this.read(b,size)
        return this.ret(+lhs.every((v,i)=>v===rhs[i]))
      }
      case '_swift_allocBox':{
        const type=this.x(0)
        const box=this.alloc(16+this.sizeOf(type))
        this.put(box,type,3)
        return this.ret(box,box+16)
      }
      case '_swift_projectBox':return this.ret(this.x(0)+16)
      case '_$ss15InstantProtocolP8advanced2byx8DurationQz_tFTj':{
        const p=this.x(0)
        const attoseconds=BigInt.asIntN(128,this.word(p)+(this.word(p+8)<<64n))
        return this.put(this.x(8),this.word(this.x(20))+attoseconds/1000000000n,0)
      }
      case '_$ss5ClockPss010ContinuousA0VRszrlE10continuousADvgZ':return this.put8(this.x(8),0)
      case '_$ss5ClockP3now7InstantQzvgTj':
      case '_$ss15ContinuousClockV3nowAB7InstantVvgZ':return this.put(this.x(8),BigInt(Math.round(performance.now()*1e6)),0)
      case '_$ss15ContinuousClockV7InstantV1loiySbAD_ADtFZ':return this.ret(+(this.word(this.x(0))<this.word(this.x(1))))
      case '_$ss15ContinuousClockV7InstantV8advanced2byADs8DurationV_tF':{
        const attoseconds=BigInt.asIntN(128,this.reg(0)+(this.reg(1)<<64n))
        return this.put(this.x(8),this.word(this.x(20))+attoseconds/1000000000n,0)
      }
      case '_$ss15ContinuousClockV7InstantV8duration2tos8DurationVAD_tF':{
        const value=(this.word(this.x(0))-this.word(this.x(20)))*1000000000n
        return this.ret(value&0xffffffffffffffffn,value>>64n)
      }
      case '_$ss8DurationV7secondsyABSdFZ':{
        const value=BigInt(Math.round(this.double(0)*1e18))
        return this.ret(value&0xffffffffffffffffn,value>>64n)
      }
      case '_$ss8DurationV1loiySbAB_ABtFZ':return this.ret(+(BigInt.asIntN(128,this.reg(0)+(this.reg(1)<<64n))<BigInt.asIntN(128,this.reg(2)+(this.reg(3)<<64n))))
      case '_$ss5ClockP5sleep5until9tolerancey7InstantQz_8DurationQzSgtYaKFTj':{
        const until=Number(this.word(this.x(0)))/1e6
        this.suspend('sleep')
        this.waiters.at(-1).until=until
        return
      }
      case '_$sScTss5NeverORszABRs_rlE11isCancelledSbvgZ':return this.ret(+!!this.currentTask?.cancelled)
      case '_$sScT6cancelyyF':{
        const task=this.tasks.find(t=>t.handle===this.x(0))
        if(task)task.cancelled=true
        return
      }
      case '_swift_task_addCancellationHandler':return this.ret(this.alloc(16))
      case '_swift_task_removeCancellationHandler':return
      case '_$sScTss5NeverORszABRs_rlE5sleep11nanosecondsys6UInt64V_tYaKFZ':{
        const ms=this.x(0)/1000000
        this.suspend('sleep')
        this.waiters.at(-1).until=performance.now()+ms
        return
      }
      case '_swift_initEnumMetadataMultiPayload':case '_swift_initEnumMetadataSinglePayload':{
        const meta=this.x(0),t=this.typesByAddress.get(meta),v=this.ptr(meta-8)
        const single=name.includes('Single')
        const count=single?1:this.x(2)
        if(count>2048)throw new Error('Invalid Swift enum case count')
        const layouts=Array.from({length:count},(_,i)=>single?this.x(3):this.ptr(this.x(3)+8*i))
        const payload=Math.max(0,...layouts.map(p=>this.ptr(p)))
        const alignment=1+Math.max(0,...layouts.map(p=>this.byte(p+16)))
        const extra=single?this.u32(layouts[0]+20):0
        const empty=t?this.u32(t.desc+24):0
        const tag=single&&extra>=empty?0:count+1<=255?1:2
        const size=payload+tag
        this.put(v+64,size,align(size,alignment),BigInt((alignment-1)|0x200000|(size>24?0x20000:0))|(BigInt(Math.max(0,extra-empty))<<32n))
        if(!single)this.put(meta+16,payload)
        this.vwt.set(v,size)
        if(t)t.size=size
        return
      }
      case '_swift_continuation_init':{
        const frame=this.x(0)
        this.continuations.set(frame,{out:this.ptr(frame+40)})
        return this.ret(frame)
      }
      case '_$sScC12continuation8functionScCyxq_GSccyxq_G_SStcfC':{
        const state=this.continuations.get(this.x(0))
        if(state)state.type=this.x(3)
        return this.put(this.x(8),this.reg(0))
      }
      case '_$sScC6resume9returningyxn_tF':case '_$sScC6resume8throwingyq_n_tF':{
        const frame=this.ptr(this.x(20)),state=this.continuations.get(frame)
        if(!state||state.done)throw new Error('Invalid Swift continuation')
        if(name.includes('throwing'))state.error=this.x(0)
        else if(state.out)this.copy(state.out,this.x(0),this.sizeOf(state.type))
        state.done=true
        return
      }
      case '_swift_continuation_await':{
        const frame=this.x(0),state=this.continuations.get(frame)
        if(!state?.done)return this.suspend('continuation')
        this.continuations.delete(frame)
        this.reg(22,frame)
        this.reg(20,state.error||0)
        this.continuation=this.ptr(frame+8)
        return
      }
      case '_$ss6MirrorV10reflectingAByp_tcfC':{
        const value=this.alloc(32)
        this.copy(value,this.x(0),32)
        return this.put(this.x(8),value)
      }
      case '_$ss6MirrorV12displayStyleAB07DisplayC0OSgvg':{
        const value=this.ptr(this.x(20)),type=this.describe(this.ptr(value+24))
        return this.put8(this.x(8),type.includes('Optional')||type.endsWith('Sg')?0:3)
      }
      case '_swift_asyncLet_get':case '_swift_asyncLet_get_throwing':case '_swift_asyncLet_finish':{
        const handle=this.x(0),resume=this.x(2)
        const task=this.tasks.findLast(t=>t.handle===handle)
        if(!task)throw new Error('Unknown async let')
        this.runTask(task)
        if(task.status==='waiting') {
          this.suspend('task')
          Object.assign(this.waiters.at(-1),{dependency:task,resume})
          return
        }
        this.reg(20,0)
        this.continuation=resume
        return
      }
      case '_swift_asyncLet_begin':{
        const desc=this.x(3)
        const task={handle:this.x(0),address:this.rel(desc),size:this.u32(desc+4),context:this.x(4),result:this.x(5)}
        this.tasks.push(task)
        return
      }
      case '_$sSa034_makeUniqueAndReserveCapacityIfNotB0yyFyXl_Ts5':
      case '_$sSa16_createNewBuffer14bufferIsUnique15minimumCapacity13growForAppendySb_SiSbtFyXl_Ts5':{
        const self=this.x(20),src=this.ptr(self),count=this.ptr(src+16)
        const cap=Math.max(4,count*2,name.includes('NewBuffer')?this.x(1):count+1)
        const array=this.alloc(32+cap*8)
        this.put(array,this.ptr(src),3,count,cap*2+1)
        if(count)this.copy(array+32,src+32,count*8)
        return this.put(self,array)
      }
      case '_$sSa37_appendElementAssumeUniqueAndCapacity_03newB0ySi_xntFyXl_Ts5':{
        const array=this.ptr(this.x(20)),index=this.x(0)
        if(index>=Math.floor(this.ptr(array+24)/2))throw new Error('Array exceeds capacity')
        this.put(array+32+index*8,this.reg(1))
        return this.put(array+16,index+1)
      }
      case '_malloc_size':return this.ret(this.allocations.get(this.x(0))||0)
      case '_$ss22_minimumMergeRunLengthyS2iF':{
        let n=this.x(0),tail=0
        while(n>=64){tail|=n&1;n=Math.floor(n/2)}
        return this.ret(n+tail)
      }
      case '_swift_arrayInitWithCopy':case '_swift_arrayInitWithTakeFrontToBack':
      case '_swift_arrayInitWithTakeBackToFront': case '_swift_arrayAssignWithCopy':
        if(this.x(2))this.copy(this.x(0),this.x(1),this.x(2)*this.ptr(this.ptr(this.x(3)-8)+72))
        return
      case '_swift_isUniquelyReferenced_nonNull_native':
      case '_swift_isUniquelyReferenced_nonNull_bridgeObject':
      case '_swift_isUniquelyReferenced_native':return this.ret(0)
      case '_$sScT2eeoiySbScTyxq_G_ABtFZ':return this.ret(+(this.reg(0)===this.reg(1)))
      case '_swift_weakInit':case '_swift_weakAssign':case '_swift_unknownObjectWeakInit':
        return this.put(this.x(0),this.reg(1))
      case '_swift_weakLoadStrong':case '_swift_unknownObjectWeakLoadStrong':
        return this.ret(this.word(this.x(0)))
      case '_swift_weakTakeInit':case '_swift_weakTakeAssign':case '_swift_weakCopyInit':case '_swift_weakCopyAssign':
        return this.copy(this.x(0),this.x(1),8)
      case '_swift_storeEnumTagSinglePayloadGeneric':{
        const meta=this.x(3),type=this.typesByAddress.get(meta)
        if(this.x(1))this.write(this.x(0),new Uint8Array(Math.max(1,type?.size||8)))
        return
      }
      case '_swift_getEnumTagSinglePayloadGeneric':return this.ret(+(this.word(this.x(0))===0n))
      case '_swift_slowAlloc':case '_malloc':case '_swift_task_alloc':return this.ret(this.alloc(this.x(0)))
      case '_swift_slowDealloc':case '_swift_task_dealloc':return
      case '_$sScTss5NeverORs_rlE5valuexvg':{
        const handle=this.x(1)
        const task=this.tasks.find(t=>t.handle===handle)
        if (!task) throw new Error('Unknown async task '+hex(handle))
        this.runTask(task)
        if(task.status==='waiting')return this.suspend('task')
        this.continuation=this.ptr(this.x(22)+8)
        this.reg(21,0)
        return
      }
      case '_swift_task_create':{
        const handle=this.alloc(96),desc=this.x(3)
        const task={handle,address:this.rel(desc),size:this.u32(desc+4),context:this.x(4),flags:this.reg(0)}
        this.tasks.push(task)
        this.info('task.scheduled',{address:hex(task.address)})
        return this.ret(handle,0)
      }
      case '_swift_getObjectType':return this.ret(this.ptr(this.x(0)))
      case '_swift_getForeignTypeMetadata':return this.ret(this.reg(1),0)
      case '_swift_getSingletonMetadata': return this.ret(this.singleton(this.x(1)),0)
      case '_swift_checkMetadataState':return this.ret(this.reg(1),0)
      case '_swift_initStructMetadata': return this.initLayout()
      case '_swift_updateClassMetadata2':case '_swift_initClassMetadata2':return this.initLayout(true)
      case '_swift_getWitnessTable': return this.ret(this.witness(this.x(0),this.x(1)))
      case '_swift_getTypeByMangledNameInContext2':
      case '_swift_getTypeByMangledNameInContext': return this.ret(this.lookup(this.x(0),this.x(1)),0)
      case '_swift_getTypeByMangledNameInContextInMetadataState':
      case '_swift_getTypeByMangledNameInContextInMetadataState2':return this.ret(this.lookup(this.x(1),this.x(2)),0)
      case '_swift_getOpaqueTypeMetadata2':return this.ret(this.frameworkType('Opaque:'+hex(this.x(2))),0)
      case '_swift_getOpaqueTypeConformance2':return this.ret(this.witness(this.symbol('opaque.witness.'+hex(this.x(1))),this.x(0)))
      case '_swift_allocObject':{
        const ptr=this.alloc(Math.max(16,this.x(1)))
        this.put(ptr,this.reg(0),3)
        return this.ret(ptr)
      }
      case '_swift_initStackObject':case '_swift_initStaticObject':{
        const addr=this.x(1)
        this.put(addr,this.reg(0),3)
        return this.ret(addr)
      }
      case '_swift_once':{
        const token=this.x(0),fn=this.x(1)
        if(!this.word(token)) {this.put(token,-1);this.call(fn,{0:this.reg(2)})}
        return
      }
      case '_swift_getKeyPath':{
        const desc=this.x(0)
        if(!this.keypaths.has(desc)) {
          const path=this.alloc(64)
          this.keypaths.set(desc,path)
          this.put(path+16,desc)
        }
        return this.ret(this.keypaths.get(desc))
      }
      case '_swift_storeEnumTagMultiPayload':{
        this.payload?.(this.x(0),this.x(1),this.x(2))
        this.put8(this.x(0)+this.sizeOf(this.x(1))-1,this.x(2))
        return
      }
      case '_swift_getEnumCaseMultiPayload':return this.ret(this.byte(this.x(0)+this.sizeOf(this.x(1))-1))
      case '_memmove':case '_memcpy':return this.copy(this.x(0),this.x(1),this.x(2))
    }
    return super.dispatch(name)
  }
}
