import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { openAppStorage } from '../web/storage.mjs'

const app = { bundle: 'local.test', revision: 'a'.repeat(64) }
const empty = { preferences: [], files: [], keychain: [] }
const fresh = () => openAppStorage(crypto.randomUUID(), app)

test('profile follows reload but separates new tabs, including copied opener storage', async t => {
  const fakeSession = (items = new Map()) => ({
    items,
    getItem: key => items.get(key) ?? null,
    setItem: (key, value) => items.set(key, value),
  })
  const first = fakeSession()
  const previous = Object.fromEntries(['sessionStorage', 'opener', 'performance'].map(
    name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]))
  t.after(() => {
    for (const [name, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else delete globalThis[name]
    }
  })
  async function tab(storage, type, opener) {
    const properties = { sessionStorage: storage, opener, performance: { getEntriesByType: () => [{ type }] } }
    for (const [name, value] of Object.entries(properties)) {
      Object.defineProperty(globalThis, name, { configurable: true, value })
    }
    const page = await import('../web/storage.mjs?' + crypto.randomUUID())
    const id = page.profileId()
    assert.equal(page.profileId(), id)
    return id
  }
  const id = await tab(first, 'navigate', null)
  assert.equal(await tab(first, 'reload', null), id)
  assert.notEqual(await tab(fakeSession(), 'navigate', null), id)
  const child = fakeSession(new Map(first.items))
  const childId = await tab(child, 'navigate', {})
  assert.notEqual(childId, id)
  assert.equal(await tab(child, 'reload', {}), childId)
  assert.deepEqual([...first.items.values()], [id])
})

test('relaunch restores guest bytes and typed preferences across device changes', async () => {
  const profile = crypto.randomUUID()
  const tablet = await openAppStorage(profile, { ...app, device: 'tablet' })
  assert.deepEqual(await tablet.load(), empty)
  const memory = new Uint8Array([99, 0, 255, 100, 11])
  const expected = {
    preferences: [
      ['dictionary', { nested: [2n ** 63n, 'ö😀', undefined, null, NaN, -0, Infinity] }],
      ['__proto__', Object.fromEntries([['__proto__', { value: false }]])],
      ['map', new Map([['date', new Date(0)]])],
    ],
    files: [['/folder', null], ['/file', new Uint8Array([1, 3]).buffer]],
    keychain: [['fake', new Uint8Array([0, 255, 100])]],
  }
  const save = tablet.save({ ...expected, keychain: [['fake', memory.subarray(1, 4)]] })
  memory.fill(0)
  await save
  const reloaded = await import('../web/storage.mjs?' + crypto.randomUUID())
  const phone = await reloaded.openAppStorage(profile, { ...app, device: 'phone' })
  const state = await phone.load()
  assert.deepEqual(state, expected)
  assert.equal(state.keychain[0][1].buffer.byteLength, 3)
  state.keychain[0][1].fill(0)
  assert.deepEqual(await tablet.load(), expected)
})

test('tab, bundle and build revision each isolate private guest records', async () => {
  const profile = crypto.randomUUID()
  const first = await openAppStorage(profile, app)
  await first.save({ preferences: [['test', 1]], cookies: { cookies: [{ key: 'demo', value: 'synthetic' }] } })
  for (const other of [
    await openAppStorage(crypto.randomUUID(), app),
    await openAppStorage(profile, { ...app, revision: 'b'.repeat(64) }),
    await openAppStorage(profile, { ...app, bundle: 'other.app' }),
  ]) {
    assert.deepEqual(await other.load(), empty)
    assert.deepEqual(await other.load(['cookies']), { cookies: [] })
  }
  for (const invalid of [{}, { bundle: app.bundle }, { ...app, revision: '' }]) {
    await assert.rejects(openAppStorage(profile, invalid), /build revision/)
  }
  await assert.rejects(openAppStorage('', app), /profile/)
})

