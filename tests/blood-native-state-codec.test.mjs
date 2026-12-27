import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import zlib from 'node:zlib'
import { buildSync } from 'esbuild'
import 'fake-indexeddb/auto'
import { bucketHash } from '../web/ios-state.mjs'
import {
  SNAPSHOT_FORMAT,
  createSnapshotEnvelope,
  exportStateSnapshot,
  openAppStorage,
} from '../web/storage.mjs'
import makeStateCodec from '../runtime/wasm/state-codec.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const codec = makeStateCodec({})

function loadBundle(contents) {
  const { outputFiles } = buildSync({
    stdin: { contents, resolveDir: root },
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
  })
  return import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].text).toString('base64'))
}

const filePicker = await loadBundle(`export { SAMPLE_PHOTOS, generateSampleImage } from './web/file-picker.ts'`)
const capture = await loadBundle(`export { computePngStripLayout, recordingFileExtension, recordingFileName } from './web/capture.ts'`)

const sha256 = data => createHash('sha256').update(data).digest('hex')

function rawBucketHash(bytes) {
  let a = 0x811c9dc5 >>> 0
  let b = 0x85ebca6b >>> 0
  for (let n of bytes) {
    n &= 255
    a = Math.imul(a ^ n, 0x01000193) >>> 0
    b = Math.imul(b ^ ((n + 0x9e) & 255), 0x9e3779b1) >>> 0
    b = (b ^ (b >>> 15)) >>> 0
  }
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0')
}

function parsePng(bytes) {
  assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], 'PNG signature')
  const chunks = []
  let pos = 8
  while (pos < bytes.length) {
    assert.ok(pos + 12 <= bytes.length, 'truncated PNG chunk')
    const length = bytes.readUInt32BE(pos)
    const type = bytes.subarray(pos + 4, pos + 8).toString('ascii')
    const payload = bytes.subarray(pos + 8, pos + 8 + length)
    assert.ok(pos + 12 + length <= bytes.length, `truncated ${type} chunk`)
    const storedCrc = bytes.readUInt32BE(pos + 8 + length)
    const computedCrc = zlib.crc32(bytes.subarray(pos + 4, pos + 8 + length)) >>> 0
    assert.equal(storedCrc, computedCrc, `CRC32 mismatch in ${type}`)
    chunks.push({ type, payload, length })
    pos += 12 + length
  }
  assert.equal(pos, bytes.length, 'trailing bytes after PNG')
  assert.deepEqual(chunks.map(c => c.type), ['IHDR', 'IDAT', 'IEND'], 'PNG chunk order')
  const ihdr = chunks[0]
  assert.equal(ihdr.length, 13)
  const width = ihdr.payload.readUInt32BE(0)
  const height = ihdr.payload.readUInt32BE(4)
  assert.equal(ihdr.payload[8], 8, 'bit depth')
  assert.equal(ihdr.payload[9], 6, 'RGBA colour type')
  assert.equal(ihdr.payload[10], 0, 'deflate compression method')
  assert.equal(ihdr.payload[11], 0, 'filter method')
  assert.equal(ihdr.payload[12], 0, 'non-interlaced')
  assert.equal(chunks[2].length, 0, 'empty IEND')
  const compressed = Buffer.concat(chunks.slice(1, -1).map(c => Buffer.from(c.payload)))
  assert.equal(compressed[0], 0x78, 'zlib CMF')
  assert.equal(compressed[1], 0x01, 'zlib FLG without preset dictionary')
  const raw = zlib.inflateSync(compressed)
  assert.equal(raw.length, height * (width * 4 + 1), 'raw scanline length')
  for (let y = 0; y < height; y++) {
    assert.equal(raw[y * (width * 4 + 1)], 0, 'filter type None')
  }
  const rgba = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++) {
    const start = y * (width * 4 + 1) + 1
    raw.copy(rgba, y * width * 4, start, start + width * 4)
  }
  return { width, height, chunks, raw, rgba, compressed }
}

