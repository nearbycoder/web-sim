import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import { byId, metrics } from '../runtime/devices.mjs'

const { outputFiles } = buildSync({
  stdin: {
    contents: `
      export { Paint } from './web/paint'
      export { iosMenu } from './web/ios-menu'
      export { iosSheet, iosAlert } from './web/ios-modal'
      export { iosScene, Spring } from './web/ios-scene'
      export { iosContentBar } from './web/ios-content'
      export { iosStatus } from './web/ios-status'
      export { iosSymbol } from './web/ios-symbols'
    `,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: 'iife',
  globalName: 'ui',
  write: false,
})

function loadRealm(nowMs = 1000) {
  let clock = nowMs
  const realm = {
    Date: class extends Date { constructor() { super(2026, 11, 18, 14, 24) } },
    performance: { now: () => clock },
    Path2D: class { constructor(path) { this.path = path } },
    Image: class { complete = true; naturalWidth = 96 },
  }
  runInNewContext(outputFiles[0].text, realm)
  return { ...realm.ui, setClock(v) { clock = v } }
}

// Stateful Canvas2D mock that accurately mirrors ctx.save() / ctx.restore()
// property stacks (textAlign, fillStyle, strokeStyle, lineCap, globalAlpha, etc.)
function createStatefulContext() {
  const fills = [], strokes = [], lines = [], texts = [], boxes = [], glassCalls = [], arcs = [], transforms = []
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
    get filter() { return state.filter }, set filter(v) { state.filter = v },
    imageSmoothingQuality: 'high',
    setTransform() {},
    clearRect() {},
    save() { stack.push({ ...state }) },
    restore() { if (stack.length) state = stack.pop() },
    translate(x, y) { transforms.push({ op: 'translate', x, y }) },
    scale(x, y) { transforms.push({ op: 'scale', x, y }) },
    beginPath() { currentPath = { ops: [] } },
    rect(x, y, w, h) { currentPath?.ops.push({ op: 'rect', x, y, w, h }) },
    roundRect(x, y, w, h, r) { currentPath?.ops.push({ op: 'roundRect', x, y, w, h, r }) },
    moveTo(x, y) { currentPath?.ops.push({ op: 'moveTo', x, y }) },
    lineTo(x, y) { currentPath?.ops.push({ op: 'lineTo', x, y }) },
    arc(x, y, r, start, end) {
      currentPath?.ops.push({ op: 'arc', x, y, r, start, end })
      arcs.push({ x, y, r, start, end })
    },
    clip() {},
    fillRect(x, y, w, h) { fills.push({ x, y, w, h, color: state.fillStyle, alpha: state.globalAlpha }) },
    fill(pathOrRule) {
      fills.push({ path: pathOrRule, ops: currentPath?.ops, color: state.fillStyle, alpha: state.globalAlpha })
    },
    stroke(path) {
      strokes.push({ path, ops: path ? undefined : currentPath?.ops, color: state.strokeStyle, lineWidth: state.lineWidth, alpha: state.globalAlpha })
      const ops = path ? [] : (currentPath?.ops || [])
      if (ops.length === 2 && ops[0].op === 'moveTo' && ops[1].op === 'lineTo') {
        lines.push({ x1: ops[0].x, y1: ops[0].y, x2: ops[1].x, y2: ops[1].y, color: state.strokeStyle, width: state.lineWidth, alpha: state.globalAlpha })
      }
    },
    measureText(s) {
      const size = Number(state.font.match(/([\d.]+)px/)?.[1]) || 14
      const weight = Number(state.font.match(/(\d{3})/)?.[1]) || 400
      const factor = weight >= 600 ? 0.58 : 0.52
      return { width: Array.from(s).length * size * factor }
    },
    fillText(text, x, y, maxWidth) {
      texts.push({ text, x, y, maxWidth, align: state.textAlign, color: state.fillStyle, font: state.font, alpha: state.globalAlpha })
    },
    createLinearGradient(x0, y0, x1, y1) {
      const stops = []
      return { x0, y0, x1, y1, stops, addColorStop(t, c) { stops.push([t, c]) } }
    },
    drawImage() {},
  }
  return { ctx, fills, strokes, lines, texts, boxes, glassCalls, arcs, transforms, depth: () => stack.length }
}

const phone = metrics(byId.get('iphone-15'))
const duo = metrics(byId.get('iphone-duo'), true)

