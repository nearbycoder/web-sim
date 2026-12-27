// Property & differential fuzzing for the pure Blood Wasm crypto and ZIP
// modules. Every randomized input is produced by a seeded xorshift64 PRNG so
// the entire suite is deterministic and reproducible.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import test from 'node:test'
import {
  crc32,
  deflateRawSync,
  deflateSync,
  gunzipSync,
  gzipSync,
  inflateRawSync,
  inflateSync,
} from 'node:zlib'
import makeCryptoCore from '../runtime/wasm/crypto-core.mjs'
import makeZipDeflate from '../runtime/wasm/zip-deflate.mjs'

// ---------------------------------------------------------------------------
// Deterministic xorshift64 PRNG
// ---------------------------------------------------------------------------

const MASK64 = 0xffffffffffffffffn

class XorShift64 {
  constructor(seed) {
    this.state = (BigInt(seed) & MASK64) || 0x9e3779b97f4a7c15n
  }

  nextU64() {
    let x = this.state
    x ^= (x << 13n) & MASK64
    x ^= x >> 7n
    x ^= (x << 17n) & MASK64
    this.state = x & MASK64
    return this.state
  }

  nextU32() {
    return Number(this.nextU64() & 0xffffffffn)
  }

  int(min, max) {
    assert.ok(max >= min)
    return min + (this.nextU32() % (max - min + 1))
  }

  pick(items) {
    return items[this.nextU32() % items.length]
  }

  bytes(length) {
    const out = Buffer.alloc(length)
    let offset = 0
    while (offset < length) {
      let value = this.nextU64()
      const take = Math.min(8, length - offset)
      for (let i = 0; i < take; i++) {
        out[offset + i] = Number(value & 0xffn)
        value >>= 8n
      }
      offset += take
    }
    return out
  }
}

function flipRandomBit(rng, buffer) {
  const out = Buffer.from(buffer)
  const index = rng.int(0, out.length - 1)
  out[index] ^= 1 << rng.int(0, 7)
  return out
}

// ---------------------------------------------------------------------------
// crypto-core workspace + differential helpers
// ---------------------------------------------------------------------------

const core = makeCryptoCore({})

const KEY_OFF = 0
const NONCE_OFF = 512
const AAD_OFF = 1024
const PT_OFF = 8192
const CT_OFF = 131072
const TAG_OFF = 524288
const OUT_OFF = 1048576
const TAG_LEN = 16

function stageCrypto(data, offset) {
  const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data)
  core.bytes.set(bytes, offset)
  return offset
}

function readCrypto(offset, length) {
  return Buffer.from(core.bytes.subarray(offset, offset + length))
}

function bloodDigest(alg, data) {
  stageCrypto(data, PT_OFF)
  const length = core[alg](PT_OFF, data.length, OUT_OFF)
  return readCrypto(OUT_OFF, length)
}

function bloodHmac(alg, key, data) {
  stageCrypto(key, KEY_OFF)
  stageCrypto(data, PT_OFF)
  const length = core[`hmac_${alg}`](
    KEY_OFF, key.length, PT_OFF, data.length, OUT_OFF,
  )
  return readCrypto(OUT_OFF, length)
}

const AEAD_MODES = [
  {
    id: 'aes128',
    keyLen: 16,
    nodeName: 'aes-128-gcm',
    encrypt: 'aes128_gcm_encrypt',
    decrypt: 'aes128_gcm_decrypt',
    verify: 'aes128_gcm_verify',
  },
  {
    id: 'aes256',
    keyLen: 32,
    nodeName: 'aes-256-gcm',
    encrypt: 'aes256_gcm_encrypt',
    decrypt: 'aes256_gcm_decrypt',
    verify: 'aes256_gcm_verify',
  },
  {
    id: 'chacha20poly1305',
    keyLen: 32,
    nodeName: 'chacha20-poly1305',
    encrypt: 'chacha20_poly1305_encrypt',
    decrypt: 'chacha20_poly1305_decrypt',
    verify: 'chacha20_poly1305_verify',
  },
]

function bloodAeadEncrypt(mode, key, nonce, aad, plaintext) {
  stageCrypto(key, KEY_OFF)
  stageCrypto(nonce, NONCE_OFF)
  stageCrypto(aad, AAD_OFF)
  stageCrypto(plaintext, PT_OFF)
  const written = core[mode.encrypt](
    KEY_OFF, key.length,
    NONCE_OFF, nonce.length,
    AAD_OFF, aad.length,
    PT_OFF, plaintext.length,
    CT_OFF,
  )
  return {
    written,
    ciphertext: readCrypto(CT_OFF, plaintext.length),
    tag: readCrypto(CT_OFF + plaintext.length, TAG_LEN),
  }
}

function bloodAeadDecrypt(mode, key, nonce, aad, ciphertext, tag) {
  stageCrypto(key, KEY_OFF)
  stageCrypto(nonce, NONCE_OFF)
  stageCrypto(aad, AAD_OFF)
  stageCrypto(ciphertext, CT_OFF)
  stageCrypto(tag, TAG_OFF)
  const written = core[mode.decrypt](
    KEY_OFF, key.length,
    NONCE_OFF, nonce.length,
    AAD_OFF, aad.length,
    CT_OFF, ciphertext.length,
    TAG_OFF, tag.length,
    OUT_OFF,
  )
  return {
    written,
    plaintext: written >= 0 ? readCrypto(OUT_OFF, written) : Buffer.alloc(0),
  }
}

function bloodAeadVerify(mode, key, nonce, aad, ciphertext, tag) {
  stageCrypto(key, KEY_OFF)
  stageCrypto(nonce, NONCE_OFF)
  stageCrypto(aad, AAD_OFF)
  stageCrypto(ciphertext, CT_OFF)
  stageCrypto(tag, TAG_OFF)
  return core[mode.verify](
    KEY_OFF, key.length,
    NONCE_OFF, nonce.length,
    AAD_OFF, aad.length,
    CT_OFF, ciphertext.length,
    TAG_OFF, tag.length,
  )
}

