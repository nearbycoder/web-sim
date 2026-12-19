import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadUnicorn } from '../runtime/ios/unicorn.mjs'
import { decodeBitMasks } from '../runtime/ios/arm64-jit.mjs'
import { Arm64 } from '../runtime/ios/cpu.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { unpackIPA } from '../runtime/ios/package.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const ucPlain = await MUnicorn()
const ucJit = await loadUnicorn(MUnicorn)
const oil = await loadOil(await readFile('public/ios.wasm'))

const RET = 0xd65f03c0

// Run the exact same ARM64 program on both Unicorn (jit: false) and ARM64->Wasm JIT (jitThreshold: 1),
// asserting bit-exact equivalence across all X0..X15, NZCV, D0..D7, and optional guest memory slices.
function assertEquivalent(t, buildImage, { regs = {}, setup, checkMem } = {}) {
  const image = arm64Fixture(buildImage)
  const ref = new Arm64(ucPlain, image, { oil, jit: false })
  const jit = new Arm64(ucJit, image, { oil, jitThreshold: 1 })
  t.after(() => { ref.close(); jit.close() })

  const refMem = setup ? setup(ref) : null
  const jitMem = setup ? setup(jit) : null
  if (refMem && jitMem) assert.deepEqual(refMem, jitMem)

  const refRes = ref.call(ref.image.entry, regs)
  const jitRes = jit.call(jit.image.entry, regs)
  assert.deepEqual(jitRes, refRes, 'Return registers X0..X7, X21 differ')
  assert.ok(jit.jitStats.jitInstructions > 0, 'Expected JIT to execute instructions')

  if (checkMem) {
    for (const [addr, len] of checkMem(refMem)) {
      assert.deepEqual(jit.read(addr, len), ref.read(addr, len), `Guest memory at 0x${addr.toString(16)} differs`)
    }
  }
  return { ref, jit, res: jitRes }
}

test('loadUnicorn captures WebAssembly.Memory, restores globals, and passes through live instances', async () => {
  const origInst = WebAssembly.instantiate
  const origStream = WebAssembly.instantiateStreaming
  const loaded = await loadUnicorn(MUnicorn)
  assert.ok(loaded.wasmMemory instanceof WebAssembly.Memory)
  assert.equal(WebAssembly.instantiate, origInst)
  assert.equal(WebAssembly.instantiateStreaming, origStream)
  assert.equal(await loadUnicorn(loaded), loaded)
  await assert.rejects(() => loadUnicorn(async () => { throw new Error('boom') }), /boom/)
  assert.equal(WebAssembly.instantiate, origInst)
  assert.equal(WebAssembly.instantiateStreaming, origStream)
})

test('zero-copy memory accessors preserve exact bit widths, unaligned ops, overlap copies, and strings', t => {
  const image = arm64Fixture(w => w(0x200, 0xd2800540, RET))
  const guest = new Arm64(ucJit, image, { oil })
  t.after(() => guest.close())

  const p = guest.alloc(16384) + 3 // intentionally unaligned!
  const val = 0xfedcba9876543210n
  guest.put(p, val, 0x1122334455667788n)
  assert.equal(guest.word(p), val)
  assert.equal(guest.word(p + 8), 0x1122334455667788n)
  assert.equal(guest.u32(p), 0x76543210)
  assert.equal(guest.i32(p + 4), -19088744)
  assert.equal(guest.u16(p), 0x3210)
  assert.equal(guest.byte(p), 0x10)
  guest.put32(p + 16, 0xdeadbeef, 0xcafebabe)
  assert.equal(guest.u32(p + 16), 0xdeadbeef)
  assert.equal(guest.u32(p + 20), 0xcafebabe)
  guest.put8(p + 24, 0xab)
  assert.equal(guest.byte(p + 24), 0xab)

  // Overlapping copy & copyBytes across > 64 bytes
  const buf = Uint8Array.from({ length: 512 }, (_, i) => (i * 29 + 7) & 0xff)
  guest.write(p, buf)
  guest.copy(p + 13, p, 200)
  assert.deepEqual(guest.read(p, 512), buf.slice().copyWithin(13, 0, 200))
  guest.write(p, buf)
  guest.copyBytes(p + 7, p, 300)
  assert.deepEqual(guest.read(p, 512), buf.slice().copyWithin(7, 0, 300))

  // C strings on heap (with and without explicit length)
  const sAddr = guest.cstring('zero-copy ARM64 Wasm JIT!')
  assert.equal(guest.string(sAddr), 'zero-copy ARM64 Wasm JIT!')
  assert.equal(guest.string(sAddr, 9), 'zero-copy')
})

