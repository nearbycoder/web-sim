import assert from 'node:assert/strict'
import test from 'node:test'
import { unzipSync, zipSync } from 'fflate'
import { exportProjects } from '../export/projects.mjs'
import { importArchive, importGitHub } from '../import/projects.mjs'

function zip(files, options) {
  return zipSync(Object.fromEntries(Object.entries(files).map(([path, data]) =>
    [path, typeof data === 'string' ? Buffer.from(data) : data])), options)
}

// A complete editable project with no SDK, network or build step required.
const app = { name: 'Hello', id: 'dev.websim.hello' }
const ios = {
  'ContentView.swift': 'import SwiftUI\r\nstruct ContentView: View { var body: some View { Text("Hello ☀️") } }\r\n',
}
const android = {
  'AndroidManifest.xml': `<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="dev.websim.hello">
  <application android:label="Hello">
    <activity android:name=".MainActivity" android:exported="true">
      <intent-filter>
        <action android:name="android.intent.action.MAIN" />
        <category android:name="android.intent.category.LAUNCHER" />
      </intent-filter>
    </activity>
  </application>
</manifest>`,
  'MainActivity.kt': `package dev.websim.hello
import android.app.Activity
import android.os.Bundle
import android.widget.TextView

class MainActivity : Activity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        setContentView(TextView(this).apply { text = "Hello ☀️" })
    }
}`,
}
const project = { version: 1, app, ios, android }

test('editable ZIP restores the exact Studio file maps, even alongside generated native files', () => {
  const bytes = zip({
    'Hello/studio.json': JSON.stringify(project),
    'Hello/ios/ContentView.swift': '// older generated copy',
    'Hello/android/app/src/main/java/Old.java': 'class Old {}',
  })
  const copy = bytes.slice()
  assert.deepEqual(importArchive(bytes), { app, ios, android, warnings: [] })
  assert.deepEqual(bytes, copy)
})

test('a Studio export reopens locally and as a streamed native-only GitHub project', async t => {
  const bytes = await exportProjects(project)
  assert.deepEqual(importArchive(bytes), { app, ios, android, warnings: [] })

  // A repository can contain just the generated Xcode and Android projects,
  // and GitHub can stream the archive without advertising its length.
  const native = unzipSync(bytes)
  delete native['studio.json']
  const archive = zipSync(native, { level: 0 })
  t.mock.method(globalThis, 'fetch', () => new Response(new ReadableStream({
    start(controller) {
      for (let at = 0; at < archive.length; at += 8192) controller.enqueue(archive.subarray(at, at + 8192))
      controller.close()
    },
  })))
  const restored = await importGitHub({ repo: 'example/Hello' })
  assert.deepEqual(restored.app, app)
  assert.deepEqual(restored.ios, ios)
  assert.equal(restored.android['dev/websim/hello/MainActivity.kt'], android['MainActivity.kt'])
  assert.match(restored.android['AndroidManifest.xml'], /package="dev.websim.hello"/)
  assert.match(restored.android['AndroidManifest.xml'], /android:targetSdkVersion="35"/)
  assert.match(restored.warnings.join(' '), /@main/)
})

const editable = changes => zip({ 'studio.json': JSON.stringify({ ...project, ...changes }) })

test('invalid Studio metadata, unsafe names and non-text files never become project files', () => {
  for (const changes of [
    { version: 2 }, { app: {} }, { app: { ...app, id: '../secrets' } }, { app: { ...app, name: '../bad' } },
    { android: [] }, { ios: 'not a file map' }, { ios: null, android: null },
    { ios: { 'Main.m': 123 } }, { ios: { 'Main.m': 'a\0b' } }, { ios: { 'Main.m': '\ud800' } },
    { ios: { 'Foo.m': 'one', 'foo.m': 'two' } }, { ios: { 'A.m': 'one', 'A.m/B.h': 'two' } },
    { android: { 'AndroidManifest.xml': '<!DOCTYPE xml><manifest />' } },
  ]) assert.throws(() => importArchive(editable(changes)), Error, JSON.stringify(changes))

  for (const path of ['../bad.m', '/app.m', 'app//bad.m', 'src\\A.m', 'Main View.m', 'apps/.hidden.m',
    '123.m', '-xc.m', 'a\n.m', 'a'.repeat(127) + '.m', '__proto__', 'A/constructor/B.h']) {
    assert.throws(() => importArchive(editable({ ios: { [path]: 'data' } })), /path|name/i, path)
  }
  assert.throws(() => importArchive(zip({ 'studio.json': '{', 'ios/Foo.m': 'fallback' })), /studio\.json/)
})

