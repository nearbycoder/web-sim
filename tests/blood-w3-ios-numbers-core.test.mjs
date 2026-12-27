import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import makeNumbersCore from '../runtime/wasm/ios-numbers-core.mjs'
import {
  formatFixed,
  formatGrouped,
  formatHex,
  formatOrdinal,
  formatScientific,
  numberHost,
  parseDouble,
  parseNumberText,
  roundDecimal,
} from '../runtime/ios/numbers.mjs'
import {
  boundedSlice,
  cstringLength,
  inBounds,
  readF32BE,
  readF32LE,
  readF64LE,
  readI16BE,
  readI16LE,
  readI64BE,
  readI64LE,
  readU16BE,
  readU16LE,
  readU32BE,
  readU32LE,
  readU64BE,
  readU64LE,
  readU8,
  readVarintI64,
  readVarintU32,
  readVarintU64,
  remainingBytes,
  sliceEnd,
  varintLength,
  zigzagDecode,
  zigzagEncode,
} from '../runtime/ios/readers.mjs'

const core = makeNumbersCore({})

test('ios-numbers-core is a standalone zero-unsafe zero-import Blood package', () => {
  const source = readFileSync('blood/ios-numbers-core/src/lib.blood', 'utf8')
  const pkg = readFileSync('blood/ios-numbers-core/package.blood', 'utf8')
  const abi = JSON.parse(readFileSync('blood/ios-numbers-core/abi.json', 'utf8'))
  const generated = readFileSync('runtime/wasm/ios-numbers-core.mjs', 'utf8')
  assert.equal(abi.name, 'ios-numbers-core')
  assert.deepEqual(abi.imports, [])
  assert.deepEqual(abi.ws, { kind: 'bytes', count: 65536 })
  assert.ok(!/std\.Unsafe|\bextern\b/.test(source))
  assert.ok(!/^\s*static\b/m.test(source))
  assert.ok(!/ld_flags/.test(pkg))
  assert.match(generated, /\/\/ Generated from blood\/ios-numbers-core\//)
  assert.match(generated, /bloodModule\('/)
  assert.match(generated, /"imports":\[\]/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)[1]
  const module = new WebAssembly.Module(Buffer.from(encoded, 'base64'))
  assert.equal(WebAssembly.Module.imports(module).length, 0)
  assert.equal(core.blood, true)
  assert.ok(core.raw)
  assert.equal(core.bytes.length, 65536)
  assert.ok(core.cells instanceof BigUint64Array)
})

test('numeric boxing, predicates and saturating conversions preserve Wasm semantics', () => {
  assert.equal(core.double_bits(1.5), 4609434218613702656)
  assert.equal(core.double_from_bits(4609434218613702656), 1.5)
  assert.equal(core.float_bits(1.5), 1069547520)
  assert.equal(core.float_from_bits(1069547520), 1.5)
  assert.equal(core.double_bits(0), 0)
  assert.equal(core.double_bits(-0), 2 ** 63)
  assert.equal(core.is_finite(1.5), true)
  assert.equal(core.is_finite(NaN), false)
  assert.equal(core.is_nan(NaN), true)
  assert.equal(core.is_infinite(Infinity), true)
  assert.equal(core.is_infinite(-Infinity), true)
  assert.equal(core.is_infinite(1), false)
  assert.equal(core.clamp_f64(5, 0, 10), 5)
  assert.equal(core.clamp_f64(-5, 0, 10), 0)
  assert.equal(core.clamp_f64(15, 0, 10), 10)
  assert.equal(core.u64_from_f64(42.9), 42)
  assert.equal(core.u64_from_f64(-2), 0)
  assert.equal(core.u64_from_f64(Infinity), 0)
  assert.equal(core.i64_from_f64(-42.9), -42)
  assert.equal(core.i64_from_f64(1e30), 9007199254740991)
  assert.equal(core.trunc_i64(2.9), 2)
  assert.equal(core.trunc_i64(-2.9), -2)
})

test('rounding modes and decimal scaling match Foundation/NSNumberFormatter', () => {
  assert.equal(core.round_js(1.4), 1)
  assert.equal(core.round_js(1.5), 2)
  assert.equal(core.round_js(-1.5), -1)
  assert.equal(core.round_mode(2.1, 0), 3) // ceiling
  assert.equal(core.round_mode(-2.1, 1), -3) // floor
  assert.equal(core.round_mode(-2.9, 2), -2) // toward zero
  assert.equal(core.round_mode(-2.1, 3), -3) // away from zero
  assert.equal(core.round_mode(2.5, 4), 2) // half even
  assert.equal(core.round_mode(3.5, 4), 4)
  assert.equal(core.round_mode(-2.5, 5), -2) // half trunc
  assert.equal(core.round_mode(2.5, 6), 3) // half expand
  assert.equal(core.round_mode(-2.5, 6), -3)
  assert.ok(Math.abs(core.round_places(1.2349, 2, 6) - 1.23) < 1e-12)
  assert.ok(Math.abs(core.round_decimal(-1.2351, 2, 6) + 1.24) < 1e-12)
  assert.equal(roundDecimal(1.2349, 2, 6), core.round_decimal(1.2349, 2, 6))
  assert.ok(Number.isNaN(core.round_places(NaN, 2, 6)))
})

test('decimal, fixed, scientific, hex, octal, ordinal and grouped formatters', () => {
  assert.equal(core.format_u64(0), '0')
  assert.equal(core.format_u64(18446744073709551615n), '18446744073709551615')
  assert.equal(core.format_i64(-42), '-42')
  assert.equal(core.format_fixed(1.234, 2), '1.23')
  assert.equal(core.format_fixed(-1.236, 2), '-1.24')
  assert.equal(core.format_fixed(2, 3), '2.000')
  assert.equal(core.format_fixed(0, 2), '0.00')
  assert.equal(core.format_fixed(1234.5, 0), '1235')
  assert.equal(core.format_fixed(NaN, 2), 'NaN')
  assert.equal(core.format_fixed(Infinity, 2), 'Infinity')
  assert.equal(core.format_fixed(-Infinity, 2), '-Infinity')
  assert.equal(core.format_fixed(1e18, 2), '1000000000000000000.00')
  assert.equal(core.format_scientific(1234.5, 2), '1.23e+03')
  assert.equal(core.format_hex(255, false), 'ff')
  assert.equal(core.format_hex(255, true), 'FF')
  assert.equal(core.format_hex(0, false), '0')
  assert.equal(core.format_octal(0), '0')
  assert.equal(core.format_octal(8), '10')
  assert.equal(core.format_octal(511), '777')
  assert.equal(core.format_ordinal(1), '1st')
  assert.equal(core.format_ordinal(2), '2nd')
  assert.equal(core.format_ordinal(3), '3rd')
  assert.equal(core.format_ordinal(4), '4th')
  assert.equal(core.format_ordinal(11), '11th')
  assert.equal(core.format_ordinal(12), '12th')
  assert.equal(core.format_ordinal(13), '13th')
  assert.equal(core.format_ordinal(21), '21st')
  assert.equal(core.format_ordinal(112), '112th')
  assert.equal(core.format_ordinal(-1), '-1st')
  assert.equal(core.format_grouped(1234567, 3, 44), '1,234,567')
  assert.equal(core.format_grouped(999, 3, 44), '999')
  assert.equal(core.format_grouped(1234567, 0, 44), '1234567')
  assert.equal(core.format_grouped(1234567, 3, 0), '1234567')
  assert.equal(core.format_grouped(12345, 2, 95), '1_23_45')
  assert.equal(formatFixed(1.234, 2), '1.23')
  assert.equal(formatOrdinal(21), '21st')
  assert.equal(formatGrouped(1234567), '1,234,567')
  assert.equal(formatHex(255n, true), 'FF')
  assert.equal(formatScientific(1234.5, 2), '1.23e+03')
})

test('decimal text validation and parsing cover integer, float and special values', () => {
  assert.equal(core.valid_u64_decimal(' 123 '), true)
  assert.equal(core.parse_u64_decimal(' 123 '), 123)
  assert.equal(core.valid_u64_decimal('-1'), false)
  assert.equal(core.valid_u64_decimal('12x'), false)
  assert.equal(core.valid_u64_decimal(''), false)
  assert.equal(core.parse_u64_decimal('12x'), 0)
  assert.equal(core.valid_i64_decimal(' -42 '), true)
  assert.equal(core.parse_i64_decimal(' -42 '), -42)
  assert.equal(core.valid_i64_decimal('12.5'), false)
  assert.equal(core.valid_f64_decimal(' -1.25e2 '), true)
  assert.equal(core.parse_f64_decimal(' -1.25e2 '), -125)
  assert.equal(core.parse_f64_decimal('+3.5'), 3.5)
  assert.equal(core.parse_f64_decimal('.5'), 0.5)
  assert.equal(core.parse_f64_decimal('5.'), 5)
  assert.equal(core.valid_f64_decimal('1e'), false)
  assert.equal(core.valid_f64_decimal('1.2.3'), false)
  assert.equal(core.valid_f64_decimal('abc'), false)
  assert.equal(core.valid_f64_decimal('NaN'), true)
  assert.ok(Number.isNaN(core.parse_f64_decimal('nan')))
  assert.equal(core.valid_f64_decimal('Infinity'), true)
  assert.equal(core.parse_f64_decimal('inf'), Infinity)
  assert.equal(core.parse_f64_decimal('-INF'), -Infinity)
  assert.equal(parseNumberText(' -1.25e2 '), -125)
  assert.equal(parseNumberText('1e'), null)
})

test('binary readers cover bounds, endian integers and IEEE floats', () => {
  const data = Uint8Array.from([0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc, 0xde, 0xf0])
  assert.equal(core.in_bounds(data, 0, 8), true)
  assert.equal(core.in_bounds(data, 7, 2), false)
  assert.equal(core.remaining(data, 6), 2)
  assert.equal(core.slice_end(data, 2, 4), 6)
  assert.equal(inBounds(data, 8, 0), true)
  assert.equal(remainingBytes(data, 6), 2)
  assert.equal(sliceEnd(data, 5, 4), 18446744073709552000)
  assert.equal(readU8(data, 0), 0x12)
  assert.equal(readU8(data, 8), 0)
  assert.equal(readU16LE(data, 0), 0x3412)
  assert.equal(readU16BE(data, 0), 0x1234)
  assert.equal(readU16LE(data, 7), 0)
  assert.equal(readU32LE(data, 0), 0x78563412)
  assert.equal(readU32BE(data, 0), 0x12345678)
  assert.equal(readU32BE(data, 5), 0)
  assert.equal(readI16LE(Uint8Array.from([0xfe, 0xff]), 0), -2)
  assert.equal(readI16BE(Uint8Array.from([0xff, 0xfe]), 0), -2)
  assert.equal(readI64LE(Uint8Array.from([0xfe, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]), 0), -2)
  assert.equal(readI64BE(Uint8Array.from([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xfe]), 0), -2)

  const u64le = Uint8Array.from([0x04, 0x03, 0x02, 0x01, 0, 0, 0, 0])
  const u64be = Uint8Array.from([0, 0, 0, 0, 0x01, 0x02, 0x03, 0x04])
  assert.equal(readU64LE(u64le, 0), 0x01020304)
  assert.equal(readU64BE(u64be, 0), 0x01020304)
  assert.equal(readU64LE(u64le, 1), 0)
  assert.equal(readF64LE(Uint8Array.from([0, 0, 0, 0, 0, 0, 0xf8, 0x3f]), 0), 1.5)
  assert.equal(readF32LE(Uint8Array.from([0, 0, 0xc0, 0x3f]), 0), 1.5)
  assert.equal(readF32BE(Uint8Array.from([0x3f, 0xc0, 0, 0]), 0), 1.5)
})

test('bounded slices, varints, zigzag and cstrings fail closed when truncated', () => {
  const data = Uint8Array.from([0x12, 0x34, 0x56, 0x78, 0x9a])
  assert.deepEqual([...boundedSlice(data, 1, 3)], [0x34, 0x56, 0x78])
  assert.deepEqual([...boundedSlice(data, 5, 0)], [])
  assert.equal(boundedSlice(data, 4, 2), null)
  assert.equal(boundedSlice(data, 9, 0), null)

  const v300 = Uint8Array.from([0xac, 0x02])
  assert.equal(core.varint_length(v300, 0), 2)
  assert.equal(core.varint_u32_length(v300, 0), 2)
  assert.equal(core.read_varint_u64(v300, 0), 300)
  assert.equal(core.read_varint_u32(v300, 0), 300)
  assert.equal(core.read_varint_i64(v300, 0), 150)
  assert.equal(core.read_varint_i32(v300, 0), 150)
  assert.deepEqual(readVarintU64(v300), { value: 300, length: 2 })
  assert.deepEqual(readVarintU32(v300), { value: 300, length: 2 })
  assert.deepEqual(readVarintI64(v300), { value: 150, length: 2 })
  assert.equal(readVarintU64(Uint8Array.from([0x80])), null)
  assert.equal(readVarintU32(Uint8Array.from([0x80])), null)
  assert.equal(varintLength(Uint8Array.from([0x80])), -1)
  assert.equal(core.varint_length(Uint8Array.from([0x80]), 0), 18446744073709552000)
  assert.equal(core.varint_u32_length(Uint8Array.from([0xff, 0xff, 0xff, 0xff, 0x10]), 0), 18446744073709552000)
  const overflowed = Uint8Array.from([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x02])
  assert.equal(core.varint_length(overflowed, 0), 18446744073709552000)
  assert.equal(core.read_varint_u64(overflowed, 0), 0)

  assert.equal(core.zigzag_encode(0), 0)
  assert.equal(core.zigzag_encode(-1), 1)
  assert.equal(core.zigzag_encode(1), 2)
  assert.equal(core.zigzag_encode(-2), 3)
  assert.equal(core.zigzag_encode(150), 300)
  assert.equal(core.zigzag_decode(0), 0)
  assert.equal(core.zigzag_decode(1), -1)
  assert.equal(core.zigzag_decode(2), 1)
  assert.equal(core.zigzag_decode(3), -2)
  assert.equal(core.zigzag_decode(300), 150)
  assert.equal(zigzagEncode(-150), 299)
  assert.equal(zigzagDecode(299), -150)

  const cstr = Uint8Array.from([65, 66, 0, 67])
  assert.equal(core.cstring_length(cstr, 0), 2)
  assert.equal(core.cstring_length(cstr, 4), 18446744073709552000)
  assert.equal(cstringLength(cstr), 2)
  assert.equal(cstringLength(cstr, 4), -1)
})

test('runtime numbers host wrappers keep existing host boundary behavior', () => {
  const values = [42, -3, 1.5]
  const g = {
    foundation: {
      bytes: new Uint8Array(64),
      cells: new BigUint64Array([42n]),
      parse_double: text => Number(text),
      parse_number: () => 777,
    },
    string: p => String(values[p]),
    write: () => {},
  }
  const host = numberHost(g, value => value, i => values[i])
  assert.equal(host.real_divide(0, 1), -14)
  assert.equal(host.real_remainder(0, 1), 0)
  assert.equal(host.signed_word(0), 42n)
  assert.equal(host.integer_bits(0), 42n)
  assert.equal(host.integer_bits(1), 18446744073709551613n)
  assert.equal(host.parse_text_at(0), 42)
  assert.equal(parseDouble(g, 0, 8), 777)

  const written = []
  const fallback = {
    foundation: {},
    string: () => ' -1.25e2 ',
    write: (dest, bytes) => written.push([dest, new DataView(bytes.buffer).getFloat64(0, true)]),
  }
  assert.equal(parseDouble(fallback, 0, 16), 9)
  assert.deepEqual(written, [[16, -125]])
})
