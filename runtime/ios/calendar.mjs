import makeCodecs from '../wasm/ios-codecs.mjs'
import {
  getEnvironment,
  guestNowMs,
  services,
  serviceFamily,
  serviceValue,
  setClockMs,
  setEnvironment,
  setLocale,
  setLowPower,
  setTimeZone,
  zoneFormatter,
} from './iosservices.mjs'

export {
  getEnvironment,
  guestNowMs,
  setClockMs,
  setEnvironment,
  setLocale,
  setLowPower,
  setTimeZone,
}

const calendar = serviceFamily(services.calendar_registry, services.calendar_message, services.calendar_import)
export const calendarMessage = calendar.message
export const calendarDispatch = calendar.dispatch
export const calendarInput = (g, text) => serviceValue(g, services.calendar_input, text)
export const calendarWallValue = (g, milliseconds) => serviceValue(g, services.calendar_wall_value, milliseconds)
export const calendarNextDay = (g, seconds) => serviceValue(g, services.calendar_next_day, seconds)

const codecs = makeCodecs({})
const invalidTimestamp = codecs.invalid_timestamp()

function isLeapYear(year) {
  if (!Number.isSafeInteger(year)) return (year % 4 === 0 && year % 100 !== 0) || (year % 400 === 0)
  return codecs.is_leap_year(year)
}

function daysInMonth(year, month) {
  if (!Number.isSafeInteger(year) || !Number.isSafeInteger(month)) {
    if (month === 2) return isLeapYear(year) ? 29 : 28
    if (month === 4 || month === 6 || month === 9 || month === 11) return 30
    return 31
  }
  const days = codecs.days_in_month(year, month)
  if (days) return days
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31
}

function weekdayOf(year, month, day) {
  if (Number.isSafeInteger(year) && Number.isSafeInteger(month) && Number.isSafeInteger(day)) {
    const weekday = codecs.weekday_of(year, month, day)
    if (weekday) return weekday
  }
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay() + 1
}

function civilMs(year, month, day, hour = 0, minute = 0, second = 0) {
  if (Number.isSafeInteger(year) && Number.isSafeInteger(month) && Number.isSafeInteger(day) &&
      Number.isSafeInteger(hour) && Number.isSafeInteger(minute) && Number.isSafeInteger(second) &&
      year >= 1 && year <= 9999) {
    const ms = codecs.date_to_epoch_ms(year, month, day, hour, minute, second, 0)
    if (ms !== invalidTimestamp) return ms
  }
  return Date.UTC(year, month - 1, day, hour, minute, second)
}

function zonedCivil(ms, zone) {
  const d = new Date(ms)
  if (!Number.isFinite(d.getTime())) return null
  const map = Object.fromEntries(zoneFormatter(zone).formatToParts(d).map(({ type, value }) => [type, value]))
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour) % 24,
    minute: Number(map.minute),
    second: Number(map.second),
  }
}

function localToUtcChecked(year, month, day, hour, minute, second, zone) {
  const target = civilMs(year, month, day, hour, minute, second)
  const adjust = guess => {
    const p = zonedCivil(guess, zone)
    if (!p) return NaN
    const seen = civilMs(p.year, p.month, p.day, p.hour, p.minute, p.second)
    return guess - (seen - target)
  }
  const g1 = adjust(target)
  const utc = g1 === target ? target : adjust(g1)
  if (!Number.isFinite(utc)) return null
  const observed = zonedCivil(utc, zone)
  if (!observed) return null
  if (observed.year !== year || observed.month !== month || observed.day !== day ||
      observed.hour !== hour || observed.minute !== minute || observed.second !== second) {
    return null
  }
  return utc
}

function addDaysCivil(y, mo, d, delta) {
  if (Number.isSafeInteger(y) && Number.isSafeInteger(mo) && Number.isSafeInteger(d) &&
      Number.isSafeInteger(delta) && y >= 1 && y <= 9999 && mo >= 1 && mo <= 12 &&
      d >= 1 && d <= daysInMonth(y, mo)) {
    const days = codecs.days_from_civil(y, mo, d) + delta
    return [codecs.civil_year(days), codecs.civil_month(days), codecs.civil_day(days)]
  }
  const dt = new Date(Date.UTC(y, mo - 1, d + delta))
  return [dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate()]
}

function checkField(parts, key, min, max) {
  if (parts[key] === undefined || parts[key] === null) return undefined
  const v = parts[key]
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) return null
  return v
}

