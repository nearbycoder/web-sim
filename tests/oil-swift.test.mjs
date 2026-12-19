import test from 'node:test'
import assert from 'node:assert/strict'
import makeArena from '../runtime/wasm/arena.mjs'
import { GuestArena } from '../runtime/ios/arena.mjs'
import { applyIntrinsic, short, sizeOfName, swift, swiftCall } from '../runtime/ios/swift-wasm.mjs'

test('Oil decodes builtin witnesses, zero-length substitutions and tuple label boundaries',()=>{
  assert.equal(short('_$s7SwiftUI9LazyStateVMa'),'LazyState')
  assert.equal(short('_$s10Foundation15AttributeScopesO0A10AttributesV04LinkB0ON'),'')
  assert.equal(short('_$sSS8UTF8ViewVN'),'SS8UTF8ViewV')
  assert.equal(short('_$sBi128_WV'),'Bi128_')
  assert.equal(sizeOfName('Circle'),0)
  assert.equal(sizeOfName('LinearGradient'),40)
  assert.equal(sizeOfName('ResilientUnknown'),undefined)
  assert.equal(swift.tuple_fields('SS7item_id_Say[Row]G4rowsSbt',1),3)
  assert.deepEqual(Array.from(swift.cells.subarray(8,13),Number),[0,2,0,3,7])
  assert.deepEqual(Array.from(swift.cells.subarray(13,16),Number),[11,9,0])
  assert.equal(swift.tuple_fields('SS_SeGSt',0),0)
  assert.equal(swift.tuple_fields('SS999999_id_Sbt',0),0)
  assert.equal(swift.tuple_fields('SS_'+'Sb'.repeat(64)+'t',0),0)
  assert.equal(swift.tuple_fields('SS_'+'Sb'.repeat(63)+'t',0),64)
  assert.equal(swift.tuple_fields('[View]_AAt',1),2)
})

test('Oil native dictionary probing wraps, preserves sparse storage and rejects impossible sizes',()=>{
  const bytes=new Uint8Array(8192),data=new DataView(bytes.buffer)
  let start=64
  const memory={
    byte:p=>bytes[p],ptr:p=>Number(data.getBigUint64(p,true)),
    put8:(p,v)=>{bytes[p]=v},put:(p,v)=>data.setBigUint64(p,BigInt(v),true),
    alloc:n=>{const ptr=start;start+=n;return ptr},
  }
  const dict=swiftCall(memory,swift.make_dictionary,123,5,40,32)
  assert.equal(memory.ptr(dict),123)
  assert.equal(memory.ptr(dict+56)-memory.ptr(dict+48),8*40)
  assert.equal(swiftCall(memory,swift.dictionary_slots,dict),8)
  for(const slot of [7,0,1,2])assert.equal(swiftCall(memory,swift.claim_bucket,dict,7,0xffffffffffffffffn),slot)
  const ctx={guest:memory,output:{},keyType:'SS',read:p=>(p-memory.ptr(dict+56))/32}
  memory.strAt=p=>String((p-memory.ptr(dict+48))/40)
  assert.ok(swiftCall(ctx,swift.visit_dictionary,dict,40,32))
  assert.deepEqual(ctx.output,{0:0,1:1,2:2,7:7})
  assert.equal(swiftCall(memory,swift.table_search,dict+64,7,2,2),6)
  memory.put8(dict+64,255)
  assert.equal(swiftCall(memory,swift.claim_bucket,dict,7,63),8)
  memory.put(dict+16,9)
  assert.equal(swiftCall(memory,swift.dictionary_slots,dict),0)
  memory.put8(dict+32,24)
  assert.equal(swiftCall(ctx,swift.visit_dictionary,dict,40,32),false)
  assert.deepEqual([0,3,63,64,65,127,128,129].map(swift.minimum_run),[0,3,63,32,33,64,32,33])
})

