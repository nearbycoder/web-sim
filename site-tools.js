// Pure helpers for the static marketing site. The browser build bundles these
// into web-sim.js; Node tests import this file directly.
// The pure-Blood Wasm module is the source of truth when available; the raw
// standalone site copy keeps the small JS fallback so build:site stays
// self-contained in the browser.

const deployedCopy = /\/site-tools\.js(?:[?#]|$)/.test(import.meta.url) &&
  !/\/site\/site-tools\.js(?:[?#]|$)/.test(import.meta.url)

let core = null
if (!deployedCopy) {
  try {
    const { default: makeSiteStudioCore } = await import('../runtime/wasm/site-studio-core.mjs')
    core = makeSiteStudioCore({})
  } catch {
    core = null
  }
}

function jsonPayload(value, fallback = 'null') {
  if (value === undefined) return fallback
  try {
    const json = JSON.stringify(value)
    return json === undefined ? fallback : json
  } catch {
    return null
  }
}

const FALLBACK_PLAYGROUND_DEVICES = Object.freeze({
  iphone: Object.freeze({
    key: 'iphone', label: 'iPhone', fullLabel: 'iPhone 18 Pro', sample: 'ios',
    frame: 'iphone', poster: 'iphone', posterAlt: 'Daylight weather forecast on iPhone',
    engine: 'iOS · ARM64', foldable: false,
  }),
  duo: Object.freeze({
    key: 'duo', label: 'iPhone Duo', fullLabel: 'iPhone Duo', sample: 'ios',
    frame: 'duo', poster: 'duo', posterAlt: 'Daylight weather forecast on unfolded iPhone Duo',
    engine: 'iOS · ARM64', foldable: true,
  }),
  ipad: Object.freeze({
    key: 'ipad', label: 'iPad', fullLabel: 'iPad Pro 11″', sample: 'ios',
    frame: 'ipad', poster: 'ipad', posterAlt: 'Daylight weather forecast on iPad',
    engine: 'iOS · ARM64', foldable: false,
  }),
  pixel: Object.freeze({
    key: 'pixel', label: 'Android Pixel', fullLabel: 'Pixel 10 Pro', sample: 'android',
    frame: 'dial', poster: 'dial', posterAlt: 'Focus Dial timer on Android Pixel',
    engine: 'Android · DEX', foldable: false,
  }),
})

export const PLAYGROUND_DEVICES = (() => {
  if (!core) return FALLBACK_PLAYGROUND_DEVICES
  try {
    const entries = JSON.parse(core.playground_devices()).map(device => [device.key, Object.freeze(device)])
    return Object.freeze(Object.fromEntries(entries))
  } catch {
    return FALLBACK_PLAYGROUND_DEVICES
  }
})()

const FALLBACK_CAPABILITY_FILTERS = Object.freeze(['all', 'ios', 'android', 'frameworks', 'apps', 'parity'])

export const CAPABILITY_FILTERS = (() => {
  if (!core) return FALLBACK_CAPABILITY_FILTERS
  try {
    const filters = core.capability_filters().split('|').filter(Boolean)
    return filters.length ? Object.freeze(filters) : FALLBACK_CAPABILITY_FILTERS
  } catch {
    return FALLBACK_CAPABILITY_FILTERS
  }
})()

function fallbackResolvePlaygroundDevice(value) {
  const key = String(value ?? '').trim().toLowerCase()
  if (Object.hasOwn(PLAYGROUND_DEVICES, key)) return key
  if (key === 'ios' || key === 'apple') return 'iphone'
  if (key === 'fold' || key === 'foldable') return 'duo'
  if (key === 'tablet') return 'ipad'
  if (key === 'android' || key === 'dial') return 'pixel'
  return 'iphone'
}

export function resolvePlaygroundDevice(value) {
  const raw = String(value ?? '')
  if (core) {
    try { return core.resolve_playground_device(raw) } catch {}
  }
  return fallbackResolvePlaygroundDevice(value)
}

export function toggleFold(folded) {
  if (core) {
    try { return core.toggle_fold(folded) } catch {}
  }
  return !folded
}

function fallbackPlaygroundView(deviceKey, options = {}) {
  const key = fallbackResolvePlaygroundDevice(deviceKey)
  const device = PLAYGROUND_DEVICES[key]
  const folded = device.foldable ? !!options.folded : false
  const rotated = !!options.rotated
  const dark = !!options.dark
  const classes = ['live-device', 'phone', device.frame]
  if (rotated) classes.push('is-rotated')
  if (folded) classes.push('is-folded')
  if (dark) classes.push('is-dark')
  return {
    ...device,
    folded,
    rotated,
    frameClass: classes.join(' '),
    posterSrc: './art/' + device.poster + '.webp',
    posterAlt: device.posterAlt,
    engineLabel: device.engine + (folded ? ' · Folded' : ''),
    foldButtonLabel: folded ? 'Unfold' : 'Fold',
    showFold: device.foldable,
  }
}

export function playgroundView(deviceKey, options = {}) {
  const payload = jsonPayload(options, '{}')
  if (core && payload !== null) {
    try {
      return JSON.parse(core.playground_view(String(deviceKey ?? ''), payload))
    } catch {}
  }
  return fallbackPlaygroundView(deviceKey, options)
}

function fallbackParsePlaygroundQuery(search) {
  const params = search instanceof URLSearchParams ? search : new URLSearchParams(String(search ?? ''))
  const explicitDevice = params.get('device')
  const device = fallbackResolvePlaygroundDevice(explicitDevice ?? (params.get('app') === 'android' ? 'pixel' : 'iphone'))
  const foldValue = params.get('fold')?.toLowerCase()
  const folded = PLAYGROUND_DEVICES[device].foldable && (foldValue === '1' || foldValue === 'true' || foldValue === 'folded')
  const profile = ['iphone', 'duo', 'ipad'].includes(params.get('profile') ?? '') ? params.get('profile') : null
  const format = params.get('format') === 'mcp' ? 'mcp' : 'cli'
  const app = explicitDevice ? PLAYGROUND_DEVICES[device].sample : (params.get('app') === 'android' ? 'android' : 'ios')
  return { device, folded, profile, format, app }
}

export function parsePlaygroundQuery(search) {
  const raw = search instanceof URLSearchParams ? search.toString() : String(search ?? '')
  if (core) {
    try { return JSON.parse(core.parse_playground_query(raw)) } catch {}
  }
  return fallbackParsePlaygroundQuery(search)
}

function fallbackCapabilityMatches(item, options = {}) {
  if (!item) return false
  const filter = String(options.filter ?? 'all').toLowerCase()
  const query = String(options.query ?? '').trim().toLowerCase()
  if (filter !== 'all' && CAPABILITY_FILTERS.includes(filter)) {
    if (filter === 'ios' && !item.ios) return false
    else if (filter === 'android' && !item.android) return false
    else if (filter === 'frameworks' && item.category !== 'framework') return false
    else if (filter === 'apps' && item.category !== 'real-app') return false
    else if (filter === 'parity' && !(item.ios && item.android)) return false
  }
  if (!query) return true
  const haystack = [
    item.name, item.category, item.summary, item.coverage,
    ...(Array.isArray(item.tags) ? item.tags : []),
  ].filter(Boolean).join(' ').toLowerCase()
  return query.split(/\s+/).every(term => haystack.includes(term))
}

export function capabilityMatches(item, options = {}) {
  if (!item) return false
  const optionsPayload = jsonPayload(options, '{}')
  const itemPayload = jsonPayload(item, null)
  if (core && itemPayload !== null && optionsPayload !== null) {
    try {
      return core.capability_matches(itemPayload, optionsPayload)
    } catch {}
  }
  return fallbackCapabilityMatches(item, options)
}

export function filterCapabilities(items, options = {}) {
  const list = Array.isArray(items) ? items : []
  const itemsPayload = jsonPayload(list, '[]')
  const optionsPayload = jsonPayload(options, '{}')
  if (core && itemsPayload !== null && optionsPayload !== null) {
    try {
      return JSON.parse(core.filter_capabilities(itemsPayload, optionsPayload))
    } catch {}
  }
  return list.filter(item => fallbackCapabilityMatches(item, options))
}
