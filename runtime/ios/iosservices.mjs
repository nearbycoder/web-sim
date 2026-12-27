// One synchronous Oil instance serves every guest. Jobs keep ordinary guest
// values, never Oil handles. Enter a new frame even on re-entrant delegate calls.
import { oilRefs } from '../oil-refs.mjs'
import makeServices from '../wasm/iosservices.mjs'
import { invokeGuestBlock, retainGuestBlock } from './services.mjs'

const { refs, pin, access, call, value } = oilRefs()
let guest

function enter(g, fn, ...args) {
  const previous = guest, mark = refs.length
  const saved = previous && scratch.slice()
  guest = g
  try { return fn(...args) }
  finally {
    if (saved) scratch.set(saved)
    else scratch.fill(0n)
    refs.length = mark
    guest = previous
  }
}

function enqueue(name, data) {
  const g = guest, payload = refs[data]
  g.workQueue.push(() => enter(g, call, services[name], payload))
}

function notify(delegate, selector, ...args) {
  if (!delegate) return
  const g = guest
  let method
  try {
    const cls = g.ptr(delegate)
    if (cls) method = g.method?.(cls, selector)
  } catch { return }
  if (!method?.imp) return
  const regs = { 0: delegate, 1: method.sel || g.cstring?.(selector) || 0, 21: 0 }
  args.forEach((v, i) => { regs[2 + i] = v })
  g.call(method.imp, regs)
}

// Pass 64-bit words through the shared cell intact. The binding converts
// ordinary integer parameters to Number, losing low bits of an IEEE payload.
function bits(v) {
  floats[0] = v
  return services.cells[0]
}

// Only locale and zone configuration is cached. Runtime dates, formatted
// strings and guest objects are scoped to the current synchronous call.
const formats = new Map()
function dateFormat(locale, options) {
  const key = JSON.stringify([locale, options])
  let format = formats.get(key)
  if (!format) {
    format = new Intl.DateTimeFormat(locale, options)
    if (key.length < 512) {
      if (formats.size >= 64) formats.clear()
      formats.set(key, format)
    }
  }
  return format
}
export function zoneFormatter(timeZone) {
  return dateFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'longOffset' })
}

function resolved(fn) {
  try { return pin(fn()) }
  catch (error) { if (!(error instanceof RangeError)) throw error; return 0 }
}

