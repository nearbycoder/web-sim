import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeSceneCore from '../runtime/wasm/web-ios-scene-core.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const abi = JSON.parse(readFileSync(resolve(root, 'blood/web-ios-scene-core/abi.json'), 'utf8'))
const core = makeSceneCore({})

function floats() {
  return new Float64Array(core.cells.buffer, core.cells.byteOffset, core.cells.length)
}

function close(actual, expected, eps = 1e-9, label = '') {
  assert.ok(Math.abs(actual - expected) <= eps,
    `${label} expected ${expected}, got ${actual} (eps ${eps})`)
}

test('web-ios-scene-core is a zero-unsafe, zero-import pure Blood Wasm package', () => {
  const source = readFileSync(resolve(root, 'blood/web-ios-scene-core/src/lib.blood'), 'utf8')
  const tests = readFileSync(resolve(root, 'blood/web-ios-scene-core/src/lib_tests.blood'), 'utf8')
  const pkg = readFileSync(resolve(root, 'blood/web-ios-scene-core/package.blood'), 'utf8')
  const generated = readFileSync(resolve(root, 'runtime/wasm/web-ios-scene-core.mjs'), 'utf8')
  assert.equal(abi.name, 'web-ios-scene-core')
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
  assert.ok(/test\s+"/.test(tests), 'native Blood tests are present')
  for (const name of [
    'rect_visible', 'scene_cull', 'cull_rect', 'cull_rect_margin', 'visible_fraction',
    'clip_rect', 'dirty_union', 'dirty_intersect',
    'clamp_corner_radius', 'clamp_radius', 'resolve_corner_radius', 'rounded_rect_contains',
    'clip_geometry', 'mask_geometry', 'shadow_geometry', 'shadow_bounds',
    'gradient_geometry', 'linear_gradient_geometry',
    'hit_test_point', 'hit_priority', 'hit_test_priority', 'hit_test_list',
  ]) {
    assert.equal(typeof core[name], 'function', `missing export ${name}`)
  }
})

test('scene culling and dirty-rect union/intersection clarify the visible region', () => {
  assert.equal(core.rect_visible(10, 10, 100, 50, 0, 0, 200, 200), true)
  assert.equal(core.rect_visible(200, 0, 10, 10, 0, 0, 200, 200), false)
  assert.equal(core.scene_cull(190, 190, 20, 20, 0, 0, 200, 200), true)
  assert.equal(core.cull_rect_margin(-11, 0, 11, 10, 0, 0, 100, 100, 12), true)
  assert.equal(core.cull_rect_fixed(500, 500, 1000, 1000, 0, 0, 1000000, 1000000), true)
  close(core.visible_fraction(0, 0, 100, 100, 50, 0, 100, 100), 0.5, 1e-12)

  assert.equal(core.clip_rect(0, 0, 100, 100, 50, 25, 100, 100), true)
  let f = floats()
  assert.deepEqual(Array.from(f.slice(0, 4)), [50, 25, 50, 75])

  assert.equal(core.dirty_union(0, 0, 10, 20, 20, 10, 30, 40), true)
  assert.deepEqual(Array.from(f.slice(0, 4)), [0, 0, 50, 50])
  close(core.dirty_union_area(0, 0, 10, 20, 20, 10, 30, 40), 2500, 1e-12)

  // An empty dirty rect leaves the non-empty operand untouched.
  assert.equal(core.dirty_union(0, 0, 0, 0, 7, 8, 9, 10), true)
  assert.deepEqual(Array.from(f.slice(0, 4)), [7, 8, 9, 10])
  assert.equal(core.dirty_intersect(0, 0, 10, 10, 2, 3, 4, 5), true)
  assert.deepEqual(Array.from(f.slice(0, 4)), [2, 3, 4, 5])
  assert.equal(core.dirty_intersect(0, 0, 10, 10, 10, 0, 5, 5), false)
  assert.equal(core.dirty_union(0, 0, 0, 0, 0, 0, 0, 0), false)
})

test('rounded corner radius clamping and containment match Canvas geometry', () => {
  assert.equal(core.clamp_corner_radius(80, 100, 40), 20)
  assert.equal(core.clamp_radius(10, 100, 100), 10)
  assert.equal(core.resolve_corner_radius(-5, 100, 40), 0)
  assert.equal(core.clamp_corner_radius_fixed(80000, 100000, 40000), 20000)
  assert.equal(core.inset_corner_radius(12, 100, 100, 0.5), 11.5)
  assert.equal(core.rounded_rect_contains(0.5, 0.5, 0, 0, 20, 20, 10), false)
  assert.equal(core.rounded_rect_contains(10, 0.5, 0, 0, 20, 20, 10), true)
  assert.equal(core.rounded_rect_contains(10, 10, 0, 0, 20, 20, 10), true)
  assert.equal(core.rounded_rect_contains(19.7, 19.7, 0, 0, 20, 20, 10), false)
})

test('clip, mask, shadow and gradient geometry write the expected workspace cells', () => {
  assert.equal(core.clip_geometry(10, 20, 80, 60, 40), true)
  let f = floats()
  assert.deepEqual(Array.from(f.slice(0, 6)), [10, 20, 80, 60, 30, 1])
  assert.equal(core.clip_geometry(0, 0, 0, 10, 5), false)
  assert.deepEqual(Array.from(f.slice(0, 6)), [0, 0, 0, 0, 0, 0])

  assert.equal(core.mask_geometry(5, 6, 100, 80, 200, 400, 800), true)
  assert.deepEqual(Array.from(f.slice(0, 4)), [-400, -800, 1200, 2400])
  assert.equal(f[4], 5)
  assert.equal(f[8], 40)
  assert.equal(f[9], 1)

  assert.equal(core.shadow_geometry(12, 0, 4, 2), true)
  assert.deepEqual(Array.from(f.slice(0, 4)), [24, 0, 8, 44])
  assert.equal(core.shadow_extent(12, 0, 4, 2), 44)
  assert.equal(core.shadow_bounds(10, 20, 100, 50, 10, 0, 4, 2), true)
  assert.deepEqual(Array.from(f.slice(0, 4)), [-10, 8, 140, 90])

  assert.equal(core.gradient_geometry(10, 20, 100, 50, 40, 0), true)
  assert.deepEqual(Array.from(f.slice(0, 9)), [10, 20, 10, 70, 10, 20, 100, 50, 25])
  assert.equal(core.gradient_geometry(10, 20, 100, 50, 40, 1), true)
  assert.deepEqual(Array.from(f.slice(0, 4)), [10, 20, 110, 20])
  assert.equal(core.gradient_geometry(10, 20, 100, 50, 40, 2), true)
  assert.deepEqual(Array.from(f.slice(0, 4)), [10, 20, 110, 70])
  assert.equal(core.linear_gradient_geometry(5, 6, 20, 10, 3, 5, 6, 15, 16), true)
  assert.deepEqual(Array.from(f.slice(0, 9)), [5, 6, 15, 16, 5, 6, 20, 10, 3])
})

test('hit-test priority, expansion and topmost list selection follow paint order', () => {
  assert.equal(core.hit_test_point(5, 5, 0, 0, 10, 10), true)
  assert.equal(core.hit_test_point(10, 5, 0, 0, 10, 10), false)
  assert.equal(core.hit_test_inclusive(10, 10, 0, 0, 10, 10), true)
  assert.equal(core.hit_test_fixed(500, 500, 0, 0, 1000, 1000), true)
  assert.equal(core.hit_order(2, 3), 3)
  assert.equal(core.hit_order(3, 3), 0)
  assert.equal(core.hit_priority(2, 3, 0), 3)
  assert.equal(core.hit_priority(2, 3, 1), -1)
  assert.equal(core.hit_priority(2, 3, 2), -1)
  assert.equal(core.hit_priority_flags(1, 3, 0), 2)
  assert.equal(core.hit_beats(3, 2), true)
  assert.equal(core.hit_pick(true, 2, 1), true)
  assert.equal(core.hit_test_priority(5, 5, 0, 0, 10, 10, 1, 4, 0), 2)
  assert.equal(core.hit_test_priority(15, 5, 0, 0, 10, 10, 1, 4, 0), -1)
  assert.equal(core.hit_test_layer(5, 5, 0, 0, 10, 10, 3, 4, 0), 4)

  assert.equal(core.hit_expand_rect(100, 100, 10, 20, 44, 44), true)
  let f = floats()
  assert.deepEqual(Array.from(f.slice(0, 4)), [83, 88, 44, 44])
  assert.equal(core.hit_test_expanded(84, 100, 100, 100, 10, 20, 44, 44), true)
  assert.equal(core.hit_test_expanded(80, 100, 100, 100, 10, 20, 44, 44), false)

  // Three overlapping rects; the last (topmost) wins.
  const rects = [
    0, 0, 100, 100,
    10, 10, 50, 50,
    20, 20, 30, 30,
  ]
  const cells = floats()
  rects.forEach((value, index) => { cells[index] = value })
  assert.equal(core.hit_test_list(25, 25, 3), 3)
  assert.equal(core.hit_test_list(15, 15, 3), 2)
  assert.equal(core.hit_test_list(5, 5, 3), 1)
  assert.equal(core.hit_test_list(150, 150, 3), 0)
  assert.equal(core.hit_test_list(25, 25, 2), 2)
  assert.equal(core.cell_count(), 256)
})

test('ios-scene and ios-draw delegate scene and paint geometry to the Blood core', () => {
  const scene = readFileSync(resolve(root, 'web/ios-scene.ts'), 'utf8')
  const draw = readFileSync(resolve(root, 'web/ios-draw.ts'), 'utf8')
  for (const [name, source, tokens] of [
    ['ios-scene', scene, ['web-ios-scene-core', 'cull_rect', 'clip_rect', 'dirty_union', 'dirty_intersect']],
    ['ios-draw', draw, ['web-ios-scene-core', 'clip_geometry', 'mask_geometry', 'shadow_geometry', 'gradient_geometry', 'clamp_corner_radius', 'hit_test_priority']],
  ]) {
    assert.match(source, /from '\.\.\/runtime\/wasm\/web-ios-scene-core\.mjs'/, `${name} imports core`)
    for (const token of tokens.slice(1)) {
      assert.match(source, new RegExp(token), `${name} uses ${token}`)
    }
  }
})
