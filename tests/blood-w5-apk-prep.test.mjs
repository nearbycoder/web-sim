import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { zipSync } from 'fflate'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pkgDir = resolve(root, 'blood/apk-prep')
const sourceFile = resolve(pkgDir, 'src/main.blood')
const testsFile = resolve(pkgDir, 'src/lib_tests.blood')
const packageFile = resolve(pkgDir, 'package.blood')
const binary = resolve(root, 'dist/blood/apk-prep')

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function run(args, options = {}) {
  return spawnSync(binary, args, { encoding: 'utf8', timeout: 30000, ...options })
}

function parseJson(result) {
  assert.equal(result.stderr, '', `stderr: ${result.stderr}`)
  return JSON.parse(result.stdout)
}

function buildApk() {
  const manifest = Buffer.from('<manifest package="com.example.demo" versionCode="1"/>')
  const dex = Buffer.from(`dex\n035\0${'D'.repeat(600)}`)
  const resources = Buffer.from(`ARSC${'R'.repeat(2048)}`)
  const nativeArm = Buffer.from(`${'A'.repeat(256)}`)
  const nativeX64 = Buffer.from(`${'X'.repeat(256)}`)
  const launcherPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, ...Array(64).fill(7)])
  const launcherXml = Buffer.from('<adaptive-icon><background/></adaptive-icon>')
  const asset = Buffer.from('asset bytes')
  const metaManifest = Buffer.from('Manifest-Version: 1.0\nCreated-By: test\n')
  const metaCert = Buffer.from('Signature-Version: 1.0\n')
  const entries = {
    'AndroidManifest.xml': [manifest, { level: 0 }],
    'classes.dex': [dex, { level: 6 }],
    'classes2.dex': [dex, { level: 6 }],
    'classes3.dex': [dex, { level: 0 }],
    'classes10.dex': [dex, { level: 0 }],
    'resources.arsc': [resources, { level: 6 }],
    'lib/arm64-v8a/libdemo.so': [nativeArm, { level: 0 }],
    'lib/x86_64/libdemo.so': [nativeX64, { level: 6 }],
    'res/mipmap-hdpi/ic_launcher.png': [launcherPng, { level: 0 }],
    'res/mipmap-anydpi-v26/ic_launcher.xml': [launcherXml, { level: 6 }],
    'assets/data.bin': [asset, { level: 0 }],
    'META-INF/MANIFEST.MF': [metaManifest, { level: 0 }],
    'META-INF/CERT.SF': [metaCert, { level: 0 }],
  }
  const bytes = Buffer.from(zipSync(entries, { level: 6 }))
  let uncompressed = 0
  for (const [data] of Object.values(entries)) uncompressed += data.length
  return {
    bytes,
    uncompressed,
    sizes: {
      manifest: manifest.length,
      resources: resources.length,
      dexCount: 4,
      entries: Object.keys(entries).length,
    },
  }
}

