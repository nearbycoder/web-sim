// Wave 8 SwiftUI improvements: phase-based AsyncImage, RTL split views and
// controls, Grid spans/alignment, ViewThatFits, count badge pills, search
// clear/cancel, redacted skeletons, aligned attachments and grouped dialogs.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { byId, metrics } from '../runtime/devices.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc = await MUnicorn()
const oil = await loadOil(await readFile('public/ios.wasm'))
const phone = metrics(byId.get('iphone-18-pro'))
const pad = metrics(byId.get('ipad-pro-13-m5'))

const { outputFiles } = buildSync({
  stdin: {
    contents: `
      export { Paint } from './web/paint'
      export { iosScene } from './web/ios-scene'
      export { IOSGestures } from './web/ios-gestures'
      export { asyncPictures } from './web/ios-async-image'
      export { resetAnimationState } from './web/ios-draw'
    `,
    resolveDir: process.cwd(),
  },
  bundle: true, format: 'iife', globalName: 'ui', write: false,
})

let now = 1000
function loadUI() {
  const realm = {
    performance: { now: () => now },
    Blob, ArrayBuffer, Uint8Array, setTimeout, clearTimeout, window: { setTimeout, clearTimeout },
    Path2D: class { constructor(path) { this.path = path } },
    Image: class { naturalWidth = 96; naturalHeight = 48; complete = true; constructor() {} },
    document: { fonts: { addEventListener() {} } },
  }
  runInNewContext(outputFiles[0].text, realm)
  return realm.ui
}
const { Paint, iosScene, IOSGestures, asyncPictures, resetAnimationState } = loadUI()

function render(scene, args = {}, display = phone) {
  const out = { boxes: [], texts: [], marks: [], arcs: [], pictures: [], clips: [], hits: [], rows: new Map(), glasses: [], events: [], direction: undefined }
  let state = { x: 0, y: 0, k: 1, font: '10px sans-serif', textAlign: 'left', fillStyle: '#000', strokeStyle: '#000', globalAlpha: 1 }
  const stack = []
  const own = {
    canvas: {},
    save() { stack.push({ ...state }) }, restore() { if (stack.length) state = stack.pop() },
    translate(x, y) { state.x += x * state.k; state.y += y * state.k }, scale(k) { state.k *= k },
    measureText: s => ({ width: [...String(s)].length * (Number(state.font.match(/([\d.]+)px/)?.[1]) || 14) * 0.55 }),
    fillText(text, x, y) {
      const t = { text, x, y, align: state.textAlign, alpha: state.globalAlpha, color: state.fillStyle, font: state.font }
      out.texts.push(t); out.events.push({ kind: 'text', ...t })
    },
    beginPath() {}, rect() {}, roundRect() {}, clip() {}, arc(x, y, r, a, b) { out.arcs.push({ x, y, r, a, b, color: state.strokeStyle }) },
    stroke(p) { if (p?.path) out.marks.push({ d: p.path, x: state.x, y: state.y, size: state.k * 24, color: state.strokeStyle }) },
    fill(p) { if (p?.path) out.marks.push({ d: p.path, x: state.x, y: state.y, size: state.k * 24, color: state.fillStyle }) },
    drawImage(image, x, y, w, h) { out.pictures.push({ image, x, y, w, h }) },
    createLinearGradient: () => ({ addColorStop() {} }),
    fillRect(x, y, w, h) {
      const b = { x, y, w, h, color: state.fillStyle, alpha: state.globalAlpha }
      out.boxes.push(b); out.events.push({ kind: 'fill', ...b })
    },
  }
  const ctx = new Proxy({}, {
    get: (_, key) => key in own ? own[key] : key in state ? state[key] : () => {},
    set: (_, key, value) => { state[key] = value; return true },
  })
  const paint = new Paint({ getContext: () => ctx }, display)
  const box = paint.box.bind(paint)
  paint.box = (x, y, w, h, r, color, stroke) => {
    out.boxes.push({ x, y, w, h, r, color: typeof color === 'string' ? color : '', stroke: typeof stroke === 'string' ? stroke : '', alpha: state.globalAlpha })
    out.events.push({ kind: 'box', x, y, w, h, color: typeof color === 'string' ? color : '' })
    box(x, y, w, h, r, color, stroke)
  }
  if (typeof paint.glass === 'function') {
    const glass = paint.glass.bind(paint)
    paint.glass = (x, y, w, h, r, dark, elevation, opts) => {
      out.glasses.push({ x, y, w, h, r, dark, elevation })
      out.events.push({ kind: 'glass', x, y, w, h })
      glass(x, y, w, h, r, dark, elevation, opts)
    }
  }
  iosScene({
    paint, scene: { colors: [], ...scene }, images: {}, asyncImage: args.asyncImage, scroll: 0, dark: false,
    repaint() {}, activate() {}, direction: rtl => { out.direction = rtl }, row: node => out.rows.set(paint.controls.at(-1), node),
    ...args,
  })
  assert.equal(stack.length, 0, 'balanced canvas state')
  out.controls = paint.controls
  out.hits = paint.controls.map(({ label, x, y, width, height }) => ({ label, x, y, width, height }))
  return out
}

