import { recordScope, doubleBits } from './oil.mjs'
import { hex } from './image.mjs'
// A worker runs one guest call at a time. Re-entrant callbacks can switch
// guests, so the current guest lives on the call stack, never in Wasm state.
import makeSwift from '../wasm/swift.mjs'

const {host,refs,pin,get}=recordScope(()=>active)
// Swift.Any and JSON preserve explicit NSNull independently of an absent field.
const pinExact=value=>value===null?refs.push(null)-1:pin(value)
let active,scope
export function swiftCall(context,action,...args) {
  const previous=active,prior=scope,mark=refs.length
  active=context.guest??context
  scope=context
  try {return action(...args)}
  finally {active=previous;scope=prior;if(refs.length!==mark)refs.length=mark}
}
export function swiftValue(context,action,...args) {
  return swiftCall(context,()=>get(action(...args)))
}
const boxedItem=i=>scope.entries?scope.entries[i][1]:Array.isArray(scope.value)?scope.value[i]:scope.value
export function dictionaryMember(type) {
  const start=swift.dictionary_prefix(type)
  if(start)return start===1?'SS':type.slice(start,-1)
}

class TypeRecord {
  #guest; #meta; #tag = 0; #typeref; #inlineAppearances; #inlineTail; #paddedView
  constructor(guest, meta = 0) { this.#guest = guest; this.#meta = meta }
  get meta() { return this.#meta }
  set meta(v) { this.#meta = v }
  get enumTag() { return this.#tag }
  set enumTag(v) { this.#tag = v; if (v && this.#meta) this.#guest.markTaggedEnum?.(this.#meta) }
  get typeref() { return this.#typeref }
  set typeref(v) { this.#typeref = v; if (this.#meta) this.#guest.clearMetaSafe?.(this.#meta) }
  get inlineAppearances() { return this.#inlineAppearances }
  set inlineAppearances(v) { this.#inlineAppearances = v; if (v && this.#meta) this.#guest.poisonMetaSafe?.(this.#meta) }
  get inlineTail() { return this.#inlineTail }
  set inlineTail(v) { this.#inlineTail = v; if (v && this.#meta) this.#guest.poisonMetaSafe?.(this.#meta) }
  get paddedView() { return this.#paddedView }
  set paddedView(v) { this.#paddedView = v; if (v && this.#meta) this.#guest.poisonMetaSafe?.(this.#meta) }
}

export const swift=makeSwift({
  ...host,
  call_state:()=>pin(scope),
  bind_swift_globals:()=>{
    const guest=active,pending=[]
    for(const [name,addr] of guest.symbols) {
      if(name.charCodeAt(1)===36) {
        const kind=swift.initial_binding(name,addr)
        if(kind)pending.push([name,addr,kind])
      }
    }
    for(const [symbol,addr,kind] of pending) {
      const name=short(symbol)
      scope.key=scope.name=name
      swift.native_type(name,addr,kind)
    }
  },
  nominal_name:i=>pin(short(get(i))),scalar_name:i=>pin(swift.wrapper_scalar(get(i)??'')),
  latin_text:(from,to)=>pin(String.fromCharCode(...swift.bytes.subarray(from,to))),
  resolve_descriptor:i=>active.resolveType(get(i)),
  call_accessor:p=>active.call(p,{0:0})[0],
  framework_ref:(i,encoded)=>active.frameworkType(get(i),0,encoded?encoded-1:undefined),
  record_register:(obj,k,r)=>{get(obj)[k]=active.reg(r)},
  // Foundation object identities and dictionary bridging.
  boxed_name:i=>active.object('NSString',scope.entries[i][0]),
  boxed_item:i=>pin(boxedItem(i)),
  boxed_any:(i,p)=>active.bridgeAny(p,boxedItem(i)),
  nested_map:i=>active.bridgeDictionary(scope.entries[i][1],scope.nested,scope.nestedKey),
  is_view:i=>ArrayBuffer.isView(get(i)),
  date_bits:i=>doubleBits(get(i).getTime()),
  date_from_bits:i=>pin(new Date(Math.round(reals[i]))),
  scalar_from_bits:i=>pin(reals[i]),signed_ref:pin,
  boxed_object:name=>active.object(name,scope.value),
  object_value:p=>pinExact(active.objects.get(p)?.value),
  pair_at:(slot,i)=>swift.cells.set(active.pair(get(i)),slot),
  data_at:p=>pin(active.data(active.word(p),active.word(p+8))),
  nested_collection:(p,i)=>pin(active.collection(p,get(i))),
  element_code:i=>elementKind(get(i)),
  null_object:()=>pin(Object.create(null)),
  read_member:p=>pinExact(scope.read(p)),
  encoded_member:(p,meta,witness)=>pinExact(active.encodable(p,meta,witness)),
  // A scalar array is a single bounded guest transfer. Swift strings may
  // refer back to guest storage, so decode each pair through Foundation.
  scalar_array:(kind,p,count,size)=>{
    const bytes=active.read(p,size),out=scope.output
    out.length=count
    if(kind===1) {
      const words=new BigUint64Array(bytes.buffer,bytes.byteOffset,count*2)
      for(let i=0;i<count;i++)out[i]=active.swiftString(words[2*i],words[2*i+1])
    } else if(kind===2) {
      const words=new BigInt64Array(bytes.buffer,bytes.byteOffset,count)
      for(let i=0;i<count;i++)out[i]=Number(words[i])
    } else if(kind===3) {
      for(let i=0;i<count;i++)out[i]=!!bytes[i]
    } else {
      const values=kind===4?new Float64Array(bytes.buffer,bytes.byteOffset,count):bytes
      for(let i=0;i<count;i++)out[i]=values[i]
    }
  },
  target_kind:i=>swift.cast_target(get(i)),
  bridge_fields:(i,name)=>active.bridgeDictionary(get(i),dictionaryMember(get(name)),swift.dictionary_key(get(name))),
  class_name:meta=>pin(active.objName(meta)),
  constant_string:meta=>active.dictionaryKeyType(meta)==='NSString',
  call_raw_getter:pc=>active.call(pc,{0:active.reg(0),1:active.reg(1),8:active.reg(8),20:active.reg(20),21:0}),
  character_kind:meta=>swift.character_sequence(active.typesByAddress.get(meta)?.typeref?.key??active.describe(meta)),
  sequence_element:p=>(scope.elements??=[]).push(active.strAt(p)),
  string_result:()=>active.ret(...active.pair(scope.elements?.join('')||'')),

  // Keyed Codable values, encoding and nested containers.
  codec_tag:(type,key,encode)=>encode?
    swift.encoding_kind(get(type).name??'',get(type).key??'',get(type).typeref?.key??''):
    swift.decoding_kind(get(type).name??'',get(key).key??''),
  decoded_integer:()=>BigInt.asUintN(64,BigInt(scope.value)),decoded_byte:()=>+scope.value&255,
  decoded_float:()=>doubleBits(Number(scope.value)),
  dictionary_start:i=>swift.dictionary_prefix(get(i)??''),
  exact_item:(i,j)=>pinExact(get(i)[j]),
  coder_input:()=>pinExact(scope.value),
  coder_type:name=>active.frameworkType(name,0,8),
  call_codec:(pc,box,meta,table,p,encoder)=>active.call(pc,encoder?
    {0:box,1:meta,2:table,20:p,21:0}:{0:box,1:meta,2:table,8:p,20:meta,21:0})[8],
  return_string:()=>active.ret(...active.pair(scope.value)),
  return_double:()=>active.double(0,scope.value??0),
  register_string:()=>pin(active.str()),
  read_payload:(meta,table,out)=>active.decode(scope.value,meta,table,out,scope.container.snake),
  decoding_error:()=>active.decodingError(),

  // Array and dictionary decoding.
  decoded_hash:i=>active.hash(0,scope.entries[i][0]),
  decoded_name:(i,p)=>active.put(p,...active.pair(scope.entries[i][0])),
  decoded_scalars:(kind,p)=>{
    const {value}=scope
    const payload=kind===2?new BigInt64Array(value.length):kind===3?new Uint8Array(value):new Float64Array(value)
    if(kind===2)for(let i=0;i<value.length;i++)payload[i]=BigInt(Number(value[i]))
    active.write(p,new Uint8Array(payload.buffer))
  },
  decoded_item:(i,dictionary,meta,table,p)=>{
    active.decode(dictionary?scope.entries[i][1]:scope.value[i],meta,table,p,scope.snake)
    return !dictionary||!active.reg(21)
  },

  // Register words, collection ownership and value witnesses.
  take_value:(p,q,n)=>active.copy(p,q,n,true),
  observe_transfer:(meta,source,target,take)=>active.observeCopy?.(meta,source,target,take,active.typesByAddress.get(meta)),
  storage_optional_tag:meta=>active.optionalStorage?.(meta)??false,
  resilient_width:(meta,size)=>{
    const info=active.typesByAddress.get(meta)
    const w=info?.typeref?(info.copyWidth??=swift.witness_copy_size(size,info.typeref.key)):size
    if(w>64&&w<=2048&&!active.splitLayout&&active.page?.type!=='Picker') {
      const ref=info?.typeref
      const obs=info&&(info.inlineAppearances||info.inlineTail||info.paddedView||info.name==='Label'||
        (ref&&(ref.leadingChild||ref.pickerTag||ref.leadingChild===undefined)))
      if(!obs)active.markMetaSafe?.(meta,w)
    }
    return w
  },
  meta_stub_safe:(meta,width,poison)=>poison?active.poisonMetaSafe?.(meta):active.markMetaSafe?.(meta,width),

  // Resilient metadata and initializers.
  new_type_record:meta=>pin(new TypeRecord(active,meta)),
  mark_tagged_enum:meta=>active.markTaggedEnum?.(meta),
  offset_vector:(start,n)=>pin(Array.from(swift.cells.subarray(start,start+n),Number)),
  write_offsets:(p,i,object)=>object?active.put(p,...get(i)):active.put32(p,...get(i)),
  async_entry:(name,addr,frame)=>active.put32(addr,active.symbol(name.slice(0,-2))-addr,frame),
  lookup_ref:(p,n)=>active.lookup(p,n),
  opaque_descriptor:p=>active.symbol('opaque.witness.'+hex(p)),
  reflected_style:meta=>swift.mirror_style(active.describe(meta)),
  call_getter:getter=>active.call(getter,{0:active.reg(0),8:active.reg(8),21:0}),
  call_equatable:(fn,a,b,meta)=>active.call(fn,{0:a,1:b,2:meta,3:active.reg(3),20:meta})[0],
  duration_seconds:()=>{
    const value=BigInt(Math.round(active.double(0)*1e18))
    active.ret(BigInt.asUintN(64,value),value>>64n)
  },
  inspect_singleton:i=>active.options.type?.(get(i),active),
  complete_singleton:(completion,meta)=>active.call(completion,{0:meta,1:0,2:0,3:0}),
  trigger_payload:(p,type,tag)=>active.payload?.(p,type,tag),
  run_initializer:fn=>active.call(fn,{0:active.reg(2)}),

  // Host entropy, monotonic clock and task state.
  random_bytes:(p,n)=>{active.noteBodyDynamic?.(true);active.write(p,crypto.getRandomValues(new Uint8Array(n)))},
  clock_nanos:()=>{active.noteBodyDynamic?.(true);return Math.round(performance.now()*1e6)},
  milliseconds:nanos=>pin(nanos/1e6),
  run_task:i=>active.runTask(get(i)),
  task_scheduled:address=>active.info('task.scheduled',{address:hex(address)}),
  literal_matches:(p,n,scalar)=>(scalar?String.fromCodePoint(p):active.string(p,n))===scope.text,
  enter_task:(address,result,context,frame)=>active.call(address,{0:result,8:result,20:context,21:0,22:frame}),

  // Type references, witness tables and conformances.
  store_cstring:i=>active.cstring(get(i)),
  argument_width:i=>1+(sizeOfName(scope.parts[i]?.name)??-1),

  // Guest memory access, Data storage and Optional representations.
  mapped_bytes:(p,n)=>active.mappedBytes(p,n),
  copy_bytes:(p,q,n)=>active.copyBytes(p,q,n),
  read_buffer:(offset,p,n)=>swift.bytes.set(active.read(p,n),offset),
  read_type_bytes:(offset,p,limit)=>active.readTypeBytes(swift.bytes,offset,p,limit),
  write_buffer:(p,offset,n)=>{
    try {active.write(p,swift.bytes.subarray(offset,offset+n))}
    finally {swift.bytes.fill(0,offset,offset+n)}
  },
  clear_value:(p,n)=>active.write(p,new Uint8Array(n)),
  spare_name:(i,cls)=>swift.spare_kind(get(i)||'',cls),
  set_nil_tag:(witness,address,type)=>active.call(witness,{0:address,1:1,2:1,3:type}),
  has_tag:(witness,address,type)=>!!(active.call(witness,{0:address,1:1,2:type})[0]&1n),

  // Task groups and scheduler readiness.
  execute_waiter:(i,address,error,width,grouped)=>{
    const waiter=get(i)
    active.executeTask(waiter.task,()=>{
      if(width)active.copy(waiter.out,waiter.dependency.result,width)
      active.call(address,{0:waiter.out??0,20:error,21:0,...(grouped?null:scope.registers),22:waiter.frame})
    })
  },
})

const reals=new Float64Array(swift.cells.buffer,swift.cells.byteOffset,swift.cells.length)
const faults=['','Random buffer exceeds guest limit','Too many static string cases',
  'Array exceeds guest limit','Array exceeds capacity','Array copy exceeds guest limit',
  'Invalid Swift continuation','Unknown async let','Unknown async task']

// A Swift symbol can have a more specific implementation in a higher
// framework (notably __Block_copy). Promote only a resolved Swift operation,
// after that guest's normal dispatch chain has declined it. A dynamic view
// operation that declined this particular value must keep its own entry.
function fastKeyedDecode(vm, op) {
  const container = vm.ptr(vm.x(20))
  const record = vm.objects.get(container)?.value
  if (!record) throw new Error('Invalid keyed coding container')
  const source = vm.x((op >> 4) & 3)
  const key = record.stringKey ? vm.strAt(source)
    : record.keys[record.keys.length === 1 ? 0 : vm.byte(source)]
  const input = record.input
  const kind = op & 7
  const hasKey = key !== undefined && Object.hasOwn(input, key)
  if (kind === 7) {
    vm.ret(hasKey ? 1 : 0)
    return
  }
  const value = hasKey ? input[key] : undefined
  const absent = value === undefined || value === null
  const optional = (op & 8) !== 0
  if (absent && !optional) { vm.decodingError(); return }
  if (kind === 1) {
    if (absent) vm.ret(0n, 0n)
    else if (typeof value === 'string') vm.retPair(value)
    else vm.decodingError()
    return
  }
  if (kind === 2) {
    vm.ret(absent ? 2 : (value ? 1 : 0))
    return
  }
  if (kind === 3) {
    if (absent) vm.ret(0, 1)
    else if (typeof value === 'number' && Number.isInteger(value)) vm.ret(BigInt.asUintN(64, BigInt(value)), 0)
    else vm.decodingError()
    return
  }
  if (kind === 4) {
    vm.double(0, absent ? 0 : Number(value))
    vm.ret(absent ? 1 : 0)
    return
  }
  if (kind === 6) {
    vm.decodingContainer(value, !!record.snake, vm.x(0))
    return
  }
  const meta = vm.x(0), out = vm.x(8)
  if (optional) {
    const type = vm.typeAt(meta)
    if (type && type.kind === 17 && (type.flags & 128) === 0) {
      const size = vm.sizeOf(meta)
      const witness = vm.ptr(meta - 8)
      const extra = vm.u32(witness + 84)
      if (extra === 0) {
        vm.put8(out + size, absent ? 1 : 0)
        if (absent) {
          vm.write(out, vm.clearBuffer && size <= vm.clearBuffer.length ? vm.clearBuffer.subarray(0, size) : new Uint8Array(size))
          return
        }
      } else if (absent) {
        const store = vm.ptr(witness + 56)
        if (store && !vm.names.has(store)) {
          vm.write(out, vm.clearBuffer && size <= vm.clearBuffer.length ? vm.clearBuffer.subarray(0, size) : new Uint8Array(size))
          vm.call(store, { 0: out, 1: 1, 2: 1, 3: meta })
          return
        }
      }
    }
  }
  if (absent) {
    const size = vm.sizeOf(meta)
    vm.write(out, vm.clearBuffer && size <= vm.clearBuffer.length ? vm.clearBuffer.subarray(0, size) : new Uint8Array(size))
    return
  }
  vm.decode(value, meta, vm.x(4), out, !!record.snake)
}

function fastStorageField(vm, offset) {
  vm.ret(vm.word(vm.x(20) + offset))
}

function fastMangledLookup(vm, shift) {
  const p = vm.x(shift), n = vm.x(shift + 1)
  const sec = vm.staticTypeNames
  if (sec && p >= sec.start && p + n <= sec.end && !vm.options.mangled) {
    const cache = vm._mangledMetaCache ??= new Map()
    const key = p < 0x1000000000 && n < 65536 ? p * 65536 + n : `${p}:${n}`
    let meta = cache.get(key)
    if (meta === undefined) {
      meta = vm.lookup(p, n)
      if (meta && cache.size < 16384) cache.set(key, meta)
    }
    vm.ret(meta, 0)
    return
  }
  vm.ret(vm.lookup(p, n), 0)
}

const operations=[
  invokeIntrinsic,
  (vm,key)=>vm.ret(vm.frameworkType(key),0),
  ()=>{},
  (vm,index)=>{if(vm.freshCollections.size)vm.freshCollections.retain(vm.reg(index))},
  (vm,op)=>invokeIntrinsic(vm,op,{guest:vm,text:vm.str(1)}),
  (vm,op)=>invokeIntrinsic(vm,op,{guest:vm}),
]
export function applyIntrinsic(vm,name) {
  const cache=vm.swiftOperations??=new Map()
  let entry=cache.get(name)
  if(entry===undefined) {
    const encoded=swift.bind_intrinsic(name),kind=encoded>>>16,op=encoded&65535
    if(!encoded)entry=null
    else if(kind===5&&op>=256&&op<384&&!(op&64))entry={invoke:fastKeyedDecode,op:op-256}
    else if(kind===5&&(op===396||op===397||op===398))entry={invoke:fastStorageField,op:op===396?16:op===397?32:40}
    else if(kind===0&&(op===147||op===148))entry={invoke:fastMangledLookup,op:op===148?1:0}
    else entry={invoke:operations[kind],op:kind===1?short(name):op}
    cache.set(name,entry)
  }
  if(!entry)return false
  if(vm.viewOperations?.get(name)===null)vm.viewOperations.set(name,entry)
  entry.invoke(vm,entry.op)
  return true
}

function invokeIntrinsic(vm,op,context=vm) {
  const failure=swiftCall(context,swift.apply_intrinsic,op)
  if(failure)throw new Error(faults[failure]+(failure===8?' '+hex(vm.x(1)):''))
}

// Cache only known SDK and Swift builtin spellings. Guest-specific
// metadata and dynamic types remain scoped to the guest.
const widths=new Map()
const elements=new Map()
export function elementKind(type) {
  let kind=elements.get(type)
  if(kind===undefined) {
    kind=swift.element_kind(type)
    // Unknown types and generic containers can carry guest-defined names.
    if(kind!==0&&kind!==8)elements.set(type,kind)
  }
  return kind
}
export function sizeOfName(name) {
  if(!name)return
  if(widths.has(name))return widths.get(name)
  const size=swift.value_bytes(name)
  if(size) {
    widths.set(name,size-1)
    return size-1
  }
}

export function short(symbol) {
  const range=swift.nominal_range(symbol)
  const start=range>>>16
  return symbol.slice(start,start+(range&65535))
}
