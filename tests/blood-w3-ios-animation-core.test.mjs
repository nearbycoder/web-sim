import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { composeAffine, decomposeAffine } from '../runtime/ios/animation.mjs'
import makeAnimationCore from '../runtime/wasm/ios-animation-core.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const abi = JSON.parse(readFileSync(resolve(root, 'blood/ios-animation-core/abi.json'), 'utf8'))
const core = makeAnimationCore({})

function floats() {
  return new Float64Array(core.cells.buffer, core.cells.byteOffset, core.cells.length)
}

function close(actual, expected, eps = 1e-9, label = '') {
  assert.ok(Math.abs(actual - expected) <= eps,
    `${label} expected ${expected}, got ${actual} (eps ${eps})`)
}

test('ios-animation-core is a zero-unsafe, zero-import pure Blood Wasm package', () => {
  const source = readFileSync(resolve(root, 'blood/ios-animation-core/src/lib.blood'), 'utf8')
  const pkg = readFileSync(resolve(root, 'blood/ios-animation-core/package.blood'), 'utf8')
  const generated = readFileSync(resolve(root, 'runtime/wasm/ios-animation-core.mjs'), 'utf8')
  assert.equal(abi.name, 'ios-animation-core')
  assert.equal(abi.imports.length, 0)
  assert.equal(abi.ws.kind, 'cells')
  assert.ok(abi.ws.count >= 64)
  assert.ok(abi.exports.length >= 35)
  assert.ok(!/std\.Unsafe|\bextern\b|\bstatic\b/.test(source),
    'must stay zero-unsafe with no externs or static globals')
  assert.ok(!/\blet\s+mut\b/.test(source), 'Blood v0.0.22 uses mutable let, never let mut')
  assert.ok(!/ld_flags/.test(pkg), 'pure package must not request wasm-only ld_flags')
  assert.match(generated, /"imports":\[\]/)
  assert.equal(core.blood, true)
  for (const name of [
    'timing_curve', 'cubic_bezier', 'ease', 'spring_response', 'spring_duration',
    'map_time', 'interpolate_number', 'interpolate_point', 'interpolate_size',
    'interpolate_rect', 'interpolate_color', 'interpolate_transform2d',
    'interpolate_transform3d', 'decompose_affine', 'compose_affine',
    'transform3d_make_rotation', 'parse_color_rgba',
  ]) {
    assert.equal(typeof core[name], 'function', `missing export ${name}`)
  }
})

test('timing curves and cubic-bezier Newton solver match CoreAnimation curves', () => {
  core.timing_curve('easeInEaseOut')
  let f = floats()
  assert.deepEqual(Array.from(f.slice(0, 4)), [0.42, 0, 0.58, 1])
  core.timing_curve('linear')
  f = floats()
  assert.deepEqual(Array.from(f.slice(0, 4)), [0, 0, 1, 1])
  core.timing_curve('easeIn')
  f = floats()
  assert.deepEqual(Array.from(f.slice(0, 4)), [0.42, 0, 1, 1])
  core.timing_curve('easeOut')
  f = floats()
  assert.deepEqual(Array.from(f.slice(0, 4)), [0, 0, 0.58, 1])
  core.timing_curve('kCAMediaTimingFunctionDefault')
  f = floats()
  assert.deepEqual(Array.from(f.slice(0, 4)), [0.25, 0.1, 0.25, 1])

  close(core.linear(0.25), 0.25, 1e-12)
  close(core.ease_in(0.5), core.cubic_bezier(0.5, 0.42, 0, 1, 1), 1e-12)
  close(core.ease_out(0.5), core.timing_apply('easeOut', 0.5), 1e-12)
  close(core.ease_in_out(0.5), 0.5, 1e-5)
  close(core.ease(3, 0.25), core.ease_in_out(0.25), 1e-12)
  close(core.solve_cubic_bezier(0.5, 0.42, 0, 0.58, 1), core.timing_solve(0.5, 0.42, 0, 0.58, 1), 1e-12)

  // Stationary tangent x(u) = u^3 with unbounded y controls.
  for (const [x, u] of [[0.001, 0.1], [0.125, 0.5], [0.729, 0.9]]) {
    const y = 6 * (1 - u) ** 2 * u - 3 * (1 - u) * u ** 2 + u ** 3
    close(core.cubic_bezier(x, 0, 2, 0, -1), y, 2e-4, `x=${x}`)
  }
  assert.equal(core.cubic_bezier(-0.5, 0.42, 0, 0.58, 1), -0.5)
  assert.equal(core.cubic_bezier(1.5, 0.42, 0, 0.58, 1), 1.5)

  assert.equal(core.sprite_ease(0, 0.5), 0.5)
  assert.equal(core.sprite_ease(1, 0.5), 0.25)
  assert.equal(core.sprite_ease(2, 0.5), 0.75)
  assert.equal(core.sprite_ease(3, 0.25), 0.125)
  assert.equal(core.sprite_ease(3, 0.75), 0.875)
})

