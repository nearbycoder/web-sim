import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { win32 } from 'node:path'
import makeControlCore from '../runtime/wasm/control-core.mjs'
import * as runtimeControl from '../runtime/control.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const core = makeControlCore({})
const abi = JSON.parse(readFileSync(resolve(root, 'blood/control-core/abi.json'), 'utf8'))
const source = readFileSync(resolve(root, 'blood/control-core/src/lib.blood'), 'utf8')
const tests = readFileSync(resolve(root, 'blood/control-core/src/lib_tests.blood'), 'utf8')
const manifest = readFileSync(resolve(root, 'blood/control-core/package.blood'), 'utf8')
const generatedPath = resolve(root, 'runtime/wasm/control-core.mjs')
const generated = readFileSync(generatedPath, 'utf8')

test('control-core is a zero-import, zero-unsafe, --opt s Blood Wasm package', () => {
  assert.ok(existsSync(generatedPath))
  assert.equal(abi.name, 'control-core')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.equal(abi.imports.length, 0)
  assert.ok(!/std\.Unsafe/.test(source + '\n' + tests), 'package must stay zero-unsafe')
  assert.ok(!/\bextern\b/.test(source + '\n' + tests), 'package must declare no host services')
  assert.ok(!/\bstatic\b/.test(source + '\n' + tests), 'package must not use static globals')
  assert.ok(!/\blet\s+mut\b/.test(source + '\n' + tests), 'Blood 0.0.22 has no let mut')
  assert.ok(!/ld_flags/.test(manifest), 'package must not contain wasm-only ld_flags')
  assert.match(generated, /^\/\/ Generated from blood\/control-core\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"opt":"[sz]"/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)
  assert.ok(encoded, 'generated module should embed base64 Wasm')
  const binary = Buffer.from(encoded[1], 'base64')
  const module = new WebAssembly.Module(binary)
  assert.equal(WebAssembly.Module.imports(module).length, 0)
  assert.ok(binary.length > 0 && binary.length < 1024 * 1024)
  assert.equal(core.blood, true)
  assert.equal(core.raw.memory instanceof WebAssembly.Memory, true)
  for (const spec of abi.exports) {
    assert.equal(typeof core[spec.name], 'function', `missing export ${spec.name}`)
  }
  assert.match(tests, /test "/)
})

test('runtime/control.mjs keeps its exact exported API and wires the Blood engine', () => {
  assert.deepEqual(Object.keys(runtimeControl).sort(), ['chromePaths', 'control', 'listenControl'])
  assert.match(readFileSync(resolve(root, 'runtime/control.mjs'), 'utf8'), /from '\.\/wasm\/control-core\.mjs'/)
})

test('chrome path normalization preserves platform, quote, dedupe and fallback behavior', () => {
  const { chromePaths } = runtimeControl
  assert.deepEqual(chromePaths('linux', { PATH: '/bin::.:/bin' }, '/home/test'), [
    '/bin/google-chrome-stable', '/bin/google-chrome', '/bin/chromium', '/bin/chromium-browser',
  ])
  const linuxFallback = chromePaths('linux', {}, '/home/test')
  assert.ok(linuxFallback.includes('/usr/local/bin/google-chrome-stable'))
  assert.ok(linuxFallback.includes('/usr/bin/chromium'))
  assert.ok(linuxFallback.includes('/snap/bin/chromium'))

  const mac = chromePaths('darwin', { PATH: ':.:relative:/opt/bin' }, '/Users/Test User')
  assert.equal(mac[0], '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
  assert.ok(mac.includes('/Users/Test User/Applications/Chromium.app/Contents/MacOS/Chromium'))
  assert.ok(mac.includes('/opt/bin/google-chrome'))
  assert.ok(mac.every(path => path.startsWith('/')))

  const windows = chromePaths('win32', {
    ProgramFiles: 'C:/Program Files',
    ProgramW6432: 'C:/Program Files',
    'ProgramFiles(x86)': 'C:/Program Files (x86)',
    LOCALAPPDATA: 'D:/Local AppData',
    Path: ';"C:/Chrome for testing";.;relative;D:/bin;//example.invalid/chrome;/other;',
  }, 'C:/Users/test')
  assert.equal(windows[0], win32.normalize('C:/Program Files/Google/Chrome/Application/chrome.exe'))
  assert.ok(windows.includes(win32.normalize('C:/Program Files (x86)/Chromium/Application/chrome.exe')))
  assert.ok(windows.includes(win32.normalize('D:/Local AppData/Google/Chrome/Application/chrome.exe')))
  assert.ok(windows.includes(win32.normalize('C:/Chrome for testing/chrome.exe')))
  assert.ok(windows.includes(win32.normalize('D:/Local AppData/Google/Chrome/Application/chrome.exe')))
  assert.ok(windows.every(path => /^[CD]:/.test(path) && path.endsWith('.exe')))
  assert.equal(new Set(windows).size, windows.length)

  assert.equal(core.chrome_path_folders(':.:relative:/opt/bin:/opt/bin:', false, false, true), '/opt/bin')
  assert.equal(core.chrome_path_folders('', false, true, false), '/usr/local/bin\0/usr/bin\0/snap/bin')
  assert.equal(core.chrome_path_folders('"C:/A";"C:/A";.;/x', true, false, true), 'C:/A')
  assert.equal(core.chrome_absolute_paths('C:/A\0C:/A\0relative\0C:/B', true), 'C:/A\0C:/B')
  assert.equal(core.chrome_absolute_paths('/a\0\0rel\0/a\0/b', false), '/a\0/b')
  assert.equal(core.path_is_absolute('/opt/bin', false), true)
  assert.equal(core.path_is_absolute('relative/bin', false), false)
  assert.equal(core.path_is_absolute('C:/Chrome/chrome.exe', true), true)
  assert.equal(core.path_is_absolute('C:relative.exe', true), false)
})

test('command validation, session transitions, batch summaries and timeout clamping', () => {
  assert.equal(core.accepts_command('POST', '/command'), true)
  assert.equal(core.accepts_command('GET', '/command'), false)
  assert.equal(core.accepts_command('POST', '/other'), false)
  assert.equal(core.is_batch_command('batch'), true)
  assert.equal(core.is_batch_command('tap'), false)
  for (const name of ['sessions', 'devices', 'apps', 'open']) assert.equal(core.uses_session(name), false)
  for (const name of ['tap', 'batch', 'close', 'install', 'wait']) assert.equal(core.uses_session(name), true)
  assert.equal(core.inherit_session(false, true, true), true)
  assert.equal(core.inherit_session(true, true, true), false)
  assert.equal(core.inherit_session(false, false, true), false)
  assert.equal(core.inherit_session(false, true, false), false)

  assert.equal(core.next_session('open', 'old', '', 'new'), 'new')
  assert.equal(core.next_session('close', 'same', 'same', 'new'), '')
  assert.equal(core.next_session('close', 'same', 'other', 'new'), 'same')
  assert.equal(core.next_session('tap', 'same', '', 'new'), 'same')

  assert.equal(core.batch_stop_on_error(false, true), true)
  assert.equal(core.batch_stop_on_error(true, false), false)
  assert.equal(core.batch_stop_on_error(true, true), true)
  assert.equal(core.batch_ok(0), true)
  assert.equal(core.batch_ok(1), false)
  assert.equal(core.batch_stopped(0, true), false)
  assert.equal(core.batch_stopped(1, true), true)
  assert.equal(core.batch_stopped(1, false), false)
  assert.equal(core.clamp_u64(5, 10, 20), 10)
  assert.equal(core.clamp_u64(15, 10, 20), 15)
  assert.equal(core.clamp_u64(25, 10, 20), 20)

  assert.equal(core.command_timeout(0, 1000, 0, 0), 18000)
  assert.equal(core.command_timeout(20000, 0, 100, 100), 25200)
  assert.equal(core.command_timeout(13000, 0, 0, 0), 18000)
  assert.equal(core.command_timeout(13001, 0, 0, 0), 18001)
  assert.equal(core.command_timeout(18446744073709551615n, 0, 0, 0), 18446744073709551615)
})

test('network mock normalization and rule identifiers match runtime behavior', () => {
  assert.equal(core.mock_action_kind('add'), 1)
  assert.equal(core.mock_action_kind('register'), 1)
  assert.equal(core.mock_action_kind('clear'), 2)
  assert.equal(core.mock_action_kind('list'), 3)
  assert.equal(core.mock_action_kind('other'), 3)
  assert.equal(core.mock_match_mode('regex', false), 'regex')
  assert.equal(core.mock_match_mode('substring', false), 'substring')
  assert.equal(core.mock_match_mode('substring', true), 'regex')
  assert.equal(core.mock_match_mode('', false), 'substring')
  assert.equal(core.mock_id(0), 'mock-0')
  assert.equal(core.mock_id(1), 'mock-1')
  assert.equal(core.mock_id(42), 'mock-42')
  assert.equal(core.mock_id(1234567890), 'mock-1234567890')
  assert.equal(core.mock_status(false, 0), 200)
  assert.equal(core.mock_status(true, 0), 0)
  assert.equal(core.mock_status(true, 404), 404)
  assert.equal(core.mock_delay_ms(false, 10), 0)
  assert.equal(core.mock_delay_ms(true, 0), 0)
  assert.equal(core.mock_delay_ms(true, 250), 250)
})

test('event ring-buffer indexing, filtering and windowing', () => {
  assert.equal(core.event_visible(2, 1, '', ''), true)
  assert.equal(core.event_visible(1, 1, '', ''), false)
  assert.equal(core.event_visible(3, 2, 'demo', 'demo'), true)
  assert.equal(core.event_visible(3, 2, 'demo', 'other'), false)
  assert.equal(core.event_visible(3, 2, '', 'other'), true)
  assert.equal(core.event_window_start(10, 3), 7)
  assert.equal(core.event_window_start(10, 10), 0)
  assert.equal(core.event_window_start(10, 15), 0)
  assert.equal(core.event_window_start(10, 0), 10)
  assert.equal(core.event_window_start(0, 0), 0)
  assert.equal(core.ring_slot(0, 4), 0)
  assert.equal(core.ring_slot(4, 4), 0)
  assert.equal(core.ring_slot(5, 4), 1)
  assert.equal(core.ring_slot(5, 0), 0)
  assert.equal(core.ring_advance(0, 4), 1)
  assert.equal(core.ring_advance(3, 4), 0)
  assert.equal(core.ring_advance(0, 1), 0)
  assert.equal(core.ring_advance(9, 0), 0)
  assert.equal(core.ring_count(3, 4), 3)
  assert.equal(core.ring_count(10, 4), 4)
  assert.equal(core.ring_oldest(0, 4), 0)
  assert.equal(core.ring_oldest(4, 4), 0)
  assert.equal(core.ring_oldest(5, 4), 1)
  assert.equal(core.ring_oldest(10, 4), 6)
})

test('authorization and JSON error formatting match Node references', () => {
  assert.equal(core.authorization_match('Bearer secret', 'Bearer secret'), true)
  assert.equal(core.authorization_match('Bearer secret', 'Bearer wrong!'), false)
  assert.equal(core.authorization_match('Bearer', 'Bearer secret'), false)
  assert.equal(core.authorize(false, 0, '', ''), true)
  assert.equal(core.authorize(true, 1, 'Bearer secret', 'Bearer secret'), true)
  assert.equal(core.authorize(true, 0, 'Bearer secret', 'Bearer secret'), false)
  assert.equal(core.authorize(true, 2, 'Bearer secret', 'Bearer secret'), false)
  assert.equal(core.authorize(true, 1, 'Bearer secret', 'Bearer other!'), false)

  assert.equal(core.error_text('auth'), 'Web Sim control authorization failed.')
  assert.equal(core.error_text('invalid_regex'), 'network_mock url is not a valid regular expression.')
  assert.equal(core.error_text('nested_batch'), 'Nested batch is not supported.')
  assert.equal(core.error_text('assertion_failed'), 'Assertion failed.')
  assert.equal(core.error_text('unknown'), '')
  assert.equal(core.auth_error_json(), JSON.stringify({ error: 'Web Sim control authorization failed.' }))

  const samples = [
    '',
    'plain error',
    'quote " and backslash \\',
    'line\nbreak\tand\rreturn\b\f',
    '\x00\x01\x1f control',
    'Unicode ✨ 中文 😀',
    '\u2028\u2029 separators',
    'path C:\\Users\\test\\file.ipa',
  ]
  for (const sample of samples) {
    assert.equal(core.error_json(sample), JSON.stringify({ error: sample }), JSON.stringify(sample))
  }
  assert.equal(core.error_json('a"b\\c\n\t\x01'), '{"error":"a\\"b\\\\c\\n\\t\\u0001"}')
})
