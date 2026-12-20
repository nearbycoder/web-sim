import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadOil } from '../runtime/ios/oil.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { viewCall, views } from '../runtime/ios/views-wasm.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc = await MUnicorn(), oil = await loadOil(await readFile('public/ios.wasm'))
const drag = '_$s7SwiftUI4ViewPAAE9draggableyQrqd__yXA16CoreTransferable0F0Rd__lF'
const widths = '_$s7SwiftUI4ViewPAAE015navigationSplitC11ColumnWidth3min5ideal3maxQr12CoreGraphics7CGFloatVSg_AjKtF'
const width = 240

function fixture(t) {
  const image = arm64Fixture(put => {
    put(0x200, 0xd65f03c0) // body witness
    put(0x240, 0xf9000294, 0xd65f03c0) // export would write x20 through x20
    put(0x500, 17) // non-generic struct
    put(0x580, 0x20084) // generic opaque type
    put(0x590, 0x20004) // not generic
    put(0x5f8, 0x680, 1, 512, 0, 0x500, 1) // VWT, kind, descriptor
    put(0x620, 512, 0, 0x540, 1) // no registered descriptor
    put(0x640, 0, 0, 0x500, 1) // not value metadata
    put(0x658, 0xff8, 1, 512, 0, 0x500, 1) // truncated witness table
    put(0x708, 0x680, 1, 513, 0, 0x500, 1) // enum metadata with struct descriptor
    put(0x680 + 64, width, 0, width, 0)
  })
  const g = new Views(uc, image, {oil})
  t.after(() => g.close())
  const base = g.image.base, desc = base + 0x500, table = base + 0x510, meta = base + 0x600
  const type = {name: 'Card', flags: 17, kind: 17, desc, size: width}
  g.descriptors.set(desc, type)
  g.conformances.set(desc, new Map([['_$s7SwiftUI4ViewMp', table]]))
  const requirements = new Map([['_$s7SwiftUI4ViewP4body4BodyQzvgTq', base + 0x200]])
  g.tables.set(table, {meta, addr: base + 0x560, requirements})
  g.page = {type: 'Column', elements: []}
  const source = g.alloc(width + 32), out = g.alloc(width + 32)
  const bytes = Uint8Array.from({length: width}, (_, i) => i)
  g.write(source, bytes)
  const guard = new Uint8Array(width + 32).fill(0xa5)
  g.write(out, guard)
  const checkOutput = value => {
    assert.equal(g.word(out), BigInt(value))
    assert.deepEqual(g.read(out + 8, guard.length - 8), guard.slice(8))
  }
  return {g, base, desc, type, meta, source, out, bytes, checkOutput}
}

test('matching inline conditional operands capture their concrete prefix once without reading an opaque tag', t => {
  const {g, meta, desc, source, out, bytes} = fixture(t)
  const init = g.symbol('_$s7SwiftUI19_ConditionalContentVA2A4ViewRzAaDR_rlE7storageACyxq_GAC7StorageOyxq__G_tcfC')
  g.typeAt(meta)
  const key = '[ModifiedContent]yAAy[Card][_EnvironmentKeyWritingModifier]y[Font]SgGG[_AppearanceActionModifier]G'
  const wrapper = g.frameworkType(key, 0, 512)
  const entry = g.typeAt(wrapper)
  entry.typeref = {key, parts: [{}, {ref: desc, name: 'Card'}, {name: '_EnvironmentKeyWritingModifier'},
    {name: 'Font'}, {name: '_AppearanceActionModifier'}]}
  entry.inlineView = meta
  const other = g.frameworkType('Other', 0, 512)
  g.typeAt(other).typeref = {key: '[Other]', parts: []}
  const build = (a, b) => g.call(init, {0: source, 1: a, 2: b, 8: out})
  g.building = {meta: other}
  build(wrapper, other)
  build(other, wrapper)
  build(other, other)
  assert.equal(g.views.length, 0)
  g.building = {meta}
  build(wrapper, wrapper)
  assert.equal(g.views.length, 0, 'the builder cannot mount itself')
  g.building = {meta: other}
  build(wrapper, wrapper)
  assert.equal(g.views.length, 1)
  assert.equal(g.views[0].meta, meta)
  g.put(source, 0)
  assert.deepEqual(g.read(g.views[0].value, width), bytes)
  assert.deepEqual(g.read(out, 24), bytes.slice(0, 24))
  assert.equal(g.byte(out + 24), 0xa5)
})

test('a concrete row with a separator survives the first modifier but is captured only once per ForEach iteration', t => {
  const {g, meta, source, out, bytes} = fixture(t)
  const separator = g.symbol('_$s7SwiftUI4ViewPAAE16listRowSeparator_5edgesQrAA10VisibilityO_AA12VerticalEdgeO3SetVtF')
  const apply = () => g.call(separator, {0: 2, 1: 3, 2: meta, 8: out, 20: source})
  g.payloadStart = 0
  apply()
  apply()
  assert.equal(g.views.length, 1)
  assert.deepEqual(g.read(g.views[0].value, width), bytes)
  g.payloadStart = g.views.length
  g.put(source, 777)
  apply()
  assert.equal(g.views.length, 2)
  assert.equal(g.word(g.views[1].value), 777n)
  assert.deepEqual(g.read(g.views[0].value, width), bytes)
})

test('column width discovers an uncached fixed-layout View and keeps all its bytes', t => {
  const {g, meta, source, out, bytes, checkOutput} = fixture(t)
  assert.equal(g.typesByAddress.has(meta), false)
  g.call(g.symbol(widths), {4: meta, 8: out, 20: source})
  assert.equal(g.views.length, 1)
  assert.equal(g.views[0].meta, meta)
  assert.ok(g.views[0].modifierSite)
  g.put(source, 0)
  assert.deepEqual(g.read(g.views[0].value, width), bytes)
  checkOutput(0)
})

