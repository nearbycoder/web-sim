import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import makeSiteStudioCore from '../runtime/wasm/site-studio-core.mjs'
import { byId, metrics } from '../runtime/devices.mjs'
import * as kit from '../studio/pages/studio-kit.mjs'
import * as site from '../site/site-tools.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const binary = resolve(root, 'dist/blood/site-validator')
const webBundle = buildSync({
  stdin: {
    contents: `export * from './web/dom'; export * from './web/performance'`,
    resolveDir: root,
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
}).outputFiles[0].text
const web = await import('data:text/javascript;base64,' + Buffer.from(webBundle).toString('base64'))
const core = makeSiteStudioCore({})

function runValidator(args, options = {}) {
  return spawnSync(binary, args, {
    cwd: options.cwd ?? root,
    encoding: 'utf8',
    timeout: 30000,
  })
}

test('Blood packages are zero-unsafe, zero-host-import Wasm and native binary artifacts', () => {
  const pkg = JSON.parse(readFileSync(resolve(root, 'blood/site-studio-core/abi.json'), 'utf8'))
  assert.equal(pkg.name, 'site-studio-core')
  assert.equal(pkg.imports.length, 0)
  assert.equal(pkg.ws, null)
  assert.ok(pkg.exports.length >= 80)
  for (const file of ['package.blood', 'abi.json', 'src/lib.blood']) {
    assert.ok(existsSync(resolve(root, 'blood/site-studio-core', file)), file)
  }
  assert.ok(existsSync(resolve(root, 'blood/site-validator/package.blood')))
  assert.ok(existsSync(resolve(root, 'blood/site-validator/src/main.blood')))
  const sources = [
    'blood/site-studio-core/src/lib.blood',
    'blood/site-validator/src/main.blood',
  ]
  for (const source of sources) {
    const text = readFileSync(resolve(root, source), 'utf8')
    assert.doesNotMatch(text, /std\.Unsafe|\bextern\b|let\s+mut\s/, source)
  }
  const generated = readFileSync(resolve(root, 'runtime/wasm/site-studio-core.mjs'), 'utf8')
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"name":"site-studio-core"/)
  assert.equal(core.blood, true)
  assert.ok(existsSync(binary), 'run node scripts/compile-blood.mjs site-validator first')
  assert.ok(statSync(binary).isFile() && statSync(binary).size > 0)
})

