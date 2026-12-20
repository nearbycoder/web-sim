import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadOil, doubleBits } from '../runtime/ios/oil.mjs'
import { loadUnicorn } from '../runtime/ios/unicorn.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { viewCall, views } from '../runtime/ios/views-wasm.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc = await loadUnicorn(MUnicorn)
const oil = await loadOil(await readFile('public/ios.wasm'))
function fixture(t) {
  const binary = arm64Fixture(words => {
    // The reader saves the supplied proxy in its capture.
    words(0x200, 0xf9000280, 0xd65f03c0)
    // The key-path setter copies both words of a bound String.
    words(0x220, 0xa9402809, 0xa9002829, 0xd65f03c0)
  })
  const g = new Views(uc, binary, { oil })
  t.after(() => g.close())
  return g
}

function reader(g) {
  const index = g.views.length
  const owner = { meta: g.frameworkType('Reader'), pendingEnd: index + 1 }
  const page = { elements: [], axis: 1 }
  g.views.push(owner)
  g.tree.push(page)
  g.activeView = index
  g.building = owner
  g.page = page
  const slot = g.alloc(8), closure = g.alloc(16)
  g.put(closure, g.image.entry, slot)
  viewCall(g, views.invoke_reader, closure, true, g.image.base, 4096)
  const proxy = g.ptr(slot)
  assert.equal(g.objects.get(g.ptr(proxy))?.name, 'ScrollViewProxy')
  const content = g.frameworkType('Text'), source = g.alloc(32), out = g.alloc(64)
  const id = g.symbol('_$s7SwiftUI4ViewPAAE2idyQrqd__SHRd__lF')
  const scroll = g.symbol('_$s7SwiftUI15ScrollViewProxyV8scrollTo_6anchoryx_AA9UnitPointVSgtSHRzlF')
  const setID = (pointer, meta) => g.call(id, { 0: pointer, 1: content, 2: meta, 8: out, 20: source })
  return {
    owner, page,
    row(pointer, meta) {
      g.payloadStart = g.views.length
      g.views.push({ parent: index })
      setID(pointer, meta)
      g.payloadStart = undefined
    },
    inline(pointer, meta) {
      const handle = g.element('text', { text: 'Row' })
      g.put(source, handle)
      setID(pointer, meta)
      assert.equal(g.ptr(out), handle)
      return g.property(handle)
    },
    scroll(pointer, meta, anchor) {
      g.call(scroll, { 0: pointer, 1: doubleBits(anchor?.[0] ?? 0), 2: doubleBits(anchor?.[1] ?? 0),
        3: anchor ? 0 : 1, 4: meta, 20: proxy })
    },
  }
}

test('reader targets are resolved after mounting and preserve all 64 bits of a row ID', t => {
  const g = fixture(t), r = reader(g)
  const int = g.frameworkType('Si'), p = g.alloc(8)
  const high = 1n << 60n
  for (const n of [high, high + 256n, high + 257n]) {
    g.put(p, n)
    r.row(p, int)
  }
  r.scroll(p, int, [0.5, 0])
  g.put(p, 0)
  const rows = Array.from({ length: 3 }, () => ({ elements: [], parent: 0 }))
  g.tree.push(...rows)
  g.advance()
  assert.deepEqual(rows.map(r => r.scrollTarget), [undefined, undefined, { sequence: 1, anchorX: 0.5, anchorY: 0 }])
  g.advance()
  assert.equal(rows[2].scrollTarget.sequence, 1)
  g.put(p, high)
  r.scroll(p, int)
  g.advance()
  assert.deepEqual(rows.map(r => r.scrollTarget), [{ sequence: 2 }, undefined, undefined])
  r.scroll(p, int, [0, 1])
  g.advance()
  assert.deepEqual(rows[0].scrollTarget, { sequence: 3, anchorX: 0, anchorY: 1 })
})

test('UUID targets use both words and retain the first duplicate row in document order', t => {
  const g = fixture(t), r = reader(g), uuid = g.frameworkType('UUID', 0, 16), p = g.alloc(16)
  const high = 0x8f613fa0bf337f00n
  const rows = [high, high + 1n, high + 1n].map(suffix => {
    g.put(p, 0x06132a035ee64d43n, suffix)
    return r.inline(p, uuid)
  })
  r.scroll(p, uuid)
  g.advance()
  assert.deepEqual(rows.map(r => r.scrollTarget), [undefined, { sequence: 1 }, undefined])
  g.put(p, 0x06132a035ee64d42n, high + 1n)
  r.scroll(p, uuid)
  g.advance()
  assert.equal(g.lastScroll.sequence, 1)
  g.put(p, 0x06132a035ee64d43n, high)
  r.scroll(p, uuid)
  g.advance()
  assert.deepEqual(rows.map(r => r.scrollTarget), [{ sequence: 2 }, undefined, undefined])
})

