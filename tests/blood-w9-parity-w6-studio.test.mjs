// Wave 9 parity/security contract suite for all 19 Wave 6 Studio Wasm engines.
// Pure defensive assertions: no repository files are modified by this test.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import makeStudioImportCore from '../runtime/wasm/studio-import-core.mjs'
import makeStudioBuildAndroid from '../runtime/wasm/studio-build-android.mjs'
import makeStudioBuildIos from '../runtime/wasm/studio-build-ios.mjs'
import makeStudioBuildRunner from '../runtime/wasm/studio-build-runner.mjs'
import makeStudioExportIos from '../runtime/wasm/studio-export-ios.mjs'
import makeStudioExportAndroid from '../runtime/wasm/studio-export-android.mjs'
import makeStudioExportGuide from '../runtime/wasm/studio-export-guide.mjs'
import makeStudioAgentBridge from '../runtime/wasm/studio-agent-bridge.mjs'
import makeStudioAgentClient from '../runtime/wasm/studio-agent-client.mjs'
import makeStudioServerCore from '../runtime/wasm/studio-server-core.mjs'
import makeStudioHostProject from '../runtime/wasm/studio-host-project.mjs'
import makeStudioHostDevice from '../runtime/wasm/studio-host-device.mjs'
import makeStudioDeviceAdb from '../runtime/wasm/studio-device-adb.mjs'
import makeStudioDeviceXcode from '../runtime/wasm/studio-device-xcode.mjs'
import makeStudioDeviceEmulator from '../runtime/wasm/studio-device-emulator.mjs'
import makeStudioTemplatesCore from '../runtime/wasm/studio-templates-core.mjs'
import makeSwiftLexerCore from '../runtime/wasm/swift-lexer-core.mjs'
import makeKotlinLexerCore from '../runtime/wasm/kotlin-lexer-core.mjs'
import makeCodeDiffCore from '../runtime/wasm/code-diff-core.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))

const WAVE6_STUDIO_ENGINES = [
  ['studio-import-core', makeStudioImportCore],
  ['studio-build-android', makeStudioBuildAndroid],
  ['studio-build-ios', makeStudioBuildIos],
  ['studio-build-runner', makeStudioBuildRunner],
  ['studio-export-ios', makeStudioExportIos],
  ['studio-export-android', makeStudioExportAndroid],
  ['studio-export-guide', makeStudioExportGuide],
  ['studio-agent-bridge', makeStudioAgentBridge],
  ['studio-agent-client', makeStudioAgentClient],
  ['studio-server-core', makeStudioServerCore],
  ['studio-host-project', makeStudioHostProject],
  ['studio-host-device', makeStudioHostDevice],
  ['studio-device-adb', makeStudioDeviceAdb],
  ['studio-device-xcode', makeStudioDeviceXcode],
  ['studio-device-emulator', makeStudioDeviceEmulator],
  ['studio-templates-core', makeStudioTemplatesCore],
  ['swift-lexer-core', makeSwiftLexerCore],
  ['kotlin-lexer-core', makeKotlinLexerCore],
  ['code-diff-core', makeCodeDiffCore],
]

const PACKAGES = WAVE6_STUDIO_ENGINES.map(([name, make]) => {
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
  return { name, make, pkgDir, generatedPath, abiPath, sourcePath, testsPath, manifestPath, abi, generated, source, nativeTests, manifest }
})

function walkFiles(directory) {
  const files = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name)
    if (entry.isDirectory()) files.push(...walkFiles(path))
    else if (entry.isFile()) files.push(path)
  }
  return files
}

const C_FAMILY_FILE = /\.(?:c|cpp|cc|cxx)$/i

