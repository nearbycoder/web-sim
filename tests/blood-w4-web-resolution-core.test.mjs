import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import makeWebResolutionCore from '../runtime/wasm/web-resolution-core.mjs'
import makePerformance from '../runtime/wasm/performance.mjs'
import makeDevice from '../runtime/wasm/device.mjs'
import { byId, devices, metrics } from '../runtime/devices.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const core = makeWebResolutionCore({})
const abi = JSON.parse(readFileSync(resolve(root, 'blood/web-resolution-core/abi.json'), 'utf8'))
const source = readFileSync(resolve(root, 'blood/web-resolution-core/src/lib.blood'), 'utf8')
const tests = readFileSync(resolve(root, 'blood/web-resolution-core/src/lib_tests.blood'), 'utf8')
const manifest = readFileSync(resolve(root, 'blood/web-resolution-core/package.blood'), 'utf8')
const generated = readFileSync(resolve(root, 'runtime/wasm/web-resolution-core.mjs'), 'utf8')
const wire = (file) => readFileSync(resolve(root, file), 'utf8')
const binary = Buffer.from(generated.match(/bloodModule\('([^']+)'/)[1], 'base64')
const rounded2 = (n) => Math.round(n * 100) / 100

test('web-resolution-core is a pure zero-unsafe zero-import Blood Wasm engine', () => {
  assert.ok(existsSync(resolve(root, 'blood/web-resolution-core/src/lib.blood')))
  assert.ok(existsSync(resolve(root, 'blood/web-resolution-core/src/lib_tests.blood')))
  assert.ok(existsSync(resolve(root, 'runtime/wasm/web-resolution-core.mjs')))
  assert.match(manifest, /name:\s*"web-resolution-core"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  assert.doesNotMatch(source, /std\.Unsafe|@unsafe|\bextern\b|\blet\s+mut\b|\bstatic\b/)
  assert.doesNotMatch(tests, /std\.Unsafe|@unsafe|\bextern\b|\blet\s+mut\b|\bstatic\b/)
  assert.equal((tests.match(/^test "/gm) ?? []).length, 7)
  assert.equal(abi.name, 'web-resolution-core')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.deepEqual(abi.imports, [])
  assert.equal(abi.ws, null)
  assert.equal(abi.exports.length, 80)
  assert.match(generated, /^\/\/ Generated from blood\/web-resolution-core\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /bloodModule\('/)
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"opt":"[sz]"/)
  assert.match(generated, /"ws":null/)
  assert.equal(core.blood, true)
  assert.equal(typeof core.raw, 'object')
  const module = new WebAssembly.Module(binary)
  assert.equal(WebAssembly.Module.imports(module).length, 0)
  const exports = new Set(WebAssembly.Module.exports(module).map((name) => name.name))
  for (const spec of abi.exports) {
    assert.ok(exports.has(spec.wasm ?? spec.name), `missing Wasm export ${spec.name}`)
    assert.equal(typeof core[spec.name], 'function', `missing JS export ${spec.name}`)
  }
  assert.ok(binary.length > 0 && binary.length < 512 * 1024, `unexpected Wasm size ${binary.length}`)
})

test('viewport DPR and point/pixel conversion sanitize inputs', () => {
  assert.equal(core.is_finite(1), true)
  assert.equal(core.is_finite(NaN), false)
  assert.equal(core.is_finite(Infinity), false)
  assert.equal(core.clamp_f64(5, 0, 10), 5)
  assert.equal(core.clamp_f64(-1, 0, 10), 0)
  assert.equal(core.clamp_f64(11, 0, 10), 10)

  assert.equal(core.viewport_dpr(2), 2)
  assert.equal(core.viewport_dpr(2.625), 2.625)
  assert.equal(core.viewport_dpr(0), 1)
  assert.equal(core.viewport_dpr(-2), 1)
  assert.equal(core.viewport_dpr(NaN), 1)
  assert.equal(core.dpr_scale(390, 2), 780)
  assert.equal(core.dpr_scale(-10, 2), 0)
  assert.equal(core.dpr_pixels(390.2, 2), 780)
  assert.equal(core.dpr_pixels(390.3, 2), 781)
  assert.equal(core.dpr_pixels(390, 2.625), 1024)

  assert.equal(core.point_to_pixel(12, 2.625), 31.5)
  assert.equal(core.pixel_to_point(31.5, 2.625), 12)
  assert.equal(core.pt_to_px(16, 3), 48)
  assert.equal(core.px_to_pt(48, 3), 16)
  assert.equal(core.points_to_pixels(10, 2), 20)
  assert.equal(core.pixels_to_points(20, 2), 10)
  assert.equal(core.pixel_to_point(20, 0), 0)
  assert.equal(core.round_pixels(1.5), 2)
  assert.equal(core.round_pixels(1.4), 1)
  assert.equal(core.round_pixels(-4), 0)
  assert.equal(core.css_length(0), 0)
  assert.equal(core.css_length(1.5), 1536)
  assert.equal(core.css_length(-2), 0)
  assert.equal(core.fixed_to_css(1536), 1.5)
})

test('render scaling matches the performance engine across displays and budgets', () => {
  const perf = makePerformance({})
  const samples = [
    [0, 100, 100000, true],
    [100, 100, 100000, true],
    [1000, 500, 250000, true],
    [1000, 1000, 250000, true],
    [2853, 2007, 1650000, true],
    [2853, 2007, 907500, true],
    [2853, 2007, 1, true],
    [390, 844, 100000, true],
    [390, 844, 0, false],
  ]
  for (const [px, py, budget, finite] of samples) {
    const ratio = Number(perf.render_size(px, py, finite, budget))
    const width = Number(perf.render_w())
    const height = Number(perf.render_h())
    assert.equal(core.render_ratio(px, py, finite, budget), ratio)
    assert.equal(core.render_size(px, py, finite, budget), ratio)
    assert.equal(core.render_edge(px, ratio), width)
    assert.equal(core.render_edge(py, ratio), height)
    assert.equal(core.render_width(px, py, finite, budget), width)
    assert.equal(core.render_height(px, py, finite, budget), height)
    assert.equal(core.render_area(px, py), Math.min(16777215, (px & 65535) * (py & 65535)))
  }
  assert.equal(core.render_scale(1000, 1000, 250000), 500000)
  assert.equal(core.render_edge(1001, 500000), 501)
  assert.equal(core.resolution_scale(2, 707106), 2 * 707106 / 1e6)
  assert.equal(core.effective_dpr(2, 707106), core.resolution_scale(2, 707106))
  assert.deepEqual(JSON.parse(core.resolution_json(1000, 500, 2, false, 0)),
    { w: 1000, h: 500, ratio: 1000000, scale: 2 })
  assert.deepEqual(JSON.parse(core.resolution_json(1000, 500, 2, true, 250000)),
    { w: 707, h: 354, ratio: 707106, scale: 1.414212 })
})

test('aspect-ratio fitting and orientation/rotation transforms are exact', () => {
  const fixedRatio = (view, body) => body === 0 ? 0 : Math.floor(Math.min(view, 67108864) * 1000000 / body)
  for (const [vw, vh, cw, ch] of [
    [390, 844, 100, 100], [100, 500, 300, 300], [390, 844, 390, 844], [0, 0, 0, 0], [8192, 4096, 1000, 500],
  ]) {
    assert.equal(core.fit_view(vw, vh, cw, ch), Math.min(fixedRatio(vw, cw), fixedRatio(vh, ch)))
  }
  assert.equal(core.fit_ratio(390, 300), 1300000)
  assert.equal(core.fit_ratio(390, 0), 0)
  assert.equal(core.fit_view(390, 844, 100, 100), 3900000)
  assert.equal(core.fit_view(100, 500, 300, 300), 333333)
  assert.equal(core.fit_scale(200, 100, 400, 400), 2)
  assert.equal(core.aspect_fit(100, 200, 400, 400), 2)
  assert.equal(core.fit_width(200, 100, 400, 400), 400)
  assert.equal(core.fit_height(200, 100, 400, 400), 200)
  assert.equal(core.fit_x(200, 100, 400, 400), 0)
  assert.equal(core.fit_y(200, 100, 400, 400), 100)
  assert.equal(core.fit_x(100, 200, 400, 400), 100)
  assert.equal(core.fit_y(100, 200, 400, 400), 0)
  assert.equal(core.fit_scale(0, 100, 400, 400), 0)
  assert.equal(core.fit_scale(NaN, 100, 400, 400), 0)
  assert.deepEqual(JSON.parse(core.fit_json(100, 200, 400, 400)),
    { scale: 2, width: 200, height: 400, x: 100, y: 0 })
  assert.equal(core.aspect_ratio(16, 9), 16 / 9)
  assert.equal(core.aspect_ratio(16, 0), 0)
  assert.equal(core.aspect_matches(1920, 1080, 16, 9, 0.001), true)
  assert.equal(core.aspect_matches(4, 3, 16, 9, 0.001), false)
  assert.equal(core.aspect_matches(1000, 500, 2000, 1000, 0), true)
  assert.equal(core.inner_panel(21, true), true)
  assert.equal(core.inner_panel(20, true), false)
  assert.equal(core.inner_panel(30, false), true)
  assert.equal(core.inner_panel(29.9, false), false)

  assert.equal(core.is_landscape(844, 390), true)
  assert.equal(core.is_landscape(390, 844), false)
  assert.equal(core.orientation_code(844, 390), 2)
  assert.equal(core.orientation_code(390, 844), 1)
  assert.equal(core.orientation_name(844, 390), 'landscape')
  assert.equal(core.orientation_name(390, 844), 'portrait')
  assert.equal(core.oriented_width(390, 844, false), 390)
  assert.equal(core.oriented_width(390, 844, true), 844)
  assert.equal(core.oriented_height(390, 844, true), 390)
  assert.deepEqual(JSON.parse(core.oriented_json(390, 844, true)),
    { width: 844, height: 390, orientation: 'landscape' })
  assert.equal(core.quarter_turns(0), 0)
  assert.equal(core.quarter_turns(90), 1)
  assert.equal(core.quarter_turns(180), 2)
  assert.equal(core.quarter_turns(270), 3)
  assert.equal(core.quarter_turns(-90), 3)
  assert.equal(core.quarter_turns(450), 1)
  assert.equal(core.quarter_turns(NaN), 0)
  assert.equal(core.rotate_dimension_w(100, 200, 1), 200)
  assert.equal(core.rotate_dimension_h(100, 200, 1), 100)
  assert.equal(core.rotate_cw_x(10, 20, 100, 200, 0), 10)
  assert.equal(core.rotate_cw_y(10, 20, 100, 200, 0), 20)
  assert.equal(core.rotate_cw_x(10, 20, 100, 200, 1), 180)
  assert.equal(core.rotate_cw_y(10, 20, 100, 200, 1), 10)
  assert.equal(core.rotate_cw_x(10, 20, 100, 200, 2), 90)
  assert.equal(core.rotate_cw_y(10, 20, 100, 200, 2), 180)
  assert.equal(core.rotate_cw_x(10, 20, 100, 200, 3), 20)
  assert.equal(core.rotate_cw_y(10, 20, 100, 200, 3), 90)
  assert.equal(core.rotate_ccw_x(10, 20, 100, 200, 1), 20)
  assert.equal(core.rotate_ccw_y(10, 20, 100, 200, 1), 90)
  assert.equal(core.rotate_ccw_x(10, 20, 100, 200, 3), 180)
  assert.equal(core.rotate_ccw_y(10, 20, 100, 200, 3), 10)
  assert.equal(core.rotate_x(10, 20, 100, 200, 1), 180)
  assert.equal(core.rotate_y(10, 20, 100, 200, 1), 10)
  assert.equal(core.rotate_degrees_x(10, 20, 100, 200, 90), 180)
  assert.equal(core.rotate_degrees_y(10, 20, 100, 200, 90), 10)
  assert.equal(core.rotate_degrees_x(10, 20, 100, 200, -90), 20)
  assert.equal(core.rotate_degrees_y(10, 20, 100, 200, -90), 90)
  assert.deepEqual(JSON.parse(core.rotate_json(10, 20, 100, 200, 1)), { x: 180, y: 10 })
})

test('bezel and safe-area inset math matches capture and display rules', () => {
  for (const scale of [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6]) {
    for (const pad of [false, true]) {
      assert.equal(core.bezel_size(scale, pad), Math.max(8, Math.round((pad ? 18 : 13) * scale)))
      assert.equal(core.bezel(scale, pad), core.bezel_size(scale, pad))
      assert.equal(core.bezel_thickness(scale, pad), core.bezel_size(scale, pad))
    }
    assert.equal(core.frame_padding_x(scale), Math.max(20, Math.round(34 * scale)))
    assert.equal(core.frame_padding_y(scale), Math.max(24, Math.round(38 * scale)))
    assert.equal(core.frame_edge_inset(scale), Math.max(1.5, Math.round(1.5 * scale)))
    assert.equal(core.frame_rim_inset(scale), Math.max(3, Math.round(4 * scale)))
    for (const home of [false, true]) for (const landscape of [false, true]) {
      assert.equal(core.home_extra_top(scale, home, landscape), home && !landscape ? Math.round(30 * scale) : 0)
      assert.equal(core.home_extra_bottom(scale, home, landscape), home && !landscape ? Math.round(46 * scale) : 0)
      assert.equal(core.home_extra_left(scale, home, landscape), home && landscape ? Math.round(30 * scale) : 0)
      assert.equal(core.home_extra_right(scale, home, landscape), home && landscape ? Math.round(46 * scale) : 0)
    }
  }
  assert.equal(core.bezel_size(NaN, false), 13)
  assert.equal(core.capture_scale(390, 390), 1)
  assert.equal(core.capture_scale(100, 1000), 0.5)
  assert.equal(core.capture_scale(1000, 100), 4)
  assert.equal(core.capture_scale(0, 100), 1)
  assert.equal(core.bezel_frame_width(390, 1, false, false, false), 416)
  assert.equal(core.bezel_frame_height(844, 1, false, false, false), 870)
  assert.equal(core.bezel_frame_width(844, 1, false, true, true), 946)
  assert.equal(core.bezel_frame_height(390, 1, false, true, true), 416)
  assert.deepEqual(JSON.parse(core.bezel_json(390, 844, 2, false, false, false)),
    { bezel: 26, width: 442, height: 896, paddingX: 68, paddingY: 76 })

  assert.equal(core.sat_sub(9, 4), 5)
  assert.equal(core.sat_sub(4, 9), 0)
  assert.equal(core.safe_extent(100, 10, 20), 70)
  assert.equal(core.safe_extent(10, 20, 0), 0)
  assert.equal(core.safe_extent(186, 24, 24), 138)
  assert.equal(core.safe_width(390, 50, 50), 290)
  assert.equal(core.safe_width(390, 200, 200), 0)
  assert.equal(core.safe_height(844, 0, 21), 823)
  assert.equal(core.safe_height(844, NaN, 0), 0)
  assert.equal(core.safe_inset(100, 10, 15), 75)
  assert.deepEqual(JSON.parse(core.safe_area_json(393, 852, 59, 0, 34, 0)),
    { top: 59, right: 0, bottom: 34, left: 0, width: 393, height: 759 })
  assert.deepEqual(JSON.parse(core.content_size_json(852, 393, 34, 0, 59, 0)),
    { top: 34, right: 0, bottom: 59, left: 0, width: 852, height: 300 })
  assert.deepEqual(JSON.parse(core.inset_rect_json(10, 20, 300, 400, 10, 20, 30, 40)),
    { x: 50, y: 30, width: 240, height: 360 })
  assert.deepEqual(JSON.parse(core.safe_area_json(100, 100, -5, 0, 0, 0)),
    { top: 0, right: 0, bottom: 0, left: 0, width: 100, height: 100 })
})

test('display pixel projection matches the device engine exactly', () => {
  const dev = makeDevice({})
  const fixed = (css) => BigInt(Math.max(0, Math.round(css * 1024)))
  const samples = [
    [0, 30671, 1848], [1, 30671, 1848], [10, 30671, 1848], [15360, 30671, 1848],
    [30670, 30671, 1848], [30671, 30671, 1848], [40000, 1000, 900],
    [1, 0, 1440], [0, 32768, 1440], [32768, 32768, 1440], [100000, 32768, 1440],
    [1000, 1000, 0],
  ]
  for (const [offset, extent, pixels] of samples) {
    assert.equal(
      BigInt(core.project(BigInt(offset), BigInt(extent), BigInt(pixels))),
      dev.raw.project(BigInt(offset), BigInt(extent), BigInt(pixels)),
    )
  }
  for (let i = 0; i < 500; i++) {
    const offset = (i * 7919) % 40000
    const extent = 30671
    const pixels = 1848
    assert.equal(
      BigInt(core.project(BigInt(offset), BigInt(extent), BigInt(pixels))),
      dev.raw.project(BigInt(offset), BigInt(extent), BigInt(pixels)),
    )
  }
  const cssSamples = [
    [10.5, 300, 900], [0, 300, 900], [400, 300, 900], [10, 0, 900], [-5, 300, 900],
    [0.4, 30671 / 1024, 1848], [10, 100, 200], [10, 100, 0], [390, 844, 2853],
  ]
  for (const [offset, extent, pixels] of cssSamples) {
    const expected = Number(dev.raw.project(fixed(offset), fixed(extent), BigInt(pixels)))
    assert.equal(core.project_css(offset, extent, pixels), expected)
  }
  assert.deepEqual(JSON.parse(core.project_point_json(10.5, 150, 300, 300, 900, 1800)),
    { x: 31, y: 900 })
  for (const d of devices) {
    for (const open of d.inner ? [false, true] : [false]) for (const rotated of [false, true]) {
      const m = metrics(d, open, rotated)
      assert.equal(core.safe_extent(m.width, m.left, m.right), dev.safe_extent(m.width, m.left, m.right))
      assert.equal(core.safe_extent(m.height, m.top, m.bottom), dev.safe_extent(m.height, m.top, m.bottom))
    }
  }
})

test('web/resolution.ts and web/display.ts wire the Blood core without changing behavior', async () => {
  const resolutionSource = wire('web/resolution.ts')
  const displaySource = wire('web/display.ts')
  assert.match(resolutionSource, /import makeWebResolutionCore from '\.\.\/runtime\/wasm\/web-resolution-core\.mjs'/)
  assert.match(resolutionSource, /resolutionCore\.render_ratio\(/)
  assert.match(resolutionSource, /resolutionCore\.render_edge\(/)
  assert.match(resolutionSource, /resolutionCore\.resolution_scale\(/)
  assert.doesNotMatch(resolutionSource, /oil\.render_size\(/)
  assert.match(displaySource, /import makeWebResolutionCore from '\.\.\/runtime\/wasm\/web-resolution-core\.mjs'/)
  assert.match(displaySource, /resolutionCore\.project\(/)
  assert.match(displaySource, /resolutionCore\.css_length\(/)
  assert.match(displaySource, /resolutionCore\.safe_extent\(/)
  assert.doesNotMatch(displaySource, /runtime\/devices\.mjs/)

  const bundled = buildSync({
    stdin: {
      contents: `
        export { Resolution, resolution, fitScale, fitRect, orientation, rotatePoint, viewportDpr, dprScale, dprPixels } from './web/resolution'
        export { project, contentSize, safeArea, projectPoint, pointsToPixels, pixelsToPoints, bezelSize, bezelFrameWidth, bezelFrameHeight } from './web/display'
      `,
      resolveDir: root,
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
  })
  const api = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'))
  const dev = makeDevice({})
  const fixed = (css) => BigInt(Math.max(0, Math.round(css * 1024)))

  for (const id of ['iphone-15', 'iphone-13-mini', 'iphone-duo', 'pixel-fold', 'pixel-tablet', 'pixel-7']) {
    const d = byId.get(id)
    for (const open of d.inner ? [false, true] : [false]) for (const rotated of [false, true]) {
      const m = metrics(d, open, rotated)
      assert.deepEqual({ ...api.resolution(m, Infinity) }, { w: m.px, h: m.py, scale: m.scale })
      const scaled = api.resolution(m, 907500)
      assert.ok(scaled.w * scaled.h <= m.px * m.py)
      assert.ok(Math.abs(scaled.w / scaled.h - m.px / m.py) < 0.002)
      assert.deepEqual(api.contentSize(m), {
        width: dev.safe_extent(m.width, m.left, m.right),
        height: dev.safe_extent(m.height, m.top, m.bottom),
      })
      assert.deepEqual(api.safeArea(m), {
        top: m.top,
        right: m.right,
        bottom: m.bottom,
        left: m.left,
        width: m.width - m.left - m.right,
        height: m.height - m.top - m.bottom,
      })
    }
  }

  for (const [offset, extent, pixels] of [[10.5, 300, 900], [0, 30671 / 1024, 1848], [390, 844, 2853], [-5, 300, 900]]) {
    assert.equal(api.project(offset, extent, pixels),
      Number(dev.raw.project(fixed(offset), fixed(extent), BigInt(pixels))))
  }
  const display = { width: 393, height: 852, px: 1179, py: 2556, top: 59, right: 0, bottom: 34, left: 0, scale: 3 }
  assert.deepEqual(api.projectPoint(196.5, 426, display), {
    x: Number(dev.raw.project(fixed(196.5), fixed(393), 1179n)),
    y: Number(dev.raw.project(fixed(426), fixed(852), 2556n)),
  })
  assert.equal(api.viewportDpr(2.625), 2.625)
  assert.equal(api.dprScale(390, 2), 780)
  assert.equal(api.dprPixels(390.3, 2), 781)
  assert.equal(api.fitScale(200, 100, 400, 400), 2)
  assert.deepEqual(api.fitRect(100, 200, 400, 400), { scale: 2, width: 200, height: 400, x: 100, y: 0 })
  assert.equal(api.orientation(844, 390), 'landscape')
  assert.deepEqual(api.rotatePoint(10, 20, 100, 200, 1), { x: 180, y: 10 })
  assert.equal(api.pointsToPixels(12, 2.625), 31.5)
  assert.equal(api.pixelsToPoints(31.5, 2.625), 12)
  assert.equal(api.bezelSize(1, true), 18)
  assert.equal(api.bezelFrameWidth(390, 2, true, false, false), 462)
  assert.equal(api.bezelFrameHeight(844, 2, true, false, false), 916)
  const scaledDisplay = { px: 2853, py: 2007, scale: 3 }
  const merged = api.resolution(scaledDisplay, 1)
  const expectedScale = core.resolution_scale(3, core.render_ratio(2853, 2007, true, 1))
  assert.equal(rounded2(merged.scale), rounded2(expectedScale))
})
