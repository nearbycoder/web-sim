import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeWebIosCore from '../runtime/wasm/web-ios-core.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pkgDir = resolve(root, 'blood/web-ios-core')
const sourceFile = resolve(pkgDir, 'src/lib.blood')
const testSourceFile = resolve(pkgDir, 'src/lib_tests.blood')
const packageFile = resolve(pkgDir, 'package.blood')
const abiFile = resolve(pkgDir, 'abi.json')
const generatedFile = resolve(root, 'runtime/wasm/web-ios-core.mjs')
const iosSourceFile = resolve(root, 'web/ios.ts')
const workerSourceFile = resolve(root, 'web/ios-worker.mjs')

const source = readFileSync(sourceFile, 'utf8')
const testSource = readFileSync(testSourceFile, 'utf8')
const manifest = readFileSync(packageFile, 'utf8')
const abi = JSON.parse(readFileSync(abiFile, 'utf8'))
const generated = readFileSync(generatedFile, 'utf8')
const iosSource = readFileSync(iosSourceFile, 'utf8')
const workerSource = readFileSync(workerSourceFile, 'utf8')

const fresh = () => makeWebIosCore({})
const close = (actual, expected, epsilon = 1e-9, label = '') => {
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `${label} expected ${expected}, got ${actual} (delta ${Math.abs(actual - expected)})`,
  )
}

function surfaceClipRef(x, y, width, height, viewportWidth, viewportHeight) {
  const x1 = Math.max(0, x)
  const y1 = Math.max(0, y)
  const x2 = Math.min(viewportWidth, x + width)
  const y2 = Math.min(viewportHeight, y + height)
  const w = Math.max(0, x2 - x1)
  const h = Math.max(0, y2 - y1)
  return { x1, y1, x2, y2, width: w, height: h, visible: w > 0 && h > 0 }
}

function sheetDetentDeltaRef(width, height, left, right, top, bottom, keyboard) {
  const span = width - left - right
  const wide = span > 600 && height > 520
  const room = Math.max(0, height - top - 8)
  const mediumH = Math.min(room, Math.min(Math.max(390, height * 0.56), 820))
  const diff = Math.max(0, room - mediumH)
  return wide ? diff / 2 : Math.max(0, diff - Math.max(0, keyboard - bottom))
}