function nodeAead(mode, key, nonce, aad, plaintext) {
  const cipher = crypto.createCipheriv(mode.nodeName, key, nonce, {
    authTagLength: TAG_LEN,
  })
  if (aad.length > 0) cipher.setAAD(aad)
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
  return { ciphertext, tag: cipher.getAuthTag() }
}

function nodeHkdfExpand(prk, info, length) {
  const blocks = []
  let previous = Buffer.alloc(0)
  let produced = 0
  for (let counter = 1; produced < length; counter++) {
    previous = crypto.createHmac('sha256', prk)
      .update(previous)
      .update(info)
      .update(Buffer.from([counter]))
      .digest()
    blocks.push(previous)
    produced += previous.length
  }
  return Buffer.concat(blocks).subarray(0, length)
}

// Fuzz case counters checked by the final summary test.
let cryptoFuzzCases = 0
let zipChecksumCases = 0
let zipRawCases = 0
let zipZlibCases = 0
let zipGzipCases = 0
let zipRoundTripCases = 0
let zipResilienceCases = 0
let zipStreamResilienceCases = 0

// ---------------------------------------------------------------------------
// crypto-core randomized differential tests
// ---------------------------------------------------------------------------

const HASH_EDGE_LENGTHS = [0, 1, 55, 56, 63, 64, 65, 111, 112, 127, 128, 129, 4095, 4096]

test('fuzz: SHA-1/SHA-256/SHA-384/SHA-512 match node:crypto across lengths 0..4096', () => {
  const rng = new XorShift64(0x5dee5eedc0ffee11n)
  const algorithms = ['sha1', 'sha256', 'sha384', 'sha512']
  const digestLengths = { sha1: 20, sha256: 32, sha384: 48, sha512: 64 }
  let cases = 0

  for (const alg of algorithms) {
    // Explicit block-boundary sweep (all four algorithms, 0..4096).
    for (const length of HASH_EDGE_LENGTHS) {
      const data = rng.bytes(length)
      const actual = bloodDigest(alg, data)
      const expected = crypto.createHash(alg).update(data).digest()
      assert.equal(actual.length, digestLengths[alg], `${alg} output length ${length}`)
      assert.deepEqual(actual, expected, `${alg} boundary length ${length}`)
      cases++
    }
    // Randomized lengths across the whole 0..4096 range.
    for (let i = 0; i < 80; i++) {
      const length = rng.int(0, 4096)
      const data = rng.bytes(length)
      const actual = bloodDigest(alg, data)
      const expected = crypto.createHash(alg).update(data).digest()
      assert.deepEqual(actual, expected, `${alg} random length ${length} case ${i}`)
      cases++
    }
  }
  assert.ok(cases >= 300, `expected 300+ randomized hash cases, got ${cases}`)
  cryptoFuzzCases += cases
})

test('fuzz: HMAC-SHA256/HMAC-SHA384/HMAC-SHA512 match node:crypto', () => {
  const rng = new XorShift64(0x1234abcd9876fedcn)
  const keyEdges = [0, 1, 63, 64, 65, 127, 128, 129, 256]
  const dataEdges = [0, 1, 55, 63, 64, 65, 111, 127, 128, 129]
  let cases = 0

  for (const alg of ['sha256', 'sha384', 'sha512']) {
    for (let i = 0; i < 40; i++) {
      const keyLength = i < keyEdges.length ? keyEdges[i] : rng.int(0, 300)
      const dataLength = i < dataEdges.length ? dataEdges[i] : rng.int(0, 1500)
      const key = rng.bytes(keyLength)
      const data = rng.bytes(dataLength)
      const actual = bloodHmac(alg, key, data)
      const expected = crypto.createHmac(alg, key).update(data).digest()
      assert.equal(actual.length, expected.length, `${alg} length k=${keyLength} d=${dataLength}`)
      assert.deepEqual(actual, expected, `${alg} k=${keyLength} d=${dataLength} case ${i}`)
      cases++
    }
  }
  cryptoFuzzCases += cases
})

test('fuzz: HKDF-SHA256 extract/expand/combined match node:crypto', () => {
  const rng = new XorShift64(0x0badf00d13579bdfn)
  let cases = 0

  for (let i = 0; i < 40; i++) {
    const ikmLength = rng.int(1, 200)
    const saltLength = i === 0 ? 0 : rng.int(0, 200)
    const infoLength = i === 1 ? 0 : rng.int(0, 200)
    const outLength = rng.int(1, 255)
    const ikm = rng.bytes(ikmLength)
    const salt = rng.bytes(saltLength)
    const info = rng.bytes(infoLength)

    stageCrypto(ikm, KEY_OFF)
    stageCrypto(salt, NONCE_OFF)
    stageCrypto(info, AAD_OFF)

    const prkLength = core.hkdf_extract(KEY_OFF, ikm.length, NONCE_OFF, salt.length, OUT_OFF)
    assert.equal(prkLength, 32, `hkdf_extract case ${i}`)
    const prk = readCrypto(OUT_OFF, prkLength)
    const expectedPrk = crypto.createHmac('sha256', salt).update(ikm).digest()
    assert.deepEqual(prk, expectedPrk, `hkdf prk case ${i}`)

    stageCrypto(prk, KEY_OFF)
    stageCrypto(info, AAD_OFF)
    const expandLength = core.hkdf_expand(
      KEY_OFF, prk.length, AAD_OFF, info.length, outLength, OUT_OFF,
    )
    assert.equal(expandLength, outLength, `hkdf_expand case ${i}`)
    const expanded = readCrypto(OUT_OFF, expandLength)
    assert.deepEqual(expanded, nodeHkdfExpand(prk, info, outLength), `hkdf expand bytes case ${i}`)

    stageCrypto(ikm, KEY_OFF)
    stageCrypto(salt, NONCE_OFF)
    stageCrypto(info, AAD_OFF)
    const combinedLength = core.hkdf_sha256(
      KEY_OFF, ikm.length,
      NONCE_OFF, salt.length,
      AAD_OFF, info.length,
      outLength, OUT_OFF,
    )
    assert.equal(combinedLength, outLength, `hkdf_sha256 case ${i}`)
    const combined = readCrypto(OUT_OFF, combinedLength)
    const expected = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, outLength))
    assert.deepEqual(combined, expected, `hkdf combined case ${i}`)
    cases++
  }
  cryptoFuzzCases += cases
})

