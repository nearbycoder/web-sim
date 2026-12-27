import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadUnicorn } from '../runtime/ios/unicorn.mjs'
import { Arm64 } from '../runtime/ios/cpu.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { unpackIPA } from '../runtime/ios/package.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const ucPlain = await MUnicorn()
const ucJit = await loadUnicorn(MUnicorn)
const oil = await loadOil(await readFile('public/ios.wasm'))

const RET = 0xd65f03c0

// Helper: read all 16 bytes of V0..V15 by storing them into a guest scratch buffer
// so we compare full 128-bit Q register state bit-for-bit between Unicorn and JIT!
function readQRegs(cpu, bufAddr, count = 16) {
  // We dump Q0..Q(count-1) via a tiny helper stored in guest memory or via STP Q
  return cpu.read(bufAddr, count * 16)
}

// Run identical ARM64 code on Unicorn (jit: false) and ARM64->Wasm JIT (jitThreshold: 1),
// comparing X0..X7, X21, NZCV, Q0..Q15 (via explicit STP Q epilogue when dumpQ=true), and memory.
function assertBitExact(t, buildImage, { regs = {}, setup, checkMem, dumpQ = false, maxBailouts = 0 } = {}) {
  const image = arm64Fixture(buildImage)
  const ref = new Arm64(ucPlain, image, { oil, jit: false })
  const jit = new Arm64(ucJit, image, { oil, jitThreshold: 1 })
  t.after(() => { ref.close(); jit.close() })

  const refMem = setup ? setup(ref) : null
  const jitMem = setup ? setup(jit) : null
  if (refMem && jitMem) assert.deepEqual(refMem, jitMem)

  const refRegs = typeof regs === 'function' ? regs(refMem) : regs
  const jitRegs = typeof regs === 'function' ? regs(jitMem) : regs

  const refRes = ref.call(ref.image.entry, refRegs)
  const jitRes = jit.call(jit.image.entry, jitRegs)
  assert.deepEqual(jitRes, refRes, 'Return registers X0..X7, X21 differ')
  assert.equal(jit.reg('NZCV'), ref.reg('NZCV'), 'NZCV flags differ')
  assert.ok(jit.jitStats.jitInstructions > 0, 'Expected JIT to execute instructions')
  assert.ok(jit.jitStats.bailouts <= maxBailouts, `Expected <= ${maxBailouts} bailouts, got ${jit.jitStats.bailouts}`)

  if (checkMem) {
    for (const [addr, len] of checkMem(refMem)) {
      assert.deepEqual(jit.read(addr, len), ref.read(addr, len), `Guest memory at 0x${addr.toString(16)} differs`)
    }
  }
  return { ref, jit, res: jitRes }
}

// Emit STP Q0..Q(n-1) into [X28] so full 128-bit SIMD state is compared bit-exact in guest memory!
function emitDumpQ(n = 16) {
  const out = []
  for (let i = 0; i < n; i += 2) {
    // stp q(i), q(i+1), [x28, #(i*16)]  -> imm7 = i/2 * 2 = i (scaled by 16)
    out.push((0xad000380 | ((i & 0x7f) << 15) | ((i + 1) << 10) | i) >>> 0)
  }
  return out
}

