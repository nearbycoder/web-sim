// These tests consume finished Daymark packages without invoking either build
// driver or fetching artifacts. Missing defaults skip. Explicit paths must work.
// STUDIO_XCODE_IPA=/path/to/Daymark.ipa STUDIO_GRADLE_APK=/path/to/app-debug.apk \
//   node --test studio/test/native-artifacts.test.mjs
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { byId, metrics } from '../../runtime/devices.mjs'
import { digest } from '../../runtime/digest.mjs'
import { loadOil } from '../../runtime/ios/oil.mjs'
import { unpackIPA } from '../../runtime/ios/package.mjs'
import { loadUnicorn } from '../../runtime/ios/unicorn.mjs'
import { Views } from '../../runtime/ios/views.mjs'
import { openDex } from '../../runtime/android/dex.mjs'
import { dexProgram, unpackAPK } from '../../runtime/android/package.mjs'

const release = resolve(import.meta.dirname, '../../.work/studio/release')
const bundle = 'dev.websim.daymark'

function verifyArtifact(label, key, filename, open) {
  const path = process.env[key] ?? resolve(release, filename)
  test(label, {
    skip: process.env[key] === undefined && !existsSync(path) && 'Supply ' + key + ' or cache ' + filename,
    timeout: 60000,
  }, async t => {
    // Freeze the date so a midnight rollover cannot change the selected day.
    t.mock.method(Date, 'now', () => Date.UTC(2026, 11, 31, 12))
    const blocked = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'))
    const bytes = new Uint8Array(await readFile(path))
    const original = await digest(bytes)
    t.diagnostic(bytes.length + ' bytes · SHA-256 ' + original)
    const screen = await open(t, bytes, original, blocked)
    function check(count) {
      const { text, controls } = screen.read()
      const expected = ['Daymark', 'Drink water', 'Read a book', count + ' of 4 complete', count * 25 + '%']
      for (const item of expected) assert.ok(text.includes(item), 'Missing ' + item + ' in ' + JSON.stringify(text))
      const done = controls.filter(c => c.label?.endsWith(', complete'))
      assert.equal(done.length, count)
      assert.equal(controls.filter(c => c.label?.endsWith(', incomplete')).length, 4 - count)
      return controls
    }
    function tap(count, name) {
      const controls = check(count)
      const target = controls.find(c => c.label?.startsWith(name))
      assert.ok(target, 'Missing ' + name + ' in ' + JSON.stringify(controls.map(c => c.label)))
      screen.tap(target)
    }
    tap(0, 'Drink water')
    tap(1, 'Read a book')
    tap(2, 'Reset day')
    tap(0, 'Undo reset')
    check(2)
    assert.equal(blocked.mock.callCount(), 0)
    assert.equal(await digest(bytes), original)
  })
}

verifyArtifact('Daymark IPA runs native ARM64 actions from the supplied package',
  'STUDIO_XCODE_IPA', 'Daymark-unsigned.ipa', async (t, bytes, expected, blocked) => {
    const asset = name => readFile(new URL('../../public/' + name, import.meta.url))
    const { app, binary, resources, images } = await unpackIPA(bytes, await asset('lzfse.wasm'))
    assert.equal(app.bundle, bundle)
    assert.equal(app.hashes.ipa, expected)
    assert.ok(app.targets.includes('arm64'))
    t.diagnostic(app.libraries + ' linked libraries · ' + app.imports + ' imports · iOS ' + app.minimum)
    const oil = await loadOil(await asset('ios.wasm'))
    const display = metrics(byId.get('iphone-18-pro'))
    const guest = new Views(await loadUnicorn(MUnicorn), binary, {
      oil, app, bundle, images, resources, display, timeZone: 'UTC',
      request: blocked, openURL: blocked, webSocket: blocked, authenticate: blocked,
    })
    t.after(() => guest.close())
    guest.launch(bundle)
    guest.advance()
    assert.ok(guest.stats().translatedInstructions > 0)
    return {
      read() {
        const nodes = guest.tree[0].elements
        return {
          text: nodes.map(n => n.text),
          controls: nodes.filter(n => n.action).map(n => ({
            id: n.action, label: n.accessibility || n.text || n.children?.[0]?.text,
          })),
        }
      },
      tap: control => guest.activate(control.id),
    }
  })

verifyArtifact('Daymark APK runs touch actions from the supplied Gradle package',
  'STUDIO_GRADLE_APK', 'app-debug.apk', async (t, bytes, expected) => {
    const { app } = await unpackAPK(bytes)
    assert.equal(app.bundle, bundle)
    assert.equal(app.hashes.apk, expected)
    assert.equal(app.android.activity, bundle + '.MainActivity')
    const display = metrics(byId.get('pixel-7'))
    const resources = { density: display.dpi, dark: false, strings: new Map() }
    // AGP can split MainActivity into a secondary DEX even for this small app.
    const dex = dexProgram(bytes, resources)
    const images = Array.isArray(dex) ? dex.length : 1
    assert.equal(images, app.android.dexCount)
    t.diagnostic(images + ' DEX images · Android target API ' + app.android.target)
    const text = [], controls = []
    const guest = openDex(dex, app, {
      measure: (s, size) => s.length * size / 2,
      box() {},
      label: value => text.push(value),
      control: (id, label, x, y, width, height) => controls.push({ id, label, x, y, width, height }),
    }, resources.strings, undefined, undefined, {
      resourceNames: resources.resourceNames, resourceValues: resources.resourceValues,
    })
    t.after(() => guest.destroy())
    guest.configure(display, false)
    return {
      read() {
        text.length = controls.length = 0
        guest.render()
        return { text, controls }
      },
      tap({ x, y, width, height }) {
        guest.pointer(0, x + width / 2, y + height / 2)
        guest.pointer(1, x + width / 2, y + height / 2)
      },
    }
  })
