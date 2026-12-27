// Wave 7 pure-Blood studio-pages-packages engine and hosted Studio wiring tests.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { createContext, runInContext } from 'node:vm'
import makeStudioPagesPackages from '../runtime/wasm/studio-pages-packages.mjs'
import { library } from '../runtime/library.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const pkg = resolve(root, 'blood/studio-pages-packages')
const core = makeStudioPagesPackages({})
const source = readFileSync(resolve(pkg, 'src/lib.blood'), 'utf8')
const nativeTests = readFileSync(resolve(pkg, 'src/lib_tests.blood'), 'utf8')
const manifest = readFileSync(resolve(pkg, 'package.blood'), 'utf8')
const lint = JSON.parse(readFileSync(resolve(pkg, 'blood-lint.json'), 'utf8'))
const abi = JSON.parse(readFileSync(resolve(pkg, 'abi.json'), 'utf8'))
const generatedPath = resolve(root, 'runtime/wasm/studio-pages-packages.mjs')
const generated = readFileSync(generatedPath, 'utf8')
const packagesSource = readFileSync(resolve(root, 'studio/pages/packages.ts'), 'utf8')
const offlineSource = readFileSync(resolve(root, 'studio/pages/offline.ts'), 'utf8')

const ROW = '\x1e'
const FIELD = '\x1f'
const T0 = 'Daylight.ipa'
const T1 = 'FocusDial.apk'
const T2 = 'Tally.app.zip'

function catalogRows(samples) {
  return samples.map(sample => [
    sample.key, sample.file, sample.label, sample.sha256, sample.icon, sample.color, sample.test,
  ].join(FIELD)).join(ROW)
}

async function bundleTs(entry, stubs, define = {}, globals = {}) {
  const plugin = {
    name: 'studio-pages-stubs',
    setup(build) {
      build.onResolve({ filter: /.*/ }, args => {
        if (Object.hasOwn(stubs, args.path)) return { path: args.path, namespace: 'stub' }
        return undefined
      })
      build.onLoad({ filter: /.*/, namespace: 'stub' }, args => ({
        contents: stubs[args.path], loader: 'js',
      }))
    },
  }
  const { outputFiles } = await build({
    entryPoints: [entry],
    absWorkingDir: root,
    bundle: true,
    format: 'iife',
    globalName: 'studioPagesModule',
    write: false,
    logLevel: 'silent',
    define,
    plugins: [plugin],
  })
  const context = createContext({
    console,
    AbortController,
    File,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    WebAssembly,
    URL,
    Promise,
    queueMicrotask,
    ...globals,
  })
  return runInContext(outputFiles[0].text + ';studioPagesModule', context)
}

