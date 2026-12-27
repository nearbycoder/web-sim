import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeMenuCore from '../runtime/wasm/web-ios-menu-core.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pkgDir = resolve(root, 'blood/web-ios-menu-core')
const fresh = () => makeMenuCore({})

const close = (actual, expected, epsilon = 1e-9, label = '') => {
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `${label} expected ${expected}, got ${actual} (delta ${Math.abs(actual - expected)})`,
  )
}

const point = x => Math.max(-1073741823, Math.min(1073741823, x))
const trunc = x => Math.trunc(x)

function menuGeometryRef(left, right, top, bottom, anchored, ax, ay, aw, ah,
  contentHeight, desiredWidth, scrollOffset) {
  const viewLeft = point(point(left) + 12000)
  const viewRight = point(point(right) - 12000)
  const viewTop = point(point(top) + 10000)
  const viewBottom = point(point(bottom) - 10000)
  const anchorX = anchored ? point(ax) : point(viewRight - 44000)
  const anchorY = anchored ? point(ay) : point(viewTop)
  const anchorW = anchored ? point(aw) : 44000
  const anchorH = anchored ? point(ah) : 44000
  const w = Math.min(point(desiredWidth), Math.max(0, viewRight - viewLeft))
  const full = point(contentHeight)
  const h = Math.min(full, Math.max(0, viewBottom - viewTop))
  const mid = viewLeft + trunc((viewRight - viewLeft) / 2)
  const preferredX = point(
    anchorX + trunc(anchorW / 2) >= point(mid) ? anchorX + anchorW - w : anchorX,
  )
  const highX = Math.max(point(viewLeft), point(point(viewRight) - w))
  const x = point(Math.max(point(viewLeft), Math.min(highX, preferredX)))
  const below = anchorY + anchorH + 8000
  const fitsBelow = below + h <= viewBottom ||
    (below - viewTop) < (viewBottom - anchorY)
  const side = fitsBelow ? 0 : 1
  const preferredY = point(fitsBelow ? below : anchorY - h - 8000)
  const highY = Math.max(point(viewTop), point(point(viewBottom) - h))
  const y = point(Math.max(point(viewTop), Math.min(highY, preferredY)))
  const limit = Math.max(0, point(full) - h)
  const scroll = Math.max(0, Math.min(Math.max(0, point(limit)), point(scrollOffset)))
  const margin = Math.min(28000, trunc(w / 2))
  const lowArrow = point(point(x) + point(margin))
  const highArrow = Math.max(lowArrow, point(point(x) + point(w) - point(margin)))
  const arrow = point(Math.max(lowArrow, Math.min(
    highArrow, point(point(anchorX) + trunc(point(anchorW) / 2)),
  )))
  return {
    side, x, y, width: w, height: h, limit, scroll,
    anchorX, anchorY, anchorW, anchorH,
    arrowX: arrow, arrowOffset: arrow - x,
    viewLeft, viewRight, viewTop, viewBottom, full,
    anchorCx: point(point(anchorX) + trunc(point(anchorW) / 2)),
    anchorCy: point(point(anchorY) + trunc(point(anchorH) / 2)),
    preferredX, preferredY,
  }
}

const sign = c => {
  const cells = c.cells
  return i => Number(BigInt.asIntN(64, cells[i]))
}
const real = c => {
  const view = new DataView(c.cells.buffer, c.cells.byteOffset, c.cells.byteLength)
  return i => view.getFloat64(i * 8, true)
}

function sheetDetentDeltaRef(width, height, left, right, top, bottom, keyboard) {
  const span = width - left - right
  const wide = span > 600 && height > 520
  const room = Math.max(0, height - top - 8)
  const mediumH = Math.min(room, Math.min(Math.max(390, height * 0.56), 820))
  const diff = Math.max(0, room - mediumH)
  return wide ? diff / 2 : Math.max(0, diff - Math.max(0, keyboard - bottom))
}

