import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeReleaseOptions from '../runtime/wasm/release-options.mjs'
import { dataRoot, options } from '../scripts/release/options.mjs'
import { hostTarget, selectTargets, targets } from '../scripts/release/targets.mjs'
import { shell, callback, workers, headlessFlags, chromeFlags, useHeadlessVulkan } from '../scripts/browser-options.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const core = makeReleaseOptions({})
const pkg = resolve(root, 'blood/release-options')
const abi = JSON.parse(readFileSync(resolve(pkg, 'abi.json'), 'utf8'))
const manifest = readFileSync(resolve(pkg, 'package.blood'), 'utf8')
const source = readFileSync(resolve(pkg, 'src/lib.blood'), 'utf8')
const nativeTests = readFileSync(resolve(pkg, 'src/lib_tests.blood'), 'utf8')
const generated = readFileSync(resolve(root, 'runtime/wasm/release-options.mjs'), 'utf8')

test('release-options is a pure zero-unsafe zero-import --opt s Blood Wasm package', () => {
  assert.ok(existsSync(resolve(pkg, 'src/lib.blood')))
  assert.ok(existsSync(resolve(pkg, 'src/lib_tests.blood')))
  assert.ok(existsSync(resolve(pkg, 'blood-lint.json')))
  assert.match(manifest, /name:\s*"release-options"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  assert.doesNotMatch(source + '\n' + nativeTests, /std\.Unsafe|\bUnsafe\b/)
  assert.doesNotMatch(source + '\n' + nativeTests, /\bextern\b/)
  assert.doesNotMatch(source + '\n' + nativeTests, /\bstatic\b/)
  assert.doesNotMatch(source + '\n' + nativeTests, /\blet\s+mut\b/)
  assert.doesNotMatch(source + '\n' + nativeTests, /needs\s*\{/)

  assert.equal(abi.name, 'release-options')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.equal(abi.ws, null)
  assert.deepEqual(abi.imports, [])
  assert.ok(abi.exports.length >= 28)
  assert.ok((nativeTests.match(/^test "/gm) ?? []).length >= 6)

  assert.match(generated, /^\/\/ Generated from blood\/release-options\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"opt":"[sz]"/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)
  assert.ok(encoded, 'generated module should embed base64 Wasm')
  const binary = Buffer.from(encoded[1], 'base64')
  const module = new WebAssembly.Module(binary)
  assert.equal(WebAssembly.Module.imports(module).length, 0)
  assert.ok(binary.length > 0 && binary.length < 128 * 1024)
  assert.equal(core.blood, true)
  assert.equal(core.raw.memory instanceof WebAssembly.Memory, true)
  for (const spec of abi.exports) {
    assert.equal(typeof core[spec.name], 'function', `missing export ${spec.name}`)
  }
})

test('CLI option parsing, archive payload detection and port validation match the scripts', () => {
  for (const file of ['My App.IPA', 'Notes.apk', 'App.app.zip', 'Player-iOS-unsigned.zip',
    'player-ios-UNSIGNED.ZIP']) {
    assert.equal(core.archive_name(file), true, file)
  }
  for (const file of ['notes.txt', 'app.zip', '.ipa.bak', '']) {
    assert.equal(core.archive_name(file), false, file)
  }
  assert.equal(core.option_kind('--port', false), 1)
  assert.equal(core.option_kind('--port=5147', true), 2)
  assert.equal(core.option_kind('--no-open', false), 3)
  assert.equal(core.option_kind('--no-open', true), 0)
  assert.equal(core.option_kind('--serve', true), 4)
  assert.equal(core.option_kind('--serve', false), 0)
  assert.equal(core.launch_mode(''), 'serve')
  assert.equal(core.launch_mode('serve'), 'serve')
  assert.equal(core.launch_mode('mcp'), 'mcp')
  assert.equal(core.launch_mode('Notes.apk'), 'serve')
  assert.equal(core.launch_mode('Player-iOS-unsigned.zip'), 'serve')
  assert.equal(core.launch_mode('sessions'), 'cli')
  assert.equal(core.launch_mode('install'), 'cli')

  assert.equal(core.port_number('4173'), 4173)
  assert.equal(core.port_number('00042'), 42)
  assert.equal(core.port_number('65535'), 65535)
  for (const invalid of ['', '0', '00000', '65536', '123456', '41a', '+1', ' 1', '1 ', '-1']) {
    assert.equal(core.port_number(invalid), 0, invalid)
    assert.equal(core.port_valid(invalid), false, invalid)
  }
  assert.equal(core.port_valid('5147'), true)

  assert.deepEqual(options([]), {mode:'serve', port:4173, open:true, managed:false, file:undefined})
  for (const file of ['My App.IPA', 'Notes.apk', 'App.app.zip', 'Player-iOS-unsigned.zip']) {
    const expected = {mode:'serve', port:5147, open:false, managed:false, file:resolve(file)}
    assert.deepEqual(options(['serve','--no-open','--port','5147',file]), expected)
    assert.deepEqual(options([file,'--no-open'], '5147'), expected)
    assert.deepEqual(options(['--port=5147',file,'--no-open']), expected)
  }
  assert.equal(options(['mcp']).managed, false)
  assert.deepEqual(options(['mcp','--serve','--port','5345']),
    {mode:'mcp', port:5345, managed:true, open:true, file:undefined})
  for (const invalid of ['', '-1', '+99', '1.5', '0', '65536', '8080 --flag', '8000:80', '0x01', 'xyz']) {
    assert.throws(() => options(['--port', invalid, 'sessions']), /port/)
  }
  assert.throws(() => options(['--port']), /port/)
  assert.throws(() => options(['serve','one.apk','two.ipa']), /Unexpected/)
  assert.throws(() => options(['mcp','--no-open']), /Unexpected/)
  const payload = ['sessions', 'example.ipa', '--port', 'malformed', '--no-open', '--json']
  assert.deepEqual(options(['--port=5345', ...payload]), {mode:'cli', port:5345, args:payload})
  assert.throws(() => options(['--no-open','sessions']), /Use --no-open/)
})

test('data root selection and absolute-path validation are delegated to Blood', () => {
  assert.equal(core.data_root_candidate('/custom', '', '', '/home/u', 'linux'),
    '/custom')
  assert.equal(core.data_root_candidate('', '', '', '/home/u', 'linux'),
    '/home/u/.local/share/web-sim')
  assert.equal(core.data_root_candidate('', '', '/data', '/home/u', 'linux'),
    '/data/web-sim')
  assert.equal(core.data_root_candidate('', '', '/data/', '/home/u', 'linux'),
    '/data/web-sim')
  assert.equal(core.data_root_candidate('', '', '', '/Users/u', 'darwin'),
    '/Users/u/Library/Application Support/Web Sim')
  assert.equal(core.data_root_candidate('', 'C:\\Local', '', 'C:\\Users\\u', 'win32'),
    'C:\\Local\\Web Sim')
  assert.equal(core.data_root_candidate('', '', '', 'C:\\Users\\u', 'win32'),
    'C:\\Users\\u\\AppData\\Local\\Web Sim')

  for (const value of ['/home/u', '/']) assert.equal(core.valid_data_root(value, false), true, value)
  for (const value of ['relative', '', 'C:\\Users\\u']) assert.equal(core.valid_data_root(value, false), false, value)
  for (const value of ['C:\\Users\\u', 'd:/Users/u']) assert.equal(core.valid_data_root(value, true), true, value)
  for (const value of ['C:', 'C:relative', '/Users/u', '']) assert.equal(core.valid_data_root(value, true), false, value)

  const home = '/home/u/Web Sim test'
  assert.equal(dataRoot({WEB_SIM_HOME:home}), home)
  assert.throws(() => dataRoot({WEB_SIM_HOME:'relative'}), /absolute/)
  assert.ok(dataRoot({}).startsWith('/'))
})

test('target triples, host mapping, release matrix filtering and archive names', () => {
  assert.deepEqual(targets, ['linux-x64','linux-arm64','darwin-x64','darwin-arm64','win-x64','win-arm64'])
  assert.equal(core.release_targets(), targets.join(','))
  for (const target of targets) assert.equal(core.target_valid(target), true, target)
  for (const target of ['linux', 'win32-x64', 'linux-arm64/', '__proto__', '']) {
    assert.equal(core.target_valid(target), false, target)
  }
  assert.equal(core.target_os('linux-arm64'), 'linux')
  assert.equal(core.target_os('darwin-x64'), 'darwin')
  assert.equal(core.target_os('win-arm64'), 'win')
  assert.equal(core.target_os('win32-x64'), '')
  assert.equal(core.target_arch('linux-x64'), 'x64')
  assert.equal(core.target_arch('darwin-arm64'), 'arm64')
  assert.equal(core.target_arch('linux'), '')
  assert.equal(core.target_is_windows('win-arm64'), true)
  assert.equal(core.target_is_windows('darwin-arm64'), false)
  assert.equal(core.target_is_darwin('darwin-x64'), true)
  assert.equal(core.target_is_darwin('linux-x64'), false)
  assert.equal(core.target_is_linux('linux-arm64'), true)
  assert.equal(core.target_is_linux('win-arm64'), false)
  assert.equal(core.target_is_arm64('linux-arm64'), true)
  assert.equal(core.target_is_arm64('linux-x64'), false)
  assert.equal(core.target_is_arm64('bogus'), false)

  assert.equal(core.host_target('win32', 'x64'), 'win-x64')
  assert.equal(core.host_target('darwin', 'arm64'), 'darwin-arm64')
  assert.equal(core.host_target('linux', 'arm64'), 'linux-arm64')
  assert.equal(core.host_target('freebsd', 'x64'), '')
  assert.equal(core.host_target('linux', 'riscv64'), '')
  assert.equal(hostTarget('linux', 'x64'), 'linux-x64')
  assert.equal(hostTarget('win32', 'arm64'), 'win-arm64')

  assert.equal(core.matrix_valid(true, '', 'linux-x64'), true)
  assert.equal(core.matrix_valid(false, 'win-arm64', 'linux-x64'), true)
  assert.equal(core.matrix_valid(true, 'linux-x64', 'linux-x64'), false)
  assert.equal(core.matrix_valid(false, 'linux', 'linux-x64'), false)
  assert.equal(core.matrix_valid(false, '', 'linux'), false)
  assert.equal(core.matrix_selection(true, '', 'darwin-x64'), targets.join(','))
  assert.equal(core.matrix_selection(false, 'win-x64', 'linux-arm64'), 'win-x64')
  assert.equal(core.matrix_selection(false, '', 'darwin-arm64'), 'darwin-arm64')
  assert.equal(core.matrix_selection(false, '', 'bogus'), '')
  assert.equal(core.filter_targets(false, 'linux-x64', 'win-arm64'), 'linux-x64')
  assert.deepEqual(selectTargets({all:true, host:'linux-x64'}), targets)
  assert.deepEqual(selectTargets({target:'win-arm64', host:'linux-x64'}), ['win-arm64'])
  assert.deepEqual(selectTargets({all:false, target:'', host:'darwin-x64'}), ['darwin-x64'])
  assert.throws(() => selectTargets({all:true, target:'win-x64', host:'linux-x64'}), /Choose one supported/)
  assert.throws(() => selectTargets({all:false, target:'bogus', host:'linux-x64'}), /Choose one supported/)

  assert.equal(core.release_archive_name('win-arm64'), 'web-sim-windows-arm64.zip')
  assert.equal(core.release_archive_name('darwin-x64'), 'web-sim-macos-x64.zip')
  assert.equal(core.release_archive_name('linux-arm64'), 'web-sim-linux-arm64.zip')
  assert.equal(core.release_archive_name('linux'), '')
})

test('browser build options and headless Chrome flags come from the Blood engine', () => {
  assert.equal(core.browser_build_options('unknown'), '{}')
  assert.deepEqual(shell, {
    bundle:true, target:'es2022', outdir:'public/ui', minify:true, legalComments:'eof',
    entryPoints:['web/main.ts'], format:'esm', splitting:true,
    chunkNames:'chunks/[name]-[hash]', external:['/fonts/*'],
  })
  assert.deepEqual(callback, {
    bundle:true, target:'es2022', outdir:'public/ui', minify:true, legalComments:'eof',
    entryPoints:['web/auth-return.ts'], format:'iife',
  })
  assert.deepEqual(workers, {
    bundle:true, target:'es2022', outdir:'public/ui', minify:true, legalComments:'eof',
    entryPoints:['web/ios-worker.mjs','web/import-worker.mjs','web/android-native-worker.mjs'], format:'iife',
    plugins:[workers.plugins[0]],
  })
  assert.equal(workers.plugins.length, 1)
  assert.equal(typeof workers.plugins[0].setup, 'function')

  assert.equal(core.chrome_base_flags(),
    '--headless --no-first-run --no-default-browser-check --disable-background-networking')
  assert.equal(core.chrome_vulkan_flags(),
    '--enable-gpu --use-angle=vulkan --use-gl=angle --enable-features=Vulkan --disable-vulkan-surface')
  assert.equal(core.chrome_benchmark_flags(), '--disable-gpu-vsync --disable-frame-rate-limit')
  assert.equal(core.chrome_tail_flags(),
    '--disable-background-timer-throttling --disable-renderer-backgrounding --window-size=1280,900')
  assert.equal(core.chrome_platform_flags('darwin'), '--use-mock-keychain')
  assert.equal(core.chrome_platform_flags('linux'), '')
  assert.equal(core.headless_vulkan('vulkan', false, false), true)
  assert.equal(core.headless_vulkan('software', true, true), false)
  assert.equal(core.headless_vulkan('', true, true), true)
  assert.equal(core.headless_vulkan('', true, false), false)
  assert.equal(useHeadlessVulkan('', true, true), true)
  assert.equal(useHeadlessVulkan('software', true, true), false)

  const args = headlessFlags({
    platform:'darwin', vulkan:true, benchmark:true, profile:'/tmp/a b',
    port:4173, query:'app=x', token:'tok',
  })
  assert.deepEqual(args, [
    '--headless', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--use-mock-keychain', '--enable-gpu', '--use-angle=vulkan', '--use-gl=angle',
    '--enable-features=Vulkan', '--disable-vulkan-surface', '--disable-gpu-vsync',
    '--disable-frame-rate-limit', '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding', '--window-size=1280,900',
    '--user-data-dir=/tmp/a b', 'http://127.0.0.1:4173/?app=x#agent=tok',
  ])
  assert.deepEqual(chromeFlags({platform:'linux', profile:'/tmp/p', port:5147, token:'abc'}), [
    '--headless', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--window-size=1280,900', '--user-data-dir=/tmp/p', 'http://127.0.0.1:5147/?#agent=abc',
  ])
})