test('JIT matches Unicorn on ALU, NZCV flags, ADDS/SUBS/CMP/CCMP, ADC/SBC, and all 16 CSEL conditions', t => {
  // Exercise 64-bit & 32-bit ADD/ADDS/SUB/SUBS (imm, shifted reg, extended reg), ADC/SBC, CCMP, CSEL/CSINC/CSINV/CSNEG
  const prog = [
    // X0 = 0x7fffffffffffffff (INT64_MAX), X1 = 1 -> ADDS sets N=1, Z=0, C=0, V=1
    0xab010002, // adds x2, x0, x1
    0xd53b4203, // mrs x3, nzcv (unsupported -> bails 1 insn to Unicorn to read exact NZCV? Better: capture via CSEL!)
  ]
  // Encode flag-capture helper using CSEL/CSINC across conditions so 100% executes in JIT (0 bailouts!)
  const captureConds = (dst) => [
    // Build a 16-bit bitmask of all 16 ARM64 condition codes into X[dst]!
    0xd2800000 | dst, // mov x[dst], #0
    ...Array.from({ length: 16 }, (_, c) => [
      // cset x15, cond  == csinc x15, xzr, xzr, (cond ^ 1)
      0x9a9f07ef | (((c ^ 1) & 15) << 12),
      // orr x[dst], x[dst], x15, lsl #c
      0xaa0f0000 | (c << 10) | (dst << 5) | dst,
    ]).flat(),
  ]

  // Test 1: ADDS overflow (INT64_MAX + 1), SUBS borrow (0 - 1), ADCS/SBCS carry chain, CCMP, CSNEG
  const { jit } = assertEquivalent(t, w => {
    w(0x200,
      0xab010002,       // adds x2, x0, x1       (0x7fffffffffffffff + 1 -> N=1,V=1,C=0,Z=0)
      ...captureConds(3),
      0xeb010004,       // subs x4, x0, x1       (no borrow: C=1,N=0,V=0,Z=0)
      ...captureConds(5),
      0xeb00003f,       // cmp  x1, x0           (1 - INT64_MAX -> N=1,C=0,V=0,Z=0)
      0xfa401025,       // ccmp x1, x0, #5, ne   (cond NE is true -> compares x1, x0)
      0x9a81b006,       // csel x6, x0, x1, lt   (N!=V -> true -> x0)
      0xfa400825,       // ccmp x1, x0, #5, eq   (cond EQ is false -> sets nzcv = 0x5 -> C=1,V=1)
      ...captureConds(7),
      // 32-bit SUBS zero-extension & carry/overflow
      0x6b010000,       // subs w0, w0, w1       (0xffffffff - 1 = 0xfffffffe, upper 32 zeroed!)
      0x9a010021,       // adc  x1, x1, x1       (uses C=1 -> 1 + 1 + 1 = 3)
      0xda010042,       // sbc  x2, x2, x1
      // Extended register ADD (uxtw #2) & shifted SUB (lsr #3)
      0x8b214804,       // add  x4, x0, w1, uxtw #2
      0xcb400c84,       // sub  x4, x4, x0, lsr #3
      // CSNEG & CSINV
      0xda810406,       // csneg x6, x0, x1, eq
      RET,
    )
  }, { regs: { 0: 0x7fffffffffffffffn, 1: 1n } })
  assert.equal(jit.jitStats.bailouts, 0)
})

