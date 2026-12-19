import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { Arm64 } from '../runtime/ios/cpu.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc=await MUnicorn(),oil=await loadOil(await readFile('public/ios.wasm'))
const load=0x3dc00000,store=0x3d800020,pairLoad=0xad400400,pairStore=0xad000420
const ret=0xd65f03c0,nop=0xd503201f

test('Oil limits vector-heavy copies and leaves short and scalar blocks alone',()=>{
  const code=new Uint32Array(512)
  const scan=()=>oil.translationStops(new Uint8Array(code.buffer),0x1000)
  code.fill(0xf9400000) // ldr x0, [x0]
  assert.equal(scan().size,0)
  code.fill(load,0,47)
  code[47]=ret
  code.fill(pairLoad,48,71)
  assert.equal(scan().size,0)
  code[47]=nop
  assert.deepEqual([...scan()],[[0x1000,0x1000+49*4]])
  code[47]=0x94000000 // bl
  assert.equal(scan().size,0)
  code[71]=pairStore
  assert.deepEqual([...scan()],[[0x1000+48*4,0x1000+72*4]])
})

test('Oil preserves a block across chunk boundaries and resets on the next image',()=>{
  const size=1024*1024,code=new Uint32Array(size+24)
  code[size-25]=ret
  code.fill(load,size-24,size)
  code.fill(store,size)
  assert.deepEqual([...oil.translationStops(new Uint8Array(code.buffer),0)],[[4*(size-24),code.byteLength]])
  assert.equal(oil.translationStops(new Uint8Array(code.buffer,0,16),0).size,0)
  oil.words[2]=1048577n
  assert.throws(()=>oil.run(3n),/oversized ARM64 text chunk/)
})

test('ARM64 vector copies execute across every split without rewriting instructions or registers',t=>{
  const instructions=[
    ...Array.from({length:48},()=>[load,store]).flat(),
    ...Array.from({length:36},()=>[pairLoad,pairStore]).flat(),
    0xd28004a0,ret, // mov x0, #37; ret
  ]
  const binary=arm64Fixture(words=>words(0x200,...instructions))
  const original=binary.slice(),blocks=[]
  const guest=new Arm64(uc,binary,{oil,block:address=>blocks.push(address)})
  t.after(()=>guest.close())
  const source=guest.alloc(32),dest=guest.alloc(32)
  const data=Uint8Array.from({length:32},(_,i)=>i*7)
  guest.write(source,data)
  assert.equal(guest.call(guest.image.entry,{0:source,1:dest})[0],37n)
  assert.deepEqual(guest.read(dest,data.length),data)
  assert.equal(guest.translationStops.size,5)
  for(const stop of guest.translationStops.values())assert.ok(blocks.includes(stop))
  assert.deepEqual(guest.read(guest.image.entry,instructions.length*4),original.slice(0x200,0x200+instructions.length*4))
  assert.deepEqual(binary,original)
})

test('direct branch targets include signed and cross-chunk entries inside an Oil split',()=>{
  const n=32768,base=0x100000000,code=new Uint32Array(n+256)
  const bytes=new Uint8Array(code.buffer)
  const from=n-16,to=n+32
  code.fill(load,from,to)
  code[from-1]=ret
  const branches=new Map()
  for(const [pc,op,bits,shift] of [[from-2,0x14000000,26,0],[to+1,0x94000000,26,0],[to+2,0x54000000,19,5],
    [to+3,0xb5000000,19,5],[to+4,0x36000000,14,5],[to+5,0xb7000000,14,5]]) {
    const delta=from+3-pc
    code[pc]=op|((delta&((1<<bits)-1))<<shift)
    branches.set(base+(pc+1)*4,base+to*4)
  }
  code[to+6]=0x17fffffa // Same candidate page, just past the protected range.
  const stops=oil.translationStops(bytes,base)
  assert.deepEqual(oil.translationBranches(bytes,base,stops),branches)
  assert.equal(oil.translationBranches(bytes,base,new Map()).size,0)
  oil.words[2]=32769n
  assert.throws(()=>oil.run(4n),/oversized ARM64 text chunk/)
})

