import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeStudioUiInspector from '../runtime/wasm/studio-ui-inspector.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const core = makeStudioUiInspector({})
const pkg = resolve(root, 'blood/studio-ui-inspector')
const abi = JSON.parse(readFileSync(resolve(pkg, 'abi.json'), 'utf8'))
const manifest = readFileSync(resolve(pkg, 'package.blood'), 'utf8')
const source = readFileSync(resolve(pkg, 'src/lib.blood'), 'utf8')
const nativeTests = readFileSync(resolve(pkg, 'src/lib_tests.blood'), 'utf8')
const generatedPath = resolve(root, 'runtime/wasm/studio-ui-inspector.mjs')
const generated = readFileSync(generatedPath, 'utf8')
const inspectorPath = resolve(root, 'studio/ui/inspector.ts')
const inspector = readFileSync(inspectorPath, 'utf8')
const dataPath = resolve(root, 'studio/ui/inspector-data.mjs')
const data = readFileSync(dataPath, 'utf8')

// Independent copies of the original JavaScript behavior used for parity checks.
const refSensitive = name => /auth|token|pass|pwd|credential|bearer|cookie|session|secret|key|private|encrypt|cipher|vault|login|account|identity|contact|email|phone|address|location|medical|health|wallet|card|payment|pin|otp|jwt|cert|ssn|user(id|name)/i
  .test(name.replace(/[^a-z0-9]/gi, ''))
const refSetting = key => {
  if (key.length > 40) return false
  const settings = new Set(('count counter total taps tapcount clicks clickcount launchcount score highscore level progress ' +
    'day streak completed completedcount done minutes seconds enabled active flag muted sound soundenabled music volume ' +
    'notifications notificationsenabled dark isdark darkmode isdarkmode showtips showcompleted onboardingcompleted ' +
    'hasseenwelcome firstrun fontsize fontscale scale zoom speed brightness opacity theme appearance ' +
    'mode language locale sort sortorder order filter color accentcolor selectedtab selectedindex selected page index ' +
    'choice layout view viewmode size units unit haptics vibrations favorites tags colors').split(' '))
  const name = key.replace(/^(?:settings|preferences|app|ui|checklist)[./]/i, '')
  return /^[a-zA-Z][a-zA-Z0-9_. -]*$/.test(name) &&
    (settings.has(name.toLowerCase().replace(/[_. -]/g, '')) || /^day-(?:\d{1,6}|\d{4}-\d{1,2}-\d{1,2})$/.test(name))
}
const refPublicName = name => {
  const labels = new Set(('app application support library documents files databases database db folder data state default ' +
    'preferences prefs settings config options storage store studio cache code no backup main shared local table ' +
    'test demo sample log logs history records entries item items task tasks todo todos list lists checklist notes note ' +
    'counter counters tally timer daymark day days habit habits progress save saves theme colors tags ' +
    'draft drafts document image images photo photos icon icons thumb thumbnails').split(' '))
  return name.length <= 120 && /[a-z]/i.test(name) && /^[a-zA-Z _./-]+$/.test(name) &&
    name.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[ _./-]+/).every(part => !part || labels.has(part))
}
const refChoices = new Set(('true false on off yes no auto system dark light default compact comfortable normal large small ' +
  'grid list asc desc ascending descending date title newest oldest all active completed metric imperial red orange ' +
  'yellow green teal blue indigo purple pink black white gray grey mint').split(' '))
const refDisplayString = (key, input) => {
  if (typeof input !== 'string' || input.length > 16) return undefined
  if (refChoices.has(input.toLowerCase()) || /^-?\d{1,9}(?:\.\d{1,6})?$/.test(input)) return input
  if (/^(language|locale)$/i.test(key) && /^[a-z]{2}([-_][A-Z]{2})?$/.test(input)) return input
}
const refDestination = input => {
  if (typeof input === 'string' && input.length <= 8192 && /^(https?|wss?):\/\//i.test(input)) {
    try {
      const url = new URL(input)
      if (/^(https?|wss?):$/.test(url.protocol) && !refSensitive(url.hostname) &&
          /^[a-z0-9.-]+$/i.test(url.hostname) && !/[a-z0-9]{25}/i.test(url.hostname)) return url.origin
    } catch {}
  }
  return 'Destination hidden'
}
const refFileAllowed = path => typeof path === 'string' && path.length <= 160 && !refSensitive(path) &&
  /^[a-zA-Z0-9_./ -]+$/.test(path) && !/(^|\/)\.|\d{7}|[a-zA-Z0-9]{25}/.test(path)
