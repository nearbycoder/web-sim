// Wave 5 native Blood release-notices parity and error-handling tests.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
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
import { fileURLToPath } from 'node:url'
import { packageNotices } from '../scripts/release/notices.mjs'
import { verifyProvider } from '../scripts/release/notices-unicorn.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const binary = resolve(root, 'dist/blood/release-notices')
const sourceDir = resolve(root, 'blood/release-notices')
const cacheDir = resolve(root, '.work/oss-notices/cache')

function runCli(args, options = {}) {
  return spawnSync(binary, args, {
    cwd: options.cwd ?? root,
    encoding: 'utf8',
    timeout: options.timeout ?? 30000,
    maxBuffer: 64 * 1024 * 1024,
    env: options.env ?? process.env,
  })
}

function tempDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeFile(path, content) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}

function makeFixture(t, entries, options = {}) {
  const dir = tempDir(t, 'blood-release-notices-')
  const packages = { '': { name: 'fixture', version: '1.0.0' } }
  for (const entry of entries) {
    packages[entry.path] = {
      version: entry.version ?? '1.0.0',
      license: entry.license ?? 'MIT',
      ...(entry.dev ? { dev: true } : {}),
    }
    if (entry.write === false) continue
    const pkgDir = join(dir, entry.path)
    mkdirSync(pkgDir, { recursive: true })
    writeFile(join(pkgDir, 'package.json'), JSON.stringify({
      name: entry.name,
      version: entry.version ?? '1.0.0',
      license: entry.license ?? 'MIT',
    }))
    for (const [file, content] of Object.entries(entry.files ?? {})) {
      writeFile(join(pkgDir, file), content)
    }
  }
  writeFile(join(dir, 'package-lock.json'), options.lockText ?? JSON.stringify({
    name: 'fixture',
    lockfileVersion: 3,
    packages,
  }, null, 2))
  return dir
}

