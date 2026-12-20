import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import 'fake-indexeddb/auto'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { Views } from '../runtime/ios/views.mjs'
import { workerPolicy } from '../web/ios-state.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

test('a queued reply cannot resume a replacement worker guest', () => {
  const calls = []
  const policy = workerPolicy({
    network() { calls.push('network'); return true },
    wake() { calls.push('wake'); return true },
    advance() { calls.push('advance') },
    permission() { calls.push('permission') },
  })
  policy.shutdown()
  const first = policy.launch_id(), request = policy.request_id()
  const ticket = policy.ask(0)
  assert.ok(ticket)
  assert.equal(policy.ask(ticket), 0)
  policy.shutdown()
  assert.ok(policy.request_id() > request)
  assert.equal(policy.dispatch('', 1, first, true, 0), '')
  assert.equal(policy.dispatch('', 2, first, true, 0), '')
  const replacement = policy.ask(ticket)
  assert.ok(replacement && replacement !== ticket)
  assert.equal(policy.dispatch('permission', 0, ticket, true, ticket), 'frame')
  assert.equal(policy.dispatch('permission', 0, ticket, true, replacement), 'frame')
  assert.deepEqual(calls, [])
  assert.equal(policy.dispatch('', 1, policy.launch_id(), true, 0), 'frame')
  assert.equal(policy.dispatch('', 2, policy.launch_id(), true, 0), 'background')
  assert.deepEqual(calls, ['network', 'advance', 'wake', 'advance'])
  assert.equal(policy.delay_ms('sleep', -9), 0)
  assert.equal(policy.delay_ms('sleep', 1500), 1500)
  assert.equal(policy.delay_ms('sleep', 2500), 2500)
  assert.equal(policy.delay_ms('sleep', 3000), 3000)
  assert.equal(policy.delay_ms('sleep', 3001), -1)
  assert.equal(policy.delay_ms('dispatch', 2147483647), 2147483647)
  assert.equal(policy.delay_ms('dispatch', 2147483648), -1)
  assert.equal(policy.delay_ms('network', 1), -2)
})

