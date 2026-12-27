// Wave 7 SwiftUI: AsyncImage from the guest call to the painted picture, and
// right-to-left layouts compared point by point with their mirror image.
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
const { outputFiles } = buildSync({
  stdin: {
    contents: `
      export { Paint } from './web/paint'
      export { iosScene } from './web/ios-scene'
      export { IOSGestures } from './web/ios-gestures'
      export { asyncPictures } from './web/ios-async-image'
    `,
    resolveDir: process.cwd(),
  },
  bundle: true, format: 'iife', globalName: 'ui', write: false,
})

function loadUI() {
  const blobs = new Map(), images = []
  let serial = 0
  const realm = {
    performance: { now: () => 1000 }, Blob, ArrayBuffer, Uint8Array, setTimeout, clearTimeout, window: { setTimeout, clearTimeout },
    URL: { createObjectURL(blob) { const url = 'blob:' + ++serial; blobs.set(url, blob); return url }, revokeObjectURL: url => blobs.delete(url) },
    Path2D: class { constructor(path) { this.path = path } },
    Image: class { naturalWidth = 96; naturalHeight = 48; constructor() { images.push(this) } },
    document: { fonts: { addEventListener() {} } },
  }
  runInNewContext(outputFiles[0].text, realm)
  return { ...realm.ui, blobs, images }
}
const { Paint, iosScene, IOSGestures, asyncPictures, blobs, images } = loadUI()
const tick = () => new Promise(resolve => setImmediate(resolve))

// Record absolute positions of everything drawn. The transform only ever
// translates and scales uniformly here.
function render(scene, args = {}) {
  const out = { boxes: [], texts: [], marks: [], arcs: [], pictures: [], clips: [], hits: [], rows: new Map(), direction: undefined }
  let state = { x: 0, y: 0, k: 1, font: '10px sans-serif', textAlign: 'left', fillStyle: '#000', strokeStyle: '#000' }, path = []
  const stack = []
  const own = {
    canvas: {},
    save() { stack.push({ ...state }) }, restore() { if (stack.length) state = stack.pop() },
    translate(x, y) { state.x += x * state.k; state.y += y * state.k }, scale(k) { state.k *= k },
    measureText: s => ({ width: [...String(s)].length * (Number(state.font.match(/([\d.]+)px/)?.[1]) || 14) * 0.55 }),
    fillText(text, x, y) { out.texts.push({ text, x, y, align: state.textAlign, width: own.measureText(text).width }) },
    beginPath() { path = [] }, rect(...b) { path.push(b) }, roundRect(...b) { path.push(b) },
    clip() { out.clips.push(...path) },
    arc(x, y, r, a, b) { path.push({ x, y, r, a, b }) },
    stroke(p) { if (p?.path) mark(p.path); else out.arcs.push(...path.filter(v => v.r).map(v => ({ ...v, color: state.strokeStyle }))) },
    fill(p) { if (p?.path) mark(p.path) },
    drawImage(image, x, y, w, h) { out.pictures.push({ image, x, y, w, h }) },
    createLinearGradient: () => ({ addColorStop() {} }),
  }
  const mark = d => out.marks.push({ d, x: state.x, y: state.y, size: state.k * 24 })
  const ctx = new Proxy({}, {
    get: (_, key) => key in own ? own[key] : key in state ? state[key] : () => {},
    set: (_, key, value) => { state[key] = value; return true },
  })
  const paint = new Paint({ getContext: () => ctx }, phone)
  const box = paint.box.bind(paint)
  paint.box = (x, y, w, h, r, color, stroke) => { out.boxes.push({ x, y, w, h, r, color: typeof color === 'string' ? color : '' }); box(x, y, w, h, r, color, stroke) }
  iosScene({ paint, scene: { colors: [], ...scene }, images: {}, scroll: 0, dark: false, repaint() {}, activate() {},
    direction: rtl => { out.direction = rtl }, row: node => out.rows.set(paint.controls.at(-1), node), ...args })
  assert.equal(stack.length, 0, 'balanced canvas state')
  out.controls = paint.controls
  out.hits = paint.controls.map(({ label, x, y, width, height }) => ({ label, x, y, width, height }))
  return out
}

