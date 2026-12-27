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

function crc32(bytes) {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
    }
  }
  return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0')
}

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

test('list reports sorted central-directory entries with ratios and CRC-32 hex', () => {
  withTemp(dir => {
    const payload = strToU8('A'.repeat(500) + 'compressible payload '.repeat(40))
    const files = {
      'z/last.txt': strToU8('123456789'),
      'a/first.txt': payload,
      'm/mid.txt': strToU8('middle entry'),
    }
    const path = join(dir, 'Listing.zip')
    const bytes = zipSync(files, { level: 6 })
    writeFileSync(path, bytes)

    const result = run(['list', path, '--json'])
    assert.equal(result.status, 0, result.stderr || result.stdout)
    assert.equal(result.stderr, '')
    const data = JSON.parse(result.stdout)
    assert.equal(data.path, path)
    assert.equal(data.name, 'Listing.zip')
    assert.equal(data.format, 'zip')
    assert.equal(data.kind, 'ZIP')
    assert.equal(data.entryCount, 3)
    assert.equal(data.count, 3)
    assert.equal(data.size, bytes.byteLength)
    assert.equal(data.sha256, sha256(bytes))
    assert.equal(data.crc32, crc32(bytes))
    assert.deepEqual(data.entries.map(entry => entry.name), [
      'a/first.txt',
      'm/mid.txt',
      'z/last.txt',
    ])

    const [first, middle, last] = data.entries
    assert.equal(first.method, 8)
    assert.equal(first.methodName, 'deflate')
    assert.equal(first.uncompressed, payload.byteLength)
    assert.ok(first.compressed < first.uncompressed)
    assert.equal(first.crc32, crc32(payload))
    assert.match(first.crc32, /^[0-9a-f]{8}$/)
    assert.ok(first.ratio > 0 && first.ratio < 1)
    assert.ok(first.ratioPercent > 0 && first.ratioPercent < 100)
    assert.equal(first.sha256, sha256(payload))
    assert.equal(first.uncompressedSize, payload.byteLength)

    assert.equal(middle.uncompressed, files['m/mid.txt'].byteLength)
    assert.equal(middle.crc32, crc32(files['m/mid.txt']))
    assert.equal(last.crc32, 'cbf43926')
    assert.equal(last.sha256, sha256(files['z/last.txt']))

    const text = run(['list', path])
    assert.equal(text.status, 0, text.stderr || text.stdout)
    assert.match(text.stdout, /Archive: .*Listing\.zip/)
    assert.match(text.stdout, /Entries: 3/)
    const firstAt = text.stdout.indexOf('a/first.txt')
    const midAt = text.stdout.indexOf('m/mid.txt')
    const lastAt = text.stdout.indexOf('z/last.txt')
    assert.ok(firstAt >= 0 && firstAt < midAt && midAt < lastAt)
    assert.match(text.stdout, new RegExp(first.crc32))
    assert.match(text.stdout, /deflate/)

    const storedPath = join(dir, 'StoredListing.zip')
    const storedBytes = zipSync({ 'stored.txt': strToU8('plain stored data') }, { level: 0 })
    writeFileSync(storedPath, storedBytes)
    const stored = JSON.parse(run(['list', storedPath, '--json']).stdout)
    assert.equal(stored.entries[0].method, 0)
    assert.equal(stored.entries[0].methodName, 'stored')
    assert.equal(stored.entries[0].stored, true)
    assert.equal(stored.entries[0].ratio, 1)
    assert.equal(stored.entries[0].ratioPercent, 100)
    assert.match(run(['list', storedPath]).stdout, /1\.0000\s+stored\s+stored\.txt/)

    const missing = run(['list', join(dir, 'missing.zip')])
    assert.equal(missing.status, 1)
    assert.match(missing.stderr, /Cannot read archive/)
    writeFileSync(join(dir, 'bad.zip'), 'not a zip')
    const bad = run(['list', join(dir, 'bad.zip')])
    assert.equal(bad.status, 1)
    assert.match(bad.stderr, /Invalid or unsupported ZIP archive/)
  })
})

