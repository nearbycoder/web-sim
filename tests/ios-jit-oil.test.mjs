import test from 'node:test'
import assert from 'node:assert/strict'
import createCompiler from '../runtime/wasm/jit.mjs'
import {
  Arm64Jit, decodeBitMasks, EXIT_BAILOUT, EXIT_BUDGET, EXIT_DISPATCH,
  EXIT_STOP, EXIT_SYMBOL, EXIT_UNCOMPILED, OFF_BUDGET, OFF_NZCV, OFF_PC, OFF_V,
} from '../runtime/ios/arm64-jit.mjs'

const BASE = 0x100000000
const START = BASE + 0x200
const RETURN = 0x180000000n
const RET = 0xd65f03c0
const NOP = 0xd503201f
const ADD7 = 0x91001c00 // add x0, x0, #7

// Keep the compiler and dispatcher under test independent of the native
// engine. Use disjoint Unicorn allocations for each CPU, including growth.
function guest(t) {
  const memory = new WebAssembly.Memory({ initial: 96 })
  let top = 4096
  const freed = []
  const jit = new Arm64Jit({
    _malloc(size) {
      const ptr = top
      top += size
      return ptr
    },
    _free(ptr) { freed.push(ptr) },
  }, memory)
  t.after(() => jit.close())
  const reg = n => jit.dv().getBigUint64(jit.statePtr + n * 8, true)
  const set = (n, value) => jit.dv().setBigUint64(jit.statePtr + n * 8, BigInt(value), true)
  const run = (pc = START, budget = 2048) => jit.runBurst(BigInt(pc), RETURN, RETURN, budget)
  const compile = (words, pc = START) =>
    jit.ensureCompiled(pc, addr => words[(addr - pc) / 4], pc, pc + words.length * 4)
  jit.setLayout({ returnPc: RETURN })
  set(30, RETURN)
  return { jit, memory, freed, reg, set, run, compile }
}

test('all ARM64 logical and bitfield mask encodings agree with a bit-by-bit oracle', () => {
  const bits = Array.from({ length: 64 }, (_, i) => 1n << BigInt(i))
  let valid = 0
  for (const wide of [false, true]) for (const logical of [false, true]) {
    const width = wide ? 64 : 32
    for (const n of [0, 1]) for (let s = 0; s < 64; s++) {
      let size = 64
      while (size > 1 && !(size & (n * 64 | (63 - s)))) size >>>= 1
      const mask = size - 1
      for (let r = 0; r < 64; r++) {
        const result = decodeBitMasks(n, s, r, logical, wide)
        if (size < 2 || size > width || (logical && (s & mask) === mask)) {
          assert.equal(result, null)
          continue
        }
        valid++
        let wmask = 0n, tmask = 0n
        for (let i = 0; i < width; i++) {
          if (((i + r) & mask) <= (s & mask)) wmask |= bits[i]
          if ((i & mask) <= ((s - r) & mask)) tmask |= bits[i]
        }
        assert.deepEqual(result, { wmask, tmask })
      }
    }
  }
  assert.equal(valid, 23360)
})

test('invalid starts and failed reads leave no partially published region', t => {
  const { jit, compile, run, reg } = guest(t)
  const unexpectedRead = () => assert.fail('read outside the code window')
  for (const pc of [START - 4, START + 1, START + 4, NaN, Infinity]) {
    assert.equal(jit.isCompiled(pc), false)
    assert.equal(jit.ensureCompiled(pc, unexpectedRead, START, START + 7), false)
  }
  assert.equal(jit.ensureCompiled(START, unexpectedRead, START, START + 3), false)
  assert.equal(jit.blacklisted.size, 0)
  assert.throws(() => jit.ensureCompiled(START, pc => {
    if (pc === START) return ADD7
    throw new Error('missing page')
  }, START, START + 8), /missing page/)
  assert.equal(jit.compiled.size, 0)
  assert.equal(compile([ADD7 | 0, 0, ADD7, RET]), true)
  assert.deepEqual(run(), { exit: EXIT_BAILOUT, executed: 1, blocks: 1, nextPc: BigInt(START + 4) })
  assert.equal(reg(0), 7n)
  assert.equal(compile([0], START + 4), false)
  assert.equal(jit.blacklisted.has(START + 4), true)
  assert.equal(jit.ensureCompiled(START + 4, unexpectedRead, START, START + 8), false)
  assert.equal(jit.stats.regionsCompiled, 1)
})

