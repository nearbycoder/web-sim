// Dynamic ARM64-to-WebAssembly JIT compiler operating directly on Unicorn's
// shared linear WebAssembly.Memory (zero-copy). Pure Wasm binary emission.

const DYLD_BASE = 0x180000000n
const DYLD_SIZE = 0x800000n
const HEAP_BASE = 0x200000000n
const STACK_BASE = 0x300000000n
const STACK_SIZE = 0x800000n
const S_CODE_BASE = 0x190000000n
const S_DATA_BASE = 0x190020000n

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
export const OFF_STRADDLE = 960       // 32-byte staging buffer for 1 MiB chunk-straddling loads/stores (960..991)

// Exit codes returned by run_loop / compiled regions
export const EXIT_DISPATCH = 0   // continue Wasm dispatch at state.PC
export const EXIT_STOP = 1       // PC == returnPc or PC == stopPc
export const EXIT_SYMBOL = 2     // PC is a dyld symbol trap
export const EXIT_UNCOMPILED = 3 // PC not found in hash table
export const EXIT_BUDGET = 4     // instruction budget slice reached 0
export const EXIT_BAILOUT = 5    // unsupported instruction or slow-path memory fault

const HASH_BITS = 17
const HASH_SLOTS = 1 << HASH_BITS // 131072 slots (2-way probed via slot & ~1 and slot | 1)
const HASH_MASK = HASH_SLOTS - 1
const HASH_BYTES = HASH_SLOTS * 16
const MAX_REGION_BLOCKS = 64
const MAX_REGION_INSNS = 320
const MAX_REGION_SPAN = 8192
const MAX_LEAF_INLINE = 4
const INITIAL_TABLE_SIZE = 4096
const MAX_TABLE_SIZE = 65536

// Terminator codes (no string allocations!)
const TERM_NONE = 0, TERM_B = 1, TERM_BL = 2, TERM_COND = 3, TERM_BR = 4, TERM_BLR = 5, TERM_FALL = 6, TERM_BAIL = 7

// Wasm type constants
const I32 = 0x7f, I64 = 0x7e, F32 = 0x7d, F64 = 0x7c, VOID = 0x40

// Wasm opcodes
const OP = {
  UNREACHABLE: 0x00, NOP: 0x01, BLOCK: 0x02, LOOP: 0x03, IF: 0x04, ELSE: 0x05,
  END: 0x0b, BR: 0x0c, BR_IF: 0x0d, BR_TABLE: 0x0e, RETURN: 0x0f,
  CALL: 0x10, CALL_INDIRECT: 0x11, DROP: 0x1a, SELECT: 0x1b,
  LOCAL_GET: 0x20, LOCAL_SET: 0x21, LOCAL_TEE: 0x22,
  I32_LOAD: 0x28, I64_LOAD: 0x29, F32_LOAD: 0x2a, F64_LOAD: 0x2b,
  I32_LOAD8_S: 0x2c, I32_LOAD8_U: 0x2d, I32_LOAD16_S: 0x2e, I32_LOAD16_U: 0x2f,
  I64_LOAD8_S: 0x30, I64_LOAD8_U: 0x31, I64_LOAD16_S: 0x32, I64_LOAD16_U: 0x33,
  I64_LOAD32_S: 0x34, I64_LOAD32_U: 0x35,
  I32_STORE: 0x36, I64_STORE: 0x37, F32_STORE: 0x38, F64_STORE: 0x39,
  I32_STORE8: 0x3a, I32_STORE16: 0x3b, I64_STORE8: 0x3c, I64_STORE16: 0x3d, I64_STORE32: 0x3e,
  I32_CONST: 0x41, I64_CONST: 0x42, F32_CONST: 0x43, F64_CONST: 0x44,
  I32_EQZ: 0x45, I32_EQ: 0x46, I32_NE: 0x47, I32_LT_S: 0x48, I32_LT_U: 0x49,
  I32_GT_S: 0x4a, I32_GT_U: 0x4b, I32_LE_S: 0x4c, I32_LE_U: 0x4d, I32_GE_S: 0x4e, I32_GE_U: 0x4f,
  I64_EQZ: 0x50, I64_EQ: 0x51, I64_NE: 0x52, I64_LT_S: 0x53, I64_LT_U: 0x54,
  I64_GT_S: 0x55, I64_GT_U: 0x56, I64_LE_S: 0x57, I64_LE_U: 0x58, I64_GE_S: 0x59, I64_GE_U: 0x5a,
  F32_EQ: 0x5b, F32_NE: 0x5c, F32_LT: 0x5d, F32_GT: 0x5e, F32_LE: 0x5f, F32_GE: 0x60,
  F64_EQ: 0x61, F64_NE: 0x62, F64_LT: 0x63, F64_GT: 0x64, F64_LE: 0x65, F64_GE: 0x66,
  I32_CLZ: 0x67, I32_CTZ: 0x68, I32_ADD: 0x6a, I32_SUB: 0x6b, I32_MUL: 0x6c,
  I32_DIV_S: 0x6d, I32_DIV_U: 0x6e, I32_AND: 0x71, I32_OR: 0x72, I32_XOR: 0x73,
  I32_SHL: 0x74, I32_SHR_S: 0x75, I32_SHR_U: 0x76, I32_ROTL: 0x77, I32_ROTR: 0x78,
  I64_CLZ: 0x79, I64_CTZ: 0x7a, I64_ADD: 0x7c, I64_SUB: 0x7d, I64_MUL: 0x7e,
  I64_DIV_S: 0x7f, I64_DIV_U: 0x80, I64_AND: 0x83, I64_OR: 0x84, I64_XOR: 0x85,
  I64_SHL: 0x86, I64_SHR_S: 0x87, I64_SHR_U: 0x88, I64_ROTL: 0x89, I64_ROTR: 0x8a,
  F32_ABS: 0x8b, F32_NEG: 0x8c, F32_CEIL: 0x8d, F32_FLOOR: 0x8e, F32_TRUNC: 0x8f,
  F32_NEAREST: 0x90, F32_SQRT: 0x91, F32_ADD: 0x92, F32_SUB: 0x93, F32_MUL: 0x94,
  F32_DIV: 0x95, F32_MIN: 0x96, F32_MAX: 0x97, F32_COPYSIGN: 0x98,
  F64_ABS: 0x99, F64_NEG: 0x9a, F64_CEIL: 0x9b, F64_FLOOR: 0x9c, F64_TRUNC: 0x9d,
  F64_NEAREST: 0x9e, F64_SQRT: 0x9f, F64_ADD: 0xa0, F64_SUB: 0xa1, F64_MUL: 0xa2,
  F64_DIV: 0xa3, F64_MIN: 0xa4, F64_MAX: 0xa5, F64_COPYSIGN: 0xa6,
  I32_WRAP_I64: 0xa7, I64_EXTEND_I32_S: 0xac, I64_EXTEND_I32_U: 0xad,
  F32_CONVERT_I32_S: 0xb2, F32_CONVERT_I32_U: 0xb3, F32_CONVERT_I64_S: 0xb4, F32_CONVERT_I64_U: 0xb5,
  F32_DEMOTE_F64: 0xb6,
  F64_CONVERT_I32_S: 0xb7, F64_CONVERT_I32_U: 0xb8, F64_CONVERT_I64_S: 0xb9, F64_CONVERT_I64_U: 0xba,
  F64_PROMOTE_F32: 0xbb,
  I32_REINTERPRET_F32: 0xbc, I64_REINTERPRET_F64: 0xbd, F32_REINTERPRET_I32: 0xbe, F64_REINTERPRET_I64: 0xbf,
  I32_EXTEND8_S: 0xc0, I32_EXTEND16_S: 0xc1,
  I64_EXTEND8_S: 0xc2, I64_EXTEND16_S: 0xc3, I64_EXTEND32_S: 0xc4,
  PREFIX_FC: 0xfc,
}

// Constant byte slices hoisted to module scope (zero per-instruction allocations)
const F64_HALF = new Uint8Array(new Float64Array([0.5]).buffer)
const F64_ONE = new Uint8Array(new Float64Array([1.0]).buffer)
const F64_ZERO = new Uint8Array(8)
const F32_HALF = new Uint8Array(new Float32Array([0.5]).buffer)
const F32_ONE = new Uint8Array(new Float32Array([1.0]).buffer)
const F32_ZERO = new Uint8Array(4)
const FP1_OPS_D = [0, OP.F64_ABS, OP.F64_NEG, OP.F64_SQRT, 0, 0, 0, 0, OP.F64_NEAREST, OP.F64_CEIL, OP.F64_FLOOR, OP.F64_TRUNC, 0, 0, OP.F64_NEAREST, OP.F64_NEAREST]
const FP1_OPS_S = [0, OP.F32_ABS, OP.F32_NEG, OP.F32_SQRT, 0, 0, 0, 0, OP.F32_NEAREST, OP.F32_CEIL, OP.F32_FLOOR, OP.F32_TRUNC, 0, 0, OP.F32_NEAREST, OP.F32_NEAREST]
const FP2_OPS_D = [OP.F64_MUL, OP.F64_DIV, OP.F64_ADD, OP.F64_SUB, OP.F64_MAX, OP.F64_MIN, OP.F64_MAX, OP.F64_MIN, OP.F64_MUL]
const FP2_OPS_S = [OP.F32_MUL, OP.F32_DIV, OP.F32_ADD, OP.F32_SUB, OP.F32_MAX, OP.F32_MIN, OP.F32_MAX, OP.F32_MIN, OP.F32_MUL]
const RBIT64_MASKS = [0x5555555555555555n, 0x3333333333333333n, 0x0f0f0f0f0f0f0f0fn, 0x00ff00ff00ff00ffn, 0x0000ffff0000ffffn]
const RBIT32_MASKS = [0x55555555, 0x33333333, 0x0f0f0f0f, 0x00ff00ff]
const WASM_HDR = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00])
const TYPES_1 = new Uint8Array([1, 0x60, 2, I32, I32, 1, I32])
const TYPES_2 = new Uint8Array([2, 0x60, 2, I32, I32, 1, I32, 0x60, 3, I32, I64, I32, 1, I32])
// Pre-encoded import sections for 4 combinations of (needsR, needsW):
// 0: mem only; 1: mem + e.r; 2: mem + e.w + e.f; 3: mem + e.r + e.w + e.f
const IMP_SECS = [
  new Uint8Array([1, 1, 0x65, 1, 0x6d, 0x02, 0x00, 1]),
  new Uint8Array([2, 1, 0x65, 1, 0x6d, 0x02, 0x00, 1, 1, 0x65, 1, 0x72, 0x00, 1]),
  new Uint8Array([3, 1, 0x65, 1, 0x6d, 0x02, 0x00, 1, 1, 0x65, 1, 0x77, 0x00, 1, 1, 0x65, 1, 0x66, 0x00, 1]),
  new Uint8Array([4, 1, 0x65, 1, 0x6d, 0x02, 0x00, 1, 1, 0x65, 1, 0x72, 0x00, 1, 1, 0x65, 1, 0x77, 0x00, 1, 1, 0x65, 1, 0x66, 0x00, 1]),
]
const FN_SEC_SINGLE = new Uint8Array([1, 0])
const EXP_SECS = [
  new Uint8Array([1, 1, 0x66, 0x00, 0]),
  new Uint8Array([1, 1, 0x66, 0x00, 1]),
  new Uint8Array([1, 1, 0x66, 0x00, 2]),
  new Uint8Array([1, 1, 0x66, 0x00, 3]),
]

// Fast growable byte buffer for emitting Wasm binary modules
class WasmBuf {
  constructor(cap = 512) {
    this.buf = new Uint8Array(cap)
    this.len = 0
  }
  #grow(need) {
    if (this.len + need <= this.buf.length) return
    let cap = this.buf.length
    while (cap < this.len + need) cap <<= 1
    const next = new Uint8Array(cap)
    next.set(this.buf.subarray(0, this.len))
    this.buf = next
  }
  u8(v) {
    if (this.len >= this.buf.length) this.#grow(1)
    this.buf[this.len++] = v & 0xff
  }
  u2(a, b) {
    if (this.len + 2 > this.buf.length) this.#grow(2)
    const buf = this.buf; buf[this.len++] = a; buf[this.len++] = b
  }
  u3(a, b, c) {
    if (this.len + 3 > this.buf.length) this.#grow(3)
    const buf = this.buf; buf[this.len++] = a; buf[this.len++] = b; buf[this.len++] = c
  }
  u4(a, b, c, d) {
    if (this.len + 4 > this.buf.length) this.#grow(4)
    const buf = this.buf; buf[this.len++] = a; buf[this.len++] = b; buf[this.len++] = c; buf[this.len++] = d
  }
  bytes(arr) {
    const n = arr.length
    if (this.len + n > this.buf.length) this.#grow(n)
    this.buf.set(arr, this.len)
    this.len += n
  }
  uleb(v) {
    v = v >>> 0
    if (v < 0x80) {
      if (this.len >= this.buf.length) this.#grow(1)
      this.buf[this.len++] = v
      return
    }
    this.#grow(5)
    const buf = this.buf
    do {
      let b = v & 0x7f
      v >>>= 7
      if (v) b |= 0x80
      buf[this.len++] = b
    } while (v)
  }
  sleb32(v) {
    v = v | 0
    if (v >= -64 && v <= 63) {
      if (this.len >= this.buf.length) this.#grow(1)
      this.buf[this.len++] = v & 0x7f
      return
    }
    this.#grow(5)
    const buf = this.buf
    for (;;) {
      const b = v & 0x7f
      v >>= 7
      if ((v === 0 && (b & 0x40) === 0) || (v === -1 && (b & 0x40) !== 0)) {
        buf[this.len++] = b
        return
      }
      buf[this.len++] = b | 0x80
    }
  }
  sleb64(v) {
    if (typeof v === 'number') {
      if (v >= -64 && v <= 63) {
        if (this.len >= this.buf.length) this.#grow(1)
        this.buf[this.len++] = v & 0x7f
        return
      }
      this.#grow(10)
      const buf = this.buf
      if (v >= -2147483648 && v <= 2147483647) {
        let x = v | 0
        for (;;) {
          const b = x & 0x7f
          x >>= 7
          if ((x === 0 && (b & 0x40) === 0) || (x === -1 && (b & 0x40) !== 0)) {
            buf[this.len++] = b
            return
          }
          buf[this.len++] = b | 0x80
        }
      }
      if (v >= 0) {
        // Fast bitwise 32-bit hi/lo split for all positive safe integers (ARM64 PCs/addresses)
        let lo = v >>> 0
        let hi = (v / 4294967296) >>> 0
        // 4 full 7-bit chunks from lo (28 bits)
        buf[this.len++] = (lo & 0x7f) | 0x80; lo >>>= 7
        buf[this.len++] = (lo & 0x7f) | 0x80; lo >>>= 7
        buf[this.len++] = (lo & 0x7f) | 0x80; lo >>>= 7
        buf[this.len++] = (lo & 0x7f) | 0x80; lo >>>= 7
        // Remaining 4 bits of lo + hi << 4 (all fit in signed 32-bit since v <= 2^53)
        let rem = lo | (hi << 4)
        hi >>>= 28
        for (;;) {
          const b = rem & 0x7f
          rem = (rem >>> 7) | (hi << 25)
          hi >>>= 7
          if (rem === 0 && hi === 0 && (b & 0x40) === 0) {
            buf[this.len++] = b
            return
          }
          buf[this.len++] = b | 0x80
        }
      }
    }
    this.#grow(10)
    const buf = this.buf
    let bv = BigInt.asIntN(64, BigInt(v))
    for (;;) {
      const b = Number(bv & 0x7fn)
      bv >>= 7n
      if ((bv === 0n && (b & 0x40) === 0) || (bv === -1n && (b & 0x40) !== 0)) {
        buf[this.len++] = b
        return
      }
      buf[this.len++] = b | 0x80
    }
  }
  i32c(v) {
    v = v | 0
    if (v >= -64 && v <= 63) {
      if (this.len + 2 > this.buf.length) this.#grow(2)
      const buf = this.buf; buf[this.len++] = OP.I32_CONST; buf[this.len++] = v & 0x7f; return
    }
    this.u8(OP.I32_CONST); this.sleb32(v)
  }
  i64c(v) {
    if (typeof v === 'number' && v >= -64 && v <= 63) {
      if (this.len + 2 > this.buf.length) this.#grow(2)
      const buf = this.buf; buf[this.len++] = OP.I64_CONST; buf[this.len++] = v & 0x7f; return
    }
    this.u8(OP.I64_CONST); this.sleb64(v)
  }
  get(l) {
    if (l < 0x80) {
      if (this.len + 2 > this.buf.length) this.#grow(2)
      const buf = this.buf; buf[this.len++] = OP.LOCAL_GET; buf[this.len++] = l; return
    }
    this.u8(OP.LOCAL_GET); this.uleb(l)
  }
  set(l) {
    if (l < 0x80) {
      if (this.len + 2 > this.buf.length) this.#grow(2)
      const buf = this.buf; buf[this.len++] = OP.LOCAL_SET; buf[this.len++] = l; return
    }
    this.u8(OP.LOCAL_SET); this.uleb(l)
  }
  tee(l) {
    if (l < 0x80) {
      if (this.len + 2 > this.buf.length) this.#grow(2)
      const buf = this.buf; buf[this.len++] = OP.LOCAL_TEE; buf[this.len++] = l; return
    }
    this.u8(OP.LOCAL_TEE); this.uleb(l)
  }
  mem(op, align, off) {
    if (off < 0x80) {
      if (this.len + 3 > this.buf.length) this.#grow(3)
      const buf = this.buf; buf[this.len++] = op; buf[this.len++] = align; buf[this.len++] = off; return
    }
    this.u8(op); this.uleb(align); this.uleb(off)
  }
  br(d) {
    if (d < 0x80) {
      if (this.len + 2 > this.buf.length) this.#grow(2)
      const buf = this.buf; buf[this.len++] = OP.BR; buf[this.len++] = d; return
    }
    this.u8(OP.BR); this.uleb(d)
  }
  brIf(d) {
    if (d < 0x80) {
      if (this.len + 2 > this.buf.length) this.#grow(2)
      const buf = this.buf; buf[this.len++] = OP.BR_IF; buf[this.len++] = d; return
    }
    this.u8(OP.BR_IF); this.uleb(d)
  }
  call(idx) {
    if (idx < 0x80) {
      if (this.len + 2 > this.buf.length) this.#grow(2)
      const buf = this.buf; buf[this.len++] = OP.CALL; buf[this.len++] = idx; return
    }
    this.u8(OP.CALL); this.uleb(idx)
  }
  slice() { return this.buf.subarray(0, this.len) }
  section(id, inner) {
    this.u8(id)
    this.uleb(inner.len)
    this.bytes(inner.slice())
  }
  sectionBytes(id, arr) {
    this.u8(id)
    this.uleb(arr.length)
    this.bytes(arr)
  }
}

function sext(val, bits) {
  const shift = 32 - bits
  return (val << shift) >> shift
}

// ARMv8 DecodeBitMasks(N, imms, immr, immediate, is64)
export function decodeBitMasks(N, imms, immr, immediate, is64) {
  if (!is64 && N !== 0) return null
  const combined = (N << 6) | (~imms & 0x3f)
  let len = -1
  for (let i = 6; i >= 0; i--) {
    if ((combined >>> i) & 1) { len = i; break }
  }
  if (len < 1) return null
  const levels = (1 << len) - 1
  if (immediate && (imms & levels) === levels) return null
  const S = imms & levels
  const R = immr & levels
  const esize = 1 << len
  const diff = (S - R) & levels
  const welem = (1n << BigInt(S + 1)) - 1n
  const telem = (1n << BigInt(diff + 1)) - 1n
  const esizeBig = BigInt(esize)
  const rBig = BigInt(R)
  const emask = (1n << esizeBig) - 1n
  const wrot = rBig === 0n
    ? welem
    : ((welem >> rBig) | ((welem << (esizeBig - rBig)) & emask)) & emask
  let wmask = 0n, tmask = 0n
  const totalBits = is64 ? 64 : 32
  for (let shift = 0; shift < totalBits; shift += esize) {
    wmask |= wrot << BigInt(shift)
    tmask |= telem << BigInt(shift)
  }
  return { wmask, tmask }
}

const BITMASK_CACHE = new Map()
function decodeBitMasksCached(N, imms, immr, immediate, is64) {
  const key = (is64 ? 16384 : 0) | (immediate ? 8192 : 0) | (N << 12) | (imms << 6) | immr
  let res = BITMASK_CACHE.get(key)
  if (res === undefined) {
    res = decodeBitMasks(N, imms, immr, immediate, is64)
    BITMASK_CACHE.set(key, res)
  }
  return res
}

function decodeFpImm(imm8, isDouble) {
  const sign = (imm8 >>> 7) & 1
  const b6 = (imm8 >>> 6) & 1
  const expLow = (imm8 >>> 4) & 3
  const frac = imm8 & 0xf
  if (isDouble) {
    const exp = ((b6 ^ 1) << 10) | (b6 ? 0x3fc : 0) | expLow
    return (BigInt(sign) << 63n) | (BigInt(exp) << 52n) | (BigInt(frac) << 48n)
  }
  const exp = ((b6 ^ 1) << 7) | (b6 ? 0x7c : 0) | expLow
  return ((sign << 31) | (exp << 23) | (frac << 19)) >>> 0
}

// Decode ARM64 Advanced SIMD modified immediate -> { kind: 0=MOV, 1=ORR, 2=BIC, pat: BigInt } or null
function decodeAdvSimdImm(Q, op, cmode, imm8) {
  const b = BigInt(imm8)
  if (cmode === 14) {
    if (op === 0) {
      return { kind: 0, pat: b * 0x0101010101010101n }
    }
    let pat = 0n
    for (let bit = 0; bit < 8; bit++) if ((imm8 >>> bit) & 1) pat |= 0xffn << BigInt(bit * 8)
    return { kind: 0, pat }
  }
  if (cmode === 15) {
    if (op === 1) {
      if (!Q) return null
      return { kind: 0, pat: decodeFpImm(imm8, true) }
    }
    const f32 = BigInt(decodeFpImm(imm8, false))
    return { kind: 0, pat: f32 | (f32 << 32n) }
  }
  if (cmode <= 7) {
    const shift = (cmode & 6) * 4
    const v32 = BigInt((imm8 << shift) >>> 0)
    const pat = v32 | (v32 << 32n)
    if (cmode & 1) return { kind: op ? 2 : 1, pat }
    return { kind: 0, pat: op ? (~pat & 0xffffffffffffffffn) : pat }
  }
  if (cmode <= 11) {
    const shift = (cmode & 2) * 4
    const v16 = BigInt((imm8 << shift) & 0xffff)
    const pat = v16 * 0x0001000100010001n
    if (cmode & 1) return { kind: op ? 2 : 1, pat }
    return { kind: 0, pat: op ? (~pat & 0xffffffffffffffffn) : pat }
  }
  if (cmode === 12 || cmode === 13) {
    const sh = (cmode - 11) * 8
    const v32 = BigInt((((imm8 << sh) | ((1 << sh) - 1)) >>> 0))
    const pat = v32 | (v32 << 32n)
    return { kind: 0, pat: op ? (~pat & 0xffffffffffffffffn) : pat }
  }
  return null
}

// Lowest set bit size for imm5: returns 0..3 or -1 if invalid
function imm5Size(imm5) {
  if (imm5 & 1) return 0
  if (imm5 & 2) return 1
  if (imm5 & 4) return 2
  if (imm5 & 8) return 3
  return -1
}

// Emit address translation helper function body: (statePtr: i32, va: i64, size: i32) -> i32
function emitAddrHelper(isWrite) {
  const b = new WasmBuf(384)
  b.uleb(2)
  b.uleb(3); b.u8(I64)                // 3: off64, 4: regionSize, 5: size64
  b.uleb(isWrite ? 3 : 8); b.u8(I32)  // 6: off32, 7: ptr0, 8: inChunk, (read-only: 9: chunkIdx, 10: ptr1, 11: dst, 12: len, 13: idx)

  b.get(2); b.u8(OP.I64_EXTEND_I32_U); b.set(5)

  const checkFixed = (base, sizeExpr, ptrOff) => {
    b.get(1); b.i64c(base); b.u8(OP.I64_SUB); b.tee(3)
    sizeExpr(); b.tee(4)
    b.u8(OP.I64_LT_U)
    b.u2(OP.IF, VOID)
      b.get(4); b.get(3); b.u8(OP.I64_SUB); b.get(5); b.u8(OP.I64_GE_U)
      b.u2(OP.IF, VOID)
        b.get(0); b.mem(OP.I32_LOAD, 2, ptrOff)
        b.tee(7)
        b.u2(OP.IF, VOID)
          b.get(7); b.get(3); b.u8(OP.I32_WRAP_I64); b.u8(OP.I32_ADD); b.u8(OP.RETURN)
        b.u8(OP.END)
      b.u8(OP.END)
    b.u8(OP.END)
  }

  // 1. Stack
  checkFixed(STACK_BASE, () => b.i64c(STACK_SIZE), OFF_STACK_PTR)

  // 2. Heap (1 MiB chunked table; cold else handles 1 MiB chunk-straddling reads <= 32B)
  b.get(1); b.i64c(HEAP_BASE); b.u8(OP.I64_SUB); b.tee(3)
  b.get(0); b.mem(OP.I64_LOAD, 3, OFF_HEAP_SIZE); b.tee(4)
  b.u8(OP.I64_LT_U)
  b.u2(OP.IF, VOID)
    b.get(4); b.get(3); b.u8(OP.I64_SUB); b.get(5); b.u8(OP.I64_GE_U)
    b.u2(OP.IF, VOID)
      b.get(3); b.u8(OP.I32_WRAP_I64); b.tee(6)
      b.i32c(0xfffff); b.u8(OP.I32_AND); b.tee(8)
      b.get(2); b.u8(OP.I32_ADD)
      b.i32c(0x100000); b.u8(OP.I32_LE_U)
      b.u2(OP.IF, VOID)
        b.get(0); b.mem(OP.I32_LOAD, 2, OFF_HEAP_TABLE)
        b.get(6); b.i32c(20); b.u8(OP.I32_SHR_U); b.i32c(2); b.u8(OP.I32_SHL)
        b.u8(OP.I32_ADD); b.mem(OP.I32_LOAD, 2, 0); b.tee(7)
        b.u2(OP.IF, VOID)
          b.get(7); b.get(8); b.u8(OP.I32_ADD); b.u8(OP.RETURN)
        b.u8(OP.END)
      if (!isWrite) {
        b.u8(OP.ELSE)
          // Cold path: chunk-straddling read into statePtr + OFF_STRADDLE (up to 32 bytes)
          b.get(2); b.i32c(32); b.u8(OP.I32_LE_U)
          b.get(6); b.i32c(20); b.u8(OP.I32_SHR_U); b.tee(9); b.i32c(63); b.u8(OP.I32_LT_U)
          b.u8(OP.I32_AND)
          b.u2(OP.IF, VOID)
            b.get(0); b.mem(OP.I32_LOAD, 2, OFF_HEAP_TABLE)
            b.get(9); b.i32c(2); b.u8(OP.I32_SHL); b.u8(OP.I32_ADD); b.tee(11)
            b.mem(OP.I32_LOAD, 2, 0); b.set(7)
            b.get(11); b.mem(OP.I32_LOAD, 2, 4); b.set(10)
            b.get(7); b.i32c(0); b.u8(OP.I32_NE)
            b.get(10); b.i32c(0); b.u8(OP.I32_NE)
            b.u8(OP.I32_AND)
            b.u2(OP.IF, VOID)
              b.get(7); b.get(8); b.u8(OP.I32_ADD); b.set(7)
              b.get(0); b.i32c(OFF_STRADDLE); b.u8(OP.I32_ADD); b.set(11)
              b.i32c(0x100000); b.get(8); b.u8(OP.I32_SUB); b.set(12)
              b.i32c(0); b.set(13)
              b.u2(OP.LOOP, VOID)
                b.get(11); b.get(13); b.u8(OP.I32_ADD)
                b.get(7); b.get(13); b.u8(OP.I32_ADD); b.mem(OP.I32_LOAD8_U, 0, 0)
                b.mem(OP.I32_STORE8, 0, 0)
                b.get(13); b.i32c(1); b.u8(OP.I32_ADD); b.tee(13)
                b.get(12); b.u8(OP.I32_LT_U); b.brIf(0)
              b.u8(OP.END)
              b.get(11); b.get(12); b.u8(OP.I32_ADD); b.set(7)
              b.get(2); b.get(12); b.u8(OP.I32_SUB); b.set(12)
              b.i32c(0); b.set(13)
              b.u2(OP.LOOP, VOID)
                b.get(7); b.get(13); b.u8(OP.I32_ADD)
                b.get(10); b.get(13); b.u8(OP.I32_ADD); b.mem(OP.I32_LOAD8_U, 0, 0)
                b.mem(OP.I32_STORE8, 0, 0)
                b.get(13); b.i32c(1); b.u8(OP.I32_ADD); b.tee(13)
                b.get(12); b.u8(OP.I32_LT_U); b.brIf(0)
              b.u8(OP.END)
              b.get(11); b.u8(OP.RETURN)
            b.u8(OP.END)
          b.u8(OP.END)
      }
      b.u8(OP.END)
    b.u8(OP.END)
    b.i32c(0); b.u8(OP.RETURN)
  b.u8(OP.END)

  // 3. Stub Data (RW)
  checkFixed(S_DATA_BASE, () => { b.get(0); b.mem(OP.I64_LOAD, 3, OFF_STUB_DATA_SIZE) }, OFF_STUB_DATA_PTR)

  // 4. Image
  if (!isWrite) {
    b.get(1); b.get(0); b.mem(OP.I64_LOAD, 3, OFF_IMG_BASE); b.u8(OP.I64_SUB); b.tee(3)
    b.get(0); b.mem(OP.I64_LOAD, 3, OFF_IMG_SIZE); b.tee(4)
    b.u8(OP.I64_LT_U)
    b.u2(OP.IF, VOID)
      b.get(4); b.get(3); b.u8(OP.I64_SUB); b.get(5); b.u8(OP.I64_GE_U)
      b.u2(OP.IF, VOID)
        b.get(0); b.mem(OP.I32_LOAD, 2, OFF_IMG_PTR)
        b.get(3); b.u8(OP.I32_WRAP_I64); b.u8(OP.I32_ADD); b.u8(OP.RETURN)
      b.u8(OP.END)
    b.u8(OP.END)
  } else {
    b.get(1); b.get(0); b.mem(OP.I64_LOAD, 3, OFF_RW_BASE); b.u8(OP.I64_SUB); b.tee(3)
    b.get(0); b.mem(OP.I64_LOAD, 3, OFF_RW_SIZE); b.tee(4)
    b.u8(OP.I64_LT_U)
    b.u2(OP.IF, VOID)
      b.get(4); b.get(3); b.u8(OP.I64_SUB); b.get(5); b.u8(OP.I64_GE_U)
      b.u2(OP.IF, VOID)
        b.get(0); b.mem(OP.I32_LOAD, 2, OFF_IMG_PTR)
        b.get(1); b.get(0); b.mem(OP.I64_LOAD, 3, OFF_IMG_BASE); b.u8(OP.I64_SUB)
        b.u8(OP.I32_WRAP_I64); b.u8(OP.I32_ADD); b.u8(OP.RETURN)
      b.u8(OP.END)
    b.u8(OP.END)
  }

  // 5. DYLD data (RW)
  checkFixed(DYLD_BASE, () => b.i64c(DYLD_SIZE), OFF_DYLD_PTR)

  // 6. Stub Code (RO — literal loads in S_CODE stubs)
  if (!isWrite) {
    checkFixed(S_CODE_BASE, () => { b.get(0); b.mem(OP.I64_LOAD, 3, OFF_STUB_CODE_SIZE) }, OFF_STUB_CODE_PTR)
  }

  b.i32c(0)
  b.u8(OP.END)
  return b
}