function workspacePng(length) {
  const offset = Number(codec.offset_png())
  return Buffer.from(codec.bytes.subarray(offset, offset + length))
}

function packedPair(value) {
  return [Math.floor(value / 4294967296), value % 4294967296]
}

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

test('state-codec is a zero-import, zero-unsafe Blood Wasm package', () => {
  const source = readFileSync(resolve(root, 'blood/state-codec/src/lib.blood'), 'utf8')
  const snapshot = readFileSync(resolve(root, 'blood/state-codec/src/snapshot.blood'), 'utf8')
  const captureSource = readFileSync(resolve(root, 'blood/state-codec/src/capture.blood'), 'utf8')
  const samples = readFileSync(resolve(root, 'blood/state-codec/src/samples.blood'), 'utf8')
  const all = [source, snapshot, captureSource, samples].join('\n')
  const abi = JSON.parse(readFileSync(resolve(root, 'blood/state-codec/abi.json'), 'utf8'))
  const generated = readFileSync(resolve(root, 'runtime/wasm/state-codec.mjs'), 'utf8')
  assert.equal(abi.name, 'state-codec')
  assert.equal(abi.imports.length, 0)
  assert.equal(abi.ws.kind, 'bytes')
  assert.ok(!/std\.Unsafe/.test(all), 'package must stay zero-unsafe')
  assert.ok(!/\bextern\b/.test(all), 'package must declare no host services')
  assert.ok(!/\bstatic\b/.test(all), 'package must not use static globals')
  assert.ok(!/\blet\s+mut\b/.test(all), 'Blood 0.0.22 has no let mut')
  assert.match(generated, /"imports":\[\]/)
  assert.equal(codec.blood, true)
  assert.equal(codec.workspace_bytes(), 2097152)
  assert.equal(codec.bytes.length, 2097152)
  assert.equal(codec.sample_count(), 5)
})

