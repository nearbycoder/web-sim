import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { Views } from '../runtime/ios/views.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc=await MUnicorn(),oil=await loadOil(await readFile('public/ios.wasm'))
const image=arm64Fixture(words=>words(0x200,0xd65f03c0))
const count='_$s10Foundation4DataV5countSivg'
const append='_$s10Foundation4DataV6appendyyACF'
const raw='_$s10Foundation4DataV15_RepresentationO6append10contentsOfySW_tF'
const replace='_$s10Foundation4DataV15_RepresentationO15replaceSubrange_4with5countySnySiG_SVSgSitF'
const slice='_$s10Foundation4DataV15_RepresentationOyACSnySiGcig'
const copy='_$s10Foundation4DataV7subdata2inACSnySiG_tF'
const make=(n,seed=1)=>Uint8Array.from({length:n},(_,i)=>(i*127+seed*31+(i>>>9))&255)
function fixture(t) {
  const g=new Views(uc,image,{oil})
  t.after(()=>g.close())
  const out=g.alloc(16),bytes=g.alloc(32768)
  const call=(name,...args)=>g.call(g.symbol(name),{20:out,...args}).slice(0,2)
  const pair=()=>[g.word(out),g.word(out+8)]
  const read=()=>g.data(...pair())
  return {g,pair,out,bytes,call,read}
}

test('Data.count reads validated lengths without copying a large payload into JavaScript',t=>{
  const {g,call}=fixture(t)
  const pair=g.dataPair(make(1024*1024))
  const short=g.dataPair(make(14))
  const indirect=Number(pair[1]&0x3fffffffffffffffn)
  assert.throws(()=>g.dataPair(make(20),19),/Invalid Data storage capacity/)
  assert.throws(()=>g.dataPair(make(20),0x1000001),/exceeds the transfer limit/)
  t.mock.method(g,'read',()=>assert.fail('count should not read a payload'))
  for(const [value,n] of [[pair,1048576],[short,14],[[0,0],0],[[0,0xc000000000000000n],0]])
    assert.equal(Number(call(count,...value)[0]),n)
  assert.equal(call(count,...call(slice,7,999,...pair))[0],992n)
  g.put(indirect+24,1048575)
  assert.throws(()=>call(slice,7,999,...pair),/Data slice out of range/)
  g.put(indirect+24,1048576)
  assert.throws(()=>call(slice,7,999,pair[0],0x400000000000007bn),/Data slice out of range/)
  g.put(indirect+16,g.heapEnd-1)
  assert.throws(()=>call(slice,0,2,...pair),/Invalid guest read/)
  assert.throws(()=>call(count,...pair),/Invalid guest read/)
  assert.throws(()=>call(count,0,15n<<48n),/Unsupported Foundation.Data/)
  assert.throws(()=>call(count,0,0x400000000000007bn),/Unsupported Foundation.Data/)
})

test('Oil appends inline, indirect and raw byte ranges across both inline and CPU transfer boundaries',t=>{
  const {g,bytes,call,out,pair,read}=fixture(t)
  for(const length of [0,1,7,8,13,14,15,16,4095,4096,4097,12000]) {
    const original=make(length),value=g.dataPair(original)
    for(const n of [0,1,8,14,15,4097]) {
      const extra=make(n,2),data=g.dataPair(extra)
      const expected=Uint8Array.from([...original,...extra])
      g.put(out,...value)
      call(append,...data)
      assert.deepEqual(read(),expected)
      assert.equal(Number(call(count,...pair())[0]),expected.length)
      g.write(bytes,extra)
      g.put(out,...value)
      call(raw,bytes,bytes+n)
      assert.deepEqual(read(),expected)
      assert.deepEqual(g.data(...value),original)
    }
  }
})

test('deterministic Data replacement and slicing match a byte-array oracle with nullable sources',t=>{
  const {g,bytes,call,out,pair,read}=fixture(t)
  let seed=211
  const next=n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%n}
  for(let i=0;i<300;i++) {
    const length=next(i%4?23:9000)
    const input=make(length,i),first=next(length+1),end=first+next(length-first+1)
    const extra=make(next(i%4?17:3000),i+1)
    const source=g.dataPair(input)
    g.put(out,...source)
    g.write(bytes,extra)
    const nil=next(4)===1
    call(replace,first,end,nil?0:bytes,extra.length)
    const expected=Uint8Array.from([...input.slice(0,first),...(nil?new Uint8Array(extra.length):extra),...input.slice(end)])
    assert.deepEqual(read(),expected)
    assert.deepEqual(g.data(...source),input)
    const lower=next(expected.length+1),upper=lower+next(expected.length-lower+1)
    for(const operation of [slice,copy])
      assert.deepEqual(g.data(...call(operation,lower,upper,...pair())),expected.slice(lower,upper))
  }
})

