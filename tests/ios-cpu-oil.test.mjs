import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { Arm64 } from '../runtime/ios/cpu.mjs'
import { arm64Machine, loadOil } from '../runtime/ios/oil.mjs'
import { loadUnicorn } from '../runtime/ios/unicorn.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const oil = await loadOil(await readFile('public/ios.wasm'))
const plain = await MUnicorn(), shared = await loadUnicorn(MUnicorn)
const image = arm64Fixture(words => words(0x200, 0xd65f03c0))
class Framework extends Arm64 {}
function fixture(t, provider, Guest = Framework) {
  const g = new Guest(provider, image, { oil })
  t.after(() => g.close())
  return g
}

test('a branch to itself hits the instruction limit in every framework execution mode', () => {
  const child = spawnSync(process.execPath,
    ['--permission', '--allow-fs-read=.', 'tests/ios-cpu-budget-fixture.mjs'],
    { encoding: 'utf8', timeout: 15000, killSignal: 'SIGKILL' })
  assert.ifError(child.error)
  assert.equal(child.status, 0, child.stderr || child.signal)
})

test('Oil checks every trampoline branch before patching the first instruction', () => {
  const writes = [], base = 0x100000000
  const m = arm64Machine(null, {
    mapTrampolines: (...args) => writes.push(args),
    patchSplit: (...args) => writes.push(args),
  })
  m.index_text(base)
  m.add_split(0, 2, 0)
  m.add_split(2, 3, 0)
  // The first displacement fits by one instruction. The second would
  // wrap into a backwards branch at exactly +128 MiB.
  m.memory_layout(base, 0x7ff0000, 0, 0, 0, 4096)
  assert.equal(m.install_trampolines(), false)
  assert.deepEqual(writes, [])
  assert.equal(m.split_count(), 2)
  m.memory_layout(base, 4096, 0, 0, 0, 4096)
  assert.equal(m.install_trampolines(), true)
  assert.deepEqual(writes, [
    [base + 0x20000, 4096],
    [4, 0, 0x14007fff, 0x17ff8001],
    [8, 8, 0x14008000, 0x17ff8000],
  ])
  assert.equal(m.split_count(), 0)
})

test('Oil disables the JIT direct-write window when it overlaps immutable data', () => {
  const base = 0x100000000, ranges = []
  const segments = [
    { name: '__PAGEZERO', addr: 0, size: base, protection: 0 },
    { name: '__TEXT', addr: base, size: 4096, protection: 5 },
    { name: '__DATA', addr: base + 4096, size: 8192, protection: 3 },
    { name: '__SMALL', addr: base + 8192, size: 512, protection: 3 },
    { name: '__RO', addr: base + 8192, size: 4096, protection: 1 },
  ]
  const m = arm64Machine({ image: { segments }, mapImage() {}, mapZero() {}, cpu: { mem_protect() {} } },
    { imageRange: (...range) => ranges.push(range) })
  m.install_image(base, 8192, segments.length)
  assert.equal(m.writable_start(), base + 4096)
  assert.equal(m.writable_size(), 4096)
  assert.deepEqual(ranges, [[base, base + 4096, true, true], [base + 4096, base + 8192, false, false]])
  m.install_image(base, 12288, segments.length)
  assert.equal(m.writable_start(), 0)
  assert.equal(m.writable_size(), 0)
})

test('a late Unicorn observer executes the JIT image’s split trampolines', t => {
  const words = Array.from({ length: 48 }, () => [0xad400400, 0xad000420]).flat()
  const binary = arm64Fixture(put => put(0x200, ...words, 0xd28004a0, 0xd65f03c0))
  const g = new Framework(shared, binary, { oil })
  t.after(() => g.close())
  const src = g.alloc(32), dest = g.alloc(32), blocks = []
  g.write(src, Uint8Array.from({ length: 32 }, (_, i) => i + 1))
  g.options.block = pc => blocks.push(pc)
  assert.equal(g.call(g.image.entry, [src, dest])[0], 37n)
  assert.deepEqual(g.read(dest, 32), g.read(src, 32))
  assert.ok(blocks.includes(g.image.base + 0x20000))
  assert.deepEqual(g.immutableSlice(g.image.entry, words.length * 4), binary.subarray(0x200, 0x200 + words.length * 4))
})