test('studio-pages-packages is a pure zero-unsafe zero-import Blood Wasm engine', t => {
  for (const file of ['package.blood', 'abi.json', 'blood-lint.json', 'src/lib.blood', 'src/lib_tests.blood']) {
    assert.ok(existsSync(resolve(pkg, file)), `missing ${file}`)
  }
  assert.match(manifest, /name:\s*"studio-pages-packages"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  const combined = source + '\n' + nativeTests
  assert.doesNotMatch(combined, /std\.Unsafe|\bUnsafe\b|@unsafe/)
  assert.doesNotMatch(combined, /\bextern\b|\blet\s+mut\b|\bstatic\b|needs\s*\{|\bHost\./)
  assert.deepEqual(lint.allow, ['bool_param_flag'])

  assert.equal(abi.name, 'studio-pages-packages')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.equal(abi.ws, null)
  assert.deepEqual(abi.imports, [])
  assert.ok(abi.scratchBytes >= 262144)
  assert.ok(abi.outBytes >= 262144)
  const exported = [...source.matchAll(/@export\("([^"]+)"\)/g)].map(match => match[1])
  assert.equal(new Set(exported).size, exported.length)
  assert.equal(abi.exports.length, exported.length)
  assert.ok(abi.exports.length >= 35)
  for (const name of exported) assert.ok(abi.exports.some(spec => spec.name === name), `ABI missing ${name}`)
  for (const spec of abi.exports) assert.ok(exported.includes(spec.name), `unused ABI export ${spec.name}`)
  const nativeCount = (nativeTests.match(/^test "/gm) ?? []).length
  assert.ok(nativeCount >= 5, `expected at least 5 native tests, got ${nativeCount}`)

  assert.match(generated, /^\/\/ Generated from blood\/studio-pages-packages\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /bloodModule\('/)
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"opt":"[sz]"/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)[1]
  const binary = Buffer.from(encoded, 'base64')
  assert.ok(binary.length > 0 && binary.length < 512 * 1024, `unexpected Wasm size ${binary.length}`)
  const module = new WebAssembly.Module(binary)
  assert.deepEqual(WebAssembly.Module.imports(module), [])
  const wasmExports = new Set(WebAssembly.Module.exports(module).filter(item => item.kind === 'function').map(item => item.name))
  for (const spec of abi.exports) assert.ok(wasmExports.has(spec.wasm ?? spec.name), spec.name)
  assert.equal(core.blood, true)
  assert.ok(core.raw && typeof core.raw === 'object')
  for (const spec of abi.exports) assert.equal(typeof core[spec.name], 'function', spec.name)
  t.diagnostic(`studio-pages-packages.wasm ${binary.length} bytes, ${abi.exports.length} exports, ${nativeCount} native tests`)
})

test('hosted catalog filtering lookup and errors match Studio examples', () => {
  const samples = [
    { key: 'daylight', file: T0, label: 'Daylight', sha256: 'hash-a', icon: 'CloudSun', color: 'sky', test: 'tap "Switch"\nexpect "20°"' },
    { key: 'focus', file: T1, label: 'Focus Dial', sha256: 'hash-b', icon: 'Timer', color: 'lime', test: 'tap "Start"' },
    { key: 'tally', file: T2, label: 'Tally', sha256: 'hash-c', icon: 'Plus', color: 'violet', test: 'tap "Add"' },
  ]
  const rows = catalogRows(samples)
  assert.equal(core.catalog_count(rows), 3)
  assert.equal(core.catalog_count(''), 0)
  assert.equal(core.catalog_count(ROW + ROW), 0)

  assert.equal(core.catalog_filter(rows, 'daylight'),
    rows.split(ROW)[0])
  assert.equal(core.catalog_filter(rows, '  FOCUS   dial '), rows.split(ROW)[1])
  assert.equal(core.catalog_filter(rows, 'tally app'), rows.split(ROW)[2])
  assert.equal(core.catalog_filter(rows, 'missing'), '')
  assert.equal(core.catalog_filter(rows, ''), rows)
  assert.equal(core.catalog_filter(rows, ' \n\t '), rows)
  assert.equal(core.catalog_filter(rows.split(ROW).join(ROW + ROW), 'daylight'), rows.split(ROW)[0])

  assert.equal(core.catalog_key_known(rows, 'daylight'), true)
  assert.equal(core.catalog_key_known(rows, 'Daylight'), false)
  assert.equal(core.catalog_key_known(rows, 'missing'), false)
  assert.equal(core.catalog_file_known(rows, T1), true)
  assert.equal(core.catalog_file_known(rows, T0), true)
  assert.equal(core.catalog_file_known(rows, 'Other.ipa'), false)
  assert.equal(core.catalog_file_for(rows, 'focus'), T1)
  assert.equal(core.catalog_file_for(rows, 'missing'), '')

  assert.equal(core.catalog_error(false), 'Unknown example.')
  assert.equal(core.catalog_error(true), '')
  assert.equal(core.catalog_changed_error(false), 'The example version changed. Refresh Studio.')
  assert.equal(core.catalog_changed_error(true), '')
})

test('request URL launch path and archive identity resolution are pure and exact', () => {
  assert.equal(core.site_request_policy(),
    '{"mode":"same-origin","credentials":"omit","redirect":"error","referrerPolicy":"no-referrer"}')
  assert.equal(core.roots_request_path(), './roots.json')
  assert.equal(core.example_request_path(T0), '../examples/' + T0)
  assert.equal(core.example_request_path(T2), '../examples/' + T2)
  for (const file of ['', '../Daylight.ipa', 'sub/File.apk', 'notes.txt', '.ipa', 'a b.apk', '%2e.apk', 'File.ipa?x=1']) {
    assert.equal(core.example_request_path(file), '', file)
  }
  assert.equal(core.site_load_error(false), 'Could not load the example package. Reload the page and try again.')
  assert.equal(core.site_load_error(true), '')

  assert.equal(core.launch_path('abc123'), 'pages/abc123')
  assert.equal(core.launch_path(''), '')
  assert.equal(core.launch_path('../x'), '')
  assert.equal(core.launch_path('a b'), '')
  assert.equal(core.launch_path('a%2fb'), '')

  for (const engine of ['APK', 'IPA']) assert.equal(core.build_engine_error(engine), '', engine)
  assert.equal(core.build_engine_error('Swift'), 'Choose an Android APK or an iOS device build.')
  assert.equal(core.build_platform('APK'), 'android')
  assert.equal(core.build_platform('IPA'), 'ios')
  assert.equal(core.build_platform(''), '')
  assert.equal(core.build_format('APK'), 'apk')
  assert.equal(core.build_format('IPA'), 'ipa')
  assert.equal(core.build_format(''), '')

  assert.equal(core.archive_identity('APK', 'apk-hash', 'ipa-hash', 'zip-hash'), 'apk-hash')
  assert.equal(core.archive_identity('IPA', 'apk-hash', 'ipa-hash', 'zip-hash'), 'ipa-hash')
  assert.equal(core.archive_identity('IPA', 'apk-hash', '', 'zip-hash'), 'zip-hash')
  assert.equal(core.archive_identity('IPA', 'apk-hash', '', ''), '')
  assert.equal(core.archive_identity('Swift', 'a', 'b', 'c'), '')
  assert.equal(core.archive_identity_error('hash'), '')
  assert.equal(core.archive_identity_error(''), 'The archive could not be verified.')
  assert.equal(core.archive_sha256(true, 'rev-1', 'sample-sha'), 'rev-1')
  assert.equal(core.archive_sha256(false, 'rev-1', 'sample-sha'), 'sample-sha')
  assert.equal(core.archive_sha256(true, '', 'sample-sha'), '')

  assert.equal(core.launch_matches(true, 'app', 'app'), true)
  assert.equal(core.launch_matches(false, 'app', 'app'), false)
  assert.equal(core.launch_matches(true, 'app', 'other'), false)
  assert.equal(core.launch_error(true, 'app', 'app'), '')
  assert.equal(core.launch_error(false, 'app', 'app'), 'This launch has been replaced.')
  assert.equal(core.launch_error(true, 'app', 'other'), 'This launch has been replaced.')
})

test('package extension and size checks mirror runtime/library archive rules', () => {
  for (const name of [
    'Daylight.ipa', 'FocusDial.APK', 'Tally.app.zip', 'Demo-iOS-unsigned.zip',
    'notes.txt', '.ipa', 'app.zip', 'NoExtension', 'dir/File.apk',
  ]) {
    assert.equal(core.package_kind(name), library.package_kind(name), name)
  }
  assert.equal(core.package_extension('FocusDial.APK'), 'apk')
  assert.equal(core.package_extension('Tally.app.zip'), 'app.zip')
  assert.equal(core.package_extension('Demo-iOS-unsigned.ZIP'), 'ios-unsigned.zip')
  assert.equal(core.package_extension('notes.txt'), '')
  assert.equal(core.file_extension('C:\\fakepath\\Report.PDF'), 'pdf')
  assert.equal(core.file_extension('dir/file.tar.gz'), 'gz')
  assert.equal(core.file_extension('.hidden'), '')
  assert.equal(core.file_extension('trailing.'), '')
  assert.equal(core.file_extension('dir/file/'), '')
  assert.equal(core.package_supported('Demo.app.zip'), true)
  assert.equal(core.package_supported('Demo.txt'), false)

  assert.equal(core.package_limit('APK'), 512 * 1024 * 1024)
  assert.equal(core.package_limit('x.apk'), 512 * 1024 * 1024)
  assert.equal(core.package_limit('IPA'), 128 * 1024 * 1024)
  assert.equal(core.package_limit('x.app.zip'), 128 * 1024 * 1024)
  assert.equal(core.package_limit('notes.txt'), 0)

  assert.equal(core.package_size_ok('APK', 512 * 1024 * 1024), true)
  assert.equal(core.package_size_ok('APK', 512 * 1024 * 1024 + 1), false)
  assert.equal(core.package_size_ok('x.apk', 0), true)
  assert.equal(core.package_size_ok('IPA', 128 * 1024 * 1024), true)
  assert.equal(core.package_size_ok('IPA', 128 * 1024 * 1024 + 1), false)
  assert.equal(core.package_size_ok('x.app.zip', 1024), true)
  assert.equal(core.package_size_ok('notes.txt', 10), false)
  assert.equal(core.package_size_ok('APK', Number.NaN), false)
  assert.equal(core.package_size_ok('APK', -1), false)

  const sizes = [0, 1024, 128 * 1024 * 1024, 128 * 1024 * 1024 + 1, 512 * 1024 * 1024, 512 * 1024 * 1024 + 1]
  for (const name of ['Daylight.ipa', 'Tally.app.zip', 'Demo-iOS-unsigned.zip', 'FocusDial.apk', 'notes.txt']) {
    const kind = library.package_kind(name)
    for (const size of sizes) {
      assert.equal(core.package_error(name, size), library.archive_error(kind, size), `${name} ${size}`)
      assert.equal(core.package_size_error(name, size), library.archive_error(kind, size), `${name} ${size}`)
    }
  }
})

test('offline error, cache and readiness helpers preserve hosted Studio policy', () => {
  assert.equal(core.offline_profile_id(), 'studio-pages')
  assert.equal(core.offline_error_code(), -1009)
  assert.equal(core.offline_socket_error(), 'The Studio guest is offline.')
  assert.equal(core.offline_webview_error(), 'Embedded web views require the desktop simulator.')
  assert.equal(core.offline_local_program_error(), 'Choose the app file again.')

  assert.equal(core.offline_cache_key('dev.app', 'rev1', 'sha1'), 'studio-pages|dev.app|rev1|sha1')
  assert.equal(core.offline_cache_key('', '', ''), 'studio-pages|||')
  const manifest = 'studio-pages|dev.one|r1|s1\nstudio-pages|dev.two|r2|s2'
  assert.equal(core.offline_cache_entry(manifest, 'studio-pages|dev.one|r1|s1'), true)
  assert.equal(core.offline_cache_entry(manifest, 'studio-pages|dev.two|r2|s2'), true)
  assert.equal(core.offline_cache_entry(manifest, 'studio-pages|dev.three|r3|s3'), false)
  assert.equal(core.offline_cache_entry(manifest, ''), false)
  assert.equal(core.offline_cache_entry('', 'studio-pages|dev.one|r1|s1'), false)

  assert.equal(core.offline_cache_add('', 'studio-pages|dev.one|r1|s1'), 'studio-pages|dev.one|r1|s1')
  assert.equal(core.offline_cache_add('studio-pages|dev.one|r1|s1', 'studio-pages|dev.one|r1|s1'),
    'studio-pages|dev.one|r1|s1')
  assert.equal(core.offline_cache_add('studio-pages|dev.one|r1|s1', 'studio-pages|dev.two|r2|s2'),
    manifest)
  assert.equal(core.offline_cache_add(manifest, ''), manifest)

  assert.equal(core.offline_cache_ready(manifest, 'dev.one', 'r1', 's1'), true)
  assert.equal(core.offline_cache_ready(manifest, 'dev.one', 'r1', 's2'), false)
  assert.equal(core.offline_cache_record('', 'dev.app', 'rev1', 'sha1'), 'studio-pages|dev.app|rev1|sha1')
  assert.equal(core.offline_cache_record(manifest, 'dev.three', 'r3', 's3'),
    manifest + '\nstudio-pages|dev.three|r3|s3')

  assert.equal(core.offline_readiness(false, false, false), 'cache-missing')
  assert.equal(core.offline_readiness(true, true, false), 'engine-unsupported')
  assert.equal(core.offline_readiness(true, false, true), 'cache-unverified')
  assert.equal(core.offline_readiness(true, true, true), 'ready')
})

test('studio pages packages and offline modules wire the generated Wasm engine', async () => {
  const importPath = /import makeStudioPagesPackages from '\.\.\/\.\.\/runtime\/wasm\/studio-pages-packages\.mjs'/
  assert.match(packagesSource, importPath)
  assert.match(offlineSource, importPath)
  assert.match(packagesSource, /makeStudioPagesPackages\(\{\}\)/)
  assert.match(offlineSource, /makeStudioPagesPackages\(\{\}\)/)

  for (const call of [
    'catalog_filter', 'catalog_key_known', 'catalog_file_known', 'catalog_file_for',
    'catalog_error', 'catalog_changed_error', 'site_request_policy', 'example_request_path',
    'roots_request_path', 'site_load_error', 'launch_path', 'build_engine_error',
    'build_platform', 'build_format', 'archive_identity', 'archive_identity_error',
    'archive_sha256', 'launch_error', 'package_error',
  ]) {
    if (call === 'catalog_file_for') continue
    assert.ok(packagesSource.includes('core.' + call + '('), `packages.ts should call core.${call}`)
  }
  assert.ok(packagesSource.includes('core.catalog_filter('))
  assert.doesNotMatch(packagesSource, /Could not load the example package|Unknown example\.|This launch has been replaced\.|Choose an Android APK or an iOS device build\.|The archive could not be verified\.|The example version changed\. Refresh Studio\./)

  for (const call of [
    'offline_profile_id', 'offline_cache_key', 'offline_cache_ready', 'offline_cache_record',
    'offline_readiness', 'offline_error_code', 'offline_socket_error', 'offline_webview_error',
    'offline_local_program_error',
  ]) {
    assert.ok(offlineSource.includes('core.' + call + '('), `offline.ts should call core.${call}`)
  }
  assert.doesNotMatch(offlineSource, /The Studio guest is offline\.|Embedded web views require the desktop simulator\.|Choose the app file again\.|-1009/)

  const samples = [
    { key: 'daylight', file: T0, label: 'Daylight', sha256: 'hash-a', icon: 'CloudSun', color: 'sky', test: 'tap "A"' },
    { key: 'focus', file: T1, label: 'Focus Dial', sha256: 'hash-b', icon: 'Timer', color: 'lime', test: 'tap "B"' },
    { key: 'tally', file: T2, label: 'Tally', sha256: 'hash-c', icon: 'Plus', color: 'violet', test: 'tap "C"' },
  ]
  const pages = await bundleTs('studio/pages/packages.ts', {
    '../../web/packages': 'export async function unpackFile(){ throw new Error("unexpected unpack") }; export async function unpackDex(){ return {} }',
    '../../runtime/digest.mjs': 'export async function digest(){ return "digest" }',
    '../ui/simulator': 'export class Simulator { async launch(){ throw new Error("unexpected launch") } }',
  }, { STUDIO_SAMPLES: JSON.stringify(samples) })
  assert.deepEqual(Array.from(pages.examples, sample => sample.key), ['daylight', 'focus', 'tally'])
  assert.deepEqual(Array.from(pages.filterExamples('FOCUS'), sample => sample.key), ['focus'])
  assert.deepEqual(Array.from(pages.filterExamples('tally app'), sample => sample.key), ['tally'])
  assert.deepEqual(Array.from(pages.filterExamples(''), sample => sample.key), ['daylight', 'focus', 'tally'])
  assert.deepEqual(Array.from(pages.filterExamples('missing')), [])

  const signal = new AbortController().signal
  const sim = new pages.BrowserSimulator()
  await assert.rejects(() => sim.run({
    key: 'unknown', file: 'Other.ipa', label: 'Other', sha256: 'x', icon: 'X', color: 'sky', test: '',
  }, signal), /Unknown example\./)
  await assert.rejects(() => sim.run(new File(['notes'], 'notes.txt'), signal),
    /Select an Android \.apk or an unencrypted iOS device build/)

  const offline = await bundleTs('studio/pages/offline.ts', {}, {}, {
    document: {
      createElement(tag) {
        return { tagName: tag.toUpperCase(), open: false, showModal() { this.open = true }, close() { this.open = false } }
      },
    },
  })
  assert.equal(offline.profileId(), 'studio-pages')
  assert.equal(offline.offlineCacheKey('dev.app', 'rev1', 'sha1'), 'studio-pages|dev.app|rev1|sha1')
  assert.equal(offline.offlineCacheReady('studio-pages|dev.app|rev1|sha1', 'dev.app', 'rev1', 'sha1'), true)
  assert.equal(offline.offlineCacheRecord('', 'dev.app', 'rev1', 'sha1'), 'studio-pages|dev.app|rev1|sha1')
  assert.equal(offline.offlineReadiness(true, true, true), 'ready')
  assert.equal(offline.offlineReadiness(false, false, false), 'cache-missing')

  const transport = offline.createTransport()
  assert.equal((await transport()).error, -1009)
  assert.throws(() => transport.webSocket(), error => error.code === -1009 && error.message === 'The Studio guest is offline.')
  assert.equal(transport.close(), undefined)
  assert.equal((await transport()).error, -1009)

  const auth = await new Promise(resolve => {
    const result = offline.webRequest('App', { id: 1 }, () => resolve('replied'))
    assert.equal(result, undefined)
  })
  assert.equal(auth, 'replied')
  const dialog = await new Promise(resolve => {
    let element
    const result = offline.filePrompt('App', { id: 1 }, files => resolve({ element, files }))
    element = result
  })
  assert.equal(dialog.element.tagName, 'DIALOG')
  assert.equal(dialog.files.length, 0)
  assert.throws(() => new offline.IOSWebViewHost(), /Embedded web views require the desktop simulator\./)
  await assert.rejects(() => offline.localProgram(), /Choose the app file again\./)
})