test('apk-prep is a zero-unsafe native Blood CLI artifact', () => {
  for (const file of [sourceFile, testsFile, packageFile, binary]) {
    assert.ok(existsSync(file), `missing ${file}`)
  }
  const source = readFileSync(sourceFile, 'utf8')
  const tests = readFileSync(testsFile, 'utf8')
  const manifest = readFileSync(packageFile, 'utf8')
  assert.doesNotMatch(source, /std\.Unsafe|@unsafe|\bextern\b|\blet\s+mut\b/)
  assert.doesNotMatch(tests, /std\.Unsafe|@unsafe|\bextern\b|\blet\s+mut\b/)
  assert.match(manifest, /name:\s*"apk_prep\.main"/)
  assert.match(manifest, /entry:\s*"apk_prep\.main"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  assert.ok(statSync(binary).isFile())
  assert.ok(statSync(binary).size > 50_000, 'native binary should be substantial')

  const help = run(['--help'])
  assert.equal(help.status, 0, help.stderr)
  assert.match(help.stdout, /^Usage: apk-prep/)
  assert.match(help.stdout, /--check-compat/)
  const version = run(['--version'])
  assert.equal(version.status, 0, version.stderr)
  assert.match(version.stdout, /^apk-prep 1\.0\.0/)
})

test('apk-prep inspects stored and deflated APK entries, multi-DEX, ABIs, icons and SHA-256', () => {
  const dir = mkdtempSync(join(tmpdir(), 'blood-apk-prep-'))
  try {
    const fixture = buildApk()
    const path = join(dir, 'sample.apk')
    writeFileSync(path, fixture.bytes)

    const result = run(['--json', path])
    assert.equal(result.status, 0, result.stderr)
    const info = parseJson(result)
    const hash = sha256(fixture.bytes)

    assert.equal(info.path, path)
    assert.equal(info.file, path)
    assert.equal(info.name, 'sample.apk')
    assert.equal(info.platform, 'android')
    assert.equal(info.format, 'apk')
    assert.equal(info.engine, 'APK')
    assert.equal(info.sha256, hash)
    assert.equal(info.digest, hash)
    assert.equal(info.revision, hash)
    assert.equal(info.id, `apk-${hash.slice(0, 32)}`)
    assert.equal(info.size, fixture.bytes.length)
    assert.equal(info.bytes, fixture.bytes.length)
    assert.equal(info.entries, fixture.sizes.entries)
    assert.equal(info.entryCount, fixture.sizes.entries)
    assert.equal(info.storedEntries, 8)
    assert.equal(info.deflatedEntries, 5)
    assert.equal(info.storedEntries + info.deflatedEntries, info.entries)
    assert.equal(info.uncompressedSize, fixture.uncompressed)
    assert.ok(info.compressedSize > 0 && info.compressedSize < info.uncompressedSize)
    assert.ok(info.entryNames.includes('AndroidManifest.xml'))
    assert.ok(info.entryNames.includes('lib/arm64-v8a/libdemo.so'))
    assert.ok(info.entryNames.includes('res/mipmap-hdpi/ic_launcher.png'))

    assert.equal(info.hasManifest, true)
    assert.equal(info.hasAndroidManifest, true)
    assert.equal(info.manifest, true)
    assert.equal(info.manifestPath, 'AndroidManifest.xml')
    assert.equal(info.manifestSize, fixture.sizes.manifest)
    assert.equal(info.hasResources, true)
    assert.equal(info.resources, true)
    assert.equal(info.resourcesPath, 'resources.arsc')
    assert.equal(info.resourcesSize, fixture.sizes.resources)
    assert.equal(info.hasDex, true)
    assert.equal(info.dexPresent, true)
    assert.equal(info.hasPrimaryDex, true)
    assert.equal(info.dexCount, fixture.sizes.dexCount)
    assert.deepEqual(info.dex, ['classes.dex', 'classes2.dex', 'classes3.dex', 'classes10.dex'])
    assert.deepEqual(info.dexFiles, info.dex)
    assert.deepEqual(info.abis, ['arm64-v8a', 'x86_64'])
    assert.deepEqual(info.nativeLibraries, ['lib/arm64-v8a/libdemo.so', 'lib/x86_64/libdemo.so'])
    assert.deepEqual(info.nativeLibs, info.nativeLibraries)
    assert.equal(info.nativeLibCount, 2)
    assert.equal(info.hasNativeLibs, true)
    assert.deepEqual(info.icons, ['res/mipmap-anydpi-v26/ic_launcher.xml', 'res/mipmap-hdpi/ic_launcher.png'])
    assert.equal(info.iconCount, 2)
    assert.equal(info.icon, 'res/mipmap-anydpi-v26/ic_launcher.xml')
    assert.equal(info.signed, true)
    assert.equal(info.signedV1, true)
    assert.equal(info.signedV2, false)
    assert.equal(info.signature.v1, true)
    assert.equal(info.signature.v2, false)
    assert.equal(info.zip.valid, true)
    assert.equal(info.zip.entries, fixture.sizes.entries)
    assert.equal(info.compatible, true)
    assert.equal(info.compat.compatible, true)
    assert.equal(info.compat.ok, true)
    assert.equal(info.compat.status, 'compatible')
    assert.deepEqual(info.issues, [])
    assert.ok(info.warnings.includes('contains native libraries'))

    const compat = run(['--check-compat', path])
    assert.equal(compat.status, 0, compat.stderr)
    const checked = parseJson(compat)
    assert.equal(checked.sha256, hash)
    assert.equal(checked.compatible, true)
    assert.equal(checked.compat.compatible, true)

    const plain = run([path])
    assert.equal(plain.status, 0, plain.stderr)
    assert.equal(parseJson(plain).sha256, hash)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('apk-prep rejects invalid ZIP archives and reports incompatible packages', () => {
  const dir = mkdtempSync(join(tmpdir(), 'blood-apk-prep-invalid-'))
  try {
    const bad = join(dir, 'bad.apk')
    writeFileSync(bad, Buffer.from('PK\u0003\u0004 definitely not a complete zip archive'))
    const badResult = run(['--json', bad])
    assert.notEqual(badResult.status, 0)
    assert.equal(badResult.stdout, '')
    assert.match(badResult.stderr, /invalid ZIP/i)

    const fixture = buildApk()
    const valid = join(dir, 'valid.apk')
    writeFileSync(valid, fixture.bytes)
    const truncatedPath = join(dir, 'truncated.apk')
    writeFileSync(truncatedPath, fixture.bytes.subarray(0, Math.floor(fixture.bytes.length / 2)))
    const truncated = run(['--json', truncatedPath])
    assert.notEqual(truncated.status, 0)
    assert.equal(truncated.stdout, '')
    assert.match(truncated.stderr, /invalid ZIP/i)

    const broken = Buffer.from(fixture.bytes)
    const eocd = broken.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
    assert.ok(eocd > 0)
    const centralOffset = broken.readUInt32LE(eocd + 16)
    broken.writeUInt32LE(0, centralOffset)
    const brokenPath = join(dir, 'broken-central.apk')
    writeFileSync(brokenPath, broken)
    const brokenResult = run(['--json', brokenPath])
    assert.notEqual(brokenResult.status, 0)
    assert.equal(brokenResult.stdout, '')
    assert.match(brokenResult.stderr, /invalid ZIP/i)

    const missing = run(['--json', join(dir, 'missing.apk')])
    assert.notEqual(missing.status, 0)
    assert.match(missing.stderr, /cannot read/i)

    const notApk = join(dir, 'notes.txt')
    writeFileSync(notApk, fixture.bytes)
    const wrongExtension = run(['--json', notApk])
    assert.notEqual(wrongExtension.status, 0)
    assert.match(wrongExtension.stderr, /\.apk/i)

    const incompletePath = join(dir, 'incomplete.apk')
    writeFileSync(incompletePath, Buffer.from(zipSync({ 'assets/readme.txt': Buffer.from('hello') })))
    const inspect = run(['--json', incompletePath])
    assert.equal(inspect.status, 0, inspect.stderr)
    const info = parseJson(inspect)
    assert.equal(info.hasManifest, false)
    assert.equal(info.manifestPath, null)
    assert.equal(info.hasResources, false)
    assert.equal(info.resourcesPath, null)
    assert.equal(info.hasDex, false)
    assert.equal(info.icon, null)
    assert.equal(info.compatible, false)
    assert.deepEqual(info.issues, ['missing AndroidManifest.xml', 'missing classes.dex'])
    assert.equal(info.compat.compatible, false)
    assert.equal(info.compat.status, 'incompatible')

    const check = run(['--check-compat', incompletePath])
    assert.equal(check.status, 1)
    assert.equal(check.stderr, '')
    const checked = JSON.parse(check.stdout)
    assert.equal(checked.compatible, false)
    assert.deepEqual(checked.compat.issues, ['missing AndroidManifest.xml', 'missing classes.dex'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