const HOSTILE_INPUTS = [
  ['path traversal ../', '../'],
  ['path traversal absolute-ish', '../../etc/passwd'],
  ['path traversal embedded', 'a/../../b'],
  ['windows path traversal', '..\\..\\windows\\win.ini'],
  ['percent-encoded traversal', '%2e%2e%2fsecret'],
  ['NUL embedded', 'foo\0bar'],
  ['NUL only', '\0'],
  ['traversal plus NUL', '../\0/admin'],
  ['malformed JSON open brace', '{'],
  ['malformed JSON key', '{"a":'],
  ['malformed JSON array', '[1,2,'],
  ['malformed JSON lone surrogate escape', '{"a":"\\uD800"}'],
  ['malformed XML unclosed tag', '<manifest'],
  ['malformed XML mismatched tags', '<a><b></a>'],
  ['malformed XML DOCTYPE/ENTITY', '<!DOCTYPE x [<!ENTITY y "z">]>'],
  ['malformed XML unclosed comment', '<!-- unclosed'],
  ['malformed Swift unterminated string', 'func { """unterminated'],
  ['malformed Swift unclosed block comment', '/* unclosed swift'],
  ['malformed Swift incomplete @main', '@main struct App {'],
  ['malformed Kotlin unclosed block comment', 'fun { /* unclosed kotlin'],
  ['malformed Kotlin unterminated string', '"unterminated kotlin'],
  ['invalid UTF-8 plus traversal/NUL', new Uint8Array([0xff, 0xfe, 0x00, 0x2e, 0x2e, 0x2f])],
  ['long whitespace', ' '.repeat(200)],
  ['long ASCII', 'a'.repeat(1000)],
  ['many newlines', '\n'.repeat(50)],
]

function argVariants(spec) {
  const boolCount = spec.params.filter(type => type === 'bool').length
  const variants = []
  for (let mask = 0; mask < (1 << boolCount); mask++) {
    for (const numeric of [0, 1, 2]) variants.push({ mask, numeric })
  }
  return variants
}

function buildArgs(spec, payload, variant) {
  let boolIndex = 0
  return spec.params.map(type => {
    if (type === 'bytes') return payload
    if (type === 'bool') return Boolean(variant.mask & (1 << boolIndex++))
    return variant.numeric
  })
}

function assertReturnShape(pkgName, spec, result) {
  switch (spec.ret) {
    case 'bytes':
      assert.equal(typeof result, 'string', `${pkgName}.${spec.name} bytes return type`)
      break
    case 'bool':
      assert.equal(typeof result, 'boolean', `${pkgName}.${spec.name} bool return type`)
      break
    case 'unit':
      assert.equal(result, undefined, `${pkgName}.${spec.name} unit return type`)
      break
    default:
      assert.equal(typeof result, 'number', `${pkgName}.${spec.name} numeric return type`)
      assert.ok(Number.isFinite(result), `${pkgName}.${spec.name} numeric result must be finite`)
      break
  }
}

function describePayload(payload) {
  if (typeof payload === 'string') {
    return JSON.stringify(payload.length > 80 ? payload.slice(0, 80) + '...' : payload)
  }
  return `Uint8Array([${Array.from(payload).join(',')}])`
}

test('Wave 6 Studio engine inventory covers exactly 19 unique Wasm packages', () => {
  const expected = [
    'studio-import-core',
    'studio-build-android',
    'studio-build-ios',
    'studio-build-runner',
    'studio-export-ios',
    'studio-export-android',
    'studio-export-guide',
    'studio-agent-bridge',
    'studio-agent-client',
    'studio-server-core',
    'studio-host-project',
    'studio-host-device',
    'studio-device-adb',
    'studio-device-xcode',
    'studio-device-emulator',
    'studio-templates-core',
    'swift-lexer-core',
    'kotlin-lexer-core',
    'code-diff-core',
  ]
  assert.equal(PACKAGES.length, 19)
  assert.deepEqual(PACKAGES.map(pkg => pkg.name).sort(), [...expected].sort())
  assert.equal(new Set(PACKAGES.map(pkg => pkg.name)).size, 19)
})

