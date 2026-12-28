// The Oil compiler owns decoding, region planning and Wasm emission.
// JavaScript owns Unicorn allocations, executable Wasm modules and the
// persistent PC -> WebAssembly.Table index map for this CPU.
import createCompiler from '../wasm/jit.mjs'
import makeArm64Disasm from '../wasm/arm64-disasm.mjs'

// Pure-Blood ARM64 disassembler/classifier and Mach-O helpers. Instantiate it
// lazily so importing the CPU/JIT does not pay for a second Wasm module unless
// a trace, diagnostic, bailout or explicit inspection uses it.
let disasmWasm
export function arm64DisasmEngine() {
  return disasmWasm ??= makeArm64Disasm({})
}

export function disasmArm64(word, pc = 0) {
  return arm64DisasmEngine().disasm_insn(word, pc)
}
export const disassembleArm64 = disasmArm64
export const arm64Disasm = disasmArm64
export const arm64Disassemble = disasmArm64
export const disasmInsn = disasmArm64
export const disassembleInsn = disasmArm64
export const disassemble = disasmArm64
export const disasm = disasmArm64
export const disasm_insn = disasmArm64

export function classifyArm64(word) {
  return arm64DisasmEngine().insn_class(word)
}
export const arm64InsnClass = classifyArm64
export const insnClass = classifyArm64
export const classifyInsn = classifyArm64
export const classifyInstruction = classifyArm64
export const instructionClass = classifyArm64
export const insn_class = classifyArm64

export function arm64ClassName(cls) {
  return arm64DisasmEngine().class_name(cls)
}
export const className = arm64ClassName
export const insnClassName = arm64ClassName
export const class_name = arm64ClassName

export function arm64BranchTarget(word, pc = 0) {
  return arm64DisasmEngine().branch_target(word, pc)
}
export const branchTarget = arm64BranchTarget
export const branch_target = arm64BranchTarget

export function describeArm64Insn(word, pc = 0) {
  const engine = arm64DisasmEngine()
  const w = Number(word) >>> 0
  const cls = engine.insn_class(w)
  const text = engine.disasm_insn(w, pc)
  return {
    word: w,
    wordHex: '0x' + w.toString(16).padStart(8, '0'),
    opcode: w,
    pc: Number(pc),
    text,
    disasm: text,
    disassembly: text,
    instruction: text,
    insnClass: cls,
    className: engine.class_name(cls),
    branchTarget: engine.branch_target(w, pc),
  }
}
export const describeInstruction = describeArm64Insn

// ULEB128 / SLEB128 and Mach-O load-command inspection (Blood-owned logic).
export function decodeUleb128(bytes, offset = 0) {
  return arm64DisasmEngine().uleb128(bytes, offset)
}
export const decodeUleb128Length = (bytes, offset = 0) => arm64DisasmEngine().uleb128_len(bytes, offset)
export const decodeSleb128 = (bytes, offset = 0) => arm64DisasmEngine().sleb128(bytes, offset)
export const decodeSleb128Bits = (bytes, offset = 0) => arm64DisasmEngine().sleb128_bits(bytes, offset)
export const decodeSleb128Length = (bytes, offset = 0) => arm64DisasmEngine().sleb128_len(bytes, offset)
export const uleb128 = decodeUleb128
export const uleb128_len = decodeUleb128Length
export const uleb128_decode = decodeUleb128
export const uleb128Decode = decodeUleb128
export const uleb128Length = decodeUleb128Length
export const decodeUleb = decodeUleb128
export const sleb128 = decodeSleb128
export const sleb128_bits = decodeSleb128Bits
export const sleb128_len = decodeSleb128Length
export const sleb128_decode = decodeSleb128
export const sleb128Decode = decodeSleb128
export const sleb128Length = decodeSleb128Length
export const decodeSleb = decodeSleb128

