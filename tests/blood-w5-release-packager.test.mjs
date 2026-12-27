import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const binary = resolve(root, 'dist/blood/release-packager')
const pkgDir = resolve(root, 'blood/release-packager')
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))

const targets = [
  ['linux-x64', 'linux', 'x64', 'web-sim', 'web-sim-linux-x64.zip', './web-sim'],
  ['linux-arm64', 'linux', 'arm64', 'web-sim', 'web-sim-linux-arm64.zip', './web-sim'],
  ['darwin-x64', 'macos', 'x64', 'web-sim', 'web-sim-macos-x64.zip', './web-sim'],
  ['darwin-arm64', 'macos', 'arm64', 'web-sim', 'web-sim-macos-arm64.zip', './web-sim'],
  ['win-x64', 'windows', 'x64', 'web-sim.exe', 'web-sim-windows-x64.zip', '.\\web-sim.exe'],
  ['win-arm64', 'windows', 'arm64', 'web-sim.exe', 'web-sim-windows-arm64.zip', '.\\web-sim.exe'],
]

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
  const dir = mkdtempSync(join(tmpdir(), 'blood-release-packager-'))
  try {
    return fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function expectedStart(version, target, cmd) {
  return `Web Sim ${version}  •  ${target}

Extract this archive. Open a terminal in the extracted folder and run

  ${cmd}

Keep the terminal open while testing. Press Ctrl+C to stop.
Use a recent Chromium browser and only run builds you trust.
If the browser does not open, follow the printed loopback URL.

To test your own build, drop an APK or unencrypted ARM64 iOS device build
into the page. You can also pass the local path when starting Web Sim.

  ${cmd} "My App.apk"

In a second terminal, list browser tabs, inspect the app or take a screenshot.

  ${cmd} sessions
  ${cmd} inspect
  ${cmd} screenshot screen.png
  ${cmd} --help

Use the absolute executable path with arguments mcp and --serve for a
stdio MCP client. It will reuse an existing instance or start its own.

Guides and current compatibility
https://github.com/nearbycoder/web-sim/blob/v${version}/docs/desktop.md

Example apps, checksums and corresponding Unicorn.js source
https://github.com/nearbycoder/web-sim/releases/tag/v${version}

The executable includes the license texts. Run ${cmd} licenses to print them.
`
}

test('native Blood release-packager binary exists and source is zero-unsafe', () => {
  assert.ok(existsSync(binary), 'run node scripts/compile-blood.mjs release-packager first')
  const info = statSync(binary)
  assert.ok(info.isFile() && info.size > 0)
  for (const file of ['package.blood', 'src/main.blood', 'src/lib_tests.blood']) {
    assert.ok(existsSync(join(pkgDir, file)), `missing ${file}`)
  }
  const files = ['src/main.blood', 'src/lib_tests.blood']
  const combined = files.map(file => readFileSync(join(pkgDir, file), 'utf8')).join('\n')
  assert.doesNotMatch(combined, /std\.Unsafe|@unsafe|\bextern\b/)
  assert.doesNotMatch(combined, /\blet\s+mut\b|\bstatic\b/)
  assert.match(combined, /@overflow\(wrap\)/)
  assert.match(combined, /fn sha256_digest/)
  assert.ok(!/child_process|spawnSync|execFile|sha256sum|shasum/.test(combined), 'hashing must stay pure Blood')
})

test('plan --target emits exact release metadata for every target', () => {
  for (const [target, os, arch, executable, archive, cmd] of targets) {
    const result = run(['plan', '--target', target, '--json'])
    assert.equal(result.status, 0, result.stderr || result.stdout)
    assert.equal(result.stderr, '')
    const data = JSON.parse(result.stdout)
    assert.equal(data.version, pkg.version)
    assert.equal(data.target, target)
    assert.equal(data.os, os)
    assert.equal(data.arch, arch)
    assert.equal(data.executable, executable)
    assert.equal(data.command, cmd)
    assert.equal(data.archive, archive)
    assert.equal(data.output, `dist/v${pkg.version}`)
    assert.deepEqual(data.files, [executable, 'LICENSE', 'THIRD-PARTY-NOTICES.txt', 'START-HERE.txt'])
    assert.deepEqual(data.artifacts, [archive, 'THIRD-PARTY-NOTICES.txt', 'SHA256SUMS'])
    assert.deepEqual(data.entries.map(entry => entry.name), data.files)
    assert.equal(data.entries[0].mode, '0100755')
    assert.equal(data.entries[1].mode, '0100644')
    assert.equal(data.entries[0].mtime, '2026-01-01T00:00:00.000Z')
    assert.equal(data.startHere, expectedStart(pkg.version, target, cmd))
    assert.deepEqual(data.bundle.staticFiles, ['auth/return.html', 'index.html', 'ios.wasm', 'lzfse.wasm', 'mark.svg'])
    assert.ok(data.bundle.assets.includes('public/ui/unicorn_aarch64.js'))
    assert.deepEqual(data.examples.files, [
      'Tally.ipa', 'Daylight.ipa', 'Tally.apk', 'FocusDial.apk',
      'LocalAlerts.apk', 'TouchLab.apk', 'LICENSE', 'README.txt',
    ])
    assert.equal(data.sourceArchive, 'unicorn-js-2.1.4-source.tar.gz')

    const text = run(['plan', '--target', target])
    assert.equal(text.status, 0, text.stderr || text.stdout)
    assert.match(text.stdout, new RegExp(`archive: ${archive.replaceAll('.', '\\.')}`))
    assert.match(text.stdout, new RegExp(`executable: ${executable.replaceAll('.', '\\.')}`))
    assert.ok(text.stdout.includes(`  ${executable}\n`))
    assert.ok(text.stdout.includes(`  ${archive}\n`))
    assert.ok(text.stdout.includes('START-HERE.txt'))
  }
})

test('plan accepts friendly target aliases, custom output and reads cwd version', () => {
  const alias = run(['plan', '--target', 'macos-arm64', '--json'])
  assert.equal(alias.status, 0, alias.stderr || alias.stdout)
  assert.equal(JSON.parse(alias.stdout).target, 'darwin-arm64')

  withTemp(dir => {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'web-sim', version: '9.8.7' }, null, 2))
    const result = run(['plan', '--target', 'linux-arm64', '--json', '--out', 'dist/custom'], { cwd: dir })
    assert.equal(result.status, 0, result.stderr || result.stdout)
    const data = JSON.parse(result.stdout)
    assert.equal(data.version, '9.8.7')
    assert.equal(data.output, 'dist/custom')
    assert.ok(data.startHere.includes('Web Sim 9.8.7  •  linux-arm64'))
  })

  const missing = run(['plan'])
  assert.equal(missing.status, 2)
  assert.match(missing.stderr, /--target/)
  const bad = run(['plan', '--target', 'bsd-x64', '--json'])
  assert.equal(bad.status, 2)
  assert.match(bad.stderr, /Unsupported release target: bsd-x64/)
})