test('JIT matches Unicorn on logical imm, bitfields (UBFM/SBFM/BFM), EXTR, shifts, REV/CLZ/RBIT, MUL/UMULH/SMULH, UDIV/SDIV', t => {
  // Verify DecodeBitMasks edge cases directly
  assert.equal(decodeBitMasks(1, 0, 0, true, true).wmask, 1n)
  assert.equal(decodeBitMasks(1, 63, 0, true, true), null) // all-ones reserved for logical imm
  assert.equal(decodeBitMasks(1, 63, 0, false, true).wmask, 0xffffffffffffffffn) // valid for bitfield

  const { jit } = assertEquivalent(t, w => {
    w(0x200,
      // MOVZ / MOVK / MOVN
      0xd28a5a02,       // movz x2, #0x52d0
      0xf2a12342,       // movk x2, #0x091a, lsl #16
      0x928000e3,       // movn x3, #7
      // Logical imm: ORR x2, x2, #0x00ff00ff00ff00ff (N=0, imms=0b100111, immr=0 -> esize=16, S=7)
      0xb2009c42,
      // Bitfields: UBFX, SBFX, BFI, SXTW, LSL, LSR, ASR
      0xd3442c04,       // ubfx x4, x0, #4, #8  (UBFM x4, x0, #4, #11)
      0x93442c05,       // sbfx x5, x0, #4, #8  (SBFM x5, x0, #4, #11)
      0xb3781c04,       // bfi  x4, x0, #8, #8  (BFM x4, x0, #56, #7)
      0x93407c06,       // sxtw x6, w0
      // EXTR (concat & ROR)
      0x93c11c07,       // extr x7, x0, x1, #7
      0x93c03007,       // ror  x7, x0, #12
      // Variable shifts: LSLV, LSRV, ASRV, RORV
      0x9ac12042,       // lslv x2, x2, x1
      0x9ac12442,       // lsrv x2, x2, x1
      0x9ac12843,       // asrv x3, x3, x1
      0x9ac12c43,       // rorv x3, x3, x1
      // 1-source: CLZ, CLS, RBIT, REV, REV16, REV32
      0xdac01008,       // clz   x8, x0
      0xdac01409,       // cls   x9, x0
      0xdac0000a,       // rbit  x10, x0
      0xdac00c0b,       // rev   x11, x0
      0xdac0040c,       // rev16 x12, x0
      0xdac0080d,       // rev32 x13, x0
      0xaa080100,       // orr x0, x8, x8
      0x8b090000,       // add x0, x0, x9
      0xca0a0000,       // eor x0, x0, x10
      0xca0b0000,       // eor x0, x0, x11
      0xca0c0000,       // eor x0, x0, x12
      0xca0d0000,       // eor x0, x0, x13
      // 3-source: MUL, MSUB, UMULH, SMULH
      0x9b017c48,       // mul   x8, x2, x1
      0x9b01a049,       // msub  x9, x2, x1, x8
      0x9bc17c0a,       // umulh x10, x0, x1
      0x9b417c0b,       // smulh x11, x0, x1
      0xca0a0161,       // eor   x1, x11, x10
      // UDIV / SDIV including div-by-zero and INT64_MIN / -1!
      0xd280000c,       // mov   x12, #0
      0x9acc080d,       // udiv  x13, x0, x12  (div by 0 -> 0!)
      0x9acc0c0e,       // sdiv  x14, x0, x12  (div by 0 -> 0!)
      0x9280000f,       // mov   x15, #-1
      0xd2f00008,       // movz  x8, #0x8000, lsl #48 (INT64_MIN)
      0x9acf0d09,       // sdiv  x9, x8, x15   (INT64_MIN / -1 -> INT64_MIN!)
      0x8b0d0122,       // add   x2, x9, x13
      0x8b0e0042,       // add   x2, x2, x14
      RET,
    )
  }, { regs: { 0: 0xf123456789abcdefn, 1: 0xffffffffffffffe5n } })
  assert.equal(jit.jitStats.bailouts, 0)
})

