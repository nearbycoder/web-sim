// Wave 9 repository-wide Blood invariant & safety audit.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { accessSync, constants as fsConstants, existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { brotliCompressSync } from 'node:zlib'
import makeJsonSchemaCore from '../runtime/wasm/json-schema-core.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const bloodDir = resolve(root, 'blood')
const wasmRuntimeDir = resolve(root, 'runtime/wasm')
const nativeDistDir = resolve(root, 'dist/blood')
const jsonCore = makeJsonSchemaCore({})

const ABI_PARAM_TYPES = ['bool', 'bytes', 'u64', 'i64', 'u32', 'f64']
const ABI_RETURN_TYPES = ['bool', 'bytes', 'u64', 'i64', 'f64', 'unit']

// Strict JSON Schema (Draft-07 subset supported by blood/json-schema-core) for
// every package ABI manifest. `additionalProperties: false` rejects drift.
const ABI_SCHEMA = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  type: 'object',
  required: ['name', 'imports', 'exports'],
  additionalProperties: false,
  properties: {
    name: { type: 'string', minLength: 1 },
    ws: {
      oneOf: [
        { type: 'null' },
        {
          type: 'object',
          required: ['kind', 'count'],
          additionalProperties: false,
          properties: {
            kind: { enum: ['cells', 'bytes'] },
            count: { type: 'integer', minimum: 1 },
          },
        },
      ],
    },
    imports: {
      type: 'array',
      items: {
        type: 'object',
        required: ['name', 'params', 'ret'],
        additionalProperties: false,
        properties: {
          name: { type: 'string', minLength: 1 },
          params: { type: 'array', items: { enum: ABI_PARAM_TYPES } },
          ret: { enum: ABI_RETURN_TYPES },
        },
      },
    },
    exports: {
      type: 'array',
      items: {
        type: 'object',
        required: ['name', 'params', 'ret'],
        additionalProperties: false,
        properties: {
          name: { type: 'string', minLength: 1 },
          params: { type: 'array', items: { enum: ABI_PARAM_TYPES } },
          ret: { enum: ABI_RETURN_TYPES },
          ws: { type: 'boolean' },
          wasm: { type: 'string', minLength: 1 },
        },
      },
    },
    opt: { enum: ['0', '1', '2', '3', 's', 'z'] },
    scratchBytes: { type: 'integer', minimum: 1 },
    outBytes: { type: 'integer', minimum: 1 },
  },
}
const ABI_SCHEMA_TEXT = JSON.stringify(ABI_SCHEMA)

const summary = {
  totalPackages: 0,
  wasmPackages: 0,
  nativePackages: 0,
  zeroUnsafePackages: 0,
  wasmRawBytes: 0,
  wasmBrotliBytes: 0,
}

function listPackageDirs() {
  return readdirSync(bloodDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .sort()
}

function isWasmPackage(name) {
  return existsSync(join(bloodDir, name, 'abi.json'))
}

function collectFiles(dir) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...collectFiles(full))
    else out.push(full)
  }
  return out
}

function assertValidPackageManifest(pkg, text) {
  const trimmed = text.trim()
  assert.ok(trimmed.length > 0, `${pkg}: empty package.blood`)
  assert.ok(trimmed.startsWith('Package {'), `${pkg}: package.blood must start with Package {`)
  assert.ok(trimmed.endsWith('}'), `${pkg}: package.blood must end with }`)

  // Balance braces outside double-quoted strings.
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
    } else if (ch === '{') {
      depth += 1
    } else if (ch === '}') {
      depth -= 1
      assert.ok(depth >= 0, `${pkg}: unexpected closing brace in package.blood`)
    }
  }
  assert.equal(inString, false, `${pkg}: unterminated string in package.blood`)
  assert.equal(depth, 0, `${pkg}: unbalanced braces in package.blood`)

  const keys = [...trimmed.matchAll(/^ {4}([a-z_]+)\s*:/gm)].map(match => match[1])
  assert.ok(keys.includes('name'), `${pkg}: package.blood missing name field`)
  assert.equal(new Set(keys).size, keys.length, `${pkg}: duplicate top-level package.blood fields`)
  for (const key of keys) {
    assert.ok(['name', 'entry', 'ffi'].includes(key), `${pkg}: unexpected package.blood field ${key}`)
  }
  assert.ok(keys.includes('entry') || keys.includes('ffi'), `${pkg}: package.blood needs entry or ffi`)

  const nameMatch = trimmed.match(/^ {4}name:\s*"([^"]+)"\s*$/m)
  assert.ok(nameMatch, `${pkg}: package.blood has invalid name field`)
  const expectedNativeName = `${pkg.replaceAll('-', '_')}.main`
  assert.ok(
    nameMatch[1] === pkg || nameMatch[1] === expectedNativeName,
    `${pkg}: package name "${nameMatch[1]}" does not match directory (expected "${pkg}" or "${expectedNativeName}")`,
  )

  const entryMatch = trimmed.match(/^ {4}entry:\s*"([^"]+)"\s*$/m)
  if (entryMatch) {
    assert.equal(entryMatch[1], nameMatch[1], `${pkg}: entry must match package name`)
  }
  if (keys.includes('ffi')) {
    assert.match(trimmed, /\bffi:\s*Ffi\s*\{/, `${pkg}: malformed ffi block`)
  }
}

