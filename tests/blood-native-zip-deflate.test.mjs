import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  constants as zlibConstants,
  crc32,
  deflateRawSync,
  deflateSync,
  gunzipSync,
  gzipSync,
  inflateRawSync,
  inflateSync,
} from 'node:zlib'
import { unzipSync, zipSync } from 'fflate'
import makeZipDeflate from '../runtime/wasm/zip-deflate.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const moduleFile = resolve(root, 'runtime/wasm/zip-deflate.mjs')
const abi = JSON.parse(readFileSync(resolve(root, 'blood/zip-deflate/abi.json'), 'utf8'))
const api = makeZipDeflate({})

const U64_MAX = 0xffffffffffffffff
const INPUT = api.input_base()
const OUTPUT = api.output_base()
const OUTPUT_SIZE = api.output_size()
const INPUT_SIZE = api.input_size()
const SCRATCH = INPUT + 16 * 1024 * 1024

const ERRTRUNC = 2
const ERR_OUTPUT = 6
const ERR_ADLER = 7
const ERR_CRC = 8
const ERR_GZIP = 9
const ERR_ZIP = 10
const ERR_METHOD = 11
const ERR_SIZE = 12
const ERR_STATE = 13

function writeWs(offset, data) {
  api.bytes.set(data, offset)
  return offset + data.length
}

function readWs(offset, length) {
  return Buffer.from(api.bytes.subarray(offset, offset + length))
}

function adler32Ref(data) {
  let a = 1
  let b = 0
  for (const byte of data) {
    a = (a + byte) % 65521
    b = (b + a) % 65521
  }
  return ((b << 16) | a) >>> 0
}

function deterministicBinary(size, seed = 0x12345678) {
  const out = Buffer.alloc(size)
  let x = seed >>> 0
  for (let i = 0; i < size; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0
    if (i % 11 === 0) out[i] = x & 255
    else if (i % 11 === 1) out[i] = (i * 31) & 255
    else if (i % 11 === 2) out[i] = out[i - 1]
    else if (i % 11 === 3) out[i] = out[i - 2] ^ 0x5a
    else out[i] = (i >> 2) & 255
  }
  return out
}

function inflateMatches(compressed, original, label) {
  writeWs(INPUT, compressed)
  const written = api.inflate(INPUT, compressed.length, OUTPUT, OUTPUT_SIZE)
  assert.notEqual(written, U64_MAX, `${label}: inflate failed with error ${api.last_error()}`)
  assert.equal(api.last_error(), 0, `${label}: last_error`)
  assert.equal(written, original.length, `${label}: inflated length`)
  assert.deepEqual(readWs(OUTPUT, written), Buffer.from(original), `${label}: inflated bytes`)
}

function customGzip(data, options = {}) {
  const name = options.name ?? 'name.txt'
  const comment = options.comment ?? 'comment'
  const extra = options.extra ?? Buffer.from([1, 2, 3, 4, 5])
  const flg = 0x04 | 0x08 | 0x10 | 0x02
  const fixed = Buffer.from([0x1f, 0x8b, 8, flg, 0, 0, 0, 0, 0, 3])
  const xlen = Buffer.alloc(2)
  xlen.writeUInt16LE(extra.length, 0)
  const headerBody = Buffer.concat([
    fixed,
    xlen,
    extra,
    Buffer.from(name + '\0', 'latin1'),
    Buffer.from(comment + '\0', 'latin1'),
  ])
  const crc16 = Buffer.alloc(2)
  crc16.writeUInt16LE(crc32(headerBody) & 0xffff, 0)
  const header = Buffer.concat([headerBody, crc16])
  const trailer = Buffer.alloc(8)
  trailer.writeUInt32LE(crc32(data) >>> 0, 0)
  trailer.writeUInt32LE(data.length >>> 0, 4)
  return Buffer.concat([header, deflateRawSync(data), trailer])
}

test('zip-deflate is a zero-import zero-unsafe pure Blood Wasm package', () => {
  const source = readFileSync(resolve(root, 'blood/zip-deflate/src/lib.blood'), 'utf8')
  assert.equal(abi.imports.length, 0)
  assert.equal(abi.ws.kind, 'bytes')
  assert.ok(abi.ws.count >= 32 * 1024 * 1024, 'workspace must be generous')
  assert.ok(!/std\.Unsafe|\bextern\b|\blet\s+mut\b|\bstatic\b/.test(source),
    'Blood source must stay zero-unsafe, zero-import, without let mut or static globals')
  assert.ok(!/let\s+mut\b/.test(source))
  const generated = readFileSync(moduleFile, 'utf8')
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"ws":\{"kind":"bytes","count":67108864\}/)
  assert.equal(api.blood, true)
  assert.equal(api.workspace_size(), 67108864)
  assert.equal(api.input_base(), 1048576)
  assert.equal(api.input_size(), 33554432)
  assert.equal(api.output_base(), 34603008)
  assert.equal(api.output_size(), 32505856)
  assert.equal(api.meta_limit(), 1048576)
  assert.equal(api.input_base() + api.input_size(), api.output_base())
  assert.equal(api.output_base() + api.output_size(), api.workspace_size())
})

