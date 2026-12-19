import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadOil } from '../runtime/ios/oil.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc=await MUnicorn(),oil=await loadOil(await readFile('public/ios.wasm'))
function fixture(t) {
  const image=arm64Fixture(words=>words(0x200,0xd65f03c0))
  const guest=new Views(uc,image,{oil})
  t.after(()=>guest.close())
  const call=(name,regs)=>Number(guest.call(guest.symbol(name),regs)[0])
  const array=()=>call('_swift_allocObject',{0:guest.frameworkType('_ContiguousArrayStorage'),1:96})
  const unique=(p,suffix='nonNull_native')=>call('_swift_isUniquelyReferenced_'+suffix,{0:p})
  return {guest,call,array,unique}
}

test('new native buffers are unique until the first strong alias or event boundary',t=>{
  const {guest,call,array,unique}=fixture(t)
  for(const [name,reg] of [['_swift_bridgeObjectRetain',0],['_swift_retain_x20',20],
    ['_objc_retain_x23',23],['_swift_unknownObjectRetain',0],['_swift_bridgeObjectRetain_n',0]]) {
    const ref=array()
    assert.equal(unique(ref),1)
    assert.equal(unique(ref,'nonNull_bridgeObject'),1)
    assert.equal(unique(ref,'native'),1)
    call(name,{[reg]:ref})
    call('_swift_release',{0:ref})
    assert.equal(unique(ref),0)
  }
  const a=array()
  guest.begin()
  assert.equal(unique(a),0)
  const b=array()
  guest.collectHeap()
  assert.equal(unique(b),0)
  assert.equal(unique(guest.emptyArray),0)
  assert.equal(unique(guest.emptyDict),0)
  assert.equal(unique(guest.alloc(32)),0)
  assert.equal(unique(0,'native'),0)
})

test('a newly allocated set or dictionary can mutate in place before it is shared',t=>{
  const {guest,call,unique}=fixture(t)
  for(const [name,storage] of [
    ['_$ss11_SetStorageC8allocate8capacityAByxGSi_tFZ','_SetStorage'],
    ['_$ss18_DictionaryStorageC8allocate8capacityAByxq_GSi_tFZ','_DictionaryStorage'],
  ]) {
    const p=call(name,{0:16,20:guest.frameworkType(storage)})
    assert.ok(guest.ptr(p+24)>=16)
    for(let i=0;i<16;i++)assert.equal(unique(p),1)
    call('_swift_bridgeObjectRetain',{0:BigInt(p)|0x8000000000000000n})
    assert.equal(unique(p),0)
  }
})

test('copy and assign witnesses publish packed references, while takes transfer ownership',t=>{
  const {guest,call,array,unique}=fixture(t)
  const record=guest.frameworkType('PackedRecord',0,19)
  for(const op of ['copy','assign','take','assignTake']) {
    const a=array(),b=array(),other=array(),src=guest.alloc(19),dest=guest.alloc(19)
    guest.put(src+3,a,BigInt(b)|0x8000000000000000n)
    call('witness.'+op,{0:dest,1:src,2:record})
    const moved=+(op==='take'||op==='assignTake')
    assert.equal(unique(a),moved)
    assert.equal(unique(b),moved)
    assert.equal(unique(other),1)
    assert.deepEqual(guest.read(dest,19),guest.read(src,19))
  }
})

test('array element copies invalidate aliases across the full element stride',t=>{
  const {guest,call,array,unique}=fixture(t)
  const record=guest.frameworkType('Pair',0,9)
  assert.equal(guest.ptr(guest.ptr(record-8)+72),16)
  for(const op of ['InitWithCopy','AssignWithCopy','InitWithTakeFrontToBack','InitWithTakeBackToFront']) {
    const a=array(),b=array(),src=guest.alloc(32),dest=guest.alloc(32)
    guest.put(src,a,0,b,0)
    call('_swift_array'+op,{0:dest,1:src,2:2,3:record})
    assert.equal(unique(a),+op.includes('WithTake'))
    assert.equal(unique(b),+op.includes('WithTake'))
    assert.deepEqual(guest.read(dest,32),guest.read(src,32))
  }
})

test('large struct witness.copy publishes aligned and packed fresh pointers while skipping non-fresh pointers natively',t=>{
  const {guest,call,array,unique}=fixture(t)
  const big=guest.frameworkType('LargePayload',0,256)
  // Prime S_META_SAFE for LargePayload
  const warmSrc=guest.alloc(256),warmDst=guest.alloc(256)
  call('witness.copy',{0:warmDst,1:warmSrc,2:big})
  const nonFresh=guest.alloc(64)
  const alignedFresh=array(),packedFresh=array(),other=array()
  const src=guest.alloc(256),dest=guest.alloc(256)
  guest.put(src+16,nonFresh,BigInt(nonFresh)|0x8000000000000000n)
  guest.put(src+80,alignedFresh)
  guest.put(src+195,BigInt(packedFresh)|0x8000000000000000n)
  call('witness.copy',{0:dest,1:src,2:big})
  assert.equal(unique(alignedFresh),0)
  assert.equal(unique(packedFresh),0)
  assert.equal(unique(other),1)
  assert.deepEqual(guest.read(dest,256),guest.read(src,256))
  // With only non-fresh aligned heap pointers in a 256B struct, witness.copy must not trap even while `other` is fresh.
  const src2=guest.alloc(256),dest2=guest.alloc(256)
  for(let off=0;off<256;off+=16)guest.put(src2+off,nonFresh)
  const trapsBefore=guest.calls
  call('witness.copy',{0:dest2,1:src2,2:big})
  assert.equal(guest.calls,trapsBefore)
  assert.equal(unique(other),1)
  assert.deepEqual(guest.read(dest2,256),guest.read(src2,256))
})

