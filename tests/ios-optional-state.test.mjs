import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadOil } from '../runtime/ios/oil.mjs'
import { loadUnicorn } from '../runtime/ios/unicorn.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc = await loadUnicorn(MUnicorn)
const oil = await loadOil(await readFile('public/ios.wasm'))
function fixture(t) {
  const binary = arm64Fixture(words => {
    words(0x200, 0xd65f03c0)
    // Key-path setter copies an Int from x0 to the bound root at x1.
    words(0x220, 0xf9400009, 0xf9000029, 0xd65f03c0)
  })
  const g = new Views(uc, binary, { oil })
  t.after(() => g.close())
  return g
}

test('Swift optional scalar witnesses fit the State wrapper without touching the next field', t => {
  const g = fixture(t)
  const state = g.symbol('_$s7SwiftUI5StateVMa')
  const init = g.symbol('_$s7SwiftUI5StateV12wrappedValueACyxGx_tcfC')
  const get = g.symbol('_$s7SwiftUI5StateV12wrappedValuexvg')
  const set = g.symbol('_$s7SwiftUI5StateV12wrappedValuexvs')
  for (const [key, size, stride] of [
    ['SiSg', 9, 16], ['SuSg', 9, 16], ['SdSg', 9, 16], ['SfSg', 5, 8], ['SbSg', 1, 1],
  ]) {
    const optional = g.lookup(g.cstring(key))
    assert.equal(g.sizeOf(optional), size, key)
    assert.equal(g.ptr(g.ptr(optional - 8) + 72), stride, key)
    const meta = Number(g.call(state, { 1: optional })[0])
    const offset = Math.ceil(size / 8) * 8
    assert.equal(g.u32(meta + 20), offset, key)
    assert.equal(g.sizeOf(meta), offset + 8, key)
    const input = g.alloc(32), wrapper = g.alloc(64), output = g.alloc(32)
    const nil = new Uint8Array(size)
    nil[size - 1] = key === 'SbSg' ? 2 : 1
    g.write(input, nil)
    g.put(wrapper + offset + 8, 0xdecafbadn)
    g.call(init, { 0: input, 1: optional, 8: wrapper })
    assert.equal(g.word(wrapper + offset + 8), 0xdecafbadn, key)
    assert.ok(g.states.has(g.ptr(wrapper + offset)), key)
    g.call(get, { 0: meta, 8: output, 20: wrapper })
    assert.deepEqual(g.read(output, size), nil, key)
    const value = new Uint8Array(size)
    value[0] = 1
    g.write(input, value)
    g.call(set, { 0: input, 1: meta, 20: wrapper })
    g.call(get, { 0: meta, 8: output, 20: wrapper })
    assert.deepEqual(g.read(output, size), value, key)
    assert.equal(g.word(wrapper + offset + 8), 0xdecafbadn, key)
  }
})

test('a Picker infers key-path tag size from both SwiftUI initializer signatures', t => {
  const g = fixture(t)
  const root = g.alloc(8), location = g.object('Binding', { root, set: g.image.base + 0x220 })
  const binding = g.alloc(24), tag = g.alloc(8), label = g.alloc(32), output = g.alloc(32)
  const int = g.frameworkType('Si'), text = g.frameworkType('Text')
  const builder = g.image.entry
  const call = g.call.bind(g)
  let tags
  g.call = (fn, regs) => {
    if (fn !== builder) return call(fn, regs)
    for (const n of tags) {
      g.put(tag, n)
      const option = g.property(g.element('text', { text: String(n) }))
      g.addOption(option, tag)
    }
    g.put(tag, 99)
  }
  for (const [localized, inSheet] of [[true, false], [false, false], [true, true], [false, true]]) {
    tags = inSheet ? [2, 3, 4, 5] : [2, 3]
    if (inSheet) g.sheets.push({ actionStart: g.actions.size })
    g.page = { type: 'Test', elements: [] }
    g.put(root, 2)
    g.put(binding, 0, location, 2)
    if (localized) {
      const [a, b] = g.pair('Pick')
      const init = g.symbol('_$s7SwiftUI6PickerVA2A4TextVRszrlE_9selection7contentACyAEq_q0_GAA18LocalizedStringKeyV_AA7BindingVyq_Gq0_yXEtcfC')
      g.call(init, { 0: a, 1: b, 4: binding, 5: builder, 6: 0, 7: int, 8: output })
    } else {
      g.put(label, g.element('text', { text: 'Pick' }))
      const init = g.symbol('_$s7SwiftUI6PickerV9selection5label7contentACyxq_q0_GAA7BindingVyq_G_xq0_yXEtcfC')
      g.call(init, { 0: binding, 1: label, 2: builder, 3: 0, 4: text, 5: int, 8: output })
    }
    const picker = g.property(g.ptr(output))
    assert.equal(picker.text, 'Pick')
    assert.deepEqual(picker.children.map(e => e.selected), tags.map(n => n === 2))
    assert.equal(g.actions.get(picker.children[1].action).size, 8)
    assert.equal(g.property(location).type, undefined)
    if (inSheet) {
      assert.equal(picker.style, 'menu')
      g.activate(picker.action)
      const stale = g.menu.elements[2].action
      g.back()
      assert.ok(!g.menu && !g.actions.has(stale))
      g.activate(picker.action)
      assert.deepEqual(g.menu.elements.map(e => e.text), tags.map(String))
      assert.ok(g.menu.elements.every(e => e.action > stale))
      g.activate(stale)
      g.activate(picker.children[2].action)
      assert.equal(g.word(root), 2n)
      const selection = g.menu.elements[1].action
      g.activate(selection)
      assert.ok(!g.menu && !g.actions.has(selection))
      g.sheets.pop()
    } else {
      assert.equal(picker.action, undefined)
      g.activate(picker.children[1].action)
    }
    assert.equal(g.word(root), 3n)
  }
})
