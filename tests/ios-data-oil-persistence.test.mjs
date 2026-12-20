import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import 'fake-indexeddb/auto'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { GuestCookies } from '../runtime/guest-cookies.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import {
  createModelConfiguration, createModelContainer, createSwiftDataModel, snapshotSwiftData,
} from '../runtime/ios/swiftdata.mjs'
import { loadUnicorn } from '../runtime/ios/unicorn.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { IOSState, savedFields, workerPolicy } from '../web/ios-state.mjs'
import { openAppStorage } from '../web/storage.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc = await loadUnicorn(MUnicorn)
const oil = await loadOil(await readFile('public/ios.wasm'))
const program = arm64Fixture(words => words(0x200, 0xd65f03c0))
const app = { bundle: 'local.models', revision: '1' }
const notes = { entityName: 'Note' }
function context(g, name = 'Notes', options) {
  const configuration = createModelConfiguration(g, { name, ...options })
  const container = g.objects.get(createModelContainer(g, { configuration })).value
  return g.objects.get(container.mainContextRef).value
}
function add(ctx, title, fields) {
  return ctx.insert({ entity: 'Note', fields: { title, ...fields } })
}
function fixture(save, policy = workerPolicy()) {
  const g = {
    objects: new Map(), cookies: new GuestCookies(), fileDates: new Map(),
    object(name, value) {
      const ref = 0x10000 + this.objects.size
      this.objects.set(ref, { name, value })
      return ref
    },
  }
  const events = [], writes = []
  const state = new IOSState(g, { save(patch) {
    writes.push(patch)
    return save?.(patch)
  } }, event => events.push(event), policy)
  return { g, state, events, writes, ctx: context(g) }
}

test('frames snapshot changed durable stores once and skip pending, read-only and in-memory changes', async t => {
  const { g, state, writes, ctx } = fixture()
  const scans = t.mock.method(g._swiftDataStore.containers, 'keys')
  const temp = context(g, 'Notes', { isStoredInMemoryOnly: true })
  const blocked = context(g, 'ReadOnly', { allowsSave: false })
  add(temp, 'transient')
  assert.equal(temp.save(), true)
  add(blocked, 'refused')
  assert.equal(blocked.save(), false)
  add(ctx, 'pending')
  await state.flush()
  ctx.rollback()
  assert.equal(ctx.save(), true)
  for (let i = 0; i < 100; i++) await state.flush()
  assert.equal(writes.length, 0)
  assert.equal(scans.mock.callCount(), 0)

  const row = add(ctx, 'first')
  ctx.save()
  row.set('title', 'second')
  ctx.save()
  row.set('title', 'uncommitted')
  g.prefs.set('theme', 'dark')
  await state.flush()
  assert.equal(scans.mock.callCount(), 1)
  assert.deepEqual(Object.keys(writes[0]), ['preferences', 'swiftData'])
  const { containers } = writes[0].swiftData
  assert.deepEqual(containers.Notes.entities.Note, [{ id: 1, entity: 'Note', fields: { title: 'second' } }])
  assert.deepEqual(containers.ReadOnly.entities, {})
  assert.deepEqual(temp.fetch(notes).map(m => m.get('title')), ['transient'])
  add(temp, 'still temporary')
  temp.save()
  g.files.set('file', Uint8Array.of(4))
  await state.flush()
  assert.deepEqual(Object.keys(writes[1]), ['files'])
  for (let i = 0; i < 100; i++) await state.flush()
  assert.equal(writes.length, 2)
  assert.equal(scans.mock.callCount(), 1)
})

test('transient storage failures reuse one detached snapshot and report recovery once', async t => {
  let failures = 2
  const { g, state, events, writes, ctx } = fixture(() => {
    if (failures-- > 0) throw new DOMException('Full', 'QuotaExceededError')
  })
  const scans = t.mock.method(g._swiftDataStore.containers, 'keys')
  const row = add(ctx, 'stored')
  ctx.save()
  await state.flush()
  row.set('title', 'uncommitted')
  g.keychain.set('key', Uint8Array.of(8))
  await state.flush()
  await state.flush()
  await state.flush()
  assert.equal(scans.mock.callCount(), 1)
  assert.equal(writes.length, 3)
  assert.equal(writes[0].swiftData, writes[1].swiftData)
  assert.equal(writes[0].swiftData, writes[2].swiftData)
  assert.equal(writes[2].swiftData.containers.Notes.entities.Note[0].fields.title, 'stored')
  assert.deepEqual(events, [{ kind: 'storage.pending', full: true }, { kind: 'storage.saved' }])
})

test('a later save survives both an in-flight commit and a failed retry', async t => {
  const pending = Promise.withResolvers()
  let attempt = 0
  const { g, state, events, writes, ctx } = fixture(() => {
    if (++attempt === 1) return pending.promise
    if (attempt === 2) throw new DOMException('Interrupted', 'AbortError')
  })
  const scans = t.mock.method(g._swiftDataStore.containers, 'keys')
  const row = add(ctx, 'one')
  ctx.save()
  const writing = state.flush()
  row.set('title', 'two')
  ctx.save()
  pending.resolve()
  await writing
  await state.flush()
  row.set('title', 'three')
  ctx.save()
  await state.flush()
  await state.flush()
  assert.equal(scans.mock.callCount(), 3)
  assert.deepEqual(writes.map(p => p.swiftData.containers.Notes.entities.Note[0].fields.title),
    ['one', 'two', 'three'])
  assert.deepEqual(events, [{ kind: 'storage.pending', full: false }, { kind: 'storage.saved' }])
})