test('native Blood release-notices is a zero-unsafe CLI binary with source tests', () => {
  assert.ok(existsSync(binary), 'run node scripts/compile-blood.mjs release-notices first')
  assert.ok(statSync(binary).isFile() && statSync(binary).size > 0)
  const manifest = readFileSync(join(sourceDir, 'package.blood'), 'utf8')
  const main = readFileSync(join(sourceDir, 'src/main.blood'), 'utf8')
  const tests = readFileSync(join(sourceDir, 'src/lib_tests.blood'), 'utf8')
  assert.match(manifest, /name:\s*"release_notices\.main"/)
  assert.doesNotMatch(main, /std\.Unsafe|\bextern\b/)
  assert.doesNotMatch(tests, /std\.Unsafe|\bextern\b/)
  assert.ok((tests.match(/^test "/gm) ?? []).length >= 6)

  const version = runCli(['--version'])
  assert.equal(version.status, 0, version.stderr)
  assert.match(version.stdout, /^release-notices 1\.0\.0 \(blood native\)/)
  const help = runCli(['--help'])
  assert.equal(help.status, 0, help.stderr)
  assert.equal(help.stderr, '')
  assert.match(help.stdout, /Usage: release-notices \[options\]/)
  assert.match(help.stdout, /--check/)
  assert.match(help.stdout, /--json/)
  assert.match(help.stdout, /--out PATH/)
  assert.match(help.stdout, /--spdx/)
})

test('native release-notices matches packageNotices and provider validation on the repository', async t => {
  assert.ok(existsSync(binary), 'run node scripts/compile-blood.mjs release-notices first')
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))
  const { packages } = lock
  verifyProvider(root, packages)
  const expected = await packageNotices(packages, async (_url, hash) =>
    readFileSync(join(cacheDir, hash), 'utf8'))

  const json = runCli(['--json'])
  assert.equal(json.status, 0, json.stderr)
  assert.equal(json.stderr, '')
  const summary = JSON.parse(json.stdout)
  assert.equal(summary.ok, true)
  assert.equal(summary.tool, 'release-notices')
  assert.equal(summary.format, 'notices')
  assert.equal(summary.nodeVersion, '26.15.1')
  assert.equal(summary.packageCount, expected.length)
  assert.equal(summary.noticeCount, expected.length)
  assert.deepEqual(summary.packages, expected.map(text => text.split('  (')[0]))
  assert.deepEqual(summary.notices, expected)
  assert.deepEqual(summary.entries.map(entry => entry.text), expected)
  assert.deepEqual(summary.errors, [])

  const check = runCli(['--check'])
  assert.equal(check.status, 0, check.stderr)
  assert.equal(check.stderr, '')
  assert.match(check.stdout, new RegExp(`^OK: ${expected.length} production packages validated \\(\\d+ bytes, Node\\.js v26\\.15\\.1\\)`))

  const dir = tempDir(t, 'blood-release-notices-out-')
  const outDir = join(dir, 'nested/out')
  const written = runCli(['--out', outDir])
  assert.equal(written.status, 0, written.stderr)
  assert.equal(written.stdout, '')
  assert.equal(written.stderr, '')
  assert.deepEqual(readdirSync(outDir), ['THIRD-PARTY-NOTICES.txt'])
  const text = readFileSync(join(outDir, 'THIRD-PARTY-NOTICES.txt'), 'utf8')
  const stdout = runCli([])
  assert.equal(stdout.status, 0, stdout.stderr)
  assert.equal(stdout.stdout, text)
  assert.ok(text.startsWith('Web Sim third-party notices\n\n'))
  assert.ok(text.endsWith('\n'))
  assert.ok(!text.includes('\r'))
  assert.equal(text.split('==============================================================================').length - 1, expected.length)
  for (const notice of expected) {
    assert.ok(text.includes(notice.replaceAll('\r\n', '\n').trimEnd()))
  }

  const filePath = join(dir, 'copy.txt')
  const fileWrite = runCli(['--out', filePath])
  assert.equal(fileWrite.status, 0, fileWrite.stderr)
  assert.equal(readFileSync(filePath, 'utf8'), text)

  const upToDate = runCli(['--check', '--out', outDir])
  assert.equal(upToDate.status, 0, upToDate.stderr)
  assert.match(upToDate.stdout, /is up to date/)
  writeFileSync(join(outDir, 'THIRD-PARTY-NOTICES.txt'), 'stale\n')
  const stale = runCli(['--check', '--out', outDir])
  assert.equal(stale.status, 1)
  assert.match(stale.stderr, /Notices are out of date/)
  assert.equal(readFileSync(join(outDir, 'THIRD-PARTY-NOTICES.txt'), 'utf8'), 'stale\n')
  const staleJson = runCli(['--check', '--json', '--out', outDir])
  assert.equal(staleJson.status, 1)
  const staleSummary = JSON.parse(staleJson.stdout)
  assert.equal(staleSummary.ok, false)
  assert.match(staleSummary.errors[0], /Notices are out of date/)
  assert.equal(readFileSync(join(outDir, 'THIRD-PARTY-NOTICES.txt'), 'utf8'), 'stale\n')
})

test('native release-notices renders SPDX bundles and JSON summaries', t => {
  assert.ok(existsSync(binary), 'run node scripts/compile-blood.mjs release-notices first')
  const dir = tempDir(t, 'blood-release-notices-spdx-')
  const spdxPath = join(dir, 'notices.spdx.json')
  const written = runCli(['--spdx', '--json', '--out', spdxPath])
  assert.equal(written.status, 0, written.stderr)
  assert.equal(written.stderr, '')
  const summary = JSON.parse(written.stdout)
  assert.equal(summary.ok, true)
  assert.equal(summary.format, 'spdx')
  assert.equal(summary.output, spdxPath)
  assert.equal(summary.packageCount, summary.packages.length)
  const spdx = JSON.parse(readFileSync(spdxPath, 'utf8'))
  assert.equal(spdx.spdxVersion, 'SPDX-2.3')
  assert.equal(spdx.dataLicense, 'CC0-1.0')
  assert.equal(spdx.SPDXID, 'SPDXRef-DOCUMENT')
  assert.equal(spdx.packages.length, summary.packageCount)
  assert.equal(spdx.relationships.length, summary.packageCount)
  assert.ok(spdx.packages.some(pkg => pkg.name === '@alexaltea/unicorn-js' &&
    pkg.versionInfo === '2.1.4' && pkg.licenseDeclared === 'GPL-2.0'))
  assert.ok(spdx.hasExtractedLicensingInfos.some(info => info.licenseId === 'LicenseRef-MIT'))
  assert.ok(spdx.packages.every(pkg => pkg.SPDXID.startsWith('SPDXRef-Package-')))

  const spdxDir = join(dir, 'bundle')
  const dirWrite = runCli(['--format=spdx', '--out', spdxDir])
  assert.equal(dirWrite.status, 0, dirWrite.stderr)
  assert.deepEqual(readdirSync(spdxDir), ['THIRD-PARTY-NOTICES.spdx.json'])
  assert.deepEqual(JSON.parse(readFileSync(join(spdxDir, 'THIRD-PARTY-NOTICES.spdx.json'), 'utf8')), spdx)

  const jsonOut = join(dir, 'json-out')
  const jsonWrite = runCli(['--json', '--out', jsonOut])
  assert.equal(jsonWrite.status, 0, jsonWrite.stderr)
  const jsonSummary = JSON.parse(jsonWrite.stdout)
  assert.equal(jsonSummary.ok, true)
  assert.equal(jsonSummary.output, join(jsonOut, 'THIRD-PARTY-NOTICES.txt'))
  const spdxCheck = runCli(['--spdx', '--check', '--out', spdxPath])
  assert.equal(spdxCheck.status, 0, spdxCheck.stderr)
  assert.match(spdxCheck.stdout, /is up to date/)
})

test('native release-notices collects, normalizes and deduplicates fixture packages', t => {
  assert.ok(existsSync(binary), 'run node scripts/compile-blood.mjs release-notices first')
  const dir = makeFixture(t, [
    {
      path: 'node_modules/pkg-a',
      name: 'pkg-a',
      license: 'MIT',
      files: {
        LICENSE: 'Line 1  \r\nLine 2\r\n',
        'LICENSE-MIT': 'MIT terms\r\n',
        NOTICE: 'Notice terms\n',
      },
    },
    {
      path: 'node_modules/pkg-a/node_modules/sub',
      name: 'sub',
      version: '2.0.0',
      license: 'ISC',
      files: { LICENSE: 'ISC terms\n' },
    },
    {
      path: 'node_modules/pkg-a/node_modules/sub',
      name: 'sub',
      version: '2.0.0',
      license: 'ISC',
      files: { LICENSE: 'ISC terms\n' },
    },
    {
      path: 'node_modules/dev-only',
      name: 'dev-only',
      dev: true,
      files: { LICENSE: 'dev terms' },
    },
    {
      path: 'node_modules/@plist/common',
      name: '@plist/common',
      version: '1.1.0',
      license: 'BSD-3-Clause-Clear',
      files: {},
    },
    {
      path: 'node_modules/jpeg-js',
      name: 'jpeg-js',
      version: '0.4.4',
      license: 'Apache-2.0',
      files: {
        LICENSE: 'Apache terms\n',
        'lib/encoder.js': '/* encoder\n * Adobe Systems Incorporated\n */\n',
        'lib/decoder.js': '/* decoder\n * Copyright 2011 notmasteryet\n */\n',
      },
    },
  ])
  // Add a distinct lockfile path with the same package id and identical notice to verify
  // deduplication across nested package locations.
  const lock = JSON.parse(readFileSync(join(dir, 'package-lock.json'), 'utf8'))
  lock.packages['node_modules/pkg-a/node_modules/sub'] = { version: '2.0.0', license: 'ISC' }
  lock.packages['node_modules/mirror/node_modules/sub'] = { version: '2.0.0', license: 'ISC' }
  writeFile(join(dir, 'node_modules/mirror/node_modules/sub/package.json'), JSON.stringify({
    name: 'sub', version: '2.0.0', license: 'ISC',
  }))
  writeFile(join(dir, 'node_modules/mirror/node_modules/sub/LICENSE'), 'ISC terms\n')
  writeFile(join(dir, 'package-lock.json'), JSON.stringify(lock, null, 2))
  const cache = join(dir, '.work/oss-notices/cache')
  const plistText = readFileSync(join(cacheDir, '207845b8b75afa533678c5bf6db8dd9fe1f1d56840044e962a9c22b29b42bba2'), 'utf8')
  writeFile(join(cache, '207845b8b75afa533678c5bf6db8dd9fe1f1d56840044e962a9c22b29b42bba2'), plistText)

  const json = runCli(['--json', '--root', dir, '--cache', cache])
  assert.equal(json.status, 0, json.stderr || json.stdout)
  const summary = JSON.parse(json.stdout)
  assert.deepEqual(summary.packages, ['@plist/common@1.1.0', 'jpeg-js@0.4.4', 'pkg-a@1.0.0', 'sub@2.0.0'])
  assert.equal(summary.packageCount, 4)
  assert.ok(!summary.packages.includes('dev-only@1.0.0'))
  const pkgA = summary.entries.find(entry => entry.id === 'pkg-a@1.0.0')
  assert.equal(pkgA.text, 'pkg-a@1.0.0  (MIT)\n\nLICENSE\n\nLine 1  \r\nLine 2\r\n\n\n' +
    'LICENSE-MIT\n\nMIT terms\r\n\n\nNOTICE\n\nNotice terms\n')
  const plist = summary.entries.find(entry => entry.id === '@plist/common@1.1.0')
  assert.ok(plist.text.includes('https://raw.githubusercontent.com/mat-sz/plist/' +
    'c300f9fa63b3bba2f9ec3e246ef03b9c06b10027/LICENSE\n\n' + plistText))
  const jpeg = summary.entries.find(entry => entry.id === 'jpeg-js@0.4.4')
  assert.ok(jpeg.text.includes('lib/encoder.js (the browser build supplies Uint8Array as Buffer)\n/* encoder'))
  assert.ok(jpeg.text.includes('lib/decoder.js\n/* decoder'))
  assert.equal(summary.entries.filter(entry => entry.id === 'sub@2.0.0').length, 1)

  const rendered = runCli(['--root', dir, '--cache', cache])
  assert.equal(rendered.status, 0, rendered.stderr)
  assert.ok(!rendered.stdout.includes('\r'))
  assert.ok(rendered.stdout.includes('pkg-a@1.0.0  (MIT)\n\nLICENSE\n\nLine 1  \nLine 2'))
  assert.ok(rendered.stdout.includes('sub@2.0.0  (ISC)\n\nLICENSE\n\nISC terms'))
  assert.ok(!rendered.stdout.includes('dev-only'))
})

test('native release-notices rejects malformed lockfiles, drift and notice conflicts', t => {
  assert.ok(existsSync(binary), 'run node scripts/compile-blood.mjs release-notices first')
  const valid = makeFixture(t, [{
    path: 'node_modules/pkg',
    name: 'pkg',
    files: { LICENSE: 'MIT terms\n' },
  }])
  const ok = runCli(['--check', '--root', valid])
  assert.equal(ok.status, 0, ok.stderr || ok.stdout)

  const missingLock = tempDir(t, 'blood-release-notices-empty-')
  const missing = runCli(['--root', missingLock])
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /Cannot read/)

  const badJson = makeFixture(t, [], { lockText: '{not json' })
  const invalid = runCli(['--root', badJson])
  assert.equal(invalid.status, 1)
  assert.match(invalid.stderr, /Invalid JSON in package-lock\.json/)
  const invalidJson = runCli(['--json', '--root', badJson])
  assert.equal(invalidJson.status, 1)
  const invalidSummary = JSON.parse(invalidJson.stdout)
  assert.equal(invalidSummary.ok, false)
  assert.match(invalidSummary.errors[0], /Invalid JSON in package-lock\.json/)

  const traversal = makeFixture(t, [{
    path: 'node_modules/../evil',
    name: 'evil',
    write: false,
  }])
  const traversalRun = runCli(['--root', traversal])
  assert.equal(traversalRun.status, 1)
  assert.match(traversalRun.stderr, /Unexpected lockfile path node_modules\/\.\.\/evil/)

  const drift = makeFixture(t, [{
    path: 'node_modules/pkg',
    name: 'pkg',
    files: { LICENSE: 'MIT terms\n' },
  }])
  writeFile(join(drift, 'node_modules/pkg/package.json'), JSON.stringify({
    name: 'pkg', version: '9.9.9', license: 'MIT',
  }))
  const driftRun = runCli(['--root', drift])
  assert.equal(driftRun.status, 1)
  assert.match(driftRun.stderr, /Installed package differs from package-lock\.json for pkg@1\.0\.0\. Run npm ci\./)

  const missingLicense = makeFixture(t, [{
    path: 'node_modules/pkg',
    name: 'pkg',
    files: { README: 'no license here\n' },
  }])
  const noLicense = runCli(['--root', missingLicense])
  assert.equal(noLicense.status, 1)
  assert.match(noLicense.stderr, /No license text for pkg@1\.0\.0\. Review its upstream terms before shipping\./)

  const emptyLicense = makeFixture(t, [{
    path: 'node_modules/pkg',
    name: 'pkg',
    files: { LICENSE: ' \n\t\n' },
  }])
  const empty = runCli(['--root', emptyLicense])
  assert.equal(empty.status, 1)
  assert.match(empty.stderr, /Empty LICENSE for pkg@1\.0\.0/)

  const conflict = makeFixture(t, [{
    path: 'node_modules/pkg',
    name: 'pkg',
    files: { LICENSE: 'first terms\n' },
  }])
  const conflictLock = JSON.parse(readFileSync(join(conflict, 'package-lock.json'), 'utf8'))
  conflictLock.packages['node_modules/wrapper/node_modules/pkg'] = { version: '1.0.0', license: 'MIT' }
  writeFile(join(conflict, 'package-lock.json'), JSON.stringify(conflictLock, null, 2))
  writeFile(join(conflict, 'node_modules/wrapper/node_modules/pkg/package.json'), JSON.stringify({
    name: 'pkg', version: '1.0.0', license: 'MIT',
  }))
  writeFile(join(conflict, 'node_modules/wrapper/node_modules/pkg/LICENSE'), 'second terms\n')
  const conflictRun = runCli(['--root', conflict])
  assert.equal(conflictRun.status, 1)
  assert.match(conflictRun.stderr, /Conflicting notices for pkg@1\.0\.0/)

  const missingEmbedded = makeFixture(t, [{
    path: 'node_modules/jpeg-js',
    name: 'jpeg-js',
    files: { LICENSE: 'Apache terms\n', 'lib/encoder.js': '/* no embedded keyword */\n' },
  }])
  const embedded = runCli(['--root', missingEmbedded])
  assert.equal(embedded.status, 1)
  assert.match(embedded.stderr, /Missing embedded notice in node_modules\/jpeg-js\/lib\/encoder\.js/)

  const plistMiss = makeFixture(t, [{
    path: 'node_modules/@plist/common',
    name: '@plist/common',
    version: '1.1.0',
    license: 'BSD-3-Clause-Clear',
    files: {},
  }])
  const cacheMiss = runCli(['--root', plistMiss])
  assert.equal(cacheMiss.status, 1)
  assert.match(cacheMiss.stderr, /Offline cache miss for https:\/\/raw\.githubusercontent\.com\/mat-sz\/plist\//)

  const changedTerms = tempDir(t, 'blood-release-notices-terms-')
  writeFile(join(changedTerms, 'package-lock.json'), readFileSync(join(valid, 'package-lock.json'), 'utf8'))
  writeFile(join(changedTerms, 'node_modules/pkg/package.json'), JSON.stringify({
    name: 'pkg', version: '1.0.0', license: 'MIT',
  }))
  writeFile(join(changedTerms, 'node_modules/pkg/LICENSE'), 'MIT terms\n')
  writeFile(join(changedTerms, 'docs/lzfse-license.txt'), 'altered terms\n')
  const changedTermsRun = runCli(['--root', changedTerms])
  assert.equal(changedTermsRun.status, 1)
  assert.match(changedTermsRun.stderr, /Review changed upstream terms in docs\/lzfse-license\.txt/)

  const unknownNode = runCli(['--node-version', 'v0.0.1', '--root', valid])
  assert.equal(unknownNode.status, 1)
  assert.match(unknownNode.stderr, /Unverified Node\.js version v0\.0\.1\. Pin its official LICENSE first\./)

  const unknownOption = runCli(['--definitely-not-an-option'])
  assert.equal(unknownOption.status, 2)
  assert.match(unknownOption.stderr, /Unknown option: --definitely-not-an-option/)

  const missingValue = runCli(['--out'])
  assert.equal(missingValue.status, 2)
  assert.match(missingValue.stderr, /Missing value for --out/)

  const badFormat = runCli(['--format', 'xml'])
  assert.equal(badFormat.status, 2)
  assert.match(badFormat.stderr, /Invalid format: xml/)

  const checkMissing = runCli(['--check', '--out', join(valid, 'no-such-dir'), '--root', valid])
  assert.equal(checkMissing.status, 1)
  assert.match(checkMissing.stderr, /Missing output file:/)
})