test('damped harmonic spring solver covers all damping regimes and UIView plans', () => {
  const velocity = -1.25
  for (const damping of [6, 20, 34]) {
    for (const t of [0, 1 / 120, 0.125, 0.31, 0.95]) {
      const decay = damping / 2
      const w = Math.sqrt(Math.abs(100 - decay ** 2))
      const c = decay < 10 ? Math.cos(w * t)
        : decay === 10 ? 1 : (Math.exp(w * t) + Math.exp(-w * t)) / 2
      const s = w === 0 ? t
        : decay < 10 ? Math.sin(w * t) / w : (Math.exp(w * t) - Math.exp(-w * t)) / (2 * w)
      const expected = 1 + Math.exp(-decay * t) * (-c + (velocity - decay) * s)
      const actual = core.spring_sample(10, 20, 1, 100, damping, velocity, 1, t)
      close(actual, 10 + 10 * expected, 1e-10, `damping=${damping} t=${t}`)
      close(core.spring_response(t, 1, 100, damping, velocity), expected, 1e-10)
    }
  }
  assert.equal(core.spring_sample(10, 20, 1, 100, 6, velocity, 1, 0), 10)
  assert.equal(core.spring_sample(10, 20, 1, 100, 6, velocity, 1, 1), 20)
  assert.equal(core.spring_response(0.125, 1, 100, 6, velocity),
    core.damped_spring(0.125, 1, 100, 6, velocity))
  assert.equal(core.solve_spring(0.125, 1, 100, 6, velocity),
    core.spring_response(0.125, 1, 100, 6, velocity))

  const settling = core.spring_duration(2, 200, 8, 5)
  assert.ok(settling > 0.3 && settling < 4, `settling=${settling}`)
  assert.ok(core.spring_duration(1, 100, 0, 0) >= 0.05)
  assert.equal(core.spring_parameters(1, 100, 6, 0), 0)
  let f = floats()
  close(f[0], 10, 1e-12)
  close(f[1], 0.3, 1e-12)
  assert.equal(core.spring_parameters(1, 100, 20, 0), 1)
  assert.equal(core.spring_parameters(1, 100, 34, 0), 2)
  close(f[1], 1.7, 1e-12)

  core.uiview_spring_plan(1, 0.25, 1)
  f = floats()
  close(f[0], 1, 1e-12)
  close(f[1], 0.25, 1e-12)
  close(f[2], 1, 1e-12)
  close(f[4], 16, 1e-12)
  close(f[5], 8, 1e-12)
  core.uiview_spring_plan(0.01, -2, 5)
  f = floats()
  close(f[0], 0.01, 1e-12)
  assert.equal(f[1], 0)
  close(f[2], 2, 1e-12)
})

