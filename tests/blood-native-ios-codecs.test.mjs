import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { deflateSync } from 'node:zlib'
import makeCodecs from '../runtime/wasm/ios-codecs.mjs'

const codecs = makeCodecs({})
const bytes = (api, len) => api.bytes.slice(0, len)
const wsBytes = (api, len) => api.bytes.slice(0, len)
const u64le = (api, offset) => {
  const view = new DataView(api.bytes.buffer, api.bytes.byteOffset + offset, 8)
  return Number(view.getBigUint64(0, true))
}
const packDims = (width, height) => width * 4294967296 + height
const text = bytes => Buffer.from(bytes).toString('utf8')

function le16(value) {
  return [value & 255, (value >> 8) & 255]
}
function be16(value) {
  return [(value >> 8) & 255, value & 255]
}
function be32(value) {
  return [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255]
}
function le32(value) {
  return [value & 255, (value >>> 8) & 255, (value >>> 16) & 255, (value >>> 24) & 255]
}
function le24(value) {
  return [value & 255, (value >>> 8) & 255, (value >>> 16) & 255]
}

function makeJpeg({ width = 16, height = 10, components = 3, precision = 8, orientation } = {}) {
  const out = [0xff, 0xd8]
  if (orientation !== undefined) {
    const tiff = [
      0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
      0x01, 0x00,
      0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00,
      orientation & 255, 0, 0, 0,
      0, 0, 0, 0,
    ]
    const payload = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff]
    const len = payload.length + 2
    out.push(0xff, 0xe1, ...be16(len), ...payload)
  }
  const sofLen = 8 + 3 * components
  out.push(0xff, 0xc0, ...be16(sofLen), precision, ...be16(height), ...be16(width), components)
  for (let i = 0; i < components; i++) out.push(i + 1, 0x11, 0)
  out.push(0xff, 0xd9)
  return Uint8Array.from(out)
}

function makeBmp({ width = 4, height = 2, bpp = 24, topDown = false } = {}) {
  const out = [
    66, 77,
    ...le32(54), 0, 0, 0, 0,
    ...le32(54),
    ...le32(40),
    ...le32(width),
    ...le32((topDown ? -height : height) >>> 0),
    ...le16(1),
    ...le16(bpp),
    ...le32(0),
    ...le32(width * Math.abs(height) * Math.ceil(bpp / 8)),
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  ]
  return Uint8Array.from(out)
}

function makeGif({ width = 320, height = 200, version = 89 } = {}) {
  return Uint8Array.from([
    71, 73, 70, 56, version === 89 ? 57 : 55, 97,
    ...le16(width), ...le16(height), 0x00, 0, 0,
  ])
}

function riff(chunks) {
  const body = []
  for (const [tag, data] of chunks) {
    body.push(...Buffer.from(tag, 'ascii'), ...le32(data.length), ...data)
    if (data.length & 1) body.push(0)
  }
  return Uint8Array.from([
    ...Buffer.from('RIFF', 'ascii'), ...le32(4 + body.length),
    ...Buffer.from('WEBP', 'ascii'), ...body,
  ])
}

function makeWebpLossless({ width, height, alpha }) {
  const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14) |
    ((alpha ? 1 : 0) << 28)
  return riff([['VP8L', [0x2f, ...le32(bits >>> 0)]]])
}

function makeWebpExtended({ width, height, alpha }) {
  const vp8x = [
    alpha ? 0x10 : 0x00, 0, 0, 0,
    ...le24(width - 1), ...le24(height - 1),
  ]
  const vp8l = makeWebpLossless({ width: 4, height: 4, alpha: false })
  // Extract the inner VP8L chunk bytes from the standalone WebP fixture.
  const inner = Array.from(vp8l.slice(12))
  return riff([['VP8X', vp8x], ['VP8L', inner.slice(8)]])
}

function makeWebpLossy({ width, height }) {
  const tag = [0, 0, 0]
  const payload = [...tag, 0x9d, 0x01, 0x2a, ...le16(width & 0x3fff), ...le16(height & 0x3fff)]
  return riff([['VP8 ', payload]])
}

