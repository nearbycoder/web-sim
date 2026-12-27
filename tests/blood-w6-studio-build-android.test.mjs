import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeStudioBuildAndroid from '../runtime/wasm/studio-build-android.mjs'
import { parseDiagnostics } from '../studio/ui/diagnostics.mjs'
import { buildAndroid } from '../studio/build/android.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = resolve(root, 'blood/studio-build-android')
const core = makeStudioBuildAndroid({})
const abi = JSON.parse(readFileSync(resolve(pkg, 'abi.json'), 'utf8'))
const source = readFileSync(resolve(pkg, 'src/lib.blood'), 'utf8')
const nativeTests = readFileSync(resolve(pkg, 'src/lib_tests.blood'), 'utf8')
const manifest = readFileSync(resolve(pkg, 'package.blood'), 'utf8')
const generated = readFileSync(resolve(root, 'runtime/wasm/studio-build-android.mjs'), 'utf8')
const androidSource = readFileSync(resolve(root, 'studio/build/android.mjs'), 'utf8')

test('studio-build-android is a pure zero-unsafe zero-import Blood Wasm engine', () => {
  for (const name of ['package.blood', 'abi.json', 'blood-lint.json', 'src/lib.blood', 'src/lib_tests.blood']) {
    assert.ok(existsSync(resolve(pkg, name)), `missing ${name}`)
  }
  assert.match(manifest, /name:\s*"studio-build-android"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  const both = source + '\n' + nativeTests
  assert.doesNotMatch(both, /std\.Unsafe|\bUnsafe\b|\bextern\b/)
  assert.doesNotMatch(both, /\blet\s+mut\b|\bstatic\b|needs\s*\{/)
  assert.doesNotMatch(source, /ld_flags/)

  assert.equal(abi.name, 'studio-build-android')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.equal(abi.ws, null)
  assert.deepEqual(abi.imports, [])
  assert.ok(abi.exports.length >= 70)
  assert.ok((nativeTests.match(/^test "/gm) ?? []).length >= 7)
  assert.equal(abi.exports.length, [...source.matchAll(/@export\("([^"]+)"\)/g)].length)

  assert.match(generated, /^\/\/ Generated from blood\/studio-build-android\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"opt":"[sz]"/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)
  assert.ok(encoded, 'generated module should embed base64 Wasm')
  const binary = Buffer.from(encoded[1], 'base64')
  const wasm = new WebAssembly.Module(binary)
  assert.equal(WebAssembly.Module.imports(wasm).length, 0)
  assert.ok(binary.length > 0 && binary.length < 512 * 1024, `unexpected Wasm size ${binary.length}`)
  assert.equal(core.blood, true)
  assert.equal(core.raw.memory instanceof WebAssembly.Memory, true)
  for (const spec of abi.exports) {
    assert.equal(typeof core[spec.name], 'function', `missing export ${spec.name}`)
  }
})

test('Android Studio build wiring delegates validation, linking and flags to Blood', () => {
  assert.match(androidSource, /import makeStudioBuildAndroid from '\.\.\/\.\.\/runtime\/wasm\/studio-build-android\.mjs'/)
  for (const fn of ['app_name_error', 'app_id_error', 'source_entry_error', 'source_class_error',
    'source_kind', 'source_package', 'linked_manifest_text', 'linked_manifest_flags',
    'adaptive_icon', 'aapt2_link_args', 'javac_flags', 'd8_args', 'keytool_args', 'is_warning_line']) {
    assert.match(androidSource, new RegExp(`core\\.${fn}\\(`), `android.mjs should use core.${fn}`)
  }
})

test('app, source and SDK validation match Studio Android rules', () => {
  assert.equal(core.app_name_valid('Studio'), true)
  assert.equal(core.app_name_valid('My App'), true)
  assert.equal(core.app_name_valid('   '), false)
  assert.equal(core.app_name_valid('bad\nname'), false)
  assert.equal(core.app_name_error(''), 'A valid app name is required.')
  assert.equal(core.app_name_error('Studio'), '')

  assert.equal(core.app_id_valid('dev.websim.daymark'), true)
  assert.equal(core.app_id_valid('a.b'), true)
  for (const invalid of ['dev', '1dev.example', 'dev..example', 'dev.example/', '']) {
    assert.equal(core.app_id_valid(invalid), false, invalid)
  }
  assert.equal(core.app_id_error('dev'), 'Use an Android application ID such as dev.websim.daymark.')
  assert.equal(core.app_id_error('dev.example'), '')

  for (const valid of ['AndroidManifest.xml', 'res/values/strings.xml', 'com/example/Main$Inner.java']) {
    assert.equal(core.source_path_valid(valid), true, valid)
  }
  for (const invalid of ['../Secret.java', '/tmp/X.java', 'X\\Y.kt', 'res/values/../strings.xml',
    '-J-option.java', '@args.kt', 'mainactivity.java/']) {
    assert.equal(core.source_path_valid(invalid), false, invalid)
  }
  assert.equal(core.source_entry_error('../Secret.java', 'bad', 0), 'Invalid Android source path or content.')
  assert.equal(core.source_entry_error('A.java', 'bad', 0), '')
  assert.equal(core.source_entry_error('AndroidManifest.xml', '<!DOCTYPE manifest><manifest/>', 0),
    'AndroidManifest.xml cannot include external XML declarations.')
  assert.equal(core.source_entry_error('strings.xml',
    '<resources><string name="x">&lt;!ENTITY</string></resources>', 0), '')
  assert.equal(core.source_entry_error('Big.kt', 'abcdef', 2 * 1024 * 1024 - 3), 'Android source exceeds 2 MiB.')
  assert.equal(core.source_class_error('res/values/strings.xml'), '')
  assert.equal(core.source_class_error('res/values/../strings.xml'),
    'Invalid Android resource name res/values/../strings.xml.')
  assert.equal(core.source_class_error('gradlew'), 'Unsupported Android source file gradlew.')
  assert.equal(core.source_kind('AndroidManifest.xml'), 1)
  assert.equal(core.source_kind('res/mipmap-hdpi/icon.png'), 2)
  assert.equal(core.source_kind('A.java'), 3)
  assert.equal(core.source_kind('A.kt'), 4)
  assert.equal(core.source_kind('notes.txt'), 0)
  assert.equal(core.source_is_main_activity('com/example/MainActivity.java'), true)
  assert.equal(core.source_is_main_activity('MainActivity.kt'), true)
  assert.equal(core.source_is_main_activity('OtherActivity.java'), false)
  assert.equal(core.source_count_error(129), 'Supply up to 128 Android source files.')
  assert.equal(core.duplicate_source_error(), 'Duplicate Android source file.')
  assert.equal(core.manifest_missing_error(), 'Add AndroidManifest.xml to the Android project.')
  assert.equal(core.activity_missing_error(), 'Add a Java or Kotlin activity to the Android project.')

  assert.equal(core.source_package('package dev.websim.test;\npublic class A {}'), 'dev.websim.test')
  assert.equal(core.source_package(
    '/*\npackage comment.only;\n*/\n@file:JvmName("X")\n// package line\npackage dev.real.pkg\nclass A {}'), 'dev.real.pkg')
  assert.equal(core.source_package('package dev.websim.test; class X'), 'dev.websim.test')
  assert.equal(core.source_package('package 1bad;'), '')
  assert.equal(core.source_namespace('A.java', 'package dev.one;'), 'dev.one')
  assert.equal(core.namespace_valid('dev.websim'), true)
  assert.equal(core.namespace_valid('single'), true)
  for (const invalid of ['../../other', '1dev.websim', 'dev.websim.', '']) {
    assert.equal(core.namespace_valid(invalid), false, invalid)
  }

  assert.equal(core.sdk_api_valid('android-35'), true)
  assert.equal(core.sdk_api_valid('android-14.0'), true)
  assert.equal(core.sdk_api_valid('android-35.0.1'), false)
  assert.equal(core.build_tools_valid('35.0.0'), true)
  assert.equal(core.build_tools_valid('35.0'), false)
  assert.equal(core.select_sdk_api('android-35\nandroid-34.0\nbogus'), 'android-35')
  assert.equal(core.select_build_tools('bogus\n34.0.0\n35.0.1'), '34.0.0')
  assert.equal(core.sdk_install_error(), 'Install Android SDK Platform and Build Tools and set ANDROID_HOME.')
  assert.equal(core.sdk_platform_error('android-34'), 'Install the SDK platform for android-34.')
  assert.equal(core.jdk_install_error(), 'Set JAVA_HOME to a JDK installation.')
  assert.equal(core.jdk_missing_error('javac'), 'Missing javac in the configured JDK.')
  assert.equal(core.build_tools_missing_error('35.0.0', 'aapt2'), 'Android Build Tools 35.0.0 is missing aapt2.')
  assert.equal(core.android_tools_detail('android-35', '35.0.0', true),
    'Android SDK 35 · Build Tools 35.0.0 · Java + Kotlin')
  assert.equal(core.android_tools_detail('android-14.0', '34.0.0', false),
    'Android SDK 14.0 · Build Tools 34.0.0 · Java')
  assert.equal(core.min_sdk_numeric('26'), true)
  assert.equal(core.min_sdk_numeric('26a'), false)
  assert.equal(core.positive_version_code('47'), true)
  assert.equal(core.positive_version_code('0'), false)
  assert.equal(core.package_matches('dev.websim', 'dev.websim'), true)
  assert.equal(core.package_matches('dev.websim', 'dev.other'), false)
})

test('manifest linking, validation diagnostics and adaptive icon planning', () => {
  const xml = '<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="dev.websim.test">\n' +
    '  <application>\n' +
    '    <activity android:name=".MainActivity"/> <!-- <activity android:name=".Fake"/> -->\n' +
    '  </application>\n' +
    '</manifest>'
  assert.equal(core.manifest_has_package(xml), true)
  assert.equal(core.manifest_declared_package(xml), 'dev.websim.test')
  assert.equal(core.manifest_declared_package(
    '<!-- <manifest package="comment.only"> -->\n<manifest xmlns:android="http://schemas.android.com/apk/res/android">'), '')
  assert.equal(core.manifest_has_element(xml), true)
  assert.equal(core.manifest_has_element('<!-- <manifest/> -->'), false)
  assert.equal(core.manifest_error_line(xml, '<application'), 2)
  assert.equal(core.manifest_error_line(xml, 'missing'), 1)
  assert.equal(core.manifest_namespace_error('<manifest package="bad"/>\n'),
    'AndroidManifest.xml:1: error: Invalid Android namespace in the manifest.')
  assert.equal(core.manifest_activity_error(xml, 'dev.websim.test.Absent'),
    'AndroidManifest.xml:1: error: No compiled activity named dev.websim.test.Absent. Check its package and class name.')
  assert.equal(core.manifest_package_mismatch_error(xml),
    'AndroidManifest.xml:1: error: The compiled APK does not match the project ID.')
  assert.equal(core.manifest_version_code_error(xml),
    'AndroidManifest.xml:1: error: Use a positive version code for the App Bundle.')
  assert.equal(core.manifest_launcher_error(xml),
    'AndroidManifest.xml:2: error: Add a launcher activity.')
  assert.equal(core.manifest_min_sdk_error(xml),
    'AndroidManifest.xml:1: error: Use a numeric minimum SDK version.')
  assert.equal(core.manifest_has_min_sdk(xml), false)
  assert.equal(core.manifest_has_min_sdk('<uses-sdk android:minSdkVersion = "26"/>'), true)

  assert.equal(core.linked_manifest_flags('dev.websim.test', 'dev.studio.installed'),
    '["--rename-manifest-package","dev.studio.installed","--rename-resources-package","dev.studio.installed"]')
  assert.equal(core.linked_manifest_flags('dev.websim.test', 'dev.websim.test'), '[]')
  const linked = core.linked_manifest_text(xml, 'dev.studio.installed', 'dev.websim.test')
  assert.match(linked, /package="dev\.websim\.test"/)
  assert.match(linked, /android:name="\.MainActivity"/)
  assert.match(linked, /android:name="\.Fake"/)

  const custom = '<manifest xmlns:a="http://schemas.android.com/apk/res/android">\r\n' +
    '<application>\r\n' +
    '<activity a:name=".MainActivity"/>\r\n' +
    '<activity-alias a:name=".Start" a:targetActivity=".MainActivity"/>\r\n' +
    '</application>\r\n</manifest>'
  assert.equal(core.manifest_has_package(custom), false)
  const rewritten = core.linked_manifest_text(custom, 'dev.installed', 'dev.source')
  assert.match(rewritten, /^<manifest package="dev\.source" xmlns:a="http:\/\/schemas\.android\.com\/apk\/res\/android">\r\n/)
  assert.match(rewritten, /<activity a:name="\.MainActivity"\/>/)
  assert.match(rewritten, /<activity-alias a:name="\.Start" a:targetActivity="dev\.source\.MainActivity"\/>/)
  assert.match(rewritten, /\r\n/)
  const placeholder = '<manifest package="${applicationId}"><application><activity android:name=".Main"/></application></manifest>'
  assert.equal(core.manifest_declared_package_for(placeholder, 'dev.app.id'), 'dev.app.id')
  assert.match(core.linked_manifest_text(placeholder, 'dev.app.id', 'dev.app.id'), /package="dev\.app\.id"/)

  assert.equal(core.adaptive_icon_path('res/mipmap-anydpi/icon.xml'), true)
  assert.equal(core.adaptive_icon_path('res/mipmap-anydpi-v26/ic_launcher.xml'), false)
  assert.equal(core.adaptive_icon_content('<adaptive-icon><background/></adaptive-icon>'), true)
  assert.equal(core.adaptive_icon_content('<!-- <adaptive-icon> --><layer-list/>'), false)
  assert.equal(core.adaptive_icon_content('<adaptive-iconextra/>'), false)
  assert.equal(core.adaptive_icon('res/drawable/icon.xml', '<adaptive-icon/>'), true)
  assert.equal(core.min_sdk_version(true), 26)
  assert.equal(core.min_sdk_version(false), 23)
  assert.equal(core.adaptive_icon_warning(false),
    'Preview uses API 26 as the minimum for the adaptive icon. Set minSdkVersion explicitly in AndroidManifest.xml.')
  assert.equal(core.adaptive_icon_warning(true),
    'App Bundle uses API 26 as the minimum for the adaptive icon. Set minSdkVersion explicitly in AndroidManifest.xml.')

  assert.equal(core.expected_activity_class('dev.websim.test.MainActivity'), 'dev/websim/test/MainActivity.class')
  assert.equal(core.activity_class_present('dev.websim.test.MainActivity',
    'dev/websim/test/MainActivity.class\n'), true)
  assert.equal(core.activity_class_present('android.app.Activity', ''), true)
  assert.equal(core.activity_class_present('dev.websim.test.Absent',
    'dev/websim/test/MainActivity.class\n'), false)
})

test('javac, d8, aapt2 and signing flag arrays match the Studio toolchain commands', () => {
  assert.deepEqual(JSON.parse(core.jvm_args()),
    ['-Xmx768m', '-XX:TieredStopAtLevel=1', '-XX:ActiveProcessorCount=4', '-Dfile.encoding=UTF-8'])
  assert.deepEqual(JSON.parse(core.javac_jvm_args()),
    ['-J-Xmx768m', '-J-XX:TieredStopAtLevel=1', '-J-XX:ActiveProcessorCount=4', '-J-Dfile.encoding=UTF-8'])
  assert.deepEqual(JSON.parse(core.aapt2_compile_args('/tmp/res.zip')),
    ['compile', '--dir', 'res', '-o', '/tmp/res.zip'])
  assert.deepEqual(JSON.parse(core.aapt2_link_args('/sdk/android.jar', 'AndroidManifest.xml',
    'dev.id', 'dev.id', false, true, '/tmp/gen', '/tmp/base.apk', '/tmp/resources.zip', true)),
  ['link', '-I', '/sdk/android.jar', '--manifest', 'AndroidManifest.xml',
    '--rename-manifest-package', 'dev.id', '--rename-resources-package', 'dev.id',
    '--debug-mode', '--min-sdk-version', '26', '--target-sdk-version', '35',
    '--version-code', '1', '--version-name', '1.0', '--java', '/tmp/gen', '-o', '/tmp/base.apk',
    '/tmp/resources.zip'])
  assert.deepEqual(JSON.parse(core.aapt2_link_args('/sdk/android.jar', 'AndroidManifest.xml',
    '', '', true, false, '/tmp/gen', '/tmp/proto.apk', '/tmp/resources.zip', false)),
  ['link', '-I', '/sdk/android.jar', '--manifest', 'AndroidManifest.xml',
    '--proto-format', '--exclude-sources', '--min-sdk-version', '23', '--target-sdk-version', '35',
    '--version-code', '1', '--version-name', '1.0', '--java', '/tmp/gen', '-o', '/tmp/proto.apk'])
  assert.deepEqual(JSON.parse(core.aapt2_dump_args('/tmp/base.apk')),
    ['dump', 'xmltree', '--file', 'AndroidManifest.xml', '/tmp/base.apk'])
  assert.deepEqual(JSON.parse(core.aapt2_convert_args('/tmp/base.apk', '/tmp/proto.apk')),
    ['convert', '--output-format', 'binary', '-o', '/tmp/base.apk', '/tmp/proto.apk'])

  assert.deepEqual(JSON.parse(core.javac_flags('/sdk/android.jar', '/tools/core-lambda-stubs.jar',
    '/tmp/classes', '/kotlin/stdlib.jar', ':', false)),
  ['-J-Xmx768m', '-J-XX:TieredStopAtLevel=1', '-J-XX:ActiveProcessorCount=4', '-J-Dfile.encoding=UTF-8',
    '-encoding', 'UTF-8', '-proc:none', '-source', '8', '-target', '8', '-Xlint:-options', '-g',
    '-bootclasspath', '/tools/core-lambda-stubs.jar:/sdk/android.jar',
    '-classpath', '/tmp/classes:/kotlin/stdlib.jar', '-d', '/tmp/classes'])
  assert.deepEqual(JSON.parse(core.javac_args('/sdk/android.jar', '/tools/stubs.jar', '/c', '', ';', true)),
  ['-J-Xmx768m', '-J-XX:TieredStopAtLevel=1', '-J-XX:ActiveProcessorCount=4', '-J-Dfile.encoding=UTF-8',
    '-encoding', 'UTF-8', '-proc:none', '-source', '8', '-target', '8', '-Xlint:-options', '-g:source,lines',
    '-bootclasspath', '/tools/stubs.jar;/sdk/android.jar', '-classpath', '/c', '-d', '/c'])
  assert.deepEqual(JSON.parse(core.kotlinc_args('/kotlin/compiler.jar', '/kotlin/stdlib.jar',
    '/sdk/android.jar', ':', '/tmp/classes')),
  ['-cp', '/kotlin/compiler.jar', 'org.jetbrains.kotlin.cli.jvm.K2JVMCompiler',
    '-jvm-target', '1.8', '-no-stdlib', '-no-reflect', '-no-jdk',
    '-classpath', '/sdk/android.jar:/kotlin/stdlib.jar', '-d', '/tmp/classes'])
  assert.equal(core.d8_classpath(true, '/r8.jar', '/d8.jar'), '/r8.jar')
  assert.equal(core.d8_classpath(false, '/r8.jar', '/d8.jar'), '/d8.jar')
  assert.deepEqual(JSON.parse(core.d8_args('/r8.jar', false, '23', '/sdk/android.jar',
    '/tmp/dex', '/tmp/app.jar', '/kotlin/stdlib.jar')),
  ['-cp', '/r8.jar', 'com.android.tools.r8.D8', '--debug', '--min-api', '23',
    '--lib', '/sdk/android.jar', '--output', '/tmp/dex', '/tmp/app.jar', '/kotlin/stdlib.jar'])
  assert.deepEqual(JSON.parse(core.d8_args('/d8.jar', true, '26', '/sdk/android.jar',
    '/tmp/dex', '/tmp/app.jar', '')),
  ['-cp', '/d8.jar', 'com.android.tools.r8.D8', '--release', '--min-api', '26',
    '--lib', '/sdk/android.jar', '--output', '/tmp/dex', '/tmp/app.jar'])
  assert.deepEqual(JSON.parse(core.zipalign_args('/tmp/plain.apk', '/tmp/aligned.apk')),
    ['4', '/tmp/plain.apk', '/tmp/aligned.apk'])
  assert.deepEqual(JSON.parse(core.apksigner_sign_args('/tools/lib/apksigner.jar', '/keys/debug.p12',
    '/keys/password', '/tmp/signed.apk', '/tmp/aligned.apk')),
  ['-jar', '/tools/lib/apksigner.jar', 'sign', '--ks', '/keys/debug.p12', '--ks-key-alias', 'androiddebugkey',
    '--ks-pass', 'file:/keys/password', '--v4-signing-enabled', 'false', '--out', '/tmp/signed.apk',
    '/tmp/aligned.apk'])
  assert.deepEqual(JSON.parse(core.apksigner_verify_args('/tools/lib/apksigner.jar', '/tmp/signed.apk')),
    ['-jar', '/tools/lib/apksigner.jar', 'verify', '/tmp/signed.apk'])
  assert.deepEqual(JSON.parse(core.keytool_args('/tmp/debug.p12', '/tmp/password')),
  ['-genkeypair', '-noprompt', '-storetype', 'PKCS12', '-keystore', '/tmp/debug.p12',
    '-storepass:file', '/tmp/password', '-alias', 'androiddebugkey', '-keyalg', 'RSA',
    '-keysize', '2048', '-validity', '10000', '-dname', 'CN=Web Sim Studio Debug'])

  assert.equal(core.app_name_sanitize(' My App!  '), 'My-App-')
  assert.equal(core.app_name_sanitize('My App'), 'My-App')
  assert.equal(core.app_name_sanitize('..---'), 'App')
  assert.equal(core.output_filename('My App', false), 'My-App.apk')
  assert.equal(core.output_filename('My App', true), 'My-App-unsigned.aab')
})

test('diagnostic parser matches studio/ui/diagnostics.mjs for Clang, javac, Kotlin and AAPT2', () => {
  assert.equal(core.normalize_diagnostic_path('C:\\Temp\\build\\src\\Demo.java'), 'C:/Temp/build/src/Demo.java')
  assert.equal(core.normalize_diagnostic_path('file:///tmp/build/My%20App/src/Main%20View.kt'),
    '/tmp/build/My App/src/Main View.kt')
  assert.equal(core.normalize_diagnostic_path('./src/Example.kt'), 'src/Example.kt')

  const cases = [
    [[
      '\x1b[1m/tmp/web-sim-9/App/Thing.m:1:28: \x1b[0;1;31merror: \x1b[0muse of undeclared identifier \'bar\'\x1b[0m',
      '    1 | void go(void){ int value = bar; }',
      '      |                            ^~~',
      '/tmp/web-sim-9/App/Thing.m:2:3: note: expanded from macro',
      '/tmp/web-sim-9/App/Thing.m:5:1: fatal error: header not found',
      '/tmp/web-sim-9/App/Main.swift:10:8: warning: also declared in /tmp/web-sim-9/App/Other.swift:1:4',
      '/tmp/web-sim-9/App/Main.swift:11:12: error: missing expression',
      '   |            ^- error: missing expression',
      '1 error generated.'
    ].join('\r\n'), ['App/Thing.m', 'App/Main.swift', 'App/Other.swift']],
    [[
      'C:\\Temp\\build\\src\\Demo.java:2: error: cannot find symbol',
      '    int x = missing;',
      '            ^',
      '  symbol:   variable missing',
      '  location: class Demo',
      'src/Demo.java:8: warning: [deprecation] old API'
    ].join('\n'), ['src/Demo.java']],
    [[
      ".work/project/src/Example.kt:2:16: error: unresolved reference 'foo'.",
      'e: file:///tmp/build/My%20App/src/Main%20View.kt:3:5 Unresolved reference: badge',
      'w: /tmp/build/src/Example.kt: (4, 9): Unused parameter: title',
      'e: ./src/Example.kt:9:2: Syntax error: Expecting an element',
      'e: Compilation failed'
    ].join('\n'), ['src/Example.kt', 'src/Main View.kt']],
    [[
      '/tmp/build/res/layout/main.xml:3: error: mismatched tag.',
      '/tmp/build/res/layout/main.xml: error: file failed to compile.',
      '/tmp/build/res/layout/main.xml:3: error: mismatched tag.',
      'ERROR: /tmp/build/AndroidManifest.xml:7:5-10:14: AAPT: error: missing android:exported',
      'res/values/strings.xml:2-4: AAPT2: warning: duplicate resource'
    ].join('\n'), ['res/layout/main.xml', 'AndroidManifest.xml', 'res/values/strings.xml']],
    [[
      '/tmp/build/app/src/Screen.kt:4:2: error: full path',
      'other/Screen.kt:5:2: error: shortened source path',
      'Screen.kt:1:1: error: ambiguous',
      '/sdk/Library.kt:3:1: error: not a project file',
      'app/src/Screen.kt:0:2: error: invalid line',
      'e: file:///tmp/build/Unknown%.kt:2:6 Invalid filename',
      'BUILD FAILED'
    ].join('\n'), ['app/src/Screen.kt', 'lib/other/Screen.kt']],
    [[
      'Main.m:4:3: error: expected identifier',
      'src/Main.kt:2:1: warning: unused import',
      '/tmp/job-1/source/res/layout/activity_main.xml:5: error: unknown resource'
    ].join('\n'), ['ios/Main.m', 'android/src/Main.kt', 'android/res/layout/activity_main.xml']],
  ]
  for (const [text, paths] of cases) {
    const expected = parseDiagnostics(text, paths)
    assert.deepEqual(JSON.parse(core.parse_diagnostics(text, paths.join('\n'))), expected)
    assert.deepEqual(JSON.parse(core.parse_diagnostics_json(text, JSON.stringify(paths))), expected)
  }
  assert.deepEqual(JSON.parse(core.parse_diagnostics('', '')), [])
  assert.deepEqual(JSON.parse(core.parse_diagnostics('', '[]')), [])
  assert.equal(core.is_warning_line('warning: something'), true)
  assert.equal(core.is_warning_line('foo: WARNING: bar'), true)
  assert.equal(core.is_warning_line('notwarning: x'), false)
})

test('studio Android validation rejects unsafe inputs before running a tool', async () => {
  const app = { id: 'dev.websim.test', name: 'Studio' }
  const manifestXml = '<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="dev.websim.test">\n' +
    '  <application><activity android:name=".MainActivity"/></application>\n</manifest>'
  const base = {
    'AndroidManifest.xml': manifestXml,
    'MainActivity.java': 'package dev.websim.test; public class MainActivity {}',
  }
  const run = () => assert.fail('Invalid projects must be rejected before compilation')
  for (const name of ['../Secret.java', 'res/values/../strings.xml', '-J-option.java', 'gradlew', 'mainactivity.java']) {
    await assert.rejects(buildAndroid({ files: { ...base, [name]: 'bad' }, app, run }),
      /Invalid|Unsupported|Duplicate/)
  }
  await assert.rejects(buildAndroid({ files: { ...base, 'bad.txt': 'data' }, app, run }), /Unsupported/)
  await assert.rejects(buildAndroid({ files: { ...base, 'AndroidManifest.xml': '<!DOCTYPE manifest>' + manifestXml }, app, run }),
    /XML declarations/)
  await assert.rejects(buildAndroid({ files: { ...base, 'Large.kt': 'x'.repeat(2 << 20) }, app, run }), /2 MiB/)
  await assert.rejects(buildAndroid({ files: base, app: { ...app, id: 'com.bad/path' }, run }), /application ID/)
  await assert.rejects(buildAndroid({ files: base, app: { ...app, name: 'bad\nname' }, run }), /valid app name/)
  await assert.rejects(buildAndroid({
    files: { ...base, 'AndroidManifest.xml': manifestXml.replace('dev.websim.test', '../../other') }, app, run,
  }), /AndroidManifest\.xml:1: error: Invalid Android namespace/)
  await assert.rejects(buildAndroid({
    files: {
      'AndroidManifest.xml': manifestXml.replace(' package="dev.websim.test"', ''),
      'A.java': 'package dev.one; class A {}',
      'B.java': 'package dev.two; class B {}',
    }, app, run,
  }), /Set the Android namespace with a package attribute/)
  await assert.rejects(buildAndroid({ files: base, app, signal: AbortSignal.abort(), run }), { name: 'AbortError' })
})