test('iOS 26 Liquid Glass menu uses leading left icons, no per-row lines, subtle divider hairline, 28pt radius and right-edge anchoring', () => {
  const { Paint, iosMenu } = loadRealm()
  const rec = createStatefulContext()
  const paint = new Paint({ getContext: () => rec.ctx }, duo)
  const origGlass = paint.glass.bind(paint)
  paint.glass = (x, y, w, h, r, dark, elevation) => {
    rec.glassCalls.push({ x, y, w, h, r, dark, elevation })
    origGlass(x, y, w, h, r, dark, elevation)
  }
  const origBox = paint.box.bind(paint)
  paint.box = (x, y, w, h, r, color, stroke) => {
    rec.boxes.push({ x, y, w, h, r, color, stroke })
    origBox(x, y, w, h, r, color, stroke)
  }

  // Trigger anchored on the right half of iPhone Duo landscape (top-right ••• pill)
  const rightAnchor = { x: 810, y: 18, width: 42, height: 42 }
  const menu = {
    anchor: rightAnchor,
    worker: true,
    scroll: 0,
    limit: 0,
    items: [
      { kind: 'button', action: 1, children: [{ kind: 'label', text: 'Pin', system: 'pin' }] },
      { kind: 'button', action: 2, children: [{ kind: 'label', text: 'Share', system: 'square.and.arrow.up' }] },
      { kind: 'divider' },
      { kind: 'button', action: 3, role: 'destructive', children: [{ kind: 'label', text: 'Archive', system: 'archivebox' }] },
    ],
  }
  const args = { paint, scene: { tree: [], colors: [] }, images: {}, scroll: 0, dark: true, pressed: 'Share', repaint() {}, activate() {} }
  iosMenu(args, menu)

  // Liquid Glass container with 28pt radius and high elevation
  assert.equal(rec.glassCalls.length, 1)
  const glassBox = rec.glassCalls[0]
  assert.equal(glassBox.r, 28)
  assert.equal(glassBox.dark, true)
  assert.equal(glassBox.elevation, 2)

  // Right-edge aligned with the triggering button on the right half of Duo landscape
  assert.equal(Math.round(glassBox.x + glassBox.w), rightAnchor.x + rightAnchor.width)

  // Leading LEFT-aligned icons (at x + 18) and labels starting at x + 50
  const pinText = rec.texts.find(t => t.text === 'Pin')
  const shareText = rec.texts.find(t => t.text === 'Share')
  const archiveText = rec.texts.find(t => t.text === 'Archive')
  assert.ok(pinText && shareText && archiveText)
  assert.equal(Math.round(pinText.x), Math.round(glassBox.x + 50))
  assert.equal(Math.round(shareText.x), Math.round(glassBox.x + 50))
  assert.equal(Math.round(archiveText.x), Math.round(glassBox.x + 50))

  // Leading icon translate calls sit to the LEFT of the label (x + 18)
  const iconTranslates = rec.transforms.filter(t => t.op === 'translate')
  assert.equal(iconTranslates.length, 3)
  for (const t of iconTranslates) {
    assert.equal(Math.round(t.x), Math.round(glassBox.x + 18))
    assert.ok(t.x < pinText.x)
  }

  // Destructive role styled in iOS dark destructive red
  assert.equal(archiveText.color, '#ff6961')

  // NO per-row horizontal lines — ONLY the 1 explicit divider hairline inset 18pt on both sides
  assert.equal(rec.lines.length, 1)
  assert.equal(Math.round(rec.lines[0].x1), Math.round(glassBox.x + 18))
  assert.equal(Math.round(rec.lines[0].x2), Math.round(glassBox.x + glassBox.w - 18))
  assert.equal(rec.lines[0].width, 0.75)

  // Pill-rounded press highlight (radius 14pt, inset 6pt horizontally)
  const pressedBox = rec.boxes.find(b => b.r === 14)
  assert.ok(pressedBox)
  assert.equal(Math.round(pressedBox.x), Math.round(glassBox.x + 6))
  assert.equal(Math.round(pressedBox.w), Math.round(glassBox.w - 12))

  // Left-half anchor aligns left edge with the anchor, and text-only menu indents 18pt (not 50pt)
  const leftRec = createStatefulContext()
  const leftPaint = new Paint({ getContext: () => leftRec.ctx }, duo)
  const leftAnchor = { x: 24, y: 18, width: 42, height: 42 }
  const textOnlyMenu = {
    anchor: leftAnchor,
    worker: true,
    scroll: 0,
    limit: 0,
    items: [
      { kind: 'button', action: 10, children: [{ kind: 'text', text: 'First' }] },
      { kind: 'button', action: 11, role: 'destructive', children: [{ kind: 'text', text: 'Delete' }] },
    ],
  }
  iosMenu({ ...args, paint: leftPaint, dark: false, pressed: undefined }, textOnlyMenu)
  assert.equal(Math.round(textOnlyMenu.bounds.x), leftAnchor.x)
  const firstLabel = leftRec.texts.find(t => t.text === 'First')
  const delLabel = leftRec.texts.find(t => t.text === 'Delete')
  assert.equal(Math.round(firstLabel.x), Math.round(textOnlyMenu.bounds.x + 18))
  assert.equal(delLabel.color, '#d70015')
  assert.equal(leftRec.lines.length, 0)
})