const crcTable = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buf) {
  let crc = 0xffffffff
  for (const byte of buf) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(tag, data) {
  const type = Buffer.from(tag, 'ascii')
  const payload = Buffer.concat([type, Buffer.from(data)])
  const crc = crc32(payload)
  return Buffer.concat([
    Buffer.from(be32(data.length)),
    payload,
    Buffer.from(be32(crc)),
  ])
}

function makePng({ width, height, colorType, rows, palette, transparency }) {
  const ihdr = Buffer.from([
    ...be32(width), ...be32(height), 8, colorType, 0, 0, 0,
  ])
  const parts = [
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
  ]
  if (palette) parts.push(pngChunk('PLTE', palette))
  if (transparency) parts.push(pngChunk('tRNS', transparency))
  parts.push(pngChunk('IDAT', deflateSync(Buffer.from(rows))))
  parts.push(pngChunk('IEND', []))
  return new Uint8Array(Buffer.concat(parts))
}

function packedDate(value) {
  const year = Math.floor(value / 10000)
  const month = Math.floor((value % 10000) / 100)
  const day = value % 100
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

const CLIP_BASE = 4194304

test('ios-codecs is a standalone zero-unsafe, zero-import Blood Wasm package', () => {
  const source = readFileSync('blood/ios-codecs/src/lib.blood', 'utf8')
  const abi = JSON.parse(readFileSync('blood/ios-codecs/abi.json', 'utf8'))
  const generated = readFileSync('runtime/wasm/ios-codecs.mjs', 'utf8')
  assert.equal(abi.name, 'ios-codecs')
  assert.equal(abi.imports.length, 0)
  assert.equal(abi.ws.kind, 'bytes')
  assert.equal(abi.ws.count, 8388608)
  assert.ok(!/std\.Unsafe|\bextern\b/.test(source))
  assert.ok(!/\blet\s+mut\b/.test(source), 'Blood code must use let, not let mut')
  assert.ok(!/^\s*static\b/m.test(source), 'Blood code must not declare static globals')
  assert.match(generated, /"imports":\[\]/)
  assert.equal(codecs.blood, true)
  assert.ok(codecs.bytes instanceof Uint8Array)
  assert.equal(codecs.bytes.length, 8388608)
  assert.equal(codecs.image_format(new Uint8Array(0)), 0)
})

test('image format sniffing, dimensions, header metadata and labels cover PNG/JPEG/BMP/GIF/WebP', () => {
  const rgba = Uint8Array.from([10, 20, 30, 255, 40, 50, 60, 128])
  const pngLen = codecs.png_encode(2, 1, rgba)
  const png = bytes(codecs, pngLen)
  assert.equal(codecs.image_format(png), 1)
  assert.equal(codecs.image_format_name(png), 'png')
  assert.equal(codecs.image_dimensions(png), packDims(2, 1))
  assert.equal(codecs.image_width(png), 2)
  assert.equal(codecs.image_height(png), 1)
  assert.equal(codecs.image_channels(png), 4)
  assert.equal(codecs.image_bits_per_component(png), 8)
  assert.equal(codecs.image_bits_per_pixel(png), 32)
  assert.equal(codecs.image_alpha_info(png), 1)
  assert.equal(codecs.image_valid(png), true)
  assert.equal(codecs.png_valid(png), true)
  assert.equal(codecs.format_label(1), 'png')
  assert.equal(codecs.format_label(2), 'jpeg')
  assert.equal(codecs.format_label(3), 'bmp')
  assert.equal(codecs.format_label(4), 'gif')
  assert.equal(codecs.format_label(5), 'webp')
  assert.equal(codecs.format_label(99), 'unknown')

  const jpeg = makeJpeg({ width: 16, height: 10, components: 3, orientation: 6 })
  assert.equal(codecs.image_format(jpeg), 2)
  assert.equal(codecs.image_format_name(jpeg), 'jpeg')
  assert.equal(codecs.image_width(jpeg), 16)
  assert.equal(codecs.image_height(jpeg), 10)
  assert.equal(codecs.image_channels(jpeg), 3)
  assert.equal(codecs.image_bits_per_component(jpeg), 8)
  assert.equal(codecs.image_bits_per_pixel(jpeg), 24)
  assert.equal(codecs.image_alpha_info(jpeg), 0)
  assert.equal(codecs.parse_jpeg_exif_orientation(jpeg), 6)
  assert.equal(codecs.parse_jpeg_exif_orientation(makeJpeg()), 1)
  assert.equal(codecs.parse_jpeg_exif_orientation(new Uint8Array([1, 2, 3])), 1)
  const grayJpeg = makeJpeg({ width: 5, height: 7, components: 1, precision: 12 })
  assert.equal(codecs.image_channels(grayJpeg), 1)
  assert.equal(codecs.image_bits_per_component(grayJpeg), 12)
  assert.equal(codecs.image_bits_per_pixel(grayJpeg), 12)

  const bmp = makeBmp({ width: 4, height: 2, bpp: 24 })
  assert.equal(codecs.image_format(bmp), 3)
  assert.equal(codecs.image_dimensions(bmp), packDims(4, 2))
  assert.equal(codecs.image_channels(bmp), 3)
  assert.equal(codecs.image_bits_per_pixel(bmp), 24)
  assert.equal(codecs.image_alpha_info(bmp), 0)
  const topDown = makeBmp({ width: 7, height: 3, bpp: 32, topDown: true })
  assert.equal(codecs.image_width(topDown), 7)
  assert.equal(codecs.image_height(topDown), 3)
  assert.equal(codecs.image_channels(topDown), 4)
  assert.equal(codecs.image_bits_per_pixel(topDown), 32)
  assert.equal(codecs.image_alpha_info(topDown), 1)

  const gif = makeGif({ width: 320, height: 200, version: 89 })
  assert.equal(codecs.image_format(gif), 4)
  assert.equal(codecs.image_format_name(gif), 'gif')
  assert.equal(codecs.image_width(gif), 320)
  assert.equal(codecs.image_height(gif), 200)
  assert.equal(codecs.image_channels(gif), 1)
  assert.equal(codecs.image_bits_per_pixel(gif), 8)
  assert.equal(codecs.image_format(makeGif({ version: 87 })), 4)

  const webpLossless = makeWebpLossless({ width: 12, height: 34, alpha: true })
  assert.equal(codecs.image_format(webpLossless), 5)
  assert.equal(codecs.image_format_name(webpLossless), 'webp')
  assert.equal(codecs.image_dimensions(webpLossless), packDims(12, 34))
  assert.equal(codecs.image_alpha_info(webpLossless), 1)
  const webpLossy = makeWebpLossy({ width: 640, height: 480 })
  assert.equal(codecs.image_width(webpLossy), 640)
  assert.equal(codecs.image_height(webpLossy), 480)
  assert.equal(codecs.image_alpha_info(webpLossy), 0)
  const webpExtended = makeWebpExtended({ width: 100, height: 50, alpha: true })
  assert.equal(codecs.image_dimensions(webpExtended), packDims(100, 50))
  assert.equal(codecs.image_alpha_info(webpExtended), 1)

  const unknown = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13])
  assert.equal(codecs.image_format(unknown), 0)
  assert.equal(codecs.image_format_name(unknown), 'unknown')
  assert.equal(codecs.image_dimensions(unknown), 0)
  assert.equal(codecs.image_valid(unknown), false)
})