test('Studio file maps allow only source files and report skipped material without echoing it', () => {
  const result = importArchive(editable({
    app: { ...app, apiToken: 'PRIVATE' },
    ios: {
      ...ios, 'HelloApp.swift': 'import SwiftUI\n@main struct HelloApp: App {}',
      'signing.p12': 'PRIVATE', 'Config.xcconfig': 'PRIVATE', 'run.sh': 'PRIVATE',
    },
    android: {
      ...android, 'build.gradle.kts': 'PRIVATE', 'release.keystore': 'PRIVATE', 'upload.jks': 'PRIVATE',
      'assets/values.xml': 'PRIVATE', 'res/raw/private.xml': '-----BEGIN PRIVATE KEY-----',
      'res/values/strings.xml': '<resources/>',
    },
  }))
  assert.deepEqual(result.app, app)
  assert.deepEqual(result.ios, ios)
  assert.deepEqual(result.android, { ...android, 'res/values/strings.xml': '<resources/>' })
  assert.match(result.warnings.join(' '), /@main/)
  assert.match(result.warnings.join(' '), /scripts|Gradle/)
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE/)
  assert.ok(result.warnings.length <= 10 && result.warnings.every(message => message.length <= 180))
  assert.throws(() => importArchive(editable({ ios: { 'Secret.p12': 'data' }, android: null })), /supported/)
})

test('raw project folders preserve relative names, BOM and line endings and stay inside the selected app', () => {
  const sources = {
    'Sources/main.m': '\ufeff#import "Root.h"\r\nint main(void) { return 0; }\r\n',
    'Sources/Root.h': '#import <UIKit/UIKit.h>\n',
  }
  const root = 'samples-HEAD/apps/Hello/'
  const bytes = zip({
    'samples-HEAD/README.md': 'Read me',
    'samples-HEAD/apps/HelloBeta/ios/Other.m': 'do not import',
    [root + 'ios/Sources/main.m']: sources['Sources/main.m'],
    [root + 'ios/Sources/Root.h']: sources['Sources/Root.h'],
    [root + 'android/MainActivity.kt']: android['MainActivity.kt'],
    [root + 'android/AndroidManifest.xml']: android['AndroidManifest.xml'],
    [root + 'ios/dist.p12']: Uint8Array.of(255, 254),
    [root + 'android/local.properties']: 'private',
    [root + 'android/gradlew']: '#!/bin/sh\nexit 1',
    [root + 'ios/Pods/Dependency/Foo.m']: 'do not import',
  }, { level: 0 })
  for (const folder of ['apps/Hello', 'samples-HEAD/apps/Hello']) {
    const result = importArchive(bytes.buffer, { folder })
    assert.deepEqual(result.app, app)
    assert.deepEqual(result.ios, sources)
    assert.deepEqual(result.android, android)
    assert.match(result.warnings.join(' '), /scripts|Gradle/)
  }
  assert.throws(() => importArchive(bytes, { folder: 'apps/Unknown' }), /folder/i)
  assert.throws(() => importArchive(bytes, { folder: '../apps/Hello' }), /path|folder/i)
})

