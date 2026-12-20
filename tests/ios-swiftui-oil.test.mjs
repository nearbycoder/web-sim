import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadOil } from '../runtime/ios/oil.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { loadUnicorn } from '../runtime/ios/unicorn.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc = await MUnicorn()
const oil = await loadOil(await readFile('public/ios.wasm'))

function fixture(t, options) {
  const g = new Views(uc, arm64Fixture(words => words(0x200, 0xd65f03c0)), { oil, ...options })
  t.after(() => g.close())
  g.page = { type: 'Body', elements: [] }
  return g
}

function registers(g, values) {
  for (const [index, value] of Object.entries(values)) g.reg(+index, BigInt(value))
}

function send(g, obj, selector, ...args) {
  const p = g.alloc(selector.length + 1)
  g.write(p, new TextEncoder().encode(selector + '\0'))
  return Number(g.call(g.symbol('_objc_msgSend'), { 0: obj, 1: p, ...Object.fromEntries(args.map((arg, i) => [i + 2, arg])) })[0])
}

test('Observation forwards tagged result registers and removes aliases before a nested willSet', t => {
  const g = fixture(t)
  const a = g.alloc(8), b = g.alloc(8)
  for (const addr of [a, b]) g.put(addr, g.object('ObservationRegistrar', 0))
  const words = [0xe10000000000007fn, 0xfffffffffffffff1n, 2n, 3n, 0n, 0n, 0n, 0n, 0xa000000000000021n]
  const changes = []
  g.call = fn => {
    if (fn === 10) {
      registers(g, { 20: a })
      g.obsAccess()
      registers(g, { 0: 11, 2: 13 })
      g.obsWithTracking()
      return words
    }
    if (fn === 11) {
      registers(g, { 20: b })
      g.obsAccess()
      return [1n]
    }
    changes.push(fn)
    if (fn === 12) g.fireObservationTracking(g.ptr(b))
    return [0n]
  }
  registers(g, { 0: 10, 1: 0, 2: 12, 3: 0, 8: 0 })
  g.obsWithTracking()
  assert.deepEqual([0, 1, 2, 3, 21].map(i => g.reg(i)), [...words.slice(0, 4), words[8]])
  g.fireObservationTracking(g.ptr(a))
  g.fireObservationTracking(g.ptr(b))
  assert.deepEqual(changes, [12, 13])
  assert.equal(g._obsTrackListeners.get(g.ptr(a)).size, 0)
  assert.equal(g._obsTrackListeners.get(g.ptr(b)).size, 0)
  g.call = () => { throw new Error('apply failed') }
  registers(g, { 0: 10, 2: 0 })
  assert.throws(() => g.obsWithTracking(), /apply failed/)
  assert.equal(g._obsTrackStack.length, 0)
})

test('SceneStorage round-trips optional false, zero, negative, and data values through projected bindings', t => {
  const g = fixture(t)
  const changes = []
  g.invalidatePref = key => changes.push(key)
  const source = g.alloc(32), out = g.alloc(48)
  const data = Uint8Array.from([0, 1, 127, 128, 254, 255])
  const cases = [
    ['bool', false, () => g.put8(source, 0), () => g.put8(source, 2), () => g.byte(out + 16) === 2],
    ['int', -19, () => g.put(source, -19n, 0), () => g.put(source, 0, 1), () => g.byte(out + 24) === 1],
    ['double', 0, () => g.put(source, 0, 0), () => g.put(source, 0, 1), () => g.byte(out + 24) === 1],
    ['string', 'Café', () => g.put(source, ...g.pair('Café')), () => g.put(source, 0, 0), () => g.word(out + 24) === 0n],
    ['data', data, () => g.put(source, ...g.dataPair(data)), () => g.put(source, 0, 0), () => g.word(out + 24) === 0n],
  ]
  for (const [kind, value, encode, clear, absent] of cases) {
    const location = g.object('SceneStorage', { kind, key: kind, optional: true, fallback: null })
    registers(g, { 0: location, 8: out })
    g.sceneStorageBind()
    assert.ok(absent(), kind)
    const binding = g.ptr(out + 8)
    encode()
    g.setBinding(binding, source, 16)
    assert.deepEqual(g.sceneStorage.get(kind), value)
    encode()
    g.setBinding(binding, source, 16)
    clear()
    g.setBinding(binding, source, 16)
    assert.equal(g.sceneStorage.has(kind), false)
    assert.deepEqual(changes.splice(0), ['scene:' + kind, 'scene:' + kind])
  }
})

