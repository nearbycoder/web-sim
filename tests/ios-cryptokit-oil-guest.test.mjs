import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadOil } from '../runtime/ios/oil.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { hmacSha384, sha512 } from '../runtime/ios/cryptokit.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

test('Foundation routes Swift CryptoKit imports and Objective-C messages through the same ARM64 objects', async t => {
  const oil = await loadOil(await readFile('public/ios.wasm'))
  const image = arm64Fixture(put => {
    // Swift closure returns the supplied context verbatim. An Objective-C
    // block receives the byte count in x2 after its implicit block argument.
    put(0x200, 0xaa1403e0, 0xd65f03c0) // mov x0, x20; ret
    put(0x220, 0xaa0203e0, 0xd65f03c0) // mov x0, x2; ret
  })
  const g = new Views(await MUnicorn(), image, { oil, online: false })
  t.after(() => g.close())
  const swift = (name, args) => Number(g.call(g.symbol('_$s9CryptoKit' + name), { 8: 0, 20: 0, 21: 0, ...args })[0])
  const send = (obj, sel, ...args) => Number(g.call(g.symbol('_objc_msgSend'), [obj, g.cstring(sel), ...args])[0])
  const value = obj => g.objects.get(obj)?.value
  const slot = g.alloc(8), out = g.alloc(8), ptr = g.alloc(16)
  const part = Uint8Array.of(1, 2, 3, 4), suffix = g.object('NSData', part.slice(2))
  g.write(ptr, part)
  const hasher = swift('6SHA512VACycfC', { 8: slot })
  assert.equal(g.ptr(slot), hasher)
  swift('6SHA512V6update13bufferPointerySW_tF', { 0: ptr, 1: 2, 20: slot })
  send(hasher, 'update:', suffix)
  const digest = swift('6SHA512V8finalizeAA0B6DigestVyF', { 8: out, 20: slot })
  assert.equal(g.ptr(out), digest)
  assert.equal(send(digest, 'byteCount'), 64)
  assert.deepEqual(value(send(digest, 'data')), sha512(part))
  assert.equal(send(digest, 'isEqual:', send(hasher, 'finalize')), 1)

  const key = swift('12SymmetricKeyV4dataACx_ts15ContiguousBytesRzlufC', { 0: ptr, 1: part.length, 8: slot })
  assert.equal(g.ptr(slot), key)
  assert.equal(send(key, 'bitCount'), 32)
  const ctx = swift('6SHA384VMa')
  const mac = swift('4HMACV3keyACyxGAA12SymmetricKeyV_tcfC', { 0: key, 5: ctx })
  send(mac, 'update:', suffix)
  assert.deepEqual(value(send(mac, 'finalize')).bytes, hmacSha384(part, part.subarray(2)))

  const block = g.alloc(32)
  g.put(block, g.symbol('__NSConcreteGlobalBlock'), 0, 0x100000220, 0)
  assert.equal(send(key, 'withUnsafeBytes:', block), part.length)
  assert.equal(swift('12SymmetricKeyV15withUnsafeBytesyxxSWKXEKlF', { 0: 0x100000200, 1: slot, 20: slot }), slot)
})