test('concurrent opens agree on one key, and transport saves preserve app fields', async () => {
  const profile = crypto.randomUUID()
  const isolate = await import('../web/storage.mjs?' + crypto.randomUUID())
  const [runtime, transport] = await Promise.all([openAppStorage(profile, app), isolate.openAppStorage(profile, app)])
  const cookies = { cookies: [{ key: 'demo', value: 'sample', httpOnly: true }], version: 'test' }
  await Promise.all([
    runtime.save({ files: [['large', new Uint8Array(1 << 20)]], preferences: [['one', 1]] }),
    runtime.save({ files: [['final', null]], preferences: [['two', 2]] }),
    transport.save({ cookies }),
  ])
  assert.deepEqual(await runtime.load(['cookies']), { cookies })
  assert.deepEqual(await transport.load(), {
    files: [['final', null]], preferences: [['two', 2]], keychain: [],
  })
  await assert.rejects(runtime.save({ preferences: [['lost', 3]], files: [() => {}] }), /Unsupported/)
  await assert.rejects(runtime.save({ '': 'invalid' }), /Invalid guest/)
  assert.deepEqual(await runtime.load(['preferences']), { preferences: [['two', 2]] })
})

test('reset clears only one app and prevents older handles from restoring a login', async () => {
  const profile = crypto.randomUUID()
  const guest = await openAppStorage(profile, app)
  const stale = await openAppStorage(profile, app)
  const other = await fresh()
  const token = { keychain: [['demo', new Uint8Array([1])]], cookies: ['sample'] }
  await Promise.all([guest.save(token), other.save(token)])
  await guest.clear()
  await assert.rejects(stale.load(), /reset/)
  await assert.rejects(stale.save(token), /reset/)
  await assert.rejects(stale.clear(), /reset/)
  assert.deepEqual(await guest.load(), empty)
  assert.deepEqual(await guest.load(['cookies']), { cookies: [] })
  assert.deepEqual(await other.load(['keychain', 'cookies']), token)
  await guest.save({ preferences: [['later', true]] })
  const reopened = await openAppStorage(profile, app)
  assert.deepEqual(await reopened.load(), { ...empty, preferences: [['later', true]] })
})

test('stored data is encrypted with fresh IVs and a non-extractable key, bound to each field', async t => {
  const store = await fresh()
  const marker = 'example-guest-only-value'
  const patch = { preferences: [[marker, marker]], keychain: [[marker, new TextEncoder().encode(marker)]] }
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('web-sim-state')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  t.after(() => db.close())
  function inspect(action) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction('guest', 'readwrite')
      const request = action(tx.objectStore('guest'))
      tx.oncomplete = () => resolve(request.result)
      tx.onabort = () => reject(tx.error)
    })
  }
  // Find our new row by its unique field without depending on the scope hash.
  const probe = 'probe' + crypto.randomUUID().replaceAll('-', '')
  await store.save({ ...patch, [probe]: true })
  const [scope] = (await inspect(s => s.getAllKeys())).find(([, name]) => name === probe)
  const { key } = await inspect(s => s.get([scope, '']))
  assert.equal(key.extractable, false)
  await assert.rejects(crypto.subtle.exportKey('raw', key))
  const first = await inspect(s => s.get([scope, 'preferences']))
  assert.deepEqual(Object.keys(first).sort(), ['data', 'iv'])
  assert.equal(Buffer.from(first.data).includes(marker), false)
  await store.save(patch)
  const second = await inspect(s => s.get([scope, 'preferences']))
  assert.notDeepEqual(second.iv, first.iv)
  assert.notDeepEqual(second.data, first.data)
  await inspect(s => s.put(second, [scope, 'keychain']))
  await assert.rejects(store.load(), { name: 'OperationError' })
  assert.deepEqual(await store.load(['preferences']), { preferences: patch.preferences })
  await store.clear()
  assert.deepEqual(await store.load([probe]), { [probe]: [] })
})

