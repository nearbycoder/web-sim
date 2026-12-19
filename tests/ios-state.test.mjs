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

test('a map edit made during an in-flight save survives its older commit',async()=>{
  const gate=Promise.withResolvers()
  const {guest,writes,state,cookie}=fixture(()=>gate.promise)
  guest.prefs.set('theme','dark')
  guest.files.set('note',Uint8Array.of(1))
  cookie()
  const first=state.flush()
  guest.prefs.set('theme','blue')
  guest.files.delete('note')
  guest.keychain.set('test',Uint8Array.of(8))
  guest.cookies.clear()
  gate.resolve()
  await first
  assert.equal(guest.prefs.changed,true)
  assert.equal(guest.files.changed,true)
  await state.flush()
  await state.flush()
  assert.equal(writes.length,2)
  assert.deepEqual(writes[0].preferences,[['theme','dark']])
  assert.equal(writes[0].cookies.cookies.length,1)
  assert.deepEqual(writes[1].preferences,[['theme','blue']])
  assert.deepEqual(writes[1].files,[])
  assert.deepEqual(writes[1].keychain,[['test',Uint8Array.of(8)]])
  assert.equal(writes[1].cookies.cookies.length,0)
  assert.equal(guest.prefs.changed,false)
})

test('diagnostic priority and message limits survive long or malformed guest responses',()=>{
  for(const reason of ['Unsupported UIKit view','Unsupported SwiftUI','Unsupported Foundation.service',
    'Unsupported Objective-C message: local','Unimplemented iOS import _sample'])
    assert.equal(workerIssue(Error(reason)).category,'unsupported')
  assert.equal(workerIssue(Error('Unsupported UIKitBridge')).category,'runtime')
  assert.equal(workerIssue(Error('Guest exceeded the heap limit.')).category,'limit')
  assert.equal(workerIssue(new DOMException('aborted','AbortError')).category,'storage')
  assert.equal(workerIssue(Error('Guest storage was reset elsewhere')).reason,'App data was cleared. Reopen the app.')
  assert.equal(workerIssue(Error('a'.repeat(500))).reason.length,420)
  for(const suffix of ['?private',' bearer value','Authorization','cookie','https://invalid.test/']) {
    const issue=workerIssue(Error('Unsupported UIKit view '+'1'.repeat(80000)+' '+suffix))
    assert.deepEqual(issue,{category:'response',reason:'The app could not process a platform response.'})
  }
})

test('credential markers, URL schemes and limit phrases can straddle Wasm input chunks',()=>{
  const prefix=' '.repeat(63996)
  for(const marker of ['Authorization','cookie','BEARER','x-a+1://','a'.repeat(70000)+'://']) {
    assert.equal(workerIssue(Error(prefix+marker)).category,'response')
  }
  assert.equal(workerIssue(Error(prefix+'exceeded the heap limit')).category,'limit')
  assert.equal(workerIssue(Error(prefix+'guest storage')).category,'storage')
  assert.equal(workerIssue(Error(prefix+'accountauthorization')).category,'runtime')
  assert.equal(workerIssue(Error(prefix+'cookieJar')).category,'runtime')
  assert.equal(workerIssue(Error('a'.repeat(90000))).category,'runtime')
})
