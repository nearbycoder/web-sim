import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import zlib, { deflateSync } from 'node:zlib'
import makeCodecs from '../runtime/wasm/ios-codecs.mjs'
import makePlistResources from '../runtime/wasm/plist-resources.mjs'
import makeStateCodec from '../runtime/wasm/state-codec.mjs'
import makeRuntimeHelpers from '../runtime/wasm/runtime-helpers.mjs'
import makeAudioDsp from '../runtime/wasm/audio-dsp.mjs'

const codecs = makeCodecs({})
const plist = makePlistResources({})
const state = makeStateCodec({})
const helpers = makeRuntimeHelpers({})
const dsp = makeAudioDsp({})

let FUZZ_CASES = 0
const countFuzz = n => { FUZZ_CASES += n }

function makeRng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const randInt = (rng, min, max) => min + Math.floor(rng() * (max - min + 1))
const pick = (rng, values) => values[Math.floor(rng() * values.length)]
const randomBytes = (rng, length) => Uint8Array.from({ length }, () => Math.floor(rng() * 256))
const pad2 = n => String(n).padStart(2, '0')
const pad4 = n => String(n).padStart(4, '0')
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

function adler32(bytes) {
  let a = 1
  let b = 0
  for (const byte of bytes) {
    a = (a + byte) % 65521
    b = (b + a) % 65521
  }
  return ((b << 16) | a) >>> 0
}

function deepEqualBytes(actual, expected, label = '') {
  assert.equal(actual.length, expected.length, `${label} length`)
  for (let i = 0; i < expected.length; i++) {
    if (actual[i] !== expected[i]) {
      assert.fail(`${label} byte ${i}: expected ${expected[i]}, got ${actual[i]}`)
    }
  }
}

function mutateBuffer(rng, base, extraTokens = []) {
  let buf = Buffer.from(base)
  const tokenPool = [
    '../', '..\\', '/', '\\', '\0', '\r\n', '%2e%2e', '%00', '<dict>', '</plist>',
    '<key>__proto__</key>', 'bplist00', '"', '=', ';', '//', '/*', '*/',
    ...extraTokens,
  ]
  const operations = 1 + Math.floor(rng() * 4)
  for (let op = 0; op < operations; op++) {
    const kind = Math.floor(rng() * 8)
    if (kind === 0 && buf.length > 0) {
      const pos = Math.floor(rng() * buf.length)
      buf[pos] ^= 1 + Math.floor(rng() * 255)
    } else if (kind === 1) {
      const pos = Math.floor(rng() * (buf.length + 1))
      const len = 1 + Math.floor(rng() * 8)
      const insertion = rng() < 0.5
        ? Buffer.from(pick(rng, tokenPool), 'utf8')
        : Buffer.from(randomBytes(rng, len))
      buf = Buffer.concat([buf.subarray(0, pos), insertion, buf.subarray(pos)])
    } else if (kind === 2 && buf.length > 1) {
      const start = Math.floor(rng() * buf.length)
      const len = 1 + Math.floor(rng() * Math.min(32, buf.length - start))
      buf = Buffer.concat([buf.subarray(0, start), buf.subarray(start + len)])
    } else if (kind === 3 && buf.length > 1) {
      buf = Buffer.from(buf.subarray(0, Math.floor(rng() * buf.length)))
    } else if (kind === 4 && buf.length > 0) {
      const start = Math.floor(rng() * buf.length)
      const len = 1 + Math.floor(rng() * Math.min(16, buf.length - start))
      const copy = Buffer.from(randomBytes(rng, len))
      buf.fill(copy, start, Math.min(buf.length, start + len))
    } else if (kind === 5 && buf.length > 0) {
      const pos = Math.floor(rng() * buf.length)
      buf[pos] = rng() < 0.5 ? 0 : 255
    } else if (kind === 6 && buf.length > 2) {
      const start = Math.floor(rng() * buf.length)
      const end = Math.min(buf.length, start + 1 + Math.floor(rng() * 40))
      buf = Buffer.concat([buf.subarray(0, start), buf.subarray(start, end), buf.subarray(start)])
    } else if (kind === 7) {
      buf = Buffer.concat([buf, Buffer.from(pick(rng, tokenPool), 'utf8')])
    }
    if (buf.length > 4096) buf = Buffer.from(buf.subarray(0, 4096))
  }
  return buf
}

// ===========================================================================
// ios-codecs
// ===========================================================================

function makePngRgba(rng, width, height, pattern) {
  const out = new Uint8Array(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    const o = i * 4
    const x = i % width
    const y = Math.floor(i / width)
    if (pattern === 'opaque') {
      out[o] = randInt(rng, 0, 255)
      out[o + 1] = randInt(rng, 0, 255)
      out[o + 2] = randInt(rng, 0, 255)
      out[o + 3] = 255
    } else if (pattern === 'transparent') {
      out[o] = randInt(rng, 0, 255)
      out[o + 1] = randInt(rng, 0, 255)
      out[o + 2] = randInt(rng, 0, 255)
      out[o + 3] = 0
    } else if (pattern === 'binary-alpha') {
      out[o] = randInt(rng, 0, 255)
      out[o + 1] = randInt(rng, 0, 255)
      out[o + 2] = randInt(rng, 0, 255)
      out[o + 3] = rng() < 0.5 ? 0 : 255
    } else if (pattern === 'gradient') {
      out[o] = (x * 255 / Math.max(1, width - 1)) & 255
      out[o + 1] = (y * 255 / Math.max(1, height - 1)) & 255
      out[o + 2] = ((x + y) * 37) & 255
      out[o + 3] = (x + y) % 7 === 0 ? 0 : randInt(rng, 1, 255)
    } else if (pattern === 'checker') {
      const heavy = ((x + y) & 1) === 0
      out[o] = heavy ? 255 : 0
      out[o + 1] = heavy ? 0 : 255
      out[o + 2] = randInt(rng, 0, 255)
      out[o + 3] = heavy ? 255 : 0
    } else {
      for (let c = 0; c < 4; c++) out[o + c] = randInt(rng, 0, 255)
    }
  }
  return out
}

test('ios-codecs PNG encode/decode is pixel-exact across sizes and alpha patterns', () => {
  const rng = makeRng(0x9e3779b9)
  const sizes = [
    [1, 1], [1, 7], [7, 1], [2, 2], [3, 5], [5, 3],
    [8, 8], [13, 17], [17, 9], [33, 7], [48, 32],
  ]
  const patterns = ['opaque', 'transparent', 'random', 'binary-alpha', 'gradient', 'checker']
  let cases = 0
  for (const [width, height] of sizes) {
    for (const pattern of patterns) {
      const rgba = makePngRgba(rng, width, height, pattern)
      const encodedLength = codecs.png_encode(width, height, rgba)
      assert.ok(encodedLength > 33, `${width}x${height} ${pattern} PNG length`)
      const png = codecs.bytes.slice(0, encodedLength)
      assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10])
      assert.equal(codecs.png_valid(png), true)
      assert.equal(codecs.image_format(png), 1)
      assert.equal(codecs.image_width(png), width)
      assert.equal(codecs.image_height(png), height)
      assert.equal(codecs.image_dimensions(png), width * 4294967296 + height)
      assert.equal(codecs.image_channels(png), 4)
      assert.equal(codecs.image_bits_per_component(png), 8)
      assert.equal(codecs.image_bits_per_pixel(png), 32)
      assert.equal(codecs.image_alpha_info(png), 1)
      const decodedLength = codecs.png_decode(png)
      assert.equal(decodedLength, width * height * 4, `${width}x${height} ${pattern} decoded length`)
      const decoded = codecs.bytes.slice(0, decodedLength)
      deepEqualBytes(decoded, rgba, `${width}x${height} ${pattern}`)
      // Encoding is deterministic for the same RGBA input.
      const againLength = codecs.png_encode(width, height, rgba)
      assert.equal(againLength, encodedLength)
      deepEqualBytes(codecs.bytes.slice(0, againLength), png, `${width}x${height} ${pattern} deterministic`)
      cases++
    }
  }
  countFuzz(cases)
  assert.equal(codecs.png_encode(0, 1, new Uint8Array()), 0)
  assert.equal(codecs.png_encode(1, 1, new Uint8Array(3)), 0)
  assert.equal(codecs.png_encode(2, 2, new Uint8Array(8)), 0)
  assert.equal(codecs.png_decode(new Uint8Array()), 0)
  assert.equal(codecs.png_decode(Uint8Array.from([137, 80, 78, 71])), 0)
})

test('ios-codecs EXIF orientations 1..8 are all invertible on arbitrary dimensions', () => {
  const rng = makeRng(0x1234abcd)
  const inverse = { 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 8, 7: 7, 8: 6 }
  const dimensions = [
    [1, 1], [2, 3], [3, 2], [5, 4], [4, 5], [7, 1], [1, 7], [8, 6], [13, 9],
  ]
  for (let i = 0; i < 12; i++) {
    dimensions.push([randInt(rng, 1, 19), randInt(rng, 1, 19)])
  }
  let cases = 0
  for (const [width, height] of dimensions) {
    const pixels = randomBytes(rng, width * height * 4)
    for (let orientation = 1; orientation <= 8; orientation++) {
      const swap = orientation >= 5
      const outWidth = swap ? height : width
      const outHeight = swap ? width : height
      const packed = codecs.orientation_dimensions(width, height, orientation)
      assert.equal(Math.floor(packed / 4294967296), outWidth, `${width}x${height} o${orientation} packed w`)
      assert.equal(packed >>> 0, outHeight, `${width}x${height} o${orientation} packed h`)
      const length = codecs.apply_exif_orientation(pixels, width, height, orientation)
      assert.equal(length, width * height * 4, `${width}x${height} o${orientation} length`)
      const transformed = codecs.bytes.slice(0, length)
      if (orientation === 1) deepEqualBytes(transformed, pixels, 'identity orientation')
      const sortedIn = [...pixels].sort((a, b) => a - b)
      const sortedOut = [...transformed].sort((a, b) => a - b)
      assert.deepEqual(sortedOut, sortedIn, `${width}x${height} o${orientation} is a pixel permutation`)
      const backLength = codecs.apply_exif_orientation(transformed, outWidth, outHeight, inverse[orientation])
      assert.equal(backLength, length)
      deepEqualBytes(codecs.bytes.slice(0, backLength), pixels, `${width}x${height} o${orientation} inverse`)
      cases++
    }
  }
  countFuzz(cases)
  for (const bad of [0, 9, 42, 255]) {
    assert.equal(codecs.apply_exif_orientation(new Uint8Array(16), 2, 2, bad), 0)
  }
  assert.equal(codecs.apply_exif_orientation(new Uint8Array(16), 0, 2, 1), 0)
  assert.equal(codecs.apply_exif_orientation(new Uint8Array(12), 2, 2, 1), 0)
})

test('ios-codecs BGRA swaps and premultiply/unpremultiply match byte properties', () => {
  const rng = makeRng(0x51f15e)
  let cases = 0
  for (const pixels of [1, 2, 3, 7, 16, 63, 255, 1024]) {
    const rgba = randomBytes(rng, pixels * 4)
    const bgraLen = codecs.rgba_to_bgra(rgba)
    assert.equal(bgraLen, pixels * 4)
    const bgra = codecs.bytes.slice(0, bgraLen)
    for (let i = 0; i < pixels; i++) {
      assert.equal(bgra[i * 4], rgba[i * 4 + 2])
      assert.equal(bgra[i * 4 + 1], rgba[i * 4 + 1])
      assert.equal(bgra[i * 4 + 2], rgba[i * 4])
      assert.equal(bgra[i * 4 + 3], rgba[i * 4 + 3])
    }
    const rgbaLen = codecs.bgra_to_rgba(bgra)
    assert.equal(rgbaLen, bgraLen)
    deepEqualBytes(codecs.bytes.slice(0, rgbaLen), rgba, `BGRA roundtrip ${pixels}`)
    cases++
  }
  for (const invalid of [1, 2, 3, 5, 7, 9]) {
    const bad = new Uint8Array(invalid)
    assert.equal(codecs.rgba_to_bgra(bad), 0)
    assert.equal(codecs.bgra_to_rgba(bad), 0)
    assert.equal(codecs.premultiply_rgba(bad), 0)
    assert.equal(codecs.unpremultiply_rgba(bad), 0)
  }

  const premRef = pixel => {
    const a = pixel[3]
    return [
      Math.floor((pixel[0] * a + 127) / 255),
      Math.floor((pixel[1] * a + 127) / 255),
      Math.floor((pixel[2] * a + 127) / 255),
      a,
    ]
  }
  const unpremRef = pixel => {
    const a = pixel[3]
    if (a === 0) return [0, 0, 0, 0]
    return [
      Math.min(255, Math.floor((pixel[0] * 255 + Math.floor(a / 2)) / a)),
      Math.min(255, Math.floor((pixel[1] * 255 + Math.floor(a / 2)) / a)),
      Math.min(255, Math.floor((pixel[2] * 255 + Math.floor(a / 2)) / a)),
      a,
    ]
  }

  for (let trial = 0; trial < 30; trial++) {
    const count = randInt(rng, 1, 64)
    const rgba = randomBytes(rng, count * 4)
    // Inject alpha edge cases.
    for (let i = 0; i < count; i++) {
      if (i < 8) rgba[i * 4 + 3] = [0, 1, 2, 15, 64, 128, 254, 255][i]
    }
    const premLen = codecs.premultiply_rgba(rgba)
    assert.equal(premLen, rgba.length)
    const prem = codecs.bytes.slice(0, premLen)
    for (let i = 0; i < count; i++) {
      const pixel = rgba.subarray(i * 4, i * 4 + 4)
      const expected = premRef(pixel)
      assert.deepEqual([...prem.subarray(i * 4, i * 4 + 4)], expected)
      assert.ok(prem[i * 4] <= prem[i * 4 + 3])
      assert.ok(prem[i * 4 + 1] <= prem[i * 4 + 3])
      assert.ok(prem[i * 4 + 2] <= prem[i * 4 + 3])
      assert.equal(prem[i * 4 + 3], pixel[3])
    }
    const unpremLen = codecs.unpremultiply_rgba(prem)
    assert.equal(unpremLen, rgba.length)
    const unprem = codecs.bytes.slice(0, unpremLen)
    for (let i = 0; i < count; i++) {
      const pixel = prem.subarray(i * 4, i * 4 + 4)
      const expected = unpremRef(pixel)
      assert.deepEqual([...unprem.subarray(i * 4, i * 4 + 4)], expected)
      assert.equal(unprem[i * 4 + 3], pixel[3])
      if (rgba[i * 4 + 3] >= 64) {
        for (let c = 0; c < 3; c++) {
          assert.ok(
            Math.abs(unprem[i * 4 + c] - rgba[i * 4 + c]) <= 4,
            `premultiply roundtrip alpha=${rgba[i * 4 + 3]} channel=${c}`,
          )
        }
      }
    }
    cases++
  }
  // Fully opaque premultiply is the identity; zero alpha clears RGB.
  const opaque = Uint8Array.from([1, 2, 3, 255, 250, 128, 64, 255])
  assert.equal(codecs.premultiply_rgba(opaque), 8)
  deepEqualBytes(codecs.bytes.slice(0, 8), opaque, 'opaque premultiply')
  const clear = Uint8Array.from([255, 255, 255, 0, 1, 2, 3, 0])
  assert.equal(codecs.premultiply_rgba(clear), 8)
  assert.deepEqual([...codecs.bytes.slice(0, 8)], [0, 0, 0, 0, 0, 0, 0, 0])
  countFuzz(cases)
})

