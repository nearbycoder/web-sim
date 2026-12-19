import test from 'node:test'
import assert from 'node:assert/strict'
import { authExpectation } from '../runtime/auth-return.mjs'
import { receiveReturn } from '../web/auth-channel.mjs'
import { deliverReturn,returnPath } from '../web/auth-delivery.mjs'

const origin='https://sim.example'
function attempt(redirect=origin+returnPath) {
  const state=crypto.randomUUID(),auth=new URL('https://login.example/authorize')
  auth.search=new URLSearchParams({response_type:'code',state,redirect_uri:redirect})
  const {protocol,host,pathname:path}=new URL(redirect)
  const expected=authExpectation(auth,{scheme:protocol.slice(0,-1),host,path})
  return {expected,link:redirect+'?code=local-fixture&state='+state}
}

test('a same-origin browser callback can resume only its own open sign-in once',async t=>{
  const first=attempt(),second=attempt(),received=[]
  t.after(receiveReturn(first.expected,origin,value=>received.push(value)))
  t.after(receiveReturn(second.expected,origin,()=>assert.fail('incorrect tab')))
  assert.equal(await deliverReturn(first.link,origin),true)
  assert.deepEqual(received,[first.link])
  assert.equal(await deliverReturn(first.link,origin,25),false)
  assert.equal(received.length,1)
})

test('cancel, wrong origin, missing result, duplicate state, and a private app scheme never auto-resume',async t=>{
  const {expected,link}=attempt()
  const stop=receiveReturn(expected,origin,()=>assert.fail('unexpected result'))
  t.after(stop)
  assert.equal(receiveReturn(attempt('sample://return').expected,origin,()=>{}),undefined)
  assert.equal(receiveReturn({...expected,state:'short'},origin,()=>{}),undefined)
  for(const invalid of [link.replace(origin,'https://example.org'),link.replace('code=','other='),
      link+'&state=second',link+'&error=ambiguous',link.replace(returnPath,returnPath+'/other')]){
    assert.equal(await deliverReturn(invalid,origin,30),false)
  }
  stop()
  assert.equal(await deliverReturn(link,origin,30),false)
})