test('content_progress renders a centered animated 10-spoke iOS spinner instead of 3 left-aligned dots', () => {
  const { Paint, iosContentBar, setClock } = loadRealm(0)
  const pages = [
    { type: 'Composer', elements: [{ kind: 'field', placement: 'bottomBar', action: 1, text: 'Message' }] },
    { type: 'Body', elements: [{ kind: 'progress' }] },
  ]
  const runAt = ms => {
    setClock(ms)
    const rec = createStatefulContext()
    const paint = new Paint({ getContext: () => rec.ctx }, phone)
    let animated = 0
    iosContentBar({
      paint,
      scene: { tree: pages, colors: [] },
      images: {},
      scroll: 0,
      dark: true,
      repaint() {},
      animate() { animated++ },
      activate() {},
    })
    return { rec, animated }
  }

  const t0 = runAt(0)
  const t1 = runAt(225) // advances by 3 spokes (225 / 75 = 3)

  // Requests animation repaint while visible
  assert.equal(t0.animated, 1)

  // Spinner spokes: 10 short radial segments centered horizontally (not 3 left-aligned dots!)
  const spokes0 = t0.rec.lines.filter(l => Math.abs(l.width - 2.1) < 0.05)
  const spokes1 = t1.rec.lines.filter(l => Math.abs(l.width - 2.1) < 0.05)
  assert.equal(spokes0.length, 10)
  assert.equal(spokes1.length, 10)

  // Verify spokes are centered horizontally in the viewport
  const xs = spokes0.flatMap(s => [s.x1, s.x2])
  const centerX = (Math.min(...xs) + Math.max(...xs)) / 2
  assert.ok(Math.abs(centerX - phone.width / 2) < 2, `spinner center ${centerX} expected near ${phone.width / 2}`)

  // Verify rotation advances over time (brightest spoke moves)
  const brightest0 = spokes0.reduce((a, b) => (b.alpha > a.alpha ? b : a))
  const brightest1 = spokes1.reduce((a, b) => (b.alpha > a.alpha ? b : a))
  assert.ok(
    Math.hypot(brightest0.x2 - brightest1.x2, brightest0.y2 - brightest1.y2) > 2,
    'brightest spoke should rotate as clock advances'
  )

  // Verify no 5x5 static dots were drawn
  const dots = t0.rec.fills.filter(f => f.ops?.some(op => op.op === 'roundRect' && op.w === 5 && op.h === 5))
  assert.equal(dots.length, 0)
})

test('content_table allocates proportional column widths so Category stays on a single line', () => {
  const { Paint, iosScene } = loadRealm()
  const bold = text => ({ kind: 'text', text, font: { family: 'Bold', size: 13 } })
  const cell = text => ({ kind: 'text', text })
  const pages = [
    { type: 'Composer', elements: [{ kind: 'field', placement: 'bottomBar', action: 1, text: 'Reply' }] },
    {
      type: 'Table',
      axis: 1,
      elements: [
        bold('Category'), bold('Errors'), bold('Spans'), bold('P95'),
        cell('Network'), cell('12'), cell('340'), cell('18ms'),
        cell('Storage'), cell('0'), cell('95'), cell('4ms'),
      ],
    },
  ]

  // Narrow viewport (270pt wide -> inner ~242pt; equal 4-col split would be 60.5pt and break "Category"!)
  const narrow = { ...phone, width: 270, px: 810 }
  const rec = createStatefulContext()
  const paint = new Paint({ getContext: () => rec.ctx }, narrow)
  iosScene({
    paint,
    scene: { tree: pages, colors: [] },
    images: {},
    scroll: 0,
    dark: true,
    repaint() {},
    activate() {},
  })

  // "Category", "Errors", "Spans", "P95" must each render intact on 1 single line (no "Categor" / "y" split!)
  const headerTexts = rec.texts.filter(t => ['Category', 'Errors', 'Spans', 'P95'].includes(t.text))
  assert.deepEqual(headerTexts.map(t => t.text), ['Category', 'Errors', 'Spans', 'P95'])
  assert.equal(new Set(headerTexts.map(t => t.y)).size, 1)
  assert.ok(!rec.texts.some(t => t.text === 'Categor' || t.text === 'y'))

  // Category column gets proportionally more width than narrow numeric column P95
  const catWidth = headerTexts[1].x - headerTexts[0].x
  const spansWidth = headerTexts[3].x - headerTexts[2].x
  assert.ok(catWidth > spansWidth, `expected Category col (${catWidth}) > Spans col (${spansWidth})`)
})

