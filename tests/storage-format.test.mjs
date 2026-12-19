import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import makeStorage from '../runtime/wasm/storage.mjs'
import { openAppStorage, schedule } from '../web/storage.mjs'

// Build a synthetic version-1 row independently of today's encoder. An
// in-process round trip would miss accidental changes to identity or AAD.
test('existing v1 guest records and new writes use the same field keys and byte layout', async t => {
  const profile = crypto.randomUUID()
  const app = { bundle: 'local.fixture', revision: 'v1' }
  const utf8 = new TextEncoder()
  const identity = JSON.stringify([profile, app.bundle, app.revision])
  const scope = await crypto.subtle.digest('SHA-256', utf8.encode(identity))
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt','decrypt'])
  const additionalData = utf8.encode(identity + '/files')
  const algorithm = iv => ({ name: 'AES-GCM', iv, additionalData })
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open('web-sim-state', 1)
    req.onupgradeneeded = () => req.result.createObjectStore('guest')
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  t.after(() => db.close())
  const transaction = run => new Promise((resolve, reject) => {
    const tx = db.transaction('guest', 'readwrite')
    const req = run(tx.objectStore('guest'))
    tx.oncomplete = () => resolve(req.result)
    tx.onabort = () => reject(tx.error)
  })
  const packet = (data, start = 0, end = data.length) => {
    const header = utf8.encode(JSON.stringify(['array', [['array', ['/é', ['bytes', start, end], 400]]]]))
    const bytes = new Uint8Array(4 + header.length + data.length)
    new DataView(bytes.buffer).setUint32(0, header.length, true)
    bytes.set(header, 4)
    bytes.set(data, 4 + header.length)
    return bytes
  }
  async function seed(bytes) {
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const data = await crypto.subtle.encrypt(algorithm(iv), key, bytes)
    return transaction(db => db.put({ iv, data }, [scope, 'files']))
  }
  await transaction(store => store.put({ key, generation: crypto.randomUUID() }, [scope, '']))
  await seed(packet([2, 4, 9]))
  const guest = await openAppStorage(profile, app)
  assert.deepEqual(await guest.load(['files']), { files: [['/é', Uint8Array.of(2, 4, 9), 400]] })
  const source = Uint8Array.of(99, 3, 4, 8, 99)
  const writing = guest.save({ files: [['/é', source.subarray(1, 4), 400]] })
  source.fill(0)
  await writing
  const saved = await transaction(store => store.get([scope, 'files']))
  const bytes = await crypto.subtle.decrypt(algorithm(saved.iv), key, saved.data)
  assert.deepEqual(new Uint8Array(bytes), packet([3, 4, 8]))
  for (const invalid of [packet([5], -1, 1), packet([5], 1, 0), packet([5], 0, 2), Uint8Array.of(9, 0, 0, 0)]) {
    await seed(invalid)
    await assert.rejects(guest.load(['files']), /Invalid guest storage/)
  }
})

test('field grammar keeps all custom v1 keys and rejects invalid names before a partial write', async () => {
  const guest = await openAppStorage(crypto.randomUUID(), { bundle: 'test.fields', revision: '1' })
  const last = 'a' + 'A1_'.repeat(21)
  await guest.save({ [last]: 3, a: true })
  for (const invalid of [last + '0', '', 'X', '_k', 'v-2', 'no/', 'é', 'x'.repeat(100000)]) {
    await assert.rejects(guest.save({ a: false, [invalid]: null }), /Invalid guest storage field/)
  }
  assert.deepEqual(await guest.load([last, 'a']), { [last]: 3, a: true })
})

test('independent Oil FIFOs unblock after a rejection and preserve order under concurrent app writes', async () => {
  const scopeA = Symbol('first'), scopeB = Symbol('second')
  const gate = Promise.withResolvers(), log = []
  const first = schedule(scopeA, async () => { await gate.promise; log.push(-1) })
  const writes = Array.from({ length: 80 }, (_, i) => schedule(scopeA, async () => {
    log.push(i)
    if (i === 8) throw new Error('synthetic failure')
    return i
  }))
  const outcomes = Promise.allSettled(writes)
  await Promise.all(Array.from({ length: 40 }, () => schedule(scopeB, async () => assert.equal(log.length, 0))))
  const last = schedule(scopeA, async () => log.push(80))
  gate.resolve()
  await Promise.all([first, last])
  assert.deepEqual(log, Array.from({ length: 82 }, (_, i) => i - 1))
  assert.deepEqual((await outcomes).filter(x => x.status === 'rejected').map(x => x.reason.message), ['synthetic failure'])
})

test('the no-cell FIFO holds its full capacity and wraps without aliasing queued tickets', () => {
  const fifo = makeStorage()
  assert.equal(fifo.cells, undefined)
  const capacity = 2 ** 21 - 1
  let state = 0
  for (let i = 0; i < capacity; i++) state = fifo.enqueue(state)
  assert.equal(fifo.enqueue(state), 0)
  assert.equal(fifo.first_ticket(state), 1)
  assert.equal(fifo.queued_ticket(state), capacity)
  state = fifo.enqueue(fifo.complete(state))
  assert.equal(fifo.queued_ticket(state), capacity + 1)
  state = fifo.enqueue(fifo.complete(state))
  assert.equal(fifo.queued_ticket(state), 1)
  for (let i = 2; i < capacity; i++) state = fifo.complete(state)
  assert.equal(fifo.first_ticket(state), capacity + 1)
  assert.equal(fifo.queued_ticket(state), 1)
  state = fifo.complete(state)
  assert.equal(fifo.first_ticket(state), 1)
  assert.equal(fifo.queued_ticket(state), 0)
  assert.equal(fifo.complete(state), 0)
})

test('a cancelled operation releases its scope before later saves resume', async () => {
  const scope = Symbol('aborted'), gate = Promise.withResolvers()
  const controller = new AbortController()
  const first = schedule(scope, () => gate.promise)
  const cancelled = schedule(scope, async () => controller.signal.throwIfAborted())
  const next = schedule(scope, async () => 'persisted')
  controller.abort()
  gate.resolve()
  await first
  await assert.rejects(cancelled, { name: 'AbortError' })
  assert.equal(await next, 'persisted')
})