// Emit cold write-straddle flush helper: (statePtr: i32, va: i64, size: i32) -> i32 (1=committed, 0=fault)
// Copies `size` bytes staged at statePtr+OFF_STRADDLE across two adjacent 1 MiB heap chunks.
function emitWriteFlushHelper() {
  const b = new WasmBuf(256)
  b.uleb(2)
  b.uleb(2); b.u8(I64) // 3: off64, 4: heapSize
  b.uleb(8); b.u8(I32) // 5: off32, 6: inChunk, 7: chunkIdx, 8: ptr0/dst0, 9: ptr1, 10: src/src1, 11: len, 12: idx

  b.get(1); b.i64c(HEAP_BASE); b.u8(OP.I64_SUB); b.tee(3)
  b.get(0); b.mem(OP.I64_LOAD, 3, OFF_HEAP_SIZE); b.tee(4)
  b.u8(OP.I64_LT_U)
  b.u2(OP.IF, VOID)
    b.get(4); b.get(3); b.u8(OP.I64_SUB); b.get(2); b.u8(OP.I64_EXTEND_I32_U); b.u8(OP.I64_GE_U)
    b.u2(OP.IF, VOID)
      b.get(3); b.u8(OP.I32_WRAP_I64); b.tee(5)
      b.i32c(0xfffff); b.u8(OP.I32_AND); b.tee(6)
      b.get(2); b.u8(OP.I32_ADD); b.i32c(0x100000); b.u8(OP.I32_GT_U)
      b.get(2); b.i32c(32); b.u8(OP.I32_LE_U); b.u8(OP.I32_AND)
      b.get(5); b.i32c(20); b.u8(OP.I32_SHR_U); b.tee(7); b.i32c(63); b.u8(OP.I32_LT_U); b.u8(OP.I32_AND)
      b.u2(OP.IF, VOID)
        b.get(0); b.mem(OP.I32_LOAD, 2, OFF_HEAP_TABLE)
        b.get(7); b.i32c(2); b.u8(OP.I32_SHL); b.u8(OP.I32_ADD); b.tee(10)
        b.mem(OP.I32_LOAD, 2, 0); b.set(8)
        b.get(10); b.mem(OP.I32_LOAD, 2, 4); b.set(9)
        b.get(8); b.i32c(0); b.u8(OP.I32_NE)
        b.get(9); b.i32c(0); b.u8(OP.I32_NE)
        b.u8(OP.I32_AND)
        b.u2(OP.IF, VOID)
          b.get(8); b.get(6); b.u8(OP.I32_ADD); b.set(8)
          b.get(0); b.i32c(OFF_STRADDLE); b.u8(OP.I32_ADD); b.set(10)
          b.i32c(0x100000); b.get(6); b.u8(OP.I32_SUB); b.set(11)
          b.i32c(0); b.set(12)
          b.u2(OP.LOOP, VOID)
            b.get(8); b.get(12); b.u8(OP.I32_ADD)
            b.get(10); b.get(12); b.u8(OP.I32_ADD); b.mem(OP.I32_LOAD8_U, 0, 0)
            b.mem(OP.I32_STORE8, 0, 0)
            b.get(12); b.i32c(1); b.u8(OP.I32_ADD); b.tee(12)
            b.get(11); b.u8(OP.I32_LT_U); b.brIf(0)
          b.u8(OP.END)
          b.get(10); b.get(11); b.u8(OP.I32_ADD); b.set(10)
          b.get(2); b.get(11); b.u8(OP.I32_SUB); b.set(11)
          b.i32c(0); b.set(12)
          b.u2(OP.LOOP, VOID)
            b.get(9); b.get(12); b.u8(OP.I32_ADD)
            b.get(10); b.get(12); b.u8(OP.I32_ADD); b.mem(OP.I32_LOAD8_U, 0, 0)
            b.mem(OP.I32_STORE8, 0, 0)
            b.get(12); b.i32c(1); b.u8(OP.I32_ADD); b.tee(12)
            b.get(11); b.u8(OP.I32_LT_U); b.brIf(0)
          b.u8(OP.END)
          b.i32c(1); b.u8(OP.RETURN)
        b.u8(OP.END)
      b.u8(OP.END)
    b.u8(OP.END)
  b.u8(OP.END)
  b.i32c(0)
  b.u8(OP.END)
  return b
}

const R_ADDR_BODY = emitAddrHelper(false).slice()
const W_ADDR_BODY = emitAddrHelper(true).slice()
const W_FLUSH_BODY = emitWriteFlushHelper().slice()

// Build ONE shared Wasm instance exporting r(statePtr, va, size), w(statePtr, va, size), and
// f(statePtr, va, size) so compiled regions never duplicate or recompile address-translation helpers.
function buildAddrHelpersModule(memory) {
  const mod = new WasmBuf(1024)
  mod.bytes(WASM_HDR)
  mod.sectionBytes(1, new Uint8Array([1, 0x60, 3, I32, I64, I32, 1, I32]))
  mod.sectionBytes(2, IMP_SECS[0])
  mod.sectionBytes(3, new Uint8Array([3, 0, 0, 0]))
  mod.sectionBytes(7, new Uint8Array([3, 1, 0x72, 0x00, 0, 1, 0x77, 0x00, 1, 1, 0x66, 0x00, 2]))
  const code = new WasmBuf(R_ADDR_BODY.length + W_ADDR_BODY.length + W_FLUSH_BODY.length + 24)
  code.uleb(3)
  code.uleb(R_ADDR_BODY.length); code.bytes(R_ADDR_BODY)
  code.uleb(W_ADDR_BODY.length); code.bytes(W_ADDR_BODY)
  code.uleb(W_FLUSH_BODY.length); code.bytes(W_FLUSH_BODY)
  mod.section(10, code)
  const m = new WebAssembly.Module(mod.slice())
  return new WebAssembly.Instance(m, { e: { m: memory } }).exports
}

// Persistent hash-first Wasm dispatcher module: run(statePtr: i32) -> i32
function buildDispatcherModule(memory, table) {
  const mod = new WasmBuf(512)
  mod.bytes(WASM_HDR)

  const types = new WasmBuf(32)
  types.uleb(2)
  types.u4(0x60, 2, I32, I32); types.u2(1, I32)
  types.u4(0x60, 1, I32, 1); types.u8(I32)
  mod.section(1, types)

  const imps = new WasmBuf(32)
  imps.uleb(2)
  imps.bytes(new Uint8Array([1, 0x65, 1, 0x6d, 0x02, 0x00, 1]))
  imps.bytes(new Uint8Array([1, 0x65, 1, 0x74, 0x01, 0x70, 0x00, 1]))
  mod.section(2, imps)

  mod.sectionBytes(3, new Uint8Array([1, 1]))
  mod.sectionBytes(7, new Uint8Array([1, 3, 0x72, 0x75, 0x6e, 0x00, 0]))

  const body = new WasmBuf(360)
  // locals: 1..4 (i64: pc, retPc, stopPc, lastSym), 5..8 (i32: hashTable, slotPtr, res, customStop)
  body.uleb(2)
  body.uleb(4); body.u8(I64)
  body.uleb(4); body.u8(I32)

  body.get(0); body.mem(OP.I64_LOAD, 3, OFF_RETURN_PC); body.set(2)
  body.get(0); body.mem(OP.I64_LOAD, 3, OFF_STOP_PC); body.tee(3)
  body.get(2); body.u8(OP.I64_NE); body.set(8) // customStop = (stopPc != retPc)
  body.get(0); body.mem(OP.I64_LOAD, 3, OFF_LAST_SYMBOL); body.set(4)
  body.get(0); body.mem(OP.I32_LOAD, 2, OFF_HASH_TABLE); body.set(5)

  body.u2(OP.LOOP, VOID)
    body.get(0); body.mem(OP.I64_LOAD, 3, OFF_PC); body.tee(1)
    body.u8(OP.I64_EQZ)
    body.u2(OP.IF, VOID); body.i32c(EXIT_BAILOUT); body.u8(OP.RETURN); body.u8(OP.END)

    body.get(8)
    body.u2(OP.IF, VOID)
      body.get(1); body.get(3); body.u8(OP.I64_EQ)
      body.u2(OP.IF, VOID); body.i32c(EXIT_STOP); body.u8(OP.RETURN); body.u8(OP.END)
    body.u8(OP.END)

    // 2-way set-associative hash lookup FIRST (retPc & dyld symbols are never in hash table)
    body.get(5)
    body.get(1); body.i64c(2); body.u8(OP.I64_SHR_U); body.u8(OP.I32_WRAP_I64)
    body.i32c(0x9e3779b1 | 0); body.u8(OP.I32_MUL)
    body.i32c(32 - HASH_BITS); body.u8(OP.I32_SHR_U)
    body.i32c(~1); body.u8(OP.I32_AND)
    body.i32c(4); body.u8(OP.I32_SHL)
    body.u8(OP.I32_ADD); body.tee(6)
    body.mem(OP.I64_LOAD, 3, 0)
    body.get(1); body.u8(OP.I64_NE)
    body.u2(OP.IF, VOID)
      body.get(6); body.i32c(16); body.u8(OP.I32_ADD); body.tee(6)
      body.mem(OP.I64_LOAD, 3, 0)
      body.get(1); body.u8(OP.I64_NE)
      body.u2(OP.IF, VOID)
        // Hash miss (cold path): check stop / dyld symbol / budget / uncompiled
        body.get(1); body.get(2); body.u8(OP.I64_EQ)
        body.u2(OP.IF, VOID); body.i32c(EXIT_STOP); body.u8(OP.RETURN); body.u8(OP.END)

        body.get(1); body.get(2); body.u8(OP.I64_GT_U)
        body.get(1); body.get(4); body.u8(OP.I64_LE_U)
        body.u8(OP.I32_AND)
        body.get(1); body.i64c(511); body.u8(OP.I64_AND); body.u8(OP.I64_EQZ)
        body.u8(OP.I32_AND)
        body.u2(OP.IF, VOID); body.i32c(EXIT_SYMBOL); body.u8(OP.RETURN); body.u8(OP.END)

        body.get(0); body.mem(OP.I32_LOAD, 2, OFF_BUDGET); body.i32c(0); body.u8(OP.I32_LE_S)
        body.u2(OP.IF, VOID); body.i32c(EXIT_BUDGET); body.u8(OP.RETURN); body.u8(OP.END)

        body.i32c(EXIT_UNCOMPILED); body.u8(OP.RETURN)
      body.u8(OP.END)
    body.u8(OP.END)

    // Budget check before entering compiled region
    body.get(0); body.mem(OP.I32_LOAD, 2, OFF_BUDGET); body.i32c(0); body.u8(OP.I32_LE_S)
    body.u2(OP.IF, VOID); body.i32c(EXIT_BUDGET); body.u8(OP.RETURN); body.u8(OP.END)

    body.get(0)
    body.get(6); body.mem(OP.I32_LOAD, 2, 12)
    body.get(6); body.mem(OP.I32_LOAD, 2, 8)
    body.u3(OP.CALL_INDIRECT, 0, 0)
    body.tee(7)
    body.u8(OP.I32_EQZ)
    body.brIf(0)
    body.get(7); body.u8(OP.RETURN)
  body.u8(OP.END)
  body.i32c(EXIT_BAILOUT)
  body.u8(OP.END)

  const code = new WasmBuf(body.len + 16)
  code.uleb(1); code.uleb(body.len); code.bytes(body.slice())
  mod.section(10, code)

  const m = new WebAssembly.Module(mod.slice())
  return new WebAssembly.Instance(m, { e: { m: memory, t: table } }).exports.run
}

// =============================================================================
// Zero-Allocation Instruction Analyzer
// =============================================================================
let A_READ_MASK = 0, A_WRITE_MASK = 0, A_READ_NZCV = false, A_WRITE_NZCV = false
let A_NEEDS_R = false, A_NEEDS_W = false, A_TERM = TERM_NONE, A_TARGET = 0

