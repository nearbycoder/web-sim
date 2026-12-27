// Cross-package contract & isolation suite for all 19 Wave 7 Blood Wasm engines.
// Verifies pure-Wasm packaging (no host imports, std.Unsafe or C/C++ sources),
// compiled-module/ABI parity, dual-instance isolation and zero Wasm traps for
// boundary and malformed inputs across every declared export.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))

const W7_ENGINES = [
  'studio-ui-main',
  'studio-ui-simulator',
  'studio-ui-editor',
  'studio-ui-inspector',
  'studio-ui-panels',
  'studio-ui-bridge',
  'studio-pages-main',
  'studio-pages-editor',
  'studio-pages-packages',
  'web-main-core',
  'web-ios-core',
  'web-swiftsource-core',
  'web-unity-core',
  'web-ios-webview-core',
  'web-workers-core',
  'ios-runtime-helpers',
  'ios-engine-bridges',
  'android-dex-host-core',
  'json-schema-core',
]

function walk(dir, { skipDirs = new Set() } = {}) {
  const files = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (skipDirs.has(entry.name)) continue
      files.push(...walk(join(dir, entry.name), { skipDirs }))
    } else {
      files.push(join(dir, entry.name))
    }
  }
  return files
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function hashSeed(text) {
  let hash = 2166136261
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 16777619) >>> 0
  }
  return hash >>> 0
}

function showValue(value) {
  if (typeof value === 'string') {
    const clipped = value.length > 80 ? value.slice(0, 80) + '…' : value
    return JSON.stringify(clipped)
  }
  if (value instanceof Uint8Array) {
    const bytes = Array.from(value.subarray(0, 16))
    return `Uint8Array(${value.length})[${bytes.join(',')}${value.length > 16 ? ',…' : ''}]`
  }
  if (typeof value === 'number') return Object.is(value, -0) ? '-0' : String(value)
  return String(value)
}

// Numeric boundaries stay within the JS-safe/i64-representable range, while
// malformed UTF-8, embedded NULs, invalid surrogates, random bytes, JSON-shaped
// fragments and NaN/Infinity exercise all hostile byte/geometry paths.
const BOUNDARY_VALUES = {
  bytes: [
    '', ' ', '\0', '\n', 'a', '{}', '[]', '0', '-1', 'true', 'null', '""',
    '\0\0\0\0', 'a\0b', 'é', '😀', '\u0000\u0001\u0002', '\uD800', '\uDFFF',
    'null\u0000', '{"a":', 'A'.repeat(300), 'A'.repeat(2048),
    '\0'.repeat(64), '../'.repeat(100), '['.repeat(300) + ']'.repeat(300), '#'.repeat(1024),
    Uint8Array.from([]),
    Uint8Array.from([0xff]),
    Uint8Array.from([0x80, 0x81, 0xfe, 0xff]),
    Uint8Array.from([0xef, 0xbb, 0xbf, 0x7b, 0x7d]),
    Uint8Array.from([0, 1, 2, 127, 128, 255]),
    Uint8Array.from({ length: 512 }, (_, i) => (i * 73 + 19) & 255),
    Uint8Array.from({ length: 256 }, (_, i) => i),
  ],
  bool: [false, true],
  u64: [0, 1, 2, 3, 4, 7, 8, 15, 16, 31, 32, 63, 64],
  i64: [0, 1, -1, 2, -2, 63, 64, -64],
  f64: [
    0, -0, 1, -1, 0.5, -0.5, 1e-9, 1e9,
    9007199254740991, -9007199254740991, Infinity, -Infinity, NaN,
  ],
  u32: [0, 1, 2, 255, 65535, 4294967295],
  i32: [0, 1, -1, 2, -2, 2147483647, -2147483648],
  unit: [undefined],
}

function baselineValue(type) {
  if (type === 'bytes') return ''
  if (type === 'bool') return false
  if (type === 'unit') return undefined
  return 0
}