export const machoMagic = bytes => arm64DisasmEngine().macho_magic(bytes)
export const machoHeaderSize = bytes => arm64DisasmEngine().macho_header_size(bytes)
export const machoCpuType = bytes => arm64DisasmEngine().macho_cpu_type(bytes)
export const machoFileType = bytes => arm64DisasmEngine().macho_file_type(bytes)
export const machoNcmds = bytes => arm64DisasmEngine().macho_ncmds(bytes)
export const machoSizeofcmds = bytes => arm64DisasmEngine().macho_sizeofcmds(bytes)
export const machoLoadCommand = (bytes, index) => arm64DisasmEngine().macho_load_command(bytes, index)
export const machoLoadCommandOffset = (bytes, index) => arm64DisasmEngine().macho_load_command_offset(bytes, index)
export const machoFindCommand = (bytes, command) => arm64DisasmEngine().macho_find_command(bytes, command)
export const machoHasCommand = (bytes, command) => arm64DisasmEngine().macho_has_command(bytes, command)
export const machoCommandCount = (bytes, command) => arm64DisasmEngine().macho_command_count(bytes, command)
export const machoCommandName = command => arm64DisasmEngine().macho_command_name(command)
export const machoCommandKind = command => arm64DisasmEngine().macho_command_kind(command)
export const machoSummary = bytes => arm64DisasmEngine().macho_summary(bytes)
export const machoScan = bytes => arm64DisasmEngine().macho_scan(bytes)
export const machoCommandTableValid = bytes => arm64DisasmEngine().macho_command_table_valid(bytes)
export const machoFatArchCount = bytes => arm64DisasmEngine().macho_fat_arch_count(bytes)
export const machoFatArchCpu = (bytes, index) => arm64DisasmEngine().macho_fat_arch_cpu(bytes, index)
export const machoFatArchOffset = (bytes, index) => arm64DisasmEngine().macho_fat_arch_offset(bytes, index)
export const machoFatArchSize = (bytes, index) => arm64DisasmEngine().macho_fat_arch_size(bytes, index)
export const machoFatArm64Offset = bytes => arm64DisasmEngine().macho_fat_arm64_offset(bytes)
export const machoFatArm64Size = bytes => arm64DisasmEngine().macho_fat_arm64_size(bytes)
export const macho_magic = machoMagic
export const macho_header_size = machoHeaderSize
export const macho_cpu_type = machoCpuType
export const macho_file_type = machoFileType
export const macho_ncmds = machoNcmds
export const macho_sizeofcmds = machoSizeofcmds
export const macho_load_command = machoLoadCommand
export const macho_load_command_offset = machoLoadCommandOffset
export const macho_find_command = machoFindCommand
export const macho_has_command = machoHasCommand
export const macho_command_count = machoCommandCount
export const macho_command_name = machoCommandName
export const macho_command_kind = machoCommandKind
export const macho_summary = machoSummary
export const macho_scan = machoScan
export const macho_command_table_valid = machoCommandTableValid
export const macho_fat_arch_count = machoFatArchCount
export const macho_fat_arch_cpu = machoFatArchCpu
export const macho_fat_arch_offset = machoFatArchOffset
export const macho_fat_arch_size = machoFatArchSize
export const macho_fat_arm64_offset = machoFatArm64Offset
export const macho_fat_arm64_size = machoFatArm64Size

export function machoHeader(bytes) {
  const e = arm64DisasmEngine()
  const magic = e.macho_magic(bytes)
  return {
    magic,
    magicHex: '0x' + magic.toString(16),
    headerSize: e.macho_header_size(bytes),
    cpuType: e.macho_cpu_type(bytes),
    fileType: e.macho_file_type(bytes),
    ncmds: e.macho_ncmds(bytes),
    sizeofcmds: e.macho_sizeofcmds(bytes),
    commandTableValid: e.macho_command_table_valid(bytes),
    summary: e.macho_summary(bytes),
  }
}

export function machoLoadCommands(bytes) {
  const e = arm64DisasmEngine()
  const ncmds = e.macho_ncmds(bytes)
  if (!ncmds || !e.macho_command_table_valid(bytes)) return []
  const commands = []
  for (let i = 0; i < ncmds; i++) {
    const offset = e.macho_load_command_offset(bytes, i)
    if (!offset) break
    const command = e.macho_load_command(bytes, i)
    commands.push({
      index: i,
      offset,
      command,
      commandHex: '0x' + command.toString(16),
      name: e.macho_command_name(command),
      kind: e.macho_command_kind(command),
    })
  }
  return commands
}

