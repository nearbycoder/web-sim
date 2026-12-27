// End-to-end parity test for the pure-Blood Studio pipeline:
// native studio-cli -> Swift/Kotlin lexers & outlines -> code-diff patches ->
// native iOS/Android export engines -> json-schema-core manifest validation.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { parse as parsePlist } from '@plist/parse'
import { strFromU8, unzipSync } from 'fflate'
import makeCodeDiff from '../runtime/wasm/code-diff-core.mjs'
import makeJsonSchemaCore from '../runtime/wasm/json-schema-core.mjs'
import makeKotlinLexer from '../runtime/wasm/kotlin-lexer-core.mjs'
import makeStudioExportAndroid from '../runtime/wasm/studio-export-android.mjs'
import makeStudioExportIos from '../runtime/wasm/studio-export-ios.mjs'
import makeSwiftLexer from '../runtime/wasm/swift-lexer-core.mjs'
import { exportProjects } from '../studio/export/projects.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const studioCli = resolve(root, 'dist/blood/studio-cli')

const swiftEngine = makeSwiftLexer({})
const kotlinEngine = makeKotlinLexer({})
const diffEngine = makeCodeDiff({})
const schemaEngine = makeJsonSchemaCore({})
const iosEngine = makeStudioExportIos({})
const androidxEngine = makeStudioExportAndroid({})

const appName = 'Parity Focus'
const bundleId = 'dev.example.parityfocus'
const template = 'focus'

const projectManifestSchema = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  type: 'object',
  additionalProperties: false,
  required: ['version', 'app', 'ios', 'android'],
  properties: {
    version: { const: 1 },
    app: {
      type: 'object',
      additionalProperties: false,
      required: ['name', 'id'],
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 48 },
        id: { type: 'string', minLength: 3, maxLength: 150 },
      },
    },
    ios: {
      anyOf: [
        { type: 'null' },
        { type: 'object', additionalProperties: { type: 'string', minLength: 1 } },
      ],
    },
    android: {
      anyOf: [
        { type: 'null' },
        { type: 'object', additionalProperties: { type: 'string', minLength: 1 } },
      ],
    },
  },
}

function runCli(args) {
  return spawnSync(studioCli, args, {
    cwd: root,
    encoding: 'utf8',
    timeout: 30000,
  })
}

function runCliJson(args) {
  const result = runCli(args)
  assert.equal(result.stderr, '', `studio-cli stderr: ${result.stderr}`)
  assert.equal(result.status, 0, `studio-cli exit ${result.status}: ${result.stdout || result.stderr}`)
  return JSON.parse(result.stdout)
}

function parseJson(value) {
  return JSON.parse(value)
}

function schemaReport(instanceText) {
  return parseJson(schemaEngine.json_schema_validate(instanceText, JSON.stringify(projectManifestSchema)))
}

function assertSchemaValid(instanceText, label) {
  assert.deepEqual(schemaReport(instanceText), { valid: true, errors: [] }, label)
  assert.equal(schemaEngine.json_schema_valid(instanceText, JSON.stringify(projectManifestSchema)), true, label)
}

function makePatchRoundTrip(rel, oldText, newText) {
  assert.notEqual(newText, oldText, `${rel} should be edited`)
  const patch = diffEngine.unified_diff(oldText, newText, 3, `a/${rel}`, `b/${rel}`)
  assert.ok(patch.startsWith(`--- a/${rel}\n+++ b/${rel}\n`), `${rel} patch header`)
  assert.match(patch, /^@@ -\d+,\d+ \+\d+,\d+ @@$/m, `${rel} hunk header`)
  const applied = parseJson(diffEngine.apply_patch(oldText, patch))
  assert.equal(applied.ok, true, `${rel} apply_patch: ${applied.error ?? ''}`)
  assert.equal(applied.text, newText, `${rel} patch round-trip`)
  const stats = parseJson(diffEngine.line_diff(oldText, newText, 3))
  assert.equal(stats.changed, true, `${rel} changed`)
  assert.ok(stats.added > 0 && stats.removed > 0, `${rel} added/removed counts`)
  return { patch, text: applied.text, stats }
}

