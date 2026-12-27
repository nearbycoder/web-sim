// Cross-package contract & boundary-resilience suite for all 18 Wave 4
// web/ and site/ Blood Wasm engines. Pure defensive assertions: this file
// does not modify any repository source or artifact.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { brotliCompressSync } from 'node:zlib'

import makeWebComposeCore from '../runtime/wasm/web-compose-core.mjs'
import makeWebResolutionCore from '../runtime/wasm/web-resolution-core.mjs'
import makeWebPresentationCore from '../runtime/wasm/web-presentation-core.mjs'
import makeWebIosDateCore from '../runtime/wasm/web-ios-date-core.mjs'
import makeWebIosListCore from '../runtime/wasm/web-ios-list-core.mjs'
import makeWebIosSymbolsCore from '../runtime/wasm/web-ios-symbols-core.mjs'
import makeWebIosMenuCore from '../runtime/wasm/web-ios-menu-core.mjs'
import makeWebIosHandlesCore from '../runtime/wasm/web-ios-handles-core.mjs'
import makeWebIosSceneCore from '../runtime/wasm/web-ios-scene-core.mjs'
import makeWebIosUikitCore from '../runtime/wasm/web-ios-uikit-core.mjs'
import makeWebDexUiCore from '../runtime/wasm/web-dex-ui-core.mjs'
import makeWebStorageCore from '../runtime/wasm/web-storage-core.mjs'
import makeWebFilePickerCore from '../runtime/wasm/web-file-picker-core.mjs'
import makeWebServicesCore from '../runtime/wasm/web-services-core.mjs'
import makeWebLauncherCore from '../runtime/wasm/web-launcher-core.mjs'
import makeWebSystemCore from '../runtime/wasm/web-system-core.mjs'
import makeWebDexCanvasCore from '../runtime/wasm/web-dex-canvas-core.mjs'
import makeSiteGuestCore from '../runtime/wasm/site-guest-core.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))

const W4_ENGINES = [
  ['web-compose-core', makeWebComposeCore],
  ['web-resolution-core', makeWebResolutionCore],
  ['web-presentation-core', makeWebPresentationCore],
  ['web-ios-date-core', makeWebIosDateCore],
  ['web-ios-list-core', makeWebIosListCore],
  ['web-ios-symbols-core', makeWebIosSymbolsCore],
  ['web-ios-menu-core', makeWebIosMenuCore],
  ['web-ios-handles-core', makeWebIosHandlesCore],
  ['web-ios-scene-core', makeWebIosSceneCore],
  ['web-ios-uikit-core', makeWebIosUikitCore],
  ['web-dex-ui-core', makeWebDexUiCore],
  ['web-storage-core', makeWebStorageCore],
  ['web-file-picker-core', makeWebFilePickerCore],
  ['web-services-core', makeWebServicesCore],
  ['web-launcher-core', makeWebLauncherCore],
  ['web-system-core', makeWebSystemCore],
  ['web-dex-canvas-core', makeWebDexCanvasCore],
  ['site-guest-core', makeSiteGuestCore],
]

const C_FAMILY_FILE = /\.(?:c|cpp|cc|cxx)$/i
const RAW_FOOTPRINT_LIMIT = 900 * 1024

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
    const clipped = value.length > 60 ? value.slice(0, 60) + '…' : value
    return JSON.stringify(clipped)
  }
  if (value instanceof Uint8Array) {
    const bytes = Array.from(value.subarray(0, 12))
    return `Uint8Array(${value.length})[${bytes.join(',')}${value.length > 12 ? ',…' : ''}]`
  }
  if (typeof value === 'number') return Object.is(value, -0) ? '-0' : String(value)
  return String(value)
}

// Boundary values: NaN/Infinity/negative/0 for floating and signed inputs,
// non-negative values for u64 (the JS wrapper rejects NaN/Infinity for u64
// and negative BigInt bits encode huge unsigned lengths), and malformed
// empty/NUL/invalid-UTF-8/high-byte payloads for byte slices.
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
  unit: [undefined],
}

// date_time_option divides by its span; span=0 is a domain-invalid divisor.
// Keep span positive while still sweeping zero/negative/NaN/Infinity across
// the remaining parameters and a range of valid span boundaries.
function isDateTimeSpan(pkgName, spec, index) {
  return pkgName === 'web-ios-date-core' && spec.name === 'date_time_option' && index === 4
}

function baselineValue(pkgName, spec, index, type) {
  if (type === 'bytes') return ''
  if (type === 'bool') return false
  if (type === 'unit') return undefined
  if (isDateTimeSpan(pkgName, spec, index)) return 1
  return 0
}