function analyzeInsn(w, pc) {
  A_TERM = TERM_NONE
  A_TARGET = 0
  const op0 = (w >>> 25) & 0xf

  // 1. Data Processing -- Immediate (op0 = 100x)
  if ((op0 & 0xe) === 0x8) {
    const op = (w >>> 23) & 7
    if (op <= 1) { // ADR / ADRP
      const rd = w & 31; if (rd < 31) A_WRITE_MASK |= (1 << rd)
      return true
    }
    if (op === 2) { // ADD/SUB imm
      const S = (w >>> 29) & 1
      if (((w >>> 22) & 3) > 1) return false
      A_READ_MASK |= (1 << ((w >>> 5) & 31))
      const rd = w & 31; if (rd < 31 || S === 0) A_WRITE_MASK |= (1 << rd)
      if (S) A_WRITE_NZCV = true
      return true
    }
    if (op === 4) { // Logical imm
      const sf = (w >>> 31) & 1, opc = (w >>> 29) & 3, N = (w >>> 22) & 1
      if (!decodeBitMasksCached(N, (w >>> 10) & 63, (w >>> 16) & 63, true, sf === 1)) return false
      const rn = (w >>> 5) & 31; if (rn < 31) A_READ_MASK |= (1 << rn)
      const rd = w & 31; if (rd < 31 || opc !== 3) A_WRITE_MASK |= (1 << rd)
      if (opc === 3) A_WRITE_NZCV = true
      return true
    }
    if (op === 5) { // MOVN / MOVZ / MOVK
      const sf = (w >>> 31) & 1, opc = (w >>> 29) & 3, hw = (w >>> 21) & 3
      if (opc === 1 || (!sf && hw >= 2)) return false
      const rd = w & 31
      if (rd < 31) {
        if (opc === 3) A_READ_MASK |= (1 << rd)
        A_WRITE_MASK |= (1 << rd)
      }
      return true
    }
    if (op === 6) { // SBFM / BFM / UBFM
      const sf = (w >>> 31) & 1, opc = (w >>> 29) & 3, N = (w >>> 22) & 1
      const immr = (w >>> 16) & 63, imms = (w >>> 10) & 63
      if (opc === 3 || N !== sf || (!sf && (immr >= 32 || imms >= 32))) return false
      if (!decodeBitMasksCached(N, imms, immr, false, sf === 1)) return false
      const rn = (w >>> 5) & 31, rd = w & 31
      if (rn < 31) A_READ_MASK |= (1 << rn)
      if (rd < 31) {
        if (opc === 1) A_READ_MASK |= (1 << rd)
        A_WRITE_MASK |= (1 << rd)
      }
      return true
    }
    if (op === 7) { // EXTR
      const sf = (w >>> 31) & 1
      if (((w >>> 29) & 3) !== 0 || ((w >>> 21) & 1) !== 0 || ((w >>> 22) & 1) !== sf || (!sf && ((w >>> 10) & 63) >= 32)) return false
      const rn = (w >>> 5) & 31, rm = (w >>> 16) & 31, rd = w & 31
      if (rn < 31) A_READ_MASK |= (1 << rn)
      if (rm < 31) A_READ_MASK |= (1 << rm)
      if (rd < 31) A_WRITE_MASK |= (1 << rd)
      return true
    }
    return false
  }

  // 2. Branches, Exception, System (op0 = 101x)
  if ((op0 & 0xe) === 0xa) {
    const op = (w >>> 29) & 7
    if (op === 0 || op === 4) { // B / BL
      A_TARGET = pc + sext(w & 0x3ffffff, 26) * 4
      if (op === 4) { A_WRITE_MASK |= (1 << 30); A_TERM = TERM_BL } else A_TERM = TERM_B
      return true
    }
    if ((op === 1 || op === 5) && ((w >>> 25) & 1) === 0) { // CBZ / CBNZ
      const rt = w & 31; if (rt < 31) A_READ_MASK |= (1 << rt)
      A_TARGET = pc + sext((w >>> 5) & 0x7ffff, 19) * 4
      A_TERM = TERM_COND
      return true
    }
    if ((op === 1 || op === 5) && ((w >>> 25) & 1) === 1) { // TBZ / TBNZ
      const rt = w & 31; if (rt < 31) A_READ_MASK |= (1 << rt)
      A_TARGET = pc + sext((w >>> 5) & 0x3fff, 14) * 4
      A_TERM = TERM_COND
      return true
    }
    if (op === 2 && ((w >>> 25) & 1) === 0 && ((w >>> 24) & 1) === 0 && ((w >>> 4) & 1) === 0) { // B.cond
      A_READ_NZCV = true
      A_TARGET = pc + sext((w >>> 5) & 0x7ffff, 19) * 4
      A_TERM = TERM_COND
      return true
    }
    if (op === 6) {
      if (((w >>> 24) & 3) === 2) { // BR / BLR / RET
        const opc = (w >>> 21) & 15
        if (((w >>> 16) & 31) === 31 && ((w >>> 10) & 63) === 0 && (w & 31) === 0 && opc <= 2) {
          const rn = (w >>> 5) & 31; if (rn < 31) A_READ_MASK |= (1 << rn)
          if (opc === 1) { A_WRITE_MASK |= (1 << 30); A_TERM = TERM_BLR } else A_TERM = TERM_BR
          return true
        }
        return false
      }
      const hi = w >>> 0
      if (hi === 0xd503201f || ((hi & 0xfffff01f) >>> 0) === 0xd503201f || ((hi & 0xfffff0ff) >>> 0) === 0xd50330bf ||
          ((hi & 0xfffff0ff) >>> 0) === 0xd503309f || ((hi & 0xfffff0ff) >>> 0) === 0xd50330df || ((hi & 0xfffff0ff) >>> 0) === 0xd503305f) {
        return true
      }
      if (((hi & 0xffffffe0) >>> 0) === 0xd53bd060 || ((hi & 0xffffffe0) >>> 0) === 0xd53bd040) {
        const rt = w & 31; if (rt < 31) A_WRITE_MASK |= (1 << rt)
        return true
      }
      if (((hi & 0xffffffe0) >>> 0) === 0xd51bd040) {
        const rt = w & 31; if (rt < 31) A_READ_MASK |= (1 << rt)
        return true
      }
      return false
    }
    return false
  }

  // 3. Loads and Stores (op0 = x1x0)
  if ((op0 & 0x5) === 0x4) {
    const op1 = (w >>> 28) & 3, V = (w >>> 26) & 1, op2 = (w >>> 24) & 3
    if (op1 === 0 && V === 0 && op2 === 0) { // Exclusive / Acquire / Release / Pair Exclusive / LSE CAS
      const size = (w >>> 30) & 3, o2 = (w >>> 23) & 1, L = (w >>> 22) & 1, o1 = (w >>> 21) & 1, o0 = (w >>> 15) & 1
      const rn = (w >>> 5) & 31, rt = w & 31, rs = (w >>> 16) & 31, rt2 = (w >>> 10) & 31
      if (o1 === 0) {
        if (o2 === 1 && o0 === 0) return false
        A_READ_MASK |= (1 << rn)
        if (L) { if (rt < 31) A_WRITE_MASK |= (1 << rt); A_NEEDS_R = true }
        else {
          if (rt < 31) A_READ_MASK |= (1 << rt); A_NEEDS_W = true
          if (o2 === 0 && rs < 31) A_WRITE_MASK |= (1 << rs)
        }
        return true
      }
      if (o2 === 0 && size >= 2) { // LDXP / LDAXP / STXP / STLXP
        A_READ_MASK |= (1 << rn)
        if (L) {
          if (rt < 31) A_WRITE_MASK |= (1 << rt)
          if (rt2 < 31) A_WRITE_MASK |= (1 << rt2)
          A_NEEDS_R = true
        } else {
          if (rt < 31) A_READ_MASK |= (1 << rt)
          if (rt2 < 31) A_READ_MASK |= (1 << rt2)
          if (rs < 31) A_WRITE_MASK |= (1 << rs)
          A_NEEDS_W = true
        }
        return true
      }
      if (o2 === 1 && rt2 === 31) { // LSE CAS / CASA / CASL / CASAL
        A_READ_MASK |= (1 << rn)
        if (rs < 31) { A_READ_MASK |= (1 << rs); A_WRITE_MASK |= (1 << rs) }
        if (rt < 31) A_READ_MASK |= (1 << rt)
        A_NEEDS_W = true
        if (size > 0) A_NEEDS_R = true
        return true
      }
      return false
    }
    if (op1 === 0 && V === 1 && op2 === 1) { // Advanced SIMD LD1 (single 64b) & LD1R
      if ((w & 0xbffffc00) === 0x0d408400 || (w & 0xbffff000) === 0x0d40c000) {
        A_READ_MASK |= (1 << ((w >>> 5) & 31))
        A_NEEDS_R = true
        return true
      }
      return false
    }
    if (op1 === 1 && op2 === 0) { // LDR literal
      const opc = (w >>> 30) & 3
      if (!V && opc === 3) return true // PRFM
      if (V && opc === 3) return false
      if (!V) { const rt = w & 31; if (rt < 31) A_WRITE_MASK |= (1 << rt) }
      A_NEEDS_R = true
      return true
    }
    if (op1 === 2) { // LDP / STP / LDPSW / LDNP / STNP
      const opc = (w >>> 30) & 3, mode = (w >>> 23) & 3, L = (w >>> 22) & 1
      if (opc === 3 || (!V && opc === 1 && L === 0)) return false
      const rn = (w >>> 5) & 31
      A_READ_MASK |= (1 << rn)
      if (mode === 1 || mode === 3) A_WRITE_MASK |= (1 << rn)
      if (L) {
        if (!V) {
          const rt = w & 31, rt2 = (w >>> 10) & 31
          if (rt < 31) A_WRITE_MASK |= (1 << rt)
          if (rt2 < 31) A_WRITE_MASK |= (1 << rt2)
        }
        A_NEEDS_R = true
      } else {
        if (!V) {
          const rt = w & 31, rt2 = (w >>> 10) & 31
          if (rt < 31) A_READ_MASK |= (1 << rt)
          if (rt2 < 31) A_READ_MASK |= (1 << rt2)
        }
        A_NEEDS_W = true
      }
      return true
    }
    if (op1 === 3) { // Single-register Load/Store & LSE Atomic ops
      const size = (w >>> 30) & 3, opc = (w >>> 22) & 3
      if (!V && ((w >>> 24) & 1) === 0 && ((w >>> 21) & 1) === 1 && ((w >>> 10) & 3) === 0) {
        // LSE Atomic: LDADD/LDCLR/LDEOR/LDSET/SWP
        const o3 = (w >>> 15) & 1, aopc = (w >>> 12) & 7
        if ((o3 === 0 && aopc <= 3) || (o3 === 1 && aopc === 0)) {
          A_READ_MASK |= (1 << ((w >>> 5) & 31))
          const rs = (w >>> 16) & 31, rt = w & 31
          if (rs < 31) A_READ_MASK |= (1 << rs)
          if (rt < 31) A_WRITE_MASK |= (1 << rt)
          A_NEEDS_W = true
          if (size > 0) A_NEEDS_R = true
          return true
        }
        return false
      }
      if (V && (opc & 2) && size !== 0) return false
      if (!V && size === 2 && opc === 3) return false
      if (!V && size === 3 && opc >= 2) return opc === 2 // PRFM
      const isLoad = V ? (opc & 1) === 1 : opc !== 0
      const rn = (w >>> 5) & 31
      if ((w >>> 24) & 1) {
        A_READ_MASK |= (1 << rn)
      } else {
        const bit21 = (w >>> 21) & 1, sub = (w >>> 10) & 3
        if (bit21 === 1 && sub === 2) {
          const opt = (w >>> 13) & 7
          if (opt !== 2 && opt !== 3 && opt !== 6 && opt !== 7) return false
          A_READ_MASK |= (1 << rn)
          const rm = (w >>> 16) & 31; if (rm < 31) A_READ_MASK |= (1 << rm)
        } else if (bit21 === 0 && (sub === 0 || sub === 1 || sub === 3)) {
          A_READ_MASK |= (1 << rn)
          if (sub === 1 || sub === 3) A_WRITE_MASK |= (1 << rn)
        } else return false
      }
      const rt = w & 31
      if (isLoad) { if (!V && rt < 31) A_WRITE_MASK |= (1 << rt); A_NEEDS_R = true }
      else { if (!V && rt < 31) A_READ_MASK |= (1 << rt); A_NEEDS_W = true }
      return true
    }
    return false
  }

  // 4. Data Processing -- Register (op0 = x101)
  if ((op0 & 0x7) === 0x5) {
    const op1 = (w >>> 28) & 1, op2 = (w >>> 21) & 15
    if (op1 === 0 && (op2 & 8) === 0) { // Logical (shifted reg)
      const sf = (w >>> 31) & 1, opc = (w >>> 29) & 3
      if (!sf && ((w >>> 10) & 63) >= 32) return false
      const rn = (w >>> 5) & 31, rm = (w >>> 16) & 31, rd = w & 31
      if (rn < 31) A_READ_MASK |= (1 << rn)
      if (rm < 31) A_READ_MASK |= (1 << rm)
      if (rd < 31) A_WRITE_MASK |= (1 << rd)
      if (opc === 3) A_WRITE_NZCV = true
      return true
    }
    if (op1 === 0 && (op2 & 9) === 8) { // Add/Sub (shifted reg)
      const sf = (w >>> 31) & 1, S = (w >>> 29) & 1
      if (((w >>> 22) & 3) === 3 || (!sf && ((w >>> 10) & 63) >= 32)) return false
      const rn = (w >>> 5) & 31, rm = (w >>> 16) & 31, rd = w & 31
      if (rn < 31) A_READ_MASK |= (1 << rn)
      if (rm < 31) A_READ_MASK |= (1 << rm)
      if (rd < 31) A_WRITE_MASK |= (1 << rd)
      if (S) A_WRITE_NZCV = true
      return true
    }
    if (op1 === 0 && (op2 & 9) === 9) { // Add/Sub (extended reg)
      const S = (w >>> 29) & 1
      if (((w >>> 22) & 3) !== 0 || ((w >>> 10) & 7) > 4) return false
      A_READ_MASK |= (1 << ((w >>> 5) & 31))
      const rm = (w >>> 16) & 31, rd = w & 31
      if (rm < 31) A_READ_MASK |= (1 << rm)
      if (rd < 31 || S === 0) A_WRITE_MASK |= (1 << rd)
      if (S) A_WRITE_NZCV = true
      return true
    }
    if (op1 === 1 && op2 === 0 && ((w >>> 10) & 63) === 0) { // ADC / SBC
      const rn = (w >>> 5) & 31, rm = (w >>> 16) & 31, rd = w & 31
      if (rn < 31) A_READ_MASK |= (1 << rn)
      if (rm < 31) A_READ_MASK |= (1 << rm)
      if (rd < 31) A_WRITE_MASK |= (1 << rd)
      A_READ_NZCV = true; if ((w >>> 29) & 1) A_WRITE_NZCV = true
      return true
    }
    if (op1 === 1 && op2 === 2 && ((w >>> 29) & 1) === 1 && ((w >>> 10) & 1) === 0 && ((w >>> 4) & 1) === 0) { // CCMP / CCMN
      const rn = (w >>> 5) & 31; if (rn < 31) A_READ_MASK |= (1 << rn)
      if (!((w >>> 11) & 1)) { const rm = (w >>> 16) & 31; if (rm < 31) A_READ_MASK |= (1 << rm) }
      A_READ_NZCV = true; A_WRITE_NZCV = true
      return true
    }
    if (op1 === 1 && op2 === 4 && ((w >>> 29) & 1) === 0 && ((w >>> 11) & 1) === 0) { // CSEL/CSINC/CSINV/CSNEG
      const rn = (w >>> 5) & 31, rm = (w >>> 16) & 31, rd = w & 31
      if (rn < 31) A_READ_MASK |= (1 << rn)
      if (rm < 31) A_READ_MASK |= (1 << rm)
      if (rd < 31) A_WRITE_MASK |= (1 << rd)
      A_READ_NZCV = true
      return true
    }
    if (op1 === 1 && op2 === 6) {
      if (((w >>> 29) & 1) !== 0) return false
      const op30 = (w >>> 30) & 1, opc = (w >>> 10) & 63
      if (op30 === 0) {
        if (opc !== 2 && opc !== 3 && opc !== 8 && opc !== 9 && opc !== 10 && opc !== 11) return false
        const rn = (w >>> 5) & 31, rm = (w >>> 16) & 31, rd = w & 31
        if (rn < 31) A_READ_MASK |= (1 << rn)
        if (rm < 31) A_READ_MASK |= (1 << rm)
        if (rd < 31) A_WRITE_MASK |= (1 << rd)
        return true
      }
      if (((w >>> 16) & 31) !== 0 || opc > 5 || (opc === 3 && !((w >>> 31) & 1))) return false
      const rn = (w >>> 5) & 31, rd = w & 31
      if (rn < 31) A_READ_MASK |= (1 << rn)
      if (rd < 31) A_WRITE_MASK |= (1 << rd)
      return true
    }
    if (op1 === 1 && (op2 & 8) === 8) { // DP 3-source
      const sf = (w >>> 31) & 1, op31 = (w >>> 21) & 7, o0 = (w >>> 15) & 1
      if (((w >>> 29) & 3) !== 0) return false
      if (op31 === 0 || (sf && (op31 === 1 || op31 === 5)) || (sf && o0 === 0 && (op31 === 2 || op31 === 6))) {
        const rn = (w >>> 5) & 31, rm = (w >>> 16) & 31, rd = w & 31
        if (rn < 31) A_READ_MASK |= (1 << rn)
        if (rm < 31) A_READ_MASK |= (1 << rm)
        if (op31 !== 2 && op31 !== 6) { const ra = (w >>> 10) & 31; if (ra < 31) A_READ_MASK |= (1 << ra) }
        if (rd < 31) A_WRITE_MASK |= (1 << rd)
        return true
      }
      return false
    }
    return false
  }

  // 5. Scalar FP and Advanced SIMD (op0 = x111)
  if ((op0 & 0x7) === 0x7) {
    // Scalar Advanced SIMD: SCVTF/UCVTF, FCVTZS/FCVTZU, DUP element, ADD/SUB 64-bit
    if ((w & 0xdfbffc00) === 0x5e21d800 || (w & 0xdfbffc00) === 0x5ea1b800) return true
    if ((w & 0xffe0fc00) === 0x5e000400) return imm5Size((w >>> 16) & 31) >= 0
    if ((w & 0xdfe0fc00) === 0x5ee08400) return true

    // Vector Bitwise (AND/BIC/ORR/ORN/EOR/BSL/BIT/BIF), NOT/MVN, EXT
    if ((w & 0x9f20fc00) === 0x0e201c00) return true
    if ((w & 0xbffffc00) === 0x2e205800) return true
    if ((w & 0xbf208400) === 0x2e000000) return ((w >>> 30) & 1) === 1 || ((w >>> 11) & 15) < 8

    // Vector Copy: DUP elem, DUP general, INS general, INS elem, UMOV, SMOV
    if ((w & 0xbfe0fc00) === 0x0e000400) {
      const sz = imm5Size((w >>> 16) & 31)
      return sz >= 0 && (sz < 3 || ((w >>> 30) & 1) === 1)
    }
    if ((w & 0xbfe0fc00) === 0x0e000c00) {
      const sz = imm5Size((w >>> 16) & 31)
      if (sz < 0 || (sz === 3 && ((w >>> 30) & 1) === 0)) return false
      const rn = (w >>> 5) & 31; if (rn < 31) A_READ_MASK |= (1 << rn)
      return true
    }
    if ((w & 0xffe0fc00) === 0x4e001c00) {
      if (imm5Size((w >>> 16) & 31) < 0) return false
      const rn = (w >>> 5) & 31; if (rn < 31) A_READ_MASK |= (1 << rn)
      return true
    }
    if ((w & 0xffe08400) === 0x6e000400) return imm5Size((w >>> 16) & 31) >= 0
    if ((w & 0xbfe0fc00) === 0x0e003c00) { // UMOV
      const Q = (w >>> 30) & 1, sz = imm5Size((w >>> 16) & 31)
      if (sz < 0 || (Q === 0 ? sz > 2 : sz !== 3)) return false
      const rd = w & 31; if (rd < 31) A_WRITE_MASK |= (1 << rd)
      return true
    }
    if ((w & 0xbfe0fc00) === 0x0e002c00) { // SMOV
      const Q = (w >>> 30) & 1, sz = imm5Size((w >>> 16) & 31)
      if (sz < 0 || (Q === 0 ? sz > 1 : sz > 2)) return false
      const rd = w & 31; if (rd < 31) A_WRITE_MASK |= (1 << rd)
      return true
    }

    // Vector Modified Immediate (immh === 0) vs Shift by Immediate (immh !== 0)
    if ((w & 0x9f800000) === 0x0f000000) {
      const immh = (w >>> 19) & 15
      if (immh === 0) {
        if ((w & 0x9ff80c00) === 0x0f000400) {
          const Q = (w >>> 30) & 1, op = (w >>> 29) & 1, cmode = (w >>> 12) & 15
          return decodeAdvSimdImm(Q, op, cmode, (((w >>> 16) & 7) << 5) | ((w >>> 5) & 31)) !== null
        }
        return false
      }
      const Q = (w >>> 30) & 1, bits15_10 = (w >>> 10) & 63
      // SSHLL / USHLL (SXTL / UXTL)
      if (bits15_10 === 0x29 && immh <= 7) return true
      // SHL (U=0, bits15_10=0x15)
      if (((w >>> 29) & 1) === 0 && bits15_10 === 0x15 && (immh < 8 || Q === 1)) return true
      // SSHR / USHR (bits15_10=0x01)
      if (bits15_10 === 0x01 && (immh < 8 || Q === 1)) return true
      return false
    }

    // Vector Integer ADD/SUB, CMEQ/CMTST, CMEQ #0, ZIP/UZP/TRN
    if ((w & 0x9f20fc00) === 0x0e208400 || (w & 0x9f20fc00) === 0x0e208c00) {
      const sz = (w >>> 22) & 3
      return sz < 3 || ((w >>> 30) & 1) === 1
    }
    if ((w & 0xbf3ffc00) === 0x0e209800) {
      const sz = (w >>> 22) & 3
      return sz < 3 || ((w >>> 30) & 1) === 1
    }
    if ((w & 0xbf208c00) === 0x0e000800) {
      const op = (w >>> 12) & 7, sz = (w >>> 22) & 3
      return (op === 1 || op === 2 || op === 3 || op === 5 || op === 6 || op === 7) &&
        (sz < 3 || ((w >>> 30) & 1) === 1)
    }

    // Scalar Floating-Point
    if (((w >>> 28) & 1) === 1 && ((w >>> 30) & 1) === 0) {
      const ftype = (w >>> 22) & 3
      if (ftype > 1) return false
      const bit24 = (w >>> 24) & 1, bit21 = (w >>> 21) & 1
      if (bit24 === 0 && bit21 === 1) {
        const sub = (w >>> 10) & 3
        if (sub === 0) {
          const bits15_10 = (w >>> 10) & 0x3f
          if (bits15_10 === 0x00) {
            const sf = (w >>> 31) & 1, rmode = (w >>> 19) & 3, opc = (w >>> 16) & 7
            if (rmode === 0 && (opc === 2 || opc === 3)) {
              const rn = (w >>> 5) & 31; if (rn < 31) A_READ_MASK |= (1 << rn); return true
            }
            if ((opc === 0 || opc === 1) || (rmode === 0 && (opc === 4 || opc === 5))) {
              const rd = w & 31; if (rd < 31) A_WRITE_MASK |= (1 << rd); return true
            }
            if (rmode === 0 && opc === 6 && sf === ftype) {
              const rd = w & 31; if (rd < 31) A_WRITE_MASK |= (1 << rd); return true
            }
            if (rmode === 0 && opc === 7 && sf === ftype) {
              const rn = (w >>> 5) & 31; if (rn < 31) A_READ_MASK |= (1 << rn); return true
            }
            return false
          }
          if (((w >>> 31) & 1) !== 0) return false
          if ((bits15_10 & 0x1f) === 0x10) {
            const opc = (w >>> 15) & 63
            if (opc <= 5 || (opc >= 8 && opc <= 12) || opc === 14 || opc === 15) {
              if (opc === 4 && ftype !== 1) return false
              if (opc === 5 && ftype !== 0) return false
              return true
            }
            return false
          }
          if ((bits15_10 & 7) === 4 && ((w >>> 5) & 31) === 0) return true
          if (bits15_10 === 0x08 && (w & 7) === 0) { A_WRITE_NZCV = true; return true }
          return false
        }
        if (((w >>> 31) & 1) !== 0) return false
        if (sub === 1) { A_READ_NZCV = true; A_WRITE_NZCV = true; return true } // FCCMP / FCCMPE
        if (sub === 2) return ((w >>> 12) & 15) <= 8
        if (sub === 3) { A_READ_NZCV = true; return true }
      }
      if (bit24 === 1 && ((w >>> 31) & 1) === 0) return true
    }
    return false
  }
  return false
}

// =============================================================================
// Hoisted Zero-Allocation Compiler State & Emitter Helpers
// =============================================================================
const L_STATE = 0, L_BB = 1
const L_NZCV = 2, L_BUDGET = 3, L_EXEC = 4, L_BLKS = 5, L_EXIT = 6, L_TI0 = 7, L_TI1 = 8, L_TI2 = 9
const L_EXITPC = 10, L_T0 = 11, L_T1 = 12, L_T2 = 13, L_T3 = 14
const L_F0 = 15, L_F1 = 16
const L_S0 = 17, L_S1 = 18

const SCRATCH_BODY = new WasmBuf(16384)
const SCRATCH_MOD = new WasmBuf(16384)
const SCRATCH_CODE = new WasmBuf(16384)

// Flat scratch arrays for region discovery (zero per-region object/array allocations!)
const INSN_PC = new Float64Array(MAX_REGION_INSNS + 32)
const INSN_W = new Uint32Array(MAX_REGION_INSNS + 32)
const BLK_PC = new Float64Array(MAX_REGION_BLOCKS * 2)
const BLK_OFF = new Int32Array(MAX_REGION_BLOCKS * 2)
const BLK_LEN = new Int32Array(MAX_REGION_BLOCKS * 2)
const BLK_TERM = new Uint8Array(MAX_REGION_BLOCKS * 2)
const BLK_TGT = new Float64Array(MAX_REGION_BLOCKS * 2)
const BLK_FALL = new Float64Array(MAX_REGION_BLOCKS * 2)
const BLK_STUB_GOT = new Float64Array(MAX_REGION_BLOCKS * 2) // non-zero when BL/B targets a 3-insn Mach-O __stubs entry
const BLK_STUB_TGT = new Float64Array(MAX_REGION_BLOCKS * 2) // guarded S_CODE leaf target (when BL stub -> straight-line RET leaf)
const BLK_LEAF_OFF = new Int32Array(MAX_REGION_BLOCKS * 2)   // >= 0 when BL (or guarded stub) targets an inlined straight-line RET leaf
const BLK_LEAF_LEN = new Int32Array(MAX_REGION_BLOCKS * 2)
const LEAF_PC = new Float64Array(MAX_REGION_BLOCKS * MAX_LEAF_INLINE)
const LEAF_W = new Uint32Array(MAX_REGION_BLOCKS * MAX_LEAF_INLINE)
const QUEUE_PC = new Float64Array(MAX_REGION_BLOCKS * 2)
const ORDER_IDX = new Int32Array(MAX_REGION_BLOCKS * 2)
const OUT_PC = new Float64Array(MAX_REGION_BLOCKS * 2)
const REG_TO_LOCAL = new Int32Array(32)
const LOADED_REGS = new Int32Array(32)
const WRITTEN_REGS = new Int32Array(32)

// Epoch-stamped flat slot tables for [minPc .. minPc + 2*MAX_REGION_SPAN) (zero HeapNumber Set/Map hashing!)
const REGION_SLOTS = (MAX_REGION_SPAN * 2) >>> 2 // 4096 slots
const START_EPOCH = new Uint32Array(REGION_SLOTS)
const BY_PC_EPOCH = new Uint32Array(REGION_SLOTS)
const BY_PC_VAL = new Int32Array(REGION_SLOTS)
const OUT_EPOCH = new Uint32Array(REGION_SLOTS)
const OUT_VAL = new Int32Array(REGION_SLOTS)
let REGION_EPOCH = 0
let REGION_MIN_PC = 0
let REGION_MAX_PC = 0
let OUT_COUNT = 0

// Hoisted codegen helpers
function getReg64(b, r, sp31) {
  if (r === 31 && !sp31) { b.i64c(0); return }
  b.get(REG_TO_LOCAL[r])
}
function getReg32(b, r, sp31) {
  if (r === 31 && !sp31) { b.i32c(0); return }
  b.get(REG_TO_LOCAL[r]); b.u8(OP.I32_WRAP_I64)
}
function setReg64(b, r, sp31) {
  if (r === 31 && !sp31) { b.u8(OP.DROP); return }
  b.set(REG_TO_LOCAL[r])
}
function setReg32(b, r, sp31) {
  if (r === 31 && !sp31) { b.u8(OP.DROP); return }
  b.u8(OP.I64_EXTEND_I32_U); b.set(REG_TO_LOCAL[r])
}

function emitCond(b, cond) {
  const base = cond & 0xe
  if (base === 0xe) { b.i32c(1); return }
  switch (base) {
    case 0x0: b.get(L_NZCV); b.i32c(0x40000000); b.u8(OP.I32_AND); b.i32c(0); b.u8(OP.I32_NE); break
    case 0x2: b.get(L_NZCV); b.i32c(0x20000000); b.u8(OP.I32_AND); b.i32c(0); b.u8(OP.I32_NE); break
    case 0x4: b.get(L_NZCV); b.i32c(0); b.u8(OP.I32_LT_S); break
    case 0x6: b.get(L_NZCV); b.i32c(0x10000000); b.u8(OP.I32_AND); b.i32c(0); b.u8(OP.I32_NE); break
    case 0x8: b.get(L_NZCV); b.i32c(0x60000000); b.u8(OP.I32_AND); b.i32c(0x20000000); b.u8(OP.I32_EQ); break
    case 0xa: b.get(L_NZCV); b.get(L_NZCV); b.i32c(3); b.u8(OP.I32_SHL); b.u8(OP.I32_XOR); b.i32c(0); b.u8(OP.I32_GE_S); break
    case 0xc:
      b.get(L_NZCV); b.i32c(0x40000000); b.u8(OP.I32_AND); b.u8(OP.I32_EQZ)
      b.get(L_NZCV); b.get(L_NZCV); b.i32c(3); b.u8(OP.I32_SHL); b.u8(OP.I32_XOR); b.i32c(0); b.u8(OP.I32_GE_S)
      b.u8(OP.I32_AND)
      break
  }
  if (cond & 1) b.u8(OP.I32_EQZ)
}

function emitNZ64(b) {
  b.get(L_T2); b.i64c(0); b.u8(OP.I64_LT_S); b.i32c(31); b.u8(OP.I32_SHL)
  b.get(L_T2); b.u8(OP.I64_EQZ); b.i32c(30); b.u8(OP.I32_SHL)
  b.u8(OP.I32_OR); b.set(L_NZCV)
}
function emitNZ32(b) {
  b.get(L_TI2); b.i32c(0); b.u8(OP.I32_LT_S); b.i32c(31); b.u8(OP.I32_SHL)
  b.get(L_TI2); b.u8(OP.I32_EQZ); b.i32c(30); b.u8(OP.I32_SHL)
  b.u8(OP.I32_OR); b.set(L_NZCV)
}

function emitAddSubFlags64(b, isSub) {
  b.get(L_T2); b.i64c(0); b.u8(OP.I64_LT_S); b.i32c(31); b.u8(OP.I32_SHL)
  b.get(L_T2); b.u8(OP.I64_EQZ); b.i32c(30); b.u8(OP.I32_SHL); b.u8(OP.I32_OR)
  if (isSub) { b.get(L_T0); b.get(L_T1); b.u8(OP.I64_GE_U) }
  else { b.get(L_T2); b.get(L_T0); b.u8(OP.I64_LT_U) }
  b.i32c(29); b.u8(OP.I32_SHL); b.u8(OP.I32_OR)
  if (isSub) {
    b.get(L_T0); b.get(L_T1); b.u8(OP.I64_XOR)
    b.get(L_T0); b.get(L_T2); b.u8(OP.I64_XOR)
  } else {
    b.get(L_T0); b.get(L_T2); b.u8(OP.I64_XOR)
    b.get(L_T1); b.get(L_T2); b.u8(OP.I64_XOR)
  }
  b.u8(OP.I64_AND); b.i64c(0); b.u8(OP.I64_LT_S)
  b.i32c(28); b.u8(OP.I32_SHL); b.u8(OP.I32_OR)
  b.set(L_NZCV)
}

function emitAddSubFlags32(b, isSub) {
  b.get(L_TI2); b.i32c(0); b.u8(OP.I32_LT_S); b.i32c(31); b.u8(OP.I32_SHL)
  b.get(L_TI2); b.u8(OP.I32_EQZ); b.i32c(30); b.u8(OP.I32_SHL); b.u8(OP.I32_OR)
  if (isSub) { b.get(L_TI0); b.get(L_TI1); b.u8(OP.I32_GE_U) }
  else { b.get(L_TI2); b.get(L_TI0); b.u8(OP.I32_LT_U) }
  b.i32c(29); b.u8(OP.I32_SHL); b.u8(OP.I32_OR)
  if (isSub) {
    b.get(L_TI0); b.get(L_TI1); b.u8(OP.I32_XOR)
    b.get(L_TI0); b.get(L_TI2); b.u8(OP.I32_XOR)
  } else {
    b.get(L_TI0); b.get(L_TI2); b.u8(OP.I32_XOR)
    b.get(L_TI1); b.get(L_TI2); b.u8(OP.I32_XOR)
  }
  b.u8(OP.I32_AND); b.i32c(0); b.u8(OP.I32_LT_S)
  b.i32c(28); b.u8(OP.I32_SHL); b.u8(OP.I32_OR)
  b.set(L_NZCV)
}

function emitFpCompare(b, isD, vnOff, vmOff, isZero) {
  if (isD) {
    b.get(L_STATE); b.mem(OP.F64_LOAD, 3, vnOff); b.set(L_F0)
    if (isZero) { b.u8(OP.F64_CONST); b.bytes(F64_ZERO); b.set(L_F1) }
    else { b.get(L_STATE); b.mem(OP.F64_LOAD, 3, vmOff); b.set(L_F1) }
    b.get(L_F0); b.get(L_F1); b.u8(OP.F64_EQ)
    b.u2(OP.IF, I32); b.i32c(0x60000000)
    b.u8(OP.ELSE)
      b.get(L_F0); b.get(L_F1); b.u8(OP.F64_LT)
      b.u2(OP.IF, I32); b.i32c(0x80000000 | 0)
      b.u8(OP.ELSE)
        b.get(L_F0); b.get(L_F1); b.u8(OP.F64_GT)
        b.u2(OP.IF, I32); b.i32c(0x20000000)
        b.u8(OP.ELSE); b.i32c(0x30000000)
        b.u8(OP.END)
      b.u8(OP.END)
    b.u8(OP.END); b.set(L_NZCV)
  } else {
    b.get(L_STATE); b.mem(OP.F32_LOAD, 2, vnOff); b.set(L_S0)
    if (isZero) { b.u8(OP.F32_CONST); b.bytes(F32_ZERO); b.set(L_S1) }
    else { b.get(L_STATE); b.mem(OP.F32_LOAD, 2, vmOff); b.set(L_S1) }
    b.get(L_S0); b.get(L_S1); b.u8(OP.F32_EQ)
    b.u2(OP.IF, I32); b.i32c(0x60000000)
    b.u8(OP.ELSE)
      b.get(L_S0); b.get(L_S1); b.u8(OP.F32_LT)
      b.u2(OP.IF, I32); b.i32c(0x80000000 | 0)
      b.u8(OP.ELSE)
        b.get(L_S0); b.get(L_S1); b.u8(OP.F32_GT)
        b.u2(OP.IF, I32); b.i32c(0x20000000)
        b.u8(OP.ELSE); b.i32c(0x30000000)
        b.u8(OP.END)
      b.u8(OP.END)
    b.u8(OP.END); b.set(L_NZCV)
  }
}

function emitRoundTiesAway(b, isD) {
  if (isD) {
    b.tee(L_F0); b.u8(OP.F64_ABS); b.tee(L_F1); b.u8(OP.F64_TRUNC); b.set(L_F1)
    b.get(L_F0); b.u8(OP.F64_ABS); b.get(L_F1); b.u8(OP.F64_SUB)
    b.u8(OP.F64_CONST); b.bytes(F64_HALF); b.u8(OP.F64_GE)
    b.u2(OP.IF, F64); b.get(L_F1); b.u8(OP.F64_CONST); b.bytes(F64_ONE); b.u8(OP.F64_ADD)
    b.u8(OP.ELSE); b.get(L_F1); b.u8(OP.END)
    b.get(L_F0); b.u8(OP.F64_COPYSIGN)
  } else {
    b.tee(L_S0); b.u8(OP.F32_ABS); b.tee(L_S1); b.u8(OP.F32_TRUNC); b.set(L_S1)
    b.get(L_S0); b.u8(OP.F32_ABS); b.get(L_S1); b.u8(OP.F32_SUB)
    b.u8(OP.F32_CONST); b.bytes(F32_HALF); b.u8(OP.F32_GE)
    b.u2(OP.IF, F32); b.get(L_S1); b.u8(OP.F32_CONST); b.bytes(F32_ONE); b.u8(OP.F32_ADD)
    b.u8(OP.ELSE); b.get(L_S1); b.u8(OP.END)
    b.get(L_S0); b.u8(OP.F32_COPYSIGN)
  }
}

function emitShift64(b, shift, amt) {
  if (amt === 0) return
  b.i64c(amt)
  b.u8(shift === 0 ? OP.I64_SHL : (shift === 1 ? OP.I64_SHR_U : (shift === 2 ? OP.I64_SHR_S : OP.I64_ROTR)))
}
function emitShift32(b, shift, amt) {
  if (amt === 0) return
  b.i32c(amt)
  b.u8(shift === 0 ? OP.I32_SHL : (shift === 1 ? OP.I32_SHR_U : (shift === 2 ? OP.I32_SHR_S : OP.I32_ROTR)))
}
function emitExtend64(b, rm, opt, shift) {
  switch (opt) {
    case 0: getReg64(b, rm, false); b.i64c(0xff); b.u8(OP.I64_AND); break
    case 1: getReg64(b, rm, false); b.i64c(0xffff); b.u8(OP.I64_AND); break
    case 2: getReg32(b, rm, false); b.u8(OP.I64_EXTEND_I32_U); break
    case 3: getReg64(b, rm, false); break
    case 4: getReg64(b, rm, false); b.u8(OP.I64_EXTEND8_S); break
    case 5: getReg64(b, rm, false); b.u8(OP.I64_EXTEND16_S); break
    case 6: getReg64(b, rm, false); b.u8(OP.I64_EXTEND32_S); break
    case 7: getReg64(b, rm, false); break
  }
  if (shift) { b.i64c(shift); b.u8(OP.I64_SHL) }
}
function emitExtend32(b, rm, opt, shift) {
  switch (opt) {
    case 0: getReg32(b, rm, false); b.i32c(0xff); b.u8(OP.I32_AND); break
    case 1: getReg32(b, rm, false); b.i32c(0xffff); b.u8(OP.I32_AND); break
    case 2: case 3: getReg32(b, rm, false); break
    case 4: getReg32(b, rm, false); b.u8(OP.I32_EXTEND8_S); break
    case 5: getReg32(b, rm, false); b.u8(OP.I32_EXTEND16_S); break
    case 6: case 7: getReg32(b, rm, false); break
  }
  if (shift) { b.i32c(shift); b.u8(OP.I32_SHL) }
}