function fixture(t, options = {}) {
  const g = new Views(uc, arm64Fixture(words => words(0x200, 0xd65f03c0)), { oil, ...options })
  t.after(() => g.close())
  g.page = { type: 'Body', elements: [] }
  return g
}

const page = (...elements) => ({ tree: [{ type: 'Demo', elements }], colors: [] })

function makeText(g, text) {
  const [w0, w1] = g.pair(text)
  const [r0] = g.call(g.symbol('_$s7SwiftUI4TextV_9tableName6bundle7commentAcA18LocalizedStringKeyV_SSSgSo8NSBundleCSgs06StaticI0VSgtcfC'), { 0: w0, 1: w1, 2: 0, 3: 0, 21: 0 })
  return Number(r0)
}
function makeState(g, typeName, size, view = 0) {
  const id = g.alloc(8), storage = g.alloc(Math.max(16, size))
  const type = g.frameworkType(typeName, 0, size)
  g.states.set(id, { id, view, type, value: storage })
  return { id, storage, type }
}
function makeBindingStruct(g, state, size) {
  const ptr = g.alloc(16 + Math.max(8, size))
  g.put(ptr, 0, state.id)
  g.copy(ptr + 16, state.storage, size)
  return ptr
}

// 1. AsyncImage phase overloads and transaction-driven fade-in.
test('AsyncImage evaluates empty/success/failure phase builders and records animated transactions', t => {
  const g = fixture(t)
  const asyncSym = g.symbol('_$s7SwiftUI10AsyncImageV3url5scale11transaction7contentACyxG10Foundation3URLVSg_12CoreGraphics7CGFloatVAA11TransactionVyxGAA0D5PhaseOcXEtcfC')
  const url = g.alloc(16)
  g.put(url, g.object('NSURL', 'https://img.test/phase.png'))
  const out = g.alloc(32), tx = g.alloc(8)
  const seen = []
  const origCall = g.call.bind(g)
  g.call = (fn, regs) => {
    if (fn === 0x7100) {
      const phase = Number(g.word(Number(regs[0] || 0)))
      const tag = g.byte(Number(regs[0] || 0) + 40)
      seen.push([phase, tag])
      const label = phase === 1 ? 'Loaded' : phase === 2 ? 'Failed' : 'Waiting'
      g.element('text', { text: `${label}:${tag}` })
      return [0n]
    }
    return origCall(fn, regs)
  }
  g.double(0, 2)
  g.put(tx, 1)
  origCall(asyncSym, { 0: url, 1: tx, 2: 0x7100, 3: 0, 8: out, 21: 0 })
  const node = g.page.elements.at(-1)
  assert.equal(node.kind, 'asyncimage')
  assert.equal(node.scale, 2)
  assert.equal(node.hasPhases, true)
  assert.equal(node.fadeIn, true)
  assert.deepEqual(seen, [[0, 0], [1, 1], [2, 2]])
  assert.deepEqual(node.phaseEmpty.map(e => e.text), ['Waiting:0'])
  assert.deepEqual(node.phaseSuccess.map(e => e.text), ['Loaded:1'])
  assert.deepEqual(node.phaseFailure.map(e => e.text), ['Failed:2'])

  // A zero transaction still captures all phases but does not fade.
  seen.length = 0
  g.put(tx, 0)
  origCall(asyncSym, { 0: url, 1: tx, 2: 0x7100, 3: 0, 8: out, 21: 0 })
  const plain = g.page.elements.at(-1)
  assert.equal(plain.hasPhases, true)
  assert.equal(plain.fadeIn, undefined)
  assert.deepEqual(seen, [[0, 0], [1, 1], [2, 2]])
})

