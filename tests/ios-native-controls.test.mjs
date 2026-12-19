import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import { byId, metrics } from '../runtime/devices.mjs'

const { outputFiles } = buildSync({
  stdin: {
    contents: `
      export { Paint } from './web/paint'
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

function loadRealm(nowMs = 1000) {
  let clock = nowMs
  const realm = {
    Date: class extends Date { constructor() { super(2026, 11, 19, 10, 30) } },
    performance: { now: () => clock },
    Path2D: class { constructor(path) { this.path = path } },
    Image: class { complete = true; naturalWidth = 96; naturalHeight = 96 },
    document: { fonts: { addEventListener() {} } },
  }
  runInNewContext(outputFiles[0].text, realm)
  return { ...realm.ui, setClock(v) { clock = v } }
}

function createRecorder() {
  const fills = [], strokes = [], lines = [], texts = [], boxes = [], glassCalls = [], arcs = [], vectors = [], shadows = []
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
  }
  const stack = []
  let currentPath = null
  let translateX = 0, translateY = 0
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
    imageSmoothingQuality: 'high',
    setTransform() {},
    clearRect() {},
    save() { stack.push({ ...state, tx: translateX, ty: translateY }) },
    restore() {
      if (stack.length) {
        const s = stack.pop()
        translateX = s.tx; translateY = s.ty
        delete s.tx; delete s.ty
        state = s
      }
    },
    translate(x, y) { translateX += x; translateY += y },
    scale() {},
    beginPath() { currentPath = { ops: [] } },
    rect(x, y, w, h) { currentPath?.ops.push({ op: 'rect', x, y, w, h }) },
    roundRect(x, y, w, h, r) { currentPath?.ops.push({ op: 'roundRect', x, y, w, h, r }) },
    moveTo(x, y) { currentPath?.ops.push({ op: 'moveTo', x, y }) },
    lineTo(x, y) { currentPath?.ops.push({ op: 'lineTo', x, y }) },
    arc(x, y, r, start, end) {
      currentPath?.ops.push({ op: 'arc', x, y, r, start, end })
    },
    clip() {},
    fillRect(x, y, w, h) {
      if (state.shadowBlur > 0) shadows.push({ blur: state.shadowBlur, offsetY: state.shadowOffsetY, color: state.shadowColor })
      fills.push({ x, y, w, h, color: state.fillStyle, alpha: state.globalAlpha })
    },
    fill(pathOrRule) {
      if (state.shadowBlur > 0) shadows.push({ blur: state.shadowBlur, offsetY: state.shadowOffsetY, color: state.shadowColor })
      if (pathOrRule && typeof pathOrRule === 'object' && pathOrRule.path) {
        vectors.push({ d: pathOrRule.path, tx: translateX, ty: translateY, color: state.fillStyle, alpha: state.globalAlpha })
      }
      fills.push({ path: pathOrRule, ops: currentPath?.ops, color: state.fillStyle, alpha: state.globalAlpha })
    },
    stroke(path) {
      if (path && typeof path === 'object' && path.path) {
        vectors.push({ d: path.path, tx: translateX, ty: translateY, color: state.strokeStyle, lineWidth: state.lineWidth, alpha: state.globalAlpha })
      }
      strokes.push({ path, ops: path ? undefined : currentPath?.ops, color: state.strokeStyle, lineWidth: state.lineWidth, alpha: state.globalAlpha })
      const ops = path ? [] : (currentPath?.ops || [])
      for (const op of ops) {
        if (op.op === 'arc') {
          arcs.push({ x: op.x, y: op.y, r: op.r, start: op.start, end: op.end, color: state.strokeStyle, lineWidth: state.lineWidth, alpha: state.globalAlpha })
        }
      }
      if (ops.length === 2 && ops[0].op === 'moveTo' && ops[1].op === 'lineTo') {
        lines.push({ x1: ops[0].x, y1: ops[0].y, x2: ops[1].x, y2: ops[1].y, color: state.strokeStyle, width: state.lineWidth, alpha: state.globalAlpha })
      }
    },
    measureText(s) {
      const size = Number(state.font.match(/([\d.]+)px/)?.[1]) || 14
      return { width: Array.from(s).length * size * 0.55 }
    },
    fillText(text, x, y, maxWidth) {
      texts.push({ text, x, y, maxWidth, align: state.textAlign, color: state.fillStyle, font: state.font, alpha: state.globalAlpha })
    },
    createLinearGradient() {
      const stops = []
      return { stops, addColorStop(t, c) { stops.push([t, c]) } }
    },
    drawImage() {},
  }
  return { ctx, fills, strokes, lines, texts, boxes, glassCalls, arcs, vectors, shadows, depth: () => stack.length, alpha: () => state.globalAlpha }
}

function makePaint(Paint, display) {
  const rec = createRecorder()
  const paint = new Paint({ getContext: () => rec.ctx }, display)
  const origGlass = paint.glass.bind(paint)
  paint.glass = (x, y, w, h, r, dark, elevation) => {
    rec.glassCalls.push({ x, y, w, h, r, dark, elevation })
    origGlass(x, y, w, h, r, dark, elevation)
  }
  const origBox = paint.box.bind(paint)
  paint.box = (x, y, w, h, r, color, stroke) => {
    rec.boxes.push({ x, y, w, h, r, color, stroke, alpha: rec.alpha() })
    origBox(x, y, w, h, r, color, stroke)
  }
  return { paint, rec }
}

const phone = metrics(byId.get('iphone-15'))

test('determinate ProgressView renders 4pt linear bar or circular arc while indeterminate renders 10-spoke spinner', () => {
  const { Paint, iosContentBar, iosSheet } = loadRealm(0)

  // 1. Determinate linear progress bar in document content
  const { paint: p1, rec: r1 } = makePaint(Paint, phone)
  let anim1 = 0
  iosContentBar({
    paint: p1,
    scene: {
      tree: [
        { type: 'Composer', elements: [{ kind: 'field', placement: 'bottomBar', action: 1, text: 'Msg' }] },
        { type: 'Body', elements: [{ kind: 'progress', value: 0.65, total: 1, text: 'Downloading…' }] },
      ],
      colors: [],
    },
    images: {}, scroll: 0, dark: true, repaint() {}, animate() { anim1++ }, activate() {},
  })
  assert.equal(anim1, 0, 'determinate progress should not request spinner animation')
  assert.ok(r1.texts.some(t => t.text === 'Downloading…'))
  const track = r1.boxes.find(b => b.h === 4 && b.r === 2 && b.color === 'rgba(120,120,128,0.24)')
  const fillBar = r1.boxes.find(b => b.h === 4 && b.r === 2 && b.color === '#0a84ff')
  assert.ok(track, 'expected 4pt rounded capsule track')
  assert.ok(fillBar, 'expected 4pt rounded blue active fill bar')
  assert.ok(Math.abs(fillBar.w / track.w - 0.65) < 0.02, `expected 65% fill ratio, got ${fillBar.w / track.w}`)
  assert.equal(r1.lines.filter(l => Math.abs(l.width - 2.1) < 0.05).length, 0)

  // 2. Determinate value === 0 still renders track (NOT indeterminate spinner!)
  const { paint: p0, rec: r0 } = makePaint(Paint, phone)
  let anim0 = 0
  iosSheet({
    paint: p0,
    scene: { tree: [{ type: 'Form', sheet: 1, elements: [{ kind: 'progress', value: 0, total: 100 }] }], colors: [] },
    images: {}, scroll: 0, dark: false, repaint() {}, animate() { anim0++ }, activate() {},
  }, 1)
  assert.equal(anim0, 0)
  assert.ok(r0.boxes.some(b => b.h === 4 && b.color === 'rgba(120,120,128,0.24)'))
  assert.equal(r0.boxes.some(b => b.h === 4 && b.color === '#007aff'), false)

  // 3. Determinate circular progress in sheet
  const { paint: pc, rec: rc } = makePaint(Paint, phone)
  iosSheet({
    paint: pc,
    scene: { tree: [{ type: 'Form', sheet: 1, elements: [{ kind: 'progress', value: 50, total: 100, style: 'circular', text: 'Syncing' }] }], colors: [] },
    images: {}, scroll: 0, dark: false, repaint() {}, animate() {}, activate() {},
  }, 1)
  assert.ok(rc.texts.some(t => t.text === 'Syncing'))
  const progArcs = rc.arcs.filter(a => Math.abs(a.r - 14) < 0.2)
  assert.equal(progArcs.length, 2)
  const activeArc = progArcs.find(a => a.color === '#007aff')
  assert.ok(activeArc)
  assert.ok(Math.abs((activeArc.end - activeArc.start) - Math.PI) < 0.05, '50% circular progress should sweep 180°')

  // 4. Indeterminate ProgressView() keeps centered rotating 10-spoke spinner
  const { paint: pi, rec: ri } = makePaint(Paint, phone)
  let animI = 0
  iosSheet({
    paint: pi,
    scene: { tree: [{ type: 'Form', sheet: 1, elements: [{ kind: 'progress' }] }], colors: [] },
    images: {}, scroll: 0, dark: true, repaint() {}, animate() { animI++ }, activate() {},
  }, 1)
  assert.equal(animI, 1)
  assert.equal(ri.lines.filter(l => Math.abs(l.width - 2.1) < 0.05).length, 10)
})

test('Gauge renders sleek linear capsule bar with value label and circular arc gauge', () => {
  const { Paint, iosScene } = loadRealm()
  const { paint, rec } = makePaint(Paint, phone)
  iosScene({
    paint,
    scene: {
      tree: [{
        type: 'Metrics',
        elements: [
          { kind: 'gauge', text: 'CPU Load', value: 72, min: 0, max: 100 },
          { kind: 'gauge', text: 'Battery', value: 0.8, min: 0, max: 1, style: 'circular' },
        ],
      }],
      colors: [],
    },
    images: {}, scroll: 0, dark: true, repaint() {}, activate() {},
  })

  // Linear gauge
  assert.ok(rec.texts.some(t => t.text === 'CPU Load'))
  assert.ok(rec.texts.some(t => t.text === '72'))
  const track = rec.boxes.find(b => b.h === 6 && b.r === 3 && b.color === 'rgba(120,120,128,0.24)')
  const fillBar = rec.boxes.find(b => b.h === 6 && b.r === 3 && b.color === '#0a84ff')
  assert.ok(track && fillBar)
  assert.ok(Math.abs(fillBar.w / track.w - 0.72) < 0.02)

  // Circular gauge
  assert.ok(rec.texts.some(t => t.text === 'Battery'))
  assert.ok(rec.texts.some(t => t.text === '0.8'))
  const gaugeArcs = rec.arcs.filter(a => Math.abs(a.r - 22) < 0.2)
  assert.equal(gaugeArcs.length, 2)
  const activeGaugeArc = gaugeArcs.find(a => a.color === '#0a84ff')
  assert.ok(activeGaugeArc)
  assert.ok(Math.abs((activeGaugeArc.end - activeGaugeArc.start) - (270 * 0.8 * Math.PI / 180)) < 0.05)
})

test('Toggle renders authentic 51x31pt pill switch with 27pt white thumb, shadow, and full-row hit target', () => {
  const { Paint, iosScene } = loadRealm()
  const actions = []
  const { paint, rec } = makePaint(Paint, phone)
  iosScene({
    paint,
    scene: {
      tree: [{
        type: 'Settings',
        elements: [
          { kind: 'toggle', text: 'Wi-Fi', selected: true, action: 101 },
          { kind: 'toggle', text: 'Bluetooth', selected: false, action: 102 },
          { kind: 'toggle', text: 'Locked', selected: true, action: 103, disabled: true },
        ],
      }],
      colors: [],
    },
    images: {}, scroll: 0, dark: false, repaint() {}, activate: id => actions.push(id),
  })

  const onTrack = rec.boxes.filter(b => b.w === 51 && b.h === 31 && b.color === '#34c759')
  const offTrack = rec.boxes.filter(b => b.w === 51 && b.h === 31 && b.color === 'rgba(120,120,128,0.18)')
  const thumbs = rec.boxes.filter(b => b.w === 27 && b.h === 27 && b.color === '#ffffff')
  assert.equal(onTrack.length, 2) // Wi-Fi + Locked
  assert.equal(offTrack.length, 1) // Bluetooth
  assert.equal(thumbs.length, 3)

  // ON thumb is shifted right (+22pt from track x); OFF thumb is on left (+2pt from track x)
  assert.equal(Math.round(thumbs[0].x - onTrack[0].x), 22)
  assert.equal(Math.round(thumbs[1].x - offTrack[0].x), 2)
  assert.ok(rec.shadows.length >= 3, 'toggle thumbs should cast a shadow')

  // Hit targets work for enabled toggles and exclude disabled toggles
  const wifiHit = paint.controls.find(c => c.label === 'Wi-Fi')
  const btHit = paint.controls.find(c => c.label === 'Bluetooth')
  const lockedHit = paint.controls.find(c => c.label === 'Locked')
  assert.ok(wifiHit && btHit)
  assert.equal(lockedHit, undefined)
  assert.ok(wifiHit.width > 300, 'full toggle row should be tappable')
  wifiHit.perform()
  btHit.perform()
  assert.deepEqual(actions, [101, 102])
})

test('Slider renders 4pt track, blue active fill, and 28pt circular thumb positioned proportionally', () => {
  const { Paint, iosScene } = loadRealm()
  const actions = []
  const { paint, rec } = makePaint(Paint, phone)
  iosScene({
    paint,
    scene: {
      tree: [{
        type: 'Audio',
        elements: [
          { kind: 'slider', text: 'Volume', value: 75, min: 0, max: 100, action: 201 },
          { kind: 'slider', text: 'Balance', value: '0', min: -50, max: 50, action: 202 },
        ],
      }],
      colors: [],
    },
    images: {}, scroll: 0, dark: true, repaint() {}, activate: id => actions.push(id),
  })

  const tracks = rec.boxes.filter(b => b.h === 4 && b.color === 'rgba(120,120,128,0.28)')
  const fills = rec.boxes.filter(b => b.h === 4 && b.color === '#0a84ff')
  const thumbs = rec.boxes.filter(b => b.w === 28 && b.h === 28 && b.r === 14 && b.color === '#ffffff')
  assert.equal(tracks.length, 2)
  assert.equal(fills.length, 2)
  assert.equal(thumbs.length, 2)

  // Volume = 75% along track travel
  const volTravel = tracks[0].w - 28
  const volActual = (thumbs[0].x - tracks[0].x) / volTravel
  assert.ok(Math.abs(volActual - 0.75) < 0.01, `expected Volume thumb at 75%, got ${volActual}`)

  // Balance = 0 in [-50, 50] => 50% (dead center)
  const balTravel = tracks[1].w - 28
  const balActual = (thumbs[1].x - tracks[1].x) / balTravel
  assert.ok(Math.abs(balActual - 0.5) < 0.01, `expected Balance thumb at 50%, got ${balActual}`)

  const volHit = paint.controls.find(c => c.label === 'Volume')
  assert.ok(volHit)
  volHit.perform()
  assert.deepEqual(actions, [201])
})

test('Stepper renders 94x32pt Liquid Glass capsule with hairline, minus/plus symbols, and separate hit targets', () => {
  const { Paint, iosSheet } = loadRealm()
  const actions = []
  const { paint, rec } = makePaint(Paint, phone)
  iosSheet({
    paint,
    scene: {
      tree: [{
        type: 'Order',
        sheet: 1,
        elements: [
          { kind: 'stepper', text: 'Guests', value: 4, action: 301, decrementAction: 302 },
          { kind: 'stepper', text: 'Locked', value: 1, action: 303, decrementAction: 304, disabled: true },
        ],
      }],
      colors: [],
    },
    images: {}, scroll: 0, dark: true, repaint() {}, activate: id => actions.push(id),
  }, 1)

  const capsules = rec.glassCalls.filter(g => g.w === 94 && g.h === 32 && g.r === 16)
  assert.equal(capsules.length, 2)
  const cap = capsules[0]

  // Centered vertical hairline dividing the capsule at cap.x + 47
  const divider = rec.lines.find(l => Math.abs(l.x1 - (cap.x + 47)) < 0.5 && Math.abs(l.x2 - (cap.x + 47)) < 0.5)
  assert.ok(divider, 'expected vertical center hairline in stepper capsule')

  // Distinct value caption displayed alongside label
  assert.ok(rec.texts.some(t => t.text === 'Guests'))
  assert.ok(rec.texts.some(t => t.text === '4'))

  // Separate decrement (left) and increment (right) hit targets
  const decHit = paint.controls.find(c => c.label === 'Guests −')
  const incHit = paint.controls.find(c => c.label === 'Guests +')
  assert.ok(decHit && incHit)
  assert.equal(Math.round(decHit.width), 47)
  assert.equal(Math.round(incHit.width), 47)
  assert.equal(Math.round(incHit.x), Math.round(decHit.x + 47))
  decHit.perform()
  incHit.perform()
  assert.deepEqual(actions, [302, 301])

  // Disabled stepper emits no hit targets
  assert.equal(paint.controls.find(c => c.label === 'Locked −'), undefined)
  assert.equal(paint.controls.find(c => c.label === 'Locked +'), undefined)
})

test('Segmented Picker renders 36pt Liquid Glass capsule, elevated active pill, and unselected divider hairlines', () => {
  const { Paint, iosSheet } = loadRealm()
  const actions = []
  const { paint, rec } = makePaint(Paint, phone)
  iosSheet({
    paint,
    scene: {
      tree: [{
        type: 'View',
        sheet: 1,
        elements: [{
          kind: 'picker',
          style: 'segmented',
          children: [
            { kind: 'text', text: 'Day', selected: true, action: 401 },
            { kind: 'text', text: 'Week', selected: false, action: 402 },
            { kind: 'text', text: 'Month', selected: false, action: 403 },
          ],
        }],
      }],
      colors: [],
    },
    images: {}, scroll: 0, dark: false, repaint() {}, activate: id => actions.push(id),
  }, 1)

  const outer = rec.glassCalls.find(g => g.h === 36 && g.r === 18)
  const activePill = rec.glassCalls.find(g => g.h === 32 && g.r === 16 && g.elevation > 0)
  assert.ok(outer, 'expected 36pt frosted Liquid Glass segmented container')
  assert.ok(activePill, 'expected elevated Liquid Glass active segment pill')

  // Only 1 vertical divider hairline (between unselected Week and Month, NOT between selected Day and Week)
  const segDividers = rec.lines.filter(l => Math.abs(l.x1 - l.x2) < 0.1 && Math.abs((l.y2 - l.y1) - 18) < 1)
  assert.equal(segDividers.length, 1)

  for (const label of ['Day', 'Week', 'Month']) {
    const h = paint.controls.find(c => c.label === label)
    assert.ok(h, `expected hit target for segment ${label}`)
    h.perform()
  }
  assert.deepEqual(actions, [401, 402, 403])
})

test('DisclosureGroup shows chevron.right collapsed and chevron.down with indented interactive children expanded', () => {
  const { Paint, iosScene } = loadRealm()
  const actions = []
  const makeGroup = selected => ({
    kind: 'disclosure',
    text: 'Advanced Options',
    selected,
    action: 500,
    children: [
      { kind: 'toggle', text: 'Verbose Logs', selected: true, action: 501 },
      { kind: 'text', text: 'Diagnostic details' },
    ],
  })

  // Collapsed
  const { paint: p1, rec: r1 } = makePaint(Paint, phone)
  iosScene({
    paint: p1,
    scene: { tree: [{ type: 'Settings', elements: [makeGroup(false)] }], colors: [] },
    images: {}, scroll: 0, dark: true, repaint() {}, activate: id => actions.push(id),
  })
  assert.ok(r1.texts.some(t => t.text === 'Advanced Options'))
  assert.equal(r1.texts.some(t => t.text === 'Verbose Logs'), false)
  assert.ok(r1.vectors.some(v => v.d.includes('M8.3 3.3L16.9 12')), 'collapsed disclosure should draw chevron.right')
  p1.controls.find(c => c.label === 'Advanced Options').perform()

  // Expanded
  const { paint: p2, rec: r2 } = makePaint(Paint, phone)
  iosScene({
    paint: p2,
    scene: { tree: [{ type: 'Settings', elements: [makeGroup(true)] }], colors: [] },
    images: {}, scroll: 0, dark: true, repaint() {}, activate: id => actions.push(id),
  })
  const headerText = r2.texts.find(t => t.text === 'Advanced Options')
  const childToggle = r2.texts.find(t => t.text === 'Verbose Logs')
  assert.ok(headerText && childToggle)
  assert.ok(childToggle.x >= headerText.x + 15, 'expanded children must be indented')
  assert.ok(r2.texts.some(t => t.text === 'Diagnostic details'))
  assert.ok(r2.vectors.some(v => v.d.includes('M3.25 8L12 16.5')), 'expanded disclosure should draw chevron.down')
  p2.controls.find(c => c.label === 'Verbose Logs').perform()
  assert.deepEqual(actions, [500, 501])
})

test('ContentUnavailableView renders centered 44pt icon, 20pt bold title, 15pt description, and glass button', () => {
  const { Paint, iosScene } = loadRealm()
  const actions = []
  const { paint, rec } = makePaint(Paint, phone)
  iosScene({
    paint,
    scene: {
      tree: [{
        type: 'Search',
        elements: [{
          kind: 'empty',
          system: 'magnifyingglass',
          text: 'No Results',
          value: 'Check the spelling or try a new search.',
          children: [{ kind: 'button', text: 'Clear Search', action: 601 }],
        }],
      }],
      colors: [],
    },
    images: {}, scroll: 0, dark: true, repaint() {}, activate: id => actions.push(id),
  })

  const title = rec.texts.find(t => t.text === 'No Results')
  assert.ok(title)
  assert.equal(title.align, 'center')
  assert.ok(title.font.includes('700 20px'), `expected bold 20pt title, got ${title.font}`)
  assert.ok(rec.texts.some(t => t.text.includes('Check the spelling')))
  assert.ok(rec.vectors.length > 0, 'expected centered 44pt SF Symbol vector')
  const glassBtn = rec.glassCalls.find(g => g.h === 42 && g.r === 21)
  assert.ok(glassBtn, 'expected centered Liquid Glass primary action button')
  const btnHit = paint.controls.find(c => c.label === 'Clear Search')
  assert.ok(btnHit)
  btnHit.perform()
  assert.deepEqual(actions, [601])
})

test('iOS 26 Floating Liquid Glass Bottom Tab Bar renders above home indicator with active pill, badges, and hits', () => {
  const { Paint, iosScene } = loadRealm()
  const actions = []
  const { paint, rec } = makePaint(Paint, phone)
  iosScene({
    paint,
    scene: {
      tree: [{
        type: 'App',
        collection: 'list',
        elements: [
          { kind: 'title', text: 'Inbox' },
          { kind: 'text', text: 'Hello World' },
          {
            kind: 'tabbar',
            children: [
              { text: 'Home', system: 'star.fill', selected: true, action: 701 },
              { text: 'Alerts', system: 'bell', badge: 5, selected: false, action: 702 },
              { text: 'Settings', system: 'slider.horizontal.3', badge: 0, selected: false, action: 703 },
            ],
          },
        ],
      }],
      colors: [],
    },
    images: {}, scroll: 0, dark: true, repaint() {}, activate: id => actions.push(id),
  })

  const tabGlass = rec.glassCalls.find(g => g.r === 28 && g.h === 62 && g.elevation === 1)
  assert.ok(tabGlass, 'expected floating Liquid Glass tab bar pill (r=28, h=62, elevation=1)')
  assert.ok(tabGlass.y + tabGlass.h <= phone.height - phone.bottom + 0.5, 'tab bar must sit cleanly above bottom home indicator')

  // Compact 10pt tab labels
  for (const name of ['Home', 'Alerts', 'Settings']) {
    const lbl = rec.texts.find(t => t.text === name)
    assert.ok(lbl, `expected tab label ${name}`)
    assert.ok(lbl.font.includes('10px'), `expected 10pt tab label, got ${lbl.font}`)
  }

  // Inner luminous active pill highlight behind selected tab
  const activePill = rec.boxes.find(b => b.r === 24 && b.color === 'rgba(255,255,255,0.16)')
  assert.ok(activePill, 'expected inner luminous active pill behind selected tab')

  // Red numeric badge pill for Alerts (badge: 5), NOT for Settings (badge: 0)
  const badgePill = rec.boxes.find(b => b.color === '#ff3b30' && b.h === 18)
  assert.ok(badgePill, 'expected red #ff3b30 badge pill')
  assert.ok(rec.texts.some(t => t.text === '5' && t.color === '#ffffff'))
  assert.equal(rec.texts.some(t => t.text === '0' && t.color === '#ffffff'), false)

  // All 3 tabs have full tap hit targets
  for (const name of ['Home', 'Alerts', 'Settings']) {
    const h = paint.controls.find(c => c.label === name)
    assert.ok(h && h.height === 62)
    h.perform()
  }
  assert.deepEqual(actions, [701, 702, 703])

  // Also verify placement === 'tab' alternative schema
  const { paint: p2, rec: r2 } = makePaint(Paint, phone)
  iosScene({
    paint: p2,
    scene: {
      tree: [{
        type: 'App',
        elements: [
          { kind: 'text', text: 'Body' },
          { kind: 'button', placement: 'tab', text: 'Feed', system: 'globe', selected: true, action: 711 },
          { kind: 'button', placement: 'tab', text: 'Search', system: 'magnifyingglass', action: 712 },
        ],
      }],
      colors: [],
    },
    images: {}, scroll: 0, dark: false, repaint() {}, activate() {},
  })
  assert.ok(r2.glassCalls.some(g => g.r === 28 && g.h === 62), 'placement === "tab" should also render floating Liquid Glass tab bar')
})

test('opacity modifier applies alpha cleanly and restores 1.0; redacted renders skeleton pills without leaking text', () => {
  const { Paint, iosScene } = loadRealm()
  const { paint, rec } = makePaint(Paint, phone)
  iosScene({
    paint,
    scene: {
      tree: [{
        type: 'Privacy',
        elements: [
          { kind: 'toggle', text: 'Dimmed Toggle', selected: true, opacity: 0.4, action: 801 },
          { kind: 'toggle', text: 'Full Opacity', selected: false, action: 802 },
          { kind: 'text', text: 'Top Secret Balance $9,999', redacted: true },
          { kind: 'text', text: 'Public Caption' },
        ],
      }],
      colors: [],
    },
    images: {}, scroll: 0, dark: true, repaint() {}, activate() {},
  })

  const dimLabel = rec.texts.find(t => t.text === 'Dimmed Toggle')
  const fullLabel = rec.texts.find(t => t.text === 'Full Opacity')
  assert.ok(dimLabel && fullLabel)
  assert.ok(Math.abs(dimLabel.alpha - 0.4) < 0.01, `expected alpha 0.4 on dimmed toggle, got ${dimLabel.alpha}`)
  assert.equal(fullLabel.alpha, 1, 'alpha must be restored to 1.0 after dimmed node')
  assert.equal(rec.alpha(), 1, 'final canvas alpha must be 1.0')
  assert.equal(rec.depth(), 0, 'save/restore stack must be balanced')

  // Redacted text is replaced by soft rounded skeleton pill and NOT drawn or leaked in paint.text
  assert.equal(rec.texts.some(t => t.text.includes('Top Secret')), false)
  assert.equal(paint.text.some(t => t.includes('Top Secret')), false)
  assert.ok(rec.texts.some(t => t.text === 'Public Caption'))
  const skeleton = rec.boxes.find(b => b.color === 'rgba(142,142,147,0.28)')
  assert.ok(skeleton, 'expected redacted placeholder skeleton pill rgba(142,142,147,0.28)')
})

test('UIKit renders CALayer styling and native UISwitch/UISlider/UISegmentedControl/UIProgressView/UIActivityIndicatorView', () => {
  const { Paint, iosUIKit } = loadRealm(0)
  const actions = []
  let animated = 0
  const { paint, rec } = makePaint(Paint, phone)
  const elements = [
    {
      kind: 'view', text: 'Styled Card',
      bounds: { x: 16, y: 60, width: 358, height: 60 },
      background: '#1c1c1e', cornerRadius: 16, borderWidth: 2, borderColor: '#0a84ff',
      shadowRadius: 8, shadowColor: 'rgba(0,0,0,0.4)', opacity: 0.75, clipsToBounds: true,
    },
    { kind: 'control', controlKind: 'switch', selected: true, action: 901, text: 'Dark Mode', bounds: { x: 16, y: 140, width: 60, height: 34 } },
    { kind: 'control', controlKind: 'slider', value: 0.5, min: 0, max: 1, action: 902, text: 'Gain', bounds: { x: 16, y: 190, width: 300, height: 34 } },
    { kind: 'control', controlKind: 'segmented', segments: ['Map', 'Transit', 'Satellite'], selectedSegment: 1, action: 903, bounds: { x: 16, y: 240, width: 358, height: 36 } },
    { kind: 'control', controlKind: 'progress', progress: 0.4, bounds: { x: 16, y: 295, width: 300, height: 12 } },
    { kind: 'control', controlKind: 'spinner', bounds: { x: 180, y: 325, width: 30, height: 30 } },
    { kind: 'control', controlKind: 'image', system: 'star.fill', bounds: { x: 16, y: 370, width: 32, height: 32 } },
    { kind: 'text', text: 'Hidden Secret', redacted: true, bounds: { x: 16, y: 420, width: 200, height: 24 } },
  ]
  iosUIKit({
    paint, scene: { tree: [{ framework: 'UIKit', elements }], colors: [] },
    images: {}, scroll: 0, dark: true, repaint() {}, animate() { animated++ }, activate: id => actions.push(id),
  })

  // CALayer styling: opacity, shadow, border stroke
  const cardLabel = rec.texts.find(t => t.text === 'Styled Card')
  assert.ok(cardLabel && Math.abs(cardLabel.alpha - 0.75) < 0.01)
  assert.ok(rec.shadows.some(s => s.color === 'rgba(0,0,0,0.4)'))
  assert.ok(rec.strokes.some(s => s.color === '#0a84ff' && s.lineWidth === 2))

  // Native UIKit controls
  assert.ok(rec.boxes.some(b => b.w === 51 && b.h === 31 && b.color === '#30d158'), 'UISwitch rendered')
  assert.ok(rec.boxes.some(b => b.w === 28 && b.h === 28 && b.color === '#ffffff'), 'UISlider thumb rendered')
  assert.ok(rec.texts.some(t => t.text === 'Map') && rec.texts.some(t => t.text === 'Transit') && rec.texts.some(t => t.text === 'Satellite'))
  assert.ok(rec.boxes.some(b => b.h === 4 && b.color === '#0a84ff' && Math.abs(b.w - 120) < 2), 'UIProgressView 40% of 300pt = 120pt')
  assert.equal(animated, 1, 'UIActivityIndicatorView requests animation')
  assert.equal(rec.lines.filter(l => Math.abs(l.width - 2.1) < 0.05).length, 10, 'UIActivityIndicatorView draws 10 spokes')
  assert.ok(rec.vectors.length > 0, 'UIImageView system symbol rendered')

  // Redacted UIKit label draws skeleton pill and omits text
  assert.equal(rec.texts.some(t => t.text === 'Hidden Secret'), false)
  assert.ok(rec.boxes.some(b => b.color === 'rgba(142,142,147,0.28)'))

  // Hit targets work for UISwitch, UISlider, and UISegmentedControl segments
  paint.controls.find(c => c.label === 'Dark Mode').perform()
  paint.controls.find(c => c.label === 'Gain').perform()
  paint.controls.find(c => c.label === 'Transit').perform()
  assert.deepEqual(actions, [901, 902, 903])
  assert.equal(rec.alpha(), 1, 'UIKit must restore alpha to 1.0')
  assert.equal(rec.depth(), 0, 'UIKit save/restore stack must be balanced')

  // Minimal mock Paint safety (no optional ctx/pen methods)
  const minimalHits = []
  const minimalPaint = {
    m: phone,
    ctx: { save() {}, beginPath() {}, rect() {}, clip() {}, restore() {} },
    label() {},
    box() {},
    hit(label, x, y, width, height, perform) { minimalHits.push({ label, x, y, width, height, perform }) },
  }
  assert.doesNotThrow(() => iosUIKit({
    paint: minimalPaint,
    scene: { tree: [{ framework: 'UIKit', elements }], colors: [] },
    dark: true,
    activate() {},
  }))
  assert.ok(minimalHits.length >= 5)
})
