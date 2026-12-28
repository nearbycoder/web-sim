// Android ARM64 ELF64 + SDL3 + GLES3 + Bionic/libc native execution engine.
// Runs ARM64 Android shared libraries (e.g. libmain.so + SDL3) on Unicorn ARM64
// accelerated by Web Sim's Blood Wasm Arm64Jit, with cooperative multithreading.
import { Arm64Jit, OFF_X, OFF_SP, OFF_PC, OFF_NZCV, OFF_TPIDRRO, OFF_TPIDR, OFF_V, EXIT_STOP, EXIT_SYMBOL, EXIT_UNCOMPILED, EXIT_BUDGET, EXIT_BAILOUT } from '../ios/arm64-jit.mjs'
import { extractApkEntry, indexApkEntries, parseElf64Arm64 } from './elf64.mjs'
import { NativeFS } from './native-fs.mjs'
import { Gles3Bridge } from './native-gles3.mjs'
import { Sdl3Bridge } from './native-sdl3.mjs'

const IMG_BASE = 0x100000000
const DYLD_BASE = 0x180000000
const DYLD_SIZE = 0x800000
const HEAP_BASE = 0x200000000
const HEAP_CHUNK = 0x100000 // 1 MiB (matches Arm64Jit 64 x 1 MiB table)
const HEAP_MAX_CHUNKS = 256
const MMAP_BASE = 0x400000000 // Overflow Unicorn-mapped space beyond 64 MiB JIT heap
const STACK_BASE = 0x300000000
const STACK_SIZE = 0x800000 // 8 MiB stack region (main + fibers)
const RETURN_PC = DYLD_BASE + DYLD_SIZE - 16
const FIBER_EXIT_PC = DYLD_BASE + DYLD_SIZE - 32

const decoder = new TextDecoder('utf-8')
const encoder = new TextEncoder()

export class AndroidNativeRuntime {
  constructor(uc, apkBytes, {
    gl = null,
    width = 1280,
    height = 720,
    pixelDensity = 2.0,
    packageName = 'app.bloodcraft',
    jit = true,
    onSwap = null,
    onAudio = null,
    onLog = null,
  } = {}) {
    this.uc = uc
    this.wasmMem = uc.wasmMemory instanceof WebAssembly.Memory ? uc.wasmMemory : null
    this.cpu = new uc.Unicorn(uc.ARCH_ARM64, uc.MODE_ARM)
    this.handle = uc.getValue(this.cpu.handle_ptr, '*')
    this.regs = Array.from({ length: 31 }, (_, i) => uc['ARM64_REG_X' + i])
    this.onLog = onLog || (() => {})
    this.useJit = !!this.wasmMem && jit !== false

    this.apkIndex = indexApkEntries(apkBytes)
    const mainElfBytes = extractApkEntry(this.apkIndex, 'lib/arm64-v8a/libmain.so')
    if (!mainElfBytes) throw new Error('APK does not contain lib/arm64-v8a/libmain.so')
    this.elf = parseElf64Arm64(mainElfBytes, BigInt(IMG_BASE))

    // Memory tracking
    this.mappedPtrs = []
    this.hostRegions = [] // { guestStart, guestEnd, hostPtr }
    this.heapPtrs = new Int32Array(HEAP_MAX_CHUNKS)
    this.heapEnd = HEAP_BASE
    this.heapCursor = HEAP_BASE
    this.mmapCursor = MMAP_BASE
    this.allocSizes = new Map()
    this.mmapAllocs = new Set()
    this.freeLists = new Map() // sizeClass -> [ptr, ...]
    this.tempRing = []

    // Symbol table & dynamic stubs
    this.handlers = new Map()
    this.symbolAddrs = new Map()
    this.addrToSymbol = new Map()
    this.nextStubSlot = 0
    this.missingSymbols = new Set()

    // Environment, errno, stdio, pthread/TLS
    this.env = new Map([
      ['HOME', `/data/user/0/${packageName}/files`],
      ['TMPDIR', '/tmp'],
      ['ANDROID_DATA', '/data'],
      ['ANDROID_ROOT', '/system'],
    ])
    this.envPtrCache = new Map()
    this.errnoPtr = 0
    this.environPtr = 0
    this.stdoutPtr = 0
    this.stderrPtr = 0
    this.in6AddrAnyPtr = 0
    this.nextPthreadKey = 1
    this.pthreadKeys = new Set()
    this.pthreadKeyDtors = new Map()
    this.nextMutexId = 1
    this.mutexes = new Map()
    this.nextCondId = 1
    this.conds = new Map()
    this.atExitFns = []

    // Cooperative fiber scheduler
    this.fibers = new Map()
    this.nextFiberId = 1
    this.currentFiber = null
    this.fiberRunQueue = []
    this.fiberYieldRequested = false
    this.nextFiberStackTop = STACK_BASE + 0x400000 // Lower 4 MiB for fibers, upper 4 MiB for main thread

    // Subsystems
    this.fs = new NativeFS(this.apkIndex, {
      packageName,
      onStdout: (chunk) => this.onLog(decoder.decode(chunk)),
      onStderr: (chunk) => this.onLog(decoder.decode(chunk)),
    })
    this.gles = new Gles3Bridge(this, gl, { width, height })
    this.sdl = new Sdl3Bridge(this, this.gles, this.fs, {
      width, height, pixelDensity, onSwap, onAudio, onLog: this.onLog,
    })

    // Register all HLE handlers
    this.#registerLibc()
    this.gles.register(this.handlers)
    this.sdl.register(this.handlers)

    // Map DYLD trap region (read-only so branching to any symbol traps)
    this.dyldPtr = this.#mapZero(DYLD_BASE, DYLD_SIZE, 1 /* UC_PROT_READ */)
    // Map stack region (RW)
    this.stackPtr = this.#mapZero(STACK_BASE, STACK_SIZE, 3 /* RW */)

    // Pre-allocate initial 4 MiB heap before linking data symbols
    this.#ensureHeapCapacity(4 * 1024 * 1024)

    // Data symbols required by R_AARCH64_GLOB_DAT
    this.errnoPtr = this.calloc(1, 16)
    this.environPtr = this.calloc(2, 8)
    this.stdoutPtr = this.calloc(1, 64)
    this.stderrPtr = this.calloc(1, 64)
    this.in6AddrAnyPtr = this.calloc(1, 16)
    // Tag stdout/stderr FILE* slots so fwrite/fprintf recognize them
    this.writeU32(this.stdoutPtr, 1)
    this.writeU32(this.stderrPtr, 2)

    const dataSymbols = new Map([
      ['environ', this.environPtr],
      ['stdout', this.stdoutPtr],
      ['stderr', this.stderrPtr],
      ['in6addr_any', this.in6AddrAnyPtr],
    ])

    // Link ELF relocations
    this.relocInfo = this.elf.link((name, { isData }) => {
      if (dataSymbols.has(name)) return BigInt(dataSymbols.get(name))
      if (isData) {
        const ptr = this.calloc(1, 64)
        dataSymbols.set(name, ptr)
        return BigInt(ptr)
      }
      return this.symbolAddress(name)
    })

    // Map relocated ELF image into Unicorn
    this.imgSize = this.elf.size
    this.imgPtr = this.#mapBytes(IMG_BASE, this.elf.image, 7 /* RWX */)
    this.imgDv = new DataView(this.elf.image.buffer, this.elf.image.byteOffset, this.elf.image.byteLength)

    // Mem fault hook for diagnostics
    this.fault = null
    this.faultHook = this.cpu.hook_add(
      uc.HOOK_MEM_READ_UNMAPPED | uc.HOOK_MEM_WRITE_UNMAPPED | uc.HOOK_MEM_WRITE_PROT,
      (_, kind, address, size) => {
        this.fault = { kind, address: '0x' + BigInt.asUintN(64, BigInt(address)).toString(16), size }
        return false
      }
    )

    // Initialize Arm64Jit
    this.jit = null
    this.jitSyncBuf = 0
    if (this.useJit) this.#initJit()

    // Initialize main fiber
    const mainTls = this.calloc(1, 4096)
    const mainFiber = {
      id: this.nextFiberId++,
      name: 'main',
      state: 'running',
      regs: new BigUint64Array(31),
      sp: BigInt(STACK_BASE + STACK_SIZE - 256),
      pc: 0n,
      nzcv: 0,
      tpidr: BigInt(mainTls),
      vregs: new Uint8Array(512),
      tlsValues: new Map(),
      retVal: 0n,
      waitCond: null,
      waitMutex: null,
      joinTarget: null,
    }
    this.fibers.set(mainFiber.id, mainFiber)
    this.currentFiber = mainFiber
    this.#loadFiberToCpu(mainFiber)

    this.totalInstructions = 0
    this.totalSyscalls = 0
    this.initialized = false
    this.mainStarted = false
    this.mainDone = false
    this.exitCode = 0
  }