const W = phone.width
// Oil positions are whole thousandths of a point.
const round = n => Math.round(n * 1000) / 1000
const left = 'M15.7 3.3L7.1 12L15.7 20.7', right = 'M8.3 3.3L16.9 12L8.3 20.7'
// Text is compared by its painted extent, whatever anchor was used.
const extent = t => ({ text: t.text, y: round(t.y), x: round(t.align === 'right' ? t.x - t.width : t.align === 'center' ? t.x - t.width / 2 : t.x), w: round(t.width) })
const sorted = list => list.map(v => JSON.stringify(v)).sort()
function assertMirrored(scene, args) {
  const ltr = render({ ...scene, layoutDirection: 'leftToRight' }, args)
  const rtl = render({ ...scene, layoutDirection: 'rightToLeft' }, args)
  assert.deepEqual([ltr.direction, rtl.direction], [false, true])
  const flip = (x, w = 0) => round(W - x - w)
  const swap = d => d === left ? right : d === right ? left : d
  assert.deepEqual(sorted(rtl.texts.map(extent)), sorted(ltr.texts.map(extent).map(t => ({ ...t, x: flip(t.x, t.w) }))), 'text')
  const boxes = list => list.map(b => ({ ...b, x: round(b.x), y: round(b.y), w: round(b.w), h: round(b.h) }))
  assert.deepEqual(sorted(boxes(rtl.boxes)), sorted(boxes(ltr.boxes).map(b => ({ ...b, x: flip(b.x, b.w) }))), 'boxes')
  const marks = list => list.map(m => ({ d: m.d, x: round(m.x), y: round(m.y), size: round(m.size) }))
  assert.deepEqual(sorted(marks(rtl.marks)), sorted(marks(ltr.marks).map(m => ({ ...m, d: swap(m.d), x: flip(m.x, m.size) }))), 'symbols')
  const hits = list => list.map(h => ({ ...h, x: round(h.x), y: round(h.y), width: round(h.width), height: round(h.height) }))
  assert.deepEqual(sorted(hits(rtl.hits)), sorted(hits(ltr.hits).map(h => ({ ...h, x: flip(h.x, h.width) }))), 'touch targets')
  return { ltr, rtl }
}

const form = (...elements) => ({ tree: [{ type: 'Root', elements: [] }, { type: 'Settings', sheet: 1, elements }] })
const page = (...elements) => ({ tree: [{ type: 'Demo', elements }] })
const text = (value, extra) => ({ kind: 'text', text: value, ...extra })

for (const [name, node] of Object.entries({
  'ProgressView bar': { kind: 'progress', text: 'Upload', value: 0.3 },
  Gauge: { kind: 'gauge', text: 'Battery', value: 0.25, min: 0, max: 1 },
  'Toggle on': { kind: 'toggle', text: 'Wi-Fi', selected: true, action: 4 },
  'Toggle off': { kind: 'toggle', text: 'Wi-Fi', selected: false, action: 4 },
  'tinted Toggle': { kind: 'toggle', text: 'Wi-Fi', selected: true, action: 4, tint: '#ff2d55' },
  Slider: { kind: 'slider', text: 'Volume', value: 0.2, min: 0, max: 1, action: 5 },
})) test(`${name} is the mirror image of itself in a right-to-left scene`, () => {
  for (const make of [page, form]) {
    const { ltr, rtl } = assertMirrored(make(node))
    assert.ok(ltr.boxes.length > 2 && ltr.texts.some(t => t.text === node.text))
    assert.notDeepEqual(rtl.boxes, ltr.boxes)
  }
})

