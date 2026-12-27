import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeSheetsCore from '../runtime/wasm/ios-sheets-core.mjs'
import {
  SHEET_ACTIONS,
  resolveSheetDetent,
  sheetReleaseCode,
  sheetReleaseName,
  rubberBand,
  rubberBandFixed,
  sheetDragAction,
  sheetKeyboardLift,
  sheetGeometry,
  sheetsCore,
} from '../runtime/ios/sheets.mjs'
import {
  NavigationSplitVisibility,
  SplitDisplayMode,
  splitProportional,
  navigationColumnWidth,
  acceptsInline,
  splitColumnCount,
  splitSizeClass,
  splitVisibilityMask,
  splitCollapsed,
  splitActiveColumn,
  splitPrimaryWidth,
  splitSupplementaryWidth,
  splitSecondaryWidth,
  splitColumnWidth,
  splitWidthUsable,
  splitCore,
} from '../runtime/ios/split.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pkgDir = resolve(root, 'blood/ios-sheets-core')
const fresh = () => makeSheetsCore({})

const close = (actual, expected, epsilon = 1e-9, label = '') => {
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `${label} expected ${expected}, got ${actual} (delta ${Math.abs(actual - expected)})`,
  )
}

// ---- Reference implementations from web/ios-gestures.ts, web/ios-scroll.ts, ----
// ---- blood/views/src/navigation-split.blood and blood/iosdraw/src/sheet.blood ----

function resolveSheetDetentRef(offset, velocityY, adjustable, expanded) {
  const projected = offset + velocityY * 0.16
  if (adjustable && !expanded) {
    if (offset < -45 || velocityY < -420 || (offset < -18 && projected < -50)) return 'expand'
  }
  if (adjustable && expanded) {
    if (velocityY < -300) return 'snap'
    if ((offset >= 220 && velocityY >= 0) || (offset > 90 && velocityY > 1100)) return 'dismiss'
    if (offset >= 55 || velocityY > 420 || (offset > 20 && projected >= 60)) return 'collapse'
    return 'snap'
  }
  if (velocityY < -300) return 'snap'
  if (offset >= 72 || velocityY > 480 || (offset > 24 && projected >= 80)) return 'dismiss'
  return 'snap'
}

const RUBBER_BAND_COEFFICIENT = 0.55
function rubberBandRef(offset, dimension, coefficient = RUBBER_BAND_COEFFICIENT) {
  if (dimension <= 0 || offset === 0) return 0
  const sign = offset < 0 ? -1 : 1
  const x = Math.abs(offset)
  return sign * dimension * (1 - 1 / ((x * coefficient) / dimension + 1))
}

function rubberBandFixedRef(offset, dimension, coefficientMilli) {
  if (dimension <= 0 || offset === 0 || coefficientMilli <= 0) return 0
  const sign = offset < 0 ? -1 : 1
  const numeric = Math.abs(offset) * coefficientMilli
  const magnitude = dimension * numeric / (dimension * 1000 + numeric)
  return sign * Math.floor(magnitude + 0.5)
}

function rubberBandNewtonRef(excess) {
  const d = Math.abs(excess)
  if (d === 0) return 0
  const n = d * 1000
  let estimate = n
  for (let i = 0; i < 22; i++) {
    const v = estimate <= 0 ? 1 : Math.min(estimate, 1073741823000)
    estimate = Math.trunc((v + Math.trunc(n / v)) / 2)
  }
  return Math.max(-1073741823, Math.min(1073741823, estimate)) * 2
}

const proportionalRef = (width, percent) => Math.trunc((width * percent + 50) / 100)
function navigationWidthRef(room, count, slot, active) {
  if (slot === 0 || slot > count || (count !== 2 && count !== 3)) return 0
  if (room < 600) return active === slot ? room : 0
  const side = count === 2
    ? Math.min(300, Math.max(240, proportionalRef(room, 36)))
    : Math.min(240, Math.max(Math.min(190, Math.trunc(room / 3)), proportionalRef(room, 27)))
  const middle = count === 2 ? 0
    : Math.min(280, Math.max(Math.min(220, Math.trunc(room / 3)), proportionalRef(room, 34)))
  if (slot === 1) return side
  if (slot < count) return middle
  return Math.max(0, room - side - middle)
}

