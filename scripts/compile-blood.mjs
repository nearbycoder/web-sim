// Compile Blood packages in blood/<name>/ into synchronous Wasm modules in
// runtime/wasm/<name>.mjs (for Wasm modules) or native binaries in dist/blood/
// (for native CLI/MCP/server packages).
import { execFile } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { availableParallelism, homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { brotliCompressSync, gzipSync } from 'node:zlib'

process.chdir(fileURLToPath(new URL('../', import.meta.url)))

const STRIPPED_CUSTOM_SECTIONS = new Set(['name', 'producers', 'target_features'])
const OPT_LEVELS = new Set(['0', '1', '2', '3', 's', 'z'])

function findBloodBinary() {
  const candidates = [
    process.env.BLOOD_BIN,
    join(homedir(), '.blood', 'bin', 'blood'),
    'blood',
  ].filter(Boolean)
  for (const bin of candidates) {
    if (bin === 'blood' || existsSync(bin)) return bin
  }
  throw new Error('Blood compiler not found. Install Blood from https://blood-lang.org/ or set BLOOD_BIN.')
}

const args = process.argv.slice(2)
let check = false
let nativeOnly = false
let sizeReport = false
let optOverride = null
let jobsOption = null
const requested = []
for (let index = 0; index < args.length; index++) {
  const arg = args[index]
  if (arg === '--check') {
    check = true
  } else if (arg === '--native') {
    nativeOnly = true
  } else if (arg === '--size-report') {
    sizeReport = true
  } else if (arg.startsWith('--opt=')) {
    optOverride = arg.slice('--opt='.length)
  } else if (arg === '--opt') {
    if (index + 1 >= args.length) throw new Error('Missing value for --opt')
    optOverride = args[++index]
  } else if (arg.startsWith('--jobs=')) {
    jobsOption = arg.slice('--jobs='.length)
  } else if (arg === '--jobs') {
    if (index + 1 >= args.length) throw new Error('Missing value for --jobs')
    jobsOption = args[++index]
  } else if (!arg.startsWith('--')) {
    requested.push(arg)
  }
}

if (optOverride !== null && !OPT_LEVELS.has(optOverride)) {
  throw new Error(`Invalid Blood optimization level "${optOverride}" (expected 0, 1, 2, 3, s, or z)`)
}

let requestedJobs = null
if (jobsOption !== null) {
  if (!/^\d+$/.test(jobsOption) || Number(jobsOption) < 1) {
    throw new Error(`Invalid --jobs value "${jobsOption}" (expected a positive integer)`)
  }
  requestedJobs = Number(jobsOption)
}

function readLeb(bytes, start, end) {
  let result = 0
  let shift = 0
  let at = start
  for (let index = 0; index < 10; index++) {
    if (at >= end) throw new Error('Truncated LEB128 value in WebAssembly binary')
    const value = bytes[at++]
    result += (value & 127) * 2 ** shift
    if ((value & 128) === 0) return [result, at]
    shift += 7
  }
  throw new Error('Oversized LEB128 value in WebAssembly binary')
}

function readName(bytes, start, end) {
  const [length, nameStart] = readLeb(bytes, start, end)
  if (length > end - nameStart) throw new Error('Truncated name in WebAssembly binary')
  const finish = nameStart + length
  let name
  try {
    name = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(nameStart, finish))
  } catch {
    throw new Error('Invalid UTF-8 name in WebAssembly binary')
  }
  return { name, end: finish }
}

function stripCustomSections(binary) {
  if (binary.length < 8) throw new Error('Invalid WebAssembly binary: truncated header')
  if (binary[0] !== 0 || binary[1] !== 0x61 || binary[2] !== 0x73 || binary[3] !== 0x6d) {
    throw new Error('Invalid WebAssembly binary: bad magic')
  }
  if (binary[4] !== 1 || binary[5] !== 0 || binary[6] !== 0 || binary[7] !== 0) {
    throw new Error('Unsupported WebAssembly binary version')
  }
  const chunks = [binary.subarray(0, 8)]
  let at = 8
  while (at < binary.length) {
    const sectionStart = at
    const id = binary[at++]
    const [size, payloadStart] = readLeb(binary, at, binary.length)
    at = payloadStart
    if (size > binary.length - at) {
      throw new Error('WebAssembly section extends past end of module')
    }
    const end = at + size
    let keep = true
    if (id === 0) {
      const { name } = readName(binary, at, end)
      if (STRIPPED_CUSTOM_SECTIONS.has(name)) keep = false
    }
    if (keep) chunks.push(binary.subarray(sectionStart, end))
    at = end
  }
  return Buffer.concat(chunks)
}

