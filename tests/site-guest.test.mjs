import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { createContext, runInContext } from 'node:vm'
import { build } from 'esbuild'
import { unzipSync, zipSync } from 'fflate'
import { buildGuest } from '../scripts/release/site-guest.mjs'

const { version } = JSON.parse(await readFile('package.json', 'utf8'))
const examples = resolve('dist/v' + version + '/web-sim-examples.zip')
const base = 'https://example.invalid/web-sim/guest/'

async function temporary(t) {
  const dir = await mkdtemp(join(tmpdir(), 'web-sim-site-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test('a static player requires both release examples', async t => {
  const path = await temporary(t), zip = join(path, 'incomplete.zip')
  await writeFile(zip, zipSync({ 'Other.apk': new Uint8Array(8) }))
  await assert.rejects(buildGuest(join(path, 'guest'), zip), /Daylight\.ipa and FocusDial\.apk/)
})

// The same two engines run through the site build with a recording canvas,
// a Worker in a separate realm and a file-only transport at a subpath.
function element() {
  const ctx = new Proxy({
    measureText: text => ({ width: text.length * 9 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    images: 0, drawImage() { this.images++ },
  }, { get: (object, key) => object[key] ?? (() => {}) })
  return {
    children: [], style: {}, getContext: () => ctx,
    setAttribute() {}, addEventListener() {}, removeEventListener() {}, blur() {},
    append(...items) {
      for (const item of items) {
        if (typeof item === 'object') item.parent = this
        this.children.push(item)
      }
    },
    replaceChildren(...items) { this.children = []; this.append(...items) },
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(item => item !== this) },
  }
}

async function player(out) {
  const requests = []
  const environment = {
    crypto, URL, TextEncoder, TextDecoder, atob, btoa, performance, structuredClone, queueMicrotask,
    clearTimeout, setTimeout, clearInterval, setInterval: (...args) => setInterval(...args).unref(),
    async fetch(url, options) {
      const name = new URL(url, base).href.slice(base.length)
      assert.equal(new URL(url, base).href, base + name)
      assert.ok(['Daylight.ipa', 'FocusDial.apk', 'ios.wasm'].includes(name))
      assert.equal(options.mode, 'same-origin')
      assert.equal(options.redirect, 'error')
      assert.equal(options.credentials, 'omit')
      requests.push(name)
      return new Response(await readFile(join(out, name)))
    },
  }
  class Worker {
    constructor(url) {
      assert.equal(url.href, base + 'ios-worker.js')
      this.realm = createContext({
        ...environment, location: url, WorkerGlobalScope: class {},
        importScripts: file => {
          assert.equal(file, './unicorn_aarch64.js')
          runInContext(readFileSync(join(out, file), 'utf8'), this.realm)
        },
        postMessage: data => queueMicrotask(() => this.onmessage?.({ data: structuredClone(data) })),
      })
      this.realm.self = this.realm
      runInContext(readFileSync(join(out, 'ios-worker.js'), 'utf8'), this.realm)
    }
    postMessage(data, transfer) {
      const message = structuredClone(data, { transfer })
      queueMicrotask(() => this.realm?.onmessage({ data: message }))
    }
    terminate() { this.realm = this.onmessage = undefined }
  }
  // Node's built-in VM supports scripts without experimental ESM hooks.
  // Link the emitted chunks in memory and retain the deployed module URL.
  const result = await build({ entryPoints: [join(out, 'player.js')], bundle: true,
    define: { 'import.meta.url': JSON.stringify(base + 'player.js') },
    format: 'iife', globalName: 'player', write: false })
  const realm = createContext({
    ...environment, Worker, Image: class { complete = true; naturalWidth = 1 },
    document: { createElement: element },
    requestAnimationFrame: listener => setTimeout(() => listener(performance.now()), 5),
    cancelAnimationFrame: clearTimeout,
  })
  realm.window = realm
  runInContext(result.outputFiles[0].text, realm)
  return { start: realm.player.start, requests }
}

function tap(app, label) {
  const control = app.inspect().controls.find(item => label.test(item.label))
  assert.ok(control, String(label))
  const { x, y, width, height } = control
  const point = { x: x + width / 2, y: y + height / 2 }
  app.touch('down', point)
  app.touch('up', point)
}

test('the release site runs the original apps at a subpath, with isolated inputs and storage', {
  skip: !existsSync(examples) && 'Run npm run package -- --examples to create the release ZIP.',
  timeout: 30000,
}, async t => {
  const out = await temporary(t)
  await buildGuest(out, examples)
  const zip = unzipSync(await readFile(examples))
  for (const name of ['Daylight.ipa', 'FocusDial.apk']) {
    assert.deepEqual(new Uint8Array(await readFile(join(out, name))), zip[name])
  }
  const { start, requests } = await player(out)
  const mount = element()
  await assert.rejects(start('unknown', mount), /Unknown demo platform/)
  assert.deepEqual(requests, [])
  let frames = 0
  const android = await start('android', mount, { onFrame: () => frames++ })
  t.after(() => android.dispose())
  assert.ok(frames > 0)
  assert.deepEqual(requests, ['FocusDial.apk'])
  assert.deepEqual([android.width, android.height], [1280, 2856])
  // Move from three o'clock to six on the guest's custom Android view.
  assert.ok(android.inspect().text.includes('25:00'))
  android.touch('down', { x: 1135, y: 1480 })
  android.touch('move', { x: 640, y: 1980 })
  android.touch('up', { x: 640, y: 1980 })
  assert.ok(android.inspect().text.includes('30:00'))
  tap(android, /^Start$/)
  assert.ok(android.inspect().text.includes('Pause'))
  tap(android, /^Reset$/)
  assert.ok(android.inspect().text.includes('Start'))
  android.setDark(true)
  android.setRotated(true)
  assert.deepEqual([android.width, android.height], [2856, 1280])
  android.setRotated(false)
  assert.deepEqual([android.width, android.height], [1280, 2856])
  android.dispose()
  assert.equal(mount.children.length, 0)
  const next = await start('android', mount)
  t.after(() => next.dispose())
  assert.ok(next.inspect().text.includes('25:00'))
  next.dispose()

  frames = 0
  const ios = await start('ios', mount, { onFrame: () => frames++ })
  t.after(() => ios.dispose())
  assert.ok(frames > 0)
  assert.deepEqual([ios.width, ios.height], [1206, 2622])
  assert.ok(mount.children[0].getContext().images > 0)
  assert.ok(ios.inspect().text.includes('68°'))
  tap(ios, /Switch to Celsius/)
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(ios.inspect().text.includes('20°'))
  tap(ios, /next location/)
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(ios.inspect().text.includes('Clear night'))
  ios.setDark(true)
  ios.setRotated(true)
  assert.deepEqual([ios.width, ios.height], [2622, 1206])
  ios.setRotated(false)
  assert.deepEqual([ios.width, ios.height], [1206, 2622])
  ios.dispose()
  assert.equal(mount.children.length, 0)
  const fresh = await start('ios', mount, { dark: true, rotated: true })
  t.after(() => fresh.dispose())
  assert.deepEqual([fresh.width, fresh.height], [2622, 1206])
  assert.ok(fresh.inspect().text.includes('68°'))
  assert.ok(fresh.inspect().text.includes('Mostly sunny'))
  fresh.dispose()

  for (const [kind, archive] of [['android', 'FocusDial.apk'], ['ios', 'Daylight.ipa']]) {
    await writeFile(join(out, archive), new Uint8Array(16))
    const errors = []
    await assert.rejects(start(kind, mount, { onError: message => errors.push(message) }), /example changed/)
    assert.equal(errors.length, 1)
    assert.equal(mount.children.length, 0)
  }
})
