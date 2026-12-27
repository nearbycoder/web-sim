// Wave 6 native Blood Studio host-project parity and wiring tests.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeStudioHostProject from '../runtime/wasm/studio-host-project.mjs'
import { checkedProject, getTemplate, validPath } from '../studio/host/project.mjs'
import { artifactStore } from '../studio/host/artifacts.mjs'
import { studioAssets } from '../studio/host/assets.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const core = makeStudioHostProject({})
const source = readFileSync(resolve(root, 'blood/studio-host-project/src/lib.blood'), 'utf8')
const tests = readFileSync(resolve(root, 'blood/studio-host-project/src/lib_tests.blood'), 'utf8')
const manifest = readFileSync(resolve(root, 'blood/studio-host-project/package.blood'), 'utf8')
const abi = JSON.parse(readFileSync(resolve(root, 'blood/studio-host-project/abi.json'), 'utf8'))
const generatedPath = resolve(root, 'runtime/wasm/studio-host-project.mjs')
const generated = readFileSync(generatedPath, 'utf8')

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

test('studio-host-project is a pure zero-unsafe zero-import Blood Wasm engine', () => {
  assert.ok(existsSync(generatedPath))
  assert.match(manifest, /name:\s*"studio-host-project"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  assert.doesNotMatch(source, /std\.Unsafe|@unsafe|\bextern\b|\blet\s+mut\b|\bstatic\b/)
  assert.doesNotMatch(tests, /std\.Unsafe|@unsafe|\bextern\b|\blet\s+mut\b|\bstatic\b/)
  assert.equal(abi.name, 'studio-host-project')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.deepEqual(abi.imports, [])
  assert.equal(abi.ws.kind, 'bytes')
  assert.ok(abi.ws.count >= 1024 * 1024)
  const exported = [...source.matchAll(/@export\("([^"]+)"\)/g)].map(match => match[1])
  assert.equal(exported.length, abi.exports.length)
  for (const name of exported) assert.ok(abi.exports.some(spec => spec.name === name), `ABI missing ${name}`)
  assert.equal((tests.match(/^test "/gm) ?? []).length, 6)
  assert.match(generated, /^\/\/ Generated from blood\/studio-host-project\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /bloodModule\('/)
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"opt":"[sz]"/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)[1]
  const binary = Buffer.from(encoded, 'base64')
  const module = new WebAssembly.Module(binary)
  assert.deepEqual(WebAssembly.Module.imports(module), [])
  assert.ok(binary.length > 0 && binary.length < 512 * 1024, `unexpected Wasm size ${binary.length}`)
  assert.equal(core.blood, true)
  assert.ok(core.raw && typeof core.raw === 'object')
  assert.ok(core.bytes instanceof Uint8Array)
  assert.equal(core.bytes.length, abi.ws.count)
  for (const spec of abi.exports) assert.equal(typeof core[spec.name], 'function', spec.name)
})

test('studio project path validation and sorting match the host contract', () => {
  const ios = [
    'App.m', 'ContentView.swift', 'Views/Header.h', 'A_b-c.1/Deep.swift', '_.m',
    'a/prototype2/App.m', 'a'.repeat(124) + '.m',
  ]
  for (const path of ios) assert.equal(validPath('ios', path), true, path)
  const badIos = [
    '', 'App.java', 'App.M', '/App.m', 'App.m/', 'a//App.m', '../App.m', 'a/./App.m',
    'a\\App.m', 'a/App.m\0', '-bad.m', '1bad.m', 'a/.hidden.m', 'Dir./App.m',
    '__proto__/App.m', 'a/constructor/App.m', 'a/prototype/App.m', 'a/b/App.mx',
    'a'.repeat(128) + '.m',
  ]
  for (const path of badIos) assert.equal(validPath('ios', path), false, path)
  const android = [
    'AndroidManifest.xml', 'MainActivity.java', 'dev/websim/MainActivity.kt',
    'res/values/strings.xml', 'res/values-v27/theme.xml', 'res/mipmap-anydpi_v26/icon.xml',
  ]
  for (const path of android) assert.equal(validPath('android', path), true, path)
  const badAndroid = [
    'App.m', 'src/AndroidManifest.xml', 'res/values/strings.JSON', 'res/values/foo.bar.xml',
    'res/values/.xml', 'res/values/a-b.xml', 'assets/values.xml', 'res/values/sub/a.xml', 'res//a.xml',
  ]
  for (const path of badAndroid) assert.equal(validPath('android', path), false, path)
  assert.equal(validPath('desktop', 'App.m'), false)
  assert.equal(validPath('ios', 42), false)
  assert.equal(validPath(null, 'App.m'), false)

  assert.equal(core.valid_path('ios', 'App.m'), true)
  assert.equal(core.valid_project_path('android', 'MainActivity.kt'), true)
  assert.equal(core.classify_path('ios', 'A.swift'), 1)
  assert.equal(core.classify_path('ios', 'A.m'), 2)
  assert.equal(core.classify_path('ios', 'A.h'), 3)
  assert.equal(core.classify_path('android', 'AndroidManifest.xml'), 4)
  assert.equal(core.classify_path('android', 'A.java'), 5)
  assert.equal(core.classify_path('android', 'A.kt'), 6)
  assert.equal(core.classify_path('android', 'res/values/a.xml'), 7)
  assert.equal(core.classify_path('ios', 'A.txt'), 0)
  assert.equal(core.compare_paths('alpha', 'beta') < 0, true)
  assert.equal(core.compare_paths('beta', 'beta'), 0)
  assert.equal(core.compare_paths('beta', 'alpha') > 0, true)
  assert.equal(core.sort_paths('ios', 'Views/B.m\0App.m\0bad.txt\0App.swift\0h.h'),
    'App.m\0App.swift\0Views/B.m\0h.h')
  assert.equal(core.filter_sort_paths('android', 'res/values/a.xml\0Main.kt\0AndroidManifest.xml\0bad'),
    'AndroidManifest.xml\0Main.kt\0res/values/a.xml')
  assert.equal(core.sorted_paths('ios', 'bad.txt\0other.java'), '')
})

test('studio asset extension and MIME helpers match the host map', () => {
  const expected = {
    '/ui/main.js': 'text/javascript; charset=utf-8',
    '/ui/main.css': 'text/css; charset=utf-8',
    '/index.html': 'text/html; charset=utf-8',
    '/fonts/inter.woff2': 'font/woff2',
    '/ios.wasm': 'application/wasm',
    '/mark.svg': 'image/svg+xml',
  }
  for (const [path, type] of Object.entries(expected)) {
    assert.equal(core.asset_type(path), type, path)
    assert.equal(core.asset_mime(path), type, path)
  }
  assert.equal(core.asset_type('/ui/main.JS'), '')
  assert.equal(core.asset_type('/ui/main'), '')
  assert.equal(core.asset_mime('/ui/main'), 'application/octet-stream')
  assert.equal(core.asset_extension('/ui/chunks/main-ABC.js'), '.js')
  assert.equal(core.asset_extension('/ui/.js'), '')
  assert.equal(core.asset_extension('foo.'), '.')
  assert.equal(core.asset_extension('dir.x/foo'), '')
})

test('studio artifact SHA-256 vectors, streaming and metadata helpers work', () => {
  assert.equal(core.artifact_digest(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  assert.equal(core.artifact_digest('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  assert.equal(core.artifact_hash('hello world'), 'b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9')
  assert.equal(core.sha256_hex('a'.repeat(1000)), '41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3')
  assert.equal(core.artifact_digest(new Uint8Array()), sha256(''))

  assert.equal(core.artifact_digest_begin(), true)
  const chunk = new TextEncoder().encode('hello world')
  core.bytes.set(chunk.subarray(0, 5), 128)
  assert.equal(core.artifact_digest_update(128, 5), true)
  core.bytes.set(chunk.subarray(5), 133)
  assert.equal(core.artifact_digest_update(133, 6), true)
  assert.equal(core.artifact_digest_final(), sha256('hello world'))
  assert.equal(core.artifact_digest_update(0, 1), false)
  assert.equal(core.artifact_digest_update(128, 2 * 1024 * 1024), false)

  assert.equal(core.artifact_manifest_id('0123456789abcdef0123456789abcdef0123'),
    'studio-0123456789abcdef0123456789abcdef0123')
  assert.equal(core.manifest_id('abc'), 'studio-abc')
  assert.equal(core.artifact_allowed(10, 10), true)
  assert.equal(core.artifact_allowed(11, 10), false)
  assert.equal(core.artifact_size_ok(1, 0), false)
  assert.equal(core.artifact_expired(100, 2, 102), true)
  assert.equal(core.artifact_expired(100, 2, 101), false)
  assert.equal(core.artifact_fresh(100, 2, 101), true)
  assert.equal(core.artifact_default_max_bytes(), 256 * 1024 * 1024)
  assert.equal(core.artifact_default_limit(), 32)
  assert.equal(core.artifact_default_ttl(), 30 * 60 * 1000)
})

test('studio host modules wire the generated Blood engine without stale duplicates', () => {
  const projectSource = readFileSync(resolve(root, 'studio/host/project.mjs'), 'utf8')
  const artifactsSource = readFileSync(resolve(root, 'studio/host/artifacts.mjs'), 'utf8')
  const assetsSource = readFileSync(resolve(root, 'studio/host/assets.mjs'), 'utf8')
  for (const [name, text] of [['project', projectSource], ['artifacts', artifactsSource], ['assets', assetsSource]]) {
    assert.match(text, /\.\.\/\.\.\/runtime\/wasm\/studio-host-project\.mjs/, name)
  }
  for (const name of ['valid_path', 'classify_path', 'filter_sort_paths']) {
    assert.ok(projectSource.includes('.' + name + '('), `project should call ${name}`)
  }
  for (const name of [
    'artifact_digest', 'artifact_digest_begin', 'artifact_digest_update', 'artifact_digest_final',
    'artifact_manifest_id', 'artifact_allowed', 'artifact_expired',
    'artifact_default_max_bytes', 'artifact_default_limit', 'artifact_default_ttl',
  ]) assert.ok(artifactsSource.includes('.' + name + '('), `artifacts should call ${name}`)
  assert.ok(assetsSource.includes('.asset_type('), 'assets should call asset_type')
  assert.doesNotMatch(artifactsSource, /createHash/)
  assert.doesNotMatch(assetsSource, /extname|text\/javascript/)

  const store = artifactStore({ maxBytes: 8 * 1024 * 1024 })
  try {
    const small = Buffer.from('hello world')
    const first = store.save({ bytes: small, format: 'wasm', manifest: { name: 'Hello' } }, { id: 'a.b' }, 'ios', 1)
    assert.equal(first.hash, sha256(small))
    assert.equal(first.manifest.id, 'studio-' + first.id)
    assert.equal(first.bytes, undefined)
    assert.equal(store.get(first.id).bytes.length, small.length)

    const large = Buffer.alloc(4 * 1024 * 1024 + 17, 0x5a)
    const streamed = store.save({ bytes: large, format: 'wasm' }, { id: 'a.b' }, 'ios', 2)
    assert.equal(streamed.hash, sha256(large))
    assert.equal(store.get(streamed.id).bytes.length, large.length)
    assert.throws(() => store.save({ bytes: Buffer.alloc(8 * 1024 * 1024 + 1) }, { id: 'a.b' }, 'ios', 3),
      /local artifact limit/)
  } finally {
    store.close()
  }
})

test('studio project validation and asset build share the same behavior with Blood', async () => {
  const base = await getTemplate('blank')
  assert.deepEqual(checkedProject(base), base)
  assert.equal(checkedProject({ ...base, android: null }).android, null)
  await assert.rejects(getTemplate('../'))

  const assets = await studioAssets()
  for (const [path, type] of [
    ['/ui/main.js', 'text/javascript; charset=utf-8'],
    ['/index.html', 'text/html; charset=utf-8'],
    ['/ios.wasm', 'application/wasm'],
    ['/fonts/inter.woff2', 'font/woff2'],
    ['/mark.svg', 'image/svg+xml'],
  ]) {
    assert.ok(assets.has(path), path)
    assert.equal(assets.get(path).type, type, path)
  }
  assert.ok(assets.get('/ui/main.js').bytes.byteLength > 0)
})
