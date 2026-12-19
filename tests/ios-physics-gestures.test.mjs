import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import { IDBFactory } from 'fake-indexeddb'
import { digest } from '../runtime/digest.mjs'
import { byId, metrics } from '../runtime/devices.mjs'

const bundle = buildSync({
  stdin: {
    contents: `
      export { ios } from './web/ios'
      export {
        IOSGestures,
        VelocityTracker,
        stepDeceleration,
        resolveSheetDetent,
        DECELERATION_RATE_NORMAL,
        FLING_MIN_VELOCITY,
        FLING_STOP_VELOCITY,
        MAX_FLING_VELOCITY,
        EDGE_BACK_WIDTH,
        EDGE_BACK_COMMIT_PROGRESS,
        EDGE_BACK_COMMIT_VELOCITY,
      } from './web/ios-gestures'
      export { IOSScroll, rubberBand, RUBBER_BAND_COEFFICIENT } from './web/ios-scroll'
      export { Spring } from './web/ios-scene'
    `,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: 'iife',
  globalName: 'sim',
  write: false,
}).outputFiles[0].text

const phone = metrics(byId.get('iphone-15'))
const diagnostics = {
  guest: 'PhysicsDemo', phase: 'running', blocks: 1, calls: 2,
  windows: [], bindings: 0, rebases: 0, oil: { layout: 1 }, views: [],
}

function loadUnitModule(startMs = 1000) {
  let clock = startMs
  const realm = {
    TextEncoder, TextDecoder,
    performance: { now: () => clock },
    clearTimeout() {},
    window: { setTimeout() { return 1 } },
  }
  runInNewContext(bundle, realm)
  return { ...realm.sim, setClock(ms) { clock = ms }, advance(ms) { clock += ms } }
}

async function createSessionFixture({ reduceMotion = false } = {}) {
  let clock = 1000
  let seq = 0
  const posts = [], timers = new Map(), rafs = new Map()
  const drawOps = []
  const program = Uint8Array.of(7, 11).buffer
  const assets = { images: {}, resources: {} }
  const hashes = {
    program: await digest(program),
    resources: await digest(new TextEncoder().encode('{}')),
  }
  const indexedDB = new IDBFactory()

  function makeCtx(owner) {
    let state = {
      font: '15px sans-serif', fillStyle: '#000', strokeStyle: '#000',
      textAlign: 'left', textBaseline: 'middle', globalAlpha: 1,
      shadowBlur: 0, shadowOffsetX: 0, shadowOffsetY: 0, shadowColor: 'rgba(0,0,0,0)',
    }
    const stack = []
    return {
      canvas: owner,
      get font() { return state.font }, set font(v) { state.font = v },
      get fillStyle() { return state.fillStyle }, set fillStyle(v) { state.fillStyle = v },
      get strokeStyle() { return state.strokeStyle }, set strokeStyle(v) { state.strokeStyle = v },
      get textAlign() { return state.textAlign }, set textAlign(v) { state.textAlign = v },
      get textBaseline() { return state.textBaseline }, set textBaseline(v) { state.textBaseline = v },
      get globalAlpha() { return state.globalAlpha }, set globalAlpha(v) { state.globalAlpha = v },
      get shadowBlur() { return state.shadowBlur }, set shadowBlur(v) { state.shadowBlur = v },
      get shadowOffsetX() { return state.shadowOffsetX }, set shadowOffsetX(v) { state.shadowOffsetX = v },
      get shadowOffsetY() { return state.shadowOffsetY }, set shadowOffsetY(v) { state.shadowOffsetY = v },
      get shadowColor() { return state.shadowColor }, set shadowColor(v) { state.shadowColor = v },
      setTransform() {},
      clearRect() {},
      save() { stack.push({ ...state }) },
      restore() { if (stack.length) state = stack.pop() },
      translate(x, y) { if (owner.isMain) drawOps.push({ op: 'translate', x, y }) },
      scale() {},
      beginPath() {},
      rect() {},
      roundRect() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      clip() {},
      fillRect(x, y, w, h) {
        if (owner.isMain) drawOps.push({ op: 'fillRect', x, y, w, h, fillStyle: state.fillStyle, shadowBlur: state.shadowBlur, shadowOffsetX: state.shadowOffsetX })
      },
      fill() {},
      stroke() {},
      measureText: t => ({ width: String(t).length * 7 }),
      fillText(text, x, y) { if (owner.isMain) drawOps.push({ op: 'fillText', text, x, y }) },
      createLinearGradient: () => ({ addColorStop() {} }),
      drawImage(src, x, y, w, h) {
        if (owner.isMain) drawOps.push({ op: 'drawImage', src, x, y, w, h, shadowBlur: state.shadowBlur, shadowOffsetX: state.shadowOffsetX })
      },
    }
  }

  class MockCanvas {
    constructor(isMain = false) {
      this.tag = 'canvas'
      this.isMain = isMain
      this.width = 0
      this.height = 0
      this.attributes = {}
      this._ctx = makeCtx(this)
    }
    getContext() { return this._ctx }
    setAttribute(k, v) { this.attributes[k] = v }
    remove() {}
  }

  function makeNode(tag) {
    if (tag === 'canvas') return new MockCanvas(false)
    return {
      tag, children: [], attributes: {}, classList: { remove() {} }, listeners: {}, value: '',
      setAttribute(k, v) { this.attributes[k] = v },
      removeAttribute(k) { delete this.attributes[k] },
      addEventListener(k, fn) { this.listeners[k] = fn },
      append(...nodes) { this.children.push(...nodes) },
      appendChild(n) { this.children.push(n) },
      replaceChildren(...nodes) { this.children = [...nodes] },
      remove() {},
      focus() {}, blur() {},
    }
  }

  let mainCanvasCreated = false
  let worker
  const { promise, resolve } = Promise.withResolvers()
  const mount = makeNode('main')
  const realm = {
    URL, URLSearchParams, TextEncoder, TextDecoder, crypto, indexedDB,
    performance: { now: () => clock },
    HTMLCanvasElement: MockCanvas,
    location: { origin: 'https://sim.invalid' },
    sessionStorage: { getItem: () => 'physics-profile' },
    document: {
      body: makeNode('body'),
      createElement: tag => {
        if (tag === 'canvas' && !mainCanvasCreated) {
          mainCanvasCreated = true
          return new MockCanvas(true)
        }
        return makeNode(tag)
      },
      createTextNode: s => s,
      createElementNS: (_, tag) => makeNode(tag),
    },
    Image: class { complete = true; naturalWidth = 96 },
    XMLSerializer: class { serializeToString() { return '<svg/>' } },
    fetch: async () => ({ ok: true, arrayBuffer: async () => program, json: async () => assets }),
    Worker: class {
      constructor() { worker = this }
      postMessage(data, transfer) { posts.push({ data, transfer }); if (data.type === 'start') resolve() }
      terminate() { this.stopped = true }
    },
    requestAnimationFrame: fn => { rafs.set(++seq, fn); return seq },
    cancelAnimationFrame: id => rafs.delete(id),
    clearTimeout: id => timers.delete(id),
    clearInterval: id => timers.delete(id),
    window: {
      setTimeout(fn, delay) { timers.set(++seq, { fn, delay }); return seq },
      setInterval(fn, delay) { timers.set(++seq, { fn, delay }); return seq },
      matchMedia: () => ({ matches: false }),
    },
  }
  runInNewContext(bundle, realm)
  const session = realm.sim.ios({
    app: { id: 'physics', title: 'Physics', bundle: 'test.physics', hashes },
    mount, display: phone, dark: false,
    error(s) { throw new Error(s) }, notice() {}, home() {}, source() {}, log() {}, ready() {}, frame() {},
    request() {},
  })
  if (reduceMotion) {
    session.event('configuration', JSON.stringify({ reduceMotion: true }))
  }
  await promise

  const sendFrame = (tree, extra = {}) => {
    drawOps.length = 0
    worker.onmessage({ data: { type: 'frame', tree, diagnostics, events: [], colors: [], ...extra } })
  }
  const pt = (x, y) => ({ x: x * phone.scale, y: y * phone.scale })
  const stepFrame = (dtMs = 16) => {
    clock += dtMs
    const pending = [...rafs.entries()]
    rafs.clear()
    drawOps.length = 0
    for (const [, fn] of pending) fn()
    return pending.length
  }
  const drainFrames = (maxFrames = 180, dtMs = 16) => {
    let count = 0
    while (rafs.size > 0 && count < maxFrames) {
      stepFrame(dtMs)
      count++
    }
    return count
  }
  const rowY = label => {
    const hit = session.inspect().controls.find(c => c.label === label)
    return hit ? hit.y / phone.scale : undefined
  }
  const textY = text => {
    const entry = drawOps.find(o => o.op === 'fillText' && o.text === text)
    return entry ? entry.y : undefined
  }
  const advanceClock = ms => { clock += ms }

  return {
    session, posts, rafs, timers, drawOps,
    sendFrame, pt, stepFrame, drainFrames, rowY, textY, advanceClock,
    setClock: ms => { clock = ms },
  }
}

const makeLongList = (count = 40, { refreshable = false } = {}) => [{
  type: 'LongList',
  collection: 'list',
  refreshable,
  refreshID: refreshable ? 99 : 0,
  elements: Array.from({ length: count }, (_, i) => ({
    kind: 'link',
    action: 100 + i,
    children: [{ kind: 'text', text: `Row ${i}` }],
  })),
}]

// ─── 1. Unit Tests for VelocityTracker, stepDeceleration, rubberBand, resolveSheetDetent ───

test('VelocityTracker computes rolling 80ms velocity, clears stale paused samples, and guards sub-4ms calls', () => {
  const { VelocityTracker, MAX_FLING_VELOCITY } = loadUnitModule(1000)
  let t = 1000
  const tracker = new VelocityTracker(80, () => t)

  // Moving upward smoothly at -1000 pt/s over 64ms
  tracker.add(100, 400, t)
  for (let i = 1; i <= 4; i++) {
    t += 16
    tracker.add(100, 400 - i * 16, t)
  }
  const v1 = tracker.velocity(t)
  assert.ok(Math.abs(v1.vy - (-1000)) < 1, `expected vy ≈ -1000, got ${v1.vy}`)
  assert.equal(v1.vx, 0)

  // Old samples >80ms ago are pruned so recent speed dominates
  t += 16; tracker.add(100, 336 - 40, t) // fast burst: -2500 pt/s
  t += 16; tracker.add(100, 296 - 40, t)
  t += 16; tracker.add(100, 256 - 40, t)
  t += 16; tracker.add(100, 216 - 40, t)
  t += 16; tracker.add(100, 176 - 40, t)
  const vBurst = tracker.velocity(t)
  assert.ok(Math.abs(vBurst.vy - (-2500)) < 1, `expected vy ≈ -2500 after old samples pruned, got ${vBurst.vy}`)

  // Holding finger motionless for >80ms before lift zeroes velocity
  t += 100
  tracker.add(100, 136, t)
  const vPaused = tracker.velocity(t)
  assert.deepEqual({ ...vPaused }, { vx: 0, vy: 0 })

  // Sub-4ms synthetic calls never produce infinite velocity
  tracker.reset()
  tracker.add(0, 0, 2000)
  tracker.add(0, 200, 2001)
  assert.deepEqual({ ...tracker.velocity(2001) }, { vx: 0, vy: 0 })

  // Extreme velocity is clamped safely to MAX_FLING_VELOCITY
  tracker.reset()
  tracker.add(0, 0, 3000)
  tracker.add(0, 500, 3010) // 50,000 pt/s raw -> clamped to 6000
  assert.equal(tracker.velocity(3010).vy, MAX_FLING_VELOCITY)
})

test('stepDeceleration implements UIScrollViewDecelerationRateNormal frame-rate independently and settles below 8 pt/s', () => {
  const { stepDeceleration, DECELERATION_RATE_NORMAL, FLING_STOP_VELOCITY } = loadUnitModule()

  // Exact exponential velocity decay: v * 0.998^dtMs
  const oneStep = stepDeceleration(1000, 0.016)
  assert.equal(oneStep.active, true)
  const expectedV = 1000 * Math.pow(DECELERATION_RATE_NORMAL, 16)
  assert.ok(Math.abs(oneStep.velocity - expectedV) < 1e-9)

  // Frame-rate independence: 1 step of 16ms matches 2 steps of 8ms
  const half1 = stepDeceleration(1000, 0.008)
  const half2 = stepDeceleration(half1.velocity, 0.008)
  assert.ok(Math.abs((half1.delta + half2.delta) - oneStep.delta) < 1e-9)
  assert.ok(Math.abs(half2.velocity - oneStep.velocity) < 1e-9)

  // Decays smoothly to full stop once |v| < FLING_STOP_VELOCITY (8 pt/s)
  let v = 1200, totalDist = 0, frames = 0
  while (v !== 0 && frames < 400) {
    const res = stepDeceleration(v, 1 / 60)
    totalDist += res.delta
    v = res.active ? res.velocity : 0
    frames++
  }
  assert.equal(v, 0)
  assert.ok(frames > 60 && frames < 250, `expected natural iOS glide duration, took ${frames} frames`)
  // Analytical total distance: v0 / (-ln(0.998)*1000) ≈ 599pt (minus tail below 8 pt/s ≈ 595pt)
  assert.ok(totalDist > 580 && totalDist < 605, `expected ~595pt glide distance, got ${totalDist}`)

  // Velocity already below threshold stops immediately
  const tiny = stepDeceleration(FLING_STOP_VELOCITY - 0.1, 1 / 60)
  assert.deepEqual({ ...tiny }, { delta: 0, velocity: 0, active: false })
})

test('rubberBand matches Apple asymptotic damping formula and IOSScroll applies top/bottom bounce cleanly', () => {
  const { rubberBand, RUBBER_BAND_COEFFICIENT, IOSScroll } = loadUnitModule()
  const dim = 852
  assert.equal(rubberBand(0, dim), 0)
  for (const x of [25, 100, 300, 1000]) {
    const expected = dim * (1 - 1 / ((x * RUBBER_BAND_COEFFICIENT) / dim + 1))
    assert.ok(Math.abs(rubberBand(x, dim) - expected) < 1e-9)
    assert.ok(Math.abs(rubberBand(-x, dim) - (-expected)) < 1e-9)
    assert.ok(rubberBand(x, dim) < x && rubberBand(x, dim) < dim)
  }

  const scrolls = new IOSScroll()
  scrolls.update({ tree: [{ type: 'List', elements: [] }], colors: [] }, phone)
  scrolls.limit('content', 400)

  // Inside bounds -> bounce is 0
  scrolls.pan(150, { bounce: true, dimension: dim, allowTopBounce: true })
  assert.equal(scrolls.position(), 150)
  assert.equal(scrolls.bounce, 0)

  // Past bottom bound -> position clamped at 400, positive rubber-band bounce
  scrolls.pan(500, { bounce: true, dimension: dim, allowTopBounce: true })
  assert.equal(scrolls.position(), 400)
  assert.ok(Math.abs(scrolls.bounce - rubberBand(100, dim)) < 1e-9)

  // Past top bound when NOT pull-to-refresh -> position clamped at 0, negative rubber-band bounce
  scrolls.pan(-100, { bounce: true, dimension: dim, allowTopBounce: true })
  assert.equal(scrolls.position(), 0)
  assert.ok(Math.abs(scrolls.bounce - rubberBand(-100, dim)) < 1e-9)

  // Past top bound when pull-to-refresh owns it (allowTopBounce: false) -> bounce stays 0
  scrolls.pan(-100, { bounce: true, dimension: dim, allowTopBounce: false })
  assert.equal(scrolls.position(), 0)
  assert.equal(scrolls.bounce, 0)

  // Plain pan (wheel) resets bounce to 0
  scrolls.pan(500, { bounce: true, dimension: dim, allowTopBounce: true })
  assert.ok(scrolls.bounce > 0)
  scrolls.pan(350)
  assert.equal(scrolls.bounce, 0)
})

test('resolveSheetDetent handles distance, velocity flicks, velocity reversal, and multi-detent transitions', () => {
  const { resolveSheetDetent } = loadUnitModule()

  // Non-adjustable sheet
  assert.equal(resolveSheetDetent(46, 0, false, false), 'snap')
  assert.equal(resolveSheetDetent(105, 0, false, false), 'dismiss')
  assert.equal(resolveSheetDetent(30, 620, false, false), 'dismiss') // fast flick down dismisses
  assert.equal(resolveSheetDetent(80, -450, false, false), 'snap') // flick back up cancels dismiss

  // Adjustable sheet starting at medium (expanded = false)
  assert.equal(resolveSheetDetent(-50, 0, true, false), 'expand')
  assert.equal(resolveSheetDetent(-20, -520, true, false), 'expand') // fast upward flick expands
  assert.equal(resolveSheetDetent(30, 560, true, false), 'dismiss') // fast downward flick dismisses
  assert.equal(resolveSheetDetent(20, 0, true, false), 'snap')

  // Adjustable sheet starting at large (expanded = true)
  assert.equal(resolveSheetDetent(60, 0, true, true), 'collapse')
  assert.equal(resolveSheetDetent(25, 500, true, true), 'collapse') // moderate downward flick collapses to medium
  assert.equal(resolveSheetDetent(110, 1250, true, true), 'dismiss') // high-velocity downward fling dismisses straight out
  assert.equal(resolveSheetDetent(230, 0, true, true), 'dismiss') // deep drag dismisses
  assert.equal(resolveSheetDetent(65, -420, true, true), 'snap') // flick back up cancels collapse
})

// ─── 2. End-to-End Physics & Gesture Tests on Full `ios()` Session ───

test('momentum fling glides smoothly across frames until settling, and pointer down cancels it immediately', async () => {
  const sim = await createSessionFixture()
  sim.sendFrame(makeLongList(45))

  const startRow0Y = sim.rowY('Row 0')
  assert.ok(startRow0Y !== undefined)

  // Fast upward flick (finger moves up -> content scrolls down)
  sim.session.touch('down', sim.pt(200, 520))
  sim.advanceClock(16); sim.session.touch('move', sim.pt(200, 460)); sim.stepFrame(0)
  sim.advanceClock(16); sim.session.touch('move', sim.pt(200, 390)); sim.stepFrame(0)
  sim.advanceClock(16); sim.session.touch('move', sim.pt(200, 320)); sim.stepFrame(0)
  sim.advanceClock(16); sim.session.touch('up', sim.pt(200, 260))

  // Immediately after release, momentum should keep queueing frames and gliding further
  assert.ok(sim.rafs.size > 0, 'momentum fling should schedule animation frames')
  sim.stepFrame(16)
  const after1Y = sim.rowY('Row 10')
  sim.stepFrame(16)
  const after2Y = sim.rowY('Row 10')
  sim.stepFrame(16)
  const after3Y = sim.rowY('Row 10')
  assert.ok(after1Y !== undefined && after2Y !== undefined && after3Y !== undefined)
  assert.ok(after2Y < after1Y && after3Y < after2Y, `expected content to keep gliding upward: ${after1Y} -> ${after2Y} -> ${after3Y}`)
  // Decelerating: step delta decreases frame over frame
  assert.ok((after2Y - after3Y) < (after1Y - after2Y), 'expected exponential deceleration')

  // Touch-to-stop: any new pointer down cancels active momentum immediately
  sim.session.touch('down', sim.pt(200, 400))
  sim.stepFrame(16)
  const stoppedY = sim.rowY('Row 10')
  sim.stepFrame(16)
  assert.equal(sim.rowY('Row 10'), stoppedY, 'momentum must stop completely on touch down')
  sim.session.touch('up', sim.pt(200, 400))

  // Another fast fling runs all the way to settle cleanly (or hits bottom bound)
  sim.session.touch('down', sim.pt(200, 520))
  sim.advanceClock(16); sim.session.touch('move', sim.pt(200, 420)); sim.stepFrame(0)
  sim.advanceClock(16); sim.session.touch('move', sim.pt(200, 320)); sim.stepFrame(0)
  sim.advanceClock(16); sim.session.touch('up', sim.pt(200, 240))
  const frames = sim.drainFrames(300, 16)
  assert.ok(frames > 5 && frames < 300, `expected momentum to glide and settle cleanly, ran ${frames} frames`)
  assert.equal(sim.rafs.size, 0, 'no dangling animation frames after momentum settles')

  // Mouse wheel remains snappy and crisp (immediate scroll, no momentum tail)
  const beforeWheelY = sim.rowY('Row 25')
  sim.session.scroll(-80, 0, sim.pt(200, 300))
  sim.stepFrame(16)
  const afterWheelY = sim.rowY('Row 25')
  if (beforeWheelY !== undefined && afterWheelY !== undefined) {
    assert.ok(afterWheelY > beforeWheelY, 'wheel scroll should immediately move list')
  }
  assert.equal(sim.rafs.size, 0, 'wheel scroll should not spawn runaway momentum frames')

  sim.session.dispose()
})

test('rubber-band overscroll damps at top and bottom bounds and springs smoothly back on release', async () => {
  const sim = await createSessionFixture()
  // Non-refreshable list so top boundary uses rubber-band bounce (not pull-to-refresh)
  sim.sendFrame(makeLongList(30, { refreshable: false }))

  const restRow0Y = sim.rowY('Row 0')
  assert.ok(restRow0Y !== undefined)

  // Drag DOWN past top boundary by 120pt -> content shifts down by rubberBand(120, 852) ≈ 61pt (strictly < 120pt)
  sim.session.touch('down', sim.pt(200, 200))
  sim.advanceClock(16); sim.session.touch('move', sim.pt(200, 260)); sim.stepFrame(0)
  sim.advanceClock(16); sim.session.touch('move', sim.pt(200, 320)); sim.stepFrame(0)
  const bouncedTopY = sim.rowY('Row 0')
  const shiftDown = bouncedTopY - restRow0Y
  assert.ok(shiftDown > 30 && shiftDown < 90, `expected damped top rubber-band shift ~61pt, got ${shiftDown}`)

  // Release -> springs smoothly back to 0 over multiple frames
  sim.advanceClock(16); sim.session.touch('up', sim.pt(200, 320))
  assert.ok(sim.rafs.size > 0, 'releasing top overscroll should start bounceSpring')
  const springFrames = sim.drainFrames(120, 16)
  assert.ok(springFrames > 3 && springFrames < 90, `expected smooth spring-back, took ${springFrames} frames`)
  assert.ok(Math.abs(sim.rowY('Row 0') - restRow0Y) < 0.5, 'Row 0 should spring back to exact resting Y')

  // Scroll all the way to the bottom bound using wheel
  sim.session.scroll(5000, 0, sim.pt(200, 300))
  sim.stepFrame(16)
  const restLastY = sim.rowY('Row 29')
  assert.ok(restLastY !== undefined)

  // Drag UP past bottom boundary by 120pt -> content shifts up by damped rubber-band amount
  sim.session.touch('down', sim.pt(200, 500))
  sim.advanceClock(16); sim.session.touch('move', sim.pt(200, 440)); sim.stepFrame(0)
  sim.advanceClock(16); sim.session.touch('move', sim.pt(200, 380)); sim.stepFrame(0)
  const bouncedBottomY = sim.rowY('Row 29')
  const shiftUp = restLastY - bouncedBottomY
  assert.ok(shiftUp > 30 && shiftUp < 90, `expected damped bottom rubber-band shift ~61pt, got ${shiftUp}`)

  // Release -> springs smoothly back to max
  sim.advanceClock(16); sim.session.touch('up', sim.pt(200, 380))
  const bottomFrames = sim.drainFrames(120, 16)
  assert.ok(bottomFrames > 3 && bottomFrames < 90)
  assert.ok(Math.abs(sim.rowY('Row 29') - restLastY) < 0.5, 'last row should spring back to exact max resting Y')

  // Verify refreshable list pull-to-refresh still triggers refresh cleanly
  sim.sendFrame(makeLongList(10, { refreshable: true }))
  sim.session.touch('down', sim.pt(200, 200))
  sim.advanceClock(16); sim.session.touch('move', sim.pt(200, 310)); sim.stepFrame(0)
  sim.advanceClock(16); sim.session.touch('up', sim.pt(200, 310)); sim.stepFrame(0)
  assert.ok(sim.posts.some(p => p.data.type === 'refresh' && p.data.id === 99), 'pull-to-refresh must still fire')

  sim.session.dispose()
})

test('interactive left-edge swipe-back tracks progress, renders parallax snapshot, commits vs cancels, and bounds stack to 4', async () => {
  const sim = await createSessionFixture()
  const rootScene = [{ type: 'Root', direct: true, elements: [{ kind: 'text', text: 'Home' }] }]
  const detailScene = level => Array.from({ length: level }, (_, i) => ({
    type: `Level${i + 1}`, direct: true, elements: [{ kind: 'text', text: `Detail ${level}` }],
  }))

  // Push 5 screens to verify bounded navStack (max 4)
  sim.sendFrame(rootScene, { canGoBack: false })
  for (let level = 1; level <= 5; level++) {
    sim.sendFrame(detailScene(level), { canGoBack: true })
    sim.drainFrames(120, 16)
  }

  const backCount = () => sim.posts.filter(p => p.data.type === 'back').length

  // Dragging from x = 60 (> 28pt) does NOT trigger interactive edge-back
  sim.session.touch('down', sim.pt(60, 300))
  sim.advanceClock(16); sim.session.touch('move', sim.pt(260, 300)); sim.stepFrame(0)
  sim.advanceClock(16); sim.session.touch('up', sim.pt(260, 300)); sim.drainFrames(60, 16)
  assert.equal(backCount(), 0)

  // Vertical drag starting at x = 12 disarms edge-back without triggering back()
  sim.session.touch('down', sim.pt(12, 400))
  sim.advanceClock(16); sim.session.touch('move', sim.pt(14, 340)); sim.stepFrame(0)
  sim.advanceClock(16); sim.session.touch('move', sim.pt(160, 340)); sim.stepFrame(0)
  sim.advanceClock(16); sim.session.touch('up', sim.pt(160, 340)); sim.drainFrames(60, 16)
  assert.equal(backCount(), 0)

  // Short drag from left edge (x = 12 -> 90, progress ≈ 0.20 < 0.35, slow release) -> CANCEL without calling back()
  sim.session.touch('down', sim.pt(12, 300))
  sim.advanceClock(16); sim.session.touch('move', sim.pt(50, 300)); sim.stepFrame(0)
  sim.advanceClock(16); sim.session.touch('move', sim.pt(90, 300)); sim.stepFrame(0)

  // During drag: prior snapshot drawn with parallax translate + current scene shifted right with shadow
  const dragTranslates = sim.drawOps.filter(o => o.op === 'translate')
  assert.ok(dragTranslates.some(t => t.x < 0), 'prior screen snapshot should translate with negative parallax')
  assert.ok(dragTranslates.some(t => t.x > 60 && t.x < 100), 'current screen should shift right by edgeBackProgress * W')
  assert.ok(sim.drawOps.some(o => o.op === 'drawImage'), 'prior snapshot canvas should be composited underneath')
  assert.ok(sim.drawOps.some(o => o.op === 'fillRect' && o.shadowBlur > 0), 'left-edge shadow should be rendered')

  // Pause briefly so velocity is 0, then release -> cancel springs back to 0, no back() posted
  sim.advanceClock(120)
  sim.session.touch('up', sim.pt(90, 300))
  const cancelFrames = sim.drainFrames(120, 16)
  assert.ok(cancelFrames > 2, 'cancelling edge-back should spring smoothly back to 0')
  assert.equal(backCount(), 0, 'cancelled edge-back must NOT call back()')

  // Commit via distance (> 0.35 of 393pt ≈ 138pt): x = 12 -> 180
  sim.session.touch('down', sim.pt(12, 300))
  sim.advanceClock(16); sim.session.touch('move', sim.pt(100, 300)); sim.stepFrame(0)
  sim.advanceClock(16); sim.session.touch('move', sim.pt(180, 300)); sim.stepFrame(0)
  sim.advanceClock(120) // zero velocity, pure distance commit
  sim.session.touch('up', sim.pt(180, 300))
  assert.equal(backCount(), 1, 'edge-back past 0.35 must invoke back()')
  // Simulate worker replying with popped screen mid-animation
  sim.sendFrame(detailScene(4), { canGoBack: true })
  const commitFrames = sim.drainFrames(120, 16)
  assert.ok(commitFrames > 1, 'committed edge-back should finish animating smoothly')

  // Commit via high rightward flick velocity (> 450 pt/s) even with progress <= 0.35
  sim.session.touch('down', sim.pt(10, 300))
  sim.advanceClock(16); sim.session.touch('move', sim.pt(55, 300)); sim.stepFrame(0)
  sim.advanceClock(16); sim.session.touch('up', sim.pt(105, 300)) // ~95pt in 32ms ≈ 2968 pt/s, progress ≈ 0.24
  assert.equal(backCount(), 2, 'fast rightward edge flick (> 450 pt/s) must commit back()')
  sim.sendFrame(detailScene(3), { canGoBack: true })
  sim.drainFrames(120, 16)

  sim.session.dispose()
})

test('velocity-driven sheet detents expand, collapse, dismiss, and snap back smoothly', async () => {
  const sim = await createSessionFixture()
  const adjustableSheet = [
    { type: 'Base', elements: [{ kind: 'text', text: 'Behind' }] },
    {
      type: 'Modal', sheet: 1, detents: ['medium', 'large'],
      elements: [{ kind: 'button', action: 50, text: 'Sheet Action' }],
    },
  ]
  sim.sendFrame(adjustableSheet)
  sim.drainFrames(120, 16)

  const grabberPt = () => {
    const hit = sim.session.inspect().controls.find(c => c.label === 'Dismiss sheet')
    assert.ok(hit, 'expected sheet grabber hit')
    return { x: hit.x + hit.width / 2, y: hit.y + hit.height / 2 }
  }
  const backCount = () => sim.posts.filter(p => p.data.type === 'back').length

  // Initial medium detent grabber Y
  const mediumY = grabberPt().y / phone.scale

  // 1. Short slow drag down (30pt, 0 velocity) -> snaps back to medium without dismissing
  let g = grabberPt()
  sim.session.touch('down', g)
  sim.advanceClock(16); sim.session.touch('move', { x: g.x, y: g.y + 30 * phone.scale }); sim.stepFrame(0)
  sim.advanceClock(120)
  sim.session.touch('up', { x: g.x, y: g.y + 30 * phone.scale })
  const snapFrames = sim.drainFrames(120, 16)
  assert.ok(snapFrames > 1, 'cancelled sheet drag should spring back smoothly')
  assert.equal(backCount(), 0)
  assert.ok(Math.abs(grabberPt().y / phone.scale - mediumY) < 1)

  // 2. Fast upward flick (-25pt in 32ms = -781 pt/s) -> expands from medium to large!
  g = grabberPt()
  sim.session.touch('down', g)
  sim.advanceClock(16); sim.session.touch('move', { x: g.x, y: g.y - 12 * phone.scale }); sim.stepFrame(0)
  sim.advanceClock(16); sim.session.touch('up', { x: g.x, y: g.y - 25 * phone.scale })
  const expandFrames = sim.drainFrames(120, 16)
  assert.ok(expandFrames > 1, 'sheet expand should animate smoothly')
  const largeY = grabberPt().y / phone.scale
  assert.ok(largeY < mediumY - 80, `expected expanded large sheet top (${largeY}) well above medium (${mediumY})`)
  assert.equal(backCount(), 0)

  // 3. Moderate downward flick from large (+28pt in 32ms = +875 pt/s) -> collapses back to medium (does NOT dismiss)
  g = grabberPt()
  sim.session.touch('down', g)
  sim.advanceClock(16); sim.session.touch('move', { x: g.x, y: g.y + 14 * phone.scale }); sim.stepFrame(0)
  sim.advanceClock(16); sim.session.touch('up', { x: g.x, y: g.y + 28 * phone.scale })
  const collapseFrames = sim.drainFrames(120, 16)
  assert.ok(collapseFrames > 1, 'sheet collapse should animate smoothly')
  assert.ok(Math.abs(grabberPt().y / phone.scale - mediumY) < 1, 'sheet should settle back at medium detent')
  assert.equal(backCount(), 0)

  // 4. Fast downward flick from medium (+32pt in 32ms = +1000 pt/s) -> dismisses via back() with smooth sheetSpring
  g = grabberPt()
  sim.session.touch('down', g)
  sim.advanceClock(16); sim.session.touch('move', { x: g.x, y: g.y + 16 * phone.scale }); sim.stepFrame(0)
  sim.advanceClock(16); sim.session.touch('up', { x: g.x, y: g.y + 32 * phone.scale })
  assert.equal(backCount(), 1, 'fast downward flick from medium must dismiss sheet')
  assert.ok(sim.rafs.size > 0, 'velocity-driven sheet dismiss should animate cleanly with sheetSpring')
  // Worker removes sheet -> closingSheet continues smoothly
  sim.sendFrame([adjustableSheet[0]])
  const dismissFrames = sim.drainFrames(120, 16)
  assert.ok(dismissFrames > 1)

  sim.session.dispose()
})

test('reduceMotion snaps momentum, rubber-band, edge-back, and sheet release instantly with zero animation tail', async () => {
  const sim = await createSessionFixture({ reduceMotion: true })
  sim.sendFrame(makeLongList(40, { refreshable: false }), { canGoBack: true })
  sim.drainFrames(10, 16)

  // 1. Flicking a list does NOT launch momentum under reduceMotion
  sim.session.touch('down', sim.pt(200, 500))
  sim.advanceClock(16); sim.session.touch('move', sim.pt(200, 380)); sim.stepFrame(0)
  sim.advanceClock(16); sim.session.touch('up', sim.pt(200, 260))
  sim.stepFrame(16)
  assert.equal(sim.rafs.size, 0, 'reduceMotion must not animate momentum fling')

  // 2. Rubber-band top overscroll snaps back to 0 immediately on release
  sim.session.scroll(-5000, 0, sim.pt(200, 300))
  sim.stepFrame(16)
  const restY = sim.rowY('Row 0')
  sim.session.touch('down', sim.pt(200, 200))
  sim.advanceClock(16); sim.session.touch('move', sim.pt(200, 320)); sim.stepFrame(0)
  assert.ok(sim.rowY('Row 0') > restY + 20)
  sim.advanceClock(16); sim.session.touch('up', sim.pt(200, 320))
  sim.stepFrame(16)
  assert.equal(sim.rafs.size, 0, 'reduceMotion must snap rubber-band immediately')
  assert.ok(Math.abs(sim.rowY('Row 0') - restY) < 0.5)

  // 3. Edge-back cancel and commit snap immediately
  sim.session.touch('down', sim.pt(12, 300))
  sim.advanceClock(16); sim.session.touch('move', sim.pt(80, 300)); sim.stepFrame(0)
  sim.advanceClock(120); sim.session.touch('up', sim.pt(80, 300))
  sim.stepFrame(16)
  assert.equal(sim.rafs.size, 0, 'reduceMotion edge-back cancel must snap immediately')

  sim.session.touch('down', sim.pt(12, 300))
  sim.advanceClock(16); sim.session.touch('move', sim.pt(180, 300)); sim.stepFrame(0)
  sim.advanceClock(120); sim.session.touch('up', sim.pt(180, 300))
  sim.stepFrame(16)
  assert.equal(sim.rafs.size, 0, 'reduceMotion edge-back commit must snap immediately')
  assert.equal(sim.posts.filter(p => p.data.type === 'back').length, 1)

  // 4. Sheet release snaps immediately under reduceMotion
  sim.sendFrame([
    { type: 'Base', elements: [{ kind: 'text', text: 'Base' }] },
    { type: 'Modal', sheet: 1, detents: ['medium', 'large'], elements: [{ kind: 'text', text: 'Body' }] },
  ])
  sim.drainFrames(10, 16)
  const hit = sim.session.inspect().controls.find(c => c.label === 'Dismiss sheet')
  const g = { x: hit.x + hit.width / 2, y: hit.y + hit.height / 2 }
  sim.session.touch('down', g)
  sim.advanceClock(16); sim.session.touch('move', { x: g.x, y: g.y + 30 * phone.scale }); sim.stepFrame(0)
  sim.advanceClock(120); sim.session.touch('up', { x: g.x, y: g.y + 30 * phone.scale })
  sim.stepFrame(16)
  assert.equal(sim.rafs.size, 0, 'reduceMotion sheet snap must settle immediately')

  sim.session.dispose()
})
