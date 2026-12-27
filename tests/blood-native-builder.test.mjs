import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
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
import test, { before } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const binary = resolve(root, 'dist/blood/builder')
const compileScript = resolve(root, 'scripts/compile-blood.mjs')

before(() => {
  if (existsSync(binary)) return
  const built = spawnSync(process.execPath, [compileScript, 'builder'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 180000,
  })
  assert.equal(built.status, 0, built.stderr || built.stdout)
  assert.ok(existsSync(binary), 'native builder binary was not produced')
})

function runBuilder(args, options = {}) {
  return spawnSync(binary, args, {
    cwd: options.cwd ?? root,
    encoding: 'utf8',
    timeout: options.timeout ?? 120000,
    env: options.env ?? process.env,
  })
}

function countBloodLines(dir) {
  let total = 0
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) total += countBloodLines(path)
    else if (entry.isFile() && entry.name.endsWith('.blood')) {
      const text = readFileSync(path, 'utf8')
      for (const byte of Buffer.from(text, 'utf8')) if (byte === 10) total++
    }
  }
  return total
}

function leb(value) {
  const bytes = []
  let n = value >>> 0
  do {
    let byte = n & 0x7f
    n >>>= 7
    if (n !== 0) byte |= 0x80
    bytes.push(byte)
  } while (n !== 0)
  return bytes
}

function utf8Name(text) {
  const data = Buffer.from(text, 'utf8')
  return [...leb(data.length), ...data]
}

function section(id, payload) {
  return [id, ...leb(payload.length), ...payload]
}

function syntheticWasm({ version = 1, imports = [], exports = [] } = {}) {
  const bytes = [0x00, 0x61, 0x73, 0x6d, version & 0xff, 0, 0, 0]
  if (imports.length > 0) {
    const payload = [...leb(imports.length)]
    for (const item of imports) {
      payload.push(...utf8Name(item.module), ...utf8Name(item.field), item.kind ?? 0, ...leb(item.typeIndex ?? 0))
    }
    bytes.push(...section(2, payload))
  }
  if (exports.length > 0) {
    const payload = [...leb(exports.length)]
    for (const item of exports) {
      payload.push(...utf8Name(item.name), item.kind ?? 0, ...leb(item.index ?? 0))
    }
    bytes.push(...section(7, payload))
  }
  return Buffer.from(bytes)
}

const FAKE_COMPILER = `#!/usr/bin/env node
import { writeFileSync } from 'node:fs'
const args = process.argv.slice(2)
const at = args.indexOf('-o')
if (at < 0 || at + 1 >= args.length) process.exit(2)
const bytes = Buffer.from(process.env.FAKE_WASM_B64 ?? '', 'base64')
writeFileSync(args[at + 1], bytes)
`

function makeSyntheticRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'blood-builder-'))
  const fake = join(dir, 'fake-blood.mjs')
  writeFileSync(fake, FAKE_COMPILER)
  chmodSync(fake, 0o755)
  return { dir, fake }
}

function writeFakePackage(repo, name, abi, source = `namespace ${name.replace(/-/g, '_')};\n`) {
  const pkg = join(repo.dir, 'blood', name)
  mkdirSync(join(pkg, 'src'), { recursive: true })
  writeFileSync(join(pkg, 'package.blood'), `Package {\n    name: "${name}"\n}\n`)
  writeFileSync(join(pkg, 'abi.json'), `${JSON.stringify(abi, null, 2)}\n`)
  writeFileSync(join(pkg, 'src', 'lib.blood'), source)
}

function runFake(repo, args, wasmBytes) {
  return runBuilder(args, {
    cwd: repo.dir,
    env: { ...process.env, BLOOD_BIN: repo.fake, FAKE_WASM_B64: wasmBytes.toString('base64') },
  })
}

