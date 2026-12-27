import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { buildSync } from 'esbuild'
import {
  BUILD_LIMITS, buildAppMetadata, buildPaletteCommands, classifyBuildName, filterCommands,
  filterLogEntries, formatBytes, fuzzyScore, inspectBuildFile, makeLogEntry, parseStudioQuery,
  safeAreaInsets, shareableStudioUrl,
} from '../studio/pages/studio-kit.mjs'
import {
  CAPABILITY_FILTERS, PLAYGROUND_DEVICES, capabilityMatches, filterCapabilities, parsePlaygroundQuery,
  playgroundView, resolvePlaygroundDevice, toggleFold,
} from '../site/site-tools.js'
import {
  SITE_BUDGETS, checkSizeBudgets, collectFileSizes, extractLocalReferences, formatSizeReport,
  inspectStaticBuild, renderSite, summarizeFileSizes, verifyLocalReferences,
} from '../scripts/build-site.mjs'

const devices = [
  { id: 'iphone-18-pro', name: 'iPhone 18 Pro', os: 'ios', family: 'iPhone' },
  { id: 'iphone-duo', name: 'iPhone Duo', os: 'ios', family: 'iPhone', inner: {} },
  { id: 'ipad-pro-11-m5', name: 'iPad Pro 11″ (M5)', os: 'ios', family: 'iPad' },
  { id: 'pixel-7', name: 'Pixel 7', os: 'android', family: 'Phones' },
]

test('Wave 8 #71: build preflight validates formats, platform badges and size limits', () => {
  const ipa = inspectBuildFile({ name: 'Daylight.ipa', size: 1024 * 1024 })
  assert.equal(ipa.ok, true)
  assert.equal(ipa.platform, 'ios')
  assert.equal(ipa.platformLabel, 'iOS')
  assert.equal(ipa.format, 'ipa')
  assert.equal(ipa.limit, BUILD_LIMITS.ios)
  assert.equal(ipa.error, null)

  for (const name of ['Daylight.app.zip', 'Daylight-iOS-unsigned.zip']) {
    const result = inspectBuildFile({ name, size: 2048 })
    assert.equal(result.ok, true, name)
    assert.equal(result.platform, 'ios', name)
    assert.equal(result.platformLabel, 'iOS', name)
  }
  const apk = inspectBuildFile({ name: 'FocusDial.APK', size: 4096 })
  assert.equal(apk.ok, true)
  assert.equal(apk.platform, 'android')
  assert.equal(apk.platformLabel, 'Android')
  assert.equal(apk.format, 'apk')
  assert.equal(apk.limit, BUILD_LIMITS.android)

  assert.equal(inspectBuildFile({ name: 'random.zip', size: 100 }).ok, false)
  assert.equal(inspectBuildFile({ name: 'notes.txt', size: 100 }).ok, false)
  assert.equal(inspectBuildFile({ name: 'Empty.ipa', size: 0 }).ok, false)
  assert.match(inspectBuildFile({ name: 'notes.txt', size: 100 }).error, /APK, IPA/)
  assert.match(inspectBuildFile({ name: 'Empty.ipa', size: 0 }).error, /empty/i)

  const iosLimit = inspectBuildFile({ name: 'Max.ipa', size: BUILD_LIMITS.ios })
  assert.equal(iosLimit.ok, true)
  const iosOver = inspectBuildFile({ name: 'Big.ipa', size: BUILD_LIMITS.ios + 1 })
  assert.equal(iosOver.ok, false)
  assert.match(iosOver.error, /128 MiB/)
  assert.match(iosOver.error, /iOS/)

  const androidLimit = inspectBuildFile({ name: 'Max.apk', size: BUILD_LIMITS.android })
  assert.equal(androidLimit.ok, true)
  const androidOver = inspectBuildFile({ name: 'Big.apk', size: BUILD_LIMITS.android + 1 })
  assert.equal(androidOver.ok, false)
  assert.match(androidOver.error, /512 MiB/)

  assert.equal(classifyBuildName('Thing-iOS-unsigned.zip').format, 'ios-unsigned')
  assert.equal(formatBytes(0), '0 B')
  assert.equal(formatBytes(1536), '1.5 KiB')
  assert.equal(formatBytes(3 * 1024 * 1024), '3.0 MiB')
  assert.equal(formatBytes(-1), '—')
})

