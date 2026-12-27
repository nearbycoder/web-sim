// Pure helpers shared by the Browser Studio shell and its Node tests.
// Nothing in this module touches the DOM, browser storage or the network.

export const BUILD_LIMITS = Object.freeze({
  ios: 128 * 1024 * 1024,
  android: 512 * 1024 * 1024,
})

export const STUDIO_TABS = Object.freeze(['tests', 'inspect', 'data', 'info'])
export const STUDIO_THEMES = Object.freeze(['light', 'dark', 'system'])
export const STUDIO_ORIENTATIONS = Object.freeze(['portrait', 'landscape'])

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes < 1024) return Math.round(bytes) + ' B'
  const units = ['KiB', 'MiB', 'GiB']
  let value = bytes / 1024
  let index = 0
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index++
  }
  const rounded = value >= 10 ? value.toFixed(0) : value.toFixed(1)
  return rounded + ' ' + units[index]
}

export function classifyBuildName(name) {
  const lower = String(name ?? '').trim().toLowerCase()
  if (!lower) return null
  if (lower.endsWith('.apk')) return { platform: 'android', platformLabel: 'Android', format: 'apk', formatLabel: 'Android APK' }
  if (lower.endsWith('.ipa')) return { platform: 'ios', platformLabel: 'iOS', format: 'ipa', formatLabel: 'iOS IPA' }
  if (lower.endsWith('.app.zip')) return { platform: 'ios', platformLabel: 'iOS', format: 'app.zip', formatLabel: '.app.zip' }
  if (/-ios-unsigned\.zip$/.test(lower)) return { platform: 'ios', platformLabel: 'iOS', format: 'ios-unsigned', formatLabel: '-iOS-unsigned.zip' }
  return null
}

export function inspectBuildFile(file) {
  const name = String(file?.name ?? '')
  const size = Number(file?.size)
  const validSize = Number.isFinite(size) && size >= 0
  const info = classifyBuildName(name)
  if (!info) {
    return {
      ok: false, name, size: validSize ? size : 0, validSize, humanSize: validSize ? formatBytes(size) : '—',
      platform: null, platformLabel: 'Unknown', format: null, formatLabel: 'Unsupported',
      limit: null, limitLabel: '', error: 'Choose an APK, IPA, .app.zip or -iOS-unsigned.zip build.',
    }
  }
  const limit = BUILD_LIMITS[info.platform]
  const base = {
    name, size: validSize ? size : 0, validSize, humanSize: validSize ? formatBytes(size) : '—',
    platform: info.platform, platformLabel: info.platformLabel,
    format: info.format, formatLabel: info.formatLabel,
    limit, limitLabel: formatBytes(limit),
  }
  if (!validSize || size <= 0) {
    return { ...base, ok: false, error: 'This file is empty or its size could not be read.' }
  }
  if (size > limit) {
    return {
      ...base, ok: false,
      error: info.platformLabel + ' builds must be ' + formatBytes(limit) + ' or smaller; this file is ' + formatBytes(size) + '.',
    }
  }
  return { ...base, ok: true, error: null }
}

function resolveDeviceValue(value, devices) {
  const raw = String(value ?? '').trim().toLowerCase()
  if (!raw) return null
  const list = Array.isArray(devices) ? devices : []
  const direct = list.find(device => String(device.id).toLowerCase() === raw) ||
    list.find(device => String(device.name).toLowerCase() === raw)
  if (direct) return direct.id
  const aliases = {
    iphone: 'iphone-18-pro', ios: 'iphone-18-pro', phone: 'iphone-18-pro',
    duo: 'iphone-duo', fold: 'iphone-duo', foldable: 'iphone-duo',
    ipad: null, tablet: null,
    android: 'pixel-7', pixel: 'pixel-7',
  }
  if (Object.hasOwn(aliases, raw)) {
    const target = aliases[raw]
    if (target && list.some(device => device.id === target)) return target
    if (raw === 'ipad' || raw === 'tablet') {
      return list.find(device => device.os === 'ios' && /ipad/i.test(device.name))?.id ?? null
    }
    if (raw === 'android' || raw === 'pixel') {
      return list.find(device => device.os === 'android')?.id ?? null
    }
    return list.find(device => device.id === target)?.id ?? null
  }
  return null
}