test('ios-codecs Gregorian civil dates round-trip every day from 1800 through 2300', () => {
  const isLeap = year => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
  let dayCount = 0
  for (let year = 1800; year <= 2300; year++) {
    assert.equal(codecs.is_leap_year(year), isLeap(year), `leap year ${year}`)
    assert.equal(codecs.days_in_year(year), isLeap(year) ? 366 : 365, `days in year ${year}`)
    assert.equal(codecs.days_in_month(year, 2), isLeap(year) ? 29 : 28, `february ${year}`)
    for (let month = 1; month <= 12; month++) {
      const expected = new Date(Date.UTC(year, month, 0)).getUTCDate()
      assert.equal(codecs.days_in_month(year, month), expected, `month length ${year}-${month}`)
    }
  }
  // Explicit leap/century boundaries.
  for (const year of [1800, 1900, 2100, 2200, 2300]) {
    assert.equal(codecs.is_leap_year(year), false, `century ${year}`)
  }
  for (const year of [1804, 1904, 1996, 2000, 2004, 2024, 2096, 2296]) {
    assert.equal(codecs.is_leap_year(year), true, `leap ${year}`)
  }
  assert.equal(codecs.valid_date(1900, 2, 29), false)
  assert.equal(codecs.valid_date(2000, 2, 29), true)
  assert.equal(codecs.valid_date(2100, 2, 29), false)
  assert.equal(codecs.valid_date(2300, 2, 29), false)

  for (let year = 1800; year <= 2300; year++) {
    for (let month = 1; month <= 12; month++) {
      const dim = new Date(Date.UTC(year, month, 0)).getUTCDate()
      for (let day = 1; day <= dim; day++) {
        const ms = Date.UTC(year, month - 1, day)
        const expectedDays = ms / 86400000
        const days = codecs.days_from_civil(year, month, day)
        assert.equal(days, expectedDays, `days ${year}-${month}-${day}`)
        assert.equal(codecs.civil_year(days), year, `year ${year}-${month}-${day}`)
        assert.equal(codecs.civil_month(days), month, `month ${year}-${month}-${day}`)
        assert.equal(codecs.civil_day(days), day, `day ${year}-${month}-${day}`)
        assert.equal(codecs.civil_packed(days), year * 10000 + month * 100 + day)
        const iso = `${pad4(year)}-${pad2(month)}-${pad2(day)}`
        assert.equal(codecs.format_civil(year, month, day), iso)
        assert.equal(codecs.format_civil_from_days(days), iso)
        assert.equal(codecs.weekday_of(year, month, day), new Date(ms).getUTCDay() + 1)
        dayCount++
      }
    }
  }
  assert.equal(dayCount, 182986)

  // Epoch-ms conversion and timestamp parsing agree with Date.UTC over random dates.
  const rng = makeRng(0x7e57da7e)
  for (let i = 0; i < 400; i++) {
    const year = randInt(rng, 1800, 2300)
    const month = randInt(rng, 1, 12)
    const day = randInt(rng, 1, new Date(Date.UTC(year, month, 0)).getUTCDate())
    const hour = randInt(rng, 0, 23)
    const minute = randInt(rng, 0, 59)
    const second = randInt(rng, 0, 59)
    const milli = randInt(rng, 0, 999)
    const expected = Date.UTC(year, month - 1, day, hour, minute, second, milli)
    assert.equal(codecs.date_to_epoch_ms(year, month, day, hour, minute, second, milli), expected)
    if (milli === 0) {
      const rfc = codecs.format_rfc3339(expected)
      assert.equal(codecs.parse_rfc3339(rfc), expected)
      assert.equal(codecs.valid_rfc3339(rfc), true)
    }
    const iso = codecs.format_iso8601(expected)
    assert.equal(codecs.parse_iso8601(iso), expected)
    countFuzz(1)
  }
  const invalid = codecs.invalid_timestamp()
  assert.equal(codecs.date_to_epoch_ms(2023, 2, 29, 0, 0, 0, 0), invalid)
  assert.equal(codecs.date_to_epoch_ms(2024, 13, 1, 0, 0, 0, 0), invalid)
  assert.equal(codecs.date_to_epoch_ms(2024, 1, 1, 24, 0, 0, 0), invalid)
})

// ===========================================================================
// plist-resources
// ===========================================================================

const XML_TEXT_POOL = [
  'a', 'b', 'c', 'Z', '0', '9', ' ', '<', '>', '&', '"', "'", 'é', '中', '😀',
  '/', '-', '_', ';', ':', '(', ')', '[', ']', '#', '?', '+', '=', ',', '.', '\\',
]

function randomXmlText(rng, maxLength = 14) {
  const length = Math.floor(rng() * (maxLength + 1))
  let out = ''
  for (let i = 0; i < length; i++) out += pick(rng, XML_TEXT_POOL)
  return out
}

function escapeXml(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

function randomIsoDate(rng) {
  const year = randInt(rng, 2000, 2035)
  const month = randInt(rng, 1, 12)
  const day = randInt(rng, 1, new Date(Date.UTC(year, month, 0)).getUTCDate())
  const hour = randInt(rng, 0, 23)
  const minute = randInt(rng, 0, 59)
  const second = randInt(rng, 0, 59)
  return `${pad4(year)}-${pad2(month)}-${pad2(day)}T${pad2(hour)}:${pad2(minute)}:${pad2(second)}Z`
}

function randomXmlValue(rng, depth = 0) {
  const scalarKinds = ['string', 'int', 'real', 'bool', 'data', 'date']
  const kinds = depth >= 3 ? scalarKinds : [...scalarKinds, 'array', 'dict', 'array', 'dict']
  const kind = pick(rng, kinds)
  if (kind === 'string') {
    const value = randomXmlText(rng, 16)
    return { xml: `<string>${escapeXml(value)}</string>`, model: value }
  }
  if (kind === 'int') {
    const value = randInt(rng, -2000000000, 2000000000)
    return { xml: `<integer>${value}</integer>`, model: value }
  }
  if (kind === 'real') {
    const value = randInt(rng, -400, 400) / 4
    return { xml: `<real>${value}</real>`, model: value }
  }
  if (kind === 'bool') {
    const value = rng() < 0.5
    return { xml: value ? '<true/>' : '<false/>', model: value }
  }
  if (kind === 'data') {
    const bytes = randomBytes(rng, randInt(rng, 0, 12))
    return { xml: `<data>${Buffer.from(bytes).toString('base64')}</data>`, model: Buffer.from(bytes).toString('base64') }
  }
  if (kind === 'date') {
    const value = randomIsoDate(rng)
    return { xml: `<date>${value}</date>`, model: value }
  }
  if (kind === 'array') {
    const count = randInt(rng, 0, depth >= 2 ? 3 : 4)
    const children = []
    for (let i = 0; i < count; i++) children.push(randomXmlValue(rng, depth + 1))
    return { xml: `<array>${children.map(c => c.xml).join('')}</array>`, model: children.map(c => c.model) }
  }
  const count = randInt(rng, 0, depth >= 2 ? 3 : 4)
  const entries = []
  for (let i = 0; i < count; i++) {
    const key = `k${i}_${randomXmlText(rng, 6)}`
    const value = randomXmlValue(rng, depth + 1)
    entries.push({ key, value })
  }
  const model = {}
  for (const { key, value } of entries) model[key] = value.model
  return {
    xml: `<dict>${entries.map(e => `<key>${escapeXml(e.key)}</key>${e.value.xml}`).join('')}</dict>`,
    model,
  }
}

test('plist-resources XML plist round-trips generated nested documents and rejects malformed XML', () => {
  const rng = makeRng(0x0a11ce)
  let cases = 0
  for (let i = 0; i < 40; i++) {
    const value = randomXmlValue(rng, 0)
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">${value.xml}</plist>`
    assert.equal(plist.plist_valid(xml), true, `xml valid #${i}`)
    const parsedText = plist.parse_xml_plist(xml)
    assert.notEqual(parsedText, '', `xml parse #${i}`)
    assert.deepEqual(JSON.parse(parsedText), value.model, `xml model #${i}`)
    assert.equal(plist.parse_plist(xml), parsedText, `xml parse_plist alias #${i}`)
    cases++
  }
  countFuzz(cases)

  const fixed = `<?xml version="1.0"?>
<!-- comment -->
<plist version="1.0"><dict>
  <key>entity</key><string>a &amp; b &lt; c &gt; d &quot;e&quot; &apos;f&apos; &#65; &#x1F600;</string>
  <key>cdata</key><string><![CDATA[<raw & stuff>]]></string>
  <key>data</key><data>
    aGVs
    bG8=
  </data>
  <key>emptyData</key><data/>
  <key>ints</key><array><integer>-42</integer><integer>+00042</integer><integer>-0</integer></array>
  <key>reals</key><array><real>-1.25e2</real><real>3.5</real></array>
  <key>bools</key><array><true/><false/></array>
  <key>date</key><date>2024-01-02T03:04:05Z</date>
</dict></plist>`
  assert.equal(plist.plist_valid(fixed), true)
  assert.deepEqual(JSON.parse(plist.parse_xml_plist(fixed)), {
    entity: 'a & b < c > d "e" \'f\' A 😀',
    cdata: '<raw & stuff>',
    data: 'aGVsbG8=',
    emptyData: '',
    ints: [-42, 42, 0],
    reals: [-125, 3.5],
    bools: [true, false],
    date: '2024-01-02T03:04:05Z',
  })
  assert.equal(plist.parse_xml_plist(Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from('<plist><true/></plist>'),
  ])), 'true')
  for (const bad of [
    '', '<plist></plist>', '<notplist/>',
    '<plist><string>a</string><string>b</string></plist>',
    '<plist><dict><key>__proto__</key><string>x</string></dict></plist>',
    '<plist><dict><key>a</key></dict></plist>',
    '<plist><dict><string>not-key</string><string>v</string></dict></plist>',
    '<plist><string>unclosed</plist>',
    '<plist><integer></integer></plist>',
    '<plist><real> </real></plist>',
    '<plist><date></date></plist>',
    '<plist><data>not base64!</data></plist>',
    '<plist><string>&unknown;</string></plist>',
    '<plist><unknown/></plist>',
    `<plist>${'<array>'.repeat(140)}${'</array>'.repeat(140)}</plist>`,
  ]) {
    assert.equal(plist.plist_valid(bad), false, bad.slice(0, 60))
    assert.equal(plist.parse_xml_plist(bad), '', bad.slice(0, 60))
    assert.equal(plist.parse_plist(bad), '', bad.slice(0, 60))
  }
})

class UIDTag { constructor(value) { this.value = value } }
class DateTag { constructor(seconds) { this.seconds = seconds } }
class Float32Tag { constructor(value) { this.value = value } }

