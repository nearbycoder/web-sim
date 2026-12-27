import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeCryptoCore from '../runtime/wasm/crypto-core.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pkgDir = resolve(root, 'blood/crypto-core')
const abi = JSON.parse(readFileSync(resolve(pkgDir, 'abi.json'), 'utf8'))
const core = makeCryptoCore({})

// Workspace offsets used by the tests (the package reserves 4 MiB).
const KEY_OFF = 0
const NONCE_OFF = 512
const AAD_OFF = 1024
const PT_OFF = 8192
const CT_OFF = 131072
const TAG_OFF = 524288
const OUT_OFF = 1048576
const TAG_LEN = 16

const zeroTag = Buffer.alloc(TAG_LEN)
const sentinel = Buffer.alloc(32, 0xaa)

function stage(data, off) {
  const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data)
  core.bytes.set(bytes, off)
  return off
}

function read(off, len) {
  return Buffer.from(core.bytes.subarray(off, off + len))
}

function hex(data) {
  return Buffer.from(data).toString('hex')
}

function pattern(len, seed = 17) {
  const out = Buffer.alloc(len)
  for (let i = 0; i < len; i++) out[i] = (i * 131 + seed) & 0xff
  return out
}

function digest(alg, data) {
  stage(data, PT_OFF)
  const n = core[alg](PT_OFF, data.length, OUT_OFF)
  return read(OUT_OFF, n)
}

function hmac(alg, key, data) {
  stage(key, KEY_OFF)
  stage(data, PT_OFF)
  const n = core[`hmac_${alg}`](KEY_OFF, key.length, PT_OFF, data.length, OUT_OFF)
  return read(OUT_OFF, n)
}

function aesGcmEncrypt(bits, key, nonce, aad, pt) {
  stage(key, KEY_OFF)
  stage(nonce, NONCE_OFF)
  stage(aad, AAD_OFF)
  stage(pt, PT_OFF)
  const n = core[`aes${bits}_gcm_encrypt`](
    KEY_OFF, key.length, NONCE_OFF, nonce.length, AAD_OFF, aad.length,
    PT_OFF, pt.length, CT_OFF,
  )
  return {
    n,
    ct: read(CT_OFF, pt.length),
    tag: read(CT_OFF + pt.length, TAG_LEN),
  }
}

function aesGcmDecrypt(bits, key, nonce, aad, ct, tag) {
  stage(key, KEY_OFF)
  stage(nonce, NONCE_OFF)
  stage(aad, AAD_OFF)
  stage(ct, CT_OFF)
  stage(tag, TAG_OFF)
  const n = core[`aes${bits}_gcm_decrypt`](
    KEY_OFF, key.length, NONCE_OFF, nonce.length, AAD_OFF, aad.length,
    CT_OFF, ct.length, TAG_OFF, tag.length, OUT_OFF,
  )
  return { n, pt: n >= 0 ? read(OUT_OFF, n) : Buffer.alloc(0) }
}

function aesGcmVerify(bits, key, nonce, aad, ct, tag, tagLen = tag.length) {
  stage(key, KEY_OFF)
  stage(nonce, NONCE_OFF)
  stage(aad, AAD_OFF)
  stage(ct, CT_OFF)
  stage(tag, TAG_OFF)
  return core[`aes${bits}_gcm_verify`](
    KEY_OFF, key.length, NONCE_OFF, nonce.length, AAD_OFF, aad.length,
    CT_OFF, ct.length, TAG_OFF, tagLen,
  )
}

function nodeAesGcm(bits, key, nonce, aad, pt) {
  const cipher = crypto.createCipheriv(`aes-${bits}-gcm`, key, nonce, { authTagLength: TAG_LEN })
  if (aad.length) cipher.setAAD(aad)
  const ct = Buffer.concat([cipher.update(pt), cipher.final()])
  return { ct, tag: cipher.getAuthTag() }
}

