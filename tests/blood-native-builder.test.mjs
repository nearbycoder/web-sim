import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  cpSync,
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
import { brotliCompressSync, gzipSync } from 'node:zlib'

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

function syntheticWasm({ version = 1, imports = [], exports = [], customSections = [] } = {}) {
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
  for (const item of customSections) {
    bytes.push(...section(0, [...utf8Name(item.name), ...(item.bytes ?? [])]))
  }
  return Buffer.from(bytes)
}

function validWasm({ customSections = [] } = {}) {
  const bytes = [0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0]
  bytes.push(...section(1, [1, 0x60, 0, 1, 0x7f]))
  bytes.push(...section(3, [1, 0]))
  bytes.push(...section(7, [1, ...utf8Name('f'), 0, 0]))
  bytes.push(...section(10, [1, 4, 0, 0x41, 0, 0x0b]))
  for (const item of customSections) {
    bytes.push(...section(0, [...utf8Name(item.name), ...(item.bytes ?? [])]))
  }
  return Buffer.from(bytes)
}

const FAKE_COMPILER = `#!/usr/bin/env node
import { writeFileSync } from 'node:fs'
const args = process.argv.slice(2)
const log = process.env.FAKE_ARGS_PATH
if (log) writeFileSync(log, JSON.stringify(args))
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

function runFake(repo, args, wasmBytes, extraEnv = {}) {
  return runBuilder(args, {
    cwd: repo.dir,
    env: { ...process.env, BLOOD_BIN: repo.fake, FAKE_WASM_B64: wasmBytes.toString('base64'), ...extraEnv },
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

test('native Blood builder matches scripts/compile-blood.mjs byte-for-byte and --check does not write', () => {
  const dir = mkdtempSync(join(tmpdir(), 'blood-builder-parity-'))
  try {
    const pkg = join(dir, 'blood', 'storage')
    mkdirSync(join(pkg, 'src'), { recursive: true })
    copyFileSync(join(root, 'blood/storage/package.blood'), join(pkg, 'package.blood'))
    copyFileSync(join(root, 'blood/storage/abi.json'), join(pkg, 'abi.json'))
    cpSync(join(root, 'blood/storage/src'), join(pkg, 'src'), { recursive: true })
    mkdirSync(join(dir, 'scripts'), { recursive: true })
    copyFileSync(compileScript, join(dir, 'scripts/compile-blood.mjs'))

    const compiled = spawnSync(process.execPath, ['scripts/compile-blood.mjs', 'storage'], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 180000,
    })
    assert.equal(compiled.status, 0, compiled.stderr || compiled.stdout)
    const outFile = join(dir, 'runtime', 'wasm', 'storage.mjs')
    const expected = readFileSync(outFile, 'utf8')
    rmSync(join(dir, 'runtime'), { recursive: true, force: true })

    const built = runBuilder(['storage'], { cwd: dir, timeout: 120000 })
    assert.equal(built.status, 0, built.stderr || built.stdout)
    assert.equal(built.stderr, '')
    assert.match(built.stdout, /^blood\(wasm\) storage · \d+ Wasm bytes, 0 host imports$/m)
    assert.equal(readFileSync(outFile, 'utf8'), expected, 'builder and compile-blood wrappers must match byte-for-byte')

    const beforeMtime = statSync(outFile).mtimeMs
    const checked = runBuilder(['--check', 'storage'], { cwd: dir, timeout: 120000 })
    assert.equal(checked.status, 0, checked.stderr || checked.stdout)
    assert.equal(checked.stderr, '')
    assert.match(checked.stdout, /^blood\(wasm\) storage · \d+ Wasm bytes, 0 host imports$/m)
    assert.equal(readFileSync(outFile, 'utf8'), expected, 'storage wrapper changed in --check mode')
    assert.equal(statSync(outFile).mtimeMs, beforeMtime, 'storage wrapper was rewritten in --check mode')

    const workDir = join(dir, '.work')
    if (existsSync(workDir)) {
      const leftovers = readdirSync(workDir).filter(entry => /^blood-storage\./.test(entry))
      assert.deepEqual(leftovers, [], 'temporary Wasm files must be removed')
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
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

test('native Blood builder honors abi.opt and --opt override and strips non-essential custom sections', () => {
  const repo = makeSyntheticRepo()
  try {
    const abi = {
      name: 'opted',
      ws: null,
      opt: 'z',
      imports: [],
      exports: [{ name: 'f', params: [], ret: 'u64' }],
    }
    writeFakePackage(repo, 'opted', abi)
    const stripped = validWasm({ customSections: [{ name: 'keep', bytes: [6, 7] }] })
    const withCustom = validWasm({
      customSections: [
        { name: 'name', bytes: [1, 2, 3] },
        { name: 'producers', bytes: [4] },
        { name: 'target_features', bytes: [5] },
        { name: 'keep', bytes: [6, 7] },
      ],
    })
    const argsPath = join(repo.dir, 'args.json')
    const built = runFake(repo, ['opted'], withCustom, { FAKE_ARGS_PATH: argsPath })
    assert.equal(built.status, 0, built.stderr || built.stdout)
    assert.equal(built.stderr, '')
    const args = JSON.parse(readFileSync(argsPath, 'utf8'))
    assert.equal(args[args.indexOf('--opt') + 1], 'z')
    const outFile = join(repo.dir, 'runtime', 'wasm', 'opted.mjs')
    const expected = `// Generated from blood/opted/ by scripts/compile-blood.mjs.\n` +
      `import { bloodModule } from '../blood-host.mjs'\n` +
      `export default bloodModule('${stripped.toString('base64')}', ${JSON.stringify(abi)})\n`
    assert.equal(readFileSync(outFile, 'utf8'), expected)

    const overridden = runFake(repo, ['--opt=2', 'opted'], withCustom, { FAKE_ARGS_PATH: argsPath })
    assert.equal(overridden.status, 0, overridden.stderr || overridden.stdout)
    const overrideArgs = JSON.parse(readFileSync(argsPath, 'utf8'))
    assert.equal(overrideArgs[overrideArgs.indexOf('--opt') + 1], '2')

    const defaultAbi = { name: 'defaulted', ws: null, imports: [], exports: [{ name: 'f', params: [], ret: 'u64' }] }
    writeFakePackage(repo, 'defaulted', defaultAbi)
    const defaulted = runFake(repo, ['defaulted'], validWasm(), { FAKE_ARGS_PATH: argsPath })
    assert.equal(defaulted.status, 0, defaulted.stderr || defaulted.stdout)
    const defaultArgs = JSON.parse(readFileSync(argsPath, 'utf8'))
    assert.equal(defaultArgs[defaultArgs.indexOf('--opt') + 1], 's')

    const invalid = runFake(repo, ['--opt=9', 'opted'], withCustom)
    assert.notEqual(invalid.status, 0)
    assert.match(invalid.stderr, /Invalid Blood optimization level/)
  } finally {
    rmSync(repo.dir, { recursive: true, force: true })
  }
})