test('AsyncImage phase content paints progressively and fades in over the transaction duration', () => {
  resetAnimationState()
  const node = {
    kind: 'asyncimage', url: 'https://img.test/fade.png', width: 200, height: 160, hasPhases: true, fadeIn: true,
    phaseEmpty: [{ kind: 'text', text: 'Loading phase' }],
    phaseSuccess: [{ kind: 'text', text: 'Photo ready' }],
    phaseFailure: [{ kind: 'text', text: 'No photo' }],
  }
  const scene = page(node)
  const loading = render(scene, { asyncImage: () => ({ state: 'loading' }) })
  assert.ok(loading.texts.some(t => t.text === 'Loading phase'))
  assert.ok(!loading.texts.some(t => t.text === 'Photo ready'))

  now = 1000
  const started = render(scene, { asyncImage: () => ({ state: 'ready', image: { naturalWidth: 10, naturalHeight: 10 } }) })
  const first = started.texts.find(t => t.text === 'Photo ready')
  assert.ok(first, 'success phase content is painted')
  assert.ok(first.alpha < 0.05, `fade starts transparent, got ${first.alpha}`)

  now = 1055
  const mid = render(scene, { asyncImage: () => ({ state: 'ready', image: { naturalWidth: 10, naturalHeight: 10 } }) })
  const middle = mid.texts.find(t => t.text === 'Photo ready')
  assert.ok(middle.alpha > 0.2 && middle.alpha < 0.9, `fade is in progress, got ${middle.alpha}`)

  now = 1230
  const done = render(scene, { asyncImage: () => ({ state: 'ready', image: { naturalWidth: 10, naturalHeight: 10 } }) })
  assert.ok(done.texts.find(t => t.text === 'Photo ready').alpha > 0.99)

  const failed = render(scene, { asyncImage: () => ({ state: 'failed' }) })
  assert.ok(failed.texts.some(t => t.text === 'No photo'))
  assert.ok(!failed.texts.some(t => t.text === 'Photo ready'))
})

// 2. Right-to-left NavigationSplitView column mirroring.
test('NavigationSplitView mirrors all three columns and hit targets in right-to-left scenes', () => {
  const columns = [
    ['sidebar', 'Sidebar', 'SideItem', 1],
    ['detail', 'Detail', 'DetailItem', 2],
    ['supplementary', 'Extra', 'ExtraItem', 3],
  ]
  const pages = columns.map(([column, title, item, action], i) => ({
    type: `Page${i}`, column, columnWidth: [220, 300, 240][i], collection: 'list',
    elements: [{ kind: 'title', text: title }, { kind: 'link', text: item, action }],
  }))
  const base = { tree: [{ type: 'Root', elements: [] }, ...pages] }
  const ltr = render({ ...base, layoutDirection: 'leftToRight' }, {}, pad)
  const rtl = render({ ...base, layoutDirection: 'rightToLeft' }, {}, pad)
  assert.equal(ltr.direction, false)
  assert.equal(rtl.direction, true)
  const at = (view, label) => {
    const hit = view.hits.find(h => h.label === label)
    assert.ok(hit, `missing ${label}`)
    return hit
  }
  const ls = at(ltr, 'SideItem'), ld = at(ltr, 'DetailItem'), le = at(ltr, 'ExtraItem')
  const rs = at(rtl, 'SideItem'), rd = at(rtl, 'DetailItem'), re = at(rtl, 'ExtraItem')
  assert.ok(ls.x < ld.x && ld.x < le.x)
  assert.ok(re.x < rd.x && rd.x < rs.x, 'supplementary left, detail center, sidebar right')
  assert.ok(rs.x + rs.width > pad.width - pad.right - 5, 'sidebar sits against the right edge')
  assert.ok(re.x < 240, 'supplementary panel sits against the left edge')
  assert.ok(rs.y === ls.y && rd.y === ld.y && re.y === le.y)
})

// 3. RTL steppers and directional SF symbols.
test('RTL steppers keep minus before plus and standalone directional symbols flip', () => {
  const stepper = { kind: 'stepper', text: 'Count', value: 3, action: 6, decrementAction: 7 }
  const left = render({ ...page(stepper), layoutDirection: 'leftToRight' })
  const right = render({ ...page(stepper), layoutDirection: 'rightToLeft' })
  const labels = view => view.hits.map(h => h.label)
  assert.ok(labels(left).includes('Count −') && labels(left).includes('Count +'))
  const lminus = left.hits.find(h => h.label === 'Count −'), lplus = left.hits.find(h => h.label === 'Count +')
  const rminus = right.hits.find(h => h.label === 'Count −'), rplus = right.hits.find(h => h.label === 'Count +')
  assert.ok(lminus.x < lplus.x, 'LTR minus is to the left of plus')
  assert.ok(rminus.x < rplus.x, 'RTL keeps minus before plus in reading order')
  assert.ok(lminus.x > phone.width / 2, 'LTR stepper sits at the trailing right edge')
  assert.ok(rplus.x < phone.width / 2, 'RTL stepper moves to the leading left edge')

  for (const [source, mirror] of [['chevron.left', 'chevron.right'], ['arrow.up.left', 'arrow.up.right'], ['arrow.left', 'arrow.right']]) {
    const ltr = render({ ...page({ kind: 'image', system: source }), layoutDirection: 'leftToRight' })
    const rtl = render({ ...page({ kind: 'image', system: source }), layoutDirection: 'rightToLeft' })
    const mirrored = render({ ...page({ kind: 'image', system: mirror }), layoutDirection: 'leftToRight' })
    assert.ok(ltr.marks.length > 0 && rtl.marks.length > 0)
    assert.equal(rtl.marks[0].d, mirrored.marks[0].d, `${source} flips to ${mirror}`)
    const lsize = ltr.marks[0].size
    assert.ok(Math.abs((phone.width - ltr.marks[0].x - lsize) - rtl.marks[0].x) < 0.01, `${source} mirrors its origin`)
  }
})