test('a Stepper moves to the left edge and keeps minus before plus', () => {
  const node = { kind: 'stepper', text: 'Count', value: 3, action: 6, decrementAction: 7 }
  for (const make of [page, form]) {
    const [ltr, rtl] = ['leftToRight', 'rightToLeft'].map(layoutDirection => render({ ...make(node), layoutDirection }))
    const side = view => ['Count −', 'Count +'].map(label => view.hits.find(h => h.label === label).x)
    const [minus, plus] = side(ltr), [mirroredMinus, mirroredPlus] = side(rtl)
    assert.ok(minus > W / 2 && mirroredPlus < W / 2)
    assert.equal(round(plus - minus), 47)
    assert.equal(round(mirroredPlus - mirroredMinus), 47)
    assert.equal(round(W - (mirroredMinus + 94)), round(minus))
    const label = view => extent(view.texts.find(t => t.text === 'Count'))
    assert.equal(round(W - label(rtl).x - label(rtl).w), label(ltr).x)
  }
})

test('a circular ProgressView keeps filling clockwise in both directions', () => {
  const node = { kind: 'progress', value: 0.25, style: 'circular' }
  const [ltr, rtl] = ['leftToRight', 'rightToLeft'].map(layoutDirection => render({ ...page(node), layoutDirection }).arcs)
  assert.ok(ltr.length >= 2)
  assert.deepEqual(rtl.map(a => [a.a, a.b]), ltr.map(a => [a.a, a.b]))
})

test('DisclosureGroup and segmented pickers mirror, including the closed chevron', () => {
  const child = text('Inside')
  const closed = render({ ...page({ kind: 'disclosure', text: 'More', action: 9, children: [child] }), layoutDirection: 'rightToLeft' })
  const chevron = closed.marks.find(m => m.d === left)
  assert.ok(chevron && chevron.x < W / 2, 'closed chevron points left at the left edge')
  assert.ok(!closed.texts.some(t => t.text === 'Inside'))
  const open = render({ ...page({ kind: 'disclosure', text: 'More', action: 9, selected: true, children: [child] }), layoutDirection: 'rightToLeft' })
  const inside = extent(open.texts.find(t => t.text === 'Inside'))
  assert.ok(inside.x + inside.w > W * 0.75, 'the child aligns to the leading, right edge')
  const picker = { kind: 'picker', style: 'segmented', children: ['One', 'Two', 'Three'].map((t, i) => ({ kind: 'button', text: t, action: 20 + i, selected: i === 0 })) }
  const { rtl } = assertMirrored(page(picker))
  const at = label => rtl.hits.find(h => h.label === label).x
  assert.ok(at('One') > at('Two') && at('Two') > at('Three'))
})

test('Form rows mirror their icon, title, detail, badge, chevron, switch and sheet bar', () => {
  const { rtl } = assertMirrored(form(
    { kind: 'button', action: 3, placement: 'cancellationAction', children: [text('Cancel')] },
    { kind: 'button', action: 4, placement: 'confirmationAction', children: [text('Save')] },
    { kind: 'button', action: 10, children: [{ kind: 'image', system: 'gear' }, text('General'), { kind: 'image', system: 'chevron.right' }] },
    { kind: 'button', action: 11, children: [text('Delete')], role: 'destructive' },
    text('A long explanation that has to wrap onto a second line because the sheet is narrow on a phone.'),
    { kind: 'field', text: 'Name', action: 12, value: 'Sam' },
  ))
  const general = rtl.hits.find(h => h.label === 'General')
  const chevron = rtl.marks.find(m => m.d === left && m.y > general.y && m.y < general.y + general.height)
  assert.ok(chevron && chevron.x < W / 4, 'the disclosure arrow points left from the left edge')
  assert.ok(rtl.hits.find(h => h.label === 'Cancel').x > rtl.hits.find(h => h.label === 'Save').x)
})

test('every wrapped line of a right-to-left paragraph ends at the leading edge', () => {
  const words = 'This sentence is long enough to take several lines of a phone screen, and its lines are not all equally wide.'
  const stack = (extra, make = page) => make({ kind: 'container', layout: 'vstack', alignment: 'leading', children: [text(words, extra)] })
  for (const make of [stack(), page(text(words)), form(text(words))]) {
    const lines = Map.groupBy(render({ ...make, layoutDirection: 'rightToLeft' }).texts.map(extent), t => t.y)
    assert.ok(lines.size >= 3)
    const ends = [...lines.values()].map(spans => Math.max(...spans.map(s => s.x + s.w)))
    assert.ok(Math.max(...ends) - Math.min(...ends) < 0.1, `ragged leading edge: ${ends}`)
  }
  const centered = Map.groupBy(render(stack({ textAlignment: 'center' })).texts.map(extent), t => t.y)
  const middles = [...centered.values()].map(spans => (Math.min(...spans.map(s => s.x)) + Math.max(...spans.map(s => s.x + s.w))) / 2)
  assert.ok(Math.max(...middles) - Math.min(...middles) < 0.1, `off-center lines: ${middles}`)
})