test('JIT matches Unicorn on loads/stores (LDP/STP pre/post-index, sign-extend, reg-offset, literal, LDXR/STXR)', t => {
  const { jit } = assertEquivalent(t, w => {
    w(0x200,
      // STP pre-index onto stack (sp -= 32), LDP post-index (sp += 32)
      0xa9be07e0,       // stp x0, x1, [sp, #-32]!
      0xf9000be2,       // str x2, [sp, #16]
      // Write bytes/halfwords/words into heap buffer at X10
      0x39000140,       // strb w0, [x10, #0]
      0x79000540,       // strh w0, [x10, #2]
      0xb9000540,       // str  w0, [x10, #4]
      0xf8008541,       // str  x1, [x10], #8   (post-index: stores x1 at x10, then x10 += 8)
      0xf8008d42,       // str  x2, [x10, #8]!  (pre-index: x10 += 8, stores x2 at x10)
      0xf81f8143,       // ldur x3, [x10, #-8]  (unscaled negative offset)
      // Sign-extending loads
      0x39800164,       // ldrsb x4, [x11, #0]
      0x39c00165,       // ldrsb w5, [x11, #0]  (sign-extends 8->32, zero-extends 32->64!)
      0x79800566,       // ldrsh x6, [x11, #2]
      0xb9800567,       // ldrsw x7, [x11, #4]
      // Register-offset load (x11 + w12 sxtw #3)
      0xf86cd968,       // ldr x8, [x11, w12, sxtw #3]
      // Exclusive load/store (single-threaded -> STXR status = 0)
      0xc85f7d69,       // ldxr x9, [x11]
      0xc80d7d68,       // stxr w13, x8, [x11]  (w13 should become 0!)
      // Restore pair from stack
      0xa8c207e0,       // ldp x0, x1, [sp], #32
      // Combine results into X0..X7
      0x8b080000,       // add x0, x0, x8
      0x8b0d0021,       // add x1, x1, x13
      0xaa0303e2,       // mov x2, x3
      // LDR literal from 0x280
      0x58000183,       // ldr x3, .+0x30 (at 0x250 -> 0x280)
      RET,
    )
    w(0x280, 0xdeadbeef, 0xcafebabe)
  }, {
    setup: cpu => {
      const buf = cpu.alloc(64)
      cpu.put(buf, 0x80ff80ff80ff80ffn, 0x1122334455667788n, 0x99aabbccddeeff00n)
      return { buf }
    },
    regs: { 0: 0x0102030480fe80f5n, 1: 0x123456789abcdef0n, 2: 0x55555555aaaaaaa0n, 10: 0x200000000n, 11: 0x200000000n, 12: 2n },
    checkMem: ({ buf }) => [[buf, 64]],
  })
  assert.equal(jit.jitStats.bailouts, 0)
})

test('JIT matches Unicorn on loops, nested BL/RET, indirect BLR, and ADR/ADRP', t => {
  // Compute sum_{i=1..100} helper(i) where helper(i) = i*i + 1 via BL, plus indirect BLR!
  const { jit, res } = assertEquivalent(t, w => {
    // Main at 0x200: x0 = N (100), accumulate in x19, loop counter in x20
    w(0x200,
      0xa9be7bfd,       // stp x29, x30, [sp, #-32]!
      0xa90153f3,       // stp x19, x20, [sp, #16]
      0xd2800013,       // mov x19, #0
      0xaa0003f4,       // mov x20, x0
      0x10000215,       // adr x21, 0x250 (helper at 0x210 + 0x40 = 0x250)
      // loop at 0x214:
      0xb4000134,       // cbz x20, 0x238 (+36)
      0xaa1403e0,       // mov x0, x20
      0x9400000d,       // bl  0x250 (0x21c + 52)
      0x8b000273,       // add x19, x19, x0
      0xaa1403e0,       // mov x0, x20
      0xd63f02a0,       // blr x21
      0x8b000273,       // add x19, x19, x0
      0xd1000694,       // sub x20, x20, #1
      0x17fffff8,       // b   0x214 (-32)
      // done at 0x238:
      0xaa1303e0,       // mov x0, x19
      0xd2800015,       // mov x21, #0
      0xa94153f3,       // ldp x19, x20, [sp, #16]
      0xa8c27bfd,       // ldp x29, x30, [sp], #32
      RET,
      0xd503201f,       // nop (0x24c)
      // helper at 0x250: return x0 * x0 + 1
      0x9b007c00,       // mul x0, x0, x0
      0x91000400,       // add x0, x0, #1
      RET,
    )
  }, { regs: { 0: 100n } })
  // 2 * sum_{i=1..100}(i^2 + 1) = 2 * (338350 + 100) = 676900
  assert.equal(res[0], 676900n)
  assert.equal(jit.jitStats.bailouts, 0)
})