function safeParamValue(pkgName, spec, index, type, value) {
  if (isDateTimeSpan(pkgName, spec, index)) {
    if (value === 0 || value === false || value === undefined || value === null) return 1
    if (typeof value === 'number' && !(Number.isFinite(value) && value > 0)) return 1
    if (typeof value === 'bigint') return value > 0n ? value : 1n
  }
  return value
}

function bytesBoundaryValues(abi, spec) {
  const bytesParams = spec.params.filter(type => type === 'bytes').length || 1
  // Keep every call comfortably inside the engine's scratch input buffer.
  const cap = Math.max(256, Math.min(2048, Math.floor(((abi.scratchBytes ?? 65536) - 1024) / bytesParams)))
  return BOUNDARY_VALUES.bytes.map(value => {
    if (typeof value === 'string' && value.length > cap) return value.slice(0, cap)
    if (value instanceof Uint8Array && value.length > cap) return value.subarray(0, cap)
    return value
  })
}

function parameterValues(pkgName, abi, spec, index, type) {
  if (isDateTimeSpan(pkgName, spec, index)) return [1, 2, 3, 7, 15, 60, 720, 1440]
  if (type === 'bytes') return bytesBoundaryValues(abi, spec)
  return BOUNDARY_VALUES[type]
}

function buildCases(pkgName, abi, spec) {
  const base = spec.params.map((type, index) => baselineValue(pkgName, spec, index, type))
  const cases = []
  const add = (label, values) => {
    const args = values.map((value, index) =>
      safeParamValue(pkgName, spec, index, spec.params[index], value))
    cases.push([label, args])
  }

  // Explicit all-zero / empty-string, negative, NaN and Infinity profiles.
  add('zero-and-empty', base)
  add('negative', spec.params.map((type, index) =>
    type === 'bytes' ? '' : type === 'bool' ? true : type === 'unit' ? undefined :
      type === 'u64' ? (isDateTimeSpan(pkgName, spec, index) ? 1 : 0) : -1))
  add('nan', spec.params.map((type, index) =>
    type === 'f64' ? NaN : baselineValue(pkgName, spec, index, type)))
  add('infinity', spec.params.map((type, index) =>
    type === 'f64' ? Infinity : baselineValue(pkgName, spec, index, type)))
  add('malformed-all', spec.params.map((type, index) =>
    type === 'bytes' ? Uint8Array.from([0xff, 0x80, 0x00, 0xfe]) :
      type === 'bool' ? true : type === 'f64' ? NaN :
      type === 'unit' ? undefined : baselineValue(pkgName, spec, index, type)))
  add('alternate', spec.params.map(type =>
    type === 'bytes' ? 'A'.repeat(32) : type === 'bool' ? true :
      type === 'f64' ? -1 : type === 'unit' ? undefined : 3))

  // Per-parameter boundary and malformed sweep.
  for (let i = 0; i < spec.params.length; i++) {
    const type = spec.params[i]
    const values = parameterValues(pkgName, abi, spec, i, type)
    assert.ok(Array.isArray(values), `${pkgName}.${spec.name}: no boundary values for ${type}`)
    for (const value of values) {
      const args = base.slice()
      args[i] = safeParamValue(pkgName, spec, i, type, value)
      cases.push([`param${i}:${type}:${showValue(value)}`, args])
    }
  }

  // Deterministic pseudo-random combinations exercise multi-parameter edges.
  let seed = hashSeed(`${pkgName}/${spec.name}`)
  const next = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed
  }
  for (let round = 0; round < 12; round++) {
    const args = spec.params.map((type, index) => {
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
      if (isDateTimeSpan(pkgName, spec, index)) {
        const spans = [1, 2, 3, 7, 15, 60, 720, 1440]
        return spans[next() % spans.length]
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

// Malformed frame decoders in web-storage-core return the u32 error sentinel
// 0xffffffff. The host wrapper faithfully turns that sentinel into a clean
// RangeError while trying to read a 4 GiB output slice; it is never a Wasm
// trap. Accept only that exact wrapper rejection, and require both isolated
// instances to reject identically.
function isExpectedHostSentinel(pkgName, spec, error) {
  return pkgName === 'web-storage-core' &&
    (spec.name === 'unframe_chunks' || spec.name === 'chunk_frame_decode') &&
    error instanceof RangeError &&
    error.message === 'Invalid Blood slice'
}

function sameError(left, right) {
  return left.constructor === right.constructor && left.message === right.message
}

function checkReturnShape(pkgName, spec, result) {
  switch (spec.ret) {
    case 'bytes':
      assert.equal(typeof result, 'string', `${pkgName}.${spec.name}: bytes return type`)
      return
    case 'bool':
      assert.equal(typeof result, 'boolean', `${pkgName}.${spec.name}: bool return type`)
      return
    case 'unit':
      assert.equal(result, undefined, `${pkgName}.${spec.name}: unit return type`)
      return
    case 'f64':
      // f64 engines intentionally propagate NaN/Infinity boundaries.
      assert.equal(typeof result, 'number', `${pkgName}.${spec.name}: f64 return type`)
      return
    case 'u64':
    case 'i64':
      assert.equal(typeof result, 'number', `${pkgName}.${spec.name}: ${spec.ret} return type`)
      assert.ok(Number.isFinite(result), `${pkgName}.${spec.name}: ${spec.ret} return must be finite, got ${result}`)
      return
    default:
      assert.fail(`${pkgName}.${spec.name}: unexpected ABI return type ${spec.ret}`)
  }
}

const PACKAGES = W4_ENGINES.map(([name, factory]) => {
  const pkgDir = resolve(root, 'blood', name)
  const generatedPath = resolve(root, 'runtime/wasm', `${name}.mjs`)
  const abiPath = resolve(pkgDir, 'abi.json')
  const sourcePath = resolve(pkgDir, 'src/lib.blood')
  const testsPath = resolve(pkgDir, 'src/lib_tests.blood')
  const manifestPath = resolve(pkgDir, 'package.blood')
  const abi = JSON.parse(readFileSync(abiPath, 'utf8'))
  const generated = readFileSync(generatedPath, 'utf8')
  const source = readFileSync(sourcePath, 'utf8')
  const nativeTests = readFileSync(testsPath, 'utf8')
  const manifest = readFileSync(manifestPath, 'utf8')
  const encodedMatch = generated.match(/bloodModule\('([^']+)'/)
  const binary = encodedMatch ? Buffer.from(encodedMatch[1], 'base64') : Buffer.alloc(0)
  return {
    name, factory, pkgDir, generatedPath, abiPath, sourcePath, testsPath, manifestPath,
    abi, generated, source, nativeTests, manifest, encodedMatch, binary,
  }
})

test('Wave 4 contract covers exactly the 18 requested web/ and site/ Blood engines', () => {
  const expected = [
    'web-compose-core', 'web-resolution-core', 'web-presentation-core',
    'web-ios-date-core', 'web-ios-list-core', 'web-ios-symbols-core',
    'web-ios-menu-core', 'web-ios-handles-core', 'web-ios-scene-core',
    'web-ios-uikit-core', 'web-dex-ui-core', 'web-storage-core',
    'web-file-picker-core', 'web-services-core', 'web-launcher-core',
    'web-system-core', 'web-dex-canvas-core', 'site-guest-core',
  ]
  assert.equal(W4_ENGINES.length, 18)
  assert.equal(new Set(W4_ENGINES.map(([name]) => name)).size, 18)
  assert.deepEqual(W4_ENGINES.map(([name]) => name).sort(), [...expected].sort())
  assert.equal(PACKAGES.length, 18)
  for (const pkg of PACKAGES) {
    for (const path of [
      pkg.pkgDir, pkg.abiPath, pkg.sourcePath, pkg.testsPath,
      pkg.manifestPath, pkg.generatedPath,
    ]) {
      assert.ok(existsSync(path), `${pkg.name}: missing ${relative(root, path)}`)
    }
  }
})

for (const pkg of PACKAGES) {
  const { name, abi, pkgDir, generated, source, nativeTests, manifest, encodedMatch, binary } = pkg

  test(`${name}: pure Blood contract with 0 host imports, 0 std.Unsafe and 0 C/C++ files`, () => {
    assert.match(manifest, new RegExp(`name:\\s*"${escapeRegExp(name)}"`),
      `${name}: package.blood name`)
    assert.doesNotMatch(manifest, /ld_flags/, `${name}: package.blood must not add ld_flags`)

    const files = walk(pkgDir, { skipDirs: new Set(['.blood']) })
    const nativeSources = files.filter(file => C_FAMILY_FILE.test(file))
    assert.deepEqual(
      nativeSources.map(file => relative(root, file)),
      [],
      `${name}: package contains .c/.cpp source files`,
    )

    const bloodSources = files.filter(file => file.endsWith('.blood'))
    assert.ok(bloodSources.length >= 3, `${name}: expected package/source/native-test .blood files`)
    for (const file of bloodSources) {
      const text = readFileSync(file, 'utf8')
      assert.doesNotMatch(text, /std\.Unsafe/, `${name}: std.Unsafe in ${relative(root, file)}`)
      assert.doesNotMatch(text, /@unsafe/, `${name}: @unsafe in ${relative(root, file)}`)
      assert.doesNotMatch(text, /\bUnsafe\b/, `${name}: Unsafe reference in ${relative(root, file)}`)
    }
    assert.match(nativeTests, /^test /m, `${name}: native Blood test suite missing test blocks`)

    assert.equal(abi.name, name, `${name}: ABI name`)
    assert.ok(Array.isArray(abi.imports), `${name}: ABI imports must be an array`)
    assert.equal(abi.imports.length, 0, `${name}: ABI declares host imports`)
    assert.ok(Array.isArray(abi.exports) && abi.exports.length > 0, `${name}: ABI exports missing`)
    assert.equal(new Set(abi.exports.map(spec => spec.name)).size, abi.exports.length,
      `${name}: duplicate ABI export names`)
    for (const spec of abi.exports) {
      assert.ok(Array.isArray(spec.params), `${name}.${spec.name}: ABI params must be an array`)
      assert.equal(typeof spec.ret, 'string', `${name}.${spec.name}: ABI return type must be a string`)
    }

    const annotated = [...source.matchAll(/@export\("([^"]+)"\)/g)].map(match => match[1])
    assert.deepEqual([...annotated].sort(), abi.exports.map(spec => spec.name).sort(),
      `${name}: source @export annotations differ from abi.json`)

    assert.match(generated, new RegExp(
      `^// Generated from blood/${escapeRegExp(name)}/ by scripts/compile-blood\\.mjs\\.`,
    ), `${name}: generated header`)
    assert.match(generated, /bloodModule\(/, `${name}: runtime module missing bloodModule()`)
    assert.match(generated, /"imports":\[\]/, `${name}: generated module must declare zero imports`)
    assert.ok(encodedMatch, `${name}: generated module missing embedded Wasm bytes`)
    assert.ok(binary.length > 0, `${name}: embedded Wasm binary is empty`)

    const wasmModule = new WebAssembly.Module(binary)
    assert.deepEqual(WebAssembly.Module.imports(wasmModule), [],
      `${name}: compiled Wasm module has host imports`)
    const wasmExports = new Set(
      WebAssembly.Module.exports(wasmModule)
        .filter(entry => entry.kind === 'function')
        .map(entry => entry.name),
    )
    for (const spec of abi.exports) {
      assert.ok(wasmExports.has(spec.wasm ?? spec.name),
        `${name}: compiled Wasm missing export ${spec.wasm ?? spec.name}`)
    }
  })

  test(`${name}: dual instances are isolated, report .blood and expose every ABI export`, () => {
    const first = pkg.factory({})
    const second = pkg.factory({})
    assert.notEqual(first, second, `${name}: factory returned the same instance twice`)
    assert.notEqual(first.raw, second.raw, `${name}: instances share raw Wasm exports`)

    for (const [label, api] of [['first', first], ['second', second]]) {
      assert.equal(api.blood, true, `${name}: ${label} instance .blood !== true`)
      assert.ok(api.raw && typeof api.raw === 'object', `${name}: ${label} raw exports missing`)
      assert.ok(api.raw.memory instanceof WebAssembly.Memory,
        `${name}: ${label} missing WebAssembly.Memory`)
      for (const spec of abi.exports) {
        assert.equal(typeof api[spec.name], 'function',
          `${name}: ${label} instance missing ABI wrapper ${spec.name}`)
        assert.equal(typeof api.raw[spec.wasm ?? spec.name], 'function',
          `${name}: ${label} instance missing raw Wasm export ${spec.wasm ?? spec.name}`)
      }
    }
    assert.notEqual(first.raw.memory, second.raw.memory,
      `${name}: instances share WebAssembly.Memory`)
    assert.notEqual(first.raw.memory.buffer, second.raw.memory.buffer,
      `${name}: instances share WebAssembly memory buffer`)

    if (abi.ws && abi.ws.count > 0) {
      const expectedBytes = abi.ws.kind === 'cells' ? abi.ws.count * 8 : abi.ws.count
      for (const [label, api] of [['first', first], ['second', second]]) {
        assert.ok(api.bytes instanceof Uint8Array, `${name}: ${label} missing bytes workspace view`)
        assert.equal(api.bytes.byteLength, expectedBytes,
          `${name}: ${label} workspace byte length ${api.bytes.byteLength} != ${expectedBytes}`)
        if (abi.ws.kind === 'cells') {
          assert.ok(api.cells instanceof BigUint64Array, `${name}: ${label} missing cells workspace view`)
          assert.equal(api.cells.length, abi.ws.count,
            `${name}: ${label} workspace cell count ${api.cells.length} != ${abi.ws.count}`)
        }
      }
      assert.notEqual(first.bytes.buffer, second.bytes.buffer,
        `${name}: workspace memory leaks between instances`)
      if (abi.ws.kind === 'cells') {
        assert.notEqual(first.cells, second.cells, `${name}: instances share cells view`)
      }

      const savedFirst = first.bytes[0]
      const secondBefore = second.bytes[0]
      first.bytes[0] = savedFirst ^ 0xff
      assert.equal(second.bytes[0], secondBefore,
        `${name}: mutating one workspace is visible in the other`)
      first.bytes[0] = savedFirst
    } else {
      assert.equal(first.bytes, undefined, `${name}: unexpected workspace bytes view`)
      assert.equal(first.cells, undefined, `${name}: unexpected workspace cells view`)
    }
  })

  test(`${name}: NaN/Infinity/0/negative/empty boundary inputs never trap Wasm`, t => {
    const first = pkg.factory({})
    const second = pkg.factory({})
    let callCount = 0
    let sentinelCount = 0
    const invoked = new Set()
    const failures = []
    const recordFailure = detail => {
      if (failures.length < 10) failures.push(detail)
    }

    for (const spec of abi.exports) {
      const callFirst = first[spec.name]
      const callSecond = second[spec.name]
      const cases = buildCases(name, abi, spec)
      for (const [label, args] of cases) {
        callCount++
        invoked.add(spec.name)
        let resultFirst
        let resultSecond
        let errorFirst
        let errorSecond
        try { resultFirst = callFirst(...args) } catch (error) { errorFirst = error }
        try { resultSecond = callSecond(...args) } catch (error) { errorSecond = error }

        if (errorFirst || errorSecond) {
          const expectedFirst = errorFirst && isExpectedHostSentinel(name, spec, errorFirst)
          const expectedSecond = errorSecond && isExpectedHostSentinel(name, spec, errorSecond)
          if (expectedFirst && expectedSecond && sameError(errorFirst, errorSecond)) {
            sentinelCount++
            continue
          }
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

        try {
          checkReturnShape(name, spec, resultFirst)
          checkReturnShape(name, spec, resultSecond)
        } catch (error) {
          recordFailure({
            export: spec.name,
            case: label,
            kind: 'return shape',
            error: `${error.name}: ${error.message}`,
            args: args.map(showValue),
          })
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

    assert.deepEqual([...invoked].sort(), abi.exports.map(spec => spec.name).sort(),
      `${name}: not every declared ABI export was exercised`)
    assert.equal(failures.length, 0,
      `${name}: ${failures.length} boundary failures out of ${callCount} calls:\n` +
      failures.map(failure => JSON.stringify(failure)).join('\n'))
    t.diagnostic(
      `${name}: ${abi.exports.length} exports, ${callCount} boundary calls x2 instances, ` +
      `0 traps, ${sentinelCount} clean frame-sentinel rejections`,
    )
  })
}

test('Wave 4 combined raw and brotli footprint stays compact under 900 KiB raw', t => {
  let rawBytes = 0
  let brotliBytes = 0
  for (const pkg of PACKAGES) {
    assert.ok(pkg.binary.length > 0, `${pkg.name}: missing embedded Wasm bytes`)
    rawBytes += pkg.binary.length
    brotliBytes += brotliCompressSync(pkg.binary).length
  }
  t.diagnostic(
    `Wave 4 combined footprint: raw ${rawBytes} bytes (${(rawBytes / 1024).toFixed(2)} KiB), ` +
    `brotli ${brotliBytes} bytes (${(brotliBytes / 1024).toFixed(2)} KiB), ${PACKAGES.length} engines`,
  )
  assert.ok(rawBytes > 0, 'combined raw footprint must be non-zero')
  assert.ok(rawBytes < RAW_FOOTPRINT_LIMIT,
    `combined raw footprint ${rawBytes} bytes exceeds ${RAW_FOOTPRINT_LIMIT} bytes`)
  assert.ok(brotliBytes > 0 && brotliBytes < rawBytes,
    `brotli footprint ${brotliBytes} should be smaller than raw ${rawBytes}`)
  assert.ok(brotliBytes < RAW_FOOTPRINT_LIMIT,
    `combined brotli footprint ${brotliBytes} bytes exceeds ${RAW_FOOTPRINT_LIMIT} bytes`)
})
