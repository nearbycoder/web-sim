// Compile Blood packages in blood/<name>/ into synchronous Wasm modules in
// runtime/wasm/<name>.mjs (for Wasm modules) or native binaries in dist/blood/
// (for native CLI/MCP/server packages).
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

process.chdir(fileURLToPath(new URL('../', import.meta.url)))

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
const check = args.includes('--check')
const nativeOnly = args.includes('--native')
const requested = args.filter(a => !a.startsWith('--'))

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
mkdirSync('runtime/wasm', { recursive: true })
mkdirSync('dist/blood', { recursive: true })

for (const name of dirs) {
  if (!/^[a-z][a-z0-9_-]*$/.test(name)) throw new Error('Invalid Blood package name: ' + name)
  const pkgDir = join('blood', name)
  const abiPath = join(pkgDir, 'abi.json')
  const isWasm = existsSync(abiPath) && !nativeOnly

  if (!isWasm) {
    // Native Blood binary / library package
    if (existsSync(join(pkgDir, 'abi.json')) && nativeOnly) continue
    const pkgManifest = readFileSync(join(pkgDir, 'package.blood'), 'utf8')
    const pkgNameMatch = pkgManifest.match(/name:\s*"([^"]+)"/)
    const pkgName = pkgNameMatch ? pkgNameMatch[1] : name
    const outPath = join(process.cwd(), 'dist', 'blood', name)
    if (check) {
      execFileSync(bloodBin, ['check'], { cwd: pkgDir, env, stdio: 'inherit' })
      console.log(`blood(native) ${name} · checked`)
    } else {
      execFileSync(bloodBin, ['build', pkgName, '--release', '-o', outPath], {
        cwd: pkgDir,
        env,
        stdio: 'inherit',
      })
      console.log(`blood(native) ${name} · built -> dist/blood/${name}`)
    }
    continue
  }

  // WebAssembly cdylib Blood module -> runtime/wasm/<name>.mjs
  const abi = JSON.parse(readFileSync(abiPath, 'utf8'))
  const pkgManifest = readFileSync(join(pkgDir, 'package.blood'), 'utf8')
  const pkgNameMatch = pkgManifest.match(/name:\s*"([^"]+)"/)
  const pkgName = pkgNameMatch ? pkgNameMatch[1] : name
  const tempWasm = join(process.cwd(), '.work', `blood-${name}.${process.pid}.wasm`)
  mkdirSync('.work', { recursive: true })

  try {
    execFileSync(
      bloodBin,
      ['build', pkgName, '--target', 'wasm32-unknown-unknown', '--emit', 'cdylib', '--release', '-o', tempWasm],
      { cwd: pkgDir, env, stdio: ['ignore', 'pipe', 'inherit'] },
    )
    const binary = readFileSync(tempWasm)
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
    console.log(`blood(wasm) ${name} · ${binary.length} Wasm bytes, ${wasmImports.length} host imports`)
  } finally {
    rmSync(tempWasm, { force: true })
  }
}