test('reserved immediate, shift, lane and trap encodings delegate to the native engine', t => {
  const { compile, jit } = guest(t)
  const reserved = [
    0x52c00000, 0x12400000, 0x9240fc00, // MOVZ W with hw=2, invalid logical immediates
    0x0b201400, 0x4a008000, 0x13808000, // extended ADD #5, EOR/EXTR W with shift 32
    0x0ee18400, 0x2e014000, 0xd4200000, // ADD .1D, EXT .8B #8, BRK
  ]
  for (const [i, word] of reserved.entries()) {
    assert.equal(compile([word, RET], START + i * 8), false, word.toString(16))
  }
  assert.equal(jit.blacklisted.size, reserved.length)
  assert.equal(jit.compiled.size, 0)
})

test('all 16 branch conditions agree with the ARM truth table for all 16 flag combinations', t => {
  const { jit, compile, run } = guest(t)
  for (let cond = 0; cond < 16; cond++) {
    const pc = START + cond * 16
    assert.ok(compile([0x54000040 | cond, NOP, RET], pc)) // B.cond +8
    for (let flags = 0; flags < 16; flags++) {
      const [n, z, c, v] = [8, 4, 2, 1].map(bit => !!(flags & bit))
      const taken = [z, !z, c, !c, n, !n, v, !v, c && !z, !c || z, n === v, n !== v,
        !z && n === v, z || n !== v, true, true]
      jit.dv().setUint32(jit.statePtr + OFF_NZCV, flags << 28, true)
      const result = run(pc)
      assert.equal(result.exit, EXIT_STOP)
      assert.equal(result.executed, taken[cond] ? 2 : 3, 'cond ' + cond + ', flags ' + flags)
    }
  }
})

test('TBZ and TBNZ test each X bit while CBNZ W ignores the upper half', t => {
  const { compile, set, run } = guest(t)
  let pc = START
  for (let bit = 0; bit < 64; bit++) {
    const value = 1n << BigInt(bit)
    for (const nonzero of [false, true]) {
      const branch = 0x36000040 | ((bit & 32) << 26) | ((bit & 31) << 19) | (Number(nonzero) << 24)
      assert.ok(compile([branch, NOP, RET], pc))
      set(0, value)
      assert.equal(run(pc).executed, nonzero ? 2 : 3)
      set(0, ~value)
      assert.equal(run(pc).executed, nonzero ? 3 : 2)
      pc += 16
    }
  }
  assert.ok(compile([0x35000040, NOP, RET], pc))
  set(0, 0xffffffff00000000n)
  assert.equal(run(pc).executed, 3)
  set(0, 0x80000000n)
  assert.equal(run(pc).executed, 2)
})

test('backedges split a full 320-instruction region and preserve secondary entry budgets', t => {
  const { jit, compile, run } = guest(t)
  const loop = START + 160 * 4
  // The last instruction jumps back into the scanned prefix. Traversal
  // has no remaining instruction slots to decode the suffix a second time.
  assert.ok(compile([...Array(319).fill(NOP), 0x14000000 | (-159 & 0x3ffffff)]))
  assert.equal(jit.stats.blocksCompiled, 2)
  assert.equal(jit.isCompiled(loop), true)
  assert.deepEqual(run(START, 320), { exit: EXIT_BUDGET, executed: 320, blocks: 2, nextPc: BigInt(loop) })
  assert.deepEqual(run(loop, 1), { exit: EXIT_BUDGET, executed: 160, blocks: 1, nextPc: BigInt(loop) })
  assert.deepEqual(run(loop, 0), { exit: EXIT_BUDGET, executed: 0, blocks: 0, nextPc: BigInt(loop) })
})