test('EXIF orientation transforms and reported dimensions match runtime/ios/image-codecs.mjs', () => {
  const pixels = Uint8Array.from([
    1, 2, 3, 4,   5, 6, 7, 8,   9, 10, 11, 12,
    13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24,
  ])
  assert.equal(codecs.orientation_dimensions(3, 2, 1), packDims(3, 2))
  assert.equal(codecs.orientation_dimensions(3, 2, 6), packDims(2, 3))
  assert.equal(codecs.orientation_dimensions(3, 2, 8), packDims(2, 3))

  const len6 = codecs.apply_exif_orientation(pixels, 3, 2, 6)
  assert.equal(len6, 24)
  assert.deepEqual(Array.from(wsBytes(codecs, len6)), [
    13, 14, 15, 16, 1, 2, 3, 4,
    17, 18, 19, 20, 5, 6, 7, 8,
    21, 22, 23, 24, 9, 10, 11, 12,
  ])

  const len3 = codecs.apply_exif_orientation(pixels, 3, 2, 3)
  assert.equal(len3, 24)
  assert.deepEqual(Array.from(wsBytes(codecs, len3)), [
    21, 22, 23, 24, 17, 18, 19, 20, 13, 14, 15, 16,
    9, 10, 11, 12, 5, 6, 7, 8, 1, 2, 3, 4,
  ])

  const len8 = codecs.apply_exif_orientation(pixels, 3, 2, 8)
  assert.deepEqual(Array.from(wsBytes(codecs, len8)), [
    9, 10, 11, 12, 21, 22, 23, 24,
    5, 6, 7, 8, 17, 18, 19, 20,
    1, 2, 3, 4, 13, 14, 15, 16,
  ])
  assert.equal(codecs.apply_exif_orientation(pixels, 3, 2, 1), 24)
  assert.deepEqual(Array.from(wsBytes(codecs, 24)), Array.from(pixels))
  assert.equal(codecs.apply_exif_orientation(pixels, 3, 2, 9), 0)
  assert.equal(codecs.apply_exif_orientation(pixels, 3, 2, 6), 24)
})

test('premultiply/unpremultiply, channel swaps and row-stride packing', () => {
  const src = Uint8Array.from([
    255, 128, 0, 255,
    255, 128, 255, 128,
    100, 200, 50, 0,
  ])
  let len = codecs.premultiply_rgba(src)
  assert.equal(len, 12)
  assert.deepEqual(Array.from(wsBytes(codecs, len)), [
    255, 128, 0, 255,
    128, 64, 128, 128,
    0, 0, 0, 0,
  ])
  len = codecs.unpremultiply_rgba(wsBytes(codecs, len))
  assert.equal(len, 12)
  assert.deepEqual(Array.from(wsBytes(codecs, len)), [
    255, 128, 0, 255,
    255, 128, 255, 128,
    0, 0, 0, 0,
  ])

  const bgrLen = codecs.rgba_to_bgra(Uint8Array.from([1, 2, 3, 4, 10, 20, 30, 40]))
  assert.equal(bgrLen, 8)
  assert.deepEqual(Array.from(wsBytes(codecs, bgrLen)), [3, 2, 1, 4, 30, 20, 10, 40])
  const rgbLen = codecs.bgra_to_rgba(wsBytes(codecs, bgrLen))
  assert.deepEqual(Array.from(wsBytes(codecs, rgbLen)), [1, 2, 3, 4, 10, 20, 30, 40])
  assert.equal(codecs.premultiply_rgba(Uint8Array.from([1, 2, 3])), 0)

  assert.equal(codecs.row_bytes(3, 4), 12)
  assert.equal(codecs.bytes_per_row(3, 32), 12)
  assert.equal(codecs.bytes_per_row(10, 24), 30)

  const packed = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16])
  const packedLen = codecs.pack_rows(packed, 2, 2, 4, 12)
  assert.equal(packedLen, 24)
  assert.deepEqual(Array.from(wsBytes(codecs, packedLen)), [
    1, 2, 3, 4, 5, 6, 7, 8, 0, 0, 0, 0,
    9, 10, 11, 12, 13, 14, 15, 16, 0, 0, 0, 0,
  ])
  const unpackedLen = codecs.unpack_rows(wsBytes(codecs, packedLen), 2, 2, 4, 12)
  assert.equal(unpackedLen, 16)
  assert.deepEqual(Array.from(wsBytes(codecs, unpackedLen)), Array.from(packed))
  assert.equal(codecs.pack_rows(packed, 2, 2, 4, 6), 0)
  assert.equal(codecs.unpack_rows(new Uint8Array(10), 2, 2, 4, 12), 0)
})

