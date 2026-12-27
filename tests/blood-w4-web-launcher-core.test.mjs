import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeWebLauncherCore from '../runtime/wasm/web-launcher-core.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const fresh = () => makeWebLauncherCore({})
const core = fresh()
const abi = JSON.parse(readFileSync(resolve(root, 'blood/web-launcher-core/abi.json'), 'utf8'))
const source = readFileSync(resolve(root, 'blood/web-launcher-core/src/lib.blood'), 'utf8')
const bloodTests = readFileSync(resolve(root, 'blood/web-launcher-core/src/lib_tests.blood'), 'utf8')
const manifest = readFileSync(resolve(root, 'blood/web-launcher-core/package.blood'), 'utf8')
const generatedPath = resolve(root, 'runtime/wasm/web-launcher-core.mjs')
const generated = readFileSync(generatedPath, 'utf8')
const launcherSource = readFileSync(resolve(root, 'web/launcher.ts'), 'utf8')
const gesturesSource = readFileSync(resolve(root, 'web/gestures.ts'), 'utf8')

const f64Buffer = new Float64Array(1)
const u64Buffer = new BigUint64Array(f64Buffer.buffer)
const readF64 = (api, index) => {
  u64Buffer[0] = api.cells[index]
  return f64Buffer[0]
}
const close = (actual, expected, epsilon = 1e-9, message = '') => {
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `${message} expected ${expected}, got ${actual} (delta ${Math.abs(actual - expected)})`,
  )
}