test('CRC-32 and Adler-32 match Node zlib and standard vectors', () => {
  const sample = Buffer.from('The quick brown fox jumps over the lazy dog', 'utf8')
  writeWs(INPUT, sample)
  assert.equal(api.crc32(INPUT, 0), 0)
  assert.equal(api.crc32(INPUT, sample.length), crc32(sample) >>> 0)
  assert.equal(api.crc32_bytes(Buffer.from('123456789')), 0xcbf43926)
  assert.equal(api.crc32_bytes(sample), crc32(sample) >>> 0)
  assert.equal(api.last_error(), 0)

  const half = Math.floor(sample.length / 2)
  const first = api.crc32(INPUT, half)
  const joined = api.crc32_update(first, INPUT + half, sample.length - half)
  assert.equal(joined, crc32(sample) >>> 0)
  assert.equal(api.crc32_update(0, INPUT, 0), 0)

  // Larger binary payload through the zero-copy workspace path.
  const binary = deterministicBinary(150000, 99)
  writeWs(INPUT, binary)
  assert.equal(api.crc32(INPUT, binary.length), crc32(binary) >>> 0)
  assert.equal(api.crc32_bytes(binary.subarray(0, 30000)), crc32(binary.subarray(0, 30000)) >>> 0)
  assert.equal(api.last_error(), 0)

  // Adler-32 against a reference implementation, the standard vector, and
  // the Adler-32 trailer produced by Node zlib's deflateSync.
  const wiki = Buffer.from('Wikipedia')
  assert.equal(api.adler32_bytes(wiki), 0x11e60398)
  assert.equal(api.adler32_bytes(Buffer.alloc(0)), 1)
  assert.equal(api.adler32(INPUT, 0), 1)
  writeWs(INPUT, wiki)
  assert.equal(api.adler32(INPUT, wiki.length), 0x11e60398)
  for (const payload of [sample, binary, deterministicBinary(70000, 7)]) {
    writeWs(INPUT, payload)
    const expected = adler32Ref(payload)
    const fromZlib = deflateSync(payload).readUInt32BE(deflateSync(payload).length - 4)
    assert.equal(expected, fromZlib)
    assert.equal(api.adler32(INPUT, payload.length), expected)
    assert.equal(api.adler32_bytes(payload.subarray(0, Math.min(payload.length, 30000))),
      adler32Ref(payload.subarray(0, Math.min(payload.length, 30000))))
  }
  assert.equal(api.last_error(), 0)

  // Out-of-range checksum requests fail cleanly.
  assert.equal(api.crc32(api.workspace_size(), 1), U64_MAX)
  assert.equal(api.last_error(), 1)
  assert.equal(api.adler32(api.workspace_size() - 1, 2), U64_MAX)
  assert.equal(api.last_error(), 1)
})

