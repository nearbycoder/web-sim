import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeWebComposeCore from '../runtime/wasm/web-compose-core.mjs'
import { devices } from '../runtime/devices.mjs'
import { matchesDevice } from '../runtime/agent.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dir = resolve(root, 'blood/web-compose-core')
const sourceFile = resolve(dir, 'src/lib.blood')
const testSourceFile = resolve(dir, 'src/lib_tests.blood')
const packageFile = resolve(dir, 'package.blood')
const abiFile = resolve(dir, 'abi.json')
const moduleFile = resolve(root, 'runtime/wasm/web-compose-core.mjs')
const core = makeWebComposeCore({})

test('web-compose-core is a zero-unsafe, zero-import Blood Wasm engine', () => {
  for (const file of [sourceFile, testSourceFile, packageFile, abiFile, moduleFile]) {
    assert.ok(existsSync(file), `missing ${file}`)
  }
  const source = readFileSync(sourceFile, 'utf8')
  const tests = readFileSync(testSourceFile, 'utf8')
  const manifest = readFileSync(packageFile, 'utf8')
  const abi = JSON.parse(readFileSync(abiFile, 'utf8'))
  assert.equal(abi.name, 'web-compose-core')
  assert.equal(abi.imports.length, 0)
  assert.deepEqual(abi.ws, null)
  assert.equal(abi.exports.length, 28)
  assert.doesNotMatch(source, /std\.Unsafe|@unsafe|\bextern\b|\blet\s+mut\b|\bstatic\b/)
  assert.doesNotMatch(tests, /std\.Unsafe|@unsafe|\bextern\b|\blet\s+mut\b/)
  assert.doesNotMatch(manifest, /ld_flags/)
  assert.match(manifest, /name:\s*"web-compose-core"/)
  assert.match(tests, /^test /m)

  const generated = readFileSync(moduleFile, 'utf8')
  assert.match(generated, /^\/\/ Generated from blood\/web-compose-core\//)
  assert.match(generated, /bloodModule\('/)
  assert.match(generated, /"imports":\[\]/)
  assert.equal(core.blood, true)
  assert.ok(core.raw && typeof core.raw === 'object')
  const encoded = generated.match(/bloodModule\('([^']+)'/)
  assert.ok(encoded)
  const binary = Buffer.from(encoded[1], 'base64')
  const mod = new WebAssembly.Module(binary)
  assert.equal(WebAssembly.Module.imports(mod).length, 0)
  const exports = new Set(WebAssembly.Module.exports(mod).map(entry => entry.name))
  for (const spec of abi.exports) {
    assert.ok(exports.has(spec.wasm ?? spec.name), `missing wasm export ${spec.name}`)
    assert.equal(typeof core[spec.name], 'function', `missing JS export ${spec.name}`)
  }
  assert.ok(binary.length > 0 && binary.length < 512 * 1024, `unexpected Wasm size ${binary.length}`)
})

test('web-compose-core normalizes compose layout, rounding, capture and inspection helpers', () => {
  const rounded = [1.2344, 1.2345, -1.2345, -0.0005, 0.0005, 393.0004, -393.0004]
  for (const value of rounded) assert.equal(core.milli(value), Math.round(value * 1000) || 0, String(value))
  assert.equal(core.milli(Number.NaN), 0)
  assert.equal(core.milli(Number.POSITIVE_INFINITY), 0)

  const layout = JSON.parse(core.layout_normalize(
    933, 704, 1179, 2556, -1, 0, 24, 0, 24, true, 100, 80,
  ))
  assert.deepEqual(layout, {
    width: 933, height: 704, px: 1179, py: 2556, dpi: 160,
    left: 0, top: 24, right: 0, bottom: 24,
    exact: true, exactTop: 100, exactBottom: 80,
  })
  assert.deepEqual(JSON.parse(core.layout_normalize(
    393, 852, 1179, 2556, 480, 0, 47, 0, 34, false, 99, 88,
  )), {
    width: 393, height: 852, px: 1179, py: 2556, dpi: 480,
    left: 0, top: 47, right: 0, bottom: 34,
    exact: false, exactTop: 0, exactBottom: 0,
  })
  assert.equal(core.layout_normalize(0, 0, 0, 0, -1, 0, 0, 0, 0, false, 0, 0),
    '{"width":0,"height":0,"px":0,"py":0,"dpi":160,"left":0,"top":0,"right":0,"bottom":0,"exact":false,"exactTop":0,"exactBottom":0}')

  assert.equal(core.same_canvas_size(1179, 2556, 1179, 2556), true)
  assert.equal(core.same_canvas_size(1179, 2556, 1179, 2557), false)
  assert.equal(core.same_canvas_size(0, 0, -1, -1), false)
  assert.equal(core.preference_unchanged(true, 'choice', 'choice'), true)
  assert.equal(core.preference_unchanged(false, 'choice', 'choice'), false)
  assert.equal(core.preference_unchanged(true, 'choice', 'other'), false)
  assert.equal(core.preference_unchanged(true, 'titles 🎬', 'titles 🎬'), true)

  assert.equal(core.capture_mode(true, true, true, false), 'cached')
  assert.equal(core.capture_mode(true, true, true, true), 'copy')
  assert.equal(core.capture_mode(true, true, false, true), 'resize')
  assert.equal(core.capture_mode(false, true, true, true), 'missing')
  assert.equal(core.capture_mode(true, false, true, true), 'missing')
  assert.equal(core.clip_bounds_valid(0, 0, 10, 10), true)
  assert.equal(core.clip_bounds_valid(0, 0, 0, 10), false)
  assert.equal(core.clip_bounds_valid(0, 10, 10, 10), false)
  assert.equal(core.layout_inset(24, 480, false, 0), 72)
  assert.equal(core.layout_inset(24, 480, true, 123), 123)

  assert.equal(core.inspect_label('', '  OK  ', 'fallback'), 'OK')
  assert.equal(core.inspect_label('   ', 'placeholder', 'inner'), '')
  assert.equal(core.inspect_label('', '', ' inner '), 'inner')
  assert.equal(core.inspect_kind('', 'OK', '', true, false), 2)
  assert.equal(core.inspect_kind('', 'OK', '', true, true), 3)
  assert.equal(core.inspect_kind('', 'OK', '', false, false), 1)
  assert.equal(core.inspect_kind(' ', '', '', true, false), 0)
})

test('web-compose-core filters queries and matches catalog search and tags', () => {
  assert.equal(core.default_catalog_filter(), 'All')
  assert.equal(core.normalize_catalog_filter('  foldables '), 'Foldables')
  assert.equal(core.normalize_catalog_filter(''), 'All')
  assert.equal(core.normalize_catalog_filter('Custom'), 'Custom')
  assert.equal(core.catalog_filter_valid('iPhone'), true)
  assert.equal(core.catalog_filter_valid('  ipad '), true)
  assert.equal(core.catalog_filter_valid('Custom'), false)
  assert.equal(core.catalog_filter_valid(''), false)
  assert.equal(core.catalog_tabs(1), 'All|iPhone|iPad')
  assert.equal(core.catalog_tabs(2), 'All|Phones|Foldables|Tablets')
  assert.equal(core.catalog_tabs(3), 'All|iPhone|iPad|Android|Foldables')
  assert.equal(core.catalog_heading(1), 'Choose an iOS device')
  assert.equal(core.catalog_heading(2), 'Choose an Android device')
  assert.equal(core.catalog_heading(3), 'Choose a device')
  assert.equal(core.catalog_sections(), 'iPhone|iPad|Foldables|Phones|Tablets')
  assert.equal(core.catalog_title('Foldables'), 'Android Foldables')
  assert.equal(core.catalog_title('Phones'), 'Android Phones')
  assert.equal(core.catalog_title('Tablets'), 'Android Tablets')
  assert.equal(core.catalog_filter_allowed(3, 'All'), true)
  assert.equal(core.catalog_filter_allowed(1, 'iPhone'), true)
  assert.equal(core.catalog_filter_allowed(1, 'Android'), false)
  assert.equal(core.catalog_filter_allowed(1, 'Foldables'), false)
  assert.equal(core.catalog_filter_allowed(2, 'Foldables'), true)
  assert.equal(core.catalog_filter_allowed(2, 'iPad'), false)
  assert.equal(core.catalog_filter_allowed(3, 'Custom'), false)

  assert.equal(core.normalize_search_query('  Galaxy   Z  Fold8  '), 'Galaxy Z Fold8')
  assert.equal(core.normalize_search_query(' \t\n '), '')
  assert.equal(core.catalog_query_valid(''), true)
  assert.equal(core.catalog_query_valid('fold'), true)
  assert.equal(core.catalog_query_valid('a'.repeat(1025)), false)

  const fields = 'Galaxy Z Fold8|galaxy-z-fold8|android|Foldables|Samsung|2448 1848'
  assert.equal(core.device_search_matches('', 'Samsung', fields), true)
  assert.equal(core.device_search_matches('Samsung fold 8', 'Samsung', fields), true)
  assert.equal(core.device_search_matches('SAMSUNG FOLD-8', 'Samsung', fields), true)
  assert.equal(core.device_search_matches('2448 × 1848', 'Samsung', fields), true)
  assert.equal(core.device_search_matches('fold8', 'Samsung', fields), true)
  assert.equal(core.device_search_matches('pixel', 'Samsung', fields), false)
  assert.equal(core.device_search_matches('nokia', 'Google', fields), false)
  assert.equal(core.device_search_matches('x'.repeat(1025), 'Samsung', fields), false)

  for (const query of ['Samsung fold 8', 'Apple iPhone', 'Pixel 7', 'iPad']) {
    for (const device of devices.filter(d => ['galaxy-z-fold8', 'iphone-18-pro', 'pixel-7', 'ipad-pro-13-m5'].includes(d.id))) {
      const deviceFields = [device.name, device.id, device.os, device.family, device.brand, `${device.name} ${device.os}`].join('|')
      assert.equal(
        core.device_search_matches(query, device.brand || '', deviceFields),
        matchesDevice(device, query),
        `${query} on ${device.id}`,
      )
    }
  }

  assert.equal(core.tag_matches('Foldables', 'fold'), true)
  assert.equal(core.tag_matches('Foldables', 'FOLD'), true)
  assert.equal(core.tag_matches('Foldables', ''), true)
  assert.equal(core.tag_matches('Foldables', 'phone'), false)
  assert.equal(core.tags_match('Foldables|Iron', 'fold iron'), true)
  assert.equal(core.tags_match('Galaxy Z Fold|Samsung', 'galaxy fold'), true)
  assert.equal(core.tags_match('alpha|beta', 'gamma'), false)
  assert.equal(core.tags_match('alpha|beta', 'alpha gamma'), false)

  assert.equal(core.search_score('Fold8', 'Fold8'), 1000)
  assert.ok(core.search_score('Fold8', 'Fold8 Ultra') > core.search_score('Fold8', 'Galaxy Z Fold8'))
  assert.ok(core.search_score('Fold8', 'Galaxy Z Fold8') > core.search_score('gx', 'galaxy'))
  assert.ok(core.search_score('gx', 'galaxy') > 0)
  assert.ok(core.search_score('zzz', 'galaxy') < 0)
  assert.equal(core.search_score('', 'galaxy'), 0)
})

test('web-compose-core filters ranks tags and validates catalog entries', () => {
  const entries = [
    { id: 'fold8', title: 'Galaxy Z Fold8', brand: 'Samsung', engine: 'APK', os: 'android',
      family: 'Foldables', foldable: true, tags: ['foldable', 'phone'], fields: ['2448 x 1848'] },
    { id: 'pixel7', title: 'Pixel 7', brand: 'Google', engine: 'Compose', os: 'android',
      family: 'Phones', tags: 'pixel|android' },
    { id: 'iphone', title: 'iPhone 18 Pro', brand: 'Apple', engine: 'Swift', os: 'ios',
      family: 'iPhone', tags: ['ios'] },
    { id: 'ipad', title: 'iPad Pro', brand: 'Apple', engine: 'Swift', os: 'ios',
      family: 'iPad', tags: ['ios', 'tablet'] },
  ]
  const json = JSON.stringify(entries)
  const ids = text => JSON.parse(text).map(item => item.id)

  assert.deepEqual(ids(core.filter_catalog(json, 'Android', '')), ['fold8', 'pixel7'])
  assert.deepEqual(ids(core.filter_catalog(json, 'Foldables', '')), ['fold8'])
  assert.deepEqual(ids(core.filter_catalog(json, 'iPhone', 'apple')), ['iphone'])
  assert.deepEqual(ids(core.filter_catalog(json, 'All', '2448 × 1848')), ['fold8'])
  assert.deepEqual(JSON.parse(core.filter_catalog('not json', 'All', '')), [])
  assert.deepEqual(ids(core.rank_catalog(json, 'iPhone', 'apple')), ['iphone'])
  assert.deepEqual(ids(core.rank_catalog(json, 'All', 'apple')), ['iphone', 'ipad'])
  assert.deepEqual(ids(core.rank_catalog(json, 'All', 'pro')), ['ipad', 'iphone'])
  assert.deepEqual(ids(core.rank_catalog(json, 'All', '')), ['fold8', 'pixel7', 'iphone', 'ipad'])
  assert.deepEqual(ids(core.rank_catalog(json, 'Android', '')), ['fold8', 'pixel7'])

  const fold = JSON.stringify(entries[0])
  assert.equal(core.catalog_entry_matches(fold, 'Foldables', 'galaxy'), true)
  assert.equal(core.catalog_entry_matches(fold, 'iPhone', 'galaxy'), false)
  assert.equal(core.catalog_entry_matches(fold, 'Foldables', 'pixel'), false)
  assert.equal(core.catalog_entry_matches('not json', 'All', ''), false)
  assert.ok(core.catalog_rank(fold, 'Fold8') > 0)
  assert.ok(core.catalog_rank(fold, 'pixel') < 0)
  assert.ok(core.catalog_rank('not json', 'fold') < 0)

  const valid = {
    id: 'sample-app', title: 'Sample App', subtitle: 'Demo', brand: 'Example',
    engine: 'Swift', os: 'ios', family: 'iPhone', tags: ['demo', 'ios'],
    platforms: ['ios', 'web'], fields: ['sample'], foldable: false,
  }
  assert.deepEqual(JSON.parse(core.validate_catalog_entry(JSON.stringify(valid))), { valid: true, errors: [] })
  const invalid = {
    id: 'Bad ID', title: '', engine: 'Nope', tags: [1], platforms: ['linux'], foldable: 'yes',
  }
  assert.deepEqual(JSON.parse(core.validate_catalog_entry(JSON.stringify(invalid))), {
    valid: false,
    errors: ['invalid-id', 'invalid-title', 'invalid-engine', 'invalid-tags', 'invalid-platforms', 'invalid-foldable'],
  })
  assert.deepEqual(JSON.parse(core.validate_catalog_entry('{}')), {
    valid: false, errors: ['missing-id', 'missing-title'],
  })
  assert.deepEqual(JSON.parse(core.validate_catalog_entry('{')), {
    valid: false, errors: ['invalid-entry'],
  })
})

test('web compose and catalog modules wire the Blood core helpers', () => {
  const compose = readFileSync(resolve(root, 'web/compose.ts'), 'utf8')
  const catalog = readFileSync(resolve(root, 'web/catalog.ts'), 'utf8')
  assert.match(compose, /runtime\/wasm\/web-compose-core\.mjs/)
  assert.match(compose, /core\.layout_normalize\(/)
  assert.match(compose, /core\.same_canvas_size\(/)
  assert.match(compose, /core\.milli\(/)
  assert.match(compose, /core\.preference_unchanged\(/)
  assert.doesNotMatch(compose, /const milli\s*=/)
  assert.match(catalog, /runtime\/wasm\/web-compose-core\.mjs/)
  assert.match(catalog, /core\.default_catalog_filter\(/)
  assert.match(catalog, /core\.normalize_search_query\(/)
  assert.match(catalog, /core\.normalize_catalog_filter\(/)
  assert.match(catalog, /core\.catalog_filter_valid\(/)
  assert.match(catalog, /core\.catalog_filter_allowed\(/)
})