test('extract writes stored and deflated entries to files and stdout', () => {
  withTemp(dir => {
    const compressed = ipaFixture({ compressed: true })
    const compressedPath = join(dir, 'Compressed.ipa')
    writeFileSync(compressedPath, compressed.bytes)

    for (const [entry, expected] of Object.entries(compressed.files)) {
      const outPath = join(dir, 'out', entry.replaceAll('/', '_'))
      const toFile = run(['extract', compressedPath, entry, '-o', outPath])
      assert.equal(toFile.status, 0, toFile.stderr || toFile.stdout)
      assert.match(toFile.stdout, /^Extracted /)
      assert.match(toFile.stdout, new RegExp(sha256(expected)))
      assert.deepEqual(readFileSync(outPath), Buffer.from(expected))

      const toStdout = run(['extract', compressedPath, entry], { encoding: 'buffer' })
      assert.equal(toStdout.status, 0, toStdout.stderr?.toString())
      assert.deepEqual(Buffer.from(toStdout.stdout), Buffer.from(expected))
    }

    const stored = ipaFixture({ compressed: false })
    const storedPath = join(dir, 'Stored.ipa')
    writeFileSync(storedPath, stored.bytes)
    const entry = 'Payload/Demo.app/AppIcon.png'
    const storedOut = run(['extract', storedPath, entry])
    assert.equal(storedOut.status, 0, storedOut.stderr)
    assert.deepEqual(Buffer.from(storedOut.stdout, 'utf8'), Buffer.from(stored.files[entry]))

    const missingEntry = run(['extract', compressedPath, 'Payload/Nope'])
    assert.equal(missingEntry.status, 1)
    assert.match(missingEntry.stderr, /Entry not found/)
    const missingArchive = run(['extract', join(dir, 'missing.ipa'), entry])
    assert.equal(missingArchive.status, 1)
    assert.match(missingArchive.stderr, /Cannot read archive/)
    assert.equal(run(['extract']).status, 2)
    assert.equal(run(['extract', compressedPath, entry, '-o']).status, 2)
  })
})

