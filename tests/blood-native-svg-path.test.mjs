import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeSvgPath from '../runtime/wasm/svg-path.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const api = makeSvgPath({})

function floats() {
  return new Float64Array(api.cells.buffer, api.cells.byteOffset, api.cells.length)
}

function close(actual, expected, eps = 1e-6, label = '') {
  assert.ok(Math.abs(actual - expected) <= eps,
    `${label} expected ${expected}, got ${actual} (eps ${eps})`)
}

function closeBox(actual, expected, eps = 1e-9) {
  assert.equal(actual.length, expected.length)
  for (let i = 0; i < expected.length; i++) close(actual[i], expected[i], eps)
}

function pack(r, g, b, a = 255) {
  return ((r * 16777216) + (g * 65536) + (b * 256) + a) >>> 0
}

function matrix(text) {
  const ok = api.parse_svg_transform(text)
  const f = floats()
  return { ok, m: Array.from(f.slice(0, 6)) }
}

test('svg-path is a standalone zero-unsafe, zero-import Blood Wasm package', () => {
  const source = readFileSync(resolve(root, 'blood/svg-path/src/lib.blood'), 'utf8')
  const abi = JSON.parse(readFileSync(resolve(root, 'blood/svg-path/abi.json'), 'utf8'))
  const generated = readFileSync(resolve(root, 'runtime/wasm/svg-path.mjs'), 'utf8')
  assert.equal(abi.imports.length, 0)
  assert.equal(abi.ws.kind, 'cells')
  assert.ok(abi.exports.length >= 40)
  assert.ok(!/std\.Unsafe|\bextern\b|\bstatic\b/.test(source), 'must stay zero-unsafe with no externs/statics')
  assert.ok(!/\blet\s+mut\b/.test(source), 'Blood v0.0.22 uses mutable let, never let mut')
  assert.match(generated, /"imports":\[\]/)
  assert.equal(api.blood, true)
  assert.equal(typeof api.parse_svg_path, 'function')
  assert.equal(typeof api.parse_color, 'function')
  assert.equal(typeof api.parse_svg_transform, 'function')
})

test('SVG path parser normalizes M/L/H/V absolute and relative commands', () => {
  assert.equal(api.parse_svg_path('M10 20 L30 40 H50 V60 Z'), 5)
  const f = floats()
  assert.equal(f[16], 0) // status ok
  assert.equal(f[17], 5) // command count
  assert.equal(f[18], 1) // subpath count
  assert.equal(f[19], 4) // flattened points
  // Commands start at cell 64, each has 7 f64 cells [op, x1, y1, x2, y2, x3, y3].
  const c = i => f.slice(64 + i * 7, 64 + (i + 1) * 7)
  assert.deepEqual(Array.from(c(0)), [0, 10, 20, 0, 0, 0, 0])
  assert.deepEqual(Array.from(c(1)), [1, 30, 40, 0, 0, 0, 0])
  assert.deepEqual(Array.from(c(2)), [1, 50, 40, 0, 0, 0, 0])
  assert.deepEqual(Array.from(c(3)), [1, 50, 60, 0, 0, 0, 0])
  assert.deepEqual(Array.from(c(4)), [3, 0, 0, 0, 0, 0, 0])
  // Bbox and length: right-triangle-ish closed polygon 50x60 with left/bottom edges.
  assert.deepEqual([f[20], f[21], f[22], f[23]], [10, 20, 50, 60])
  close(f[24], Math.hypot(20, 20) + 20 + 20 + Math.hypot(40, 40), 1e-9)
  close(api.path_length('M10 20 L30 40 H50 V60 Z'), f[24], 1e-9)

  // Relative commands, implicit lineto after m, compact numbers and exponents.
  assert.equal(api.parse_svg_path('m10 10 l10 0 v10 h-10 z'), 5)
  const r = floats()
  assert.equal(r[20], 10)
  assert.equal(r[21], 10)
  assert.equal(r[22], 20)
  assert.equal(r[23], 20)
  close(r[24], 40, 1e-9)

  assert.equal(api.parse_svg_path('m10-10 10 10 5-5'), 3)
  const r2 = floats()
  assert.deepEqual([r2[20], r2[21], r2[22], r2[23]], [10, -10, 25, 0])
  assert.equal(api.path_min_x('M1e1,-2.5e0L3.5.5'), 3.5)
  assert.equal(api.path_max_y('M1e1,-2.5e0L3.5.5'), 0.5)
  assert.equal(api.path_point_count('M0 0 L3 4'), 2)
  assert.equal(api.flat_x(1), 3)
  assert.equal(api.flat_y(1), 4)
})