test('Transient labels and nested tabs unwind both scopes on a throwing guest builder', t => {
  const g = fixture(t)
  const typeAt = g.typeAt
  g.typeAt = () => assert.fail('A missing string has no metadata to resolve')
  assert.equal(g.readStringProto(0, 123), '')
  g.typeAt = typeAt
  const page = g.page, outer = g._tabContext = { tabs: [] }
  g.call = fn => {
    if (fn === 1) {
      assert.notEqual(g._tabContext, outer)
      g.evalTempElements(2)
    } else {
      assert.equal(g.page.type, 'Label')
      throw new Error('nested label failed')
    }
  }
  registers(g, { 0: 1, 1: 0, 2: 0, 8: 0 })
  assert.throws(() => g.tabViewOp('7content'), /nested label failed/)
  assert.equal(g.page, page)
  assert.equal(g._tabContext, outer)
  assert.deepEqual(g.extractLabelInfo([
    { kind: 'text', text: 'One' },
    { kind: 'button', children: [{ kind: 'text', text: 'Ignored' }, { kind: 'image', system: 'sun' }] },
    { kind: 'text', text: 'two' },
  ]), { text: 'One two', system: 'sun' })
})

test('A failing row command builder preserves the previous commands, list state and action IDs', t => {
  const g = fixture(t)
  const page = g.page
  const parent = { type: { name: 'List' } }, row = { type: { name: 'Row' } }
  const prior = { menu: [{ kind: 'button', text: 'Prior', action: 1 }] }
  page.collection = 'list'
  row.rowActions = prior
  g.views = [parent, row]
  g.activeView = 0
  g.building = parent
  g.payloadStart = 1
  g.payloadElements = 0
  g.actions.set(1, { action: 10 })
  const source = g.alloc(8), out = g.alloc(8), meta = g.frameworkType('Container', 0, 8)
  g.put(source, 123)
  registers(g, { 0: 42, 1: 0, 2: meta, 3: 0, 8: out, 20: source })
  g.call = fn => {
    assert.equal(fn, 42)
    assert.equal(g.page.type, 'Menu')
    g.views.push({ type: { name: 'Nested' } })
    g.modifiers.push({})
    g.actions.set(2, { action: 20 })
    g.page.elements.push({ kind: 'button', text: 'Partial', action: 2 })
    g.building = row
    g.activeView = 1
    throw new Error('interrupted row')
  }
  assert.throws(() => g.dispatch('_$s7SwiftUI4ViewPAAE11contextMenu9menuItemsQrqd__yXE_tAaBRd__lF'), /interrupted row/)
  assert.equal(g.page, page)
  assert.equal(g.building, parent)
  assert.equal(g.activeView, 0)
  assert.deepEqual(g.views, [parent, row])
  assert.deepEqual(g.modifiers, [])
  assert.equal(row.rowActions, prior)
  assert.equal(row.rowActions.menu[0].text, 'Prior')
  assert.deepEqual([...g.actions.keys()], [1])
})

test('Float bindings handle fractional steps, signed values, invalid input, and editing callbacks', t => {
  const g = fixture(t)
  const id = g.alloc(8), value = g.alloc(8), p = g.alloc(24)
  const meta = g.frameworkType('Float', 0, 4)
  g.states.set(id, { id, view: 0, type: meta, value })
  g.put(p, 0, id, 0)
  g.put(value, 0, 0)
  g.put32(value + 4, 0xfeedfacf)
  const command = { slider: true, binding: id, min: -2.5, max: 2.5, step: 0.25, size: 4, onEditFn: 42, onEditCtx: 43 }
  const callbacks = []
  g.call = (fn, regs) => callbacks.push([fn, regs[0], regs[20]])
  assert.ok(g.customControl(command, true, '-1.125'))
  assert.deepEqual(g.readNumericBinding(p), { id, value: -1, size: 4, meta, isFloat: true })
  assert.deepEqual(callbacks, [[42, 1, 43], [42, 0, 43]])
  assert.equal(g.customControl(command, true, 'Infinity'), false)
  assert.equal(callbacks.length, 2)
  assert.ok(g.customControl(command, true, '999'))
  assert.equal(g.readFloatAt(value, 4), 2.5)
  assert.equal(g.u32(value + 4), 0xfeedfacf)
})

