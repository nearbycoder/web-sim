import assert from 'node:assert/strict'
import { createECDH, createSign, createVerify, generateKeyPairSync } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadOil } from '../runtime/ios/oil.mjs'
import { Foundation } from '../runtime/ios/foundation.mjs'
import { Views } from '../runtime/ios/views.mjs'
import {
  chachaPolyOpen,
  chachaPolySeal,
  cryptoKitHostNames,
  cryptoKitImport,
  cryptoKitMessage,
  hkdfDeriveKey,
  isCryptoKitClass,
  p256Keypair,
  p256PublicKey,
  p256SharedSecret,
  p256Sign,
  p256SignatureFromDer,
  p256SignatureToDer,
  p256Verify,
  x25519Keypair,
  x25519SharedSecret,
} from '../runtime/ios/cryptokit.mjs'
import { encodedResource } from '../runtime/ios/resources.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc = await MUnicorn()
const oil = await loadOil(await readFile('public/ios.wasm'))
const enc = new TextEncoder()
const dec = new TextDecoder()

const image = arm64Fixture(words => {
  words(0x200, 0xd65f03c0) // ret
  // Completion block helper at entry + 0x10: stores x1, x2 and increments count at capture+16.
  words(0x210,
    0xf9401009, // ldr x9, [x0, #32]
    0xf9000121, // str x1, [x9, #0]
    0xf9000522, // str x2, [x9, #8]
    0xf940092a, // ldr x10, [x9, #16]
    0x9100054a, // add x10, x10, #1
    0xf900092a, // str x10, [x9, #16]
    0xd65f03c0, // ret
  )
})

function makeGuest(t, options = {}, GuestClass = Foundation) {
  const g = new GuestClass(uc, image, { oil, ...options })
  t.after(() => g.close())
  const cls = name => g.symbol('_OBJC_CLASS_$_' + name)
  const str = s => g.object('NSString', s)
  const data = b => g.object('NSData', b instanceof Uint8Array ? b : enc.encode(b))
  const dict = obj => g.object('NSDictionary', obj)
  const msg = g.symbol('_objc_msgSend')
  const send = (obj, sel, ...args) =>
    Number(g.call(msg, { 0: obj, 1: g.cstring(sel), 2: args[0] ?? 0, 3: args[1] ?? 0, 4: args[2] ?? 0, 5: args[3] ?? 0 })[0])
  const call = (name, ...args) => {
    const regs = { 21: 0 }
    args.forEach((v, i) => { regs[i] = v })
    return g.call(g.symbol(name), regs)
  }
  const prop = ptr => g.objects.get(ptr)?.value
  const slot = (v = 0) => { const p = g.alloc(8); g.put(p, v); return p }
  function makeBlock() {
    const p = g.alloc(40), desc = g.alloc(16), out = g.alloc(24)
    g.put(desc, 0, 40)
    g.put(p, g.symbol('__NSConcreteStackBlock'), 0, g.image.entry + 0x10, desc, out)
    return {
      p,
      arg1: () => g.ptr(out),
      arg2: () => g.ptr(out + 8),
      count: () => g.ptr(out + 16),
      reuse: () => g.put(p, 0, 0, 0, 0, 0),
    }
  }
  return { g, cls, str, data, dict, send, call, prop, slot, makeBlock }
}

// ============================================================================
// 1. iOS Keychain Services (SecItemAdd / CopyMatching / Update / Delete + Snapshot)
// ============================================================================

