import { oilRefs } from '../oil-refs.mjs'
import makeMachine from '../wasm/machine.mjs'
import makeOilBridge from '../wasm/ios-oil-bridge.mjs'
import { hex, linkImage } from './image.mjs'

// Never transport an IEEE-754 payload or a tagged address through a JS
// Number. The scratch word helpers live in the pure-Blood Oil bridge.
const oilBridge=makeOilBridge({})
const oilRaw=oilBridge.raw
export const fullWord=(low,high)=>BigInt.asUintN(64,oilRaw.full_word(BigInt(low),BigInt(high)))
export function doubleBits(value) {
  return BigInt.asUintN(64,oilRaw.double_bits(value===undefined?NaN:value))
}

// A handle denotes a JS value in this synchronous entry only. Reentrant
// guest callbacks append their own handles and drop them in finally. Queued
// work captures the actual objects so no stale handle can cross a turn.
export function recordScope(current) {
  const {refs,pin,access}=oilRefs()
  const get=i=>refs[i]
  const host={
    ...access,
    scope_mark:()=>refs.length,scope_release:mark=>{refs.length=mark},
    remove_item:(list,i)=>pin(get(list).splice(i,1)[0]),
    object_entries:i=>pin(Object.entries(get(i)||{})),own_key:(i,k)=>Object.hasOwn(get(i),get(k)),
    pointer_text:p=>pin(hex(p)),bool_ref:pin,is_boolean:i=>typeof get(i)==='boolean',
    is_number:i=>typeof get(i)==='number',
    map_from:i=>pin(new Map(get(i)||[])),
    new_record:access.object,new_array:access.array,clone_record:access.copy,
    get_ref:access.prop,set_ref:access.put,number:(i,k)=>get(i)?.[k]||0,
    truth:(i,k)=>!!get(i)?.[k],present:(i,k)=>get(i)?.[k]!=null,
    set_number:access.put_number,set_signed:access.put_number,
    set_bool:access.put_number,set_text:access.put_number,
    set_property:(i,key,value)=>{get(i)[get(key)]=get(value)},
    remove_field:(i,k)=>{delete get(i)[k]},
    ref_length:access.size,ref_item:(i,k)=>pin(get(i)?.[k]),number_item:(i,k)=>get(i)[k],
    append_number:(i,v)=>get(i).push(v),is_data:i=>get(i) instanceof Uint8Array,
    same_ref:access.same,as_number:i=>get(i)||0,
    new_bytes:n=>pin(new Uint8Array(n)),write_bytes:(i,v,offset)=>get(i).set(get(v),offset),
    text_matches:access.is_text,substring:access.slice,join_text:access.join,
    code_unit:(i,j)=>get(i)?.charCodeAt(j)||0,
    text_index:(i,s,start)=>{
      const str=get(i),at=str.indexOf(s,start)
      return at<0?str.length:at
    },
    replace_literal:(i,s,value)=>pin(get(i).replaceAll(s,value)),
    lowercase:access.lower,uppercase:i=>pin(get(i).toUpperCase()),
    starts_with:access.has_prefix,ends_with:(i,suffix)=>get(i).endsWith(suffix),
    map_keys:i=>pin([...get(i).keys()]),
    map_get:(i,k)=>pin(get(i)?.get(get(k))),
    new_set:()=>pin(new Set()),set_add:(i,v)=>get(i).add(v),
    set_has:(i,v)=>!!get(i)?.has(v),set_delete:(i,v)=>get(i).delete(v),
    is_object:i=>typeof get(i)==='object',numeric_ref:pin,
    join_strings:(i,sep)=>pin(get(i).join(get(sep))),concat_text:access.concat,
    split_text:(i,separator)=>pin(get(i).split(get(separator))),
    utf8_slice:(i,a,b)=>pin(decoder.decode(encoder.encode(get(i)).subarray(a,b))),
    truthy:access.truth,
  }
  // UIKit and Foundation bind one fixed guest. Shared framework modules
  // resolve the guest at call time, including when entering a nested guest.
  if(current) {
    const method=(clear,imp,obj,sel,count,...args)=>{
      const registers={0:obj,1:sel}
      if(clear)registers[21]=0
      for(let i=0;i<count;i++)registers[i+2]=args[i]
      return current().call(imp,registers)[0]
    }
    Object.assign(host,{
      fail:message=>{throw new Error(message)},fail_ref:i=>{throw new Error(get(i))},
      runtime_state:()=>pin(current()),begin_guest:()=>current().begin(),
      reg:i=>current().reg(i),register:(i,v)=>current().reg(i,v),result:n=>current().ret(n),
      load_word:p=>current().word(p),load_ptr:p=>current().ptr(p),
      load_u32:p=>current().u32(p),load_byte:p=>current().byte(p),
      reserve:n=>current().alloc(n),put_word:(p,n)=>current().put(p,n),put_byte:(p,n)=>current().put8(p,n),
      framework_type:name=>current().frameworkType(name),type_name:p=>pin(current().describe(p)),
      address_of:name=>current().symbol(name),new_object:(name,i)=>current().object(name,get(i)),
      record_of:p=>pin(current().objects.get(p)),c_string:p=>pin(current().string(p)),
      info:(kind,i)=>current().info(kind,get(i)),string_at:p=>pin(current().strAt(p)),
      double_reg:i=>pin(current().double(i)),real_bits:i=>doubleBits(get(i)??0),
      double_bits:i=>current().reg('D'+i),real_at:p=>pin(current().view(p,8).getFloat64(0,true)),
      stack_pointer:()=>current().x('SP'),relative:(p,i)=>current().rel(p,i),
      type_size:p=>current().sizeOf(p),put_u32:(p,v)=>current().put32(p,v),
      copy_guest:(p,q,n)=>current().copy(p,q,n),resume_ready:()=>current().resumeReady(),
      return_string:i=>current().ret(...current().pair(get(i))),
      write_string:(p,i)=>current().put(p,...current().pair(get(i))),
      return_data:i=>current().ret(...current().dataPair(get(i))),
      write_word:(p,lo,hi)=>current().put(p,fullWord(lo,hi)),
      write_register:(i,lo,hi)=>current().reg(i,fullWord(lo,hi)),
      call_guest:method.bind(null,true),call_method:method.bind(null,false),
    })
  }
  function invoke(fn,args,unbox=false,box=false) {
    const mark=refs.length
    try {
      const result=fn(...(box?args.map(a=>a==null||typeof a==='object'?pin(a):a):args))
      return unbox?get(result):result
    } finally {refs.length=mark}
  }
  return {refs,pin,get,host,invoke}
}