test('A bound Stepper keeps the label builder separate from onEditingChanged in both argument orders', t => {
  const g = fixture(t)
  const id = g.alloc(8), value = g.alloc(8), p = g.alloc(24)
  const limits = g.alloc(16), stride = g.alloc(8), out = g.alloc(32)
  const type = g.frameworkType('Si', 0, 8)
  g.states.set(id, { id, view: 0, type, value })
  g.put(p, 0, id, 0)
  g.put(limits, 1, 20)
  g.put(stride, 3)
  const calls = []
  g.call = (fn, regs) => {
    calls.push([fn, regs[20], regs[0]])
    if (fn === 23) {
      assert.ok(regs[8])
      g.element('text', { text: 'Quantity' })
    }
  }
  for (const editFirst of [true, false]) {
    g.put(value, 4)
    const args = editFirst ? [10, 11, 23, 24] : [23, 24, 10, 11]
    registers(g, [p, limits, stride, ...args, type, out])
    g.stepperOp('5value2in4step' + (editFirst ? '16onEditingChanged5label' : '5label16onEditingChanged'))
    const stepper = g.page.elements.at(-1)
    assert.equal(stepper.text, 'Quantity')
    assert.equal(stepper.value, 4)
    assert.ok(g.customControl(g.actions.get(stepper.action), false))
    assert.equal(g.ptr(value), 7)
    assert.deepEqual(calls.splice(0), [[23, 24, undefined], [10, 11, 1], [10, 11, 0]])
  }
})

test('Section closures preserve explicit roles, captured children, menu boundaries and builder order', t => {
  const g = fixture(t)
  const out = g.alloc(8)
  g.page.type = 'Menu'
  const visits = []
  g.call = (fn, regs) => {
    visits.push([fn, regs[20], g.page.type])
    if (fn === 1) {
      g.element('text', { text: 'middle' })
      g.views.push({ meta: 42 })
    } else {
      g.element('text', { text: fn === 2 ? 'top' : 'bottom', ...(fn === 2 && { role: 'term' }) })
    }
    return [0n]
  }
  registers(g, { 0: 1, 1: 11, 2: 2, 3: 22, 4: 3, 5: 33, 6: 0, 8: out })
  g.put(out, 42)
  g.sectionInitOp('7content6header6footer')
  assert.deepEqual(visits, [[2, 22, 'Label'], [1, 11, 'Menu'], [3, 33, 'Label']])
  assert.deepEqual(g.page.elements.map(el => el.role || el.kind), ['term', 'text', 'note', 'divider'])
  assert.equal(g.ptr(out), 0)
  assert.equal(g.views.length, 1)
})

test('MutableCollection moves preserve complete words, IndexSet order, and signed destination clamping', t => {
  const g = fixture(t)
  const p = g.alloc(8), array = g.alloc(32 + 6 * 8)
  const payload = Array.from({ length: 6 }, (_, i) => 0xe100000000000000n + BigInt(i))
  g.put(p, array)
  g.put(array + 16, 6, 0, ...payload)
  const move = (indices, to) => {
    registers(g, { 0: g.object('IndexSet', indices), 1: to, 2: 0, 20: p })
    g.pathLayoutOp('_$sSM7SwiftUIE4move')
    return payload.map((_, i) => Number(g.word(array + 32 + i * 8) - payload[0]))
  }
  assert.deepEqual(move(new Set([3, 1, 40]), 6), [0, 2, 4, 5, 1, 3])
  assert.deepEqual(move([5, 4], -1), [1, 3, 0, 2, 4, 5])
})