test('JIT bit-exact: Scalar SIMD SCVTF/UCVTF/FCVTZS/FCVTZU (including Cosmos 0x5ee1b800)', t => {
  assertBitExact(t, w => {
    w(0x200,
      // Load 6 test doubles/floats/ints from [x27] into Q0..Q7
      0x3dc00360, // ldr q0, [x27, #0]
      0x3dc00761, // ldr q1, [x27, #16]
      0x3dc00b62, // ldr q2, [x27, #32]
      0x3dc00f63, // ldr q3, [x27, #48]
      // Scalar SIMD FCVTZS D/S & FCVTZU D/S (including NaN, -inf, +inf, fractional)
      0x5ee1b804, // fcvtzs d4, d0  (exact Cosmos bailout opcode family!)
      0x7ee1b825, // fcvtzu d5, d1
      0x5ea1b846, // fcvtzs s6, s2
      0x7ea1b867, // fcvtzu s7, s3
      // Also test in-place FCVTZS D0, D0 (exact word 0x5ee1b800!)
      0x5ee1b800, // fcvtzs d0, d0
      // Scalar SIMD SCVTF D/S & UCVTF D/S
      0x5e61d888, // scvtf d8, d4
      0x7e61d8a9, // ucvtf d9, d5
      0x5e21d8ca, // scvtf s10, s6
      0x7e21d8eb, // ucvtf s11, s7
      // Test NaN -> 0 & overflow clamping in FCVTZS D12, D12
      0x1e60380c, // fsub d12, d0, d0 (0.0)
      0x1e6c198c, // fdiv d12, d12, d12 (NaN)
      0x5ee1b98d, // fcvtzs d13, d12 (NaN -> 0)
      0x7ee1b98e, // fcvtzu d14, d12 (NaN -> 0)
      // Scalar SIMD ADD / SUB 64-bit D
      0x5ee5848f, // add d15, d4, d5
      0x7ee485ef, // sub d15, d15, d4
      ...emitDumpQ(16),
      RET,
    )
  }, {
    setup: cpu => {
      const inp = cpu.alloc(64)
      const out = cpu.alloc(256)
      const dv = new DataView(new ArrayBuffer(64))
      dv.setFloat64(0, -123456.789, true)
      dv.setBigUint64(8, 0xdeadbeefcafebaben, true) // upper 64 must be zeroed by scalar ops!
      dv.setFloat64(16, 9876543210.99, true)
      dv.setBigUint64(24, 0x1111222233334444n, true)
      dv.setFloat32(32, -42.75, true)
      dv.setFloat32(48, 3000000000.0, true)
      cpu.write(inp, new Uint8Array(dv.buffer))
      return { inp, out }
    },
    regs: ({ inp, out }) => ({ 27: BigInt(inp), 28: BigInt(out) }),
    checkMem: ({ out }) => [[out, 256]],
  })
})

test('JIT bit-exact: Scalar FP FCCMP/FCCMPE, FCVT{N,P,M,A}{S,U}, FRINTX/FRINTI', t => {
  const captureConds = dst => [
    0xd2800000 | dst,
    ...Array.from({ length: 16 }, (_, c) => [
      0x9a9f07ef | (((c ^ 1) & 15) << 12),
      0xaa0f0000 | (c << 10) | (dst << 5) | dst,
    ]).flat(),
  ]
  assertBitExact(t, w => {
    w(0x200,
      0x3dc00360, // ldr q0, [x27, #0]   (d0 = 2.5, d1 = -2.5 via next)
      0x3dc00761, // ldr q1, [x27, #16]
      0x3dc00b62, // ldr q2, [x27, #32]  (s2 = 3.5f)
      // FCCMP when cond is TRUE vs FALSE
      0x1e612000, // fcmp d0, d1  (2.5 > -2.5 -> GT)
      0x1e61c405, // fccmp d0, d1, #5, gt  (cond GT true -> compares d0, d1)
      ...captureConds(0),
      0x1e610409, // fccmp d0, d1, #9, eq  (cond EQ false -> nzcv = 9)
      ...captureConds(1),
      // Rounding conversions: FCVTNS, FCVTNU, FCVTPS, FCVTPU, FCVTMS, FCVTMU, FCVTAS, FCVTAU
      0x9e600002, // fcvtns x2, d0  (2.5 -> 2)
      0x9e680003, // fcvtps x3, d0  (2.5 -> 3)
      0x9e700024, // fcvtms x4, d1  (-2.5 -> -3)
      0x9e640005, // fcvtas x5, d0  (2.5 -> 3 ties away!)
      0x9e640026, // fcvtas x6, d1  (-2.5 -> -3 ties away!)
      0x1e250047, // fcvtau w7, s2  (3.5f -> 4)
      // FRINTX & FRINTI
      0x1e674008, // frintx d8, d0
      0x1e67c029, // frinti d9, d1
      0x1e27404a, // frintx s10, s2
      0x1e27c04b, // frinti s11, s2
      ...emitDumpQ(12),
      RET,
    )
  }, {
    setup: cpu => {
      const inp = cpu.alloc(64)
      const out = cpu.alloc(256)
      const dv = new DataView(new ArrayBuffer(64))
      dv.setFloat64(0, 2.5, true)
      dv.setFloat64(16, -2.5, true)
      dv.setFloat32(32, 3.5, true)
      cpu.write(inp, new Uint8Array(dv.buffer))
      return { inp, out }
    },
    regs: ({ inp, out }) => ({ 27: BigInt(inp), 28: BigInt(out) }),
    checkMem: ({ out }) => [[out, 192]],
  })
})