test('fuzz: PBKDF2-HMAC-SHA256 matches node:crypto', () => {
  const rng = new XorShift64(0x7777a5a5c3c3e1e1n)
  const pwEdges = [0, 1, 8, 55, 63, 64, 65, 80]
  const saltEdges = [0, 1, 7, 8, 15, 16, 63, 64, 65]
  const outEdges = [1, 16, 20, 31, 32, 33, 64, 65, 96]
  let cases = 0

  for (let i = 0; i < 30; i++) {
    const pwLength = i < pwEdges.length ? pwEdges[i] : rng.int(0, 100)
    const saltLength = i < saltEdges.length ? saltEdges[i] : rng.int(0, 100)
    const iterations = i % 10 === 0 ? rng.pick([64, 128, 256, 512]) : rng.int(1, 50)
    const outLength = i < outEdges.length ? outEdges[i] : rng.int(1, 128)
    const password = rng.bytes(pwLength)
    const salt = rng.bytes(saltLength)

    stageCrypto(password, KEY_OFF)
    stageCrypto(salt, NONCE_OFF)
    const exported = core.pbkdf2_sha256(
      KEY_OFF, password.length, NONCE_OFF, salt.length, iterations, outLength, OUT_OFF,
    )
    assert.equal(exported, outLength, `pbkdf2 length case ${i}`)
    const actual = readCrypto(OUT_OFF, exported)
    const expected = crypto.pbkdf2Sync(password, salt, iterations, outLength, 'sha256')
    assert.deepEqual(actual, expected, `pbkdf2 case ${i} pw=${pwLength} salt=${saltLength} c=${iterations}`)

    // The hmac alias must agree as well.
    const alias = core.pbkdf2_hmac_sha256(
      KEY_OFF, password.length, NONCE_OFF, salt.length, iterations, outLength, OUT_OFF,
    )
    assert.equal(alias, outLength)
    assert.deepEqual(readCrypto(OUT_OFF, alias), expected, `pbkdf2 alias case ${i}`)
    cases++
  }
  cryptoFuzzCases += cases
})

test('fuzz: AES-128-GCM, AES-256-GCM and ChaCha20-Poly1305 match node:crypto and reject tampering', () => {
  const rng = new XorShift64(0xfeedfacecafebeefn)
  const ptEdges = [
    0, 1, 15, 16, 17, 31, 32, 33, 63, 64, 65,
    127, 128, 129, 255, 256, 511, 512, 1024, 2048,
  ]
  const aadEdges = [0, 1, 7, 15, 16, 17, 63, 64, 127, 128, 129, 257]
  const sentinel = Buffer.alloc(64, 0xa5)
  let cases = 0

  for (const mode of AEAD_MODES) {
    for (let i = 0; i < 40; i++) {
      const key = rng.bytes(mode.keyLen)
      const nonceLength = mode.id === 'chacha20poly1305'
        ? 12
        : rng.pick([12, 12, 12, 12, 8, 16])
      const nonce = rng.bytes(nonceLength)
      const ptLength = i < ptEdges.length
        ? ptEdges[i]
        : (rng.int(0, 9) === 0 ? rng.int(512, 4096) : rng.int(0, 1024))
      const aadLength = i < aadEdges.length ? aadEdges[i] : rng.int(0, 300)
      const plaintext = rng.bytes(ptLength)
      const aad = rng.bytes(aadLength)

      const encrypted = bloodAeadEncrypt(mode, key, nonce, aad, plaintext)
      const expected = nodeAead(mode, key, nonce, aad, plaintext)
      assert.equal(encrypted.written, ptLength + TAG_LEN, `${mode.id} encrypt length case ${i}`)
      assert.deepEqual(encrypted.ciphertext, expected.ciphertext,
        `${mode.id} ciphertext case ${i} pt=${ptLength} aad=${aadLength}`)
      assert.deepEqual(encrypted.tag, expected.tag,
        `${mode.id} tag case ${i} pt=${ptLength} aad=${aadLength}`)

      const decrypted = bloodAeadDecrypt(
        mode, key, nonce, aad, encrypted.ciphertext, encrypted.tag,
      )
      assert.equal(decrypted.written, ptLength, `${mode.id} decrypt length case ${i}`)
      assert.deepEqual(decrypted.plaintext, plaintext, `${mode.id} decrypt bytes case ${i}`)
      assert.equal(
        bloodAeadVerify(mode, key, nonce, aad, encrypted.ciphertext, encrypted.tag),
        true,
        `${mode.id} verify case ${i}`,
      )

      // Tamper a random bit of the authentication tag.
      const badTag = flipRandomBit(rng, encrypted.tag)
      stageCrypto(sentinel, OUT_OFF)
      const tagRejected = bloodAeadDecrypt(
        mode, key, nonce, aad, encrypted.ciphertext, badTag,
      )
      assert.equal(tagRejected.written, -1, `${mode.id} tampered tag accepted case ${i}`)
      assert.deepEqual(readCrypto(OUT_OFF, sentinel.length), sentinel,
        `${mode.id} tampered tag touched output case ${i}`)
      assert.equal(
        bloodAeadVerify(mode, key, nonce, aad, encrypted.ciphertext, badTag),
        false,
        `${mode.id} tampered tag verified case ${i}`,
      )

      // Tamper a random bit of the ciphertext (or append a byte when empty).
      const badCiphertext = encrypted.ciphertext.length > 0
        ? flipRandomBit(rng, encrypted.ciphertext)
        : Buffer.from([0x80])
      assert.equal(
        bloodAeadDecrypt(mode, key, nonce, aad, badCiphertext, encrypted.tag).written,
        -1,
        `${mode.id} tampered ciphertext accepted case ${i}`,
      )
      assert.equal(
        bloodAeadVerify(mode, key, nonce, aad, badCiphertext, encrypted.tag),
        false,
        `${mode.id} tampered ciphertext verified case ${i}`,
      )

      // Tamper a random bit of the AAD (or make empty AAD non-empty).
      const badAad = aad.length > 0 ? flipRandomBit(rng, aad) : Buffer.from([0x01])
      assert.equal(
        bloodAeadDecrypt(mode, key, nonce, badAad, encrypted.ciphertext, encrypted.tag).written,
        -1,
        `${mode.id} tampered aad accepted case ${i}`,
      )
      assert.equal(
        bloodAeadVerify(mode, key, nonce, badAad, encrypted.ciphertext, encrypted.tag),
        false,
        `${mode.id} tampered aad verified case ${i}`,
      )

      // Wrong nonce / key must also be rejected.
      const badNonce = flipRandomBit(rng, nonce)
      assert.equal(
        bloodAeadDecrypt(mode, key, badNonce, aad, encrypted.ciphertext, encrypted.tag).written,
        -1,
        `${mode.id} wrong nonce accepted case ${i}`,
      )
      const badKey = flipRandomBit(rng, key)
      assert.equal(
        bloodAeadDecrypt(mode, badKey, nonce, aad, encrypted.ciphertext, encrypted.tag).written,
        -1,
        `${mode.id} wrong key accepted case ${i}`,
      )
      cases++
    }
  }
  cryptoFuzzCases += cases
})