test('OutlineGroup walks padded elements depth first and bounds cyclic child arrays', t => {
  const g = fixture(t)
  const meta = g.frameworkType('OutlineItem', 0, 17)
  const list = g.frameworkType('OutlineArray', 0, 8)
  g.typeAt(list).typeref = { key: 'SayOutlineItemG', parts: [] }
  const stride = g.ptr(g.ptr(meta - 8) + 72)
  assert.ok(stride > g.sizeOf(meta))
  const keyPath = g.symbol('_swift_getAtKeyPath')
  const input = g.alloc(8), out = g.alloc(8)
  const array = (...items) => {
    const p = g.alloc(32 + stride * items.length)
    g.put(p + 16, items.length)
    items.forEach(([id, children = 0], i) => g.put(p + 32 + i * stride, id, children))
    return p
  }
  const seen = []
  g.call = (fn, regs) => {
    if (fn === keyPath) {
      g.put(regs[8], g.ptr(regs[0] + 8))
    } else {
      assert.equal(fn, 10)
      assert.equal(regs[20], 11)
      seen.push(g.ptr(regs[0]))
    }
    return [0n]
  }
  const visit = p => {
    g.put(input, p)
    g.put(out, 1)
    registers(g, { 0: input, 1: 123, 2: 10, 3: 11, 4: list, 5: 0, 8: out })
    g.outlineGroupOp()
    assert.equal(g.ptr(out), 0)
    return seen.splice(0)
  }
  const nested = array([2, array([3])], [4])
  assert.deepEqual(visit(array([1, nested], [5])), [1, 2, 3, 4, 5])
  const cycle = array([6])
  g.put(cycle + 40, cycle)
  assert.deepEqual(visit(cycle), Array(9).fill(6))
})

test('A zero-sized NavigationPath value has metadata even without source bytes', t => {
  const g = fixture(t)
  const address = g.alloc(8), meta = g.frameworkType('EmptyRoute', 0, 0)
  assert.equal(g.sizeOf(meta), 0)
  registers(g, { 8: address })
  g.navPathInit()
  const original = g.ptr(address)
  registers(g, { 0: 0, 1: meta, 8: 0, 20: address })
  g.navPathAppend()
  const next = g.ptr(address)
  assert.notEqual(next, original)
  assert.deepEqual(g.property(original).items, [])
  assert.deepEqual(g.property(next).items.map(({ meta, size }) => [meta, size]), [[meta, 0]])
  g.navPathRemoveLast()
  assert.deepEqual(g.property(g.ptr(address)).items, g.property(next).items)
})

test('Glass identifiers honor signed, spare-bit and opaque values, including optional nil', t => {
  const g = fixture(t)
  const p = g.alloc(80)
  const integer = g.frameworkType('Int', 0, 8), boolean = g.frameworkType('Bool', 0, 1)
  const opaque = g.frameworkType('OpaqueID', 0, 24)
  g.put(p, -22n, 0)
  assert.equal(g.readHashableId(p, integer, true), '-22')
  g.put8(p + 8, 1)
  assert.equal(g.readHashableId(p, integer, true), null)
  g.put8(p, 2)
  assert.equal(g.readHashableId(p, boolean, true), null)
  const bytes = Uint8Array.from({ length: 24 }, (_, i) => 255 - i)
  g.write(p, bytes)
  assert.equal(g.readHashableId(p, opaque, false), Buffer.from(bytes).toString('hex'))
  g.put(p, ...g.pair('München'))
  assert.equal(g.readHashableId(p, 0, false), 'München')
})

test('Quick Look accepts indirect bindings, resolves item titles and resets the original binding', t => {
  const g = fixture(t)
  const id = g.alloc(8), value = g.alloc(8), binding = g.alloc(24)
  const file = 'file:///tmp/Original%20Name.PDF?x=1'
  g.states.set(id, { id, view: 0, type: g.frameworkType('URL', 0, 8), value })
  g.put(value, g.object('NSURL', file))
  g.put(binding, 0, id, 0)
  registers(g, { 0: binding, 1: 0, 2: 0, 8: 0, 20: 0 })
  g.quickLookPreviewOp('')
  const preview = g.page.elements[0]
  assert.equal(preview.text, 'Original Name.PDF')
  assert.equal(preview.system, 'doc.richtext')
  assert.ok(g.customControl(g.actions.get(preview.action), false))
  assert.equal(g.word(value), 0n)
  const controller = send(g, g.symbol('_OBJC_CLASS_$_QLPreviewController'), 'new')
  const dataSource = g.object('NSObject', { items: ['first', { url: 'second.mp3', title: 'Sound' }] })
  send(g, controller, 'setDataSource:', dataSource)
  send(g, controller, 'setCurrentPreviewItemIndex:', 99)
  send(g, controller, 'reloadData')
  assert.deepEqual(g.page.elements.at(-1), { kind: 'quicklook', text: 'Sound', value: 'second.mp3', system: 'waveform', action: 2 })
  send(g, controller, 'setCurrentPreviewItemIndex:', -1n)
  assert.equal(send(g, controller, 'currentPreviewItemIndex'), 0)
})

