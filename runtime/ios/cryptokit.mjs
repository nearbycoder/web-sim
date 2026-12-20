import { sha256 as nobleSha256, sha384 as nobleSha384, sha512 as nobleSha512 } from '@noble/hashes/sha2.js'
import { sha1 as nobleSha1, md5 as nobleMd5 } from '@noble/hashes/legacy.js'
import { hmac as nobleHmac } from '@noble/hashes/hmac.js'
import { hkdf as nobleHkdf, extract as nobleHkdfExtract, expand as nobleHkdfExpand } from '@noble/hashes/hkdf.js'
import { invokeGuestBlock } from './services.mjs'

const encoder = new TextEncoder()
const MAX_CRYPTO_LEN = 16777216

// ============================================================================
// 1. Byte & Random Helpers (Browser + Node Worker Safe, Zero node:* Imports)
// ============================================================================

function toBytes(input) {
  if (input == null) return new Uint8Array(0)
  if (input instanceof Uint8Array) return input
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
  if (input instanceof ArrayBuffer) return new Uint8Array(input)
  if (typeof input === 'string') return encoder.encode(input)
  if (Array.isArray(input)) return Uint8Array.from(input)
  throw new TypeError('Expected Uint8Array, ArrayBufferView, ArrayBuffer, or string')
}

function concatBytes(...chunks) {
  let total = 0
  for (const c of chunks) total += c.length
  const out = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    out.set(c, offset)
    offset += c.length
  }
  return out
}

function randomBytes(length) {
  const out = new Uint8Array(length)
  if (length === 0) return out
  const cryptoObj = globalThis.crypto
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    cryptoObj.getRandomValues(out)
    return out
  }
  // Fallback deterministic-safe PRNG only if WebCrypto is absent
  for (let i = 0; i < length; i++) out[i] = (Math.random() * 256) | 0
  return out
}

export function constantTimeEqual(a, b) {
  const ab = toBytes(a)
  const bb = toBytes(b)
  if (ab.length !== bb.length) return false
  let diff = 0
  for (let i = 0; i < ab.length; i++) diff |= ab[i] ^ bb[i]
  return diff === 0
}

function bytesToHex(bytes) {
  let out = ''
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0')
  }
  return out
}

// ============================================================================
// 2. Hash Functions (SHA256 / SHA384 / SHA512 / Insecure.SHA1 / Insecure.MD5)
// ============================================================================

export function sha256(data) {
  return nobleSha256(toBytes(data))
}

export function sha384(data) {
  return nobleSha384(toBytes(data))
}

export function sha512(data) {
  return nobleSha512(toBytes(data))
}

export function sha1(data) {
  return nobleSha1(toBytes(data))
}

export function md5(data) {
  return nobleMd5(toBytes(data))
}

const HASH_REGISTRY = {
  sha256: { fn: nobleSha256, digestLen: 32, className: 'SHA256', digestClass: 'SHA256Digest' },
  sha384: { fn: nobleSha384, digestLen: 48, className: 'SHA384', digestClass: 'SHA384Digest' },
  sha512: { fn: nobleSha512, digestLen: 64, className: 'SHA512', digestClass: 'SHA512Digest' },
  sha1: { fn: nobleSha1, digestLen: 20, className: 'InsecureSHA1', digestClass: 'SHA1Digest' },
  md5: { fn: nobleMd5, digestLen: 16, className: 'InsecureMD5', digestClass: 'MD5Digest' },
}

function resolveHashSpec(alg = 'sha256') {
  if (typeof alg === 'string') {
    const k = alg.toLowerCase().replace(/[^a-z0-9]/g, '')
    if (k.includes('sha512')) return HASH_REGISTRY.sha512
    if (k.includes('sha384')) return HASH_REGISTRY.sha384
    if (k.includes('sha256')) return HASH_REGISTRY.sha256
    if (k.includes('sha1')) return HASH_REGISTRY.sha1
    if (k.includes('md5')) return HASH_REGISTRY.md5
  }
  return HASH_REGISTRY.sha256
}

// ============================================================================
// 3. HMAC & HKDF (RFC 2104 & RFC 5869)
// ============================================================================

export function hmacSha256(key, data) {
  return nobleHmac(nobleSha256, toBytes(key), toBytes(data))
}

export function hmacSha384(key, data) {
  return nobleHmac(nobleSha384, toBytes(key), toBytes(data))
}

export function hmacSha512(key, data) {
  return nobleHmac(nobleSha512, toBytes(key), toBytes(data))
}

export function hmacAuthCode(hashAlg, key, data) {
  const spec = resolveHashSpec(hashAlg)
  return nobleHmac(spec.fn, toBytes(key), toBytes(data))
}

export function hmacVerify(hashAlg, code, data, key) {
  const expected = hmacAuthCode(hashAlg, key, data)
  return constantTimeEqual(code, expected)
}

export function hkdfExtract(ikm, salt, hashAlg = 'sha256') {
  const spec = resolveHashSpec(hashAlg)
  const saltBytes = salt != null && salt.length ? toBytes(salt) : undefined
  return nobleHkdfExtract(spec.fn, toBytes(ikm), saltBytes)
}

export function hkdfExpand(prk, info, outputByteCount, hashAlg = 'sha256') {
  const spec = resolveHashSpec(hashAlg)
  const infoBytes = info != null && info.length ? toBytes(info) : undefined
  return nobleHkdfExpand(spec.fn, toBytes(prk), infoBytes, outputByteCount)
}

export function hkdfDeriveKey(ikm, salt, info, outputByteCount, hashAlg = 'sha256') {
  const spec = resolveHashSpec(hashAlg)
  const ikmBytes = toBytes(ikm)
  const saltBytes = salt != null && salt.length ? toBytes(salt) : undefined
  const infoBytes = info != null && info.length ? toBytes(info) : undefined
  return nobleHkdf(spec.fn, ikmBytes, saltBytes, infoBytes, outputByteCount)
}

// ============================================================================
// 4. Pure-JS AES-128/192/256 + GCM (FIPS 197 + NIST SP 800-38D)
// ============================================================================

function xtime(a) {
  return ((a << 1) ^ ((a & 0x80) ? 0x1b : 0)) & 0xff
}

function gf256Mul(a, b) {
  let p = 0
  let aa = a & 0xff
  let bb = b & 0xff
  for (let i = 0; i < 8; i++) {
    if (bb & 1) p ^= aa
    aa = xtime(aa)
    bb >>= 1
  }
  return p
}

function gf256Inv(a) {
  if (a === 0) return 0
  // a^254 in GF(2^8)
  let r = 1
  let base = a
  let exp = 254
  while (exp > 0) {
    if (exp & 1) r = gf256Mul(r, base)
    base = gf256Mul(base, base)
    exp >>= 1
  }
  return r
}

function rotl8(x, n) {
  return ((x << n) | (x >>> (8 - n))) & 0xff
}

const AES_SBOX = new Uint8Array(256)
for (let i = 0; i < 256; i++) {
  const inv = gf256Inv(i)
  AES_SBOX[i] = inv ^ rotl8(inv, 1) ^ rotl8(inv, 2) ^ rotl8(inv, 3) ^ rotl8(inv, 4) ^ 0x63
}

const AES_RCON = new Uint8Array(11)
AES_RCON[0] = 0
AES_RCON[1] = 1
for (let i = 2; i < 11; i++) AES_RCON[i] = xtime(AES_RCON[i - 1])

function aesSubWord(w) {
  return (
    (AES_SBOX[(w >>> 24) & 0xff] << 24) |
    (AES_SBOX[(w >>> 16) & 0xff] << 16) |
    (AES_SBOX[(w >>> 8) & 0xff] << 8) |
    AES_SBOX[w & 0xff]
  ) >>> 0
}

function aesRotWord(w) {
  return ((w << 8) | (w >>> 24)) >>> 0
}

function aesExpandKey(key) {
  const len = key.length
  if (len !== 16 && len !== 24 && len !== 32) {
    throw new Error(`Invalid AES key length: ${len} bytes (expected 16, 24, or 32)`)
  }
  const nk = len >>> 2
  const nr = nk + 6
  const totalWords = 4 * (nr + 1)
  const w = new Uint32Array(totalWords)
  for (let i = 0; i < nk; i++) {
    w[i] = (
      (key[4 * i] << 24) |
      (key[4 * i + 1] << 16) |
      (key[4 * i + 2] << 8) |
      key[4 * i + 3]
    ) >>> 0
  }
  for (let i = nk; i < totalWords; i++) {
    let temp = w[i - 1]
    if (i % nk === 0) {
      temp = (aesSubWord(aesRotWord(temp)) ^ (AES_RCON[i / nk] << 24)) >>> 0
    } else if (nk > 6 && i % nk === 4) {
      temp = aesSubWord(temp)
    }
    w[i] = (w[i - nk] ^ temp) >>> 0
  }
  return { w, nr }
}

function aesAddRoundKey(s, w, round) {
  const base = round * 4
  for (let c = 0; c < 4; c++) {
    const word = w[base + c]
    const idx = c * 4
    s[idx] ^= (word >>> 24) & 0xff
    s[idx + 1] ^= (word >>> 16) & 0xff
    s[idx + 2] ^= (word >>> 8) & 0xff
    s[idx + 3] ^= word & 0xff
  }
}

function aesEncryptBlock(expanded, input, out = new Uint8Array(16)) {
  const { w, nr } = expanded
  const s = new Uint8Array(16)
  for (let i = 0; i < 16; i++) s[i] = input[i]

  aesAddRoundKey(s, w, 0)

  for (let round = 1; round < nr; round++) {
    // SubBytes + ShiftRows
    const t0 = AES_SBOX[s[0]], t1 = AES_SBOX[s[5]], t2 = AES_SBOX[s[10]], t3 = AES_SBOX[s[15]]
    const t4 = AES_SBOX[s[4]], t5 = AES_SBOX[s[9]], t6 = AES_SBOX[s[14]], t7 = AES_SBOX[s[3]]
    const t8 = AES_SBOX[s[8]], t9 = AES_SBOX[s[13]], t10 = AES_SBOX[s[2]], t11 = AES_SBOX[s[7]]
    const t12 = AES_SBOX[s[12]], t13 = AES_SBOX[s[1]], t14 = AES_SBOX[s[6]], t15 = AES_SBOX[s[11]]

    // MixColumns
    let tmp = t0 ^ t1 ^ t2 ^ t3
    s[0] = t0 ^ tmp ^ xtime(t0 ^ t1)
    s[1] = t1 ^ tmp ^ xtime(t1 ^ t2)
    s[2] = t2 ^ tmp ^ xtime(t2 ^ t3)
    s[3] = t3 ^ tmp ^ xtime(t3 ^ t0)

    tmp = t4 ^ t5 ^ t6 ^ t7
    s[4] = t4 ^ tmp ^ xtime(t4 ^ t5)
    s[5] = t5 ^ tmp ^ xtime(t5 ^ t6)
    s[6] = t6 ^ tmp ^ xtime(t6 ^ t7)
    s[7] = t7 ^ tmp ^ xtime(t7 ^ t4)

    tmp = t8 ^ t9 ^ t10 ^ t11
    s[8] = t8 ^ tmp ^ xtime(t8 ^ t9)
    s[9] = t9 ^ tmp ^ xtime(t9 ^ t10)
    s[10] = t10 ^ tmp ^ xtime(t10 ^ t11)
    s[11] = t11 ^ tmp ^ xtime(t11 ^ t8)

    tmp = t12 ^ t13 ^ t14 ^ t15
    s[12] = t12 ^ tmp ^ xtime(t12 ^ t13)
    s[13] = t13 ^ tmp ^ xtime(t13 ^ t14)
    s[14] = t14 ^ tmp ^ xtime(t14 ^ t15)
    s[15] = t15 ^ tmp ^ xtime(t15 ^ t12)

    aesAddRoundKey(s, w, round)
  }

  // Final round (SubBytes + ShiftRows + AddRoundKey, no MixColumns)
  out[0] = AES_SBOX[s[0]]; out[1] = AES_SBOX[s[5]]; out[2] = AES_SBOX[s[10]]; out[3] = AES_SBOX[s[15]]
  out[4] = AES_SBOX[s[4]]; out[5] = AES_SBOX[s[9]]; out[6] = AES_SBOX[s[14]]; out[7] = AES_SBOX[s[3]]
  out[8] = AES_SBOX[s[8]]; out[9] = AES_SBOX[s[13]]; out[10] = AES_SBOX[s[2]]; out[11] = AES_SBOX[s[7]]
  out[12] = AES_SBOX[s[12]]; out[13] = AES_SBOX[s[1]]; out[14] = AES_SBOX[s[6]]; out[15] = AES_SBOX[s[11]]
  aesAddRoundKey(out, w, nr)
  return out
}

