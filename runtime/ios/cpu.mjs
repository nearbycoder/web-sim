import { hex, parseImage } from './image.mjs'
import { GuestArena } from './arena.mjs'
import { arm64Machine, readGuest, zeroBuffer } from './oil.mjs'

// The guest sees separate ARM64 virtual addresses. A branch to the (non-
// executable) dyld symbol arena yields to the host, including indirect calls
// through value witnesses. Guest code never receives a host function pointer.
const decoder = new TextDecoder(), encoder = new TextEncoder()
const quota = n => Math.max(0,Math.min(Number.MAX_SAFE_INTEGER,Math.trunc(n)))

const DYLD_BASE = 0x180000000, DYLD_SIZE = 0x800000
const HEAP_BASE = 0x200000000, HEAP_SIZE = 0x4000000
const STACK_BASE = 0x300000000, STACK_SIZE = 0x800000
const STUB_FILTER_SIZE = 16384, STUB_CONSTS_MAX = 512, STUB_FRESH_PTR_SIZE = 131072
const SLAB_BYTES = 262144
const SLAB_MAGIC_HI = 0x534c4142, SLAB_MAGIC_LO = 0x4d414749
const SLAB_MAGIC_2 = (BigInt(SLAB_MAGIC_HI) << 32n) | BigInt(SLAB_MAGIC_LO)
const LAYOUT_KEYS = [
  'code','codeSize','filter','dataSize','consts','flags','enums','metaSafe',
  'keypath','opaque','payloadSafe','inject','alloc','mallocSize','witness',
  'mangled','font','mirror','url','urlPath','dateMod','state','freshPtr','cacheSize',
]

