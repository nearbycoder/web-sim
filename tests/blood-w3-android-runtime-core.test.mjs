import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeAndroidRuntimeCore from '../runtime/wasm/android-runtime-core.mjs'
import { referenceDisplay } from '../runtime/android.mjs'
import { streamRules, streamValue } from '../runtime/stream.mjs'
import { devices, metrics } from '../runtime/devices.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const fresh = () => makeAndroidRuntimeCore({})
const core = fresh()
const near = (actual, expected, epsilon = 1e-12) =>
  assert.ok(Math.abs(actual - expected) <= epsilon, `expected ${expected}, got ${actual}`)

test('android-runtime-core is generated from pure zero-unsafe Blood with zero host imports', () => {
  const pkgDir = resolve(root, 'blood/android-runtime-core')
  const pkg = readFileSync(resolve(pkgDir, 'package.blood'), 'utf8')
  const abi = JSON.parse(readFileSync(resolve(pkgDir, 'abi.json'), 'utf8'))
  const source = readFileSync(resolve(pkgDir, 'src/lib.blood'), 'utf8')
  const modulePath = resolve(root, 'runtime/wasm/android-runtime-core.mjs')
  assert.ok(existsSync(modulePath))
  const generated = readFileSync(modulePath, 'utf8')

  assert.equal(abi.name, 'android-runtime-core')
  assert.deepEqual(abi.imports ?? [], [])
  assert.ok((abi.exports ?? []).length >= 50)
  assert.doesNotMatch(pkg, /ld_flags/)
  assert.doesNotMatch(source, /std\.Unsafe|\bUnsafe\b|ld_flags|extern\s+service/)
  assert.doesNotMatch(pkg, /#[^\n]*\n?\s*Link\s*\{/)
  assert.match(generated, /^\/\/ Generated from blood\/android-runtime-core\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /bloodModule\('/)

  const encoded = generated.match(/bloodModule\('([^']+)'/)[1]
  const wasm = new WebAssembly.Module(Buffer.from(encoded, 'base64'))
  assert.deepEqual(WebAssembly.Module.imports(wasm), [])

  const api = fresh()
  assert.equal(api.blood, true)
  for (const spec of abi.exports) {
    assert.equal(typeof api[spec.name], 'function', spec.name)
  }
})

test('display density, dp and sp conversions round consistently and guard zero or overflow', () => {
  near(core.density_from_dpi(160), 1)
  near(core.density_from_dpi(420), 2.625)
  near(core.density_from_dpi(0), 0)
  assert.equal(core.dpi_from_density(2.625), 420)
  assert.equal(core.dpi_from_density(0), 0)
  assert.equal(core.dpi_from_density(-2), 0)
  near(core.scaled_density(420, 1500), 3.9375)
  near(core.scaled_density(420, 0), 0)

  assert.equal(core.dp_to_px(16, 420), 42)
  assert.equal(core.dp_to_px(1, 420), 3)
  assert.equal(core.dp_to_px(12, 420), 32)
  assert.equal(core.dp_to_px(10, 160), 10)
  assert.equal(core.dp_to_px(10, 0), 0)
  assert.equal(core.px_to_dp(42, 420), 16)
  assert.equal(core.px_to_dp(1080, 420), 411)
  assert.equal(core.px_to_dp(2400, 420), 914)
  assert.equal(core.px_to_dp(100, 0), 0)

  assert.equal(core.sp_to_px(14, 420, 1000), 37)
  assert.equal(core.sp_to_px(14, 420, 1500), 55)
  assert.equal(core.sp_to_px(16, 420, 1500), 63)
  assert.equal(core.sp_to_px(14, 0, 1000), 0)
  assert.equal(core.sp_to_px(14, 420, 0), 0)
  assert.equal(core.px_to_sp(37, 420, 1000), 14)
  assert.equal(core.px_to_sp(55, 420, 1500), 14)
  assert.equal(core.px_to_sp(63, 420, 1500), 16)
  assert.equal(core.px_to_sp(10, 420, 0), 0)

  assert.ok(core.dp_to_px(18446744073709551615n, 160) > 0)
  assert.ok(core.sp_to_px(18446744073709551615n, 160, 1000) > 0)
})

test('display profiles, metrics and wm commands match stream rules and runtime wiring', () => {
  assert.deepEqual(referenceDisplay({ px: 2448, py: 1848, dpi: 420 }),
    { size: '1848x2448', density: '420', rotation: '1' })
  assert.deepEqual(referenceDisplay({ px: 1848, py: 2448, dpi: 420 }),
    { size: '1848x2448', density: '420', rotation: '0' })

  assert.equal(core.display_profile(2448, 1848, 420),
    '{"size":"1848x2448","density":"420","rotation":"1"}')
  assert.equal(core.display_profile(1848, 2448, 420),
    '{"size":"1848x2448","density":"420","rotation":"0"}')
  assert.equal(core.wm_commands(2448, 1848, 420),
    '[["shell","wm","size","1848x2448"],["shell","wm","density","420"],["shell","wm","user-rotation","lock","1"]]')
  assert.equal(core.wm_commands(1848, 2448, 420),
    '[["shell","wm","size","1848x2448"],["shell","wm","density","420"],["shell","wm","user-rotation","lock","0"]]')
  assert.equal(core.metrics_profile(1080, 2400, 420, 1000),
    '{"widthPx":1080,"heightPx":2400,"widthDp":411,"heightDp":914,"smallestWidthDp":411,"densityDpi":420,"fontScaleMilli":1000,"orientation":1,"landscape":false}')
  assert.equal(core.metrics_profile(2400, 1080, 420, 1250),
    '{"widthPx":2400,"heightPx":1080,"widthDp":914,"heightDp":411,"smallestWidthDp":411,"densityDpi":420,"fontScaleMilli":1250,"orientation":2,"landscape":true}')

  const oil = streamRules()
  for (const sample of [
    { px: 1080, py: 2400, dpi: 420 },
    { px: 1848, py: 2448, dpi: 420 },
    { px: 2448, py: 1848, dpi: 420 },
    { px: 1440, py: 3120, dpi: 560 },
  ]) {
    assert.deepEqual(referenceDisplay(sample), streamValue(oil.display_profile, sample))
    assert.deepEqual(JSON.parse(core.wm_commands(sample.px, sample.py, sample.dpi)),
      streamValue(oil.wm_commands, sample))
  }
  for (const model of devices.filter(d => d.os === 'android')) {
    for (const open of [false, true]) for (const rotated of [false, true]) {
      const display = metrics(model, open, rotated)
      assert.deepEqual(referenceDisplay(display), streamValue(oil.display_profile, display), model.id)
      assert.deepEqual(JSON.parse(core.wm_commands(display.px, display.py, display.dpi)),
        streamValue(oil.wm_commands, display), model.id)
    }
  }
})

test('configuration orientation ui mode and change flags match Android bitmasks', () => {
  assert.equal(core.orientation_for(0, 0), 0)
  assert.equal(core.orientation_for(1080, 2400), 1)
  assert.equal(core.orientation_for(2400, 1080), 2)
  assert.equal(core.orientation_for(100, 100), 1)
  assert.equal(core.orientation_name(1), 'portrait')
  assert.equal(core.orientation_name(2), 'landscape')
  assert.equal(core.orientation_name(0), 'undefined')

  const phone = core.screen_layout_for(411, 914)
  assert.equal(core.screen_layout_size(phone), 2)
  assert.equal(core.screen_layout_long(phone), 32)
  assert.equal(core.screen_layout_dir(phone), 64)
  assert.equal(core.screen_layout_round(phone), 256)
  assert.equal(core.screen_layout_round_yes(phone), false)
  assert.equal(core.screen_layout_compat(phone), false)
  const tablet = (core.screen_layout_for(1280, 800) & ~0x300) | 0x200
  assert.equal(core.screen_layout_size(tablet), 4)
  assert.equal(core.screen_layout_long(tablet), 16)
  assert.equal(core.screen_layout_round_yes(tablet), true)
  assert.equal(core.screen_layout_compat(tablet | 0x10000000), true)

  assert.equal(core.ui_mode_night(true), 0x20)
  assert.equal(core.ui_mode_night(false), 0x10)
  assert.equal(core.ui_mode(true, 1), 0x21)
  assert.equal(core.ui_mode(false, 1), 0x11)
  assert.equal(core.ui_mode(true, 3), 0x23)
  assert.equal(core.ui_mode_type(0x23), 3)
  assert.equal(core.is_night_mode(0x21), true)
  assert.equal(core.is_night_mode(0x11), false)
  assert.equal(core.is_night_mode(0x20), true)
  assert.equal(core.is_night_mode(0), false)
  assert.equal(core.night_mode(true), 'yes')
  assert.equal(core.night_mode(false), 'no')
  assert.equal(streamRules().night_mode(true), core.night_mode(true))
  assert.equal(streamRules().night_mode(false), core.night_mode(false))

  const flags = [1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024, 2048, 4096, 16384, 268435456, 1073741824]
  for (let i = 0; i < flags.length; i++) assert.equal(core.config_flag(i), flags[i], `slot ${i}`)
  assert.equal(core.config_flag(99), 0)
  assert.equal(core.config_meaningful_mask(), 0x50005fff)
  assert.equal(core.config_changed(128 | 4096, 4096), true)
  assert.equal(core.config_changed(128, 4096), false)
  assert.equal(core.config_needs_resources(268435456), true)
  assert.equal(core.config_needs_resources(0), false)
  assert.equal(core.config_needs_resources(1n << 40n), false)
})

test('package and activity transitions enforce valid lifecycle ordering', () => {
  assert.equal(core.package_transition(0, 0), 2)
  assert.equal(core.package_transition(2, 2), 3)
  assert.equal(core.package_transition(3, 2), 3)
  assert.equal(core.package_transition(3, 1), 2)
  assert.equal(core.package_transition(2, 3), 2)
  assert.equal(core.package_transition(3, 3), 3)
  assert.equal(core.package_transition(2, 4), 0)
  assert.equal(core.package_transition(0, 2), 0)
  assert.equal(core.package_transition(1, 1), 2)
  assert.equal(core.package_transition(1, 3), 2)
  assert.equal(core.package_transition(0, 9), 0)
  assert.equal(core.package_installed(0), false)
  assert.equal(core.package_installed(1), true)
  assert.equal(core.package_installed(2), true)
  assert.equal(core.package_installed(3), true)
  assert.equal(core.package_enabled(2), true)
  assert.equal(core.package_enabled(3), false)
  assert.equal(core.package_launchable(2), true)
  assert.equal(core.package_launchable(1), false)
  for (const [state, name] of [[0, 'absent'], [1, 'installed'], [2, 'enabled'], [3, 'disabled'], [99, 'unknown']])
    assert.equal(core.package_state_name(state), name)

  assert.equal(core.activity_transition(0, 1), 0)
  assert.equal(core.activity_transition(0, 0), 1)
  assert.equal(core.activity_transition(1, 1), 2)
  assert.equal(core.activity_transition(2, 2), 3)
  assert.equal(core.activity_transition(3, 3), 4)
  assert.equal(core.activity_transition(4, 2), 3)
  assert.equal(core.activity_transition(4, 4), 5)
  assert.equal(core.activity_transition(5, 6), 2)
  assert.equal(core.activity_transition(2, 5), 6)
  assert.equal(core.activity_transition(4, 5), 6)
  assert.equal(core.activity_transition(6, 0), 6)
  assert.equal(core.activity_transition(0, 5), 0)
  assert.equal(core.activity_transition(1, 4), 1)
  assert.equal(core.activity_state_active(3), true)
  assert.equal(core.activity_state_active(4), false)
  assert.equal(core.activity_state_visible(2), true)
  assert.equal(core.activity_state_visible(4), true)
  assert.equal(core.activity_state_visible(5), false)
  assert.equal(core.activity_state_alive(1), true)
  assert.equal(core.activity_state_alive(5), true)
  assert.equal(core.activity_state_alive(6), false)
  for (const [state, name] of [[0, 'none'], [1, 'created'], [2, 'started'], [3, 'resumed'], [4, 'paused'], [5, 'stopped'], [6, 'destroyed'], [9, 'unknown']])
    assert.equal(core.activity_state_name(state), name)
  for (const [event, name] of [[0, 'create'], [1, 'start'], [2, 'resume'], [3, 'pause'], [4, 'stop'], [5, 'destroy'], [6, 'restart'], [9, 'unknown']])
    assert.equal(core.activity_event_name(event), name)
})

test('back stack and intent normalization clamp, mask and canonicalize values', () => {
  assert.equal(core.back_stack_limit(), 16)
  assert.equal(core.back_stack_can_push(15, 16), true)
  assert.equal(core.back_stack_can_push(16, 16), false)
  assert.equal(core.back_stack_push(15, 16), 16)
  assert.equal(core.back_stack_push(16, 16), 16)
  assert.equal(core.back_stack_pop(16), 15)
  assert.equal(core.back_stack_pop(0), 0)
  assert.equal(core.back_stack_normalize(20, 16), 16)
  assert.equal(core.back_stack_transition(4, 16, 0), 4)
  assert.equal(core.back_stack_transition(4, 16, 1), 5)
  assert.equal(core.back_stack_transition(4, 16, 2), 3)
  assert.equal(core.back_stack_transition(4, 16, 3), 0)
  assert.equal(core.back_stack_transition(99, 16, 1), 16)
  assert.equal(core.back_stack_transition(99, 16, 9), 16)

  const mask = core.intent_flags_mask()
  assert.equal(mask, 0x7e81f0f3)
  assert.equal(core.intent_flag(15), 0x10000000)
  assert.equal(core.intent_flag(16), 0x20000000)
  assert.equal(core.intent_flag(17), 0x40000000)
  assert.equal(core.intent_flag(99), 0)
  assert.equal(core.intent_flags_normalize(1 | 16 | 0x10000000), 1 | 16 | 0x10000000)
  assert.equal(core.intent_flags_normalize(1n << 60n), 0)
  assert.equal(core.intent_flags_normalize(0xffffffffffffffffn), mask)
  assert.equal(core.intent_new_task(0x10000000), true)
  assert.equal(core.intent_single_top(0x20000000), true)
  assert.equal(core.intent_clear_top(0x04000000), true)

  assert.equal(core.intent_action_normalize('  View\n'), 'android.intent.action.VIEW')
  assert.equal(core.intent_action_normalize('android.intent.action.send_multiple'), 'android.intent.action.SEND_MULTIPLE')
  assert.equal(core.intent_action_normalize('image_capture'), 'android.media.action.IMAGE_CAPTURE')
  assert.equal(core.intent_action_normalize('  Custom.ACTION  '), 'Custom.ACTION')
  assert.equal(core.intent_action_normalize('   '), '')
  assert.equal(core.intent_category_normalize(' launcher '), 'android.intent.category.LAUNCHER')
  assert.equal(core.intent_category_normalize('BROWSABLE'), 'android.intent.category.BROWSABLE')
  assert.equal(core.intent_category_normalize('  com.custom.CAT  '), 'com.custom.CAT')
  assert.equal(core.intent_category_normalize(''), '')
  assert.equal(core.intent_component_normalize(' com.example.app ', ' .MainActivity '),
    'com.example.app/com.example.app.MainActivity')
  assert.equal(core.intent_component_normalize('com.example.app', 'other.pkg.Main'),
    'com.example.app/other.pkg.Main')
  assert.equal(core.intent_component_normalize('  ', 'Main'), '')
  assert.equal(core.intent_component_normalize('com.example.app', '  '), '')
})
