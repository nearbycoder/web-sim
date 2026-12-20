import assert from 'node:assert/strict'
import { createCipheriv, createDecipheriv, generateKeyPairSync, sign, verify } from 'node:crypto'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import {
  aesGcmOpen, aesGcmSeal, chachaPolyOpen, chachaPolySeal,
  ed25519Keypair, ed25519Sign, ed25519Verify, x25519Keypair, x25519SharedSecret,
} from '../runtime/ios/cryptokit.mjs'

// Deliberately use unaligned views and nonzero offsets. Guest Data regions
// may live inside a larger memory allocation.
function view(size) {
  const bytes = new Uint8Array(size + 13).subarray(7, 7 + size)
  for (let i = 0; i < size; ++i) bytes[i] = i * 17 + 3
  return bytes
}

for (const [algorithm, seal, open, keyBytes] of [
  ['aes-128-gcm', aesGcmSeal, aesGcmOpen, 16],
  ['aes-192-gcm', aesGcmSeal, aesGcmOpen, 24],
  ['aes-256-gcm', aesGcmSeal, aesGcmOpen, 32],
  ['chacha20-poly1305', chachaPolySeal, chachaPolyOpen, 32],
]) {
  test(algorithm + ' keeps independent Swift SealedBox fields and interoperates with Node', () => {
    for (const size of [0, 1, 15, 16, 17, 257, 65537]) {
      const key = view(keyBytes), iv = view(12), message = view(size), associated = view(29)
      const nonce = Buffer.from(iv)
      const box = seal(message, key, nonce, associated)
      nonce.fill(0)
      assert.deepEqual(box.nonce, iv)
      const cipher = createCipheriv(algorithm, key, iv, { authTagLength: 16 })
      cipher.setAAD(associated)
      const sealed = Buffer.concat([iv, cipher.update(message), cipher.final(), cipher.getAuthTag()])
      assert.deepEqual(box.combined, Uint8Array.from(sealed))
      const packet = new DataView(sealed.buffer, sealed.byteOffset, sealed.byteLength)
      assert.deepEqual(open({ combined: packet }, key, associated), message)
      const decipher = createDecipheriv(algorithm, key, iv, { authTagLength: 16 })
      decipher.setAuthTag(box.tag)
      decipher.setAAD(associated)
      const result = Buffer.concat([decipher.update(box.ciphertext), decipher.final()])
      assert.deepEqual(Uint8Array.from(result), message)
      box.combined.fill(0)
      assert.deepEqual(open(box, key, associated), message)
      assert.throws(() => open({ ...box, tag: view(15) }, key, associated), /authenticationFailure/)
    }
  })
}

test('signed guest data is accepted in both directions with an independent Ed25519 provider', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const seed = Buffer.from(privateKey.export({format:'jwk'}).d, 'base64url')
  const pair = ed25519Keypair(seed)
  seed.fill(0)
  const message = view(1025)
  assert.equal(verify(null, message, publicKey, ed25519Sign(message, pair.privateKey)), true)
  assert.equal(ed25519Verify(sign(null, message, privateKey), message, pair.publicKey), true)
  assert.equal(ed25519Verify(view(63), message, pair.publicKey), false)
  assert.equal(ed25519Verify(view(64), message, view(31)), false)
})

test('X25519 retains an independent key copy and validates raw sizes', () => {
  const seed = Buffer.from(view(32)), a = x25519Keypair(seed), b = x25519Keypair()
  seed.fill(0)
  assert.deepEqual(a.privateKey, view(32))
  assert.deepEqual(x25519SharedSecret(a.privateKey, b.publicKey), x25519SharedSecret(b.privateKey, a.publicKey))
  assert.throws(() => x25519SharedSecret(a.privateKey, view(31)), /incorrectKeySize/)
})

test('implicit keys and nonces require a platform random source', t => {
  const desc = Object.getOwnPropertyDescriptor(globalThis, 'crypto')
  t.after(() => Object.defineProperty(globalThis, 'crypto', desc))
  Object.defineProperty(globalThis, 'crypto', { configurable:true, value:undefined })
  for (const generate of [x25519Keypair, ed25519Keypair, () => aesGcmSeal(view(8), view(16)),
    () => chachaPolySeal(view(8), view(32))]) {
    assert.throws(generate, /getRandomValues/)
  }
  assert.deepEqual(aesGcmOpen(aesGcmSeal(view(8), view(16), view(12)), view(16)), view(8))
})

test('the browser bundle uses worker globals and supports detached AES-GCM boxes', async () => {
  const { outputFiles } = await build({
    entryPoints: ['runtime/ios/cryptokit.mjs'], platform:'browser', format:'iife',
    globalName:'kit', target:'es2022', write:false, bundle:true, minify:true,
  })
  const realm = { crypto, TextEncoder, TextDecoder, atob, btoa }
  const result = runInNewContext(outputFiles[0].text + `
    const data = new Uint8Array([12, 24, 36])
    const key = crypto.getRandomValues(new Uint8Array(32))
    const box = kit.aesGcmSeal(data, key, crypto.getRandomValues(new Uint8Array(16)))
    const signing = kit.ed25519Keypair()
    const signature = kit.ed25519Sign(data, signing.privateKey)
    ;[box.combined, ...kit.aesGcmOpen(box, key),
      kit.ed25519Verify(signature, data, signing.publicKey),
      kit.chachaPolyOpen(kit.chachaPolySeal(data, key).combined, key).length]
  `, realm)
  assert.deepEqual(Array.from(result), [null, 12, 24, 36, true, 3])
})