test('pure Blood SHA-256, CRC32, Adler32 and base64 match Node references', () => {
  const samples = [
    '',
    'abc',
    'The quick brown fox jumps over the lazy dog',
    'x'.repeat(55),
    'x'.repeat(56),
    'x'.repeat(64),
    'x'.repeat(1000),
    '\u0000\u00ff\u{1f600}',
  ]
  const binary = Uint8Array.from({ length: 257 }, (_, i) => (i * 73 + 19) & 255)
  for (const value of samples) {
    const bytes = new TextEncoder().encode(value)
    const expected = sha256(bytes)
    assert.equal(codec.sha256(value), expected, `sha256 string ${value.slice(0, 12)}`)
    assert.equal(codec.sha256_hex(bytes), expected)
    assert.equal(codec.sha256_raw(bytes), 32)
    const base = Number(codec.offset_digest())
    assert.equal(Buffer.from(codec.bytes.subarray(base, base + 32)).toString('hex'), expected)
    assert.equal(codec.crc32(bytes), zlib.crc32(bytes) >>> 0)
    assert.equal(codec.base64_encode(bytes), Buffer.from(bytes).toString('base64'))
    const adler = (() => {
      let a = 1, b = 0
      for (const byte of bytes) { a = (a + byte) % 65521; b = (b + a) % 65521 }
      return ((b << 16) | a) >>> 0
    })()
    assert.equal(codec.adler32(bytes), adler)
  }
  assert.equal(codec.sha256(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  assert.equal(codec.sha256(binary), sha256(binary))
  assert.equal(codec.crc32(binary), zlib.crc32(binary) >>> 0)
  assert.equal(codec.crc32('123456789'), 0xcbf43926)
  assert.equal(codec.adler32('Wikipedia'), 0x11e60398)
})

test('IOSState bucket hashing matches web/ios-state.mjs and detects unchanged buckets', () => {
  const strings = ['', 'dark', 'light', 'preferences', 'héllo😀', 'a'.repeat(500)]
  for (const text of strings) {
    assert.equal(codec.bucket_hash_text(text), bucketHash(text), `string bucket ${text.slice(0, 12)}`)
  }
  const byteViews = [
    new Uint8Array(0),
    Uint8Array.of(1, 2, 3),
    Uint8Array.from({ length: 256 }, (_, i) => i),
    Uint8Array.of(255, 0, 128, 127),
  ]
  for (const bytes of byteViews) {
    assert.equal(codec.bucket_hash_bytes(bytes), bucketHash(bytes), 'byte view bucket')
  }
  for (const number of [0, -0, 1, -1, 1.5, 123456.789, Infinity, -Infinity, NaN]) {
    assert.equal(codec.bucket_hash_number(number), bucketHash(number), `number bucket ${Object.is(number, -0) ? '-0' : number}`)
  }
  const rawCases = [[], [0], [1, 2, 3], [255, 0, 128, 64, 7]]
  for (const raw of rawCases) {
    const bytes = Uint8Array.from(raw)
    assert.equal(codec.bucket_hash(bytes), rawBucketHash(bytes))
  }
  assert.equal(codec.bucket_hash_sha256('bucket-payload'), sha256('bucket-payload'))

  // Delta skipping: a bucket is skipped only while its content hash is equal.
  const rows = [['theme', 'dark'], ['mode', 'compact']]
  const serialized = JSON.stringify(rows)
  const first = codec.bucket_hash_text(serialized)
  const second = codec.bucket_hash_text(JSON.stringify([['theme', 'dark'], ['mode', 'compact']]))
  const changed = codec.bucket_hash_text(JSON.stringify([['theme', 'light'], ['mode', 'compact']]))
  assert.equal(first, second)
  assert.notEqual(first, changed)
  const bytesA = codec.bucket_hash_bytes(Uint8Array.of(1, 2, 3, 4))
  const bytesB = codec.bucket_hash_bytes(Uint8Array.of(1, 2, 3, 4))
  const bytesC = codec.bucket_hash_bytes(Uint8Array.of(1, 2, 3, 5))
  assert.equal(bytesA, bytesB)
  assert.notEqual(bytesA, bytesC)
})

test('snapshot v2 canonical hashing, validation and tamper rejection match web/storage.mjs', async () => {
  const fields = {
    preferences: Buffer.from('preferences-record').toString('base64'),
    files: '',
    keychain: Buffer.from([0, 1, 2, 255]).toString('base64'),
    cookies: Buffer.from('cookies-record').toString('base64'),
  }
  const app = { bundle: 'com.example.snapshot', revision: 'rev-abc' }
  const options = {
    app,
    platform: 'ios',
    createdAt: '2026-01-02T03:04:05.678Z',
  }
  const envelope = await createSnapshotEnvelope(fields, options)
  const canonical = canonicalV2(SNAPSHOT_FORMAT, envelope.platform, envelope.bundleId, envelope.createdAt, app, fields)
  const digest = sha256(canonical)
  assert.equal(envelope.digest, digest)
  assert.equal(codec.snapshot_canonical(JSON.stringify(envelope)), canonical)
  assert.equal(codec.snapshot_digest(JSON.stringify(envelope)), digest)
  assert.equal(codec.snapshot_valid(JSON.stringify(envelope), '', false), true)
  assert.equal(codec.snapshot_valid(JSON.stringify(envelope), app.bundle, false), true)
  assert.equal(codec.snapshot_validate(JSON.stringify(envelope), '', false), '')
  assert.equal(
    codec.canonical_snapshot_v2(
      SNAPSHOT_FORMAT,
      envelope.platform,
      envelope.bundleId,
      envelope.createdAt,
      app.bundle,
      app.revision,
      JSON.stringify(fields),
    ),
    canonical,
  )
  assert.equal(
    codec.snapshot_v2_digest(
      SNAPSHOT_FORMAT,
      envelope.platform,
      envelope.bundleId,
      envelope.createdAt,
      app.bundle,
      app.revision,
      JSON.stringify(fields),
    ),
    digest,
  )

  // JSON re-ordering must not affect canonical hashing.
  const reordered = JSON.stringify({
    sha256: envelope.sha256,
    fields: envelope.fields,
    digest: envelope.digest,
    createdAt: envelope.createdAt,
    bundleId: envelope.bundleId,
    platform: envelope.platform,
    app: envelope.app,
    version: envelope.version,
    schemaVersion: envelope.schemaVersion,
    format: envelope.format,
  })
  assert.equal(codec.snapshot_valid(reordered, app.bundle, false), true)
  assert.equal(codec.snapshot_digest(reordered), digest)

  // Tampering with any protected field must fail integrity validation.
  const tampered = structuredClone(envelope)
  tampered.fields.preferences = Buffer.from('tampered').toString('base64')
  assert.equal(
    codec.snapshot_validate(JSON.stringify(tampered), '', false),
    'State snapshot integrity check failed (SHA-256 mismatch).',
  )
  const badSha = structuredClone(envelope)
  badSha.sha256 = '0'.repeat(64)
  assert.match(codec.snapshot_validate(JSON.stringify(badSha), '', false), /digests do not match/)
  const badDigest = structuredClone(envelope)
  badDigest.digest = 'deadbeef'
  assert.match(codec.snapshot_validate(JSON.stringify(badDigest), '', false), /valid SHA-256 integrity digest/)
  const wrongBundle = structuredClone(envelope)
  wrongBundle.app.bundle = 'com.example.other'
  assert.match(codec.snapshot_validate(JSON.stringify(wrongBundle), '', false), /does not match bundleId/)
  const badCreated = structuredClone(envelope)
  badCreated.createdAt = 'not-a-date'
  assert.match(codec.snapshot_validate(JSON.stringify(badCreated), '', false), /valid createdAt/)
  const badPlatform = structuredClone(envelope)
  badPlatform.platform = 'x'.repeat(33)
  assert.match(codec.snapshot_validate(JSON.stringify(badPlatform), '', false), /platform metadata/)
  assert.equal(codec.snapshot_validate(JSON.stringify(envelope), 'com.example.other', false),
    'State snapshot bundle "com.example.snapshot" does not match target app "com.example.other".')
  assert.equal(codec.snapshot_validate(JSON.stringify(envelope), 'com.example.other', true), '')
  assert.equal(codec.snapshot_validate('not json {', '', false), 'Invalid state snapshot JSON.')
  assert.equal(codec.snapshot_validate('[]', '', false), 'Invalid state snapshot structure.')
  assert.equal(codec.snapshot_validate(JSON.stringify({ ...envelope, format: 'other' }), '', false),
    'Unsupported state snapshot format.')
  assert.equal(codec.snapshot_validate(JSON.stringify({ ...envelope, version: 99 }), '', false),
    'Unsupported state snapshot version.')
  assert.equal(codec.snapshot_validate(JSON.stringify({ ...envelope, schemaVersion: 3 }), '', false),
    'Unsupported state snapshot schema version.')
  const invalidFieldName = structuredClone(envelope)
  invalidFieldName.fields.BadName = 'AQID'
  assert.equal(codec.snapshot_validate(JSON.stringify(invalidFieldName), '', false), 'Invalid guest storage field.')
  const badB64 = await createSnapshotEnvelope({ preferences: '!!!!' }, options)
  assert.equal(codec.snapshot_validate(JSON.stringify(badB64), '', false), 'Corrupted snapshot field encoding.')
})

test('snapshot v1 legacy canonical form round-trips and rejects tampering', () => {
  const app = { bundle: 'com.example.legacy', revision: 'legacy-rev' }
  const fields = { preferences: 'BAU=', keychain: 'AQID', files: '' }
  const canonical = canonicalV1(SNAPSHOT_FORMAT, 1, app, fields)
  const digest = sha256(canonical)
  const snapshot = {
    format: SNAPSHOT_FORMAT,
    version: 1,
    app,
    fields,
    sha256: digest,
  }
  const json = JSON.stringify(snapshot)
  assert.equal(codec.snapshot_canonical(json), canonical)
  assert.equal(codec.snapshot_digest(json), digest)
  assert.equal(codec.snapshot_valid(json, '', false), true)
  assert.equal(codec.snapshot_validate(json, app.bundle, false), '')
  assert.equal(
    codec.canonical_snapshot_v1(SNAPSHOT_FORMAT, 1, app.bundle, app.revision, JSON.stringify(fields)),
    canonical,
  )
  assert.equal(
    codec.snapshot_v1_digest(SNAPSHOT_FORMAT, 1, app.bundle, app.revision, JSON.stringify(fields)),
    digest,
  )
  const tampered = structuredClone(snapshot)
  tampered.fields.preferences = 'BAY='
  assert.equal(
    codec.snapshot_validate(JSON.stringify(tampered), '', false),
    'State snapshot integrity check failed (SHA-256 mismatch).',
  )
  const v2Legacy = { ...snapshot, version: 2 }
  const legacyCanonical = canonicalV1(SNAPSHOT_FORMAT, 2, app, fields)
  const legacyDigest = sha256(legacyCanonical)
  v2Legacy.sha256 = legacyDigest
  assert.equal(codec.snapshot_canonical(JSON.stringify(v2Legacy)), legacyCanonical)
  assert.equal(codec.snapshot_valid(JSON.stringify(v2Legacy), '', false), true)
})

test('real storage export snapshots validate in Blood and tampering is rejected', async () => {
  const app = { bundle: 'com.example.real-snapshot', revision: 'a'.repeat(64) }
  const store = await openAppStorage(crypto.randomUUID(), app)
  await store.save({
    preferences: [['theme', 'dark']],
    files: [['/note.txt', Uint8Array.of(1, 2, 3)]],
    keychain: [['token', Uint8Array.of(9, 8, 7)]],
    cookies: { cookies: [{ name: 'sid', value: 'demo' }] },
  })
  const snapshot = await exportStateSnapshot(crypto.randomUUID(), app)
  // createSnapshotEnvelope/exportStateSnapshot both produce a v2 envelope.
  assert.equal(codec.snapshot_valid(JSON.stringify(snapshot), app.bundle, false), true)
  const canonical = canonicalV2(snapshot.format, snapshot.platform, snapshot.bundleId, snapshot.createdAt, snapshot.app, snapshot.fields)
  assert.equal(snapshot.digest, sha256(canonical))
  assert.equal(codec.snapshot_digest(JSON.stringify(snapshot)), snapshot.digest)
  const tampered = structuredClone(snapshot)
  tampered.fields.preferences = Buffer.from('changed').toString('base64')
  assert.match(codec.snapshot_validate(JSON.stringify(tampered), '', false), /integrity check failed/)
})

test('recording state machine tracks pause/resume duration, frames and thumbnail cadence', () => {
  codec.record_reset()
  assert.equal(codec.record_phase(), 0)
  assert.equal(codec.record_idle(), true)
  assert.equal(codec.record_recording(), false)
  assert.equal(codec.record_elapsed(5000), 0)
  assert.equal(codec.record_pause(10), false)
  assert.equal(codec.record_resume(10), false)
  assert.equal(codec.record_stop(10), false)
  assert.equal(codec.record_frame(100, 200), 0)

  assert.equal(codec.record_start(1000), true)
  assert.equal(codec.record_start(1500), false, 'already recording')
  assert.equal(codec.record_phase(), 1)
  assert.equal(codec.record_recording(), true)
  assert.equal(codec.record_paused(), false)
  assert.equal(codec.record_started_at(), 1000)
  assert.equal(codec.record_elapsed(1500), 500)

  // Frame counting and every-fifth-frame thumbnail cadence, capped at 12 thumbnails.
  for (let i = 1; i <= 4; i++) assert.equal(codec.record_frame(100, 200), i)
  assert.equal(codec.record_thumbnail_count(), 0)
  assert.equal(codec.record_frame(100, 200), 5)
  assert.equal(codec.record_thumbnail_count(), 1)
  assert.equal(codec.record_thumbnail_due(100, 200), true)
  assert.equal(codec.record_frame(0, 200), 5, 'zero-width frame ignored')
  assert.equal(codec.record_frame(100, 0), 5, 'zero-height frame ignored')
  for (let i = 6; i <= 12; i++) assert.equal(codec.record_frame(100, 200), i)
  assert.equal(codec.record_frame_count(), 12)
  assert.equal(codec.record_thumbnail_count(), 2)
  for (let i = 13; i <= 60; i++) codec.record_frame(100, 200)
  assert.equal(codec.record_frame_count(), 60)
  assert.equal(codec.record_thumbnail_count(), 12)
  assert.equal(codec.record_thumbnail_due(100, 200), false, 'strip thumbnail cap reached')

  // Reset counts for pause/resume timing assertions.
  codec.record_reset()
  assert.equal(codec.record_start(1000), true)
  assert.equal(codec.record_elapsed(1500), 500)
  assert.equal(codec.record_pause(2000), true)
  assert.equal(codec.record_phase(), 2)
  assert.equal(codec.record_paused(), true)
  assert.equal(codec.record_recording(), true)
  assert.equal(codec.record_pause(2500), true, 'double pause is idempotent')
  assert.equal(codec.record_frame(100, 200), 0, 'frames drawn while paused are ignored')
  assert.equal(codec.record_elapsed(6500), 1000, 'paused wall time does not accrue')
  assert.equal(codec.record_resume(7000), true)
  assert.equal(codec.record_phase(), 1)
  assert.equal(codec.record_elapsed(7500), 1500)
  assert.equal(codec.record_toggle(8000), true)
  assert.equal(codec.record_paused(), true)
  assert.equal(codec.record_elapsed(9000), 2000, 'second pause freezes elapsed')
  assert.equal(codec.record_toggle(9000), true)
  assert.equal(codec.record_paused(), false)
  assert.equal(codec.record_elapsed(9200), 2200)
  assert.equal(codec.record_frame(100, 200), 1)
  assert.equal(codec.record_stop(10000), true)
  assert.equal(codec.record_phase(), 3)
  assert.equal(codec.record_stopped(), true)
  assert.equal(codec.record_recording(), false)
  assert.equal(codec.record_elapsed(99999), 3000, 'stopped duration excludes paused spans')
  assert.equal(codec.record_frame_count(), 1)
  assert.equal(codec.record_frame(100, 200), 1, 'stopped session ignores frames')
  assert.equal(codec.record_pause(12000), false)
  assert.equal(codec.record_stop(12000), false)
  assert.equal(codec.record_start(20000), true)
  assert.equal(codec.record_phase(), 1)
  assert.equal(codec.record_frame_count(), 0)
  assert.equal(codec.record_thumbnail_count(), 0)
  assert.equal(codec.record_elapsed(20000), 0)

  // Stopping while paused ends at the pause instant, not the stop time.
  codec.record_reset()
  codec.record_start(100)
  codec.record_pause(400)
  assert.equal(codec.record_elapsed(999), 300)
  assert.equal(codec.record_stop(900), true)
  assert.equal(codec.record_elapsed(9999), 300)
})

test('thumbnail sizing and recording filenames match web/capture.ts helpers', () => {
  for (const [w, h] of [[100, 200], [320, 240], [1000, 500], [96, 72], [1, 1]]) {
    const scale = Math.min(1, 240 / w)
    const expected = [Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale))]
    assert.deepEqual(packedPair(codec.thumbnail_size(w, h)), expected, `thumbnail ${w}x${h}`)
  }
  assert.equal(codec.thumbnail_size(0, 10), 0)
  for (const mime of ['video/webm;codecs=vp8', 'video/MP4;codecs=avc1', 'video/webm', '', 'application/octet-stream']) {
    assert.equal(codec.recording_file_extension(mime), capture.recordingFileExtension(mime))
  }
  for (const [name, mime] of [
    ['clip', 'video/webm;codecs=vp8'],
    ['clip.webm', 'video/webm'],
    ['clip', 'video/mp4'],
    ['clip.MP4', 'video/mp4'],
    ['capture', ''],
  ]) {
    assert.equal(codec.recording_file_name(name, mime), capture.recordingFileName(name, mime))
  }
})