function resolveOpt(abi) {
  const abiOpt = typeof abi.opt === 'string' && abi.opt.length > 0 ? abi.opt : null
  const opt = optOverride ?? abiOpt ?? 's'
  if (!OPT_LEVELS.has(opt)) {
    throw new Error(`Invalid Blood optimization level "${opt}" (expected 0, 1, 2, 3, s, or z)`)
  }
  return opt
}

function execFileAsync(file, args, options) {
  return new Promise(resolve => {
    execFile(file, args, { ...options, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ error, stdout: stdout ?? '', stderr: stderr ?? '' })
    })
  })
}

function formatSizeLine(label, raw, gzip, brotli, imports) {
  return `size(wasm) ${label} · raw ${raw} bytes, gzip ${gzip} bytes, brotli ${brotli} bytes, ${imports} host imports`
}

const bloodBin = findBloodBinary()
const env = {
  ...process.env,
  PATH: `${join(homedir(), '.blood', 'bin')}:${process.env.PATH ?? ''}`,
}

if (!existsSync('blood')) {
  console.log('No blood/ directory yet.')
  process.exit(0)
}

const allDirs = readdirSync('blood', { withFileTypes: true })
  .filter(d => d.isDirectory() && existsSync(join('blood', d.name, 'package.blood')))
  .map(d => d.name)
  .sort()

const dirs = requested.length ? requested : allDirs
for (const name of dirs) {
  if (!/^[a-z][a-z0-9_-]*$/.test(name)) throw new Error('Invalid Blood package name: ' + name)
}
mkdirSync('runtime/wasm', { recursive: true })
mkdirSync('dist/blood', { recursive: true })

async function buildNative(name, pkgDir) {
  const pkgManifest = readFileSync(join(pkgDir, 'package.blood'), 'utf8')
  const pkgNameMatch = pkgManifest.match(/name:\s*"([^"]+)"/)
  const pkgName = pkgNameMatch ? pkgNameMatch[1] : name
  const outPath = join(process.cwd(), 'dist', 'blood', name)
  if (check) {
    const output = await execFileAsync(bloodBin, ['check'], { cwd: pkgDir, env })
    return {
      kind: 'native',
      name,
      stdout: output.stdout,
      stderr: output.stderr,
      message: `blood(native) ${name} · checked`,
      error: output.error ? new Error(`blood check failed for ${name}: ${output.error.message}`) : null,
    }
  }
  const output = await execFileAsync(bloodBin, ['build', pkgName, '--release', '-o', outPath], {
    cwd: pkgDir,
    env,
  })
  return {
    kind: 'native',
    name,
    stdout: output.stdout,
    stderr: output.stderr,
    message: `blood(native) ${name} · built -> dist/blood/${name}`,
    error: output.error ? new Error(`blood build failed for ${name}: ${output.error.message}`) : null,
  }
}

