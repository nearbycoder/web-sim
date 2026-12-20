import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import {Views} from '../runtime/ios/views.mjs'
import {loadOil} from '../runtime/ios/oil.mjs'
import {arm64Fixture} from './arm64-fixture.mjs'

const uc=await MUnicorn(),oil=await loadOil(await readFile('public/ios.wasm'))
function fixture(t) {
  const g=new Views(uc,arm64Fixture(words=>{
    words(0x200,0xd65f03c0)
    // An Equatable witness returns the first input byte with bit zero set.
    words(0x220,0x39400000,0x32000000,0xd65f03c0)
  }),{oil})
  t.after(()=>g.close())
  return g
}

test('Oil populates ARM64 value witnesses and specializes a reused metadata accessor for each argument',t=>{
  const g=fixture(t),state=g.symbol('_$s7SwiftUI9LazyStateVMa')
  for(const n of [0,1,7,16,23,24,25,48,2049]) {
    const payload=g.frameworkType('Value'+n,0,n)
    const reg=g.call(state,{1:payload})
    const meta=Number(reg[0]),vwt=g.ptr(meta-8)
    const offset=Math.max(24,Math.ceil((n+1)/8)*8)
    assert.equal(reg[1],0n)
    assert.equal(g.typeAt(meta).parameter,payload)
    assert.equal(g.sizeOf(meta),offset+8)
    assert.equal(g.ptr(vwt+64),offset+8)
    assert.equal(g.ptr(vwt+72),offset+8)
    assert.equal(g.u32(vwt+80),0x20007)
    assert.equal(g.u32(vwt+84),0)
    assert.deepEqual([16,20,24,28].map(i=>g.u32(meta+i)),[0,offset,0,offset])
    for(const slot of [0,1,2,3,4,5,6,7,11,12,13])assert.equal(g.ptr(vwt+8*slot),g.handlers[slot])
    assert.equal(g.call(state,{1:payload})[0],reg[0])
  }
  const v=g.makeVWT(27,0,16,0xfedcba98)
  assert.equal(g.ptr(v+72),32)
  assert.equal(g.u32(v+84),0xfedcba98)
  assert.throws(()=>g.frameworkType('Invalid',0,-1),/Invalid Swift value size/)
  assert.equal(g.metadata.has('Invalid'),false)
  assert.throws(()=>g.makeVWT(27,v,3),/Invalid Swift value alignment/)
  assert.throws(()=>g.makeVWT(4194305,v),/Invalid Swift value size/)
  assert.equal(g.u32(v+84),0xfedcba98)
})

test('resilient enum initialization preserves every spare bit and chooses a separate tag only when needed',t=>{
  const g=fixture(t)
  const meta=g.frameworkType('ImportedEnum'),type=g.typeAt(meta),vwt=g.ptr(meta-8)
  type.desc=g.alloc(32)
  const single=g.symbol('_swift_initEnumMetadataSinglePayload')
  const multi=g.symbol('_swift_initEnumMetadataMultiPayload')
  const field=g.alloc(24),vector=g.alloc(2049*8)
  g.put32(type.desc+24,2)
  for(const spare of [0xffffffff,2,1,0]) {
    g.put(field,15,16,BigInt(spare)<<32n|7n)
    g.put(vwt+48,0,0)
    g.call(single,{0:meta,2:field,3:2})
    const tag=+(spare<2)
    assert.equal(type.enumTag,tag)
    assert.equal(g.sizeOf(meta),15+tag)
    assert.equal(g.ptr(vwt+64),15+tag)
    assert.equal(g.ptr(vwt+72),16)
    assert.equal(g.u32(vwt+80),0x200007)
    assert.equal(g.u32(vwt+84),Math.max(0,spare-2))
    assert.equal(g.ptr(vwt+48),g.handlers[6])
    assert.equal(g.ptr(vwt+56),g.handlers[7])
  }
  g.put(vector,...Array(2049).fill(field))
  for(const n of [1,254,255,2048]) {
    g.call(multi,{0:meta,2:n,3:vector})
    const tag=n>254?2:1
    assert.equal(g.ptr(meta+16),15)
    assert.equal(type.enumTag,tag)
    assert.equal(g.ptr(vwt+64),15+tag)
    assert.equal(g.ptr(vwt+72),tag===1?16:24)
  }
  assert.throws(()=>g.call(multi,{0:meta,2:2049,3:vector}),/Invalid Swift enum case count/)
  for(const [size,mask] of [[21,5],[4194305,7]]) {
    g.put(field,size,size,mask)
    assert.throws(()=>g.call(single,{0:meta,2:field,3:2}),/Invalid Swift enum layout/)
  }
  assert.equal(g.ptr(vwt+64),17)
})