test('escaped proxies scope primitive IDs to one reader, ignore invalid anchors and reject replaced owners', t => {
  const g = fixture(t), s = g.frameworkType('SS'), p = g.alloc(16)
  g.put(p, ...g.pair('common'))
  const a = reader(g), first = a.inline(p, s)
  const b = reader(g), second = b.inline(p, s)
  a.scroll(p, s, [NaN, 1])
  g.advance()
  assert.deepEqual(first.scrollTarget, { sequence: 1 })
  assert.equal(a.page.scrollChild, 1)
  assert.equal(second.scrollTarget, undefined)
  b.scroll(p, s, [0.5, 0.5])
  g.advance()
  assert.equal(first.scrollTarget, undefined)
  assert.equal(a.page.scrollChild, undefined)
  assert.equal(b.page.scrollChild, 1)
  assert.deepEqual(second.scrollTarget, { sequence: 2, anchorX: 0.5, anchorY: 0.5 })
  g.put(p, ...g.pair('missing'))
  a.scroll(p, s)
  g.advance()
  g.put(p, ...g.pair('common'))
  a.scroll(p, s)
  a.owner.meta = g.frameworkType('OtherReader')
  g.advance()
  assert.equal(first.scrollTarget, undefined)
  assert.equal(second.scrollTarget.sequence, 2)
  assert.equal(g.pendingScroll, undefined)
})

test('two generic readers using the same row types are selected by ordered symbolic references', t => {
  const g = fixture(t), source = g.alloc(96)
  const part = (name, ref) => ({ name, ref })
  const reader = part('Reader', 5), conditional = part('_ConditionalContent', 2)
  const row = part('Row', 6), detail = part('Detail', 7)
  const horizontal = part('HStack', 8), vertical = part('VStack', 9)
  const storage = g.frameworkType('Storage')
  const meta = g.typeAt(storage)
  g.descriptors.set(6, {})
  g.descriptors.set(7, {})
  g.readerSpecializations = new Map()
  function specialize(name, a, b) {
    const value = g.frameworkType(name, 0, 96)
    Object.assign(g.typeAt(value), { desc: reader.ref, typeref: { parts: [reader, conditional, a, row, b, detail] } })
    g.readerSpecializations.set(name, value)
    return value
  }
  const h = specialize('Horizontal', horizontal, vertical)
  const v = specialize('Vertical', vertical, horizontal)
  const captured = []
  g.captureView = (value, address) => { assert.equal(address, source); captured.push(value); return true }
  function capture(first, a, b) {
    const key = '[Storage]y[_ConditionalContent]y' + first +
      '[Empty]ACG[Reader]yABy[' + a.name + ']y[Row][' + b.name + ']y[Detail]GGGG_G'
    meta.typeref = { key, parts: [part('Storage', 1), conditional, part('Empty', 3), reader, a, row, b, detail] }
    g.payload(source, storage, 1)
  }
  capture('', horizontal, vertical)
  capture('ABy', vertical, horizontal)
  assert.deepEqual(captured, [h, v])
  specialize('Ambiguous', vertical, horizontal)
  capture('ABy', vertical, horizontal)
  assert.deepEqual(captured, [h, v])
})

test('whole Label<Text, Image> witness copies bind tagged String choices exactly once', t => {
  const g = fixture(t)
  const root = g.alloc(16), binding = { root, set: g.image.base + 0x220 }
  const type = g.frameworkType('TaggedLabel', 0, 64)
  const key = '[Opaque]y[Label]y[Text][Image]G_SSQo_'
  g.typeAt(type).typeref = { key }
  assert.equal(views.picker_tag_offset(key), 32)
  for (const other of [key.replace('Image', 'Icon'), key.replace('SS', ''), key.slice(0, -1)])
    assert.equal(views.picker_tag_offset(other), 0)
  g.put(root, ...g.pair('first'))
  g.page = { type: 'Picker', bindingID: g.object('Binding', binding), binding, selection: root,
    selectionType: g.frameworkType('SS'), elements: [] }
  const src = g.alloc(64), target = g.alloc(64), copy = g.symbol('witness.copy')
  for (const tag of ['first', 'second']) {
    g.put(src, g.element('label', { text: tag }), 0, 0, 0, ...g.pair(tag))
    g.call(copy, [target, src, type])
    g.call(copy, [src, target, type])
  }
  assert.deepEqual(g.page.elements.map(e => e.selected), [true, false])
  assert.equal(g.actions.size, 2)
  g.put(src + 32, ...g.pair('unused'))
  g.activate(g.page.elements[1].action)
  assert.equal(g.strAt(root), 'second')
})