const refTableValid = name => /^[a-zA-Z_][a-zA-Z0-9_]{0,31}$/.test(name) && refPublicName(name)
const refGuestPath = path => path.replace(/^(?:file:\/\/(?:localhost)?)?\/guest\//, '').replaceAll('%20', ' ')

test('studio-ui-inspector is a pure zero-unsafe zero-import --opt s Blood Wasm package', () => {
  assert.ok(existsSync(resolve(pkg, 'src/lib.blood')))
  assert.ok(existsSync(resolve(pkg, 'src/lib_tests.blood')))
  assert.ok(existsSync(resolve(pkg, 'abi.json')))
  assert.ok(existsSync(resolve(pkg, 'blood-lint.json')))
  assert.match(manifest, /name:\s*"studio-ui-inspector"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  const combined = source + '\n' + nativeTests
  assert.doesNotMatch(combined, /std\.Unsafe|\bUnsafe\b/)
  assert.doesNotMatch(combined, /\bextern\b/)
  assert.doesNotMatch(combined, /\bstatic\b/)
  assert.doesNotMatch(combined, /\blet\s+mut\b/)
  assert.doesNotMatch(combined, /needs\s*\{/)
  assert.doesNotMatch(combined, /Host\./)

  assert.equal(abi.name, 'studio-ui-inspector')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.equal(abi.ws, null)
  assert.deepEqual(abi.imports, [])
  assert.ok(abi.scratchBytes >= 4096)
  assert.ok(abi.outBytes >= 4096)
  assert.equal(abi.exports.length, 20)
  assert.equal((source.match(/@export\("/g) ?? []).length, abi.exports.length)
  assert.ok((nativeTests.match(/^test "/gm) ?? []).length >= 5)
  assert.match(readFileSync(resolve(pkg, 'blood-lint.json'), 'utf8'), /bool_param_flag/)

  assert.match(generated, /^\/\/ Generated from blood\/studio-ui-inspector\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"opt":"[sz]"/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)
  assert.ok(encoded, 'generated module should embed base64 Wasm')
  const binary = Buffer.from(encoded[1], 'base64')
  const module = new WebAssembly.Module(binary)
  assert.equal(WebAssembly.Module.imports(module).length, 0)
  assert.ok(binary.length > 0 && binary.length < 128 * 1024)
  assert.ok(statSync(generatedPath).isFile())
  assert.equal(core.blood, true)
  assert.equal(core.raw.memory instanceof WebAssembly.Memory, true)
  for (const spec of abi.exports) {
    assert.equal(typeof core[spec.name], 'function', `missing export ${spec.name}`)
  }
})

test('inspector wiring delegates redaction, filtering, labels and record checks to the Wasm core', () => {
  assert.match(inspector, /from '\.\.\/\.\.\/runtime\/wasm\/studio-ui-inspector\.mjs'/)
  for (const name of [
    'destination', 'method_valid', 'transport_status', 'response_status', 'response_detail',
    'sensitive', 'setting', 'public_name', 'display_value', 'file_path_allowed',
    'file_extension', 'database_extension', 'supported_file_extension', 'table_name_valid',
    'guest_path', 'swift_entry_name',
  ]) {
    assert.match(inspector, new RegExp(`core\\.${name}\\(`), `inspector.ts should call core.${name}`)
  }
  assert.doesNotMatch(inspector, /new URL\(input\)|Destination hidden|const settings = new Set|const choices = new Set|const labels = new Set/)
  assert.doesNotMatch(inspector, /function (?:sensitive|setting|publicName|destination)\([^)]*\)\s*\{[^}]*\/auth\|token/)
  assert.doesNotMatch(inspector, /\/\^\(\?:settings\|preferences/)

  assert.match(data, /from '\.\.\/\.\.\/runtime\/wasm\/studio-ui-inspector\.mjs'/)
  for (const name of ['snapshot_file_name_valid', 'snapshot_path_valid', 'sqlite_header', 'ios_record_valid']) {
    assert.match(data, new RegExp(`core\\.${name}\\(`), `inspector-data.mjs should call core.${name}`)
  }
  assert.doesNotMatch(data, /new TextEncoder\(\)|SQLite format 3|includes\('"web-sim\.sqlite\/1"'\)/)
  assert.equal(existsSync(inspectorPath), true)
  assert.equal(existsSync(dataPath), true)
})

test('sensitive names, settings, public labels and display values match JavaScript references', () => {
  const names = [
    'auth.json', 'refresh_token', 'theme-color-password', 'userName', 'user_id', 'username',
    'theme', 'Documents/state.json', 'checklist_day', 'apiKey', 'secret', 'Contacts', 'PIN',
    'monkey', 'certificate', 'onboarding', 'session-1', 'AccessToken', 'email', 'home address',
  ]
  for (const name of names) {
    assert.equal(core.sensitive(name), refSensitive(name), `sensitive ${name}`)
  }

  const keys = [
    'count', 'counter', 'total', 'day-20807', 'day-2026-12-20', 'day-2026-1-2', 'day-1234567',
    'day-2026-12', 'day-2026-12-20x', 'day-', 'Day-1', 'settings.darkMode', 'SETTINGS/theme',
    'preferences/accentColor', 'app/theme', 'ui/theme', 'checklist/count', 'checklist.day-5',
    'settings.', 'settings.9theme', 'password', 'notARealSetting', 'settings.app.theme',
    'settings.settings.count', 'a'.repeat(40), 'a'.repeat(41), 'daily',
  ]
  for (const key of keys) {
    assert.equal(core.setting(key), refSetting(key), `setting ${key}`)
  }

  const publicNames = [
    'Documents', 'Application Support', 'darkMode', 'notes.sqlite', 'daymark', 'daymark-2',
    'Alice', 'access_tokens', 'a@b.test', '', 'Item_2', 'State', 'CONFIG', 'myBackupFile',
    'Library/Caches', 'thumbnails', 'x'.repeat(121), 'café',
  ]
  for (const name of publicNames) {
    assert.equal(core.public_name(name), refPublicName(name), `public_name ${name}`)
  }

  const stringCases = [
    ['theme', 'dark'], ['theme', 'DARK'], ['volume', '0.25'], ['count', '-12'],
    ['count', '1234567890'], ['count', '1.1234567'], ['day-2026-12-20', '1'],
    ['language', 'fr'], ['locale', 'en_US'], ['locale', 'EN'], ['color', 'Bearer sensitive'],
    ['theme', 'Alice'], ['day-1', '01'], ['theme', ''],
  ]
  for (const [key, value] of stringCases) {
    const expected = refDisplayString(key, value)
    assert.equal(core.display_value(key, 2, 0, value) || undefined, expected, `display ${key} ${value}`)
  }
  assert.equal(core.display_value('count', 0, 0, 'true'), 'true')
  assert.equal(core.display_value('count', 0, 0, 'false'), 'false')
  for (const [input, text] of [[3, '3'], [-7, '-7'], [0.25, '0.25'], [-0, '0'],
    [2147483648, '2147483648'], [2147483649, '2147483649'], [Infinity, 'Infinity'], [NaN, 'NaN']]) {
    const expected = Math.abs(Number(input)) <= 2147483648 ? String(input) : ''
    assert.equal(core.display_value('count', 1, Number(input), text), expected, `number ${text}`)
  }
  assert.equal(core.display_value('count', 1, 9e15, '9007199254740993'), '')
})

test('network destination, method, transport, status and detail match JavaScript references', () => {
  const urls = [
    'https://alice:sensitive@example.test:9443/sensitive?token=sensitive#sensitive',
    'https://example.test/private?q=sensitive', 'wss://example.test/private?q=sensitive',
    'https://EXAMPLE.test:443/path', 'http://example.test:80/', 'ws://example.test:90/x',
    'https://example.test:', 'https://example.test:0443', 'https://example.test:0',
    'https://example.test\\path', 'https://example.test?x', 'https://example.test#f',
    '?token=sensitive', 'data:text/plain,sensitive', 'https://secret-token.example.test/path',
    'https://[', 'https://example.test:99999/', 'https://example.test:abc/',
    'https://user@example.test', 'https://user@', 'https://', 'https://example.test:65535',
    'https://example.test:65536', 'http://127.0.0.1:8080/x', 'ws://localhost/',
    'x'.repeat(8193), 'https://example.test/\u0000',
  ]
  for (const url of urls) {
    assert.equal(core.destination(url), refDestination(url), `destination ${JSON.stringify(url)}`)
  }

  for (const method of ['GET', 'get', 'HEAD', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS',
    'PROPFIND', 'PROPPATCH', 'MKCOL', 'COPY', 'MOVE', 'LOCK', 'UNLOCK', 'REPORT', 'SEARCH',
    'GE', 'TOOLONGVERB', 'FAKE', 'GET sensitive', '', '123', 'PROPFINDX']) {
    const expected = /^[A-Za-z]{3,9}$/.test(method) &&
      new Set(['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS', 'PROPFIND', 'PROPPATCH',
        'MKCOL', 'COPY', 'MOVE', 'LOCK', 'UNLOCK', 'REPORT', 'SEARCH']).has(method.toUpperCase())
    assert.equal(core.method_valid(method), expected, `method ${method}`)
  }

  for (const transport of ['app', 'fixture', 'offline', 'pending', 'other', '', 'APP']) {
    const expected = transport === 'app' ? 'In app' : transport === 'fixture' ? 'Fixture'
      : transport === 'offline' ? 'Offline' : transport === 'pending' ? 'Pending' : 'Request'
    assert.equal(core.transport_status(transport), expected, `transport ${transport}`)
  }

  const statuses = [
    [true, 204, false, 0], [true, 200.5, false, 0], [true, 99, false, 0], [true, 600, false, 0],
    [false, 204, true, -1009], [false, 204, true, -1], [false, 204, true, 0], [false, 204, true, -10000],
    [false, 204, false, 0], [true, 700, true, -1], [true, NaN, true, -1009],
  ]
  for (const [hasStatus, status, hasError, error] of statuses) {
    const expected = hasStatus && Number.isInteger(status) && status >= 100 && status < 600 ? String(status)
      : hasError && Number.isInteger(error) && error < 0 && error >= -9999 ? 'Error ' + error : 'Response'
    assert.equal(core.response_status(hasStatus, status, hasError, error), expected,
      `response_status ${JSON.stringify([hasStatus, status, hasError, error])}`)
  }

  const details = [
    [true, 20, false, 0], [true, 0, true, 0], [false, 20, true, 4096], [true, 20, true, 4294967296],
    [true, -1, true, 5], [true, 86400001, true, 5], [true, 1.5, true, 5], [false, 0, false, 0],
  ]
  for (const [hasMs, ms, hasBytes, bytes] of details) {
    const detail = []
    if (hasMs && Number.isSafeInteger(ms) && ms >= 0 && ms <= 86400000) detail.push(ms + ' ms')
    if (hasBytes && Number.isSafeInteger(bytes) && bytes >= 0 && bytes <= 2 ** 32) detail.push(bytes + ' B')
    assert.equal(core.response_detail(hasMs, ms, hasBytes, bytes), detail.join(' · '),
      `response_detail ${JSON.stringify([hasMs, ms, hasBytes, bytes])}`)
  }
})

test('file paths, extensions, tables, guest paths and native record checks match references', () => {
  const paths = [
    'Documents/state.json', 'Library/Application Support/notes.sqlite', 'Documents/auth.json',
    'Documents/../hidden.txt', 'Documents/.hidden.txt', 'Documents/a@b.txt',
    'Documents/1234567.txt', 'Documents/abcdefghijklmnopqrstuvwxy.txt', 'Documents/Alice.jpg',
    '', 'a/b/c.d', '.hidden', 'a/.b', 'a\\b.txt', 'Documents/123456.txt',
    'Documents/' + 'a'.repeat(24) + '.txt', 'Documents/' + 'a'.repeat(25) + '.txt',
    'Documents/' + 'a'.repeat(150) + '.txt', 'Documents/' + 'a'.repeat(151) + '.txt',
    'wordlist.txt', 'keyboard.txt', 'session.json', 'mint.txt',
  ]
  for (const path of paths) {
    assert.equal(core.file_path_allowed(path), refFileAllowed(path), `file_path_allowed ${path}`)
  }

  const extensions = ['.json', '.JSON', '.sqlite', '.sqlite3', '.db', '.DB', '.txt', '.jpg',
    '.jpeg', '.png', '.webp', '.gif', '.pdf', '.md', '.data', '.exe', '', 'json', '.plist', '.xml']
  for (const extension of extensions) {
    assert.equal(core.database_extension(extension), /^\.(db|sqlite|sqlite3)$/i.test(extension),
      `database_extension ${extension}`)
    assert.equal(core.supported_file_extension(extension),
      /^\.(txt|json|plist|xml|csv|bin|dat|log|jpg|jpeg|png|webp|gif|pdf|md|data)$/i.test(extension),
      `supported_file_extension ${extension}`)
  }
  for (const path of ['Documents/state.json', 'noext', 'a.b.c', '', '.hidden']) {
    const expected = path.slice(path.lastIndexOf('.'))
    assert.equal(core.file_extension(path), expected, `file_extension ${path}`)
  }

  const tables = ['tasks', 'Items', 'Item_2', 'access_tokens', '123table', 'table-name',
    'a'.repeat(32), 'a'.repeat(33), 'notes', 'State', 'café', '']
  for (const name of tables) {
    assert.equal(core.table_name_valid(name), refTableValid(name), `table_name_valid ${name}`)
  }

  const guestPaths = [
    'file:///guest/Documents/state.json',
    'file://localhost/guest/Library/Application%20Support/notes.sqlite',
    '/guest/Documents/a%20b.txt', '/host/private.txt', 'file:///guest/a%20b%20c.txt',
    'file:///guest/', '/guest/', 'file:///GUEST/a.txt', 'guest/a.txt',
  ]
  for (const path of guestPaths) {
    const expected = /^(?:file:\/\/(?:localhost)?)?\/guest\//.test(path) ? refGuestPath(path) : ''
    assert.equal(core.guest_path(path), expected, `guest_path ${path}`)
  }

  const swiftNames = ['studio-preferences.json', 'folder', '', '../outside.txt', '.hidden',
    'keychain', 'a/b', 'a'.repeat(160), 'a'.repeat(161), 'Alice', 'Documents']
  for (const name of swiftNames) {
    const expected = typeof name === 'string' && name.length > 0 && name.length <= 160 &&
      !name.includes('/') && !name.startsWith('.') && !refSensitive(name)
    assert.equal(core.swift_entry_name(name), expected, `swift_entry_name ${name}`)
  }

  const snapshotNames = ['state.json', 'cache', '..', '.', 'a/b', 'a\0b', '', 'x'.repeat(255),
    'x'.repeat(256)]
  for (const name of snapshotNames) {
    for (const bulk of [false, true]) {
      for (const ordinal of [0, 2]) {
        const expected = name.length > 0 && !/[\/\0]/.test(name) && name !== '.' && name !== '..' &&
          new TextEncoder().encode(name).length <= 255 && !(bulk && !ordinal && name === 'cache')
        assert.equal(core.snapshot_file_name_valid(name, bulk, ordinal), expected,
          `snapshot_file_name_valid ${JSON.stringify([name, bulk, ordinal])}`)
      }
    }
  }
  assert.equal(core.snapshot_path_valid('a/b'), true)
  assert.equal(core.snapshot_path_valid('a'.repeat(4096)), true)
  assert.equal(core.snapshot_path_valid('a'.repeat(4097)), false)

  assert.equal(core.sqlite_header(new TextEncoder().encode('SQLite format 3\0rest')), true)
  assert.equal(core.sqlite_header(new TextEncoder().encode('SQLite format 3')), false)
  assert.equal(core.sqlite_header(new TextEncoder().encode('SQLite format 4\0')), false)
  assert.equal(core.sqlite_header(new TextEncoder().encode('SQLite format 3\0')), true)

  const record = new Uint8Array(40)
  record[0] = 24
  record.set(new TextEncoder().encode('"web-sim.sqlite/1"'), 8)
  assert.equal(core.ios_record_valid(record, true), true)
  assert.equal(core.ios_record_valid(record, false), false)
  const farMarker = new Uint8Array(80)
  farMarker[0] = 72
  farMarker.set(new TextEncoder().encode('"web-sim.sqlite/1"'), 4)
  assert.equal(core.ios_record_valid(farMarker, true), false)
})