test('SVG path parser expands quadratics and smooth controls to normalized cubics', () => {
  // Quadratic Q(10,20) from (0,0) to (20,0) -> cubic controls (20/3, 40/3), (40/3, 40/3).
  assert.equal(api.parse_svg_path('M0 0 Q10 20 20 0'), 2)
  let f = floats()
  let cubic = Array.from(f.slice(64 + 7, 64 + 14))
  assert.equal(cubic[0], 2)
  close(cubic[1], 20 / 3, 1e-9)
  close(cubic[2], 40 / 3, 1e-9)
  close(cubic[3], 40 / 3, 1e-9)
  close(cubic[4], 40 / 3, 1e-9)
  close(cubic[5], 20, 1e-9)
  close(cubic[6], 0, 1e-9)
  // Tight quadratic bbox: y max = 10 at t=.5.
  assert.deepEqual([f[20], f[21], f[22], f[23]], [0, 0, 20, 10])

  // T reflects the previous quadratic control through the current point.
  assert.equal(api.parse_svg_path('M0 0 Q10 20 20 0 T40 0'), 3)
  f = floats()
  let t2 = Array.from(f.slice(64 + 14, 64 + 21))
  // Reflected control (30,-20) -> cubic c1=(80/3,-40/3), c2=(100/3,-40/3).
  close(t2[1], 80 / 3, 1e-9)
  close(t2[2], -40 / 3, 1e-9)
  close(t2[3], 100 / 3, 1e-9)
  close(t2[4], -40 / 3, 1e-9)
  close(t2[5], 40, 1e-9)
  close(t2[6], 0, 1e-9)
  close(f[21], -10, 1e-9)
  close(f[23], 10, 1e-9)

  // Relative q / t with smooth reflection.
  assert.equal(api.parse_svg_path('m1 1 q10 10 20 0 t20 0'), 3)
  f = floats()
  let relq = Array.from(f.slice(64 + 7, 64 + 14))
  close(relq[1], 1 + 20 / 3, 1e-9)
  close(relq[2], 1 + 20 / 3, 1e-9)
  close(relq[5], 21, 1e-9)
  close(relq[6], 1, 1e-9)
  let relt = Array.from(f.slice(64 + 14, 64 + 21))
  // Current (21,1), previous quad control (11,11), reflected (31,-9).
  close(relt[1], 83 / 3, 1e-9)
  close(relt[2], -17 / 3, 1e-9)
  close(relt[3], 103 / 3, 1e-9)
  close(relt[4], -17 / 3, 1e-9)
  close(relt[5], 41, 1e-9)
  close(relt[6], 1, 1e-9)

  // Smooth cubic S reflects the previous second control point.
  assert.equal(api.parse_svg_path('M0 0 C0 10 10 10 10 0 S20 -10 20 0'), 3)
  f = floats()
  let s2 = Array.from(f.slice(64 + 14, 64 + 21))
  assert.equal(s2[0], 2)
  close(s2[1], 10, 1e-9) // reflected (10,-10)
  close(s2[2], -10, 1e-9)
  close(s2[3], 20, 1e-9)
  close(s2[4], -10, 1e-9)
  close(s2[5], 20, 1e-9)
  close(s2[6], 0, 1e-9)
  close(f[21], -7.5, 1e-9)
  close(f[23], 7.5, 1e-9)

  // Relative smooth cubic and non-smooth fallback to the current point.
  assert.equal(api.parse_svg_path('M0 0 S10 10 20 0'), 2)
  f = floats()
  let fallback = Array.from(f.slice(64 + 7, 64 + 14))
  close(fallback[1], 0, 1e-9)
  close(fallback[2], 0, 1e-9)
  close(fallback[3], 10, 1e-9)
  close(fallback[4], 10, 1e-9)
  close(fallback[5], 20, 1e-9)
  close(fallback[6], 0, 1e-9)

  assert.equal(api.parse_svg_path('m0 0 c0 10 10 10 10 0 s10 -10 10 0'), 3)
  f = floats()
  let rels = Array.from(f.slice(64 + 14, 64 + 21))
  close(rels[1], 10, 1e-9)
  close(rels[2], -10, 1e-9)
  close(rels[5], 20, 1e-9)
  close(rels[6], 0, 1e-9)
})