// ---------------------------------------------------------------------------
// zip-deflate workspace + differential helpers
// ---------------------------------------------------------------------------

const api = makeZipDeflate({})
const U64_MAX = 0xffffffffffffffffn
const ZIP_INPUT = api.input_base()
const ZIP_INPUT_SIZE = api.input_size()
const ZIP_OUTPUT = api.output_base()
const ZIP_OUTPUT_SIZE = api.output_size()
const ZIP_SCRATCH = ZIP_INPUT + 24 * 1024 * 1024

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
  for (let i = 0; i < data.length; i++) {
    a += data[i]
    if (a >= 65521) a -= 65521
    b += a
    if (b >= 65521) b -= 65521
  }
  return ((b << 16) | a) >>> 0
}

function makeZipPattern(kind, length, rng) {
  if (kind === 'zeros') return Buffer.alloc(length)
  if (kind === 'random') return rng.bytes(length)
  if (kind === 'repeating') {
    const motifLength = rng.int(1, 16)
    const motif = rng.bytes(motifLength)
    const out = Buffer.alloc(length)
    for (let i = 0; i < length; i++) out[i] = motif[i % motifLength]
    return out
  }
  if (kind === 'ascii') {
    const words = ['blood', 'wasm', 'zip', 'deflate', 'fuzz', 'property', 'alpha', 'beta', 'gamma']
    const parts = []
    let total = 0
    while (total < length) {
      const chunk = `${rng.pick(words)} ${rng.pick(words)} ${rng.pick(words)}\n`
      parts.push(chunk)
      total += chunk.length
    }
    return Buffer.from(parts.join(''), 'latin1').subarray(0, length)
  }
  if (kind === 'binary') {
    const out = rng.bytes(length)
    for (let i = 0; i + 8 <= length; i += 16) {
      if (rng.int(0, 2) === 0) out.fill(0, i, i + 8)
      else if (rng.int(0, 2) === 0) out.fill(0xff, i, i + 8)
    }
    return out
  }
  throw new Error(`unknown pattern kind ${kind}`)
}

function checkRawInflate(nodeCompressed, expected, label) {
  writeWs(ZIP_INPUT, nodeCompressed)
  const written = api.inflate(ZIP_INPUT, nodeCompressed.length, ZIP_OUTPUT, ZIP_OUTPUT_SIZE)
  assert.notEqual(written, U64_MAX, `${label}: inflate failed err=${api.last_error()}`)
  assert.equal(api.last_error(), 0, `${label}: inflate last_error`)
  assert.equal(written, expected.length, `${label}: inflated length`)
  assert.deepEqual(readWs(ZIP_OUTPUT, written), expected, `${label}: inflated bytes`)
}

function checkZlibInflate(nodeCompressed, expected, label) {
  writeWs(ZIP_INPUT, nodeCompressed)
  const written = api.zlib_inflate(ZIP_INPUT, nodeCompressed.length, ZIP_OUTPUT, ZIP_OUTPUT_SIZE)
  assert.notEqual(written, U64_MAX, `${label}: zlib_inflate failed err=${api.last_error()}`)
  assert.equal(api.last_error(), 0, `${label}: zlib_inflate last_error`)
  assert.equal(written, expected.length, `${label}: zlib inflated length`)
  assert.deepEqual(readWs(ZIP_OUTPUT, written), expected, `${label}: zlib inflated bytes`)
}

function checkGzipInflate(nodeGzip, expected, label) {
  writeWs(ZIP_INPUT, nodeGzip)
  const written = api.gzip_inflate(ZIP_INPUT, nodeGzip.length, ZIP_OUTPUT, ZIP_OUTPUT_SIZE)
  assert.notEqual(written, U64_MAX, `${label}: gzip_inflate failed err=${api.last_error()}`)
  assert.equal(api.last_error(), 0, `${label}: gzip_inflate last_error`)
  assert.equal(written, expected.length, `${label}: gzip inflated length`)
  assert.deepEqual(readWs(ZIP_OUTPUT, written), expected, `${label}: gzip inflated bytes`)
}

// ---------------------------------------------------------------------------
// zip-deflate randomized differential tests
// ---------------------------------------------------------------------------

