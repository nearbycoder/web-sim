import { align, hex, parseImage } from './image.mjs'
import { GuestArena } from './arena.mjs'

// The guest sees separate ARM64 virtual addresses. A branch to the (non-
// executable) dyld symbol arena yields to the host, including indirect calls
// through value witnesses. Guest code never receives a host function pointer.
const host = 0x180000000, hostSize = 0x800000
const heap = 0x200000000, heapSize = 0x4000000
const stack = 0x300000000, stackSize = 0x800000
const end = host + 0x40
const scratchBytes = 4096
const decoder = new TextDecoder(), encoder = new TextEncoder()
export class Arm64 {
  constructor(uc, input, options={}) {
    this.image = parseImage(input)
    this.options = options
    this.oil = options.oil
    this.uc = uc
    this.cpu = new uc.Unicorn(uc.ARCH_ARM64,uc.MODE_ARM)
    this.regs = Array.from({length:31},(_,i)=>uc['ARM64_REG_X'+i])
    this.symbols = new Map()
    this.names = new Map()
    this.allocations = new Map()
    this.arena = new GuestArena(heap,heapSize)
    this.next = heap
    this.returnAddress = end
    this.depth = 0
    this.blocks = this.instructions = this.calls = 0
    this.traceFrames = []
    this.traceCursor = 0
    this.hooks = []
    this.contexts = []
    this.begin()
    try {
      const {image,cpu} = this
      // The pinned Unicorn.js Wasm provider exports the C API. Keep one
      // aligned host transfer slot per CPU, outside guest address space.
      this.scratch = uc._malloc(scratchBytes)
      if (!this.scratch) throw new Error('Could not allocate CPU transfer buffer')
      this.handle = uc.getValue(cpu.handle_ptr,'*')
      const data = image.link(name=>this.symbol(name),this.oil)
      const text=image.sections.get('__text')
      const start=(text?.addr??image.entry)-image.base
      const limit=text?start+text.size:image.segments.find(s=>s.name==='__TEXT').length
      const code=data.subarray(start,limit)
      this.translationStops=this.oil.translationStops(code,image.base+start)
      const branches=this.oil.translationBranches(code,image.base+start,this.translationStops)
      // A BL or BLR immediately before a long copy may return through a
      // value-witness thunk. The thunk can dispatch to a framework import,
      // so retain its caller's limit across Unicorn entries until it returns.
      const instructions=new DataView(code.buffer,code.byteOffset,code.byteLength)
      for(const [entry,limit] of this.translationStops) {
        const prior=entry-image.base-start-4
        if(prior<0)continue
        const op=instructions.getUint32(prior,true)
        if((op>>>26)===0x25||((op&0xfffffc1f)>>>0)===0xd63f0000)
          branches.set(entry,{direct:branches.get(entry),back:limit})
      }
      cpu.mem_map(image.base,data.length,3)
      // Limit temporary copies inside Emscripten.
      for (let i=0; i<data.length; i+=0x80000) this.write(image.base+i,data.subarray(i,i+0x80000))
      for (const s of image.segments) {
        if (s.name !== '__PAGEZERO' && s.protection & 4) cpu.mem_protect(s.addr,align(s.size,4096),5)
      }
      this.zeroMap(host,hostSize)
      this.zeroMap(stack,stackSize)
      this.heapEnd = heap
      this.reg('SP',stack+stackSize-0x1000)
      this.reg('FP',0)
      this.reg('TPIDRRO_EL0',this.alloc(0x1000))
      this.hooks.push(cpu.hook_add(uc.HOOK_BLOCK,(_,address,bytes)=>{
        // A direct branch can enter the middle of a large transfer sequence
        // without returning to the framework dispatcher. Stop before that
        // branch executes, then resume with the same safe translation limit.
        let entry=branches.size&&branches.get(Number(address)+bytes)
        if(entry&&typeof entry!=='number') {
          const limits=this.returnLimits??=[]
          if(limits.at(-1)!==entry.back)limits.push(entry.back)
          entry=entry.direct||entry.back
        }
        if(entry&&entry!==this.translationLimit){
          this.branchLimit=entry
          cpu.emu_stop()
          return
        }
        this.instructions += bytes / 4
        this.blocks++
        if (this.instructions > this.limit || ((this.blocks & 0x7ff) === 0 && performance.now()>this.deadline)) {
          this.exhausted = true
          cpu.emu_stop()
        }
        if (options.block) options.block(Number(address),bytes)
      }))
      this.hooks.push(cpu.hook_add(uc.HOOK_MEM_READ_UNMAPPED | uc.HOOK_MEM_WRITE_UNMAPPED | uc.HOOK_MEM_WRITE_PROT,(_,kind,address,size)=>{
        this.fault = {kind,address:hex(address),size}
        return false
      }))
    } catch (e) { this.close(); throw e }
  }
  begin() {
    this.deadline = performance.now() + (this.options.timeout ?? 12000)
    this.limit = this.instructions + (this.options.budget ?? 5000000)
    this.maxCalls = this.calls + (this.options.maxCalls ?? 80000)
    this.exhausted = false
  }
  close() {
    if (!this.cpu) return
    const {cpu,uc} = this
    this.cpu = this.uc = null
    try {
      for (const context of this.contexts) cpu.context_free(context)
      for (const hook of this.hooks) cpu.hook_del(hook)
    } finally {
      if (this.scratch) uc._free(this.scratch)
      cpu.close()
    }
  }
  symbol(name) {
    let p = this.symbols.get(name)
    if (!p) {
      p = host + 0x200 + 0x200*this.symbols.size
      if (p + 0x100 >= host + hostSize) throw new Error('Too many framework symbols')
      this.symbols.set(name,p)
      this.names.set(p,name)
    }
    return p
  }
  zeroMap(addr,size) {
    // The Wasm port can reuse previously allocated pages. Guest anonymous
    // mappings must start zeroed, including the symbol and stack regions.
    this.cpu.mem_map(addr,size,3)
    const zero = new Uint8Array(Math.min(size,0x80000))
    for(let i=0;i<size;i+=zero.length) this.write(addr+i,zero.subarray(0,Math.min(size-i,zero.length)))
  }
  alloc(bytes, alignment=16) {
    if (!Number.isSafeInteger(bytes) || bytes<0 || bytes>heapSize) throw new Error('Guest allocation exceeded the heap limit ('+bytes+' bytes)')
    if (!Number.isSafeInteger(alignment) || alignment<1 || alignment>heapSize || alignment&(alignment-1)) throw new Error('Invalid guest alignment')
    const p = this.arena.take(bytes,alignment) || align(this.next,Math.max(alignment,16))
    if (p+Math.max(bytes,1)>heap+heapSize) throw new Error('Guest allocation exceeded the heap limit ('+bytes+' bytes)')
    this.next = Math.max(this.next,p+Math.max(bytes,1))
    this.allocations.set(p,bytes)
    if (this.next>this.heapEnd) {
      const end = align(this.next,0x100000)
      this.zeroMap(this.heapEnd,end-this.heapEnd)
      this.heapEnd = end
    }
    return p
  }
  collectHeap(force=false) {
    return this.arena.collect(this,[[host,hostSize],[stack,stackSize]],force)
  }
  visitRegisters(visit) {
    for (let i=0;i<31;i++) visit(this.reg(i))
    for (const id of ['SP','TPIDR_EL0','TPIDRRO_EL0']) visit(this.reg(id))
    // A register copy of a struct can keep a pointer in either SIMD lane.
    const {uc,handle,scratch} = this
    for (let i=0;i<32;i++) {
      if (uc._uc_reg_read(handle,uc['ARM64_REG_Q'+i],scratch)) throw new Error('Could not scan vector register')
      visit(uc.getValue(scratch,'i64'))
      visit(uc.getValue(scratch+8,'i64'))
    }
  }
  visitHeapPointers(addr,length,visit) {
    // Scan the bounded transfer slot in place. Each word can hold bytes
    // 4 and 5 of a tagged heap pointer at any of four alignments. Carry the
    // previous word across transfers for fields spanning a page boundary.
    const {uc,handle,scratch} = this
    const get = uc.getValue
    let prev = 0
    for (let offset=0;offset<length;offset+=scratchBytes) {
      const size=Math.min(scratchBytes,length-offset)
      if (uc._uc_mem_read(handle,BigInt(addr+offset),scratch,BigInt(size))) {
        throw new Error('Could not scan guest memory at '+hex(addr+offset))
      }
      for (let i=0;i+4<=size;i+=4) {
        const word=get(scratch+i,'i32')
        if (word && offset+i>=4) {
          if ((word&65535)===2) visit(heap+prev)
          if ((word>>>8&65535)===2) visit(heap+((prev>>>8)|(word<<24)))
          if (word>>>16===2) visit(heap+((prev>>>16)|(word<<16)))
          // Conservatively keep a possible pointer if byte 5 is in the next word.
          if (word>>>24===2) visit(heap+((prev>>>24)|(word<<8)))
        }
        prev=word
      }
    }
  }
  reg(index,value) {
    const id = typeof index === 'number' ? this.regs[index] : this.uc['ARM64_REG_'+index]
    if (id === undefined) throw new Error('Unknown register '+index)
    const {uc,handle,scratch} = this
    if (value!==undefined) {
      uc.setValue(scratch,BigInt(value),'i64')
      if (uc._uc_reg_write(handle,id,scratch)) throw new Error('Cannot write register '+index)
    } else {
      // Some status registers write only the low 32 bits.
      uc.setValue(scratch,0n,'i64')
      if (uc._uc_reg_read(handle,id,scratch)) throw new Error('Cannot read register '+index)
      return BigInt.asUintN(64,uc.getValue(scratch,'i64'))
    }
  }
  x(i) {return Number(this.reg(i))}
  double(i,value) {
    const id = this.uc['ARM64_REG_D'+i]
    if (value === undefined) return this.cpu.reg_read_double(id)
    this.cpu.reg_write_double(id,value)
  }
  ret(...values) {
    values.forEach((value,i)=>this.reg(i,value))
  }
  read(addr, length) {
    if (!Number.isSafeInteger(addr) || !Number.isSafeInteger(length) || length<0 || length>0x1000000) throw new Error('Invalid guest read at '+hex(addr)+' length '+length)
    if (!length) return new Uint8Array()
    // Unicorn.js exposes scalar access into Wasm memory. Bound the host
    // transfer and return an independent copy, including non-word tails.
    const bytes = new Uint8Array(length)
    const words = new Int32Array(bytes.buffer,0,length>>>2)
    for (let offset=0;offset<length;offset+=scratchBytes) {
      const size = Math.min(scratchBytes,length-offset)
      if (this.uc._uc_mem_read(this.handle,BigInt(addr+offset),this.scratch,BigInt(size))) {
        throw new Error('Invalid guest read at '+hex(addr)+' length '+length)
      }
      let i=0
      for (;i+4<=size;i+=4) words[(offset+i)>>>2] = this.uc.getValue(this.scratch+i,'i32')
      for (;i<size;i++) bytes[offset+i] = this.uc.getValue(this.scratch+i,'i8')
    }
    return bytes
  }
  write(addr, data) {
    if (!data.length) return
    if (data.length>0x1000000 || !Number.isSafeInteger(addr)) throw new Error('Invalid guest write')
    try {this.cpu.mem_write(addr,data)}
    catch {throw new Error('Invalid guest write at '+hex(addr)+' length '+data.length)}
  }
  copy(dest,src,bytes) { if(dest!==src && bytes)this.write(dest,this.read(src,bytes)) }
  view(addr,bytes) { const b=this.read(addr,bytes);return new DataView(b.buffer,b.byteOffset,b.byteLength) }
  #scalar(addr,size,type) {
    const {uc,handle,scratch} = this
    if (!Number.isSafeInteger(addr) || uc._uc_mem_read(handle,BigInt(addr),scratch,size)) {
      throw new Error('Invalid guest read at '+hex(addr)+' length '+size)
    }
    return uc.getValue(scratch,type)
  }
  word(addr) {return BigInt.asUintN(64,this.#scalar(addr,8n,'i64'))}
  ptr(addr) {return Number(this.word(addr))}
  u32(addr) {return this.i32(addr)>>>0}
  i32(addr) {return this.#scalar(addr,4n,'i32')}
  u16(addr) {return this.#scalar(addr,2n,'i16')&0xffff}
  byte(addr) {return this.#scalar(addr,1n,'i8')&0xff}
  rel(addr,indirect=false) {
    const off = this.i32(addr)
    if (!off) return 0
    return indirect && (off&1) ? this.ptr(addr+off-1) : addr+off
  }
  put(addr,...values) {
    const size = values.length*8
    if (!size) return
    if (size>scratchBytes) return this.write(addr,new Uint8Array(new BigUint64Array(values.map(BigInt)).buffer))
    if (!Number.isSafeInteger(addr)) throw new Error('Invalid guest write')
    for (let i=0;i<values.length;i++) this.uc.setValue(this.scratch+i*8,BigInt(values[i]),'i64')
    if (this.uc._uc_mem_write(this.handle,BigInt(addr),this.scratch,BigInt(size))) {
      throw new Error('Invalid guest write at '+hex(addr)+' length '+size)
    }
  }
  put32(addr,...values) {this.write(addr,new Uint8Array(new Uint32Array(values).buffer))}
  put8(addr,value) {this.write(addr,Uint8Array.of(value))}
  string(addr,length) {
    if (!addr) return ''
    if (length !== undefined) return decoder.decode(this.read(addr,length))
    const chunks = []
    for(let n=0;n<16384;) {
      const size = Math.min(128,4096-((addr+n)%4096))
      const bytes = this.read(addr+n,size)
      const stop = bytes.indexOf(0)
      if (stop>=0 && !chunks.length) return decoder.decode(bytes.subarray(0,stop))
      if (stop>=0) return decoder.decode(Uint8Array.from(chunks.concat([...bytes.subarray(0,stop)])))
      chunks.push(...bytes)
      n+=size
    }
    throw new Error('Unterminated guest string')
  }
  cstring(value) {
    const data = encoder.encode(value)
    const addr = this.alloc(data.length+1)
    this.write(addr,data)
    return addr
  }
  // Enter callbacks synchronously only after uc_emu_start has returned. Swift
  // uses x8 for indirect results, x20 for context, x21 for thrown errors.
  call(address, registers={}) {
    if (this.depth>90) throw new Error('Too many nested guest callbacks')
    // One reusable Unicorn CPU context per nesting level. A callback may
    // change every register, including SIMD lanes and condition flags.
    const saved = this.contexts[this.depth] ??= this.cpu.context_alloc()
    this.cpu.context_save(saved)
    const parentLimits=this.returnLimits
    this.returnLimits=undefined
    this.depth++
    try {
      for (const [i,value] of Object.entries(registers)) this.reg(/^\d+$/.test(i)?Number(i):i,value)
      this.reg(30,end)
      return this.run(address)
    } finally {
      this.depth--
      this.returnLimits=parentLimits
      this.cpu.context_restore(saved)
    }
  }
  get trace() {
    // The usual path only writes into a ring. Format addresses on inspection.
    const frames=this.traceFrames.slice(this.traceCursor).concat(this.traceFrames.slice(0,this.traceCursor))
    return frames.map(({name,from,depth})=>({name,from:hex(from),depth}))
  }
  run(address) {
    let pc = address
    const {uc} = this
    while (pc!==end) {
      this.fault = null
      let name = this.names.get(pc)
      if (name===undefined) {
        // A branch into a dyld stub normally stops with UC_ERR_FETCH_PROT.
        // Read the status directly and format errors only on an unexpected PC.
        // Limit exceptionally long SIMD copy blocks without installing an
        // instruction hook on normal code or modifying the guest image.
        const stop=this.branchLimit||this.translationStops.get(pc)||this.returnLimits?.at(-1)||end
        this.translationLimit=stop
        this.branchLimit=undefined
        const status = uc._uc_emu_start(this.handle,BigInt(pc),BigInt(stop),0n,0)
        pc = this.x('PC')
        if(this.returnLimits?.at(-1)===pc)this.returnLimits.pop()
        if (this.exhausted) throw new Error('ARM64 execution budget reached at '+hex(pc))
        if (pc === end) break
        if (!status && (pc===stop||this.branchLimit))continue
        name = this.names.get(pc)
        if (name===undefined || (status && status!==uc.ERR_FETCH_PROT)) {
          const reason = this.fault ? 'Memory access to '+this.fault.address : status ? uc.strerror(status) : 'CPU halted'
          throw new Error(reason+' at '+hex(pc))
        }
      }
      if (++this.calls>this.maxCalls || performance.now()>this.deadline) throw new Error('Framework call budget reached')
      const frame = this.traceFrames[this.traceCursor] ??= {}
      frame.name = name
      frame.from = this.x(30)
      frame.depth = this.depth
      this.traceCursor = (this.traceCursor+1)%48
      if (this.options.trace) this.options.trace({name,from:hex(frame.from),depth:this.depth},this)
      this.dispatch(name)
      pc = this.continuation ?? this.x(30)
      this.continuation = undefined
    }
    return [0,1,2,3,4,5,6,7,21].map(i=>this.reg(i))
  }
  dispatch(name) {throw new Error('Unimplemented iOS import '+name)}
  launch(path='App') {
    this.begin()
    const args=this.alloc(0x20)
    this.put(args,this.cstring(path),0,0,0)
    return this.call(this.image.entry,{0:1,1:args,2:args+16,3:args+24})
  }
  stats() {
    return { entry:hex(this.image.entry), blocks:this.blocks, translatedInstructions:this.instructions,
      calls:this.calls,heapBytes:this.next-heap, bindings:this.image.bindCount,rebases:this.image.rebaseCount,
      ...(this.arena.stats.collections ? {heapCollection:{...this.arena.stats}} : {}) }
  }
}