test('retired contexts and late write completions cannot affect the next worker guest', async () => {
  const policy = workerPolicy()
  const pending = Promise.withResolvers()
  const old = fixture(() => pending.promise, policy)
  add(old.ctx, 'old')
  old.ctx.save()
  const writing = old.state.flush()
  policy.shutdown()
  const next = fixture(undefined, policy)
  add(old.ctx, 'retired')
  old.ctx.save()
  await old.state.flush()
  await next.state.flush()
  assert.equal(old.writes.length, 1)
  assert.equal(next.writes.length, 0)
  add(next.ctx, 'new')
  next.ctx.save()
  pending.resolve()
  await writing
  await next.state.flush()
  assert.deepEqual(next.writes[0].swiftData.containers.Notes.entities.Note,
    [{ id: 1, entity: 'Note', fields: { title: 'new' } }])
})

async function launch(t, profile, build = app) {
  const disk = await openAppStorage(profile, build)
  const storage = await disk.load(savedFields)
  const g = new Views(uc, program, { oil, storage, request: () => assert.fail('Unexpected network request') })
  t.after(() => g.close())
  const state = new IOSState(g, disk, e => assert.fail(e.kind))
  const string = text => g.object('NSString', text)
  function send(obj, selector, ...args) {
    const receiver = typeof obj === 'string' ? g.symbol('_OBJC_CLASS_$_' + obj) : obj
    return Number(g.call(g.symbol('_objc_msgSend'), [receiver, g.cstring(selector), ...args])[0])
  }
  return { g, disk, state, send, string }
}

test('encrypted worker storage restores version 1 records, isolates builds and rejects pre-reset writers', async t => {
  const profile = crypto.randomUUID()
  const legacy = await openAppStorage(profile, app)
  await legacy.save({ preferences: [['theme', 'light']], files: [['local', Uint8Array.of(2), 5]] })
  const a = await launch(t, profile)
  assert.equal(a.g.prefs.get('theme'), 'light')
  assert.deepEqual(a.g.files.get('local'), Uint8Array.of(2))
  const ctx = context(a.g), temp = context(a.g, 'Notes', { isStoredInMemoryOnly: true })
  const first = add(ctx, 'stored', { date: new Date(2345), blob: Uint8Array.of(1, 255, 0).subarray(1) })
  add(ctx, 'related', { first })
  add(temp, 'transient')
  temp.save()
  await a.state.flush()
  assert.deepEqual((await legacy.load(['swiftData'])).swiftData, [])
  ctx.save()
  await a.state.flush()
  const wire = snapshotSwiftData(a.g)
  assert.deepEqual((await legacy.load(['swiftData'])).swiftData, wire)
  const b = await launch(t, profile)
  assert.deepEqual(snapshotSwiftData(b.g), wire)
  const reopened = context(b.g)
  const [record, related] = reopened.fetch(notes)
  assert.equal(record.get('title'), 'stored')
  assert.deepEqual(record.get('date'), new Date(2345))
  assert.deepEqual(record.get('blob'), Uint8Array.of(255, 0))
  assert.equal(related.get('first').id, record.id)
  assert.equal(context(b.g, 'Notes', { isStoredInMemoryOnly: true }).fetchCount(notes), 0)
  const next = add(reopened, 'new')
  reopened.delete(record)
  reopened.save()
  assert.equal(next.id, 3)
  await b.state.flush()
  assert.deepEqual((await legacy.load(['swiftData'])).swiftData.containers.Notes.entities.Note.map(r => r.id), [2, 3])
  assert.deepEqual((await legacy.load(['preferences'])).preferences, [['theme', 'light']])
  for (const [id, build] of [[crypto.randomUUID(), app], [profile, { ...app, revision: '2' }],
    [profile, { ...app, bundle: 'local.other' }]]) {
    const other = await openAppStorage(id, build)
    assert.deepEqual((await other.load(['swiftData'])).swiftData, [])
  }
  await legacy.clear()
  first.set('title', 'stale')
  ctx.save()
  await assert.rejects(a.state.flush(), /storage was reset/i)
  assert.deepEqual((await legacy.load(['swiftData'])).swiftData, [])
})