test('fuzz: CRC-32 (single-shot + incremental chunks) and Adler-32 match zlib/reference', () => {
  const rng = new XorShift64(0xcafed00d11223344n)
  const kinds = ['zeros', 'random', 'repeating', 'ascii', 'binary']
  const lengthEdges = [0, 1, 2, 63, 64, 65, 255, 256, 1023, 1024, 4096]
  let cases = 0

  for (let i = 0; i < 60; i++) {
    const length = i < lengthEdges.length ? lengthEdges[i] : rng.int(0, 4096)
    const kind = i < kinds.length ? kinds[i] : rng.pick(kinds)
    const data = makeZipPattern(kind, length, rng)

    writeWs(ZIP_INPUT, data)
    const expectedCrc = crc32(data) >>> 0
    const singleCrc = api.crc32(ZIP_INPUT, data.length)
    assert.equal(singleCrc, expectedCrc, `crc32 single case ${i} len=${length} kind=${kind}`)
    assert.equal(api.last_error(), 0)
    if (data.length > 0) {
      assert.equal(api.crc32_bytes(data), expectedCrc, `crc32_bytes case ${i}`)
    }

    // Incremental chunked updates with random positive chunk sizes.
    let running = 0
    let offset = 0
    while (offset < data.length) {
      const chunkLength = Math.min(data.length - offset, rng.int(1, 257))
      const chunk = data.subarray(offset, offset + chunkLength)
      writeWs(ZIP_INPUT, chunk)
      running = api.crc32_update(running, ZIP_INPUT, chunk.length)
      assert.equal(api.last_error(), 0, `crc32_update case ${i}`)
      offset += chunkLength
    }
    assert.equal(running, expectedCrc, `crc32 chunked case ${i} len=${length}`)

    const expectedAdler = adler32Ref(data)
    writeWs(ZIP_INPUT, data)
    const singleAdler = api.adler32(ZIP_INPUT, data.length)
    assert.equal(singleAdler, expectedAdler, `adler32 case ${i} len=${length}`)
    assert.equal(api.last_error(), 0)
    assert.equal(api.adler32_bytes(data), expectedAdler, `adler32_bytes case ${i}`)
    // Cross-check the reference against zlib's own Adler-32 trailer.
    const zlibStream = deflateSync(data)
    assert.equal(zlibStream.readUInt32BE(zlibStream.length - 4), expectedAdler,
      `adler32 zlib trailer case ${i}`)
    cases++
  }
  zipChecksumCases += cases
})

test('fuzz: raw deflate/inflate differential across levels 0,1,6,9 and patterns', () => {
  const rng = new XorShift64(0x5151a2a2b3b3c4c4n)
  const kinds = ['zeros', 'random', 'repeating', 'ascii', 'binary']
  const levels = [0, 1, 6, 9]
  const smallEdges = [0, 1, 2, 31, 63, 64, 65, 127, 128, 129, 255, 256, 512, 1024]
  let cases = 0

  for (let i = 0; i < 100; i++) {
    const kind = i < kinds.length ? kinds[i] : rng.pick(kinds)
    const level = levels[i % levels.length]
    let length
    if (i < smallEdges.length) length = smallEdges[i]
    else if (rng.int(0, 9) === 0) length = rng.pick([16384, 32768, 65536])
    else length = rng.int(0, 4096)
    const data = makeZipPattern(kind, length, rng)

    const nodeRaw = deflateRawSync(data, { level })
    checkRawInflate(nodeRaw, data, `raw node->blood case ${i} kind=${kind} level=${level} len=${length}`)

    // Blood stored-block deflate must be accepted by Node zlib and Blood inflate.
    writeWs(ZIP_INPUT, data)
    const compressedLength = api.deflate_stored(
      ZIP_INPUT, data.length, ZIP_OUTPUT, ZIP_OUTPUT_SIZE,
    )
    assert.notEqual(compressedLength, U64_MAX,
      `deflate_stored case ${i} err=${api.last_error()}`)
    assert.equal(api.last_error(), 0, `deflate_stored last_error case ${i}`)
    const bloodRaw = readWs(ZIP_OUTPUT, compressedLength)
    assert.deepEqual(inflateRawSync(bloodRaw), data, `raw node inflate blood case ${i}`)
    checkRawInflate(bloodRaw, data, `raw blood roundtrip case ${i}`)
    cases++
  }
  zipRawCases += cases
})

test('fuzz: zlib deflate/inflate differential across levels 0,1,6,9 and patterns', () => {
  const rng = new XorShift64(0x6a6ab7b7c8c8d9d9n)
  const kinds = ['zeros', 'random', 'repeating', 'ascii', 'binary']
  const levels = [0, 1, 6, 9]
  const lengthEdges = [0, 1, 15, 16, 17, 255, 256, 1024, 4096]
  let cases = 0

  for (let i = 0; i < 90; i++) {
    const kind = i < kinds.length ? kinds[i] : rng.pick(kinds)
    const level = levels[i % levels.length]
    let length
    if (i < lengthEdges.length) length = lengthEdges[i]
    else if (rng.int(0, 9) === 0) length = rng.pick([16384, 32768, 65536])
    else length = rng.int(0, 4096)
    const data = makeZipPattern(kind, length, rng)

    const nodeZlib = deflateSync(data, { level })
    checkZlibInflate(nodeZlib, data, `zlib node->blood case ${i} kind=${kind} level=${level}`)

    writeWs(ZIP_INPUT, data)
    const compressedLength = api.zlib_deflate_stored(
      ZIP_INPUT, data.length, ZIP_OUTPUT, ZIP_OUTPUT_SIZE,
    )
    assert.notEqual(compressedLength, U64_MAX,
      `zlib_deflate_stored case ${i} err=${api.last_error()}`)
    assert.equal(api.last_error(), 0)
    const bloodZlib = readWs(ZIP_OUTPUT, compressedLength)
    assert.deepEqual(inflateSync(bloodZlib), data, `zlib node inflate blood case ${i}`)
    checkZlibInflate(bloodZlib, data, `zlib blood roundtrip case ${i}`)
    cases++
  }
  zipZlibCases += cases
})

