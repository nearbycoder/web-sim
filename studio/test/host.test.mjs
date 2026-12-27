import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkedProject, getTemplate, validPath } from '../host/project.mjs'
import { artifactStore } from '../host/artifacts.mjs'
import { compile, capabilities } from '../build/runner.mjs'

test('Studio accepts independent projects and keeps source paths and identity bounded',async()=>{
  const base=await getTemplate('blank')
  assert.deepEqual(checkedProject(base),base)
  assert.equal(checkedProject({...base,android:null}).android,null)
  for(const path of ['../../a.m','a//a.m','./q.m','/etc/project.m','x\\y.m','a/constructor/B.m','-bad.m','App.m\0','a.class','a.m/../b.m'])
    assert.equal(validPath('ios',path),false,path)
  for (const ios of [{'x.m':'src','X.m':'src'},{'x.m':'src','x.m/x.m':'body'},{'x.m':'a'.repeat(262145)}])
    assert.throws(()=>checkedProject({...base,ios}))
  for(const app of [{name:'bad&name',id:base.app.id},{name:'Test',id:'dev.test;bad'}])
    assert.throws(()=>checkedProject({...base,app}))
  await assert.rejects(getTemplate('../'))
})

test('Build URLs are unique, bounded by count, size, and age, and omit binary payloads',t=>{
  let time=0
  const store=artifactStore({maxBytes:10,limit:3,ttl:2,now:()=>time})
  t.after(()=>store.close())
  const save=(n=2)=>store.save({bytes:new Uint8Array(n),format:'wasm',manifest:{}},{id:'a.b'},'ios',1)
  const first=save(),second=save()
  assert.equal(first.bytes,undefined)
  assert.equal(first.manifest.id,'studio-'+first.id)
  assert.notEqual(first.id,second.id)
  save();save()
  assert.throws(()=>store.get(first.id))
  assert.equal(store.get(second.id).bytes.length,2)
  const larger=save(8)
  assert.throws(()=>store.get(second.id))
  assert.throws(()=>save(11))
  time+=2
  assert.throws(()=>store.get(larger.id))
})

test('The actual isolated compiler sees no file outside the toolchain and project',async t=>{
  const available=await capabilities()
  if(!available.sandbox||!available.ios.available)return t.skip('Requires bubblewrap and Clang')
  const dir=await mkdtemp(join(tmpdir(),'studio-host-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const file=join(dir,'studio-probe.h')
  await writeFile(file,'#error HOST_VISIBLE')
  const base=await getTemplate('blank')
  const app=checkedProject({...base,ios:{'App.m':'#include "'+file+'"\n'}})
  await assert.rejects(compile(app,'ios'),e=>e.status===422 && /file not found/.test(e.message)&&!e.message.includes('HOST_VISIBLE'))
  assert.equal(await readFile(file,'utf8'),'#error HOST_VISIBLE')
})

test('A cancelled build exits without an artifact',async()=>{
  const controller=new AbortController()
  controller.abort()
  await assert.rejects(compile(await getTemplate('blank'),'ios',controller.signal), {name:'AbortError'})
})