test('Spring settles cleanly with subtle bounce and snaps immediately under reduceMotion', () => {
  const { Spring, Paint, iosMenu } = loadRealm()

  // Underdamped menu spring has subtle overshoot then settles to exact target
  const spring = new Spring(0, 520, 32)
  spring.to(1, false, 0, 520, 32)
  assert.equal(spring.active, true)
  let peak = 0
  let steps = 0
  while (spring.active && steps < 200) {
    spring.step(1 / 60)
    if (spring.value > peak) peak = spring.value
    steps++
  }
  assert.equal(spring.active, false)
  assert.equal(spring.value, 1)
  assert.equal(spring.velocity, 0)
  assert.ok(peak > 1.005 && peak < 1.15, `expected subtle spring bounce, got peak=${peak}`)
  assert.ok(steps < 120, `expected spring to settle within 2s, took ${steps} frames`)

  // reduceMotion (instant = true) snaps immediately with zero animation frames
  const instant = new Spring(0, 520, 32)
  instant.to(1, true, 0)
  assert.equal(instant.active, false)
  assert.equal(instant.value, 1)
  assert.equal(instant.velocity, 0)

  // Mid-animation menu applies scale + alpha transform and restores stack cleanly
  const rec = createStatefulContext()
  const paint = new Paint({ getContext: () => rec.ctx }, phone)
  const menu = {
    anchor: { x: 330, y: 60, width: 42, height: 42 },
    worker: true,
    scroll: 0,
    limit: 0,
    items: [{ kind: 'button', action: 1, children: [{ kind: 'text', text: 'Edit' }] }],
  }
  iosMenu({ paint, scene: { tree: [], colors: [] }, images: {}, scroll: 0, dark: true, repaint() {}, activate() {} }, menu, 0.5, true)
  assert.equal(rec.depth(), 0)
  assert.ok(rec.transforms.some(t => t.op === 'scale' && Math.abs(t.x - 0.91) < 0.001))
})

test('Paint shadow cache never desyncs ctx.textAlign after iosStatus and iosSymbol on a reused Paint', () => {
  const { Paint, iosStatus, iosSymbol } = loadRealm()
  const rec = createStatefulContext()
  const paint = new Paint({ getContext: () => rec.ctx }, duo)
  const hw = { battery: 87, charging: false, airplane: false, online: true, wifi: true }

  // Frame 1: draw centered Tally labels, an SF symbol, and the Duo status bar
  paint.label('Tally', 480, 120, 28, 700, '#fff', 'center', 300)
  paint.label('8', 480, 220, 64, 700, '#fff', 'center', 300)
  iosSymbol(paint, 'plus', 440, 340, 20, '#fff')
  paint.label('+ Add one', 480, 350, 17, 600, '#fff', 'center', 300)
  iosStatus(paint, true, hw)
  assert.equal(rec.depth(), 0)

  // Frame 2 on the SAME reused Paint (even without invalidate, plus with invalidate)
  rec.texts.length = 0
  paint.label('Tally', 480, 120, 28, 700, '#fff', 'center', 300)
  paint.label('9', 480, 220, 64, 700, '#fff', 'center', 300)
  paint.label('Taps recorded', 480, 270, 15, 400, '#aaa', 'center', 300)
  paint.label('+ Add one', 480, 350, 17, 600, '#fff', 'center', 300)
  paint.label('Reset', 480, 410, 17, 600, '#f66', 'center', 300)
  iosStatus(paint, true, hw)

  const centeredTexts = rec.texts.filter(t => ['Tally', '9', 'Taps recorded', '+ Add one', 'Reset', '2:24', '87'].includes(t.text))
  assert.equal(centeredTexts.length, 7)
  for (const entry of centeredTexts) {
    assert.equal(entry.align, 'center', `expected "${entry.text}" to draw with ctx.textAlign === 'center', got '${entry.align}'`)
  }
})

test('iPhone Duo landscape circular status ring keeps clean breathing room around battery digits', () => {
  const { Paint, iosStatus } = loadRealm()
  for (const battery of [87, 100]) {
    const rec = createStatefulContext()
    const paint = new Paint({ getContext: () => rec.ctx }, duo)
    iosStatus(paint, true, { battery, charging: false, airplane: false, online: true, wifi: true })
    const ringArcs = rec.arcs.filter(a => Math.abs(a.r - 18.8) < 0.1)
    assert.ok(ringArcs.length >= 2)
    // Top gap spans 2 * gap degrees around 270° (top of circle)
    const leftEndDeg = (ringArcs[0].end * 180) / Math.PI
    const gapDeg = 270 - leftEndDeg
    assert.ok(gapDeg >= (battery === 100 ? 45 : 40), `expected generous gap >= 40° for ${battery}%, got ${gapDeg.toFixed(1)}°`)
    const digit = rec.texts.find(t => t.text === String(battery))
    assert.ok(digit)
    assert.equal(digit.y, 168)
  }
})
