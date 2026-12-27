import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { strToU8, zipSync } from 'fflate'
import { apkFixture, primary } from './apk-fixture.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const binary = resolve(root, 'dist/blood/packager')
const sourceRoot = resolve(root, 'blood/packager/src')

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

function run(args, options = {}) {
  return spawnSync(binary, args, {
    cwd: root,
    encoding: 'utf8',
    timeout: 30_000,
    maxBuffer: 16 * 1024 * 1024,
    ...options,
  })
}

function withTemp(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'blood-packager-'))
  try {
    return fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

async function withTempAsync(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'blood-packager-'))
  try {
    return await fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function infoPlist({
  executable = 'Demo',
  bundle = 'com.example.demo',
  title = 'Demo & Friends',
  version = '2.4',
  build = '17',
  minimum = '16.0',
} = {}) {
  const xmlTitle = title.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  return strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${bundle}</string>
<key>CFBundleExecutable</key><string>${executable}</string>
<key>CFBundleDisplayName</key><string>${xmlTitle}</string>
<key>CFBundleShortVersionString</key><string>${version}</string>
<key>CFBundleVersion</key><string>${build}</string>
<key>MinimumOSVersion</key><string>${minimum}</string>
<key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>
`)
}

function ipaFixture({ executable = 'Demo', compressed = true, ...fields } = {}) {
  const binaryBytes = arm64Fixture(words => words(0x200, 0xd65f03c0))
  const files = {
    [`Payload/${executable}.app/Info.plist`]: infoPlist({ executable, ...fields }),
    [`Payload/${executable}.app/${executable}`]: binaryBytes,
    [`Payload/${executable}.app/AppIcon.png`]: new Uint8Array(64),
  }
  const bytes = zipSync(files, { level: compressed ? 6 : 0 })
  const uncompressed = Object.values(files).reduce((sum, value) => sum + value.byteLength, 0)
  return { bytes, binaryBytes, files, uncompressed }
}

function apkFixtureArchive() {
  return Buffer.from(apkFixture({}, {
    'classes2.dex': primary,
    'lib/arm64-v8a/libdemo.so': primary,
    'META-INF/androidx.compose.runtime_runtime.version': primary,
  }))
}

test('native Blood packager binary exists and source follows Blood v0.0.22 rules', () => {
  assert.ok(existsSync(binary), 'run node scripts/compile-blood.mjs packager first')
  const info = statSync(binary)
  assert.ok(info.isFile() && info.size > 0)
  const files = readdirSync(sourceRoot).filter(name => name.endsWith('.blood'))
  assert.ok(files.length >= 4)
  const combined = files.map(name => readFileSync(join(sourceRoot, name), 'utf8')).join('\n')
  assert.ok(!/\blet\s+mut\b/.test(combined), 'Blood v0.0.22 removed let mut')
  assert.ok(!/\bstatic\b/.test(combined), 'no static globals in Blood package')
  assert.ok(combined.includes('@overflow(wrap)'), 'wrapping math must be explicit')
  assert.ok(combined.includes('crc32_value'))
  assert.ok(!/child_process|unzipSync|unzip -/.test(combined), 'inspect must stay pure Blood')
})

test('inspect reads synthetic IPA central directory, sizes, digest and Mach-O presence', () => {
  withTemp(dir => {
    const fixture = ipaFixture()
    const path = join(dir, 'Demo.ipa')
    writeFileSync(path, fixture.bytes)
    const result = run(['inspect', path])
    assert.equal(result.status, 0, result.stderr || result.stdout)
    assert.equal(result.stderr, '')
    const data = JSON.parse(result.stdout)
    assert.equal(data.path, path)
    assert.equal(data.name, 'Demo.ipa')
    assert.equal(data.platform, 'ios')
    assert.equal(data.kind, 'IPA')
    assert.equal(data.format, 'ipa')
    assert.equal(data.entryCount, 3)
    assert.equal(data.entries, 3)
    assert.equal(data.uncompressedSize, fixture.uncompressed)
    assert.equal(data.uncompressed_size, fixture.uncompressed)
    assert.equal(data.compressedSize, data.compressedSize)
    assert.ok(data.compressedSize > 0 && data.compressedSize < data.uncompressedSize)
    assert.equal(data.size, fixture.bytes.byteLength)
    assert.equal(data.sha256, sha256(fixture.bytes))
    assert.equal(data.digest, sha256(fixture.bytes))
    assert.match(data.crc32, /^[0-9a-f]{8}$/)
    assert.equal(data.hasMachO, true)
    assert.equal(data.machoCount, 1)
    assert.equal(data.hasDex, false)
    assert.equal(data.hasDEX, false)
    assert.equal(data.hasInfoPlist, true)
    assert.equal(data.hasAndroidManifest, false)
    assert.equal(data.has_macho, true)
  })
})

test('inspect handles stored IPA archives and reports exact uncompressed totals', () => {
  withTemp(dir => {
    const fixture = ipaFixture({ compressed: false })
    const path = join(dir, 'Stored.ipa')
    writeFileSync(path, fixture.bytes)
    const data = JSON.parse(run(['inspect', path]).stdout)
    assert.equal(data.platform, 'ios')
    assert.equal(data.uncompressedSize, fixture.uncompressed)
    assert.equal(data.compressedSize, fixture.uncompressed)
    assert.equal(data.hasMachO, true)
  })
})

test('inspect detects Android manifest, DEX entries, native libs and metadata', () => {
  withTemp(dir => {
    const bytes = apkFixtureArchive()
    const path = join(dir, 'Tally.apk')
    writeFileSync(path, bytes)
    const result = run(['inspect', path])
    assert.equal(result.status, 0, result.stderr || result.stdout)
    const data = JSON.parse(result.stdout)
    assert.equal(data.platform, 'android')
    assert.equal(data.kind, 'APK')
    assert.equal(data.format, 'apk')
    assert.equal(data.entryCount, 5)
    assert.equal(data.size, bytes.byteLength)
    assert.equal(data.sha256, sha256(bytes))
    assert.ok(data.uncompressedSize > data.compressedSize)
    assert.equal(data.hasMachO, false)
    assert.equal(data.hasDex, true)
    assert.equal(data.hasDEX, true)
    assert.equal(data.dexCount, 2)
    assert.equal(data.hasAndroidManifest, true)
    assert.equal(data.hasInfoPlist, false)
    assert.equal(data.has_dex, true)
  })
})

test('inspect reports unknown plain ZIPs and rejects missing or malformed archives', () => {
  withTemp(dir => {
    const path = join(dir, 'plain.zip')
    writeFileSync(path, zipSync({ 'readme.txt': strToU8('hello') }, { level: 0 }))
    const ok = run(['inspect', path])
    assert.equal(ok.status, 0, ok.stderr)
    const data = JSON.parse(ok.stdout)
    assert.equal(data.platform, 'unknown')
    assert.equal(data.kind, 'ZIP')
    assert.equal(data.entryCount, 1)
    assert.equal(data.hasMachO, false)
    assert.equal(data.hasDex, false)
    assert.equal(data.uncompressedSize, 5)
    assert.equal(data.compressedSize, 5)

    const missing = run(['inspect', join(dir, 'missing.ipa')])
    assert.equal(missing.status, 1)
    assert.match(missing.stderr, /Cannot read archive/)

    const badPath = join(dir, 'bad.apk')
    writeFileSync(badPath, 'not a zip')
    const bad = run(['inspect', badPath])
    assert.equal(bad.status, 1)
    assert.match(bad.stderr, /Invalid or unsupported ZIP archive/)

    const truncated = run(['inspect', join(dir, 'plain.zip')])
    const original = readFileSync(join(dir, 'plain.zip'))
    writeFileSync(join(dir, 'truncated.zip'), original.subarray(0, original.length - 8))
    assert.equal(truncated.status, 0)
    const noEocd = run(['inspect', join(dir, 'truncated.zip')])
    assert.equal(noEocd.status, 1)
  })
})

test('embed writes a base64 ES module that roundtrips the input bytes', async () => {
  await withTempAsync(async dir => {
    const input = Buffer.from([0, 1, 2, 3, 250, 255, 10, 34, 92, 128, 44])
    const inputPath = join(dir, 'asset.bin')
    const outputPath = join(dir, 'nested', 'asset.mjs')
    writeFileSync(inputPath, input)
    const result = run(['embed', inputPath, outputPath])
    assert.equal(result.status, 0, result.stderr || result.stdout)
    assert.match(result.stdout, /^Embedded /)
    const source = readFileSync(outputPath, 'utf8')
    assert.match(source, /^\/\/ Generated from asset\.bin by blood\/packager embed\./)
    assert.match(source, /export const embedded = /)
    assert.match(source, /export default /)
    const module = await import(pathToFileURL(outputPath).href)
    assert.equal(module.default, input.toString('base64'))
    assert.equal(module.base64, module.default)
    assert.equal(module.data, module.default)
    assert.equal(module.embedded, module.default)
    assert.equal(module.sha256, sha256(input))
    assert.equal(module.size, input.byteLength)
    assert.deepEqual(Buffer.from(module.bytes), input)
    assert.deepEqual(Buffer.from(module.default, 'base64'), input)

    const missing = run(['embed', join(dir, 'missing.bin'), join(dir, 'out.mjs')])
    assert.equal(missing.status, 1)
    assert.match(missing.stderr, /Cannot read input file/)
  })
})

test('manifest scans IPA and APK builds into a runtime/library catalog array', () => {
  withTemp(dir => {
    const ipa = ipaFixture({ executable: 'Demo' })
    const ipaPath = join(dir, 'Demo.ipa')
    writeFileSync(ipaPath, ipa.bytes)
    const apk = apkFixtureArchive()
    const apkPath = join(dir, 'Tally.apk')
    writeFileSync(apkPath, apk)
    writeFileSync(join(dir, 'not-a-build.txt'), 'ignored')
    writeFileSync(join(dir, 'Broken.ipa'), 'not a zip')

    const result = run(['manifest', dir])
    assert.equal(result.status, 0, result.stderr || result.stdout)
    const catalog = JSON.parse(result.stdout)
    assert.ok(Array.isArray(catalog))
    assert.equal(catalog.length, 2)
    assert.deepEqual(catalog.map(item => item.file), ['Demo.ipa', 'Tally.apk'])

    const ios = catalog[0]
    assert.equal(ios.id, 'demo')
    assert.equal(ios.title, 'Demo & Friends')
    assert.equal(ios.version, '2.4')
    assert.equal(ios.build, '17')
    assert.equal(ios.bundle, 'com.example.demo')
    assert.equal(ios.engine, 'IPA')
    assert.deepEqual(ios.platforms, ['ios'])
    assert.deepEqual(ios.targets, ['ios', 'arm64', 'wasm'])
    assert.equal(ios.minimum, '16.0')
    assert.equal(ios.landscapeOnly, false)
    assert.equal(ios.revision, sha256(ipa.bytes))
    assert.equal(ios.hashes.ipa, sha256(ipa.bytes))
    assert.equal(ios.hashes.executable, sha256(ipa.binaryBytes))
    assert.equal(ios.hashes.program, sha256(ipa.binaryBytes))
    assert.equal(ios.file, 'Demo.ipa')
    assert.equal(ios.filename, 'Demo.ipa')
    assert.equal(ios.size, ipa.bytes.byteLength)
    assert.equal(ios.format, 'ipa')

    const android = catalog[1]
    assert.equal(android.id, 'apk-' + sha256(apk).slice(0, 32))
    assert.equal(android.title, 'Hello ✓')
    assert.equal(android.version, '1.2.3')
    assert.equal(android.build, '10')
    assert.equal(android.bundle, 'example.folds')
    assert.equal(android.engine, 'APK')
    assert.deepEqual(android.platforms, ['android'])
    assert.deepEqual(android.targets, ['android'])
    assert.equal(android.minimum, '23')
    assert.equal(android.landscapeOnly, true)
    assert.equal(android.revision, sha256(apk))
    assert.equal(android.hashes.apk, sha256(apk))
    assert.equal(android.activity, 'example.folds.Start')
    assert.equal(android.android.activity, 'example.folds.Start')
    assert.deepEqual(android.android.permissions, ['android.permission.POST_NOTIFICATIONS'])
    assert.equal(android.android.target, 35)
    assert.equal(android.android.dexCount, 2)
    assert.equal(android.android.nativeLibraries, 1)
    assert.equal(android.android.compose, true)
    assert.equal(android.android.unity, false)
    assert.equal(android.android.requiresSplits, false)
    assert.equal(android.android.internet, false)
    assert.equal(android.android.networkSecurityConfig, false)
    assert.equal(android.size, apk.byteLength)

    const missing = run(['manifest', join(dir, 'missing')])
    assert.equal(missing.status, 1)
    assert.match(missing.stderr, /Cannot list build directory/)
  })
})

test('manifest also reads plain XML Android manifests', () => {
  withTemp(dir => {
    const xml = `<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="com.example.plain" android:versionName="2.5" android:versionCode="7">
  <uses-sdk android:minSdkVersion="24" android:targetSdkVersion="34"/>
  <uses-permission android:name="android.permission.INTERNET"/>
  <application android:label="Plain App">
    <activity android:name=".Main" android:screenOrientation="portrait">
      <intent-filter>
        <action android:name="android.intent.action.MAIN"/>
        <category android:name="android.intent.category.LAUNCHER"/>
      </intent-filter>
    </activity>
  </application>
</manifest>`
    const archive = zipSync({
      'AndroidManifest.xml': strToU8(xml),
      'classes.dex': strToU8('dex\n035\0xx'),
      'lib/arm64-v8a/libdemo.so': strToU8('x'),
    }, { level: 0 })
    writeFileSync(join(dir, 'Plain.apk'), archive)
    const result = run(['manifest', dir])
    assert.equal(result.status, 0, result.stderr || result.stdout)
    const [item] = JSON.parse(result.stdout)
    assert.equal(item.title, 'Plain App')
    assert.equal(item.bundle, 'com.example.plain')
    assert.equal(item.version, '2.5')
    assert.equal(item.build, '7')
    assert.equal(item.minimum, '24')
    assert.equal(item.landscapeOnly, false)
    assert.equal(item.activity, 'com.example.plain.Main')
    assert.equal(item.android.internet, true)
    assert.equal(item.android.target, 34)
    assert.equal(item.android.dexCount, 1)
    assert.equal(item.android.nativeLibraries, 1)
  })
})

test('check-blood audits native and Wasm packages, missing artifacts and orphan modules', () => {
  withTemp(dir => {
    mkdirSync(join(dir, 'blood/wasm-a'), { recursive: true })
    writeFileSync(join(dir, 'blood/wasm-a/package.blood'), 'Package { name: "wasm-a.main" entry: "wasm-a.main" }\n')
    writeFileSync(join(dir, 'blood/wasm-a/abi.json'), '{}\n')
    mkdirSync(join(dir, 'runtime/wasm'), { recursive: true })
    writeFileSync(join(dir, 'runtime/wasm/wasm-a.mjs'), 'export default 1\n')
    writeFileSync(join(dir, 'runtime/wasm/orphan.mjs'), 'export default 2\n')

    mkdirSync(join(dir, 'blood/wasm-missing'), { recursive: true })
    writeFileSync(join(dir, 'blood/wasm-missing/package.blood'), 'Package { name: "wasm-missing.main" }\n')
    writeFileSync(join(dir, 'blood/wasm-missing/abi.json'), '{}\n')

    mkdirSync(join(dir, 'blood/native-b'), { recursive: true })
    writeFileSync(join(dir, 'blood/native-b/package.blood'), 'Package { name: "native-b.main" }\n')
    mkdirSync(join(dir, 'dist/blood'), { recursive: true })
    writeFileSync(join(dir, 'dist/blood/native-b'), '#!/bin/true\n')

    mkdirSync(join(dir, 'blood/native-missing'), { recursive: true })
    writeFileSync(join(dir, 'blood/native-missing/package.blood'), 'Package { name: "native-missing.main" }\n')

    mkdirSync(join(dir, 'blood/not-a-package'), { recursive: true })
    writeFileSync(join(dir, 'blood/not-a-package/README.md'), 'ignored\n')

    const text = run(['check-blood'], { cwd: dir })
    assert.equal(text.status, 0, text.stderr || text.stdout)
    assert.match(text.stdout, /Native\s+native-b\s+built\s+dist\/blood\/native-b/)
    assert.match(text.stdout, /Native\s+native-missing\s+missing\s+dist\/blood\/native-missing/)
    assert.match(text.stdout, /Wasm\s+wasm-a\s+built\s+runtime\/wasm\/wasm-a\.mjs/)
    assert.match(text.stdout, /Wasm\s+wasm-missing\s+missing\s+runtime\/wasm\/wasm-missing\.mjs/)
    assert.match(text.stdout, /runtime\/wasm\/orphan\.mjs \(no matching blood package\)/)
    assert.match(text.stdout, /Summary: 4 packages \(2 Native, 2 Wasm\), 2 built, 2 missing, 1 orphan runtime\/wasm modules/)
    assert.ok(!text.stdout.includes('not-a-package'))

    const json = run(['check-blood', '--json'], { cwd: dir })
    assert.equal(json.status, 0, json.stderr || json.stdout)
    const report = JSON.parse(json.stdout)
    assert.equal(report.packages.length, 4)
    assert.deepEqual(report.summary, { packages: 4, native: 2, wasm: 2, built: 2, missing: 2 })
    assert.deepEqual(report.orphans, ['runtime/wasm/orphan.mjs'])
    const wasmA = report.packages.find(item => item.name === 'wasm-a')
    assert.deepEqual(wasmA, {
      name: 'wasm-a',
      kind: 'Wasm',
      built: true,
      status: 'built',
      artifact: join('runtime/wasm', 'wasm-a.mjs'),
    })
    const nativeMissing = report.packages.find(item => item.name === 'native-missing')
    assert.equal(nativeMissing.kind, 'Native')
    assert.equal(nativeMissing.built, false)
    assert.equal(nativeMissing.status, 'missing')

    const absent = run(['check-blood'], { cwd: join(dir, 'runtime') })
    assert.equal(absent.status, 1)
    assert.match(absent.stderr, /No blood\/ package directory/)
  })
})

test('check-blood reports the repository packager as a built native Blood package', () => {
  const result = run(['check-blood'])
  assert.equal(result.status, 0, result.stderr || result.stdout)
  assert.match(result.stdout, /Native\s+packager\s+built\s+dist\/blood\/packager/)
  assert.match(result.stdout, /Summary: \d+ packages \(\d+ Native, \d+ Wasm\)/)
})

test('usage and unknown commands are handled without trapping', () => {
  const help = run(['--help'])
  assert.equal(help.status, 0)
  assert.match(help.stdout, /inspect <archive\.ipa\|apk>/)
  assert.match(help.stdout, /embed <input-file> <output\.mjs>/)
  assert.match(help.stdout, /manifest <dir>/)
  assert.match(help.stdout, /check-blood/)
  const version = run(['--version'])
  assert.equal(version.status, 0)
  assert.match(version.stdout, /^packager 1\.0\.0/)
  const unknown = run(['nope'])
  assert.equal(unknown.status, 2)
  assert.match(unknown.stderr, /Unknown command: nope/)
  const missingArg = run(['inspect'])
  assert.equal(missingArg.status, 2)
})