test('an Android Studio import uses the application main source set and keeps packages and text resources', () => {
  const root = 'example-1.0/app/src/main/'
  const manifest = android['AndroidManifest.xml'].replace('"Hello"', '"@string/app_name"')
  const strings = '<resources><string name="app_name">Hello</string></resources>'
  const layout = '<LinearLayout />\n'
  const helper = 'package dev.websim.hello;\nclass Helper {}'
  const result = importArchive(zip({
    'example-1.0/app/build.gradle.kts': 'plugins { id("com.android.application") }',
    [root + 'AndroidManifest.xml']: manifest,
    [root + 'java/dev/websim/hello/Helper.java']: helper,
    [root + 'kotlin/dev/websim/hello/MainActivity.kt']: android['MainActivity.kt'],
    [root + 'res/values/strings.xml']: strings,
    [root + 'res/layout/activity_main.xml']: layout,
    [root + 'res/drawable/icon.png']: Uint8Array.of(255),
    [root + 'assets/config.xml']: 'excluded',
    [root + 'assets/Demo.java']: 'excluded',
    'example-1.0/app/src/test/java/Test.java': 'excluded',
    'example-1.0/app/src/debug/AndroidManifest.xml': 'excluded',
    'example-1.0/app/build/generated/java/Auto.java': 'excluded',
    'example-1.0/library/src/main/java/External.java': 'excluded',
    'example-1.0/library/src/main/AndroidManifest.xml': 'excluded',
    'example-1.0/buildSrc/src/main/kotlin/Plugin.kt': 'excluded',
  }))
  assert.equal(result.ios, null)
  assert.deepEqual(result.app, app)
  assert.deepEqual(result.android, {
    'AndroidManifest.xml': manifest,
    'dev/websim/hello/Helper.java': helper,
    'dev/websim/hello/MainActivity.kt': android['MainActivity.kt'],
    'res/values/strings.xml': strings,
    'res/layout/activity_main.xml': layout,
  })
  assert.match(result.warnings.join(' '), /Gradle/)
})

test('Studio limits apply to UTF-8 bytes across both platforms and to normalized paths', () => {
  const quarter = 'é'.repeat(128 * 1024)
  const exact = { ios: { 'Main.m': quarter, 'Header.h': quarter }, android: { 'One.java': quarter, 'Two.kt': quarter } }
  assert.deepEqual(importArchive(editable(exact)).ios, exact.ios)
  assert.throws(() => importArchive(editable({ ios: { 'Main.m': quarter + 'a' } })), /256 KiB/)
  assert.throws(() => importArchive(editable({ ...exact, android: { ...exact.android, 'Three.kt': '!' } })), /1 MiB/)
  const atLimit = Object.fromEntries(Array.from({ length: 96 }, (_, i) => ['File' + i + '.m', 'a']))
  assert.equal(Object.keys(importArchive(editable({ ios: atLimit })).ios).length, 96)
  assert.throws(() => importArchive(editable({ ios: { ...atLimit, 'Another.m': 'a' } })), /96/)
  const allowedPath = 'F'.repeat(126) + '.m'
  assert.deepEqual(importArchive(zip({ ['ios/' + allowedPath]: quarter })).ios, { [allowedPath]: quarter })
  assert.throws(() => importArchive(zip({ 'ios/Dir./Main.m': 'a' })), /path/)
  assert.throws(() => importArchive(editable({ app: { ...app, name: 'Bad!' } })), /name/)
  assert.throws(() => importArchive(editable({ app: { ...app, id: 'bad.id-with-dash' } })), /ID|identifier/)
})

