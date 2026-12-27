import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const binary = resolve(root, 'dist/blood/release-smoke')
const source = readFileSync(resolve(root, 'blood/release-smoke/src/main.blood'), 'utf8')
const tests = readFileSync(resolve(root, 'blood/release-smoke/src/lib_tests.blood'), 'utf8')
const manifest = readFileSync(resolve(root, 'blood/release-smoke/package.blood'), 'utf8')

function run(args, options = {}) {
  return spawnSync(binary, args, {
    cwd: options.cwd ?? root,
    encoding: 'utf8',
    timeout: 30000,
  })
}

const execFileAsync = promisify(execFile)

async function runAsync(args, options = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(binary, args, {
      cwd: options.cwd ?? root,
      encoding: 'utf8',
      timeout: 30000,
      maxBuffer: 16 * 1024 * 1024,
    })
    return { status: 0, stdout, stderr }
  } catch (error) {
    return {
      status: typeof error.code === 'number' ? error.code : null,
      stdout: error.stdout ?? '',
      stderr: error.stderr ?? '',
    }
  }
}

function parseJson(result) {
  assert.equal(result.status, 0, result.stderr || result.stdout)
  return JSON.parse(result.stdout)
}

function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), 'web-sim-release-smoke-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function put(rootDir, path, content = 'x') {
  const full = join(rootDir, path)
  mkdirSync(resolve(full, '..'), { recursive: true })
  writeFileSync(full, content)
  return full
}

function makeVerifyFixture(dir) {
  put(dir, 'index.html', '<!doctype html><title>Web Sim</title>' +
    '<link rel="stylesheet" href="style.css?v=1">' +
    '<script src="./app.js"></script>' +
    '<img src="/assets/logo.svg" alt="logo">')
  put(dir, 'app.js', 'console.log("release")\n')
  put(dir, 'style.css', 'body { color: black }\n')
  put(dir, 'manifest.json', '{"name":"Web Sim","short_name":"Web Sim"}\n')
  put(dir, 'assets/logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n')
}

function makeGuestFixture(dir) {
  for (const name of [
    'player.js', 'ios-worker.js', 'Daylight.ipa', 'FocusDial.apk',
    'ios.wasm', 'unicorn_aarch64.js',
  ]) put(dir, name, `guest-${name}\n`)
}

function makeStudioFixture(dir) {
  for (const [name, content] of [
    ['index.html', '<!doctype html><link rel="stylesheet" href="style.css"><script type="module" src="ui/studio-AAAA1111.js"></script>'],
    ['style.css', 'body { color: black }\n'],
    ['modules.txt', 'studio/ui/studio-AAAA1111.js\n'],
    ['ui/studio-AAAA1111.js', 'export const studio = true\n'],
    ['ui/roots.json', '["root-cert"]\n'],
    ['ui/ios.wasm', 'wasm-ios'],
    ['ui/lzfse.wasm', 'wasm-lzfse'],
    ['ui/unicorn_aarch64.js', 'unicorn'],
    ['ui/nunito.woff2', 'nunito'],
    ['ui/import-worker.js', 'import-worker'],
    ['ui/ios-worker.js', 'ios-worker'],
    ['examples/Daylight.ipa', 'daylight'],
    ['examples/FocusDial.apk', 'focus'],
    ['examples/LocalAlerts.apk', 'alerts'],
    ['examples/Tally.apk', 'tally-apk'],
    ['examples/Tally.ipa', 'tally-ipa'],
    ['examples/TouchLab.apk', 'touch'],
  ]) put(dir, name, content)
}

test('release-smoke is a zero-unsafe native Blood package with built tests', () => {
  assert.ok(existsSync(binary), 'run node scripts/compile-blood.mjs release-smoke first')
  assert.ok(statSync(binary).isFile() && statSync(binary).size > 0)
  assert.match(manifest, /name:\s*"release_smoke\.main"/)
  assert.match(manifest, /entry:\s*"release_smoke\.main"/)
  assert.doesNotMatch(source, /std\.Unsafe|\bUnsafe\b|\bextern\b/)
  assert.doesNotMatch(tests, /std\.Unsafe|\bUnsafe\b|\bextern\b/)
  assert.match(tests, /^test /m)
  assert.ok(existsSync(resolve(root, 'blood/release-smoke/src/lib_tests.blood')))

  const version = run(['--version'])
  assert.equal(version.status, 0)
  assert.match(version.stdout, /release-smoke 1\.0\.0 \(blood native\)/)
  const help = run(['--help'])
  assert.equal(help.status, 0)
  assert.match(help.stdout, /verify-dir/)
  assert.match(help.stdout, /probe/)
  assert.match(help.stdout, /guest-manifest/)
  assert.match(help.stdout, /studio-manifest/)
  assert.equal(run(['unknown-command']).status, 2)
})