// 4. Grid spans and per-column alignment.
test('Grid captures GridRow cells with spans and column alignment, then lays them out', t => {
  const g = fixture(t)
  const gridSym = g.symbol('_$s7SwiftUI4GridV9alignment17horizontalSpacing08verticalE07contentACyxGAA9AlignmentV_12CoreGraphics7CGFloatVSgALxyXEtcfC')
  const rowSym = g.symbol('_$s7SwiftUI7GridRowV9alignment7contentACyxGAA17VerticalAlignmentVSg_xyXEtcfC')
  const spanSym = g.symbol('_$s7SwiftUI4ViewPAAE15gridCellColumnsyQrSiF')
  const alignSym = g.symbol('_$s7SwiftUI4ViewPAAE19gridColumnAlignmentyQrAA0eF0OF')
  const out = g.alloc(32), selfBuf = g.alloc(16), scratch = g.alloc(32)
  const origCall = g.call.bind(g)

  const cell = (label, action) => g.element('button', { text: label, action })
  const apply = (ref, sym, value) => {
    g.put(selfBuf, ref)
    origCall(sym, { 0: value, 8: scratch, 20: selfBuf, 21: 0 })
  }
  g.call = (fn, regs) => {
    if (fn === 0x7400) {
      origCall(rowSym, { 0: 0, 1: 0x7401, 2: 0, 3: 0, 8: g.alloc(32), 21: 0 })
      origCall(rowSym, { 0: 0, 1: 0x7402, 2: 0, 3: 0, 8: g.alloc(32), 21: 0 })
      return [0n]
    }
    if (fn === 0x7401) {
      const name = cell('Name', 11)
      apply(name, spanSym, 2)
      apply(name, alignSym, 1)
      const price = cell('Price', 12)
      apply(price, alignSym, 2)
      return [0n]
    }
    if (fn === 0x7402) {
      cell('Widget', 13); cell('2', 14); cell('$4', 15)
      return [0n]
    }
    return origCall(fn, regs)
  }
  g.double(0, 16)
  g.double(1, 12)
  origCall(gridSym, { 0: 1, 1: 1, 2: f64Bits(16), 3: 0, 4: f64Bits(12), 5: 0, 6: 0x7400, 7: 0, 8: out, 21: 0 })
  const grid = g.page.elements.at(-1)
  assert.equal(grid.kind, 'container')
  assert.equal(grid.layout, 'grid')
  assert.equal(grid.table, true)
  assert.equal(grid.children.length, 2)
  assert.equal(grid.children[0].layout, 'gridrow')
  assert.deepEqual(grid.children[0].children.map(c => [c.text, c.cellColumns, c.columnAlignment]), [
    ['Name', 2, 'leading'], ['Price', undefined, 'trailing'],
  ])
  assert.deepEqual(grid.children[1].children.map(c => c.text), ['Widget', '2', '$4'])

  const view = render(page(grid))
  const hit = label => {
    const h = view.hits.find(x => x.label === label)
    assert.ok(h, `missing cell ${label}`)
    return h
  }
  const name = hit('Name'), price = hit('Price'), widget = hit('Widget'), two = hit('2'), four = hit('$4')
  assert.ok(Math.abs(name.x - widget.x) < 0.01, 'leading-aligned column places cells at the column start')
  assert.ok(Math.abs((price.x + price.width) - (four.x + four.width)) < 0.01, 'right-aligned column aligns to the right edge')
  assert.ok(price.x > two.x && four.x > two.x + 30, 'trailing alignment inherits across rows')
  assert.ok(name.x < price.x && widget.x < two.x && two.x < four.x)
  assert.ok(four.y > name.y + 20, 'second row sits below the first row')
})