test('raw inflate decodes stored, fixed-Huffman and dynamic-Huffman streams', () => {
  const payload = Buffer.from('The quick brown fox jumps over the lazy dog. '.repeat(180))

  // Empty output from a Node-produced final empty fixed block.
  const emptyRaw = deflateRawSync(Buffer.alloc(0))
  writeWs(INPUT, emptyRaw)
  assert.equal(api.inflate(INPUT, emptyRaw.length, OUTPUT, OUTPUT_SIZE), 0)
  assert.equal(api.last_error(), 0)

  // Stored blocks (BTYPE=00) from Node level 0, single and multi-block.
  for (const data of [Buffer.from('stored payload'), deterministicBinary(70000, 3), payload]) {
    const stored = deflateRawSync(data, { level: 0 })
    assert.equal((stored[0] >> 1) & 3, 0, 'expected stored block')
    inflateMatches(stored, data, `node stored ${data.length}`)
  }

  // Stored blocks produced by pure Blood deflate_stored, read by Node zlib.
  for (const size of [0, 1, 9, 65535, 65536, 140000]) {
    const data = deterministicBinary(size, 11 + size)
    writeWs(INPUT, data)
    const compressedLen = api.deflate_stored(INPUT, data.length, OUTPUT, OUTPUT_SIZE)
    assert.notEqual(compressedLen, U64_MAX, `deflate_stored ${size}`)
    assert.equal(api.last_error(), 0)
    const compressed = readWs(OUTPUT, compressedLen)
    assert.equal((compressed[0] >> 1) & 3, 0)
    assert.deepEqual(inflateRawSync(compressed), data, `node inflateRaw on blood stored ${size}`)
    writeWs(INPUT, compressed)
    const written = api.inflate(INPUT, compressed.length, OUTPUT, OUTPUT_SIZE)
    assert.equal(written, data.length, `blood inflate stored ${size}`)
    assert.deepEqual(readWs(OUTPUT, written), data)
  }

  // Fixed Huffman blocks (BTYPE=01) using zlib's Z_FIXED strategy.
  const fixed = deflateRawSync(payload, { strategy: zlibConstants.Z_FIXED })
  assert.equal((fixed[0] >> 1) & 3, 1, 'expected fixed Huffman block')
  inflateMatches(fixed, payload, 'fixed text')

  // Dynamic Huffman (BTYPE=10) on real repository text and binary data.
  const readme = readFileSync(resolve(root, 'README.md'))
  const readmeDeflated = deflateRawSync(readme)
  assert.equal((readmeDeflated[0] >> 1) & 3, 2, 'expected dynamic Huffman block')
  assert.ok(readmeDeflated.length < readme.length / 2)
  inflateMatches(readmeDeflated, readme, 'dynamic README text')

  for (const [name, data] of [
    ['dynamic text', payload],
    ['dynamic binary', deterministicBinary(120000, 42)],
    ['dynamic patterned binary', deterministicBinary(180000, 7)],
  ]) {
    const deflated = deflateRawSync(data)
    assert.equal((deflated[0] >> 1) & 3, 2, `${name}: expected dynamic block`)
    inflateMatches(deflated, data, name)
  }

  // Zlib-sync-compressed data with a backreference-heavy payload.
  const repeat = Buffer.from('abc123abc123'.repeat(2000))
  const repeated = deflateRawSync(repeat)
  assert.ok(repeated.length < repeat.length / 10)
  inflateMatches(repeated, repeat, 'LZ77 backreferences')

  // Error handling: output too small, truncated input, bad block type, bad stored length.
  const readmeIn = deflateRawSync(readme)
  writeWs(INPUT, readmeIn)
  assert.equal(api.inflate(INPUT, readmeIn.length, OUTPUT, readme.length - 1), U64_MAX)
  assert.equal(api.last_error(), ERR_OUTPUT)
  assert.equal(api.inflate(INPUT, readmeIn.length - 1, OUTPUT, OUTPUT_SIZE), U64_MAX)
  assert.ok(api.last_error() !== 0)

  writeWs(INPUT, Buffer.from([0x07]))
  assert.equal(api.inflate(INPUT, 1, OUTPUT, OUTPUT_SIZE), U64_MAX)
  assert.equal(api.last_error(), 3)

  writeWs(INPUT, Buffer.from([0x01, 0x01, 0x00, 0x00, 0x00, 0x41]))
  assert.equal(api.inflate(INPUT, 6, OUTPUT, OUTPUT_SIZE), U64_MAX)
  assert.equal(api.last_error(), 3)

  writeWs(INPUT, Buffer.from([0x01, 0x05, 0x00, 0xfa, 0xff, 0x41, 0x42]))
  assert.equal(api.inflate(INPUT, 4, OUTPUT, OUTPUT_SIZE), U64_MAX)
  assert.ok(api.last_error() !== 0)
})

