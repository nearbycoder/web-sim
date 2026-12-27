import { hex, parseImage } from './image.mjs'
import { GuestArena } from './arena.mjs'
import { arm64Machine, readGuest, zeroBuffer } from './oil.mjs'
import {
  Arm64Jit,
  OFF_X, OFF_SP, OFF_PC, OFF_NZCV, OFF_TPIDRRO, OFF_TPIDR, OFF_V,
  disasmArm64, classifyArm64, arm64BranchTarget, arm64ClassName, describeArm64Insn,
  decodeUleb128, decodeSleb128, decodeUleb128Length, decodeSleb128Length,
  machoMagic, machoHeader, machoLoadCommands, machoSummary, inspectMachO,
} from './arm64-jit.mjs'
export * from './arm64-jit.mjs'

// Fast lookup table for register names stored in JIT stateBuf.
// kind: 0 = u64 GP/sys, 1 = u32 W-reg (zero-extends), 2 = u32 NZCV, 3 = D-reg (u64, zeroes upper 64), 4 = S-reg (u32, zeroes upper 96)
const JIT_REG_MAP = new Map()
for (let i = 0; i < 31; i++) {
  JIT_REG_MAP.set('X' + i, { off: OFF_X + i * 8, kind: 0 })
  JIT_REG_MAP.set('W' + i, { off: OFF_X + i * 8, kind: 1 })
}
JIT_REG_MAP.set('FP', { off: OFF_X + 29 * 8, kind: 0 })
JIT_REG_MAP.set('LR', { off: OFF_X + 30 * 8, kind: 0 })
JIT_REG_MAP.set('SP', { off: OFF_SP, kind: 0 })
JIT_REG_MAP.set('PC', { off: OFF_PC, kind: 0 })
JIT_REG_MAP.set('NZCV', { off: OFF_NZCV, kind: 2 })
JIT_REG_MAP.set('TPIDRRO_EL0', { off: OFF_TPIDRRO, kind: 0 })
JIT_REG_MAP.set('TPIDR_EL0', { off: OFF_TPIDR, kind: 0 })
for (let i = 0; i < 32; i++) {
  JIT_REG_MAP.set('D' + i, { off: OFF_V + i * 16, kind: 3 })
  JIT_REG_MAP.set('S' + i, { off: OFF_V + i * 16, kind: 4 })
}

// The guest sees separate ARM64 virtual addresses. A branch to the (non-
// executable) dyld symbol arena yields to the host, including indirect calls
// through value witnesses. Guest code never receives a host function pointer.
const decoder = new TextDecoder(), encoder = new TextEncoder()
// Two strings share one 64 KiB Oil transfer. A longer type name cannot
// match any primitive copy exemption, even in the shortest UTF-8 form.
const copyName = key => key?.length <= 8192 ? key : ''
const quota = n => Math.max(0,Math.min(Number.MAX_SAFE_INTEGER,Math.trunc(n)))

