import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { calendarHost, calendarInput, calendarNextDay } from '../runtime/ios/calendar.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc = await MUnicorn()
const oil = await loadOil(await readFile('public/ios.wasm'))
const epoch = 978307200
const year = 4, month = 8, day = 16, hour = 32, minute = 64, second = 128
const weekday = 512, weekOfYear = 8192, weekYear = 16384, nanosecond = 32768
const setClockSymbol = '4date13bySettingHour6minute6second2of14matchingPolicy012repeatedTimeK09directionAA4DateVSgSi_S2iAmC08MatchingK0OAC08RepeatedmK0OAC15SearchDirectionOtF'
const bits = value => new BigUint64Array(new Float64Array([value]).buffer)[0]

function fixture(t, timeZone = 'UTC', locale = 'en-US') {
  const g = new Views(uc, arm64Fixture(put => put(0x200, 0xd65f03c0)), { oil, locale, timeZone, online: false })
  t.after(() => g.close())
  const cls = name => g.symbol('_OBJC_CLASS_$_' + name)
  const raw = (obj, selector, ...args) => g.call(g.symbol('_objc_msgSend'), [obj, g.cstring(selector), ...args])[0]
  const send = (...args) => Number(raw(...args))
  const value = obj => g.objects.get(obj)?.value
  const str = text => g.object('NSString', text)
  const date = iso => g.object('NSDate', Date.parse(iso) / 1000 - epoch)
  const iso = obj => new Date(Math.round((value(obj) + epoch) * 1000)).toISOString()
  const components = fields => g.object('NSDateComponents', fields)
  const calendar = send(cls('NSCalendar'), 'currentCalendar')
  const make = name => send(send(cls(name), 'alloc'), 'init')
  const zone = name => send(cls('NSTimeZone'), 'timeZoneWithName:', str(name))
  return { g, cls, raw, send, value, str, date, iso, components, calendar, make, zone }
}

test('date picker inputs use guest wall time, preserve explicit offsets and advance by a civil day', () => {
  const g = { options: { timeZone: 'America/Los_Angeles' } }
  assert.equal(calendarInput(g, '2032-03-01'), Date.parse('2032-03-01T08:00Z'))
  assert.equal(calendarInput(g, '2032-03-01T00:00'), Date.parse('2032-03-01T08:00Z'))
  assert.equal(calendarInput(g, '2032-03-01T00:00Z'), Date.parse('2032-03-01T00:00Z'))
  assert.equal(calendarInput(g, '2032-03-01T09:00+09:00'), Date.parse('2032-03-01T00:00Z'))
  assert.ok(Number.isNaN(calendarInput(g, '2031-02-29')))
  for (const [date, hours] of [['2024-03-10', 23], ['2024-11-03', 25]]) {
    const seconds = calendarInput(g, date) / 1000 - epoch + 0.0000321
    assert.equal(calendarNextDay(g, seconds), seconds + hours * 3600)
  }
  g.options.timeZone = 'Asia/Kathmandu'
  assert.equal(calendarInput(g, '2032-03-01'), Date.parse('2032-02-29T18:15Z'))
  assert.equal(calendarNextDay(g, 0), 86400)
})

test('civil days cross both DST transitions while elapsed hours keep their duration', t => {
  const { calendar, send, date, iso, value, components } = fixture(t, 'America/New_York')
  const add = (unit, n, from) => send(calendar, 'dateByAddingUnit:value:toDate:options:', unit, n, from, 0)
  const diff = (units, a, b) => value(send(calendar, 'components:fromDate:toDate:options:', units, a, b, 0))
  for (const [start, next, length, midnight] of [
    ['2024-03-09T17:00Z', '2024-03-10T16:00Z', 23, '2024-03-10T05:00:00.000Z'],
    ['2024-11-02T16:00Z', '2024-11-03T17:00Z', 25, '2024-11-03T04:00:00.000Z'],
  ]) {
    const a = date(start), b = date(next)
    assert.equal(iso(add(day, 1, a)), iso(b))
    assert.equal(iso(add(day, -1, b)), iso(a))
    assert.notEqual(iso(add(hour, 24, a)), iso(b))
    assert.equal(iso(send(calendar, 'startOfDayForDate:', b)), midnight)
    assert.deepEqual(diff(day | hour, a, b), { day: 1, hour: 0 })
    assert.deepEqual(diff(hour, a, b), { hour: length })
    assert.deepEqual(diff(hour, b, a), { hour: -length })
  }
  const local = fields => iso(send(calendar, 'dateFromComponents:', components({ year: 2024, minute: 30, ...fields })))
  assert.equal(local({ month: 3, day: 10, hour: 2 }), '2024-03-10T07:30:00.000Z')
  assert.equal(local({ month: 11, day: 3, hour: 1 }), '2024-11-03T05:30:00.000Z')
})