export class Arm64 {
  #machine
  #stubLayout = null
  #stubBufSlot = 0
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
  #stubConstCount = 0
  #stubConstByTrap = null
  #stubConstMaxPc = 0
  #stubTrapKind = null
  #stubTrapMaxPc = 0
  #stubObsRegSlot = 0
  #metaSafePoisoned = null
  #hasGlobalBlockHook = false
  #unhookedRuns = 0
  #branchCallback = 0
  #branchHookHandles = []
  constructor(uc, input, options={}) {
    this.image = parseImage(input)
    this.options = options
    this.oil = options.oil
    this.uc = uc
    this.cpu = new uc.Unicorn(uc.ARCH_ARM64,uc.MODE_ARM)
    this.regs = Array.from({length:31},(_,i)=>uc['ARM64_REG_X'+i])
    this.symbols = new Map()
    this.names = new Map()
    this.hooks = []
    this.contexts = []
    try {
      this.#machine = arm64Machine(this)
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
      for (const seg of image.segments) {
        if (seg.name !== '__PAGEZERO' && !(seg.protection & 2)) {
          const s = Math.max(seg.addr, image.base), e = Math.min(seg.addr + seg.size, image.base + data.length)
          if (e > s) this.#roRanges.push(s, e)
        }
      }
      if (this.#roRanges.length) { this.#roStart = this.#roRanges[0]; this.#roEnd = this.#roRanges[1] }
      const text=image.sections.get('__text')
      const start=(text?.addr??image.entry)-image.base
      const limit=text?start+text.size:image.segments.find(s=>s.name==='__TEXT').length
      const code=data.subarray(start,limit)
      const useGlobalBlock = new.target === Arm64 || !!this.options.block
      this.oil.indexTranslations(this.#machine,code,image.base+start,undefined,useGlobalBlock)
      this.#machine.install_image(image.base,data.length,image.segments.length)
      this.heapEnd = this.arena.base
      this.reg('SP',this.#machine.initial_sp())
      this.reg('FP',0)
      this.reg('TPIDRRO_EL0',this.alloc(this.scratchBytes))
      if (useGlobalBlock) {
        this.#installGlobalBlockHook()
      } else {
        this.#installSplitTrampolines()
      }
      this.hooks.push(cpu.hook_add(uc.HOOK_MEM_READ_UNMAPPED | uc.HOOK_MEM_WRITE_UNMAPPED | uc.HOOK_MEM_WRITE_PROT,(_,kind,address,size)=>{
        // The Wasm callback carries a signed i64. Print the original ARM64
        // address, including any Swift tag bits, in a failed transfer.
        this.fault = {kind,address:hex(BigInt.asUintN(64,BigInt(address))),size}
        return false
      }))
    } catch (e) { this.close(); throw e }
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
    const L = {}
    for (let i = 0; i < LAYOUT_KEYS.length; i++) L[LAYOUT_KEYS[i]] = m.stub_layout(i)
    this.#stubLayout = L
    this.#stubBufSlot = m.stub_buf()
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
    this.#stubConstByTrap = new Map()
    this.#stubTrapKind = new Map()
    this.#metaSafePoisoned = new Set()
    uc.writeArrayToMemory(zeroBuffer.subarray(0, L.codeSize), codePtr)
    uc.writeArrayToMemory(zeroBuffer.subarray(0, L.dataSize), dataPtr)
    const s1 = uc._uc_mem_map_ptr(this.handle, BigInt(L.code), BigInt(L.codeSize), 5, codePtr)
    const s2 = uc._uc_mem_map_ptr(this.handle, BigInt(L.filter), BigInt(L.dataSize), 3, dataPtr)
    if (s1 || s2) throw new Error('Cannot map ARM64 stub pages')
    // Intercept splitLayout, page, building, readerSpecializations, and custom observeCopy so native stubs stay 100% sound.
    const flagsPtr = dataPtr + L.flags
    const freshPtrBase = dataPtr + L.freshPtr
    let splitVal, pageVal, buildingVal, readersVal, customObserve, obsCustom = false
    const updateObsFlag = () => {
      uc.setValue(flagsPtr, (obsCustom || splitVal || pageVal?.type === 'Picker') ? 1 : 0, 'i8')
    }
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
        uc.setValue(flagsPtr + 3, v ? 1 : 0, 'i8')
        this.#stubObsRegSlot = 0
        uc.setValue(flagsPtr + 32, 0n, 'i64')
        uc.setValue(flagsPtr + 40, 0n, 'i64')
        uc.setValue(flagsPtr + 48, 0n, 'i64')
        uc.setValue(flagsPtr + 56, 0n, 'i64')
      },
    })
    Object.defineProperty(this, 'readerSpecializations', {
      configurable: true, enumerable: true,
      get() { return readersVal },
      set(v) {
        readersVal = v
        uc.setValue(flagsPtr + 4, v ? 1 : 0, 'i8')
      },
    })
    const protoObserve = Object.getPrototypeOf(this).observeCopy
    Object.defineProperty(this, 'observeCopy', {
      configurable: true, enumerable: false,
      get() { return customObserve ?? protoObserve },
      set(fn) { customObserve = fn; obsCustom = true; updateObsFlag() },
    })
    // Wrap allocations to also resolve slab-allocated objects via their 16B header.
    const baseAllocs = this.arena.allocations
    const slabSizeOf = p => {
      if (!Number.isSafeInteger(p) || p < HEAP_BASE + 16 || p >= this.heapEnd || (p & 15) !== 0) return undefined
      const hp = this.#hostPtr(p - 16, 16)
      if (!hp || (hp & 7) !== 0) return undefined
      if (BigInt.asUintN(64, uc.getValue(hp + 8, 'i64')) !== SLAB_MAGIC_2) return undefined
      const w0 = BigInt.asUintN(64, uc.getValue(hp, 'i64'))
      if (Number(w0 >> 32n) !== SLAB_MAGIC_HI) return undefined
      return Number(w0 & 0xffffffffn)
    }
    this.allocations = {
      get: p => baseAllocs.get(p) ?? slabSizeOf(p),
      has: p => baseAllocs.has(p) || slabSizeOf(p) !== undefined,
      get size() { return baseAllocs.size },
    }
    // Keep STUB_FILTER, STUB_FRESH_PTR, and STUB_FRESH_FLAG synchronized with freshCollections (host + guest slab).
    const cols = this.arena.collections
    const filterCounts = new Uint16Array(STUB_FILTER_SIZE)
    const bucketPtr = new Float64Array(STUB_FILTER_SIZE)
    let filterDirty = false
    const heapBase = this.arena.base, heapLimit = heapBase + this.arena.capacity
    const syncBucket = idx => {
      if (filterCounts[idx] === 1 && uc.getValue(freshPtrBase + idx * 8, 'i64') === 0n) {
        cols.delete(bucketPtr[idx])
        filterCounts[idx] = 0
        bucketPtr[idx] = 0
      }
    }
    const clearFilter = () => {
      const guestDirty = uc.getValue(flagsPtr + 2, 'i8') !== 0
      uc.setValue(flagsPtr + 1, 0, 'i8')
      uc.setValue(flagsPtr + 2, 0, 'i8')
      if (filterDirty || guestDirty) {
        if (filterDirty) { filterCounts.fill(0); bucketPtr.fill(0) }
        uc.writeArrayToMemory(zeroBuffer.subarray(0, STUB_FILTER_SIZE), dataPtr)
        uc.writeArrayToMemory(zeroBuffer.subarray(0, STUB_FRESH_PTR_SIZE), freshPtrBase)
        filterDirty = false
      }
    }
    this.arena.collections = {
      add: p => {
        if (p >= heapBase && p < heapLimit && (p & 15) === 0) {
          const idx = ((p - heapBase) >>> 4) & 16383
          syncBucket(idx)
          cols.add(p)
          const prev = BigInt.asUintN(64, uc.getValue(freshPtrBase + idx * 8, 'i64'))
          if (prev >= 0x8000000000000000n) {
            const guestPtr = Number(prev & 0xffffffffffffn)
            cols.add(guestPtr)
            filterCounts[idx]++
          }
          const c = ++filterCounts[idx]
          if (c === 1) {
            bucketPtr[idx] = p
            uc.setValue(dataPtr + idx, 1, 'i8')
            uc.setValue(freshPtrBase + idx * 8, BigInt(p), 'i64')
            if (!filterDirty) { uc.setValue(flagsPtr + 1, 1, 'i8'); filterDirty = true }
          } else {
            bucketPtr[idx] = 0
            uc.setValue(freshPtrBase + idx * 8, 1n, 'i64')
          }
        } else cols.add(p)
      },
      has: p => {
        if (p >= heapBase && p < heapLimit && (p & 15) === 0) {
          const idx = ((p - heapBase) >>> 4) & 16383
          syncBucket(idx)
          if (cols.has(p)) return true
          const cur = BigInt.asUintN(64, uc.getValue(freshPtrBase + idx * 8, 'i64'))
          return cur === (BigInt(p) | 0x8000000000000000n)
        }
        return cols.has(p)
      },
      delete: p => {
        if (p >= heapBase && p < heapLimit && (p & 15) === 0) {
          const idx = ((p - heapBase) >>> 4) & 16383
          syncBucket(idx)
          const removed = cols.delete(p)
          if (removed) {
            if (cols.size === 0 && uc.getValue(flagsPtr + 2, 'i8') === 0) clearFilter()
            else if (filterCounts[idx] > 0 && --filterCounts[idx] === 0) {
              bucketPtr[idx] = 0
              uc.setValue(dataPtr + idx, 0, 'i8')
              uc.setValue(freshPtrBase + idx * 8, 0n, 'i64')
            }
            return true
          }
          const cur = BigInt.asUintN(64, uc.getValue(freshPtrBase + idx * 8, 'i64'))
          if (cur === (BigInt(p) | 0x8000000000000000n)) {
            uc.setValue(dataPtr + idx, 0, 'i8')
            uc.setValue(freshPtrBase + idx * 8, 0n, 'i64')
            return true
          }
          return false
        }
        return cols.delete(p)
      },
      retain: raw => {
        const p = Number(BigInt(raw) & 0xffffffffffffn)
        if (p >= heapBase && p < heapLimit && (p & 15) === 0) {
          const idx = ((p - heapBase) >>> 4) & 16383
          syncBucket(idx)
          const removed = cols.retain(raw)
          if (removed) {
            if (cols.size === 0 && uc.getValue(flagsPtr + 2, 'i8') === 0) clearFilter()
            else if (filterCounts[idx] > 0 && --filterCounts[idx] === 0) {
              bucketPtr[idx] = 0
              uc.setValue(dataPtr + idx, 0, 'i8')
              uc.setValue(freshPtrBase + idx * 8, 0n, 'i64')
            }
            return true
          }
          const cur = BigInt.asUintN(64, uc.getValue(freshPtrBase + idx * 8, 'i64'))
          if (cur === (BigInt(p) | 0x8000000000000000n)) {
            uc.setValue(dataPtr + idx, 0, 'i8')
            uc.setValue(freshPtrBase + idx * 8, 0n, 'i64')
            return true
          }
          return false
        }
        return cols.retain(raw)
      },
      clear: () => { cols.clear(); clearFilter() },
      syncAlias: p => {
        if (p >= heapBase && p < heapLimit && (p & 15) === 0) {
          const idx = ((p - heapBase) >>> 4) & 16383
          syncBucket(idx)
          if (filterCounts[idx] > 0 && --filterCounts[idx] === 0) {
            bucketPtr[idx] = 0
            uc.setValue(dataPtr + idx, 0, 'i8')
            uc.setValue(freshPtrBase + idx * 8, 0n, 'i64')
          } else {
            const cur = BigInt.asUintN(64, uc.getValue(freshPtrBase + idx * 8, 'i64'))
            if ((cur & 0xffffffffffffn) === BigInt(p)) {
              uc.setValue(dataPtr + idx, 0, 'i8')
              uc.setValue(freshPtrBase + idx * 8, 0n, 'i64')
            }
          }
        }
      },
      get size() { return cols.size + (uc.getValue(flagsPtr + 2, 'i8') !== 0 ? 1 : 0) },
    }
  }
  hasGuestFresh() {
    return this.#stubDataPtr !== 0 && this.uc.getValue(this.#stubDataPtr + this.#stubLayout.flags + 2, 'i8') !== 0
  }
  scanGuestFresh(bytes) {
    if (!this.#stubDataPtr || bytes.length < 6) return
    const {uc} = this, dataPtr = this.#stubDataPtr, L = this.#stubLayout
    if (uc.getValue(dataPtr + L.flags + 1, 'i8') === 0) return
    const freshPtrBase = dataPtr + L.freshPtr
    for (let i = 4; i + 1 < bytes.length; i++) {
      if (bytes[i] === 2 && bytes[i + 1] === 0) {
        const b0 = bytes[i - 4]
        if ((b0 & 15) !== 0) continue
        const off = (b0 | (bytes[i - 3] << 8) | (bytes[i - 2] << 16) | (bytes[i - 1] << 24)) >>> 0
        if (off < HEAP_SIZE) {
          const idx = (off >>> 4) & 16383
          const cur = BigInt.asUintN(64, uc.getValue(freshPtrBase + idx * 8, 'i64'))
          const raw = BigInt(HEAP_BASE + off)
          if (cur === (raw | 0x8000000000000000n)) {
            uc.setValue(freshPtrBase + idx * 8, 0n, 'i64')
            uc.setValue(dataPtr + idx, 0, 'i8')
          } else if (cur === raw || cur === 1n) {
            this.arena.collections.syncAlias?.(HEAP_BASE + off)
          }
        }
      }
    }
  }
  #commitStub(count) {
    const L = this.#stubLayout, bytes = count * 4
    if (!count || this.#stubCursor + bytes > L.codeSize) return 0
    const off = this.#stubCursor
    this.#stubCursor += bytes
    const {uc} = this, base = this.#stubCodePtr + off
    const cells = this.#machine.cells, start = this.#stubBufSlot
    for (let i = 0; i < count; i++) uc.setValue(base + i * 4, Number(cells[start + i]) | 0, 'i32')
    return L.code + off
  }
  #allocateStub(name) {
    const m = this.#machine, kind = m.classify_stub(name)
    if (!kind) return 0
    if ((kind === 7 || kind === 54) && this.options.style) return 0
    if ((kind === 42 || kind === 43) && this.options.mangled) return 0
    const L = this.#stubLayout, pc = L.code + this.#stubCursor
    if (kind <= 7 || kind === 10 || kind === 39) {
      return this.#commitStub(m.build_stub(kind, pc, 0, 0))
    }
    if (kind === 30 || kind === 31) {
      if (this.#stubConstCount >= STUB_CONSTS_MAX) return 0
      const dyld = m.new_symbol()
      if (!dyld) throw new Error('Too many framework symbols')
      const slot = this.#stubConstCount
      const addr = this.#commitStub(m.build_stub(kind, pc, dyld, slot))
      if (!addr) return dyld
      this.#stubConstCount++
      this.names.set(dyld, name)
      this.#stubConstByTrap.set(dyld, slot)
      if (dyld > this.#stubConstMaxPc) this.#stubConstMaxPc = dyld
      return addr
    }
    const extra = kind === 53 ? m.stub_insn(0) : 0
    const dyld = m.new_symbol()
    if (!dyld) throw new Error('Too many framework symbols')
    const addr = this.#commitStub(m.build_stub(kind, pc, dyld, extra))
    if (!addr) return dyld
    this.names.set(dyld, name)
    if (kind === 9 || (kind >= 23 && kind <= 29) || kind === 34 || kind === 35 ||
        (kind >= 40 && kind <= 43) || kind === 48 || (kind >= 50 && kind <= 57) ||
        kind === 59 || (kind >= 61 && kind <= 63) || kind >= 128) {
      this.#stubTrapKind.set(dyld, kind === 53 ? (53 | (extra << 8)) : kind)
      if (dyld > this.#stubTrapMaxPc) this.#stubTrapMaxPc = dyld
    }
    return addr
  }
  markTaggedEnum(meta) {
    if (this.#stubDataPtr && Number.isSafeInteger(meta)) {
      const idx = (meta >>> 4) & 2047, off = this.#stubDataPtr + this.#stubLayout.enums + idx * 8
      const prev = BigInt.asUintN(64, this.uc.getValue(off, 'i64'))
      const info = this.typesByAddress?.get(meta)
      const size = this.sizeOf?.(meta) ?? 0
      const entry = (info?.enumTag && size > 0 && size < 65536 && (prev === 0n || (prev & 0xffffffffffffn) === BigInt(meta)))
        ? ((BigInt(size) << 48n) | BigInt(meta)) : 1n
      this.uc.setValue(off, entry, 'i64')
    }
  }
  markMetaSafe(meta, resilientWidth = 0) {
    if (this.#stubDataPtr && Number.isSafeInteger(meta) && !this.#metaSafePoisoned.has(meta)) {
      const w = resilientWidth || (this.sizeOf?.(meta) ?? 0)
      if (w >= 0 && w <= 2048) {
        const entry = this.typesByAddress?.get(meta)
        const noScan = entry && ((entry.key && this.#machine.no_fresh_scan(entry.key)) || (!entry.typeref && entry.name && this.#machine.no_fresh_scan(entry.name))) ? 0x8000n : 0n
        const idx = ((meta >>> 4) ^ (meta >>> 15)) & 2047
        const packed = ((BigInt(w) | noScan) << 48n) | BigInt(meta)
        this.uc.setValue(this.#stubDataPtr + this.#stubLayout.metaSafe + idx * 8, packed, 'i64')
      }
    }
  }
  clearMetaSafe(meta) {
    if (this.#stubDataPtr && Number.isSafeInteger(meta)) {
      const idx = ((meta >>> 4) ^ (meta >>> 15)) & 2047, L = this.#stubLayout
      this.uc.setValue(this.#stubDataPtr + L.metaSafe + idx * 8, 0n, 'i64')
      this.uc.setValue(this.#stubDataPtr + L.payloadSafe + ((meta >>> 4) & 2047) * 8, 0n, 'i64')
    }
  }
  poisonMetaSafe(meta) {
    if (this.#stubDataPtr && Number.isSafeInteger(meta)) {
      this.#metaSafePoisoned.add(meta)
      const idx = ((meta >>> 4) ^ (meta >>> 15)) & 2047
      this.uc.setValue(this.#stubDataPtr + this.#stubLayout.metaSafe + idx * 8, 0n, 'i64')
    }
  }
  beforeStubDispatch(pc) {
    if (!this.#stubDataPtr || pc > this.#stubTrapMaxPc) return null
    const raw = this.#stubTrapKind.get(pc)
    if (!raw) return null
    const kind = raw & 255
    if (kind === 23 || kind === 24 || kind === 25 || kind === 41) return { kind, a: this.x(0) }
    if (kind === 26 || kind === 29) return { kind, a: this.x(1) }
    if (kind === 27) return { kind, a: this.x(1), b: this.x(2) }
    if (kind === 28) return { kind, a: this.x(2) }
    if (kind === 34 || kind === 59) return { kind: 34 }
    if (kind === 35) return { kind, a: this.x(20) }
    if (kind === 9 || kind === 40 || kind === 48 || kind === 50 || kind === 51 || kind === 56) return { kind }
    if (kind === 42) return { kind, a: this.x(0), b: this.x(1) }
    if (kind === 43) return { kind: 42, a: this.x(1), b: this.x(2) }
    if (kind === 52) return { kind, a: this.x(8) }
    if (kind === 53) { const s = this.x(20); return { kind, a: s ? this.ptr(s) : 0, b: this.x(8), c: raw >>> 8 } }
    if (kind === 54) return { kind, a: this.reg(0), b: this.reg(1), c: this.reg('D0') }
    if (kind === 55) return { kind, c: this.reg('D0') }
    if (kind === 57) { const s = this.x(20); return { kind, a: s ? this.ptr(s) : 0, b: this.x(8) } }
    if (kind === 61) return { kind, a: this.reg(0), b: this.reg(1), c: this.x(8) }
    if (kind === 62) { const s = this.x(20); return { kind, a: s ? this.ptr(s) : 0 } }
    if (kind === 63 || kind === 131) return { kind: 63, a: this.x(0), b: this.x(20) }
    if (kind === 128) { const src = this.x(1); return { kind, a: src ? this.ptr(src + 24) : 0, b: this.x(2), c: this.x(3) } }
    if (kind === 129) return { kind, a: this.x(0) }
    if (kind === 130) return { kind, a: this.x(2) }
    if (kind === 132) { const s = this.x(20); return { kind, a: s ? this.ptr(s + 8) : 0 } }
    return null
  }
  #refillSlab() {
    const {uc} = this, flagsPtr = this.#stubDataPtr + this.#stubLayout.flags
    const cur = BigInt.asUintN(64, uc.getValue(flagsPtr + 16, 'i64'))
    const end = BigInt.asUintN(64, uc.getValue(flagsPtr + 24, 'i64'))
    if (cur === 0n || end - cur < 16384n) {
      if (this.arena.capacity - this.arena.heap.used() > 2097152) {
        try {
          const slab = this.alloc(SLAB_BYTES)
          uc.setValue(flagsPtr + 16, BigInt(slab), 'i64')
          uc.setValue(flagsPtr + 24, BigInt(slab + SLAB_BYTES), 'i64')
        } catch {}
      }
    }
  }
  cacheStubResult(pc, pre) {
    const L = this.#stubLayout
    if (pre) {
      const {uc} = this, dataPtr = this.#stubDataPtr
      const {kind, a, b, c} = pre
      if (kind === 23) {
        if (Number.isSafeInteger(a) && a > 0) {
          const entry = this.typesByAddress?.get(a)
          if (entry?.name !== '__DataStorage') {
            const allocKind = entry?.name === '_ContiguousArrayStorage' ? 2n : 1n
            uc.setValue(dataPtr + L.alloc + ((a >>> 4) & 2047) * 8, (allocKind << 48n) | BigInt(a), 'i64')
          }
        }
        this.#refillSlab()
      } else if (kind === 9) {
        const ss = this.metadata?.get('SS')
        if (ss) uc.setValue(dataPtr + L.flags + 88, BigInt(ss), 'i64')
      } else if (kind === 40 || kind === 48 || kind === 56) {
        this.#refillSlab()
      } else if (kind === 24) {
        const size = this.reg(0)
        if (size > 0n && Number.isSafeInteger(a) && a >= HEAP_BASE && a < this.heapEnd && (a & 15) === 0) {
          const off = dataPtr + L.mallocSize + ((a >>> 4) & 2047) * 16
          uc.setValue(off, BigInt(a), 'i64'); uc.setValue(off + 8, size, 'i64')
        }
      } else if (kind === 25) {
        const path = this.reg(0)
        if (path !== 0n && Number.isSafeInteger(a) && a > 0) {
          const off = dataPtr + L.keypath + ((a >>> 2) & 1023) * 16
          uc.setValue(off, BigInt(a), 'i64'); uc.setValue(off + 8, path, 'i64')
        }
      } else if (kind === 26 || kind === 41) {
        const res = this.reg(0)
        if (res !== 0n && Number.isSafeInteger(a) && a > 0) {
          const off = dataPtr + (kind === 26 ? L.opaque : L.witness) + (((a >>> 4) ^ (a >>> 14)) & 1023) * 16
          uc.setValue(off, BigInt(a), 'i64'); uc.setValue(off + 8, res, 'i64')
        }
      } else if (kind === 42) {
        const res = this.reg(0)
        if (res !== 0n && Number.isSafeInteger(a) && a > 0 && Number.isSafeInteger(b) && b >= 0) {
          const off = dataPtr + L.mangled + (((a >>> 2) ^ b) & 1023) * 32
          uc.setValue(off, BigInt(a), 'i64'); uc.setValue(off + 8, BigInt(b), 'i64'); uc.setValue(off + 16, res, 'i64')
        }
      } else if (kind === 27) {
        if (Number.isSafeInteger(a) && a > 0 && b >= 0 && b < 15) {
          const entry = this.typesByAddress?.get(a)
          const size = this.sizeOf?.(a)
          const vwt = size > 0 ? this.ptr(a - 8) : 0
          if (vwt && this.ptr(vwt + 64) === size) {
            const key = entry?.typeref?.key
            const off = dataPtr + L.payloadSafe + ((a >>> 4) & 2047) * 8
            if (!key || !key.startsWith('[Storage]y')) {
              uc.setValue(off, (0x8000n << 48n) | BigInt(a), 'i64')
            } else if (!this.splitLayout && !this.readerSpecializations?.size &&
              !(b === 0 && entry.inlineHead) && entry.typeref.payloadChoices?.get(b) === 0) {
              const prev = BigInt.asUintN(64, uc.getValue(off, 'i64'))
              const prevMask = (prev & 0xffffffffffffn) === BigInt(a) ? Number(prev >> 48n) : 0
              uc.setValue(off, (BigInt(prevMask | (1 << b)) << 48n) | BigInt(a), 'i64')
            }
          }
        }
      } else if (kind === 28 || kind === 29) {
        if (Number.isSafeInteger(a) && a > 0) {
          const offset = this.optionalStorage?.(a) ? Math.max(0, (this.sizeOf?.(a) ?? 1) - 1) : 0
          if (offset < 65534) {
            uc.setValue(dataPtr + L.inject + ((a >>> 4) & 2047) * 8, (BigInt(offset + 1) << 48n) | BigInt(a), 'i64')
          }
        }
      } else if (kind === 34) {
        if (this.emptyArray) uc.setValue(dataPtr + L.flags + 8, BigInt(this.emptyArray), 'i64')
      } else if (kind === 35) {
        if (this.building && a) {
          const reg = this.ptr(a)
          if (reg && this.building.observed?.has(reg)) {
            const slot = this.#stubObsRegSlot & 3
            this.#stubObsRegSlot++
            uc.setValue(dataPtr + L.flags + 32 + slot * 8, BigInt(reg), 'i64')
          }
        }
      } else if (kind === 50) {
        if (this.emptyDict) uc.setValue(dataPtr + L.flags + 64, BigInt(this.emptyDict), 'i64')
      } else if (kind === 51) {
        const res = this.reg(0)
        if (res !== 0n) uc.setValue(dataPtr + L.flags + 72, res, 'i64')
      } else if (kind === 52) {
        const res = a ? this.word(a) : 0n
        if (res !== 0n) uc.setValue(dataPtr + L.flags + 80, res, 'i64')
      } else if (kind === 53) {
        const res = b ? this.word(b) : 0n
        if (res !== 0n && a > 0) {
          const off = dataPtr + L.dateMod + (((a >>> 4) ^ c) & 255) * 32
          uc.setValue(off, BigInt(a), 'i64'); uc.setValue(off + 8, BigInt(c), 'i64'); uc.setValue(off + 16, res, 'i64')
        }
      } else if (kind === 54) {
        const res = this.reg(0)
        if (res !== 0n && ((((b >> 56n) & 0xa0n) === 0xa0n) || (((b >> 32n) & 0xffffn) === 1n))) {
          const off = dataPtr + L.font + Number(((a >> 4n) ^ (b >> 4n) ^ (c >> 44n)) & 511n) * 32
          uc.setValue(off, a, 'i64'); uc.setValue(off + 8, b, 'i64')
          uc.setValue(off + 16, c, 'i64'); uc.setValue(off + 24, res, 'i64')
        }
      } else if (kind === 55) {
        const res = this.reg(0)
        if (res !== 0n) {
          const off = dataPtr + L.font + Number((((c >> 48n) ^ (c >> 32n)) + 1n) & 511n) * 32
          uc.setValue(off, 0n, 'i64'); uc.setValue(off + 8, 1n, 'i64')
          uc.setValue(off + 16, c, 'i64'); uc.setValue(off + 24, res, 'i64')
        }
      } else if (kind === 57) {
        if (a > 0 && b > 0) {
          const meta = this.ptr(a + 24)
          if (meta > 0) {
            const style = this.byte(b)
            uc.setValue(dataPtr + L.mirror + ((meta >>> 4) & 2047) * 8, (BigInt(style + 1) << 48n) | BigInt(meta), 'i64')
          }
        }
      } else if (kind === 61) {
        const res = c ? this.word(c) : 0n
        if (res !== 0n) {
          const isSmol = ((b >> 56n) & 0xa0n) === 0xa0n
          const isRo = ((b >> 32n) & 0xffffn) === 1n
          let ok = isSmol || isRo
          if (!ok) {
            const p = Number(b & 0xffffffffffffn)
            ok = p >= HEAP_BASE && p + 16 <= this.heapEnd && this.word(p) === 0n && this.word(p + 8) === 0xffffffffffffffffn
          }
          if (ok) {
            const off = dataPtr + L.url + Number(((a >> 3n) ^ (b >> 4n)) & 511n) * 32
            uc.setValue(off, a, 'i64'); uc.setValue(off + 8, b, 'i64'); uc.setValue(off + 16, res, 'i64')
          }
        }
      } else if (kind === 62) {
        const w0 = this.reg(0), w1 = this.reg(1)
        if ((w0 | w1) !== 0n && a > 0) {
          const off = dataPtr + L.urlPath + ((a >>> 4) & 511) * 32
          uc.setValue(off, BigInt(a), 'i64'); uc.setValue(off + 8, w0, 'i64'); uc.setValue(off + 16, w1, 'i64')
        }
      } else if (kind === 63) {
        if (a > 0 && b > 0) {
          const entry = this.typesByAddress?.get(a)
          const offset = (entry?.name === 'LazyState' ? this.u32(a + 20) : 24) || 24
          if (offset <= 1024 && (offset & 7) === 0) {
            const id = this.ptr(b + offset), st = id ? this.states?.get(id) : null
            const sz = st?.value ? this.sizeOf?.(st.type) : 0
            if (sz === 1 || sz === 8 || sz === 16) {
              const off = dataPtr + L.state + ((id >>> 4) & 1023) * 16
              uc.setValue(off, BigInt(id), 'i64')
              uc.setValue(off + 8, (BigInt(sz) << 48n) | BigInt(st.value), 'i64')
            }
          }
        }
      } else if (kind === 128) {
        const flagsPtr = dataPtr + L.flags
        if (b > 0 && this.names?.get(b - 8) === '_$sypN') {
          uc.setValue(flagsPtr + 96, BigInt(b), 'i64')
          const boxDesc = a > 0 ? this.describe?.(a) : ''
          if (boxDesc === 'Sb') uc.setValue(flagsPtr + 104, BigInt(a), 'i64')
          else if (boxDesc === 'Si') uc.setValue(flagsPtr + 112, BigInt(a), 'i64')
          else if (boxDesc === 'SS') uc.setValue(flagsPtr + 88, BigInt(a), 'i64')
          if (this.reg(0) === 0n && (boxDesc === 'Sb' || boxDesc === 'Si' || boxDesc === 'SS') && c > 0) {
            const dstDesc = this.describe?.(c) || ''
            if (dstDesc.startsWith('SDy')) uc.setValue(flagsPtr + 192 + ((c >>> 4) & 7) * 8, BigInt(c), 'i64')
          }
        }
      } else if (kind === 129) {
        if (a > 0 && this.objects?.get(a)?.name === 'NSString') {
          const w0 = this.reg(0), w1 = this.reg(1)
          if ((w0 | w1) !== 0n) {
            const off = dataPtr + L.flags + 256 + ((a >>> 4) & 63) * 32
            uc.setValue(off, BigInt(a), 'i64'); uc.setValue(off + 8, w0, 'i64'); uc.setValue(off + 16, w1, 'i64')
          }
        }
      } else if (kind === 130) {
        if (a > 0 && this.describe?.(a) === 'ArraySlice<[ArraySlice]ySsG>') {
          uc.setValue(dataPtr + L.flags + 120, BigInt(a), 'i64')
        }
        this.#refillSlab()
      } else if (kind === 132) {
        const st = a > 0 ? this.states?.get(a) : null
        const sz = st?.value ? this.sizeOf?.(st.type) : 0
        if (sz === 1 || sz === 8 || sz === 16) {
          const off = dataPtr + L.state + ((a >>> 4) & 1023) * 16
          uc.setValue(off, BigInt(a), 'i64')
          uc.setValue(off + 8, (BigInt(sz) << 48n) | BigInt(st.value), 'i64')
        }
      }
      return
    }
    const map = this.#stubConstByTrap
    if (!map || !map.size || pc > this.#stubConstMaxPc) return
    const slot = map.get(pc)
    if (slot === undefined) return
    const val = this.reg(0)
    if (val !== 0n) {
      this.uc.setValue(this.#stubDataPtr + L.consts + slot * 8, val, 'i64')
      map.delete(pc)
    }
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
  #installSplitTrampolines() {
    const splits = this.#machine.split_count()
    if (!splits) return
    const {uc} = this
    // Place an RX trampoline page right after the Mach-O image (within +/-128 MiB for ARM64 B).
    const trampBytes = Math.ceil((splits * 8) / 4096) * 4096
    const trampBase = Math.ceil((this.#imgEnd + 0x10000) / 0x10000) * 0x10000
    if (trampBase + trampBytes >= DYLD_BASE) {
      // Fallback for huge images: install targeted hooks instead.
      this.#installBranchHooks()
      return
    }
    const trampPtr = uc._malloc(trampBytes)
    if (!trampPtr) throw new Error('Could not allocate split trampoline page')
    this.#mappedPtrs.push(trampPtr)
    uc.writeArrayToMemory(zeroBuffer.subarray(0, Math.min(trampBytes, zeroBuffer.length)), trampPtr)
    const status = uc._uc_mem_map_ptr(this.handle, BigInt(trampBase), BigInt(trampBytes), 5, trampPtr)
    if (status) throw new Error('Cannot map split trampoline page: ' + uc.strerror(status))
    for (let i = 0; i < splits; i++) {
      const end = this.#machine.split_limit(i)
      const site = end - 4
      const off = site - this.#imgBase
      const origInsn = this.#imageView.getUint32(off, true)
      const trampAddr = trampBase + i * 8
      const toTramp = (trampAddr - site) / 4
      const backToEnd = (end - (trampAddr + 4)) / 4
      if (toTramp < -0x2000000 || toTramp >= 0x2000000 || backToEnd < -0x2000000 || backToEnd >= 0x2000000) {
        this.#installBranchHooks()
        return
      }
      // Patch only Unicorn's mapped copy (keep #imageBytes unmodified for host reads).
      uc.setValue(this.#imgPtr + off, this.#machine.encode_b(toTramp >>> 0) | 0, 'i32')
      uc.setValue(trampPtr + i * 8, origInsn | 0, 'i32')
      uc.setValue(trampPtr + i * 8 + 4, this.#machine.encode_b(backToEnd >>> 0) | 0, 'i32')
    }
    // Splits are now bounded structurally in code; clear SPLITS in machine so execute() never restarts for them.
    this.#machine.index_text(0)
  }
  #installBranchHooks() {
    const splits = this.#machine.split_count(), branches = this.#machine.branch_count()
    if (!splits && !branches) return
    const pcs = new Set()
    for (let i = 0; i < splits; i++) {
      if (this.#machine.split_is_back(i)) pcs.add(this.#machine.split_start(i) - 4)
    }
    for (let i = 0; i < branches; i++) pcs.add(this.#machine.branch_source(i) - 4)
    if (!pcs.size) return
    const {uc} = this
    const callback = uc.addFunction(this.#machine.raw.arm64_branch_hook, 'vijii')
    this.#branchCallback = callback
    uc.setValue(this.scratch + 8, 0, 'i32')
    for (const pc of pcs) {
      const b = BigInt(pc)
      const status = uc._uc_hook_add(this.handle, this.scratch, uc.HOOK_CODE, callback, 0, b, b, this.scratch + 8)
      if (status) throw new Error('Cannot install ARM64 branch hook: ' + uc.strerror(status))
      this.#branchHookHandles.push(uc.getValue(this.scratch, '*'))
    }
  }
  ensureBlockHook() {
    if (!this.#hasGlobalBlockHook) this.#installGlobalBlockHook()
  }
  mapImage(base, size) {
    const {uc} = this
    const ptr = uc._malloc(size)
    if (!ptr) throw new Error('Could not allocate guest image memory')
    this.#mappedPtrs.push(ptr)
    this.#imgPtr = ptr
    this.#imgBase = base
    this.#imgEnd = base + size
    uc.writeArrayToMemory(this.#imageBytes, ptr)
    const status = uc._uc_mem_map_ptr(this.handle, BigInt(base), BigInt(size), 3, ptr)
    if (status) throw new Error('Cannot map guest image: ' + uc.strerror(status))
  }
  mapZero(base, size, flags) {
    const {uc} = this
    const ptr = uc._malloc(size)
    if (!ptr) throw new Error('Could not allocate guest memory')
    this.#mappedPtrs.push(ptr)
    for (let o = 0; o < size; o += zeroBuffer.length) {
      const n = Math.min(zeroBuffer.length, size - o)
      uc.writeArrayToMemory(zeroBuffer.subarray(0, n), ptr + o)
    }
    const status = uc._uc_mem_map_ptr(this.handle, BigInt(base), BigInt(size), flags, ptr)
    if (status) throw new Error('Cannot map guest memory: ' + uc.strerror(status))
    if (base === DYLD_BASE && size === DYLD_SIZE) this.#dyldPtr = ptr
    else if (base === STACK_BASE && size === STACK_SIZE) this.#stackPtr = ptr
    else if (base >= HEAP_BASE && base < HEAP_BASE + HEAP_SIZE && (base & 0xfffff) === 0 && (size & 0xfffff) === 0) {
      const first = (base - HEAP_BASE) >>> 20
      for (let i = 0; i < (size >>> 20); i++) this.#heapPtrs[first + i] = ptr + (i << 20)
    }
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
    if (!Number.isSafeInteger(addr)) return 0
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
    if (!this.#hasGlobalBlockHook) this.#unhookedRuns++
    const {uc, handle} = this, b = this.#regBuf
    if (uc._uc_reg_read_batch(handle, b, b + 8, 2)) throw new Error('Cannot read PC and LR')
    cells[linkSlot] = BigInt.asUintN(64, uc.getValue(b + 24, 'i64'))
    return BigInt.asUintN(64, uc.getValue(b + 16, 'i64'))
  }
  // The emulator uses the packed index. Materialize a Map only for tools
  // inspecting a particular guest's translation boundaries.
  get translationStops() {return this.#translationStops??=this.#machine.translations()}
  get depth() { return this.#machine.depth() }
  get calls() { return this.#machine.calls() }
  get blocks() { return this.#machine.blocks() + this.#unhookedRuns }
  get instructions() { return this.#machine.instructions() + this.#unhookedRuns }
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
    const {cpu,uc,handle} = this
    this.cpu = this.uc = null
    try {
      for (const hook of this.hooks) cpu.hook_del(hook)
      for (const hh of this.#branchHookHandles) uc._uc_hook_del(handle, hh)
      this.#branchHookHandles.length = 0
      if (this.#branchCallback) { uc.removeFunction(this.#branchCallback); this.#branchCallback = 0 }
      for (const context of this.contexts) cpu.context_free(context)
    } finally {
      try { cpu.close() } finally {
        if (this.scratch) { uc._free(this.scratch); this.scratch = 0 }
        if (this.#regBuf) { uc._free(this.#regBuf); this.#regBuf = 0 }
        for (const ptr of this.#mappedPtrs) uc._free(ptr)
        this.#mappedPtrs.length = 0
        this.#imgPtr = this.#dyldPtr = this.#stackPtr = 0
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
    if (p+(bytes||1)>this.heapEnd) this.heapEnd=this.#machine.grow_heap(this.heapEnd,this.next)
    return p
  }
  collectHeap(force=false) {
    const collected = this.arena.collect(this,undefined,force)
    if (collected && this.#stubDataPtr) {
      const {uc} = this, dataPtr = this.#stubDataPtr, L = this.#stubLayout
      for (const m of this.#metaSafePoisoned) if (m >= HEAP_BASE) this.#metaSafePoisoned.delete(m)
      uc.setValue(dataPtr + L.flags + 16, 0n, 'i64')
      uc.setValue(dataPtr + L.flags + 24, 0n, 'i64')
      uc.writeArrayToMemory(zeroBuffer.subarray(0, 2232), dataPtr + L.flags + 72)
      uc.writeArrayToMemory(zeroBuffer.subarray(0, L.cacheSize), dataPtr + L.metaSafe)
    }
    return collected
  }
  visitMemoryRoots() {this.#machine.scan_roots(this.image.segments.length)}
  visitRegisters(visit) {
    const {uc,handle,scratch} = this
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
  visitHeapPointers(addr,length) {this.#machine.scan_region(addr,length)}
  reg(index,value) {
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
    const ro = this.immutableSlice(addr, length)
    if (ro) return ro.slice()
    // Unicorn.js exposes scalar access into Wasm memory. Bound the host
    // transfer and return an independent copy, including non-word tails.
    const bytes = new Uint8Array(length)
    const words = new Int32Array(bytes.buffer,0,length>>>2)
    if(readGuest(this,addr,length,bytes,words,0,true)>=0)throw new Error('Invalid guest read at '+hex(addr)+' length '+length)
    return bytes
  }
  write(addr, data) {
    const len = data.length
    if (!len) return
    if (len>0x1000000 || !Number.isSafeInteger(addr)) throw new Error('Invalid guest write')
    const hp = this.#hostPtr(addr, len)
    if (hp) {
      this.uc.writeArrayToMemory(data, hp)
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
    const status=this.#machine.copy_bytes(Number.isSafeInteger(dest)?dest:0,Number.isSafeInteger(src)?src:0,
      Number.isSafeInteger(length)?length:-1,this.heapEnd)
    if(status===1)throw new Error('Invalid guest read for byte copy')
    if(status===2)throw new Error('Invalid guest write for byte copy')
  }
  copy(dest,src,bytes) {
    if (dest === src || !bytes) return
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
      if (hp && (hp & 7) === 0) return BigInt.asUintN(64, this.uc.getValue(hp, 'i64'))
    }
    return BigInt.asUintN(64, this.#scalar(addr, 8n, 'i64'))
  }
  ptr(addr) {return Number(this.word(addr))}
  u32(addr) {
    if (Number.isSafeInteger(addr)) {
      if (addr >= this.#roStart && addr + 4 <= this.#roEnd) return this.#imageView.getUint32(addr - this.#imgBase, true)
      const ro = this.#roOffset(addr, 4)
      if (ro >= 0) return this.#imageView.getUint32(ro, true)
      const hp = this.#hostPtr(addr, 4)
      if (hp && (hp & 3) === 0) return this.uc.getValue(hp, 'i32') >>> 0
    }
    return this.#scalar(addr, 4n, 'i32') >>> 0
  }
  i32(addr) {
    if (Number.isSafeInteger(addr)) {
      if (addr >= this.#roStart && addr + 4 <= this.#roEnd) return this.#imageView.getInt32(addr - this.#imgBase, true)
      const ro = this.#roOffset(addr, 4)
      if (ro >= 0) return this.#imageView.getInt32(ro, true)
      const hp = this.#hostPtr(addr, 4)
      if (hp && (hp & 3) === 0) return this.uc.getValue(hp, 'i32')
    }
    return this.#scalar(addr, 4n, 'i32')
  }
  u16(addr) {
    if (Number.isSafeInteger(addr)) {
      if (addr >= this.#roStart && addr + 2 <= this.#roEnd) return this.#imageView.getUint16(addr - this.#imgBase, true)
      const ro = this.#roOffset(addr, 2)
      if (ro >= 0) return this.#imageView.getUint16(ro, true)
      const hp = this.#hostPtr(addr, 2)
      if (hp && (hp & 1) === 0) return this.uc.getValue(hp, 'i16') & 0xffff
    }
    return this.#scalar(addr, 2n, 'i16') & 0xffff
  }
  byte(addr) {
    if (Number.isSafeInteger(addr)) {
      if (addr >= this.#roStart && addr < this.#roEnd) return this.#imageBytes[addr - this.#imgBase]
      const ro = this.#roOffset(addr, 1)
      if (ro >= 0) return this.#imageBytes[ro]
      const hp = this.#hostPtr(addr, 1)
      if (hp) return this.uc.getValue(hp, 'i8') & 0xff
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
    if (hp && (hp & 7) === 0) {
      const {uc} = this
      for (let i = 0; i < count; i++) uc.setValue(hp + i * 8, BigInt(values[i]), 'i64')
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
    if (hp && (hp & 3) === 0) {
      const {uc} = this
      for (let i = 0; i < count; i++) uc.setValue(hp + i * 4, values[i] | 0, 'i32')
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
      this.uc.setValue(hp, value & 0xff, 'i8')
      const ro = this.#roOffset(addr, 1)
      if (ro >= 0) this.#imageBytes[ro] = value & 0xff
      return
    }
    this.write(addr,Uint8Array.of(value))
  }
  string(addr,length) {
    if (!addr) return ''
    if (length !== undefined) {
      const ro = this.immutableSlice(addr, length)
      return decoder.decode(ro ?? this.read(addr, length))
    }
    if (Number.isSafeInteger(addr) && addr >= this.#roStart && addr < this.#roEnd) {
      const start = addr - this.#imgBase, end = this.#imageBytes.indexOf(0, start)
      if (end >= start && end <= this.#roEnd - this.#imgBase && end - start < 16384) {
        return decoder.decode(this.#imageBytes.subarray(start, end))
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
  get trace() {
    const machine=this.#machine
    return Array.from({length:machine.trace_count()},(_,i)=>({
      name:this.names.get(machine.trace_field(i,0)),
      from:hex(BigInt.asUintN(64,machine.raw.trace_field(BigInt(i),1n))),
      depth:machine.trace_field(i,2),
    }))
  }
  run(address) {
    this.fault = null
    const status = this.#machine.execute(address,!!this.options.block)
    if (status===3) throw new Error('Framework call budget reached')
    if (status) {
      let reason
      if (status===1) reason = 'ARM64 execution budget reached'
      else if (status===2) reason = 'ARM64 translation stack full'
      else if (this.fault) reason = 'Memory access to '+this.fault.address
      else reason = status===4 ? 'CPU halted' : this.uc.strerror(status-4)
      throw new Error(reason+' at '+hex(this.reg('PC')))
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
    return { entry:hex(this.image.entry), blocks:this.blocks, translatedInstructions:this.instructions,
      calls:this.calls,heapBytes:this.arena.heap.used(), bindings:this.image.bindCount,rebases:this.image.rebaseCount,
      ...(this.arena.stats.collections ? {heapCollection:{...this.arena.stats}} : {}) }
  }
}