test('native Blood builder --size-report prints raw, gzip, brotli, imports and totals', () => {
  const repo = makeSyntheticRepo()
  try {
    const abi = { name: 'sizepkg', ws: null, imports: [], exports: [{ name: 'f', params: [], ret: 'u64' }] }
    writeFakePackage(repo, 'sizepkg', abi)
    const stripped = validWasm({ customSections: [{ name: 'keep', bytes: [1] }] })
    const withCustom = validWasm({
      customSections: [
        { name: 'name', bytes: [1, 2, 3] },
        { name: 'producers', bytes: [4] },
        { name: 'target_features', bytes: [5] },
        { name: 'keep', bytes: [1] },
      ],
    })
    const result = runFake(repo, ['--size-report', 'sizepkg'], withCustom)
    assert.equal(result.status, 0, result.stderr || result.stdout)
    assert.equal(result.stderr, '')
    const gzip = gzipSync(stripped).length
    const brotli = brotliCompressSync(stripped).length
    const lines = [
      `blood(wasm) sizepkg · ${stripped.length} Wasm bytes, 0 host imports`,
      `size(wasm) sizepkg · raw ${stripped.length} bytes, gzip ${gzip} bytes, brotli ${brotli} bytes, 0 host imports`,
      `size(wasm) total · raw ${stripped.length} bytes, gzip ${gzip} bytes, brotli ${brotli} bytes, 0 host imports`,
    ]
    assert.equal(result.stdout, lines.join('\n') + '\n')
    const outFile = join(repo.dir, 'runtime', 'wasm', 'sizepkg.mjs')
    const expected = `// Generated from blood/sizepkg/ by scripts/compile-blood.mjs.\n` +
      `import { bloodModule } from '../blood-host.mjs'\n` +
      `export default bloodModule('${stripped.toString('base64')}', ${JSON.stringify(abi)})\n`
    assert.equal(readFileSync(outFile, 'utf8'), expected)
  } finally {
    rmSync(repo.dir, { recursive: true, force: true })
  }
})