function buildBinaryPlist(rootValue, options = {}) {
  const offsetSize = options.offsetSize ?? 2
  const objects = []
  const push = buf => { objects.push(Buffer.from(buf)); return objects.length - 1 }
  const header = (marker, len) => {
    if (len < 15) return [marker | len]
    const bytes = []
    let v = len
    do { bytes.unshift(v & 0xff); v = Math.floor(v / 256) } while (v > 0)
    const ilen = bytes.length === 1 ? 1 : bytes.length === 2 ? 2 : bytes.length <= 4 ? 4 : 8
    const tag = ilen === 1 ? 0 : ilen === 2 ? 1 : ilen === 4 ? 2 : 3
    return [marker | 0x0f, 0x10 | tag, ...bytes]
  }
  const encode = v => {
    if (v === null) return push([0x00])
    if (v === false) return push([0x08])
    if (v === true) return push([0x09])
    if (typeof v === 'number') {
      if (Number.isInteger(v) && Object.is(v, -0)) return push([0x10, 0x00])
      if (Number.isInteger(v) && v >= -0x80 && v <= 0x7f) return push([0x10, v & 0xff])
      if (Number.isInteger(v) && v >= -0x8000 && v <= 0x7fff) {
        const b = Buffer.alloc(3)
        b[0] = 0x11
        b.writeInt16BE(v, 1)
        return push(b)
      }
      if (Number.isInteger(v) && v >= -0x80000000 && v <= 0x7fffffff) {
        const b = Buffer.alloc(5)
        b[0] = 0x12
        b.writeInt32BE(v, 1)
        return push(b)
      }
      if (Number.isSafeInteger(v)) {
        const b = Buffer.alloc(9)
        b[0] = 0x13
        b.writeBigInt64BE(BigInt(v), 1)
        return push(b)
      }
      const b = Buffer.alloc(9)
      b[0] = 0x23
      b.writeDoubleBE(v, 1)
      return push(b)
    }
    if (typeof v === 'string') {
      if (/^[\x00-\x7f]*$/.test(v)) {
        return push(Buffer.concat([Buffer.from(header(0x50, v.length)), Buffer.from(v, 'ascii')]))
      }
      const units = []
      for (const ch of v) {
        const cp = ch.codePointAt(0)
        if (cp >= 0x10000) {
          const x = cp - 0x10000
          units.push(0xd800 + (x >> 10), 0xdc00 + (x & 0x3ff))
        } else units.push(cp)
      }
      const body = Buffer.alloc(units.length * 2)
      units.forEach((u, i) => body.writeUInt16BE(u, i * 2))
      return push(Buffer.concat([Buffer.from(header(0x60, units.length)), body]))
    }
    if (v instanceof Uint8Array) {
      return push(Buffer.concat([Buffer.from(header(0x40, v.length)), Buffer.from(v)]))
    }
    if (v instanceof Float32Tag) {
      const b = Buffer.alloc(5)
      b[0] = 0x22
      b.writeFloatBE(v.value, 1)
      return push(b)
    }
    if (v instanceof UIDTag) {
      if (v.value <= 0xff) return push([0x80, v.value])
      if (v.value <= 0xffff) {
        const b = Buffer.alloc(3)
        b[0] = 0x81
        b.writeUInt16BE(v.value, 1)
        return push(b)
      }
      const b = Buffer.alloc(5)
      b[0] = 0x83
      b.writeUInt32BE(v.value, 1)
      return push(b)
    }
    if (v instanceof DateTag) {
      const b = Buffer.alloc(9)
      b[0] = 0x33
      b.writeDoubleBE(v.seconds, 1)
      return push(b)
    }
    if (Array.isArray(v)) {
      const refs = v.map(encode)
      return push(Buffer.concat([Buffer.from(header(0xa0, refs.length)), Buffer.from(refs)]))
    }
    if (typeof v === 'object') {
      const entries = Object.entries(v)
      const keyRefs = entries.map(([k]) => encode(k))
      const valueRefs = entries.map(([, val]) => encode(val))
      return push(Buffer.concat([
        Buffer.from(header(0xd0, entries.length)),
        Buffer.from(keyRefs),
        Buffer.from(valueRefs),
      ]))
    }
    throw new TypeError('Unsupported binary plist value: ' + v)
  }
  const top = encode(rootValue)
  assert.ok(objects.length <= 255, 'fixture builder uses one-byte object references')
  const headerBytes = Buffer.from('bplist00')
  let body = Buffer.alloc(0)
  let position = 8
  const offsets = []
  for (const obj of objects) {
    offsets.push(position)
    position += obj.length
    body = Buffer.concat([body, obj])
  }
  const tableOffset = position
  const table = Buffer.alloc(objects.length * offsetSize)
  offsets.forEach((offset, i) => {
    if (offsetSize === 1) table.writeUInt8(offset, i)
    else if (offsetSize === 2) table.writeUInt16BE(offset, i * 2)
    else table.writeUInt32BE(offset, i * 4)
  })
  const trailer = Buffer.alloc(32)
  trailer[6] = offsetSize
  trailer[7] = 1
  trailer.writeBigUInt64BE(BigInt(objects.length), 8)
  trailer.writeBigUInt64BE(BigInt(top), 16)
  trailer.writeBigUInt64BE(BigInt(tableOffset), 24)
  return Buffer.concat([headerBytes, body, table, trailer])
}

function binaryModel(v) {
  if (v instanceof DateTag) return new Date((978307200 + v.seconds) * 1000).toISOString()
  if (v instanceof Float32Tag) return Math.fround(v.value)
  if (v instanceof UIDTag) return { CF$UID: v.value }
  if (v instanceof Uint8Array) return Buffer.from(v).toString('base64')
  if (Array.isArray(v)) return v.map(binaryModel)
  if (v && typeof v === 'object') {
    const out = {}
    for (const [key, value] of Object.entries(v)) out[key] = binaryModel(value)
    return out
  }
  return v
}

function randomBinaryValue(rng, depth = 0) {
  const scalarKinds = ['null', 'bool', 'int', 'smallInt', 'real', 'float', 'string', 'utf16', 'data', 'date', 'uid']
  const kinds = depth >= 2 ? scalarKinds : [...scalarKinds, 'array', 'dict', 'array', 'dict']
  const kind = pick(rng, kinds)
  if (kind === 'null') return null
  if (kind === 'bool') return rng() < 0.5
  if (kind === 'smallInt') return randInt(rng, -128, 127)
  if (kind === 'int') {
    // Mix 16/32/64-bit signed integers.
    const width = pick(rng, [16, 32, 53])
    if (width === 16) return randInt(rng, -32768, 32767)
    if (width === 32) return randInt(rng, -2147483648, 2147483647)
    return randInt(rng, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)
  }
  if (kind === 'real') {
    return pick(rng, [-12.5, -0.125, 0, 0.25, 1.5, 2.5, 3.75, 128.5, 1024, -2048.25])
  }
  if (kind === 'float') {
    return new Float32Tag(pick(rng, [-3.5, -0.25, 0, 0.25, 1.5, 7.75]))
  }
  if (kind === 'string') {
    let value = ''
    const len = randInt(rng, 0, 20)
    for (let i = 0; i < len; i++) value += pick(rng, ['a', 'b', 'Z', '0', '9', ' ', '-', '_', '"', '<', '&'])
    return value
  }
  if (kind === 'utf16') {
    let value = ''
    const len = randInt(rng, 0, 12)
    for (let i = 0; i < len; i++) value += pick(rng, ['a', 'é', '中', '😀', ' ', 'ß', 'Ω'])
    return value
  }
  if (kind === 'data') return randomBytes(rng, randInt(rng, 0, 16))
  if (kind === 'date') return new DateTag(randInt(rng, 0, 1000000000) + (rng() < 0.3 ? 0.5 : 0))
  if (kind === 'uid') return new UIDTag(pick(rng, [0, 1, 42, 255, 256, 70000]))
  if (kind === 'array') {
    const count = randInt(rng, 0, depth === 0 ? 3 : 2)
    return Array.from({ length: count }, () => randomBinaryValue(rng, depth + 1))
  }
  const count = randInt(rng, 0, depth === 0 ? 3 : 2)
  const out = {}
  for (let i = 0; i < count; i++) out[`k${i}_${randInt(rng, 0, 99)}`] = randomBinaryValue(rng, depth + 1)
  return out
}

test('plist-resources bplist00 round-trips generated graphs, header sizes and rejects corruption', () => {
  const rng = makeRng(0xb91a5700)
  let cases = 0
  for (let i = 0; i < 30; i++) {
    const value = randomBinaryValue(rng, 0)
    const offsetSize = pick(rng, [2, 4])
    const bytes = buildBinaryPlist(value, { offsetSize })
    assert.equal(plist.plist_valid(bytes), true, `bplist valid #${i}`)
    const parsed = JSON.parse(plist.parse_bplist(bytes))
    assert.deepEqual(parsed, binaryModel(value), `bplist model #${i}`)
    assert.equal(plist.parse_plist(bytes), plist.parse_bplist(bytes))
    cases++
  }
  const small = buildBinaryPlist({ a: 1, b: 'x', nested: [true, null, 2.5] }, { offsetSize: 1 })
  assert.equal(plist.plist_valid(small), true)
  assert.deepEqual(JSON.parse(plist.parse_bplist(small)), { a: 1, b: 'x', nested: [true, null, 2.5] })
  const rich = buildBinaryPlist({
    longAscii: 'a'.repeat(300),
    longUtf16: 'x'.repeat(200) + '😀',
    data: new Uint8Array([0, 1, 2, 127, 128, 255]),
    emptyData: new Uint8Array(),
    zeroDate: new DateTag(0),
    fractionalDate: new DateTag(0.5),
    smallUid: new UIDTag(42),
    largeUid: new UIDTag(70000),
    f32: new Float32Tag(1.5),
    dict: { inner: [], empty: {} },
  })
  assert.equal(plist.plist_valid(rich), true)
  assert.deepEqual(JSON.parse(plist.parse_bplist(rich)), {
    longAscii: 'a'.repeat(300),
    longUtf16: 'x'.repeat(200) + '😀',
    data: Buffer.from([0, 1, 2, 127, 128, 255]).toString('base64'),
    emptyData: '',
    zeroDate: '2001-01-01T00:00:00.000Z',
    fractionalDate: '2001-01-01T00:00:00.500Z',
    smallUid: { CF$UID: 42 },
    largeUid: { CF$UID: 70000 },
    f32: 1.5,
    dict: { inner: [], empty: {} },
  })
  const valid = buildBinaryPlist({ name: 'Alice', n: 1 })
  const badHeader = Buffer.from(valid)
  badHeader[0] = 0x41
  assert.equal(plist.plist_valid(badHeader), false)
  assert.equal(plist.parse_bplist(badHeader), '')
  assert.equal(plist.plist_valid(valid.subarray(0, valid.length - 1)), false)
  const badTrailer = Buffer.from(valid)
  badTrailer.writeBigUInt64BE(999999n, valid.length - 32 + 16)
  assert.equal(plist.plist_valid(badTrailer), false)
  const badOffsetSize = Buffer.from(valid)
  badOffsetSize[valid.length - 32 + 6] = 0
  assert.equal(plist.plist_valid(badOffsetSize), false)
  const proto = buildBinaryPlist(JSON.parse('{"__proto__":"x"}'))
  assert.equal(plist.plist_valid(proto), false)
  countFuzz(cases)
})

const STRINGS_TEXT_POOL = [
  'a', 'b', 'Z', '0', '9', ' ', ';', '=', '/', '\\', '"', '\n', '\r', '\t',
  'é', '中', '😀', '!', '?', '_', '-', '(', ')', ',', '.', ':', '[', ']',
]

function randomStringsText(rng, maxLength = 14) {
  const length = Math.floor(rng() * (maxLength + 1))
  let out = ''
  for (let i = 0; i < length; i++) out += pick(rng, STRINGS_TEXT_POOL)
  return out
}

function escapeStringsQuoted(value) {
  let out = ''
  for (const ch of value) {
    const cp = ch.codePointAt(0)
    if (ch === '\\') out += '\\\\'
    else if (ch === '"') out += '\\"'
    else if (ch === '\n') out += '\\n'
    else if (ch === '\r') out += '\\r'
    else if (ch === '\t') out += '\\t'
    else if (cp > 0x7e) {
      const units = cp <= 0xffff
        ? [cp]
        : [0xd800 + ((cp - 0x10000) >> 10), 0xdc00 + ((cp - 0x10000) & 0x3ff)]
      for (const unit of units) out += '\\U' + unit.toString(16).toUpperCase().padStart(4, '0')
    } else out += ch
  }
  return `"${out}"`
}

test('plist-resources .strings parser round-trips generated tables and UTF-16 inputs', () => {
  const rng = makeRng(0x57e1a9)
  let cases = 0
  for (let i = 0; i < 40; i++) {
    const count = randInt(rng, 0, 8)
    const expected = {}
    let source = ''
    for (let entry = 0; entry < count; entry++) {
      const key = `k${entry}_${randomStringsText(rng, 8)}`
      let value = randomStringsText(rng, 18)
      if (entry === 0 && rng() < 0.3) value = ''
      const keyToken = /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && rng() < 0.5
        ? key
        : escapeStringsQuoted(key)
      const valueToken = /^[A-Za-z0-9_]+$/.test(value) && rng() < 0.3
        ? value
        : escapeStringsQuoted(value)
      if (rng() < 0.25) source += `// comment ${entry}\n`
      if (rng() < 0.2) source += `/* block ${entry} */\n`
      source += `${keyToken} = ${valueToken}${rng() < 0.8 ? ';' : ''}\n`
      expected[key] = value
    }
    const parsed = JSON.parse(plist.parse_strings(source))
    assert.deepEqual(parsed, expected, `.strings #${i}`)
    if (rng() < 0.25) {
      const utf16 = Buffer.concat([
        Buffer.from([0xff, 0xfe]),
        Buffer.from(source, 'utf16le'),
      ])
      assert.deepEqual(JSON.parse(plist.parse_strings(utf16)), expected, `.strings UTF-16LE #${i}`)
    }
    cases++
  }
  countFuzz(cases)

  const sample = `// line comment
/* block
   comment */
"greeting" = "Hello\\nworld";
"escapes" = "a\\r\\t\\\\\\"b";
"unicode" = "caf\\U00e9 \\UD83D\\UDE00";
bare_key = bare_value;
"empty" = "";
"noSemi" = "value"
"after" = "still parsed";
`
  assert.deepEqual(JSON.parse(plist.parse_strings(sample)), {
    greeting: 'Hello\nworld',
    escapes: 'a\r\t\\"b',
    unicode: 'café 😀',
    bare_key: 'bare_value',
    empty: '',
    noSemi: 'value',
    after: 'still parsed',
  })
  assert.deepEqual(JSON.parse(plist.parse_strings('')), {})
  assert.deepEqual(JSON.parse(plist.parse_strings('// only comment\n/* done */')), {})
  assert.deepEqual(JSON.parse(plist.parse_strings('"a" = "1"; "a" = "2";')), { a: '2' })
  const utf16beSource = Buffer.from('"hé" = "😀";', 'utf16le')
  const swapped = Buffer.from(utf16beSource)
  for (let j = 0; j + 1 < swapped.length; j += 2) {
    const t = swapped[j]
    swapped[j] = swapped[j + 1]
    swapped[j + 1] = t
  }
  assert.deepEqual(JSON.parse(plist.parse_strings(Buffer.concat([Buffer.from([0xfe, 0xff]), swapped]))), { hé: '😀' })
  assert.deepEqual(JSON.parse(plist.parse_strings(Buffer.from([0xef, 0xbb, 0xbf, ...Buffer.from('"bom" = "yes";')]))), { bom: 'yes' })
})