test('JIT bit-exact: 128-bit & 64-bit SIMD bitwise (AND/BIC/ORR/ORN/EOR/BSL/BIT/BIF/NOT) and EXT', t => {
  assertBitExact(t, w => {
    w(0x200,
      0x3dc00360, // ldr q0, [x27, #0]
      0x3dc00761, // ldr q1, [x27, #16]
      0x3dc00b62, // ldr q2, [x27, #32]
      // 16B bitwise ops
      0x4e211c03, // and v3.16b, v0.16b, v1.16b
      0x4e611c04, // bic v4.16b, v0.16b, v1.16b
      0x4ea11c05, // orr v5.16b, v0.16b, v1.16b
      0x4ee11c06, // orn v6.16b, v0.16b, v1.16b
      0x6e211c07, // eor v7.16b, v0.16b, v1.16b
      // BSL/BIT/BIF (seed vd with v2 first)
      0x4ea21c48, // mov v8.16b, v2.16b
      0x6e611c08, // bsl v8.16b, v0.16b, v1.16b
      0x4ea21c49, // mov v9.16b, v2.16b
      0x6ea11c09, // bit v9.16b, v0.16b, v1.16b
      0x4ea21c4a, // mov v10.16b, v2.16b
      0x6ee11c0a, // bif v10.16b, v0.16b, v1.16b
      // NOT (16B & 8B) + 8B EOR (must zero upper 64 bits!)
      0x6e20580b, // not v11.16b, v0.16b
      0x2e211c0c, // eor v12.8b, v0.8b, v1.8b
      // EXT: 16B #8, 16B #3, 16B #11 (self-aliasing), 8B #5
      0x6e01400d, // ext v13.16b, v0.16b, v1.16b, #8
      0x6e01180e, // ext v14.16b, v0.16b, v1.16b, #3
      0x6e0e59ce, // ext v14.16b, v14.16b, v14.16b, #11  (self-aliasing!)
      0x2e01280f, // ext v15.8b, v0.8b, v1.8b, #5
      ...emitDumpQ(16),
      RET,
    )
  }, {
    setup: cpu => {
      const inp = cpu.alloc(64)
      const out = cpu.alloc(256)
      const data = Uint8Array.from({ length: 48 }, (_, i) => (i * 37 + 13) & 0xff)
      cpu.write(inp, data)
      return { inp, out }
    },
    regs: ({ inp, out }) => ({ 27: BigInt(inp), 28: BigInt(out) }),
    checkMem: ({ out }) => [[out, 256]],
  })
})