test('PNG contact-strip geometry matches web/capture.ts computePngStripLayout', () => {
  const cases = [
    [100, 200, 5, { columns: 3, gap: 4, padding: 2 }],
    [100, 200, 0, {}],
    [64, 48, 12, { columns: 4, gap: 2, padding: 0 }],
    [33, 17, 7, { columns: 0, gap: 0, padding: 0 }],
    [1, 1, 1, { columns: 1, gap: 0, padding: 0 }],
    [80, 60, 5, { columns: 2, gap: 2, padding: 0 }],
  ]
  for (const [fw, fh, count, options] of cases) {
    const expected = capture.computePngStripLayout(fw, fh, count, options)
    let stored
    if (options.columns === undefined) {
      stored = codec.strip_layout_defaults(fw, fh, count, 0)
    } else {
      stored = codec.strip_layout(fw, fh, count, options.columns, options.gap ?? 4, options.padding ?? 0)
    }
    assert.equal(stored, Math.min(count, 192))
    assert.equal(codec.strip_frame_count(), stored)
    assert.equal(codec.strip_field(0), expected.width)
    assert.equal(codec.strip_field(1), expected.height)
    assert.equal(codec.strip_field(2), expected.columns)
    assert.equal(codec.strip_field(3), expected.rows)
    assert.equal(codec.strip_field(4), expected.frameWidth)
    assert.equal(codec.strip_field(5), expected.frameHeight)
    assert.equal(codec.strip_field(6), expected.gap)
    assert.equal(codec.strip_field(7), expected.padding)
    assert.equal(codec.strip_field(8), stored)
    for (let i = 0; i < stored; i++) {
      const frame = expected.frames[i]
      assert.equal(codec.strip_frame_field(i, 0), frame.index)
      assert.equal(codec.strip_frame_field(i, 1), frame.x)
      assert.equal(codec.strip_frame_field(i, 2), frame.y)
      assert.equal(codec.strip_frame_field(i, 3), frame.width)
      assert.equal(codec.strip_frame_field(i, 4), frame.height)
    }
    assert.equal(codec.strip_frame_field(stored, 0), 0, 'out-of-range frame is zero')
  }
})

