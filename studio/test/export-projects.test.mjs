import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { parse } from '@plist/parse'
import { strFromU8, unzipSync, zipSync } from 'fflate'
import { exportProjects } from '../export/projects.mjs'
import { importArchive } from '../import/projects.mjs'

const app = { name: 'Daymark', id: 'dev.websim.daymark' }
const objc = {
  'Daymark.m': `#if __has_include(<UIKit/UIKit.h>)
#import <UIKit/UIKit.h>
#else
#import "Declarations.h"
#endif
#import "UI/Title.h"
int main(int argc, char **argv) {
    @autoreleasepool { return UIApplicationMain(argc, argv, nil, nil); }
}
`,
  'UI/Title.h': '#define TITLE @"Daymark ☀️"\r\n',
}
const swift = {
  'ContentView.swift': 'import SwiftUI\nstruct ContentView: View { var body: some View { Text(title) } }\n',
  'Model/Title.swift': 'let title = "Hello ☀️"\r\n',
}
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
import android.os.Bundle
import android.widget.TextView

class MainActivity : Activity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        setContentView(TextView(this).apply { text = Labels.title(context) })
    }
}
`,
  'helpers/Labels.java': `package dev.websim.daymark;
import android.content.Context;
public final class Labels {
    public static String title(Context context) { return context.getString(R.string.title); }
}
`,
  'res/values/strings.xml': '<resources><string name="title">Hello ☀️</string></resources>\n',
}

async function unpack(project) {
  const bytes = await exportProjects(project)
  assert.ok(bytes instanceof Uint8Array)
  const modes = {}
  const files = unzipSync(bytes, { filter({ name, attrs }) { modes[name] = attrs >>> 16; return true } })
  const text = path => {
    assert.ok(Object.hasOwn(files, path), 'Missing ' + path)
    return strFromU8(files[path])
  }
  return { files, modes, text, bytes }
}

function xcode({ text, files }, name, id, displayName) {
  const root = `ios/${name}.xcodeproj/`
  const { rootObject, objects } = parse(text(root + 'project.pbxproj'))
  const project = objects[rootObject]
  assert.equal(project.isa, 'PBXProject')
  assert.equal(project.targets.length, 1)
  const [identifier] = project.targets
  const target = objects[identifier]
  assert.equal(target.isa, 'PBXNativeTarget')
  assert.equal(target.name, name)
  assert.equal(target.productType, 'com.apple.product-type.application')
  assert.equal(objects[target.productReference].path, name + '.app')
  const groups = objects[project.mainGroup].children.map(key => objects[key])
  const sources = groups.find(group => group.path === 'Sources').children.map(key => objects[key].path)
  for (const path of sources) assert.ok(files['ios/Sources/' + path], path)
  const settings = scope => objects[scope.buildConfigurationList].buildConfigurations.map(key => objects[key])
  assert.deepEqual(settings(target).map(config => config.name), ['Debug', 'Release'])
  for (const { buildSettings } of settings(target)) {
    assert.equal(buildSettings.PRODUCT_BUNDLE_IDENTIFIER, id)
    assert.equal(buildSettings.INFOPLIST_KEY_CFBundleDisplayName, displayName)
    assert.equal(buildSettings.TARGETED_DEVICE_FAMILY, '1')
    assert.equal(buildSettings.GENERATE_INFOPLIST_FILE, 'YES')
    assert.equal(buildSettings.CODE_SIGN_STYLE, 'Automatic')
    assert.ok(!buildSettings.DEVELOPMENT_TEAM)
  }
  for (const { buildSettings } of settings(project)) {
    assert.equal(buildSettings.SDKROOT, 'iphoneos')
    assert.equal(buildSettings.CLANG_ENABLE_OBJC_ARC, 'YES')
  }
  const phases = target.buildPhases.map(key => objects[key])
  const refs = type => phases.find(p => p.isa === type).files.map(key => objects[objects[key].fileRef].path)
  assert.deepEqual(refs('PBXResourcesBuildPhase'), ['Assets.xcassets'])
  const scheme = text(root + 'xcshareddata/xcschemes/' + name + '.xcscheme')
  const links = [...scheme.matchAll(/<BuildableReference\b[^>]*\/>/g)]
  assert.equal(links.length, 3)
  for (const [ref] of links) {
    assert.ok(ref.includes(`BlueprintIdentifier="${identifier}"`))
    assert.ok(ref.includes(`ReferencedContainer="container:${name}.xcodeproj"`))
    assert.ok(ref.includes(`BuildableName="${name}.app"`))
  }
  assert.match(scheme, /ArchiveAction buildConfiguration="Release"/)
  assert.equal(parse(text('ios/ExportOptions.plist')).destination, 'export')
  assert.ok(!Object.values(objects).some(obj => obj.isa === 'PBXShellScriptBuildPhase'))
  return { sources, compiled: refs('PBXSourcesBuildPhase'), frameworks: refs('PBXFrameworksBuildPhase'),
    settings: settings(target)[0].buildSettings }
}

test('UIKit sources phase contains the supplied implementation, excluding headers and a second entry point', async () => {
  const zip = await unpack({ app, ios: objc, android: null })
  const project = xcode(zip, 'Daymark', app.id, app.name)
  assert.deepEqual(project.sources, ['Daymark.m', 'UI/Title.h'])
  assert.deepEqual(project.compiled, ['Daymark.m'])
  assert.ok(project.frameworks.some(path => path.endsWith('UIKit.framework')))
  assert.equal(project.settings.INFOPLIST_KEY_UIApplicationSceneManifest_Generation, 'NO')
  for (const [path, body] of Object.entries(objc)) assert.equal(zip.text('ios/Sources/' + path), body)
  const entries = Object.keys(zip.files)
  assert.ok(!entries.some(path => path.startsWith('android/') || path.endsWith('.swift')))
  const icon = Buffer.from(zip.files['ios/Assets.xcassets/AppIcon.appiconset/AppIcon.png'])
  assert.deepEqual([icon.readUInt32BE(16), icon.readUInt32BE(20), icon[25]], [1024, 1024, 2])
  assert.doesNotMatch(zip.text('ci/native-builds.yml'), /gradlew|ubuntu-latest/)
})

test('SwiftUI project has one generated App, all user sources and a configurable scheme and display name', async () => {
  const custom = { name: 'Rain Check', id: 'org.example.raincheck' }
  const zip = await unpack({ app: custom, ios: swift, android: null })
  const project = xcode(zip, 'RainCheck', custom.id, custom.name)
  assert.deepEqual(project.compiled, ['ContentView.swift', 'Model/Title.swift', 'RainCheckApp.swift'])
  assert.equal(project.settings.INFOPLIST_KEY_UIApplicationSceneManifest_Generation, 'YES')
  const entry = zip.text('ios/Sources/RainCheckApp.swift')
  assert.match(entry, /import SwiftUI\s+@main\s+struct RainCheckApp: App/)
  assert.match(entry, /WindowGroup\s*{\s*ContentView\(\)/)
  assert.doesNotMatch(entry, /WASI|Oil|Web Sim/)
  assert.deepEqual(JSON.parse(zip.text('studio.json')), { version: 1, app: custom, ios: swift, android: null })
  assert.equal(zip.text('ios/Sources/Model/Title.swift'), swift['Model/Title.swift'])
  const collision = await unpack({ app, ios: { ...swift, 'DaymarkApp.swift': 'let greeting = "Hello"' } })
  assert.equal(collision.text('ios/Sources/DaymarkApp.swift'), 'let greeting = "Hello"')
  assert.match(collision.text('ios/Sources/DaymarkAppEntry.swift'), /@main/)
})

test('Android 35 wrapper, Kotlin and Java sources, XML and Gradle metadata survive a customized export', async () => {
  const custom = { name: 'Rain Check', id: 'org.example.raincheck' }
  const zip = await unpack({ app: custom, ios: null, android })
  const { files, text, modes } = zip
  assert.ok(!Object.keys(files).some(path => path.startsWith('ios/')))
  assert.equal(text('android/app/src/main/java/dev/websim/daymark/MainActivity.kt'), android['MainActivity.kt'])
  assert.equal(text('android/app/src/main/java/helpers/Labels.java'), android['helpers/Labels.java'])
  assert.equal(text('android/app/src/main/res/values/strings.xml'), android['res/values/strings.xml'])
  const main = text('android/app/src/main/AndroidManifest.xml')
  assert.doesNotMatch(main, /<uses-sdk|\spackage\s*=|android:version(?:Name|Code)/)
  assert.ok(main.includes('<uses-permission android:name="android.permission.INTERNET" />'))
  assert.equal(main.slice(main.indexOf('<application')), manifest.slice(manifest.indexOf('<application')))
  assert.match(text('android/app/src/display/AndroidManifest.xml'), /android:label="Rain Check"/)
  assert.deepEqual(JSON.parse(text('studio.json')), { version: 1, app: custom, ios: null, android })
  const appBuild = text('android/app/build.gradle.kts')
  for (const value of ['namespace = "dev.websim.daymark"', 'applicationId = "org.example.raincheck"',
    'compileSdk = 35', 'minSdk = 26', 'targetSdk = 34', 'versionCode = 7', 'versionName = "2.1-beta"'])
    assert.ok(appBuild.includes(value), value)
  assert.match(text('android/build.gradle.kts'), /id\("com.android.application"\) version "9\.4\.1"/)
  assert.equal(modes['android/gradlew'], 0o100755)
  assert.ok(files['android/gradlew.bat'])
  const wrapper = 'android/gradle/wrapper/gradle-wrapper'
  assert.match(text(wrapper + '.properties'), /gradle-9\.8\.2-bin\.zip/)
  assert.match(text(wrapper + '.properties'), /distributionSha256Sum=[a-f0-9]{64}/)
  assert.equal(createHash('sha256').update(files[wrapper + '.jar']).digest('hex'),
    '3b8a25775a69158b5ad2b1d17a80a88dc7b40a352a73eb27d06c612a7ce68e98')
  assert.doesNotMatch(text('ci/native-builds.yml'), /xcodebuild|macos-latest/)
})

test('manifest migration keeps unrelated XML, aliases, localized labels and merge instructions', async () => {
  const src = `<manifest xmlns:a="http://schemas.android.com/apk/res/android"
  xmlns:tools="http://schemas.android.com/tools" package='dev.websim.daymark'>
  <!-- Preserve <uses-sdk android:minSdkVersion="29"/> and package="unrelated". -->
  <uses-sdk a:minSdkVersion = '25' a:maxSdkVersion="35" tools:overrideLibrary="dev.library"/>
  <application a:label="@string/title" a:allowBackup="false"/>
