import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import test from 'node:test'
import { unzipSync } from 'fflate'
import { primaryDex, unpackAPK } from '../../runtime/android/package.mjs'
import { phone, runtime } from '../../tests/dex-helpers.mjs'
import { buildAndroid } from '../build/android.mjs'
import { capabilities, compile, isolatedRunner } from '../build/runner.mjs'
import { getTemplate, work } from '../host/project.mjs'

const tools = await capabilities()
const skip = !tools.sandbox || !tools.android.bundle ? 'Requires isolated Android SDK tools and bundletool-all' : false
const manifest = 'AndroidManifest.xml'

// Exercise the real sandbox and trace tool arguments. Neither an upload key
// nor the persistent Studio debug key may participate in this build.
async function build(t, project, observe) {
  const dir = await mkdtemp(join(work, 'bundle, test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const sandbox = isolatedRunner(dir, t.signal)
  const calls = []
  const original = structuredClone(project)
  const result = await buildAndroid({
    dir, app: project.app, files: project.android, signal: t.signal, bundle: true,
    async run(command, args, options) {
      assert.ok(['java', 'javac', 'aapt2'].includes(basename(command)))
      assert.ok(!args.some(arg => ['--ks', '--debug', '--debug-mode', 'sign'].includes(arg) || arg.endsWith('/apksigner.jar')))
      calls.push({ command, args })
      await observe?.(args)
      return sandbox(command, args, options)
    },
  })
  assert.deepEqual(project, original)
  assert.equal(result.format, 'aab')
  assert.equal(result.filename, project.app.name.replaceAll(' ', '-') + '-unsigned.aab')
  const link = calls.find(c => c.args[0] === 'link')
  assert.ok(link.args.includes('--proto-format'))
  assert.ok(calls.find(c => c.args.includes('com.android.tools.r8.D8')).args.includes('--release'))
  const validation = calls.at(-1)
  assert.ok(validation.args.includes('validate'))
  const output = validation.args.find(arg => arg.startsWith('--bundle='))
  assert.ok(result.bytes.equals(await readFile(output.slice('--bundle='.length))))
  const files = unzipSync(result.bytes)
  for (const path of ['BundleConfig.pb', 'base/manifest/AndroidManifest.xml', 'base/resources.pb', 'base/dex/classes.dex']) {
    assert.ok(files[path]?.length, path)
  }
  assert.ok(!Object.keys(files).some(path => /^META-INF\/|\.(?:kt|java|class|jks|p12|arsc)$/i.test(path)))
  assert.equal(Buffer.from(files['base/dex/classes.dex']).toString('ascii', 0, 4), 'dex\n')

  // Ask the official CLI to materialize an actual universal APK from this
  // AAB in a separate networkless invocation. No ADB or device is involved.
  const javaArgs = validation.args.slice(0, validation.args.indexOf('validate'))
  const bundletool = (...args) => sandbox(validation.command, [...javaArgs, ...args, output])
  const { stdout: xml } = await bundletool('dump', 'manifest')
  assert.ok(xml.includes('package="' + project.app.id + '"'))
  assert.doesNotMatch(xml, /(?:debuggable|testOnly)="true"/)
  const set = join(dir, 'generated.apks')
  await bundletool('build-apks', '--mode=universal', '--max-threads=2', '--output=' + set, '--aapt2=' + link.command)
  const apk = unzipSync(await readFile(set))['universal.apk']
  const { app, binary, icon } = await unpackAPK(apk)
  assert.equal(app.bundle, project.app.id)
  const resources = { density: phone.dpi, dark: false, strings: new Map() }
  const guest = runtime(primaryDex(binary, resources), app.android.activity, resources)
  t.after(() => guest.guest.destroy())
  return { app, files, icon, xml, draw: guest.draw }
}

test('Daymark exports an unsigned release bundle with an alias, a renamed ID and its adaptive icon',
  { skip, timeout: 90000 }, async t => {
    const project = await getTemplate('daymark')
    project.app.id = 'dev.example.renamed'
    project.android[manifest] = project.android[manifest]
      .replace('package="dev.websim.daymark" ', '')
      .replace('versionCode="1"', 'versionCode="47"')
      .replace('versionName="1.0"', 'versionName="2.3.1"')
      .replace('<application ', '<!-- android:debuggable="true" -->\n    <application android:debuggable="false" android:testOnly="false" ')
      .replace('<intent-filter>', '</activity>\n        <activity-alias android:name=".Launch" android:targetActivity=".MainActivity" android:exported="true"><intent-filter>')
      .replace('</activity>\n    </application>', '</activity-alias>\n    </application>')
    project.android['MainActivity.java'] = project.android['MainActivity.java'].replace('"Daymark"', '"Release edit"')
    const { app, files, icon, draw, xml } = await build(t, project)
    assert.equal(app.build, '47')
    assert.equal(app.version, '2.3.1')
    assert.equal(app.minimum, '26')
    assert.equal(app.android.target, 35)
    assert.equal(app.android.activity, 'dev.websim.daymark.MainActivity')
    assert.match(xml, /targetActivity="dev\.websim\.daymark\.MainActivity"/)
    assert.ok(Object.keys(files).some(path => /^base\/res\/mipmap[^/]*\/daymark.xml$/.test(path)))
    assert.ok(icon)
    assert.ok(draw().includes('Release edit'))
  })

test('an edited Kotlin activity runs from a bundletool-generated APK',
  { skip: skip || (!tools.android.kotlin && 'Requires Kotlin'), timeout: 120000 }, async t => {
    const project = await getTemplate('modern')
    project.app.name = 'My App'
    project.android['MainActivity.kt'] = project.android['MainActivity.kt'].replace('"Hello"', '"Kotlin release"')
    const { draw } = await build(t, project)
    assert.deepEqual(draw(), ['Kotlin release'])
  })

test('release manifest validation rejects alternate prefixes, resource flags and encoded debug values',
  { skip, timeout: 60000 }, async t => {
    const project = await getTemplate('blank')
    const xml = project.android[manifest].replaceAll('android:', 'a:').replace('xmlns:android', 'xmlns:a')
    const application = value => xml.replace('<application ', '<application ' + value + ' ')
    project.android['res/values/flags.xml'] = '<resources><bool name="test">true</bool></resources>'
    for (const [invalid, reason] of [
      [application('a:debuggable="true"'), /android:debuggable/],
      [application('a:debuggable="&#116;rue"'), /android:debuggable/],
      [application('a:testOnly="true"'), /android:testOnly/],
      [application('a:testOnly="@bool/test"'), /android:testOnly/],
      [xml.replace('<activity ', '<profileable a:shell="true"/><activity '), /android:shell/],
      [xml.replace('<application ', '<instrumentation a:name=".Probe" a:targetPackage="dev.websim.hello"/><application '), /instrumentation/],
      [xml.replace('versionCode="1"', 'versionCode="0"'), /positive version code/],
    ]) {
      project.android[manifest] = invalid
      await assert.rejects(compile(project, 'android', t.signal, { bundle: true }), error => {
        assert.match(error.diagnostics, /^AndroidManifest\.xml:\d+: error:/)
        assert.match(error.diagnostics, reason)
        return true
      })
    }
  })

test('failed validation prevents a corrupt bundle from being returned', { skip, timeout: 60000 }, async t => {
  const project = await getTemplate('blank')
  let corrupted = false
  await assert.rejects(build(t, project, async args => {
    if (!args.includes('validate')) return
    const output = args.find(arg => arg.startsWith('--bundle=')).slice('--bundle='.length)
    await writeFile(output, 'invalid bundle')
    corrupted = true
  }), error => corrupted && error.tool === 'java' && /bundle|zip/i.test(error.message))
})

test('cancellation and untrusted archives are rejected before any bundle tools run', async () => {
  const app = { id: 'dev.example.unsafe', name: 'Unsafe' }
  const run = () => assert.fail('Unexpected command')
  const opts = { app, run, bundle: true }
  await assert.rejects(buildAndroid({ ...opts, signal: AbortSignal.abort() }), { name: 'AbortError' })
  for (const path of ['bundletool.jar', 'base.zip', 'classes.dex', '../unsigned.aab', 'gradlew']) {
    const files = { [manifest]: '<manifest/>', 'MainActivity.java': 'class MainActivity {}', [path]: 'data' }
    await assert.rejects(buildAndroid({ ...opts, files }), /Invalid|Unsupported/)
  }
})
