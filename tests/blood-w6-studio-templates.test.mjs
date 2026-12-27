import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { parse as parsePlist } from '@plist/parse'
import makeStudioTemplatesCore from '../runtime/wasm/studio-templates-core.mjs'

const root = resolve(import.meta.dirname, '..')
const pkg = resolve(root, 'blood/studio-templates-core')
const generatedPath = resolve(root, 'runtime/wasm/studio-templates-core.mjs')
const abi = JSON.parse(readFileSync(resolve(pkg, 'abi.json'), 'utf8'))
const manifest = readFileSync(resolve(pkg, 'package.blood'), 'utf8')
const source = readFileSync(resolve(pkg, 'src/lib.blood'), 'utf8')
const nativeTests = readFileSync(resolve(pkg, 'src/lib_tests.blood'), 'utf8')
const generated = readFileSync(generatedPath, 'utf8')
const core = makeStudioTemplatesCore({})

const templateIds = ['blank', 'daymark', 'focus', 'modern', 'notes']
const templateMeta = {
  blank: { name: 'Hello', appName: 'Hello', bundleId: 'dev.websim.hello', iosLanguage: 'objc', androidLanguage: 'java', iosEntry: 'App.m', androidEntry: 'MainActivity.java' },
  daymark: { name: 'Daymark', appName: 'Daymark', bundleId: 'dev.websim.daymark', iosLanguage: 'objc', androidLanguage: 'java', iosEntry: 'Daymark.m', androidEntry: 'MainActivity.java' },
  focus: { name: 'Focus', appName: 'Focus', bundleId: 'dev.websim.focus', iosLanguage: 'swift', androidLanguage: 'kotlin', iosEntry: 'ContentView.swift', androidEntry: 'MainActivity.kt' },
  modern: { name: 'Hello', appName: 'Hello', bundleId: 'dev.websim.hello', iosLanguage: 'swift', androidLanguage: 'kotlin', iosEntry: 'ContentView.swift', androidEntry: 'MainActivity.kt' },
  notes: { name: 'Pocket Notes', appName: 'Pocket Notes', bundleId: 'dev.example.pocketnotes', iosLanguage: 'swift', androidLanguage: 'kotlin', iosEntry: 'ContentView.swift', androidEntry: 'MainActivity.kt' },
}

function referenceFiles(id, platform) {
  const base = join(root, 'studio/templates', id, platform)
  return readdirSync(base, { recursive: true })
    .map(path => String(path).split('\\').join('/'))
    .filter(path => statSync(join(base, path)).isFile())
    .sort()
}