</manifest>`
  const input = { 'MainActivity.java': 'package dev.websim.daymark; class MainActivity {}', 'AndroidManifest.xml': src }
  const { text, files } = await unpack({ app, android: input })
  const xml = text('android/app/src/main/AndroidManifest.xml')
  assert.ok(xml.includes('<!-- Preserve <uses-sdk android:minSdkVersion="29"/> and package="unrelated". -->'))
  assert.ok(xml.includes('<uses-sdk tools:overrideLibrary="dev.library"/>'))
  assert.ok(xml.includes('<application a:label="@string/title" a:allowBackup="false"/>'))
  assert.ok(!files['android/app/src/display/AndroidManifest.xml'])
  assert.match(text('android/app/build.gradle.kts'), /minSdk = 25\s+targetSdk = 35\s+maxSdk = 35/)
  assert.equal(text('android/app/src/main/java/dev/websim/daymark/MainActivity.java'), input['MainActivity.java'])
  const paired = src.replace(' tools:overrideLibrary="dev.library"/>', '></uses-sdk>')
  const exported = await unpack({ app, android: { ...input, 'AndroidManifest.xml': paired } })
  assert.doesNotMatch(exported.text('android/app/src/main/AndroidManifest.xml'), /<uses-sdk\s*>/)
})

test('ZIP is repeatable and CI is opt-in, platform-specific and free of signing or upload credentials', async () => {
  const project = { app, ios: objc, android }
  const original = structuredClone(project)
  const { bytes, files, text } = await unpack(project)
  assert.deepEqual(project, original)
  const reversed = Object.fromEntries(Object.entries(android).reverse())
  assert.deepEqual(bytes, await exportProjects({ ...project, android: reversed }))
  const ci = text('ci/native-builds.yml')
  assert.match(ci, /on:\n  workflow_dispatch:\npermissions:\n  contents: read/)
  assert.match(ci, /CODE_SIGNING_ALLOWED=NO archive/)
  assert.match(ci, /:app:assembleDebug :app:bundleRelease/)
  assert.doesNotMatch(ci, /secrets\.|push:|pull_request:|-allowProvisioningUpdates|jarsigner|publish/)
  assert.ok(!Object.keys(files).some(path => /^\.github\/|\.keystore$|\.jks$|\.p12$|\.mobileprovision$|local.properties$/.test(path)))
  const guide = text('README.md')
  for (const term of ['xcodebuild', 'devicectl device install', '-exportArchive', 'adb install', 'bundleRelease', 'jarsigner', 'Run workflow'])
    assert.ok(guide.includes(term), term)
})

test('Studio reopens the original project and can recover native sources without its snapshot', async () => {
  const project = { app, android, ios: swift }
  const { bytes, files } = await unpack(project)
  assert.deepEqual(importArchive(bytes), { ...project, warnings: [] })
  delete files['studio.json']
  const restored = importArchive(zipSync(files))
  assert.deepEqual(restored.ios, swift)
  assert.deepEqual(restored.app, app)
  assert.equal(restored.android['dev/websim/daymark/MainActivity.kt'], android['MainActivity.kt'])
  assert.equal(restored.android['helpers/Labels.java'], android['helpers/Labels.java'])
  assert.match(restored.android['AndroidManifest.xml'], /package="dev.websim.daymark"/)
  assert.match(restored.android['AndroidManifest.xml'], /android:minSdkVersion="26" android:targetSdkVersion="34"/)
})

test('unsafe paths, build files, duplicate outputs, invalid text and injected settings are rejected', async () => {
  for (const path of ['../File.h', '/File.h', 'C:/File.h', 'foo\\bar.h', 'a//b.h', './File.h',
    'a/../b.h', 'A.m/B.h', 'FOO.h', 'name\0.h', 'aux.h', 'constructor/Foo.h', '.git/config', 'build.gradle.kts']) {
    await assert.rejects(exportProjects({ app, ios: { 'A.m': 'int main() {}', 'foo.h': '', [path]: 'bad' } }), Error, path)
  }
  for (const project of [
    { ios: null, android: null }, { ios: [] }, { ios: { 'A.m': 12 } }, { ios: { 'A.m': '\ud800' } },
    { ios: { 'A.m': 'int main(){}', ...swift } }, { ios: { ...swift, 'Other/Title.swift': '' } },
    { android: { ...android, 'dev/websim/daymark/MainActivity.kt': 'duplicate' } },
    { android: { ...android, 'res/../build.gradle.kts': 'bad' } },
    { android: { ...android, 'res/layout/test.xml': '<!DOCTYPE foo><foo/>' } },
    { android: { ...android, 'AndroidManifest.xml': manifest.replace('dev.websim.daymark', 'bad$code') } },
    { android: { ...android, 'AndroidManifest.xml': manifest.replace('26', '26 + evil()') } },
    { android, app: { ...app, id: 'dev.example."\n}' } }, { ios: objc, app: { ...app, name: '../Hello' } },
  ]) await assert.rejects(exportProjects({ app, ...project }), Error)
})

// Opt in with STUDIO_EXPORT_GRADLE=1, JAVA_HOME, ANDROID_HOME and a warmed
// GRADLE_USER_HOME. The debug key and build outputs stay in disposable scratch.
test('offline Gradle builds a real debug APK and unsigned release AAB from the extracted ZIP', {
  skip: process.env.STUDIO_EXPORT_GRADLE !== '1', timeout: 180000,
}, async t => {
  const scratch = fileURLToPath(new URL('../../.work/studio/exports/', import.meta.url))
  await mkdir(scratch, { recursive: true })
  const dir = await mkdtemp(join(scratch, 'gradle-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const { files } = await unpack({ app, android })
  for (const [path, data] of Object.entries(files)) {
    if (!path.startsWith('android/')) continue
    const file = join(dir, path)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, data, { mode: path === 'android/gradlew' ? 0o755 : 0o644 })
  }
  const cwd = join(dir, 'android')
  const exec = promisify(execFile)
  const env = { ...process.env, HOME: dir, ANDROID_USER_HOME: join(dir, '.android') }
  await exec('./gradlew', ['--offline', '--no-daemon', '--max-workers=2', '-Pkotlin.compiler.execution.strategy=in-process',
    ':app:assembleDebug', ':app:bundleRelease'], { cwd, env, signal: t.signal })
  const output = join(cwd, 'app/build/outputs')
  const debug = join(output, 'apk/debug/app-debug.apk')
  const apk = unzipSync(await readFile(debug))
  assert.ok(apk['classes.dex'] && apk['AndroidManifest.xml'] && apk['resources.arsc'])
  const tools = join(env.ANDROID_HOME, 'build-tools/36.0.0')
  await exec(join(tools, 'apksigner'), ['verify', debug], { cwd, env })
  const { stdout } = await exec(join(tools, 'aapt2'), ['dump', 'badging', debug], { cwd, env })
  assert.match(stdout, /package: name='dev.websim.daymark' versionCode='7' versionName='2.1-beta'/)
  assert.match(stdout, /compileSdkVersion='35'/)
  assert.match(stdout, /minSdkVersion:'26'/)
  assert.match(stdout, /targetSdkVersion:'34'/)
  assert.match(stdout, /launchable-activity: name='dev.websim.daymark.MainActivity'/)
  const bundle = unzipSync(await readFile(join(output, 'bundle/release/app-release.aab')))
  assert.ok(bundle['BundleConfig.pb'] && bundle['base/dex/classes.dex'] && bundle['base/manifest/AndroidManifest.xml'])
  assert.ok(!Object.keys(bundle).some(path => /^META-INF\/[^/]+\.(?:RSA|DSA|EC|SF)$/.test(path)))
})