test('site-studio-core studio-kit helpers match studio/pages/studio-kit.mjs', () => {
  assert.equal(core.build_limit_ios(), kit.BUILD_LIMITS.ios)
  assert.equal(core.build_limit_android(), kit.BUILD_LIMITS.android)
  assert.equal(core.studio_tabs(), kit.STUDIO_TABS.join('|'))
  assert.equal(core.studio_themes(), kit.STUDIO_THEMES.join('|'))
  assert.equal(core.studio_orientations(), kit.STUDIO_ORIENTATIONS.join('|'))

  for (const value of [0, 1, 512.4, 1023.6, 1024, 1536, 10 * 1024, 1024 * 1024, 3 * 1024 * 1024, 2.5 * 1024 ** 3, -1, NaN, Infinity]) {
    assert.equal(core.format_bytes(value), kit.formatBytes(value), `formatBytes(${value})`)
  }
  for (const name of ['Daylight.ipa', 'Focus.APK', 'x.app.zip', 'x-iOS-unsigned.zip', 'notes.txt', '', ' .ipa ']) {
    assert.deepEqual(JSON.parse(core.classify_build_name(name)), kit.classifyBuildName(name), `classify ${name}`)
  }
  for (const [name, size] of [
    ['Daylight.ipa', 1024], ['Focus.apk', 4096], ['empty.ipa', 0],
    ['big.ipa', kit.BUILD_LIMITS.ios + 1], ['bad.txt', 100], ['x.ipa', NaN],
    ['neg.ipa', -2], ['max.apk', kit.BUILD_LIMITS.android],
  ]) {
    assert.deepEqual(
      JSON.parse(core.inspect_build_file(name, size)),
      kit.inspectBuildFile({ name, size }),
      `inspect ${name} ${size}`,
    )
  }

  const devices = [
    { id: 'iphone-18-pro', name: 'iPhone 18 Pro', os: 'ios', family: 'iPhone' },
    { id: 'iphone-duo', name: 'iPhone Duo', os: 'ios', family: 'iPhone', inner: {} },
    { id: 'ipad-pro-11-m5', name: 'iPad Pro 11″ (M5)', os: 'ios', family: 'iPad' },
    { id: 'pixel-7', name: 'Pixel 7', os: 'android', family: 'Phones' },
  ]
  for (const search of [
    '?device=duo&theme=dark&orientation=landscape&tab=info&app=daylight&inspector=open',
    '?device=iphone', '?device=ipad', '?device=pixel', '?device=tablet', '?device=android',
    '?device=nope&theme=neon&orientation=diagonal&tab=evil&app=<script>&inspector=maybe',
    '?inspector=0', '?inspector=closed', '?app=a.b_c-1', '?app=' + 'a'.repeat(81), '',
  ]) {
    assert.deepEqual(
      JSON.parse(core.parse_studio_query(search, JSON.stringify(devices))),
      kit.parseStudioQuery(search, { devices }),
      `parseStudioQuery ${search}`,
    )
  }
  const states = [
    { device: 'iphone-duo', theme: 'dark', orientation: 'portrait', tab: 'inspect', app: 'daylight', inspector: true },
    {},
    { device: 'iphone-18-pro', theme: 'light', orientation: 'landscape', tab: 'tests' },
    { device: '', theme: '', inspector: false },
  ]
  for (const href of [
    'https://example.com/web-sim/studio/?keep=1&tab=tests#old',
    'https://example.com/web-sim/studio/',
    'http://x.test/?app=a&device=b',
  ]) {
    for (const state of states) {
      assert.equal(
        core.shareable_studio_url(href, JSON.stringify(state)),
        kit.shareableStudioUrl(href, state),
        `shareableStudioUrl ${href}`,
      )
    }
  }
  for (const [q, t] of [
    ['clear', 'Clear app data'], ['clr', 'Clear app data'], ['zzz', 'Clear app data'],
    ['', 'abc'], ['ab', ''], ['duo', 'iPhone Duo'], ['ride', 'Rotate to portrait'],
  ]) {
    assert.equal(core.fuzzy_score(q, t), kit.fuzzyScore(q, t), `fuzzyScore(${q}, ${t})`)
  }

  const paletteOptions = {
    devices, currentDeviceId: 'iphone-18-pro', rotated: false, appearance: 'light',
    layoutBounds: false, safeGrid: false, consoleOpen: false, hasApp: true,
    samples: [{ key: 'daylight', label: 'Daylight', file: 'Daylight.ipa' }],
  }
  const commands = kit.buildPaletteCommands(paletteOptions)
  assert.deepEqual(JSON.parse(core.build_palette_commands(JSON.stringify(paletteOptions))), commands)
  const noAppOptions = { devices, hasApp: false }
  assert.deepEqual(
    JSON.parse(core.build_palette_commands(JSON.stringify(noAppOptions))),
    kit.buildPaletteCommands(noAppOptions),
  )
  for (const q of ['duo', 'clear', 'ipad', 'rotate', 'app', 'zzz', '']) {
    assert.deepEqual(JSON.parse(core.filter_commands(JSON.stringify(commands), q)), kit.filterCommands(commands, q))
  }
  for (const display of [
    { width: 400, height: 800, top: 48, bottom: 34, left: 0, right: 0, gestureTop: 0, gestureBottom: 12 },
    {},
    { width: 100, height: 0, top: -5, left: '10' },
  ]) {
    assert.deepEqual(JSON.parse(core.safe_area_insets(JSON.stringify(display))), kit.safeAreaInsets(display))
  }

  const logCases = [
    ['network', { method: 'get', url: 'https://example.test/a', status: 200 }, 1000],
    ['openURL', { url: 'https://example.test', handled: false }, 1000],
    ['console', { level: 'error', message: 'Boom' }, 1000],
    ['log', 'x'.repeat(400), 1000],
    ['http', { url: 'https://x', source: 'fetch', status: 404, method: 'POST' }, 0],
    ['log', { a: 1 }, 1000],
    ['log', null, 1000],
    ['request', { message: 'm' }, 1000],
  ]
  for (const [kind, data, time] of logCases) {
    assert.deepEqual(
      JSON.parse(core.make_log_entry(kind, JSON.stringify(data), time)),
      kit.makeLogEntry(kind, data, time),
      `makeLogEntry ${kind}`,
    )
  }
  const entries = logCases.map(([kind, data, time]) => kit.makeLogEntry(kind, data, time))
  for (const filter of ['all', 'network', 'console']) {
    assert.deepEqual(
      JSON.parse(core.filter_log_entries(JSON.stringify(entries), filter)),
      kit.filterLogEntries(entries, filter),
    )
  }
  const appCases = [
    [{
      title: 'Daylight', bundle: 'local.websim.daylight', version: '1.0', build: '42', engine: 'IPA',
      targets: ['ios', 'arm64', 'wasm'], minimum: '16.0', libraries: 2, imports: 31,
      hashes: { ipa: 'archive-digest', resources: 'resource-digest' },
    }, { platform: 'ios', archive: { name: 'Daylight.ipa', size: 3 * 1024 * 1024, sha256: 'archive-digest' } }],
    [{
      title: 'Focus Dial', bundle: 'example.dial', version: '1.0', build: '9', engine: 'APK',
      targets: ['android'],
      android: {
        activity: 'example.dial.TimerActivity', permissions: ['android.permission.INTERNET'],
        internet: false, target: 35, dexCount: 3, nativeLibraries: 1, compose: true,
      },
      files: ['classes.dex', 'AndroidManifest.xml'],
    }, { platform: 'android', archive: { name: 'FocusDial.apk', size: 4096, sha256: 'apk-digest' } }],
    [{}, {}],
  ]
  for (const [app, context] of appCases) {
    assert.deepEqual(
      JSON.parse(core.build_app_metadata(JSON.stringify(app), JSON.stringify(context))),
      kit.buildAppMetadata(app, context),
    )
  }
})

