import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { Arm64 } from '../runtime/ios/cpu.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc = await MUnicorn()
const oil = await loadOil(await readFile('public/ios.wasm'))

function fixture(t, options = {}) {
  const image = arm64Fixture(words => {
    // mov x0, #42 ; ret | br x0 | b . | str x1, [x0] ; ret
    words(0x200, 0xd2800540, 0xd65f03c0, 0xd61f0000, 0x14000000, 0xf9000001, 0xd65f03c0)
  })
  const cpu = new Arm64(uc, image, { oil, ...options })
  t.after(() => cpu.close())
  return cpu
}

test('ARM64 scalar transfers preserve exact bit widths, unaligned reads and both write paths', t => {
  const guest = fixture(t)
  const p = guest.alloc(16384) + 1
  const value = 0xfffffffedeadbeefn
  guest.put(p, value)
  assert.equal(guest.word(p), value)
  assert.equal(guest.byte(p), 0xef)
  assert.equal(guest.u16(p), 0xbeef)
  assert.equal(guest.i32(p + 4), -2)
  assert.equal(guest.u32(p + 4), 0xfffffffe)
  const original = guest.read(p, 8)
  for (const count of [512, 513]) {
    const words = Array.from({ length: count }, (_, i) => BigInt(i) << 57n)
    guest.put(p, ...words)
    assert.deepEqual(words.map((_, i) => guest.word(p + i*8)), words.map(word => BigInt.asUintN(64, word)))
  }
  assert.equal(new DataView(original.buffer).getBigUint64(0, true), value)
  const bytes = Uint8Array.from({ length: 8195 }, (_, index) => index * 17)
  guest.write(p, bytes)
  for (const length of [0, 1, 2, 3, 4, 4095, 4096, 4097, bytes.length]) {
    assert.deepEqual(guest.read(p, length), bytes.slice(0, length))
  }
  guest.reg(3, -1n)
  assert.equal(guest.reg(3), 0xffffffffffffffffn)
  assert.throws(() => guest.reg(31), /Unknown register/)
  assert.throws(() => guest.put(NaN, 1), /Invalid guest write/)
  assert.throws(() => guest.put(0, 1), /Invalid guest write/)
  assert.throws(() => guest.word(0), /Invalid guest read/)
  assert.throws(() => guest.byte(0.5), /Invalid guest read/)
  assert.throws(() => guest.read(p, 0x1000001), /Invalid guest read/)
})

test('nested dyld callbacks restore ARM64 registers and preserve guest memory', t => {
  const guest = fixture(t)
  const { entry } = guest.image
  const slot = guest.alloc(8)
  guest.reg(0, 123)
  guest.reg('D20', 0x7ff8000000000042n)
  guest.reg('NZCV', 0x60000000)
  guest.dispatch = name => {
    assert.equal(name, 'fixture')
    assert.equal(guest.depth, 1)
    guest.reg('D20', 50)
    guest.reg('NZCV', 0)
    const [value] = guest.call(entry)
    guest.call(entry + 16, { 0: slot, 1: value })
    guest.ret(value + 1n)
  }
  for (let n = 0; n < 3; n++) {
    assert.equal(guest.call(entry + 8, { 0: guest.symbol('fixture') })[0], 43n)
    assert.equal(guest.word(slot), 42n)
    assert.equal(guest.reg(0), 123n)
    assert.equal(guest.reg('D20'), 0x7ff8000000000042n)
    assert.equal(guest.reg('NZCV'), 0x60000000n)
    assert.equal(guest.depth, 0)
  }
})

test('CPU faults and execution limits unwind a callback before reuse', t => {
  const guest = fixture(t, { budget: 32 })
  const { entry } = guest.image
  guest.reg(0, 99)
  assert.throws(() => guest.call(entry + 16, { 0: entry, 1: 1 }), /Memory access/)
  assert.throws(() => guest.call(entry + 8, { 0: 0 }), /at 0x0/)
  assert.throws(() => guest.call(entry + 12), /budget reached/)
  assert.equal(guest.depth, 0)
  assert.equal(guest.reg(0), 99n)
  guest.begin()
  assert.equal(guest.call(entry)[0], 42n)
  guest.close()
  assert.throws(() => guest.reg(0))
})