export function nextCalendarDate(parts, timeZone, afterMs) {
  if (!parts || typeof parts !== 'object' || !Number.isFinite(afterMs)) return 0
  if (parts.nanosecond || parts.weekdayOrdinal || parts.quarter ||
      parts.weekOfMonth || parts.weekOfYear || parts.yearForWeekOfYear) return 0
  if (parts.era !== undefined && parts.era !== null && parts.era !== 1) return 0

  const year = checkField(parts, 'year', 1, 9999)
  const month = checkField(parts, 'month', 1, 12)
  const day = checkField(parts, 'day', 1, 31)
  const weekday = checkField(parts, 'weekday', 1, 7)
  const hour = checkField(parts, 'hour', 0, 23)
  const minute = checkField(parts, 'minute', 0, 59)
  const second = checkField(parts, 'second', 0, 59)
  if (year === null || month === null || day === null || weekday === null ||
      hour === null || minute === null || second === null) return 0
  if (year === undefined && month === undefined && day === undefined && weekday === undefined &&
      hour === undefined && minute === undefined && second === undefined) return 0

  // Reject impossible month/day combinations immediately (e.g. Feb 30, Apr 31, non-leap Feb 29).
  if (month !== undefined && day !== undefined) {
    const maxDay = month === 2 && year === undefined ? 29 : daysInMonth(year === undefined ? 2000 : year, month)
    if (day > maxDay) return 0
  }

  let zone = timeZone
  try {
    zone = zoneFormatter(zone || 'UTC').resolvedOptions().timeZone
  } catch {
    return 0
  }

  // Determine smallest specified unit so strictly smaller unspecified units default to minimum.
  // Order: year(0), month(1), day/weekday(2), hour(3), minute(4), second(5).
  let smallest = -1
  if (year !== undefined) smallest = 0
  if (month !== undefined) smallest = 1
  if (day !== undefined || weekday !== undefined) smallest = 2
  if (hour !== undefined) smallest = 3
  if (minute !== undefined) smallest = 4
  if (second !== undefined) smallest = 5

  const effMonth = month !== undefined ? month : (smallest < 1 ? 1 : undefined)
  const effDay = day !== undefined ? day : (smallest < 2 && weekday === undefined ? 1 : undefined)
  const effHour = hour !== undefined ? hour : (smallest < 3 ? 0 : undefined)
  const effMinute = minute !== undefined ? minute : (smallest < 4 ? 0 : undefined)
  const effSecond = second !== undefined ? second : (smallest < 5 ? 0 : undefined)

  const startMs = Math.floor(afterMs / 1000) * 1000 + 1000
  const cur = zonedCivil(startMs, zone)
  if (!cur) return 0
  let { year: y, month: mo, day: d, hour: h, minute: mi, second: s } = cur

  for (let iter = 0; iter < 4096; iter++) {
    if (y > 9999) return 0
    if (year !== undefined) {
      if (y > year) return 0
      if (y < year) { y = year; mo = 1; d = 1; h = 0; mi = 0; s = 0 }
    }
    if (effMonth !== undefined) {
      if (mo > effMonth) { y += 1; mo = effMonth; d = 1; h = 0; mi = 0; s = 0; continue }
      if (mo < effMonth) { mo = effMonth; d = 1; h = 0; mi = 0; s = 0 }
    }
    const dim = daysInMonth(y, mo)
    if (effDay !== undefined) {
      if (effDay > dim || d > effDay) {
        mo += 1; if (mo > 12) { mo = 1; y += 1 }
        d = 1; h = 0; mi = 0; s = 0
        continue
      }
      if (d < effDay) { d = effDay; h = 0; mi = 0; s = 0 }
    }
    if (weekday !== undefined) {
      const wd = weekdayOf(y, mo, d)
      if (wd !== weekday) {
        if (effDay !== undefined) {
          mo += 1; if (mo > 12) { mo = 1; y += 1 }
          d = 1; h = 0; mi = 0; s = 0
        } else {
          const delta = (weekday - wd + 7) % 7
          ;[y, mo, d] = addDaysCivil(y, mo, d, delta)
          h = 0; mi = 0; s = 0
        }
        continue
      }
    }
    if (effHour !== undefined) {
      if (h > effHour) {
        ;[y, mo, d] = addDaysCivil(y, mo, d, 1)
        h = 0; mi = 0; s = 0
        continue
      }
      if (h < effHour) { h = effHour; mi = 0; s = 0 }
    }
    if (effMinute !== undefined) {
      if (mi > effMinute) {
        h += 1; mi = 0; s = 0
        if (h >= 24) { ;[y, mo, d] = addDaysCivil(y, mo, d, 1); h = 0 }
        continue
      }
      if (mi < effMinute) { mi = effMinute; s = 0 }
    }
    if (effSecond !== undefined) {
      if (s > effSecond) {
        mi += 1; s = 0
        if (mi >= 60) {
          mi = 0; h += 1
          if (h >= 24) { ;[y, mo, d] = addDaysCivil(y, mo, d, 1); h = 0 }
        }
        continue
      }
      if (s < effSecond) { s = effSecond }
    }

    const utc = localToUtcChecked(y, mo, d, h, mi, s, zone)
    if (utc !== null && utc > afterMs) return utc

    // Nonexistent local time (DST gap) or ambiguous overlap <= afterMs.
    if (effHour !== undefined) {
      ;[y, mo, d] = addDaysCivil(y, mo, d, 1)
      h = 0; mi = 0; s = 0
    } else if (effMinute !== undefined) {
      h += 1; mi = 0; s = 0
      if (h >= 24) { ;[y, mo, d] = addDaysCivil(y, mo, d, 1); h = 0 }
    } else {
      mi += 1; s = 0
      if (mi >= 60) {
        mi = 0; h += 1
        if (h >= 24) { ;[y, mo, d] = addDaysCivil(y, mo, d, 1); h = 0 }
      }
    }
  }
  return 0
}