test('component masks, signed words, leap days and ISO week years survive guest dispatch', t => {
  const { g, cls, raw, send, value, str, date, iso, components, calendar, make } = fixture(t)
  const empty = make('NSDateComponents')
  const undefinedComponent = 0x7fffffffffffffffn
  assert.equal(raw(empty, 'day'), undefinedComponent)
  send(empty, 'setDay:', -1)
  assert.equal(BigInt.asIntN(64, raw(empty, 'day')), -1n)
  send(empty, 'setDay:', undefinedComponent)
  assert.deepEqual(value(empty), {})
  for (const [from, change, expected] of [
    ['2024-01-31', { month: 1 }, '2024-02-29'], ['2024-02-29', { year: 1 }, '2025-02-28'],
    ['1900-03-31', { month: -1 }, '1900-02-28'], ['0099-12-31', { day: 1 }, '0100-01-01'],
  ]) {
    const out = send(calendar, 'dateByAddingComponents:toDate:options:', components(change), date(from), 0)
    assert.equal(iso(out), expected + 'T00:00:00.000Z')
  }
  const cal = send(cls('NSCalendar'), 'calendarWithIdentifier:', str('iso8601'))
  const jan = date('2021-01-01')
  const weeks = send(cal, 'components:fromDate:', weekOfYear | weekYear | weekday, jan)
  assert.deepEqual(value(weeks), { weekOfYear: 53, yearForWeekOfYear: 2020, weekday: 6 })
  assert.equal(iso(send(cal, 'dateFromComponents:', weeks)), iso(jan))
  const mask = year | month | day | hour | minute | second
  const preEpoch = date('1969-12-31T23:59:59Z')
  assert.deepEqual(value(send(cal, 'components:fromDate:', mask, preEpoch)),
    { year: 1969, month: 12, day: 31, hour: 23, minute: 59, second: 59 })
  const diff = send(cal, 'components:fromDate:toDate:options:', second | nanosecond,
    g.object('NSDate', 0), g.object('NSDate', 0.000000321), 0)
  assert.deepEqual(value(diff), { second: 0, nanosecond: 321 })
})

test('locale components, signed fixed offsets and named zones use simulator settings', t => {
  const { cls, raw, send, value, str, date, calendar, zone } = fixture(t, 'America/Los_Angeles')
  const locale = send(cls('NSLocale'), 'localeWithLocaleIdentifier:', str('zh_Hant_TW'))
  assert.equal(value(send(locale, 'languageCode')), 'zh')
  assert.equal(value(send(locale, 'countryCode')), 'TW')
  const ny = send(cls('NSTimeZone'), 'timeZoneWithAbbreviation:', str('EST'))
  const offset = (tz, when) => Number(BigInt.asIntN(64, raw(tz, 'secondsFromGMTForDate:', date(when))))
  assert.equal(offset(ny, '2025-01-01'), -18000)
  assert.equal(offset(ny, '2025-07-01'), -14400)
  const fixed = send(cls('NSTimeZone'), 'timeZoneForSecondsFromGMT:', -12600)
  assert.equal(value(send(fixed, 'name')), 'GMT-03:30')
  assert.equal(offset(zone('GMT-0330'), '2025-07-01'), -12600)
  assert.equal(zone('GMT+24:01'), 0)
  assert.equal(zone('Unknown/City'), 0)
  const instant = date('2024-01-01T04:15Z')
  assert.equal(send(calendar, 'component:fromDate:', day, instant), 31)
  send(calendar, 'setTimeZone:', fixed)
  assert.equal(send(calendar, 'component:fromDate:', day, instant), 1)
  assert.equal(send(calendar, 'component:fromDate:', minute, instant), 45)
})

