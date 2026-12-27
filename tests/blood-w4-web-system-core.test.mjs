import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import makeWebSystemCore from '../runtime/wasm/web-system-core.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const core = makeWebSystemCore({})
const pkg = resolve(root, 'blood/web-system-core')
const abi = JSON.parse(readFileSync(resolve(pkg, 'abi.json'), 'utf8'))
const source = readFileSync(resolve(pkg, 'src/lib.blood'), 'utf8')
const nativeTests = readFileSync(resolve(pkg, 'src/lib_tests.blood'), 'utf8')
const manifest = readFileSync(resolve(pkg, 'package.blood'), 'utf8')
const generated = readFileSync(resolve(root, 'runtime/wasm/web-system-core.mjs'), 'utf8')
const systemSource = readFileSync(resolve(root, 'web/system.ts'), 'utf8')

const close = (actual, expected, epsilon = 1e-9, message = '') => {
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `${message} expected ${expected}, got ${actual} (delta ${Math.abs(actual - expected)})`,
  )
}

test('web-system-core is a pure zero-unsafe zero-import --opt s Blood Wasm package', t => {
  assert.ok(existsSync(resolve(pkg, 'src/lib.blood')))
  assert.ok(existsSync(resolve(pkg, 'src/lib_tests.blood')))
  assert.ok(existsSync(resolve(pkg, 'blood-lint.json')))
  assert.match(manifest, /name:\s*"web-system-core"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  assert.ok(!/std\.Unsafe/.test(source + '\n' + nativeTests), 'package must stay zero-unsafe')
  assert.ok(!/\bextern\b/.test(source + '\n' + nativeTests), 'package must declare no host services')
  assert.ok(!/\bstatic\b/.test(source + '\n' + nativeTests), 'package must not use static globals')
  assert.ok(!/\blet\s+mut\b/.test(source + '\n' + nativeTests), 'Blood 0.0.22 has no let mut')
  assert.ok(!/needs\s*\{/.test(source + '\n' + nativeTests), 'pure engine needs no capabilities')

  assert.equal(abi.name, 'web-system-core')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.deepEqual(abi.imports, [])
  assert.ok(abi.exports.length >= 100, 'expected a substantial exported engine surface')
  assert.ok((nativeTests.match(/^test "/gm) ?? []).length >= 12)

  assert.match(generated, /^\/\/ Generated from blood\/web-system-core\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"opt":"[sz]"/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)
  assert.ok(encoded, 'generated module should embed base64 Wasm')
  const binary = Buffer.from(encoded[1], 'base64')
  const module = new WebAssembly.Module(binary)
  assert.equal(WebAssembly.Module.imports(module).length, 0)
  assert.ok(binary.length > 0 && binary.length < 128 * 1024)
  assert.equal(core.blood, true)
  assert.equal(core.raw.memory instanceof WebAssembly.Memory, true)
  for (const spec of abi.exports) {
    assert.equal(typeof core[spec.name], 'function', `missing export ${spec.name}`)
  }
  t.diagnostic(`web-system-core.wasm ${binary.length} bytes, ${abi.exports.length} exports, ${(nativeTests.match(/^test "/gm) ?? []).length} native tests`)
})

test('web/system.ts wires web-system-core into keyboard, banner, safe-area and shell geometry helpers', () => {
  assert.match(systemSource, /from '\.\.\/runtime\/wasm\/web-system-core\.mjs'/)
  for (const symbol of [
    'keyboard_popup_center',
    'keyboard_callout_min_width',
    'keyboard_hit_mode',
    'banner_should_dismiss',
    'banner_drag_translation',
    'banner_drag_opacity',
    'safe_area_unit',
    'safe_mid_height',
    'safe_fold_position',
    'shade_pull_route',
    'deck_snap_index',
    'home_indicator_hit_test',
    'lock_clock_center_y',
    'status_bar_island_width',
    'scrub_spacebar_caret',
  ]) {
    assert.ok(systemSource.includes(symbol), `web/system.ts should delegate ${symbol}`)
  }
  // sim-ui-core tests slice these constants out of web/system.ts; keep them in place.
  assert.match(systemSource, /const PREDICTIVE_DICTIONARY/)
  assert.match(systemSource, /const CONTRACTION_ALIASES/)
  assert.match(systemSource, /const NEXT_WORD_MAP/)
})

test('keyboard key-grid geometry, weighted rows, hit testing and popup placement', () => {
  assert.equal(core.keyboard_layout_rows('letters'), 4)
  assert.equal(core.keyboard_layout_rows('emoji'), 3)
  assert.equal(core.keyboard_layout_rows('pad-datetime'), 4)
  assert.equal(core.keyboard_layout_rows('unknown'), 0)
  assert.equal(core.keyboard_row_columns('letters', 0), 10)
  assert.equal(core.keyboard_row_columns('letters', 1), 9)
  assert.equal(core.keyboard_row_columns('numbers', 2), 7)
  assert.equal(core.keyboard_row_columns('emoji', 2), 4)
  assert.equal(core.keyboard_row_inset(390, 1, 'letters'), 19.5)
  assert.equal(core.keyboard_row_inset(390, 0, 'letters'), 0)

  close(core.keyboard_grid_key_width(390, 10, 5, 6), 33.3)
  close(core.keyboard_grid_key_height(216, 4, 5, 6), 47.25)
  close(core.keyboard_row_width(10, 33.3, 5), 378)
  close(core.keyboard_grid_origin(390, 378), 6)
  close(core.keyboard_grid_key_x(6, 2, 33.3, 5), 82.6)
  close(core.keyboard_grid_key_y(6, 1, 47.25, 5), 58.25)

  const first = core.keyboard_hit_grid(22.65, 29.625, 390, 216, 4, 10, 5, 6, 6)
  assert.equal(core.keyboard_hit_valid(first), true)
  assert.equal(core.keyboard_hit_row(first), 0)
  assert.equal(core.keyboard_hit_col(first), 0)
  assert.equal(core.keyboard_hit_valid(core.keyboard_hit_grid(41.8, 29.625, 390, 216, 4, 10, 5, 6, 6)), false)
  // u64 result wrappers expose safe sentinel values as numbers only above 2^53 as BigInt
  const miss = core.keyboard_hit_grid(0, 0, 390, 216, 4, 10, 5, 6, 6)
  assert.equal(core.keyboard_hit_valid(miss), false)

  const insetPad = 6 + 19.5
  const insetKey = core.keyboard_grid_key_width(390, 9, 5, insetPad)
  const rowOne = core.keyboard_hit_mode('letters', insetPad + insetKey / 2, 58.25 + 47.25 / 2, 390, 216, 5, 6, 6)
  assert.equal(core.keyboard_hit_valid(rowOne), true)
  assert.equal(core.keyboard_hit_row(rowOne), 1)
  assert.equal(core.keyboard_hit_col(rowOne), 0)
  assert.equal(core.keyboard_hit_index('letters', rowOne), 10)
  assert.equal(core.keyboard_hit_mode('letters', 10, 81.875, 390, 216, 5, 6, 6), miss)

  const weights = Uint8Array.of(10, 10, 10, 20)
  close(core.keyboard_weighted_key_width(390, weights, 0, 5, 6), 72.6)
  close(core.keyboard_weighted_key_width(390, weights, 3, 5, 6), 145.2)
  close(core.keyboard_weighted_key_x(390, weights, 1, 5, 6), 83.6)
  assert.equal(core.keyboard_weighted_hit(390, weights, 90, 5, 6), 1)
  assert.equal(core.keyboard_weighted_hit(390, weights, 80, 5, 6), miss)

  assert.equal(core.keyboard_popup_center(0, 100, 40), 120)
  assert.equal(core.keyboard_popup_top(0, 100, 40, 10), 50)
  assert.equal(core.keyboard_popup_left(120.6, 20), 121)
  assert.equal(core.keyboard_popup_left(-5, 20), 20)
  assert.equal(core.keyboard_popup_top_clamped(-5, 4), 4)
  assert.equal(core.keyboard_callout_min_width(30, 42, 14), 44)
  assert.equal(core.keyboard_callout_min_width(20, 42, 14), 42)
  assert.equal(core.keyboard_popup_dismiss_ms(), 160)
  assert.equal(core.scrub_spacebar_caret(5, 0, 240, 10, 4), 5)
  assert.equal(core.scrub_spacebar_caret(5, 48, 240, 10, 4), 7)
  assert.equal(core.scrub_spacebar_caret(5, -48, 240, 10, 4), 3)
  assert.equal(core.scrub_spacebar_caret(5, -1000, 240, 10, 4), 0)
  assert.equal(core.scrub_spacebar_caret(5, 100, 240, 0, 4), 0)
})

test('notification banner drag thresholds and shade pull state machine', () => {
  assert.equal(core.banner_should_dismiss(-28), true)
  assert.equal(core.banner_should_dismiss(-27.9), false)
  assert.equal(core.banner_drag_translation(-30), -30)
  assert.equal(core.banner_drag_translation(20), 4)
  assert.equal(core.banner_drag_translation(100), 10)
  assert.equal(core.banner_drag_opacity(20), 1)
  close(core.banner_drag_opacity(-55), 0.5)
  assert.equal(core.banner_drag_opacity(-400), 0.25)
  assert.equal(core.banner_tap_tolerance(), 6)

  assert.equal(core.control_center_from_origin(300, 390, true), true)
  assert.equal(core.control_center_from_origin(200, 390, true), false)
  assert.equal(core.control_center_from_origin(300, 390, false), false)
  assert.equal(core.shade_pull_progress(22.5, 45), 0.5)
  assert.equal(core.shade_pull_progress(100, 45), 1)
  assert.equal(core.shade_pull_state(0, 0, 45), 0)
  assert.equal(core.shade_pull_state(10, 0, 45), 1)
  assert.equal(core.shade_pull_state(45, 0, 45), 2)
  assert.equal(core.shade_pull_state(0, 650, 45), 2)
  assert.equal(core.shade_pull_state(0, -650, 45), 3)
  assert.equal(core.shade_reveal(20, 100), 0.5)

  assert.equal(core.shade_pull_route('home', 100, 10, 0, 50, 390, 844, true, true), 'notifications')
  assert.equal(core.shade_pull_route('home', 300, 10, 0, 50, 390, 844, true, true), 'quick')
  assert.equal(core.shade_pull_route('notifications', 100, 100, 0, 50, 390, 844, true, true), 'quick')
  assert.equal(core.shade_pull_route('notifications', 100, 100, 0, -50, 390, 844, true, true), 'home')
  assert.equal(core.shade_pull_route('home', 100, 700, 0, -50, 390, 844, true, true), 'library')
  assert.equal(core.shade_pull_route('app', 100, 300, 60, 0, 390, 844, true, true), 'home')
  assert.equal(core.shade_pull_route('lock', 200, 700, 0, -40, 390, 844, true, true), 'unlock')
  assert.equal(core.shade_pull_route('app', 100, 300, 0, 0, 390, 844, true, true), '')
})

test('app-switcher card deck layout and snap solver', () => {
  close(core.deck_card_width(390), 304.2)
  close(core.deck_card_gap(390), 11.7)
  close(core.deck_card_pitch(390), 315.9)
  close(core.deck_card_height(390, 844), 607.68)
  close(core.deck_card_y(390, 844), 118.16)
  close(core.deck_card_x(0, 0, 390), 42.9)
  close(core.deck_card_x(1, 0, 390), 358.8)
  assert.equal(core.deck_card_scale(0, 0), 1)
  close(core.deck_card_scale(2, 0), 0.9)
  assert.equal(core.deck_card_scale(10, 0), 0.82)
  close(core.deck_card_opacity(2, 0), 0.68)
  assert.equal(core.deck_card_opacity(10, 0), 0.35)
  assert.equal(core.deck_card_visible(0, 0, 390), true)
  assert.equal(core.deck_card_visible(5, 0, 390), false)
  close(core.deck_focus_from_offset(315.9, 390), 1)
  close(core.deck_offset_for_index(2, 390), 631.8)
  assert.equal(core.deck_nearest_index(490, 390, 4), 2)
  assert.equal(core.deck_nearest_index(99999, 390, 4), 3)
  assert.equal(core.deck_nearest_index(-99999, 390, 4), 0)
  assert.equal(core.deck_nearest_index(0, 390, 0), 0)
  assert.equal(core.deck_release_velocity(300, 200), 1500)
  assert.equal(core.deck_snap_index(315.9, 0, 390, 4), 1)
  assert.equal(core.deck_snap_index(315.9, 1500, 390, 4), 2)
  assert.equal(core.deck_snap_index(631.8, 1000, 390, 4), 3)
  assert.equal(core.deck_snap_index(0, -1000, 390, 4), 0)
  close(core.deck_snap_offset(315.9, 1500, 390, 4), 631.8)
})

test('lock-screen, home-indicator, status-bar and safe-area geometry', () => {
  close(core.home_indicator_width(393), 141.48)
  assert.equal(core.home_indicator_width(500), 160)
  assert.equal(core.home_indicator_left(393), 125.76)
  assert.equal(core.home_indicator_y(844, 34), 830.5)
  assert.equal(core.home_indicator_hit_y(844, 34), 821)
  assert.equal(core.home_indicator_hit_test(196.5, 821, 393, 844, 34), true)
  assert.equal(core.home_indicator_hit_test(10, 830, 393, 844, 34), false)
  assert.equal(core.home_gesture_threshold(844), 84)
  assert.equal(core.home_gesture_progress(42, 844), 0.5)

  close(core.lock_clock_center_y(844, 59), 185.68)
  close(core.lock_clock_font_size(393), 78.6)
  close(core.lock_date_y(185.68, 78.6), 95.08)
  assert.equal(core.lock_hint_y(844, 34), 746)
  assert.equal(core.lock_unlock_threshold(844), 84)
  assert.equal(core.lock_pull_progress(42, 84), 0.5)
  assert.equal(core.lock_should_unlock(84, 84), true)
  assert.equal(core.lock_should_unlock(83.9, 84), false)
  assert.equal(core.lock_media_card_width(393), 361)

  assert.equal(core.status_bar_height(59, true), 59)
  assert.equal(core.status_bar_height(0, true), 47)
  assert.equal(core.status_bar_height(0, false), 24)
  assert.equal(core.status_bar_time_x(393, 0, true), 28)
  close(core.status_bar_content_y(59, true), 33.04)
  assert.equal(core.status_bar_battery_x(393, 0, true), 352)
  assert.equal(core.status_bar_battery_fill_width(25, 50), 10.5)
  assert.equal(core.status_bar_battery_fill_width(25, 1), 1)
  assert.equal(core.status_bar_wifi_x(352, true), 330)
  assert.equal(core.status_bar_cellular_x(330, true), 310)
  close(core.status_bar_island_width(393, true), 125.76)
  assert.equal(core.status_bar_island_width(393, false), 0)
  assert.equal(core.status_bar_island_height(true), 37)
  close(core.status_bar_island_x(393, true), 133.62)
  assert.equal(core.status_bar_island_y(59, true), 11)

  assert.equal(core.safe_area_unit(true), 'pt')
  assert.equal(core.safe_area_unit(false), 'dp')
  assert.equal(core.safe_grid_step(), 8)
  assert.equal(core.safe_dimension(0), 1)
  assert.equal(core.safe_inset(-2), 0)
  assert.equal(core.safe_scale(786, 393), 2)
  assert.equal(core.safe_span(59, 2), 118)
  assert.equal(core.safe_tail(852, 34, 2), 784)
  assert.equal(core.safe_mid_height(844, 59, 34, 2), 1502)
  assert.equal(core.safe_usable_logical(393, 10, 10), 373)
  assert.equal(core.safe_usable_span(393, 10, 10, 2), 353)
  assert.equal(core.safe_center(393), 196.5)
  assert.equal(core.safe_hinges(2.9), 2)
  assert.equal(core.safe_landscape(true, 393, 852), true)
  assert.equal(core.safe_fold_horizontal(true, 1), true)
  close(core.safe_fold_position(800, 600, 1, 2, false), 266.6666666666667)
})

test('web/system.ts delegates shell layout helpers to the Blood engine and preserves safe-area output', async () => {
  const bundle = await build({
    stdin: {
      contents: `
        export {
          appSwitcherLayout,
          appSwitcherSnap,
          computeSafeAreaGeometry,
          hitTestHomeIndicator,
          homeIndicatorGeometry,
          keyboardGridHitTest,
          keyboardKeyRect,
          lockScreenGeometry,
          scrubSpacebarCaret,
          shadePullDecision,
          statusBarLayout,
        } from './web/system'
      `,
      resolveDir: root,
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
  })
  const code = bundle.outputFiles[0].text
  const api = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))

  assert.deepEqual(api.keyboardGridHitTest('letters', 22.65, 29.625, 390, 216), { row: 0, column: 0, index: 0 })
  assert.equal(api.keyboardGridHitTest('letters', 0, 0, 390, 216), null)
  const keyRect = api.keyboardKeyRect('letters', 0, 0, 390, 216)
  close(keyRect.left, 6)
  close(keyRect.top, 6)
  close(keyRect.width, 33.3)
  close(keyRect.height, 47.25)
  assert.equal(api.keyboardKeyRect('letters', 9, 0, 390, 216), null)
  assert.equal(api.scrubSpacebarCaret(5, 48, 240, 10), 7)
  assert.equal(api.scrubSpacebarCaret(5, 0, 240, 10), 5)

  assert.equal(api.shadePullDecision('home', 300, 10, 0, 50, 390, 844, true), 'quick')
  assert.equal(api.shadePullDecision('notifications', 100, 100, 0, -50, 390, 844, true), 'home')

  const cards = api.appSwitcherLayout(5, 1, 390, 844)
  assert.equal(cards.length, 5)
  close(cards[0].x, 42.9 - 315.9)
  close(cards[1].x, 42.9)
  close(cards[1].scale, 1)
  close(cards[1].opacity, 1)
  assert.equal(cards[1].visible, true)
  assert.equal(cards[4].visible, false)
  assert.deepEqual(api.appSwitcherSnap(315.9, 1500, 390, 4), { index: 2, offset: 631.8 })

  const indicator = api.homeIndicatorGeometry(393, 844, 34)
  close(indicator.left, 125.76)
  close(indicator.top, 830.5)
  close(indicator.width, 141.48)
  assert.equal(indicator.hitHeight, 24)
  assert.equal(api.hitTestHomeIndicator(196.5, 821, 393, 844, 34), true)
  assert.equal(api.hitTestHomeIndicator(10, 830, 393, 844, 34), false)

  const lock = api.lockScreenGeometry(393, 844, 59, 34)
  close(lock.clockY, 185.68)
  close(lock.clockSize, 78.6)
  close(lock.dateY, 95.08)
  assert.equal(lock.unlockThreshold, 84)
  assert.equal(lock.mediaCardWidth, 361)

  const status = api.statusBarLayout(393, 59, 0, 0, true)
  assert.equal(status.height, 59)
  assert.equal(status.batteryX, 352)
  assert.equal(status.wifiX, 330)
  assert.equal(status.cellularX, 310)
  close(status.islandWidth, 125.76)

  const portrait = api.computeSafeAreaGeometry(
    { width: 393, height: 852, top: 59, bottom: 34, left: 0, right: 0, landscape: false, open: false, hinges: 0 },
    { os: 'ios', hinges: 0 },
    393,
    852,
  )
  assert.equal(portrait.unit, 'pt')
  assert.equal(portrait.gridStep, 8)
  assert.equal(portrait.orientation, 'portrait')
  assert.equal(portrait.foldable, false)
  assert.deepEqual(portrait.bands.map(band => [band.side, band.label]), [['top', 'Top 59pt'], ['bottom', 'Bottom 34pt']])
  assert.deepEqual(portrait.usable, { left: 0, top: 59, width: 393, height: 759, logicalWidth: 393, logicalHeight: 759 })
  assert.deepEqual(portrait.centerAxis, { x: 196.5, y: 426 })

  const landscape = api.computeSafeAreaGeometry(
    { width: 852, height: 393, top: 0, bottom: 21, left: 59, right: 59, landscape: true, open: false, hinges: 0 },
    { os: 'ios', hinges: 0 },
    852,
    393,
  )
  assert.equal(landscape.orientation, 'landscape')
  assert.deepEqual(landscape.bands.map(band => band.side), ['bottom', 'left', 'right'])
  assert.equal(landscape.usable.left, 59)
  assert.equal(landscape.usable.width, 734)
  assert.equal(landscape.usable.height, 372)
  assert.deepEqual(landscape.centerAxis, { x: 426, y: 196.5 })

  const android = api.computeSafeAreaGeometry(
    { width: 412, height: 915, top: 32, bottom: 16, left: 0, right: 0, landscape: false, open: false, hinges: 0 },
    { os: 'android', hinges: 0 },
    412,
    915,
  )
  assert.equal(android.unit, 'dp')
  assert.ok(android.bands.every(band => band.label.endsWith('dp')))

  const folded = api.computeSafeAreaGeometry(
    { width: 900, height: 800, top: 20, bottom: 20, left: 0, right: 0, landscape: false, open: true, hinges: 2 },
    { os: 'android', hinges: 2 },
    900,
    800,
  )
  assert.equal(folded.foldable, true)
  assert.deepEqual(folded.foldCreases, [
    { orientation: 'vertical', position: 300 },
    { orientation: 'vertical', position: 600 },
  ])
  const foldedLandscape = api.computeSafeAreaGeometry(
    { width: 800, height: 600, top: 0, bottom: 0, left: 0, right: 0, landscape: true, open: true, hinges: 1 },
    { os: 'android', hinges: 1 },
    800,
    600,
  )
  assert.deepEqual(foldedLandscape.foldCreases, [{ orientation: 'horizontal', position: 300 }])
})
