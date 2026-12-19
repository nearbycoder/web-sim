import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import {Views} from '../runtime/ios/views.mjs'
import {loadOil} from '../runtime/ios/oil.mjs'
import {swift,swiftCall} from '../runtime/ios/swift-wasm.mjs'
import {arm64Fixture} from './arm64-fixture.mjs'

const uc=await MUnicorn(),oil=await loadOil(await readFile('public/ios.wasm'))
const dictionary='_$ss18_DictionaryStorageC8allocate8capacityAByxq_GSi_tFZ'
const set='_$ss11_SetStorageC8allocate8capacityAByxGSi_tFZ'
const copy='_$ss18_DictionaryStorageC4copy8originalAByxq_Gs05__RawaB0C_tFZ'

function fixture(t) {
  const g=new Views(uc,arm64Fixture(words=>words(0x200,0xd65f03c0)),{oil})
  t.after(()=>g.close())
  const wide=g.frameworkType('Wide',0,136)
  const desc=g.alloc(64)
  g.descriptors.set(desc,{name:'Wide',kind:17,flags:17,meta:wide})
  function allocate(key,op=dictionary,arg=3) {
    const meta=g.frameworkType(key,0,8)
    const parts=Array.from(key.matchAll(/\[([^\]]+)\]/g),([,name])=>({name,ref:name==='Wide'?desc:0}))
    g.typeAt(meta).typeref={key,parts}
    return Number(g.call(g.symbol(op),{0:arg,20:meta})[0])
  }
  return {g,wide,allocate}
}

test('the outer Swift collection key controls the key buffer size, including nested generic and tuple arguments',t=>{
  const {g,allocate}=fixture(t)
  for(const [key,op] of [
    ['[_DictionaryStorage]y[Wide][Wrapper]ySSGG',dictionary],
    ['[_DictionaryStorage]y[Wrapper]ySSG[Value]G',dictionary],
    ['[_DictionaryStorage]ySS_[Wide]tSiG',dictionary],
    ['[_SetStorage]y[Wrapper]ySSGG',set],
  ]) {
    const table=allocate(key,op),keys=g.ptr(table+48),values=g.ptr(table+56)
    const width=key.includes('[Wide]')?136:64
    assert.ok(g.allocations.get(keys)>=4*width,key)
    if(op===dictionary)g.put(values,0xabcdn)
    else assert.equal(values,0)
    g.write(keys,new Uint8Array(4*width).fill(0x77))
    if(values)assert.equal(g.word(values),0xabcdn)
  }
  for(const [key,op] of [
    ['[_DictionaryStorage]ySS[Class]G',dictionary],
    ['[_DictionaryStorage]ySS[Wrapper]ySSGG',dictionary],
    ['[_SetStorage]ySSG',set],
  ]) {
    const table=allocate(key,op)
    assert.equal(g.allocations.get(g.ptr(table+48)),4*16,key)
  }
})

test('copying a full-size storage keeps its rounded capacity and the reader visits the last legal bucket',t=>{
  const {g,allocate}=fixture(t)
  const key='[_DictionaryStorage]ySS[Class]G'
  const original=allocate(key,dictionary,65536),slots=131072
  assert.equal(g.byte(original+32),17)
  assert.equal(g.ptr(original+24),98304)
  const table=allocate(key,copy,original)
  assert.equal(g.byte(table+32),17)
  assert.equal(g.ptr(table+24),98304)
  assert.equal(swiftCall(g,swift.dictionary_slots,table),slots)
  const index=slots-1
  g.put(table+16,1)
  g.put8(table+64+(index>>3),128)
  g.put(g.ptr(table+48)+16*index,...g.pair('last'))
  g.put(g.ptr(table+56)+8*index,7)
  assert.deepEqual({...g.dictionary(table,8,p=>g.ptr(p))},{last:7})
})

test('invalid witness strides fail before Swift storage allocation can wrap or alias another buffer',t=>{
  const {g,allocate,wide}=fixture(t)
  const key='[_DictionaryStorage]y[Wide]SSG'
  for(const stride of [0,0x400001,0x4000000000000000n]) {
    g.put(g.ptr(wide-8)+72,stride)
    assert.throws(()=>allocate(key),/Invalid Swift collection stride/)
  }
  assert.equal(swiftCall(g,swift.make_dictionary,wide,4,16,0),0)
})