test('Wave 8 #72: app metadata lists IDs, digest, slices, asset counts and entitlements', () => {
  const ios = buildAppMetadata({
    title: 'Daylight', bundle: 'local.websim.daylight', version: '1.0', build: '42', engine: 'IPA',
    targets: ['ios', 'arm64', 'wasm'], minimum: '16.0', libraries: 2, imports: 31,
    hashes: { ipa: 'archive-digest', resources: 'resource-digest' },
  }, { platform: 'ios', archive: { name: 'Daylight.ipa', size: 3 * 1024 * 1024, sha256: 'archive-digest' } })
  const rows = Object.fromEntries(ios.rows.map(row => [row.key, row.value]))
  assert.equal(rows['Bundle / package ID'], 'local.websim.daylight')
  assert.equal(rows['Version'], '1.0 (42)')
  assert.equal(rows['Platform'], 'iOS · IPA')
  assert.equal(rows['Archive'], 'Daylight.ipa')
  assert.equal(rows['Archive size'], '3.0 MiB')
  assert.equal(rows['SHA-256'], 'archive-digest')
  assert.match(rows['Binary slice / ABI'], /ARM64/)
  assert.match(rows['Binary slice / ABI'], /WebAssembly/)
  assert.match(rows['Extracted assets'], /2 linked libraries/)
  assert.match(rows['Extracted assets'], /31 imports/)
  const iosEntitlements = Object.fromEntries(ios.entitlements.map(row => [row.key, row.value]))
  assert.match(iosEntitlements.Entitlements, /None declared/)
  assert.match(iosEntitlements.Targets, /arm64/)
  assert.equal(iosEntitlements['Minimum iOS'], '16.0')

  const android = buildAppMetadata({
    title: 'Focus Dial', bundle: 'example.dial', version: '1.0', build: '9', engine: 'APK',
    targets: ['android'],
    android: {
      activity: 'example.dial.TimerActivity', permissions: ['android.permission.INTERNET'],
      internet: false, target: 35, dexCount: 3, nativeLibraries: 1, compose: true,
    },
    files: ['classes.dex', 'AndroidManifest.xml'],
  }, { platform: 'android', archive: { name: 'FocusDial.apk', size: 4096, sha256: 'apk-digest' } })
  const androidRows = Object.fromEntries(android.rows.map(row => [row.key, row.value]))
  assert.equal(androidRows['Bundle / package ID'], 'example.dial')
  assert.equal(androidRows['Platform'], 'Android · APK')
  assert.equal(androidRows['SHA-256'], 'apk-digest')
  assert.match(androidRows['Binary slice / ABI'], /DEX ×3/)
  assert.match(androidRows['Extracted assets'], /2 files/)
  assert.match(androidRows['Extracted assets'], /3 DEX/)
  assert.match(androidRows['Extracted assets'], /1 permissions/)
  const androidEntitlements = Object.fromEntries(android.entitlements.map(row => [row.key, row.value]))
  assert.equal(androidEntitlements.Permissions, 'android.permission.INTERNET')
  assert.match(androidEntitlements['Internet access'], /Not declared/)
  assert.equal(androidEntitlements['Target SDK'], 'API 35')
  assert.equal(androidEntitlements['Launch activity'], 'example.dial.TimerActivity')
  assert.match(androidEntitlements['Build traits'], /Compose/)

  const empty = buildAppMetadata({}, {})
  assert.ok(empty.rows.length >= 6)
  assert.ok(empty.entitlements.some(row => row.key === 'Entitlements'))
})