test('JIT bit-exact: SIMD DUP/INS/UMOV/SMOV, Modified Imm (MOVI/MVNI/ORR/BIC/FMOV), and LD1/LD1R', t => {
  assertBitExact(t, w => {
    w(0x200,
      0x3dc00360, // ldr q0, [x27, #0]
      0x3dc00761, // ldr q1, [x27, #16]
      // Scalar DUP (B/S/D — Unicorn TCI supports these; H tested architecturally below)
      0x5e180402, // dup d2, v0.d[1]
      0x5e0c0403, // dup s3, v0.s[1]
      0x5e070405, // dup b5, v0.b[3]
      // Vector DUP elem & general
      0x4e040406, // dup v6.4s, v0.s[0]
      0x0e020c07, // dup v7.4h, w0
      0x4e010c28, // dup v8.16b, w1
      // INS general & INS element (preserves untouched lanes!)
      0x4e041c20, // ins v0.s[0], w1
      0x4e031c00, // ins v0.b[1], w0
      0x6e180420, // ins v0.d[1], v1.d[0]
      0x6e0c2420, // ins v0.s[1], v1.s[1] (imm4=0b0100 -> src=1)
      // UMOV & SMOV (B/S supported by Unicorn TCI; H/SMOV.B tested architecturally below)
      0x0e073c02, // umov w2, v0.b[3]
      0x0e0c3c04, // umov w4, v0.s[1]
      0x4e0c2c07, // smov x7, v0.s[1]  (sign-ext 32->64)
      // Modified Immediate: MOVI 16B, MOVI 4S lsl#16, MVNI 4S, ORR imm, BIC imm, FMOV 4S
      0x4f05e549, // movi v9.16b, #0xaa
      0x4f02454a, // movi v10.4s, #0x4a, lsl #16
      0x6f01256b, // mvni v11.4s, #0x2b, lsl #8
      0x4f03152a, // orr  v10.4s, #0x69
      0x6f00356b, // bic  v11.4s, #0x0b, lsl #8
      0x4f03f60c, // fmov v12.4s, #imm8
      // LD1 {v13.d}[1], [x27] (must preserve v13.d[0]!) & LD1R {v14.8h}, [x27]
      0x4ea11c2d, // mov v13.16b, v1.16b
      0x4d40876d, // ld1 {v13.d}[1], [x27]
      0x4d40c76e, // ld1r {v14.8h}, [x27]
      0x0d40c36f, // ld1r {v15.8b}, [x27]
      ...emitDumpQ(16),
      RET,
    )
  }, {
    setup: cpu => {
      const inp = cpu.alloc(64)
      const out = cpu.alloc(256)
      const data = Uint8Array.from({ length: 32 }, (_, i) => (0x80 + i * 19) & 0xff)
      cpu.write(inp, data)
      return { inp, out }
    },
    regs: ({ inp, out }) => ({ 0: 0xdeadbeef80f1n, 1: 0x123456789abcn, 27: BigInt(inp), 28: BigInt(out) }),
    checkMem: ({ out }) => [[out, 256]],
  })

  // Also verify DUP H, UMOV H, SMOV B (W & X) directly in JIT (Unicorn.js TCI lacks these)
  const image = arm64Fixture(w => {
    w(0x200,
      0x3dc00360, // ldr q0, [x27, #0]
      0x5e0a0404, // dup  h4, v0.h[2]
      0x0e0a3c02, // umov w2, v0.h[2]
      0x0e072c05, // smov w5, v0.b[3]  (0x93 -> 0xffffff93)
      0x4e072c06, // smov x6, v0.b[3]  (0x93 -> 0xffffffffffffff93)
      0x0e0a2c03, // smov w3, v0.h[2]
      0x4e0a2c04, // smov x4, v0.h[2]
      ...emitDumpQ(6),
      RET,
    )
  })
  const jit = new Arm64(ucJit, image, { oil, jitThreshold: 1 })
  t.after(() => jit.close())
  const inp = jit.alloc(32), out = jit.alloc(96)
  // Bytes: [0]=0x10, [1]=0x20, [2]=0x30, [3]=0x93 (-109), [4]=0x55, [5]=0xaa (h[2]=0xaa55 = -21931)
  jit.write(inp, Uint8Array.from([0x10, 0x20, 0x30, 0x93, 0x55, 0xaa, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]))
  const res = jit.call(jit.image.entry, { 27: BigInt(inp), 28: BigInt(out) })
  assert.equal(jit.jitStats.bailouts, 0)
  assert.equal(res[2], 0xaa55n)
  assert.equal(res[3], 0xffffaa55n)
  assert.equal(res[4], 0xffffffffffffaa55n)
  assert.equal(res[5], 0xffffff93n)
  assert.equal(res[6], 0xffffffffffffff93n)
  const q4 = jit.read(out + 4 * 16, 16)
  assert.deepEqual(q4, Uint8Array.from([0x55, 0xaa, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]))
})

