import test from 'node:test'
import assert from 'node:assert/strict'
import {authExpectation,returnAddress,cleanReturnLink,readAuthReturn,matchesAuthCallback} from '../runtime/auth-return.mjs'

const start=new URL('https://login.example/authorize')
start.search=new URLSearchParams({response_type:'code',redirect_uri:'sample://app/callback',state:'attempt-1',code_challenge:'fixture'})
const target=authExpectation(start,{scheme:'sample'})
const response='sample://app/callback?code=fixture%2Bok&state=attempt-1'
const highlight=':~:text=Not-,redirecting,-%3F%20Click%20here'

test('removes a copied text highlight, preserving encoded query and OAuth fragment parameters',()=>{
  assert.equal(returnAddress(target),'sample://app/callback')
  for(const value of ['  '+response+'#'+highlight+'  ','<'+response+'>',encodeURIComponent(response+'#'+highlight),response]) {
    assert.deepEqual(readAuthReturn(target,value),{url:response})
  }
  const fragment='sample://app/callback#code=fixture%20ok&state=attempt-1'
  assert.deepEqual(readAuthReturn(target,fragment+highlight),{url:fragment})
  const literal='sample://app/callback?code=a:~:text=b&state=attempt-1'
  assert.equal(cleanReturnLink(literal),literal)
})

test('sign-in pages and selected text cannot stand in for an authorization result',()=>{
  const page=new URL(start)
  page.pathname='/auth/continue'
  assert.equal(cleanReturnLink(page.href+'#'+highlight),page.href)
  assert.deepEqual(readAuthReturn(target,page.href+'#'+highlight),{problem:'page'})
  assert.deepEqual(readAuthReturn(target,page.href),{problem:'page'})
  assert.deepEqual(readAuthReturn(target,'sample://app/callback?state=attempt-1'),{problem:'incomplete'})
  page.searchParams.set('redirect_uri',response)
  assert.deepEqual(readAuthReturn(target,page.href),{url:response})
  page.host='elsewhere.example'
  assert.deepEqual(readAuthReturn(target,page.href),{problem:'page'})
})

test('only one result for this app, route and attempt is accepted',()=>{
  for(const [suffix,problem] of [
    ['?code=fixture&state=attempt-2','stale'],['?code=fixture','incomplete'],
    ['?state=attempt-1&error=','incomplete'],['?state=attempt-1&code=','incomplete'],
    ['?state=attempt-1&code=fixture&code=fixture','ambiguous'],
    ['?state=attempt-1&code=fixture#error=denied','ambiguous'],['?state=attempt-1&code=fixture#state=attempt-1','ambiguous'],
  ]) {
    const value='sample://app/callback'+suffix
    assert.equal(matchesAuthCallback(target,value),false)
    assert.deepEqual(readAuthReturn(target,value),{problem})
  }
  assert.deepEqual(readAuthReturn(target,response.replace('sample:','other:')),{problem:'route'})
  assert.deepEqual(readAuthReturn(target,response.replace('sample://','sample://user@')),{problem:'format'})
  assert.deepEqual(readAuthReturn(target,'invalid%3a%zz'),{problem:'format'})
  const denied='sample://app/callback?state=attempt-1&error=access_denied'
  assert.deepEqual(readAuthReturn(target,denied),{url:denied})
  const scoped={...target,redirect:'sample://app/callback?workspace=1'}
  assert.equal(matchesAuthCallback(scoped,response),false)
  assert.equal(matchesAuthCallback(scoped,response+'&workspace=1&workspace=2'),false)
  assert.equal(matchesAuthCallback(scoped,response+'&workspace=1'),true)
})

test('provider continuation reformats its redirect, retaining only actual response parameters',async()=>{
  const {formatReturnLink}=await import('../runtime/auth-return.mjs')
  const page=new URL(start)
  page.pathname='/auth/continue'
  page.searchParams.set('client_id','sample-mobile')
  page.searchParams.set('code_challenge_method','S256')
  page.searchParams.set('scope','a b')
  const expected=authExpectation(page,{scheme:'sample'})
  assert.deepEqual(formatReturnLink(expected,page.href+'#'+highlight),{
    formatted:true,value:'sample://app/callback?state=attempt-1',problem:'page',
  })
  assert.deepEqual(readAuthReturn(expected,page.href),{problem:'page'})
  page.searchParams.set('code','local+fixture&next=?')
  const {url}=readAuthReturn(expected,page.href)
  const result=new URL(url)
  assert.equal(result.searchParams.get('code'),'local+fixture&next=?')
  assert.equal(result.searchParams.get('state'),'attempt-1')
  assert.equal(result.host,'app')
  assert.equal(result.pathname,'/callback')
  assert.deepEqual([...result.searchParams.keys()],['code','state'])
  assert.deepEqual(readAuthReturn(expected,page.href+'&code=other'),{problem:'ambiguous'})
  page.host='elsewhere.example'
  assert.deepEqual(readAuthReturn(expected,page.href),{problem:'route'})
  page.host='login.example'
  page.searchParams.set('code_challenge','elsewhere')
  assert.deepEqual(readAuthReturn(expected,page.href),{problem:'stale'})
  page.searchParams.delete('code_challenge')
  page.searchParams.set('client_id','wrong-client')
  assert.deepEqual(readAuthReturn(expected,page.href),{problem:'route'})
  page.searchParams.set('client_id','sample-mobile')
  page.searchParams.delete('state')
  assert.deepEqual(readAuthReturn(expected,page.href),{problem:'incomplete'})
})