test('public GitHub imports request only the fixed codeload endpoint, including default refs and branch subfolders', async t => {
  const requests = []
  const bytes = zip({ 'Hello-feature-ios/demo/studio.json': JSON.stringify(project) })
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push([String(url), options])
    return new Response(bytes)
  })
  const result = await importGitHub({ repo: 'https://github.com/Web-Sim/Hello.git', ref: 'feature/ios', folder: 'demo' })
  assert.deepEqual(result.ios, ios)
  assert.deepEqual(result.android, android)
  assert.match(result.source, /Web-Sim\/Hello/)
  await importGitHub({ repo: 'Web-Sim/Hello', folder: 'demo' })
  await importGitHub({ repo: 'https://github.com/Web-Sim/Hello/', ref: 'v1.2.3', folder: 'demo' })
  assert.deepEqual(requests.map(([url]) => url), [
    'https://codeload.github.com/Web-Sim/Hello/zip/feature/ios',
    'https://codeload.github.com/Web-Sim/Hello/zip/HEAD',
    'https://codeload.github.com/Web-Sim/Hello/zip/v1.2.3',
  ])
  for (const [, options] of requests) {
    assert.equal(options.method ?? 'GET', 'GET')
    assert.equal(options.redirect, 'error')
    assert.equal(options.credentials, 'omit')
    assert.equal(new Headers(options.headers).has('Authorization'), false)
    assert.equal(options.body, undefined)
    assert.ok(options.signal instanceof AbortSignal)
  }
})

test('GitHub rejects unsafe URLs, paths, refs and aborted requests before any network access', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected network request'))
  const repo = 'owner/repo'
  for (const value of [null, 1, '', 'bad owner/app', 'name', 'a/..', '../app', 'owner/.git', 'owner/-/app',
    'http://github.com/a/b', 'https://github.com.evil.test/a/b', 'https://api.github.com/a/b',
    'https://github.com@evil.test/a/b', 'https://user:secret@github.com/a/b', 'https://github.com:443/a/b',
    'https://github.com/a/b/../c', 'https://github.com/a/b#ref', 'https://github.com/a/b?token=secret',
    'https://github.com/a/%2e%2e', 'owner/repo.git\\..', 'owner/repo\n', 'a'.repeat(40) + '/app']) {
    await assert.rejects(importGitHub({ repo: value }), /GitHub repository/)
  }
  for (const ref of [null, 1, '.', '..', '/main', '-x', 'a//b', 'bad/../ref', 'main?', 'x#fragment', 'a\\b',
    'weird.lock', 'abc.', 'x%2Fy', 'foo bar', 'x'.repeat(129)]) {
    await assert.rejects(importGitHub({ repo, ref }), /branch|tag/)
  }
  for (const folder of [null, '/', '../other', 'x/%2e%2e', 'unsafe path', 'a//b', 'a'.repeat(129)]) {
    await assert.rejects(importGitHub({ repo, folder }), /path/)
  }
  await assert.rejects(importGitHub({ repo, signal: AbortSignal.abort() }), { name: 'AbortError' })
  assert.equal(fetch.mock.callCount(), 0)
})

test('GitHub download fails closed on redirects, API errors and both declared and streaming oversize responses', async t => {
  const repo = 'owner/repo'
  const fetch = t.mock.method(globalThis, 'fetch', () => Response.redirect('https://elsewhere.invalid/repo.zip'))
  await assert.rejects(importGitHub({ repo }), /GitHub/)
  fetch.mock.mockImplementation(() => new Response('private', { status: 404 }))
  await assert.rejects(importGitHub({ repo }), /public/)
  const response = new Response(editable({}))
  Object.defineProperty(response, 'url', { value: 'https://elsewhere.invalid/repo.zip' })
  fetch.mock.mockImplementation(() => response)
  await assert.rejects(importGitHub({ repo }), /GitHub/)
  let canceled = false
  fetch.mock.mockImplementation(() => new Response(new ReadableStream({
    cancel() { canceled = true },
  }), { headers: { 'Content-Length': String(16 * 1024 * 1024 + 1) } }))
  await assert.rejects(importGitHub({ repo }), /16 MiB/)
  assert.equal(canceled, true)
  canceled = false
  const chunk = new Uint8Array(1024 * 1024)
  fetch.mock.mockImplementation(() => new Response(new ReadableStream({
    pull(controller) { controller.enqueue(chunk) },
    cancel() { canceled = true },
  }), { headers: { 'Content-Length': '1' } }))
  await assert.rejects(importGitHub({ repo }), /16 MiB/)
  assert.equal(canceled, true)
})