test('the 64-block limit hands off to a second region without host calls between regions', t => {
  const { jit, compile, run, reg } = guest(t)
  const next = START + 64 * 4
  assert.ok(compile([...Array(64).fill(0x14000001), ADD7, RET]))
  assert.equal(jit.stats.blocksCompiled, 64)
  assert.deepEqual(run(), { exit: EXIT_UNCOMPILED, executed: 64, blocks: 64, nextPc: BigInt(next) })
  assert.ok(compile([ADD7, RET], next))
  assert.deepEqual(run(), { exit: EXIT_STOP, executed: 66, blocks: 65, nextPc: RETURN })
  assert.equal(reg(0), 7n)
  assert.deepEqual(run(next - 4), { exit: EXIT_STOP, executed: 3, blocks: 2, nextPc: RETURN })
})

test('guarded stub inlining rereads a rebound GOT and dispatches to the new target', t => {
  const { jit, reg, run } = guest(t)
  const stub = 0x190000000, imgPtr = 0x300000
  jit.setLayout({ imgBase: BASE, imgSize: 4096, imgPtr, stubCodeSize: 0x20000 })
  const words = new Map()
  function write(pc, ...code) {
    code.forEach((word, i) => words.set(pc + i * 4, word))
  }
  write(START, 0xaa1e03f3, 0x9400000f, 0xaa1303fe, RET) // save LR, BL __stub, restore LR
  write(BASE + 0x240, 0x90000010, 0xf9414210, 0xd61f0200) // ADRP, LDR X16, BR X16
  write(stub, ADD7, RET)
  const bind = pc => jit.dv().setBigUint64(imgPtr + 0x280, BigInt(pc), true)
  bind(stub)
  assert.ok(jit.ensureCompiled(START, pc => words.get(pc), BASE, BASE + 4096))
  assert.deepEqual(run(), { exit: EXIT_STOP, executed: 9, blocks: 4, nextPc: RETURN })
  assert.equal(reg(0), 7n)
  assert.equal(reg(16), BigInt(stub))
  bind(stub + 64)
  assert.deepEqual(run(), { exit: EXIT_UNCOMPILED, executed: 5, blocks: 2, nextPc: BigInt(stub + 64) })
  assert.equal(reg(0), 7n)
  assert.equal(reg(16), BigInt(stub + 64))
  assert.equal(reg(30), BigInt(START + 8))
})

test('a leaf that overwrites LR is never executed as an inline return', t => {
  const { compile, run, reg } = guest(t)
  assert.ok(compile([0x94000003, ADD7, RET, ADD7, 0xaa0003fe, RET]))
  assert.deepEqual(run(), { exit: EXIT_UNCOMPILED, executed: 1, blocks: 1, nextPc: BigInt(START + 12) })
  assert.equal(reg(0), 0n)
  assert.equal(reg(30), BigInt(START + 4))
})

test('full-width PC collisions only evict fast lookups and hot counters saturate', t => {
  const { jit, compile, run, reg } = guest(t)
  const pcs = [START, START + 2 ** 34, START + 2 ** 35]
  for (const [i, pc] of pcs.entries()) assert.ok(compile([0xd2800000 | ((i + 1) << 5), RET], pc))
  assert.equal(pcs.filter(pc => run(pc).exit === EXIT_UNCOMPILED).length, 1)
  for (const [i, pc] of pcs.entries()) {
    assert.ok(jit.isCompiled(pc))
    assert.ok(jit.ensureCompiled(pc, () => assert.fail('unnecessary recompile'), pc, pc + 8))
    assert.equal(run(pc).exit, EXIT_STOP)
    assert.equal(reg(0), BigInt(i + 1))
  }
  assert.equal(jit.stats.regionsCompiled, 3)
  const pc = 0x180000564 // the legacy floating-point hash rounds up at this PC
  for (let i = 1; i <= 260; i++) assert.equal(jit.bumpHot(pc), Math.min(i, 256))
  assert.equal(jit.hotCounts[((pc >>> 2) * 2654435761) >>> 16], 255)
  assert.equal(jit.runBurst(RETURN + 512n, RETURN, RETURN + 1024n, 10).exit, EXIT_SYMBOL)
  assert.equal(jit.runBurst(BigInt(START), BigInt(START), RETURN, 10).exit, EXIT_STOP)
  assert.equal(run(0).exit, EXIT_BAILOUT)
})

