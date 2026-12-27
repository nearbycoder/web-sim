import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { byId, metrics } from '../runtime/devices.mjs'
import { Environment } from '../runtime/ios/environment.mjs'
import { Swift } from '../runtime/ios/swift.mjs'
import { doubleBits, loadOil } from '../runtime/ios/oil.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { viewCall, views } from '../runtime/ios/views-wasm.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc = await MUnicorn(), oil = await loadOil(await readFile('public/ios.wasm'))
const writer = '[_EnvironmentKeyWritingModifier]ySbG'

test('Oil reserves a navigation environment slot only for a known layout and rewrites a trailing writer', () => {
  function layout(key, inline = false, size = 123) {
    const entry = {}, fields = new Map([[136, 72]])
    const vm = {
      typesByAddress: new Map([[100, entry]]), sizeOf: () => size,
      put32: (p, n) => fields.set(p, n), u32: p => fields.get(p),
    }
    viewCall(vm, views.environment_layout, 100, key, inline)
    return [entry.environmentSlot, fields.get(136)]
  }
  const stack = { offset: 104, spelling: 'Sb', stack: true, navigation: true }
  for (const name of ['HStack','VStack','ZStack']) {
    const prefix = '[ModifiedContent]yAAy[' + name + ']y[NavigationStack]y[Body]'
    assert.deepEqual(layout(prefix + writer + 'G'), [stack, 104])
    assert.deepEqual(layout(prefix + writer + 'GAFG'), [stack, 104])
    assert.deepEqual(layout(prefix + writer + 'GAEG'), [stack, 72])
    assert.deepEqual(layout(prefix + 'G' + writer + 'GAFG'), [stack, 72])
    assert.deepEqual(layout(prefix + writer + 'G', false, 31), [undefined, 72])
    assert.deepEqual(layout(prefix + writer + 'G', true), [{ offset: 72, spelling: 'Sb' }, 72])
  }
  assert.deepEqual(layout('[ModifiedContent]y[Body]' + writer + 'G'), [{ offset: 72, spelling: 'Sb' }, 72])
  assert.deepEqual(layout('[NavigationStack]y[Body]' + writer + 'G'), [undefined, 72])
  assert.deepEqual(layout('[ModifiedContent]y[NavigationStack]y[Body]' + writer + 'G'),
    [{ offset: 104, spelling: 'Sb', stack: false, navigation: true }, 104])
})

test('stack and pane writes stay on their own builder and ignore invalid Boolean values', () => {
  const slot = { offset: 32, stack: true, navigation: true }, layout = [{}, {}], target = {}
  let value = 0
  const guest = Object.assign(Object.create(Environment.prototype), {
    typesByAddress: new Map([[20, { environmentSlot: slot }]]), splitLayout: layout,
    byte: p => { assert.equal(p, 140); return value },
    word: p => { assert.equal(p, 132); return 7n },
    booleanKey: path => ({ id: path }), reg: i => [0, 100, 20][i],
    sizeOf: () => 48, copy: () => {},
  })
  Swift.prototype.dispatch.call(guest, 'witness.copy')
  assert.equal(layout.environmentValues.get(7), false)
  assert.equal(layout[1].environmentValues, undefined)
  value = 1
  slot.stack = false
  Swift.prototype.dispatch.call(guest, 'witness.take')
  assert.equal(layout[1].environmentValues.get(7), true)
  assert.equal(layout[0].environmentValues, undefined)
  assert.equal(layout.environmentValues.get(7), false)
  guest.captureEnvironment(20, 100, target)
  assert.equal(target.environmentValues.get(7), true)
  value = 0
  Swift.prototype.dispatch.call(guest, 'witness.destroy')
  assert.equal(layout[1].environmentValues.get(7), true)
  value = 2
  guest.captureEnvironment(20, 100, target)
  assert.equal(target.environmentValues.get(7), true)
})

