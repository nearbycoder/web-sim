import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'
import { decode as decodePNG, encode as encodePNG } from 'fast-png'
import { comparePng } from '../agent/compare.mjs'
import { GuestCookies, responseCookies } from '../runtime/guest-cookies.mjs'
import {
  authExpectation,
  returnAddress,
  cleanReturnLink,
  readAuthReturn,
  formatReturnLink,
  matchesAuthCallback,
} from '../runtime/auth-return.mjs'
import { Cookie, domainMatch, pathMatch, defaultPath, parseDate as toughParseDate } from 'tough-cookie'
import makeRuntimeHelpers from '../runtime/wasm/runtime-helpers.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const installerBinary = resolve(root, 'dist/blood/installer')
const helpersModule = resolve(root, 'runtime/wasm/runtime-helpers.mjs')
const helpersSource = resolve(root, 'blood/runtime-helpers/src/lib.blood')
const helpersAbi = resolve(root, 'blood/runtime-helpers/abi.json')
const helpers = makeRuntimeHelpers({})
const decoder = new TextDecoder()

function helperBytes(fn, ...args) {
  const length = fn(...args)
  return helpers.bytes.slice(0, length)
}

function helperText(fn, ...args) {
  return decoder.decode(helperBytes(fn, ...args))
}

function helperJson(fn, ...args) {
  const text = helperText(fn, ...args)
  return text.length === 0 ? null : JSON.parse(text)
}