test('ScrollGeometry uses a fractional safe area, explicit zero widths, and a bottom anchor until scrolled', t => {
  const display = { width: 393.5, height: 852.75, top: 59.25, bottom: 34, left: 0.75, right: 1 }
  const g = fixture(t, { display })
  const geometry = (symbol, count) => {
    g.dispatch('_$s7SwiftUI' + symbol)
    return Array.from({ length: count }, (_, i) => g.double(i))
  }
  const size = () => geometry('13GeometryProxyV4sizeSo6CGSizeVvg', 2)
  const visible = () => geometry('14ScrollGeometryV11visibleRectSo6CGRectVvg', 4)
  assert.deepEqual(size(), [391.75, 759.5])
  g.building = { proposedWidth: 0 }
  g.page.anchor = 'bottom'
  g.scrollMetrics = { contentHeight: 1100.125 }
  assert.deepEqual(size(), [0, 759.5])
  assert.deepEqual(visible(), [0, 340.625, 0, 759.5])
  g.measuringWidth = 225.5
  assert.deepEqual(size(), [225.5, 759.5])
  Object.assign(g.scrollMetrics, { offsetX: -3.75, offsetY: 0, containerWidth: 13.75, insets: [1, 0.25, 2] })
  assert.deepEqual(visible(), [-3.75, 0, 13.75, 759.5])
  assert.deepEqual(geometry('14ScrollGeometryV13contentInsetsAA04EdgeF0Vvg', 4), [1, 0.25, 2, 0])
})

test('Memo replay detaches menu and label nodes, rebases nested actions and tracks appearance changes', t => {
  const g = fixture(t)
  const meta = g.frameworkType('Parent', 0, 16), value = g.alloc(16)
  const parent = { meta, value, body: 1234, type: { name: 'Parent' }, actionStart: 0 }
  g.activeView = 0
  g.views = [parent]
  const render = (...elements) => {
    const page = g.page = { type: 'Parent', elements }
    g.renderBody(parent, page)
    return page
  }
  let calls = 0
  g.call = () => {
    calls++
    g.noteDarkRead()
    const id = g.nextActionId()
    g.actions.set(id, { owner: g.activeView, action: 4321 })
    const nested = { kind: 'button', action: id, children: [{ kind: 'text', text: 'Child' }] }
    const label = g.element('button', {
      action: id, decrementAction: id, children: [nested], leading: [{ kind: 'button', action: id }],
      trailing: [{ kind: 'image', system: 'moon' }], menu: [{ kind: 'button', action: id }],
    })
    g.views.push({
      body: 5678, parent: g.activeView, type: { name: 'Child' }, label: g.property(label),
      menu: [{ kind: 'button', action: id }], environmentValues: new Map([[9, 10]]),
      rowActions: { menu: [nested], leading: [nested], trailing: [nested], leadingFullSwipe: false },
      proposedWidth: 0, columnWidth: 171.5, rowIdentity: 'row:42', listAction: 77,
    })
    g.page.anchor = 'bottom'
    return [0n]
  }
  const initial = render()
  initial.elements[0].children[0].children[0].text = 'Mutated'
  g.views[1].rowActions.menu[0].action = -1
  g.views[1].environmentValues.set(9, 99)
  g.activeView = 2
  const prefix = { kind: 'button', action: 1 }
  const second = render(prefix), button = second.elements[1], child = g.views.at(-1)
  assert.equal(second.elements[0], prefix)
  assert.equal(prefix.action, 1, 'only newly replayed nodes may be rebased')
  assert.equal(calls, 1)
  assert.equal(second.anchor, 'bottom')
  assert.equal(button.children[0].children[0].text, 'Child')
  assert.equal(child.label, button)
  assert.equal(child.parent, 2)
  assert.equal(child.environmentValues.get(9), 10)
  assert.equal(child.listAction, 77)
  assert.equal(child.rowIdentity, 'row:42')
  assert.equal(child.columnWidth, 171.5)
  assert.equal(child.proposedWidth, 0)
  assert.equal(child.rowActions.leadingFullSwipe, false)
  assert.deepEqual(['menu', 'leading', 'trailing'].map(key => child.rowActions[key][0].action), [2, 2, 2])
  assert.deepEqual([
    button.action, button.decrementAction, button.menu[0].action, child.menu[0].action,
    button.leading[0].action, button.children[0].action, g.actions.get(2).owner,
  ], [2, 2, 2, 2, 2, 2, 2])
  g.options.dark = true
  render()
  assert.equal(calls, 2)
  g.options.dark = false
  render()
  assert.equal(calls, 2)
  g.clearMemo()
  render()
  assert.equal(calls, 3)
})