test('both caller cancellation and timeout reach the GitHub transport', async t => {
  const repo = 'owner/repo', caller = new AbortController(), timer = new AbortController()
  t.mock.method(AbortSignal, 'timeout', ms => {
    assert.ok(ms > 0 && ms <= 30000)
    return timer.signal
  })
  t.mock.method(globalThis, 'fetch', (_, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  }))
  const request = importGitHub({ repo, signal: caller.signal })
  caller.abort()
  await assert.rejects(request, { name: 'AbortError' })
  const slow = importGitHub({ repo })
  timer.abort(new DOMException('Too slow', 'TimeoutError'))
  await assert.rejects(slow, { name: 'TimeoutError' })
})

test('Xcode keeps the Objective-C target and reads literal app metadata without following build phases', () => {
  const main = '#import "Views/Hello.h"\nint main(int argc, char **argv) { return 0; }\n'
  const header = '#import <UIKit/UIKit.h>'
  const result = importArchive(zip({
    'Hello-main/Hello.xcodeproj/project.pbxproj': `PRODUCT_BUNDLE_IDENTIFIER = "org.example.hello";
      INFOPLIST_KEY_CFBundleDisplayName = "Hello World";
      shellScript = "UNTRUSTED";`,
    'Hello-main/Hello/main.m': main,
    'Hello-main/Hello/Views/Hello.h': header,
    'Hello-main/Hello/Info.plist': '<plist/>',
    'Hello-main/HelloTests/HelloTests.m': 'excluded',
    'Hello-main/HelloUITests/HelloUITests.m': 'excluded',
    'Hello-main/Vendor/Source/Other.m': 'excluded',
    'Hello-main/Pods/Library/Other.h': 'excluded',
    'Hello-main/Other.framework/Headers/Other.h': 'excluded',
    'Hello-main/Developer.mobileprovision': 'excluded',
    'Hello-main/build.sh': 'excluded',
  }))
  assert.deepEqual(result.app, { name: 'Hello World', id: 'org.example.hello' })
  assert.deepEqual(result.ios, { 'main.m': main, 'Views/Hello.h': header })
  assert.equal(result.android, null)
  assert.doesNotMatch(JSON.stringify(result), /UNTRUSTED|excluded/)
})

test('SwiftUI keeps ContentView and helper source, excluding the app launcher and test targets', () => {
  const helper = '// Called by the @main app\nlet label = "@main"\n'
  const result = importArchive(zip({
    'Example/Example.xcodeproj/project.pbxproj': 'PRODUCT_BUNDLE_IDENTIFIER = dev.websim.example;',
    'Example/Example/ExampleApp.swift': 'import SwiftUI\n@main\nstruct ExampleApp: App {}',
    'Example/Example/ContentView.swift': ios['ContentView.swift'],
    'Example/Example/Views/Helper.swift': helper,
    'Example/ExampleTests/Foo.swift': 'excluded',
    'Example/Package.swift': 'excluded',
    'Example/.build/debug/Auto.swift': 'excluded',
  }))
  assert.deepEqual(result.ios, { ...ios, 'Views/Helper.swift': helper })
  assert.equal(result.android, null)
  assert.match(result.warnings.join(' '), /@main/)
  assert.throws(() => importArchive(zip({ 'App.swift': '@main struct App {}', 'Helper.swift': 'let image = 1' })), /ContentView/)
  assert.throws(() => importArchive(zip({ 'ContentView.swift': 'import SwiftUI\n@main struct App {}' })), /ContentView.*@main/)
  assert.throws(() => importArchive(zip({ 'App.m': 'int main() {}', ...ios })), /SwiftUI|Objective-C/)
})