const SHEET_PANEL = 1
const SHEET_ADJUSTABLE = 2
const SHEET_MEDIUM = 8
const SHEET_UNDERLAY = 32
const SHEET_FULL_SCREEN = 256

function sheetGeometryRef(width, height, left, right, topInset, bottomInset,
  panelX, panelWidth, bits, expanded, tabs, scroll, offset) {
  const pane = (bits & SHEET_PANEL) !== 0
  const cover = (bits & SHEET_FULL_SCREEN) !== 0
  const adjustable = (bits & SHEET_ADJUSTABLE) !== 0
  const mediumFlag = (bits & SHEET_MEDIUM) !== 0
  const layered = (bits & SHEET_UNDERLAY) !== 0
  const resizable = !cover && adjustable
  const large = resizable && expanded
  const medium = !large && mediumFlag
  const displayH = height
  const span = width - left - right
  const wide = span > 600000 && displayH > 520000
  const w = pane ? panelWidth : cover ? span : Math.min(span, wide ? 560000 : 650000)
  const x = pane ? panelX : left + Math.trunc((span - w) / 2)
  const room = displayH - topInset - 8000
  const ideal = medium ? Math.max(390000, Math.trunc(displayH * 56 / 100))
    : Math.max(500000, Math.trunc(displayH * 88 / 100))
  const h = pane || cover ? displayH - topInset
    : large ? room : Math.min(room, Math.min(ideal, 820000))
  const drag = pane || layered || cover ? 0
    : Math.max(resizable ? h - room : 0, Math.min(offset, h - 84000))
  const top = (pane || cover ? topInset
    : (wide ? topInset + Math.trunc((room - h) / 2) : displayH - h)) + drag
  const bottom = top + h - Math.min(0, drag)
  const navH = pane && right >= 72000 ? 82000 : 62000
  const header = top + navH + (tabs !== 0 ? 54000 : 0)
  const boundary = bottom - (wide && !pane && !cover ? 17000 : Math.max(12000, bottomInset))
  const pad = w < 350000 ? 13000 : 18000
  return {
    large,
    top,
    bottom,
    boundary,
    pageLeft: x,
    pageWidth: w,
    mid: x + Math.trunc(w / 2),
    bodyX: x + pad,
    inner: w - pad * 2,
    header,
    limit: Math.min(boundary, displayH - bottomInset),
    navH,
    navY: top + (pane || cover ? (navH === 82000 ? 48000 : 31000) : 37000),
    navStart: x + 9000,
    navEnd: x + w - 9000,
    pad,
    room,
    ideal,
    drag,
    span,
    wide,
    cover,
    scroll: layered ? 0 : scroll,
  }
}

// ---- Package properties ----------------------------------------------------