test('pure-Blood Studio pipeline: cli -> lexers/outlines -> diff/patch -> native exports -> schema validation', async t => {
  assert.ok(existsSync(studioCli), 'run node scripts/compile-blood.mjs studio-cli first')
  const base = mkdtempSync(join(tmpdir(), 'blood-w9-studio-e2e-'))
  const projectDir = join(base, 'parity-focus')

  try {
    // 1. Native studio-cli: scaffold, validate and inspect a real project.
    const init = runCliJson([
      'init', projectDir,
      '--name', appName,
      '--template', template,
      '--bundle-id', bundleId,
      '--json',
    ])
    assert.equal(init.ok, true)
    assert.equal(init.command, 'init')
    assert.equal(init.template, template)
    assert.equal(init.name, appName)
    assert.equal(init.bundleId, bundleId)
    assert.deepEqual(init.app, { name: appName, id: bundleId })
    assert.equal(init.manifest, 'studio.json')
    for (const rel of ['studio.json', 'ios/ContentView.swift', 'android/MainActivity.kt', 'android/AndroidManifest.xml']) {
      assert.ok(init.files.includes(rel), `init files missing ${rel}`)
    }
    for (const rel of init.files) assert.ok(existsSync(join(projectDir, rel)), `missing scaffolded ${rel}`)

    const manifestPath = join(projectDir, 'studio.json')
    const manifestText = readFileSync(manifestPath, 'utf8')
    const manifest = parseJson(manifestText)
    assert.equal(manifest.version, 1)
    assert.deepEqual(manifest.app, { name: appName, id: bundleId })
    assert.ok(manifest.ios && typeof manifest.ios === 'object')
    assert.ok(manifest.android && typeof manifest.android === 'object')

    const swiftPath = join(projectDir, 'ios/ContentView.swift')
    const kotlinPath = join(projectDir, 'android/MainActivity.kt')
    const swiftSource = readFileSync(swiftPath, 'utf8')
    const kotlinSource = readFileSync(kotlinPath, 'utf8')
    assert.equal(manifest.ios['ContentView.swift'], swiftSource)
    assert.equal(manifest.android['MainActivity.kt'], kotlinSource)
    assert.equal(manifest.android['AndroidManifest.xml'], readFileSync(join(projectDir, 'android/AndroidManifest.xml'), 'utf8'))

    const validation = runCliJson(['validate', projectDir, '--json'])
    assert.equal(validation.ok, true)
    assert.equal(validation.valid, true)
    assert.equal(validation.command, 'validate')
    assert.equal(validation.name, appName)
    assert.equal(validation.bundleId, bundleId)
    assert.deepEqual(validation.platforms, ['ios', 'android'])
    assert.deepEqual(validation.checks, {
      requiredFiles: true,
      safePaths: true,
      identifiers: true,
      manifestJson: true,
    })
    assert.deepEqual(validation.errors, [])
    assert.deepEqual(validation.warnings, [])

    const inspection = runCliJson(['inspect', projectDir, '--json'])
    assert.equal(inspection.ok, true)
    assert.equal(inspection.command, 'inspect')
    assert.equal(inspection.name, appName)
    assert.equal(inspection.bundleId, bundleId)
    assert.deepEqual(inspection.platforms, ['ios', 'android'])
    assert.equal(inspection.ios, true)
    assert.equal(inspection.android, true)
    assert.equal(inspection.entryPoints.ios, 'ios/ContentView.swift')
    assert.equal(inspection.entryPoints.android, 'android/MainActivity.kt')
    assert.equal(inspection.counts.swift, 1)
    assert.equal(inspection.counts.kotlin, 1)
    assert.equal(inspection.counts.java, 0)
    assert.equal(inspection.counts.xml, 1)
    assert.equal(inspection.counts.json, 1)
    assert.equal(inspection.counts.files, 1 + Object.keys(manifest.ios).length + Object.keys(manifest.android).length)

    // 2. Pure-Blood SwiftUI and Kotlin lexers/outliners on generated sources.
    const swiftTokens = parseJson(swiftEngine.tokenize(swiftSource))
    assert.ok(swiftTokens.length > 200, 'SwiftUI source should tokenize richly')
    for (const token of swiftTokens) {
      assert.ok(token.length > 0)
      assert.equal(swiftSource.slice(token.offset, token.offset + token.length), token.text)
    }
    assert.ok(swiftTokens.some(token => token.kind === 'keyword' && token.text === 'struct'))
    assert.ok(swiftTokens.some(token => token.kind === 'identifier' && token.text === 'ContentView'))
    assert.ok(swiftTokens.some(token => token.kind === 'attribute' && token.text === '@State'))
    const swiftBalance = parseJson(swiftEngine.check_balanced(swiftSource))
    assert.equal(swiftBalance.ok, true, swiftBalance.message)
    assert.equal(swiftEngine.is_balanced(swiftSource), true)
    assert.equal(swiftEngine.is_balanced(`${swiftSource}\n}`), false)
    const swiftOutline = parseJson(swiftEngine.outline(swiftSource))
    assert.ok(swiftOutline.some(symbol => symbol.kind === 'import' && symbol.name === 'SwiftUI'))
    assert.ok(swiftOutline.some(symbol => symbol.kind === 'struct' && symbol.name === 'ContentView'))
    assert.ok(swiftOutline.some(symbol => symbol.kind === 'property' && symbol.name === 'body'))
    assert.ok(swiftOutline.some(symbol => symbol.kind === 'func' && symbol.name === 'toggle'))
    const swiftInfo = parseJson(swiftEngine.analyze(swiftSource))
    assert.equal(swiftInfo.swiftui, true)
    assert.equal(swiftInfo.hasViewType, true)
    assert.equal(swiftInfo.hasBody, true)
    assert.equal(swiftInfo.someView, true)
    assert.ok(swiftInfo.viewTypes.includes('ContentView'))
    assert.ok(swiftInfo.viewTypes.includes('Dial'))
    assert.equal(swiftEngine.is_swiftui(swiftSource), true)
    assert.equal(swiftEngine.has_body(swiftSource), true)
    assert.equal(swiftInfo.lines, swiftSource.endsWith('\n') ? swiftSource.split('\n').length - 1 : swiftSource.split('\n').length)

    const kotlinTokens = parseJson(kotlinEngine.lex_kotlin(kotlinSource))
    assert.ok(kotlinTokens.length > 100, 'Kotlin source should tokenize richly')
    assert.ok(kotlinTokens.some(token => token.kind === 'keyword' && token.text === 'package'))
    assert.ok(kotlinTokens.some(token => token.kind === 'keyword' && token.text === 'class'))
    assert.ok(kotlinTokens.some(token => token.kind === 'identifier' && token.text === 'MainActivity'))
    assert.equal(kotlinEngine.is_balanced(kotlinSource), true)
    assert.equal(kotlinEngine.is_balanced(`${kotlinSource}\n}`), false)
    assert.deepEqual(parseJson(kotlinEngine.balance_check(kotlinSource)), { ok: true })
    const kotlinOutline = parseJson(kotlinEngine.outline(kotlinSource))
    assert.equal(kotlinOutline.package, bundleId)
    const generatedActivity = kotlinOutline.symbols.find(symbol => symbol.name === 'MainActivity')
    assert.ok(generatedActivity, 'outline should include MainActivity')
    assert.equal(generatedActivity.kind, 'class')
    assert.equal(generatedActivity.activity, true)
    assert.equal(generatedActivity.composable, false)

    // 3. Edit generated sources, compute unified diffs and apply patches round-trip.
    assert.ok(swiftSource.includes('private let focusTitle = "Time to focus."'))
    const editedSwiftTarget = swiftSource.replace(
      'private let focusTitle = "Time to focus."',
      'private let focusTitle = "Parity focus sprint."',
    )
    const swiftPatch = makePatchRoundTrip('ios/ContentView.swift', swiftSource, editedSwiftTarget)
    writeFileSync(swiftPath, swiftPatch.text)

    assert.ok(kotlinSource.startsWith(`package ${bundleId}\n`))
    assert.ok(kotlinSource.includes('private const val FOCUS_TITLE = "Time to focus."'))
    const kotlinHeader = `package ${bundleId}\n`
    const editedKotlinTarget =
      `${kotlinHeader}\nimport androidx.compose.runtime.Composable\n` +
      kotlinSource.slice(kotlinHeader.length)
        .replace('private const val FOCUS_TITLE = "Time to focus."', 'private const val FOCUS_TITLE = "Parity focus sprint."') +
      '\n@Composable\nfun StudioGreeting(name: String) {\n    Text("Hello, $name")\n}\n'
    const kotlinPatch = makePatchRoundTrip('android/MainActivity.kt', kotlinSource, editedKotlinTarget)
    writeFileSync(kotlinPath, kotlinPatch.text)

    assert.equal(readFileSync(swiftPath, 'utf8'), editedSwiftTarget)
    assert.equal(readFileSync(kotlinPath, 'utf8'), editedKotlinTarget)
    assert.equal(diffEngine.has_conflicts(kotlinPatch.patch), false)

    // Re-run the pure-Blood lexer/outline stack on the patched sources.
    const patchedSwiftSource = readFileSync(swiftPath, 'utf8')
    const patchedSwiftInfo = parseJson(swiftEngine.analyze(patchedSwiftSource))
    assert.equal(patchedSwiftInfo.swiftui, true)
    assert.equal(patchedSwiftInfo.hasBody, true)
    assert.ok(patchedSwiftInfo.viewTypes.includes('ContentView'))
    assert.equal(swiftEngine.is_balanced(patchedSwiftSource), true)

    const patchedKotlinSource = readFileSync(kotlinPath, 'utf8')
    const patchedKotlinTokens = parseJson(kotlinEngine.lex_kotlin(patchedKotlinSource))
    assert.ok(patchedKotlinTokens.some(token => token.kind === 'annotation' && token.text === '@Composable'))
    assert.equal(kotlinEngine.is_balanced(patchedKotlinSource), true)
    const patchedKotlinOutline = parseJson(kotlinEngine.outline(patchedKotlinSource))
    assert.ok(patchedKotlinOutline.imports.includes('androidx.compose.runtime.Composable'))
    const patchedActivity = patchedKotlinOutline.symbols.find(symbol => symbol.name === 'MainActivity')
    assert.equal(patchedActivity.activity, true)
    assert.equal(patchedActivity.composable, false)
    const composable = patchedKotlinOutline.symbols.find(symbol => symbol.name === 'StudioGreeting')
    assert.ok(composable, 'outline should include StudioGreeting')
    assert.equal(composable.kind, 'fun')
    assert.equal(composable.composable, true)
    assert.equal(composable.activity, false)
    assert.deepEqual(composable.annotations, ['Composable'])

    // The native CLI still validates and inspects the edited project.
    const revalidation = runCliJson(['validate', projectDir, '--json'])
    assert.equal(revalidation.ok, true)
    assert.equal(revalidation.valid, true)
    assert.deepEqual(revalidation.errors, [])
    const reinspection = runCliJson(['inspect', projectDir, '--json'])
    assert.equal(reinspection.ok, true)
    assert.equal(reinspection.entryPoints.ios, 'ios/ContentView.swift')
    assert.equal(reinspection.entryPoints.android, 'android/MainActivity.kt')
    assert.equal(reinspection.counts.kotlin, 1)

    const iosSources = Object.fromEntries(
      Object.keys(manifest.ios).map(path => [path, readFileSync(join(projectDir, 'ios', path), 'utf8')]),
    )
    const androidSources = Object.fromEntries(
      Object.keys(manifest.android).map(path => [path, readFileSync(join(projectDir, 'android', path), 'utf8')]),
    )
    assert.equal(iosSources['ContentView.swift'], editedSwiftTarget)
    assert.equal(androidSources['MainActivity.kt'], editedKotlinTarget)

    // 4. Native iOS and Android export engines, end-to-end through exportProjects.
    const exportProject = { version: 1, app: manifest.app, ios: iosSources, android: androidSources }
    const archive = await exportProjects(exportProject)
    assert.ok(archive instanceof Uint8Array && archive.byteLength > 0)
    const files = unzipSync(archive)
    const text = path => {
      assert.ok(Object.hasOwn(files, path), `export missing ${path}`)
      return strFromU8(files[path])
    }

    const stem = 'ParityFocus'
    const iosPlan = parseJson(iosEngine.plan_ios_export(
      appName, bundleId, stem, Object.keys(iosSources).sort().join('\n'),
    ))
    assert.equal(iosPlan.ok, true, iosPlan.error)
    assert.equal(iosPlan.swift, true)
    assert.equal(iosPlan.target, stem)
    assert.equal(iosPlan.entry, `${stem}App`)
    assert.equal(iosPlan.entryFile, `${stem}App.swift`)
    assert.deepEqual(iosPlan.paths, ['ContentView.swift'])
    assert.deepEqual(iosPlan.sources, ['ContentView.swift', `${stem}App.swift`])
    assert.equal(iosPlan.projectPath, `ios/${stem}.xcodeproj/project.pbxproj`)
    assert.equal(iosPlan.schemePath, `ios/${stem}.xcodeproj/xcshareddata/xcschemes/${stem}.xcscheme`)

    const pbxproj = text(iosPlan.projectPath)
    const xcode = parsePlist(pbxproj)
    const projectObject = xcode.objects[xcode.rootObject]
    assert.equal(projectObject.isa, 'PBXProject')
    const targetObject = xcode.objects[projectObject.targets[0]]
    assert.equal(targetObject.isa, 'PBXNativeTarget')
    assert.equal(targetObject.name, stem)
    assert.equal(xcode.objects[targetObject.productReference].path, `${stem}.app`)
    const targetConfigs = xcode.objects[targetObject.buildConfigurationList].buildConfigurations
      .map(key => xcode.objects[key])
    assert.deepEqual(targetConfigs.map(config => config.name), ['Debug', 'Release'])
    for (const config of targetConfigs) {
      assert.equal(config.buildSettings.PRODUCT_BUNDLE_IDENTIFIER, bundleId)
    }
    assert.equal(text(iosPlan.projectPath), pbxproj)
    assert.equal(text(`ios/${stem}.xcodeproj/xcshareddata/xcschemes/${stem}.xcscheme`), iosPlan.scheme)
    assert.equal(text(`ios/Sources/${stem}App.swift`), iosPlan.entrySource)
    assert.equal(text('ios/Sources/ContentView.swift'), editedSwiftTarget)

    const infoPlistText = text('ios/Info.plist')
    assert.equal(infoPlistText, iosPlan.infoPlist)
    const infoPlist = parsePlist(infoPlistText)
    assert.equal(infoPlist.CFBundleIdentifier, bundleId)
    assert.equal(infoPlist.CFBundleDisplayName, appName)
    assert.equal(infoPlist.CFBundleExecutable, stem)
    assert.equal(text('ios/ExportOptions.plist'), iosEngine.export_options_plist())

    const androidManifestText = androidSources['AndroidManifest.xml']
    const parsedManifest = parseJson(androidxEngine.manifest_parse(androidManifestText))
    assert.equal(parsedManifest.namespace, bundleId)
    assert.equal(parsedManifest.label, appName)
    assert.equal(androidxEngine.valid_package(parsedManifest.namespace), true)
    assert.equal(androidxEngine.package_name(editedKotlinTarget), bundleId)
    const androidRoute = parseJson(androidxEngine.source_route('MainActivity.kt', editedKotlinTarget, parsedManifest.namespace))
    assert.deepEqual(androidRoute, {
      kind: 'jvm',
      dest: `android/app/src/main/java/${bundleId.replaceAll('.', '/')}/MainActivity.kt`,
    })
    assert.equal(text(androidRoute.dest), editedKotlinTarget)
    assert.equal(text('android/app/src/main/AndroidManifest.xml'), parsedManifest.xml)
    assert.ok(text('android/app/src/main/AndroidManifest.xml').includes('MainActivity'))
    assert.equal(text('android/settings.gradle.kts'), androidxEngine.settings_gradle(stem))
    assert.equal(text('android/build.gradle.kts'), androidxEngine.root_build_gradle())
    assert.equal(text('android/gradle.properties'), androidxEngine.gradle_properties())
    assert.ok(text('android/settings.gradle.kts').includes(`rootProject.name = "${stem}"`))
    const displayManifest = androidxEngine.display_manifest(appName, true, parsedManifest.label ?? '')
    assert.equal(displayManifest, '')
    const appGradle = parseJson(androidxEngine.app_build_gradle(bundleId, parsedManifest.namespace, androidManifestText, false))
    assert.equal(appGradle.error, undefined)
    assert.equal(text('android/app/build.gradle.kts'), appGradle.gradle)
    assert.ok(appGradle.gradle.includes(`namespace = "${bundleId}"`))
    assert.ok(appGradle.gradle.includes(`applicationId = "${bundleId}"`))
    assert.ok(Object.hasOwn(files, 'android/gradle/wrapper/gradle-wrapper.properties'))

    // 5. Validate project manifests (scaffolded and exported) with json-schema-core.
    assertSchemaValid(manifestText, 'scaffolded studio.json')
    const exportedManifestText = text('studio.json')
    assertSchemaValid(exportedManifestText, 'exported studio.json')
    const exportedManifest = parseJson(exportedManifestText)
    assert.equal(exportedManifest.version, 1)
    assert.deepEqual(exportedManifest.app, { name: appName, id: bundleId })
    assert.equal(exportedManifest.ios['ContentView.swift'], editedSwiftTarget)
    assert.equal(exportedManifest.android['MainActivity.kt'], editedKotlinTarget)
    assert.equal(exportedManifest.android['AndroidManifest.xml'], androidManifestText)

    // Prove json-schema-core is actually checking the manifest contract.
    const wrongVersion = parseJson(manifestText)
    wrongVersion.version = 2
    const wrongVersionReport = schemaReport(JSON.stringify(wrongVersion))
    assert.equal(wrongVersionReport.valid, false)
    assert.ok(wrongVersionReport.errors.some(error => error.path === '/version' && error.keyword === 'const'))

    const missingApp = parseJson(manifestText)
    delete missingApp.app
    const missingAppReport = schemaReport(JSON.stringify(missingApp))
    assert.equal(missingAppReport.valid, false)
    assert.ok(missingAppReport.errors.some(error => error.keyword === 'required'))

    const badSourceMap = parseJson(manifestText)
    badSourceMap.ios['ContentView.swift'] = 42
    assert.equal(schemaEngine.json_schema_valid(JSON.stringify(badSourceMap), JSON.stringify(projectManifestSchema)), false)

    const extraTopLevel = { ...parseJson(manifestText), extra: true }
    assert.equal(schemaEngine.json_schema_valid(JSON.stringify(extraTopLevel), JSON.stringify(projectManifestSchema)), false)

    t.diagnostic(
      `swift tokens=${swiftTokens.length} viewTypes=${swiftInfo.viewTypes.join(',')}; ` +
      `kotlin tokens=${kotlinTokens.length} activity=${generatedActivity.name} composable=${composable.name}; ` +
      `diff swift(+${swiftPatch.stats.added}/-${swiftPatch.stats.removed}) kotlin(+${kotlinPatch.stats.added}/-${kotlinPatch.stats.removed}); ` +
      `export files=${Object.keys(files).length}; schema manifests=2`,
    )
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})