test('struct offset publication rejects a truncated destination before modifying metadata or a prefix',t=>{
  const g=fixture(t),meta=g.frameworkType('Sample',0,88)
  const vwt=g.ptr(meta-8),field=g.alloc(24),vector=g.alloc(16)
  g.put(field,3,4,3)
  g.put(vector,field,field)
  g.put32(g.heapEnd-4,713)
  const initialize=g.symbol('_swift_initStructMetadata')
  assert.throws(()=>g.call(initialize,[meta,0,2,vector,g.heapEnd-4]),/Invalid Swift field output/)
  assert.equal(g.u32(g.heapEnd-4),713)
  assert.equal(g.ptr(vwt+64),88)
  assert.equal(g.sizeOf(meta),88)
  g.call(initialize,[meta,0,2,vector,vector])
  assert.equal(g.sizeOf(meta),7)
  assert.equal(g.ptr(vwt+72),8)
  assert.deepEqual([g.u32(vector),g.u32(vector+4)],[0,4])
})

test('single-protocol existentials preserve a five-word stride and cast the erased value by its concrete type',t=>{
  const g=fixture(t),cast=g.symbol('_swift_dynamicCast')
  const resolve=(indirect,flags)=>{
    const descriptor=g.alloc(24),slot=g.alloc(8),spelling=g.alloc(8)
    g.put32(descriptor,flags)
    g.put(slot,descriptor)
    g.put8(spelling,indirect?2:1)
    g.put32(spelling+1,(indirect?slot:descriptor)-(spelling+1))
    g.write(spelling+5,new TextEncoder().encode('_p'))
    return {descriptor,meta:g.lookup(spelling,7)}
  }
  const concrete=g.frameworkType('Concrete',0,24),other=g.frameworkType('Other',0,24)
  for(const indirect of [false,true]) {
    const {descriptor,meta}=resolve(indirect,0x10043)
    assert.equal(g.ptr(meta),0x303)
    assert.equal(g.u32(meta+8),0x80000001)
    assert.equal(g.u32(meta+12),1)
    assert.equal(g.ptr(meta+16),descriptor)
    assert.equal(g.sizeOf(meta),40)
    assert.equal(g.ptr(g.ptr(meta-8)+72),40)
    const input=g.alloc(40),out=g.alloc(32)
    g.put(input,11,22,33,concrete,g.alloc(8))
    g.put(out,44,55,66,77)
    assert.equal(g.call(cast,[out,input,meta,other,0])[0],0n)
    assert.deepEqual([0,8,16,24].map(i=>g.ptr(out+i)),[44,55,66,77])
    assert.equal(g.call(cast,[out,input,meta,concrete,6])[0],1n)
    assert.deepEqual([0,8,16,24].map(i=>g.ptr(out+i)),[11,22,33,77])
    // Erasing the protocol to Any drops the witness, not the concrete type.
    const any=g.frameworkType('yp'),wide=g.frameworkType('Wide',0,32),box=g.alloc(48)
    g.put(box,wide,3,101,102,103,104)
    g.put(input,box,0,0,wide,g.alloc(8))
    assert.equal(g.call(cast,[out,input,meta,any,0])[0],1n)
    assert.deepEqual([0,8,16,24].map(i=>g.ptr(out+i)),[box,0,0,wide])
    const decoded=g.alloc(32)
    for(const [p,source] of [[input,meta],[out,any]]) {
      assert.equal(g.call(cast,[decoded,p,source,wide,0])[0],1n)
      assert.deepEqual([0,8,16,24].map(i=>g.ptr(decoded+i)),[101,102,103,104])
    }
  }
  // Class-constrained protocols and unrelated nominal descriptors have different layouts.
  for(const flags of [0x43,0x10051])assert.notEqual(g.ptr(resolve(false,flags).meta),0x303)
})

