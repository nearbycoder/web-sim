// Wave 9 runtime/blood-host.mjs stress, UTF-8 boundary, CSP fallback and lazy-RSS tests.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { bloodModule } from '../runtime/blood-host.mjs'
import makeStorage from '../runtime/wasm/storage.mjs'
import makeUnicode from '../runtime/wasm/unicode-core.mjs'
import makeCodec from '../runtime/wasm/ws-http-codec.mjs'
import makeJson from '../runtime/wasm/json-schema-core.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

const LENGTHS = [0, 1, 63, 64, 65, 127, 128, 255, 256, 257, 1024]
const MIXED_INDEXES = [0, 63, 255]
const MULTIBYTE = ['é', '中', '🚀']

function makeVectors() {
  const list = []
  const add = (id, value) => list.push({ id, value })
  for (const n of LENGTHS) {
    add(`ascii*${n}`, 'a'.repeat(n))
    add(`2byte*${n}`, 'é'.repeat(n))
    add(`3byte*${n}`, '中'.repeat(n))
    add(`4byte*${n}`, '🚀'.repeat(n))
    for (const index of MIXED_INDEXES) {
      const tail = Array.from({ length: n }, (_, i) => MULTIBYTE[i % MULTIBYTE.length]).join('')
      add(`mixed@${index}+${n}`, 'a'.repeat(index) + tail)
      const middle = MULTIBYTE[(index / 63) % MULTIBYTE.length]
      add(`sandwich@${index}+${n}`, 'a'.repeat(index) + middle + 'a'.repeat(n))
    }
    add(`nul-first*${n}`, '\0' + 'a'.repeat(n))
    add(`nul-last*${n}`, 'a'.repeat(n) + '\0')
    if (n > 0) {
      const half = Math.floor(n / 2)
      add(`nul-middle*${n}`, 'a'.repeat(half) + '\0' + 'a'.repeat(n - half))
    }
    add(`lone-high*${n}`, '\uD800'.repeat(n))
    add(`lone-low*${n}`, '\uDC00'.repeat(n))
    const loneMixed = Array.from({ length: n }, (_, i) => {
      if (i % 4 === 0) return 'a'
      if (i % 4 === 1) return '\uD800'
      if (i % 4 === 2) return 'é'
      return '\uDC00'
    }).join('')
    add(`lone-mixed*${n}`, loneMixed)
  }
  for (const [id, value] of [
    ['empty', ''],
    ['navigate', 'navigate'],
    ['navigate-nul', 'navigate\0'],
    ['a-nul-b', 'a\0b'],
    ['lone-high-single', '\uD800'],
    ['lone-low-single', '\uDC00'],
    ['lone-at-63', 'a'.repeat(63) + '\uD800' + 'a'.repeat(63)],
    ['lone-at-255', 'a'.repeat(255) + '\uDC00' + 'a'.repeat(255)],
    ['surrogate-pair-at-63', 'a'.repeat(63) + '🚀' + 'a'.repeat(63)],
    ['nul-at-63', 'a'.repeat(63) + '\0' + 'a'.repeat(63)],
    ['nul-at-255', 'a'.repeat(255) + '\0' + 'a'.repeat(255)],
    ['mixed-63-255', 'a'.repeat(63) + 'é' + 'a'.repeat(191) + '中🚀'],
  ]) add(id, value)
  return list
}

const vectors = makeVectors()

function normalizeUtf8(value) {
  return textDecoder.decode(textEncoder.encode(value))
}

function encodePercentReference(value) {
  let out = ''
  const bytes = textEncoder.encode(value)
  for (const byte of bytes) {
    const unreserved =
      (byte >= 65 && byte <= 90) ||
      (byte >= 97 && byte <= 122) ||
      (byte >= 48 && byte <= 57) ||
      byte === 45 || byte === 95 || byte === 46 || byte === 126
    if (unreserved) {
      out += String.fromCharCode(byte)
    } else {
      out += '%' + byte.toString(16).toUpperCase().padStart(2, '0')
    }
  }
  return out
}

function readGenerated(name) {
  const source = readFileSync(resolve(root, 'runtime/wasm', `${name}.mjs`), 'utf8')
  const match = source.match(/bloodModule\('([^']+)',\s*([\s\S]*)\)\s*$/)
  assert.ok(match, `${name}: generated Wasm source shape`)
  return { encoded: match[1], abi: JSON.parse(match[2]) }
}