test('launcher generates working platform wrappers', () => {
  assert.equal(run(['launcher', '--os', 'linux', '--name', 'web-sim']).stdout,
    '#!/bin/sh\nexec "$(dirname "$0")/web-sim" "$@"\n')
  assert.equal(run(['launcher', '--os', 'macos', '--name', 'My Sim']).stdout,
    '#!/bin/sh\nexec "$(dirname "$0")/My Sim" "$@"\n')
  assert.equal(run(['launcher', '--os', 'windows', '--name', 'web-sim']).stdout,
    '@echo off\n"%~dp0web-sim.exe" %*\n')
  assert.equal(run(['launcher', '--os', 'windows', '--name', 'tool.exe']).stdout,
    '@echo off\n"%~dp0tool.exe" %*\n')

  withTemp(dir => {
    const target = join(dir, 'web-sim')
    writeFileSync(target, '#!/bin/sh\nprintf "%s\\n" "$@"\n')
    chmodSync(target, 0o755)
    const launcher = join(dir, 'launch')
    writeFileSync(launcher, run(['launcher', '--os', 'linux', '--name', 'web-sim']).stdout)
    chmodSync(launcher, 0o755)
    const result = spawnSync(launcher, ['serve', '--port', '4400', 'two words'], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout, 'serve\n--port\n4400\ntwo words\n')
  })

  assert.equal(run(['launcher', '--os', 'linux']).status, 2)
  assert.equal(run(['launcher', '--name', 'web-sim']).status, 2)
  const badOs = run(['launcher', '--os', 'beos', '--name', 'web-sim'])
  assert.equal(badOs.status, 2)
  assert.match(badOs.stderr, /Unsupported launcher OS: beos/)
})