export function inspectMachO(bytes) {
  const e = arm64DisasmEngine()
  const magic = e.macho_magic(bytes)
  const fat = magic === 0xcafebabe || magic === 0xcafebabf
  const fatArchCount = e.macho_fat_arch_count(bytes)
  const arm64Offset = e.macho_fat_arm64_offset(bytes)
  const arm64Size = e.macho_fat_arm64_size(bytes)
  return {
    magic,
    magicHex: '0x' + magic.toString(16),
    headerSize: e.macho_header_size(bytes),
    cpuType: e.macho_cpu_type(bytes),
    fileType: e.macho_file_type(bytes),
    ncmds: e.macho_ncmds(bytes),
    sizeofcmds: e.macho_sizeofcmds(bytes),
    commandTableValid: e.macho_command_table_valid(bytes),
    valid: e.macho_command_table_valid(bytes),
    fat,
    fatArchCount,
    arm64Offset,
    arm64Size,
    commands: machoLoadCommands(bytes),
    summary: e.macho_summary(bytes),
  }
}
export const machoInspect = inspectMachO
export const inspectMachOHeader = inspectMachO
export const parseMachO = inspectMachO

export const swiftIsSymbol = symbol => arm64DisasmEngine().swift_is_symbol(symbol)
export const swiftSymbolKind = symbol => arm64DisasmEngine().swift_symbol_kind(symbol)
export const swiftClassify = symbol => arm64DisasmEngine().swift_classify(symbol)
export const swiftModule = symbol => arm64DisasmEngine().swift_module(symbol)
export const swiftType = symbol => arm64DisasmEngine().swift_type(symbol)
export const swiftFunction = symbol => arm64DisasmEngine().swift_function(symbol)
export const swiftDemangle = symbol => arm64DisasmEngine().swift_demangle(symbol)
export const swift_demangle = swiftDemangle
export const swift_is_symbol = swiftIsSymbol
export const swift_symbol_kind = swiftSymbolKind
export const swift_module = swiftModule
export const swift_type = swiftType
export const swift_function = swiftFunction
export const swift_classify = swiftClassify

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
    bailoutInstructions: {},
    bailoutDetails: {},
    tier0Runs: 0,
    compileMs: 0,
  }

  constructor(uc, memory) {
    this.uc = uc
    this.memory = memory
    try {
      this.statePtr = uc._malloc(STATE_BYTES)
      this.heapTablePtr = uc._malloc(1024)
      this.hashTablePtr = uc._malloc(HASH_BYTES)
      if (!this.statePtr || !this.heapTablePtr || !this.hashTablePtr) {
        throw new Error('Could not allocate ARM64 JIT state buffers')
      }
      this.#refresh()
      this.#u8.fill(0, this.statePtr, this.statePtr + STATE_BYTES)
      this.#u8.fill(0, this.heapTablePtr, this.heapTablePtr + 1024)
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
    try {
      const info = describeArm64Insn(word, 0)
      this.stats.bailoutInstructions[key] = info.text
      this.stats.bailoutDetails[key] = info
    } catch {
      this.stats.bailoutInstructions[key] ??= ''
    }
  }

  disassemble(word, pc = 0) { return disasmArm64(word, pc) }
  disasm(word, pc = 0) { return disasmArm64(word, pc) }
  classify(word) { return classifyArm64(word) }
  className(cls) { return arm64ClassName(cls) }
  branchTarget(word, pc = 0) { return arm64BranchTarget(word, pc) }
  describeInstruction(word, pc = 0) { return describeArm64Insn(word, pc) }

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
    const instructions = { ...this.stats.bailoutInstructions }
    const details = { ...this.stats.bailoutDetails }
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
      bailoutInstructions: instructions,
      bailoutDisasm: { ...instructions },
      bailoutDetails: details,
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