const GF128_R = 0xe1000000000000000000000000000000n

function bytes16ToBigIntBE(buf, offset = 0) {
  let n = 0n
  for (let i = 0; i < 16; i++) {
    n = (n << 8n) | BigInt(buf[offset + i] || 0)
  }
  return n
}

function bigInt128ToBytesBE(n, out = new Uint8Array(16)) {
  let v = n
  for (let i = 15; i >= 0; i--) {
    out[i] = Number(v & 0xffn)
    v >>= 8n
  }
  return out
}

function gf128Mul(x, y) {
  let z = 0n
  let v = y
  for (let i = 127; i >= 0; i--) {
    if ((x >> BigInt(i)) & 1n) z ^= v
    const lsb = v & 1n
    v >>= 1n
    if (lsb) v ^= GF128_R
  }
  return z
}

function ghashUpdate(h, acc, data) {
  let y = acc
  const len = data.length
  const full = len & ~15
  for (let off = 0; off < full; off += 16) {
    y = gf128Mul(y ^ bytes16ToBigIntBE(data, off), h)
  }
  if (len > full) {
    const block = new Uint8Array(16)
    block.set(data.subarray(full))
    y = gf128Mul(y ^ bytes16ToBigIntBE(block, 0), h)
  }
  return y
}

function gcmInc32(cb) {
  const next = cb.slice()
  let c = (((next[12] << 24) | (next[13] << 16) | (next[14] << 8) | next[15]) + 1) >>> 0
  next[12] = (c >>> 24) & 0xff
  next[13] = (c >>> 16) & 0xff
  next[14] = (c >>> 8) & 0xff
  next[15] = c & 0xff
  return next
}

function gcmDeriveJ0(h, nonce) {
  if (nonce.length === 0) throw new Error('AES-GCM nonce must not be empty')
  if (nonce.length === 12) {
    const j0 = new Uint8Array(16)
    j0.set(nonce, 0)
    j0[15] = 1
    return j0
  }
  let y = ghashUpdate(h, 0n, nonce)
  const lenBlock = new Uint8Array(16)
  const dv = new DataView(lenBlock.buffer)
  dv.setBigUint64(8, BigInt(nonce.length) * 8n, false)
  y = gf128Mul(y ^ bytes16ToBigIntBE(lenBlock, 0), h)
  return bigInt128ToBytesBE(y)
}

function gcmGctr(expanded, icb, input) {
  const out = new Uint8Array(input.length)
  if (input.length === 0) return out
  let cb = icb.slice()
  const keystream = new Uint8Array(16)
  for (let off = 0; off < input.length; off += 16) {
    aesEncryptBlock(expanded, cb, keystream)
    const end = Math.min(16, input.length - off)
    for (let i = 0; i < end; i++) out[off + i] = input[off + i] ^ keystream[i]
    cb = gcmInc32(cb)
  }
  return out
}

function gcmComputeTag(expanded, h, j0, aad, ciphertext) {
  let s = ghashUpdate(h, 0n, aad)
  s = ghashUpdate(h, s, ciphertext)
  const lenBlock = new Uint8Array(16)
  const dv = new DataView(lenBlock.buffer)
  dv.setBigUint64(0, BigInt(aad.length) * 8n, false)
  dv.setBigUint64(8, BigInt(ciphertext.length) * 8n, false)
  s = gf128Mul(s ^ bytes16ToBigIntBE(lenBlock, 0), h)
  const sBytes = bigInt128ToBytesBE(s)
  const eJ0 = aesEncryptBlock(expanded, j0)
  const tag = new Uint8Array(16)
  for (let i = 0; i < 16; i++) tag[i] = sBytes[i] ^ eJ0[i]
  return tag
}

export function aesGcmSeal(plaintext, key, nonce = null, authenticating = null) {
  const pt = toBytes(plaintext)
  const keyBytes = toBytes(key)
  const nonceBytes = nonce != null ? toBytes(nonce) : randomBytes(12)
  const aad = authenticating != null ? toBytes(authenticating) : new Uint8Array(0)

  const expanded = aesExpandKey(keyBytes)
  const h = bytes16ToBigIntBE(aesEncryptBlock(expanded, new Uint8Array(16)))
  const j0 = gcmDeriveJ0(h, nonceBytes)
  const ciphertext = gcmGctr(expanded, gcmInc32(j0), pt)
  const tag = gcmComputeTag(expanded, h, j0, aad, ciphertext)
  const combined = nonceBytes.length === 12 ? concatBytes(nonceBytes, ciphertext, tag) : null
  return { nonce: nonceBytes.slice(), ciphertext, tag, combined }
}

export function aesGcmOpen(sealedBox, key, authenticating = null) {
  const keyBytes = toBytes(key)
  const aad = authenticating != null ? toBytes(authenticating) : new Uint8Array(0)
  let nonceBytes, ciphertext, tag

  if (sealedBox instanceof Uint8Array || ArrayBuffer.isView(sealedBox)) {
    const raw = toBytes(sealedBox)
    if (raw.length < 28) throw new Error('CryptoKitError.authenticationFailure: invalid combined SealedBox length')
    nonceBytes = raw.subarray(0, 12)
    ciphertext = raw.subarray(12, raw.length - 16)
    tag = raw.subarray(raw.length - 16)
  } else if (sealedBox && typeof sealedBox === 'object') {
    if (sealedBox.nonce != null && sealedBox.ciphertext != null && sealedBox.tag != null) {
      nonceBytes = toBytes(sealedBox.nonce)
      ciphertext = toBytes(sealedBox.ciphertext)
      tag = toBytes(sealedBox.tag)
    } else if (sealedBox.combined != null) {
      const raw = toBytes(sealedBox.combined)
      if (raw.length < 28) throw new Error('CryptoKitError.authenticationFailure: invalid combined SealedBox length')
      nonceBytes = raw.subarray(0, 12)
      ciphertext = raw.subarray(12, raw.length - 16)
      tag = raw.subarray(raw.length - 16)
    } else {
      throw new Error('CryptoKitError.incorrectParameterSize: malformed SealedBox')
    }
  } else {
    throw new Error('CryptoKitError.incorrectParameterSize: missing SealedBox')
  }

  if (tag.length !== 16) {
    throw new Error('CryptoKitError.authenticationFailure: invalid authentication tag length')
  }

  const expanded = aesExpandKey(keyBytes)
  const h = bytes16ToBigIntBE(aesEncryptBlock(expanded, new Uint8Array(16)))
  const j0 = gcmDeriveJ0(h, nonceBytes)
  const expectedTag = gcmComputeTag(expanded, h, j0, aad, ciphertext)
  if (!constantTimeEqual(tag, expectedTag)) {
    throw new Error('CryptoKitError.authenticationFailure: AES-GCM authentication tag mismatch')
  }
  return gcmGctr(expanded, gcmInc32(j0), ciphertext)
}

// ============================================================================
// 5. Pure-JS ChaCha20-Poly1305 AEAD (RFC 8439)
// ============================================================================

function rotl32(v, n) {
  return ((v << n) | (v >>> (32 - n))) >>> 0
}

function readU32LE(buf, off) {
  return (buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24)) >>> 0
}

function writeU32LE(buf, off, v) {
  buf[off] = v & 0xff
  buf[off + 1] = (v >>> 8) & 0xff
  buf[off + 2] = (v >>> 16) & 0xff
  buf[off + 3] = (v >>> 24) & 0xff
}

function chacha20QuarterRound(x, a, b, c, d) {
  x[a] = (x[a] + x[b]) >>> 0; x[d] = rotl32(x[d] ^ x[a], 16)
  x[c] = (x[c] + x[d]) >>> 0; x[b] = rotl32(x[b] ^ x[c], 12)
  x[a] = (x[a] + x[b]) >>> 0; x[d] = rotl32(x[d] ^ x[a], 8)
  x[c] = (x[c] + x[d]) >>> 0; x[b] = rotl32(x[b] ^ x[c], 7)
}

function chacha20Block(key, counter, nonce) {
  const init = new Uint32Array(16)
  init[0] = 0x61707865
  init[1] = 0x3320646e
  init[2] = 0x79622d32
  init[3] = 0x6b206574
  for (let i = 0; i < 8; i++) init[4 + i] = readU32LE(key, i * 4)
  init[12] = counter >>> 0
  init[13] = readU32LE(nonce, 0)
  init[14] = readU32LE(nonce, 4)
  init[15] = readU32LE(nonce, 8)

  const x = new Uint32Array(init)
  for (let i = 0; i < 10; i++) {
    // Column rounds
    chacha20QuarterRound(x, 0, 4, 8, 12)
    chacha20QuarterRound(x, 1, 5, 9, 13)
    chacha20QuarterRound(x, 2, 6, 10, 14)
    chacha20QuarterRound(x, 3, 7, 11, 15)
    // Diagonal rounds
    chacha20QuarterRound(x, 0, 5, 10, 15)
    chacha20QuarterRound(x, 1, 6, 11, 12)
    chacha20QuarterRound(x, 2, 7, 8, 13)
    chacha20QuarterRound(x, 3, 4, 9, 14)
  }

  const out = new Uint8Array(64)
  for (let i = 0; i < 16; i++) {
    writeU32LE(out, i * 4, (x[i] + init[i]) >>> 0)
  }
  return out
}

