import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import 'fake-indexeddb/auto'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadUnicorn } from '../runtime/ios/unicorn.mjs'
import { Arm64 } from '../runtime/ios/cpu.mjs'
import { Arm64Jit, EXIT_STOP } from '../runtime/ios/arm64-jit.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { GuestCookies } from '../runtime/guest-cookies.mjs'
import { IOSState, bucketHash, workerPolicy } from '../web/ios-state.mjs'
import {
  SNAPSHOT_FORMAT, SNAPSHOT_VERSION, openAppStorage, storageFootprint, validateStateSnapshot,
} from '../web/storage.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const plain = await MUnicorn()
const accelerated = await loadUnicorn(MUnicorn)
const oil = await loadOil(await readFile('public/ios.wasm'))
const RET = 0xd65f03c0

function pair(t, words, options = {}) {
  const image = arm64Fixture(write => write(0x200, ...words))
  const ref = new Arm64(plain, image, { oil, jit: false })
  const jit = new Arm64(accelerated, image, { oil, jitThreshold: 1, ...options })
  t.after(() => { ref.close(); jit.close() })
  return { ref, jit }
}

function assertSame(t, words, cases, options = {}) {
  const { ref, jit } = pair(t, words, options)
  for (const regs of cases) {
    const expected = ref.call(ref.image.entry, regs)
    const actual = jit.call(jit.image.entry, regs)
    assert.deepEqual(actual, expected)
  }
  assert.ok(jit.jitStats.jitInstructions > 0)
  assert.equal(jit.jitStats.bailouts, 0)
  return { ref, jit }
}

// 81. Scalar bit manipulation: CLZ/CLS/RBIT/REV/REV16/REV32/EXTR (32/64-bit)
function unary(wide, code, rn, rd) {
  return (wide ? 0x80000000 : 0) | 0x5ac00000 | (code << 10) | (rn << 5) | rd
}
function extr(wide, rn, rm, rd, lsb) {
  return (wide ? 0x80000000 : 0) | 0x13800000 | (wide ? 0x00400000 : 0) |
    (rm << 16) | (lsb << 10) | (rn << 5) | rd
}
const BIT_VALUES = [0n, 1n, 0xffffffffn, 0x80000000n, 0x8000000000000000n,
  0xffffffffffffffffn, 0x0123456789abcdefn, 0xfedcba9876543210n]

test('ARM64 JIT lowers 64-bit CLZ/RBIT/REV/REV16/REV32/CLS/EXTR to Wasm with zero bailouts', t => {
  const words = [
    unary(true, 0, 8, 0),  // RBIT X0,X8
    unary(true, 1, 8, 1),  // REV16 X1,X8
    unary(true, 2, 8, 2),  // REV32 X2,X8
    unary(true, 3, 8, 3),  // REV X3,X8
    unary(true, 4, 8, 4),  // CLZ X4,X8
    unary(true, 5, 8, 5),  // CLS X5,X8
    extr(true, 8, 9, 6, 17),
    extr(true, 8, 8, 7, 31),
    RET,
  ]
  const cases = BIT_VALUES.map((value, i) => {
    const regs = { 8: value, 9: BIT_VALUES[(i + 3) % BIT_VALUES.length] }
    if (i % 2) regs[7] = BIT_VALUES[(i + 5) % BIT_VALUES.length] // overlapping source/destination
    return regs
  })
  assertSame(t, words, cases)
})

test('ARM64 JIT lowers 32-bit CLZ/RBIT/REV/REV16/CLS/EXTR to Wasm with zero bailouts', t => {
  const words = [
    unary(false, 0, 8, 0), // RBIT W0,W8
    unary(false, 1, 8, 1), // REV16 W1,W8
    unary(false, 2, 8, 2), // REV W2,W8
    unary(false, 4, 8, 3), // CLZ W3,W8
    unary(false, 5, 8, 4), // CLS W4,W8
    extr(false, 8, 9, 5, 13),
    extr(false, 9, 8, 6, 5),
    unary(false, 2, 7, 7), // overlapping REV W7,W7
    RET,
  ]
  const cases = BIT_VALUES.map((value, i) => {
    const regs = { 8: value | 0x1234567800000000n, 9: BIT_VALUES[(i + 2) % BIT_VALUES.length] }
    if (i % 2) regs[7] = 0xdeadbeef00000000n | BigInt(i * 0x11111111)
    return regs
  })
  assertSame(t, words, cases)
})