// 5. ViewThatFits.
test('ViewThatFits captures axes and picks the first candidate that fits', t => {
  const g = fixture(t)
  const fitsIn = g.symbol('_$s7SwiftUI12ViewThatFitsV2in7contentACyxGAA4AxisO3SetV_xyXEtcfC')
  const fitsPlain = g.symbol('_$s7SwiftUI12ViewThatFitsV7contentACyxGxyXE_tcfC')
  const out = g.alloc(32)
  const origCall = g.call.bind(g)
  const wide = 'A wide candidate that exceeds a phone width but fits on a tablet page'
  let calls = 0
  g.call = (fn, regs) => {
    if (fn === 0x7500) { g.element('button', { text: wide, action: 21 }); g.element('button', { text: 'Short', action: 22 }); return [0n] }
    if (fn === 0x7501) { g.element('button', { text: 'Default Wide', action: 23 }); g.element('button', { text: 'Default Short', action: 24 }); return [0n] }
    return origCall(fn, regs)
  }
  origCall(fitsIn, { 0: 1, 1: 0x7500, 2: 0, 8: out, 21: 0 })
  const horizontal = g.page.elements.at(-1)
  assert.equal(horizontal.layout, 'fits')
  assert.equal(horizontal.axes, 1)
  assert.equal(horizontal.children.length, 2)

  g.page = { type: 'Body', elements: [] }
  origCall(fitsPlain, { 0: 0x7501, 1: 0, 8: out, 21: 0 })
  const both = g.page.elements.at(-1)
  assert.equal(both.layout, 'fits')
  assert.equal(both.axes, 3, 'init(content:) uses both axes without reading the closure pointer')
  assert.equal(both.children.length, 2)

  const narrow = render(page(horizontal), {}, phone)
  assert.ok(narrow.hits.some(h => h.label === 'Short'))
  assert.ok(!narrow.hits.some(h => h.label === wide))
  const large = render(page(horizontal), {}, pad)
  assert.ok(large.hits.some(h => h.label === wide))
  assert.ok(!large.hits.some(h => h.label === 'Short'))
})

// 6. Red count badge pills.
test('count badges render as red rounded pills with white text in lists and form rows', t => {
  const listScene = {
    canGoBack: true,
    tree: [{
      type: 'Inbox', collection: 'list',
      elements: [
        { kind: 'title', text: 'Inbox' },
        { kind: 'button', action: 31, badge: 5, children: [{ kind: 'text', text: 'Unread' }] },
        { kind: 'button', action: 32, badge: '0', children: [{ kind: 'text', text: 'Zero' }] },
      ],
    }],
  }
  const list = render(listScene)
  const pill = list.boxes.find(b => b.color === '#ff3b30')
  assert.ok(pill, 'red badge pill box painted')
  assert.ok(pill.h - pill.w < 1, 'pill has vertical padding beyond its height')
  assert.ok(pill.r >= pill.h / 2 - 0.01, 'pill uses a capsule radius')
  const number = list.texts.find(t => t.text === '5')
  assert.ok(number && number.color === '#ffffff', 'badge count uses white text')
  assert.ok(number.x >= pill.x && number.x <= pill.x + pill.w)
  assert.ok(Math.abs(number.y - (pill.y + pill.h / 2)) < 2)
  assert.ok(!list.texts.some(t => t.text === '0'), 'zero count hides the badge')

  const formScene = {
    tree: [
      { type: 'Root', elements: [] },
      { type: 'Settings', sheet: 1, elements: [{ kind: 'button', action: 40, badge: '2', children: [{ kind: 'text', text: 'Warnings' }] }] },
    ],
  }
  const form = render(formScene)
  const formPill = form.boxes.find(b => b.color === '#ff3b30')
  assert.ok(formPill, 'form row badge uses the same red pill')
  const two = form.texts.find(t => t.text === '2')
  assert.ok(two && two.color === '#ffffff')
})

// 7. Search field clear and cancel actions.
test('searchable registers distinct clear/cancel commands that write an empty string binding', t => {
  const g = fixture(t)
  const sym = g.symbol('_$s7SwiftUI4ViewPAAE10searchable4text9placement6promptQrAA7BindingVySSG_AA20SearchFieldPlacementVAA18LocalizedStringKeyVtF')
  const binding = g.alloc(16), value = g.alloc(16), out = g.alloc(32)
  g.put(value, ...g.pair('seed'))
  g.states.set(binding, { type: g.frameworkType('SS'), value, view: 0 })
  const before = g.actions.size
  g.call(sym, { 1: binding, 5: 0, 8: out, 20: 0, 21: 0 })
  const search = g.page.elements.findLast(e => e.kind === 'search')
  assert.ok(search, 'search field element emitted')
  assert.ok(search.clearAction && search.cancelAction, 'clear and cancel commands registered')
  assert.notEqual(search.clearAction, search.cancelAction)
  assert.notEqual(search.action, search.clearAction)
  assert.notEqual(search.action, search.cancelAction)
  assert.equal(g.actions.size, before + 3, 'input command plus clear and cancel commands')
  g.input(search.action, 'query')
  assert.equal(g.strAt(value), 'query')

  g.put(value, ...g.pair('again'))
  g.call(sym, { 1: binding, 5: 0, 8: out, 20: 0, 21: 0 })
  const clearSearch = g.page.elements.findLast(e => e.kind === 'search')
  g.activate(clearSearch.clearAction)
  assert.equal(g.strAt(value), '')

  g.put(value, ...g.pair('second'))
  g.call(sym, { 1: binding, 5: 0, 8: out, 20: 0, 21: 0 })
  const cancelSearch = g.page.elements.findLast(e => e.kind === 'search')
  g.activate(cancelSearch.cancelAction)
  assert.equal(g.strAt(value), '')
})