// The main Foundation module also uses these scalar, clock and Intl adapters.
export function calendarHost(g,pin,get) {
  return {
    real_integer:pin,
    real_product:(a,b)=>pin(get(a)*get(b)),real_min:(a,b)=>pin(Math.min(get(a),get(b))),
    set_double:(index,i)=>g.double(index,get(i)),
    real_add:(a,b)=>pin(get(a)+get(b)),real_sub:(a,b)=>pin(get(a)-get(b)),
    real_scale:(a,n,d)=>pin(get(a)*n/d),real_round:i=>pin(Math.round(get(i))),
    write_real:(p,i)=>g.write(p,new Uint8Array(new Float64Array([get(i)]).buffer)),
    return_real:i=>g.double(0,get(i)),
    now_ms:()=>pin(guestNowMs(g)),clipped_time:i=>pin(new Date(get(i)).getTime()),
    next_calendar_match:(parts,zone,afterMs)=>{
      const ms=nextCalendarDate(get(parts),get(zone),get(afterMs))
      return ms>0?pin(ms):0
    },
    parse_date:i=>{
      const value=get(i)
      const parsed=Date.parse(value)
      if(Number.isFinite(parsed)&&typeof value==='string') {
        try {
          const codecValue=codecs.parse_iso8601(value)
          if(codecValue===parsed) return pin(codecValue)
        } catch {}
      }
      return Number.isFinite(parsed)?pin(parsed):0
    },
    iso_utc:i=>{
      const value=get(i)
      const iso=new Date(value).toISOString()
      if(Number.isSafeInteger(value)) {
        try {
          const codecIso=codecs.format_iso8601(value)
          if(codecIso&&codecIso===iso) return pin(codecIso)
        } catch {}
      }
      return pin(iso)
    },
    local_setting:key=>pin(g.options[key]||Intl.DateTimeFormat().resolvedOptions()[key]),
    resolve_zone:i=>{
      try {return pin(zoneFormatter(get(i)).resolvedOptions().timeZone)}
      catch(error){if(!(error instanceof RangeError))throw error;return 0}
    },
    date_metadata:meta=>g.typeAt(meta)?.name==='Date',
    calendar_day:(i,zone)=>pin(new Intl.DateTimeFormat('en-US-u-ca-gregory',{timeZone:get(zone)}).format(new Date(get(i)))),
    zoned_parts:(i,zone)=>{
      const date=new Date(get(i))
      if(!Number.isFinite(date.getTime()))return 0
      const parts=zoneFormatter(get(zone)).formatToParts(date)
      return pin({...Object.fromEntries(parts.map(({type,value})=>[type,value])),ms:date.getUTCMilliseconds()})
    },
    localized_date:(i,style)=>pin(new Intl.DateTimeFormat(g.options.locale,{timeZone:g.options.timeZone,...get(style)}).format(new Date(get(i)))),
    localized_relative:(i,unit,numeric,style)=>pin(new Intl.RelativeTimeFormat(g.options.locale,{numeric,style}).format(get(i),unit)),
    localized_number:(value,scale,places)=>pin(new Intl.NumberFormat(g.options.locale||'en-US',{maximumFractionDigits:places}).format(value/scale)),
    formatted_floating:(value,styleRef)=>{
      const style=get(styleRef)||{},opts={}
      if(style.currency){opts.style='currency';opts.currency=style.currency}
      if(style.places!==undefined){opts.minimumFractionDigits=opts.maximumFractionDigits=style.places}
      return pin(new Intl.NumberFormat(g.options.locale||'en-US',opts).format(get(value)))
    },
  }
}