test('a return into a conditional branch uses the original transfer limit, including the untaken path',t=>{
  // Save the guest caller, call a scalar helper, and TBZ into a SIMD copy
  // without an intervening framework dispatch. The other path skips it.
  const words=[
    0xaa1e03f3,0x94000005,0x360000c2,0xaa1303fe,0xd2800160,ret,
    ret,nop,...Array.from({length:72},()=>[pairLoad,pairStore]).flat(),0xaa1303fe,0xd28004a0,ret,
  ]
  const binary=arm64Fixture(put=>put(0x200,...words))
  const blocks=[]
  const guest=new Arm64(uc,binary,{oil,block:address=>blocks.push(address)})
  t.after(()=>guest.close())
  const src=guest.alloc(32),dest=guest.alloc(32)
  const bytes=Uint8Array.from({length:32},(_,i)=>i+2)
  guest.write(src,bytes)
  const call=flag=>guest.call(guest.image.entry,{0:src,1:dest,2:flag})[0]
  assert.equal(call(1),11n)
  assert.deepEqual(guest.read(dest,32),new Uint8Array(32))
  const [first]=guest.translationStops.values()
  assert.ok(!blocks.includes(first))
  assert.equal(call(0),37n)
  assert.deepEqual(guest.read(dest,32),bytes)
  assert.ok(blocks.includes(first))
  assert.equal(call(1),11n)
})

test('a helper can dispatch an import before returning directly into a long vector copy',t=>{
  const binary=arm64Fixture(put=>{
    // Save LR, BL to a helper at 0x600, then immediately enter the copy.
    put(0x200,0xaa1e03f3,0x940000ff,...Array.from({length:72},()=>[pairLoad,pairStore]).flat(),
      0xaa1303fe,0xd28004a0,ret)
    // mov x20,lr / blr x2 / mov lr,x20 / ret
    put(0x600,0xaa1e03f4,0xd63f0040,0xaa1403fe,ret)
  })
  const blocks=[]
  const guest=new Arm64(uc,binary,{oil,block:address=>blocks.push(address)})
  t.after(()=>guest.close())
  const src=guest.alloc(32),dest=guest.alloc(32),helper=guest.symbol('fixture.witness')
  const bytes=Uint8Array.from({length:32},(_,i)=>255-i)
  guest.write(src,bytes)
  let calls=0
  guest.dispatch=name=>{assert.equal(name,'fixture.witness');calls++}
  assert.equal(guest.call(guest.image.entry,[src,dest,helper])[0],37n)
  assert.equal(calls,1)
  assert.deepEqual(guest.read(dest,32),bytes)
  for(const stop of guest.translationStops.values())assert.ok(blocks.includes(stop))
  assert.equal(guest.returnLimits,undefined)
})

