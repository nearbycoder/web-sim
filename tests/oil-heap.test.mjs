import { test } from 'node:test'
import assert from 'node:assert/strict'
import { GuestArena } from '../runtime/ios/arena.mjs'

const base=2**33,capacity=2**26
const fresh=()=>new GuestArena(base,capacity)
function sweep(heap){
  heap.begin_sweep()
  const gaps=[]
  for(let size;(size=heap.next_gap());)gaps.push([heap.gap_start(),size])
  return {gaps,reclaimed:heap.finish_sweep()}
}

test('the Oil allocation index preserves exact lengths, empty values and one-past pointers',()=>{
  const {heap,allocations}=fresh()
  const sizes=[0,1,15,16,17,1023,1024,1025,65533,65534,65535,65536,65537,131072]
  const blocks=sizes.map(n=>heap.allocate(n,16))
  assert.equal(allocations.size,sizes.length)
  assert.equal(allocations.get(base-1),undefined)
  assert.equal(allocations.get(NaN),undefined)
  for (const [i,p] of blocks.entries()) {
    const length=sizes[i]
    assert.equal(allocations.get(p),length)
    assert.equal(allocations.get(p+1),undefined)
    assert.equal(heap.owner(p),p)
    if(length)assert.equal(heap.owner(p+length-1),p)
    const end=p+length,next=blocks[i+1]
    assert.equal(heap.owner(end),end===next?next:p)
    if(next===undefined||end+1<next)assert.equal(heap.owner(end+1),0)
    assert.equal(heap.mark(p+Math.floor(length/2)),p)
    assert.equal(heap.mark(p),0)
  }
  assert.deepEqual(sweep(heap),{gaps:[],reclaimed:0})
  const used=heap.used()
  assert.deepEqual(sweep(heap),{gaps:[[base,used]],reclaimed:sizes.reduce((a,b)=>a+b,0)})
  assert.equal(heap.used(),0)
  assert.equal(allocations.size,0)
})

test('a zeroed span can be divided and reused without reviving stale boundary pointers',()=>{
  const {heap:s}=fresh()
  const a=s.allocate(64,16),gap=s.allocate(131072,16),b=s.allocate(1,16)
  assert.equal(s.owner(gap+65536),gap)
  s.mark(a);s.mark(b)
  assert.deepEqual(sweep(s),{gaps:[[gap,131072]],reclaimed:131072})
  assert.equal(s.allocate(1,16),gap)
  assert.equal(s.owner(gap+65536),0)
  const large=s.allocate(65534,16)
  assert.equal(large,gap+16)
  assert.equal(s.owner(large+65534),large)
  assert.equal(s.owner(large+65535),0)
  assert.equal(s.owner(large+65536),0)
  assert.equal(s.mark(large+65533),large)
  assert.equal(s.mark(b),b)
  assert.equal(sweep(s).reclaimed,65)
  assert.equal(s.owner(gap),0)
  assert.equal(s.owner(large+65534),large)
})

test('a full 64 MiB allocation keeps the final interior and one-past pointer in bounds',()=>{
  const {heap:s}=fresh()
  assert.equal(s.allocate(capacity,16),base)
  assert.equal(s.allocate(0,16),0)
  assert.equal(s.owner(base+capacity-1),base)
  assert.equal(s.owner(base+capacity),base)
  assert.equal(s.owner(base+capacity+1),0)
  assert.equal(s.mark(base+capacity),base)
  assert.equal(sweep(s).reclaimed,0)
  assert.equal(sweep(s).reclaimed,capacity)
  assert.equal(s.allocate(1,16),base)
  assert.equal(s.allocate(1,capacity/2),base+capacity/2)
  assert.equal(s.owner(base+4096),0)
  assert.equal(s.owner(base+capacity/2),base+capacity/2)
})

test('a guest transfer failure discards marks and unverified free spans before reuse',()=>{
  const arena=fresh(),{allocations,heap}=arena
  const a=heap.allocate(64,16),b=heap.allocate(16,16),c=heap.allocate(64,16),d=heap.allocate(16,16)
  const vm={
    allocations,objects:new Map([[a,{title:'retired'}],[c,{}]]),image:{segments:[]},
    get next(){return base+heap.used()},
    visitRegisters(visit){visit(a);throw new Error('interrupted read')},
    visitHeapPointers(){},write(){},
  }
  assert.throws(()=>arena.collect(vm,[],true),/interrupted read/)
  assert.equal(allocations.size,4)
  let writes=0
  vm.visitRegisters=visit=>{visit(b);visit(d)}
  vm.write=()=>{if(++writes===2)throw new Error('interrupted clear')}
  assert.throws(()=>arena.collect(vm,[],true),/interrupted clear/)
  assert.equal(vm.objects.size,2)
  assert.equal(allocations.size,4)
  assert.equal(heap.allocate(16,16),d+16)
  const calls=[]
  vm.write=(p,zero)=>calls.push([p,zero.length])
  assert.equal(arena.collect(vm,[],false),true)
  assert.deepEqual(calls,[[a,64],[c,64],[d+16,16]])
  assert.equal(vm.objects.size,0)
  assert.equal(allocations.size,2)
  assert.equal(allocations.get(b),16)
  assert.equal(allocations.get(d),16)
  assert.equal(arena.stats.reclaimed,144)
})