test('site-studio-core site-tools helpers match site/site-tools.js', () => {
  assert.deepEqual(JSON.parse(core.playground_devices()), Object.values(site.PLAYGROUND_DEVICES))
  assert.equal(core.capability_filters(), site.CAPABILITY_FILTERS.join('|'))
  for (const value of ['fold', 'foldable', 'android', 'tablet', 'ios', 'iphone', 'duo', 'ipad', 'pixel', 'unknown', '']) {
    assert.equal(core.resolve_playground_device(value), site.resolvePlaygroundDevice(value))
  }
  assert.equal(core.toggle_fold(false), site.toggleFold(false))
  assert.equal(core.toggle_fold(true), site.toggleFold(true))
  for (const key of ['iphone', 'duo', 'ipad', 'pixel', 'fold', 'tablet', 'android', 'nope']) {
    for (const options of [{}, { folded: true }, { rotated: true }, { dark: true }, { folded: true, rotated: true, dark: true }]) {
      assert.deepEqual(
        JSON.parse(core.playground_view(key, JSON.stringify(options))),
        site.playgroundView(key, options),
        `playgroundView ${key}`,
      )
    }
  }
  for (const search of [
    '?device=duo&fold=folded&app=android&format=mcp&profile=iphone',
    '?app=android', '?device=ipad&profile=duo', '?profile=ipad&format=cli', '?device=',
  ]) {
    assert.deepEqual(JSON.parse(core.parse_playground_query(search)), site.parsePlaygroundQuery(search))
  }
  const items = [
    { name: 'SwiftUI & UIKit', category: 'framework', ios: true, android: false, tags: ['swift', 'ios'], summary: 'Daylight', coverage: 'Supported' },
    { name: 'Jetpack Compose', category: 'framework', ios: false, android: true, tags: ['kotlin', 'android'], summary: 'Focus Dial' },
    { name: 'SQLite', category: 'framework', ios: true, android: true, tags: ['database'], summary: 'storage' },
    { name: 'Daylight', category: 'real-app', ios: true, android: false, tags: ['weather'], summary: 'iPhone' },
    { name: 'Tally', category: 'real-app', ios: true, android: true, tags: ['counter'], summary: 'Both' },
  ]
  for (const options of [
    { filter: 'all' }, { filter: 'ios' }, { filter: 'android' }, { filter: 'frameworks' },
    { filter: 'apps' }, { filter: 'parity' }, { query: 'sqlite' }, { query: 'daylight' },
    { query: 'tally', filter: 'apps' }, { filter: 'unknown-filter' }, { query: 'swift ios' },
  ]) {
    assert.deepEqual(
      JSON.parse(core.filter_capabilities(JSON.stringify(items), JSON.stringify(options))),
      site.filterCapabilities(items, options),
    )
  }
  for (const item of items) {
    for (const options of [{ filter: 'ios' }, { filter: 'android' }, { filter: 'frameworks' }, { filter: 'apps' }, { filter: 'parity' }, { query: 'dial' }]) {
      assert.equal(
        core.capability_matches(JSON.stringify(item), JSON.stringify(options)),
        site.capabilityMatches(item, options),
      )
    }
  }
})

test('site-studio-core vision filters, hit-testing and network helpers match web/dom.ts', () => {
  assert.deepEqual(JSON.parse(core.vision_filter_modes()), web.VISION_FILTER_MODES)
  assert.equal(core.default_vision_filter(), web.DEFAULT_VISION_FILTER)
  for (const mode of ['none', 'protanopia', 'deuteranopia', 'tritanopia', 'achromatopsia', 'high-contrast', 'bogus', 'Deuteranopia', '']) {
    assert.equal(core.normalize_vision_filter(mode), web.normalizeVisionFilter(mode))
    assert.equal(core.vision_filter_css(mode), web.visionFilterCss(mode))
    const matrix = web.visionFilterMatrix(mode)
    assert.equal(core.vision_filter_matrix(mode), matrix === null ? '' : matrix)
  }
  const svg = core.render_vision_filter_defs()
  assert.match(svg, /^<svg id="vision-filter-defs"/)
  for (const id of ['protanopia', 'deuteranopia', 'tritanopia', 'achromatopsia', 'high-contrast']) {
    assert.match(svg, new RegExp(`id="vision-${id}"`))
  }
  assert.match(svg, /feComponentTransfer/)
  assert.match(svg, /slope="1\.55"/)

  const controls = [
    { label: 'Back', role: 'button', x: 0, y: 0, width: 100, height: 50 },
    { label: 'Overlay', role: 'button', x: 40, y: 20, width: 100, height: 50 },
  ]
  for (const [x, y] of [[10, 10], [50, 30], [-1, 10], [200, 200], [100, 50], [139, 69], [140, 70]]) {
    assert.equal(core.hit_test_control(JSON.stringify(controls), x, y), web.hitTestControl(controls, x, y))
  }
  const display = { width: 393, height: 852, px: 1179, py: 2556 }
  const rect = { left: 260, top: 100, width: 393, height: 852 }
  for (const [cx, cy, r, d] of [
    [390, 313, rect, display], [260, 100, rect, display], [0, 0, rect, display],
    [10, 10, null, display], [10, 10, rect, null],
    [10, 10, { left: 0, top: 0, width: 0, height: 10 }, display],
  ]) {
    assert.deepEqual(
      JSON.parse(core.device_point_from_client(cx, cy, JSON.stringify(r), JSON.stringify(d))),
      web.devicePointFromClient(cx, cy, r, d),
    )
    assert.equal(
      core.control_at_client_point(JSON.stringify(controls), cx, cy, JSON.stringify(r), JSON.stringify(d)),
      web.controlAtClientPoint(controls, cx, cy, r, d),
    )
  }

  assert.equal(core.network_method_filters(), web.NETWORK_METHOD_FILTERS.join('|'))
  assert.equal(core.network_status_filters(), web.NETWORK_STATUS_FILTERS.join('|'))
  const entries = [
    { id: 1, method: 'GET', origin: 'https://api.example.com', path: '/v1/users', status: 200, ok: true, ms: 12, bytes: 120, profile: 'normal', error: null },
    { id: 2, method: 'POST', origin: 'https://api.example.com', path: '/v1/login', status: 401, ok: false, ms: 90, bytes: 64, profile: '3g', error: null, requestHeaders: { 'Content-Type': 'application/json', 'X-Trace': 'abc' }, requestBody: { user: 'ada' }, responseBody: '{"error":"unauthorized","retry":false}' },
    { id: 3, method: 'DELETE', origin: 'https://cdn.example.com', path: '/assets/old.png', status: 503, ok: false, ms: 300, bytes: 0, profile: 'lossy', error: null, responseBody: 'upstream down' },
    { id: 4, method: 'PUT', origin: 'https://api.example.com', path: '/v1/profile', status: null, ok: false, ms: 0, bytes: 0, profile: 'offline', error: -7 },
    { id: 5, method: 'PATCH', origin: 'https://api.example.com', path: '/s', status: 302, ok: true, ms: 1, bytes: 10, profile: 'normal', error: null, responseHeaders: [['Content-Type', 'text/plain'], ['X-A', '1']], response: { body: '{"ok":true}' }, requestHeaders: { accept: 'text/plain' } },
    { id: 6, method: 'get', origin: 'https://api.example.com', path: '/empty', status: 204, ok: true, ms: 2, bytes: 0, profile: 'normal', error: 0, contentType: 'application/xml', requestBody: 'raw', body: { a: 1 } },
  ]
  for (const entry of entries) {
    const json = JSON.stringify(entry)
    assert.equal(core.network_entry_url(json), web.networkEntryUrl(entry))
    assert.deepEqual(JSON.parse(core.network_request_headers(json)), web.networkRequestHeaders(entry))
    assert.deepEqual(JSON.parse(core.network_response_headers(json)), web.networkResponseHeaders(entry))
    assert.equal(core.network_status_text(json), web.networkStatusText(entry))
    assert.equal(core.format_curl_command(json), web.formatCurlCommand(entry))
    assert.equal(core.format_network_response_preview(json), web.formatNetworkResponsePreview(entry))
    assert.deepEqual(JSON.parse(core.network_response_details(json)), web.networkResponseDetails(entry))
  }
  for (const entry of [{ status: 204 }, { error: -7 }, {}]) {
    assert.equal(
      core.format_network_response_preview(JSON.stringify(entry)),
      web.formatNetworkResponsePreview(entry),
    )
  }
  const filtersList = [
    [{ query: 'example.com' }], [{ query: 'login' }], [{ method: 'POST' }], [{ status: '4xx' }],
    [{ status: '5xx' }], [{ method: 'DELETE', status: '5xx' }], [{ query: 'api', method: 'GET', status: '2xx' }],
    [{ status: '3xx' }], [{ status: '405' }], [{ status: 'ERR' }], [{ method: 'ALL' }],
    ['POST'], ['login'], ['POST', '4xx'], [{ method: 'get', status: '2xx' }, '5xx'],
  ]
  for (const item of filtersList) {
    const filters = item[0]
    const status = item[1]
    const want = web.filterNetworkEntries(entries, filters, status)
    const filtersArg = typeof filters === 'string' ? filters : JSON.stringify(filters)
    assert.deepEqual(
      JSON.parse(core.filter_network_entries(JSON.stringify(entries), filtersArg, status ?? '')),
      want,
    )
  }
})