// 82. CSEL / CSINC / CSINV / CSNEG using current NZCV flags.
function csel(op, wide, rn, rm, rd, cond) {
  let word = (wide ? 0x80000000 : 0) | 0x1a800000 | (rm << 16) | (cond << 12) | (rn << 5) | rd
  if (op === 2 || op === 3) word |= 0x40000000
  if (op === 1 || op === 3) word |= 0x0400
  return word >>> 0
}

test('ARM64 JIT lowers CSEL/CSINC/CSINV/CSNEG for every condition with current flags', t => {
  for (let cond = 0; cond < 16; cond++) {
    const words = [
      0xeb09011f, // CMP X8,X9
      csel(0, true, 8, 9, 0, cond),
      csel(1, true, 8, 9, 1, cond),
      csel(2, true, 8, 9, 2, cond),
      csel(3, true, 8, 9, 3, cond),
      csel(0, false, 8, 9, 4, cond),
      csel(1, false, 8, 9, 5, cond),
      csel(2, false, 8, 9, 6, cond),
      csel(3, false, 8, 9, 7, cond),
      RET,
    ]
    // Each cond uses a different program; compile/run one pair per condition.
    const { ref, jit } = pair(t, words)
    const inputs = [[0n, 0n], [1n, 2n], [2n, 1n], [5n, 5n],
      [0x8000000000000000n, 1n], [0x7fffffffffffffffn, 0xffffffffffffffffn],
      [0x00000000ffffffffn, 0x00000001ffffffffn]]
    for (const [x8, x9] of inputs) {
      const regs = { 8: x8, 9: x9 }
      assert.deepEqual(jit.call(jit.image.entry, regs), ref.call(ref.image.entry, regs),
        `cond ${cond} inputs ${x8},${x9}`)
    }
    assert.equal(jit.jitStats.bailouts, 0)
    assert.ok(jit.jitStats.jitInstructions > 0)
  }
})

// 83. Unscaled signed-offset loads/stores (LDUR/STUR + signed/byte/half/word).
function unscaled(size, opc, rn, rt, imm) {
  return (((size << 30) | 0x38000000 | (opc << 22) | ((imm & 0x1ff) << 12) | (rn << 5) | rt) >>> 0)
}