function guestFixture(t) {
  const image = arm64Fixture(words => {
    words(0x200, 0xd65f03c0)
    // The first indirect getter loads a nonintegral Double as a raw word.
    words(0x220, 0x58000109, 0xf9000109, 0xd65f03c0)
    words(0x240, 0x54442d18, 0x400921fb)
    words(0x260, 0x52800029, 0x39000109, 0xd65f03c0)
    // Call a Swift CGFloat getter through x0 and return its d0 bits in x0.
    words(0x280, 0xa9bf7bfd, 0xd63f0000, 0x9e660000, 0xa8c17bfd, 0xd65f03c0)
    words(0x408, 0x501 - 0x408, 0x511 - 0x40c, 0, 0x8000000c, 0x02000002, 0, 0x220 - 0x420)
    words(0x448, 0x501 - 0x448, 0x521 - 0x44c, 0, 0x8000000c, 0x02000002, 0, 0x260 - 0x460)
    words(0x500, 1 | ((0x580 - 0x501) << 8), 0)
    words(0x510, 1 | ((0x590 - 0x511) << 8), 0)
    words(0x520, 0x6253)
  })
  const guest = new Views(uc, image, { oil, request: () => assert.fail('Unexpected request') })
  t.after(() => guest.close())
  const base = guest.image.base
  guest.names.set(base + 0x580, '_$s7SwiftUI17EnvironmentValuesVMn')
  guest.names.set(base + 0x590, '_$s12CoreGraphics7CGFloatVMn')
  guest.image.sections.set('__text', { addr: guest.image.entry, size: 256 })
  guest.image.sections.set('__swift5_typeref', { addr: base + 0x500, size: 48 })
  const path = offset => Number(guest.call(guest.symbol('_swift_getKeyPath'), { 0: base + offset })[0])
  return { guest, floatPath: path(0x400), boolPath: path(0x440) }
}

test('nested ARM64 key path getters preserve exact CGFloat bits and restore the previous environment', t => {
  const { guest, floatPath, boolPath } = guestFixture(t)
  const outer = guest.readingEnvironment = { id: 'outside' }
  const access = guest.symbol('_swift_getAtKeyPath')
  const call = guest.call.bind(guest)
  let reads = 0
  t.mock.method(guest, 'call', function (fn, args, ...rest) {
    if (fn === access && args[1] === floatPath) {
      const current = guest.readingEnvironment
      assert.equal(current.id, floatPath)
      assert.equal(guest.booleanKey(boolPath).fallback, true)
      assert.equal(guest.readingEnvironment, current)
      reads++
    }
    return call(fn, args, ...rest)
  })
  const property = { value: guest.alloc(16) }
  guest.put(property.value, floatPath)
  const expected = 0x400921fb54442d18n
  assert.equal(guest.environmentScalar(property, 0, '[CGFloat]'), expected)
  assert.equal(guest.readingEnvironment, outer)
  guest.put(property.value, expected)
  assert.equal(guest.environmentScalar(property, 0, '[CGFloat]'), expected)
  assert.equal(guest.booleanKey(floatPath), undefined)
  assert.equal(reads, 1)
  assert.equal(guest.readingEnvironment, outer)
})

test('failed ARM64 environment reads never cache partial keys or leave a temporary scope mounted', t => {
  const { guest, boolPath } = guestFixture(t)
  const outer = guest.readingEnvironment = { id: 'outer' }
  const section = guest.image.sections.get('__text')
  section.size = 16
  assert.throws(() => guest.booleanKey(boolPath), /Invalid Swift key path getter/)
  assert.equal(guest.readingEnvironment, outer)
  section.size = 256
  assert.equal(guest.booleanKey(boolPath).fallback, true)
  assert.equal(guest.readingEnvironment, outer)
  const bogus = guest.alloc(32)
  guest.put(bogus + 16, guest.ptr(boolPath + 16))
  assert.equal(guest.booleanKey(bogus), undefined)
})

test('a mounted Environment key uses current device traits unless a nearer owner has an override', t => {
  const { guest } = guestFixture(t)
  for (const [symbol, id, option] of [
    ['23supportsMultipleWindows', 'supportsMultipleWindows', 'tablet'],
    ['25accessibilityReduceMotion', 'accessibilityReduceMotion', 'reduceMotion'],
  ]) {
    const key = guest.readingEnvironment = { fallback: false }
    guest.options[option] = false
    assert.equal(guest.call(guest.symbol('_$s7SwiftUI17EnvironmentValuesV' + symbol + 'Sbvg'), {})[0], 0n)
    assert.equal(key.id, id)
    guest.readingEnvironment = undefined
    const view = { parent: 0, environmentFields: new Map([[0, key]]) }
    guest.views = [{ parent: 0 }]
    guest.options[option] = true
    assert.equal(guest.environmentBool(view, 0), true)
    guest.views[0].environmentValues = new Map([[id, false]])
    assert.equal(guest.environmentBool(view, 0), false)
    view.environmentValues = new Map([[id, true]])
    assert.equal(guest.environmentBool(view, 0), true)
  }
})