test('SVG elliptical arcs use endpoint-to-center conversion and cubic conversion', () => {
  // Semicircles through each sweep side (two cubic segments each).
  assert.equal(api.parse_svg_path('M10 0 A10 10 0 0 1 -10 0'), 3)
  let f = floats()
  closeBox([f[20], f[21], f[22], f[23]], [-10, 0, 10, 10])
  close(f[24], Math.PI * 10, 0.02)
  assert.equal(f[17], 3) // one MoveTo plus two cubics for 180 degrees

  assert.equal(api.parse_svg_path('M10 0 A10 10 0 0 0 -10 0'), 3)
  f = floats()
  closeBox([f[20], f[21], f[22], f[23]], [-10, -10, 10, 0])
  close(f[24], Math.PI * 10, 0.02)

  // Quarter arc fits its 10x10 quadrant tightly.
  assert.equal(api.parse_svg_path('M0 0 A10 10 0 0 1 10 10'), 2)
  f = floats()
  closeBox([f[20], f[21], f[22], f[23]], [0, 0, 10, 10])
  close(f[24], Math.PI * 10 / 2, 0.02)

  // Full circle from two semicircular arcs.
  assert.equal(api.parse_svg_path('M10 0 A10 10 0 0 1 -10 0 A10 10 0 0 1 10 0 Z'), 6)
  f = floats()
  closeBox([f[20], f[21], f[22], f[23]], [-10, -10, 10, 10])
  close(f[24], Math.PI * 20, 0.05)
  assert.equal(api.path_point_count('M10 0 A10 10 0 0 1 -10 0 A10 10 0 0 1 10 0 Z'), 65)

  // Radii too small scale up uniformly to reach the endpoint.
  assert.equal(api.parse_svg_path('M0 0 A1 1 0 0 1 20 0'), 3)
  f = floats()
  closeBox([f[20], f[21], f[22], f[23]], [0, -10, 20, 0])
  close(f[24], Math.PI * 10, 0.02)

  // Large-arc flags choose opposite sides.
  assert.equal(api.parse_svg_path('M10 0 A10 10 0 1 0 -10 0'), 3)
  f = floats()
  closeBox([f[20], f[21], f[22], f[23]], [-10, -10, 10, 0])
  assert.equal(api.parse_svg_path('M10 0 A10 10 0 1 1 -10 0'), 3)
  f = floats()
  closeBox([f[20], f[21], f[22], f[23]], [-10, 0, 10, 10])

  // Compact arc flag syntax (flags directly adjacent) and relative arc.
  assert.equal(api.parse_svg_path('M0 0 a10 10 0 0110 10'), 2)
  f = floats()
  closeBox([f[20], f[21], f[22], f[23]], [0, 0, 10, 10])

  // Rotated unequal-radius ellipse: exact analytic arc bounding box and cubic approximation.
  assert.equal(api.parse_svg_path('M0 0 A10 5 30 0 1 10 0'), 2)
  f = floats()
  closeBox([f[20], f[21], f[22], f[23]], [0, -1.6535945694153695, 10, 0], 1e-9)
  close(f[24], 10.8122, 1e-2)
  assert.equal(api.point_in_path('M0 0 A10 5 30 0 1 10 0 Z', 3.8, -0.5, false), true)
  assert.equal(api.point_in_path('M0 0 A10 5 30 0 1 10 0 Z', 3.8, -1.7, false), false)

  // Zero radius degenerates to a line, identical endpoints produce no segment.
  assert.equal(api.parse_svg_path('M0 0 A0 5 0 0 1 10 0'), 2)
  f = floats()
  assert.equal(f[64 + 7], 1)
  close(f[24], 10, 1e-9)
  assert.equal(api.parse_svg_path('M5 5 A10 10 0 0 1 5 5'), 1)
  f = floats()
  assert.equal(f[17], 1)
  assert.equal(f[19], 1)
  assert.equal(f[24], 0)
})