// Reference home-screen math mirroring blood/launcher/src/lib.blood.
const lengthRef = x => Math.max(0, Math.min(10000000, Math.trunc(x)))
const coordRef = x => Math.max(-100000000000, Math.min(100000000000, Math.trunc(x)))
const idiv = (a, b) => Math.trunc(a / b)
const smaller = (a, b) => (a < b ? a : b)
const larger = (a, b) => (a > b ? a : b)
const gridColumnsRef = (area, short, landscape) => {
  if (area >= 640000) {
    const n = idiv(area, 116000)
    return n > 8 ? 8 : n < 5 ? 5 : n
  }
  return short && landscape ? 6 : 4
}
function homeLayoutRef(width, height, l, r, t, b, apple, count, offset) {
  const w = lengthRef(width), h = lengthRef(height), left = lengthRef(l)
  const area = w - left - lengthRef(r)
  const short = h < 540000
  const roomy = area >= 640000
  const top = lengthRef(larger(14000, lengthRef(t) + 10000))
  const columns = gridColumnsRef(area, short, w > h)
  const usable = lengthRef(smaller(area - (roomy ? 56000 : 16000), columns * (roomy ? 130000 : 104000)))
  const x = left + idiv(area - usable, 2)
  const span = idiv(usable, columns)
  const cap = short ? 48000 : roomy ? 68000 : apple ? 61000 : 58000
  const size = lengthRef(smaller(cap, idiv(span * 72, 100)))
  const row_h = size + (short ? 28000 : roomy ? 46000 : 35000)
  const dock_h = short ? 62000 : size + 27000
  const dock_y = h - lengthRef(larger(apple ? 18000 : 26000, idiv(lengthRef(b) * 9, 10))) - dock_h
  const rows = idiv(Math.min(65535, Number(count) & 65535) + columns - 1, columns)
  const lead = lengthRef(smaller(180000, dock_y - top - row_h * lengthRef(smaller(2, rows)) - 42000))
  let widgetKind = 0, widgetX = x, widgetY = top, widgetSize = 0, widgetClockX = x
  let first
  if (apple && lead >= 118000) {
    widgetKind = 1
    const gap = roomy ? 30000 : 18000
    const calSize = lengthRef(smaller(lead, smaller(idiv(lengthRef(usable) - gap - 22000, 2), roomy ? 175000 : 158000)))
    const dayX = lengthRef(left) + idiv(lengthRef(area) - 2 * calSize - gap, 2)
    const calY = lengthRef(top) + 5000
    widgetX = dayX; widgetY = calY; widgetSize = calSize; widgetClockX = dayX + calSize + gap
    first = lengthRef(top) + calSize + (short ? 14000 : 32000)
  } else if (!apple && lead >= 70000) {
    widgetKind = 2
    widgetX = x; widgetY = top
    widgetSize = lengthRef(larger(78000, lengthRef(lead) - 5000))
    widgetClockX = x
    first = lengthRef(top) + lengthRef(larger(78000, lengthRef(lead) - 5000))
  } else {
    first = lengthRef(top)
  }
  const last = dock_y - (short ? 8000 : 42000)
  const limit = coordRef(larger(0, first + rows * row_h - last))
  const scroll = Math.max(0, smaller(limit, coordRef(offset)))
  const dockCenter = left + idiv(area, 2)
  const dockW = lengthRef(smaller(lengthRef(usable), 4 * (size + 30000) + 10000))
  return {
    limit, columns, gridX: x, span, size, rowHeight: row_h, first, last,
    dockCenterX: dockCenter, dockY: dock_y, dockWidth: dockW, dockHeight: dock_h,
    dockRadius: apple ? lengthRef(smaller(36000, idiv(lengthRef(dock_h) * 44, 100))) : 0,
    rows, scroll, area, usable, top, lead, short, roomy,
    widgetKind, widgetX, widgetY, widgetSize, widgetClockX,
    dockLeft: dockCenter - idiv(dockW, 2),
  }
}
function gridRangeRef(count, columns, size, row_h, first, last, scroll) {
  const d = lengthRef(size), start = lengthRef(first), end = lengthRef(last)
  const pitch = row_h < 1 ? 1 : row_h > 10000000 ? 10000000 : row_h
  const cols = columns < 1 ? 1 : columns
  const offset = coordRef(scroll)
  const listBound = (value, total) => {
    const index = Math.max(0, Math.trunc(value))
    const cap = Number(total) & 65535
    return index < cap ? index : cap
  }
  const begin = listBound(idiv(offset - d - 8000, pitch) * cols, count)
  const until = listBound((idiv(end - start + offset, pitch) + 1) * cols, count)
  return { begin, until, visible: Math.max(0, until - begin) }
}
function gridTileRef(index, columns, left, span, size, row_h, first, last, scroll, apple) {
  const width = lengthRef(span), start = lengthRef(first), end = lengthRef(last), d = lengthRef(size)
  const pitch = row_h < 1 ? 1 : row_h > 10000000 ? 10000000 : row_h
  const slot = Math.min(65535, Number(index) & 65535)
  const col = slot % columns, line = idiv(slot, columns)
  const cx = lengthRef(left) + width * col + idiv(width, 2)
  const y = start + pitch * line - coordRef(scroll)
  const x = cx - idiv(d, 2)
  const visible = y + d >= start - 8000 && y <= end
  const enabled = y >= start - 8000 && y + d <= end + 1000
  const r = apple ? 10500 : 5000
  return {
    slot, col, line, cx, x, y, d, visible, enabled,
    hitX: cx - idiv(width * 46, 100), hitY: y - 3000, hitW: idiv(width * 92, 100), hitH: d + 21000,
    badgeR: r, badgeBox: 2 * r, badgeX: x + d - r - 2000, badgeY: y - r + 5000,
    badgeTextX: x + d - 2000, badgeTextY: y + 5000, badgeTextSize: 12000, badgeTextW: 18000,
    labelX: cx, labelY: y + d + 13000, labelSize: apple ? 12000 : 12600, labelW: width - 5000,
  }
}
function dockMetricsRef(apple, short, middle, available, top, height, size) {
  const x = lengthRef(middle), y = lengthRef(top), d = lengthRef(size), h = lengthRef(height)
  const w = lengthRef(smaller(lengthRef(available), 4 * (d + 30000) + 10000))
  const left = x - idiv(w, 2)
  const radius = apple ? lengthRef(smaller(36000, idiv(h * 44, 100))) : 0
  const cy = y + idiv(h, 2)
  const centers = [0, 1, 2, 3].map(i => left + idiv(w * (i * 2 + 1), 8))
  return {
    left, width: w, center: x, y, height: h, radius, size: d, cy, centers,
    search: apple && !short ? { x: x - 40000, y: y - 39000, w: 80000, h: 26000, r: 13000 } : { x: 0, y: 0, w: 0, h: 0, r: 0 },
    hit: apple && !short ? { x: x - 45000, y: y - 43000, w: 90000, h: 34000 } : { x: 0, y: 0, w: 0, h: 0 },
  }
}