test('ARM64 JIT lowers LDUR/STUR, LDURB/STURB, LDURH/STURH and LDURSW with zero bailouts', t => {
  const words = [
    unscaled(0, 1, 27, 0, -1),   // ldurb w0,[x27,#-1]
    unscaled(0, 2, 27, 1, -2),   // ldursb x1,[x27,#-2]
    unscaled(0, 3, 27, 2, -3),   // ldursb w2,[x27,#-3]
    unscaled(1, 1, 27, 3, -4),   // ldurh w3,[x27,#-4]
    unscaled(1, 2, 27, 4, -6),   // ldursh x4,[x27,#-6]
    unscaled(1, 3, 27, 5, -8),   // ldursh w5,[x27,#-8]
    unscaled(2, 1, 27, 6, -12),  // ldur w6,[x27,#-12]
    unscaled(2, 2, 27, 7, 12),   // ldursw x7,[x27,#12]
    unscaled(0, 0, 28, 0, -1),   // sturb w0,[x28,#-1]
    unscaled(1, 0, 28, 3, -4),   // sturh w3,[x28,#-4]
    unscaled(2, 0, 28, 6, -8),   // stur w6,[x28,#-8]
    unscaled(3, 0, 28, 7, 8),    // stur x7,[x28,#8]
    unscaled(3, 0, 28, 1, 16),   // stur x1,[x28,#16]
    unscaled(2, 0, 28, 2, 24),   // stur w2,[x28,#24]
    unscaled(1, 0, 28, 5, 28),   // sturh w5,[x28,#28]
    unscaled(0, 0, 28, 4, 32),   // sturb w4,[x28,#32]
    0xca1c0361,                  // eor x1,x27,x28 (return base identities in X1)
    RET,
  ]
  const setup = cpu => {
    const input = cpu.alloc(1024), output = cpu.alloc(1024)
    const pattern = Uint8Array.from({ length: 512 }, (_, i) => ((i * 37 + 11) ^ (i >>> 2)) & 0xff)
    cpu.write(input, pattern)
    cpu.write(output, new Uint8Array(1024).fill(0xcc))
    return { input, output, inBase: input + 256, outBase: output + 256, pattern }
  }
  const image = arm64Fixture(write => write(0x200, ...words))
  const ref = new Arm64(plain, image, { oil, jit: false })
  const jit = new Arm64(accelerated, image, { oil, jitThreshold: 1 })
  t.after(() => { ref.close(); jit.close() })
  const refSetup = setup(ref), jitSetup = setup(jit)
  assert.deepEqual(jitSetup, refSetup)
  const regs = setup => ({ 27: BigInt(setup.inBase), 28: BigInt(setup.outBase) })
  const expected = ref.call(ref.image.entry, regs(refSetup))
  const actual = jit.call(jit.image.entry, regs(jitSetup))
  assert.deepEqual(actual, expected)
  assert.deepEqual(jit.read(jitSetup.output, 1024), ref.read(refSetup.output, 1024))
  assert.equal(jit.jitStats.bailouts, 0)
  assert.ok(jit.jitStats.jitInstructions > 0)

  // Exercise a sweep of negative/positive unscaled offsets for all sizes.
  for (const size of [0, 1, 2, 3]) {
    for (const imm of [-256, -17, -1, 0, 1, 127, 255]) {
      const program = [unscaled(size, 1, 27, 0, imm), unscaled(size, 0, 28, 0, imm), RET]
      const code = arm64Fixture(write => write(0x200, ...program))
      const r = new Arm64(plain, code, { oil, jit: false })
      const j = new Arm64(accelerated, code, { oil, jitThreshold: 1 })
      try {
        const rs = setup(r), js = setup(j)
        const rr = { 27: BigInt(rs.inBase + imm), 28: BigInt(rs.outBase + imm) }
        const jr = { 27: BigInt(js.inBase + imm), 28: BigInt(js.outBase + imm) }
        assert.deepEqual(j.call(j.image.entry, jr), r.call(r.image.entry, rr))
        assert.deepEqual(j.read(js.output, 1024), r.read(rs.output, 1024))
        assert.equal(j.jitStats.bailouts, 0, `size=${size} imm=${imm}`)
      } finally { r.close(); j.close() }
    }
  }
})

// 84/85. Telemetry, bailout histogram, adaptive hotness gating.
function directJit(t) {
  const memory = new WebAssembly.Memory({ initial: 96 })
  let top = 4096
  const freed = []
  const jit = new Arm64Jit({
    _malloc(size) { const ptr = top; top += size; return ptr },
    _free(ptr) { freed.push(ptr) },
  }, memory)
  t.after(() => jit.close())
  const START = 0x100000200
  const RETURN = 0x180000000n
  const set = (n, value) => jit.dv().setBigUint64(jit.statePtr + n * 8, BigInt(value), true)
  const compile = (words, pc = START) =>
    jit.ensureCompiled(pc, addr => words[(addr - pc) / 4], pc, pc + words.length * 4)
  jit.setLayout({ returnPc: RETURN })
  set(30, RETURN)
  return { jit, START, RETURN, compile }
}

test('ARM64 JIT exposes dispatch hits, cache evictions, adaptive stats and bailout opcode histogram', t => {
  const { jit, START, compile } = directJit(t)
  const ADD7 = 0x91001c00
  assert.ok(compile([ADD7, RET], START))
  const result = jit.runBurst(BigInt(START), 0x180000000n, 0x180000000n, 100)
  assert.equal(result.exit, EXIT_STOP)
  assert.ok(jit.stats.dispatchHits > 0)
  assert.ok(jit.stats.blocksCompiled > 0)
  const summary = jit.jitStats()
  assert.equal(summary.compiledBlocks, summary.blocksCompiled)
  assert.equal(summary.dispatchHits, jit.stats.dispatchHits)
  assert.equal(summary.cacheEvictions, jit.stats.cacheEvictions)
  assert.equal(summary.bailoutOpcodes && typeof summary.bailoutOpcodes, 'object')
  assert.equal(summary.bailoutHistogram && typeof summary.bailoutHistogram, 'object')

  // Trigger three cache-colliding PCs; the third link evicts one way.
  const { jit: colliding, START: base, compile: compileColliding } = directJit(t)
  const pcs = [base, base + 2 ** 34, base + 2 ** 35]
  for (const [i, pc] of pcs.entries()) {
    assert.ok(compileColliding([0xd2800000 | ((i + 1) << 5), RET], pc))
  }
  assert.ok(colliding.jitStats().cacheEvictions > 0)
})