// The Unicorn provider exposes scalar getters and a private Wasm heap.
// Use one aligned CPU transfer slot for reads, strings and heap scans.
// Return a failing offset so each caller can preserve its own diagnostics.
export function readGuest(guest,address,length,bytes,words,offset=0,direct=false) {
  const ro=guest.immutableSlice?.(address,length)
  if(ro) {
    bytes.set(ro,offset)
    return -1
  }
  const {uc,handle,scratch,scratchBytes}=guest,get=uc.getValue
  if(direct) {
    const hp=guest.hostPtr?.(address,length)
    if(hp) {
      let i=0
      if(((hp|offset)&3)===0)for(;i+4<=length;i+=4)words[(offset+i)>>>2]=get(hp+i,'i32')
      for(;i<length;i++)bytes[offset+i]=get(hp+i,'i8')
      return -1
    }
  }
  for(let start=0;start<length;start+=scratchBytes) {
    const n=Math.min(scratchBytes,length-start),out=offset+start
    if(uc._uc_mem_read(handle,BigInt(address+start),scratch,BigInt(n)))return start
    let i=0
    if((out&3)===0)for(;i+4<=n;i+=4)words[(out+i)>>>2]=get(scratch+i,'i32')
    for(;i<n;i++)bytes[out+i]=get(scratch+i,'i8')
  }
  return -1
}