function emitSplat64(b, sz) {
  // Top of stack: i64 containing unsigned element (masked for sz=0/1/2). Result: 64-bit splat.
  if (sz === 0) { b.i64c(0xff); b.u8(OP.I64_AND); b.i64c(0x0101010101010101n); b.u8(OP.I64_MUL) }
  else if (sz === 1) { b.i64c(0xffff); b.u8(OP.I64_AND); b.i64c(0x0001000100010001n); b.u8(OP.I64_MUL) }
  else if (sz === 2) { b.i64c(0xffffffff); b.u8(OP.I64_AND); b.i64c(0x0000000100000001n); b.u8(OP.I64_MUL) }
}

function emitAccountBlock(b, count, blkDelta = 1) {
  if (count > 0) {
    b.get(L_EXEC); b.i32c(count); b.u8(OP.I32_ADD); b.set(L_EXEC)
    b.get(L_BLKS); b.i32c(blkDelta); b.u8(OP.I32_ADD); b.set(L_BLKS)
  }
}

function emitBailAt(b, ipc, ii, depthDone) {
  if (ii > 0) emitAccountBlock(b, ii)
  b.i64c(ipc); b.set(L_EXITPC)
  b.i32c(EXIT_BAILOUT); b.set(L_EXIT)
  b.br(depthDone)
}

function emitTranslate(b, fnAddr, sz, ipc, ii, depthDone) {
  b.get(L_STATE); b.get(L_T0); b.i32c(sz)
  b.call(fnAddr)
  b.tee(L_TI0)
  b.u8(OP.I32_EQZ)
  b.u2(OP.IF, VOID)
    emitBailAt(b, ipc, ii, depthDone + 1)
  b.u8(OP.END)
}

// Store with zero fast-path overhead and cold 1 MiB heap chunk-straddle commit via OFF_STRADDLE + fnWF.
function emitStoreWithStraddle(b, fnW, fnWF, sz, ipc, ii, depthDone, emitStoreAt) {
  if (sz <= 1) {
    emitTranslate(b, fnW, sz, ipc, ii, depthDone)
    emitStoreAt(L_TI0, 0)
    return
  }
  b.get(L_STATE); b.get(L_T0); b.i32c(sz)
  b.call(fnW)
  b.tee(L_TI0)
  b.u8(OP.I32_EQZ)
  b.u2(OP.IF, VOID)
    emitStoreAt(L_STATE, OFF_STRADDLE)
    b.get(L_STATE); b.get(L_T0); b.i32c(sz)
    b.call(fnWF)
    b.u8(OP.I32_EQZ)
    b.u2(OP.IF, VOID)
      emitBailAt(b, ipc, ii, depthDone + 2)
    b.u8(OP.END)
  b.u8(OP.ELSE)
    emitStoreAt(L_TI0, 0)
  b.u8(OP.END)
}

// RMW atomic with zero fast-path overhead and cold 1 MiB heap chunk-straddle read/modify/commit.
function emitRmwWithStraddle(b, fnR, fnW, fnWF, sz, ipc, ii, depthDone, emitRmwAt) {
  if (sz <= 1) {
    emitTranslate(b, fnW, sz, ipc, ii, depthDone)
    emitRmwAt(L_TI0, 0, false)
    return
  }
  b.get(L_STATE); b.get(L_T0); b.i32c(sz)
  b.call(fnW)
  b.tee(L_TI0)
  b.u8(OP.I32_EQZ)
  b.u2(OP.IF, VOID)
    b.get(L_STATE); b.get(L_T0); b.i32c(sz)
    b.call(fnR)
    b.get(L_STATE); b.i32c(OFF_STRADDLE); b.u8(OP.I32_ADD)
    b.u8(OP.I32_NE)
    b.u2(OP.IF, VOID)
      emitBailAt(b, ipc, ii, depthDone + 2)
    b.u8(OP.END)
    emitRmwAt(L_STATE, OFF_STRADDLE, true)
  b.u8(OP.ELSE)
    emitRmwAt(L_TI0, 0, false)
  b.u8(OP.END)
}

function emitGoto(b, targetPc, blkPc, N, depthLoop, depthDone) {
  let tidx = -1
  if (targetPc >= REGION_MIN_PC && targetPc < REGION_MAX_PC && (targetPc & 3) === 0) {
    const slot = (targetPc - REGION_MIN_PC) >>> 2
    if (OUT_EPOCH[slot] === REGION_EPOCH) tidx = OUT_VAL[slot]
  }
  if (tidx >= 0) {
    if (targetPc <= blkPc) {
      b.get(L_EXEC); b.get(L_BUDGET); b.u8(OP.I32_GE_S)
      b.u2(OP.IF, VOID)
        b.i64c(targetPc); b.set(L_EXITPC)
        b.i32c(EXIT_BUDGET); b.set(L_EXIT)
        b.br(depthDone + 1)
      b.u8(OP.END)
    }
    if (N > 1) { b.i32c(tidx); b.set(L_BB) }
    b.br(depthLoop)
  } else {
    b.i64c(targetPc); b.set(L_EXITPC)
    b.i32c(EXIT_DISPATCH); b.set(L_EXIT)
    b.br(depthDone)
  }
}

// =============================================================================
// Split Per-Category Instruction Emitters (TurboFan-friendly function sizes!)
// =============================================================================

function emitDpImm(b, w, pc) {
  const op = (w >>> 23) & 7
  if (op <= 1) { // ADR / ADRP
    const rd = w & 31
    if (rd !== 31) {
      const imm21 = sext((((w >>> 5) & 0x7ffff) << 2) | ((w >>> 29) & 3), 21)
      const val = ((w >>> 31) & 1)
        ? (Math.floor(pc / 4096) * 4096 + imm21 * 4096)
        : (pc + imm21)
      b.i64c(val); setReg64(b, rd, false)
    }
    return
  }
  if (op === 2) { // ADD/SUB imm
    const sf = (w >>> 31) & 1, isSub = (w >>> 30) & 1, S = (w >>> 29) & 1
    const imm = ((w >>> 10) & 0xfff) << (((w >>> 22) & 1) ? 12 : 0)
    const rn = (w >>> 5) & 31, rd = w & 31
    if (sf) {
      if (S) {
        getReg64(b, rn, true); b.tee(L_T0)
        b.i64c(imm); b.tee(L_T1)
        b.u8(isSub ? OP.I64_SUB : OP.I64_ADD); b.tee(L_T2)
        setReg64(b, rd, false); emitAddSubFlags64(b, isSub)
      } else {
        getReg64(b, rn, true); b.i64c(imm)
        b.u8(isSub ? OP.I64_SUB : OP.I64_ADD); setReg64(b, rd, true)
      }
    } else {
      if (S) {
        getReg32(b, rn, true); b.tee(L_TI0)
        b.i32c(imm); b.tee(L_TI1)
        b.u8(isSub ? OP.I32_SUB : OP.I32_ADD); b.tee(L_TI2)
        setReg32(b, rd, false); emitAddSubFlags32(b, isSub)
      } else {
        getReg32(b, rn, true); b.i32c(imm)
        b.u8(isSub ? OP.I32_SUB : OP.I32_ADD); setReg32(b, rd, true)
      }
    }
    return
  }
  if (op === 4) { // Logical imm
    const sf = (w >>> 31) & 1, opc = (w >>> 29) & 3, Nbit = (w >>> 22) & 1
    const rn = (w >>> 5) & 31, rd = w & 31
    const { wmask } = decodeBitMasksCached(Nbit, (w >>> 10) & 63, (w >>> 16) & 63, true, sf === 1)
    if (sf) {
      getReg64(b, rn, false); b.i64c(wmask)
      b.u8(opc === 1 ? OP.I64_OR : (opc === 2 ? OP.I64_XOR : OP.I64_AND))
      if (opc === 3) { b.tee(L_T2); setReg64(b, rd, false); emitNZ64(b) }
      else setReg64(b, rd, true)
    } else {
      getReg32(b, rn, false); b.i32c(Number(wmask) | 0)
      b.u8(opc === 1 ? OP.I32_OR : (opc === 2 ? OP.I32_XOR : OP.I32_AND))
      if (opc === 3) { b.tee(L_TI2); setReg32(b, rd, false); emitNZ32(b) }
      else setReg32(b, rd, true)
    }
    return
  }
  if (op === 5) { // MOVN / MOVZ / MOVK
    const sf = (w >>> 31) & 1, opc = (w >>> 29) & 3, hw = (w >>> 21) & 3, rd = w & 31
    if (rd === 31) return
    const imm16 = (w >>> 5) & 0xffff
    const shift = hw * 16
    if (opc === 2) {
      if (hw < 2) b.i64c(imm16 * (hw === 0 ? 1 : 65536))
      else b.i64c(BigInt(imm16) << BigInt(shift))
      setReg64(b, rd, false)
    } else if (opc === 0) {
      let v = ~(BigInt(imm16) << BigInt(shift))
      if (!sf) v &= 0xffffffffn
      b.i64c(v); setReg64(b, rd, false)
    } else {
      const sBig = BigInt(shift)
      const clearMask = ~(0xffffn << sBig) & (sf ? 0xffffffffffffffffn : 0xffffffffn)
      getReg64(b, rd, false); b.i64c(clearMask); b.u8(OP.I64_AND)
      if (imm16 !== 0) { b.i64c(BigInt(imm16) << sBig); b.u8(OP.I64_OR) }
      setReg64(b, rd, false)
    }
    return
  }
  if (op === 6) { // SBFM / BFM / UBFM
    const sf = (w >>> 31) & 1, opc = (w >>> 29) & 3, Nbit = (w >>> 22) & 1
    const immr = (w >>> 16) & 63, imms = (w >>> 10) & 63
    const rn = (w >>> 5) & 31, rd = w & 31
    if (rd === 31) return
    const maxBit = sf ? 63 : 31
    if (opc === 2 && imms === maxBit) {
      if (sf) { getReg64(b, rn, false); if (immr) { b.i64c(immr); b.u8(OP.I64_SHR_U) } setReg64(b, rd, false) }
      else { getReg32(b, rn, false); if (immr) { b.i32c(immr); b.u8(OP.I32_SHR_U) } setReg32(b, rd, false) }
      return
    }
    if (opc === 2 && imms + 1 === immr) {
      const sh = (maxBit + 1) - immr
      if (sf) { getReg64(b, rn, false); b.i64c(sh); b.u8(OP.I64_SHL); setReg64(b, rd, false) }
      else { getReg32(b, rn, false); b.i32c(sh); b.u8(OP.I32_SHL); setReg32(b, rd, false) }
      return
    }
    if (opc === 0 && imms === maxBit) {
      if (sf) { getReg64(b, rn, false); if (immr) { b.i64c(immr); b.u8(OP.I64_SHR_S) } setReg64(b, rd, false) }
      else { getReg32(b, rn, false); if (immr) { b.i32c(immr); b.u8(OP.I32_SHR_S) } setReg32(b, rd, false) }
      return
    }
    if (opc === 2 && imms >= immr) {
      const width = imms - immr + 1
      if (sf) {
        getReg64(b, rn, false); if (immr) { b.i64c(immr); b.u8(OP.I64_SHR_U) }
        b.i64c(width <= 30 ? ((1 << width) - 1) : ((1n << BigInt(width)) - 1n)); b.u8(OP.I64_AND); setReg64(b, rd, false)
      } else {
        getReg32(b, rn, false); if (immr) { b.i32c(immr); b.u8(OP.I32_SHR_U) }
        b.i32c(width === 32 ? -1 : ((1 << width) - 1)); b.u8(OP.I32_AND); setReg32(b, rd, false)
      }
      return
    }
    if (opc === 0 && immr === 0 && (imms === 7 || imms === 15 || (sf && imms === 31))) {
      if (sf) {
        getReg64(b, rn, false)
        b.u8(imms === 7 ? OP.I64_EXTEND8_S : (imms === 15 ? OP.I64_EXTEND16_S : OP.I64_EXTEND32_S))
        setReg64(b, rd, false)
      } else {
        getReg32(b, rn, false)
        b.u8(imms === 7 ? OP.I32_EXTEND8_S : OP.I32_EXTEND16_S)
        setReg32(b, rd, false)
      }
      return
    }
    const { wmask, tmask } = decodeBitMasksCached(Nbit, imms, immr, false, sf === 1)
    if (sf) {
      getReg64(b, rn, false); b.tee(L_T0)
      if (immr) { b.i64c(immr); b.u8(OP.I64_ROTR) }
      b.i64c(wmask); b.u8(OP.I64_AND)
      if (opc === 1) {
        getReg64(b, rd, false); b.i64c(~wmask); b.u8(OP.I64_AND); b.u8(OP.I64_OR)
        b.i64c(tmask); b.u8(OP.I64_AND)
        getReg64(b, rd, false); b.i64c(~tmask); b.u8(OP.I64_AND); b.u8(OP.I64_OR)
      } else if (opc === 2) {
        b.i64c(tmask); b.u8(OP.I64_AND)
      } else {
        b.i64c(tmask); b.u8(OP.I64_AND)
        b.get(L_T0); b.i64c(63 - imms); b.u8(OP.I64_SHL); b.i64c(63); b.u8(OP.I64_SHR_S)
        b.i64c(~tmask); b.u8(OP.I64_AND); b.u8(OP.I64_OR)
      }
      setReg64(b, rd, false)
    } else {
      const wm = Number(wmask) | 0, tm = Number(tmask) | 0
      getReg32(b, rn, false); b.tee(L_TI0)
      if (immr) { b.i32c(immr); b.u8(OP.I32_ROTR) }
      b.i32c(wm); b.u8(OP.I32_AND)
      if (opc === 1) {
        getReg32(b, rd, false); b.i32c(~wm); b.u8(OP.I32_AND); b.u8(OP.I32_OR)
        b.i32c(tm); b.u8(OP.I32_AND)
        getReg32(b, rd, false); b.i32c(~tm); b.u8(OP.I32_AND); b.u8(OP.I32_OR)
      } else if (opc === 2) {
        b.i32c(tm); b.u8(OP.I32_AND)
      } else {
        b.i32c(tm); b.u8(OP.I32_AND)
        b.get(L_TI0); b.i32c(31 - imms); b.u8(OP.I32_SHL); b.i32c(31); b.u8(OP.I32_SHR_S)
        b.i32c(~tm); b.u8(OP.I32_AND); b.u8(OP.I32_OR)
      }
      setReg32(b, rd, false)
    }
    return
  }
  if (op === 7) { // EXTR
    const sf = (w >>> 31) & 1, rm = (w >>> 16) & 31, imms = (w >>> 10) & 63
    const rn = (w >>> 5) & 31, rd = w & 31
    if (rd === 31) return
    if (imms === 0) {
      if (sf) { getReg64(b, rm, false); setReg64(b, rd, false) } else { getReg32(b, rm, false); setReg32(b, rd, false) }
    } else if (rn === rm) {
      if (sf) { getReg64(b, rn, false); b.i64c(imms); b.u8(OP.I64_ROTR); setReg64(b, rd, false) }
      else { getReg32(b, rn, false); b.i32c(imms); b.u8(OP.I32_ROTR); setReg32(b, rd, false) }
    } else if (sf) {
      getReg64(b, rm, false); b.i64c(imms); b.u8(OP.I64_SHR_U)
      getReg64(b, rn, false); b.i64c(64 - imms); b.u8(OP.I64_SHL)
      b.u8(OP.I64_OR); setReg64(b, rd, false)
    } else {
      getReg32(b, rm, false); b.i32c(imms); b.u8(OP.I32_SHR_U)
      getReg32(b, rn, false); b.i32c(32 - imms); b.u8(OP.I32_SHL)
      b.u8(OP.I32_OR); setReg32(b, rd, false)
    }
  }
}

function emitLdSt(b, w, pc, ii, fnR, fnW, fnWF, depthDone) {
  const op1 = (w >>> 28) & 3, V = (w >>> 26) & 1, op2 = (w >>> 24) & 3

  if (op1 === 0 && V === 0 && op2 === 0) { // Exclusive / Acquire / Release / Pair Exclusive / LSE CAS
    const size = (w >>> 30) & 3, o2 = (w >>> 23) & 1, L = (w >>> 22) & 1, o1 = (w >>> 21) & 1
    const rs = (w >>> 16) & 31, rt2 = (w >>> 10) & 31, rn = (w >>> 5) & 31, rt = w & 31
    if (o1 === 0) {
      getReg64(b, rn, true); b.set(L_T0)
      if (L) {
        emitTranslate(b, fnR, 1 << size, pc, ii, depthDone)
        b.get(L_TI0)
        b.mem(size === 0 ? OP.I64_LOAD8_U : (size === 1 ? OP.I64_LOAD16_U : (size === 2 ? OP.I64_LOAD32_U : OP.I64_LOAD)), 0, 0)
        setReg64(b, rt, false)
      } else {
        const stOp = size === 0 ? OP.I64_STORE8 : (size === 1 ? OP.I64_STORE16 : (size === 2 ? OP.I64_STORE32 : OP.I64_STORE))
        emitStoreWithStraddle(b, fnW, fnWF, 1 << size, pc, ii, depthDone, (base, off) => {
          b.get(base); getReg64(b, rt, false); b.mem(stOp, 0, off)
        })
        if (o2 === 0) { b.i32c(0); setReg32(b, rs, false) }
      }
      return
    }
    if (o2 === 0) { // LDXP / LDAXP / STXP / STLXP
      const elemBytes = size === 3 ? 8 : 4
      getReg64(b, rn, true); b.set(L_T0)
      if (L) {
        emitTranslate(b, fnR, elemBytes * 2, pc, ii, depthDone)
        const ldOp = size === 3 ? OP.I64_LOAD : OP.I64_LOAD32_U
        b.get(L_TI0); b.mem(ldOp, 0, 0); b.set(L_T1)
        b.get(L_TI0); b.mem(ldOp, 0, elemBytes); b.set(L_T2)
        b.get(L_T1); setReg64(b, rt, false)
        b.get(L_T2); setReg64(b, rt2, false)
      } else {
        const stOp = size === 3 ? OP.I64_STORE : OP.I64_STORE32
        emitStoreWithStraddle(b, fnW, fnWF, elemBytes * 2, pc, ii, depthDone, (base, off) => {
          b.get(base); getReg64(b, rt, false); b.mem(stOp, 0, off)
          b.get(base); getReg64(b, rt2, false); b.mem(stOp, 0, off + elemBytes)
        })
        b.i32c(0); setReg32(b, rs, false)
      }
      return
    }
    // LSE CAS / CASA / CASL / CASAL
    const ldOp = size === 0 ? OP.I64_LOAD8_U : (size === 1 ? OP.I64_LOAD16_U : (size === 2 ? OP.I64_LOAD32_U : OP.I64_LOAD))
    const stOp = size === 0 ? OP.I64_STORE8 : (size === 1 ? OP.I64_STORE16 : (size === 2 ? OP.I64_STORE32 : OP.I64_STORE))
    const sz = 1 << size
    getReg64(b, rn, true); b.set(L_T0)
    emitRmwWithStraddle(b, fnR, fnW, fnWF, sz, pc, ii, depthDone, (base, off, isStraddle) => {
      b.get(base); b.mem(ldOp, 0, off); b.tee(L_T1)
      getReg64(b, rs, false)
      if (size === 0) { b.i64c(0xff); b.u8(OP.I64_AND) }
      else if (size === 1) { b.i64c(0xffff); b.u8(OP.I64_AND) }
      else if (size === 2) { b.i64c(0xffffffff); b.u8(OP.I64_AND) }
      b.u8(OP.I64_EQ)
      b.u2(OP.IF, VOID)
        b.get(base); getReg64(b, rt, false); b.mem(stOp, 0, off)
        if (isStraddle) { b.get(L_STATE); b.get(L_T0); b.i32c(sz); b.call(fnWF); b.u8(OP.DROP) }
      b.u8(OP.END)
    })
    b.get(L_T1); setReg64(b, rs, false)
    return
  }

  if (op1 === 0 && V === 1 && op2 === 1) { // LD1 {Vt.D}[Q], [Xn] & LD1R {Vt.<T>}, [Xn]
    const Q = (w >>> 30) & 1, rn = (w >>> 5) & 31, rt = w & 31, vOff = OFF_V + rt * 16
    getReg64(b, rn, true); b.set(L_T0)
    if ((w & 0xbffffc00) === 0x0d408400) { // LD1 {Vt.D}[Q], [Xn]
      emitTranslate(b, fnR, 8, pc, ii, depthDone)
      b.get(L_STATE); b.get(L_TI0); b.mem(OP.I64_LOAD, 0, 0); b.mem(OP.I64_STORE, 3, vOff + Q * 8)
    } else { // LD1R {Vt.<T>}, [Xn]
      const sz = (w >>> 10) & 3
      emitTranslate(b, fnR, 1 << sz, pc, ii, depthDone)
      b.get(L_TI0)
      b.mem(sz === 0 ? OP.I64_LOAD8_U : (sz === 1 ? OP.I64_LOAD16_U : (sz === 2 ? OP.I64_LOAD32_U : OP.I64_LOAD)), 0, 0)
      emitSplat64(b, sz); b.set(L_T1)
      b.get(L_STATE); b.get(L_T1); b.mem(OP.I64_STORE, 3, vOff)
      b.get(L_STATE); if (Q) b.get(L_T1); else b.i64c(0); b.mem(OP.I64_STORE, 3, vOff + 8)
    }
    return
  }

  if (op1 === 1 && op2 === 0) { // LDR literal
    const opc = (w >>> 30) & 3, rt = w & 31
    if (!V && opc === 3) return
    const addr = pc + sext((w >>> 5) & 0x7ffff, 19) * 4
    b.i64c(addr); b.set(L_T0)
    emitTranslate(b, fnR, V ? (4 << opc) : (opc === 1 ? 8 : 4), pc, ii, depthDone)
    if (!V) {
      b.get(L_TI0)
      b.mem(opc === 0 ? OP.I64_LOAD32_U : (opc === 1 ? OP.I64_LOAD : OP.I64_LOAD32_S), 0, 0)
      setReg64(b, rt, false)
    } else {
      const vOff = OFF_V + rt * 16
      if (opc === 0) {
        b.get(L_STATE); b.get(L_TI0); b.mem(OP.I64_LOAD32_U, 0, 0); b.mem(OP.I64_STORE, 3, vOff)
        b.get(L_STATE); b.i64c(0); b.mem(OP.I64_STORE, 3, vOff + 8)
      } else if (opc === 1) {
        b.get(L_STATE); b.get(L_TI0); b.mem(OP.I64_LOAD, 0, 0); b.mem(OP.I64_STORE, 3, vOff)
        b.get(L_STATE); b.i64c(0); b.mem(OP.I64_STORE, 3, vOff + 8)
      } else {
        b.get(L_STATE); b.get(L_TI0); b.mem(OP.I64_LOAD, 0, 0); b.mem(OP.I64_STORE, 3, vOff)
        b.get(L_STATE); b.get(L_TI0); b.mem(OP.I64_LOAD, 0, 8); b.mem(OP.I64_STORE, 3, vOff + 8)
      }
    }
    return
  }

  if (op1 === 2) { // LDP / STP / LDPSW / LDNP / STNP
    const opc = (w >>> 30) & 3, mode = (w >>> 23) & 3, L = (w >>> 22) & 1
    const imm7 = sext((w >>> 15) & 0x7f, 7)
    const rt2 = (w >>> 10) & 31, rn = (w >>> 5) & 31, rt = w & 31
    const elemBytes = V ? (4 << opc) : (opc === 2 ? 8 : 4)
    const offset = imm7 * elemBytes
    getReg64(b, rn, true)
    if (mode !== 1 && offset !== 0) { b.i64c(offset); b.u8(OP.I64_ADD) }
    b.set(L_T0)
    if (L) {
      emitTranslate(b, fnR, elemBytes * 2, pc, ii, depthDone)
      if (!V) {
        const ldOp = opc === 0 ? OP.I64_LOAD32_U : (opc === 1 ? OP.I64_LOAD32_S : OP.I64_LOAD)
        b.get(L_TI0); b.mem(ldOp, 0, 0); b.set(L_T1)
        b.get(L_TI0); b.mem(ldOp, 0, elemBytes); b.set(L_T2)
        if (mode === 1) { getReg64(b, rn, true); b.i64c(offset); b.u8(OP.I64_ADD); setReg64(b, rn, true) }
        else if (mode === 3) { b.get(L_T0); setReg64(b, rn, true) }
        b.get(L_T1); setReg64(b, rt, false)
        b.get(L_T2); setReg64(b, rt2, false)
      } else {
        const v1 = OFF_V + rt * 16, v2 = OFF_V + rt2 * 16
        if (opc === 0) {
          b.get(L_TI0); b.mem(OP.I64_LOAD32_U, 0, 0); b.set(L_T1)
          b.get(L_TI0); b.mem(OP.I64_LOAD32_U, 0, 4); b.set(L_T2)
          b.get(L_STATE); b.get(L_T1); b.mem(OP.I64_STORE, 3, v1)
          b.get(L_STATE); b.i64c(0); b.mem(OP.I64_STORE, 3, v1 + 8)
          b.get(L_STATE); b.get(L_T2); b.mem(OP.I64_STORE, 3, v2)
          b.get(L_STATE); b.i64c(0); b.mem(OP.I64_STORE, 3, v2 + 8)
        } else if (opc === 1) {
          b.get(L_TI0); b.mem(OP.I64_LOAD, 0, 0); b.set(L_T1)
          b.get(L_TI0); b.mem(OP.I64_LOAD, 0, 8); b.set(L_T2)
          b.get(L_STATE); b.get(L_T1); b.mem(OP.I64_STORE, 3, v1)
          b.get(L_STATE); b.i64c(0); b.mem(OP.I64_STORE, 3, v1 + 8)
          b.get(L_STATE); b.get(L_T2); b.mem(OP.I64_STORE, 3, v2)
          b.get(L_STATE); b.i64c(0); b.mem(OP.I64_STORE, 3, v2 + 8)
        } else {
          b.get(L_STATE); b.get(L_TI0); b.mem(OP.I64_LOAD, 0, 0); b.mem(OP.I64_STORE, 3, v1)
          b.get(L_STATE); b.get(L_TI0); b.mem(OP.I64_LOAD, 0, 8); b.mem(OP.I64_STORE, 3, v1 + 8)
          b.get(L_STATE); b.get(L_TI0); b.mem(OP.I64_LOAD, 0, 16); b.mem(OP.I64_STORE, 3, v2)
          b.get(L_STATE); b.get(L_TI0); b.mem(OP.I64_LOAD, 0, 24); b.mem(OP.I64_STORE, 3, v2 + 8)
        }
        if (mode === 1) { getReg64(b, rn, true); b.i64c(offset); b.u8(OP.I64_ADD); setReg64(b, rn, true) }
        else if (mode === 3) { b.get(L_T0); setReg64(b, rn, true) }
      }
    } else {
      emitStoreWithStraddle(b, fnW, fnWF, elemBytes * 2, pc, ii, depthDone, (base, off) => {
        if (!V) {
          const stOp = opc === 2 ? OP.I64_STORE : OP.I64_STORE32
          b.get(base); getReg64(b, rt, false); b.mem(stOp, 0, off)
          b.get(base); getReg64(b, rt2, false); b.mem(stOp, 0, off + elemBytes)
        } else {
          const v1 = OFF_V + rt * 16, v2 = OFF_V + rt2 * 16
          if (opc === 0) {
            b.get(base); b.get(L_STATE); b.mem(OP.I32_LOAD, 2, v1); b.mem(OP.I32_STORE, 0, off)
            b.get(base); b.get(L_STATE); b.mem(OP.I32_LOAD, 2, v2); b.mem(OP.I32_STORE, 0, off + 4)
          } else if (opc === 1) {
            b.get(base); b.get(L_STATE); b.mem(OP.I64_LOAD, 3, v1); b.mem(OP.I64_STORE, 0, off)
            b.get(base); b.get(L_STATE); b.mem(OP.I64_LOAD, 3, v2); b.mem(OP.I64_STORE, 0, off + 8)
          } else {
            b.get(base); b.get(L_STATE); b.mem(OP.I64_LOAD, 3, v1); b.mem(OP.I64_STORE, 0, off)
            b.get(base); b.get(L_STATE); b.mem(OP.I64_LOAD, 3, v1 + 8); b.mem(OP.I64_STORE, 0, off + 8)
            b.get(base); b.get(L_STATE); b.mem(OP.I64_LOAD, 3, v2); b.mem(OP.I64_STORE, 0, off + 16)
            b.get(base); b.get(L_STATE); b.mem(OP.I64_LOAD, 3, v2 + 8); b.mem(OP.I64_STORE, 0, off + 24)
          }
        }
      })
      if (mode === 1) { getReg64(b, rn, true); b.i64c(offset); b.u8(OP.I64_ADD); setReg64(b, rn, true) }
      else if (mode === 3) { b.get(L_T0); setReg64(b, rn, true) }
    }
    return
  }

  if (op1 === 3) { // Single-register Load/Store & LSE Atomics
    const size = (w >>> 30) & 3, opc = (w >>> 22) & 3
    if (!V && ((w >>> 24) & 1) === 0 && ((w >>> 21) & 1) === 1 && ((w >>> 10) & 3) === 0) {
      // LSE Atomic: LDADD/LDCLR/LDEOR/LDSET/SWP
      const o3 = (w >>> 15) & 1, aopc = (w >>> 12) & 7
      const rs = (w >>> 16) & 31, rn = (w >>> 5) & 31, rt = w & 31
      const ldOp = size === 0 ? OP.I64_LOAD8_U : (size === 1 ? OP.I64_LOAD16_U : (size === 2 ? OP.I64_LOAD32_U : OP.I64_LOAD))
      const stOp = size === 0 ? OP.I64_STORE8 : (size === 1 ? OP.I64_STORE16 : (size === 2 ? OP.I64_STORE32 : OP.I64_STORE))
      const sz = 1 << size
      getReg64(b, rn, true); b.set(L_T0)
      emitRmwWithStraddle(b, fnR, fnW, fnWF, sz, pc, ii, depthDone, (base, off, isStraddle) => {
        b.get(base); b.mem(ldOp, 0, off); b.set(L_T1)
        b.get(base)
        if (o3 === 1) {
          getReg64(b, rs, false)
        } else if (aopc === 0) {
          b.get(L_T1); getReg64(b, rs, false); b.u8(OP.I64_ADD)
        } else if (aopc === 1) {
          b.get(L_T1); getReg64(b, rs, false); b.i64c(-1); b.u8(OP.I64_XOR); b.u8(OP.I64_AND)
        } else if (aopc === 2) {
          b.get(L_T1); getReg64(b, rs, false); b.u8(OP.I64_XOR)
        } else {
          b.get(L_T1); getReg64(b, rs, false); b.u8(OP.I64_OR)
        }
        b.mem(stOp, 0, off)
        if (isStraddle) { b.get(L_STATE); b.get(L_T0); b.i32c(sz); b.call(fnWF); b.u8(OP.DROP) }
      })
      b.get(L_T1); setReg64(b, rt, false)
      return
    }
    if (!V && size === 3 && opc === 2) return
    const scale = V ? (((opc & 2) << 1) | size) : size
    const isLoad = V ? (opc & 1) === 1 : opc !== 0
    const rn = (w >>> 5) & 31, rt = w & 31
    let wbMode = 0, wbImm = 0

    if ((w >>> 24) & 1) {
      const uoff = ((w >>> 10) & 0xfff) << scale
      getReg64(b, rn, true)
      if (uoff) { b.i64c(uoff); b.u8(OP.I64_ADD) }
      b.set(L_T0)
    } else if (((w >>> 21) & 1) === 1) {
      getReg64(b, rn, true)
      emitExtend64(b, (w >>> 16) & 31, (w >>> 13) & 7, ((w >>> 12) & 1) ? scale : 0)
      b.u8(OP.I64_ADD); b.set(L_T0)
    } else {
      wbMode = (w >>> 10) & 3
      wbImm = sext((w >>> 12) & 0x1ff, 9)
      getReg64(b, rn, true)
      if (wbMode !== 1 && wbImm !== 0) { b.i64c(wbImm); b.u8(OP.I64_ADD) }
      b.set(L_T0)
    }

    if (isLoad) {
      emitTranslate(b, fnR, 1 << scale, pc, ii, depthDone)
      if (!V) {
        b.get(L_TI0)
        if (size === 0) {
          if (opc === 1) b.mem(OP.I64_LOAD8_U, 0, 0)
          else if (opc === 2) b.mem(OP.I64_LOAD8_S, 0, 0)
          else { b.mem(OP.I32_LOAD8_S, 0, 0); b.u8(OP.I64_EXTEND_I32_U) }
        } else if (size === 1) {
          if (opc === 1) b.mem(OP.I64_LOAD16_U, 0, 0)
          else if (opc === 2) b.mem(OP.I64_LOAD16_S, 0, 0)
          else { b.mem(OP.I32_LOAD16_S, 0, 0); b.u8(OP.I64_EXTEND_I32_U) }
        } else if (size === 2) {
          b.mem(opc === 1 ? OP.I64_LOAD32_U : OP.I64_LOAD32_S, 0, 0)
        } else b.mem(OP.I64_LOAD, 0, 0)
        b.set(L_T1)
        if (wbMode === 1) { getReg64(b, rn, true); b.i64c(wbImm); b.u8(OP.I64_ADD); setReg64(b, rn, true) }
        else if (wbMode === 3) { b.get(L_T0); setReg64(b, rn, true) }
        b.get(L_T1); setReg64(b, rt, false)
      } else {
        const vOff = OFF_V + rt * 16
        if (scale === 4) {
          b.get(L_STATE); b.get(L_TI0); b.mem(OP.I64_LOAD, 0, 0); b.mem(OP.I64_STORE, 3, vOff)
          b.get(L_STATE); b.get(L_TI0); b.mem(OP.I64_LOAD, 0, 8); b.mem(OP.I64_STORE, 3, vOff + 8)
        } else {
          b.get(L_STATE); b.get(L_TI0)
          b.mem(scale === 0 ? OP.I64_LOAD8_U : (scale === 1 ? OP.I64_LOAD16_U : (scale === 2 ? OP.I64_LOAD32_U : OP.I64_LOAD)), 0, 0)
          b.mem(OP.I64_STORE, 3, vOff)
          b.get(L_STATE); b.i64c(0); b.mem(OP.I64_STORE, 3, vOff + 8)
        }
        if (wbMode === 1) { getReg64(b, rn, true); b.i64c(wbImm); b.u8(OP.I64_ADD); setReg64(b, rn, true) }
        else if (wbMode === 3) { b.get(L_T0); setReg64(b, rn, true) }
      }
    } else {
      emitStoreWithStraddle(b, fnW, fnWF, 1 << scale, pc, ii, depthDone, (base, off) => {
        if (!V) {
          b.get(base); getReg64(b, rt, false)
          b.mem(size === 0 ? OP.I64_STORE8 : (size === 1 ? OP.I64_STORE16 : (size === 2 ? OP.I64_STORE32 : OP.I64_STORE)), 0, off)
        } else {
          const vOff = OFF_V + rt * 16
          if (scale === 4) {
            b.get(base); b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vOff); b.mem(OP.I64_STORE, 0, off)
            b.get(base); b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vOff + 8); b.mem(OP.I64_STORE, 0, off + 8)
          } else {
            b.get(base); b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vOff)
            b.mem(scale === 0 ? OP.I64_STORE8 : (scale === 1 ? OP.I64_STORE16 : (scale === 2 ? OP.I64_STORE32 : OP.I64_STORE)), 0, off)
          }
        }
      })
      if (wbMode === 1) { getReg64(b, rn, true); b.i64c(wbImm); b.u8(OP.I64_ADD); setReg64(b, rn, true) }
      else if (wbMode === 3) { b.get(L_T0); setReg64(b, rn, true) }
    }
  }
}