test('guest records retain depth-first binary order for compound map keys and shared subtrees',async()=>{
  const store=await fresh()
  const shared={values:[-0,null,undefined,10n**32n],key:Uint8Array.of(7,8)}
  const keyed=new Map([[shared,Uint8Array.of(11,12)],[undefined,shared],[null,false]])
  const record={nested:[keyed,shared],other:shared,holes:[,undefined,,null]}
  await store.save({preferences:record})
  const {preferences}=await store.load(['preferences'])
  assert.deepEqual(preferences,{...record,holes:[null,undefined,null,null]})
  assert.notEqual(preferences.nested[1],preferences.other)
  assert.deepEqual([...preferences.nested[0].keys()][0].key,Uint8Array.of(7,8))
  assert.deepEqual([...preferences.nested[0].values()][0],Uint8Array.of(11,12))
})

test('guest record traversal handles deep nesting and rejects cycles before scheduling any writes',async()=>{
  const store=await fresh()
  let nested='bottom'
  for(let i=0;i<1800;i++) nested=[nested]
  await store.save({preferences:nested})
  const loop=new Map()
  loop.set('back',loop)
  await assert.rejects(store.save({preferences:'overwritten',files:[loop]}),/Cyclic/)
  let {preferences}=await store.load(['preferences'])
  for(let i=0;i<1800;i++) preferences=preferences[0]
  assert.equal(preferences,'bottom')
  await store.save({preferences:true})
  assert.equal((await store.load(['preferences'])).preferences,true)
})

test('guest record codec preserves temporal reads and rejects malformed offsets and entries',async()=>{
  // Expose only the private codec in this test bundle so that malformed
  // version-1 packets can be supplied directly, without changing the API.
  const {buildSync}=await import('esbuild')
  const {readFileSync}=await import('node:fs')
  const {resolve}=await import('node:path')
  const source=readFileSync('web/storage.mjs','utf8')+'\nexport {encode,decode}'
  const {outputFiles:[out]}=buildSync({stdin:{contents:source,resolveDir:resolve('web')},
    bundle:true,format:'esm',platform:'node',write:false})
  const {encode,decode}=await import('data:text/javascript;base64,'+Buffer.from(out.contents).toString('base64'))
  const round=value=>decode(encode(value).buffer)
  let reads=0
  const list=[{get stamp(){
    reads++
    list[1]='after'
    return round(new Date(123))
  }},'before']
  assert.deepEqual(round(list),[{stamp:new Date(123)},'after'])
  assert.equal(reads,1)
  const entries=new Map([[{get key(){entries.set('later',2);return 3}},true],['later',1]])
  assert.deepEqual([...round(entries)],[[{key:3},true],['later',2]])

  function packet(value) {
    const header=new TextEncoder().encode(JSON.stringify(value))
    const bytes=new Uint8Array(4+header.length+2)
    new DataView(bytes.buffer).setUint32(0,header.length,true)
    bytes.set(header,4)
    return bytes.buffer
  }
  for(const slice of [['bytes',-1,1],['buffer',0,-1],['bytes',2,1],['bytes',0,3],['buffer',0,0.5]])
    assert.throws(()=>decode(packet(['array',[slice]])),/Invalid guest storage slice/)
  for(const invalid of [['map',[[1]]],['object',[[1,2,3]]],['map',[['ok',true],null]]])
    assert.throws(()=>decode(packet(invalid)),/Invalid guest storage entry/)
  assert.throws(()=>decode(packet(['array',{}])),/Unknown guest storage format/)
  assert.throws(()=>decode(new Uint8Array(3).buffer),/Invalid guest storage header/)
  assert.throws(()=>decode(new Uint8Array(4).buffer),/Invalid guest storage header/)
  assert.equal(round(undefined),undefined)
  assert.equal(round(null),null)
  assert.ok(Object.is(round(-0),-0))
  assert.ok(Number.isNaN(round(NaN)))
  const nullProto=Object.assign(Object.create(null),{alpha:1})
  assert.deepEqual(round(nullProto),{alpha:1})
  const cyclic={}; cyclic.self=cyclic
  assert.throws(()=>encode(cyclic),/Cyclic/)
  assert.deepEqual(round([,undefined,null]),[null,undefined,null])

  const store=await fresh()
  await assert.rejects(store.load(['BadField']),/Invalid guest storage field/)
  await assert.rejects(store.load([123]),/Invalid guest storage field/)
  assert.deepEqual(await store.load(new Set(['preferences'])),{preferences:[]})
})