test('SVG path bounding box, closure, and length are exact/tight', () => {
  // Cubic derivative extrema at t=.5: y max = 75 for control values 100.
  assert.equal(api.parse_svg_path('M0 0 C0 100 100 100 100 0'), 2)
  let f = floats()
  assert.deepEqual([f[20], f[21], f[22], f[23]], [0, 0, 100, 75])
  assert.equal(api.path_width('M0 0 C0 100 100 100 100 0'), 100)
  assert.equal(api.path_height('M0 0 C0 100 100 100 100 0'), 75)
  assert.equal(api.path_min_y('M0 0 C0 100 100 100 100 0'), 0)
  assert.equal(api.path_max_x('M0 0 C0 100 100 100 100 0'), 100)

  // Cubic with interior extrema in x.
  assert.equal(api.parse_svg_path('M0 0 C100 0 -100 100 0 100'), 2)
  f = floats()
  assert.ok(f[20] < -20, 'interior cubic x minimum is captured')
  assert.ok(f[22] > 20 && f[22] < 100, 'interior cubic x maximum is captured')
  assert.equal(f[21], 0)
  assert.equal(f[23], 100)

  // Close adds the closing edge to length; open path does not.
  close(api.path_length('M0 0 L3 0 L3 4'), 7, 1e-9)
  close(api.path_length('M0 0 L3 0 L3 4 Z'), 12, 1e-9)
  close(api.path_length('M0 0 L10 0 L10 10 L0 10 Z'), 40, 1e-9)

  // Multiple subpaths keep separate bbox union and subpath records.
  assert.equal(api.parse_svg_path('M0 0 L10 0 M20 5 L30 15 Z'), 5)
  f = floats()
  assert.equal(f[18], 2)
  assert.deepEqual([f[20], f[21], f[22], f[23]], [0, 0, 30, 15])
  assert.equal(f[19], 4)
  close(f[24], 10 + 2 * Math.hypot(10, 10), 1e-9)

  // Empty and invalid paths do not crash.
  assert.equal(api.parse_svg_path(''), 0)
  f = floats()
  assert.equal(f[16], 0)
  assert.deepEqual([f[20], f[21], f[22], f[23], f[24]], [0, 0, 0, 0, 0])
  api.parse_svg_path('L10 10')
  assert.equal(floats()[16], 1)
})

