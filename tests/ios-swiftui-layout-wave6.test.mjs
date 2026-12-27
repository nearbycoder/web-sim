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

const { outputFiles: uiBundle } = buildSync({
  stdin: {
    contents: `
      export { Paint } from './web/paint'
      export { iosScene } from './web/ios-scene'
      export { IOSGestures } from './web/ios-gestures'
      export { easeOutCubic, lerpColor, parseCssColor, resetAnimationState } from './web/ios-draw'
    `,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: 'iife',
  globalName: 'ui',
  write: false,
})

function loadUI(getNow = () => 1000) {
  const realm = {
    Date: class extends Date { constructor() { super(2026, 11, 26, 10, 30) } },
    performance: { now: () => getNow() },
    Path2D: class { constructor(path) { this.path = path } },
    Image: class { complete = true; naturalWidth = 96; naturalHeight = 96 },
    document: { fonts: { addEventListener() {} } },
    setTimeout,
    clearTimeout,
    window: { setTimeout, clearTimeout },
  }
  runInNewContext(uiBundle[0].text, realm)
  return realm.ui
}

function f64Bits(value) {
  const dv = new DataView(new ArrayBuffer(8))
  dv.setFloat64(0, value, true)
  return dv.getBigUint64(0, true)
}

function fixture(t, options = {}) {
  const g = new Views(uc, arm64Fixture(words => words(0x200, 0xd65f03c0)), { oil, ...options })
  t.after(() => g.close())
  g.page = { type: 'Body', elements: [] }
  return g
}

function makeText(g, text) {
  const [w0, w1] = g.pair(text)
  const sym = g.symbol('_$s7SwiftUI4TextV_9tableName6bundle7commentAcA18LocalizedStringKeyV_SSSgSo8NSBundleCSgs06StaticI0VSgtcfC')
  const [r0] = g.call(sym, { 0: w0, 1: w1, 2: 0, 3: 0, 21: 0 })
  return Number(r0)
}

function makeState(guest, typeName, size, viewIndex = 0) {
  const id = guest.alloc(8)
  const storage = guest.alloc(Math.max(16, size))
  const type = guest.frameworkType(typeName, 0, size)
  const record = { id, view: viewIndex, type, value: storage }
  guest.states.set(id, record)
  return { id, storage, type, record }
}

function makeBindingStruct(guest, state, size = 8) {
  const ptr = guest.alloc(16 + Math.max(8, size))
  guest.put(ptr, 0, state.id)
  guest.write(ptr + 16, guest.read(state.storage, size))
  return ptr
}

function createRecorder(width = 393, height = 852) {
  const fills = [], texts = [], boxes = [], clips = []
  let state = {
    font: '10px sans-serif', fillStyle: '#000', strokeStyle: '#000', lineWidth: 1,
    textAlign: 'start', textBaseline: 'alphabetic', globalAlpha: 1,
    shadowBlur: 0, shadowOffsetX: 0, shadowOffsetY: 0, shadowColor: 'rgba(0,0,0,0)',
  }
  const stack = []
  let currentPath = null
  const ctx = {
    canvas: { width, height },
    get font() { return state.font }, set font(v) { state.font = v },
    get fillStyle() { return state.fillStyle }, set fillStyle(v) { state.fillStyle = v },
    get strokeStyle() { return state.strokeStyle }, set strokeStyle(v) { state.strokeStyle = v },
    get lineWidth() { return state.lineWidth }, set lineWidth(v) { state.lineWidth = v },
    get textAlign() { return state.textAlign }, set textAlign(v) { state.textAlign = v },
    get textBaseline() { return state.textBaseline }, set textBaseline(v) { state.textBaseline = v },
    get globalAlpha() { return state.globalAlpha }, set globalAlpha(v) { state.globalAlpha = v },
    get shadowBlur() { return state.shadowBlur }, set shadowBlur(v) { state.shadowBlur = v },
    get shadowOffsetX() { return state.shadowOffsetX }, set shadowOffsetX(v) { state.shadowOffsetX = v },
    get shadowOffsetY() { return state.shadowOffsetY }, set shadowOffsetY(v) { state.shadowOffsetY = v },
    get shadowColor() { return state.shadowColor }, set shadowColor(v) { state.shadowColor = v },
    imageSmoothingQuality: 'high',
    setTransform() {}, clearRect() {},
    save() { stack.push({ ...state }) },
    restore() { if (stack.length) state = stack.pop() },
    translate() {}, scale() {},
    beginPath() { currentPath = { ops: [] } },
    closePath() { currentPath?.ops.push({ op: 'closePath' }) },
    rect(x, y, w, h) { currentPath?.ops.push({ op: 'rect', x, y, w, h }) },
    roundRect(x, y, w, h, r) { currentPath?.ops.push({ op: 'roundRect', x, y, w, h, r }) },
    moveTo(x, y) { currentPath?.ops.push({ op: 'moveTo', x, y }) },
    lineTo(x, y) { currentPath?.ops.push({ op: 'lineTo', x, y }) },
    arc(x, y, r, start, end) { currentPath?.ops.push({ op: 'arc', x, y, r, start, end }) },
    clip() { clips.push({ ops: currentPath?.ops ? [...currentPath.ops] : [] }) },
    fillRect(x, y, w, h) { fills.push({ x, y, w, h, color: state.fillStyle, alpha: state.globalAlpha }) },
    fill() { fills.push({ ops: currentPath?.ops ? [...currentPath.ops] : [], color: state.fillStyle, alpha: state.globalAlpha }) },
    stroke() {},
    measureText(s) {
      const size = Number(state.font.match(/([\d.]+)px/)?.[1]) || 14
      return { width: Array.from(String(s)).length * size * 0.55 }
    },
    fillText(text, x, y, maxWidth) {
      texts.push({ text, x, y, maxWidth, align: state.textAlign, color: state.fillStyle, font: state.font, alpha: state.globalAlpha })
    },
    createLinearGradient() { return { addColorStop() {} } },
    drawImage() {},
  }
  return { ctx, fills, texts, boxes, clips, depth: () => stack.length, alpha: () => state.globalAlpha }
}

function makePaint(Paint, display = phone) {
  const rec = createRecorder(display.width, display.height)
  const paint = new Paint({ getContext: () => rec.ctx }, display)
  const origBox = paint.box.bind(paint)
  paint.box = (x, y, w, h, r, color, stroke) => {
    rec.boxes.push({ x, y, w, h, r, color, stroke, alpha: rec.alpha() })
    origBox(x, y, w, h, r, color, stroke)
  }
  return { paint, rec }
}

// 1. HStack + Spacer (ARM64 Capture + Side-by-Side Flex Layout Rendering)
test('HStack + Spacer preserves structured metadata and renders side-by-side horizontal flow with flex distribution', t => {
  const g = fixture(t)
  const hstackSym = g.symbol('_$s7SwiftUI6HStackV9alignment7spacing7contentACyxGAA17VerticalAlignmentV_12CoreGraphics7CGFloatVSgxyXEtcfC')
  const spacerSym = g.symbol('_$s7SwiftUI6SpacerV9minLengthAC12CoreGraphics7CGFloatVSg_tcfC')
  const padSym = g.symbol('_$s7SwiftUI4ViewPAAE7paddingyQr12CoreGraphics7CGFloatVF')
  const bgSym = g.symbol('_$s7SwiftUI4ViewPAAE10background_20ignoresSafeAreaEdgesQrqd___AA4EdgeO3SetVtAA10ShapeStyleRd__lF')
  const crSym = g.symbol('_$s7SwiftUI4ViewPAAE12cornerRadius_11antialiasedQr12CoreGraphics7CGFloatV_SbtF')
  const blue = Number(g.call(g.symbol('_$s7SwiftUI5ColorV4blueACvgZ'))[0])

  const out = g.alloc(32), selfBuf = g.alloc(32), colSlot = g.alloc(8)
  const origCall = g.call.bind(g)

  g.call = (fn, regs) => {
    if (fn === 0x7001) {
      makeText(g, 'Total')
      origCall(spacerSym, { 0: f64Bits(16), 1: 0, 8: g.alloc(16), 21: 0 })
      makeText(g, '$42.00')
      return [0n]
    }
    if (fn === 0x7002) {
      origCall(spacerSym, { 0: 0, 1: 1, 8: g.alloc(16), 21: 0 })
      makeText(g, 'Centered')
      origCall(spacerSym, { 0: 0, 1: 1, 8: g.alloc(16), 21: 0 })
      return [0n]
    }
    return origCall(fn, regs)
  }

  // Row 1: HStack(alignment: .center, spacing: 12) { Text("Total"); Spacer(minLength: 16); Text("$42.00") }.padding(12).background(.blue).cornerRadius(14)
  origCall(hstackSym, { 0: 0, 1: f64Bits(12), 2: 0, 3: 0x7001, 4: 0, 5: 0, 8: selfBuf, 21: 0 })
  g.double(0, 12)
  origCall(padSym, { 8: out, 20: selfBuf, 21: 0 })
  g.put(colSlot, blue)
  origCall(bgSym, { 0: colSlot, 1: 15, 8: out, 20: selfBuf, 21: 0 })
  g.double(0, 14)
  origCall(crSym, { 0: 1, 8: out, 20: selfBuf, 21: 0 })

  // Row 2: HStack { Spacer(); Text("Centered"); Spacer() }
  origCall(hstackSym, { 0: 0, 1: 0, 2: 1, 3: 0x7002, 4: 0, 5: 0, 8: out, 21: 0 })

  const [row1, row2] = g.page.elements
  assert.equal(row1.kind, 'container')
  assert.equal(row1.layout, 'hstack')
  assert.equal(row1.alignment, 'center')
  assert.equal(row1.spacing, 12)
  assert.equal(row1.background, '#007aff')
  assert.equal(row1.cornerRadius, 14)
  assert.deepEqual(row1.padding, { top: 12, leading: 12, bottom: 12, trailing: 12 })
  assert.equal(row1.children.length, 3)
  assert.equal(row1.children[0].text, 'Total')
  assert.deepEqual(row1.children[1], { kind: 'spacer', spacer: true, minLength: 16 })
  assert.equal(row1.children[2].text, '$42.00')

  assert.equal(row2.kind, 'container')
  assert.equal(row2.layout, 'hstack')
  assert.equal(row2.children.filter(c => c.spacer).length, 2)

  // Paint on Canvas and verify horizontal coordinates & Spacer flex distribution!
  const { Paint, iosScene } = loadUI()
  const { paint, rec } = makePaint(Paint, phone)
  iosScene({
    paint,
    scene: { tree: [{ type: 'HStackDemo', elements: [row1, row2] }], colors: [] },
    images: {}, scroll: 0, dark: false, repaint() {}, activate() {},
  })

  assert.equal(rec.depth(), 0)
  assert.equal(rec.alpha(), 1)
  const containerBg = rec.boxes.find(b => b.color === '#007aff' && b.r === 14)
  assert.ok(containerBg, 'expected blue rounded HStack container background')

  const totalTxt = rec.texts.find(tx => tx.text === 'Total')
  const priceTxt = rec.texts.find(tx => tx.text === '$42.00')
  const centerTxt = rec.texts.find(tx => tx.text === 'Centered')
  assert.ok(totalTxt && priceTxt && centerTxt, 'expected all HStack texts painted')

  // Total & $42.00 share the same row Y, with Spacer pushing $42.00 far to the trailing edge
  assert.ok(Math.abs(totalTxt.y - priceTxt.y) < 2, `expected side-by-side Y: ${totalTxt.y} vs ${priceTxt.y}`)
  assert.ok(priceTxt.x - totalTxt.x > 200, `expected Spacer flex separation > 200pt, got ${priceTxt.x - totalTxt.x}`)

  // Centered text between two Spacers sits near horizontal midpoint of the 393pt viewport
  const midX = phone.width / 2
  assert.ok(Math.abs((centerTxt.x + 25) - midX) < 35, `expected Centered near midX=${midX}, got x=${centerTxt.x}`)
})

// 2. ZStack Layering (ARM64 Capture + Painter-Order Overlap + Alignment)
test('ZStack preserves 2D alignment and paints overlapping layers in painter order', t => {
  const g = fixture(t)
  const zstackSym = g.symbol('_$s7SwiftUI6ZStackV9alignment7contentACyxGAA9AlignmentV_xyXEtcfC')
  const frameSym = g.symbol('_$s7SwiftUI4ViewPAAE5frame5width6height9alignmentQr12CoreGraphics7CGFloatVSg_AjA9AlignmentVtF')
  const bgSym = g.symbol('_$s7SwiftUI4ViewPAAE10background_20ignoresSafeAreaEdgesQrqd___AA4EdgeO3SetVtAA10ShapeStyleRd__lF')
  const blue = Number(g.call(g.symbol('_$s7SwiftUI5ColorV4blueACvgZ'))[0])
  const red = Number(g.call(g.symbol('_$s7SwiftUI5ColorV3redACvgZ'))[0])

  const out = g.alloc(32), selfBuf = g.alloc(32), colSlot = g.alloc(8)
  const origCall = g.call.bind(g)

  g.call = (fn, regs) => {
    if (fn === 0x7101) {
      const baseRef = makeText(g, 'Backdrop')
      g.put(selfBuf, baseRef)
      origCall(frameSym, { 0: f64Bits(260), 1: 0, 2: f64Bits(120), 3: 0, 4: 0, 5: 0, 8: out, 20: selfBuf, 21: 0 })
      g.put(colSlot, blue)
      origCall(bgSym, { 0: colSlot, 1: 15, 8: out, 20: selfBuf, 21: 0 })

      const badgeRef = makeText(g, 'NEW')
      g.put(selfBuf, badgeRef)
      origCall(frameSym, { 0: f64Bits(64), 1: 0, 2: f64Bits(28), 3: 0, 4: 0, 5: 0, 8: out, 20: selfBuf, 21: 0 })
      g.put(colSlot, red)
      origCall(bgSym, { 0: colSlot, 1: 15, 8: out, 20: selfBuf, 21: 0 })
      return [0n]
    }
    return origCall(fn, regs)
  }

  // ZStack(alignment: .bottomTrailing) -> x=2 (trailing), y=2 (bottom)
  origCall(zstackSym, { 0: 2, 1: 2, 2: 0x7101, 3: 0, 4: 0, 8: out, 21: 0 })
  const znode = g.page.elements[0]
  assert.equal(znode.kind, 'container')
  assert.equal(znode.layout, 'zstack')
  assert.equal(znode.alignment, 'bottomTrailing')
  assert.equal(znode.children.length, 2)

  // Paint ZStack and verify painter order + overlapping bounds + bottomTrailing alignment
  const { Paint, iosScene } = loadUI()
  const { paint, rec } = makePaint(Paint, phone)
  iosScene({
    paint,
    scene: { tree: [{ type: 'ZStackDemo', elements: [znode] }], colors: [] },
    images: {}, scroll: 0, dark: false, repaint() {}, activate() {},
  })

  const baseIdx = rec.boxes.findIndex(b => b.color === '#007aff')
  const badgeIdx = rec.boxes.findIndex(b => b.color === '#ff3b30')
  assert.ok(baseIdx >= 0 && badgeIdx >= 0, 'expected both ZStack layer backgrounds painted')
  assert.ok(baseIdx < badgeIdx, `painter order: base (${baseIdx}) must paint BEFORE overlay (${badgeIdx})`)

  const baseBox = rec.boxes[baseIdx]
  const badgeBox = rec.boxes[badgeIdx]
  assert.ok(Math.abs(baseBox.w - 260) < 1 && Math.abs(baseBox.h - 120) < 1)
  assert.ok(Math.abs(badgeBox.w - 64) < 1 && Math.abs(badgeBox.h - 28) < 1)
  // Overlap: badge sits inside the ZStack vertical & horizontal span at bottomTrailing
  assert.ok(badgeBox.y >= baseBox.y && badgeBox.y + badgeBox.h <= baseBox.y + baseBox.h + 1, 'badge overlaps inside base Y range')
  assert.ok(badgeBox.y > baseBox.y + 60, 'bottomTrailing badge positioned near bottom edge')
  assert.ok(badgeBox.x > baseBox.x + 150, 'bottomTrailing badge positioned near trailing edge')
})

// 3. LazyVGrid & LazyHGrid Multi-Column Cards (ARM64 Capture + Multi-Column Rendering)
test('LazyVGrid captures column count and spacing and renders multi-column card rows cleanly', t => {
  const g = fixture(t)
  const lazyVGridSym = g.symbol('_$s7SwiftUI9LazyVGridV7columns9alignment7spacing11pinnedViews7contentACyxGSayAA8GridItemVG_AA19HorizontalAlignmentV12CoreGraphics7CGFloatVSgAA016PinnedScrollableH0VxyXEtcfC')
  const lazyHGridSym = g.symbol('_$s7SwiftUI9LazyHGridV4rows9alignment7spacing11pinnedViews7contentACyxGSayAA8GridItemVG_AA17VerticalAlignmentV12CoreGraphics7CGFloatVSgAA016PinnedScrollableH0VxyXEtcfC')
  const vstackSym = g.symbol('_$s7SwiftUI6VStackV9alignment7spacing7contentACyxGAA19HorizontalAlignmentV_12CoreGraphics7CGFloatVSgxyXEtcfC')

  // Swift Array<GridItem> header with count = 3 at offset +16
  const cols3 = g.alloc(32)
  g.put(cols3 + 16, 3)
  const rows2 = g.alloc(32)
  g.put(rows2 + 16, 2)

  const out = g.alloc(32)
  const origCall = g.call.bind(g)

  g.call = (fn, regs) => {
    if (fn === 0x7201) {
      for (let i = 1; i <= 6; i++) {
        // Each card is a nested VStack inside the grid
        origCall(vstackSym, { 0: 1, 1: f64Bits(4), 2: 0, 3: 0x7210 + i, 4: 0, 5: 0, 8: g.alloc(16), 21: 0 })
      }
      return [0n]
    }
    if (fn > 0x7210 && fn <= 0x7216) {
      const idx = fn - 0x7210
      makeText(g, 'Card ' + idx)
      makeText(g, 'Sub ' + idx)
      return [0n]
    }
    if (fn === 0x7202) {
      makeText(g, 'H1'); makeText(g, 'H2'); makeText(g, 'H3'); makeText(g, 'H4')
      return [0n]
    }
    return origCall(fn, regs)
  }

  origCall(lazyVGridSym, { 0: cols3, 1: 0, 2: f64Bits(12), 3: 0, 4: 0, 5: 0x7201, 6: 0, 7: 0, 8: out, 21: 0 })
  origCall(lazyHGridSym, { 0: rows2, 1: 1, 2: f64Bits(10), 3: 0, 4: 0, 5: 0x7202, 6: 0, 7: 0, 8: out, 21: 0 })

  const [vgrid, hgrid] = g.page.elements
  assert.equal(vgrid.kind, 'container')
  assert.equal(vgrid.layout, 'grid')
  assert.equal(vgrid.columns, 3)
  assert.equal(vgrid.spacing, 12)
  assert.equal(vgrid.children.length, 6)
  assert.equal(vgrid.children[0].layout, 'vstack')

  assert.equal(hgrid.kind, 'container')
  assert.equal(hgrid.layout, 'grid')
  assert.equal(hgrid.axis, 'horizontal')
  assert.equal(hgrid.rows, 2)

  // Paint 3-column LazyVGrid and verify exact 3x2 card matrix coordinates
  const { Paint, iosScene } = loadUI()
  const { paint, rec } = makePaint(Paint, phone)
  iosScene({
    paint,
    scene: { tree: [{ type: 'GridDemo', elements: [vgrid] }], colors: [] },
    images: {}, scroll: 0, dark: false, repaint() {}, activate() {},
  })

  const cards = [1, 2, 3, 4, 5, 6].map(i => rec.texts.find(tx => tx.text === 'Card ' + i))
  assert.ok(cards.every(Boolean), 'all 6 grid cards should paint')
  // Row 0: Card 1, 2, 3 share same Y and strictly increasing X across 3 columns
  assert.ok(Math.abs(cards[0].y - cards[1].y) < 1 && Math.abs(cards[1].y - cards[2].y) < 1, 'row 0 cards align horizontally')
  assert.ok(cards[0].x < cards[1].x - 80 && cards[1].x < cards[2].x - 80, 'row 0 cards span 3 columns')
  // Row 1: Card 4, 5, 6 sit strictly below row 0 and align with columns 0, 1, 2
  assert.ok(cards[3].y > cards[0].y + 40, 'row 1 sits below row 0')
  assert.ok(Math.abs(cards[3].y - cards[4].y) < 1 && Math.abs(cards[4].y - cards[5].y) < 1, 'row 1 cards align horizontally')
  assert.ok(Math.abs(cards[3].x - cards[0].x) < 1 && Math.abs(cards[4].x - cards[1].x) < 1 && Math.abs(cards[5].x - cards[2].x) < 1, 'columns align across rows')
})

// 4. PageTabViewStyle Horizontal Paging (ARM64 Capture + Indicator Dots + Dot Tap + Horizontal Swipe)
test('PageTabViewStyle renders active page + bottom page indicator dots and switches pages on dot tap and horizontal swipe', t => {
  const g = fixture(t)
  const tabViewBound = g.symbol('_$s7SwiftUI7TabViewV9selection7contentACyxq_GAA7BindingVyxGSg_q_yXEtcfC')
  const tabViewUnbound = g.symbol('_$s7SwiftUI7TabViewVAAs5NeverORszrlE7contentACyAEq_Gq_yXE_tcfC')
  const tagSym = g.symbol('_$s7SwiftUI4ViewPAAE3tagyQrqd__SHRd__lF')
  const pageStyleAlwaysSym = g.symbol('_$s7SwiftUI16PageTabViewStyleV16indexDisplayModeA2C05IndexfG0V_tcfC')
  const modeAlwaysSym = g.symbol('_$s7SwiftUI16PageTabViewStyleV16IndexDisplayModeV6alwaysAEvgZ')
  const tabStyleSym = g.symbol('_$s7SwiftUI4ViewPAAE12tabViewStyleyQrqd__AA03TabdE0Rd__lF')
  const intMeta = g.frameworkType('Si', 0, 8)
  const pageStyleMeta = g.frameworkType('PageTabViewStyle', 0, 8)

  const selState = makeState(g, 'Si', 8, 0)
  g.writeInt64At(selState.storage, 0)
  const tag0 = g.alloc(8); g.writeInt64At(tag0, 0)
  const tag1 = g.alloc(8); g.writeInt64At(tag1, 1)
  const tag2 = g.alloc(8); g.writeInt64At(tag2, 2)

  const rootMeta = g.frameworkType('OnboardingPager', 0, 16)
  const rootVal = g.alloc(16); g.put(rootVal, 1)
  const out = g.alloc(32), styleSlot = g.alloc(16), selfBuf = g.alloc(16)
  const origCall = g.call.bind(g)

  // Case A: Bound TabView(selection:) with .tag(0/1/2) + .tabViewStyle(.page(indexDisplayMode: .always))
  g.call = (fn, regs) => {
    if (fn === 0x7300) {
      const bindPtr = makeBindingStruct(g, selState, 8)
      origCall(tabViewBound, { 0: bindPtr, 1: 0x7310, 2: 0, 3: intMeta, 4: 0, 8: selfBuf, 30: 0x9301 })
      const [modeVal] = origCall(modeAlwaysSym, { 8: g.alloc(8), 21: 0 })
      origCall(pageStyleAlwaysSym, { 0: Number(modeVal), 8: styleSlot, 21: 0 })
      origCall(tabStyleSym, { 0: styleSlot, 1: 0, 2: pageStyleMeta, 8: out, 20: selfBuf, 21: 0 })
      return [0n]
    }
    if (fn === 0x7310) {
      makeText(g, 'Slide One')
      origCall(tagSym, { 0: tag0, 2: intMeta, 8: out, 20: selfBuf })
      makeText(g, 'Slide Two')
      origCall(tagSym, { 0: tag1, 2: intMeta, 8: out, 20: selfBuf })
      makeText(g, 'Slide Three')
      origCall(tagSym, { 0: tag2, 2: intMeta, 8: out, 20: selfBuf })
      return [0n]
    }
    return origCall(fn, regs)
  }

  g.views = [{ meta: rootMeta, type: { name: 'OnboardingPager' }, body: 0x7300, value: rootVal }]
  g.render()

  let els = g.tree[0].elements
  assert.equal(els.filter(e => e.kind === 'text').length, 1)
  assert.equal(els[0].text, 'Slide One')
  let pager = els.find(e => e.kind === 'tabbar')
  assert.ok(pager)
  assert.equal(pager.style, 'page')
  assert.equal(pager.indexDisplayMode, 'always')
  assert.equal(pager.selectedIndex, 0)
  assert.equal(pager.pageCount, 3)
  assert.equal(pager.children.length, 3)
  assert.equal(pager.leading, undefined)
  assert.equal(pager.trailingFullSwipe, true)
  assert.equal(pager.trailing[0].action, pager.children[1].action)

  // Paint PageTabViewStyle scene and verify indicator dots + dot tap + horizontal swipe
  const { Paint, iosScene, IOSGestures } = loadUI()
  const renderScene = () => {
    const { paint, rec } = makePaint(Paint, phone)
    const activated = []
    const rows = new Map()
    iosScene({
      paint,
      scene: { tree: g.tree, colors: g.colors },
      images: {}, scroll: 0, dark: false, repaint() {},
      activate: id => { activated.push(id); g.activate(id) },
      row: node => rows.set(paint.controls.at(-1), node),
    })
    return { paint, rec, activated, rows }
  }

  let frame = renderScene()
  assert.ok(frame.rec.texts.some(tx => tx.text === 'Slide One'), 'active page 0 text renders')
  assert.ok(!frame.rec.texts.some(tx => tx.text === 'Slide Two'), 'inactive page 1 text does not render')
  // Page indicator dots: 1 active dot (diameter 9pt, r=4.5) + 2 inactive dots (diameter 7pt, r=3.5)
  const activeDots = frame.rec.boxes.filter(b => Math.abs(b.w - 9) < 0.2 && Math.abs(b.h - 9) < 0.2 && b.color === '#1c1c1e')
  const idleDots = frame.rec.boxes.filter(b => Math.abs(b.w - 7) < 0.2 && Math.abs(b.h - 7) < 0.2)
  assert.equal(activeDots.length, 1, 'expected 1 active page-indicator dot')
  assert.equal(idleDots.length, 2, 'expected 2 inactive page-indicator dots')

  // Dot tap: tap 3rd dot -> switches directly to Slide Three (index 2)
  const dotHits = frame.paint.controls.filter(c => c.label !== 'PageView' && c.width <= 20)
  assert.equal(dotHits.length, 3, 'expected 3 tappable page-indicator dot targets')
  dotHits[2].perform()
  assert.equal(g.readInt64At(selState.storage), 2)
  assert.equal(g.tree[0].elements[0].text, 'Slide Three')
  assert.equal(g.tree[0].elements.find(e => e.kind === 'tabbar').selectedIndex, 2)

  // Horizontal swipe right via real IOSGestures -> switches from Slide Three (2) back to Slide Two (1)!
  frame = renderScene()
  const swipeActivated = []
  const gestures = new IOSGestures({
    controls: () => frame.paint.controls,
    scroll: () => 0,
    pan() {},
    repaint() {},
    activate: id => { swipeActivated.push(id); g.activate(id) },
    refresh() {},
    back() {},
  })
  for (const [hit, row] of frame.rows) gestures.rows.set(hit, row)
  gestures.touch('down', { x: 40, y: 350 })
  gestures.touch('move', { x: 180, y: 350 })
  gestures.touch('move', { x: 350, y: 350 })
  gestures.touch('up', { x: 350, y: 350 })
  assert.equal(swipeActivated.length, 1, 'horizontal swipe right should trigger previous-page action')
  assert.equal(g.readInt64At(selState.storage), 1)
  assert.equal(g.tree[0].elements[0].text, 'Slide Two')

  // Case B: Unbound TabView with direct children (no .tabItem, no .tag) + .tabViewStyle(.page)
  const pageStaticSym = g.symbol('_$s7SwiftUI12TabViewStylePA2A04PagedeF0VRszrlE4pageAEvgZ')
  const unboundMeta = g.frameworkType('DirectPager', 0, 16)
  const unboundVal = g.alloc(16); g.put(unboundVal, 2)
  g.call = (fn, regs) => {
    if (fn === 0x7400) {
      origCall(tabViewUnbound, { 0: 0x7410, 1: 0, 2: 0, 8: selfBuf, 30: 0x9401 })
      origCall(pageStaticSym, { 8: styleSlot, 21: 0 })
      origCall(tabStyleSym, { 0: styleSlot, 1: 0, 2: pageStyleMeta, 8: out, 20: selfBuf, 21: 0 })
      return [0n]
    }
    if (fn === 0x7410) {
      makeText(g, 'Card A')
      makeText(g, 'Card B')
      return [0n]
    }
    return origCall(fn, regs)
  }
  g.tree = []
  g.views = [{ meta: unboundMeta, type: { name: 'DirectPager' }, body: 0x7400, value: unboundVal }]
  g.render()
  assert.equal(g.tree[0].elements[0].text, 'Card A')
  const directPager = g.tree[0].elements.find(e => e.kind === 'tabbar')
  assert.equal(directPager.style, 'page')
  assert.equal(directPager.pageCount, 2)
  g.activate(directPager.children[1].action)
  assert.equal(g.tree[0].elements[0].text, 'Card B')
})

// 5. withAnimation Smooth Property/Frame Interpolation & reduceMotion Instant Snap
test('withAnimation smoothly interpolates opacity, bounds, and background over 220ms cubic-out and snaps instantly when reduceMotion is true', t => {
  const g = fixture(t)
  const withAnimSym = g.symbol('_$s7SwiftUI13withAnimationyxAA0D0VSg_xyKXEtKlF')
  const defaultAnimSym = g.symbol('_$s7SwiftUI9AnimationV7defaultACvgZ')
  const idSym = g.symbol('_$s7SwiftUI4ViewPAAE2idyQrqd__SHRd__lF')
  const strMeta = g.frameworkType('SS', 0, 16)

  // Verify ARM64 SwiftUI withAnimation + .id("hero-card") flags animation metadata & animKey
  const keyBuf = g.alloc(16); g.put(keyBuf, ...g.pair('hero-card'))
  const selfBuf = g.alloc(16), out = g.alloc(32)
  const origCall = g.call.bind(g)
  let expanded = false
  g.call = (fn, regs) => {
    if (fn === 0x7500) {
      const ref = makeText(g, expanded ? 'Expanded' : 'Compact')
      g.put(selfBuf, ref)
      origCall(idSym, { 0: keyBuf, 1: 0, 2: strMeta, 8: out, 20: selfBuf, 21: 0 })
      const node = g.property(ref)
      node.width = expanded ? 280 : 140
      node.height = expanded ? 96 : 48
      node.opacity = expanded ? 1.0 : 0.4
      node.background = expanded ? '#34c759' : '#007aff'
      return [0n]
    }
    if (fn === 0x7510) {
      expanded = true
      return [0n]
    }
    return origCall(fn, regs)
  }

  const rootMeta = g.frameworkType('AnimatedCard', 0, 16)
  const rootVal = g.alloc(16); g.put(rootVal, 1)
  g.views = [{ meta: rootMeta, type: { name: 'AnimatedCard' }, body: 0x7500, value: rootVal }]
  g.render()
  const frame0Tree = structuredClone(g.tree)
  assert.equal(frame0Tree[0].elements[0].animKey, 'hero-card')
  assert.equal(frame0Tree[0].animation, undefined)

  // Trigger withAnimation(.default) { expanded = true } and re-render via real SwiftUI refresh/advance
  const [animHandle] = origCall(defaultAnimSym, { 21: 0 })
  origCall(withAnimSym, { 0: Number(animHandle), 1: 0x7510, 2: 0, 8: out, 21: 0 })
  g.clearMemo()
  g.refresh()
  const frame1Tree = structuredClone(g.tree)
  assert.ok(frame1Tree[0].animation, 'withAnimation should flag animation metadata on rendered tree')
  assert.equal(frame1Tree[0].animation.durationMs, 220)
  assert.equal(frame1Tree[0].elements[0].animKey, 'hero-card')
  assert.equal(frame1Tree[0].elements[0].width, 280)

  // Drive frame-to-frame Canvas interpolation with controlled clock (reduceMotion = false)
  let nowMs = 1000
  const ui = loadUI(() => nowMs)
  const { paint, rec } = makePaint(ui.Paint, phone)
  let animateCalls = 0
  const drawFrame = (tree, reduceMotion = false) => {
    rec.boxes.length = 0
    rec.texts.length = 0
    animateCalls = 0
    ui.iosScene({
      paint,
      scene: { tree, colors: [], reduceMotion },
      images: {}, scroll: 0, dark: false,
      repaint() {},
      animate() { animateCalls++ },
      activate() {},
    })
  }

  // t = 1000ms: initial mount establishes baseline snapshot
  drawFrame(frame0Tree, false)
  const box0 = rec.boxes.find(b => b.color === '#007aff')
  assert.ok(box0 && Math.abs(box0.w - 140) < 0.5 && Math.abs(box0.h - 48) < 0.5)
  assert.ok(Math.abs(box0.alpha - 0.4) < 0.02)
  assert.equal(animateCalls, 0)

  // t = 1000ms: withAnimation transition starts -> at t=0 starts from initial bounds/opacity/bg and requests frame
  drawFrame(frame1Tree, false)
  const boxStart = rec.boxes.find(b => Math.abs(b.w - 140) < 1 && Math.abs(b.h - 48) < 1)
  assert.ok(boxStart, 'at t=0ms animated box starts from prior bounds (140x48)')
  assert.ok(Math.abs(boxStart.alpha - 0.4) < 0.02, 'at t=0ms animated opacity starts at 0.4')
  assert.ok(animateCalls > 0, 'in-flight animation requests next frame')

  // t = 1110ms (110/220 = 0.5 -> cubic-out e = 1 - 0.5^3 = 0.875)
  nowMs = 1110
  drawFrame(frame1Tree, false)
  const e = ui.easeOutCubic(0.5)
  assert.ok(Math.abs(e - 0.875) < 1e-6)
  const expectedW = 140 + (280 - 140) * e // 262.5
  const expectedH = 48 + (96 - 48) * e    // 90
  const expectedOp = 0.4 + (1.0 - 0.4) * e // 0.925
  const expectedBg = ui.lerpColor('#007aff', '#34c759', e)
  const boxMid = rec.boxes.find(b => b.color === expectedBg)
  assert.ok(boxMid, `expected interpolated background ${expectedBg}, got ${rec.boxes.map(b => b.color).join(', ')}`)
  assert.ok(Math.abs(boxMid.w - expectedW) < 0.5, `expected interpolated w=${expectedW}, got ${boxMid.w}`)
  assert.ok(Math.abs(boxMid.h - expectedH) < 0.5, `expected interpolated h=${expectedH}, got ${boxMid.h}`)
  assert.ok(Math.abs(boxMid.alpha - expectedOp) < 0.02, `expected interpolated alpha=${expectedOp}, got ${boxMid.alpha}`)
  assert.ok(animateCalls > 0, 'still animating at t=110ms')

  // t = 1230ms (past 220ms -> completed, exact final target, stops requesting frames)
  nowMs = 1230
  drawFrame(frame1Tree, false)
  const boxEnd = rec.boxes.find(b => b.color === '#34c759' && Math.abs(b.w - 280) < 0.5 && Math.abs(b.h - 96) < 0.5)
  assert.ok(boxEnd, 'at t>=220ms box settles to exact final bounds & background')
  assert.ok(Math.abs(boxEnd.alpha - 1.0) < 0.02)
  assert.equal(animateCalls, 0, 'completed animation stops requesting frames')

  // reduceMotion = true: snaps immediately on first transition frame with ZERO animate calls
  const { paint: rmPaint, rec: rmRec } = makePaint(ui.Paint, phone)
  let rmAnimCalls = 0
  const drawRM = tree => {
    rmRec.boxes.length = 0
    rmAnimCalls = 0
    ui.iosScene({
      paint: rmPaint,
      scene: { tree, colors: [], reduceMotion: true },
      images: {}, scroll: 0, dark: false,
      repaint() {},
      animate() { rmAnimCalls++ },
      activate() {},
    })
  }
  nowMs = 2000
  drawRM(frame0Tree)
  drawRM(frame1Tree)
  const rmBox = rmRec.boxes.find(b => b.color === '#34c759' && Math.abs(b.w - 280) < 0.5 && Math.abs(b.h - 96) < 0.5)
  assert.ok(rmBox, 'reduceMotion=true must snap immediately to target bounds & background')
  assert.ok(Math.abs(rmBox.alpha - 1.0) < 0.02, 'reduceMotion=true must snap immediately to target opacity')
  assert.equal(rmAnimCalls, 0, 'reduceMotion=true must not schedule animation frames')
})

// 6. Edge Cases: HStack Interactive Buttons, PageTabViewStyle(.never) Left Swipe, and Animated Container Interpolation
test('HStack interactive buttons register independent horizontal hit targets, PageTabViewStyle(.never) hides dots while supporting left swipe, and animated containers interpolate cleanly', t => {
  const ui = loadUI(() => 1000)
  const { paint, rec } = makePaint(ui.Paint, phone)
  const clicked = []

  // HStack with 3 side-by-side buttons
  ui.iosScene({
    paint,
    scene: {
      tree: [{
        type: 'ToolbarDemo',
        elements: [{
          kind: 'container',
          layout: 'hstack',
          alignment: 'center',
          spacing: 10,
          children: [
            { kind: 'button', text: 'First', action: 101, style: 'BorderedProminentButtonStyle' },
            { kind: 'spacer', spacer: true, minLength: 8 },
            { kind: 'button', text: 'Second', action: 102 },
            { kind: 'button', text: 'Third', action: 103 },
          ],
        }],
      }],
      colors: [],
    },
    images: {}, scroll: 0, dark: false, repaint() {},
    activate: id => clicked.push(id),
  })

  const b1 = paint.controls.find(c => c.label === 'First')
  const b2 = paint.controls.find(c => c.label === 'Second')
  const b3 = paint.controls.find(c => c.label === 'Third')
  assert.ok(b1 && b2 && b3, 'all 3 HStack buttons should register hit targets')
  assert.ok(Math.abs(b1.y - b2.y) < 1 && Math.abs(b2.y - b3.y) < 1, 'buttons share horizontal row Y')
  assert.ok(b1.x < b2.x && b2.x < b3.x, 'buttons appear left-to-right')
  b1.perform(); b2.perform(); b3.perform()
  assert.deepEqual(clicked, [101, 102, 103])

  // PageTabViewStyle(indexDisplayMode: .never) hides dots while supporting horizontal swipe left -> next page
  const { paint: p2, rec: r2 } = makePaint(ui.Paint, phone)
  const rows2 = new Map()
  const swiped = []
  ui.iosScene({
    paint: p2,
    scene: {
      tree: [{
        type: 'HiddenDotsPager',
        elements: [
          { kind: 'text', text: 'Page Zero' },
          {
            kind: 'tabbar',
            style: 'page',
            indexDisplayMode: 'never',
            selectedIndex: 0,
            pageCount: 2,
            action: 201,
            trailing: [{ kind: 'button', text: 'Next Page', action: 202 }],
            trailingFullSwipe: true,
            children: [
              { kind: 'button', text: 'Page 1', action: 201, selected: true },
              { kind: 'button', text: 'Page 2', action: 202, selected: false },
            ],
          },
        ],
      }],
      colors: [],
    },
    images: {}, scroll: 0, dark: true, repaint() {},
    activate: id => swiped.push(id),
    row: node => rows2.set(p2.controls.at(-1), node),
  })
  const dots = r2.boxes.filter(b => (Math.abs(b.w - 9) < 0.2 || Math.abs(b.w - 7) < 0.2) && b.w === b.h)
  assert.equal(dots.length, 0, 'indexDisplayMode=.never must hide indicator dots')
  const gestures = new ui.IOSGestures({
    controls: () => p2.controls,
    scroll: () => 0,
    pan() {},
    repaint() {},
    activate: id => swiped.push(id),
    refresh() {},
    back() {},
  })
  for (const [hit, row] of rows2) gestures.rows.set(hit, row)
  gestures.touch('down', { x: 350, y: 350 })
  gestures.touch('move', { x: 180, y: 350 })
  gestures.touch('move', { x: 30, y: 350 })
  gestures.touch('up', { x: 30, y: 350 })
  assert.deepEqual(swiped, [202], 'left horizontal swipe should activate next page even with hidden dots')

  // Structured container with animKey interpolates bounds, opacity, and background smoothly
  let now = 5000
  const animUI = loadUI(() => now)
  const { paint: ap, rec: ar } = makePaint(animUI.Paint, phone)
  const makeScene = (expanded, seq) => ({
    tree: [{
      type: 'AnimContainer',
      ...(seq ? { animation: { seq, durationMs: 220 } } : {}),
      elements: [{
        kind: 'container',
        layout: 'hstack',
        animKey: 'pill-bar',
        width: expanded ? 320 : 160,
        height: expanded ? 72 : 44,
        opacity: expanded ? 1.0 : 0.5,
        background: expanded ? '#ff9500' : '#5856d6',
        cornerRadius: 12,
        children: [
          { kind: 'text', text: 'Status' },
          { kind: 'spacer', spacer: true },
          { kind: 'text', text: expanded ? 'On' : 'Off' },
        ],
      }],
    }],
    colors: [],
  })
  animUI.iosScene({ paint: ap, scene: makeScene(false, 0), images: {}, scroll: 0, dark: false, repaint() {}, animate() {}, activate() {} })
  ar.boxes.length = 0
  animUI.iosScene({ paint: ap, scene: makeScene(true, 1), images: {}, scroll: 0, dark: false, repaint() {}, animate() {}, activate() {} })
  now = 5110 // t = 0.5 -> e = 0.875
  ar.boxes.length = 0
  animUI.iosScene({ paint: ap, scene: makeScene(true, 1), images: {}, scroll: 0, dark: false, repaint() {}, animate() {}, activate() {} })
  const midColor = animUI.lerpColor('#5856d6', '#ff9500', animUI.easeOutCubic(0.5))
  const midBox = ar.boxes.find(b => b.color === midColor)
  assert.ok(midBox, 'expected interpolated container background color')
  assert.ok(Math.abs(midBox.w - (160 + 160 * 0.875)) < 0.5)
  assert.ok(Math.abs(midBox.h - (44 + 28 * 0.875)) < 0.5)
  assert.ok(Math.abs(midBox.alpha - (0.5 + 0.5 * 0.875)) < 0.02)
})