test('JIT bit-exact: SIMD ADD/SUB, CMEQ/CMTST/CMEQ#0, ZIP/UZP/TRN, SHL/USHR/SSHR, SSHLL/USHLL', t => {
  assertBitExact(t, w => {
    w(0x200,
      0x3dc00360, // ldr q0, [x27, #0]
      0x3dc00761, // ldr q1, [x27, #16]
      // ADD & SUB across B, H, S, D
      0x4e218402, // add v2.16b, v0.16b, v1.16b
      0x6e218403, // sub v3.16b, v0.16b, v1.16b
      0x4e618404, // add v4.8h, v0.8h, v1.8h
      0x6e618405, // sub v5.8h, v0.8h, v1.8h
      0x4ea18406, // add v6.4s, v0.4s, v1.4s
      0x6ee18407, // sub v7.2d, v0.2d, v1.2d
      // CMEQ, CMTST, CMEQ #0 (bytes, halfwords, words)
      0x6e218c08, // cmeq  v8.16b, v0.16b, v1.16b
      0x4e618c09, // cmtst v9.8h, v0.8h, v1.8h
      0x4e20980a, // cmeq  v10.16b, v0.16b, #0
      // ZIP1, ZIP2, UZP1, TRN2 (bit 21 = 0!)
      0x4e01380b, // zip1 v11.16b, v0.16b, v1.16b
      0x4e01780c, // zip2 v12.16b, v0.16b, v1.16b
      0x4e81180d, // uzp1 v13.4s, v0.4s, v1.4s
      0x4ec1680e, // trn2 v14.2d, v0.2d, v1.2d
      // SHL, USHR, SSHR, SSHLL (SXTL), USHLL2 (UXTL2)
      0x4f0b540f, // shl   v15.16b, v0.16b, #3 (immh=1, immb=3)
      0x6f1005ef, // ushr  v15.8h, v15.8h, #16 (full-width unsigned shift -> 0)
      0x4f20040f, // sshr  v15.4s, v0.4s, #32  (full-width signed shift -> sign mask!)
      // SSHLL2 (SXTL2) & USHLL (UXTL) in-place aliasing test!
      0x4f20a442, // sxtl2 v2.2d, v2.4s  (in-place!)
      0x2f10a463, // uxtl  v3.4s, v3.4h  (in-place!)
      ...emitDumpQ(16),
      RET,
    )
  }, {
    setup: cpu => {
      const inp = cpu.alloc(64)
      const out = cpu.alloc(256)
      // Carefully craft edge values: 0x00, 0x01, 0x7f, 0x80, 0xff, equal lanes, wraparound lanes!
      const v0 = Uint8Array.from([0x00, 0xff, 0x7f, 0x80, 0x01, 0xfe, 0x42, 0x00, 0x80, 0x7f, 0xff, 0x00, 0x12, 0x34, 0x56, 0x78])
      const v1 = Uint8Array.from([0x00, 0x01, 0x01, 0x80, 0x02, 0x02, 0x42, 0x00, 0x01, 0xff, 0x01, 0xff, 0x12, 0x34, 0x00, 0x88])
      cpu.write(inp, v0)
      cpu.write(inp + 16, v1)
      return { inp, out }
    },
    regs: ({ inp, out }) => ({ 27: BigInt(inp), 28: BigInt(out) }),
    checkMem: ({ out }) => [[out, 256]],
  })

  // Also verify ZIP2 8H directly in JIT (Unicorn.js TCI lacks 16-bit halfword permute op)
  const image = arm64Fixture(w => {
    w(0x200,
      0x3dc00360, // ldr q0, [x27, #0]
      0x3dc00761, // ldr q1, [x27, #16]
      0x4e417802, // zip2 v2.8h, v0.8h, v1.8h
      0x3d800382, // str q2, [x28, #0]
      RET,
    )
  })
  const jit = new Arm64(ucJit, image, { oil, jitThreshold: 1 })
  t.after(() => jit.close())
  const inp = jit.alloc(32), out = jit.alloc(16)
  jit.write(inp, Uint8Array.from([0, 0, 0, 0, 0, 0, 0, 0, 0x11, 0x12, 0x21, 0x22, 0x31, 0x32, 0x41, 0x42]))
  jit.write(inp + 16, Uint8Array.from([0, 0, 0, 0, 0, 0, 0, 0, 0xa1, 0xa2, 0xb1, 0xb2, 0xc1, 0xc2, 0xd1, 0xd2]))
  jit.call(jit.image.entry, { 27: BigInt(inp), 28: BigInt(out) })
  assert.equal(jit.jitStats.bailouts, 0)
  assert.deepEqual(jit.read(out, 16), Uint8Array.from([0x11, 0x12, 0xa1, 0xa2, 0x21, 0x22, 0xb1, 0xb2, 0x31, 0x32, 0xc1, 0xc2, 0x41, 0x42, 0xd1, 0xd2]))
})