const I32 = 0x7f
const I64 = 0x7e
const F64 = 0x7c

function uleb(value) {
  const out = []
  let n = value
  do {
    let byte = n & 0x7f
    n = Math.floor(n / 128)
    if (n) byte |= 0x80
    out.push(byte)
  } while (n)
  return out
}

function wasmString(value) {
  return [...uleb(value.length), ...Array.from(value, c => c.charCodeAt(0))]
}

function wasmVec(items) {
  return [...uleb(items.length), ...items.flat(Infinity)]
}

function abiWasmParams(params) {
  const out = []
  for (const type of params) {
    if (type === 'bytes') out.push(I32, I32)
    else if (type === 'u64' || type === 'i64') out.push(I64)
    else if (type === 'f64') out.push(F64)
    else if (type === 'u32' || type === 'i32' || type === 'bool') out.push(I32)
    else throw new Error(`unsupported synthetic param type ${type}`)
  }
  return out
}

function abiWasmResults(ret) {
  if (ret === 'unit') return []
  if (ret === 'u64' || ret === 'i64') return [I64]
  if (ret === 'f64') return [F64]
  return [I32]
}

function buildSyntheticOutImportModule() {
  const abi = {
    name: 'synthetic-out-import',
    ws: null,
    scratchBytes: 4096,
    outBytes: 128,
    imports: [
      { name: 'echo_i32', params: ['i32'], ret: 'i32' },
      { name: 'echo_u64', params: ['u64'], ret: 'u64' },
      { name: 'echo_i64', params: ['i64'], ret: 'i64' },
      { name: 'echo_f64', params: ['f64'], ret: 'f64' },
      { name: 'echo_bool', params: ['bool'], ret: 'bool' },
      { name: 'bytes_len', params: ['bytes'], ret: 'u64' },
      { name: 'mix', params: ['u64', 'bytes', 'i64', 'bool'], ret: 'u32' },
      { name: 'boom', params: ['bytes'], ret: 'unit' },
      { name: 'out_echo', params: ['bytes'], ret: 'i32', out: true },
      { name: 'out_mixed', params: ['u64', 'bytes', 'i64', 'f64', 'bool'], ret: 'i32', out: true },
    ],
    exports: [
      { name: 'call_echo_i32', params: ['i32'], ret: 'i32' },
      { name: 'call_echo_u64', params: ['u64'], ret: 'u64' },
      { name: 'call_echo_i64', params: ['i64'], ret: 'i64' },
      { name: 'call_echo_f64', params: ['f64'], ret: 'f64' },
      { name: 'call_echo_bool', params: ['bool'], ret: 'bool' },
      { name: 'call_bytes_len', params: ['bytes'], ret: 'u64' },
      { name: 'call_mix', params: ['u64', 'bytes', 'i64', 'bool'], ret: 'u32' },
      { name: 'call_boom', params: ['bytes'], ret: 'unit' },
      { name: 'call_out_echo', params: ['bytes'], ret: 'bytes' },
      { name: 'call_out_mixed', params: ['u64', 'bytes', 'i64', 'f64', 'bool'], ret: 'bytes' },
      { name: 'trap_bytes', params: ['bytes'], ret: 'unit' },
      { name: 'echo_len', params: ['bytes'], ret: 'u32' },
    ],
  }

  const importSig = spec => ({
    params: [...abiWasmParams(spec.params), ...(spec.out ? [I32, I32] : [])],
    results: spec.out ? [I32] : abiWasmResults(spec.ret),
  })
  const exportSig = spec => ({
    params: [...abiWasmParams(spec.params), ...(spec.ret === 'bytes' ? [I32, I32] : [])],
    results: spec.ret === 'bytes' ? [I32] : abiWasmResults(spec.ret),
  })

  const typeEntries = []
  const typeMap = new Map()
  const typeIndex = sig => {
    const key = sig.params.join(',') + '->' + sig.results.join(',')
    if (typeMap.has(key)) return typeMap.get(key)
    const index = typeEntries.length
    typeMap.set(key, index)
    typeEntries.push([
      0x60,
      ...wasmVec(sig.params.map(type => [type])),
      ...wasmVec(sig.results.map(type => [type])),
    ])
    return index
  }

  const importTypes = abi.imports.map(spec => typeIndex(importSig(spec)))
  const importSection = wasmVec(abi.imports.map((spec, i) => [
    wasmString('env'),
    wasmString(spec.name),
    [0x00],
    uleb(importTypes[i]),
  ]))
  const importIndex = new Map(abi.imports.map((spec, i) => [spec.name, i]))

  const defined = [{
    name: 'blood_alloc',
    typeIndex: typeIndex({ params: [I32, I32], results: [I32] }),
    // Bump allocator: return old global[0], advance by (size + 15) & -16.
    body: [0x23, 0x00, 0x23, 0x00, 0x20, 0x00, 0x6a, 0x41, 0x0f, 0x6a, 0x41, 0x70, 0x71, 0x24, 0x00],
  }]

  const forwardAll = (spec, importName) => {
    const sig = exportSig(spec)
    return [
      ...Array.from({ length: sig.params.length }, (_, i) => [0x20, i]).flat(),
      0x10,
      ...uleb(importIndex.get(importName)),
    ]
  }
  const bodyFor = {
    call_echo_i32: spec => forwardAll(spec, 'echo_i32'),
    call_echo_u64: spec => forwardAll(spec, 'echo_u64'),
    call_echo_i64: spec => forwardAll(spec, 'echo_i64'),
    call_echo_f64: spec => forwardAll(spec, 'echo_f64'),
    call_echo_bool: spec => forwardAll(spec, 'echo_bool'),
    call_bytes_len: spec => forwardAll(spec, 'bytes_len'),
    call_mix: spec => forwardAll(spec, 'mix'),
    call_boom: spec => forwardAll(spec, 'boom'),
    call_out_echo: spec => forwardAll(spec, 'out_echo'),
    call_out_mixed: spec => forwardAll(spec, 'out_mixed'),
    trap_bytes: () => [0x00],
    echo_len: () => [0x20, 0x01],
  }

  for (const spec of abi.exports) {
    defined.push({
      name: spec.name,
      typeIndex: typeIndex(exportSig(spec)),
      body: bodyFor[spec.name](spec),
    })
  }

  const functionSection = wasmVec(defined.map(fn => uleb(fn.typeIndex)))
  const memorySection = wasmVec([[0x00, ...uleb(4)]])
  const globalSection = wasmVec([[0x7f, 0x01, [0x41, ...uleb(1024), 0x0b]]])
  const exportEntries = [
    [wasmString('memory'), [0x02], uleb(0)],
    [wasmString('blood_alloc'), [0x00], uleb(abi.imports.length)],
  ]
  for (let i = 0; i < abi.exports.length; i++) {
    exportEntries.push([
      wasmString(abi.exports[i].name),
      [0x00],
      uleb(abi.imports.length + 1 + i),
    ])
  }
  const exportSection = wasmVec(exportEntries)
  const codeSection = wasmVec(defined.map(fn => {
    const body = [0x00, ...fn.body, 0x0b]
    return [...uleb(body.length), ...body]
  }))
  const section = (id, content) => [id, ...uleb(content.length), ...content]
  const bytes = Uint8Array.from([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...section(1, wasmVec(typeEntries)),
    ...section(2, importSection),
    ...section(3, functionSection),
    ...section(5, memorySection),
    ...section(6, globalSection),
    ...section(7, exportSection),
    ...section(10, codeSection),
  ])
  return { encoded: Buffer.from(bytes).toString('base64'), abi }
}