test('site-studio-core console helpers match web/dom.ts', () => {
  assert.deepEqual(JSON.parse(core.console_filter_chips()), web.CONSOLE_FILTER_CHIPS)
  const events = [
    { sequence: 1, time: 1700000000000, app: 'system', type: 'device.volume', detail: { level: 50 } },
    { sequence: 2, time: 1700000001000, app: 'demo', type: 'network.error', detail: { status: 500 } },
    { sequence: 3, time: 1700000002000, app: 'demo', type: 'device.warning', detail: 'slow motion' },
    { sequence: 4, time: 1700000003000, app: 'demo', type: 'gesture.tap', detail: { x: 1, y: 2 } },
    { sequence: 5, time: 1700000004000, app: 'demo', type: 'push.delivered', detail: { ok: true } },
    { sequence: 6, app: '', type: 'input.key', detail: null, category: 'input', severity: 'fatal' },
    { sequence: 7, time: 1700000005000, app: 'demo', type: 'app.timed out', detail: 'low memory' },
    { sequence: 8, type: 'biometrics.face', detail: 'denied' },
  ]
  for (const event of events) {
    const json = JSON.stringify(event)
    assert.equal(core.console_event_category(json), web.consoleEventCategory(event))
    assert.equal(core.console_event_severity(json), web.consoleEventSeverity(event))
    assert.equal(core.format_console_event_log_line(json), web.formatConsoleEventLogLine(event))
  }
  for (const type of ['gesture.tap', 'network.request', 'device.volume', 'app.launch', 'motion.gyro', 'touch.start', 'pinch.zoom', 'biometrics.ok', 'notification.arrive', 'websocket.open', 'random']) {
    assert.equal(core.console_event_category(JSON.stringify(type)), web.consoleEventCategory(type))
    assert.equal(core.console_event_severity(JSON.stringify({ type })), web.consoleEventSeverity({ type }))
  }
  for (const filters of [
    { chip: 'errors' }, { chip: 'warnings' }, { chip: 'input' }, { chip: 'network' },
    { chip: 'system' }, { category: 'device' }, { category: 'all' }, { query: 'demo', chip: 'network' },
    { query: 'slow' }, { query: 'demo' }, { chip: 'all', query: 'none' },
  ]) {
    assert.deepEqual(
      JSON.parse(core.filter_console_events(JSON.stringify(events), JSON.stringify(filters))),
      web.filterConsoleEvents(events, filters),
    )
  }
  assert.deepEqual(JSON.parse(core.format_console_events_json(JSON.stringify(events))), events)
  assert.equal(core.format_console_events_json(JSON.stringify(events)), web.formatConsoleEventsJson(events))
  assert.equal(core.format_console_events_log(JSON.stringify(events)), web.formatConsoleEventsLog(events))
  for (const format of ['json', 'log', 'LOG', 'other']) {
    const got = JSON.parse(core.build_console_export(JSON.stringify(events), format, 1700000000000))
    const want = web.buildConsoleExport(events, format)
    assert.equal(got.format, want.format)
    assert.equal(got.mimeType, want.mimeType)
    assert.equal(got.content, want.content)
    assert.match(got.filename, /^console-events-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.(json|log)$/)
  }
})

