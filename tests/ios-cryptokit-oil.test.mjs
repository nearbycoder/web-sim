import assert from 'node:assert/strict'
import test from 'node:test'
import {
  cryptoKitHostNames, cryptoKitImport, cryptoKitMessage, isCryptoKitClass,
  hkdfDeriveKey, hmacAuthCode, md5, sha1, sha256, sha384, sha512,
} from '../runtime/ios/cryptokit.mjs'

const prefix = '_$s9CryptoKit'
const symbols = [...cryptoKitHostNames]
function symbol(part) {
  const matches = symbols.filter(name => name.startsWith(prefix + part))
  assert.equal(matches.length, 1, part)
  return matches[0]
}

// Keep x8, x20, x21, indirect boxes and guest byte buffers independently
// observable. Oil must preserve full register results during nested calls.
function fixture() {
  let next = 0x100001000, regs
  const memory = new Map()
  const g = {
    names: new Map(), typesByAddress: new Map(), objects: new Map(),
    alloc(n) { const ptr = next; next += n + 8; return ptr },
    object(name, value) {
      const ptr = this.alloc(64)
      this.objects.set(ptr, { name, value })
      return ptr
    },
    frameworkType(name, offset, size) {
      assert.deepEqual([offset, size], [0, 8])
      const ptr = this.alloc(64)
      this.typesByAddress.set(ptr, { name })
      return ptr
    },
    put(p, v) { memory.set(p, v) },
    ptr(p) { return memory.get(p) ?? 0 },
    write(p, bytes) { memory.set(p, bytes.slice()) },
    read(p, n) { return memory.get(p).slice(0, n) },
    x(i) { return Number(regs[i] ?? 0) },
    reg(i, value) { regs[i] = value },
    ret(...values) { Object.assign(regs, values) },
  }
  function run(args, fn) {
    const outer = regs
    regs = { ...args }
    try {
      assert.equal(fn(), true)
      return regs
    } finally { regs = outer }
  }
  const value = p => g.objects.get(p)?.value
  const data = b => g.object('NSData', b)
  const swift = (part, args) => run(args, () => cryptoKitImport(g, symbol(part)))
  const call = (part, args) => swift(part, args)[0]
  const send = (obj, sel, ...args) => run([obj, 0, ...args], () => cryptoKitMessage(g, obj, sel))[0]
  const error = (r, code) => {
    assert.equal(r[0], 0)
    assert.equal(g.objects.get(Number(r[21])).name, 'NSError')
    const e = value(Number(r[21]))
    assert.equal(e.domain, 'CryptoKit.CryptoKitError')
    assert.equal(e.code, code)
    assert.ok(e.description)
    return e.description
  }
  return { g, value, data, swift, call, send, error }
}

test('CryptoKit rejects unrelated imports and classes before reading guest state', () => {
  const { g, call } = fixture()
  for (const name of [null, false, 7, '', '_$s7Combine', 'SHA256', '_$s10Foundation4DataV']) {
    assert.equal(cryptoKitImport(null, name), false)
  }
  for (const name of ['SymmetricKey', 'InsecureSHA1', 'CryptoKit.SHA384', '_TtC9CryptoKitX', '_TtV9CryptoKitY']) {
    assert.equal(isCryptoKitClass(name), true)
  }
  for (const name of [null, 12, '', 'CryptoKitX', 'NSData']) assert.equal(isCryptoKitClass(name), false)
  assert.equal(cryptoKitImport(g, prefix + '6SHA512V7unknown'), false)
  assert.equal(cryptoKitImport(g, prefix + '7UnknownV4dataAA12SymmetricKeyV_tcfC'), false)
  assert.equal(cryptoKitImport(g, prefix + '4HMACV4dataAA12SymmetricKeyV_tcfC'), false)
  assert.equal(cryptoKitMessage(g, g.object('NSData', new Uint8Array(5)), 'length'), false)
  const key = g.object('SymmetricKey', {})
  for (const sel of [null, 'unhandled:', 'a'.repeat(65537)]) assert.equal(cryptoKitMessage(g, key, sel), false)
  const types = symbols.filter(name => name.endsWith('Ma'))
  assert.equal(types.length, 28)
  for (const name of types) {
    const ptr = call(name.slice(prefix.length))
    assert.equal(g.typesByAddress.get(ptr).name, 'CryptoKit.' + name.slice(prefix.length, -2))
  }
})

