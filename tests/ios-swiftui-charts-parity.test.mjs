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
      export { iosSheet } from './web/ios-modal'
      export { iosMenu } from './web/ios-menu'
      export { iosContentBar } from './web/ios-content'
    `,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: 'iife',
  globalName: 'ui',
  write: false,
})

function loadUI() {
  const realm = {
    Date: class extends Date { constructor() { super(2026, 11, 26, 10, 30) } },
    performance: { now: () => 1000 },
    Path2D: class { constructor(path) { this.path = path } },
    Image: class { complete = true; naturalWidth = 96; naturalHeight = 96 },
    document: { fonts: { addEventListener() {} } },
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

function regs(g, map) {
  for (const [k, v] of Object.entries(map)) g.reg(+k, BigInt(v))
}

function makeText(g, text) {
  const [w0, w1] = g.pair(text)
  const sym = g.symbol('_$s7SwiftUI4TextV_9tableName6bundle7commentAcA18LocalizedStringKeyV_SSSgSo8NSBundleCSgs06StaticI0VSgtcfC')
  const [r0] = g.call(sym, { 0: w0, 1: w1, 2: 0, 3: 0, 21: 0 })
  return Number(r0)
}

function makePlottable(g, label, valPtr, valMeta) {
  const [l0, l1] = g.pair(label)
  const out = g.alloc(16)
  const sym = g.symbol('_$s6Charts14PlottableValueV5valueyACyxG7SwiftUI18LocalizedStringKeyV_xtFZ')
  g.call(sym, { 0: l0, 1: l1, 2: 0, 3: 0, 4: valPtr, 5: valMeta, 8: out, 21: 0 })
  return out
}

function createRecorder(width = 393, height = 852) {
  const fills = [], strokes = [], lines = [], texts = [], boxes = [], arcs = [], clips = [], gradients = []
  const pixels = new Map() // sparse painted pixel map for non-blank raster verification
  const markRegion = (x, y, w, h, color) => {
    const x0 = Math.max(0, Math.floor(x)), y0 = Math.max(0, Math.floor(y))
    const x1 = Math.min(width, Math.ceil(x + w)), y1 = Math.min(height, Math.ceil(y + h))
    const stepX = Math.max(1, Math.floor((x1 - x0) / 8))
    const stepY = Math.max(1, Math.floor((y1 - y0) / 8))
    for (let py = y0; py < y1; py += stepY) {
      for (let px = x0; px < x1; px += stepX) pixels.set(px + ',' + py, color)
    }
  }
  let state = {
    font: '10px sans-serif', fillStyle: '#000', strokeStyle: '#000', lineWidth: 1,
    lineCap: 'butt', lineJoin: 'miter', textAlign: 'start', textBaseline: 'alphabetic',
    globalAlpha: 1, shadowBlur: 0, shadowOffsetX: 0, shadowOffsetY: 0, shadowColor: 'rgba(0,0,0,0)',
  }
  const stack = []
  let currentPath = null
  const ctx = {
    canvas: { width, height },
    get font() { return state.font }, set font(v) { state.font = v },
    get fillStyle() { return state.fillStyle }, set fillStyle(v) { state.fillStyle = v },
    get strokeStyle() { return state.strokeStyle }, set strokeStyle(v) { state.strokeStyle = v },
    get lineWidth() { return state.lineWidth }, set lineWidth(v) { state.lineWidth = v },
    get lineCap() { return state.lineCap }, set lineCap(v) { state.lineCap = v },
    get lineJoin() { return state.lineJoin }, set lineJoin(v) { state.lineJoin = v },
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
    quadraticCurveTo(cpx, cpy, x, y) { currentPath?.ops.push({ op: 'quadraticCurveTo', cpx, cpy, x, y }) },
    arc(x, y, r, start, end) { currentPath?.ops.push({ op: 'arc', x, y, r, start, end }) },
    clip() { clips.push({ ops: currentPath?.ops ? [...currentPath.ops] : [] }) },
    fillRect(x, y, w, h) {
      fills.push({ x, y, w, h, color: state.fillStyle, alpha: state.globalAlpha })
      markRegion(x, y, w, h, String(state.fillStyle))
    },
    fill(pathOrRule) {
      const ops = currentPath?.ops ? [...currentPath.ops] : []
      fills.push({ path: pathOrRule, ops, color: state.fillStyle, alpha: state.globalAlpha })
      for (const op of ops) {
        if (op.op === 'rect' || op.op === 'roundRect') markRegion(op.x, op.y, op.w, op.h, String(state.fillStyle))
        else if (op.op === 'arc') markRegion(op.x - op.r, op.y - op.r, op.r * 2, op.r * 2, String(state.fillStyle))
        else if (op.op === 'moveTo' || op.op === 'lineTo') markRegion(op.x, op.y, 2, 2, String(state.fillStyle))
      }
    },
    stroke(path) {
      const ops = path ? [] : (currentPath?.ops ? [...currentPath.ops] : [])
      strokes.push({ path, ops, color: state.strokeStyle, lineWidth: state.lineWidth, alpha: state.globalAlpha })
      for (const op of ops) {
        if (op.op === 'arc') {
          arcs.push({ x: op.x, y: op.y, r: op.r, start: op.start, end: op.end, color: state.strokeStyle, lineWidth: state.lineWidth, alpha: state.globalAlpha })
          markRegion(op.x - op.r, op.y - op.r, op.r * 2, op.r * 2, String(state.strokeStyle))
        } else if (op.op === 'moveTo' || op.op === 'lineTo') {
          markRegion(op.x, op.y, 2, 2, String(state.strokeStyle))
        }
      }
      if (ops.length === 2 && ops[0].op === 'moveTo' && ops[1].op === 'lineTo') {
        lines.push({ x1: ops[0].x, y1: ops[0].y, x2: ops[1].x, y2: ops[1].y, color: state.strokeStyle, width: state.lineWidth, alpha: state.globalAlpha })
      }
    },
    measureText(s) {
      const size = Number(state.font.match(/([\d.]+)px/)?.[1]) || 14
      return { width: Array.from(String(s)).length * size * 0.55 }
    },
    fillText(text, x, y, maxWidth) {
      texts.push({ text, x, y, maxWidth, align: state.textAlign, color: state.fillStyle, font: state.font, alpha: state.globalAlpha })
      markRegion(x, y - 6, Math.max(8, String(text).length * 6), 12, String(state.fillStyle))
    },
    createLinearGradient(x0, y0, x1, y1) {
      const stops = []
      const grad = { kind: 'linearGradient', x0, y0, x1, y1, stops, addColorStop(t, c) { stops.push([t, c]) } }
      gradients.push(grad)
      return grad
    },
    drawImage() {},
  }
  return { ctx, fills, strokes, lines, texts, boxes, arcs, clips, gradients, pixels, depth: () => stack.length, alpha: () => state.globalAlpha }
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

// 1. Visual Modifiers Capture (ARM64 SwiftUI ABI)
test('SwiftUI visual modifiers capture padding, frame, flex frame, foregroundStyle/tint, background, cornerRadius, clipShape, fontWeight, and opacity', t => {
  const g = fixture(t)
  const out = g.alloc(64)
  const selfSlot = g.alloc(32)
  const styleSlot = g.alloc(16)
  const shapeSlot = g.alloc(32)

  // Colors & Weights
  const red = Number(g.call(g.symbol('_$s7SwiftUI5ColorV3redACvgZ'))[0])
  const blue = Number(g.call(g.symbol('_$s7SwiftUI5ColorV4blueACvgZ'))[0])
  const orange = Number(g.call(g.symbol('_$s7SwiftUI5ColorV6orangeACvgZ'))[0])
  const green = Number(g.call(g.symbol('_$s7SwiftUI5ColorV5greenACvgZ'))[0])
  assert.equal(g.property(red), '#ff3b30')
  assert.equal(g.property(blue), '#007aff')

  g.dispatch('_$s7SwiftUI4FontV6WeightV5lightAEvgZ')
  assert.ok(Math.abs(g.double(0) - (-0.4)) < 1e-6)
  const wLight = f64Bits(g.double(0))
  g.dispatch('_$s7SwiftUI4FontV6WeightV6mediumAEvgZ')
  assert.ok(Math.abs(g.double(0) - 0.23) < 1e-6)
  const wMed = f64Bits(g.double(0))
  g.dispatch('_$s7SwiftUI4FontV6WeightV8semiboldAEvgZ')
  assert.ok(Math.abs(g.double(0) - 0.30) < 1e-6)
  const wSemi = f64Bits(g.double(0))
  g.dispatch('_$s7SwiftUI4FontV6WeightV4boldAEvgZ')
  assert.ok(Math.abs(g.double(0) - 0.40) < 1e-6)
  const wBold = f64Bits(g.double(0))

  // Create Text("Badge") and chain visual modifiers on it
  const textRef = makeText(g, 'Badge')
  g.put(selfSlot, textRef)

  // .padding(.horizontal, 14).padding(.vertical, 8)
  const padSym = g.symbol('_$s7SwiftUI4ViewPAAE7paddingyQrAA4EdgeO3SetV_12CoreGraphics7CGFloatVSgtF')
  g.call(padSym, { 0: 10, 1: f64Bits(14), 2: 0, 8: out, 20: selfSlot, 21: 0 })
  g.call(padSym, { 0: 5, 1: f64Bits(8), 2: 0, 8: out, 20: selfSlot, 21: 0 })

  // .frame(width: 220, height: 54, alignment: .leading)
  const frameSym = g.symbol('_$s7SwiftUI4ViewPAAE5frame5width6height9alignmentQr12CoreGraphics7CGFloatVSg_AjA9AlignmentVtF')
  g.call(frameSym, { 0: f64Bits(220), 1: 0, 2: f64Bits(54), 3: 0, 4: 1, 5: 0, 8: out, 20: selfSlot, 21: 0 })

  // .foregroundStyle(Color.red)
  g.put(styleSlot, red)
  g.call(g.symbol('_$s7SwiftUI4ViewPAAE15foregroundStyleyQrqd__AA05ShapeE0Rd__lF'), { 0: styleSlot, 8: out, 20: selfSlot, 21: 0 })

  // .tint(Color.orange)
  g.put(styleSlot, orange)
  g.call(g.symbol('_$s7SwiftUI4ViewPAAE4tintyQrqd__SgAA10ShapeStyleRd__lF'), { 0: styleSlot, 8: out, 20: selfSlot, 21: 0 })

  // RoundedRectangle(cornerRadius: 14) + .background(Color.blue, in: RoundedRectangle(cornerRadius: 14))
  g.double(0, 14)
  g.call(g.symbol('_$s7SwiftUI16RoundedRectangleV12cornerRadius5styleAC12CoreGraphics7CGFloatV_AA0C11CornerStyleOtcfC'), { 0: 0, 8: shapeSlot, 21: 0 })
  g.put(styleSlot, blue)
  const rrMeta = g.frameworkType('RoundedRectangle', 0, 24)
  g.call(g.symbol('_$s7SwiftUI4ViewPAAE10background_2in9fillStyleQrqd___qd_0_AA04FillF0VtAA05ShapeF0Rd__AA0I0Rd_0_r0_lF'),
    { 0: styleSlot, 1: shapeSlot, 2: 0, 3: 0, 4: 0, 5: rrMeta, 8: out, 20: selfSlot, 21: 0 })

  // .fontWeight(.semibold)
  g.call(g.symbol('_$s7SwiftUI4ViewPAAE10fontWeightyQrAA4FontV0E0VSgF'), { 0: wSemi, 1: 0, 8: out, 20: selfSlot, 21: 0 })

  // .opacity(0.75)
  g.double(0, 0.75)
  g.call(g.symbol('_$s7SwiftUI4ViewPAAE7opacityyQrSdF'), { 8: out, 20: selfSlot, 21: 0 })

  const badge = g.page.elements[0]
  assert.deepEqual(badge.padding, { top: 8, leading: 14, bottom: 8, trailing: 14 })
  assert.equal(badge.width, 220)
  assert.equal(badge.height, 54)
  assert.equal(badge.frameAlignment, 'leading')
  assert.equal(badge.color, '#ff3b30')
  assert.equal(badge.tint, '#ff9500')
  assert.equal(badge.background, '#007aff')
  assert.equal(badge.clipShape, 'roundedRect')
  assert.equal(badge.cornerRadius, 14)
  assert.equal(badge.fontWeight, 'semibold')
  assert.equal(badge.font.family, 'system-SemiBold')
  assert.equal(badge.opacity, 0.75)

  // Flex frame + clipShape(Capsule) + light weight
  const pillRef = makeText(g, 'Pill')
  g.put(selfSlot, pillRef)
  const flexSym = g.symbol('_$s7SwiftUI4ViewPAAE5frame8minWidth05idealF003maxF00E6Height0gI00hI09alignmentQr12CoreGraphics7CGFloatVSg_A5oA9AlignmentVtF')
  const sp = g.alloc(128)
  g.reg('SP', BigInt(sp))
  // parameter(8..13): idealHeight=(nil), maxHeight=(80), alignment=(2=trailing, 0)
  g.put(sp, 0, 1, f64Bits(80), 0, 2, 0)
  g.call(flexSym, {
    0: f64Bits(120), 1: 0,           // minWidth: 120
    2: 0, 3: 1,                      // idealWidth: nil
    4: f64Bits(Infinity), 5: 0,      // maxWidth: .infinity
    6: f64Bits(44), 7: 0,            // minHeight: 44
    8: out, 20: selfSlot, 21: 0,
  })
  const capsuleMeta = g.frameworkType('Capsule', 0, 8)
  g.call(g.symbol('_$s7SwiftUI4ViewPAAE9clipShape_5styleQrqd___AA9FillStyleVtAA0E0Rd__lF'), { 0: 0, 1: 0, 2: 0, 3: capsuleMeta, 8: out, 20: selfSlot, 21: 0 })
  g.call(g.symbol('_$s7SwiftUI4ViewPAAE10fontWeightyQrAA4FontV0E0VSgF'), { 0: wLight, 1: 0, 8: out, 20: selfSlot, 21: 0 })
  g.call(g.symbol('_$s7SwiftUI4ViewPAAE15foregroundColoryQrAA5ColorVSgF'), { 0: green, 8: out, 20: selfSlot, 21: 0 })

  const pill = g.page.elements[1]
  assert.equal(pill.minWidth, 120)
  assert.equal(pill.maxWidth, 'infinity')
  assert.equal(pill.minHeight, 44)
  assert.equal(pill.maxHeight, 80)
  assert.equal(pill.frameAlignment, 'trailing')
  assert.equal(pill.clipShape, 'capsule')
  assert.equal(pill.fontWeight, 'light')
  assert.equal(pill.color, '#34c759')

  // Circle clipShape + cornerRadius + medium & bold Text.fontWeight
  const dotRef = makeText(g, 'Bold Label')
  g.put(selfSlot, dotRef)
  g.call(g.symbol('_$s7SwiftUI4TextV10fontWeightyAcA4FontV0E0VSgF'), { 0: wBold, 1: 0, 2: dotRef, 3: 0, 4: 0, 5: 0, 21: 0 })
  g.double(0, 18)
  g.call(g.symbol('_$s7SwiftUI4ViewPAAE12cornerRadius_11antialiasedQr12CoreGraphics7CGFloatV_SbtF'), { 0: 1, 8: out, 20: selfSlot, 21: 0 })
  const dot = g.page.elements[2]
  assert.equal(dot.fontWeight, 'bold')
  assert.equal(dot.cornerRadius, 18)

  const medRef = makeText(g, 'Medium')
  g.put(selfSlot, medRef)
  g.call(g.symbol('_$s7SwiftUI4ViewPAAE10fontWeightyQrAA4FontV0E0VSgF'), { 0: wMed, 1: 0, 8: out, 20: selfSlot, 21: 0 })
  const circleMeta = g.frameworkType('Circle', 0, 1)
  g.call(g.symbol('_$s7SwiftUI4ViewPAAE9clipShape_5styleQrqd___AA9FillStyleVtAA0E0Rd__lF'), { 0: 0, 1: 0, 2: 0, 3: circleMeta, 8: out, 20: selfSlot, 21: 0 })
  const med = g.page.elements[3]
  assert.equal(med.fontWeight, 'medium')
  assert.equal(med.clipShape, 'circle')
})

// 2. Visual Modifiers Draw Verification
test('Visual modifiers paint padding, frame, foregroundStyle/tint, background, cornerRadius/clipShape, fontWeight, and opacity cleanly', () => {
  const { Paint, iosScene } = loadUI()
  const { paint, rec } = makePaint(Paint, phone)
  iosScene({
    paint,
    scene: {
      tree: [{
        type: 'StyledRoot',
        elements: [
          {
            kind: 'text', text: 'Hero Card', color: '#ff3b30', background: '#1c1c1e',
            cornerRadius: 16, clipShape: 'roundedRect', fontWeight: 'bold',
            padding: { top: 14, leading: 20, bottom: 14, trailing: 20 },
            width: 240, height: 68, frameAlignment: 'center', opacity: 0.8,
          },
          {
            kind: 'text', text: 'Light Caption', color: '#34c759', fontWeight: 'light',
            background: '#eef6ee', clipShape: 'capsule', height: 40,
          },
          {
            kind: 'button', text: 'Tinted CTA', action: 10, style: 'BorderedProminentButtonStyle',
            tint: '#ff9500', cornerRadius: 12,
          },
          {
            kind: 'toggle', text: 'Custom Switch', action: 11, selected: true, tint: '#af52de',
          },
        ],
      }],
      colors: [],
    },
    images: {}, scroll: 0, dark: false, repaint() {}, activate() {},
  })

  // Balanced canvas state
  assert.equal(rec.depth(), 0)
  assert.equal(rec.alpha(), 1)

  // Card background + frame width=240, height=68, cornerRadius=16, opacity=0.8
  const cardBg = rec.boxes.find(b => b.color === '#1c1c1e' && Math.abs(b.w - 240) < 0.5 && Math.abs(b.h - 68) < 0.5)
  assert.ok(cardBg, 'expected framed 240x68 dark card box')
  assert.equal(cardBg.r, 16)
  assert.ok(Math.abs(cardBg.alpha - 0.8) < 0.02)

  // Capsule background (r = h/2 = 20)
  const capsuleBg = rec.boxes.find(b => b.color === '#eef6ee' && Math.abs(b.h - 40) < 0.5)
  assert.ok(capsuleBg, 'expected capsule box')
  assert.equal(capsuleBg.r, 20)

  // Clip shapes invoked
  assert.ok(rec.clips.some(c => c.ops.some(o => o.op === 'roundRect' && o.r === 16)), 'expected roundedRect clip')
  assert.ok(rec.clips.some(c => c.ops.some(o => o.op === 'roundRect' && o.r === 20)), 'expected capsule clip')

  // Foreground colors & font weights
  const heroText = rec.texts.find(t => t.text.includes('Hero Card'))
  assert.ok(heroText, 'expected Hero Card text')
  assert.equal(heroText.color, '#ff3b30')
  assert.match(heroText.font, /\b700\b/)

  const lightText = rec.texts.find(t => t.text.includes('Light Caption'))
  assert.ok(lightText, 'expected Light Caption text')
  assert.equal(lightText.color, '#34c759')
  assert.match(lightText.font, /\b300\b/)

  // Tinted prominent button & tinted switch
  assert.ok(rec.boxes.some(b => b.color === '#ff9500' && b.r === 12), 'expected tinted prominent button')
  assert.ok(rec.boxes.some(b => b.color === '#af52de' && Math.abs(b.w - 51) < 0.5 && Math.abs(b.h - 31) < 0.5), 'expected purple-tinted switch track')
})

// 3. Interactive SwiftUI ColorPicker: render + swatch popover + state update
test('Interactive SwiftUI ColorPicker renders color well, opens swatch popover, and updates bound Color state', t => {
  const g = fixture(t)
  const colorStateId = g.alloc(8)
  const colorStorage = g.alloc(16)
  const colorMeta = g.frameworkType('Color', 0, 8)
  const initialColor = g.color('#34c759')
  g.put(colorStorage, initialColor)
  g.states.set(colorStateId, { id: colorStateId, view: 0, type: colorMeta, value: colorStorage })

  const colorPickerSym = g.symbol('_$s7SwiftUI11ColorPickerVA2A4TextVRszrlE_9selection15supportsOpacityACyAEGAA18LocalizedStringKeyV_AA7BindingVyAA0B0VGSbtcfC')
  const buildView = () => {
    g.page = { type: 'Settings', elements: [] }
    g.tree = [g.page]
    g.actions.clear()
    const [t0, t1] = g.pair('Accent Color')
    const out = g.alloc(32)
    g.call(colorPickerSym, { 0: t0, 1: t1, 2: 0, 3: 0, 4: 0, 5: colorStateId, 6: 0, 7: 1, 8: out, 21: 0 })
  }
  g.refresh = buildView
  g.advance = () => { buildView(); return g.tree }
  buildView()

  const cp = g.page.elements.find(e => e.kind === 'colorpicker')
  assert.ok(cp)
  assert.equal(cp.text, 'Accent Color')
  assert.equal(cp.color, '#34c759')

  // Render ColorPicker row in iosScene and verify circular well + rainbow ring + hit target
  const { Paint, iosScene, iosMenu } = loadUI()
  const { paint, rec } = makePaint(Paint, phone)
  const activations = []
  iosScene({
    paint,
    scene: { tree: g.tree, colors: g.colors },
    images: {}, scroll: 0, dark: false, repaint() {},
    activate: id => activations.push(id),
  })
  assert.ok(rec.texts.some(tx => tx.text === 'Accent Color'), 'ColorPicker label should paint')
  assert.ok(rec.arcs.length >= 8, 'expected 8 rainbow ring arc segments around color well')
  assert.ok(rec.boxes.some(b => b.color === '#34c759' && b.w === 17 && b.h === 17 && b.r === 8.5), 'expected crisp circular green color swatch')
  const hit = paint.controls.find(c => c.label === 'Accent Color')
  assert.ok(hit, 'ColorPicker should register touch hit target')

  // Tapping ColorPicker activates its action -> opens native color swatch menu popover
  hit.perform()
  assert.deepEqual(activations, [cp.action])
  g.activate(cp.action)
  assert.ok(g.menu && g.menu.elements.length === 16, 'tapping ColorPicker should open 16-color swatch popover')
  assert.ok(g.menu.elements.every(el => el.kind === 'colorswatch'))
  const greenSwatch = g.menu.elements.find(el => el.text === 'Green')
  const purpleSwatch = g.menu.elements.find(el => el.text === 'Purple')
  assert.equal(greenSwatch.selected, true)
  assert.equal(purpleSwatch.selected, false)

  // Paint the color swatch popover via iosMenu and verify swatches + checkmark + hit targets
  const { paint: menuPaint, rec: menuRec } = makePaint(Paint, phone)
  const menuActions = []
  iosMenu({
    paint: menuPaint,
    dark: true,
    activate: id => menuActions.push(id),
  }, { items: g.menu.elements, anchor: { x: hit.x, y: hit.y, width: hit.width, height: hit.height }, worker: true, scroll: 0, limit: 0 })
  assert.ok(menuRec.texts.some(tx => tx.text === 'Accent Color'), 'popover header shows picker title')
  assert.ok(menuRec.texts.some(tx => tx.text === 'Green'), 'popover header shows current color name')
  assert.ok(menuRec.boxes.some(b => b.color === '#af52de'), 'popover paints Purple swatch')
  assert.ok(menuRec.boxes.some(b => b.color === '#ff3b30'), 'popover paints Red swatch')
  const purpleHit = menuPaint.controls.find(c => c.label === 'Purple')
  assert.ok(purpleHit, 'Purple swatch should be tappable')

  // Select Purple -> closes menu, updates bound Color state, and re-renders picker with #af52de
  purpleHit.perform()
  assert.deepEqual(menuActions, [purpleSwatch.action])
  g.activate(purpleSwatch.action)
  assert.equal(g.menu, undefined)
  assert.equal(g.property(g.ptr(colorStorage)), '#af52de')
  assert.equal(g.page.elements.find(e => e.kind === 'colorpicker').color, '#af52de')

  // Direct input editing continues to work cleanly too
  g.input(g.page.elements.find(e => e.kind === 'colorpicker').action, '#ff9500')
  assert.equal(g.property(g.ptr(colorStorage)), '#ff9500')
  assert.equal(g.page.elements.find(e => e.kind === 'colorpicker').color, '#ff9500')
})

// 4. TimelineView Periodic Ticks (ABI + Interval Clamping + Re-evaluation + Worker Clock)
test('TimelineView registers bounded periodic tick intervals (>= 100ms) and re-evaluates body on tick', t => {
  let nowMs = 1_700_000_000_000
  const g = fixture(t, { clock: () => nowMs })
  const scheduleBuf = g.alloc(32)
  const out = g.alloc(32)

  // Test sub-100ms clamping via .periodic(from:by: 0.02)
  const periodicSym = g.symbol('_$s7SwiftUI16TimelineSchedulePA2A08PeriodicbC0VRszrlE8periodic4from2byAE10Foundation4DateV_SdtFZ')
  const timelineSym = g.symbol('_$s7SwiftUI12TimelineViewV_7contentACyxq_Gx_q_AA0bC14DefaultContextVctcfC')
  const ctxDateSym = g.symbol('_$s7SwiftUI26TimelineViewDefaultContextV4date10Foundation4DateVvg')

  const observedDates = []
  let bodyCalls = 0
  const dateOut = g.alloc(16)
  const origCall = g.call.bind(g)
  g.call = (fn, r) => {
    if (fn === 0x5555) {
      bodyCalls++
      // Read context.date via TimelineViewDefaultContext.date getter
      origCall(ctxDateSym, { 8: dateOut, 20: r[0], 21: 0 })
      const swiftSec = g.readFloatAt(dateOut, 8)
      observedDates.push(Math.round(swiftSec))
      makeText(g, 'Tick #' + bodyCalls + ' @ ' + Math.round(swiftSec))
      return [0n]
    }
    return origCall(fn, r)
  }

  const runRender = intervalSec => {
    g.page = { type: 'ClockView', elements: [] }
    g.tree = [g.page]
    g.modifiers.length = 0
    g.double(0, 0)
    g.double(1, intervalSec)
    origCall(periodicSym, { 8: scheduleBuf, 21: 0 })
    origCall(timelineSym, { 0: scheduleBuf, 1: 0x5555, 2: 0, 3: 0, 4: 0, 8: out, 21: 0 })
  }

  // 1. Sub-100ms interval (20ms) clamps to >= 100ms
  runRender(0.02)
  assert.equal(g.timelineIntervalMs(), 100, 'sub-100ms periodic schedule must clamp to 100ms')
  assert.equal(bodyCalls, 1)

  // 2. 500ms interval registers 500ms and ticks re-evaluate body with updated clock timestamp
  g.advance = () => { runRender(0.5); return g.tree }
  runRender(0.5)
  assert.equal(g.timelineIntervalMs(), 500)
  const firstText = g.page.elements[0].text

  nowMs += 5000 // advance clock by 5 seconds
  assert.equal(g.tickTimelines(), true)
  const secondText = g.page.elements[0].text
  assert.notEqual(secondText, firstText)
  assert.equal(observedDates.at(-1) - observedDates.at(-2), 5, 'context.date should advance by 5s')
})

test('ios-worker.mjs schedules bounded periodic TimelineView ticks and respects pause/resume/shutdown', async () => {
  const source = await readFile('web/ios-worker.mjs', 'utf8')
  assert.match(source, /function armTimelines\(\)/)
  assert.match(source, /runtime\.timelineIntervalMs/)
  assert.match(source, /Math\.max\(100,Math\.min\(3600000/)
  assert.match(source, /runtime\.tickTimelines/)
  assert.match(source, /pauseMedia\(\)\{settings\.paused=true;cancelFrame\(\);cancelTimeline\(\)\}/)
  assert.match(source, /resumeMedia\(\)\{settings\.paused=false;armTimelines\(\)\}/)
})

// 5. Swift Charts: Capture + Render + Non-Blank Pixel & Axis/Mark Verification (Light & Dark Mode)
test('Swift Charts captures BarMark, LineMark, PointMark, AreaMark series and paints axes, gridlines, legend, and non-blank mark pixels in light & dark mode', t => {
  const g = fixture(t)
  const strMeta = g.frameworkType('SS', 0, 16)
  const dblMeta = g.frameworkType('Sd', 0, 8)
  const intMeta = g.frameworkType('Si', 0, 8)

  const barSym = g.symbol('_$s6Charts7BarMarkV1x1y5width6height8stackingACAA14PlottableValueVyxG_AIyq_GAA0C9DimensionOALAA14MarkStackingVtcAA0G0RzAaOR_r0_lufC')
  const lineSym = g.symbol('_$s6Charts8LineMarkV1x1yACAA14PlottableValueVyxG_AHyq_GtcAA0E0RzAaLR_r0_lufC')
  const pointSym = g.symbol('_$s6Charts9PointMarkV1x1yACAA14PlottableValueVyxG_AHyq_GtcAA0E0RzAaLR_r0_lufC')
  const areaSym = g.symbol('_$s6Charts8AreaMarkV1x1y8stackingACAA14PlottableValueVyxG_AHyq_GAA14MarkStackingVtcAA0E0RzAaMR_r0_lufC')
  const chartSym = g.symbol('_$s6Charts5ChartV7contentACyxGxyXE_tcfC')
  const fgColorSym = g.symbol('_$s6Charts12ChartContentPAAE15foregroundStyleyQrqd__7SwiftUI10ShapeStyleRd__lF')
  const fgSeriesSym = g.symbol('_$s6Charts12ChartContentPAAE15foregroundStyle2byQrqd___tAA9PlottableRd__lF')
  const crSym = g.symbol('_$s6Charts12ChartContentPAAE12cornerRadiusyQr12CoreGraphics7CGFloatVF')
  const interpSym = g.symbol('_$s6Charts12ChartContentPAAE19interpolationMethodyQrAA013InterpolationF0VF')
  const catmullSym = g.symbol('_$s6Charts19InterpolationMethodV10catmullRomACvgZ')

  const orange = Number(g.call(g.symbol('_$s7SwiftUI5ColorV6orangeACvgZ'))[0])
  const green = Number(g.call(g.symbol('_$s7SwiftUI5ColorV5greenACvgZ'))[0])
  const purple = Number(g.call(g.symbol('_$s7SwiftUI5ColorV6purpleACvgZ'))[0])

  const allocStr = s => { const p = g.alloc(16); g.put(p, ...g.pair(s)); return p }
  const allocDbl = v => { const p = g.alloc(8); g.writeFloatAt(p, v, 8); return p }
  const allocInt = v => { const p = g.alloc(8); g.writeInt64At(p, v); return p }

  const origCall = g.call.bind(g)
  const buildChart = (builderId, runBuilder) => {
    const out = g.alloc(16)
    g.call = (fn, r) => fn === builderId ? (runBuilder(), [0n]) : origCall(fn, r)
    try { origCall(chartSym, { 0: builderId, 1: 0, 2: 0, 8: out, 21: 0 }) }
    finally { g.call = origCall }
    return g.page.elements.at(-1)
  }

  // Build Chart 1: Multi-series BarMark with cornerRadius & explicit color
  const barChart = buildChart(0x6001, () => {
    const data = [
      ['Mon', 24, 'iOS'], ['Tue', 42, 'iOS'], ['Wed', 35, 'iOS'], ['Thu', 58, 'iOS'],
      ['Mon', 18, 'Mac'], ['Tue', 31, 'Mac'], ['Wed', 49, 'Mac'], ['Thu', 44, 'Mac'],
    ]
    const markOut = g.alloc(16), modOut = g.alloc(16)
    for (const [day, val, series] of data) {
      const xp = makePlottable(g, 'Day', allocStr(day), strMeta)
      const yp = makePlottable(g, 'Sales', allocInt(val), intMeta)
      origCall(barSym, { 0: xp, 1: yp, 8: markOut, 21: 0 })
      const sp = makePlottable(g, 'Platform', allocStr(series), strMeta)
      origCall(fgSeriesSym, { 0: sp, 8: modOut, 20: markOut, 21: 0 })
      g.double(0, 6)
      origCall(crSym, { 8: modOut, 20: markOut, 21: 0 })
    }
  })

  assert.equal(barChart.kind, 'chart')
  assert.equal(barChart.xLabel, 'Day')
  assert.equal(barChart.yLabel, 'Sales')
  assert.equal(barChart.marks.length, 8)
  assert.deepEqual(barChart.marks[0], { mark: 'bar', x: 'Mon', y: 24, xLabel: 'Day', yLabel: 'Sales', series: 'iOS', cornerRadius: 6 })
  assert.equal(barChart.marks[4].series, 'Mac')

  // Build Chart 2: AreaMark + LineMark (catmullRom) + PointMark combo
  const comboChart = buildChart(0x6002, () => {
    const pts = [['Q1', 12.5], ['Q2', 28.0], ['Q3', 21.5], ['Q4', 46.0]]
    const markOut = g.alloc(16), modOut = g.alloc(16), colSlot = g.alloc(8)
    const [catTag] = origCall(catmullSym, { 8: g.alloc(8), 21: 0 })
    for (const [q, val] of pts) {
      const xp = makePlottable(g, 'Quarter', allocStr(q), strMeta)
      const yp = makePlottable(g, 'Revenue', allocDbl(val), dblMeta)
      origCall(areaSym, { 0: xp, 1: yp, 8: markOut, 21: 0 })
      g.put(colSlot, green)
      origCall(fgColorSym, { 0: colSlot, 8: modOut, 20: markOut, 21: 0 })

      origCall(lineSym, { 0: xp, 1: yp, 8: markOut, 21: 0 })
      g.put(colSlot, orange)
      origCall(fgColorSym, { 0: colSlot, 8: modOut, 20: markOut, 21: 0 })
      origCall(interpSym, { 0: Number(catTag), 8: modOut, 20: markOut, 21: 0 })

      origCall(pointSym, { 0: xp, 1: yp, 8: markOut, 21: 0 })
      g.put(colSlot, purple)
      origCall(fgColorSym, { 0: colSlot, 8: modOut, 20: markOut, 21: 0 })
    }
  })

  assert.equal(comboChart.kind, 'chart')
  assert.equal(comboChart.marks.filter(m => m.mark === 'area').length, 4)
  assert.equal(comboChart.marks.filter(m => m.mark === 'line').length, 4)
  assert.equal(comboChart.marks.filter(m => m.mark === 'point').length, 4)
  assert.equal(comboChart.marks.find(m => m.mark === 'line').interpolation, 'catmullRom')
  assert.equal(comboChart.marks.find(m => m.mark === 'point').color, '#af52de')

  // Render BOTH charts in Light Mode and Dark Mode and verify non-blank pixels, gridlines, axes & marks!
  const { Paint, iosScene } = loadUI()
  for (const dark of [false, true]) {
    const { paint, rec } = makePaint(Paint, phone)
    iosScene({
      paint,
      scene: { tree: [{ type: 'Analytics', elements: [barChart, comboChart] }], colors: [] },
      images: {}, scroll: 0, dark, repaint() {}, activate() {},
    })

    // Non-blank painted pixels with mark colors
    assert.ok(rec.pixels.size > 100, `expected substantial non-blank painted pixels (dark=${dark})`)

    // Gridlines painted
    assert.ok(rec.lines.length >= 8, `expected horizontal gridlines for both charts (dark=${dark})`)

    // X-axis labels & Y-axis ticks & legend labels painted
    const labels = rec.texts.map(tx => tx.text)
    for (const expected of ['Mon', 'Tue', 'Wed', 'Thu', 'Q1', 'Q2', 'Q3', 'Q4', 'iOS', 'Mac', '0']) {
      assert.ok(labels.includes(expected), `missing chart label "${expected}" (dark=${dark})`)
    }
    // Y-axis positive tick labels exist
    assert.ok(labels.some(l => Number(l) >= 40), `expected Y-axis upper tick label (dark=${dark})`)

    // BarMark: 8 rounded bars in Apple light/dark palette
    const barCol0 = dark ? '#0a84ff' : '#007aff'
    const barCol1 = dark ? '#30d158' : '#34c759'
    const bars0 = rec.boxes.filter(b => b.color === barCol0 && b.h > 8)
    const bars1 = rec.boxes.filter(b => b.color === barCol1 && b.h > 8)
    assert.equal(bars0.length, 4, `expected 4 iOS bars (dark=${dark})`)
    assert.equal(bars1.length, 4, `expected 4 Mac bars (dark=${dark})`)
    assert.ok(bars0.every(b => b.r > 0 && b.r <= 6), 'bars should have rounded corners')

    // AreaMark: vertical linear gradient fill
    assert.ok(rec.gradients.length >= 1, `expected vertical gradient fill for AreaMark (dark=${dark})`)
    assert.ok(rec.fills.some(f => f.color?.kind === 'linearGradient'), `expected gradient fill call (dark=${dark})`)

    // LineMark: orange stroke with quadraticCurveTo (catmullRom smoothing)
    const lineStroke = rec.strokes.find(s => s.color === '#ff9500' && s.lineWidth === 2.5)
    assert.ok(lineStroke, `expected 2.5pt orange LineMark stroke (dark=${dark})`)
    assert.ok(lineStroke.ops.some(o => o.op === 'quadraticCurveTo'), 'catmullRom LineMark should use smooth curves')

    // PointMark: 4 purple circular dot markers with card-colored halo stroke
    const pointFills = rec.fills.filter(f => f.color === '#af52de' && f.ops?.some(o => o.op === 'arc' && o.r === 4.5))
    assert.equal(pointFills.length, 4, `expected 4 PointMark circles (dark=${dark})`)
  }
})