function chacha20Xor(key, counter, nonce, input) {
  const out = new Uint8Array(input.length)
  let ctr = counter >>> 0
  for (let off = 0; off < input.length; off += 64) {
    const block = chacha20Block(key, ctr, nonce)
    const end = Math.min(64, input.length - off)
    for (let i = 0; i < end; i++) out[off + i] = input[off + i] ^ block[i]
    ctr = (ctr + 1) >>> 0
  }
  return out
}

const POLY1305_P = (1n << 130n) - 5n
const MASK_128 = (1n << 128n) - 1n

function bytesToBigIntLE(buf, off = 0, len = buf.length - off) {
  let n = 0n
  for (let i = len - 1; i >= 0; i--) {
    n = (n << 8n) | BigInt(buf[off + i])
  }
  return n
}

function bigIntToBytesLE(n, len) {
  const out = new Uint8Array(len)
  let v = n
  for (let i = 0; i < len; i++) {
    out[i] = Number(v & 0xffn)
    v >>= 8n
  }
  return out
}

function poly1305Mac(otk, msg) {
  const rBytes = otk.slice(0, 16)
  rBytes[3] &= 15
  rBytes[7] &= 15
  rBytes[11] &= 15
  rBytes[15] &= 15
  rBytes[4] &= 252
  rBytes[8] &= 252
  rBytes[12] &= 252

  const r = bytesToBigIntLE(rBytes, 0, 16)
  const s = bytesToBigIntLE(otk, 16, 16)
  let acc = 0n

  for (let off = 0; off < msg.length; off += 16) {
    const chunkLen = Math.min(16, msg.length - off)
    const n = bytesToBigIntLE(msg, off, chunkLen) | (1n << BigInt(chunkLen * 8))
    acc = ((acc + n) * r) % POLY1305_P
  }

  acc = (acc + s) & MASK_128
  return bigIntToBytesLE(acc, 16)
}

function chachaPolyTag(key, nonce, aad, ciphertext) {
  const otk = chacha20Block(key, 0, nonce).subarray(0, 32)
  const aadPad = (16 - (aad.length % 16)) % 16
  const ctPad = (16 - (ciphertext.length % 16)) % 16
  const macData = new Uint8Array(aad.length + aadPad + ciphertext.length + ctPad + 16)
  let pos = 0
  macData.set(aad, pos); pos += aad.length + aadPad
  macData.set(ciphertext, pos); pos += ciphertext.length + ctPad
  const dv = new DataView(macData.buffer)
  dv.setBigUint64(pos, BigInt(aad.length), true)
  dv.setBigUint64(pos + 8, BigInt(ciphertext.length), true)
  return poly1305Mac(otk, macData)
}

export function chachaPolySeal(plaintext, key, nonce = null, authenticating = null) {
  const pt = toBytes(plaintext)
  const keyBytes = toBytes(key)
  if (keyBytes.length !== 32) {
    throw new Error(`Invalid ChaChaPoly key length: ${keyBytes.length} bytes (expected 32)`)
  }
  const nonceBytes = nonce != null ? toBytes(nonce) : randomBytes(12)
  if (nonceBytes.length !== 12) {
    throw new Error(`Invalid ChaChaPoly nonce length: ${nonceBytes.length} bytes (expected 12)`)
  }
  const aad = authenticating != null ? toBytes(authenticating) : new Uint8Array(0)

  const ciphertext = chacha20Xor(keyBytes, 1, nonceBytes, pt)
  const tag = chachaPolyTag(keyBytes, nonceBytes, aad, ciphertext)
  const combined = concatBytes(nonceBytes, ciphertext, tag)
  return { nonce: nonceBytes.slice(), ciphertext, tag, combined }
}

export function chachaPolyOpen(sealedBox, key, authenticating = null) {
  const keyBytes = toBytes(key)
  if (keyBytes.length !== 32) {
    throw new Error(`Invalid ChaChaPoly key length: ${keyBytes.length} bytes (expected 32)`)
  }
  const aad = authenticating != null ? toBytes(authenticating) : new Uint8Array(0)
  let nonceBytes, ciphertext, tag

  if (sealedBox instanceof Uint8Array || ArrayBuffer.isView(sealedBox)) {
    const raw = toBytes(sealedBox)
    if (raw.length < 28) throw new Error('CryptoKitError.authenticationFailure: invalid combined SealedBox length')
    nonceBytes = raw.subarray(0, 12)
    ciphertext = raw.subarray(12, raw.length - 16)
    tag = raw.subarray(raw.length - 16)
  } else if (sealedBox && typeof sealedBox === 'object') {
    if (sealedBox.nonce != null && sealedBox.ciphertext != null && sealedBox.tag != null) {
      nonceBytes = toBytes(sealedBox.nonce)
      ciphertext = toBytes(sealedBox.ciphertext)
      tag = toBytes(sealedBox.tag)
    } else if (sealedBox.combined != null) {
      const raw = toBytes(sealedBox.combined)
      if (raw.length < 28) throw new Error('CryptoKitError.authenticationFailure: invalid combined SealedBox length')
      nonceBytes = raw.subarray(0, 12)
      ciphertext = raw.subarray(12, raw.length - 16)
      tag = raw.subarray(raw.length - 16)
    } else {
      throw new Error('CryptoKitError.incorrectParameterSize: malformed SealedBox')
    }
  } else {
    throw new Error('CryptoKitError.incorrectParameterSize: missing SealedBox')
  }

  if (nonceBytes.length !== 12 || tag.length !== 16) {
    throw new Error('CryptoKitError.authenticationFailure: invalid ChaChaPoly nonce or tag length')
  }

  const expectedTag = chachaPolyTag(keyBytes, nonceBytes, aad, ciphertext)
  if (!constantTimeEqual(tag, expectedTag)) {
    throw new Error('CryptoKitError.authenticationFailure: ChaChaPoly authentication tag mismatch')
  }
  return chacha20Xor(keyBytes, 1, nonceBytes, ciphertext)
}

// ============================================================================
// 6. Pure-JS Curve25519: X25519 (RFC 7748) & Ed25519 (RFC 8032)
// ============================================================================

const CURVE25519_P = (1n << 255n) - 19n
const ED25519_L = (1n << 252n) + 27742317777372353535851937790883648493n

function modP(a) {
  const r = a % CURVE25519_P
  return r >= 0n ? r : r + CURVE25519_P
}

function modPow(base, exp, mod) {
  let result = 1n
  let b = ((base % mod) + mod) % mod
  let e = exp
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod
    b = (b * b) % mod
    e >>= 1n
  }
  return result
}

function modInvP(a) {
  return modPow(a, CURVE25519_P - 2n, CURVE25519_P)
}

// --- X25519 (RFC 7748) ---

const X25519_BASEPOINT = new Uint8Array(32)
X25519_BASEPOINT[0] = 9
const X25519_A24 = 121665n

function x25519ScalarMult(scalarBytes, uBytes) {
  if (scalarBytes.length !== 32 || uBytes.length !== 32) {
    throw new Error('CryptoKitError.incorrectKeySize: X25519 keys must be 32 bytes')
  }
  const kBytes = scalarBytes.slice()
  kBytes[0] &= 248
  kBytes[31] &= 127
  kBytes[31] |= 64
  const k = bytesToBigIntLE(kBytes, 0, 32)

  const uCopy = uBytes.slice()
  uCopy[31] &= 127
  const x1 = modP(bytesToBigIntLE(uCopy, 0, 32))

  let x2 = 1n
  let z2 = 0n
  let x3 = x1
  let z3 = 1n
  let swap = 0n

  for (let t = 254; t >= 0; t--) {
    const kt = (k >> BigInt(t)) & 1n
    swap ^= kt
    if (swap) {
      let tmp = x2; x2 = x3; x3 = tmp
      tmp = z2; z2 = z3; z3 = tmp
    }
    swap = kt

    const a = modP(x2 + z2)
    const aa = modP(a * a)
    const b = modP(x2 - z2)
    const bb = modP(b * b)
    const e = modP(aa - bb)
    const c = modP(x3 + z3)
    const d = modP(x3 - z3)
    const da = modP(d * a)
    const cb = modP(c * b)
    const dapcb = modP(da + cb)
    const damcb = modP(da - cb)

    x3 = modP(dapcb * dapcb)
    z3 = modP(x1 * modP(damcb * damcb))
    x2 = modP(aa * bb)
    z2 = modP(e * modP(aa + modP(X25519_A24 * e)))
  }

  if (swap) {
    let tmp = x2; x2 = x3; x3 = tmp
    tmp = z2; z2 = z3; z3 = tmp
  }

  const res = modP(x2 * modInvP(z2))
  return bigIntToBytesLE(res, 32)
}

export function x25519Keypair(privateKey = null) {
  const priv = privateKey != null ? toBytes(privateKey).slice() : randomBytes(32)
  if (priv.length !== 32) {
    throw new Error('CryptoKitError.incorrectKeySize: X25519 private key must be 32 bytes')
  }
  const publicKey = x25519ScalarMult(priv, X25519_BASEPOINT)
  return { privateKey: priv, publicKey }
}

export function x25519SharedSecret(privateKey, publicKey) {
  const secret = x25519ScalarMult(toBytes(privateKey), toBytes(publicKey))
  let nonzero = 0
  for (let i = 0; i < 32; i++) nonzero |= secret[i]
  if (nonzero === 0) {
    throw new Error('CryptoKitError.authenticationFailure: X25519 low-order point produced all-zero shared secret')
  }
  return secret
}

// --- Ed25519 (RFC 8032) ---

const ED25519_D = modP(-121665n * modInvP(121666n))
const ED25519_2D = modP(2n * ED25519_D)
const ED25519_SQRT_M1 = modPow(2n, (CURVE25519_P - 1n) >> 2n, CURVE25519_P)
const ED25519_BX = 15112221349535400772501151409588531511454012693041857206046113283949847762202n
const ED25519_BY = 46316835694926478169428394003475163141307993866256225615783033603165251855960n
const ED25519_B = [ED25519_BX, ED25519_BY, 1n, modP(ED25519_BX * ED25519_BY)]
const ED25519_NEUTRAL = [0n, 1n, 1n, 0n]

function edPointAdd(p1, p2) {
  const [x1, y1, z1, t1] = p1
  const [x2, y2, z2, t2] = p2
  const a = modP((y1 - x1) * (y2 - x2))
  const b = modP((y1 + x1) * (y2 + x2))
  const c = modP(modP(t1 * ED25519_2D) * t2)
  const d = modP(2n * z1 * z2)
  const e = modP(b - a)
  const f = modP(d - c)
  const g = modP(d + c)
  const h = modP(b + a)
  return [modP(e * f), modP(g * h), modP(f * g), modP(e * h)]
}

function edPointMul(point, scalar) {
  let q = ED25519_NEUTRAL
  let p = point
  let s = scalar
  while (s > 0n) {
    if (s & 1n) q = edPointAdd(q, p)
    p = edPointAdd(p, p)
    s >>= 1n
  }
  return q
}

function edPointEqual(p1, p2) {
  return (
    modP(p1[0] * p2[2] - p2[0] * p1[2]) === 0n &&
    modP(p1[1] * p2[2] - p2[1] * p1[2]) === 0n
  )
}