test('RGBA blitting composes frames into contact-strip cells and encodes a valid PNG', () => {
  const source = Number(codec.offset_source())
  const dest = Number(codec.offset_dest())
  codec.strip_layout(4, 4, 2, 2, 1, 1)
  assert.equal(codec.strip_field(0), 11)
  assert.equal(codec.strip_field(1), 6)
  assert.equal(codec.strip_fill(11, 12, 16, 255), true)
  assert.equal(codec.fill_rgba(source, 4, 4, 255, 0, 0, 255), true)
  assert.equal(codec.strip_blit_frame(0, 4, 4), true)
  assert.equal(codec.fill_rgba(source, 4, 4, 0, 0, 255, 255), true)
  assert.equal(codec.strip_blit_frame(1, 4, 4), true)
  assert.equal(codec.strip_blit_frame(2, 4, 4), false)

  const pixel = (x, y) => [...codec.bytes.subarray(dest + (y * 11 + x) * 4, dest + (y * 11 + x) * 4 + 4)]
  assert.deepEqual(pixel(0, 0), [11, 12, 16, 255], 'padding background')
  assert.deepEqual(pixel(1, 1), [255, 0, 0, 255], 'first frame cell')
  assert.deepEqual(pixel(4, 4), [255, 0, 0, 255], 'first frame bottom right')
  assert.deepEqual(pixel(5, 1), [11, 12, 16, 255], 'gap between columns')
  assert.deepEqual(pixel(6, 1), [0, 0, 255, 255], 'second frame cell')
  assert.deepEqual(pixel(0, 5), [11, 12, 16, 255], 'bottom padding')

  const len = codec.strip_encode_png()
  const png = parsePng(workspacePng(len))
  assert.equal(png.width, 11)
  assert.equal(png.height, 6)
  const encodedPixel = (x, y) => [...png.rgba.subarray((y * 11 + x) * 4, (y * 11 + x) * 4 + 4)]
  assert.deepEqual(encodedPixel(1, 1), [255, 0, 0, 255])
  assert.deepEqual(encodedPixel(6, 1), [0, 0, 255, 255])
  assert.deepEqual(encodedPixel(0, 0), [11, 12, 16, 255])

  // Nearest-neighbour scaling and alpha compositing for generic RGBA blits.
  assert.equal(codec.fill_rgba(dest, 2, 2, 100, 0, 0, 255), true)
  assert.equal(codec.fill_rgba(source, 1, 1, 0, 0, 255, 128), true)
  assert.equal(codec.blit_rgba(source, 1, 1, dest, 2, 2, 0, 0, 2, 2), true)
  const scaled = i => [...codec.bytes.subarray(dest + i * 4, dest + i * 4 + 4)]
  assert.deepEqual(scaled(0), scaled(1))
  assert.deepEqual(scaled(0), scaled(2))
  assert.deepEqual(scaled(0), scaled(3))
  assert.ok(scaled(0)[2] > 100 && scaled(0)[0] < 100, 'blended blue over red')
})