test('native Blood builder --list reports sorted packages with kind and source line counts', () => {
  const result = runBuilder(['--list'], { timeout: 60000 })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  assert.equal(result.stderr, '')
  const lines = result.stdout.trim().split('\n').filter(Boolean)
  assert.ok(lines.length > 40, `expected all Blood packages, got ${lines.length}`)

  const names = lines.map(line => {
    const match = line.match(/^(wasm|native) ([a-z][a-z0-9_-]*) (\d+) lines$/)
    assert.ok(match, `unexpected --list line: ${line}`)
    return { kind: match[1], name: match[2], lines: Number(match[3]) }
  })
  const sorted = names.map(entry => entry.name)
  assert.deepEqual(sorted, [...sorted].sort(), '--list must be sorted by package name')

  for (const expected of [
    { name: 'storage', kind: 'wasm' },
    { name: 'paint', kind: 'wasm' },
    { name: 'docs-checker', kind: 'native' },
    { name: 'builder', kind: 'native' },
  ]) {
    const entry = names.find(item => item.name === expected.name)
    assert.ok(entry, `missing package ${expected.name}`)
    assert.equal(entry.kind, expected.kind)
    assert.equal(entry.lines, countBloodLines(join(root, 'blood', expected.name)))
    assert.ok(entry.lines > 0)
  }

  const filtered = runBuilder(['--list', 'storage', 'docs-checker'], { timeout: 30000 })
  assert.equal(filtered.status, 0, filtered.stderr || filtered.stdout)
  assert.match(filtered.stdout, /^wasm storage \d+ lines$/m)
  assert.match(filtered.stdout, /^native docs-checker \d+ lines$/m)
  assert.doesNotMatch(filtered.stdout, /\bpaint\b/)
})

test('native Blood builder --check matches existing runtime/wasm wrappers byte-for-byte without writing', () => {
  const names = ['storage', 'fileprompt', 'paint']
  const beforeState = new Map(names.map(name => {
    const file = resolve(root, 'runtime/wasm', `${name}.mjs`)
    return [name, { content: readFileSync(file, 'utf8'), mtimeMs: statSync(file).mtimeMs }]
  }))

  const result = runBuilder(['--check', ...names], { timeout: 120000 })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  assert.equal(result.stderr, '')
  assert.match(result.stdout, /^blood\(wasm\) storage · \d+ Wasm bytes, 0 host imports$/m)
  assert.match(result.stdout, /^blood\(wasm\) fileprompt · \d+ Wasm bytes, 0 host imports$/m)
  assert.match(result.stdout, /^blood\(wasm\) paint · \d+ Wasm bytes, 11 host imports$/m)

  for (const name of names) {
    const file = resolve(root, 'runtime/wasm', `${name}.mjs`)
    assert.equal(readFileSync(file, 'utf8'), beforeState.get(name).content, `${name} wrapper changed in --check mode`)
    assert.equal(statSync(file).mtimeMs, beforeState.get(name).mtimeMs, `${name} wrapper was rewritten in --check mode`)
  }
  const workDir = resolve(root, '.work')
  if (existsSync(workDir)) {
    const leftovers = readdirSync(workDir).filter(entry => /^blood-(storage|fileprompt|paint)\./.test(entry))
    assert.deepEqual(leftovers, [], 'temporary Wasm files must be removed')
  }
})

