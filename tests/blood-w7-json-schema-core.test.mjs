// Wave 7 pure-Blood json-schema-core engine tests.
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeJsonSchemaCore from '../runtime/wasm/json-schema-core.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const pkg = resolve(root, 'blood/json-schema-core')
const core = makeJsonSchemaCore({})
const source = readFileSync(resolve(pkg, 'src/lib.blood'), 'utf8')
const nativeTests = readFileSync(resolve(pkg, 'src/lib_tests.blood'), 'utf8')
const manifest = readFileSync(resolve(pkg, 'package.blood'), 'utf8')
const abi = JSON.parse(readFileSync(resolve(pkg, 'abi.json'), 'utf8'))
const generatedPath = resolve(root, 'runtime/wasm/json-schema-core.mjs')
const generated = readFileSync(generatedPath, 'utf8')

const parse = (value) => JSON.parse(value)
const validateReport = (text) => parse(core.json_validate_report(text))
const pointerGet = (doc, pointer) => parse(core.json_pointer_get(doc, pointer))
const patchApply = (doc, ops) => parse(core.json_patch_apply(JSON.stringify(doc), JSON.stringify(ops)))
const schemaRun = (instance, schema) => parse(core.json_schema_validate(
  typeof instance === 'string' && instance.startsWith('RAW:') ? instance.slice(4) : JSON.stringify(instance),
  typeof schema === 'string' ? schema : JSON.stringify(schema),
))
const schemaValid = (instance, schema) => core.json_schema_valid(
  typeof instance === 'string' && instance.startsWith('RAW:') ? instance.slice(4) : JSON.stringify(instance),
  typeof schema === 'string' ? schema : JSON.stringify(schema),
)

function escapeJcsString(text) {
  let out = '"'
  for (const ch of text) {
    const cp = ch.codePointAt(0)
    if (ch === '"') out += '\\"'
    else if (ch === '\\') out += '\\\\'
    else if (cp === 8) out += '\\b'
    else if (cp === 12) out += '\\f'
    else if (cp === 10) out += '\\n'
    else if (cp === 13) out += '\\r'
    else if (cp === 9) out += '\\t'
    else if (cp < 0x20) out += '\\u00' + cp.toString(16).padStart(2, '0')
    else out += ch
  }
  return out + '"'
}

// Independent JCS reference for parsed JS values: UTF-16 key order and ES6 numbers.
function referenceCanonical(value) {
  if (value === null) return 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') return JSON.stringify(value)
  if (typeof value === 'string') return escapeJcsString(value)
  if (Array.isArray(value)) return '[' + value.map(referenceCanonical).join(',') + ']'
  const keys = Object.keys(value).sort()
  return '{' + keys.map(key => escapeJcsString(key) + ':' + referenceCanonical(value[key])).join(',') + '}'
}