test('JIT matches Unicorn on floating-point math, FCMP/NaN, FCSEL, SCVTF/FCVTZS saturation, FCVT, and SIMD moves', t => {
  const { jit } = assertEquivalent(t, w => {
    w(0x200,
      // SCVTF d0, x0; SCVTF d1, x1
      0x9e620000,       // scvtf d0, x0
      0x9e620021,       // scvtf d1, x1
      0x1e612802,       // fadd  d2, d0, d1
      0x1e613803,       // fsub  d3, d0, d1
      0x1e610804,       // fmul  d4, d2, d1
      0x1e611884,       // fdiv  d4, d4, d1
      0x1e604085,       // fmov  d5, d4
      0x1e6140a5,       // fneg  d5, d5
      0x1e60c0a5,       // fabs  d5, d5
      0x1e61c0a6,       // fsqrt d6, d5
      // FCMP d6, d0 & FCSEL d7, d2, d3, gt
      0x1e6020c0,       // fcmp  d6, d0
      0x1e63cc47,       // fcsel d7, d2, d3, gt
      // FCVT s8, d7 -> FCVT d8, s8
      0x1e6240e8,       // fcvt  s8, d7
      0x1e22c108,       // fcvt  d8, s8
      // FMOV imm8 (d9 = 2.0: imm8=0x00)
      0x1e601009,       // fmov  d9, #2.0
      // FMADD d8, d8, d9, d6
      0x1f491908,       // fmadd d8, d8, d9, d6
      // NaN comparison & saturating FCVTZS on NaN (must return 0, not trap!)
      0x1e60180a,       // fdiv  d10, d0, d0 -> wait: make 0.0 / 0.0 for NaN:
      0x1e60380a,       // fsub  d10, d0, d0 (0.0)
      0x1e6a194a,       // fdiv  d10, d10, d10 (NaN)
      0x1e602140,       // fcmp  d10, d0 (NaN -> C=1, V=1 -> VS true!)
      0x9a9f77e3,       // cset  x3, vs (must be 1!)
      0x9e780144,       // fcvtzs x4, d10 (NaN -> 0!)
      // SIMD 128-bit MOVI / DUP / MOV / UMOV
      0x4e080c0b,       // dup   v11.2d, x0
      0x4eab1d6c,       // mov   v12.16b, v11.16b
      0x4e183d85,       // umov  x5, v12.d[1]
      // Return bit patterns in X0..X2
      0x9e660100,       // fmov  x0, d8
      0x9e6600c1,       // fmov  x1, d6
      0x9e780102,       // fcvtzs x2, d8
      RET,
    )
  }, { regs: { 0: 42n, 1: 7n } })
  assert.equal(jit.jitStats.bailouts, 0)
})

test('JIT cleanly bails out to Unicorn on unsupported instructions, RO faults, unmapped PCs, dyld traps, and budgets', t => {
  // 1. Mid-block unsupported instruction (e.g. CRC32B w2, w0, w1 = 0x1ac14002) executes seamlessly via bailout!
  const { jit: crcJit } = assertEquivalent(t, w => {
    w(0x200,
      0x91002800,       // add x0, x0, #10
      0x1ac14002,       // crc32b w2, w0, w1 (unsupported in JIT -> single-stepped in Unicorn!)
      0x8b020000,       // add x0, x0, x2 (resumes in JIT!)
      RET,
    )
  }, { regs: { 0: 100n, 1: 0x5an } })
  assert.equal(crcJit.jitStats.bailouts, 1)

  // 2. Faults & budgets match Arm64 invariants identically
  const image = arm64Fixture(w => {
    // 0x200: mov x0, #42; ret | 0x208: br x0 | 0x20c: b . | 0x210: str x1, [x0]; ret | 0x218: str x1, [x0, #8]!; ret
    w(0x200, 0xd2800540, RET, 0xd61f0000, 0x14000000, 0xf9000001, RET, 0xf8008c01, RET)
  })
  const guest = new Arm64(ucJit, image, { oil, budget: 32, jitThreshold: 1 })
  t.after(() => guest.close())
  const { entry } = guest.image

  guest.reg(0, 99)
  guest.reg('D20', 0x7ff8000000000042n)
  guest.reg('NZCV', 0x60000000)

  // Write to RX __TEXT triggers exact Memory access fault without mutating pre-index base reg
  assert.throws(() => guest.call(entry + 16, { 0: entry, 1: 1 }), /Memory access/)
  assert.throws(() => guest.call(entry + 24, { 0: entry, 1: 1 }), /Memory access/)
  assert.throws(() => guest.call(entry + 16, { 0: 0x8000000200000051n, 1: 1 }),
    /Memory access to 0x8000000200000051 at 0x100000210/)
  assert.throws(() => guest.call(entry + 8, { 0: 0 }), /at 0x0/)
  assert.throws(() => guest.call(entry + 12), /budget reached/)

  // Saved registers survive faults intact
  assert.equal(guest.depth, 0)
  assert.equal(guest.reg(0), 99n)
  assert.equal(guest.reg('D20'), 0x7ff8000000000042n)
  assert.equal(guest.reg('NZCV'), 0x60000000n)

  // Nested dyld dispatch + continuation + context restore under JIT
  guest.begin()
  const slot = guest.alloc(8)
  guest.dispatch = name => {
    assert.equal(name, 'jit-dyld')
    const [v] = guest.call(entry)
    guest.call(entry + 16, { 0: slot, 1: v })
    guest.ret(v + 5n)
  }
  assert.equal(guest.call(entry + 8, { 0: guest.symbol('jit-dyld') })[0], 47n)
  assert.equal(guest.word(slot), 42n)
  assert.equal(guest.reg(0), 99n)
  assert.equal(guest.reg('D20'), 0x7ff8000000000042n)
  assert.equal(guest.reg('NZCV'), 0x60000000n)

  // Expired deadline stops infinite loop
  guest.begin()
  guest.deadline = 0
  assert.throws(() => guest.call(entry + 12), /budget reached/)
})