test('zlib_inflate and zlib_deflate_stored roundtrip with Node zlib', () => {
  const readme = readFileSync(resolve(root, 'README.md'))
  const binary = deterministicBinary(90000, 123)
  for (const [name, data] of [['text', readme], ['binary', binary], ['empty', Buffer.alloc(0)]]) {
    const compressed = deflateSync(data)
    writeWs(INPUT, compressed)
    const written = api.zlib_inflate(INPUT, compressed.length, OUTPUT, OUTPUT_SIZE)
    assert.notEqual(written, U64_MAX, `${name}: zlib_inflate failed ${api.last_error()}`)
    assert.equal(api.last_error(), 0)
    assert.equal(written, data.length)
    assert.deepEqual(readWs(OUTPUT, written), data, `${name}: zlib output`)
  }

  // Blood stored-block zlib streams must satisfy Node inflateSync and Blood.
  for (const size of [0, 1, 65535, 65536, 140000]) {
    const data = deterministicBinary(size, 500 + size)
    writeWs(INPUT, data)
    const compressedLen = api.zlib_deflate_stored(INPUT, data.length, OUTPUT, OUTPUT_SIZE)
    assert.notEqual(compressedLen, U64_MAX, `zlib_deflate_stored ${size}: ${api.last_error()}`)
    assert.equal(api.last_error(), 0)
    const compressed = readWs(OUTPUT, compressedLen)
    assert.deepEqual(inflateSync(compressed), data, `Node inflateSync on blood zlib ${size}`)
    writeWs(INPUT, compressed)
    const written = api.zlib_inflate(INPUT, compressed.length, OUTPUT, OUTPUT_SIZE)
    assert.equal(written, data.length, `blood zlib_inflate stored ${size}`)
    assert.deepEqual(readWs(OUTPUT, written), data)
    assert.equal(api.last_error(), 0)
  }

  // Bad header.
  const valid = deflateSync(Buffer.from('header check'))
  const badHeader = Buffer.from(valid)
  badHeader[0] ^= 0xff
  writeWs(INPUT, badHeader)
  assert.equal(api.zlib_inflate(INPUT, badHeader.length, OUTPUT, OUTPUT_SIZE), U64_MAX)
  assert.equal(api.last_error(), 1)

  // Preset dictionary flag is rejected.
  writeWs(INPUT, Buffer.from([0x78, 0xbb]))
  assert.equal(api.zlib_inflate(INPUT, 2, OUTPUT, OUTPUT_SIZE), U64_MAX)
  assert.equal(api.last_error(), 1)

  // Corrupt Adler-32 trailer.
  const badAdler = Buffer.from(valid)
  badAdler[badAdler.length - 1] ^= 0x01
  writeWs(INPUT, badAdler)
  assert.equal(api.zlib_inflate(INPUT, badAdler.length, OUTPUT, OUTPUT_SIZE), U64_MAX)
  assert.equal(api.last_error(), ERR_ADLER)

  // Insufficient output capacity on stored deflate.
  const text = Buffer.from('capacity check payload')
  writeWs(INPUT, text)
  assert.equal(api.zlib_deflate_stored(INPUT, text.length, OUTPUT, 10), U64_MAX)
  assert.equal(api.last_error(), ERR_OUTPUT)
})

