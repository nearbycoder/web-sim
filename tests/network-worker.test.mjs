import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import 'fake-indexeddb/auto'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { byId, metrics } from '../runtime/devices.mjs'
import { pack, unpack } from '../runtime/http-protocol.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

// Use a synthetic app entry point to issue one real Objective-C data task.
// The worker queue, VM, Wasm modules, guest jar and IndexedDB run unmodified.
test('worker restores its own guest cookies on restart and discards them on reset', { timeout: 10000 }, async t => {
  const program = arm64Fixture(words => words(0x200, 0xd65f03c0))
  const app = { bundle: 'network.worker.fixture', revision: '1'.repeat(64) }
  const options = { app, bundle: app.bundle, profile: crypto.randomUUID(), display: metrics(byId.get('iphone-15')) }
  const requests = [], reports = [], fromFoundation = []
  let guest, completion, task
  t.mock.method(Views.prototype, 'launch', function () {
    guest = this
    this.begin()
    this.tree.push({ type: 'Fixture', elements: [{ kind: 'text', text: 'Offline' }] })
    const send = (ref, selector, ...args) =>
      Number(this.call(this.symbol('_objc_msgSend'), [ref, this.cstring(selector), ...args])[0])
    const config = this.object('NSURLSessionConfiguration', {})
    const session = send(this.symbol('_OBJC_CLASS_$_NSURLSession'), 'sessionWithConfiguration:', config)
    const url = this.object('NSURL', 'https://worker.invalid/fixture?detail=local-only')
    const jar = send(this.symbol('_OBJC_CLASS_$_NSHTTPCookieStorage'), 'sharedHTTPCookieStorage')
    const cookies = send(jar, 'cookiesForURL:', url)
    const fields = send(this.symbol('_OBJC_CLASS_$_NSHTTPCookie'), 'requestHeaderFieldsWithCookies:', cookies)
    fromFoundation.push(this.objects.get(fields).value.Cookie)
    const request = this.object('NSURLRequest', { url })
    task = send(session, 'dataTaskWithRequest:', request)
    send(task, 'resume')
  })
  t.after(() => guest?.close())
  const globals = {
    MUnicorn, importScripts() {}, onmessage: undefined,
    postMessage(message) {
      if (message.type === 'error') completion.reject(new Error('Worker reported ' + message.category))
      if (message.type !== 'frame') return
      reports.push(JSON.stringify([message.diagnostics, message.events]))
      if (!guest.activeDataTasks.size && !guest.waiters.length) completion.resolve()
    },
    async fetch(path, init) {
      if (path === '/ios.wasm') return new Response(await readFile('public/ios.wasm'))
      assert.equal(path, '/api/http')
      const { headers } = unpack(init.body)
      requests.push([init.credentials, init.redirect, headers.cookie])
      const cookies = requests.length === 1 ? ['step=offline-only; Path=/; Secure; HttpOnly'] : []
      return new Response(pack({ status: 200, headers: {}, cookies }, Uint8Array.of(1)))
    },
  }
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, writable: true, configurable: true })
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : Reflect.deleteProperty(globalThis, key))
  }
  await import('../web/ios-worker.mjs')
  for (const type of ['start', 'restart', 'clear']) {
    completion = Promise.withResolvers()
    await Promise.all([globalThis.onmessage({ data: { type, program, options } }), completion.promise])
    const finished = guest.objects.get(task).value
    assert.equal(finished.state, 3)
    assert.equal(guest.objects.get(finished.response).value.status, 200)
  }
  assert.deepEqual(requests, [
    ['omit', 'error', undefined], ['omit', 'error', 'step=offline-only'], ['omit', 'error', undefined],
  ])
  assert.deepEqual(fromFoundation, requests.map(request => request[2]))
  assert.ok(reports.some(line => line.includes('network.response')))
  for (const report of reports) assert.doesNotMatch(report, /offline-only|local-only|worker\.invalid|HttpOnly/)
})