function chachaEncrypt(key, nonce, aad, pt) {
  stage(key, KEY_OFF)
  stage(nonce, NONCE_OFF)
  stage(aad, AAD_OFF)
  stage(pt, PT_OFF)
  const n = core.chacha20_poly1305_encrypt(
    KEY_OFF, key.length, NONCE_OFF, nonce.length, AAD_OFF, aad.length,
    PT_OFF, pt.length, CT_OFF,
  )
  return {
    n,
    ct: read(CT_OFF, pt.length),
    tag: read(CT_OFF + pt.length, TAG_LEN),
  }
}

function chachaDecrypt(key, nonce, aad, ct, tag) {
  stage(key, KEY_OFF)
  stage(nonce, NONCE_OFF)
  stage(aad, AAD_OFF)
  stage(ct, CT_OFF)
  stage(tag, TAG_OFF)
  const n = core.chacha20_poly1305_decrypt(
    KEY_OFF, key.length, NONCE_OFF, nonce.length, AAD_OFF, aad.length,
    CT_OFF, ct.length, TAG_OFF, tag.length, OUT_OFF,
  )
  return { n, pt: n >= 0 ? read(OUT_OFF, n) : Buffer.alloc(0) }
}

function chachaVerify(key, nonce, aad, ct, tag, tagLen = tag.length) {
  stage(key, KEY_OFF)
  stage(nonce, NONCE_OFF)
  stage(aad, AAD_OFF)
  stage(ct, CT_OFF)
  stage(tag, TAG_OFF)
  return core.chacha20_poly1305_verify(
    KEY_OFF, key.length, NONCE_OFF, nonce.length, AAD_OFF, aad.length,
    CT_OFF, ct.length, TAG_OFF, tagLen,
  )
}

function nodeChacha(key, nonce, aad, pt) {
  const cipher = crypto.createCipheriv('chacha20-poly1305', key, nonce, { authTagLength: TAG_LEN })
  if (aad.length) cipher.setAAD(aad)
  const ct = Buffer.concat([cipher.update(pt), cipher.final()])
  return { ct, tag: cipher.getAuthTag() }
}

test('crypto-core is a zero-import, zero-unsafe pure Blood Wasm package', () => {
  assert.equal(abi.name, 'crypto-core')
  assert.equal(abi.ws.kind, 'bytes')
  assert.ok(abi.ws.count >= 1048576)
  assert.deepEqual(abi.imports, [])
  const sourceFiles = readdirSync(resolve(pkgDir, 'src')).filter(f => f.endsWith('.blood'))
  assert.ok(sourceFiles.length > 1)
  for (const file of sourceFiles) {
    const source = readFileSync(resolve(pkgDir, 'src', file), 'utf8')
    assert.doesNotMatch(source, /std\.Unsafe|@unsafe|\bextern\b/, file)
    assert.doesNotMatch(source, /\blet\s+mut\b|\bstatic\b/, file)
  }
  const generated = readFileSync(resolve(root, 'runtime/wasm/crypto-core.mjs'), 'utf8')
  assert.match(generated, /"imports":\[\]/)
  assert.equal(core.blood, true)
  for (const spec of abi.exports) {
    assert.equal(typeof core[spec.name], 'function', `export ${spec.name}`)
    if (spec.name !== 'ct_eq') assert.equal(spec.ws, true, `export ${spec.name} uses workspace`)
  }
})

