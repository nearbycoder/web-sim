import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import makeListCore from '../runtime/wasm/web-ios-list-core.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pkgDir = resolve(root, 'blood/web-ios-list-core')
const fresh = () => makeListCore({})

const close = (actual, expected, epsilon = 1e-9, label = '') => {
  assert.ok(Math.abs(actual - expected) <= epsilon,
    `${label} expected ${expected}, got ${actual} (delta ${Math.abs(actual - expected)})`)
}

const readF64 = bits => {
  const view = new DataView(new ArrayBuffer(8))
  view.setBigUint64(0, BigInt(bits), true)
  return view.getFloat64(0, true)
}
const readI64 = bits => Number(BigInt.asIntN(64, BigInt(bits)))

function heightBytes(heights) {
  const bytes = new Uint8Array(heights.length * 8)
  const view = new DataView(bytes.buffer)
  heights.forEach((height, index) => view.setBigInt64(index * 8, BigInt(height), true))
  return bytes
}

// Reference implementations from web/ios-scroll.ts and web/ios-gestures.ts.
const DECEL = 0.998
const STOP = 8
function stepDecelRef(velocity, dtSeconds, rate = DECEL) {
  if (Math.abs(velocity) < STOP) return { delta: 0, velocity: 0, active: false }
  const dt = Math.min(Math.max(dtSeconds, 0), 0.05)
  if (dt <= 0) return { delta: 0, velocity, active: true }
  const dtMs = dt * 1000
  const decay = Math.pow(rate, dtMs)
  const k = Math.log(rate) * 1000
  const delta = velocity * (decay - 1) / k
  const next = velocity * decay
  if (Math.abs(next) < STOP) return { delta, velocity: 0, active: false }
  return { delta, velocity: next, active: true }
}
function rubberBandRef(offset, dimension, coefficient = 0.55) {
  if (dimension <= 0 || offset === 0 || coefficient <= 0) return 0
  const sign = offset < 0 ? -1 : 1
  const x = Math.abs(offset)
  return sign * dimension * (1 - 1 / ((x * coefficient) / dimension + 1))
}

