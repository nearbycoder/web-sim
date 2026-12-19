import assert from 'node:assert/strict'
import test from 'node:test'
import { byId, devices, metrics, profileIndex } from '../runtime/devices.mjs'
import { preferredDevice } from '../runtime/platforms.mjs'
import makeDevice from '../runtime/wasm/device.mjs'

test('a launch retains compatible models, restores the correct OS and ignores stale profile IDs',()=>{
  const apple=byId.get('iphone-duo'),android=byId.get('galaxy-z-fold8')
  const saved=new Map([['web-sim.last.ios',apple.id],['web-sim.last.android',android.id]])
  const store={getItem:key=>saved.get(key)}
  const select=(app,current)=>preferredDevice(app,current,store)
  for(const current of devices) {
    assert.equal(select({engine:'Unity'},current),current)
    for(const [engine,target] of [['IPA',apple],['Swift',apple],['APK',android],['Compose',android]]) {
      assert.equal(select({engine},current),current.os===target.os?current:target)
    }
    assert.equal(select({engine:'Unity',platforms:['ios']},current),current.os==='ios'?current:apple)
  }
  saved.set('web-sim.last.ios',android.id)
  saved.set('web-sim.last.android','removed-device')
  assert.equal(select({engine:'IPA'},android),byId.get('iphone-18-pro'))
  assert.equal(select({engine:'Compose'},apple),byId.get('pixel-7'))
  assert.throws(()=>select({engine:'unknown'},apple),/No compatible device/)
})

test('profile selection applies the natural orientation of each active panel and preserves partial hinges',()=>{
  const s=makeDevice()
  for (const device of devices) {
    const i=profileIndex(device)
    for (const open of [false,true]) for(const turn of [false,true]) {
      s.boot_profile(i,open?'open':'closed','25',turn?'1':'','reference')
      assert.equal(s.angle(),device.inner?25:0)
      assert.equal(s.unfolded(),!!device.inner&&open)
      assert.equal(s.rotated(),turn)
      assert.ok(s.reference())
      s.focus_profile(i,true,true)
      assert.equal(s.rotated(),!metrics(device,open).landscape)
      assert.equal(s.select_profile(i,'','',true,false,false,false,true,true),'')
      assert.equal(s.angle(),device.inner?25:0)
      assert.equal(s.reference(),true)
      for(const degrees of [19,29,30,90,180,26,20,0]) {
        const was=s.unfolded()
        const result=s.adjust_hinge(i,degrees,true,true)
        const expected=!!device.inner&&(was?degrees>20:degrees>=30)
        assert.equal(result,!device.inner?'':was===expected?'angle':'resize')
        assert.equal(s.unfolded(),expected)
        assert.equal(s.rotated(),!metrics(device,expected).landscape)
      }
    }
  }
})

test('rejected model changes preserve a reference session and its exact zoom and fold state',()=>{
  const s=makeDevice(),book=profileIndex(byId.get('galaxy-z-fold8')),phone=profileIndex(byId.get('pixel-7'))
  s.boot_profile(book,'open','24','1','reference')
  s.step_zoom(1)
  const state=()=>[s.angle(),s.unfolded(),s.rotated(),s.reference(),s.window_scale()]
  const before=state()
  assert.match(s.select_profile(phone,'closed','',false,true,false,true,true,false),/foldable device/)
  assert.deepEqual(state(),before)
  assert.match(s.select_profile(book,'closed','portrait',true,true,false,true,true,true),/requires landscape/)
  assert.deepEqual(state(),before)
  assert.equal(s.select_profile(book,'closed','portrait',true,true,false,true,false,true),'')
  assert.deepEqual(state(),[0,false,false,false,1000000])
})

test('every model is offered once in its platform section under the appropriate tabs',()=>{
  const s=makeDevice()
  const groups=s.catalog_sections().split('|')
  assert.deepEqual(groups.map(s.catalog_title),['iPhone','iPad','Android Foldables','Android Phones','Android Tablets'])
  for (const d of devices) {
    const section=d.inner&&d.os==='android'?'Foldables':d.family
    assert.ok(groups.includes(section))
    for (const mask of [1,2,3]) for (const filter of s.catalog_tabs(mask).split('|')) {
      const active=mask&(d.os==='ios'?1:2)
      const match=filter==='All'||filter===section||(filter==='Android'&&d.os==='android')||(filter==='Foldables'&&d.inner)
      assert.equal(s.catalog_result(profileIndex(d),mask,filter),active&&match?section:'',d.id+' '+filter)
    }
  }
})