test('json-schema-core is a pure zero-unsafe zero-import Blood Wasm engine', t => {
  for (const file of ['package.blood', 'abi.json', 'src/lib.blood', 'src/lib_tests.blood']) {
    assert.ok(existsSync(resolve(pkg, file)), `missing ${file}`)
  }
  assert.match(manifest, /name:\s*"json-schema-core"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  const combined = source + '\n' + nativeTests
  assert.doesNotMatch(combined, /std\.Unsafe|@unsafe|\bextern\b|\blet\s+mut\b|\bstatic\b|\bneeds\s*\{/)
  assert.equal(abi.name, 'json-schema-core')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.equal(abi.ws, null)
  assert.deepEqual(abi.imports, [])
  assert.ok(abi.scratchBytes >= 1024 * 1024)
  assert.ok(abi.outBytes >= 1024 * 1024)

  const exported = [...source.matchAll(/@export\("([^"]+)"\)/g)].map(match => match[1])
  assert.equal(exported.length, abi.exports.length)
  assert.equal(exported.length, 10)
  for (const name of exported) {
    assert.ok(abi.exports.some(spec => spec.name === name), `ABI missing ${name}`)
  }
  for (const name of [
    'json_validate', 'json_validate_report', 'json_canonical',
    'json_pointer_get', 'json_pointer_has', 'json_patch_apply',
    'json_schema_validate', 'json_schema_valid', 'json_equal',
  ]) {
    assert.ok(exported.includes(name), `missing engine export ${name}`)
  }
  const nativeCount = (nativeTests.match(/^test "/gm) ?? []).length
  assert.ok(nativeCount >= 16, `expected at least 16 native tests, got ${nativeCount}`)

  assert.match(generated, /^\/\/ Generated from blood\/json-schema-core\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /bloodModule\('/)
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"opt":"[sz]"/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)[1]
  const binary = Buffer.from(encoded, 'base64')
  const module = new WebAssembly.Module(binary)
  assert.deepEqual(WebAssembly.Module.imports(module), [])
  const wasmExports = new Set(WebAssembly.Module.exports(module).filter(e => e.kind === 'function').map(e => e.name))
  for (const spec of abi.exports) assert.ok(wasmExports.has(spec.wasm ?? spec.name), `missing Wasm export ${spec.name}`)
  assert.ok(binary.length > 0 && binary.length < 512 * 1024, `unexpected Wasm size ${binary.length}`)
  assert.equal(core.blood, true)
  assert.ok(core.raw && typeof core.raw === 'object')
  for (const spec of abi.exports) {
    assert.equal(typeof core[spec.name], 'function', `missing Wasm binding ${spec.name}`)
  }
  t.diagnostic(`json-schema-core.wasm ${binary.length} bytes, ${abi.exports.length} exports, ${nativeCount} native tests`)
})

test('strict JSON validation accepts RFC 8259 values and rejects malformed input', () => {
  const valid = [
    '{}', '[]', '""', '"text"', 'true', 'false', 'null', '-0', '0', '1.5e-3',
    '[1,true,null,"x",{"a":[]}]', ' \t\r\n 123 \n', '"\\u0000"',
    '"\\uD834\\uDD1E"', '"€😀"', '{"a":1,"a":2}', '1e308', '5e-324',
    '{"nested":{"a":[{"b":false}]}}',
  ]
  for (const input of valid) {
    assert.equal(core.json_validate(input), true, `should accept ${JSON.stringify(input)}`)
  }
  const validBytes = [
    Buffer.from([0x22, 0xF0, 0x9F, 0x98, 0x80, 0x22]),
    Buffer.from([0x22, 0xEF, 0xBB, 0xBF, 0x22]),
  ]
  for (const bytes of validBytes) assert.equal(core.json_validate(bytes), true)

  const invalid = [
    '', '   ', '{', '}', '[', ']', '[1,]', '{"a":1,}', '{"a"}', '{"a":}',
    '{"a":1 "b":2}', '[1 2]', '{a:1}', "{'a':1}", '"unterminated',
    '"a\nb"', '"a\tb"', '"\\x"', '"\\u12"', '"\\u12G4"', '"\\uD834"',
    '"\\uDD1E"', '"\\uD834\\u0041"', '01', '-01', '+1', '.5', '1.', '1e',
    '1e+', 'NaN', 'Infinity', '-Infinity', 'undefined', 'tru', 'fals', 'nul',
    'truefalse', '{"a":1} extra', '\uFEFF{}', '\f', '\v',
    '1e309', '-1e309', '['.repeat(300) + ']'.repeat(300),
  ]
  for (const input of invalid) {
    assert.equal(core.json_validate(input), false, `should reject ${JSON.stringify(input).slice(0, 80)}`)
  }
  const invalidBytes = [
    [34, 192, 175, 34], // overlong UTF-8
    [34, 237, 160, 128, 34], // UTF-8 encoded surrogate
    [34, 244, 144, 128, 128, 34], // > U+10FFFF
    [34, 128, 34], // lone continuation
    [255],
  ]
  for (const bytes of invalidBytes) {
    assert.equal(core.json_validate(Uint8Array.from(bytes)), false, `should reject bytes ${bytes}`)
  }
})

test('strict JSON diagnostics report exact byte offset line and column', () => {
  assert.deepEqual(validateReport('{"ok":true}'), { ok: true, valid: true })
  assert.equal(core.json_error('{"ok":true}'), '{"ok":true,"valid":true}')

  const cases = [
    ['{\n  "a": 01\n}', 'invalid_number', 10, 2, 9],
    ['{\n  "a": 1,\n  "b": tru\n}', 'invalid_literal', 22, 3, 11],
    ['{"😀": 1, "b": trux}', 'invalid_literal', 20, 1, 18],
    ['[\r\n  1,\r\n  2x\r\n]', 'expected_separator', 12, 3, 4],
    ['{\n  "a": "ok"\n}\n trailing', 'trailing_characters', 17, 4, 2],
    ['{\n  "a": "é😀"\n  "b": 2\n}', 'expected_separator', 20, 3, 3],
    ['1e309', 'number_out_of_range', 0, 1, 1],
    ['  \n ', 'unexpected_end', 4, 2, 2],
    ['\uFEFF{}', 'unexpected_token', 0, 1, 1],
  ]
  for (const [input, error, byte, line, col] of cases) {
    const report = validateReport(input)
    assert.equal(report.ok, false)
    assert.equal(report.valid, false)
    assert.equal(report.error, error, `error for ${JSON.stringify(input)}`)
    assert.equal(report.byte, byte, `byte for ${JSON.stringify(input)}`)
    assert.equal(report.offset, byte)
    assert.equal(report.line, line, `line for ${JSON.stringify(input)}`)
    assert.equal(report.col, col, `col for ${JSON.stringify(input)}`)
    assert.equal(typeof report.message, 'string')
    assert.ok(report.message.length > 0)
  }
  assert.equal(core.json_error('[1,]'), core.json_validate_report('[1,]'))

  const byteReport = validateReport(Uint8Array.from([34, 192, 175, 34]))
  assert.equal(byteReport.error, 'invalid_utf8')
  assert.equal(byteReport.byte, 1)
  assert.equal(byteReport.line, 1)
  assert.equal(byteReport.col, 2)
})

test('RFC 8785 canonical JSON matches JCS escaping numbers and RFC sample', () => {
  const rfcSample = `{
  "numbers": [333333333.33333329, 1E30, 4.50, 2e-3, 0.000000000000000000000000001],
  "string": "\\u20ac$\\u000F\\nA'B\\"\\\\\\\\\\"/",
  "literals": [null, true, false]
}`
  const expectedSample = "{\"literals\":[null,true,false],\"numbers\":[333333333.3333333,1e+30,4.5,0.002,1e-27],\"string\":\"€$\\u000f\\nA'B\\\"\\\\\\\\\\\"/\"}"
  assert.equal(core.json_canonical(rfcSample), expectedSample)
  assert.equal(referenceCanonical(JSON.parse(rfcSample)), expectedSample)

  assert.equal(core.json_canonical('{"b":1,"a":"\\u20ac"}'), '{"a":"€","b":1}')
  assert.equal(core.json_canonical('{"a":1,"a":2,"b":null}'), '{"a":2,"b":null}')
  assert.equal(
    core.json_canonical('"\\u001F\\b\\f\\n\\r\\t\\/\\"\\\\"'),
    '"\\u001f\\b\\f\\n\\r\\t/\\"\\\\"',
  )
  assert.equal(core.json_canonical('"\\uD83D\\uDE00"'), '"😀"')
  assert.equal(core.json_canonical(' {\n  "x" : [ 1 , 2 ] \n}\n'), '{"x":[1,2]}')
  assert.equal(core.json_canonical('-0'), '0')
  assert.equal(core.json_canonical('1.0'), '1')

  const bad = parse(core.json_canonical('{"a":}'))
  assert.equal(bad.ok, false)
  assert.equal(bad.error, 'unexpected_token')
  assert.equal(bad.line, 1)
  assert.equal(bad.col, 6)

  const numberCases = [
    ['0', '0'], ['-0', '0'], ['1.0', '1'], ['-1', '-1'], ['1.5', '1.5'],
    ['0.1', '0.1'], ['0.000001', '0.000001'], ['1e-7', '1e-7'],
    ['333333333.33333329', '333333333.3333333'], ['1E30', '1e+30'], ['4.50', '4.5'],
    ['2e-3', '0.002'], ['1e20', '100000000000000000000'], ['1e21', '1e+21'],
    ['12345678901234567890', '12345678901234567000'],
    ['9007199254740993', '9007199254740992'],
    ['5e-324', '5e-324'], ['1.7976931348623157e308', '1.7976931348623157e+308'],
    ['100', '100'], ['1.2e-7', '1.2e-7'], ['1e-27', '1e-27'],
  ]
  for (const [input, expected] of numberCases) {
    assert.equal(core.json_canonical(input), expected, `canonical number ${input}`)
    assert.equal(core.json_canonical(input), JSON.stringify(Number(input)))
  }
})

test('RFC 8785 canonical JSON sorts keys in UTF-16 code unit order', () => {
  const input = '{"\\uE000":1,"\\uD83D\\uDE00":2,"\\uD7FF":3,"\\uD800\\uDC00":4,"\\uFFFF":5,"a":6,"":7,"a\\u0000":8,"a":9}'
  const parsed = JSON.parse(input)
  // Duplicate "a" collapses last-wins in JSON.parse and in the engine.
  const out = core.json_canonical(input)
  assert.equal(out, referenceCanonical(parsed))
  assert.deepEqual(Object.keys(JSON.parse(out)), ['', 'a', 'a\u0000', '\uD7FF', '\u{10000}', '\u{1F600}', '\uE000', '\uFFFF'])
  assert.equal(
    core.json_canonical('{"\\uE000":1,"\\uD83D\\uDE00":2,"a":3}'),
    '{"a":3,"😀":2,"":1}',
  )
})

test('canonical JSON round-trips and matches the reference on seeded random documents', () => {
  let state = 0x12345678
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x100000000
  }
  const keys = ['a', 'b', '', '\u0000', '\u001f', 'é', '€', '\uE000', '\uFFFF', '😀', '\u{10000}', 'a/b', '~', 'q"', 's\\', '\n', ' ']
  const numbers = [0, -0, 1, -1, 1.5, -123.456, 1e-7, 1e21, 1e20, 5e-324, 333333333.33333329, 9007199254740993]
  function randomValue(depth) {
    const r = next()
    if (depth > 3 || r < 0.45) {
      const t = Math.floor(next() * 4)
      if (t === 0) return null
      if (t === 1) return next() < 0.5
      if (t === 2) return numbers[Math.floor(next() * numbers.length)]
      return keys[Math.floor(next() * keys.length)]
    }
    if (r < 0.7) return Array.from({ length: Math.floor(next() * 4) }, () => randomValue(depth + 1))
    const obj = {}
    const count = Math.floor(next() * 5)
    for (let i = 0; i < count; i++) obj[keys[Math.floor(next() * keys.length)]] = randomValue(depth + 1)
    return obj
  }
  for (let i = 0; i < 80; i++) {
    const value = randomValue(0)
    const text = JSON.stringify(value)
    const expected = referenceCanonical(JSON.parse(text))
    const canonical = core.json_canonical(text)
    assert.equal(canonical, expected)
    assert.equal(core.json_validate(text), true)
    assert.equal(core.json_canonical(canonical), canonical)
    assert.equal(core.json_equal(text, canonical), true)
  }
  for (let i = 0; i < 80; i++) {
    const factor = next() * 2 - 1
    const exponent = Math.floor(next() * 600) - 300
    const value = factor * 10 ** exponent
    if (!Number.isFinite(value)) continue
    assert.equal(core.json_canonical(JSON.stringify(value)), JSON.stringify(value))
  }
})

test('RFC 6901 JSON Pointer resolves escapes indexes root and failures', () => {
  const doc = {
    foo: ['bar', 'baz'],
    '': 0,
    'a/b': 1,
    'c%d': 2,
    'e^f': 3,
    'g|h': 4,
    'i\\j': 5,
    'k"l': 6,
    ' ': 7,
    'm~n': 8,
    nested: { nil: null },
    '😀': 'emoji',
  }
  const text = JSON.stringify(doc)
  const references = [
    ['', doc],
    ['/foo', ['bar', 'baz']],
    ['/foo/0', 'bar'],
    ['/foo/1', 'baz'],
    ['/', 0],
    ['/a~1b', 1],
    ['/c%d', 2],
    ['/e^f', 3],
    ['/g|h', 4],
    ['/i\\j', 5],
    ['/k"l', 6],
    ['/ ', 7],
    ['/m~0n', 8],
    ['/nested/nil', null],
    ['/😀', 'emoji'],
    ['/a~01b', undefined],
  ]
  for (const [pointer, expected] of references) {
    const result = pointerGet(text, pointer)
    if (expected === undefined) {
      assert.deepEqual(result, { ok: true, found: false })
      assert.equal(core.json_pointer_has(text, pointer), false)
      continue
    }
    assert.equal(result.ok, true, `ok for ${pointer}`)
    assert.equal(result.found, true, `found for ${pointer}`)
    assert.deepEqual(result.value, expected, `value for ${pointer}`)
    assert.equal(core.json_pointer_has(text, pointer), true, `has for ${pointer}`)
  }
  assert.equal(core.json_pointer_has(text, ''), true)
  assert.equal(pointerGet('"scalar"', '').value, 'scalar')
  assert.equal(core.json_pointer_has('"scalar"', ''), true)

  for (const pointer of ['/foo/2', '/foo/3', '/foo/-', '/missing', '/nested/missing', '/foo/999999999999999999999999']) {
    const result = pointerGet(text, pointer)
    if (pointer.includes('999999')) {
      assert.equal(result.found, false)
    } else {
      assert.equal(result.ok, true)
      assert.equal(result.found, false)
    }
    assert.equal(core.json_pointer_has(text, pointer), false)
  }
  for (const pointer of ['/foo/01', '/foo/00', '/foo/-1', '/foo/+1']) {
    const result = pointerGet(text, pointer)
    assert.equal(result.ok, false)
    assert.equal(result.found, false)
    assert.equal(result.error, 'invalid_array_index')
    assert.equal(core.json_pointer_has(text, pointer), false)
  }
  for (const pointer of ['foo', '/a~2b', '/a~', '#/foo', '/foo/~2']) {
    const result = pointerGet(text, pointer)
    assert.equal(result.ok, false)
    assert.equal(result.found, false)
    assert.equal(result.error, 'invalid_pointer', `pointer ${pointer}`)
    assert.equal(core.json_pointer_has(text, pointer), false)
  }
  // Raw JSON Pointer tokens are not percent-decoded.
  assert.equal(pointerGet('{"c%d":2,"a b":1}', '/c%d').value, 2)
  assert.equal(pointerGet('{"c%d":2,"a b":1}', '/c%25d').found, false)
  assert.equal(pointerGet('{"c%d":2,"a b":1}', '/a%20b').found, false)
  assert.equal(pointerGet('{"c%d":2,"a b":1}', '/a b').value, 1)

  const badDoc = pointerGet('{bad', '/a')
  assert.equal(badDoc.ok, false)
  assert.equal(badDoc.found, false)
  assert.equal(badDoc.error, 'expected_property_name')
  assert.equal(badDoc.line, 1)
  assert.equal(badDoc.col, 2)
  assert.equal(core.json_pointer_has('{bad', '/a'), false)
})

test('RFC 6902 JSON Patch applies add remove replace move copy and test', () => {
  assert.deepEqual(patchApply({ foo: 'bar' }, [{ op: 'add', path: '/baz', value: 'qux' }]), {
    ok: true, result: { baz: 'qux', foo: 'bar' },
  })
  assert.deepEqual(patchApply({ foo: ['bar', 'baz'] }, [{ op: 'add', path: '/foo/1', value: 'qux' }]), {
    ok: true, result: { foo: ['bar', 'qux', 'baz'] },
  })
  assert.deepEqual(patchApply({ baz: 'qux', foo: 'bar' }, [{ op: 'remove', path: '/baz' }]), {
    ok: true, result: { foo: 'bar' },
  })
  assert.deepEqual(patchApply({ foo: ['bar', 'baz'] }, [{ op: 'remove', path: '/foo/1' }]), {
    ok: true, result: { foo: ['bar'] },
  })
  assert.deepEqual(patchApply({ baz: 'qux', foo: 'bar' }, [{ op: 'replace', path: '/baz', value: 'boo' }]), {
    ok: true, result: { baz: 'boo', foo: 'bar' },
  })
  assert.deepEqual(patchApply(
    { foo: { bar: 'baz', waldo: 'fred' }, qux: { corge: 'grault' } },
    [{ op: 'move', from: '/foo/waldo', path: '/qux/thud' }],
  ), {
    ok: true,
    result: { foo: { bar: 'baz' }, qux: { corge: 'grault', thud: 'fred' } },
  })
  assert.deepEqual(patchApply({ foo: ['all', 'grass', 'cows', 'eat'] }, [
    { op: 'move', from: '/foo/1', path: '/foo/3' },
  ]), { ok: true, result: { foo: ['all', 'cows', 'eat', 'grass'] } })
  assert.deepEqual(patchApply({ foo: 'bar' }, [
    { op: 'test', path: '/foo', value: 'bar' },
  ]), { ok: true, result: { foo: 'bar' } })
  assert.deepEqual(patchApply({ foo: 'bar' }, [
    { op: 'add', path: '/child', value: { grandchild: {} } },
  ]), { ok: true, result: { child: { grandchild: {} }, foo: 'bar' } })
  assert.deepEqual(patchApply({ foo: 'bar' }, [
    { op: 'add', path: '/baz', value: 'qux', xyz: 123 },
  ]), { ok: true, result: { baz: 'qux', foo: 'bar' } })

  // Add replaces an existing object member.
  assert.deepEqual(patchApply({ a: 1 }, [{ op: 'add', path: '/a', value: 2 }]), {
    ok: true, result: { a: 2 },
  })
  // Array add insertion, append at length, and "-" append.
  assert.deepEqual(patchApply([1, 2], [
    { op: 'add', path: '/0', value: 0 },
    { op: 'add', path: '/3', value: 3 },
    { op: 'add', path: '/-', value: 4 },
  ]), { ok: true, result: [0, 1, 2, 3, 4] })
  // Root add/replace and test.
  assert.deepEqual(patchApply({ a: 1 }, [{ op: 'replace', path: '', value: [1, 2] }]), {
    ok: true, result: [1, 2],
  })
  assert.deepEqual(patchApply([1], [{ op: 'add', path: '', value: { a: 1 } }]), {
    ok: true, result: { a: 1 },
  })
  assert.deepEqual(patchApply({ a: 1 }, [{ op: 'test', path: '', value: { a: 1 } }]), {
    ok: true, result: { a: 1 },
  })
  // Move same path is a no-op and deep copy is independent of later writes.
  assert.deepEqual(patchApply({ a: { b: 1 } }, [
    { op: 'move', from: '/a', path: '/a' },
    { op: 'copy', from: '/a', path: '/c' },
    { op: 'replace', path: '/c/b', value: 9 },
  ]), { ok: true, result: { a: { b: 1 }, c: { b: 9 } } })
  // Move a child up to the root document.
  assert.deepEqual(patchApply({ a: { b: 1 }, c: 2 }, [{ op: 'move', from: '/a', path: '' }]), {
    ok: true, result: { b: 1 },
  })
  // Escaped pointer tokens in operation paths.
  assert.deepEqual(patchApply({ 'a/b': { '~k': null } }, [
    { op: 'replace', path: '/a~1b/~0k', value: 'ok' },
  ]), { ok: true, result: { 'a/b': { '~k': 'ok' } } })

  // Test equality is structural and numeric.
  assert.deepEqual(patchApply({ a: { x: 1, y: [true] } }, [
    { op: 'test', path: '/a', value: { y: [true], x: 1.0 } },
  ]).ok, true)
  assert.equal(patchApply({ a: 0 }, [{ op: 'test', path: '/a', value: -0 }]).ok, true)
  assert.equal(patchApply({ a: 'a' }, [{ op: 'test', path: '/a', value: '\u0061' }]).ok, true)
})

test('RFC 6902 JSON Patch failures are atomic with operation indexes', () => {
  const failed = patchApply({ a: 1 }, [
    { op: 'replace', path: '/a', value: 2 },
    { op: 'test', path: '/a', value: 1 },
    { op: 'add', path: '/x', value: 3 },
  ])
  assert.equal(failed.ok, false)
  assert.equal(failed.error, 'test_failed')
  assert.equal(failed.index, 1)
  assert.equal(failed.op, 'test')
  assert.equal('result' in failed, false)

  assert.deepEqual(patchApply({ a: 1 }, [{ op: 'remove', path: '/missing' }]), {
    ok: false, error: 'path_not_found', index: 0, op: 'remove',
  })
  assert.equal(patchApply({ a: { b: 1 } }, [{ op: 'move', from: '/a', path: '/a/b' }]).error, 'move_into_child')
  assert.equal(patchApply({ a: 1 }, [{ op: 'copy', from: '/missing', path: '/b' }]).error, 'path_not_found')
  assert.equal(patchApply({ a: 1 }, [{ op: 'copy', from: '/a', path: '/b' }]).result.b, 1)
  assert.equal(patchApply({ a: [1] }, [{ op: 'replace', path: '/a/1', value: 2 }]).error, 'array_index_out_of_range')
  assert.equal(patchApply({ a: [1] }, [{ op: 'add', path: '/a/2', value: 2 }]).error, 'array_index_out_of_range')
  assert.equal(patchApply({ a: [1] }, [{ op: 'add', path: '/a/01', value: 2 }]).error, 'invalid_array_index')
  assert.equal(patchApply({ a: 1 }, [{ op: 'remove', path: '' }]).error, 'cannot_remove_root')
  assert.equal(patchApply({ a: 1 }, [{ op: 'add', path: '/b', value: 2 }]).ok, true)
  assert.equal(patchApply({ a: 1 }, [{ op: 'add', path: '/b' }]).error, 'missing_value')
  assert.equal(patchApply({ a: 1 }, [{ op: 'replace', path: '/a' }]).error, 'missing_value')
  assert.equal(patchApply({ a: 1 }, [{ op: 'test', path: '/a' }]).error, 'missing_value')
  assert.equal(patchApply({ a: 1 }, [{ op: 'add', path: '/b', value: null }]).result.b, null)
  assert.equal(patchApply({ a: 1 }, [{ op: 'add', path: 'bad', value: 1 }]).error, 'invalid_pointer')
  assert.equal(patchApply({ a: 1 }, [{ op: 'test', path: '/b', value: 1 }]).error, 'test_failed')
  assert.equal(patchApply({ a: 1 }, [{ op: 'bogus', path: '/a' }]).error, 'unknown_operation')
  assert.equal(patchApply({ a: 1 }, [{ path: '/a' }]).error, 'missing_op')
  assert.equal(patchApply({ a: 1 }, [{ op: 'add', value: 1 }]).error, 'missing_path')
  assert.equal(patchApply({ a: 1 }, [{ op: 'move', path: '/b' }]).error, 'missing_from')
  assert.equal(patchApply({ a: 1 }, [{ op: 'copy', from: 'bad', path: '/b' }]).error, 'invalid_pointer')
  assert.equal(patchApply({ a: 1 }, ['not-an-object']).error, 'operation_not_object')
  assert.equal(patchApply({ a: 1 }, {}).error, 'patch_not_array')

  const docParse = parse(core.json_patch_apply('{bad', '[]'))
  assert.equal(docParse.ok, false)
  assert.equal(docParse.error, 'invalid_document_json')
  assert.equal(docParse.line, 1)
  assert.equal(docParse.col, 2)
  const patchParse = parse(core.json_patch_apply('{}', '[bad'))
  assert.equal(patchParse.ok, false)
  assert.equal(patchParse.error, 'invalid_patch_json')
  assert.equal(patchParse.parseError, 'unexpected_token')
  assert.equal(patchParse.byte, 1)
})

test('JSON Schema Draft-07 validates types required properties and additionalProperties', () => {
  assert.deepEqual(schemaRun(null, { type: 'null' }), { valid: true, errors: [] })
  assert.equal(schemaValid(true, { type: 'boolean' }), true)
  assert.equal(schemaValid(false, { type: 'boolean' }), true)
  assert.equal(schemaValid('x', { type: 'string' }), true)
  assert.equal(schemaValid([], { type: 'array' }), true)
  assert.equal(schemaValid({}, { type: 'object' }), true)
  assert.equal(schemaValid(1, { type: 'number' }), true)
  assert.equal(schemaValid(1, { type: 'integer' }), true)
  assert.equal(schemaValid('RAW:1.0', { type: 'integer' }), true)
  assert.equal(schemaValid(1.5, { type: 'integer' }), false)
  assert.equal(schemaValid('1', { type: 'integer' }), false)
  assert.equal(schemaValid(null, { type: 'integer' }), false)
  assert.equal(schemaValid(5, { type: ['string', 'integer'] }), true)
  assert.equal(schemaValid(5.5, { type: ['string', 'integer'] }), false)

  const objectSchema = {
    type: 'object',
    required: ['name', 'age'],
    properties: {
      name: { type: 'string', minLength: 2 },
      age: { type: 'integer', minimum: 0, maximum: 120 },
    },
    additionalProperties: false,
  }
  assert.deepEqual(schemaRun({ name: 'Ada', age: 36 }, objectSchema), { valid: true, errors: [] })
  const extra = schemaRun({ name: 'Ada', age: 36, extra: 1 }, objectSchema)
  assert.equal(extra.valid, false)
  assert.ok(extra.errors.some(e => e.keyword === 'additionalProperties' && e.path === '/extra'))
  const badProps = schemaRun({ name: 'A', age: 1.5 }, objectSchema)
  assert.equal(badProps.valid, false)
  assert.ok(badProps.errors.some(e => e.keyword === 'minLength' && e.path === '/name'))
  assert.ok(badProps.errors.some(e => e.keyword === 'type' && e.path === '/age'))
  const missing = schemaRun({ name: 'Ada' }, objectSchema)
  assert.equal(missing.valid, false)
  assert.ok(missing.errors.some(e => e.keyword === 'required'))
  // required/properties/additionalProperties only apply to objects.
  assert.equal(schemaValid([1, 2], { required: ['a'], properties: { a: { type: 'string' } }, additionalProperties: false }), true)
  // additionalProperties schema applies only to undeclared properties.
  const addSchema = { properties: { a: { type: 'string' } }, additionalProperties: { type: 'number' } }
  assert.equal(schemaValid({ a: 'x', b: 1 }, addSchema), true)
  const addBad = schemaRun({ a: 'x', b: 'no' }, addSchema)
  assert.ok(addBad.errors.some(e => e.path === '/b' && e.keyword === 'type'))
  assert.equal(schemaValid({ a: 'x', b: 'y' }, { properties: { a: { type: 'string' } }, additionalProperties: true }), true)
  // Declared property with false schema fails on that branch, not additionalProperties.
  const falseProp = schemaRun({ a: 1 }, { properties: { a: false }, additionalProperties: false })
  assert.equal(falseProp.valid, false)
  assert.ok(falseProp.errors.every(e => e.path === '/a'))
})

test('JSON Schema validates arrays items tuples enums consts bounds and combinators', () => {
  const itemsSchema = { type: 'array', items: { type: 'number' }, minItems: 1, maxItems: 2 }
  assert.deepEqual(schemaRun([1, 2.5], itemsSchema), { valid: true, errors: [] })
  const badItems = schemaRun([1, 'x', 3], itemsSchema)
  assert.equal(badItems.valid, false)
  assert.ok(badItems.errors.some(e => e.path === '/1' && e.keyword === 'type'))
  assert.ok(badItems.errors.some(e => e.keyword === 'maxItems'))
  assert.equal(schemaValid([], { minItems: 1 }), false)
  assert.equal(schemaValid([1, 2], { minItems: 2, maxItems: 2 }), true)
  assert.equal(schemaValid('not-array', { items: false, minItems: 1, maxItems: 0 }), true)

  const tupleSchema = { items: [{ type: 'string' }, { type: 'integer' }], additionalItems: false }
  assert.equal(schemaValid(['a', 2], tupleSchema), true)
  const tupleBad = schemaRun(['a', 2, true], tupleSchema)
  assert.ok(tupleBad.errors.some(e => e.path === '/2' && e.keyword === 'additionalItems'))
  assert.equal(schemaValid(['a', 2, true], { items: [{ type: 'string' }] }), true)
  assert.ok(schemaRun([1, 2, 'x'], { items: [{ type: 'string' }], additionalItems: { type: 'number' } }).errors.some(e => e.path === '/2'))
  assert.equal(schemaValid([], { items: false }), true)
  assert.equal(schemaValid([1], { items: false }), false)

  assert.equal(schemaValid({ b: 2, a: 1 }, { enum: [{ a: 1, b: 2 }, [1, 2]] }), true)
  assert.equal(schemaValid({ a: 3, b: 2 }, { enum: [{ a: 1, b: 2 }] }), false)
  assert.equal(schemaValid('RAW:1.0', { enum: [1] }), true)
  assert.equal(schemaValid(-0, { const: 0 }), true)
  assert.equal(schemaValid(null, { const: null }), true)
  assert.equal(schemaValid(false, { const: false }), true)
  assert.equal(schemaValid({ a: 1 }, { const: { a: 1 } }), true)
  assert.equal(schemaValid({ a: 2 }, { const: { a: 1 } }), false)

  assert.equal(schemaValid(5, { minimum: 5, maximum: 5 }), true)
  assert.equal(schemaValid(4.99, { minimum: 5 }), false)
  assert.equal(schemaValid(5.01, { maximum: 5 }), false)
  assert.equal(schemaValid(-10, { minimum: -20, maximum: -5 }), true)
  assert.equal(schemaValid('5', { minimum: 10 }), true)

  const lengthSchema = { type: 'string', minLength: 2, maxLength: 2 }
  assert.equal(schemaValid('😀a', lengthSchema), true)
  assert.equal(schemaValid('RAW:"\\uD83D\\uDE00a"', lengthSchema), true)
  assert.equal(schemaValid('😀', lengthSchema), false)
  assert.equal(schemaValid('e\u0301', lengthSchema), true)
  assert.equal(schemaValid('abc', lengthSchema), false)

  assert.equal(schemaValid(3, { anyOf: [{ type: 'string' }, { type: 'number' }] }), true)
  assert.equal(schemaValid(true, { anyOf: [{ type: 'string' }, { type: 'number' }] }), false)
  assert.equal(schemaValid(3, { oneOf: [{ type: 'number' }, { minimum: 0 }] }), false)
  assert.equal(schemaValid(-1, { oneOf: [{ type: 'number' }, { minimum: 0 }] }), true)
  assert.equal(schemaValid(3, { allOf: [{ type: 'number' }, { minimum: 4 }] }), false)
  assert.equal(schemaValid(3, { allOf: [{ type: 'number' }, { maximum: 4 }] }), true)
  assert.equal(schemaValid(1, { allOf: [true, { anyOf: [false, { const: 1 }] }] }), true)
  assert.equal(schemaValid(1, true), true)
  assert.equal(schemaValid(1, false), false)
  assert.ok(schemaRun(1, false).errors.some(e => e.keyword === 'false'))
  assert.ok(schemaRun(false, { oneOf: [{ type: 'boolean' }, { const: false }] }).errors.some(e => e.keyword === 'oneOf'))

  const nested = schemaRun({ a: [{ b: 'x' }] }, {
    properties: { a: { items: { properties: { b: { type: 'number' } } } } },
  })
  assert.equal(nested.valid, false)
  assert.ok(nested.errors.some(e => e.path === '/a/0/b' && e.keyword === 'type'))
  const escapedPath = schemaRun({ 'a/b': { 'm~n': 1 } }, {
    properties: { 'a/b': { properties: { 'm~n': { type: 'string' } } } },
  })
  assert.ok(escapedPath.errors.some(e => e.path === '/a~1b/m~0n' && e.keyword === 'type'))
})

test('JSON Schema reports parse errors cleanly for invalid instance or schema JSON', () => {
  const badInst = parse(core.json_schema_validate('{bad', '{}'))
  assert.equal(badInst.valid, false)
  assert.equal(badInst.ok, false)
  assert.equal(badInst.error, 'expected_property_name')
  assert.equal(badInst.byte, 1)
  assert.equal(badInst.line, 1)
  assert.equal(badInst.col, 2)
  assert.equal(badInst.errors[0].keyword, '$parse')
  const badSchema = parse(core.json_schema_validate('{}', '{bad'))
  assert.equal(badSchema.valid, false)
  assert.equal(badSchema.errors[0].keyword, '$parse')
  assert.equal(badSchema.col, 2)
  assert.equal(core.json_schema_valid('{bad', '{}'), false)
  assert.equal(core.json_schema_valid('{}', '{bad'), false)
  const nonSchema = schemaRun(1, '[]')
  assert.equal(nonSchema.valid, false)
  assert.equal(nonSchema.errors[0].keyword, '$schema')
})

test('validates Web Sim real package.json and every blood/*/abi.json', t => {
  const packagePath = resolve(root, 'package.json')
  const packageText = readFileSync(packagePath, 'utf8')
  const packageValue = JSON.parse(packageText)
  assert.equal(core.json_validate(packageText), true)
  assert.deepEqual(validateReport(packageText), { ok: true, valid: true })
  const packageCanonical = core.json_canonical(packageText)
  assert.equal(packageCanonical, referenceCanonical(packageValue))
  assert.equal(core.json_canonical(packageCanonical), packageCanonical)
  assert.deepEqual(JSON.parse(packageCanonical), packageValue)

  const packageSchema = {
    type: 'object',
    required: ['name', 'version', 'scripts', 'dependencies', 'devDependencies'],
    additionalProperties: false,
    properties: {
      name: { type: 'string', minLength: 1 },
      version: { type: 'string', minLength: 1 },
      description: { type: 'string' },
      license: { type: 'string' },
      repository: { type: 'string' },
      homepage: { type: 'string' },
      private: { type: 'boolean' },
      type: { enum: ['module', 'commonjs'] },
      imports: { type: 'object', additionalProperties: { type: 'object' } },
      engines: {
        type: 'object',
        required: ['node'],
        additionalProperties: false,
        properties: { node: { type: 'string' } },
      },
      scripts: { type: 'object', additionalProperties: { type: 'string' } },
      dependencies: { type: 'object', additionalProperties: { type: 'string' } },
      devDependencies: { type: 'object', additionalProperties: { type: 'string' } },
      bin: { type: 'object', additionalProperties: { type: 'string' } },
    },
  }
  assert.deepEqual(parse(core.json_schema_validate(packageText, JSON.stringify(packageSchema))), {
    valid: true, errors: [],
  })
  assert.equal(schemaValid(packageValue, packageSchema), true)
  const brokenPackage = { ...packageValue }
  delete brokenPackage.name
  const broken = schemaRun(brokenPackage, packageSchema)
  assert.equal(broken.valid, false)
  assert.ok(broken.errors.some(e => e.keyword === 'required'))

  assert.equal(pointerGet(packageText, '/name').value, 'web-sim')
  assert.equal(pointerGet(packageText, '/version').value, packageValue.version)
  assert.equal(pointerGet(packageText, '/private').value, true)
  assert.equal(pointerGet(packageText, '/scripts/build').value, packageValue.scripts.build)
  assert.equal(core.json_pointer_has(packageText, '/dependencies/zod'), true)
  assert.equal(core.json_pointer_has(packageText, '/dependencies/missing'), false)

  const abiSchema = {
    type: 'object',
    required: ['name', 'exports'],
    properties: {
      name: { type: 'string', minLength: 1 },
      imports: {
        type: 'array',
        items: { type: 'object', required: ['name'], properties: { name: { type: 'string' } } },
      },
      exports: {
        type: 'array',
        items: {
          type: 'object',
          required: ['name', 'params', 'ret'],
          properties: {
            name: { type: 'string' },
            params: { type: 'array', items: { type: 'string' } },
            ret: { type: 'string' },
          },
        },
      },
      ws: {
        anyOf: [
          { type: 'null' },
          {
            type: 'object',
            required: ['kind', 'count'],
            properties: {
              kind: { enum: ['bytes', 'cells'] },
              count: { type: 'integer', minimum: 0 },
            },
          },
        ],
      },
      scratchBytes: { type: 'integer', minimum: 0 },
      outBytes: { type: 'integer', minimum: 0 },
      opt: { enum: ['0', '1', '2', '3', 's', 'z'] },
    },
  }

  const abiPaths = readdirSync(resolve(root, 'blood'))
    .filter(name => existsSync(resolve(root, 'blood', name, 'abi.json')))
    .map(name => `blood/${name}/abi.json`)
    .sort()
  assert.ok(abiPaths.length >= 100, `expected many abi files, found ${abiPaths.length}`)
  assert.ok(abiPaths.includes('blood/json-schema-core/abi.json'))
  for (const rel of abiPaths) {
    const text = readFileSync(resolve(root, rel), 'utf8')
    const value = JSON.parse(text)
    assert.equal(core.json_validate(text), true, `${rel} validate`)
    assert.deepEqual(validateReport(text), { ok: true, valid: true }, `${rel} report`)
    const canonical = core.json_canonical(text)
    assert.equal(canonical, referenceCanonical(value), `${rel} canonical`)
    assert.equal(core.json_canonical(canonical), canonical, `${rel} idempotent`)
    assert.deepEqual(JSON.parse(canonical), value, `${rel} round-trip`)
    assert.equal(pointerGet(text, '/name').value, value.name, `${rel} pointer /name`)
    assert.equal(core.json_pointer_has(text, '/exports'), true, `${rel} has /exports`)
    if (Array.isArray(value.exports) && value.exports.length > 0) {
      assert.equal(pointerGet(text, '/exports/0/name').value, value.exports[0].name, `${rel} pointer /exports/0/name`)
    }
    const schemaResult = parse(core.json_schema_validate(text, JSON.stringify(abiSchema)))
    assert.deepEqual(schemaResult, { valid: true, errors: [] }, `${rel} schema`)
    assert.equal(core.json_schema_valid(text, JSON.stringify(abiSchema)), true, `${rel} schema bool`)
  }
  t.diagnostic(`validated package.json and ${abiPaths.length} blood/*/abi.json files`)
})
