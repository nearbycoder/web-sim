import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { openDexPreferences } from '../web/dex-preferences.mjs'
import { openAppStorage, schedule } from '../web/storage.mjs'
import { records, value } from '../runtime/records.mjs'

const app={bundle:'test.opaque',revision:'a'.repeat(64)}
const fields=['dexPreferences','dexKeystore']

test('an APK keystore is copied before the VM wipes scratch and stays in its own build and profile',async()=>{
  const profile=crypto.randomUUID(),prefs=await openDexPreferences(app,undefined,profile)
  assert.equal(prefs.keystore.snapshot,undefined)
  const scratch=Uint8Array.of(9,1,2,3,9)
  prefs.keystore.save(scratch.subarray(1,4))
  scratch.fill(0)
  const first=prefs.keystore.snapshot
  assert.deepEqual(first,Uint8Array.of(1,2,3))
  prefs.keystore.save(Uint8Array.of(1,4,5))
  assert.ok(first.every(byte=>byte===0))
  prefs.save(Uint8Array.of(1,6,7))
  assert.equal(await prefs.flush(),true)
  const reopened=await openDexPreferences(app,undefined,profile)
  assert.deepEqual(reopened.keystore.snapshot,Uint8Array.of(1,4,5))
  assert.deepEqual(reopened.snapshot,Uint8Array.of(1,6,7))
  for(const [build,tab] of [[app,crypto.randomUUID()],[{...app,revision:'b'.repeat(64)},profile],[{...app,bundle:'test.other'},profile]]) {
    const other=await openDexPreferences(build,undefined,tab)
    assert.equal(other.keystore.snapshot,undefined)
    assert.equal(other.snapshot,undefined)
  }
  const last=reopened.keystore.snapshot
  reopened.keystore.save(Uint8Array.of(1,8,9))
  const latest=reopened.keystore.snapshot
  await reopened.dispose()
  assert.ok(last.every(byte=>byte===0)&&latest.every(byte=>byte===0))
  assert.equal(reopened.keystore.snapshot,undefined)
  const again=await openDexPreferences(app,undefined,profile)
  assert.deepEqual(again.keystore.snapshot,Uint8Array.of(1,8,9))
  assert.deepEqual(again.snapshot,Uint8Array.of(1,6,7))
})

test('keystore changes coalesce with deferred files even during an encrypted save',async()=>{
  const profile=crypto.randomUUID(),prefs=await openDexPreferences(app,undefined,profile)
  const disk=await openAppStorage(profile,app)
  const {promise,resolve}=Promise.withResolvers()
  const hold=schedule(value(records.scope_identity,profile,app),()=>promise)
  let assembled=0
  prefs.saveDeferred(()=>{assembled++;return Uint8Array.of(1)})
  prefs.keystore.save(Uint8Array.of(1,1))
  await Promise.resolve()
  assert.equal(assembled,1)
  const waiting=prefs.flush()
  const old=prefs.keystore.snapshot
  prefs.keystore.save(Uint8Array.of(1,2))
  prefs.saveDeferred(()=>{assert.fail('superseded volume was assembled')})
  prefs.saveDeferred(()=>{assembled++;return Uint8Array.of(2)})
  assert.ok(old.every(b=>!b))
  resolve()
  await hold
  assert.equal(await waiting,true)
  assert.equal(assembled,2)
  assert.deepEqual(await disk.load(fields),{dexPreferences:Uint8Array.of(2),dexKeystore:Uint8Array.of(1,2)})
})

test('rejected keystore records and revoked sandboxes cannot be overwritten by temporary state',async()=>{
  const profile=crypto.randomUUID(),disk=await openAppStorage(profile,app)
  for(const data of [Uint8Array.of(99),new Uint8Array(9283),new Uint8Array(),['invalid']]) {
    await disk.save({dexKeystore:data,dexPreferences:Uint8Array.of(1,9)})
    const notices=[],prefs=await openDexPreferences(app,s=>notices.push(s),profile)
    const snapshot=prefs.keystore.snapshot
    if(data.byteLength===1) {
      assert.deepEqual(snapshot,data)
      prefs.keystore.invalid()
      assert.ok(snapshot.every(b=>!b))
    }
    assert.equal(prefs.keystore.snapshot,undefined)
    prefs.keystore.save(Uint8Array.of(1,4))
    prefs.save(Uint8Array.of(2))
    assert.equal(await prefs.flush(),false)
    assert.equal(notices.length,1)
    assert.deepEqual(await disk.load(fields),{dexPreferences:Uint8Array.of(1,9),dexKeystore:data})
  }
  await disk.clear()
  const stale=await openDexPreferences(app,undefined,profile)
  await disk.clear()
  stale.keystore.save(Uint8Array.of(1,8))
  assert.equal(await stale.flush(),false)
  assert.deepEqual(await disk.load(fields),{dexPreferences:[],dexKeystore:[]})
})