test('fuzz: gzip decompression differential across levels 0,1,6,9 and patterns', () => {
  const rng = new XorShift64(0x9f9fe0e0f1f10202n)
  const kinds = ['zeros', 'random', 'repeating', 'ascii', 'binary']
  const levels = [0, 1, 6, 9]
  const lengthEdges = [0, 1, 31, 63, 64, 65, 511, 512, 4096]
  let cases = 0

  for (let i = 0; i < 70; i++) {
    const kind = i < kinds.length ? kinds[i] : rng.pick(kinds)
    const level = levels[i % levels.length]
    let length
    if (i < lengthEdges.length) length = lengthEdges[i]
    else if (rng.int(0, 9) === 0) length = rng.pick([16384, 32768, 65536])
    else length = rng.int(0, 4096)
    const data = makeZipPattern(kind, length, rng)

    const nodeGzip = gzipSync(data, { level })
    checkGzipInflate(nodeGzip, data, `gzip case ${i} kind=${kind} level=${level} len=${length}`)

    // Random deflate strategy / mtime variations should also inflate.
    if (i % 7 === 0) {
      const variant = gzipSync(data, { level, mtime: rng.int(0, 0x7fffffff) })
      assert.deepEqual(gunzipSync(variant), data)
      checkGzipInflate(variant, data, `gzip variant case ${i}`)
    }
    cases++
  }
  zipGzipCases += cases
})

// ---------------------------------------------------------------------------
// ZIP builder / reader randomized round-trips
// ---------------------------------------------------------------------------

function stageZipEntries(specs) {
  let cursor = ZIP_INPUT
  const placed = []
  for (const spec of specs) {
    const nameBuf = Buffer.from(spec.name, 'utf8')
    const nameOffset = cursor
    cursor = writeWs(cursor, nameBuf) + 16
    const dataOffset = cursor
    cursor = writeWs(cursor, spec.data) + 16
    assert.ok(cursor < ZIP_SCRATCH, 'ZIP staging overflowed input workspace')
    placed.push({ name: spec.name, nameBuf, data: spec.data, nameOffset, dataOffset })
  }
  return placed
}

function buildZip(placed) {
  assert.equal(api.zip_builder_reset(ZIP_OUTPUT, ZIP_OUTPUT_SIZE), 0,
    `zip_builder_reset err=${api.last_error()}`)
  assert.equal(api.last_error(), 0)
  for (let i = 0; i < placed.length; i++) {
    const entry = placed[i]
    const index = api.zip_builder_add(
      entry.nameOffset, entry.nameBuf.length, entry.dataOffset, entry.data.length,
    )
    assert.equal(index, i, `zip_builder_add ${entry.name} err=${api.last_error()}`)
    assert.equal(api.zip_builder_count(), i + 1)
    assert.equal(api.last_error(), 0)
  }
  const length = api.zip_builder_finish()
  assert.notEqual(length, U64_MAX, `zip_builder_finish err=${api.last_error()}`)
  assert.equal(api.last_error(), 0)
  assert.equal(api.zip_builder_length(), length)
  assert.equal(api.zip_builder_count(), placed.length)
  return { archive: readWs(ZIP_OUTPUT, length), length }
}

function verifyStoredArchiveIndependently(archive, placed) {
  let cursor = 0
  for (const entry of placed) {
    assert.equal(archive.readUInt32LE(cursor), 0x04034b50, 'local header signature')
    assert.equal(archive.readUInt16LE(cursor + 6) & 0x0800, 0x0800, 'UTF-8 flag')
    assert.equal(archive.readUInt16LE(cursor + 8), 0, 'stored method')
    const crc = archive.readUInt32LE(cursor + 14)
    const compressedSize = archive.readUInt32LE(cursor + 18)
    const uncompressedSize = archive.readUInt32LE(cursor + 22)
    const nameLength = archive.readUInt16LE(cursor + 26)
    const extraLength = archive.readUInt16LE(cursor + 28)
    assert.equal(crc, crc32(entry.data) >>> 0)
    assert.equal(compressedSize, entry.data.length)
    assert.equal(uncompressedSize, entry.data.length)
    assert.equal(nameLength, entry.nameBuf.length)
    assert.deepEqual(archive.subarray(cursor + 30, cursor + 30 + nameLength), entry.nameBuf)
    const dataStart = cursor + 30 + nameLength + extraLength
    assert.deepEqual(
      archive.subarray(dataStart, dataStart + compressedSize),
      entry.data,
      `stored local data ${entry.name}`,
    )
    cursor = dataStart + compressedSize
  }

  const eocd = archive.length - 22
  assert.equal(archive.readUInt32LE(eocd), 0x06054b50, 'EOCD signature')
  assert.equal(archive.readUInt16LE(eocd + 8), placed.length, 'EOCD disk entries')
  assert.equal(archive.readUInt16LE(eocd + 10), placed.length, 'EOCD total entries')
  const cdSize = archive.readUInt32LE(eocd + 12)
  const cdOffset = archive.readUInt32LE(eocd + 16)
  assert.equal(cdOffset, cursor, 'central directory offset')

  let cd = cdOffset
  for (const entry of placed) {
    assert.equal(cd - cdOffset < cdSize, true, 'central directory bounds')
    assert.equal(archive.readUInt32LE(cd), 0x02014b50, 'central directory signature')
    assert.equal(archive.readUInt16LE(cd + 10), 0, 'central method')
    assert.equal(archive.readUInt32LE(cd + 16), crc32(entry.data) >>> 0, 'central crc')
    assert.equal(archive.readUInt32LE(cd + 20), entry.data.length, 'central compressed size')
    assert.equal(archive.readUInt32LE(cd + 24), entry.data.length, 'central uncompressed size')
    const nameLength = archive.readUInt16LE(cd + 28)
    const extraLength = archive.readUInt16LE(cd + 30)
    const commentLength = archive.readUInt16LE(cd + 32)
    assert.equal(nameLength, entry.nameBuf.length)
    assert.deepEqual(archive.subarray(cd + 46, cd + 46 + nameLength), entry.nameBuf)
    cd += 46 + nameLength + extraLength + commentLength
  }
  assert.equal(cd, eocd, 'central directory ends at EOCD')
}