test('calendar weekend predicates follow locale week data and local midnight', t => {
  const { calendar, g, send, date } = fixture(t, 'Africa/Cairo', 'ar-EG')
  const fri = date('2025-02-06T23:00:00Z'), sun = date('2025-02-08T23:00:00Z')
  assert.equal(send(calendar, 'firstWeekday'), 7)
  assert.equal(send(calendar, 'isDateInWeekend:', fri), 1)
  assert.equal(send(calendar, 'isDateInWeekend:', sun), 0)
  send(calendar, 'setLocale:', g.object('NSLocale', 'en-US'))
  assert.equal(send(calendar, 'firstWeekday'), 1)
  assert.equal(send(calendar, 'isDateInWeekend:', fri), 0)
  assert.equal(send(calendar, 'isDateInWeekend:', sun), 1)
  send(calendar, 'setFirstWeekday:', 3)
  send(calendar, 'setMinimumDaysInFirstWeek:', 5)
  send(calendar, 'setLocale:', g.object('NSLocale', 'en-GB'))
  assert.equal(send(calendar, 'firstWeekday'), 3)
  assert.equal(send(calendar, 'minimumDaysInFirstWeek'), 5)
})

test('ISO formats round-trip compact, extended and fractional values in a quarter-hour zone', t => {
  const { make, send, value, zone, date, str, iso } = fixture(t, 'America/Chicago')
  const fmt = make('NSISO8601DateFormatter')
  const instant = date('2024-02-29T20:15:09.123Z')
  const parse = text => send(fmt, 'dateFromString:', str(text))
  assert.equal(send(fmt, 'formatOptions'), 1907)
  assert.equal(value(send(fmt, 'stringFromDate:', instant)), '2024-02-29T20:15:09Z')
  send(fmt, 'setTimeZone:', zone('Asia/Kathmandu'))
  for (const [flags, expected] of [
    [1907 | 2048, '2024-03-01T02:00:09.123+05:45'],
    [1 | 2 | 16 | 32 | 64 | 128 | 2048, '20240301 020009.123+0545'],
    [1 | 2 | 16 | 32 | 256 | 512 | 2048, '2024-03-01T02:00:09.123'],
  ]) {
    send(fmt, 'setFormatOptions:', flags)
    assert.equal(value(send(fmt, 'stringFromDate:', instant)), expected)
    assert.equal(iso(parse(expected)), iso(instant))
  }
  assert.equal(iso(parse('2024-03-01')), '2024-02-29T18:15:00.000Z')
  assert.equal(iso(parse('20240229T201509.123Z')), iso(instant))
  for (const text of ['2023-02-29', '2024-04-31', '2024-03-01T09:61:00', '2024-03-01T00:00:00+01:60', '']) {
    assert.equal(parse(text), 0, text)
  }
})

test('week and ordinal ISO options validate leap years and cross Gregorian year boundaries', t => {
  const { make, send, value, str, date, iso } = fixture(t)
  const fmt = make('NSISO8601DateFormatter')
  const read = text => send(fmt, 'dateFromString:', str(text))
  for (const [flags, input, expected] of [
    [1 | 4 | 16 | 256, '2021-01-01', '2020-W53-5'],
    [1 | 4 | 16, '2019-12-30', '2020W011'],
    [1 | 16 | 256, '2020-12-31', '2020-366'],
    [1 | 16, '2021-01-01', '2021001'],
    [1 | 4 | 16 | 32 | 64 | 256 | 512, '2022-01-02T12:40:36Z', '2021-W52-7T12:40:36Z'],
  ]) {
    send(fmt, 'setFormatOptions:', flags)
    assert.equal(value(send(fmt, 'stringFromDate:', date(input))), expected)
    assert.equal(iso(read(expected)), iso(date(input)))
  }
  for (const text of ['2021-366', '2020000', '2021-W53-1', '2022W018', '2024-W00-4']) {
    assert.equal(read(text), 0, text)
  }
})