test('mixed alignments and reused blocks agree with an independent sorted list of active ranges',()=>{
  const {heap}=fresh()
  let seed=29871,blocks=[]
  const random=n=>(seed=(Math.imul(seed,1664525)+1013904223)>>>0)%n
  const sizes=[0,1,15,16,17,1023,1024,1025,65533,65534,65535,65536,65537,131072]
  for (let round=0;round<20;round++) {
    for(let i=0;i<150;i++){
      const size=i%9===0?sizes[random(sizes.length)]:random(1580)
      const alignment=i%11===0?2**random(16):16
      const p=heap.allocate(size,alignment)
      assert.ok(p>=base)
      assert.equal(p%Math.max(16,alignment),0)
      blocks.push({p,size})
    }
    blocks.sort((a,b)=>a.p-b.p)
    const live=[],gaps=[]
    let cursor=base,reclaimed=0
    for (const [i,block] of blocks.entries()) {
      const {p,size}=block,next=blocks[i+1]?.p
      assert.ok(!next||next>=p+Math.max(size,1))
      assert.equal(heap.allocation(p),size+1)
      const ptr=p+random(Math.max(size,1))
      assert.equal(heap.owner(ptr),p)
      assert.equal(heap.owner(p+size),next===p+size?next:p)
      if (next>p+size+1) assert.equal(heap.owner(p+size+1),0)
      if(random(3)===0) {
        assert.equal(heap.mark(ptr),p)
        if(cursor<p)gaps.push([cursor,p-cursor])
        cursor=p+Math.max(16,Math.ceil(size/16)*16)
        live.push(block)
      } else reclaimed+=size
    }
    const oldTop=base+heap.used()
    if(cursor<oldTop)gaps.push([cursor,oldTop-cursor])
    assert.deepEqual(sweep(heap),{gaps,reclaimed})
    assert.equal(base+heap.used(),Math.min(oldTop,cursor))
    assert.equal(heap.block_count(),live.length)
    blocks=live
  }
})

test('references enqueue each object once through cycles, later visits and distant buckets',()=>{
  const a=fresh(),b=fresh()
  assert.notEqual(a.pointerBytes.buffer,b.pointerBytes.buffer)
  const {heap}=a
  const blocks=Array.from({length:160},(_,i)=>heap.allocate(i%3===0?27:16,16))
  const first=blocks[0],later=blocks[1],last=blocks.at(-1)
  const bytes=new Uint8Array(65536*2+16),view=new DataView(bytes.buffer)
  for(let i=0;i<bytes.length-7;i+=8)view.setBigUint64(i,BigInt(first),true)
  view.setBigUint64(65533,BigInt(last)|0x8000000000000000n,true)
  a.scanBuffer(bytes)
  assert.equal(heap.next_object(),last)
  assert.equal(heap.object_size(),27)
  assert.equal(heap.mark(last+5),0)
  assert.equal(heap.next_object(),first)
  assert.equal(heap.mark(later),later)
  assert.equal(heap.mark(first),0)
  assert.equal(heap.next_object(),later)
  assert.equal(heap.object_size(),16)
  assert.equal(heap.next_object(),0)
  assert.equal(b.heap.next_object(),0)
  heap.discard_trace()
  for(const p of blocks)heap.mark(p)
  const seen=new Set()
  for(let p;(p=heap.next_object());) {
    assert.equal(seen.has(p),false)
    seen.add(p)
  }
  assert.deepEqual(seen,new Set(blocks))
  assert.equal(sweep(heap).reclaimed,0)
  assert.ok(sweep(heap).reclaimed>0)
})

test('a copied tagged reference only publishes exact aligned handles in the copying guest',()=>{
  const a=fresh(),b=fresh()
  const p=base+32,q=base+48
  for(const arena of [a,b])for(const ref of [p,q])arena.collections.add(ref)
  const bytes=new Uint8Array(65544),view=new DataView(bytes.buffer)
  view.setBigUint64(3,BigInt(q+1),true)
  view.setBigUint64(65532,BigInt(p)|0xc000000000000000n,true)
  a.scanBuffer(bytes,true)
  assert.equal(a.collections.has(p),false)
  assert.ok(a.collections.has(q))
  assert.equal(a.heap.next_object(),0)
  assert.equal(b.collections.size,2)
  assert.equal(a.pointerBytes.some(Boolean),false)
})

test('static records and tagged roots survive chunked clearing of large dead blocks',()=>{
  const arena=fresh(),{heap,allocations}=arena
  const a=heap.allocate(16,16),dead=heap.allocate(1024*1024+16,16)
  const b=heap.allocate(16,16),c=heap.allocate(16,16)
  const objects=new Map([[base-16,{address:a}],[dead+8,{unused:b}],[a+8,{child:b+1}]])
  const writes=[]
  const vm={
    image:{segments:[]},states:new Map([[c,{value:0}]]),
    visitRegisters(visit){visit((0xcafen<<48n)|BigInt(c+4))},
    visitHeapPointers(){},write(p,zero) {
      assert.ok(zero.every(byte=>byte===0))
      writes.push([p,zero.length])
    },
  }
  Object.defineProperty(vm,'objects',{value:objects})
  assert.equal(arena.collect(vm,[],true),true)
  assert.deepEqual(writes,[[dead,524288],[dead+524288,524288],[dead+1048576,16]])
  assert.deepEqual([...objects.keys()],[base-16,a+8])
  assert.equal(allocations.size,3)
  for(const p of [a,b,c])assert.equal(allocations.get(p),16)
  objects.delete(base-16)
  vm.visitRegisters=()=>{}
  assert.equal(arena.collect(vm,[],true),true)
  assert.equal(allocations.size,0)
  assert.equal(objects.size,0)
  assert.equal(vm.states.size,0)
})