test('gzip_inflate handles Node gzip, custom headers, concatenated members and failures', () => {
  const readme = readFileSync(resolve(root, 'README.md'))
  const binary = deterministicBinary(70000, 55)
  for (const [name, data] of [['text', readme], ['binary', binary], ['empty', Buffer.alloc(0)]]) {
    const gz = gzipSync(data)
    writeWs(INPUT, gz)
    const written = api.gzip_inflate(INPUT, gz.length, OUTPUT, OUTPUT_SIZE)
    assert.notEqual(written, U64_MAX, `${name}: gzip_inflate failed ${api.last_error()}`)
    assert.equal(api.last_error(), 0)
    assert.equal(written, data.length)
    assert.deepEqual(readWs(OUTPUT, written), data, `${name}: gzip output`)
  }

  // RFC 1952 optional header fields: FEXTRA, FNAME, FCOMMENT, FHCRC.
  const custom = customGzip(Buffer.from('header fields payload ✓'.repeat(50)))
  assert.deepEqual(gunzipSync(custom), Buffer.from('header fields payload ✓'.repeat(50)))
  writeWs(INPUT, custom)
  const customWritten = api.gzip_inflate(INPUT, custom.length, OUTPUT, OUTPUT_SIZE)
  assert.equal(api.last_error(), 0)
  assert.deepEqual(readWs(OUTPUT, customWritten), Buffer.from('header fields payload ✓'.repeat(50)))

  // Concatenated gzip members.
  const a = Buffer.from('first member '.repeat(100))
  const b = deterministicBinary(2000, 77)
  const joined = Buffer.concat([gzipSync(a), gzipSync(b)])
  writeWs(INPUT, joined)
  const joinedWritten = api.gzip_inflate(INPUT, joined.length, OUTPUT, OUTPUT_SIZE)
  assert.equal(api.last_error(), 0)
  assert.equal(joinedWritten, a.length + b.length)
  assert.deepEqual(readWs(OUTPUT, joinedWritten), Buffer.concat([a, b]))

  // Header CRC failure.
  const badHeaderCrc = Buffer.from(custom)
  // Header length: 10 fixed + 2 xlen + 5 extra + 'name.txt\0' + 'comment\0' + 2 crc16.
  const crc16Offset = 10 + 2 + 5 + Buffer.byteLength('name.txt') + 1 +
    Buffer.byteLength('comment') + 1
  badHeaderCrc[crc16Offset] ^= 0xff
  writeWs(INPUT, badHeaderCrc)
  assert.equal(api.gzip_inflate(INPUT, badHeaderCrc.length, OUTPUT, OUTPUT_SIZE), U64_MAX)
  assert.equal(api.last_error(), ERR_GZIP)

  // Trailer CRC failure, size failure and truncation.
  const valid = gzipSync(readme)
  const badCrc = Buffer.from(valid)
  badCrc[badCrc.length - 8] ^= 0xff
  writeWs(INPUT, badCrc)
  assert.equal(api.gzip_inflate(INPUT, badCrc.length, OUTPUT, OUTPUT_SIZE), U64_MAX)
  assert.equal(api.last_error(), ERR_CRC)

  const badSize = Buffer.from(valid)
  badSize[badSize.length - 1] ^= 0x01
  writeWs(INPUT, badSize)
  assert.equal(api.gzip_inflate(INPUT, badSize.length, OUTPUT, OUTPUT_SIZE), U64_MAX)
  assert.equal(api.last_error(), ERR_SIZE)

  const truncated = valid.subarray(0, valid.length - 3)
  writeWs(INPUT, truncated)
  assert.equal(api.gzip_inflate(INPUT, truncated.length, OUTPUT, OUTPUT_SIZE), U64_MAX)
  assert.ok(api.last_error() !== 0)

  // Bad magic and insufficient output capacity.
  writeWs(INPUT, Buffer.from('not a gzip file at all'))
  assert.equal(api.gzip_inflate(INPUT, 22, OUTPUT, OUTPUT_SIZE), U64_MAX)
  assert.equal(api.last_error(), ERR_GZIP)
  writeWs(INPUT, valid)
  assert.equal(api.gzip_inflate(INPUT, valid.length, OUTPUT, readme.length - 1), U64_MAX)
  assert.equal(api.last_error(), ERR_OUTPUT)
})

