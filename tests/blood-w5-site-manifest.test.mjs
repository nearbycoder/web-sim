import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const binary = resolve(root, 'dist/blood/site-manifest')

function run(args, options = {}) {
  return spawnSync(binary, args, {
    cwd: options.cwd ?? root,
    encoding: 'utf8',
    timeout: 30000,
  })
}

function write(rootDir, rel, data) {
  const path = join(rootDir, rel)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, data)
}

function sha256(data) {
  return createHash('sha256').update(data).digest('hex')
}

function makeFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'blood-site-manifest-'))
  write(dir, 'index.html', '<!doctype html><link rel="stylesheet" href="/web-sim.css"><script src="site-tools.js"></script><img src="art/dial.webp"><a href="/guest/">guest</a>')
  write(dir, 'guest/index.html', '<!doctype html><link rel="stylesheet" href="../guest.css"><script src="/guest.js"></script>')
  write(dir, 'web-sim.css', 'body{color:#111}')
  write(dir, 'guest.css', 'main{padding:1rem}')
  write(dir, 'site-tools.js', 'globalThis.tools = { ok: true };')
  write(dir, 'guest.js', 'console.log("guest");')
  write(dir, 'art/dial.webp', Buffer.from([0x52, 0x49, 0x46, 0x46, 0x01, 0x02, 0x03]))
  write(dir, 'fonts/inter.woff2', Buffer.from('wOF2test'))
  write(dir, 'runtime.wasm', Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]))
  write(dir, '.nojekyll', '')
  return dir
}

test('site-manifest package is zero-unsafe Blood with a native binary', () => {
  assert.ok(existsSync(resolve(root, 'blood/site-manifest/package.blood')))
  assert.ok(existsSync(resolve(root, 'blood/site-manifest/src/main.blood')))
  assert.ok(existsSync(resolve(root, 'blood/site-manifest/src/lib.blood')))
  assert.ok(existsSync(resolve(root, 'blood/site-manifest/src/lib_tests.blood')))
  for (const file of ['main.blood', 'lib.blood', 'lib_tests.blood']) {
    const source = readFileSync(resolve(root, 'blood/site-manifest/src', file), 'utf8')
    assert.doesNotMatch(source, /std\.Unsafe|\bextern\b/, file)
  }
  assert.ok(existsSync(binary), 'run node scripts/compile-blood.mjs site-manifest first')
  assert.ok(statSync(binary).isFile() && statSync(binary).size > 0)
})