function edPointEncode(point) {
  const zInv = modInvP(point[2])
  const x = modP(point[0] * zInv)
  const y = modP(point[1] * zInv)
  const out = bigIntToBytesLE(y, 32)
  if (x & 1n) out[31] |= 0x80
  return out
}

function edPointDecode(bytes) {
  if (bytes.length !== 32) return null
  const sign = (bytes[31] >> 7) & 1
  const yBytes = bytes.slice()
  yBytes[31] &= 0x7f
  const y = bytesToBigIntLE(yBytes, 0, 32)
  if (y >= CURVE25519_P) return null

  const y2 = modP(y * y)
  const u = modP(y2 - 1n)
  const v = modP(ED25519_D * y2 + 1n)
  const v3 = modP(modP(v * v) * v)
  const v7 = modP(modP(v3 * v3) * v)
  let x = modP(modP(u * v3) * modPow(modP(u * v7), (CURVE25519_P - 5n) >> 3n, CURVE25519_P))

  const vx2 = modP(v * modP(x * x))
  if (vx2 !== u) {
    if (vx2 === modP(-u)) {
      x = modP(x * ED25519_SQRT_M1)
    } else {
      return null
    }
  }
  if (x === 0n && sign === 1) return null
  if (Number(x & 1n) !== sign) x = modP(-x)
  return [x, y, 1n, modP(x * y)]
}

function edDeriveSecretScalar(seed) {
  const h = nobleSha512(seed)
  const scalarBytes = h.slice(0, 32)
  scalarBytes[0] &= 248
  scalarBytes[31] &= 63
  scalarBytes[31] |= 64
  const a = bytesToBigIntLE(scalarBytes, 0, 32)
  const prefix = h.subarray(32, 64)
  return { a, prefix }
}

export function ed25519Keypair(privateKey = null) {
  const priv = privateKey != null ? toBytes(privateKey).slice() : randomBytes(32)
  if (priv.length !== 32) {
    throw new Error('CryptoKitError.incorrectKeySize: Ed25519 private key must be 32 bytes')
  }
  const { a } = edDeriveSecretScalar(priv)
  const publicKey = edPointEncode(edPointMul(ED25519_B, a))
  return { privateKey: priv, publicKey }
}

export function ed25519Sign(message, privateKey) {
  const msg = toBytes(message)
  const priv = toBytes(privateKey)
  if (priv.length !== 32) {
    throw new Error('CryptoKitError.incorrectKeySize: Ed25519 private key must be 32 bytes')
  }
  const { a, prefix } = edDeriveSecretScalar(priv)
  const pub = edPointEncode(edPointMul(ED25519_B, a))
  const r = bytesToBigIntLE(nobleSha512(concatBytes(prefix, msg)), 0, 64) % ED25519_L
  const rEnc = edPointEncode(edPointMul(ED25519_B, r))
  const k = bytesToBigIntLE(nobleSha512(concatBytes(rEnc, pub, msg)), 0, 64) % ED25519_L
  const s = (r + k * a) % ED25519_L
  return concatBytes(rEnc, bigIntToBytesLE(s, 32))
}

export function ed25519Verify(signature, message, publicKey) {
  const sig = toBytes(signature)
  const msg = toBytes(message)
  const pub = toBytes(publicKey)
  if (sig.length !== 64 || pub.length !== 32) return false

  const rBytes = sig.subarray(0, 32)
  const sBytes = sig.subarray(32, 64)
  const s = bytesToBigIntLE(sBytes, 0, 32)
  if (s >= ED25519_L) return false

  const aPoint = edPointDecode(pub)
  const rPoint = edPointDecode(rBytes)
  if (!aPoint || !rPoint) return false

  const k = bytesToBigIntLE(nobleSha512(concatBytes(rBytes, pub, msg)), 0, 64) % ED25519_L
  const lhs = edPointMul(ED25519_B, s)
  const rhs = edPointAdd(rPoint, edPointMul(aPoint, k))
  return edPointEqual(lhs, rhs)
}

// ============================================================================
// 7. CryptoKit Guest Object Model & ABI Helpers
// ============================================================================

const CRYPTOKIT_CLASSES = new Set([
  'SymmetricKey',
  'SymmetricKeySize',
  'SHA256',
  'SHA256Digest',
  'SHA384',
  'SHA384Digest',
  'SHA512',
  'SHA512Digest',
  'InsecureSHA1',
  'SHA1Digest',
  'InsecureMD5',
  'MD5Digest',
  'HMAC',
  'HashedAuthenticationCode',
  'HKDF',
  'SharedSecret',
  'AES',
  'AESGCM',
  'AESGCMSealedBox',
  'AESGCMNonce',
  'ChaChaPoly',
  'ChaChaPolySealedBox',
  'ChaChaPolyNonce',
  'Curve25519',
  'Curve25519KeyAgreementPrivateKey',
  'Curve25519KeyAgreementPublicKey',
  'Curve25519SigningPrivateKey',
  'Curve25519SigningPublicKey',
  'CryptoKitError',
])