const mail = (id, title, preview) => ({ kind: 'button', action: id, children: [text(title), text(preview), { kind: 'image', system: 'chevron.right' }],
  leading: [{ kind: 'button', text: 'Pin', action: id + 1 }], trailing: [{ kind: 'button', text: 'Trash', action: id + 2 }], trailingFullSwipe: true })
const list = extra => ({
  canGoBack: true, ...extra,
  tree: [{ type: 'Mail', collection: 'list', elements: [{ kind: 'title', text: 'Inbox' },
    { kind: 'button', action: 5, placement: 'topBarTrailing', children: [{ kind: 'image', system: 'plus' }] },
    mail(10, 'First message', 'Preview'), mail(20, 'Second message', 'Another')] }],
})

test('List rows and the navigation bar mirror, and a swipe reveals actions from the matching edge', () => {
  const { rtl } = assertMirrored(list())
  assert.ok(rtl.texts.some(t => t.text.startsWith('First message')))
  assert.ok(extent(rtl.texts.find(t => t.text === 'Inbox')).x > W / 2)
  const back = rtl.marks.find(m => m.d === right && m.y < 150)
  assert.ok(back && back.x > W / 2, 'the back arrow points right from the right edge')

  let scene = list({ layoutDirection: 'rightToLeft' }), view
  const calls = []
  const gestures = new IOSGestures({ controls: () => view.controls, scroll: () => 0, pan() {}, repaint() {}, activate: id => calls.push(id),
    refresh() {}, back: () => calls.push('back'), viewportWidth: () => W })
  const paint = () => {
    gestures.beginPaint()
    view = render(scene, { swipe: gestures.swipe, activate: id => calls.push(id), direction: rtl => { gestures.rtl = rtl } })
    for (const [hit, row] of view.rows) gestures.rows.set(hit, row)
  }
  gestures.frame(scene); paint()
  const drag = (from, dx, release = true) => {
    gestures.touch('down', from)
    for (let i = 1; i <= 6; i++) { gestures.touch('move', { x: from.x + dx * i / 6, y: from.y }); paint() }
    if (release) { gestures.touch('up', { x: from.x + dx, y: from.y }); paint() }
  }
  const row = view.hits.find(h => h.label === 'First message'), middle = { x: W / 2, y: row.y + row.height / 2 }
  drag(middle, 90)
  let trash = view.hits.find(h => h.label === 'Trash')
  assert.ok(trash && trash.x < W / 4, 'trailing actions open on the left when dragging right')
  assert.ok(!view.hits.some(h => h.label === 'Pin'))
  gestures.touch('down', { x: trash.x + 10, y: middle.y }); gestures.touch('up', { x: trash.x + 10, y: middle.y })
  assert.deepEqual(calls.splice(0), [12])
  gestures.cancel(); gestures.frame(scene = structuredClone(scene)); gestures.dismiss(); paint()
  drag(middle, -90)
  const pin = view.hits.find(h => h.label === 'Pin')
  assert.ok(pin && pin.x + pin.width > W * 0.75, 'leading actions open on the right')

  // The system back gesture starts at the leading edge.
  calls.length = 0
  scene = list({ layoutDirection: 'rightToLeft', tree: undefined }); scene.tree = list().tree
  const g2 = new IOSGestures({ controls: () => [], scroll: () => 0, pan() {}, repaint() {}, activate() {}, refresh() {}, back: () => calls.push('back'), viewportWidth: () => W })
  g2.frame(scene); g2.rtl = true
  const sweep = (from, to) => { g2.touch('down', { x: from, y: 400 }); for (let i = 1; i <= 5; i++) g2.touch('move', { x: from + (to - from) * i / 5, y: 400 }); g2.touch('up', { x: to, y: 400 }) }
  sweep(5, 300); assert.deepEqual(calls, [])
  sweep(W - 5, 60); assert.deepEqual(calls, ['back'])
})