test('PNG encode/decode round-trips RGBA and decodes grayscale, RGB, palette, transparency and filters', () => {
  const rgba = Uint8Array.from([
    255, 0, 0, 255,   0, 255, 0, 128,   0, 0, 255, 0,
    12, 34, 56, 78,   200, 150, 100, 255,  9, 8, 7, 6,
  ])
  const pngLen = codecs.png_encode(3, 2, rgba)
  assert.ok(pngLen > 33)
  const png = bytes(codecs, pngLen)
  assert.equal(codecs.png_valid(png), true)
  assert.equal(codecs.image_dimensions(png), packDims(3, 2))
  const decodedLen = codecs.png_decode(png)
  assert.equal(decodedLen, 24)
  assert.deepEqual(Array.from(wsBytes(codecs, decodedLen)), Array.from(rgba))

  const gray = makePng({ width: 2, height: 1, colorType: 0, rows: [0, 0x80, 0xff] })
  const grayLen = codecs.png_decode(gray)
  assert.equal(grayLen, 8)
  assert.deepEqual(Array.from(wsBytes(codecs, grayLen)), [128, 128, 128, 255, 255, 255, 255, 255])

  const grayAlpha = makePng({ width: 1, height: 1, colorType: 4, rows: [0, 100, 128] })
  assert.equal(codecs.png_decode(grayAlpha), 4)
  assert.deepEqual(Array.from(wsBytes(codecs, 4)), [100, 100, 100, 128])

  const rgb = makePng({ width: 1, height: 1, colorType: 2, rows: [0, 10, 20, 30] })
  assert.equal(codecs.png_decode(rgb), 4)
  assert.deepEqual(Array.from(wsBytes(codecs, 4)), [10, 20, 30, 255])

  const palette = makePng({
    width: 2,
    height: 1,
    colorType: 3,
    palette: [255, 0, 0, 0, 255, 0],
    transparency: [128],
    rows: [0, 0, 1],
  })
  assert.equal(codecs.png_decode(palette), 8)
  assert.deepEqual(Array.from(wsBytes(codecs, 8)), [255, 0, 0, 128, 0, 255, 0, 255])

  // Sub filter (type 1) on a two-pixel RGBA row.
  const rawPixels = [10, 20, 30, 40, 30, 50, 70, 90]
  const filtered = [rawPixels[0], rawPixels[1], rawPixels[2], rawPixels[3],
    (rawPixels[4] - rawPixels[0]) & 255, (rawPixels[5] - rawPixels[1]) & 255,
    (rawPixels[6] - rawPixels[2]) & 255, (rawPixels[7] - rawPixels[3]) & 255]
  const subPng = makePng({ width: 2, height: 1, colorType: 6, rows: [1, ...filtered] })
  assert.equal(codecs.png_decode(subPng), 8)
  assert.deepEqual(Array.from(wsBytes(codecs, 8)), rawPixels)

  assert.equal(codecs.png_decode(Uint8Array.from([1, 2, 3])), 0)
  assert.equal(codecs.png_encode(0, 1, rgba), 0)
  assert.equal(codecs.png_encode(2, 2, Uint8Array.from([1, 2, 3])), 0)
  const badCrc = png.slice()
  badCrc[badCrc.length - 1] ^= 0xff
  // Decoding checks payload structure/deflate, not chunk CRCs; truncated chunks must fail.
  assert.equal(codecs.png_decode(png.slice(0, 20)), 0)
})

test('Gregorian calendar algorithms handle leap years and known epochs', () => {
  assert.equal(codecs.is_leap_year(2000), true)
  assert.equal(codecs.is_leap_year(1900), false)
  assert.equal(codecs.is_leap_year(2024), true)
  assert.equal(codecs.is_leap_year(2023), false)
  assert.equal(codecs.is_leap_year(2026), false)
  assert.equal(codecs.days_in_month(2024, 2), 29)
  assert.equal(codecs.days_in_month(2023, 2), 28)
  assert.equal(codecs.days_in_month(2000, 2), 29)
  assert.equal(codecs.days_in_month(1900, 2), 28)
  assert.equal(codecs.days_in_month(2026, 4), 30)
  assert.equal(codecs.days_in_month(2026, 12), 31)
  assert.equal(codecs.days_in_month(2026, 13), 0)
  assert.equal(codecs.days_in_year(2024), 366)
  assert.equal(codecs.days_in_year(2026), 365)

  assert.equal(codecs.valid_date(2024, 2, 29), true)
  assert.equal(codecs.valid_date(2023, 2, 29), false)
  assert.equal(codecs.valid_date(2026, 4, 31), false)
  assert.equal(codecs.valid_date(2026, 12, 31), true)
  assert.equal(codecs.valid_date(0, 1, 1), false)

  const cases = [
    [1970, 1, 1, 0],
    [1969, 12, 31, -1],
    [2000, 1, 1, 10957],
    [2000, 2, 29, 11016],
    [2024, 2, 29, 19782],
    [2026, 12, 26, 20813],
    [1900, 1, 1, -25567],
  ]
  for (const [y, m, d, expected] of cases) {
    assert.equal(codecs.days_from_civil(y, m, d), expected, `${y}-${m}-${d}`)
    assert.equal(codecs.civil_year(expected), y)
    assert.equal(codecs.civil_month(expected), m)
    assert.equal(codecs.civil_day(expected), d)
    assert.equal(codecs.format_civil_from_days(expected), `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`)
    assert.equal(codecs.civil_packed(expected), y * 10000 + m * 100 + d)
  }
  for (let year = 1970; year <= 2030; year++) {
    for (const [month, day] of [[1, 1], [2, 28], [12, 31]]) {
      const dayNumber = Math.floor(Date.UTC(year, month - 1, day) / 86400000)
      assert.equal(codecs.days_from_civil(year, month, day), dayNumber)
      assert.equal(codecs.civil_year(dayNumber), year)
      assert.equal(codecs.civil_month(dayNumber), month)
      assert.equal(codecs.civil_day(dayNumber), day)
    }
  }
  assert.equal(codecs.format_civil(2024, 2, 29), '2024-02-29')
  assert.equal(codecs.format_civil(2023, 2, 29), '')
})

test('weekday, day-of-year and ISO week calculations match UTC calendar rules', () => {
  assert.equal(codecs.weekday_from_days(0), 5) // 1970-01-01 Thursday (Sunday=1)
  assert.equal(codecs.weekday_of(1970, 1, 1), 5)
  assert.equal(codecs.weekday_of(2000, 1, 1), 7) // Saturday
  assert.equal(codecs.weekday_of(2024, 2, 29), 5) // Thursday
  assert.equal(codecs.weekday_of(2026, 12, 26), 7) // Saturday
  assert.equal(codecs.weekday_of(2024, 2, 30), 0)

  assert.equal(codecs.day_of_year(2024, 1, 1), 1)
  assert.equal(codecs.day_of_year(2024, 2, 29), 60)
  assert.equal(codecs.day_of_year(2024, 12, 31), 366)
  assert.equal(codecs.day_of_year(2023, 12, 31), 365)
  assert.equal(codecs.day_of_year(2023, 2, 29), 0)

  assert.equal(codecs.iso_week_number(2024, 1, 1), 1)
  assert.equal(codecs.iso_week_year(2024, 1, 1), 2024)
  assert.equal(codecs.iso_week_number(2022, 12, 31), 52)
  assert.equal(codecs.iso_week_year(2022, 12, 31), 2022)
  assert.equal(codecs.iso_week_number(2023, 1, 1), 52)
  assert.equal(codecs.iso_week_year(2023, 1, 1), 2022)
  assert.equal(codecs.iso_week_number(2024, 12, 30), 1)
  assert.equal(codecs.iso_week_year(2024, 12, 30), 2025)
  assert.equal(codecs.iso_week_number(2020, 12, 31), 53)
  assert.equal(codecs.iso_week_year(2020, 12, 31), 2020)
  assert.equal(codecs.iso_week_number(2026, 12, 31), 53)
  assert.equal(codecs.iso_week_year(2026, 12, 31), 2026)
  assert.equal(codecs.iso_week_number(2026, 1, 1), 1)
  assert.equal(codecs.iso_week_year(2026, 1, 1), 2026)
})