test('ZIP builder writes valid stored archives readable by fflate and Blood', () => {
  const files = [
    { name: 'AndroidManifest.xml', data: Buffer.from('<manifest package="com.example.demo" versionCode="7"/>') },
    { name: 'classes.dex', data: deterministicBinary(4096, 21) },
    { name: 'empty.txt', data: Buffer.alloc(0) },
    { name: 'Payload/Demo.app/Info.plist', data: Buffer.from('<?xml version="1.0"?><plist><dict/></plist>') },
    { name: 'Payload/Demo.app/Assets/日本語-данные.bin', data: deterministicBinary(700, 22) },
  ]
  let cursor = INPUT
  const placed = []
  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8')
    const nameOffset = cursor
    cursor = writeWs(cursor, name) + 32
    const dataOffset = cursor
    cursor = writeWs(cursor, file.data) + 32
    placed.push({ ...file, name, nameOffset, nameLength: name.length, dataOffset })
  }

  assert.equal(api.zip_builder_reset(OUTPUT, OUTPUT_SIZE), 0)
  assert.equal(api.last_error(), 0)
  for (let i = 0; i < placed.length; i++) {
    const file = placed[i]
    const index = api.zip_builder_add(file.nameOffset, file.nameLength, file.dataOffset, file.data.length)
    assert.equal(index, i, `builder add ${file.name}: ${api.last_error()}`)
    assert.equal(api.zip_builder_count(), i + 1)
    assert.equal(api.last_error(), 0)
  }
  const length = api.zip_builder_finish()
  assert.notEqual(length, U64_MAX)
  assert.equal(api.last_error(), 0)
  assert.equal(api.zip_builder_length(), length)
  assert.equal(api.zip_builder_count(), files.length)
  const archive = readWs(OUTPUT, length)

  // External ZIP reader confirms valid local headers, central directory and EOCD.
  const external = unzipSync(archive)
  assert.deepEqual(Object.keys(external), files.map(f => f.name))
  for (const file of files) {
    assert.deepEqual(Buffer.from(external[file.name]), file.data, `fflate unzip ${file.name}`)
  }

  // No more entries can be added after finish.
  assert.equal(api.zip_builder_add(placed[0].nameOffset, placed[0].nameLength,
    placed[0].dataOffset, placed[0].data.length), U64_MAX)
  assert.equal(api.last_error(), ERR_STATE)

  // Read the archive back through the Blood ZIP reader.
  assert.equal(api.zip_open(OUTPUT, length), files.length)
  assert.equal(api.last_error(), 0)
  assert.equal(api.zip_entry_count(), files.length)
  for (let i = 0; i < files.length; i++) {
    const file = placed[i]
    assert.equal(api.zip_entry_name_length(i), file.nameLength)
    assert.equal(api.zip_entry_name(i, SCRATCH, 1024), file.nameLength)
    assert.deepEqual(readWs(SCRATCH, file.nameLength), file.name)
    assert.equal(api.zip_entry_method(i), 0)
    assert.equal(api.zip_entry_flags(i) & 0x0800, 0x0800)
    assert.equal(api.zip_entry_crc32(i), crc32(file.data) >>> 0)
    assert.equal(api.zip_entry_compressed_size(i), file.data.length)
    assert.equal(api.zip_entry_uncompressed_size(i), file.data.length)
    assert.ok(api.zip_entry_local_offset(i) < length)

    const extracted = api.zip_extract(i, INPUT, INPUT_SIZE)
    assert.notEqual(extracted, U64_MAX, `blood extract ${file.name}: ${api.last_error()}`)
    assert.equal(api.last_error(), 0)
    assert.equal(extracted, file.data.length)
    assert.deepEqual(readWs(INPUT, extracted), file.data)

    const atScratch = writeWs(SCRATCH + 2048, file.name)
    assert.equal(api.zip_find(SCRATCH + 2048, file.nameLength), i)
    const byName = api.zip_extract_name(SCRATCH + 2048, file.nameLength, INPUT, INPUT_SIZE)
    assert.notEqual(byName, U64_MAX)
    assert.equal(api.last_error(), 0)
    assert.equal(byName, file.data.length)
    assert.deepEqual(readWs(INPUT, byName), file.data)
    assert.ok(atScratch > SCRATCH)
  }

  // Name too long for the destination buffer fails cleanly.
  assert.equal(api.zip_entry_name(0, SCRATCH, 2), U64_MAX)
  assert.equal(api.last_error(), ERR_OUTPUT)
  assert.equal(api.zip_find(SCRATCH, 1), U64_MAX)
  writeWs(SCRATCH, Buffer.from('missing-entry'))
  assert.equal(api.zip_find(SCRATCH, 13), U64_MAX)
  assert.equal(api.last_error(), 0)

  // Empty archive builder produces a valid EOCD-only ZIP.
  assert.equal(api.zip_builder_reset(OUTPUT, OUTPUT_SIZE), 0)
  const emptyLength = api.zip_builder_finish()
  assert.equal(emptyLength, 22)
  assert.equal(api.zip_open(OUTPUT, emptyLength), 0)
  assert.equal(api.last_error(), 0)
  assert.equal(api.zip_entry_count(), 0)
  assert.deepEqual(Object.keys(unzipSync(readWs(OUTPUT, emptyLength))), [])
})

