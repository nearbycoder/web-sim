// Pure helpers for the static marketing site. The browser build bundles these
// into web-sim.js; Node tests import this file directly.

export const PLAYGROUND_DEVICES = Object.freeze({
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

export const CAPABILITY_FILTERS = Object.freeze(['all', 'ios', 'android', 'frameworks', 'apps', 'parity'])

export function resolvePlaygroundDevice(value) {
  const key = String(value ?? '').trim().toLowerCase()
  if (Object.hasOwn(PLAYGROUND_DEVICES, key)) return key
  if (key === 'ios' || key === 'apple') return 'iphone'
  if (key === 'fold' || key === 'foldable') return 'duo'
  if (key === 'tablet') return 'ipad'
  if (key === 'android' || key === 'dial') return 'pixel'
  return 'iphone'
}

export function toggleFold(folded) {
  return !folded
}

export function playgroundView(deviceKey, options = {}) {
  const key = resolvePlaygroundDevice(deviceKey)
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

export function parsePlaygroundQuery(search) {
  const params = search instanceof URLSearchParams ? search : new URLSearchParams(String(search ?? ''))
  const explicitDevice = params.get('device')
  const device = resolvePlaygroundDevice(explicitDevice ?? (params.get('app') === 'android' ? 'pixel' : 'iphone'))
  const foldValue = params.get('fold')?.toLowerCase()
  const folded = PLAYGROUND_DEVICES[device].foldable && (foldValue === '1' || foldValue === 'true' || foldValue === 'folded')
  const profile = ['iphone', 'duo', 'ipad'].includes(params.get('profile') ?? '') ? params.get('profile') : null
  const format = params.get('format') === 'mcp' ? 'mcp' : 'cli'
  const app = explicitDevice ? PLAYGROUND_DEVICES[device].sample : (params.get('app') === 'android' ? 'android' : 'ios')
  return { device, folded, profile, format, app }
}

export function capabilityMatches(item, options = {}) {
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

export function filterCapabilities(items, options = {}) {
  return (Array.isArray(items) ? items : []).filter(item => capabilityMatches(item, options))
}