test('a slider scrubs from its leading edge', () => {
  const slider = { kind: 'slider', text: 'Volume', value: 0.2, min: 0, max: 1, action: 5 }
  const scrub = layoutDirection => {
    const view = render({ ...page(slider), layoutDirection }), seen = []
    const g = new IOSGestures({ controls: () => view.controls, scroll: () => 0, pan() {}, repaint() {}, activate() {}, refresh() {}, back() {},
      scrubSlider: (id, ratio, phase) => seen.push([id, round(ratio), phase]) })
    for (const [hit, row] of view.rows) g.rows.set(hit, row)
    const hit = view.hits.find(h => h.label === 'Volume'), y = hit.y + hit.height / 2
    g.touch('down', { x: hit.x + 14, y }); g.touch('move', { x: hit.x + hit.width / 2, y }); g.touch('up', { x: hit.x + hit.width - 1, y })
    return seen
  }
  assert.deepEqual(scrub('leftToRight'), [[5, 0, 'start'], [5, 0.5, 'move'], [5, 1, 'end']])
  assert.deepEqual(scrub('rightToLeft'), [[5, 1, 'start'], [5, 0.5, 'move'], [5, 0, 'end']])
})

test('an Arabic locale mirrors by default and an explicit direction wins', () => {
  assert.equal(render({ ...page(text('x')), locale: 'ar_SA' }).direction, true)
  assert.equal(render({ ...page(text('x')), locale: 'ar_SA', layoutDirection: 'leftToRight' }).direction, false)
  assert.equal(render(page(text('x'))).direction, false)
})

test('AsyncImage records its URL, scale, placeholder and content modifiers from ARM64 calls', t => {
  const g = new Views(uc, arm64Fixture(words => words(0x200, 0xd65f03c0)), { oil })
  t.after(() => g.close())
  g.page = { type: 'Body', elements: [] }
  const original = g.call.bind(g)
  const label = value => {
    const [a, b] = g.pair(value)
    return Number(original(g.symbol('_$s7SwiftUI4TextV_9tableName6bundle7commentAcA18LocalizedStringKeyV_SSSgSo8NSBundleCSgs06StaticI0VSgtcfC'), { 0: a, 1: b, 2: 0, 3: 0, 21: 0 })[0])
  }
  const url = g.alloc(16)
  g.call = (fn, regs) => {
    if (fn === 0x7001) {
      const self = g.alloc(16); g.put(self, regs[0] ?? 0)
      original(g.symbol('_$s7SwiftUI4ViewPAAE12scaledToFillQryF'), { 8: g.alloc(16), 20: self, 21: 0 })
      return [0n]
    }
    if (fn === 0x7002) { label('Fetching'); return [0n] }
    return original(fn, regs)
  }
  g.objects ??= new Map()
  const bits = new DataView(new ArrayBuffer(8)); bits.setFloat64(0, 2)
  g.double(0, 2)
  original(g.symbol('_$s7SwiftUI10AsyncImageV3url5scale7content11placeholderACyxG10Foundation3URLVSg_12CoreGraphics7CGFloatVq_AA0D0VcqXEtcfC'),
    { 0: url, 1: 0x7001, 2: 0, 3: 0x7002, 4: 0, 8: g.alloc(32), 21: 0 })
  const node = g.page.elements.find(e => e.kind === 'asyncimage')
  assert.ok(node, 'AsyncImage reaches the view tree')
  assert.equal(node.scale, 2)
  assert.deepEqual(node.placeholder.map(p => p.text), ['Fetching'])
  assert.deepEqual(g.page.elements.map(e => e.kind), ['asyncimage'], 'content and placeholder stay out of the page')
})