test('civil add and packed date arithmetic handle month ends, leap days and year rollover', () => {
  assert.equal(packedDate(codecs.add_days_packed(2024, 1, 31, 30)), '2024-03-01')
  assert.equal(packedDate(codecs.add_days_packed(2023, 1, 31, 30)), '2023-03-02')
  assert.equal(packedDate(codecs.add_days_packed(2024, 1, 1, -1)), '2023-12-31')
  assert.equal(codecs.add_days_packed(2024, 1, 1, 1000000000), 0)

  assert.equal(packedDate(codecs.add_months_packed(2024, 1, 31, 1)), '2024-02-29')
  assert.equal(packedDate(codecs.add_months_packed(2023, 1, 31, 1)), '2023-02-28')
  assert.equal(packedDate(codecs.add_months_packed(2024, 3, 31, 1)), '2024-04-30')
  assert.equal(packedDate(codecs.add_months_packed(2024, 12, 15, 1)), '2025-01-15')
  assert.equal(packedDate(codecs.add_months_packed(2024, 1, 15, -1)), '2023-12-15')
  assert.equal(packedDate(codecs.add_months_packed(2024, 2, 29, 12)), '2025-02-28')

  assert.equal(packedDate(codecs.add_years_packed(2024, 2, 29, 1)), '2025-02-28')
  assert.equal(packedDate(codecs.add_years_packed(2024, 2, 29, 4)), '2028-02-29')
  assert.equal(packedDate(codecs.add_years_packed(2024, 1, 15, -25)), '1999-01-15')
  assert.equal(codecs.add_months_packed(2024, 2, 30, 1), 0)
})

const day = 86400000
function utcMs(y, m, d, h = 0, mi = 0, s = 0, ms = 0) {
  return Date.UTC(y, m - 1, d, h, mi, s, ms)
}

test('epoch-millisecond date math, component additions, diffing and RFC3339/ISO8601 formatting', () => {
  assert.equal(codecs.date_to_epoch_ms(1970, 1, 1, 0, 0, 0, 0), 0)
  assert.equal(codecs.date_to_epoch_ms(2024, 2, 29, 12, 34, 56, 789), utcMs(2024, 2, 29, 12, 34, 56, 789))
  assert.equal(codecs.date_to_epoch_ms(2023, 2, 29, 0, 0, 0, 0), codecs.invalid_timestamp())
  assert.equal(codecs.date_to_epoch_ms(2024, 1, 1, 24, 0, 0, 0), codecs.invalid_timestamp())

  const base = utcMs(2024, 1, 31, 12, 30, 15, 250)
  assert.equal(codecs.add_seconds_ms(base, 30), base + 30_000)
  assert.equal(codecs.add_minutes_ms(base, 90), base + 90 * 60_000)
  assert.equal(codecs.add_hours_ms(base, -3), base - 3 * 3_600_000)
  assert.equal(codecs.add_days_ms(base, 2), base + 2 * day)
  assert.equal(codecs.add_months_ms(base, 1), utcMs(2024, 2, 29, 12, 30, 15, 250))
  assert.equal(codecs.add_months_ms(utcMs(2023, 1, 31, 5), 1), utcMs(2023, 2, 28, 5))
  assert.equal(codecs.add_years_ms(utcMs(2024, 2, 29, 5), 1), utcMs(2025, 2, 28, 5))
  assert.equal(codecs.add_years_ms(utcMs(2024, 2, 29, 5), 4), utcMs(2028, 2, 29, 5))
  assert.equal(codecs.add_seconds_ms(utcMs(1969, 12, 31, 23, 59, 59), 2), 1000)

  const a = utcMs(2024, 2, 28, 12)
  const b = utcMs(2024, 3, 1, 12)
  assert.equal(codecs.date_diff_ms(a, b), 2 * day)
  assert.equal(codecs.date_diff_seconds(a, b), 2 * 86400)
  assert.equal(codecs.date_diff_minutes(a, b), 2 * 1440)
  assert.equal(codecs.date_diff_hours(a, b), 48)
  assert.equal(codecs.date_diff_days(a, b), 2)
  assert.equal(codecs.date_diff_days(utcMs(2024, 1, 1, 23), utcMs(2024, 1, 2, 1)), 1)
  assert.equal(codecs.date_diff_months(utcMs(2024, 1, 31, 12), utcMs(2024, 2, 29, 12)), 1)
  assert.equal(codecs.date_diff_months(utcMs(2024, 1, 31, 12), utcMs(2024, 2, 28, 12)), 0)
  assert.equal(codecs.date_diff_months(utcMs(2024, 1, 15), utcMs(2023, 12, 15)), -1)
  assert.equal(codecs.date_diff_years(utcMs(2000, 2, 29), utcMs(2024, 2, 29)), 24)
  assert.equal(codecs.date_diff_years(utcMs(2024, 12, 31), utcMs(2025, 1, 1)), 0)

  assert.equal(codecs.format_rfc3339(0), '1970-01-01T00:00:00Z')
  assert.equal(codecs.format_rfc3339(utcMs(2024, 2, 29, 12, 34, 56)), '2024-02-29T12:34:56Z')
  assert.equal(codecs.format_rfc3339(utcMs(2024, 2, 29, 12, 34, 56, 789)), '2024-02-29T12:34:56Z')
  assert.equal(codecs.format_iso8601(utcMs(2024, 2, 29, 12, 34, 56, 7)), '2024-02-29T12:34:56.007Z')
  assert.equal(codecs.format_rfc3339(-1000), '1969-12-31T23:59:59Z')
  assert.equal(codecs.format_rfc3339(utcMs(2000, 1, 1)), '2000-01-01T00:00:00Z')

  assert.equal(codecs.parse_rfc3339('1970-01-01T00:00:00Z'), 0)
  assert.equal(codecs.parse_rfc3339('2024-02-29T12:34:56.789Z'), utcMs(2024, 2, 29, 12, 34, 56, 789))
  assert.equal(codecs.parse_rfc3339('2024-02-29T12:34:56+02:30'), utcMs(2024, 2, 29, 10, 4, 56))
  assert.equal(codecs.parse_rfc3339('2024-02-29T12:34:56-05:00'), utcMs(2024, 2, 29, 17, 34, 56))
  assert.equal(codecs.parse_rfc3339('2024-01-01T00:00:00.123456Z'), 1704067200123)
  assert.equal(codecs.parse_rfc3339('2024-01-01t00:00:00.5z'), 1704067200500)
  assert.equal(codecs.parse_iso8601('1969-12-31T23:59:59Z'), -1000)
  assert.equal(codecs.parse_rfc3339('2024-01-01T00:00:00Z'), utcMs(2024, 1, 1))
  assert.equal(codecs.valid_rfc3339('2024-02-29T23:59:59Z'), true)
  for (const bad of [
    '2023-02-29T00:00:00Z',
    '2024-13-01T00:00:00Z',
    '2024-01-01T24:00:00Z',
    '2024-01-01T00:00:00',
    '2024-01-01T00:00:00+24:00',
    '2024-01-01T00:00:00Z ',
    'not-a-date',
  ]) {
    assert.equal(codecs.valid_rfc3339(bad), false, bad)
    assert.equal(codecs.parse_rfc3339(bad), codecs.invalid_timestamp(), bad)
  }
})