test('native Blood builder compiles a package with a declared env import and detects stale --check output', () => {
  const dir = mkdtempSync(join(tmpdir(), 'blood-builder-real-'))
  try {
    const name = 'okimport'
    const pkg = join(dir, 'blood', name)
    mkdirSync(join(pkg, 'src'), { recursive: true })
    writeFileSync(join(pkg, 'package.blood'), `Package {
    name: "${name}"
    ffi: Ffi {
        symbols: ["*"]
        common: Link { ld_flags: ["--allow-undefined", "--export-memory"] }
    }
}
`)
    writeFileSync(join(pkg, 'abi.json'), `${JSON.stringify({
      name,
      ws: null,
      imports: [{ name: 'host_value', params: ['u64'], ret: 'u64' }],
      exports: [{ name: 'get_value', params: ['u64'], ret: 'u64' }],
    }, null, 2)}\n`)
    writeFileSync(join(pkg, 'src', 'lib.blood'), `namespace okimport;

extern service Host {
    fn host_value(x: u64) -> u64 = "host_value";
}

@export("get_value")
pub fn get_value(x: u64) -> u64 needs { Host } {
    Host.host_value(x) + 1u64
}
`)

    const built = runBuilder([name], { cwd: dir, timeout: 120000 })
    assert.equal(built.status, 0, built.stderr || built.stdout)
    assert.match(built.stdout, /^blood\(wasm\) okimport · \d+ Wasm bytes, 1 host imports$/m)
    assert.equal(built.stderr, '')

    const outFile = join(dir, 'runtime', 'wasm', `${name}.mjs`)
    const generated = readFileSync(outFile, 'utf8')
    assert.ok(generated.startsWith('// Generated from blood/okimport/ by scripts/compile-blood.mjs.\nimport { bloodModule } from \'../blood-host.mjs\'\nexport default bloodModule(\''))
    assert.ok(generated.endsWith('\n'))
    const match = generated.match(/^\/\/ Generated from blood\/okimport\/ by scripts\/compile-blood\.mjs\.\nimport \{ bloodModule \} from '\.\.\/blood-host\.mjs'\nexport default bloodModule\('([A-Za-z0-9+/=]+)', (\{.*\})\)\n$/)
    assert.ok(match, 'wrapper format must match scripts/compile-blood.mjs')
    const module = new WebAssembly.Module(Buffer.from(match[1], 'base64'))
    assert.deepEqual(WebAssembly.Module.imports(module).map(item => [item.module, item.name]), [['env', 'host_value']])
    assert.ok(WebAssembly.Module.exports(module).some(item => item.kind === 'function' && item.name === 'get_value'))
    assert.deepEqual(JSON.parse(match[2]), JSON.parse(readFileSync(join(pkg, 'abi.json'), 'utf8')))

    const checked = runBuilder(['--check', name], { cwd: dir, timeout: 120000 })
    assert.equal(checked.status, 0, checked.stderr || checked.stdout)
    assert.match(checked.stdout, /^blood\(wasm\) okimport · \d+ Wasm bytes, 1 host imports$/m)

    writeFileSync(outFile, 'stale wrapper\n')
    const stale = runBuilder(['--check', name], { cwd: dir, timeout: 120000 })
    assert.notEqual(stale.status, 0)
    assert.match(stale.stderr, /^Stale Blood Wasm module okimport$/m)
    assert.equal(readFileSync(outFile, 'utf8'), 'stale wrapper\n', '--check must not overwrite stale output')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('native Blood builder parses synthetic Wasm sections and rejects import/export/malformed binaries', () => {
  const repo = makeSyntheticRepo()
  try {
    const baseAbi = {
      name: 'pkg',
      ws: null,
      imports: [],
      exports: [],
    }

    writeFakePackage(repo, 'undeclared', {
      ...baseAbi,
      name: 'undeclared',
      exports: [{ name: 'f', params: [], ret: 'u64' }],
    })
    const undeclared = runFake(
      repo,
      ['undeclared'],
      syntheticWasm({
        imports: [{ module: 'env', field: 'secret' }],
        exports: [{ name: 'f' }],
      }),
    )
    assert.equal(undeclared.status, 1)
    assert.match(undeclared.stderr, /^Blood module undeclared imports undeclared host symbol "secret"$/m)
    assert.ok(!existsSync(join(repo.dir, 'runtime/wasm/undeclared.mjs')))

    writeFakePackage(repo, 'nonenv', {
      ...baseAbi,
      name: 'nonenv',
      imports: [{ name: 'host_value', params: [], ret: 'u64' }],
    })
    const nonenv = runFake(
      repo,
      ['nonenv'],
      syntheticWasm({ imports: [{ module: 'other', field: 'host_value' }] }),
    )
    assert.equal(nonenv.status, 1)
    assert.match(nonenv.stderr, /^Blood module nonenv may only import from "env"$/m)
    assert.ok(!existsSync(join(repo.dir, 'runtime/wasm/nonenv.mjs')))

    writeFakePackage(repo, 'missingexport', {
      ...baseAbi,
      name: 'missingexport',
      exports: [
        { name: 'present', params: [], ret: 'u64' },
        { name: 'missing', params: [], ret: 'u64' },
      ],
    })
    const missing = runFake(
      repo,
      ['missingexport'],
      syntheticWasm({ exports: [{ name: 'present' }] }),
    )
    assert.equal(missing.status, 1)
    assert.match(missing.stderr, /^Blood module missingexport is missing declared export "missing"$/m)
    assert.ok(!existsSync(join(repo.dir, 'runtime/wasm/missingexport.mjs')))

    writeFakePackage(repo, 'memoryexport', {
      ...baseAbi,
      name: 'memoryexport',
      exports: [{ name: 'memory', params: [], ret: 'unit' }],
    })
    const memoryExport = runFake(
      repo,
      ['memoryexport'],
      syntheticWasm({ exports: [{ name: 'memory', kind: 2, index: 0 }] }),
    )
    assert.equal(memoryExport.status, 1)
    assert.match(memoryExport.stderr, /^Blood module memoryexport is missing declared export "memory"$/m)

    writeFakePackage(repo, 'badmagic', { ...baseAbi, name: 'badmagic' })
    const badMagic = runFake(repo, ['badmagic'], Buffer.from([1, 2, 3, 4, 1, 0, 0, 0]))
    assert.equal(badMagic.status, 1)
    assert.match(badMagic.stderr, /Invalid WebAssembly binary: bad magic/)

    writeFakePackage(repo, 'badversion', { ...baseAbi, name: 'badversion' })
    const badVersion = runFake(repo, ['badversion'], syntheticWasm({ version: 2 }))
    assert.equal(badVersion.status, 1)
    assert.match(badVersion.stderr, /Unsupported WebAssembly binary version/)

    writeFakePackage(repo, 'truncated', { ...baseAbi, name: 'truncated' })
    const truncated = runFake(
      repo,
      ['truncated'],
      Buffer.from([0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 2, 0x80]),
    )
    assert.equal(truncated.status, 1)
    assert.match(truncated.stderr, /Truncated LEB128 value in WebAssembly binary/)

    const workDir = join(repo.dir, '.work')
    if (existsSync(workDir)) {
      const leftovers = readdirSync(workDir).filter(entry => entry.endsWith('.wasm'))
      assert.deepEqual(leftovers, [], 'failed builds must clean up temporary Wasm files')
    }
  } finally {
    rmSync(repo.dir, { recursive: true, force: true })
  }
})

test('native Blood builder writes exact synthetic wrapper bytes and validates declared exports', () => {
  const repo = makeSyntheticRepo()
  try {
    const abi = {
      name: 'synthetic',
      ws: null,
      imports: [{ name: 'host_value', params: ['u64'], ret: 'u64' }],
      exports: [
        { name: 'f', params: [], ret: 'u64' },
        { name: 'renamed', wasm: 'f_wasm', params: [], ret: 'unit' },
      ],
    }
    writeFakePackage(repo, 'synthetic', abi)
    const wasm = syntheticWasm({
      imports: [{ module: 'env', field: 'host_value' }],
      exports: [
        { name: 'f', kind: 0, index: 0 },
        { name: 'f_wasm', kind: 0, index: 1 },
        { name: 'memory', kind: 2, index: 0 },
      ],
    })
    const result = runFake(repo, ['synthetic'], wasm)
    assert.equal(result.status, 0, result.stderr || result.stdout)
    assert.match(result.stdout, /^blood\(wasm\) synthetic · \d+ Wasm bytes, 1 host imports$/m)

    const outFile = join(repo.dir, 'runtime', 'wasm', 'synthetic.mjs')
    const expected = `// Generated from blood/synthetic/ by scripts/compile-blood.mjs.\n` +
      `import { bloodModule } from '../blood-host.mjs'\n` +
      `export default bloodModule('${wasm.toString('base64')}', ${JSON.stringify(abi)})\n`
    assert.equal(readFileSync(outFile, 'utf8'), expected)

    const checked = runFake(repo, ['--check', 'synthetic'], wasm)
    assert.equal(checked.status, 0, checked.stderr || checked.stdout)

    const staleWasm = syntheticWasm({
      imports: [{ module: 'env', field: 'host_value' }],
      exports: [{ name: 'f', kind: 0, index: 0 }],
    })
    const missingRenamed = runFake(repo, ['--check', 'synthetic'], staleWasm)
    assert.equal(missingRenamed.status, 1)
    assert.match(missingRenamed.stderr, /^Blood module synthetic is missing declared export "f_wasm"$/m)
  } finally {
    rmSync(repo.dir, { recursive: true, force: true })
  }
})
