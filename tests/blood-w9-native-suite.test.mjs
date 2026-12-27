import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const binDir = resolve(root, 'dist/blood')

const BINARIES = [
  'cli',
  'mcp',
  'server',
  'builder',
  'packager',
  'installer',
  'docs-checker',
  'site-validator',
  'release-notices',
  'release-packager',
  'release-smoke',
  'apk-prep',
  'ipa-prep',
  'jpeg-tool',
  'scroll-bench',
  'site-manifest',
  'studio-cli',
]

const SMOKE_ARGS = {
  // builder treats a bare --help as a build request; --list is its fast read-only path.
  builder: ['--list', '--json'],
}

const MAX_COLD_START_MS = 2000
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024

function binaryPath(name) {
  return join(binDir, name)
}

function runBinary(name, args, { cwd = root, input, timeout = 30_000 } = {}) {
  const started = process.hrtime.bigint()
  const result = spawnSync(binaryPath(name), args, {
    cwd,
    input,
    encoding: 'utf8',
    timeout,
    maxBuffer: MAX_OUTPUT_BYTES,
  })
  const durationMs = Number(process.hrtime.bigint() - started) / 1e6
  return { ...result, durationMs }
}

function listBloodSources(dir) {
  const files = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) files.push(...listBloodSources(path))
    else if (entry.isFile() && entry.name.endsWith('.blood')) files.push(path)
  }
  return files
}

// Strip comments and string literals so scanner literals such as builder's
// `let needle = "std.Unsafe"` are not mistaken for unsafe code usage.
function stripCommentsAndStrings(text) {
  let out = ''
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    const next = text[i + 1]
    if (ch === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i++
      continue
    }
    if (ch === '/' && next === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++
      i = Math.min(i + 2, text.length)
      continue
    }
    if (ch === '"') {
      i++
      while (i < text.length) {
        if (text[i] === '\\') {
          i += 2
          continue
        }
        if (text[i] === '"') {
          i++
          break
        }
        i++
      }
      out += '""'
      continue
    }
    out += ch
    i++
  }
  return out
}

function countUnsafeUsages(files) {
  let raw = 0
  let code = 0
  for (const file of files) {
    const text = readFileSync(file, 'utf8')
    raw += (text.match(/std\.Unsafe/g) || []).length
    code += (stripCommentsAndStrings(text).match(/std\.Unsafe/g) || []).length
  }
  return { raw, code }
}