function bytesBoundaryValues(abi, spec) {
  const bytesParams = spec.params.filter(type => type === 'bytes').length || 1
  // Keep every call comfortably inside the engine's scratch input buffer.
  const cap = Math.max(256, Math.min(2048, Math.floor((abi.scratchBytes - 1024) / bytesParams)))
  return BOUNDARY_VALUES.bytes.map(value => {
    if (typeof value === 'string' && value.length > cap) return value.slice(0, cap)
    if (value instanceof Uint8Array && value.length > cap) return value.subarray(0, cap)
    return value
  })
}

function buildCases(abi, engine, spec) {
  const bytesValues = bytesBoundaryValues(abi, spec)
  const base = spec.params.map(baselineValue)
  const cases = []

  cases.push(['baseline', base])
  cases.push(['alternate', spec.params.map(type => {
    if (type === 'bytes') return 'A'.repeat(32)
    if (type === 'bool') return true
    if (type === 'f64') return -1
    if (type === 'unit') return undefined
    return 3
  })])
  cases.push(['malformed-all', spec.params.map(type => {
    if (type === 'bytes') return Uint8Array.from([0xff, 0x80, 0x00, 0xfe])
    if (type === 'bool') return true
    if (type === 'f64') return NaN
    if (type === 'unit') return undefined
    return 3
  })])

  // Per-parameter boundary/malformed sweep so large parameter lists stay fast.
  for (let i = 0; i < spec.params.length; i++) {
    const type = spec.params[i]
    const values = type === 'bytes' ? bytesValues : BOUNDARY_VALUES[type]
    assert.ok(Array.isArray(values), `${engine}.${spec.name}: no boundary values for ${type}`)
    for (const value of values) {
      const args = base.slice()
      args[i] = value
      cases.push([`param${i}:${type}:${showValue(value)}`, args])
    }
  }

  // Deterministic pseudo-random combinations exercise multi-parameter edges.
  let seed = hashSeed(`${engine}/${spec.name}`)
  const next = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed
  }
  for (let round = 0; round < 12; round++) {
    const args = spec.params.map(type => {
      if (type === 'bytes') {
        if (next() & 1) {
          let text = ''
          const length = next() % 24
          for (let i = 0; i < length; i++) text += String.fromCharCode(next() % 0x300)
          return text
        }
        const bytes = new Uint8Array(next() % 24)
        for (let i = 0; i < bytes.length; i++) bytes[i] = next() & 255
        return bytes
      }
      const values = BOUNDARY_VALUES[type] ?? [0]
      return values[next() % values.length]
    })
    cases.push([`random${round}`, args])
  }

  return cases
}

function sameResult(left, right) {
  if (Object.is(left, right)) return true
  return Number.isNaN(left) && Number.isNaN(right)
}

test('Wave 7 contract covers exactly the 19 requested Blood Wasm engines', () => {
  assert.equal(W7_ENGINES.length, 19)
  assert.equal(new Set(W7_ENGINES).size, 19)
  for (const name of W7_ENGINES) {
    const pkg = resolve(root, 'blood', name)
    assert.ok(existsSync(resolve(pkg, 'package.blood')), `${name}: missing package.blood`)
    assert.ok(existsSync(resolve(pkg, 'abi.json')), `${name}: missing abi.json`)
    assert.ok(existsSync(resolve(pkg, 'src/lib.blood')), `${name}: missing src/lib.blood`)
    assert.ok(existsSync(resolve(root, 'runtime/wasm', `${name}.mjs`)), `${name}: missing runtime module`)
  }
})

