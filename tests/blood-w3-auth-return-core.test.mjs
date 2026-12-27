import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import makeAuthReturnCore from '../runtime/wasm/auth-return-core.mjs'
import {
  authExpectation,
  returnAddress,
  cleanReturnLink,
  formatReturnLink,
  readAuthReturn,
  matchesAuthCallback,
  canOpen,
} from '../runtime/auth-return.mjs'
import {
  originMatches,
  callbackMatches,
  extractFields,
  serializePayload,
  readCallbackLink,
} from '../blood/auth-return-core/client.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const sourceFile = resolve(root, 'blood/auth-return-core/src/lib.blood')
const testSourceFile = resolve(root, 'blood/auth-return-core/src/lib_tests.blood')
const abiFile = resolve(root, 'blood/auth-return-core/abi.json')
const packageFile = resolve(root, 'blood/auth-return-core/package.blood')
const moduleFile = resolve(root, 'runtime/wasm/auth-return-core.mjs')
const api = makeAuthReturnCore({})

function flagsOf(expected) {
  let flags = 0
  if (expected?.redirect != null) flags |= 1
  if (expected?.state != null) flags |= 2
  if (expected?.client != null) flags |= 4
  if (expected?.challenge != null) flags |= 8
  if (expected?.needsCode) flags |= 16
  return flags
}

function engineArgs(expected, value) {
  const callback = expected?.callback ?? {}
  return [
    expected?.provider ?? '',
    expected?.redirect ?? '',
    expected?.state ?? '',
    expected?.client ?? '',
    expected?.challenge ?? '',
    flagsOf(expected),
    callback.scheme ?? '',
    callback.host ?? '',
    callback.path ?? '',
    value,
  ]
}