export const zeroBuffer=new Uint8Array(512*1024)
const decoder=new TextDecoder()
// One scheduler per Unicorn engine. The host provides emulator I/O,
// framework dispatch, the monotonic clock and optional trace observers.
export function arm64Machine(guest,io) {
  const micros=()=>Math.floor(performance.now()*1000)
  // Each synchronous operation returns one full-width register. Deliver its
  // second scalar in a machine-owned slot after any nested calls finish.
  let scanner,intervals,pendingError=null
  const machine=makeMachine({
    // Only addresses relative to the mapped data page cross this bridge.
    // Each complete row is copied before any further guest work can run.
    cache_read:off=>io.word(off),
    cache_write:(off,first,n)=>io.write(off,cells,first,n),
    cache_byte:(off,v)=>io.putByte(off,v),
    cache_flag:off=>io.byte(off),
    cache_clear:(off,n)=>io.clear(off,n),
    cache_bucket:(index,owner)=>io.bucket(index,owner),
    jit_burst:(slot,slice)=>io.burst(cells,slot,slice),
    jit_compile:pc=>io.compile(pc),
    jit_step:slot=>io.step(cells,slot),
    jit_halt:slot=>io.halt(cells[slot]),
    stub_reg:i=>guest.reg(i),stub_double:i=>guest.reg('D'+i),
    stub_word:p=>guest.word(p),stub_u32:p=>guest.u32(p),stub_byte:p=>guest.byte(p),
    stub_field:key=>guest[key]??0,stub_present:key=>!!guest[key],
    stub_named:(table,p,name)=>guest[table]?.get(p)?.name===name,
    stub_symbol:(p,name)=>guest.names.get(p)===name,
    stub_metadata:key=>guest.metadata?.get(key)??0,
    stub_description:(p,name,prefix)=>{
      const desc=guest.describe?.(p)
      return prefix?!!desc?.startsWith(name):desc===name
    },
    stub_size:p=>guest.sizeOf?.(p)??0,stub_optional:p=>!!guest.optionalStorage?.(p),
    stub_type_field:(p,key)=>!!guest.typesByAddress?.get(p)?.[key],
    stub_type_prefix:(p,prefix)=>!!guest.typesByAddress?.get(p)?.typeref?.key?.startsWith(prefix),
    stub_choice_zero:(p,tag)=>guest.typesByAddress?.get(p)?.typeref?.payloadChoices?.get(tag)===0,
    stub_readers:()=>!!guest.readerSpecializations?.size,
    stub_state_field:(id,key)=>guest.states?.get(id)?.[key]??0,
    stub_observed:p=>!!guest.building?.observed?.has(p),
    stub_heap_used:()=>guest.arena.heap.used(),
    stub_try_alloc:n=>{try{return guest.alloc(n)}catch{return 0}},
    arena_acquire:p=>guest.arena.heap.acquired(p),
    arena_publish:p=>guest.arena.heap.publish(p),
    arena_unique:p=>guest.arena.heap.unique(p),
    arena_count:()=>guest.arena.heap.fresh_count(),
    arena_clear:()=>guest.arena.heap.clear_ownership(),
    scan_error:message=>{throw new Error(message)},
    instruction_at:offset=>scanner.view.getUint32(offset,true),
    emit_interval:(start,end)=>intervals.set(start,end),
    send_pages:first=>scanner.oil.words.set(cells.subarray(first,first+65536),64),
    scan_chunk:(branch,start,n,dest)=>{
      const {oil,code}=scanner,{words}=oil
      if(!branch&&!start)words[3]=words[4]=0n
      oil.bytes.set(code.subarray(start,start+n),data)
      words[2]=BigInt(n>>>2)
      words[branch?3:6]=BigInt(start>>>2)
      oil.run(branch?4n:3n)
      const count=Number(words[5]),first=branch?65600:64
      if(count)cells.set(words.subarray(first,first+count*(branch?1:2)),dest)
      return count
    },
    clock_us:micros,
    map_pages:(p,n,flags)=>guest.mapZero(p,n,flags),
    map_image:(p,n)=>guest.mapImage(p,n),
    image_range:(lo,hi,immutable,code)=>io?.imageRange(lo,hi,immutable,code),
    map_trampolines:(p,n)=>io.mapTrampolines(p,n),
    patch_split:(off,slot,forward,back)=>io.patchSplit(off,slot,forward,back),
    protect_pages:(p,n,flags)=>guest.cpu.mem_protect(p,n,flags),
    segment_field:(i,key)=>guest.image.segments[i][key],
    segment_named:(i,name)=>guest.image.segments[i].name===name,
    scan_window:(p,n)=>{
      const arena=guest.arena
      try {
        const failed=readGuest(guest,p,n,arena.pointerBytes,arena.pointerWords)
        if(failed>=0)throw new Error('Could not scan guest memory at '+hex(p+failed))
      } catch(error) {
        arena.pointerBytes.fill(0,0,n)
        throw error
      }
      arena.scan(n)
    },
    fetch_text:(p,start,n)=>{
      loaded=start+n
      if(readGuest(guest,p,n,chars,words,start,true)>=0)throw new Error('Invalid guest read at '+hex(p)+' length '+n)
    },
    transfer_chunk:(dest,src,length)=>{
      const {uc,handle,scratch}=guest,n=BigInt(length)
      if(uc._uc_mem_read(handle,BigInt(src),scratch,n))throw new Error('Invalid guest read for byte copy')
      if(uc._uc_mem_write(handle,BigInt(dest),scratch,n))throw new Error('Invalid guest write for byte copy')
    },
    emulate:(pcSlot,stopSlot)=>{
      guest.fault=null
      cells[statusSlot]=BigInt(guest.uc._uc_emu_start(guest.handle,cells[pcSlot],cells[stopSlot],0n,0))
      return guest.readPcAndLink(cells,linkSlot)
    },
    call_site:readLink=>{
      cells[timeSlot]=BigInt(micros())
      if(readLink)cells[linkSlot]=guest.reg(30)
      return cells[linkSlot]
    },
    stop_cpu:()=>guest.cpu.emu_stop(),
    trace_block:(address,size)=>{
      try { guest.options.block?.(address,size) }
      catch(err) { pendingError=err; cells[6]=99n; guest.cpu.emu_stop() }
    },
    framework:(pc,hostHooks)=>{
      try {
        guest.fault=null
        const name=guest.names.get(pc)
        if(guest.options.trace)guest.options.trace({name,from:hex(cells[linkSlot]),depth:guest.depth},guest)
        if(hostHooks) {
          const pre=guest.beforeStubDispatch?.(pc)
          guest.dispatch(name)
          guest.cacheStubResult?.(pc,pre)
        } else guest.dispatch(name)
        const tracing=!!guest.options.block
        if(tracing)guest.ensureBlockHook?.()
        cells[observerSlot]=tracing?1n:0n
      } catch(err) {
        pendingError=err
        cells[6]=99n
      }
    },
  },{reentrant:false,recoverOnThrow:false})
  const rawExecute=machine.execute
  machine.execute=(address,trace,direct)=>{
    const status=rawExecute(address,trace,direct)
    if(status===99&&pendingError!==null) {
      const err=pendingError
      pendingError=null
      throw err
    }
    return status
  }
  const {cells}=machine
  const statusSlot=machine.status_slot(),timeSlot=machine.time_slot(),observerSlot=machine.observer_slot(),linkSlot=machine.link_slot()
  const offset=machine.string_offset(),chars=machine.bytes.subarray(offset,offset+machine.string_capacity())
  const words=new Int32Array(chars.buffer,chars.byteOffset,chars.length/4)
  let loaded=0
  machine.guestString=p=>{
    if(!Number.isSafeInteger(p)||p<0)throw new Error('Invalid guest read at '+hex(p))
    try {
      const n=machine.read_string(p)
      if(n===chars.length)throw new Error('Unterminated guest string')
      return decoder.decode(chars.subarray(0,n))
    } finally {chars.fill(0,0,loaded);loaded=0}
  }
  machine.translations=(branches=false)=>{
    intervals=new Map()
    try {machine.emit_translations(branches);return intervals}
    finally {intervals=undefined}
  }
  machine.indexCode=(oil,code,address,stops,standalone=false,needBranches=true)=>{
    scanner={oil,code,view:new DataView(code.buffer,code.byteOffset,code.byteLength)}
    try {
      machine.index_text(address)
      if(stops)for(const [pc,end] of stops)machine.insert_split((pc-address)/4,(end-address)/4)
      if(standalone)intervals=new Map()
      machine.scan_text(code.length,!!stops,standalone,needBranches)
      return intervals
    } finally {scanner=intervals=undefined}
  }
  return machine
}

