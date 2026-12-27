import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { buildSync } from 'esbuild'
import { IDBFactory } from 'fake-indexeddb'
import { strFromU8, unzipSync } from 'fflate'
import { primaryDex, unpackAPK } from '../../runtime/android/package.mjs'
import { byId, metrics } from '../../runtime/devices.mjs'
import { loadOil } from '../../runtime/ios/oil.mjs'
import { unpackIPA } from '../../runtime/ios/package.mjs'
import { Views } from '../../runtime/ios/views.mjs'
import { capabilities, compile } from '../build/runner.mjs'
import { exportProjects } from '../export/projects.mjs'
import { getTemplate, root } from '../host/project.mjs'
import { importArchive } from '../import/projects.mjs'

const tools = await capabilities()
const iphone = byId.get('iphone-17-pro')
const pixel = byId.get('pixel-9')

async function previewUIKit({ bytes }, id, greeting) {
  const { app, binary } = await unpackIPA(bytes)
  assert.equal(app.bundle, id)
  const oil = await loadOil(await readFile(join(root, 'public/ios.wasm')))
  const guest = new Views(await MUnicorn(), binary, { oil, display: metrics(iphone), bundle: id })
  try {
    guest.launch(id)
    guest.advance()
    function check({ width, height }) {
      const label = guest.tree[0].elements.find(el => el.text === greeting)
      assert.ok(label, 'Missing ' + greeting)
      assert.equal(label.align, 'center')
      assert.deepEqual(label.bounds, { x: 0, y: 0, width, height })
    }
    check(guest.options.display)
    for (const rotated of [true, false]) {
      guest.options.display = metrics(iphone, false, rotated)
      guest.begin()
      guest.refresh()
      check(guest.options.display)
    }
  } finally {
    guest.close()
  }
}

// Run Studio's SwiftUI and Android sessions with a recording canvas. Inspection
// alone can include text that the browser never actually drew on screen.
async function previewCanvas({ format, bytes, manifest }, id, greeting) {
  const swift = format === 'wasm'
  const app = swift ? manifest : (await unpackAPK(bytes)).app
  assert.equal(app.bundle, id)
  const device = swift ? iphone : pixel
  const code = buildSync({
    entryPoints: [join(root, swift ? 'web/swiftsource.ts' : 'web/dex.ts')],
    bundle: true, write: false, format: 'iife', globalName: 'host',
  }).outputFiles[0].text
  const noop = () => {}
  const drawn = []
  const context = new Proxy({
    globalAlpha: 1,
    measureText: text => ({ width: text.length * 9 }),
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    fillText(text, x, y, maxWidth = Infinity) {
      if (text !== greeting) return
      const width = Math.min(maxWidth, this.measureText(text).width)
      const left = this.textAlign === 'center' ? x - width / 2 : x
      drawn.push({ left, y, width })
    },
  }, { get: (obj, key) => obj[key] ?? noop })
  const realm = {
    TextEncoder, TextDecoder, Uint8Array, WebAssembly, ArrayBuffer, DataView, AbortController, crypto,
    queueMicrotask, performance, setTimeout, clearTimeout, window: { setTimeout, clearTimeout },
    indexedDB: new IDBFactory(), sessionStorage: { getItem: () => 'starter-preview' },
    document: { createElement: () => ({ getContext: () => context, setAttribute: noop, remove: noop }) },
    async fetch(path) {
      assert.equal(path, '/builds/' + manifest.id + '/app.wasm')
      return { ok: true, arrayBuffer: () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) }
    },
  }
  const host = runInNewContext(code + ';host', realm)
  const ready = Promise.withResolvers()
  const launch = {
    app, device, display: metrics(device), mount: { append: noop },
    ready: ready.resolve, source: noop, frame: noop, log: noop,
    error: message => ready.reject(new Error(message)), home: assert.fail, notice: assert.fail,
  }
  const session = swift ? host.swiftsource(launch) : host.dexActivity(launch, primaryDex(bytes))
  try {
    function check(display) {
      assert.ok(session.inspect().text.includes(greeting))
      const point = drawn.at(-1)
      assert.ok(point, 'No canvas drawing for ' + greeting)
      const { left, y, width } = point
      assert.ok(width > 0 && left >= display.left && left + width <= display.width - display.right &&
        y > display.top && y < display.height - display.bottom, JSON.stringify(point))
      drawn.length = 0
    }
    await ready.promise
    check(launch.display)
    for (const rotated of [true, false]) {
      const display = metrics(device, false, rotated)
      session.resize(device, display)
      check(display)
    }
  } finally {
    session.dispose()
  }
}

for (const [template, ios, android] of [
  ['blank', 'App.m', 'MainActivity.java'],
  ['modern', 'ContentView.swift', 'MainActivity.kt'],
]) {
  const starter = await getTemplate(template)
  const edited = structuredClone(starter)
  const greeting = 'Welcome'
  edited.ios[ios] = edited.ios[ios].replace('"Hello"', '"' + greeting + '"')
  edited.android[android] = edited.android[android].replace('"Hello"', '"' + greeting + '"')
  const zip = await exportProjects(edited)
  const restored = importArchive(zip)
  test(template + ' edits survive both native project export and Studio re-import', () => {
    const files = unzipSync(zip)
    const source = 'android/app/src/main/java/' + starter.app.id.replaceAll('.', '/') + '/'
    assert.equal(strFromU8(files['ios/Sources/' + ios]), edited.ios[ios])
    assert.equal(strFromU8(files[source + android]), edited.android[android])
    assert.deepEqual(restored, { app: edited.app, ios: edited.ios, android: edited.android, warnings: [] })
  })
  for (const [platform, source, format, supported] of [
    ['ios', ios, template === 'modern' ? 'wasm' : 'ipa', template === 'modern' ? tools.ios.swift : tools.ios.available],
    ['android', android, 'apk', template === 'modern' ? tools.android.kotlin : tools.android.available],
  ]) {
    test(source + ' renders at launch and after rotation, including after an edit',
      { skip: !tools.sandbox || !supported }, async () => {
        for (const [project, title] of [[starter, 'Hello'], [restored, greeting]]) {
          const build = await compile(project, platform)
          assert.equal(build.format, format)
          const preview = format === 'ipa' ? previewUIKit : previewCanvas
          await preview(build, project.app.id, title)
        }
      })
  }
}