test('search fields paint clear and cancel targets disjoint from the text hit area', () => {
  const action = 50, clearAction = 501, cancelAction = 502
  const node = { kind: 'search', text: 'Search', value: 'hello', action, clearAction, cancelAction }
  const view = render({ ...page(node), layoutDirection: 'leftToRight' }, { focused: action, query: 'hello' })
  const clear = view.hits.find(h => h.label === 'Clear text')
  const cancel = view.hits.find(h => h.label === 'Cancel')
  const field = view.hits.find(h => h.label === 'Search')
  assert.ok(clear && cancel && field, 'clear, cancel and field targets exist')
  assert.ok(field.x + field.width <= clear.x + 0.1, 'field hit area stops before the clear button')
  assert.ok(clear.x >= field.x && clear.x + clear.width <= cancel.x + 0.1, 'clear and cancel hit areas are disjoint')
  assert.ok(cancel.x + cancel.width <= phone.width + 0.1, 'cancel stays within the screen')
  const activated = []
  const live = render({ ...page(node) }, { focused: action, query: 'hello', activate: id => activated.push(id) })
  live.controls.find(h => h.label === 'Clear text').perform()
  live.controls.find(h => h.label === 'Cancel').perform()
  assert.deepEqual(activated, [clearAction, cancelAction])
  assert.ok(!live.hits.some(h => h.label === 'Cancel') || view.hits.some(h => h.label === 'Cancel'))
})

// 8. Redacted text, icons and bitmap images.
test('redacted text, symbols and thumbnails paint skeleton boxes without leaking content', () => {
  const scene = {
    tree: [{
      type: 'Privacy',
      elements: [
        { kind: 'text', text: 'Top Secret Balance', redacted: true },
        { kind: 'text', text: 'Public Caption' },
        { kind: 'image', system: 'star.fill', redacted: true },
        { kind: 'image', system: 'star.fill' },
        { kind: 'asyncimage', url: 'https://img.test/secret.png', width: 80, height: 80, redacted: true },
      ],
    }],
  }
  const view = render(scene)
  assert.ok(!view.texts.some(t => t.text.includes('Top Secret')), 'redacted text is not drawn')
  assert.ok(view.texts.some(t => t.text === 'Public Caption'), 'unredacted text remains')
  assert.ok(view.boxes.filter(b => b.color === 'rgba(142,142,147,0.28)').length >= 3, 'skeleton boxes replace redacted content')
  assert.ok(view.marks.length >= 1, 'unredacted star symbol still paints')
  const image = { kind: 'image', thumbnail: 'data:image/png;base64,aA==', width: 60, height: 60 }
  const sheet = render({
    tree: [
      { type: 'Root', elements: [] },
      { type: 'Form', sheet: 1, elements: [{ ...image, redacted: true }, image] },
    ],
  })
  assert.equal(sheet.pictures.length, 1, 'only the unredacted thumbnail draws a picture')
  assert.ok(sheet.boxes.some(b => b.color === 'rgba(142,142,147,0.28)'), 'redacted thumbnail uses a skeleton box')
})

