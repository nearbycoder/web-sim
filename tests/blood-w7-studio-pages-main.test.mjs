import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import test from 'node:test'
import makeStudioPagesMain from '../runtime/wasm/studio-pages-main.mjs'
import { shareableStudioUrl } from '../studio/pages/studio-kit.mjs'

const root = resolve(import.meta.dirname, '..')
const pkg = resolve(root, 'blood/studio-pages-main')
const generatedPath = resolve(root, 'runtime/wasm/studio-pages-main.mjs')
const abi = JSON.parse(readFileSync(resolve(pkg, 'abi.json'), 'utf8'))
const manifest = readFileSync(resolve(pkg, 'package.blood'), 'utf8')
const source = readFileSync(resolve(pkg, 'src/lib.blood'), 'utf8')
const nativeTests = readFileSync(resolve(pkg, 'src/lib_tests.blood'), 'utf8')
const generated = readFileSync(generatedPath, 'utf8')
const mainSource = readFileSync(resolve(root, 'studio/pages/main.ts'), 'utf8')
const domSource = readFileSync(resolve(root, 'studio/pages/dom.ts'), 'utf8')
const core = makeStudioPagesMain({})

const MOD = { ctrl: 1, meta: 2, alt: 4, shift: 8, composing: 16, prevented: 32 }
const CTX = {
  palette: 1, dialog: 2, guide: 4, mini: 8, controls: 16, drawer: 32,
  expanded: 64, live: 128, paused: 256, runDisabled: 512, runHidden: 1024,
  foldHidden: 2048, targetBlocked: 4096,
}

function mask(table, values) {
  let bits = 0
  for (const [name, bit] of Object.entries(table)) if (values[name]) bits |= bit
  return bits
}

function referenceShortcut(key, m, c) {
  const mod = m.ctrl || m.meta
  const lower = key.toLowerCase()
  const route = (action, preventDefault) => ({ action, preventDefault })
  if (mod && !m.alt && !m.shift && lower === 'k') {
    if (c.palette) return route('close-palette', true)
    if (c.dialog || c.guide) return route('none', true)
    return route('open-palette', true)
  }
  if (c.dialog || c.palette) return route('none', false)
  if (c.guide) {
    if (key === '?' && !m.ctrl && !m.meta && !m.alt) return route('close-guide', true)
    return route('none', false)
  }
  if (key === 'Escape') {
    if (c.mini) return route('close-mini', false)
    if (c.controls) return route('close-controls', false)
    if (c.drawer) return route('close-drawer', false)
    if (c.expanded) return route('collapse-expanded', false)
    return route('none', false)
  }
  if (mod && !m.alt && m.shift && lower === 'k') {
    if (c.live && !c.paused) return route('toggle-soft-keyboard', true)
    return route('none', true)
  }
  if (mod && !m.alt && key === 'Enter' && !m.prevented) {
    if (!c.runDisabled && !c.runHidden) return route('run-tests', true)
    return route('none', false)
  }
  if (mod || m.alt || m.composing) return route('none', false)
  if (c.targetBlocked) return route('none', false)
  if (key === '?') return route('show-guide', true)
  if (lower === 'o') return route('rotate', true)
  if (lower === 'u') return c.foldHidden ? route('fold-unavailable', true) : route('fold', true)
  if (lower === 'i') return route('toggle-controls', true)
  if (lower === 'b') return c.live ? route('toggle-layout-bounds', true) : route('none', true)
  if (lower === 'k') return c.live && !c.paused ? route('toggle-soft-keyboard', true) : route('none', true)
  return route('none', false)
}

