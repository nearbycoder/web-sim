// Skiko's browser distribution opens its adjacent Wasm via XMLHttpRequest.
// Provide only that local read to the Node test runner. Never open a network URL.
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

globalThis.window = globalThis
globalThis.XMLHttpRequest = class {
  open(method, address) {
    this.url = new URL(address)
    if (method !== 'GET' || this.url.protocol !== 'file:' || !this.url.pathname.endsWith('/skiko.wasm')) {
      throw new Error('Unexpected resource in offline test')
    }
  }
  send() {
    const bytes = readFileSync(this.url)
    this.response = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
    this.status = 200
    this.onload()
  }
}

// Give the real activity bridge a fresh iframe-like window for each test.
const bridge = readFileSync(new URL('../wasmJsMain/resources/activity.js', import.meta.url), 'utf8')
globalThis.resetHost = catalog => {
  const values = new Map()
  const host = {
    read: key => values.get(key) ?? '',
    write: (key, value) => values.set(key, value),
    display: () => ({ scale: 2, top: 24, right: 0, bottom: 24, left: 0 }),
    register() {},
  }
  const window = globalThis.window = Object.assign(new EventTarget(), {
    setTimeout, clearTimeout, performance,
    async fetch(path) {
      if (!String(path).endsWith('composeResources/sim.resources/files/catalog.jsonl')) {
        throw new Error('Unexpected network request in offline test')
      }
      return new Response(readFileSync(catalog))
    },
  })
  const root = { style: {} }
  runInNewContext(bridge, {
    window, Event, HTMLCanvasElement: class {},
    document: { body: root, querySelector: () => root },
    parent: { webSimActivities: new WeakMap([[window, host]]) },
  })
}
