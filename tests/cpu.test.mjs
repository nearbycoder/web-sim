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

test('opaque byte copies handle overlap, scratch boundaries and invalid tails without a partial write',t=>{
  const guest=fixture(t)
  const data=Uint8Array.from({length:32769},(_,i)=>(i*37+(i>>>8))&255)
  const p=guest.alloc(data.length)
  for(const n of [0,1,4095,4096,4097,13019])for(const [from,to] of [[0,1],[3,0],[7,4096],[4096,4096],[0,16000]]) {
    guest.write(p,data)
    guest.copyBytes(p+to,p+from,n)
    assert.deepEqual(guest.read(p,data.length),data.slice().copyWithin(to,from,from+n))
  }
  const end=guest.heapEnd
  guest.write(p,data)
  const before=guest.read(end-8192,8192)
  assert.throws(()=>guest.copyBytes(p,end-8192,8193),/Invalid guest read/)
  assert.deepEqual(guest.read(p,data.length),data)
  assert.throws(()=>guest.copyBytes(end-8192,p,8193),/Invalid guest write/)
  assert.deepEqual(guest.read(end-8192,8192),before)
  guest.copyBytes(end-8192,p,8192)
  assert.deepEqual(guest.read(end-8192,8192),data.slice(0,8192))
  for(const n of [-1,1.25,NaN,0x1000001])assert.throws(()=>guest.copyBytes(p,p,n),/Invalid guest read/)
  for(const at of [0,-1,NaN,p+0.5,end,2**53]) {
    assert.throws(()=>guest.copyBytes(p,at,1),/Invalid guest read/)
    assert.throws(()=>guest.copyBytes(at,p,1),/Invalid guest write/)
  }
  guest.copyBytes(0,0,0)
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
  assert.throws(() => guest.call(entry + 16, { 0: 0x8000000200000051n, 1: 1 }),
    /Memory access to 0x8000000200000051 at 0x100000210/)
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
  const root = guest.alloc(131104)
  const live = []
  for (const offset of [0, 9, 18, 27, 4092, 4112, 8184, 65531, 65540, 131065, 131089]) {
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

test('the block hook is a native Wasm function and its Unicorn table slot is released once', t => {
  const add = t.mock.method(uc, 'addFunction')
  const remove = t.mock.method(uc, 'removeFunction')
  const guest = fixture(t)
  const block = add.mock.calls.find(call => call.arguments[1] === 'vijii')
  assert.ok(block)
  // A JS callback or a bound wrapper cannot be inserted in a funcref table.
  const table = new WebAssembly.Table({ element: 'anyfunc', initial: 1 })
  table.set(0, block.arguments[0])
  assert.equal(table.get(0), block.arguments[0])
  assert.equal(guest.call(guest.image.entry)[0], 42n)
  guest.close()
  guest.close()
  assert.equal(remove.mock.calls.filter(call => call.arguments[0] === block.result).length, 1)
})

test('failed block hook registration drops the native callback before closing the engine', t => {
  const add = t.mock.method(uc, 'addFunction')
  const remove = t.mock.method(uc, 'removeFunction')
  t.mock.method(uc, '_uc_hook_add', () => uc.ERR_ARG)
  assert.throws(() => fixture(t), /Cannot install ARM64 block hook/)
  assert.equal(add.mock.callCount(), 1)
  assert.equal(remove.mock.callCount(), 1)
  assert.equal(remove.mock.calls[0].arguments[0], add.mock.calls[0].result)
})

test('Oil counts whole blocks and enforces inclusive per-event instruction and import budgets', t => {
  const seen = []
  const guest = fixture(t, { budget: 2, maxCalls: 1, block: (address, size) => seen.push([address, size]) })
  const { entry } = guest.image
  guest.dispatch = () => guest.ret(7)
  const symbol = guest.symbol('one')
  assert.equal(guest.call(entry)[0], 42n)
  assert.equal(guest.instructions, guest.limit)
  assert.equal(guest.call(symbol)[0], 7n)
  assert.equal(guest.calls, guest.maxCalls)
  assert.throws(() => guest.call(symbol), /Framework call budget reached/)
  assert.equal(guest.calls, 2)
  assert.equal(guest.trace.length, 1)
  assert.throws(() => guest.call(entry), /ARM64 execution budget reached at 0x100000200/)
  assert.equal(guest.exhausted, true)
  assert.equal(guest.instructions, 4)
  assert.equal(guest.blocks, 2)
  assert.deepEqual(seen, [[entry, 8], [entry, 8]])
  guest.begin()
  assert.equal(guest.limit, 6)
  assert.equal(guest.maxCalls, 3)
  assert.equal(guest.exhausted, false)
  assert.equal(guest.call(entry)[0], 42n)
  assert.equal(guest.call(symbol)[0], 7n)
})

test('an expired clock stops the 2048th block and rejects an import before dispatch', t => {
  const guest = fixture(t)
  guest.deadline = 0
  assert.throws(() => guest.call(guest.image.entry + 12), /ARM64 execution budget reached at 0x10000020c/)
  assert.equal(guest.blocks, 2048)
  assert.equal(guest.instructions, 2048)
  assert.throws(() => guest.call(guest.symbol('expired')), /Framework call budget reached/)
  assert.deepEqual(guest.trace, [])
  assert.equal(guest.calls, 1)
  guest.begin()
  assert.equal(guest.call(guest.image.entry)[0], 42n)
})

test('nested imports isolate continuations and restore depth after a thrown host error', t => {
  const events = []
  const guest = fixture(t, { trace: frame => events.push(frame) })
  const outer = guest.symbol('outer'), inner = guest.symbol('inner')
  guest.dispatch = name => {
    if (name === 'inner') {
      assert.equal(guest.depth, 2)
      assert.equal(guest.continuation, undefined)
      guest.continuation = 0
      throw new Error('inner error')
    }
    guest.continuation = guest.image.entry
    assert.throws(() => guest.call(inner), /inner error/)
    assert.equal(guest.depth, 1)
    assert.equal(guest.continuation, guest.image.entry)
  }
  assert.equal(guest.call(outer)[0], 42n)
  assert.equal(guest.continuation, undefined)
  assert.equal(guest.depth, 0)
  assert.deepEqual(events.map(e => [e.name, e.depth]), [['outer', 1], ['inner', 2]])
  assert.deepEqual(guest.trace, events)
  assert.throws(() => guest.call(outer, { 31: 0 }), /Unknown register/)
  assert.equal(guest.depth, 0)
})

test('deep callbacks stop at the prior nesting boundary and can reuse saved contexts', t => {
  const guest = fixture(t)
  const recurse = guest.symbol('recurse')
  guest.dispatch = () => guest.call(recurse)
  assert.throws(() => guest.call(recurse), /Too many nested guest callbacks/)
  assert.equal(guest.calls, 91)
  assert.equal(guest.trace.at(-1).depth, 91)
  assert.equal(guest.depth, 0)
  assert.equal(guest.call(guest.image.entry)[0], 42n)
})

test('two live CPUs sharing a linker retain independent hooks, budgets and traces', t => {
  const first = fixture(t, { budget: 1 }), second = fixture(t)
  const firstSymbol = first.symbol('first'), secondSymbol = second.symbol('second')
  assert.equal(firstSymbol, secondSymbol)
  second.dispatch = () => second.ret(8)
  first.dispatch = () => {
    assert.equal(second.call(secondSymbol)[0], 8n)
    assert.equal(second.call(second.image.entry)[0], 42n)
    first.ret(9)
  }
  assert.equal(first.call(firstSymbol)[0], 9n)
  assert.equal(first.blocks, 0)
  assert.equal(first.trace[0].name, 'first')
  assert.equal(second.trace[0].name, 'second')
  assert.throws(() => first.call(first.image.entry), /execution budget/)
  first.close()
  assert.equal(second.call(second.image.entry)[0], 42n)
  assert.equal(second.blocks, 2)
  assert.equal(second.instructions, 4)
})

test('ordinary blocks poll the host clock only once per 2048 blocks', t => {
  const binary = arm64Fixture(words => words(0x200, 0xf1000400, 0x54ffffe1, 0xd65f03c0))
  const guest = new Arm64(uc, binary, { oil })
  t.after(() => guest.close())
  guest.call(guest.image.entry, [1]) // Warm up the translator.
  const now = t.mock.method(performance, 'now')
  guest.call(guest.image.entry, [20480])
  assert.equal(now.mock.callCount(), 10)
  assert.equal(guest.blocks, 20483)
})

test('a dispatch can change tracing and the next PC without exposing unbound symbol slots', t => {
  const guest = fixture(t)
  const { entry } = guest.image
  const start = guest.symbol('start')
  const blocks = []
  guest.dispatch = () => {
    guest.options.block = (pc, size) => blocks.push([pc, size])
    guest.continuation = entry
  }
  assert.equal(guest.call(start)[0], 42n)
  assert.deepEqual(blocks, [[entry, 8]])
  guest.options.block = undefined
  assert.equal(guest.call(entry)[0], 42n)
  assert.equal(blocks.length, 1)
  for (const address of [start + 4, start + 512]) {
    assert.throws(() => guest.call(address), new RegExp('at 0x' + address.toString(16)))
  }
  assert.equal(guest.calls, 1)
})

test('invalid 64-bit PCs and trace link registers retain every bit through the Oil host ABI', t => {
  const events = []
  const guest = fixture(t, { trace: frame => events.push(frame) })
  const invalid = 0xff12345678901234n
  assert.throws(() => guest.call(invalid), /at 0xff12345678901234$/)
  assert.throws(() => guest.call(guest.image.entry + 8, [invalid]), /at 0xff12345678901234$/)
  guest.reg(30, invalid)
  guest.dispatch = () => { guest.continuation = guest.returnAddress }
  guest.run(guest.symbol('trace'))
  assert.deepEqual(events, [{ name: 'trace', from: '0xff12345678901234', depth: 0 }])
  assert.deepEqual(guest.trace, events)
})

test('Oil checks the exact image, symbol, stack and committed heap extents across growth',t=>{
  const guest=fixture(t)
  const heap=guest.arena.base,firstEnd=guest.heapEnd
  for(const [from,to] of [[guest.image.base,guest.image.base+guest.image.image.length],
      [0x180000000,0x180800000],[0x300000000,0x300800000],[heap,firstEnd]]) {
    assert.ok(guest.mappedBytes(from,to-from))
    assert.ok(guest.mappedBytes(to,0))
    assert.ok(!guest.mappedBytes(from-1,2))
    assert.ok(!guest.mappedBytes(to-1,2))
    assert.ok(!guest.mappedBytes(to,1))
  }
  for(const n of [-1,Infinity,NaN,Number.MAX_SAFE_INTEGER,0.5]) {
    assert.equal(guest.mappedBytes(n,8),false)
    assert.equal(guest.mappedBytes(heap,n),false)
  }
  guest.alloc(0x1100000)
  assert.ok(guest.mappedBytes(firstEnd-1,2))
  assert.ok(guest.mappedBytes(heap,0x1000000))
  assert.equal(guest.mappedBytes(heap,0x1000001),false)
})