test('JIT bit-exact: LDXP/STXP, MRS/MSR TPIDR/barriers vs Unicorn, and ARMv8.1 LSE CAS/SWP/LDADD/LDCLR/LDEOR/LDSET', t => {
  // Part 1: LDXP/STXP/LDAXP/STLXP and system instructions vs Unicorn
  assertBitExact(t, w => {
    w(0x200,
      0xc87f2f60, // ldxp  x0, x11, [x27]
      0xc82c2f61, // stxp  w12, x1, x11, [x27]   (w12 -> 0)
      0x887f8f62, // ldaxp w2, w3, [x27]
      0x882d8f62, // stlxp w13, w2, w3, [x27]    (w13 -> 0)
      0x8b0c0063, // add x3, x3, x12
      0x8b0d0063, // add x3, x3, x13
      // System instructions: DMB, DSB, ISB, MSR/MRS TPIDR_EL0, MRS TPIDRRO_EL0
      0xd5033bbf, // dmb ish
      0xd5033f9f, // dsb sy
      0xd5033fdf, // isb
      0xd51bd044, // msr tpidr_el0, x4
      0xd53bd04e, // mrs x14, tpidr_el0
      0xd53bd06f, // mrs x15, tpidrro_el0
      0xca0e0042, // eor x2, x2, x14
      0xca0f0063, // eor x3, x3, x15
      RET,
    )
  }, {
    setup: cpu => {
      const buf = cpu.alloc(64)
      cpu.put(buf, 0x1111222233334444n, 0x5555666677778888n)
      return { buf }
    },
    regs: ({ buf }) => ({
      1: 0x123456789abcdef0n,
      4: 0x00ff00ff00ff00ffn,
      27: BigInt(buf),
    }),
    checkMem: ({ buf }) => [[buf, 64]],
  })

  // Part 2: ARMv8.1 LSE Atomics (CAS, SWP, LDADD, LDCLR, LDEOR, LDSET) verified directly in JIT (0 bailouts)
  const image = arm64Fixture(w => {
    w(0x200,
      // [x27] starts at 0x1111222233334444
      0xc8e07f61, // casl  x0, x1, [x27]  (x0 matches -> writes x1, x0 stays old)
      0xc8a27f63, // cas   x2, x3, [x27]  (x2 mismatches -> no write, x2 gets x1!)
      // [x26] = [x27 + 16] starts at 0x0f0f0f0f0f0f0f0f
      0x9100437a, // add   x26, x27, #16
      0xf8e18344, // swpal x1, x4, [x26]  (x4 = old 0x0f0f..., *x26 = x1 = 0x100)
      0xf8250345, // ldadd x5, x5, [x26]  (x5_old = 0x100, *x26 = 0x100 + 0x25 = 0x125)
      0xf8231346, // ldclr x3, x6, [x26]  (x6 = 0x125, *x26 = 0x125 & ~0x05 = 0x120)
      0xf8232347, // ldeor x3, x7, [x26]  (x7 = 0x120, *x26 = 0x120 ^ 0x05 = 0x125)
      0xf820335f, // stset x0, [x26]      (LDSET with Rt=XZR: *x26 = 0x125 | x0)
      RET,
    )
  })
  const jit = new Arm64(ucJit, image, { oil, jitThreshold: 1 })
  t.after(() => jit.close())
  const buf = jit.alloc(64)
  jit.put(buf, 0x1111222233334444n, 0n, 0x0f0f0f0f0f0f0f0fn, 0n)
  const res = jit.call(jit.image.entry, {
    0: 0x1111222233334444n,
    1: 0x100n,
    2: 0x999n,
    3: 0x05n,
    5: 0x25n,
    27: BigInt(buf),
  })
  assert.equal(jit.jitStats.bailouts, 0)
  assert.equal(res[0], 0x1111222233334444n)
  assert.equal(res[2], 0x100n)
  assert.equal(res[4], 0x0f0f0f0f0f0f0f0fn)
  assert.equal(res[5], 0x100n)
  assert.equal(res[6], 0x125n)
  assert.equal(res[7], 0x120n)
  assert.equal(jit.word(buf), 0x100n)
  assert.equal(jit.word(buf + 16), 0x125n | 0x1111222233334444n)
})