test('Wave 8 #73/#75: Studio toolbar, safe-grid, palette, App Info and console drawer markup exist', async () => {
  const html = await readFile('studio/pages/index.html', 'utf8')
  const css = await readFile('studio/pages/style.css', 'utf8')
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1])
  assert.equal(new Set(ids).size, ids.length, 'Studio ids must be unique')
  for (const id of [
    'quick-controls', 'quick-rotate', 'quick-appearance', 'quick-safe-grid', 'quick-bounds',
    'quick-palette', 'quick-console', 'safe-area-grid', 'share-link', 'info', 'refresh-info',
    'app-meta', 'app-entitlements', 'mini-drawer', 'mini-tabs', 'log-list', 'log-count',
    'mini-clear', 'mini-close', 'palette', 'palette-input', 'palette-list', 'palette-empty',
    'drop-preflight', 'drop-platform', 'drop-file', 'drop-size', 'drop-status',
  ]) {
    assert.ok(ids.includes(id), 'Missing Studio element id=' + id)
  }
  assert.ok(html.includes('data-tab="info"'))
  assert.ok(html.includes('data-log-channel="console"'))
  assert.ok(html.includes('data-log-channel="network"'))
  assert.ok(html.includes('Command palette'))
  for (const cls of [
    '.quick-controls', '.safe-area-grid', '.drop-card', '.drop-preflight', '.mini-drawer',
    '.log-entry', 'dialog.palette', '.palette-item', '.info-list',
  ]) {
    assert.ok(css.includes(cls), 'Missing Studio CSS for ' + cls)
  }
  const bundle = buildSync({
    entryPoints: ['studio/pages/main.ts'], bundle: true, format: 'esm', write: false,
    metafile: true, define: { STUDIO_SAMPLES: '[]' },
    external: ['../../web/ios', '../../web/dex', '../../web/packages'],
  })
  for (const input of Object.keys(bundle.metafile.inputs)) {
    assert.doesNotMatch(input.replaceAll('\\', '/'),
      /(?:^|\/)(?:web\/(?:transport\.mjs|ios-webview\.ts|ios-auth\.ts|file-picker\.ts)|studio\/(?:host|agent|device|server)|runtime\/server\.mjs)/)
  }
  assert.ok(Object.keys(bundle.metafile.inputs).some(input => input.endsWith('studio-kit.mjs')))
})

test('Wave 8 #74: shareable URL query parameters parse safely and round-trip', () => {
  const parsed = parseStudioQuery('?device=duo&theme=dark&orientation=landscape&tab=info&app=daylight&inspector=open', { devices })
  assert.equal(parsed.device, 'iphone-duo')
  assert.equal(parsed.theme, 'dark')
  assert.equal(parsed.orientation, 'landscape')
  assert.equal(parsed.tab, 'info')
  assert.equal(parsed.app, 'daylight')
  assert.equal(parsed.inspector, true)

  assert.equal(parseStudioQuery('?device=iphone', { devices }).device, 'iphone-18-pro')
  assert.equal(parseStudioQuery('?device=ipad', { devices }).device, 'ipad-pro-11-m5')
  assert.equal(parseStudioQuery('?device=pixel', { devices }).device, 'pixel-7')
  const invalid = parseStudioQuery('?device=nope&theme=neon&orientation=diagonal&tab=evil&app=<script>&inspector=maybe', { devices })
  assert.equal(invalid.device, null)
  assert.equal(invalid.theme, null)
  assert.equal(invalid.orientation, null)
  assert.equal(invalid.tab, null)
  assert.equal(invalid.app, null)
  assert.equal(invalid.inspector, null)

  const link = shareableStudioUrl('https://example.com/web-sim/studio/?keep=1&tab=tests#old', {
    device: 'iphone-duo', theme: 'dark', orientation: 'portrait', tab: 'inspect', app: 'daylight', inspector: true,
  })
  const url = new URL(link)
  assert.equal(url.hash, '')
  assert.equal(url.searchParams.get('keep'), '1')
  assert.equal(url.searchParams.get('device'), 'iphone-duo')
  assert.equal(url.searchParams.get('theme'), 'dark')
  assert.equal(url.searchParams.get('orientation'), 'portrait')
  assert.equal(url.searchParams.get('tab'), 'inspect')
  assert.equal(url.searchParams.get('app'), 'daylight')
  assert.equal(url.searchParams.get('inspector'), 'open')
  const roundTrip = parseStudioQuery(url.search, { devices })
  assert.equal(roundTrip.device, 'iphone-duo')
  assert.equal(roundTrip.tab, 'inspect')
  assert.equal(roundTrip.app, 'daylight')

  const cleared = new URL(shareableStudioUrl(link, { device: 'iphone-18-pro', theme: 'light', orientation: 'landscape', tab: 'tests' }))
  assert.equal(cleared.searchParams.get('app'), null)
  assert.equal(cleared.searchParams.get('inspector'), null)
})