test('a worker batches safe metadata, keeps private completions internal and skips unchanged timer frames',
  { timeout: 10000 }, async t => {
    const program = arm64Fixture(words => words(0x200, 0xd65f03c0))
    const app = { bundle: 'test.worker.offline', revision: '1' }
    const options = { app, bundle: app.bundle, profile: crypto.randomUUID() }
    const messages = [], decisions = [], edits = []
    const wake = Promise.withResolvers()
    let guest
    t.mock.method(Views.prototype, 'launch', function () {
      guest = this
      this.begin()
      const inputs = ['search', 'field', 'secure'].map((kind, i) => ({ kind, text: 'Label', action: i + 1, identifier: kind }))
      for (const field of inputs) this.actions.set(field.action, { input: true })
      this.tree.push({ type: 'Fixture', elements: inputs })
      this.windows = [{ id: 'first.window-1' }, { id: 'invalid/window' }]
      this.input = id => edits.push(id)
      this.advance = () => {}
      this.permissionResult = (name, granted) => decisions.push([name, granted])
      const { event, permission, openURL } = this.options
      permission('notifications')
      permission('notifications')
      openURL('https://fixture.invalid/public')
      openURL('https://user@fixture.invalid/private')
      openURL('local:message')
      for (let i = 0; i < 3; i++) event({ kind: 'view.body', type: 'Sample' })
      event({ kind: 'metadata', address: '0xAb9', result: '0xZ', method: 'GET', framework: 'SwiftUI',
        handler: 'x'.repeat(70000) + '?hidden', callback: 'private', label: 'hidden', length: 2 })
      this.activate = id => {
        if (id === 1) {
          for (let i = 0; i < 130; i++) event({ kind: 'count', index: i })
        } else if (id === 2) {
          this.waiters.push({ reason: 'dispatch', until: performance.now() })
        } else throw new Error('Unsupported UIKit fixture')
      }
      this.resume = waiter => {
        this.waiters.splice(this.waiters.indexOf(waiter), 1)
        event({ kind: 'timer', done: true })
        return true
      }
    })
    t.after(() => guest?.close())
    const globals = {
      MUnicorn, importScripts() {}, onmessage: undefined,
      postMessage(value) {
        messages.push(structuredClone(value))
        if (value.type === 'events') wake.resolve(value)
      },
      async fetch(path) {
        assert.equal(path, '/ios.wasm')
        return new Response(await readFile('public/ios.wasm'))
      },
    }
    for (const [key, value] of Object.entries(globals)) {
      const old = Object.getOwnPropertyDescriptor(globalThis, key)
      Object.defineProperty(globalThis, key, { value, writable: true, configurable: true })
      t.after(() => old ? Object.defineProperty(globalThis, key, old) : Reflect.deleteProperty(globalThis, key))
    }
    await import('../web/ios-worker.mjs')
    const send = (type, args) => globalThis.onmessage({ data: { type, ...args } })
    await send('start', { program, options })
    const initial = messages.find(m => m.type === 'frame')
    assert.equal(messages.filter(m => m.type === 'permission').length, 1)
    assert.deepEqual(messages.filter(m => m.type === 'external').map(m => m.url), ['https://fixture.invalid/public'])
    assert.deepEqual(initial.diagnostics.windows, ['first.window-1', 'main'])
    assert.equal(initial.events.filter(e => e.kind === 'view.body').length, 1)
    assert.deepEqual(initial.events.find(e => e.kind === 'metadata'),
      { kind: 'metadata', address: '0xAb9', method: 'GET', framework: 'SwiftUI', length: 2 })
    const seen = messages.length
    await send('wake')
    await send('network')
    assert.equal(messages.length, seen)
    await Promise.all([
      send('permission', { permission: 'notifications', granted: false }),
      send('permission', { permission: 'notifications', granted: true }),
    ])
    assert.deepEqual(decisions, [['notifications', false]])
    for (const kind of ['search','field','secure']) {
      await send('input', { id: 99, kind, identifier: kind, placeholder: 'Label', text: 'test' })
    }
    assert.deepEqual(edits, [1,2])
    await send('action', { id: 1 })
    assert.equal(messages.at(-1).events.length, 96)
    assert.equal(messages.at(-1).events.at(-1).index, 95)
    const before = messages.length
    await send('action', { id: 2 })
    assert.deepEqual((await wake.promise).events, [{ kind: 'timer', done: true }])
    assert.deepEqual(messages.slice(before).map(m => m.type), ['frame', 'events'])
    await send('action', { id: 3 })
    assert.deepEqual(messages.filter(m => m.type === 'error').map(m => [m.category, m.recoverable]), [['unsupported', true]])
    assert.equal(messages.at(-1).diagnostics.phase, 'running')
  })