test('SHA-1, SHA-256, SHA-384 and SHA-512 match RFC vectors and node:crypto', () => {
  const vectors = {
    sha1: {
      '': 'da39a3ee5e6b4b0d3255bfef95601890afd80709',
      'abc': 'a9993e364706816aba3e25717850c26c9cd0d89d',
    },
    sha256: {
      '': 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      'abc': 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    },
    sha384: {
      '': '38b060a751ac96384cd9327eb1b1e36a21fdb71114be07434c0cc7bf63f6e1da274edebfe76f65fbd51ad2f14898b95b',
      'abc': 'cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed8086072ba1e7cc2358baeca134c825a7',
    },
    sha512: {
      '': 'cf83e1357eefb8bdf1542850d66d8007d620e4050b5715dc83f4a921d36ce9ce47d0d13c5d85f2b0ff8318d2877eec2f63b931bd47417a81a538327af927da3e',
      'abc': 'ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f',
    },
  }
  const expectedLen = { sha1: 20, sha256: 32, sha384: 48, sha512: 64 }
  for (const [alg, cases] of Object.entries(vectors)) {
    for (const [input, expected] of Object.entries(cases)) {
      const out = digest(alg, Buffer.from(input))
      assert.equal(out.length, expectedLen[alg])
      assert.equal(hex(out), expected, `${alg}(${JSON.stringify(input)})`)
    }
  }
  const lengths = [0, 1, 2, 3, 54, 55, 56, 57, 63, 64, 65, 110, 111, 112, 113, 127, 128, 129, 255, 256, 1000, 4097]
  for (const alg of Object.keys(expectedLen)) {
    for (const len of lengths) {
      const data = pattern(len, len)
      const out = digest(alg, data)
      const expected = crypto.createHash(alg).update(data).digest()
      assert.equal(out.length, expectedLen[alg])
      assert.equal(hex(out), hex(expected), `${alg} length ${len}`)
    }
  }
})

test('HMAC-SHA256, HMAC-SHA384 and HMAC-SHA512 match RFC 4231 and node:crypto', () => {
  // RFC 4231 test case 2 (key "Jefe", data "what do ya want for nothing?").
  const key = Buffer.from('Jefe')
  const data = Buffer.from('what do ya want for nothing?')
  assert.equal(
    hex(hmac('sha256', key, data)),
    '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
  )
  assert.equal(
    hex(hmac('sha512', key, data)),
    '164b7a7bfcf819e2e395fbe73b56e0a387bd64222e831fd610270cd7ea2505549758bf75c05a994a6d034f65f8f0e6fdcaeab1a34d4a6b4b636e070a38bce737',
  )
  const cases = [
    { key: Buffer.alloc(0), data: Buffer.from('empty key') },
    { key: Buffer.from('key'), data: Buffer.from('The quick brown fox jumps over the lazy dog') },
    { key: pattern(64), data: pattern(200, 3) },
    { key: pattern(65), data: pattern(129, 7) },
    { key: pattern(128), data: pattern(1000, 11) },
    { key: pattern(200), data: Buffer.alloc(0) },
  ]
  for (const alg of ['sha256', 'sha384', 'sha512']) {
    for (const item of cases) {
      const out = hmac(alg, item.key, item.data)
      const expected = crypto.createHmac(alg, item.key).update(item.data).digest()
      assert.equal(out.length, expected.length)
      assert.equal(hex(out), hex(expected), `${alg} key=${item.key.length} data=${item.data.length}`)
    }
  }
})