test('Wave 8 #75: command palette builds fuzzy-searchable actions and device presets', () => {
  const commands = buildPaletteCommands({
    devices, currentDeviceId: 'iphone-18-pro', rotated: false, appearance: 'light',
    layoutBounds: false, safeGrid: false, consoleOpen: false, hasApp: true,
    samples: [{ key: 'daylight', label: 'Daylight', file: 'Daylight.ipa' }],
  })
  const actions = new Set(commands.map(command => command.action))
  for (const action of [
    'rotate', 'appearance:light', 'appearance:dark', 'appearance:system',
    'safe-grid', 'layout-bounds', 'panel:info', 'panel:inspect', 'console',
    'snapshot:export', 'snapshot:import', 'data:clear', 'share',
    'device:iphone-duo', 'app:daylight',
  ]) {
    assert.ok(actions.has(action), 'Missing palette action ' + action)
  }
  const noApp = buildPaletteCommands({ devices, hasApp: false })
  assert.equal(noApp.some(command => command.requiresApp), false)
  assert.ok(fuzzyScore('clear', 'Clear app data') > 0)
  assert.ok(fuzzyScore('clr', 'Clear app data') > 0)
  assert.ok(fuzzyScore('zzz', 'Clear app data') < 0)
  const found = filterCommands(commands, 'duo')
  assert.ok(found.some(command => command.action === 'device:iphone-duo'))
  const clear = filterCommands(commands, 'clear')
  assert.equal(clear[0].action, 'data:clear')
  const deviceFiltered = filterCommands(commands, 'ipad')
  assert.ok(deviceFiltered.some(command => command.action === 'device:ipad-pro-11-m5'))
})

test('Wave 8 #73/#76: safe-area insets and console/network log helpers behave safely', () => {
  const insets = safeAreaInsets({ width: 400, height: 800, top: 48, bottom: 34, left: 0, right: 0, gestureTop: 0, gestureBottom: 12 })
  assert.equal(insets.top, 48)
  assert.equal(insets.percentages.top, 6)
  assert.equal(insets.percentages.bottom, 4.25)
  assert.equal(insets.percentages.left, 0)
  const empty = safeAreaInsets()
  assert.equal(empty.percentages.top, 0)

  const network = makeLogEntry('network', { method: 'get', url: 'https://example.test/a', status: 200 }, 1000)
  assert.equal(network.channel, 'network')
  assert.equal(network.title, 'GET 200')
  assert.match(network.detail, /https:\/\/example.test\/a/)
  const open = makeLogEntry('openURL', { url: 'https://example.test', handled: false })
  assert.equal(open.channel, 'network')
  assert.match(open.detail, /blocked/)
  const error = makeLogEntry('console', { level: 'error', message: 'Boom' })
  assert.equal(error.channel, 'console')
  assert.equal(error.title, 'error')
  assert.equal(error.detail, 'Boom')
  const long = makeLogEntry('log', 'x'.repeat(400))
  assert.ok(long.detail.length <= 240)
  const entries = [network, open, error]
  assert.equal(filterLogEntries(entries, 'all').length, 3)
  assert.equal(filterLogEntries(entries, 'network').length, 2)
  assert.equal(filterLogEntries(entries, 'console').length, 1)
})

test('Wave 8 #77: marketing playground switches between iPhone, Duo, iPad and Android Pixel', async () => {
  assert.deepEqual(Object.keys(PLAYGROUND_DEVICES), ['iphone', 'duo', 'ipad', 'pixel'])
  assert.equal(resolvePlaygroundDevice('fold'), 'duo')
  assert.equal(resolvePlaygroundDevice('tablet'), 'ipad')
  assert.equal(resolvePlaygroundDevice('android'), 'pixel')
  assert.equal(resolvePlaygroundDevice('unknown'), 'iphone')

  const duo = playgroundView('duo', { folded: false, rotated: false })
  assert.equal(duo.frameClass, 'live-device phone duo')
  assert.equal(duo.posterSrc, './art/duo.webp')
  assert.equal(duo.showFold, true)
  assert.equal(duo.foldButtonLabel, 'Fold')
  assert.equal(duo.engineLabel, 'iOS · ARM64')
  const folded = playgroundView('duo', { folded: true })
  assert.match(folded.frameClass, /is-folded/)
  assert.equal(folded.foldButtonLabel, 'Unfold')
  assert.match(folded.engineLabel, /Folded/)
  assert.equal(toggleFold(false), true)
  assert.equal(toggleFold(true), false)
  const pixel = playgroundView('pixel')
  assert.match(pixel.frameClass, /\bdial\b/)
  assert.equal(pixel.sample, 'android')
  assert.equal(pixel.showFold, false)
  const ipad = playgroundView('ipad')
  assert.match(ipad.frameClass, /\bipad\b/)
  assert.equal(ipad.posterSrc, './art/ipad.webp')

  const query = parsePlaygroundQuery('?device=duo&fold=folded&app=android&format=mcp&profile=iphone')
  assert.deepEqual(query, { device: 'duo', folded: true, profile: 'iphone', format: 'mcp', app: 'ios' })
  assert.equal(parsePlaygroundQuery('?app=android').device, 'pixel')

  const html = await readFile('site/index.html', 'utf8')
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1])
  assert.equal(new Set(ids).size, ids.length, 'Site ids must be unique')
  for (const key of ['iphone', 'duo', 'ipad', 'pixel']) {
    assert.ok(html.includes('data-playground-device="' + key + '"'), 'Missing device switcher ' + key)
  }
  assert.ok(html.includes('id="demo-fold"'))
  assert.ok(html.includes('role="group" aria-label="Preview device"'))
})