test('vector matrix covers every required length, multibyte width, transition index, NUL and lone surrogate', () => {
  for (const n of LENGTHS) {
    for (const prefix of ['ascii', '2byte', '3byte', '4byte', 'lone-high', 'lone-low']) {
      assert.ok(vectors.some(vector => vector.id === `${prefix}*${n}`), `missing ${prefix}*${n}`)
    }
    for (const index of MIXED_INDEXES) {
      assert.ok(vectors.some(vector => vector.id === `mixed@${index}+${n}`), `missing mixed@${index}+${n}`)
      assert.ok(vectors.some(vector => vector.id === `sandwich@${index}+${n}`), `missing sandwich@${index}+${n}`)
    }
    assert.ok(vectors.some(vector => vector.id === `nul-first*${n}`), `missing nul-first*${n}`)
    assert.ok(vectors.some(vector => vector.id === `nul-last*${n}`), `missing nul-last*${n}`)
  }
  for (const id of ['navigate', 'navigate-nul', 'a-nul-b', 'lone-high-single', 'lone-low-single', 'nul-at-63', 'nul-at-255']) {
    assert.ok(vectors.some(vector => vector.id === id), `missing special vector ${id}`)
  }
})

test('storage bytes exports preserve UTF-8 boundaries, NUL bytes and lone surrogates', () => {
  const storage = makeStorage({})
  for (const vector of vectors) {
    const normalized = normalizeUtf8(vector.value)
    const expectedField = /^[a-z][a-zA-Z0-9_]{0,63}$/.test(normalized)
    assert.equal(storage.valid_field(vector.value), expectedField, `valid_field ${vector.id}`)
    assert.equal(storage.reuse_profile(true, true, vector.value), normalized !== 'navigate', `reuse_profile true ${vector.id}`)
    assert.equal(storage.reuse_profile(false, true, vector.value), false, `reuse_profile false ${vector.id}`)
  }
  assert.equal(storage.valid_field(textEncoder.encode('field_1')), true)
  assert.equal(storage.valid_field(textEncoder.encode('a\0b')), false)
  assert.equal(storage.reuse_profile(true, false, 'navigate'), true)
  assert.equal(storage.valid_scope(1, 1, 1), true)
  assert.equal(storage.valid_scope(0, 1, 1), false)
})