test('HKDF-SHA256 extract, expand and combined derive match RFC 5869 and node:crypto', () => {
  const ikm = Buffer.from('0b'.repeat(22), 'hex')
  const salt = Buffer.from('000102030405060708090a0b0c', 'hex')
  const info = Buffer.from('f0f1f2f3f4f5f6f7f8f9', 'hex')
  stage(ikm, KEY_OFF)
  stage(salt, NONCE_OFF)
  stage(info, AAD_OFF)
  let n = core.hkdf_extract(KEY_OFF, ikm.length, NONCE_OFF, salt.length, OUT_OFF)
  assert.equal(n, 32)
  const prk = read(OUT_OFF, n)
  assert.equal(hex(prk), '077709362c2e32df0ddc3f0dc47bba6390b6c73bb50f9c3122ec844ad7c2b3e5')

  stage(prk, KEY_OFF)
  n = core.hkdf_expand(KEY_OFF, prk.length, AAD_OFF, info.length, 42, OUT_OFF)
  assert.equal(n, 42)
  const okm = read(OUT_OFF, n)
  assert.equal(
    hex(okm),
    '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865',
  )

  stage(ikm, KEY_OFF)
  stage(salt, NONCE_OFF)
  stage(info, AAD_OFF)
  n = core.hkdf_sha256(KEY_OFF, ikm.length, NONCE_OFF, salt.length, AAD_OFF, info.length, 42, OUT_OFF)
  assert.equal(n, 42)
  assert.equal(hex(read(OUT_OFF, n)), hex(okm))

  // RFC 5869 test case 3: empty salt and empty info.
  const ikm3 = Buffer.from('0b'.repeat(22), 'hex')
  stage(ikm3, KEY_OFF)
  stage(Buffer.alloc(0), NONCE_OFF)
  stage(Buffer.alloc(0), AAD_OFF)
  n = core.hkdf_sha256(KEY_OFF, ikm3.length, NONCE_OFF, 0, AAD_OFF, 0, 42, OUT_OFF)
  assert.equal(n, 42)
  assert.equal(
    hex(read(OUT_OFF, n)),
    '8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d9d201395faa4b61a96c8',
  )

  // Random inputs compare against node:crypto's full HKDF (extract + expand indirectly).
  for (const [ikmLen, saltLen, infoLen, outLen] of [
    [32, 0, 0, 32], [16, 16, 10, 64], [200, 100, 256, 255], [1, 1, 1, 1], [44, 13, 7, 82],
  ]) {
    const rIkm = crypto.randomBytes(ikmLen)
    const rSalt = crypto.randomBytes(saltLen)
    const rInfo = crypto.randomBytes(infoLen)
    stage(rIkm, KEY_OFF)
    stage(rSalt, NONCE_OFF)
    stage(rInfo, AAD_OFF)
    const extractLen = core.hkdf_extract(KEY_OFF, rIkm.length, NONCE_OFF, rSalt.length, PT_OFF)
    assert.equal(extractLen, 32)
    const rPrk = read(PT_OFF, 32)
    const expectedPrk = crypto.createHmac('sha256', rSalt).update(rIkm).digest()
    assert.equal(hex(rPrk), hex(expectedPrk))
    const expandLen = core.hkdf_expand(PT_OFF, 32, AAD_OFF, rInfo.length, outLen, OUT_OFF)
    assert.equal(expandLen, outLen)
    const expected = Buffer.from(crypto.hkdfSync('sha256', rIkm, rSalt, rInfo, outLen))
    assert.equal(hex(read(OUT_OFF, outLen)), hex(expected))
    const combinedLen = core.hkdf_sha256(
      KEY_OFF, rIkm.length, NONCE_OFF, rSalt.length, AAD_OFF, rInfo.length, outLen, OUT_OFF,
    )
    assert.equal(combinedLen, outLen)
    assert.equal(hex(read(OUT_OFF, outLen)), hex(expected))
  }
  assert.equal(core.hkdf_expand(KEY_OFF, 32, AAD_OFF, 0, 0, OUT_OFF), 0)
  assert.equal(core.hkdf_expand(KEY_OFF, 32, AAD_OFF, 0, 8161, OUT_OFF), 0)
})

