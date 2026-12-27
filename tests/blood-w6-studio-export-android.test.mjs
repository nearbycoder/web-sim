import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { strFromU8, unzipSync } from 'fflate'
import makeStudioExportAndroid from '../runtime/wasm/studio-export-android.mjs'
import { exportProjects } from '../studio/export/projects.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = resolve(root, 'blood/studio-export-android')
const sourceFile = resolve(pkg, 'src/lib.blood')
const testFile = resolve(pkg, 'src/lib_tests.blood')
const packageFile = resolve(pkg, 'package.blood')
const abiFile = resolve(pkg, 'abi.json')
const moduleFile = resolve(root, 'runtime/wasm/studio-export-android.mjs')
const engine = makeStudioExportAndroid({})
const bytes = value => new TextEncoder().encode(value)

const manifest = `<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    package="dev.websim.daymark" android:versionCode="7" android:versionName="2.1-beta">
    <uses-sdk android:minSdkVersion="26" android:targetSdkVersion="34" />
    <uses-permission android:name="android.permission.INTERNET" />
    <application android:label="Daymark">
        <activity android:name=".MainActivity" android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.MAIN"/>
                <category android:name="android.intent.category.LAUNCHER"/>
            </intent-filter>
        </activity>
    </application>
</manifest>
`
const android = {
  'AndroidManifest.xml': manifest,
  'MainActivity.kt': `package dev.websim.daymark
import android.app.Activity
class MainActivity : Activity() {}
`,
  'helpers/Labels.java': `package dev.websim.daymark;
public final class Labels {}
`,
  'res/values/strings.xml': '<resources><string name="title">Hello</string></resources>\n',
}
const app = { name: 'Daymark', id: 'dev.websim.daymark' }

async function exportFiles(project) {
  const files = unzipSync(await exportProjects(project))
  const text = path => {
    assert.ok(Object.hasOwn(files, path), 'Missing ' + path)
    return strFromU8(files[path])
  }
  return { files, text }
}

