import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { pack, unpack } from '../runtime/http-protocol.mjs'

test('Compose reload sees the last synchronous write and restores only its own transport cookies', async t => {
  const session = new Map()
  const incoming = [], events = []
  const app = { id: 'sample', bundle: 'sample.composer', revision: 'f'.repeat(40), title: 'Test' }
  const url = 'https://sample.test/screen'
  const globals = {
    window: {},
    sessionStorage: { getItem: k => session.get(k), setItem: (k, v) => session.set(k, v) },
    document: {
      createElement: name => name === 'canvas' ? { getContext: () => ({}) }
        : { style: {}, contentWindow: {}, remove() {}, set src(_) { this.onStart() } },
    },
    fetch: async (path, options) => {
      const request = unpack(options.body)
      incoming.push([path, options.credentials, request.headers.cookie])
      const cookies = incoming.length === 1 ? ['guest=demo; Secure; HttpOnly; Path=/'] : []
      return new Response(pack({ status: 200, cookies, headers: {} }))
    },
  }
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true })
    t.after(() => {
      if (old) Object.defineProperty(globalThis, key, old)
      else delete globalThis[key]
    })
  }
  const { compose } = await import('../web/compose.ts')
  async function launch(build = app, dark = false) {
    const signals = []
    const { promise, resolve } = Promise.withResolvers()
    const activity = compose({
      app: build, dark, display: { width: 384, height: 812 },
      mount: { append(frame) {
        frame.contentWindow.webSim = { send: (...args) => signals.push(args), resize() {} }
        frame.onStart = () => resolve(window.webSimActivities.get(frame.contentWindow))
      } },
      log: (...args) => events.push(args), notice: message => events.push(message),
    })
    return { activity, host: await promise, signals }
  }

  const first = await launch(app, true)
  first.host.register()
  first.activity.event('configuration', JSON.stringify({dark:true}))
  first.activity.resize({}, {width:933,height:704,scale:2.625})
  first.activity.event('configuration', JSON.stringify({dark:false}))
  first.activity.event('configuration', JSON.stringify({dark:false}))
  assert.deepEqual(first.signals.filter(([name]) => name === 'dark'), [['dark','true'],['dark','false']])
  assert.equal(first.host.read('choice'), '')
  assert.equal((await first.host.request({ url })).status, 200)
  for (let i = 0; i < 12; i++) first.host.write('choice', 'selection-' + i)
  const titles = '🎬'.repeat(30000)
  first.host.write('titles', titles)
  first.host.write('titles', titles + '!')
  const saved = events.length
  first.host.write('titles', titles + '!')
  assert.equal(events.length, saved)
  first.activity.dispose()
  first.host.write('choice', 'stale')
  const second = await launch()
  assert.equal(second.host.read('choice'), 'selection-11')
  assert.equal(second.host.read('titles'), titles + '!')
  assert.equal((await second.host.request({ url })).status, 200)
  second.activity.dispose()
  const other = await launch({ ...app, revision: 'a'.repeat(40) })
  assert.equal(other.host.read('choice'), '')
  assert.equal((await other.host.request({ url })).status, 200)
  other.activity.dispose()
  assert.deepEqual(incoming, [
    ['/api/http', 'omit', undefined],
    ['/api/http', 'omit', 'guest=demo'],
    ['/api/http', 'omit', undefined],
  ])
  assert.doesNotMatch(JSON.stringify(events), /selection|choice|stale|guest=demo|could not be saved/)
  assert.deepEqual([...session.keys()], ['web-sim.profile'])
})