test('column width ignores invalid metadata, generic views, current builders and direct handles', t => {
  const {g, base, type, meta, source, out, checkOutput} = fixture(t)
  const pass = address => {
    g.call(g.symbol(widths), {4: address, 8: out, 20: source})
    checkOutput(g.word(source))
    assert.equal(g.views.length, 0)
  }
  pass(0)
  for (const offset of [0, 0x601, 0x620, 0x640, 0x660, 0x710, 4088, 4096]) pass(base + offset)
  type.flags |= 128
  pass(meta)
  type.flags &= ~128
  g.building = {meta}
  pass(meta)
  g.building = undefined
  g.put(source, g.object('Text', {kind: 'text'}))
  pass(meta)
  assert.equal(g.typesByAddress.has(meta), false)
})

test('drag retains the value and lazy export closure without writing past the opaque result', t => {
  const {g, base, meta, source, out, bytes, checkOutput} = fixture(t)
  const action = base + 0x240, context = g.alloc(8), type = g.frameworkType('SS')
  const call = self => g.call(g.symbol(drag), {0: action, 1: context, 2: self, 3: type, 8: out, 20: source})
  call(meta)
  assert.deepEqual(g.modifiers, [{name: 'drag', action, context, type}])
  assert.equal(g.word(context), 0n)
  assert.equal(g.views.length, 1)
  g.put(source, 0)
  assert.deepEqual(g.read(g.views[0].value, width), bytes)
  checkOutput(0)
  const node = {kind: 'text'}, ref = g.object('Text', node)
  g.put(source, ref)
  call(g.frameworkType('Text'))
  assert.equal(node.draggable, true)
  assert.equal(g.views.length, 1)
  assert.equal(g.word(context), 0n)
  checkOutput(ref)
})

test('a back-deployed optional String tag needs matching field metadata and a live List selection', t => {
  const {g, base, desc, meta, source, out, bytes, checkOutput} = fixture(t)
  g.typeAt(meta)
  const row = address => {
    const name = '0x' + address.toString(16)
    const key = '[' + name + ']y[Card]_SSQo_'
    const parts = [{ref: address, c: 2, name}, {ref: desc, c: 1, name: 'Card'}]
    const type = g.frameworkType(name, 0, 32), entry = g.typeAt(type)
    const ref = entry.typeref = {key, parts}
    viewCall({guest: g, entry, ref}, views.view_layout, type, key, entry.name, entry.size)
    return type
  }
  assert.equal(g.sizeOf(row(base + 0x590)), 32)
  assert.equal(g.sizeOf(row(base + 4096)), 32)
  const wrapper = row(base + 0x580)
  const vwt = g.ptr(wrapper - 8)
  assert.equal(g.sizeOf(wrapper), width + 32)
  assert.equal(g.ptr(vwt + 64), width + 32)
  assert.equal(g.ptr(vwt + 72), width + 32)
  const selection = {page: g.page, location: g.alloc(8), type: g.frameworkType('SS'), size: 16, current: g.alloc(16)}
  const tag = source + width, id = g.pair('first')
  g.put(tag, ...id, ...id)
  g.put(selection.current, ...id)
  const reject = () => {
    assert.equal(g.captureView(wrapper, source), false)
    assert.equal(g.views.length, 0)
  }
  g.listSelection = selection
  reject() // An unknown opaque modifier taking a String is not enough.
  const key = '[ModifiedContent]y[Card][_TraitWritingModifier]y[TagValueTraitKey]ySSGGG'
  const trait = g.frameworkType(key, 0, width + 16)
  const child = {ref: desc + 4}
  g.typeAt(trait).typeref = {key, parts: [{}, child]}
  g.put32(trait + 36, width)
  reject() // No optional trait vector.
  const outerKey = '[ModifiedContent]yAAy[Card][_TraitWritingModifier]y[TagValueTraitKey]ySSGGGACyADySSSgGGG'
  const outer = g.frameworkType(outerKey, 0, width + 32)
  g.typeAt(outer).typeref = {key: outerKey, parts: [{}, {ref: desc}]}
  g.put32(outer + 36, width + 16)
  reject() // Same name, wrong descriptor.
  child.ref = desc
  g.put32(trait + 36, width - 8)
  reject()
  g.put32(trait + 36, width)
  g.put32(outer + 36, width)
  reject() // Overlapping trait offsets.
  g.put32(outer + 36, width + 16)
  g.listSelection = {...selection, page: {}}
  reject()
  g.listSelection = {...selection, type: g.frameworkType('UUID', 0, 16)}
  reject()
  g.listSelection = selection
  g.put(tag, 0, 0, 0, 0)
  reject() // Uninitialized tags must not bind a row.
  g.put(tag, ...id)
  g.put(tag + 16, ...g.pair('second'))
  reject()
  g.put(tag + 16, ...id)
  g.call(g.symbol(drag), {2: wrapper, 3: selection.type, 8: out, 20: source})
  checkOutput(0)
  assert.equal(g.views.length, 1)
  const view = g.views[0]
  assert.equal(view.meta, meta)
  g.write(source, new Uint8Array(width + 32))
  assert.deepEqual(g.read(view.value, width), bytes)
  assert.equal(view.listAction.selection, selection.location)
  assert.equal(view.listAction.selected, true)
  assert.equal(g.strAt(view.listAction.item), 'first')
})
