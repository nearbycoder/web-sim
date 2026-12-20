import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import nodeCrypto from 'node:crypto'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { Views } from '../runtime/ios/views.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'
import {
  cryptoKitImport,
  cryptoKitMessage,
  isCryptoKitClass,
  cryptoKitHostNames,
  sha256,
  sha384,
  sha512,
  sha1,
  md5,
  hmacSha256,
  hmacSha384,
  hmacSha512,
  hmacVerify,
  hkdfDeriveKey,
  hkdfExtract,
  hkdfExpand,
  aesGcmSeal,
  aesGcmOpen,
  chachaPolySeal,
  chachaPolyOpen,
  x25519Keypair,
  x25519SharedSecret,
  ed25519Keypair,
  ed25519Sign,
  ed25519Verify,
  constantTimeEqual,
} from '../runtime/ios/cryptokit.mjs'
import {
  networkImport,
  networkMessage,
  isNetworkClass,
  networkHostNames,
  notifyNetworkPathChange,
  cleanupNetwork,
  NW_PATH_STATUS,
  NW_INTERFACE_TYPE,
  NW_CONNECTION_STATE,
  NW_LISTENER_STATE,
  NW_BROWSER_STATE,
  NW_ENDPOINT_TYPE,
  NW_BROWSE_RESULT_CHANGE,
} from '../runtime/ios/network.mjs'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function hexToBytes(hex) {
  const clean = hex.replace(/\s+/g, '')
  assert.equal(clean.length % 2, 0)
  const out = new Uint8Array(clean.length / 2)
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

function bytesToHex(bytes) {
  let out = ''
  for (const b of bytes) out += b.toString(16).padStart(2, '0')
  return out
}

// ============================================================================
// ARM64 Guest Harness (Unicorn + Views subclass wiring CryptoKit & Network)
// ============================================================================

const uc = await MUnicorn()
const oil = await loadOil(await readFile('public/ios.wasm'))

// Helper guest ARM64 blocks/closures:
// 0x200: noop ret
// 0x220: ObjC block recorder: appends up to 4 args (x1..x4) into ring buffer at [x0+32] (array ptr)
//        and increments call count at [x0+40].
//        Layout of block struct (64 bytes):
//          +0: isa, +16: imp, +32: recordBufPtr (each entry = 32 bytes: arg1, arg2, arg3, arg4), +40: callCount
//   ldr x9, [x0, #40]       ; 0xf9401409 (count)
//   ldr x10, [x0, #32]      ; 0xf940100a (buf)
//   lsl x11, x9, #5         ; 0xd37be92b (count * 32)
//   add x10, x10, x11       ; 0x8b0b014a (entry ptr)
//   str x1, [x10, #0]       ; 0xf9000141
//   str x2, [x10, #8]       ; 0xf9000542
//   str x3, [x10, #16]      ; 0xf9000943
//   str x4, [x10, #24]      ; 0xf9000d44
//   add x9, x9, #1          ; 0x91000529
//   str x9, [x0, #40]       ; 0xf9001409
//   mov x0, #1              ; 0xd2800020 (return 1 for applier/enumerator blocks)
//   ret                     ; 0xd65f03c0
// 0x260: Swift withUnsafeBytes closure: reads first byte at [x0] and length in x1, returns (x1 << 8) | byte0
//   ldrb w9, [x0]           ; 0x39400009
//   lsl x10, x1, #8         ; 0xd378dc2a
//   orr x0, x10, x9         ; 0xaa090140
//   ret                     ; 0xd65f03c0
// 0x280: Swift closure recorder (args in x0..x3, ctx in x20 -> [x20]=buf, [x20+8]=count):
//   ldr x9, [x20, #8]       ; 0xf9400689
//   ldr x10, [x20, #0]      ; 0xf940028a
//   lsl x11, x9, #5         ; 0xd37be92b
//   add x10, x10, x11       ; 0x8b0b014a
//   str x0, [x10, #0]       ; 0xf9000140
//   str x1, [x10, #8]       ; 0xf9000541
//   str x2, [x10, #16]      ; 0xf9000942
//   str x3, [x10, #24]      ; 0xf9000d43
//   add x9, x9, #1          ; 0x91000529
//   str x9, [x20, #8]       ; 0xf9000689
//   ret                     ; 0xd65f03c0
const image = arm64Fixture(words => {
  words(0x200, 0xd65f03c0)
  words(
    0x220,
    0xf9401409,
    0xf940100a,
    0xd37be92b,
    0x8b0b014a,
    0xf9000141,
    0xf9000542,
    0xf9000943,
    0xf9000d44,
    0x91000529,
    0xf9001409,
    0xd2800020,
    0xd65f03c0,
  )
  words(
    0x260,
    0x39400009,
    0xd378dc2a,
    0xaa090140,
    0xd65f03c0,
  )
  words(
    0x280,
    0xf9400689,
    0xf940028a,
    0xd37be92b,
    0x8b0b014a,
    0xf9000140,
    0xf9000541,
    0xf9000942,
    0xf9000d43,
    0x91000529,
    0xf9000689,
    0xd65f03c0,
  )
})

const CODE_BASE = 0x100000000
const FN_BLOCK_RECORDER = CODE_BASE + 0x220
const FN_UNSAFE_BYTES = CODE_BASE + 0x260
const FN_SWIFT_RECORDER = CODE_BASE + 0x280

class CryptoNetworkGuest extends Views {
  dispatch(name) {
    if (cryptoKitImport(this, name)) return
    if (networkImport(this, name)) return
    return super.dispatch(name)
  }
  message(superclass = false, obj = superclass ? this.ptr(this.x(0)) : this.x(0), selector = this.string(this.x(1))) {
    if (obj) {
      const clsName = this.objName(obj)
      if (isCryptoKitClass(clsName) && cryptoKitMessage(this, obj, selector)) return
      if (isNetworkClass(clsName) && networkMessage(this, obj, selector)) return
    }
    return super.message(superclass, obj, selector)
  }
  close() {
    cleanupNetwork(this)
    super.close()
  }
}

function makeGuest(t, options = {}) {
  const g = new CryptoNetworkGuest(uc, image, { oil, ...options })
  t.after(() => g.close())
  return g
}

function makeRecorderBlock(g, maxEntries = 32) {
  const block = g.alloc(64)
  const buf = g.alloc(maxEntries * 32)
  g.put(block, g.symbol('__NSConcreteGlobalBlock'))
  g.put(block + 16, FN_BLOCK_RECORDER)
  g.put(block + 32, buf)
  g.put(block + 40, 0)
  return {
    ptr: block,
    count: () => Number(g.word(block + 40)),
    calls: () => {
      const n = Number(g.word(block + 40))
      const out = []
      for (let i = 0; i < n; i++) {
        const base = buf + i * 32
        out.push([
          Number(g.word(base)),
          Number(g.word(base + 8)),
          Number(g.word(base + 16)),
          Number(g.word(base + 24)),
        ])
      }
      return out
    },
  }
}

function makeSwiftClosureRecorder(g, maxEntries = 32) {
  const ctx = g.alloc(16)
  const buf = g.alloc(maxEntries * 32)
  g.put(ctx, buf)
  g.put(ctx + 8, 0)
  return {
    fn: FN_SWIFT_RECORDER,
    ctx,
    count: () => Number(g.word(ctx + 8)),
    calls: () => {
      const n = Number(g.word(ctx + 8))
      const out = []
      for (let i = 0; i < n; i++) {
        const base = buf + i * 32
        out.push([
          Number(g.word(base)),
          Number(g.word(base + 8)),
          Number(g.word(base + 16)),
          Number(g.word(base + 24)),
        ])
      }
      return out
    },
  }
}

function allocCStr(g, str) {
  const bytes = encoder.encode(str)
  const ptr = g.alloc(bytes.length + 1)
  const buf = new Uint8Array(bytes.length + 1)
  buf.set(bytes, 0)
  g.write(ptr, buf)
  return ptr
}

function callImport(g, name, regs = {}) {
  for (let i = 0; i <= 8; i++) g.reg(i, 0n)
  g.reg(20, 0n)
  g.reg(21, 0n)
  for (const [k, v] of Object.entries(regs)) {
    g.reg(Number(k), typeof v === 'bigint' ? v : BigInt(v))
  }
  g.dispatch(name)
  return { x0: g.x(0), x21: g.x(21) }
}

function drainWork(g) {
  let ran = 0
  while (g.workQueue.length && ran < 200) {
    const item = g.workQueue.shift()
    if (typeof item === 'function') item()
    else g.call(g.ptr(item + 16), { 0: item, 21: 0 })
    ran++
  }
  return ran
}

// ============================================================================
// PART 1: Browser Worker Safety (Zero node:* imports in runtime modules!)
// ============================================================================

test('runtime/ios/cryptokit.mjs and runtime/ios/network.mjs have zero node:* imports', async () => {
  for (const rel of ['runtime/ios/cryptokit.mjs', 'runtime/ios/network.mjs']) {
    const src = await readFile(rel, 'utf8')
    assert.doesNotMatch(src, /from\s+['"]node:/, `${rel} must not statically import node:*`)
    assert.doesNotMatch(src, /import\s*\(\s*['"]node:/, `${rel} must not dynamically import node:*`)
  }
  assert.ok(cryptoKitHostNames instanceof Set && cryptoKitHostNames.size > 30)
  assert.ok(networkHostNames instanceof Set && networkHostNames.size > 50)
})

// ============================================================================
// PART 2: AES-GCM Official NIST SP 800-38D Test Vectors & Tamper Rejection
// ============================================================================

test('AES.GCM matches official NIST SP 800-38D test vectors (AES-128/192/256 + non-12B IV)', () => {
  // NIST GCM Test Case 1: AES-128, empty PT, empty AAD, 12-byte zero IV
  {
    const key = hexToBytes('00000000000000000000000000000000')
    const iv = hexToBytes('000000000000000000000000')
    const box = aesGcmSeal(new Uint8Array(0), key, iv)
    assert.equal(bytesToHex(box.ciphertext), '')
    assert.equal(bytesToHex(box.tag), '58e2fccefa7e3061367f1d57a4e7455a')
    assert.equal(bytesToHex(aesGcmOpen(box, key)), '')
  }

  // NIST GCM Test Case 2: AES-128, 16-byte zero PT, 12-byte zero IV
  {
    const key = hexToBytes('00000000000000000000000000000000')
    const iv = hexToBytes('000000000000000000000000')
    const pt = hexToBytes('00000000000000000000000000000000')
    const box = aesGcmSeal(pt, key, iv)
    assert.equal(bytesToHex(box.ciphertext), '0388dace60b6a392f328c2b971b2fe78')
    assert.equal(bytesToHex(box.tag), 'ab6e47d42cec13bdf53a67b21257bddf')
    assert.deepEqual(aesGcmOpen(box.combined, key), pt)
  }

  // NIST GCM Test Case 4: AES-128, 60-byte PT + 20-byte AAD, 12-byte IV
  {
    const key = hexToBytes('feffe9928665731c6d6a8f9467308308')
    const iv = hexToBytes('cafebabefacedbaddecaf888')
    const pt = hexToBytes(
      'd9313225f88406e5a55909c5aff5269a' +
      '86a7a9531534f7da2e4c303d8a318a72' +
      '1c3c0c95956809532fcf0e2449a6b525' +
      'b16aedf5aa0de657ba637b39'
    )
    const aad = hexToBytes('feedfacedeadbeeffeedfacedeadbeefabaddad2')
    const box = aesGcmSeal(pt, key, iv, aad)
    assert.equal(
      bytesToHex(box.ciphertext),
      '42831ec2217774244b7221b784d0d49c' +
      'e3aa212f2c02a4e035c17e2329aca12e' +
      '21d514b25466931c7d8f6a5aac84aa05' +
      '1ba30b396a0aac973d58e091'
    )
    assert.equal(bytesToHex(box.tag), '5bc94fbc3221a5db94fae95ae7121a47')
    assert.deepEqual(aesGcmOpen(box, key, aad), pt)
  }

  // NIST GCM Test Case 5: AES-128, 8-byte IV (GHASH-derived J0)
  {
    const key = hexToBytes('feffe9928665731c6d6a8f9467308308')
    const iv = hexToBytes('cafebabefacedbad')
    const pt = hexToBytes(
      'd9313225f88406e5a55909c5aff5269a' +
      '86a7a9531534f7da2e4c303d8a318a72' +
      '1c3c0c95956809532fcf0e2449a6b525' +
      'b16aedf5aa0de657ba637b39'
    )
    const aad = hexToBytes('feedfacedeadbeeffeedfacedeadbeefabaddad2')
    const box = aesGcmSeal(pt, key, iv, aad)
    assert.equal(
      bytesToHex(box.ciphertext),
      '61353b4c2806934a777ff51fa22a4755' +
      '699b2a714fcdc6f83766e5f97b6c7423' +
      '73806900e49f24b22b097544d4896b42' +
      '4989b5e1ebac0f07c23f4598'
    )
    assert.equal(bytesToHex(box.tag), '3612d2e79e3b0785561be14aaca2fccb')
    assert.deepEqual(aesGcmOpen(box, key, aad), pt)
  }

  // NIST GCM Test Case 10: AES-192, 60-byte PT + 20-byte AAD
  {
    const key = hexToBytes('feffe9928665731c6d6a8f9467308308feffe9928665731c')
    const iv = hexToBytes('cafebabefacedbaddecaf888')
    const pt = hexToBytes(
      'd9313225f88406e5a55909c5aff5269a' +
      '86a7a9531534f7da2e4c303d8a318a72' +
      '1c3c0c95956809532fcf0e2449a6b525' +
      'b16aedf5aa0de657ba637b39'
    )
    const aad = hexToBytes('feedfacedeadbeeffeedfacedeadbeefabaddad2')
    const box = aesGcmSeal(pt, key, iv, aad)
    assert.equal(
      bytesToHex(box.ciphertext),
      '3980ca0b3c00e841eb06fac4872a2757' +
      '859e1ceaa6efd984628593b40ca1e19c' +
      '7d773d00c144c525ac619d18c84a3f47' +
      '18e2448b2fe324d9ccda2710'
    )
    assert.equal(bytesToHex(box.tag), '2519498e80f1478f37ba55bd6d27618c')
    assert.deepEqual(aesGcmOpen(box, key, aad), pt)
  }

  // NIST GCM Test Case 16: AES-256, 60-byte PT + 20-byte AAD
  {
    const key = hexToBytes('feffe9928665731c6d6a8f9467308308feffe9928665731c6d6a8f9467308308')
    const iv = hexToBytes('cafebabefacedbaddecaf888')
    const pt = hexToBytes(
      'd9313225f88406e5a55909c5aff5269a' +
      '86a7a9531534f7da2e4c303d8a318a72' +
      '1c3c0c95956809532fcf0e2449a6b525' +
      'b16aedf5aa0de657ba637b39'
    )
    const aad = hexToBytes('feedfacedeadbeeffeedfacedeadbeefabaddad2')
    const box = aesGcmSeal(pt, key, iv, aad)
    assert.equal(
      bytesToHex(box.ciphertext),
      '522dc1f099567d07f47f37a32a84427d' +
      '643a8cdcbfe5c0c97598a2bd2555d1aa' +
      '8cb08e48590dbb3da7b08b1056828838' +
      'c5f61e6393ba7a0abcc9f662'
    )
    assert.equal(bytesToHex(box.tag), '76fc6ece0f4e1768cddf8853bb2d551b')
    assert.deepEqual(aesGcmOpen(box, key, aad), pt)
  }

  // Cross-check random AES-256-GCM against Node's OpenSSL crypto
  {
    const key = nodeCrypto.randomBytes(32)
    const iv = nodeCrypto.randomBytes(12)
    const pt = encoder.encode('Cross-verify pure-JS AES-256-GCM with Node OpenSSL!')
    const aad = encoder.encode('header-v1')
    const ours = aesGcmSeal(pt, key, iv, aad)
    const cipher = nodeCrypto.createCipheriv('aes-256-gcm', key, iv)
    cipher.setAAD(aad)
    const expectedCt = Buffer.concat([cipher.update(pt), cipher.final()])
    const expectedTag = cipher.getAuthTag()
    assert.deepEqual(ours.ciphertext, new Uint8Array(expectedCt))
    assert.deepEqual(ours.tag, new Uint8Array(expectedTag))
  }
})

test('AES.GCM rejects 1-bit tamper in tag, ciphertext, AAD, or wrong key', () => {
  const key = hexToBytes('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f')
  const aad = encoder.encode('auth-data')
  const pt = encoder.encode('Top secret CryptoKit message')
  const box = aesGcmSeal(pt, key, null, aad)
  assert.equal(box.nonce.length, 12)
  assert.equal(box.tag.length, 16)
  assert.deepEqual(aesGcmOpen(box, key, aad), pt)

  // 1-bit flip in tag
  const badTag = box.tag.slice()
  badTag[0] ^= 0x01
  assert.throws(() => aesGcmOpen({ ...box, tag: badTag }, key, aad), /authenticationFailure/)

  // 1-bit flip in ciphertext
  const badCt = box.ciphertext.slice()
  badCt[badCt.length - 1] ^= 0x80
  assert.throws(() => aesGcmOpen({ ...box, ciphertext: badCt }, key, aad), /authenticationFailure/)

  // 1-bit flip in AAD
  const badAad = aad.slice()
  badAad[2] ^= 0x04
  assert.throws(() => aesGcmOpen(box, key, badAad), /authenticationFailure/)

  // Wrong key
  const wrongKey = key.slice()
  wrongKey[31] ^= 0x01
  assert.throws(() => aesGcmOpen(box, wrongKey, aad), /authenticationFailure/)
})

// ============================================================================
// PART 3: ChaChaPoly Official RFC 8439 Test Vector & Tamper Rejection
// ============================================================================

test('ChaChaPoly matches official RFC 8439 §2.8.2 test vector and rejects tampering', () => {
  const key = hexToBytes('808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f')
  const nonce = hexToBytes('070000004041424344454647')
  const aad = hexToBytes('50515253c0c1c2c3c4c5c6c7')
  const pt = encoder.encode("Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it.")

  const expectedCt =
    'd31a8d34648e60db7b86afbc53ef7ec2' +
    'a4aded51296e08fea9e2b5a736ee62d6' +
    '3dbea45e8ca9671282fafb69da92728b' +
    '1a71de0a9e060b2905d6a5b67ecd3b36' +
    '92ddbd7f2d778b8c9803aee328091b58' +
    'fab324e4fad675945585808b4831d7bc' +
    '3ff4def08e4b7a9de576d26586cec64b' +
    '6116'
  const expectedTag = '1ae10b594f09e26a7e902ecbd0600691'

  const box = chachaPolySeal(pt, key, nonce, aad)
  assert.equal(bytesToHex(box.ciphertext), expectedCt)
  assert.equal(bytesToHex(box.tag), expectedTag)
  assert.deepEqual(chachaPolyOpen(box, key, aad), pt)
  assert.deepEqual(chachaPolyOpen(box.combined, key, aad), pt)

  // Tamper checks (1-bit tag, ciphertext, AAD flip)
  const badTag = box.tag.slice(); badTag[15] ^= 0x01
  assert.throws(() => chachaPolyOpen({ ...box, tag: badTag }, key, aad), /authenticationFailure/)

  const badCt = box.ciphertext.slice(); badCt[10] ^= 0x02
  assert.throws(() => chachaPolyOpen({ ...box, ciphertext: badCt }, key, aad), /authenticationFailure/)

  const badAad = aad.slice(); badAad[0] ^= 0x10
  assert.throws(() => chachaPolyOpen(box, key, badAad), /authenticationFailure/)
})

// ============================================================================
// PART 4: HKDF-SHA256 Official RFC 5869 Test Vectors
// ============================================================================

test('HKDF-SHA256 matches official RFC 5869 Test Cases 1, 2, and 3', () => {
  // RFC 5869 Test Case 1
  {
    const ikm = hexToBytes('0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b')
    const salt = hexToBytes('000102030405060708090a0b0c')
    const info = hexToBytes('f0f1f2f3f4f5f6f7f8f9')
    const prk = hkdfExtract(ikm, salt, 'sha256')
    assert.equal(bytesToHex(prk), '077709362c2e32df0ddc3f0dc47bba6390b6c73bb50f9c3122ec844ad7c2b3e5')
    const okm = hkdfDeriveKey(ikm, salt, info, 42, 'sha256')
    assert.equal(
      bytesToHex(okm),
      '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865'
    )
    assert.deepEqual(hkdfExpand(prk, info, 42, 'sha256'), okm)
  }

  // RFC 5869 Test Case 2 (longer inputs/outputs, 82 bytes)
  {
    const ikm = hexToBytes(
      '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f' +
      '202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f' +
      '404142434445464748494a4b4c4d4e4f'
    )
    const salt = hexToBytes(
      '606162636465666768696a6b6c6d6e6f707172737475767778797a7b7c7d7e7f' +
      '808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f' +
      'a0a1a2a3a4a5a6a7a8a9aaabacadaeaf'
    )
    const info = hexToBytes(
      'b0b1b2b3b4b5b6b7b8b9babbbcbdbebfc0c1c2c3c4c5c6c7c8c9cacbcccdcecf' +
      'd0d1d2d3d4d5d6d7d8d9dadbdcdddedfe0e1e2e3e4e5e6e7e8e9eaebecedeeef' +
      'f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff'
    )
    const okm = hkdfDeriveKey(ikm, salt, info, 82, 'sha256')
    assert.equal(
      bytesToHex(okm),
      'b11e398dc80327a1c8e7f78c596a49344f012eda2d4efad8a050cc4c19afa97c' +
      '59045a99cac7827271cb41c65e590e09da3275600c2f09b8367793a9aca3db71' +
      'cc30c58179ec3e87c14c01d5c1f3434f1d87'
    )
  }

  // RFC 5869 Test Case 3 (zero-length salt & info)
  {
    const ikm = hexToBytes('0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b')
    const okm = hkdfDeriveKey(ikm, new Uint8Array(0), new Uint8Array(0), 42, 'sha256')
    assert.equal(
      bytesToHex(okm),
      '8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d9d201395faa4b61a96c8'
    )
  }
})

// ============================================================================
// PART 5: Curve25519 X25519 (RFC 7748) & Ed25519 (RFC 8032) Official Vectors
// ============================================================================

test('Curve25519 X25519 matches official RFC 7748 §6.1 Diffie-Hellman test vector', () => {
  const alicePriv = hexToBytes('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a')
  const alicePubExpected = '8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a'
  const bobPriv = hexToBytes('5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb')
  const bobPubExpected = 'de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f'
  const sharedExpected = '4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742'

  const alice = x25519Keypair(alicePriv)
  const bob = x25519Keypair(bobPriv)
  assert.equal(bytesToHex(alice.publicKey), alicePubExpected)
  assert.equal(bytesToHex(bob.publicKey), bobPubExpected)

  const sharedA = x25519SharedSecret(alice.privateKey, bob.publicKey)
  const sharedB = x25519SharedSecret(bob.privateKey, alice.publicKey)
  assert.equal(bytesToHex(sharedA), sharedExpected)
  assert.deepEqual(sharedA, sharedB)

  // Low-order all-zero public key must be rejected
  assert.throws(() => x25519SharedSecret(alice.privateKey, new Uint8Array(32)), /all-zero/)
})

test('Curve25519 Ed25519 matches official RFC 8032 §7.1 test vectors 1, 2, 3', () => {
  // RFC 8032 TEST 1 (empty message)
  {
    const seed = hexToBytes('9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60')
    const pubExpected = 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a'
    const sigExpected =
      'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e06522490155' +
      '5fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b'
    const kp = ed25519Keypair(seed)
    assert.equal(bytesToHex(kp.publicKey), pubExpected)
    const sig = ed25519Sign(new Uint8Array(0), kp.privateKey)
    assert.equal(bytesToHex(sig), sigExpected)
    assert.equal(ed25519Verify(sig, new Uint8Array(0), kp.publicKey), true)

    // Tampered signature / message / key must fail verification
    const badSig = sig.slice(); badSig[0] ^= 0x01
    assert.equal(ed25519Verify(badSig, new Uint8Array(0), kp.publicKey), false)
    assert.equal(ed25519Verify(sig, new Uint8Array([0x00]), kp.publicKey), false)
  }

  // RFC 8032 TEST 2 (1-byte message 0x72)
  {
    const seed = hexToBytes('4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb')
    const pubExpected = '3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c'
    const msg = hexToBytes('72')
    const sigExpected =
      '92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da' +
      '085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00'
    const kp = ed25519Keypair(seed)
    assert.equal(bytesToHex(kp.publicKey), pubExpected)
    const sig = ed25519Sign(msg, kp.privateKey)
    assert.equal(bytesToHex(sig), sigExpected)
    assert.equal(ed25519Verify(sig, msg, kp.publicKey), true)
  }

  // RFC 8032 TEST 3 (2-byte message 0xaf82)
  {
    const seed = hexToBytes('c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7')
    const pubExpected = 'fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025'
    const msg = hexToBytes('af82')
    const sigExpected =
      '6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac' +
      '18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a'
    const kp = ed25519Keypair(seed)
    assert.equal(bytesToHex(kp.publicKey), pubExpected)
    const sig = ed25519Sign(msg, kp.privateKey)
    assert.equal(bytesToHex(sig), sigExpected)
    assert.equal(ed25519Verify(sig, msg, kp.publicKey), true)
  }
})

// ============================================================================
// PART 6: SHA / HMAC / SymmetricKey / Swift Mangled CryptoKit in ARM64 Guest
// ============================================================================

test('SHA256/384/512/SHA1/MD5, HMAC, SymmetricKey & Swift mangled _$s9CryptoKit* runtime', t => {
  const g = makeGuest(t)

  // Direct pure-JS hash & HMAC verification
  assert.equal(bytesToHex(sha256('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  assert.equal(bytesToHex(sha384('abc')).slice(0, 16), 'cb00753f45a35e8b')
  assert.equal(bytesToHex(sha512('abc')).slice(0, 16), 'ddaf35a193617aba')
  assert.equal(bytesToHex(sha1('abc')), 'a9993e364706816aba3e25717850c26c9cd0d89d')
  assert.equal(bytesToHex(md5('abc')), '900150983cd24fb0d6963f7d28e17f72')
  const mac256 = hmacSha256('key', 'The quick brown fox jumps over the lazy dog')
  assert.equal(bytesToHex(mac256), 'f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8')
  assert.equal(hmacVerify('sha256', mac256, 'The quick brown fox jumps over the lazy dog', 'key'), true)
  assert.equal(hmacVerify('sha256', mac256, 'tampered', 'key'), false)
  assert.equal(hmacSha384('k', 'm').length, 48)
  assert.equal(hmacSha512('k', 'm').length, 64)
  assert.equal(constantTimeEqual(mac256, mac256.slice()), true)

  // 1. Swift mangled SHA256 one-shot + streaming
  const msgObj = g.object('NSData', encoder.encode('hello world'))
  const oneShot = callImport(g, '_$s9CryptoKit6SHA256V4hash4dataAA0B6DigestVx_t10Foundation12DataProtocolRzlFZ', { 0: msgObj })
  assert.equal(g.objects.get(oneShot.x0).value.hex, bytesToHex(sha256('hello world')))

  const hasher = callImport(g, '_$s9CryptoKit6SHA256VACycfC')
  const part1 = g.object('NSData', encoder.encode('hello '))
  const part2 = g.object('NSData', encoder.encode('world'))
  callImport(g, '_$s9CryptoKit6SHA256V6update4datayx_t10Foundation12DataProtocolRzlF', { 20: hasher.x0, 0: part1 })
  callImport(g, '_$s9CryptoKit6SHA256V6update4datayx_t10Foundation12DataProtocolRzlF', { 20: hasher.x0, 0: part2 })
  const streamed = callImport(g, '_$s9CryptoKit6SHA256V8finalizeAA0B6DigestVyF', { 20: hasher.x0 })
  assert.equal(g.objects.get(streamed.x0).value.hex, bytesToHex(sha256('hello world')))

  // 2. SymmetricKey init(size: .bits256), bitCount, withUnsafeBytes
  const size256 = callImport(g, '_$s9CryptoKit16SymmetricKeySizeV7bits256ACvgZ').x0
  assert.equal(size256, 256)
  const symKey = callImport(g, '_$s9CryptoKit12SymmetricKeyV4sizeAcA0bC4SizeV_tcfC', { 0: size256 }).x0
  const bitCount = callImport(g, '_$s9CryptoKit12SymmetricKeyV8bitCountSivg', { 20: symKey }).x0
  assert.equal(bitCount, 256)

  const fixedKeyData = g.object('NSData', new Uint8Array([0x42, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]))
  const fixedKey = callImport(g, '_$s9CryptoKit12SymmetricKeyV4dataACx_ts15ContiguousBytesRzlufC', { 0: fixedKeyData }).x0
  const unsafeRes = callImport(g, '_$s9CryptoKit12SymmetricKeyV15withUnsafeBytesyxxSWKXEKlF', {
    20: fixedKey,
    0: FN_UNSAFE_BYTES,
    1: 0,
  }).x0
  assert.equal(unsafeRes, (16 << 8) | 0x42)

  // 3. Swift mangled HMAC<SHA256> authenticationCode + isValidAuthenticationCode
  const macObj = callImport(
    g,
    '_$s9CryptoKit4HMACV18authenticationCode3for5usingAA020HashedAuthenticationD0VyxGqd___AA12SymmetricKeyVt10Foundation12DataProtocolRd__lFZ',
    { 0: msgObj, 1: symKey },
  ).x0
  const valid = callImport(
    g,
    '_$s9CryptoKit4HMACV23isValidAuthenticationCode_14authenticating5usingSbqd___qd_0_AA12SymmetricKeyVt10Foundation12DataProtocolRd__AjKRd_0_lFZ',
    { 0: macObj, 1: msgObj, 2: symKey },
  ).x0
  assert.equal(valid, 1)
  const invalid = callImport(
    g,
    '_$s9CryptoKit4HMACV23isValidAuthenticationCode_14authenticating5usingSbqd___qd_0_AA12SymmetricKeyVt10Foundation12DataProtocolRd__AjKRd_0_lFZ',
    { 0: macObj, 1: part1, 2: symKey },
  ).x0
  assert.equal(invalid, 0)

  // 4. Swift mangled AES.GCM seal + open + tamper error in x21
  const ptObj = g.object('NSData', encoder.encode('Swift AES.GCM payload'))
  const aadObj = g.object('NSData', encoder.encode('aad-meta'))
  const sealed = callImport(
    g,
    '_$s9CryptoKit3AESO3GCMO4seal_5using5nonce14authenticatingAC9SealedBoxVx_AA12SymmetricKeyVAC5NonceVSgq_tK10Foundation12DataProtocolRzAmNR_r0_lFZ',
    { 0: ptObj, 1: symKey, 2: 0, 3: aadObj },
  )
  assert.equal(sealed.x21, 0)
  const opened = callImport(
    g,
    '_$s9CryptoKit3AESO3GCMO4open_5using14authenticating10Foundation4DataVAC9SealedBoxV_AA12SymmetricKeyVxtKAF0G8ProtocolRzlFZ',
    { 0: sealed.x0, 1: symKey, 2: aadObj },
  )
  assert.equal(opened.x21, 0)
  assert.equal(decoder.decode(g.objects.get(opened.x0).value), 'Swift AES.GCM payload')

  // Wrong AAD must set Swift error register x21
  const badAadObj = g.object('NSData', encoder.encode('wrong-aad'))
  const failedOpen = callImport(
    g,
    '_$s9CryptoKit3AESO3GCMO4open_5using14authenticating10Foundation4DataVAC9SealedBoxV_AA12SymmetricKeyVxtKAF0G8ProtocolRzlFZ',
    { 0: sealed.x0, 1: symKey, 2: badAadObj },
  )
  assert.notEqual(failedOpen.x21, 0)

  // 5. Swift mangled ChaChaPoly seal + open
  const cpSealed = callImport(
    g,
    '_$s9CryptoKit10ChaChaPolyO4seal_5using5nonceAC9SealedBoxVx_AA12SymmetricKeyVAC5NonceVSgtK10Foundation12DataProtocolRzlFZ',
    { 0: ptObj, 1: symKey, 2: 0 },
  )
  assert.equal(cpSealed.x21, 0)
  const cpOpened = callImport(
    g,
    '_$s9CryptoKit10ChaChaPolyO4open_5using10Foundation4DataVAC9SealedBoxV_AA12SymmetricKeyVtKFZ',
    { 0: cpSealed.x0, 1: symKey },
  )
  assert.equal(cpOpened.x21, 0)
  assert.equal(decoder.decode(g.objects.get(cpOpened.x0).value), 'Swift AES.GCM payload')

  // 6. Swift mangled Curve25519 KeyAgreement + SharedSecret HKDF + Ed25519 Signing
  const kaA = callImport(g, '_$s9CryptoKit10Curve25519O12KeyAgreementO10PrivateKeyVAEycfC').x0
  const kaB = callImport(g, '_$s9CryptoKit10Curve25519O12KeyAgreementO10PrivateKeyVAEycfC').x0
  const pubA = callImport(g, '_$s9CryptoKit10Curve25519O12KeyAgreementO10PrivateKeyV9publicKeyAC06PublicG0Vvg', { 20: kaA }).x0
  const pubB = callImport(g, '_$s9CryptoKit10Curve25519O12KeyAgreementO10PrivateKeyV9publicKeyAC06PublicG0Vvg', { 20: kaB }).x0
  const secAB = callImport(g, '_$s9CryptoKit10Curve25519O12KeyAgreementO10PrivateKeyV015sharedSecretFromdE04withAA06SharedH0VAC06PublicG0V_tKF', { 20: kaA, 0: pubB })
  const secBA = callImport(g, '_$s9CryptoKit10Curve25519O12KeyAgreementO10PrivateKeyV015sharedSecretFromdE04withAA06SharedH0VAC06PublicG0V_tKF', { 20: kaB, 0: pubA })
  assert.equal(secAB.x21, 0)
  assert.deepEqual(g.objects.get(secAB.x0).value.bytes, g.objects.get(secBA.x0).value.bytes)

  const signPriv = callImport(g, '_$s9CryptoKit10Curve25519O7SigningO10PrivateKeyVAEycfC').x0
  const signPub = callImport(g, '_$s9CryptoKit10Curve25519O7SigningO10PrivateKeyV9publicKeyAC06PublicG0Vvg', { 20: signPriv }).x0
  const sigObj = callImport(g, '_$s9CryptoKit10Curve25519O7SigningO10PrivateKeyV9signature3for10Foundation4DataVx_tKAF0G8ProtocolRzlF', { 20: signPriv, 0: ptObj })
  assert.equal(sigObj.x21, 0)
  assert.equal(g.objects.get(sigObj.x0).value.length, 64)
  const verified = callImport(g, '_$s9CryptoKit10Curve25519O7SigningO9PublicKeyV16isValidSignature_3forSbx_q_t10Foundation12DataProtocolRzAiJR_r0_lF', { 20: signPub, 0: sigObj.x0, 1: ptObj }).x0
  assert.equal(verified, 1)
  const verifiedBad = callImport(g, '_$s9CryptoKit10Curve25519O7SigningO9PublicKeyV16isValidSignature_3forSbx_q_t10Foundation12DataProtocolRzAiJR_r0_lF', { 20: signPub, 0: sigObj.x0, 1: part1 }).x0
  assert.equal(verifiedBad, 0)
})

// ============================================================================
// PART 7: Network.framework — NWPathMonitor Online <-> Offline Transitions
// ============================================================================

test('NWPathMonitor tracks online/offline/cellular/airplane transitions and notifies handlers', t => {
  const g = makeGuest(t, { online: true })
  const monitor = callImport(g, '_nw_path_monitor_create').x0
  const updateBlock = makeRecorderBlock(g)
  const cancelBlock = makeRecorderBlock(g)

  callImport(g, '_nw_path_monitor_set_update_handler', { 0: monitor, 1: updateBlock.ptr })
  callImport(g, '_nw_path_monitor_set_cancel_handler', { 0: monitor, 1: cancelBlock.ptr })
  callImport(g, '_nw_path_monitor_set_queue', { 0: monitor, 1: 0 })
  callImport(g, '_nw_path_monitor_start', { 0: monitor })
  drainWork(g)

  assert.equal(updateBlock.count(), 1)
  const initialPath = updateBlock.calls()[0][0]
  assert.equal(callImport(g, '_nw_path_get_status', { 0: initialPath }).x0, NW_PATH_STATUS.satisfied)
  assert.equal(callImport(g, '_nw_path_uses_interface_type', { 0: initialPath, 1: NW_INTERFACE_TYPE.wifi }).x0, 1)
  assert.equal(callImport(g, '_nw_path_uses_interface_type', { 0: initialPath, 1: NW_INTERFACE_TYPE.cellular }).x0, 0)
  assert.equal(callImport(g, '_nw_path_is_expensive', { 0: initialPath }).x0, 0)
  assert.equal(callImport(g, '_nw_path_is_constrained', { 0: initialPath }).x0, 0)
  assert.equal(callImport(g, '_nw_path_supports_ipv4', { 0: initialPath }).x0, 1)
  assert.equal(callImport(g, '_nw_path_supports_ipv6', { 0: initialPath }).x0, 1)
  assert.equal(callImport(g, '_nw_path_supports_dns', { 0: initialPath }).x0, 1)

  // Transition offline
  assert.equal(notifyNetworkPathChange(g, { online: false }), 1)
  drainWork(g)
  assert.equal(updateBlock.count(), 2)
  const offlinePath = updateBlock.calls()[1][0]
  assert.equal(callImport(g, '_nw_path_get_status', { 0: offlinePath }).x0, NW_PATH_STATUS.unsatisfied)
  assert.equal(callImport(g, '_nw_path_supports_dns', { 0: offlinePath }).x0, 0)
  assert.equal(callImport(g, '_nw_path_uses_interface_type', { 0: offlinePath, 1: NW_INTERFACE_TYPE.wifi }).x0, 0)

  // Transition online on cellular + low data mode (constrained + expensive)
  assert.equal(notifyNetworkPathChange(g, { online: true, interfaceType: 'cellular', constrained: true }), 1)
  drainWork(g)
  assert.equal(updateBlock.count(), 3)
  const cellPath = updateBlock.calls()[2][0]
  assert.equal(callImport(g, '_nw_path_get_status', { 0: cellPath }).x0, NW_PATH_STATUS.satisfied)
  assert.equal(callImport(g, '_nw_path_uses_interface_type', { 0: cellPath, 1: NW_INTERFACE_TYPE.cellular }).x0, 1)
  assert.equal(callImport(g, '_nw_path_is_expensive', { 0: cellPath }).x0, 1)
  assert.equal(callImport(g, '_nw_path_is_constrained', { 0: cellPath }).x0, 1)

  // Airplane mode overrides online -> unsatisfied
  assert.equal(notifyNetworkPathChange(g, { airplane: true }), 1)
  drainWork(g)
  assert.equal(updateBlock.count(), 4)
  const airplanePath = updateBlock.calls()[3][0]
  assert.equal(callImport(g, '_nw_path_get_status', { 0: airplanePath }).x0, NW_PATH_STATUS.unsatisfied)

  // Cancel stops future notifications and triggers cancel handler
  callImport(g, '_nw_path_monitor_cancel', { 0: monitor })
  drainWork(g)
  assert.equal(cancelBlock.count(), 1)
  assert.equal(notifyNetworkPathChange(g, { online: true, airplane: false }), 0)
  drainWork(g)
  assert.equal(updateBlock.count(), 4)
})

// ============================================================================
// PART 8: NWListener + NWConnection Loopback Send/Receive & Lifecycle
// ============================================================================

test('NWListener + NWConnection loopback pairing supports bidirectional send/receive and lifecycle', t => {
  const g = makeGuest(t, { online: true })

  // Parameters & Endpoint
  const params = callImport(g, '_nw_parameters_create_secure_tcp', { 0: 0xffffffffffffffffn, 1: 0 }).x0
  callImport(g, '_nw_parameters_set_include_peer_to_peer', { 0: params, 1: 1 })
  assert.equal(callImport(g, '_nw_parameters_get_include_peer_to_peer', { 0: params }).x0, 1)

  // Start NWListener on ephemeral port
  const listener = callImport(g, '_nw_listener_create', { 0: params }).x0
  const listenerStateBlock = makeRecorderBlock(g)
  const newConnBlock = makeRecorderBlock(g)
  callImport(g, '_nw_listener_set_state_changed_handler', { 0: listener, 1: listenerStateBlock.ptr })
  callImport(g, '_nw_listener_set_new_connection_handler', { 0: listener, 1: newConnBlock.ptr })
  callImport(g, '_nw_listener_start', { 0: listener })
  drainWork(g)

  assert.equal(listenerStateBlock.count(), 1)
  assert.equal(listenerStateBlock.calls()[0][0], NW_LISTENER_STATE.ready)
  const port = callImport(g, '_nw_listener_get_port', { 0: listener }).x0
  assert.ok(port >= 49152 && port <= 65535)

  // Create host endpoint and client NWConnection
  const hostPtr = allocCStr(g, '127.0.0.1')
  const portPtr = allocCStr(g, String(port))
  const endpoint = callImport(g, '_nw_endpoint_create_host', { 0: hostPtr, 1: portPtr }).x0
  assert.equal(callImport(g, '_nw_endpoint_get_type', { 0: endpoint }).x0, NW_ENDPOINT_TYPE.host)
  assert.equal(g.string(callImport(g, '_nw_endpoint_get_hostname', { 0: endpoint }).x0), '127.0.0.1')
  assert.equal(callImport(g, '_nw_endpoint_get_port', { 0: endpoint }).x0, port)

  const clientConn = callImport(g, '_nw_connection_create', { 0: endpoint, 1: params }).x0
  const clientStateBlock = makeRecorderBlock(g)
  callImport(g, '_nw_connection_set_state_changed_handler', { 0: clientConn, 1: clientStateBlock.ptr })
  callImport(g, '_nw_connection_start', { 0: clientConn })
  drainWork(g)

  // Client transitions preparing -> ready; listener accepts serverConn
  assert.deepEqual(clientStateBlock.calls().map(c => c[0]), [NW_CONNECTION_STATE.preparing, NW_CONNECTION_STATE.ready])
  assert.equal(newConnBlock.count(), 1)
  const serverConn = newConnBlock.calls()[0][0]
  assert.ok(serverConn > 0)

  const serverStateBlock = makeRecorderBlock(g)
  callImport(g, '_nw_connection_set_state_changed_handler', { 0: serverConn, 1: serverStateBlock.ptr })
  callImport(g, '_nw_connection_start', { 0: serverConn })
  drainWork(g)
  assert.deepEqual(serverStateBlock.calls().map(c => c[0]), [NW_CONNECTION_STATE.preparing, NW_CONNECTION_STATE.ready])

  // Client sends "PING-NW" via dispatch_data_t -> Server receives it
  const rawPing = encoder.encode('PING-NW')
  const pingMem = g.alloc(rawPing.length)
  g.write(pingMem, rawPing)
  const pingData = callImport(g, '_dispatch_data_create', { 0: pingMem, 1: rawPing.length }).x0
  assert.equal(callImport(g, '_dispatch_data_get_size', { 0: pingData }).x0, rawPing.length)

  const sendDone = makeRecorderBlock(g)
  const serverRecv = makeRecorderBlock(g)
  callImport(g, '_nw_connection_receive', { 0: serverConn, 1: 1, 2: 1024, 3: serverRecv.ptr })
  callImport(g, '_nw_connection_send', { 0: clientConn, 1: pingData, 2: 0, 3: 1, 4: sendDone.ptr })
  drainWork(g)

  assert.equal(sendDone.count(), 1)
  assert.equal(sendDone.calls()[0][0], 0) // nil error
  assert.equal(serverRecv.count(), 1)
  const [recvDataObj, , , recvErr] = serverRecv.calls()[0]
  assert.equal(recvErr, 0)
  assert.equal(decoder.decode(g.objects.get(recvDataObj).value), 'PING-NW')

  // Server replies "PONG-1234" -> Client receives in 2 sliced chunks (maxLen = 4, then rest)
  const pongObj = g.object('NSData', encoder.encode('PONG-1234'))
  callImport(g, '_nw_connection_send', { 0: serverConn, 1: pongObj, 2: 0, 3: 1, 4: 0xffffffffffffffffn })
  const clientRecv1 = makeRecorderBlock(g)
  const clientRecv2 = makeRecorderBlock(g)
  callImport(g, '_nw_connection_receive', { 0: clientConn, 1: 1, 2: 4, 3: clientRecv1.ptr })
  callImport(g, '_nw_connection_receive', { 0: clientConn, 1: 1, 2: 64, 3: clientRecv2.ptr })
  drainWork(g)

  assert.equal(decoder.decode(g.objects.get(clientRecv1.calls()[0][0]).value), 'PONG')
  assert.equal(decoder.decode(g.objects.get(clientRecv2.calls()[0][0]).value), '-1234')

  // Cancel client -> transitions to cancelled, server receives EOF on next read
  callImport(g, '_nw_connection_cancel', { 0: clientConn })
  const eofRecv = makeRecorderBlock(g)
  callImport(g, '_nw_connection_receive', { 0: serverConn, 1: 1, 2: 64, 3: eofRecv.ptr })
  drainWork(g)

  assert.equal(clientStateBlock.calls().at(-1)[0], NW_CONNECTION_STATE.cancelled)
  assert.equal(eofRecv.count(), 1)
  assert.equal(eofRecv.calls()[0][2], 1) // is_complete == true (EOF)

  // Cancel listener
  callImport(g, '_nw_listener_cancel', { 0: listener })
  drainWork(g)
  assert.equal(listenerStateBlock.calls().at(-1)[0], NW_LISTENER_STATE.cancelled)
})

test('NWConnection supports injectable g.options.nwTransport', t => {
  const sent = []
  let transportApi = null
  const g = makeGuest(t, {
    online: true,
    nwTransport(api) {
      transportApi = api
      return {
        send(bytes) {
          sent.push(decoder.decode(bytes))
          api.onData(encoder.encode('ECHO:' + decoder.decode(bytes)))
        },
        cancel() {
          sent.push('<cancelled>')
        },
      }
    },
  })

  const ep = callImport(g, '_nw_endpoint_create_host', { 0: allocCStr(g, 'api.example.com'), 1: allocCStr(g, '443') }).x0
  const params = callImport(g, '_nw_parameters_create_secure_tcp', { 0: 0, 1: 0 }).x0
  const conn = callImport(g, '_nw_connection_create', { 0: ep, 1: params }).x0
  callImport(g, '_nw_connection_start', { 0: conn })
  drainWork(g)

  assert.equal(transportApi.endpoint.hostname, 'api.example.com')
  assert.equal(transportApi.endpoint.portNumber, 443)

  const recv = makeRecorderBlock(g)
  callImport(g, '_nw_connection_receive', { 0: conn, 1: 1, 2: 128, 3: recv.ptr })
  callImport(g, '_nw_connection_send', { 0: conn, 1: g.object('NSData', encoder.encode('hi')), 2: 0, 3: 1, 4: 0 })
  drainWork(g)

  assert.deepEqual(sent, ['hi'])
  assert.equal(decoder.decode(g.objects.get(recv.calls()[0][0]).value), 'ECHO:hi')

  callImport(g, '_nw_connection_cancel', { 0: conn })
  assert.deepEqual(sent, ['hi', '<cancelled>'])
})

// ============================================================================
// PART 9: NWBrowser + Bonjour Discovery & Swift _$s7Network* Symbols
// ============================================================================

test('NWBrowser discovers advertised Bonjour services and handles Swift _$s7Network* entrypoints', t => {
  const g = makeGuest(t, { online: true })

  // Create listener advertising "_webchat._tcp"
  const params = callImport(g, '_nw_parameters_create_secure_tcp', { 0: 0xffffffffffffffffn, 1: 0 }).x0
  const listener = callImport(g, '_nw_listener_create', { 0: params }).x0
  const adv = callImport(g, '_nw_advertise_descriptor_create_bonjour_service', {
    0: allocCStr(g, 'LivingRoom'),
    1: allocCStr(g, '_webchat._tcp'),
    2: allocCStr(g, 'local.'),
  }).x0
  callImport(g, '_nw_listener_set_advertise_descriptor', { 0: listener, 1: adv })
  callImport(g, '_nw_listener_start', { 0: listener })
  drainWork(g)

  // Start NWBrowser for "_webchat._tcp"
  const browseDesc = callImport(g, '_nw_browse_descriptor_create_bonjour_service', {
    0: allocCStr(g, '_webchat._tcp'),
    1: allocCStr(g, 'local.'),
  }).x0
  const browser = callImport(g, '_nw_browser_create', { 0: browseDesc, 1: params }).x0
  const browserState = makeRecorderBlock(g)
  const browseResults = makeRecorderBlock(g)
  callImport(g, '_nw_browser_set_state_changed_handler', { 0: browser, 1: browserState.ptr })
  callImport(g, '_nw_browser_set_browse_results_changed_handler', { 0: browser, 1: browseResults.ptr })
  callImport(g, '_nw_browser_start', { 0: browser })
  drainWork(g)

  assert.equal(browserState.calls()[0][0], NW_BROWSER_STATE.ready)
  assert.equal(browseResults.count(), 1)
  const [oldRes, newRes, batchComplete] = browseResults.calls()[0]
  assert.equal(oldRes, 0)
  assert.ok(newRes > 0)
  assert.equal(batchComplete, 1)
  assert.equal(callImport(g, '_nw_browse_result_get_changes', { 0: oldRes, 1: newRes }).x0, NW_BROWSE_RESULT_CHANGE.resultAdded)

  const foundEp = callImport(g, '_nw_browse_result_copy_endpoint', { 0: newRes }).x0
  assert.equal(callImport(g, '_nw_endpoint_get_type', { 0: foundEp }).x0, NW_ENDPOINT_TYPE.bonjourService)
  assert.equal(g.string(callImport(g, '_nw_endpoint_get_bonjour_service_name', { 0: foundEp }).x0), 'LivingRoom')

  // Cancelling listener removes the service and notifies browser
  callImport(g, '_nw_listener_cancel', { 0: listener })
  drainWork(g)
  assert.equal(browseResults.count(), 2)
  const [removedOld, removedNew] = browseResults.calls()[1]
  assert.equal(removedOld, newRes)
  assert.equal(removedNew, 0)
  assert.equal(callImport(g, '_nw_browse_result_get_changes', { 0: removedOld, 1: removedNew }).x0, NW_BROWSE_RESULT_CHANGE.resultRemoved)

  // Cancel browser
  callImport(g, '_nw_browser_cancel', { 0: browser })
  drainWork(g)
  assert.equal(browserState.calls().at(-1)[0], NW_BROWSER_STATE.cancelled)

  // Swift mangled Network.NWPathMonitor lifecycle
  const swiftMon = callImport(g, '_$s7Network13NWPathMonitorCACycfC').x0
  const swiftRecorder = makeSwiftClosureRecorder(g)
  callImport(g, '_$s7Network13NWPathMonitorC18pathUpdateHandleryAA0B0VcSgvs', {
    20: swiftMon,
    0: swiftRecorder.fn,
    1: swiftRecorder.ctx,
  })
  callImport(g, '_$s7Network13NWPathMonitorC5start5queueySo17OS_dispatch_queueC_tF', { 20: swiftMon, 0: 0 })
  drainWork(g)
  assert.equal(swiftRecorder.count(), 1)
  const swiftPath = swiftRecorder.calls()[0][0]
  assert.equal(callImport(g, '_$s7Network6NWPathV6statusAC6StatusOvg', { 20: swiftPath }).x0, NW_PATH_STATUS.satisfied)
  callImport(g, '_$s7Network13NWPathMonitorC6cancelyyF', { 20: swiftMon })

  // Swift mangled Network.NWListener + NWConnection loopback + NWPathMonitor(requiredInterfaceType:) + cleanupNetwork
  const cellularMon = callImport(g, '_nw_path_monitor_create_with_type', { 0: NW_INTERFACE_TYPE.cellular }).x0
  const cellBlock = makeRecorderBlock(g)
  callImport(g, '_nw_path_monitor_set_update_handler', { 0: cellularMon, 1: cellBlock.ptr })
  callImport(g, '_nw_path_monitor_start', { 0: cellularMon })
  drainWork(g)
  // Currently on wifi -> cellular-required monitor must report unsatisfied!
  assert.equal(callImport(g, '_nw_path_get_status', { 0: cellBlock.calls()[0][0] }).x0, NW_PATH_STATUS.unsatisfied)

  const swiftTcpParams = callImport(g, '_$s7Network12NWParametersC3tcpACvgZ').x0
  const swiftListener = callImport(g, '_$s7Network10NWListenerC5using2onAcA12NWParametersC_AA10NWEndpointO4PortVSgtKcfC', {
    0: swiftTcpParams,
    1: 55123,
  }).x0
  const swiftNewConn = makeSwiftClosureRecorder(g)
  callImport(g, '_$s7Network10NWListenerC20newConnectionHandleryAA12NWConnectionCcSgvs', {
    20: swiftListener,
    0: swiftNewConn.fn,
    1: swiftNewConn.ctx,
  })
  callImport(g, '_$s7Network10NWListenerC5start5queueySo17OS_dispatch_queueC_tF', { 20: swiftListener, 0: 0 })
  drainWork(g)
  assert.equal(callImport(g, '_$s7Network10NWListenerC4portAA10NWEndpointO4PortVSgvg', { 20: swiftListener }).x0, 55123)

  const swiftConn = callImport(g, '_$s7Network12NWConnectionC4host4port5usingAcA10NWEndpointO4HostO_AF4PortVAA12NWParametersCtcfC', {
    0: g.object('NSString', '127.0.0.1'),
    1: 55123,
    2: swiftTcpParams,
  }).x0
  callImport(g, '_$s7Network12NWConnectionC5start5queueySo17OS_dispatch_queueC_tF', { 20: swiftConn, 0: 0 })
  drainWork(g)
  assert.equal(callImport(g, '_$s7Network12NWConnectionC5stateAC5StateOvg', { 20: swiftConn }).x0, NW_CONNECTION_STATE.ready)
  assert.equal(swiftNewConn.count(), 1)

  // Verify class predicates and cleanupNetwork
  assert.equal(isCryptoKitClass('SymmetricKey'), true)
  assert.equal(isCryptoKitClass('AESGCMSealedBox'), true)
  assert.equal(isNetworkClass('NWPathMonitor'), true)
  assert.equal(isNetworkClass('NWConnection'), true)
  cleanupNetwork(g)
  assert.equal(notifyNetworkPathChange(g, { online: false }), 0)
})

test('Swift Bonjour startup receives indirect browser and listener states without contacting a transport', t => {
  // ldr x9,[x0], then str x9,[x20], str x0,[x20,#8] and ret
  const guest = new Views(uc, arm64Fixture(words => {
    words(0x200, 0xf9400009, 0xf9000289, 0xf9000680, 0xd65f03c0)
  }), { oil, online: false, airplane: true, nwTransport: () => assert.fail('unexpected transport') })
  t.after(() => guest.close())
  const swift = (name, regs = {}) => Number(guest.call(guest.symbol('_$s7Network' + name), regs)[0])
  const options = swift('13NWProtocolTCPC7OptionsCAEycfc')
  swift('13NWProtocolTCPC7OptionsC13keepaliveIdleSivsTj', { 20: options, 0: 30 })
  swift('13NWProtocolTCPC7OptionsC15enableKeepaliveSbvsTj', { 20: options, 0: 1 })
  swift('13NWProtocolTCPC7OptionsC7noDelaySbvsTj', { 20: options, 0: 1 })
  const params = swift('12NWParametersC3tls3tcpAcA13NWProtocolTLSC7OptionsCSg_AA0E3TCPCAHCtcfC', { 0: 0, 1: options })
  swift('12NWParametersC013includePeerToD0Sbvs', { 20: params, 0: 1 })
  swift('12NWParametersC23allowLocalEndpointReuseSbvs', { 20: params, 0: 1 })
  assert.equal(guest.property(params).tcpOptions, options)
  assert.equal(guest.property(params).includePeerToPeer, true)
  assert.equal(guest.property(params).allowLocalEndpointReuse, true)
  assert.equal(guest.property(options).keepaliveIdle, 30)
  assert.equal(guest.property(options).enableKeepalive, true)
  assert.equal(guest.property(options).noDelay, true)
  const browser = swift('9NWBrowserC3for5usingA2C10DescriptorO_AA12NWParametersCtcfc', { 0: 0, 1: params })
  const port = swift('10NWEndpointO4PortV3anyAEvgZ')
  assert.equal(port, 0)
  const listener = swift('10NWListenerC5using2onAcA12NWParametersC_AA10NWEndpointO4PortVSgtKcfC', { 0: params, 1: port })
  for (const [name, owner] of [['9NWBrowserC', browser], ['10NWListenerC', listener]]) {
    const storage = guest.alloc(16)
    swift(name + '18stateUpdateHandleryAC5StateOcSgvs', { 20: owner, 0: guest.image.entry, 1: storage })
    swift(name + '5start5queueySo012OS_dispatch_D0C_tF', { 20: owner, 0: 0 })
    guest.advance()
    assert.equal(guest.ptr(storage), 1)
    assert.equal(guest.ptr(guest.ptr(storage + 8)), 1)
    swift(name + '6cancelyyF', { 20: owner })
    guest.advance()
    assert.equal(guest.ptr(storage), 2)
    assert.equal(guest.ptr(guest.ptr(storage + 8)), 2)
  }
})