test('Memo replay at the same index copies commands even when earlier actions shift their IDs', t => {
  const g = fixture(t)
  const view = { meta: g.frameworkType('Commands', 0, 8), value: g.alloc(8), body: 1234, actionStart: 0 }
  let calls = 0
  g.activeView = 1
  g.call = () => {
    calls++
    for (const owner of [1, 0]) {
      const action = g.nextActionId()
      g.actions.set(action, { owner, action: 100 + owner })
      g.element('button', { action })
    }
    return [0n]
  }
  function render() {
    const page = g.page = { type: 'Commands', elements: [] }
    g.renderBody(view, page)
    return page.elements.map(element => element.action)
  }
  assert.deepEqual(render(), [1, 2])
  const original = g.actions.get(1)
  original.action = 999
  assert.deepEqual(render(), [3, 4])
  assert.equal(g.actions.get(1), original)
  assert.deepEqual(g.actions.get(3), { owner: 1, action: 101 })
  assert.deepEqual(g.actions.get(4), { owner: 0, action: 100 })
  g.actions.get(3).owner = 99
  g.actions.get(4).action = 0
  assert.deepEqual(render(), [5, 6])
  assert.deepEqual(g.actions.get(5), { owner: 1, action: 101 })
  assert.deepEqual(g.actions.get(6), { owner: 0, action: 100 })
  assert.equal(calls, 1)
})

test('Observation invalidates the first current reader, including after the view list is replaced', t => {
  const g = fixture(t)
  const id = g.object('ObservationRegistrar', 0)
  g.views = Array.from({ length: 70 }, () => ({}))
  g.views[35].observed = new Set([id])
  g.views[69].observed = new Set([id])
  g.invalidateObservation(id)
  assert.equal(g.dirtyFrom, 35)
  g.views[35].observed.clear()
  g.invalidateObservation(id)
  assert.equal(g.dirtyFrom, 35, 'an earlier invalidation is still pending')
  g.dirty = false
  g.invalidateObservation(id)
  assert.equal(g.dirtyFrom, 69)
  g.dirty = false
  g.views = [{}, g.views[69]]
  g.invalidateObservation(id)
  assert.equal(g.dirtyFrom, 1)
  g.views[1].observed.clear()
  g.invalidateObservation(id)
  assert.equal(g.dirtyFrom, 0)
})

test('Pure body replay owns its nested elements and keeps zero widths distinct from missing widths', t => {
  const g = fixture(t)
  const body = { meta: g.frameworkType('Row', 0, 8), value: g.alloc(8), body: 1234, actionStart: 0 }
  g.activeView = 0
  let calls = 0
  g.call = () => {
    const text = String(++calls)
    g.element('group', { children: [{ kind: 'text', text }] })
    g.page.anchor = 'bottom'
    return [0n]
  }
  function render(expected) {
    const page = g.page = { type: 'Row', elements: [], title: String(calls) }
    const title = page.title
    g.renderBody(body, page)
    assert.equal(page.title, title)
    assert.equal(page.anchor, 'bottom')
    assert.equal(page.elements[0].children[0].text, String(expected))
    page.elements[0].children[0].text = 'mutated'
  }
  render(1)
  Object.assign(body, { column: '', leading: false, navigationDepth: 0, route: 0 })
  render(1)
  body.columnWidth = 0
  render(2)
  body.proposedWidth = 0
  render(3)
  body.navigationKey = 'route'
  render(4)
  body.navigationDepth = 1
  render(5)
  body.route = 2
  render(6)
  g.environment.set(10, 0).set(20, false)
  render(7)
  g.environment.set(20, 0)
  render(8)
  g.environment.delete(10)
  g.environment.set(10, 0)
  render(9)
  g.environment.clear()
  render(6)
  assert.equal(calls, 9)
})