test('checksums emits sorted SHA-256 manifests for pure-Blood hash vectors', () => {
  withTemp(dir => {
    const fixtures = new Map([
      ['empty.bin', Buffer.alloc(0)],
      ['abc.txt', Buffer.from('abc')],
      ['hello.txt', Buffer.from('hello world')],
      ['pattern-55.bin', Buffer.from(Array.from({ length: 55 }, (_, i) => (i * 37) & 255))],
      ['pattern-56.bin', Buffer.from(Array.from({ length: 56 }, (_, i) => (i * 37) & 255))],
      ['pattern-64.bin', Buffer.from(Array.from({ length: 64 }, (_, i) => (i * 37) & 255))],
      ['pattern-1000.bin', Buffer.from(Array.from({ length: 1000 }, (_, i) => (i * 19 + 7) & 255))],
    ])
    for (const [name, bytes] of fixtures) writeFileSync(join(dir, name), bytes)
    writeFileSync(join(dir, 'SHA256SUMS'), 'stale manifest must not checksum itself\n')
    writeFileSync(join(dir, '.hidden'), 'hidden build state\n')
    mkdirSync(join(dir, 'nested'))
    writeFileSync(join(dir, 'nested', 'ignored.bin'), 'nested file\n')

    const names = [...fixtures.keys()].sort()
    const expected = names
      .map(name => `${createHash('sha256').update(fixtures.get(name)).digest('hex')}  ${name}\n`)
      .join('')

    const result = run(['checksums', dir])
    assert.equal(result.status, 0, result.stderr || result.stdout)
    assert.equal(result.stderr, '')
    assert.equal(result.stdout, expected)

    const json = run(['checksums', dir, '--json'])
    assert.equal(json.status, 0, json.stderr || json.stdout)
    const data = JSON.parse(json.stdout)
    assert.equal(data.dir, dir)
    assert.equal(data.count, fixtures.size)
    assert.deepEqual(data.files.map(item => item.name), names)
    for (const item of data.files) {
      const digest = createHash('sha256').update(fixtures.get(item.name)).digest('hex')
      assert.equal(item.sha256, digest)
      assert.equal(item.digest, digest)
      assert.equal(item.size, fixtures.get(item.name).length)
      assert.equal(item.bytes, fixtures.get(item.name).length)
      assert.equal(data.checksums[item.name], digest)
    }
    assert.equal(data.manifest, expected)
  })
})

test('checksums handles empty directories and rejects missing paths', () => {
  withTemp(dir => {
    const empty = run(['checksums', dir])
    assert.equal(empty.status, 0, empty.stderr || empty.stdout)
    assert.equal(empty.stdout, '')
    const emptyJson = run(['checksums', dir, '--json'])
    assert.equal(emptyJson.status, 0, emptyJson.stderr || emptyJson.stdout)
    assert.deepEqual(JSON.parse(emptyJson.stdout).files, [])
    assert.equal(JSON.parse(emptyJson.stdout).count, 0)

    const file = join(dir, 'file.txt')
    writeFileSync(file, 'not a directory')
    const notDir = run(['checksums', file])
    assert.equal(notDir.status, 1)
    assert.match(notDir.stderr, /Cannot read directory/)
    const missing = run(['checksums', join(dir, 'missing')])
    assert.equal(missing.status, 1)
    assert.match(missing.stderr, /Cannot read directory/)
    assert.equal(run(['checksums']).status, 2)
  })
})

test('help, version and unknown commands are handled cleanly', () => {
  const help = run(['--help'])
  assert.equal(help.status, 0)
  assert.match(help.stdout, /plan --target <os-arch>/)
  assert.match(help.stdout, /launcher --os <linux\|macos\|windows>/)
  assert.match(help.stdout, /checksums <dir>/)
  const version = run(['--version'])
  assert.equal(version.status, 0)
  assert.equal(version.stdout.trim(), pkg.version)
  const unknown = run(['nope'])
  assert.equal(unknown.status, 2)
  assert.match(unknown.stderr, /Unknown command: nope/)
})