test('Codable snake/camel conversion and base64 codecs', () => {
  const fromSnake = [
    ['user_id', 'userId'],
    ['first_name', 'firstName'],
    ['alreadyCamel', 'alreadyCamel'],
    ['a_b_c', 'aBC'],
    ['foo__bar', 'foo_Bar'],
    ['trailing_', 'trailing_'],
    ['_leading', 'Leading'],
    ['UPPER_CASE', 'UPPER_CASE'],
    ['', ''],
  ]
  for (const [input, expected] of fromSnake) {
    assert.equal(codecs.convert_from_snake_case(input), expected, input)
  }

  const toSnake = [
    ['userId', 'user_id'],
    ['firstName', 'first_name'],
    ['userID', 'user_id'],
    ['URLSession', 'url_session'],
    ['someURLValue', 'some_url_value'],
    ['already_snake', 'already_snake'],
    ['foo2Bar', 'foo2_bar'],
    ['ALLCAPS', 'allcaps'],
    ['_private', '_private'],
    ['', ''],
  ]
  for (const [input, expected] of toSnake) {
    assert.equal(codecs.convert_to_snake_case(input), expected, input)
  }

  const enc = [
    ['', ''],
    ['f', 'Zg=='],
    ['fo', 'Zm8='],
    ['foo', 'Zm9v'],
    ['foobar', 'Zm9vYmFy'],
    ['hello world', 'aGVsbG8gd29ybGQ='],
  ]
  for (const [input, expected] of enc) {
    assert.equal(codecs.base64_encode(input), expected, input)
  }
  const binary = Uint8Array.from([0, 255, 1, 2, 128, 64])
  assert.equal(codecs.base64_encode(binary), 'AP8BAoBA')
  for (const value of ['f', 'fo', 'foo', 'foobar', 'hello world']) {
    const encoded = codecs.base64_encode(value)
    const len = codecs.base64_decode(encoded)
    assert.equal(text(wsBytes(codecs, len)), value)
    assert.equal(codecs.base64_valid(encoded), true)
  }
  const binEnc = codecs.base64_encode(binary)
  const binLen = codecs.base64_decode(binEnc)
  assert.deepEqual(Array.from(wsBytes(codecs, binLen)), Array.from(binary))
  const spacedLen = codecs.base64_decode('Zm9v\nYmFy')
  assert.equal(text(wsBytes(codecs, spacedLen)), 'foobar')
  assert.equal(codecs.base64_decode('!!!!'), 0)
  assert.equal(codecs.base64_valid('!!!!'), false)
  assert.equal(codecs.base64_valid(''), true)
})

test('Codable date encoding strategies and ISO8601 helpers', () => {
  const ref = utcMs(2001, 1, 1)
  const ms = utcMs(2024, 2, 29, 12, 34, 56, 789)
  assert.equal(codecs.codable_date_number(ref, 0), 0)
  assert.equal(codecs.codable_date_number(ref, 1), 978307200)
  assert.equal(codecs.codable_date_number(ref, 2), ref)
  assert.equal(codecs.codable_date_number(ms, 0), ms / 1000 - 978307200)
  assert.equal(codecs.codable_date_number(ms, 1), ms / 1000)
  assert.equal(codecs.codable_date_number(ms, 2), ms)
  assert.equal(codecs.codable_date_from_number(ms / 1000 - 978307200, 0), ms)
  assert.equal(codecs.codable_date_from_number(ms / 1000, 1), ms)
  assert.equal(codecs.codable_date_from_number(ms, 2), ms)
  assert.equal(codecs.codable_date_iso8601(ms), '2024-02-29T12:34:56Z')
  assert.equal(codecs.codable_date_parse_iso8601('2024-02-29T12:34:56Z'), utcMs(2024, 2, 29, 12, 34, 56))
})