test('ARM64 JIT adaptive gating defers cold blocks above 80% dispatch occupancy until hot', t => {
  const { jit, START, compile } = directJit(t)
  const ADD7 = 0x91001c00
  assert.equal(jit.hotnessThreshold(), 1)
  jit.nextFnIdx = Math.floor(jit.table.length * 0.81)
  assert.ok(jit.dispatchOccupancy() > 0.8)
  assert.equal(jit.hotnessThreshold(), 2)
  assert.equal(compile([ADD7, RET], START), false)
  assert.equal(jit.blacklisted.has(START), false)
  assert.equal(jit.stats.adaptiveDefers, 1)
  assert.equal(compile([ADD7, RET], START), true)
  assert.equal(jit.stats.adaptiveDefers, 1)
  assert.equal(jit.jitStats().hotnessThreshold, 2)
})

test('CPU jitStats() callable summary and bailout histogram include unsupported opcodes', t => {
  const image = arm64Fixture(write => write(0x200,
    0x91002800, // add x0,x0,#10
    0x1ac14002, // crc32b w2,w0,w1 (unsupported -> Unicorn step)
    0x8b020000, // add x0,x0,x2
    RET))
  const cpu = new Arm64(accelerated, image, { oil, jitThreshold: 1 })
  const reference = new Arm64(plain, image, { oil, jit: false })
  t.after(() => { cpu.close(); reference.close() })
  const expected = reference.call(reference.image.entry, { 0: 100n, 1: 0x5an })
  assert.deepEqual(cpu.call(cpu.image.entry, { 0: 100n, 1: 0x5an }), expected)
  const summary = typeof cpu.jitStats === 'function' ? cpu.jitStats() : cpu.jitStats
  assert.equal(summary.bailouts, 1)
  assert.equal(summary.bailoutOpcodes['0x1ac14002'], 1)
  assert.equal(cpu.jitStats.bailoutOpcodes['0x1ac14002'], 1)
  assert.ok(summary.dispatchHits > 0)
  assert.ok(summary.compiledBlocks > 0)
  assert.equal(cpu.stats().jitStats.bailouts, 1)
})

// 89. CPU structured budget diagnostic and clean recovery.
test('CPU execution budget error carries structured diagnostic and recovers on next begin', t => {
  const image = arm64Fixture(write => write(0x200, 0x14000000, 0xd2800540, RET)) // B . / MOV X0,#42 / RET
  const cpu = new Arm64(accelerated, image, { oil, budget: 32, jitThreshold: 1 })
  t.after(() => cpu.close())
  const { entry } = cpu.image
  cpu.begin()
  let caught
  assert.throws(() => cpu.call(entry), error => {
    caught = error
    return /execution budget reached/.test(error.message)
  })
  assert.ok(caught.diagnostic)
  assert.equal(caught.code, 'EXECUTION_BUDGET')
  assert.equal(caught.diagnostic.pc, '0x100000200')
  assert.equal(caught.diagnostic.instructions, 33)
  assert.match(caught.diagnostic.reason, /instruction-budget/)
  assert.equal(cpu.budgetDiagnostic, caught.diagnostic)
  cpu.begin()
  assert.equal(cpu.call(entry + 4)[0], 42n)
  assert.equal(cpu.budgetDiagnostic, null)

  // Time-budget exhaustion produces a distinct reason while preserving the
  // same structured fields and clean recovery semantics.
  cpu.begin()
  cpu.deadline = 0
  assert.throws(() => cpu.call(entry), error => {
    assert.equal(error.diagnostic.code, 'EXECUTION_BUDGET')
    assert.match(error.diagnostic.reason, /time-budget/)
    assert.ok(error.diagnostic.instructions > 0)
    return true
  })
})