function referenceLocaleOrder(locale, localizedFirst) {
  const norm = locale.length === 0 ? 'en' : locale.replaceAll('_', '-')
  const list = []
  const pushUnique = item => { if (!list.includes(item)) list.push(item) }
  const dash = norm.indexOf('-')
  const langEnd = dash < 0 ? norm.length : dash
  if (norm.length > 0 && norm.length <= 32) pushUnique(norm + '.lproj/')
  if (langEnd > 0 && langEnd < norm.length && langEnd <= 32) pushUnique(norm.slice(0, langEnd) + '.lproj/')
  pushUnique('Base.lproj/')
  pushUnique('en.lproj/')
  return localizedFirst ? [...list, ''] : ['', ...list]
}

test('plist-resources .lproj locale ranking, candidates and pick_locale follow fallback priority', () => {
  const rng = makeRng(0x1f00ca1e)
  const locales = [
    '', 'en', 'en_US', 'en-US', 'fr_CA', 'fr_CA_POSIX', 'zh-Hans_CN', 'zh_Hant_TW',
    'pt_BR', 'de', 'ja_JP', 'he_IL', 'ar_EG', 'a_b_c', '_US', 'en__US',
    'x'.repeat(32), 'x'.repeat(33), 'x'.repeat(32) + '_US', 'x'.repeat(40),
  ]
  for (let i = 0; i < 40; i++) {
    const length = randInt(rng, 0, 12)
    let locale = ''
    for (let j = 0; j < length; j++) locale += pick(rng, ['a', 'b', 'z', 'A', '-', '_', '0', '9'])
    locales.push(locale)
  }
  let cases = 0
  for (const locale of locales) {
    for (const localizedFirst of [false, true]) {
      const expectedOrder = referenceLocaleOrder(locale, localizedFirst)
      const prefixes = JSON.parse(plist.locale_prefixes(locale, localizedFirst))
      assert.deepEqual(prefixes, expectedOrder, `prefixes ${JSON.stringify(locale)} ${localizedFirst}`)
      const resource = pick(rng, ['Localizable.strings', 'InfoPlist.strings', 'Assets.car', ''])
      const candidates = JSON.parse(plist.locale_candidates(resource, locale, localizedFirst))
      assert.deepEqual(candidates, expectedOrder.map(prefix => prefix + resource), `candidates ${JSON.stringify(locale)} ${localizedFirst}`)
      assert.equal(new Set(candidates).size, candidates.length, 'candidates must be unique')
      cases++
    }
  }
  // Explicit ranking fixtures.
  assert.deepEqual(JSON.parse(plist.locale_prefixes('en_US', false)), ['', 'en-US.lproj/', 'en.lproj/', 'Base.lproj/'])
  assert.deepEqual(JSON.parse(plist.locale_prefixes('en-US', true)), ['en-US.lproj/', 'en.lproj/', 'Base.lproj/', ''])
  assert.deepEqual(JSON.parse(plist.locale_prefixes('zh-Hans_CN', true)), [
    'zh-Hans-CN.lproj/', 'zh.lproj/', 'Base.lproj/', 'en.lproj/', '',
  ])
  const filesList = [
    'Base.lproj/Localizable.strings',
    'en.lproj/Localizable.strings',
    'fr.lproj/Localizable.strings',
  ]
  const files = filesList.join('\n')
  assert.equal(plist.pick_locale(files, 'Localizable.strings', 'fr_CA', true), 'fr.lproj/Localizable.strings')
  assert.equal(plist.pick_locale(files, 'Localizable.strings', 'en_US', true), 'en.lproj/Localizable.strings')
  assert.equal(plist.pick_locale(files, 'Localizable.strings', 'en_US', false), 'en.lproj/Localizable.strings')
  assert.equal(plist.pick_locale(files, 'Missing.strings', 'en_US', true), '')
  assert.equal(plist.pick_locale('Localizable.strings', 'Localizable.strings', 'fr_CA', false), 'Localizable.strings')
  assert.equal(plist.pick_locale('fr.lproj/Localizable.strings', 'Localizable.strings', 'fr_CA', false), 'fr.lproj/Localizable.strings')

  // Property: pick_locale returns the first existing candidate or ''.
  for (let i = 0; i < 120; i++) {
    const locale = pick(rng, locales)
    const localizedFirst = rng() < 0.5
    const resource = pick(rng, ['Localizable.strings', 'InfoPlist.strings', 'Main.storyboardc', 'data.json'])
    const candidates = JSON.parse(plist.locale_candidates(resource, locale, localizedFirst))
    const selected = []
    const pool = [
      ...candidates,
      'Other.lproj/' + resource,
      'extra.txt',
      'Base.lproj/Unrelated.strings',
    ]
    for (const entry of pool) if (rng() < 0.35 && !selected.includes(entry)) selected.push(entry)
    const separator = rng() < 0.25 ? '\r\n' : '\n'
    let fileText = selected.join(separator)
    if (rng() < 0.25) fileText = separator + fileText + separator
    const expected = candidates.find(candidate => selected.includes(candidate)) ?? ''
    assert.equal(plist.pick_locale(fileText, resource, locale, localizedFirst), expected, `pick_locale #${i}`)
    cases++
  }
  countFuzz(cases)
})

test('plist-resources path traversal policy and 200 mutated buffers cause zero Wasm traps', () => {
  const unsafePaths = [
    '', '/etc/passwd', '../escape.png', '..\\escape.png', 'a/../b.json', 'a/./b.json',
    'a//b.json', 'a/b/..', 'a/b/.', 'a\0b.png', 'Frameworks/a.png', 'PlugIns/a.json',
    'Foo.app/a.png', 'Foo.appex/a.png', 'Foo.framework/a.png', '_CodeSignature/a',
    'foo/Bar.FRAMEWORK/a.png', 'a/'.repeat(600) + 'x.png', './x.png', '..', '.',
    'dir/../../x.png', 'dir/..hidden/x.png', 'foo/.hidden.json', '\\absolute\\path.png',
  ]
  const safePaths = [
    'Base.lproj/Localizable.strings', 'Items/catalog.png', 'dir/file.GEOJSON',
    'deep/a/b/c.js', 'foo/bar.strings', 'foo/bar.json', 'file.png', 'a_b-c.d.webp',
    'é/目录/file.txt',
  ]
  for (const path of unsafePaths) {
    assert.equal(plist.safe_relative_path(path), false, `unsafe path ${JSON.stringify(path)}`)
    assert.equal(plist.resource_path_valid(path), false, `unsafe resource ${JSON.stringify(path)}`)
  }
  for (const path of safePaths) {
    assert.equal(plist.safe_relative_path(path), true, `safe path ${JSON.stringify(path)}`)
  }
  for (const [path, expected] of [
    ['foo/bar.json', true], ['foo/bar.strings', true], ['foo/bar.png', true],
    ['foo/bar.jpeg', false], ['../evil.json', false], ['dir/file.xyz', false],
    ['file', false], ['dir.png/file', false],
  ]) {
    assert.equal(plist.resource_path_valid(path), expected, `resource_path_valid ${path}`)
  }
  assert.equal(plist.allowed_extension('file.JPEG'), true)
  assert.equal(plist.allowed_extension('file.PNG'), true)
  assert.equal(plist.allowed_extension('file.xyz'), false)
  assert.equal(plist.allowed_extension('noext'), false)
  assert.equal(plist.allowed_extension('dir.png/file'), false)

  const rng = makeRng(0x7eaf00d)
  const validXml = '<?xml version="1.0"?><plist version="1.0"><dict><key>name</key><string>Alice</string><key>count</key><integer>3</integer></dict></plist>'
  const validBinary = buildBinaryPlist({ name: 'Alice', list: [1, true, 'x'], blob: new Uint8Array([1, 2, 3]) })
  const validStrings = Buffer.from('"greeting" = "Hello";\n"escaped" = "a\\nb";\n', 'utf8')
  const baseBuffers = [
    Buffer.from(validXml, 'utf8'),
    validBinary,
    validStrings,
    Buffer.from('Base.lproj/Localizable.strings', 'utf8'),
    Buffer.from('Items/subdir/catalog.png', 'utf8'),
    Buffer.from('../'.repeat(5) + 'etc/passwd', 'utf8'),
  ]
  const traps = []
  let mutations = 0
  for (let i = 0; i < 200; i++) {
    const base = pick(rng, baseBuffers)
    const buffer = mutateBuffer(rng, base, ['../escape.png', '..\\escape.png'])
    const calls = [
      () => plist.plist_valid(buffer),
      () => plist.parse_plist(buffer),
      () => plist.parse_xml_plist(buffer),
      () => plist.parse_bplist(buffer),
      () => plist.parse_strings(buffer),
      () => plist.safe_relative_path(buffer),
      () => plist.resource_path_valid(buffer),
      () => plist.allowed_extension(buffer),
      () => plist.locale_prefixes(buffer, false),
      () => plist.locale_prefixes(buffer, true),
      () => plist.locale_candidates(buffer, buffer, false),
      () => plist.pick_locale(buffer, buffer, buffer, false),
      () => plist.normalize_url(buffer),
      () => plist.resolve_url(buffer, buffer),
      () => plist.percent_decode(buffer),
      () => plist.canonical_header(buffer),
      () => plist.guest_header_allowed(buffer),
      () => plist.pkcs7_valid(buffer, 16),
      () => plist.der_valid(buffer),
    ]
    for (let c = 0; c < calls.length; c++) {
      try {
        calls[c]()
      } catch (error) {
        traps.push({ mutation: i, call: c, message: String(error?.message ?? error) })
      }
    }
    if (plist.resource_path_valid(buffer)) {
      assert.equal(plist.safe_relative_path(buffer), true, `valid resource must be safe #${i}`)
    }
    const parsed = plist.parse_plist(buffer)
    assert.equal(typeof parsed, 'string')
    if (parsed.length > 0) {
      assert.doesNotThrow(() => JSON.parse(parsed), `parse_plist must emit valid JSON #${i}`)
    }
    const stringTable = plist.parse_strings(buffer)
    assert.equal(typeof stringTable, 'string')
    if (stringTable.length > 0) {
      assert.doesNotThrow(() => JSON.parse(stringTable), `parse_strings must emit valid JSON #${i}`)
    }
    mutations++
  }
  assert.deepEqual(traps, [], `Wasm traps observed: ${JSON.stringify(traps.slice(0, 3))}`)
  countFuzz(mutations)
})

// ===========================================================================
// state-codec
// ===========================================================================