test('resilient conformance slots, imported witnesses and failed metadata remain isolated per guest',t=>{
  const g=fixture(t)
  const desc=g.alloc(80),proto=g.alloc(8),fn=g.image.base+0x220
  const meta=g.frameworkType('Sample',0,4),req=g.alloc(8)
  const requirement='_$sSQ2eeoiySbx_xtFZTq'
  g.names.set(proto,'Equatable')
  g.names.set(req,requirement)
  // A retroactive conformance with one generic constraint precedes the list.
  g.put32(desc,proto-desc,0,0,0x10140)
  g.put32(desc+32,2049,req-(desc+36),0)
  const lookup=()=>Number(g.call(g.symbol('_swift_getWitnessTable'),[desc,meta])[0])
  assert.throws(lookup,/Unsupported conformance Equatable/)
  assert.equal(g.tables.has(desc),false)
  const target=g.alloc(8)
  g.put32(desc+32,1,req-(desc+36),target-(desc+40))
  const table=lookup()
  assert.equal(g.ptr(table),desc)
  assert.equal(g.ptr(table+8),target)
  assert.equal(g.tables.get(desc).requirements.get(requirement),target)
  assert.equal(lookup(),table)
  const foreign=g.symbol('imported.fixture'),imported=g.witness(foreign,meta)
  assert.equal(g.ptr(imported),foreign)
  assert.equal(g.tables.get(foreign).proto,'imported.fixture')
  const eq=g.symbol('_$sSQ2eeoiySbx_xtFZTj'),a=g.alloc(4),b=g.alloc(4)
  g.put32(a,42)
  g.put32(b,43)
  assert.equal(g.call(eq,[a,b,meta,imported])[0],0n)
  g.put32(b,42)
  assert.equal(g.call(eq,[a,b,meta,imported])[0],1n)
  g.tables.get(desc).requirements.set(requirement,fn)
  assert.equal(g.call(eq,[a,b,meta,table])[0],43n)
})

test('tuple lookups keep the original field vector and labels across recursive guest metadata lookups',t=>{
  const g=fixture(t)
  const key='Sb4flag_Si2idSS5titletSg',source=g.cstring(key)
  const nested=g.cstring('SS_Sbt')
  let reentered=false
  g.options.mangled=(name,p)=>{
    if(!reentered&&p===source&&name==='Sb') {
      reentered=true
      const tuple=g.lookup(nested)
      assert.equal(g.sizeOf(tuple),17)
    }
  }
  const result=g.lookup(source)
  assert.equal(reentered,true)
  const tuple=g.metadata.get(key.slice(0,-2))
  assert.equal(g.sizeOf(result),32)
  assert.equal(g.ptr(tuple),769)
  assert.equal(g.ptr(tuple+8),3)
  assert.equal(g.string(g.ptr(tuple+16)),'flag id title ')
  assert.deepEqual([32,48,64].map(i=>g.ptr(tuple+i)),[0,8,16])
  const wide=g.lookup(g.cstring('Sb_'+'Si'.repeat(63)+'t'))
  assert.equal(g.sizeOf(wide),512)
  assert.equal(g.ptr(wide+32+16*63),504)
  const other=fixture(t)
  const optional=other.lookup(other.cstring('Si_SitSg'))
  assert.equal(other.sizeOf(optional),17)
  assert.equal(g.lookup(source),result)
})

test('tuples with a concrete leading struct and opaque generic view tail publish exact Swift tuple offsets',t=>{
  const g=fixture(t)
  const iconMeta=g.frameworkType('EntityIcon',0,64)
  const desc=g.alloc(64)
  const rec=g.typeAt(iconMeta)
  Object.assign(rec,{desc,flags:65617,kind:17,meta:iconMeta})
  g.descriptors.set(desc,rec)
  // Build raw mangled bytes: \x01 <rel32 to desc> _ \x01 <rel32 to vstack> y...t
  const vstackSym=g.alloc(8)
  g.names.set(vstackSym,'_$s7SwiftUI6VStackVMn')
  const tail='_?ySiGt'
  const buf=g.alloc(64)
  g.put8(buf,1)
  g.put32(buf+1,desc-(buf+1))
  g.put8(buf+5,'_'.charCodeAt(0))
  g.put8(buf+6,1)
  g.put32(buf+7,vstackSym-(buf+7))
  const suffix=Buffer.from('ySiGt')
  g.write(buf+11,suffix)
  g.put8(buf+11+suffix.length,0)
  const meta=g.lookup(buf,11+suffix.length)
  assert.equal(g.ptr(meta),769)
  assert.equal(g.ptr(meta+8),2)
  assert.equal(g.ptr(meta+24),iconMeta)
  assert.equal(g.ptr(meta+32),0)
  assert.equal(g.ptr(meta+48),64)
  assert.equal(g.sizeOf(meta),64+512)
})