test('fill mode, repeat, reverse and autoreverse time mapping', () => {
  close(core.repeat_phase(0.3, 0.125), 0.05, 1e-12)
  close(core.repeat_phase(2.25, 1), 0.25, 1e-12)
  assert.equal(core.fill_mode_code('removed'), 0)
  assert.equal(core.fill_mode_code('backwards'), 1)
  assert.equal(core.fill_mode_code('forwards'), 2)
  assert.equal(core.fill_mode_code('both'), 3)
  assert.equal(core.fill_mode_code('kCAFillModeBoth'), 3)

  let flags = core.map_time(0, 1, 1, 1, 0, 0, 0, false, 0)
  assert.equal(flags & 2, 0)
  assert.equal(flags & 4, 4)
  let f = floats()
  assert.equal(f[2], 0)

  flags = core.map_time_named(0, 1, 1, 1, 0, 0, 0, false, 'backwards')
  assert.equal(flags & 2, 2)
  assert.equal(flags & 1, 0)
  assert.equal(f[2], 0)

  flags = core.map_time(1.25, 1, 1, 1, 0, 0, 0, false, 0)
  assert.equal(flags, 2)
  close(f[1], 0.25, 1e-12)
  close(f[2], 0.25, 1e-12)

  flags = core.map_time(1, 1, 1, 2, 0.5, 0, 0, false, 0)
  close(f[2], 0.5, 1e-12)

  flags = core.map_time(0.75, 0, 0.5, 1, 0, 3, 0, false, 0)
  assert.equal(flags, 2)
  close(f[2], 0.5, 1e-12)
  close(f[4], 1.5, 1e-12)

  flags = core.map_time(2.5, 0, 1, 1, 0, 0, 2.75, false, 0)
  assert.equal(flags, 2)
  close(f[2], 0.5, 1e-12)
  flags = core.map_time(2.75, 0, 1, 1, 0, 0, 2.75, false, 0)
  assert.equal(flags, 3)
  close(f[2], 1, 1e-12)

  flags = core.map_time(1.5, 0, 1, 1, 0, 0, 0, true, 0)
  assert.equal(flags, 2)
  close(f[1], 0.5, 1e-12)
  close(f[2], 0.5, 1e-12)
  flags = core.map_time(2, 0, 1, 1, 0, 0, 0, true, 0)
  assert.equal(flags, 3)
  close(f[1], 1, 1e-12)
  assert.equal(f[2], 0)

  flags = core.map_time(1, 1, 0, 1, 0, 0, 0, true, 0)
  assert.equal(flags, 3)
  assert.equal(f[2], 1)
})