// 86. Worker 16ms frame-pacing invalidation coalescing.
test('guest worker coalesces a burst of invalidation messages into one frame tick', { timeout: 15000 }, async t => {
  const program = arm64Fixture(words => words(0x200, RET))
  const app = { bundle: 'test.wave8.coalesce', revision: '1' }
  const options = { app, bundle: app.bundle, profile: crypto.randomUUID(), display: { width: 390, height: 844, pad: false } }
  const messages = []
  let guest, renders = 0
  t.mock.method(Views.prototype, 'launch', function () {
    guest = this
    this.begin()
    this.tree.push({ type: 'Fixture', elements: [{ kind: 'text', text: 'ratio', ratio: 0 }] })
    this.setSlider = (id, ratio) => {
      renders++
      this.tree[0].elements[0].ratio = ratio
      this.tree[0].elements[0].version = renders
      return true
    }
    this.advance = () => {}
  })
  const globals = {
    MUnicorn, importScripts() {}, onmessage: undefined,
    postMessage(value) { messages.push(structuredClone(value)) },
    async fetch(path) {
      assert.equal(path, '/ios.wasm')
      return new Response(await readFile('public/ios.wasm'))
    },
  }
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, writable: true, configurable: true })
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : Reflect.deleteProperty(globalThis, key))
  }
  await import('../web/ios-worker.mjs?wave8-coalesce')
  const send = (type, args) => globalThis.onmessage({ data: { type, ...args } })
  try {
    await send('start', { program, options })
    const initial = messages.find(message => message.type === 'frame')
    assert.ok(initial)
    assert.equal(typeof initial.diagnostics.jitStats, 'object')
    assert.equal(initial.diagnostics.framePacingMs, 16)
    assert.equal(workerPolicy().frame_pace_ms(), 16)
    const framesBefore = messages.filter(message => message.type === 'frame').length
    const burst = []
    for (let i = 1; i <= 6; i++) burst.push(send('slider', { id: 1, ratio: i / 10, epoch: options.epoch }))
    await Promise.all(burst)
    assert.equal(renders, 6)
    const frames = messages.filter(message => message.type === 'frame')
    assert.equal(frames.length, framesBefore + 1)
    const latest = frames.at(-1)
    assert.equal(latest.tree[0].elements[0].ratio, 0.6)
    assert.equal(latest.tree[0].elements[0].version, 6)
  } finally {
    await send('stop')
  }
})

test('guest worker emits budget diagnostics and recovers cleanly on the next user interaction', { timeout: 15000 }, async t => {
  const program = arm64Fixture(words => words(0x200, RET))
  const app = { bundle: 'test.wave8.watchdog', revision: '1' }
  const options = { app, bundle: app.bundle, profile: crypto.randomUUID(), display: { width: 390, height: 844, pad: false } }
  const messages = []
  let guest, launches = 0, throwBudget = true
  t.mock.method(Views.prototype, 'launch', function () {
    launches++
    guest = this
    this.begin()
    this.tree.push({ type: 'Fixture', elements: [{ kind: 'button', text: 'Tap', action: 2, clicks: 0 }] })
    this.advance = () => {
      if (!throwBudget) return
      throwBudget = false
      const error = new Error('ARM64 execution budget reached at 0x100000200')
      error.code = 'EXECUTION_BUDGET'
      error.diagnostic = {
        code: 'EXECUTION_BUDGET', reason: 'instruction-budget-exceeded',
        message: 'ARM64 execution budget reached', pc: '0x100000200',
        instructions: 33, limit: 32, blocks: 32, calls: 0, exhausted: true,
      }
      throw error
    }
    this.activate = id => {
      if (id !== 2) return false
      this.tree[0].elements[0].clicks++
      return true
    }
  })
  const globals = {
    MUnicorn, importScripts() {}, onmessage: undefined,
    postMessage(value) { messages.push(structuredClone(value)) },
    async fetch(path) {
      assert.equal(path, '/ios.wasm')
      return new Response(await readFile('public/ios.wasm'))
    },
  }
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, writable: true, configurable: true })
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : Reflect.deleteProperty(globalThis, key))
  }
  await import('../web/ios-worker.mjs?wave8-watchdog')
  const send = (type, args) => globalThis.onmessage({ data: { type, ...args } })
  try {
    await send('start', { program, options })
    const error = messages.find(message => message.type === 'error')
    assert.ok(error, 'expected a structured budget error')
    assert.equal(error.category, 'limit')
    assert.equal(error.recoverable, false)
    assert.equal(error.diagnostic.code, 'EXECUTION_BUDGET')
    assert.equal(error.diagnostic.pc, '0x100000200')
    assert.equal(error.diagnostic.instructions, 33)
    assert.match(error.diagnostic.reason, /budget/)
    // The automatic startup frame hit the budget. The next user interaction
    // reinstalls the guest through the watchdog and then applies the tap.
    await send('action', { id: 2 })
    assert.ok(launches >= 2)
    const frame = messages.filter(message => message.type === 'frame').at(-1)
    assert.ok(frame)
    assert.equal(frame.tree[0].elements[0].clicks, 1)
    assert.equal(messages.filter(message => message.type === 'error').length, 1)
  } finally {
    await send('stop')
  }
})

