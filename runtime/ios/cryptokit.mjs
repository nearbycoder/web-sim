import { gcm } from '@noble/ciphers/aes.js'
import { chacha20poly1305 } from '@noble/ciphers/chacha.js'
import { bytesToHex, concatBytes, equalBytes, randomBytes } from '@noble/ciphers/utils.js'
import { ed25519, x25519 } from '@noble/curves/ed25519.js'
import { p256, p384, p521 } from '@noble/curves/nist.js'
import { sha256 as nobleSha256, sha384 as nobleSha384, sha512 as nobleSha512 } from '@noble/hashes/sha2.js'
import { sha1 as nobleSha1, md5 as nobleMd5 } from '@noble/hashes/legacy.js'
import { hmac as nobleHmac } from '@noble/hashes/hmac.js'
import { hkdf as nobleHkdf, extract as nobleHkdfExtract, expand as nobleHkdfExpand } from '@noble/hashes/hkdf.js'
import { invokeGuestBlock } from './services.mjs'
import makeCryptoCore from '../wasm/crypto-core.mjs'

const encoder = new TextEncoder()
const MAX_CRYPTO_LEN = 16777216
const cryptoCore = makeCryptoCore({})
const NOBLE_HASHES = { sha1: nobleSha1, sha256: nobleSha256, sha384: nobleSha384, sha512: nobleSha512, md5: nobleMd5 }
const HASH_OUTPUT = { sha1: 20, sha256: 32, sha384: 48, sha512: 64, md5: 16 }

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

function coreHash(alg, bytes) {
  const outLen = HASH_OUTPUT[alg]
  const ws = cryptoCore.bytes
  const outOff = bytes.length
  const total = outOff + outLen
  if (!Number.isSafeInteger(total) || total > ws.length) return null
  ws.set(bytes, 0)
  try {
    const n = cryptoCore[alg](0, bytes.length, outOff)
    if (n !== outLen) return null
    return ws.slice(outOff, outOff + n)
  } finally {
    ws.fill(0, 0, total)
  }
}

function hashBytes(alg, bytes) {
  if (alg !== 'md5') {
    const result = coreHash(alg, bytes)
    if (result) return result
  }
  return NOBLE_HASHES[alg](bytes)
}

export function constantTimeEqual(a, b) {
  const left = toBytes(a), right = toBytes(b)
  const ws = cryptoCore.bytes
  const total = left.length + right.length
  if (!Number.isSafeInteger(total) || total > ws.length) return equalBytes(left, right)
  ws.set(left, 0)
  if (right.length) ws.set(right, left.length)
  try {
    return cryptoCore.ct_eq(0, left.length, left.length, right.length)
  } finally {
    ws.fill(0, 0, total)
  }
}

export function sha256(data) {
  return hashBytes('sha256', toBytes(data))
}

export function sha384(data) {
  return hashBytes('sha384', toBytes(data))
}

export function sha512(data) {
  return hashBytes('sha512', toBytes(data))
}

export function sha1(data) {
  return hashBytes('sha1', toBytes(data))
}

export function md5(data) {
  return nobleMd5(toBytes(data))
}