test('Oil typed Data retains every bit and handles slices without trusting an out-of-bounds index',()=>{
  const bytes=new Uint8Array(512),data=new DataView(bytes.buffer)
  const vm={
    objects:new Map([[96,{name:'__DataStorage'}]]),
    byte:p=>bytes[p],ptr:p=>Number(data.getBigUint64(p,true)),word:p=>data.getBigUint64(p,true),
    put:(p,x)=>data.setBigUint64(p,BigInt(x),true),
  }
  for(let length=0;length<=14;length++) {
    const payload=Uint8Array.from({length},(_,i)=>255-i)
    assert.equal(swift.pack_inline(payload),true)
    const [a,b]=swift.cells.slice(360,362)
    assert.equal(swiftCall(vm,swift.unpack_data,a,b),length+1)
    assert.deepEqual(swift.bytes.slice(2880,2880+length),payload)
  }
  const a=(17n<<32n)|15n,b=0x4000000000000060n
  vm.put(112,192);vm.put(120,8);vm.put(128,6);vm.put(136,12)
  bytes.set([32,33,34,35,36,37],192)
  assert.equal(swiftCall(vm,swift.unpack_data,a,b),16)
  assert.deepEqual(Array.from(swift.cells.subarray(362,364),Number),[195,2])
  assert.equal(swiftCall(vm,swift.append_address,a,b,1),0)
  assert.equal(swiftCall(vm,swift.append_address,a+(1n<<32n),b,2),198)
  assert.equal(swiftCall(vm,swift.data_range,a,b,14,16,false),0)
  assert.equal(swiftCall(vm,swift.data_range,a,b,15,17,true),17)
  vm.put(16,a);vm.put(24,b);vm.put(32,15)
  assert.deepEqual(Array.from({length:3},()=>swiftCall(vm,swift.data_next,16)),[35,36,256])
  assert.equal(vm.ptr(32),17)
})

test('Oil scans unaligned tagged pointers across every transfer boundary in private scratch',()=>{
  const base=0x200000000
  const arena=new GuestArena(base,2**26),{heap}=arena
  heap.allocate(0x12340,16)
  const first=heap.allocate(5,16)
  heap.allocate(2**26-0x12350-16,16)
  const second=heap.allocate(16,16)
  const bytes=new Uint8Array(131074)
  const view=new DataView(bytes.buffer)
  for(let delta=-8;delta<=8;delta++) {
    bytes.fill(0)
    const at=65536+delta
    view.setBigUint64(at,0x8000000200012345n,true)
    view.setBigUint64(131066,0x4000000203ffffffn,true)
    view.setBigUint64(4,0x4000000204000001n,true)
    arena.scanBuffer(bytes)
    const found=[]
    for(let p;(p=heap.next_object());)found.push(p)
    assert.deepEqual(found.sort((a,b)=>a-b),[first,second])
    assert.equal(arena.pointerBytes.some(Boolean),false)
    heap.discard_trace()
  }
  bytes.fill(0)
  view.setBigUint64(65530,0x8000000204000000n,true)
  arena.scanBuffer(bytes)
  assert.equal(heap.next_object(),second)
  assert.equal(heap.next_object(),0)
})

test('Oil arena splits a free list, unlinks interior nodes and isolates independent guests',()=>{
  const heap=makeArena(),second=makeArena()
  heap.reset();second.reset()
  heap.release(0,112)
  heap.release(144,80)
  heap.release(256,64)
  assert.equal(second.take(8,16),0)
  assert.equal(heap.take(80,128),0)
  assert.equal(heap.take(96,16),1)
  assert.equal(heap.take(16,16),97)
  assert.equal(heap.take(80,16),145)
  assert.equal(heap.take(64,16),257)
  assert.equal(heap.take(0,16),0)
  const base=2**33
  heap.initialize(base,2**26)
  assert.equal(heap.owner(base),0)
  heap.allocate(96,16)
  heap.allocate(4,128)
  assert.equal(heap.owner(base+96),base)
  assert.equal(heap.owner(base+97),0)
  assert.equal(heap.owner(base+130),base+128)
  assert.equal(heap.owner(base+133),0)
})

test('a throwing nested guest callback restores the outer Oil host context',()=>{
  const inner={byte(){throw new Error('fault')}}
  const outer={byte(){assert.throws(()=>swiftCall(inner,swift.dictionary_slots,64),/fault/);return 3},ptr:()=>4}
  assert.equal(swiftCall(outer,swift.dictionary_slots,64),8)
})