test('Each inherited view attribute distinguishes a cached body from the plain context', t => {
  const g = fixture(t)
  const view = { meta: g.frameworkType('Row', 0, 8), value: g.alloc(8), body: 1234, actionStart: 0 }
  g.activeView = 0
  let calls = 0
  g.call = () => {
    g.element('text', { text: String(++calls) })
    return [0n]
  }
  function render() {
    const page = g.page = { type: 'Row', elements: [] }
    g.renderBody(view, page)
    return page.elements[0].text
  }
  const plain = render()
  const attributes = {
    column: 'detail', columnWidth: 0, proposedWidth: 0, leading: 'Title', placement: 'header',
    navigationDepth: 1, route: 42, navigationKey: 'key', glassContainer: true, glassGroupId: 7,
    glassProps: { glassStyle: 'regular' }, buttonGlassStyle: { style: 'glass' },
  }
  for (const [field, value] of Object.entries(attributes)) {
    view[field] = value
    const changed = render()
    assert.notEqual(changed, plain, field)
    assert.equal(render(), changed, field)
    delete view[field]
    assert.equal(render(), plain, field)
  }
  assert.equal(calls, 1 + Object.keys(attributes).length)
})

test('Memo eviction keeps the pure body limit and the per-key tracked history independent', t => {
  const g = fixture(t)
  const body = { meta: g.frameworkType('History', 0, 8), value: g.alloc(8), body: 1234, actionStart: 0 }
  let calls = 0
  g.call = () => {
    if (body.route === 999) g.noteNewState()
    g.element('text', { text: String(++calls) })
    return [0n]
  }
  function render(route, index = 0) {
    g.activeView = index
    body.route = route
    const page = g.page = { type: 'History', elements: [] }
    g.renderBody(body, page)
    return Number(page.elements[0].text)
  }
  for (let i = 0; i < 8; i++) assert.equal(render(999, i), i + 1)
  assert.equal(render(999, 0), 1)
  assert.equal(render(999, 8), 9)
  assert.equal(render(999, 1), 2)
  assert.equal(render(999, 0), 10)
  for (let i = 0; i < 512; i++) assert.equal(render(i), 11 + i)
  assert.equal(render(0), 11)
  assert.equal(render(512), 523)
  assert.equal(render(0), 524)
  assert.equal(render(999, 8), 9)
})

test('A body sees in-place changes to screen metrics and settings while unchanged siblings can replay', t => {
  const g = fixture(t, { display: { width: 393, height: 852 }, scale: 2, locale: 'en' })
  const body = { meta: g.frameworkType('Metrics', 0, 8), value: g.alloc(8), body: 1234, actionStart: 0 }
  g.activeView = 0
  let calls = 0
  g.call = () => {
    g.element('text', { text: String(++calls) })
    return [0n]
  }
  const render = expected => {
    const page = g.page = { type: 'Metrics', elements: [] }
    g.renderBody(body, page)
    assert.equal(page.elements[0].text, String(expected))
  }
  render(1)
  render(1)
  g.options.display.width = 393.5
  render(2)
  g.options.display = { ...g.options.display }
  render(2)
  g.options.display.scale = 3
  render(3)
  g.options.scale = 1
  render(3)
  delete g.options.display.scale
  render(4)
  g.options.locale = 'fr'
  render(5)
  g.options.reduceMotion = true
  render(6)
  g.options.reduceMotion = false
  render(5)
  g.environment.set(40, 0)
  render(7)
  g.environment.set(40, 2)
  render(8)
  g.environment.clear()
  render(5)
  g._scrollGen++
  render(9)
  assert.equal(calls, 9)
})

test('A nested body propagates reads on both evaluation and replay and unwinds after a throw', t => {
  const g = fixture(t)
  const view = (name, body) => ({
    meta: g.frameworkType(name, 0, 8), value: g.alloc(8), type: { name }, body, actionStart: 0,
  })
  const outer = view('Outer', 0x1234), inner = view('Inner', 0x4321)
  g.views = [outer, inner]
  g.activeView = 0
  const slot = g.alloc(8)
  const calls = []
  let fail = false
  g.call = fn => {
    if (fn === inner.body) {
      calls.push('inner')
      g.noteStateRead(slot)
      g.noteDarkRead()
      if (fail) throw new Error('inner failed')
      g.element('text', { text: g.options.dark ? 'dark' : 'light' })
    } else {
      calls.push('outer')
      g.renderBody(inner, g.page)
      g.notePrefRead('outer')
    }
    return [0n]
  }
  const render = (...expected) => {
    const page = g.page = { type: 'Body', elements: [] }
    g.renderBody(outer, page)
    assert.deepEqual(calls.splice(0), expected)
    assert.deepEqual(page.elements.map(el => el.text), [g.options.dark ? 'dark' : 'light'])
  }
  render('outer', 'inner')
  render()
  g.notePrefMutation('outer')
  render('outer')
  g.noteStateMutation(slot)
  render('outer', 'inner')
  g.notePrefMutation('outer')
  render('outer')
  g.options.dark = true
  render('outer', 'inner')
  g.noteStateMutation(slot)
  fail = true
  assert.throws(() => render(), /inner failed/)
  assert.deepEqual(calls.splice(0), ['outer', 'inner'])
  fail = false
  render('outer', 'inner')
  render()
})

