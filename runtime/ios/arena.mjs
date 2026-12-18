// Nonmoving guest heap. The ARM64 adapter uses a 64 MiB range beginning at
// 0x2_00000000, so a pointer (including Swift's tagged String/Data storage)
// has 02 00 in bytes 4 and 5. Packed fields can be unaligned.
const MiB = 1024*1024
const zero = new Uint8Array(512*1024)
const pad = n => Math.ceil(Math.max(n,1)/16)*16
const internal = new Set(['uc','cpu','image','oil','options','arena','allocations','next','heapEnd',
  'names','symbols','hooks','contexts','traceFrames','clearBuffer','objects','states'])

// Scan copies already on the host. Search for the fixed heap prefix in
// native code and accept tagged upper bits, even for packed, unaligned fields.
export function visitGuestPointers(bytes,base,visit) {
  for (let i=bytes.indexOf(2,4);i>=0 && i+1<bytes.length;i=bytes.indexOf(2,i+1)) {
    if (bytes[i+1] || bytes[i-1]>=4) continue
    const off=bytes[i-4]|bytes[i-3]<<8|bytes[i-2]<<16|bytes[i-1]<<24
    visit(base+off)
  }
}

export class GuestArena {
  constructor(base,capacity) {
    this.base = base
    this.capacity = capacity
    this.bins = []
    this.available = this.debt = 0
    this.threshold = 20*MiB
    this.stats = { collections:0, reclaimed:0, ms:0 }
  }
  add(start,size) {
    if (size<16) return
    const k = 31-Math.clz32(size)
    const bin = this.bins[k] ??= []
    bin.push({start,size})
    this.available += size
  }
  take(bytes,alignment) {
    const size = pad(bytes)
    this.debt += size
    if (this.available<size || alignment!==16) return 0
    for (let k=31-Math.clz32(size);k<this.bins.length;k++) {
      const bin = this.bins[k]
      if (!bin) continue
      for (let i=bin.length-1;i>=0;i--) {
        const slot=bin[i]
        if (slot.size<size) continue
        bin[i]=bin[bin.length-1]
        bin.pop()
        this.available-=slot.size
        this.add(slot.start+size,slot.size-size)
        return slot.start
      }
    }
    return 0
  }
  collect(vm,regions,force) {
    // Only called after the previous controls have been retired and before
    // the next guest callback starts. Opaque JS closures may still hold an
    // old address. Explicit Swift task/continuation frames are traced below.
    if (vm.depth || vm.currentTask || vm.waiters?.some(w=>typeof w.complete==='function' && !Array.isArray(w.roots)) ||
        vm.workQueue?.some(w=>typeof w==='function') || (!force && this.debt<this.threshold)) return false
    const t = performance.now()
    const {base} = this
    const top = vm.next
    const starts = [...vm.allocations.keys()].sort((a,b)=>a-b)
    const marked = new Set(), seen = new Set(), hosts = [], queue = []
    const side = new Map()
    // Interior pointers are common in value buffers and closure captures.
    function owner(p) {
      if (vm.allocations.has(p)) return p
      let lo=0,hi=starts.length
      while (lo<hi) {
        const mid=(lo+hi)>>>1
        if (starts[mid]<=p) lo=mid+1
        else hi=mid
      }
      const a=starts[lo-1]
      return a!==undefined && p<=a+vm.allocations.get(a)?a:0
    }
    function mark(p) {
      if (p<base || p>top || marked.has(p)) return
      const addr=owner(p)
      if (addr && !marked.has(addr)) {
        marked.add(addr)
        queue.push(addr)
      }
    }
    function visit(value) {
      if (typeof value==='number') mark(value)
      else if (typeof value==='bigint') mark(Number(value&0xffffffffffffn))
      else if (value && typeof value==='object' && !seen.has(value)) {
        seen.add(value)
        hosts.push(value)
      }
    }
    // Object and state tables supply side data for a live address. Their
    // keys alone must not keep every previous frame alive. Static objects
    // outside the managed heap remain roots.
    for (const index of [vm.objects,vm.states]) if (index) {
      for (const [p,value] of index) {
        const addr=p>=base && p<top && owner(p)
        if (!addr) visit(value)
        else {
          if (!side.has(addr)) side.set(addr,[])
          side.get(addr).push({index,p,value})
        }
      }
    }
    for (const [name,value] of Object.entries(vm)) if (!internal.has(name)) visit(value)
    vm.visitRegisters(visit)
    for (const [addr,length] of regions) vm.visitHeapPointers(addr,length,mark)
    for (const seg of vm.image.segments) {
      if (seg.name!=='__PAGEZERO' && !(seg.protection&4)) vm.visitHeapPointers(seg.addr,seg.size,mark)
    }
    while (queue.length || hosts.length) {
      while (hosts.length) {
        const o=hosts.pop()
        if (o instanceof Map) o.forEach((v,k)=>{visit(k);visit(v)})
        else if (o instanceof Set || Array.isArray(o)) o.forEach(visit)
        else if (ArrayBuffer.isView(o)) visitGuestPointers(new Uint8Array(o.buffer,o.byteOffset,o.byteLength),base,mark)
        else if (o instanceof ArrayBuffer) visitGuestPointers(new Uint8Array(o),base,mark)
        else for (const field of Object.values(o)) visit(field)
      }
      while (queue.length) {
        const p=queue.pop()
        vm.visitHeapPointers(p,vm.allocations.get(p),mark)
        for (const item of side.get(p)||[]) visit(item.value)
      }
    }
    // Rebuild free runs between survivors. No live address changes. Clear
    // storage before reuse, just as freshly mapped guest pages start zeroed.
    this.bins=[]
    this.available=0
    let cursor=base,reclaimed=0
    const free=end=>{
      for (let p=cursor;p<end;p+=zero.length) vm.write(p,zero.subarray(0,Math.min(zero.length,end-p)))
    }
    for (const p of starts) {
      const size=vm.allocations.get(p)
      if (!marked.has(p)) {
        for (const {index,p:key} of side.get(p)||[]) index.delete(key)
        vm.allocations.delete(p)
        reclaimed+=size
        continue
      }
      if (cursor<p) {
        free(p)
        this.add(cursor,p-cursor)
      }
      cursor=p+pad(size)
    }
    free(top)
    vm.next=Math.min(cursor,top)
    this.debt=0
    this.threshold=Math.max(MiB,Math.min(16*MiB,(this.capacity-(vm.next-base)+this.available)/2))
    this.stats.collections++
    this.stats.reclaimed+=reclaimed
    this.stats.ms+=performance.now()-t
    return true
  }
}