for (const pkg of PACKAGES) {
  const { name, abi, pkgDir } = pkg

  test(`${name}: pure Blood engine with 0 host imports, 0 std.Unsafe and 0 C/C++ files`, () => {
    for (const path of [pkg.pkgDir, pkg.abiPath, pkg.sourcePath, pkg.testsPath, pkg.manifestPath, pkg.generatedPath]) {
      assert.ok(existsSync(path), `${name}: missing ${relative(root, path)}`)
    }
    assert.match(pkg.manifest, new RegExp(`name:\\s*"${name}"`), `${name}: package.blood name`)
    assert.doesNotMatch(pkg.manifest, /ld_flags/, `${name}: package.blood must not add ld_flags`)

    const files = walkFiles(pkgDir)
    const cFiles = files.filter(file => C_FAMILY_FILE.test(file))
    assert.deepEqual(
      cFiles.map(file => relative(root, file)),
      [],
      `${name}: found C/C++ source file(s) in package`,
    )

    const bloodSources = files.filter(file => file.endsWith('.blood'))
    assert.ok(bloodSources.length >= 3, `${name}: expected package/source/native test .blood files`)
    for (const file of bloodSources) {
      assert.doesNotMatch(
        readFileSync(file, 'utf8'),
        /std\.Unsafe/,
        `${name}: std.Unsafe found in ${relative(root, file)}`,
      )
    }
    assert.doesNotMatch(pkg.source, /std\.Unsafe/, `${name}: std.Unsafe in src/lib.blood`)
    assert.doesNotMatch(pkg.nativeTests, /std\.Unsafe/, `${name}: std.Unsafe in src/lib_tests.blood`)

    assert.equal(abi.name, name, `${name}: ABI name`)
    assert.ok(abi.opt === 's' || abi.opt === 'z', `${name}: ABI optimization level`)
    assert.deepEqual(abi.imports, [], `${name}: ABI declares host imports`)
    assert.ok(Array.isArray(abi.exports) && abi.exports.length > 0, `${name}: ABI exports missing`)

    const sourceExports = [...pkg.source.matchAll(/@export\("([^"]+)"\)/g)].map(match => match[1])
    assert.equal(sourceExports.length, abi.exports.length, `${name}: @export count must match ABI`)
    for (const spec of abi.exports) {
      assert.ok(sourceExports.includes(spec.name), `${name}: ABI export ${spec.name} missing @export`)
      assert.ok(Array.isArray(spec.params), `${name}.${spec.name}: ABI params`)
      assert.equal(typeof spec.ret, 'string', `${name}.${spec.name}: ABI return type`)
    }

    assert.match(
      pkg.generated,
      /^\/\/ Generated from blood\/[^/]+\/ by scripts\/compile-blood\.mjs\./,
      `${name}: generated header`,
    )
    const encodedMatch = pkg.generated.match(/bloodModule\('([^']+)'/)
    assert.ok(encodedMatch, `${name}: generated module missing embedded Wasm bytes`)
    const binary = Buffer.from(encodedMatch[1], 'base64')
    assert.ok(binary.length > 0 && binary.length < 4 * 1024 * 1024, `${name}: unexpected Wasm byte size`)
    const wasmModule = new WebAssembly.Module(binary)
    assert.deepEqual(
      WebAssembly.Module.imports(wasmModule),
      [],
      `${name}: Wasm module imports host symbols`,
    )
    const wasmExports = new Set(WebAssembly.Module.exports(wasmModule).map(entry => entry.name))
    for (const spec of abi.exports) {
      assert.ok(
        wasmExports.has(spec.wasm ?? spec.name),
        `${name}: Wasm binary missing export ${spec.wasm ?? spec.name}`,
      )
    }
  })

  test(`${name}: dual instances instantiate cleanly and expose every declared ABI export`, () => {
    const first = pkg.make({})
    const second = pkg.make({})
    assert.notEqual(first, second, `${name}: factory returned the same instance twice`)
    assert.notEqual(first.raw, second.raw, `${name}: instances share the same raw Wasm exports`)

    for (const [label, instance] of [['first', first], ['second', second]]) {
      assert.equal(instance.blood, true, `${name}: ${label} instance .blood`)
      assert.ok(instance.raw && typeof instance.raw === 'object', `${name}: ${label} raw exports`)
      for (const spec of abi.exports) {
        assert.equal(
          typeof instance[spec.name],
          'function',
          `${name}: ${label} instance missing ABI wrapper ${spec.name}`,
        )
        assert.equal(
          typeof instance.raw[spec.wasm ?? spec.name],
          'function',
          `${name}: ${label} instance missing Wasm export ${spec.wasm ?? spec.name}`,
        )
      }
    }
  })

  test(`${name}: hostile inputs (traversal, NUL, malformed JSON/XML/Swift/Kotlin) never trap Wasm`, () => {
    const core = pkg.make({})
    const bytesExports = abi.exports.filter(spec => spec.params.includes('bytes'))
    assert.ok(bytesExports.length > 0, `${name}: expected at least one bytes-taking export`)

    let calls = 0
    for (const spec of bytesExports) {
      const variants = argVariants(spec)
      for (const [label, payload] of HOSTILE_INPUTS) {
        for (const variant of variants) {
          const args = buildArgs(spec, payload, variant)
          let result
          try {
            result = core[spec.name](...args)
          } catch (error) {
            assert.fail(
              `${name}.${spec.name} threw/trapped on ${label} payload ${describePayload(payload)} ` +
              `(params=${spec.params.join(',')}, variant=${JSON.stringify(variant)}): ${error?.stack ?? error}`,
            )
          }
          assertReturnShape(name, spec, result)
          calls++
        }
      }
    }
    assert.ok(calls > 0, `${name}: security fuzz made no calls`)
  })
}

test('targeted sanitizers reject path traversal, NUL bytes and malformed source without trapping', () => {
  const importCore = makeStudioImportCore({})
  assert.equal(importCore.path_valid('../etc/passwd'), false)
  assert.equal(importCore.path_valid('a/../b'), false)
  assert.equal(importCore.path_valid('foo\0bar'), false)
  assert.equal(importCore.zip_path_safe('../secret'), false)
  assert.equal(importCore.zip_path_safe('ok/\0evil'), false)

  const serverCore = makeStudioServerCore({})
  assert.equal(serverCore.safe_path('../secret'), false)
  assert.equal(serverCore.path_safe('dir\0/file'), false)
  const filename = serverCore.sanitize_filename('../../\0evil.txt')
  assert.equal(typeof filename, 'string')
  assert.ok(!filename.includes('\0'), 'sanitize_filename must drop NUL bytes')
  assert.ok(!filename.includes('/') && !filename.includes('\\'), 'sanitize_filename must drop path separators')

  const hostProject = makeStudioHostProject({})
  assert.equal(hostProject.valid_path('ios', '../escape'), false)
  assert.equal(hostProject.valid_project_path('ios', '..\\escape'), false)

  const exportIos = makeStudioExportIos({})
  assert.equal(exportIos.sanitize_project_stem('../../x'), 'x')
  assert.equal(exportIos.sanitize_bundle_id('../x'), 'dev.websim.x')

  const exportAndroid = makeStudioExportAndroid({})
  assert.equal(exportAndroid.valid_package('../x'), false)
  assert.equal(exportAndroid.package_name('../x'), '')
  assert.equal(exportAndroid.xml_forbidden('<!DOCTYPE x [<!ENTITY y "z">]>'), true)

  const buildAndroid = makeStudioBuildAndroid({})
  const cleanBuildName = buildAndroid.app_name_sanitize('../Bad\0Name')
  assert.equal(typeof cleanBuildName, 'string')
  assert.ok(!cleanBuildName.includes('\0'))
  assert.ok(!cleanBuildName.includes('/') && !cleanBuildName.includes('\\'))

  const templates = makeStudioTemplatesCore({})
  assert.equal(templates.escape_xml('<x>&"'), '&lt;x&gt;&amp;&quot;')
  assert.equal(templates.escape_json('a"b\\c\n'), 'a\\"b\\\\c\\n')

  const agentClient = makeStudioAgentClient({})
  assert.equal(agentClient.valid_token('a\0b'), false)
  assert.equal(agentClient.normalize_token(' ../x\0 '), '')

  const swift = makeSwiftLexerCore({})
  assert.equal(swift.is_balanced('func {'), false)
  assert.equal(typeof swift.tokenize('func { """unterminated'), 'string')

  const kotlin = makeKotlinLexerCore({})
  assert.equal(kotlin.is_balanced('fun {'), false)
  assert.equal(kotlin.xml_valid('<a>'), false)
  assert.equal(typeof kotlin.lex_kotlin('fun { /* unclosed kotlin'), 'string')
})