export const services = makeServices({
  ...access,
  contains_value: access.includes,
  mark: () => refs.length,
  reset: n => { refs.length = n },
  guest: () => pin(guest),
  option: key => pin(guest.options?.[key]),
  info: (key, i) => guest.info?.(key, refs[i]),
  permission: key => guest.options.permission(key),
  is_function: i => typeof refs[i] === 'function',
  is_object: i => refs[i] != null && typeof refs[i] === 'object',
  is_number: i => typeof refs[i] === 'number',
  as_number: i => Number.isSafeInteger(refs[i]) ? refs[i] : 0,
  is_set: i => refs[i] instanceof Set,
  new_set: i => pin(new Set(refs[i])),
  set_add: (i, k) => refs[i].add(refs[k]),
  set_delete: (i, k) => refs[i].delete(refs[k]),
  set_has: (i, k) => refs[i].has(refs[k]),
  set_values: i => pin([...refs[i]]),
  shift: i => pin(refs[i].shift()),
  remove_at: (i, k) => refs[i].splice(k, 1),
  trim: i => pin(refs[i].trim()),
  index_from: (i, needle, start) => { const k = refs[i].indexOf(refs[needle], start); return k < 0 ? refs[i].length : k },
  upper: i => pin(refs[i].toUpperCase()),
  split: (i, sep) => pin(refs[i].split(sep)),
  pad_left: (i, n) => pin(String(refs[i]).padStart(n, '0')),
  pad_right: (i, n) => pin(String(refs[i]).padEnd(n, '0')),
  fixed: (i, places) => pin(refs[i].toFixed(places)),
  utf8: s => pin(new TextEncoder().encode(s)),
  range_error: i => { throw new RangeError(refs[i]) },
  now_ms: () => guestNowMs(guest),
  system_setting: key => pin(Intl.DateTimeFormat().resolvedOptions()[key]),
  locale_tag: i => resolved(() => Intl.DateTimeFormat.supportedLocalesOf([refs[i]])[0] || refs[i]),
  locale_week: i => {
    const locale = new Intl.Locale(refs[i])
    return pin(locale.getWeekInfo?.() ?? locale.weekInfo)
  },
  resolved_zone: i => resolved(() => zoneFormatter(refs[i]).resolvedOptions().timeZone),
  zone_offset_name: (ms, z) => pin(zoneFormatter(refs[z]).formatToParts(ms).find(p => p.type === 'timeZoneName')?.value),
  intl_date: (ms, locale, opts) => pin(dateFormat(refs[locale], refs[opts]).format(ms)),
  intl_part: (ms, locale, opts, type) => pin(dateFormat(refs[locale], refs[opts]).formatToParts(ms).find(p => p.type === type)?.value),
  intl_relative: (locale, v, unit, style, numeric) => pin(new Intl.RelativeTimeFormat(refs[locale], { style, numeric }).format(refs[v], unit)),
  location_presets_ref: () => pin(locationPresets),
  monotonic_ms: () => bits(performance.now()),
  float_bits: i => bits(Number(refs[i])),
  float_ref: () => pin(floats[0]),
  sine: i => bits(Math.sin(refs[i])),
  cosine: i => bits(Math.cos(refs[i])),
  atan: i => bits(Math.atan(refs[i])),
  atan2: (i, j) => bits(Math.atan2(refs[i], refs[j])),
  exp: i => bits(Math.exp(refs[i])),
  log: i => bits(Math.log(refs[i])),
  reg: i => guest.x(i),
  raw_reg: i => guest.reg(i),
  double_ref: i => pin(guest.double(i)),
  set_double: (i, v) => guest.double(i, refs[v]),
  set_single: word => guest.reg('D0', BigInt(word)),
  guest_ret: n => guest.ret(n),
  guest_ret_word: () => guest.ret(services.cells[0]),
  guest_record: address => pin(guest.objects.get(address)),
  make_object: (name, i, cls) => guest.object(name, refs[i] ?? null, cls),
  shared_object: name => guest.sharedObject(name),
  alloc: count => guest.alloc(count),
  framework_type: name => guest.frameworkType(name),
  write_string: (address, i) => guest.put(address, ...guest.pair(refs[i])),
  read_byte: address => guest.byte(address),
  ptr: address => guest.ptr(address),
  write_word: (address, v) => guest.put(address, v),
  write_byte: (address, v) => guest.put8(address, v),
  read_double: address => pin(guest.view(address, 8).getFloat64(0, true)),
  write_double: (address, i) => guest.write(address, new Uint8Array(new Float64Array([refs[i]]).buffer)),
  retain_block: block => retainGuestBlock(guest, block),
  invoke_block: (block, first, second) => invokeGuestBlock(guest, block, first, second),
  notify_one: notify, notify_two: notify, enqueue,
})
const floats = new Float64Array(services.cells.buffer, services.cells.byteOffset, 1)
// ABI word, pattern cursor and the two calendar difference accumulators.
const scratch = services.cells.subarray(0, 4)

export function serviceFamily(register, message, dispatch) {
  const classes = new Map(), symbols = new Map()
  call(register, classes, symbols)
  return {
    hostNames: new Set(symbols.keys()),
    isClass: name => classes.has(name),
    message(g, obj, name, selector) {
      if (typeof selector !== 'string') { selector = name; name = g.objName(obj) }
      const kind = classes.get(name)
      return !!kind && typeof selector === 'string' && selector.length < 256 &&
        enter(g, message, obj, kind, name, selector)
    },
    dispatch(g, name) {
      const kind = symbols.get(name)
      return !!kind && enter(g, dispatch, kind)
    },
  }
}

export const serviceValue = (g, fn, ...args) => enter(g, value, fn, ...args)
export const serviceCall = (g, fn, ...args) => enter(g, call, fn, ...args)

export function guestNowMs(g) {
  const override = g?.options?.clockMs
  if (typeof override === 'function') {
    const val = override()
    if (typeof val === 'number' && Number.isFinite(val)) return val
  } else if (typeof override === 'number' && Number.isFinite(override)) {
    return override
  }
  return Date.now()
}

function ensureOptions(g) {
  if (!g || typeof g !== 'object') throw new RangeError('Expected guest instance')
  g.options ??= {}
  return g.options
}

export function setLocale(g, locale) {
  const opts = ensureOptions(g)
  if (locale == null || locale === '') delete opts.locale
  else opts.locale = String(locale)
  return opts.locale
}

export function setTimeZone(g, timeZone) {
  const opts = ensureOptions(g)
  if (timeZone == null || timeZone === '') delete opts.timeZone
  else opts.timeZone = String(timeZone)
  return opts.timeZone
}

export function setClockMs(g, clockMs) {
  const opts = ensureOptions(g)
  if (clockMs == null) {
    delete opts.clockMs
    return undefined
  }
  if (typeof clockMs === 'function') {
    opts.clockMs = clockMs
    return clockMs
  }
  const n = Number(clockMs)
  if (!Number.isFinite(n)) throw new RangeError('Invalid clockMs value')
  opts.clockMs = n
  return n
}

export function setLowPower(g, enabled) {
  const opts = ensureOptions(g)
  opts.lowPower = !!enabled
  return opts.lowPower
}