test('web-ios-list-core is a standalone zero-unsafe, zero-import, no-ld-flags Blood Wasm package', () => {
  assert.ok(existsSync(resolve(root, 'runtime/wasm/web-ios-list-core.mjs')), 'compile web-ios-list-core first')
  const abi = JSON.parse(readFileSync(resolve(pkgDir, 'abi.json'), 'utf8'))
  assert.equal(abi.name, 'web-ios-list-core')
  assert.equal(abi.ws.kind, 'cells')
  assert.equal(abi.ws.count, 256)
  assert.deepEqual(abi.imports, [])
  assert.ok(abi.exports.length >= 65, `expected broad pure export surface, got ${abi.exports.length}`)
  const names = new Set(abi.exports.map(item => item.name))
  for (const mandatory of [
    'list_row_height', 'list_row_offset', 'list_visible_range', 'list_content_height',
    'list_row_at_offset', 'list_reveal_offset', 'list_offsets_from_heights',
    'list_variable_visible_range', 'deceleration_step', 'step_deceleration',
    'deceleration_delta', 'deceleration_velocity', 'deceleration_active', 'fling_distance',
    'rubber_band', 'rubber_band_coeff', 'rubber_band_fixed', 'rubber_band_newton',
    'snap_to_bounds', 'scroll_snap_target', 'scroll_advance', 'overscroll_bounce',
    'scroll_apply_pan', 'scrollbar_geometry', 'scrollbar_thumb_geometry',
    'scrollbar_geometry_fixed', 'scrollbar_thumb_length', 'scrollbar_thumb_offset',
  ]) assert.ok(names.has(mandatory), `missing export ${mandatory}`)

  const packageSource = readFileSync(resolve(pkgDir, 'package.blood'), 'utf8')
  assert.ok(!/ld_flags/.test(packageSource), 'pure Wasm core must not declare wasm-only ld_flags')
  const source = readFileSync(resolve(pkgDir, 'src/lib.blood'), 'utf8')
  assert.ok(!/std\.Unsafe|\bextern\b/.test(source), 'must stay zero-unsafe with no externs')
  assert.ok(!/\blet\s+mut\b/.test(source), 'must not use let mut')
  assert.ok(!/^\s*static\b/m.test(source), 'must not use static globals')
  assert.ok(existsSync(resolve(pkgDir, 'src/lib_tests.blood')), 'must own native Blood tests')
  assert.ok(readFileSync(resolve(pkgDir, 'src/lib_tests.blood'), 'utf8').includes('test "'), 'native tests must exist')

  const generated = readFileSync(resolve(root, 'runtime/wasm/web-ios-list-core.mjs'), 'utf8')
  assert.match(generated, /Generated from blood\/web-ios-list-core\//)
  assert.match(generated, /"imports":\[\]/)
  const core = fresh()
  assert.equal(core.blood, true)
  assert.equal(core.list_cell_count(), 256)
  assert.ok(core.cells instanceof BigUint64Array)
  assert.equal(core.cells.length, 256)
})

test('uniform virtualized list metrics compute row heights, offsets, ranges and reveal targets', () => {
  const core = fresh()
  assert.equal(core.list_cell_count(), 256)
  assert.equal(core.row_height(50000, 10000), 60000)
  assert.equal(core.row_height(-50000, 10000), 10000)
  assert.equal(core.list_row_height(44000, 0), 44000)
  assert.equal(core.default_list_row_height(), 44000)
  assert.equal(core.swiftui_list_row_height(0, false, false, 0), 45000)
  assert.equal(core.swiftui_list_row_height(1, false, false, 2), 92000)
  assert.equal(core.swiftui_list_row_height(2, true, true, 0), 98000)
  assert.equal(core.swiftui_list_row_height(3, false, false, 2), 76000)
  assert.equal(core.swiftui_list_row_height(3, false, false, 1), 58000)

  assert.equal(core.list_row_span(50000, 1000), 51000)
  assert.equal(core.list_content_height(5, 50000, 1000, 40000, 20000), 314000)
  assert.equal(core.content_height(0, 50000, 1000, 40000, 20000), 60000)
  assert.equal(core.list_row_offset(0, 50000, 1000, 40000), 40000)
  assert.equal(core.row_offset(2, 50000, 1000, 40000), 142000)
  assert.equal(core.list_row_bottom(2, 50000, 1000, 40000), 192000)
  assert.equal(core.list_row_at_offset(39999, 50000, 1000, 40000, 5), 0)
  assert.equal(core.list_row_at_offset(91000, 50000, 1000, 40000, 5), 1)
  assert.equal(core.row_at_offset(999999, 50000, 1000, 40000, 5), 4)
  assert.equal(core.list_row_at_offset(0, 50000, 1000, 40000, 0), 0)

  const count = core.list_visible_range(5, 50000, 1000, 40000, 20000, 90000, 120000)
  assert.equal(count, 3)
  assert.equal(core.cells[0], 1n)
  assert.equal(core.cells[1], 4n)
  assert.equal(core.cells[2], 3n)
  assert.equal(readI64(core.cells[3]), 91000)
  assert.equal(readI64(core.cells[4]), 243000)
  assert.equal(readI64(core.cells[5]), 314000)
  assert.equal(readI64(core.cells[6]), 194000)
  assert.equal(readI64(core.cells[7]), 90000)
  assert.equal(core.visible_range(5, 50000, 1000, 40000, 20000, 90000, 120000), 3)
  assert.equal(core.visible_rows(5, 50000, 1000, 40000, 20000, 90000, 120000), 3)
  assert.equal(core.list_metrics(5, 50000, 1000, 40000, 20000, 90000, 120000), 3)
  assert.equal(core.list_visible_count(5, 50000, 1000, 40000, 20000, 90000, 120000), 3)

  // Past the bottom and negative overscroll clamp to valid rows.
  assert.equal(core.list_visible_range(5, 50000, 1000, 40000, 20000, 999999, 120000), 2)
  assert.equal(core.cells[0], 3n)
  assert.equal(core.cells[1], 5n)
  assert.equal(readI64(core.cells[7]), 194000)
  assert.equal(core.list_visible_range(5, 50000, 1000, 40000, 20000, -50000, 70000), 1)
  assert.equal(core.cells[0], 0n)
  assert.equal(readI64(core.cells[7]), 0)
  assert.equal(core.list_visible_range(0, 50000, 1000, 40000, 20000, 0, 100000), 0)
  assert.equal(core.list_visible_range(5, 0, 1000, 0, 0, 0, 100000), 0)

  assert.equal(core.list_reveal_offset(0, 120000, 170000, 120000, 314000), 50000)
  assert.equal(core.list_scroll_to_visible(100000, 40000, 90000, 120000, 314000), 40000)
  assert.equal(core.list_reveal_offset(100000, 120000, 170000, 120000, 314000), 100000)
})

test('variable-height list rows produce offsets, totals, binary-like lookup and visible ranges', () => {
  const core = fresh()
  const heights = heightBytes([50000, 90000, 30000, 60000, 44000])
  const total = core.list_offsets_from_heights(heights, 5, 1000, 40000, 20000)
  assert.equal(total, 338000)
  assert.deepEqual([0, 1, 2, 3, 4].map(i => readI64(core.cells[i])), [40000, 91000, 182000, 213000, 274000])
  assert.equal(core.list_prefix_offsets(heights, 5, 1000, 40000, 20000), 338000)
  assert.equal(core.list_offsets_total(heights, 5, 1000, 40000, 20000), 338000)
  assert.equal(core.list_offset_from_heights(heights, 5, 3, 1000, 40000), 213000)
  assert.equal(core.list_height_from_heights(heights, 1), 90000)
  assert.equal(core.list_index_at_offset(heights, 5, 0, 1000, 40000), 0)
  assert.equal(core.list_index_at_offset(heights, 5, 89999, 1000, 40000), 0)
  assert.equal(core.list_index_at_offset(heights, 5, 90000, 1000, 40000), 1)
  assert.equal(core.list_index_at_offset(heights, 5, 182000, 1000, 40000), 2)
  assert.equal(core.list_index_at_offset(heights, 5, 999999, 1000, 40000), 4)

  assert.equal(core.list_variable_visible_range(heights, 5, 1000, 40000, 20000, 80000, 120000), 3)
  assert.equal(core.cells[0], 0n)
  assert.equal(core.cells[1], 3n)
  assert.equal(core.cells[2], 3n)
  assert.equal(readI64(core.cells[3]), 40000)
  assert.equal(readI64(core.cells[4]), 212000)
  assert.equal(readI64(core.cells[5]), 338000)
  assert.equal(readI64(core.cells[6]), 218000)
  assert.equal(core.list_variable_visible_range(heights, 0, 1000, 40000, 20000, 0, 100000), 0)
})

test('inertial deceleration matches UIScrollView exponential decay and analytic fling distance', () => {
  const core = fresh()
  close(core.deceleration_rate(), 0.998, 1e-12)
  assert.equal(core.fling_min_velocity(), 60)
  assert.equal(core.fling_stop_velocity(), 8)
  assert.equal(core.max_fling_velocity(), 6000)

  for (const [velocity, dt, rate] of [
    [1000, 0.016, 0.998], [-2400, 0.008, 0.998], [500, 0.033, 0.998],
    [1000, 0.2, 0.998], [1000, 0, 0.998], [7.9, 0.016, 0.998], [100, 0.016, 1.5],
  ]) {
    const effectiveRate = rate > 0 && rate < 1 ? rate : 0.998
    const expected = stepDecelRef(velocity, dt, effectiveRate)
    const active = core.deceleration_step(velocity, dt, rate)
    assert.equal(active, expected.active, `active ${velocity},${dt}`)
    close(readF64(core.cells[0]), expected.delta, 1e-9, `delta ${velocity},${dt}`)
    close(readF64(core.cells[1]), expected.velocity, 1e-9, `velocity ${velocity},${dt}`)
    assert.equal(core.cells[2], expected.active ? 1n : 0n)
    assert.equal(core.step_deceleration(velocity, dt, rate), expected.active)
    assert.equal(core.decelerate(velocity, dt, rate), expected.active)
    assert.equal(core.inertial_step(velocity, dt, rate), expected.active)
    assert.equal(core.scroll_deceleration_step(velocity, dt, rate), expected.active)
    close(core.deceleration_delta(velocity, dt, rate), expected.delta, 1e-9)
    close(core.deceleration_velocity(velocity, dt, rate), expected.velocity, 1e-9)
    assert.equal(core.deceleration_active(velocity, dt, rate), expected.active)
  }
  const expected = stepDecelRef(1000, 0.016)
  assert.equal(core.scroll_deceleration_step_normal(1000, 0.016), expected.active)
  close(readF64(core.cells[1]), expected.velocity, 1e-9)
  assert.equal(core.deceleration_step(Number.NaN, 0.016, 0.998), false)

  // Frame-rate independent split of one 16ms frame into two 8ms frames.
  core.deceleration_step(1000, 0.008, 0.998)
  const halfVelocity = readF64(core.cells[1])
  const halfDelta = readF64(core.cells[0])
  core.deceleration_step(halfVelocity, 0.008, 0.998)
  close(halfDelta + readF64(core.cells[0]), expected.delta, 1e-9)
  close(readF64(core.cells[1]), expected.velocity, 1e-9)

  close(core.fling_distance(1200, 0.998), 1200 / -(Math.log(0.998) * 1000), 1e-9)
  close(core.deceleration_distance(-1200, 0.998), -1200 / -(Math.log(0.998) * 1000), 1e-9)
  close(core.fling_distance_normal(1200), 1200 / -(Math.log(0.998) * 1000), 1e-9)
  assert.equal(core.fling_distance(7, 0.998), 0)
})

test('rubber-band overscroll, snap-to-bounds, frame advance and pan geometry stay bounded', () => {
  const core = fresh()
  close(core.rubber_band_coefficient(), 0.55, 1e-12)
  for (const [offset, dimension] of [
    [0, 852], [120, 852], [-120, 852], [100, 600], [100000, 600], [0, 0], [10, -1],
  ]) {
    const expected = rubberBandRef(offset, dimension)
    close(core.rubber_band(offset, dimension), expected, 1e-9, `rubber ${offset},${dimension}`)
  }
  close(core.rubber_band_coeff(120, 852, 0.9), rubberBandRef(120, 852, 0.9), 1e-9)
  assert.equal(core.rubber_band_fixed(120000, 852000, 550), Math.floor(61.25490196078419 * 1000 + 0.5))
  assert.equal(core.rubber_band_points(120000, 852000), core.rubber_band_fixed(120000, 852000, 550))
  assert.equal(core.rubber_band_newton(22000), 9380)
  assert.equal(core.rubber_band_newton(100000), 20000)

  assert.equal(core.snap_to_bounds(150, 0, 400), 150)
  assert.equal(core.snap_to_bounds(-20, 0, 400), 0)
  assert.equal(core.snap_to_bounds(500, 0, 400), 400)
  assert.equal(core.snap_to_bounds_fixed(500, 400, 0), 400)
  assert.equal(core.snap_boundary_code(-1, 0, 400), 1)
  assert.equal(core.snap_boundary_code(401, 0, 400), 2)
  assert.equal(core.snap_boundary_code(10, 0, 400), 0)
  assert.equal(core.scroll_snap_target(300, 1200, 0, 400, 0.998), 400)
  assert.equal(core.scroll_snap_target(300, -1200, 0, 400, 0.998), 0)
  const inside = 100 + core.fling_distance(300, 0.998)
  close(core.scroll_snap_target(100, 300, 0, 10000, 0.998), inside, 1e-9)
  close(core.scroll_snap_target_normal(100, 300, 0, 10000), inside, 1e-9)
  close(core.snap_with_velocity(100, 300, 0, 10000, 0.998), inside, 1e-9)

  assert.equal(core.scroll_advance(100, 500, 0, 400, 0.016, 0.998), true)
  assert.ok(readF64(core.cells[0]) > 100 && readF64(core.cells[0]) < 400)
  assert.equal(core.cells[3], 1n)
  assert.equal(core.cells[4], 0n)
  assert.equal(core.scroll_advance(2, -500, 0, 400, 0.016, 0.998), false)
  assert.equal(readF64(core.cells[0]), 0)
  assert.equal(core.cells[4], 1n)
  assert.equal(core.scroll_advance(450, 0, 0, 400, 0.016, 0.998), false)
  assert.equal(readF64(core.cells[0]), 400)

  assert.equal(core.overscroll_bounce(200, 0, 400, 852, true), 0)
  close(core.overscroll_bounce(500, 0, 400, 852, true), rubberBandRef(100, 852), 1e-9)
  close(core.overscroll_bounce(-100, 0, 400, 852, true), rubberBandRef(-100, 852), 1e-9)
  assert.equal(core.overscroll_bounce(-100, 0, 400, 852, false), 0)
  assert.equal(core.overscroll_bounce_fixed(-100000, 0, 400000, 852000, false), 0)

  assert.equal(core.scroll_apply_pan(350, 0, 400, 150, 852, true), 400)
  close(readF64(core.cells[1]), rubberBandRef(100, 852), 1e-9)
  close(readF64(core.cells[2]), 100, 1e-9)
  assert.equal(core.cells[3], 2n)
  assert.equal(core.scroll_apply_pan_normal(100, 0, 400, 50, 852, true), 150)
  assert.equal(core.cells[3], 0n)
})

test('scrollbar thumb geometry matches proportion, minimum length and clamping rules', () => {
  const core = fresh()
  assert.equal(core.scrollbar_visible(1000, 500), true)
  assert.equal(core.scrollbar_visible(400, 500), false)
  assert.equal(core.scrollbar_max_offset(1000, 400), 600)
  assert.equal(core.scrollbar_thumb_length(1000, 500, 400, 36), 200)
  assert.equal(core.scrollbar_thumb_length_default(1000, 500, 400), 200)
  assert.equal(core.scrollbar_thumb_length(10000, 500, 400, 36), 36)
  assert.equal(core.scrollbar_thumb_offset(1000, 500, 300, 400, 36), 120)

  assert.equal(core.scrollbar_geometry(1000, 500, 300, 400, 36), 200)
  assert.equal(readF64(core.cells[0]), 120)
  assert.equal(readF64(core.cells[1]), 200)
  assert.equal(readF64(core.cells[2]), 320)
  close(readF64(core.cells[3]), 0.5)
  assert.equal(readF64(core.cells[4]), 500)
  assert.equal(readF64(core.cells[5]), 1)
  assert.equal(readF64(core.cells[6]), 200)
  close(readF64(core.cells[7]), 0.6)
  assert.equal(core.scrollbar_thumb_geometry(1000, 500, 300, 400, 36), 200)
  assert.equal(core.scrollbar_thumb_rect(1000, 500, 300, 400, 36), 200)
  assert.equal(core.scrollbar_indicator_geometry(1000, 500, 300, 400, 36), 200)

  core.scrollbar_geometry(10000, 500, 999999, 400, 36)
  assert.equal(readF64(core.cells[0]), 364)
  assert.equal(readF64(core.cells[1]), 36)
  assert.equal(readF64(core.cells[7]), 1)
  assert.equal(core.scrollbar_geometry(300, 500, 0, 400, 36), 400)
  assert.equal(readF64(core.cells[5]), 0)
  assert.equal(core.scrollbar_geometry(0, 500, 0, 400, 36), 0)
  assert.equal(core.scrollbar_geometry(1000, 500, 0, 0, 36), 0)

  assert.equal(core.scrollbar_geometry_fixed(1000000, 500000, 300000, 400000, 36000), 200000)
  assert.equal(readI64(core.cells[0]), 120000)
  assert.equal(readI64(core.cells[1]), 200000)
  assert.equal(readI64(core.cells[2]), 320000)
  assert.equal(readI64(core.cells[3]), 500)
  assert.equal(readI64(core.cells[4]), 500000)
  assert.equal(core.cells[5], 1n)
  assert.equal(readI64(core.cells[6]), 200000)
  assert.equal(readI64(core.cells[7]), 600)
  assert.equal(core.scrollbar_thumb_geometry_fixed(300000, 500000, 0, 400000, 36000), 400000)
  assert.equal(core.cells[5], 0n)
})

test('web/ios-list.ts and web/ios-scroll.ts import and expose the generated core without changing behavior', () => {
  const listSource = readFileSync(resolve(root, 'web/ios-list.ts'), 'utf8')
  const scrollSource = readFileSync(resolve(root, 'web/ios-scroll.ts'), 'utf8')
  assert.match(listSource, /from '\.\.\/runtime\/wasm\/web-ios-list-core\.mjs'/)
  assert.match(scrollSource, /from '\.\.\/runtime\/wasm\/web-ios-list-core\.mjs'/)
  assert.match(listSource, /makeListCore\(\{\}\)/)
  assert.match(scrollSource, /makeListCore\(\{\}\)/)
  assert.ok(listSource.includes('list_visible_range'))
  assert.ok(scrollSource.includes('overscroll_bounce'))
  assert.ok(scrollSource.includes('deceleration_step'))
  assert.ok(scrollSource.includes('scrollbar_geometry'))

  const { outputFiles } = buildSync({
    stdin: {
      contents: `
        export { IOSScroll, rubberBand, rubberBandFixed, stepDeceleration, flingDistance,
          snapToBounds, scrollSnapTarget, scrollbarGeometry, scrollbarThumb,
          scrollbarThumbLength, scrollbarThumbOffset, webListScrollCore } from './web/ios-scroll'
        export { rowHeight, listRowHeight, rowOffset, listRowOffset, visibleRange,
          listVisibleRange, visibleRows, listContentHeight, contentHeight, revealOffset,
          listRevealOffset, listOffsetsFromHeights, webListCore } from './web/ios-list'
      `,
      resolveDir: root,
    },
    bundle: true,
    format: 'iife',
    globalName: 'w4',
    write: false,
  })
  const realm = {
    Path2D: class { constructor(path) { this.path = path } },
    clearTimeout,
    Image: class { complete = true; naturalWidth = 96 },
  }
  runInNewContext(outputFiles[0].text, realm)
  const ui = realm.w4
  assert.equal(ui.webListCore.blood, true)
  assert.equal(ui.webListScrollCore.blood, true)

  close(ui.rubberBand(120, 852), rubberBandRef(120, 852), 1e-9)
  close(ui.rubberBand(-120, 852), rubberBandRef(-120, 852), 1e-9)
  assert.equal(ui.rubberBandFixed(120000, 852000), 61255)
  assert.equal(ui.stepDeceleration(7, 0.016).active, false)
  for (const [velocity, dt] of [[1000, 0.016], [-500, 0.033], [200, 0]]) {
    const actual = ui.stepDeceleration(velocity, dt)
    const expected = stepDecelRef(velocity, dt)
    assert.equal(actual.active, expected.active)
    close(actual.delta, expected.delta, 1e-9)
    close(actual.velocity, expected.velocity, 1e-9)
  }
  close(ui.flingDistance(1200), 1200 / -(Math.log(0.998) * 1000), 1e-9)
  assert.equal(ui.snapToBounds(-20, 0, 400), 0)
  assert.equal(ui.snapToBounds(500, 0, 400), 400)
  assert.equal(ui.scrollSnapTarget(300, 1200, 0, 400), 400)

  const thumb = ui.scrollbarGeometry(1000, 500, 300, 400)
  assert.equal(thumb.start, 120)
  assert.equal(thumb.length, 200)
  assert.equal(thumb.end, 320)
  assert.equal(thumb.ratio, 0.5)
  assert.equal(thumb.maxOffset, 500)
  assert.equal(thumb.visible, true)
  assert.equal(thumb.travel, 200)
  close(thumb.progress, 0.6)
  assert.deepEqual({ ...ui.scrollbarThumb(300, 500, 0, 400) }, {
    start: 0, length: 400, end: 400, ratio: 1, maxOffset: 0,
    visible: false, travel: 0, progress: 0,
  })
  assert.equal(ui.scrollbarThumbLength(10000, 500, 400), 36)
  assert.equal(ui.scrollbarThumbOffset(1000, 500, 300, 400), 120)

  assert.equal(ui.rowHeight(50, 10), 60)
  assert.equal(ui.listRowHeight(44), 44)
  assert.equal(ui.rowOffset(2, 50, 1, 40), 142)
  assert.equal(ui.listRowOffset(2, 50, 1, 40), 142)
  assert.equal(ui.listContentHeight(5, 50, 1, 40, 20), 314)
  assert.equal(ui.contentHeight(5, 50, 1, 40, 20), 314)
  const range = ui.visibleRange(5, 50, 1, 40, 20, 90, 120)
  assert.equal(range.first, 1)
  assert.equal(range.end, 4)
  assert.equal(range.count, 3)
  assert.equal(range.firstTop, 91)
  assert.equal(range.lastBottom, 243)
  assert.equal(range.total, 314)
  assert.equal(range.maxOffset, 194)
  assert.equal(range.offset, 90)
  assert.deepEqual(ui.listVisibleRange(5, 50, 1, 40, 20, 90, 120), range)
  assert.deepEqual(ui.visibleRows(5, 50, 1, 40, 20, 90, 120), range)
  assert.equal(ui.revealOffset(0, 120, 170, 120, 314), 50)
  assert.equal(ui.listRevealOffset(100, 40, 90, 120, 314), 40)
  const offsetsResult = ui.listOffsetsFromHeights([50, 90, 30, 60, 44], 1, 40, 20)
  assert.deepEqual({ offsets: [...offsetsResult.offsets], total: offsetsResult.total }, {
    offsets: [40, 91, 182, 213, 274], total: 338,
  })

  // Live IOSScroll behavior remains unchanged while using the Blood bounce core.
  const scrolls = new ui.IOSScroll()
  const display = { width: 393, height: 852, left: 0, right: 0, top: 59, bottom: 34, px: 1, py: 1, scale: 1 }
  scrolls.update({ tree: [{ type: 'List', elements: [] }], colors: [] }, display)
  scrolls.limit('content', 400)
  scrolls.pan(150, { bounce: true, dimension: 852, allowTopBounce: true })
  assert.equal(scrolls.position(), 150)
  assert.equal(scrolls.bounce, 0)
  scrolls.pan(500, { bounce: true, dimension: 852, allowTopBounce: true })
  assert.equal(scrolls.position(), 400)
  close(scrolls.bounce, rubberBandRef(100, 852), 1e-9)
  scrolls.pan(-100, { bounce: true, dimension: 852, allowTopBounce: true })
  assert.equal(scrolls.position(), 0)
  close(scrolls.bounce, rubberBandRef(-100, 852), 1e-9)
  scrolls.pan(-100, { bounce: true, dimension: 852, allowTopBounce: false })
  assert.equal(scrolls.bounce, 0)
  scrolls.pan(350)
  assert.equal(scrolls.position(), 350)
  assert.equal(scrolls.bounce, 0)
})