const nativeGradle = `plugins {
    id("com.android.application")
}

android {
    namespace = "dev.websim.hello"
    compileSdk = 35

    defaultConfig {
        applicationId = "dev.websim.hello"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "1.0"
    }
}`
function gradleZip(manifest, settings = nativeGradle) {
  return zip({
    'daymark-HEAD/android/app/build.gradle.kts': settings,
    'daymark-HEAD/android/app/src/main/AndroidManifest.xml': manifest,
    'daymark-HEAD/android/app/src/main/java/dev/websim/hello/MainActivity.kt': android['MainActivity.kt'],
    'daymark-HEAD/android/app/src/main/res/mipmap-anydpi/icon.xml': '<vector />\n',
    'daymark-HEAD/android/app/src/main/res/values-v27/theme.xml': '<resources />\n',
    'daymark-HEAD/ios/Sources/Daymark.m': 'int main(void) { return 0; }',
    'daymark-HEAD/ios/Daymark.xcodeproj/project.pbxproj': 'PRODUCT_BUNDLE_IDENTIFIER = dev.example.other;',
  })
}

test('AGP 9 export imports missing package and SDK settings only from literal app module values', () => {
  const original = android['AndroidManifest.xml'].replace(' package="dev.websim.hello"', '').replaceAll('\n', '\r\n')
  const result = importArchive(gradleZip(original))
  assert.deepEqual(result.app, app)
  assert.equal(result.android['AndroidManifest.xml'], original.replace('>', ` package="dev.websim.hello">\r\n    <uses-sdk android:minSdkVersion="26" android:targetSdkVersion="35" />`))
  assert.equal(result.android['dev/websim/hello/MainActivity.kt'], android['MainActivity.kt'])
  assert.equal(result.android['res/mipmap-anydpi/icon.xml'], '<vector />\n')
  assert.equal(result.android['res/values-v27/theme.xml'], '<resources />\n')
  assert.deepEqual(result.ios, { 'Daymark.m': 'int main(void) { return 0; }' })
  assert.match(result.warnings.join(' '), /package.*SDK/i)

  const existing = android['AndroidManifest.xml'].replace('>', '>\n  <uses-sdk android:minSdkVersion="24" android:targetSdkVersion="34" />')
  const full = importArchive(gradleZip(existing, nativeGradle.replaceAll('dev.websim.hello', 'org.example.other')))
  assert.equal(full.android['AndroidManifest.xml'], existing)
  assert.deepEqual(full.app, app)
  const justSdk = importArchive(gradleZip(android['AndroidManifest.xml']))
  assert.match(justSdk.android['AndroidManifest.xml'], /android:minSdkVersion="26"/)
  assert.equal((justSdk.android['AndroidManifest.xml'].match(/package=/g) || []).length, 1)
})

test('Gradle expressions and decoys cannot inject settings, and Studio file maps always win', () => {
  const manifest = android['AndroidManifest.xml'].replace(' package="dev.websim.hello"', '')
  for (const settings of [
    '/*\n' + nativeGradle + '\n*/',
    nativeGradle.replace('namespace = "dev.websim.hello"', 'namespace = db.read()').replace('minSdk = 26', 'minSdk = foo()'),
    nativeGradle.replace('namespace = "dev.websim.hello"', 'namespace = "dev.websim.hello" + suffix').replace('targetSdk = 35', 'targetSdk = 35 + offset'),
  ]) {
    const result = importArchive(gradleZip(manifest, settings))
    assert.equal(result.android['AndroidManifest.xml'], manifest)
    assert.match(result.warnings.join(' '), /package/i)
  }
  const explicit = importArchive(zip({ 'studio.json': JSON.stringify(project), 'android/app/build.gradle.kts': nativeGradle }))
  assert.deepEqual(explicit.android, android)
})