test('Oil builds nested state and conditional identity layouts across re-entrant metadata access',()=>{
  const info=[
    {name:'Large',meta:100,size:89,mask:7,extra:0},
    {name:'Small',meta:200,size:17,mask:7,extra:2},
    {name:'Key',meta:300,size:12,mask:3,extra:0},
    {name:'Container',meta:400,size:40,mask:7,flags:0x80},
  ].map(t=>({...t,desc:t.meta,kind:17}))
  const guest={
    descriptors:new Map(info.map(t=>[t.desc,t])),
    conformances:new Map(info.slice(0,2).map(t=>[t.desc,new Map([['_$s7SwiftUI4ViewMp',true]])])),
    resolveType:t=>{
      if(t.meta===100)assert.equal(layout('[State]y[Small]SgG').size,32)
      return t.meta
    },
    sizeOf:p=>info.find(t=>t.meta===p).size,
    ptr:p=>p+8,
    byte:p=>info.find(t=>t.meta===p-80).mask,
    u32:p=>info.find(t=>t.meta===p-84).extra,
  }
  function layout(key) {
    const parts=Array.from(key.matchAll(/\[(\w+)\]/g),([,name])=>({name,ref:info.find(t=>t.name===name)?.desc}))
    const plan={guest,parts}
    const result=swiftCall(plan,swift.specialize,key,swift.specialization_name(key,parts[0].name),parts.length)
    return {...plan,size:result?result-1:undefined,offsets:Object.fromEntries(plan.offsets||[])}
  }
  const state=layout('[LazyState]y[Large]SgG')
  assert.equal(state.size,104)
  assert.deepEqual(state.offsets,{16:0,20:96,24:0,28:96})
  assert.equal(layout('[Storage]y[IDView]y[Large]SSGG').identityOffset,96)
  assert.deepEqual(layout('[IDView]y[_ConditionalContent]y[Large][Small]G[Key]G').offsets,{48:0,52:96})
  assert.equal(layout('[IDView]y[_ConditionalContent]y[Large][Small]G[Key]G').size,108)
  assert.equal(layout('[IDView]y[_ConditionalContent]y[Large][Container]G[Key]G').size,512)
  assert.equal(layout('[CollectionOfOne]y[Large]G').singletonElement,100)
  assert.equal(layout('[VStack]y[TupleContent]y[Small]Sg_AAQPGG').size,65)
  assert.equal(layout('[ModifiedContent]y[Large][_EnvironmentKeyWritingModifier]G').offsets[36],96)
  assert.equal(layout('[ModifiedContent]y[EquatableView]y[Large]G[_FrameLayout]G').size,144)
  assert.equal(layout('[ModifiedContent]y[Circle][_PaddingLayout]G').size,41)
  assert.equal(layout('[ModifiedContent]y[_ShapeView][Circle]G').size,0)
  assert.equal(layout('[Unknown]y[Large]G').size,undefined)
})

test('Oil collection ownership matches a per-guest set through tagged retains, heap edges and tracing',()=>{
  const base=0x200000000,capacity=0x4000000
  const arena=new GuestArena(base,capacity),other=new GuestArena(base,capacity)
  const proof=arena.collections,reference=new Set()
  const edge=base+capacity-16
  for(const p of [base,base+1008,base+1024,edge]) {
    proof.add(p)
    proof.add(p)
    reference.add(p)
    assert.equal(proof.has(p),true)
    assert.equal(other.collections.has(p),false)
  }
  for(const p of [base-16,base+1,edge+16,base+capacity*2]) {
    proof.add(p)
    assert.equal(proof.has(p),false)
    assert.equal(proof.delete(p),false)
  }
  assert.equal(proof.size,4)
  let seed=47
  for(let i=0;i<5000;i++) {
    seed=(Math.imul(seed,1664525)+1013904223)>>>0
    const p=i%3===0?edge:base+((seed>>>8)&(capacity-16))
    if(seed&1) {
      reference.add(p)
      proof.add(p)
    } else {
      const word=BigInt(p)|(BigInt(seed&65535)<<48n)
      assert.equal(!!proof.retain(word),reference.delete(p))
    }
    assert.equal(proof.has(p),reference.has(p))
    assert.equal(proof.size,reference.size)
  }
  proof.clear()
  assert.equal(proof.size,0)
  for(const p of reference)assert.equal(proof.has(p),false)

  // Reinitialization must drop all alias and allocation state even if
  // the entire workspace previously held a different guest's data.
  const {heap}=arena
  heap.cells.fill(0xffffffffffffffffn)
  heap.initialize(base,capacity)
  assert.equal(heap.block_count(),0)
  assert.equal(heap.used(),0)
  assert.equal(proof.size,0)
  for(const p of [base,base+1008,base+1024,edge]) {
    assert.equal(proof.has(p),false)
    proof.add(p)
  }
  assert.equal(proof.size,4)
})