test('concrete hashes, generic metatypes and indirect byte buffers agree across both ABIs', () => {
  const { g, value, data, call, send } = fixture()
  const str = g.object('NSString', 'café')
  const boxed = g.alloc(8)
  g.put(boxed, str)
  const generic = '12HashFunctionPAAE4hash'
  const sha512Type = call('6SHA512VMa')
  for (const [type, hash] of [
    ['6SHA256V', sha256], ['6SHA384V', sha384], ['6SHA512V', sha512],
    ['8InsecureO4SHA1V', sha1], ['8InsecureO3MD5V', md5],
  ]) {
    const direct = call(type + '4hash4data', { 0: str, 20: sha512Type })
    assert.deepEqual(value(direct).bytes, hash('café'))
    const ctx = call(type + 'Ma')
    const viaType = call(generic, { 0: boxed, 20: ctx, 5: sha512Type })
    assert.equal(send(direct, 'isEqual:', viaType), 1)
    assert.equal(send(direct, 'length'), hash('café').length)
    assert.equal(value(send(direct, 'description')), value(direct).algorithm + ' digest: ' + value(direct).hex)
  }
  const stream = call('6SHA384VACycfC')
  const bytes = new Uint8Array(65539).fill(75)
  const ptr = g.alloc(bytes.length), out = g.alloc(8)
  g.put(boxed, stream)
  g.write(ptr, bytes)
  call('6SHA384V6update13bufferPointer', { 0: ptr, 1: bytes.length, 20: boxed })
  send(stream, 'update:', data(Uint8Array.of(1, 2)))
  const first = send(stream, 'finalize')
  const expected = sha384(Uint8Array.from([...bytes, 1, 2]))
  assert.deepEqual(value(first).bytes, expected)
  value(first).bytes.fill(0)
  send(stream, 'update:', str)
  const again = call('6SHA384V8finalize', { 0: stream, 8: out })
  assert.equal(g.ptr(out), again)
  assert.deepEqual(value(again).bytes, expected)
  assert.equal(send(first, 'isEqual:', again), 0)
  assert.deepEqual(value(call(generic, { 0: ptr, 1: 3, 5: sha512Type })).bytes, sha512(bytes.subarray(0, 3)))
})

test('invalid counts never reach guest reads or random allocations and exceptions release the active frame', () => {
  const { g, call, value } = fixture()
  const stream = call('6SHA256VACycfC')
  const ptr = g.alloc(8)
  g.read = () => assert.fail('invalid guest length reached read')
  for (const len of [-1, 0.5, 16777217, 2 ** 53]) {
    assert.throws(() => call('6SHA256V6update13bufferPointer', { 0: ptr, 1: len, 20: stream }), RangeError)
    assert.deepEqual(value(call('6SHA256V4hash4data', [ptr, len])).bytes, sha256(''))
  }
  assert.throws(() => call('12SymmetricKeyV4size', [2 ** 53]), RangeError)
  assert.throws(() => call('12SymmetricKeyV4size', [65537 * 8]), RangeError)
  const size = g.object('SymmetricKeySize', { bitCount: 129 })
  assert.equal(value(call('12SymmetricKeyV4size', [size])).bytes.length, 17)
  assert.equal(value(call('12SymmetricKeyV4size', [call('16SymmetricKeySizeV7bits192')])).bitCount, 192)
  assert.equal(value(call('12SymmetricKeyV4size', [call('16SymmetricKeySizeV7bits128')])).bitCount, 128)
})

