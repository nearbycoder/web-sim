import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { unzipSync, zipSync } from 'fflate'
import makeStudioBuildRunner from '../runtime/wasm/studio-build-runner.mjs'
import { checkReleaseManifest, packageBundle } from '../studio/build/bundle.mjs'
import { buildCacheKey, cacheKey } from '../studio/build/runner.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const core = makeStudioBuildRunner({})
const pkg = resolve(root, 'blood/studio-build-runner')
const abi = JSON.parse(readFileSync(resolve(pkg, 'abi.json'), 'utf8'))
const manifest = readFileSync(resolve(pkg, 'package.blood'), 'utf8')
const lint = JSON.parse(readFileSync(resolve(pkg, 'blood-lint.json'), 'utf8'))
const source = readFileSync(resolve(pkg, 'src/lib.blood'), 'utf8')
const nativeTests = readFileSync(resolve(pkg, 'src/lib_tests.blood'), 'utf8')
const generated = readFileSync(resolve(root, 'runtime/wasm/studio-build-runner.mjs'), 'utf8')
const runnerSource = readFileSync(resolve(root, 'studio/build/runner.mjs'), 'utf8')
const bundleSource = readFileSync(resolve(root, 'studio/build/bundle.mjs'), 'utf8')

test('studio-build-runner is a pure zero-unsafe zero-import --opt s Blood Wasm package', () => {
  assert.ok(existsSync(resolve(pkg, 'src/lib.blood')))
  assert.ok(existsSync(resolve(pkg, 'src/lib_tests.blood')))
  assert.ok(existsSync(resolve(pkg, 'blood-lint.json')))
  assert.match(manifest, /name:\s*"studio-build-runner"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  const combined = source + '\n' + nativeTests
  assert.doesNotMatch(combined, /std\.Unsafe|\bUnsafe\b/)
  assert.doesNotMatch(combined, /\bextern\b/)
  assert.doesNotMatch(combined, /\bstatic\b/)
  assert.doesNotMatch(combined, /\blet\s+mut\b/)
  assert.doesNotMatch(combined, /needs\s*\{/)
  assert.deepEqual(lint.allow, ['bool_param_flag'])

  assert.equal(abi.name, 'studio-build-runner')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.equal(abi.ws, null)
  assert.deepEqual(abi.imports, [])
  assert.ok(abi.exports.length >= 24)
  for (const match of source.matchAll(/@export\("([^"]+)"\)/g)) {
    assert.ok(abi.exports.some(spec => spec.name === match[1]), `ABI missing ${match[1]}`)
  }
  assert.equal(abi.exports.length, [...source.matchAll(/@export\("([^"]+)"\)/g)].length)
  assert.ok((nativeTests.match(/^test "/gm) ?? []).length >= 6)

  assert.match(generated, /^\/\/ Generated from blood\/studio-build-runner\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"opt":"[sz]"/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)
  assert.ok(encoded, 'generated module should embed base64 Wasm')
  const binary = Buffer.from(encoded[1], 'base64')
  const module = new WebAssembly.Module(binary)
  assert.equal(WebAssembly.Module.imports(module).length, 0)
  assert.ok(binary.length > 0 && binary.length < 256 * 1024)
  assert.equal(core.blood, true)
  assert.equal(core.raw.memory instanceof WebAssembly.Memory, true)
  for (const spec of abi.exports) {
    assert.equal(typeof core[spec.name], 'function', `missing export ${spec.name}`)
  }
})

test('build-job state transitions are pure and terminal states never restart', () => {
  assert.equal(core.job_initial_state(), 'queued')
  for (const state of ['queued', 'running', 'succeeded', 'failed', 'cancelled']) {
    assert.equal(core.job_state_valid(state), true, state)
  }
  for (const state of ['', 'complete', 'queued ', 'RUNNING']) {
    assert.equal(core.job_state_valid(state), false, state)
  }
  assert.equal(core.job_state_code('queued'), 1)
  assert.equal(core.job_state_code('running'), 2)
  assert.equal(core.job_state_code('succeeded'), 3)
  assert.equal(core.job_state_code('failed'), 4)
  assert.equal(core.job_state_code('cancelled'), 5)
  assert.equal(core.job_state_code('bogus'), 0)
  assert.equal(core.job_is_terminal('queued'), false)
  assert.equal(core.job_is_terminal('running'), false)
  for (const state of ['succeeded', 'failed', 'cancelled']) {
    assert.equal(core.job_is_terminal(state), true, state)
  }

  for (const [from, to] of [
    ['queued', 'running'], ['queued', 'failed'], ['queued', 'cancelled'],
    ['running', 'succeeded'], ['running', 'failed'], ['running', 'cancelled'],
  ]) {
    assert.equal(core.job_transition(from, to), true, `${from} -> ${to}`)
    assert.equal(core.job_transition_valid(from, to), true, `${from} -> ${to}`)
    assert.equal(core.job_can_transition(from, to), true, `${from} -> ${to}`)
  }
  for (const [from, to] of [
    ['queued', 'succeeded'], ['queued', 'queued'], ['running', 'queued'],
    ['succeeded', 'running'], ['failed', 'succeeded'], ['cancelled', 'running'],
    ['bogus', 'running'], ['running', 'bogus'],
  ]) {
    assert.equal(core.job_transition(from, to), false, `${from} -> ${to}`)
    assert.equal(core.job_transition_valid(from, to), false, `${from} -> ${to}`)
  }
  assert.equal(core.job_transition_code(1, 2), true)
  assert.equal(core.job_transition_code(3, 2), false)
  assert.equal(core.job_transition_code(0, 2), false)
  assert.equal(core.job_next_state('queued', true, false), '')
  assert.equal(core.job_next_state('queued', false, false), 'failed')
  assert.equal(core.job_next_state('queued', false, true), 'cancelled')
  assert.equal(core.job_next_state('running', true, false), 'succeeded')
  assert.equal(core.job_next_state('running', false, false), 'failed')
  assert.equal(core.job_next_state('running', false, true), 'cancelled')
  assert.equal(core.job_next_state('running', true, true), 'cancelled')
  assert.equal(core.job_next_state('succeeded', false, true), '')
  assert.match(runnerSource, /runner\.job_initial_state\(\)/)
  assert.match(runnerSource, /runner\.job_transition\(/)
})

test('deterministic hashing and cache keys include target, bundle flag, app and sources', () => {
  assert.equal(core.hash_bytes(''), 'cbf29ce484222325')
  assert.equal(core.hash_bytes('hello'), 'a430d84680aabd0b')
  assert.equal(core.hash_bytes('hello world'), '779a65e7023cd2e7')
  assert.equal(core.hash_bytes('hello world!'), '782ded88cd5a2672')
  assert.notEqual(core.hash_bytes('a'), core.hash_bytes('b'))

  const digest = '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08'
  const key = core.cache_key('android', false, 'dev.websim.test', digest)
  assert.match(key, /^[0-9a-f]{32}$/)
  assert.equal(core.cache_key_hash('android', false, 'dev.websim.test', digest), key)
  assert.equal(core.cache_key_valid(key), true)
  for (const invalid of ['', 'abc', 'ABCDEF0123456789ABCDEF0123456789',
    key.slice(1), key + '0', 'zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz']) {
    assert.equal(core.cache_key_valid(invalid), false, invalid)
  }
  assert.notEqual(core.cache_key('android', true, 'dev.websim.test', digest), key)
  assert.notEqual(core.cache_key('ios', false, 'dev.websim.test', digest), key)
  assert.notEqual(core.cache_key('android', false, 'dev.other.test', digest), key)
  assert.notEqual(core.cache_key('android', false, 'dev.websim.test', 'other'), key)

  const project = { app: { id: 'dev.websim.test', name: 'Test' }, android: { 'MainActivity.java': 'class MainActivity {}' } }
  const direct = buildCacheKey(project, 'android')
  assert.match(direct, /^[0-9a-f]{32}$/)
  assert.equal(cacheKey(project, 'android'), direct)
  assert.equal(buildCacheKey(structuredClone(project), 'android'), direct)
  const reordered = { android: { 'MainActivity.java': 'class MainActivity {}' }, app: { name: 'Test', id: 'dev.websim.test' } }
  assert.equal(buildCacheKey(reordered, 'android'), direct)
  assert.notEqual(buildCacheKey(project, 'android', { bundle: true }), direct)
  assert.notEqual(buildCacheKey({ ...project, android: { 'MainActivity.java': 'class MainActivity { }' } }, 'android'), direct)
  assert.notEqual(buildCacheKey(project, 'ios'), direct)
  assert.match(runnerSource, /runner\.cache_key\(/)
})

test('artifact manifest assembly produces bounded revision IDs and escaped JSON', () => {
  const revision = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
  assert.equal(core.artifact_manifest_id(revision), 'studio-0123456789abcdef01234567')
  assert.equal(core.artifact_manifest_id('short'), 'studio-short')
  assert.equal(core.artifact_manifest_id(''), 'studio-')

  const raw = core.artifact_manifest('Studio "App"', 'dev.example.app', 'android', 'aab',
    'My App-unsigned.aab', revision, 4096)
  const parsed = JSON.parse(raw)
  assert.equal(parsed.id, 'studio-0123456789abcdef01234567')
  assert.equal(parsed.title, 'Studio "App"')
  assert.equal(parsed.version, '1.0')
  assert.equal(parsed.bundle, 'dev.example.app')
  assert.equal(parsed.source, 'Studio')
  assert.equal(parsed.engine, 'Android')
  assert.equal(parsed.platform, 'android')
  assert.deepEqual(parsed.platforms, ['android'])
  assert.deepEqual(parsed.targets, ['android'])
  assert.equal(parsed.format, 'aab')
  assert.equal(parsed.filename, 'My App-unsigned.aab')
  assert.equal(parsed.size, 4096)
  assert.deepEqual(parsed.files, ['My App-unsigned.aab'])
  assert.deepEqual(parsed.hashes, { 'My App-unsigned.aab': revision })
  assert.equal(parsed.revision, revision)

  const ios = JSON.parse(core.artifact_manifest('Line\nTab\tSlash\\', 'dev.example.ios', 'ios', 'ipa', 'App.ipa', 'abc', 0))
  assert.equal(ios.title, 'Line\nTab\tSlash\\')
  assert.equal(ios.engine, 'UIKit')
  assert.equal(ios.id, 'studio-abc')
  assert.equal(ios.size, 0)
  assert.deepEqual(ios.platforms, ['ios'])
  assert.match(runnerSource, /runner\.artifact_manifest\(/)
})

test('release manifest validation matches the Studio contract and reports exact lines', () => {
  const clean = 'E: manifest (line=1)\n' +
    '  A: http://schemas.android.com/apk/res/android:versionCode(0x0101021b)=1\n' +
    '  E: application (line=4)\n' +
    '    A: http://schemas.android.com/apk/res/android:label(0x01010001)="App"\n' +
    '    A: http://schemas.android.com/apk/res/android:debuggable(0x0101000f)=false\n' +
    '    E: activity (line=8)\n' +
    '      A: http://schemas.android.com/apk/res/android:name(0x01010003)=".MainActivity"\n'
  assert.equal(core.release_manifest_error(clean), '')
  assert.equal(core.check_release_manifest(clean), '')
  assert.doesNotThrow(() => checkReleaseManifest(clean))
  assert.equal(core.release_manifest_error('  E: application (line=2)\r\n'), '')
  assert.equal(core.release_manifest_error('E: manifest (line=1)\nE: application (line=3)\n' +
    'A: http://schemas.android.com/apk/res/android:testOnly(0x1)=false\n'), '')

  const base = 'E: manifest (line=1)\nE: application (line=4)\n'
  const failures = [
    ['E: manifest (line=3)\n', 'AndroidManifest.xml:3: error: AAPT2 could not verify the release application element.'],
    ['', 'AndroidManifest.xml:1: error: AAPT2 could not verify the release application element.'],
    [base + 'E: instrumentation (line=5)\n', 'AndroidManifest.xml:5: error: Remove test instrumentation from the release manifest.'],
    [base + 'A: http://schemas.android.com/apk/res/android:debuggable(0x0101000f)=true\n',
      'AndroidManifest.xml:4: error: Remove android:debuggable or set it to false for an unsigned release App Bundle.'],
    [base + 'A: http://schemas.android.com/apk/res/android:testOnly(0x1)=@bool/test\n',
      'AndroidManifest.xml:4: error: Remove android:testOnly or set it to false for an unsigned release App Bundle.'],
    [base + 'A: http://schemas.android.com/apk/res/android:shell=true\n',
      'AndroidManifest.xml:4: error: Remove android:shell or set it to false for an unsigned release App Bundle.'],
    [base + 'A: HTTP://SCHEMAS.ANDROID.COM/APK/RES/ANDROID:testOnly(0xABC)=TRUE\n',
      'AndroidManifest.xml:4: error: Remove android:testOnly or set it to false for an unsigned release App Bundle.'],
    [base + 'A: http://schemas.android.com/apk/res/android:debuggable=&#116;rue\n',
      'AndroidManifest.xml:4: error: Remove android:debuggable or set it to false for an unsigned release App Bundle.'],
    [base + 'A: http://schemas.android.com/apk/res/android:debuggable=FALSE\n',
      'AndroidManifest.xml:4: error: Remove android:debuggable or set it to false for an unsigned release App Bundle.'],
    [base + '    A: http://schemas.android.com/apk/res/android:shell(0x01010300)="true"\n',
      'AndroidManifest.xml:4: error: Remove android:shell or set it to false for an unsigned release App Bundle.'],
  ]
  for (const [tree, message] of failures) {
    assert.equal(core.release_manifest_error(tree), message)
    assert.throws(() => checkReleaseManifest(tree), error => error.message === message)
  }
  assert.match(bundleSource, /runner\.release_manifest_error\(/)
  assert.doesNotMatch(bundleSource, /AndroidManifest\.xml:\$\{line\}: error:/)
})

test('App Bundle validation rejects incomplete inputs and assembles only allowed entries', async t => {
  assert.equal(core.bundle_archive_valid(1, 1), true)
  assert.equal(core.bundle_valid(128, 512), true)
  assert.equal(core.bundle_inputs_valid(128, 512), true)
  assert.equal(core.bundle_archive_valid(0, 1), false)
  assert.equal(core.bundle_archive_valid(1, 0), false)
  assert.equal(core.bundle_archive_valid(0, 0), false)
  assert.equal(core.bundle_archive_error(1, 1), '')
  assert.equal(core.bundle_archive_error(0, 1),
    'AAPT2 did not produce the required protobuf manifest and resources.')
  assert.equal(core.bundle_inputs_error(5, 0),
    'AAPT2 did not produce the required protobuf manifest and resources.')
  assert.equal(core.bundle_entry_kind('AndroidManifest.xml'), 1)
  assert.equal(core.bundle_entry_kind('resources.pb'), 2)
  assert.equal(core.bundle_entry_kind('res/values/strings.xml'), 3)
  assert.equal(core.bundle_entry_kind('res/drawable/icon.png'), 3)
  assert.equal(core.bundle_entry_kind('res/'), 3)
  assert.equal(core.bundle_entry_kind('META-INF/MANIFEST.MF'), 0)
  assert.equal(core.bundle_entry_kind('resources.pb.bak'), 0)
  assert.equal(core.bundle_entry_kind('AndroidManifest.xml.bak'), 0)
  assert.equal(core.bundle_entry_kind(''), 0)
  assert.equal(core.bundle_entry_target('AndroidManifest.xml', 1), 'manifest/AndroidManifest.xml')
  assert.equal(core.bundle_entry_target('resources.pb', 2), 'resources.pb')
  assert.equal(core.bundle_entry_target('res/values/strings.xml', 3), 'res/values/strings.xml')
  assert.equal(core.bundle_entry_target('classes.dex', 4), 'dex/classes.dex')
  assert.equal(core.bundle_entry_target('classes2.dex', 4), 'dex/classes2.dex')
  assert.equal(core.bundle_entry_target('ignored.txt', 0), '')
  assert.equal(core.bundle_entry_target('', 3), '')

  const dir = await mkdtemp(join(tmpdir(), 'studio-bundle-w6-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const sourceDir = join(dir, 'source')
  await mkdir(sourceDir)
  const linked = join(dir, 'base-proto.apk')
  await writeFile(linked, zipSync({
    'AndroidManifest.xml': Buffer.from('<manifest/>'),
    'resources.pb': Buffer.from('resources'),
    'res/values/strings.xml': Buffer.from('<resources/>'),
    'res/drawable/icon.png': Buffer.from('png'),
    'ignored.txt': Buffer.from('skip'),
  }, { level: 0 }))
  let entries = null
  const jvmRun = async args => {
    if (args.includes('build-bundle')) {
      const module = args.find(arg => arg.startsWith('--modules=')).slice('--modules='.length)
      entries = unzipSync(await readFile(resolve(sourceDir, module)))
      const output = args.find(arg => arg.startsWith('--output=')).slice('--output='.length)
      await writeFile(output, 'aab-bytes')
    } else {
      assert.ok(args.includes('validate'))
    }
  }
  const bytes = await packageBundle({
    dir, source: sourceDir, linked, dex: { 'classes.dex': Buffer.from('dex'), 'classes2.dex': Buffer.from('dex2') },
    jvmRun, zipOptions: { level: 0 }, signal: undefined,
  })
  assert.equal(bytes.toString(), 'aab-bytes')
  assert.deepEqual(Object.keys(entries).sort(), [
    'dex/classes.dex', 'dex/classes2.dex', 'manifest/AndroidManifest.xml',
    'res/drawable/icon.png', 'res/values/strings.xml', 'resources.pb',
  ])
  assert.equal(Buffer.from(entries['manifest/AndroidManifest.xml']).toString(), '<manifest/>')
  assert.equal(Buffer.from(entries['dex/classes.dex']).toString(), 'dex')

  const incomplete = join(dir, 'incomplete.apk')
  await writeFile(incomplete, zipSync({ 'AndroidManifest.xml': Buffer.from('<manifest/>') }, { level: 0 }))
  await assert.rejects(packageBundle({
    dir, source: sourceDir, linked: incomplete, dex: {}, jvmRun: () => assert.fail('unexpected tool call'),
  }), /required protobuf manifest and resources/)
  assert.match(bundleSource, /runner\.bundle_archive_valid\(/)
  assert.match(bundleSource, /runner\.bundle_entry_kind\(/)
  assert.match(bundleSource, /runner\.bundle_entry_target\(/)
})