function runInstaller(args, cwd) {
  return spawnSync(installerBinary, args, { cwd, encoding: 'utf8', timeout: 30000 })
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

test('native Blood installer computes SHA-256 digests matching Node crypto', () => {
  assert.ok(existsSync(installerBinary), 'run node scripts/compile-blood.mjs installer first')
  const dir = mkdtempSync(join(tmpdir(), 'blood-installer-digest-'))
  try {
    const fixtures = [
      ['empty.bin', Buffer.alloc(0)],
      ['text.txt', Buffer.from('hello world')],
      ['block-55.bin', Buffer.from(Array.from({ length: 55 }, (_, i) => (i * 37) & 255))],
      ['block-56.bin', Buffer.from(Array.from({ length: 56 }, (_, i) => (i * 53) & 255))],
      ['block-64.bin', Buffer.from(Array.from({ length: 64 }, (_, i) => (i * 71) & 255))],
      ['large.bin', Buffer.from(Array.from({ length: 1000 }, (_, i) => (i * 19 + 7) & 255))],
    ]
    for (const [name, data] of fixtures) {
      const path = join(dir, name)
      writeFileSync(path, data)
      const result = runInstaller(['digest', path], dir)
      assert.equal(result.status, 0, result.stderr || result.stdout)
      assert.equal(result.stderr, '')
      assert.equal(result.stdout.trim(), sha256(data), name)
    }
    const missing = runInstaller(['digest', join(dir, 'missing.bin')], dir)
    assert.notEqual(missing.status, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('native Blood installer copies, catalogs, inspects, lists and removes packages', () => {
  assert.ok(existsSync(installerBinary), 'run node scripts/compile-blood.mjs installer first')
  const dir = mkdtempSync(join(tmpdir(), 'blood-installer-library-'))
  try {
    const apkBytes = Buffer.from('PK\u0003\u0004 fake android package bytes')
    const ipaBytes = Buffer.from('PK\u0003\u0004 fake ios package bytes')
    const zipBytes = Buffer.from('PK\u0003\u0004 fake ios app zip bytes')
    writeFileSync(join(dir, 'sample.apk'), apkBytes)
    writeFileSync(join(dir, 'sample.ipa'), ipaBytes)
    writeFileSync(join(dir, 'sample.app.zip'), zipBytes)
    writeFileSync(join(dir, 'ignored.txt'), 'not an archive')

    const bad = runInstaller(['install', 'ignored.txt'], dir)
    assert.notEqual(bad.status, 0)
    assert.match(bad.stderr, /Select an Android\.apk|Select an Android \.apk/i)

    const installed = []
    for (const [file, platform, engine, format, bytes] of [
      ['sample.apk', 'android', 'APK', 'apk', apkBytes],
      ['sample.ipa', 'ios', 'IPA', 'ipa', ipaBytes],
      ['sample.app.zip', 'ios', 'APP', 'zip', zipBytes],
    ]) {
      const result = runInstaller(['install', file], dir)
      assert.equal(result.status, 0, result.stderr || result.stdout)
      assert.equal(result.stderr, '')
      const manifest = JSON.parse(result.stdout)
      assert.equal(manifest.platform, platform)
      assert.equal(manifest.engine, engine)
      assert.equal(manifest.format, format)
      assert.equal(manifest.digest, sha256(bytes))
      assert.equal(manifest.sha256, sha256(bytes))
      assert.equal(manifest.size, bytes.length)
      assert.equal(manifest.bytes, bytes.length)
      assert.equal(manifest.id.length, 36)
      assert.equal(manifest.id.startsWith(platform === 'android' ? 'apk-' : 'ios-'), true)
      const storedProgram = join(dir, manifest.program)
      assert.equal(readFileSync(storedProgram).equals(bytes), true)

      const storedDir = dirname(storedProgram)
      const storedManifest = JSON.parse(readFileSync(join(storedDir, 'manifest.json'), 'utf8'))
      assert.deepEqual(storedManifest, manifest)
      installed.push(manifest)
    }

    assert.ok(existsSync(join(dir, '.work/android-apps/catalog.json')))
    assert.ok(existsSync(join(dir, '.work/ios-apps/catalog.json')))
    const androidCatalog = JSON.parse(readFileSync(join(dir, '.work/android-apps/catalog.json'), 'utf8'))
    assert.equal(androidCatalog.length, 1)
    assert.equal(androidCatalog[0].id, installed[0].id)
    const iosCatalog = JSON.parse(readFileSync(join(dir, '.work/ios-apps/catalog.json'), 'utf8'))
    assert.deepEqual(iosCatalog.map(item => item.id), installed.slice(1).map(item => item.id).sort())

    const listed = runInstaller(['list'], dir)
    assert.equal(listed.status, 0, listed.stderr || listed.stdout)
    const entries = JSON.parse(listed.stdout)
    assert.deepEqual(entries.map(item => item.id), installed.map(item => item.id).sort())

    const apk = installed[0]
    const info = runInstaller(['info', apk.id], dir)
    assert.equal(info.status, 0, info.stderr || info.stdout)
    assert.deepEqual(JSON.parse(info.stdout), apk)

    const missingInfo = runInstaller(['info', 'apk-does-not-exist'], dir)
    assert.notEqual(missingInfo.status, 0)

    const removed = runInstaller(['remove', apk.id], dir)
    assert.equal(removed.status, 0, removed.stderr || removed.stdout)
    assert.deepEqual(JSON.parse(removed.stdout), { removed: true, id: apk.id })
    assert.equal(existsSync(join(dir, '.work/android-apps', apk.id)), false)
    const catalogAfter = JSON.parse(readFileSync(join(dir, '.work/android-apps/catalog.json'), 'utf8'))
    assert.deepEqual(catalogAfter, [])
    const listAfter = JSON.parse(runInstaller(['list'], dir).stdout)
    assert.equal(listAfter.length, 2)
    assert.equal(listAfter.some(item => item.id === apk.id), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('native Blood installer verifies installed artifact integrity and rejects corruption', () => {
  assert.ok(existsSync(installerBinary), 'run node scripts/compile-blood.mjs installer first')
  const dir = mkdtempSync(join(tmpdir(), 'blood-installer-verify-'))
  try {
    const apkBytes = Buffer.from('PK\u0003\u0004 verify apk bytes')
    const ipaBytes = Buffer.from('PK\u0003\u0004 verify ipa bytes')
    writeFileSync(join(dir, 'verify.apk'), apkBytes)
    writeFileSync(join(dir, 'verify.ipa'), ipaBytes)
    const apk = JSON.parse(runInstaller(['install', 'verify.apk'], dir).stdout)
    const ipa = JSON.parse(runInstaller(['install', 'verify.ipa'], dir).stdout)
    const apkDir = dirname(join(dir, apk.program))
    const manifestPath = join(apkDir, 'manifest.json')

    for (const target of [apkDir, manifestPath]) {
      const result = runInstaller(['verify', '--json', target], dir)
      assert.equal(result.status, 0, result.stderr || result.stdout)
      assert.equal(result.stderr, '')
      const report = JSON.parse(result.stdout)
      assert.equal(report.ok, true)
      assert.equal(report.valid, true)
      assert.equal(report.status, 'ok')
      assert.equal(report.id, apk.id)
      assert.equal(report.expected, sha256(apkBytes))
      assert.equal(report.actual, sha256(apkBytes))
      assert.equal(report.digest, sha256(apkBytes))
      assert.equal(report.sha256, sha256(apkBytes))
      assert.equal(report.size, apkBytes.length)
      assert.equal(report.bytes, apkBytes.length)
      assert.deepEqual(report.errors, [])
    }

    const ipaReport = JSON.parse(runInstaller(['--json', 'verify', dirname(join(dir, ipa.program))], dir).stdout)
    assert.equal(ipaReport.ok, true)
    assert.equal(ipaReport.id, ipa.id)
    assert.equal(ipaReport.actual, sha256(ipaBytes))

    const programPath = join(apkDir, 'program')
    const originalProgram = readFileSync(programPath)
    writeFileSync(programPath, Buffer.from('tampered'))
    const tampered = runInstaller(['verify', apkDir], dir)
    assert.notEqual(tampered.status, 0)
    assert.equal(tampered.stderr, '')
    const tamperedReport = JSON.parse(tampered.stdout)
    assert.equal(tamperedReport.ok, false)
    assert.equal(tamperedReport.valid, false)
    assert.equal(tamperedReport.status, 'invalid')
    assert.equal(tamperedReport.expected, sha256(apkBytes))
    assert.equal(tamperedReport.actual, sha256(Buffer.from('tampered')))
    assert.ok(tamperedReport.errors.includes('size mismatch'))
    assert.ok(tamperedReport.errors.includes('sha256 mismatch'))
    writeFileSync(programPath, originalProgram)

    const originalManifest = readFileSync(manifestPath, 'utf8')
    const unsafe = JSON.parse(originalManifest)
    unsafe.program = '../program'
    unsafe.path = '../program'
    writeFileSync(manifestPath, JSON.stringify(unsafe))
    const unsafeResult = runInstaller(['--json', 'verify', manifestPath], dir)
    assert.notEqual(unsafeResult.status, 0)
    const unsafeReport = JSON.parse(unsafeResult.stdout)
    assert.equal(unsafeReport.ok, false)
    assert.ok(unsafeReport.errors.includes('unsafe program path'))
    assert.ok(unsafeReport.errors.includes('unsafe path'))
    writeFileSync(manifestPath, originalManifest)

    const restored = runInstaller(['verify', apkDir], dir)
    assert.equal(restored.status, 0, restored.stderr || restored.stdout)
    assert.equal(JSON.parse(restored.stdout).ok, true)

    const missing = runInstaller(['--json', 'verify', join(dir, 'missing')], dir)
    assert.notEqual(missing.status, 0)
    const missingReport = JSON.parse(missing.stdout)
    assert.equal(missingReport.ok, false)
    assert.equal(missingReport.valid, false)
    assert.ok(missingReport.errors.includes('cannot read manifest'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('native Blood installer plans installs and reports library status as JSON', () => {
  assert.ok(existsSync(installerBinary), 'run node scripts/compile-blood.mjs installer first')
  const dir = mkdtempSync(join(tmpdir(), 'blood-installer-plan-'))
  try {
    const apkBytes = Buffer.from('PK\u0003\u0004 planned apk bytes')
    const ipaBytes = Buffer.from('PK\u0003\u0004 planned ipa bytes')
    writeFileSync(join(dir, 'planned.apk'), apkBytes)
    writeFileSync(join(dir, 'planned.ipa'), ipaBytes)
    writeFileSync(join(dir, 'notes.txt'), 'not a package')

    const emptyStatus = runInstaller(['--json', 'status'], dir)
    assert.equal(emptyStatus.status, 0, emptyStatus.stderr || emptyStatus.stdout)
    assert.equal(emptyStatus.stderr, '')
    const empty = JSON.parse(emptyStatus.stdout)
    assert.equal(empty.ok, true)
    assert.equal(empty.total, 0)
    assert.equal(empty.packages, 0)
    assert.deepEqual(empty.platforms, { ios: 0, android: 0 })
    assert.deepEqual(empty.issues, [])

    const planResult = runInstaller(['plan', '--json', 'planned.apk'], dir)
    assert.equal(planResult.status, 0, planResult.stderr || planResult.stdout)
    assert.equal(planResult.stderr, '')
    const plan = JSON.parse(planResult.stdout)
    const digest = sha256(apkBytes)
    assert.equal(plan.ok, true)
    assert.equal(plan.valid, true)
    assert.equal(plan.id, 'apk-' + digest.slice(0, 32))
    assert.equal(plan.platform, 'android')
    assert.equal(plan.engine, 'APK')
    assert.equal(plan.kind, 'apk')
    assert.equal(plan.format, 'apk')
    assert.equal(plan.filename, 'planned.apk')
    assert.equal(plan.title, 'planned')
    assert.equal(plan.digest, digest)
    assert.equal(plan.sha256, digest)
    assert.equal(plan.revision, digest)
    assert.equal(plan.size, apkBytes.length)
    assert.equal(plan.bytes, apkBytes.length)
    assert.equal(plan.source, 'planned.apk')
    assert.equal(plan.action, 'install')
    assert.equal(plan.existing, false)
    assert.equal(plan.exists, false)
    assert.equal(plan.installed, false)
    assert.equal(plan.root, '.work/android-apps')
    assert.equal(plan.dir, join('.work/android-apps', plan.id))
    assert.equal(plan.program, join('.work/android-apps', plan.id, 'program'))
    assert.equal(plan.path, plan.program)
    assert.equal(existsSync(join(dir, '.work')), false, 'plan must not write files')

    const ipaPlan = JSON.parse(runInstaller(['plan', '--json', 'planned.ipa'], dir).stdout)
    assert.equal(ipaPlan.platform, 'ios')
    assert.equal(ipaPlan.kind, 'ipa')
    assert.equal(ipaPlan.id, 'ios-' + sha256(ipaBytes).slice(0, 32))

    const badPlan = runInstaller(['plan', '--json', 'notes.txt'], dir)
    assert.notEqual(badPlan.status, 0)
    assert.equal(badPlan.stderr, '')
    const bad = JSON.parse(badPlan.stdout)
    assert.equal(bad.ok, false)
    assert.equal(bad.valid, false)
    assert.match(bad.error, /Select an Android/)
    assert.ok(bad.errors.length > 0)

    const missingPlan = runInstaller(['plan', '--json', 'missing.apk'], dir)
    assert.notEqual(missingPlan.status, 0)
    const missing = JSON.parse(missingPlan.stdout)
    assert.equal(missing.ok, false)
    assert.equal(missing.valid, false)
    assert.match(missing.error, /regular package file/)

    const installedApk = JSON.parse(runInstaller(['install', 'planned.apk'], dir).stdout)
    const installedIpa = JSON.parse(runInstaller(['install', 'planned.ipa'], dir).stdout)
    const existingPlan = JSON.parse(runInstaller(['plan', '--json', 'planned.apk'], dir).stdout)
    assert.equal(existingPlan.action, 'keep')
    assert.equal(existingPlan.existing, true)
    assert.equal(existingPlan.exists, true)
    assert.equal(existingPlan.installed, true)
    assert.equal(existingPlan.overwrite, false)
    assert.equal(existingPlan.id, installedApk.id)

    const statusResult = runInstaller(['--json', 'status'], dir)
    assert.equal(statusResult.status, 0, statusResult.stderr || statusResult.stdout)
    assert.equal(statusResult.stderr, '')
    const status = JSON.parse(statusResult.stdout)
    assert.equal(status.ok, true)
    assert.equal(status.total, 2)
    assert.equal(status.packages, 2)
    assert.equal(status.ios, 1)
    assert.equal(status.android, 1)
    assert.deepEqual(status.platforms, { ios: 1, android: 1 })
    assert.deepEqual(status.catalogs, { ios: true, android: true })
    assert.equal(status.stale, 0)
    assert.deepEqual(status.issues, [])

    const packageStatus = runInstaller(['status', '--json', installedApk.id], dir)
    assert.equal(packageStatus.status, 0, packageStatus.stderr || packageStatus.stdout)
    assert.equal(packageStatus.stderr, '')
    const detail = JSON.parse(packageStatus.stdout)
    assert.equal(detail.ok, true)
    assert.equal(detail.found, true)
    assert.equal(detail.id, installedApk.id)
    assert.deepEqual(detail.manifest, installedApk)
    assert.equal(detail.programSize, apkBytes.length)

    const missingStatus = runInstaller(['status', '--json', 'apk-does-not-exist'], dir)
    assert.notEqual(missingStatus.status, 0)
    const missingDetail = JSON.parse(missingStatus.stdout)
    assert.equal(missingDetail.ok, false)
    assert.equal(missingDetail.found, false)
    assert.equal(missingDetail.id, 'apk-does-not-exist')

    const statusIpa = JSON.parse(runInstaller(['status', '--json', installedIpa.id], dir).stdout)
    assert.equal(statusIpa.manifest.id, installedIpa.id)
    assert.equal(statusIpa.root, '.work/ios-apps')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('native Blood installer cleans stale cache and temp artifacts with dry-run reporting', () => {
  assert.ok(existsSync(installerBinary), 'run node scripts/compile-blood.mjs installer first')
  const dir = mkdtempSync(join(tmpdir(), 'blood-installer-clean-'))
  try {
    const apkBytes = Buffer.from('PK\u0003\u0004 clean apk bytes')
    writeFileSync(join(dir, 'clean.apk'), apkBytes)
    const installed = JSON.parse(runInstaller(['install', 'clean.apk'], dir).stdout)
    const androidRoot = join(dir, '.work/android-apps')
    const iosRoot = join(dir, '.work/ios-apps')
    const staleImport = join(androidRoot, '.import-stale')
    const staleCache = join(iosRoot, '.cache-old')
    const staleTmp = join(iosRoot, 'orphan.tmp')
    mkdirSync(staleImport, { recursive: true })
    mkdirSync(staleCache, { recursive: true })
    writeFileSync(join(staleImport, 'program.tmp'), 'partial')
    writeFileSync(staleTmp, 'old temp')
    writeFileSync(join(iosRoot, 'keep.txt'), 'unrelated')

    const dryResult = runInstaller(['clean', '--dry-run', '--json'], dir)
    assert.equal(dryResult.status, 0, dryResult.stderr || dryResult.stdout)
    assert.equal(dryResult.stderr, '')
    const dry = JSON.parse(dryResult.stdout)
    assert.equal(dry.ok, true)
    assert.equal(dry.dryRun, true)
    assert.equal(dry.dry_run, true)
    assert.equal(dry.count, 3)
    assert.equal(dry.removedCount, 0)
    assert.equal(dry.removed.length, 0)
    assert.equal(dry.wouldRemove.length, 3)
    assert.deepEqual(dry.candidates, dry.wouldRemove)
    assert.equal(dry.items.length, 3)
    assert.ok(dry.items.every(item => item.action === 'would_remove'))
    assert.ok(dry.items.some(item => item.kind === 'cache'))
    assert.ok(dry.items.some(item => item.kind === 'temp'))
    assert.ok(dry.candidates.includes(join('.work/android-apps', '.import-stale')))
    assert.ok(dry.candidates.includes(join('.work/ios-apps', '.cache-old')))
    assert.ok(dry.candidates.includes(join('.work/ios-apps', 'orphan.tmp')))
    assert.equal(existsSync(staleImport), true)
    assert.equal(existsSync(staleCache), true)
    assert.equal(existsSync(staleTmp), true)

    const cleanResult = runInstaller(['--json', 'clean'], dir)
    assert.equal(cleanResult.status, 0, cleanResult.stderr || cleanResult.stdout)
    assert.equal(cleanResult.stderr, '')
    const cleaned = JSON.parse(cleanResult.stdout)
    assert.equal(cleaned.ok, true)
    assert.equal(cleaned.dryRun, false)
    assert.equal(cleaned.count, 3)
    assert.equal(cleaned.removedCount, 3)
    assert.equal(cleaned.removed.length, 3)
    assert.equal(cleaned.wouldRemove.length, 0)
    assert.equal(cleaned.items.length, 3)
    assert.ok(cleaned.items.every(item => item.action === 'removed'))
    assert.equal(existsSync(staleImport), false)
    assert.equal(existsSync(staleCache), false)
    assert.equal(existsSync(staleTmp), false)
    assert.equal(existsSync(join(iosRoot, 'keep.txt')), true)
    assert.equal(existsSync(join(dir, installed.program)), true)
    assert.equal(existsSync(join(dirname(join(dir, installed.program)), 'manifest.json')), true)
    assert.deepEqual(JSON.parse(readFileSync(join(androidRoot, 'catalog.json'), 'utf8')).map(item => item.id), [installed.id])

    const againResult = runInstaller(['clean', '--json'], dir)
    assert.equal(againResult.status, 0, againResult.stderr || againResult.stdout)
    const again = JSON.parse(againResult.stdout)
    assert.equal(again.count, 0)
    assert.equal(again.removedCount, 0)
    assert.deepEqual(again.removed, [])
    assert.deepEqual(again.candidates, [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('runtime-helpers is a zero-import, zero-unsafe Blood Wasm package', () => {
  assert.ok(existsSync(helpersModule), 'run node scripts/compile-blood.mjs runtime-helpers first')
  const source = readFileSync(helpersSource, 'utf8')
  const packageSource = ['url.blood', 'png.blood', 'cookies.blood', 'auth.blood', 'diff.blood', 'lib.blood']
    .map(name => readFileSync(resolve(root, 'blood/runtime-helpers/src', name), 'utf8'))
    .join('\n')
  const abi = JSON.parse(readFileSync(helpersAbi, 'utf8'))
  assert.equal(abi.imports.length, 0)
  assert.ok(!/std\.Unsafe|\bextern\b/.test(packageSource), 'helpers must stay zero-unsafe with no externs')
  assert.ok(!/let mut\b/.test(packageSource), 'Blood has no let mut')
  assert.ok(source.includes('namespace runtime_helpers'))
  const generated = readFileSync(helpersModule, 'utf8')
  assert.match(generated, /"imports":\[\]/)
  assert.equal(helpers.blood, true)
})

test('runtime-helpers PNG codec, scaling, thumbnails and blending match runtime/bitmap.mjs', () => {
  const pngRgba = decoded => {
    const { width, height, channels, data } = decoded
    const out = new Uint8Array(width * height * 4)
    if (channels === 4) {
      out.set(data)
      return out
    }
    for (let i = 0, p = 0, q = 0; i < width * height; i++, p += channels, q += 4) {
      if (channels === 3) {
        out[q] = data[p]
        out[q + 1] = data[p + 1]
        out[q + 2] = data[p + 2]
        out[q + 3] = 255
      } else if (channels === 2) {
        out[q] = out[q + 1] = out[q + 2] = data[p]
        out[q + 3] = data[p + 1]
      } else {
        out[q] = out[q + 1] = out[q + 2] = data[p]
        out[q + 3] = 255
      }
    }
    return out
  }
  let seed = 12345
  const nextByte = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed >>> 24
  }
  for (const channels of [1, 2, 3, 4]) {
    for (const [width, height] of [[1, 1], [2, 2], [7, 5], [33, 17]]) {
      const data = new Uint8Array(width * height * channels)
      for (let i = 0; i < data.length; i++) data[i] = nextByte()
      const png = encodePNG({ width, height, channels, depth: 8, data })
      assert.equal(helpers.png_valid(png), true)
      assert.equal(helpers.png_width(png), width)
      assert.equal(helpers.png_height(png), height)
      const info = helperJson(helpers.png_info, png)
      assert.equal(info.valid, true)
      assert.equal(info.width, width)
      assert.equal(info.height, height)
      assert.equal(info.bitDepth, 8)
      assert.equal(info.colorType, channels === 1 ? 0 : channels === 2 ? 4 : channels === 3 ? 2 : 6)
      const decoded = pngRgba(decodePNG(png))
      assert.deepEqual(Buffer.from(helperBytes(helpers.png_decode, png)), Buffer.from(decoded))
      assert.deepEqual(Buffer.from(helperBytes(helpers.png_to_rgba, png)), Buffer.from(decoded))
      const encoded = helperBytes(helpers.png_encode, width, height, decoded)
      const roundtrip = decodePNG(encoded)
      assert.equal(roundtrip.width, width)
      assert.equal(roundtrip.height, height)
      assert.deepEqual(Buffer.from(roundtrip.data), Buffer.from(decoded))
      assert.deepEqual(Buffer.from(helperBytes(helpers.png_from_rgba, width, height, decoded)), Buffer.from(encoded))
    }
  }
  assert.equal(helpers.png_valid(Uint8Array.from([1, 2, 3])), false)
  assert.equal(helpers.png_decode(Uint8Array.from([1, 2, 3])).toString(), '0')

  assert.equal(helpers.png_crc32(Buffer.from('123456789')), 0xcbf43926)
  assert.equal(helpers.png_adler32(Buffer.from('Wikipedia')), 0x11e60398)
  assert.equal(helperText(helpers.base64_encode, Buffer.from('hello world')), Buffer.from('hello world').toString('base64'))

  // Palette-indexed PNG with transparency exercises PLTE/tRNS decoding.
  const crcTable = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    crcTable[n] = c >>> 0
  }
  const crc32 = bytes => {
    let c = 0xffffffff
    for (const b of bytes) c = crcTable[(c ^ b) & 255] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (tag, body) => {
    const out = Buffer.alloc(12 + body.length)
    out.writeUInt32BE(body.length, 0)
    out.write(tag, 4, 'ascii')
    Buffer.from(body).copy(out, 8)
    out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)), 8 + body.length)
    return out
  }
  const paletteHeader = Buffer.alloc(13)
  paletteHeader.writeUInt32BE(2, 0)
  paletteHeader.writeUInt32BE(1, 4)
  paletteHeader[8] = 8
  paletteHeader[9] = 3
  const palette = Buffer.from([10, 20, 30, 200, 100, 50])
  const transparency = Buffer.from([255, 128])
  const rows = Buffer.from([0, 0, 1])
  const palettePng = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', paletteHeader),
    chunk('PLTE', palette),
    chunk('tRNS', transparency),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ])
  assert.deepEqual(Buffer.from(helperBytes(helpers.png_decode, palettePng)), Buffer.from([
    10, 20, 30, 255,
    200, 100, 50, 128,
  ]))

  // Nearest-neighbour scaling matches runtime/bitmap.mjs scaledThumbnail.
  const scaledThumbnail = (rgba, width, height, limit = 96) => {
    const scale = Math.min(1, limit / Math.max(width, height))
    const tw = Math.max(1, Math.round(width * scale))
    const th = Math.max(1, Math.round(height * scale))
    const out = new Uint8Array(tw * th * 4)
    for (let y = 0; y < th; y++) {
      const sy = Math.min(height - 1, Math.floor((y * height) / th))
      for (let x = 0; x < tw; x++) {
        const sx = Math.min(width - 1, Math.floor((x * width) / tw))
        const src = (sy * width + sx) * 4
        const dst = (y * tw + x) * 4
        out[dst] = rgba[src]
        out[dst + 1] = rgba[src + 1]
        out[dst + 2] = rgba[src + 2]
        out[dst + 3] = rgba[src + 3]
      }
    }
    return { width: tw, height: th, data: out }
  }
  for (const [width, height, limit] of [[200, 100, 96], [37, 91, 20], [1, 1, 96], [10, 10, 96], [10, 5, 3]]) {
    const rgba = new Uint8Array(width * height * 4)
    for (let i = 0; i < rgba.length; i++) rgba[i] = nextByte()
    const png = encodePNG({ width, height, channels: 4, depth: 8, data: rgba })
    const expected = scaledThumbnail(rgba, width, height, limit)
    const packed = helpers.png_scaled_size(png, limit)
    assert.equal(Math.floor(packed / 2 ** 32), expected.width)
    assert.equal(packed >>> 0, expected.height)
    assert.deepEqual(Buffer.from(helperBytes(helpers.rgba_scale, rgba, width, height, expected.width, expected.height)), Buffer.from(expected.data))
    const thumb = decodePNG(helperBytes(helpers.png_thumbnail, png, limit))
    assert.equal(thumb.width, expected.width)
    assert.equal(thumb.height, expected.height)
    assert.deepEqual(Buffer.from(thumb.data), Buffer.from(expected.data))
    const dataUrl = helperText(helpers.png_thumbnail_data_url, png, limit)
    assert.ok(dataUrl.startsWith('data:image/png;base64,'))
    const viaUrl = decodePNG(Buffer.from(dataUrl.slice('data:image/png;base64,'.length), 'base64'))
    assert.deepEqual(Buffer.from(viaUrl.data), Buffer.from(expected.data))
  }

  const dst = Uint8Array.from([10, 20, 30, 255, 100, 100, 100, 0])
  const src = Uint8Array.from([200, 100, 50, 128, 5, 5, 5, 255])
  const blended = Buffer.from(helperBytes(helpers.rgba_blend_over, dst, src, 2, 1, 255))
  assert.deepEqual([...blended], [105, 60, 40, 255, 5, 5, 5, 255])
  const half = Buffer.from(helperBytes(helpers.rgba_blend_over, dst, src, 2, 1, 128))
  assert.deepEqual([...half], [58, 40, 35, 255, 5, 5, 5, 128])
  const single = Buffer.from(helperBytes(helpers.rgba_blend_pixel, dst, 1, 5, 5, 5, 255))
  assert.deepEqual([...single], [10, 20, 30, 255, 5, 5, 5, 255])
})

test('runtime-helpers PNG pixel diff matches agent/compare.mjs', () => {
  let seed = 777
  const nextByte = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed >>> 24
  }
  const randomRgba = (width, height) => {
    const out = new Uint8Array(width * height * 4)
    for (let i = 0; i < out.length; i++) out[i] = nextByte()
    return out
  }
  const makePng = (width, height, rgba) => encodePNG({ width, height, channels: 4, depth: 8, data: rgba })
  const base = randomRgba(5, 4)
  const partial = base.slice()
  partial[3 * 4 + 0] = 255
  partial[3 * 4 + 1] = 0
  partial[17 * 4 + 2] ^= 0xaa
  const cases = [
    ['identical', 5, 4, base.slice(), 5, 4, base.slice()],
    ['partial', 5, 4, partial, 5, 4, base.slice()],
    ['dimensions', 3, 2, randomRgba(3, 2), 5, 4, base.slice()],
  ]
  for (const [name, aw, ah, a, bw, bh, b] of cases) {
    const actual = makePng(aw, ah, a)
    const baseline = makePng(bw, bh, b)
    const expected = comparePng(actual, baseline, { diff: true })
    const { diffPng, ...metrics } = expected
    assert.deepEqual(helperJson(helpers.png_diff, actual, baseline), metrics, name)
    const viaRgba = helperJson(helpers.rgba_diff, a, aw, ah, b, bw, bh)
    assert.deepEqual(viaRgba, metrics, `${name} raw rgba`)
    const gotDiff = decodePNG(helperBytes(helpers.png_diff_image, actual, baseline))
    const expectedDiff = decodePNG(diffPng)
    assert.equal(gotDiff.width, expectedDiff.width, `${name} diff width`)
    assert.equal(gotDiff.height, expectedDiff.height, `${name} diff height`)
    assert.deepEqual(Buffer.from(gotDiff.data), Buffer.from(expectedDiff.data), `${name} diff pixels`)
    const gotRgbaDiff = decodePNG(helperBytes(helpers.rgba_diff_image, a, aw, ah, b, bw, bh))
    assert.deepEqual(Buffer.from(gotRgbaDiff.data), Buffer.from(expectedDiff.data), `${name} rgba diff image`)
  }
})

test('runtime-helpers cookies match tough-cookie and GuestCookies behavior', async () => {
  const parseLines = [
    'a=b; Path=/',
    'a=b; Domain=.Example.Test; Path=/app',
    'a=b; Expires=Wed, 31 Dec 2036 23:59:59 GMT; Secure',
    'a=b; Max-Age=0',
    'a=; Secure; Path=/; Max-Age=0',
    'alpha=one,two; Expires=Wed, 31 Dec 2036 23:59:59 GMT',
    'x=; SameSite=Lax; HttpOnly',
    'invalid',
    '=value',
    'a=b; bad; Domain=',
  ]
  for (const line of parseLines) {
    const expected = Cookie.parse(line)
    const parsed = helperJson(helpers.cookie_parse, line)
    if (!expected) {
      assert.equal(parsed, null, line)
      continue
    }
    assert.equal(parsed.key, expected.key, line)
    assert.equal(parsed.value, expected.value, line)
    assert.equal(parsed.domain ?? null, expected.domain ?? null, line)
    assert.equal(parsed.path ?? null, expected.path ?? null, line)
    assert.equal(parsed.secure, expected.secure, line)
    assert.equal(parsed.httpOnly, expected.httpOnly, line)
    assert.equal(parsed.sameSite ?? null, expected.sameSite ?? null, line)
    assert.equal(parsed.maxAge ?? null, expected.maxAge ?? null, line)
    const expectedExpires = expected.expires instanceof Date ? expected.expires.toISOString() : null
    assert.equal(parsed.expires ?? null, expectedExpires, line)
    assert.equal(helperText(helpers.cookie_cookie_string, line), expected.cookieString(), line)
  }

  for (const date of [
    'Wed, 31 Dec 2036 23:59:59 GMT',
    'Tue, 18 Oct 2011 07:05:03 GMT',
    'Thu, 01 Jan 1970 00:00:00 GMT',
    'Sun, 06 Nov 1994 08:49:37 GMT',
    'Mon, 01 Jan 2024 00:00:00 GMT',
    'not a date',
  ]) {
    const parsed = toughParseDate(date)
    const expected = parsed ? parsed.getTime() : -1
    assert.equal(helpers.cookie_date_ms(date), expected, date)
    if (expected >= 0) {
      assert.equal(helperText(helpers.cookie_format_date, expected), new Date(expected).toUTCString(), date)
    }
  }

  for (const [host, domain] of [
    ['example.test', 'example.test'],
    ['a.example.test', 'example.test'],
    ['badexample.test', 'example.test'],
    ['example.test', '.example.test'],
    ['127.0.0.1', '0.0.1'],
    ['example.test', 'com'],
  ]) {
    assert.equal(helpers.cookie_domain_match(host, domain), !!domainMatch(host, domain), `${host} ${domain}`)
  }
  for (const [reqPath, cookiePath] of [
    ['/', '/'], ['/app', '/'], ['/app', '/app'], ['/app/x', '/app'], ['/application', '/app'], ['/app/', '/app/'], ['/x', '/app'],
  ]) {
    assert.equal(helpers.cookie_path_match(reqPath, cookiePath), pathMatch(reqPath, cookiePath))
  }
  for (const path of ['', '/', '/app', '/app/current', '/app/current/']) {
    assert.equal(helperText(helpers.cookie_default_path, path), defaultPath(path))
  }
  assert.equal(helpers.cookie_secure_url('https://example.test/'), true)
  assert.equal(helpers.cookie_secure_url('http://example.test/'), false)

  const scenarios = [
    {
      setUrl: 'https://example.test/app/current',
      lines: ['a=public; Secure; HttpOnly; Path=/; Expires=Wed, 31 Dec 2036 23:59:59 GMT', 'b=internal; Path=/app'],
      requests: ['https://example.test/app/current', 'http://example.test/app/', 'https://other.example.test/app/'],
    },
    {
      setUrl: 'https://example.test/app/page',
      lines: ['a=1', 'b=2; Path=/app'],
      requests: ['https://example.test/app/page', 'https://example.test/', 'https://example.test/app/other'],
    },
    {
      setUrl: 'https://example.test/foo/bar',
      lines: ['a=; Secure; Path=/; Max-Age=0', 'b=x; Max-Age=60', 'c=y; Domain=example.test; Path=/foo'],
      requests: ['https://example.test/foo/bar', 'https://sub.example.test/foo/z'],
    },
    {
      setUrl: 'https://example.test/a',
      lines: ['a=1; Domain=example.test', 'a=2; Path=/'],
      requests: ['https://example.test/a', 'http://example.test/a'],
    },
    {
      setUrl: 'https://example.test/a',
      lines: ['x=1; Path=/a', 'y=2; Path=/a', 'z=3; Path=/'],
      requests: ['https://example.test/a'],
    },
  ]
  for (const scenario of scenarios) {
    const now = Date.now()
    const jar = new GuestCookies()
    jar.set(scenario.setUrl, scenario.lines)
    for (const request of scenario.requests) {
      const expected = jar.header(request)
      const got = helperText(helpers.cookie_header, scenario.lines.join('\n'), scenario.setUrl, request, now)
      assert.equal(got, expected, `${scenario.setUrl} -> ${request}`)
    }
    const expectedAll = jar.all().map(cookie => cookie.cookieString())
    const gotAll = helperJson(helpers.cookie_all, scenario.lines.join('\n'), scenario.setUrl, now)
      .map(cookie => cookie.cookieString)
    assert.deepEqual(gotAll, expectedAll, `${scenario.setUrl} all`)
    assert.equal(
      helperText(helpers.cookie_header_single, scenario.lines.join('\n'), scenario.setUrl, now),
      jar.header(scenario.setUrl),
      `${scenario.setUrl} single`,
    )
    const stored = helperJson(helpers.cookie_store, scenario.lines[0], scenario.setUrl, now)
    if (stored) {
      const firstCookie = Cookie.parse(scenario.lines[0])
      assert.equal(stored.key, firstCookie.key)
      assert.equal(typeof stored.toString, 'string')
      assert.ok(stored.toString.startsWith(firstCookie.cookieString()))
    }
  }

  // Combined Set-Cookie header splitting follows responseCookies' comma rules.
  const url = 'https://example.test/app/current'
  const combined = 'alpha=one,two; Expires=Wed, 31 Dec 2036 23:59:59 GMT,\u2003next+part=two=more; Path=/app, huge=' + 'x'.repeat(70000) + ',\tlast=three'
  const split = helperText(helpers.cookie_split_combined, combined).split('\n')
  assert.deepEqual(split, [
    'alpha=one,two; Expires=Wed, 31 Dec 2036 23:59:59 GMT',
    'next+part=two=more; Path=/app',
    'last=three',
  ])
  const parsedCombined = responseCookies({ 'Set-Cookie': combined }, url)
  assert.deepEqual(parsedCombined.map(cookie => cookie.cookieString()), split.map(line => Cookie.parse(line).cookieString()))
  const first = responseCookies({ 'Set-Cookie': [
    'a=public; Secure; HttpOnly; Path=/; Expires=Wed, 31 Dec 2036 23:59:59 GMT',
    'b=internal; Path=/app',
  ].join(', ') }, url)
  assert.deepEqual(first.map(cookie => cookie.key), ['a', 'b'])
})

function callbackArgs(scheme, host = '', path = '') {
  return { scheme, host, path }
}

function runtimeExpectation(url, callback) {
  const object = { scheme: callback.scheme }
  if (callback.host) object.host = callback.host
  if (callback.path) object.path = callback.path
  return authExpectation(url, object)
}

test('runtime-helpers auth return handling matches runtime/auth-return.mjs', () => {
  const start = new URL('https://login.example/authorize')
  start.search = new URLSearchParams({
    response_type: 'code',
    redirect_uri: 'sample://app/callback',
    state: 'attempt-1',
    code_challenge: 'fixture',
  })
  const startHref = start.href
  const target = authExpectation(start, { scheme: 'sample' })
  const response = 'sample://app/callback?code=fixture%2Bok&state=attempt-1'
  const highlight = ':~:text=Not-,redirecting,-%3F%20Click%20here'

  assert.deepEqual(
    helperJson(helpers.auth_expectation, startHref, 'sample', '', ''),
    target,
  )
  assert.deepEqual(
    helperJson(helpers.auth_expectation, startHref, 'sample', 'app', '/callback'),
    runtimeExpectation(startHref, { scheme: 'sample', host: 'app', path: '/callback' }),
  )
  assert.equal(helperText(helpers.auth_return_address, startHref, 'sample', '', ''), returnAddress(target))

  for (const value of [
    '  ' + response + '#' + highlight + '  ',
    '<' + response + '>',
    encodeURIComponent(response + '#' + highlight),
    response,
  ]) {
    assert.deepEqual(
      helperJson(helpers.auth_read_auth_return, startHref, 'sample', '', '', value),
      readAuthReturn(target, value),
      value,
    )
  }
  const fragment = 'sample://app/callback#code=fixture%20ok&state=attempt-1'
  assert.deepEqual(
    helperJson(helpers.auth_read_auth_return, startHref, 'sample', '', '', fragment + highlight),
    readAuthReturn(target, fragment + highlight),
  )
  const literal = 'sample://app/callback?code=a:~:text=b&state=attempt-1'
  assert.equal(helperText(helpers.auth_clean_return_link, literal), cleanReturnLink(literal))

  const page = new URL(start)
  page.pathname = '/auth/continue'
  assert.equal(
    helperText(helpers.auth_clean_return_link, page.href + '#' + highlight),
    cleanReturnLink(page.href + '#' + highlight),
  )
  assert.deepEqual(
    helperJson(helpers.auth_read_auth_return, startHref, 'sample', '', '', page.href + '#' + highlight),
    readAuthReturn(target, page.href + '#' + highlight),
  )
  assert.deepEqual(
    helperJson(helpers.auth_read_auth_return, startHref, 'sample', '', '', page.href),
    readAuthReturn(target, page.href),
  )
  assert.deepEqual(
    helperJson(helpers.auth_read_auth_return, startHref, 'sample', '', '', 'sample://app/callback?state=attempt-1'),
    readAuthReturn(target, 'sample://app/callback?state=attempt-1'),
  )
  page.searchParams.set('redirect_uri', response)
  assert.deepEqual(
    helperJson(helpers.auth_read_auth_return, startHref, 'sample', '', '', page.href),
    readAuthReturn(target, page.href),
  )
  page.host = 'elsewhere.example'
  assert.deepEqual(
    helperJson(helpers.auth_read_auth_return, startHref, 'sample', '', '', page.href),
    readAuthReturn(target, page.href),
  )

  for (const suffix of [
    '?code=fixture&state=attempt-2',
    '?code=fixture',
    '?state=attempt-1&error=',
    '?state=attempt-1&code=',
    '?state=attempt-1&code=fixture&code=fixture',
    '?state=attempt-1&code=fixture#error=denied',
    '?state=attempt-1&code=fixture#state=attempt-1',
  ]) {
    const value = 'sample://app/callback' + suffix
    assert.equal(helpers.auth_matches_callback(startHref, 'sample', '', '', value), matchesAuthCallback(target, value), suffix)
    assert.equal(matchesAuthCallback(target, value), false)
    assert.deepEqual(
      helperJson(helpers.auth_read_auth_return, startHref, 'sample', '', '', value),
      readAuthReturn(target, value),
      suffix,
    )
  }
  assert.deepEqual(
    helperJson(helpers.auth_read_auth_return, startHref, 'sample', '', '', response.replace('sample:', 'other:')),
    readAuthReturn(target, response.replace('sample:', 'other:')),
  )
  assert.deepEqual(
    helperJson(helpers.auth_read_auth_return, startHref, 'sample', '', '', response.replace('sample://', 'sample://user@')),
    readAuthReturn(target, response.replace('sample://', 'sample://user@')),
  )
  assert.deepEqual(
    helperJson(helpers.auth_read_auth_return, startHref, 'sample', '', '', 'invalid%3a%zz'),
    readAuthReturn(target, 'invalid%3a%zz'),
  )
  const denied = 'sample://app/callback?state=attempt-1&error=access_denied'
  assert.deepEqual(
    helperJson(helpers.auth_read_auth_return, startHref, 'sample', '', '', denied),
    readAuthReturn(target, denied),
  )

  // Provider continuation reformats redirects using only actual response parameters.
  const page2 = new URL(start)
  page2.pathname = '/auth/continue'
  page2.searchParams.set('client_id', 'sample-mobile')
  page2.searchParams.set('code_challenge_method', 'S256')
  page2.searchParams.set('scope', 'a b')
  const expected2 = authExpectation(page2, { scheme: 'sample' })
  const expected2Href = page2.href
  assert.deepEqual(
    helperJson(helpers.auth_format_return_link, expected2Href, 'sample', '', '', page2.href + '#' + highlight),
    formatReturnLink(expected2, page2.href + '#' + highlight),
  )
  assert.deepEqual(
    helperJson(helpers.auth_read_auth_return, expected2Href, 'sample', '', '', page2.href),
    readAuthReturn(expected2, page2.href),
  )
  page2.searchParams.set('code', 'local+fixture&next=?')
  const read = helperJson(helpers.auth_read_auth_return, expected2Href, 'sample', '', '', page2.href)
  assert.deepEqual(read, readAuthReturn(expected2, page2.href))
  const parsedResult = new URL(read.url)
  assert.equal(parsedResult.searchParams.get('code'), 'local+fixture&next=?')
  assert.equal(parsedResult.searchParams.get('state'), 'attempt-1')
  assert.deepEqual([...parsedResult.searchParams.keys()], ['code', 'state'])
  assert.deepEqual(
    helperJson(helpers.auth_read_auth_return, expected2Href, 'sample', '', '', page2.href + '&code=other'),
    readAuthReturn(expected2, page2.href + '&code=other'),
  )
  page2.host = 'elsewhere.example'
  assert.deepEqual(
    helperJson(helpers.auth_read_auth_return, expected2Href, 'sample', '', '', page2.href),
    readAuthReturn(expected2, page2.href),
  )
  page2.host = 'login.example'
  page2.searchParams.set('code_challenge', 'elsewhere')
  assert.deepEqual(
    helperJson(helpers.auth_read_auth_return, expected2Href, 'sample', '', '', page2.href),
    readAuthReturn(expected2, page2.href),
  )
  page2.searchParams.delete('code_challenge')
  page2.searchParams.set('client_id', 'wrong-client')
  assert.deepEqual(
    helperJson(helpers.auth_read_auth_return, expected2Href, 'sample', '', '', page2.href),
    readAuthReturn(expected2, page2.href),
  )
  page2.searchParams.set('client_id', 'sample-mobile')
  page2.searchParams.delete('state')
  assert.deepEqual(
    helperJson(helpers.auth_read_auth_return, expected2Href, 'sample', '', '', page2.href),
    readAuthReturn(expected2, page2.href),
  )

  // Callback URL parsing, state/code extraction and scheme/host matching.
  const parsedUrl = helperJson(helpers.auth_parse_url, response)
  const nodeUrl = new URL(response)
  assert.equal(parsedUrl.valid, true)
  assert.equal(parsedUrl.protocol, nodeUrl.protocol)
  assert.equal(parsedUrl.host, nodeUrl.host)
  assert.equal(parsedUrl.pathname, nodeUrl.pathname)
  assert.equal(parsedUrl.origin, nodeUrl.origin)
  assert.equal(helperText(helpers.auth_state, response), 'attempt-1')
  assert.equal(helperText(helpers.auth_code, response), 'fixture+ok')
  assert.equal(helperText(helpers.auth_param, response, 'code'), 'fixture+ok')
  assert.equal(helpers.auth_param_count(response, 'code'), 1)
  assert.equal(helpers.auth_scheme_matches(response, 'sample'), true)
  assert.equal(helpers.auth_scheme_matches(response, 'other'), false)
  assert.equal(helpers.auth_host_matches(response, 'app'), true)
  assert.equal(helpers.auth_host_matches(response, 'other'), false)
  assert.equal(helperText(helpers.auth_error, denied), 'access_denied')

  for (const [destination, auth, scheme, expected] of [
    ['https://example.test/file', false, '', true],
    ['https://example.test/file', true, 'sample', true],
    ['https://example.test/file', true, '', false],
    ['https://user:pass@example.test/file', false, '', false],
    ['sample://app/callback', false, 'sample', false],
  ]) {
    assert.equal(helpers.auth_can_open(destination, auth, scheme), expected, `${destination} ${auth} ${scheme}`)
  }
})