test('PBKDF2-HMAC-SHA256 matches RFC vectors and node:crypto', () => {
  const password = Buffer.from('password')
  const salt = Buffer.from('salt')
  stage(password, KEY_OFF)
  stage(salt, NONCE_OFF)
  const vectors = [
    [1, 32, '120fb6cffcf8b32c43e7225256c4f837a86548c92ccc35480805987cb70be17b'],
    [2, 32, 'ae4d0c95af6b46d32d0adff928f06dd02a303f8ef3c251dfd6e2d85a95474c43'],
    [4096, 32, 'c5e478d59288c841aa530db6845c4c8d962893a001ce4e11a4963873aa98134a'],
  ]
  for (const [iterations, length, expected] of vectors) {
    const n = core.pbkdf2_sha256(KEY_OFF, password.length, NONCE_OFF, salt.length, iterations, length, OUT_OFF)
    assert.equal(n, length)
    assert.equal(hex(read(OUT_OFF, n)), expected, `RFC vector c=${iterations}`)
  }
  for (const [pw, s, iterations, length] of [
    ['password', 'salt', 1000, 65],
    ['pässwörd', 'sältsäuce', 17, 16],
    ['', '', 1, 48],
    ['password', 'salt', 100, 33],
  ]) {
    const pwB = Buffer.from(pw, 'utf8')
    const sB = Buffer.from(s, 'utf8')
    stage(pwB, KEY_OFF)
    stage(sB, NONCE_OFF)
    const n = core.pbkdf2_hmac_sha256(KEY_OFF, pwB.length, NONCE_OFF, sB.length, iterations, length, OUT_OFF)
    assert.equal(n, length)
    const expected = crypto.pbkdf2Sync(pwB, sB, iterations, length, 'sha256')
    assert.equal(hex(read(OUT_OFF, n)), hex(expected), `pbkdf2 ${pw}/${s}/${iterations}/${length}`)
  }
  assert.equal(core.pbkdf2_sha256(KEY_OFF, password.length, NONCE_OFF, salt.length, 0, 16, OUT_OFF), 0)
  assert.equal(core.pbkdf2_sha256(KEY_OFF, password.length, NONCE_OFF, salt.length, 1, 0, OUT_OFF), 0)
  assert.equal(core.pbkdf2_sha256(KEY_OFF, password.length, NONCE_OFF, salt.length, 1, 1048577, OUT_OFF), 0)
})

test('constant-time comparison detects equal, differing and differently sized bytes', () => {
  const a = Buffer.from([0, 1, 2, 255, 128, 0, 7])
  const b = Buffer.from(a)
  const c = Buffer.from(a)
  c[3] ^= 1
  stage(a, KEY_OFF)
  stage(b, NONCE_OFF)
  stage(c, AAD_OFF)
  stage(Buffer.from([0, 1, 2]), PT_OFF)
  assert.equal(core.ct_eq(KEY_OFF, a.length, NONCE_OFF, b.length), true)
  assert.equal(core.ct_eq(KEY_OFF, a.length, AAD_OFF, c.length), false)
  assert.equal(core.ct_eq(KEY_OFF, a.length, NONCE_OFF, a.length - 1), false)
  assert.equal(core.ct_eq(KEY_OFF, a.length, PT_OFF, a.length), false)
  assert.equal(core.ct_eq(KEY_OFF, 0, NONCE_OFF, 0), true)
})