function modalRef(kind, progress, width, height, top, bottom, left, right, keyboard) {
  const dialog = kind === 1
  const sheet = kind === 2 || kind === 3
  const pane = kind === 3
  const alertAnimated = progress < 0.999 || progress > 1.001
  const sheetAnimated = progress < 0.999 || progress > 1.001
  const animated = sheet ? (!pane && sheetAnimated) : alertAnimated
  const alpha = sheet
    ? Math.max(0, Math.min(1, progress * 1.35))
    : Math.max(0, Math.min(1, progress * 1.35))
  const scrim = sheet
    ? 0.298 * alpha
    : dialog ? 0.373 * Math.max(0, Math.min(1, progress * 1.35)) : 0
  const slide = sheet
    ? Math.max(0, (1 - progress) * Math.max(0, Math.min(480, height * 0.65)))
    : dialog ? Math.max(0, (1 - progress) * 120) : 0
  const scale = sheet ? 1 : dialog ? 1 : 1.08 - 0.08 * progress
  const originX = sheet || dialog ? 0 : width / 2
  const originY = sheet || dialog ? 0 : height / 2
  const travel = Math.max(0, Math.min(480, height * 0.65))
  const dismissTravel = Math.max(1, Math.min(480, height * 0.65))
  const medium = Math.min(Math.max(0, height - top - 8), Math.max(390, Math.min(820, height * 0.56)))
  const delta = sheetDetentDeltaRef(width, height, left, right, top, bottom, keyboard)
  return {
    animated, values: [alpha, scrim, slide, scale, originX, originY, travel, dismissTravel, medium, delta],
  }
}

// ---- Package properties ----------------------------------------------------

