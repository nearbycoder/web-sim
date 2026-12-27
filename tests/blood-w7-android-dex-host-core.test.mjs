// Wave 7 pure-Blood android-dex-host-core engine tests.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeAndroidDexHostCore from '../runtime/wasm/android-dex-host-core.mjs'
import makeDexHost from '../runtime/wasm/dexhost.mjs'
import { parseWebPHeader } from '../runtime/android/dex.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const pkg = resolve(root, 'blood/android-dex-host-core')
const core = makeAndroidDexHostCore({})
const dexHost = makeDexHost({})
const source = readFileSync(resolve(pkg, 'src/lib.blood'), 'utf8')
const nativeTests = readFileSync(resolve(pkg, 'src/lib_tests.blood'), 'utf8')
const manifest = readFileSync(resolve(pkg, 'package.blood'), 'utf8')
const abi = JSON.parse(readFileSync(resolve(pkg, 'abi.json'), 'utf8'))
const generatedPath = resolve(root, 'runtime/wasm/android-dex-host-core.mjs')
const generated = readFileSync(generatedPath, 'utf8')
const dexSource = readFileSync(resolve(root, 'runtime/android/dex.mjs'), 'utf8')

function validAssetPath(path, allowEmpty) {
  if (typeof path !== 'string' || path.length > 1024) return undefined
  const clean = allowEmpty && path.endsWith('/') ? path.slice(0, -1) : path
  if (!clean.length) return allowEmpty ? '' : undefined
  if (clean.startsWith('/') || clean.endsWith('/')) return undefined
  for (let i = 0; i < clean.length; i++) {
    const c = clean.charCodeAt(i)
    if (c < 32 || c >= 127 || c === 92 || c === 58) return undefined
    const first = i === 0 || clean.charCodeAt(i - 1) === 47
    if (first && c === 47) return undefined
    if (first && c === 46) {
      const next = i + 1
      if (next === clean.length || clean.charCodeAt(next) === 47) return undefined
      if (clean.charCodeAt(next) === 46 && (next + 1 === clean.length || clean.charCodeAt(next + 1) === 47)) {
        return undefined
      }
    }
  }
  return clean
}

function fileNameValid(name) {
  if (typeof name !== 'string' || !name.length || name === '.' || name === '..') return false
  if (name.length > 255 || /[\\/\x00-\x1f\x7f]/.test(name)) return false
  let units = 0
  let bytes = 0
  for (const ch of name) {
    const cp = ch.codePointAt(0)
    units += cp > 0xffff ? 2 : 1
    bytes += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4
  }
  return units <= 255 && bytes <= 255
}

const MIME = /^[a-z0-9!#$&^_+.-]+\/[a-z0-9!#$&^_+.-]+$/i
function mimeValid(type) {
  if (typeof type !== 'string' || type.length > 127) return false
  return !type || MIME.test(type)
}

function fixedTimezone(name) {
  if (name === 'UTC' || name === 'GMT' || name === 'Etc/UTC' || name === 'Etc/GMT' || name === 'Z') {
    return { kind: 1, offset: 0 }
  }
  const fixed = /^(?:GMT|UTC)([+-])(\d{1,2})(?::?(\d{2}))?$/.exec(name)
  if (!fixed) return { kind: 0, offset: 0 }
  const hh = Number(fixed[2]), mm = Number(fixed[3] ?? '0')
  if (hh > 23 || mm > 59) return { kind: 2, offset: 0 }
  const offset = (fixed[1] === '-' ? -1 : 1) * ((hh * 60 + mm) * 60000)
  return { kind: 1, offset }
}

function referenceWebP(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 30) return undefined
  if (bytes[0] !== 0x52 || bytes[1] !== 0x49 || bytes[2] !== 0x46 || bytes[3] !== 0x46 ||
      bytes[8] !== 0x57 || bytes[9] !== 0x45 || bytes[10] !== 0x42 || bytes[11] !== 0x50) return undefined
  const c0 = bytes[12], c1 = bytes[13], c2 = bytes[14], c3 = bytes[15]
  if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x58) {
    const flags = bytes[20]
    const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16))
    const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16))
    if (width > 0 && height > 0 && width <= 65535 && height <= 65535) {
      return { width, height, hasAlpha: !!(flags & 0x10) }
    }
    return undefined
  }
  if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x4c) {
    if (bytes[20] !== 0x2f) return undefined
    const bits = (bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | (bytes[24] << 24)) >>> 0
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1, hasAlpha: !!((bits >>> 28) & 1) }
  }
  if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x20) {
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return undefined
    const width = (bytes[26] | (bytes[27] << 8)) & 0x3fff
    const height = (bytes[28] | (bytes[29] << 8)) & 0x3fff
    if (width > 0 && height > 0) return { width, height, hasAlpha: false }
  }
  return undefined
}