test('CPU workspaces stay independent during nested compilation and memory growth', t => {
  const a = guest(t), b = guest(t)
  const before = a.jit.dv()
  a.jit.nextFnIdx = a.jit.table.length // exercise WebAssembly.Table growth
  assert.ok(a.jit.ensureCompiled(START, pc => {
    if (pc === START) return ADD7
    assert.equal(a.compile([RET]), false)
    assert.ok(b.compile([0xd2800540, RET]))
    a.memory.grow(1)
    return RET
  }, START, START + 8))
  assert.notEqual(a.jit.dv(), before)
  assert.equal(a.jit.u8().buffer, a.memory.buffer)
  assert.equal(a.run().exit, EXIT_STOP)
  assert.equal(b.run().exit, EXIT_STOP)
  assert.equal(a.reg(0), 7n)
  assert.equal(b.reg(0), 42n)
  a.jit.close()
  a.jit.close()
  assert.equal(new Set(a.freed).size, 3)
  assert.equal(a.freed.length, 3)
  assert.equal(b.run().exit, EXIT_STOP)
})

test('a failed allocation releases buffers allocated before and after the failure', () => {
  const ptrs = [4096, 0, 8192], freed = []
  assert.throws(() => new Arm64Jit({
    _malloc() { return ptrs.shift() },
    _free(ptr) { freed.push(ptr) },
  }, new WebAssembly.Memory({ initial: 64 })), /allocate ARM64 JIT/)
  assert.deepEqual(freed, [4096, 8192])
})

test('32-byte vector pairs cross every heap split and fault atomically on a missing chunk', t => {
  const { jit, compile, reg, set, run } = guest(t)
  const heap = 0x200000000, chunk = 1 << 20
  const a = 0x480000, b = 0x280000 // noncontiguous and in reverse order
  const bytes = jit.u8(), vectors = jit.statePtr + OFF_V
  const pattern = Uint8Array.from({ length: 32 }, (_, i) => i * 97 + 2)
  bytes.set(pattern, vectors)
  jit.setHeapSize(2 * chunk)
  jit.setHeapChunk(0, a)
  // STP Q0,Q1,[X0],#32, LDP Q2,Q3,[X0,#-32], RET.
  assert.ok(compile([0xac810400, 0xad7f0c02, RET]))
  for (let first = 1; first < 32; first++) {
    const addr = heap + chunk - first
    set(0, addr)
    bytes.fill(0xcc, a + chunk - 32, a + chunk)
    bytes.fill(0xcc, b, b + 32)
    jit.setHeapChunk(1, 0)
    assert.deepEqual(run(), { exit: EXIT_BAILOUT, executed: 0, blocks: 0, nextPc: BigInt(START) })
    assert.equal(reg(0), BigInt(addr))
    assert.ok(bytes.subarray(a + chunk - 32, a + chunk).every(byte => byte === 0xcc))
    jit.setHeapChunk(1, b)
    bytes.fill(0, vectors + 32, vectors + 64)
    assert.deepEqual(run(), { exit: EXIT_STOP, executed: 3, blocks: 1, nextPc: RETURN })
    assert.equal(reg(0), BigInt(addr + 32))
    assert.deepEqual(bytes.slice(a + chunk - first, a + chunk), pattern.slice(0, first))
    assert.deepEqual(bytes.slice(b, b + 32 - first), pattern.slice(first))
    assert.equal(bytes[a + chunk - first - 1], 0xcc)
    assert.equal(bytes[b + 32 - first], 0xcc)
    assert.deepEqual(bytes.slice(vectors + 32, vectors + 64), pattern)
  }
})