// Reference pinch/velocity/fling math matching web/gestures.ts and web/ios-gestures.ts.
function pinchPointsRef(center, radius, angleRad, display) {
  const dx = Math.cos(angleRad) * radius, dy = Math.sin(angleRad) * radius
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
  return [
    { x: clamp(center.x + dx, 0, display.px), y: clamp(center.y + dy, 0, display.py) },
    { x: clamp(center.x - dx, 0, display.px), y: clamp(center.y - dy, 0, display.py) },
  ]
}
function computePinchSequenceRef(opts) {
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
  const scale = clamp(Number.isFinite(opts.scale) ? opts.scale : 1, 0.1, 10)
  const steps = Math.max(2, Math.min(60, Math.round(opts.steps ?? 12)))
  const rotationRad = ((Number.isFinite(opts.rotationDeg) ? opts.rotationDeg : 0) * Math.PI) / 180
  const minDim = Math.max(40, Math.min(opts.display.px, opts.display.py))
  const edgeRoom = Math.min(opts.center.x, opts.display.px - opts.center.x, opts.center.y, opts.display.py - opts.center.y)
  const maxR = Math.max(24, Math.min(minDim * 0.44, edgeRoom > 20 ? edgeRoom - 2 : minDim * 0.38))
  const startRadius = scale >= 1
    ? Math.max(14, Math.min(minDim * 0.16, maxR / Math.min(scale, 3.5)))
    : Math.max(24, Math.min(minDim * 0.30, maxR))
  const endRadius = clamp(startRadius * scale, 10, maxR)
  const baseAngle = -Math.PI / 4
  const out = []
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    const r = startRadius + (endRadius - startRadius) * t
    const curScale = 1 + (scale - 1) * t
    const curRot = rotationRad * t
    const [p1, p2] = pinchPointsRef(opts.center, r, baseAngle + curRot, opts.display)
    out.push({ t, scale: curScale, rotation: curRot, p1, p2 })
  }
  return out
}
function flingRef(velocity, dtSeconds, rate = 0.998, stop = 8) {
  if (Math.abs(velocity) < stop) return { delta: 0, velocity: 0, active: false }
  const dt = Math.min(Math.max(dtSeconds, 0), 0.05)
  if (dt <= 0) return { delta: 0, velocity, active: true }
  const r = Number.isFinite(rate) && rate > 0 && rate < 1 ? rate : 0.998
  const decay = r ** (dt * 1000)
  const k = Math.log(r) * 1000
  const delta = velocity * (decay - 1) / k
  const nextVelocity = velocity * decay
  if (Math.abs(nextVelocity) < stop) return { delta, velocity: 0, active: false }
  return { delta, velocity: nextVelocity, active: true }
}