function extractGeneratedWasm(source, label) {
  const match = source.match(/bloodModule\('([A-Za-z0-9+/=]+)'/)
  assert.ok(match, `${label}: missing base64 Wasm payload`)
  const bytes = Buffer.from(match[1], 'base64')
  assert.ok(bytes.length >= 8, `${label}: empty Wasm payload`)
  assert.deepEqual(
    [...bytes.subarray(0, 4)],
    [0x00, 0x61, 0x73, 0x6d],
    `${label}: payload does not start with Wasm magic`,
  )
  return bytes
}

test('every blood package has a valid package.blood and zero C/C++/header files', () => {
  const packages = listPackageDirs()
  assert.ok(packages.length > 0, 'blood/ contains no packages')
  summary.totalPackages = packages.length

  for (const pkg of packages) {
    const manifestPath = join(bloodDir, pkg, 'package.blood')
    assert.ok(existsSync(manifestPath), `${pkg}: missing package.blood`)
    assertValidPackageManifest(pkg, readFileSync(manifestPath, 'utf8'))
  }

  const files = collectFiles(bloodDir)
  const cFiles = files.filter(file => file.toLowerCase().endsWith('.c'))
  const cppFiles = files.filter(file => file.toLowerCase().endsWith('.cpp'))
  const hFiles = files.filter(file => file.toLowerCase().endsWith('.h'))
  assert.equal(cFiles.length, 0, `blood/ must contain zero .c files, found: ${cFiles.join(', ')}`)
  assert.equal(cppFiles.length, 0, `blood/ must contain zero .cpp files, found: ${cppFiles.join(', ')}`)
  assert.equal(hFiles.length, 0, `blood/ must contain zero .h files, found: ${hFiles.join(', ')}`)
})

test('every Wasm package ABI validates strictly with json-schema-core and has a generated runtime module', () => {
  const packages = listPackageDirs()
  const wasmPackages = packages.filter(isWasmPackage)
  summary.wasmPackages = wasmPackages.length
  assert.ok(wasmPackages.length > 0, 'expected Wasm Blood packages')

  // Prove the schema is strict: undeclared ABI properties are rejected.
  const invalidAbi = JSON.stringify({ name: 'x', imports: [], exports: [], unexpected: true })
  assert.equal(jsonCore.json_schema_valid(invalidAbi, ABI_SCHEMA_TEXT), false, 'ABI schema must reject extra properties')
  assert.equal(jsonCore.json_validate(invalidAbi), true)

  for (const pkg of wasmPackages) {
    const abiPath = join(bloodDir, pkg, 'abi.json')
    const abiText = readFileSync(abiPath, 'utf8')
    assert.equal(jsonCore.json_validate(abiText), true, `${pkg}: abi.json is not valid JSON`)

    const report = JSON.parse(jsonCore.json_schema_validate(abiText, ABI_SCHEMA_TEXT))
    assert.equal(
      report.valid,
      true,
      `${pkg}: ABI JSON Schema validation failed: ${JSON.stringify(report.errors?.slice(0, 5))}`,
    )
    assert.deepEqual(report.errors, [], `${pkg}: ABI schema reported errors`)
    assert.equal(jsonCore.json_schema_valid(abiText, ABI_SCHEMA_TEXT), true, `${pkg}: ABI schema_valid false`)

    const abi = JSON.parse(abiText)
    assert.equal(abi.name, pkg, `${pkg}: abi.name must match package directory`)

    const generatedPath = join(wasmRuntimeDir, `${abi.name}.mjs`)
    assert.ok(existsSync(generatedPath), `${pkg}: missing generated runtime/wasm/${abi.name}.mjs`)
    const generated = readFileSync(generatedPath, 'utf8')
    assert.ok(
      generated.startsWith(`// Generated from blood/${pkg}/ by scripts/compile-blood.mjs.\n`),
      `${pkg}: generated module header does not reference blood/${pkg}/`,
    )
    assert.match(
      generated,
      /^import \{ bloodModule \} from '\.\.\/blood-host\.mjs'$/m,
      `${pkg}: generated module must import bloodModule from blood-host`,
    )
  }

  const runtimeModules = readdirSync(wasmRuntimeDir)
    .filter(name => name.endsWith('.mjs'))
    .sort()
  const expectedModules = wasmPackages.map(pkg => `${pkg}.mjs`).sort()
  assert.deepEqual(runtimeModules, expectedModules, 'runtime/wasm/*.mjs must match Wasm packages exactly')
})

test('every generated runtime/wasm module compiles, imports env-only declared symbols, and exports ABI functions', t => {
  const runtimeModules = readdirSync(wasmRuntimeDir)
    .filter(name => name.endsWith('.mjs'))
    .sort()
  assert.ok(runtimeModules.length > 0, 'expected generated runtime/wasm modules')

  let totalImports = 0
  let totalDeclaredExports = 0
  let rawBytes = 0
  let brotliBytes = 0

  for (const moduleFile of runtimeModules) {
    const pkg = moduleFile.slice(0, -'.mjs'.length)
    const abiPath = join(bloodDir, pkg, 'abi.json')
    assert.ok(existsSync(abiPath), `${moduleFile}: no matching blood/${pkg}/abi.json`)
    const abi = JSON.parse(readFileSync(abiPath, 'utf8'))
    const source = readFileSync(join(wasmRuntimeDir, moduleFile), 'utf8')
    const bytes = extractGeneratedWasm(source, moduleFile)
    rawBytes += bytes.length
    brotliBytes += brotliCompressSync(bytes).length

    let wasmModule
    try {
      wasmModule = new WebAssembly.Module(bytes)
    } catch (error) {
      assert.fail(`${moduleFile}: WebAssembly.Module compilation failed: ${error.message}`)
    }

    const declaredImportNames = new Set((abi.imports ?? []).map(spec => spec.name))
    const imports = WebAssembly.Module.imports(wasmModule)
    totalImports += imports.length
    for (const imported of imports) {
      assert.equal(imported.module, 'env', `${moduleFile}: import ${imported.name} has non-env module ${imported.module}`)
      assert.equal(imported.kind, 'function', `${moduleFile}: import ${imported.name} is not a function`)
      assert.ok(
        declaredImportNames.has(imported.name),
        `${moduleFile}: import ${imported.name} is not declared in abi.json`,
      )
    }

    const wasmExports = new Map(WebAssembly.Module.exports(wasmModule).map(spec => [spec.name, spec]))
    const seenDeclared = new Set()
    for (const spec of abi.exports ?? []) {
      const wasmName = spec.wasm ?? spec.name
      assert.ok(!seenDeclared.has(spec.name), `${moduleFile}: duplicate ABI export ${spec.name}`)
      seenDeclared.add(spec.name)
      const exported = wasmExports.get(wasmName)
      assert.ok(exported, `${moduleFile}: missing declared Wasm export ${wasmName} (ABI ${spec.name})`)
      assert.equal(exported.kind, 'function', `${moduleFile}: declared Wasm export ${wasmName} is not a function`)
      totalDeclaredExports += 1
    }
  }

  summary.wasmRawBytes = rawBytes
  summary.wasmBrotliBytes = brotliBytes
  t.diagnostic(
    `compiled ${runtimeModules.length} Wasm modules: ${totalImports} env imports, ${totalDeclaredExports} declared exports, ${rawBytes} raw bytes, ${brotliBytes} brotli bytes`,
  )
})

test('every native Blood package has a matching executable binary in dist/blood', () => {
  const packages = listPackageDirs()
  const nativePackages = packages.filter(pkg => !isWasmPackage(pkg))
  summary.nativePackages = nativePackages.length
  assert.ok(nativePackages.length > 0, 'expected native Blood packages')

  for (const pkg of nativePackages) {
    const binaryPath = join(nativeDistDir, pkg)
    assert.ok(existsSync(binaryPath), `${pkg}: missing native binary dist/blood/${pkg}`)
    const stat = statSync(binaryPath)
    assert.ok(stat.isFile(), `${pkg}: dist/blood/${pkg} is not a file`)
    assert.ok(stat.size > 0, `${pkg}: dist/blood/${pkg} is empty`)
    assert.ok((stat.mode & 0o111) !== 0, `${pkg}: dist/blood/${pkg} is not executable`)
    assert.doesNotThrow(
      () => accessSync(binaryPath, fsConstants.X_OK),
      `${pkg}: dist/blood/${pkg} is not executable by current user`,
    )
  }
})

test('builder --audit-safety reports zero C files and at least 160 zero-Unsafe packages', () => {
  const result = spawnSync('./dist/blood/builder', ['--audit-safety', '--json'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  })
  assert.equal(result.error, undefined, `builder spawn failed: ${result.error?.message}`)
  assert.equal(result.status, 0, `builder exited ${result.status}: ${result.stderr}`)
  assert.equal(result.stderr, '')

  const report = JSON.parse(result.stdout)
  const packages = listPackageDirs()
  assert.equal(report.packages.length, packages.length, 'builder audit package count mismatch')
  assert.deepEqual(
    report.packages.map(entry => entry.name).sort(),
    packages,
    'builder audit package list must match blood/ directories',
  )

  assert.equal(report.totals.packages, packages.length)
  const cFiles = report.totals.cFiles ?? report.totals.c_files
  const cppFiles = report.totals.cppFiles ?? report.totals.cpp_files
  const totalCFiles = report.totals.totalCFiles
    ?? ((report.totals.cFiles ?? report.totals.c_files) + (report.totals.cppFiles ?? report.totals.cpp_files))
  assert.equal(cFiles, 0, 'builder audit must report zero .c files')
  assert.equal(cppFiles, 0, 'builder audit must report zero .cpp files')
  assert.equal(totalCFiles, 0, 'builder audit totalCFiles must be zero')

  for (const entry of report.packages) {
    assert.equal(entry.cFiles, 0, `${entry.name}: builder audit found .c files`)
    assert.equal(entry.cppFiles, 0, `${entry.name}: builder audit found .cpp files`)
    assert.equal(entry.cCppFiles, 0, `${entry.name}: builder audit found C/C++ files`)
  }

  const zeroUnsafePackages = report.packages.filter(
    entry => entry.unsafe === 0 && entry.unsafeOccurrences === 0 && entry.unsafe_occurrences === 0,
  )
  summary.zeroUnsafePackages = zeroUnsafePackages.length
  assert.ok(
    zeroUnsafePackages.length >= 160,
    `expected at least 160 packages with 0 std.Unsafe occurrences, got ${zeroUnsafePackages.length}`,
  )
})

test('repository-wide Blood audit summary', t => {
  assert.equal(summary.totalPackages, listPackageDirs().length)
  assert.equal(summary.wasmPackages + summary.nativePackages, summary.totalPackages)
  assert.ok(summary.wasmRawBytes > 0, 'Wasm raw byte total was not collected')
  assert.ok(summary.wasmBrotliBytes > 0, 'Wasm brotli byte total was not collected')
  t.diagnostic(
    `totalPackages=${summary.totalPackages} wasmPackages=${summary.wasmPackages} nativePackages=${summary.nativePackages} ` +
    `zeroUnsafePackages=${summary.zeroUnsafePackages} wasmRawBytes=${summary.wasmRawBytes} ` +
    `wasmBrotliBytes=${summary.wasmBrotliBytes}`,
  )
})
