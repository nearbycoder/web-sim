import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import makeHandlesCore from '../runtime/wasm/web-ios-handles-core.mjs'

const root = process.cwd()
const pkgDir = resolve(root, 'blood/web-ios-handles-core')
const core = makeHandlesCore({})
const close = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps

const STATES = { possible: 0, began: 1, changed: 2, ended: 3, cancelled: 4, failed: 5, recognized: 6 }
const PHASES = { down: 0, move: 1, up: 2, cancel: 3 }

function refDistance(ax, ay, bx, by) {
  return Math.hypot(ax - bx, ay - by)
}

function refHandleHit(px, py, sx, sy, ex, ey, radius) {
  if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(radius) || radius < 0) return 0
  const ds = refDistance(px, py, sx, sy)
  const de = refDistance(px, py, ex, ey)
  const hs = ds <= radius
  const he = de <= radius
  if (hs && he) return ds <= de ? 1 : 2
  return hs ? 1 : he ? 2 : 0
}

function refHandleHitRect(px, py, sx, sy, ex, ey, w, h) {
  if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return 0
  const hs = Math.abs(px - sx) <= w / 2 && Math.abs(py - sy) <= h / 2
  const he = Math.abs(px - ex) <= w / 2 && Math.abs(py - ey) <= h / 2
  if (hs && he) return refDistance(px, py, sx, sy) <= refDistance(px, py, ex, ey) ? 1 : 2
  return hs ? 1 : he ? 2 : 0
}

function refClamp(value, low, high) {
  const a = Math.min(low, high), b = Math.max(low, high)
  return Number.isNaN(value) ? a : value < a ? a : value > b ? b : value
}

function refLoupeX(x, viewW, loupeW) {
  const vw = viewW > 0 ? viewW : 0
  const lw = loupeW > 0 ? loupeW : 0
  if (lw >= vw) return vw / 2
  return refClamp(x, lw / 2, vw - lw / 2)
}

function refLoupeY(y, viewH, loupeH) {
  const vh = viewH > 0 ? viewH : 0
  const lh = loupeH > 0 ? loupeH : 0
  if (lh >= vh) return vh / 2
  return refClamp(y, lh / 2, vh - lh / 2)
}

function refTap(state, phase, dx, dy, ms) {
  if (phase === PHASES.down) return STATES.possible
  if (phase === PHASES.cancel) return STATES.cancelled
  const moved = !Number.isFinite(dx) || !Number.isFinite(dy) || refDistance(dx, dy, 0, 0) > 10
  const slow = !Number.isFinite(ms) || ms > 250 || ms < 0
  if (phase === PHASES.move) {
    if (moved || slow) return STATES.failed
    return [STATES.failed, STATES.cancelled, STATES.recognized].includes(state) ? state : STATES.possible
  }
  if (!moved && !slow && state !== STATES.failed && state !== STATES.cancelled) return STATES.recognized
  return STATES.failed
}

function refEdgeProgress(rawDx, width, rtl) {
  if (!Number.isFinite(rawDx) || !Number.isFinite(width) || width <= 0) return 0
  return refClamp((rtl ? -rawDx : rawDx) / width, 0, 1)
}

