// The Oil compiler owns decoding, region planning and Wasm emission.
// JavaScript owns Unicorn allocations, executable Wasm modules and the
// persistent PC -> WebAssembly.Table index map for this CPU.
import createCompiler from '../wasm/jit.mjs'

// Shared CPU state buffer layout (1024 bytes in uc.wasmMemory)
export const STATE_BYTES = 1024
export const OFF_X = 0                // X0..X30: 31 * 8 = 248 bytes (0..247)
export const OFF_SP = 248             // SP: i64
export const OFF_PC = 256             // PC: i64
export const OFF_NZCV = 264           // NZCV: i32 (bits 31..28)
export const OFF_BUDGET = 268         // remaining insn budget in current burst: i32
export const OFF_EXECUTED = 272       // insns executed in current run(): i64 (kept for ABI compat)
export const OFF_BLOCKS = 280         // blocks executed in current run(): i32 (low 32 of 280..287)
export const OFF_STOP_PC = 288        // stopPc: i64
export const OFF_RETURN_PC = 296      // returnPc: i64
export const OFF_LAST_SYMBOL = 304    // lastSymbol: i64
export const OFF_HEAP_SIZE = 312      // heapEnd - HEAP_BASE: i64
export const OFF_TPIDRRO = 320        // TPIDRRO_EL0: i64
export const OFF_TPIDR = 328          // TPIDR_EL0: i64
export const OFF_IMG_BASE = 336       // imgBase: i64
export const OFF_IMG_SIZE = 344       // imgSize: i64
export const OFF_IMG_PTR = 352        // imgPtr: i32
export const OFF_STACK_PTR = 356      // stackPtr: i32
export const OFF_RW_BASE = 360        // writable image segment base: i64
export const OFF_RW_SIZE = 368        // writable image segment size: i64
export const OFF_STUB_DATA_PTR = 376  // stubDataPtr: i32
export const OFF_STUB_CODE_PTR = 380  // stubCodePtr: i32
export const OFF_V = 384              // V0..V31: 32 * 16 = 512 bytes (384..895)
export const OFF_DYLD_PTR = 896       // dyldPtr: i32
export const OFF_HEAP_TABLE = 900     // heapTablePtr (64 * i32): i32
export const OFF_HASH_TABLE = 904     // hashTablePtr (HASH_SLOTS * 16): i32
export const OFF_EXIT_INFO = 908      // i32
export const OFF_STUB_DATA_SIZE = 912 // i64
export const OFF_STUB_CODE_SIZE = 920 // i64
export const OFF_EVICTIONS = 932      // monotonic dispatch-cache eviction counter: i32
export const OFF_STRADDLE = 960       // 32-byte staging buffer for 1 MiB chunk-straddling loads/stores (960..991)

// Exit codes returned by run_loop / compiled regions
export const EXIT_DISPATCH = 0   // continue Wasm dispatch at state.PC
export const EXIT_STOP = 1       // PC == returnPc or PC == stopPc
export const EXIT_SYMBOL = 2     // PC is a dyld symbol trap
export const EXIT_UNCOMPILED = 3 // PC not found in hash table
export const EXIT_BUDGET = 4     // instruction budget slice reached 0
export const EXIT_BAILOUT = 5    // unsupported instruction or slow-path memory fault

const HASH_BYTES = 131072 * 16
const INITIAL_TABLE_SIZE = 4096
const MAX_TABLE_SIZE = 65536

// Immutable helper code can be compiled once per worker. Each instance
// binds only its own Unicorn memory and table. Region bytes are consumed
// synchronously before the compiler can reuse its workspace.
let dispatchModule, addressModule, supportsSimd
function emitted(compiler, size) {
  const start = compiler.module_offset()
  return compiler.bytes.subarray(start, start + size)
}

// Keep this public decoder independent of the lifetime of any guest.
let masks
export function decodeBitMasks(N, imms, immr, immediate, is64) {
  if (!masks) {
    const unused = () => { throw new Error('No guest attached to the bitmask decoder') }
    masks = createCompiler({ read_instruction: unused, read_got: unused, has_entry: unused, publish_entry: unused })
    masks.initialize()
  }
  if (!masks.decode_masks(N, imms, immr, immediate, is64)) return null
  return { wmask: masks.cells[2], tmask: masks.cells[3] }
}