function emitDpReg(b, w) {
  const op1 = (w >>> 28) & 1, op2 = (w >>> 21) & 15

  if (op1 === 0 && (op2 & 8) === 0) { // Logical (shifted reg)
    const sf = (w >>> 31) & 1, opc = (w >>> 29) & 3, shift = (w >>> 22) & 3
    const Nbit = (w >>> 21) & 1, rm = (w >>> 16) & 31, imm6 = (w >>> 10) & 63
    const rn = (w >>> 5) & 31, rd = w & 31
    if (sf) {
      getReg64(b, rn, false); getReg64(b, rm, false); emitShift64(b, shift, imm6)
      if (Nbit) { b.i64c(-1); b.u8(OP.I64_XOR) }
      b.u8(opc === 1 ? OP.I64_OR : (opc === 2 ? OP.I64_XOR : OP.I64_AND))
      if (opc === 3) { b.tee(L_T2); setReg64(b, rd, false); emitNZ64(b) } else setReg64(b, rd, false)
    } else {
      getReg32(b, rn, false); getReg32(b, rm, false); emitShift32(b, shift, imm6)
      if (Nbit) { b.i32c(-1); b.u8(OP.I32_XOR) }
      b.u8(opc === 1 ? OP.I32_OR : (opc === 2 ? OP.I32_XOR : OP.I32_AND))
      if (opc === 3) { b.tee(L_TI2); setReg32(b, rd, false); emitNZ32(b) } else setReg32(b, rd, false)
    }
    return
  }

  if (op1 === 0 && (op2 & 9) === 8) { // Add/Sub (shifted reg)
    const sf = (w >>> 31) & 1, isSub = (w >>> 30) & 1, S = (w >>> 29) & 1
    const shift = (w >>> 22) & 3, rm = (w >>> 16) & 31, imm6 = (w >>> 10) & 63
    const rn = (w >>> 5) & 31, rd = w & 31
    if (sf) {
      if (S) {
        getReg64(b, rn, false); b.tee(L_T0)
        getReg64(b, rm, false); emitShift64(b, shift, imm6); b.tee(L_T1)
        b.u8(isSub ? OP.I64_SUB : OP.I64_ADD); b.tee(L_T2)
        setReg64(b, rd, false); emitAddSubFlags64(b, isSub)
      } else {
        getReg64(b, rn, false); getReg64(b, rm, false); emitShift64(b, shift, imm6)
        b.u8(isSub ? OP.I64_SUB : OP.I64_ADD); setReg64(b, rd, false)
      }
    } else {
      if (S) {
        getReg32(b, rn, false); b.tee(L_TI0)
        getReg32(b, rm, false); emitShift32(b, shift, imm6); b.tee(L_TI1)
        b.u8(isSub ? OP.I32_SUB : OP.I32_ADD); b.tee(L_TI2)
        setReg32(b, rd, false); emitAddSubFlags32(b, isSub)
      } else {
        getReg32(b, rn, false); getReg32(b, rm, false); emitShift32(b, shift, imm6)
        b.u8(isSub ? OP.I32_SUB : OP.I32_ADD); setReg32(b, rd, false)
      }
    }
    return
  }

  if (op1 === 0 && (op2 & 9) === 9) { // Add/Sub (extended reg)
    const sf = (w >>> 31) & 1, isSub = (w >>> 30) & 1, S = (w >>> 29) & 1
    const rm = (w >>> 16) & 31, opt = (w >>> 13) & 7, imm3 = (w >>> 10) & 7
    const rn = (w >>> 5) & 31, rd = w & 31
    if (sf) {
      if (S) {
        getReg64(b, rn, true); b.tee(L_T0)
        emitExtend64(b, rm, opt, imm3); b.tee(L_T1)
        b.u8(isSub ? OP.I64_SUB : OP.I64_ADD); b.tee(L_T2)
        setReg64(b, rd, false); emitAddSubFlags64(b, isSub)
      } else {
        getReg64(b, rn, true); emitExtend64(b, rm, opt, imm3)
        b.u8(isSub ? OP.I64_SUB : OP.I64_ADD); setReg64(b, rd, true)
      }
    } else {
      if (S) {
        getReg32(b, rn, true); b.tee(L_TI0)
        emitExtend32(b, rm, opt, imm3); b.tee(L_TI1)
        b.u8(isSub ? OP.I32_SUB : OP.I32_ADD); b.tee(L_TI2)
        setReg32(b, rd, false); emitAddSubFlags32(b, isSub)
      } else {
        getReg32(b, rn, true); emitExtend32(b, rm, opt, imm3)
        b.u8(isSub ? OP.I32_SUB : OP.I32_ADD); setReg32(b, rd, true)
      }
    }
    return
  }

  if (op1 === 1 && op2 === 0) { // ADC / SBC
    const sf = (w >>> 31) & 1, isSub = (w >>> 30) & 1, S = (w >>> 29) & 1
    const rm = (w >>> 16) & 31, rn = (w >>> 5) & 31, rd = w & 31
    b.get(L_NZCV); b.i32c(29); b.u8(OP.I32_SHR_U); b.i32c(1); b.u8(OP.I32_AND); b.set(L_TI2)
    if (sf) {
      getReg64(b, rn, false); b.set(L_T0); getReg64(b, rm, false); b.set(L_T1)
      if (isSub) {
        b.get(L_T0); b.get(L_T1); b.i64c(-1); b.u8(OP.I64_XOR); b.u8(OP.I64_ADD)
        b.get(L_TI2); b.u8(OP.I64_EXTEND_I32_U); b.u8(OP.I64_ADD); b.tee(L_T2)
        setReg64(b, rd, false)
        if (S) {
          b.get(L_T2); b.i64c(0); b.u8(OP.I64_LT_S); b.i32c(31); b.u8(OP.I32_SHL)
          b.get(L_T2); b.u8(OP.I64_EQZ); b.i32c(30); b.u8(OP.I32_SHL); b.u8(OP.I32_OR)
          b.get(L_T0); b.get(L_T1); b.u8(OP.I64_GT_U)
          b.get(L_TI2); b.get(L_T0); b.get(L_T1); b.u8(OP.I64_EQ); b.u8(OP.I32_AND)
          b.u8(OP.I32_OR); b.i32c(29); b.u8(OP.I32_SHL); b.u8(OP.I32_OR)
          b.get(L_T0); b.get(L_T1); b.u8(OP.I64_XOR)
          b.get(L_T0); b.get(L_T2); b.u8(OP.I64_XOR)
          b.u8(OP.I64_AND); b.i64c(0); b.u8(OP.I64_LT_S); b.i32c(28); b.u8(OP.I32_SHL); b.u8(OP.I32_OR)
          b.set(L_NZCV)
        }
      } else {
        b.get(L_T0); b.get(L_T1); b.u8(OP.I64_ADD)
        b.get(L_TI2); b.u8(OP.I64_EXTEND_I32_U); b.u8(OP.I64_ADD); b.tee(L_T2)
        setReg64(b, rd, false)
        if (S) {
          b.get(L_T2); b.i64c(0); b.u8(OP.I64_LT_S); b.i32c(31); b.u8(OP.I32_SHL)
          b.get(L_T2); b.u8(OP.I64_EQZ); b.i32c(30); b.u8(OP.I32_SHL); b.u8(OP.I32_OR)
          b.get(L_T2); b.get(L_T0); b.u8(OP.I64_LT_U)
          b.get(L_TI2); b.get(L_T2); b.get(L_T0); b.u8(OP.I64_EQ); b.u8(OP.I32_AND)
          b.u8(OP.I32_OR); b.i32c(29); b.u8(OP.I32_SHL); b.u8(OP.I32_OR)
          b.get(L_T0); b.get(L_T2); b.u8(OP.I64_XOR)
          b.get(L_T1); b.get(L_T2); b.u8(OP.I64_XOR)
          b.u8(OP.I64_AND); b.i64c(0); b.u8(OP.I64_LT_S); b.i32c(28); b.u8(OP.I32_SHL); b.u8(OP.I32_OR)
          b.set(L_NZCV)
        }
      }
    } else {
      getReg32(b, rn, false); b.set(L_TI0); getReg32(b, rm, false); b.set(L_TI1)
      if (isSub) {
        b.get(L_TI0); b.get(L_TI1); b.i32c(-1); b.u8(OP.I32_XOR); b.u8(OP.I32_ADD)
        b.get(L_TI2); b.u8(OP.I32_ADD); b.tee(L_TI2); setReg32(b, rd, false)
        if (S) {
          b.get(L_NZCV); b.i32c(29); b.u8(OP.I32_SHR_U); b.i32c(1); b.u8(OP.I32_AND)
          b.get(L_TI0); b.get(L_TI1); b.u8(OP.I32_EQ); b.u8(OP.I32_AND)
          b.get(L_TI0); b.get(L_TI1); b.u8(OP.I32_GT_U); b.u8(OP.I32_OR); b.i32c(29); b.u8(OP.I32_SHL)
          b.get(L_TI2); b.i32c(0); b.u8(OP.I32_LT_S); b.i32c(31); b.u8(OP.I32_SHL); b.u8(OP.I32_OR)
          b.get(L_TI2); b.u8(OP.I32_EQZ); b.i32c(30); b.u8(OP.I32_SHL); b.u8(OP.I32_OR)
          b.get(L_TI0); b.get(L_TI1); b.u8(OP.I32_XOR)
          b.get(L_TI0); b.get(L_TI2); b.u8(OP.I32_XOR)
          b.u8(OP.I32_AND); b.i32c(0); b.u8(OP.I32_LT_S); b.i32c(28); b.u8(OP.I32_SHL); b.u8(OP.I32_OR)
          b.set(L_NZCV)
        }
      } else {
        b.get(L_TI0); b.get(L_TI1); b.u8(OP.I32_ADD)
        b.get(L_TI2); b.u8(OP.I32_ADD); b.tee(L_TI2); setReg32(b, rd, false)
        if (S) {
          b.get(L_NZCV); b.i32c(29); b.u8(OP.I32_SHR_U); b.i32c(1); b.u8(OP.I32_AND)
          b.get(L_TI2); b.get(L_TI0); b.u8(OP.I32_EQ); b.u8(OP.I32_AND)
          b.get(L_TI2); b.get(L_TI0); b.u8(OP.I32_LT_U); b.u8(OP.I32_OR); b.i32c(29); b.u8(OP.I32_SHL)
          b.get(L_TI2); b.i32c(0); b.u8(OP.I32_LT_S); b.i32c(31); b.u8(OP.I32_SHL); b.u8(OP.I32_OR)
          b.get(L_TI2); b.u8(OP.I32_EQZ); b.i32c(30); b.u8(OP.I32_SHL); b.u8(OP.I32_OR)
          b.get(L_TI0); b.get(L_TI2); b.u8(OP.I32_XOR)
          b.get(L_TI1); b.get(L_TI2); b.u8(OP.I32_XOR)
          b.u8(OP.I32_AND); b.i32c(0); b.u8(OP.I32_LT_S); b.i32c(28); b.u8(OP.I32_SHL); b.u8(OP.I32_OR)
          b.set(L_NZCV)
        }
      }
    }
    return
  }

  if (op1 === 1 && op2 === 2) { // CCMP / CCMN
    const sf = (w >>> 31) & 1, isSub = (w >>> 30) & 1
    const rmOrImm = (w >>> 16) & 31, isImm = (w >>> 11) & 1
    const rn = (w >>> 5) & 31, nzcvImm = (w & 15) << 28
    emitCond(b, (w >>> 12) & 15)
    b.u2(OP.IF, VOID)
      if (sf) {
        getReg64(b, rn, false); b.tee(L_T0)
        if (isImm) b.i64c(rmOrImm); else getReg64(b, rmOrImm, false)
        b.tee(L_T1); b.u8(isSub ? OP.I64_SUB : OP.I64_ADD); b.set(L_T2)
        emitAddSubFlags64(b, isSub)
      } else {
        getReg32(b, rn, false); b.tee(L_TI0)
        if (isImm) b.i32c(rmOrImm); else getReg32(b, rmOrImm, false)
        b.tee(L_TI1); b.u8(isSub ? OP.I32_SUB : OP.I32_ADD); b.set(L_TI2)
        emitAddSubFlags32(b, isSub)
      }
    b.u8(OP.ELSE); b.i32c(nzcvImm); b.set(L_NZCV); b.u8(OP.END)
    return
  }

  if (op1 === 1 && op2 === 4) { // CSEL / CSINC / CSINV / CSNEG
    const sf = (w >>> 31) & 1, inv = (w >>> 30) & 1, inc = (w >>> 10) & 1
    const rm = (w >>> 16) & 31, rn = (w >>> 5) & 31, rd = w & 31
    if (rd === 31) return
    if (sf) {
      getReg64(b, rn, false); getReg64(b, rm, false)
      if (inv) { b.i64c(-1); b.u8(OP.I64_XOR) }
      if (inc) { b.i64c(1); b.u8(OP.I64_ADD) }
      emitCond(b, (w >>> 12) & 15); b.u8(OP.SELECT); setReg64(b, rd, false)
    } else {
      getReg32(b, rn, false); getReg32(b, rm, false)
      if (inv) { b.i32c(-1); b.u8(OP.I32_XOR) }
      if (inc) { b.i32c(1); b.u8(OP.I32_ADD) }
      emitCond(b, (w >>> 12) & 15); b.u8(OP.SELECT); setReg32(b, rd, false)
    }
    return
  }

  if (op1 === 1 && op2 === 6) { // DP 2-source & 1-source
    const sf = (w >>> 31) & 1, op30 = (w >>> 30) & 1
    const rm = (w >>> 16) & 31, opc = (w >>> 10) & 63, rn = (w >>> 5) & 31, rd = w & 31
    if (rd === 31) return
    if (op30 === 0) {
      if (opc === 2) { // UDIV
        if (sf) {
          getReg64(b, rm, false); b.tee(L_T1); b.u8(OP.I64_EQZ)
          b.u2(OP.IF, I64); b.i64c(0)
          b.u8(OP.ELSE); getReg64(b, rn, false); b.get(L_T1); b.u8(OP.I64_DIV_U)
          b.u8(OP.END); setReg64(b, rd, false)
        } else {
          getReg32(b, rm, false); b.tee(L_TI1); b.u8(OP.I32_EQZ)
          b.u2(OP.IF, I32); b.i32c(0)
          b.u8(OP.ELSE); getReg32(b, rn, false); b.get(L_TI1); b.u8(OP.I32_DIV_U)
          b.u8(OP.END); setReg32(b, rd, false)
        }
      } else if (opc === 3) { // SDIV
        if (sf) {
          getReg64(b, rn, false); b.set(L_T0); getReg64(b, rm, false); b.set(L_T1)
          b.get(L_T1); b.u8(OP.I64_EQZ)
          b.u2(OP.IF, I64); b.i64c(0)
          b.u8(OP.ELSE)
            b.get(L_T0); b.i64c(-0x8000000000000000n); b.u8(OP.I64_EQ)
            b.get(L_T1); b.i64c(-1); b.u8(OP.I64_EQ); b.u8(OP.I32_AND)
            b.u2(OP.IF, I64); b.i64c(-0x8000000000000000n)
            b.u8(OP.ELSE); b.get(L_T0); b.get(L_T1); b.u8(OP.I64_DIV_S)
            b.u8(OP.END)
          b.u8(OP.END); setReg64(b, rd, false)
        } else {
          getReg32(b, rn, false); b.set(L_TI0); getReg32(b, rm, false); b.set(L_TI1)
          b.get(L_TI1); b.u8(OP.I32_EQZ)
          b.u2(OP.IF, I32); b.i32c(0)
          b.u8(OP.ELSE)
            b.get(L_TI0); b.i32c(-0x80000000 | 0); b.u8(OP.I32_EQ)
            b.get(L_TI1); b.i32c(-1); b.u8(OP.I32_EQ); b.u8(OP.I32_AND)
            b.u2(OP.IF, I32); b.i32c(-0x80000000 | 0)
            b.u8(OP.ELSE); b.get(L_TI0); b.get(L_TI1); b.u8(OP.I32_DIV_S)
            b.u8(OP.END)
          b.u8(OP.END); setReg32(b, rd, false)
        }
      } else {
        if (sf) {
          getReg64(b, rn, false); getReg64(b, rm, false)
          b.u8(opc === 8 ? OP.I64_SHL : (opc === 9 ? OP.I64_SHR_U : (opc === 10 ? OP.I64_SHR_S : OP.I64_ROTR)))
          setReg64(b, rd, false)
        } else {
          getReg32(b, rn, false); getReg32(b, rm, false)
          b.u8(opc === 8 ? OP.I32_SHL : (opc === 9 ? OP.I32_SHR_U : (opc === 10 ? OP.I32_SHR_S : OP.I32_ROTR)))
          setReg32(b, rd, false)
        }
      }
    } else {
      if (opc === 4) {
        if (sf) { getReg64(b, rn, false); b.u8(OP.I64_CLZ); setReg64(b, rd, false) }
        else { getReg32(b, rn, false); b.u8(OP.I32_CLZ); setReg32(b, rd, false) }
      } else if (opc === 5) {
        if (sf) {
          getReg64(b, rn, false); b.tee(L_T0); b.get(L_T0); b.i64c(63); b.u8(OP.I64_SHR_S)
          b.u8(OP.I64_XOR); b.u8(OP.I64_CLZ); b.i64c(1); b.u8(OP.I64_SUB); setReg64(b, rd, false)
        } else {
          getReg32(b, rn, false); b.tee(L_TI0); b.get(L_TI0); b.i32c(31); b.u8(OP.I32_SHR_S)
          b.u8(OP.I32_XOR); b.u8(OP.I32_CLZ); b.i32c(1); b.u8(OP.I32_SUB); setReg32(b, rd, false)
        }
      } else if (opc === 1) {
        if (sf) {
          getReg64(b, rn, false); b.tee(L_T0); b.i64c(0x00ff00ff00ff00ffn); b.u8(OP.I64_AND); b.i64c(8); b.u8(OP.I64_SHL)
          b.get(L_T0); b.i64c(8); b.u8(OP.I64_SHR_U); b.i64c(0x00ff00ff00ff00ffn); b.u8(OP.I64_AND)
          b.u8(OP.I64_OR); setReg64(b, rd, false)
        } else {
          getReg32(b, rn, false); b.tee(L_TI0); b.i32c(0x00ff00ff); b.u8(OP.I32_AND); b.i32c(8); b.u8(OP.I32_SHL)
          b.get(L_TI0); b.i32c(8); b.u8(OP.I32_SHR_U); b.i32c(0x00ff00ff); b.u8(OP.I32_AND)
          b.u8(OP.I32_OR); setReg32(b, rd, false)
        }
      } else if (opc === 2) {
        if (sf) {
          getReg64(b, rn, false); b.tee(L_T0); b.i64c(0x00ff00ff00ff00ffn); b.u8(OP.I64_AND); b.i64c(8); b.u8(OP.I64_SHL)
          b.get(L_T0); b.i64c(8); b.u8(OP.I64_SHR_U); b.i64c(0x00ff00ff00ff00ffn); b.u8(OP.I64_AND)
          b.u8(OP.I64_OR); b.tee(L_T0)
          b.i64c(0x0000ffff0000ffffn); b.u8(OP.I64_AND); b.i64c(16); b.u8(OP.I64_SHL)
          b.get(L_T0); b.i64c(16); b.u8(OP.I64_SHR_U); b.i64c(0x0000ffff0000ffffn); b.u8(OP.I64_AND)
          b.u8(OP.I64_OR); setReg64(b, rd, false)
        } else {
          getReg32(b, rn, false); b.tee(L_TI0); b.i32c(0x00ff00ff); b.u8(OP.I32_AND); b.i32c(8); b.u8(OP.I32_SHL)
          b.get(L_TI0); b.i32c(8); b.u8(OP.I32_SHR_U); b.i32c(0x00ff00ff); b.u8(OP.I32_AND)
          b.u8(OP.I32_OR); b.i32c(16); b.u8(OP.I32_ROTR); setReg32(b, rd, false)
        }
      } else if (opc === 3) {
        getReg64(b, rn, false); b.tee(L_T0); b.i64c(0x00ff00ff00ff00ffn); b.u8(OP.I64_AND); b.i64c(8); b.u8(OP.I64_SHL)
        b.get(L_T0); b.i64c(8); b.u8(OP.I64_SHR_U); b.i64c(0x00ff00ff00ff00ffn); b.u8(OP.I64_AND)
        b.u8(OP.I64_OR); b.tee(L_T0)
        b.i64c(0x0000ffff0000ffffn); b.u8(OP.I64_AND); b.i64c(16); b.u8(OP.I64_SHL)
        b.get(L_T0); b.i64c(16); b.u8(OP.I64_SHR_U); b.i64c(0x0000ffff0000ffffn); b.u8(OP.I64_AND)
        b.u8(OP.I64_OR); b.i64c(32); b.u8(OP.I64_ROTR); setReg64(b, rd, false)
      } else { // RBIT
        if (sf) {
          getReg64(b, rn, false); b.set(L_T0)
          for (let k = 0; k < 5; k++) {
            const m = RBIT64_MASKS[k], s = 1 << k
            b.get(L_T0); b.i64c(m); b.u8(OP.I64_AND); b.i64c(s); b.u8(OP.I64_SHL)
            b.get(L_T0); b.i64c(s); b.u8(OP.I64_SHR_U); b.i64c(m); b.u8(OP.I64_AND)
            b.u8(OP.I64_OR); b.set(L_T0)
          }
          b.get(L_T0); b.i64c(32); b.u8(OP.I64_ROTR); setReg64(b, rd, false)
        } else {
          getReg32(b, rn, false); b.set(L_TI0)
          for (let k = 0; k < 4; k++) {
            const m = RBIT32_MASKS[k], s = 1 << k
            b.get(L_TI0); b.i32c(m); b.u8(OP.I32_AND); b.i32c(s); b.u8(OP.I32_SHL)
            b.get(L_TI0); b.i32c(s); b.u8(OP.I32_SHR_U); b.i32c(m); b.u8(OP.I32_AND)
            b.u8(OP.I32_OR); b.set(L_TI0)
          }
          b.get(L_TI0); b.i32c(16); b.u8(OP.I32_ROTR); setReg32(b, rd, false)
        }
      }
    }
    return
  }

  if (op1 === 1 && (op2 & 8) === 8) { // DP 3-source
    const sf = (w >>> 31) & 1, op31 = (w >>> 21) & 7, o0 = (w >>> 15) & 1
    const rm = (w >>> 16) & 31, ra = (w >>> 10) & 31, rn = (w >>> 5) & 31, rd = w & 31
    if (rd === 31) return
    if (op31 === 0) {
      if (sf) {
        if (ra === 31 && o0 === 0) { getReg64(b, rn, false); getReg64(b, rm, false); b.u8(OP.I64_MUL); setReg64(b, rd, false) }
        else {
          getReg64(b, ra, false); getReg64(b, rn, false); getReg64(b, rm, false); b.u8(OP.I64_MUL)
          b.u8(o0 ? OP.I64_SUB : OP.I64_ADD); setReg64(b, rd, false)
        }
      } else {
        if (ra === 31 && o0 === 0) { getReg32(b, rn, false); getReg32(b, rm, false); b.u8(OP.I32_MUL); setReg32(b, rd, false) }
        else {
          getReg32(b, ra, false); getReg32(b, rn, false); getReg32(b, rm, false); b.u8(OP.I32_MUL)
          b.u8(o0 ? OP.I32_SUB : OP.I32_ADD); setReg32(b, rd, false)
        }
      }
    } else if (op31 === 1 || op31 === 5) {
      const ext = op31 === 1 ? OP.I64_EXTEND_I32_S : OP.I64_EXTEND_I32_U
      getReg64(b, ra, false)
      getReg32(b, rn, false); b.u8(ext); getReg32(b, rm, false); b.u8(ext); b.u8(OP.I64_MUL)
      b.u8(o0 ? OP.I64_SUB : OP.I64_ADD); setReg64(b, rd, false)
    } else { // SMULH / UMULH
      getReg64(b, rn, false); b.set(L_T0); getReg64(b, rm, false); b.set(L_T1)
      b.get(L_T0); b.i64c(0xffffffff); b.u8(OP.I64_AND)
      b.get(L_T1); b.i64c(32); b.u8(OP.I64_SHR_U); b.u8(OP.I64_MUL); b.set(L_T2)
      b.get(L_T0); b.i64c(32); b.u8(OP.I64_SHR_U)
      b.get(L_T1); b.i64c(0xffffffff); b.u8(OP.I64_AND); b.u8(OP.I64_MUL); b.set(L_T3)
      b.get(L_T0); b.i64c(32); b.u8(OP.I64_SHR_U)
      b.get(L_T1); b.i64c(32); b.u8(OP.I64_SHR_U); b.u8(OP.I64_MUL)
      b.get(L_T2); b.i64c(32); b.u8(OP.I64_SHR_U); b.u8(OP.I64_ADD)
      b.get(L_T3); b.i64c(32); b.u8(OP.I64_SHR_U); b.u8(OP.I64_ADD)
      b.get(L_T0); b.i64c(0xffffffff); b.u8(OP.I64_AND)
      b.get(L_T1); b.i64c(0xffffffff); b.u8(OP.I64_AND); b.u8(OP.I64_MUL)
      b.i64c(32); b.u8(OP.I64_SHR_U)
      b.get(L_T2); b.i64c(0xffffffff); b.u8(OP.I64_AND); b.u8(OP.I64_ADD)
      b.get(L_T3); b.i64c(0xffffffff); b.u8(OP.I64_AND); b.u8(OP.I64_ADD)
      b.i64c(32); b.u8(OP.I64_SHR_U); b.u8(OP.I64_ADD)
      if (op31 === 2) {
        b.get(L_T1); b.i64c(0); b.get(L_T0); b.i64c(0); b.u8(OP.I64_LT_S); b.u8(OP.SELECT); b.u8(OP.I64_SUB)
        b.get(L_T0); b.i64c(0); b.get(L_T1); b.i64c(0); b.u8(OP.I64_LT_S); b.u8(OP.SELECT); b.u8(OP.I64_SUB)
      }
      setReg64(b, rd, false)
    }
  }
}