test('a custom EnvironmentKey resolves its default witness by metadata identity', t => {
  const { guest } = guestFixture(t)
  const meta = guest.frameworkType('LocalKey', 0, 1)
  const table = guest.alloc(8), witness = guest.alloc(8), output = guest.alloc(8)
  guest.put(witness, table)
  const requirement = '_$s7SwiftUI14EnvironmentKeyP12defaultValue0F0QzvgZTq'
  guest.tables.set(table, { requirements: new Map([[requirement, guest.image.base + 0x260]]) })
  const key = guest.readingEnvironment = {}
  guest.call(guest.symbol('_$s7SwiftUI17EnvironmentValuesVy5ValueQzxmcAA0C3KeyRzluig'),
    { 0: meta, 2: witness, 8: output })
  assert.equal(key.id, meta)
  assert.equal(guest.byte(output), 1)
})

test('displayScale returns the live profile CGFloat for direct calls and mounted key paths', t => {
  const { guest } = guestFixture(t)
  const name = '_$s7SwiftUI17EnvironmentValuesV12displayScale12CoreGraphics7CGFloatVvg'
  const getter = guest.symbol(name)
  const direct = () => guest.call(guest.image.base + 0x280, { 0: getter })[0]
  const key = guest.readingEnvironment = { fallback: 0n }
  assert.equal(direct(), doubleBits(1))
  assert.equal(key.id, 'displayScale')
  guest.readingEnvironment = undefined
  const view = { environmentFields: new Map([[0, key]]) }
  const mounted = () => guest.environmentScalar(view, 0, '[CGFloat]')
  for (const display of [
    metrics(byId.get('iphone-18-pro')), metrics(byId.get('ipad-pro-13-m5')),
    metrics(byId.get('iphone-duo'), true), { scale: 2.1250000000000004 },
  ]) {
    guest.options.display = display
    assert.equal(direct(), doubleBits(display.scale))
    assert.equal(mounted(), doubleBits(display.scale))
  }
  guest.options.scale = 1.5
  for (const scale of [undefined, 0, -1, NaN, Infinity]) {
    guest.options.display = { scale }
    assert.equal(direct(), doubleBits(1.5))
    assert.equal(mounted(), doubleBits(1.5))
  }
  view.environmentValues = new Map([[key.id, doubleBits(4)]])
  assert.equal(mounted(), doubleBits(4))
})

test('SwiftUI redraws a cached body when only the screen density changes', t => {
  const { guest } = guestFixture(t)
  const getter = guest.symbol('_$s7SwiftUI17EnvironmentValuesV12displayScale12CoreGraphics7CGFloatVvg')
  const first = metrics(byId.get('iphone-3gs')), retina = metrics(byId.get('iphone-4'))
  assert.equal(first.width, retina.width)
  assert.equal(first.height, retina.height)
  assert.notEqual(first.scale, retina.scale)
  guest.options.display = first
  const body = 0x1000, call = guest.call.bind(guest)
  let renders = 0
  guest.views = [{ meta: guest.frameworkType('ScaleRead', 0, 8), type: { name: 'ScaleRead' }, body, value: guest.alloc(8) }]
  t.mock.method(guest, 'call', (fn, ...args) => {
    if (fn !== body) return call(fn, ...args)
    renders++
    const [bits] = call(guest.image.base + 0x280, { 0: getter })
    guest.element('text', { text: bits.toString() })
  })
  guest.render()
  for (const display of [first, retina, retina, first]) {
    guest.options.display = display
    guest.dirtyFrom = 0
    guest.dirty = true
    guest.refresh()
    assert.equal(guest.tree[0].elements[0].text, doubleBits(display.scale).toString())
  }
  assert.equal(renders, 2)
})