// 9. Overlay and background attachment alignment and paint order.
test('overlay and background builders capture nine-point alignment and paint on the right side of content', t => {
  const g = fixture(t)
  const overlaySym = g.symbol('_$s7SwiftUI4ViewPAAE7overlay9alignment7contentQrAA9AlignmentV_qd__yXEtAaBRd__lF')
  const bgSym = g.symbol('_$s7SwiftUI4ViewPAAE10background9alignment7contentQrAA9AlignmentV_qd__yXEtAaBRd__lF')
  const base = g.element('button', { action: 1, text: 'Card', width: 260, height: 140, background: '#e5e5ea' })
  const selfBuf = g.alloc(16), out = g.alloc(32)
  const origCall = g.call.bind(g)
  g.call = (fn, regs) => {
    if (fn === 0x7601) { g.element('text', { text: 'Overlay Top Leading' }); return [0n] }
    if (fn === 0x7602) { g.element('text', { text: 'Background Bottom Trailing' }); return [0n] }
    return origCall(fn, regs)
  }
  g.put(selfBuf, base)
  origCall(overlaySym, { 0: 1, 1: 1, 2: 0x7601, 3: 0, 8: out, 20: selfBuf, 21: 0 })
  origCall(bgSym, { 0: 2, 1: 2, 2: 0x7602, 3: 0, 8: out, 20: selfBuf, 21: 0 })
  const node = g.page.elements.find(e => e.text === 'Card')
  assert.ok(node.overlay && node.overlay.some(e => e.text === 'Overlay Top Leading'))
  assert.equal(node.overlayAlignment, 'topLeading')
  assert.ok(node.backgroundView && node.backgroundView.some(e => e.text === 'Background Bottom Trailing'))
  assert.equal(node.backgroundAlignment, 'bottomTrailing')

  const view = render(page({ kind: 'container', layout: 'zstack', children: [node] }))
  const overlay = view.texts.find(t => t.text === 'Overlay Top Leading')
  const background = view.texts.find(t => t.text === 'Background Bottom Trailing')
  const label = view.texts.find(t => t.text === 'Card')
  assert.ok(overlay && background && label)
  assert.ok(background.x > overlay.x && background.y > overlay.y, 'background sits opposite the overlay')
  const order = view.events.map(e => e.kind === 'text' ? e.text : e.kind + (e.color || ''))
  const bgIndex = order.indexOf('Background Bottom Trailing')
  const contentIndex = order.indexOf('Card')
  const overlayIndex = order.indexOf('Overlay Top Leading')
  assert.ok(bgIndex >= 0 && contentIndex > bgIndex && overlayIndex > contentIndex, 'background paints before content and overlay after')

  const topTrailing = render(page({ kind: 'container', layout: 'zstack', children: [{
    kind: 'button', action: 2, text: 'Base', width: 260, height: 140,
    overlay: [{ kind: 'text', text: 'TR' }], overlayAlignment: 'topTrailing',
  }] }))
  const bottomLeading = render(page({ kind: 'container', layout: 'zstack', children: [{
    kind: 'button', action: 3, text: 'Base', width: 260, height: 140,
    overlay: [{ kind: 'text', text: 'BL' }], overlayAlignment: 'bottomLeading',
  }] }))
  const tr = topTrailing.texts.find(t => t.text === 'TR'), bl = bottomLeading.texts.find(t => t.text === 'BL')
  assert.ok(tr && bl && tr.x > bl.x && tr.y < bl.y, 'nine alignment maps x and y independently')
})

// 10. Action-sheet grouping and DismissAction routing.
test('dialog action sheets paint separate glass cards with cancel pinned in its own bottom card', () => {
  const elements = [
    { kind: 'button', action: 901, text: 'Delete', role: 'destructive' },
    { kind: 'button', action: 902, text: 'Edit' },
    { kind: 'button', action: 903, text: 'Cancel', role: 'cancel' },
  ]
  const scene = {
    tree: [{ type: 'Page', elements: [] }],
    alert: { kind: 'dialog', title: 'Choose Action', message: 'Select one item', elements },
  }
  const view = render(scene)
  const title = view.texts.find(t => t.text === 'Choose Action')
  const message = view.texts.find(t => t.text === 'Select one item')
  const del = view.texts.find(t => t.text === 'Delete')
  const edit = view.texts.find(t => t.text === 'Edit')
  const cancel = view.texts.find(t => t.text === 'Cancel')
  assert.ok(title && message && del && edit && cancel)
  const cards = view.glasses.map(g => ({ ...g })).sort((a, b) => a.y - b.y)
  assert.ok(cards.length >= 3, 'title, action group and cancel are separate glass cards')
  const titleCard = cards.find(c => c.y <= title.y && title.y <= c.y + c.h)
  const actionCard = cards.find(c => c.y <= del.y && del.y <= c.y + c.h)
  const cancelCard = cards.find(c => c.y <= cancel.y && cancel.y <= c.y + c.h)
  assert.ok(titleCard && actionCard && cancelCard)
  assert.notEqual(titleCard, actionCard)
  assert.notEqual(actionCard, cancelCard)
  assert.ok(message.y > title.y && del.y > message.y && edit.y > del.y && cancel.y > edit.y)
  assert.ok(cancelCard.y > actionCard.y + actionCard.h, 'cancel is a separate card below actions')
  assert.ok(titleCard.y + titleCard.h < actionCard.y, 'title card is separated from actions')
  const hits = view.hits.filter(h => ['Delete', 'Edit', 'Cancel'].includes(h.label))
  assert.equal(hits.length, 3)
  const activated = []
  const live = render(scene, { activate: id => activated.push(id) })
  for (const label of ['Delete', 'Edit', 'Cancel']) live.controls.find(h => h.label === label).perform()
  assert.deepEqual(activated, [901, 902, 903])
})