export const cryptoKitHostNames = new Set([
  // Metadata accessors
  '_$s9CryptoKit6SHA256VMa',
  '_$s9CryptoKit12SHA256DigestVMa',
  '_$s9CryptoKit6SHA384VMa',
  '_$s9CryptoKit12SHA384DigestVMa',
  '_$s9CryptoKit6SHA512VMa',
  '_$s9CryptoKit12SHA512DigestVMa',
  '_$s9CryptoKit8InsecureO4SHA1VMa',
  '_$s9CryptoKit8InsecureO10SHA1DigestVMa',
  '_$s9CryptoKit8InsecureO3MD5VMa',
  '_$s9CryptoKit8InsecureO9MD5DigestVMa',
  '_$s9CryptoKit12SymmetricKeyVMa',
  '_$s9CryptoKit16SymmetricKeySizeVMa',
  '_$s9CryptoKit4HMACVMa',
  '_$s9CryptoKit24HashedAuthenticationCodeVMa',
  '_$s9CryptoKit4HKDFVMa',
  '_$s9CryptoKit12SharedSecretVMa',
  '_$s9CryptoKit3AESOMa',
  '_$s9CryptoKit3AESO3GCMOMa',
  '_$s9CryptoKit3AESO3GCMO9SealedBoxVMa',
  '_$s9CryptoKit3AESO3GCMO5NonceVMa',
  '_$s9CryptoKit10ChaChaPolyOMa',
  '_$s9CryptoKit10ChaChaPolyO9SealedBoxVMa',
  '_$s9CryptoKit10ChaChaPolyO5NonceVMa',
  '_$s9CryptoKit10Curve25519OMa',
  '_$s9CryptoKit10Curve25519O12KeyAgreementO10PrivateKeyVMa',
  '_$s9CryptoKit10Curve25519O12KeyAgreementO9PublicKeyVMa',
  '_$s9CryptoKit10Curve25519O7SigningO10PrivateKeyVMa',
  '_$s9CryptoKit10Curve25519O7SigningO9PublicKeyVMa',

  // Hash functions (one-shot + streaming)
  '_$s9CryptoKit12HashFunctionPAAE4hash4data6DigestQzqd___t10Foundation12DataProtocolRd__lFZ',
  '_$s9CryptoKit12HashFunctionPAAE6update4datayqd___t10Foundation12DataProtocolRd__lF',
  '_$s9CryptoKit6SHA256V4hash4dataAA0B6DigestVx_t10Foundation12DataProtocolRzlFZ',
  '_$s9CryptoKit6SHA256VACycfC',
  '_$s9CryptoKit6SHA256V6update4datayx_t10Foundation12DataProtocolRzlF',
  '_$s9CryptoKit6SHA256V6update13bufferPointerySW_tF',
  '_$s9CryptoKit6SHA256V8finalizeAA0B6DigestVyF',
  '_$s9CryptoKit6SHA384V4hash4dataAA0B6DigestVx_t10Foundation12DataProtocolRzlFZ',
  '_$s9CryptoKit6SHA384VACycfC',
  '_$s9CryptoKit6SHA384V6update4datayx_t10Foundation12DataProtocolRzlF',
  '_$s9CryptoKit6SHA384V6update13bufferPointerySW_tF',
  '_$s9CryptoKit6SHA384V8finalizeAA0B6DigestVyF',
  '_$s9CryptoKit6SHA512V4hash4dataAA0B6DigestVx_t10Foundation12DataProtocolRzlFZ',
  '_$s9CryptoKit6SHA512VACycfC',
  '_$s9CryptoKit6SHA512V6update4datayx_t10Foundation12DataProtocolRzlF',
  '_$s9CryptoKit6SHA512V6update13bufferPointerySW_tF',
  '_$s9CryptoKit6SHA512V8finalizeAA0B6DigestVyF',
  '_$s9CryptoKit8InsecureO4SHA1V4hash4dataAC10SHA1DigestVx_t10Foundation12DataProtocolRzlFZ',
  '_$s9CryptoKit8InsecureO4SHA1VAEycfC',
  '_$s9CryptoKit8InsecureO4SHA1V6update4datayx_t10Foundation12DataProtocolRzlF',
  '_$s9CryptoKit8InsecureO4SHA1V8finalizeAC10SHA1DigestVyF',
  '_$s9CryptoKit8InsecureO3MD5V4hash4dataAC9MD5DigestVx_t10Foundation12DataProtocolRzlFZ',
  '_$s9CryptoKit8InsecureO3MD5VAEycfC',
  '_$s9CryptoKit8InsecureO3MD5V6update4datayx_t10Foundation12DataProtocolRzlF',
  '_$s9CryptoKit8InsecureO3MD5V8finalizeAC9MD5DigestVyF',

  // SymmetricKey & SymmetricKeySize
  '_$s9CryptoKit16SymmetricKeySizeV7bits128ACvgZ',
  '_$s9CryptoKit16SymmetricKeySizeV7bits192ACvgZ',
  '_$s9CryptoKit16SymmetricKeySizeV7bits256ACvgZ',
  '_$s9CryptoKit16SymmetricKeySizeV8bitCountACSi_tcfC',
  '_$s9CryptoKit12SymmetricKeyV4sizeAcA0bC4SizeV_tcfC',
  '_$s9CryptoKit12SymmetricKeyV4dataACx_ts15ContiguousBytesRzlufC',
  '_$s9CryptoKit12SymmetricKeyV8bitCountSivg',
  '_$s9CryptoKit12SymmetricKeyV15withUnsafeBytesyxxSWKXEKlF',

  // HMAC
  '_$s9CryptoKit4HMACV18authenticationCode3for5usingAA020HashedAuthenticationD0VyxGqd___AA12SymmetricKeyVt10Foundation12DataProtocolRd__lFZ',
  '_$s9CryptoKit4HMACV23isValidAuthenticationCode_14authenticating5usingSbqd___qd_0_AA12SymmetricKeyVt10Foundation12DataProtocolRd__AjKRd_0_lFZ',
  '_$s9CryptoKit4HMACV3keyACyxGAA12SymmetricKeyV_tcfC',
  '_$s9CryptoKit4HMACV6update4datayqd___t10Foundation12DataProtocolRd__lF',
  '_$s9CryptoKit4HMACV8finalizeAA24HashedAuthenticationCodeVyxGyF',

  // HKDF
  '_$s9CryptoKit4HKDFV9deriveKey19inputKeyingMaterial4salt10sharedInfo15outputByteCountAA09SymmetricD0VAK_qd__qd_0_Sit10Foundation12DataProtocolRd__AkLRd_0_lFZ',
  '_$s9CryptoKit4HKDFV9deriveKey19inputKeyingMaterial10sharedInfo15outputByteCountAA09SymmetricD0VAK_qd__Sit10Foundation12DataProtocolRd__lFZ',
  '_$s9CryptoKit4HKDFV7extract19inputKeyingMaterial4saltAA24HashedAuthenticationCodeVyxGAA12SymmetricKeyV_qd__t10Foundation12DataProtocolRd__lFZ',
  '_$s9CryptoKit4HKDFV6expand15pseudoRandomKey10sharedInfo15outputByteCountAA09SymmetricF0Vqd___qd_0_Sit10Foundation12DataProtocolRd__AjKRd_0_lFZ',

  // AES.GCM
  '_$s9CryptoKit3AESO3GCMO4seal_5using5nonce14authenticatingAC9SealedBoxVx_AA12SymmetricKeyVAC5NonceVSgq_tK10Foundation12DataProtocolRzAmNR_r0_lFZ',
  '_$s9CryptoKit3AESO3GCMO4seal_5using5nonceAC9SealedBoxVx_AA12SymmetricKeyVAC5NonceVSgtK10Foundation12DataProtocolRzlFZ',
  '_$s9CryptoKit3AESO3GCMO4open_5using14authenticating10Foundation4DataVAC9SealedBoxV_AA12SymmetricKeyVxtKAF0G8ProtocolRzlFZ',
  '_$s9CryptoKit3AESO3GCMO4open_5using10Foundation4DataVAC9SealedBoxV_AA12SymmetricKeyVtKFZ',
  '_$s9CryptoKit3AESO3GCMO9SealedBoxV8combinedAFx_tKc10Foundation12DataProtocolRzlufC',
  '_$s9CryptoKit3AESO3GCMO9SealedBoxV5nonce10ciphertext3tagAFAC5NonceV_xq_tKc10Foundation12DataProtocolRzAlMR_r0_lufC',
  '_$s9CryptoKit3AESO3GCMO9SealedBoxV5nonceAC5NonceVvg',
  '_$s9CryptoKit3AESO3GCMO9SealedBoxV10ciphertext10Foundation4DataVvg',
  '_$s9CryptoKit3AESO3GCMO9SealedBoxV3tag10Foundation4DataVvg',
  '_$s9CryptoKit3AESO3GCMO9SealedBoxV8combined10Foundation4DataVSgvg',
  '_$s9CryptoKit3AESO3GCMO5NonceVAEycfC',
  '_$s9CryptoKit3AESO3GCMO5NonceV4dataAEx_tKc10Foundation12DataProtocolRzlufC',

  // ChaChaPoly
  '_$s9CryptoKit10ChaChaPolyO4seal_5using5nonce14authenticatingAC9SealedBoxVx_AA12SymmetricKeyVAC5NonceVSgq_tK10Foundation12DataProtocolRzAlMR_r0_lFZ',
  '_$s9CryptoKit10ChaChaPolyO4seal_5using5nonceAC9SealedBoxVx_AA12SymmetricKeyVAC5NonceVSgtK10Foundation12DataProtocolRzlFZ',
  '_$s9CryptoKit10ChaChaPolyO4open_5using14authenticating10Foundation4DataVAC9SealedBoxV_AA12SymmetricKeyVxtKAF0G8ProtocolRzlFZ',
  '_$s9CryptoKit10ChaChaPolyO4open_5using10Foundation4DataVAC9SealedBoxV_AA12SymmetricKeyVtKFZ',
  '_$s9CryptoKit10ChaChaPolyO9SealedBoxV8combinedAEx_tKc10Foundation12DataProtocolRzlufC',
  '_$s9CryptoKit10ChaChaPolyO9SealedBoxV5nonce10ciphertext3tagAEAC5NonceV_xq_tKc10Foundation12DataProtocolRzAkLR_r0_lufC',
  '_$s9CryptoKit10ChaChaPolyO9SealedBoxV5nonceAC5NonceVvg',
  '_$s9CryptoKit10ChaChaPolyO9SealedBoxV10ciphertext10Foundation4DataVvg',
  '_$s9CryptoKit10ChaChaPolyO9SealedBoxV3tag10Foundation4DataVvg',
  '_$s9CryptoKit10ChaChaPolyO9SealedBoxV8combined10Foundation4DataVvg',
  '_$s9CryptoKit10ChaChaPolyO5NonceVAEycfC',
  '_$s9CryptoKit10ChaChaPolyO5NonceV4dataAEx_tKc10Foundation12DataProtocolRzlufC',

  // Curve25519 KeyAgreement & Signing
  '_$s9CryptoKit10Curve25519O12KeyAgreementO10PrivateKeyVAEycfC',
  '_$s9CryptoKit10Curve25519O12KeyAgreementO10PrivateKeyV17rawRepresentationAEx_tKc10Foundation12DataProtocolRzlufC',
  '_$s9CryptoKit10Curve25519O12KeyAgreementO10PrivateKeyV9publicKeyAC06PublicG0Vvg',
  '_$s9CryptoKit10Curve25519O12KeyAgreementO10PrivateKeyV17rawRepresentation10Foundation4DataVvg',
  '_$s9CryptoKit10Curve25519O12KeyAgreementO10PrivateKeyV015sharedSecretFromdE04withAA06SharedH0VAC06PublicG0V_tKF',
  '_$s9CryptoKit10Curve25519O12KeyAgreementO9PublicKeyV17rawRepresentationAEx_tKc10Foundation12DataProtocolRzlufC',
  '_$s9CryptoKit10Curve25519O12KeyAgreementO9PublicKeyV17rawRepresentation10Foundation4DataVvg',
  '_$s9CryptoKit10Curve25519O7SigningO10PrivateKeyVAEycfC',
  '_$s9CryptoKit10Curve25519O7SigningO10PrivateKeyV17rawRepresentationAEx_tKc10Foundation12DataProtocolRzlufC',
  '_$s9CryptoKit10Curve25519O7SigningO10PrivateKeyV9publicKeyAC06PublicG0Vvg',
  '_$s9CryptoKit10Curve25519O7SigningO10PrivateKeyV17rawRepresentation10Foundation4DataVvg',
  '_$s9CryptoKit10Curve25519O7SigningO10PrivateKeyV9signature3for10Foundation4DataVx_tKAF0G8ProtocolRzlF',
  '_$s9CryptoKit10Curve25519O7SigningO9PublicKeyV17rawRepresentationAEx_tKc10Foundation12DataProtocolRzlufC',
  '_$s9CryptoKit10Curve25519O7SigningO9PublicKeyV17rawRepresentation10Foundation4DataVvg',
  '_$s9CryptoKit10Curve25519O7SigningO9PublicKeyV16isValidSignature_3forSbx_q_t10Foundation12DataProtocolRzAiJR_r0_lF',

  // SharedSecret
  '_$s9CryptoKit12SharedSecretV20hkdfDerivedSymmetricKey5using4salt10sharedInfo15outputByteCountAA0fG0Vxm_q_q0_SitAA12HashFunctionRz10Foundation12DataProtocolR_AlMR0_r1_lF',
  '_$s9CryptoKit12SharedSecretV15withUnsafeBytesyxxSWKXEKlF',
])

export function isCryptoKitClass(name) {
  if (typeof name !== 'string' || !name.length) return false
  if (CRYPTOKIT_CLASSES.has(name)) return true
  if (name.startsWith('CryptoKit.') || name.startsWith('_TtC9CryptoKit') || name.startsWith('_TtV9CryptoKit')) {
    return true
  }
  return false
}

function writeOutOrRet(g, handle) {
  if (g.x(8)) g.put(g.x(8), handle)
  g.ret(handle)
}

function setSwiftError(g, code, description) {
  const err = g.object('NSError', { domain: 'CryptoKit.CryptoKitError', code, description })
  g.reg(21, BigInt(err))
  g.ret(0)
  return err
}

function clearSwiftError(g) {
  g.reg(21, 0n)
}

function extractGuestBytes(g, handle, optionalLen = null) {
  if (!handle) return new Uint8Array(0)
  const rec = g.objects.get(handle)
  if (rec) {
    const v = rec.value
    if (v instanceof Uint8Array) return v
    if (typeof v === 'string') return encoder.encode(v)
    if (v && typeof v === 'object') {
      if (v.bytes instanceof Uint8Array) return v.bytes
      if (v.rawRepresentation instanceof Uint8Array) return v.rawRepresentation
      if (v.combined instanceof Uint8Array) return v.combined
      if (v.data instanceof Uint8Array) return v.data
    }
    return new Uint8Array(0)
  }
  if (optionalLen != null) {
    const n = Number(optionalLen)
    if (Number.isSafeInteger(n) && n >= 0 && n <= MAX_CRYPTO_LEN) {
      return n === 0 ? new Uint8Array(0) : g.read(handle, n)
    }
  }
  // Check if handle points to a guest box holding a CryptoKit object handle
  try {
    const inner = g.ptr(handle)
    if (inner && g.objects.has(inner)) return extractGuestBytes(g, inner)
  } catch { /* ignore */ }
  return new Uint8Array(0)
}

function resolveSelfObj(g, fallbackReg = 0) {
  const selfReg = g.x(20)
  if (selfReg && g.objects.has(selfReg)) return selfReg
  if (selfReg) {
    try {
      const deref = g.ptr(selfReg)
      if (deref && g.objects.has(deref)) return deref
    } catch { /* ignore */ }
  }
  const fb = g.x(fallbackReg)
  if (fb && g.objects.has(fb)) return fb
  return 0
}

function resolveHashFromContext(g, name) {
  if (name.includes('6SHA512') || name.includes('SHA512')) return HASH_REGISTRY.sha512
  if (name.includes('6SHA384') || name.includes('SHA384')) return HASH_REGISTRY.sha384
  if (name.includes('6SHA256') || name.includes('SHA256')) return HASH_REGISTRY.sha256
  if (name.includes('4SHA1') || name.includes('SHA1')) return HASH_REGISTRY.sha1
  if (name.includes('3MD5') || name.includes('MD5')) return HASH_REGISTRY.md5

  // Inspect metatype passed in x20 or trailing register
  for (const regIdx of [20, 0, 1, 2, 3, 4, 5]) {
    const ptr = g.x(regIdx)
    if (!ptr) continue
    const typeName = g.typesByAddress?.get(ptr)?.name || g.objects.get(ptr)?.name || g.names?.get(ptr)
    if (typeof typeName === 'string') {
      if (typeName.includes('SHA512')) return HASH_REGISTRY.sha512
      if (typeName.includes('SHA384')) return HASH_REGISTRY.sha384
      if (typeName.includes('SHA256')) return HASH_REGISTRY.sha256
      if (typeName.includes('SHA1')) return HASH_REGISTRY.sha1
      if (typeName.includes('MD5')) return HASH_REGISTRY.md5
    }
  }
  return HASH_REGISTRY.sha256
}