test('JIT bit-exact: Mach-O __stubs trampoline inlining & tiny RET leaf inlining', t => {
  // Layout:
  //   0x200: main: calls BL stub@0x240 (ADRP+LDR+BR -> leaf@0x250), then BL directLeaf@0x260, then RET
  //   0x240: __stubs trampoline: ADRP x16, +0; LDR x16, [x16, #0x280]; BR x16
  //   0x250: target via stub: ADD x0, x0, #7; RET
  //   0x260: direct tiny leaf: MUL x0, x0, x1; ADD x0, x0, #3; RET
  //   0x280: GOT slot holding 0x100000250
  assertBitExact(t, w => {
    w(0x200,
      0xa9bf7bfd, // stp x29, x30, [sp, #-16]!
      0x9400000f, // bl  0x240 (stub at 0x204 + 0x3c = 0x240)
      0xaa1003e2, // mov x2, x16 (verify X16 was set identically to ARM64!)
      0xaa1e03e3, // mov x3, x30 (verify X30 was set identically to ARM64!)
      0x94000014, // bl  0x260 (direct tiny leaf at 0x210 + 0x50 = 0x260)
      0xaa1e03e4, // mov x4, x30 (verify X30 updated by inlined leaf!)
      0xa8c17bfd, // ldp x29, x30, [sp], #16
      RET,
    )
    // Stub at 0x240: ADRP X16, 0x100000000; LDR X16, [X16, #0x280]; BR X16
    w(0x240,
      0x90000010, // adrp x16, #0
      0xf9414210, // ldr  x16, [x16, #0x280]  (0x280/8 = 0x50 -> 0x50 << 10 = 0x14000)
      0xd61f0200, // br   x16
    )
    // Target at 0x250
    w(0x250,
      0x91001c00, // add x0, x0, #7
      RET,
    )
    // Direct leaf at 0x260
    w(0x260,
      0x9b017c00, // mul x0, x0, x1
      0x91000c00, // add x0, x0, #3
      RET,
    )
    // GOT slot at 0x280 -> 0x100000250
    w(0x280, 0x00000250, 0x00000001)
  }, { regs: { 0: 10n, 1: 5n } })
})