test('host-fresh and guest-fresh collections stay synchronized across native in-place retain clears',t=>{
  const {guest,call,array,unique}=fixture(t)
  const dict=call('_$ss18_DictionaryStorageC8allocate8capacityAByxq_GSi_tFZ',{0:16,20:guest.frameworkType('_DictionaryStorage')})
  assert.equal(unique(dict),1)
  assert.equal(guest.freshCollections.has(dict),true)
  const trapsBefore=guest.calls
  call('_swift_retain_x20',{20:dict})
  assert.equal(guest.calls,trapsBefore)
  assert.equal(unique(dict),0)
  assert.equal(guest.freshCollections.has(dict),false)
  const arr=array()
  assert.equal(unique(arr),1)
  assert.equal(guest.freshCollections.has(arr),true)
  const traps2=guest.calls
  call('_swift_bridgeObjectRetain',{0:BigInt(arr)|0x8000000000000000n})
  assert.equal(guest.calls,traps2)
  assert.equal(unique(arr),0)
  assert.equal(guest.freshCollections.has(arr),false)
})

test('Oil machine stub assembler builds all stub kinds and native string/cast stubs preserve exact semantics',t=>{
  const {guest,call}=fixture(t)
  const strAt=p=>guest.swiftString(guest.word(p),guest.word(p+8))
  // Verify String.append slab pack_large concat (large + small -> pack_large)
  const dstSlot=guest.alloc(16)
  const [a0,a1]=guest.pair('https://example.com/org/repo/pull/')
  const [b0,b1]=guest.pair('562')
  guest.put(dstSlot,a0,a1)
  // Prime slab via one slow append, then verify subsequent append runs natively with 0 traps
  call('_$sSS6appendyySSF',{0:b0,1:b1,20:dstSlot})
  assert.equal(strAt(dstSlot),'https://example.com/org/repo/pull/562')
  guest.put(dstSlot,a0,a1)
  const trapsBefore=guest.calls
  call('_$sSS6appendyySSF',{0:b0,1:b1,20:dstSlot})
  assert.equal(guest.calls,trapsBefore)
  assert.equal(strAt(dstSlot),'https://example.com/org/repo/pull/562')
  // Verify NSString bridge null + cached hit + GC invalidation
  const rNull=guest.call(guest.symbol('_$sSS10FoundationE36_unconditionallyBridgeFromObjectiveCySSSo8NSStringCSgFZ'),{0:0})
  assert.equal(guest.swiftString(rNull[0],rNull[1]),'')
  const ns=guest.object('NSString','UIFontDescriptorFeatureSettingsAttribute')
  const r1=guest.call(guest.symbol('_$sSS10FoundationE36_unconditionallyBridgeFromObjectiveCySSSo8NSStringCSgFZ'),{0:ns})
  assert.equal(guest.swiftString(r1[0],r1[1]),'UIFontDescriptorFeatureSettingsAttribute')
  const trapsNs=guest.calls
  const r2=guest.call(guest.symbol('_$sSS10FoundationE36_unconditionallyBridgeFromObjectiveCySSSo8NSStringCSgFZ'),{0:ns})
  assert.equal(guest.calls,trapsNs)
  assert.equal(guest.swiftString(r2[0],r2[1]),'UIFontDescriptorFeatureSettingsAttribute')
  // Verify _swift_dynamicCast Any -> exact Bool match and guaranteed-false Bool -> Dictionary natively
  const anyMeta=guest.symbol('_$sypN')+8
  const sbMeta=guest.frameworkType('Sb',0,1)
  const dictMeta=guest.frameworkType('SDySSypG',0,8)
  const box=guest.alloc(32),out=guest.alloc(32)
  guest.put8(box,1); guest.put(box+24,sbMeta)
  assert.equal(call('_swift_dynamicCast',{0:out,1:box,2:anyMeta,3:sbMeta,4:6}),1)
  assert.equal(guest.byte(out),1)
  const trapsCast1=guest.calls
  guest.put8(out,0)
  assert.equal(call('_swift_dynamicCast',{0:out,1:box,2:anyMeta,3:sbMeta,4:6}),1)
  assert.equal(guest.calls,trapsCast1)
  assert.equal(guest.byte(out),1)
  assert.equal(call('_swift_dynamicCast',{0:out,1:box,2:anyMeta,3:dictMeta,4:6}),0)
  const trapsCast2=guest.calls
  assert.equal(call('_swift_dynamicCast',{0:out,1:box,2:anyMeta,3:dictMeta,4:6}),0)
  assert.equal(guest.calls,trapsCast2)
})