export class Arm64Jit {
  #compiler
  #reader
  #link
  #burst
  #buffer
  #dv
  #u8
  #deferredPc = null
  nextFnIdx = 1
  compiled = new Map()
  blacklisted = new Set()
  lastExecuted = 0
  lastBlocks = 0
  lastNextPc = 0n
  stats = {
    regionsCompiled: 0,
    blocksCompiled: 0,
    wasmBytes: 0,
    jitInstructions: 0,
    jitBlocks: 0,
    dispatchHits: 0,
    cacheEvictions: 0,
    adaptiveDefers: 0,
    bailouts: 0,
    bailoutOpcodes: {},
    tier0Runs: 0,
    compileMs: 0,
  }

  constructor(uc, memory) {
    this.uc = uc
    this.memory = memory
    try {
      this.statePtr = uc._malloc(STATE_BYTES)
      this.heapTablePtr = uc._malloc(256)
      this.hashTablePtr = uc._malloc(HASH_BYTES)
      if (!this.statePtr || !this.heapTablePtr || !this.hashTablePtr) {
        throw new Error('Could not allocate ARM64 JIT state buffers')
      }
      this.#refresh()
      this.#u8.fill(0, this.statePtr, this.statePtr + STATE_BYTES)
      this.#u8.fill(0, this.heapTablePtr, this.heapTablePtr + 256)
      this.#u8.fill(0, this.hashTablePtr, this.hashTablePtr + HASH_BYTES)
      this.#dv.setInt32(this.statePtr + OFF_HEAP_TABLE, this.heapTablePtr, true)
      this.#dv.setInt32(this.statePtr + OFF_HASH_TABLE, this.hashTablePtr, true)

      const compiler = this.#compiler = createCompiler({
        read_instruction: pc => this.#reader(pc) >>> 0,
        read_got: ptr => this.dv().getBigUint64(ptr, true),
        has_entry: pc => this.compiled.has(pc),
        publish_entry: (pc, block) => {
          this.compiled.set(pc, this.nextFnIdx * 65536 + block)
          this.#link(this.statePtr, BigInt(pc), this.nextFnIdx, block)
        },
      })
      compiler.initialize()
      supportsSimd ??= WebAssembly.validate(emitted(compiler, compiler.simd_probe()))
      compiler.set_simd(supportsSimd)
      // Expose the original typed views without a second copy of the tables.
      const { buffer, byteOffset } = compiler.bytes
      this.compiledBloom = new Uint32Array(buffer, byteOffset + compiler.bloom_offset(), 16384)
      this.hotCounts = new Uint8Array(buffer, byteOffset + compiler.hot_offset(), 65536)