test('worker launch sees restored models before app code and clear removes the encrypted field', async t => {
  const options = { app, bundle: app.bundle, profile: crypto.randomUUID() }
  const launches = [], errors = [], scans = []
  t.mock.method(Views.prototype, 'launch', function () {
    this.begin()
    this.tree.push({ type: 'Fixture', elements: [{ kind: 'button', text: 'Save', action: 1 }] })
    this.advance = () => {}
    const ctx = context(this)
    const memory = context(this, 'Notes', { isStoredInMemoryOnly: true })
    scans.push(t.mock.method(this._swiftDataStore.containers, 'keys'))
    launches.push([ctx.fetch(notes).map(row => row.get('title')), memory.fetchCount(notes)])
    this.activate = id => {
      if (id !== 1) return
      for (const [target, title] of [[memory, 'discard'], [ctx, 'reopen']]) {
        const model = createSwiftDataModel(this, 'Note', { title })
        this.call(this.symbol('_$s9SwiftData12ModelContextC6insertyyxAA15PersistentModelRzlF'),
          { 0: model, 20: target.ref })
        this.call(this.symbol('_$s9SwiftData12ModelContextC4saveyyKF'), { 20: target.ref, 21: 0 })
      }
    }
  })
  const globals = {
    MUnicorn, importScripts() {}, onmessage: undefined,
    postMessage(message) { if (message.type === 'error') errors.push(message) },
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
  try {
    await send('start', { program, options })
    await send('action', { id: 1 })
    for (let i = 0; i < 8; i++) await send('action', { id: 2 })
    const reader = await openAppStorage(options.profile, app)
    assert.deepEqual(errors, [])
    const { swiftData } = await reader.load(['swiftData'])
    assert.deepEqual(swiftData.containers.Notes.entities.Note,
      [{ id: 1, entity: 'Note', fields: { title: 'reopen' } }])
    await send('restart', { epoch: 2 })
    await send('clear', { epoch: 3 })
    assert.deepEqual(errors, [])
    assert.deepEqual(launches, [[[], 0], [['reopen'], 0], [[], 0]])
    assert.deepEqual(scans.map(s => s.mock.callCount()), [1, 0, 0])
    const cleared = await openAppStorage(options.profile, app)
    assert.deepEqual((await cleared.load(['swiftData'])).swiftData, [])
  } finally {
    await send('stop')
  }
})

test('Core Data persists managed rows but isolates in-memory descriptions, even under the same name', async t => {
  const profile = crypto.randomUUID()
  const { g, disk, state, send, string } = await launch(t, profile)
  const container = name => send('NSPersistentContainer', 'persistentContainerWithName:', string(name))
  const description = c => g.objects.get(send(c, 'persistentStoreDescriptions')).value[0]
  const load = c => send(c, 'loadPersistentStoresWithCompletionHandler:', 0)
  const request = send('NSFetchRequest', 'fetchRequestWithEntityName:', string('Note'))
  const count = ctx => send(ctx, 'countForFetchRequest:error:', request, 0)
  const insert = (ctx, title) => {
    const row = send('NSEntityDescription', 'insertNewObjectForEntityForName:inManagedObjectContext:',
      string('Note'), ctx)
    send(row, 'setValue:forKey:', string(title), string('title'))
    return row
  }
  const named = container('Notes')
  load(named)
  const ctx = send(named, 'viewContext')
  insert(ctx, 'committed')
  assert.equal(send(ctx, 'save:', 0), 1)
  await state.flush()
  const scans = t.mock.method(g._swiftDataStore.containers, 'keys')
  const readOnly = container('Notes')
  send(description(readOnly), 'setReadOnly:', 1)
  load(readOnly)
  const reader = send(readOnly, 'viewContext')
  assert.equal(count(reader), 1)
  insert(reader, 'refused')
  assert.equal(send(reader, 'save:', 0), 0)
  assert.equal(send(reader, 'hasChanges'), 1)
  const temp = container('Notes')
  const early = send(temp, 'newBackgroundContext')
  send(description(temp), 'setType:', string('InMemory'))
  load(temp)
  assert.equal(count(early), 0)
  insert(early, 'temporary')
  assert.equal(send(early, 'save:', 0), 1)
  assert.equal(count(send(temp, 'viewContext')), 1)
  assert.equal(count(ctx), 1)
  const scratch = container('Scratch')
  const scratchCtx = send(scratch, 'viewContext')
  send(description(scratch), 'setURL:', g.object('NSURL', 'file:///dev/null'))
  load(scratch)
  assert.equal(send(scratch, 'viewContext'), scratchCtx)
  insert(scratchCtx, 'discard')
  assert.equal(send(scratchCtx, 'save:', 0), 1)
  const attached = send(send('NSManagedObjectContext', 'alloc'), 'initWithConcurrencyType:', 1)
  send(attached, 'setPersistentStoreCoordinator:', send(scratch, 'persistentStoreCoordinator'))
  assert.equal(count(attached), 1)
  insert(attached, 'background')
  assert.equal(send(attached, 'save:', 0), 1)
  assert.equal(count(scratchCtx), 2)
  await state.flush()
  assert.equal(scans.mock.callCount(), 0)
  insert(ctx, 'second')
  assert.equal(send(ctx, 'save:', 0), 1)
  await state.flush()
  assert.equal(scans.mock.callCount(), 1)
  const { swiftData } = await disk.load(['swiftData'])
  assert.deepEqual(Object.keys(swiftData.containers), ['Notes'])
  const reopened = await launch(t, profile)
  const persisted = context(reopened.g).fetch(notes)
  assert.deepEqual(persisted.map(m => m.get('title')), ['committed', 'second'])
})
