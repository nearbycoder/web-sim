import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { compileUIKit } from '../scripts/build-uikit.mjs'
import { matchesAuthCallback } from '../runtime/ios/auth.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { digest, unpackIPA } from '../runtime/ios/package.mjs'
import { Views } from '../runtime/ios/views.mjs'

test('web authentication callbacks must match the requested route and unique state', () => {
  const expected = { callback: { scheme: 'example' }, redirect: 'example://auth/return', state: 'abc' }
  for (const invalid of [
    'example://auth/return', 'example://other/return?state=abc', 'other://auth/return?state=abc',
    'example://auth/wrong?state=abc', 'example://auth/return?state=abc&state=abc',
    'example://auth/return?state=abc#state=def', 'example://auth/return?state=def', 'malformed',
  ]) assert.equal(matchesAuthCallback(expected, invalid), false)
  assert.ok(matchesAuthCallback(expected, 'example://auth/return?state=abc&code=fake'))
  assert.ok(matchesAuthCallback(expected, 'example://auth/return#state=abc'))
  const secure = { callback: { scheme: 'https', host: 'example.test', path: '/return' } }
  assert.ok(matchesAuthCallback(secure, 'https://example.test/return'))
  assert.equal(matchesAuthCallback(secure, 'http://example.test/return'), false)
  assert.equal(matchesAuthCallback(secure, 'https://example.test:8080/return'), false)
  assert.equal(matchesAuthCallback(secure, 'https://example.test/wrong'), false)
})

const compiler = process.permission?.has('child') !== false &&
  ['clang', 'ld64.lld'].every(command => spawnSync(command, ['--version']).status === 0)
test('CryptoKit, Foundation data and URL query items round-trip in ARM64 guest memory',
  { skip: !compiler }, async t => {
  const binary = await compileUIKit('examples/uikit/Tally.m')
  const oil = await loadOil(await readFile('public/ios.wasm'))
  const guest = new Views(await MUnicorn(), binary, { oil })
  t.after(() => guest.close())
  guest.begin()
  const call = (symbol, args) => guest.call(guest.symbol(symbol), args)
  const buffer = guest.alloc(32), hash = guest.alloc(8), output = guest.alloc(32)
  const [type] = call('_$s9CryptoKit6SHA256VMa')
  call('_$s9CryptoKit12HashFunctionPxycfCTj', { 0: type, 8: hash })
  for (const part of ['abc', 'def']) {
    guest.write(buffer, new TextEncoder().encode(part))
    call('_$s9CryptoKit12HashFunctionP6update13bufferPointerySW_tFTj', { 0: buffer, 1: buffer + 3, 20: hash })
  }
  call('_$s9CryptoKit12HashFunctionP8finalize6DigestQzyFTj', { 8: output, 20: hash })
  const [a, b] = guest.dataPair(guest.read(output, 32))
  const encoded = call('_$s10Foundation4DataV19base64EncodedString7optionsSSSo27NSDataBase64EncodingOptionsV_tF',
    { 0: 0, 1: a, 2: b })
  assert.equal(guest.swiftString(...encoded), createHash('sha256').update('abcdef').digest('base64'))

  const source = guest.alloc(8), components = guest.alloc(32)
  guest.put(source, guest.object('NSURL', 'sample://host/path?key=a+b&key=%23%26&bare&empty='))
  call('_$s10Foundation13URLComponentsV3url23resolvingAgainstBaseURLACSgAA0G0Vh_SbtcfC', { 0: source, 1: 0, 8: components })
  const [result] = call('_$s10Foundation13URLComponentsV10queryItemsSayAA12URLQueryItemVGSgvg', { 20: components })
  const first = Number(result) + 32
  assert.equal(guest.strAt(first + 16), 'a+b')
  assert.equal(guest.strAt(first + 48), '#&')
  assert.equal(guest.word(first + 88), 0n)
  assert.notEqual(guest.word(first + 120), 0n)
  call('_$s10Foundation13URLComponentsV10queryItemsSayAA12URLQueryItemVGSgvs', { 0: result, 20: components })
  call('_$s10Foundation13URLComponentsV3urlAA3URLVSgvg', { 8: source, 20: components })
  assert.equal(guest.objects.get(guest.ptr(source)).value, 'sample://host/path?key=a%2Bb&key=%23%26&bare&empty=')
})

// Opt in with a local IPA whose initial control starts a PKCE sign-in flow.
// The guest's intent is captured in memory. No browser, account or network is used.
test('an unmodified IPA can cancel, reject, and resume web authentication offline',
  { skip: !process.env.WEB_SIM_AUTH_IPA }, async t => {
  const bytes = await readFile(process.env.WEB_SIM_AUTH_IPA)
  const { app, binary } = await unpackIPA(bytes)
  const oil = await loadOil(await readFile('public/ios.wasm'))
  const calls = [], events = []
  let attempt
  const guest = new Views(await MUnicorn(), binary, {
    oil, bundle: app.bundle,
    authenticate(input) { attempt = input; return { pending: 17 } },
    request({ method, body }) {
      calls.push({ method, hasBody: !!body?.byteLength })
      return { error: -1009 }
    },
    event(event) {
      if (event.kind === 'authentication.result' || event.kind === 'network.request') events.push(event)
    },
  })
  t.after(() => guest.close())
  guest.launch(app.bundle)
  guest.advance()
  const action = Number(process.env.WEB_SIM_AUTH_ACTION || 1)
  for (const mode of ['cancel', 'mismatch', 'denied', 'callback']) {
    attempt = undefined
    guest.activate(action)
    const waiter = guest.waiters.find(w => w.reason === 'authentication')
    assert.ok(waiter && waiter.request === 17 && attempt)
    const parameters = attempt.url.searchParams
    assert.ok(parameters.get('state'))
    assert.ok(/^[A-Za-z0-9_-]{43}$/.test(parameters.get('code_challenge')))
    const url = new URL(parameters.get('redirect_uri'))
    url.searchParams.set('state', mode === 'mismatch' ? 'mismatch' : parameters.get('state'))
    if (mode === 'denied') url.searchParams.set('error', 'access_denied')
    else url.searchParams.set('code', 'test-only')
    const reply = mode === 'cancel' ? { error: 1 } : { url: url.href }
    assert.ok(guest.resume(waiter, guest.authResponse(waiter, reply)))
    assert.equal(guest.resume(waiter), false)
    guest.advance()
    assert.equal(waiter.task.status, 'complete')
    assert.equal(calls.length, mode === 'callback' ? 1 : 0)
    assert.ok(guest.actions.has(action))
  }
  assert.deepEqual(calls, [{ method: 'POST', hasBody: true }])
  assert.deepEqual(events.filter(e => e.kind === 'authentication.result').map(e => e.completed), [false, false, true, true])
  assert.doesNotMatch(JSON.stringify(events), /state|code_challenge|redirect_uri|test-only|access_denied/)
  assert.equal(await digest(binary), app.hashes.executable)
})