test('site-studio-core device presets and workspace preferences match web/dom.ts', () => {
  assert.deepEqual(JSON.parse(core.device_presets()), web.DEVICE_PRESETS)
  for (const value of ['compact', 'small', 'phone', 'compact-phone', 'large', 'max', 'large-phone', 'ipad', 'tablet', 'pixel', 'android', 'iphone-se-3', 'iphone-15-pro-max', 'ipad-air-11', 'pixel-7', 'unknown', '']) {
    assert.equal(core.normalize_device_preset_id(value), web.normalizeDevicePresetId(value) ?? '')
  }
  for (const id of ['iphone-se-3', 'iphone-15-pro-max', 'ipad-air-11', 'pixel-7', 'iphone-18-pro']) {
    const want = web.devicePresetForDevice(id) ?? null
    assert.deepEqual(JSON.parse(core.device_preset_for_device(id)), want)
    assert.deepEqual(JSON.parse(core.device_preset_for_device(JSON.stringify(byId.get(id)))), want)
  }
  for (const raw of ['compact', 'android', 'iphone-se-3', 'iphone-15-pro-max', 'ipad-air-11', 'pixel-7', 'iphone-18-pro', 'unknown']) {
    assert.equal(core.device_for_preset(raw), web.deviceForPreset(raw)?.id ?? '')
    const want = web.resolveDevicePreset(raw)
    const got = JSON.parse(core.resolve_device_preset(raw))
    if (!want) assert.equal(got, null)
    else {
      assert.deepEqual(got.preset, want.preset)
      assert.equal(got.device.id, want.device.id)
    }
  }
  for (const [from, to] of [['iphone-se-3', 'iphone-15-pro-max'], ['ipad-air-11', 'pixel-7'], ['iphone-se-3', 'iphone-se-3']]) {
    const da = byId.get(from)
    const db = byId.get(to)
    const ma = metrics(da, false, false)
    const mb = metrics(db, false, false)
    const want = web.computeDevicePresetDelta(da, ma, db, mb)
    const got = JSON.parse(core.compute_device_preset_delta(JSON.stringify(da), JSON.stringify(ma), JSON.stringify(db), JSON.stringify(mb)))
    assert.deepEqual(got, want)
    assert.equal(core.format_device_preset_delta(JSON.stringify(want)), web.formatDevicePresetDelta(want))
  }
  for (const id of ['iphone-se-3', 'iphone-15-pro-max', 'ipad-air-11', 'pixel-7']) {
    assert.deepEqual(
      JSON.parse(core.preset_display(id)),
      JSON.parse(JSON.stringify(web.presetDisplay(byId.get(id)))),
    )
  }

  assert.equal(core.workspace_preferences_key(), web.WORKSPACE_PREFERENCES_KEY)
  assert.deepEqual(JSON.parse(core.default_workspace_preferences()), web.DEFAULT_WORKSPACE_PREFERENCES)
  const prefInputs = [
    null, {}, { appearance: 'dark' }, { theme: 'light' }, { appearance: 'neon' },
    { device: 'iphone-se-3' }, { device: 'no-such-device' }, { devicePreset: 'tablet' },
    { device: 'iphone-se-3', devicePreset: 'android' },
    { inspectorOpen: true, inspectorTab: 'Network', safeAreaOverlay: true, visionFilter: 'Deuteranopia' },
    { inspectorOpen: 'yes', safeAreaOverlay: 1, visionFilter: 'ultraviolet' },
  ]
  for (const input of prefInputs) {
    assert.deepEqual(
      JSON.parse(core.normalize_workspace_preferences(JSON.stringify(input))),
      web.normalizeWorkspacePreferences(input),
    )
  }
  const storageMap = new Map()
  const storage = {
    getItem: key => storageMap.has(key) ? storageMap.get(key) : null,
    setItem: (key, value) => storageMap.set(key, String(value)),
    removeItem: key => storageMap.delete(key),
  }
  assert.deepEqual(JSON.parse(core.load_workspace_preferences('')), web.loadWorkspacePreferences(storage))
  const patch = {
    theme: 'dark', appearance: 'dark', device: 'iphone-se-3', inspectorOpen: true,
    inspectorTab: 'performance', safeAreaOverlay: true, visionFilter: 'protanopia',
  }
  const saved = web.saveWorkspacePreferences(patch, storage)
  assert.deepEqual(JSON.parse(core.save_workspace_preferences('', JSON.stringify(patch))), saved)
  assert.equal(core.has_workspace_preferences(storageMap.get('web-sim.workspace.v1')), web.hasWorkspacePreferences(storage))
  const savedPreset = web.saveWorkspacePreferences({ devicePreset: 'tablet' }, storage)
  assert.deepEqual(
    JSON.parse(core.save_workspace_preferences(storageMap.get('web-sim.workspace.v1'), JSON.stringify({ devicePreset: 'tablet' }))),
    savedPreset,
  )
  for (const raw of ['', '{not json', 'null', '[]', '{}', '{"a":1}', '"str"', '42']) {
    storageMap.set(web.WORKSPACE_PREFERENCES_KEY, raw)
    assert.deepEqual(JSON.parse(core.load_workspace_preferences(raw)), web.loadWorkspacePreferences(storage), `load ${raw}`)
    assert.equal(core.has_workspace_preferences(raw), web.hasWorkspacePreferences(storage), `has ${raw}`)
  }
  storageMap.set(web.WORKSPACE_PREFERENCES_KEY, JSON.stringify({
    appearance: 'neon', inspectorTab: 'bogus', device: 'no-such-device', devicePreset: 'nope',
    inspectorOpen: 'yes', safeAreaOverlay: 1, visionFilter: 'ultraviolet',
  }))
  assert.deepEqual(
    JSON.parse(core.load_workspace_preferences(storageMap.get(web.WORKSPACE_PREFERENCES_KEY))),
    web.loadWorkspacePreferences(storage),
  )
})