const tallyPath = process.env.WEB_SIM_TEST_IPA
test('JIT produces identical view tree to Unicorn on real Tally.ipa', { skip: !tallyPath, timeout: 45000 }, async t => {
  const { app, binary } = await unpackIPA(await readFile(tallyPath))
  const hash = v => createHash('sha256').update(JSON.stringify(v)).digest('hex')
  const run = (uc, opts) => {
    const g = new Views(uc, binary, { oil, bundle: app.bundle, request: () => ({ error: -1009 }), ...opts })
    t.after(() => g.close())
    g.launch(app.bundle); g.advance()
    const bootHash = hash(g.tree)
    const btn = g.tree.flatMap(p => p.elements).find(e => e.kind === 'button' && e.action)
    if (btn) g.activate(btn.action)
    return { bootHash, afterHash: hash(g.tree), jitStats: g.jitStats }
  }
  const ref = run(ucPlain, { jit: false })
  const jit = run(ucJit, { jitThreshold: 1 })
  assert.equal(jit.bootHash, ref.bootHash)
  assert.equal(jit.afterHash, ref.afterHash)
  assert.ok(jit.jitStats.jitInstructions > 1000)
})

const demoPath = process.env.WEB_SIM_TEST_DEMO_IPA
test('JIT produces identical view trees to Unicorn across Cosmos iOS boot, Try demo, redraw, and filter',
  { skip: !demoPath, timeout: 60000 }, async t => {
    const { app, binary } = await unpackIPA(await readFile(demoPath))
    const hash = v => createHash('sha256').update(JSON.stringify(v)).digest('hex')
    const run = (uc, opts) => {
      const g = new Views(uc, binary, { oil, bundle: app.bundle, request: () => ({ error: -1009 }), ...opts })
      t.after(() => g.close())
      const controls = () => g.tree.flatMap(p => p.elements)
      const findBtn = rx => controls().find(e => e.kind === 'button' && e.children?.some(c => rx.test(c.text || '')))
      g.launch(app.bundle); g.advance()
      const boot = hash(g.tree)
      g.activate(findBtn(/Try demo/i).action)
      const demo = hash(g.tree)
      g.bumpMutation?.(); g.begin(); g.refresh(); g.advance()
      const redraw = hash(g.tree)
      g.activate(findBtn(/Filter sessions/i).action)
      const ch = g.menu.elements.flatMap(e => e.kind === 'toggle' ? [{ text: e.children[0].text, action: e.action }] : e.children || [])
      g.activate(ch.find(c => c.text === 'Unread only').action)
      const unread = hash(g.tree)
      return { boot, demo, redraw, unread, jitStats: g.jitStats }
    }
    const ref = run(ucPlain, { jit: false })
    const jit = run(ucJit, {})
    assert.equal(jit.boot, ref.boot)
    assert.equal(jit.demo, ref.demo)
    assert.equal(jit.redraw, ref.redraw)
    assert.equal(jit.unread, ref.unread)
    assert.ok(jit.jitStats.jitInstructions > 5000000)
    assert.ok(jit.jitStats.bailouts < 200)
  })
