import { gcm } from '@noble/ciphers/aes.js'
import { chacha20poly1305 } from '@noble/ciphers/chacha.js'
import { bytesToHex, concatBytes, equalBytes, randomBytes } from '@noble/ciphers/utils.js'
import { ed25519, x25519 } from '@noble/curves/ed25519.js'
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

export function constantTimeEqual(a, b) {
  return equalBytes(toBytes(a), toBytes(b))
}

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

function seal(provider, plaintext, key, nonce, authenticating) {
  const bytes = cipherKey(provider, key)
  // Buffer.slice() can alias caller storage. Always own the returned nonce.
  const iv = nonce == null ? randomBytes(12) : Uint8Array.from(toBytes(nonce))
  if (provider === chacha20poly1305 && iv.length !== 12) {
    throw new Error(`Invalid ChaChaPoly nonce length: ${iv.length} bytes (expected 12)`)
  }
  const output = provider(bytes, iv, toBytes(authenticating)).encrypt(toBytes(plaintext))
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
  const cipher = provider(bytes, iv, aad)
  try {
    return cipher.decrypt(sealed)
  } catch (cause) {
    const name = provider === gcm ? 'AES-GCM' : 'ChaChaPoly'
    throw new Error(`CryptoKitError.authenticationFailure: ${name} authentication tag mismatch`, { cause })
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
  contains: (i, term) => refs[i].includes(term),
  ends: (i, term) => refs[i].endsWith(term),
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
  hash_once: (spec, data) => pin(refs[spec].fn(refs[data])),
  hash_state: (spec, key) => pin(key ? nobleHmac.create(refs[spec].fn, refs[key]) : refs[spec].fn.create()),
  hmac: (spec, key, data) => pin(nobleHmac(refs[spec].fn, refs[key], refs[data])),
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