test('EventKit snapshots calendar filters and keeps inclusive boundaries and failed saves distinct', t => {
  const g = fixture(t)
  const store = send(g, g.symbol('_OBJC_CLASS_$_EKEventStore'), 'new')
  const calendar = send(g, g.symbol('_OBJC_CLASS_$_EKCalendar'), 'new')
  const eventClass = g.symbol('_OBJC_CLASS_$_EKEvent')
  const err = g.alloc(8)
  const add = (start, end, cal) => {
    const event = send(g, eventClass, 'eventWithEventStore:', store)
    send(g, event, 'setStartDate:', g.object('NSDate', start))
    if (end !== null) send(g, event, 'setEndDate:', g.object('NSDate', end))
    if (cal) send(g, event, 'setCalendar:', cal)
    assert.equal(send(g, store, 'saveEvent:span:commit:error:', event, 0, 1, err), 1)
    assert.equal(g.word(err), 0n)
    return event
  }
  const first = add(-10.25, 0, calendar), second = add(12.75, null, calendar)
  add(8, null)
  add(13, null, calendar)
  const filter = [calendar]
  const pred = send(g, store, 'predicateForEventsWithStartDate:endDate:calendars:',
    g.object('NSDate', 0), g.object('NSDate', 12.75), g.object('NSArray', filter))
  filter.length = 0
  assert.deepEqual(g.property(send(g, store, 'eventsMatchingPredicate:', pred)), [first, second])
  assert.equal(send(g, store, 'saveEvent:span:error:', calendar, 0, err), 0)
  assert.deepEqual(g.property(g.ptr(err)), { domain: 'EKErrorDomain', code: 1, localizedDescription: 'Invalid event' })
  assert.equal(send(g, store, 'removeEvent:span:commit:error:', first, 0, 1, err), 1)
  assert.equal(g.word(err), 0n)
  assert.deepEqual(g.property(send(g, store, 'eventsMatchingPredicate:', pred)), [second])
})

async function limitedBody(t, options, initial) {
  // mov w9, #count / subs w9, w9, #1 / b.ne -4 / ret
  // Both loops are finite even if the instruction guard regresses.
  const binary = arm64Fixture(words => words(0x200, initial, 0x71000529, 0x54ffffe1, 0xd65f03c0))
  const g = new Views(await loadUnicorn(MUnicorn), binary, { oil, ...options })
  t.after(() => g.close())
  const meta = g.frameworkType('LimitedBody', 0, 8)
  const view = { meta, value: g.alloc(8), body: g.image.entry, actionStart: 0 }
  const page = g.page = { type: 'LimitedBody', elements: [] }
  g.activeView = 0
  g.begin()
  const limit = g.limit - g.instructions
  assert.throws(() => g.renderBody(view, page), /ARM64 execution budget reached/)
  assert.equal(g.exhausted, true)
  assert.equal(g.depth, 0)
  g.begin()
  assert.equal(g.exhausted, false)
  view.body += 12
  assert.ok(g.renderBody(view, page))
  assert.equal(g.renderBody(view, page), 0)
  return limit
}

test('A runaway ARM64 body is cancelled at the caller budget and the next render can recover', async t => {
  assert.equal(await limitedBody(t, { budget: 2048 }, 0x52900009), 2048) // 32,768 iterations
})

test('The default SwiftUI budget also cancels a runaway ARM64 body', async t => {
  const limit = await limitedBody(t, {}, 0x52a02009) // 16,777,216 iterations
  assert.ok(limit > 0 && limit <= 30_000_000)
})