test('web-launcher-core is a zero-import, zero-unsafe, --opt s Blood Wasm package', () => {
  assert.ok(existsSync(generatedPath))
  assert.equal(abi.name, 'web-launcher-core')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.equal(abi.imports.length, 0)
  assert.deepEqual(abi.ws, { kind: 'cells', count: 128 })
  assert.ok(abi.exports.length >= 60, `expected broad export surface, got ${abi.exports.length}`)
  assert.ok(!/std\.Unsafe/.test(source + '\n' + bloodTests), 'package must stay zero-unsafe')
  assert.ok(!/\bextern\b/.test(source + '\n' + bloodTests), 'package must declare no host services')
  assert.ok(!/\bstatic\b/.test(source + '\n' + bloodTests), 'package must not use static globals')
  assert.ok(!/\blet\s+mut\b/.test(source + '\n' + bloodTests), 'Blood 0.0.22 has no let mut')
  assert.ok(!/ld_flags/.test(manifest), 'package must not contain wasm-only ld_flags')
  assert.match(generated, /^\/\/ Generated from blood\/web-launcher-core\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"opt":"[sz]"/)
  assert.match(bloodTests, /^test "/m)
  assert.ok((bloodTests.match(/^test "/gm) ?? []).length >= 6)
  const encoded = generated.match(/bloodModule\('([^']+)'/)
  assert.ok(encoded, 'generated module should embed base64 Wasm')
  const binary = Buffer.from(encoded[1], 'base64')
  const module = new WebAssembly.Module(binary)
  assert.equal(WebAssembly.Module.imports(module).length, 0)
  assert.ok(binary.length > 0 && binary.length < 256 * 1024)
  assert.equal(core.blood, true)
  assert.equal(core.cells.length, 128)
  for (const spec of abi.exports) {
    assert.equal(typeof core[spec.name], 'function', `missing export ${spec.name}`)
  }
})

test('web/launcher.ts and web/gestures.ts are wired to the web-launcher-core engine', () => {
  assert.match(launcherSource, /from '\.\.\/runtime\/wasm\/web-launcher-core\.mjs'/)
  assert.match(launcherSource, /makeWebLauncherCore\(\{\}\)/)
  assert.match(launcherSource, /launcherCore\.badge_visible/)
  assert.match(launcherSource, /launcherCore\.badge_text/)
  assert.match(launcherSource, /launcherCore\.grid_columns/)
  assert.match(launcherSource, /launcherCore\.search_matches/)
  assert.match(launcherSource, /launcherCore\.page_snap_index/)
  assert.match(gesturesSource, /from '\.\.\/runtime\/wasm\/web-launcher-core\.mjs'/)
  assert.match(gesturesSource, /makeWebLauncherCore\(\{\}\)/)
  assert.match(gesturesSource, /core\.mirror_point_x/)
  assert.match(gesturesSource, /core\.pinch_points/)
  assert.match(gesturesSource, /core\.compute_pinch_sequence/)
  assert.match(gesturesSource, /core\.pinch_geometry/)
  assert.match(gesturesSource, /core\.fling_delta/)
  assert.match(gesturesSource, /core\.pointer_velocity_x/)
  assert.doesNotMatch(gesturesSource, /Math\.hypot\(/)
  assert.doesNotMatch(gesturesSource, /const dx = Math\.cos\(angleRad\) \* radius/)
})

test('home-screen grid, dock, widget and badge math matches the launcher reference', () => {
  const cases = [
    [393000, 852000, 0, 0, 59000, 34000, true, 24, 0],
    [430000, 932000, 0, 0, 59000, 34000, true, 37, 42000],
    [1024000, 1366000, 0, 0, 24000, 20000, true, 60, 120000],
    [800000, 420000, 0, 0, 0, 0, false, 12, 0],
    [360000, 800000, 0, 0, 24000, 16000, false, 18, 9000],
    [393000, 852000, 0, 0, 0, 0, false, 0, 0],
  ]
  for (const args of cases) {
    const ref = homeLayoutRef(...args)
    const api = fresh()
    const limit = api.home_layout(...args)
    assert.equal(limit, ref.limit, `limit ${args}`)
    assert.equal(Number(api.cells[0]), ref.columns)
    assert.equal(Number(api.cells[1]), ref.gridX)
    assert.equal(Number(api.cells[2]), ref.span)
    assert.equal(Number(api.cells[3]), ref.size)
    assert.equal(Number(api.cells[4]), ref.rowHeight)
    assert.equal(Number(api.cells[5]), ref.first)
    assert.equal(Number(api.cells[6]), ref.last)
    assert.equal(Number(api.cells[7]), ref.dockCenterX)
    assert.equal(Number(api.cells[8]), ref.dockY)
    assert.equal(Number(api.cells[9]), ref.dockWidth)
    assert.equal(Number(api.cells[10]), ref.dockHeight)
    assert.equal(Number(api.cells[11]), ref.dockRadius)
    assert.equal(Number(api.cells[13]), ref.rows)
    assert.equal(Number(api.cells[14]), ref.scroll)
    assert.equal(Number(api.cells[19]), ref.short ? 1 : 0)
    assert.equal(Number(api.cells[20]), ref.roomy ? 1 : 0)
    assert.equal(Number(api.cells[21]), ref.widgetKind)
    assert.equal(Number(api.cells[22]), ref.widgetX)
    assert.equal(Number(api.cells[23]), ref.widgetY)
    assert.equal(Number(api.cells[24]), ref.widgetSize)
    assert.equal(Number(api.cells[25]), ref.widgetClockX)
    assert.equal(Number(api.cells[26]), ref.dockLeft)
    assert.equal(api.grid_columns(Number(api.cells[15]), ref.short, args[0] > args[1]), ref.columns)

    const range = gridRangeRef(args[8], ref.columns, ref.size, ref.rowHeight, ref.first, ref.last, ref.scroll)
    const api2 = fresh()
    const visible = api2.grid_range(args[8], ref.columns, ref.size, ref.rowHeight, ref.first, ref.last, ref.scroll)
    assert.equal(Number(api2.cells[0]), range.begin)
    assert.equal(Number(api2.cells[1]), range.until)
    assert.equal(visible, range.visible)

    for (const index of [0, 1, 4, 7, 23, 65535]) {
      const tile = gridTileRef(index, ref.columns, ref.gridX, ref.span, ref.size, ref.rowHeight, ref.first, ref.last, ref.scroll, args[6])
      const api3 = fresh()
      const isVisible = api3.grid_tile(index, ref.columns, ref.gridX, ref.span, ref.size, ref.rowHeight,
        ref.first, ref.last, ref.scroll, args[6])
      const cells = Array.from(api3.cells.subarray(0, 25), Number)
      assert.equal(isVisible, tile.visible)
      assert.deepEqual(cells, [
        tile.slot, tile.col, tile.line, tile.cx, tile.x, tile.y, tile.d, tile.visible ? 1 : 0, tile.enabled ? 1 : 0,
        tile.hitX, tile.hitY, tile.hitW, tile.hitH,
        tile.badgeR, tile.badgeBox, tile.badgeX, tile.badgeY, tile.badgeTextX, tile.badgeTextY,
        tile.badgeTextSize, tile.badgeTextW,
        tile.labelX, tile.labelY, tile.labelSize, tile.labelW,
      ])
    }
  }

  for (const args of [
    [true, false, 196500, 377000, 733400, 88000, 61000],
    [false, false, 196500, 377000, 733400, 88000, 61000],
    [true, true, 200000, 360000, 300000, 62000, 48000],
    [false, true, 200000, 360000, 300000, 62000, 48000],
  ]) {
    const ref = dockMetricsRef(...args)
    const api = fresh()
    api.dock_metrics(...args)
    const c = Array.from(api.cells.subarray(0, 21), Number)
    assert.deepEqual(c, [
      ref.left, ref.width, ref.center, ref.y, ref.height, ref.radius, ref.size, ref.cy,
      ...ref.centers,
      ref.search.x, ref.search.y, ref.search.w, ref.search.h, ref.search.r,
      ref.hit.x, ref.hit.y, ref.hit.w, ref.hit.h,
    ])
    assert.equal(api.dock_button_x(3, ref.left, ref.width), ref.centers[3])
    assert.equal(api.dock_button_x(99, ref.left, ref.width), ref.centers[3])
  }

  assert.equal(core.badge_visible(1), true)
  assert.equal(core.badge_visible(0), false)
  assert.equal(core.badge_visible(-4), false)
  assert.equal(core.badge_clamped(-4), 0)
  assert.equal(core.badge_clamped(42), 42)
  assert.equal(core.badge_clamped(10000), 9999)
  assert.equal(core.badge_text(0), '')
  assert.equal(core.badge_text(-4), '')
  assert.equal(core.badge_text(7), '7')
  assert.equal(core.badge_text(10000), '9999')
  for (const apple of [true, false]) {
    const api = fresh()
    api.badge_metrics(24625, 259000, 61000, apple)
    const r = apple ? 10500 : 5000
    assert.deepEqual(Array.from(api.cells.subarray(0, 9), Number), [
      r, 2 * r, 24625 + 61000 - r - 2000, 259000 - r + 5000,
      24625 + 61000 - 2000, 259000 + 5000, 12000, 18000, apple ? 12000 : 12600,
    ])
  }
})

test('search and page-snap helpers match runtime behavior', () => {
  assert.equal(core.search_normalize('  FiNd Apps  ', 80), '  find apps  ')
  assert.equal(core.search_normalize('AbCdEf', 4), 'abcd')
  assert.equal(core.search_input('not', 'es', 'insert', 80), 'notes')
  assert.equal(core.search_input('notes', '', 'delete', 80), 'note')
  assert.equal(core.search_input('', '', 'delete', 80), '')
  assert.equal(core.search_input('abcdef', 'g', 'insert', 4), 'abcd')
  assert.equal(core.search_input('notes', '', 'launch', 3), 'not')
  assert.equal(core.search_input('café', '', 'delete', 80), 'caf')
  assert.equal(core.search_matches('Notes', ''), true)
  assert.equal(core.search_matches('Notes', 'NOT'), true)
  assert.equal(core.search_matches('Notes', 'te'), true)
  assert.equal(core.search_matches('Notes', 'xyz'), false)
  assert.equal(core.search_matches('No', 'notes'), false)
  assert.equal(core.search_matches('Cafe \u2728 Notes', 'notes'), true)
  assert.equal(core.search_key('Enter', false, false, true, false), 'launch')
  assert.equal(core.search_key('Backspace', false, false, true, false), 'delete')
  assert.equal(core.search_key('a', true, false, true, false), 'insert')
  assert.equal(core.search_key('a', true, true, true, false), '')
  assert.equal(core.search_key('a', true, false, false, false), '')
  assert.equal(core.search_key('a', true, false, true, true), '')
  assert.equal(core.search_key('Shift', false, false, true, false), '')

  assert.equal(core.page_count(1000, 300), 4)
  assert.equal(core.page_count(900, 300), 3)
  assert.equal(core.page_count(0, 300), 0)
  assert.equal(core.page_count(100, 0), 0)
  assert.equal(core.page_count(NaN, 300), 0)
  assert.equal(core.page_snap_index(310, 0, 300, 4, 0.16), 1)
  assert.equal(core.page_snap_index(310, 1000, 300, 4, 0.16), 2)
  assert.equal(core.page_snap_index(-500, 0, 300, 4, 0), 0)
  assert.equal(core.page_snap_index(5000, 0, 300, 4, 0), 3)
  assert.equal(core.page_snap_index(5000, 0, 300, 0, 0), 0)
  assert.equal(core.page_snap_index(NaN, Infinity, 300, 4, 0.16), 0)
  assert.equal(core.page_nearest_index(450, 300, 5), 2)
  close(core.page_clamped_offset(-10, 300, 4), 0)
  close(core.page_clamped_offset(2000, 300, 4), 900)
  const api = fresh()
  const target = api.page_snap(310, 1000, 300, 4, 0.16)
  assert.equal(Number(api.cells[0]), 2)
  close(target, 600)
  close(readF64(api, 1), 600)
  close(readF64(api, 2), 290)
  close(readF64(api, 3), 470)
})

test('pointer velocity, fling deceleration and inertia match reference math', () => {
  assert.equal(core.velocity_window_ms(), 80)
  assert.equal(core.max_fling_velocity(), 6000)
  assert.equal(core.fling_stop_velocity(), 8)
  assert.equal(core.deceleration_rate(), 0.998)
  close(core.pointer_velocity_x(120, 0, 60), 2000)
  close(core.pointer_velocity_y(0, -60, 30), -2000)
  close(core.pointer_velocity_x(120, 0, 3), 0)
  close(core.pointer_velocity_x(120, 0, 81), 0)
  close(core.pointer_velocity_x(1_000_000, 0, 10), 6000)
  close(core.velocity_x(0, 0, 10, 80, 5000), 0)
  close(core.velocity_x(30, 0, 10, 80, 5000), 3000)
  close(core.velocity_y(0, -30, 10, 80, 1000), -1000)
  close(core.velocity_x(30, 0, 10, 80, -500), 500)
  close(core.pointer_velocity_x(NaN, 0, 10), 0)

  const api = fresh()
  assert.equal(api.velocity_vector(60, -60, 30, 80, 6000), true)
  close(readF64(api, 0), 2000)
  close(readF64(api, 1), -2000)
  close(readF64(api, 2), Math.hypot(2000, 2000))
  assert.equal(api.velocity_vector(60, 0, 81, 80, 6000), false)
  close(readF64(api, 0), 0)
  close(readF64(api, 1), 0)

  for (const [velocity, dt, rate, stop] of [
    [1000, 0.016, 0.998, 8],
    [-1000, 0.016, 0.998, 8],
    [1000, 0.05, 0.998, 8],
    [9, 0.016, 0.998, 8],
    [5, 0.016, 0.998, 8],
    [1000, 0, 0.998, 8],
    [1000, 1, 0.998, 8],
    [5, 0.016, 0.998, 1],
    [1000, 0.016, 2, 8],
  ]) {
    const ref = flingRef(velocity, dt, rate, stop)
    close(core.inertia_position(100, velocity, dt, rate, stop), 100 + ref.delta, 1e-9, `inertia position ${velocity},${dt},${rate},${stop}`)
    close(core.inertia_velocity(velocity, dt, rate, stop), ref.velocity, 1e-9)
    close(core.fling_delta(velocity, dt, rate), flingRef(velocity, dt, rate).delta, 1e-9)
    close(core.fling_next_velocity(velocity, dt, rate), flingRef(velocity, dt, rate).velocity, 1e-9)
    assert.equal(core.fling_active(velocity, dt, rate), flingRef(velocity, dt, rate).active)
  }

  const fws = fresh()
  assert.equal(fws.fling_step(1000, 0.016, 0.998), true)
  assert.equal(Number(fws.cells[2]), 1)
  close(readF64(fws, 0), flingRef(1000, 0.016).delta)
  close(readF64(fws, 1), flingRef(1000, 0.016).velocity)
  assert.equal(fws.step_deceleration(5, 0.016), false)
  assert.equal(Number(fws.cells[2]), 0)
  assert.equal(fws.fling_step(1000, 0.016, 0.998), true)

  const iws = fresh()
  assert.equal(iws.inertia_step(100, 1000, 0.016, 0.998, 8), true)
  const ref = flingRef(1000, 0.016, 0.998, 8)
  close(readF64(iws, 0), ref.delta)
  close(readF64(iws, 1), ref.velocity)
  close(readF64(iws, 2), 100 + ref.delta)
  assert.equal(Number(iws.cells[3]), 1)
  assert.equal(iws.inertia_step(100, 7.9, 0.016, 0.998, 8), false)
  assert.equal(Number(iws.cells[3]), 0)
  assert.equal(iws.inertia_step(0, 5, 0.016, 0.998, 1), true)
})

test('pinch, rotation and mirror math matches the gesture reference', () => {
  assert.equal(core.pinch_centroid_x(0, 10), 5)
  assert.equal(core.pinch_centroid_y(2, 6), 4)
  close(core.pinch_distance(0, 0, 3, 4), 5)
  close(core.point_distance(0, 0, 3, 4), 5)
  close(core.pinch_angle(1, 1, -1, -1), Math.PI / 4)
  close(core.pinch_angle(0, 0, 1, 0), Math.PI)
  close(core.pinch_scale(0, 0, 3, 4, 10), 0.5)
  close(core.pinch_scale(0, 0, 3, 4, 1000), 0.05)
  close(core.pinch_scale(0, 0, 3, 4, 0), 1)
  close(core.pinch_scale(0, 0, 3, 4, -5), 1)
  close(core.pinch_scale_ratio(0, 0, 3, 4, 0), 1)
  close(core.pinch_rotation(0, 0, 1, 1, 0), -Math.PI * 0.75)
  close(core.pinch_rotation_delta(0, 0, 1, 1, 0), -Math.PI * 0.75)
  close(core.pinch_rotation_radians(0, 0, 1, 1, 0), -Math.PI * 0.75)
  close(core.pinch_rotation_deg(0, 0, 1, 1, 0), -135)
  close(core.touch_distance(0, 0, 3, 4), 5)
  close(core.touch_scale(0, 0, 3, 4, 10), 0.5)
  close(core.touch_rotation(0, 0, 1, 1, 0), -Math.PI * 0.75)

  assert.equal(core.mirror_axis(20, 100, 300), 180)
  assert.equal(core.mirror_point_x(20, 100, 300), 180)
  assert.equal(core.mirror_point_y(500, 100, 300), 0)
  assert.equal(core.mirror_axis(-50, 100, 300), 250)
  assert.equal(core.mirror_axis(400, 100, 300), 0)
  assert.equal(core.mirror_axis(0, 100, 150), 150)

  close(core.round_scale(1.23456), 1.235)
  close(core.round_rotation_deg(Math.PI / 4), 45)
  assert.equal(core.round_js(1.5), 2)
  assert.equal(core.round_js(-1.5), -1)
  assert.equal(core.round_js(2.5), 3)
  assert.equal(core.round_js(-2.5), -2)
  assert.equal(core.clamp_f64(10, 0, 5), 5)
  assert.equal(core.clamp_f64(-10, 0, 5), 0)

  assert.deepEqual(JSON.parse(core.pinch_centroid(0, 0, 10, 20)), { x: 5, y: 10 })
  assert.deepEqual(JSON.parse(core.touch_centroid(0, 0, 10, 20)), { x: 5, y: 10 })
  assert.deepEqual(JSON.parse(core.pinch_points(100, 100, 50, 0, 320, 640)), [
    { x: 150, y: 100 }, { x: 50, y: 100 },
  ])
  assert.deepEqual(JSON.parse(core.pinch_points(5, 5, 50, 0, 320, 640)), [
    { x: 55, y: 5 }, { x: 0, y: 5 },
  ])

  const angle = Math.PI / 6, radius = 50, cx = 100, cy = 150
  const p1 = { x: cx + Math.cos(angle) * radius, y: cy + Math.sin(angle) * radius }
  const p2 = { x: cx - Math.cos(angle) * radius, y: cy - Math.sin(angle) * radius }
  const q1 = { x: cx + Math.cos(angle + Math.PI / 6) * radius * 2, y: cy + Math.sin(angle + Math.PI / 6) * radius * 2 }
  const q2 = { x: cx - Math.cos(angle + Math.PI / 6) * radius * 2, y: cy - Math.sin(angle + Math.PI / 6) * radius * 2 }
  const startDist = Math.hypot(p1.x - p2.x, p1.y - p2.y)
  const startAngle = Math.atan2(p1.y - p2.y, p1.x - p2.x)
  const geometry = JSON.parse(core.pinch_geometry(q1.x, q1.y, q2.x, q2.y, startDist, startAngle))
  close(geometry.x, cx, 1e-9)
  close(geometry.y, cy, 1e-9)
  close(geometry.distance, startDist * 2, 1e-9)
  close(geometry.scale, 2, 1e-12)
  close(geometry.angle, angle + Math.PI / 6, 1e-12)
  close(geometry.rotation, Math.PI / 6, 1e-12)
  close(geometry.rotationDeg, 30, 1e-9)
  assert.deepEqual(JSON.parse(core.multi_touch_geometry(q1.x, q1.y, q2.x, q2.y, startDist, startAngle)), geometry)
  assert.deepEqual(JSON.parse(core.pinch_metrics(q1.x, q1.y, q2.x, q2.y, startDist, startAngle)), geometry)

  const options = [
    { scale: 2, center: { x: 160, y: 320 }, display: { px: 320, py: 640 }, steps: 6, rotationDeg: 30 },
    { scale: 0.5, center: { x: 50, y: 50 }, display: { px: 320, py: 640 }, steps: 4, rotationDeg: -45 },
    { scale: 10, center: { x: 160, y: 320 }, display: { px: 320, py: 640 }, steps: 3 },
    { scale: 0.01, center: { x: 100, y: 100 }, display: { px: 320, py: 640 }, steps: 80, rotationDeg: 360 },
    { scale: 2, center: { x: 160, y: 320 }, display: { px: 393, py: 852 }, steps: 8, rotationDeg: 90 },
  ]
  for (const opts of options) {
    const expected = computePinchSequenceRef(opts)
    const got = JSON.parse(core.compute_pinch_sequence(
      opts.scale, opts.center.x, opts.center.y, opts.display.px, opts.display.py,
      opts.steps ?? 12, opts.rotationDeg ?? 0,
    ))
    assert.equal(got.length, expected.length)
    for (let i = 0; i < got.length; i++) {
      close(got[i].t, expected[i].t, 1e-12)
      close(got[i].scale, expected[i].scale, 1e-12)
      close(got[i].rotation, expected[i].rotation, 1e-12)
      close(got[i].p1.x, expected[i].p1.x, 1e-9)
      close(got[i].p1.y, expected[i].p1.y, 1e-9)
      close(got[i].p2.x, expected[i].p2.x, 1e-9)
      close(got[i].p2.y, expected[i].p2.y, 1e-9)
    }
  }
  close(JSON.parse(core.compute_pinch_sequence(2, 160, 320, 320, 640, 4, 90)).at(-1).scale, 2, 1e-9)
})
