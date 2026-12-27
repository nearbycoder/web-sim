import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import makeCore from '../runtime/wasm/web-ios-date-core.mjs'

const root = resolve(import.meta.dirname, '..')
const core = makeCore({})
const generated = readFileSync(resolve(root, 'runtime/wasm/web-ios-date-core.mjs'), 'utf8')
const encoded = generated.match(/bloodModule\('([^']+)'/)[1]
const binary = Buffer.from(encoded, 'base64')
const wall = (y, m, d, h = 0, mi = 0) => (((y * 12 + (m - 1)) * 32 + d) * 1440 + h * 60 + mi)

test('web-ios-date-core is a pure zero-unsafe zero-import Blood Wasm engine', () => {
  const source = readFileSync(resolve(root, 'blood/web-ios-date-core/src/lib.blood'), 'utf8')
  const tests = readFileSync(resolve(root, 'blood/web-ios-date-core/src/lib_tests.blood'), 'utf8')
  const manifest = readFileSync(resolve(root, 'blood/web-ios-date-core/package.blood'), 'utf8')
  const abi = JSON.parse(readFileSync(resolve(root, 'blood/web-ios-date-core/abi.json'), 'utf8'))
  assert.ok(existsSync(resolve(root, 'blood/web-ios-date-core/src/lib_tests.blood')))
  assert.match(manifest, /name:\s*"web-ios-date-core"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  assert.doesNotMatch(source, /std\.Unsafe|@unsafe|\bextern\b|\blet\s+mut\b|\bstatic\b/)
  assert.doesNotMatch(tests, /std\.Unsafe|\bextern\b/)
  assert.match(tests, /^test /m)
  assert.equal(abi.name, 'web-ios-date-core')
  assert.deepEqual(abi.imports, [])
  assert.equal(abi.ws, null)
  assert.ok(abi.exports.length >= 60)
  assert.match(generated, /^\/\/ Generated from blood\/web-ios-date-core\//)
  assert.match(generated, /"imports":\[\]/)
  assert.equal(core.blood, true)
  assert.equal(typeof core.raw, 'object')
  const mod = new WebAssembly.Module(binary)
  assert.equal(WebAssembly.Module.imports(mod).length, 0)
  const names = new Set(WebAssembly.Module.exports(mod).map(entry => entry.name))
  for (const spec of abi.exports) {
    assert.ok(names.has(spec.wasm ?? spec.name), spec.name)
    assert.equal(typeof core[spec.name], 'function', spec.name)
  }
  assert.ok(binary.length > 0 && binary.length < 512 * 1024, `unexpected Wasm size ${binary.length}`)
})

test('web/ios-date.ts and web/ios-status.ts are wired to the Blood core', () => {
  const date = readFileSync(resolve(root, 'web/ios-date.ts'), 'utf8')
  const status = readFileSync(resolve(root, 'web/ios-status.ts'), 'utf8')
  assert.match(date, /import makeWebIosDateCore from '\.\.\/runtime\/wasm\/web-ios-date-core\.mjs'/)
  assert.match(date, /dateCore\.date_normalize_iso\(/)
  assert.match(status, /import makeWebIosDateCore from '\.\.\/runtime\/wasm\/web-ios-date-core\.mjs'/)
  assert.match(status, /statusCore\.status_layout\(/)
  assert.match(status, /statusCore\.format_status_clock\(/)
})

test('calendar month-grid math matches leap years, weekdays and cell geometry', () => {
  assert.equal(core.is_leap_year(2000), true)
  assert.equal(core.is_leap_year(2100), false)
  assert.equal(core.is_leap_year(2024), true)
  assert.equal(core.days_in_month(2000, 2), 29)
  assert.equal(core.days_in_month(2100, 2), 28)
  assert.equal(core.days_in_month(2032, 4), 30)
  assert.equal(core.days_in_month(2032, 13), 0)

  const feb2000 = core.date_month_key(2000, 2)
  const mar2032 = core.date_month_key(2032, 3)
  assert.equal(feb2000, 24001)
  assert.equal(mar2032, 24386)
  assert.equal(core.date_days(feb2000), 29)
  assert.equal(core.date_days(mar2032), 31)
  assert.equal(core.date_weekday(feb2000), 2)
  assert.equal(core.date_weekday(mar2032), 1)
  assert.equal(core.date_weekday_of(2000, 2, 29), 2)
  assert.equal(core.date_weekday_of(2032, 3, 13), 6)
  assert.equal(core.date_weekday_of(2032, 2, 30), 7)
  assert.equal(core.date_month_weeks(feb2000), 5)
  assert.equal(core.date_month_weeks(mar2032), 5)

  assert.equal(core.date_cell_index(mar2032, 13), 13)
  assert.equal(core.date_cell_index(mar2032, 32), -1)
  assert.equal(core.date_cell_row(mar2032, 13), 1)
  assert.equal(core.date_cell_col(mar2032, 13), 6)
  assert.equal(core.date_cell_weekend(mar2032, 13), true)
  assert.equal(core.date_cell_weekend(mar2032, 15), false)

  assert.equal(core.date_month_name(mar2032), 'March')
  assert.equal(core.date_month_short(mar2032), 'Mar')
  const grid = JSON.parse(core.calendar_grid(feb2000))
  assert.equal(grid.year, 2000)
  assert.equal(grid.month, 2)
  assert.equal(grid.monthName, 'February')
  assert.equal(grid.firstWeekday, 2)
  assert.equal(grid.days, 29)
  assert.equal(grid.weeks, 5)
  assert.deepEqual(grid.cells[0], { day: 1, index: 2, row: 0, col: 2, weekend: false })
  assert.deepEqual(grid.cells[28], { day: 29, index: 30, row: 4, col: 2, weekend: false })

  assert.deepEqual(JSON.parse(core.calendar_cell_geometry(mar2032, 13, 0, 0, 358000, 400000)), {
    x: 306852, y: 100800, width: 51142, height: 74800, cx: 332423, cy: 138200,
    radius: 19500, fontSize: 17500, index: 13, row: 1, col: 6, weekend: true,
  })
  assert.equal(core.calendar_cell_geometry(mar2032, 0, 0, 0, 358000, 400000), '{}')
  assert.deepEqual(JSON.parse(core.calendar_month_cell_geometry(5, 0, 0, 300000, 400000)), {
    x: 200000, y: 100000, width: 100000, height: 100000,
    cx: 250000, cy: 150000, fontSize: 38000, index: 5, row: 1, col: 2,
  })
})

test('civil date parsing, validation, captions and time formatting match iOS', () => {
  assert.equal(core.date_parse_date('2032-03-13'), 1123725600)
  assert.equal(core.date_parse_wall('2032-03-13T10:00'), 1123726200)
  assert.equal(core.date_parse_iso('2032-03-13T10:00'), 1123726200)
  assert.equal(core.date_parse_iso('2032-3-13'), 0)
  assert.equal(core.date_parse_wall('2100-02-29T11:22'), 0)
  assert.equal(core.date_parse_wall('2032-02-29T24:00'), 0)
  assert.equal(core.date_parse_wall('2032-02-29T12:60'), 0)
  assert.equal(core.date_parse_wall('2032-05-03T12:30Z'), 0)

  assert.equal(core.date_format_date(1123725600), '2032-03-13')
  assert.equal(core.date_format_datetime(1123726200), '2032-03-13T10:00')
  assert.equal(core.date_format_result(1123726200, 1), '2032-03-13')
  assert.equal(core.date_format_result(1123726200, 3), '2032-03-13T10:00')
  assert.equal(core.date_normalize_iso('2032-03-13'), '2032-03-13')
  assert.equal(core.date_normalize_iso('2032-03-13T10:05'), '2032-03-13T10:05')
  assert.equal(core.date_normalize_iso('2032-3-13'), '')

  assert.equal(core.date_clock(0), '12:00 AM')
  assert.equal(core.date_clock(720), '12:00 PM')
  assert.equal(core.date_clock(1439), '11:59 PM')
  assert.equal(core.date_clock(65), '1:05 AM')
  assert.equal(core.date_hour(0), 12)
  assert.equal(core.date_hour(780), 1)
  assert.equal(core.date_digits(7), '07')
  assert.equal(core.format_time_12h(0, 0), '12:00 AM')
  assert.equal(core.format_time_12h(12, 5), '12:05 PM')
  assert.equal(core.format_status_clock(16, 11), '4:11')
  assert.equal(core.format_time_24h(16, 11), '16:11')

  const stamp = wall(2032, 3, 13, 13, 45)
  assert.equal(core.date_caption(stamp, 1), 'Mar 13, 2032')
  assert.equal(core.date_caption(stamp, 2), '1:45 PM')
  assert.equal(core.date_caption(stamp, 3), 'Mar 13, 2032  1:45 PM')
  assert.equal(core.date_caption(0, 1), '—')
  assert.equal(core.date_part_name(1), 'Date')
  assert.equal(core.date_part_name(2), 'Time')
  assert.equal(core.date_part_name(3), 'Date & Time')
  assert.equal(core.format_battery_label(false, 94), '94% battery')
  assert.equal(core.format_battery_label(true, 100), 'Charging · 100%')
})

test('date-picker ranges, wheel wrapping, clamping and option codes', () => {
  const original = core.date_parse_wall('2032-03-13T10:00')
  const first = core.date_parse_date('2032-03-13')
  const last = core.date_parse_date('2032-03-15')
  const mar2032 = core.date_month_key(2032, 3)
  assert.equal(core.date_clamp(5, 1, 3), 3)
  assert.equal(core.date_clamp(0, 1, 3), 1)
  assert.equal(core.date_first_midnight(first), first)
  assert.equal(core.date_first_midnight(first + 720), first + 1440)
  assert.equal(core.date_first_midnight(core.date_parse_wall('2000-01-31T11:00')),
    core.date_parse_date('2000-02-01'))
  assert.deepEqual(JSON.parse(core.date_range(original, first, last, 1)),
    { lo: 1123725600, hi: 1123728480 })
  assert.deepEqual(JSON.parse(core.date_range(original, first, last, 2)),
    { lo: 1123725600, hi: 1123727039 })
  assert.deepEqual(JSON.parse(core.date_range(0, first, last, 1)), { lo: 1, hi: 0 })
  assert.equal(core.date_open_wall(original, 1, core.date_parse_wall('2032-03-13T12:00'), last),
    core.date_parse_date('2032-03-14'))
  assert.equal(core.date_open_wall(original, 3, first, last), original)
  assert.equal(core.date_open_wall(original, 3, last, first), 0)
  assert.equal(core.date_navigate(mar2032, first, last, false, true), mar2032)
  assert.equal(core.date_navigate(mar2032, first, last, true, true), mar2032)
  assert.equal(core.date_nav_enabled(mar2032, first, last, false, true), false)
  assert.equal(core.date_day_allowed(first, last, 780365), true)
  assert.equal(core.date_day_allowed(first, last, 780368), false)

  const hi30 = original + 30
  const dayLo = core.date_parse_date('2032-03-13')
  const dayHi = core.date_parse_wall('2032-03-13T23:59')
  assert.equal(core.date_time_option(original, original, hi30, 600, 60), 700)
  assert.equal(core.date_time_option(original, original, hi30, 660, 60), 0)
  assert.equal(core.date_step(original, dayLo, dayHi, false, false, 1), 759)
  assert.equal(core.date_step(original, dayLo, dayHi, true, true, 1), 760)
  assert.equal(core.date_apply_time(original, dayLo, dayHi, 715), original + 15)
  assert.equal(core.date_apply_day(mar2032, 25, core.date_parse_wall('2032-03-13T10:30'),
    dayLo, core.date_parse_date('2032-03-15')), core.date_parse_date('2032-03-15'))
  assert.equal(core.date_apply_day(mar2032, 25, original, dayLo,
    core.date_parse_wall('2032-03-15T23:59')), core.date_parse_wall('2032-03-15T10:00'))
  assert.equal(core.date_apply_month(mar2032, 4, core.date_parse_date('2032-03-01'),
    core.date_parse_date('2032-05-31')), core.date_month_key(2032, 5))
  assert.equal(core.date_period_option(wall(2032, 3, 13, 13, 45), dayLo, dayHi, 1), 925)
  assert.equal(core.date_quarter_option(wall(2032, 3, 13, 13, 45), dayLo, dayHi, 3), 925)

  assert.equal(core.date_wheel_steps(500, 10000, true), 1)
  assert.equal(core.date_wheel_steps(0, 10000, true), 0)
  assert.equal(core.date_wheel_steps(-20000, 10000, true), 2)
  assert.equal(core.date_wheel_offset(true, 1), 1)
  assert.equal(core.date_wheel_offset(false, 1), 59)
  assert.equal(core.date_wheel_offset(false, 0), 60)
  assert.equal(core.date_wheel_value(wall(2032, 3, 13, 13, 45), true, true, 1), '2')
  assert.equal(core.date_wheel_value(wall(2032, 3, 13, 13, 45), false, false, 1), '44')
  assert.deepEqual(JSON.parse(core.date_wheel_roll(wall(2032, 3, 13, 13, 45), dayLo, dayHi,
    false, 15000, 10000, false)), { wall: 1123726427, taken: 2, steps: 2, n: 2, limit: 5000, shift: 5000 })
  assert.deepEqual(JSON.parse(core.date_wheel_roll(core.date_parse_wall('2032-03-13T10:28'),
    original, hi30, false, 30000, 10000, false)),
    { wall: 1123726230, taken: 2, steps: 3, n: 3, limit: 6000, shift: -6000 })
})

test('status-bar mode, battery, signal and top/column geometry', () => {
  assert.equal(core.status_mode(54000, 0), 1)
  assert.equal(core.status_mode(0, 84000), 2)
  assert.equal(core.status_mode(0, 0), 0)
  assert.equal(core.status_level(-5), 0)
  assert.equal(core.status_level(94000), 94)
  assert.equal(core.status_level(100500), 100)
  assert.equal(core.status_accent_kind(true, 10000), 1)
  assert.equal(core.status_accent_kind(false, 20000), 2)
  assert.equal(core.status_accent_kind(false, 20001), 0)
  assert.equal(core.status_accent_color(true, 10000), '#30d158')
  assert.equal(core.status_accent_color(false, 20000), '#ff453a')
  assert.equal(core.status_accent_color(false, 50000), '')
  assert.equal(core.status_theme_color(true, 0), '#ffffff')
  assert.equal(core.status_theme_color(false, 0), '#101012')
  assert.equal(core.status_theme_color(true, 1), '#ffffff44')
  assert.equal(core.status_theme_color(false, 2), '#10101245')

  assert.deepEqual(JSON.parse(core.status_bars(10000, 20000)), {
    base: 25500,
    bars: [
      { x: 1500, y: 21500, w: 3300, h: 4000, r: 1000 },
      { x: 6100, y: 19100, w: 3300, h: 6400, r: 1000 },
      { x: 10700, y: 16700, w: 3300, h: 8800, r: 1000 },
      { x: 15300, y: 14300, w: 3300, h: 11200, r: 1000 },
    ],
  })
  const wifi = JSON.parse(core.status_wifi(10000, 20000))
  assert.deepEqual(wifi.dot, { x: 8200, y: 21500, w: 3600, h: 3600, r: 1800 })
  assert.equal(wifi.arcs.length, 2)
  assert.deepEqual(wifi.arcs[1], { x: 10000, y: 25500, r: 10600, start: 228600, end: 311400, weight: 2300 })

  const top = JSON.parse(core.status_top_layout(390000, 54000, false))
  assert.equal(top.modern, true)
  assert.equal(top.edge, 18000)
  assert.equal(top.clockX, 72000)
  assert.equal(top.clockSize, 16500)
  assert.equal(top.batteryX, 345000)
  assert.equal(top.batteryH, 12500)

  const battery = JSON.parse(core.status_top_battery(390000, 54000, false, 94000, false))
  assert.equal(battery.fillW, 22560)
  assert.equal(battery.level, 94)
  assert.equal(battery.accentKind, 0)
  const signal = JSON.parse(core.status_top_signal(390000, 54000, false, true, true, false))
  assert.equal(signal.barX, 310000)
  assert.equal(signal.wifiX, 331000)
  assert.equal(signal.showWifi, true)

  const column = JSON.parse(core.status_column_layout(368000, true, 100000, false, true, true, false))
  assert.equal(column.x, 320000)
  assert.equal(column.boxX, 300000)
  assert.equal(column.clockY, 151000)
  assert.equal(column.batteryTextSize, 9200)
  assert.equal(column.gap, 47000)
  assert.equal(column.sweep, 73000)
  assert.equal(column.leftEnd, 223000)
  assert.equal(column.rightStart, 317000)
  assert.equal(column.dots.length, 4)
  assert.equal(column.dotRole, 0)
  assert.equal(column.showWifi, true)

  const offline = JSON.parse(core.status_column_layout(368000, true, 0, false, false, false, true))
  assert.equal(offline.level, 0)
  assert.equal(offline.showBars, false)
  assert.equal(offline.showFlight, true)
  assert.equal(offline.flightY, 186000)
  assert.equal(offline.dotRole, 1)

  const plan = JSON.parse(core.status_layout(368000, 0, 84000, false, true, true,
    94000, false, true, true, false))
  assert.equal(plan.mode, 2)
  assert.equal(plan.level, 94)
  assert.equal(plan.column.x, 320000)
  assert.equal(plan.top, null)
  const topPlan = JSON.parse(core.status_layout(390000, 54000, 0, false, false, true,
    15000, false, true, false, false))
  assert.equal(topPlan.mode, 1)
  assert.equal(topPlan.accentKind, 2)
  assert.equal(topPlan.accent, '#ff453a')
  assert.equal(topPlan.column, null)
})
