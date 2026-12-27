import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { deviceRoutes } from '../host/device.mjs'

// In-memory transports only. Exercise the real route handlers without
// opening listeners, invoking ADB or needing a device.
class Socket extends EventEmitter {
  readyState = 1
  events = []
  send(json) { this.events.push(JSON.parse(json)) }
  close() {
    if (this.readyState !== 1) return
    this.readyState = 3
    this.emit('close')
  }
  terminate() { this.close() }
  message(action, grant) {
    return this.listeners('message')[0](JSON.stringify({ action, grant, breakpoints: [] }), false)
  }
}

function setup(t, { deploy, attach } = {}) {
  const operations = []
  const debug = {
    clients: new Set(),
    handleUpgrade(req, socket, head, connect) {
      this.clients.add(socket)
      socket.once('close', () => this.clients.delete(socket))
      connect(socket)
    },
    close() {},
  }
  const store = { get: id => ({
    platform: 'android', format: 'apk', bytes: id,
    app: { id: id === 'other' ? 'dev.test.other' : 'dev.test.app' },
  }) }
  const routes = deviceRoutes(store, {
    debug,
    async deploy(options) {
      operations.push('deploy ' + options.bytes)
      await deploy?.(options)
      return { detail: 'Installed' }
    },
    async attach(options) {
      operations.push('attach ' + options.device)
      if (attach) return attach(options)
      options.onEvent({ type: 'ready' })
      return { command: async action => operations.push(action) }
    },
  })
  t.after(() => routes.close())
  const install = async (id = 'first', device = 'one', signal) =>
    (await routes.execute('/studio/install', { id, device, confirm: true }, signal)).grant
  function socket() {
    const client = new Socket()
    routes.upgrade({}, client)
    return client
  }
  async function connect(grant) {
    const client = socket()
    await client.message('attach', grant)
    return client
  }
  async function denied(grant, reason = /install/i) {
    const client = await connect(grant)
    assert.equal(client.events[0]?.type, 'error')
    assert.match(client.events[0].message, reason)
  }
  return { install, connect, socket, denied, operations, routes }
}

test('replacement revokes only the same Android package on the same device', async t => {
  const { install, connect, denied, operations } = setup(t)
  const old = await install()
  const elsewhere = await connect(await install('first', 'two'))
  const other = await connect(await install('other'))
  const active = await connect(old)
  await denied(old, /already/)
  const replacement = await install('second')
  assert.notEqual(old, replacement)
  assert.deepEqual(operations.slice(-2), ['stop', 'deploy second'])
  assert.equal(active.readyState, 3)
  assert.equal(active.events.at(-1).type, 'end')
  assert.equal(elsewhere.readyState, 1)
  assert.equal(other.readyState, 1)
  await denied(old)
  const next = await connect(replacement)
  await next.message('pause')
  await next.message('stop')
  assert.deepEqual(operations.slice(-2), ['pause', 'stop'])
  assert.equal(next.events.at(-1).type, 'end')
  assert.equal((await connect(replacement)).events[0].type, 'ready')
})

test('an in-flight attach must finish cleanup before a replacement starts', async t => {
  const started = Promise.withResolvers(), attached = Promise.withResolvers()
  const stopping = Promise.withResolvers(), stopped = Promise.withResolvers()
  const { install, socket, denied, operations } = setup(t, {
    attach({ signal }) { started.resolve(signal); return attached.promise },
  })
  const old = await install()
  const client = socket()
  const attempt = client.message('attach', old)
  const signal = await started.promise
  const replacing = install('second')
  assert.equal(signal.aborted, true)
  await denied(old)
  await assert.rejects(install('third'), { status: 409 })
  attached.resolve({ command(action) { stopping.resolve(action); return stopped.promise } })
  assert.equal(await stopping.promise, 'stop')
  assert.deepEqual(operations, ['deploy first', 'attach one'])
  stopped.resolve()
  await Promise.all([attempt, replacing])
  assert.equal(client.readyState, 3)
  assert.equal(operations.at(-1), 'deploy second')
})

test('a closed socket still drains its debugger, and failed replacement never restores grants', async t => {
  const stopped = Promise.withResolvers()
  let stops = 0
  const { install, connect, denied, operations } = setup(t, {
    attach() { return { command() { stops++; return stopped.promise } } },
    deploy({ bytes }) { if (bytes === 'failed') throw new Error('installed but failed to open') },
  })
  const old = await install()
  const client = await connect(old)
  client.close()
  const replacing = install('failed')
  await denied(old)
  assert.deepEqual(operations, ['deploy first', 'attach one'])
  stopped.resolve()
  await assert.rejects(replacing, /failed to open/)
  assert.equal(stops, 1)
  await denied(old)
  assert.ok(await install('retry'))
})

test('grant expiry ends an active debugger even when it attached late', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 })
  const { install, connect, denied, operations } = setup(t)
  const grant = await install()
  t.mock.timers.tick(30 * 60 * 1000 - 1)
  const client = await connect(grant)
  assert.equal(client.events[0].type, 'ready')
  t.mock.timers.tick(1)
  await denied(grant)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(client.readyState, 3)
  assert.equal(operations.at(-1), 'stop')
})

test('cancellation during deployment cannot issue a grant or restore a stale one', async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  const { install, connect, denied } = setup(t, {
    deploy({ bytes }) {
      if (bytes === 'busy') { entered.resolve(); return release.promise }
    },
  })
  const old = await install(), other = await install('other')
  await assert.rejects(install('cancelled', 'one', AbortSignal.abort()), { name: 'AbortError' })
  const client = await connect(old)
  assert.equal(client.events[0].type, 'ready')
  const controller = new AbortController()
  const replacing = install('busy', 'one', controller.signal)
  await entered.promise
  assert.equal(client.readyState, 3)
  await denied(old)
  await denied(other, /wait for device/i)
  controller.abort()
  release.resolve()
  await assert.rejects(replacing, { name: 'AbortError' })
  await denied(old)
  assert.equal((await connect(other)).events[0].type, 'ready')
})

test('server shutdown aborts debugger setup and prevents late deployment results', async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  const started = Promise.withResolvers()
  const { install, socket, routes } = setup(t, {
    deploy({ device }) {
      if (device === 'two') { entered.resolve(); return release.promise }
    },
    attach({ signal }) {
      started.resolve(signal)
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
    },
  })
  const grant = await install()
  const client = socket()
  const attempt = client.message('attach', grant)
  const signal = await started.promise
  const pending = install('second', 'two')
  await entered.promise
  routes.close()
  assert.equal(signal.aborted, true)
  assert.equal(client.readyState, 3)
  release.resolve()
  await attempt
  await assert.rejects(pending, { status: 503 })
})