test('archive paths, symlinks, binary files and ambiguous source roots are refused', () => {
  const valid = { 'ios/Main.m': 'int main() { return 0; }' }
  for (const path of ['../Main.m', 'ios/../../Main.m', '/a/b.m', 'ios//Extra.m', 'ios/./E.m', 'C:/Bad.m',
    'ios\\Escape.m', 'ios/bad\0name.h', 'ios/Main View.m', 'ios/2bad.h', 'ios/-x.m']) {
    assert.throws(() => importArchive(zip({ ...valid, [path]: 'text' })), /path/i, path)
  }
  const link = [Buffer.from('../outside.m'), { os: 3, attrs: 0o120777 << 16 }]
  assert.throws(() => importArchive(zip({ ...valid, 'ios/link.m': link })), /link/i)
  for (const src of [Uint8Array.of(255), Uint8Array.of(192, 128), Buffer.from('abc\0foo')]) {
    assert.throws(() => importArchive(zip({ 'ios/Main.m': src })), /UTF-8/)
  }
  assert.throws(() => importArchive(zip({ 'ios/Main.m': 'a', 'ios/main.M.m': 'a', 'ios/MAIN.m': 'b' })), /unique|Duplicate/)
  assert.throws(() => importArchive(zip({ 'A/src/main/AndroidManifest.xml': 'one', 'B/src/main/AndroidManifest.xml': 'two' })), /folder/)
  assert.throws(() => importArchive(zip({ 'A.xcodeproj/project.pbxproj': 'one', 'B.xcodeproj/project.pbxproj': 'two' })), /folder/)
  assert.throws(() => importArchive(zip({ 'build.gradle': 'no app', 'keystore.jks': 'private' })), /supported/)
})

test('compressed, declared, inflated and selected project sizes are independently bounded', () => {
  assert.throws(() => importArchive(new Uint8Array(16 * 1024 * 1024 + 1)), /16 MiB/)
  const tooMany = Object.fromEntries(Array.from({ length: 4097 }, (_, i) => ['a' + i, '']))
  assert.throws(() => importArchive(zip(tooMany, { level: 0 })), /4096/)
  const manySources = Object.fromEntries(Array.from({ length: 97 }, (_, i) => ['ios/A' + i + '.m', 'a']))
  assert.throws(() => importArchive(zip(manySources)), /96/)
  assert.throws(() => importArchive(zip({ 'ios/A.m': 'a'.repeat(256 * 1024 + 1) })), /256 KiB/)
  assert.throws(() => importArchive(zip({ 'studio.json': ' '.repeat(3 * 1024 * 1024 + 1) })), /studio.json/)
  const big = Buffer.from(zip({ 'ios/Main.m': 'a'.repeat(1024 * 1024) }))
  const central = big.readUInt32LE(big.length - 6)
  for (const fakeSize of [64 * 1024 * 1024 + 1, 16]) {
    big.writeUInt32LE(fakeSize, 22)
    big.writeUInt32LE(fakeSize, central + 24)
    assert.throws(() => importArchive(big), fakeSize === 16 ? /compressed|ZIP/ : /64 MiB/)
  }
})

test('truncated ZIPs, duplicate members and inconsistent payloads, names or flags never return partial data', () => {
  const plain = Buffer.from(zip({ 'ios/Foo.m': 'one' }, { level: 0 }))
  const central = plain.readUInt32LE(plain.length - 6)
  for (const offset of [0, 6, 8, 14, 18, 22, 26, 30, central - 1, central, central + 46, plain.length - 6]) {
    const bytes = Buffer.from(plain)
    bytes[offset] ^= 1
    assert.throws(() => importArchive(bytes), /ZIP/, 'byte offset ' + offset)
  }
  for (const end of [0, 8, 22, plain.length - 1]) {
    assert.throws(() => importArchive(plain.subarray(0, end)), /ZIP/)
  }
  const duplicate = Buffer.from(zip({ 'ios/Foo.m': 'first', 'ios/Bar.m': 'second' }, { level: 0 }))
  for (const offset of [duplicate.indexOf('Bar.m'), duplicate.lastIndexOf('Bar.m')]) duplicate.write('Foo.m', offset)
  assert.throws(() => importArchive(duplicate), /duplicate/i)
  assert.deepEqual(importArchive(Buffer.concat([Buffer.alloc(19), plain]).subarray(19)).ios, { 'Foo.m': 'one' })
})