test('Wave 8 #78: capability matrix filters by platform, category and free-text search', async () => {
  const items = [
    { name: 'SwiftUI & UIKit', category: 'framework', ios: true, android: false, tags: ['swift', 'ios'], summary: 'Daylight', coverage: 'Supported' },
    { name: 'Jetpack Compose', category: 'framework', ios: false, android: true, tags: ['kotlin', 'android'], summary: 'Focus Dial' },
    { name: 'SQLite', category: 'framework', ios: true, android: true, tags: ['database'], summary: 'storage' },
    { name: 'Daylight', category: 'real-app', ios: true, android: false, tags: ['weather'], summary: 'iPhone' },
    { name: 'Tally', category: 'real-app', ios: true, android: true, tags: ['counter'], summary: 'Both' },
  ]
  assert.equal(filterCapabilities(items, { filter: 'all' }).length, 5)
  assert.equal(filterCapabilities(items, { filter: 'ios' }).length, 4)
  assert.equal(filterCapabilities(items, { filter: 'android' }).length, 3)
  assert.equal(filterCapabilities(items, { filter: 'frameworks' }).length, 3)
  assert.equal(filterCapabilities(items, { filter: 'apps' }).length, 2)
  assert.equal(filterCapabilities(items, { filter: 'parity' }).length, 2)
  assert.deepEqual(filterCapabilities(items, { query: 'sqlite' }).map(item => item.name), ['SQLite'])
  assert.deepEqual(filterCapabilities(items, { query: 'daylight' }).map(item => item.name), ['SwiftUI & UIKit', 'Daylight'])
  assert.deepEqual(filterCapabilities(items, { query: 'tally', filter: 'apps' }).map(item => item.name), ['Tally'])
  assert.equal(capabilityMatches(items[0], { filter: 'unknown-filter' }), true)
  assert.equal(capabilityMatches(items[0], { filter: 'android' }), false)
  assert.deepEqual(CAPABILITY_FILTERS, ['all', 'ios', 'android', 'frameworks', 'apps', 'parity'])

  const html = await readFile('site/index.html', 'utf8')
  assert.ok(html.includes('id="capabilities"'))
  assert.ok(html.includes('id="capability-search"'))
  assert.ok(html.includes('id="capability-matrix"'))
  assert.ok(html.includes('data-cap-filter="frameworks"'))
  const rows = [...html.matchAll(/<tr data-capability/g)]
  assert.equal(rows.length, 14)
  assert.ok(html.includes('class="real-badge"'))
  assert.ok(html.includes('data-ios="true"'))
  assert.ok(html.includes('data-android="true"'))

  const site = await renderSite()
  assert.doesNotMatch(site, /\{\{|\b(?:src|href)="\//)
  assert.ok(site.includes('id="capability-search"'))
  assert.ok(site.includes('site-tools.js') === false)
})

test('Wave 8 #79: site accessibility landmarks, focus outlines and reduced-motion rules', async () => {
  const html = await readFile('site/index.html', 'utf8')
  assert.ok(html.includes('<a class="skip" href="#main">'))
  assert.ok(html.includes('<main id="main" tabindex="-1">'))
  assert.ok(html.includes('aria-label="Main"'))
  assert.ok(html.includes('aria-label="Site theme"'))
  assert.ok(html.includes('aria-labelledby="capabilities-title"'))
  assert.ok(html.includes('aria-live="polite"'))
  assert.ok(html.includes('role="region" aria-label="Capability matrix table"'))
  assert.ok(html.includes('class="visually-hidden"'))

  const base = await readFile('site/base.css', 'utf8')
  const small = await readFile('site/small.css', 'utf8')
  const sections = await readFile('site/sections.css', 'utf8')
  assert.match(base, /:focus-visible/)
  assert.match(base, /outline: 3px solid var\(--focus\)/)
  assert.match(base, /@media \(prefers-reduced-motion: reduce\)/)
  assert.match(base, /transition: none !important/)
  assert.match(small, /@media \(prefers-reduced-motion:reduce\)/)
  assert.match(small, /transition: none !important/)
  assert.match(small, /animation: none !important/)
  assert.ok(sections.includes('.capability-matrix'))
  assert.ok(sections.includes('.play-devices'))
})

test('Wave 8 #80: static build link integrity verifies relative HTML references', async t => {
  assert.deepEqual(
    extractLocalReferences('<a href="#top">x</a><a href="?app=android">y</a><link href="https://x.test/a.css"><img src="art/a.webp?v=1"><a href="studio/">s</a><script src="web-sim.js"></script><a href="mailto:x@y.z">m</a>'),
    ['art/a.webp', 'studio/', 'web-sim.js'],
  )
  const dir = await mkdtemp(join(tmpdir(), 'web-sim-wave8-links-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, 'assets'), { recursive: true })
  await mkdir(join(dir, 'studio'), { recursive: true })
  await writeFile(join(dir, 'assets', 'app.css'), 'body{}')
  await writeFile(join(dir, 'studio', 'index.html'), '<link rel="stylesheet" href="../assets/app.css"><a href="../">home</a>')
  await writeFile(join(dir, 'index.html'), '<a href="studio/">Studio</a><link rel="stylesheet" href="assets/app.css?v=1"><a href="#main">skip</a><a href="missing.txt">missing</a>')
  const result = await verifyLocalReferences(dir, { throwOnMissing: false })
  assert.equal(result.missing.length, 1)
  assert.equal(result.missing[0].ref, 'missing.txt')
  assert.equal(result.checked.length, 4)
  await assert.rejects(() => verifyLocalReferences(dir), /Broken local references/)
})

test('Wave 8 #80: size budgets summarize chunks and report violations', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'web-sim-wave8-size-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, 'sub'), { recursive: true })
  await writeFile(join(dir, 'index.html'), '<h1>ok</h1>')
  await writeFile(join(dir, 'web-sim.css'), 'a'.repeat(100))
  await writeFile(join(dir, 'web-sim.js'), 'b'.repeat(200))
  await writeFile(join(dir, 'sub', 'chunk.js'), 'c'.repeat(300))
  const files = await collectFileSizes(dir)
  assert.equal(files.length, 4)
  assert.equal(files[0].path, 'sub/chunk.js')
  const summary = summarizeFileSizes(files, { ...SITE_BUDGETS, html: 10, css: 10, jsChunk: 250, jsTotal: 400, total: 500 })
  assert.equal(summary.categories.html, Buffer.byteLength('<h1>ok</h1>'))
  assert.equal(summary.categories.js, 500)
  assert.ok(summary.violations.some(line => line.includes('HTML budget')))
  assert.ok(summary.violations.some(line => line.includes('CSS budget')))
  assert.ok(summary.violations.some(line => line.includes('per-chunk budget')))
  assert.ok(summary.violations.some(line => line.includes('JavaScript total')))
  assert.ok(summary.violations.some(line => line.includes('Static artifact total')))
  assert.match(formatSizeReport(summary), /sub\/chunk\.js/)
  assert.match(formatSizeReport(summary), /Total/)

  const ok = summarizeFileSizes(files, SITE_BUDGETS)
  assert.deepEqual(ok.violations, [])
  const report = await inspectStaticBuild(dir)
  assert.match(report.report, /Static build size summary/)
  assert.ok(report.links.checked.length >= 0)
  assert.equal(checkSizeBudgets(files, SITE_BUDGETS).jsTotal, 500)
})