test('web-ios-core is a standalone zero-unsafe, zero-import, no-ld-flags Blood Wasm package', () => {
  assert.ok(existsSync(sourceFile))
  assert.ok(existsSync(testSourceFile))
  assert.ok(existsSync(generatedFile))
  assert.match(manifest, /name:\s*"web-ios-core"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  assert.equal(abi.name, 'web-ios-core')
  assert.deepEqual(abi.ws, { kind: 'cells', count: 64 })
  assert.deepEqual(abi.imports, [])
  assert.ok(abi.exports.length >= 75, `expected broad pure export surface, got ${abi.exports.length}`)
  for (const name of [
    'display_flags', 'surface_clip_geometry', 'webview_bounds_geometry',
    'webview_offscreen_width', 'webview_layout_hidden', 'webview_modal_covered',
    'sheet_detent_delta', 'sheet_dismiss_start_progress', 'sheet_release_geometry',
    'uikit_scroll_geometry', 'scroll_zone', 'scroll_zone_should_emit',
    'scroll_content_height', 'slider_ratio', 'row_swipe_on_actions',
    'row_swipe_begin_drag', 'row_swipe_should_open', 'sprite_touch_inside',
    'edge_side', 'edge_back_velocity', 'nav_dim_alpha', 'nav_forward_alpha',
    'message_kind_valid', 'message_kind', 'message_coalescable_kind',
    'message_coalescable', 'frame_should_coalesce', 'message_id',
    'message_field_key', 'message_watchdog_control', 'frame_watchdog_should_recover',
    'message_type_code', 'host_message_code', 'touch_message_valid',
    'slider_message_valid', 'row_swipe_message_valid', 'edit_kind_valid',
    'micros', 'frame_pace_ms', 'frame_pace_fallback', 'frame_budget_exceeded',
    'timeline_interval_ms', 'frame_elapsed_ms', 'frame_delay_ms',
    'a11y_limit_units', 'a11y_snapshot', 'a11y_snapshot_default',
    'a11y_normalize_text', 'a11y_truncate', 'utf16_units',
  ]) {
    assert.ok(abi.exports.some(item => item.name === name), `missing export ${name}`)
  }
  assert.doesNotMatch(source, /std\.Unsafe|@unsafe|\bextern\b|\bneeds\s*\{|\blet\s+mut\b|^\s*static\b/m)
  assert.doesNotMatch(testSource, /std\.Unsafe|@unsafe|\bextern\b|\blet\s+mut\b|^\s*static\b/m)
  assert.match(testSource, /^test "/m, 'native Blood tests are present')

  assert.match(generated, /^\/\/ Generated from blood\/web-ios-core\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /"imports":\[\]/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)
  assert.ok(encoded, 'generated module embeds Wasm bytes')
  const binary = Buffer.from(encoded[1], 'base64')
  assert.ok(binary.length > 10000 && binary.length < 512 * 1024, `unexpected Wasm size ${binary.length}`)
  const wasm = new WebAssembly.Module(binary)
  assert.deepEqual(WebAssembly.Module.imports(wasm), [])
  const core = fresh()
  assert.equal(core.blood, true)
  assert.ok(core.cells instanceof BigUint64Array)
  assert.equal(core.cells.length, 64)
  assert.equal(core.core_cell_count(), 64)
  for (const spec of abi.exports) {
    assert.equal(typeof core[spec.name], 'function', `missing runtime export ${spec.name}`)
  }
})

test('web/ios.ts and web/ios-worker.mjs delegate host, pacing and accessibility logic to the core', () => {
  assert.match(iosSource, /import makeWebIosCore from '\.\.\/runtime\/wasm\/web-ios-core\.mjs'/)
  assert.match(workerSource, /import makeWebIosCore from '\.\.\/runtime\/wasm\/web-ios-core\.mjs'/)
  assert.match(iosSource, /const iosCore=makeWebIosCore\(\{\}\)/)
  assert.match(workerSource, /const iosCore=makeWebIosCore\(\{\}\)/)
  for (const call of [
    'sheet_release_geometry(', 'uikit_scroll_geometry(', 'scroll_zone(',
    'row_swipe_on_actions(', 'slider_ratio(', 'webview_bounds_geometry(',
    'host_message_code(', 'a11y_snapshot_default(', 'display_flags(',
  ]) assert.ok(iosSource.includes(call), `web/ios.ts must call ${call}`)
  for (const call of [
    'touch_message_valid(', 'slider_message_valid(', 'row_swipe_message_valid(',
    'edit_kind_valid(', 'message_kind(', 'message_field_key(', 'message_id(',
    'frame_should_coalesce(', 'frame_pace_fallback(',
    'frame_budget_exceeded(', 'frame_watchdog_should_recover(', 'timeline_interval_ms(',
    'frame_elapsed_ms(', 'micros(',
  ]) assert.ok(workerSource.includes(call), `web/ios-worker.mjs must call ${call}`)

  // The moved formulas and message tables no longer live in the host files.
  assert.ok(!iosSource.includes('m.width-m.left-m.right'))
  assert.ok(!iosSource.includes("y<140?'top'"))
  assert.ok(!iosSource.includes('let aria=app.title'))
  assert.ok(!iosSource.includes('Math.min(14,b.width*0.15)'))
  assert.ok(!iosSource.includes('Math.max(-2500,Math.min(2500,velocityY))'))
  assert.ok(!workerSource.includes('coalescableKinds'))
  assert.ok(!workerSource.includes('const internal=data?.type===network?1'))
  assert.ok(!workerSource.includes("diagnostic?.code==='EXECUTION_BUDGET'"))
})

test('surface viewport clipping, webview hiding and sheet geometry match the iOS host', () => {
  const core = fresh()
  const reals = () => new Float64Array(core.cells.buffer, core.cells.byteOffset, core.cells.length)
  const cases = [
    [-10, 20, 200, 100, 390, 844],
    [10, 20, 100, 80, 390, 844],
    [350, 800, 100, 100, 390, 844],
    [500, 10, 20, 20, 390, 844],
    [0, 0, 0, 10, 390, 844],
    [-50, -20, 100, 40, 390, 844],
    [300, 700, 20, 20, 0, 0],
  ]
  for (const args of cases) {
    const expected = surfaceClipRef(...args)
    const visible = core.surface_clip_geometry(...args)
    const r = reals()
    assert.equal(visible, expected.visible, `visible ${args.join(',')}`)
    close(r[0], expected.x1, 1e-9, `x1 ${args.join(',')}`)
    close(r[1], expected.y1, 1e-9, `y1 ${args.join(',')}`)
    close(r[2], expected.x2, 1e-9, `x2 ${args.join(',')}`)
    close(r[3], expected.y2, 1e-9, `y2 ${args.join(',')}`)
    close(r[4], expected.width, 1e-9, `width ${args.join(',')}`)
    close(r[5], expected.height, 1e-9, `height ${args.join(',')}`)
    assert.equal(core.webview_bounds_geometry(...args), expected.visible)
  }
  assert.equal(core.display_flags(true, false, false, false), 1)
  assert.equal(core.display_flags(false, true, true, true), 14)
  assert.equal(core.display_scale_x(780, 390), 2)
  assert.equal(core.display_scale_y(1688, 844), 2)
  assert.equal(core.webview_offscreen_width(0), 800)
  assert.equal(core.webview_offscreen_width(320), 320)
  assert.equal(core.webview_offscreen_height(0), 600)
  assert.equal(core.webview_offscreen_height(240), 240)
  assert.equal(core.webview_layout_hidden(false, true, 100, 50), false)
  assert.equal(core.webview_layout_hidden(false, false, 100, 50), true)
  assert.equal(core.webview_layout_hidden(true, true, 100, 50), true)
  assert.equal(core.webview_layout_hidden(false, true, 0, 50), true)
  assert.equal(core.webview_host_hidden(false, 0, 100, 50), false)
  assert.equal(core.webview_host_hidden(false, 1, 100, 50), true)
  assert.equal(core.webview_host_hidden(true, 0, 100, 50), true)
  assert.equal(core.webview_modal_covered(false, false, false, false, false, false, false, false, false), false)
  assert.equal(core.webview_modal_covered(false, false, false, true, false, false, false, false, false), true)
  assert.equal(core.webview_modal_covered(false, false, false, false, false, false, false, false, true), true)
  assert.equal(core.max_sheet_depth(2, 3), 3)
  assert.equal(core.nav_rank(true, 2), 3)
  assert.equal(core.nav_rank(false, 1), 1)

  const detents = [
    [393, 852, 0, 0, 59, 34, 0],
    [393, 852, 0, 0, 59, 34, 334],
    [1024, 1366, 0, 0, 24, 20, 0],
    [1024, 1366, 0, 84, 24, 20, 320],
    [500, 400, 0, 0, 100, 20, 0],
  ]
  for (const args of detents) {
    close(core.sheet_detent_delta(...args), sheetDetentDeltaRef(...args), 1e-9, args.join(','))
  }
  close(core.sheet_dismiss_travel(852), 480)
  close(core.sheet_dismiss_travel(100), 65)
  close(core.sheet_dismiss_travel(0), 1)
  close(core.sheet_dismiss_start_progress(0, 600), 1)
  close(core.sheet_dismiss_start_progress(195, 600), 0.5)
  close(core.sheet_dismiss_start_progress(1000, 600), 0.05)
  close(core.sheet_dismiss_velocity(390, 600), -1)
  close(core.sheet_dismiss_velocity(-100, 600), 0)
  assert.equal(core.sheet_release_from_offset(10, 1, 20), 30)
  assert.equal(core.sheet_release_from_offset(30, 2, 20), 10)
  assert.equal(core.sheet_release_from_offset(30, 0, 20), 30)
  assert.equal(core.sheet_release_active(0.25, 0), true)
  assert.equal(core.sheet_release_active(0, 9), false)
  assert.equal(core.sheet_release_geometry(393, 852, 0, 0, 59, 34, 0, 0, 100, 1), true)
  const r = reals()
  close(r[0], 100); close(r[1], 480); close(r[2], 1)
  close(r[3], -100 / 480, 1e-12)
  close(r[4], 307.88, 1e-9); close(r[5], 307.88, 1e-9); close(r[6], 1)
  assert.equal(core.sheet_release_geometry(393, 852, 0, 0, 59, 34, 0, 0, 0, 3), false)
})

test('scroll, swipe, slider, touch and navigation geometry match the host formulas', () => {
  const core = fresh()
  const reals = () => new Float64Array(core.cells.buffer, core.cells.byteOffset, core.cells.length)
  assert.equal(core.scroll_max_offset(300, 200), 100)
  assert.equal(core.scroll_max_offset(100, 200), 0)
  assert.equal(core.scroll_clamp_offset(90, 30, 300, 200), 100)
  assert.equal(core.scroll_clamp_offset(10, -30, 300, 200), 0)
  assert.equal(core.scroll_clamp_offset(50, 20, 300, 200), 70)
  assert.equal(core.uikit_scroll_geometry(10, 20, 50, 100, 300, 1000, 200, 400), true)
  const r = reals()
  close(r[0], 100); close(r[1], 600); close(r[2], 60); close(r[3], 120)
  assert.equal(core.uikit_scroll_geometry(100, 600, 20, 20, 300, 1000, 200, 400), false)
  assert.equal(core.scroll_zone(0, 1000), 0)
  assert.equal(core.scroll_zone(139.9, 1000), 0)
  assert.equal(core.scroll_zone(140, 1000), 2)
  assert.equal(core.scroll_zone(919, 1000), 2)
  assert.equal(core.scroll_zone(921, 1000), 1)
  assert.equal(core.scroll_zone_should_emit(0, 2), true)
  assert.equal(core.scroll_zone_should_emit(2, 2), false)
  assert.equal(core.scroll_zone_should_emit(1, 2), true)
  assert.equal(core.scroll_content_height(1000, 844), 1844)
  assert.equal(core.scroll_geometry_debounce_ms(), 120)
  assert.equal(core.scroll_zone_top_threshold(), 140)
  assert.equal(core.scroll_zone_bottom_threshold(), 80)

  assert.equal(core.slider_inset(100), 14)
  assert.equal(core.slider_inset(40), 6)
  assert.equal(core.slider_span(100), 72)
  close(core.slider_ratio(60, 10, 100), 0.5)
  close(core.slider_ratio(-100, 10, 100), 0)
  close(core.slider_ratio(1000, 10, 100), 1)

  assert.equal(core.row_swipe_on_actions(250, 120, 0, 100, 300, 44, 120), true)
  assert.equal(core.row_swipe_on_actions(179, 120, 0, 100, 300, 44, 120), false)
  assert.equal(core.row_swipe_on_actions(250, 150, 0, 100, 300, 44, 120), false)
  assert.equal(core.row_swipe_distance_ok(3, 4), false)
  assert.equal(core.row_swipe_distance_ok(0, 6), true)
  assert.equal(core.row_swipe_direction_ok(-20, 5, false), true)
  assert.equal(core.row_swipe_direction_ok(20, 5, false), false)
  assert.equal(core.row_swipe_direction_ok(20, 5, true), true)
  assert.equal(core.row_swipe_direction_ok(5, 20, true), false)
  assert.equal(core.row_swipe_begin_drag(200, 100, 150, 105, false), true)
  assert.equal(core.row_swipe_offset(200, 150, 300, 120, false), 50)
  assert.equal(core.row_swipe_offset(200, 150, 300, 120, true), 170)
  assert.equal(core.row_swipe_offset(200, 100, 300, 120, true), 220)
  assert.equal(core.row_swipe_full_action(200, 300, true), true)
  assert.equal(core.row_swipe_full_action(200, 300, false), false)
  assert.equal(core.row_swipe_should_open(70, 300, 120, false), true)
  assert.equal(core.row_swipe_should_open(200, 300, 120, true), false)
  assert.equal(core.row_swipe_should_open(60, 300, 120, false), false)
  assert.equal(core.sprite_touch_inside(10, 10, 0, 0, 20, 20), true)
  assert.equal(core.sprite_touch_inside(20, 10, 0, 0, 20, 20), false)

  assert.equal(core.edge_side(true), -1)
  assert.equal(core.edge_side(false), 1)
  assert.equal(core.edge_back_progress(-1), 0)
  assert.equal(core.edge_back_progress(1.5), 1)
  assert.equal(core.edge_back_velocity(-500, 400, false), -1.25)
  assert.equal(core.edge_back_velocity(500, 400, true), 1.25)
  assert.equal(core.edge_back_velocity(-500, 400, true), 0)
  close(core.nav_dim_alpha(0.5), 0.08, 1e-12)
  close(core.nav_forward_alpha(0.5), 0.08, 1e-12)
  close(core.nav_shadow_alpha(0.5), 0.21, 1e-12)
  close(core.nav_parallax_offset(400, 0.5), 56, 1e-12)
})

test('worker RPC validation, coalescing and message classification follow ios-worker.mjs', () => {
  const core = fresh()
  assert.equal(core.message_kind_valid('input'), true)
  assert.equal(core.message_kind_valid('a'.repeat(32)), true)
  assert.equal(core.message_kind_valid('a'.repeat(33)), false)
  assert.equal(core.message_kind('scrollGeometry'), 'scrollGeometry')
  assert.equal(core.message_kind('a'.repeat(33)), '')
  assert.equal(core.message_kind(''), '')

  assert.equal(core.message_coalescable_kind('input'), true)
  assert.equal(core.message_coalescable_kind('slider'), true)
  assert.equal(core.message_coalescable_kind('openURL'), true)
  assert.equal(core.message_coalescable_kind('back'), false)
  assert.equal(core.message_coalescable(1, 'back'), true)
  assert.equal(core.message_coalescable(2, 'back'), true)
  assert.equal(core.message_coalescable(3, 'motion'), true)
  assert.equal(core.message_coalescable(0, 'input'), true)
  assert.equal(core.message_coalescable(0, 'back'), false)
  assert.equal(core.message_internal_network(), 1)
  assert.equal(core.message_internal_delay(), 2)
  assert.equal(core.message_internal_motion(), 3)
  assert.equal(core.frame_should_coalesce(1, 'back', 2, false), true)
  assert.equal(core.frame_should_coalesce(1, 'back', 1, false), false)
  assert.equal(core.frame_should_coalesce(0, 'input', 1, true), true)
  assert.equal(core.frame_should_coalesce(0, 'back', 5, true), false)

  assert.equal(core.message_id_safe(7), true)
  assert.equal(core.message_id_safe(0), true)
  assert.equal(core.message_id_safe(-1), false)
  assert.equal(core.message_id_safe(1.5), false)
  assert.equal(core.message_id_safe(9007199254740992), false)
  assert.equal(core.message_id(7), 7)
  assert.equal(core.message_id(-1), 0)
  assert.equal(core.message_id(1.5), 0)

  assert.equal(core.message_field_key('input', 'field', 'query', true), 'field/query')
  assert.equal(core.message_field_key('input', 'field', '', false), 'field/')
  assert.equal(core.message_field_key('input', 'a'.repeat(33), 'q', true), '')
  assert.equal(core.message_field_key('back', 'field', 'q', true), '')
  assert.equal(core.message_field_key('input', 'search', 'x'.repeat(70), true), 'search/' + 'x'.repeat(64))

  assert.equal(core.message_watchdog_control('stop'), true)
  assert.equal(core.message_watchdog_control('authentication'), true)
  assert.equal(core.message_watchdog_control('input'), false)
  assert.equal(core.frame_watchdog_should_recover(true, false, false, 0, 'input'), true)
  assert.equal(core.frame_watchdog_should_recover(true, true, false, 0, 'input'), false)
  assert.equal(core.frame_watchdog_should_recover(true, false, true, 0, 'input'), false)
  assert.equal(core.frame_watchdog_should_recover(true, false, false, 1, 'input'), false)
  assert.equal(core.frame_watchdog_should_recover(true, false, false, 0, 'start'), false)

  const expectedTypes = {
    timelineTick: 1, selection: 2, audioEnded: 3, webViewMessage: 4,
    webViewNavigation: 5, slider: 6, rowSwipe: 7, pinch: 8, rotation: 9,
    webViewEvalResult: 10, biometrics: 11, location: 12, environment: 13,
    motion: 14, shake: 15, openURL: 16, asyncImage: 17, clipboard: 18,
    scrollGeometry: 19, input: 0,
  }
  for (const [type, code] of Object.entries(expectedTypes)) {
    assert.equal(core.message_type_code(type), code, type)
  }
  const expectedHost = {
    audio: 1, webViewEval: 2, hostReply: 3, notification: 4,
    cancelNotification: 5, permission: 6, authentication: 7, external: 8,
    error: 9, frame: 10, events: 11, slider: 0,
  }
  for (const [type, code] of Object.entries(expectedHost)) {
    assert.equal(core.host_message_code(type), code, type)
  }

  assert.equal(core.touch_message_valid(true, 5, true, 'down', 1, 2), true)
  assert.equal(core.touch_message_valid(false, 5, true, 'down', 1, 2), false)
  assert.equal(core.touch_message_valid(true, 0, true, 'down', 1, 2), false)
  assert.equal(core.touch_message_valid(true, 5.5, true, 'down', 1, 2), false)
  assert.equal(core.touch_message_valid(true, 5, false, 'down', 1, 2), false)
  assert.equal(core.touch_message_valid(true, 5, true, 'abcdefghi', 1, 2), false)
  assert.equal(core.touch_message_valid(true, 5, true, 'down', Number.NaN, 2), false)
  assert.equal(core.slider_message_valid(true, 5, 0.5), true)
  assert.equal(core.slider_message_valid(false, 5, 0.5), false)
  assert.equal(core.slider_message_valid(true, 0, 0.5), false)
  assert.equal(core.slider_message_valid(true, 5, Number.POSITIVE_INFINITY), false)
  assert.equal(core.row_swipe_message_valid(true, 0), true)
  assert.equal(core.row_swipe_message_valid(true, -1), true)
  assert.equal(core.row_swipe_message_valid(true, 1.5), false)
  assert.equal(core.row_swipe_message_valid(false, 1), false)
  assert.equal(core.gesture_epoch_valid(false, false), true)
  assert.equal(core.gesture_epoch_valid(true, false), false)
  assert.equal(core.gesture_epoch_valid(true, true), true)
  assert.equal(core.edit_kind_valid(''), true)
  assert.equal(core.edit_kind_valid('a'.repeat(32)), true)
  assert.equal(core.edit_kind_valid('a'.repeat(33)), false)
})

test('frame-budget pacing normalizes pace, micros, timeline bounds and budget diagnostics', () => {
  const core = fresh()
  assert.equal(core.micros(1.0004, 1000), 1000)
  assert.equal(core.micros(1.2346, 1000), 1235)
  assert.equal(core.micros(-5, 1000), 0)
  assert.equal(core.micros(1e20, 1000), 9007199254740991)
  assert.equal(core.frame_pace_ms(), 16)
  assert.equal(core.frame_pace_fallback(0), 16)
  assert.equal(core.frame_pace_fallback(8.5), 8.5)
  assert.equal(core.frame_pace_fallback(-3), -3)
  assert.equal(core.frame_pace_fallback(Number.NaN), 16)
  assert.equal(core.frame_pace_fallback(Number.POSITIVE_INFINITY), Number.POSITIVE_INFINITY)
  assert.equal(core.frame_budget_exceeded('EXECUTION_BUDGET', ''), true)
  assert.equal(core.frame_budget_exceeded('', 'instruction-budget-exceeded'), true)
  assert.equal(core.frame_budget_exceeded('', 'timeout'), false)
  assert.equal(core.timeline_interval_ms(0), 0)
  assert.equal(core.timeline_interval_ms(Number.NaN), 0)
  assert.equal(core.timeline_interval_ms(50), 100)
  assert.equal(core.timeline_interval_ms(5000), 5000)
  assert.equal(core.timeline_interval_ms(100000000), 3600000)
  assert.equal(core.timeline_interval_ms(-5), 100)
  assert.equal(core.frame_elapsed_ms(123.456, 100), 23.5)
  assert.equal(core.frame_elapsed_ms(50, 100), -50)
  assert.equal(core.frame_delay_ms(10000000, 10000000), 1)
  assert.equal(core.frame_delay_ms(10000001, 10000000), 1)
  assert.equal(core.frame_delay_ms(10002501, 10000000), 3)
  assert.equal(core.frame_delay_ms(18446744073709551615n, 0), 2147483647)
})

test('accessibility snapshot normalization trims, deduplicates, joins and caps labels', () => {
  const core = fresh()
  assert.equal(core.a11y_limit_units(), 800)
  assert.equal(core.a11y_separator(), ' · ')
  assert.equal(core.a11y_default_separator(), ' · ')
  assert.equal(core.utf16_units('hello'), 5)
  assert.equal(core.utf16_units('café'), 4)
  assert.equal(core.utf16_units('🪴'), 2)
  assert.equal(core.utf16_units('a🪴b'), 4)
  assert.equal(core.a11y_truncate('abcdef', 3), 'abc')
  assert.equal(core.a11y_truncate('abcdef', 99), 'abcdef')
  assert.equal(core.a11y_truncate('a🪴b', 2), 'a')
  assert.equal(core.a11y_truncate('a🪴b', 3), 'a🪴')
  assert.equal(core.a11y_truncate('a🪴b', 4), 'a🪴b')
  assert.equal(core.a11y_normalize_text('  Hello \t\n  world  '), 'Hello world')
  assert.equal(core.a11y_normalize_text(' \t\n '), '')
  assert.equal(core.a11y_normalize_text('  One   label  '), 'One label')

  assert.equal(core.a11y_snapshot(' App ', 'One\0\0  Two   words \0One\0Three', 800), 'App · One · Two words · Three')
  assert.equal(core.a11y_snapshot('', '\0\0One\0', 800), 'One')
  assert.equal(core.a11y_snapshot('12345', 'abcdefgh', 10), '12345 · ab')
  assert.equal(core.utf16_units(core.a11y_snapshot('12345', 'abcdefgh', 10)), 10)
  assert.equal(core.a11y_snapshot_default(' App ', 'Home\0Settings\0Home'), 'App · Home · Settings')
  assert.equal(core.a11y_snapshot('Title', '', 800), 'Title')
  assert.equal(core.a11y_snapshot('', '', 800), '')
  assert.equal(core.a11y_snapshot('a🪴b', 'c🪴d', 4), 'a🪴b')
})