test('Keychain Services supports generic & internet passwords, extended attributes, OSStatus codes and restart snapshots', t => {
  const { g, str, data, dict, call, prop, slot } = makeGuest(t)
  const status = (name, ...args) => Number(BigInt.asIntN(64, call(name, ...args)[0]))
  const out = slot(0)

  // Missing required fields -> errSecParam (-50)
  assert.equal(status('_SecItemAdd', dict({ kSecAttrService: 'svc', kSecValueData: enc.encode('x') })), -50)
  assert.equal(status('_SecItemAdd', dict({ kSecClass: 'kSecClassGenericPassword', kSecAttrService: 'svc' })), -50)

  // Add generic password with extended fourcc attributes (labl, desc, pdmn)
  assert.equal(status('_SecItemAdd', dict({
    kSecClass: 'kSecClassGenericPassword',
    kSecAttrService: str('com.app.session'),
    kSecAttrAccount: str('alice@example.com'),
    labl: str('OAuth Refresh Token'),
    desc: str('Primary account'),
    pdmn: str('kSecAttrAccessibleAfterFirstUnlock'),
    kSecValueData: data('refresh-token-v1'),
  })), 0)

  // Duplicate -> errSecDuplicateItem (-25299)
  assert.equal(status('_SecItemAdd', dict({
    class: 'genp',
    svce: 'com.app.session',
    acct: 'alice@example.com',
    v_Data: enc.encode('duplicate'),
  })), -25299)

  // Add internet password keyed by (kSecAttrServer, kSecAttrAccount)
  assert.equal(status('_SecItemAdd', dict({
    kSecClass: 'kSecClassInternetPassword',
    kSecAttrServer: 'auth.example.com',
    kSecAttrAccount: 'alice@example.com',
    port: 443,
    kSecValueData: enc.encode('inet-secret-42'),
  })), 0)

  // CopyMatching with kSecReturnData = true -> NSData
  assert.equal(status('_SecItemCopyMatching', dict({
    kSecClass: 'kSecClassGenericPassword',
    kSecAttrService: 'com.app.session',
    kSecAttrAccount: 'alice@example.com',
    kSecReturnData: true,
  }), out), 0)
  assert.equal(g.objName(g.ptr(out)), 'NSData')
  assert.equal(dec.decode(prop(g.ptr(out))), 'refresh-token-v1')

  // CopyMatching with kSecReturnAttributes = true only -> NSDictionary without kSecValueData
  assert.equal(status('_SecItemCopyMatching', dict({
    kSecClass: 'kSecClassGenericPassword',
    kSecAttrService: 'com.app.session',
    kSecAttrAccount: 'alice@example.com',
    kSecReturnAttributes: true,
  }), out), 0)
  assert.equal(g.objName(g.ptr(out)), 'NSDictionary')
  const attrsOnly = prop(g.ptr(out))
  assert.equal(attrsOnly.kSecAttrService, 'com.app.session')
  assert.equal(attrsOnly.kSecAttrAccount, 'alice@example.com')
  assert.equal(attrsOnly.kSecAttrLabel, 'OAuth Refresh Token')
  assert.equal(attrsOnly.kSecAttrDescription, 'Primary account')
  assert.equal(attrsOnly.kSecAttrAccessible, 'kSecAttrAccessibleAfterFirstUnlock')
  assert.equal(attrsOnly.kSecValueData, undefined)

  // Update generic password data + label via SecItemUpdate
  assert.equal(status('_SecItemUpdate', dict({
    kSecClass: 'kSecClassGenericPassword',
    kSecAttrService: 'com.app.session',
    kSecAttrAccount: 'alice@example.com',
  }), dict({
    kSecValueData: enc.encode('refresh-token-v2'),
    labl: 'Rotated Token',
  })), 0)

  // Verify updated value & attribute
  assert.equal(status('_SecItemCopyMatching', dict({
    kSecClass: 'kSecClassGenericPassword',
    kSecAttrService: 'com.app.session',
    kSecAttrAccount: 'alice@example.com',
    kSecReturnAttributes: true,
    kSecReturnData: true,
  }), out), 0)
  const updated = prop(g.ptr(out))
  assert.equal(dec.decode(updated.kSecValueData), 'refresh-token-v2')
  assert.equal(updated.kSecAttrLabel, 'Rotated Token')

  // Snapshot & restore across simulated app restart (isolated per app)
  const snapshot = g.snapshotKeychain()
  assert.equal(snapshot.length, 2)

  // Mutating original app after snapshot does NOT affect snapshot or restarted app
  assert.equal(status('_SecItemDelete', dict({
    kSecClass: 'kSecClassGenericPassword',
    kSecAttrService: 'com.app.session',
    kSecAttrAccount: 'alice@example.com',
  })), 0)
  assert.equal(status('_SecItemDelete', dict({
    kSecClass: 'kSecClassGenericPassword',
    kSecAttrService: 'com.app.session',
    kSecAttrAccount: 'alice@example.com',
  })), -25300)
  assert.equal(status('_SecItemCopyMatching', dict({
    kSecClass: 'kSecClassGenericPassword',
    kSecAttrService: 'com.app.session',
    kSecAttrAccount: 'alice@example.com',
    kSecReturnData: true,
  }), out), -25300)

  // Fresh app B without snapshot cannot see app A's secrets
  const appB = makeGuest(t)
  const outB = appB.slot(0)
  assert.equal(Number(BigInt.asIntN(64, appB.call('_SecItemCopyMatching',
    appB.dict({ kSecClass: 'kSecClassInternetPassword', kSecAttrServer: 'auth.example.com', kSecReturnData: true }), outB)[0])), -25300)

  // Restarted app A via options.storage.keychain recovers both items intact
  const restarted = makeGuest(t, { storage: { keychain: snapshot } })
  const outR = restarted.slot(0)
  assert.equal(Number(BigInt.asIntN(64, restarted.call('_SecItemCopyMatching',
    restarted.dict({ kSecClass: 'kSecClassGenericPassword', kSecAttrService: 'com.app.session', kSecAttrAccount: 'alice@example.com', kSecReturnData: true }), outR)[0])), 0)
  assert.equal(dec.decode(restarted.prop(restarted.g.ptr(outR))), 'refresh-token-v2')

  assert.equal(Number(BigInt.asIntN(64, restarted.call('_SecItemCopyMatching',
    restarted.dict({ kSecClass: 'kSecClassInternetPassword', kSecAttrServer: 'auth.example.com', kSecAttrAccount: 'alice@example.com', kSecReturnData: true }), outR)[0])), 0)
  assert.equal(dec.decode(restarted.prop(restarted.g.ptr(outR))), 'inet-secret-42')

  // restoreKeychain() on an existing guest also restores cleanly
  appB.g.restoreKeychain(snapshot)
  assert.equal(Number(BigInt.asIntN(64, appB.call('_SecItemCopyMatching',
    appB.dict({ kSecClass: 'kSecClassInternetPassword', kSecAttrServer: 'auth.example.com', kSecReturnData: true }), outB)[0])), 0)
  assert.equal(dec.decode(appB.prop(appB.g.ptr(outB))), 'inet-secret-42')
})

// ============================================================================
// 2. CryptoKit Parity: P256 ECDSA/ECDH, Curve25519 X25519, HKDF, ChaChaPoly
// ============================================================================