test('unicode-core bytes exports preserve UTF-8 boundaries across string and byte-view inputs', () => {
  const unicode = makeUnicode({})
  for (const vector of vectors) {
    const normalized = normalizeUtf8(vector.value)
    const units = normalized.length
    const codepoints = Array.from(normalized).length
    assert.equal(unicode.utf16_units(vector.value), units, `utf16_units string ${vector.id}`)
    assert.equal(unicode.utf8_codepoints(vector.value), codepoints, `utf8_codepoints string ${vector.id}`)
    assert.equal(unicode.utf16_slice(vector.value, 0, units), normalized, `utf16_slice string ${vector.id}`)
    const bytes = textEncoder.encode(vector.value)
    assert.equal(unicode.utf16_units(bytes), units, `utf16_units bytes ${vector.id}`)
    assert.equal(unicode.utf16_slice(bytes, 0, units), normalized, `utf16_slice bytes ${vector.id}`)

    const utf16Le = Buffer.from(normalized, 'utf16le')
    const encodedLength = unicode.encode_utf16le(vector.value)
    assert.equal(encodedLength, utf16Le.length, `encode_utf16le length ${vector.id}`)
    const workspaceBytes = Buffer.from(unicode.bytes.slice(0, encodedLength))
    assert.deepEqual(workspaceBytes, utf16Le, `encode_utf16le bytes ${vector.id}`)
    assert.equal(unicode.decode_utf16le(utf16Le), normalized, `decode_utf16le ${vector.id}`)
  }
  assert.equal(unicode.utf16_units(new Uint8Array([0xff])), 1)
  assert.equal(unicode.utf16_slice(new Uint8Array([0xff]), 0, 1), '\uFFFD')
})

test('ws-http-codec percent encoding preserves UTF-8 boundaries and NUL bytes', () => {
  const codec = makeCodec({})
  assert.equal(codec.workspace_size(), 16777216)
  assert.equal(codec.input_base(), 65536)
  assert.equal(codec.input_size(), 8323072)
  assert.equal(codec.output_base(), 8388608)
  assert.equal(codec.output_size(), 8388608)
  assert.equal(codec.meta_limit(), 65536)
  assert.equal(codec.http_chunked_encode_bytes('hello', 3), '3\r\nhel\r\n2\r\nlo\r\n0\r\n\r\n')
  for (const vector of vectors) {
    const normalized = normalizeUtf8(vector.value)
    const expected = encodePercentReference(normalized)
    assert.equal(codec.url_percent_encode(vector.value), expected, `url_percent_encode string ${vector.id}`)
    assert.equal(codec.url_percent_encode(textEncoder.encode(vector.value)), expected, `url_percent_encode bytes ${vector.id}`)
    assert.equal(codec.url_percent_decode(expected), normalized, `url_percent_decode ${vector.id}`)
  }
})