test('studio-export-android is a pure zero-unsafe, zero-import Wasm package', () => {
  for (const file of [sourceFile, testFile, packageFile, abiFile, moduleFile]) {
    assert.ok(existsSync(file), `missing ${file}`)
  }
  const source = readFileSync(sourceFile, 'utf8')
  const tests = readFileSync(testFile, 'utf8')
  const manifestText = readFileSync(packageFile, 'utf8')
  const abi = JSON.parse(readFileSync(abiFile, 'utf8'))
  assert.equal(abi.name, 'studio-export-android')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.equal(abi.ws, null)
  assert.deepEqual(abi.imports, [])
  assert.ok(abi.scratchBytes >= 1 << 20)
  assert.ok(abi.outBytes >= 1 << 20)
  assert.match(manifestText, /name:\s*"studio-export-android"/)
  assert.doesNotMatch(manifestText, /ld_flags|--allow-undefined|--export-memory/)
  for (const text of [source, tests]) {
    assert.doesNotMatch(text, /std\.Unsafe|\bUnsafe\b|\bextern\b|\blet\s+mut\b|\bstatic\b|needs\s*\{/)
  }
  assert.match(source, /namespace studio_export_android/)
  assert.match(source, /@export\("app_build_gradle"\)/)
  assert.match(source, /@export\("settings_gradle"\)/)
  assert.match(source, /@export\("manifest_parse"\)/)
  assert.match(tests, /^test "/m)
  assert.ok((tests.match(/^test "/gm) ?? []).length >= 6)

  const generated = readFileSync(moduleFile, 'utf8')
  assert.match(generated, /^\/\/ Generated from blood\/studio-export-android\//)
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"opt":"[sz]"/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)
  assert.ok(encoded, 'generated module should embed base64 Wasm')
  const binary = Buffer.from(encoded[1], 'base64')
  assert.ok(binary.length > 0 && binary.length < 256 * 1024, `unexpected Wasm size ${binary.length}`)
  const module = new WebAssembly.Module(binary)
  assert.deepEqual(WebAssembly.Module.imports(module), [])
  const exports = new Set(WebAssembly.Module.exports(module).filter(row => row.kind === 'function').map(row => row.name))
  for (const spec of abi.exports) {
    assert.ok(exports.has(spec.wasm ?? spec.name), `missing Wasm export ${spec.name}`)
    assert.equal(typeof engine[spec.name], 'function', `missing JS export ${spec.name}`)
  }
  assert.equal(engine.blood, true)
  assert.ok(engine.raw && typeof engine.raw === 'object')

  const wiring = readFileSync(resolve(root, 'studio/export/native/android.mjs'), 'utf8')
  assert.match(wiring, /runtime\/wasm\/studio-export-android\.mjs/)
  for (const method of [
    'manifest_parse', 'package_name', 'valid_package', 'source_route', 'display_manifest',
    'settings_gradle', 'root_build_gradle', 'app_build_gradle', 'gradle_properties',
  ]) assert.ok(wiring.includes('engine.' + method), `android.mjs does not use engine.${method}`)
  assert.doesNotMatch(wiring, /function gradleManifest|function appBuild/)
})

test('engine extracts package names, validates namespaces and rejects XML declarations', () => {
  assert.equal(engine.package_name('package com.example.app;\nclass Main'), 'com.example.app')
  assert.equal(engine.package_name('// package fake;\n\n  package\ttrue_blue.Screen2 ;\n'), 'true_blue.Screen2')
  assert.equal(engine.package_name('package foo.bar\nclass X'), 'foo.bar')
  assert.equal(engine.package_name('package foo.bar'), 'foo.bar')
  assert.equal(engine.package_name('package a.b\u00a0;'), 'a.b')
  assert.equal(engine.package_name('not package a.b;'), '')
  assert.equal(engine.package_name('package foo-bar;'), '')
  assert.equal(engine.package_name('package foo.'), '')
  for (const valid of ['a', 'A1.b_2.c', 'dev.websim.daymark']) assert.equal(engine.valid_package(valid), true, valid)
  for (const invalid of ['', '.a', 'a.', 'a..b', '1a.b', 'a.b-c', 'a.b\n', 'a.b;', 'a b']) {
    assert.equal(engine.valid_package(invalid), false, invalid)
  }
  assert.equal(engine.xml_forbidden('<!DOCTYPE manifest><manifest/>'), true)
  assert.equal(engine.xml_forbidden('<! doctype manifest>'), true)
  assert.equal(engine.xml_forbidden('<!ENTITY x "y">'), true)
  assert.equal(engine.xml_forbidden('<!\n\tentity x>'), true)
  assert.equal(engine.xml_forbidden('<!-- <!DOCTYPE x> -->'), true)
  assert.equal(engine.xml_forbidden('<!DOCTYPEfoo>'), false)
  assert.equal(engine.xml_forbidden('<!ENTITYfoo>'), false)
  assert.equal(engine.xml_forbidden('<manifest/>'), false)
})

test('engine migrates manifests, extracts settings and reports validation errors', () => {
  const custom = `<manifest xmlns:a="http://schemas.android.com/apk/res/android"
  xmlns:tools="http://schemas.android.com/tools" package='dev.websim.daymark'>
  <!-- Preserve <uses-sdk a:minSdkVersion="29"/> and package="unrelated". -->
  <uses-sdk a:minSdkVersion = '25' a:maxSdkVersion="35" tools:overrideLibrary="dev.library"/>
  <application a:label="@string/title" a:allowBackup="false"/>
</manifest>
`
  const parsed = JSON.parse(engine.manifest_parse(custom))
  assert.equal(parsed.namespace, 'dev.websim.daymark')
  assert.equal(parsed.label, '@string/title')
  assert.equal(parsed.versionName, undefined)
  assert.equal(parsed.minSdkVersion, 25)
  assert.equal(parsed.targetSdkVersion, undefined)
  assert.equal(parsed.maxSdkVersion, 35)
  assert.ok(parsed.xml.includes('<!-- Preserve <uses-sdk a:minSdkVersion="29"/> and package="unrelated". -->'))
  assert.ok(parsed.xml.includes('<uses-sdk tools:overrideLibrary="dev.library"/>'))
  assert.ok(parsed.xml.includes('<application a:label="@string/title" a:allowBackup="false"/>'))
  assert.ok(!parsed.xml.includes("package='dev.websim.daymark'"))
  assert.ok(!parsed.xml.includes("a:minSdkVersion = '25'"))
  assert.ok(!parsed.xml.includes('a:maxSdkVersion="35"'))

  const full = JSON.parse(engine.manifest_parse(manifest))
  assert.equal(full.namespace, 'dev.websim.daymark')
  assert.equal(full.label, 'Daymark')
  assert.equal(full.versionCode, 7)
  assert.equal(full.versionName, '2.1-beta')
  assert.equal(full.minSdkVersion, 26)
  assert.equal(full.targetSdkVersion, 34)
  assert.equal(full.maxSdkVersion, undefined)
  assert.doesNotMatch(full.xml, /package=|<uses-sdk|android:versionCode|android:versionName/)
  assert.ok(full.xml.includes('<activity android:name=".MainActivity" android:exported="true">'))

  const resourceVersion = JSON.parse(engine.manifest_parse(
    '<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="a.b" android:versionName="@string/version"><application android:label="A &amp; B"/></manifest>'
  ))
  assert.equal(Object.hasOwn(resourceVersion, 'versionName'), true)
  assert.equal(resourceVersion.versionName, null)
  assert.ok(resourceVersion.xml.includes('android:versionName="@string/version"'))
  assert.equal(resourceVersion.label, 'A &amp; B')

  const selfClosing = JSON.parse(engine.manifest_parse(
    '<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="a.b">\n<uses-sdk android:minSdkVersion="26"/>\n<application android:label="A > B"/>\n</manifest>'
  ))
  assert.doesNotMatch(selfClosing.xml, /uses-sdk/)
  assert.ok(selfClosing.xml.includes('android:label="A > B"'))

  const paired = JSON.parse(engine.manifest_parse(
    '<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="a.b">\n<uses-sdk android:minSdkVersion="24"></uses-sdk>\n</manifest>'
  ))
  assert.doesNotMatch(paired.xml, /uses-sdk/)

  const cdata = JSON.parse(engine.manifest_parse(
    '<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="a.b">\n<![CDATA[<manifest package="fake"><uses-sdk android:minSdkVersion="99"/></manifest>]]>\n</manifest>'
  ))
  assert.equal(cdata.namespace, 'a.b')
  assert.equal(cdata.minSdkVersion, undefined)
  assert.ok(cdata.xml.includes('CDATA'))

  assert.deepEqual(JSON.parse(engine.manifest_parse(
    '<manifest xmlns:android="http://schemas.android.com/apk/res/android" android:versionCode="26 + evil()"/>'
  )), { error: 'Use a positive integer for Android versionCode.' })
  assert.deepEqual(JSON.parse(engine.manifest_parse(
    '<manifest xmlns:android="http://schemas.android.com/apk/res/android"><uses-sdk android:minSdkVersion="0"/></manifest>'
  )), { error: 'Use a positive integer for Android minSdkVersion.' })
  assert.deepEqual(JSON.parse(engine.manifest_parse(
    '<manifest xmlns:android="http://schemas.android.com/apk/res/android" android:versionCode="2147483648"/>'
  )), { error: 'Use a positive integer for Android versionCode.' })
  assert.equal(JSON.parse(engine.manifest_parse(
    '<manifest xmlns:android="http://schemas.android.com/apk/res/android" android:versionCode="007"/>'
  )).versionCode, 7)
})

test('engine routes sources and generates Gradle templates and build files', () => {
  const route = path => JSON.parse(engine.source_route(path, 'package com.example.app;\nclass Main {}', 'fallback.ns'))
  assert.deepEqual(route('MainActivity.kt'), {
    kind: 'jvm', dest: 'android/app/src/main/java/com/example/app/MainActivity.kt',
  })
  assert.deepEqual(JSON.parse(engine.source_route('ui/Screen.java', 'class Screen {}', 'fallback.ns')), {
    kind: 'jvm', dest: 'android/app/src/main/java/ui/Screen.java',
  })
  assert.deepEqual(JSON.parse(engine.source_route('Main.java', 'class Main {}', 'dev.fallback')), {
    kind: 'jvm', dest: 'android/app/src/main/java/dev/fallback/Main.java',
  })
  assert.deepEqual(JSON.parse(engine.source_route('res/drawable-xhdpi/icon_2.png', 'png', 'a.b')), {
    kind: 'res', dest: 'android/app/src/main/res/drawable-xhdpi/icon_2.png',
  })
  assert.deepEqual(JSON.parse(engine.source_route('AndroidManifest.xml', manifest, 'a.b')), {
    kind: 'manifest', dest: 'android/app/src/main/AndroidManifest.xml',
  })
  assert.deepEqual(JSON.parse(engine.source_route('res/values/strings.xml', '<!DOCTYPE x><resources/>', 'a.b')), {
    error: 'Android XML cannot contain DOCTYPE or ENTITY declarations.',
  })
  assert.deepEqual(JSON.parse(engine.source_route('bad.xml', '<!ENTITY x "y">', 'a.b')), {
    error: 'Android XML cannot contain DOCTYPE or ENTITY declarations.',
  })
  assert.deepEqual(JSON.parse(engine.source_route('other/File.txt', 'hello', 'a.b')), {
    error: 'Unsupported Android source path: other/File.txt',
  })
  for (const bad of ['res/values/a.b.c', 'res/values/.xml', 'res//x.xml', 'res/values/x']) {
    assert.equal(Object.hasOwn(JSON.parse(engine.source_route(bad, '', 'a.b')), 'error'), true, bad)
  }

  assert.equal(engine.settings_gradle('RainCheck'), `pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "RainCheck"
include(":app")
`)
  assert.equal(engine.root_build_gradle(), `// AGP 9 supplies built-in Kotlin support. Pin the compiler it uses.
buildscript {
    dependencies {
        classpath("org.jetbrains.kotlin:kotlin-gradle-plugin:2.4.21")
    }
}

plugins {
    id("com.android.application") version "9.4.1" apply false
}
`)
  assert.equal(engine.gradle_properties(), 'org.gradle.jvmargs=-Xmx2048m -Dfile.encoding=UTF-8\n')

  assert.equal(engine.display_manifest('A & B <x> "q"', false, ''), `<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    xmlns:tools="http://schemas.android.com/tools">
    <application android:label="A &amp; B &lt;x&gt; &quot;q&quot;"/>
</manifest>
`)
  assert.equal(engine.display_manifest('Rain Check', true, 'Daymark'), `<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    xmlns:tools="http://schemas.android.com/tools">
    <application android:label="Rain Check" tools:replace="android:label"/>
</manifest>
`)
  assert.equal(engine.display_manifest('Daymark', true, 'Daymark'), '')
  assert.equal(engine.display_manifest('Daymark', true, '@string/title'), '')
  assert.equal(engine.display_manifest('Daymark', true, '?attr/title'), '')
  assert.ok(engine.display_manifest('Daymark', true, '').includes('tools:replace="android:label"'))

  const defaults = JSON.parse(engine.app_build_gradle('dev.example.app', 'dev.example.app',
    '<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="dev.example.app"/>', false))
  assert.equal(defaults.gradle, `plugins {
    id("com.android.application")
}

android {
    namespace = "dev.example.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "dev.example.app"
        minSdk = 23
        targetSdk = 35
        versionCode = 1
        versionName = "1.0"
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}
`)
  const configured = JSON.parse(engine.app_build_gradle('org.example.id', 'dev.websim.daymark', manifest, true))
  assert.ok(configured.gradle.includes('applicationId = "org.example.id"'))
  assert.ok(configured.gradle.includes('namespace = "dev.websim.daymark"'))
  assert.ok(configured.gradle.includes('minSdk = 26'))
  assert.ok(configured.gradle.includes('targetSdk = 34'))
  assert.ok(!configured.gradle.includes('maxSdk = '))
  assert.ok(configured.gradle.includes('versionCode = 7'))
  assert.ok(configured.gradle.includes('versionName = "2.1-beta"'))
  assert.ok(configured.gradle.includes('// Keep the imported manifest intact when the project name changes.'))
  assert.ok(configured.gradle.includes('getByName("debug").manifest.srcFile("src/display/AndroidManifest.xml")'))

  const withMax = JSON.parse(engine.app_build_gradle('a.b', 'a.b',
    '<manifest xmlns:android="http://schemas.android.com/apk/res/android"><uses-sdk android:minSdkVersion="26" android:targetSdkVersion="34" android:maxSdkVersion="36"/></manifest>', false))
  assert.ok(withMax.gradle.includes('maxSdk = 36'))
  const resourceVersion = JSON.parse(engine.app_build_gradle('a.b', 'a.b',
    '<manifest xmlns:android="http://schemas.android.com/apk/res/android" android:versionName="@string/version"/>', false))
  assert.doesNotMatch(resourceVersion.gradle, /versionName/)
  for (const bad of [
    '<manifest xmlns:android="http://schemas.android.com/apk/res/android"><uses-sdk android:minSdkVersion="36" android:targetSdkVersion="35"/></manifest>',
    '<manifest xmlns:android="http://schemas.android.com/apk/res/android"><uses-sdk android:targetSdkVersion="36"/></manifest>',
    '<manifest xmlns:android="http://schemas.android.com/apk/res/android"><uses-sdk android:minSdkVersion="26" android:maxSdkVersion="25"/></manifest>',
  ]) {
    assert.deepEqual(JSON.parse(engine.app_build_gradle('a.b', 'a.b', bad, false)), {
      error: 'Use compatible Android SDK versions with a target up to API 35.',
    })
  }
  assert.deepEqual(JSON.parse(engine.app_build_gradle('a.b', 'a.b',
    '<manifest xmlns:android="http://schemas.android.com/apk/res/android" android:versionCode="x"/>', false)), {
    error: 'Use a positive integer for Android versionCode.',
  })
})

test('Studio export uses the Blood engine for Android projects and validation', async () => {
  const custom = { name: 'Rain Check', id: 'org.example.raincheck' }
  const { files, text } = await exportFiles({ app: custom, ios: null, android })
  assert.ok(!Object.keys(files).some(path => path.startsWith('ios/')))
  assert.equal(text('android/app/src/main/java/dev/websim/daymark/MainActivity.kt'), android['MainActivity.kt'])
  assert.equal(text('android/app/src/main/java/helpers/Labels.java'), android['helpers/Labels.java'])
  assert.equal(text('android/app/src/main/res/values/strings.xml'), android['res/values/strings.xml'])
  const main = text('android/app/src/main/AndroidManifest.xml')
  assert.doesNotMatch(main, /<uses-sdk|\spackage\s*=|android:version(?:Name|Code)/)
  assert.ok(main.includes('<uses-permission android:name="android.permission.INTERNET" />'))
  assert.equal(main.slice(main.indexOf('<application')), manifest.slice(manifest.indexOf('<application')))
  assert.match(text('android/app/src/display/AndroidManifest.xml'), /android:label="Rain Check"/)
  assert.ok(text('android/app/src/display/AndroidManifest.xml').includes('tools:replace="android:label"'))
  assert.deepEqual(JSON.parse(text('studio.json')), { version: 1, app: custom, ios: null, android })
  const appBuild = text('android/app/build.gradle.kts')
  for (const value of [
    'namespace = "dev.websim.daymark"', 'applicationId = "org.example.raincheck"',
    'compileSdk = 35', 'minSdk = 26', 'targetSdk = 34', 'versionCode = 7', 'versionName = "2.1-beta"',
    'src/display/AndroidManifest.xml',
  ]) assert.ok(appBuild.includes(value), value)
  assert.match(text('android/build.gradle.kts'), /id\("com.android.application"\) version "9\.4\.1"/)
  assert.equal(text('android/gradle.properties'), 'org.gradle.jvmargs=-Xmx2048m -Dfile.encoding=UTF-8\n')
  assert.ok(text('android/settings.gradle.kts').includes('rootProject.name = "RainCheck"'))
  assert.ok(files['android/gradlew'] && files['android/gradlew.bat'])
  assert.ok(files['android/gradle/wrapper/gradle-wrapper.jar'])
  assert.match(text('android/gradle/wrapper/gradle-wrapper.properties'), /gradle-9\.8\.2-bin\.zip/)
})

test('Studio export preserves custom XML and rejects invalid Android projects', async () => {
  const src = `<manifest xmlns:a="http://schemas.android.com/apk/res/android"
  xmlns:tools="http://schemas.android.com/tools" package='dev.websim.daymark'>
  <!-- Preserve <uses-sdk a:minSdkVersion="29"/> and package="unrelated". -->
  <uses-sdk a:minSdkVersion = '25' a:maxSdkVersion="35" tools:overrideLibrary="dev.library"/>
  <application a:label="@string/title" a:allowBackup="false"/>
</manifest>`
  const input = { 'MainActivity.java': 'package dev.websim.daymark; class MainActivity {}', 'AndroidManifest.xml': src }
  const { text, files } = await exportFiles({ app, android: input })
  const xml = text('android/app/src/main/AndroidManifest.xml')
  assert.ok(xml.includes('<!-- Preserve <uses-sdk a:minSdkVersion="29"/> and package="unrelated". -->'))
  assert.ok(xml.includes('<uses-sdk tools:overrideLibrary="dev.library"/>'))
  assert.ok(xml.includes('<application a:label="@string/title" a:allowBackup="false"/>'))
  assert.ok(!files['android/app/src/display/AndroidManifest.xml'])
  assert.match(text('android/app/build.gradle.kts'), /minSdk = 25\s+targetSdk = 35\s+maxSdk = 35/)
  assert.equal(text('android/app/src/main/java/dev/websim/daymark/MainActivity.java'), input['MainActivity.java'])

  for (const [project, pattern] of [
    [{ app, ios: null, android: { ...android, 'AndroidManifest.xml': undefined } }, /AndroidManifest\.xml/],
    [{ app, ios: null, android: { 'AndroidManifest.xml': manifest } }, /Java or Kotlin/],
    [{ app, ios: null, android: { ...android, 'AndroidManifest.xml': manifest.replace('dev.websim.daymark', 'bad$code') } }, /Invalid Android manifest package/],
    [{ app, ios: null, android: { ...android, 'res/values/bad.xml': '<!DOCTYPE x><x/>' } }, /DOCTYPE or ENTITY/],
    [{ app, ios: null, android: { ...android, 'other/bad.txt': 'x' } }, /Unsupported Android source path/],
    [{ app, ios: null, android: { ...android, 'AndroidManifest.xml': manifest.replace('versionCode="7"', 'versionCode="7 + evil()"') } }, /positive integer for Android versionCode/],
    [{ app, ios: null, android: { ...android, 'AndroidManifest.xml': manifest.replace('minSdkVersion="26"', 'minSdkVersion="36"') } }, /compatible Android SDK/],
  ]) {
    await assert.rejects(exportProjects(project), pattern)
  }
  const localized = await exportFiles({
    app: { ...app, name: 'Renamed' }, ios: null,
    android: { ...android, 'AndroidManifest.xml': manifest.replace('android:label="Daymark"', 'android:label="@string/title"') },
  })
  assert.ok(!localized.files['android/app/src/display/AndroidManifest.xml'])
})
