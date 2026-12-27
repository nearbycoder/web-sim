import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { primaryDex, unpackAPK } from '../../runtime/android/package.mjs'
import { phone, runtime } from '../../tests/dex-helpers.mjs'
import { androidTools, buildAndroid } from '../build/android.mjs'

const tools = await androidTools()
const sdk = { skip: !tools.available && tools.detail, timeout: 60000 }
const exec = promisify(execFile)
const app = { id: 'dev.websim.test', name: 'Studio' }
const manifest = `<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="dev.websim.test">
  <application android:label="@string/name" android:debuggable="false">
    <activity android:name=".MainActivity" android:exported="true">
      <intent-filter>
        <action android:name="android.intent.action.MAIN"/>
        <category android:name="android.intent.category.LAUNCHER"/>
      </intent-filter>
    </activity>
  </application>
</manifest>`
const base = {
  'AndroidManifest.xml': manifest,
  'res/values/strings.xml': '<resources><string name="name">Studio</string></resources>',
  'demo/Labels.java': 'package dev.websim.test; public class Labels { public static String text() { return "First"; } }',
}
const java = {
  ...base,
  'MainActivity.java': `package dev.websim.test;
    import android.app.Activity;
    import android.os.Bundle;
    import android.widget.Button;
    public class MainActivity extends Activity {
      @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        Button action = new Button(this);
        action.setAllCaps(false);
        action.setText(Labels.text());
        action.setOnClickListener(view -> action.setText(getString(R.string.name)));
        setContentView(action);
      }
    }`,
}

