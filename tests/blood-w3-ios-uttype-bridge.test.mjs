import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'
import makeBridge from '../runtime/wasm/ios-uttype-bridge.mjs'
import {
  UTTYPE_CATALOG, resolveUTType, uttypeConforms,
} from '../runtime/ios/uttype.mjs'
import {
  compareCookies, cookieCanonicalDomain, cookieCreatedSince, cookieDefaultPath,
  cookieDomainMatch, cookieExpired, cookieExpirySeconds, cookieFlagEnabled,
  cookieMessage, cookiePathMatch, cookieSecureURL, normalizeCookieSameSite,
} from '../runtime/ios/cookies.mjs'
import { GuestCookies, responseCookies } from '../runtime/guest-cookies.mjs'

const bridge = makeBridge({})

test('ios-uttype-bridge package is pure zero-import zero-unsafe Blood', () => {
  const pkg = readFileSync('blood/ios-uttype-bridge/package.blood', 'utf8')
  const abi = JSON.parse(readFileSync('blood/ios-uttype-bridge/abi.json', 'utf8'))
  const source = readFileSync('blood/ios-uttype-bridge/src/lib.blood', 'utf8')
  const tests = readFileSync('blood/ios-uttype-bridge/src/lib_tests.blood', 'utf8')
  assert.equal(abi.name, 'ios-uttype-bridge')
  assert.deepEqual(abi.imports, [])
  assert.match(pkg, /name:\s*"ios-uttype-bridge"/)
  assert.doesNotMatch(pkg, /ld_flags/)
  assert.doesNotMatch(source, /std\.Unsafe|\bUnsafe\b/)
  assert.doesNotMatch(source, /extern\s+service/)
  assert.match(source, /const CATALOG_TEXT/)
  assert.match(source, /namespace ios_uttype_bridge;/)
  assert.match(tests, /^test "/m)
  assert.ok(existsSync('runtime/wasm/ios-uttype-bridge.mjs'))
  const generated = readFileSync('runtime/wasm/ios-uttype-bridge.mjs', 'utf8')
  assert.match(generated, /^\/\/ Generated from blood\/ios-uttype-bridge\/ by scripts\/compile-blood\.mjs\./)
  const encoded = generated.match(/bloodModule\('([^']+)'/)
  assert.ok(encoded)
  const module = new WebAssembly.Module(Buffer.from(encoded[1], 'base64'))
  assert.equal(WebAssembly.Module.imports(module).length, 0)
  assert.equal(bridge.blood, true)
})

test('UTType bridge normalizes identifiers, extensions and MIME types', () => {
  assert.equal(bridge.uttype_normalize_identifier('  public.png \t'), 'public.png')
  assert.equal(bridge.uttype_normalize_identifier('\u2003'), '')
  assert.equal(bridge.uttype_normalize_extension(' ..PNG '), 'png')
  assert.equal(bridge.uttype_normalize_extension('a/b'), '')
  assert.equal(bridge.uttype_normalize_extension('a\\b'), '')
  assert.equal(bridge.uttype_normalize_extension('...'), '')
  assert.equal(bridge.uttype_normalize_extension(''), '')
  assert.equal(bridge.uttype_normalize_mime(' IMAGE/PNG ; charset=utf-8'), 'image/png')
  assert.equal(bridge.uttype_normalize_mime('image/png'), 'image/png')
  assert.equal(bridge.uttype_normalize_mime('not-a-mime'), '')
  assert.equal(bridge.normalize_extension('..JPG'), 'jpg')
  assert.equal(bridge.normalize_mime('AUDIO/MPEG; x=1'), 'audio/mpeg')
  assert.equal(bridge.uttype_is_builtin(' public.png '), true)
  assert.equal(bridge.uttype_is_builtin('dyn.opaque'), false)
  assert.equal(bridge.uttype_is_dynamic('dyn.opaque'), true)
  assert.equal(bridge.uttype_is_dynamic('public.png'), false)
})

test('UTType bridge conformance graph covers chains, multiple inheritance and dynamics', () => {
  const fails = [
    ['public.png', 'public.image', true],
    ['public.png', 'public.data', true],
    ['public.png', 'public.item', true],
    ['public.png', 'public.content', true],
    ['public.png', 'public.png', true],
    ['public.png', 'public.text', false],
    ['public.image', 'public.png', false],
    ['public.svg-image', 'public.image', true],
    ['public.svg-image', 'public.xml', true],
    ['public.svg-image', 'public.text', true],
    ['public.heic', 'public.image', true],
    ['public.mp3', 'public.audiovisual-content', true],
    ['public.mpeg-4', 'public.movie', true],
    ['public.zip-archive', 'public.archive', true],
    ['public.folder', 'public.directory', true],
    ['public.folder', 'public.item', true],
    ['public.folder', 'public.data', false],
    ['public.file-url', 'public.url', true],
    ['public.swift-source', 'public.plain-text', true],
    ['net.daringfireball.markdown', 'public.plain-text', true],
    ['com.adobe.pdf', 'public.composite-content', true],
    ['com.pixar.universal-scene-description-mobile', 'public.3d-content', true],
    ['dyn.opaque', 'public.data', true],
    ['dyn.opaque', 'public.item', true],
    ['dyn.opaque', 'public.image', false],
    ['org.unknown', 'org.unknown', true],
    ['org.unknown', 'public.data', false],
    [' ', ' ', false],
  ]
  for (const [child, parent, expected] of fails) {
    assert.equal(bridge.uttype_conforms(child, parent), expected, `${child} -> ${parent}`)
    assert.equal(bridge.conforms(child, parent), expected, `${child} -> ${parent} alias`)
  }
  assert.equal(bridge.uttype_conforms('\u2003public.png\u3000', ' public.image '), true)
})

test('UTType bridge resolves extension, MIME and tag lookups plus dynamic identifiers', () => {
  assert.equal(bridge.uttype_resolve_extension('PNG', ''), 'public.png')
  assert.equal(bridge.uttype_resolve_extension('.jpg', ''), 'public.jpeg')
  assert.equal(bridge.uttype_resolve_extension('usdz', ''), 'com.pixar.universal-scene-description-mobile')
  assert.equal(bridge.uttype_resolve_extension('plist', 'public.xml'), 'com.apple.xml-property-list')
  assert.equal(bridge.uttype_resolve_extension('plist', ''), 'com.apple.property-list')
  assert.equal(bridge.uttype_resolve_extension('a/b', ''), '')
  assert.equal(bridge.uttype_resolve_extension('.', ''), '')
  assert.equal(bridge.resolve_extension('csv', ''), 'public.comma-separated-values-text')
  assert.equal(bridge.resolve_extension('md', ''), 'net.daringfireball.markdown')

  assert.equal(bridge.uttype_resolve_mime('application/json; charset=utf-8', ''), 'public.json')
  assert.equal(bridge.uttype_resolve_mime('audio/mpeg', ''), 'public.mp3')
  assert.equal(bridge.uttype_resolve_mime('video/quicktime', ''), 'com.apple.quicktime-movie')
  assert.equal(bridge.uttype_resolve_mime('image/webp', ''), 'org.webmproject.webp')
  assert.equal(bridge.uttype_resolve_mime('TEXT/PLAIN; charset=utf-8', 'public.utf8-plain-text'),
    'public.utf8-plain-text')
  assert.equal(bridge.resolve_mime('text; /plain', ''), '')

  assert.equal(bridge.uttype_resolve_tag(' IMAGE/JPG ;foo=bar', 'public.mime-type', ''), 'public.jpeg')
  assert.equal(bridge.uttype_resolve_tag(' . .TXT ', 'public.filename-extension', ''), 'public.plain-text')
  assert.equal(bridge.uttype_resolve_tag('txt', 'public.filename-extension', 'public.utf8-plain-text'),
    'public.utf8-plain-text')
  assert.equal(bridge.uttype_resolve_tag('png', 'public.filename-extension', 'public.text'), bridge.uttype_resolve_extension('png', 'public.text'))
  assert.ok(bridge.uttype_resolve_tag('png', 'public.filename-extension', 'public.text').startsWith('dyn.a'))
  assert.equal(bridge.uttype_resolve_tag('.', 'public.filename-extension', ''), '')
  assert.equal(bridge.uttype_resolve_tag('', 'custom', ''), '')

  const dynExt = bridge.uttype_resolve_extension('..É📷', '')
  assert.equal(dynExt, 'dyn.asb40e5dmqq1gq4pqqz1gc5pffzw1u7dfr330w55sh1b4x6e9ws5x065zsbw1etpuszvg24pdf3wgc7db')
  assert.equal(bridge.uttype_resolve_extension('é📷', ''), dynExt)
  assert.equal(bridge.uttype_resolve_tag(' Ä🙂 ', ' org.example.TAG ', ' public.image '),
    'dyn.ar73gspxftbu046dqqy1fkunhh1b2m6e9xgbd065zsbw1etpuszvg24pdf3y042phqy')
  const dynMime = bridge.uttype_resolve_mime('application/x-acme-cad', 'public.3d-content')
  assert.ok(dynMime.startsWith('dyn.a'))
  assert.equal(bridge.uttype_conforms(dynMime, 'public.3d-content'), true)
  assert.equal(bridge.uttype_conforms(dynMime, 'public.data'), true)

  assert.equal(bridge.uttype_preferred_extension('public.png'), 'png')
  assert.equal(bridge.uttype_preferred_mime('public.png'), 'image/png')
  assert.equal(bridge.uttype_preferred_extension('com.unknown'), '')
})

test('UTType bridge ordered tag queries, supertypes and runtime module wiring agree', () => {
  assert.equal(bridge.uttype_types_for_tag(' .TXT ', 'public.filename-extension', ''),
    'public.plain-text\npublic.utf8-plain-text')
  assert.equal(bridge.uttype_types_for_tag('TEXT/PLAIN; charset=utf-8', 'public.mime-type',
    'public.utf8-plain-text'), 'public.utf8-plain-text')
  assert.equal(bridge.uttype_types_for_tag('plist', 'public.filename-extension', 'public.xml'),
    'com.apple.xml-property-list')
  assert.equal(bridge.uttype_types_for_tag('png', 'public.filename-extension', 'public.text'), '')
  assert.equal(bridge.uttype_types_for_tag('new-extension', 'public.filename-extension', ''), '')
  assert.equal(bridge.uttype_types_for_tag('png', 'org.example.unknown', ''), '')
  assert.equal(bridge.types_for_tag('csv', 'public.filename-extension', ''),
    'public.comma-separated-values-text')

  assert.equal(bridge.uttype_supertypes('public.image'),
    'public.data\npublic.content\npublic.item')
  assert.equal(bridge.uttype_supertypes('public.svg-image'),
    'public.image\npublic.xml\npublic.data\npublic.content\npublic.text\npublic.item')
  assert.equal(bridge.supertypes('dyn.opaque'), 'public.data\npublic.item')
  assert.equal(bridge.uttype_supertypes('com.unknown'), '')

  // Runtime welcome helpers use the bridge for pure tag resolution and agree
  // with the catalog and filetypes object identity.
  assert.equal(resolveUTType({ filenameExtension: 'PNG' }), UTTYPE_CATALOG['public.png'])
  assert.equal(resolveUTType({ mimeType: 'application/json; charset=utf-8' }),
    UTTYPE_CATALOG['public.json'])
  assert.equal(resolveUTType({ ext: 'plist', conformingTo: 'public.xml' }),
    UTTYPE_CATALOG['com.apple.xml-property-list'])
  assert.equal(resolveUTType(' public.png '), UTTYPE_CATALOG['public.png'])
  assert.equal(resolveUTType('__proto__'), null)
  const dyn = resolveUTType({ ext: '..É📷' })
  assert.equal(dyn.identifier, bridge.uttype_resolve_extension('..É📷', ''))
  assert.equal(dyn.isDynamic, true)
  assert.equal(resolveUTType(dyn.identifier), dyn)
  assert.equal(uttypeConforms(dyn, 'public.data'), true)
  assert.equal(uttypeConforms('dyn.opaque', 'public.item'), true)
  assert.equal(uttypeConforms('public.png', 'public.image'), true)
})

test('cookie bridge canonicalizes domains and matches RFC 6265 domains and paths', () => {
  assert.equal(bridge.cookie_canonical_domain(' .Example.TEST '), 'example.test')
  assert.equal(bridge.cookie_canonical_domain('..Example.Test'), '.example.test')
  assert.equal(bridge.canonical_domain('EXAMPLE.TEST'), 'example.test')

  for (const [host, domain, expected] of [
    ['example.test', 'example.test', true],
    ['a.example.test', 'example.test', true],
    ['badexample.test', 'example.test', false],
    ['example.test', '.example.test', true],
    ['127.0.0.1', '0.0.1', false],
    ['example.test', 'com', false],
    ['EXAMPLE.TEST', '.example.test', true],
    ['', 'example.test', false],
  ]) {
    assert.equal(bridge.cookie_domain_match(host, domain), expected, `${host} ${domain}`)
    assert.equal(bridge.domain_match(host, domain), expected, `${host} ${domain} alias`)
  }

  for (const [requestPath, cookiePath, expected] of [
    ['/', '/', true],
    ['/app', '/', true],
    ['/app', '/app', true],
    ['/app/x', '/app', true],
    ['/application', '/app', false],
    ['/app/', '/app/', true],
    ['/app/x', '/app/', true],
    ['/x', '/app', false],
  ]) {
    assert.equal(bridge.cookie_path_match(requestPath, cookiePath), expected, `${requestPath} ${cookiePath}`)
    assert.equal(bridge.path_match(requestPath, cookiePath), expected, `${requestPath} ${cookiePath} alias`)
  }

  assert.equal(bridge.cookie_default_path('/app/current'), '/app')
  assert.equal(bridge.cookie_default_path('/'), '/')
  assert.equal(bridge.cookie_default_path(''), '/')
  assert.equal(bridge.cookie_default_path('relative'), '/')
  assert.equal(bridge.default_path('/app/current/'), '/app/current')

  assert.equal(bridge.cookie_secure_url('https://example.test/'), true)
  assert.equal(bridge.cookie_secure_url('WSS://example.test/socket'), true)
  assert.equal(bridge.cookie_secure_url('http://example.test/'), false)
  assert.equal(bridge.cookie_secure_url('file:///tmp/a'), false)
  assert.equal(bridge.cookie_secure_url('https'), false)
  assert.equal(bridge.secure_url('https://example.test/'), true)

  assert.equal(bridge.cookie_same_site(' Lax '), 'lax')
  assert.equal(bridge.cookie_same_site('STRICT'), 'strict')
  assert.equal(bridge.cookie_same_site('None'), 'none')
  assert.equal(bridge.cookie_same_site('invalid'), '')
  assert.equal(bridge.same_site('lax'), 'lax')
  assert.equal(bridge.cookie_enabled('TRUE'), true)
  assert.equal(bridge.cookie_enabled(' yes '), true)
  assert.equal(bridge.cookie_enabled('1'), true)
  assert.equal(bridge.cookie_enabled('0'), false)
  assert.equal(bridge.cookie_enabled('false'), false)
})

test('cookie bridge enforces max-age and expires expiration rules', () => {
  const now = 1800000000000
  // flags: 1 max-age present, 2 max-age Infinity, 4 max-age invalid,
  // 8 expires present, 16 last-accessed valid, 32 creation valid.
  assert.equal(bridge.cookie_expired(0, 0, 0, 0, 0, now), false)
  assert.equal(bridge.cookie_expired(1, 60, now - 1000, now, 0, now), false)
  assert.equal(bridge.cookie_expired(1 | 16, 60, now - 61000, now, 0, now), true)
  assert.equal(bridge.cookie_expired(1 | 16, 60, now - 1000, now, 0, now), false)
  assert.equal(bridge.cookie_expired(1 | 16, 60, now - 61000, now, 0, now), true)
  assert.equal(bridge.cookie_expired(1 | 32, 60, 0, now - 61000, 0, now), true)
  assert.equal(bridge.cookie_expired(1 | 32, 60, 0, now - 1000, 0, now), false)
  assert.equal(bridge.cookie_expired(1, 60, 0, 0, 0, now), false)
  assert.equal(bridge.cookie_expired(1, 0, now, now, 0, now), true)
  assert.equal(bridge.cookie_expired(1, -5, now, now, 0, now), true)
  assert.equal(bridge.cookie_expired(1 | 4, 60, now, now, 0, now), true)
  assert.equal(bridge.cookie_expired(1 | 2, 60, now - 1000000, now, 0, now), false)
  assert.equal(bridge.cookie_expired(8, 0, 0, 0, now, now), true)
  assert.equal(bridge.cookie_expired(8, 0, 0, 0, now + 1, now), false)
  assert.equal(bridge.cookie_expired(1 | 8, 60, now, now, now - 1, now), false)
  assert.equal(bridge.expired(8, 0, 0, 0, now, now), true)

  assert.equal(bridge.cookie_expiry_seconds(0), -978307200)
  assert.equal(bridge.cookie_expiry_seconds(now), now / 1000 - 978307200)
  assert.equal(bridge.foundation_seconds(now), now / 1000 - 978307200)
  const since = now / 1000 - 978307200
  assert.equal(bridge.cookie_created_since(now, since - 1), true)
  assert.equal(bridge.cookie_created_since(now - 2000, since - 1), false)
  assert.equal(bridge.cookie_created_since(now, since), true)
})

test('cookie bridge sorts by path length, creation time and creation index', () => {
  assert.ok(bridge.cookie_compare('/app/current', 100, 0, '/app', 100, 0) < 0)
  assert.ok(bridge.cookie_compare('/app', 100, 0, '/app/current', 100, 0) > 0)
  assert.ok(bridge.cookie_compare('/app', 100, 0, '/', 100, 0) < 0)
  assert.ok(bridge.cookie_compare('/app', 100, 0, '/app', 200, 0) < 0)
  assert.ok(bridge.cookie_compare('/app', 200, 0, '/app', 100, 0) > 0)
  assert.ok(bridge.cookie_compare('/app', 100, 1, '/app', 100, 2) < 0)
  assert.ok(bridge.cookie_compare('/app', 100, 2, '/app', 100, 1) > 0)
  assert.equal(bridge.cookie_compare('/app', 100, 3, '/app', 100, 3), 0)
  assert.equal(bridge.compare_cookies('/app', 100, 3, '/app', 100, 3), 0)
})

test('runtime cookie helpers delegate to the bridge and preserve message behavior', () => {
  assert.equal(cookieCanonicalDomain(' .Example.Test '), 'example.test')
  assert.equal(cookieDomainMatch('a.example.test', '.example.test'), true)
  assert.equal(cookieDomainMatch('badexample.test', 'example.test'), false)
  assert.equal(cookiePathMatch('/app/x', '/app'), true)
  assert.equal(cookiePathMatch('/application', '/app'), false)
  assert.equal(cookieDefaultPath('/app/current'), '/app')
  assert.equal(cookieSecureURL('https://example.test/'), true)
  assert.equal(cookieSecureURL('http://example.test/'), false)
  assert.equal(normalizeCookieSameSite(' Lax '), 'lax')
  assert.equal(normalizeCookieSameSite('other'), '')
  assert.equal(cookieFlagEnabled('YES'), true)
  assert.equal(cookieFlagEnabled('no'), false)
  assert.equal(cookieExpirySeconds(0), -978307200)
  assert.equal(cookieCreatedSince(1800000000000, 1800000000 - 978307200), true)

  const now = 1800000000000
  const base = { key: 'a', value: '1', domain: 'example.test', path: '/', creation: new Date(now - 1000) }
  assert.equal(cookieExpired({ ...base, maxAge: 60, lastAccessed: new Date(now) }, now), false)
  assert.equal(cookieExpired({ ...base, maxAge: 60, lastAccessed: new Date(now - 61000) }, now), true)
  assert.equal(cookieExpired({ ...base, maxAge: 'Infinity', lastAccessed: new Date(now - 999999) }, now), false)
  assert.equal(cookieExpired({ ...base, maxAge: '60', lastAccessed: new Date(now) }, now), true)
  assert.equal(cookieExpired({ ...base, expires: new Date(now + 1000) }, now), false)
  assert.equal(cookieExpired({ ...base, expires: new Date(now) }, now), true)
  assert.equal(cookieExpired({ ...base, expires: 'Infinity' }, now), false)

  const ordered = [
    { path: '/', creation: new Date(100), creationIndex: 0 },
    { path: '/app', creation: new Date(200), creationIndex: 0 },
    { path: '/app', creation: new Date(100), creationIndex: 2 },
    { path: '/app', creation: new Date(100), creationIndex: 1 },
  ].sort(compareCookies)
  assert.deepEqual(ordered.map(item => [item.path, item.creation.getTime(), item.creationIndex]), [
    ['/app', 100, 1], ['/app', 100, 2], ['/app', 200, 0], ['/', 100, 0],
  ])

  const url = 'https://example.test/app/current'
  const cookie = responseCookies({ 'Set-Cookie': 'a=public; Secure; HttpOnly; Path=/; Expires=Wed, 31 Dec 2036 23:59:59 GMT' }, url)[0]
  const vm = { cookies: new GuestCookies(), ret: v => v, object: (name, value) => ({ name, value }) }
  const props = cookieMessage(vm, 'NSHTTPCookie', 'properties', cookie).value
  assert.equal(props.Expires.getUTCFullYear(), 2036)
  const restored = cookieMessage(vm, 'NSHTTPCookie', 'cookieWithProperties:', undefined, () => props)
  cookieMessage(vm, 'NSHTTPCookieStorage', 'setCookie:', undefined, () => restored.value)
  assert.equal(vm.cookies.header(url), 'a=public')
  cookieMessage(vm, 'NSHTTPCookieStorage', 'removeCookiesSinceDate:', undefined, () => Date.now() / 1000 - 978307200 + 3600)
  assert.equal(vm.cookies.all().length, 1)
  cookieMessage(vm, 'NSHTTPCookieStorage', 'removeCookiesSinceDate:', undefined, () => 0)
  assert.equal(vm.cookies.all().length, 0)
})