test('AES-128-GCM matches NIST vectors and node:crypto with tag verification', () => {
  // NIST GCM test case 1: all-zero key/IV, empty AAD and plaintext.
  {
    const key = Buffer.alloc(16)
    const nonce = Buffer.alloc(12)
    const out = aesGcmEncrypt(128, key, nonce, Buffer.alloc(0), Buffer.alloc(0))
    assert.equal(out.n, 16)
    assert.equal(hex(out.ct), '')
    assert.equal(hex(out.tag), '58e2fccefa7e3061367f1d57a4e7455a')
  }
  // NIST GCM test case 2: all-zero key/IV, one all-zero 16-byte plaintext block.
  {
    const key = Buffer.alloc(16)
    const nonce = Buffer.alloc(12)
    const pt = Buffer.alloc(16)
    const out = aesGcmEncrypt(128, key, nonce, Buffer.alloc(0), pt)
    assert.equal(out.n, 32)
    assert.equal(hex(out.ct), '0388dace60b6a392f328c2b971b2fe78')
    assert.equal(hex(out.tag), 'ab6e47d42cec13bdf53a67b21257bddf')
  }
  const key = Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex')
  const cases = [
    [Buffer.from('cafebabefacedbaddecaf888', 'hex'), Buffer.alloc(0), Buffer.from('Hello AES-GCM')],
    [Buffer.alloc(12, 0xaa), Buffer.from('aad data'), Buffer.alloc(0)],
    [crypto.randomBytes(12), Buffer.alloc(0), pattern(1, 2)],
    [crypto.randomBytes(12), pattern(1, 3), pattern(15, 4)],
    [crypto.randomBytes(12), pattern(15, 5), pattern(16, 6)],
    [crypto.randomBytes(12), pattern(16, 7), pattern(17, 8)],
    [crypto.randomBytes(12), pattern(17, 9), pattern(31, 10)],
    [crypto.randomBytes(12), pattern(33, 11), pattern(32, 12)],
    [crypto.randomBytes(12), pattern(129, 13), pattern(1000, 14)],
    [crypto.randomBytes(8), Buffer.from('general nonce 8'), pattern(65, 15)],
    [crypto.randomBytes(16), Buffer.from('general nonce 16'), pattern(200, 16)],
    [crypto.randomBytes(32), pattern(20, 17), pattern(100, 18)],
  ]
  for (const [nonce, aad, pt] of cases) {
    const out = aesGcmEncrypt(128, key, nonce, aad, pt)
    const expected = nodeAesGcm(128, key, nonce, aad, pt)
    assert.equal(out.n, pt.length + TAG_LEN)
    assert.equal(hex(out.ct), hex(expected.ct), `ct pt=${pt.length} aad=${aad.length}`)
    assert.equal(hex(out.tag), hex(expected.tag), `tag pt=${pt.length} aad=${aad.length}`)
    const opened = aesGcmDecrypt(128, key, nonce, aad, out.ct, out.tag)
    assert.equal(opened.n, pt.length)
    assert.equal(hex(opened.pt), hex(pt))
    assert.equal(aesGcmVerify(128, key, nonce, aad, out.ct, out.tag), true)
    // Tamper tag, ciphertext and AAD.
    const badTag = Buffer.from(out.tag)
    badTag[0] ^= 1
    core.bytes.set(sentinel, OUT_OFF)
    const rejected = aesGcmDecrypt(128, key, nonce, aad, out.ct, badTag)
    assert.equal(rejected.n, -1)
    assert.equal(hex(read(OUT_OFF, sentinel.length)), hex(sentinel))
    assert.equal(aesGcmVerify(128, key, nonce, aad, out.ct, badTag), false)
    if (pt.length) {
      const badCt = Buffer.from(out.ct)
      badCt[badCt.length - 1] ^= 1
      assert.equal(aesGcmDecrypt(128, key, nonce, aad, badCt, out.tag).n, -1)
    }
    if (aad.length) {
      const badAad = Buffer.from(aad)
      badAad[0] ^= 1
      assert.equal(aesGcmDecrypt(128, key, nonce, badAad, out.ct, out.tag).n, -1)
    }
    const badNonce = Buffer.from(nonce)
    badNonce[0] ^= 1
    assert.equal(aesGcmDecrypt(128, key, badNonce, aad, out.ct, out.tag).n, -1)
    const badKey = Buffer.from(key)
    badKey[0] ^= 1
    assert.equal(aesGcmDecrypt(128, badKey, nonce, aad, out.ct, out.tag).n, -1)
  }
  // Wrong key/tag lengths are rejected cleanly.
  assert.equal(aesGcmEncrypt(128, Buffer.alloc(15), Buffer.alloc(12), Buffer.alloc(0), Buffer.alloc(0)).n, 0)
  assert.equal(aesGcmDecrypt(128, key, Buffer.alloc(12), Buffer.alloc(0), Buffer.alloc(0), zeroTag).n, -1)
  assert.equal(aesGcmVerify(128, key, Buffer.alloc(12), Buffer.alloc(0), Buffer.alloc(0), Buffer.alloc(15, 9), 15), false)
})