test('custom date formats share locale-aware tokenization for names, escaped text and offsets', t => {
  const { g, make, send, value, date, str, iso } = fixture(t, 'Europe/Paris')
  const fmt = make('NSDateFormatter')
  const instant = date('2024-02-29T17:40:05.125Z')
  const write = () => value(send(fmt, 'stringFromDate:', instant))
  const read = text => send(fmt, 'dateFromString:', str(text))
  send(fmt, 'setLocale:', g.object('NSLocale', 'fr_FR'))
  send(fmt, 'setDateFormat:', str("EEE d MMM yyyy 'à' HH:mm:ss.SSS XXX"))
  const name = (unit) => new Intl.DateTimeFormat('fr-FR', { timeZone: 'UTC', [unit]: 'short' }).format(Date.parse('2024-02-29'))
  assert.equal(write(), name('weekday') + ' 29 ' + name('month') + ' 2024 à 18:40:05.125 +01:00')
  assert.equal(iso(read(write())), iso(instant))
  send(fmt, 'setLocale:', g.object('NSLocale', 'en_US_POSIX'))
  send(fmt, 'setDateFormat:', str("yyyy-MM-dd '🗓 o''clock' hh:mm:ss.SSS a ZZZZ"))
  assert.equal(write(), "2024-02-29 🗓 o'clock 06:40:05.125 PM GMT+01:00")
  assert.equal(iso(read(write())), iso(instant))
  assert.equal(read(write() + '!'), 0)
  send(fmt, 'setDateFormat:', str("yyyy-MM-dd HH:mm:ss z"))
  assert.equal(iso(read('2024-07-15 08:20:00 EDT')), '2024-07-15T12:20:00.000Z')
  const prefix = '🗓'.repeat(33000)
  send(fmt, 'setDateFormat:', str(prefix + 'yyyy-MM-dd'))
  assert.equal(write(), prefix + '2024-02-29')
  assert.equal(iso(read(write())), '2024-02-28T23:00:00.000Z')
})

test('localized time-zone labels round-trip both sides of an overlap and retain exact milliseconds', t => {
  const { make, send, value, date, str, iso } = fixture(t, 'America/New_York', 'fr-FR')
  const fmt = make('NSDateFormatter')
  send(fmt, 'setDateFormat:', str('yyyy-MM-dd HH:mm:ss.SSS zzzz'))
  for (const when of ['2024-11-03T05:30:00.000Z', '2024-11-03T06:30:00.000Z',
    '1957-07-22T13:17:50.479Z', '2004-06-28T19:48:38.656Z']) {
    const text = send(fmt, 'stringFromDate:', date(when))
    assert.ok(value(text).includes(when.slice(19, 23)))
    assert.equal(iso(send(fmt, 'dateFromString:', text)), when)
  }
})

test('relative dates select named units and preserve signed direction at thresholds', t => {
  const { g, make, send, value } = fixture(t)
  const fmt = make('NSRelativeDateTimeFormatter')
  const base = g.object('NSDate', 0)
  const relative = seconds => value(send(fmt, 'localizedStringForDate:relativeToDate:', g.object('NSDate', seconds), base))
  assert.equal(relative(-59), '59 seconds ago')
  assert.equal(relative(60), 'in 1 minute')
  assert.equal(relative(-3600), '1 hour ago')
  send(fmt, 'setDateTimeStyle:', 1)
  assert.equal(relative(-86400), 'yesterday')
  assert.equal(relative(86400), 'tomorrow')
  assert.equal(relative(0), 'now')
})