test('studio-templates-core is a pure zero-unsafe zero-import Wasm Blood package', () => {
  for (const file of ['package.blood', 'abi.json', 'src/lib.blood', 'src/lib_tests.blood']) {
    assert.ok(existsSync(resolve(pkg, file)), file)
  }
  assert.match(manifest, /name:\s*"studio-templates-core"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  for (const text of [source, nativeTests]) {
    assert.doesNotMatch(text, /std\.Unsafe|@unsafe|\bextern\b|\blet\s+mut\b|needs\s*\{/)
  }
  assert.equal(abi.name, 'studio-templates-core')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.equal(abi.ws, null)
  assert.deepEqual(abi.imports, [])
  const sourceExports = [...source.matchAll(/@export\("([^"]+)"\)/g)].map(match => match[1])
  assert.equal(abi.exports.length, sourceExports.length)
  assert.ok(abi.exports.length >= 45)
  const declared = new Set(abi.exports.map(spec => spec.name))
  for (const name of sourceExports) assert.ok(declared.has(name), name)

  assert.match(generated, /^\/\/ Generated from blood\/studio-templates-core\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /bloodModule\('/)
  assert.match(generated, /"imports":\[\]/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)
  assert.ok(encoded)
  const binary = Buffer.from(encoded[1], 'base64')
  assert.ok(binary.length > 0 && binary.length < 512 * 1024, `unexpected Wasm size ${binary.length}`)
  const module = new WebAssembly.Module(binary)
  assert.equal(WebAssembly.Module.imports(module).length, 0)
  const wasmExports = new Set(WebAssembly.Module.exports(module).map(item => item.name))
  for (const spec of abi.exports) assert.ok(wasmExports.has(spec.wasm ?? spec.name), spec.name)
  assert.equal(core.blood, true)
  assert.ok(core.raw && typeof core.raw === 'object')
  for (const spec of abi.exports) assert.equal(typeof core[spec.name], 'function', spec.name)
  assert.ok((nativeTests.match(/^test /gm) ?? []).length >= 7)
})

test('template catalog and metadata mirror the reference Studio templates', () => {
  assert.equal(core.template_count(), 5)
  assert.equal(core.template_ids(), templateIds.join('|'))
  const catalog = JSON.parse(core.template_catalog())
  assert.ok(Array.isArray(catalog))
  assert.deepEqual(catalog.map(item => item.id), templateIds)
  for (const id of templateIds) {
    const expected = templateMeta[id]
    assert.equal(core.template_known(id), true)
    assert.equal(core.template_known(id.toUpperCase()), false)
    assert.equal(core.template_known('missing'), false)
    assert.equal(core.template_error(id), '')
    assert.equal(core.template_error('missing'), 'Unknown project template.')
    assert.equal(core.template_name(id), expected.name)
    assert.equal(core.template_app_name(id), expected.appName)
    assert.equal(core.template_bundle_id(id), expected.bundleId)
    assert.equal(core.template_ios_language(id), expected.iosLanguage)
    assert.equal(core.template_android_language(id), expected.androidLanguage)
    assert.ok(core.template_description(id).length > 0)

    const meta = JSON.parse(core.template_metadata(id))
    const listed = catalog.find(item => item.id === id)
    assert.deepEqual(meta, listed)
    assert.equal(meta.name, expected.name)
    assert.equal(meta.appName, expected.appName)
    assert.equal(meta.bundleId, expected.bundleId)
    assert.equal(meta.iosLanguage, expected.iosLanguage)
    assert.equal(meta.androidLanguage, expected.androidLanguage)
    assert.equal(meta.iosEntry, expected.iosEntry)
    assert.equal(meta.androidEntry, expected.androidEntry)
    assert.deepEqual(meta.platforms, ['ios', 'android'])

    const androidManifest = readFileSync(join(root, 'studio/templates', id, 'android/AndroidManifest.xml'), 'utf8')
    const minSdk = Number(androidManifest.match(/android:minSdkVersion="(\d+)"/)[1])
    const targetSdk = Number(androidManifest.match(/android:targetSdkVersion="(\d+)"/)[1])
    assert.equal(meta.minSdk, minSdk, id)
    assert.equal(meta.targetSdk, targetSdk, id)
    assert.equal(core.template_min_sdk(id), minSdk)
    assert.equal(core.template_target_sdk(id), targetSdk)

    const iosFiles = referenceFiles(id, 'ios')
    const androidFiles = referenceFiles(id, 'android')
    assert.deepEqual(meta.iosFiles, iosFiles)
    assert.deepEqual(meta.androidFiles, androidFiles)
    assert.deepEqual(JSON.parse(core.template_files(id, 'ios')), iosFiles)
    assert.deepEqual(JSON.parse(core.template_files(id, 'android')), androidFiles)
    assert.equal(core.template_file_count(id, 'ios'), iosFiles.length)
    assert.equal(core.template_file_count(id, 'android'), androidFiles.length)
  }
  for (const [call, expected] of [
    [() => core.template_metadata('missing'), ''],
    [() => core.template_name('missing'), ''],
    [() => core.template_app_name('missing'), ''],
    [() => core.template_bundle_id('missing'), ''],
    [() => core.template_ios_language('missing'), ''],
    [() => core.template_android_language('missing'), ''],
    [() => core.template_description('missing'), ''],
    [() => core.template_files('missing', 'ios'), '[]'],
    [() => core.template_files('daymark', 'web'), '[]'],
  ]) assert.equal(call(), expected)
  assert.equal(core.template_min_sdk('missing'), 0)
  assert.equal(core.template_target_sdk('missing'), 0)
  assert.equal(core.template_file_count('missing', 'ios'), 0)
})

test('app name, Swift module, reverse-DNS bundle id and Android package validation and sanitization', () => {
  for (const valid of ['A', 'Daymark', 'My App 2', 'hello_world-app', 'A'.padEnd(48, 'b')]) {
    assert.equal(core.app_name_valid(valid), true, valid)
    assert.equal(core.app_name_error(valid), '')
    assert.equal(core.app_name_valid(core.app_name_sanitize(valid)), true, valid)
  }
  for (const invalid of ['', '1App', '-App', ' App', 'App ', 'App!', 'App/Slash', 'App\\Slash', 'App\n',
    'App.Name', 'Café', 'A'.padEnd(49, 'b'), 'App\tName']) {
    assert.equal(core.app_name_valid(invalid), false, JSON.stringify(invalid))
    assert.equal(core.app_name_error(invalid),
      'Start the app name with a letter and use up to 48 letters, digits, spaces, underscores or dashes.')
    const clean = core.app_name_sanitize(invalid)
    assert.equal(core.app_name_valid(clean), true, `${JSON.stringify(invalid)} -> ${clean}`)
    assert.ok(clean.length <= 48)
  }
  assert.equal(core.app_name_sanitize('  My App!! '), 'My App')
  assert.equal(core.app_name_sanitize('123 notes'), 'App 123 notes')
  assert.equal(core.app_name_sanitize(''), 'App')
  assert.equal(core.app_name_sanitize('Café Notes'), 'Caf Notes')
  assert.equal(core.app_name_sanitize('  A  B  '), 'A B')
  assert.equal(core.app_name_sanitize('a'.repeat(60)), 'a'.repeat(48))
  const cleanedScript = core.app_name_sanitize('App <script>alert(1)</script>')
  assert.match(cleanedScript, /^[A-Za-z][A-Za-z0-9 _-]*$/)
  assert.doesNotMatch(cleanedScript, /[<>()/]/)

  for (const valid of ['Daymark', 'My_App2', 'App', 'A'.padEnd(64, 'b')]) {
    assert.equal(core.swift_module_valid(valid), true, valid)
    assert.equal(core.swift_module_error(valid), '')
    assert.equal(core.swift_module_valid(core.swift_module_sanitize(valid)), true, valid)
  }
  for (const invalid of ['', 'My App', '1App', '_App', 'class', 'return', 'con', 'App!', 'App-Name',
    'App.Name', 'A'.padEnd(65, 'b'), 'Café']) {
    assert.equal(core.swift_module_valid(invalid), false, JSON.stringify(invalid))
    assert.equal(core.swift_module_error(invalid),
      'Use a Swift module name that starts with a letter and contains up to 64 letters, digits or underscores.')
    const clean = core.swift_module_sanitize(invalid)
    assert.equal(core.swift_module_valid(clean), true, `${JSON.stringify(invalid)} -> ${clean}`)
    assert.ok(clean.length <= 64)
  }
  assert.equal(core.swift_module_sanitize('My App'), 'MyApp')
  assert.equal(core.swift_module_sanitize('123 Notes!'), 'App123Notes')
  assert.equal(core.swift_module_sanitize(''), 'App')
  assert.equal(core.swift_module_sanitize('class'), 'Appclass')
  assert.equal(core.swift_module_sanitize('con'), 'Appcon')
  assert.equal(core.swift_module_sanitize('a'.repeat(70)), 'a'.repeat(64))

  for (const valid of ['dev.websim.daymark', 'com.example.app2', 'a.b', 'Dev.Websim.Daymark']) {
    assert.equal(core.bundle_id_valid(valid), true, valid)
    assert.equal(core.bundle_id_error(valid), '')
    assert.equal(core.bundle_id_valid(core.bundle_id_sanitize(valid)), true, valid)
  }
  for (const invalid of ['', 'daymark', '.dev.app', 'dev..app', 'dev.app.', 'dev.1app', 'dev.app-x',
    'dev.app_x', 'dev.app name', '1dev.websim.app', 'dev.websim.app!', 'a'.repeat(151)]) {
    assert.equal(core.bundle_id_valid(invalid), false, JSON.stringify(invalid))
    assert.equal(core.bundle_id_error(invalid), 'Use a bundle identifier such as dev.websim.daymark.')
    const clean = core.bundle_id_sanitize(invalid)
    assert.equal(core.bundle_id_valid(clean), true, `${JSON.stringify(invalid)} -> ${clean}`)
    assert.ok(clean.length <= 150)
  }
  assert.equal(core.bundle_id_sanitize('  Dev.Websim.Day Mark! '), 'dev.websim.daymark')
  assert.equal(core.bundle_id_sanitize(''), 'com.example.app')
  assert.equal(core.bundle_id_sanitize('My App'), 'com.example.myapp')
  assert.equal(core.bundle_id_sanitize('123.example'), 'app123.example')
  assert.equal(core.bundle_id_sanitize('com.123.app'), 'com.app123.app')
  assert.equal(core.bundle_id_sanitize('DEV.WEBSIM.MY-APP'), 'dev.websim.myapp')

  for (const valid of ['com.example.notes', 'com.example.A1_b', 'dev.websim.daymark']) {
    assert.equal(core.android_package_valid(valid), true, valid)
    assert.equal(core.android_package_error(valid), '')
    assert.equal(core.android_package_valid(core.android_package_sanitize(valid)), true, valid)
  }
  for (const invalid of ['', 'notes', 'com..notes', 'com.1notes', 'com.notes-app', 'com.notes.app.',
    'com.class', 'com.true', 'com._', 'com.notes name', 'com.notes$x', 'com.notes/x']) {
    assert.equal(core.android_package_valid(invalid), false, JSON.stringify(invalid))
    assert.equal(core.android_package_error(invalid), 'Use an Android package name such as com.example.notes.')
    const clean = core.android_package_sanitize(invalid)
    assert.equal(core.android_package_valid(clean), true, `${JSON.stringify(invalid)} -> ${clean}`)
    assert.ok(clean.length <= 255)
  }
  assert.equal(core.android_package_sanitize(' Com.Example.My-App '), 'com.example.myapp')
  assert.equal(core.android_package_sanitize('123'), 'com.example.app123')
  assert.equal(core.android_package_sanitize('com.class'), 'com.class_')
  assert.equal(core.android_package_sanitize(''), 'com.example.app')
  assert.equal(core.android_package_sanitize('com.example.Class'), 'com.example.class_')
  assert.equal(core.android_package_sanitize('com.1app'), 'com.app1app')
})

test('template expansion is safe mustache-style substitution with context escaping', () => {
  assert.equal(core.escape_xml(`<&>"'`), '&lt;&amp;&gt;&quot;&apos;')
  assert.equal(core.escape_html(`<&>"'`), '&lt;&amp;&gt;&quot;&#39;')
  assert.equal(core.escape_json('a"b\\c\n\t\x01'), 'a\\"b\\\\c\\n\\t\\u0001')
  for (const value of ['plain', `quotes " and \\ slash`, 'line\nbreak\r\t', '\x00\x1f', 'Café ☃', '__proto__ & <tag>']) {
    assert.equal(JSON.parse(`"${core.escape_json(value)}"`), value)
  }

  const vars = JSON.stringify({ name: '<b>&"\'', other: 'secret' })
  assert.equal(core.expand_template('Hi {{name}}!', vars), 'Hi &lt;b&gt;&amp;&quot;&#39;!')
  assert.equal(core.expand_template('{{name}} {{{name}}}', vars), '&lt;b&gt;&amp;&quot;&#39; <b>&"\'')
  assert.equal(core.expand_template('Hi {{ name }}!', vars), 'Hi &lt;b&gt;&amp;&quot;&#39;!')
  assert.equal(core.expand_template_xml('<x a="{{name}}">{{name}}</x>', vars),
    '<x a="&lt;b&gt;&amp;&quot;&apos;">&lt;b&gt;&amp;&quot;&apos;</x>')
  assert.equal(core.expand_template_raw('{{name}} {{{name}}}', vars), '<b>&"\' <b>&"\'')
  assert.equal(core.expand_template_mode('<{{name}}>', vars, 'xml'), '<&lt;b&gt;&amp;&quot;&apos;>')
  assert.equal(core.expand_template_mode('<{{name}}>', vars, 'raw'), `<<b>&"'>`)
  assert.equal(core.expand_template_mode('<{{name}}>', vars, 'bogus'), '<&lt;b&gt;&amp;&quot;&#39;>')
  assert.equal(core.expand_template_mode('{{name}}', vars, 'HTML'), '&lt;b&gt;&amp;&quot;&#39;')

  const jsonVars = JSON.stringify({ value: 'a"b\\c\n' })
  const jsonOut = core.expand_template_json('{"v":"{{value}}"}', jsonVars)
  assert.deepEqual(JSON.parse(jsonOut), { v: 'a"b\\c\n' })

  assert.equal(core.expand_template('A{{missing}}B', '{"x":"1"}'), 'AB')
  assert.equal(core.expand_template('A{{ bad name }}B {{}} C{{unclosed', '{"x":"1"}'),
    'A{{ bad name }}B {{}} C{{unclosed')
  assert.equal(core.expand_template('{{a}}', '{"a":"{{b}}","b":"secret"}'), '{{b}}')
  assert.equal(core.expand_template('[{{a}}]', 'not json'), '[]')
  assert.equal(core.expand_template('{{v}}', '{"v":"\\u2603 \\uD83D\\uDE00"}'), '☃ 😀')
  assert.equal(core.expand_template('{{t}} {{f}} {{n}} {{num}} {{arr}} {{obj}}',
    '{"t":true,"f":false,"n":null,"num":12.5,"arr":[1,2],"obj":{"a":1}}'), 'true false  12.5  ')
  assert.equal(core.expand_template('{{v}}', '{"v":"first","v":"last"}'), 'last')
  assert.equal(core.expand_template('<p>{{x}}</p>', '{"x":"<img src=x onerror=1>"}'),
    '<p>&lt;img src=x onerror=1&gt;</p>')
  assert.equal(core.expand_template('{{a}}'.repeat(4000), '{"a":"x"}'), 'x'.repeat(4000))

  assert.equal(core.template_variables('{{a}} {{b}} {{{a}}} {{!}} {{}} {{ c.d }}'), '["a","b","c.d"]')
  assert.equal(core.template_missing_variables('{{a}} {{b}} {{a}}', '{"a":"1"}'), '["b"]')
  assert.equal(core.template_missing_variables('{{a}}', '{"a":null}'), '[]')
  assert.equal(core.template_missing_variables('{{a}}', 'not json'), '["a"]')
})

test('Swift, Kotlin and Java starter generation matches the reference starters and escapes values', () => {
  assert.equal(core.swift_starter('Hello'),
    readFileSync(join(root, 'studio/templates/modern/ios/ContentView.swift'), 'utf8'))
  assert.equal(core.kotlin_starter('Hello', 'dev.websim.hello'),
    readFileSync(join(root, 'studio/templates/modern/android/MainActivity.kt'), 'utf8'))
  assert.equal(core.java_starter('Hello', 'dev.websim.hello'),
    readFileSync(join(root, 'studio/templates/blank/android/MainActivity.java'), 'utf8'))

  const swift = core.swift_starter('A "B" \\ C\nline')
  assert.match(swift, /Text\("A \\"B\\" \\\\ C\\nline"\)/)
  assert.doesNotMatch(swift, /\nline"\)/) // the newline is escaped inside the literal

  const swiftApp = core.swift_app_starter('My App')
  assert.match(swiftApp, /^import SwiftUI\n\n@main\nstruct MyAppApp: App \{\n/)
  assert.match(swiftApp, /WindowGroup \{\n\s+ContentView\(\)/)
  assert.match(core.swift_app_starter('class'), /struct AppclassApp: App/)
  assert.match(core.swift_app_starter('123 Notes'), /struct App123NotesApp: App/)

  const kotlin = core.kotlin_starter('Cost $5 "today"', '123')
  assert.match(kotlin, /^package com\.example\.app123\n/)
  assert.match(kotlin, /title\.text = "Cost \\\$5 \\"today\\""/)
  assert.match(core.kotlin_starter('Line\nBreak', 'com.example.app'), /title\.text = "Line\\nBreak"/)

  const java = core.java_starter('A "B"', 'com.class')
  assert.match(java, /^package com\.class_;\n/)
  assert.match(java, /title\.setText\("A \\"B\\""\);/)
})

test('Info.plist and AndroidManifest.xml builders escape values and match template manifests', () => {
  const plistText = core.info_plist('A & B <C> "D"', 'com.example.app', 'AppExec')
  const plist = parsePlist(plistText)
  assert.equal(plist.CFBundleIdentifier, 'com.example.app')
  assert.equal(plist.CFBundleName, 'A & B <C> "D"')
  assert.equal(plist.CFBundleDisplayName, 'A & B <C> "D"')
  assert.equal(plist.CFBundleExecutable, 'AppExec')
  assert.equal(plist.CFBundlePackageType, 'APPL')
  assert.equal(plist.CFBundleShortVersionString, '1.0')
  assert.equal(plist.CFBundleVersion, '1')
  assert.equal(plist.MinimumOSVersion, '16.0')
  assert.deepEqual(plist.UIDeviceFamily, [1, 2])
  assert.deepEqual(plist.CFBundleIconFiles, ['AppIcon.png'])
  assert.deepEqual(plist.UILaunchScreen, {})
  assert.match(plistText, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<!DOCTYPE plist/)
  assert.doesNotMatch(plistText, /A & B <C>/)
  const fallback = parsePlist(core.info_plist('My App!', 'com.example.app', ''))
  assert.equal(fallback.CFBundleExecutable, 'MyApp')
  const custom = parsePlist(core.info_plist_custom('My App', 'com.example.app', 'MyApp', '2.3.4', '42', '17.0'))
  assert.equal(custom.CFBundleShortVersionString, '2.3.4')
  assert.equal(custom.CFBundleVersion, '42')
  assert.equal(custom.MinimumOSVersion, '17.0')

  for (const id of templateIds) {
    const meta = templateMeta[id]
    assert.equal(core.android_manifest_template(meta.appName, meta.bundleId, id),
      readFileSync(join(root, `studio/templates/${id}/android/AndroidManifest.xml`), 'utf8'), id)
  }
  const manifestText = core.android_manifest('A & "B"', 'com.example.app')
  assert.match(manifestText, /package="com\.example\.app" android:versionCode="1" android:versionName="1\.0"/)
  assert.match(manifestText, /minSdkVersion="23" android:targetSdkVersion="35"/)
  assert.match(manifestText, /android:label="A &amp; &quot;B&quot;"/)
  assert.match(manifestText, /android:allowBackup="false"/)
  assert.match(manifestText, /<activity android:name="\.MainActivity" android:exported="true">/)
  assert.match(manifestText, /android\.intent\.action\.MAIN/)
  assert.match(manifestText, /android\.intent\.category\.LAUNCHER/)
  const customManifest = core.android_manifest_custom('My App', 'com.example.app', 21, 33, 9, '2.0-beta')
  assert.match(customManifest, /android:versionCode="9" android:versionName="2\.0-beta"/)
  assert.match(customManifest, /minSdkVersion="21" android:targetSdkVersion="33"/)
  const injected = core.android_manifest('X" android:debuggable="true', 'com.example.a&b')
  assert.match(injected, /package="com\.example\.a&amp;b"/)
  assert.match(injected, /android:label="X&quot; android:debuggable=&quot;true"/)
  assert.doesNotMatch(injected, /" android:debuggable="true"/)
  assert.equal(core.android_manifest_template('App', 'com.example.app', 'missing'), '')
})

test('project manifest JSON builder reports template metadata and sanitized identifiers', () => {
  const manifestProject = JSON.parse(core.project_manifest('My "App"', 'com.example.myapp', 'focus'))
  assert.deepEqual(manifestProject, {
    version: 1,
    template: 'focus',
    templateName: 'Focus',
    app: { name: 'My "App"', id: 'com.example.myapp' },
    ios: { language: 'swift', moduleName: 'MyApp', infoPlist: 'Info.plist', source: 'ContentView.swift' },
    android: {
      language: 'kotlin', packageName: 'com.example.myapp', manifest: 'AndroidManifest.xml',
      activity: 'MainActivity.kt', minSdk: 23, targetSdk: 35,
    },
  })
  const custom = JSON.parse(core.project_manifest_custom('My App', 'org.example.raincheck', 'notes', 'RainCheck', 'org.example.raincheck'))
  assert.equal(custom.template, 'notes')
  assert.equal(custom.ios.moduleName, 'RainCheck')
  assert.equal(custom.android.packageName, 'org.example.raincheck')
  assert.equal(custom.android.activity, 'MainActivity.kt')

  for (const id of templateIds) {
    const meta = JSON.parse(core.template_metadata(id))
    const record = JSON.parse(core.project_manifest(meta.appName, meta.bundleId, id))
    assert.equal(record.template, id)
    assert.equal(record.templateName, meta.name)
    assert.equal(record.ios.language, meta.iosLanguage)
    assert.equal(record.ios.source, meta.iosEntry)
    assert.equal(record.android.language, meta.androidLanguage)
    assert.equal(record.android.activity, meta.androidEntry)
    assert.equal(record.android.minSdk, meta.minSdk)
    assert.equal(record.android.targetSdk, meta.targetSdk)
    assert.equal(core.android_package_valid(record.android.packageName), true)
    assert.equal(core.swift_module_valid(record.ios.moduleName), true)
  }
  const derived = JSON.parse(core.project_manifest('123 "Notes"', 'Dev.Example.My App', 'daymark'))
  assert.equal(derived.app.name, '123 "Notes"')
  assert.equal(derived.app.id, 'Dev.Example.My App')
  assert.equal(core.swift_module_valid(derived.ios.moduleName), true)
  assert.equal(core.android_package_valid(derived.android.packageName), true)
  assert.equal(derived.ios.moduleName, core.swift_module_sanitize('123 "Notes"'))
  assert.equal(derived.android.packageName, core.android_package_sanitize('Dev.Example.My App'))
  assert.equal(core.project_manifest('App', 'com.example.app', 'missing'), '')
  assert.equal(core.project_manifest_custom('App', 'com.example.app', 'missing', 'App', 'com.example.app'), '')
  assert.equal(derived.android.packageName, 'dev.example.myapp')
})