test('auth-return-core is a zero-unsafe, zero-import Blood Wasm engine', () => {
  assert.ok(existsSync(sourceFile))
  assert.ok(existsSync(testSourceFile))
  const source = readFileSync(sourceFile, 'utf8')
  const packageSource = readFileSync(packageFile, 'utf8')
  const abi = JSON.parse(readFileSync(abiFile, 'utf8'))
  assert.equal(abi.name, 'auth-return-core')
  assert.equal(abi.imports.length, 0)
  assert.deepEqual(abi.ws, null)
  assert.equal(abi.exports.length, 20)
  assert.doesNotMatch(source, /std\.Unsafe|@unsafe|\bextern\b|\blet\s+mut\b|\bstatic\b/)
  assert.doesNotMatch(packageSource, /ld_flags/)
  assert.doesNotMatch(readFileSync(testSourceFile, 'utf8'), /std\.Unsafe|\bextern\b/)

  const generated = readFileSync(moduleFile, 'utf8')
  assert.match(generated, /^\/\/ Generated from blood\/auth-return-core\//)
  assert.match(generated, /bloodModule\('/)
  assert.match(generated, /"imports":\[\]/)
  assert.equal(api.blood, true)
  assert.ok(api.raw && typeof api.raw === 'object')
  const binary = Buffer.from(generated.match(/bloodModule\('([^']+)'/)[1], 'base64')
  assert.equal(new WebAssembly.Module(binary) && WebAssembly.Module.imports(new WebAssembly.Module(binary)).length, 0)
  assert.ok(binary.length < 512 * 1024, `unexpected Wasm size ${binary.length}`)
  for (const spec of abi.exports) assert.equal(typeof api[spec.name], 'function', `missing export ${spec.name}`)
})

test('auth-return-core exports parse URLs, origins, callbacks, fields and payloads', () => {
  const parsed = JSON.parse(api.parse_url('https://user:pass@Example.test:443/p?q=1#f'))
  assert.deepEqual(parsed, {
    valid: true,
    protocol: 'https:',
    scheme: 'https',
    host: 'example.test',
    hostname: 'example.test',
    port: '',
    pathname: '/p',
    query: 'q=1',
    fragment: 'f',
    origin: 'https://example.test',
    username: 'user',
    password: 'pass',
    href: 'https://user:pass@example.test/p?q=1#f',
  })
  assert.deepEqual(JSON.parse(api.parse_url('not a url')), { valid: false })
  assert.equal(api.origin_matches('https://EXAMPLE.test:443/cb', 'https://example.test'), true)
  assert.equal(api.origin_matches('https://example.test/cb', 'https://other.test'), false)
  assert.equal(api.origin_matches('sample://app/cb', 'null'), false)
  assert.equal(api.scheme_matches('sample://app/cb', 'SAMPLE:'), true)
  assert.equal(api.host_matches('https://EXAMPLE.test/x', 'example.test'), true)
  assert.equal(api.callback_matches('sample://app/cb?code=x', 'sample', 'app', '/cb'), true)
  assert.equal(api.callback_matches('sample://user@app/cb', 'sample', 'app', '/cb'), false)
  assert.equal(api.callback_matches('other://app/cb', 'sample', 'app', '/cb'), false)
  assert.equal(api.can_open_url('https://example.test/', true, 'sample'), true)
  assert.equal(api.can_open_url('https://example.test/', true, ''), false)
  assert.equal(api.can_open_url('https://user:pass@example.test/', false, ''), false)
  assert.equal(api.can_open_url('sample://app/cb', false, 'sample'), false)

  const url = 'https://example.test/cb?code=fixture%2Bok&state=attempt-1&error=denied#state=hash-state'
  assert.equal(api.param_value(url, 'code'), 'fixture+ok')
  assert.equal(api.param_count(url, 'state'), 2)
  assert.deepEqual(JSON.parse(api.param_values(url, 'state')), ['attempt-1', 'hash-state'])
  assert.equal(api.auth_state(url), 'attempt-1')
  assert.equal(api.auth_code(url), 'fixture+ok')
  assert.equal(api.auth_error(url), 'denied')
  assert.deepEqual(JSON.parse(api.extract_fields(url)), {
    valid: true,
    state: 'attempt-1',
    code: 'fixture+ok',
    error: 'denied',
    states: ['attempt-1', 'hash-state'],
    codes: ['fixture+ok'],
    errors: ['denied'],
    stateCount: 2,
    codeCount: 1,
    errorCount: 1,
  })
  assert.deepEqual(JSON.parse(api.extract_fields('bad')), {
    valid: false,
    state: null,
    code: null,
    error: null,
    states: [],
    codes: [],
    errors: [],
    stateCount: 0,
    codeCount: 0,
    errorCount: 0,
  })
  assert.deepEqual(JSON.parse(api.serialize_payload('sample://app/callback?code=x', '9')), {
    type: 'result',
    id: '9',
    link: 'sample://app/callback?code=x',
  })
})

test('auth-return-core expectation, return address and cleaning match runtime helpers', () => {
  const start = new URL('https://login.example/authorize')
  start.search = new URLSearchParams({
    response_type: 'code',
    redirect_uri: 'sample://app/callback',
    state: 'attempt-1',
    code_challenge: 'fixture',
  })
  const expected = authExpectation(start, { scheme: 'sample' })
  assert.equal(
    api.auth_expectation(start.href, 'sample', '', ''),
    JSON.stringify(expected),
  )
  assert.equal(
    api.auth_expectation(start.href, 'sample', 'app', '/callback'),
    JSON.stringify(authExpectation(start, { scheme: 'sample', host: 'app', path: '/callback' })),
  )
  assert.equal(api.return_address(expected.redirect, 'sample', '', ''), returnAddress(expected))
  assert.equal(api.return_address('https://evil.test/x', 'sample', 'app', '/callback'), 'sample://app/callback')
  assert.equal(api.return_address('https://evil.test/x', 'sample', '', ''), 'sample:')

  const highlight = ':~:text=Not-,redirecting,-%3F%20Click%20here'
  const response = 'sample://app/callback?code=fixture%2Bok&state=attempt-1'
  for (const value of [
    `  ${response}#${highlight}  `,
    `<${response}>`,
    encodeURIComponent(response + '#' + highlight),
    response,
  ]) {
    assert.equal(api.clean_return_link(value), cleanReturnLink(value))
  }
  const literal = 'sample://app/callback?code=a:~:text=b&state=attempt-1'
  assert.equal(api.clean_return_link(literal), literal)
  assert.equal(api.clean_return_link('invalid%3a%zz'), 'invalid%3a%zz')
})

test('auth-return-core read, format and match rules agree with runtime/auth-return.mjs', () => {
  const start = new URL('https://login.example/authorize')
  start.search = new URLSearchParams({
    response_type: 'code',
    redirect_uri: 'sample://app/callback',
    state: 'attempt-1',
    code_challenge: 'fixture',
  })
  const expected = authExpectation(start, { scheme: 'sample' })
  const response = 'sample://app/callback?code=fixture%2Bok&state=attempt-1'
  const highlight = ':~:text=Not-,redirecting,-%3F%20Click%20here'

  for (const value of [
    response,
    `  ${response}#${highlight}  `,
    `<${response}>`,
    encodeURIComponent(response + '#' + highlight),
    'sample://app/callback#code=fixture%20ok&state=attempt-1' + highlight,
    'sample://app/callback?code=fixture&state=attempt-2',
    'sample://app/callback?code=fixture',
    'sample://app/callback?state=attempt-1&error=',
    'sample://app/callback?state=attempt-1&code=',
    'sample://app/callback?state=attempt-1&code=fixture&code=fixture',
    'sample://app/callback?state=attempt-1&code=fixture#error=denied',
    'sample://app/callback?state=attempt-1&code=fixture#state=attempt-1',
    response.replace('sample:', 'other:'),
    response.replace('sample://', 'sample://user@'),
    'invalid%3a%zz',
    'sample://app/callback?state=attempt-1&error=access_denied',
  ]) {
    assert.deepEqual(readAuthReturn(expected, value), JSON.parse(api.read_auth_return(...engineArgs(expected, value))))
    assert.deepEqual(formatReturnLink(expected, value), JSON.parse(api.format_return_link(...engineArgs(expected, value))))
    assert.equal(matchesAuthCallback(expected, value), api.matches_callback(...engineArgs(expected, value)))
    assert.equal(matchesAuthCallback(expected, value), api.matches_callback(...engineArgs(expected, value)))
  }

  const page = new URL(start)
  page.pathname = '/auth/continue'
  page.searchParams.set('client_id', 'sample-mobile')
  page.searchParams.set('code_challenge_method', 'S256')
  page.searchParams.set('scope', 'a b')
  const continuation = authExpectation(page, { scheme: 'sample' })
  assert.deepEqual(formatReturnLink(continuation, page.href + '#' + highlight), {
    formatted: true,
    value: 'sample://app/callback?state=attempt-1',
    problem: 'page',
  })
  assert.deepEqual(readAuthReturn(continuation, page.href), { problem: 'page' })
  page.searchParams.set('code', 'local+fixture&next=?')
  const read = readAuthReturn(continuation, page.href)
  const result = new URL(read.url)
  assert.equal(result.searchParams.get('code'), 'local+fixture&next=?')
  assert.equal(result.searchParams.get('state'), 'attempt-1')
  assert.deepEqual([...result.searchParams.keys()], ['code', 'state'])
  assert.deepEqual(readAuthReturn(continuation, page.href + '&code=other'), { problem: 'ambiguous' })
  page.host = 'elsewhere.example'
  assert.deepEqual(readAuthReturn(continuation, page.href), { problem: 'route' })
  page.host = 'login.example'
  page.searchParams.set('code_challenge', 'elsewhere')
  assert.deepEqual(readAuthReturn(continuation, page.href), { problem: 'stale' })
  page.searchParams.delete('code_challenge')
  page.searchParams.set('client_id', 'wrong-client')
  assert.deepEqual(readAuthReturn(continuation, page.href), { problem: 'route' })
  page.searchParams.set('client_id', 'sample-mobile')
  page.searchParams.delete('state')
  assert.deepEqual(readAuthReturn(continuation, page.href), { problem: 'incomplete' })

  const scoped = { ...expected, redirect: 'sample://app/callback?workspace=1' }
  assert.equal(matchesAuthCallback(scoped, response), false)
  assert.equal(matchesAuthCallback(scoped, response + '&workspace=1&workspace=2'), false)
  assert.equal(matchesAuthCallback(scoped, response + '&workspace=1'), true)

  assert.equal(canOpen(new URL('https://example.test/file'), false, {}), true)
  assert.equal(canOpen(new URL('https://example.test/file'), true, { scheme: 'sample' }), true)
  assert.equal(canOpen(new URL('https://example.test/file'), true, {}), false)
  assert.equal(canOpen(new URL('https://user:pass@example.test/file'), false, {}), false)
})

test('browser-safe auth-return-core client matches the Blood engine and preserves the classic bundle', () => {
  const urls = [
    'https://example.test/auth/return.html?state=0123456789abcdef',
    'https://example.test/auth/return.html?code=x&state=attempt-1#state=attempt-2',
    'https://other.test/auth/return.html?state=0123456789abcdef',
    'https://user:pass@example.test/auth/return.html?state=0123456789abcdef',
    'http://example.test/auth/return.html?state=0123456789abcdef&error=denied',
    'sample://app/callback?code=x&state=attempt-1',
    'not a url',
  ]
  for (const url of urls) {
    assert.equal(originMatches(url, 'https://example.test'), api.origin_matches(url, 'https://example.test'), url)
    assert.equal(callbackMatches(url, 'https', 'example.test', '/auth/return.html'),
      api.callback_matches(url, 'https', 'example.test', '/auth/return.html'), url)
    assert.deepEqual(extractFields(url), JSON.parse(api.extract_fields(url)), url)
  }
  assert.deepEqual(
    JSON.parse(serializePayload('sample://app/cb?code=x', 'id-1')),
    JSON.parse(api.serialize_payload('sample://app/cb?code=x', 'id-1')),
  )
  assert.equal(readCallbackLink('https://example.test/auth/return.html?code=x&state=0123456789abcdef',
    'https://example.test', '/auth/return.html').state, '0123456789abcdef')
  assert.deepEqual(
    readCallbackLink('https://other.test/auth/return.html?code=x&state=0123456789abcdef',
      'https://example.test', '/auth/return.html'),
    { problem: 'route' },
  )
  assert.deepEqual(
    readCallbackLink('https://example.test/auth/return.html?code=x&state=0123456789abcdef#state=second',
      'https://example.test', '/auth/return.html'),
    { problem: 'ambiguous' },
  )
  assert.deepEqual(
    readCallbackLink('https://example.test/auth/return.html?state=short',
      'https://example.test', '/auth/return.html'),
    { problem: 'format' },
  )

  const webSource = readFileSync(resolve(root, 'web/auth-return.ts'), 'utf8')
  assert.match(webSource, /blood\/auth-return-core\/client\.mjs/)
  assert.match(webSource, /readCallbackLink/)
  const runtimeSource = readFileSync(resolve(root, 'runtime/auth-return.mjs'), 'utf8')
  assert.match(runtimeSource, /wasm\/auth-return-core\.mjs/)
  assert.match(runtimeSource, /core\(\)\.auth_expectation/)
  assert.match(runtimeSource, /core\(\)\.read_auth_return/)

  const bundle = buildSync({
    entryPoints: [resolve(root, 'web/auth-return.ts')],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    write: false,
    logLevel: 'silent',
  })
  const code = bundle.outputFiles[0].text
  assert.doesNotMatch(code, /\bWebAssembly\b|\.wasm\b/)
})
