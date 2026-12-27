import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeWebDexCanvasCore from '../runtime/wasm/web-dex-canvas-core.mjs'
import makeDexHost from '../runtime/wasm/dexhost.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const fresh = () => makeWebDexCanvasCore({})
const core = fresh()
const dexHost = makeDexHost({})
const close = (actual, expected, epsilon = 1e-9) =>
  assert.ok(Math.abs(actual - expected) <= epsilon, `expected ${expected}, got ${actual}`)

test('web-dex-canvas-core is a pure zero-unsafe Blood Wasm package with zero host imports', () => {
  const pkgDir = resolve(root, 'blood/web-dex-canvas-core')
  const manifest = readFileSync(resolve(pkgDir, 'package.blood'), 'utf8')
  const abi = JSON.parse(readFileSync(resolve(pkgDir, 'abi.json'), 'utf8'))
  const source = readFileSync(resolve(pkgDir, 'src/lib.blood'), 'utf8')
  const tests = readFileSync(resolve(pkgDir, 'src/lib_tests.blood'), 'utf8')
  const generatedPath = resolve(root, 'runtime/wasm/web-dex-canvas-core.mjs')
  const generated = readFileSync(generatedPath, 'utf8')

  assert.ok(existsSync(generatedPath))
  assert.equal(abi.name, 'web-dex-canvas-core')
  assert.deepEqual(abi.imports, [])
  assert.equal(abi.ws, null)
  assert.equal(abi.exports.length, 46)
  assert.doesNotMatch(source + '\n' + tests, /std\.Unsafe|\bUnsafe\b|\bextern\b|\blet\s+mut\b|\bstatic\b/)
  assert.doesNotMatch(manifest, /ld_flags/)
  assert.match(tests, /test "/)
  assert.match(generated, /^\/\/ Generated from blood\/web-dex-canvas-core\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /"imports":\[\]/)

  const encoded = generated.match(/bloodModule\('([^']+)'/)
  assert.ok(encoded, 'generated module should embed base64 Wasm')
  const binary = Buffer.from(encoded[1], 'base64')
  const module = new WebAssembly.Module(binary)
  assert.equal(WebAssembly.Module.imports(module).length, 0)
  assert.ok(binary.length > 0 && binary.length < 512 * 1024, `unexpected Wasm size ${binary.length}`)
  assert.equal(core.blood, true)
  assert.equal(core.raw.memory instanceof WebAssembly.Memory, true)
  for (const spec of abi.exports) {
    assert.equal(typeof core[spec.name], 'function', `missing export ${spec.name}`)
  }
})

test('color, tonal, scrim and elevation shadow math matches the DEX renderer', () => {
  assert.equal(core.argb_to_rgba(0xff8ce6c5), 0x8ce6c5ff)
  assert.equal(core.argb_to_rgba(0x80123456), 0x12345680)
  for (const value of [0, 0xffffffff, 0xff8ce6c5, 0x80123456, 0x12345678]) {
    assert.equal(core.argb_to_rgba(value), Number(dexHost.argb_to_rgba(value)))
  }
  assert.equal(core.argb_css(0xff8ce6c5), '#8ce6c5ff')
  assert.equal(core.argb_css(0x01234567), '#23456701')
  assert.equal(core.argb_css(0), '#00000000')
  assert.equal(core.argb_alpha(0xff8ce6c5), 255)
  assert.equal(core.argb_red(0xff8ce6c5), 140)
  assert.equal(core.argb_green(0xff8ce6c5), 230)
  assert.equal(core.argb_blue(0xff8ce6c5), 197)
  assert.equal(core.with_alpha(0xff8ce6c5, 0), 0x008ce6c5)
  assert.equal(core.scrim_argb(0x80ff0000, 128), 0x40ff0000)
  assert.equal(core.scrim_argb(0xffffffff, 255), 0xffffffff)
  for (const [argb, opacity] of [[0x80ff0000, 128], [0xffffffff, 255], [0x7f123456, 91], [0x44112233, 0]]) {
    const sa = (argb >>> 24) & 255
    const expected = ((((sa * opacity + 127) / 255) | 0) << 24 | (argb & 0xffffff)) >>> 0
    assert.equal(core.scrim_argb(argb, opacity) >>> 0, expected)
  }

  assert.equal(core.mix_channel(0, 255, 128), 128)
  assert.equal(core.mix_argb(0xff000000, 0xffffffff, 128), 0xff808080)
  assert.equal(core.blend_argb(0xff000000, 0x80ffffff), 0xff808080)
  assert.equal(core.blend_argb(0xff112233, 0x00ffffff), 0xff112233)
  assert.equal(core.tonal_tint_alpha(0), 0)
  assert.equal(core.tonal_tint_alpha(1), 13)
  assert.equal(core.tonal_tint_alpha(3), 28)
  assert.equal(core.tonal_tint_alpha(6), 31)
  assert.equal(core.tonal_tint_alpha(8), 36)
  assert.equal(core.tonal_tint_alpha(12), 46)
  assert.equal(core.tonal_tint_alpha(16), 51)
  assert.equal(core.tonal_tint_alpha(24), 61)
  assert.equal(core.tonal_surface(0xff000000, 0xff112233, 3), 0xff020406)
  assert.equal(core.tonal_surface(0xff000000, 0xff112233, 0), 0xff000000)
  close(core.elevation_shadow_alpha(2), 0.18, 1e-12)
  close(core.elevation_shadow_alpha(10), 0.45, 1e-12)
  assert.equal(core.elevation_shadow_alpha(-1), 0)
  assert.equal(core.elevation_shadow_y(4), 6)
  assert.equal(core.elevation_shadow_blur(4), 12)
})

test('ripple and elevation interpolation covers easing, radius, hotspot and fade', () => {
  assert.equal(core.clamp_f64(5, 0, 3), 3)
  assert.equal(core.clamp01(-1), 0)
  assert.equal(core.lerp(10, 20, 0.25), 12.5)
  assert.equal(core.ripple_lerp(4, 10, 0.5), 7)
  assert.equal(core.elevation_lerp(2, 6, 0.5), 4)
  assert.equal(core.ripple_ease(0, 225), 0)
  close(core.ripple_ease(75, 225), 19 / 27, 1e-12)
  assert.equal(core.ripple_ease(225, 225), 1)
  assert.equal(core.ripple_ease(300, 225), 1)
  assert.equal(core.ripple_ease(10, 0), 1)
  assert.equal(core.ripple_radius(200, 100, 0, 0, 225), 50)
  close(core.ripple_radius(200, 100, 0, 225, 225), Math.sqrt(12500), 1e-9)
  assert.equal(core.ripple_radius(200, 100, 150, 225, 225), 150)
  assert.equal(core.ripple_radius(0, 100, 150, 0, 225), 0)
  assert.equal(core.ripple_hotspot(50, 0, 100, 50, 0, 225), 50)
  assert.equal(core.ripple_hotspot(200, 0, 100, 50, 0, 225), 100)
  assert.equal(core.ripple_hotspot(200, 0, 100, 50, 225, 225), 50)
  assert.equal(core.ripple_opacity(0, 0, false), 0)
  assert.equal(core.ripple_opacity(30, 0, false), 102)
  assert.equal(core.ripple_opacity(75, 0, false), 255)
  assert.equal(core.ripple_opacity(75, 75, true), 127)
  assert.equal(core.ripple_opacity(75, 150, true), 255)
  assert.equal(core.ripple_opacity(30, 75, true), 51)
})

test('Material canvas hit testing, slop and wheel projection match host math', () => {
  assert.equal(core.hit_test_rect(10, 20, 10, 20, 100, 50), true)
  assert.equal(core.hit_test_rect(110, 20, 10, 20, 100, 50), false)
  assert.equal(core.hit_test_rect(10, 70, 10, 20, 100, 50), false)
  assert.equal(core.hit_test_rect(10, 20, 10, 20, 0, 50), false)
  assert.equal(core.hit_test_rect(NaN, 20, 10, 20, 100, 50), false)
  assert.equal(core.hit_test_rounded(1, 1, 0, 0, 100, 100, 20), false)
  assert.equal(core.hit_test_rounded(7, 7, 0, 0, 100, 100, 20), true)
  assert.equal(core.hit_test_rounded(0, 50, 0, 0, 100, 100, 20), true)
  assert.equal(core.hit_test_rounded(99, 50, 0, 0, 100, 100, 20), true)
  assert.equal(core.hit_test_rounded(99, 99, 0, 0, 100, 100, 20), false)
  assert.equal(core.hit_test_circle(5, 0, 0, 0, 5), true)
  assert.equal(core.hit_test_circle(4, 4, 0, 0, 5), false)
  assert.equal(core.hit_test_circle(0, 0, 0, 0, 0), true)
  assert.equal(core.hit_test_expanded(101, 50, 0, 0, 100, 100, 2), true)
  assert.equal(core.hit_test_expanded(102, 50, 0, 0, 100, 100, 2), false)
  assert.equal(core.rect_intersects(0, 0, 10, 10, 5, 5, 10, 10), true)
  assert.equal(core.rect_intersects(0, 0, 10, 10, 10, 0, 10, 10), false)

  for (const dpi of [0, 160, 320, 420, 480, 560, 1000]) {
    assert.equal(core.touch_slop(dpi), Math.ceil(8 * dpi / 160) + 2, `dpi ${dpi}`)
  }
  assert.ok(core.touch_slop(2 ** 53 - 1) > 0)

  assert.equal(core.wheel_move(10, 2, 50), -20)
  assert.equal(core.wheel_move(-10, 2, 50), 20)
  assert.equal(core.wheel_move(100, 2, 50), -50)
  assert.equal(core.wheel_move(1, 2, 0), 0)
  assert.equal(core.wheel_move(NaN, 2, 50), 0)
  close(core.slop_offset(3, 4, 10, true), 6, 1e-12)
  close(core.slop_offset(3, 4, 10, false), 8, 1e-12)
  assert.equal(core.slop_offset(0, 0, 10, true), 0)
})

test('accessibility filtering, Android keycodes and pointer coordinates match host behavior', () => {
  for (const index of [0, 1, 2, 3, 4, 99]) {
    assert.equal(core.action_name(index), dexHost.action_name(index))
  }
  for (const action of [0, 1, 2, 3, 4, 16, 32, 4096, 8192, 12345]) {
    assert.equal(core.valid_action_mask(action), dexHost.valid_action_mask(action))
  }
  for (const disabled of [false, true]) for (const actions of [0, 1, 2, 3, 16, 12320])
    for (const mask of [0, 1, 2, 16, 32]) {
      assert.equal(core.node_eligible(disabled, actions, mask),
        dexHost.node_eligible(disabled, actions, mask))
    }
  assert.equal(core.action_mask_has(3, 2), true)
  assert.equal(core.action_mask_has(2, 1), false)
  assert.equal(core.node_visible(5, 10, 20, 16), true)
  assert.equal(core.node_visible(0, 10, 20, 16), false)
  assert.equal(core.node_visible(5, 0, 20, 16), false)
  assert.equal(core.node_visible(5, 10, 0, 16), false)
  assert.equal(core.node_visible(5, 10, 20, 0), false)
  assert.equal(core.node_bounds_valid(60, 80, 400, 360, 1080, 2400), true)
  assert.equal(core.node_bounds_valid(1080, 0, 10, 10, 1080, 2400), false)
  assert.equal(core.node_bounds_valid(-90, -90, 80, 80, 1080, 2400), false)
  assert.equal(core.node_bounds_valid(-10, -10, 80, 80, 1080, 2400), true)
  assert.equal(core.node_bounds_valid(0, 0, 0, 10, 1080, 2400), false)

  const keyNames = ['Enter', 'Escape', 'Backspace', 'Delete', 'Tab', 'Space', ' ',
    'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Back', 'Launch', 'Other', '']
  for (const name of keyNames) {
    assert.equal(core.android_keycode(name), dexHost.android_keycode(name), name)
    for (const finished of [false, true]) {
      assert.equal(core.key_action(name, finished), dexHost.key_action(name, finished), name)
    }
  }
  assert.equal(core.pointer_action('down'), 0)
  assert.equal(core.pointer_action('pointermove'), 2)
  assert.equal(core.pointer_action('lostpointercapture'), 3)
  assert.equal(core.pointer_action('pointerup'), 1)

  for (const [client, origin] of [[10.5, 10], [11.25, 1], [-1, 0], [0, 0], [123.456, -7.89]]) {
    assert.equal(core.pointer_axis(client, origin), Math.round((client - origin) * 1024) || 0)
  }
  for (const size of [0, 0.0005, 2.5, 100.25, -3.75]) {
    assert.equal(core.pointer_extent(size), Math.round(size * 1024) || 0)
  }
  for (const value of [0, 0.5, 1.2345, -0.0005, -1.5, 400.123]) {
    assert.equal(core.agent_axis(value), Math.round(value * 1000) || 0)
  }
  assert.equal(core.pointer_axis(NaN, 0), 0)
  assert.equal(core.agent_axis(Infinity), 0)

  const mimes = {
    'icon.svg': 'image/svg+xml', 'A.SVG': 'image/svg+xml', 'pic.PNG': 'image/png',
    'photo.jpeg': 'image/jpeg', 'photo.jpg': 'image/jpeg', 'hero.webp': 'image/webp',
    'anim.gif': 'image/gif', 'style.css': 'text/css', 'app.js': 'application/javascript',
    'module.mjs': 'application/javascript', 'data.json': 'application/json',
    'index.html': 'text/html', 'page.htm': 'text/html', 'README': 'application/octet-stream',
    'file.': 'application/octet-stream', '.png': 'image/png', '': 'application/octet-stream',
  }
  for (const [path, mime] of Object.entries(mimes)) {
    assert.equal(core.asset_mime(path), mime, path)
  }
})

test('web/dex.ts and web/android.ts are wired to web-dex-canvas-core without stale duplicates', () => {
  const dexSource = readFileSync(resolve(root, 'web/dex.ts'), 'utf8')
  const androidSource = readFileSync(resolve(root, 'web/android.ts'), 'utf8')
  assert.match(dexSource, /from '\.\.\/runtime\/wasm\/web-dex-canvas-core\.mjs'/)
  assert.match(androidSource, /from '\.\.\/runtime\/wasm\/web-dex-canvas-core\.mjs'/)
  for (const symbol of [
    'asset_mime', 'action_name', 'argb_css', 'scrim_argb', 'node_visible',
    'node_bounds_valid', 'action_mask_has', 'node_eligible', 'key_action',
    'android_keycode', 'wheel_move', 'touch_slop', 'slop_offset',
  ]) {
    assert.ok(dexSource.includes(symbol), `web/dex.ts should use ${symbol}`)
  }
  for (const symbol of ['pointer_axis', 'pointer_extent', 'agent_axis']) {
    assert.ok(androidSource.includes(symbol), `web/android.ts should use ${symbol}`)
  }
  assert.doesNotMatch(dexSource, /dexHost\.(?:action_name|node_eligible|key_action|android_keycode)/)
  assert.doesNotMatch(dexSource, /cached = '#' \+ rgba\.toString\(16\)/)
  assert.doesNotMatch(androidSource, /Math\.round\(\(event\.clientX - b\.left\) \* 1024\)/)
  assert.doesNotMatch(androidSource, /Math\.round\(point\.x \* 1000\)/)
  assert.match(dexSource, /const canvasCore = makeWebDexCanvasCore\(\{\}\)/)
  assert.match(androidSource, /const canvasCore = makeWebDexCanvasCore\(\{\}\)/)
})
