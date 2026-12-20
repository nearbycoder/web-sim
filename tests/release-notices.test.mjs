import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { cachedDownloads, generate, packageNotices } from '../scripts/release/notices.mjs'
import { sourceName, verifyProvider } from '../scripts/release/notices-unicorn.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const { packages } = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

function scratch(t) {
  const base = join(root, '.work/oss-notices')
  mkdirSync(base, { recursive: true })
  const dir = mkdtempSync(join(base, 'test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('production notices cover nested versions, omitted plist texts and source-level terms', async () => {
  const upstream = new Map()
  const notices = await packageNotices(packages, async (url, hash) => {
    upstream.set(url, hash)
    return 'test license ' + hash
  })
  const expected = new Set(Object.entries(packages).filter(([path, p]) => path && !p.dev)
    .map(([path, p]) => path.split('node_modules/').at(-1) + '@' + p.version))
  assert.deepEqual(notices.map(text => text.split(' ')[0]), [...expected].sort())
  assert.equal(upstream.size, 2)
  assert.ok([...upstream.keys()].every(url => /^https:\/\/raw\.githubusercontent\.com\/mat-sz\/plist\/[a-f0-9]{40}\/LICENSE$/.test(url)))
  const text = notices.join('\n')
  for (const value of ['content-type@1.0.5', 'content-type@2.1.0', 'GPL-2.0', 'LICENSE-APACHE',
    'LICENSE-MIT', 'Nunito Project Authors', 'JetBrains Mono Project Authors', 'Inter Project Authors',
    'Cole Bemis', 'Adobe Systems Incorporated', 'Copyright 2011 notmasteryet',
    'Copyright (c) 2015-2020, Salesforce.com', 'Emscripten SDK: 6.0.13', 'sqlite3 WebAssembly/JavaScript APIs']) {
    assert.ok(text.includes(value), value)
  }
  assert.doesNotMatch(text, /(?:^|\n)(?:@esbuild\/|typescript@|fake-indexeddb@)/)
})

test('unreviewed runtimes, dependency drift and altered ARM64 bytes stop packaging', async t => {
  const dir = scratch(t)
  await assert.rejects(generate({ out: dir, nodeVersion: 'v0.0.1', offline: true }), /Unverified Node/)
  await assert.rejects(packageNotices({ 'node_modules/ws': { version: '0', license: 'MIT' } }), /npm ci/)
  await assert.rejects(packageNotices({ 'node_modules/../.work': {} }), /Unexpected lockfile path/)
  verifyProvider(root, packages)
  const key = 'node_modules/@alexaltea/unicorn-js'
  assert.throws(() => verifyProvider(root, { [key]: { ...packages[key], integrity: 'changed' } }), /Unreviewed/)
  mkdirSync(join(dir, key, 'dist'), { recursive: true })
  writeFileSync(join(dir, key, 'dist/unicorn_aarch64.js'), 'different')
  assert.throws(() => verifyProvider(dir, packages), /differs/)
})

test('cache checks digests before saving and again before offline use', async t => {
  const dir = scratch(t)
  const url = 'data:text/plain,upstream'
  const hash = sha256('upstream')
  await assert.rejects(cachedDownloads(dir, true)(url, hash), /Offline cache miss/)
  await assert.rejects(cachedDownloads(dir)(url, sha256('wrong')), /SHA-256 mismatch/)
  assert.deepEqual(readdirSync(dir), [])
  assert.equal((await cachedDownloads(dir)(url, hash)).toString(), 'upstream')
  assert.equal((await cachedDownloads(dir, true)(url, hash)).toString(), 'upstream')
  writeFileSync(join(dir, hash), 'tampered')
  await assert.rejects(cachedDownloads(dir, true)(url, hash), /SHA-256 mismatch/)
})

if (process.env.WEB_SIM_VERIFY_NOTICES === '1') test('release files reproduce offline and include complete pinned ARM64 sources', t => {
  const dir = scratch(t)
  const script = join(root, 'scripts/release/notices.mjs')
  const generateFiles = (out, ...args) => {
    execFileSync(process.execPath, [script, '--out', out, '--node-version', 'v26.15.1', ...args], { cwd: dir })
    return readFileSync(join(dir, out, 'THIRD-PARTY-NOTICES.txt'), 'utf8')
  }
  writeFileSync(join(dir, 'private.apk'), 'exclude this')
  const text = generateFiles('first build', '--source')
  assert.equal(generateFiles('second', '--offline', '--source'), text)
  assert.equal(generateFiles('executable', '--offline'), text)
  assert.deepEqual(readdirSync(join(dir, 'executable')), ['THIRD-PARTY-NOTICES.txt'])
  for (const value of ['Node.js v26.15.1', 'Copyright Node.js contributors', 'Apple Inc.',
    'Oil contributors', 'Evan Wallace', '2022-2024, Mat Sz', '2022-2025, Mat Sz', 'Mozilla Public License Version 2.0',
    'SoftFloat', 'GNU LESSER GENERAL PUBLIC LICENSE', 'GNU GENERAL PUBLIC LICENSE', sourceName]) {
    assert.ok(text.includes(value), value)
  }
  assert.ok(!text.includes('\r') && !text.includes(dir))
  const archive = join(dir, 'first build', sourceName)
  assert.equal(sha256(readFileSync(archive)), sha256(readFileSync(join(dir, 'second', sourceName))))
  const list = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' }).trim().split('\n')
  const prefix = 'unicorn-js-2.1.4/'
  assert.ok(list.every(path => path.startsWith(prefix)))
  assert.doesNotMatch(list.join('\n'), /\/(?:\.work|\.git|node_modules|studio|dist|public|build)\/|\.\.\/|\.apk$|\.ipa$|\.elf$|\/x86_vex$|\/screenshot\.png$/m)
  for (const file of ['BUILD-WEB-SIM.txt', 'LICENSE', 'build.py', 'src/unicorn-wrapper.js',
    'src/patches/unicorn-tci.patch', 'src/patches/unicorn-adapters.patch', 'src/patches/unicorn-ppc-fix.patch',
    'externals/qemu-5.0.1/tcg/tci.c', 'unicorn/uc.c', 'unicorn/include/unicorn/arm64.h',
    'unicorn/symbols.sh', 'unicorn/CMakeLists.txt', 'unicorn/COPYING', 'unicorn/qemu/LICENSE',
    'unicorn/docs/Unicorn_Engine_Documentation/Unicorn-Engine Documentation.md']) {
    assert.ok(list.includes(prefix + file), file)
  }
  const note = execFileSync('tar', ['-xOzf', archive, prefix + 'BUILD-WEB-SIM.txt'], { encoding: 'utf8' })
  for (const value of ['560284c59c11c8d6c94d537f4354339f069ddcdf', '8028ec436f2d9376525352dd38ed9ed6b9f6be10',
    'db5434ad4e40c6657766aa6a54eafd92af38192e', 'python3 build.py aarch64', '5.0.7',
    sha256(readFileSync(join(root, 'node_modules/@alexaltea/unicorn-js/dist/unicorn_aarch64.js')))]) {
    assert.ok(note.includes(value), value)
  }
})