test('Foundation localized styles honor the simulated zone and explicit overrides', () => {
  const refs = [undefined], pin = v => refs.push(v) - 1, get = i => refs[i]
  const host = calendarHost({ options: { locale: 'en-US', timeZone: 'America/Los_Angeles' } }, pin, get)
  const date = pin(Date.parse('2024-01-01T02:00:00Z'))
  assert.equal(get(host.localized_date(date, pin({ year: 'numeric' }))), '2023')
  assert.equal(get(host.localized_date(date, pin({ year: 'numeric', timeZone: 'UTC' }))), '2024')
})

test('Swift Calendar dispatch returns native string arrays, comparison results and optional dates', t => {
  const { g, components } = fixture(t, 'Asia/Kathmandu', 'en-GB')
  const cal = g.alloc(8)
  const call = (suffix, regs = {}) => Number(g.call(g.symbol('_$s10Foundation8CalendarV' + suffix), { 20: cal, ...regs })[0])
  call('19autoupdatingCurrentACvgZ', { 8: cal })
  assert.equal(call('12firstWeekdaySivg'), 2)
  for (const [selector, count, first, last] of [
    ['12monthSymbols', 12, 'January', 'December'], ['14weekdaySymbols', 7, 'Sunday', 'Saturday'],
    ['19shortWeekdaySymbols', 7, 'Sun', 'Sat'], ['23veryShortWeekdaySymbols', 7, 'S', 'S'],
    ['24standaloneWeekdaySymbols', 7, 'Sunday', 'Saturday'],
  ]) {
    const p = call(selector + 'SaySSGvg')
    assert.equal(g.ptr(p + 16), count)
    assert.equal(g.strAt(p + 32), first)
    assert.equal(g.strAt(p + 32 + (count - 1) * 16), last)
  }
  const a = g.alloc(8), b = g.alloc(8), unit = g.alloc(8), out = g.alloc(16), delta = g.alloc(8)
  g.put(a, bits(0))
  g.put(b, bits(3600))
  const equal = tag => {
    g.put8(unit, tag)
    return call('6isDate_7equalTo13toGranularitySbAA0D0V_AhC9ComponentOtF', { 0: a, 1: b, 2: unit })
  }
  assert.equal(equal(3), 1) // day
  assert.equal(equal(4), 0) // hour
  const setClock = h => call(setClockSymbol, { 0: h, 1: 30, 2: 0, 3: a, 8: out })
  setClock(14)
  assert.equal(g.byte(out + 8), 0)
  assert.equal(g.view(out, 8).getFloat64(0, true), 31500)
  setClock(25)
  assert.equal(g.byte(out + 8), 1)
  g.put(delta, components({ day: 1, hour: -1 }))
  call('4date8byAdding2to18wrappingComponentsAA4DateVSgAA0hG0V_AISbtF', { 0: delta, 1: a, 8: out })
  assert.equal(g.byte(out + 8), 0)
  assert.equal(g.view(out, 8).getFloat64(0, true), 23 * 3600)
})

test('Swift Calendar selects the next valid clock reading across one-hour and half-hour gaps', t => {
  for (const [timeZone, day, h, m, expected] of [
    ['America/New_York', '2024-03-10T12:00Z', 2, 45, '2024-03-10T07:00Z'],
    ['America/New_York', '2024-11-03T12:00Z', 1, 15, '2024-11-03T05:15Z'],
    ['Australia/Lord_Howe', '2024-10-06T01:00Z', 2, 15, '2024-10-05T15:30Z'],
  ]) {
    const { g, calendar } = fixture(t, timeZone)
    const slot = g.alloc(8), input = g.alloc(8), out = g.alloc(16)
    g.put(slot, calendar)
    g.put(input, bits(Date.parse(day) / 1000 - epoch))
    g.call(g.symbol('_$s10Foundation8CalendarV' + setClockSymbol), { 0: h, 1: m, 2: 0, 3: input, 8: out, 20: slot })
    assert.equal(g.byte(out + 8), 0)
    assert.equal(g.view(out, 8).getFloat64(0, true), Date.parse(expected) / 1000 - epoch)
  }
})