export function setEnvironment(g, overrides = {}) {
  if (!overrides || typeof overrides !== 'object') return getEnvironment(g)
  if ('locale' in overrides) setLocale(g, overrides.locale)
  if ('timeZone' in overrides) setTimeZone(g, overrides.timeZone)
  if ('clockMs' in overrides) setClockMs(g, overrides.clockMs)
  if ('lowPower' in overrides) setLowPower(g, overrides.lowPower)
  if (g?.options) {
    if (typeof overrides.biometricsEnrolled === 'boolean') g.options.biometricsEnrolled = overrides.biometricsEnrolled
    if (typeof overrides.biometricsKind === 'string') g.options.biometricsKind = overrides.biometricsKind
  }
  return getEnvironment(g)
}

export function getEnvironment(g) {
  const opts = g?.options || {}
  const resolved = Intl.DateTimeFormat().resolvedOptions()
  return {
    locale: opts.locale || resolved.locale,
    timeZone: opts.timeZone || resolved.timeZone,
    clockMs: opts.clockMs,
    nowMs: guestNowMs(g),
    lowPower: !!opts.lowPower,
  }
}

function finiteNumber(value, name) {
  if (value === undefined) return undefined
  const n = Number(value)
  if (!Number.isFinite(n)) throw new RangeError(`Invalid motion ${name}`)
  return n
}

function normalizeVector(raw, flatX, flatY, flatZ, prefix) {
  const out = {}
  const x = raw && raw.x !== undefined ? finiteNumber(raw.x, `${prefix}.x`) : finiteNumber(flatX, `${prefix}x`)
  const y = raw && raw.y !== undefined ? finiteNumber(raw.y, `${prefix}.y`) : finiteNumber(flatY, `${prefix}y`)
  const z = raw && raw.z !== undefined ? finiteNumber(raw.z, `${prefix}.z`) : finiteNumber(flatZ, `${prefix}z`)
  if (x !== undefined) out.x = x
  if (y !== undefined) out.y = y
  if (z !== undefined) out.z = z
  return Object.keys(out).length ? out : undefined
}

export function setMotion(g, input = {}) {
  if (!g || typeof g !== 'object') throw new RangeError('Expected guest instance')
  if (!input || typeof input !== 'object') throw new RangeError('Expected motion update object')
  const acceleration = normalizeVector(input.acceleration, input.ax, input.ay, input.az, 'a')
  const rotationRate = normalizeVector(input.rotationRate, input.gx, input.gy, input.gz, 'g')
  const magneticField = normalizeVector(input.magneticField, input.mx, input.my, input.mz, 'm')
  const gravity = normalizeVector(input.gravity, input.ax, input.ay, input.az, 'gravity')
  const userAcceleration = normalizeVector(input.userAcceleration, undefined, undefined, undefined, 'userAcceleration')
  const attRaw = input.attitude
  const attitude = {}
  const roll = attRaw?.roll !== undefined ? finiteNumber(attRaw.roll, 'roll') : finiteNumber(input.roll, 'roll')
  const pitch = attRaw?.pitch !== undefined ? finiteNumber(attRaw.pitch, 'pitch') : finiteNumber(input.pitch, 'pitch')
  const yaw = attRaw?.yaw !== undefined ? finiteNumber(attRaw.yaw, 'yaw') : finiteNumber(input.yaw, 'yaw')
  if (roll !== undefined) attitude.roll = roll
  if (pitch !== undefined) attitude.pitch = pitch
  if (yaw !== undefined) attitude.yaw = yaw
  const update = {}
  if (acceleration) update.acceleration = acceleration
  if (rotationRate) update.rotationRate = rotationRate
  if (gravity) update.gravity = gravity
  if (userAcceleration) update.userAcceleration = userAcceleration
  if (Object.keys(attitude).length) update.attitude = attitude
  if (magneticField) update.magneticField = magneticField
  const state = serviceValue(g, services.push_motion, update)
  return {
    acceleration: { ...state.acceleration },
    rotationRate: { ...state.rotationRate },
    gravity: { ...state.gravity },
    userAcceleration: { ...state.userAcceleration },
    attitude: { ...state.attitude },
    magneticField: { ...state.magneticField },
  }
}

export function getMotion(g) {
  const state = g?._motionState
  if (!state) return null
  return {
    acceleration: { ...state.acceleration },
    rotationRate: { ...state.rotationRate },
    gravity: { ...state.gravity },
    userAcceleration: { ...state.userAcceleration },
    attitude: { ...state.attitude },
    magneticField: { ...state.magneticField },
  }
}

export const locationPresets = Object.freeze(value(services.location_presets))
for (const preset of Object.values(locationPresets)) Object.freeze(preset)