test('web-ios-handles-core is a pure zero-unsafe zero-import no-ld-flags Blood Wasm package', () => {
  assert.ok(existsSync(resolve(root, 'runtime/wasm/web-ios-handles-core.mjs')), 'compile web-ios-handles-core first')
  const abi = JSON.parse(readFileSync(resolve(pkgDir, 'abi.json'), 'utf8'))
  const manifest = readFileSync(resolve(pkgDir, 'package.blood'), 'utf8')
  const source = readFileSync(resolve(pkgDir, 'src/lib.blood'), 'utf8')
  const tests = readFileSync(resolve(pkgDir, 'src/lib_tests.blood'), 'utf8')
  const generated = readFileSync(resolve(root, 'runtime/wasm/web-ios-handles-core.mjs'), 'utf8')
  const handles = readFileSync(resolve(root, 'web/ios-handles.ts'), 'utf8')
  const gestures = readFileSync(resolve(root, 'web/ios-gestures.ts'), 'utf8')

  assert.equal(abi.name, 'web-ios-handles-core')
  assert.deepEqual(abi.ws, { kind: 'cells', count: 64 })
  assert.deepEqual(abi.imports, [])
  assert.ok(abi.exports.length >= 60, `expected broad pure export surface, got ${abi.exports.length}`)
  const names = new Set(abi.exports.map(item => item.name))
  for (const mandatory of [
    'selection_handle_hit', 'selection_handle_hit_rect', 'selection_handle_near',
    'clamp_selection_handle_x', 'clamp_selection_handle_y', 'clamp_handle_position',
    'loupe_hit_test', 'clamp_loupe_x', 'clamp_loupe_y', 'clamp_loupe_position',
    'tap_transition', 'double_tap_transition', 'long_press_transition', 'pan_transition',
    'pinch_transition', 'rotation_transition', 'edge_swipe_transition',
    'edge_swipe_armed', 'edge_swipe_begin', 'edge_swipe_cancel', 'edge_swipe_progress',
    'edge_swipe_should_commit', 'sheet_gesture_vertical', 'gesture_transition',
  ]) assert.ok(names.has(mandatory), `missing export ${mandatory}`)

  assert.ok(!/ld_flags/.test(manifest), 'pure Wasm core must not declare wasm-only ld_flags')
  assert.ok(!/std\.Unsafe|\bextern\b/.test(source), 'must stay zero-unsafe with no externs')
  assert.ok(!/\blet\s+mut\b/.test(source), 'must not use let mut')
  assert.ok(!/^\s*static\b/m.test(source), 'must not use static globals')
  assert.ok((tests.match(/^test\s+"/gm) ?? []).length >= 4, 'native Blood tests required')

  assert.match(generated, /^\/\/ Generated from blood\/web-ios-handles-core\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /"imports":\[\]/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)?.[1]
  assert.ok(encoded)
  const wasm = new WebAssembly.Module(Buffer.from(encoded, 'base64'))
  assert.deepEqual(WebAssembly.Module.imports(wasm), [])

  assert.ok(handles.includes("from '../runtime/wasm/web-ios-handles-core.mjs'"))
  assert.ok(handles.includes('makeHandlesCore({})'))
  assert.ok(handles.includes('selection_handle_hit'))
  assert.ok(handles.includes('clamp_loupe_position'))
  assert.ok(gestures.includes("from '../runtime/wasm/web-ios-handles-core.mjs'"))
  assert.ok(gestures.includes('makeHandlesCore({})'))
  assert.ok(gestures.includes('edge_swipe_armed'))
  assert.ok(gestures.includes('edge_swipe_should_commit'))
  assert.ok(gestures.includes('pinch_transition'))
  assert.ok(gestures.includes('rotation_transition'))
  assert.ok(gestures.includes('sheet_gesture_vertical'))

  assert.equal(core.blood, true)
  assert.ok(core.cells instanceof BigUint64Array)
  assert.equal(core.cells.length, 64)
  assert.equal(core.handle_cell_count(), 64)
})

test('selection handle hit-testing and clamping match the pure reference geometry', () => {
  const handles = [[0, 0, 100, 0], [20, 40, 20, 140], [50, 50, 51, 51]]
  const points = [[10, 10], [95, 12], [50, 50], [4, 0], [6, 0], [0, 0], [-20, 0], [20, 40], [20, 141]]
  for (const [sx, sy, ex, ey] of handles) {
    for (const [px, py] of points) {
      for (const radius of [0, 5, 12, 22, 40]) {
        const expected = refHandleHit(px, py, sx, sy, ex, ey, radius)
        assert.equal(core.selection_handle_hit(px, py, sx, sy, ex, ey, radius), expected)
        assert.equal(core.selection_handle_hit_point(px, py, sx, sy, ex, ey, radius), expected)
      }
      for (const [w, h] of [[12, 12], [24, 24], [0, 10], [40, 16]]) {
        const expected = refHandleHitRect(px, py, sx, sy, ex, ey, w, h)
        assert.equal(core.selection_handle_hit_rect(px, py, sx, sy, ex, ey, w, h), expected)
        assert.equal(core.selection_handle_hit_box(px, py, sx, sy, ex, ey, w, h), expected)
      }
    }
  }
  assert.equal(core.selection_handle_hit(NaN, 0, 0, 0, 10, 0, 22), 0)
  assert.equal(core.selection_handle_hit(0, 0, 0, 0, 10, 0, -1), 0)
  assert.equal(core.selection_handle_near(3, 4, 0, 0, 5), true)
  assert.equal(core.selection_handle_near(3, 4, 0, 0, 4.9), false)
  assert.ok(close(core.selection_handle_distance(3, 4, 0, 0), 5))
  assert.ok(close(core.point_distance(3, 4), 5))

  for (const [value, low, high] of [
    [5, 0, 10], [-5, 0, 10], [15, 0, 10], [5, 10, 0], [NaN, 2, 8], [Infinity, 0, 10], [-Infinity, 0, 10],
  ]) {
    assert.equal(core.clamp_f64(value, low, high), refClamp(value, low, high))
  }
  assert.equal(core.clamp_unit(-1), 0)
  assert.equal(core.clamp_unit(0.25), 0.25)
  assert.equal(core.clamp_unit(2), 1)
  assert.equal(core.clamp_selection_handle_x(-10, 0, 100), 0)
  assert.equal(core.clamp_selection_handle_y(120, 0, 100), 100)
  assert.equal(core.clamp_handle_x_to_width(150, 10, 40), 50)
  assert.equal(core.clamp_handle_y_to_height(-5, 20, 30), 20)

  const ws = Array.from({ length: 64 }, () => 0n)
  assert.equal(core.clamp_handle_position(150, -5, 0, 0, 100, 100), true)
  assert.ok(close(core.result_f64(0), 100))
  assert.ok(close(core.result_f64(1), 0))
  assert.equal(core.clamp_handle_position(40, 50, 0, 0, 100, 100), false)
  assert.ok(close(core.result_f64(0), 40))
  assert.ok(close(core.result_f64(1), 50))

  for (const [x, vw, lw] of [[0, 390, 60], [390, 390, 60], [195, 390, 60], [10, 40, 60], [0, 0, 60]]) {
    assert.ok(close(core.clamp_loupe_x(x, vw, lw), refLoupeX(x, vw, lw)))
  }
  for (const [y, vh, lh] of [[-10, 844, 80], [900, 844, 80], [100, 844, 80], [10, 40, 80]]) {
    assert.ok(close(core.clamp_loupe_y(y, vh, lh), refLoupeY(y, vh, lh)))
  }
  assert.equal(core.loupe_hit_test(12, 12, 0, 0, 24, 24), true)
  assert.equal(core.loupe_contains(24, 24, 0, 0, 24, 24), true)
  assert.equal(core.loupe_hit_test(25, 12, 0, 0, 24, 24), false)
  assert.ok(close(core.loupe_rect_x(30, 60), 0))
  assert.ok(close(core.loupe_rect_y(40, 80), 0))
  assert.equal(core.clamp_loupe_position(-5, 900, 390, 844, 60, 80), true)
  assert.ok(close(core.result_f64(0), 30))
  assert.ok(close(core.result_f64(1), 804))
})

test('gesture recognizer thresholds and transitions match UIKit-style reference state machines', () => {
  for (let i = 0; i < 200; i++) {
    const dx = ((i * 37) % 61) - 30
    const dy = ((i * 19) % 41) - 20
    const ms = (i * 23) % 340
    for (const phase of [PHASES.down, PHASES.move, PHASES.up, PHASES.cancel]) {
      for (const state of Object.values(STATES)) {
        assert.equal(core.tap_transition(state, phase, dx, dy, ms), refTap(state, phase, dx, dy, ms))
      }
    }
    assert.equal(core.tap_should_recognize(dx, dy, ms), Math.hypot(dx, dy) <= 10 && ms >= 0 && ms <= 250)
  }
  assert.equal(core.tap_transition(0, 0, 0, 0, 0), STATES.possible)
  assert.equal(core.tap_transition(0, 1, 3, 4, 80), STATES.possible)
  assert.equal(core.tap_transition(0, 2, 3, 4, 80), STATES.recognized)
  assert.equal(core.tap_transition(0, 1, 12, 0, 80), STATES.failed)
  assert.equal(core.tap_transition(0, 2, 0, 0, 300), STATES.failed)
  assert.equal(core.tap_transition(0, 3, 0, 0, 0), STATES.cancelled)

  assert.equal(core.double_tap_should_recognize(10, 10, 250), true)
  assert.equal(core.double_tap_should_recognize(20, 20, 250), false)
  assert.equal(core.double_tap_should_recognize(0, 0, 301), false)
  assert.equal(core.double_tap_transition(0, 2, 10, 0, 280), STATES.recognized)
  assert.equal(core.double_tap_transition(0, 2, 10, 0, 320), STATES.failed)
  assert.equal(core.double_tap_transition(0, 1, 30, 0, 100), STATES.failed)

  assert.equal(core.long_press_should_recognize(2, 2, 520, 500, 10), true)
  assert.equal(core.long_press_should_recognize(2, 2, 480, 500, 10), false)
  assert.equal(core.long_press_should_recognize(11, 0, 520, 500, 10), false)
  assert.equal(core.long_press_transition(0, 0, 0, 0, 0, 500, 10), STATES.possible)
  assert.equal(core.long_press_transition(0, 1, 1, 0, 510, 500, 10), STATES.began)
  assert.equal(core.long_press_transition(1, 1, 2, 0, 520, 500, 10), STATES.changed)
  assert.equal(core.long_press_transition(2, 2, 2, 0, 540, 500, 10), STATES.ended)
  assert.equal(core.long_press_transition(0, 1, 12, 0, 510, 500, 10), STATES.failed)
  assert.equal(core.long_press_transition(0, 3, 0, 0, 510, 500, 10), STATES.cancelled)

  assert.equal(core.pan_should_begin(6, 8, 10), true)
  assert.equal(core.pan_should_begin(3, 4, 10), false)
  assert.equal(core.pan_transition(0, 1, 3, 4, 10), STATES.possible)
  assert.equal(core.pan_transition(0, 1, 6, 8, 10), STATES.began)
  assert.equal(core.pan_transition(1, 1, 20, 0, 10), STATES.changed)
  assert.equal(core.pan_transition(2, 2, 20, 0, 10), STATES.ended)
  assert.equal(core.pan_transition(0, 2, 2, 0, 10), STATES.failed)
  assert.equal(core.pan_transition(0, 3, 0, 0, 10), STATES.cancelled)

  assert.ok(close(core.pinch_min_scale_delta(), 0.02))
  assert.ok(close(core.pinch_scale(100, 150), 1.5))
  assert.equal(core.pinch_scale(0, 50), 1)
  assert.equal(core.pinch_should_begin(1.02, 0.02), true)
  assert.equal(core.pinch_should_begin(1.01, 0.02), false)
  assert.equal(core.pinch_transition(0, 0, 1, 0.02), STATES.possible)
  assert.equal(core.pinch_transition(0, 1, 1.03, 0.02), STATES.began)
  assert.equal(core.pinch_transition(1, 1, 1.2, 0.02), STATES.changed)
  assert.equal(core.pinch_transition(2, 2, 1.2, 0.02), STATES.ended)
  assert.equal(core.pinch_transition(0, 3, 1, 0.02), STATES.cancelled)

  assert.ok(close(core.rotation_from_points(1, 0, 0, 1), Math.PI / 2))
  assert.ok(close(core.rotation_from_points(1, 0, 0, -1), -Math.PI / 2))
  assert.equal(core.rotation_should_begin(0.04, 0.0349), true)
  assert.equal(core.rotation_should_begin(0.01, 0.0349), false)
  assert.equal(core.rotation_transition(0, 1, 0.05, 0.0349), STATES.began)
  assert.equal(core.rotation_transition(1, 1, 0.2, 0.0349), STATES.changed)
  assert.equal(core.rotation_transition(2, 2, 0.2, 0.0349), STATES.ended)

  assert.equal(core.edge_swipe_width(), 28)
  assert.equal(core.edge_swipe_commit_progress(), 0.35)
  assert.equal(core.edge_swipe_commit_velocity(), 450)
  assert.equal(core.sheet_vertical_velocity(), 420)
  assert.equal(core.edge_swipe_armed(10, 390, false, true, false), true)
  assert.equal(core.edge_swipe_armed(380, 390, true, true, false), true)
  assert.equal(core.edge_swipe_armed(40, 390, false, true, false), false)
  assert.equal(core.edge_swipe_armed(10, 390, false, false, false), false)
  assert.equal(core.edge_swipe_armed(10, 390, false, true, true), false)
  assert.equal(core.edge_swipe_begin(9, 2), true)
  assert.equal(core.edge_swipe_begin(8, 0), false)
  assert.equal(core.edge_swipe_begin(20, 20), false)
  assert.equal(core.edge_swipe_cancel(0, 10), true)
  assert.equal(core.edge_swipe_cancel(-7, 0), true)
  assert.equal(core.edge_swipe_cancel(5, 5), false)
  for (const [dx, width, rtl] of [[78, 390, false], [-78, 390, true], [-10, 390, false], [500, 390, false], [20, 0, false]]) {
    assert.ok(close(core.edge_swipe_progress_rtl(dx, width, rtl), refEdgeProgress(dx, width, rtl)))
  }
  assert.ok(close(core.edge_swipe_progress(78, 390), 0.2))
  assert.equal(core.edge_swipe_should_commit(0.36, 0), true)
  assert.equal(core.edge_swipe_should_commit(0.1, 451), true)
  assert.equal(core.edge_swipe_should_commit(0.35, 450), false)
  assert.equal(core.edge_swipe_transition(0, 0, true, 0, 0), 1)
  assert.equal(core.edge_swipe_transition(1, 1, true, 9, 1), 2)
  assert.equal(core.edge_swipe_transition(1, 1, true, 1, 10), 0)
  assert.equal(core.edge_swipe_transition(2, 1, true, 20, 2), 2)
  assert.equal(core.edge_swipe_transition(2, 2, true, 20, 2), 3)
  assert.equal(core.edge_swipe_transition(2, 3, true, 20, 2), 4)
  assert.equal(core.sheet_gesture_vertical(2, 20, 0, 0), true)
  assert.equal(core.sheet_gesture_vertical(2, 3, 10, 500), true)
  assert.equal(core.sheet_gesture_vertical(20, 2, 100, 100), false)
  assert.equal(core.gesture_transition(1, 0, 2, 0, 0, 100, 0), STATES.recognized)
  assert.equal(core.gesture_transition(3, 0, 1, 0, 0, 510, 500), STATES.began)
  assert.equal(core.gesture_transition(4, 0, 1, 6, 8, 0, 10), STATES.began)
  assert.equal(core.gesture_transition(5, 0, 1, 1.1, 0, 0, 0.02), STATES.began)
  assert.equal(core.gesture_transition(6, 0, 1, 0.1, 0, 0, 0.0349), STATES.began)
  assert.equal(core.gesture_transition(7, 0, 0, 0, 0, 0, 1), 1)
})

const bundle = buildSync({
  stdin: {
    contents: `
      export {
        selectionHandleHit,
        selectionHandleHitRect,
        selectionHandleNear,
        selectionHandleDistance,
        clampSelectionHandle,
        clampLoupe,
        clampLoupeX,
        clampLoupeY,
        loupeHitTest,
        pointDistance,
      } from './web/ios-handles'
      export {
        EDGE_BACK_WIDTH,
        EDGE_BACK_COMMIT_PROGRESS,
        EDGE_BACK_COMMIT_VELOCITY,
        TAP_MAX_DISTANCE,
        DOUBLE_TAP_INTERVAL_MS,
        LONG_PRESS_DURATION_MS,
        PAN_MIN_DISTANCE,
        PINCH_MIN_SCALE_DELTA,
        ROTATION_MIN_DELTA,
        GESTURE_STATE_RECOGNIZED,
        tapTransition,
        doubleTapTransition,
        longPressTransition,
        panTransition,
        pinchTransition,
        rotationTransition,
        edgeSwipeArmed,
        edgeSwipeBegin,
        edgeSwipeCancel,
        edgeSwipeProgress,
        edgeSwipeProgressRTL,
        edgeSwipeShouldCommit,
        edgeSwipeTransition,
        sheetGestureVertical,
        gestureTransition,
      } from './web/ios-gestures'
    `,
    resolveDir: root,
  },
  bundle: true,
  format: 'iife',
  globalName: 'handlesWeb',
  write: false,
}).outputFiles[0].text

test('web/ios-handles.ts and web/ios-gestures.ts wrappers delegate to the Blood engine', () => {
  const realm = {
    performance,
    clearTimeout() {},
    window: { setTimeout() { return 1 } },
    document: { createElementNS: () => ({ setAttribute() {}, appendChild() {} }) },
    XMLSerializer: class { serializeToString() { return '<svg/>' } },
    Image: class { complete = true; naturalWidth = 96 },
  }
  runInNewContext(bundle, realm)
  const web = realm.handlesWeb

  assert.equal(web.selectionHandleHit(10, 10, 0, 0, 100, 0, 22), core.selection_handle_hit(10, 10, 0, 0, 100, 0, 22))
  assert.equal(web.selectionHandleHitRect(95, 10, 0, 0, 100, 0, 24, 24), 2)
  assert.equal(web.selectionHandleNear(3, 4, 0, 0, 5), true)
  assert.ok(close(web.selectionHandleDistance(3, 4, 0, 0), 5))
  assert.ok(close(web.pointDistance(3, 4), 5))
  const handle = web.clampSelectionHandle(150, -5, 0, 0, 100, 100)
  assert.equal(handle.x, 100)
  assert.equal(handle.y, 0)
  const loupe = web.clampLoupe(-5, 900, 390, 844, 60, 80)
  assert.equal(loupe.x, 30)
  assert.equal(loupe.y, 804)
  assert.equal(web.clampLoupeX(0, 390, 60), 30)
  assert.equal(web.clampLoupeY(900, 844, 80), 804)
  assert.equal(web.loupeHitTest(12, 12, 0, 0, 24, 24), true)

  assert.equal(web.EDGE_BACK_WIDTH, 28)
  assert.equal(web.EDGE_BACK_COMMIT_PROGRESS, 0.35)
  assert.equal(web.EDGE_BACK_COMMIT_VELOCITY, 450)
  assert.equal(web.TAP_MAX_DISTANCE, 10)
  assert.equal(web.DOUBLE_TAP_INTERVAL_MS, 300)
  assert.equal(web.LONG_PRESS_DURATION_MS, 500)
  assert.equal(web.PAN_MIN_DISTANCE, 10)
  assert.equal(web.PINCH_MIN_SCALE_DELTA, 0.02)
  assert.ok(close(web.ROTATION_MIN_DELTA, 0.03490658503988659))
  assert.equal(web.GESTURE_STATE_RECOGNIZED, 6)
  assert.equal(web.tapTransition(0, 2, 3, 4, 80), 6)
  assert.equal(web.doubleTapTransition(0, 2, 10, 0, 280), 6)
  assert.equal(web.longPressTransition(0, 1, 0, 0, 510), 1)
  assert.equal(web.panTransition(0, 1, 6, 8), 1)
  assert.equal(web.pinchTransition(0, 1, 1.03), 1)
  assert.equal(web.rotationTransition(0, 1, 0.05), 1)
  assert.equal(web.edgeSwipeArmed(10, 390, false, true, false), true)
  assert.equal(web.edgeSwipeBegin(9, 1), true)
  assert.equal(web.edgeSwipeCancel(0, 10), true)
  assert.ok(close(web.edgeSwipeProgress(78, 390), 0.2))
  assert.ok(close(web.edgeSwipeProgressRTL(-78, 390, true), 0.2))
  assert.equal(web.edgeSwipeShouldCommit(0.36, 0), true)
  assert.equal(web.edgeSwipeTransition(1, 1, true, 9, 1), 2)
  assert.equal(web.sheetGestureVertical(2, 20, 0, 0), true)
  assert.equal(web.gestureTransition(1, 0, 2, 0, 0, 100, 0), 6)
})