test('a generic HMAC can span Swift and Objective-C calls and HKDF preserves both salt overloads', () => {
  const { g, call, send, data, value } = fixture()
  const spec = call('6SHA384VMa')
  const ikm = Uint8Array.of(1, 2, 3), salt = Uint8Array.of(4), info = Uint8Array.of(5, 6)
  const key = call('12SymmetricKeyV4data', [data(ikm)])
  const input = data(salt), context = data(info)
  const state = call('4HMACV3key', { 0: key, 5: spec })
  call('4HMACV6update', [state, input])
  send(state, 'update:', context)
  const mac = call('4HMACV8finalize', { 20: state })
  assert.deepEqual(value(mac).bytes, hmacAuthCode('sha384', ikm, Uint8Array.of(4, 5, 6)))
  assert.equal(send(mac, 'isEqual:', send(state, 'finalize')), 1)
  const result = call('4HKDFV9deriveKey19inputKeyingMaterial4salt', { 0: key, 1: input, 2: context, 3: 45, 5: spec })
  assert.deepEqual(value(result).bytes, hkdfDeriveKey(ikm, salt, info, 45, 'sha384'))
  const prk = call('4HKDFV7extract', { 0: key, 1: input, 5: spec })
  assert.equal(g.objects.get(prk).name, 'HashedAuthenticationCode')
  assert.equal(value(prk).kind, 'hkdfPrk')
  const expanded = call('4HKDFV6expand', { 0: prk, 1: context, 2: 45, 5: spec })
  assert.equal(send(result, 'isEqual:', expanded), 1)
  const unsalted = call('4HKDFV9deriveKey19inputKeyingMaterial10sharedInfo', [key, context, 32])
  assert.deepEqual(value(unsalted).bytes, hkdfDeriveKey(ikm, undefined, info, 32))
})

for (const [family, cls] of [['3AESO3GCMO', 'AESGCM'], ['10ChaChaPolyO', 'ChaChaPoly']]) {
  test(cls + ' sealed boxes own their fields and preserve the Swift error and indirect-result registers', () => {
    const { g, value, data, swift, call, send, error } = fixture()
    const key = call('12SymmetricKeyV4data', [data(new Uint8Array(32).fill(2))])
    const out = g.alloc(8)
    const nonceInit = family + '5NonceV4data', box = family + '9SealedBoxV'
    const message = data(Uint8Array.of(10, 20, 30)), aad = data(Uint8Array.of(1))
    const seal = family + '4seal_5using5nonce14authenticating'
    const open = family + '4open_5using14authenticating'
    error(swift(nonceInit, [data(new Uint8Array(11))]), 1)
    error(swift(box + '8combinedA', [data(new Uint8Array(27))]), 2)
    error(swift(box + '5nonce10ciphertext3tag', [data(new Uint8Array(12)), message, aad]), 2)
    error(swift(seal, [message, aad]), 3)
    const nonce = call(nonceInit, [data(new Uint8Array(12).fill(9))])
    const result = swift(seal, { 0: message, 1: key, 2: nonce, 3: aad, 8: out, 21: 88 })
    assert.equal(result[21], 0n)
    assert.equal(result[0], g.ptr(out))
    assert.equal(g.objects.get(result[0]).name, cls + 'SealedBox')
    const parts = ['nonce', 'ciphertext', 'tag', 'combined'].map(name => send(result[0], name))
    const [iv, ct, tag, combined] = parts
    const raw = Buffer.from(value(combined))
    const fromCombined = call(box + '8combinedA', [data(raw)])
    const fromParts = call(box + '5nonce10ciphertext3tag', [iv, ct, tag])
    raw.fill(0)
    for (const part of parts) value(part).fill(0)
    for (const p of [result[0], fromCombined, fromParts]) {
      const actual = call(open, [p, key, aad])
      assert.deepEqual(value(actual), value(message))
      const n = call(box + '5nonceAC', { 20: p })
      assert.equal(g.objects.get(n).name, cls + 'Nonce')
      assert.equal(send(n, 'isEqual:', nonce), 1)
      for (const [part, field] of [['10ciphertext', 'ciphertext'], ['3tag', 'tag'], ['8combined10Foundation', 'combined']]) {
        assert.deepEqual(value(call(box + part, { 20: p })), value(p)[field])
      }
    }
    const failure = swift(open, { 0: fromCombined, 1: key, 2: message, 8: out })
    assert.match(error(failure, 4), /authenticationFailure/)
    assert.equal(g.ptr(out), result[0])
    const longNonce = swift(nonceInit, [data(new Uint8Array(13))])
    if (cls === 'AESGCM') {
      const detached = call(seal, [message, key, longNonce[0], aad])
      assert.equal(value(detached).combined, null)
      assert.equal(send(detached, 'combined'), 0)
      assert.deepEqual(value(call(open, [detached, key, aad])), value(message))
    } else error(longNonce, 1)
  })
}