test('diagnostics retain the latest 48 calls without changing delivered events', t => {
  const events = []
  const guest = fixture(t, { trace: frame => events.push(frame) })
  guest.dispatch = () => {}
  for (let i = 0; i < 60; i++) guest.call(guest.symbol('sample-' + i))
  assert.deepEqual(guest.trace, events.slice(-48))
  assert.equal(events[0].name, 'sample-0')
  assert.equal(guest.trace.at(-1).name, 'sample-59')
  assert.equal(guest.trace[0].from, '0x' + guest.returnAddress.toString(16))
})

test('collection preserves packed and tagged interior pointers across transfer boundaries', t => {
  const guest = fixture(t)
  const root = guest.alloc(8192)
  const live = []
  for (const offset of [0, 9, 18, 27, 4092, 4112, 8184]) {
    const target = guest.alloc(96)
    guest.put(target, offset + 1)
    guest.put(root + offset, 0x8000000000000000n | BigInt(target + 37))
    live.push([target, offset + 1])
  }
  guest.actions = new Map([[1, { context: root + 17 }]])
  assert.ok(guest.collectHeap(true))
  for (const [target, value] of live) {
    assert.equal(guest.allocations.get(target), 96)
    assert.equal(guest.ptr(target), value)
  }
})

test('collection follows bindings, suspended work, old stack, global and register roots', t => {
  const guest = fixture(t)
  const saved = Array.from({ length: 9 }, () => guest.alloc(32))
  const [state, bound, closure, waiter, context, stack, global, reg, simd] = saved
  guest.actions = new Map([[1, { binding: state }]])
  guest.states = new Map([[state, { value: bound, context: 0x4000000000000000n | BigInt(closure) }]])
  guest.objects = new Map([[waiter, { value: { frame: context + 8 } }]])
  guest.waiters = [{ reason: 'continuation', frame: waiter }]
  guest.put(guest.x('SP') - 65536, stack)
  guest.put(guest.symbol('test-global'), global)
  guest.reg(15, reg)
  guest.reg('D8', simd)
  assert.ok(guest.collectHeap(true))
  assert.deepEqual(saved.map(p => guest.allocations.get(p)), saved.map(() => 32))
  assert.equal(guest.states.get(state).value, bound)
  assert.equal(guest.objects.get(waiter).value.frame, context + 8)
})

test('retired object cycles release zeroed storage for aligned reuse between survivors', t => {
  const guest = fixture(t)
  const retired = guest.alloc(256)
  const old = guest.alloc(256)
  const kept = guest.alloc(16)
  guest.put(retired, old)
  guest.put(old, retired)
  guest.put(kept, 12345)
  guest.objects = new Map([[retired, { value: old }]])
  guest.states = new Map([[old, { value: retired }]])
  guest.views = [{ value: kept }]
  assert.ok(guest.collectHeap(true))
  assert.equal(guest.objects.size, 0)
  assert.equal(guest.states.size, 0)
  assert.equal(guest.arena.stats.reclaimed, 512)
  assert.equal(guest.alloc(8), retired)
  assert.equal(guest.alloc(496), retired + 16)
  assert.deepEqual(guest.read(retired, 512), new Uint8Array(512))
  assert.equal(guest.ptr(kept), 12345)
  assert.equal(guest.alloc(17, 128) % 128, 0)
  assert.throws(() => guest.alloc(1, 0), /alignment/)
  assert.throws(() => guest.alloc(0x4000000), /heap limit/)
})

test('collection defers to active guest calls and opaque host completions', t => {
  const guest = fixture(t)
  const target = guest.alloc(32)
  guest.dispatch = () => assert.equal(guest.collectHeap(true), false)
  guest.call(guest.symbol('test-dispatch'))
  guest.waiters = [{ complete: () => guest.ptr(target) }]
  assert.equal(guest.collectHeap(true), false)
  assert.ok(guest.allocations.has(target))
  guest.put(target, 42)
  guest.waiters[0].roots = [target]
  assert.ok(guest.collectHeap(true))
  assert.equal(guest.waiters[0].complete(), 42)
  guest.waiters.length = 0
  assert.ok(guest.collectHeap(true))
  assert.equal(guest.allocations.has(target), false)
})