test('SVG point-in-path supports non-zero winding and even-odd fill rules', () => {
  const outer = 'M0 0 L10 0 L10 10 L0 10 Z'
  assert.equal(api.path_hit(outer, 5, 5, false), true)
  assert.equal(api.path_hit(outer, 5, 5, true), true)
  assert.equal(api.path_hit(outer, -1, 5, false), false)
  assert.equal(api.path_hit(outer, 5, 11, true), false)
  assert.equal(api.point_in_parsed(5, 5, false), true)

  // Same-direction inner square is filled under non-zero, hollow under even-odd.
  const same = 'M0 0 L10 0 L10 10 L0 10 Z M2 2 L8 2 L8 8 L2 8 Z'
  assert.equal(api.point_in_path(same, 5, 5, false), true)
  assert.equal(api.point_in_path(same, 5, 5, true), false)
  assert.equal(api.point_in_path(same, 1, 1, true), true)
  assert.equal(api.point_in_path(same, 1, 1, false), true)
  assert.equal(api.path_winding(same, 5, 5), 2)
  assert.equal(api.path_winding(same, 1, 1), 1)

  // Reverse-wound inner square makes a non-zero hole too.
  const hole = 'M0 0 L10 0 L10 10 L0 10 Z M2 2 L2 8 L8 8 L8 2 Z'
  assert.equal(api.point_in_path(hole, 5, 5, false), false)
  assert.equal(api.path_winding(hole, 5, 5), 0)
  assert.equal(api.point_in_path(hole, 1, 1, false), true)
  assert.equal(api.path_hit(hole, 5, 5, true), false)

  // Open subpaths are implicitly closed for fill testing.
  assert.equal(api.contains_point('M0 0 L10 0 L10 10 L0 10', 5, 5, false), true)
  assert.equal(api.contains_point('M0 0 L10 0 L0 10', 2, 2, false), true)
  assert.equal(api.contains_point('M0 0 L10 0 L0 10', 8, 8, false), false)

  // Curve flattening participates in hit testing, including holes in curves.
  const circle = 'M10 0 A10 10 0 0 1 -10 0 A10 10 0 0 1 10 0 Z'
  assert.equal(api.point_in_path(circle, 0, 0, false), true)
  assert.equal(api.point_in_path(circle, 11, 0, false), false)
  const donut = 'M10 0 A10 10 0 0 1 -10 0 A10 10 0 0 1 10 0 Z M5 0 A5 5 0 1 0 -5 0 A5 5 0 1 0 5 0 Z'
  assert.equal(api.point_in_path(donut, 0, 0, false), false)
  assert.equal(api.point_in_path(donut, 0, 0, true), false)
  assert.equal(api.point_in_path(donut, 7, 0, true), true)

  // point_in_parsed operates on the currently stored parsed path.
  api.parse_svg_path(outer)
  assert.equal(api.point_in_parsed(5, 5, false), true)
  assert.equal(api.point_in_parsed(15, 5, false), false)
  assert.equal(api.parsed_command_count(), 5)
  assert.equal(api.parsed_subpath_count(), 1)
  assert.equal(api.parsed_point_count(), 4)
  assert.equal(api.parsed_min_x(), 0)
  assert.equal(api.parsed_max_y(), 10)
  close(api.parsed_length(), 40, 1e-9)
  assert.equal(api.flat_x(2), 10)
  assert.equal(api.flat_y(2), 10)
})

