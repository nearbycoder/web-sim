import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { rootCertificates } from 'node:tls'
import { openDex } from '../runtime/android/dex.mjs'
import { publicIssuers } from '../runtime/android/issuers.mjs'
import { dexProgram, readClassResource, readResourceFile, readResourceFont, readResourceXML,
  refreshResources, unpackAPK } from '../runtime/android/package.mjs'
import { byId, metrics } from '../runtime/devices.mjs'
import { openDexPreferences } from '../web/dex-preferences.mjs'

// Optional original APK, in demo mode only. Use node --permission with read
// access to this test, the APK, package.json, node_modules, web and runtime.
const file = process.env.WEB_SIM_TEST_COSMOS_APK
const digest = bytes => createHash('sha256').update(bytes).digest('hex')

test('Cosmos · a cold Activity restores the offline demo and opens a conversation', {
  skip: file ? false : 'Set WEB_SIM_TEST_COSMOS_APK to the local APK with Try demo',
  timeout: 60000,
}, async t => {
  assert.equal(process.permission?.has('net'), false)
  assert.equal(process.permission.has('fs.write'), false)
  let attempts = 0, warnings = 0, clock = 10000
  t.mock.method(globalThis, 'fetch', () => { attempts++; throw new Error('Unexpected network request') })
  t.mock.method(performance, 'now', () => clock)
  const profile = crypto.randomUUID()
  const display = metrics(byId.get('pixel-7'))
  const bytes = new Uint8Array(await readFile(file))
  const revision = digest(bytes)
  const issuers = publicIssuers(rootCertificates).map(value => Buffer.from(value, 'base64'))
  let saved
  for (const restored of [false, true]) {
    // Start with a new program link, resource map, heap and app storage
    // handle. Only the encrypted browser records survive between visits.
    const { app, binary } = await unpackAPK(bytes)
    app.revision ??= revision
    const resources = { density: display.dpi, dark: false, strings: new Map() }
    const program = dexProgram(binary, resources)
    const { strings, resourceNames, resourceValues, resourceConfiguration, density, dark, ...verified } = resources
    Object.assign(app.android, verified)
    const prefs = await openDexPreferences(app, () => warnings++, profile)
    if (restored) assert.equal(digest(prefs.snapshot), saved)
    else assert.equal(prefs.snapshot, undefined)
    const actions = [], update = fn => actions.push(fn)
    const labels = []
    const guest = openDex(program, app, {
      measure: (s, size) => s.length * size / 2, box() {}, label() {}, control() {}, raster() {},
      operation(code, words, floats, label, target) {
        if (code === 12 && !target) labels.push(label)
      },
    }, strings, {
      profile, update, issuers, fetcher: globalThis.fetch,
      localHttp: verified.localHttp, verifiedBaseConfig: verified.verifiedBaseConfig,
      store: { async load() { return { cookies: [] } }, async save() {} },
    }, prefs, {
      update, cooperativeIO: true, resourceNames, resourceValues,
      request: (_name, reply) => reply(false),
      classResource: path => readClassResource(binary, path),
      resourceXML: id => readResourceXML(binary, resources, id),
      resourceFont: (id, i) => readResourceFont(binary, resources, id, i),
      resourceFile: id => readResourceFile(binary, resources, id),
      selectResources: (dpi, dark) => refreshResources(binary, resources, dpi, dark),
    })
    async function advance(count) {
      for (let i = 0; i < count; i++) {
        await setImmediate()
        clock += 50
        if (guest.responsePending()) guest.continueResponse()
        else if (guest.slicedWork() || guest.wakeDelay() === 1) guest.wake()
        else for (const run of actions.splice(0, 16)) run()
        if (guest.responsePending()) continue
        guest.frame(clock)
        labels.length = 0
        guest.render()
      }
    }
    const find = label => guest.accessibility().find(n => !n.disabled && (n.actions & 16) && n.label?.includes(label))
    async function tap(label) {
      const node = find(label)
      assert.ok(node, 'Expected a tappable ' + label)
      const x = node.x + node.width / 2, y = node.y + node.height / 2
      guest.pointer(0, x, y)
      guest.pointer(1, x, y)
      await advance(24)
    }
    try {
      guest.connectivity(false, false)
      guest.configure(display, false)
      await advance(24)
      if (!restored) await tap('Try demo')
      assert.equal(find('Try demo'), undefined)
      assert.ok(find('New session'))
      assert.ok(labels.includes('Mine'))
      assert.ok(find('Review chat streaming reconnect path'))
      if (restored) {
        await tap('Review chat streaming reconnect path')
        assert.ok(labels.some(s => s.includes('Offline')))
        assert.ok(labels.some(s => s.includes('chat stream')))
      }
      guest.destroy()
      assert.equal(await prefs.flush(), true)
      assert.ok(prefs.snapshot?.byteLength)
      saved = digest(prefs.snapshot)
    } finally {
      guest.close()
      await prefs.dispose()
    }
  }
  assert.equal(warnings, 0)
  assert.equal(attempts, 0)
  assert.equal(digest(bytes), revision)
})