test('json-schema-core bytes exports preserve UTF-8 boundaries, reject raw NUL and normalize lone surrogates', () => {
  const json = makeJson({})
  for (const vector of vectors) {
    const normalized = normalizeUtf8(vector.value)
    const document = '"' + vector.value + '"'
    const hasNul = normalized.includes('\0')
    assert.equal(json.json_validate(document), !hasNul, `json_validate ${vector.id}`)
    if (!hasNul) {
      const canonical = JSON.stringify(normalized)
      assert.equal(json.json_canonical(document), canonical, `json_canonical ${vector.id}`)
      assert.equal(json.json_equal(document, canonical), true, `json_equal ${vector.id}`)
      assert.equal(json.json_schema_valid(document, '{"type":"string"}'), true, `json_schema_valid ${vector.id}`)
    }
  }
  assert.equal(json.json_validate('"\\u0000"'), true)
  assert.equal(json.json_canonical('"\\u0000"'), '"\\u0000"')
})

test('scratchCap enforces exact byte bounds and unwinds scratchPos after overflows', () => {
  const storageSpec = readGenerated('storage')
  const storage = bloodModule(storageSpec.encoded, { ...storageSpec.abi, scratchBytes: 8 })({})
  assert.equal(storage.valid_field('a'.repeat(8)), true)
  assert.equal(storage.reuse_profile(true, true, 'navigate'), false)
  assert.throws(() => storage.valid_field('a'.repeat(9)), /Blood input scratch exceeded 8 bytes/)
  assert.equal(storage.valid_field('abc'), true)
  assert.throws(() => storage.reuse_profile(true, true, 'navigate!'), /Blood input scratch exceeded 8 bytes/)
  assert.equal(storage.reuse_profile(true, true, 'navigate'), false)

  const unicodeSpec = readGenerated('unicode-core')
  const unicode = bloodModule(unicodeSpec.encoded, { ...unicodeSpec.abi, scratchBytes: 32 })({})
  assert.equal(unicode.utf16_units('a'.repeat(32)), 32)
  assert.equal(unicode.utf16_units('é'.repeat(16)), 16)
  assert.throws(() => unicode.utf16_units('a'.repeat(33)), /Blood input scratch exceeded 32 bytes/)
  assert.equal(unicode.utf16_units('after overflow'), 'after overflow'.length)
  assert.throws(() => unicode.utf16_units('é'.repeat(17)), /Blood input scratch exceeded 32 bytes/)
  assert.equal(unicode.utf16_units('a'.repeat(32)), 32)
  assert.throws(() => unicode.utf16_units('a'.repeat(31) + 'é'), /Blood input scratch exceeded 32 bytes/)
  assert.equal(unicode.utf16_units('a'.repeat(31) + 'b'), 32)
  for (let i = 0; i < 25; i++) {
    assert.equal(unicode.compare_str('a'.repeat(16), 'b'.repeat(16), 0), -1)
  }
  assert.throws(
    () => unicode.compare_str('a'.repeat(20), 'b'.repeat(20), 0),
    /Blood input scratch exceeded 32 bytes/,
  )
  assert.equal(unicode.compare_str('abc', 'abd', 0), -1)

  const jsonSpec = readGenerated('json-schema-core')
  const smallJson = bloodModule(jsonSpec.encoded, {
    ...jsonSpec.abi,
    scratchBytes: 8,
    outBytes: 64,
  })({})
  assert.equal(smallJson.json_equal('true', 'true'), true)
  assert.throws(() => smallJson.json_equal('true', 'false'), /Blood input scratch exceeded 8 bytes/)
  assert.equal(smallJson.json_equal('1', '1'), true)

  const defaultUnicode = makeUnicode({})
  const exact = 'é'.repeat(32768)
  assert.equal(defaultUnicode.utf16_units(exact), 32768)
  assert.throws(() => defaultUnicode.utf16_units(exact + 'a'), /Blood input scratch exceeded 65536 bytes/)
  assert.equal(defaultUnicode.utf16_units(exact), 32768)
})