test('manifest walks recursively, classifies assets, and hashes content with SHA-256', () => {
  const dir = makeFixture()
  try {
    const result = run(['manifest', dir, '--json'])
    assert.equal(result.status, 0, result.stderr || result.stdout)
    assert.equal(result.stderr, '')
    const manifest = JSON.parse(result.stdout)
    assert.equal(manifest.version, 1)
    assert.equal(manifest.directory, dir)
    assert.equal(manifest.totalFiles, 10)
    assert.deepEqual(manifest.files.map(file => file.path), [
      '.nojekyll',
      'art/dial.webp',
      'fonts/inter.woff2',
      'guest.css',
      'guest.js',
      'guest/index.html',
      'index.html',
      'runtime.wasm',
      'site-tools.js',
      'web-sim.css',
    ])
    const expectedCategories = {
      '.nojekyll': 'other',
      'art/dial.webp': 'images',
      'fonts/inter.woff2': 'fonts',
      'guest.css': 'css',
      'guest.js': 'js',
      'guest/index.html': 'html',
      'index.html': 'html',
      'runtime.wasm': 'archives',
      'site-tools.js': 'js',
      'web-sim.css': 'css',
    }
    for (const file of manifest.files) {
      const bytes = readFileSync(join(dir, file.path))
      assert.equal(file.bytes, bytes.length, file.path)
      assert.equal(file.sha256, sha256(bytes), file.path)
      assert.equal(file.category, expectedCategories[file.path], file.path)
    }
    assert.equal(manifest.totalFiles, manifest.files.length)
    assert.equal(manifest.totalBytes, manifest.files.reduce((sum, file) => sum + file.bytes, 0))
    assert.equal(manifest.jsTotal, manifest.files.filter(file => file.category === 'js').reduce((sum, file) => sum + file.bytes, 0))
    for (const category of ['html', 'css', 'js', 'fonts', 'images', 'archives', 'other']) {
      const expected = manifest.files.filter(file => file.category === category).reduce((sum, file) => sum + file.bytes, 0)
      assert.equal(manifest.categories[category], expected, category)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('manifest SHA-256 hashes are deterministic across runs and output files', () => {
  const dir = makeFixture()
  const other = makeFixture()
  const outDir = mkdtempSync(join(tmpdir(), 'blood-site-manifest-out-'))
  const output = join(outDir, '.reports/nested/manifest.json')
  try {
    const first = run(['manifest', dir, '--json', '-o', output])
    assert.equal(first.status, 0, first.stderr || first.stdout)
    const second = run(['manifest', dir, '--json'])
    assert.equal(second.status, 0, second.stderr || second.stdout)
    assert.equal(first.stdout, second.stdout)
    assert.equal(readFileSync(output, 'utf8'), first.stdout)

    const a = JSON.parse(first.stdout)
    const b = JSON.parse(run(['manifest', other, '--json']).stdout)
    assert.deepEqual(
      a.files.map(({ path, bytes, category, sha256: hash }) => ({ path, bytes, category, sha256: hash })),
      b.files.map(({ path, bytes, category, sha256: hash }) => ({ path, bytes, category, sha256: hash })),
    )
    const text = run(['manifest', dir])
    assert.equal(text.status, 0, text.stderr || text.stdout)
    assert.match(text.stdout, /Static site manifest:/)
    assert.match(text.stdout, /index\.html/)
    assert.match(text.stdout, new RegExp(a.files.find(file => file.path === 'index.html').sha256))
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(other, { recursive: true, force: true })
    rmSync(outDir, { recursive: true, force: true })
  }
})

test('budgets pass small builds and fail with exit code 1 for each budget', () => {
  const dir = makeFixture()
  try {
    const pass = run(['budgets', dir, '--json'])
    assert.equal(pass.status, 0, pass.stderr || pass.stdout)
    const passJson = JSON.parse(pass.stdout)
    assert.equal(passJson.ok, true)
    assert.equal(passJson.passed, true)
    assert.deepEqual(passJson.violations, [])
    assert.equal(passJson.budgets.jsChunk, 8 * 1024 * 1024)
    assert.equal(passJson.budgets.jsTotal, 40 * 1024 * 1024)
    assert.equal(passJson.budgets.total, 52 * 1024 * 1024)

    const passText = run(['budgets', dir])
    assert.equal(passText.status, 0, passText.stderr || passText.stdout)
    assert.match(passText.stdout, /Static build size summary:/)
    assert.doesNotMatch(passText.stdout, /Size budget violations:/)

    for (const [flag, needle] of [
      ['--max-chunk-mb', 'per-chunk budget'],
      ['--max-js-mb', 'JavaScript total'],
      ['--max-total-mb', 'Static artifact total'],
    ]) {
      const fail = run(['budgets', dir, flag, '0', '--json'])
      assert.equal(fail.status, 1, `${flag}: ${fail.stderr || fail.stdout}`)
      const json = JSON.parse(fail.stdout)
      assert.equal(json.ok, false)
      assert.equal(json.passed, false)
      assert.ok(json.violations.some(item => item.includes(needle)), `${flag}: ${json.violations.join('; ')}`)
    }

    const failText = run(['budgets', dir, '--max-total-mb', '0'])
    assert.equal(failText.status, 1, failText.stderr || failText.stdout)
    assert.match(failText.stdout, /Size budget violations:/)
    assert.match(failText.stdout, /Static artifact total/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('routes enumerates HTML routes and checks companion scripts and stylesheets', () => {
  const dir = makeFixture()
  try {
    const result = run(['routes', dir, '--json'])
    assert.equal(result.status, 0, result.stderr || result.stdout)
    assert.equal(result.stderr, '')
    const report = JSON.parse(result.stdout)
    assert.equal(report.ok, true)
    assert.equal(report.total, 2)
    assert.deepEqual(report.brokenReferences, [])
    const index = report.routes.find(route => route.file === 'index.html')
    assert.equal(index.route, '/')
    assert.deepEqual(index.scripts, ['site-tools.js'])
    assert.deepEqual(index.stylesheets, ['web-sim.css'])
    assert.deepEqual(index.missing, [])
    assert.equal(index.ok, true)
    const guest = report.routes.find(route => route.file === 'guest/index.html')
    assert.equal(guest.route, '/guest/')
    assert.deepEqual(guest.scripts, ['guest.js'])
    assert.deepEqual(guest.stylesheets, ['guest.css'])
    assert.equal(guest.ok, true)

    const text = run(['routes', dir])
    assert.equal(text.status, 0, text.stderr || text.stdout)
    assert.match(text.stdout, /Static HTML routes: 2/)
    assert.match(text.stdout, /scripts=\[site-tools\.js\]/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('routes reports missing companion assets with a failing exit code', () => {
  const dir = makeFixture()
  try {
    write(dir, 'broken.html', '<!doctype html><link rel="stylesheet" href="missing.css"><script src="/missing.js"></script><img src="art/missing.webp">')
    const result = run(['routes', dir, '--json'])
    assert.equal(result.status, 1, result.stderr || result.stdout)
    const report = JSON.parse(result.stdout)
    assert.equal(report.ok, false)
    const broken = report.routes.find(route => route.file === 'broken.html')
    assert.equal(broken.route, '/broken.html')
    assert.equal(broken.ok, false)
    assert.deepEqual(broken.scripts, [])
    assert.deepEqual(broken.stylesheets, [])
    assert.deepEqual(broken.missing, ['missing.css', '/missing.js', 'art/missing.webp'])
    assert.deepEqual(report.brokenReferences, [
      'broken.html -> missing.css',
      'broken.html -> /missing.js',
      'broken.html -> art/missing.webp',
    ])

    const text = run(['routes', dir])
    assert.equal(text.status, 1, text.stderr || text.stdout)
    assert.match(text.stdout, /Broken local references:/)
    assert.match(text.stdout, /broken\.html -> missing\.css/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('CLI rejects missing directories and unknown commands with usage exit code', () => {
  const missing = join(tmpdir(), 'blood-site-manifest-definitely-missing-' + process.pid)
  assert.equal(run(['manifest', missing]).status, 2)
  assert.equal(run(['budgets', missing]).status, 2)
  assert.equal(run(['routes', missing]).status, 2)
  assert.equal(run(['nope']).status, 2)
  assert.equal(run(['manifest']).status, 2)
})