function makeDigestObject(g, spec, bytes) {
  return g.object(spec.digestClass, {
    kind: 'digest',
    algorithm: spec.className,
    bytes: bytes.slice(),
    hex: bytesToHex(bytes),
  })
}

function makeSymmetricKeyObject(g, bytes) {
  const copy = bytes.slice()
  return g.object('SymmetricKey', {
    kind: 'symmetricKey',
    bytes: copy,
    bitCount: copy.length * 8,
  })
}

function makeSealedBoxObject(g, className, box) {
  return g.object(className, {
    kind: 'sealedBox',
    algorithm: className === 'AESGCMSealedBox' ? 'AES.GCM' : 'ChaChaPoly',
    nonce: box.nonce.slice(),
    ciphertext: box.ciphertext.slice(),
    tag: box.tag.slice(),
    combined: box.combined ? box.combined.slice() : null,
  })
}

function invokeWithUnsafeBytes(g, bytes, closurePtr, closureCtx = 0) {
  const buf = bytes.length ? g.alloc(bytes.length) : 0
  if (bytes.length) g.write(buf, bytes)
  if (!closurePtr) return 0n
  // Check if ObjC block or raw Swift function pointer
  const isObjCBlock = (() => {
    try {
      const isa = g.ptr(closurePtr)
      const sym = g.names?.get(isa)
      return typeof sym === 'string' && sym.startsWith('__NSConcrete')
    } catch { return false }
  })()
  if (isObjCBlock) {
    return invokeGuestBlock(g, closurePtr, buf, bytes.length)
  }
  return g.call(closurePtr, { 0: buf, 1: bytes.length, 20: closureCtx, 21: 0 })[0]
}

// ============================================================================
// 8. Swift Mangled Entrypoint Dispatch (`cryptoKitImport`)
// ============================================================================

