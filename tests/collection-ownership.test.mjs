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