test('ZIP reader opens real deflated APK/IPA-shaped archives and verifies CRCs', () => {
  const apkFiles = {
    'AndroidManifest.xml': Buffer.from(Array.from({ length: 600 }, (_, i) => (i * 37) & 255)),
    'classes.dex': deterministicBinary(6000, 31),
    'resources.arsc': deterministicBinary(3000, 32),
    'res/drawable/icon.png': deterministicBinary(1500, 33),
    'META-INF/MANIFEST.MF': Buffer.from('Manifest-Version: 1.0\r\nCreated-By: zip-deflate test\r\n'.repeat(30)),
  }
  const apk = Buffer.from(zipSync(apkFiles, { level: 6 }))
  assert.equal(apk[8] | (apk[9] << 8), 8, 'first APK entry must be deflated')
  writeWs(INPUT, apk)
  assert.equal(api.zip_open(INPUT, apk.length), Object.keys(apkFiles).length)
  assert.equal(api.last_error(), 0)
  for (let i = 0; i < Object.keys(apkFiles).length; i++) {
    assert.equal(api.zip_entry_method(i), 8)
    const nameLength = api.zip_entry_name_length(i)
    assert.notEqual(api.zip_entry_name(i, SCRATCH, 1024), U64_MAX)
    const name = readWs(SCRATCH, nameLength).toString('utf8')
    const expected = apkFiles[name]
    assert.ok(expected, `unexpected APK entry ${name}`)
    assert.equal(api.zip_entry_uncompressed_size(i), expected.length)
    assert.equal(api.zip_entry_crc32(i), crc32(expected) >>> 0)
    const extracted = api.zip_extract(i, OUTPUT, OUTPUT_SIZE)
    assert.notEqual(extracted, U64_MAX, `extract APK ${name}: ${api.last_error()}`)
    assert.equal(api.last_error(), 0)
    assert.equal(extracted, expected.length)
    assert.deepEqual(readWs(OUTPUT, extracted), expected)
  }
  const dexName = Buffer.from('classes.dex')
  writeWs(SCRATCH + 2048, dexName)
  const dexIndex = api.zip_find(SCRATCH + 2048, dexName.length)
  assert.ok(dexIndex !== U64_MAX)
  assert.notEqual(api.zip_extract_name(SCRATCH + 2048, dexName.length, OUTPUT, OUTPUT_SIZE), U64_MAX)
  assert.deepEqual(readWs(OUTPUT, apkFiles['classes.dex'].length), apkFiles['classes.dex'])

  // IPA-shaped archive with nested payload paths.
  const ipaFiles = {
    'Payload/Demo.app/Info.plist': Buffer.from('<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.example.demo</string></dict></plist>\n'),
    'Payload/Demo.app/Demo': deterministicBinary(9000, 41),
    'Payload/Demo.app/Assets.car': deterministicBinary(4500, 42),
    'Payload/Demo.app/Base.lproj/Main.storyboardc/Info.plist': Buffer.from('storyboard metadata '.repeat(80)),
  }
  const ipa = Buffer.from(zipSync(ipaFiles, { level: 9 }))
  writeWs(INPUT, ipa)
  assert.equal(api.zip_open(INPUT, ipa.length), Object.keys(ipaFiles).length)
  assert.equal(api.last_error(), 0)
  for (let i = 0; i < Object.keys(ipaFiles).length; i++) {
    const nameLength = api.zip_entry_name_length(i)
    api.zip_entry_name(i, SCRATCH, 1024)
    const name = readWs(SCRATCH, nameLength).toString('utf8')
    const expected = ipaFiles[name]
    assert.ok(expected, `unexpected IPA entry ${name}`)
    assert.equal(api.zip_entry_method(i), 8)
    const extracted = api.zip_extract(i, OUTPUT, OUTPUT_SIZE)
    assert.notEqual(extracted, U64_MAX)
    assert.equal(api.last_error(), 0)
    assert.deepEqual(readWs(OUTPUT, extracted), expected)
  }

  // Stored ZIP read path (method 0) from an external writer.
  const storedFiles = {
    'stored.txt': Buffer.from('stored content '.repeat(500)),
    'raw.bin': deterministicBinary(2048, 51),
  }
  const storedZip = Buffer.from(zipSync(storedFiles, { level: 0 }))
  assert.equal(storedZip[8] | (storedZip[9] << 8), 0)
  writeWs(INPUT, storedZip)
  assert.equal(api.zip_open(INPUT, storedZip.length), Object.keys(storedFiles).length)
  assert.equal(api.last_error(), 0)
  for (let i = 0; i < Object.keys(storedFiles).length; i++) {
    assert.equal(api.zip_entry_method(i), 0)
    const nameLength = api.zip_entry_name_length(i)
    api.zip_entry_name(i, SCRATCH, 1024)
    const name = readWs(SCRATCH, nameLength).toString('utf8')
    const extracted = api.zip_extract(i, OUTPUT, OUTPUT_SIZE)
    assert.notEqual(extracted, U64_MAX, `stored extract ${name}: ${api.last_error()}`)
    assert.equal(api.last_error(), 0)
    assert.deepEqual(readWs(OUTPUT, extracted), storedFiles[name])
  }

  // ZIP comment: EOCD scan must find a commented archive.
  const comment = Buffer.from('zip-deflate comment')
  const commented = Buffer.concat([storedZip, comment])
  commented.writeUInt16LE(comment.length, storedZip.length - 22 + 20)
  writeWs(INPUT, commented)
  assert.equal(api.zip_open(INPUT, commented.length), Object.keys(storedFiles).length)
  assert.equal(api.last_error(), 0)
  assert.notEqual(api.zip_extract(0, OUTPUT, OUTPUT_SIZE), U64_MAX)
  assert.equal(api.last_error(), 0)

  // CRC verification failure: corrupt central directory CRC of a deflated entry.
  const eocd = apk.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  assert.ok(eocd > 0)
  const cdOffset = apk.readUInt32LE(eocd + 16)
  const badCentralCrc = Buffer.from(apk)
  badCentralCrc[cdOffset + 16] ^= 0xff
  writeWs(INPUT, badCentralCrc)
  assert.equal(api.zip_open(INPUT, badCentralCrc.length), Object.keys(apkFiles).length)
  const firstName = readWsAfterName(0)
  const originalCrc = crc32(apkFiles[firstName]) >>> 0
  assert.equal(api.zip_entry_crc32(0), (originalCrc ^ 0xff) >>> 0)
  // Extracting entry 0 must inflate then reject the mismatched CRC.
  assert.equal(api.zip_extract(0, OUTPUT, OUTPUT_SIZE), U64_MAX)
  assert.equal(api.last_error(), ERR_CRC)

  // CRC failure on a stored entry by corrupting its data byte.
  const badStored = Buffer.from(storedZip)
  const nameLen = badStored.readUInt16LE(26)
  const extraLen = badStored.readUInt16LE(28)
  badStored[30 + nameLen + extraLen] ^= 0xff
  writeWs(INPUT, badStored)
  assert.equal(api.zip_open(INPUT, badStored.length), Object.keys(storedFiles).length)
  assert.equal(api.zip_extract(0, OUTPUT, OUTPUT_SIZE), U64_MAX)
  assert.equal(api.last_error(), ERR_CRC)

  // Unsupported compression method and encrypted flag in central directory.
  const badMethod = Buffer.from(storedZip)
  badMethod.writeUInt16LE(12, cdOffsetFor(storedZip) + 10)
  writeWs(INPUT, badMethod)
  assert.equal(api.zip_open(INPUT, badMethod.length), Object.keys(storedFiles).length)
  assert.equal(api.zip_extract(0, OUTPUT, OUTPUT_SIZE), U64_MAX)
  assert.equal(api.last_error(), ERR_METHOD)

  const encrypted = Buffer.from(storedZip)
  const cdEnc = cdOffsetFor(storedZip)
  encrypted.writeUInt16LE(encrypted.readUInt16LE(cdEnc + 8) | 1, cdEnc + 8)
  writeWs(INPUT, encrypted)
  assert.equal(api.zip_open(INPUT, encrypted.length), Object.keys(storedFiles).length)
  assert.equal(api.zip_extract(0, OUTPUT, OUTPUT_SIZE), U64_MAX)
  assert.equal(api.last_error(), ERR_ZIP)

  // Truncated and random data are rejected as ZIP archives.
  writeWs(INPUT, Buffer.from('not a zip archive at all'))
  assert.equal(api.zip_open(INPUT, 25), U64_MAX)
  assert.equal(api.last_error(), ERR_ZIP)
  writeWs(INPUT, apk.subarray(0, apk.length - 1))
  assert.equal(api.zip_open(INPUT, apk.length - 1), U64_MAX)
  assert.equal(api.last_error(), ERR_ZIP)
  assert.equal(api.zip_extract(0, OUTPUT, OUTPUT_SIZE), U64_MAX)
  assert.equal(api.last_error(), 1)
})