test('CSS color parser handles hex, rgb/rgba, hsl/hsla and named colors', () => {
  // Hex forms.
  assert.equal(api.parse_color('#f00'), pack(255, 0, 0))
  assert.equal(api.parse_color('#F00'), pack(255, 0, 0))
  assert.equal(api.parse_color('#0f08'), pack(0, 255, 0, 0x88))
  assert.equal(api.parse_color('#ff8000'), pack(255, 128, 0))
  assert.equal(api.parse_color('#ff800080'), pack(255, 128, 0, 128))
  assert.equal(api.parse_color(' #aBc '), pack(0xaa, 0xbb, 0xcc))
  assert.equal(api.parse_color('#12345'), 0)
  assert.equal(api.color_valid('#12345'), false)
  assert.equal(api.parse_color('#ggg'), 0)

  // rgb() / rgba() comma and modern space syntax.
  assert.equal(api.parse_color('rgb(255, 0, 0)'), pack(255, 0, 0))
  assert.equal(api.parse_color('rgb(100%, 0%, 50%)'), pack(255, 0, 128))
  assert.equal(api.parse_color('RGB(0,128,255)'), pack(0, 128, 255))
  assert.equal(api.parse_color('rgb(255 0 0 / 50%)'), pack(255, 0, 0, 128))
  assert.equal(api.parse_color('rgba(0, 255, 0, 0.25)'), pack(0, 255, 0, 64))
  assert.equal(api.parse_color('rgba(0,255,0,25%)'), pack(0, 255, 0, 64))
  assert.equal(api.parse_color('rgb(300, -10, 0)'), pack(255, 0, 0))
  assert.equal(api.parse_color('rgb(1,2)'), 0)
  assert.equal(api.parse_color('rgb(1,2,3,4,5)'), 0)
  assert.equal(api.parse_color('rgb(1,2,3) trailing'), 0)

  // hsl() / hsla() and angle units.
  assert.equal(api.parse_color('hsl(0, 100%, 50%)'), pack(255, 0, 0))
  assert.equal(api.parse_color('hsl(120, 100%, 50%)'), pack(0, 255, 0))
  assert.equal(api.parse_color('hsl(240, 100%, 50%)'), pack(0, 0, 255))
  assert.equal(api.parse_color('hsl(0deg 100% 50% / 50%)'), pack(255, 0, 0, 128))
  assert.equal(api.parse_color('hsl(120deg, 100%, 50%)'), pack(0, 255, 0))
  assert.equal(api.parse_color('hsl(0.5turn, 100%, 50%)'), pack(0, 255, 255))
  assert.equal(api.parse_color('hsl(200grad, 100%, 50%)'), pack(0, 255, 255))
  assert.equal(api.parse_color('hsl(180deg, 100%, 50%)'), pack(0, 255, 255))
  assert.equal(api.parse_color('hsla(240, 100%, 50%, 0.25)'), pack(0, 0, 255, 64))
  assert.equal(api.parse_color('hsl(0, 0%, 75%)'), pack(191, 191, 191))
  assert.equal(api.parse_color('hsl(0, 100%, 25%)'), pack(128, 0, 0))
  assert.equal(api.parse_color('hsl(0, 100%)'), 0)

  // Standard CSS named colors (all 148 + transparent).
  assert.equal(api.parse_color('red'), pack(255, 0, 0))
  assert.equal(api.parse_color('RED'), pack(255, 0, 0))
  assert.equal(api.parse_color(' ReBeCcApUrPlE '), pack(102, 51, 153))
  assert.equal(api.parse_color('cornflowerblue'), pack(100, 149, 237))
  assert.equal(api.parse_color('papayawhip'), pack(255, 239, 213))
  assert.equal(api.parse_color('gray'), pack(128, 128, 128))
  assert.equal(api.parse_color('grey'), pack(128, 128, 128))
  assert.equal(api.parse_color('white'), pack(255, 255, 255))
  assert.equal(api.parse_color('black'), pack(0, 0, 0))
  assert.equal(api.parse_color('transparent'), 0)
  assert.equal(api.color_valid('transparent'), true)
  assert.equal(api.color_valid('not-a-color'), false)
  assert.equal(api.parse_color('not-a-color'), 0)
  assert.equal(api.parse_color(''), 0)

  // Aliases and channel accessors.
  assert.equal(api.color_parse('#112233'), pack(0x11, 0x22, 0x33))
  assert.equal(api.parse_css_color('rgba(17,34,51,.5)'), pack(0x11, 0x22, 0x33, 128))
  const packed = api.parse_color('#12345680')
  assert.equal(api.color_r(packed), 0x12)
  assert.equal(api.color_g(packed), 0x34)
  assert.equal(api.color_b(packed), 0x56)
  assert.equal(api.color_a(packed), 0x80)
  close(api.color_alpha(packed), 128 / 255, 1e-9)
  assert.equal(api.pack_rgba(0x12, 0x34, 0x56, 0x80), packed)
  assert.equal(api.pack_rgbf(1, 0.5, 0, 0.5), pack(255, 128, 0, 128))
  assert.equal(api.hsl_pack(120, 1, 0.5), pack(0, 255, 0))
  assert.equal(api.mix_color(pack(255, 0, 0), pack(0, 0, 255), 0.5), pack(128, 0, 128))
})