test('site-studio-core performance math and exports match web/performance.ts', () => {
  assert.equal(core.frame_history_limit(), web.FRAME_HISTORY_LIMIT)
  for (const [name, want] of [
    ['jank_frame_ms', web.JANK_FRAME_MS], ['long_frame_ms', web.LONG_FRAME_MS],
    ['target_60fps_ms', web.TARGET_60FPS_MS], ['target_30fps_ms', web.TARGET_30FPS_MS],
    ['jank_16_7_ms', web.JANK_16_7_MS], ['jank_33_3_ms', web.JANK_33_3_MS],
    ['frame_budget_ms', web.FRAME_BUDGET_MS],
  ]) {
    assert.equal(core[name](), want, name)
  }
  for (const samples of [[10, 16.7, 16.71, 24, 33.3, 33.31, 42], [], [0, 0.1, 16.6, 20, 33.3], [-1, 5]]) {
    assert.deepEqual(JSON.parse(core.compute_jank_counts(JSON.stringify(samples))), web.computeJankCounts(samples))
    assert.deepEqual(JSON.parse(core.count_jank_frames(JSON.stringify(samples))), web.countJankFrames(samples))
    assert.equal(core.jank16_count(JSON.stringify(samples)), web.computeJankCounts(samples).jank16Frames)
    assert.equal(core.jank33_count(JSON.stringify(samples)), web.computeJankCounts(samples).jank33Frames)
    for (const budget of [0, 1000 / 60, 20, -5]) {
      assert.deepEqual(
        JSON.parse(core.compute_frame_breakdown(JSON.stringify(samples), budget)),
        web.computeFrameBreakdown(samples, budget),
      )
      assert.deepEqual(
        JSON.parse(core.frame_breakdown(JSON.stringify(samples), budget)),
        web.frameBreakdown(samples, budget),
      )
    }
  }
  const report = {
    timestamp: '2026-01-02T03:04:05.000Z', app: 'demo', device: 'iphone-15', runtime: 'ios',
    fps: 58.5, avgFrameMs: 17.1, p50FrameMs: 16.5, p95FrameMs: 24.2, maxFrameMs: 42,
    jankFrames: 3, jank16Frames: 3, jank33Frames: 1, longFrames: 1, droppedFrames: 1,
    totalFrames: 7, guestBytes: 1024, jsHeapBytes: 2048, history: [14, 16, 16.5, 24, 28, 42],
  }
  assert.equal(core.performance_csv(JSON.stringify(report)), web.performanceCsv(report))
  assert.equal(core.performance_json(JSON.stringify(report)), web.performanceJson(report))
  for (const format of ['csv', 'json', 'CSV', 'other']) {
    assert.deepEqual(
      JSON.parse(core.build_performance_export(JSON.stringify(report), format, 1700000000000)),
      web.buildPerformanceExport(report, format),
    )
  }
  const noStamp = { ...report }
  delete noStamp.timestamp
  for (const format of ['csv', 'json']) {
    const want = web.buildPerformanceExport(noStamp, format)
    const got = JSON.parse(core.build_performance_export(JSON.stringify(noStamp), format, Date.now()))
    assert.equal(got.filename.slice(0, 20), want.filename.slice(0, 20))
    assert.equal(got.content, want.content)
  }
})

test('native site-validator checks dist/pages when present', t => {
  const pages = resolve(root, 'dist/pages')
  if (!existsSync(pages)) {
    t.skip('dist/pages not built in this checkout')
    return
  }
  const result = runValidator([])
  assert.equal(result.status, 0, result.stderr || result.stdout)
  assert.equal(result.stderr, '')
  assert.match(result.stdout, /^Static build size summary:/)
  assert.match(result.stdout, /\n  HTML\s+\d/)
  assert.match(result.stdout, /\n  CSS\s+\d/)
  assert.match(result.stdout, /\n  JavaScript\s+\d/)
  assert.match(result.stdout, /\n  Fonts \/ images \/ archives \/ other\s+\d/)
  assert.match(result.stdout, /\n  Total\s+\d/)
  assert.match(result.stdout, /index\.html/)
})