test('scalar, point, size, rect, color and 2D/3D transform interpolation', () => {
  assert.equal(core.interpolate_number(10, 20, 0.25), 12.5)
  assert.equal(core.lerp(-2, 2, 0.5), 0)

  core.interpolate_point(1, 2, 5, 6, 0.5)
  let f = floats()
  assert.deepEqual(Array.from(f.slice(0, 2)), [3, 4])

  core.interpolate_size(10, 20, 30, 40, 0.25)
  assert.deepEqual(Array.from(f.slice(0, 2)), [15, 25])

  core.interpolate_rect(0, 10, 20, 30, 10, 20, 40, 50, 0.5)
  assert.deepEqual(Array.from(f.slice(0, 4)), [5, 15, 30, 40])

  core.interpolate_color(255, 0, 0, 1, 0, 0, 255, 0.5, 0.5)
  assert.deepEqual(Array.from(f.slice(0, 4)), [127.5, 0, 127.5, 0.75])

  core.interpolate_value(4, 0, 0, 10, 20, 10, 20, 30, 40, 0.5)
  assert.deepEqual(Array.from(f.slice(0, 4)), [5, 10, 20, 30])
  core.interpolate_value(1, 0, 0, 0, 0, 10, 0, 0, 0, 0.25)
  assert.equal(f[0], 2.5)

  core.interpolate_transform2d(1, 0, 0, 1, 0, 0, 2, 0, 0, 2, 10, 20, 0.5)
  assert.deepEqual(Array.from(f.slice(0, 6)), [1.5, 0, 0, 1.5, 5, 10])

  const target = composeAffine({ sx: 3, sy: 1, rot: 1, tx: 10, ty: 20 })
  core.interpolate_transform2d_decomposed(1, 0, 0, 1, 0, 0,
    target[0], target[1], target[2], target[3], target[4], target[5], 0.5)
  const c = Math.cos(0.5), s = Math.sin(0.5)
  const mid = Array.from(f.slice(0, 6))
  close(mid[0], c * 2, 1e-12)
  close(mid[1], s * 2, 1e-12)
  close(mid[2], -s, 1e-12)
  close(mid[3], c, 1e-12)
  close(mid[4], 5, 1e-12)
  close(mid[5], 10, 1e-12)

  core.transform3d_make_rotation(Math.PI / 2, 0, 0, 1)
  const rot = Array.from(f.slice(0, 16))
  for (const [i, v] of rot.entries()) {
    const expected = [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1][i]
    close(v, expected, 1e-12, `rot[${i}]`)
  }
  core.transform3d_make_rotation(0.7, 0, 0, 0)
  assert.deepEqual(Array.from(f.slice(0, 16)), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
})

test('affine decomposition, composition and 3D matrix helpers', () => {
  const m = composeAffine({ sx: 2, sy: 3, rot: 0.5, tx: 10, ty: -5 })
  const d = decomposeAffine(m)
  close(d.sx, 2, 1e-12)
  close(d.sy, 3, 1e-12)
  close(d.rot, 0.5, 1e-12)
  close(d.tx, 10, 1e-12)
  close(d.ty, -5, 1e-12)
  assert.deepEqual(composeAffine({}).map(v => v === 0 ? 0 : v), [1, 0, 0, 1, 0, 0])
  const neg = decomposeAffine([1, 0, 0, -2, 0, 0])
  assert.equal(neg.sx, 1)
  assert.equal(neg.sy, -2)
  assert.equal(neg.rot, 0)

  core.transform3d_make_scale(2, 3, 4)
  let f = floats()
  assert.equal(f[0], 2)
  assert.equal(f[5], 3)
  assert.equal(f[10], 4)
  assert.equal(f[15], 1)

  core.transform3d_make_translation(7, 8, 9)
  assert.deepEqual([f[12], f[13], f[14], f[0], f[15]], [7, 8, 9, 1, 1])

  core.transform3d_make_affine(2, 0, 0, 3, 10, 20)
  const matrix = Array.from(f.slice(0, 16))
  assert.equal(core.transform3d_is_identity(...matrix), false)
  core.transform3d_get_affine(...matrix)
  assert.deepEqual(Array.from(f.slice(0, 6)), [2, 0, 0, 3, 10, 20])

  core.transform3d_identity()
  assert.equal(core.transform3d_is_identity(...Array.from(f.slice(0, 16))), true)
  core.interpolate_transform3d(
    1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
    1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 20, 30, 1, 0.5,
  )
  assert.deepEqual([f[12], f[13], f[14], f[0]], [5, 10, 15, 1])
})

test('CSS color parsing handles hex and rgb/rgba forms', () => {
  assert.equal(core.parse_color_rgba('#ff0000'), true)
  let f = floats()
  assert.deepEqual(Array.from(f.slice(0, 4)), [255, 0, 0, 1])
  assert.equal(core.parse_color_rgba('#12345678'), true)
  assert.deepEqual(Array.from(f.slice(0, 4)), [18, 52, 86, 120 / 255])
  assert.equal(core.parse_color_rgba('rgba(1,2,3,0.5)'), true)
  assert.deepEqual(Array.from(f.slice(0, 4)), [1, 2, 3, 0.5])
  assert.equal(core.parse_color_rgba(' RGB( 255 , 128 , 0 ) '), true)
  assert.deepEqual(Array.from(f.slice(0, 4)), [255, 128, 0, 1])
  assert.equal(core.parse_color_rgba('rgb(1,2,3,0.25)'), true)
  assert.equal(f[3], 0.25)
  for (const bad of ['', '#12345', '#gggggg', 'rgb', 'rgb(1,2)', 'rgba(1,2,3,0.5,6)', 'not-a-color']) {
    assert.equal(core.parse_color_rgba(bad), false, bad)
  }
})

test('runtime animation module delegates pure math to the Blood core', () => {
  const source = readFileSync(resolve(root, 'runtime/ios/animation.mjs'), 'utf8')
  assert.match(source, /import createAnimationCore from '\.\.\/wasm\/ios-animation-core\.mjs'/)
  assert.match(source, /animationCore\.decompose_affine/)
  assert.match(source, /animationCore\.compose_affine/)
  assert.match(source, /animationCore\.timing_curve/)
  assert.match(source, /animationCore\.transform3d_make_rotation/)
  assert.match(source, /animationCore\.parse_color_rgba/)
  assert.ok(!/Math\.hypot/.test(source), 'affine decomposition moved to Blood')

  const decomposed = decomposeAffine([2, 0, 0, 3, 4, 5])
  assert.deepEqual(decomposed, { sx: 2, sy: 3, rot: 0, tx: 4, ty: 5 })
  const composed = composeAffine({ sx: 2, sy: 3, rot: 0, tx: 4, ty: 5 })
  assert.deepEqual(composed.map(v => v === 0 ? 0 : v), [2, 0, 0, 3, 4, 5])
})
