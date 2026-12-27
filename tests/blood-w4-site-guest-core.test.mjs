import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import makeSiteGuestCore from '../runtime/wasm/site-guest-core.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const core = makeSiteGuestCore({})
const abi = JSON.parse(readFileSync(resolve(root, 'blood/site-guest-core/abi.json'), 'utf8'))
const source = readFileSync(resolve(root, 'blood/site-guest-core/src/lib.blood'), 'utf8')
const tests = readFileSync(resolve(root, 'blood/site-guest-core/src/lib_tests.blood'), 'utf8')
const manifest = readFileSync(resolve(root, 'blood/site-guest-core/package.blood'), 'utf8')
const generatedPath = resolve(root, 'runtime/wasm/site-guest-core.mjs')
const generated = readFileSync(generatedPath, 'utf8')

test('site-guest-core is a pure zero-unsafe zero-import Wasm Blood package', () => {
  assert.ok(existsSync(generatedPath))
  assert.match(manifest, /name:\s*"site-guest-core"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  assert.doesNotMatch(source, /std\.Unsafe|\bUnsafe\b|extern\s+service|\bextern\b|\blet\s+mut\b|\bstatic\b/)
  assert.doesNotMatch(tests, /std\.Unsafe|\bextern\b/)
  assert.equal(abi.name, 'site-guest-core')
  assert.equal(abi.imports.length, 0)
  assert.equal(abi.ws, null)
  assert.match(generated, /^\/\/ Generated from blood\/site-guest-core\//)
  assert.match(generated, /bloodModule\('/)
  assert.match(generated, /"imports":\[\]/)
  for (const match of source.matchAll(/@export\("([^"]+)"\)/g)) {
    assert.ok(abi.exports.some(spec => spec.name === match[1]), `ABI missing ${match[1]}`)
  }
  assert.equal(abi.exports.length, [...source.matchAll(/@export\("([^"]+)"\)/g)].length)
  const encoded = generated.match(/bloodModule\('([^']+)'/)
  assert.ok(encoded)
  const binary = Buffer.from(encoded[1], 'base64')
  const module = new WebAssembly.Module(binary)
  assert.equal(WebAssembly.Module.imports(module).length, 0)
  assert.ok(binary.length > 0 && binary.length < 512 * 1024, `unexpected Wasm size ${binary.length}`)
  assert.equal(core.blood, true)
  assert.ok(core.raw && typeof core.raw === 'object')
  for (const spec of abi.exports) assert.equal(typeof core[spec.name], 'function', spec.name)
  assert.match(tests, /^test /m)
})

test('platform routing and guest status helpers match the site player contract', () => {
  assert.equal(core.guest_platform('ios'), 'ios')
  assert.equal(core.guest_platform('android'), 'android')
  assert.equal(core.guest_platform('unknown'), '')
  assert.equal(core.guest_platform_valid('ios'), true)
  assert.equal(core.guest_platform_valid('iOS'), false)
  assert.equal(core.guest_platform_error('ios'), '')
  assert.equal(core.guest_platform_error('unknown'), 'Unknown demo platform.')
  assert.equal(core.guest_device_id('ios'), 'iphone-18-pro')
  assert.equal(core.guest_device_id('android'), 'pixel-10-pro')
  assert.equal(core.guest_device_id('web'), '')
  assert.equal(core.guest_archive('ios'), 'Daylight.ipa')
  assert.equal(core.guest_archive('android'), 'FocusDial.apk')
  assert.equal(core.guest_engine_module('ios'), './guest-ios')
  assert.equal(core.guest_engine_module('android'), './guest-android')
  assert.equal(core.guest_is_ios('ios'), true)
  assert.equal(core.guest_is_ios('android'), false)
  assert.equal(core.guest_route('ios'),
    '{"platform":"ios","device":"iphone-18-pro","archive":"Daylight.ipa","engine":"./guest-ios"}')
  assert.equal(core.guest_route('android'),
    '{"platform":"android","device":"pixel-10-pro","archive":"FocusDial.apk","engine":"./guest-android"}')
  assert.equal(core.guest_route('web'), '')
  assert.equal(core.guest_status_config(false),
    '{"battery":87,"charging":false,"wifi":true,"online":true,"airplane":false,"dark":false}')
  assert.equal(core.guest_status_config(true),
    '{"battery":87,"charging":false,"wifi":true,"online":true,"airplane":false,"dark":true}')
  assert.equal(core.guest_local_program_valid('local.websim.daylight', 'local.websim.daylight'), true)
  assert.equal(core.guest_local_program_valid('other', 'local.websim.daylight'), false)
  assert.equal(core.guest_local_id_error('other', 'local.websim.daylight'), 'Unknown iOS example.')
  assert.equal(core.guest_local_id_error('local.websim.daylight', 'local.websim.daylight'), '')
  assert.equal(core.guest_android_offline_error(false), '')
  assert.equal(core.guest_android_offline_error(true), 'The demo requires an offline APK.')
})

test('archive and URL inspection enforce the fixed demo allowlist and digest errors', () => {
  assert.equal(core.demo_archive_allowed('Daylight.ipa'), true)
  assert.equal(core.demo_archive_allowed('FocusDial.apk'), true)
  assert.equal(core.demo_archive_allowed('Other.ipa'), false)
  assert.equal(core.archive_allowed('FocusDial.apk'), true)
  assert.equal(core.demo_archive_error('Daylight.ipa'), '')
  assert.equal(core.demo_archive_error('Other.ipa'), 'Unknown demo archive.')
  assert.equal(core.demo_archive_platform('Daylight.ipa'), 'ios')
  assert.equal(core.demo_archive_platform('FocusDial.apk'), 'android')
  assert.equal(core.demo_archive_platform('Other.ipa'), '')
  assert.equal(core.demo_url_archive('https://example.test/guest/Daylight.ipa?x=1#hash'), 'Daylight.ipa')
  assert.equal(core.demo_url_archive('./FocusDial.apk'), 'FocusDial.apk')
  assert.equal(core.demo_url_archive('Daylight.ipa'), 'Daylight.ipa')
  assert.equal(core.demo_url_archive('https://example.test/guest/Other.apk'), '')
  assert.equal(core.archive_digest_matches('abc123', 'abc123'), true)
  assert.equal(core.archive_digest_matches('abc123', 'abc124'), false)
  assert.equal(core.archive_load_error(true), '')
  assert.equal(core.archive_load_error(false), 'Could not load the bundled example.')
  assert.equal(core.archive_changed_error(true), '')
  assert.equal(core.archive_changed_error(false), 'The example changed. Reload this page to try again.')
  assert.equal(core.archive_sample_error('Other.ipa', true, true), 'Unknown demo archive.')
  assert.equal(core.archive_sample_error('Daylight.ipa', false, false), 'Could not load the bundled example.')
  assert.equal(core.archive_sample_error('Daylight.ipa', true, false),
    'The example changed. Reload this page to try again.')
  assert.equal(core.archive_sample_error('Daylight.ipa', true, true), '')
  assert.equal(core.archive_request_policy(),
    '{"mode":"same-origin","credentials":"omit","redirect":"error"}')
})

test('offline host, manifest and cache matching helpers preserve static player behavior', () => {
  assert.equal(core.offline_profile_id(), 'example')
  assert.equal(core.offline_profile(), 'example')
  assert.equal(core.offline_error_code(), -1009)
  assert.equal(core.offline_socket_error(), 'The demo is offline.')
  assert.equal(core.offline_file_error(), 'The demo cannot open files.')
  assert.equal(core.offline_webview_error(), 'The demo cannot open web views.')
  assert.equal(core.offline_manifest_matches('example.dial', 'example.dial', false, 0), true)
  assert.equal(core.offline_manifest_ok('example.dial', 'example.dial', false, 0), true)
  assert.equal(core.offline_manifest_matches('example.dial', 'example.dial', true, 0), false)
  assert.equal(core.offline_manifest_matches('example.dial', 'example.dial', false, 1), false)
  assert.equal(core.offline_manifest_matches('other', 'example.dial', false, 0), false)
  assert.equal(core.offline_manifest_error('example.dial', 'example.dial', false, 0), '')
  assert.equal(core.offline_manifest_error('', 'example.dial', false, 0), 'Missing app bundle metadata.')
  assert.equal(core.offline_manifest_error('other', 'example.dial', false, 0),
    'Unexpected offline example bundle.')
  assert.equal(core.offline_manifest_error('example.dial', 'example.dial', true, 0),
    'The demo requires an offline APK.')
  assert.equal(core.offline_manifest_error('example.dial', 'example.dial', false, 2),
    'The offline example cannot request guest permissions.')
  assert.equal(core.offline_cache_key('example', 'example.dial', 'rev1'), 'example|example.dial|rev1')
  assert.equal(core.offline_cache_matches('example|example.dial|rev1', 'example', 'example.dial', 'rev1'), true)
  assert.equal(core.offline_cache_matches('example|example.dial|rev2', 'example', 'example.dial', 'rev1'), false)
  assert.equal(core.offline_cache_manifest(), 'Daylight.ipa\nFocusDial.apk')
  assert.equal(core.offline_cache_entry('Daylight.ipa\nFocusDial.apk', 'FocusDial.apk'), true)
  assert.equal(core.offline_cache_entry('Daylight.ipa\nFocusDial.apk', 'Other.ipa'), false)
  assert.equal(core.offline_cache_entry('Daylight.ipa', ''), false)
  assert.equal(core.offline_cache_add('preferences\ntheme', 'theme'), 'preferences\ntheme')
  assert.equal(core.offline_cache_add('preferences', 'theme'), 'preferences\ntheme')
  assert.equal(core.offline_cache_add('', 'preferences'), 'preferences')
  assert.equal(core.offline_cache_add('preferences', ''), 'preferences')
})

test('theme preferences, preview URLs and resolution match the site bootstrap', () => {
  assert.equal(core.theme_key(), 'web-sim:site:theme')
  assert.equal(core.theme_choice_valid('dark'), true)
  assert.equal(core.theme_choice_valid('light'), true)
  assert.equal(core.theme_choice_valid('system'), false)
  assert.equal(core.theme_mode_valid('system'), true)
  assert.equal(core.theme_mode_valid('Dark'), false)
  assert.equal(core.theme_choice('dark'), 'dark')
  assert.equal(core.theme_choice('system'), '')
  const url = 'https://example.test/?app=android&theme=dark&format=mcp#playground'
  assert.equal(core.theme_preview(url), 'dark')
  assert.equal(core.theme_preview('https://example.test/?theme=li%67ht'), 'light')
  assert.equal(core.theme_preview('https://example.test/?other=dark#theme=light'), '')
  assert.equal(core.theme_preview_present('https://example.test/?theme'), true)
  assert.equal(core.theme_preview_present('https://example.test/?theme=invalid'), true)
  assert.equal(core.theme_preview_present('https://example.test/?x=1#theme=dark'), false)
  assert.equal(core.theme_preview_choice('https://example.test/?theme=dark'), 'dark')
  assert.equal(core.theme_preview_choice('https://example.test/?theme=invalid'), '')
  assert.equal(core.theme_saved_mode('dark'), 'dark')
  assert.equal(core.theme_saved_mode('invalid'), 'system')
  assert.equal(core.theme_saved('light'), 'light')
  assert.equal(core.theme_init_mode('https://example.test/?theme=dark', 'light'), 'dark')
  assert.equal(core.theme_mode('https://example.test/?theme=invalid', 'light'), 'light')
  assert.equal(core.theme_mode('https://example.test/', ''), 'system')
  assert.equal(core.theme_dark('system', true), true)
  assert.equal(core.theme_dark('system', false), false)
  assert.equal(core.theme_dark('dark', false), true)
  assert.equal(core.theme_dark('light', true), false)
  assert.equal(core.theme_resolved('system', true), 'dark')
  assert.equal(core.theme_resolve('system', false), 'light')
  assert.equal(core.theme_tint(true), '#0e0d1b')
  assert.equal(core.theme_tint(false), '#fbfbff')
  assert.equal(core.theme_label(true), 'Switch to light mode')
  assert.equal(core.theme_label(false), 'Switch to dark mode')
  assert.equal(core.theme_toggle('light'), 'dark')
  assert.equal(core.theme_toggle('dark'), 'light')
  assert.equal(core.theme_persists('dark'), true)
  assert.equal(core.theme_persists('system'), false)
  assert.equal(core.theme_storage_mode('system'), '')
  assert.equal(core.theme_storage_mode('dark'), 'dark')
  assert.equal(core.theme_remove_preview(url), 'https://example.test/?app=android&format=mcp#playground')
  assert.equal(core.theme_remove_preview('https://example.test/?theme=dark'), 'https://example.test/')
  assert.equal(core.theme_remove_preview('https://example.test/?theme=dark&theme=light&a=1'),
    'https://example.test/?a=1')
  assert.equal(core.theme_storage_refresh('', 'https://example.test/'), true)
  assert.equal(core.theme_storage_refresh('web-sim:site:theme', 'https://example.test/?theme=invalid'), true)
  assert.equal(core.theme_storage_refresh('other', 'https://example.test/'), false)
  assert.equal(core.theme_storage_refresh('web-sim:site:theme', 'https://example.test/?theme=dark'), false)
})

test('site guest modules, offline host and theme bootstrap are wired to site-guest-core', () => {
  const files = [
    'site/guest.ts',
    'site/guest-ios.ts',
    'site/guest-android.ts',
    'site/guest-archive.ts',
    'site/guest-offline.ts',
  ]
  for (const file of files) {
    const text = readFileSync(resolve(root, file), 'utf8')
    assert.match(text, /runtime\/wasm\/site-guest-core\.mjs/, file)
    assert.match(text, /makeSiteGuestCore/, file)
  }
  const guest = readFileSync(resolve(root, 'site/guest.ts'), 'utf8')
  assert.match(guest, /guest_platform_error/)
  assert.match(guest, /guest_device_id/)
  assert.match(guest, /guest_status_config/)
  assert.doesNotMatch(guest, /battery:\s*87/)
  const archive = readFileSync(resolve(root, 'site/guest-archive.ts'), 'utf8')
  assert.match(archive, /demo_archive_error/)
  assert.match(archive, /archive_digest_matches/)
  assert.doesNotMatch(archive, /file !== 'Daylight/)
  const offline = readFileSync(resolve(root, 'site/guest-offline.ts'), 'utf8')
  assert.match(offline, /offline_profile_id/)
  assert.match(offline, /offline_socket_error/)
  assert.match(offline, /offline_cache_entry/)
  assert.match(offline, /offline_cache_add/)
  assert.doesNotMatch(offline, /'example'/)
  const theme = readFileSync(resolve(root, 'site/theme.js'), 'utf8')
  assert.match(theme, /__webSimSiteGuestCore/)
  assert.match(theme, /theme_init_mode/)
  assert.match(theme, /theme_remove_preview/)
  assert.match(theme, /theme_storage_refresh/)

  // Raw <script> loading keeps the standalone fallback, while an embedder
  // that installs the Wasm module drives the same bootstrap through core.
  const calls = new Set()
  const hooked = new Proxy(core, {
    get(target, key) {
      const value = target[key]
      if (typeof value !== 'function') return value
      return (...args) => { calls.add(String(key)); return value(...args) }
    },
  })
  const listeners = {}
  const listen = (key, fn) => { listeners[key] = fn }
  const rootElement = { dataset: {} }
  const meta = {}
  const system = { matches: true, addEventListener: listen }
  const element = mode => ({
    dataset: { mode },
    setAttribute(key, value) { this[key] = value },
    addEventListener(key, fn) { this[key] = fn },
  })
  const toggle = element()
  const modes = ['system', 'light', 'dark'].map(element)
  const location = new URL('?app=android&theme=dark&format=mcp#playground', 'https://example.invalid/')
  const history = { replaceState(_, __, url) { location.href = url.href } }
  let parsed = false
  const document = {
    documentElement: rootElement,
    addEventListener: listen,
    querySelector(key) {
      if (key === 'meta[name="theme-color"]') return meta
      assert.ok(parsed)
      assert.equal(key, '#theme-toggle')
      return toggle
    },
    querySelectorAll(key) { assert.equal(key, '.themes button'); return modes },
  }
  const storage = new Map()
  const env = {
    URL, location, history, document, window: { addEventListener: listen },
    __webSimSiteGuestCore: hooked,
    matchMedia(query) {
      assert.equal(query, '(prefers-color-scheme: dark)')
      return system
    },
    localStorage: {
      getItem: key => storage.get(key),
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
    },
  }
  runInNewContext(theme, env)
  assert.equal(rootElement.dataset.theme, 'dark')
  assert.equal(meta.content, '#0e0d1b')
  parsed = true
  listeners.DOMContentLoaded()
  assert.equal(modes.find(button => button.dataset.mode === 'dark')['aria-pressed'], 'true')
  toggle.click()
  assert.equal(rootElement.dataset.theme, 'light')
  assert.equal(meta.content, '#fbfbff')
  assert.equal(storage.get('web-sim:site:theme'), 'light')
  assert.equal(location.href, 'https://example.invalid/?app=android&format=mcp#playground')
  for (const name of [
    'theme_key', 'theme_preview_present', 'theme_preview', 'theme_init_mode',
    'theme_resolved', 'theme_tint', 'theme_label', 'theme_storage_mode',
    'theme_remove_preview', 'theme_toggle',
  ]) assert.ok(calls.has(name), `theme bootstrap did not call ${name}`)
})
