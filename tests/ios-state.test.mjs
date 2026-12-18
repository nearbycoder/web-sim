import test from 'node:test'
import assert from 'node:assert/strict'
import {GuestCookies} from '../runtime/guest-cookies.mjs'
import {IOSState,workerIssue} from '../web/ios-state.mjs'

function fixture(save) {
  const guest={
    prefs:new Map([['theme','light']]),files:new Map(),fileDates:new Map(),keychain:new Map(),
    cookies:new GuestCookies(),
  }
  const writes=[],events=[]
  const state=new IOSState(guest,{save:async patch=>{
    await save?.(patch)
    writes.push(patch)
  }},event=>events.push(event))
  const cookie=()=>guest.cookies.set('https://test.example/',['synthetic=value; Secure; Path=/'])
  return {guest,writes,events,state,cookie}
}

test('a cookie-only response persists without clearing a nonexistent map',async()=>{
  const {guest,writes,state,cookie}=fixture()
  await state.flush()
  assert.deepEqual(writes,[])
  cookie()
  await state.flush()
  assert.deepEqual(Object.keys(writes[0]),['cookies'])
  assert.equal(new GuestCookies(writes[0].cookies).header('https://test.example/'),'synthetic=value')
  await state.flush()
  assert.equal(writes.length,1)
  guest.cookies.clear()
  await state.flush()
  assert.equal(writes[1].cookies.cookies.length,0)
})

test('a combined session save commits only changed maps and the cookie version',async()=>{
  const {guest,writes,state,cookie}=fixture()
  cookie()
  guest.keychain.set('test',Uint8Array.of(7))
  guest.prefs.set('theme','dark')
  guest.files.set('local',Uint8Array.of(8))
  guest.fileDates.set('local',11)
  await state.flush()
  assert.equal(writes.length,1)
  assert.equal(writes[0].cookies.cookies.length,1)
  assert.deepEqual(writes[0].keychain,[['test',Uint8Array.of(7)]])
  assert.deepEqual(writes[0].preferences,[['theme','dark']])
  assert.deepEqual(writes[0].files,[['local',Uint8Array.of(8),11]])
  guest.files.delete('local')
  await state.flush()
  assert.deepEqual(writes[1],{files:[]})
  await state.flush()
  assert.equal(writes.length,2)
})

test('the next frame retries unsaved state, preserves live changes and reports recovery once',async()=>{
  let blocked=true
  const {guest,writes,events,state,cookie}=fixture(()=>{
    if(blocked)throw new DOMException('No space','QuotaExceededError')
  })
  guest.prefs.set('theme','dark')
  cookie()
  await state.flush()
  await state.flush()
  assert.equal(writes.length,0)
  assert.deepEqual(events,[{kind:'storage.pending',full:true}])
  assert.equal(guest.prefs.get('theme'),'dark')
  assert.equal(guest.prefs.changed,true)
  guest.prefs.set('theme','system')
  blocked=false
  await state.flush()
  await state.flush()
  assert.equal(writes.length,1)
  assert.equal(writes[0].cookies.cookies.length,1)
  assert.deepEqual(writes[0].preferences,[['theme','system']])
  assert.equal(guest.prefs.changed,false)
  assert.deepEqual(events.at(-1),{kind:'storage.saved'})
})

test('a reset prevents revival, while runtime and framework failures have distinct labels',async()=>{
  const stale=new Error('Guest storage was reset. Reopen the app.')
  const {state,events,cookie}=fixture(()=>{throw stale})
  cookie()
  await assert.rejects(state.flush(),error=>error===stale)
  assert.deepEqual(events,[])
  assert.equal(workerIssue(stale).category,'storage')
  assert.equal(workerIssue(new TypeError("Cannot set properties of undefined (setting 'changed')")).category,'runtime')
  assert.equal(workerIssue(new Error('Unimplemented iOS import _fixture')).category,'unsupported')
  assert.equal(workerIssue(new Error('Framework call budget reached')).category,'limit')
  const invalid=workerIssue(new SyntaxError('Failed to parse https://test.example/?sensitive=example'))
  assert.equal(invalid.category,'response')
  assert.doesNotMatch(invalid.reason,/sensitive|test\.example/)
})