test('verify-dir accepts a complete build and rejects broken or empty outputs', t => {
  const dir = temporary(t)
  const site = join(dir, 'site')
  makeVerifyFixture(site)

  const ok = run(['verify-dir', site, '--json'])
  const report = parseJson(ok)
  assert.equal(report.ok, true)
  assert.equal(report.command, 'verify-dir')
  assert.equal(report.files, 5)
  assert.equal(report.linksChecked, 3)
  assert.deepEqual(report.categories, { html: 1, js: 1, css: 1, manifest: 1, asset: 1, other: 0 })
  assert.deepEqual(report.issues, [])
  const plain = run(['verify-dir', site])
  assert.equal(plain.status, 0)
  assert.match(plain.stdout, /verify-dir ok: 5 files/)

  const brokenRefs = join(dir, 'broken-refs')
  cpSync(site, brokenRefs, { recursive: true })
  put(brokenRefs, 'index.html', '<link rel="stylesheet" href="missing.css">')
  const badRefs = run(['verify-dir', brokenRefs, '--json'])
  assert.equal(badRefs.status, 1)
  const brokenReport = JSON.parse(badRefs.stdout)
  assert.equal(brokenReport.ok, false)
  assert.ok(brokenReport.issues.some(issue => issue.includes('broken local reference') && issue.includes('missing.css')))

  const missingManifest = join(dir, 'missing-manifest')
  cpSync(site, missingManifest, { recursive: true })
  unlinkSync(join(missingManifest, 'manifest.json'))
  const noManifest = run(['verify-dir', missingManifest])
  assert.equal(noManifest.status, 1)
  assert.match(noManifest.stderr, /missing required manifest JSON file/)

  const emptyJs = join(dir, 'empty-js')
  cpSync(site, emptyJs, { recursive: true })
  put(emptyJs, 'app.js', '')
  const empty = run(['verify-dir', emptyJs, '--json'])
  assert.equal(empty.status, 1)
  const emptyReport = JSON.parse(empty.stdout)
  assert.equal(emptyReport.ok, false)
  assert.deepEqual(emptyReport.empty, ['app.js'])
  assert.ok(emptyReport.issues.includes('empty file: app.js'))

  const missingDir = run(['verify-dir', join(dir, 'does-not-exist')])
  assert.equal(missingDir.status, 1)
  assert.match(missingDir.stderr, /directory not found/)
})

test('guest-manifest verifies required release guest files and reports failures', t => {
  const dir = temporary(t)
  const guest = join(dir, 'guest')
  makeGuestFixture(guest)

  const ok = run(['guest-manifest', guest, '--json'])
  const report = parseJson(ok)
  assert.equal(report.ok, true)
  assert.equal(report.command, 'guest-manifest')
  assert.equal(report.files, 6)
  assert.equal(report.chunks, 3)
  assert.deepEqual(report.missing, [])
  assert.deepEqual(report.issues, [])

  const missing = join(dir, 'guest-missing')
  cpSync(guest, missing, { recursive: true })
  unlinkSync(join(missing, 'Daylight.ipa'))
  const bad = run(['guest-manifest', missing, '--json'])
  assert.equal(bad.status, 1)
  const missingReport = JSON.parse(bad.stdout)
  assert.equal(missingReport.ok, false)
  assert.ok(missingReport.missing.includes('Daylight.ipa'))
  assert.ok(missingReport.issues.includes('missing required file: Daylight.ipa'))

  const empty = join(dir, 'guest-empty')
  cpSync(guest, empty, { recursive: true })
  put(empty, 'player.js', '')
  const emptyResult = run(['guest-manifest', empty, '--json'])
  assert.equal(emptyResult.status, 1)
  const emptyReport = JSON.parse(emptyResult.stdout)
  assert.ok(emptyReport.empty.includes('player.js'))
  assert.ok(emptyReport.issues.includes('empty file: player.js'))
})