test('Swift runtime imports preserve ARC register aliases and full-width tagged words',()=>{
  const regs=Array(31).fill(0n),words=new Map()
  const vm={
    reg:(i,v)=>v===undefined?regs[i]:regs[i]=v,word:p=>words.get(p)??0n,
    put:(p,x)=>words.set(p,BigInt(x)),freshCollections:new GuestArena(0,8192).collections,
  }
  regs[0]=2256n
  for(const p of [1344,2256,4496])vm.freshCollections.add(p)
  regs[19]=0x8000000000000540n
  regs[23]=4496n
  assert.equal(applyIntrinsic(vm,'_swift_unknownObjectRetain_x23'),true)
  assert.equal(regs[0],2256n)
  assert.equal(applyIntrinsic(vm,'_objc_retain_x19'),true)
  assert.equal(regs[0],0x8000000000000540n)
  assert.equal(vm.freshCollections.size,1)
  assert.equal(vm.freshCollections.has(2256),true)
  assert.equal(applyIntrinsic(vm,'_swift_release_n'),true)
  assert.equal(applyIntrinsic(vm,'_swift_retain_x99'),false)
  assert.equal(applyIntrinsic(vm,'_swift_retain_x0_suffix'),false)
  regs[0]=448n;regs[1]=regs[19]
  assert.equal(applyIntrinsic(vm,'_swift_weakInit'),true)
  assert.equal(applyIntrinsic(vm,'_swift_unknownObjectWeakLoadStrong'),true)
  assert.equal(regs[0],regs[19])
  regs[0]=2256n
  assert.equal(applyIntrinsic(vm,'_swift_bridgeObjectRetain_n'),true)
  assert.equal(vm.freshCollections.size,0)
})

test('Oil clock operations match signed 128-bit Swift.Duration arithmetic',()=>{
  const low=n=>BigInt.asUintN(64,n)
  const regs=Array(31).fill(0n)
  const vm={reg:(i,v)=>v===undefined?regs[i]:regs[i]=v,word:p=>p===8?a:b}
  let a=0n,b=1n,x=0x2a1b_c345_d789_e000n
  function next(){x=low(x*6364136223846793005n+1442695040888963407n);return x}
  const values=[0n,1n,-1n,999999999n,-999999999n,1000000000n,-1000000000n,-(1n<<127n),(1n<<127n)-1n]
  for(let i=0;i<512;i++){
    values.push(BigInt.asIntN(128,next()<<64n|next()))
    a=next();b=next()
    regs[0]=16n;regs[20]=8n
    assert.ok(applyIntrinsic(vm,'_$ss15ContinuousClockV7InstantV8duration2tos8DurationVAD_tF'))
    assert.equal(BigInt.asIntN(128,regs[1]<<64n|regs[0]),(b-a)*1000000000n)
  }
  for(const n of values){
    assert.equal(low(swift.raw.duration_nanos(low(n),low(n>>64n))),low(n/1000000000n))
    const m=BigInt.asIntN(128,next()<<64n|next())
    regs[0]=low(n);regs[1]=low(n>>64n);regs[2]=low(m);regs[3]=low(m>>64n)
    assert.ok(applyIntrinsic(vm,'_$ss8DurationV1loiySbAB_ABtFZ'))
    assert.equal(regs[0],n<m?1n:0n)
  }
})