test('color conversion helpers implement sRGB/linear and WCAG contrast', () => {
  close(api.srgb_to_linear(0), 0, 1e-12)
  close(api.srgb_to_linear(1), 1, 1e-12)
  close(api.srgb_to_linear(0.5), 0.21404114048223255, 1e-12)
  close(api.linear_to_srgb(api.srgb_to_linear(0.5)), 0.5, 1e-12)
  close(api.linear_to_srgb(0), 0, 1e-12)
  close(api.linear_to_srgb(1), 1, 1e-12)
  close(api.srgb_byte_to_linear(128), 0.21586050011389926, 1e-12)
  assert.equal(api.linear_to_srgb_byte(api.srgb_byte_to_linear(128)), 128)
  assert.equal(api.linear_to_srgb_byte(0.5), 188)

  close(api.relative_luminance(pack(0, 0, 0)), 0, 1e-12)
  close(api.relative_luminance(pack(255, 255, 255)), 1, 1e-12)
  close(api.color_luminance(pack(255, 255, 255)), 1, 1e-12)
  close(api.relative_luminance(pack(255, 0, 0)), 0.2126, 1e-9)
  close(api.relative_luminance(pack(0, 255, 0)), 0.7152, 1e-9)
  close(api.relative_luminance(pack(0, 0, 255)), 0.0722, 1e-9)

  close(api.contrast_ratio(pack(255, 255, 255), pack(0, 0, 0)), 21, 1e-9)
  close(api.contrast_ratio(pack(0, 0, 0), pack(255, 255, 255)), 21, 1e-9)
  close(api.contrast_ratio(pack(255, 255, 255), pack(255, 255, 255)), 1, 1e-9)
  // Red vs white is 3.998...; red vs black is 5.252...
  close(api.contrast_ratio(pack(255, 0, 0), pack(255, 255, 255)), 3.9984767707539985, 1e-6)
  close(api.contrast_ratio(pack(255, 0, 0), pack(0, 0, 0)), 5.252, 1e-3)
})

test('SVG transform parser composes translate/scale/rotate/skew/matrix', () => {
  let r = matrix('')
  assert.equal(r.ok, true)
  assert.deepEqual(r.m, [1, 0, 0, 1, 0, 0])

  r = matrix('translate(10)')
  assert.equal(r.ok, true)
  assert.deepEqual(r.m, [1, 0, 0, 1, 10, 0])
  r = matrix('translate(10, 20)')
  assert.deepEqual(r.m, [1, 0, 0, 1, 10, 20])
  r = matrix('translate(-5.5 2e1)')
  assert.deepEqual(r.m, [1, 0, 0, 1, -5.5, 20])

  r = matrix('scale(2)')
  assert.deepEqual(r.m, [2, 0, 0, 2, 0, 0])
  r = matrix('scale(2, -3)')
  assert.deepEqual(r.m, [2, 0, 0, -3, 0, 0])

  r = matrix('rotate(90)')
  assert.equal(r.ok, true)
  close(r.m[0], 0, 1e-12)
  close(r.m[1], 1, 1e-12)
  close(r.m[2], -1, 1e-12)
  close(r.m[3], 0, 1e-12)
  close(r.m[4], 0, 1e-12)
  close(r.m[5], 0, 1e-12)

  r = matrix('rotate(90, 10, 20)')
  assert.equal(r.ok, true)
  // The center point is invariant under rotation about itself.
  close(api.matrix_apply_x(10, 20), 10, 1e-9)
  close(api.matrix_apply_y(10, 20), 20, 1e-9)
  close(api.matrix_apply_x(20, 20), 10, 1e-9)
  close(api.matrix_apply_y(20, 20), 30, 1e-9)

  r = matrix('skewX(45)')
  assert.equal(r.ok, true)
  close(r.m[0], 1, 1e-12)
  close(r.m[1], 0, 1e-12)
  close(r.m[2], 1, 1e-12)
  close(r.m[3], 1, 1e-12)
  r = matrix('skewY(45)')
  assert.equal(r.ok, true)
  close(r.m[1], 1, 1e-12)
  close(r.m[2], 0, 1e-12)
  r = matrix('skewX(30deg)')
  assert.equal(r.ok, true)
  close(r.m[2], Math.tan(Math.PI / 6), 1e-12)

  r = matrix('matrix(1 2 3 4 5 6)')
  assert.deepEqual(r.m, [1, 2, 3, 4, 5, 6])

  // SVG post-multiplies transforms in order: translate(10,20) scale(2) rotate(90).
  r = matrix('translate(10,20), scale(2) rotate(90)')
  assert.equal(r.ok, true)
  close(r.m[0], 0, 1e-12)
  close(r.m[1], 2, 1e-12)
  close(r.m[2], -2, 1e-12)
  close(r.m[3], 0, 1e-12)
  close(r.m[4], 10, 1e-12)
  close(r.m[5], 20, 1e-12)
  close(api.transform_x('translate(10,20), scale(2) rotate(90)', 1, 0), 10, 1e-9)
  close(api.transform_y('translate(10,20), scale(2) rotate(90)', 1, 0), 22, 1e-9)
  close(api.transform_x('translate(10 20) scale(2)', 3, 4), 16, 1e-9)
  close(api.transform_y('translate(10 20) scale(2)', 3, 4), 28, 1e-9)

  // Invalid transforms fail and reset the matrix to identity.
  for (const bad of ['translate(10', 'whirl(2)', 'translate(10) garbage', 'matrix(1,2,3)', 'scale()']) {
    const check = matrix(bad)
    assert.equal(check.ok, false, bad)
    assert.deepEqual(check.m, [1, 0, 0, 1, 0, 0], bad)
  }
})