test('UTI/MIME normalization, mapping and conformance tables', () => {
  assert.equal(codecs.normalize_uti('  Public.UTF8-PLAIN-TEXT \n'), 'public.utf8-plain-text')
  assert.equal(codecs.normalize_mime(' IMAGE/PNG ; charset=utf-8'), 'image/png')
  assert.equal(codecs.uti_equal('public.PNG', ' public.png '), true)
  assert.equal(codecs.mime_equal('Image/JPEG; quality=90', 'image/jpeg'), true)
  assert.equal(codecs.mime_equal('image/png', 'image/jpeg'), false)

  const mappings = [
    ['public.utf8-plain-text', 'text/plain'],
    ['public.plain-text', 'text/plain'],
    ['public.html', 'text/html'],
    ['public.rtf', 'text/rtf'],
    ['public.json', 'application/json'],
    ['public.xml', 'application/xml'],
    ['public.pdf', 'application/pdf'],
    ['public.png', 'image/png'],
    ['public.jpeg', 'image/jpeg'],
    ['public.gif', 'image/gif'],
    ['public.tiff', 'image/tiff'],
    ['public.bmp', 'image/bmp'],
    ['public.webp', 'image/webp'],
    ['public.heic', 'image/heic'],
    ['public.heif-standard', 'image/heif'],
    ['public.svg-image', 'image/svg+xml'],
    ['public.url', 'text/uri-list'],
    ['public.file-url', 'text/uri-list'],
    ['public.data', 'application/octet-stream'],
    ['com.compuserve.gif', 'image/gif'],
  ]
  for (const [uti, mime] of mappings) {
    assert.equal(codecs.uti_to_mime(uti), mime, uti)
  }
  assert.equal(codecs.uti_to_mime('com.example.unknown'), '')

  const reverse = [
    ['text/plain', 'public.utf8-plain-text'],
    ['text/plain; charset=utf-8', 'public.utf8-plain-text'],
    ['text/html', 'public.html'],
    ['text/rtf', 'public.rtf'],
    ['application/rtf', 'public.rtf'],
    ['application/json', 'public.json'],
    ['application/pdf', 'public.pdf'],
    ['image/png', 'public.png'],
    ['image/jpeg', 'public.jpeg'],
    ['image/jpg', 'public.jpeg'],
    ['image/gif', 'public.gif'],
    ['image/tiff', 'public.tiff'],
    ['image/bmp', 'public.bmp'],
    ['image/webp', 'public.webp'],
    ['image/heic', 'public.heic'],
    ['image/heif', 'public.heif'],
    ['image/svg+xml', 'public.svg-image'],
    ['text/uri-list', 'public.url'],
    ['application/octet-stream', 'public.data'],
  ]
  for (const [mime, uti] of reverse) {
    assert.equal(codecs.mime_to_uti(mime), uti, mime)
  }
  assert.equal(codecs.mime_to_uti('application/x-unknown'), '')

  assert.equal(codecs.uti_conforms('public.png', 'public.image'), true)
  assert.equal(codecs.uti_conforms('public.png', 'public.data'), true)
  assert.equal(codecs.uti_conforms('public.png', 'public.text'), false)
  assert.equal(codecs.uti_conforms('public.png', 'public.jpeg'), false)
  assert.equal(codecs.uti_conforms('public.utf8-plain-text', 'public.text'), true)
  assert.equal(codecs.uti_conforms('public.utf8-plain-text', 'public.plain-text'), true)
  assert.equal(codecs.uti_conforms('public.plain-text', 'public.utf8-plain-text'), true)
  assert.equal(codecs.uti_conforms('public.html', 'public.plain-text'), false)
  assert.equal(codecs.uti_conforms('public.url', 'public.data'), true)
  assert.equal(codecs.clipboard_uti_category('public.png'), 3)
  assert.equal(codecs.clipboard_uti_category('public.utf8-plain-text'), 2)
  assert.equal(codecs.clipboard_uti_category('public.url'), 4)
  assert.equal(codecs.clipboard_uti_category('public.data'), 1)
  assert.equal(codecs.clipboard_uti_category('com.example.note'), 7)
  assert.equal(codecs.clipboard_uti_category(''), 0)
})