async function buildWasm(name, pkgDir, abiPath) {
  let compilerStderr = ''
  const tempWasm = join(process.cwd(), '.work', `blood-${name}.${process.pid}.wasm`)
  mkdirSync('.work', { recursive: true })
  try {
    const abi = JSON.parse(readFileSync(abiPath, 'utf8'))
    const opt = resolveOpt(abi)
    const pkgManifest = readFileSync(join(pkgDir, 'package.blood'), 'utf8')
    const pkgNameMatch = pkgManifest.match(/name:\s*"([^"]+)"/)
    const pkgName = pkgNameMatch ? pkgNameMatch[1] : name
    const output = await execFileAsync(
      bloodBin,
      ['build', pkgName, '--target', 'wasm32-unknown-unknown', '--emit', 'cdylib', '--release', '--opt', opt, '-o', tempWasm],
      { cwd: pkgDir, env },
    )
    compilerStderr = output.stderr
    if (output.error) {
      return {
        kind: 'wasm',
        name,
        stdout: '',
        stderr: output.stderr,
        error: new Error(`blood build failed for ${name}: ${output.error.message}`),
      }
    }
    const rawBinary = readFileSync(tempWasm)
    const binary = stripCustomSections(rawBinary)
    const mod = new WebAssembly.Module(binary)
    const wasmImports = WebAssembly.Module.imports(mod)
    const wasmExports = new Set(
      WebAssembly.Module.exports(mod).filter(e => e.kind === 'function').map(e => e.name),
    )

    if (wasmImports.some(m => m.module !== 'env')) {
      throw new Error(`Blood module ${name} may only import from "env"`)
    }
    const declaredImports = new Set((abi.imports ?? []).map(i => i.name))
    for (const imp of wasmImports) {
      if (!declaredImports.has(imp.name)) {
        throw new Error(`Blood module ${name} imports undeclared host symbol "${imp.name}"`)
      }
    }
    for (const exp of abi.exports ?? []) {
      const wasmName = exp.wasm ?? exp.name
      if (!wasmExports.has(wasmName)) {
        throw new Error(`Blood module ${name} is missing declared export "${wasmName}"`)
      }
    }

    const outName = abi.output ?? name
    const file = join('runtime', 'wasm', outName + '.mjs')
    const result =
      `// Generated from blood/${name}/ by scripts/compile-blood.mjs.\n` +
      `import { bloodModule } from '../blood-host.mjs'\n` +
      `export default bloodModule('${binary.toString('base64')}', ${JSON.stringify(abi)})\n`

    if (check) {
      if (!existsSync(file) || readFileSync(file, 'utf8') !== result) {
        throw new Error('Stale Blood Wasm module ' + name)
      }
    } else {
      const temp = file + '.' + process.pid
      writeFileSync(temp, result)
      renameSync(temp, file)
    }
    const stats = sizeReport
      ? {
          raw: binary.length,
          gzip: gzipSync(binary).length,
          brotli: brotliCompressSync(binary).length,
          imports: wasmImports.length,
        }
      : null
    return {
      kind: 'wasm',
      name,
      stdout: '',
      stderr: compilerStderr,
      message: `blood(wasm) ${name} · ${binary.length} Wasm bytes, ${wasmImports.length} host imports`,
      size: stats,
      error: null,
    }
  } catch (error) {
    return {
      kind: 'wasm',
      name,
      stdout: '',
      stderr: compilerStderr,
      error,
    }
  } finally {
    rmSync(tempWasm, { force: true })
  }
}

async function buildPackage(name) {
  const pkgDir = join('blood', name)
  const abiPath = join(pkgDir, 'abi.json')
  const isWasm = existsSync(abiPath) && !nativeOnly

  if (!isWasm) {
    if (existsSync(abiPath) && nativeOnly) return null
    return buildNative(name, pkgDir)
  }
  return buildWasm(name, pkgDir, abiPath)
}

const jobs = requestedJobs ?? (dirs.length > 1 ? Math.max(1, availableParallelism()) : 1)
const concurrency = Math.max(1, Math.min(jobs, dirs.length))
const results = new Array(dirs.length)
let cursor = 0
async function worker() {
  while (true) {
    const index = cursor++
    if (index >= dirs.length) return
    const name = dirs[index]
    try {
      results[index] = await buildPackage(name)
    } catch (error) {
      results[index] = { kind: 'unknown', name, stdout: '', stderr: '', error }
    }
  }
}
await Promise.all(Array.from({ length: concurrency }, () => worker()))

let firstError = null
const totals = { raw: 0, gzip: 0, brotli: 0, imports: 0 }
for (const result of results) {
  if (!result) continue
  if (result.stdout) process.stdout.write(result.stdout)
  if (result.stderr) process.stderr.write(result.stderr)
  if (result.error) {
    if (!firstError) firstError = result.error
    continue
  }
  console.log(result.message)
  if (sizeReport && result.kind === 'wasm') {
    console.log(formatSizeLine(result.name, result.size.raw, result.size.gzip, result.size.brotli, result.size.imports))
    totals.raw += result.size.raw
    totals.gzip += result.size.gzip
    totals.brotli += result.size.brotli
    totals.imports += result.size.imports
  }
}
if (sizeReport) {
  console.log(formatSizeLine('total', totals.raw, totals.gzip, totals.brotli, totals.imports))
}
if (firstError) {
  console.error(firstError.message)
  process.exitCode = 1
}