test('AES-256-GCM matches NIST vectors and node:crypto with tag verification', () => {
  // NIST GCM test case 13: all-zero key/IV, empty AAD and plaintext.
  {
    const key = Buffer.alloc(32)
    const nonce = Buffer.alloc(12)
    const out = aesGcmEncrypt(256, key, nonce, Buffer.alloc(0), Buffer.alloc(0))
    assert.equal(out.n, 16)
    assert.equal(hex(out.tag), '530f8afbc74536b9a963b4f1c4cb738b')
  }
  const key = Buffer.from('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f', 'hex')
  const cases = [
    [Buffer.from('000000000000000000000000', 'hex'), Buffer.from('some associated data'.repeat(3)), Buffer.from('The quick brown fox jumps over the lazy dog')],
    [crypto.randomBytes(12), Buffer.alloc(0), Buffer.alloc(0)],
    [crypto.randomBytes(12), pattern(7, 31), pattern(64, 32)],
    [crypto.randomBytes(12), pattern(64, 33), pattern(65, 34)],
    [crypto.randomBytes(12), pattern(1000, 35), pattern(4096, 36)],
    [crypto.randomBytes(16), Buffer.from('nonce 16'), pattern(137, 37)],
  ]
  for (const [nonce, aad, pt] of cases) {
    const out = aesGcmEncrypt(256, key, nonce, aad, pt)
    const expected = nodeAesGcm(256, key, nonce, aad, pt)
    assert.equal(out.n, pt.length + TAG_LEN)
    assert.equal(hex(out.ct), hex(expected.ct))
    assert.equal(hex(out.tag), hex(expected.tag))
    const opened = aesGcmDecrypt(256, key, nonce, aad, out.ct, out.tag)
    assert.equal(opened.n, pt.length)
    assert.equal(hex(opened.pt), hex(pt))
    assert.equal(aesGcmVerify(256, key, nonce, aad, out.ct, out.tag), true)
    const badTag = Buffer.from(out.tag)
    badTag[badTag.length - 1] ^= 0x80
    assert.equal(aesGcmDecrypt(256, key, nonce, aad, out.ct, badTag).n, -1)
    assert.equal(aesGcmVerify(256, key, nonce, aad, out.ct, badTag), false)
    if (pt.length) {
      const badCt = Buffer.from(out.ct)
      badCt[0] ^= 1
      assert.equal(aesGcmDecrypt(256, key, nonce, aad, badCt, out.tag).n, -1)
    }
    if (aad.length) {
      const badAad = Buffer.from(aad)
      badAad[badAad.length - 1] ^= 1
      assert.equal(aesGcmDecrypt(256, key, nonce, badAad, out.ct, out.tag).n, -1)
    }
  }
  assert.equal(aesGcmEncrypt(256, Buffer.alloc(16), Buffer.alloc(12), Buffer.alloc(0), Buffer.alloc(0)).n, 0)
  assert.equal(aesGcmDecrypt(256, key, Buffer.alloc(12), Buffer.alloc(0), Buffer.alloc(0), zeroTag).n, -1)
})

