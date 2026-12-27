import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import makeWebIosWebviewCore from '../runtime/wasm/web-ios-webview-core.mjs'
import makeAuthReturnCore from '../runtime/wasm/auth-return-core.mjs'

const root = resolve(import.meta.dirname, '..')
const core = makeWebIosWebviewCore({})
const authReturn = makeAuthReturnCore({})
const generated = readFileSync(resolve(root, 'runtime/wasm/web-ios-webview-core.mjs'), 'utf8')
const encoded = generated.match(/bloodModule\('([^']+)'/)[1]
const binary = Buffer.from(encoded, 'base64')

test('web-ios-webview-core is a pure zero-unsafe zero-import Blood Wasm engine', () => {
  const source = readFileSync(resolve(root, 'blood/web-ios-webview-core/src/lib.blood'), 'utf8')
  const tests = readFileSync(resolve(root, 'blood/web-ios-webview-core/src/lib_tests.blood'), 'utf8')
  const manifest = readFileSync(resolve(root, 'blood/web-ios-webview-core/package.blood'), 'utf8')
  const abi = JSON.parse(readFileSync(resolve(root, 'blood/web-ios-webview-core/abi.json'), 'utf8'))
  assert.ok(existsSync(resolve(root, 'blood/web-ios-webview-core/src/lib_tests.blood')))
  assert.match(manifest, /name:\s*"web-ios-webview-core"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  assert.doesNotMatch(source, /std\.Unsafe|@unsafe|\bextern\b|\blet\s+mut\b|\bstatic\b/)
  assert.doesNotMatch(source, /\bneeds\s*\{/)
  assert.doesNotMatch(tests, /std\.Unsafe|\bextern\b/)
  assert.match(tests, /^test /m)
  assert.equal(abi.name, 'web-ios-webview-core')
  assert.deepEqual(abi.imports, [])
  assert.equal(abi.ws, null)
  assert.ok(abi.exports.length >= 40)
  assert.match(generated, /^\/\/ Generated from blood\/web-ios-webview-core\//)
  assert.match(generated, /"imports":\[\]/)
  assert.equal(core.blood, true)
  assert.equal(typeof core.raw, 'object')
  const mod = new WebAssembly.Module(binary)
  assert.equal(WebAssembly.Module.imports(mod).length, 0)
  const names = new Set(WebAssembly.Module.exports(mod).map(entry => entry.name))
  for (const spec of abi.exports) {
    assert.ok(names.has(spec.wasm ?? spec.name), spec.name)
    assert.equal(typeof core[spec.name], 'function', spec.name)
  }
  assert.ok(binary.length > 0 && binary.length < 512 * 1024, `unexpected Wasm size ${binary.length}`)
})

test('web/ios-webview.ts and web/ios-auth.ts are wired to the Blood core', () => {
  const webview = readFileSync(resolve(root, 'web/ios-webview.ts'), 'utf8')
  const auth = readFileSync(resolve(root, 'web/ios-auth.ts'), 'utf8')
  assert.match(webview, /import makeWebIosWebviewCore from '\.\.\/runtime\/wasm\/web-ios-webview-core\.mjs'/)
  assert.match(webview, /webviewCore\.url_allowed\(/)
  assert.match(webview, /webviewCore\.sandbox_policy\(/)
  assert.match(webview, /webviewCore\.referrer_policy\(/)
  assert.match(webview, /webviewCore\.remote_url\(/)
  assert.match(webview, /webviewCore\.message_origin_allowed\(/)
  assert.match(webview, /webviewCore\.history_push_index\(/)
  assert.match(webview, /webviewCore\.history_push_length\(/)
  assert.match(webview, /webviewCore\.history_can_back\(/)
  assert.match(webview, /webviewCore\.history_can_forward\(/)
  assert.match(auth, /import makeWebIosWebviewCore from '\.\.\/runtime\/wasm\/web-ios-webview-core\.mjs'/)
  assert.match(auth, /webviewCore\.auth_host_display\(/)
  assert.match(auth, /webviewCore\.auth_open_allowed\(/)
  assert.match(auth, /webviewCore\.callback_matches\(/)
})

test('sandbox, remote-URL policy, origins and message-source filtering match WKWebView rules', () => {
  assert.equal(core.sandbox_policy(), 'allow-scripts allow-forms')
  assert.equal(core.iframe_sandbox(), 'allow-scripts allow-forms')
  assert.equal(core.sandbox_attribute(), 'allow-scripts allow-forms')
  assert.equal(core.referrer_policy(), 'no-referrer')
  assert.equal(core.sandbox_flags(), 3)
  assert.equal(core.sandbox_allows(core.sandbox_flags(), 1), true)
  assert.equal(core.sandbox_allows(core.sandbox_flags(), 2), true)
  assert.equal(core.sandbox_allows(core.sandbox_flags(), 4), false)
  assert.equal(core.sandbox_allows(core.sandbox_flags(), 0), false)
  assert.equal(core.sandbox_same_origin(), false)
  assert.equal(core.sandbox_allows_same_origin(), false)

  assert.equal(core.url_allowed('https://example.test/docs'), true)
  assert.equal(core.url_allowed('  HTTP://Example.Test:80/a  '), true)
  assert.equal(core.is_web_url('https://example.test/'), true)
  assert.equal(core.is_allowed_url('http://example.test/'), true)
  for (const blocked of [
    'javascript:alert(1)', 'file:///guest/app/', 'data:text/plain,fixture',
    'custom://route/path', 'about:blank', 'https://', 'https://example.test:65536/',
    'not a url', '',
  ]) {
    assert.equal(core.url_allowed(blocked), false, blocked)
    assert.equal(core.remote_url(blocked), 'about:blank', blocked)
  }
  assert.equal(core.remote_url('  https://UNIT.invalid:443/path  '), 'https://unit.invalid/path')
  assert.equal(core.remote_url('https://example.org/docs'), 'https://example.org/docs')
  assert.equal(core.remote_url('http://example.org:80'), 'http://example.org/')
  assert.equal(core.remote_url('https://example.test:8443/x?y=1#z'), 'https://example.test:8443/x?y=1#z')
  assert.equal(core.url_scheme('HTTPS://Example.Test/path'), 'https')
  assert.equal(core.url_protocol('HTTPS://Example.Test/path'), 'https:')
  assert.equal(core.url_host('https://USER:pass@Example.Test:443/path'), 'example.test')
  assert.equal(core.url_hostname('https://example.test:8443/path'), 'example.test')
  assert.equal(core.url_port('https://example.test:8443/path'), '8443')
  assert.equal(core.url_origin('https://example.test:443/path'), 'https://example.test')
  assert.equal(core.url_path('https://example.test/a/b?x=1'), '/a/b')
  assert.equal(core.url_normalize('  HTTPS://Example.Test:443/a  '), 'https://example.test/a')
  assert.equal(core.normalize_url('bad'), '')
  assert.deepEqual(JSON.parse(core.parse_url('https://user:pass@Example.test:443/p?q=1#f')), {
    valid: true, protocol: 'https:', scheme: 'https', host: 'example.test',
    hostname: 'example.test', port: '', pathname: '/p', query: 'q=1', fragment: 'f',
    origin: 'https://example.test', username: 'user', password: 'pass',
    href: 'https://user:pass@example.test/p?q=1#f',
  })
  assert.deepEqual(JSON.parse(core.parse_url('not a url')), { valid: false })

  assert.equal(core.origin_matches('https://EXAMPLE.test:443/cb', 'https://example.test'), true)
  assert.equal(core.origin_matches('https://example.test/cb', 'https://other.test'), false)
  assert.equal(core.origin_matches('sample://app/cb', 'null'), false)
  assert.equal(core.origin_matches('sample://app/cb', 'sample://app'), false)
  assert.equal(core.same_origin('https://example.test/a', 'https://EXAMPLE.test:443/b'), true)
  assert.equal(core.same_origin('https://example.test/a', 'http://example.test/a'), false)
  assert.equal(core.same_origin('https://example.test/a', 'https://example.test:8443/a'), false)
  assert.equal(core.same_origin('not a url', 'https://example.test/'), false)
  assert.equal(core.scheme_matches('SAMPLE://app/cb', 'sample'), true)
  assert.equal(core.scheme_matches('https://example.test/', 'HTTPS:'), true)
  assert.equal(core.scheme_matches('https://example.test/', 'http'), false)
  assert.equal(core.host_matches('https://EXAMPLE.test:8443/a', 'example.test:8443'), true)
  assert.equal(core.host_matches('https://example.test/a', 'other.test'), false)

  assert.equal(core.message_origin_allowed('null', '', true), true)
  assert.equal(core.message_origin_allowed('https://example.test', '', true), false)
  assert.equal(core.message_origin_allowed('https://example.test', 'https://example.test/page', false), true)
  assert.equal(core.message_origin_allowed('https://other.test', 'https://example.test/page', false), false)
  assert.equal(core.message_origin_allowed('null', 'https://example.test/page', false), false)
  assert.equal(core.message_origin_allowed('null', 'about:blank', false), true)
})

test('auth-sheet host/domain display, open policy and callback matching match runtime rules', () => {
  assert.equal(core.display_host('https://Login.Example.Test:443/authorize?x=1'), 'login.example.test')
  assert.equal(core.auth_host_display('https://login.example.test:8443/authorize'), 'login.example.test:8443')
  assert.equal(core.display_domain('https://login.example.test:8443/authorize'), 'login.example.test')
  assert.equal(core.auth_domain_display('Login.Example.Test:8443'), 'login.example.test')
  assert.equal(core.auth_sheet_host('LOGIN.Example.Test'), 'login.example.test')
  assert.equal(core.auth_sheet_domain('https://LOGIN.Example.Test:443/'), 'login.example.test')
  assert.equal(core.auth_sheet_title(true), 'Sign in with your browser')
  assert.equal(core.auth_sheet_title(false), 'Open in your browser')

  assert.equal(core.auth_open_allowed('https://login.example/authorize', true, 'mail'), true)
  assert.equal(core.auth_open_allowed('https://login.example/authorize', false, ''), true)
  assert.equal(core.auth_open_allowed('https://login.example/authorize', true, ''), false)
  assert.equal(core.auth_open_allowed('https://user:pass@login.example/authorize', false, ''), false)
  assert.equal(core.auth_open_allowed('javascript:alert(1)', false, ''), false)
  assert.equal(core.auth_open_request(true, false, false, false), true)
  assert.equal(core.auth_open_request(true, false, true, true), true)
  assert.equal(core.auth_open_request(true, false, true, false), false)
  assert.equal(core.auth_open_request(true, true, false, false), false)
  assert.equal(core.auth_open_request(false, false, false, false), false)
  assert.equal(core.open_request_allowed(true, false, true, true), true)

  const callbacks = [
    ['sample://app/cb?code=x', 'sample', 'app', '/cb'],
    ['SAMPLE://app/cb?code=x', 'Sample:', 'app', '/cb'],
    ['sample://app/cb?code=x', 'sample', '', ''],
    ['sample://user@app/cb', 'sample', 'app', '/cb'],
    ['other://app/cb', 'sample', 'app', '/cb'],
    ['sample://app/other', 'sample', 'app', '/cb'],
    ['sample://app/cb', '', '', ''],
    ['https://example.test/auth/return.html?code=x', 'https', 'example.test', '/auth/return.html'],
    ['https://example.test:8443/auth/return.html?code=x', 'https', 'example.test', '/auth/return.html'],
    ['not a url', 'sample', '', ''],
  ]
  for (const args of callbacks) {
    const expected = authReturn.callback_matches(...args)
    assert.equal(core.callback_matches(...args), expected, args.join('|'))
    assert.equal(core.auth_callback_matches(...args), expected, args.join('|'))
  }
})

test('WKWebView history stack push, truncation, reload and navigation targets are pure', () => {
  assert.equal(core.history_invalid_target(), -2)
  assert.equal(core.history_can_back(-1), false)
  assert.equal(core.history_can_back(0), false)
  assert.equal(core.history_can_back(1), true)
  assert.equal(core.history_can_forward(0, 1), false)
  assert.equal(core.history_can_forward(0, 2), true)
  assert.equal(core.history_can_forward(-1, 2), false)

  assert.equal(core.history_push_index(-1, 0), 0)
  assert.equal(core.history_push_length(-1, 0), 1)
  assert.equal(core.history_push_truncates(-1, 0), false)
  assert.equal(core.history_push_index(0, 1), 1)
  assert.equal(core.history_push_length(0, 1), 2)
  assert.equal(core.history_push_truncates(0, 1), false)
  assert.equal(core.history_push_index(0, 3), 1)
  assert.equal(core.history_push_length(0, 3), 2)
  assert.equal(core.history_push_truncates(0, 3), true)

  assert.equal(core.history_target_back(0), -2)
  assert.equal(core.history_target_back(2), 1)
  assert.equal(core.history_target_forward(1, 2), -2)
  assert.equal(core.history_target_forward(1, 3), 2)
  assert.equal(core.history_reload_target(1, 3), 1)
  assert.equal(core.history_reload_target(3, 3), -2)
  assert.equal(core.history_target_for(1, 3, 0), 0)
  assert.equal(core.history_target_for(1, 3, 1), 2)
  assert.equal(core.history_target_for(1, 3, 2), 1)
  assert.equal(core.history_target_for(1, 3, 3), 1)
  assert.equal(core.history_target_for(1, 3, 9), -2)
  assert.equal(core.history_navigate(1, 3, 0), 0)
  assert.equal(core.history_back_target(2), 1)
  assert.equal(core.history_forward_target(1, 3), 2)

  assert.deepEqual(JSON.parse(core.history_state(1, 3)), {
    index: 1, length: 3, canGoBack: true, canGoForward: true,
  })
  assert.deepEqual(JSON.parse(core.history_after_push(0, 3)), {
    index: 1, length: 2, truncated: true, canGoBack: true, canGoForward: false,
  })
  assert.deepEqual(JSON.parse(core.history_after_navigate(1, 3, 0)), {
    index: 0, target: 0, valid: true, length: 3, canGoBack: false, canGoForward: true,
  })
  assert.deepEqual(JSON.parse(core.history_after_navigate(2, 3, 1)), {
    index: 2, target: -2, valid: false, length: 3, canGoBack: true, canGoForward: false,
  })
})