test('CryptoKit P256 ECDSA signing & verification interoperate with Node crypto in raw and DER formats', () => {
  const kp = p256Keypair()
  assert.equal(kp.privateKey.length, 32)
  assert.equal(kp.publicKey.length, 64)
  assert.equal(kp.x963PublicKey.length, 65)
  assert.equal(kp.x963PublicKey[0], 0x04)
  assert.equal(kp.compressedPublicKey.length, 33)
  assert.equal(kp.x963PrivateKey.length, 97)

  // Re-importing from 32B raw and 97B x963 yields identical keypair
  const fromRaw = p256Keypair(kp.privateKey)
  const fromX963 = p256Keypair(kp.x963PrivateKey)
  assert.deepEqual(fromRaw.publicKey, kp.publicKey)
  assert.deepEqual(fromX963.publicKey, kp.publicKey)

  // Public key normalization across 64B raw, 65B x963, 33B compressed
  for (const rep of [kp.publicKey, kp.x963PublicKey, kp.compressedPublicKey]) {
    const parsed = p256PublicKey(rep)
    assert.deepEqual(parsed.rawRepresentation, kp.publicKey)
    assert.deepEqual(parsed.x963Representation, kp.x963PublicKey)
    assert.deepEqual(parsed.compressedRepresentation, kp.compressedPublicKey)
  }

  // Sign & verify message (raw 64B and ASN.1 DER)
  const msg = enc.encode('web-sim wave6 P256 ECDSA test message')
  const rawSig = p256Sign(msg, kp.privateKey)
  assert.equal(rawSig.length, 64)
  const derSig = p256SignatureToDer(rawSig)
  assert.equal(derSig[0], 0x30)
  assert.deepEqual(p256SignatureFromDer(derSig), rawSig)

  assert.equal(p256Verify(rawSig, msg, kp.publicKey), true)
  assert.equal(p256Verify(derSig, msg, kp.x963PublicKey), true)
  assert.equal(p256Verify(derSig, msg, kp.compressedPublicKey), true)

  // Tamper checks
  const badMsg = enc.encode('web-sim wave6 P256 ECDSA test messagX')
  assert.equal(p256Verify(rawSig, badMsg, kp.publicKey), false)
  const badSig = Uint8Array.from(rawSig)
  badSig[0] ^= 0x01
  assert.equal(p256Verify(badSig, msg, kp.publicKey), false)
  assert.equal(p256Verify(rawSig, msg, p256Keypair().publicKey), false)

  // Cross-interoperability with Node node:crypto P-256
  const nodePair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const jwk = nodePair.privateKey.export({ format: 'jwk' })
  const nodePriv = Buffer.from(jwk.d, 'base64url')
  const nodePubRaw = Buffer.concat([Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')])

  // Sign with Node, verify with CryptoKit p256Verify
  const signer = createSign('SHA256')
  signer.update(msg)
  const nodeDerSig = signer.sign(nodePair.privateKey)
  assert.equal(p256Verify(nodeDerSig, msg, nodePubRaw), true)

  // Sign with CryptoKit p256Sign, verify with Node
  const ourDerSig = p256Sign(msg, nodePriv, { format: 'der' })
  const verifier = createVerify('SHA256')
  verifier.update(msg)
  assert.equal(verifier.verify(nodePair.publicKey, ourDerSig), true)

  // Invalid keys throw CryptoKitError
  assert.throws(() => p256Keypair(new Uint8Array(31)), /CryptoKitError/)
  assert.throws(() => p256Keypair(new Uint8Array(32)), /CryptoKitError/) // zero scalar
  assert.throws(() => p256PublicKey(new Uint8Array(64)), /CryptoKitError/) // point at infinity / off-curve
})

test('CryptoKit P256 ECDH key agreement interoperates with Node ECDH and feeds HKDF + ChaChaPoly', () => {
  const alice = p256Keypair()
  const bob = p256Keypair()
  const sharedAB = p256SharedSecret(alice.privateKey, bob.publicKey)
  const sharedBA = p256SharedSecret(bob.privateKey, alice.compressedPublicKey)
  assert.equal(sharedAB.length, 32)
  assert.deepEqual(sharedAB, sharedBA)

  // Interoperate with Node createECDH('prime256v1')
  const nodeEcdh = createECDH('prime256v1')
  nodeEcdh.generateKeys()
  const nodePub = nodeEcdh.getPublicKey() // 65 bytes uncompressed
  const ours = p256SharedSecret(alice.privateKey, nodePub)
  const theirs = nodeEcdh.computeSecret(alice.x963PublicKey)
  assert.deepEqual(ours, Uint8Array.from(theirs))

  // End-to-end: Curve25519 X25519 -> HKDF<SHA256> -> ChaChaPoly seal/open
  const xA = x25519Keypair()
  const xB = x25519Keypair()
  const xShared1 = x25519SharedSecret(xA.privateKey, xB.publicKey)
  const xShared2 = x25519SharedSecret(xB.privateKey, xA.publicKey)
  assert.deepEqual(xShared1, xShared2)
  const salt = enc.encode('wave6-salt')
  const info = enc.encode('wave6-chacha-key')
  const derivedKey = hkdfDeriveKey(xShared1, salt, info, 32, 'sha256')
  assert.equal(derivedKey.length, 32)
  const aad = enc.encode('header-v1')
  const plaintext = enc.encode('end-to-end encrypted payload')
  const box = chachaPolySeal(plaintext, derivedKey, null, aad)
  assert.deepEqual(chachaPolyOpen(box, derivedKey, aad), plaintext)
  assert.deepEqual(chachaPolyOpen(box.combined, derivedKey, aad), plaintext)
  assert.throws(() => chachaPolyOpen(box, derivedKey, enc.encode('wrong-aad')), /authenticationFailure/)
})

test('CryptoKit Swift & Objective-C ABI supports P256 Signing, P256 KeyAgreement, Curve25519, HKDF and ChaChaPoly on ARM64 guest', t => {
  const { g, data, send, prop, slot } = makeGuest(t)
  assert.equal(isCryptoKitClass('P256SigningPrivateKey'), true)
  assert.equal(isCryptoKitClass('P256SigningPublicKey'), true)
  assert.equal(isCryptoKitClass('P256SigningECDSASignature'), true)
  assert.equal(isCryptoKitClass('P256KeyAgreementPrivateKey'), true)
  assert.equal(isCryptoKitClass('P256KeyAgreementPublicKey'), true)
  assert.ok(cryptoKitHostNames.has('_$s9CryptoKit4P256O7SigningO10PrivateKeyV20compactRepresentableAESb_tcfC'))

  const swift = (sym, regs = {}) => {
    const r = g.call(g.symbol(sym), { 21: 0, ...regs })
    return { x0: Number(r[0]), err: Number(r[8]) }
  }

  // Metadata accessor works dynamically
  const p256Meta = swift('_$s9CryptoKit4P256O7SigningO10PrivateKeyVMa')
  assert.ok(p256Meta.x0 > 0)

  // Generate P256.Signing.PrivateKey via Swift ABI
  const priv = swift('_$s9CryptoKit4P256O7SigningO10PrivateKeyV20compactRepresentableAESb_tcfC', { 0: 1 }).x0
  assert.equal(g.objName(priv), 'P256SigningPrivateKey')
  const pub = swift('_$s9CryptoKit4P256O7SigningO10PrivateKeyV9publicKeyAC06PublicG0Vvg', { 20: priv }).x0
  assert.equal(g.objName(pub), 'P256SigningPublicKey')

  // Raw, x963, and compressed representations via Swift & ObjC
  const rawPub = prop(send(pub, 'rawRepresentation'))
  const x963Pub = prop(send(pub, 'x963Representation'))
  const compPub = prop(send(pub, 'compressedRepresentation'))
  assert.equal(rawPub.length, 64)
  assert.equal(x963Pub.length, 65)
  assert.equal(compPub.length, 33)

  // Sign raw Data via Swift ABI & verify via both Swift and ObjC
  const message = data('authenticate-this-payload')
  const sig = swift('_$s9CryptoKit4P256O7SigningO10PrivateKeyV9signature3forAC14ECDSASignatureVx_tK10Foundation12DataProtocolRzlF', { 0: message, 20: priv })
  assert.equal(sig.err, 0)
  assert.equal(g.objName(sig.x0), 'P256SigningECDSASignature')
  const sigRaw = prop(send(sig.x0, 'rawRepresentation'))
  const sigDer = prop(send(sig.x0, 'derRepresentation'))
  assert.equal(sigRaw.length, 64)
  assert.equal(sigDer[0], 0x30)

  // Reconstruct signature from DER via Swift ABI and verify against publicKey imported from x963
  const sigFromDer = swift('_$s9CryptoKit4P256O7SigningO14ECDSASignatureV17derRepresentationAEx_tKc10Foundation12DataProtocolRzlufC', { 0: data(sigDer) })
  assert.equal(sigFromDer.err, 0)
  const importedPub = swift('_$s9CryptoKit4P256O7SigningO9PublicKeyV18x963RepresentationAEx_tKc10Foundation15ContiguousBytesRzlufC', { 0: data(x963Pub) })
  assert.equal(importedPub.err, 0)
  assert.equal(swift('_$s9CryptoKit4P256O7SigningO9PublicKeyV16isValidSignature_3forSbAC14ECDSASignatureV_xt10Foundation12DataProtocolRzlF', {
    0: sigFromDer.x0, 1: message, 20: importedPub.x0,
  }).x0, 1)
  assert.equal(send(importedPub.x0, 'isValidSignature:for:', sig.x0, data('tampered')), 0)

  // Sign SHA256Digest directly (no double-hashing) and verify against raw message
  const digest = swift('_$s9CryptoKit6SHA256V4hash4dataAA0B6DigestVx_t10Foundation12DataProtocolRzlFZ', { 0: message }).x0
  const digestSig = swift('_$s9CryptoKit4P256O7SigningO10PrivateKeyV9signature3forAC14ECDSASignatureVx_tKAA6DigestRzlF', { 0: digest, 20: priv })
  assert.equal(digestSig.err, 0)
  assert.equal(send(pub, 'isValidSignature:for:', digestSig.x0, message), 1)
  assert.equal(send(pub, 'isValidSignature:for:', digestSig.x0, digest), 1)

  // P256.KeyAgreement ECDH + SharedSecret.hkdfDerivedSymmetricKey via Swift ABI
  const kaA = swift('_$s9CryptoKit4P256O12KeyAgreementO10PrivateKeyVAEycfC').x0
  const kaB = swift('_$s9CryptoKit4P256O12KeyAgreementO10PrivateKeyVAEycfC').x0
  const kaPubA = send(kaA, 'publicKey')
  const kaPubB = send(kaB, 'publicKey')
  const ssAB = swift('_$s9CryptoKit4P256O12KeyAgreementO10PrivateKeyV015sharedSecretFromdE04withAA06SharedH0VAC06PublicG0V_tKF', { 0: kaPubB, 20: kaA })
  const ssBA = swift('_$s9CryptoKit4P256O12KeyAgreementO10PrivateKeyV015sharedSecretFromdE04withAA06SharedH0VAC06PublicG0V_tKF', { 0: kaPubA, 20: kaB })
  assert.equal(ssAB.err, 0)
  assert.equal(ssBA.err, 0)
  assert.deepEqual(prop(send(ssAB.x0, 'rawRepresentation')), prop(send(ssBA.x0, 'rawRepresentation')))

  const sha256Meta = swift('_$s9CryptoKit6SHA256VMa').x0
  const symKey = swift('_$s9CryptoKit12SharedSecretV20hkdfDerivedSymmetricKey5using4salt10sharedInfo15outputByteCountAA0fG0Vxm_q_q0_SitAA12HashFunctionRz10Foundation12DataProtocolR_AlMR0_r1_lF', {
    0: sha256Meta, 1: data('salt'), 2: data('info'), 3: 32, 20: ssAB.x0,
  }).x0
  assert.equal(send(symKey, 'bitCount'), 256)

  // ChaChaPoly seal & open using the derived key via Swift ABI
  const sealed = swift('_$s9CryptoKit10ChaChaPolyO4seal_5using5nonce14authenticatingAC9SealedBoxVx_AA12SymmetricKeyVAC5NonceVSgq_tK10Foundation12DataProtocolRzAlMR_r0_lFZ', {
    0: data('secret-p256-session'), 1: symKey, 2: 0, 3: data('aad'),
  })
  assert.equal(sealed.err, 0)
  const opened = swift('_$s9CryptoKit10ChaChaPolyO4open_5using14authenticating10Foundation4DataVAC9SealedBoxV_AA12SymmetricKeyVxtKAF0G8ProtocolRzlFZ', {
    0: sealed.x0, 1: symKey, 2: data('aad'),
  })
  assert.equal(opened.err, 0)
  assert.equal(dec.decode(prop(opened.x0)), 'secret-p256-session')

  // Error handling on invalid P256 raw public key
  const badPub = swift('_$s9CryptoKit4P256O7SigningO9PublicKeyV17rawRepresentationAEx_tKc10Foundation15ContiguousBytesRzlufC', { 0: data(new Uint8Array(10)) })
  assert.equal(badPub.x0, 0)
  assert.equal(g.objName(badPub.err), 'NSError')
  assert.equal(prop(badPub.err).domain, 'CryptoKit.CryptoKitError')
})

// ============================================================================
// 3. NSBundle.bundleWithPath: / bundleWithURL: (UnityFramework.framework & sub-bundles)
// ============================================================================

test('NSBundle.bundleWithPath: and bundleWithURL: load frameworks, resolve Info.plist and sub-bundle resources', t => {
  const unityPlist = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>com.unity3d.framework</string>
  <key>CFBundleName</key><string>UnityFramework</string>
  <key>CFBundleExecutable</key><string>UnityFramework</string>
  <key>CFBundleShortVersionString</key><string>2022.3.1</string>
</dict></plist>`
  const resources = {
    'Items/config.json': encodedResource(enc.encode('{"env":"prod"}')),
    'Frameworks/UnityFramework.framework/Info.plist': encodedResource(enc.encode(unityPlist)),
    'Frameworks/UnityFramework.framework/Data/boot.config': encodedResource(enc.encode('gfx-enable-metal=1')),
    'Frameworks/UnityFramework.framework/splash.png': encodedResource(Uint8Array.of(0x89, 0x50, 0x4e, 0x47)),
  }

  for (const GuestClass of [Foundation, Views]) {
    const { g, cls, str, send, prop, slot } = makeGuest(t, {
      app: { title: 'GameApp', bundle: 'com.example.game', version: '1.0' },
      resources,
    }, GuestClass)

    const bundleCls = cls('NSBundle')
    const main = send(bundleCls, 'mainBundle')
    assert.equal(send(main, 'isLoaded'), 1)
    assert.equal(prop(send(main, 'bundlePath')), '/app')
    assert.equal(prop(send(main, 'resourcePath')), '/app')

    // bundleWithPath:@"/app" returns mainBundle
    assert.equal(send(bundleCls, 'bundleWithPath:', str('/app')), main)
    assert.equal(send(bundleCls, 'bundleWithURL:', g.object('NSURL', 'file:///app/')), main)

    // Raw Unity IPA pattern: [NSBundle bundleWithPath:[[[NSBundle mainBundle] bundlePath] stringByAppendingString:@"/Frameworks/UnityFramework.framework"]]
    const fwPath = send(send(main, 'bundlePath'), 'stringByAppendingString:', str('/Frameworks/UnityFramework.framework'))
    assert.equal(prop(fwPath), '/app/Frameworks/UnityFramework.framework')
    const fw = send(bundleCls, 'bundleWithPath:', fwPath)
    assert.ok(fw > 0 && fw !== main)
    assert.equal(prop(send(fw, 'bundlePath')), '/app/Frameworks/UnityFramework.framework')
    assert.equal(prop(send(fw, 'resourcePath')), '/app/Frameworks/UnityFramework.framework')
    assert.equal(prop(send(fw, 'bundleURL')), 'file:///app/Frameworks/UnityFramework.framework/')
    assert.equal(prop(send(fw, 'executablePath')), '/app/Frameworks/UnityFramework.framework/UnityFramework')

    // Parsed Info.plist metadata
    const fwInfo = prop(send(fw, 'infoDictionary'))
    assert.equal(fwInfo.CFBundleIdentifier, 'com.unity3d.framework')
    assert.equal(fwInfo.CFBundleName, 'UnityFramework')
    assert.equal(fwInfo.CFBundleShortVersionString, '2022.3.1')
    assert.equal(prop(send(fw, 'bundleIdentifier')), 'com.unity3d.framework')
    assert.equal(prop(send(fw, 'objectForInfoDictionaryKey:', str('CFBundleShortVersionString'))), '2022.3.1')
    assert.equal(send(bundleCls, 'bundleWithIdentifier:', str('com.unity3d.framework')), fw)

    // Load lifecycle
    assert.equal(send(fw, 'isLoaded'), 0)
    assert.equal(send(fw, 'load'), 1)
    assert.equal(send(fw, 'isLoaded'), 1)

    // Same path via bundleWithURL: returns the same cached bundle instance (still loaded!)
    const fwUrl = g.object('NSURL', 'file:///app/Frameworks/UnityFramework.framework')
    const fwAgain = send(bundleCls, 'bundleWithURL:', fwUrl)
    assert.equal(fwAgain, fw)
    assert.equal(send(fwAgain, 'isLoaded'), 1)

    // Unload & loadAndReturnError:
    assert.equal(send(fw, 'unload'), 1)
    assert.equal(send(fw, 'isLoaded'), 0)
    const errSlot = slot(12345)
    assert.equal(send(fw, 'loadAndReturnError:', errSlot), 1)
    assert.equal(g.ptr(errSlot), 0)
    assert.equal(send(fw, 'isLoaded'), 1)

    // Sub-bundle resource lookups (URLForResource & pathForResource)
    const bootUrl = send(fw, 'URLForResource:withExtension:subdirectory:', str('boot'), str('config'), str('Data'))
    assert.equal(prop(bootUrl), 'file:///app/Frameworks/UnityFramework.framework/Data/boot.config')
    const splashPath = send(fw, 'pathForResource:ofType:', str('splash'), str('png'))
    assert.equal(prop(splashPath), '/app/Frameworks/UnityFramework.framework/splash.png')

    // Sub-bundle in writable VFS without Info.plist synthesizes metadata and resolves VFS files
    const fm = send(cls('NSFileManager'), 'defaultManager')
    assert.equal(send(fm, 'createFileAtPath:contents:attributes:',
      str('/guest/Documents/Custom.bundle/levels.json'), g.object('NSData', enc.encode('[1,2,3]')), 0), 1)
    const vfsBundle = send(bundleCls, 'bundleWithPath:', str('/guest/Documents/Custom.bundle'))
    assert.ok(vfsBundle > 0)
    assert.equal(prop(send(vfsBundle, 'bundleIdentifier')), 'com.example.game.Custom')
    assert.equal(prop(send(vfsBundle, 'pathForResource:ofType:', str('levels'), str('json'))), '/guest/Documents/Custom.bundle/levels.json')
    assert.equal(prop(send(vfsBundle, 'URLForResource:withExtension:', str('levels'), str('json'))), 'file:///guest/Documents/Custom.bundle/levels.json')

    // Invalid / nil path returns nil
    assert.equal(send(bundleCls, 'bundleWithPath:', 0), 0)
    assert.equal(send(bundleCls, 'bundleWithPath:', str('')), 0)
    assert.equal(send(bundleCls, 'bundleWithURL:', 0), 0)
  }
})

// ============================================================================
// 4. NSFileManager Parity (Bundle Dirs, Nonexistent /app Paths, Copy/Move/Enum/Attrs)
// ============================================================================

test('NSFileManager handles bundle directories, nonexistent /app paths, copy, move, enumerate and attributes', t => {
  const resources = {
    'Items/alpha.json': encodedResource(enc.encode('{"a":1}')),
    'Items/beta.txt': encodedResource(enc.encode('hello world')),
  }
  const { g, cls, str, data, send, prop, slot } = makeGuest(t, { resources })
  const fm = send(cls('NSFileManager'), 'defaultManager')
  const isDir = slot(0)
  const err = slot(0)

  // Existing bundle file vs bundle directory vs nonexistent /app path
  assert.equal(send(fm, 'fileExistsAtPath:isDirectory:', str('/app/Items/alpha.json'), isDir), 1)
  assert.equal(g.byte(isDir), 0)
  assert.equal(send(fm, 'fileExistsAtPath:isDirectory:', str('/app/Items'), isDir), 1)
  assert.equal(g.byte(isDir), 1)
  assert.equal(send(fm, 'fileExistsAtPath:isDirectory:', str('/app'), isDir), 1)
  assert.equal(g.byte(isDir), 1)
  assert.equal(send(fm, 'fileExistsAtPath:isDirectory:', str('/app/does-not-exist.txt'), isDir), 0)
  assert.equal(g.byte(isDir), 0)

  // Listing read-only bundle directory
  const bundleNames = prop(send(fm, 'contentsOfDirectoryAtPath:error:', str('/app/Items'), err)).map(prop).sort()
  assert.deepEqual(bundleNames, ['alpha.json', 'beta.txt'])
  const bundleUrls = prop(send(fm, 'contentsOfDirectoryAtURL:includingPropertiesForKeys:options:error:',
    g.object('NSURL', 'file:///app/Items/'), 0, 0, err)).map(prop).sort()
  assert.deepEqual(bundleUrls, ['file:///app/Items/alpha.json', 'file:///app/Items/beta.txt'])

  // Copying bundle file into writable Documents succeeds; moving or copying into /app fails with 513
  assert.equal(send(fm, 'copyItemAtPath:toPath:error:', str('/app/Items/beta.txt'), str('/guest/Documents/beta.txt'), err), 1)
  assert.equal(dec.decode(prop(send(fm, 'contentsAtPath:', str('/guest/Documents/beta.txt')))), 'hello world')

  assert.equal(send(fm, 'moveItemAtPath:toPath:error:', str('/app/Items/beta.txt'), str('/guest/Documents/moved.txt'), err), 0)
  assert.equal(prop(g.ptr(err)).code, 513)

  assert.equal(send(fm, 'copyItemAtPath:toPath:error:', str('/guest/Documents/beta.txt'), str('/app/injected.txt'), err), 0)
  assert.equal(prop(g.ptr(err)).code, 513)

  // Attributes check (NSFileSize, NSFileType, NSFileModificationDate)
  const attrsPtr = send(fm, 'attributesOfItemAtPath:error:', str('/guest/Documents/beta.txt'), err)
  const attrs = prop(attrsPtr)
  assert.equal(attrs.NSFileSize, 11)
  assert.equal(attrs.NSFileType, 'NSFileTypeRegular')
  assert.ok(attrs.NSFileModificationDate instanceof Date)

  // Create directory, hidden file, enumerate with & without skipsHiddenFiles, move & delete
  assert.equal(send(fm, 'createDirectoryAtPath:withIntermediateDirectories:attributes:error:', str('/guest/Documents/dir'), 1, 0, err), 1)
  assert.equal(send(fm, 'createFileAtPath:contents:attributes:', str('/guest/Documents/dir/visible.txt'), data('vis'), 0), 1)
  assert.equal(send(fm, 'createFileAtPath:contents:attributes:', str('/guest/Documents/dir/.hidden'), data('hid'), 0), 1)

  const allEntries = prop(send(fm, 'contentsOfDirectoryAtPath:error:', str('/guest/Documents/dir'), err)).map(prop).sort()
  assert.deepEqual(allEntries, ['.hidden', 'visible.txt'])
  const nonHiddenUrls = prop(send(fm, 'contentsOfDirectoryAtURL:includingPropertiesForKeys:options:error:',
    g.object('NSURL', 'file:///guest/Documents/dir/'), 0, 4, err)).map(prop)
  assert.deepEqual(nonHiddenUrls, ['file:///guest/Documents/dir/visible.txt'])

  assert.equal(send(fm, 'moveItemAtPath:toPath:error:', str('/guest/Documents/dir/visible.txt'), str('/guest/Documents/dir/renamed.txt'), err), 1)
  assert.equal(send(fm, 'fileExistsAtPath:', str('/guest/Documents/dir/visible.txt')), 0)
  assert.equal(dec.decode(prop(send(fm, 'contentsAtPath:', str('/guest/Documents/dir/renamed.txt')))), 'vis')
})

// ============================================================================
// 5. NSURLCache & NSCachedURLResponse
// ============================================================================

test('NSURLCache and NSCachedURLResponse support store, lookup, removal, capacity eviction and isolation', t => {
  const { g, cls, str, data, dict, send, prop, makeBlock } = makeGuest(t)
  const cacheCls = cls('NSURLCache')
  const cachedCls = cls('NSCachedURLResponse')
  const reqCls = cls('NSURLRequest')
  const mutReqCls = cls('NSMutableURLRequest')
  const respCls = cls('NSHTTPURLResponse')
  const urlCls = cls('NSURL')

  // sharedURLCache singleton and default capacities
  const shared = send(cacheCls, 'sharedURLCache')
  assert.equal(send(cacheCls, 'sharedURLCache'), shared)
  assert.equal(send(shared, 'memoryCapacity'), 4 * 1024 * 1024)
  assert.equal(send(shared, 'diskCapacity'), 20 * 1024 * 1024)
  assert.equal(send(shared, 'currentMemoryUsage'), 0)

  // Construct request & NSCachedURLResponse
  const url1 = send(urlCls, 'URLWithString:', str('https://api.example.invalid/v1/feed'))
  const req1 = send(reqCls, 'requestWithURL:', url1)
  const req1Duplicate = send(reqCls, 'requestWithURL:', send(urlCls, 'URLWithString:', str('https://api.example.invalid/v1/feed')))
  const postReq1 = send(mutReqCls, 'requestWithURL:', url1)
  send(postReq1, 'setHTTPMethod:', str('POST'))

  const httpResp = send(send(respCls, 'alloc'), 'initWithURL:statusCode:HTTPVersion:headerFields:',
    url1, 200, str('HTTP/1.1'), dict({ 'Content-Type': 'application/json' }))
  const payload = enc.encode('{"items":[1,2,3]}')
  const cachedResp = send(send(cachedCls, 'alloc'), 'initWithResponse:data:', httpResp, data(payload))
  assert.equal(send(cachedResp, 'response'), httpResp)
  assert.deepEqual(prop(send(cachedResp, 'data')), payload)
  assert.equal(send(cachedResp, 'storagePolicy'), 0)

  // Store & retrieve across distinct NSURLRequest objects with matching URL & method
  assert.equal(send(shared, 'cachedResponseForRequest:', req1), 0)
  send(shared, 'storeCachedResponse:forRequest:', cachedResp, req1)
  assert.equal(send(shared, 'currentMemoryUsage'), payload.length)
  const hit = send(shared, 'cachedResponseForRequest:', req1Duplicate)
  assert.equal(hit, cachedResp)
  assert.equal(send(send(hit, 'response'), 'statusCode'), 200)
  assert.deepEqual(prop(send(hit, 'data')), payload)

  // Different HTTP method (POST vs GET) is a distinct cache key
  assert.equal(send(shared, 'cachedResponseForRequest:', postReq1), 0)

  // Storage policy NotAllowed (2) is not cached
  const urlNoStore = send(urlCls, 'URLWithString:', str('https://api.example.invalid/v1/secret'))
  const reqNoStore = send(reqCls, 'requestWithURL:', urlNoStore)
  const userInfo = dict({ tag: 'private' })
  const noStoreResp = send(send(cachedCls, 'alloc'), 'initWithResponse:data:userInfo:storagePolicy:',
    httpResp, data('secret'), userInfo, 2)
  assert.equal(send(noStoreResp, 'userInfo'), userInfo)
  assert.equal(send(noStoreResp, 'storagePolicy'), 2)
  send(shared, 'storeCachedResponse:forRequest:', noStoreResp, reqNoStore)
  assert.equal(send(shared, 'cachedResponseForRequest:', reqNoStore), 0)

  // Remove single entry & remove all
  send(shared, 'removeCachedResponseForRequest:', req1Duplicate)
  assert.equal(send(shared, 'cachedResponseForRequest:', req1), 0)
  assert.equal(send(shared, 'currentMemoryUsage'), 0)

  // Capacity & eviction on custom cache (and setSharedURLCache:)
  const custom = send(send(cacheCls, 'alloc'), 'initWithMemoryCapacity:diskCapacity:diskPath:', 20, 0, 0)
  assert.equal(send(custom, 'memoryCapacity'), 20)
  assert.equal(send(custom, 'diskCapacity'), 0)
  send(cacheCls, 'setSharedURLCache:', custom)
  assert.equal(send(cacheCls, 'sharedURLCache'), custom)

  const rA = send(reqCls, 'requestWithURL:', send(urlCls, 'URLWithString:', str('https://cdn.example.invalid/a')))
  const rB = send(reqCls, 'requestWithURL:', send(urlCls, 'URLWithString:', str('https://cdn.example.invalid/b')))
  const rC = send(reqCls, 'requestWithURL:', send(urlCls, 'URLWithString:', str('https://cdn.example.invalid/c')))
  const cA = send(send(cachedCls, 'alloc'), 'initWithResponse:data:', httpResp, data(new Uint8Array(10)))
  const cB = send(send(cachedCls, 'alloc'), 'initWithResponse:data:', httpResp, data(new Uint8Array(10)))
  const cC = send(send(cachedCls, 'alloc'), 'initWithResponse:data:', httpResp, data(new Uint8Array(10)))

  send(custom, 'storeCachedResponse:forRequest:', cA, rA)
  send(custom, 'storeCachedResponse:forRequest:', cB, rB)
  assert.equal(send(custom, 'currentMemoryUsage'), 20)
  // Adding cC (10B) exceeds 20B capacity -> oldest entry (rA) evicted
  send(custom, 'storeCachedResponse:forRequest:', cC, rC)
  assert.equal(send(custom, 'cachedResponseForRequest:', rA), 0)
  assert.equal(send(custom, 'cachedResponseForRequest:', rB), cB)
  assert.equal(send(custom, 'cachedResponseForRequest:', rC), cC)
  assert.equal(send(custom, 'currentMemoryUsage'), 20)

  // Lowering memoryCapacity evicts excess entries
  send(custom, 'setMemoryCapacity:', 10)
  assert.equal(send(custom, 'memoryCapacity'), 10)
  assert.equal(send(custom, 'cachedResponseForRequest:', rB), 0)
  assert.equal(send(custom, 'cachedResponseForRequest:', rC), cC)
  assert.equal(send(custom, 'currentMemoryUsage'), 10)

  // DataTask helpers
  const session = send(cls('NSURLSession'), 'sharedSession')
  const task = send(session, 'dataTaskWithRequest:', rC)
  const done = makeBlock()
  send(custom, 'getCachedResponseForDataTask:completionHandler:', task, done.p)
  done.reuse()
  while (g.workQueue.length) g.workQueue.shift()()
  assert.equal(done.count(), 1)
  assert.equal(done.arg1(), cC)

  send(custom, 'removeAllCachedResponses')
  assert.equal(send(custom, 'cachedResponseForRequest:', rC), 0)
  assert.equal(send(custom, 'currentMemoryUsage'), 0)

  // Swift init _$sSo10NSURLCacheC10FoundationE14memoryCapacity04diskD09directoryABSi_SiAC3URLVSgtcfC
  const swiftCache = Number(g.call(g.symbol('_$sSo10NSURLCacheC10FoundationE14memoryCapacity04diskD09directoryABSi_SiAC3URLVSgtcfC'), { 0: 1024, 1: 4096, 2: 0 })[0])
  assert.equal(send(swiftCache, 'memoryCapacity'), 1024)
  assert.equal(send(swiftCache, 'diskCapacity'), 4096)
  send(swiftCache, 'setDiskCapacity:', 8192)
  assert.equal(send(swiftCache, 'diskCapacity'), 8192)

  // Cross-guest isolation: another guest has its own fresh sharedURLCache
  const other = makeGuest(t)
  const otherCache = other.send(other.cls('NSURLCache'), 'sharedURLCache')
  assert.equal(other.send(otherCache, 'memoryCapacity'), 4 * 1024 * 1024)
  assert.equal(other.send(otherCache, 'currentMemoryUsage'), 0)
})