export function parseStudioQuery(search, options = {}) {
  const params = search instanceof URLSearchParams ? search : new URLSearchParams(String(search ?? ''))
  const devices = options.devices ?? []
  const pick = (key, valid) => {
    const value = params.get(key)?.trim().toLowerCase()
    return value && valid.includes(value) ? value : null
  }
  const appValue = params.get('app')?.trim()
  const app = appValue && /^[A-Za-z0-9._-]{1,80}$/.test(appValue) ? appValue : null
  const inspectorRaw = params.get('inspector')?.trim().toLowerCase()
  const inspector = inspectorRaw === '1' || inspectorRaw === 'true' || inspectorRaw === 'open' ? true
    : inspectorRaw === '0' || inspectorRaw === 'false' || inspectorRaw === 'closed' ? false : null
  return {
    app,
    device: resolveDeviceValue(params.get('device'), devices),
    deviceParam: params.get('device')?.trim() || null,
    theme: pick('theme', STUDIO_THEMES),
    orientation: pick('orientation', STUDIO_ORIENTATIONS),
    tab: pick('tab', STUDIO_TABS),
    inspector,
  }
}

export function shareableStudioUrl(href, state = {}) {
  const url = new URL(String(href))
  url.hash = ''
  const set = (key, value) => {
    if (value === null || value === undefined || value === '') url.searchParams.delete(key)
    else url.searchParams.set(key, String(value))
  }
  set('device', state.device)
  set('theme', state.theme)
  set('orientation', state.orientation)
  set('tab', state.tab)
  set('app', state.app)
  if (state.inspector) url.searchParams.set('inspector', 'open')
  else url.searchParams.delete('inspector')
  return url.toString()
}

export function fuzzyScore(query, text) {
  const q = String(query ?? '').trim().toLowerCase()
  const t = String(text ?? '').toLowerCase()
  if (!q) return 0
  if (!t) return -1
  const direct = t.indexOf(q)
  if (direct >= 0) {
    const boundary = direct === 0 || /[\s/._:-]/.test(t[direct - 1]) ? 8 : 0
    return 1000 + boundary - direct * 2 - (t.length - q.length) * 0.1
  }
  let score = 0
  let cursor = 0
  let previous = -2
  for (let qi = 0; qi < q.length; qi++) {
    const character = q[qi]
    let found = -1
    for (let i = cursor; i < t.length; i++) {
      if (t[i] === character) { found = i; break }
    }
    if (found < 0) return -1
    score += 10
    if (found === previous + 1) score += 8
    if (found === 0 || /[\s/._:-]/.test(t[found - 1])) score += 6
    score -= found * 0.05
    previous = found
    cursor = found + 1
  }
  return score
}