test('web-ios-menu-core is a standalone zero-unsafe, zero-import, no-ld-flags Blood Wasm package', () => {
  assert.ok(existsSync(resolve(root, 'runtime/wasm/web-ios-menu-core.mjs')), 'compile web-ios-menu-core first')
  const abi = JSON.parse(readFileSync(resolve(pkgDir, 'abi.json'), 'utf8'))
  assert.equal(abi.name, 'web-ios-menu-core')
  assert.equal(abi.ws.kind, 'cells')
  assert.equal(abi.ws.count, 64)
  assert.deepEqual(abi.imports, [])
  assert.ok(abi.exports.length >= 60, `expected broad pure export surface, got ${abi.exports.length}`)
  const names = new Set(abi.exports.map(item => item.name))
  for (const mandatory of [
    'menu_viewport_left', 'menu_viewport_right', 'menu_anchor_x', 'menu_anchor_y',
    'menu_anchor_center_x', 'menu_preferred_x', 'menu_preferred_y',
    'menu_placement_side', 'menu_clamp_x', 'menu_clamp_y', 'menu_place_x',
    'menu_place_y', 'menu_arrow_x', 'menu_arrow_offset', 'menu_arrow_y',
    'menu_begin_geometry', 'menu_layout_value', 'color_popover_rows',
    'color_popover_height', 'color_popover_begin_geometry',
    'menu_alpha', 'menu_scale', 'menu_origin_x', 'menu_origin_y',
    'menu_begin_transform', 'menu_transform_value',
    'alert_alpha', 'alert_scrim_alpha', 'alert_slide_y', 'alert_scale',
    'sheet_alpha', 'sheet_scrim_alpha', 'sheet_slide_travel', 'sheet_slide_y',
    'sheet_dismiss_travel', 'sheet_dismiss_start_progress', 'sheet_dismiss_velocity',
    'sheet_medium_height', 'sheet_ideal_height', 'sheet_detent_room',
    'sheet_detent_delta', 'resolve_sheet_detent', 'sheet_should_dismiss',
    'sheet_drag_action', 'modal_begin_geometry', 'modal_layout_value',
    'menu_cell_count',
  ]) assert.ok(names.has(mandatory), `missing export ${mandatory}`)

  const packageSource = readFileSync(resolve(pkgDir, 'package.blood'), 'utf8')
  assert.ok(!/ld_flags/.test(packageSource), 'pure Wasm core must not declare wasm-only ld_flags')
  const source = readFileSync(resolve(pkgDir, 'src/lib.blood'), 'utf8')
  assert.ok(!/std\.Unsafe|\bextern\b/.test(source), 'must stay zero-unsafe with no externs')
  assert.ok(!/\blet\s+mut\b/.test(source), 'must not use let mut')
  assert.ok(!/^\s*static\b/m.test(source), 'must not use static globals')

  const generated = readFileSync(resolve(root, 'runtime/wasm/web-ios-menu-core.mjs'), 'utf8')
  assert.match(generated, /Generated from blood\/web-ios-menu-core\//)
  assert.match(generated, /"imports":\[\]/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)?.[1]
  assert.ok(encoded && Buffer.from(encoded, 'base64').length > 10000)
  const core = fresh()
  assert.equal(core.blood, true)
  assert.equal(core.menu_cell_count(), 64)
  assert.ok(core.cells instanceof BigUint64Array)
  assert.equal(core.cells.length, 64)
})

test('web/ios-menu.ts and web/ios-modal.ts delegate menu and modal geometry to the generated core', () => {
  const menuSource = readFileSync(resolve(root, 'web/ios-menu.ts'), 'utf8')
  const modalSource = readFileSync(resolve(root, 'web/ios-modal.ts'), 'utf8')
  assert.match(menuSource, /from '\.\.\/runtime\/wasm\/web-ios-menu-core\.mjs'/)
  assert.match(modalSource, /from '\.\.\/runtime\/wasm\/web-ios-menu-core\.mjs'/)
  assert.match(menuSource, /makeMenuCore\(\{\}\)/)
  assert.match(modalSource, /makeMenuCore\(\{\}\)/)
  assert.ok(menuSource.includes('menu_begin_transform'))
  assert.ok(menuSource.includes('menu_transform_value'))
  assert.ok(modalSource.includes('modal_begin_geometry'))
  assert.ok(modalSource.includes('modal_layout_value'))
  assert.ok(!menuSource.includes('progress*1.25'))
  assert.ok(!menuSource.includes('0.82+0.18*progress'))
  assert.ok(!modalSource.includes('progress*1.35'))
  assert.ok(!modalSource.includes('0.373*clamped'))
  assert.ok(!modalSource.includes('0.298*clamped'))
  assert.ok(!modalSource.includes('progress<0.999'))
})

// ---- Menu and popover geometry --------------------------------------------

test('menu anchor placement, arrow offsets and viewport clamping match iosdraw geometry', () => {
  const core = fresh()
  assert.equal(core.menu_viewport_left(0), 12000)
  assert.equal(core.menu_viewport_right(393000), 381000)
  assert.equal(core.menu_viewport_top(59000), 69000)
  assert.equal(core.menu_viewport_bottom(818000), 808000)
  assert.equal(core.menu_anchor_x(true, 10000, 393000), 10000)
  assert.equal(core.menu_anchor_x(false, 0, 393000), 349000)
  assert.equal(core.popover_anchor_x(false, 0, 393000), 349000)
  assert.equal(core.menu_anchor_y(false, 0, 59000), 59000)
  assert.equal(core.menu_anchor_width(false, 0), 44000)
  assert.equal(core.menu_anchor_height(false, 0), 44000)
  assert.equal(core.menu_anchor_center_x(10000, 42000), 31000)
  assert.equal(core.menu_anchor_center_y(50000, 42000), 71000)
  assert.equal(core.menu_preferred_x(0, 44000, 196500, 276000), 0)
  assert.equal(core.menu_preferred_x(300000, 44000, 196500, 276000), 68000)
  assert.equal(core.menu_preferred_y(50000, 44000, 200000, 69000, 808000), 102000)
  assert.equal(core.menu_preferred_y(760000, 44000, 200000, 69000, 808000), 552000)
  assert.equal(core.menu_placement_side(50000, 44000, 200000, 69000, 808000), 0)
  assert.equal(core.menu_placement_side(760000, 44000, 200000, 69000, 808000), 1)
  assert.equal(core.menu_arrow_x(5000, 10000, 12000, 276000, 28000), 40000)
  assert.equal(core.menu_arrow_x(350000, 40000, 12000, 276000, 28000), 260000)
  assert.equal(core.menu_arrow_offset(350000, 40000, 12000, 276000, 28000), 248000)
  assert.equal(core.menu_arrow_y(100000, 200000, 0), 100000)
  assert.equal(core.menu_arrow_y(100000, 200000, 1), 300000)

  const cases = [
    [0, 393000, 59000, 818000, true, 100000, 100000, 42000, 42000, 246000, 276000, 0],
    [0, 393000, 59000, 818000, true, 300000, 750000, 44000, 44000, 800000, 276000, 999999],
    [0, 393000, 59000, 818000, false, 0, 0, 0, 0, 246000, 276000, 0],
    [0, 1024000, 24000, 1346000, true, 900000, 50000, 42000, 42000, 700000, 276000, 40000],
    [59000, 1024000, 24000, 1346000, false, 0, 0, 0, 0, 200000, 276000, 0],
    [0, 393000, 59000, 818000, true, 20000, 60000, 30000, 30000, 120000, 100000, 100],
    [-50000, 900000, -10000, 2000000, true, 500000, 1800000, 44000, 44000, 400000, 276000, 50000],
  ]
  for (const args of cases) {
    const expected = menuGeometryRef(...args)
    const side = core.menu_begin_geometry(...args)
    const v = sign(core)
    assert.equal(side, expected.side, `side ${args.join(',')}`)
    assert.equal(v(0), expected.x, `x ${args.join(',')}`)
    assert.equal(v(1), expected.y, `y ${args.join(',')}`)
    assert.equal(v(2), expected.width, `width ${args.join(',')}`)
    assert.equal(v(3), expected.height, `height ${args.join(',')}`)
    assert.equal(v(4), expected.limit, `limit ${args.join(',')}`)
    assert.equal(v(5), expected.scroll, `scroll ${args.join(',')}`)
    assert.equal(v(6), expected.anchorX)
    assert.equal(v(7), expected.anchorY)
    assert.equal(v(8), expected.anchorW)
    assert.equal(v(9), expected.anchorH)
    assert.equal(v(10), expected.arrowX)
    assert.equal(v(11), expected.arrowOffset)
    assert.equal(v(12), expected.side)
    assert.equal(v(13), expected.viewLeft)
    assert.equal(v(14), expected.viewRight)
    assert.equal(v(15), expected.viewTop)
    assert.equal(v(16), expected.viewBottom)
    assert.equal(v(17), expected.full)
    assert.equal(v(18), expected.anchorCx)
    assert.equal(v(19), expected.anchorCy)
    assert.equal(v(20), expected.preferredX)
    assert.equal(v(21), expected.preferredY)
    assert.equal(core.menu_geometry_value(22), 0)
    assert.equal(core.menu_geometry_value(0), expected.x)
  }
  assert.equal(core.color_popover_rows(5), 2)
  assert.equal(core.color_popover_rows(64), 16)
  assert.equal(core.color_popover_height(5), 166000)
  const side = core.color_popover_begin_geometry(0, 393000, 59000, 818000, true,
    300000, 100000, 42000, 42000, 5)
  const v = sign(core)
  assert.equal(side, 0)
  assert.equal(v(0), 94000)
  assert.equal(v(1), 150000)
  assert.equal(v(2), 248000)
  assert.equal(v(3), 166000)
  assert.equal(core.color_popover_layout_value(3), 166000)
  assert.equal(core.color_popover_layout_value(64), 0)
})

test('menu transform origin, scale and alpha match the animation formulas', () => {
  const core = fresh()
  close(core.menu_alpha(-1), 0)
  close(core.menu_alpha(0.5), 0.625)
  close(core.menu_alpha(2), 1)
  close(core.menu_scale(0), 0.82)
  close(core.menu_scale(0.5), 0.91)
  close(core.menu_scale(1), 1)
  assert.equal(core.menu_animated(0.99), true)
  assert.equal(core.menu_animated(0.999), false)
  assert.equal(core.menu_animated(1.001), false)
  assert.equal(core.menu_animated(1.0011), true)
  close(core.menu_origin_x(true, 330, 42, false, 0, 0, 393, 0), 351)
  close(core.menu_origin_x(false, 0, 0, true, 100, 200, 393, 0), 300)
  close(core.menu_origin_x(false, 0, 0, false, 0, 0, 393, 0), 371)
  close(core.menu_origin_y(true, 60, 42, false, 0, 59), 81)
  close(core.menu_origin_y(false, 0, 0, true, 120, 59), 120)
  close(core.menu_origin_y(false, 0, 0, false, 0, 59), 81)

  let animated = core.menu_begin_transform(0.5, true, 330, 60, 42, 42, false, 0, 0, 0, 393, 0, 59)
  const v = real(core)
  assert.equal(animated, true)
  close(v(0), 0.625)
  close(v(1), 0.91)
  close(v(2), 351)
  close(v(3), 81)
  animated = core.menu_begin_transform(1, false, 0, 0, 0, 0, true, 100, 120, 200, 393, 0, 59)
  assert.equal(animated, false)
  close(v(0), 1)
  close(v(1), 1)
  close(v(2), 300)
  close(v(3), 120)
  close(core.menu_transform_value(4), 0)
})

// ---- Modal geometry -------------------------------------------------------

test('alert and sheet backdrop, scrim, slide, detent and dismiss geometry match web formulas', () => {
  const core = fresh()
  close(core.alert_alpha(0.5), 0.675)
  close(core.alert_scrim_alpha(0.5), 0.251775)
  close(core.alert_slide_y(0.5), 60)
  close(core.alert_slide_y(1.2), 0)
  close(core.alert_scale(0), 1.08)
  close(core.alert_scale(0.5), 1.04)
  close(core.sheet_alpha(0.5), 0.675)
  close(core.sheet_scrim_alpha(0.5), 0.20115)
  close(core.sheet_slide_travel(852), 480)
  close(core.sheet_slide_travel(600), 390)
  close(core.sheet_slide_travel(-100), 0)
  close(core.sheet_slide_y(0.5, 600), 195)
  close(core.sheet_slide_y(1.2, 600), 0)
  close(core.sheet_dismiss_travel(0), 1)
  close(core.sheet_dismiss_travel(600), 390)
  close(core.sheet_dismiss_travel(2000), 480)
  close(core.sheet_dismiss_start_progress(0, 600), 1)
  close(core.sheet_dismiss_start_progress(195, 600), 0.5)
  close(core.sheet_dismiss_start_progress(1000, 600), 0.05)
  close(core.sheet_dismiss_start_progress(-50, 600), 1)
  close(core.sheet_dismiss_velocity(390, 600), -1)
  close(core.sheet_dismiss_velocity(-100, 600), 0)
  close(core.sheet_medium_height(852), 477.12)
  close(core.sheet_medium_height(300), 390)
  close(core.sheet_medium_height(2000), 820)
  close(core.sheet_ideal_height(852, true), 477.12)
  close(core.sheet_ideal_height(852, false), 749.76)
  close(core.sheet_detent_room(852, 59), 785)
  close(core.sheet_detent_room(50, 100), 0)
  close(core.sheet_detent_delta(393, 852, 0, 0, 59, 34, 0), 307.88)
  close(core.sheet_detent_delta(393, 852, 0, 0, 59, 34, 334), 7.88)
  close(core.sheet_detent_delta(1024, 1366, 0, 0, 24, 20, 0), 284.52)
  assert.equal(core.sheet_medium_height_fixed(852000), 477120)
  assert.equal(core.sheet_slide_travel_fixed(852000), 480000)
  assert.equal(core.sheet_expand_threshold(), -45)
  assert.equal(core.sheet_collapse_threshold(), 55)
  assert.equal(core.sheet_dismiss_threshold(true, true), 220)
  assert.equal(core.sheet_dismiss_threshold(true, false), 72)
  assert.equal(core.sheet_projected_offset(100, 100), 116)

  assert.equal(core.resolve_sheet_detent(0, 0, false, false), 0)
  assert.equal(core.resolve_sheet_detent(-45.1, 0, true, false), 1)
  assert.equal(core.resolve_sheet_detent(-45, 0, true, false), 0)
  assert.equal(core.resolve_sheet_detent(0, -500, true, true), 0)
  assert.equal(core.resolve_sheet_detent(230, 0, true, true), 3)
  assert.equal(core.resolve_sheet_detent(100, 0, true, true), 2)
  assert.equal(core.resolve_sheet_detent(80, 0, false, false), 3)
  assert.equal(core.sheet_release(230, 0, true, true), 3)
  assert.equal(core.sheet_should_dismiss(230, 0, true, true), true)
  assert.equal(core.sheet_should_dismiss(0, 0, true, true), false)
  assert.equal(core.sheet_drag_action(0, -45001, true, true, false), 1)
  assert.equal(core.sheet_drag_action(0, 55000, true, true, true), 2)
  assert.equal(core.sheet_drag_action(0, 72000, true, true, false), 3)
  assert.equal(core.sheet_drag_action(10, 20, false, true, true), 0)
  assert.equal(core.sheet_drag_action(100, 50, true, true, true), 0)

  const resolveDetentRef = (offset, velocity, adjustable, expanded) => {
    const projected = offset + velocity * 0.16
    if (adjustable && !expanded) {
      if (offset < -45 || velocity < -420 || (offset < -18 && projected < -50)) return 1
    }
    if (adjustable && expanded) {
      if (velocity < -300) return 0
      if ((offset >= 220 && velocity >= 0) || (offset > 90 && velocity > 1100)) return 3
      if (offset >= 55 || velocity > 420 || (offset > 20 && projected >= 60)) return 2
      return 0
    }
    if (velocity < -300) return 0
    if (offset >= 72 || velocity > 480 || (offset > 24 && projected >= 80)) return 3
    return 0
  }
  for (const offset of [-100, -45, 0, 20, 55, 72, 220]) {
    for (const velocity of [-420, -300, 0, 420, 480, 1100]) {
      for (const adjustable of [false, true]) {
        for (const expanded of [false, true]) {
          const expected = resolveDetentRef(offset, velocity, adjustable, expanded)
          assert.equal(core.resolve_sheet_detent(offset, velocity, adjustable, expanded), expected,
            `${offset},${velocity},${adjustable},${expanded}`)
        }
      }
    }
  }
})

test('modal workspace covers alerts, dialogs, sheets, panes and header layout', () => {
  const core = fresh()
  const cases = [
    [1, 0.5, 393, 852, 59, 34, 0, 0, 0],
    [0, 0.5, 393, 852, 59, 34, 0, 0, 0],
    [2, 0.5, 393, 852, 59, 34, 0, 0, 0],
    [3, 0.5, 393, 852, 59, 34, 0, 0, 0],
    [2, 1, 393, 852, 59, 34, 0, 0, 0],
    [2, 1.2, 393, 852, 59, 34, 0, 0, 0],
    [0, 1.2, 393, 852, 59, 34, 0, 0, 0],
    [2, 0.2, 1024, 1366, 24, 20, 0, 84, 320],
  ]
  for (const args of cases) {
    const expected = modalRef(...args)
    const animated = core.modal_begin_geometry(...args)
    const v = real(core)
    assert.equal(animated, expected.animated, `animated ${args.join(',')}`)
    for (let i = 0; i < expected.values.length; i++) {
      close(v(i), expected.values[i], 1e-9, `slot ${i} ${args.join(',')}`)
    }
    assert.equal(v(10), expected.animated ? 1 : 0)
    close(v(11), args[0])
    assert.equal(core.modal_layout_flag(10), expected.animated)
    close(core.modal_layout_value(12), 0)
    assert.equal(core.modal_layout_flag(12), false)
  }
})