export function cryptoKitImport(g, name) {
  if (typeof name !== 'string' || !name.startsWith('_$s9CryptoKit')) return false

  // Metadata accessors (*Ma)
  if (name.endsWith('Ma')) {
    const key = name.slice(13, -2)
    const meta = typeof g.frameworkType === 'function'
      ? g.frameworkType('CryptoKit.' + key, 0, 8)
      : g.alloc(64)
    g.ret(meta, 0)
    return true
  }

  // --- SymmetricKeySize ---
  if (name.includes('16SymmetricKeySizeV')) {
    if (name.includes('7bits128')) { g.ret(128); return true }
    if (name.includes('7bits192')) { g.ret(192); return true }
    if (name.includes('7bits256')) { g.ret(256); return true }
    if (name.includes('8bitCount') && (name.endsWith('cfC') || name.endsWith('cfc'))) {
      g.ret(Number(g.x(0)))
      return true
    }
    if (name.includes('8bitCount') && name.endsWith('vg')) {
      g.ret(Number(g.x(20) || g.x(0)))
      return true
    }
  }

  // --- SymmetricKey ---
  if (name.includes('12SymmetricKeyV')) {
    if (name.includes('4size') && (name.endsWith('cfC') || name.endsWith('cfc'))) {
      const rawSize = g.x(0)
      const sizeRec = g.objects.get(rawSize)?.value
      const bitCount = typeof sizeRec === 'number'
        ? sizeRec
        : (typeof sizeRec?.bitCount === 'number' ? sizeRec.bitCount : (rawSize || 256))
      const byteCount = Math.max(1, Math.ceil(bitCount / 8))
      writeOutOrRet(g, makeSymmetricKeyObject(g, randomBytes(byteCount)))
      return true
    }
    if (name.includes('4data') && (name.endsWith('cfC') || name.endsWith('cfc') || name.endsWith('ufC'))) {
      const bytes = extractGuestBytes(g, g.x(0), g.x(1) && !g.objects.has(g.x(0)) ? g.x(1) : null)
      writeOutOrRet(g, makeSymmetricKeyObject(g, bytes))
      return true
    }
    if (name.includes('8bitCount') && name.endsWith('vg')) {
      const obj = resolveSelfObj(g, 0)
      const key = g.objects.get(obj)?.value
      g.ret(key?.bitCount ?? (key?.bytes?.length ? key.bytes.length * 8 : 0))
      return true
    }
    if (name.includes('15withUnsafeBytes')) {
      const obj = resolveSelfObj(g, 0)
      const key = g.objects.get(obj)?.value
      const bytes = key?.bytes ?? new Uint8Array(0)
      const fn = g.x(0) === obj ? g.x(1) : g.x(0)
      const ctx = g.x(0) === obj ? g.x(2) : g.x(1)
      const res = invokeWithUnsafeBytes(g, bytes, fn, ctx)
      g.ret(res)
      return true
    }
  }

  // --- Hash Functions (SHA256 / SHA384 / SHA512 / Insecure.SHA1 / Insecure.MD5) ---
  if (
    name.includes('6SHA256V') ||
    name.includes('6SHA384V') ||
    name.includes('6SHA512V') ||
    name.includes('4SHA1V') ||
    name.includes('3MD5V') ||
    name.includes('12HashFunctionP')
  ) {
    const spec = resolveHashFromContext(g, name)

    // One-shot hash(data:)
    if (name.includes('4hash4data')) {
      const data = extractGuestBytes(g, g.x(0), g.x(1) && !g.objects.has(g.x(0)) ? g.x(1) : null)
      const digest = spec.fn(data)
      writeOutOrRet(g, makeDigestObject(g, spec, digest))
      return true
    }

    // Streaming init()
    if (name.endsWith('ycfC') || name.endsWith('ycfc')) {
      const hasher = g.object(spec.className, {
        kind: 'hasher',
        spec,
        state: spec.fn.create(),
        finalized: false,
      })
      writeOutOrRet(g, hasher)
      return true
    }

    // Streaming update(bufferPointer:)
    if (name.includes('6update13bufferPointer')) {
      const obj = resolveSelfObj(g, 0)
      const rec = g.objects.get(obj)?.value
      const ptr = g.x(0) === obj ? g.x(1) : g.x(0)
      const len = g.x(0) === obj ? g.x(2) : g.x(1)
      if (rec?.state && !rec.finalized && len > 0) {
        rec.state.update(g.read(ptr, Number(len)))
      }
      g.ret(0)
      return true
    }

    // Streaming update(data:)
    if (name.includes('6update4data') || name.includes('6update')) {
      const obj = resolveSelfObj(g, 0)
      const rec = g.objects.get(obj)?.value
      const dataArg = g.x(0) === obj ? g.x(1) : g.x(0)
      const data = extractGuestBytes(g, dataArg)
      if (rec?.state && !rec.finalized && data.length) {
        rec.state.update(data)
      }
      g.ret(0)
      return true
    }

    // Streaming finalize()
    if (name.includes('8finalize')) {
      const obj = resolveSelfObj(g, 0)
      const rec = g.objects.get(obj)?.value
      if (rec?.state) {
        const digest = rec.finalized ? rec.digest : rec.state.digest()
        rec.finalized = true
        rec.digest = digest
        writeOutOrRet(g, makeDigestObject(g, rec.spec || spec, digest))
      } else {
        writeOutOrRet(g, makeDigestObject(g, spec, spec.fn(new Uint8Array(0))))
      }
      return true
    }
  }

  // --- HMAC ---
  if (name.includes('4HMACV')) {
    const spec = resolveHashFromContext(g, name)

    if (name.includes('18authenticationCode')) {
      const data = extractGuestBytes(g, g.x(0))
      const key = extractGuestBytes(g, g.x(1))
      const mac = nobleHmac(spec.fn, key, data)
      const obj = g.object('HashedAuthenticationCode', {
        kind: 'hmac',
        algorithm: spec.className,
        bytes: mac.slice(),
        hex: bytesToHex(mac),
      })
      writeOutOrRet(g, obj)
      return true
    }

    if (name.includes('23isValidAuthenticationCode')) {
      const code = extractGuestBytes(g, g.x(0))
      const data = extractGuestBytes(g, g.x(1))
      const key = extractGuestBytes(g, g.x(2))
      const expected = nobleHmac(spec.fn, key, data)
      g.ret(constantTimeEqual(code, expected) ? 1 : 0)
      return true
    }

    // Streaming HMAC init(key:)
    if (name.includes('3key') && (name.endsWith('cfC') || name.endsWith('cfc'))) {
      const key = extractGuestBytes(g, g.x(0))
      const ctx = g.object('HMAC', {
        kind: 'hmacHasher',
        spec,
        state: nobleHmac.create(spec.fn, key),
        finalized: false,
      })
      writeOutOrRet(g, ctx)
      return true
    }

    if (name.includes('6update')) {
      const obj = resolveSelfObj(g, 0)
      const rec = g.objects.get(obj)?.value
      const dataArg = g.x(0) === obj ? g.x(1) : g.x(0)
      const data = extractGuestBytes(g, dataArg)
      if (rec?.state && !rec.finalized && data.length) rec.state.update(data)
      g.ret(0)
      return true
    }

    if (name.includes('8finalize')) {
      const obj = resolveSelfObj(g, 0)
      const rec = g.objects.get(obj)?.value
      const mac = rec?.state
        ? (rec.finalized ? rec.digest : (rec.finalized = true, rec.digest = rec.state.digest()))
        : new Uint8Array(spec.digestLen)
      const codeObj = g.object('HashedAuthenticationCode', {
        kind: 'hmac',
        algorithm: (rec?.spec || spec).className,
        bytes: mac.slice(),
        hex: bytesToHex(mac),
      })
      writeOutOrRet(g, codeObj)
      return true
    }
  }

  // --- HKDF ---
  if (name.includes('4HKDFV')) {
    const spec = resolveHashFromContext(g, name)

    if (name.includes('9deriveKey') && name.includes('4salt')) {
      const ikm = extractGuestBytes(g, g.x(0))
      const salt = g.x(1) ? extractGuestBytes(g, g.x(1)) : undefined
      const info = g.x(2) ? extractGuestBytes(g, g.x(2)) : undefined
      const outLen = Number(g.x(3))
      const derived = nobleHkdf(spec.fn, ikm, salt?.length ? salt : undefined, info?.length ? info : undefined, outLen)
      writeOutOrRet(g, makeSymmetricKeyObject(g, derived))
      return true
    }

    if (name.includes('9deriveKey')) {
      const ikm = extractGuestBytes(g, g.x(0))
      const info = g.x(1) ? extractGuestBytes(g, g.x(1)) : undefined
      const outLen = Number(g.x(2))
      const derived = nobleHkdf(spec.fn, ikm, undefined, info?.length ? info : undefined, outLen)
      writeOutOrRet(g, makeSymmetricKeyObject(g, derived))
      return true
    }

    if (name.includes('7extract')) {
      const ikm = extractGuestBytes(g, g.x(0))
      const salt = g.x(1) ? extractGuestBytes(g, g.x(1)) : undefined
      const prk = nobleHkdfExtract(spec.fn, ikm, salt?.length ? salt : undefined)
      const obj = g.object('HashedAuthenticationCode', {
        kind: 'hkdfPrk',
        algorithm: spec.className,
        bytes: prk.slice(),
        hex: bytesToHex(prk),
      })
      writeOutOrRet(g, obj)
      return true
    }

    if (name.includes('6expand')) {
      const prk = extractGuestBytes(g, g.x(0))
      const info = g.x(1) ? extractGuestBytes(g, g.x(1)) : undefined
      const outLen = Number(g.x(2))
      const okm = nobleHkdfExpand(spec.fn, prk, info?.length ? info : undefined, outLen)
      writeOutOrRet(g, makeSymmetricKeyObject(g, okm))
      return true
    }
  }

  // --- AES.GCM ---
  if (name.includes('3AESO3GCMO')) {
    if (name.includes('3GCMO4seal')) {
      clearSwiftError(g)
      try {
        const pt = extractGuestBytes(g, g.x(0))
        const key = extractGuestBytes(g, g.x(1))
        const nonceArg = g.x(2)
        const nonce = nonceArg ? extractGuestBytes(g, nonceArg) : null
        const aad = name.includes('14authenticating') && g.x(3) ? extractGuestBytes(g, g.x(3)) : null
        const sealed = aesGcmSeal(pt, key, nonce, aad)
        writeOutOrRet(g, makeSealedBoxObject(g, 'AESGCMSealedBox', sealed))
      } catch (err) {
        setSwiftError(g, 3, err.message)
      }
      return true
    }

    if (name.includes('3GCMO4open')) {
      clearSwiftError(g)
      try {
        const boxObj = g.objects.get(g.x(0))?.value
        const key = extractGuestBytes(g, g.x(1))
        const aad = name.includes('14authenticating') && g.x(2) ? extractGuestBytes(g, g.x(2)) : null
        const pt = aesGcmOpen(boxObj, key, aad)
        writeOutOrRet(g, g.object('NSData', pt))
      } catch (err) {
        setSwiftError(g, 4, err.message)
      }
      return true
    }

    if (name.includes('3GCMO5NonceV')) {
      clearSwiftError(g)
      if (name.includes('4data')) {
        const bytes = extractGuestBytes(g, g.x(0))
        if (bytes.length < 12) {
          setSwiftError(g, 1, 'AES.GCM.Nonce must be at least 12 bytes')
          return true
        }
        writeOutOrRet(g, g.object('AESGCMNonce', { kind: 'nonce', bytes: bytes.slice() }))
        return true
      }
      writeOutOrRet(g, g.object('AESGCMNonce', { kind: 'nonce', bytes: randomBytes(12) }))
      return true
    }

    if (name.includes('3GCMO9SealedBoxV')) {
      if (name.includes('8combined') && (name.endsWith('ufC') || name.endsWith('cfC'))) {
        clearSwiftError(g)
        const raw = extractGuestBytes(g, g.x(0))
        if (raw.length < 28) {
          setSwiftError(g, 2, 'AES.GCM.SealedBox combined data too short')
          return true
        }
        const box = {
          nonce: raw.slice(0, 12),
          ciphertext: raw.slice(12, raw.length - 16),
          tag: raw.slice(raw.length - 16),
          combined: raw.slice(),
        }
        writeOutOrRet(g, makeSealedBoxObject(g, 'AESGCMSealedBox', box))
        return true
      }
      if (name.includes('5nonce10ciphertext3tag')) {
        clearSwiftError(g)
        const nonce = extractGuestBytes(g, g.x(0))
        const ct = extractGuestBytes(g, g.x(1))
        const tag = extractGuestBytes(g, g.x(2))
        if (nonce.length === 0 || tag.length !== 16) {
          setSwiftError(g, 2, 'Invalid AES.GCM.SealedBox parameters')
          return true
        }
        const box = {
          nonce: nonce.slice(),
          ciphertext: ct.slice(),
          tag: tag.slice(),
          combined: nonce.length === 12 ? concatBytes(nonce, ct, tag) : null,
        }
        writeOutOrRet(g, makeSealedBoxObject(g, 'AESGCMSealedBox', box))
        return true
      }
      const obj = resolveSelfObj(g, 0)
      const box = g.objects.get(obj)?.value
      if (name.includes('5nonce') && name.endsWith('vg')) {
        writeOutOrRet(g, box ? g.object('AESGCMNonce', { kind: 'nonce', bytes: box.nonce.slice() }) : 0)
        return true
      }
      if (name.includes('10ciphertext') && name.endsWith('vg')) {
        writeOutOrRet(g, box ? g.object('NSData', box.ciphertext.slice()) : 0)
        return true
      }
      if (name.includes('3tag') && name.endsWith('vg')) {
        writeOutOrRet(g, box ? g.object('NSData', box.tag.slice()) : 0)
        return true
      }
      if (name.includes('8combined') && name.endsWith('vg')) {
        writeOutOrRet(g, box?.combined ? g.object('NSData', box.combined.slice()) : 0)
        return true
      }
    }
  }

  // --- ChaChaPoly ---
  if (name.includes('10ChaChaPolyO')) {
    if (name.includes('10ChaChaPolyO4seal')) {
      clearSwiftError(g)
      try {
        const pt = extractGuestBytes(g, g.x(0))
        const key = extractGuestBytes(g, g.x(1))
        const nonceArg = g.x(2)
        const nonce = nonceArg ? extractGuestBytes(g, nonceArg) : null
        const aad = name.includes('14authenticating') && g.x(3) ? extractGuestBytes(g, g.x(3)) : null
        const sealed = chachaPolySeal(pt, key, nonce, aad)
        writeOutOrRet(g, makeSealedBoxObject(g, 'ChaChaPolySealedBox', sealed))
      } catch (err) {
        setSwiftError(g, 3, err.message)
      }
      return true
    }

    if (name.includes('10ChaChaPolyO4open')) {
      clearSwiftError(g)
      try {
        const boxObj = g.objects.get(g.x(0))?.value
        const key = extractGuestBytes(g, g.x(1))
        const aad = name.includes('14authenticating') && g.x(2) ? extractGuestBytes(g, g.x(2)) : null
        const pt = chachaPolyOpen(boxObj, key, aad)
        writeOutOrRet(g, g.object('NSData', pt))
      } catch (err) {
        setSwiftError(g, 4, err.message)
      }
      return true
    }

    if (name.includes('10ChaChaPolyO5NonceV')) {
      clearSwiftError(g)
      if (name.includes('4data')) {
        const bytes = extractGuestBytes(g, g.x(0))
        if (bytes.length !== 12) {
          setSwiftError(g, 1, 'ChaChaPoly.Nonce must be 12 bytes')
          return true
        }
        writeOutOrRet(g, g.object('ChaChaPolyNonce', { kind: 'nonce', bytes: bytes.slice() }))
        return true
      }
      writeOutOrRet(g, g.object('ChaChaPolyNonce', { kind: 'nonce', bytes: randomBytes(12) }))
      return true
    }

    if (name.includes('10ChaChaPolyO9SealedBoxV')) {
      if (name.includes('8combined') && (name.endsWith('ufC') || name.endsWith('cfC'))) {
        clearSwiftError(g)
        const raw = extractGuestBytes(g, g.x(0))
        if (raw.length < 28) {
          setSwiftError(g, 2, 'ChaChaPoly.SealedBox combined data too short')
          return true
        }
        const box = {
          nonce: raw.slice(0, 12),
          ciphertext: raw.slice(12, raw.length - 16),
          tag: raw.slice(raw.length - 16),
          combined: raw.slice(),
        }
        writeOutOrRet(g, makeSealedBoxObject(g, 'ChaChaPolySealedBox', box))
        return true
      }
      if (name.includes('5nonce10ciphertext3tag')) {
        clearSwiftError(g)
        const nonce = extractGuestBytes(g, g.x(0))
        const ct = extractGuestBytes(g, g.x(1))
        const tag = extractGuestBytes(g, g.x(2))
        if (nonce.length !== 12 || tag.length !== 16) {
          setSwiftError(g, 2, 'Invalid ChaChaPoly.SealedBox parameters')
          return true
        }
        const box = {
          nonce: nonce.slice(),
          ciphertext: ct.slice(),
          tag: tag.slice(),
          combined: concatBytes(nonce, ct, tag),
        }
        writeOutOrRet(g, makeSealedBoxObject(g, 'ChaChaPolySealedBox', box))
        return true
      }
      const obj = resolveSelfObj(g, 0)
      const box = g.objects.get(obj)?.value
      if (name.includes('5nonce') && name.endsWith('vg')) {
        writeOutOrRet(g, box ? g.object('ChaChaPolyNonce', { kind: 'nonce', bytes: box.nonce.slice() }) : 0)
        return true
      }
      if (name.includes('10ciphertext') && name.endsWith('vg')) {
        writeOutOrRet(g, box ? g.object('NSData', box.ciphertext.slice()) : 0)
        return true
      }
      if (name.includes('3tag') && name.endsWith('vg')) {
        writeOutOrRet(g, box ? g.object('NSData', box.tag.slice()) : 0)
        return true
      }
      if (name.includes('8combined') && name.endsWith('vg')) {
        writeOutOrRet(g, box?.combined ? g.object('NSData', box.combined.slice()) : 0)
        return true
      }
    }
  }

  // --- Curve25519 KeyAgreement (X25519) ---
  if (name.includes('10Curve25519O12KeyAgreementO')) {
    if (name.includes('10PrivateKeyV')) {
      if (name.endsWith('ycfC') || name.endsWith('ycfc')) {
        const kp = x25519Keypair()
        writeOutOrRet(g, g.object('Curve25519KeyAgreementPrivateKey', {
          kind: 'x25519PrivateKey',
          rawRepresentation: kp.privateKey,
          publicKey: kp.publicKey,
        }))
        return true
      }
      if (name.includes('17rawRepresentation') && (name.endsWith('ufC') || name.endsWith('cfC'))) {
        clearSwiftError(g)
        try {
          const kp = x25519Keypair(extractGuestBytes(g, g.x(0)))
          writeOutOrRet(g, g.object('Curve25519KeyAgreementPrivateKey', {
            kind: 'x25519PrivateKey',
            rawRepresentation: kp.privateKey,
            publicKey: kp.publicKey,
          }))
        } catch (err) {
          setSwiftError(g, 1, err.message)
        }
        return true
      }
      const obj = resolveSelfObj(g, 0)
      const priv = g.objects.get(obj)?.value
      if (name.includes('9publicKey') && name.endsWith('vg')) {
        writeOutOrRet(g, priv ? g.object('Curve25519KeyAgreementPublicKey', {
          kind: 'x25519PublicKey',
          rawRepresentation: priv.publicKey.slice(),
        }) : 0)
        return true
      }
      if (name.includes('17rawRepresentation') && name.endsWith('vg')) {
        writeOutOrRet(g, priv ? g.object('NSData', priv.rawRepresentation.slice()) : 0)
        return true
      }
      if (name.includes('sharedSecretFrom')) {
        clearSwiftError(g)
        try {
          const peerArg = g.x(0) === obj ? g.x(1) : g.x(0)
          const peerBytes = extractGuestBytes(g, peerArg)
          const secret = x25519SharedSecret(priv.rawRepresentation, peerBytes)
          writeOutOrRet(g, g.object('SharedSecret', {
            kind: 'sharedSecret',
            bytes: secret,
          }))
        } catch (err) {
          setSwiftError(g, 4, err.message)
        }
        return true
      }
    }

    if (name.includes('9PublicKeyV')) {
      if (name.includes('17rawRepresentation') && (name.endsWith('ufC') || name.endsWith('cfC'))) {
        clearSwiftError(g)
        const raw = extractGuestBytes(g, g.x(0))
        if (raw.length !== 32) {
          setSwiftError(g, 1, 'X25519 public key must be 32 bytes')
          return true
        }
        writeOutOrRet(g, g.object('Curve25519KeyAgreementPublicKey', {
          kind: 'x25519PublicKey',
          rawRepresentation: raw.slice(),
        }))
        return true
      }
      if (name.includes('17rawRepresentation') && name.endsWith('vg')) {
        const obj = resolveSelfObj(g, 0)
        const pub = g.objects.get(obj)?.value
        writeOutOrRet(g, pub ? g.object('NSData', pub.rawRepresentation.slice()) : 0)
        return true
      }
    }
  }

  // --- Curve25519 Signing (Ed25519) ---
  if (name.includes('10Curve25519O7SigningO')) {
    if (name.includes('10PrivateKeyV')) {
      if (name.endsWith('ycfC') || name.endsWith('ycfc')) {
        const kp = ed25519Keypair()
        writeOutOrRet(g, g.object('Curve25519SigningPrivateKey', {
          kind: 'ed25519PrivateKey',
          rawRepresentation: kp.privateKey,
          publicKey: kp.publicKey,
        }))
        return true
      }
      if (name.includes('17rawRepresentation') && (name.endsWith('ufC') || name.endsWith('cfC'))) {
        clearSwiftError(g)
        try {
          const kp = ed25519Keypair(extractGuestBytes(g, g.x(0)))
          writeOutOrRet(g, g.object('Curve25519SigningPrivateKey', {
            kind: 'ed25519PrivateKey',
            rawRepresentation: kp.privateKey,
            publicKey: kp.publicKey,
          }))
        } catch (err) {
          setSwiftError(g, 1, err.message)
        }
        return true
      }
      const obj = resolveSelfObj(g, 0)
      const priv = g.objects.get(obj)?.value
      if (name.includes('9publicKey') && name.endsWith('vg')) {
        writeOutOrRet(g, priv ? g.object('Curve25519SigningPublicKey', {
          kind: 'ed25519PublicKey',
          rawRepresentation: priv.publicKey.slice(),
        }) : 0)
        return true
      }
      if (name.includes('17rawRepresentation') && name.endsWith('vg')) {
        writeOutOrRet(g, priv ? g.object('NSData', priv.rawRepresentation.slice()) : 0)
        return true
      }
      if (name.includes('9signature3for')) {
        clearSwiftError(g)
        try {
          const dataArg = g.x(0) === obj ? g.x(1) : g.x(0)
          const msg = extractGuestBytes(g, dataArg)
          const sig = ed25519Sign(msg, priv.rawRepresentation)
          writeOutOrRet(g, g.object('NSData', sig))
        } catch (err) {
          setSwiftError(g, 3, err.message)
        }
        return true
      }
    }

    if (name.includes('9PublicKeyV')) {
      if (name.includes('17rawRepresentation') && (name.endsWith('ufC') || name.endsWith('cfC'))) {
        clearSwiftError(g)
        const raw = extractGuestBytes(g, g.x(0))
        if (raw.length !== 32 || !edPointDecode(raw)) {
          setSwiftError(g, 1, 'Invalid Ed25519 public key')
          return true
        }
        writeOutOrRet(g, g.object('Curve25519SigningPublicKey', {
          kind: 'ed25519PublicKey',
          rawRepresentation: raw.slice(),
        }))
        return true
      }
      const obj = resolveSelfObj(g, 0)
      const pub = g.objects.get(obj)?.value
      if (name.includes('17rawRepresentation') && name.endsWith('vg')) {
        writeOutOrRet(g, pub ? g.object('NSData', pub.rawRepresentation.slice()) : 0)
        return true
      }
      if (name.includes('16isValidSignature')) {
        const sigArg = g.x(0) === obj ? g.x(1) : g.x(0)
        const dataArg = g.x(0) === obj ? g.x(2) : g.x(1)
        const sig = extractGuestBytes(g, sigArg)
        const msg = extractGuestBytes(g, dataArg)
        const ok = pub ? ed25519Verify(sig, msg, pub.rawRepresentation) : false
        g.ret(ok ? 1 : 0)
        return true
      }
    }
  }

  // --- SharedSecret ---
  if (name.includes('12SharedSecretV')) {
    const obj = resolveSelfObj(g, 0)
    const secret = g.objects.get(obj)?.value
    if (name.includes('20hkdfDerivedSymmetricKey')) {
      const spec = resolveHashFromContext(g, name)
      // Args: (hashType, salt, sharedInfo, outputByteCount) with self in x20
      const base = g.x(0) === obj ? 1 : 0
      const salt = g.x(base + 1) ? extractGuestBytes(g, g.x(base + 1)) : undefined
      const info = g.x(base + 2) ? extractGuestBytes(g, g.x(base + 2)) : undefined
      const outLen = Number(g.x(base + 3))
      const derived = nobleHkdf(spec.fn, secret?.bytes ?? new Uint8Array(0), salt?.length ? salt : undefined, info?.length ? info : undefined, outLen)
      writeOutOrRet(g, makeSymmetricKeyObject(g, derived))
      return true
    }
    if (name.includes('15withUnsafeBytes')) {
      const bytes = secret?.bytes ?? new Uint8Array(0)
      const fn = g.x(0) === obj ? g.x(1) : g.x(0)
      const ctx = g.x(0) === obj ? g.x(2) : g.x(1)
      const res = invokeWithUnsafeBytes(g, bytes, fn, ctx)
      g.ret(res)
      return true
    }
  }

  return false
}