test('studio-pages-main is a pure zero-unsafe zero-import Wasm Blood package', () => {
  for (const file of ['package.blood', 'abi.json', 'src/lib.blood', 'src/lib_tests.blood']) {
    assert.ok(existsSync(resolve(pkg, file)), file)
  }
  assert.match(manifest, /name:\s*"studio-pages-main"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  for (const text of [source, nativeTests]) {
    assert.doesNotMatch(text, /std\.Unsafe|@unsafe|\bextern\b|\blet\s+mut\b|needs\s*\{/, 'unsafe construct')
  }
  assert.equal(abi.name, 'studio-pages-main')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.equal(abi.ws, null)
  assert.deepEqual(abi.imports, [])
  const sourceExports = [...source.matchAll(/@export\("([^"]+)"\)/g)].map(match => match[1])
  assert.equal(abi.exports.length, sourceExports.length)
  assert.ok(abi.exports.length >= 45)
  const declared = new Set(abi.exports.map(spec => spec.name))
  for (const name of sourceExports) assert.ok(declared.has(name), name)

  assert.match(generated, /^\/\/ Generated from blood\/studio-pages-main\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /bloodModule\('/)
  assert.match(generated, /"imports":\[\]/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)
  assert.ok(encoded)
  const binary = Buffer.from(encoded[1], 'base64')
  assert.ok(binary.length > 0 && binary.length < 512 * 1024, `unexpected Wasm size ${binary.length}`)
  const module = new WebAssembly.Module(binary)
  assert.equal(WebAssembly.Module.imports(module).length, 0)
  const wasmExports = new Set(WebAssembly.Module.exports(module).map(item => item.name))
  for (const spec of abi.exports) assert.ok(wasmExports.has(spec.wasm ?? spec.name), spec.name)
  assert.equal(core.blood, true)
  for (const spec of abi.exports) assert.equal(typeof core[spec.name], 'function', spec.name)
  assert.ok((nativeTests.match(/^test /gm) ?? []).length >= 6)

  assert.match(mainSource, /from '\.\.\/\.\.\/runtime\/wasm\/studio-pages-main\.mjs'/)
  for (const method of [
    'route_shortcut', 'route_palette_action', 'drawer_geometry', 'clamp_palette_index',
    'step_palette_index', 'format_toast', 'format_failure', 'activity_state',
    'format_event_count', 'format_display_size', 'format_location_coordinates',
    'format_biometric', 'format_restored_fields', 'sync_url_state', 'tab_panels',
    'boot_tab', 'boot_drawer', 'effective_theme', 'toggle_appearance',
    'closest_font_scale_index', 'has_active_overrides',
  ]) {
    assert.ok(mainSource.includes('pages.' + method + '('), 'main.ts uses ' + method)
  }
  assert.match(domSource, /from '\.\.\/\.\.\/runtime\/wasm\/studio-pages-main\.mjs'/)
  assert.ok(domSource.includes('default_error_message()'))
})

test('shortcut routing matches the original Studio Pages keydown handler', () => {
  const combos = []
  for (const key of ['k', 'K', '?', 'o', 'O', 'u', 'i', 'b', 'k', 'Escape', 'Enter', 'x']) {
    for (const mod of [
      {}, { ctrl: true }, { meta: true }, { alt: true }, { shift: true },
      { ctrl: true, shift: true }, { meta: true, shift: true },
      { ctrl: true, alt: true }, { ctrl: true, meta: true },
    ]) {
      for (const ctx of [
        {}, { palette: true }, { dialog: true }, { guide: true },
        { mini: true }, { controls: true }, { drawer: true }, { expanded: true },
        { live: true }, { live: true, paused: true },
        { runDisabled: true }, { runHidden: true }, { prevented: true },
        { foldHidden: true }, { targetBlocked: true },
        { guide: true, mini: true, live: true },
        { dialog: true, palette: true, targetBlocked: true },
        { palette: true, live: true, paused: true },
      ]) combos.push([key, mod, ctx])
    }
  }
  // Deterministic pseudo-random flag coverage.
  let seed = 12345
  const next = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff)
  const modNames = Object.keys(MOD)
  const ctxNames = Object.keys(CTX)
  const keys = ['k', 'K', '?', 'o', 'u', 'i', 'b', 'Escape', 'Enter', 'x']
  for (let i = 0; i < 300; i++) {
    const mod = {}
    for (const name of modNames) if ((next() & 7) === 0) mod[name] = true
    const ctx = {}
    for (const name of ctxNames) if ((next() & 3) === 0) ctx[name] = true
    combos.push([keys[next() % keys.length], mod, ctx])
  }
  for (const [key, m, c] of combos) {
    const modBits = mask(MOD, m)
    const ctxBits = mask(CTX, c)
    const expected = referenceShortcut(key, m, c)
    const got = JSON.parse(core.route_shortcut(key, modBits, ctxBits))
    assert.deepEqual(got, expected, `route ${key} ${JSON.stringify(m)} ${JSON.stringify(c)}`)
    assert.equal(core.shortcut_action(key, modBits, ctxBits), expected.action)
    assert.equal(core.shortcut_prevent_default(key, modBits, ctxBits), expected.preventDefault)
  }
})

test('palette action and mobile drawer routes classify every command', () => {
  const cases = [
    ['rotate', 'rotate', ''],
    ['safe-grid', 'safe-grid', ''],
    ['layout-bounds', 'layout-bounds', ''],
    ['panel:info', 'panel', 'info'],
    ['panel:inspect', 'panel', 'inspect'],
    ['panel:data', 'panel', 'data'],
    ['console', 'console', ''],
    ['snapshot:export', 'snapshot-export', ''],
    ['snapshot:import', 'snapshot-import', ''],
    ['data:clear', 'data-clear', ''],
    ['share', 'share', ''],
    ['appearance:light', 'appearance', 'light'],
    ['appearance:dark', 'appearance', 'dark'],
    ['appearance:system', 'appearance', 'system'],
    ['app:daylight', 'app', 'daylight'],
    ['device:iphone-18-pro', 'device', 'iphone-18-pro'],
    ['bogus:value', 'unknown', 'bogus:value'],
    ['', 'unknown', ''],
  ]
  for (const [action, kind, value] of cases) {
    assert.deepEqual(JSON.parse(core.route_palette_action(action)), { kind, value }, action)
  }
  assert.equal(core.mobile_drawer_target('apps'), 'apps')
  assert.equal(core.mobile_drawer_target('tests'), 'tools')
  assert.equal(core.mobile_drawer_target('preview'), '')
  assert.equal(core.mobile_drawer_target(''), '')
})

test('inspector and drawer geometry clamps to the Studio CSS limits', () => {
  const clampPanel = (viewport, preferred, fraction) =>
    viewport > 0 && preferred > 0 && fraction > 0 ? Math.min(viewport * fraction, preferred) : 0
  for (const viewport of [-10, 0, 240, 320, 360, 375, 414, 800, 1200, 1920, NaN]) {
    for (const drawer of ['apps', 'tools', 'preview', '']) {
      const expected = drawer === 'apps' ? clampPanel(viewport, 295, 0.89)
        : drawer === 'tools' ? clampPanel(viewport, 360, 0.92) : 0
      assert.equal(core.clamp_drawer_width(viewport, drawer), expected, `${viewport} ${drawer}`)
    }
    assert.equal(core.clamp_inspector_width(viewport), clampPanel(viewport, 360, 0.92))
  }
  for (const height of [-10, 0, 400, 500, 600, 800, 1200]) {
    assert.equal(core.clamp_mini_drawer_height(height, false), clampPanel(height, 290, 0.42))
    assert.equal(core.clamp_mini_drawer_height(height, true), clampPanel(height, 270, 0.46))
  }
  const apps = JSON.parse(core.drawer_geometry(1200, 'apps'))
  assert.deepEqual(apps, {
    drawer: 'apps', open: true, apps: true, tools: false, panel: 'library', scrim: true,
    scrimHidden: false, previewInert: true, libraryInert: false, toolsInert: true,
    focus: 'close-library', pressed: 'apps', width: 295,
  })
  const tools = JSON.parse(core.drawer_geometry(360, 'tools'))
  assert.equal(tools.drawer, 'tools')
  assert.equal(tools.panel, 'tools')
  assert.equal(tools.focus, 'close-tools')
  assert.equal(tools.pressed, 'tests')
  assert.equal(tools.toolsInert, false)
  assert.equal(tools.libraryInert, true)
  assert.equal(tools.width, 331.2)
  const closed = JSON.parse(core.drawer_geometry(1200, ''))
  assert.equal(closed.open, false)
  assert.equal(closed.scrimHidden, true)
  assert.equal(closed.previewInert, false)
  assert.equal(closed.focus, '')
  assert.equal(closed.pressed, 'preview')
  assert.equal(closed.width, 0)
  assert.deepEqual(JSON.parse(core.inspector_geometry(800, 600)), {
    viewportWidth: 800, viewportHeight: 600, appsWidth: 295, inspectorWidth: 360,
    miniHeight: 252, compactMiniHeight: 270,
  })

  for (const [index, length] of [[0, 3], [1, 3], [2, 3], [5, 3], [-4, 3], [3, 0], [0, 1]]) {
    assert.equal(core.clamp_palette_index(index, length), Math.max(0, Math.min(index, length - 1)))
  }
  for (const delta of [1, -1, 2, -2, 5]) {
    for (const length of [0, 1, 3, 80]) {
      for (const index of [-1, 0, 1, length - 1, length]) {
        const current = Math.max(0, Math.min(index, length - 1))
        const expected = length <= 0 ? 0 : ((current + delta) % length + length) % length
        assert.equal(core.step_palette_index(index, length, delta), expected, `${index} ${length} ${delta}`)
      }
    }
  }
})

test('status, toast, error and location formatting match Studio copy', () => {
  assert.equal(core.toast_limit(), 320)
  assert.equal(core.failure_limit(), 1024)
  assert.equal(core.default_error_message(), 'This action could not be completed.')
  assert.equal(core.format_error_message('Boom', true), 'Boom')
  assert.equal(core.format_error_message('ignored', false), 'This action could not be completed.')
  for (const text of ['', 'Hello', 'x'.repeat(319), 'x'.repeat(320), 'x'.repeat(400), '✓'.repeat(400)]) {
    const expected = text.slice(0, 320)
    assert.equal(core.format_toast(text), expected)
    assert.equal(core.format_toast_limit(text, 4), text.slice(0, 4))
  }
  for (const text of ['', 'boom', 'y'.repeat(1100)]) {
    assert.equal(core.format_failure(text), text.slice(0, 1024))
  }
  for (const [live, failed, paused] of [
    [false, false, false], [true, true, false], [true, false, true], [true, false, false],
  ]) {
    const flags = (live ? 1 : 0) | (failed ? 2 : 0) | (paused ? 4 : 0)
    const expected = failed ? 'error' : !live ? 'starting' : paused ? 'paused' : 'live'
    assert.equal(core.activity_state(flags), expected)
  }
  for (const count of [0, 1, 2, 23, 150]) {
    assert.equal(core.format_event_count(count), count + ' event' + (count === 1 ? '' : 's'))
  }
  assert.equal(core.format_display_size(393, 852, true), '393 × 852')
  assert.equal(core.format_display_size(393, 852, false), '')
  assert.equal(core.format_opening('Daylight'), 'Opening Daylight…')
  assert.equal(core.format_location_name('Tokyo'), 'Location set to Tokyo')
  for (const [lat, lon] of [
    [37.7749, -122.4194], [48.8566, 2.3522], [-33.8688, 151.2093],
    [0, 0], [90, -180], [12.3, -4.5],
  ]) {
    assert.equal(
      core.format_location_coordinates(lat, lon),
      'Location set to ' + lat.toFixed(4) + ', ' + lon.toFixed(4),
    )
  }
  assert.equal(core.format_biometric('faceId', true), 'Face ID matched')
  assert.equal(core.format_biometric('touchId', false), 'Touch ID failed')
  assert.equal(core.format_route_notice('off', 'Walk SF'), 'GPX route stopped')
  assert.equal(core.format_route_notice('walk-sf', 'Walk SF'), 'GPX route: Walk SF')
  assert.equal(core.format_route_notice('walk-sf', ''), 'GPX route: walk-sf')
  assert.equal(core.format_device_switch('Pixel 7'), 'Switched to Pixel 7')
  assert.equal(core.format_restored_fields(1, 'Tally'), 'Restored 1 storage field for Tally')
  assert.equal(core.format_restored_fields(3, 'Tally'), 'Restored 3 storage fields for Tally')
  assert.equal(core.format_snapshot_export('Tally'), 'Exported state snapshot for Tally')
  assert.equal(core.format_snapshot_import_failed('bad json'), 'Snapshot import failed: bad json')
  assert.equal(core.format_imported_snapshot(1), 'Imported state snapshot (1 fields)')
})

test('URL state sync matches shareableStudioUrl and parses URL parameters', () => {
  const hrefs = [
    'https://example.com/web-sim/studio/?keep=1&tab=tests#old',
    'https://example.com/web-sim/studio/',
    'http://x.test/?app=a&device=b',
    'https://example.com/studio?device=old&device=dup&theme=dark&x=1#frag',
    'https://example.com/studio?inspector=open&z=2',
  ]
  const states = [
    { device: 'iphone-duo', theme: 'dark', orientation: 'portrait', tab: 'inspect', app: 'daylight', inspector: true },
    {},
    { device: 'iphone-18-pro', theme: 'light', orientation: 'landscape', tab: 'tests' },
    { device: '', theme: '', app: '', inspector: false },
    { device: 'pixel-7', orientation: 'landscape', tab: 'data', app: 'focus' },
  ]
  for (const href of hrefs) {
    for (const state of states) {
      const expected = shareableStudioUrl(href, state)
      const got = core.sync_url_state(
        href, state.device ?? '', state.theme ?? '', state.orientation ?? '',
        state.tab ?? '', state.app ?? '', !!state.inspector,
      )
      assert.equal(got, expected, `${href} ${JSON.stringify(state)}`)
      assert.equal(
        core.shareable_state_url(
          href, state.device ?? '', state.theme ?? '', state.orientation ?? '',
          state.tab ?? '', state.app ?? '', !!state.inspector,
        ),
        expected,
      )
    }
  }
  assert.equal(core.url_param('https://example.com/?a=1&device=iphone+duo%2Dx&b=2', 'device'), 'iphone duo-x')
  assert.equal(core.url_param('?app=daylight', 'app'), 'daylight')
  assert.equal(core.url_param('?x=1', 'missing'), '')
  assert.deepEqual(
    JSON.parse(core.url_state('https://x.test/?device=Duo&theme=dark&orientation=landscape&tab=info&app=daylight&inspector=open')),
    { app: 'daylight', device: 'duo', theme: 'dark', orientation: 'landscape', tab: 'info', inspector: true },
  )
  assert.deepEqual(
    JSON.parse(core.url_state('https://x.test/?app=%3Cscript%3E&inspector=maybe')),
    { app: null, device: null, theme: null, orientation: null, tab: null, inspector: null },
  )
  assert.equal(JSON.parse(core.url_state('https://x.test/?inspector=0')).inspector, false)
})

test('tab, theme, appearance and control helpers match Pages state', () => {
  for (const [input, expected] of [
    ['tests', 'tests'], ['inspect', 'inspect'], ['DATA', 'data'], [' info ', 'info'],
    ['bogus', 'tests'], ['', 'tests'],
  ]) {
    assert.equal(core.normalize_tab(input), expected, input)
    assert.equal(core.valid_tab(input), ['tests', 'inspect', 'data', 'info'].includes(input.trim().toLowerCase()))
  }
  const panels = {
    tests: ['tests', true, true, false, false, false, false, true],
    inspect: ['inspect', false, true, true, false, false, true, true],
    data: ['data', false, false, false, true, false, false, false],
    info: ['info', false, false, false, false, true, false, false],
  }
  for (const [tab, [name, tests, elements, inspect, data, info, filter, scan]] of Object.entries(panels)) {
    assert.deepEqual(JSON.parse(core.tab_panels(tab)), {
      name, tests, elements, inspect, data, info, filter, scan, view: tab,
    })
  }
  assert.equal(core.boot_tab(true, 'data'), 'inspect')
  assert.equal(core.boot_tab(false, 'data'), 'data')
  assert.equal(core.boot_tab(false, 'bogus'), 'tests')
  assert.equal(core.boot_drawer(1), 'tools')
  assert.equal(core.boot_drawer(3), '')
  assert.equal(core.boot_drawer(0), '')

  for (const [input, normalized, systemDark, effective] of [
    ['light', 'light', false, 'light'],
    ['dark', 'dark', false, 'dark'],
    ['system', 'system', true, 'dark'],
    ['system', 'system', false, 'light'],
    [' Dark ', 'dark', true, 'dark'],
    ['neon', '', true, ''],
  ]) {
    assert.equal(core.normalize_theme(input), normalized, input)
    assert.equal(core.effective_theme(input, systemDark), effective, input)
    assert.equal(core.resolve_boot_theme(input, systemDark), effective, input)
  }
  assert.equal(core.normalize_appearance('SYSTEM'), 'system')
  assert.equal(core.normalize_appearance('bogus'), 'light')
  assert.equal(core.toggle_appearance(true), 'light')
  assert.equal(core.toggle_appearance(false), 'dark')
  assert.equal(core.appearance_effective('system', true), 'dark')
  assert.equal(core.appearance_effective('system', false), 'light')
  assert.equal(core.appearance_pressed('dark', 'dark'), true)
  assert.equal(core.appearance_pressed('dark', 'light'), false)
  assert.equal(core.hour_mode(-1), 'auto')
  assert.equal(core.hour_mode(0), '12')
  assert.equal(core.hour_mode(1), '24')

  const overrideFlags = (c) => (c.layout ? 1 : 0) | (c.soft ? 2 : 0) | (c.motion ? 4 : 0) | (c.auto ? 8 : 0)
  for (const c of [
    { auto: true, fontScale: 1, locale: 'en-US', appearance: 'light', route: 'off' },
    { auto: true, layout: true, fontScale: 1, locale: 'en-US', appearance: 'light', route: 'off' },
    { auto: true, soft: true, fontScale: 1, locale: 'en-US', appearance: 'light', route: 'off' },
    { auto: true, motion: true, fontScale: 1, locale: 'en-US', appearance: 'light', route: 'off' },
    { auto: true, fontScale: 1.02, locale: 'ja-JP', appearance: 'light', route: 'off' },
    { auto: true, fontScale: 0.98, locale: 'en-US', appearance: 'light', route: 'off' },
    { auto: true, fontScale: 1, locale: 'ja-JP', appearance: 'light', route: 'off' },
    { auto: false, fontScale: 1, locale: 'en-US', appearance: 'light', route: 'off' },
    { auto: true, fontScale: 1, locale: 'en-US', appearance: 'system', route: 'off' },
    { auto: true, fontScale: 1, locale: 'en-US', appearance: 'light', route: 'walk-sf' },
  ]) {
    const expected = !!(c.layout || c.soft || c.motion || Math.abs(c.fontScale - 1) > 0.01 ||
      c.locale !== 'en-US' || !c.auto || c.appearance === 'system' || c.route !== 'off')
    assert.equal(
      core.has_active_overrides(overrideFlags(c), c.fontScale, c.locale, c.appearance, c.route),
      expected,
      JSON.stringify(c),
    )
  }

  const referenceClosest = (scale, scales) => {
    if (!scales.length) return 0
    let best = scales.length > 1 ? 1 : 0
    for (let i = 0; i < scales.length; i++) {
      if (Math.abs(scales[i] - scale) < Math.abs(scales[best] - scale)) best = i
    }
    return best
  }
  for (const text of ['0.85|1|1.2|1.5', '1', '', '0.85,1,1.2,1.5']) {
    const scales = text.split(/[|,]/).map(Number).filter(value => Number.isFinite(value))
    for (const scale of [0.5, 0.85, 0.925, 1, 1.1, 1.35, 1.55, 2.5, NaN]) {
      assert.equal(core.closest_font_scale_index(scale, text), referenceClosest(scale, scales), `${scale} ${text}`)
    }
  }
})