test('throwing Wasm exports and host imports unwind scratchPos for subsequent calls', () => {
  const synthetic = buildSyntheticOutImportModule()
  let shouldThrow = true
  const host = {
    echo_i32: value => value + 7,
    echo_u64: value => value + 1,
    echo_i64: value => value - 3,
    echo_f64: value => value * 1.5 + 0.25,
    echo_bool: value => !value,
    bytes_len: value => value.length,
    mix: (a, s, b, flag) => (a + s.length + b + (flag ? 1 : 0)) >>> 0,
    boom: () => {
      if (shouldThrow) throw new Error('host boom')
      return undefined
    },
    out_echo: value => '[' + value + ']',
    out_mixed: (a, s, b, f, flag) => a + '|' + s + '|' + b + '|' + f + '|' + flag,
  }
  const mod = bloodModule(synthetic.encoded, { ...synthetic.abi, scratchBytes: 64, outBytes: 128 })(host)
  assert.throws(() => mod.trap_bytes('z'.repeat(40)), /unreachable/)
  assert.equal(mod.echo_len('q'.repeat(64)), 64)
  assert.equal(mod.echo_len('q'.repeat(60)), 60)
  assert.throws(() => mod.call_boom('é'.repeat(20)), /host boom/)
  assert.equal(mod.echo_len('w'.repeat(64)), 64)
  assert.equal(mod.call_bytes_len('r'.repeat(60)), 60)
  assert.equal(mod.call_out_echo('ok'), '[ok]')

  const captureSpec = readGenerated('capture')
  let releaseFails = true
  const capture = bloodModule(captureSpec.encoded, captureSpec.abi)({
    supported: () => true,
    open_video: () => {},
    paint: () => {},
    now_ms: () => 0,
    elapsed: () => {},
    release: () => {
      if (releaseFails) throw new Error('release failed')
    },
    notice: () => {},
  })
  assert.throws(() => capture.finish(false, 'x'.repeat(40)), /release failed/)
  releaseFails = false
  assert.equal(capture.finish(false, 'y'.repeat(65535)), '')
})