test('Curve25519 constructors and selectors preserve key kinds, error codes and raw representations', () => {
  const { g, value, data, swift, call, send, error } = fixture()
  const signing = '10Curve25519O7SigningO', agreement = '10Curve25519O12KeyAgreementO'
  const priv = '10PrivateKeyV17rawRepresentationA', pub = '9PublicKeyV17rawRepresentationA'
  const msg = data(Uint8Array.of(1, 2, 3)), raw = Buffer.alloc(32, 5)
  const signKey = call(signing + priv, [data(raw)])
  raw.fill(0)
  const publicKey = send(signKey, 'publicKey')
  const imported = call(signing + pub, [send(publicKey, 'rawRepresentation')])
  assert.equal(send(publicKey, 'isEqual:', imported), 1)
  const sig = send(signKey, 'signatureFor:', msg)
  assert.equal(send(imported, 'isValidSignature:for:', sig, msg), 1)
  assert.equal(send(imported, 'isValidSignature:for:', sig, data(new Uint8Array())), 0)
  assert.equal(send(publicKey, 'signatureFor:', msg), 0)
  error(swift(signing + priv, [msg]), 1)
  error(swift(signing + pub, [msg]), 1)
  error(swift(signing + pub, [data(new Uint8Array(32).fill(255))]), 1)
  error(swift(agreement + pub, [msg]), 1)
  const a = call(agreement + priv, [data(new Uint8Array(32).fill(8))])
  const b = call(agreement + priv, [data(new Uint8Array(32).fill(9))])
  const peer = call(agreement + pub, [send(send(b, 'publicKey'), 'rawRepresentation')])
  const shared = send(a, 'sharedSecretFromKeyAgreementWith:', peer)
  const other = call(agreement + '10PrivateKeyV015sharedSecretFrom', [b, send(a, 'publicKey')])
  assert.equal(send(shared, 'isEqual:', other), 1)
  assert.equal(send(a, 'sharedSecretFromKeyAgreementWith:', msg), 0)
  error(swift(agreement + '10PrivateKeyV015sharedSecretFrom', [a, msg]), 4)
  const derived = call('12SharedSecretV20hkdf', [shared, call('6SHA512VMa'), 0, msg, 21])
  assert.deepEqual(value(derived).bytes, hkdfDeriveKey(value(shared).bytes, undefined, value(msg), 21, 'sha512'))
  assert.equal(g.objects.get(derived).name, 'SymmetricKey')
})

test('reentrant Swift closures and Objective-C blocks retain full-width return words and isolated frames', () => {
  const { g, value, data, call, send } = fixture()
  const nested = fixture()
  const input = Uint8Array.of(0x42, 8, 3)
  const key = call('12SymmetricKeyV4data', [data(input)])
  const block = g.alloc(32), isa = g.alloc(8), word = 0xfedcba9876543210n
  g.names.set(isa, '__NSConcreteGlobalBlock')
  g.put(block, isa)
  g.put(block + 16, 0x120)
  g.call = (fn, r) => {
    assert.equal(r[21], 0)
    if (fn === 0x120) {
      assert.equal(r[0], block)
      assert.deepEqual(g.read(r[1], r[2]), input)
    } else {
      assert.equal(fn, 0x130)
      assert.equal(r[20], 0x140)
      assert.deepEqual(g.read(r[0], r[1]), input)
    }
    const other = nested.call('12SymmetricKeyV4data', [nested.data(new Uint8Array(19))])
    assert.equal(nested.send(other, 'bitCount'), 152)
    return [word]
  }
  assert.equal(send(key, 'withUnsafeBytes:', block), word)
  assert.equal(call('12SymmetricKeyV15withUnsafeBytes', [key, 0x130, 0x140]), word)
  assert.deepEqual(value(send(key, 'data')), input)
})