      dispatchModule ??= new WebAssembly.Module(emitted(compiler, compiler.dispatcher()))
      addressModule ??= new WebAssembly.Module(emitted(compiler, compiler.address_helpers()))
      this.table = new WebAssembly.Table({ element: 'anyfunc', initial: INITIAL_TABLE_SIZE, maximum: MAX_TABLE_SIZE })
      const { run, link, burst } = new WebAssembly.Instance(dispatchModule, { e: { m: memory, t: this.table } }).exports
      this.runLoop = run
      this.#link = link
      this.#burst = burst
      const { r, w, f } = new WebAssembly.Instance(addressModule, { e: { m: memory } }).exports
      this.regionImports = { e: { m: memory, r, w, f } }
    } catch (error) {
      this.close()
      throw error
    }
  }

  #refresh() {
    const buffer = this.#buffer = this.memory.buffer
    this.#dv = new DataView(buffer)
    this.#u8 = new Uint8Array(buffer)
  }

  dv() {
    if (this.memory.buffer !== this.#buffer) this.#refresh()
    return this.#dv
  }

  u8() {
    if (this.memory.buffer !== this.#buffer) this.#refresh()
    return this.#u8
  }

  setLayout({ imgBase, imgSize, imgPtr, rwBase, rwSize, stackPtr, dyldPtr, stubDataPtr, stubDataSize, stubCodePtr, stubCodeSize, returnPc }) {
    const dv = this.dv(), s = this.statePtr
    if (imgBase !== undefined) dv.setBigUint64(s + OFF_IMG_BASE, BigInt(imgBase), true)
    if (imgSize !== undefined) dv.setBigUint64(s + OFF_IMG_SIZE, BigInt(imgSize), true)
    if (imgPtr !== undefined) dv.setInt32(s + OFF_IMG_PTR, imgPtr, true)
    if (rwBase !== undefined) dv.setBigUint64(s + OFF_RW_BASE, BigInt(rwBase), true)
    if (rwSize !== undefined) dv.setBigUint64(s + OFF_RW_SIZE, BigInt(rwSize), true)
    if (stackPtr !== undefined) dv.setInt32(s + OFF_STACK_PTR, stackPtr, true)
    if (dyldPtr !== undefined) dv.setInt32(s + OFF_DYLD_PTR, dyldPtr, true)
    if (stubDataPtr !== undefined) dv.setInt32(s + OFF_STUB_DATA_PTR, stubDataPtr, true)
    if (stubDataSize !== undefined) dv.setBigUint64(s + OFF_STUB_DATA_SIZE, BigInt(stubDataSize), true)
    if (stubCodePtr !== undefined) dv.setInt32(s + OFF_STUB_CODE_PTR, stubCodePtr, true)
    if (stubCodeSize !== undefined) dv.setBigUint64(s + OFF_STUB_CODE_SIZE, BigInt(stubCodeSize), true)
    if (returnPc !== undefined) dv.setBigUint64(s + OFF_RETURN_PC, BigInt(returnPc), true)
    this.#compiler.raw.layout(dv.getBigUint64(s + OFF_IMG_BASE, true), dv.getBigUint64(s + OFF_IMG_SIZE, true),
      dv.getUint32(s + OFF_IMG_PTR, true), dv.getBigUint64(s + OFF_STUB_CODE_SIZE, true))
  }

  setHeapChunk(index, ptr) {
    this.dv().setInt32(this.heapTablePtr + index * 4, ptr, true)
  }

  setHeapSize(size) {
    this.dv().setBigUint64(this.statePtr + OFF_HEAP_SIZE, BigInt(size), true)
  }

  isCompiled(pc) {
    return Number.isSafeInteger(pc) && this.#compiler.is_compiled(pc)
  }

  bumpHot(pc) {
    return this.#compiler.bump_hot(pc)
  }

  // Occupancy of the WebAssembly dispatch table. The JS table starts at
  // 4096 entries and grows up to MAX_TABLE_SIZE; also consider the fixed
  // maximum so a near-full table triggers gating before growth is attempted.
  dispatchOccupancy() {
    if (!this.table?.length) return 0
    // A completely full JS table is about to grow (4096 -> 8192 -> ...), so
    // only count occupancy after growth against the fixed maximum capacity.
    const current = this.nextFnIdx < this.table.length
      ? this.nextFnIdx / this.table.length
      : this.nextFnIdx / MAX_TABLE_SIZE
    return Math.max(current, this.nextFnIdx / MAX_TABLE_SIZE)
  }

  // Once the dispatch table is over 80% occupied, cold one-shot init blocks
  // must be seen twice before they can evict hot UI/layout blocks.
  hotnessThreshold() {
    return this.dispatchOccupancy() > 0.8 ? 2 : 1
  }

  #syncEvictions() {
    if (!this.statePtr) return
    const count = this.dv().getUint32(this.statePtr + OFF_EVICTIONS, true)
    if (count !== this.stats.cacheEvictions) this.stats.cacheEvictions = count
  }

  recordBailout(opcode) {
    this.stats.bailouts++
    const word = Number(opcode) >>> 0
    const key = '0x' + word.toString(16).padStart(8, '0')
    this.stats.bailoutOpcodes[key] = (this.stats.bailoutOpcodes[key] ?? 0) + 1
  }

  // Adaptive deferral is a deliberate cold tier-0 step, not an unsupported
  // opcode bailout; keep it out of the opcode histogram and bailout count.
  consumeAdaptiveDefer(pc) {
    if (this.#deferredPc === null || this.#deferredPc !== pc) return false
    this.#deferredPc = null
    return true
  }

  jitStats() {
    this.#syncEvictions()
    const opcodes = { ...this.stats.bailoutOpcodes }
    return {
      regionsCompiled: this.stats.regionsCompiled,
      compiledRegions: this.stats.regionsCompiled,
      blocksCompiled: this.stats.blocksCompiled,
      compiledBlocks: this.stats.blocksCompiled,
      wasmBytes: this.stats.wasmBytes,
      jitInstructions: this.stats.jitInstructions,
      jitBlocks: this.stats.jitBlocks,
      dispatchHits: this.stats.dispatchHits,
      cacheEvictions: this.stats.cacheEvictions,
      adaptiveDefers: this.stats.adaptiveDefers,
      bailouts: this.stats.bailouts,
      bailoutOpcodes: opcodes,
      bailoutHistogram: { ...opcodes },
      tier0Runs: this.stats.tier0Runs,
      compileMs: this.stats.compileMs,
      tableOccupancy: this.dispatchOccupancy(),
      hotnessThreshold: this.hotnessThreshold(),
    }
  }

  ensureCompiled(pc, readU32, codeMin, codeMax, allowAdaptiveGate = true) {
    const existing = this.compiled.get(pc)
    if (existing !== undefined) {
      this.#link(this.statePtr, BigInt(pc), existing >>> 16, existing & 0xffff)
      this.#syncEvictions()
      return true
    }
    if (this.blacklisted.has(pc) || this.nextFnIdx >= MAX_TABLE_SIZE || this.#reader) return false
    if (!Number.isSafeInteger(pc) || !Number.isSafeInteger(codeMin) || !Number.isSafeInteger(codeMax) ||
        codeMin < 0 || pc < codeMin || pc + 4 > codeMax || (pc & 3) !== 0) return false
    if (allowAdaptiveGate && this.hotnessThreshold() > 1 && this.bumpHot(pc) < this.hotnessThreshold()) {
      this.stats.adaptiveDefers++
      this.#deferredPc = pc
      this.#syncEvictions()
      return false
    }
    this.#deferredPc = null

    const compiler = this.#compiler
    const t0 = performance.now()
    let size
    this.#reader = readU32
    try {
      size = compiler.compile_region(pc, codeMin, codeMax)
    } finally {
      this.#reader = undefined
    }
    if (!size) {
      this.stats.compileMs += performance.now() - t0
      this.blacklisted.add(pc)
      return false
    }
    const module = new WebAssembly.Module(emitted(compiler, size))
    const { f } = new WebAssembly.Instance(module, this.regionImports).exports
    this.stats.compileMs += performance.now() - t0

    if (this.nextFnIdx >= this.table.length) {
      const target = Math.min(MAX_TABLE_SIZE, Math.max(this.table.length * 2, this.nextFnIdx + 1))
      this.table.grow(target - this.table.length)
    }
    this.table.set(this.nextFnIdx, f)
    this.stats.blocksCompiled += compiler.publish()
    // A large region can evict its own first block while being linked.
    this.#link(this.statePtr, BigInt(pc), this.nextFnIdx++, 0)
    this.stats.regionsCompiled++
    this.stats.wasmBytes += size
    this.#syncEvictions()
    return true
  }

  // Zero-allocation hot burst runner (writes lastExecuted / lastBlocks / lastNextPc)
  runBurstFast(pc, stopPc, lastSymbol, budgetSlice) {
    const s = this.statePtr
    const exit = this.#burst(s, pc, stopPc, lastSymbol, budgetSlice)
    const dv = this.dv()
    const executed = budgetSlice - dv.getInt32(s + OFF_BUDGET, true)
    const blocks = dv.getUint32(s + OFF_BLOCKS, true)
    const nextPc = dv.getBigUint64(s + OFF_PC, true)
    this.lastExecuted = executed
    this.lastBlocks = blocks
    this.lastNextPc = nextPc
    this.stats.jitInstructions += executed
    this.stats.jitBlocks += blocks
    this.stats.dispatchHits += blocks
    this.#syncEvictions()
    return exit
  }

  runBurst(pc, stopPc, lastSymbol, budgetSlice) {
    const exit = this.runBurstFast(pc, stopPc, lastSymbol, budgetSlice)
    return { exit, executed: this.lastExecuted, blocks: this.lastBlocks, nextPc: this.lastNextPc }
  }

  close() {
    if (!this.uc) return
    const uc = this.uc
    this.uc = null
    if (this.statePtr) { uc._free(this.statePtr); this.statePtr = 0 }
    if (this.heapTablePtr) { uc._free(this.heapTablePtr); this.heapTablePtr = 0 }
    if (this.hashTablePtr) { uc._free(this.hashTablePtr); this.hashTablePtr = 0 }
  }
}