test('ChaCha20-Poly1305 matches RFC 8439 and node:crypto with tag verification', () => {
  // RFC 8439 section 2.8.2 AEAD test vector (full ciphertext and tag).
  {
    const key = Buffer.from('808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f', 'hex')
    const nonce = Buffer.from('070000004041424344454647', 'hex')
    const aad = Buffer.from('50515253c0c1c2c3c4c5c6c7', 'hex')
    const pt = Buffer.from(
      "Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it.",
      'utf8',
    )
    const expectedCt = Buffer.from(
      'd31a8d34648e60db7b86afbc53ef7ec2a4aded51296e08fea9e2b5a736ee62d6' +
      '3dbea45e8ca9671282fafb69da92728b1a71de0a9e060b2905d6a5b67ecd3b36' +
      '92ddbd7f2d778b8c9803aee328091b58fab324e4fad675945585808b4831d7bc' +
      '3ff4def08e4b7a9de576d26586cec64b6116',
      'hex',
    )
    const out = chachaEncrypt(key, nonce, aad, pt)
    assert.equal(out.n, pt.length + TAG_LEN)
    assert.equal(hex(out.ct), hex(expectedCt))
    assert.equal(hex(out.tag), '1ae10b594f09e26a7e902ecbd0600691')
    const opened = chachaDecrypt(key, nonce, aad, out.ct, out.tag)
    assert.equal(opened.n, pt.length)
    assert.equal(hex(opened.pt), hex(pt))
    assert.equal(chachaVerify(key, nonce, aad, out.ct, out.tag), true)
    const badTag = Buffer.from(out.tag)
    badTag[15] ^= 1
    core.bytes.set(sentinel, OUT_OFF)
    assert.equal(chachaDecrypt(key, nonce, aad, out.ct, badTag).n, -1)
    assert.equal(hex(read(OUT_OFF, sentinel.length)), hex(sentinel))
    assert.equal(chachaVerify(key, nonce, aad, out.ct, badTag), false)
  }
  for (const [ptLen, aadLen] of [
    [0, 0], [1, 0], [15, 5], [63, 0], [64, 16], [65, 17], [127, 64], [128, 1], [300, 200], [4096, 300],
  ]) {
    const key = crypto.randomBytes(32)
    const nonce = crypto.randomBytes(12)
    const aad = pattern(aadLen, 41)
    const pt = pattern(ptLen, 42)
    const out = chachaEncrypt(key, nonce, aad, pt)
    const expected = nodeChacha(key, nonce, aad, pt)
    assert.equal(out.n, ptLen + TAG_LEN)
    assert.equal(hex(out.ct), hex(expected.ct), `chacha ct pt=${ptLen} aad=${aadLen}`)
    assert.equal(hex(out.tag), hex(expected.tag), `chacha tag pt=${ptLen} aad=${aadLen}`)
    const opened = chachaDecrypt(key, nonce, aad, out.ct, out.tag)
    assert.equal(opened.n, ptLen)
    assert.equal(hex(opened.pt), hex(pt))
    assert.equal(chachaVerify(key, nonce, aad, out.ct, out.tag), true)
    const badTag = Buffer.from(out.tag)
    badTag[0] ^= 1
    assert.equal(chachaDecrypt(key, nonce, aad, out.ct, badTag).n, -1)
    assert.equal(chachaVerify(key, nonce, aad, out.ct, badTag), false)
    if (ptLen) {
      const badCt = Buffer.from(out.ct)
      badCt[Math.floor(ptLen / 2)] ^= 1
      assert.equal(chachaDecrypt(key, nonce, aad, badCt, out.tag).n, -1)
    }
    if (aadLen) {
      const badAad = Buffer.from(aad)
      badAad[Math.floor(aadLen / 2)] ^= 1
      assert.equal(chachaDecrypt(key, nonce, badAad, out.ct, out.tag).n, -1)
    }
    const badNonce = Buffer.from(nonce)
    badNonce[11] ^= 1
    assert.equal(chachaDecrypt(key, badNonce, aad, out.ct, out.tag).n, -1)
    const badKey = Buffer.from(key)
    badKey[0] ^= 1
    assert.equal(chachaDecrypt(key, badKey, aad, out.ct, out.tag).n, -1)
  }
  // Invalid key, nonce and tag sizes are rejected rather than silently used.
  assert.equal(chachaEncrypt(Buffer.alloc(31), Buffer.alloc(12), Buffer.alloc(0), Buffer.alloc(0)).n, 0)
  assert.equal(chachaEncrypt(Buffer.alloc(32), Buffer.alloc(11), Buffer.alloc(0), Buffer.alloc(0)).n, 0)
  assert.equal(chachaVerify(Buffer.alloc(32), Buffer.alloc(12), Buffer.alloc(0), Buffer.alloc(0), zeroTag, 0), false)
  assert.equal(chachaDecrypt(Buffer.alloc(32), Buffer.alloc(12), Buffer.alloc(0), Buffer.alloc(0), Buffer.alloc(15)).n, -1)
})