const CSP_PROBE = String.raw`
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = process.env.BLOOD_ROOT
const loadRuntime = async name => (await import(pathToFileURL(resolve(root, 'runtime/wasm', name + '.mjs')).href)).default
const { bloodModule } = await import(pathToFileURL(resolve(root, 'runtime/blood-host.mjs')).href)

let codeGenerationAllowed = true
try {
  new Function('return 1')()
} catch {
  codeGenerationAllowed = false
}
assert.equal(codeGenerationAllowed, process.env.BLOOD_EXPECT_CODEGEN === '1')

const storage = (await loadRuntime('storage'))({})
const storageResults = {
  valid1: storage.valid_field('a'),
  valid64: storage.valid_field('a'.repeat(64)),
  valid65: storage.valid_field('a'.repeat(65)),
  nul: storage.valid_field('a\0b'),
  unicode: storage.valid_field('é'),
  navigate: storage.reuse_profile(true, true, 'navigate'),
  navigateNul: storage.reuse_profile(true, true, 'navigate\0'),
  payload: storage.payload_offset(100),
  record: storage.record_size(100, 20),
  validSlice: storage.valid_slice(2, 5, 5),
  queued: storage.queued_ticket(2),
  complete: storage.complete(2),
  first: storage.first_ticket(1),
}
assert.equal(storageResults.valid64, true)
assert.equal(storageResults.valid65, false)
assert.equal(storageResults.navigate, false)
assert.equal(storageResults.navigateNul, true)

const unicode = (await loadRuntime('unicode-core'))({})
const sample = 'a\0bé中🚀'
const utf16Length = unicode.encode_utf16le(sample)
const utf16Bytes = Array.from(unicode.bytes.slice(0, utf16Length))
const unicodeResults = {
  units: unicode.utf16_units(sample),
  codepoints: unicode.utf8_codepoints(sample),
  unitAt: unicode.utf16_unit_at(sample, 2),
  slice: unicode.utf16_slice(sample, 0, sample.length),
  upper: unicode.to_upper('héllo'),
  lower: unicode.to_lower('ABC'),
  compare: unicode.compare_str('apple', 'banana', 0),
  glob: unicode.glob_match('a*c', 'abbbc'),
  regexCount: unicode.regex_count('a', 'banana'),
  regexFind: unicode.regex_find('[0-9]+', 'x12y345'),
  isLetter: unicode.is_letter(0x4e2d),
  isDigit: unicode.is_digit(53),
  utf16Length,
  utf16Bytes,
  decoded: unicode.decode_utf16le(Uint8Array.from(utf16Bytes)),
}
assert.equal(unicodeResults.units, 7)
assert.equal(unicodeResults.codepoints, 6)

const codec = (await loadRuntime('ws-http-codec'))({})
const encodedSample = codec.url_percent_encode(sample)
const codecResults = {
  encoded: encodedSample,
  decoded: codec.url_percent_decode(encodedSample),
  chunked: codec.http_chunked_encode_bytes('hello', 3),
  workspaceSize: codec.workspace_size(),
  inputBase: codec.input_base(),
  inputSize: codec.input_size(),
  outputBase: codec.output_base(),
  outputSize: codec.output_size(),
  metaLimit: codec.meta_limit(),
}
assert.equal(codecResults.decoded, sample)

const json = (await loadRuntime('json-schema-core'))({})
const jsonResults = {
  valid: json.json_validate('{"a":[1,2,"é中🚀"]}'),
  invalid: json.json_validate('{bad'),
  canonical: json.json_canonical('{"b":1,"a":"é中🚀"}'),
  equal: json.json_equal('{"a":1}', '{ "a" : 1 }'),
  schema: json.json_schema_valid('{"name":"é"}', '{"type":"object","properties":{"name":{"type":"string","minLength":1}},"required":["name"]}'),
  pointer: json.json_pointer_get('{"a":{"b":["x","y"]}}', '/a/b/1'),
  patch: json.json_patch_apply('{"a":1}', '[{"op":"replace","path":"/a","value":2}]'),
  report: json.json_validate_report('{"ok":true}'),
}
assert.equal(jsonResults.valid, true)
assert.equal(jsonResults.invalid, false)

const synthetic = JSON.parse(process.env.BLOOD_SYNTHETIC)
const host = {
  echo_i32: value => value + 7,
  echo_u64: value => value + 1,
  echo_i64: value => value - 3,
  echo_f64: value => value * 1.5 + 0.25,
  echo_bool: value => !value,
  bytes_len: value => value.length,
  mix: (a, s, b, flag) => (a + s.length + b + (flag ? 1 : 0)) >>> 0,
  boom: () => {
    throw new Error('host boom')
  },
  out_echo: value => '[' + value + ']',
  out_mixed: (a, s, b, f, flag) => a + '|' + s + '|' + b + '|' + f + '|' + flag + '|é中🚀',
}
const mod = bloodModule(synthetic.encoded, synthetic.abi)(host)
let trapError = ''
try {
  mod.trap_bytes('z'.repeat(20))
} catch (error) {
  trapError = error.name + ':' + error.message
}
const afterTrap = mod.call_bytes_len('q'.repeat(60))
let boomError = ''
try {
  mod.call_boom('é'.repeat(20))
} catch (error) {
  boomError = error.message
}
const afterBoom = mod.call_bytes_len('w'.repeat(60))
const tiny = bloodModule(synthetic.encoded, { ...synthetic.abi, scratchBytes: 64, outBytes: 128 })(host)
let overflowError = ''
try {
  tiny.call_bytes_len('a'.repeat(65))
} catch (error) {
  overflowError = error.name + ':' + error.message
}
const afterOverflow = tiny.call_bytes_len('b'.repeat(60))
const syntheticResults = {
  i32: [mod.call_echo_i32(-5), mod.call_echo_i32(2147483647)],
  u64: [mod.call_echo_u64(42), mod.call_echo_u64(9007199254740991)],
  i64: [mod.call_echo_i64(-42), mod.call_echo_i64(123456789)],
  f64: [mod.call_echo_f64(1.5), mod.call_echo_f64(-0)],
  bool: [mod.call_echo_bool(true), mod.call_echo_bool(false)],
  bytesLen: [mod.call_bytes_len(''), mod.call_bytes_len('a\0é中🚀'.repeat(20))],
  mix: [mod.call_mix(7, 'é中', -3, true), mod.call_mix(0, '', 0, false)],
  outEcho: [
    mod.call_out_echo('hello'),
    mod.call_out_echo('a\0é中🚀'),
    mod.call_out_echo(''),
  ],
  outMixed: [
    mod.call_out_mixed(7, 'a\0é中🚀', -9, 2.5, true),
    mod.call_out_mixed(-1, 'x', -1, -0.25, false),
  ],
  outLong: mod.call_out_echo('é中🚀'.repeat(40)),
  errors: { trapError, boomError, overflowError },
  recovery: { afterTrap, afterBoom, afterOverflow },
}
assert.equal(syntheticResults.recovery.afterTrap, 60)
assert.equal(syntheticResults.recovery.afterBoom, 60)
assert.equal(syntheticResults.recovery.afterOverflow, 60)
assert.match(syntheticResults.errors.trapError, /unreachable/)
assert.equal(syntheticResults.errors.boomError, 'host boom')
assert.match(syntheticResults.errors.overflowError, /Blood input scratch exceeded 64 bytes/)

process.stdout.write(JSON.stringify({
  codeGenerationAllowed,
  storage: storageResults,
  unicode: unicodeResults,
  codec: codecResults,
  json: jsonResults,
  synthetic: syntheticResults,
}))
`