// ============================================================================
// 9. Objective-C / Runtime Message Dispatch (`cryptoKitMessage`)
// ============================================================================

export function cryptoKitMessage(g, obj, selector) {
  const rec = g.objects.get(obj)
  const name = rec?.name || g.objName?.(obj) || ''
  if (!isCryptoKitClass(name)) return false
  const val = rec?.value

  // Digest / Key / Nonce / SharedSecret common selectors
  switch (selector) {
    case 'bitCount':
      g.ret(val?.bitCount ?? (val?.bytes?.length ? val.bytes.length * 8 : 0))
      return true
    case 'byteCount':
    case 'length':
    case 'count': {
      const b = val?.bytes || val?.rawRepresentation || val?.combined
      g.ret(b ? b.length : 0)
      return true
    }
    case 'data':
    case 'rawRepresentation': {
      const b = val?.rawRepresentation || val?.bytes || val?.combined
      g.ret(b ? g.object('NSData', b.slice()) : 0)
      return true
    }
    case 'description': {
      if (val?.hex) {
        g.ret(g.object('NSString', `${val.algorithm || name} digest: ${val.hex}`))
      } else {
        g.ret(g.object('NSString', `<${name}>`))
      }
      return true
    }
    case 'withUnsafeBytes:': {
      const b = val?.bytes || val?.rawRepresentation || new Uint8Array(0)
      const res = invokeWithUnsafeBytes(g, b, g.x(2))
      g.ret(res)
      return true
    }
    case 'nonce':
      g.ret(val?.nonce ? g.object('NSData', val.nonce.slice()) : 0)
      return true
    case 'ciphertext':
      g.ret(val?.ciphertext ? g.object('NSData', val.ciphertext.slice()) : 0)
      return true
    case 'tag':
      g.ret(val?.tag ? g.object('NSData', val.tag.slice()) : 0)
      return true
    case 'combined':
      g.ret(val?.combined ? g.object('NSData', val.combined.slice()) : 0)
      return true
    case 'publicKey': {
      if (val?.kind === 'x25519PrivateKey') {
        g.ret(g.object('Curve25519KeyAgreementPublicKey', {
          kind: 'x25519PublicKey',
          rawRepresentation: val.publicKey.slice(),
        }))
        return true
      }
      if (val?.kind === 'ed25519PrivateKey') {
        g.ret(g.object('Curve25519SigningPublicKey', {
          kind: 'ed25519PublicKey',
          rawRepresentation: val.publicKey.slice(),
        }))
        return true
      }
      g.ret(0)
      return true
    }
    case 'update:': {
      const data = extractGuestBytes(g, g.x(2))
      if (val?.state && !val.finalized && data.length) val.state.update(data)
      g.ret(0)
      return true
    }
    case 'finalize': {
      if (val?.kind === 'hasher' && val.state) {
        const digest = val.finalized ? val.digest : (val.finalized = true, val.digest = val.state.digest())
        g.ret(makeDigestObject(g, val.spec, digest))
        return true
      }
      if (val?.kind === 'hmacHasher' && val.state) {
        const mac = val.finalized ? val.digest : (val.finalized = true, val.digest = val.state.digest())
        g.ret(g.object('HashedAuthenticationCode', {
          kind: 'hmac',
          algorithm: val.spec.className,
          bytes: mac.slice(),
          hex: bytesToHex(mac),
        }))
        return true
      }
      g.ret(0)
      return true
    }
    case 'signatureFor:': {
      if (val?.kind === 'ed25519PrivateKey') {
        const sig = ed25519Sign(extractGuestBytes(g, g.x(2)), val.rawRepresentation)
        g.ret(g.object('NSData', sig))
        return true
      }
      g.ret(0)
      return true
    }
    case 'isValidSignature:for:': {
      if (val?.kind === 'ed25519PublicKey') {
        const ok = ed25519Verify(extractGuestBytes(g, g.x(2)), extractGuestBytes(g, g.x(3)), val.rawRepresentation)
        g.ret(ok ? 1 : 0)
        return true
      }
      g.ret(0)
      return true
    }
    case 'sharedSecretFromKeyAgreementWith:': {
      if (val?.kind === 'x25519PrivateKey') {
        try {
          const secret = x25519SharedSecret(val.rawRepresentation, extractGuestBytes(g, g.x(2)))
          g.ret(g.object('SharedSecret', { kind: 'sharedSecret', bytes: secret }))
        } catch {
          g.ret(0)
        }
        return true
      }
      g.ret(0)
      return true
    }
    case 'isEqual:': {
      const other = g.objects.get(g.x(2))?.value
      const a = val?.bytes || val?.rawRepresentation
      const b = other?.bytes || other?.rawRepresentation
      g.ret(a && b ? (constantTimeEqual(a, b) ? 1 : 0) : (obj === g.x(2) ? 1 : 0))
      return true
    }
  }

  return false
}