test('Optional value witnesses handle String empty payload, URL nil pointers, and zero-size payloads safely',t=>{
  const g=fixture(t)
  const strMeta=g.frameworkType('SS')
  const strVwt=g.ptr(strMeta-8)
  const getTag=g.ptr(strVwt+48),setTag=g.ptr(strVwt+56)
  const slot=g.alloc(32)
  // Empty String ("") has word0 == 0 and word1 == 0xe000000000000000 -> must be present (tag 0).
  g.put(slot,...g.pair(''))
  assert.equal(g.call(getTag,{0:slot,1:1,2:strMeta})[0],0n)
  // Setting nil tag on Optional<String> clears both words so no stale pointer survives.
  g.put(slot,...g.pair('a heap string longer than fifteen bytes'))
  g.call(setTag,{0:slot,1:1,2:1,3:strMeta})
  assert.equal(g.word(slot),0n)
  assert.equal(g.word(slot+8),0n)
  assert.equal(g.call(getTag,{0:slot,1:1,2:strMeta})[0],1n)
  // Both the ARM64 stub and Oil GENERIC_GET_TAG path check word 1 for String.
  const genericGetTag=g.symbol('_swift_getEnumTagSinglePayloadGeneric')
  g.put(slot,...g.pair(''))
  assert.equal(g.call(genericGetTag,{0:slot,1:1,2:strMeta})[0],0n)
  g.put(slot,0n,0n)
  assert.equal(g.call(genericGetTag,{0:slot,1:1,2:strMeta})[0],1n)
  g.put(slot,...g.pair(''))
  g.reg(0,slot); g.reg(1,1); g.reg(2,strMeta)
  g.dispatch('_swift_getEnumTagSinglePayloadGeneric')
  assert.equal(g.reg(0),0n)
  g.put(slot,0n,0n)
  g.reg(0,slot); g.reg(1,1); g.reg(2,strMeta)
  g.dispatch('_swift_getEnumTagSinglePayloadGeneric')
  assert.equal(g.reg(0),1n)
  // Foundation.URL uses 0 as nil and non-zero object handle as present.
  const urlMeta=g.frameworkType('URL')
  const urlVwt=g.ptr(urlMeta-8)
  g.put(slot,0n)
  assert.equal(g.call(g.ptr(urlVwt+48),{0:slot,1:1,2:urlMeta})[0],1n)
  assert.equal(g.call(genericGetTag,{0:slot,1:1,2:urlMeta})[0],1n)
  g.put(slot,BigInt(g.object('NSURL','https://example.com')))
  assert.equal(g.call(g.ptr(urlVwt+48),{0:slot,1:1,2:urlMeta})[0],0n)
  assert.equal(g.call(genericGetTag,{0:slot,1:1,2:urlMeta})[0],0n)
  g.call(g.ptr(urlVwt+56),{0:slot,1:1,2:1,3:urlMeta})
  assert.equal(g.word(slot),0n)
  assert.equal(g.call(g.ptr(urlVwt+48),{0:slot,1:1,2:urlMeta})[0],1n)
  // Zero-size payload type (EmptyView) reads/writes 1-byte tag at slot+0 without touching 8 bytes.
  const emptyMeta=g.frameworkType('EmptyView')
  const emptyVwt=g.ptr(emptyMeta-8)
  g.put8(slot,0)
  assert.equal(g.call(g.ptr(emptyVwt+48),{0:slot,1:1,2:emptyMeta})[0],0n)
  assert.equal(g.call(genericGetTag,{0:slot,1:1,2:emptyMeta})[0],0n)
  g.call(g.ptr(emptyVwt+56),{0:slot,1:1,2:1,3:emptyMeta})
  assert.equal(g.byte(slot),1)
  assert.equal(g.call(g.ptr(emptyVwt+48),{0:slot,1:1,2:emptyMeta})[0],1n)
  assert.equal(g.call(genericGetTag,{0:slot,1:1,2:emptyMeta})[0],1n)
})