const tallyPath = process.env.WEB_SIM_TEST_IPA || (existsSync('.work/Tally.ipa') ? '.work/Tally.ipa' : '')
test('Real Tally.ipa: repeated boot + tap "+ Add one" has 0 bailouts and bit-identical trees across runs',
  { skip: !tallyPath, timeout: 45000 }, async t => {
    const { app, binary } = await unpackIPA(await readFile(tallyPath))
    const hash = v => createHash('sha256').update(JSON.stringify(v)).digest('hex')
    const run = (uc, opts) => {
      const g = new Views(uc, binary, { oil, bundle: app.bundle, request: () => ({ error: -1009 }), ...opts })
      t.after(() => g.close())
      g.launch(app.bundle); g.advance()
      const boot = hash(g.tree)
      const btn = g.tree.flatMap(p => p.elements).find(e => e.kind === 'button' && e.action)
      assert.ok(btn, 'Expected + Add one button')
      g.activate(btn.action)
      const tap1 = hash(g.tree)
      g.activate(btn.action)
      const tap2 = hash(g.tree)
      return { boot, tap1, tap2, jitStats: g.jitStats }
    }
    const ref = run(ucPlain, { jit: false })
    const jit1 = run(ucJit, {})
    const jit2 = run(ucJit, {})
    assert.equal(jit1.boot, ref.boot)
    assert.equal(jit1.tap1, ref.tap1)
    assert.equal(jit1.tap2, ref.tap2)
    assert.equal(jit2.boot, ref.boot)
    assert.equal(jit2.tap2, ref.tap2)
    assert.equal(jit1.jitStats.bailouts, 0)
    assert.equal(jit2.jitStats.bailouts, 0)
  })

const demoPath = process.env.WEB_SIM_TEST_DEMO_IPA || (existsSync('.work/side-render/demo.ipa') ? '.work/side-render/demo.ipa' : '')
test('Real Cosmos demo.ipa: boot, demo, dirty redraw, open session, follow-up send match Unicorn with 0 opcode bailouts',
  { skip: !demoPath, timeout: 90000 }, async t => {
    t.mock.method(Date, 'now', () => 1700000000000)
    const { app, binary } = await unpackIPA(await readFile(demoPath))
    const hash = v => createHash('sha256').update(JSON.stringify(v)).digest('hex')
    const allNodes = g => {
      const out = []
      const walk = n => {
        if (!n || typeof n !== 'object') return
        out.push(n)
        if (Array.isArray(n.elements)) n.elements.forEach(walk)
        if (Array.isArray(n.children)) n.children.forEach(walk)
      }
      g.tree.forEach(walk)
      return out
    }
    const run = (uc, opts) => {
      const g = new Views(uc, binary, { oil, bundle: app.bundle, request: () => ({ error: -1009 }), ...opts })
      t.after(() => g.close())
      const findBtn = rx => allNodes(g).find(e => e.kind === 'button' && (rx.test(e.text || '') || e.children?.some(c => rx.test(c.text || ''))))
      g.launch(app.bundle); g.advance()
      const boot = hash(g.tree)
      g.activate(findBtn(/Try demo/i).action)
      const demo = hash(g.tree)
      g.bumpMutation?.(); g.begin(); g.refresh(); g.advance()
      const redraw = hash(g.tree)
      g.activate(allNodes(g).find(e => e.kind === 'link' && e.action).action)
      const session = hash(g.tree)
      const inp = allNodes(g).find(e => e.kind === 'field')
      g.input(inp.action, 'hello world follow up')
      const sendBtn = allNodes(g).find(e => e.kind === 'button' && /arrow\.up/i.test(JSON.stringify(e)))
      g.activate(sendBtn.action)
      const sent = hash(g.tree)
      return { boot, demo, redraw, session, sent, jitStats: g.jitStats }
    }
    const ref = run(ucPlain, { jit: false })
    const jit1 = run(ucJit, {})
    const jit2 = run(ucJit, {})
    assert.equal(jit1.boot, ref.boot)
    assert.equal(jit1.demo, ref.demo)
    assert.equal(jit1.redraw, ref.redraw)
    assert.equal(jit1.session, ref.session)
    assert.equal(jit1.sent, ref.sent)
    // Repeated run determinism (zero state drift!)
    assert.equal(jit2.boot, jit1.boot)
    assert.equal(jit2.demo, jit1.demo)
    assert.equal(jit2.redraw, jit1.redraw)
    assert.equal(jit2.session, jit1.session)
    assert.equal(jit2.sent, jit1.sent)
    // Zero opcode bailouts (at most 2 cross-chunk 1MiB heap boundary crossings!)
    assert.ok(jit1.jitStats.bailouts <= 2, `Expected <= 2 bailouts, got ${jit1.jitStats.bailouts}`)
    assert.ok(jit1.jitStats.jitInstructions > 10000000)
  })