test('suspension drains an armed save once and parks the view clock and replacement timers until resume',
  { timeout: 10000 }, async t => {
    const app = { bundle:'test.worker.delay', revision:'1' }
    const options = { app, bundle:app.bundle, profile:crypto.randomUUID() }
    const pending = new Map(), fired = [], errors = []
    let now = 1000, id = 0, guest
    t.mock.method(performance, 'now', () => now)
    t.mock.method(Views.prototype, 'launch', function () {
      guest = this
      this.begin()
      this.tree.push({ type:'Delayed', elements:[{kind:'text',text:'Local draft'}] })
      this.advance = () => {}
      this.waiters.push(
        { id:'clock', reason:'sleep', task:{viewTask:true}, until:now+1000 },
        { id:'save', reason:'sleep', until:now+350 },
        { id:'settle', reason:'sleep', until:now+2500 },
        { id:'notice', reason:'dispatch', kind:'timer', until:now+300 },
        { id:'later', reason:'dispatch', until:now+6000 },
        { id:'long', reason:'sleep', until:now+30000 },
      )
      this.resume = waiter => {
        assert.ok(this.waiters.includes(waiter))
        this.waiters.splice(this.waiters.indexOf(waiter),1)
        fired.push(waiter.id)
        if (waiter.id === 'save') {
          this.prefs.set('draft','persisted')
          this.waiters.push({ id:'next', reason:'sleep', until:now+1000 })
        }
        return true
      }
    })
    const globals = {
      MUnicorn, importScripts(){}, onmessage:undefined,
      async fetch(path) {
        assert.equal(path,'/ios.wasm')
        return new Response(await readFile('public/ios.wasm'))
      },
      postMessage(value) { if (value.type === 'error') errors.push(value.reason) },
      setTimeout(fn,ms) { pending.set(++id,{fn,due:now+ms}); return id },
      clearTimeout(token) { pending.delete(token) },
    }
    for (const [key,value] of Object.entries(globals)) {
      const prior = Object.getOwnPropertyDescriptor(globalThis,key)
      Object.defineProperty(globalThis,key,{value,configurable:true,writable:true})
      t.after(() => prior ? Object.defineProperty(globalThis,key,prior) : Reflect.deleteProperty(globalThis,key))
    }
    await import('../web/ios-worker.mjs?delays')
    const send = (type,args) => globalThis.onmessage({data:{type,...args}})
    const due = () => [...pending.values()].map(value => value.due).sort((a,b) => a-b)
    const tick = async time => {
      now = time
      for (const [key,item] of [...pending]) if (item.due <= time && pending.delete(key)) await item.fn()
      assert.deepEqual(errors,[])
    }
    try {
      const program = arm64Fixture(words => words(0x200,0xd65f03c0))
      await send('start',{program,options})
      assert.deepEqual(due(),[1300,1350,2000,3500,7000])
      const stale = [...pending.values()].find(value => value.due === 2000)
      await send('pause')
      assert.deepEqual(due(),[1350])
      await tick(1350)
      assert.deepEqual(fired,['save'])
      assert.deepEqual(due(),[])
      const {openAppStorage} = await import('../web/storage.mjs')
      const store = await openAppStorage(options.profile,app)
      assert.equal(new Map((await store.load(['preferences'])).preferences).get('draft'),'persisted')
      await tick(5000)
      await send('resume')
      await send('resume')
      assert.deepEqual(due(),[5000,5000,5000,5000,7000])
      await stale.fn()
      assert.deepEqual(fired,['save'],'a stale browser callback cannot claim a rearmed waiter')
      await tick(5000)
      assert.deepEqual(fired,['save','clock','settle','notice','next'])
      await send('pause')
      await tick(40000)
      assert.deepEqual(due(),[])
      await send('resume')
      await tick(40000)
      assert.deepEqual(fired,['save','clock','settle','notice','next','later'])
      assert.deepEqual(guest.waiters.map(w=>w.id),['long'])
      await send('stop')
      await send('start',{program,options:{...options,paused:true}})
      assert.deepEqual(due(),[])
      await send('resume')
      assert.deepEqual(due(),[40300,40350,41000,42500,46000])
    } finally {
      await send('stop')
    }
    assert.deepEqual(due(),[])
  })

test('an unchanged tree repaints when an overlay closes, Back changes or a capped batch hides a view body', () => {
  const policy = workerPolicy()
  const wake = (overlay = false, back = false) => policy.publish(true, true, true, 1, overlay, back)
  assert.equal(policy.publish(false, false, false, 1, false, false), 'frame')
  assert.equal(wake(), '')
  assert.equal(wake(true), 'frame')
  assert.equal(wake(), 'frame')
  assert.equal(wake(), '')
  assert.equal(wake(false, true), 'frame')
  assert.equal(wake(false, true), '')
  for (let i = 0; i < 96; i++) assert.equal(policy.record_event(0), true)
  assert.equal(policy.record_event(1), false)
  assert.equal(wake(false, true), 'frame')
  policy.clear_events()
  assert.equal(wake(false, true), '')
})