const HASH_REGISTRY = {
  sha256: { fn: sha256, nobleFn: nobleSha256, digestLen: 32, className: 'SHA256', digestClass: 'SHA256Digest', core: 'sha256' },
  sha384: { fn: sha384, nobleFn: nobleSha384, digestLen: 48, className: 'SHA384', digestClass: 'SHA384Digest', core: 'sha384' },
  sha512: { fn: sha512, nobleFn: nobleSha512, digestLen: 64, className: 'SHA512', digestClass: 'SHA512Digest', core: 'sha512' },
  sha1: { fn: sha1, nobleFn: nobleSha1, digestLen: 20, className: 'InsecureSHA1', digestClass: 'SHA1Digest', core: 'sha1' },
  md5: { fn: md5, nobleFn: nobleMd5, digestLen: 16, className: 'InsecureMD5', digestClass: 'MD5Digest', core: null },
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

function coreHmac(alg, key, data) {
  const outLen = HASH_OUTPUT[alg]
  const ws = cryptoCore.bytes
  const keyOff = 0, dataOff = key.length, outOff = dataOff + data.length
  const total = outOff + outLen
  if (!Number.isSafeInteger(total) || total > ws.length) return null
  ws.set(key, keyOff)
  if (data.length) ws.set(data, dataOff)
  try {
    const n = cryptoCore[`hmac_${alg}`](keyOff, key.length, dataOff, data.length, outOff)
    if (n !== outLen) return null
    return ws.slice(outOff, outOff + n)
  } finally {
    ws.fill(0, 0, total)
  }
}

function hmacWithSpec(spec, key, data) {
  const keyBytes = toBytes(key), dataBytes = toBytes(data)
  if (spec.core) {
    const result = coreHmac(spec.core, keyBytes, dataBytes)
    if (result) return result
  }
  return nobleHmac(spec.nobleFn, keyBytes, dataBytes)
}

export function hmacSha256(key, data) {
  return hmacWithSpec(HASH_REGISTRY.sha256, key, data)
}

export function hmacSha384(key, data) {
  return hmacWithSpec(HASH_REGISTRY.sha384, key, data)
}

export function hmacSha512(key, data) {
  return hmacWithSpec(HASH_REGISTRY.sha512, key, data)
}

export function hmacAuthCode(hashAlg, key, data) {
  return hmacWithSpec(resolveHashSpec(hashAlg), key, data)
}

export function hmacVerify(hashAlg, code, data, key) {
  const expected = hmacAuthCode(hashAlg, key, data)
  return constantTimeEqual(code, expected)
}

function hashWithSpec(spec, data) {
  const bytes = toBytes(data)
  const result = spec.core ? coreHash(spec.core, bytes) : null
  return result ?? spec.nobleFn(bytes)
}

function createHashState(spec, key) {
  const chunks = []
  let total = 0
  let finished = false
  const keyBytes = key ? Uint8Array.from(toBytes(key)) : null
  return {
    update(data) {
      if (finished) throw new Error('digest() was already called')
      const copy = Uint8Array.from(toBytes(data))
      chunks.push(copy)
      total += copy.length
      return this
    },
    digest() {
      if (finished) throw new Error('digest() was already called')
      finished = true
      const data = new Uint8Array(total)
      let offset = 0
      for (const chunk of chunks) {
        data.set(chunk, offset)
        offset += chunk.length
        chunk.fill(0)
      }
      chunks.length = 0
      try {
        return keyBytes ? hmacWithSpec(spec, keyBytes, data) : hashWithSpec(spec, data)
      } finally {
        data.fill(0)
        if (keyBytes) keyBytes.fill(0)
      }
    },
    destroy() {
      finished = true
      for (const chunk of chunks) chunk.fill(0)
      chunks.length = 0
      if (keyBytes) keyBytes.fill(0)
    },
  }
}

function coreHkdfExtract(ikm, salt) {
  const ws = cryptoCore.bytes
  const saltOff = ikm.length, outOff = saltOff + salt.length
  const total = outOff + 32
  if (!Number.isSafeInteger(total) || total > ws.length) return null
  if (ikm.length) ws.set(ikm, 0)
  if (salt.length) ws.set(salt, saltOff)
  try {
    const n = cryptoCore.hkdf_extract(0, ikm.length, saltOff, salt.length, outOff)
    if (n !== 32) return null
    return ws.slice(outOff, outOff + n)
  } finally {
    ws.fill(0, 0, total)
  }
}

function coreHkdfExpand(prk, info, length) {
  const ws = cryptoCore.bytes
  const infoOff = prk.length, outOff = infoOff + info.length
  const total = outOff + length
  if (!Number.isSafeInteger(total) || total > ws.length) return null
  ws.set(prk, 0)
  if (info.length) ws.set(info, infoOff)
  try {
    const n = cryptoCore.hkdf_expand(0, prk.length, infoOff, info.length, length, outOff)
    if (n !== length) return null
    return ws.slice(outOff, outOff + n)
  } finally {
    ws.fill(0, 0, total)
  }
}

function coreHkdfDeriveKey(ikm, salt, info, length) {
  const ws = cryptoCore.bytes
  const saltOff = ikm.length, infoOff = saltOff + salt.length, outOff = infoOff + info.length
  const total = outOff + length
  if (!Number.isSafeInteger(total) || total > ws.length) return null
  if (ikm.length) ws.set(ikm, 0)
  if (salt.length) ws.set(salt, saltOff)
  if (info.length) ws.set(info, infoOff)
  try {
    const n = cryptoCore.hkdf_sha256(0, ikm.length, saltOff, salt.length, infoOff, info.length, length, outOff)
    if (n !== length) return null
    return ws.slice(outOff, outOff + n)
  } finally {
    ws.fill(0, 0, total)
  }
}

function validHkdfLength(length, hashLen) {
  return typeof length === 'number' && Number.isSafeInteger(length) &&
    length >= 0 && length <= 255 * hashLen
}

export function hkdfExtract(ikm, salt, hashAlg = 'sha256') {
  const spec = resolveHashSpec(hashAlg)
  const ikmBytes = toBytes(ikm)
  const saltBytes = salt != null && salt.length ? toBytes(salt) : undefined
  if (spec.core === 'sha256') {
    const result = coreHkdfExtract(ikmBytes, saltBytes ?? new Uint8Array(0))
    if (result) return result
  }
  return nobleHkdfExtract(spec.nobleFn, ikmBytes, saltBytes)
}

export function hkdfExpand(prk, info, outputByteCount, hashAlg = 'sha256') {
  const spec = resolveHashSpec(hashAlg)
  const prkBytes = toBytes(prk)
  const infoBytes = info != null && info.length ? toBytes(info) : undefined
  if (spec.core === 'sha256' && validHkdfLength(outputByteCount, spec.digestLen) &&
      prkBytes.length >= spec.digestLen) {
    const result = coreHkdfExpand(prkBytes, infoBytes ?? new Uint8Array(0), outputByteCount)
    if (result) return result
  }
  return nobleHkdfExpand(spec.nobleFn, prkBytes, infoBytes, outputByteCount)
}

export function hkdfDeriveKey(ikm, salt, info, outputByteCount, hashAlg = 'sha256') {
  const spec = resolveHashSpec(hashAlg)
  const ikmBytes = toBytes(ikm)
  const saltBytes = salt != null && salt.length ? toBytes(salt) : undefined
  const infoBytes = info != null && info.length ? toBytes(info) : undefined
  if (spec.core === 'sha256' && validHkdfLength(outputByteCount, spec.digestLen)) {
    const result = coreHkdfDeriveKey(ikmBytes, saltBytes ?? new Uint8Array(0),
      infoBytes ?? new Uint8Array(0), outputByteCount)
    if (result) return result
  }
  return nobleHkdf(spec.nobleFn, ikmBytes, saltBytes, infoBytes, outputByteCount)
}

// The host provider accepts ciphertext followed by a 16-byte tag. CryptoKit
// exposes the fields separately, with an optional nonce-prefixed combined form.
function cipherKey(provider, key) {
  const bytes = toBytes(key)
  if (provider === gcm) {
    if (bytes.length !== 16 && bytes.length !== 24 && bytes.length !== 32) {
      throw new Error(`Invalid AES key length: ${bytes.length} bytes (expected 16, 24, or 32)`)
    }
  } else if (bytes.length !== 32) {
    throw new Error(`Invalid ChaChaPoly key length: ${bytes.length} bytes (expected 32)`)
  }
  return bytes
}

function coreSeal(provider, bytes, iv, aad, plaintext) {
  let name
  if (provider === gcm) {
    if (bytes.length !== 16 && bytes.length !== 32) return null
    name = `aes${bytes.length === 16 ? 128 : 256}_gcm_encrypt`
  } else {
    if (bytes.length !== 32 || iv.length !== 12) return null
    name = 'chacha20_poly1305_encrypt'
  }
  if (iv.length === 0) return null
  const ws = cryptoCore.bytes
  const keyOff = 0, nonceOff = bytes.length, aadOff = nonceOff + iv.length
  const ptOff = aadOff + aad.length, outOff = ptOff + plaintext.length
  const total = outOff + plaintext.length + 16
  if (!Number.isSafeInteger(total) || total > ws.length) return null
  ws.set(bytes, keyOff)
  ws.set(iv, nonceOff)
  if (aad.length) ws.set(aad, aadOff)
  if (plaintext.length) ws.set(plaintext, ptOff)
  try {
    const n = cryptoCore[name](keyOff, bytes.length, nonceOff, iv.length, aadOff, aad.length,
      ptOff, plaintext.length, outOff)
    if (n !== plaintext.length + 16) return null
    return {
      ciphertext: ws.slice(outOff, outOff + plaintext.length),
      tag: ws.slice(outOff + plaintext.length, outOff + n),
    }
  } finally {
    ws.fill(0, 0, total)
  }
}

function coreOpen(provider, bytes, iv, aad, ciphertext, tag) {
  let name
  if (provider === gcm) {
    if (bytes.length !== 16 && bytes.length !== 32) return null
    name = `aes${bytes.length === 16 ? 128 : 256}_gcm_decrypt`
  } else {
    if (bytes.length !== 32 || iv.length !== 12) return null
    name = 'chacha20_poly1305_decrypt'
  }
  if (iv.length === 0 || tag.length !== 16) return null
  const ws = cryptoCore.bytes
  const keyOff = 0, nonceOff = bytes.length, aadOff = nonceOff + iv.length
  const ctOff = aadOff + aad.length, tagOff = ctOff + ciphertext.length
  const outOff = tagOff + tag.length, total = outOff + ciphertext.length
  if (!Number.isSafeInteger(total) || total > ws.length) return null
  ws.set(bytes, keyOff)
  ws.set(iv, nonceOff)
  if (aad.length) ws.set(aad, aadOff)
  if (ciphertext.length) ws.set(ciphertext, ctOff)
  ws.set(tag, tagOff)
  try {
    const n = cryptoCore[name](keyOff, bytes.length, nonceOff, iv.length, aadOff, aad.length,
      ctOff, ciphertext.length, tagOff, tag.length, outOff)
    if (n < 0) return false
    if (n !== ciphertext.length) return null
    return ws.slice(outOff, outOff + n)
  } finally {
    ws.fill(0, 0, total)
  }
}

function authenticationFailure(provider, cause) {
  const name = provider === gcm ? 'AES-GCM' : 'ChaChaPoly'
  return new Error(`CryptoKitError.authenticationFailure: ${name} authentication tag mismatch`, { cause })
}

function seal(provider, plaintext, key, nonce, authenticating) {
  const bytes = cipherKey(provider, key)
  // Buffer.slice() can alias caller storage. Always own the returned nonce.
  const iv = nonce == null ? randomBytes(12) : Uint8Array.from(toBytes(nonce))
  if (provider === chacha20poly1305 && iv.length !== 12) {
    throw new Error(`Invalid ChaChaPoly nonce length: ${iv.length} bytes (expected 12)`)
  }
  const aad = toBytes(authenticating)
  const pt = toBytes(plaintext)
  const sealed = coreSeal(provider, bytes, iv, aad, pt)
  const output = sealed ? concatBytes(sealed.ciphertext, sealed.tag)
    : provider(bytes, iv, aad).encrypt(pt)
  const end = output.length - provider.tagLength
  return {
    nonce: iv, ciphertext: output.slice(0, end), tag: output.slice(end),
    combined: iv.length === 12 ? concatBytes(iv, output) : null,
  }
}

function open(provider, box, key, authenticating) {
  const bytes = cipherKey(provider, key)
  const aad = toBytes(authenticating)
  let iv, sealed
  if (box?.nonce != null && box.ciphertext != null && box.tag != null) {
    iv = toBytes(box.nonce)
    const tag = toBytes(box.tag)
    if (provider === chacha20poly1305 && (iv.length !== 12 || tag.length !== provider.tagLength)) {
      throw new Error('CryptoKitError.authenticationFailure: invalid ChaChaPoly nonce or tag length')
    }
    if (tag.length !== provider.tagLength) {
      throw new Error('CryptoKitError.authenticationFailure: invalid authentication tag length')
    }
    sealed = concatBytes(toBytes(box.ciphertext), tag)
  } else {
    if (!box || typeof box !== 'object') throw new Error('CryptoKitError.incorrectParameterSize: missing SealedBox')
    const combined = ArrayBuffer.isView(box) ? box : box.combined
    if (combined == null) throw new Error('CryptoKitError.incorrectParameterSize: malformed SealedBox')
    const raw = toBytes(combined)
    if (raw.length < 12 + provider.tagLength) {
      throw new Error('CryptoKitError.authenticationFailure: invalid combined SealedBox length')
    }
    iv = raw.subarray(0, 12)
    sealed = raw.subarray(12)
  }
  const tagOff = sealed.length - provider.tagLength
  const opened = coreOpen(provider, bytes, iv, aad, sealed.subarray(0, tagOff), sealed.subarray(tagOff))
  if (opened !== null) {
    if (opened === false) {
      const cause = new Error(provider === gcm ? 'aes-gcm: invalid tag' : 'invalid tag')
      throw authenticationFailure(provider, cause)
    }
    return opened
  }
  const cipher = provider(bytes, iv, aad)
  try {
    return cipher.decrypt(sealed)
  } catch (cause) {
    throw authenticationFailure(provider, cause)
  }
}

export function aesGcmSeal(plaintext, key, nonce = null, authenticating = null) {
  return seal(gcm, plaintext, key, nonce, authenticating)
}

export function aesGcmOpen(sealedBox, key, authenticating = null) {
  return open(gcm, sealedBox, key, authenticating)
}

export function chachaPolySeal(plaintext, key, nonce = null, authenticating = null) {
  return seal(chacha20poly1305, plaintext, key, nonce, authenticating)
}

export function chachaPolyOpen(sealedBox, key, authenticating = null) {
  return open(chacha20poly1305, sealedBox, key, authenticating)
}

function secretKey(key, name) {
  const bytes = toBytes(key)
  if (bytes.length !== 32) throw new Error(`CryptoKitError.incorrectKeySize: ${name} private key must be 32 bytes`)
  return bytes
}

function keypair(provider, name, key) {
  const privateKey = key == null ? randomBytes(32) : Uint8Array.from(secretKey(key, name))
  return { privateKey, publicKey: provider.getPublicKey(privateKey) }
}

export function x25519Keypair(privateKey = null) {
  return keypair(x25519, 'X25519', privateKey)
}

export function x25519SharedSecret(privateKey, publicKey) {
  const secret = toBytes(privateKey), peer = toBytes(publicKey)
  if (secret.length !== 32 || peer.length !== 32) {
    throw new Error('CryptoKitError.incorrectKeySize: X25519 keys must be 32 bytes')
  }
  try {
    return x25519.getSharedSecret(secret, peer)
  } catch (cause) {
    throw new Error('CryptoKitError.authenticationFailure: X25519 rejected invalid or all-zero shared secret', { cause })
  }
}

// Use the provider's strict public key and signature validation for CryptoKit.
function edPointDecode(bytes) {
  return ed25519.utils.isValidPublicKey(bytes, false)
}

export function ed25519Keypair(privateKey = null) {
  return keypair(ed25519, 'Ed25519', privateKey)
}

export function ed25519Sign(message, privateKey) {
  return ed25519.sign(toBytes(message), secretKey(privateKey, 'Ed25519'))
}

export function ed25519Verify(signature, message, publicKey) {
  const sig = toBytes(signature), pub = toBytes(publicKey)
  return sig.length === 64 && pub.length === 32 && ed25519.verify(sig, toBytes(message), pub, { zip215: false })
}

// ============================================================================
// 6. NIST P-256 (ECDSA Signing & ECDH KeyAgreement)
// ============================================================================

function p256SecretScalar(key) {
  const bytes = toBytes(key)
  if (bytes.length === 32) {
    if (!p256.utils.isValidSecretKey(bytes)) {
      throw new Error('CryptoKitError.invalidParameter: invalid P256 private key scalar')
    }
    return Uint8Array.from(bytes)
  }
  if (bytes.length === 97 && bytes[0] === 4) {
    const scalar = bytes.subarray(65, 97)
    if (!p256.utils.isValidSecretKey(scalar)) {
      throw new Error('CryptoKitError.invalidParameter: invalid P256 x963 private key scalar')
    }
    const expectedPub = p256.getPublicKey(scalar, false)
    if (!equalBytes(expectedPub, bytes.subarray(0, 65))) {
      throw new Error('CryptoKitError.invalidParameter: P256 x963 public key does not match private scalar')
    }
    return Uint8Array.from(scalar)
  }
  throw new Error(`CryptoKitError.incorrectKeySize: P256 private key must be 32 or 97 bytes (got ${bytes.length})`)
}

function p256NormalizePublicKey(input) {
  const bytes = toBytes(input)
  let candidate
  if (bytes.length === 64) {
    candidate = new Uint8Array(65)
    candidate[0] = 4
    candidate.set(bytes, 1)
  } else if (bytes.length === 65 && bytes[0] === 4) {
    candidate = bytes
  } else if (bytes.length === 33 && (bytes[0] === 2 || bytes[0] === 3)) {
    candidate = bytes
  } else if (bytes.length === 32) {
    candidate = new Uint8Array(33)
    candidate[0] = 2
    candidate.set(bytes, 1)
  } else {
    throw new Error(`CryptoKitError.incorrectKeySize: invalid P256 public key length (${bytes.length})`)
  }
  let point
  try {
    point = p256.Point.fromBytes(candidate)
    point.assertValidity()
  } catch (cause) {
    throw new Error('CryptoKitError.invalidParameter: invalid P256 public key point', { cause })
  }
  const x963 = point.toBytes(false)
  const compressed = point.toBytes(true)
  return {
    rawRepresentation: x963.slice(1),
    x963Representation: x963,
    compressedRepresentation: compressed,
  }
}

export function p256Keypair(privateKey = null) {
  const priv = privateKey == null ? p256.utils.randomSecretKey() : p256SecretScalar(privateKey)
  const x963PublicKey = p256.getPublicKey(priv, false)
  const compressedPublicKey = p256.getPublicKey(priv, true)
  const publicKey = x963PublicKey.slice(1)
  const x963PrivateKey = concatBytes(x963PublicKey, priv)
  return { privateKey: priv, publicKey, x963PublicKey, compressedPublicKey, x963PrivateKey }
}

export function p256PublicKey(publicKey) {
  return p256NormalizePublicKey(publicKey)
}

export function p256SignatureToDer(rawSignature) {
  const raw = toBytes(rawSignature)
  if (raw.length !== 64) {
    throw new Error(`CryptoKitError.incorrectParameterSize: P256 raw signature must be 64 bytes (got ${raw.length})`)
  }
  try {
    return p256.Signature.fromBytes(raw, 'compact').toBytes('der')
  } catch (cause) {
    throw new Error('CryptoKitError.invalidParameter: invalid P256 raw ECDSA signature', { cause })
  }
}

export function p256SignatureFromDer(derSignature) {
  const der = toBytes(derSignature)
  if (der.length < 8) {
    throw new Error('CryptoKitError.incorrectParameterSize: P256 DER signature too short')
  }
  try {
    return p256.Signature.fromBytes(der, 'der').toBytes('compact')
  } catch (cause) {
    throw new Error('CryptoKitError.invalidParameter: invalid P256 DER ECDSA signature', { cause })
  }
}

export function p256Sign(message, privateKey, options = {}) {
  const priv = p256SecretScalar(privateKey)
  const prehash = options?.prehash !== false
  const format = options?.format === 'der' ? 'der' : 'compact'
  return p256.sign(toBytes(message), priv, { prehash, format })
}

export function p256Verify(signature, message, publicKey, options = {}) {
  try {
    const rawSig = signature && typeof signature === 'object' && !(signature instanceof Uint8Array) && !ArrayBuffer.isView(signature)
      ? (signature.rawRepresentation ?? signature.derRepresentation)
      : signature
    const sigBytes = toBytes(rawSig)
    const pub = p256NormalizePublicKey(publicKey).x963Representation
    const prehash = options?.prehash !== false
    if (sigBytes.length === 64) {
      return p256.verify(sigBytes, toBytes(message), pub, { prehash, lowS: false, format: 'compact' })
    }
    if (sigBytes.length >= 8 && sigBytes[0] === 0x30) {
      return p256.verify(sigBytes, toBytes(message), pub, { prehash, lowS: false, format: 'der' })
    }
    return false
  } catch {
    return false
  }
}

export function p256SharedSecret(privateKey, publicKey) {
  const priv = p256SecretScalar(privateKey)
  const pub = p256NormalizePublicKey(publicKey).x963Representation
  try {
    // NIST SP 800-56A / Apple CryptoKit returns the 32-byte X coordinate.
    return p256.getSharedSecret(priv, pub).slice(1)
  } catch (cause) {
    throw new Error('CryptoKitError.authenticationFailure: P256 ECDH key agreement failed', { cause })
  }
}

// ============================================================================
// 6b. NIST P-384 (secp384r1) & P-521 (secp521r1) (ECDSA Signing & ECDH)
// ============================================================================

const NIST_CONFIG = {
  P384: {
    name: 'P384', curve: p384, fieldBytes: 48, rawPub: 96, x963Pub: 97,
    compressed: 49, x963Priv: 145, rawSig: 96,
  },
  P521: {
    name: 'P521', curve: p521, fieldBytes: 66, rawPub: 132, x963Pub: 133,
    compressed: 67, x963Priv: 199, rawSig: 132,
  },
}

function nistConfig(curveName) {
  const key = String(curveName).toUpperCase().replace(/[^A-Z0-9]/g, '')
  if (key === 'P384' || key === 'SECP384R1') return NIST_CONFIG.P384
  if (key === 'P521' || key === 'SECP521R1') return NIST_CONFIG.P521
  throw new Error(`CryptoKitError.invalidParameter: unsupported NIST curve ${curveName}`)
}

function nistSecretScalar(cfg, key) {
  const bytes = toBytes(key)
  if (bytes.length === cfg.fieldBytes) {
    if (!cfg.curve.utils.isValidSecretKey(bytes)) {
      throw new Error(`CryptoKitError.invalidParameter: invalid ${cfg.name} private key scalar`)
    }
    return Uint8Array.from(bytes)
  }
  if (bytes.length === cfg.x963Priv && bytes[0] === 4) {
    const scalar = bytes.subarray(cfg.x963Pub, cfg.x963Priv)
    if (!cfg.curve.utils.isValidSecretKey(scalar)) {
      throw new Error(`CryptoKitError.invalidParameter: invalid ${cfg.name} x963 private key scalar`)
    }
    const expectedPub = cfg.curve.getPublicKey(scalar, false)
    if (!equalBytes(expectedPub, bytes.subarray(0, cfg.x963Pub))) {
      throw new Error(`CryptoKitError.invalidParameter: ${cfg.name} x963 public key does not match private scalar`)
    }
    return Uint8Array.from(scalar)
  }
  throw new Error(`CryptoKitError.incorrectKeySize: ${cfg.name} private key must be ${cfg.fieldBytes} or ${cfg.x963Priv} bytes (got ${bytes.length})`)
}

function nistNormalizePublicKey(cfg, input) {
  const bytes = toBytes(input)
  let candidate
  if (bytes.length === cfg.rawPub) {
    candidate = new Uint8Array(cfg.x963Pub)
    candidate[0] = 4
    candidate.set(bytes, 1)
  } else if (bytes.length === cfg.x963Pub && bytes[0] === 4) {
    candidate = bytes
  } else if (bytes.length === cfg.compressed && (bytes[0] === 2 || bytes[0] === 3)) {
    candidate = bytes
  } else if (bytes.length === cfg.fieldBytes) {
    candidate = new Uint8Array(cfg.compressed)
    candidate[0] = 2
    candidate.set(bytes, 1)
  } else {
    throw new Error(`CryptoKitError.incorrectKeySize: invalid ${cfg.name} public key length (${bytes.length})`)
  }
  let point
  try {
    point = cfg.curve.Point.fromBytes(candidate)
    point.assertValidity()
  } catch (cause) {
    throw new Error(`CryptoKitError.invalidParameter: invalid ${cfg.name} public key point`, { cause })
  }
  const x963 = point.toBytes(false)
  const compressed = point.toBytes(true)
  return {
    rawRepresentation: x963.slice(1),
    x963Representation: x963,
    compressedRepresentation: compressed,
  }
}

export function nistKeypair(curveName, privateKey = null) {
  const cfg = nistConfig(curveName)
  const priv = privateKey == null ? cfg.curve.utils.randomSecretKey() : nistSecretScalar(cfg, privateKey)
  const x963PublicKey = cfg.curve.getPublicKey(priv, false)
  const compressedPublicKey = cfg.curve.getPublicKey(priv, true)
  const publicKey = x963PublicKey.slice(1)
  const x963PrivateKey = concatBytes(x963PublicKey, priv)
  return { privateKey: priv, publicKey, x963PublicKey, compressedPublicKey, x963PrivateKey }
}

export function nistPublicKey(curveName, publicKey) {
  return nistNormalizePublicKey(nistConfig(curveName), publicKey)
}

function nistSignatureToDerCfg(cfg, rawSignature) {
  const raw = toBytes(rawSignature)
  if (raw.length !== cfg.rawSig) {
    throw new Error(`CryptoKitError.incorrectParameterSize: ${cfg.name} raw signature must be ${cfg.rawSig} bytes (got ${raw.length})`)
  }
  try {
    return cfg.curve.Signature.fromBytes(raw, 'compact').toBytes('der')
  } catch (cause) {
    throw new Error(`CryptoKitError.invalidParameter: invalid ${cfg.name} raw ECDSA signature`, { cause })
  }
}

function nistSignatureFromDerCfg(cfg, derSignature) {
  const der = toBytes(derSignature)
  if (der.length < 8) {
    throw new Error(`CryptoKitError.incorrectParameterSize: ${cfg.name} DER signature too short`)
  }
  try {
    return cfg.curve.Signature.fromBytes(der, 'der').toBytes('compact')
  } catch (cause) {
    throw new Error(`CryptoKitError.invalidParameter: invalid ${cfg.name} DER ECDSA signature`, { cause })
  }
}

export function nistSignatureToDer(curveName, rawSignature) {
  return nistSignatureToDerCfg(nistConfig(curveName), rawSignature)
}

export function nistSignatureFromDer(curveName, derSignature) {
  return nistSignatureFromDerCfg(nistConfig(curveName), derSignature)
}

export function nistSign(curveName, message, privateKey, options = {}) {
  const cfg = nistConfig(curveName)
  const priv = nistSecretScalar(cfg, privateKey)
  const prehash = options?.prehash !== false
  const format = options?.format === 'der' ? 'der' : 'compact'
  return cfg.curve.sign(toBytes(message), priv, { prehash, format })
}

export function nistVerify(curveName, signature, message, publicKey, options = {}) {
  const cfg = nistConfig(curveName)
  try {
    const rawSig = signature && typeof signature === 'object' && !(signature instanceof Uint8Array) && !ArrayBuffer.isView(signature)
      ? (signature.rawRepresentation ?? signature.derRepresentation)
      : signature
    const sigBytes = toBytes(rawSig)
    const pub = nistNormalizePublicKey(cfg, publicKey).x963Representation
    const prehash = options?.prehash !== false
    if (sigBytes.length === cfg.rawSig) {
      return cfg.curve.verify(sigBytes, toBytes(message), pub, { prehash, lowS: false, format: 'compact' })
    }
    if (sigBytes.length >= 8 && sigBytes[0] === 0x30) {
      return cfg.curve.verify(sigBytes, toBytes(message), pub, { prehash, lowS: false, format: 'der' })
    }
    return false
  } catch {
    return false
  }
}

export function nistSharedSecret(curveName, privateKey, publicKey) {
  const cfg = nistConfig(curveName)
  const priv = nistSecretScalar(cfg, privateKey)
  const pub = nistNormalizePublicKey(cfg, publicKey).x963Representation
  try {
    return cfg.curve.getSharedSecret(priv, pub).slice(1, 1 + cfg.fieldBytes)
  } catch (cause) {
    throw new Error(`CryptoKitError.authenticationFailure: ${cfg.name} ECDH key agreement failed`, { cause })
  }
}

export function p384Keypair(privateKey = null) { return nistKeypair('P384', privateKey) }
export function p384PublicKey(publicKey) { return nistPublicKey('P384', publicKey) }
export function p384SharedSecret(privateKey, publicKey) { return nistSharedSecret('P384', privateKey, publicKey) }
export function p384Sign(message, privateKey, options = {}) { return nistSign('P384', message, privateKey, options) }
export function p384Verify(signature, message, publicKey, options = {}) { return nistVerify('P384', signature, message, publicKey, options) }
export function p384SignatureToDer(rawSignature) { return nistSignatureToDer('P384', rawSignature) }
export function p384SignatureFromDer(derSignature) { return nistSignatureFromDer('P384', derSignature) }

export function p521Keypair(privateKey = null) { return nistKeypair('P521', privateKey) }
export function p521PublicKey(publicKey) { return nistPublicKey('P521', publicKey) }
export function p521SharedSecret(privateKey, publicKey) { return nistSharedSecret('P521', privateKey, publicKey) }
export function p521Sign(message, privateKey, options = {}) { return nistSign('P521', message, privateKey, options) }
export function p521Verify(signature, message, publicKey, options = {}) { return nistVerify('P521', signature, message, publicKey, options) }
export function p521SignatureToDer(rawSignature) { return nistSignatureToDer('P521', rawSignature) }
export function p521SignatureFromDer(derSignature) { return nistSignatureFromDer('P521', derSignature) }

// ============================================================================
// 7. CryptoKit Guest Object Model & ABI Helpers
// ============================================================================

// Oil owns the Swift and Objective-C ABI. The adapters retain actual byte
// arrays, provider states and full-width return words in scoped references.
import { oilRefs } from '../oil-refs.mjs'
import makeCryptoKit from '../wasm/cryptokit.mjs'

const { refs, pin, call, value, access, methods } = oilRefs()

// Throwing Swift functions map provider failures to NSError in Oil. Keep
// exceptions local to each invocation, including reentrant guest callbacks.
function attempt(operation) {
  return (...args) => {
    try { return pin(operation(...args)) }
    catch (error) { return pin(error instanceof Error ? error : new Error(String(error))) }
  }
}

const kit = makeCryptoKit({
  ...access, ...methods,
  contains: (i, term) => typeof refs[i] === 'string' && refs[i].includes(term),
  ends: (i, term) => typeof refs[i] === 'string' && refs[i].endsWith(term),
  method: (i, name) => typeof refs[i]?.[name] === 'function',
  reg: (g, i) => pin(refs[g].x(i)),
  set_word: (g, i, word) => refs[g].reg(i, BigInt(refs[word] ?? 0)),
  record_of: (g, ptr) => refs[ptr] ? pin(refs[g].objects.get(refs[ptr])) : 0,
  deref(g, ptr) {
    try { return pin(refs[g].ptr(refs[ptr])) } catch { return 0 }
  },
  symbol_name: (g, ptr) => pin(refs[g].names?.get(refs[ptr])),
  type_name(g, ptr) {
    const guest = refs[g], p = refs[ptr]
    return pin(guest.typesByAddress?.get(p)?.name || guest.objects.get(p)?.name || guest.names?.get(p))
  },
  block: (g, fn, p, n) => pin(invokeGuestBlock(refs[g], refs[fn], refs[p], n)),
  closure: (g, fn, ctx, p, n) => pin(refs[g].call(refs[fn], { 0: refs[p], 1: n, 20: refs[ctx] ?? 0, 21: 0 })[0]),
  is_bytes: i => refs[i] instanceof Uint8Array,
  new_bytes: n => pin(new Uint8Array(n)),
  copy_bytes: i => pin(new Uint8Array(refs[i])),
  utf8: i => pin(encoder.encode(refs[i])),
  valid_count: i => Number.isSafeInteger(refs[i]) && refs[i] >= 0 && refs[i] <= MAX_CRYPTO_LEN,
  fail_range: message => { throw new RangeError(message) },
  unsigned: i => refs[i] > 0 ? refs[i] : 0,
  is_error: i => refs[i] instanceof Error,
  random_bytes: n => pin(randomBytes(n)),
  join_bytes: (a, b, c) => pin(concatBytes(refs[a], refs[b], refs[c])),
  hex: i => pin(bytesToHex(refs[i])),
  same_bytes: (a, b) => constantTimeEqual(refs[a], refs[b]),
  hash_spec: name => pin(HASH_REGISTRY[name]),
  hash_once: (spec, data) => pin(hashWithSpec(refs[spec], refs[data])),
  hash_state: (spec, key) => pin(createHashState(refs[spec], key ? refs[key] : null)),
  hmac: (spec, key, data) => pin(hmacWithSpec(refs[spec], refs[key], refs[data])),
  hkdf_extract: (s, ikm, salt) => pin(hkdfExtract(refs[ikm], refs[salt], refs[s].className)),
  hkdf_expand: (s, prk, info, n) => pin(hkdfExpand(refs[prk], refs[info], refs[n], refs[s].className)),
  hkdf_derive: (s, ikm, salt, info, n) => pin(hkdfDeriveKey(refs[ikm], refs[salt], refs[info], refs[n], refs[s].className)),
  seal: attempt((aes, data, key, nonce, aad) => (aes ? aesGcmSeal : chachaPolySeal)(refs[data], refs[key], refs[nonce], refs[aad])),
  open_box: attempt((aes, box, key, aad) => (aes ? aesGcmOpen : chachaPolyOpen)(refs[box], refs[key], refs[aad])),
  key_pair: attempt((signing, raw) => (signing ? ed25519Keypair : x25519Keypair)(refs[raw])),
  valid_point: raw => !!edPointDecode(refs[raw]),
  shared_secret: attempt((priv, pub) => x25519SharedSecret(refs[priv], refs[pub])),
  sign: attempt((data, priv) => ed25519Sign(refs[data], refs[priv])),
  verify: (sig, data, pub) => ed25519Verify(refs[sig], refs[data], refs[pub]),
  p256_key_pair: attempt(raw => p256Keypair(refs[raw])),
  p256_public_key: attempt(raw => p256PublicKey(refs[raw])),
  p256_shared_secret: attempt((priv, pub) => p256SharedSecret(refs[priv], refs[pub])),
  p256_sign: attempt((data, priv, prehash) => {
    const raw = p256Sign(refs[data], refs[priv], { prehash })
    return { rawRepresentation: raw, derRepresentation: p256SignatureToDer(raw) }
  }),
  p256_verify: (sig, data, pub, prehash) => p256Verify(refs[sig], refs[data], refs[pub], { prehash }),
  p256_sig_raw: attempt(raw => {
    const bytes = toBytes(refs[raw])
    const der = p256SignatureToDer(bytes)
    return { rawRepresentation: Uint8Array.from(bytes), derRepresentation: der }
  }),
  p256_sig_der: attempt(der => {
    const raw = p256SignatureFromDer(refs[der])
    return { rawRepresentation: raw, derRepresentation: p256SignatureToDer(raw) }
  }),
  nist_key_pair: attempt((curve, raw) => nistKeypair(refs[curve], refs[raw])),
  nist_public_key: attempt((curve, raw) => nistPublicKey(refs[curve], refs[raw])),
  nist_shared_secret: attempt((curve, priv, pub) => nistSharedSecret(refs[curve], refs[priv], refs[pub])),
  nist_sign: attempt((curve, data, priv, prehash) => {
    const raw = nistSign(refs[curve], refs[data], refs[priv], { prehash: refs[prehash] })
    return { rawRepresentation: raw, derRepresentation: nistSignatureToDer(refs[curve], raw) }
  }),
  nist_verify: (curve, sig, data, pub, prehash) => nistVerify(refs[curve], refs[sig], refs[data], refs[pub], { prehash: refs[prehash] }),
  nist_sig_raw: attempt((curve, raw) => {
    const bytes = toBytes(refs[raw])
    const der = nistSignatureToDer(refs[curve], bytes)
    return { rawRepresentation: Uint8Array.from(bytes), derRepresentation: der }
  }),
  nist_sig_der: attempt((curve, der) => {
    const raw = nistSignatureFromDer(refs[curve], refs[der])
    return { rawRepresentation: raw, derRepresentation: nistSignatureToDer(refs[curve], raw) }
  }),
})

const cryptoKitPrefix = '_$s9CryptoKit'
const cryptoKitClasses = new Set(value(kit.classes))
export const cryptoKitHostNames = new Set(value(kit.symbols))

// Foundation probes every framework on this hot path. Reject unrelated
// imports and classes without creating a reference frame.
export function isCryptoKitClass(name) {
  return typeof name === 'string' && (cryptoKitClasses.has(name) || name.startsWith('CryptoKit.') ||
    name.startsWith('_TtC9CryptoKit') || name.startsWith('_TtV9CryptoKit'))
}
export function cryptoKitImport(g, name) {
  return typeof name === 'string' && name.startsWith(cryptoKitPrefix) &&
    call(kit.swift_import, g, name.slice(cryptoKitPrefix.length))
}
export function cryptoKitMessage(g, obj, selector) {
  const record = g.objects.get(obj)
  const name = record?.name || g.objName?.(obj)
  return isCryptoKitClass(name) && typeof selector === 'string' && selector.length <= 128 &&
    call((guest, receiver, cls, v) => kit.message(guest, receiver, cls, v, selector), g, obj, name, record?.value)
}