// Explicitly run both lowerings without changing global WebAssembly APIs.
// A pure register region imports just the shared guest memory.
function vectorRegion(words, simd) {
  const compiler = createCompiler({
    read_instruction: pc => words[(pc - START) / 4],
    read_got: () => assert.fail('unexpected GOT access'),
    has_entry: () => false,
    publish_entry: () => assert.fail('unexpected publication'),
  })
  compiler.initialize()
  compiler.set_simd(simd)
  const size = compiler.compile_region(START, START, START + 4 * words.length)
  const at = compiler.module_offset()
  const module = new WebAssembly.Module(compiler.bytes.subarray(at, at + size))
  assert.deepEqual(WebAssembly.Module.imports(module), [{ module: 'e', name: 'm', kind: 'memory' }])
  const m = new WebAssembly.Memory({ initial: 1 })
  const dv = new DataView(m.buffer)
  const v = new Uint8Array(m.buffer, OFF_V, 512)
  const { f } = new WebAssembly.Instance(module, { e: { m } }).exports
  return {
    size,
    run(input) {
      v.set(input)
      dv.setInt32(OFF_BUDGET, 320, true)
      dv.setBigUint64(30 * 8, RETURN, true)
      assert.equal(f(0, 0), EXIT_DISPATCH)
      assert.equal(dv.getInt32(OFF_BUDGET, true), 320 - Math.min(320, words.length))
      const next = words.length > 320 ? BigInt(START + 320 * 4) : RETURN
      assert.equal(dv.getBigUint64(OFF_PC, true), next)
      return v.slice()
    },
  }
}

test('scalar and SIMD128 emissions agree on overlapping vectors and full-width shifts', () => {
  const words = [
    0x4e218402, 0x6e618403, 0x4ea18404, 0x6ee18405, // ADD and SUB at each lane width
    0x6e218c06, 0x4e618c07, 0x4e209808,             // CMEQ, CMTST, CMEQ #0
    0x6e611c09, 0x6ea11c0a, 0x6ee11c0b,             // BSL, BIT, BIF
    0x4e01380c, 0x4e41780d, 0x4e81180e, 0x4ec1680f, // ZIP1, ZIP2, UZP1, TRN2
    0x6f100410, 0x4f200411, 0x4f0b5412,             // USHR #16, SSHR #32, SHL #3
    0x2e211c13, 0x6e0e59ce, 0x4f20a442, 0x2f10a463, // 8B EOR, aliased EXT, SXTL2, UXTL
    RET,
  ]
  const fallback = vectorRegion(words, false), native = vectorRegion(words, true)
  for (let seed = 0; seed < 64; seed++) {
    const input = Uint8Array.from({ length: 512 }, (_, i) => ((i + seed) * 197) ^ (seed << (i & 7)))
    if (seed === 0) input.fill(0)
    if (seed === 1) input.fill(255)
    if (seed % 4 === 2) input.copyWithin(16, 0, 16)
    const expected = fallback.run(input)
    assert.deepEqual(native.run(input), expected)
    assert.ok(expected.subarray(16 * 16, 17 * 16).every(byte => byte === 0))
    assert.ok(expected.subarray(19 * 16 + 8, 20 * 16).every(byte => byte === 0))
  }
})

test('a 320-instruction portable vector region spans output pages with correct section lengths', () => {
  // EXT V0.16B,V1.16B,V2.16B,#15 takes the last byte of V1 and 15 bytes of V2.
  const words = [...Array(319).fill(0x4f080412), 0x6e027820, RET]
  const input = Uint8Array.from({ length: 512 }, (_, i) => i - 16)
  const fallback = vectorRegion(words, false), native = vectorRegion(words, true)
  assert.ok(fallback.size > 65536)
  const result = fallback.run(input)
  assert.deepEqual(result.slice(0, 16), input.slice(31, 47))
  assert.deepEqual(native.run(input), result)
})