async function compile(t, files, observe = () => {}, id = app.id) {
  const dir = await mkdtemp(join(tmpdir(), 'studio-android-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const calls = []
  const result = await buildAndroid({
    dir, files, app: { ...app, id }, signal: t.signal,
    async run(command, args, { cwd, signal, timeoutMs }) {
      calls.push({ command, args })
      observe(command, args)
      return exec(command, args, { cwd, timeout: timeoutMs, signal })
    },
  })
  assert.equal(result.filename, 'Studio.apk')
  assert.equal(result.format, 'apk')
  const { app: info, binary } = await unpackAPK(result.bytes)
  assert.equal(info.bundle, id)
  assert.equal(info.title, app.name)
  assert.equal(info.android.activity, app.id + '.MainActivity')
  const resources = { density: phone.dpi, dark: false, strings: new Map() }
  const dex = primaryDex(binary, resources)
  const guest = runtime(dex, info.android.activity, resources)
  return { guest, result, calls, dir }
}

test('Android builds refuse unsafe paths, executable inputs and external XML before starting a tool', async () => {
  const run = () => assert.fail('Invalid projects must be rejected before compilation')
  for (const name of ['../Secret.java', 'demo/../../Stub.java', '/tmp/X.java', 'X\\Y.kt',
    'res/values/../strings.xml', '-J-option.java', '@args.kt', 'gradlew', 'processor.jar', 'mainactivity.java']) {
    await assert.rejects(buildAndroid({ files: { ...java, [name]: 'bad' }, app, run }), /Invalid|Unsupported|Duplicate/)
  }
  await assert.rejects(buildAndroid({ files: { ...java, 'AndroidManifest.xml': '<!DOCTYPE manifest>' + manifest }, app, run }),
    /XML declarations/)
  await assert.rejects(buildAndroid({ files: { ...java, 'Large.kt': 'x'.repeat(2 << 20) }, app, run }), /2 MiB/)
  await assert.rejects(buildAndroid({ files: java, app: { ...app, id: 'com.bad/path' }, run }), /application ID/)
})

test('cancelling an Android build leaves no running compilation stages', async t => {
  const signal = AbortSignal.abort()
  await assert.rejects(buildAndroid({ signal }), { name: 'AbortError' })
  if (!tools.available) return
  const controller = new AbortController()
  const dir = await mkdtemp(join(tmpdir(), 'studio-android-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  let stages = 0
  await assert.rejects(buildAndroid({
    dir, files: java, app, signal: controller.signal,
    async run(command, args, options) {
      assert.equal(options.signal, controller.signal)
      stages++
      controller.abort()
      return {}
    },
  }), { name: 'AbortError' })
  assert.equal(stages, 1)
})

test('edits change real Java APK behavior and preserve the debug signing identity', sdk, async t => {
  const original = await compile(t, java)
  const edited = await compile(t, { ...java, 'demo/Labels.java': base['demo/Labels.java'].replace('First', 'Edited') })
  assert.deepEqual(original.guest.draw(), ['First'])
  assert.deepEqual(original.guest.click(), ['Studio'])
  assert.deepEqual(edited.guest.draw(), ['Edited'])
  assert.notDeepEqual(original.result.bytes, edited.result.bytes)
  assert.equal(java['AndroidManifest.xml'], manifest)
  async function certificate({ calls, dir }) {
    const apk = join(dir, 'signed.apk')
    const aapt2 = calls.find(c => basename(c.command) === 'aapt2').command
    const { stdout: metadata } = await exec(aapt2, ['dump', 'badging', apk])
    assert.match(metadata, /^application-debuggable$/m)
    const javac = calls.find(c => basename(c.command) === 'javac')
    assert.ok(javac.args.includes('-proc:none') && javac.args.includes('-g'))
    const d8 = calls.find(c => c.args.includes('com.android.tools.r8.D8'))
    assert.ok(d8.args.includes('--debug'))
    const { command, args } = calls.find(c => c.args.includes('verify'))
    const { stdout } = await exec(command, [...args.slice(0, -1), '--verbose', '--print-certs', apk])
    assert.match(stdout, /Verified using v2 scheme.*: true/)
    return /certificate SHA-256 digest: ([a-f0-9]{64})/.exec(stdout)[1]
  }
  assert.equal(await certificate(original), await certificate(edited))
})

test('Android compiler reports the edited source and line and never signs a broken build', sdk, async t => {
  const called = []
  await assert.rejects(compile(t, { ...java, 'MainActivity.java': 'package dev.websim.test;\npublic class MainActivity { ??? }' },
    (_, args) => called.push(...args)), error => {
    assert.match(error.stderr, /MainActivity\.java:2:/)
    return true
  })
  assert.ok(!called.includes('sign'))
})

test('missing activity classes and unsafe namespaces report manifest diagnostics before signing', sdk, async t => {
  const called = []
  const check = change => compile(t, { ...java, 'AndroidManifest.xml': change }, (_, args) => called.push(...args))
  await assert.rejects(check(manifest.replace('.MainActivity', '.Absent')),
    /AndroidManifest\.xml:3: error: No compiled activity named dev\.websim\.test\.Absent/)
  await assert.rejects(check(manifest.replace('dev.websim.test', '../../other')),
    /AndroidManifest\.xml:1: error: Invalid Android namespace/)
  assert.ok(!called.includes('sign'))
})

test('a Gradle manifest can omit package while Java and R use a different namespace from the app ID', sdk, async t => {
  const xml = '<?xml version="1.0"?>\r\n<!-- <manifest package="comment.only"> -->\r\n' +
    manifest.replace(' package="dev.websim.test"', '').replaceAll('\n', '\r\n')
  const sources = Object.freeze({
    ...base,
    'AndroidManifest.xml': xml,
    'res/mipmap-anydpi/icon.xml': `<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
      <background android:drawable="@android:color/white"/>
      <foreground android:drawable="@android:color/black"/>
    </adaptive-icon>`,
    'dev/websim/test/MainActivity.java': '/*\npackage comment.only;\n*/\n' + java['MainActivity.java'],
  })
  const snapshot = structuredClone(sources)
  const { guest, result } = await compile(t, sources, undefined, 'dev.studio.installed')
  assert.equal((await unpackAPK(result.bytes)).app.minimum, '26')
  assert.match(result.warnings.join(' '), /adaptive icon/)
  assert.deepEqual(guest.draw(), ['First'])
  assert.deepEqual(guest.click(), ['Studio'])
  assert.deepEqual(sources, snapshot)
})

test('a renamed package keeps relative activity aliases and compiled resources in their original namespace', sdk, async t => {
  const xml = manifest.replace('<intent-filter>', `</activity>
    <activity-alias android:name=".Start" android:targetActivity=".MainActivity" android:exported="true">
      <intent-filter>`).replace('</activity>\n  </application>', '</activity-alias>\n  </application>')
  const files = Object.freeze({ ...java, 'AndroidManifest.xml': xml.replaceAll('android:', 'a:').replace('xmlns:android', 'xmlns:a') })
  const { guest } = await compile(t, files, undefined, 'dev.studio.installed')
  assert.deepEqual(guest.draw(), ['First'])
  assert.deepEqual(guest.click(), ['Studio'])
})

test('Kotlin resolves Java classes and Android resources and runs Kotlin collections in Web Sim', {
  ...sdk, skip: sdk.skip || (!tools.kotlin && 'Install Kotlin or a cached Gradle distribution'),
}, async t => {
  const { guest } = await compile(t, {
    ...base,
    'AndroidManifest.xml': manifest.replace(' package="dev.websim.test"', ''),
    'MainActivity.kt': `package dev.websim.test
      import android.app.Activity
      import android.os.Bundle
      import android.widget.TextView
      class MainActivity : Activity() {
        override fun onCreate(state: Bundle?) {
          super.onCreate(state)
          val label = TextView(this)
          label.text = listOf(Labels.text(), getString(R.string.name)).joinToString(" + ")
          setContentView(label)
        }
      }`,
  }, undefined, 'dev.studio.kotlin')
  assert.deepEqual(guest.draw(), ['First + Studio'])
})