test('ios-sheets-core is a standalone zero-unsafe, zero-import, no-ld-flags Blood Wasm package', () => {
  assert.ok(existsSync(resolve(root, 'runtime/wasm/ios-sheets-core.mjs')), 'compile ios-sheets-core first')
  const abi = JSON.parse(readFileSync(resolve(pkgDir, 'abi.json'), 'utf8'))
  assert.equal(abi.name, 'ios-sheets-core')
  assert.equal(abi.ws.kind, 'cells')
  assert.equal(abi.ws.count, 256)
  assert.deepEqual(abi.imports, [])
  assert.ok(abi.exports.length >= 60, `expected broad pure export surface, got ${abi.exports.length}`)
  const names = new Set(abi.exports.map(item => item.name))
  for (const mandatory of [
    'sheet_medium_height', 'sheet_ideal_height', 'sheet_wide', 'sheet_height',
    'sheet_drag_offset', 'sheet_frame_top', 'sheet_frame_bottom', 'sheet_boundary',
    'sheet_begin_geometry', 'sheet_keyboard_lift', 'resolve_sheet_detent',
    'sheet_release_name', 'sheet_drag_action', 'rubber_band', 'rubber_band_fixed',
    'rubber_band_newton', 'navigation_column_width', 'navigation_width',
    'accepts_inline', 'split_column_count', 'size_class_code',
    'split_visibility_mask', 'split_collapsed', 'split_active_column',
    'split_primary_width', 'split_secondary_width', 'split_column_width',
    'split_width_usable',
  ]) assert.ok(names.has(mandatory), `missing export ${mandatory}`)

  const packageSource = readFileSync(resolve(pkgDir, 'package.blood'), 'utf8')
  assert.ok(!/ld_flags/.test(packageSource), 'pure Wasm core must not declare wasm-only ld_flags')
  const source = readFileSync(resolve(pkgDir, 'src/lib.blood'), 'utf8')
  assert.ok(!/std\.Unsafe|\bextern\b/.test(source), 'must stay zero-unsafe with no externs')
  assert.ok(!/\blet\s+mut\b/.test(source), 'must not use let mut')
  assert.ok(!/^\s*static\b/m.test(source), 'must not use static globals')

  const generated = readFileSync(resolve(root, 'runtime/wasm/ios-sheets-core.mjs'), 'utf8')
  assert.match(generated, /Generated from blood\/ios-sheets-core\//)
  assert.match(generated, /"imports":\[\]/)
  const core = fresh()
  assert.equal(core.blood, true)
  assert.equal(core.sheet_cell_count(), 256)
  assert.ok(core.cells instanceof BigUint64Array)
  assert.equal(core.cells.length, 256)
  assert.equal(sheetsCore.blood, true)
  assert.equal(splitCore.blood, true)
})

test('runtime/ios/sheets.mjs and split.mjs import and expose the generated core without changing guest exports', () => {
  const sheetsSource = readFileSync(resolve(root, 'runtime/ios/sheets.mjs'), 'utf8')
  const splitSource = readFileSync(resolve(root, 'runtime/ios/split.mjs'), 'utf8')
  assert.match(sheetsSource, /from '\.\.\/wasm\/ios-sheets-core\.mjs'/)
  assert.match(splitSource, /from '\.\.\/wasm\/ios-sheets-core\.mjs'/)
  assert.match(sheetsSource, /makeSheetsCore\(\{\}\)/)
  assert.match(splitSource, /makeSheetsCore\(\{\}\)/)
  assert.match(sheetsSource, /export class Sheets extends Split/)
  assert.match(splitSource, /export class Split extends Changes/)
  assert.ok(sheetsSource.includes('sheet_begin_geometry'))
  assert.ok(splitSource.includes('split_width_usable'))
  assert.deepEqual(SHEET_ACTIONS, ['snap', 'expand', 'collapse', 'dismiss'])
  assert.deepEqual(NavigationSplitVisibility, { automatic: 0, all: 1, doubleColumn: 2, detailOnly: 3 })
  assert.deepEqual(SplitDisplayMode, {
    automatic: 0, secondaryOnly: 1, oneBesideSecondary: 2, twoBesideSecondary: 3, twoDisjoint: 4,
  })
})

// ---- Sheet geometry and release --------------------------------------------

test('sheet detent geometry matches iosdraw frames for phones, tablets, panels and covers', () => {
  const cases = [
    [393000, 852000, 0, 0, 59000, 34000, 0, 0, 10, false, 0, 12345, 24000],
    [1024000, 1366000, 0, 0, 24000, 20000, 0, 0, 10, true, 2, 500, 0],
    [1366000, 1024000, 0, 72000, 24000, 20000, 300000, 280000, 1, false, 0, 0, 0],
    [393000, 852000, 0, 0, 59000, 34000, 0, 0, 10, false, 0, 777, 0],
    [393000, 852000, 0, 0, 59000, 34000, 0, 0, 256 | 32, true, 0, 777, 0],
    [1024000, 1366000, 0, 0, 24000, 20000, 0, 0, 10, false, 0, 123, 999999],
    [393000, 852000, 0, 0, 59000, 34000, 0, 0, 8, false, 0, 42, -50000],
    [300000, 600000, 12000, 8000, 46000, 0, 0, 0, 10 | 16, false, 1, 99, 15000],
  ]
  for (const args of cases) {
    const expected = sheetGeometryRef(...args)
    assert.deepEqual(sheetGeometry(...args), expected, `sheet geometry ${args.join(',')}`)
  }
  // Direct scalar helpers agree with the composite frame computation.
  assert.equal(fresh().sheet_medium_height(852000), 477120)
  assert.equal(fresh().sheet_medium_height(300000), 390000)
  assert.equal(fresh().sheet_medium_height(2000000), 820000)
  assert.equal(fresh().sheet_ideal_height(852000, true), 477120)
  assert.equal(fresh().sheet_ideal_height(852000, false), 749760)
  assert.equal(fresh().sheet_wide(393000, 0, 0, 852000), false)
  assert.equal(fresh().sheet_wide(1024000, 0, 0, 1366000), true)
  assert.equal(fresh().sheet_width(1024000, true, false, false, 280000), 280000)
  assert.equal(fresh().sheet_height(393000, 59000, false, true, false, false), 334000)
  assert.equal(fresh().sheet_drag_offset(999999, false, false, 477120, 785000), 393120)
  assert.equal(fresh().sheet_boundary(876000, false, false, false, 34000), 842000)
  assert.equal(fresh().sheet_nav_height(true, 72000), 82000)
  assert.equal(fresh().sheet_padding(349999), 13000)
  assert.equal(fresh().sheet_padding(350000), 18000)
  assert.equal(fresh().sheet_tool_height(), 52000)
  assert.equal(fresh().sheet_tools_pinned(842000, 0, 852000, 59000, 2), true)
  assert.equal(fresh().sheet_tools_pinned(100000, 0, 852000, 59000, 1), false)
})

test('sheet keyboard lift, tools and fixed drag thresholds preserve selected detents', () => {
  assert.equal(sheetKeyboardLift(398880, 240000, 393000, 852000, 0, 0, 59000, 34000, 10, false), 192880)
  assert.equal(sheetKeyboardLift(398880, 400000, 393000, 852000, 0, 0, 59000, 34000, 10, false), 91000)
  assert.equal(sheetKeyboardLift(398880, 240000, 393000, 852000, 0, 0, 59000, 34000, 10, true), 398880)
  assert.equal(sheetKeyboardLift(24000, 240000, 1024000, 1366000, 0, 0, 24000, 20000, 10, false), 24000)
  assert.equal(sheetKeyboardLift(24000, 240000, 393000, 852000, 0, 0, 59000, 34000, 11, false), 24000)
  assert.equal(sheetKeyboardLift(398880, 0, 393000, 852000, 0, 0, 59000, 34000, 10, false), 398880)
  assert.equal(sheetKeyboardLift(398880, 240000, 393000, 852000, 0, 0, 59000, 34000, 8, false), 398880)
  assert.equal(sheetKeyboardLift(-20000000000, 0, 393000, 852000, 0, 0, 59000, 34000, 10, false), -1073741823)

  assert.equal(sheetDragAction(10, 20, false, true, true), 0)
  assert.equal(sheetDragAction(100, 50, true, true, true), 0)
  assert.equal(sheetDragAction(0, -45001, true, true, false), 1)
  assert.equal(sheetDragAction(0, -45000, true, true, false), 0)
  assert.equal(sheetDragAction(0, 55000, true, true, true), 2)
  assert.equal(sheetDragAction(0, 54999, true, true, true), 0)
  assert.equal(sheetDragAction(0, 72000, true, true, true), 2)
  assert.equal(sheetDragAction(0, 72000, true, true, false), 3)
  assert.equal(sheetDragAction(0, 72000, true, false, false), 3)
  assert.equal(sheetDragAction(0, 71999, true, true, false), 0)
})

test('resolveSheetDetent matches web gesture thresholds across offset, velocity and detent modes', () => {
  const offsets = [-100, -50, -45, -18.1, -18, 0, 20, 24, 55, 72, 90, 105, 220, 230]
  const velocities = [-500, -420, -300, 0, 350, 420, 480, 560, 620, 1100, 1250]
  const core = fresh()
  for (const offset of offsets) {
    for (const velocity of velocities) {
      for (const adjustable of [false, true]) {
        for (const expanded of [false, true]) {
          const expected = resolveSheetDetentRef(offset, velocity, adjustable, expanded)
          const code = core.resolve_sheet_detent(offset, velocity, adjustable, expanded)
          assert.equal(code, SHEET_ACTIONS.indexOf(expected), `${offset},${velocity},${adjustable},${expanded}`)
          assert.equal(sheetsCore.resolve_sheet_detent(offset, velocity, adjustable, expanded), code)
          assert.equal(resolveSheetDetent(offset, velocity, adjustable, expanded), expected)
          assert.equal(sheetReleaseCode(offset, velocity, adjustable, expanded), code)
          assert.equal(sheetReleaseName(code), expected)
        }
      }
    }
  }
  assert.equal(core.sheet_projected_offset(100, 100), 116)
  assert.equal(core.sheet_expand_threshold(), -45)
  assert.equal(core.sheet_collapse_threshold(), 55)
  assert.equal(core.sheet_dismiss_threshold(true, true), 220)
  assert.equal(core.sheet_dismiss_threshold(true, false), 72)
  assert.equal(core.sheet_release_name(9), '')
  assert.equal(sheetReleaseName(9), '')
})

test('rubber-banding matches the asymptotic formula in float and fixed point and Newton reference', () => {
  const core = fresh()
  for (const [offset, dimension] of [
    [0, 600], [120, 852], [-120, 852], [100, 600], [100000, 600], [-5000, 393],
    [1000000, 600000], [0, 0], [10, -1], [500, 200],
  ]) {
    const expected = rubberBandRef(offset, dimension)
    close(core.rubber_band(offset, dimension), expected, 1e-9, `${offset},${dimension}`)
    close(rubberBand(offset, dimension), expected, 1e-9, `wrapper ${offset},${dimension}`)
    if (dimension > 0 && offset !== 0) {
      assert.ok(Math.abs(expected) < dimension)
      assert.ok(Math.abs(expected) <= Math.abs(offset) + 1e-9)
    }
  }
  close(core.rubber_band_coeff(120, 852, 0.9), rubberBandRef(120, 852, 0.9), 1e-9)
  close(rubberBand(120, 852, 0.9), rubberBandRef(120, 852, 0.9), 1e-9)

  for (const [offset, dimension, coefficientMilli] of [
    [0, 852000, 550], [120000, 852000, 550], [-120000, 852000, 550],
    [1000000, 600000, 550], [500000, 393000, 900], [120000, 0, 550], [120000, 852000, 0],
  ]) {
    const expected = rubberBandFixedRef(offset, dimension, coefficientMilli)
    assert.equal(core.rubber_band_fixed(offset, dimension, coefficientMilli), expected)
    if (coefficientMilli === 550) assert.equal(rubberBandFixed(offset, dimension), expected)
    if (coefficientMilli === 550) assert.equal(core.rubber_band_points(offset, dimension), expected)
  }
  assert.equal(rubberBandFixed(120000, 852000, 550), Math.floor(61.25490196078419 * 1000 + 0.5))

  for (const excess of [0, 1, 1000, 22000, -22000, 100000, -100000, 1000000]) {
    const expected = rubberBandNewtonRef(excess)
    assert.equal(core.rubber_band_newton(excess), expected, `newton ${excess}`)
  }
  assert.equal(core.rubber_band_newton(22000), 9380)
  assert.equal(core.rubber_band_newton(100000), 20000)
})

// ---- Split view geometry, visibility and collapse --------------------------

test('navigation split widths, inline placement and size-class thresholds match views rules', () => {
  const core = fresh()
  for (const room of [0, 320, 393, 576, 599, 600, 768, 834, 1024, 1366, 2048]) {
    for (const count of [1, 2, 3, 4]) {
      for (const active of [0, 1, 2, 3]) {
        for (const slot of [0, 1, 2, 3, 4]) {
          const expected = navigationWidthRef(room, count, slot, active)
          assert.equal(core.navigation_width(room, count, slot, active), expected,
            `nav ${room},${count},${slot},${active}`)
          assert.equal(navigationColumnWidth(room, count, slot, active), expected)
        }
      }
    }
  }
  assert.equal(splitProportional(768, 36), 276)
  assert.equal(splitProportional(101, 99), 100)
  assert.equal(core.navigation_column_width(1024, 3, 3, 1), 504)
  assert.equal(core.navigation_column_width(576, 2, 2, 2), 576)

  assert.equal(core.accepts_inline(2, false, false, false), true)
  assert.equal(core.accepts_inline(1, true, true, false), true)
  assert.equal(core.accepts_inline(1, false, true, false), false)
  assert.equal(core.accepts_inline(2, true, true, true), false)
  assert.equal(acceptsInline(2, false, false, false), true)

  assert.equal(core.detail_first(1, true, true, false), true)
  assert.equal(core.detail_first(2, true, true, false), false)
  assert.equal(core.detail_first(2, true, true, true), true)
  assert.equal(splitColumnCount(1, true, true, false), 1)
  assert.equal(splitColumnCount(2, false, false, false), 2)
  assert.equal(splitColumnCount(3, true, true, false), 3)
  assert.equal(splitColumnCount(3, true, true, true), 2)
  assert.equal(splitColumnCount(4, false, false, false), 3)
  assert.equal(splitColumnCount(1, false, false, false), 0)

  for (const vertical of [false, true]) {
    const threshold = vertical ? 500 : 600
    assert.equal(core.size_class_regular(threshold - 1, vertical), false)
    assert.equal(core.size_class_regular(threshold, vertical), true)
    assert.equal(core.size_class_code(threshold - 1, vertical), 1)
    assert.equal(core.size_class_code(threshold, vertical), 2)
    assert.equal(splitSizeClass(threshold - 1, vertical), 1)
    assert.equal(splitSizeClass(threshold, vertical), 2)
  }
  assert.equal(core.horizontal_size_class(393), 1)
  assert.equal(core.horizontal_size_class(1024), 2)
  assert.equal(core.vertical_size_class(852), 2)
})

test('split visibility modes, collapse decisions and UISplit column widths release hidden room', () => {
  const core = fresh()
  assert.equal(core.navigation_visibility_all(), 1)
  assert.equal(core.navigation_visibility_double_column(), 2)
  assert.equal(core.navigation_visibility_detail_only(), 3)
  assert.equal(core.split_display_one_beside_secondary(), 2)
  assert.equal(core.split_display_two_disjoint(), 4)
  assert.equal(core.split_popcount(7), 3)
  assert.equal(core.split_popcount(0xffffffffffffffffn), 64)

  for (const regular of [false, true]) {
    for (let visibility = 0; visibility <= 3; visibility++) {
      for (let displayMode = 0; displayMode <= 4; displayMode++) {
        for (let count = 0; count <= 4; count++) {
          for (const active of [0, 1, 2, 3, 9]) {
            const mask = core.split_visibility_mask(regular, visibility, displayMode, count, active)
            assert.equal(splitVisibilityMask(regular, visibility, displayMode, count, active), mask)
            const visible = []
            const n = Math.min(count, 3)
            for (let col = 1; col <= 3; col++) {
              const isVisible = (mask & (2 ** (col - 1))) !== 0
              if (isVisible) visible.push(col)
              assert.equal(core.split_column_visible(regular, visibility, displayMode, count, active, col), isVisible)
            }
            assert.ok(mask <= 7)
            if (!regular) assert.equal(visible.length, count === 0 ? 0 : 1)
            const collapsed = core.split_collapsed(regular, visibility, displayMode, count)
            assert.equal(splitCollapsed(regular, visibility, displayMode, count), collapsed)
            assert.equal(collapsed, !regular || count <= 1 || visible.length <= 1)
            const chosen = core.split_active_column(regular, visibility, displayMode, count, active)
            assert.equal(splitActiveColumn(regular, visibility, displayMode, count, active), chosen)
            if (count > 0) assert.ok(chosen >= 1 && chosen <= n, `active ${chosen}/${n}`)
          }
        }
      }
    }
  }

  assert.equal(core.split_visibility_mask(true, 0, 0, 3, 1), 7)
  assert.equal(core.split_visibility_mask(true, 2, 0, 3, 1), 6)
  assert.equal(core.split_visibility_mask(true, 3, 0, 3, 1), 4)
  assert.equal(core.split_visibility_mask(false, 0, 0, 3, 2), 2)
  assert.equal(core.split_collapsed(false, 0, 0, 3), true)
  assert.equal(core.split_collapsed(true, 0, 0, 3), false)
  assert.equal(core.split_collapsed(true, 3, 0, 3), true)
  assert.equal(core.split_active_column(true, 2, 0, 3, 1), 3)
  assert.equal(core.split_active_column(false, 0, 0, 3, 2), 2)

  for (const [room, fraction, min, max] of [
    [1024, 250, 320, 400], [1024, 500, 100, 900], [300, 250, 320, 400], [800, 250, 100, 50],
  ]) {
    const low = Math.min(min, room)
    const high = Math.max(low, Math.min(max, room))
    const proposed = Math.trunc((room * fraction + 500) / 1000)
    const expected = Math.max(low, Math.min(high, proposed))
    assert.equal(core.split_primary_width(room, fraction, min, max), expected)
    assert.equal(splitPrimaryWidth(room, fraction, min, max), expected)
    assert.equal(core.split_supplementary_width(room, fraction, min, max), expected)
    assert.equal(splitSupplementaryWidth(room, fraction, min, max), expected)
  }
  assert.equal(core.split_primary_width(1024, 250, 320, 400), 320)
  assert.equal(core.split_secondary_width(1024, 320, 256), 448)
  assert.equal(splitSecondaryWidth(500, 320, 256), 0)

  const widthCases = [
    [1024, true, 0, 0, 3, 1, 1, 320, 256],
    [1024, true, 0, 0, 3, 1, 2, 320, 256],
    [1024, true, 0, 0, 3, 1, 3, 320, 256],
    [1024, true, 3, 0, 3, 1, 2, 320, 256],
    [1024, true, 3, 0, 3, 1, 3, 320, 256],
    [1024, true, 2, 0, 3, 1, 2, 320, 256],
    [1024, true, 2, 0, 3, 1, 3, 320, 256],
    [1024, false, 0, 0, 3, 2, 4, 320, 256],
    [1024, false, 0, 0, 3, 2, 3, 320, 256],
    [1024, true, 0, 0, 3, 1, 4, 320, 256],
  ]
  for (const args of widthCases) {
    const [room, regular, visibility, displayMode, count, active, column, primary, supp] = args
    const n = Math.min(count, 3)
    const mask = core.split_visibility_mask(regular, visibility, displayMode, count, active)
    let expected
    if (!regular) expected = column === 4 ? room : 0
    else if (column === 4 || column < 1 || column > n) expected = 0
    else if ((mask & (2 ** (column - 1))) === 0) expected = 0
    else {
      const p = (mask & 1) !== 0 ? Math.min(primary, room) : 0
      const s = (mask & 2) !== 0 ? Math.min(supp, Math.max(0, room - p)) : 0
      expected = column === 1 ? p : column === 2 ? s : Math.max(0, room - p - s)
    }
    assert.equal(core.split_column_width(...args), expected, `width ${args.join(',')}`)
    assert.equal(splitColumnWidth(...args), expected)
  }
  assert.equal(core.split_column_width(1024, true, 3, 0, 3, 1, 3, 320, 256), 1024)
  assert.equal(core.split_column_width(1024, true, 2, 0, 3, 1, 3, 320, 256), 768)
  assert.equal(core.split_column_width(1024, false, 0, 0, 3, 2, 4, 320, 256), 1024)

  const usableCases = [
    [0, false, true], [0.5, false, false], [1, false, false], [1.0001, false, true],
    [285, false, true], [-0, false, true], [-1, false, false], [0, true, true],
    [0.5, true, true], [-1, true, false], [Infinity, true, false], [NaN, true, false],
    [1e300, true, true], [Infinity, false, false], [NaN, false, false],
  ]
  for (const [width, maximum, expected] of usableCases) {
    assert.equal(core.split_width_usable(width, maximum), expected)
    assert.equal(splitWidthUsable(width, maximum), expected)
  }
  // Runtime class methods delegate to the generated engine without a guest.
  assert.equal(sheetsCore.resolve_sheet_detent(0, 0, false, false), 0)
  assert.equal(splitCore.navigation_column_width(1024, 3, 3, 1), 504)
})