test('android-dex-host-core is a pure zero-unsafe zero-import Blood Wasm engine', t => {
  for (const file of ['package.blood', 'abi.json', 'src/lib.blood', 'src/lib_tests.blood']) {
    assert.ok(existsSync(resolve(pkg, file)), `missing ${file}`)
  }
  assert.match(manifest, /name:\s*"android-dex-host-core"/)
  assert.doesNotMatch(manifest, /ld_flags|Link\s*\{/)
  assert.doesNotMatch(source + '\n' + nativeTests, /std\.Unsafe|\bUnsafe\b|@unsafe|\bextern\b|\blet\s+mut\b|\bstatic\b|needs\s*\{/)
  assert.equal(abi.name, 'android-dex-host-core')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.equal(abi.ws, null)
  assert.deepEqual(abi.imports, [])
  assert.ok(abi.scratchBytes >= 1024 * 1024)
  assert.ok(abi.outBytes >= 1024 * 1024)

  const annotations = [...source.matchAll(/@export\("([^"]+)"\)/g)].map(match => match[1])
  assert.equal(annotations.length, abi.exports.length)
  assert.equal(annotations.length, 40)
  for (const spec of abi.exports) {
    assert.ok(annotations.includes(spec.name), `missing annotation for ${spec.name}`)
  }
  const nativeCount = (nativeTests.match(/^test "/gm) ?? []).length
  assert.ok(nativeCount >= 6, `expected at least 6 native tests, got ${nativeCount}`)

  assert.match(generated, /^\/\/ Generated from blood\/android-dex-host-core\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /bloodModule\('/)
  assert.match(generated, /"imports":\[\]/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)[1]
  const binary = Buffer.from(encoded, 'base64')
  const module = new WebAssembly.Module(binary)
  assert.deepEqual(WebAssembly.Module.imports(module), [])
  assert.ok(binary.length > 0 && binary.length < 64 * 1024, `unexpected Wasm size ${binary.length}`)
  assert.equal(core.blood, true)
  assert.ok(core.raw && typeof core.raw === 'object')
  for (const spec of abi.exports) {
    assert.equal(typeof core[spec.name], 'function', `missing Wasm export ${spec.name}`)
  }
  t.diagnostic(`android-dex-host-core.wasm ${binary.length} bytes, ${abi.exports.length} exports, ${nativeCount} native tests`)
})

test('resource, permission, packing and accessibility helpers match dexhost exactly', () => {
  for (let action = 0n; action <= 64n; action++) {
    for (const value of [action, 1n << action, (1n << action) - 1n]) {
      if (value > 0xffffffffffffffffn) continue
      assert.equal(core.valid_action_mask(value), dexHost.valid_action_mask(value), `mask ${value}`)
    }
  }
  for (const [length, required] of [[0n, true], [0n, false], [1n, true], [1022n, true], [1022n, false], [1023n, false], [65535n, false]]) {
    assert.equal(core.valid_class_len(length, required), dexHost.valid_class_len(length, required))
  }
  for (const index of [0n, 1n, 2n]) {
    for (const value of [0n, 255n, 256n, 4294967295n, 4294967296n]) {
      assert.equal(core.valid_resource_value(index, value), dexHost.valid_resource_value(index, value))
    }
  }
  for (const length of [0n, 8192n, 8193n]) {
    assert.equal(core.valid_resource_text(length), dexHost.valid_resource_text(length))
    assert.equal(core.valid_permission_name(length), dexHost.valid_permission_name(length))
  }
  for (const [nameLen, valueLen] of [[0n, 0n], [32n, 16n], [33n, 16n], [32n, 17n]]) {
    assert.equal(core.valid_permission_entry(nameLen, valueLen), dexHost.valid_permission_entry(nameLen, valueLen))
  }
  for (const [byteLen, remaining, weight, slant] of [
    [0n, 100n, 400n, 0n], [100n, 200n, 400n, 0n], [100n, 200n, 700n, 1n],
    [100n, 200n, 0n, 0n], [100n, 200n, 1001n, 0n], [300n, 200n, 400n, 0n], [100n, 200n, 400n, 2n],
  ]) {
    assert.equal(core.pack_font_resource(byteLen, remaining, weight, slant),
      dexHost.pack_font_resource(byteLen, remaining, weight, slant))
  }
  for (const row of [
    [0n, 20n, 200n, true, 6n], [10n, 20n, 200n, true, 6n], [10n, 20n, 200n, false, 6n],
    [65535n, 1n, 65535n, true, 6n], [65536n, 1n, 65536n, true, 6n], [10n, 20n, 199n, false, 2n],
  ]) {
    assert.equal(core.pack_bitmap_resource(...row), dexHost.pack_bitmap_resource(...row))
  }
  for (const code of [0n, 5n, 6n, 7n, 14n, 15n, 16n, 20n, 23n, 24n]) {
    assert.equal(core.needs_canvas_host(code), dexHost.needs_canvas_host(code))
  }
  for (const [disabled, actions, mask] of [[false, 16, 16], [true, 16, 16], [false, 32, 16], [false, 0, 16]]) {
    assert.equal(core.node_eligible(disabled, BigInt(actions), BigInt(mask)),
      dexHost.node_eligible(disabled, BigInt(actions), BigInt(mask)))
  }
})

test('asset path sanitization and scale/font/config helpers preserve host behavior', () => {
  const samples = [
    '', '/', '//', 'file', 'dir/file.txt', 'dir/', 'dir//file', '/root', '../x', 'a/../b',
    './a', 'a/./b', 'a\\b', 'C:/tmp', 'a:b', 'a\x01b', 'a\x7fb', 'café', 'a'.repeat(1024),
    'a'.repeat(1025), 'a/../', '...', 'a..b', '.hidden', 'dir/.hidden', 'dir/..hidden',
  ]
  for (const allowEmpty of [false, true]) {
    for (const sample of samples) {
      const expected = validAssetPath(sample, allowEmpty)
      assert.equal(core.valid_asset_path(sample, allowEmpty), expected !== undefined, `${allowEmpty}:${sample}`)
      const clean = core.clean_asset_path(sample, allowEmpty)
      assert.equal(clean, expected ?? '', `clean ${allowEmpty}:${sample}`)
    }
  }
  for (const value of [0n, 1n, 16n, 100n, 65535n]) {
    for (const pixels of [0n, 160n, 420n, 3120n, 65535n]) {
      for (const logical of [0n, 160n, 1440n, 65535n]) {
        assert.equal(core.scale_axis(value, pixels, logical), dexHost.scale_axis(value, pixels, logical),
          `scale ${value}/${pixels}/${logical}`)
      }
    }
  }

  assert.equal(core.asset_list_limit(), 4096)
  for (const length of [0n, 1n, 4095n, 4096n, 4097n, 100000n]) {
    assert.equal(core.asset_list_count(length), length < 4096n ? Number(length) : 4096)
  }
  for (const [scale, expected] of [[1, 1000], [1.125, 1125], [1.05, 1050], [0.9, 900], [0, 0], [-1, 0], [NaN, 0], [Infinity, 0]]) {
    assert.equal(core.font_scale_milli(scale), expected, `font scale ${scale}`)
  }
  assert.equal(core.location_valid(35.6762, 139.6503), true)
  assert.equal(core.location_valid(200, -400), true)
  assert.equal(core.location_valid(NaN, 0), false)
  assert.equal(core.location_valid(0, Infinity), false)
  assert.equal(core.clock_millis(1700000000000.75, true), 1700000000000)
  assert.equal(core.clock_millis(0, true), 0)
  assert.equal(core.clock_millis(-1, true), -1)
  assert.equal(core.clock_millis(12, false), -1)
  assert.equal(core.clock_millis(NaN, true), -1)
  assert.equal(core.hour24_mode(true, true), 2)
  assert.equal(core.hour24_mode(true, false), 1)
  assert.equal(core.hour24_mode(false, false), 0)
  assert.equal(core.hour24_mode(false, true), 0)
  for (const [value, expected] of [['matched', 1], ['failed', 2], ['cancelled', 3], ['other', 0], ['', 0]]) {
    assert.equal(core.biometric_result_code(value), expected)
  }
})

test('locale, timezone, URI, picker and error helpers match their JS contracts', () => {
  const trims = [
    '', '   ', ' ar-SA \t\n', '\u00a0en-US\u00a0', '\u3000ja-JP\u3000', '\ufefffr-FR\ufeff',
    '\u1680de-DE\u2028', '\u2000\ufe0f\u2003',
  ]
  for (const value of trims) {
    assert.equal(core.normalize_locale(value), value.trim(), `locale ${JSON.stringify(value)}`)
    assert.equal(core.normalize_timezone(value), value.trim(), `tz ${JSON.stringify(value)}`)
  }
  assert.equal(core.timezone_is_system(''), true)
  assert.equal(core.timezone_is_system('  '), true)
  assert.equal(core.timezone_is_system('system'), true)
  assert.equal(core.timezone_is_system(' SYSTEM '), true)
  assert.equal(core.timezone_is_system('UTC'), false)
  assert.equal(core.timezone_is_system('America/New_York'), false)
  for (const name of [
    'UTC', 'GMT', 'Etc/UTC', 'Etc/GMT', 'Z', 'GMT+0', 'GMT-0', 'GMT+5', 'GMT-5',
    'GMT+0530', 'GMT+5:30', 'UTC-5:30', 'GMT+12:59', 'GMT+123', 'GMT+1234',
    'GMT+24', 'GMT+12:60', 'UTC+999', 'GMT+abc', 'GMT+5:3', 'GMT+12345',
    'America/New_York', 'Asia/Tokyo', 'utc', 'gmt+1', '',
  ]) {
    const expected = fixedTimezone(name)
    assert.equal(core.timezone_name_kind(name), expected.kind, `kind ${name}`)
    assert.equal(core.timezone_fixed_offset_ms(name), expected.offset || 0, `offset ${name}`)
  }

  for (const scheme of ['https', 'http', 'a', 'web+sim.1', 'content', 'A-Z.c', '', '1http', 'ht tp', 'http:', 'http_']) {
    assert.equal(core.valid_uri_scheme(scheme), /^[a-zA-Z][a-zA-Z0-9+.-]*$/.test(scheme), `scheme ${scheme}`)
  }
  const contentUris = [
    'content://websim.picker/550e8400-e29b-41d4-a716-446655440000', 'content://authority',
    'content://', 'https://example.com', 'content://a b', 'content://a\x01b',
  ]
  for (const uri of contentUris) {
    const expected = uri.startsWith('content://') && uri.length > 10 && [...uri].every(ch => ch >= '!' && ch <= '~')
    assert.equal(core.valid_content_uri(uri), expected, uri)
  }
  for (const url of ['https://example.com/a?b=c', 'cosmos://session/abc123', 'intent:#Intent;action=VIEW;end', '', 'relative', 'https://exa mple.com', 'https://example.com/\x01', '://bad', 'x://']) {
    const colon = url.indexOf(':')
    const expected = url.length > 0 && url.length <= 8192 && !/[\x00-\x20\x7f]/.test(url) && colon > 0 &&
      /^[a-zA-Z][a-zA-Z0-9+.-]*$/.test(url.slice(0, colon))
    assert.equal(core.valid_intent_url(url), expected, url)
  }
  assert.equal(core.valid_intent_url_length(0), true)
  assert.equal(core.valid_intent_url_length(8192), true)
  assert.equal(core.valid_intent_url_length(8193), false)
  assert.equal(core.picker_uri('550e8400-e29b-41d4-a716-446655440000'),
    'content://websim.picker/550e8400-e29b-41d4-a716-446655440000')

  const names = ['data.txt', 'Café📝.txt', '', '.', '..', '../x', 'a/b', 'x\\y', 'a\rb', 'a\x01b', 'a\x7fb', 'a'.repeat(255), 'a'.repeat(256), '😀'.repeat(63), '😀'.repeat(64)]
  for (const name of names) {
    assert.equal(core.valid_file_name(name), fileNameValid(name), `name ${JSON.stringify(name)}`)
  }
  const mimes = ['text/plain', 'VIDEO/MP4', '', 'text/*', 'text', '/plain', 'text/', 'text/plain/extra', 'text/pla in', 'text/pla\x01in', 'a'.repeat(64) + '/' + 'b'.repeat(62), 'a'.repeat(64) + '/' + 'b'.repeat(63)]
  for (const mime of mimes) {
    assert.equal(core.valid_mime_type(mime), mimeValid(mime), `mime ${mime}`)
  }
  assert.equal(core.canonical_mime_type('VIDEO/MP4'), 'video/mp4')
  assert.equal(core.canonical_mime_type('Application/JSON'), 'application/json')
  assert.equal(core.canonical_mime_type(''), 'application/octet-stream')
  assert.equal(core.picker_file_valid('data.txt', 'text/plain', 12, 100, 50, 200), true)
  assert.equal(core.picker_file_valid('../x', 'text/plain', 12, 100, 50, 200), false)
  assert.equal(core.picker_file_valid('data.txt', 'text/plain', 101, 100, 50, 200), false)
  assert.equal(core.picker_file_valid('data.txt', 'text/plain', 12, 100, 201, 200), false)

  assert.equal(core.sanitize_symbol('Widget\x01Name\x7f'), 'WidgetName')
  assert.equal(core.sanitize_symbol('Café\x01.txt'), 'Café.txt')
  assert.equal(core.sanitize_symbol('A'.repeat(200)), 'A'.repeat(128))
  assert.equal(core.descriptor_owner('Ljava/lang/String;'), 'java.lang.String')
  assert.equal(core.descriptor_owner('Lfoo/<Bar>\x01;'), 'foo.<Bar>')
  assert.equal(core.failure_text('Unsupported DEX opcode', 249), 'Unsupported DEX opcode (0xf9).')
  assert.equal(core.failure_text('Unsupported DEX opcode', 0), 'Unsupported DEX opcode (0x00).')
  assert.equal(core.failure_text('Invalid DEX frame', 7), 'Invalid DEX frame (7).')
  assert.equal(core.failure_text('Bad DEX state', 0), 'Bad DEX state.')
  assert.equal(core.inspector_failure_text('Bad DEX state.', 0), 'Android accessibility inspection failed. Bad DEX state.')
  assert.equal(core.inspector_failure_text('Bad DEX state', 42), 'Android accessibility inspection failed. Bad DEX state (42)')
  assert.equal(core.unsupported_text('method', 'Ljava/lang/String;', 'length', true, false),
    'Unsupported Android method java.lang.String.length.')
  assert.equal(core.unsupported_text('class', 'Landroid/app/Activity;', '', false, false),
    'Unsupported Android class android.app.Activity.')
  assert.equal(core.unsupported_text('reflection', 'Lexample/Probe;', 'java/lang/String', true, true),
    'Unsupported Android reflection via java.lang.Class.java/lang/String on example.Probe.')
})

test('WebP header engine matches the DEX parser and runtime wiring stays on Blood', () => {
  const cases = []
  const make = (kind, fill) => {
    const bytes = new Uint8Array(32)
    bytes.set(new TextEncoder().encode('RIFF'), 0)
    bytes.set(new TextEncoder().encode('WEBP'), 8)
    bytes.set(new TextEncoder().encode(kind), 12)
    fill?.(bytes)
    cases.push(bytes)
  }
  for (const width of [1, 100, 65535, 65536]) for (const alpha of [false, true]) {
    make('VP8X', b => {
      b[20] = alpha ? 0x10 : 0
      const w = width - 1
      b[24] = w & 255; b[25] = (w >>> 8) & 255; b[26] = (w >>> 16) & 255
      b[27] = 49; b[28] = 0; b[29] = 0
    })
  }
  for (const [w, h, alpha] of [[1, 1, false], [100, 50, true], [16384, 16384, true], [2, 3, false]]) {
    make('VP8L', b => {
      b[20] = 0x2f
      const bits = ((w - 1) | ((h - 1) << 14) | (alpha ? 1 << 28 : 0)) >>> 0
      b[21] = bits & 255; b[22] = (bits >>> 8) & 255; b[23] = (bits >>> 16) & 255; b[24] = (bits >>> 24) & 255
    })
  }
  make('VP8L', b => { b[20] = 0 })
  for (const [w, h] of [[0, 10], [16, 16], [16383, 3]]) {
    make('VP8 ', b => {
      b[23] = 0x9d; b[24] = 1; b[25] = 0x2a
      b[26] = w & 255; b[27] = (w >>> 8) & 255
      b[28] = h & 255; b[29] = (h >>> 8) & 255
    })
  }
  make('VP8 ', b => { b[23] = 0x9c; b[24] = 1; b[25] = 0x2a })
  make('VP8Y')
  cases.push(new Uint8Array(29), new Uint8Array(32))
  for (const bytes of cases) {
    assert.deepEqual(parseWebPHeader(bytes), referenceWebP(bytes), `webp ${bytes.slice(12, 16)}`)
    const packed = core.webp_header(bytes.subarray(0, 30))
    const expected = referenceWebP(bytes)
    if (!expected) assert.equal(packed, 0)
    else {
      assert.equal(packed & 0xffff, expected.width)
      assert.equal(Math.floor(packed / 0x10000) & 0xffff, expected.height)
      assert.equal(packed >= 0x100000000, expected.hasAlpha)
    }
  }

  assert.match(dexSource, /from '\.\.\/wasm\/android-dex-host-core\.mjs'/)
  assert.doesNotMatch(dexSource, /wasm\/dexhost\.mjs|makeDexHost|dexHost\./)
  for (const name of [
    'timezone_name_kind', 'timezone_fixed_offset_ms', 'valid_asset_path', 'asset_list_count',
    'valid_class_len', 'valid_resource_text', 'valid_resource_value', 'valid_permission_name',
    'valid_permission_entry', 'pack_font_resource', 'pack_bitmap_resource', 'needs_canvas_host',
    'scale_axis', 'font_scale_milli', 'location_valid', 'clock_millis', 'hour24_mode',
    'biometric_result_code', 'normalize_locale', 'normalize_timezone', 'timezone_is_system',
    'valid_intent_url_length', 'picker_uri', 'valid_file_name', 'valid_mime_type',
    'canonical_mime_type', 'valid_action_mask', 'node_eligible', 'failure_text',
    'inspector_failure_text', 'unsupported_text', 'webp_header',
  ]) {
    assert.ok(dexSource.includes(`hostCore.${name}`), `runtime/android/dex.mjs should use hostCore.${name}`)
  }
})