test('diff compares central directories, sizes, CRC-32 and content hashes', () => {
  withTemp(dir => {
    const keep = strToU8('unchanged payload')
    const removed = strToU8('removed payload')
    const oldChanged = strToU8('short')
    const newChanged = strToU8('a significantly longer changed payload')
    const added = strToU8('brand new entry')
    const aBytes = zipSync({
      'keep.txt': keep,
      'removed.txt': removed,
      'changed.txt': oldChanged,
    }, { level: 6 })
    const bBytes = zipSync({
      'changed.txt': newChanged,
      'added.txt': added,
      'keep.txt': keep,
    }, { level: 6 })
    const aPath = join(dir, 'A.zip')
    const bPath = join(dir, 'B.zip')
    writeFileSync(aPath, aBytes)
    writeFileSync(bPath, bBytes)

    const result = run(['diff', aPath, bPath, '--json'])
    assert.equal(result.status, 0, result.stderr || result.stdout)
    assert.equal(result.stderr, '')
    const data = JSON.parse(result.stdout)
    assert.equal(data.a, aPath)
    assert.equal(data.b, bPath)
    assert.equal(data.pathA, aPath)
    assert.equal(data.pathB, bPath)
    assert.equal(data.archiveA.path, aPath)
    assert.equal(data.archiveB.path, bPath)
    assert.equal(data.archiveA.sha256, sha256(aBytes))
    assert.equal(data.archiveB.sha256, sha256(bBytes))
    assert.equal(data.archiveA.entryCount, 3)
    assert.equal(data.archiveB.entryCount, 3)
    assert.equal(data.addedCount, 1)
    assert.equal(data.removedCount, 1)
    assert.equal(data.changedCount, 1)
    assert.equal(data.unchangedCount, 1)
    assert.equal(data.identical, false)
    assert.deepEqual(data.added.map(entry => entry.name), ['added.txt'])
    assert.deepEqual(data.removed.map(entry => entry.name), ['removed.txt'])
    assert.deepEqual(data.unchanged, ['keep.txt'])
    assert.deepEqual(data.counts, { added: 1, removed: 1, changed: 1, unchanged: 1 })
    assert.equal(data.added[0].crc32, crc32(added))
    assert.equal(data.added[0].sha256, sha256(added))
    assert.equal(data.removed[0].crc32, crc32(removed))
    assert.equal(data.removed[0].sha256, sha256(removed))
    assert.equal(data.archiveSizeDelta, bBytes.byteLength - aBytes.byteLength)
    assert.equal(data.uncompressedDelta, added.byteLength + newChanged.byteLength - removed.byteLength - oldChanged.byteLength)

    assert.equal(data.changed.length, 1)
    const changed = data.changed[0]
    assert.equal(changed.name, 'changed.txt')
    assert.equal(changed.old.name, 'changed.txt')
    assert.equal(changed.new.name, 'changed.txt')
    assert.equal(changed.oldSha256, sha256(oldChanged))
    assert.equal(changed.newSha256, sha256(newChanged))
    assert.equal(changed.oldCrc32, crc32(oldChanged))
    assert.equal(changed.newCrc32, crc32(newChanged))
    assert.equal(changed.oldSize, oldChanged.byteLength)
    assert.equal(changed.newSize, newChanged.byteLength)
    assert.equal(changed.sizeDelta, newChanged.byteLength - oldChanged.byteLength)
    assert.equal(changed.uncompressedDelta, changed.sizeDelta)
    assert.equal(changed.crcChanged, true)
    assert.equal(changed.sha256Changed, true)
    assert.equal(changed.hashChanged, true)
    assert.equal(changed.methodChanged, false)
    assert.equal(changed.sizeChanged, true)
    assert.notEqual(changed.oldCrc32, changed.newCrc32)
    assert.notEqual(changed.oldSha256, changed.newSha256)

    const text = run(['diff', aPath, bPath])
    assert.equal(text.status, 0, text.stderr || text.stdout)
    assert.match(text.stdout, /Added \(1\):/)
    assert.match(text.stdout, /Removed \(1\):/)
    assert.match(text.stdout, /Changed \(1\):/)
    assert.match(text.stdout, /\+ added\.txt/)
    assert.match(text.stdout, /- removed\.txt/)
    assert.match(text.stdout, /~ changed\.txt/)
    assert.match(text.stdout, new RegExp(`sizeDelta=${changed.sizeDelta}`))
    assert.match(text.stdout, /crcChanged=true/)
    assert.match(text.stdout, /hashChanged=true/)
    assert.match(text.stdout, /Archives differ/)

    const sameJson = JSON.parse(run(['diff', aPath, aPath, '--json']).stdout)
    assert.equal(sameJson.identical, true)
    assert.equal(sameJson.addedCount, 0)
    assert.equal(sameJson.removedCount, 0)
    assert.equal(sameJson.changedCount, 0)
    assert.equal(sameJson.unchangedCount, 3)
    assert.equal(sameJson.archiveSizeDelta, 0)
    assert.match(run(['diff', aPath, aPath]).stdout, /Archives are identical/)

    const missing = run(['diff', aPath, join(dir, 'missing.zip')])
    assert.equal(missing.status, 1)
    assert.match(missing.stderr, /Cannot read archive/)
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
  assert.match(help.stdout, /list <archive> \[--json\]/)
  assert.match(help.stdout, /extract <archive> <entry> \[-o <out>\]/)
  assert.match(help.stdout, /diff <archiveA> <archiveB> \[--json\]/)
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