test('zero-spare records distinguish an empty inner payload from a missing outer Optional',t=>{
  const g=fixture(t)
  const get='_swift_getEnumTagSinglePayloadGeneric',store='_swift_storeEnumTagSinglePayloadGeneric'
  const initialize=g.symbol('_swift_initStructMetadata'),optional=g.symbol('_$sSqMa')
  const slot=g.alloc(40),vector=g.alloc(8),layout=g.alloc(24)
  function record(name,field) {
    const meta=g.frameworkType(name,0,24)
    g.put(vector,field)
    g.call(initialize,[meta,0,1,vector,meta+16])
    return meta
  }
  g.put(layout,24,24,7)
  const inner=record('InnerValue',layout)
  const wrapped=Number(g.call(optional,[0,inner])[0])
  assert.equal(g.sizeOf(wrapped),25)
  const outer=record('WrapperValue',g.ptr(wrapped-8)+64)
  assert.equal(g.sizeOf(outer),25)
  assert.equal(g.sizeOf(Number(g.call(optional,[0,outer])[0])),26)
  for(const native of [true,false]) {
    function invoke(symbol,args) {
      if(native)return g.call(g.symbol(symbol),args)[0]
      args.forEach((value,i)=>g.reg(i,value))
      g.dispatch(symbol)
      return g.reg(0)
    }
    g.put(slot,0,0,0,0xabaaffff)
    invoke(store,[slot,1,1,inner])
    invoke(store,[slot,0,1,outer])
    assert.equal(g.byte(slot+24),1)
    assert.equal(g.byte(slot+25),0)
    assert.equal(invoke(get,[slot,1,inner]),1n)
    assert.equal(invoke(get,[slot,1,outer]),0n)
    invoke(store,[slot,1,1,outer])
    assert.equal(invoke(get,[slot,1,outer]),1n)
    assert.equal(g.byte(slot+26),0xaa)
    assert.equal(g.byte(slot+27),0xab)
  }
  g.put(layout,24,24,1n<<32n|7n)
  const compact=record('CompactValue',layout)
  assert.equal(g.sizeOf(Number(g.call(optional,[0,compact])[0])),24)
  g.put(slot,123,0,0,0xa5)
  g.call(g.symbol(store),[slot,1,1,compact])
  assert.equal(g.call(g.symbol(get),[slot,1,compact])[0],1n)
  assert.equal(g.byte(slot+24),0xa5)
})

test('witness copy stub matches exact metadata addresses and never truncates colliding slots',t=>{
  const g=fixture(t)
  const base=g.alloc(0x8100)
  // Place two distinct metadata records 0x8000 bytes apart so ((meta >>> 4) & 2047) collides.
  const metaA=base+0x20,metaB=base+0x8020
  g.frameworkType('ResilientCollidingA',metaA,512)
  g.frameworkType('StructCollidingB',metaB,64)
  g.markMetaSafe(metaA,24)
  const src=g.alloc(64),dst=g.alloc(64)
  const pattern=Uint8Array.from({length:64},(_,i)=>i+1)
  g.write(src,pattern)
  const copyWitness=g.ptr(g.ptr(metaB-8)+16)
  g.call(copyWitness,{0:dst,1:src,2:metaB})
  assert.deepEqual(g.read(dst,64),pattern)
})

test('Oil resolves one-field generic wrappers using their actual field reference and spare inhabitants',t=>{
  const g=fixture(t),fields=g.alloc(32)
  const type={flags:0x80,kind:17,fields,name:'Container',offsets:32}
  function member(spelling) {
    const target=g.cstring(spelling)
    g.put32(fields+8,12<<16,1,0,target-(fields+20),0)
  }
  member('xSg')
  for(const [name,width] of [['SS',16],['Si',9],['Sb',2],['Sd',9]]) {
    const ref='Say[Container]y'+name+'GG'
    const meta=g.genericWrapper(type,undefined,ref)
    assert.equal(g.sizeOf(meta),width)
    assert.equal(g.ptr(meta+16),g.frameworkType(name))
    assert.equal(g.ptr(meta+24),0)
    assert.equal(g.u32(meta+32),0)
    assert.equal(g.genericWrapper(type,undefined,ref),meta)
  }
  for(const ref of ['[Container]ySi','[]ySiG','[Container]SiG','[Container]ySxG','bad]ySSG'])
    assert.equal(g.genericWrapper(type,undefined,ref),undefined)
  const arg={name:'Element',meta:g.frameworkType('Element',0,13),desc:g.alloc(16)}
  g.makeVWT(13,g.ptr(arg.meta-8),8,4)
  assert.equal(g.sizeOf(g.genericWrapper(type,arg)),13)
  member('x')
  assert.equal(g.sizeOf(g.genericWrapper({...type,name:'Direct'},undefined,'[Direct]ySiG')),8)
  member('xSgG')
  assert.equal(g.genericWrapper(type,arg),undefined)
  member('x')
  g.put32(fields+12,2)
  assert.equal(g.genericWrapper(type,arg),undefined)
})