test('state-codec SHA-256, CRC32, Adler32 and base64 match Node across block boundaries', () => {
  const rng = makeRng(0x5a256)
  const lengths = [
    0, 1, 2, 3, 31, 32, 54, 55, 56, 57, 63, 64, 65, 95, 96, 100,
    119, 120, 127, 128, 129, 255, 256, 511, 512, 513, 1000, 4096,
  ]
  for (let i = 0; i < 60; i++) lengths.push(randInt(rng, 0, 2048))
  const digestOffset = Number(state.offset_digest())
  for (const length of lengths) {
    const bytes = randomBytes(rng, length)
    const expected = sha256(bytes)
    assert.equal(state.sha256(bytes), expected, `sha256 len=${length}`)
    assert.equal(state.sha256_hex(bytes), expected, `sha256_hex len=${length}`)
    assert.equal(state.sha256_raw(bytes), 32, `sha256_raw len=${length}`)
    assert.equal(Buffer.from(state.bytes.subarray(digestOffset, digestOffset + 32)).toString('hex'), expected)
    assert.equal(state.crc32(bytes), zlib.crc32(bytes) >>> 0, `crc32 len=${length}`)
    assert.equal(state.adler32(bytes), adler32(bytes), `adler32 len=${length}`)
    assert.equal(state.base64_encode(bytes), Buffer.from(bytes).toString('base64'), `base64 len=${length}`)
  }
  countFuzz(lengths.length)
  assert.equal(state.sha256(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  assert.equal(state.sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
})

function canonicalV2(format, platform, bundleId, createdAt, app, fields) {
  const sorted = Object.fromEntries(Object.entries(fields).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
  return JSON.stringify({
    format,
    version: 2,
    schemaVersion: 2,
    platform,
    bundleId,
    createdAt,
    app: { bundle: app.bundle, revision: app.revision ?? '' },
    fields: sorted,
  })
}

function canonicalV1(format, version, app, fields) {
  const sorted = Object.fromEntries(Object.entries(fields).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
  return JSON.stringify({
    format,
    version,
    app: { bundle: app.bundle, revision: app.revision ?? '' },
    fields: sorted,
  })
}

test('state-codec snapshot canonicalization, digests and tamper detection hold under fuzzing', () => {
  const rng = makeRng(0x5a9570)
  const FORMAT = 'web-sim-snapshot'
  let cases = 0
  for (let trial = 0; trial < 12; trial++) {
    const fieldCount = randInt(rng, 1, 6)
    const names = []
    while (names.length < fieldCount) {
      const length = randInt(rng, 1, 18)
      let name = pick(rng, 'abcdefghijklmnopqrstuvwxyz')
      for (let i = 1; i < length; i++) name += pick(rng, 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_')
      if (!names.includes(name)) names.push(name)
    }
    const entries = names.map(name => [name, Buffer.from(randomBytes(rng, randInt(rng, 0, 48))).toString('base64')])
    // Simulate an arbitrary JSON key insertion order.
    entries.sort(() => rng() - 0.5)
    const fields = Object.fromEntries(entries)
    const app = {
      bundle: `com.example.w9.${trial}.${randInt(rng, 0, 9999)}`,
      revision: rng() < 0.2 ? '' : `rev-${randInt(rng, 0, 1e9).toString(16)}`,
    }
    const platform = pick(rng, ['ios', 'android', 'ios', 'web-sim-test'])
    const createdAt = new Date(Date.UTC(
      randInt(rng, 2018, 2035), randInt(rng, 0, 11), randInt(rng, 1, 28),
      randInt(rng, 0, 23), randInt(rng, 0, 59), randInt(rng, 0, 59), randInt(rng, 0, 999),
    )).toISOString()
    const canonical = canonicalV2(FORMAT, platform, app.bundle, createdAt, app, fields)
    const digest = sha256(canonical)
    const envelope = {
      format: FORMAT,
      version: 2,
      schemaVersion: 2,
      platform,
      bundleId: app.bundle,
      createdAt,
      exportedAt: createdAt,
      app: { bundle: app.bundle, revision: app.revision },
      fields,
      digest,
      sha256: digest,
    }
    // Randomize top-level JSON property order.
    const reordered = Object.fromEntries(Object.entries(envelope).sort(() => rng() - 0.5))
    const json = JSON.stringify(reordered)
    assert.equal(state.snapshot_canonical(json), canonical, `canonical #${trial}`)
    assert.equal(state.snapshot_digest(json), digest, `digest #${trial}`)
    assert.equal(state.snapshot_valid(json, '', false), true, `valid #${trial}`)
    assert.equal(state.snapshot_valid(json, app.bundle, false), true, `valid bundle #${trial}`)
    assert.equal(state.snapshot_valid(json, 'com.example.other', false), false)
    assert.equal(state.snapshot_valid(json, 'com.example.other', true), true)
    assert.equal(state.snapshot_validate(json, '', false), '')
    assert.equal(
      state.canonical_snapshot_v2(
        FORMAT, platform, app.bundle, createdAt, app.bundle, app.revision, JSON.stringify(fields),
      ),
      canonical,
    )
    assert.equal(
      state.snapshot_v2_digest(
        FORMAT, platform, app.bundle, createdAt, app.bundle, app.revision, JSON.stringify(fields),
      ),
      digest,
    )
    assert.equal(state.snapshot_valid(JSON.stringify(envelope), '', false), true)
    cases++

    const tamperings = [
      () => {
        const clone = structuredClone(envelope)
        const key = Object.keys(clone.fields)[0]
        clone.fields[key] = Buffer.from(`tampered-${trial}-${key}`).toString('base64')
        return { value: clone, exactIntegrity: true }
      },
      () => {
        const clone = structuredClone(envelope)
        clone.fields[`extra_${trial}`] = 'AQID'
        return { value: clone }
      },
      () => {
        const clone = structuredClone(envelope)
        clone.app.revision = `${clone.app.revision}-tampered`
        return { value: clone }
      },
      () => {
        const clone = structuredClone(envelope)
        clone.platform = 'tampered-platform'
        return { value: clone }
      },
      () => {
        const clone = structuredClone(envelope)
        clone.createdAt = 'not-a-date'
        return { value: clone }
      },
      () => {
        const clone = structuredClone(envelope)
        clone.digest = 'deadbeef'
        return { value: clone }
      },
      () => {
        const clone = structuredClone(envelope)
        clone.sha256 = '0'.repeat(64)
        return { value: clone }
      },
      () => {
        const clone = structuredClone(envelope)
        clone.bundleId = 'com.example.tampered'
        return { value: clone }
      },
      () => {
        const clone = structuredClone(envelope)
        clone.schemaVersion = 3
        return { value: clone }
      },
      () => {
        const clone = structuredClone(envelope)
        clone.format = 'other-format'
        return { value: clone }
      },
    ]
    for (const tamper of tamperings) {
      const { value, exactIntegrity } = tamper()
      const tamperedJson = JSON.stringify(value)
      assert.equal(state.snapshot_valid(tamperedJson, '', false), false, `tamper accepted #${trial}`)
      const message = state.snapshot_validate(tamperedJson, '', false)
      assert.ok(message.length > 0, `tamper produced no error #${trial}`)
      if (exactIntegrity) {
        assert.equal(message, 'State snapshot integrity check failed (SHA-256 mismatch).')
      }
      cases++
    }
    const wrongBundleMessage = state.snapshot_validate(json, 'com.example.other', false)
    assert.equal(wrongBundleMessage, `State snapshot bundle "${app.bundle}" does not match target app "com.example.other".`)
    assert.equal(state.snapshot_validate(json, 'com.example.other', true), '')
  }

  // Legacy v1/v2 canonical form fuzzing and tamper rejection.
  for (let trial = 0; trial < 8; trial++) {
    const version = trial % 2 === 0 ? 1 : 2
    const app = {
      bundle: `com.example.legacy.${trial}`,
      revision: trial % 3 === 0 ? '' : `legacy-${trial}`,
    }
    const fields = Object.fromEntries(
      Array.from({ length: randInt(rng, 1, 4) }, (_, i) => [
        `field_${i}_${randInt(rng, 0, 20)}`,
        Buffer.from(randomBytes(rng, randInt(rng, 0, 32))).toString('base64'),
      ]),
    )
    const canonical = canonicalV1(FORMAT, version, app, fields)
    const digest = sha256(canonical)
    const envelope = { format: FORMAT, version, app, fields: { ...fields }, sha256: digest }
    const json = JSON.stringify(envelope)
    assert.equal(state.snapshot_canonical(json), canonical)
    assert.equal(state.snapshot_digest(json), digest)
    assert.equal(state.snapshot_valid(json, app.bundle, false), true)
    assert.equal(
      state.canonical_snapshot_v1(FORMAT, version, app.bundle, app.revision, JSON.stringify(fields)),
      canonical,
    )
    assert.equal(
      state.snapshot_v1_digest(FORMAT, version, app.bundle, app.revision, JSON.stringify(fields)),
      digest,
    )
    const tampered = structuredClone(envelope)
    const key = Object.keys(tampered.fields)[0]
    tampered.fields[key] = Buffer.from('changed').toString('base64')
    assert.equal(state.snapshot_valid(JSON.stringify(tampered), '', false), false)
    assert.equal(
      state.snapshot_validate(JSON.stringify(tampered), '', false),
      'State snapshot integrity check failed (SHA-256 mismatch).',
    )
    cases += 2
  }
  assert.equal(state.snapshot_validate('not json {', '', false), 'Invalid state snapshot JSON.')
  assert.equal(state.snapshot_validate('[]', '', false), 'Invalid state snapshot structure.')
  assert.equal(state.snapshot_valid(JSON.stringify({ ...JSON.parse(JSON.stringify({
    format: FORMAT, version: 2, schemaVersion: 2, platform: 'ios', bundleId: 'a', createdAt: '2024-01-01T00:00:00.000Z',
    app: { bundle: 'a', revision: '' }, fields: {}, digest: sha256('x'), sha256: sha256('x'),
  })), format: 'nope' }), '', false), false)
  countFuzz(cases)
})

test('state-codec recording state machine satisfies transition and cadence invariants', () => {
  const rng = makeRng(0x2ec0d1a6)
  function makeRef() {
    let phase = 0
    let started = 0
    let pauseTotal = 0
    let pausedAt = 0
    let final = 0
    let frames = 0
    let thumbs = 0
    const clampSub = (a, b) => (a < b ? 0 : a - b)
    const elapsed = now => {
      if (phase === 0) return 0
      if (phase === 3) return final
      const end = phase === 2 ? pausedAt : now
      return clampSub(clampSub(end, started), pauseTotal)
    }
    const ref = {
      reset() {
        phase = 0; started = 0; pauseTotal = 0; pausedAt = 0; final = 0; frames = 0; thumbs = 0
      },
      start(now) {
        if (phase === 1 || phase === 2) return false
        started = now; pauseTotal = 0; pausedAt = 0; final = 0; frames = 0; thumbs = 0; phase = 1
        return true
      },
      pause(now) {
        if (phase === 1) { pausedAt = now; phase = 2; return true }
        if (phase === 2) return true
        return false
      },
      resume(now) {
        if (phase === 1) return true
        if (phase !== 2) return false
        if (now > pausedAt) pauseTotal += now - pausedAt
        pausedAt = 0; phase = 1
        return true
      },
      toggle(now) {
        if (phase === 1) { pausedAt = now; phase = 2; return true }
        if (phase === 2) {
          if (now > pausedAt) pauseTotal += now - pausedAt
          pausedAt = 0; phase = 1
          return true
        }
        return false
      },
      stop(now) {
        if (phase !== 1 && phase !== 2) return false
        final = elapsed(now)
        phase = 3
        return true
      },
      elapsed,
      frame(width, height) {
        if (phase !== 1 || width === 0 || height === 0) return frames
        frames += 1
        if (frames % 5 === 0 && thumbs < 12) thumbs += 1
        return frames
      },
      thumbnailDue(width, height) {
        return phase === 1 && width !== 0 && height !== 0 && frames !== 0 && frames % 5 === 0 && thumbs < 12
      },
      get phase() { return phase },
      get started() { return started },
      get frames() { return frames },
      get thumbs() { return thumbs },
    }
    return ref
  }

  let operations = 0
  for (let seed = 0; seed < 20; seed++) {
    state.record_reset()
    const ref = makeRef()
    for (let step = 0; step < 80; step++) {
      const choice = Math.floor(rng() * 10)
      const now = randInt(rng, 0, 100000)
      const width = rng() < 0.12 ? 0 : randInt(rng, 1, 1280)
      const height = rng() < 0.12 ? 0 : randInt(rng, 1, 720)
      if (choice === 0) {
        state.record_reset()
        ref.reset()
      } else if (choice === 1) {
        assert.equal(state.record_start(now), ref.start(now), `start seed=${seed} step=${step}`)
      } else if (choice === 2) {
        assert.equal(state.record_pause(now), ref.pause(now), `pause seed=${seed} step=${step}`)
      } else if (choice === 3) {
        assert.equal(state.record_resume(now), ref.resume(now), `resume seed=${seed} step=${step}`)
      } else if (choice === 4) {
        assert.equal(state.record_toggle(now), ref.toggle(now), `toggle seed=${seed} step=${step}`)
      } else if (choice === 5) {
        assert.equal(state.record_stop(now), ref.stop(now), `stop seed=${seed} step=${step}`)
      } else if (choice >= 6 && choice <= 7) {
        assert.equal(state.record_frame(width, height), ref.frame(width, height), `frame seed=${seed} step=${step}`)
      } else {
        const due = state.record_thumbnail_due(width, height)
        assert.equal(due, ref.thumbnailDue(width, height), `due seed=${seed} step=${step}`)
      }
      const phase = ref.phase
      assert.equal(state.record_phase(), phase)
      assert.ok(phase >= 0 && phase <= 3)
      assert.equal(state.record_idle(), phase === 0)
      assert.equal(state.record_paused(), phase === 2)
      assert.equal(state.record_stopped(), phase === 3)
      assert.equal(state.record_recording(), phase === 1 || phase === 2)
      assert.equal(Number(state.record_idle()) + Number(state.record_stopped()) + Number(state.record_paused()) + Number(state.record_recording() && !state.record_paused()), 1)
      assert.equal(state.record_started_at(), ref.started)
      assert.equal(state.record_frame_count(), ref.frames)
      assert.equal(state.record_thumbnail_count(), ref.thumbs)
      assert.equal(ref.thumbs, Math.min(12, Math.floor(ref.frames / 5)))
      const queryNow = randInt(rng, 0, 120000)
      assert.equal(state.record_elapsed(queryNow), ref.elapsed(queryNow), `elapsed seed=${seed} step=${step}`)
      assert.ok(state.record_thumbnail_count() <= 12)
      operations++
    }
  }
  countFuzz(operations)
})

// ===========================================================================
// runtime-helpers
// ===========================================================================

function helperBytes(fn, ...args) {
  const length = fn(...args)
  assert.ok(Number.isInteger(length) && length >= 0, 'runtime-helper returned invalid length')
  return helpers.bytes.slice(0, length)
}

function helperText(fn, ...args) {
  return new TextDecoder().decode(helperBytes(fn, ...args))
}

function helperJson(fn, ...args) {
  const text = helperText(fn, ...args)
  return text.length === 0 ? null : JSON.parse(text)
}

const helperEncoder = new TextEncoder()
const helperRng = makeRng(0x9a1c0de)

function helperRgba(width, height, pattern = 'random') {
  const out = new Uint8Array(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    const o = i * 4
    if (pattern === 'opaque') {
      out[o] = Math.floor(helperRng() * 256)
      out[o + 1] = Math.floor(helperRng() * 256)
      out[o + 2] = Math.floor(helperRng() * 256)
      out[o + 3] = 255
    } else if (pattern === 'binary') {
      out[o] = Math.floor(helperRng() * 256)
      out[o + 1] = Math.floor(helperRng() * 256)
      out[o + 2] = Math.floor(helperRng() * 256)
      out[o + 3] = helperRng() < 0.5 ? 0 : 255
    } else {
      for (let c = 0; c < 4; c++) out[o + c] = Math.floor(helperRng() * 256)
    }
  }
  return out
}

test('runtime-helpers PNG codec round-trips, scales and thumbnails with bounded outputs', () => {
  let cases = 0
  for (const [width, height] of [[1, 1], [2, 3], [5, 4], [17, 9], [33, 17]]) {
    for (const pattern of ['random', 'opaque', 'binary']) {
      const rgba = helperRgba(width, height, pattern)
      const png = Buffer.from(helperBytes(helpers.png_from_rgba, width, height, rgba))
      assert.equal(helpers.png_valid(png), true)
      assert.equal(helpers.png_width(png), width)
      assert.equal(helpers.png_height(png), height)
      assert.deepEqual(helperJson(helpers.png_info, png), {
        valid: true, width, height, bitDepth: 8, colorType: 6, interlace: 0,
      })
      const encodedAgain = Buffer.from(helperBytes(helpers.png_encode, width, height, rgba))
      deepEqualBytes(encodedAgain, png, 'png_encode alias')
      const decoded = Buffer.from(helperBytes(helpers.png_decode, png))
      deepEqualBytes(decoded, rgba, `${width}x${height} ${pattern}`)
      deepEqualBytes(Buffer.from(helperBytes(helpers.png_to_rgba, png)), rgba, 'png_to_rgba alias')
      const limit = Math.max(1, Math.min(width, height))
      const packed = helpers.png_scaled_size(png, limit)
      const sw = Math.floor(packed / 4294967296)
      const sh = packed >>> 0
      const scale = Math.min(1, limit / Math.max(width, height))
      assert.equal(sw, Math.max(1, Math.round(width * scale)))
      assert.equal(sh, Math.max(1, Math.round(height * scale)))
      const thumb = Buffer.from(helperBytes(helpers.png_thumbnail, png, limit))
      assert.equal(helpers.png_valid(thumb), true)
      assert.equal(helpers.png_width(thumb), sw)
      assert.equal(helpers.png_height(thumb), sh)
      const dataUrl = helperText(helpers.png_thumbnail_data_url, png, limit)
      assert.ok(dataUrl.startsWith('data:image/png;base64,'))
      const fromUrl = Buffer.from(dataUrl.slice('data:image/png;base64,'.length), 'base64')
      deepEqualBytes(fromUrl, thumb, 'thumbnail data URL')
      cases++
    }
  }
  assert.equal(helpers.png_crc32(Buffer.from('123456789')), 0xcbf43926)
  assert.equal(helpers.png_adler32(Buffer.from('Wikipedia')), 0x11e60398)
  assert.equal(helpers.png_valid(Uint8Array.from([1, 2, 3])), false)
  assert.equal(helperBytes(helpers.png_decode, Uint8Array.from([1, 2, 3])).length, 0)
  assert.equal(helpers.png_scaled_size(Uint8Array.from([1, 2, 3]), 96), 0)
  countFuzz(cases)
})

test('runtime-helpers PNG decoder survives 150 mutated buffers without Wasm traps', () => {
  const bases = []
  for (const [width, height] of [[1, 1], [4, 3], [16, 9], [31, 17]]) {
    bases.push(Buffer.from(helperBytes(helpers.png_from_rgba, width, height, helperRgba(width, height))))
  }
  // A palette PNG with tRNS also exercises indexed decoding.
  const crcTable = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    crcTable[n] = c >>> 0
  }
  const crc32 = bytes => {
    let c = 0xffffffff
    for (const b of bytes) c = crcTable[(c ^ b) & 255] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (tag, body) => {
    const out = Buffer.alloc(12 + body.length)
    out.writeUInt32BE(body.length, 0)
    out.write(tag, 4, 'ascii')
    Buffer.from(body).copy(out, 8)
    out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)), 8 + body.length)
    return out
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(2, 0)
  ihdr.writeUInt32BE(1, 4)
  ihdr[8] = 8
  ihdr[9] = 3
  const palettePng = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('PLTE', Buffer.from([10, 20, 30, 200, 100, 50])),
    chunk('tRNS', Buffer.from([255, 128])),
    chunk('IDAT', deflateSync(Buffer.from([0, 0, 1]))),
    chunk('IEND', Buffer.alloc(0)),
  ])
  bases.push(palettePng)

  const rng = makeRng(0xfa2e)
  let cases = 0
  for (let i = 0; i < 150; i++) {
    const buffer = mutateBuffer(rng, pick(rng, bases), ['\x89PNG\r\n\x1a\n', 'IHDR', 'IDAT', 'IEND'])
    const valid = helpers.png_valid(buffer)
    assert.equal(typeof valid, 'boolean')
    const width = helpers.png_width(buffer)
    const height = helpers.png_height(buffer)
    assert.ok(Number.isInteger(width) && width >= 0)
    assert.ok(Number.isInteger(height) && height >= 0)
    if (!valid) {
      assert.equal(width, 0)
      assert.equal(height, 0)
    }
    const info = JSON.parse(helperText(helpers.png_info, buffer))
    assert.equal(info.valid, valid, `png_info.valid #${i}`)
    if (valid) {
      assert.equal(info.width, width)
      assert.equal(info.height, height)
      assert.ok(info.bitDepth >= 1 && info.bitDepth <= 16)
      assert.ok(info.colorType >= 0 && info.colorType <= 6)
      assert.ok(info.interlace >= 0 && info.interlace <= 1)
    }
    const decoded = helpers.png_decode(buffer)
    assert.ok(Number.isInteger(decoded) && decoded >= 0, `png_decode #${i}`)
    if (decoded > 0) {
      const expectedBytes = width * height * 4
      assert.equal(decoded, expectedBytes, `decoded byte length #${i}`)
    }
    const toRgba = helpers.png_to_rgba(buffer)
    assert.equal(toRgba, decoded, `png_to_rgba #${i}`)
    const scaled = helpers.png_scaled_size(buffer, 96)
    assert.ok(Number.isInteger(scaled) && scaled >= 0)
    const thumb = helpers.png_thumbnail(buffer, 96)
    assert.ok(Number.isInteger(thumb) && thumb >= 0)
    const dataUrl = helperText(helpers.png_thumbnail_data_url, buffer, 96)
    assert.ok(typeof dataUrl === 'string')
    cases++
  }
  countFuzz(cases)
})

test('runtime-helpers cookie parser and jar survive 200 mutated cookie buffers without Wasm traps', () => {
  const bases = [
    Buffer.from('a=b; Path=/; Secure; HttpOnly', 'utf8'),
    Buffer.from('sid=abc123; Domain=.Example.Test; Path=/app; Max-Age=3600', 'utf8'),
    Buffer.from('a=b; Expires=Wed, 31 Dec 2036 23:59:59 GMT; SameSite=Lax', 'utf8'),
    Buffer.from('alpha=one,two; Expires=Tue, 18 Oct 2011 07:05:03 GMT', 'utf8'),
    Buffer.from('a=; Secure; Path=/; Max-Age=0', 'utf8'),
    Buffer.from('x=y; SameSite=None; Partitioned', 'utf8'),
  ]
  const rng = makeRng(0xc0011e)
  const now = 1800000000000
  let cases = 0
  for (let i = 0; i < 200; i++) {
    let buffer
    if (i % 3 === 0) {
      const length = randInt(rng, 0, 120)
      const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789=; ,./\\"\'%+-\t\r\n\0:'
      let text = ''
      for (let j = 0; j < length; j++) text += alphabet[Math.floor(rng() * alphabet.length)]
      buffer = Buffer.from(text, 'utf8')
    } else {
      buffer = mutateBuffer(rng, pick(rng, bases), ['=;', '; Path=/../', '; Domain=.', '; Max-Age=-1', '; Expires=bogus'])
    }
    const parsedText = helperText(helpers.cookie_parse, buffer)
    if (parsedText.length > 0) {
      const parsed = JSON.parse(parsedText)
      assert.ok(parsed !== null && typeof parsed === 'object', `cookie_parse object #${i}`)
      assert.equal(typeof parsed.key, 'string')
      assert.equal(typeof parsed.value, 'string')
    }
    const cookieString = helperText(helpers.cookie_cookie_string, buffer)
    assert.equal(typeof cookieString, 'string')
    const dateMs = helpers.cookie_date_ms(buffer)
    assert.ok(Number.isFinite(dateMs), `cookie_date_ms #${i}`)
    const secure = helpers.cookie_secure_url(buffer)
    assert.equal(typeof secure, 'boolean')
    const split = helperText(helpers.cookie_split_combined, buffer)
    assert.equal(typeof split, 'string')
    const defaultPath = helperText(helpers.cookie_default_path, buffer)
    assert.equal(typeof defaultPath, 'string')
    const canonicalDomain = helperText(helpers.cookie_canonical_domain, buffer)
    assert.equal(typeof canonicalDomain, 'string')
    const storeText = helperText(helpers.cookie_store, buffer, 'https://example.test/app/page', now)
    if (storeText.length > 0) {
      const stored = JSON.parse(storeText)
      assert.equal(typeof stored, 'object')
    }
    const header = helperText(helpers.cookie_header, buffer, 'https://example.test/app/page', 'https://example.test/app', now)
    assert.equal(typeof header, 'string')
    const allText = helperText(helpers.cookie_all, buffer, 'https://example.test/app/page', now)
    if (allText.length > 0) {
      const all = JSON.parse(allText)
      assert.ok(Array.isArray(all), `cookie_all array #${i}`)
    }
    const toStr = helperText(helpers.cookie_to_string, buffer, 'https://example.test/app/page', now)
    assert.equal(typeof toStr, 'string')
    const host = pick(rng, ['example.test', 'sub.example.test', 'badexample.test', '', '127.0.0.1', 'a..b'])
    const domain = pick(rng, ['example.test', '.example.test', 'com', '', '.', 'test'])
    assert.equal(typeof helpers.cookie_domain_match(host, domain), 'boolean')
    const reqPath = pick(rng, ['/', '/app', '/app/x', '/application', '', '/a/../b'])
    const cookiePath = pick(rng, ['/', '/app', '/app/', '', '/a b'])
    assert.equal(typeof helpers.cookie_path_match(reqPath, cookiePath), 'boolean')
    // Random URL text into the URL-backed cookie helper must also never trap.
    const randomUrl = Buffer.from(mutateBuffer(rng, Buffer.from('https://example.test/a/b?x=1'), ['://', '\0', '%zz'])).toString('latin1')
    assert.equal(typeof helpers.cookie_secure_url(randomUrl), 'boolean')
    cases++
  }
  countFuzz(cases)
})

// ===========================================================================
// audio-dsp
// ===========================================================================

const audioWs = dsp.bytes
const PCM = 0
const PCM_OUT = 65536
const WAV = 1048576
const INFO = 2097152
const OUT = 3145728
const WORKSPACE = 16777216

function writeF32(offset, values) {
  const array = values instanceof Float32Array ? values : Float32Array.from(values)
  audioWs.set(new Uint8Array(array.buffer, array.byteOffset, array.byteLength), offset)
}

function readF32(offset, count) {
  return Array.from(new Float32Array(audioWs.buffer, audioWs.byteOffset + offset, count))
}

function readU64(offset, count) {
  const view = new DataView(audioWs.buffer, audioWs.byteOffset + offset, count * 8)
  const out = []
  for (let i = 0; i < count; i++) out.push(Number(view.getBigUint64(i * 8, true)))
  return out
}

function readF64Slot(offset) {
  return new DataView(audioWs.buffer, audioWs.byteOffset + offset, 8).getFloat64(0, true)
}

function audioBytes(offset, length) {
  return Buffer.from(audioWs.subarray(offset, offset + length))
}

function writeAudioBytes(offset, bytes) {
  audioWs.set(bytes, offset)
}

function approx(actual, expected, eps = 1e-5, label = '') {
  assert.ok(
    Number.isFinite(actual) && Math.abs(actual - expected) <= eps,
    `${label ? label + ': ' : ''}expected ${expected} +/- ${eps}, got ${actual}`,
  )
}

test('audio-dsp WAV PCM16 encode->parse->decode is exact for integer PCM16 samples', () => {
  const rng = makeRng(0x16b17)
  const pcm16Values = [
    -32768, -32767, -16384, -1024, -1, 0, 1, 1024, 16384, 32766, 32767,
  ]
  let cases = 0
  const configs = []
  for (const channels of [1, 2, 3, 4]) {
    for (const frames of [1, 2, 3, 4, 7, 16]) {
      configs.push({ channels, frames, sampleRate: pick(rng, [8000, 44100, 48000, 96000]) })
    }
  }
  for (let i = 0; i < 30; i++) {
    configs.push({
      channels: randInt(rng, 1, 8),
      frames: randInt(rng, 1, 128),
      sampleRate: pick(rng, [8000, 11025, 22050, 44100, 48000, 96000]),
    })
  }
  for (const { channels, frames, sampleRate } of configs) {
    const samples = new Float32Array(frames * channels)
    for (let i = 0; i < samples.length; i++) {
      const value = i < pcm16Values.length ? pcm16Values[i] : randInt(rng, -32768, 32767)
      samples[i] = Math.fround(value / 32768)
    }
    writeF32(PCM, samples)
    const encoded = dsp.wav_encode(PCM, frames, channels, sampleRate, 16, 1, WAV, 65536)
    const dataSize = frames * channels * 2
    const pad = dataSize & 1
    assert.equal(encoded, 44 + dataSize + pad, `wav size ${frames}x${channels}`)
    const head = audioBytes(WAV, 44)
    assert.equal(head.toString('ascii', 0, 4), 'RIFF')
    assert.equal(head.readUInt32LE(4), encoded - 8)
    assert.equal(head.toString('ascii', 8, 12), 'WAVE')
    assert.equal(head.toString('ascii', 12, 16), 'fmt ')
    assert.equal(head.readUInt32LE(16), 16)
    assert.equal(head.readUInt16LE(20), 1)
    assert.equal(head.readUInt16LE(22), channels)
    assert.equal(head.readUInt32LE(24), sampleRate)
    assert.equal(head.readUInt32LE(28), sampleRate * channels * 2)
    assert.equal(head.readUInt16LE(32), channels * 2)
    assert.equal(head.readUInt16LE(34), 16)
    assert.equal(head.toString('ascii', 36, 40), 'data')
    assert.equal(head.readUInt32LE(40), dataSize)
    if (pad) assert.equal(audioWs[WAV + 44 + dataSize], 0)

    assert.equal(dsp.wav_parse(WAV, encoded, INFO), 1, `parse ${frames}x${channels}`)
    const info = readU64(INFO, 12)
    assert.deepEqual(info.slice(0, 8), [
      1, channels, sampleRate, 16, channels * 2, WAV + 44, dataSize, frames,
    ])
    approx(readF64Slot(INFO + 64), frames / sampleRate, 1e-12, 'duration slot')
    assert.equal(info[9], sampleRate * channels * 2)
    assert.equal(info[10], 44)
    approx(dsp.wav_duration(WAV, encoded), frames / sampleRate, 1e-12, 'wav_duration')

    assert.equal(dsp.wav_decode(WAV, encoded, PCM_OUT, frames), frames)
    const decoded = readF32(PCM_OUT, frames * channels)
    assert.equal(decoded.length, samples.length)
    for (let i = 0; i < decoded.length; i++) {
      assert.equal(decoded[i], samples[i], `sample ${i} (${frames}x${channels})`)
    }
    if (frames > 1) {
      const half = Math.floor(frames / 2)
      assert.equal(dsp.wav_decode(WAV, encoded, PCM_OUT, half), half)
      const partial = readF32(PCM_OUT, half * channels)
      for (let i = 0; i < partial.length; i++) assert.equal(partial[i], samples[i])
    }
    cases++
  }
  countFuzz(cases)

  // Invalid encoder arguments are rejected rather than trapping.
  writeF32(PCM, [0.25, -0.25])
  assert.equal(dsp.wav_encode(PCM, 2, 0, 48000, 16, 1, WAV, 4096), 0)
  assert.equal(dsp.wav_encode(PCM, 2, 9, 48000, 16, 1, WAV, 4096), 0)
  assert.equal(dsp.wav_encode(PCM, 2, 1, 0, 16, 1, WAV, 4096), 0)
  assert.equal(dsp.wav_encode(PCM, 2, 1, 48000, 12, 1, WAV, 4096), 0)
  assert.equal(dsp.wav_encode(PCM, 2, 1, 48000, 64, 3, WAV, 4096), 0)
  assert.equal(dsp.wav_encode(PCM, 2, 1, 48000, 16, 2, WAV, 4096), 0)
  assert.equal(dsp.wav_encode(PCM, 2, 1, 48000, 16, 1, PCM + 4, 4096), 0)
  assert.equal(dsp.wav_parse(WAV, 42, INFO), 0)
  writeF32(PCM, [0, 0.25, -0.25])
  const validTiny = dsp.wav_encode(PCM, 3, 1, 48000, 16, 1, WAV, 4096)
  assert.ok(validTiny > 44)
  assert.equal(dsp.wav_parse(WAV, validTiny, INFO), 1)
  assert.equal(dsp.wav_parse(WAV, WORKSPACE, INFO), 0)
})

test('audio-dsp stereo pan law, pan_mono energy and soft_clip bounds hold over random inputs', () => {
  const rng = makeRng(0x9a2e1a)
  for (let i = 0; i <= 400; i++) {
    const pan = -2 + i * 0.01
    const l = dsp.pan_gain_l(pan)
    const r = dsp.pan_gain_r(pan)
    assert.ok(l >= -1e-12 && l <= 1 + 1e-12, `gain_l ${pan}`)
    assert.ok(r >= -1e-12 && r <= 1 + 1e-12, `gain_r ${pan}`)
    approx(l * l + r * r, 1, 1e-12, `pan energy ${pan.toFixed(2)}`)
    if (pan < -0.5) assert.ok(l > r)
    if (pan < -0.5) assert.ok(l > r)
    if (pan > 0.5) assert.ok(r > l)
    if (pan >= 1) assert.equal(l, 0)
    if (pan >= 1) assert.equal(r, 1)
    if (pan <= -1) assert.equal(l, 1)
    if (pan <= -1) assert.equal(r, 0)
  }
  assert.equal(dsp.pan_gain_l(-1), 1)
  assert.equal(dsp.pan_gain_r(-1), 0)
  assert.equal(dsp.pan_gain_l(1), 0)
  assert.equal(dsp.pan_gain_r(1), 1)
  approx(dsp.pan_gain_l(0), Math.SQRT1_2, 1e-12, 'center L')
  approx(dsp.pan_gain_r(0), Math.SQRT1_2, 1e-12, 'center R')
  assert.equal(dsp.pan_gain_l(-100), 1)
  assert.equal(dsp.pan_gain_r(100), 1)

  let cases = 0
  for (let trial = 0; trial < 40; trial++) {
    const frames = randInt(rng, 1, 64)
    const samples = new Float32Array(frames)
    for (let i = 0; i < frames; i++) samples[i] = (rng() * 2 - 1) * 0.45
    const pan = rng() * 2 - 1
    const gain = rng() * 0.9
    writeF32(PCM, samples)
    assert.equal(dsp.pan_mono(PCM, OUT, frames, gain, pan, false), frames)
    const stereo = readF32(OUT, frames * 2)
    const gl = dsp.pan_gain_l(pan)
    const gr = dsp.pan_gain_r(pan)
    for (let i = 0; i < frames; i++) {
      const scaled = samples[i] * gain
      approx(stereo[i * 2], scaled * gl, 1e-6, `pan L ${trial}:${i}`)
      approx(stereo[i * 2 + 1], scaled * gr, 1e-6, `pan R ${trial}:${i}`)
      approx(stereo[i * 2] ** 2 + stereo[i * 2 + 1] ** 2, scaled * scaled, 2e-6, `pan energy sample ${trial}:${i}`)
    }
    // Soft clip keeps large samples inside [-1, 1].
    writeF32(PCM, [3, -3, 0.5, 0])
    assert.equal(dsp.pan_mono(PCM, OUT, 4, 2, -0.3, true), 4)
    const clipped = readF32(OUT, 8)
    assert.ok(clipped.every(v => Number.isFinite(v) && Math.abs(v) <= 1 + 1e-7))
    cases++
  }
  countFuzz(cases)

  for (const x of [-1000, -3, -1, -0.1, 0, 0.1, 1, 3, 1000]) {
    const y = dsp.soft_clip(x)
    assert.ok(y >= -1 && y <= 1)
    approx(y, x / Math.sqrt(1 + x * x), 1e-12, `soft_clip ${x}`)
    assert.equal(dsp.soft_clip(-x), -dsp.soft_clip(x))
  }
  assert.equal(dsp.soft_clip(Number.NaN), 0)
  assert.equal(dsp.pan_mono(PCM, PCM + 4, 4, 1, 0, false), 0)
  assert.equal(dsp.pan_mono(PCM, OUT, 0, 1, 0, false), 0)
})

test('audio-dsp linear resampler preserves exact lengths, interpolation continuity and endpoints', () => {
  const rng = makeRng(0x4e5a3b1e)
  const ceilRatio = (srcFrames, srcRate, dstRate) => {
    if (srcFrames === 0 || srcRate === 0 || dstRate === 0) return 0
    const numerator = BigInt(srcFrames) * BigInt(dstRate)
    const denominator = BigInt(srcRate)
    return Number((numerator + denominator - 1n) / denominator)
  }
  const rates = [8000, 11025, 16000, 22050, 24000, 44100, 48000, 96000]
  assert.equal(dsp.resample_length(0, 48000, 44100), 0)
  assert.equal(dsp.resample_length(100, 0, 44100), 0)
  assert.equal(dsp.resample_length(100, 44100, 0), 0)
  assert.equal(dsp.resample_length(48000, 48000, 24000), 24000)
  assert.equal(dsp.resample_length(44100, 44100, 48000), 48000)
  assert.equal(dsp.resample_length(44100, 48000, 48000), 44100)
  assert.equal(dsp.resample_length(1000, 8000, 44100), 5513)
  let cases = 0
  for (let i = 0; i < 200; i++) {
    const srcFrames = randInt(rng, 1, 20000)
    const srcRate = pick(rng, rates)
    const dstRate = pick(rng, rates)
    assert.equal(dsp.resample_length(srcFrames, srcRate, dstRate), ceilRatio(srcFrames, srcRate, dstRate))
    cases++
  }

  function referenceResample(source, srcFrames, channels, srcRate, dstRate, cap) {
    const wanted = ceilRatio(srcFrames, srcRate, dstRate)
    const outFrames = Math.min(cap, wanted)
    const out = new Float32Array(outFrames * channels)
    const ratio = srcRate / dstRate
    const lastSrc = srcFrames - 1
    for (let f = 0; f < outFrames; f++) {
      const pos = f * ratio
      if (pos >= lastSrc) {
        for (let c = 0; c < channels; c++) out[f * channels + c] = source[lastSrc * channels + c]
      } else {
        const i0 = Math.floor(pos)
        const i1 = Math.min(srcFrames - 1, i0 + 1)
        const frac = pos - i0
        for (let c = 0; c < channels; c++) {
          const a = source[i0 * channels + c]
          const b = source[i1 * channels + c]
          out[f * channels + c] = a + (b - a) * frac
        }
      }
    }
    return { out, wanted }
  }

  for (let trial = 0; trial < 60; trial++) {
    const channels = pick(rng, [1, 2, 3])
    const srcFrames = randInt(rng, 1, 200)
    const srcRate = pick(rng, rates)
    const dstRate = pick(rng, rates)
    const source = Float32Array.from({ length: srcFrames * channels }, () => rng() * 2 - 1)
    writeF32(PCM, source)
    const wanted = ceilRatio(srcFrames, srcRate, dstRate)
    const cap = rng() < 0.25 ? randInt(rng, 1, wanted) : wanted + randInt(rng, 0, 16)
    const written = dsp.resample_linear(PCM, srcFrames, channels, srcRate, dstRate, OUT, cap)
    const expected = referenceResample(source, srcFrames, channels, srcRate, dstRate, cap)
    assert.equal(written, Math.min(cap, wanted), `resample frames ${trial}`)
    assert.equal(written, expected.out.length / channels)
    const actual = readF32(OUT, written * channels)
    for (let i = 0; i < actual.length; i++) {
      approx(actual[i], expected.out[i], 2e-5, `resample ${trial}:${i}`)
    }
    if (written > 0) {
      approx(actual[0], source[0], 1e-7, `resample first sample ${trial}`)
    }
    // Continuity: output never overshoots source extrema (linear convex combination).
    const min = Math.min(...source)
    const max = Math.max(...source)
    assert.ok(actual.every(v => v >= min - 1e-6 && v <= max + 1e-6), `resample bounds ${trial}`)
    cases++
  }
  countFuzz(cases)

  // Identity rate copies exact samples; a constant stays constant; ramp stays monotonic.
  const identity = Float32Array.from({ length: 128 }, (_, i) => Math.sin(i * 0.31) * 0.7)
  writeF32(PCM, identity)
  assert.equal(dsp.resample_linear(PCM, 128, 1, 48000, 48000, OUT, 128), 128)
  assert.deepEqual(readF32(OUT, 128), Array.from(identity))
  assert.equal(dsp.resample_linear(PCM, 128, 1, 48000, 48000, OUT, 64), 64)
  assert.deepEqual(readF32(OUT, 64), Array.from(identity.slice(0, 64)))
  writeF32(PCM, new Array(40).fill(0.375))
  assert.equal(dsp.resample_linear(PCM, 40, 1, 48000, 22050, OUT, 100), ceilRatio(40, 48000, 22050))
  approx(Math.max(...readF32(OUT, ceilRatio(40, 48000, 22050))), 0.375, 1e-7, 'constant resample')
  const ramp = Float32Array.from({ length: 64 }, (_, i) => i / 63)
  writeF32(PCM, ramp)
  const rampOutFrames = dsp.resample_linear(PCM, 64, 1, 48000, 44100, OUT, 1000)
  const rampOut = readF32(OUT, rampOutFrames)
  for (let i = 1; i < rampOut.length; i++) assert.ok(rampOut[i] >= rampOut[i - 1] - 1e-7, 'ramp monotonic')
  assert.equal(dsp.resample_linear(PCM, 64, 1, 48000, 44100, OUT, 0), 0)
  assert.equal(dsp.resample_linear(PCM, 64, 0, 48000, 44100, OUT, 100), 0)
  assert.equal(dsp.resample_linear(PCM, 64, 9, 48000, 44100, OUT, 100), 0)
  assert.equal(dsp.resample_linear(PCM, 64, 1, 48000, 0, OUT, 100), 0)
  assert.equal(dsp.resample_linear(PCM, 64, 1, 48000, 44100, PCM + 4, 100), 0)
})

test('audio-dsp dBFS metering is monotonic and bounds average <= peak', () => {
  const rng = makeRng(0xdbf5)
  const amplitudes = [0, 1e-12, 1e-9, 1e-8, 1e-6, 1e-4, 1e-3, 0.01, 0.1, 0.25, 0.5, Math.SQRT1_2, 1, 1.5, 2, 10]
  let previous = -Infinity
  for (const amplitude of amplitudes) {
    const db = dsp.to_db(amplitude)
    assert.ok(Number.isFinite(db) && db >= -160 && db <= 0, `to_db(${amplitude}) = ${db}`)
    assert.ok(db >= previous - 1e-12, 'to_db monotonic non-decreasing')
    assert.ok(db >= previous, 'to_db monotonic non-decreasing')
    previous = db
    if (amplitude > 1e-9 && amplitude <= 1) {
      approx(db, 20 * Math.log10(amplitude), 1e-9, `to_db ${amplitude}`)
    }
  }
  assert.equal(dsp.to_db(0), -160)
  assert.equal(dsp.to_db(1e-9), -160)
  assert.equal(dsp.to_db(Number.NaN), -160)
  assert.equal(dsp.to_db(-1), -160)
  assert.equal(dsp.to_db(1), 0)
  assert.equal(dsp.to_db(2), 0)
  let cases = 0
  for (let i = 0; i < 150; i++) {
    const a = rng() * 2 - 0.1
    const b = rng() * 2 - 0.1
    const low = Math.min(a, b)
    const high = Math.max(a, b)
    assert.ok(dsp.to_db(low) <= dsp.to_db(high) + 1e-12, `to_db pair ${low} ${high}`)
    assert.ok(dsp.to_db(a) >= -160 && dsp.to_db(a) <= 0)
    cases++
  }

  const frames = 2400
  const stereo = new Float32Array(frames * 2)
  for (let f = 0; f < frames; f++) {
    stereo[f * 2] = Math.sin((2 * Math.PI * 440 * f) / 48000) * 0.6
    stereo[f * 2 + 1] = Math.cos((2 * Math.PI * 220 * f) / 48000) * 0.3
  }
  writeF32(PCM, stereo)
  const volumes = [0, 0.01, 0.1, 0.25, 0.5, 0.75, 1, 1.5, 2]
  let prevAvg = -Infinity
  let prevPeak = -Infinity
  for (const volume of volumes) {
    assert.equal(dsp.meter_channel(PCM, frames, 2, 0, 0, frames, volume, OUT), 1)
    const avg = readF64Slot(OUT)
    const peak = readF64Slot(OUT + 8)
    assert.ok(avg >= -160 && avg <= 0, `avg ${volume}`)
    assert.ok(peak >= -160 && peak <= 0, `peak ${volume}`)
    assert.ok(avg <= peak + 1e-9, `avg <= peak at volume ${volume}`)
    assert.ok(avg >= prevAvg - 1e-9, `avg monotonic at volume ${volume}`)
    assert.ok(peak >= prevPeak - 1e-9, `peak monotonic at volume ${volume}`)
    prevAvg = avg
    prevPeak = peak
    cases++
  }
  assert.equal(dsp.meter_channel(PCM, frames, 2, 0, 0, frames, 0, OUT), 1)
  assert.equal(readF64Slot(OUT), -160)
  assert.equal(readF64Slot(OUT + 8), -160)

  for (let trial = 0; trial < 30; trial++) {
    const nFrames = randInt(rng, 1, 1024)
    const channels = randInt(rng, 1, 4)
    const buffer = new Float32Array(nFrames * channels)
    for (let i = 0; i < buffer.length; i++) buffer[i] = (rng() * 2 - 1) * 0.9
    writeF32(PCM, buffer)
    const outChannels = randInt(rng, 0, 8)
    const expectedChannels = outChannels === 0 ? 2 : outChannels
    const v1 = rng()
    const v2 = v1 + rng() * (1 - v1)
    assert.equal(dsp.meter_levels(PCM, nFrames, channels, 48000, 0, v1, outChannels, OUT), expectedChannels)
    const levels1 = Array.from({ length: expectedChannels }, (_, ch) => [readF64Slot(OUT + ch * 8), readF64Slot(OUT + 64 + ch * 8)])
    assert.equal(dsp.meter_levels(PCM, nFrames, channels, 48000, 0, v2, outChannels, OUT), expectedChannels)
    const levels2 = Array.from({ length: expectedChannels }, (_, ch) => [readF64Slot(OUT + ch * 8), readF64Slot(OUT + 64 + ch * 8)])
    for (let ch = 0; ch < expectedChannels; ch++) {
      assert.ok(levels1[ch][0] >= -160 && levels1[ch][0] <= 0)
      assert.ok(levels1[ch][1] >= -160 && levels1[ch][1] <= 0)
      assert.ok(levels1[ch][0] <= levels1[ch][1] + 1e-9)
      assert.ok(levels2[ch][0] >= -160 && levels2[ch][0] <= 0)
      assert.ok(levels2[ch][1] >= -160 && levels2[ch][1] <= 0)
      assert.ok(levels2[ch][0] <= levels2[ch][1] + 1e-9)
      assert.ok(levels2[ch][0] >= levels1[ch][0] - 1e-9, `meter avg monotonic ch${ch}`)
      assert.ok(levels2[ch][1] >= levels1[ch][1] - 1e-9, `meter peak monotonic ch${ch}`)
    }
    for (let ch = expectedChannels; ch < 8; ch++) {
      assert.equal(readF64Slot(OUT + ch * 8), -160)
      assert.equal(readF64Slot(OUT + 64 + ch * 8), -160)
    }
    cases++
  }
  // Silence and zero-length windows stay at the dB floor.
  writeF32(PCM, new Float32Array(64 * 2))
  assert.equal(dsp.meter_channel(PCM, 64, 2, 0, 0, 64, 1, OUT), 1)
  assert.equal(readF64Slot(OUT), -160)
  assert.equal(readF64Slot(OUT + 8), -160)
  assert.equal(dsp.meter_levels(PCM, 0, 2, 48000, 0, 1, 2, OUT), 2)
  assert.equal(readF64Slot(OUT), -160)
  assert.equal(readF64Slot(OUT + 64), -160)
  assert.equal(dsp.meter_channel(PCM, 64, 2, 2, 0, 64, 1, OUT), 0)
  assert.equal(dsp.meter_levels(PCM, 64, 2, 0, 0, 1, 2, OUT), 0)
  assert.equal(dsp.meter_channel(PCM, 64, 2, 0, 0, 64, 1, WORKSPACE - 8), 0)
  countFuzz(cases)
})

test('audio-dsp tone and haptic synthesis stay finite, bounded, deterministic and correctly sized', () => {
  const rng = makeRng(0x70ae)
  const sampleRates = [8000, 16000, 44100, 48000]
  const durations = [10, 20, 40, 80]
  let cases = 0
  for (let trial = 0; trial < 80; trial++) {
    const sampleRate = pick(rng, sampleRates)
    const durationMs = pick(rng, durations)
    const totalFrames = sampleRate * durationMs / 1000
    const maxFrames = rng() < 0.3 ? randInt(rng, 1, totalFrames - 1) : totalFrames + randInt(rng, 0, 32)
    const freq = pick(rng, [20, 220, 440, 1000, 8000, 15000, 20000])
    const waveform = randInt(rng, 0, 3)
    const gain = pick(rng, [0, 0.25, 0.8, 1, 1.5, 3])
    const attack = pick(rng, [0, 1, 5, 10, 25])
    const decay = pick(rng, [0, 2, 8, 20])
    const sustain = rng()
    const release = pick(rng, [0, 1, 5, 15, 30])
    const pan = rng() * 2.4 - 1.2
    const seed = randInt(rng, 0, 0xffffffff)
    const written = dsp.synth_tone(
      OUT, maxFrames, sampleRate, freq, waveform, gain, attack, decay, sustain,
      release, durationMs, pan, seed,
    )
    const expectedFrames = Math.min(maxFrames, totalFrames)
    assert.equal(written, expectedFrames, `synth_tone frames #${trial}`)
    const samples = readF32(OUT, written * 2)
    assert.equal(samples.length, written * 2)
    for (let i = 0; i < samples.length; i++) {
      assert.ok(Number.isFinite(samples[i]), `tone finite #${trial}:${i}`)
      assert.ok(Math.abs(samples[i]) <= 1 + 1e-6, `tone bounded #${trial}:${i} got ${samples[i]}`)
    }
    // Deterministic repeated call.
    const firstCopy = samples.slice()
    assert.equal(dsp.synth_tone(
      OUT, maxFrames, sampleRate, freq, waveform, gain, attack, decay, sustain,
      release, durationMs, pan, seed,
    ), expectedFrames)
    assert.deepEqual(readF32(OUT, written * 2), firstCopy, `tone deterministic #${trial}`)
    cases++
  }
  // Explicit endpoints: hard-left pan silences right channel; noise seed sensitivity; release tail.
  assert.equal(dsp.synth_tone(OUT, 1000, 48000, 440, 1, 1, 0, 0, 1, 0, 20, -1, 7), 960)
  const hardLeft = readF32(OUT, 960 * 2)
  for (let f = 0; f < 960; f++) assert.equal(Math.abs(hardLeft[f * 2 + 1]), 0)
  assert.ok(hardLeft.some(v => v !== 0))
  assert.equal(dsp.synth_tone(OUT, 1000, 48000, 440, 3, 1, 0, 0, 1, 0, 20, -1, 42), 960)
  const noiseA = readF32(OUT, 960 * 2)
  assert.equal(dsp.synth_tone(OUT, 1000, 48000, 440, 3, 1, 0, 0, 1, 0, 20, -1, 42), 960)
  assert.deepEqual(readF32(OUT, 960 * 2), noiseA, 'noise deterministic')
  assert.equal(dsp.synth_tone(OUT, 1000, 48000, 440, 3, 1, 0, 0, 1, 0, 20, -1, 43), 960)
  assert.notDeepEqual(readF32(OUT, 960 * 2), noiseA, 'noise seed changes output')
  assert.equal(dsp.synth_tone(OUT, 4000, 48000, 440, 0, 1, 0, 0, 1, 20, 80, 0, 1), 3840)
  const withRelease = readF32(OUT, 3840 * 2)
  assert.equal(withRelease[3839 * 2], 0)
  assert.equal(withRelease[3839 * 2 + 1], 0)
  assert.equal(dsp.synth_tone(OUT, 0, 48000, 440, 0, 1, 0, 0, 1, 0, 20, 0, 1), 0)
  assert.equal(dsp.synth_tone(OUT, 100, 0, 440, 0, 1, 0, 0, 1, 0, 20, 0, 1), 0)
  assert.equal(dsp.synth_tone(OUT, 100, 48000, 440, 4, 1, 0, 0, 1, 0, 20, 0, 1), 0)
  assert.equal(dsp.synth_tone(OUT, 100, 48000, Number.NaN, 0, 1, 0, 0, 1, 0, 20, 0, 1), 0)
  assert.equal(dsp.synth_tone(OUT, 100, 48000, 440, 0, Number.NaN, 0, 0, 1, 0, 20, 0, 1), 0)
  assert.equal(dsp.synth_tone(OUT, 100, 48000, 440, 0, 1, 0, 0, 1, 0, 0, 0, 1), 0)
  assert.equal(dsp.synth_tone(WORKSPACE - 4, 100, 48000, 440, 0, 1, 0, 0, 1, 0, 20, 0, 1), 0)

  for (let trial = 0; trial < 80; trial++) {
    const sampleRate = pick(rng, sampleRates)
    const durationMs = pick(rng, durations)
    const totalFrames = sampleRate * durationMs / 1000
    const maxFrames = rng() < 0.3 ? randInt(rng, 1, totalFrames - 1) : totalFrames + randInt(rng, 0, 32)
    const style = randInt(rng, 0, 5)
    const intensity = pick(rng, [-0.5, 0, 0.1, 0.35, 0.7, 1, 1.5, 2])
    const sharpness = pick(rng, [-0.2, 0, 0.25, 0.5, 0.75, 1, 1.5])
    const written = dsp.synth_haptic(OUT, maxFrames, sampleRate, style, intensity, sharpness, durationMs)
    const expectedFrames = Math.min(maxFrames, totalFrames)
    assert.equal(written, expectedFrames, `synth_haptic frames #${trial}`)
    const samples = readF32(OUT, written * 2)
    const level = Math.max(0, Math.min(1, intensity))
    for (let f = 0; f < written; f++) {
      const l = samples[f * 2]
      const r = samples[f * 2 + 1]
      assert.ok(Number.isFinite(l) && Number.isFinite(r))
      assert.ok(Math.abs(l) <= 1 + 1e-6 && Math.abs(r) <= 1 + 1e-6)
      assert.ok(Math.abs(l) <= level + 1e-6, `haptic intensity bound #${trial}:${f}`)
      assert.equal(l, r, `haptic stereo parity #${trial}:${f}`)
      if (level === 0) assert.equal(Math.abs(l), 0)
    }
    if (written > 0) assert.equal(Math.abs(samples[0]), 0, `haptic starts at zero #${trial}`)
    const firstCopy = samples.slice()
    assert.equal(dsp.synth_haptic(OUT, maxFrames, sampleRate, style, intensity, sharpness, durationMs), expectedFrames)
    assert.deepEqual(readF32(OUT, written * 2), firstCopy, `haptic deterministic #${trial}`)
    cases++
  }
  assert.equal(dsp.synth_haptic(OUT, 10000, 48000, 1, 0.8, 0.5, 30), 1440)
  const haptic = readF32(OUT, 1440 * 2)
  let peak = 0
  for (let f = 0; f < 1440; f++) {
    assert.equal(haptic[f * 2], haptic[f * 2 + 1])
    peak = Math.max(peak, Math.abs(haptic[f * 2]))
  }
  assert.ok(peak > 0.1 && peak <= 0.8 + 1e-6, `haptic peak ${peak}`)
  assert.equal(dsp.synth_haptic(OUT, 10000, 48000, 1, 0, 0.5, 30), 1440)
  assert.ok(readF32(OUT, 1440 * 2).every(v => v === 0))
  assert.equal(dsp.synth_haptic(OUT, 100, 48000, 1, 1, 0.5, 0), 0)
  assert.equal(dsp.synth_haptic(OUT, 100, 0, 1, 1, 0.5, 30), 0)
  assert.equal(dsp.synth_haptic(OUT, 0, 48000, 1, 1, 0.5, 30), 0)
  assert.equal(dsp.synth_haptic(WORKSPACE - 4, 100, 48000, 1, 1, 0.5, 30), 0)
  countFuzz(cases)
})

test('fuzz and property suite executed the expected workload', () => {
  assert.ok(FUZZ_CASES >= 1000, `expected a large fuzz workload, got ${FUZZ_CASES}`)
  console.log(`blood-w9 fuzz/property cases executed: ${FUZZ_CASES}`)
})
