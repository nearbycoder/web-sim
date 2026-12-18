import { align, hex, parseImage } from './image.mjs'

// The guest sees separate ARM64 virtual addresses. A branch to the (non-
// executable) dyld symbol arena yields to the host, including indirect calls
// through value witnesses. Guest code never receives a host function pointer.
const host = 0x180000000, hostSize = 0x800000
const heap = 0x200000000, heapSize = 0x4000000
const stack = 0x300000000, stackSize = 0x800000
const end = host + 0x40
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
    this.next = heap
    this.returnAddress = end
    this.depth = 0
    this.blocks = this.instructions = this.calls = 0
    this.trace = []
    this.hooks = []
    this.begin()
    try {
      const {image,cpu} = this
      const data = image.link(name=>this.symbol(name),this.oil)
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
    for (const hook of this.hooks) this.cpu.hook_del(hook)
    this.cpu.close()
    this.cpu = null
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
    const p = align(this.next,alignment)
    if (!Number.isSafeInteger(bytes) || bytes<0 || bytes>heapSize || p + bytes > heap+heapSize) throw new Error('Guest allocation exceeded the heap limit ('+bytes+' bytes)')
    this.next = p+Math.max(bytes,1)
    this.allocations.set(p,bytes)
    if (this.next>this.heapEnd) {
      const end = align(this.next,0x100000)
      this.zeroMap(this.heapEnd,end-this.heapEnd)
      this.heapEnd = end
    }
    return p
  }
  reg(index,value) {
    const id = typeof index === 'number' ? this.regs[index] : this.uc['ARM64_REG_'+index]
    if (id === undefined) throw new Error('Unknown register '+index)
    if (value!==undefined) this.cpu.reg_write_i64(id,BigInt(value))
    else return BigInt.asUintN(64,this.cpu.reg_read_i64(id))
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
    try { return this.cpu.mem_read(addr,length) }
    catch {throw new Error('Invalid guest read at '+hex(addr)+' length '+length)}
  }
  write(addr, data) {
    if (!data.length) return
    if (data.length>0x1000000 || !Number.isSafeInteger(addr)) throw new Error('Invalid guest write')
    try {this.cpu.mem_write(addr,data)}
    catch {throw new Error('Invalid guest write at '+hex(addr)+' length '+data.length)}
  }
  copy(dest,src,bytes) { if(dest!==src && bytes)this.write(dest,this.read(src,bytes)) }
  view(addr,bytes) { const b=this.read(addr,bytes);return new DataView(b.buffer,b.byteOffset,b.byteLength) }
  word(addr) {return this.view(addr,8).getBigUint64(0,true)}
  ptr(addr) {return Number(this.word(addr))}
  u32(addr) {return this.view(addr,4).getUint32(0,true)}
  i32(addr) {return this.view(addr,4).getInt32(0,true)}
  u16(addr) {return this.view(addr,2).getUint16(0,true)}
  byte(addr) {return this.read(addr,1)[0]}
  rel(addr,indirect=false) {
    const off = this.i32(addr)
    if (!off) return 0
    return indirect && (off&1) ? this.ptr(addr+off-1) : addr+off
  }
  put(addr,...values) {this.write(addr,new Uint8Array(new BigUint64Array(values.map(BigInt)).buffer))}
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
    const preserve = [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,'SP','PC','NZCV']
    const saved = preserve.map(i=>this.reg(i))
    const vectors = Array.from({length:16},(_,i)=>this.reg('D'+i))
    this.depth++
    for (const [i,value] of Object.entries(registers)) this.reg(/^\d+$/.test(i)?Number(i):i,value)
    this.reg(30,end)
    const result = this.run(address)
    preserve.forEach((r,i)=>this.reg(r,saved[i]))
    vectors.forEach((v,i)=>this.reg('D'+i,v))
    this.depth--
    return result
  }
  run(address) {
    let pc = address
    const {cpu} = this
    while (pc!==end) {
      this.fault = null
      if (!this.names.has(pc)) {
        let problem
        try { cpu.emu_start(pc,end,0,0) }
        catch (e) {problem=e}
        pc = this.x('PC')
        if (this.exhausted) throw new Error('ARM64 execution budget reached at '+hex(pc))
        if (pc === end) break
        if (!this.names.has(pc)) throw new Error((this.fault ? 'Memory access to '+this.fault.address : String(problem||'CPU halted'))+' at '+hex(pc))
      }
      if (++this.calls>this.maxCalls || performance.now()>this.deadline) throw new Error('Framework call budget reached')
      const name = this.names.get(pc)
      const frame = {name, from:hex(this.x(30)),depth:this.depth}
      this.trace.push(frame)
      if (this.trace.length>48) this.trace.shift()
      if (this.options.trace) this.options.trace(frame,this)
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
      calls:this.calls,heapBytes:this.next-heap, bindings:this.image.bindCount,rebases:this.image.rebaseCount }
  }
}