test('all 5 procedural sample PNG presets match web/file-picker.ts bytes and decode cleanly', async () => {
  assert.equal(codec.sample_count(), 5)
  assert.deepEqual([...filePicker.SAMPLE_PHOTOS].map(s => s.id), ['sunset', 'receipt', 'qr', 'diagram', 'portrait'])
  const seen = new Set()
  for (const [index, spec] of filePicker.SAMPLE_PHOTOS.entries()) {
    assert.equal(codec.sample_index(spec.id), index)
    assert.equal(codec.sample_id(index), spec.id)
    assert.equal(codec.sample_label(index), spec.label)
    assert.equal(codec.sample_filename(index), spec.filename)
    assert.equal(codec.sample_mime(index), spec.mimeType)
    assert.equal(codec.sample_description(index), spec.description)
    assert.equal(codec.sample_index('missing'), 5)
    assert.equal(codec.sample_id(99), '')

    const len = codec.sample_png(index, 320, 240)
    assert.ok(len > 0)
    const bytes = workspacePng(len)
    const png = parsePng(bytes)
    assert.equal(png.width, 96)
    assert.equal(png.height, 72)
    const reference = await filePicker.generateSampleImage(spec.id)
    assert.deepEqual(bytes, Buffer.from(reference.bytes), `${spec.id} matches file-picker fallback PNG exactly`)
    seen.add(bytes.toString('base64'))

    const byId = codec.sample_base64_id(spec.id, 320, 240)
    assert.equal(byId, bytes.toString('base64'))
    assert.equal(codec.sample_png_id(spec.id, 320, 240), len)
    assert.equal(codec.sample_png_id('missing', 320, 240), 0)

    const smallReference = await filePicker.generateSampleImage(spec.id, 64, 48)
    const smallLen = codec.sample_png(index, 64, 48)
    const small = workspacePng(smallLen)
    assert.equal(parsePng(small).width, 64)
    assert.equal(parsePng(small).height, 48)
    assert.deepEqual(small, Buffer.from(smallReference.bytes), `${spec.id} 64x48 matches file-picker`)
  }
  assert.equal(seen.size, 5, 'each preset yields distinct PNG bytes')
  assert.equal(codec.sample_png(99, 96, 72), 0)
})

test('solid swatch PNG generation produces a valid uniform RGBA image', () => {
  const len = codec.solid_png(8, 6, 12, 34, 56, 200)
  assert.ok(len > 0)
  const png = parsePng(workspacePng(len))
  assert.equal(png.width, 8)
  assert.equal(png.height, 6)
  for (let i = 0; i < 8 * 6; i++) {
    assert.deepEqual([...png.rgba.subarray(i * 4, i * 4 + 4)], [12, 34, 56, 200])
  }
  assert.equal(codec.solid_png(0, 6, 1, 2, 3, 4), 0)
})
