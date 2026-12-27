import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import makeStoreKitCore from '../runtime/wasm/ios-storekit-core.mjs'
import * as storeKit from '../runtime/ios/storekit.mjs'
import * as auth from '../runtime/ios/auth.mjs'

const engine = makeStoreKitCore({})
const b64url = value => Buffer.from(value).toString('base64url')

test('ios-storekit-core is a pure zero-unsafe, zero-import, zero-ld_flags Blood Wasm engine', () => {
  const source = readFileSync('blood/ios-storekit-core/src/lib.blood', 'utf8')
  const tests = readFileSync('blood/ios-storekit-core/src/lib_tests.blood', 'utf8')
  const manifest = readFileSync('blood/ios-storekit-core/package.blood', 'utf8')
  const abi = JSON.parse(readFileSync('blood/ios-storekit-core/abi.json', 'utf8'))
  const generated = readFileSync('runtime/wasm/ios-storekit-core.mjs', 'utf8')

  assert.equal(abi.name, 'ios-storekit-core')
  assert.deepEqual(abi.imports, [])
  assert.equal(abi.ws.kind, 'bytes')
  assert.equal(abi.ws.count, 1048576)
  assert.ok(!/std\.Unsafe|\bextern\b/.test(source), 'engine must stay zero-unsafe with no host externs')
  assert.ok(!/std\.Unsafe|\bextern\b/.test(tests), 'native tests must stay zero-unsafe')
  assert.ok(!/\blet\s+mut\b/.test(source), 'Blood code must use let, not let mut')
  assert.ok(!/^\s*static\b/m.test(source), 'Blood code must not declare static globals')
  assert.ok(!/ld_flags/.test(manifest), 'pure Wasm package must not declare wasm-only ld_flags')
  assert.match(manifest, /name:\s*"ios-storekit-core"/)
  assert.match(tests, /test "storekit product identifiers/)
  assert.match(tests, /test "jws compact composition/)
  assert.match(tests, /test "siwa authorization url/)

  assert.match(generated, /"imports":\[\]/)
  assert.equal(engine.blood, true)
  assert.ok(engine.bytes instanceof Uint8Array)
  assert.equal(engine.bytes.length, 1048576)
  assert.ok(engine.cells instanceof BigUint64Array)
  for (const spec of abi.exports) {
    assert.equal(typeof engine[spec.name], 'function', `missing export ${spec.name}`)
  }
})

test('StoreKit products validate identifiers, titles, prices and summaries', () => {
  for (const id of ['com.example.pro', 'org.app.plus', 'org.app.lifetime_access', 'com.example.coins100', 'pkg.a']) {
    assert.equal(engine.product_identifier_valid(id), true, id)
    assert.equal(engine.product_id_valid(id), true, id)
  }
  for (const id of ['', 'single', 'com..example', '.com.example', 'com.example.', 'com example', 'invalid.foo', 'bad.foo', 'unknown.foo']) {
    assert.equal(engine.product_identifier_valid(id), false, id)
  }
  assert.equal(engine.default_product_title('com.example.pro'), 'Pro')
  assert.equal(engine.default_product_title('org.app.lifetime_access'), 'Lifetime Access')
  assert.equal(engine.default_product_title('com.example.my-item'), 'My Item')

  assert.equal(engine.price_valid(0), true)
  assert.equal(engine.price_valid(999), true)
  assert.equal(engine.price_valid(-1), false)
  assert.equal(engine.format_price_cents(999), '9.99')
  assert.equal(engine.format_price_cents(5), '0.05')
  assert.equal(engine.format_price_cents(-1250), '-12.50')
  assert.equal(engine.format_price(999, 'USD'), '$9.99')
  assert.equal(engine.price_format(199, 'eur'), '€1.99')
  assert.equal(engine.format_price(500, 'JPY'), '¥5.00')
  assert.equal(engine.format_price(1250, 'XYZ'), 'XYZ 12.50')
  assert.equal(engine.format_price(1250, ''), '12.50')

  const summary = JSON.parse(engine.product_summary_json('com.example.pro', 'Pro "Unlock"', 999, 'USD'))
  assert.deepEqual(summary, {
    valid: true,
    productIdentifier: 'com.example.pro',
    localizedTitle: 'Pro "Unlock"',
    price: '9.99',
    formattedPrice: '$9.99',
    priceMinorUnits: 999,
    currency: 'USD',
  })
  assert.deepEqual(JSON.parse(engine.product_summary_json('invalid.product', 'Bad', 100, 'USD')), { valid: false })
  assert.equal(storeKit.validProductIdentifier('com.example.pro'), true)
  assert.equal(storeKit.defaultProductTitle('com.example.pro'), 'Pro')
  assert.equal(storeKit.formatProductPrice(999, 'USD'), '$9.99')
  assert.equal(storeKit.storeKitProductSummary({ productIdentifier: 'com.example.pro', localizedTitle: 'Pro', priceMinorUnits: 999, currency: 'USD' }), engine.product_summary_json('com.example.pro', 'Pro', 999, 'USD'))
})

test('StoreKit transaction, entitlement and subscription rules format and validate', () => {
  assert.equal(engine.transaction_status_valid(1), true)
  assert.equal(engine.transaction_status_valid(4), true)
  assert.equal(engine.transaction_status_valid(0), false)
  assert.equal(engine.transaction_status_valid(5), false)
  assert.equal(engine.transaction_status_name(1), 'purchased')
  assert.equal(engine.transaction_status_name(2), 'failed')
  assert.equal(engine.transaction_status_name(3), 'restored')
  assert.equal(engine.transaction_status_name(4), 'deferred')
  assert.equal(engine.transaction_status_name(99), 'unknown')
  assert.equal(engine.transaction_identifier_valid('sim-tx-1'), true)
  assert.equal(engine.transaction_identifier_valid('old-1'), true)
  assert.equal(engine.transaction_identifier_valid('bad id'), false)
  assert.deepEqual(JSON.parse(engine.transaction_summary_json('sim-tx-1', 'com.example.pro', 1, 2)), {
    valid: true,
    transactionIdentifier: 'sim-tx-1',
    productIdentifier: 'com.example.pro',
    status: 1,
    statusName: 'purchased',
    quantity: 2,
    finished: true,
  })
  assert.deepEqual(JSON.parse(engine.transaction_summary_json('sim-tx-1', 'com.example.pro', 2, 1)).finished, false)
  assert.deepEqual(JSON.parse(engine.transaction_summary_json('sim-tx-1', 'com.example.pro', 1, 0)), { valid: false })

  assert.equal(engine.entitlement_active('com.example.pro', 1, 0, 1000), true)
  assert.equal(engine.entitlement_active('com.example.pro', 3, 2000, 1000), true)
  assert.equal(engine.entitlement_active('com.example.pro', 1, 1000, 1000), false)
  assert.equal(engine.entitlement_active('com.example.pro', 2, 0, 1000), false)
  assert.equal(engine.entitlement_active('invalid.product', 1, 0, 1000), false)
  assert.deepEqual(JSON.parse(engine.entitlement_summary_json('com.example.pro', 'sim-tx-1', 1, 0, 1000)), {
    valid: true,
    productIdentifier: 'com.example.pro',
    transactionIdentifier: 'sim-tx-1',
    status: 1,
    active: true,
    expiresAt: 0,
  })
  assert.deepEqual(JSON.parse(engine.entitlement_summary_json('com.example.pro', 'sim-tx-1', 1, 500, 1000)).active, false)
  assert.deepEqual(JSON.parse(engine.entitlement_summary_json('com.example.pro', 'sim-tx-1', 1, -1, 1000)), { valid: false })

  assert.equal(engine.subscription_period_valid(1, 1), true)
  assert.equal(engine.subscription_period_valid(4, 1), true)
  assert.equal(engine.subscription_period_valid(0, 1), false)
  assert.equal(engine.subscription_period_valid(3, 0), false)
  assert.equal(engine.subscription_period_name(1), 'day')
  assert.equal(engine.subscription_period_name(2), 'week')
  assert.equal(engine.subscription_period_name(3), 'month')
  assert.equal(engine.subscription_period_name(4), 'year')
  assert.equal(engine.subscription_period_iso(1, 1), 'P1D')
  assert.equal(engine.subscription_period_iso(2, 2), 'P2W')
  assert.equal(engine.subscription_period_iso(3, 1), 'P1M')
  assert.equal(engine.subscription_period_iso(4, 1), 'P1Y')
  assert.equal(engine.subscription_period_iso(0, 1), '')
  assert.equal(engine.subscription_status_valid(1), true)
  assert.equal(engine.subscription_status_valid(5), true)
  assert.equal(engine.subscription_status_valid(0), false)
  assert.equal(engine.subscription_status_name(1), 'active')
  assert.equal(engine.subscription_status_name(2), 'expired')
  assert.equal(engine.subscription_status_name(3), 'billing_retry')
  assert.equal(engine.subscription_status_name(4), 'grace_period')
  assert.equal(engine.subscription_status_name(5), 'revoked')
  assert.equal(engine.subscription_active(1, 0, 0, 1000), true)
  assert.equal(engine.subscription_active(1, 2000, 0, 1000), true)
  assert.equal(engine.subscription_active(1, 1000, 0, 1000), false)
  assert.equal(engine.subscription_active(4, 500, 1500, 1000), true)
  assert.equal(engine.subscription_active(4, 500, 500, 1000), false)
  const sub = JSON.parse(engine.subscription_summary_json('com.example.pro', 'sim-tx-1', 1, 3, 1, 2000, 1000))
  assert.deepEqual(sub, {
    valid: true,
    productIdentifier: 'com.example.pro',
    originalTransactionIdentifier: 'sim-tx-1',
    status: 1,
    statusName: 'active',
    periodUnit: 'month',
    periodCount: 1,
    periodISO8601: 'P1M',
    active: true,
    expiresAt: 2000,
  })
  assert.deepEqual(JSON.parse(engine.subscription_summary_json('com.example.pro', 'sim-tx-1', 1, 3, 1, 500, 1000)).active, false)
  assert.deepEqual(JSON.parse(engine.subscription_summary_json('com.example.pro', 'sim-tx-1', 9, 3, 1, 2000, 1000)), { valid: false })
  assert.deepEqual(JSON.parse(engine.subscription_plan_json('com.example.pro', 3, 1, 999, 'USD')), {
    valid: true,
    productIdentifier: 'com.example.pro',
    periodISO8601: 'P1M',
    price: '9.99',
    formattedPrice: '$9.99',
    currency: 'USD',
  })

  // Runtime-facing wrappers delegate to the same engine.
  assert.equal(storeKit.validTransactionStatus(1), true)
  assert.equal(storeKit.transactionStatusName(3), 'restored')
  assert.equal(storeKit.validTransactionIdentifier('sim-tx-1'), true)
  assert.equal(storeKit.isEntitlementActive({ productIdentifier: 'com.example.pro', status: 1, expiresAt: 2000 }, 1000), true)
  assert.equal(storeKit.validSubscriptionStatus(4), true)
  assert.equal(storeKit.subscriptionStatusName(4), 'grace_period')
  assert.equal(storeKit.subscriptionPeriodISO8601(storeKit.STOREKIT_SUBSCRIPTION_MONTH, 1), 'P1M')
  assert.equal(storeKit.formatStoreKitTransaction({ transactionIdentifier: 'sim-tx-1', productIdentifier: 'com.example.pro', status: 1, quantity: 1 }), engine.transaction_summary_json('sim-tx-1', 'com.example.pro', 1, 1))
})

test('JWS base64url formatting validation parts and expiration work with binary workspaces', () => {
  assert.equal(engine.base64url_encode(new TextEncoder().encode('hello world?')), 'aGVsbG8gd29ybGQ_')
  assert.equal(engine.base64url_encode(new TextEncoder().encode('hello world')), 'aGVsbG8gd29ybGQ')
  assert.equal(engine.base64url_encode(new TextEncoder().encode('f')), 'Zg')
  assert.equal(engine.base64url_encode(new TextEncoder().encode('fo')), 'Zm8')
  assert.equal(engine.base64url_valid('aGVsbG8gd29ybGQ'), true)
  assert.equal(engine.base64url_valid(''), true)
  assert.equal(engine.base64url_valid('abc='), false)
  assert.equal(engine.base64url_valid('ab+c'), false)
  assert.equal(engine.base64url_valid('a'), false)
  assert.equal(engine.base64url_valid('Zh'), false)

  assert.equal(engine.base64url_decode('aGVsbG8gd29ybGQ'), 11)
  assert.equal(Buffer.from(engine.bytes.slice(0, 11)).toString('utf8'), 'hello world')
  assert.equal(engine.base64url_decode('_-8'), 2)
  assert.deepEqual([...engine.bytes.slice(0, 2)], [255, 239])
  assert.equal(engine.base64url_decode('bad+char'), 0)

  const header = '{"alg":"ES256","kid":"KEY123","typ":"JWT"}'
  const payload = '{"iss":"APPSTORE","transactionId":"20000001","exp":2000,"nested":{"a":1}}'
  const signature = new TextEncoder().encode('signature-bytes')
  const token = engine.jws_compose(header, payload, signature)
  assert.equal(token, `${b64url(header)}.${b64url(payload)}.${b64url(signature)}`)
  assert.equal(engine.jws_compact_valid(token), true)
  assert.equal(engine.validate_jws(token), true)
  assert.equal(engine.jws_part(token, 0), b64url(header))
  assert.equal(engine.jws_part(token, 1), b64url(payload))
  assert.equal(engine.jws_part(token, 2), b64url(signature))
  assert.equal(engine.jws_header_json(token), header)
  assert.equal(engine.jws_payload_json(token), payload)
  assert.equal(engine.jws_alg(token), 'ES256')
  assert.equal(engine.jws_kid(token), 'KEY123')
  assert.equal(engine.jws_signing_input(token), `${b64url(header)}.${b64url(payload)}`)
  assert.equal(engine.jws_signature_part(token), b64url(signature))
  assert.equal(engine.jws_signature(token), signature.length)
  assert.equal(Buffer.from(engine.bytes.slice(0, signature.length)).toString('utf8'), 'signature-bytes')
  assert.equal(engine.jws_payload_exp(token), 2000)
  assert.equal(engine.jws_exp_valid(token, 1999), true)
  assert.equal(engine.jws_exp_valid(token, 2000), false)
  assert.equal(engine.jws_format(b64url(header), b64url(payload), b64url(signature)), token)

  assert.equal(engine.jws_json_object_valid('{}'), true)
  assert.equal(engine.jws_json_object_valid('{"a":[1,2,{"b":true}],"c":null,"d":-1.5e3}'), true)
  assert.equal(engine.jws_json_object_valid('{"s":"quote \\" slash \\\\ unicode \\u00e9"}'), true)
  for (const bad of ['', '[]', '{a:1}', '{"a":1,}', '{"a":01}', '{"a":"unterminated}', '{"a":"\\q"}', '{"a":true} trailing']) {
    assert.equal(engine.jws_json_object_valid(bad), false, bad)
  }
  for (const bad of [
    '',
    'abc',
    `${b64url(header)}.${b64url(payload)}`,
    `${token}.extra`,
    `.${b64url(payload)}.c2ln`,
    `${b64url(header)}..c2ln`,
    `${b64url(header)}.${b64url(payload)}.`,
    `${b64url('{"alg":"none"}')}.${b64url(payload)}.c2ln`,
    `${b64url('[1]')}.${b64url(payload)}.c2ln`,
    `${b64url(header)}.${b64url('not-json')}.c2ln`,
  ]) {
    assert.equal(engine.jws_compact_valid(bad), false, bad)
  }
  assert.equal(engine.jws_part('bad', 0), '')
  assert.equal(engine.jws_format(b64url(header), b64url('not-json'), 'c2ln'), '')
  assert.equal(engine.jws_compose('not-json', '{}', new Uint8Array([1])), '')
  assert.equal(engine.jws_payload_exp('bad'), -1)

  assert.equal(storeKit.validJwsCompact(token), true)
  assert.equal(storeKit.jwsHeader(token), header)
  assert.equal(storeKit.jwsPayload(token), payload)
  assert.equal(storeKit.jwsAlgorithm(token), 'ES256')
  assert.equal(storeKit.jwsKeyId(token), 'KEY123')
  assert.equal(storeKit.jwsSigningInput(token), engine.jws_signing_input(token))
  assert.equal(storeKit.composeJws(header, payload, 'signature-bytes'), token)
  assert.equal(Buffer.from(storeKit.decodeJwsSignature(token)).toString('utf8'), 'signature-bytes')
  assert.equal(storeKit.formatJwsParts(b64url(header), b64url(payload), b64url(signature)), token)
})

test('ASWebAuthenticationSession and SIWA URL, scope, nonce and token helpers validate and format', () => {
  assert.equal(engine.auth_url_supported('https://appleid.apple.com/auth/authorize?x=1', 'myapp'), true)
  assert.equal(engine.auth_url_supported('http://localhost:8080/login', 'myapp:'), true)
  assert.equal(engine.auth_url_supported('ftp://example.com/login', 'myapp'), false)
  assert.equal(engine.auth_url_supported('https://user:pass@example.com/login', 'myapp'), false)
  assert.equal(engine.auth_url_supported('https://example.com/login', ''), false)
  assert.equal(engine.auth_url_supported('https://example.com/login', '1bad'), false)
  assert.equal(engine.auth_url_supported('not a url', 'myapp'), false)

  assert.equal(engine.auth_callback_valid('sample://app/callback?code=x&state=y', 'sample', 'app', '/callback'), true)
  assert.equal(engine.auth_callback_valid('sample://app/callback?code=x', 'sample:', 'APP', '/callback'), true)
  assert.equal(engine.auth_callback_valid('sample://app/other', 'sample', '', ''), true)
  assert.equal(engine.auth_callback_valid('sample://app/callback', 'other', 'app', '/callback'), false)
  assert.equal(engine.auth_callback_valid('sample://app/callback', 'sample', 'wrong', '/callback'), false)
  assert.equal(engine.auth_callback_valid('sample://app/other', 'sample', 'app', '/callback'), false)
  assert.equal(engine.auth_callback_valid('sample://user@app/callback', 'sample', 'app', '/callback'), false)
  assert.equal(engine.auth_callback_url('myapp:', '', ''), 'myapp:')
  assert.equal(engine.auth_callback_url('myapp', 'app', '/callback'), 'myapp://app/callback')
  assert.equal(engine.auth_callback_url('myapp', 'app', 'callback'), 'myapp://app/callback')
  assert.equal(engine.auth_callback_url('bad scheme', '', ''), '')

  assert.equal(engine.scope_valid('openid profile-1 email_2'), true)
  assert.equal(engine.scope_valid('https://example.com/scope'), true)
  assert.equal(engine.scope_valid(''), false)
  assert.equal(engine.scope_valid('   '), false)
  assert.equal(engine.scope_valid('bad"scope'), false)
  assert.equal(engine.scope_valid('bad\\scope'), false)
  assert.equal(engine.scope_normalize('  email   name  email '), 'email name')
  assert.equal(engine.scope_normalize('name\tname\n'), 'name')
  assert.equal(engine.scope_normalize('openid profile email'), 'openid profile email')
  assert.equal(engine.scope_normalize('   '), '')
  assert.equal(engine.scope_contains('openid profile email', 'profile'), true)
  assert.equal(engine.scope_contains('openid profile email', 'prof'), false)
  assert.equal(engine.scope_contains('openid profile', 'name'), false)
  assert.equal(engine.siwa_scope_valid('name email'), true)
  assert.equal(engine.siwa_scope_valid('email'), true)
  assert.equal(engine.siwa_scope_valid('NAME  name email'), true)
  assert.equal(engine.siwa_scope_valid('openid'), false)
  assert.equal(engine.siwa_scope_valid('name openid'), false)
  assert.equal(engine.siwa_scope_valid(''), false)

  assert.equal(engine.nonce_valid('n-1234567890'), true)
  assert.equal(engine.nonce_valid('a'), true)
  assert.equal(engine.nonce_valid(''), false)
  assert.equal(engine.nonce_valid('has space'), false)
  assert.equal(engine.nonce_strong('abcdefghijklmnop'), true)
  assert.equal(engine.nonce_strong('short'), false)
  assert.equal(engine.nonce_matches('abc123', 'abc123'), true)
  assert.equal(engine.nonce_matches('abc123', 'abc124'), false)
  assert.equal(engine.nonce_matches('abc', 'abcd'), false)
  assert.equal(engine.nonce_matches('', ''), false)
  assert.equal(engine.token_valid('eyJhbGciOiJFUzI1NiJ9.abc.def'), true)
  assert.equal(engine.token_valid(''), false)
  assert.equal(engine.token_valid('has space'), false)
  assert.equal(engine.token_format('abc.def'), 'Bearer abc.def')
  assert.equal(engine.token_format('bad token'), '')

  assert.equal(engine.url_encode_component('a b/c?d=e&x'), 'a%20b%2Fc%3Fd%3De%26x')
  assert.equal(engine.url_decode_component('a%20b%2Fc'), 'a b/c')
  assert.equal(engine.url_decode_component('name+email%21'), 'name email!')
  const callback = 'sample://app/callback?code=abc%2Bd&state=attempt-1'
  assert.equal(engine.auth_query_param(callback, 'code'), 'abc+d')
  assert.equal(engine.auth_query_param(callback, 'state'), 'attempt-1')
  assert.equal(engine.auth_query_param(callback, 'missing'), '')
  assert.equal(engine.auth_response_valid(callback, 'attempt-1'), true)
  assert.equal(engine.auth_response_valid(callback, 'attempt-2'), false)
  assert.equal(engine.auth_response_valid('sample://app/callback?state=attempt-1', 'attempt-1'), false)
  assert.equal(engine.auth_response_valid('sample://app/callback?code=a&code=b&state=attempt-1', 'attempt-1'), false)
  assert.equal(engine.auth_response_valid('sample://app/callback?code=a&error=denied&state=attempt-1', 'attempt-1'), false)
  assert.equal(engine.auth_url_has_result(callback), true)
  assert.equal(engine.auth_url_has_result('sample://app/callback?state=attempt-1'), false)
  assert.equal(engine.auth_error_code('sample://app/callback?error=access_denied&state=x'), 'access_denied')

  const siwa = engine.siwa_authorization_url(
    'com.example.app', 'https://app.example.com/auth/callback',
    'name email', 'state-123', 'nonce-1234567890',
  )
  assert.ok(siwa.startsWith('https://appleid.apple.com/auth/authorize?response_type=code%20id_token'))
  assert.ok(siwa.includes('&response_mode=form_post'))
  assert.ok(siwa.includes('&client_id=com.example.app'))
  assert.ok(siwa.includes('&redirect_uri=https%3A%2F%2Fapp.example.com%2Fauth%2Fcallback'))
  assert.ok(siwa.includes('&scope=name%20email'))
  assert.ok(siwa.includes('&state=state-123'))
  assert.ok(siwa.includes('&nonce=nonce-1234567890'))
  assert.equal(engine.siwa_authorization_valid(siwa), true)
  assert.equal(engine.siwa_authorization_valid('https://evil.example.com/auth/authorize'), false)
  assert.equal(engine.siwa_authorization_valid('https://appleid.apple.com/auth/authorize?client_id=x'), false)
  assert.equal(engine.siwa_authorization_url('', 'https://app.example.com/cb', 'name', 's', 'n'), '')
  assert.equal(engine.siwa_authorization_url('com.example.app', 'http://app.example.com/cb', 'name', 's', 'n'), '')
  assert.equal(engine.siwa_authorization_url('com.example.app', 'https://app.example.com/cb', 'openid', 's', 'n'), '')
  assert.equal(engine.siwa_authorization_url('com.example.app', 'https://app.example.com/cb', 'name email', 'bad state', 'n'), '')

  // Runtime-facing auth wrappers delegate to the engine.
  assert.equal(auth.authUrlSupported('https://appleid.apple.com/auth/authorize', 'myapp'), true)
  assert.equal(auth.authCallbackValid(callback, 'sample', 'app', '/callback'), true)
  assert.equal(auth.formatAuthCallbackUrl('myapp', 'app', '/callback'), 'myapp://app/callback')
  assert.equal(auth.normalizeAuthScope(' email  name email '), 'email name')
  assert.equal(auth.siwaScopeValid('name email'), true)
  assert.equal(auth.validAuthNonce('nonce-1234567890'), true)
  assert.equal(auth.validBearerToken('abc.def'), true)
  assert.equal(auth.formatBearerToken('abc.def'), 'Bearer abc.def')
  assert.equal(auth.formatSiwaAuthorizationUrl({
    clientId: 'com.example.app', redirectUri: 'https://app.example.com/auth/callback',
    scope: 'name email', state: 'state-123', nonce: 'nonce-1234567890',
  }), siwa)
  assert.equal(auth.validSiwaAuthorizationUrl(siwa), true)
  assert.equal(auth.authQueryParam(callback, 'code'), 'abc+d')
  assert.equal(auth.validAuthResponse(callback, 'attempt-1'), true)
  assert.equal(auth.authErrorCode('sample://app/callback?error=denied'), 'denied')
  assert.equal(Buffer.from(auth.decodeBase64Url('aGVsbG8')).toString('utf8'), 'hello')
})