for (const name of W7_ENGINES) {
  test(`${name}: pure contract, dual-instance isolation and trap-free boundary inputs`, async t => {
    const pkg = resolve(root, 'blood', name)
    const generatedPath = resolve(root, 'runtime/wasm', `${name}.mjs`)
    const abi = JSON.parse(readFileSync(resolve(pkg, 'abi.json'), 'utf8'))
    const manifest = readFileSync(resolve(pkg, 'package.blood'), 'utf8')
    const generated = readFileSync(generatedPath, 'utf8')

    // --- Static contract -------------------------------------------------
    assert.equal(abi.name, name)
    assert.ok(Array.isArray(abi.imports), `${name}: abi.imports must be an array`)
    assert.equal(abi.imports.length, 0, `${name}: ABI declares host imports`)

    assert.match(manifest, new RegExp(`name:\\s*"${escapeRegExp(name)}"`))
    assert.doesNotMatch(manifest, /ld_flags|Link\s*\{/, `${name}: package links native code`)

    const allFiles = walk(pkg)
    const nativeSources = allFiles.filter(file => /\.(?:c|cpp)$/i.test(file))
    assert.deepEqual(nativeSources, [], `${name}: package contains .c/.cpp files`)

    const bloodSources = allFiles.filter(file =>
      file.endsWith('.blood') && !file.split(/[\\/]/).includes('.blood'))
    assert.ok(bloodSources.length > 0, `${name}: no .blood source files found`)
    for (const file of bloodSources) {
      const text = readFileSync(file, 'utf8')
      assert.doesNotMatch(text, /std\.Unsafe/, `${name}: ${file} uses std.Unsafe`)
      assert.doesNotMatch(text, /@unsafe/, `${name}: ${file} uses @unsafe`)
      assert.doesNotMatch(text, /\bUnsafe\b/, `${name}: ${file} references Unsafe`)
    }

    // Generated wrapper and embedded Wasm module must match the ABI and be import-free.
    assert.match(generated, new RegExp(
      `^// Generated from blood/${escapeRegExp(name)}/ by scripts/compile-blood\\.mjs\\.`,
    ))
    const encodedMatch = generated.match(/bloodModule\('([^']+)'/)
    assert.ok(encodedMatch, `${name}: runtime module is missing bloodModule() bytes`)
    const wasmModule = new WebAssembly.Module(Buffer.from(encodedMatch[1], 'base64'))
    assert.deepEqual(WebAssembly.Module.imports(wasmModule), [],
      `${name}: compiled Wasm module has host imports`)
    const wasmFunctions = new Set(
      WebAssembly.Module.exports(wasmModule)
        .filter(spec => spec.kind === 'function')
        .map(spec => spec.name),
    )
    for (const spec of abi.exports) {
      assert.ok(wasmFunctions.has(spec.wasm ?? spec.name),
        `${name}: compiled Wasm is missing export ${spec.wasm ?? spec.name}`)
    }

    // Every @export annotation must be declared in the ABI (and vice versa).
    const exportSources = bloodSources.filter(file => !file.endsWith('_tests.blood'))
    const annotated = []
    for (const file of exportSources) {
      const text = readFileSync(file, 'utf8')
      for (const match of text.matchAll(/@export\("([^"]+)"\)/g)) annotated.push(match[1])
    }
    const declared = abi.exports.map(spec => spec.name)
    assert.deepEqual([...annotated].sort(), [...declared].sort(),
      `${name}: source @export annotations differ from abi.json`)

    // --- Dual-instance instantiation & isolation -------------------------
    const factory = (await import(pathToFileURL(generatedPath).href)).default
    const first = factory({})
    const second = factory({})
    for (const [label, api] of [['first', first], ['second', second]]) {
      assert.equal(api.blood, true, `${name}: ${label} instance .blood !== true`)
      assert.equal(typeof api.raw, 'object', `${name}: ${label} instance missing raw exports`)
      assert.ok(api.raw.memory instanceof WebAssembly.Memory,
        `${name}: ${label} instance missing WebAssembly.Memory`)
      for (const spec of abi.exports) {
        assert.equal(typeof api[spec.name], 'function',
          `${name}: ${label} instance missing ABI export ${spec.name}`)
        assert.equal(typeof api.raw[spec.wasm ?? spec.name], 'function',
          `${name}: ${label} instance missing raw export ${spec.wasm ?? spec.name}`)
      }
    }
    assert.notEqual(first, second)
    assert.notEqual(first.raw, second.raw)
    assert.notEqual(first.raw.memory, second.raw.memory)
    assert.notEqual(first.raw.memory.buffer, second.raw.memory.buffer)

    if (abi.ws && abi.ws.count > 0) {
      const expectedBytes = abi.ws.kind === 'cells' ? abi.ws.count * 8 : abi.ws.count
      for (const [label, api] of [['first', first], ['second', second]]) {
        assert.ok(api.bytes instanceof Uint8Array, `${name}: ${label} missing bytes view`)
        assert.equal(api.bytes.byteLength, expectedBytes,
          `${name}: ${label} workspace byte length ${api.bytes.byteLength} != ${expectedBytes}`)
        if (abi.ws.kind === 'cells') {
          assert.ok(api.cells instanceof BigUint64Array, `${name}: ${label} missing cells view`)
          assert.equal(api.cells.length, abi.ws.count,
            `${name}: ${label} workspace cell count ${api.cells.length} != ${abi.ws.count}`)
        }
      }
      assert.notEqual(first.bytes.buffer, second.bytes.buffer)
      if (abi.ws.kind === 'cells') assert.notEqual(first.cells, second.cells)

      // Mutating one instance's workspace must not be visible in the other.
      if (first.bytes.byteLength > 0) {
        const savedFirst = first.bytes[0]
        const secondBefore = second.bytes[0]
        first.bytes[0] = savedFirst ^ 0xff
        assert.equal(second.bytes[0], secondBefore,
          `${name}: workspace memory leaks between instances`)
        first.bytes[0] = savedFirst
      }
    } else {
      assert.equal(first.bytes, undefined, `${name}: unexpected workspace bytes view`)
      assert.equal(first.cells, undefined, `${name}: unexpected workspace cells view`)
    }

    // --- Boundary / malformed input resilience ---------------------------
    // Interleave both instances with identical inputs. Any thrown error,
    // especially WebAssembly.RuntimeError, is a trap failure; outputs must
    // also stay identical between isolated instances.
    let callCount = 0
    let failureCount = 0
    const failures = []
    const recordFailure = detail => {
      failureCount++
      if (failures.length < 8) failures.push(detail)
    }

    for (const spec of abi.exports) {
      const fnFirst = first[spec.name]
      const fnSecond = second[spec.name]
      const cases = buildCases(abi, name, spec)
      for (const [label, args] of cases) {
        callCount++
        let resultFirst
        let resultSecond
        let errorFirst
        let errorSecond
        try { resultFirst = fnFirst(...args) } catch (error) { errorFirst = error }
        try { resultSecond = fnSecond(...args) } catch (error) { errorSecond = error }

        if (errorFirst || errorSecond) {
          for (const [which, error] of [['first', errorFirst], ['second', errorSecond]]) {
            if (!error) continue
            const trap = error instanceof WebAssembly.RuntimeError
            recordFailure({
              export: spec.name,
              case: label,
              instance: which,
              kind: trap ? 'WebAssembly trap' : 'throw',
              error: `${error.name}: ${error.message}`,
              args: args.map(showValue),
            })
          }
          continue
        }
        if (!sameResult(resultFirst, resultSecond)) {
          recordFailure({
            export: spec.name,
            case: label,
            kind: 'instance result mismatch',
            first: showValue(resultFirst),
            second: showValue(resultSecond),
            args: args.map(showValue),
          })
        }
      }
    }

    assert.equal(failureCount, 0,
      `${name}: ${failureCount} boundary/malformed failures out of ${callCount} export calls:\n` +
      failures.map(failure => JSON.stringify(failure)).join('\n'))
    t.diagnostic(
      `${name}: ${abi.exports.length} exports, ${callCount} boundary/malformed calls x2 instances, ` +
      `0 traps, 0 mismatches`,
    )
  })
}