const DYLD_BASE = 0x180000000, DYLD_SIZE = 0x800000
const HEAP_BASE = 0x200000000, HEAP_SIZE = 0x4000000
const STACK_BASE = 0x300000000, STACK_SIZE = 0x800000
export class Arm64 {
  #machine
  #stubLayout = null
  #stubInstructions
  #stubArguments = 0
  #freshInput
  #translationStops
  #regBuf = 0
  #mappedPtrs = []
  #imgPtr = 0
  #imgBase = 0
  #imgEnd = 0
  #dyldPtr = 0
  #stackPtr = 0
  #heapPtrs = new Int32Array(64)
  #imageBytes = null
  #imageView = null
  #roStart = 0
  #roEnd = 0
  #roRanges = []
  #stubsEnabled = false
  #stubCodePtr = 0
  #stubDataPtr = 0
  #stubCursor = 0
  #metaSafePoisoned = null
  #hasGlobalBlockHook = false
  #rawUc = null
  #wasmMem = null
  #memBuf = null
  #memU8 = null
  #memDV = null
  #jit = null
  #jitStatsView = null
  #jitRegsLive = false
  #jitSyncBuf = 0
  #jitSavePtr = 0
  #jitContexts = []
  budgetDiagnostic = null
  #execRanges = []
  #readCodeU32 = null
  constructor(uc, input, options={}) {
    this.image = parseImage(input)
    this.sourceBytes = input instanceof Uint8Array ? input
      : ArrayBuffer.isView(input) ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
      : input instanceof ArrayBuffer ? new Uint8Array(input) : null
    this.options = options
    this.oil = options.oil
    this.#rawUc = uc
    this.#wasmMem = uc.wasmMemory instanceof WebAssembly.Memory ? uc.wasmMemory : null
    this.uc = uc
    this.cpu = new uc.Unicorn(uc.ARCH_ARM64,uc.MODE_ARM)
    this.regs = Array.from({length:31},(_,i)=>uc['ARM64_REG_X'+i])
    this.symbols = new Map()
    this.names = new Map()
    this.hooks = []
    this.contexts = []
    try {
      this.#machine = arm64Machine(this, this.#machineTransfers())
      this.returnAddress = this.#machine.start_process(uc.ERR_FETCH_PROT)
      this.arena = new GuestArena(this.#machine.heap_base(),this.#machine.heap_capacity())
      this.allocations = this.arena.allocations
      this.scratchBytes = this.#machine.page_size()
      this.begin()
      const {image,cpu} = this
      // The pinned Unicorn.js Wasm provider exports the C API. Keep one
      // aligned host transfer slot per CPU, outside guest address space.
      this.scratch = uc._malloc(this.scratchBytes)
      this.#regBuf = uc._malloc(1024)
      if (!this.scratch || !this.#regBuf) throw new Error('Could not allocate CPU transfer buffer')
      this.handle = uc.getValue(cpu.handle_ptr,'*')
      this.#initRegBatches()
      // Native ARM64 RX stub page for Swift/Foundation subclasses when call tracing is off.
      this.#stubsEnabled = new.target !== Arm64 && !this.options.trace
      if (this.#stubsEnabled) this.#initStubs()
      const data = image.link(name=>this.symbol(name),this.oil)
      this.#imageBytes = data
      this.#imageView = new DataView(data.buffer,data.byteOffset,data.byteLength)
      const text=image.sections.get('__text')
      const start=(text?.addr??image.entry)-image.base
      const limit=text?start+text.size:image.segments.find(s=>s.name==='__TEXT').length
      const code=data.subarray(start,limit)
      // Every unrestricted Unicorn run needs Oil's block counter. An
      // instruction at a self-branch can otherwise loop forever between
      // framework traps, including the optional cold tier of the JIT.
      const useJit = !!this.#wasmMem && this.options.jit !== false
      const useGlobalBlock = !useJit || new.target === Arm64 || !!this.options.block || this.options.jitThreshold > 1
      this.oil.indexTranslations(this.#machine,code,image.base+start,undefined,useGlobalBlock)
      this.#machine.install_image(image.base,data.length,image.segments.length)
      this.heapEnd = this.arena.base
      this.reg('SP',this.#machine.initial_sp())
      this.reg('FP',0)
      this.reg('TPIDRRO_EL0',this.alloc(this.scratchBytes))
      if (useGlobalBlock || !this.#machine.install_trampolines()) {
        // A very large image can exceed the range of an immediate B.
        // Include its direct branch targets before enabling split stops.
        if (!useGlobalBlock) this.oil.indexTranslations(this.#machine,code,image.base+start)
        this.#installGlobalBlockHook()
      }
      this.hooks.push(cpu.hook_add(uc.HOOK_MEM_READ_UNMAPPED | uc.HOOK_MEM_WRITE_UNMAPPED | uc.HOOK_MEM_WRITE_PROT,(_,kind,address,size)=>{
        // The Wasm callback carries a signed i64. Print the original ARM64
        // address, including any Swift tag bits, in a failed transfer.
        this.fault = {kind,address:hex(BigInt.asUintN(64,BigInt(address))),size}
        return false
      }))
      if (useJit) this.#initJit()
    } catch (e) { this.close(); throw e }
  }
  #u8() {
    const buf = this.#wasmMem.buffer
    if (buf !== this.#memBuf) { this.#memBuf = buf; this.#memU8 = new Uint8Array(buf); this.#memDV = new DataView(buf) }
    return this.#memU8
  }
  #dv() {
    const buf = this.#wasmMem.buffer
    if (buf !== this.#memBuf) { this.#memBuf = buf; this.#memU8 = new Uint8Array(buf); this.#memDV = new DataView(buf) }
    return this.#memDV
  }
  #machineTransfers() {
    // Oil supplies byte offsets into the RW stub mapping. Host pointers
    // never enter an Oil table or an ARM64 register.
    const address = (off, size) => {
      if (!this.#stubDataPtr || off < 0 || off + size > this.#stubLayout.dataSize) {
        throw new Error('Invalid ARM64 stub data transfer')
      }
      return this.#stubDataPtr + off
    }
    const uc = this.#rawUc
    let trampolines = 0, capacity = 0
    return {
      imageRange: (lo, hi, immutable, code) => {
        if (immutable) {
          if (!this.#roRanges.length) { this.#roStart = lo; this.#roEnd = hi }
          this.#roRanges.push(lo, hi)
        }
        if (code) this.#execRanges.push(lo, hi)
      },
      mapTrampolines: (base, size) => {
        trampolines = this.#mapZero(base, size, 5)
        capacity = size
      },
      patchSplit: (off, slot, forward, back) => {
        if (!trampolines || slot + 8 > capacity) throw new Error('Invalid ARM64 split trampoline')
        // Patch only the Unicorn mapping. The JIT reads the original image.
        const original = this.#imageView.getUint32(off, true)
        uc.setValue(trampolines + slot, original | 0, 'i32')
        uc.setValue(trampolines + slot + 4, back | 0, 'i32')
        uc.setValue(this.#imgPtr + off, forward | 0, 'i32')
      },
      word: off => {
        const p = address(off, 8)
        return this.#wasmMem ? this.#dv().getBigUint64(p, true) : uc.getValue(p, 'i64')
      },
      write: (off, cells, first, n) => {
        const p = address(off, n * 8)
        if (this.#wasmMem) {
          const dv = this.#dv()
          for (let i = 0; i < n; i++) dv.setBigUint64(p + i * 8, cells[first + i], true)
        } else {
          for (let i = 0; i < n; i++) uc.setValue(p + i * 8, cells[first + i], 'i64')
        }
      },
      byte: off => {
        const p = address(off, 1)
        return this.#wasmMem ? this.#u8()[p] : uc.getValue(p, 'i8') & 255
      },
      putByte: (off, value) => {
        const p = address(off, 1)
        if (this.#wasmMem) this.#u8()[p] = value
        else uc.setValue(p, value, 'i8')
      },
      clear: (off, n) => this.#zeroMem(address(off, n), n),
      bucket: (i, owner) => {
        // Publish the byte filter and corresponding pointer together.
        if (!this.#stubDataPtr || i >= this.#stubLayout.filterSize) throw new Error('Invalid ARM64 ownership bucket')
        const flag = this.#stubDataPtr + i, p = this.#stubDataPtr + this.#stubLayout.freshPtr + i * 8
        if (this.#wasmMem) {
          const dv = this.#dv()
          dv.setUint8(flag, owner ? 1 : 0)
          dv.setUint32(p, owner, true)
          dv.setUint32(p + 4, owner / 4294967296, true)
        } else {
          uc.setValue(flag, owner ? 1 : 0, 'i8')
          uc.setValue(p, BigInt(owner), 'i64')
        }
      },
      burst: (cells, slot, slice) => {
        const jit = this.#jit
        const exit = jit.runBurstFast(cells[slot], cells[slot + 1], cells[slot + 2], slice)
        cells[slot] = jit.lastNextPc
        cells[slot + 3] = BigInt(jit.lastExecuted)
        cells[slot + 4] = BigInt(jit.lastBlocks)
        return exit
      },
      compile: pc => {
        const bounds = this.#codeBounds(pc)
        // Top-level adaptive gating happens in #emulate where a cold entry
        // runs in Unicorn as one safe tier-0 function. Mid-burst blocks stay
        // compiled so branch instructions are never single-stepped.
        return !!bounds && this.#jit.ensureCompiled(pc, this.#readCodeU32, bounds[0], bounds[1], false)
      },
      step: (cells, slot) => {
        // Limit the translator itself to one instruction even at the
        // beginning of a very long straight-line SIMD transfer.
        const pc = cells[slot]
        const at = Number(pc)
        const adaptive = this.#jit.consumeAdaptiveDefer(at)
        let opcode = 0
        try {
          if (Number.isSafeInteger(at)) opcode = this.#readCodeU32?.(at) ?? 0
        } catch {}
        if (!adaptive) this.#jit.recordBailout(opcode)
        this.#syncToUnicorn()
        const status = uc._uc_emu_start(this.handle, pc, pc + 4n, 0n, 1)
        this.#syncFromUnicorn()
        cells[slot] = this.#dv().getBigUint64(this.#jit.statePtr + OFF_PC, true)
        return status
      },
      halt: pc => this.#dv().setBigUint64(this.#jit.statePtr + OFF_PC, pc, true),
    }
  }
  #zeroMem(hp, len) {
    if (this.#wasmMem) this.#u8().fill(0, hp, hp + len)
    else {
      for (let o = 0; o < len; o += zeroBuffer.length) {
        const n = Math.min(zeroBuffer.length, len - o)
        this.#rawUc.writeArrayToMemory(zeroBuffer.subarray(0, n), hp + o)
      }
    }
  }
  #initJit() {
    const uc = this.#rawUc
    const jit = new Arm64Jit(uc, this.#wasmMem)
    this.#jit = jit
    // Sync batch descriptor buffer:
    // [0..143]: 36 scalar IDs, [144..287]: 36 scalar ptrs, [288..295]: 8B NZCV scratch
    // [304..431]: 32 SIMD Q IDs, [432..559]: 32 SIMD Q ptrs
    const sb = uc._malloc(576)
    const sv = uc._malloc(32 * 800)
    if (!sb || !sv) {
      if (sb) uc._free(sb)
      if (sv) uc._free(sv)
      throw new Error('Could not allocate JIT register sync buffer')
    }
    this.#jitSyncBuf = sb
    this.#jitSavePtr = sv
    const dv = this.#dv(), sp = jit.statePtr
    for (let i = 0; i < 31; i++) {
      dv.setInt32(sb + i * 4, this.regs[i], true)
      dv.setInt32(sb + 144 + i * 4, sp + OFF_X + i * 8, true)
    }
    const extraScalars = [
      [uc.ARM64_REG_SP, sp + OFF_SP],
      [uc.ARM64_REG_PC, sp + OFF_PC],
      [uc.ARM64_REG_NZCV, sb + 288],
      [uc.ARM64_REG_TPIDRRO_EL0, sp + OFF_TPIDRRO],
      [uc.ARM64_REG_TPIDR_EL0, sp + OFF_TPIDR],
    ]
    for (let i = 0; i < extraScalars.length; i++) {
      dv.setInt32(sb + (31 + i) * 4, extraScalars[i][0], true)
      dv.setInt32(sb + 144 + (31 + i) * 4, extraScalars[i][1], true)
    }
    for (let i = 0; i < 32; i++) {
      dv.setInt32(sb + 304 + i * 4, uc['ARM64_REG_Q' + i], true)
      dv.setInt32(sb + 432 + i * 4, sp + OFF_V + i * 16, true)
    }
    jit.setLayout({
      imgBase: this.#imgBase, imgSize: this.#imgEnd - this.#imgBase, imgPtr: this.#imgPtr,
      rwBase: this.#machine.writable_start(), rwSize: this.#machine.writable_size(),
      stackPtr: this.#stackPtr, dyldPtr: this.#dyldPtr,
      stubDataPtr: this.#stubDataPtr, stubDataSize: this.#stubLayout?.dataSize ?? 0,
      stubCodePtr: this.#stubCodePtr, stubCodeSize: this.#stubLayout?.codeSize ?? 0,
      returnPc: this.returnAddress,
    })
    for (let i = 0; i < 64; i++) if (this.#heapPtrs[i]) jit.setHeapChunk(i, this.#heapPtrs[i])
    jit.setHeapSize(Math.max(0, this.heapEnd - HEAP_BASE))
    // Pull initial Unicorn register values (SP, FP, TPIDRRO_EL0, etc.) into stateBuf
    this.#syncFromUnicorn()
    this.#jitRegsLive = true
    this.#readCodeU32 = pc => {
      if (pc >= this.#imgBase && pc + 4 <= this.#imgEnd) return this.#imageView.getUint32(pc - this.#imgBase, true)
      if (this.#stubCodePtr) {
        const sc = this.#stubLayout.code
        if (pc >= sc && pc + 4 <= sc + this.#stubCursor) return this.#dv().getUint32(this.#stubCodePtr + (pc - sc), true)
      }
      return 0
    }
    // Per-instance prototype wrapper over uc so oil.mjs calls our #emulate without mutating shared uc
    const wrapped = Object.create(uc)
    wrapped._uc_emu_start = (_h, begin, until, timeout, count) => this.#emulate(begin, until, timeout, count)
    this.uc = wrapped
  }
  // Callable summary for new callers plus live enumerable properties for
  // existing tools that read cpu.jitStats.bailouts.
  get jitStats() {
    const jit = this.#jit
    if (!jit) return null
    if (!this.#jitStatsView) {
      const view = () => this.jitSummary()
      Object.defineProperty(view, 'toJSON', { value: () => this.jitSummary() })
      for (const key of ['regionsCompiled', 'blocksCompiled', 'wasmBytes', 'jitInstructions', 'jitBlocks',
        'dispatchHits', 'cacheEvictions', 'adaptiveDefers', 'bailouts', 'tier0Runs', 'compileMs']) {
        Object.defineProperty(view, key, {
          enumerable: true,
          get: () => this.#jit ? this.#jit.stats[key] : undefined,
        })
      }
      Object.defineProperty(view, 'compiledBlocks', {
        enumerable: true, get: () => this.#jit ? this.#jit.stats.blocksCompiled : undefined,
      })
      for (const [key, field] of [
        ['bailoutOpcodes', 'bailoutOpcodes'], ['bailoutHistogram', 'bailoutOpcodes'],
        ['bailoutInstructions', 'bailoutInstructions'], ['bailoutDisasm', 'bailoutInstructions'],
        ['bailoutDetails', 'bailoutDetails'],
      ]) {
        Object.defineProperty(view, key, {
          enumerable: true, get: () => this.#jit ? { ...this.#jit.stats[field] } : {},
        })
      }
      this.#jitStatsView = view
    }
    return this.#jitStatsView
  }

  jitSummary() { return this.#jit?.jitStats() ?? null }
  #syncToUnicorn() {
    if (!this.#jit) return
    const uc = this.#rawUc, sb = this.#jitSyncBuf, dv = this.#dv(), sp = this.#jit.statePtr
    dv.setBigUint64(sb + 288, BigInt(dv.getUint32(sp + OFF_NZCV, true)), true)
    if (uc._uc_reg_write_batch(this.handle, sb, sb + 144, 36)) throw new Error('Cannot sync scalar registers to Unicorn')
    if (uc._uc_reg_write_batch(this.handle, sb + 304, sb + 432, 32)) throw new Error('Cannot sync vector registers to Unicorn')
  }
  #syncFromUnicorn() {
    if (!this.#jit) return
    const uc = this.#rawUc, sb = this.#jitSyncBuf
    this.#dv().setBigUint64(sb + 288, 0n, true)
    if (uc._uc_reg_read_batch(this.handle, sb, sb + 144, 36)) throw new Error('Cannot sync scalar registers from Unicorn')
    if (uc._uc_reg_read_batch(this.handle, sb + 304, sb + 432, 32)) throw new Error('Cannot sync vector registers from Unicorn')
    const dv = this.#dv()
    dv.setUint32(this.#jit.statePtr + OFF_NZCV, dv.getUint32(sb + 288, true), true)
  }
  #codeBounds(pc) {
    const r = this.#execRanges
    for (let i = 0; i < r.length; i += 2) {
      if (pc >= r[i] && pc < r[i + 1]) return [r[i], r[i + 1]]
    }
    if (this.#stubCodePtr) {
      const sc = this.#stubLayout.code, end = sc + this.#stubCursor
      if (pc >= sc && pc < end) return [sc, end]
    }
    return null
  }
  #emulate(begin, until, timeout, count) {
    const jit = this.#jit, uc = this.#rawUc
    const retPc = BigInt(this.returnAddress)
    // Fall back to Unicorn directly when block hook tracing, translation splits, or explicit step count are active
    if (!jit || this.options.block || count !== 0 || until !== retPc) {
      if (!count || this.options.block) this.ensureBlockHook()
      if (this.#jitRegsLive) this.#syncToUnicorn()
      const st = uc._uc_emu_start(this.handle, begin, until, timeout, count)
      if (this.#jitRegsLive) this.#syncFromUnicorn()
      return st
    }
    const threshold = Math.max(this.options.jitThreshold ?? 1, jit.hotnessThreshold())
    // Optional Tier-0 entry: run cold __TEXT entries in Unicorn when jitThreshold > 1
    const startNum = Number(begin)
    if (threshold > 1 && Number.isSafeInteger(startNum) && !jit.isCompiled(startNum) &&
        !(this.#stubCodePtr && startNum >= this.#stubLayout.code && startNum < this.#stubLayout.code + this.#stubCursor)) {
      const bounds = (startNum & 3) === 0 ? this.#codeBounds(startNum) : null
      if (bounds && !jit.blacklisted.has(startNum) && jit.bumpHot(startNum) < threshold) {
        jit.stats.tier0Runs++
        // The threshold can change between guest events.
        this.ensureBlockHook()
        this.#syncToUnicorn()
        const st = uc._uc_emu_start(this.handle, begin, until, 0n, 0)
        this.#syncFromUnicorn()
        return st
      }
    }
    return this.#machine.run_bursts(begin, this.#hasGlobalBlockHook)
  }
  #initRegBatches() {
    const {uc} = this, b = this.#regBuf
    // [0..31]: PC + X30 batch (2 regs)
    uc.setValue(b, uc.ARM64_REG_PC, 'i32')
    uc.setValue(b + 4, this.regs[30], 'i32')
    uc.setValue(b + 8, b + 16, '*')
    uc.setValue(b + 12, b + 24, '*')
    // [32..191]: run() result batch (X0..X7, X21 = 9 regs)
    const runRegs = [0,1,2,3,4,5,6,7,21]
    for (let i = 0; i < 9; i++) {
      uc.setValue(b + 32 + i * 4, this.regs[runRegs[i]], 'i32')
      uc.setValue(b + 72 + i * 4, b + 112 + i * 8, '*')
    }
    // [192..703]: call() write batch (up to 32 regs)
    for (let i = 0; i < 32; i++) uc.setValue(b + 320 + i * 4, b + 448 + i * 8, '*')
  }
  #initStubs() {
    const {uc} = this, m = this.#machine
    const L = this.#stubLayout = {
      code: m.stub_layout(0), codeSize: m.stub_layout(1),
      filter: m.stub_layout(2), dataSize: m.stub_layout(3),
      filterSize: m.stub_layout(4), freshPtr: m.stub_layout(22),
    }
    this.#stubInstructions = m.bytes.subarray(m.stub_buf() * 8)
    this.#stubArguments = m.stub_arguments()
    this.#freshInput = m.bytes.subarray(m.fresh_input(), m.fresh_input() + 65536)
    const codePtr = uc._malloc(L.codeSize)
    const dataPtr = uc._malloc(L.dataSize)
    if (!codePtr || !dataPtr) {
      if (codePtr) uc._free(codePtr)
      if (dataPtr) uc._free(dataPtr)
      this.#stubsEnabled = false
      return
    }
    this.#mappedPtrs.push(codePtr, dataPtr)
    this.#stubCodePtr = codePtr
    this.#stubDataPtr = dataPtr
    this.#metaSafePoisoned = new Set()
    uc.writeArrayToMemory(zeroBuffer.subarray(0, L.codeSize), codePtr)
    uc.writeArrayToMemory(zeroBuffer.subarray(0, L.dataSize), dataPtr)
    const s1 = uc._uc_mem_map_ptr(this.handle, BigInt(L.code), BigInt(L.codeSize), 5, codePtr)
    const s2 = uc._uc_mem_map_ptr(this.handle, BigInt(L.filter), BigInt(L.dataSize), 3, dataPtr)
    if (s1 || s2) throw new Error('Cannot map ARM64 stub pages')
    // Intercept splitLayout, page, building, readerSpecializations, and custom observeCopy so native stubs stay 100% sound.
    let splitVal, pageVal, buildingVal, readersVal, customObserve, obsCustom = false
    const updateObsFlag = () => m.observe_copy(obsCustom, !!splitVal, pageVal?.type === 'Picker')
    Object.defineProperty(this, 'splitLayout', {
      configurable: true, enumerable: true,
      get() { return splitVal },
      set(v) { splitVal = v; updateObsFlag() },
    })
    Object.defineProperty(this, 'page', {
      configurable: true, enumerable: true,
      get() { return pageVal },
      set(v) { pageVal = v; updateObsFlag() },
    })
    Object.defineProperty(this, 'building', {
      configurable: true, enumerable: true,
      get() { return buildingVal },
      set(v) {
        buildingVal = v
        m.observe_building(!!v)
      },
    })
    Object.defineProperty(this, 'readerSpecializations', {
      configurable: true, enumerable: true,
      get() { return readersVal },
      set(v) {
        readersVal = v
        m.observe_readers(!!v)
      },
    })
    const protoObserve = Object.getPrototypeOf(this).observeCopy
    Object.defineProperty(this, 'observeCopy', {
      configurable: true, enumerable: false,
      get() { return customObserve ?? protoObserve },
      set(fn) { customObserve = fn; obsCustom = true; updateObsFlag() },
    })
    const baseAllocs = this.arena.allocations
    const slabLink = p => Number.isSafeInteger(p) ? m.slab_length(p, this.heapEnd) : 0
    this.allocations = {
      get: p => {
        const size = baseAllocs.get(p)
        if (size !== undefined) return size
        const link = slabLink(p)
        return link ? link - 1 : undefined
      },
      has: p => baseAllocs.has(p) || slabLink(p) !== 0,
      get size() { return baseAllocs.size },
    }
    const cols = this.arena.collections
    this.arena.collections = {
      add: m.acquire_fresh, has: m.unique_fresh,
      delete: m.publish_fresh, retain: m.publish_fresh,
      clear: m.clear_fresh, syncAlias: m.sync_alias,
      get size() { return cols.size + Number(m.has_guest_fresh()) },
    }
  }
  hasGuestFresh() {
    return !!this.#stubDataPtr && this.#machine.has_guest_fresh()
  }
  scanGuestFresh(bytes) {
    if (!this.#stubDataPtr || bytes.length < 6 || !this.#machine.has_fresh_filter()) return
    // Five bytes of overlap cover every unaligned six-byte heap pointer.
    const buf = this.#freshInput
    try {
      for (let i = 0; i + 6 <= bytes.length; i += buf.length - 5) {
        const part = bytes.length <= buf.length ? bytes : bytes.subarray(i, i + buf.length)
        buf.set(part)
        this.#machine.scan_fresh(part.length)
      }
    } finally { buf.fill(0, 0, Math.min(buf.length, bytes.length)) }
  }
  #allocateStub(name) {
    const m = this.#machine
    const pc = m.allocate_stub(name, !!this.options.style, !!this.options.mangled)
    if (pc < this.#stubLayout.code) return pc
    const end = m.stub_cursor(), dyld = m.stub_binding()
    const code = this.#stubInstructions.subarray(0, end - this.#stubCursor)
    const dest = this.#stubCodePtr + this.#stubCursor
    if (this.#wasmMem) this.#u8().set(code, dest)
    else this.#rawUc.writeArrayToMemory(code, dest)
    this.#stubCursor = end
    if (dyld) this.names.set(dyld, name)
    return pc
  }
  markTaggedEnum(meta) {
    if (this.#stubDataPtr && Number.isSafeInteger(meta)) this.#machine.mark_tagged_enum(meta)
  }
  markMetaSafe(meta, resilientWidth = 0) {
    if (!this.#stubDataPtr || !Number.isSafeInteger(meta) || this.#metaSafePoisoned.has(meta)) return
    const width = resilientWidth || (this.sizeOf?.(meta) ?? 0)
    if (!Number.isSafeInteger(width)) return
    const entry = this.typesByAddress?.get(meta)
    this.#machine.mark_copy(meta, width, copyName(entry?.key), entry?.typeref ? '' : copyName(entry?.name))
  }
  clearMetaSafe(meta) {
    if (this.#stubDataPtr && Number.isSafeInteger(meta)) this.#machine.invalidate_meta(meta, true)
  }
  poisonMetaSafe(meta) {
    if (this.#stubDataPtr && Number.isSafeInteger(meta)) {
      this.#metaSafePoisoned.add(meta)
      this.#machine.invalidate_meta(meta, false)
    }
  }
  beforeStubDispatch(pc) {
    if (!this.#stubDataPtr) return null
    const fields = this.#machine.capture_stub(pc)
    if (!fields) return null
    const cells = this.#machine.cells, base = this.#stubArguments
    const pre = { kind: fields & 255 }
    if (fields & 256) pre.a = fields & 2048 ? cells[base] : Number(cells[base])
    if (fields & 512) pre.b = fields & 4096 ? cells[base + 1] : Number(cells[base + 1])
    if (fields & 1024) pre.c = fields & 8192 ? cells[base + 2] : Number(cells[base + 2])
    return pre
  }
  cacheStubResult(pc, pre) {
    if (!this.#stubDataPtr) return
    if (pre) this.#machine.cache_stub_result(pre.kind, pre.a ?? 0, pre.b ?? 0, pre.c ?? 0)
    else this.#machine.cache_constant(pc)
  }
  #installGlobalBlockHook() {
    if (this.#hasGlobalBlockHook) return
    const {uc} = this
    // Unicorn.js wraps JS callbacks in a Wasm trampoline. Install the
    // matching Wasm export directly instead. Reuse the transfer slot for
    // uc_hook* and the empty varargs area, just for this registration.
    const callback=uc.addFunction(this.#machine.raw.arm64_block,'vijii')
    try {
      uc.setValue(this.scratch+8,0,'i32')
      const status=uc._uc_hook_add(this.handle,this.scratch,uc.HOOK_BLOCK,callback,0,1n,0n,this.scratch+8)
      if(status)throw new Error('Cannot install ARM64 block hook: '+uc.strerror(status))
      // hook_del owns the callback table slot from here on.
      this.hooks.push({handle:uc.getValue(this.scratch,'*'),callback})
      this.#hasGlobalBlockHook = true
    } catch(error) { uc.removeFunction(callback);throw error }
  }
  ensureBlockHook() {
    if (!this.#hasGlobalBlockHook) this.#installGlobalBlockHook()
  }
  mapImage(base, size) {
    const uc = this.#rawUc
    const ptr = uc._malloc(size)
    if (!ptr) throw new Error('Could not allocate guest image memory')
    this.#mappedPtrs.push(ptr)
    this.#imgPtr = ptr
    this.#imgBase = base
    this.#imgEnd = base + size
    if (this.#wasmMem) this.#u8().set(this.#imageBytes, ptr)
    else uc.writeArrayToMemory(this.#imageBytes, ptr)
    const status = uc._uc_mem_map_ptr(this.handle, BigInt(base), BigInt(size), 3, ptr)
    if (status) throw new Error('Cannot map guest image: ' + uc.strerror(status))
  }
  mapZero(base, size, flags) { this.#mapZero(base, size, flags) }
  #mapZero(base, size, flags) {
    const uc = this.#rawUc
    const ptr = uc._malloc(size)
    if (!ptr) throw new Error('Could not allocate guest memory')
    this.#mappedPtrs.push(ptr)
    this.#zeroMem(ptr, size)
    const status = uc._uc_mem_map_ptr(this.handle, BigInt(base), BigInt(size), flags, ptr)
    if (status) throw new Error('Cannot map guest memory: ' + uc.strerror(status))
    if (base === DYLD_BASE && size === DYLD_SIZE) this.#dyldPtr = ptr
    else if (base === STACK_BASE && size === STACK_SIZE) this.#stackPtr = ptr
    else if (base >= HEAP_BASE && base < HEAP_BASE + HEAP_SIZE && (base & 0xfffff) === 0 && (size & 0xfffff) === 0) {
      const first = (base - HEAP_BASE) >>> 20
      for (let i = 0; i < (size >>> 20); i++) {
        const chunkPtr = ptr + (i << 20)
        this.#heapPtrs[first + i] = chunkPtr
        this.#jit?.setHeapChunk(first + i, chunkPtr)
      }
    }
    return ptr
  }
  #roOffset(addr, size) {
    if (addr >= this.#roStart && addr + size <= this.#roEnd) return addr - this.#imgBase
    const ranges = this.#roRanges
    for (let i = 2; i < ranges.length; i += 2) {
      if (addr >= ranges[i] && addr + size <= ranges[i + 1]) return addr - this.#imgBase
    }
    return -1
  }
  immutableSlice(addr, length) {
    if (!Number.isSafeInteger(addr) || !Number.isSafeInteger(length) || length < 0) return null
    const off = this.#roOffset(addr, length)
    return off >= 0 ? this.#imageBytes.subarray(off, off + length) : null
  }
  readTypeBytes(dest, offset, addr, limit) {
    if (!Number.isSafeInteger(addr) || addr < this.#roStart || addr >= this.#roEnd) return 0
    const bytes = this.#imageBytes, base = this.#imgBase
    const start = addr - base, maxEnd = Math.min(start + limit, this.#roEnd - base)
    let i = start
    while (i < maxEnd) {
      const c = bytes[i]
      if (c === 0) break
      i += c <= 31 ? 5 : 1
    }
    const end = Math.min(i, maxEnd), len = end - start
    if (len > 0) dest.set(bytes.subarray(start, end), offset)
    return len + 1
  }
  hostPtr(addr, size) { return this.#hostPtr(addr, size) }
  #hostPtr(addr, size) {
    // Typed array slice and copy operations interpret a negative end
    // relative to the entire provider memory. Reject it at the boundary.
    if (!Number.isSafeInteger(addr) || !Number.isSafeInteger(size) || size < 0) return 0
    if (addr >= HEAP_BASE && addr < this.heapEnd) {
      const off = addr - HEAP_BASE, inChunk = off & 0xfffff
      if (inChunk + size <= 0x100000) {
        const p = this.#heapPtrs[off >>> 20]
        if (p) return p + inChunk
      }
      return 0
    }
    if (addr >= this.#imgBase && addr + size <= this.#imgEnd) return this.#imgPtr ? this.#imgPtr + (addr - this.#imgBase) : 0
    if (addr >= DYLD_BASE && addr + size <= DYLD_BASE + DYLD_SIZE) return this.#dyldPtr ? this.#dyldPtr + (addr - DYLD_BASE) : 0
    if (addr >= STACK_BASE && addr + size <= STACK_BASE + STACK_SIZE) return this.#stackPtr ? this.#stackPtr + (addr - STACK_BASE) : 0
    return 0
  }
  readPcAndLink(cells, linkSlot) {
    if (this.#jitRegsLive) {
      const dv = this.#dv(), sp = this.#jit.statePtr
      cells[linkSlot] = dv.getBigUint64(sp + OFF_X + 30 * 8, true)
      return dv.getBigUint64(sp + OFF_PC, true)
    }
    const uc = this.#rawUc, handle = this.handle, b = this.#regBuf
    if (uc._uc_reg_read_batch(handle, b, b + 8, 2)) throw new Error('Cannot read PC and LR')
    cells[linkSlot] = BigInt.asUintN(64, uc.getValue(b + 24, 'i64'))
    return BigInt.asUintN(64, uc.getValue(b + 16, 'i64'))
  }
  // The emulator uses the packed index. Materialize a Map only for tools
  // inspecting a particular guest's translation boundaries.
  get translationStops() {return this.#translationStops??=this.#machine.translations()}
  get depth() { return this.#machine.depth() }
  get calls() { return this.#machine.calls() }
  get blocks() { return this.#machine.blocks() }
  get instructions() { return this.#machine.instructions() }
  get limit() { return this.#machine.limit() }
  get maxCalls() { return this.#machine.max_calls() }
  get exhausted() { return this.#machine.exhausted() }
  get deadline() { return this.#machine.deadline()/1000 }
  set deadline(ms) { this.#machine.set_deadline(quota(ms*1000)) }
  get continuation() { return this.#machine.has_continuation()?this.#machine.continuation():undefined }
  set continuation(pc) { this.#machine.raw.set_continuation(BigInt(pc??0),pc!=null) }
  begin() {
    const {budget,maxCalls,timeout}=this.options
    this.#machine.begin(quota(budget??5000000),quota(maxCalls??80000),quota((timeout??12000)*1000))
  }
  close() {
    if (!this.cpu) return
    const cpu = this.cpu, uc = this.#rawUc, handle = this.handle
    this.cpu = this.uc = null
    this.#jitRegsLive = false
    try {
      for (const hook of this.hooks) cpu.hook_del(hook)
      for (const context of this.contexts) cpu.context_free(context)
    } finally {
      try { cpu.close() } finally {
        if (this.#jit) { this.#jit.close(); this.#jit = null }
        if (this.#jitSyncBuf) { uc._free(this.#jitSyncBuf); this.#jitSyncBuf = 0 }
        if (this.#jitSavePtr) { uc._free(this.#jitSavePtr); this.#jitSavePtr = 0 }
        if (this.scratch) { uc._free(this.scratch); this.scratch = 0 }
        if (this.#regBuf) { uc._free(this.#regBuf); this.#regBuf = 0 }
        for (const ptr of this.#mappedPtrs) uc._free(ptr)
        this.#mappedPtrs.length = 0
        this.#imgPtr = this.#dyldPtr = this.#stackPtr = 0
        this.#stubsEnabled = false
        this.#stubDataPtr = this.#stubCodePtr = 0
        this.#heapPtrs.fill(0)
      }
    }
  }
  symbol(name) {
    let p = this.symbols.get(name)
    if (!p) {
      if (this.#stubsEnabled) p = this.#allocateStub(name)
      if (!p) {
        p = this.#machine.new_symbol()
        if (!p) throw new Error('Too many framework symbols')
      }
      this.symbols.set(name,p)
      this.names.set(p,name)
    }
    return p
  }
  zeroMap(addr,size) {this.#machine.map_zero_region(addr,size)}
  get next() { return this.arena.base+this.arena.heap.used() }
  alloc(bytes, alignment=16) {
    const p=this.arena.heap.allocate(Number.isSafeInteger(bytes)?bytes:this.arena.capacity+1,Number.isSafeInteger(alignment)?alignment:0)
    if (p===1) throw new Error('Invalid guest alignment')
    if (!p) throw new Error('Guest allocation exceeded the heap limit ('+bytes+' bytes)')
    if (p+(bytes||1)>this.heapEnd) {
      this.heapEnd=this.#machine.grow_heap(this.heapEnd,this.next)
      this.#jit?.setHeapSize(this.heapEnd - HEAP_BASE)
    }
    return p
  }
  collectHeap(force=false) {
    const collected = this.arena.collect(this,undefined,force)
    if (collected && this.#stubDataPtr) {
      for (const m of this.#metaSafePoisoned) if (m >= HEAP_BASE) this.#metaSafePoisoned.delete(m)
      this.#machine.invalidate_heap_cache()
    }
    return collected
  }
  visitMemoryRoots() {this.#machine.scan_roots(this.image.segments.length)}
  visitRegisters(visit) {
    if (this.#jitRegsLive) {
      const dv = this.#dv(), sp = this.#jit.statePtr
      for (let i = 0; i < 31; i++) visit(dv.getBigUint64(sp + OFF_X + i * 8, true))
      visit(dv.getBigUint64(sp + OFF_SP, true))
      visit(dv.getBigUint64(sp + OFF_TPIDR, true))
      visit(dv.getBigUint64(sp + OFF_TPIDRRO, true))
      for (let i = 0; i < 32; i++) {
        visit(dv.getBigUint64(sp + OFF_V + i * 16, true))
        visit(dv.getBigUint64(sp + OFF_V + i * 16 + 8, true))
      }
      return
    }
    const uc = this.#rawUc, handle = this.handle, scratch = this.scratch
    // Batch read 34 scalar registers (X0..X30, SP, TPIDR_EL0, TPIDRRO_EL0).
    const ids = scratch, ptrs = scratch + 144, vals = scratch + 288
    for (let i = 0; i < 31; i++) uc.setValue(ids + i * 4, this.regs[i], 'i32')
    uc.setValue(ids + 124, uc.ARM64_REG_SP, 'i32')
    uc.setValue(ids + 128, uc.ARM64_REG_TPIDR_EL0, 'i32')
    uc.setValue(ids + 132, uc.ARM64_REG_TPIDRRO_EL0, 'i32')
    for (let i = 0; i < 34; i++) uc.setValue(ptrs + i * 4, vals + i * 8, '*')
    if (uc._uc_reg_read_batch(handle, ids, ptrs, 34)) throw new Error('Could not scan scalar registers')
    for (let i = 0; i < 34; i++) visit(BigInt.asUintN(64, uc.getValue(vals + i * 8, 'i64')))
    // Batch read 32 SIMD Q registers (16 bytes each).
    for (let i = 0; i < 32; i++) {
      uc.setValue(ids + i * 4, uc['ARM64_REG_Q' + i], 'i32')
      uc.setValue(ptrs + i * 4, vals + i * 16, '*')
    }
    if (uc._uc_reg_read_batch(handle, ids, ptrs, 32)) throw new Error('Could not scan vector register')
    for (let i = 0; i < 32; i++) {
      visit(uc.getValue(vals + i * 16, 'i64'))
      visit(uc.getValue(vals + i * 16 + 8, 'i64'))
    }
  }
  visitHeapPointers(addr,length) {
    if (this.#wasmMem && length >= 6) {
      const hp = this.#hostPtr(addr, length)
      if (hp) { this.arena.scanBuffer(this.#u8().subarray(hp, hp + length)); return }
    }
    this.#machine.scan_region(addr,length)
  }
  reg(index,value) {
    if (this.#jitRegsLive) {
      if (typeof index === 'number') {
        if (!Number.isInteger(index) || index < 0 || index >= 31) throw new Error('Unknown register '+index)
        const dv = this.#dv(), off = this.#jit.statePtr + OFF_X + index * 8
        if (value !== undefined) {
          if (typeof value === 'number' && value >= 0 && value <= 0x1fffffffffffff) {
            dv.setUint32(off, value >>> 0, true)
            dv.setUint32(off + 4, (value / 4294967296) >>> 0, true)
          } else {
            dv.setBigUint64(off, BigInt.asUintN(64, BigInt(value)), true)
          }
          return
        }
        return dv.getBigUint64(off, true)
      }
      const entry = JIT_REG_MAP.get(index)
      if (entry) {
        const dv = this.#dv(), off = this.#jit.statePtr + entry.off
        if (value !== undefined) {
          const v = BigInt.asUintN(64, BigInt(value))
          if (entry.kind === 0) dv.setBigUint64(off, v, true)
          else if (entry.kind === 1) dv.setBigUint64(off, v & 0xffffffffn, true)
          else if (entry.kind === 2) dv.setUint32(off, Number(v & 0xffffffffn) >>> 0, true)
          else if (entry.kind === 3) { dv.setBigUint64(off, v, true); dv.setBigUint64(off + 8, 0n, true) }
          else { dv.setBigUint64(off, v & 0xffffffffn, true); dv.setBigUint64(off + 8, 0n, true) }
          return
        }
        if (entry.kind === 0 || entry.kind === 3) return dv.getBigUint64(off, true)
        return BigInt(dv.getUint32(off, true))
      }
      // Exotic register: fall through to Unicorn with sync
      const id = this.#rawUc['ARM64_REG_'+index]
      if (id === undefined) throw new Error('Unknown register '+index)
      this.#syncToUnicorn()
      const uc = this.#rawUc, handle = this.handle, scratch = this.scratch
      if (value !== undefined) {
        uc.setValue(scratch, BigInt(value), 'i64')
        if (uc._uc_reg_write(handle, id, scratch)) throw new Error('Cannot write register '+index)
        this.#syncFromUnicorn()
        return
      }
      uc.setValue(scratch, 0n, 'i64')
      if (uc._uc_reg_read(handle, id, scratch)) throw new Error('Cannot read register '+index)
      return BigInt.asUintN(64, uc.getValue(scratch, 'i64'))
    }
    const id = typeof index === 'number' ? this.regs[index] : this.uc['ARM64_REG_'+index]
    if (id === undefined) throw new Error('Unknown register '+index)
    const {uc,handle,scratch} = this
    if (value!==undefined) {
      uc.setValue(scratch,BigInt(value),'i64')
      if (uc._uc_reg_write(handle,id,scratch)) throw new Error('Cannot write register '+index)
    } else {
      // X0...X30 and PC always overwrite all 64 bits. Some named status
      // registers write only the low 32 bits and need a clean upper word.
      if (typeof index!=='number' && index!=='PC') uc.setValue(scratch,0n,'i64')
      if (uc._uc_reg_read(handle,id,scratch)) throw new Error('Cannot read register '+index)
      return BigInt.asUintN(64,uc.getValue(scratch,'i64'))
    }
  }
  x(i) {
    if (this.#jitRegsLive) {
      if (typeof i === 'number' && Number.isInteger(i) && i >= 0 && i < 31) {
        const dv = this.#dv(), off = this.#jit.statePtr + OFF_X + i * 8
        const lo = dv.getUint32(off, true), hi = dv.getUint32(off + 4, true)
        return hi < 0x200000 ? lo + hi * 4294967296 : Number(dv.getBigUint64(off, true))
      }
      if (i === 'SP') {
        const dv = this.#dv(), off = this.#jit.statePtr + OFF_SP
        const lo = dv.getUint32(off, true), hi = dv.getUint32(off + 4, true)
        return hi < 0x200000 ? lo + hi * 4294967296 : Number(dv.getBigUint64(off, true))
      }
    }
    return Number(this.reg(i))
  }
  double(i,value) {
    if (this.#jitRegsLive) {
      if (!Number.isInteger(i) || i < 0 || i >= 32) throw new Error('Unknown register D' + i)
      const dv = this.#dv(), off = this.#jit.statePtr + OFF_V + i * 16
      if (value === undefined) return dv.getFloat64(off, true)
      dv.setFloat64(off, value, true)
      dv.setBigUint64(off + 8, 0n, true)
      return
    }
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
    const ro = this.immutableSlice(addr, length)
    if (ro) return ro.slice()
    if (this.#wasmMem) {
      const hp = this.#hostPtr(addr, length)
      if (hp) return this.#u8().slice(hp, hp + length)
    }
    // Unicorn.js exposes scalar access into Wasm memory. Bound the host
    // transfer and return an independent copy, including non-word tails.
    const bytes = new Uint8Array(length)
    const words = new Int32Array(bytes.buffer,0,length>>>2)
    if(readGuest(this,addr,length,bytes,words,0,true)>=0)throw new Error('Invalid guest read at '+hex(addr)+' length '+length)
    return bytes
  }
  zeroBytes(addr, length) {
    if (!length) return
    if (!Number.isSafeInteger(length) || length < 0 || length > 0x1000000 || !Number.isSafeInteger(addr)) throw new Error('Invalid guest write')
    const hp = this.#hostPtr(addr, length)
    if (hp) {
      this.#zeroMem(hp, length)
      const ro = this.#roOffset(addr, length)
      if (ro >= 0) this.#imageBytes.fill(0, ro, ro + length)
      return
    }
    this.write(addr, length <= zeroBuffer.length ? zeroBuffer.subarray(0, length) : new Uint8Array(length))
  }
  write(addr, data) {
    const len = data.length
    if (!len) return
    if (len>0x1000000 || !Number.isSafeInteger(addr)) throw new Error('Invalid guest write')
    const hp = this.#hostPtr(addr, len)
    if (hp) {
      if (this.#wasmMem) this.#u8().set(data, hp)
      else this.uc.writeArrayToMemory(data, hp)
      const ro = this.#roOffset(addr, len)
      if (ro >= 0) this.#imageBytes.set(data, ro)
      return
    }
    try {this.cpu.mem_write(addr,data)}
    catch {throw new Error('Invalid guest write at '+hex(addr)+' length '+len)}
  }
  // Only safe integers can cross the JS/Wasm address boundary. Page zero
  // is unmapped, so it also represents an unencodable address on input.
  mappedBytes(addr,length) {
    return Number.isSafeInteger(addr) && Number.isSafeInteger(length) &&
      this.#machine.mapped_bytes(addr,length,this.heapEnd)
  }
  copyBytes(dest,src,length) {
    if (this.#wasmMem && Number.isSafeInteger(length) && length > 0 && length <= 0x1000000 &&
        Number.isSafeInteger(dest) && Number.isSafeInteger(src)) {
      const shp = this.#hostPtr(src, length), dhp = this.#hostPtr(dest, length)
      if (shp && dhp && this.mappedBytes(src, length) && this.mappedBytes(dest, length)) {
        if (dest !== src) {
          this.#u8().copyWithin(dhp, shp, shp + length)
          const ro = this.#roOffset(dest, length)
          if (ro >= 0) this.#imageBytes.set(this.#u8().subarray(dhp, dhp + length), ro)
        }
        return
      }
    }
    const status=this.#machine.copy_bytes(Number.isSafeInteger(dest)?dest:0,Number.isSafeInteger(src)?src:0,
      Number.isSafeInteger(length)?length:-1,this.heapEnd)
    if(status===1)throw new Error('Invalid guest read for byte copy')
    if(status===2)throw new Error('Invalid guest write for byte copy')
  }
  copy(dest,src,bytes) {
    if (dest === src || !bytes) return
    if (this.#wasmMem) {
      const dhp = this.#hostPtr(dest, bytes), shp = this.#hostPtr(src, bytes)
      if (dhp && shp) {
        this.#u8().copyWithin(dhp, shp, shp + bytes)
        const ro = this.#roOffset(dest, bytes)
        if (ro >= 0) this.#imageBytes.set(this.#u8().subarray(dhp, dhp + bytes), ro)
        return
      }
    }
    if (bytes <= 64) {
      const dhp = this.#hostPtr(dest, bytes), shp = this.#hostPtr(src, bytes)
      if (dhp && shp) {
        const {uc} = this
        const backward = dest > src && dest < src + bytes
        if (!backward && ((dhp | shp) & 7) === 0) {
          let i = 0
          for (; i + 8 <= bytes; i += 8) uc.setValue(dhp + i, uc.getValue(shp + i, 'i64'), 'i64')
          for (; i < bytes; i++) uc.setValue(dhp + i, uc.getValue(shp + i, 'i8'), 'i8')
        } else if (backward) {
          for (let i = bytes - 1; i >= 0; i--) uc.setValue(dhp + i, uc.getValue(shp + i, 'i8'), 'i8')
        } else {
          for (let i = 0; i < bytes; i++) uc.setValue(dhp + i, uc.getValue(shp + i, 'i8'), 'i8')
        }
        return
      }
    }
    this.write(dest,this.read(src,bytes))
  }
  view(addr,bytes) { const b=this.read(addr,bytes);return new DataView(b.buffer,b.byteOffset,b.byteLength) }
  #scalar(addr,size,type) {
    const {uc,handle,scratch} = this
    if (!Number.isSafeInteger(addr) || uc._uc_mem_read(handle,BigInt(addr),scratch,size)) {
      throw new Error('Invalid guest read at '+hex(addr)+' length '+size)
    }
    return uc.getValue(scratch,type)
  }
  word(addr) {
    if (Number.isSafeInteger(addr)) {
      if (addr >= this.#roStart && addr + 8 <= this.#roEnd) return this.#imageView.getBigUint64(addr - this.#imgBase, true)
      const ro = this.#roOffset(addr, 8)
      if (ro >= 0) return this.#imageView.getBigUint64(ro, true)
      const hp = this.#hostPtr(addr, 8)
      if (hp) {
        if (this.#wasmMem) return this.#dv().getBigUint64(hp, true)
        if ((hp & 7) === 0) return BigInt.asUintN(64, this.uc.getValue(hp, 'i64'))
      }
    }
    return BigInt.asUintN(64, this.#scalar(addr, 8n, 'i64'))
  }
  ptr(addr) {
    if (Number.isSafeInteger(addr)) {
      if (addr >= this.#roStart && addr + 8 <= this.#roEnd) {
        const off = addr - this.#imgBase, dv = this.#imageView
        const lo = dv.getUint32(off, true), hi = dv.getUint32(off + 4, true)
        return hi < 0x200000 ? lo + hi * 4294967296 : Number(dv.getBigUint64(off, true))
      }
      const hp = this.#hostPtr(addr, 8)
      if (hp && this.#wasmMem) {
        const dv = this.#dv()
        const lo = dv.getUint32(hp, true), hi = dv.getUint32(hp + 4, true)
        return hi < 0x200000 ? lo + hi * 4294967296 : Number(dv.getBigUint64(hp, true))
      }
    }
    return Number(this.word(addr))
  }
  u32(addr) {
    if (Number.isSafeInteger(addr)) {
      if (addr >= this.#roStart && addr + 4 <= this.#roEnd) return this.#imageView.getUint32(addr - this.#imgBase, true)
      const ro = this.#roOffset(addr, 4)
      if (ro >= 0) return this.#imageView.getUint32(ro, true)
      const hp = this.#hostPtr(addr, 4)
      if (hp) {
        if (this.#wasmMem) return this.#dv().getUint32(hp, true)
        if ((hp & 3) === 0) return this.uc.getValue(hp, 'i32') >>> 0
      }
    }
    return this.#scalar(addr, 4n, 'i32') >>> 0
  }
  i32(addr) {
    if (Number.isSafeInteger(addr)) {
      if (addr >= this.#roStart && addr + 4 <= this.#roEnd) return this.#imageView.getInt32(addr - this.#imgBase, true)
      const ro = this.#roOffset(addr, 4)
      if (ro >= 0) return this.#imageView.getInt32(ro, true)
      const hp = this.#hostPtr(addr, 4)
      if (hp) {
        if (this.#wasmMem) return this.#dv().getInt32(hp, true)
        if ((hp & 3) === 0) return this.uc.getValue(hp, 'i32')
      }
    }
    return this.#scalar(addr, 4n, 'i32')
  }
  u16(addr) {
    if (Number.isSafeInteger(addr)) {
      if (addr >= this.#roStart && addr + 2 <= this.#roEnd) return this.#imageView.getUint16(addr - this.#imgBase, true)
      const ro = this.#roOffset(addr, 2)
      if (ro >= 0) return this.#imageView.getUint16(ro, true)
      const hp = this.#hostPtr(addr, 2)
      if (hp) {
        if (this.#wasmMem) return this.#dv().getUint16(hp, true)
        if ((hp & 1) === 0) return this.uc.getValue(hp, 'i16') & 0xffff
      }
    }
    return this.#scalar(addr, 2n, 'i16') & 0xffff
  }
  byte(addr) {
    if (Number.isSafeInteger(addr)) {
      if (addr >= this.#roStart && addr < this.#roEnd) return this.#imageBytes[addr - this.#imgBase]
      const ro = this.#roOffset(addr, 1)
      if (ro >= 0) return this.#imageBytes[ro]
      const hp = this.#hostPtr(addr, 1)
      if (hp) return this.#wasmMem ? this.#u8()[hp] : (this.uc.getValue(hp, 'i8') & 0xff)
    }
    return this.#scalar(addr, 1n, 'i8') & 0xff
  }
  rel(addr,indirect=false) {
    const off = this.i32(addr)
    if (!off) return 0
    return indirect && (off&1) ? this.ptr(addr+off-1) : addr+off
  }
  put(addr,...values) {
    const count = values.length, size = count * 8
    if (!size) return
    if (!Number.isSafeInteger(addr)) throw new Error('Invalid guest write')
    const hp = this.#hostPtr(addr, size)
    if (hp && (this.#wasmMem || (hp & 7) === 0)) {
      if (this.#wasmMem) {
        const dv = this.#dv()
        for (let i = 0; i < count; i++) {
          const v = values[i], off = hp + i * 8
          if (typeof v === 'number' && v >= 0 && v <= 0x1fffffffffffff) {
            dv.setUint32(off, v >>> 0, true)
            dv.setUint32(off + 4, (v / 4294967296) >>> 0, true)
          } else {
            dv.setBigUint64(off, BigInt.asUintN(64, BigInt(v)), true)
          }
        }
      } else {
        const {uc} = this
        for (let i = 0; i < count; i++) uc.setValue(hp + i * 8, BigInt(values[i]), 'i64')
      }
      const ro = this.#roOffset(addr, size)
      if (ro >= 0) for (let i = 0; i < count; i++) this.#imageView.setBigUint64(ro + i * 8, BigInt.asUintN(64, BigInt(values[i])), true)
      return
    }
    if (size>this.scratchBytes) return this.write(addr,new Uint8Array(new BigUint64Array(values.map(BigInt)).buffer))
    for (let i=0;i<count;i++) this.uc.setValue(this.scratch+i*8,BigInt(values[i]),'i64')
    if (this.uc._uc_mem_write(this.handle,BigInt(addr),this.scratch,BigInt(size))) {
      throw new Error('Invalid guest write at '+hex(addr)+' length '+size)
    }
  }
  put32(addr,...values) {
    const count = values.length, size = count * 4
    if (!size) return
    if (!Number.isSafeInteger(addr)) throw new Error('Invalid guest write')
    const hp = this.#hostPtr(addr, size)
    if (hp && (this.#wasmMem || (hp & 3) === 0)) {
      if (this.#wasmMem) {
        const dv = this.#dv()
        for (let i = 0; i < count; i++) dv.setUint32(hp + i * 4, values[i] >>> 0, true)
      } else {
        const {uc} = this
        for (let i = 0; i < count; i++) uc.setValue(hp + i * 4, values[i] | 0, 'i32')
      }
      const ro = this.#roOffset(addr, size)
      if (ro >= 0) for (let i = 0; i < count; i++) this.#imageView.setUint32(ro + i * 4, values[i] >>> 0, true)
      return
    }
    this.write(addr,new Uint8Array(new Uint32Array(values).buffer))
  }
  put8(addr,value) {
    if (!Number.isSafeInteger(addr)) throw new Error('Invalid guest write')
    const hp = this.#hostPtr(addr, 1)
    if (hp) {
      if (this.#wasmMem) this.#u8()[hp] = value & 0xff
      else this.uc.setValue(hp, value & 0xff, 'i8')
      const ro = this.#roOffset(addr, 1)
      if (ro >= 0) this.#imageBytes[ro] = value & 0xff
      return
    }
    this.write(addr,Uint8Array.of(value))
  }
  string(addr,length,fixedDecoder=decoder) {
    if (!addr) return ''
    if (length !== undefined) {
      const ro = this.immutableSlice(addr, length)
      if (ro) return fixedDecoder.decode(ro)
      if (this.#wasmMem) {
        const hp = this.#hostPtr(addr, length)
        if (hp) return fixedDecoder.decode(this.#u8().subarray(hp, hp + length))
      }
      return fixedDecoder.decode(this.read(addr, length))
    }
    if (Number.isSafeInteger(addr) && addr >= this.#roStart && addr < this.#roEnd) {
      const start = addr - this.#imgBase, end = this.#imageBytes.indexOf(0, start)
      if (end >= start && end <= this.#roEnd - this.#imgBase && end - start < 16384) {
        return decoder.decode(this.#imageBytes.subarray(start, end))
      }
    }
    if (this.#wasmMem && Number.isSafeInteger(addr)) {
      let hp = 0, avail = 0
      if (addr >= HEAP_BASE && addr < this.heapEnd) {
        const off = addr - HEAP_BASE, inChunk = off & 0xfffff, p = this.#heapPtrs[off >>> 20]
        if (p) { hp = p + inChunk; avail = Math.min(0x100000 - inChunk, this.heapEnd - addr) }
      } else if (addr >= this.#imgBase && addr < this.#imgEnd && this.#imgPtr) {
        hp = this.#imgPtr + (addr - this.#imgBase); avail = this.#imgEnd - addr
      } else if (addr >= STACK_BASE && addr < STACK_BASE + STACK_SIZE && this.#stackPtr) {
        hp = this.#stackPtr + (addr - STACK_BASE); avail = STACK_BASE + STACK_SIZE - addr
      } else if (addr >= DYLD_BASE && addr < DYLD_BASE + DYLD_SIZE && this.#dyldPtr) {
        hp = this.#dyldPtr + (addr - DYLD_BASE); avail = DYLD_BASE + DYLD_SIZE - addr
      }
      if (hp && avail > 0) {
        const u8 = this.#u8(), end = u8.indexOf(0, hp)
        if (end >= hp && end - hp < avail && end - hp < 16384) {
          return decoder.decode(u8.subarray(hp, end))
        }
      }
    }
    return this.#machine.guestString(addr)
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
    const depth = this.#machine.enter()
    if (!depth) throw new Error('Too many nested guest callbacks')
    if (this.#jitRegsLive) {
      const sp = this.#jit.statePtr
      const useLinearSave = depth <= 32 && this.#jitSavePtr !== 0
      const saveBase = useLinearSave ? this.#jitSavePtr + (depth - 1) * 800 : 0
      let save = null
      const u8 = this.#u8()
      if (useLinearSave) {
        u8.copyWithin(saveBase, sp, sp + 268)
        u8.copyWithin(saveBase + 268, sp + 320, sp + 336)
        u8.copyWithin(saveBase + 284, sp + 384, sp + 896)
      } else {
        save = this.#jitContexts[depth - 1] ??= new Uint8Array(796)
        save.set(u8.subarray(sp, sp + 268), 0)
        save.set(u8.subarray(sp + 320, sp + 336), 268)
        save.set(u8.subarray(sp + 384, sp + 896), 284)
      }
      try {
        const dv = this.#dv()
        const setX = (n, v) => {
          const off = sp + OFF_X + n * 8
          if (typeof v === 'number' && v >= 0 && v <= 0x1fffffffffffff) {
            dv.setUint32(off, v >>> 0, true)
            dv.setUint32(off + 4, (v / 4294967296) >>> 0, true)
          } else {
            dv.setBigUint64(off, BigInt.asUintN(64, BigInt(v)), true)
          }
        }
        if (Array.isArray(registers)) {
          for (let i = 0; i < registers.length; i++) {
            if (i >= 31) throw new Error('Unknown register ' + i)
            setX(i, registers[i])
          }
        } else {
          for (const i in registers) {
            const c = i.charCodeAt(0)
            if (c >= 48 && c <= 57) {
              const len = i.length
              if (len === 1) setX(c - 48, registers[i])
              else if (len === 2 && c >= 49 && c <= 51) {
                const c2 = i.charCodeAt(1)
                const n = (c - 48) * 10 + (c2 - 48)
                if (c2 >= 48 && c2 <= 57 && n < 31) setX(n, registers[i])
                else throw new Error('Unknown register ' + i)
              } else throw new Error('Unknown register ' + i)
            } else {
              this.reg(i, registers[i])
            }
          }
        }
        const retAddr = this.returnAddress
        const lrOff = sp + OFF_X + 30 * 8
        const dv2 = this.#dv()
        dv2.setUint32(lrOff, retAddr >>> 0, true)
        dv2.setUint32(lrOff + 4, (retAddr / 4294967296) >>> 0, true)
        return this.run(address)
      } finally {
        this.#machine.leave()
        if (this.#jit) {
          const u8r = this.#u8(), spr = this.#jit.statePtr
          if (useLinearSave) {
            u8r.copyWithin(spr, saveBase, saveBase + 268)
            u8r.copyWithin(spr + 320, saveBase + 268, saveBase + 284)
            u8r.copyWithin(spr + 384, saveBase + 284, saveBase + 796)
          } else {
            u8r.set(save.subarray(0, 268), spr)
            u8r.set(save.subarray(268, 284), spr + 320)
            u8r.set(save.subarray(284, 796), spr + 384)
          }
        }
      }
    }
    let saved
    try {
      // Restore every register, including SIMD lanes and condition flags.
      const context = this.contexts[depth-1] ??= this.cpu.context_alloc()
      this.cpu.context_save(context)
      saved = context
      const {uc, handle, regs} = this, b = this.#regBuf
      let count = 0
      if (Array.isArray(registers)) {
        for (let i = 0; i < registers.length; i++) {
          if (i >= 31) throw new Error('Unknown register ' + i)
          uc.setValue(b + 192 + count * 4, regs[i], 'i32')
          uc.setValue(b + 448 + count * 8, BigInt(registers[i]), 'i64')
          count++
        }
      } else {
        for (const i in registers) {
          const c = i.charCodeAt(0)
          let id
          if (c >= 48 && c <= 57) {
            const n = +i
            if (Number.isInteger(n) && n >= 0 && n < 31 && String(n) === i) id = regs[n]
            else throw new Error('Unknown register ' + i)
          } else {
            id = uc['ARM64_REG_' + i]
            if (id === undefined) throw new Error('Unknown register ' + i)
          }
          if (count < 31) {
            uc.setValue(b + 192 + count * 4, id, 'i32')
            uc.setValue(b + 448 + count * 8, BigInt(registers[i]), 'i64')
            count++
          } else {
            this.reg(c >= 48 && c <= 57 ? +i : i, registers[i])
          }
        }
      }
      uc.setValue(b + 192 + count * 4, regs[30], 'i32')
      uc.setValue(b + 448 + count * 8, BigInt(this.returnAddress), 'i64')
      count++
      if (uc._uc_reg_write_batch(handle, b + 192, b + 320, count)) throw new Error('Cannot write call registers')
      return this.run(address)
    } finally {
      this.#machine.leave()
      if (saved!==undefined) this.cpu.context_restore(saved)
    }
  }
  instructionWordAt(pc) {
    const at = typeof pc === 'bigint' ? Number(pc) : Number(pc)
    if (!Number.isSafeInteger(at) || at < 0 || (at & 3) !== 0) return null
    try {
      if (this.#readCodeU32) {
        if (at >= this.#imgBase && at + 4 <= this.#imgEnd) return this.#readCodeU32(at) >>> 0
        if (this.#stubCodePtr && this.#stubLayout &&
            at >= this.#stubLayout.code && at + 4 <= this.#stubLayout.code + this.#stubCursor) {
          return this.#readCodeU32(at) >>> 0
        }
      }
      if (at >= this.#imgBase && at + 4 <= this.#imgEnd) {
        return this.#imageView.getUint32(at - this.#imgBase, true) >>> 0
      }
      const ro = this.#roOffset(at, 4)
      if (ro >= 0) return this.#imageView.getUint32(ro, true) >>> 0
      if (this.#stubCodePtr && this.#stubLayout &&
          at >= this.#stubLayout.code && at + 4 <= this.#stubLayout.code + this.#stubCursor) {
        const off = at - this.#stubLayout.code
        if (this.#wasmMem) return this.#dv().getUint32(this.#stubCodePtr + off, true) >>> 0
      }
      return this.u32(at) >>> 0
    } catch { return null }
  }
  disassemble(word, pc = 0) { return disasmArm64(word, pc) }
  disasm(word, pc = 0) { return disasmArm64(word, pc) }
  disasmInsn(word, pc = 0) { return disasmArm64(word, pc) }
  disassembleAt(pc) {
    const at = pc === undefined ? this.reg('PC') : pc
    const word = this.instructionWordAt(at)
    return word === null ? null : disasmArm64(word, at)
  }
  disasmAt(pc) { return this.disassembleAt(pc) }
  instructionAt(pc) { return this.disassembleAt(pc) }
  classifyInstruction(word) { return classifyArm64(word) }
  arm64InsnClass(word) { return classifyArm64(word) }
  className(cls) { return arm64ClassName(cls) }
  branchTarget(word, pc = 0) { return arm64BranchTarget(word, pc) }
  describeInstruction(word, pc = 0) { return describeArm64Insn(word, pc) }
  describeAt(pc) {
    const at = pc === undefined ? this.reg('PC') : pc
    const word = this.instructionWordAt(at)
    return word === null ? null : describeArm64Insn(word, at)
  }
  decodeUleb128(bytes, offset = 0) { return decodeUleb128(bytes, offset) }
  decodeSleb128(bytes, offset = 0) { return decodeSleb128(bytes, offset) }
  decodeUleb128Length(bytes, offset = 0) { return decodeUleb128Length(bytes, offset) }
  decodeSleb128Length(bytes, offset = 0) { return decodeSleb128Length(bytes, offset) }
  inspectMachO(bytes = this.sourceBytes) {
    if (bytes == null) return null
    return inspectMachO(bytes)
  }
  machoHeader(bytes = this.sourceBytes) {
    if (bytes == null) return null
    return machoHeader(bytes)
  }
  machoLoadCommands(bytes = this.sourceBytes) {
    if (bytes == null) return []
    return machoLoadCommands(bytes)
  }
  machoMagic(bytes = this.sourceBytes) {
    if (bytes == null) return 0
    return machoMagic(bytes)
  }
  machoSummary(bytes = this.sourceBytes) {
    if (bytes == null) return 'unknown'
    return machoSummary(bytes)
  }
  machoInspect(bytes = this.sourceBytes) { return this.inspectMachO(bytes) }
  get trace() {
    const machine=this.#machine
    return Array.from({length:machine.trace_count()},(_,i)=>{
      const fromValue=BigInt.asUintN(64,machine.raw.trace_field(BigInt(i),1n))
      const entry={
        name:this.names.get(machine.trace_field(i,0)),
        from:hex(fromValue),
        depth:machine.trace_field(i,2),
      }
      // Keep trace entries structurally compatible ({name, from, depth})
      // while exposing Blood-backed disassembly for diagnostics.
      try {
        const fromNumber=Number(fromValue)
        let info=null, at=fromNumber-4
        if (Number.isSafeInteger(at)) {
          const word=this.instructionWordAt(at)
          if (word!==null) info=describeArm64Insn(word,at)
        }
        if (!info) {
          const word=this.instructionWordAt(fromNumber)
          if (word!==null) info=describeArm64Insn(word,fromNumber)
        }
        if (info) {
          const extra={
            instruction:info.text, disasm:info.text, disassembly:info.text,
            word:info.word, instructionWord:info.word, pc:info.pc,
            insnClass:info.insnClass, className:info.className,
            branchTarget:info.branchTarget,
          }
          for (const key in extra) Object.defineProperty(entry,key,{
            value:extra[key], enumerable:false, configurable:true,
          })
        }
      } catch {}
      return entry
    })
  }
  #diagnostic(message, code, reason) {
    let pc = '0x0', pcValue = null
    try { pcValue = BigInt.asUintN(64, this.reg('PC')); pc = hex(pcValue) } catch {}
    const diagnostic = {
      code,
      reason,
      message,
      pc,
      instructions: this.#machine?.instructions?.() ?? 0,
      limit: this.#machine?.limit?.() ?? 0,
      blocks: this.#machine?.blocks?.() ?? 0,
      calls: this.#machine?.calls?.() ?? 0,
      exhausted: this.#machine?.exhausted?.() ?? false,
    }
    if (pcValue !== null) {
      try {
        const word = this.instructionWordAt(pcValue)
        if (word !== null) {
          const info = describeArm64Insn(word, pcValue)
          diagnostic.instruction = info.text
          diagnostic.disasm = info.text
          diagnostic.instructionWord = info.word
          diagnostic.insnClass = info.insnClass
          diagnostic.className = info.className
          diagnostic.branchTarget = info.branchTarget
          diagnostic.instructionInfo = info
        }
      } catch {}
    }
    return diagnostic
  }
  run(address) {
    this.fault = null
    this.budgetDiagnostic = null
    const direct = !this.options.trace && this.beforeStubDispatch === beforeStubDispatch &&
      this.cacheStubResult === cacheStubResult
    const status = this.#machine.execute(address, !!this.options.block, direct)
    const fail = (message, code, reason, atPc = true) => {
      const diagnostic = this.#diagnostic(message, code, reason)
      this.budgetDiagnostic = diagnostic
      const error = new Error(atPc ? `${message} at ${hex(this.reg('PC'))}` : message)
      error.code = code
      error.diagnostic = diagnostic
      throw error
    }
    if (status===3) {
      fail('Framework call budget reached', 'FRAMEWORK_CALL_BUDGET', 'framework-call-budget', false)
    }
    if (status) {
      let reason
      if (status===1) {
        const nowUs = Math.floor(performance.now() * 1000)
        const timedOut = this.#machine.deadline() <= nowUs
        const instructionExhausted = this.#machine.instructions() > this.#machine.limit()
        reason = timedOut ? 'time-budget-exceeded'
          : (instructionExhausted ? 'instruction-budget-exceeded' : 'deadline-exceeded')
        const diagnostic = this.#diagnostic('ARM64 execution budget reached', 'EXECUTION_BUDGET', reason)
        this.budgetDiagnostic = diagnostic
        const error = new Error('ARM64 execution budget reached at '+hex(this.reg('PC')))
        error.code = diagnostic.code
        error.diagnostic = diagnostic
        throw error
      }
      if (status===2) reason = 'ARM64 translation stack full'
      else if (this.fault) reason = 'Memory access to '+this.fault.address
      else reason = status===4 ? 'CPU halted' : this.uc.strerror(status-4)
      const diagnostic = this.#diagnostic(reason, 'CPU_FAULT', 'cpu-fault')
      this.budgetDiagnostic = diagnostic
      const error = new Error(reason+' at '+hex(this.reg('PC')))
      error.code = diagnostic.code
      error.diagnostic = diagnostic
      throw error
    }
    if (this.#jitRegsLive) {
      const dv = this.#dv(), sp = this.#jit.statePtr
      return [
        dv.getBigUint64(sp + OFF_X, true),
        dv.getBigUint64(sp + OFF_X + 8, true),
        dv.getBigUint64(sp + OFF_X + 16, true),
        dv.getBigUint64(sp + OFF_X + 24, true),
        dv.getBigUint64(sp + OFF_X + 32, true),
        dv.getBigUint64(sp + OFF_X + 40, true),
        dv.getBigUint64(sp + OFF_X + 48, true),
        dv.getBigUint64(sp + OFF_X + 56, true),
        dv.getBigUint64(sp + OFF_X + 168, true),
      ]
    }
    const {uc, handle} = this, b = this.#regBuf
    if (uc._uc_reg_read_batch(handle, b + 32, b + 72, 9)) throw new Error('Cannot read result registers')
    return [
      BigInt.asUintN(64, uc.getValue(b + 112, 'i64')),
      BigInt.asUintN(64, uc.getValue(b + 120, 'i64')),
      BigInt.asUintN(64, uc.getValue(b + 128, 'i64')),
      BigInt.asUintN(64, uc.getValue(b + 136, 'i64')),
      BigInt.asUintN(64, uc.getValue(b + 144, 'i64')),
      BigInt.asUintN(64, uc.getValue(b + 152, 'i64')),
      BigInt.asUintN(64, uc.getValue(b + 160, 'i64')),
      BigInt.asUintN(64, uc.getValue(b + 168, 'i64')),
      BigInt.asUintN(64, uc.getValue(b + 176, 'i64')),
    ]
  }
  dispatch(name) {throw new Error('Unimplemented iOS import '+name)}
  launch(path='App') {
    this.begin()
    const args=this.alloc(0x20)
    this.put(args,this.cstring(path),0,0,0)
    return this.call(this.image.entry,{0:1,1:args,2:args+16,3:args+24})
  }
  stats() {
    const jit = this.jitSummary()
    return { entry:hex(this.image.entry), blocks:this.blocks, translatedInstructions:this.instructions,
      calls:this.calls,heapBytes:this.arena.heap.used(), bindings:this.image.bindCount,rebases:this.image.rebaseCount,
      ...(this.arena.stats.collections ? {heapCollection:{...this.arena.stats}} : {}),
      ...(jit ? {jitStats: jit} : {}) }
  }
}

// Tools may instrument either a single guest or the shared prototype.
// Both forms must receive the same captured arguments on a cache miss.
const { beforeStubDispatch, cacheStubResult } = Arm64.prototype