test('a pending BL return survives nested BLR splits, exceptions and reuse of the child frame',t=>{
  const copy=Array.from({length:72},()=>[pairLoad,pairStore]).flat()
  const binary=arm64Fixture(put=>{
    // The outer helper at 0xa00 dispatches before returning directly into
    // the first copy. The inner copy starts right after a framework BLR.
    put(0x200,0xaa1e03f3,0x940001ff,...copy,0xaa1303fe,0xd28004a0,ret)
    put(0x600,0xaa1e03f3,0xd63f0040,...copy,0xaa1303fe,0xd2800160,ret)
    put(0xa00,0xaa1e03f4,0xd63f0040,0xaa1403fe,ret)
  })
  const blocks=[]
  const guest=new Arm64(uc,binary,{oil,block:(pc,size)=>blocks.push([pc,size])})
  t.after(()=>guest.close())
  const {entry}=guest.image,child=entry+0x400
  const outer=guest.symbol('outer'),inner=guest.symbol('inner')
  const src=guest.alloc(32),dest=guest.alloc(32),src2=guest.alloc(32),dest2=guest.alloc(32)
  guest.write(src,new Uint8Array(32).fill(17))
  guest.write(src2,new Uint8Array(32).fill(33))
  let fail
  guest.dispatch=name=>{
    if(name==='inner') {
      assert.equal(guest.depth,2)
      if(fail)throw new Error('interrupted child')
    } else {
      assert.equal(name,'outer')
      fail=true
      assert.throws(()=>guest.call(child,[src2,dest2,inner]),/interrupted child/)
      fail=false
      assert.equal(guest.call(child,[src2,dest2,inner])[0],11n)
    }
  }
  assert.equal(guest.call(entry,[src,dest,outer])[0],37n)
  assert.deepEqual(guest.read(dest,32),guest.read(src,32))
  assert.deepEqual(guest.read(dest2,32),guest.read(src2,32))
  assert.equal(guest.translationStops.size,12)
  for(const stop of guest.translationStops.values())assert.ok(blocks.some(([pc])=>pc===stop))
  assert.equal(blocks.filter(([pc])=>pc===entry).length,1)
  assert.equal(blocks.filter(([pc])=>pc===child).length,2)
  assert.equal(guest.blocks,blocks.length)
  assert.equal(guest.instructions,blocks.reduce((sum,[,size])=>sum+size/4,0))
  assert.deepEqual(guest.trace.map(({name,depth})=>[name,depth]),[['outer',1],['inner',2],['inner',2]])
  assert.equal(guest.depth,0)
})

test('aliased split and branch PCs do not cause a premature Unicorn restart',t=>{
  // The sparse key filter indexes the low 16 bits of a word offset. Place
  // unrelated one-block functions exactly 65536 instructions farther on.
  const delta=65536*4
  const binary=new Uint8Array(delta+4096)
  binary.set(arm64Fixture(put=>put(0x200,0x14000001,...Array(48).fill(load),ret)))
  const header=new DataView(binary.buffer)
  header.setUint32(64,binary.length,true) // __TEXT vmsize
  header.setUint32(80,binary.length,true) // __TEXT filesize
  header.setUint32(delta+0x200,ret,true)
  header.setUint32(delta+0x204,0xd2800540,true)
  header.setUint32(delta+0x208,ret,true)
  const guest=new Arm64(uc,binary,{oil})
  t.after(()=>guest.close())
  const starts=t.mock.method(uc,'_uc_emu_start')
  const pc=guest.image.entry+delta
  assert.equal(guest.call(pc,[7])[0],7n)
  assert.equal(guest.call(pc+4)[0],42n)
  assert.equal(starts.mock.callCount(),2)
  for(const call of starts.mock.calls)assert.equal(call.arguments[2],BigInt(guest.returnAddress))
})

test('a BL entering one split retains the distinct return limit for the following copy',t=>{
  const copy=Array.from({length:48},()=>[pairLoad,pairStore]).flat()
  const binary=arm64Fixture(put=>{
    // BL jumps into the helper's first split. LR points to the first
    // instruction of a different long copy in the caller.
    put(0x200,0xaa1e03f3,0x940000ff,...copy,0xaa1303fe,0xd28004a0,ret)
    put(0x5fc,ret,...copy,ret)
  })
  const starts=t.mock.method(uc,'_uc_emu_start')
  const guest=new Arm64(uc,binary,{oil})
  t.after(()=>guest.close())
  const {entry}=guest.image,helper=entry+0x400
  const src=guest.alloc(32),dest=guest.alloc(32)
  guest.write(src,new Uint8Array(32).fill(61))
  assert.equal(guest.call(entry,[src,dest])[0],37n)
  assert.deepEqual(guest.read(dest,32),guest.read(src,32))
  const stops=starts.mock.calls.map(call=>Number(call.arguments[2]))
  assert.equal(guest.translationStops.size,8)
  assert.equal(stops[0],guest.returnAddress)
  assert.equal(stops[1],guest.translationStops.get(helper))
  assert.ok(stops.indexOf(guest.translationStops.get(entry+8))>1)
  for(const stop of guest.translationStops.values())assert.ok(stops.includes(stop))
  assert.equal(guest.instructions,2+copy.length*2+4)
})