function emitSwarAddSub64(b, isSub, sz) {
  // Inputs in L_T0 (a) and L_T1 (b), leaves result on stack (i64)
  const loMask = sz === 0 ? 0x7f7f7f7f7f7f7f7fn : 0x7fff7fff7fff7fffn
  const hiMask = sz === 0 ? -0x7f7f7f7f7f7f7f80n : -0x7fff7fff7fff8000n // 0x8080... / 0x8000...
  if (!isSub) {
    b.get(L_T0); b.i64c(loMask); b.u8(OP.I64_AND)
    b.get(L_T1); b.i64c(loMask); b.u8(OP.I64_AND)
    b.u8(OP.I64_ADD)
    b.get(L_T0); b.get(L_T1); b.u8(OP.I64_XOR); b.i64c(hiMask); b.u8(OP.I64_AND)
    b.u8(OP.I64_XOR)
  } else {
    b.get(L_T0); b.i64c(hiMask); b.u8(OP.I64_OR)
    b.get(L_T1); b.i64c(loMask); b.u8(OP.I64_AND)
    b.u8(OP.I64_SUB)
    b.get(L_T0); b.get(L_T1); b.i64c(-1); b.u8(OP.I64_XOR); b.u8(OP.I64_XOR)
    b.i64c(hiMask); b.u8(OP.I64_AND)
    b.u8(OP.I64_XOR)
  }
}

function emitSwarCmpZero64(b, sz, invert) {
  // Input difference/and in L_T2. If invert=true (CMEQ): 0->all1, nz->0. If invert=false (CMTST): nz->all1, 0->0.
  const loMask = sz === 0 ? 0x7f7f7f7f7f7f7f7fn : 0x7fff7fff7fff7fffn
  const hiMask = sz === 0 ? -0x7f7f7f7f7f7f7f80n : -0x7fff7fff7fff8000n
  const sh = sz === 0 ? 7 : 15
  b.get(L_T2); b.i64c(loMask); b.u8(OP.I64_AND); b.i64c(loMask); b.u8(OP.I64_ADD)
  b.get(L_T2); b.u8(OP.I64_OR)
  if (invert) { b.i64c(-1); b.u8(OP.I64_XOR) }
  b.i64c(hiMask); b.u8(OP.I64_AND); b.tee(L_T2)
  b.get(L_T2); b.i64c(sh); b.u8(OP.I64_SHR_U)
  b.u8(OP.I64_SUB)
  b.get(L_T2); b.u8(OP.I64_OR)
}