test('Data growth respects sibling slices, nonzero origins and overlapping replacement sources',t=>{
  const {g,call,out,pair,read}=fixture(t)
  const original=make(32),value=g.dataPair(original,64)
  const object=Number(value[1]&0x3fffffffffffffffn),base=g.ptr(object+16)
  g.put(out,...value)
  call(append,...value)
  assert.deepEqual(read(),Uint8Array.from([...original,...original]))
  assert.equal(pair()[1],value[1])
  assert.deepEqual(g.data(...value),original)
  const section=call(slice,8,24,...value)
  g.put(out,...section)
  call(replace,11,22,base+6,5)
  assert.deepEqual(read(),Uint8Array.from([...original.slice(8,11),...original.slice(6,11),...original.slice(22,24)]))
  assert.equal(pair()[0]&0xffffffffn,8n)
  assert.deepEqual(g.data(...section),original.slice(8,24))
  call(append,...value)
  assert.equal(pair()[0]&0xffffffffn,8n)
  assert.deepEqual(g.data(...call(copy,18,50,...pair())),original)
  assert.throws(()=>call(replace,1,2,0,2),/Invalid Data replacement/)
  assert.throws(()=>call(raw,base+1,base),/Invalid Data append/)
})

test('storage initialization records only initialized bytes and rejected writes leave the original pair intact',t=>{
  const {g,bytes,out,call,pair,read}=fixture(t)
  const init='_$s10Foundation13__DataStorageC5bytes6length4copy11deallocator6offsetACSvSg_SiSbySv_SitcSgSitcfc'
  const storage=g.alloc(64),data=make(13087)
  g.write(bytes,data)
  g.call(g.symbol(init),{0:bytes,1:data.length,5:17,20:storage})
  assert.deepEqual([g.ptr(storage+24),g.ptr(storage+32),g.ptr(storage+40)],[data.length,data.length,17])
  const value=[17n|BigInt(data.length+17)<<32n,0x4000000000000000n|BigInt(storage)]
  g.put(out,...value)
  assert.deepEqual(read(),data)
  for(const [name,...args] of [[replace,18,17,bytes,1],[replace,17,18,bytes,0x1000001],
    [replace,17,19,g.heapEnd-4,6],[raw,0,6],[replace,17,19,bytes,0x1000000]]) {
    assert.throws(()=>call(name,...args),/Invalid|exceeds/)
    assert.deepEqual(pair(),value)
    assert.deepEqual(read(),data)
  }
  const cap='_$s10Foundation13__DataStorageC8capacityACSi_tcfc'
  assert.throws(()=>g.call(g.symbol(init),{0:g.heapEnd-8,1:32768,5:0,20:storage}),/Invalid guest read/)
  assert.throws(()=>g.call(g.symbol(cap),{0:0x1000001,20:storage}),/exceeds the transfer limit/)
  assert.deepEqual(read(),data)
  g.call(g.symbol(cap),{0:256,20:storage})
  assert.equal(g.ptr(storage+24),256)
  assert.equal(g.ptr(storage+32),0)
})

test('Data._copyContents copies inline and sliced payloads into a mutable buffer and advances its iterator',t=>{
  const {g}=fixture(t)
  const copyContents=g.symbol('_$s10Foundation4DataV13_copyContents12initializingAC8IteratorV_SitSrys5UInt8VG_tF')
  const iterOut=g.alloc(32),buf=g.alloc(64)
  // Inline payload (5 bytes)
  const small=Uint8Array.of(10,20,30,40,50)
  const [sa,sb]=g.dataPair(small)
  assert.equal(g.call(copyContents,[iterOut,buf,3,sa,sb])[0],3n)
  assert.deepEqual([...g.read(buf,3)],[10,20,30])
  assert.deepEqual([g.word(iterOut),g.word(iterOut+8),g.word(iterOut+16)],[sa,sb,3n])
  // Out-of-line sliced payload with non-zero origin
  const large=Uint8Array.from({length:44},(_,i)=>i+1)
  const storage=g.alloc(48),raw=g.alloc(44)
  g.write(raw,large)
  g.call(g.symbol('_$s10Foundation13__DataStorageC5bytes6length4copy11deallocator6offsetACSvSg_SiSbySv_SitcSgSitcfc'),
    {0:raw,1:44,5:7,20:storage})
  const la=7n|(51n<<32n),lb=0x4000000000000000n|BigInt(storage)
  assert.equal(g.call(copyContents,[iterOut,buf,64,la,lb])[0],44n)
  assert.deepEqual(g.read(buf,44),large)
  assert.deepEqual([g.word(iterOut),g.word(iterOut+8),g.word(iterOut+16)],[la,lb,51n])
  assert.equal(g.call(copyContents,[iterOut,0,10,la,lb])[0],0n)
  assert.equal(g.word(iterOut+16),7n)
})