  #u8() {
    const buf = this.wasmMem.buffer
    if (buf !== this._memBuf) {
      this._memBuf = buf
      this._memU8 = new Uint8Array(buf)
      this._memDV = new DataView(buf)
    }
    return this._memU8
  }

  #dv() {
    const buf = this.wasmMem.buffer
    if (buf !== this._memBuf) {
      this._memBuf = buf
      this._memU8 = new Uint8Array(buf)
      this._memDV = new DataView(buf)
    }
    return this._memDV
  }

  #mapZero(guestAddr, size, prot) {
    const hostPtr = this.uc._malloc(size)
    if (!hostPtr) throw new Error(`Failed to allocate ${size} bytes in Unicorn`)
    this.mappedPtrs.push(hostPtr)
    if (this.wasmMem) this.#u8().fill(0, hostPtr, hostPtr + size)
    const st = this.uc._uc_mem_map_ptr(this.handle, BigInt(guestAddr), BigInt(size), prot, hostPtr)
    if (st) throw new Error(`uc_mem_map_ptr failed (${st}) at 0x${guestAddr.toString(16)}`)
    this.hostRegions.push({ guestStart: guestAddr, guestEnd: guestAddr + size, hostPtr })
    return hostPtr
  }

  #mapBytes(guestAddr, bytes, prot) {
    const hostPtr = this.#mapZero(guestAddr, bytes.length, prot)
    if (this.wasmMem) this.#u8().set(bytes, hostPtr)
    else this.uc.writeArrayToMemory(bytes, hostPtr)
    return hostPtr
  }

  #ensureHeapCapacity(minBytes) {
    const targetEnd = HEAP_BASE + Math.ceil(minBytes / HEAP_CHUNK) * HEAP_CHUNK
    while (this.heapEnd < targetEnd) {
      const idx = (this.heapEnd - HEAP_BASE) / HEAP_CHUNK
      if (idx >= HEAP_MAX_CHUNKS) return false
      const hp = this.#mapZero(this.heapEnd, HEAP_CHUNK, 3)
      this.heapPtrs[idx] = hp
      if (this.jit) this.jit.setHeapChunk(idx, hp)
      this.heapEnd += HEAP_CHUNK
      if (this.jit) this.jit.setHeapSize(this.heapEnd - HEAP_BASE)
    }
    return true
  }

  #guestToHost(addr) {
    const a = Number(addr)
    if (a >= IMG_BASE && a < IMG_BASE + this.imgSize) return this.imgPtr + (a - IMG_BASE)
    if (a >= HEAP_BASE && a < this.heapEnd) {
      const off = a - HEAP_BASE
      return this.heapPtrs[off >>> 20] + (off & 0xfffff)
    }
    if (a >= STACK_BASE && a < STACK_BASE + STACK_SIZE) return this.stackPtr + (a - STACK_BASE)
    if (a >= DYLD_BASE && a < DYLD_BASE + DYLD_SIZE) return this.dyldPtr + (a - DYLD_BASE)
    for (let i = this.hostRegions.length - 1; i >= 0; i--) {
      const r = this.hostRegions[i]
      if (a >= r.guestStart && a < r.guestEnd) return r.hostPtr + (a - r.guestStart)
    }
    return 0
  }

  // Fast guest memory read/write helpers (handle 1 MiB chunk boundaries cleanly)
  readU8(addr) {
    const hp = this.#guestToHost(addr)
    if (hp && this.wasmMem) return this.#u8()[hp]
    return this.cpu.mem_read(BigInt(addr), 1)[0]
  }
  writeU8(addr, v) {
    const hp = this.#guestToHost(addr)
    if (hp && this.wasmMem) { this.#u8()[hp] = v & 0xff; return }
    this.cpu.mem_write(BigInt(addr), new Uint8Array([v & 0xff]))
  }
  readU16(addr) {
    const a = Number(addr)
    if ((a & 0xfffff) <= 0xffffe) {
      const hp = this.#guestToHost(a)
      if (hp && this.wasmMem) return this.#dv().getUint16(hp, true)
    }
    return this.readU8(a) | (this.readU8(a + 1) << 8)
  }
  writeU16(addr, v) {
    const a = Number(addr)
    if ((a & 0xfffff) <= 0xffffe) {
      const hp = this.#guestToHost(a)
      if (hp && this.wasmMem) { this.#dv().setUint16(hp, v & 0xffff, true); return }
    }
    this.writeU8(a, v & 0xff); this.writeU8(a + 1, (v >> 8) & 0xff)
  }
  readU32(addr) {
    const a = Number(addr)
    if ((a & 0xfffff) <= 0xffffc) {
      const hp = this.#guestToHost(a)
      if (hp && this.wasmMem) return this.#dv().getUint32(hp, true)
    }
    const b = this.readBytes(a, 4)
    return new DataView(b.buffer, b.byteOffset, 4).getUint32(0, true)
  }
  readI32(addr) { return this.readU32(addr) | 0 }
  writeU32(addr, v) {
    const a = Number(addr)
    if ((a & 0xfffff) <= 0xffffc) {
      const hp = this.#guestToHost(a)
      if (hp && this.wasmMem) { this.#dv().setUint32(hp, v >>> 0, true); return }
    }
    const b = new Uint8Array(4)
    new DataView(b.buffer).setUint32(0, v >>> 0, true)
    this.writeBytes(a, b)
  }
  writeI32(addr, v) { this.writeU32(addr, v >>> 0) }
  readF32(addr) {
    const b = this.readBytes(Number(addr), 4)
    return new DataView(b.buffer, b.byteOffset, 4).getFloat32(0, true)
  }
  writeF32(addr, v) {
    const a = Number(addr)
    if ((a & 0xfffff) <= 0xffffc) {
      const hp = this.#guestToHost(a)
      if (hp && this.wasmMem) { this.#dv().setFloat32(hp, v, true); return }
    }
    const b = new Uint8Array(4)
    new DataView(b.buffer).setFloat32(0, v, true)
    this.writeBytes(a, b)
  }
  readU64(addr) {
    const a = Number(addr)
    if ((a & 0xfffff) <= 0xffff8) {
      const hp = this.#guestToHost(a)
      if (hp && this.wasmMem) return this.#dv().getBigUint64(hp, true)
    }
    const b = this.readBytes(a, 8)
    return new DataView(b.buffer, b.byteOffset, 8).getBigUint64(0, true)
  }
  writeU64(addr, v) {
    const a = Number(addr)
    if ((a & 0xfffff) <= 0xffff8) {
      const hp = this.#guestToHost(a)
      if (hp && this.wasmMem) { this.#dv().setBigUint64(hp, BigInt.asUintN(64, BigInt(v)), true); return }
    }
    const b = new Uint8Array(8)
    new DataView(b.buffer).setBigUint64(0, BigInt.asUintN(64, BigInt(v)), true)
    this.writeBytes(a, b)
  }

  readBytes(addr, len) {
    const n = Number(len)
    if (n <= 0) return new Uint8Array(0)
    const a = Number(addr)
    if (this.wasmMem) {
      // Fast single-span check
      const hp = this.#guestToHost(a)
      const hpEnd = this.#guestToHost(a + n - 1)
      if (hp && hpEnd && (hpEnd - hp) === (n - 1)) {
        return this.#u8().slice(hp, hp + n)
      }
      // Multi-chunk copy across 1 MiB heap boundaries
      const out = new Uint8Array(n)
      let pos = 0
      while (pos < n) {
        const cur = a + pos
        const chunkRem = HEAP_CHUNK - (cur & 0xfffff)
        const take = Math.min(n - pos, cur >= HEAP_BASE && cur < this.heapEnd ? chunkRem : n - pos)
        const p = this.#guestToHost(cur)
        if (!p) return this.cpu.mem_read(BigInt(a), n)
        out.set(this.#u8().subarray(p, p + take), pos)
        pos += take
      }
      return out
    }
    return this.cpu.mem_read(BigInt(a), n)
  }

  writeBytes(addr, data) {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    const n = bytes.length
    if (n === 0) return
    const a = Number(addr)
    if (this.wasmMem) {
      const hp = this.#guestToHost(a)
      const hpEnd = this.#guestToHost(a + n - 1)
      if (hp && hpEnd && (hpEnd - hp) === (n - 1)) {
        this.#u8().set(bytes, hp)
        return
      }
      let pos = 0
      while (pos < n) {
        const cur = a + pos
        const chunkRem = HEAP_CHUNK - (cur & 0xfffff)
        const take = Math.min(n - pos, cur >= HEAP_BASE && cur < this.heapEnd ? chunkRem : n - pos)
        const p = this.#guestToHost(cur)
        if (!p) { this.cpu.mem_write(BigInt(a), bytes); return }
        this.#u8().set(bytes.subarray(pos, pos + take), p)
        pos += take
      }
      return
    }
    this.cpu.mem_write(BigInt(a), bytes)
  }

  zeroGuest(addr, len) {
    const n = Number(len)
    if (n <= 0) return
    const a = Number(addr)
    if (this.wasmMem) {
      const hp = this.#guestToHost(a)
      const hpEnd = this.#guestToHost(a + n - 1)
      if (hp && hpEnd && (hpEnd - hp) === (n - 1)) {
        this.#u8().fill(0, hp, hp + n)
        return
      }
    }
    this.writeBytes(a, new Uint8Array(n))
  }

  readUtf8(addr, len) {
    if (!addr || len <= 0) return ''
    return decoder.decode(this.readBytes(addr, len))
  }

  readCString(addr, maxLen = 65536) {
    const a = Number(addr)
    if (!a) return ''
    const out = []
    for (let i = 0; i < maxLen; i++) {
      const b = this.readU8(a + i)
      if (b === 0) break
      out.push(b)
    }
    return decoder.decode(new Uint8Array(out))
  }

  writeCString(addr, str, maxLen) {
    const encoded = encoder.encode(str)
    const cap = Math.max(0, Number(maxLen) - 1)
    const n = Math.min(encoded.length, cap)
    if (n > 0) this.writeBytes(addr, encoded.subarray(0, n))
    if (Number(maxLen) > 0) this.writeU8(addr + n, 0)
    return n
  }

  allocCString(str) {
    const encoded = encoder.encode(str)
    const ptr = this.malloc(encoded.length + 1)
    this.writeBytes(ptr, encoded)
    this.writeU8(ptr + encoded.length, 0)
    return ptr
  }

  allocTempCString(str) {
    const ptr = this.allocCString(str)
    this.tempRing.push(ptr)
    if (this.tempRing.length > 64) this.free(this.tempRing.shift())
    return ptr
  }

  // Allocator: power-of-2 free-list in 256 MiB JIT heap + Unicorn mmap overflow
  malloc(size, align = 16) {
    const sz = Math.max(16, Number(size) || 16)
    const a = Math.max(16, Number(align) || 16)
    const sizeClass = 1 << Math.ceil(Math.log2(sz))
    if (a <= 16 && sizeClass <= 16 * 1024 * 1024) {
      const bucket = this.freeLists.get(sizeClass)
      if (bucket && bucket.length) {
        const p = bucket.pop()
        this.allocSizes.set(p, sizeClass)
        return p
      }
    }
    const allocSz = a <= 16 && sizeClass <= 16 * 1024 * 1024 ? sizeClass : Math.ceil(sz / 16) * 16
    const aligned = Math.ceil(this.heapCursor / a) * a
    const next = aligned + allocSz
    if (next <= HEAP_BASE + HEAP_MAX_CHUNKS * HEAP_CHUNK && this.#ensureHeapCapacity(next - HEAP_BASE)) {
      this.heapCursor = next
      this.allocSizes.set(aligned, allocSz)
      return aligned
    }
    // Overflow to Unicorn mmap region (page-aligned)
    const pageSz = Math.ceil(sz / 0x10000) * 0x10000
    const ptr = this.mmapCursor
    this.mmapCursor += pageSz + 0x10000
    this.#mapZero(ptr, pageSz, 3)
    this.allocSizes.set(ptr, pageSz)
    return ptr
  }

  calloc(count, size) {
    const total = Number(count) * Number(size)
    const p = this.malloc(total)
    this.zeroGuest(p, total)
    return p
  }

  realloc(ptr, newSize) {
    const p = Number(ptr)
    const sz = Number(newSize)
    if (!p) return this.malloc(sz)
    if (sz === 0) { this.free(p); return 0 }
    const oldSz = this.allocSizes.get(p) ?? 0
    if (oldSz >= sz) return p
    const np = this.malloc(sz)
    if (oldSz > 0) this.writeBytes(np, this.readBytes(p, Math.min(oldSz, sz)))
    this.free(p)
    return np
  }

  free(ptr) {
    const p = Number(ptr)
    if (!p || this.mmapAllocs.has(p)) return
    const sz = this.allocSizes.get(p)
    if (!sz) return
    this.allocSizes.delete(p)
    if (p >= HEAP_BASE && p < HEAP_BASE + HEAP_MAX_CHUNKS * HEAP_CHUNK && sz <= 16 * 1024 * 1024 && (sz & (sz - 1)) === 0) {
      let bucket = this.freeLists.get(sz)
      if (!bucket) { bucket = []; this.freeLists.set(sz, bucket) }
      if (bucket.length < 4096) bucket.push(p)
    }
  }

  hasHandler(name) {
    return this.handlers.has(name)
  }

  symbolAddress(name) {
    let addr = this.symbolAddrs.get(name)
    if (addr !== undefined) return addr
    addr = BigInt(DYLD_BASE + this.nextStubSlot * 4)
    this.nextStubSlot++
    this.symbolAddrs.set(name, addr)
    this.addrToSymbol.set(addr, name)
    return addr
  }

  // Float return helpers (write S0 / D0 into CPU state and return 0n for X0)
  returnF32(v) {
    const dv = this.#dv()
    if (this.jit) {
      dv.setFloat32(this.jit.statePtr + OFF_V, v, true)
      dv.setUint32(this.jit.statePtr + OFF_V + 4, 0, true)
      dv.setBigUint64(this.jit.statePtr + OFF_V + 8, 0n, true)
    } else {
      const buf = new ArrayBuffer(16)
      new DataView(buf).setFloat32(0, v, true)
      this.cpu.reg_write(this.uc.ARM64_REG_Q0, new Uint8Array(buf))
    }
    return 0n
  }

  returnF64(v) {
    const dv = this.#dv()
    if (this.jit) {
      dv.setFloat64(this.jit.statePtr + OFF_V, v, true)
      dv.setBigUint64(this.jit.statePtr + OFF_V + 8, 0n, true)
    } else {
      const buf = new ArrayBuffer(16)
      new DataView(buf).setFloat64(0, v, true)
      this.cpu.reg_write(this.uc.ARM64_REG_Q0, new Uint8Array(buf))
    }
    return 0n
  }

  #initJit() {
    const uc = this.uc
    const jit = new Arm64Jit(uc, this.wasmMem)
    this.jit = jit
    const sb = uc._malloc(576)
    if (!sb) throw new Error('Could not allocate JIT register sync buffer')
    this.jitSyncBuf = sb
    const dv = this.#dv(), sp = jit.statePtr
    for (let i = 0; i < 31; i++) {
      dv.setInt32(sb + i * 4, this.regs[i], true)
      dv.setInt32(sb + 144 + i * 4, sp + OFF_X + i * 8, true)
    }
    const extra = [
      [uc.ARM64_REG_SP, sp + OFF_SP],
      [uc.ARM64_REG_PC, sp + OFF_PC],
      [uc.ARM64_REG_NZCV, sb + 288],
      [uc.ARM64_REG_TPIDRRO_EL0, sp + OFF_TPIDRRO],
      [uc.ARM64_REG_TPIDR_EL0, sp + OFF_TPIDR],
    ]
    for (let i = 0; i < extra.length; i++) {
      dv.setInt32(sb + (31 + i) * 4, extra[i][0], true)
      dv.setInt32(sb + 144 + (31 + i) * 4, extra[i][1], true)
    }
    for (let i = 0; i < 32; i++) {
      dv.setInt32(sb + 304 + i * 4, uc['ARM64_REG_Q' + i], true)
      dv.setInt32(sb + 432 + i * 4, sp + OFF_V + i * 16, true)
    }
    jit.setLayout({
      imgBase: IMG_BASE, imgSize: this.imgSize, imgPtr: this.imgPtr,
      rwBase: this.elf.rwBase, rwSize: this.elf.rwSize,
      stackPtr: this.stackPtr, dyldPtr: this.dyldPtr,
      stubDataPtr: 0, stubDataSize: 0, stubCodePtr: 0, stubCodeSize: 0,
      returnPc: RETURN_PC,
    })
    for (let i = 0; i < HEAP_MAX_CHUNKS; i++) if (this.heapPtrs[i]) jit.setHeapChunk(i, this.heapPtrs[i])
    jit.setHeapSize(Math.max(0, this.heapEnd - HEAP_BASE))
    this.readCodeU32 = pc => {
      if (pc >= IMG_BASE && pc + 4 <= IMG_BASE + this.imgSize) {
        return this.imgDv.getUint32(pc - IMG_BASE, true)
      }
      return 0
    }
  }

  #syncToUnicorn() {
    if (!this.jit) return
    const uc = this.uc, sb = this.jitSyncBuf, dv = this.#dv(), sp = this.jit.statePtr
    dv.setBigUint64(sb + 288, BigInt(dv.getUint32(sp + OFF_NZCV, true)), true)
    if (uc._uc_reg_write_batch(this.handle, sb, sb + 144, 36)) throw new Error('Cannot sync scalars to Unicorn')
    if (uc._uc_reg_write_batch(this.handle, sb + 304, sb + 432, 32)) throw new Error('Cannot sync vectors to Unicorn')
  }

  #syncFromUnicorn() {
    if (!this.jit) return
    const uc = this.uc, sb = this.jitSyncBuf
    this.#dv().setBigUint64(sb + 288, 0n, true)
    if (uc._uc_reg_read_batch(this.handle, sb, sb + 144, 36)) throw new Error('Cannot sync scalars from Unicorn')
    if (uc._uc_reg_read_batch(this.handle, sb + 304, sb + 432, 32)) throw new Error('Cannot sync vectors from Unicorn')
    const dv = this.#dv()
    dv.setUint32(this.jit.statePtr + OFF_NZCV, dv.getUint32(sb + 288, true), true)
  }

  #saveCpuToFiber(fiber) {
    if (this.jit) {
      const dv = this.#dv(), sp = this.jit.statePtr
      for (let i = 0; i < 31; i++) fiber.regs[i] = dv.getBigUint64(sp + OFF_X + i * 8, true)
      fiber.sp = dv.getBigUint64(sp + OFF_SP, true)
      fiber.pc = dv.getBigUint64(sp + OFF_PC, true)
      fiber.nzcv = dv.getUint32(sp + OFF_NZCV, true)
      fiber.tpidr = dv.getBigUint64(sp + OFF_TPIDR, true)
      fiber.vregs.set(this.#u8().subarray(sp + OFF_V, sp + OFF_V + 512))
    }
  }

  #loadFiberToCpu(fiber) {
    if (this.jit) {
      const dv = this.#dv(), sp = this.jit.statePtr
      for (let i = 0; i < 31; i++) dv.setBigUint64(sp + OFF_X + i * 8, fiber.regs[i], true)
      dv.setBigUint64(sp + OFF_SP, fiber.sp, true)
      dv.setBigUint64(sp + OFF_PC, fiber.pc, true)
      dv.setUint32(sp + OFF_NZCV, fiber.nzcv, true)
      dv.setBigUint64(sp + OFF_TPIDR, fiber.tpidr, true)
      dv.setBigUint64(sp + OFF_TPIDRRO, fiber.tpidr, true)
      this.#u8().set(fiber.vregs, sp + OFF_V)
      this.#syncToUnicorn()
    } else {
      for (let i = 0; i < 31; i++) this.cpu.reg_write_i64(this.regs[i], fiber.regs[i])
      this.cpu.reg_write_i64(this.uc.ARM64_REG_SP, fiber.sp)
      this.cpu.reg_write_i64(this.uc.ARM64_REG_PC, fiber.pc)
      this.cpu.reg_write_i64(this.uc.ARM64_REG_TPIDR_EL0, fiber.tpidr)
    }
  }

  // Cooperative multithreading primitives
  spawnFiber(entryPc, arg0, stackSize = 512 * 1024) {
    const id = this.nextFiberId++
    const sz = Math.min(Math.max(65536, Math.ceil(stackSize / 4096) * 4096), 512 * 1024)
    let stackTop
    if (this.nextFiberStackTop - sz >= STACK_BASE + 0x10000) {
      stackTop = this.nextFiberStackTop
      this.nextFiberStackTop -= sz
    } else {
      const base = this.malloc(sz, 16)
      stackTop = base + sz
    }
    const tls = this.calloc(1, 4096)
    const fiber = {
      id,
      name: 'worker-' + id,
      state: 'runnable',
      regs: new BigUint64Array(31),
      sp: BigInt(stackTop - 64),
      pc: BigInt(entryPc),
      nzcv: 0,
      tpidr: BigInt(tls),
      vregs: new Uint8Array(512),
      tlsValues: new Map(),
      retVal: 0n,
      waitCond: null,
      waitMutex: null,
      joinTarget: null,
    }
    fiber.regs[0] = BigInt(arg0)
    fiber.regs[30] = BigInt(FIBER_EXIT_PC)
    this.fibers.set(id, fiber)
    this.fiberRunQueue.push(fiber)
    return id
  }

  yieldCurrentFiber() {
    this.fiberYieldRequested = true
  }

  createMutex() {
    const id = this.nextMutexId++
    this.mutexes.set(id, { owner: 0, count: 0 })
    return 0x5000 + id
  }

  lockMutex(handle) {
    const m = this.mutexes.get(handle - 0x5000)
    if (!m) return
    m.owner = this.currentFiber.id
    m.count++
  }

  unlockMutex(handle) {
    const m = this.mutexes.get(handle - 0x5000)
    if (!m) return
    if (m.count > 0) m.count--
    if (m.count === 0) m.owner = 0
  }

  createCond() {
    const id = this.nextCondId++
    this.conds.set(id, { waiters: [] })
    return 0x6000 + id
  }

  waitCond(condHandle, mutexHandle) {
    let c = this.conds.get(condHandle - 0x6000)
    if (!c) { c = { waiters: [] }; this.conds.set(condHandle - 0x6000, c) }
    this.unlockMutex(mutexHandle)
    if (this.fiberRunQueue.length > 0) {
      this.currentFiber.state = 'waiting_cond'
      this.currentFiber.waitCond = condHandle
      this.currentFiber.waitMutex = mutexHandle
      c.waiters.push(this.currentFiber)
      this.fiberYieldRequested = true
    } else {
      // No other runnable fibers — re-lock immediately to prevent deadlock
      this.lockMutex(mutexHandle)
    }
  }

  signalCond(condHandle, all = false) {
    const c = this.conds.get(condHandle - 0x6000)
    if (!c || !c.waiters.length) return
    const wake = all ? c.waiters.splice(0) : [c.waiters.shift()]
    for (const f of wake) {
      f.state = 'runnable'
      f.waitCond = null
      if (f.waitMutex) this.lockMutex(f.waitMutex)
      f.waitMutex = null
      this.fiberRunQueue.push(f)
    }
  }

  broadcastCond(condHandle) { this.signalCond(condHandle, true) }

  #switchFiberIfNeeded() {
    if (!this.fiberYieldRequested && this.currentFiber.state === 'running') return
    this.fiberYieldRequested = false
    const cur = this.currentFiber
    if (cur.state === 'running' && !this.fiberRunQueue.length) return
    this.#saveCpuToFiber(cur)
    if (cur.state === 'running') {
      cur.state = 'runnable'
      this.fiberRunQueue.push(cur)
    }
    if (!this.fiberRunQueue.length) return
    const next = this.fiberRunQueue.shift()
    next.state = 'running'
    this.currentFiber = next
    this.#loadFiberToCpu(next)
  }

  // Format printf-style strings from ARM64 varargs (X registers + D registers + stack)
  formatPrintf(fmtPtr, intArgs, fargs, stackArgs) {
    const fmt = this.readCString(fmtPtr)
    let gi = 0, fi = 0, si = 0
    const nextInt = () => gi < intArgs.length ? intArgs[gi++] : stackArgs(si++)
    const nextFloat = () => fi < fargs.length ? fargs[fi++] : 0
    return this.#formatCore(fmt, nextInt, nextFloat)
  }

  formatVPrintf(fmtPtr, vaListPtr) {
    const fmt = this.readCString(fmtPtr)
    // AArch64 va_list: { void *__stack (0), void *__gr_top (8), void *__vr_top (16), int __gr_offs (24), int __vr_offs (28) }
    let stackPtr = Number(this.readU64(vaListPtr))
    const grTop = Number(this.readU64(vaListPtr + 8))
    const vrTop = Number(this.readU64(vaListPtr + 16))
    let grOffs = this.readI32(vaListPtr + 24)
    let vrOffs = this.readI32(vaListPtr + 28)
    const nextInt = () => {
      if (grOffs < 0) {
        const val = this.readU64(grTop + grOffs)
        grOffs += 8
        return val
      }
      const val = this.readU64(stackPtr)
      stackPtr += 8
      return val
    }
    const nextFloat = () => {
      if (vrOffs < 0) {
        const b = this.readBytes(vrTop + vrOffs, 8)
        vrOffs += 16
        return new DataView(b.buffer, b.byteOffset, 8).getFloat64(0, true)
      }
      const b = this.readBytes(stackPtr, 8)
      stackPtr += 8
      return new DataView(b.buffer, b.byteOffset, 8).getFloat64(0, true)
    }
    return this.#formatCore(fmt, nextInt, nextFloat)
  }

  #formatCore(fmt, nextInt, nextFloat) {
    let out = ''
    let i = 0
    while (i < fmt.length) {
      if (fmt[i] !== '%') { out += fmt[i++]; continue }
      i++
      if (fmt[i] === '%') { out += '%'; i++; continue }
      let flags = ''
      while (i < fmt.length && '-+ #0'.includes(fmt[i])) flags += fmt[i++]
      let width = 0
      if (fmt[i] === '*') { width = Number(BigInt.asIntN(32, nextInt())); i++ }
      else while (i < fmt.length && fmt[i] >= '0' && fmt[i] <= '9') width = width * 10 + (fmt.charCodeAt(i++) - 48)
      let prec = -1
      if (fmt[i] === '.') {
        i++
        if (fmt[i] === '*') { prec = Number(BigInt.asIntN(32, nextInt())); i++ }
        else {
          prec = 0
          while (i < fmt.length && fmt[i] >= '0' && fmt[i] <= '9') prec = prec * 10 + (fmt.charCodeAt(i++) - 48)
        }
      }
      let lenMod = ''
      while (i < fmt.length && 'hljztL'.includes(fmt[i])) lenMod += fmt[i++]
      const spec = fmt[i++] || ''
      let s = ''
      if (spec === 's') {
        const p = Number(nextInt())
        s = p ? this.readCString(p, prec >= 0 ? prec : 65536) : '(null)'
        if (prec >= 0 && s.length > prec) s = s.slice(0, prec)
      } else if (spec === 'c') {
        s = String.fromCharCode(Number(nextInt()) & 0xff)
      } else if (spec === 'd' || spec === 'i') {
        const v = nextInt()
        const n = (lenMod === 'l' || lenMod === 'll' || lenMod === 'z' || lenMod === 'j' || lenMod === 't')
          ? BigInt.asIntN(64, v) : BigInt.asIntN(32, v)
        s = n.toString(10)
      } else if (spec === 'u') {
        const v = nextInt()
        const n = (lenMod === 'l' || lenMod === 'll' || lenMod === 'z' || lenMod === 'j')
          ? BigInt.asUintN(64, v) : BigInt.asUintN(32, v)
        s = n.toString(10)
      } else if (spec === 'x' || spec === 'X') {
        const v = nextInt()
        const n = (lenMod === 'l' || lenMod === 'll' || lenMod === 'z' || lenMod === 'j')
          ? BigInt.asUintN(64, v) : BigInt.asUintN(32, v)
        s = n.toString(16)
        if (spec === 'X') s = s.toUpperCase()
      } else if (spec === 'p') {
        s = '0x' + BigInt.asUintN(64, nextInt()).toString(16)
      } else if (spec === 'f' || spec === 'F' || spec === 'g' || spec === 'G' || spec === 'e' || spec === 'E') {
        const v = nextFloat()
        const p = prec >= 0 ? prec : 6
        if (spec === 'f' || spec === 'F') s = v.toFixed(p)
        else if (spec === 'e' || spec === 'E') s = v.toExponential(p)
        else s = Number(v.toPrecision(Math.max(1, p))).toString()
      } else {
        s = '%' + spec
      }
      if (width > s.length) {
        const pad = flags.includes('0') && !flags.includes('-') ? '0' : ' '
        s = flags.includes('-') ? s.padEnd(width, ' ') : s.padStart(width, pad)
      }
      out += s
    }
    return out
  }

  libcGetenv(namePtr) {
    if (!namePtr) return 0n
    const name = this.readCString(namePtr)
    if (!this.env.has(name)) return 0n
    const val = this.env.get(name)
    let p = this.envPtrCache.get(name)
    if (!p || this.readCString(p) !== val) {
      p = this.allocCString(val)
      this.envPtrCache.set(name, p)
    }
    return BigInt(p)
  }

  #writeStatBuf(bufPtr, st) {
    // Android AArch64 struct stat (128 bytes)
    const p = Number(bufPtr)
    this.zeroGuest(p, 128)
    this.writeU64(p + 0, 1n) // st_dev
    this.writeU64(p + 8, 1n) // st_ino
    this.writeU32(p + 16, st.mode >>> 0) // st_mode
    this.writeU32(p + 20, 1) // st_nlink
    this.writeU32(p + 24, 1000) // st_uid
    this.writeU32(p + 28, 1000) // st_gid
    this.writeU64(p + 48, BigInt(st.size)) // st_size
    this.writeI32(p + 56, 4096) // st_blksize
    this.writeU64(p + 64, BigInt(Math.ceil(st.size / 512))) // st_blocks
    const sec = BigInt(Math.floor(st.mtime / 1000))
    this.writeU64(p + 72, sec) // st_atim.tv_sec
    this.writeU64(p + 88, sec) // st_mtim.tv_sec
    this.writeU64(p + 104, sec) // st_ctim.tv_sec
  }

  #setErrno(err) {
    if (this.errnoPtr) this.writeI32(this.errnoPtr, err | 0)
  }

  #registerLibc() {
    const rt = this
    const t = this.handlers
    const set = (name, fn) => t.set(name, fn)

    // Memory allocation & mmap
    set('malloc', (sz) => BigInt(rt.malloc(Number(sz))))
    set('calloc', (n, sz) => BigInt(rt.calloc(Number(n), Number(sz))))
    set('realloc', (p, sz) => BigInt(rt.realloc(Number(p), Number(sz))))
    set('free', (p) => { rt.free(Number(p)); return 0n })
    set('posix_memalign', (outPtr, align, sz) => {
      const p = rt.malloc(Number(sz), Number(align))
      rt.writeU64(Number(outPtr), BigInt(p))
      return 0n
    })
    set('mmap', (_addr, len, _prot, _flags, _fd, _off) => {
      const sz = Number(len)
      const align = sz >= 0x200000 ? 0x200000 : 0x10000
      const p = rt.malloc(sz, align)
      rt.mmapAllocs.add(p)
      rt.zeroGuest(p, sz)
      return BigInt(p)
    })
    set('munmap', () => 0n)
    set('mprotect', () => 0n)
    set('madvise', () => 0n)
    set('getpagesize', () => 4096n)
    set('sysconf', (name) => {
      const n = Number(BigInt.asIntN(32, name))
      if (n === 39 || n === 30) return 4096n // _SC_PAGESIZE
      if (n === 97 || n === 84 || n === 83) return 1n // _SC_NPROCESSORS_ONLN
      return 0n
    })

    // Memory & string operations
    set('memcpy', (dst, src, n) => {
      const len = Number(n)
      if (len > 0) rt.writeBytes(Number(dst), rt.readBytes(Number(src), len))
      return dst
    })
    set('memmove', (dst, src, n) => {
      const len = Number(n)
      if (len > 0) rt.writeBytes(Number(dst), rt.readBytes(Number(src), len))
      return dst
    })
    set('memset', (dst, c, n) => {
      const len = Number(n)
      const byte = Number(c) & 0xff
      if (len > 0) {
        if (byte === 0) rt.zeroGuest(Number(dst), len)
        else { const buf = new Uint8Array(len); buf.fill(byte); rt.writeBytes(Number(dst), buf) }
      }
      return dst
    })
    set('memcmp', (a, b, n) => {
      const len = Number(n)
      const ba = rt.readBytes(Number(a), len), bb = rt.readBytes(Number(b), len)
      for (let i = 0; i < len; i++) if (ba[i] !== bb[i]) return BigInt.asUintN(64, BigInt(ba[i] - bb[i]))
      return 0n
    })
    set('memchr', (s, c, n) => {
      const len = Number(n), byte = Number(c) & 0xff
      const b = rt.readBytes(Number(s), len)
      const idx = b.indexOf(byte)
      return idx >= 0 ? s + BigInt(idx) : 0n
    })
    set('strlen', (p) => {
      const a = Number(p)
      if (!a) return 0n
      let i = 0
      while (rt.readU8(a + i) !== 0) i++
      return BigInt(i)
    })
    set('strcmp', (a, b) => {
      const sa = rt.readCString(Number(a)), sb = rt.readCString(Number(b))
      return BigInt.asUintN(64, BigInt(sa < sb ? -1 : sa > sb ? 1 : 0))
    })
    set('strncmp', (a, b, n) => {
      const len = Number(n)
      const sa = rt.readCString(Number(a), len), sb = rt.readCString(Number(b), len)
      return BigInt.asUintN(64, BigInt(sa < sb ? -1 : sa > sb ? 1 : 0))
    })
    set('strcpy', (dst, src) => {
      const s = rt.readCString(Number(src))
      rt.writeCString(Number(dst), s, s.length + 1)
      return dst
    })
    set('strdup', (src) => BigInt(rt.allocCString(rt.readCString(Number(src)))))
    set('strchr', (s, c) => {
      const a = Number(s), ch = Number(c) & 0xff
      for (let i = 0; ; i++) {
        const b = rt.readU8(a + i)
        if (b === ch) return s + BigInt(i)
        if (b === 0) return 0n
      }
    })
    set('strchrnul', (s, c) => {
      const a = Number(s), ch = Number(c) & 0xff
      for (let i = 0; ; i++) {
        const b = rt.readU8(a + i)
        if (b === ch || b === 0) return s + BigInt(i)
      }
    })
    set('strrchr', (s, c) => {
      const a = Number(s), ch = Number(c) & 0xff
      let last = -1
      for (let i = 0; ; i++) {
        const b = rt.readU8(a + i)
        if (b === ch) last = i
        if (b === 0) break
      }
      return last >= 0 ? s + BigInt(last) : 0n
    })
    set('strstr', (hay, needle) => {
      const h = rt.readCString(Number(hay)), n = rt.readCString(Number(needle))
      const idx = h.indexOf(n)
      return idx >= 0 ? hay + BigInt(encoder.encode(h.slice(0, idx)).length) : 0n
    })
    set('strspn', (s, acc) => {
      const str = rt.readCString(Number(s)), setChars = new Set(rt.readCString(Number(acc)))
      let i = 0
      while (i < str.length && setChars.has(str[i])) i++
      return BigInt(i)
    })
    set('strcspn', (s, rej) => {
      const str = rt.readCString(Number(s)), setChars = new Set(rt.readCString(Number(rej)))
      let i = 0
      while (i < str.length && !setChars.has(str[i])) i++
      return BigInt(i)
    })
    set('atoi', (p) => BigInt.asUintN(64, BigInt(parseInt(rt.readCString(Number(p)), 10) || 0)))
    set('atoll', (p) => { try { return BigInt.asUintN(64, BigInt(rt.readCString(Number(p)).trim() || '0')) } catch { return 0n } })
    set('atof', (p) => rt.returnF64(parseFloat(rt.readCString(Number(p))) || 0))
    set('strtol', (p, endPtr, base) => {
      const s = rt.readCString(Number(p))
      const b = Number(BigInt.asIntN(32, base))
      const m = s.match(/^\s*[+-]?(?:0[xX][0-9a-fA-F]+|[0-9a-zA-Z]+)/)
      const val = parseInt(s, b || (s.trim().startsWith('0x') || s.trim().startsWith('0X') ? 16 : 10)) || 0
      if (Number(endPtr)) rt.writeU64(Number(endPtr), p + BigInt(m ? m[0].length : 0))
      return BigInt.asUintN(64, BigInt(val))
    })
    set('strtoul', (p, endPtr, base) => t.get('strtol')(p, endPtr, base))
    set('snprintf', (dst, maxlen, fmtPtr, a3, a4, a5, a6, a7, fargs, stackArgs) => {
      const text = rt.formatPrintf(Number(fmtPtr), [a3, a4, a5, a6, a7], fargs, stackArgs)
      const max = Number(maxlen)
      if (max > 0 && Number(dst)) rt.writeCString(Number(dst), text, max)
      return BigInt(text.length)
    })
    set('asprintf', (outPtr, fmtPtr, a2, a3, a4, a5, a6, a7, fargs, stackArgs) => {
      const text = rt.formatPrintf(Number(fmtPtr), [a2, a3, a4, a5, a6, a7], fargs, stackArgs)
      const p = rt.allocCString(text)
      rt.writeU64(Number(outPtr), BigInt(p))
      return BigInt(text.length)
    })
    set('fprintf', (_stream, fmtPtr, a2, a3, a4, a5, a6, a7, fargs, stackArgs) => {
      const text = rt.formatPrintf(Number(fmtPtr), [a2, a3, a4, a5, a6, a7], fargs, stackArgs)
      rt.onLog(text)
      return BigInt(text.length)
    })
    set('dprintf', (_fd, fmtPtr, a2, a3, a4, a5, a6, a7, fargs, stackArgs) => {
      const text = rt.formatPrintf(Number(fmtPtr), [a2, a3, a4, a5, a6, a7], fargs, stackArgs)
      rt.onLog(text)
      return BigInt(text.length)
    })
    set('sscanf', () => 0n)
    set('fscanf', () => BigInt.asUintN(64, -1n))
    set('qsort', (base, nmemb, size, compar) => {
      // Simple insertion/merge sort calling guest comparator via nested runCall
      const n = Number(nmemb), sz = Number(size)
      if (n <= 1 || !sz) return 0n
      const raw = rt.readBytes(Number(base), n * sz)
      const items = []
      for (let i = 0; i < n; i++) items.push(raw.slice(i * sz, (i + 1) * sz))
      const tmpA = rt.malloc(sz), tmpB = rt.malloc(sz)
      // Insertion sort (small n) — safe with nested guest calls
      for (let i = 1; i < n; i++) {
        const key = items[i]
        let j = i - 1
        while (j >= 0) {
          rt.writeBytes(tmpA, items[j])
          rt.writeBytes(tmpB, key)
          const cmp = Number(BigInt.asIntN(32, rt.callGuest(compar, BigInt(tmpA), BigInt(tmpB))))
          if (cmp <= 0) break
          items[j + 1] = items[j]
          j--
        }
        items[j + 1] = key
      }
      rt.free(tmpA); rt.free(tmpB)
      for (let i = 0; i < n; i++) rt.writeBytes(Number(base) + i * sz, items[i])
      return 0n
    })

    // Math
    set('fmodf', (_a0, _a1, _a2, _a3, _a4, _a5, _a6, _a7, fargs) => rt.returnF32(fargs[0] % fargs[1]))

    // Logging
    set('__android_log_write', (_prio, tagPtr, textPtr) => {
      const tag = Number(tagPtr) ? rt.readCString(Number(tagPtr)) : 'Android'
      const text = Number(textPtr) ? rt.readCString(Number(textPtr)) : ''
      rt.onLog(`[${tag}] ${text}`)
      return BigInt(text.length)
    })

    // setjmp / longjmp (AArch64 callee-saved registers x19..x30, sp, d8..d15)
    const doSetjmp = (bufPtr) => {
      const p = Number(bufPtr)
      const dv = rt.#dv(), sp = rt.jit.statePtr
      for (let i = 19; i <= 30; i++) {
        rt.writeU64(p + (i - 19) * 8, dv.getBigUint64(sp + OFF_X + i * 8, true))
      }
      rt.writeU64(p + 12 * 8, dv.getBigUint64(sp + OFF_SP, true))
      for (let i = 8; i <= 15; i++) {
        rt.writeU64(p + (13 + (i - 8)) * 8, dv.getBigUint64(sp + OFF_V + i * 16, true))
      }
      return 0n
    }
    const doLongjmp = (bufPtr, val) => {
      const p = Number(bufPtr)
      const dv = rt.#dv(), sp = rt.jit.statePtr
      for (let i = 19; i <= 30; i++) {
        dv.setBigUint64(sp + OFF_X + i * 8, rt.readU64(p + (i - 19) * 8), true)
      }
      dv.setBigUint64(sp + OFF_SP, rt.readU64(p + 12 * 8), true)
      for (let i = 8; i <= 15; i++) {
        dv.setBigUint64(sp + OFF_V + i * 16, rt.readU64(p + (13 + (i - 8)) * 8), true)
      }
      const r = Number(BigInt.asIntN(32, val))
      return BigInt(r === 0 ? 1 : r)
    }
    set('_setjmp', doSetjmp)
    set('sigsetjmp', doSetjmp)
    set('_longjmp', doLongjmp)
    set('siglongjmp', doLongjmp)

    // Errno, env, time, random
    set('__errno', () => BigInt(rt.errnoPtr))
    set('strerror', (e) => BigInt(rt.sdl.cachedCString(`errno ${Number(BigInt.asIntN(32, e))}`)))
    set('getenv', (p) => rt.libcGetenv(Number(p)))
    set('setenv', (k, v) => { rt.env.set(rt.readCString(Number(k)), rt.readCString(Number(v))); return 0n })
    set('unsetenv', (k) => { rt.env.delete(rt.readCString(Number(k))); return 0n })
    set('putenv', (s) => {
      const kv = rt.readCString(Number(s))
      const eq = kv.indexOf('=')
      if (eq > 0) rt.env.set(kv.slice(0, eq), kv.slice(eq + 1))
      return 0n
    })
    set('__system_property_get', (namePtr, valPtr) => {
      const name = rt.readCString(Number(namePtr))
      const props = {
        'ro.build.version.release': '15',
        'ro.build.version.sdk': '35',
        'ro.product.model': 'Pixel 9 Pro',
        'ro.product.manufacturer': 'Google',
        'ro.product.brand': 'google',
        'ro.product.device': 'caiman',
      }
      const v = props[name] || ''
      if (Number(valPtr)) rt.writeCString(Number(valPtr), v, 92)
      return BigInt(v.length)
    })
    set('clock_gettime', (clkId, tsPtr) => {
      const id = Number(BigInt.asIntN(32, clkId))
      const ms = id === 0 ? Date.now() : (typeof performance !== 'undefined' ? performance.now() : Date.now())
      const sec = Math.floor(ms / 1000)
      const nsec = Math.floor((ms - sec * 1000) * 1e6)
      if (Number(tsPtr)) {
        rt.writeU64(Number(tsPtr), BigInt(sec))
        rt.writeU64(Number(tsPtr) + 8, BigInt(nsec))
      }
      return 0n
    })
    set('time', (outPtr) => {
      const s = BigInt(Math.floor(Date.now() / 1000))
      if (Number(outPtr)) rt.writeU64(Number(outPtr), s)
      return s
    })
    const writeTm = (tmPtr, d, utc) => {
      const p = Number(tmPtr)
      rt.zeroGuest(p, 56)
      rt.writeI32(p + 0, utc ? d.getUTCSeconds() : d.getSeconds())
      rt.writeI32(p + 4, utc ? d.getUTCMinutes() : d.getMinutes())
      rt.writeI32(p + 8, utc ? d.getUTCHours() : d.getHours())
      rt.writeI32(p + 12, utc ? d.getUTCDate() : d.getDate())
      rt.writeI32(p + 16, utc ? d.getUTCMonth() : d.getMonth())
      rt.writeI32(p + 20, (utc ? d.getUTCFullYear() : d.getFullYear()) - 1900)
      rt.writeI32(p + 24, utc ? d.getUTCDay() : d.getDay())
      return BigInt(p)
    }
    set('gmtime_r', (tPtr, tmPtr) => writeTm(tmPtr, new Date(Number(rt.readU64(Number(tPtr))) * 1000), true))
    set('localtime_r', (tPtr, tmPtr) => writeTm(tmPtr, new Date(Number(rt.readU64(Number(tPtr))) * 1000), false))
    set('strftime', (bufPtr, max, fmtPtr, tmPtr) => {
      const y = rt.readI32(Number(tmPtr) + 20) + 1900
      const mo = String(rt.readI32(Number(tmPtr) + 16) + 1).padStart(2, '0')
      const da = String(rt.readI32(Number(tmPtr) + 12)).padStart(2, '0')
      const h = String(rt.readI32(Number(tmPtr) + 8)).padStart(2, '0')
      const mi = String(rt.readI32(Number(tmPtr) + 4)).padStart(2, '0')
      const s = String(rt.readI32(Number(tmPtr) + 0)).padStart(2, '0')
      const res = rt.readCString(Number(fmtPtr))
        .replaceAll('%Y', String(y)).replaceAll('%m', mo).replaceAll('%d', da)
        .replaceAll('%H', h).replaceAll('%M', mi).replaceAll('%S', s)
      return BigInt(rt.writeCString(Number(bufPtr), res, Number(max)))
    })
    set('nanosleep', () => { rt.yieldCurrentFiber(); return 0n })
    set('usleep', () => { rt.yieldCurrentFiber(); return 0n })
    set('sched_yield', () => { rt.yieldCurrentFiber(); return 0n })
    set('getrandom', (bufPtr, len) => {
      const n = Number(len)
      const out = new Uint8Array(n)
      if (globalThis.crypto?.getRandomValues) {
        for (let i = 0; i < n; i += 65536) globalThis.crypto.getRandomValues(out.subarray(i, Math.min(n, i + 65536)))
      }
      rt.writeBytes(Number(bufPtr), out)
      return BigInt(n)
    })
    set('getentropy', (bufPtr, len) => { t.get('getrandom')(bufPtr, len); return 0n })

    // Process / POSIX IDs / Signals / dl
    set('getpid', () => 1000n)
    set('getppid', () => 1n)
    set('getuid', () => 1000n)
    set('geteuid', () => 1000n)
    set('getauxval', () => 0n)
    set('isatty', () => 0n)
    set('umask', () => 0o022n)
    set('prctl', () => 0n)
    set('setpriority', () => 0n)
    set('setpgid', () => 0n)
    set('getrlimit', (_res, outPtr) => {
      if (Number(outPtr)) { rt.writeU64(Number(outPtr), 8n * 1024n * 1024n); rt.writeU64(Number(outPtr) + 8, 8n * 1024n * 1024n) }
      return 0n
    })
    set('setrlimit', () => 0n)
    set('sched_getaffinity', (_pid, sz, maskPtr) => {
      if (Number(maskPtr) && Number(sz) > 0) { rt.zeroGuest(Number(maskPtr), Number(sz)); rt.writeU8(Number(maskPtr), 1) }
      return 0n
    })
    set('sigaction', () => 0n)
    set('signal', () => 0n)
    set('sigemptyset', () => 0n)
    set('sigfillset', () => 0n)
    set('sigdelset', () => 0n)
    set('sigprocmask', () => 0n)
    set('pthread_sigmask', () => 0n)
    set('sigaltstack', () => 0n)
    set('__cxa_atexit', (fn, arg) => { rt.atExitFns.push({ fn, arg }); return 0n })
    set('__cxa_finalize', () => 0n)
    set('__register_atfork', () => 0n)
    set('dlopen', (namePtr) => {
      const name = Number(namePtr) ? rt.readCString(Number(namePtr)) : ''
      return name ? 0x8001n : 0x8001n
    })
    set('dlsym', (_h, symPtr) => {
      const name = rt.readCString(Number(symPtr))
      if (rt.elf.exports.has(name)) return rt.elf.exports.get(name)
      if (rt.hasHandler(name)) return rt.symbolAddress(name)
      return 0n
    })
    set('dlclose', () => 0n)
    set('dlerror', () => 0n)
    set('dl_iterate_phdr', () => 0n)
    set('raise', () => 0n)
    set('kill', () => 0n)
    set('abort', () => { throw new Error('Guest called abort()') })
    set('_exit', (code) => { rt.mainDone = true; rt.exitCode = Number(BigInt.asIntN(32, code)); return 0n })
    set('syscall', (nr) => {
      const n = Number(BigInt.asIntN(64, nr))
      if (n === 178) return BigInt(rt.currentFiber?.id ?? 1) // SYS_gettid on aarch64
      return 0n
    })

    // Pthreads (TLS keys + cooperative threads + mutex/condvar)
    set('pthread_self', () => BigInt(rt.currentFiber?.id ?? 1))
    set('pthread_equal', (a, b) => BigInt(a === b ? 1 : 0))
    set('pthread_key_create', (keyOutPtr, dtor) => {
      const key = rt.nextPthreadKey++
      rt.pthreadKeys.add(key)
      if (dtor) rt.pthreadKeyDtors.set(key, dtor)
      if (Number(keyOutPtr)) rt.writeU32(Number(keyOutPtr), key)
      return 0n
    })
    set('pthread_key_delete', (key) => { rt.pthreadKeys.delete(Number(key) >>> 0); return 0n })
    set('pthread_getspecific', (key) => rt.currentFiber?.tlsValues.get(Number(key) >>> 0) ?? 0n)
    set('pthread_setspecific', (key, val) => { rt.currentFiber?.tlsValues.set(Number(key) >>> 0, val); return 0n })
    set('pthread_once', (oncePtr, initFn) => {
      const p = Number(oncePtr)
      if (rt.readU32(p) === 0) {
        rt.writeU32(p, 2)
        if (initFn) rt.callGuest(initFn)
      }
      return 0n
    })
    set('pthread_mutex_lock', (mPtr) => {
      const p = Number(mPtr)
      if (p) {
        if (!rt.mutexes.has(p)) rt.mutexes.set(p, { owner: 0, count: 0 })
        const m = rt.mutexes.get(p)
        m.owner = rt.currentFiber.id; m.count++
      }
      return 0n
    })
    set('pthread_mutex_unlock', (mPtr) => {
      const p = Number(mPtr)
      const m = rt.mutexes.get(p)
      if (m && m.count > 0) { m.count--; if (m.count === 0) m.owner = 0 }
      return 0n
    })
    set('pthread_cond_wait', (cPtr, mPtr) => {
      const cid = Number(cPtr) + 0x6000
      rt.waitCond(cid, Number(mPtr) + 0x5000)
      return 0n
    })
    set('pthread_cond_signal', (cPtr) => { rt.signalCond(Number(cPtr) + 0x6000, false); return 0n })
    set('pthread_cond_broadcast', (cPtr) => { rt.signalCond(Number(cPtr) + 0x6000, true); return 0n })
    set('pthread_attr_init', (p) => { if (Number(p)) rt.zeroGuest(Number(p), 64); return 0n })
    set('pthread_attr_destroy', () => 0n)
    set('pthread_attr_setstacksize', (p, sz) => { if (Number(p)) rt.writeU64(Number(p) + 8, sz); return 0n })
    set('pthread_attr_setguardsize', () => 0n)
    set('pthread_create', (tidOutPtr, attrPtr, startFn, arg0) => {
      const stackSz = Number(attrPtr) ? Number(rt.readU64(Number(attrPtr) + 8)) : 512 * 1024
      const tid = rt.spawnFiber(startFn, arg0, stackSz || 512 * 1024)
      if (Number(tidOutPtr)) rt.writeU64(Number(tidOutPtr), BigInt(tid))
      return 0n
    })
    set('pthread_join', (tid, retOutPtr) => {
      const target = rt.fibers.get(Number(tid))
      if (target && target.state !== 'done') {
        rt.currentFiber.state = 'joining'
        rt.currentFiber.joinTarget = target.id
        rt.fiberYieldRequested = true
      }
      if (target && Number(retOutPtr)) rt.writeU64(Number(retOutPtr), target.retVal)
      return 0n
    })
    set('pthread_detach', () => 0n)
    set('pthread_kill', () => 0n)
    set('pthread_getcpuclockid', (_tid, outPtr) => { if (Number(outPtr)) rt.writeI32(Number(outPtr), 1); return 0n })

    // Filesystem & stdio
    set('getcwd', (bufPtr, sz) => {
      const p = Number(bufPtr), n = Number(sz)
      if (!p) return BigInt(rt.allocCString(rt.fs.cwd))
      rt.writeCString(p, rt.fs.cwd, n)
      return bufPtr
    })
    set('chdir', (p) => { rt.fs.cwd = rt.fs.normalize(rt.readCString(Number(p))); return 0n })
    set('open', (pathPtr, flags) => {
      const { fd, errno } = rt.fs.open(rt.readCString(Number(pathPtr)), Number(flags))
      if (errno) rt.#setErrno(errno)
      return BigInt.asUintN(64, BigInt(fd))
    })
    set('openat', (dirfd, pathPtr, flags) => {
      const d = Number(BigInt.asIntN(32, dirfd))
      const base = d === -100 ? rt.fs.cwd : (rt.fs.fds.get(d)?.path || rt.fs.cwd)
      const { fd, errno } = rt.fs.open(rt.readCString(Number(pathPtr)), Number(flags), base)
      if (errno) rt.#setErrno(errno)
      return BigInt.asUintN(64, BigInt(fd))
    })
    set('read', (fd, bufPtr, count) => {
      const { data, errno } = rt.fs.read(Number(BigInt.asIntN(32, fd)), Number(count))
      if (errno) { rt.#setErrno(errno); return BigInt.asUintN(64, -1n) }
      if (data.length) rt.writeBytes(Number(bufPtr), data)
      return BigInt(data.length)
    })
    set('pread', (fd, bufPtr, count, offset) => {
      const { data, errno } = rt.fs.read(Number(BigInt.asIntN(32, fd)), Number(count), Number(offset))
      if (errno) { rt.#setErrno(errno); return BigInt.asUintN(64, -1n) }
      if (data.length) rt.writeBytes(Number(bufPtr), data)
      return BigInt(data.length)
    })
    set('write', (fd, bufPtr, count) => {
      const data = rt.readBytes(Number(bufPtr), Number(count))
      const { n, errno } = rt.fs.write(Number(BigInt.asIntN(32, fd)), data)
      if (errno) { rt.#setErrno(errno); return BigInt.asUintN(64, -1n) }
      return BigInt(n)
    })
    set('close', (fd) => BigInt.asUintN(64, BigInt(rt.fs.close(Number(BigInt.asIntN(32, fd))))))
    set('stat', (pathPtr, bufPtr) => {
      const st = rt.fs.statPath(rt.readCString(Number(pathPtr)))
      if (!st) { rt.#setErrno(2); return BigInt.asUintN(64, -1n) }
      rt.#writeStatBuf(bufPtr, st)
      return 0n
    })
    set('lstat', (pathPtr, bufPtr) => t.get('stat')(pathPtr, bufPtr))
    set('fstat', (fd, bufPtr) => {
      const f = rt.fs.fds.get(Number(BigInt.asIntN(32, fd)))
      if (!f) { rt.#setErrno(9); return BigInt.asUintN(64, -1n) }
      const st = f.path ? rt.fs.statPath(f.path) : { mode: 0o020666, size: 0, mtime: Date.now() }
      rt.#writeStatBuf(bufPtr, st || { mode: 0o100644, size: 0, mtime: Date.now() })
      return 0n
    })
    set('fstatat', (dirfd, pathPtr, bufPtr) => {
      const d = Number(BigInt.asIntN(32, dirfd))
      const base = d === -100 ? rt.fs.cwd : (rt.fs.fds.get(d)?.path || rt.fs.cwd)
      const st = rt.fs.statPath(rt.readCString(Number(pathPtr)), base)
      if (!st) { rt.#setErrno(2); return BigInt.asUintN(64, -1n) }
      rt.#writeStatBuf(bufPtr, st)
      return 0n
    })
    set('access', (pathPtr) => {
      const st = rt.fs.statPath(rt.readCString(Number(pathPtr)))
      if (!st) { rt.#setErrno(2); return BigInt.asUintN(64, -1n) }
      return 0n
    })
    set('mkdir', (pathPtr) => {
      const e = rt.fs.mkdir(rt.readCString(Number(pathPtr)))
      if (e) { rt.#setErrno(e); return BigInt.asUintN(64, -1n) }
      return 0n
    })
    set('mkdirat', (dirfd, pathPtr) => {
      const d = Number(BigInt.asIntN(32, dirfd))
      const base = d === -100 ? rt.fs.cwd : (rt.fs.fds.get(d)?.path || rt.fs.cwd)
      const e = rt.fs.mkdir(rt.readCString(Number(pathPtr)), base)
      if (e) { rt.#setErrno(e); return BigInt.asUintN(64, -1n) }
      return 0n
    })
    set('unlink', (p) => { const e = rt.fs.unlink(rt.readCString(Number(p))); if (e) { rt.#setErrno(e); return BigInt.asUintN(64, -1n) } return 0n })
    set('unlinkat', (dirfd, p) => {
      const d = Number(BigInt.asIntN(32, dirfd))
      const base = d === -100 ? rt.fs.cwd : (rt.fs.fds.get(d)?.path || rt.fs.cwd)
      const e = rt.fs.unlink(rt.readCString(Number(p)), base)
      if (e) { rt.#setErrno(e); return BigInt.asUintN(64, -1n) }
      return 0n
    })
    set('remove', (p) => t.get('unlink')(p))
    set('rmdir', (p) => { const e = rt.fs.rmdir(rt.readCString(Number(p))); if (e) { rt.#setErrno(e); return BigInt.asUintN(64, -1n) } return 0n })
    set('rename', (a, b) => { const e = rt.fs.rename(rt.readCString(Number(a)), rt.readCString(Number(b))); if (e) { rt.#setErrno(e); return BigInt.asUintN(64, -1n) } return 0n })
    set('renameat', (_d1, a, _d2, b) => t.get('rename')(a, b))
    set('link', () => BigInt.asUintN(64, -1n))
    set('readlink', () => BigInt.asUintN(64, -1n))
    set('realpath', (pathPtr, resolvedPtr) => {
      const norm = rt.fs.normalize(rt.readCString(Number(pathPtr)))
      if (!rt.fs.statPath(norm)) { rt.#setErrno(2); return 0n }
      if (Number(resolvedPtr)) { rt.writeCString(Number(resolvedPtr), norm, 4096); return resolvedPtr }
      return BigInt(rt.allocCString(norm))
    })
    set('mkdtemp', (tplPtr) => {
      const tpl = rt.readCString(Number(tplPtr))
      const res = rt.fs.mkdtemp(tpl)
      rt.writeCString(Number(tplPtr), res, tpl.length + 1)
      return tplPtr
    })
    set('opendir', (pathPtr) => {
      const path = rt.readCString(Number(pathPtr))
      const entries = rt.fs.listDir(path)
      if (!entries) { rt.#setErrno(2); return 0n }
      const id = rt.fs.nextDirId++
      const dentPtr = rt.malloc(320)
      rt.fs.dirs.set(id, { entries, index: 0, dentPtr, fd: -1 })
      return BigInt(0x7000 + id)
    })
    set('fdopendir', (fd) => {
      const f = rt.fs.fds.get(Number(BigInt.asIntN(32, fd)))
      if (!f) { rt.#setErrno(9); return 0n }
      const entries = rt.fs.listDir(f.path || '/')
      if (!entries) { rt.#setErrno(20); return 0n }
      const id = rt.fs.nextDirId++
      const dentPtr = rt.malloc(320)
      rt.fs.dirs.set(id, { entries, index: 0, dentPtr, fd: Number(BigInt.asIntN(32, fd)) })
      return BigInt(0x7000 + id)
    })
    set('readdir', (dirPtr) => {
      const d = rt.fs.dirs.get(Number(dirPtr) - 0x7000)
      if (!d || d.index >= d.entries.length) return 0n
      const item = d.entries[d.index++]
      // Android AArch64 struct dirent: u64 d_ino(0), i64 d_off(8), u16 d_reclen(16), u8 d_type(18), char d_name[256](19)
      rt.zeroGuest(d.dentPtr, 280)
      rt.writeU64(d.dentPtr + 0, BigInt(d.index))
      rt.writeU64(d.dentPtr + 8, BigInt(d.index))
      rt.writeU16(d.dentPtr + 16, 280)
      rt.writeU8(d.dentPtr + 18, item.type & 0xff)
      rt.writeCString(d.dentPtr + 19, item.name, 256)
      return BigInt(d.dentPtr)
    })
    set('closedir', (dirPtr) => {
      const id = Number(dirPtr) - 0x7000
      const d = rt.fs.dirs.get(id)
      if (d) { rt.free(d.dentPtr); rt.fs.dirs.delete(id) }
      return 0n
    })
    set('dirfd', (dirPtr) => BigInt.asUintN(64, BigInt(rt.fs.dirs.get(Number(dirPtr) - 0x7000)?.fd ?? -1)))
    set('fopen', (pathPtr, modePtr) => {
      const path = rt.readCString(Number(pathPtr)), mode = rt.readCString(Number(modePtr))
      let flags = 0
      if (mode.includes('w')) flags = 0x1 | 0x40 | 0x200
      else if (mode.includes('a')) flags = 0x1 | 0x40 | 0x400
      else if (mode.includes('+')) flags = 0x2
      const { fd, errno } = rt.fs.open(path, flags)
      if (errno) { rt.#setErrno(errno); return 0n }
      const id = rt.fs.nextFileId++
      rt.fs.files.set(id, { fd })
      return BigInt(0x9000 + id)
    })
    set('fclose', (fp) => {
      const id = Number(fp) - 0x9000
      const f = rt.fs.files.get(id)
      if (f) { rt.fs.close(f.fd); rt.fs.files.delete(id) }
      return 0n
    })
    set('fwrite', (ptr, sz, nmemb, fp) => {
      const total = Number(sz) * Number(nmemb)
      const data = rt.readBytes(Number(ptr), total)
      const p = Number(fp)
      if (p === rt.stdoutPtr || p === rt.stderrPtr) {
        rt.onLog(decoder.decode(data))
        return nmemb
      }
      const f = rt.fs.files.get(p - 0x9000)
      if (!f) return 0n
      const { n } = rt.fs.write(f.fd, data)
      return n > 0 ? BigInt(Math.floor(n / Math.max(1, Number(sz)))) : 0n
    })
    set('fgets', (bufPtr, size, fp) => {
      const f = rt.fs.files.get(Number(fp) - 0x9000)
      if (!f) return 0n
      const max = Number(BigInt.asIntN(32, size)) - 1
      let i = 0
      while (i < max) {
        const { data } = rt.fs.read(f.fd, 1)
        if (!data || !data.length) break
        rt.writeU8(Number(bufPtr) + i, data[0])
        i++
        if (data[0] === 10) break
      }
      if (i === 0) return 0n
      rt.writeU8(Number(bufPtr) + i, 0)
      return bufPtr
    })
    set('fflush', () => 0n)
    set('setvbuf', () => 0n)
    set('fcntl', () => 0n)
    set('fsync', () => 0n)
    set('fdatasync', () => 0n)
    set('flock', () => 0n)
    set('chmod', () => 0n)
    set('fchmod', () => 0n)
    set('dup2', () => 0n)
    set('pipe', () => BigInt.asUintN(64, -1n))
    set('pipe2', () => BigInt.asUintN(64, -1n))
    set('eventfd', () => BigInt.asUintN(64, -1n))
    set('epoll_ctl', () => BigInt.asUintN(64, -1n))
    set('poll', () => 0n)
    set('fork', () => BigInt.asUintN(64, -1n))
    set('vfork', () => BigInt.asUintN(64, -1n))
    set('execve', () => BigInt.asUintN(64, -1n))
    set('execvp', () => BigInt.asUintN(64, -1n))
    set('execlp', () => BigInt.asUintN(64, -1n))
    set('waitpid', () => BigInt.asUintN(64, -1n))

    // Network stubs (offline sandbox)
    for (const netFn of ['socket', 'connect', 'bind', 'listen', 'accept4', 'send', 'sendto', 'recv', 'recvfrom',
      'setsockopt', 'getsockopt', 'getsockname', 'getpeername', 'shutdown', 'getaddrinfo', 'getifaddrs']) {
      set(netFn, () => { rt.#setErrno(101 /* ENETUNREACH */); return BigInt.asUintN(64, -1n) })
    }
    set('freeaddrinfo', () => 0n)
    set('freeifaddrs', () => 0n)
    set('inet_pton', () => 0n)
    set('inet_ntop', () => 0n)
  }

  #invokeHostSymbol(symAddr) {
    this.totalSyscalls++
    const name = this.addrToSymbol.get(symAddr)
    const fn = name ? this.handlers.get(name) : null
    const dv = this.#dv(), sp = this.jit.statePtr
    const lr = dv.getBigUint64(sp + OFF_X + 30 * 8, true)
    if (!fn) {
      if (name && !this.missingSymbols.has(name)) {
        this.missingSymbols.add(name)
        this.onLog(`[web-sim] stubbed native symbol: ${name}`)
      }
      dv.setBigUint64(sp + OFF_X, 0n, true)
      dv.setBigUint64(sp + OFF_PC, lr, true)
      return
    }
    const a0 = dv.getBigUint64(sp + OFF_X + 0, true)
    const a1 = dv.getBigUint64(sp + OFF_X + 8, true)
    const a2 = dv.getBigUint64(sp + OFF_X + 16, true)
    const a3 = dv.getBigUint64(sp + OFF_X + 24, true)
    const a4 = dv.getBigUint64(sp + OFF_X + 32, true)
    const a5 = dv.getBigUint64(sp + OFF_X + 40, true)
    const a6 = dv.getBigUint64(sp + OFF_X + 48, true)
    const a7 = dv.getBigUint64(sp + OFF_X + 56, true)
    const guestSp = Number(dv.getBigUint64(sp + OFF_SP, true))
    const fargs = [
      dv.getFloat32(sp + OFF_V + 0, true), dv.getFloat32(sp + OFF_V + 16, true),
      dv.getFloat32(sp + OFF_V + 32, true), dv.getFloat32(sp + OFF_V + 48, true),
      dv.getFloat32(sp + OFF_V + 64, true), dv.getFloat32(sp + OFF_V + 80, true),
      dv.getFloat32(sp + OFF_V + 96, true), dv.getFloat32(sp + OFF_V + 112, true),
    ]
    // For printf/fmodf that pass f64 in D0..D7, provide f64 when requested
    if (name === 'SDL_Log' || name === 'SDL_snprintf' || name === 'snprintf' || name === 'asprintf' || name === 'fprintf' || name === 'dprintf') {
      for (let i = 0; i < 8; i++) fargs[i] = dv.getFloat64(sp + OFF_V + i * 16, true)
    }
    const stackArgs = (idx) => this.readU64(guestSp + idx * 8)

    const prevLr = lr
    const ret = fn(a0, a1, a2, a3, a4, a5, a6, a7, fargs, stackArgs)
    // Refresh dv in case memory grew during host call
    const dv2 = this.#dv()
    dv2.setBigUint64(sp + OFF_X, BigInt.asUintN(64, ret ?? 0n), true)
    // Note: _longjmp overwrites X30 (LR) in stateBuf to jump back to _setjmp return site
    const nextPc = (name === '_longjmp' || name === 'siglongjmp')
      ? dv2.getBigUint64(sp + OFF_X + 30 * 8, true)
      : prevLr
    dv2.setBigUint64(sp + OFF_PC, nextPc, true)
  }

  #codeBounds(pc) {
    for (const [lo, hi] of this.elf.execRanges) {
      if (pc >= lo && pc < hi) return [lo, hi]
    }
    return null
  }

  // Emulate ARM64 instructions that Unicorn 1.x TCI aborts on (e.g. SHRN/RSHRN, PAC/BTI/DMB)
  #emulateFallbackInJs(pc, word) {
    const dv = this.#dv(), u8 = this.#u8(), sp = this.jit.statePtr
    // HINT / NOP / PACIASP / AUTIASP / BTI / YIELD / WFE / WFI / SEV
    if ((word & 0xfffff01f) === 0xd503201f) {
      dv.setBigUint64(sp + OFF_PC, pc + 4n, true)
      return true
    }
    // DMB / DSB / ISB / CLREX
    if ((word & 0xfffff01f) === 0xd503301f) {
      dv.setBigUint64(sp + OFF_PC, pc + 4n, true)
      return true
    }
    // SHRN / SHRN2 / RSHRN / RSHRN2: 0 Q 0 011110 immh(4) immb(3) 1000 R 1 Rn Rd
    if ((word & 0xbf80f400) === 0x0f008400) {
      const immh = (word >>> 19) & 0xf
      if (immh !== 0 && (immh & 8) === 0) {
        const Q = (word >>> 30) & 1
        const round = (word >>> 12) & 1
        const immb = (word >>> 16) & 0x7
        const rn = (word >>> 5) & 31
        const rd = word & 31
        const imm = (immh << 3) | immb
        const srcOff = sp + OFF_V + rn * 16
        const dstOff = sp + OFF_V + rd * 16
        const tmp = new Uint8Array(8)
        const tdv = new DataView(tmp.buffer)
        if (immh === 1) {
          const shift = 16 - imm
          const add = round ? (1 << (shift - 1)) : 0
          for (let i = 0; i < 8; i++) {
            const v = dv.getUint16(srcOff + i * 2, true)
            tmp[i] = ((v + add) >>> shift) & 0xff
          }
        } else if ((immh & 6) === 2) {
          const shift = 32 - imm
          const add = round ? (1 << (shift - 1)) : 0
          for (let i = 0; i < 4; i++) {
            const v = dv.getUint32(srcOff + i * 4, true)
            tdv.setUint16(i * 2, ((v + add) >>> shift) & 0xffff, true)
          }
        } else if ((immh & 4) === 4) {
          const shift = 64 - imm
          const add = round ? (1n << BigInt(shift - 1)) : 0n
          for (let i = 0; i < 2; i++) {
            const v = dv.getBigUint64(srcOff + i * 8, true)
            tdv.setUint32(i * 4, Number(((v + add) >> BigInt(shift)) & 0xffffffffn), true)
          }
        }
        if (Q) {
          u8.set(tmp, dstOff + 8)
        } else {
          u8.set(tmp, dstOff)
          u8.fill(0, dstOff + 8, dstOff + 16)
        }
        dv.setBigUint64(sp + OFF_PC, pc + 4n, true)
        return true
      }
    }
    // Advanced SIMD across lanes: 0 Q U 01110 size(2) 11000 opcode(5) 10 Rn Rd
    // Covers ADDV (011011), SADDLV/UADDLV (000011), SMAXV/UMAXV (001010), SMINV/UMINV (011010)
    if ((word & 0x9f3e0c00) === 0x0e300800) {
      const Q = (word >>> 30) & 1
      const U = (word >>> 29) & 1
      const size = (word >>> 22) & 3
      const op = (word >>> 12) & 0x1f
      const rn = (word >>> 5) & 31
      const rd = word & 31
      const srcOff = sp + OFF_V + rn * 16
      const dstOff = sp + OFF_V + rd * 16
      const totalBytes = Q ? 16 : 8
      if (op === 0x1b && U === 0 && size <= 2) {
        // ADDV
        u8.fill(0, dstOff, dstOff + 16)
        if (size === 0) {
          let sum = 0
          for (let i = 0; i < totalBytes; i++) sum = (sum + u8[srcOff + i]) & 0xff
          u8[dstOff] = sum
        } else if (size === 1) {
          let sum = 0
          for (let i = 0; i < totalBytes / 2; i++) sum = (sum + dv.getUint16(srcOff + i * 2, true)) & 0xffff
          dv.setUint16(dstOff, sum, true)
        } else {
          let sum = 0
          for (let i = 0; i < totalBytes / 4; i++) sum = (sum + dv.getUint32(srcOff + i * 4, true)) >>> 0
          dv.setUint32(dstOff, sum, true)
        }
        dv.setBigUint64(sp + OFF_PC, pc + 4n, true)
        return true
      }
      if (op === 0x03 && size <= 2) {
        // SADDLV (U=0) / UADDLV (U=1)
        u8.fill(0, dstOff, dstOff + 16)
        if (size === 0) {
          let sum = 0
          for (let i = 0; i < totalBytes; i++) sum += U ? u8[srcOff + i] : dv.getInt8(srcOff + i)
          dv.setUint16(dstOff, sum & 0xffff, true)
        } else if (size === 1) {
          let sum = 0
          for (let i = 0; i < totalBytes / 2; i++) sum += U ? dv.getUint16(srcOff + i * 2, true) : dv.getInt16(srcOff + i * 2, true)
          dv.setUint32(dstOff, sum >>> 0, true)
        } else {
          let sum = 0n
          for (let i = 0; i < totalBytes / 4; i++) sum += BigInt(U ? dv.getUint32(srcOff + i * 4, true) : dv.getInt32(srcOff + i * 4, true))
          dv.setBigUint64(dstOff, BigInt.asUintN(64, sum), true)
        }
        dv.setBigUint64(sp + OFF_PC, pc + 4n, true)
        return true
      }
      if ((op === 0x0a || op === 0x1a) && size <= 2) {
        // SMAXV/UMAXV (0x0a), SMINV/UMINV (0x1a)
        const isMin = op === 0x1a
        u8.fill(0, dstOff, dstOff + 16)
        const count = totalBytes >>> size
        const readLane = (i) => size === 0 ? (U ? u8[srcOff + i] : dv.getInt8(srcOff + i))
          : size === 1 ? (U ? dv.getUint16(srcOff + i * 2, true) : dv.getInt16(srcOff + i * 2, true))
          : (U ? dv.getUint32(srcOff + i * 4, true) : dv.getInt32(srcOff + i * 4, true))
        let best = readLane(0)
        for (let i = 1; i < count; i++) {
          const v = readLane(i)
          if (isMin ? v < best : v > best) best = v
        }
        if (size === 0) u8[dstOff] = best & 0xff
        else if (size === 1) dv.setUint16(dstOff, best & 0xffff, true)
        else dv.setUint32(dstOff, best >>> 0, true)
        dv.setBigUint64(sp + OFF_PC, pc + 4n, true)
        return true
      }
    }
    // Advanced SIMD REV64 (U=0, op=00000), REV32 (U=1, op=00000), REV16 (U=0, op=00001):
    // 0 Q U 01110 size(2) 10000 0000 op0 10 Rn Rd
    if ((word & 0x9f3fec00) === 0x0e200800) {
      const Q = (word >>> 30) & 1
      const U = (word >>> 29) & 1
      const size = (word >>> 22) & 3
      const op0 = (word >>> 12) & 1
      const rn = (word >>> 5) & 31
      const rd = word & 31
      const containerBytes = (!U && !op0) ? 8 : (U && !op0) ? 4 : (!U && op0) ? 2 : 0
      const elemBytes = 1 << size
      if (containerBytes > elemBytes) {
        const srcOff = sp + OFF_V + rn * 16
        const dstOff = sp + OFF_V + rd * 16
        const total = Q ? 16 : 8
        const tmp = new Uint8Array(16)
        for (let c = 0; c < total; c += containerBytes) {
          for (let e = 0; e < containerBytes; e += elemBytes) {
            const dstE = containerBytes - elemBytes - e
            for (let b = 0; b < elemBytes; b++) {
              tmp[c + dstE + b] = u8[srcOff + c + e + b]
            }
          }
        }
        u8.set(tmp, dstOff)
        dv.setBigUint64(sp + OFF_PC, pc + 4n, true)
        return true
      }
    }
    // Scalar fixed-point SCVTF / UCVTF: sf 0 0 11110 ftype(2) 0 0001 U 0 scale(6) Rn Rd
    // (0x1e020000 / 0x1e030000 etc., mask 0x7f3e0000 === 0x1e020000)
    if ((word & 0x7f3e0000) === 0x1e020000) {
      const sf = (word >>> 31) & 1
      const ftype = (word >>> 22) & 3
      const U = (word >>> 16) & 1
      const scale = (word >>> 10) & 0x3f
      const rn = (word >>> 5) & 31
      const rd = word & 31
      if (ftype === 0 || ftype === 1) {
        const fbits = 64 - scale
        const raw = rn === 31 ? 0n : dv.getBigUint64(sp + OFF_X + rn * 8, true)
        let num
        if (sf) num = Number(U ? BigInt.asUintN(64, raw) : BigInt.asIntN(64, raw))
        else num = U ? Number(raw & 0xffffffffn) : Number(BigInt.asIntN(32, raw))
        const val = num / Math.pow(2, fbits)
        const dstOff = sp + OFF_V + rd * 16
        u8.fill(0, dstOff, dstOff + 16)
        if (ftype === 0) dv.setFloat32(dstOff, val, true)
        else dv.setFloat64(dstOff, val, true)
        dv.setBigUint64(sp + OFF_PC, pc + 4n, true)
        return true
      }
    }
    // Advanced SIMD 3-same float FADD (U=0,op=11010), FSUB (U=0,op=11010,sz=1), FMUL (U=1,op=11011), FDIV (U=1,op=11111)
    // 0 Q U 01110 op_sz(2) 1 Rm(5) opcode(5) 1 Rn Rd
    if ((word & 0x9f200400) === 0x0e200400) {
      const Q = (word >>> 30) & 1
      const U = (word >>> 29) & 1
      const sz = (word >>> 22) & 1
      const subBit = (word >>> 23) & 1
      const rm = (word >>> 16) & 31
      const op = (word >>> 11) & 0x1f
      const rn = (word >>> 5) & 31
      const rd = word & 31
      const isFadd = U === 0 && subBit === 0 && op === 0x1a
      const isFsub = U === 0 && subBit === 1 && op === 0x1a
      const isFmul = U === 1 && subBit === 0 && op === 0x1b
      const isFdiv = U === 1 && subBit === 0 && op === 0x1f
      if (isFadd || isFsub || isFmul || isFdiv) {
        const isF64 = sz === 1
        if (!isF64 || Q === 1) {
          const lanes = isF64 ? 2 : (Q ? 4 : 2)
          const step = isF64 ? 8 : 4
          const srcA = sp + OFF_V + rn * 16
          const srcB = sp + OFF_V + rm * 16
          const dstOff = sp + OFF_V + rd * 16
          const tmp = new Uint8Array(16)
          const tdv = new DataView(tmp.buffer)
          for (let i = 0; i < lanes; i++) {
            const a = isF64 ? dv.getFloat64(srcA + i * 8, true) : dv.getFloat32(srcA + i * 4, true)
            const b = isF64 ? dv.getFloat64(srcB + i * 8, true) : dv.getFloat32(srcB + i * 4, true)
            const r = isFadd ? a + b : isFsub ? a - b : isFmul ? a * b : a / b
            if (isF64) tdv.setFloat64(i * 8, r, true)
            else tdv.setFloat32(i * 4, r, true)
          }
          u8.set(tmp, dstOff)
          dv.setBigUint64(sp + OFF_PC, pc + 4n, true)
          return true
        }
      }
    }
    // Advanced SIMD 2-reg misc SCVTF (U=0) / UCVTF (U=1): 0 Q U 01110 0 sz 10000 11101 10 Rn Rd
    if ((word & 0x9fbffc00) === 0x0e21d800) {
      const Q = (word >>> 30) & 1
      const U = (word >>> 29) & 1
      const sz = (word >>> 22) & 1
      const rn = (word >>> 5) & 31
      const rd = word & 31
      const isF64 = sz === 1
      if (!isF64 || Q === 1) {
        const lanes = isF64 ? 2 : (Q ? 4 : 2)
        const srcOff = sp + OFF_V + rn * 16
        const dstOff = sp + OFF_V + rd * 16
        const tmp = new Uint8Array(16)
        const tdv = new DataView(tmp.buffer)
        for (let i = 0; i < lanes; i++) {
          if (isF64) {
            const v = U ? Number(dv.getBigUint64(srcOff + i * 8, true)) : Number(dv.getBigInt64(srcOff + i * 8, true))
            tdv.setFloat64(i * 8, v, true)
          } else {
            const v = U ? dv.getUint32(srcOff + i * 4, true) : dv.getInt32(srcOff + i * 4, true)
            tdv.setFloat32(i * 4, v, true)
          }
        }
        u8.set(tmp, dstOff)
        dv.setBigUint64(sp + OFF_PC, pc + 4n, true)
        return true
      }
    }
    // Advanced SIMD indexed FMUL: 0 Q 0 01111 1 sz L M Rm(4) 1001 H 0 Rn Rd
    if ((word & 0xbf80f400) === 0x0f809000) {
      const Q = (word >>> 30) & 1
      const sz = (word >>> 22) & 1
      const L = (word >>> 21) & 1
      const M = (word >>> 20) & 1
      const rm = ((word >>> 16) & 0xf) | (M << 4)
      const H = (word >>> 11) & 1
      const rn = (word >>> 5) & 31
      const rd = word & 31
      if (sz === 0) {
        const idx = (H << 1) | L
        const lanes = Q ? 4 : 2
        const srcA = sp + OFF_V + rn * 16
        const scalar = dv.getFloat32(sp + OFF_V + rm * 16 + idx * 4, true)
        const dstOff = sp + OFF_V + rd * 16
        const tmp = new Uint8Array(16)
        const tdv = new DataView(tmp.buffer)
        for (let i = 0; i < lanes; i++) tdv.setFloat32(i * 4, dv.getFloat32(srcA + i * 4, true) * scalar, true)
        u8.set(tmp, dstOff)
        dv.setBigUint64(sp + OFF_PC, pc + 4n, true)
        return true
      }
    }
    // Scalar FADDP sD, vN.2s / dD, vN.2d: 0111 1110 0 sz 11000 01101 10 Rn Rd
    if ((word & 0xffbffc00) === 0x7e30d800) {
      const sz = (word >>> 22) & 1
      const rn = (word >>> 5) & 31
      const rd = word & 31
      const srcOff = sp + OFF_V + rn * 16
      const dstOff = sp + OFF_V + rd * 16
      if (sz === 0) {
        const r = dv.getFloat32(srcOff, true) + dv.getFloat32(srcOff + 4, true)
        u8.fill(0, dstOff, dstOff + 16)
        dv.setFloat32(dstOff, r, true)
      } else {
        const r = dv.getFloat64(srcOff, true) + dv.getFloat64(srcOff + 8, true)
        u8.fill(0, dstOff, dstOff + 16)
        dv.setFloat64(dstOff, r, true)
      }
      dv.setBigUint64(sp + OFF_PC, pc + 4n, true)
      return true
    }
    // Scalar FABD sD, sN, sM / dD, dN, dM: 0111 1110 1 sz 1 Rm 110101 Rn Rd
    if ((word & 0xffa0fc00) === 0x7ea0d400) {
      const sz = (word >>> 22) & 1
      const rm = (word >>> 16) & 31
      const rn = (word >>> 5) & 31
      const rd = word & 31
      const srcA = sp + OFF_V + rn * 16
      const srcB = sp + OFF_V + rm * 16
      const dstOff = sp + OFF_V + rd * 16
      if (sz === 0) {
        const r = Math.abs(dv.getFloat32(srcA, true) - dv.getFloat32(srcB, true))
        u8.fill(0, dstOff, dstOff + 16)
        dv.setFloat32(dstOff, r, true)
      } else {
        const r = Math.abs(dv.getFloat64(srcA, true) - dv.getFloat64(srcB, true))
        u8.fill(0, dstOff, dstOff + 16)
        dv.setFloat64(dstOff, r, true)
      }
      dv.setBigUint64(sp + OFF_PC, pc + 4n, true)
      return true
    }
    // Vector FCMGT (U=1,sub=1,op=11100) / FCMGE (U=1,sub=0,op=11100) / FCMEQ (U=0,sub=0,op=11100)
    if ((word & 0x9f20fc00) === 0x0e20e400) {
      const Q = (word >>> 30) & 1
      const U = (word >>> 29) & 1
      const subBit = (word >>> 23) & 1
      const sz = (word >>> 22) & 1
      const rm = (word >>> 16) & 31
      const rn = (word >>> 5) & 31
      const rd = word & 31
      if ((U === 1 || subBit === 0) && (!sz || Q === 1)) {
        const lanes = sz ? 2 : (Q ? 4 : 2)
        const srcA = sp + OFF_V + rn * 16
        const srcB = sp + OFF_V + rm * 16
        const dstOff = sp + OFF_V + rd * 16
        const tmp = new Uint8Array(16)
        const tdv = new DataView(tmp.buffer)
        for (let i = 0; i < lanes; i++) {
          const a = sz ? dv.getFloat64(srcA + i * 8, true) : dv.getFloat32(srcA + i * 4, true)
          const b = sz ? dv.getFloat64(srcB + i * 8, true) : dv.getFloat32(srcB + i * 4, true)
          const hit = U === 0 ? (a === b) : (subBit ? (a > b) : (a >= b))
          if (sz) tdv.setBigUint64(i * 8, hit ? 0xffffffffffffffffn : 0n, true)
          else tdv.setUint32(i * 4, hit ? 0xffffffff : 0, true)
        }
        u8.set(tmp, dstOff)
        dv.setBigUint64(sp + OFF_PC, pc + 4n, true)
        return true
      }
    }
    // Vector integer MUL: 0 Q 0 01110 size(2) 1 Rm 100111 Rn Rd
    if ((word & 0xbf20fc00) === 0x0e209c00) {
      const Q = (word >>> 30) & 1
      const size = (word >>> 22) & 3
      const rm = (word >>> 16) & 31
      const rn = (word >>> 5) & 31
      const rd = word & 31
      if (size <= 2) {
        const total = Q ? 16 : 8
        const srcA = sp + OFF_V + rn * 16
        const srcB = sp + OFF_V + rm * 16
        const dstOff = sp + OFF_V + rd * 16
        const tmp = new Uint8Array(16)
        const tdv = new DataView(tmp.buffer)
        if (size === 0) for (let i = 0; i < total; i++) tmp[i] = (u8[srcA + i] * u8[srcB + i]) & 0xff
        else if (size === 1) for (let i = 0; i < total / 2; i++) tdv.setUint16(i * 2, (dv.getUint16(srcA + i * 2, true) * dv.getUint16(srcB + i * 2, true)) & 0xffff, true)
        else for (let i = 0; i < total / 4; i++) tdv.setUint32(i * 4, Math.imul(dv.getInt32(srcA + i * 4, true), dv.getInt32(srcB + i * 4, true)) >>> 0, true)
        u8.set(tmp, dstOff)
        dv.setBigUint64(sp + OFF_PC, pc + 4n, true)
        return true
      }
    }
    return false
  }

  #stepLoop(stopPc, maxInsns, { stopOnSwap = false } = {}) {
    const jit = this.jit, uc = this.uc
    const dv = () => this.#dv()
    const sp = jit.statePtr
    let executed = 0
    let quantum = 0

    while (executed < maxInsns && !this.mainDone && !this.sdl.quitRequested) {
      if (stopOnSwap && this.sdl.yieldForSwap) {
        this.sdl.yieldForSwap = false
        return 'swap'
      }
      const pc = dv().getBigUint64(sp + OFF_PC, true)
      if (pc === stopPc) return 'return'
      if (pc === BigInt(FIBER_EXIT_PC)) {
        const ret = dv().getBigUint64(sp + OFF_X, true)
        this.currentFiber.retVal = ret
        this.currentFiber.state = 'done'
        // Wake any joining fiber
        for (const f of this.fibers.values()) {
          if (f.state === 'joining' && f.joinTarget === this.currentFiber.id) {
            f.state = 'runnable'
            f.joinTarget = null
            this.fiberRunQueue.push(f)
          }
        }
        this.fiberYieldRequested = true
        this.#switchFiberIfNeeded()
        continue
      }
      const pcNum = Number(pc)
      if (pcNum >= DYLD_BASE && pcNum < DYLD_BASE + DYLD_SIZE) {
        this.#invokeHostSymbol(pc)
        this.#switchFiberIfNeeded()
        continue
      }
      // Run JIT burst
      const slice = Math.min(200000, maxInsns - executed)
      let exit = jit.runBurstFast(pc, stopPc, BigInt(RETURN_PC), slice)
      executed += jit.lastExecuted
      this.totalInstructions += jit.lastExecuted
      quantum += jit.lastExecuted
      if (exit === EXIT_UNCOMPILED) {
        const nextPc = jit.lastNextPc
        const nextNum = Number(nextPc)
        if (nextNum >= DYLD_BASE && nextNum < DYLD_BASE + DYLD_SIZE) {
          this.#invokeHostSymbol(nextPc)
          this.#switchFiberIfNeeded()
          continue
        }
        const bounds = this.#codeBounds(nextNum)
        if (bounds && jit.ensureCompiled(nextNum, this.readCodeU32, bounds[0], bounds[1], false)) {
          continue
        }
        exit = EXIT_BAILOUT
      }
      if (exit === EXIT_SYMBOL) {
        const symPc = dv().getBigUint64(sp + OFF_PC, true)
        this.#invokeHostSymbol(symPc)
        this.#switchFiberIfNeeded()
      } else if (exit === EXIT_STOP) {
        const curPc = dv().getBigUint64(sp + OFF_PC, true)
        if (curPc === stopPc) return 'return'
      } else if (exit === EXIT_BAILOUT) {
        const curPc = dv().getBigUint64(sp + OFF_PC, true)
        const word = this.readCodeU32(Number(curPc))
        if (this.#emulateFallbackInJs(curPc, word)) {
          executed++
          this.totalInstructions++
          continue
        }
        this.#syncToUnicorn()
        this.fault = null
        const st = uc._uc_emu_start(this.handle, curPc, curPc + 4n, 0n, 1)
        this.#syncFromUnicorn()
        executed++
        this.totalInstructions++
        if (st) {
          const faultPc = dv().getBigUint64(sp + OFF_PC, true)
          if (Number(faultPc) >= DYLD_BASE && Number(faultPc) < DYLD_BASE + DYLD_SIZE) continue
          throw new Error(`ARM64 fault (${st}) at PC=0x${curPc.toString(16)} ${this.fault ? JSON.stringify(this.fault) : ''}`)
        }
      } else if (exit === EXIT_BUDGET) {
        if (quantum >= 500000 && this.fiberRunQueue.length > 0) {
          quantum = 0
          this.fiberYieldRequested = true
          this.#switchFiberIfNeeded()
        }
      }
    }
    return this.mainDone ? 'exit' : 'budget'
  }

  // Synchronous nested call into a guest function (for init_array, pthread_once, qsort)
  callGuest(fnPc, a0 = 0n, a1 = 0n, a2 = 0n) {
    const dv = this.#dv(), sp = this.jit.statePtr
    const savedRegs = new BigUint64Array(31)
    for (let i = 0; i < 31; i++) savedRegs[i] = dv.getBigUint64(sp + OFF_X + i * 8, true)
    const savedSp = dv.getBigUint64(sp + OFF_SP, true)
    const savedPc = dv.getBigUint64(sp + OFF_PC, true)
    const savedNzcv = dv.getUint32(sp + OFF_NZCV, true)
    const savedV = this.#u8().slice(sp + OFF_V, sp + OFF_V + 512)

    dv.setBigUint64(sp + OFF_X + 0, BigInt(a0), true)
    dv.setBigUint64(sp + OFF_X + 8, BigInt(a1), true)
    dv.setBigUint64(sp + OFF_X + 16, BigInt(a2), true)
    dv.setBigUint64(sp + OFF_X + 30 * 8, BigInt(RETURN_PC), true)
    dv.setBigUint64(sp + OFF_PC, BigInt(fnPc), true)

    const res = this.#stepLoop(BigInt(RETURN_PC), 20_000_000)
    const ret = this.#dv().getBigUint64(sp + OFF_X, true)

    const dv2 = this.#dv()
    for (let i = 0; i < 31; i++) dv2.setBigUint64(sp + OFF_X + i * 8, savedRegs[i], true)
    dv2.setBigUint64(sp + OFF_SP, savedSp, true)
    dv2.setBigUint64(sp + OFF_PC, savedPc, true)
    dv2.setUint32(sp + OFF_NZCV, savedNzcv, true)
    this.#u8().set(savedV, sp + OFF_V)
    if (res !== 'return') throw new Error(`Nested guest call 0x${BigInt(fnPc).toString(16)} ended with ${res}`)
    return ret
  }

  // Run .init_array constructors and prepare SDL_main(argc, argv)
  initialize() {
    if (this.initialized) return
    this.initialized = true
    for (const fn of this.relocInfo.initArray) {
      this.callGuest(fn)
    }
    const sdlMain = this.elf.exports.get('SDL_main')
    if (!sdlMain) throw new Error('libmain.so does not export SDL_main')
    const argv0 = this.allocCString('bloodcraft')
    const argv = this.malloc(16)
    this.writeU64(argv, BigInt(argv0))
    this.writeU64(argv + 8, 0n)

    const dv = this.#dv(), sp = this.jit.statePtr
    dv.setBigUint64(sp + OFF_X + 0, 1n, true) // argc = 1
    dv.setBigUint64(sp + OFF_X + 8, BigInt(argv), true) // argv
    dv.setBigUint64(sp + OFF_X + 30 * 8, BigInt(RETURN_PC), true)
    dv.setBigUint64(sp + OFF_PC, sdlMain, true)
    this.mainStarted = true
  }

  // Advance execution until the next SDL_GL_SwapWindow (or instruction budget)
  stepFrame(maxInsns = 50_000_000) {
    if (!this.initialized) this.initialize()
    if (this.mainDone || this.sdl.quitRequested) return 'exit'
    const res = this.#stepLoop(BigInt(RETURN_PC), maxInsns, { stopOnSwap: true })
    if (res === 'return') {
      this.mainDone = true
      this.exitCode = Number(BigInt.asIntN(32, this.#dv().getBigUint64(this.jit.statePtr + OFF_X, true)))
    }
    return res
  }

  close() {
    try { this.jit?.close?.() } catch {}
    try { if (this.jitSyncBuf) this.uc._free(this.jitSyncBuf) } catch {}
    try { if (this.faultHook) this.cpu.hook_del(this.faultHook) } catch {}
    try { this.cpu?.close?.() } catch {}
    for (const p of this.mappedPtrs) { try { this.uc._free(p) } catch {} }
    this.mappedPtrs.length = 0
  }
}