// 87/88. Storage quota diagnostics, footprint, snapshot v2 envelope + v1 import.
test('encrypted storage reports actionable quota diagnostics and per-record footprint sizes', async t => {
  const app = { bundle: 'test.wave8.quota', revision: '1' }
  const profile = crypto.randomUUID()
  const store = await openAppStorage(profile, app)
  const payload = new Uint8Array(128).fill(7)
  await store.save({
    preferences: [['theme', 'dark'], ['count', 3]],
    files: [['blob', payload]],
    keychain: [['token', Uint8Array.of(1, 2, 3)]],
  })
  const footprint = await storageFootprint()
  assert.equal(footprint.database, 'web-sim-state')
  assert.ok(footprint.totalBytes > 0)
  assert.equal(footprint.totalBytes, footprint.records.reduce((sum, record) => sum + record.bytes, 0))
  const fields = Object.fromEntries(footprint.records.filter(record => record.kind === 'field').map(record => [record.field, record]))
  assert.ok(fields.preferences.bytes > 0)
  assert.ok(fields.files.bytes >= payload.byteLength)
  assert.equal(fields.files.ivBytes, 12)
  const filtered = await storageFootprint(profile, app)
  assert.ok(filtered.records.length >= 4)
  assert.equal(filtered.totalBytes, footprint.totalBytes)

  const originalPut = IDBObjectStore.prototype.put
  t.after(() => { IDBObjectStore.prototype.put = originalPut })
  IDBObjectStore.prototype.put = function () {
    throw new DOMException('The quota has been exceeded.', 'QuotaExceededError')
  }
  await assert.rejects(store.save({ preferences: [['big', 'x'.repeat(1024)]] }), error => {
    assert.equal(error.name, 'QuotaExceededError')
    assert.equal(error.code, 'STORAGE_QUOTA_EXCEEDED')
    assert.equal(error.quotaExceeded, true)
    assert.equal(error.retryable, true)
    assert.match(error.message, /quota|space/i)
    assert.ok(error.actionable)
    assert.equal(error.diagnostic.kind, 'quota-exceeded')
    assert.ok(error.cause)
    return true
  })
  IDBObjectStore.prototype.put = originalPut
})

