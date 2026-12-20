import { swift, swiftCall, swiftValue, applyIntrinsic, short } from './swift-wasm.mjs'
import { Arm64 } from './cpu.mjs'
import { resolveTypeReference } from './tuples.mjs'
import { hex } from './image.mjs'

// Swift's value witness tables describe how ARM64 code lays out, copies and
// destroys values. Platform types here have a browser-side representation.
// Guest-defined types use their own completion functions and field offsets.
export class Swift extends Arm64 {
  constructor(uc,bytes,opts) {
    super(uc,bytes,opts)
    swiftCall({guest:this},swift.prepare_swift)
    this.index()
  }
  info(kind,data) {
    const event={kind,...data}
    this.events.push(event)
    if (this.events.length>256) this.events.shift()
    this.options.event?.(event)
  }
  index() {swiftCall(this,swift.index_swift)}
  fields(t) {
    const p=t?.fields||0
    const sec=this.staticFields
    const inSec=sec&&p>=sec.start&&p<sec.end
    if(inSec) {
      const hit=sec.items.get(p)
      if(hit)return hit
    }
    if(!p)return []
    const count=this.u32(p+12),stride=this.u32(p+8)>>>16
    const out=[]
    if(count<=2048&&stride>=12) {
      for(let i=0;i<count;i++) {
        const f=p+16+i*stride
        out.push({name:this.string(this.rel(f+8,false)),type:this.rel(f+4,false)})
      }
    }
    if(inSec)sec.items.set(p,out)
    return out
  }
  makeVWT(size,v=0,alignment=0,extra=0) {
    return swiftCall(this,swift.make_witness,size,v,alignment,extra)
  }
  frameworkType(key,addr=0,size) {
    if (!addr && this.metadata.has(key)) return this.metadata.get(key)
    const name=key.split(/[<:[ ]/)[0]
    return swiftCall({guest:this,key,name},swift.framework_metadata,name,addr,key.endsWith('t>'),size!==undefined,size??0)
  }
  describe(p) {
    return this.typesByAddress.get(p)?.key || this.names.get(p) || this.descriptors.get(p)?.name || hex(p)
  }
  sizeOf(type) {
    const size=this.typesByAddress.get(type)?.size
    return size===undefined?swiftCall(this,swift.unresolved_size,type):size
  }
  singleton(desc) {return swiftCall(this,swift.resolve_singleton,desc)}
  resolveType(type) {
    return type.meta||swiftCall({guest:this,type},swift.resolve_descriptor_type)
  }
  // Symbolic references in the __swift5_typeref section are signed, relative
  // to the byte after the control code. 0x02 points through a dyld slot.
  typeName(p,n) {
    if(!p)return {key:'()',parts:[]}
    const limit=n??4096
    if(limit>65536||limit<0)throw new Error('Invalid Swift typeref length '+limit)
    const terminated=n==null
    const sec=this.staticTypeNames
    const inSec=sec&&p>=sec.start&&p<sec.end
    const cacheKey=p*131072+(terminated?65537:limit)
    if(inSec) {
      const hit=sec.items.get(cacheKey)
      if(hit)return hit
    }
    const maxLen=inSec?Math.min(limit,sec.end-p):limit
    const slice=this.immutableSlice?.(p,maxLen)
    if(!slice)return swiftValue(this,swift.type_spelling,p,limit,terminated)
    const parts=[]
    let out='',runStart=0,i=0
    while(i<slice.length) {
      const c=slice[i]
      if(c===0)break
      if(c<=31) {
        if(i>runStart) {
          for(let j=runStart;j<i;j++)out+=String.fromCharCode(slice[j])
        }
        const raw=i+5<=slice.length?(slice[i+1]|(slice[i+2]<<8)|(slice[i+3]<<16)|(slice[i+4]<<24)):0
        const pointer=i+5<=slice.length?(raw===0?0:p+i+1+raw):this.rel(p+i+1,false)
        const ref=(c<=12&&(c&1)===0)?this.ptr(pointer):pointer
        const sym=this.names.get(ref)
        const name=sym?short(sym):(this.descriptors.get(ref)?.name||hex(ref))
        out+='['+name+']'
        parts.push({ref,name,c})
        i+=5
        runStart=i
      } else {
        i++
      }
    }
    if(i>runStart) {
      for(let j=runStart;j<i;j++)out+=String.fromCharCode(slice[j])
    }
    const result={key:out,parts}
    if(inSec&&sec.items.size<16384&&p+i<=sec.end)sec.items.set(cacheKey,result)
    return result
  }
  genericWrapper(type,argument,key) {
    return swiftCall({guest:this,type,argument,key},swift.generic_wrapper)||undefined
  }
  lookup(p,n) {return resolveTypeReference(this,p,n)}
  witness(desc,meta) {
    return swiftCall(this,swift.conformance_table,desc,meta)
  }
  runTask(task) {
    if(task.status)return
    this.bumpMutation?.()
    this.executeTask(task,()=>swiftCall(this,swift.run_current_task))
  }
  // Both a fresh guest entry and an async resume must restore the caller
  // even when the host CPU throws or the guest suspends a second time.
  executeTask(task,enter) {
    const parent=this.currentTask
    this.currentTask=task
    task.status='running'
    try {
      enter()
      if(task.status==='running')task.status='complete'
    } catch(error) {
      task.status='failed'
      throw error
    } finally {this.currentTask=parent}
    this.info('task.'+task.status,{address:hex(task.address)})
  }
  suspend(reason) {swiftCall(this,swift.suspend_guest,reason)}
  // Native array, set and dictionary buffers start with one owner. A copy
  // can publish a handle inside a tuple or a packed aggregate without a
  // separate retain. Scan the bytes already read for that copy. A Swift
  // take transfers the old owner and creates no new reference.
  copy(dest,src,size,take=false) {
    if(dest===src||!size)return
    if(take||size<8||!this.freshCollections?.size)return super.copy(dest,src,size)
    const data=this.read(src,size)
    this.arena.scanBuffer(data,true)
    this.scanGuestFresh?.(data)
    this.write(dest,data)
  }
  // After an event boundary, a retain or heap recycling, ownership can
  // no longer be proved. A release alone never re-enables in-place updates.
  begin() {
    this.freshCollections?.clear()
    super.begin()
  }
  collectHeap(force=false) {
    this.freshCollections.clear()
    return super.collectHeap(force)
  }
  dispatch(name) {
    if(applyIntrinsic(this,name))return
    const fn=SWIFT_STDLIB_DISPATCH.get(name)
    if(fn){fn(this);return}
    return super.dispatch(name)
  }
}

const utf8Enc=new TextEncoder()
const utf8Dec=new TextDecoder('utf-8',{fatal:false})
const MIX_C1=0xbf58476d1ce4e5b9n
const MIX_C2=0x94d049bb133111ebn
const U64_MASK=0xffffffffffffffffn

function mix64(seed,value) {
  let x=(BigInt.asUintN(64,seed)^BigInt.asUintN(64,value))&U64_MASK
  x=((x^(x>>30n))*MIX_C1)&U64_MASK
  x=((x^(x>>27n))*MIX_C2)&U64_MASK
  return (x^(x>>31n))&U64_MASK
}
function hashBytes64(seed,bytes) {
  let h=BigInt.asUintN(64,seed)^0xcbf29ce484222325n
  for(let i=0;i<bytes.length;i++) h=((h^BigInt(bytes[i]))*0x100000001b3n)&U64_MASK
  return h
}
function encodeStrIdx(byteOff) {
  const n=Math.max(0,byteOff|0)
  return (BigInt(n)<<16n)|(n===0?15n:7n)
}
function decodeStrIdx(raw) {
  return Number(BigInt.asUintN(64,raw)>>16n)
}
function utf8ToUtf16Offset(str,byteOff) {
  if(byteOff<=0)return 0
  let bytes=0
  for(let i=0;i<str.length;i++) {
    if(bytes>=byteOff)return i
    const c=str.charCodeAt(i)
    if(c<0x80)bytes+=1
    else if(c<0x800)bytes+=2
    else if(c>=0xd800&&c<=0xdbff&&i+1<str.length) {
      const next=str.charCodeAt(i+1)
      if(next>=0xdc00&&next<=0xdfff){bytes+=4;i++;continue}
      bytes+=3
    } else bytes+=3
  }
  return str.length
}
function utf16ToUtf8Offset(str,u16Off) {
  const clamped=Math.max(0,Math.min(str.length,u16Off))
  return utf8Enc.encode(str.slice(0,clamped)).length
}
function readSubstringAt(vm,ptr) {
  const full=vm.strAt(ptr)
  const rawLo=vm.word(ptr+16),rawHi=vm.word(ptr+24)
  if(rawLo===0n&&rawHi===0n)return full
  const b=utf8Enc.encode(full)
  const lo=Math.min(b.length,decodeStrIdx(rawLo))
  const hi=Math.min(b.length,Math.max(lo,decodeStrIdx(rawHi)))
  return utf8Dec.decode(b.subarray(lo,hi))
}
function makeNativeByteArray(vm,bytes) {
  const len=bytes.length
  const buf=vm.alloc(32+Math.max(1,len))
  vm.put(buf,vm.frameworkType('ContiguousArray',0,8),3,len,len*2+1)
  if(len)vm.write(buf+32,bytes)
  return buf
}
function reqFromTable(vm,tablePtr,reqName) {
  if(!tablePtr)return 0
  const desc=vm.ptr(tablePtr)
  return vm.tables?.get(desc)?.requirements?.get(reqName)||0
}
function writeExistential(vm,out,handle,meta,witness=0) {
  if(!out)return
  vm.put(out,handle,0,0,meta,witness)
}
function singleValueObj(vm,selfPtr) {
  if(!selfPtr)return null
  const handle=vm.ptr(selfPtr)
  return vm.objects?.get(handle)?.value||null
}
function decodePrimitiveInteger(vm,ptr,meta) {
  const name=meta?(vm.typeAt?.(meta)?.name||vm.describe(meta)):''
  const size=meta?vm.sizeOf(meta):8
  const unsigned=name==='Su'||name.startsWith('UInt')||name.startsWith('s5UInt')||name.startsWith('s6UInt')
  if(size===1){const v=vm.byte(ptr);return unsigned?BigInt(v):BigInt(v>127?v-256:v)}
  if(size===2){const b=vm.read(ptr,2);const v=b[0]|(b[1]<<8);return unsigned?BigInt(v):BigInt(v>32767?v-65536:v)}
  if(size===4){const v=vm.u32(ptr);return unsigned?BigInt(v):BigInt(v|0)}
  const w=vm.word(ptr)
  return unsigned?BigInt.asUintN(64,w):BigInt.asIntN(64,w)
}
function readContiguousBytes(vm,selfPtr,meta) {
  const name=meta?(vm.typeAt?.(meta)?.name||vm.describe(meta)):''
  if(name==='Data'||name==='4DataV') {
    const data=vm.data?.(vm.word(selfPtr),vm.word(selfPtr+8))
    if(data) {
      const tmp=vm.alloc(Math.max(1,data.length))
      if(data.length)vm.write(tmp,data)
      return [tmp,data.length]
    }
  }
  if(name.startsWith('CollectionOfOne')) return [selfPtr,1]
  const arr=vm.ptr(selfPtr)
  if(arr&&vm.allocations?.has(arr)) {
    const count=Number(vm.word(arr+16))
    if(count>=0&&count<=16777216)return [arr+32,count]
  }
  return [selfPtr,0]
}

export const SWIFT_STDLIB_DISPATCH=new Map([
  // --- Runtime metadata, boxes, concurrency ---
  ['_swift_allocateGenericValueMetadata',vm=>{
    const desc=vm.x(0),argsPtr=vm.x(1),extra=vm.x(3)
    const info=vm.descriptors.get(desc)
    const name=info?.name||hex(desc)
    const size=info?.size??32
    const meta=vm.alloc(Math.max(192,128+extra))+16
    const vwt=vm.makeVWT(size)
    vm.put(meta-8,vwt,512,desc)
    if(argsPtr&&vm.allocations?.has(argsPtr)) {
      for(let i=0;i<4;i++)vm.put(meta+16+i*8,vm.word(argsPtr+i*8))
    }
    const rec={name,desc,meta,size,kind:17,flags:info?.flags??0,fields:info?.fields??0,offsets:info?.offsets??0}
    vm.typesByAddress.set(meta,rec)
    vm.ret(meta,0)
  }],
  ['_swift_getTupleTypeMetadata',vm=>{
    const flags=vm.x(1),elemsPtr=vm.x(2),labels=vm.x(3)
    const count=flags&0xffff
    const safeCount=Math.min(count,64)
    const meta=vm.alloc(48+safeCount*16)+16
    let offset=0,maxAlign=1
    const entries=[]
    for(let i=0;i<safeCount;i++) {
      const elemMeta=elemsPtr?vm.ptr(elemsPtr+i*8):0
      const sz=elemMeta?vm.sizeOf(elemMeta):8
      const align=sz>=8?8:sz>=4?4:sz>=2?2:1
      if(align>maxAlign)maxAlign=align
      offset=(offset+align-1)&~(align-1)
      entries.push([elemMeta,offset])
      offset+=sz
    }
    const total=(offset+maxAlign-1)&~(maxAlign-1)
    const vwt=vm.makeVWT(total,0,maxAlign)
    vm.put(meta-8,vwt,0x301,safeCount,labels)
    for(let i=0;i<safeCount;i++) vm.put(meta+24+i*16,entries[i][0],entries[i][1])
    vm.typesByAddress.set(meta,{name:'Tuple',meta,size:total,kind:0x301})
    vm.ret(meta,0)
  }],
  ['_swift_makeBoxUnique',vm=>{
    const boxSlot=vm.x(0),typeMeta=vm.x(1)
    let box=boxSlot?vm.ptr(boxSlot):0
    if(!box) {
      const sz=typeMeta?vm.sizeOf(typeMeta):16
      box=vm.alloc(16+Math.max(8,sz))
      vm.put(box,typeMeta,3)
      if(boxSlot)vm.put(boxSlot,box)
    }
    vm.ret(box,box+16)
  }],
  ['_swift_unexpectedError',()=>{throw new Error('Swift unexpected error')}],
  ['_swift_deletedMethodError',()=>{throw new Error('Swift deleted method error')}],
  ['_$sScA15unownedExecutorScevgTj',vm=>vm.ret(0,0)],
  ['_$sScP7utilityScPvgZ',vm=>{if(vm.x(8))vm.put8(vm.x(8),17);vm.ret(17)}],
  ['_$sScTss5NeverORszABRs_rlE17checkCancellationyyKFZ',vm=>{
    if(vm.currentTask?.cancelled) {
      const err=vm.object('NSError',{domain:'Swift.CancellationError',code:1})
      vm.reg(21,BigInt(err))
    } else {
      vm.reg(21,0n)
    }
  }],

  // --- Hasher, Hashable, AnyHashable ---
  ['_$ss6HasherV5_hash4seed_S2i_s6UInt64VtFZ',vm=>{
    vm.ret(mix64(vm.reg(0),vm.reg(1)))
  }],
  ['_$ss6HasherV8_combineyySuF',vm=>{
    const p=vm.x(20); if(p)vm.put(p,mix64(vm.word(p),vm.reg(0)))
  }],
  ['_$ss6HasherV8_combineyys5UInt8VF',vm=>{
    const p=vm.x(20); if(p)vm.put(p,mix64(vm.word(p),vm.reg(0)&0xffn))
  }],
  ['_$ss6HasherV8_combineyys6UInt32VF',vm=>{
    const p=vm.x(20); if(p)vm.put(p,mix64(vm.word(p),vm.reg(0)&0xffffffffn))
  }],
  ['_$ss6HasherV8_combineyys6UInt64VF',vm=>{
    const p=vm.x(20); if(p)vm.put(p,mix64(vm.word(p),vm.reg(0)))
  }],
  ['_$sSH4hash4intoys6HasherVz_tFTj',vm=>{
    const hasher=vm.x(0),meta=vm.x(1),witness=vm.x(2),self=vm.x(20)
    const fn=reqFromTable(vm,witness,'_$sSH4hash4intoys6HasherVz_tFTq')
    if(fn) {
      vm.call(fn,{0:hasher,1:meta,2:witness,20:self,21:0})
      return
    }
    if(hasher&&self) {
      const sz=meta?Math.min(256,vm.sizeOf(meta)):8
      const bytes=sz>0?vm.read(self,sz):new Uint8Array(0)
      vm.put(hasher,hashBytes64(vm.word(hasher),bytes))
    }
  }],
  ['_$ss11AnyHashableVyABxcSHRzlufC',vm=>{
    const src=vm.x(0),meta=vm.x(1),witness=vm.x(2),out=vm.x(8)
    const size=meta?Math.min(4096,Math.max(1,vm.sizeOf(meta))):8
    const copy=vm.alloc(Math.max(8,size))
    if(src)vm.copy(copy,src,size)
    const name=meta?(vm.typeAt?.(meta)?.name||vm.describe(meta)):''
    const strVal=(name==='SS'||name==='String')&&src?vm.strAt(src):undefined
    const ref=vm.object('AnyHashable',{meta,witness,value:copy,size,strVal})
    if(out){vm.zeroBytes(out,40);vm.put(out,ref)}
  }],
  ['_$ss11AnyHashableV2eeoiySbAB_ABtFZ',vm=>{
    const a=vm.objects?.get(vm.ptr(vm.x(0)))?.value
    const b=vm.objects?.get(vm.ptr(vm.x(1)))?.value
    if(!a||!b){vm.ret(a===b?1:0);return}
    if(a.strVal!==undefined&&b.strVal!==undefined){vm.ret(a.strVal===b.strVal?1:0);return}
    if(a.meta!==b.meta||a.size!==b.size){vm.ret(0);return}
    const ba=vm.read(a.value,a.size),bb=vm.read(b.value,b.size)
    let eq=true
    for(let i=0;i<ba.length;i++)if(ba[i]!==bb[i]){eq=false;break}
    vm.ret(eq?1:0)
  }],
  ['_$ss11AnyHashableV13_rawHashValue4seedS2i_tF',vm=>{
    const seed=vm.reg(0),obj=vm.objects?.get(vm.ptr(vm.x(20)))?.value
    if(!obj){vm.ret(mix64(seed,0n));return}
    const bytes=obj.strVal!==undefined?utf8Enc.encode(obj.strVal):vm.read(obj.value,obj.size)
    vm.ret(hashBytes64(seed,bytes))
  }],
  ['_$ss20_SwiftNewtypeWrapperPsSHRzSH8RawValueSYRpzrlE20_toCustomAnyHashables0hI0VSgyF',vm=>{
    const out=vm.x(8)
    if(out){vm.zeroBytes(out,40);vm.put8(out+40,1)}
  }],

  // --- String, Substring, UTF8View, UTF16View, _StringGuts ---
  ['_$sSS9repeating5countS2S_SitcfC',vm=>{
    const s=vm.str(0),n=Number(BigInt.asIntN(64,vm.reg(2)))
    vm.retPair(n>0?s.repeat(Math.min(n,100000)):'')
  }],
  ['_$sSS6remove2atSJSS5IndexV_tF',vm=>{
    const p=vm.x(20),rawIdx=vm.reg(0)
    const s=vm.strAt(p)
    const tbl=vm.stringIndices(s)
    const pos=tbl.index(Number(rawIdx))
    const chars=Array.isArray(tbl.chars)?tbl.chars:[...s]
    const removed=pos>=0&&pos<chars.length?chars[pos]:''
    if(pos>=0&&pos<chars.length) {
      const next=chars.slice(0,pos).join('')+chars.slice(pos+1).join('')
      vm.put(p,...vm.pair(next))
    }
    vm.retPair(removed)
  }],
  ['_$sSS15replaceSubrange_4withySnySS5IndexVG_xtSlRzSJ7ElementRtzlF',vm=>{
    const p=vm.x(20),loRaw=vm.reg(0),hiRaw=vm.reg(1),repPtr=vm.x(2),repMeta=vm.x(3)
    const s=vm.strAt(p)
    const b=utf8Enc.encode(s)
    const lo=Math.min(b.length,decodeStrIdx(loRaw))
    const hi=Math.min(b.length,Math.max(lo,decodeStrIdx(hiRaw)))
    const name=repMeta?(vm.typeAt?.(repMeta)?.name||vm.describe(repMeta)):''
    const rep=name==='Ss'||name==='Substring'?readSubstringAt(vm,repPtr):vm.strAt(repPtr)
    const next=utf8Dec.decode(b.subarray(0,lo))+rep+utf8Dec.decode(b.subarray(hi))
    vm.put(p,...vm.pair(next))
  }],
  ['_$sSS11utf8CStrings15ContiguousArrayVys4Int8VGvg',vm=>{
    const raw=utf8Enc.encode(vm.str(0))
    const withNull=new Uint8Array(raw.length+1)
    withNull.set(raw,0)
    vm.ret(makeNativeByteArray(vm,withNull))
  }],
  ['_$sSS7cStringSSSPys4Int8VG_tcfC',vm=>vm.retPair(vm.x(0)?vm.string(vm.x(0)):'')],
  ['_$sSS7cStringSSSPys5UInt8VG_tcfC',vm=>vm.retPair(vm.x(0)?vm.string(vm.x(0)):'')],
  ['_$sSS18_fromUTF8RepairingySS6result_Sb11repairsMadetSRys5UInt8VGFZ',vm=>{
    const ptr=vm.x(0),count=Number(BigInt.asIntN(64,vm.reg(1)))
    const text=ptr&&count>0&&count<=16777216?utf8Dec.decode(vm.read(ptr,count)):''
    const [lo,hi]=vm.pair(text)
    vm.ret(lo,hi,0n)
  }],
  ['_$sSS14_fromCodeUnits_8encoding6repairSS_Sb11repairsMadetSgx_q_mSbtSlRzs16_UnicodeEncodingR_0B4UnitQy_7ElementRtzr0_lFZ',vm=>{
    const ptr=vm.x(0),encMeta=vm.x(1)
    const encName=encMeta?(vm.typeAt?.(encMeta)?.name||vm.describe(encMeta)):''
    const arr=ptr?vm.ptr(ptr):0
    let text=''
    if(arr&&vm.allocations?.has(arr)) {
      const count=Number(vm.word(arr+16))
      if(count>0&&count<=1048576) {
        if(encName.includes('UTF16')) {
          const bytes=vm.read(arr+32,count*2)
          const dv=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
          let out=''; for(let i=0;i<count;i++)out+=String.fromCharCode(dv.getUint16(i*2,true))
          text=out
        } else {
          text=utf8Dec.decode(vm.read(arr+32,count))
        }
      }
    }
    const [lo,hi]=vm.pair(text)
    vm.ret(lo,hi,0n)
  }],
  ['_$sSS_5radix9uppercaseSSx_SiSbtcSzRzlufC',vm=>{
    const ptr=vm.x(0),radix=Number(BigInt.asIntN(64,vm.reg(1))),upper=(vm.x(2)&1)!==0,meta=vm.x(3)
    const r=radix>=2&&radix<=36?radix:10
    const val=ptr?decodePrimitiveInteger(vm,ptr,meta):0n
    let str=val.toString(r)
    if(upper)str=str.toUpperCase()
    vm.retPair(str)
  }],
  ['_$sSSySSxcs25LosslessStringConvertibleRzSTRzSJ7ElementSTRtzlufC',vm=>{
    const ptr=vm.x(0),meta=vm.x(1)
    const name=meta?(vm.typeAt?.(meta)?.name||vm.describe(meta)):''
    const s=name==='Ss'||name==='Substring'?readSubstringAt(vm,ptr):vm.strAt(ptr)
    vm.retPair(s)
  }],
  ['_$sSsySsxcSTRzSJ7ElementRtzlufC',vm=>{
    const src=vm.x(0),meta=vm.x(1),out=vm.x(8)
    const name=meta?(vm.typeAt?.(meta)?.name||vm.describe(meta)):''
    const s=name==='Ss'||name==='Substring'?readSubstringAt(vm,src):(name==='SS'||name==='String'?vm.strAt(src):'')
    const [lo,hi]=vm.pair(s)
    const len=utf8Enc.encode(s).length
    if(out)vm.put(out,lo,hi,encodeStrIdx(0),encodeStrIdx(len))
  }],
  ['_$sSs6filterySSSbSJKXEKF',vm=>{
    const fn=vm.x(0),ctx=vm.x(1),self=vm.x(20)
    const s=self?readSubstringAt(vm,self):''
    const tbl=vm.stringIndices(s)
    const chars=Array.isArray(tbl.chars)?tbl.chars:[...s]
    let out=''
    for(const ch of chars) {
      const [lo,hi]=vm.pair(ch)
      const [keep,,,,,,,,err]=vm.call(fn,{0:lo,1:hi,20:ctx||0,21:0})
      if(err){vm.reg(21,err);vm.retPair('');return}
      if((Number(keep)&1)!==0)out+=ch
    }
    vm.reg(21,0n)
    vm.retPair(out)
  }],
  ['_$sSS8UTF8ViewV13_foreignCountSiyF',vm=>vm.ret(utf8Enc.encode(vm.str(0)).length)],
  ['_$sSS8UTF8ViewV13_foreignIndex5afterSS0D0VAF_tF',vm=>vm.ret(encodeStrIdx(decodeStrIdx(vm.reg(0))+1))],
  ['_$sSS8UTF8ViewV13_foreignIndex_8offsetBySS0D0VAF_SitF',vm=>{
    const next=decodeStrIdx(vm.reg(0))+Number(BigInt.asIntN(64,vm.reg(1)))
    vm.ret(encodeStrIdx(Math.max(0,next)))
  }],
  ['_$sSS8UTF8ViewV16_foreignDistance4from2toSiSS5IndexV_AGtF',vm=>{
    vm.ret(BigInt.asUintN(64,BigInt(decodeStrIdx(vm.reg(1))-decodeStrIdx(vm.reg(0)))))
  }],
  ['_$sSS8UTF8ViewV17_foreignSubscript8positions5UInt8VSS5IndexV_tF',vm=>{
    const idx=decodeStrIdx(vm.reg(0)),bytes=utf8Enc.encode(vm.str(1))
    vm.ret(idx>=0&&idx<bytes.length?bytes[idx]:0)
  }],
  ['_$sSS9UTF16ViewV5index_8offsetBySS5IndexVAF_SitF',vm=>{
    const idx=decodeStrIdx(vm.reg(0)),delta=Number(BigInt.asIntN(64,vm.reg(1))),s=vm.str(2)
    const u16=utf8ToUtf16Offset(s,idx)+delta
    vm.ret(encodeStrIdx(utf16ToUtf8Offset(s,u16)))
  }],
  ['_$sSS9UTF16ViewV8distance4from2toSiSS5IndexV_AGtF',vm=>{
    const s=vm.str(2)
    const a=utf8ToUtf16Offset(s,decodeStrIdx(vm.reg(0)))
    const b=utf8ToUtf16Offset(s,decodeStrIdx(vm.reg(1)))
    vm.ret(BigInt.asUintN(64,BigInt(b-a)))
  }],
  ['_$sSS9UTF16ViewV8IteratorV4nexts6UInt16VSgyF',vm=>{
    const p=vm.x(20)
    const s=vm.strAt(p)
    const cur=Number(vm.word(p+16))
    if(cur>=s.length){vm.ret(0,1);return}
    const cu=s.charCodeAt(cur)
    vm.put(p+16,cur+1)
    vm.ret(cu,0)
  }],
  ['_$sSS5IndexV12samePosition2inABSgSS9UTF16ViewV_tF',vm=>{
    const idx=vm.reg(20)||vm.reg(0)
    vm.ret(idx,0n)
  }],
  ['_$ss11_StringGutsV8copyUTF84intoSiSgSrys5UInt8VG_tF',vm=>{
    const dest=vm.x(0),cap=Number(BigInt.asIntN(64,vm.reg(1)))
    const bytes=utf8Enc.encode(vm.str(2))
    if(bytes.length>cap||!dest){vm.ret(0,1);return}
    if(bytes.length)vm.write(dest,bytes)
    vm.ret(bytes.length,0)
  }],
  ['_$ss11_StringGutsV16_foreignCopyUTF84intoSiSgSrys5UInt8VG_tF',vm=>{
    const dest=vm.x(0),cap=Number(BigInt.asIntN(64,vm.reg(1)))
    const bytes=utf8Enc.encode(vm.str(2))
    if(bytes.length>cap||!dest){vm.ret(0,1);return}
    if(bytes.length)vm.write(dest,bytes)
    vm.ret(bytes.length,0)
  }],
  ['_$ss11_StringGutsV16_slowWithCStringyxxSPys4Int8VGKXEKlF',vm=>{
    const fn=vm.x(0),ctx=vm.x(1),out=vm.x(8)
    const s=vm.str(3)
    const raw=utf8Enc.encode(s)
    const buf=vm.alloc(raw.length+1)
    if(raw.length)vm.write(buf,raw)
    vm.put8(buf+raw.length,0)
    const [r0,,,,,,,,err]=vm.call(fn,{0:buf,8:out,20:ctx||0,21:0})
    vm.reg(21,err)
    vm.ret(r0)
  }],
  ['_$ss13_StringObjectV10sharedUTF8SRys5UInt8VGvg',vm=>{
    const raw=utf8Enc.encode(vm.str(0))
    const buf=vm.alloc(Math.max(1,raw.length+1))
    if(raw.length)vm.write(buf,raw)
    vm.put8(buf+raw.length,0)
    vm.ret(buf,raw.length)
  }],
  ['_$ss15_print_unlockedyyx_q_zts16TextOutputStreamR_r0_lF',vm=>{
    const valPtr=vm.x(0),targetPtr=vm.x(1),valMeta=vm.x(2),targetMeta=vm.x(3)
    const valName=valMeta?(vm.typeAt?.(valMeta)?.name||vm.describe(valMeta)):''
    let text=''
    if(valName==='SS'||valName==='String') text=vm.strAt(valPtr)
    else if(valName==='Si'||valName==='Int') text=String(BigInt.asIntN(64,vm.word(valPtr)))
    else if(valName==='Sb'||valName==='Bool') text=vm.byte(valPtr)?'true':'false'
    else if(valName==='Sd'||valName==='Double') text=String(vm.view(valPtr,8).getFloat64(0,true))
    else text=valName||''
    const targetName=targetMeta?(vm.typeAt?.(targetMeta)?.name||vm.describe(targetMeta)):''
    if(targetPtr&&(targetName==='SS'||targetName==='String'||targetName==='DefaultStringInterpolation')) {
      const cur=vm.strAt(targetPtr)
      vm.put(targetPtr,...vm.pair(cur+text))
    }
  }],
  ['_$ss9_typeName_9qualifiedSSypXp_SbtF',vm=>{
    vm.retPair(vm.describe(vm.x(0)))
  }],
  ['_$sSb10FoundationE19_bridgeToObjectiveCSo8NSNumberCyF',vm=>vm.ret(vm.object('NSNumber',(vm.x(0)&1)!==0))],
  ['_$sSi10FoundationE19_bridgeToObjectiveCSo8NSNumberCyF',vm=>vm.ret(vm.object('NSNumber',Number(BigInt.asIntN(64,vm.reg(0)))))],

  // --- Codable: SingleValue containers, KeyedDecodingContainer helpers, RawRepresentable, CodingKey, DecodingError ---
  ['_$ss7DecoderP20singleValueContainers06Singlec8DecodingD0_pyKFTj',vm=>{
    const dec=vm.objects?.get(vm.ptr(vm.x(20)))?.value
    const ref=vm.object('SingleValueDecodingContainer',{input:dec?.input,snake:!!dec?.snake})
    const meta=vm.frameworkType('SingleValueDecodingContainer',0,8)
    writeExistential(vm,vm.x(8),ref,meta,0)
    vm.reg(21,0n)
  }],
  ['_$ss7EncoderP20singleValueContainers06Singlec8EncodingD0_pyFTj',vm=>{
    const enc=vm.objects?.get(vm.ptr(vm.x(20)))?.value
    const ref=vm.object('SingleValueEncodingContainer',{encoder:enc})
    const meta=vm.frameworkType('SingleValueEncodingContainer',0,8)
    writeExistential(vm,vm.x(8),ref,meta,0)
    vm.reg(21,0n)
  }],
  ['_$ss28SingleValueDecodingContainerP9decodeNilSbyFTj',vm=>{
    const c=singleValueObj(vm,vm.x(20))
    vm.ret(c?.input===null||c?.input===undefined?1:0)
  }],
  ['_$ss28SingleValueDecodingContainerP6decodeyS2SmKFTj',vm=>{
    const c=singleValueObj(vm,vm.x(20))
    if(typeof c?.input==='string'){vm.reg(21,0n);vm.retPair(c.input)}
    else vm.decodingError?.()
  }],
  ['_$ss28SingleValueDecodingContainerP6decodeyS2bmKFTj',vm=>{
    const c=singleValueObj(vm,vm.x(20))
    if(typeof c?.input==='boolean'){vm.reg(21,0n);vm.ret(c.input?1:0)}
    else vm.decodingError?.()
  }],
  ['_$ss28SingleValueDecodingContainerP6decodeyS2dmKFTj',vm=>{
    const c=singleValueObj(vm,vm.x(20))
    if(typeof c?.input==='number'){vm.reg(21,0n);vm.double(0,c.input)}
    else vm.decodingError?.()
  }],
  ['_$ss28SingleValueDecodingContainerP6decodeyqd__qd__mKSeRd__lFTj',vm=>{
    const c=singleValueObj(vm,vm.x(20)),meta=vm.x(0),witness=vm.x(2),out=vm.x(8)
    vm.reg(21,0n)
    vm.decode?.(c?.input,meta,witness,out,!!c?.snake)
  }],
  ['_$ss28SingleValueEncodingContainerP9encodeNilyyKFTj',vm=>{
    const c=singleValueObj(vm,vm.x(20))
    if(c?.encoder)c.encoder.value=null
    vm.reg(21,0n)
  }],
  ['_$ss28SingleValueEncodingContainerP6encodeyySSKFTj',vm=>{
    const c=singleValueObj(vm,vm.x(20))
    if(c?.encoder)c.encoder.value=vm.str(0)
    vm.reg(21,0n)
  }],
  ['_$ss28SingleValueEncodingContainerP6encodeyySbKFTj',vm=>{
    const c=singleValueObj(vm,vm.x(20))
    if(c?.encoder)c.encoder.value=(vm.x(0)&1)!==0
    vm.reg(21,0n)
  }],
  ['_$ss28SingleValueEncodingContainerP6encodeyySdKFTj',vm=>{
    const c=singleValueObj(vm,vm.x(20))
    if(c?.encoder)c.encoder.value=vm.double(0)
    vm.reg(21,0n)
  }],
  ['_$ss28SingleValueEncodingContainerP6encodeyys5Int64VKFTj',vm=>{
    const c=singleValueObj(vm,vm.x(20))
    if(c?.encoder)c.encoder.value=Number(BigInt.asIntN(64,vm.reg(0)))
    vm.reg(21,0n)
  }],
  ['_$ss28SingleValueEncodingContainerP6encodeyyqd__KSERd__lFTj',vm=>{
    const c=singleValueObj(vm,vm.x(20))
    if(c?.encoder)c.encoder.value=vm.encodable?.(vm.x(0),vm.x(1),vm.x(3))
    vm.reg(21,0n)
  }],
  ['_$ss22KeyedDecodingContainerV10codingPathSays9CodingKey_pGvg',vm=>vm.ret(vm.emptyArray())],
  ['_$ss22KeyedDecodingContainerV7allKeysSayxGvg',vm=>vm.ret(vm.emptyArray())],
  ['_$sSYsSERzSS8RawValueSYRtzrlE6encode2toys7Encoder_p_tKF',vm=>{
    const encPtr=vm.x(0),meta=vm.x(1),rawWitness=vm.x(3),self=vm.x(20)
    const enc=vm.objects?.get(vm.ptr(encPtr))?.value
    const getter=reqFromTable(vm,rawWitness,'_$sSY8rawValue03RawB0QzvgTq')
    let raw=''
    if(getter) {
      const tmp=vm.alloc(16)
      vm.call(getter,{0:meta,1:rawWitness,8:tmp,20:self,21:0})
      raw=vm.strAt(tmp)
    } else if(self) {
      raw=vm.strAt(self)
    }
    if(enc)enc.value=raw
    vm.reg(21,0n)
  }],
  ['_$sSYsSeRzSS8RawValueSYRtzrlE4fromxs7Decoder_p_tKcfC',vm=>{
    const decPtr=vm.x(0),meta=vm.x(1),rawWitness=vm.x(3),out=vm.x(8)
    const dec=vm.objects?.get(vm.ptr(decPtr))?.value
    if(typeof dec?.input!=='string'){vm.decodingError?.();return}
    const initFn=reqFromTable(vm,rawWitness,'_$sSY8rawValuexSg03RawB0Qz_tcfCTq')
    if(initFn) {
      const rawBuf=vm.alloc(16)
      vm.put(rawBuf,...vm.pair(dec.input))
      const optOut=vm.alloc(Math.max(32,vm.sizeOf(meta)+8))
      vm.call(initFn,{0:rawBuf,1:meta,2:rawWitness,8:optOut,20:meta,21:0})
      vm.copy(out,optOut,vm.sizeOf(meta))
      vm.reg(21,0n)
    } else {
      vm.decode?.(dec.input,meta,0,out,!!dec.snake)
    }
  }],
  ['_$ss9CodingKeyPsE11descriptionSSvg',vm=>vm.retPair(vm.describe(vm.x(0)))],
  ['_$ss9CodingKeyPsE16debugDescriptionSSvg',vm=>vm.retPair(vm.describe(vm.x(0)))],
  ['_$ss13DecodingErrorO7ContextV10codingPath16debugDescription010underlyingB0ADSays9CodingKey_pG_SSs0B0_pSgtcfC',vm=>{
    const msg=vm.str(1),out=vm.x(8)
    if(out)vm.put(out,vm.x(0),...vm.pair(msg),vm.x(3))
  }],
  ['_$ss13DecodingErrorO013dataCorruptedB02in16debugDescriptionABs011SingleValueA9Container_p_SStFZ',vm=>{
    const msg=vm.str(1)
    const err=vm.object('NSError',{domain:'NSCocoaErrorDomain',code:4864,localizedDescription:msg})
    vm.ret(err)
  }],

  // --- Collection, Sequence, Array, Dictionary, ContiguousBytes, Error, Assertions ---
  ['_$sSl5countSivgTj',vm=>{
    const self=vm.x(20),meta=vm.x(0)
    const name=meta?(vm.typeAt?.(meta)?.name||vm.describe(meta)):''
    if(name==='SS'||name==='String'){vm.ret(vm.stringIndices(vm.strAt(self)).chars.length);return}
    if(name==='Ss'||name==='Substring'){vm.ret(vm.stringIndices(readSubstringAt(vm,self)).chars.length);return}
    const arr=self?vm.ptr(self):0
    if(arr&&vm.allocations?.has(arr)){vm.ret(vm.word(arr+16));return}
    vm.ret(0)
  }],
  ['_$sST22_copyToContiguousArrays0cD0Vy7ElementQzGyFTj',vm=>{
    const self=vm.x(20)
    const arr=self?vm.ptr(self):0
    vm.ret(arr&&vm.allocations?.has(arr)?arr:vm.emptyArray())
  }],
  ['_$ss12_ArrayBufferV19_getElementSlowPathyyXlSiFyXl_Ts5',vm=>{
    const idx=Number(BigInt.asIntN(64,vm.reg(0))),storage=vm.x(20)
    const obj=vm.objects?.get(storage)
    if(obj&&Array.isArray(obj.value)){vm.ret(obj.value[idx]??0);return}
    if(storage&&vm.allocations?.has(storage)) {
      const count=Number(vm.word(storage+16))
      if(idx>=0&&idx<count){vm.ret(vm.word(storage+32+idx*8));return}
    }
    vm.ret(0)
  }],
  ['_$ss18_CocoaArrayWrapperV8endIndexSivg',vm=>{
    const obj=vm.objects?.get(vm.x(0))
    vm.ret(Array.isArray(obj?.value)?obj.value.length:0)
  }],
  ['_$ss17_NativeDictionaryV9removeAll8isUniqueySb_tF',vm=>{
    const slot=vm.x(20),table=slot?vm.ptr(slot):0
    if(table&&vm.allocations?.has(table)) {
      vm.put(table+16,0)
      const scale=vm.byte(table+32)
      if(scale<=16) {
        const bytes=Math.ceil((1<<scale)/8)
        vm.zeroBytes(table+56,bytes)
      }
    }
  }],
  ['_$ss19_HasContiguousBytesP09_providesbC6NoCopySbvgTj',vm=>vm.ret(1)],
  ['_$ss19_HasContiguousBytesP010withUnsafeC0yqd__qd__SWKXEKlFTj',vm=>{
    const fn=vm.x(0),ctx=vm.x(1),meta=vm.x(2),self=vm.x(20),out=vm.x(8)
    const [base,len]=readContiguousBytes(vm,self,meta)
    const [r0,,,,,,,,err]=vm.call(fn,{0:base,1:len,8:out,20:ctx||0,21:0})
    vm.reg(21,err)
    vm.ret(r0)
  }],
  ['_$ss5ErrorPsE19_getEmbeddedNSErroryXlSgyF',vm=>vm.ret(0)],
  ['_$ss5ErrorPsE5_codeSivg',vm=>{
    const obj=vm.objects?.get(vm.ptr(vm.x(20)))?.value
    vm.ret(obj?.code??1)
  }],
  ['_$ss5ErrorPsE7_domainSSvg',vm=>{
    const obj=vm.objects?.get(vm.ptr(vm.x(20)))?.value
    vm.retPair(obj?.domain||'SwiftError')
  }],
  ['_$ss5ErrorPsE9_userInfoyXlSgvg',vm=>vm.ret(0)],
  ['_$ss17_assertionFailure__4file4line5flagss5NeverOs12StaticStringV_SSAHSus6UInt32VtF',vm=>{
    const msg=vm.str(3)
    throw new Error('Swift assertionFailure: '+msg)
  }],
  ['_$ss50ELEMENT_TYPE_OF_SET_VIOLATES_HASHABLE_REQUIREMENTSys5NeverOypXpF',()=>{
    throw new Error('Swift Set element violates Hashable requirements')
  }],
  ['_$ss53KEY_TYPE_OF_DICTIONARY_VIOLATES_HASHABLE_REQUIREMENTSys5NeverOypXpF',()=>{
    throw new Error('Swift Dictionary key violates Hashable requirements')
  }],
])
