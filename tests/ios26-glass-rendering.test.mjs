import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import { byId, metrics } from '../runtime/devices.mjs'

const { outputFiles } = buildSync({
  stdin: {
    contents: `
      export { Paint, parseCssColor } from './web/paint'
      export { iosScene } from './web/ios-scene'
      export { iosSheet } from './web/ios-modal'
      export { iosContentBar } from './web/ios-content'
      export { iosUIKit } from './web/ios-uikit'
    `,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: 'iife',
  globalName: 'ui',
  write: false,
})

function loadRealm(extra = {}) {
  const realm = {
    Date: class extends Date { constructor() { super(2026, 11, 20, 9, 41) } },
    performance: { now: () => 1000 },
    Path2D: class { constructor(path) { this.path = path } },
    Image: class { complete = true; naturalWidth = 96; naturalHeight = 96 },
    document: { fonts: { addEventListener() {} } },
    ...extra,
  }
  runInNewContext(outputFiles[0].text, realm)
  return realm.ui
}

function createRecorder({ radial = true } = {}) {
  const fills = [], strokes = [], lines = [], texts = [], boxes = [], glassCalls = [], vectors = [], filters = []
  let state = {
    font: '10px sans-serif',
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    shadowColor: 'rgba(0,0,0,0)',
    filter: 'none',
  }
  const stack = []
  let currentPath = null
  const ctx = {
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
    get filter() { return state.filter },
    set filter(v) {
      state.filter = v
      if (v && v !== 'none') filters.push(v)
    },
    imageSmoothingQuality: 'high',
    setTransform() {},
    clearRect() {},
    save() { stack.push({ ...state }) },
    restore() { if (stack.length) state = stack.pop() },
    translate() {},
    scale() {},
    beginPath() { currentPath = { ops: [] } },
    rect(x, y, w, h) { currentPath?.ops.push({ op: 'rect', x, y, w, h }) },
    roundRect(x, y, w, h, r) { currentPath?.ops.push({ op: 'roundRect', x, y, w, h, r }) },
    moveTo(x, y) { currentPath?.ops.push({ op: 'moveTo', x, y }) },
    lineTo(x, y) { currentPath?.ops.push({ op: 'lineTo', x, y }) },
    arc(x, y, r, start, end) { currentPath?.ops.push({ op: 'arc', x, y, r, start, end }) },
    clip() {},
    fillRect(x, y, w, h) { fills.push({ x, y, w, h, color: state.fillStyle, alpha: state.globalAlpha }) },
    fill(pathOrRule) {
      if (pathOrRule && typeof pathOrRule === 'object' && pathOrRule.path) {
        vectors.push({ d: pathOrRule.path, color: state.fillStyle })
      }
      fills.push({ path: pathOrRule, ops: currentPath?.ops, color: state.fillStyle, alpha: state.globalAlpha })
    },
    stroke(path) {
      if (path && typeof path === 'object' && path.path) {
        vectors.push({ d: path.path, color: state.strokeStyle, lineWidth: state.lineWidth })
      }
      strokes.push({ path, ops: path ? undefined : currentPath?.ops, color: state.strokeStyle, lineWidth: state.lineWidth, alpha: state.globalAlpha })
      const ops = path ? [] : (currentPath?.ops || [])
      if (ops.length === 2 && ops[0].op === 'moveTo' && ops[1].op === 'lineTo') {
        lines.push({ x1: ops[0].x, y1: ops[0].y, x2: ops[1].x, y2: ops[1].y, color: state.strokeStyle, width: state.lineWidth })
      }
    },
    measureText(s) {
      const size = Number(state.font.match(/([\d.]+)px/)?.[1]) || 14
      return { width: Array.from(s).length * size * 0.55 }
    },
    fillText(text, x, y, maxWidth) {
      texts.push({ text, x, y, maxWidth, align: state.textAlign, color: state.fillStyle, font: state.font, alpha: state.globalAlpha })
    },
    createLinearGradient(x0, y0, x1, y1) {
      const stops = []
      return { kind: 'linear', x0, y0, x1, y1, stops, addColorStop(t, c) { stops.push([t, c]) } }
    },
    ...(radial ? {
      createRadialGradient(x0, y0, r0, x1, y1, r1) {
        const stops = []
        return { kind: 'radial', x0, y0, r0, x1, y1, r1, stops, addColorStop(t, c) { stops.push([t, c]) } }
      },
    } : {}),
    drawImage() {},
  }
  return { ctx, fills, strokes, lines, texts, boxes, glassCalls, vectors, filters, depth: () => stack.length }
}

function makePaint(Paint, display, recorderOpts) {
  const rec = createRecorder(recorderOpts)
  const paint = new Paint({ getContext: () => rec.ctx }, display)
  const origGlass = paint.glass.bind(paint)
  paint.glass = (x, y, w, h, r, dark, elevation, opts) => {
    rec.glassCalls.push({ x, y, w, h, r, dark, elevation, opts })
    origGlass(x, y, w, h, r, dark, elevation, opts)
  }
  const origBox = paint.box.bind(paint)
  paint.box = (x, y, w, h, r, color, stroke) => {
    rec.boxes.push({ x, y, w, h, r, color, stroke })
    origBox(x, y, w, h, r, color, stroke)
  }
  return { paint, rec }
}

const phone = metrics(byId.get('iphone-15'))

test('Paint.glass() supports regular, clear, and identity styles with distinct backdrop filters and translucency', () => {
  class FakeCanvas {
    width = phone.px
    height = phone.py
    constructor(ctx) { this._ctx = ctx }
    getContext() { return this._ctx }
  }
  const scratchRec = createRecorder()
  const { Paint } = loadRealm({
    HTMLCanvasElement: FakeCanvas,
    document: {
      fonts: { addEventListener() {} },
      createElement() { return new FakeCanvas(scratchRec.ctx) },
    },
  })

  // Regular glass (both 7-arg backward-compatible call and explicit style: 'regular')
  const regRec = createRecorder()
  const regPaint = new Paint(new FakeCanvas(regRec.ctx), phone)
  regPaint.glass(20, 100, 200, 48, 24, true, 1)
  assert.ok(regRec.filters.some(f => f.includes('blur(14px)') && f.includes('saturate(185%)')),
    `expected regular blur(14px) saturate(185%), got ${JSON.stringify(regRec.filters)}`)
  const regFillGrad = regRec.fills.find(f => f.color?.kind === 'linear' && f.color.stops.length === 3)
  assert.ok(regFillGrad)
  assert.equal(regFillGrad.color.stops[1][1], 'rgba(34,34,38,0.58)')
  const regRim = regRec.strokes.find(s => s.color?.kind === 'linear')
  assert.equal(regRim.color.stops[0][1], 'rgba(255,255,255,0.36)')

  // Clear glass (dark & light)
  const clearDarkRec = createRecorder()
  const clearDarkPaint = new Paint(new FakeCanvas(clearDarkRec.ctx), phone)
  clearDarkPaint.glass(20, 100, 200, 48, 24, true, 1, { style: 'clear' })
  assert.ok(clearDarkRec.filters.some(f => f === 'blur(8px) saturate(155%) brightness(1.08)'),
    `expected clear backdrop filter, got ${JSON.stringify(clearDarkRec.filters)}`)
  const clearDarkFill = clearDarkRec.fills.find(f => f.color?.kind === 'linear' && f.color.stops.length === 3)
  assert.ok(clearDarkFill)
  assert.equal(clearDarkFill.color.stops[1][1], 'rgba(34,34,40,0.14)')
  const clearDarkRim = clearDarkRec.strokes.find(s => s.color?.kind === 'linear')
  assert.equal(clearDarkRim.color.stops[0][1], 'rgba(255,255,255,0.58)')
  assert.ok(clearDarkRim.lineWidth > 1, 'clear prismatic rim should be slightly crisper')

  const clearLightRec = createRecorder()
  const clearLightPaint = new Paint(new FakeCanvas(clearLightRec.ctx), phone)
  clearLightPaint.glass(20, 100, 200, 48, 24, false, 1, { style: 'clear' })
  const clearLightFill = clearLightRec.fills.find(f => f.color?.kind === 'linear' && f.color.stops.length === 3)
  assert.equal(clearLightFill.color.stops[1][1], 'rgba(250,250,255,0.22)')
  const clearLightRim = clearLightRec.strokes.find(s => s.color?.kind === 'linear')
  assert.equal(clearLightRim.color.stops[0][1], 'rgba(255,255,255,0.98)')

  // Identity style draws nothing
  const idRec = createRecorder()
  const idPaint = new Paint(new FakeCanvas(idRec.ctx), phone)
  idPaint.glass(20, 100, 200, 48, 24, true, 1, { style: 'identity' })
  assert.equal(idRec.fills.length, 0)
  assert.equal(idRec.strokes.length, 0)
})

test('Paint.glass() parses hex, rgb, rgba tints and layers luminous colored gradient + tinted specular rim', () => {
  const { Paint, parseCssColor } = loadRealm()

  // Unit checks for CSS color parser
  assert.deepEqual({ ...parseCssColor('#0a84ff') }, { r: 10, g: 132, b: 255, a: 1 })
  assert.deepEqual({ ...parseCssColor('#0AF') }, { r: 0, g: 170, b: 255, a: 1 })
  assert.deepEqual({ ...parseCssColor('rgb(48, 209, 88)') }, { r: 48, g: 209, b: 88, a: 1 })
  assert.deepEqual({ ...parseCssColor('rgba(10,132,255,0.5)') }, { r: 10, g: 132, b: 255, a: 0.5 })
  assert.deepEqual({ ...parseCssColor('blue') }, { r: 10, g: 132, b: 255, a: 1 })
  assert.equal(parseCssColor('not-a-color'), undefined)

  // Hex #0a84ff tint
  const { paint: p1, rec: r1 } = makePaint(Paint, phone)
  p1.glass(16, 80, 220, 48, 24, true, 1, { style: 'regular', tint: '#0a84ff' })
  const tintGrad1 = r1.fills.find(f =>
    f.color?.kind === 'linear' && f.color.stops.some(([, c]) => c.startsWith('rgba(10,132,255,'))
  )
  assert.ok(tintGrad1, 'expected luminous #0a84ff tint gradient layer')
  assert.equal(tintGrad1.color.stops[0][1], 'rgba(10,132,255,0.36)')
  assert.equal(tintGrad1.color.stops[2][1], 'rgba(10,132,255,0.26)')
  const tintedRim1 = r1.strokes.find(s => s.color?.kind === 'linear')
  assert.ok(tintedRim1, 'expected tinted specular rim stroke')
  assert.ok(tintedRim1.color.stops[1][1].startsWith('rgba(10,132,255,'), 'rim mid-stop should carry tint hue')

  // rgba(...) with partial opacity scales cleanly
  const { paint: p2, rec: r2 } = makePaint(Paint, phone)
  p2.glass(16, 80, 220, 48, 24, false, 1, { style: 'regular', tint: 'rgba(255, 55, 95, 0.5)' })
  const tintGrad2 = r2.fills.find(f =>
    f.color?.kind === 'linear' && f.color.stops.some(([, c]) => c.startsWith('rgba(255,55,95,'))
  )
  assert.ok(tintGrad2)
  assert.equal(tintGrad2.color.stops[0][1], 'rgba(255,55,95,0.18)')
  assert.equal(tintGrad2.color.stops[2][1], 'rgba(255,55,95,0.13)')
})

test('Paint.glass() interactive pressed bloom boosts top specular sheen by +0.14, adds radial bloom, and brightens rim', () => {
  const { Paint } = loadRealm()
  const { paint: pIdle, rec: rIdle } = makePaint(Paint, phone)
  const { paint: pPress, rec: rPress } = makePaint(Paint, phone)

  pIdle.glass(20, 100, 180, 46, 23, true, 1, { style: 'regular', interactive: true, pressed: false })
  pPress.glass(20, 100, 180, 46, 23, true, 1, { style: 'regular', interactive: true, pressed: true })

  // Top sheen alpha increases from 0.09 -> 0.23 (+0.14)
  const idleSheen = rIdle.fills.find(f => f.color?.kind === 'linear' && f.color.stops[0][1] === 'rgba(255,255,255,0.09)')
  const pressSheen = rPress.fills.find(f => f.color?.kind === 'linear' && f.color.stops[0][1] === 'rgba(255,255,255,0.23)')
  assert.ok(idleSheen, 'expected idle top sheen at 0.09')
  assert.ok(pressSheen, 'expected pressed top sheen bloomed to 0.23 (+0.14)')

  // Center luminous radial bloom present only when pressed
  assert.equal(rIdle.fills.some(f => f.color?.kind === 'radial'), false)
  assert.equal(rPress.fills.some(f => f.color?.kind === 'radial'), true)

  // Rim highlight brightens from 0.36 -> 0.52 (+0.16)
  const idleRim = rIdle.strokes.find(s => s.color?.kind === 'linear')
  const pressRim = rPress.strokes.find(s => s.color?.kind === 'linear')
  assert.equal(idleRim.color.stops[0][1], 'rgba(255,255,255,0.36)')
  assert.equal(pressRim.color.stops[0][1], 'rgba(255,255,255,0.52)')

  // Works cleanly even when createRadialGradient is unavailable
  const { paint: pNoRad, rec: rNoRad } = makePaint(Paint, phone, { radial: false })
  assert.doesNotThrow(() => {
    pNoRad.glass(20, 100, 180, 46, 23, true, 1, { style: 'regular', tint: '#0a84ff', pressed: true })
  })
  assert.ok(rNoRad.fills.length >= 4)
})

test('Oil iosdraw respects glassShape (capsule, circle, rect), glassStyle, glassTint, and interactive press bloom on buttons & views', () => {
  const { Paint, iosSheet, iosScene, iosContentBar } = loadRealm()
  const actions = []

  // 1. Sheet with .buttonStyle(.glass), .buttonStyle(.glassProminent), clear tinted glass, shapes, and identity
  const { paint: sp, rec: sr } = makePaint(Paint, phone)
  iosSheet({
    paint: sp,
    scene: {
      tree: [{
        type: 'GlassDemo',
        sheet: 1,
        elements: [
          { kind: 'button', text: 'Glass Capsule', style: 'GlassButtonStyle', glassShape: 'capsule', action: 10 },
          { kind: 'button', text: 'Glass Prominent', style: 'GlassProminentButtonStyle', glassInteractive: true, action: 11 },
          { kind: 'button', text: 'Clear Rect', glass: true, glassStyle: 'clear', glassTint: '#30d158', glassShape: 'rect', action: 12 },
          { kind: 'button', text: 'Circle Pill', glass: true, glassShape: 'circle', glassTint: 'rgba(191,90,242,1)', action: 13 },
          { kind: 'button', text: 'Identity Plain', glass: true, glassStyle: 'identity', action: 14 },
          { kind: 'text', text: 'Glass Info Banner', glass: true, glassStyle: 'clear', glassTint: '#0a84ff', glassShape: 'rect' },
        ],
      }],
      colors: [],
    },
    images: {}, scroll: 0, dark: true, pressed: 'Glass Prominent', repaint() {}, activate: id => actions.push(id),
  }, 1)

  // Exclude the sheet header glass call (y near sheet top, h ~ 90)
  const rowGlass = sr.glassCalls.filter(g => g.elevation === 0.8 || g.elevation === 0.6)
  assert.equal(rowGlass.length, 5, 'expected 5 glass calls (4 glass buttons + 1 glass banner, excluding identity button)')

  // Capsule button: r = h / 2
  const capsuleCall = rowGlass[0]
  assert.equal(capsuleCall.r, capsuleCall.h / 2)
  assert.equal(capsuleCall.opts?.style, 'regular')
  assert.equal(capsuleCall.opts?.pressed, undefined)

  // GlassProminent button (pressed!): auto accent tint #0a84ff + pressed bloom + white text
  const promCall = rowGlass[1]
  assert.equal(promCall.opts?.tint, '#0a84ff')
  assert.equal(promCall.opts?.pressed, true)
  const promText = sr.texts.find(t => t.text === 'Glass Prominent')
  assert.equal(promText?.color, '#fff')

  // Clear Rect button: style = 'clear', tint = '#30d158', r = 18
  const rectCall = rowGlass[2]
  assert.equal(rectCall.opts?.style, 'clear')
  assert.equal(rectCall.opts?.tint, '#30d158')
  assert.equal(rectCall.r, 18)

  // Circle Pill button: r = min(w, h) / 2, rgba tint preserved
  const circleCall = rowGlass[3]
  assert.equal(circleCall.r, Math.min(circleCall.w, circleCall.h) / 2)
  assert.equal(circleCall.opts?.tint, 'rgba(191,90,242,1)')

  // Glass text banner: r = 18, clear, #0a84ff
  const bannerCall = rowGlass[4]
  assert.equal(bannerCall.opts?.style, 'clear')
  assert.equal(bannerCall.opts?.tint, '#0a84ff')
  assert.equal(bannerCall.r, 18)
  assert.ok(sr.texts.some(t => t.text === 'Glass Info Banner'))

  // Identity button still renders text and hit target without glass
  assert.ok(sr.texts.some(t => t.text === 'Identity Plain'))
  sp.controls.find(c => c.label === 'Glass Prominent').perform()
  sp.controls.find(c => c.label === 'Identity Plain').perform()
  assert.deepEqual(actions, [11, 14])

  // 2. Landing page with .buttonStyle(.glass) and .buttonStyle(.glassProminent)
  const { paint: lp, rec: lr } = makePaint(Paint, phone)
  iosScene({
    paint: lp,
    scene: {
      tree: [{
        type: 'Welcome',
        elements: [
          { kind: 'text', text: 'Liquid Glass' },
          { kind: 'button', text: 'Continue', style: 'glassProminent', action: 21 },
          { kind: 'button', text: 'Learn More', style: 'glass', glassShape: 'rect', action: 22 },
        ],
      }],
      colors: [],
    },
    images: {}, scroll: 0, dark: false, pressed: 'Continue', repaint() {}, activate: id => actions.push(id),
  })
  assert.equal(lr.glassCalls.length, 2)
  assert.equal(lr.glassCalls[0].opts?.tint, '#007aff')
  assert.equal(lr.glassCalls[0].opts?.pressed, true)
  assert.equal(lr.glassCalls[0].r, 24) // capsule h/2 for 48pt button
  assert.equal(lr.glassCalls[1].r, 18) // rect squircle
  assert.equal(lr.glassCalls[1].opts?.pressed, undefined)

  // 3. GlassEffectContainer (glassContainer: true) + glassInteractive: false suppression
  const { paint: cp, rec: cr } = makePaint(Paint, phone)
  iosScene({
    paint: cp,
    scene: {
      tree: [{
        type: 'Cluster',
        elements: [
          {
            kind: 'group',
            glassContainer: true,
            glassStyle: 'clear',
            glassShape: 'capsule',
            children: [
              { kind: 'button', text: 'Play', system: 'play', action: 31 },
              { kind: 'button', text: 'Share', system: 'square.and.arrow.up', action: 32 },
            ],
          },
          { kind: 'button', text: 'Static Glass', glass: true, glassInteractive: false, action: 33 },
        ],
      }],
      colors: [],
    },
    images: {}, scroll: 0, dark: true, pressed: 'Static Glass', repaint() {}, activate: id => actions.push(id),
  })
  const containerCall = cr.glassCalls.find(g => g.opts?.style === 'clear' && g.h === 52 && g.r === 26)
  assert.ok(containerCall, 'expected GlassEffectContainer clear capsule glass surface')
  const staticGlassCall = cr.glassCalls.find(g => g.h === 46)
  assert.ok(staticGlassCall)
  assert.equal(staticGlassCall.opts?.pressed, undefined, 'glassInteractive: false should suppress press bloom')
  cp.controls.find(c => c.label === 'Play').perform()
  cp.controls.find(c => c.label === 'Share').perform()
  assert.deepEqual(actions.slice(-2), [31, 32])

  // 4. Document content bar with glass text and glass link/button
  const { paint: dp, rec: dr } = makePaint(Paint, phone)
  iosContentBar({
    paint: dp,
    scene: {
      tree: [
        { type: 'Composer', elements: [{ kind: 'field', placement: 'bottomBar', action: 1, text: 'Reply' }] },
        {
          type: 'Body',
          elements: [
            { kind: 'text', text: 'Frosted note card', glass: true, glassTint: '#0a84ff' },
            { kind: 'button', text: 'Open Attachment', style: 'glassProminent', action: 41 },
          ],
        },
      ],
      colors: [],
    },
    images: {}, scroll: 0, dark: true, repaint() {}, activate: id => actions.push(id),
  })
  assert.ok(dr.glassCalls.some(g => g.opts?.tint === '#0a84ff' && g.r === 18), 'expected glass text card in content body')
  assert.ok(dr.glassCalls.some(g => g.opts?.tint === '#0a84ff' && g.h === 44 && g.r === 22), 'expected glassProminent button in content body')
  dp.controls.find(c => c.label === 'Open Attachment').perform()
  assert.equal(actions.at(-1), 41)
})

test('QuickLook preview node renders Liquid Glass header chrome, SF Symbol, title, subtitle, preview surface, and hit target', () => {
  const { Paint, iosScene, iosSheet, iosContentBar } = loadRealm()
  const actions = []

  // 1. QuickLook in main scene (default doc.richtext symbol + pressed bloom)
  const { paint: p1, rec: r1 } = makePaint(Paint, phone)
  iosScene({
    paint: p1,
    scene: {
      tree: [{
        type: 'Files',
        elements: [
          { kind: 'title', text: 'Documents' },
          {
            kind: 'quicklook',
            text: 'Architecture Spec',
            value: '/Documents/architecture-spec.pdf',
            action: 501,
          },
        ],
      }],
      colors: [],
    },
    images: {}, scroll: 0, dark: true, pressed: 'Architecture Spec', repaint() {}, activate: id => actions.push(id),
  })

  // Title + filename/path subtitle rendered
  assert.ok(r1.texts.some(t => t.text === 'Architecture Spec' && t.font.includes('620 15px')))
  assert.ok(r1.texts.some(t => t.text === '/Documents/architecture-spec.pdf' && t.font.includes('12px')))

  // Liquid Glass header chrome with press bloom
  const qlGlass = r1.glassCalls.find(g => g.r === 20 && g.elevation === 0.8)
  assert.ok(qlGlass, 'expected Liquid Glass header chrome on QuickLook card')
  assert.equal(qlGlass.opts?.pressed, true, 'pressed QuickLook card should trigger interactive glass bloom')

  // Rounded preview surface (152pt outer card + inner rounded preview surface + document wireframe bars)
  const outerCard = r1.boxes.find(b => b.h === 152 && b.r === 20)
  const previewPane = r1.boxes.find(b => b.r === 12 && b.color === '#26262a')
  assert.ok(outerCard, 'expected 152pt rounded QuickLook preview card')
  assert.ok(previewPane, 'expected inner rounded document preview surface')

  // Default doc.richtext SF Symbol vector drawn
  assert.ok(r1.vectors.some(v => v.d.includes('M7.6 14.95L9.8 9')), 'expected default doc.richtext SF Symbol')

  // Full-card interactive tap target
  const qlHit = p1.controls.find(c => c.label === 'Architecture Spec')
  assert.ok(qlHit && qlHit.height === 152)
  qlHit.perform()
  assert.deepEqual(actions, [501])

  // 2. QuickLook inside a modal sheet with custom SF Symbol & custom clear glass tint
  const { paint: p2, rec: r2 } = makePaint(Paint, phone)
  iosSheet({
    paint: p2,
    scene: {
      tree: [{
        type: 'Attachments',
        sheet: 1,
        elements: [{
          kind: 'quicklook',
          text: 'Release Notes',
          value: 'notes.md',
          system: 'doc.text',
          glass: true,
          glassStyle: 'clear',
          glassTint: '#ff9f0a',
          action: 502,
        }],
      }],
      colors: [],
    },
    images: {}, scroll: 0, dark: false, repaint() {}, activate: id => actions.push(id),
  }, 1)
  assert.ok(r2.texts.some(t => t.text === 'Release Notes'))
  assert.ok(r2.texts.some(t => t.text === 'notes.md'))
  assert.ok(r2.vectors.some(v => v.d.includes('M8 11.7H16')), 'expected custom doc.text SF Symbol')
  assert.ok(r2.glassCalls.some(g => g.opts?.style === 'clear' && g.opts?.tint === '#ff9f0a'))
  p2.controls.find(c => c.label === 'Release Notes').perform()
  assert.deepEqual(actions, [501, 502])

  // 3. QuickLook inside document content bar
  const { paint: p3, rec: r3 } = makePaint(Paint, phone)
  iosContentBar({
    paint: p3,
    scene: {
      tree: [
        { type: 'Composer', elements: [{ kind: 'field', placement: 'bottomBar', action: 1, text: 'Ask' }] },
        { type: 'Body', elements: [{ kind: 'quicklook', text: 'Invoice #42', value: 'invoice-42.pdf', action: 503 }] },
      ],
      colors: [],
    },
    images: {}, scroll: 0, dark: true, repaint() {}, activate: id => actions.push(id),
  })
  assert.ok(r3.texts.some(t => t.text === 'Invoice #42'))
  p3.controls.find(c => c.label === 'Invoice #42').perform()
  assert.deepEqual(actions, [501, 502, 503])
})

test('minimal mock Paint without pen.glass or optional ctx methods degrades cleanly without throwing', () => {
  const { Paint, iosScene, iosSheet, iosUIKit } = loadRealm()

  // 1. Paint.glass() directly on a bare Canvas2D mock missing roundRect, gradients, stroke, drawImage
  let bareFills = 0
  const bareCtx = {
    setTransform() {},
    clearRect() {},
    save() {},
    restore() {},
    beginPath() {},
    rect() {},
    fill() { bareFills++ },
  }
  const barePaint = new Paint({ getContext: () => bareCtx }, phone)
  assert.doesNotThrow(() => {
    barePaint.glass(10, 10, 120, 44, 22, true, 1, { style: 'regular', tint: '#0a84ff', pressed: true })
    barePaint.glass(10, 60, 120, 44, 22, false, 1, { style: 'clear', tint: 'rgba(48,209,88,0.8)', pressed: true })
    barePaint.glass(10, 110, 120, 44, 22, true, 0, { style: 'identity' })
  })
  assert.ok(bareFills >= 4)

  // 2. Oil iosdraw pipelines running with a minimal mock Paint that omits .glass entirely
  const fallbackBoxes = [], hits = []
  const minimalPaint = {
    m: phone,
    ctx: {
      save() {}, restore() {}, beginPath() {}, rect() {}, clip() {},
      measureText: s => ({ width: s.length * 7 }),
      fillText() {},
    },
    label() {},
    box(x, y, w, h, r, color, stroke) { fallbackBoxes.push({ x, y, w, h, r, color, stroke }) },
    hit(label, x, y, width, height, perform) { hits.push({ label, x, y, width, height, perform }) },
  }

  const sceneElements = [
    { kind: 'button', text: 'Glass Go', style: 'glassProminent', action: 701 },
    { kind: 'button', text: 'Clear Go', glass: true, glassStyle: 'clear', glassTint: '#0a84ff', glassShape: 'rect', action: 702 },
    { kind: 'quicklook', text: 'Report.pdf', value: '/tmp/Report.pdf', action: 703 },
    {
      kind: 'group', glassContainer: true,
      children: [{ kind: 'button', text: 'Action', action: 704 }],
    },
  ]

  assert.doesNotThrow(() => iosScene({
    paint: minimalPaint,
    scene: { tree: [{ type: 'Minimal', elements: sceneElements }], colors: [] },
    images: {}, scroll: 0, dark: true, pressed: 'Glass Go', repaint() {}, activate() {},
  }))
  assert.doesNotThrow(() => iosSheet({
    paint: minimalPaint,
    scene: { tree: [{ type: 'MinimalSheet', sheet: 1, elements: sceneElements }], colors: [] },
    images: {}, scroll: 0, dark: false, repaint() {}, activate() {},
  }, 1))
  assert.doesNotThrow(() => iosUIKit({
    paint: minimalPaint,
    scene: {
      tree: [{
        framework: 'UIKit',
        elements: [{
          kind: 'button', text: 'UIKit Glass', glass: true, glassStyle: 'clear', glassTint: '#30d158',
          action: 705, bounds: { x: 16, y: 80, width: 200, height: 48 },
        }],
      }],
      colors: [],
    },
    dark: true, activate() {},
  }))

  assert.ok(fallbackBoxes.some(b => b.color === '#0a84ff'), 'expected tinted fallback box when pen.glass is absent')
  assert.ok(fallbackBoxes.some(b => b.color === '#30d158'), 'expected UIKit glass fallback box when pen.glass is absent')
  assert.ok(hits.some(h => h.label === 'Glass Go'))
  assert.ok(hits.some(h => h.label === 'Report.pdf'))
  assert.ok(hits.some(h => h.label === 'Action'))
  assert.ok(hits.some(h => h.label === 'UIKit Glass'))
})
