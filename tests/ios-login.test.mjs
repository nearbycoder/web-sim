import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import {byId,metrics} from '../runtime/devices.mjs'
import {loadOil} from '../runtime/ios/oil.mjs'
import {digest,unpackIPA} from '../runtime/ios/package.mjs'
import {Views} from '../runtime/ios/views.mjs'
import {arm64Fixture} from './arm64-fixture.mjs'

const uc=await MUnicorn(),oil=await loadOil(await readFile('public/ios.wasm'))

test('an observable model change and local spinner writes coalesce at the earliest view',t=>{
  const guest=new Views(uc,arm64Fixture(words=>words(0x200,0xd65f03c0)),{oil})
  t.after(()=>guest.close())
  const model=()=>guest.call(guest.symbol('_$s11Observation0A9RegistrarV6didSet_7keyPathyx_s03KeyF0Cyxq_GtAA10ObservableRzr0_lF'))
  const id=guest.alloc(8),input=guest.alloc(8)
  const state={value:guest.alloc(8),view:4,type:guest.frameworkType('Sb'),id}
  guest.states.set(id,state)
  const wrapper=guest.alloc(32)
  guest.put(wrapper+24,id)
  const local=()=>guest.call(guest.symbol('_$s7SwiftUI9LazyStateV12wrappedValuexvs'),
    {0:input,1:guest.frameworkType('LazyState'),20:wrapper})
  guest.put8(input,1)
  local()
  assert.equal(guest.dirtyFrom,4)
  model()
  assert.equal(guest.dirtyFrom,0)
  guest.put8(input,0)
  local()
  guest.setBinding(id,input,1)
  assert.equal(guest.dirtyFrom,0)
  guest.dirty=false
  guest.setBinding(id,input,1)
  assert.equal(guest.dirtyFrom,4)
  guest.invalidateView(2)
  local()
  assert.equal(guest.dirtyFrom,2)
})

// All replies come from the local app's own demo protocol or this synthetic
// callback. No account, network transport or persistent storage is used.
const ipa=process.env.WEB_SIM_TEST_DEMO_IPA
test('offline sign-in replaces the login view immediately and stays signed in after relaunch',
  {skip:!ipa,timeout:45000},async()=>{
    const {app,binary,resources}=await unpackIPA(await readFile(ipa))
    const options={oil,bundle:app.bundle,resources,display:metrics(byId.get('iphone-18-pro')),
      permissions:{notifications:'denied'}}
    const replies=new Map()
    class Fixture extends Views {
      protocolResponse(request,...args) {
        const result=super.protocolResponse(request,...args)
        if(result?.body)replies.set(new URL(this.property(request.url)).pathname,result)
        return result
      }
    }
    const button=(guest,pattern)=>guest.tree.flatMap(page=>page.elements)
      .find(e=>e.kind==='button'&&e.children?.some(c=>pattern.test(c.text)))?.action
    const fixture=new Fixture(uc,binary,{...options,request:()=>({error:-1009})})
    try {
      fixture.launch(app.bundle)
      fixture.advance()
      fixture.activate(button(fixture,/Try demo/i))
      assert.ok(replies.size)
    } finally {fixture.close()}

    let auth,storage,signIns=0,sessions=0
    for(const first of [true,false]) {
      const guest=new Views(uc,binary,{...options,storage,
        authenticate(input){signIns++;auth=input;return {pending:17}},
        request({url}) {
          if(url.pathname.endsWith('/mobile-session')) {
            sessions++
            return {status:200,url:url.href,headers:{'content-type':'application/json'},
              cookies:['fixture=example; Path=/; Secure; HttpOnly'],body:new TextEncoder().encode('{}')}
          }
          const reply=replies.get(url.pathname)
          return reply?{...reply,url:url.href}:{error:-1009}
        },
      })
      try {
        guest.launch(app.bundle)
        guest.advance()
        if(first) {
          guest.activate(button(guest,/Sign in/i))
          const waiter=guest.waiters.find(w=>w.reason==='authentication')
          assert.ok(waiter&&auth)
          const params=auth.url.searchParams,callback=new URL(params.get('redirect_uri'))
          callback.searchParams.set('state',params.get('state'))
          callback.searchParams.set('code','offline-only')
          assert.ok(guest.resume(waiter,guest.authResponse(waiter,{url:callback.href})))
          guest.advance()
        }
        // There must be no forced redraw or timer wakeup before this check.
        assert.ok(!guest.tree.some(p=>p.type==='SignInView'))
        assert.ok(guest.tree.some(p=>p.type==='SessionsView'))
        assert.ok(guest.tree.some(p=>p.type==='SessionRow'))
        assert.ok(guest.keychain.size)
        assert.equal(guest.cookies.all().length,1)
        assert.equal(signIns,1)
        assert.equal(sessions,1)
        if(first)storage=structuredClone({preferences:[...guest.prefs],files:[...guest.files],
          keychain:[...guest.keychain],cookies:guest.cookies.save()})
      } finally {guest.close()}
    }
    assert.equal(await digest(binary),app.hashes.executable)
  })