test('snapshot export uses v2 integrity envelope, detects tampering and imports legacy v1', async t => {
  const app = { bundle: 'test.wave8.snapshot', revision: '2' }
  const profile = crypto.randomUUID()
  const store = await openAppStorage(profile, app)
  await store.save({
    preferences: [['theme', 'dark']],
    files: [['note', Uint8Array.of(9, 8, 7)]],
    cookies: { cookies: [{ key: 'demo', value: 'yes' }] },
  })
  const snapshot = await store.exportSnapshot()
  assert.equal(snapshot.format, SNAPSHOT_FORMAT)
  assert.equal(snapshot.version, SNAPSHOT_VERSION)
  assert.equal(snapshot.schemaVersion, 2)
  assert.equal(snapshot.platform, 'ios')
  assert.equal(snapshot.bundleId, app.bundle)
  assert.ok(!Number.isNaN(Date.parse(snapshot.createdAt)))
  assert.match(snapshot.digest, /^[0-9a-f]{64}$/)
  assert.equal(snapshot.digest, snapshot.sha256)
  const validated = await validateStateSnapshot(snapshot)
  assert.equal(validated.version, 2)
  assert.equal(validated.schemaVersion, 2)
  assert.equal(validated.platform, 'ios')
  assert.equal(validated.digest, snapshot.digest)
  assert.deepEqual(validated.fields.preferences, [['theme', 'dark']])
  assert.deepEqual(validated.fields.files, [['note', Uint8Array.of(9, 8, 7)]])
  assert.deepEqual(validated.fields.cookies.cookies.map(c => [c.key, c.value]), [['demo', 'yes']])

  const tampered = { ...snapshot, fields: { ...snapshot.fields, preferences: 'AAAA' } }
  await assert.rejects(validateStateSnapshot(tampered), /SHA-256 mismatch/)
  const badDigest = { ...snapshot, digest: '0'.repeat(64), sha256: '0'.repeat(64) }
  await assert.rejects(validateStateSnapshot(badDigest), /SHA-256 mismatch/)

  const target = await openAppStorage(crypto.randomUUID(), app)
  const imported = await target.importSnapshot(snapshot)
  assert.equal(imported.version, 2)
  assert.equal(imported.platform, 'ios')
  assert.equal(imported.bundleId, app.bundle)
  assert.deepEqual((await target.load(['preferences'])).preferences, [['theme', 'dark']])

  // Build a genuine legacy v1 envelope using the historical canonical form.
  const sorted = {}
  for (const key of Object.keys(snapshot.fields).sort()) sorted[key] = snapshot.fields[key]
  const canonicalV1 = JSON.stringify({
    format: SNAPSHOT_FORMAT, version: 1,
    app: { bundle: app.bundle, revision: app.revision },
    fields: sorted,
  })
  const digestBytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalV1))
  const v1 = {
    format: SNAPSHOT_FORMAT,
    version: 1,
    exportedAt: snapshot.createdAt,
    app: { bundle: app.bundle, revision: app.revision },
    fields: sorted,
    sha256: Array.from(new Uint8Array(digestBytes), b => b.toString(16).padStart(2, '0')).join(''),
  }
  const v1Validated = await validateStateSnapshot(v1)
  assert.equal(v1Validated.version, 1)
  assert.equal(v1Validated.digest, v1.sha256)
  const legacyTarget = await openAppStorage(crypto.randomUUID(), app)
  const legacyImported = await legacyTarget.importSnapshot(v1)
  assert.equal(legacyImported.version, 1)
  assert.equal(legacyImported.sha256, v1.sha256)
  assert.deepEqual((await legacyTarget.load(['files'])).files, [['note', Uint8Array.of(9, 8, 7)]])
  await assert.rejects(validateStateSnapshot({ ...v1, fields: { ...v1.fields, files: 'AAAA' } }), /SHA-256 mismatch/)
})

// 90. IOSState per-bucket hashing skips unchanged buckets.
test('IOSState bucket hashing skips unchanged idle and reverted buckets', async () => {
  const guest = {
    prefs: new Map([['theme', 'light']]), files: new Map(), fileDates: new Map(),
    keychain: new Map(), cookies: new GuestCookies(),
  }
  const writes = [], events = []
  const state = new IOSState(guest, {
    save: async patch => { writes.push(patch) },
  }, event => events.push(event))
  const cookie = () => guest.cookies.set('https://test.example/', ['synthetic=value; Secure; Path=/'])
  await state.flush()
  assert.equal(writes.length, 0)
  guest.prefs.set('theme', 'dark')
  await state.flush()
  assert.deepEqual(writes.map(patch => Object.keys(patch)), [['preferences']])
  // Setting the same value still marks the GuestMap dirty, but the content
  // hash matches the last durable commit so no re-encryption happens.
  guest.prefs.set('theme', 'dark')
  await state.flush()
  assert.equal(writes.length, 1)
  assert.equal(guest.prefs.changed, false)
  // A single changed bucket only sends that bucket.
  guest.files.set('note', Uint8Array.of(1, 2, 3))
  cookie()
  await state.flush()
  assert.deepEqual(Object.keys(writes[1]), ['files', 'cookies'])
  assert.equal(writes[1].files.length, 1)
  // Reverting a bucket to the persisted value is also skipped.
  guest.prefs.set('theme', 'light')
  guest.prefs.set('theme', 'dark')
  await state.flush()
  assert.equal(writes.length, 2)
  guest.keychain.set('key', Uint8Array.of(4))
  await state.flush()
  assert.deepEqual(Object.keys(writes[2]), ['keychain'])
  assert.equal(bucketHash([['k', Uint8Array.of(1)]]), bucketHash([['k', Uint8Array.of(1)]]))
  assert.notEqual(bucketHash([['k', Uint8Array.of(1)]]), bucketHash([['k', Uint8Array.of(2)]]))
})