export function filterCommands(commands, query) {
  const q = String(query ?? '').trim()
  const list = Array.isArray(commands) ? commands : []
  if (!q) return list.slice()
  return list
    .map((command, index) => {
      const values = [command.label, command.detail, command.group, ...(command.keywords ?? [])]
        .filter(Boolean).map(String)
      const score = values.reduce((best, value) => Math.max(best, fuzzyScore(q, value)), -1)
      return { command, index, score }
    })
    .filter(entry => entry.score >= 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(entry => entry.command)
}

export function buildPaletteCommands(options = {}) {
  const devices = Array.isArray(options.devices) ? options.devices : []
  const appearance = options.appearance ?? 'light'
  const commands = [
    { id: 'rotate', group: 'Device', label: options.rotated ? 'Rotate to portrait' : 'Rotate to landscape', detail: 'Orientation', keywords: ['rotate', 'orientation', 'portrait', 'landscape'], action: 'rotate' },
    { id: 'appearance:light', group: 'Appearance', label: 'App appearance: Light', detail: 'Appearance', keywords: ['theme', 'light', 'appearance'], action: 'appearance:light' },
    { id: 'appearance:dark', group: 'Appearance', label: 'App appearance: Dark', detail: 'Appearance', keywords: ['theme', 'dark', 'appearance'], action: 'appearance:dark' },
    { id: 'appearance:system', group: 'Appearance', label: 'App appearance: System', detail: 'Appearance', keywords: ['theme', 'system', 'appearance'], action: 'appearance:system' },
    { id: 'safe-grid', group: 'Inspector', label: (options.safeGrid ? 'Hide' : 'Show') + ' safe-area grid', detail: 'Overlay', keywords: ['safe area', 'grid', 'inset', 'notch'], action: 'safe-grid' },
    { id: 'layout-bounds', group: 'Inspector', label: (options.layoutBounds ? 'Hide' : 'Show') + ' layout bounds', detail: 'Overlay', keywords: ['bounds', 'layout', 'overlay'], action: 'layout-bounds' },
    { id: 'panel:info', group: 'Panels', label: 'Open App Info drawer', detail: 'Bundle, SHA-256, ABI, entitlements', keywords: ['info', 'metadata', 'entitlements', 'bundle', 'sha'], action: 'panel:info' },
    { id: 'panel:inspect', group: 'Panels', label: 'Open Inspector drawer', detail: 'Controls and text', keywords: ['inspect', 'controls', 'elements', 'drawer'], action: 'panel:inspect' },
    { id: 'panel:data', group: 'Panels', label: 'Open saved data panel', detail: 'Local storage', keywords: ['data', 'storage', 'indexeddb'], action: 'panel:data' },
    { id: 'console', group: 'Panels', label: (options.consoleOpen ? 'Hide' : 'Show') + ' console and network log', detail: 'Mini drawer', keywords: ['console', 'network', 'log', 'requests'], action: 'console' },
    { id: 'snapshot:export', group: 'Data', label: 'Export state snapshot', detail: 'Download JSON', keywords: ['export', 'snapshot', 'save', 'json'], action: 'snapshot:export', requiresApp: true },
    { id: 'snapshot:import', group: 'Data', label: 'Import state snapshot', detail: 'Restore JSON', keywords: ['import', 'snapshot', 'restore', 'json'], action: 'snapshot:import', requiresApp: true },
    { id: 'data:clear', group: 'Data', label: 'Clear app data', detail: 'Reset saved state', keywords: ['clear', 'reset', 'delete', 'data'], action: 'data:clear', requiresApp: true },
    { id: 'share', group: 'Share', label: 'Copy shareable state link', detail: 'Device, theme, orientation, tab', keywords: ['copy', 'url', 'link', 'share'], action: 'share' },
  ]
  if (Array.isArray(options.samples)) {
    for (const sample of options.samples) {
      commands.push({
        id: 'app:' + sample.key,
        group: 'Examples',
        label: 'Open ' + (sample.label ?? sample.key),
        detail: sample.file ?? 'Example build',
        keywords: ['app', 'example', sample.key, sample.file].filter(Boolean),
        action: 'app:' + sample.key,
      })
    }
  }
  for (const device of devices) {
    const os = device.os === 'android' ? 'Android' : 'iOS'
    commands.push({
      id: 'device:' + device.id,
      group: 'Devices',
      label: 'Switch to ' + device.name,
      detail: os + (device.family ? ' · ' + device.family : ''),
      keywords: ['device', device.id, device.name, device.family, device.os, os].filter(Boolean),
      action: 'device:' + device.id,
      current: device.id === options.currentDeviceId,
    })
  }
  if (options.hasApp === false) return commands.filter(command => !command.requiresApp)
  return commands
}

export function safeAreaInsets(display = {}) {
  const width = Number(display.width) || 0
  const height = Number(display.height) || 0
  const clamp = value => {
    const number = Number(value)
    return Number.isFinite(number) && number > 0 ? number : 0
  }
  return {
    width,
    height,
    top: clamp(display.top),
    right: clamp(display.right),
    bottom: clamp(display.bottom),
    left: clamp(display.left),
    gestureTop: clamp(display.gestureTop),
    gestureBottom: clamp(display.gestureBottom),
    percentages: {
      top: height ? Math.min(100, clamp(display.top) / height * 100) : 0,
      bottom: height ? Math.min(100, clamp(display.bottom) / height * 100) : 0,
      left: width ? Math.min(100, clamp(display.left) / width * 100) : 0,
      right: width ? Math.min(100, clamp(display.right) / width * 100) : 0,
    },
  }
}

const NETWORK_KINDS = /^(?:network|request|http|fetch|xhr|openurl|websocket|resource)$/i

function describeData(data) {
  if (typeof data === 'string') return data
  if (data instanceof Error) return data.message
  if (data && typeof data === 'object') {
    if (typeof data.message === 'string') return data.message
    if (typeof data.url === 'string') {
      const method = typeof data.method === 'string' ? data.method.toUpperCase() : 'GET'
      const status = data.status != null ? ' · ' + data.status : ''
      return method + ' ' + data.url + status
    }
    try { return JSON.stringify(data) } catch { return String(data) }
  }
  return data == null ? '' : String(data)
}

export function makeLogEntry(kind, data, time = Date.now()) {
  const rawKind = String(kind ?? 'log')
  const channel = NETWORK_KINDS.test(rawKind) || (data && typeof data === 'object' && typeof data.url === 'string')
    ? 'network' : 'console'
  let title = rawKind
  let detail = ''
  if (rawKind.toLowerCase() === 'openurl') {
    title = 'openURL'
    if (data && typeof data === 'object' && typeof data.url === 'string') {
      detail = data.url + (data.handled === false ? ' · blocked' : '')
    } else detail = describeData(data)
  } else if (channel === 'network' && data && typeof data === 'object' && typeof data.url === 'string') {
    title = (data.method ? String(data.method).toUpperCase() : 'GET') + (data.status != null ? ' ' + data.status : '')
    detail = data.url + (data.source ? ' · ' + data.source : '')
  } else {
    if (data && typeof data === 'object' && typeof data.level === 'string') title = data.level
    detail = describeData(data)
  }
  if (detail.length > 240) detail = detail.slice(0, 239) + '…'
  return {
    channel,
    kind: rawKind,
    title: title.slice(0, 60),
    detail,
    time: Number(time) || 0,
  }
}

export function filterLogEntries(entries, filter = 'all') {
  const list = Array.isArray(entries) ? entries : []
  if (filter === 'console' || filter === 'network') return list.filter(entry => entry.channel === filter)
  return list.slice()
}

function formatVersion(app) {
  const version = app.version ? String(app.version) : ''
  const build = app.build ? String(app.build) : ''
  if (version && build) return version + ' (' + build + ')'
  return version || build || 'Unknown'
}

export function buildAppMetadata(app = {}, context = {}) {
  const info = app.android ?? {}
  const targets = Array.isArray(app.targets) ? app.targets : []
  const platform = context.platform || context.device?.os || (app.engine === 'APK' ? 'android' : 'ios')
  const platformLabel = platform === 'android' ? 'Android' : 'iOS'
  const archive = context.archive ?? {}
  const albumName = archive.name || app.title || 'Unknown'
  const archiveSize = Number.isFinite(archive.size) ? formatBytes(archive.size) : 'Unknown'
  const digest = archive.sha256 || app.revision || app.hashes?.ipa || app.hashes?.appZip || app.hashes?.apk || ''
  const bundle = app.bundle || app.id || 'Unknown'
  const binary = platform === 'android'
    ? ('DEX ×' + (info.dexCount ?? 1) + ' · ' + (info.nativeLibraries ? info.nativeLibraries + ' native lib' + (info.nativeLibraries === 1 ? '' : 's') : 'No native libraries'))
    : (targets.filter(target => !['ios', 'wasm'].includes(target)).map(target => target === 'arm64' ? 'ARM64' : target).join(', ') || 'ARM64') +
      (targets.includes('wasm') ? ' · WebAssembly' : '')
  const fileCount = Array.isArray(app.files) ? app.files.length : null
  const assetParts = []
  if (fileCount !== null) assetParts.push(fileCount + ' file' + (fileCount === 1 ? '' : 's'))
  if (platform === 'android') {
    assetParts.push((info.dexCount ?? 1) + ' DEX')
    if (info.nativeLibraries != null) assetParts.push(info.nativeLibraries + ' native libraries')
    if (info.permissions) assetParts.push(info.permissions.length + ' permissions')
  } else {
    if (app.libraries != null) assetParts.push(app.libraries + ' linked libraries')
    if (app.imports != null) assetParts.push(app.imports + ' imports')
    if (app.hashes?.resources) assetParts.push('resource catalog')
  }
  if (!assetParts.length) assetParts.push('No extracted assets reported')

  const rows = [
    { key: 'Bundle / package ID', value: bundle },
    { key: 'Version', value: formatVersion(app) },
    { key: 'Platform', value: platformLabel + (app.engine ? ' · ' + app.engine : '') },
    { key: 'Archive', value: albumName },
    { key: 'Archive size', value: archiveSize },
    { key: 'SHA-256', value: digest || 'Unknown' },
    { key: 'Binary slice / ABI', value: binary },
    { key: 'Extracted assets', value: assetParts.join(' · ') },
  ]

  const entitlements = []
  const declared = app.entitlements ?? app.android?.entitlements
  if (Array.isArray(declared) && declared.length) {
    for (const item of declared) {
      if (typeof item === 'string') entitlements.push({ key: item, value: 'Declared' })
      else if (item && typeof item === 'object') entitlements.push({ key: String(item.key ?? item.name ?? 'Entitlement'), value: String(item.value ?? item.description ?? 'Declared') })
    }
  } else if (declared && typeof declared === 'object') {
    for (const [key, value] of Object.entries(declared)) entitlements.push({ key, value: String(value) })
  }
  if (platform === 'android') {
    const permissions = Array.isArray(info.permissions) ? info.permissions : []
    entitlements.push({ key: 'Permissions', value: permissions.length ? permissions.join(', ') : 'None declared' })
    entitlements.push({ key: 'Internet access', value: info.internet ? 'Declared (disabled offline in Studio)' : 'Not declared' })
    entitlements.push({ key: 'Cleartext / network security', value: info.networkSecurityConfig ? 'Custom policy' : 'Default' })
    entitlements.push({ key: 'Target SDK', value: info.target != null ? 'API ' + info.target : 'Unknown' })
    if (info.activity) entitlements.push({ key: 'Launch activity', value: info.activity })
    if (info.compose || info.unity || info.requiresSplits) {
      entitlements.push({ key: 'Build traits', value: [info.compose ? 'Compose' : '', info.unity ? 'Unity' : '', info.requiresSplits ? 'Split APK' : ''].filter(Boolean).join(' · ') })
    }
  } else {
    const iosDeclared = Array.isArray(declared) ? declared : declared && typeof declared === 'object' ? Object.keys(declared) : []
    entitlements.push({ key: 'Entitlements', value: iosDeclared.length ? iosDeclared.join(', ') : 'None declared in archive manifest' })
    entitlements.push({ key: 'Targets', value: targets.length ? targets.join(', ') : 'ios' })
    if (app.minimum != null) entitlements.push({ key: 'Minimum iOS', value: String(app.minimum) })
    if (app.build != null) entitlements.push({ key: 'Build number', value: String(app.build) })
    if (app.landscapeOnly) entitlements.push({ key: 'Orientation', value: 'Landscape only' })
  }
  return {
    rows,
    entitlements,
    summary: {
      bundle, platform, platformLabel, archiveName: albumName, archiveSize, digest, binary,
      assetCount: fileCount,
    },
  }
}
