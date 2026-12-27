import makeArena from '../wasm/arena.mjs'
import { zeroBuffer as zero } from './oil.mjs'

export class GuestArena {
  constructor(base,capacity) {
    this.base = base
    this.capacity = capacity
    this.heap = makeArena()
    const {heap}=this
    heap.initialize(base,capacity)
    const start=heap.scan_buffer()
    this.pointerBytes=heap.bytes.subarray(start,start+65536)
    this.pointerWords=new Int32Array(this.pointerBytes.buffer,this.pointerBytes.byteOffset,16384)
    // Swift adapters only need read access to active allocation lengths.
    const link=p=>Number.isSafeInteger(p)?heap.allocation(p):0
    this.allocations={
      get(p){const n=link(p);return n?n-1:undefined},
      has:p=>link(p)!==0,get size(){return heap.block_count()},
    }
    // A raw retain can keep every bit of the guest's tagged register.
    // Other callers already have unboxed, safe integer addresses.
    this.collections={
      add:heap.acquired,has:heap.unique,delete:heap.publish,retain:heap.raw.publish,
      clear:heap.clear_ownership,get size(){return heap.fresh_count()},
    }
    this.stats = { collections:0, reclaimed:0, ms:0 }
  }
  get usedBytes() { return this.heap.used() }
  memory() { return { usedBytes: this.heap.used(), capacityBytes: this.capacity } }
  scan(length,copy=false) {
    try { this.heap.scan_pointers(length,copy) }
    finally { this.pointerBytes.fill(0,0,length) }
  }
  // Carry five bytes so every unaligned six-byte address is examined once.
  scanBuffer(bytes,copy=false) {
    for(let i=0;i+6<=bytes.length;i+=65531) {
      const chunk=bytes.subarray(i,i+65536)
      this.pointerBytes.set(chunk)
      this.scan(chunk.length,copy)
    }
  }
  collect(vm,regions,force) {
    // Only called after the previous controls have been retired and before
    // the next guest callback starts. Opaque JS closures may still hold an
    // old address. Explicit Swift task/continuation frames are traced below.
    if (!force && !this.heap.due()) return false
    if (vm.depth || vm.currentTask || vm.waiters?.some(w=>typeof w.complete==='function' && !Array.isArray(w.roots)) ||
        vm.workQueue?.some(w=>typeof w==='function')) return false
    const t = performance.now()
    const {heap}=this
    this.collections.clear()
    let side,reclaimed
    try {
      side=this.trace(vm,regions)
      heap.begin_sweep()
      for(let n;(n=heap.next_clear(zero.length));)vm.write(heap.clear_start(),zero.subarray(0,n))
      reclaimed=heap.finish_sweep()
    } catch (error) {
      heap.discard_trace()
      throw error
    }
    // Remove opaque side objects only after all guest writes succeeded.
    for (const entries of side.values()) for (const {index,p} of entries) index.delete(p)
    this.stats.collections++
    this.stats.reclaimed+=reclaimed
    this.stats.ms+=performance.now()-t
    return true
  }
  trace(vm,regions) {
    const {heap,base}=this
    const seen=new Set(),hosts=[],side=new Map()
    function visit(value) {
      if(typeof value==='number') {
        if(value>=base&&Number.isSafeInteger(value))heap.mark(value)
      } else if(typeof value==='bigint')heap.raw.mark_tagged(value)
      else if (value && typeof value==='object' && !seen.has(value)) {
        seen.add(value)
        hosts.push(value)
      }
    }
    for(const index of [vm.objects,vm.states])if(index)for(const [p,value] of index) {
      const owner=Number.isSafeInteger(p)&&heap.side_owner(p)
      if(!owner)visit(value)
      else {
        if(!side.has(owner))side.set(owner,[])
        side.get(owner).push({index,p,value})
      }
    }
    for(const [name,root] of Object.entries(vm))if(name.length>32||heap.strong_root(name))visit(root)
    vm.visitRegisters(visit)
    if(!regions)vm.visitMemoryRoots()
    else {
      for(const [addr,length] of regions)vm.visitHeapPointers(addr,length)
      for(const seg of vm.image.segments) {
        if(seg.name!=='__PAGEZERO'&&!(seg.protection&4))vm.visitHeapPointers(seg.addr,seg.size)
      }
    }
    for (;;) {
      while (hosts.length) {
        const o=hosts.pop()
        if (o instanceof Map) o.forEach((v,k)=>{visit(k);visit(v)})
        else if (o instanceof Set || Array.isArray(o)) o.forEach(visit)
        else if (ArrayBuffer.isView(o)) this.scanBuffer(new Uint8Array(o.buffer,o.byteOffset,o.byteLength))
        else if (o instanceof ArrayBuffer) this.scanBuffer(new Uint8Array(o))
        else for (const field of Object.values(o)) visit(field)
      }
      const p=heap.next_object()
      if(!p)break
      vm.visitHeapPointers(p,heap.object_size())
      const entries=side.get(p)
      if(entries) {
        for (const item of entries) visit(item.value)
        side.delete(p)
      }
    }
    return side
  }
}