test('scripts/compile-blood.mjs honors opt, custom stripping, --jobs, --size-report and --check', () => {
  const repo = makeSyntheticRepo()
  try {
    const scriptDir = join(repo.dir, 'scripts')
    mkdirSync(scriptDir, { recursive: true })
    const script = join(scriptDir, 'compile-blood.mjs')
    copyFileSync(compileScript, script)
    const abiA = { name: 'alpha', ws: null, opt: 'z', imports: [], exports: [{ name: 'f', params: [], ret: 'u64' }] }
    const abiB = { name: 'beta', ws: null, imports: [], exports: [{ name: 'f', params: [], ret: 'u64' }] }
    writeFakePackage(repo, 'alpha', abiA)
    writeFakePackage(repo, 'beta', abiB)
    const stripped = validWasm({ customSections: [{ name: 'keep', bytes: [9] }] })
    const withCustom = validWasm({
      customSections: [
        { name: 'name', bytes: [1, 2, 3] },
        { name: 'producers', bytes: [4] },
        { name: 'target_features', bytes: [5] },
        { name: 'keep', bytes: [9] },
      ],
    })
    const env = { ...process.env, BLOOD_BIN: repo.fake, FAKE_WASM_B64: withCustom.toString('base64') }
    const run = (args, extraEnv = {}) => spawnSync(process.execPath, [script, ...args], {
      cwd: repo.dir,
      encoding: 'utf8',
      timeout: 120000,
      env: { ...env, ...extraEnv },
    })

    assert.equal(new WebAssembly.Instance(new WebAssembly.Module(withCustom)).exports.f(), 0)
    const built = run(['--jobs=2', '--size-report', 'alpha', 'beta'])
    assert.equal(built.status, 0, built.stderr || built.stdout)
    assert.equal(built.stderr, '')
    const gzip = gzipSync(stripped).length
    const brotli = brotliCompressSync(stripped).length
    assert.equal(built.stdout, [
      `blood(wasm) alpha · ${stripped.length} Wasm bytes, 0 host imports`,
      `size(wasm) alpha · raw ${stripped.length} bytes, gzip ${gzip} bytes, brotli ${brotli} bytes, 0 host imports`,
      `blood(wasm) beta · ${stripped.length} Wasm bytes, 0 host imports`,
      `size(wasm) beta · raw ${stripped.length} bytes, gzip ${gzip} bytes, brotli ${brotli} bytes, 0 host imports`,
      `size(wasm) total · raw ${stripped.length * 2} bytes, gzip ${gzip * 2} bytes, brotli ${brotli * 2} bytes, 0 host imports`,
    ].join('\n') + '\n')

    for (const [name, abi] of [['alpha', abiA], ['beta', abiB]]) {
      const outFile = join(repo.dir, 'runtime', 'wasm', `${name}.mjs`)
      const expected = `// Generated from blood/${name}/ by scripts/compile-blood.mjs.\n` +
        `import { bloodModule } from '../blood-host.mjs'\n` +
        `export default bloodModule('${stripped.toString('base64')}', ${JSON.stringify(abi)})\n`
      assert.equal(readFileSync(outFile, 'utf8'), expected)
      const wrapper = readFileSync(outFile, 'utf8')
      const match = wrapper.match(/bloodModule\('([A-Za-z0-9+/=]+)'/)
      const decoded = Buffer.from(match[1], 'base64')
      assert.deepEqual(decoded, stripped)
      assert.equal(new WebAssembly.Instance(new WebAssembly.Module(decoded)).exports.f(), 0)
    }

    const argsPath = join(repo.dir, 'args.json')
    const overridden = run(['--opt=s', 'alpha'], { FAKE_ARGS_PATH: argsPath })
    assert.equal(overridden.status, 0, overridden.stderr || overridden.stdout)
    const overrideArgs = JSON.parse(readFileSync(argsPath, 'utf8'))
    assert.equal(overrideArgs[overrideArgs.indexOf('--opt') + 1], 's')
    const fromAbi = run(['alpha'], { FAKE_ARGS_PATH: argsPath })
    assert.equal(fromAbi.status, 0, fromAbi.stderr || fromAbi.stdout)
    const abiArgs = JSON.parse(readFileSync(argsPath, 'utf8'))
    assert.equal(abiArgs[abiArgs.indexOf('--opt') + 1], 'z')
    const byDefault = run(['beta'], { FAKE_ARGS_PATH: argsPath })
    assert.equal(byDefault.status, 0, byDefault.stderr || byDefault.stdout)
    const defaultArgs = JSON.parse(readFileSync(argsPath, 'utf8'))
    assert.equal(defaultArgs[defaultArgs.indexOf('--opt') + 1], 's')

    const checked = run(['--check', 'alpha', 'beta'])
    assert.equal(checked.status, 0, checked.stderr || checked.stdout)
    writeFileSync(join(repo.dir, 'runtime', 'wasm', 'beta.mjs'), 'stale\n')
    const stale = run(['--check', 'beta'])
    assert.notEqual(stale.status, 0)
    assert.match(stale.stderr, /^Stale Blood Wasm module beta$/m)
    const invalid = run(['--jobs=0', 'alpha'])
    assert.notEqual(invalid.status, 0)
    assert.match(invalid.stderr, /Invalid --jobs value/)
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

const DEV_FAKE_COMPILER = `#!/usr/bin/env node
import { appendFileSync } from 'node:fs'
import { basename } from 'node:path'
const args = process.argv.slice(2)
const log = process.env.FAKE_LOG
if (log) appendFileSync(log, JSON.stringify({ args, cwd: process.cwd() }) + '\\n')
const pkg = basename(process.cwd())
const failing = new Set((process.env.FAKE_FAIL ?? '').split(',').filter(Boolean))
if (failing.has(pkg)) {
  process.stdout.write('fake ' + args[0] + ' failed for ' + pkg + '\\n')
  process.exit(1)
}
process.stdout.write('fake ' + args[0] + ' passed for ' + pkg + '\\n')
`

function makeDevRepo() {
  const repo = makeSyntheticRepo()
  const fake = join(repo.dir, 'fake-dev.mjs')
  writeFileSync(fake, DEV_FAKE_COMPILER)
  chmodSync(fake, 0o755)
  return { dir: repo.dir, fake }
}

function runDev(repo, args, extraEnv = {}) {
  return runBuilder(args, {
    cwd: repo.dir,
    env: { ...process.env, BLOOD_BIN: repo.fake, ...extraEnv },
  })
}

function readLog(path) {
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
}

test('native Blood builder --list --json and --size-report --json emit machine-readable reports', () => {
  const listed = runBuilder(['--list', '--json'], { timeout: 60000 })
  assert.equal(listed.status, 0, listed.stderr || listed.stdout)
  assert.equal(listed.stderr, '')
  const packages = JSON.parse(listed.stdout)
  assert.ok(Array.isArray(packages), '--list --json must emit a JSON array')
  assert.ok(packages.length > 40, `expected all Blood packages, got ${packages.length}`)
  const names = packages.map(entry => entry.name)
  assert.deepEqual(names, [...names].sort(), '--list --json must be sorted by package name')
  const builderEntry = packages.find(entry => entry.name === 'builder')
  assert.equal(builderEntry.kind, 'native')
  assert.equal(builderEntry.lines, countBloodLines(join(root, 'blood', 'builder')))
  const storageEntry = packages.find(entry => entry.name === 'storage')
  assert.equal(storageEntry.kind, 'wasm')
  assert.equal(storageEntry.lines, countBloodLines(join(root, 'blood', 'storage')))

  const filtered = runBuilder(['--list', 'storage', 'docs-checker', '--json'], { timeout: 30000 })
  assert.equal(filtered.status, 0, filtered.stderr || filtered.stdout)
  assert.deepEqual(JSON.parse(filtered.stdout).map(entry => entry.name), ['storage', 'docs-checker'])

  const repo = makeSyntheticRepo()
  try {
    const abi = { name: 'sizepkg', ws: null, imports: [], exports: [{ name: 'f', params: [], ret: 'u64' }] }
    writeFakePackage(repo, 'sizepkg', abi)
    const stripped = validWasm({ customSections: [{ name: 'keep', bytes: [1] }] })
    const withCustom = validWasm({
      customSections: [
        { name: 'name', bytes: [1, 2, 3] },
        { name: 'producers', bytes: [4] },
        { name: 'target_features', bytes: [5] },
        { name: 'keep', bytes: [1] },
      ],
    })
    const result = runFake(repo, ['--size-report', '--json', 'sizepkg'], withCustom)
    assert.equal(result.status, 0, result.stderr || result.stdout)
    assert.equal(result.stderr, '')
    assert.doesNotMatch(result.stdout, /^blood\(wasm\)/m)
    const report = JSON.parse(result.stdout)
    const gzip = gzipSync(stripped).length
    const brotli = brotliCompressSync(stripped).length
    assert.deepEqual(report.totals, { raw: stripped.length, gzip, brotli, imports: 0 })
    assert.deepEqual(report.modules, [{ name: 'sizepkg', raw: stripped.length, gzip, brotli, imports: 0 }])
    assert.deepEqual(report.packages, report.modules)
    const outFile = join(repo.dir, 'runtime', 'wasm', 'sizepkg.mjs')
    const expected = `// Generated from blood/sizepkg/ by scripts/compile-blood.mjs.\n` +
      `import { bloodModule } from '../blood-host.mjs'\n` +
      `export default bloodModule('${stripped.toString('base64')}', ${JSON.stringify(abi)})\n`
    assert.equal(readFileSync(outFile, 'utf8'), expected)
  } finally {
    rmSync(repo.dir, { recursive: true, force: true })
  }
})

test('native Blood builder --audit-safety reports std.Unsafe, C/C++ files and totals in text and JSON', () => {
  const repo = makeSyntheticRepo()
  try {
    const emptyAbi = { name: 'pkg', ws: null, imports: [], exports: [] }
    writeFakePackage(repo, 'safe-pkg', { ...emptyAbi, name: 'safe-pkg' }, 'fn clean() { 1u64 }\n')
    writeFakePackage(
      repo,
      'audit-pkg',
      { ...emptyAbi, name: 'audit-pkg' },
      'fn one() { provide { std.Unsafe } { 1u64 } }\n// std.Unsafe\n',
    )
    writeFileSync(join(repo.dir, 'blood/audit-pkg/src/nested.blood'), 'fn two() { std.Unsafe }\n')
    writeFileSync(join(repo.dir, 'blood/audit-pkg/src/helper.h'), '#define X 1\n')
    writeFileSync(join(repo.dir, 'blood/audit-pkg/src/helper.c'), 'int c_helper(void) { return 1; }\n')
    mkdirSync(join(repo.dir, 'blood/audit-pkg/src/native'), { recursive: true })
    writeFileSync(join(repo.dir, 'blood/audit-pkg/src/native/bridge.cpp'), 'int cpp_bridge() { return 2; }\n')
    mkdirSync(join(repo.dir, 'blood/audit-pkg/src/.hidden'), { recursive: true })
    writeFileSync(join(repo.dir, 'blood/audit-pkg/src/.hidden/ignored.blood'), 'std.Unsafe\n')

    const text = runBuilder(['--audit-safety'], { cwd: repo.dir })
    assert.equal(text.status, 0, text.stderr || text.stdout)
    assert.equal(text.stderr, '')
    assert.match(text.stdout, /^safety audit-pkg · 2 std\.Unsafe occurrences, 2 \.c\/\.cpp files$/m)
    assert.match(text.stdout, /^safety safe-pkg · 0 std\.Unsafe occurrences, 0 \.c\/\.cpp files$/m)
    assert.match(text.stdout, /^safety total · 2 std\.Unsafe occurrences, 2 \.c\/\.cpp files$/m)

    const json = runBuilder(['--audit-safety', '--json'], { cwd: repo.dir })
    assert.equal(json.status, 0, json.stderr || json.stdout)
    assert.equal(json.stderr, '')
    const report = JSON.parse(json.stdout)
    assert.equal(report.packages.length, 2)
    const audit = report.packages.find(entry => entry.name === 'audit-pkg')
    assert.equal(audit.unsafe, 2)
    assert.equal(audit.unsafe_occurrences, 2)
    assert.equal(audit.unsafeOccurrences, 2)
    assert.equal(audit.c_files, 1)
    assert.equal(audit.cFiles, 1)
    assert.equal(audit.cpp_files, 1)
    assert.equal(audit.cppFiles, 1)
    assert.equal(audit.c_cpp_files, 2)
    assert.equal(audit.cCppFiles, 2)
    assert.equal(audit.files_scanned, 2)
    assert.equal(audit.filesScanned, 2)
    const safe = report.packages.find(entry => entry.name === 'safe-pkg')
    assert.equal(safe.unsafe, 0)
    assert.equal(safe.c_cpp_files, 0)
    assert.equal(report.totals.packages, 2)
    assert.equal(report.totals.unsafe, 2)
    assert.equal(report.totals.unsafe_occurrences, 2)
    assert.equal(report.totals.unsafeOccurrences, 2)
    assert.equal(report.totals.c_files, 1)
    assert.equal(report.totals.cFiles, 1)
    assert.equal(report.totals.cpp_files, 1)
    assert.equal(report.totals.cppFiles, 1)
    assert.equal(report.totals.c_cpp_files, 2)
    assert.equal(report.totals.cCppFiles, 2)
    assert.equal(report.totals.files_scanned, 3)
    assert.equal(report.totals.filesScanned, 3)

    const filtered = runBuilder(['--audit-safety', 'safe-pkg', '--json'], { cwd: repo.dir })
    assert.equal(filtered.status, 0, filtered.stderr || filtered.stdout)
    assert.deepEqual(JSON.parse(filtered.stdout).packages.map(entry => entry.name), ['safe-pkg'])
  } finally {
    rmSync(repo.dir, { recursive: true, force: true })
  }
})

test('native Blood builder --lint and --test dispatch per package and summarize pass/fail counts', () => {
  const repo = makeDevRepo()
  try {
    const abi = { name: 'pkg', ws: null, imports: [], exports: [] }
    for (const name of ['alpha', 'beta', 'gamma']) {
      writeFakePackage(repo, name, { ...abi, name }, `fn ${name}() { 1u64 }\n`)
    }
    writeFileSync(join(repo.dir, 'blood/alpha/src/lib_tests.blood'), 'test "alpha" { assert true; }\n')
    writeFileSync(join(repo.dir, 'blood/beta/src/lib_tests.blood'), 'test "beta" { assert true; }\n')
    const logPath = join(repo.dir, 'calls.log')

    const lintAll = runDev(repo, ['--lint'], { FAKE_LOG: logPath })
    assert.equal(lintAll.status, 0, lintAll.stderr || lintAll.stdout)
    assert.equal(lintAll.stderr, '')
    assert.match(lintAll.stdout, /^lint total · 3 passed, 0 failed$/m)
    const lintCalls = readLog(logPath)
    assert.deepEqual(lintCalls.map(call => call.args), [['lint'], ['lint'], ['lint']])
    assert.deepEqual(lintCalls.map(call => call.cwd.split('/').pop()), ['alpha', 'beta', 'gamma'])

    rmSync(logPath, { force: true })
    const lintFail = runDev(repo, ['--lint', 'alpha', 'beta'], { FAKE_LOG: logPath, FAKE_FAIL: 'beta' })
    assert.equal(lintFail.status, 1)
    assert.match(lintFail.stdout, /^lint alpha · passed$/m)
    assert.match(lintFail.stdout, /^lint beta · failed$/m)
    assert.match(lintFail.stdout, /^lint total · 1 passed, 1 failed$/m)
    assert.match(lintFail.stdout, /fake lint failed for beta/)
    assert.deepEqual(readLog(logPath).map(call => call.cwd.split('/').pop()), ['alpha', 'beta'])

    rmSync(logPath, { force: true })
    const testAll = runDev(repo, ['--test'], { FAKE_LOG: logPath })
    assert.equal(testAll.status, 0, testAll.stderr || testAll.stdout)
    assert.equal(testAll.stderr, '')
    assert.match(testAll.stdout, /^test total · 2 passed, 0 failed$/m)
    const testCalls = readLog(logPath)
    assert.deepEqual(testCalls.map(call => call.args), [['test'], ['test']])
    assert.deepEqual(testCalls.map(call => call.cwd.split('/').pop()), ['alpha', 'beta'])

    rmSync(logPath, { force: true })
    const testFail = runDev(repo, ['--test', 'alpha', 'beta'], { FAKE_LOG: logPath, FAKE_FAIL: 'alpha' })
    assert.equal(testFail.status, 1)
    assert.match(testFail.stdout, /^test alpha · failed$/m)
    assert.match(testFail.stdout, /^test beta · passed$/m)
    assert.match(testFail.stdout, /^test total · 1 passed, 1 failed$/m)

    const noTests = runDev(repo, ['--test', 'gamma'], { FAKE_LOG: logPath })
    assert.equal(noTests.status, 0, noTests.stderr || noTests.stdout)
    assert.match(noTests.stdout, /^test total · 0 passed, 0 failed$/m)
  } finally {
    rmSync(repo.dir, { recursive: true, force: true })
  }
})