const workspace = 131072
const data = 1048576
const encoder = new TextEncoder()
const errors = [
  '', 'pointer outside its page', 'invalid import ordinal', 'overlapping chained pointer',
  'too many pages or imports', 'too many pointers', 'too many Swift fields', 'invalid Swift field layout',
  'oversized ARM64 text chunk',
]

// One Oil instance per browser worker. Batch whole chains and TypeLayout
// vectors. Crossing the JS/Wasm boundary per pointer costs more than the work.
export class Oil {
  constructor(instance) {
    this.api=instance.exports
    this.words=new BigUint64Array(this.api.memory.buffer,workspace)
    this.bytes=new Uint8Array(this.api.memory.buffer,workspace)
    this.text=new Uint8Array(this.api.memory.buffer,0,65536)
    this.operations={link:0,layout:0,hash:0}
  }
  run(op) {
    this.words[0]=op
    this.api.main()
    const status=Number(this.words[1])
    if(status)throw new Error('Oil runtime rejected '+(errors[status]||'an invalid operation'))
  }
  link(image,pages,imports,resolve) {
    return linkImage(this,image,pages,imports,resolve)
  }
  layout(records,isClass) {
    if(records.length>4096)throw new Error('Too many Swift fields')
    const words=this.words
    words[2]=BigInt(records.length)
    words[3]=isClass?16n:0n
    words[4]=isClass?8n:1n
    records.forEach(({size,mask},i)=>{words[64+i*2]=BigInt(size);words[65+i*2]=BigInt(mask)})
    this.run(2n)
    this.operations.layout++
    return {size:Number(words[3]),alignment:Number(words[4]),offsets:records.map((_,i)=>Number(words[64+i*2]))}
  }
  // Keep standalone inspection separate from the live guest's CPU index.
  #analysis
  translationStops(code,address) {
    return (this.#analysis??=arm64Machine()).indexCode(this,code,address,undefined,true)
  }
  indexTranslations(machine,code,address,stops,needBranches=true) {
    machine.indexCode(this,code,address,stops,false,needBranches)
  }
  translationBranches(code,address,stops) {
    const machine=this.#analysis??=arm64Machine()
    machine.indexCode(this,code,address,stops)
    return machine.translations(true)
  }
  hash(seed,s) {
    const data=encoder.encode(String(s))
    // bytes handles refer to the first 64 KiB of the Oil module.
    let result=BigInt(seed)
    for(let i=0;i<data.length || i===0;i+=65536) {
      const part=data.subarray(i,i+65536)
      this.text.set(part)
      result=this.api.guest_hash(result,BigInt(part.length)<<32n)
      if(i+65536<data.length) result^=0xcbf29ce484222325n
    }
    this.operations.hash++
    return BigInt.asUintN(64,result)
  }
}
export async function loadOil(bytes) {
  const result=await WebAssembly.instantiate(bytes)
  return new Oil(result.instance || result)
}