function emitFpSimd(b, w) {
  const rn = (w >>> 5) & 31, rd = w & 31, rm = (w >>> 16) & 31
  const vnOff = OFF_V + rn * 16, vdOff = OFF_V + rd * 16, vmOff = OFF_V + rm * 16

  // 1. Scalar Advanced SIMD: SCVTF / UCVTF (0x5e21d800 / 0x5e61d800 / 0x7e21d800 / 0x7e61d800)
  if ((w & 0xdfbffc00) === 0x5e21d800) {
    const isU = (w >>> 29) & 1, isD = (w >>> 22) & 1
    b.get(L_STATE)
    if (isD) {
      b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vnOff)
      b.u8(isU ? OP.F64_CONVERT_I64_U : OP.F64_CONVERT_I64_S)
      b.mem(OP.F64_STORE, 3, vdOff)
    } else {
      b.get(L_STATE); b.mem(OP.I32_LOAD, 2, vnOff)
      b.u8(isU ? OP.F32_CONVERT_I32_U : OP.F32_CONVERT_I32_S)
      b.u8(OP.I32_REINTERPRET_F32); b.u8(OP.I64_EXTEND_I32_U); b.mem(OP.I64_STORE, 3, vdOff)
    }
    b.get(L_STATE); b.i64c(0); b.mem(OP.I64_STORE, 3, vdOff + 8)
    return
  }

  // 2. Scalar Advanced SIMD: FCVTZS / FCVTZU (0x5ea1b800 / 0x5ee1b800 / 0x7ea1b800 / 0x7ee1b800)
  if ((w & 0xdfbffc00) === 0x5ea1b800) {
    const isU = (w >>> 29) & 1, isD = (w >>> 22) & 1
    b.get(L_STATE)
    if (isD) {
      b.get(L_STATE); b.mem(OP.F64_LOAD, 3, vnOff)
      b.u2(OP.PREFIX_FC, isU ? 7 : 6)
      b.mem(OP.I64_STORE, 3, vdOff)
    } else {
      b.get(L_STATE); b.mem(OP.F32_LOAD, 2, vnOff)
      b.u2(OP.PREFIX_FC, isU ? 1 : 0)
      b.u8(OP.I64_EXTEND_I32_U); b.mem(OP.I64_STORE, 3, vdOff)
    }
    b.get(L_STATE); b.i64c(0); b.mem(OP.I64_STORE, 3, vdOff + 8)
    return
  }

  // 3. Scalar Advanced SIMD DUP element (0x5e000400)
  if ((w & 0xffe0fc00) === 0x5e000400) {
    const imm5 = (w >>> 16) & 31, sz = imm5Size(imm5), idx = imm5 >>> (sz + 1)
    const ldOp = sz === 0 ? OP.I64_LOAD8_U : (sz === 1 ? OP.I64_LOAD16_U : (sz === 2 ? OP.I64_LOAD32_U : OP.I64_LOAD))
    b.get(L_STATE); b.get(L_STATE); b.mem(ldOp, 0, vnOff + (idx << sz)); b.mem(OP.I64_STORE, 3, vdOff)
    b.get(L_STATE); b.i64c(0); b.mem(OP.I64_STORE, 3, vdOff + 8)
    return
  }

  // 4. Scalar Advanced SIMD ADD/SUB 64-bit D (0x5ee08400 / 0x7ee08400)
  if ((w & 0xdfe0fc00) === 0x5ee08400) {
    const isSub = (w >>> 29) & 1
    b.get(L_STATE)
    b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vnOff)
    b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vmOff)
    b.u8(isSub ? OP.I64_SUB : OP.I64_ADD)
    b.mem(OP.I64_STORE, 3, vdOff)
    b.get(L_STATE); b.i64c(0); b.mem(OP.I64_STORE, 3, vdOff + 8)
    return
  }

  // 5. Vector Bitwise: AND / BIC / ORR (MOV) / ORN / EOR / BSL / BIT / BIF
  if ((w & 0x9f20fc00) === 0x0e201c00) {
    const Q = (w >>> 30) & 1, U = (w >>> 29) & 1, sz = (w >>> 22) & 3
    const kind = (U << 2) | sz
    const lanes = Q ? 2 : 1
    for (let h = 0; h < lanes; h++) {
      const o = h * 8
      b.get(L_STATE)
      if (kind === 2 && rm === rn) { // MOV fast path
        b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vnOff + o)
      } else if (kind === 0) { // AND
        b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vnOff + o)
        b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vmOff + o); b.u8(OP.I64_AND)
      } else if (kind === 1) { // BIC: vn & ~vm
        b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vnOff + o)
        b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vmOff + o); b.i64c(-1); b.u8(OP.I64_XOR); b.u8(OP.I64_AND)
      } else if (kind === 2) { // ORR
        b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vnOff + o)
        b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vmOff + o); b.u8(OP.I64_OR)
      } else if (kind === 3) { // ORN: vn | ~vm
        b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vnOff + o)
        b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vmOff + o); b.i64c(-1); b.u8(OP.I64_XOR); b.u8(OP.I64_OR)
      } else if (kind === 4) { // EOR
        b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vnOff + o)
        b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vmOff + o); b.u8(OP.I64_XOR)
      } else if (kind === 5) { // BSL: ((vn ^ vm) & vd) ^ vm
        b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vmOff + o); b.tee(L_T0)
        b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vnOff + o); b.u8(OP.I64_XOR)
        b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vdOff + o); b.u8(OP.I64_AND)
        b.get(L_T0); b.u8(OP.I64_XOR)
      } else if (kind === 6) { // BIT: ((vn ^ vd) & vm) ^ vd
        b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vdOff + o); b.tee(L_T0)
        b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vnOff + o); b.u8(OP.I64_XOR)
        b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vmOff + o); b.u8(OP.I64_AND)
        b.get(L_T0); b.u8(OP.I64_XOR)
      } else { // BIF: ((vd ^ vn) & vm) ^ vn
        b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vnOff + o); b.tee(L_T0)
        b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vdOff + o); b.u8(OP.I64_XOR)
        b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vmOff + o); b.u8(OP.I64_AND)
        b.get(L_T0); b.u8(OP.I64_XOR)
      }
      b.mem(OP.I64_STORE, 3, vdOff + o)
    }
    if (!Q) { b.get(L_STATE); b.i64c(0); b.mem(OP.I64_STORE, 3, vdOff + 8) }
    return
  }

  // 6. Vector NOT / MVN
  if ((w & 0xbffffc00) === 0x2e205800) {
    const Q = (w >>> 30) & 1
    b.get(L_STATE); b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vnOff); b.i64c(-1); b.u8(OP.I64_XOR); b.mem(OP.I64_STORE, 3, vdOff)
    b.get(L_STATE)
    if (Q) { b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vnOff + 8); b.i64c(-1); b.u8(OP.I64_XOR) } else b.i64c(0)
    b.mem(OP.I64_STORE, 3, vdOff + 8)
    return
  }

  // 7. Vector EXT (8B / 16B)
  if ((w & 0xbf208400) === 0x2e000000) {
    const Q = (w >>> 30) & 1, imm4 = (w >>> 11) & 15
    if (!Q) {
      if (imm4 === 0) {
        b.get(L_STATE); b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vnOff); b.mem(OP.I64_STORE, 3, vdOff)
      } else {
        const s = imm4 * 8
        b.get(L_STATE)
        b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vnOff); b.i64c(s); b.u8(OP.I64_SHR_U)
        b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vmOff); b.i64c(64 - s); b.u8(OP.I64_SHL)
        b.u8(OP.I64_OR); b.mem(OP.I64_STORE, 3, vdOff)
      }
      b.get(L_STATE); b.i64c(0); b.mem(OP.I64_STORE, 3, vdOff + 8)
    } else if (imm4 === 0) {
      b.get(L_STATE); b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vnOff); b.mem(OP.I64_STORE, 3, vdOff)
      b.get(L_STATE); b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vnOff + 8); b.mem(OP.I64_STORE, 3, vdOff + 8)
    } else if (imm4 === 8) {
      b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vnOff + 8); b.set(L_T0)
      b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vmOff); b.set(L_T1)
      b.get(L_STATE); b.get(L_T0); b.mem(OP.I64_STORE, 3, vdOff)
      b.get(L_STATE); b.get(L_T1); b.mem(OP.I64_STORE, 3, vdOff + 8)
    } else if (imm4 < 8) {
      const s = imm4 * 8
      b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vnOff); b.i64c(s); b.u8(OP.I64_SHR_U)
      b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vnOff + 8); b.tee(L_T2); b.i64c(64 - s); b.u8(OP.I64_SHL)
      b.u8(OP.I64_OR); b.set(L_T0)
      b.get(L_T2); b.i64c(s); b.u8(OP.I64_SHR_U)
      b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vmOff); b.i64c(64 - s); b.u8(OP.I64_SHL)
      b.u8(OP.I64_OR); b.set(L_T1)
      b.get(L_STATE); b.get(L_T0); b.mem(OP.I64_STORE, 3, vdOff)
      b.get(L_STATE); b.get(L_T1); b.mem(OP.I64_STORE, 3, vdOff + 8)
    } else {
      const s = (imm4 - 8) * 8
      b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vnOff + 8); b.i64c(s); b.u8(OP.I64_SHR_U)
      b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vmOff); b.tee(L_T2); b.i64c(64 - s); b.u8(OP.I64_SHL)
      b.u8(OP.I64_OR); b.set(L_T0)
      b.get(L_T2); b.i64c(s); b.u8(OP.I64_SHR_U)
      b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vmOff + 8); b.i64c(64 - s); b.u8(OP.I64_SHL)
      b.u8(OP.I64_OR); b.set(L_T1)
      b.get(L_STATE); b.get(L_T0); b.mem(OP.I64_STORE, 3, vdOff)
      b.get(L_STATE); b.get(L_T1); b.mem(OP.I64_STORE, 3, vdOff + 8)
    }
    return
  }

  // 8. Vector Copy: DUP elem, DUP general, INS general, INS elem, UMOV, SMOV
  if ((w & 0xbfe0fc00) === 0x0e000400) { // Vector DUP elem
    const Q = (w >>> 30) & 1, imm5 = (w >>> 16) & 31, sz = imm5Size(imm5), idx = imm5 >>> (sz + 1)
    const ldOp = sz === 0 ? OP.I64_LOAD8_U : (sz === 1 ? OP.I64_LOAD16_U : (sz === 2 ? OP.I64_LOAD32_U : OP.I64_LOAD))
    b.get(L_STATE); b.mem(ldOp, 0, vnOff + (idx << sz)); emitSplat64(b, sz); b.set(L_T0)
    b.get(L_STATE); b.get(L_T0); b.mem(OP.I64_STORE, 3, vdOff)
    b.get(L_STATE); if (Q) b.get(L_T0); else b.i64c(0); b.mem(OP.I64_STORE, 3, vdOff + 8)
    return
  }
  if ((w & 0xbfe0fc00) === 0x0e000c00) { // Vector DUP general
    const Q = (w >>> 30) & 1, sz = imm5Size((w >>> 16) & 31)
    getReg64(b, rn, false); emitSplat64(b, sz); b.set(L_T0)
    b.get(L_STATE); b.get(L_T0); b.mem(OP.I64_STORE, 3, vdOff)
    b.get(L_STATE); if (Q) b.get(L_T0); else b.i64c(0); b.mem(OP.I64_STORE, 3, vdOff + 8)
    return
  }
  if ((w & 0xffe0fc00) === 0x4e001c00) { // INS general
    const imm5 = (w >>> 16) & 31, sz = imm5Size(imm5), idx = imm5 >>> (sz + 1)
    const stOp = sz === 0 ? OP.I64_STORE8 : (sz === 1 ? OP.I64_STORE16 : (sz === 2 ? OP.I64_STORE32 : OP.I64_STORE))
    b.get(L_STATE); getReg64(b, rn, false); b.mem(stOp, 0, vdOff + (idx << sz))
    return
  }
  if ((w & 0xffe08400) === 0x6e000400) { // INS element
    const imm5 = (w >>> 16) & 31, imm4 = (w >>> 11) & 15, sz = imm5Size(imm5)
    const dst = imm5 >>> (sz + 1), src = imm4 >>> sz
    const ldOp = sz === 0 ? OP.I64_LOAD8_U : (sz === 1 ? OP.I64_LOAD16_U : (sz === 2 ? OP.I64_LOAD32_U : OP.I64_LOAD))
    const stOp = sz === 0 ? OP.I64_STORE8 : (sz === 1 ? OP.I64_STORE16 : (sz === 2 ? OP.I64_STORE32 : OP.I64_STORE))
    b.get(L_STATE); b.get(L_STATE); b.mem(ldOp, 0, vnOff + (src << sz)); b.mem(stOp, 0, vdOff + (dst << sz))
    return
  }
  if ((w & 0xbfe0fc00) === 0x0e003c00) { // UMOV
    const imm5 = (w >>> 16) & 31, sz = imm5Size(imm5), idx = imm5 >>> (sz + 1)
    const ldOp = sz === 0 ? OP.I64_LOAD8_U : (sz === 1 ? OP.I64_LOAD16_U : (sz === 2 ? OP.I64_LOAD32_U : OP.I64_LOAD))
    b.get(L_STATE); b.mem(ldOp, 0, vnOff + (idx << sz)); setReg64(b, rd, false)
    return
  }
  if ((w & 0xbfe0fc00) === 0x0e002c00) { // SMOV
    const Q = (w >>> 30) & 1, imm5 = (w >>> 16) & 31, sz = imm5Size(imm5), idx = imm5 >>> (sz + 1)
    b.get(L_STATE)
    if (Q) {
      b.mem(sz === 0 ? OP.I64_LOAD8_S : (sz === 1 ? OP.I64_LOAD16_S : OP.I64_LOAD32_S), 0, vnOff + (idx << sz))
      setReg64(b, rd, false)
    } else {
      b.mem(sz === 0 ? OP.I32_LOAD8_S : OP.I32_LOAD16_S, 0, vnOff + (idx << sz))
      setReg32(b, rd, false)
    }
    return
  }

  // 9. Vector Modified Immediate (immh === 0) & Shift by Immediate (immh !== 0)
  if ((w & 0x9f800000) === 0x0f000000) {
    const immh = (w >>> 19) & 15, Q = (w >>> 30) & 1, U = (w >>> 29) & 1
    if (immh === 0) {
      const cmode = (w >>> 12) & 15, imm8 = (((w >>> 16) & 7) << 5) | ((w >>> 5) & 31)
      const dec = decodeAdvSimdImm(Q, U, cmode, imm8)
      if (dec.kind === 0) {
        b.get(L_STATE); b.i64c(dec.pat); b.mem(OP.I64_STORE, 3, vdOff)
        b.get(L_STATE); b.i64c(Q ? dec.pat : 0); b.mem(OP.I64_STORE, 3, vdOff + 8)
      } else {
        const lanes = Q ? 2 : 1
        for (let h = 0; h < lanes; h++) {
          b.get(L_STATE); b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vdOff + h * 8)
          b.i64c(dec.kind === 1 ? dec.pat : (~dec.pat & 0xffffffffffffffffn))
          b.u8(dec.kind === 1 ? OP.I64_OR : OP.I64_AND)
          b.mem(OP.I64_STORE, 3, vdOff + h * 8)
        }
        if (!Q) { b.get(L_STATE); b.i64c(0); b.mem(OP.I64_STORE, 3, vdOff + 8) }
      }
      return
    }
    const immb = (w >>> 16) & 7, bits15_10 = (w >>> 10) & 63
    if (bits15_10 === 0x29) { // SSHLL / USHLL (SXTL / UXTL)
      const srcOff = vnOff + (Q ? 8 : 0)
      b.get(L_STATE); b.mem(OP.I64_LOAD, 3, srcOff); b.set(L_T0)
      if (immh & 4) { // 2x 32 -> 64
        const sh = ((immh & 3) << 3) | immb
        for (let i = 0; i < 2; i++) {
          b.get(L_STATE); b.get(L_T0)
          if (i) { b.i64c(32); b.u8(OP.I64_SHR_U) }
          if (U) { b.i64c(0xffffffff); b.u8(OP.I64_AND) } else b.u8(OP.I64_EXTEND32_S)
          if (sh) { b.i64c(sh); b.u8(OP.I64_SHL) }
          b.mem(OP.I64_STORE, 3, vdOff + i * 8)
        }
      } else if (immh & 2) { // 4x 16 -> 32
        const sh = ((immh & 1) << 3) | immb
        for (let i = 0; i < 4; i++) {
          b.get(L_STATE); b.get(L_T0)
          if (i) { b.i64c(i * 16); b.u8(OP.I64_SHR_U) }
          b.u8(OP.I32_WRAP_I64)
          if (U) { b.i32c(0xffff); b.u8(OP.I32_AND) } else b.u8(OP.I32_EXTEND16_S)
          if (sh) { b.i32c(sh); b.u8(OP.I32_SHL) }
          b.mem(OP.I32_STORE, 2, vdOff + i * 4)
        }
      } else { // 8x 8 -> 16
        const sh = immb
        for (let i = 0; i < 8; i++) {
          b.get(L_STATE); b.get(L_T0)
          if (i) { b.i64c(i * 8); b.u8(OP.I64_SHR_U) }
          b.u8(OP.I32_WRAP_I64)
          if (U) { b.i32c(0xff); b.u8(OP.I32_AND) } else b.u8(OP.I32_EXTEND8_S)
          if (sh) { b.i32c(sh); b.u8(OP.I32_SHL) }
          b.mem(OP.I32_STORE16, 1, vdOff + i * 2)
        }
      }
      return
    }
    const isShl = bits15_10 === 0x15
    const bytes = Q ? 16 : 8
    if (immh & 8) { // 2D (64-bit)
      const raw = ((immh & 7) << 3) | immb, sh = isShl ? raw : (64 - raw)
      for (let i = 0; i < 2; i++) {
        b.get(L_STATE)
        if (!isShl && sh === 64) {
          if (U) b.i64c(0)
          else { b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vnOff + i * 8); b.i64c(63); b.u8(OP.I64_SHR_S) }
        } else {
          b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vnOff + i * 8)
          if (sh) { b.i64c(sh); b.u8(isShl ? OP.I64_SHL : (U ? OP.I64_SHR_U : OP.I64_SHR_S)) }
        }
        b.mem(OP.I64_STORE, 3, vdOff + i * 8)
      }
    } else if (immh & 4) { // 2S/4S (32-bit)
      const raw = ((immh & 3) << 3) | immb, sh = isShl ? raw : (32 - raw), n = bytes >>> 2
      for (let i = 0; i < n; i++) {
        b.get(L_STATE)
        if (!isShl && sh === 32) {
          if (U) b.i32c(0)
          else { b.get(L_STATE); b.mem(OP.I32_LOAD, 2, vnOff + i * 4); b.i32c(31); b.u8(OP.I32_SHR_S) }
        } else {
          b.get(L_STATE); b.mem(OP.I32_LOAD, 2, vnOff + i * 4)
          if (sh) { b.i32c(sh); b.u8(isShl ? OP.I32_SHL : (U ? OP.I32_SHR_U : OP.I32_SHR_S)) }
        }
        b.mem(OP.I32_STORE, 2, vdOff + i * 4)
      }
      if (!Q) { b.get(L_STATE); b.i64c(0); b.mem(OP.I64_STORE, 3, vdOff + 8) }
    } else if (immh & 2) { // 4H/8H (16-bit)
      const raw = ((immh & 1) << 3) | immb, sh = isShl ? raw : (16 - raw), n = bytes >>> 1
      const ldOp = (!isShl && !U) ? OP.I32_LOAD16_S : OP.I32_LOAD16_U
      for (let i = 0; i < n; i++) {
        b.get(L_STATE)
        if (!isShl && sh === 16 && U) b.i32c(0)
        else {
          b.get(L_STATE); b.mem(ldOp, 1, vnOff + i * 2)
          if (sh) { b.i32c(!isShl && sh === 16 ? 15 : sh); b.u8(isShl ? OP.I32_SHL : (U ? OP.I32_SHR_U : OP.I32_SHR_S)) }
        }
        b.mem(OP.I32_STORE16, 1, vdOff + i * 2)
      }
      if (!Q) { b.get(L_STATE); b.i64c(0); b.mem(OP.I64_STORE, 3, vdOff + 8) }
    } else { // 8B/16B (8-bit)
      const raw = immb, sh = isShl ? raw : (8 - raw), n = bytes
      const ldOp = (!isShl && !U) ? OP.I32_LOAD8_S : OP.I32_LOAD8_U
      for (let i = 0; i < n; i++) {
        b.get(L_STATE)
        if (!isShl && sh === 8 && U) b.i32c(0)
        else {
          b.get(L_STATE); b.mem(ldOp, 0, vnOff + i)
          if (sh) { b.i32c(!isShl && sh === 8 ? 7 : sh); b.u8(isShl ? OP.I32_SHL : (U ? OP.I32_SHR_U : OP.I32_SHR_S)) }
        }
        b.mem(OP.I32_STORE8, 0, vdOff + i)
      }
      if (!Q) { b.get(L_STATE); b.i64c(0); b.mem(OP.I64_STORE, 3, vdOff + 8) }
    }
    return
  }

  // 10. Vector ADD / SUB (0x0e208400)
  if ((w & 0x9f20fc00) === 0x0e208400) {
    const Q = (w >>> 30) & 1, isSub = (w >>> 29) & 1, sz = (w >>> 22) & 3
    const lanes = Q ? 2 : 1
    if (sz === 3) {
      for (let h = 0; h < 2; h++) {
        b.get(L_STATE)
        b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vnOff + h * 8)
        b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vmOff + h * 8)
        b.u8(isSub ? OP.I64_SUB : OP.I64_ADD); b.mem(OP.I64_STORE, 3, vdOff + h * 8)
      }
    } else if (sz === 2) {
      const n = Q ? 4 : 2
      for (let i = 0; i < n; i++) {
        b.get(L_STATE)
        b.get(L_STATE); b.mem(OP.I32_LOAD, 2, vnOff + i * 4)
        b.get(L_STATE); b.mem(OP.I32_LOAD, 2, vmOff + i * 4)
        b.u8(isSub ? OP.I32_SUB : OP.I32_ADD); b.mem(OP.I32_STORE, 2, vdOff + i * 4)
      }
      if (!Q) { b.get(L_STATE); b.i64c(0); b.mem(OP.I64_STORE, 3, vdOff + 8) }
    } else {
      for (let h = 0; h < lanes; h++) {
        b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vnOff + h * 8); b.set(L_T0)
        b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vmOff + h * 8); b.set(L_T1)
        b.get(L_STATE); emitSwarAddSub64(b, isSub, sz); b.mem(OP.I64_STORE, 3, vdOff + h * 8)
      }
      if (!Q) { b.get(L_STATE); b.i64c(0); b.mem(OP.I64_STORE, 3, vdOff + 8) }
    }
    return
  }

  // 11. Vector CMEQ (reg) & CMTST (reg) (0x0e208c00)
  if ((w & 0x9f20fc00) === 0x0e208c00) {
    const Q = (w >>> 30) & 1, isEq = (w >>> 29) & 1, sz = (w >>> 22) & 3
    const lanes = Q ? 2 : 1
    if (sz === 3) {
      for (let h = 0; h < 2; h++) {
        b.get(L_STATE); b.i64c(-1); b.i64c(0)
        b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vnOff + h * 8)
        b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vmOff + h * 8)
        if (isEq) b.u8(OP.I64_EQ)
        else { b.u8(OP.I64_AND); b.i64c(0); b.u8(OP.I64_NE) }
        b.u8(OP.SELECT); b.mem(OP.I64_STORE, 3, vdOff + h * 8)
      }
    } else if (sz === 2) {
      const n = Q ? 4 : 2
      for (let i = 0; i < n; i++) {
        b.get(L_STATE); b.i32c(-1); b.i32c(0)
        b.get(L_STATE); b.mem(OP.I32_LOAD, 2, vnOff + i * 4)
        b.get(L_STATE); b.mem(OP.I32_LOAD, 2, vmOff + i * 4)
        if (isEq) b.u8(OP.I32_EQ)
        else { b.u8(OP.I32_AND); b.i32c(0); b.u8(OP.I32_NE) }
        b.u8(OP.SELECT); b.mem(OP.I32_STORE, 2, vdOff + i * 4)
      }
      if (!Q) { b.get(L_STATE); b.i64c(0); b.mem(OP.I64_STORE, 3, vdOff + 8) }
    } else {
      for (let h = 0; h < lanes; h++) {
        b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vnOff + h * 8)
        b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vmOff + h * 8)
        b.u8(isEq ? OP.I64_XOR : OP.I64_AND); b.set(L_T2)
        b.get(L_STATE); emitSwarCmpZero64(b, sz, isEq === 1); b.mem(OP.I64_STORE, 3, vdOff + h * 8)
      }
      if (!Q) { b.get(L_STATE); b.i64c(0); b.mem(OP.I64_STORE, 3, vdOff + 8) }
    }
    return
  }

  // 12. Vector CMEQ #0 (0x0e209800)
  if ((w & 0xbf3ffc00) === 0x0e209800) {
    const Q = (w >>> 30) & 1, sz = (w >>> 22) & 3
    const lanes = Q ? 2 : 1
    if (sz === 3) {
      for (let h = 0; h < 2; h++) {
        b.get(L_STATE); b.i64c(-1); b.i64c(0)
        b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vnOff + h * 8); b.u8(OP.I64_EQZ)
        b.u8(OP.SELECT); b.mem(OP.I64_STORE, 3, vdOff + h * 8)
      }
    } else if (sz === 2) {
      const n = Q ? 4 : 2
      for (let i = 0; i < n; i++) {
        b.get(L_STATE); b.i32c(-1); b.i32c(0)
        b.get(L_STATE); b.mem(OP.I32_LOAD, 2, vnOff + i * 4); b.u8(OP.I32_EQZ)
        b.u8(OP.SELECT); b.mem(OP.I32_STORE, 2, vdOff + i * 4)
      }
      if (!Q) { b.get(L_STATE); b.i64c(0); b.mem(OP.I64_STORE, 3, vdOff + 8) }
    } else {
      for (let h = 0; h < lanes; h++) {
        b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vnOff + h * 8); b.set(L_T2)
        b.get(L_STATE); emitSwarCmpZero64(b, sz, true); b.mem(OP.I64_STORE, 3, vdOff + h * 8)
      }
      if (!Q) { b.get(L_STATE); b.i64c(0); b.mem(OP.I64_STORE, 3, vdOff + 8) }
    }
    return
  }

  // 13. Vector ZIP1/ZIP2/UZP1/UZP2/TRN1/TRN2 (0x0e000800)
  if ((w & 0xbf208c00) === 0x0e000800) {
    const Q = (w >>> 30) & 1, sz = (w >>> 22) & 3, op = (w >>> 12) & 7
    const ebytes = 1 << sz, totalBytes = Q ? 16 : 8, elems = totalBytes >>> sz
    const part = (op >>> 2) & 1, kind = op & 3 // 1=UZP, 2=TRN, 3=ZIP
    // Load full inputs Vn (L_T0, L_T1) and Vm (L_T2, L_T3) to stay 100% aliasing-safe
    b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vnOff); b.set(L_T0)
    if (Q) { b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vnOff + 8); b.set(L_T1) }
    b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vmOff); b.set(L_T2)
    if (Q) { b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vmOff + 8); b.set(L_T3) }

    const emitElemFrom = (srcIsM, idx) => {
      const byteOff = idx << sz
      const loc = srcIsM ? (byteOff >= 8 ? L_T3 : L_T2) : (byteOff >= 8 ? L_T1 : L_T0)
      const bitOff = (byteOff & 7) << 3
      b.get(loc)
      if (bitOff) { b.i64c(bitOff); b.u8(OP.I64_SHR_U) }
    }
    const stOp = sz === 0 ? OP.I64_STORE8 : (sz === 1 ? OP.I64_STORE16 : (sz === 2 ? OP.I64_STORE32 : OP.I64_STORE))
    if (kind === 3) { // ZIP1 / ZIP2
      const base = part ? (elems >>> 1) : 0
      for (let i = 0; i < (elems >>> 1); i++) {
        b.get(L_STATE); emitElemFrom(false, base + i); b.mem(stOp, 0, vdOff + ((i * 2) << sz))
        b.get(L_STATE); emitElemFrom(true, base + i); b.mem(stOp, 0, vdOff + ((i * 2 + 1) << sz))
      }
    } else if (kind === 1) { // UZP1 / UZP2
      const half = elems >>> 1
      for (let i = 0; i < half; i++) {
        b.get(L_STATE); emitElemFrom(false, i * 2 + part); b.mem(stOp, 0, vdOff + (i << sz))
        b.get(L_STATE); emitElemFrom(true, i * 2 + part); b.mem(stOp, 0, vdOff + ((half + i) << sz))
      }
    } else { // TRN1 / TRN2
      for (let i = 0; i < (elems >>> 1); i++) {
        b.get(L_STATE); emitElemFrom(false, i * 2 + part); b.mem(stOp, 0, vdOff + ((i * 2) << sz))
        b.get(L_STATE); emitElemFrom(true, i * 2 + part); b.mem(stOp, 0, vdOff + ((i * 2 + 1) << sz))
      }
    }
    if (!Q) { b.get(L_STATE); b.i64c(0); b.mem(OP.I64_STORE, 3, vdOff + 8) }
    return
  }

  // 14. Scalar Floating-Point
  const isD = ((w >>> 22) & 3) === 1
  const bit24 = (w >>> 24) & 1, sub = (w >>> 10) & 3

  if (bit24 === 1) { // FMADD/FMSUB/FNMADD/FNMSUB
    const o1 = (w >>> 21) & 1, o0 = (w >>> 15) & 1, vaOff = OFF_V + ((w >>> 10) & 31) * 16
    b.get(L_STATE)
    if (isD) {
      b.get(L_STATE); b.mem(OP.F64_LOAD, 3, vaOff); if (o1) b.u8(OP.F64_NEG)
      b.get(L_STATE); b.mem(OP.F64_LOAD, 3, vnOff)
      b.get(L_STATE); b.mem(OP.F64_LOAD, 3, vmOff)
      b.u8(OP.F64_MUL); b.u8((o0 ^ o1) ? OP.F64_SUB : OP.F64_ADD)
      b.mem(OP.F64_STORE, 3, vdOff)
    } else {
      b.get(L_STATE); b.mem(OP.F32_LOAD, 2, vaOff); if (o1) b.u8(OP.F32_NEG)
      b.get(L_STATE); b.mem(OP.F32_LOAD, 2, vnOff)
      b.get(L_STATE); b.mem(OP.F32_LOAD, 2, vmOff)
      b.u8(OP.F32_MUL); b.u8((o0 ^ o1) ? OP.F32_SUB : OP.F32_ADD)
      b.u8(OP.I32_REINTERPRET_F32); b.u8(OP.I64_EXTEND_I32_U); b.mem(OP.I64_STORE, 3, vdOff)
    }
    b.get(L_STATE); b.i64c(0); b.mem(OP.I64_STORE, 3, vdOff + 8)
    return
  }

  if (sub === 0) {
    const bits15_10 = (w >>> 10) & 0x3f
    if (bits15_10 === 0x00) {
      const sf = (w >>> 31) & 1, rmode = (w >>> 19) & 3, opc = (w >>> 16) & 7
      if (rmode === 0 && (opc === 2 || opc === 3)) {
        b.get(L_STATE)
        if (sf) getReg64(b, rn, false); else getReg32(b, rn, false)
        if (isD) {
          b.u8(sf ? (opc === 2 ? OP.F64_CONVERT_I64_S : OP.F64_CONVERT_I64_U)
                  : (opc === 2 ? OP.F64_CONVERT_I32_S : OP.F64_CONVERT_I32_U))
          b.mem(OP.F64_STORE, 3, vdOff)
        } else {
          b.u8(sf ? (opc === 2 ? OP.F32_CONVERT_I64_S : OP.F32_CONVERT_I64_U)
                  : (opc === 2 ? OP.F32_CONVERT_I32_S : OP.F32_CONVERT_I32_U))
          b.u8(OP.I32_REINTERPRET_F32); b.u8(OP.I64_EXTEND_I32_U); b.mem(OP.I64_STORE, 3, vdOff)
        }
        b.get(L_STATE); b.i64c(0); b.mem(OP.I64_STORE, 3, vdOff + 8)
      } else if (opc <= 1 || opc === 4 || opc === 5) { // FCVT{N,P,M,Z,A}{S,U}
        b.get(L_STATE); b.mem(isD ? OP.F64_LOAD : OP.F32_LOAD, isD ? 3 : 2, vnOff)
        if (opc === 4 || opc === 5) emitRoundTiesAway(b, isD)
        else if (rmode === 0) b.u8(isD ? OP.F64_NEAREST : OP.F32_NEAREST)
        else if (rmode === 1) b.u8(isD ? OP.F64_CEIL : OP.F32_CEIL)
        else if (rmode === 2) b.u8(isD ? OP.F64_FLOOR : OP.F32_FLOOR)
        const isU = opc & 1
        const satOp = sf
          ? (isD ? (isU ? 7 : 6) : (isU ? 5 : 4))
          : (isD ? (isU ? 3 : 2) : (isU ? 1 : 0))
        b.u2(OP.PREFIX_FC, satOp)
        if (sf) setReg64(b, rd, false); else setReg32(b, rd, false)
      } else if (opc === 6) {
        b.get(L_STATE)
        if (isD) { b.mem(OP.I64_LOAD, 3, vnOff); setReg64(b, rd, false) }
        else { b.mem(OP.I32_LOAD, 2, vnOff); setReg32(b, rd, false) }
      } else {
        b.get(L_STATE)
        if (isD) getReg64(b, rn, false); else { getReg32(b, rn, false); b.u8(OP.I64_EXTEND_I32_U) }
        b.mem(OP.I64_STORE, 3, vdOff)
        b.get(L_STATE); b.i64c(0); b.mem(OP.I64_STORE, 3, vdOff + 8)
      }
    } else if ((bits15_10 & 0x1f) === 0x10) {
      const opc = (w >>> 15) & 63
      if (opc === 0) {
        b.get(L_STATE); b.get(L_STATE)
        b.mem(isD ? OP.I64_LOAD : OP.I64_LOAD32_U, isD ? 3 : 2, vnOff)
        b.mem(OP.I64_STORE, 3, vdOff)
        b.get(L_STATE); b.i64c(0); b.mem(OP.I64_STORE, 3, vdOff + 8)
      } else if (opc === 4) {
        b.get(L_STATE); b.get(L_STATE); b.mem(OP.F64_LOAD, 3, vnOff); b.u8(OP.F32_DEMOTE_F64)
        b.u8(OP.I32_REINTERPRET_F32); b.u8(OP.I64_EXTEND_I32_U); b.mem(OP.I64_STORE, 3, vdOff)
        b.get(L_STATE); b.i64c(0); b.mem(OP.I64_STORE, 3, vdOff + 8)
      } else if (opc === 5) {
        b.get(L_STATE); b.get(L_STATE); b.mem(OP.F32_LOAD, 2, vnOff); b.u8(OP.F64_PROMOTE_F32)
        b.mem(OP.F64_STORE, 3, vdOff)
        b.get(L_STATE); b.i64c(0); b.mem(OP.I64_STORE, 3, vdOff + 8)
      } else {
        b.get(L_STATE); b.get(L_STATE); b.mem(isD ? OP.F64_LOAD : OP.F32_LOAD, isD ? 3 : 2, vnOff)
        if (opc === 12) emitRoundTiesAway(b, isD)
        else b.u8(isD ? FP1_OPS_D[opc] : FP1_OPS_S[opc])
        if (isD) b.mem(OP.F64_STORE, 3, vdOff)
        else { b.u8(OP.I32_REINTERPRET_F32); b.u8(OP.I64_EXTEND_I32_U); b.mem(OP.I64_STORE, 3, vdOff) }
        b.get(L_STATE); b.i64c(0); b.mem(OP.I64_STORE, 3, vdOff + 8)
      }
    } else if ((bits15_10 & 7) === 4) {
      b.get(L_STATE); b.i64c(decodeFpImm((w >>> 13) & 0xff, isD)); b.mem(OP.I64_STORE, 3, vdOff)
      b.get(L_STATE); b.i64c(0); b.mem(OP.I64_STORE, 3, vdOff + 8)
    } else { // FCMP
      emitFpCompare(b, isD, vnOff, vmOff, ((w >>> 3) & 1) === 1)
    }
    return
  }

  if (sub === 1) { // FCCMP / FCCMPE
    const cond = (w >>> 12) & 15, nzcvImm = (w & 15) << 28
    emitCond(b, cond)
    b.u2(OP.IF, VOID)
      emitFpCompare(b, isD, vnOff, vmOff, false)
    b.u8(OP.ELSE)
      b.i32c(nzcvImm); b.set(L_NZCV)
    b.u8(OP.END)
    return
  }

  if (sub === 2) { // FP 2-source
    const opc = (w >>> 12) & 15
    b.get(L_STATE)
    if (isD) {
      b.get(L_STATE); b.mem(OP.F64_LOAD, 3, vnOff)
      b.get(L_STATE); b.mem(OP.F64_LOAD, 3, vmOff)
      if (opc === 6 || opc === 7) {
        b.set(L_F1); b.set(L_F0)
        b.get(L_F0); b.get(L_F0); b.u8(OP.F64_NE)
        b.u2(OP.IF, F64); b.get(L_F1)
        b.u8(OP.ELSE)
          b.get(L_F1); b.get(L_F1); b.u8(OP.F64_NE)
          b.u2(OP.IF, F64); b.get(L_F0)
          b.u8(OP.ELSE); b.get(L_F0); b.get(L_F1); b.u8(opc === 6 ? OP.F64_MAX : OP.F64_MIN)
          b.u8(OP.END)
        b.u8(OP.END)
      } else {
        b.u8(FP2_OPS_D[opc]); if (opc === 8) b.u8(OP.F64_NEG)
      }
      b.mem(OP.F64_STORE, 3, vdOff)
    } else {
      b.get(L_STATE); b.mem(OP.F32_LOAD, 2, vnOff)
      b.get(L_STATE); b.mem(OP.F32_LOAD, 2, vmOff)
      if (opc === 6 || opc === 7) {
        b.set(L_S1); b.set(L_S0)
        b.get(L_S0); b.get(L_S0); b.u8(OP.F32_NE)
        b.u2(OP.IF, F32); b.get(L_S1)
        b.u8(OP.ELSE)
          b.get(L_S1); b.get(L_S1); b.u8(OP.F32_NE)
          b.u2(OP.IF, F32); b.get(L_S0)
          b.u8(OP.ELSE); b.get(L_S0); b.get(L_S1); b.u8(opc === 6 ? OP.F32_MAX : OP.F32_MIN)
          b.u8(OP.END)
        b.u8(OP.END)
      } else {
        b.u8(FP2_OPS_S[opc]); if (opc === 8) b.u8(OP.F32_NEG)
      }
      b.u8(OP.I32_REINTERPRET_F32); b.u8(OP.I64_EXTEND_I32_U); b.mem(OP.I64_STORE, 3, vdOff)
    }
    b.get(L_STATE); b.i64c(0); b.mem(OP.I64_STORE, 3, vdOff + 8)
    return
  }

  if (sub === 3) { // FCSEL
    b.get(L_STATE)
    if (isD) {
      b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vnOff)
      b.get(L_STATE); b.mem(OP.I64_LOAD, 3, vmOff)
    } else {
      b.get(L_STATE); b.mem(OP.I64_LOAD32_U, 2, vnOff)
      b.get(L_STATE); b.mem(OP.I64_LOAD32_U, 2, vmOff)
    }
    emitCond(b, (w >>> 12) & 15); b.u8(OP.SELECT)
    b.mem(OP.I64_STORE, 3, vdOff)
    b.get(L_STATE); b.i64c(0); b.mem(OP.I64_STORE, 3, vdOff + 8)
  }
}

function emitNonBranchInsn(b, w, pc, ii, fnR, fnW, fnWF, depthDone) {
  const op0 = (w >>> 25) & 0xf
  if ((op0 & 0xe) === 0x8) { emitDpImm(b, w, pc); return }
  if ((op0 & 0x5) === 0x4) { emitLdSt(b, w, pc, ii, fnR, fnW, fnWF, depthDone); return }
  if ((op0 & 0x7) === 0x5) { emitDpReg(b, w); return }
  if ((op0 & 0x7) === 0x7) { emitFpSimd(b, w); return }
  if ((op0 & 0xe) === 0xa && ((w >>> 29) & 7) === 6) {
    const hi = (w & 0xffffffe0) >>> 0
    if (hi === 0xd53bd060) {
      b.get(L_STATE); b.mem(OP.I64_LOAD, 3, OFF_TPIDRRO); setReg64(b, w & 31, false); return
    }
    if (hi === 0xd53bd040) {
      b.get(L_STATE); b.mem(OP.I64_LOAD, 3, OFF_TPIDR); setReg64(b, w & 31, false); return
    }
    if (hi === 0xd51bd040) {
      b.get(L_STATE); getReg64(b, w & 31, false); b.mem(OP.I64_STORE, 3, OFF_TPIDR); return
    }
  }
}

// Check if `tgt` is a 3-instruction Mach-O __stubs trampoline:
//   ADRP X16, page; LDR X16, [X16, #uoff]; BR X16
// Returns GOT address (>0) or 0.
function matchMachOStub(tgt, readU32, codeMin, codeMax) {
  if (tgt < codeMin || tgt + 12 > codeMax || (tgt & 3) !== 0) return 0
  const w0 = readU32(tgt)
  if (((w0 & 0x9f00001f) >>> 0) !== 0x90000010) return 0 // ADRP X16, imm21
  const w1 = readU32(tgt + 4)
  if (((w1 & 0xffc003ff) >>> 0) !== 0xf9400210) return 0 // LDR X16, [X16, #uoff*8]
  if (readU32(tgt + 8) !== 0xd61f0200) return 0          // BR X16
  const imm21 = sext((((w0 >>> 5) & 0x7ffff) << 2) | ((w0 >>> 29) & 3), 21)
  const uoff = ((w1 >>> 10) & 0xfff) << 3
  return Math.floor(tgt / 4096) * 4096 + imm21 * 4096 + uoff
}

// Try to capture a tiny straight-line RET leaf function (up to MAX_LEAF_INLINE insns ending in RET 0xd65f03c0).
// Returns leaf instruction count (>= 0) on success, or -1 if not inlineable.
function tryCaptureLeaf(target, readU32, limitEnd, leafOff) {
  const saveR = A_READ_MASK, saveW = A_WRITE_MASK, saveRN = A_READ_NZCV, saveWN = A_WRITE_NZCV, saveNR = A_NEEDS_R, saveNW = A_NEEDS_W
  let lpc = target, lcnt = 0
  for (let k = 0; k < MAX_LEAF_INLINE && lpc < limitEnd; k++, lpc += 4) {
    const lw = readU32(lpc)
    if (lw === 0xd65f03c0) return lcnt
    if (lw === 0) break
    const prevW = A_WRITE_MASK
    A_WRITE_MASK = prevW & ~(1 << 30)
    const supported = analyzeInsn(lw, lpc)
    const wroteX30 = (A_WRITE_MASK >>> 30) & 1
    A_WRITE_MASK |= prevW
    if (!supported || A_TERM !== TERM_NONE || wroteX30) break
    LEAF_PC[leafOff + lcnt] = lpc
    LEAF_W[leafOff + lcnt] = lw
    lcnt++
  }
  A_READ_MASK = saveR; A_WRITE_MASK = saveW; A_READ_NZCV = saveRN; A_WRITE_NZCV = saveWN; A_NEEDS_R = saveNR; A_NEEDS_W = saveNW
  return -1
}

function emitInlineLeaf(b, leafOff, leafLen, fnR, fnW, fnWF, depthDone) {
  for (let li = 0; li < leafLen; li++) {
    emitNonBranchInsn(b, LEAF_W[leafOff + li], LEAF_PC[leafOff + li], li, fnR, fnW, fnWF, depthDone)
  }
  emitAccountBlock(b, leafLen + 1, 1)
}

// =============================================================================
// ARM64 -> WebAssembly Region Compiler (Zero-Allocation Fast Path)
// =============================================================================