test('studio-manifest verifies modules, assets and the six-example allowlist', t => {
  const dir = temporary(t)
  const studio = join(dir, 'studio')
  makeStudioFixture(studio)

  const ok = run(['studio-manifest', studio, '--json'])
  const report = parseJson(ok)
  assert.equal(report.ok, true)
  assert.equal(report.command, 'studio-manifest')
  assert.equal(report.modules, 1)
  assert.equal(report.examples, 6)
  assert.deepEqual(report.issues, [])

  const missingAsset = join(dir, 'studio-missing-asset')
  cpSync(studio, missingAsset, { recursive: true })
  unlinkSync(join(missingAsset, 'ui/lzfse.wasm'))
  const badAsset = run(['studio-manifest', missingAsset, '--json'])
  assert.equal(badAsset.status, 1)
  const assetReport = JSON.parse(badAsset.stdout)
  assert.ok(assetReport.missing.includes('ui/lzfse.wasm'))

  const missingModule = join(dir, 'studio-missing-module')
  cpSync(studio, missingModule, { recursive: true })
  unlinkSync(join(missingModule, 'ui/studio-AAAA1111.js'))
  const badModule = run(['studio-manifest', missingModule])
  assert.equal(badModule.status, 1)
  assert.match(badModule.stderr, /missing required file: ui\/studio-AAAA1111\.js/)

  const badModulesTxt = join(dir, 'studio-bad-modules')
  cpSync(studio, badModulesTxt, { recursive: true })
  put(badModulesTxt, 'modules.txt', 'studio/ui/studio-AAAA1111.js\nnot-a-module\n')
  const malformed = run(['studio-manifest', badModulesTxt, '--json'])
  assert.equal(malformed.status, 1)
  const malformedReport = JSON.parse(malformed.stdout)
  assert.ok(malformedReport.issues.includes('invalid modules.txt entry: not-a-module'))

  const extraExample = join(dir, 'studio-extra-example')
  cpSync(studio, extraExample, { recursive: true })
  put(extraExample, 'examples/Extra.apk', 'extra')
  const extra = run(['studio-manifest', extraExample, '--json'])
  assert.equal(extra.status, 1)
  const extraReport = JSON.parse(extra.stdout)
  assert.ok(extraReport.issues.includes('unexpected example file: examples/Extra.apk'))

  const missingExample = join(dir, 'studio-missing-example')
  cpSync(studio, missingExample, { recursive: true })
  unlinkSync(join(missingExample, 'examples/Tally.ipa'))
  const noExample = run(['studio-manifest', missingExample, '--json'])
  assert.equal(noExample.status, 1)
  const noExampleReport = JSON.parse(noExample.stdout)
  assert.ok(noExampleReport.missing.includes('examples/Tally.ipa'))
})

test('probe performs a native TCP/HTTP request with status and text matching', async t => {
  const server = createServer((request, response) => {
    if (request.url === '/ok') {
      response.setHeader('Content-Type', 'text/plain')
      response.end('release smoke ok')
    } else if (request.url === '/chunked') {
      response.setHeader('Transfer-Encoding', 'chunked')
      response.write('first chunk ')
      response.end('second chunk')
    } else if (request.url === '/slow-body') {
      response.writeHead(201, { 'Content-Type': 'text/plain' })
      response.write('created ')
      setImmediate(() => response.end('resource'))
    } else {
      response.statusCode = 404
      response.end('not here')
    }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const { port } = server.address()
  const base = `http://127.0.0.1:${port}`

  const ok = await runAsync(['probe', `${base}/ok`, '--expect-status', '200', '--expect-text', 'smoke ok', '--json'])
  const okReport = parseJson(ok)
  assert.equal(okReport.ok, true)
  assert.equal(okReport.command, 'probe')
  assert.equal(okReport.status, 200)
  assert.equal(okReport.bytes, 'release smoke ok'.length)
  assert.equal(okReport.textMatched, true)
  assert.deepEqual(okReport.issues, [])

  const plain = await runAsync(['probe', `${base}/ok`])
  assert.equal(plain.status, 0)
  assert.match(plain.stdout, /probe ok: HTTP 200, 16 bytes/)

  const customStatus = await runAsync(['probe', `${base}/missing`, '--expect-status=404', '--expect-text=not here'])
  assert.equal(customStatus.status, 0)
  assert.match(customStatus.stdout, /HTTP 404/)

  const chunked = await runAsync(['probe', `${base}/chunked`, '--expect-text', 'first chunk second chunk', '--json'])
  const chunkReport = parseJson(chunked)
  assert.equal(chunkReport.ok, true)
  assert.equal(chunkReport.bytes, 'first chunk second chunk'.length)

  const slow = await runAsync(['probe', `${base}/slow-body`, '--expect-status', '201', '--expect-text', 'created resource'])
  assert.equal(slow.status, 0)

  const missingText = await runAsync(['probe', `${base}/ok`, '--expect-text', 'never there', '--json'])
  assert.equal(missingText.status, 1)
  const missingTextReport = JSON.parse(missingText.stdout)
  assert.equal(missingTextReport.ok, false)
  assert.equal(missingTextReport.textMatched, false)
  assert.ok(missingTextReport.issues.some(issue => issue.includes('does not contain expected text')))

  const wrongStatus = await runAsync(['probe', `${base}/ok`, '--expect-status', '201'])
  assert.equal(wrongStatus.status, 1)
  assert.match(wrongStatus.stderr, /expected HTTP status 201, got 200/)

  const https = await runAsync(['probe', 'https://example.test/'])
  assert.equal(https.status, 2)
  assert.match(https.stderr, /HTTPS URLs are not supported/)

  const badArg = await runAsync(['probe', `${base}/ok`, '--expect-status', 'abc'])
  assert.equal(badArg.status, 2)
})