test('AsyncImage paints a spinner, the placeholder, the fitted or filled picture, then a failure mark', () => {
  const node = { kind: 'asyncimage', url: 'https://img.test/a.png', width: 200, height: 200, cornerRadius: 20 }
  const image = { naturalWidth: 100, naturalHeight: 50 }
  const show = (extra, picture, asked = []) => render(page({ ...node, ...extra }), { asyncImage: url => { asked.push(url); return picture } })
  const asked = [], loading = show({}, { state: 'loading' }, asked)
  assert.deepEqual([...new Set(asked)], [node.url])
  assert.equal(loading.arcs.length, 1)
  assert.equal(loading.pictures.length, 0)
  const waiting = show({ placeholder: [text('Fetching')] }, { state: 'loading' })
  assert.ok(waiting.texts.some(t => t.text === 'Fetching'))
  assert.equal(waiting.arcs.length, 0)
  for (const [contentMode, w, h] of [['fit', 200, 100], ['fill', 400, 200]]) {
    const ready = show({ contentMode }, { state: 'ready', image })
    const [picture] = ready.pictures
    assert.deepEqual([picture.w, picture.h], [w, h])
    const clip = ready.clips.find(c => c[2] === 200 && c[3] === 200)
    assert.equal(clip[4], 20)
    assert.equal(picture.x + w / 2, clip[0] + 100)
    assert.equal(picture.y + h / 2, clip[1] + 100)
  }
  for (const broken of [show({}, { state: 'failed' }), show({ url: '' }, undefined)]) {
    assert.equal(broken.pictures.length, 0)
    assert.equal(broken.arcs.length, 0)
    assert.ok(broken.marks.length > 0, 'photo symbol')
  }
})

test('the picture cache decodes, retries, evicts and releases blobs', async () => {
  let clock = 0, repaints = 0
  const asked = [], replies = new Map()
  const cache = asyncPictures(url => { asked.push(url); return replies.get(url) ?? Promise.resolve({ body: new Uint8Array([1]), mime: 'image/png' }) }, () => repaints++, () => clock)
  images.length = 0
  const first = cache.get('https://img.test/1')
  assert.equal(first.state, 'loading')
  assert.equal(cache.get('https://img.test/1'), first)
  await tick()
  assert.deepEqual(asked, ['https://img.test/1'], 'one request while it loads')
  assert.equal(blobs.get(images[0].src).type, 'image/png')
  images[0].onload()
  assert.equal(first.state, 'ready')
  assert.equal(first.image, images[0])
  assert.equal(repaints, 1)

  replies.set('https://img.test/bad', Promise.resolve({}))
  cache.get('https://img.test/bad'); await tick()
  assert.equal(cache.get('https://img.test/bad').state, 'failed')
  clock += 4000; assert.equal(cache.get('https://img.test/bad').state, 'failed', 'no retry while it stays on screen')
  clock += 6000; assert.equal(cache.get('https://img.test/bad').state, 'loading', 'retries after leaving the screen')
  replies.set('https://img.test/throw', Promise.reject(new Error('offline')))
  cache.get('https://img.test/throw'); await tick()
  assert.equal(cache.get('https://img.test/throw').state, 'failed')
  assert.equal(cache.get('file:///etc/passwd').state, 'failed')
  const count = asked.length
  cache.get('data:image/png;base64,AA=='); await tick()
  assert.equal(asked.length, count, 'data URLs never reach the network')
  assert.equal(images.at(-1).src, 'data:image/png;base64,AA==')
  images.at(-1).onerror()
  assert.equal(cache.get('data:image/png;base64,AA==').state, 'failed')

  for (let i = 2; i <= 70; i++) { cache.get('https://img.test/' + i); cache.get('https://img.test/1') }
  await tick()
  assert.equal(cache.get('https://img.test/1'), first, 'a picture on screen survives eviction')
  assert.ok(blobs.size <= 64)
  const before = asked.length
  cache.get('https://img.test/2')
  assert.equal(asked.length, before + 1, 'the oldest entry was evicted')
  await tick()
  cache.clear()
  assert.equal(blobs.size, 0)
  const late = Promise.withResolvers(); replies.set('https://img.test/late', late.promise)
  cache.get('https://img.test/late'); cache.clear(); late.resolve({ body: new Uint8Array([1]) }); await tick()
  assert.equal(blobs.size, 0, 'a reply after release is dropped')
})