test('streamed ZIP entries require a matching signed or unsigned data descriptor', () => {
  const bytes = Buffer.from(zip({ 'ios/Main.m': 'test' }))
  const central = bytes.readUInt32LE(bytes.length - 6)
  const descriptor = Buffer.from(bytes.subarray(14, 26))
  bytes.fill(0, 14, 26)
  bytes[6] |= 8
  bytes[central + 8] |= 8
  assert.throws(() => importArchive(bytes), /ZIP/)
  for (const signature of [Buffer.alloc(0), Buffer.from([0x50, 0x4b, 0x07, 0x08])]) {
    const stream = Buffer.concat([bytes.subarray(0, central), signature, descriptor, bytes.subarray(central)])
    stream.writeUInt32LE(central + signature.length + descriptor.length, stream.length - 6)
    assert.deepEqual(importArchive(stream).ios, { 'Main.m': 'test' })
    stream[central + signature.length + 4] ^= 1
    assert.throws(() => importArchive(stream), /ZIP/)
  }
})

test('Android package segments are not test or build folders, and JNI headers do not create an iOS app', () => {
  const manifest = '<manifest package="com.test.app"></manifest>'
  const result = importArchive(zip({
    'app/src/main/AndroidManifest.xml': manifest,
    'app/src/main/java/com/test/app/MainActivity.java': 'class MainActivity {}',
    'app/src/main/kotlin/com/test/app/build/Details.kt': 'class Details',
    'app/src/main/cpp/Native.h': 'void native(void);',
    'app/src/main/java/res/values/stray.xml': 'excluded',
    'app/src/androidTest/java/com/test/app/Tests.java': 'excluded',
    'app/build/tmp/Generated.java': 'excluded',
  }))
  assert.deepEqual(result.android, {
    'AndroidManifest.xml': manifest,
    'com/test/app/MainActivity.java': 'class MainActivity {}',
    'com/test/app/build/Details.kt': 'class Details',
  })
  assert.equal(result.ios, null)
})

test('a single raw platform does not absorb unconnected sources elsewhere in the repository', () => {
  const result = importArchive(zip({
    'repo/ios/Main.m': 'int main() { return 0; }',
    'repo/Tools/Convert.java': 'excluded',
    'repo/Tools/Other.h': 'excluded',
    'repo/docs/snippet.kt': 'excluded',
  }))
  assert.deepEqual(result.ios, { 'Main.m': 'int main() { return 0; }' })
  assert.equal(result.android, null)
})

test('a raw project can share a ZIP with a README, while sibling projects require a folder choice', () => {
  const files = {
    'README.md': 'collection',
    'Hello/ios/Main.m': 'int main() { return 0; }',
    'Hello/android/AndroidManifest.xml': '<manifest package="com.test.hello"></manifest>',
    'Hello/android/com/test/hello/MainActivity.java': 'class MainActivity {}',
  }
  const app = importArchive(zip(files))
  assert.deepEqual(app.ios, { 'Main.m': files['Hello/ios/Main.m'] })
  assert.equal(app.android['com/test/hello/MainActivity.java'], 'class MainActivity {}')
  assert.deepEqual(app.app, { name: 'Hello', id: 'com.test.hello' })
  const many = zip({ ...files, 'Other/ios/Main.m': 'other' })
  assert.throws(() => importArchive(many), /folder/i)
  assert.deepEqual(importArchive(many, { folder: 'Other' }).ios, { 'Main.m': 'other' })
  assert.deepEqual(importArchive(many, { folder: 'Hello' }), app)
  assert.throws(() => importArchive(zip({ 'One/studio.json': JSON.stringify(project), 'Two/ios/App.m': 'two' })), /folder/i)
})