test('DismissAction closes an active alert first, then a fullScreenCover, and still honors sheet back', t => {
  // Alert fixture: confirmationDialog(isPresented:titleVisibility:presenting:actions:message:)
  const binary = arm64Fixture(words => {
    words(0x200, 0xf9001a80, 0xa9400680, 0xd2800002, 0xd2800003, 0xa9411684, 0xa9422686, 0xd61f0120)
    words(0x220, 0xd2800028, 0xf9000288, 0xd65f03c0)
    words(0x230, 0xa9400680, 0xf9400a89, 0xd61f0120)
  })
  const guest = new Views(uc, binary, { oil, request: () => assert.fail('No network in dialog fixture') })
  t.after(() => guest.close())
  guest.page = { type: 'Test', elements: [] }
  guest.activeView = 0
  const entry = guest.image.entry
  const binding = guest.alloc(16), shown = guest.alloc(8), role = guest.alloc(8), called = guest.alloc(8)
  const builder = guest.alloc(56), description = guest.alloc(24)
  guest.put8(shown, 1)
  guest.states.set(binding, { type: guest.frameworkType('Sb'), value: shown, view: 0 })
  const dialog = '_$s7SwiftUI4ViewPAAE18confirmationDialog_11isPresented15titleVisibility10presenting7actions7messageQrAA18LocalizedStringKeyV_AA7BindingVySbGAA0I0Oqd_1_Sgqd__qd_1_XEqd_0_qd_1_XEtAaBRd__AaBRd_0_r1_lF'
  const button = '_$s7SwiftUI6ButtonVA2A4TextVRszrlE_4role6actionACyAEGAA18LocalizedStringKeyV_AA0C4RoleVSgyyctcfC'
  const message = '_$s7SwiftUI4TextV_9tableName6bundle7commentAcA18LocalizedStringKeyV_SSSgSo8NSBundleCSgs06StaticI0VSgtcfC'
  guest.put(builder, ...guest.pair('Delete action'), role, entry + 32, called, guest.symbol(button))
  guest.put(description, ...guest.pair('Test message'), guest.symbol(message))
  guest.put8(role, 1)
  const item = guest.alloc(16); guest.put(item, 37, 0)
  const type = guest.frameworkType('Si')
  guest.put(guest.x('SP'), item, entry, builder, entry + 48, description, 0, 0, 0, type)
  const [a, b] = guest.pair('Delete note?')
  guest.call(guest.symbol(dialog), {
    0: a, 1: b, 2: 0, 3: 0, 4: 0, 5: binding, 6: 1, 7: 1,
    8: guest.alloc(64), 20: guest.alloc(8),
  })
  assert.equal(guest.alert.kind, 'dialog')
  assert.equal(guest.byte(shown), 1)
  guest.call(guest.symbol('_$s7SwiftUI13DismissActionV14callAsFunctionyyF'), {})
  assert.equal(guest.alert, undefined, 'DismissAction closes the active alert')
  assert.equal(guest.byte(shown), 0, 'alert binding is written false')
  assert.equal(guest.ptr(called), 0, 'cancel callback is not the destructive action')

  // Full-screen cover: DismissAction closes it even when interactive dismissal is disabled.
  const full = fixture(t)
  const fullSym = full.symbol('_$s7SwiftUI4ViewPAAE15fullScreenCover11isPresented9onDismiss7contentQrAA7BindingVySbG_yycSgqd__yctAaBRd__lF')
  const dismissSym = full.symbol('_$s7SwiftUI13DismissActionV14callAsFunctionyyF')
  const show = makeState(full, 'Sb', 1, 0)
  full.put8(show.storage, 1)
  const rootMeta = full.frameworkType('ModalRoot', 0, 16)
  const rootVal = full.alloc(16); full.put(rootVal, 1)
  const out = full.alloc(16), orig = full.call.bind(full)
  full.call = (fn, regs) => {
    if (fn === 0x7700) {
      full.element('text', { text: 'Base' })
      orig(fullSym, { 0: 0, 1: show.id, 2: full.byte(show.storage), 3: 0, 4: 0, 5: 0x7701, 6: 0, 7: 0, 8: out, 20: out })
      return [0n]
    }
    if (fn === 0x7701) { full.element('text', { text: 'Cover' }); return [0n] }
    return orig(fn, regs)
  }
  full.views = [{ meta: rootMeta, type: { name: 'ModalRoot' }, body: 0x7700, value: rootVal }]
  full.render()
  assert.equal(full.sheets.length, 1)
  assert.equal(full.tree[1].presentation, 'fullScreen')
  full.activeSheet.dismissDisabled = true
  full.call(dismissSym, {})
  full.advance()
  assert.equal(full.byte(show.storage), 0)
  assert.equal(full.sheets.length, 0)
})

function f64Bits(value) {
  const dv = new DataView(new ArrayBuffer(8))
  dv.setFloat64(0, value, true)
  return dv.getBigUint64(0, true)
}