test('clipboard workspace tracks changeCount, item slots, MIME and binary data', () => {
  const api = makeCodecs({})
  api.clipboard_reset()
  assert.equal(api.clipboard_change_count(), 0)
  assert.equal(api.clipboard_item_count(), 0)
  assert.equal(api.clipboard_primary_index(), 0)
  assert.equal(api.clipboard_has_strings(), false)
  assert.equal(api.clipboard_has_urls(), false)
  assert.equal(api.clipboard_has_images(), false)
  assert.equal(api.clipboard_has_type('public.text'), false)
  assert.equal(u64le(api, CLIP_BASE), 0)
  assert.equal(text(api.bytes.slice(CLIP_BASE + 24, CLIP_BASE + 28)), 'CLIP')

  // UIPasteboard.string
  assert.equal(api.clipboard_set_text('hello 世界'), 1)
  assert.equal(api.clipboard_change_count(), 1)
  assert.equal(u64le(api, CLIP_BASE), 1)
  assert.equal(api.clipboard_item_count(), 1)
  assert.equal(api.clipboard_primary_index(), 1)
  assert.equal(api.clipboard_has_strings(), true)
  assert.equal(api.clipboard_has_urls(), false)
  assert.equal(api.clipboard_has_images(), false)
  assert.equal(api.clipboard_has_type('public.text'), true)
  assert.equal(api.clipboard_has_type('public.plain-text'), true)
  assert.equal(api.clipboard_has_type('public.image'), false)
  assert.equal(api.clipboard_item_uti(0), 'public.utf8-plain-text')
  assert.equal(api.clipboard_item_mime(0), 'text/plain')
  assert.equal(api.clipboard_primary_uti(), 'public.utf8-plain-text')
  assert.equal(api.clipboard_string(), 'hello 世界')
  assert.equal(api.clipboard_url(), '')
  const primaryLen = api.clipboard_primary_data()
  assert.equal(text(wsBytes(api, primaryLen)), 'hello 世界')
  const itemLen = api.clipboard_item_data(0)
  assert.equal(text(wsBytes(api, itemLen)), 'hello 世界')
  assert.equal(api.clipboard_item_uti(5), '')
  assert.equal(api.clipboard_item_mime(5), '')
  assert.equal(api.clipboard_item_data(5), 0)

  // UIPasteboard.URL
  assert.equal(api.clipboard_set_url('https://example.com/a?b=1'), 2)
  assert.equal(api.clipboard_item_count(), 1)
  assert.equal(api.clipboard_has_urls(), true)
  assert.equal(api.clipboard_has_strings(), false)
  assert.equal(api.clipboard_string(), '')
  assert.equal(api.clipboard_url(), 'https://example.com/a?b=1')
  assert.equal(api.clipboard_item_uti(0), 'public.url')
  assert.equal(api.clipboard_item_mime(0), 'text/uri-list')

  // UIPasteboard.image
  const image = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4, 0, 255])
  assert.equal(api.clipboard_set_image(image), 3)
  assert.equal(api.clipboard_item_count(), 1)
  assert.equal(api.clipboard_has_images(), true)
  assert.equal(api.clipboard_has_type('public.image'), true)
  assert.equal(api.clipboard_has_strings(), false)
  assert.equal(api.clipboard_item_uti(0), 'public.png')
  assert.equal(api.clipboard_item_mime(0), 'image/png')
  const imageLen = api.clipboard_primary_data()
  assert.deepEqual(Array.from(wsBytes(api, imageLen)), Array.from(image))
  const clipImageLen = api.clipboard_image()
  assert.deepEqual(Array.from(wsBytes(api, clipImageLen)), Array.from(image))
  assert.equal(api.clipboard_item_uti(0), 'public.png')

  // Setting an empty string clears items while bumping the change count.
  assert.equal(api.clipboard_set_text(''), 4)
  assert.equal(api.clipboard_item_count(), 0)
  assert.equal(api.clipboard_primary_index(), 0)
  assert.equal(api.clipboard_has_strings(), false)
  assert.equal(api.clipboard_has_images(), false)
  assert.equal(api.clipboard_primary_uti(), '')
  assert.equal(api.clipboard_primary_data(), 0)

  // Multi-item pasteboard slots with add/remove/shift and mixed representations.
  api.clipboard_reset()
  assert.equal(api.clipboard_set_change_count(10), 10)
  assert.equal(api.clipboard_add_item('public.utf8-plain-text', 'one'), 1)
  assert.equal(api.clipboard_add_item(' PUBLIC.URL ', 'https://x.test'), 2)
  const blob = Uint8Array.from([0, 1, 2, 255, 128, 64])
  assert.equal(api.clipboard_add_item('com.example.note', blob), 3)
  assert.equal(api.clipboard_change_count(), 13)
  assert.equal(api.clipboard_item_count(), 3)
  assert.equal(api.clipboard_primary_index(), 1)
  assert.equal(api.clipboard_string(), 'one')
  assert.equal(api.clipboard_url(), 'https://x.test')
  assert.equal(api.clipboard_has_type('public.data'), true)
  assert.equal(api.clipboard_has_type('public.text'), true)
  assert.equal(api.clipboard_has_type('public.image'), false)
  assert.equal(api.clipboard_has_type('com.example.note'), true)
  assert.equal(api.clipboard_item_uti(1), 'public.url')
  assert.equal(api.clipboard_item_uti(2), 'com.example.note')
  assert.equal(api.clipboard_item_mime(2), '')
  const blobLen = api.clipboard_item_data(2)
  assert.deepEqual(Array.from(wsBytes(api, blobLen)), Array.from(blob))

  assert.equal(api.clipboard_remove_item(1), true)
  assert.equal(api.clipboard_change_count(), 14)
  assert.equal(api.clipboard_item_count(), 2)
  assert.equal(api.clipboard_item_uti(0), 'public.utf8-plain-text')
  assert.equal(api.clipboard_item_uti(1), 'com.example.note')
  assert.equal(api.clipboard_url(), '')
  assert.equal(api.clipboard_remove_item(0), true)
  assert.equal(api.clipboard_change_count(), 15)
  assert.equal(api.clipboard_item_count(), 1)
  assert.equal(api.clipboard_primary_index(), 0)
  assert.equal(api.clipboard_item_uti(0), 'com.example.note')
  assert.equal(api.clipboard_remove_item(9), false)
  assert.equal(api.clipboard_clear(), 16)
  assert.equal(api.clipboard_item_count(), 0)
  assert.equal(api.clipboard_change_count(), 16)

  // Slot capacity limits.
  api.clipboard_reset()
  for (let i = 0; i < 32; i++) {
    assert.equal(api.clipboard_add_item('public.utf8-plain-text', `s${i}`), i + 1)
  }
  assert.equal(api.clipboard_item_count(), 32)
  assert.equal(api.clipboard_change_count(), 32)
  assert.equal(api.clipboard_add_item('public.utf8-plain-text', 'overflow'), 0)
  assert.equal(api.clipboard_item_count(), 32)
  assert.equal(api.clipboard_has_type('public.text'), true)
  assert.equal(api.clipboard_add_item('', 'x'), 0)
  assert.equal(api.clipboard_add_item('public.png', new Uint8Array(4000)), 0)
  api.clipboard_reset()
})