const realApkFixture = resolve(root, '.work/transport-apk-fixture/fixture.apk')
test('ZIP reader opens an actual APK fixture when available',
  { skip: !existsSync(realApkFixture) }, () => {
    const apk = readFileSync(realApkFixture)
    const expected = unzipSync(apk)
    const names = Object.keys(expected)
    writeWs(INPUT, apk)
    assert.equal(api.zip_open(INPUT, apk.length), names.length)
    assert.equal(api.last_error(), 0)
    for (let i = 0; i < names.length; i++) {
      const nameLength = api.zip_entry_name_length(i)
      api.zip_entry_name(i, SCRATCH, 1024)
      const name = readWs(SCRATCH, nameLength).toString('utf8')
      assert.ok(name in expected, `unexpected fixture entry ${name}`)
      const written = api.zip_extract(i, OUTPUT, OUTPUT_SIZE)
      assert.notEqual(written, U64_MAX, `extract fixture ${name}: ${api.last_error()}`)
      assert.equal(api.last_error(), 0)
      assert.deepEqual(readWs(OUTPUT, written), Buffer.from(expected[name]))
    }
  })

function readWsAfterName(index) {
  // Helper only used to derive the original first APK file name for a sanity
  // check above; central directory name is read via the Blood entry name.
  const length = api.zip_entry_name_length(index)
  api.zip_entry_name(index, SCRATCH, 1024)
  return readWs(SCRATCH, length).toString('utf8')
}

function cdOffsetFor(zip) {
  const eocd = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  return zip.readUInt32LE(eocd + 16)
}
