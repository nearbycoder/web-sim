import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadUnicorn } from '../runtime/ios/unicorn.mjs'
import { Arm64 } from '../runtime/ios/cpu.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const plain = await MUnicorn()
const accelerated = await loadUnicorn(MUnicorn)
const oil = await loadOil(await readFile('public/ios.wasm'))
const RET = 0xd65f03c0

function random(seed) {
  return n => {
    seed ^= seed << 13
    seed ^= seed >>> 17
    seed ^= seed << 5
    return (seed >>> 0) % n
  }
}

// Generate legal 32/64-bit encodings with overlapping source/destination
// registers, including carry chains and the upper half of products.
function integer(next) {
  const wide = next(2), width = wide ? 64 : 32
  const rd = next(8), rn = next(8) << 5, rm = next(8) << 16
  const unary = (wide << 31) | rn | rd
  const binary = unary | rm
  const shift = next(width) << 10
  const op = next(4) << 29
  switch (next(13)) {
    case 0: return unary | 0x11000000 | op | (next(8192) << 10) // ADD/SUB immediate
    case 1: return binary | 0x0b000000 | op | (next(3) << 22) | shift // shifted ADD/SUB
    case 2: return binary | 0x0a000000 | op | (next(8) << 21) | shift // logical
    case 3: return binary | 0x1a000000 | op // ADC, ADCS, SBC, SBCS
    case 4: return binary | 0x1a800000 | (op & 0x40000000) | (next(16) << 12) | (next(2) << 10)
    case 5: return binary | 0x1ac00800 | (next(2) << 10) // UDIV, SDIV
    case 6: return binary | 0x1ac02000 | (next(4) << 10) // variable shifts
    case 7: return binary | 0x1b000000 | (next(2) << 15) | (next(8) << 10) // MADD/MSUB
    case 8: return binary | 0x9b407c00 | (next(2) << 23) // SMULH/UMULH
    case 9: return unary | 0x13000000 | (next(3) << 29) | (wide << 22) | (next(width) << 16) | shift
    case 10: return binary | 0x13800000 | (wide << 22) | shift // EXTR
    case 11: return (wide << 31) | 0x72800000 | (next(width / 16) << 21) | (next(65536) << 5) | rd
    default: return unary | 0x5ac00000 | ([0, 1, 2, 4, 5][next(5)] << 10) // RBIT, REV, CLZ, CLS
  }
}

function program(seed) {
  const next = random(seed)
  const words = [0xeb01001f] // CMP X0,X1 establishes known flags
  for (let checkpoint = 0; checkpoint < 40; checkpoint++) {
    for (let i = 0; i < 12; i++) words.push(integer(next))
    // Record the flags while the guest registers are still live. call()
    // restores the outer CPU context when a guest invocation returns.
    for (const [index, cond] of [4, 0, 2, 6].entries()) {
      words.push(0x9a9f07e0 | ((cond ^ 1) << 12) | (8 + index)) // CSET MI,EQ,CS,VS
    }
    for (let r = 0; r < 12; r += 2) {
      words.push(0xa8810000 | ((r + 1) << 10) | (27 << 5) | r) // STP Xr,Xr+1,[X27],#16
    }
  }
  return [...words, RET]
}

function pair(t, words) {
  const image = arm64Fixture(write => write(0x200, ...words))
  const ref = new Arm64(plain, image, { oil, jit: false })
  t.after(() => ref.close())
  const jit = new Arm64(accelerated, image, { oil, jitThreshold: 1 })
  t.after(() => jit.close())
  return { ref, jit }
}

test('a cold guest call switches from Unicorn to the compiled region at the selected threshold', t => {
  const image = arm64Fixture(write => write(0x200, 0x91001c00, RET)) // ADD X0,X0,#7
  const cpu = new Arm64(accelerated, image, { oil, jitThreshold: 3 })
  t.after(() => cpu.close())
  for (let call = 1; call <= 5; call++) {
    assert.equal(cpu.call(cpu.image.entry, [call])[0], BigInt(call + 7))
    assert.equal(cpu.jitStats.tier0Runs, Math.min(call, 2))
    assert.equal(cpu.jitStats.regionsCompiled, call < 3 ? 0 : 1)
    assert.equal(cpu.jitStats.jitInstructions, Math.max(call - 2, 0) * 2)
    assert.equal(cpu.jitStats.bailouts, 0)
  }
})

test('a native step sees compiled NZCV flags and resumes at the following guest instruction', t => {
  const { ref, jit } = pair(t, [
    0xb1000400, // ADDS X0,X0,#1
    0xd53b4201, // MRS X1,NZCV executes in Unicorn
    0xca010000, // EOR X0,X0,X1
    RET,
  ])
  for (const [i, value] of [0n, -1n, 0x7fffffffffffffffn, 0x8000000000000000n].entries()) {
    assert.deepEqual(jit.call(jit.image.entry, [value]), ref.call(ref.image.entry, [value]))
    assert.equal(jit.jitStats.bailouts, i + 1)
    assert.equal(jit.jitStats.jitInstructions, (i + 1) * 3)
    assert.equal(jit.jitStats.regionsCompiled, 2)
  }
})

for (const seed of [0x686f7374, 0x61726d36, 0x69706173]) {
  test('Oil and Unicorn agree at every integer checkpoint for seed ' + seed.toString(16), t => {
    const words = program(seed)
    const { ref, jit } = pair(t, words)
    const size = 40 * 12 * 8, output = ref.alloc(size)
    assert.equal(jit.alloc(size), output)
    const next = random(seed ^ 0x924049ff)
    for (let iteration = 0; iteration < 6; iteration++) {
      const regs = { 27: output }
      for (let r = 0; r < 8; r++) {
        regs[r] = iteration
          ? BigInt(next(2 ** 32)) << 32n | BigInt(next(2 ** 32))
          : [0n, 1n, -1n, 0x8000000000000000n, 0x7fffffffffffffffn, 0xffffffffn, 0x80000000n, 63n][r]
      }
      assert.deepEqual(jit.call(jit.image.entry, regs), ref.call(ref.image.entry, regs))
      const got = jit.read(output, size), expected = ref.read(output, size)
      for (let offset = 0; offset < size; offset += 96) {
        assert.deepEqual(got.subarray(offset, offset + 96), expected.subarray(offset, offset + 96),
          'iteration ' + iteration + ', checkpoint ' + offset / 96)
      }
      assert.equal(jit.jitStats.bailouts, 0)
      assert.equal(jit.jitStats.regionsCompiled, 3)
      assert.equal(jit.jitStats.jitInstructions, (iteration + 1) * words.length)
    }
  })
}