test('prototype instrumentation observes cache misses on an existing guest', t => {
  const g = fixture(t, shared), key = g.symbol('_swift_getKeyPath'), address = g.alloc(32)
  const before = t.mock.method(Arm64.prototype, 'beforeStubDispatch')
  const after = t.mock.method(Arm64.prototype, 'cacheStubResult')
  g.dispatch = () => g.ret(45)
  assert.equal(g.call(key, [address])[0], 45n)
  assert.equal(g.call(key, [address])[0], 45n)
  assert.equal(before.mock.calls.length, 1)
  assert.equal(after.mock.calls.length, 1)
  assert.deepEqual(before.mock.calls[0].result, { kind: 25, a: address })
  assert.equal(after.mock.calls[0].arguments[1], before.mock.calls[0].result)
})

for (const [mode, provider] of [['Unicorn', plain], ['JIT', shared]]) {
  test(mode + ' caches full-width results after nested calls and retries interrupted traps', t => {
    const g = fixture(t, provider)
    const fn = g.symbol('_swift_getKeyPath')
    const a = g.alloc(32), b = g.alloc(32)
    const first = 0x8000000200000001n, second = 0xfffffffffffffff7n
    let reject = true
    g.dispatch = name => {
      assert.equal(name, '_swift_getKeyPath')
      if (g.x(0) === b) { g.ret(second); return }
      assert.equal(g.x(0), a)
      assert.equal(g.call(fn, [b])[0], second)
      g.ret(first)
      if (reject) throw new Error('interrupted lookup')
    }
    assert.throws(() => g.call(fn, [a]), /interrupted lookup/)
    assert.equal(g.depth, 0)
    reject = false
    assert.equal(g.call(fn, [a])[0], first)
    assert.equal(g.calls, 3)
    assert.equal(g.call(fn, [b])[0], second)
    assert.equal(g.call(fn, [a])[0], first)
    assert.equal(g.calls, 3)
    assert.equal(g.collectHeap(true), true)
    assert.equal(g.call(fn, [a])[0], first)
    assert.equal(g.calls, 5)
  })

  test(mode + ' keeps distinct NaN payloads and the high string tag in the font cache', t => {
    const g = fixture(t, provider)
    const font = g.symbol('_$s7SwiftUI4FontV6custom_4size10relativeToACSS_12CoreGraphics7CGFloatVAC9TextStyleOtFZ')
    const low = 0x8172635445362718n, high = 0xe800000000000000n
    const call = bits => g.call(font, { 0: low, 1: high, D0: bits })[0]
    g.dispatch = () => g.ret(g.reg('D0') ^ g.reg(0))
    for (const bits of [0x7ff8000000000001n, 0x7ff8000000000002n, 0xfff8000000000002n]) {
      const before = g.calls
      assert.equal(call(bits), bits ^ low)
      assert.equal(call(bits), bits ^ low)
      assert.equal(g.calls, before + 1)
    }
  })

  test(mode + ' preserves custom hook arguments over a nested lookup', t => {
    const g = fixture(t, provider)
    const font = g.symbol('_$s7SwiftUI4FontV6custom_4size10relativeToACSS_12CoreGraphics7CGFloatVAC9TextStyleOtFZ')
    const key = g.symbol('_swift_getKeyPath'), address = g.alloc(32)
    const a = 0x8123456789abcdefn, b = 0xe800000000000000n, c = 0x7ff8000000000011n
    const inputs = [], outputs = []
    g.beforeStubDispatch = pc => {
      const pre = Arm64.prototype.beforeStubDispatch.call(g, pc)
      inputs.push(pre)
      return pre
    }
    g.cacheStubResult = (pc, pre) => {
      outputs.push(pre)
      Arm64.prototype.cacheStubResult.call(g, pc, pre)
    }
    g.dispatch = name => g.ret(name === '_swift_getKeyPath' ? 73n : g.call(key, [address])[0])
    assert.equal(g.call(font, { 0: a, 1: b, D0: c })[0], 73n)
    assert.equal(g.call(font, { 0: a, 1: b, D0: c })[0], 73n)
    assert.deepEqual(inputs, [{ kind: 54, a, b, c }, { kind: 25, a: address }])
    assert.deepEqual(outputs, [inputs[1], inputs[0]])
  })

  test(mode + ' retries zero constants and falls back safely after all 512 slots fill', t => {
    const g = fixture(t, provider)
    const fns = Array.from({ length: 513 }, (_, i) => g.symbol('_$sFixture' + i + 'Ma'))
    let value = 0n
    g.dispatch = () => g.ret(value)
    assert.equal(g.call(fns[0])[0], 0n)
    value = 0xffff000000000009n
    assert.equal(g.call(fns[0])[0], value)
    assert.equal(g.call(fns[0])[0], value)
    assert.equal(g.calls, 2)
    value = 99n
    assert.equal(g.call(fns[511])[0], 99n)
    assert.equal(g.call(fns[511])[0], 99n)
    assert.equal(g.calls, 3)
    assert.equal(g.call(fns[512])[0], 99n)
    value = 100n
    assert.equal(g.call(fns[512])[0], 100n)
    assert.equal(g.calls, 5)
  })

  test(mode + ' bounds copy metadata transfers and revokes access on close', t => {
    const g = fixture(t, provider), p = g.alloc(32)
    const key = '長'.repeat(22000)
    g.typesByAddress = new Map([[p, { key, name: 'SS' }]])
    g.markMetaSafe(p, 16)
    g.arena.collections.add(p)
    g.close()
    assert.equal(g.hasGuestFresh(), false)
    assert.throws(() => g.arena.collections.has(p), /Invalid ARM64 stub data transfer/)
  })

  test(mode + ' rejects invalid transfer sizes before resolving a provider address', t => {
    const g = fixture(t, provider), p = g.alloc(64)
    g.put(p, 10, 20)
    for (const n of [-1, 1.5]) {
      assert.equal(g.hostPtr(p, n), 0)
      assert.equal(g.immutableSlice(g.image.entry, n), null)
      assert.throws(() => g.string(p, n), /Invalid guest read/)
      assert.throws(() => g.copy(p, p + 8, n), /Invalid guest read/)
      assert.throws(() => g.zeroBytes(p, n), /Invalid guest write/)
      assert.equal(g.word(p), 10n)
    }
  })

  test(mode + ' retires the final host owner without carrying proofs into the next event', t => {
    const g = fixture(t, provider, Views), p = g.alloc(16), q = g.alloc(16)
    const fresh = g.freshCollections
    const unique = g.symbol('_swift_isUniquelyReferenced_nonNull_native')
    for (const ptr of [p, p, q]) {
      fresh.add(ptr)
      assert.equal(g.call(unique, [ptr])[0], 1n)
      assert.equal(fresh.delete(ptr), true)
      assert.equal(fresh.size, 0)
      assert.equal(g.call(unique, [ptr])[0], 0n)
    }
    fresh.add(p)
    fresh.add(q)
    assert.equal(fresh.delete(q), true)
    assert.equal(g.call(unique, [p])[0], 1n)
    g.begin()
    assert.equal(g.call(unique, [p])[0], 0n)
    assert.equal(g.call(unique, [q])[0], 0n)
  })

  test(mode + ' checks colliding host owners exactly after repeated unaligned aliases', t => {
    const g = fixture(t, provider, Views)
    const p = g.alloc(0x40000), q = g.alloc(32)
    const unique = g.symbol('_swift_isUniquelyReferenced_nonNull_native')
    const isUnique = value => g.call(unique, [value])[0] === 1n
    g.freshCollections.add(p)
    g.freshCollections.add(q)
    assert.equal(isUnique(p), true)
    assert.equal(isUnique(q), true)
    const src = g.alloc(31), dst = g.alloc(31)
    g.put(src + 3, BigInt(p), 0x8000000000000000n | BigInt(p))
    g.copy(dst, src, 31)
    assert.equal(isUnique(p), false)
    assert.equal(isUnique(q), true)
    assert.equal(g.freshCollections.has(q), true)
    assert.equal(g.freshCollections.retain(0xffff000000000000n | BigInt(q)), true)
    assert.equal(isUnique(q), false)
  })

  test(mode + ' scans slab pointers on either side of a 64 KiB window and leaves other owners intact', t => {
    const g = fixture(t, provider, Views)
    const alloc = g.symbol('_swift_allocObject'), meta = g.frameworkType('_ContiguousArrayStorage')
    const array = () => Number(g.call(alloc, [meta, 96])[0])
    array() // Prime the native allocator.
    const left = array(), right = array(), keep = array()
    assert.ok(g.hasGuestFresh())
    for (const p of [left, right, keep]) {
      assert.ok(g.freshCollections.has(p))
      assert.equal(g.allocations.get(p), 96)
    }
    const bytes = 131088, src = g.alloc(bytes), dst = g.alloc(bytes)
    g.put(src + 65533, BigInt(left) | 0x8000000000000000n)
    g.put(src + 131067, right)
    g.copy(dst, src, bytes)
    assert.equal(g.freshCollections.has(left), false)
    assert.equal(g.freshCollections.has(right), false)
    assert.equal(g.freshCollections.has(keep), true)
    assert.deepEqual(g.read(src, bytes), g.read(dst, bytes))
    g.begin()
    assert.equal(g.freshCollections.has(keep), false)
    assert.equal(g.hasGuestFresh(), false)
  })
}