function withTemp(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'blood-w9-native-suite-'))
  try {
    return fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('all 17 standalone native Blood binaries are executable ELF files with source packages', t => {
  assert.equal(BINARIES.length, 17)
  let footprint = 0
  for (const name of BINARIES) {
    const path = binaryPath(name)
    assert.ok(existsSync(path), `missing native binary: dist/blood/${name}`)
    const stat = statSync(path)
    assert.ok(stat.isFile(), `${name} is not a regular file`)
    assert.ok(stat.size > 0, `${name} is empty`)
    assert.ok((stat.mode & 0o111) !== 0, `${name} is not executable`)
    assert.equal(readFileSync(path).subarray(0, 4).toString('latin1'), '\x7fELF', `${name} is not an ELF binary`)
    const sourceDir = resolve(root, 'blood', name, 'src')
    assert.ok(existsSync(sourceDir), `${name} is missing blood/${name}/src`)
    assert.ok(listBloodSources(sourceDir).length > 0, `${name} has no .blood sources`)
    footprint += stat.size
  }
  t.diagnostic(`binary footprint: ${footprint} bytes (${(footprint / 1024 / 1024).toFixed(2)} MiB)`)
})

test('all 17 standalone native Blood packages have zero std.Unsafe code usages', t => {
  for (const name of BINARIES) {
    const sourceDir = resolve(root, 'blood', name, 'src')
    const files = listBloodSources(sourceDir)
    const { raw, code } = countUnsafeUsages(files)
    assert.equal(code, 0, `blood/${name}/src uses std.Unsafe in code`)
    if (name === 'builder') {
      // builder is the safety scanner itself; its only mentions are literals,
      // comments and unit-test strings checked by the stripper above.
      t.diagnostic(`blood/builder/src mentions std.Unsafe ${raw} time(s) in comments/string literals only`)
    } else {
      assert.equal(raw, 0, `blood/${name}/src contains ${raw} std.Unsafe occurrence(s)`)
    }
  }
})

for (const name of BINARIES) {
  test(`${name} cold-start smoke completes cleanly and quickly`, t => {
    const args = SMOKE_ARGS[name] || ['--help']
    const result = runBinary(name, args, { timeout: MAX_COLD_START_MS * 3 })
    assert.equal(result.error, undefined, `${name} spawn error: ${result.error}`)
    assert.equal(result.status, 0, `${name} ${args.join(' ')} failed: ${result.stderr || result.stdout}`)
    assert.equal(result.stderr, '', `${name} wrote to stderr: ${result.stderr}`)
    // mcp serves stdio JSON-RPC and intentionally exits silently on --help.
    if (name !== 'mcp') assert.ok(result.stdout.length > 0, `${name} produced no output`)
    assert.ok(result.durationMs < MAX_COLD_START_MS,
      `${name} cold start took ${result.durationMs.toFixed(1)}ms (limit ${MAX_COLD_START_MS}ms)`)
    t.diagnostic(`${name} ${args.join(' ')}: ${result.durationMs.toFixed(2)}ms`)
  })
}

test('docs-checker --json reports docs inventory with no errors', () => {
  const result = runBinary('docs-checker', ['--json'])
  assert.equal(result.status, 0, result.stderr || result.stdout)
  const report = JSON.parse(result.stdout)
  assert.ok(report.files > 0, 'expected docs files to be checked')
  assert.ok(report.links > 0, 'expected docs links to be checked')
  assert.ok(Array.isArray(report.errors), 'errors must be an array')
  assert.deepEqual(report.errors, [], `docs-checker reported errors: ${JSON.stringify(report.errors)}`)
})

test('builder --list --json enumerates all 17 native Blood packages', () => {
  const result = runBinary('builder', ['--list', '--json'])
  assert.equal(result.status, 0, result.stderr || result.stdout)
  const packages = JSON.parse(result.stdout)
  assert.ok(Array.isArray(packages), 'builder --list --json must emit an array')
  for (const name of BINARIES) {
    const entry = packages.find(pkg => pkg.name === name)
    assert.ok(entry, `builder --list omitted ${name}`)
    assert.equal(entry.kind, 'native', `${name} should be listed as native`)
    assert.ok(Number.isInteger(entry.lines) && entry.lines > 0, `${name} should report positive line count`)
  }
  const names = packages.map(pkg => pkg.name)
  assert.deepEqual(names, [...names].sort(), 'builder --list should be sorted by package name')
})

test('studio-cli templates --json lists all built-in templates', () => {
  const result = runBinary('studio-cli', ['templates', '--json'])
  assert.equal(result.status, 0, result.stderr || result.stdout)
  const report = JSON.parse(result.stdout)
  assert.equal(report.ok, true)
  assert.equal(report.command, 'templates')
  assert.ok(report.count >= 5)
  const ids = report.templates.map(template => template.id)
  for (const expected of ['blank', 'daymark', 'focus', 'modern', 'notes']) {
    assert.ok(ids.includes(expected), `missing template ${expected}`)
  }
})

test('release-packager plan --target linux-x64 --json emits release bundle plan', () => {
  const result = runBinary('release-packager', ['plan', '--target', 'linux-x64', '--json'])
  assert.equal(result.status, 0, result.stderr || result.stdout)
  const plan = JSON.parse(result.stdout)
  assert.equal(plan.target, 'linux-x64')
  assert.equal(plan.os, 'linux')
  assert.equal(plan.arch, 'x64')
  assert.equal(plan.binary, 'web-sim')
  assert.ok(Array.isArray(plan.files) && plan.files.includes('web-sim'), 'plan files should include the binary')
  assert.match(plan.archivePath, /linux-x64\.zip$/)
})

test('jpeg-tool encode-solid -> inspect --json -> verify end-to-end pipeline', () => {
  withTemp(dir => {
    const jpg = join(dir, 'solid.jpg')
    const encoded = runBinary('jpeg-tool', ['encode-solid', '8', '6', '20', '120', '220', jpg, '--quality', '88'])
    assert.equal(encoded.status, 0, encoded.stderr || encoded.stdout)
    assert.ok(existsSync(jpg) && statSync(jpg).size > 0, 'encode-solid should create a non-empty JPEG')

    const inspected = runBinary('jpeg-tool', ['inspect', jpg, '--json'])
    assert.equal(inspected.status, 0, inspected.stderr || inspected.stdout)
    const info = JSON.parse(inspected.stdout)
    assert.equal(info.format, 'jpeg')
    assert.equal(info.valid, true)
    assert.equal(info.width, 8)
    assert.equal(info.height, 6)
    assert.equal(info.components, 3)

    const verified = runBinary('jpeg-tool', ['verify', jpg])
    assert.equal(verified.status, 0, verified.stderr || verified.stdout)
    assert.match(verified.stdout, /valid JPEG: 8x6 components=3/)
  })
})

test('scroll-bench analyze --json processes frame timings from stdin', () => {
  const trace = [16, 16, 16, 16, 25, 60]
  const result = runBinary('scroll-bench', ['analyze', '-', '--json'], {
    input: JSON.stringify(trace),
  })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  const report = JSON.parse(result.stdout)
  assert.equal(report.command, 'analyze')
  assert.equal(report.frames, trace.length)
  assert.equal(report.frameCount, trace.length)
  assert.equal(report.minMs, 16)
  assert.equal(report.maxMs, 60)
  assert.equal(report.medianMs, 16)
})

test('site-manifest manifest --json fingerprints a temporary static site', () => {
  withTemp(dir => {
    mkdirSync(join(dir, 'assets'), { recursive: true })
    const html = '<!doctype html><html><body>ok</body></html>\n'
    const css = 'body{color:#111}\n'
    const js = 'console.log("ok")\n'
    writeFileSync(join(dir, 'index.html'), html)
    writeFileSync(join(dir, 'styles.css'), css)
    writeFileSync(join(dir, 'assets', 'app.js'), js)

    const result = runBinary('site-manifest', ['manifest', dir, '--json'])
    assert.equal(result.status, 0, result.stderr || result.stdout)
    const manifest = JSON.parse(result.stdout)
    assert.equal(manifest.version, 1)
    assert.equal(manifest.directory, dir)
    assert.equal(manifest.totalFiles, 3)
    assert.deepEqual(manifest.files.map(file => file.path), ['assets/app.js', 'index.html', 'styles.css'])
    for (const file of manifest.files) {
      assert.ok(file.bytes > 0, `${file.path} should have positive byte size`)
      assert.match(file.sha256, /^[0-9a-f]{64}$/, `${file.path} should include a SHA-256 digest`)
    }
    assert.equal(manifest.categories.html, Buffer.byteLength(html))
    assert.equal(manifest.categories.css, Buffer.byteLength(css))
    assert.equal(manifest.categories.js, Buffer.byteLength(js))
  })
})

test('apk-prep exits non-zero with an error on invalid APK input', () => {
  withTemp(dir => {
    const bad = join(dir, 'invalid.apk')
    writeFileSync(bad, 'not a zip archive\n')
    const result = runBinary('apk-prep', [bad])
    assert.notEqual(result.status, 0, 'apk-prep must reject invalid APK files')
    assert.match(result.stderr, /invalid ZIP|archive/i)
    assert.equal(result.stdout, '')
  })
})

test('ipa-prep exits non-zero with an error on invalid IPA input', () => {
  withTemp(dir => {
    const bad = join(dir, 'invalid.ipa')
    writeFileSync(bad, 'not a zip archive\n')
    const result = runBinary('ipa-prep', [bad])
    assert.notEqual(result.status, 0, 'ipa-prep must reject invalid IPA files')
    assert.match(result.stderr, /invalid|unsupported ZIP|archive/i)
    assert.equal(result.stdout, '')
  })
})