function makeZipSpecs(rng, archiveIndex) {
  const count = rng.int(1, 6)
  const used = new Set()
  const specs = []
  const kinds = ['zeros', 'random', 'repeating', 'ascii', 'binary']
  const prefixes = ['', 'dir/', 'nested/sub/', 'Payload/Demo.app/Assets/']
  const extensions = ['txt', 'bin', 'dat', 'json', 'xml']
  for (let i = 0; i < count; i++) {
    let name
    do {
      const unicode = rng.int(0, 9) === 0 ? '日本語-данные-' : ''
      name = `${rng.pick(prefixes)}${unicode}entry-${archiveIndex}-${i}.${rng.pick(extensions)}`
    } while (used.has(name))
    used.add(name)
    const data = rng.int(0, 5) === 0
      ? Buffer.alloc(0)
      : makeZipPattern(rng.pick(kinds), rng.int(1, 1500), rng)
    specs.push({ name, data })
  }
  return specs
}

test('fuzz: multi-entry ZIP build -> open -> list -> extract round-trips + independent structure check', () => {
  const rng = new XorShift64(0x2468ace013579bdfn)
  let cases = 0

  for (let archiveIndex = 0; archiveIndex < 30; archiveIndex++) {
    const specs = makeZipSpecs(rng, archiveIndex)
    const placed = stageZipEntries(specs)
    const { archive, length } = buildZip(placed)
    assert.equal(length, archive.length)

    verifyStoredArchiveIndependently(archive, placed)

    assert.equal(api.zip_open(ZIP_OUTPUT, length), placed.length,
      `zip_open archive ${archiveIndex} err=${api.last_error()}`)
    assert.equal(api.last_error(), 0)
    assert.equal(api.zip_entry_count(), placed.length)

    for (let i = 0; i < placed.length; i++) {
      const entry = placed[i]
      assert.equal(api.zip_entry_name_length(i), entry.nameBuf.length)
      assert.equal(api.zip_entry_method(i), 0)
      assert.equal(api.zip_entry_crc32(i), crc32(entry.data) >>> 0)
      assert.equal(api.zip_entry_compressed_size(i), entry.data.length)
      assert.equal(api.zip_entry_uncompressed_size(i), entry.data.length)
      const localOffset = api.zip_entry_local_offset(i)
      assert.ok(localOffset < length, `local offset ${archiveIndex}/${i}`)

      const nameWritten = api.zip_entry_name(i, ZIP_SCRATCH, 4096)
      assert.equal(nameWritten, entry.nameBuf.length)
      assert.deepEqual(readWs(ZIP_SCRATCH, nameWritten), entry.nameBuf,
        `entry name ${archiveIndex}/${i}`)

      const extracted = api.zip_extract(i, ZIP_INPUT, ZIP_INPUT_SIZE)
      assert.notEqual(extracted, U64_MAX,
        `zip_extract ${archiveIndex}/${i} err=${api.last_error()}`)
      assert.equal(api.last_error(), 0)
      assert.equal(extracted, entry.data.length)
      assert.deepEqual(readWs(ZIP_INPUT, extracted), entry.data,
        `extracted bytes ${archiveIndex}/${i}`)

      writeWs(ZIP_SCRATCH, entry.nameBuf)
      assert.equal(api.zip_find(ZIP_SCRATCH, entry.nameBuf.length), i,
        `zip_find ${archiveIndex}/${i}`)
      const byName = api.zip_extract_name(
        ZIP_SCRATCH, entry.nameBuf.length, ZIP_INPUT, ZIP_INPUT_SIZE,
      )
      assert.notEqual(byName, U64_MAX,
        `zip_extract_name ${archiveIndex}/${i} err=${api.last_error()}`)
      assert.equal(api.last_error(), 0)
      assert.equal(byName, entry.data.length)
      assert.deepEqual(readWs(ZIP_INPUT, byName), entry.data,
        `extract_name bytes ${archiveIndex}/${i}`)
    }
    cases++
  }
  zipRoundTripCases += cases
})