test('2D affine matrix multiplication, inversion and point application', () => {
  assert.equal(api.matrix_determinant(1, 2, 3, 4), -2)

  // M1 = translate(10,20), M2 = scale(2,3); product applies M2 then M1.
  assert.equal(api.matrix_multiply(1, 0, 0, 1, 10, 20, 2, 0, 0, 3, 0, 0), true)
  let m = Array.from(floats().slice(0, 6))
  assert.deepEqual(m, [2, 0, 0, 3, 10, 20])
  close(api.matrix_apply_x(4, 5), 18, 1e-9)
  close(api.matrix_apply_y(4, 5), 35, 1e-9)

  // Invert affine transform with rotation/translation.
  api.matrix_multiply(
    0.5, 0.25, -0.75, 1.5, 7, -3,
    2, -1, 1.5, 3, 4, 5,
  )
  const before = Array.from(floats().slice(0, 6))
  const [a, b, c, d, e, f] = before
  // Capture a point under the forward matrix.
  const px = a * 4 + c * -2 + e
  const py = b * 4 + d * -2 + f
  assert.equal(api.matrix_invert(a, b, c, d, e, f), true)
  const inv = Array.from(floats().slice(0, 6))
  close(inv[0], d / (a * d - b * c), 1e-9)
  close(inv[1], -b / (a * d - b * c), 1e-9)
  close(inv[2], -c / (a * d - b * c), 1e-9)
  close(inv[3], a / (a * d - b * c), 1e-9)
  // Inverse maps the transformed point back to (4,-2).
  close(api.matrix_apply_x(px, py), 4, 1e-9)
  close(api.matrix_apply_y(px, py), -2, 1e-9)

  // Inverting twice recovers the original matrix.
  const [ia, ib, ic, id, ie, iff] = inv
  assert.equal(api.matrix_invert(ia, ib, ic, id, ie, iff), true)
  const back = Array.from(floats().slice(0, 6))
  for (let i = 0; i < 6; i++) close(back[i], before[i], 1e-9)

  // Singular matrices fail and reset to identity.
  assert.equal(api.matrix_invert(1, 2, 2, 4, 0, 0), false)
  assert.deepEqual(Array.from(floats().slice(0, 6)), [1, 0, 0, 1, 0, 0])

  assert.equal(api.matrix_identity(), true)
  assert.deepEqual(Array.from(floats().slice(0, 6)), [1, 0, 0, 1, 0, 0])
})
