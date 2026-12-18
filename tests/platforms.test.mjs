import test from 'node:test'
import assert from 'node:assert/strict'
import { devices, byId } from '../runtime/devices.mjs'
import { assertCompatible, defaultDeviceId, supportedPlatforms, supportsPlatform } from '../runtime/platforms.mjs'

test('all model families respect the build runtime, independent of artifact targets',()=>{
  for(const [engine,expected] of [
    ['IPA',['ios']],['Swift',['ios']],['Compose',['android']],['APK',['android']],['Unity',['ios','android']]
  ]) {
    const app={engine,title:'Example',targets:['android','web','arm64','wasm']}
    assert.deepEqual(supportedPlatforms(app),expected)
    assertCompatible(app,byId.get(defaultDeviceId(app)))
    for(const device of devices) {
      assert.equal(supportsPlatform(app,device.os),expected.includes(device.os))
      if(expected.includes(device.os)) assertCompatible(app,device)
      else assert.throws(()=>assertCompatible(app,device),/Example requires (iOS|Android)/)
    }
  }
})

test('a build can narrow its platform list but cannot relabel a native program',()=>{
  assert.deepEqual(supportedPlatforms({engine:'Unity',platforms:['android']}),['android'])
  assert.deepEqual(supportedPlatforms({engine:'IPA',platforms:['android','ios']}),['ios'])
  assert.deepEqual(supportedPlatforms({engine:'Compose',platforms:['ios']}),[])
  assert.deepEqual(supportedPlatforms({engine:'Unsupported',platforms:['ios']}),[])
  assert.throws(()=>defaultDeviceId({engine:'Unsupported'}),/No compatible/)
})