function compileRegion(startPc, readU32, codeMin, codeMax, imports, compiled, bloom, readGotU64, stubCodeMin, stubCodeMax) {
  if (++REGION_EPOCH === 0) {
    START_EPOCH.fill(0); BY_PC_EPOCH.fill(0); OUT_EPOCH.fill(0); REGION_EPOCH = 1
  }
  const epoch = REGION_EPOCH
  A_READ_MASK = 0; A_WRITE_MASK = 0
  A_READ_NZCV = false; A_WRITE_NZCV = false
  A_NEEDS_R = false; A_NEEDS_W = false

  const minPc = Math.max(codeMin, startPc - MAX_REGION_SPAN)
  const maxPc = Math.min(codeMax, startPc + MAX_REGION_SPAN)
  REGION_MIN_PC = minPc
  REGION_MAX_PC = maxPc

  let startCount = 1
  START_EPOCH[(startPc - minPc) >>> 2] = epoch
  let qHead = 0, qTail = 0
  QUEUE_PC[qTail++] = startPc
  let totalInsns = 0, rawBlocks = 0, leafInsns = 0

  while (qHead < qTail && rawBlocks < MAX_REGION_BLOCKS && totalInsns < MAX_REGION_INSNS) {
    const bpc = QUEUE_PC[qHead++]
    if (bpc < minPc || bpc >= maxPc || (bpc & 3) !== 0) continue
    const bslot = (bpc - minPc) >>> 2
    if (BY_PC_EPOCH[bslot] === epoch) continue

    const off = totalInsns
    let pc = bpc, cnt = 0, term = TERM_NONE, target = 0, fallthrough = 0

    while (pc < maxPc && totalInsns < MAX_REGION_INSNS) {
      if (pc !== bpc) {
        if (START_EPOCH[(pc - minPc) >>> 2] === epoch) {
          term = TERM_FALL; fallthrough = pc; break
        }
        const bi = ((pc / 4) >>> 0) & 0x7ffff
        if ((bloom[bi >>> 5] & (1 << (bi & 31))) !== 0 && compiled.has(pc)) {
          term = TERM_FALL; fallthrough = pc; break
        }
      }
      const w = readU32(pc)
      if (!analyzeInsn(w, pc)) {
        term = TERM_BAIL; fallthrough = pc; break
      }
      INSN_PC[totalInsns] = pc
      INSN_W[totalInsns] = w
      totalInsns++; cnt++; pc += 4
      if (A_TERM !== TERM_NONE) {
        term = A_TERM; target = A_TARGET; fallthrough = pc; break
      }
    }
    if (term === TERM_NONE) { term = TERM_FALL; fallthrough = pc }
    if (bpc === startPc && cnt === 0) return null

    const idx = rawBlocks++
    BLK_PC[idx] = bpc; BLK_OFF[idx] = off; BLK_LEN[idx] = cnt
    BLK_TERM[idx] = term; BLK_TGT[idx] = target; BLK_FALL[idx] = fallthrough
    BLK_STUB_GOT[idx] = 0
    BLK_STUB_TGT[idx] = 0
    BLK_LEAF_OFF[idx] = -1
    BLK_LEAF_LEN[idx] = 0
    BY_PC_EPOCH[bslot] = epoch
    BY_PC_VAL[bslot] = idx

    // Inline 3-instruction Mach-O __stubs trampolines at BL or out-of-region B sites
    if (term === TERM_BL || (term === TERM_B && (target < minPc || target >= maxPc))) {
      const gotAddr = matchMachOStub(target, readU32, codeMin, codeMax)
      if (gotAddr) {
        BLK_STUB_GOT[idx] = gotAddr
        A_WRITE_MASK |= (1 << 16)
        A_NEEDS_R = true
        // For BL to a __stubs entry whose live GOT currently points to a straight-line S_CODE RET leaf
        // (e.g. swift_retain/swift_release no-op or small leaf), emit a guarded inline fast path!
        if (term === TERM_BL && stubCodeMax > stubCodeMin && leafInsns + MAX_LEAF_INLINE <= LEAF_PC.length) {
          const gotVal = readGotU64(gotAddr)
          if (gotVal >= stubCodeMin && gotVal < stubCodeMax && (gotVal & 3) === 0) {
            const lcnt = tryCaptureLeaf(gotVal, readU32, stubCodeMax, leafInsns)
            if (lcnt >= 0) {
              BLK_STUB_TGT[idx] = gotVal
              BLK_LEAF_OFF[idx] = leafInsns
              BLK_LEAF_LEN[idx] = lcnt
              leafInsns += lcnt
            }
          }
        }
      } else if (term === TERM_BL && target >= codeMin && target < codeMax && (target & 3) === 0 && target !== fallthrough &&
          leafInsns + MAX_LEAF_INLINE <= LEAF_PC.length) {
        const lcnt = tryCaptureLeaf(target, readU32, codeMax, leafInsns)
        if (lcnt >= 0) {
          BLK_LEAF_OFF[idx] = leafInsns
          BLK_LEAF_LEN[idx] = lcnt
          leafInsns += lcnt
        }
      }
    }

    if ((term === TERM_B || term === TERM_COND) && !BLK_STUB_GOT[idx] && target >= minPc && target < maxPc && (target & 3) === 0 &&
        startCount < MAX_REGION_BLOCKS) {
      const tslot = (target - minPc) >>> 2
      if (BY_PC_EPOCH[tslot] !== epoch && START_EPOCH[tslot] !== epoch) {
        const bi = ((target / 4) >>> 0) & 0x7ffff
        if ((bloom[bi >>> 5] & (1 << (bi & 31))) === 0 || !compiled.has(target)) {
          START_EPOCH[tslot] = epoch; startCount++; QUEUE_PC[qTail++] = target
        }
      }
    }
    if ((term === TERM_COND || term === TERM_FALL || term === TERM_BL || term === TERM_BLR) &&
        fallthrough >= minPc && fallthrough < maxPc && (fallthrough & 3) === 0 &&
        startCount < MAX_REGION_BLOCKS) {
      const fslot = (fallthrough - minPc) >>> 2
      if (BY_PC_EPOCH[fslot] !== epoch && START_EPOCH[fslot] !== epoch) {
        const bi = ((fallthrough / 4) >>> 0) & 0x7ffff
        if ((bloom[bi >>> 5] & (1 << (bi & 31))) === 0 || !compiled.has(fallthrough)) {
          START_EPOCH[fslot] = epoch; startCount++; QUEUE_PC[qTail++] = fallthrough
        }
      }
    }
  }

  // 2. Split any block whose interior contains another block's start PC
  let splitHappened = true
  while (splitHappened) {
    splitHappened = false
    for (let bi = 0; bi < rawBlocks; bi++) {
      const off = BLK_OFF[bi], len = BLK_LEN[bi]
      for (let i = 1; i < len; i++) {
        const ipc = INSN_PC[off + i]
        const islot = (ipc - minPc) >>> 2
        if (START_EPOCH[islot] === epoch) {
          if (BY_PC_EPOCH[islot] !== epoch) {
            const ni = rawBlocks++
            BLK_PC[ni] = ipc; BLK_OFF[ni] = off + i; BLK_LEN[ni] = len - i
            BLK_TERM[ni] = BLK_TERM[bi]; BLK_TGT[ni] = BLK_TGT[bi]; BLK_FALL[ni] = BLK_FALL[bi]
            BLK_STUB_GOT[ni] = BLK_STUB_GOT[bi]; BLK_STUB_TGT[ni] = BLK_STUB_TGT[bi]
            BLK_LEAF_OFF[ni] = BLK_LEAF_OFF[bi]; BLK_LEAF_LEN[ni] = BLK_LEAF_LEN[bi]
            BY_PC_EPOCH[islot] = epoch; BY_PC_VAL[islot] = ni
          }
          BLK_LEN[bi] = i; BLK_TERM[bi] = TERM_FALL; BLK_TGT[bi] = 0; BLK_FALL[bi] = ipc
          BLK_STUB_GOT[bi] = 0; BLK_STUB_TGT[bi] = 0; BLK_LEAF_OFF[bi] = -1; BLK_LEAF_LEN[bi] = 0
          splitHappened = true
          break
        }
      }
    }
  }

  // Order blocks with startPc at index 0
  let N = 0
  const startIdx = BY_PC_VAL[(startPc - minPc) >>> 2]
  ORDER_IDX[N] = startIdx
  OUT_PC[N] = startPc
  OUT_EPOCH[(startPc - minPc) >>> 2] = epoch
  OUT_VAL[(startPc - minPc) >>> 2] = N++
  for (let i = 0; i < rawBlocks; i++) {
    if (i === startIdx) continue
    if (BLK_LEN[i] === 0 && BLK_TERM[i] === TERM_BAIL) continue
    const bpc = BLK_PC[i]
    ORDER_IDX[N] = i
    OUT_PC[N] = bpc
    const slot = (bpc - minPc) >>> 2
    OUT_EPOCH[slot] = epoch
    OUT_VAL[slot] = N++
  }
  OUT_COUNT = N

  // Assign Wasm locals for live GP registers
  const loadMask = A_READ_MASK | A_WRITE_MASK
  REG_TO_LOCAL.fill(-1)
  let nextLocal = 19, loadedCount = 0, writtenCount = 0
  for (let r = 0; r < 32; r++) {
    if ((loadMask >>> r) & 1) { REG_TO_LOCAL[r] = nextLocal++; LOADED_REGS[loadedCount++] = r }
    if ((A_WRITE_MASK >>> r) & 1) WRITTEN_REGS[writtenCount++] = r
  }

  const needsR = A_NEEDS_R, needsW = A_NEEDS_W
  const usesNzcv = A_READ_NZCV, writesNzcv = A_WRITE_NZCV
  // Imported functions occupy indices 0..(impFnCount-1); region function is at index impFnCount
  let fnR = -1, fnW = -1, fnWF = -1, impFnCount = 0
  if (needsR) fnR = impFnCount++
  if (needsW) { fnW = impFnCount++; fnWF = impFnCount++ }

  const b = SCRATCH_BODY; b.len = 0
  // Local declarations: 2..9 (8 i32), 10..14 (5 i64), 15..16 (2 f64), 17..18 (2 f32), 19.. (loadedCount i64)
  b.uleb(loadedCount ? 5 : 4)
  b.u2(8, I32); b.u2(5, I64); b.u2(2, F64); b.u2(2, F32)
  if (loadedCount) { b.uleb(loadedCount); b.u8(I64) }

  // Prologue
  b.get(L_STATE); b.mem(OP.I32_LOAD, 2, OFF_BUDGET); b.set(L_BUDGET)
  if (usesNzcv || writesNzcv) {
    b.get(L_STATE); b.mem(OP.I32_LOAD, 2, OFF_NZCV); b.set(L_NZCV)
  }
  for (let i = 0; i < loadedCount; i++) {
    const r = LOADED_REGS[i]
    b.get(L_STATE); b.mem(OP.I64_LOAD, 3, r * 8); b.set(REG_TO_LOCAL[r])
  }

  b.u2(OP.BLOCK, VOID) // $done
  b.u2(OP.LOOP, VOID)  // $dispatch

  if (N > 1) {
    for (let i = 0; i < N; i++) b.u2(OP.BLOCK, VOID)
    b.get(L_BB)
    b.u8(OP.BR_TABLE); b.uleb(N)
    for (let i = 0; i < N; i++) b.uleb(i)
    b.uleb(0)
  }

  // Emit each basic block
  for (let bi = 0; bi < N; bi++) {
    if (N > 1) b.u8(OP.END)
    const raw = ORDER_IDX[bi]
    const blkPc = BLK_PC[raw], off = BLK_OFF[raw], insnCount = BLK_LEN[raw]
    const term = BLK_TERM[raw], fallthrough = BLK_FALL[raw]
    const stubGot = BLK_STUB_GOT[raw], stubTgt = BLK_STUB_TGT[raw]
    const leafOff = BLK_LEAF_OFF[raw], leafLen = BLK_LEAF_LEN[raw]
    const depthLoop = N - 1 - bi
    const depthDone = N - bi

    for (let ii = 0; ii < insnCount; ii++) {
      const pc = INSN_PC[off + ii]
      const w = INSN_W[off + ii]
      const op0 = (w >>> 25) & 0xf

      if ((op0 & 0xe) === 0xa) {
        const op = (w >>> 29) & 7
        if (op === 0 || op === 4) { // B / BL
          const tgt = pc + sext(w & 0x3ffffff, 26) * 4
          if (op === 4) { b.i64c(pc + 4); setReg64(b, 30, false) }
          if (stubGot) {
            // Inlined 3-insn Mach-O __stubs trampoline: ADRP X16; LDR X16, [got]; BR X16
            b.i64c(stubGot); b.set(L_T0)
            emitTranslate(b, fnR, 8, tgt, insnCount, depthDone)
            b.get(L_TI0); b.mem(OP.I64_LOAD, 0, 0); b.tee(L_EXITPC); setReg64(b, 16, false)
            if (stubTgt) {
              // Guarded inline of S_CODE straight-line RET leaf (e.g. swift_release/objc_release no-op)!
              b.get(L_EXITPC); b.i64c(stubTgt); b.u8(OP.I64_EQ)
              b.u2(OP.IF, VOID)
                emitAccountBlock(b, insnCount + 3, 2)
                emitInlineLeaf(b, leafOff, leafLen, fnR, fnW, fnWF, depthDone + 1)
                emitGoto(b, pc + 4, blkPc, N, depthLoop + 1, depthDone + 1)
              b.u8(OP.END)
            }
            emitAccountBlock(b, insnCount + 3, 2)
            b.i32c(EXIT_DISPATCH); b.set(L_EXIT); b.br(depthDone)
          } else if (leafOff >= 0) {
            // Inlined tiny straight-line RET leaf function
            emitAccountBlock(b, insnCount, 1)
            emitInlineLeaf(b, leafOff, leafLen, fnR, fnW, fnWF, depthDone)
            emitGoto(b, pc + 4, blkPc, N, depthLoop, depthDone)
          } else {
            emitAccountBlock(b, insnCount)
            if (op === 4) {
              b.i64c(tgt); b.set(L_EXITPC); b.i32c(EXIT_DISPATCH); b.set(L_EXIT); b.br(depthDone)
            } else {
              emitGoto(b, tgt, blkPc, N, depthLoop, depthDone)
            }
          }
          continue
        }
        if ((op === 1 || op === 5) && ((w >>> 25) & 1) === 0) { // CBZ / CBNZ
          const sf = (w >>> 31) & 1, isNz = (w >>> 24) & 1, rt = w & 31
          const tgt = pc + sext((w >>> 5) & 0x7ffff, 19) * 4
          emitAccountBlock(b, insnCount)
          if (sf) { getReg64(b, rt, false); b.i64c(0); b.u8(isNz ? OP.I64_NE : OP.I64_EQ) }
          else { getReg32(b, rt, false); b.i32c(0); b.u8(isNz ? OP.I32_NE : OP.I32_EQ) }
          b.u2(OP.IF, VOID)
            emitGoto(b, tgt, blkPc, N, depthLoop + 1, depthDone + 1)
          b.u8(OP.END)
          emitGoto(b, pc + 4, blkPc, N, depthLoop, depthDone)
          continue
        }
        if ((op === 1 || op === 5) && ((w >>> 25) & 1) === 1) { // TBZ / TBNZ
          const bit = (((w >>> 31) & 1) << 5) | ((w >>> 19) & 31)
          const isNz = (w >>> 24) & 1, rt = w & 31
          const tgt = pc + sext((w >>> 5) & 0x3fff, 14) * 4
          emitAccountBlock(b, insnCount)
          getReg64(b, rt, false)
          b.i64c(bit < 31 ? (1 << bit) : (1n << BigInt(bit))); b.u8(OP.I64_AND)
          b.i64c(0); b.u8(isNz ? OP.I64_NE : OP.I64_EQ)
          b.u2(OP.IF, VOID)
            emitGoto(b, tgt, blkPc, N, depthLoop + 1, depthDone + 1)
          b.u8(OP.END)
          emitGoto(b, pc + 4, blkPc, N, depthLoop, depthDone)
          continue
        }
        if (op === 2) { // B.cond
          const tgt = pc + sext((w >>> 5) & 0x7ffff, 19) * 4
          emitAccountBlock(b, insnCount)
          emitCond(b, w & 15)
          b.u2(OP.IF, VOID)
            emitGoto(b, tgt, blkPc, N, depthLoop + 1, depthDone + 1)
          b.u8(OP.END)
          emitGoto(b, pc + 4, blkPc, N, depthLoop, depthDone)
          continue
        }
        if (op === 6 && ((w >>> 24) & 3) === 2) { // BR / BLR / RET
          const opc = (w >>> 21) & 15, rn = (w >>> 5) & 31
          getReg64(b, rn, false); b.set(L_EXITPC)
          if (opc === 1) { b.i64c(pc + 4); setReg64(b, 30, false) }
          emitAccountBlock(b, insnCount)
          b.i32c(EXIT_DISPATCH); b.set(L_EXIT); b.br(depthDone)
          continue
        }
      }

      emitNonBranchInsn(b, w, pc, ii, fnR, fnW, fnWF, depthDone)
    }

    if (term === TERM_FALL) {
      emitAccountBlock(b, insnCount)
      emitGoto(b, fallthrough, blkPc, N, depthLoop, depthDone)
    } else if (term === TERM_BAIL) {
      emitBailAt(b, fallthrough, insnCount, depthDone)
    }
  }

  b.u8(OP.END) // end $dispatch
  b.u8(OP.END) // end $done

  // Single shared epilogue (budget delta tracks executed insns directly; blocks uses i32 RMW!)
  b.get(L_STATE); b.get(L_EXITPC); b.mem(OP.I64_STORE, 3, OFF_PC)
  for (let i = 0; i < writtenCount; i++) {
    const r = WRITTEN_REGS[i]
    b.get(L_STATE); b.get(REG_TO_LOCAL[r]); b.mem(OP.I64_STORE, 3, r * 8)
  }
  if (writesNzcv) {
    b.get(L_STATE); b.get(L_NZCV); b.mem(OP.I32_STORE, 2, OFF_NZCV)
  }
  b.get(L_STATE); b.get(L_BUDGET); b.get(L_EXEC); b.u8(OP.I32_SUB); b.mem(OP.I32_STORE, 2, OFF_BUDGET)
  b.get(L_STATE); b.get(L_STATE); b.mem(OP.I32_LOAD, 2, OFF_BLOCKS)
  b.get(L_BLKS); b.u8(OP.I32_ADD); b.mem(OP.I32_STORE, 2, OFF_BLOCKS)
  b.get(L_EXIT)
  b.u8(OP.END)

  // Assemble the minimal Wasm binary module (imports shared e.r / e.w instead of duplicating helpers!)
  const impKey = (needsR ? 1 : 0) | (needsW ? 2 : 0)
  const mod = SCRATCH_MOD; mod.len = 0
  mod.bytes(WASM_HDR)
  mod.sectionBytes(1, impKey ? TYPES_2 : TYPES_1)
  mod.sectionBytes(2, IMP_SECS[impKey])
  mod.sectionBytes(3, FN_SEC_SINGLE)
  mod.sectionBytes(7, EXP_SECS[impFnCount])

  const code = SCRATCH_CODE; code.len = 0
  code.u8(1); code.uleb(b.len); code.bytes(b.slice())
  mod.section(10, code)

  const wasmMod = new WebAssembly.Module(mod.slice())
  const inst = new WebAssembly.Instance(wasmMod, imports)

  return { fn: inst.exports.f, blocks: N, wasmBytes: mod.len }
}

// =============================================================================
// Arm64Jit Controller (owned per Arm64 CPU instance)
// =============================================================================

export class Arm64Jit {
  constructor(uc, memory) {
    this.uc = uc
    this.memory = memory
    this.statePtr = uc._malloc(STATE_BYTES)
    this.heapTablePtr = uc._malloc(256)
    this.hashTablePtr = uc._malloc(HASH_BYTES)
    if (!this.statePtr || !this.heapTablePtr || !this.hashTablePtr) {
      this.close()
      throw new Error('Could not allocate ARM64 JIT state buffers')
    }
    const u8 = new Uint8Array(memory.buffer)
    u8.fill(0, this.statePtr, this.statePtr + STATE_BYTES)
    u8.fill(0, this.heapTablePtr, this.heapTablePtr + 256)
    u8.fill(0, this.hashTablePtr, this.hashTablePtr + HASH_BYTES)

    const dv = new DataView(memory.buffer)
    dv.setInt32(this.statePtr + OFF_HEAP_TABLE, this.heapTablePtr, true)
    dv.setInt32(this.statePtr + OFF_HASH_TABLE, this.hashTablePtr, true)

    this.table = new WebAssembly.Table({ element: 'anyfunc', initial: INITIAL_TABLE_SIZE, maximum: MAX_TABLE_SIZE })
    this.nextFnIdx = 1
    this.runLoop = buildDispatcherModule(memory, this.table)
    const helpers = buildAddrHelpersModule(memory)
    this.regionImports = { e: { m: memory, r: helpers.r, w: helpers.w, f: helpers.f } }

    this.compiled = new Map()      // pc -> packed (fnIdx * 65536 + blkIdx)
    this.compiledBloom = new Uint32Array(16384) // 524,288-bit bloom filter for O(1) negative checks
    this.blacklisted = new Set()   // pc whose first insn is unsupported
    this.hotCounts = new Uint8Array(65536)
    this.#imgBase = 0
    this.#imgSize = 0
    this.#imgPtr = 0
    this.#stubCodeMin = 0
    this.#stubCodeMax = 0
    this.#evictWay = 0
    this.lastExecuted = 0
    this.lastBlocks = 0
    this.lastNextPc = 0n
    this.stats = {
      regionsCompiled: 0,
      blocksCompiled: 0,
      wasmBytes: 0,
      jitInstructions: 0,
      jitBlocks: 0,
      bailouts: 0,
      tier0Runs: 0,
      compileMs: 0,
    }
    this.#buf = memory.buffer
    this.#dv = dv
    this.#u8 = u8
  }

  #buf
  #dv
  #u8
  #evictWay
  #imgBase
  #imgSize
  #imgPtr
  #stubCodeMin
  #stubCodeMax

  dv() {
    const buf = this.memory.buffer
    if (buf !== this.#buf) {
      this.#buf = buf
      this.#dv = new DataView(buf)
      this.#u8 = new Uint8Array(buf)
    }
    return this.#dv
  }

  u8() {
    const buf = this.memory.buffer
    if (buf !== this.#buf) {
      this.#buf = buf
      this.#dv = new DataView(buf)
      this.#u8 = new Uint8Array(buf)
    }
    return this.#u8
  }

  setLayout({ imgBase, imgSize, imgPtr, rwBase, rwSize, stackPtr, dyldPtr, stubDataPtr, stubDataSize, stubCodePtr, stubCodeSize, returnPc }) {
    const dv = this.dv(), s = this.statePtr
    if (imgBase !== undefined) { this.#imgBase = imgBase; dv.setBigUint64(s + OFF_IMG_BASE, BigInt(imgBase), true) }
    if (imgSize !== undefined) { this.#imgSize = imgSize; dv.setBigUint64(s + OFF_IMG_SIZE, BigInt(imgSize), true) }
    if (imgPtr !== undefined) { this.#imgPtr = imgPtr; dv.setInt32(s + OFF_IMG_PTR, imgPtr, true) }
    if (rwBase !== undefined) dv.setBigUint64(s + OFF_RW_BASE, BigInt(rwBase), true)
    if (rwSize !== undefined) dv.setBigUint64(s + OFF_RW_SIZE, BigInt(rwSize), true)
    if (stackPtr !== undefined) dv.setInt32(s + OFF_STACK_PTR, stackPtr, true)
    if (dyldPtr !== undefined) dv.setInt32(s + OFF_DYLD_PTR, dyldPtr, true)
    if (stubDataPtr !== undefined) dv.setInt32(s + OFF_STUB_DATA_PTR, stubDataPtr, true)
    if (stubDataSize !== undefined) dv.setBigUint64(s + OFF_STUB_DATA_SIZE, BigInt(stubDataSize), true)
    if (stubCodePtr !== undefined) dv.setInt32(s + OFF_STUB_CODE_PTR, stubCodePtr, true)
    if (stubCodeSize !== undefined) {
      dv.setBigUint64(s + OFF_STUB_CODE_SIZE, BigInt(stubCodeSize), true)
      if (stubCodeSize > 0) { this.#stubCodeMin = Number(S_CODE_BASE); this.#stubCodeMax = Number(S_CODE_BASE) + stubCodeSize }
    }
    if (returnPc !== undefined) dv.setBigUint64(s + OFF_RETURN_PC, BigInt(returnPc), true)
  }

  #readGotU64 = addr => {
    if (this.#imgPtr && addr >= this.#imgBase && addr + 8 <= this.#imgBase + this.#imgSize) {
      const dv = this.dv(), off = this.#imgPtr + (addr - this.#imgBase)
      const lo = dv.getUint32(off, true), hi = dv.getUint32(off + 4, true)
      return hi < 0x200000 ? lo + hi * 4294967296 : 0
    }
    return 0
  }

  setHeapChunk(index, ptr) {
    this.dv().setInt32(this.heapTablePtr + index * 4, ptr, true)
  }

  setHeapSize(size) {
    this.dv().setBigUint64(this.statePtr + OFF_HEAP_SIZE, BigInt(size), true)
  }

  #insertHash(pc, fnIdx, blkIdx) {
    const dv = this.dv(), pcBig = BigInt(pc)
    const pc32 = ((pc / 4) >>> 0)
    const baseSlot = ((Math.imul(pc32, 0x9e3779b1) >>> (32 - HASH_BITS)) & ~1) & HASH_MASK
    const off0 = this.hashTablePtr + (baseSlot << 4)
    const off1 = off0 + 16
    const k0 = dv.getBigUint64(off0, true)
    let off
    if (k0 === 0n || k0 === pcBig) off = off0
    else {
      const k1 = dv.getBigUint64(off1, true)
      if (k1 === 0n || k1 === pcBig) off = off1
      else {
        this.#evictWay ^= 1
        off = this.#evictWay ? off1 : off0
      }
    }
    dv.setBigUint64(off, pcBig, true)
    dv.setInt32(off + 8, fnIdx, true)
    dv.setInt32(off + 12, blkIdx, true)
  }

  isCompiled(pc) {
    const bi = ((pc / 4) >>> 0) & 0x7ffff
    return (this.compiledBloom[bi >>> 5] & (1 << (bi & 31))) !== 0 && this.compiled.has(pc)
  }

  bumpHot(pc) {
    const idx = ((pc >>> 2) * 2654435761) >>> 16
    const c = this.hotCounts[idx]
    if (c < 255) this.hotCounts[idx] = c + 1
    return c + 1
  }

  ensureCompiled(pc, readU32, codeMin, codeMax) {
    const existing = this.compiled.get(pc)
    if (existing !== undefined) {
      this.#insertHash(pc, existing >>> 16, existing & 0xffff)
      return true
    }
    if (this.blacklisted.has(pc)) return false
    if (this.nextFnIdx >= MAX_TABLE_SIZE) return false

    const t0 = performance.now()
    const res = compileRegion(pc, readU32, codeMin, codeMax, this.regionImports, this.compiled, this.compiledBloom, this.#readGotU64, this.#stubCodeMin, this.#stubCodeMax)
    this.stats.compileMs += performance.now() - t0
    if (!res) {
      this.blacklisted.add(pc)
      return false
    }

    if (this.nextFnIdx >= this.table.length) {
      const growBy = Math.min(this.table.length, MAX_TABLE_SIZE - this.table.length)
      if (growBy <= 0) return false
      this.table.grow(growBy)
    }
    const fnIdx = this.nextFnIdx++
    this.table.set(fnIdx, res.fn)

    const bloom = this.compiledBloom
    for (let blkIdx = 0; blkIdx < OUT_COUNT; blkIdx++) {
      const epc = OUT_PC[blkIdx]
      if (!this.compiled.has(epc)) {
        this.compiled.set(epc, fnIdx * 65536 + blkIdx)
        const bi = ((epc / 4) >>> 0) & 0x7ffff
        bloom[bi >>> 5] |= (1 << (bi & 31))
        this.#insertHash(epc, fnIdx, blkIdx)
      }
    }
    const entry = this.compiled.get(pc)
    this.#insertHash(pc, entry >>> 16, entry & 0xffff)

    this.stats.regionsCompiled++
    this.stats.blocksCompiled += res.blocks
    this.stats.wasmBytes += res.wasmBytes
    return true
  }

  // Zero-allocation hot burst runner (writes lastExecuted / lastBlocks / lastNextPc)
  runBurstFast(pc, stopPc, lastSymbol, budgetSlice) {
    const dv = this.dv(), s = this.statePtr
    dv.setBigUint64(s + OFF_PC, pc, true)
    dv.setBigUint64(s + OFF_STOP_PC, stopPc, true)
    dv.setBigUint64(s + OFF_LAST_SYMBOL, lastSymbol, true)
    dv.setInt32(s + OFF_BUDGET, budgetSlice, true)
    dv.setInt32(s + OFF_BLOCKS, 0, true)
    const exit = this.runLoop(s)
    const dv2 = this.dv()
    const executed = budgetSlice - dv2.getInt32(s + OFF_BUDGET, true)
    const blocks = dv2.getUint32(s + OFF_BLOCKS, true)
    const nextPc = dv2.getBigUint64(s + OFF_PC, true)
    this.lastExecuted = executed
    this.lastBlocks = blocks
    this.lastNextPc = nextPc
    this.stats.jitInstructions += executed
    this.stats.jitBlocks += blocks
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