test('native site-validator verifies nested local references and size breakdown', t => {
  assert.ok(existsSync(binary))
  const dir = mkdtempSync(join(tmpdir(), 'blood-site-validator-ok-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, 'assets'), { recursive: true })
  mkdirSync(join(dir, 'studio'), { recursive: true })
  writeFileSync(join(dir, 'assets', 'app.css'), 'body{color:red}')
  writeFileSync(join(dir, 'app.js'), 'console.log(1)')
  writeFileSync(join(dir, 'logo.svg'), '<svg/>')
  writeFileSync(join(dir, 'archive.zip'), 'PK')
  writeFileSync(join(dir, 'notes.txt'), 'hello')
  writeFileSync(join(dir, 'studio', 'index.html'), [
    '<!doctype html>',
    '<link rel="stylesheet" href="../assets/app.css">',
    '<a href="../">home</a>',
    '<a href="#skip">skip</a>',
    '<a href="?app=android">query</a>',
    '<a href="https://example.test/x">external</a>',
    '<a href="//cdn.test/x.js">protocol-relative</a>',
    '<img src="{{device}}.webp">',
    '',
  ].join('\n'))
  writeFileSync(join(dir, 'index.html'), [
    '<!doctype html>',
    '<a href="studio/">Studio</a>',
    '<link rel="stylesheet" href="assets/app.css?v=1">',
    '<script src="app.js"></script>',
    '<img src="logo.svg" poster="logo.svg">',
    '<a href="archive.zip">zip</a>',
    '<a href="#main">skip</a>',
    '',
  ].join('\n'))
  const result = runValidator([dir])
  assert.equal(result.status, 0, result.stderr || result.stdout)
  assert.equal(result.stderr, '')
  assert.match(result.stdout, /index\.html/)
  assert.match(result.stdout, /studio\/index\.html/)
  assert.match(result.stdout, /assets\/app\.css/)
  assert.match(result.stdout, /HTML\s+\d+ B/)
  assert.match(result.stdout, /CSS\s+\d+ B/)
  assert.match(result.stdout, /JavaScript\s+\d+ B/)
  assert.match(result.stdout, /Fonts \/ images \/ archives \/ other\s+\d+ B/)
  assert.match(result.stdout, /Total\s+\d+ B/)
  assert.doesNotMatch(result.stdout, /Size budget violations/)
})

test('native site-validator rejects broken local references', t => {
  assert.ok(existsSync(binary))
  const dir = mkdtempSync(join(tmpdir(), 'blood-site-validator-broken-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, 'studio'), { recursive: true })
  writeFileSync(join(dir, 'studio', 'index.html'), 'ok')
  writeFileSync(join(dir, 'index.html'), '<a href="studio/">ok</a><link href="missing.css"><img src="missing.png">')
  const result = runValidator([dir])
  assert.equal(result.status, 1)
  assert.match(result.stdout, /Static build size summary:/)
  assert.match(result.stderr, /Broken local references in generated HTML:/)
  assert.match(result.stderr, /index\.html -> missing\.css/)
  assert.match(result.stderr, /index\.html -> missing\.png/)
  assert.doesNotMatch(result.stderr, /studio/)
})

test('native site-validator reports structured JSON QA metrics', t => {
  assert.ok(existsSync(binary))
  const dir = mkdtempSync(join(tmpdir(), 'blood-site-validator-json-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, 'studio'), { recursive: true })
  writeFileSync(join(dir, 'index.html'), '<a href="studio/">Studio</a><script src="app.js"></script>')
  writeFileSync(join(dir, 'studio', 'index.html'), '<a href="../index.html">Home</a>')
  writeFileSync(join(dir, 'site.css'), Buffer.alloc(4096, 0x61))
  writeFileSync(join(dir, 'app.js'), Buffer.alloc(2048, 0x62))
  writeFileSync(join(dir, 'small.js'), Buffer.alloc(1024, 0x63))
  const result = runValidator([dir, '--json'])
  assert.equal(result.status, 0, result.stderr || result.stdout)
  assert.equal(result.stderr, '')
  const report = JSON.parse(result.stdout)
  const totalBytes = Buffer.byteLength('<a href="studio/">Studio</a><script src="app.js"></script>')
    + Buffer.byteLength('<a href="../index.html">Home</a>') + 4096 + 2048 + 1024
  assert.equal(report.totalBytes, totalBytes)
  assert.equal(report.jsBytes, 3072)
  assert.equal(report.htmlCount, 2)
  assert.equal(report.brokenCount, 0)
  assert.deepEqual(report.brokenLinks, [])
  assert.deepEqual(report.violations, [])
  assert.equal(report.chunkCount, 5)
  assert.deepEqual(report.chunkSizes.map(chunk => chunk.path), ['site.css', 'app.js', 'small.js', 'index.html', 'studio/index.html'])
  assert.equal(report.chunkSizes[0].bytes, 4096)
  assert.ok(report.budgetUtilization.total > 0)
  assert.ok(report.budgetUtilization.js > 0)
  assert.ok(report.budgetUtilization.jsChunk > 0)
  assert.equal(report.budgetDetails.total.used, totalBytes)
  assert.equal(report.budgetDetails.total.limit, 52 * 1024 * 1024)
  assert.equal(report.security.strictCsp, false)

  writeFileSync(join(dir, 'broken.html'), '<link href="missing.css"><img src="missing.png">')
  const broken = runValidator([dir, '--json'])
  assert.equal(broken.status, 1)
  const brokenReport = JSON.parse(broken.stdout)
  assert.equal(brokenReport.ok, false)
  assert.equal(brokenReport.htmlCount, 3)
  assert.equal(brokenReport.brokenCount, 2)
  assert.deepEqual(brokenReport.brokenLinks.sort(), [
    'broken.html -> missing.css',
    'broken.html -> missing.png',
  ])
  assert.match(broken.stderr, /Broken local references in generated HTML:/)
})

test('native site-validator --top prints the largest emitted chunks with MiB and JS budget percent', t => {
  assert.ok(existsSync(binary))
  const dir = mkdtempSync(join(tmpdir(), 'blood-site-validator-top-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, 'index.html'), '<a href="large.js">x</a>')
  writeFileSync(join(dir, 'large.js'), Buffer.alloc(3 * 1024 * 1024, 0x61))
  writeFileSync(join(dir, 'medium.js'), Buffer.alloc(2 * 1024 * 1024, 0x62))
  writeFileSync(join(dir, 'small.js'), Buffer.alloc(1024 * 1024, 0x63))
  const result = runValidator([dir, '--top', '2'])
  assert.equal(result.status, 0, result.stderr || result.stdout)
  assert.equal(result.stderr, '')
  const top = result.stdout.slice(result.stdout.indexOf('Largest emitted chunks:'))
  assert.match(top, /largest emitted chunks/i)
  assert.match(top, /1\. large\.js\s+3\.00 MiB\s+7\.5% of JS budget/)
  assert.match(top, /2\. medium\.js\s+2\.00 MiB\s+5\.0% of JS budget/)
  assert.ok(top.indexOf('large.js') < top.indexOf('medium.js'))
  assert.doesNotMatch(top, /small\.js/)
  assert.match(top, /37\.5% of JS budget per chunk/)

  const asJson = runValidator([dir, '--top=2', '--json'])
  assert.equal(asJson.status, 0, asJson.stderr || asJson.stdout)
  const report = JSON.parse(asJson.stdout)
  assert.deepEqual(report.topChunks.map(chunk => chunk.path), ['large.js', 'medium.js'])
  assert.deepEqual(report.topChunks.map(chunk => chunk.bytes), [3 * 1024 * 1024, 2 * 1024 * 1024])
})

test('native site-validator --strict-csp audits inline event handlers and external scripts', t => {
  assert.ok(existsSync(binary))
  const cleanDir = mkdtempSync(join(tmpdir(), 'blood-site-validator-csp-clean-'))
  const dirtyDir = mkdtempSync(join(tmpdir(), 'blood-site-validator-csp-dirty-'))
  t.after(() => {
    rmSync(cleanDir, { recursive: true, force: true })
    rmSync(dirtyDir, { recursive: true, force: true })
  })
  writeFileSync(join(cleanDir, 'index.html'), '<script src="app.js"></script><button>Crisp</button>')
  writeFileSync(join(cleanDir, 'app.js'), 'document.body.dataset.ready="1"')
  const clean = runValidator([cleanDir, '--strict-csp'])
  assert.equal(clean.status, 0, clean.stderr || clean.stdout)
  assert.equal(clean.stderr, '')
  assert.match(clean.stdout, /^Static build size summary:/)

  writeFileSync(join(dirtyDir, 'index.html'), [
    '<button onclick="run()">Run</button>',
    '<img src="logo.png" onerror="oops()">',
    '<script src="https://cdn.example.test/app.js"></script>',
    '<script src="local.js"></script>',
  ].join('\n'))
  writeFileSync(join(dirtyDir, 'local.js'), '')
  const dirty = runValidator([dirtyDir, '--strict-csp'])
  assert.equal(dirty.status, 1)
  assert.match(dirty.stderr, /Security audit findings:/)
  assert.match(dirty.stderr, /index\.html: inline event handler onclick/)
  assert.match(dirty.stderr, /index\.html: inline event handler onerror/)
  assert.match(dirty.stderr, /index\.html: external script https:\/\/cdn\.example\.test\/app\.js/)
  assert.doesNotMatch(dirty.stderr, /local\.js/)

  const asJson = runValidator([dirtyDir, '--json', '--strict-csp'])
  assert.equal(asJson.status, 1)
  const report = JSON.parse(asJson.stdout)
  assert.equal(report.ok, false)
  assert.equal(report.security.strictCsp, true)
  assert.equal(report.security.inlineEventHandlers.length, 2)
  assert.deepEqual(report.security.externalScripts, ['index.html: external script https://cdn.example.test/app.js'])
  assert.equal(report.cspViolations.length, 3)
})

test('native site-validator reports HTML, CSS, JS chunk, JS total and total budget violations', t => {
  assert.ok(existsSync(binary))
  const dir = mkdtempSync(join(tmpdir(), 'blood-site-validator-budget-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, 'index.html'), Buffer.alloc(128 * 1024 + 1, 0x61))
  writeFileSync(join(dir, 'site.css'), Buffer.alloc(128 * 1024 + 1, 0x62))
  writeFileSync(join(dir, 'huge.js'), Buffer.alloc(8 * 1024 * 1024 + 1, 0x63))
  for (let i = 0; i < 7; i++) {
    writeFileSync(join(dir, `chunk-${i}.js`), Buffer.alloc(5 * 1024 * 1024 + 100, 0x64))
  }
  writeFileSync(join(dir, 'bundle.zip'), Buffer.alloc(12 * 1024 * 1024, 0x65))
  const result = runValidator([dir])
  assert.equal(result.status, 1)
  assert.match(result.stdout, /Static build size summary:/)
  assert.match(result.stdout, /Size budget violations:/)
  for (const pattern of [
    /index\.html is .* over the .* HTML budget/,
    /site\.css is .* over the .* CSS budget/,
    /huge\.js is .* over the .* per-chunk budget/,
    /JavaScript total is .* over the .* budget/,
    /Static artifact total is .* over the .* budget/,
  ]) {
    assert.match(result.stderr, pattern)
  }
  assert.match(result.stderr, /Static build size budget exceeded:/)
})