test('CSP-safe fallback wrappers match compiled wrappers bit-for-bit for numeric, bytes and out:true imports/exports', () => {
  const synthetic = buildSyntheticOutImportModule()
  const runProbe = disallow => {
    const args = []
    if (disallow) args.push('--disallow-code-generation-from-strings')
    args.push('--input-type=module', '-e', CSP_PROBE)
    return spawnSync(process.execPath, args, {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        BLOOD_ROOT: root,
        BLOOD_SYNTHETIC: JSON.stringify(synthetic),
        BLOOD_EXPECT_CODEGEN: disallow ? '0' : '1',
      },
      maxBuffer: 4 * 1024 * 1024,
      timeout: 30000,
    })
  }
  const compiledRun = runProbe(false)
  assert.equal(compiledRun.status, 0, compiledRun.stderr || compiledRun.stdout)
  const fallbackRun = runProbe(true)
  assert.equal(fallbackRun.status, 0, fallbackRun.stderr || fallbackRun.stdout)
  const compiled = JSON.parse(compiledRun.stdout)
  const fallback = JSON.parse(fallbackRun.stdout)
  assert.equal(compiled.codeGenerationAllowed, true)
  assert.equal(fallback.codeGenerationAllowed, false)
  delete compiled.codeGenerationAllowed
  delete fallback.codeGenerationAllowed
  assert.equal(JSON.stringify(fallback), JSON.stringify(compiled))
  assert.deepEqual(fallback, compiled)
  assert.match(compiled.synthetic.outEcho[1], /\0/)
  assert.ok(compiled.synthetic.outLong.length > 0)
})

const RSS_PROBE = String.raw`
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const { default: makeDex } = await import(pathToFileURL(resolve(process.cwd(), 'runtime/wasm/dex.mjs')).href)
assert.equal(typeof makeDex, 'function')
assert.equal(typeof globalThis.gc, 'function')
globalThis.gc()
const before = process.memoryUsage().rss
const dex = makeDex(new Proxy({}, { get: () => () => 0 }))
const immediate = process.memoryUsage().rss
globalThis.gc()
const after = process.memoryUsage().rss
assert.equal(dex.blood, true)
assert.equal(dex.bytes.byteLength, 134217728)
assert.equal(dex.cells.byteLength, 134217728)
assert.equal(dex.bytes.buffer, dex.raw.memory.buffer)
assert.equal(dex.cells.buffer, dex.raw.memory.buffer)
assert.equal(dex.bytes.byteOffset, dex.cells.byteOffset)
process.stdout.write(JSON.stringify({
  before,
  immediate,
  after,
  rssDelta: after - before,
  immediateDelta: immediate - before,
}))
`

test('instantiating dex with its 128 MiB workspace keeps RSS delta below 30 MiB', t => {
  const run = spawnSync(
    process.execPath,
    ['--expose-gc', '--input-type=module', '-e', RSS_PROBE],
    { cwd: root, encoding: 'utf8', maxBuffer: 1024 * 1024, timeout: 30000 },
  )
  assert.equal(run.status, 0, run.stderr || run.stdout)
  const report = JSON.parse(run.stdout)
  t.diagnostic(
    `dex RSS delta ${(report.rssDelta / 1048576).toFixed(2)} MiB ` +
    `(immediate ${(report.immediateDelta / 1048576).toFixed(2)} MiB) for 128 MiB workspace`,
  )
  assert.ok(report.rssDelta >= 0, `dex RSS delta must not be negative: ${report.rssDelta}`)
  assert.ok(
    report.rssDelta < 30 * 1024 * 1024,
    `dex instantiation committed ${(report.rssDelta / 1048576).toFixed(2)} MiB RSS; 128 MiB workspace must stay lazy`,
  )
  assert.ok(
    report.immediateDelta < 30 * 1024 * 1024,
    `dex immediate instantiation committed ${(report.immediateDelta / 1048576).toFixed(2)} MiB RSS`,
  )
})