test('fuzz: corrupted/truncated ZIP headers and malformed streams never trap Wasm', () => {
  const rng = new XorShift64(0xdeadbeef0badc0den)
  const basePlaced = stageZipEntries([
    { name: 'dir/first.txt', data: makeZipPattern('ascii', 613, rng) },
    { name: 'second.bin', data: makeZipPattern('binary', 977, rng) },
    { name: 'empty.dat', data: Buffer.alloc(0) },
  ])
  const { archive: baseArchive } = buildZip(basePlaced)

  function exerciseArchive(bytes, label) {
    writeWs(ZIP_INPUT, bytes)
    let opened
    assert.doesNotThrow(() => {
      opened = api.zip_open(ZIP_INPUT, bytes.length)
    }, `${label}: zip_open trapped`)
    if (opened === U64_MAX) return
    assert.ok(typeof opened === 'number' && opened >= 0, label)
    assert.doesNotThrow(() => {
      const count = api.zip_entry_count()
      const limit = Math.min(count, 8)
      for (let i = 0; i < limit; i++) {
        const nameLength = api.zip_entry_name_length(i)
        if (nameLength <= 4096) api.zip_entry_name(i, ZIP_SCRATCH, 4096)
        api.zip_entry_method(i)
        api.zip_entry_flags(i)
        api.zip_entry_crc32(i)
        api.zip_entry_compressed_size(i)
        api.zip_entry_uncompressed_size(i)
        api.zip_entry_local_offset(i)
        // Bounded output capacity keeps random corrupt entries cheap.
        api.zip_extract(i, ZIP_OUTPUT, 1 << 20)
        api.zip_extract_name(i, ZIP_SCRATCH, 4096, ZIP_OUTPUT, 1 << 20)
      }
    }, `${label}: ZIP metadata/extract trapped`)
  }

  // Truncations including exact boundary positions.
  const truncationCuts = new Set([
    0, 1, 2, 3, 4, 21, 22, 23, 29, 30, 31,
    baseArchive.length - 1, baseArchive.length - 22, baseArchive.length - 23,
  ])
  for (let i = 0; i < 16; i++) truncationCuts.add(rng.int(0, baseArchive.length))
  for (const cut of truncationCuts) {
    exerciseArchive(Buffer.from(baseArchive.subarray(0, cut)), `truncation ${cut}`)
    zipResilienceCases++
  }

  // Random single/multi-byte corruptions across local header, data, CD, EOCD.
  for (let i = 0; i < 20; i++) {
    const mutated = Buffer.from(baseArchive)
    const flips = rng.int(1, 3)
    for (let j = 0; j < flips; j++) {
      const position = rng.int(0, mutated.length - 1)
      mutated[position] ^= 1 << rng.int(0, 7)
    }
    exerciseArchive(mutated, `bitflip ${i}`)
    zipResilienceCases++
  }

  // Structured hostile header mutations.
  const structured = [
    () => {
      const m = Buffer.from(baseArchive)
      m[0] ^= 0xff
      return m
    },
    () => {
      const m = Buffer.from(baseArchive)
      m.writeUInt32LE(0xffffffff, m.length - 22 + 16) // huge CD offset
      return m
    },
    () => {
      const m = Buffer.from(baseArchive)
      m.writeUInt16LE(0xffff, m.length - 22 + 10) // huge entry count
      return m
    },
    () => {
      const m = Buffer.from(baseArchive)
      m.writeUInt32LE(0xffffffff, m.length - 22 + 12) // huge CD size
      return m
    },
    () => {
      const m = Buffer.from(baseArchive)
      m.writeUInt16LE(0xffff, 26) // huge local name length
      return m
    },
    () => {
      const m = Buffer.from(baseArchive)
      const eocd = m.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
      m[eocd + 20] = 0xff // comment length far beyond end
      return m
    },
    () => Buffer.from('PK\x05\x06' + '\x00'.repeat(18), 'latin1'),
  ]
  for (let i = 0; i < structured.length; i++) {
    exerciseArchive(structured[i](), `structured ${i}`)
    zipResilienceCases++
  }

  // Pure random garbage, including fake EOCD signatures at the tail.
  for (let i = 0; i < 20; i++) {
    const length = rng.int(0, 512)
    let garbage
    if (i % 5 === 0) {
      const fakeEocd = Buffer.alloc(22)
      fakeEocd.writeUInt32LE(0x06054b50, 0)
      fakeEocd.writeUInt16LE(rng.int(0, 4), 8)
      fakeEocd.writeUInt16LE(rng.int(0, 4), 10)
      fakeEocd.writeUInt32LE(rng.int(0, 100), 12)
      fakeEocd.writeUInt32LE(rng.int(0, 100), 16)
      garbage = Buffer.concat([rng.bytes(length % 64), fakeEocd])
    } else {
      garbage = rng.bytes(length)
    }
    exerciseArchive(garbage, `garbage ${i}`)
    zipResilienceCases++
  }

  // Random/truncated/corrupted deflate streams also never trap.
  const validRaw = deflateRawSync(makeZipPattern('ascii', 300, rng))
  const validZlib = deflateSync(makeZipPattern('binary', 400, rng))
  const validGzip = gzipSync(makeZipPattern('repeating', 500, rng))
  const streams = [
    ...Array.from({ length: 10 }, () => rng.bytes(rng.int(0, 96))),
    validRaw.subarray(0, rng.int(0, validRaw.length - 1)),
    validZlib.subarray(0, rng.int(0, validZlib.length - 1)),
    validGzip.subarray(0, rng.int(0, validGzip.length - 1)),
    flipRandomBit(rng, validGzip),
  ]
  for (let i = 0; i < streams.length; i++) {
    const stream = streams[i]
    writeWs(ZIP_INPUT, stream)
    assert.doesNotThrow(() => {
      api.inflate(ZIP_INPUT, stream.length, ZIP_OUTPUT, 1 << 20)
    }, `raw stream fuzz ${i} trapped`)
    writeWs(ZIP_INPUT, stream)
    assert.doesNotThrow(() => {
      api.zlib_inflate(ZIP_INPUT, stream.length, ZIP_OUTPUT, 1 << 20)
    }, `zlib stream fuzz ${i} trapped`)
    writeWs(ZIP_INPUT, stream)
    assert.doesNotThrow(() => {
      api.gzip_inflate(ZIP_INPUT, stream.length, ZIP_OUTPUT, 1 << 20)
    }, `gzip stream fuzz ${i} trapped`)
    zipStreamResilienceCases++
  }
})

test('fuzz: aggregate coverage budgets are satisfied', () => {
  const zipDifferentialCases =
    zipChecksumCases + zipRawCases + zipZlibCases + zipGzipCases
  assert.ok(cryptoFuzzCases >= 300,
    `expected 300+ randomized crypto cases, got ${cryptoFuzzCases}`)
  assert.ok(zipDifferentialCases >= 250,
    `expected 250+ randomized zip-deflate cases, got ${zipDifferentialCases}`)
  assert.ok(zipRoundTripCases >= 20,
    `expected 20+ ZIP round-trip archives, got ${zipRoundTripCases}`)
  assert.ok(zipResilienceCases >= 40,
    `expected 40+ ZIP corruption/truncation cases, got ${zipResilienceCases}`)
  assert.ok(zipStreamResilienceCases >= 10)
  console.log(
    `[w9-fuzz-summary] cryptoCases=${cryptoFuzzCases} ` +
    `zipDifferential=${zipDifferentialCases} ` +
    `(checksum=${zipChecksumCases},raw=${zipRawCases},zlib=${zipZlibCases},gzip=${zipGzipCases}) ` +
    `zipArchives=${zipRoundTripCases} ` +
    `zipResilience=${zipResilienceCases} streamResilience=${zipStreamResilienceCases} ` +
    `total=${cryptoFuzzCases + zipDifferentialCases + zipRoundTripCases + zipResilienceCases + zipStreamResilienceCases}`,
  )
})
