import {test} from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {indexedDB} from 'fake-indexeddb'
import {unzipSync,strFromU8} from 'fflate'
import {getTemplate} from '../host/project.mjs'
import {importArchive} from '../import/projects.mjs'

globalThis.indexedDB=indexedDB
const js=await build({entryPoints:[new URL('../ui/project.ts',import.meta.url).pathname],format:'esm',write:false,bundle:true})
const {draft,persist,listWorkspaces,sourceArchive,removeProject}=await import('data:text/javascript;base64,'+Buffer.from(js.outputFiles[0].contents).toString('base64'))
const saved=async key=>(await listWorkspaces()).find(item=>item.key===key)
test('a stale tab can neither overwrite nor delete a newer local save',async()=>{
  const first=draft(await getTemplate('blank'))
  await persist(first)
  const second=await saved(first.key)
  first.ios['App.m']+='\n// changed between opening the project menu and confirming deletion\n'
  await persist(first)
  await assert.rejects(removeProject(second),/changed/)
  await assert.rejects(persist(second),/Another tab/)
  assert.deepEqual(await saved(first.key),first)
  await removeProject(first)
  assert.equal(await saved(first.key),undefined)
  await assert.rejects(persist(first),/Another tab/)
  assert.equal(await saved(first.key),undefined)
})
test('two tabs committing the same version concurrently cannot both succeed',async()=>{
  const one=draft(await getTemplate('blank'))
  await persist(one)
  const two=structuredClone(one)
  one.app.name='First'
  two.app.name='Second'
  const results=await Promise.allSettled([persist(one),persist(two)])
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1)
  const winner=results[0].status==='fulfilled'?one:two
  assert.deepEqual(await saved(one.key),winner)
})
test('the browser can back up unbuildable drafts without contacting any compiler',async()=>{
  const w=draft(await getTemplate('focus'))
  w.ios['Home.swift']=w.ios['ContentView.swift']
  delete w.ios['ContentView.swift']
  w.android['MainActivity.kt']='unclosed {\n// カフェ ☕'
  const bytes=new Uint8Array(await sourceArchive(w).arrayBuffer())
  const entries=unzipSync(bytes)
  assert.equal(strFromU8(entries['sources/ios/Home.swift']),w.ios['Home.swift'])
  assert.equal(strFromU8(entries['sources/android/MainActivity.kt']),w.android['MainActivity.kt'])
  const imported=importArchive(bytes)
  assert.deepEqual(imported.ios,w.ios)
  assert.deepEqual(imported.android,w.android)
  w.ios['Home.swift']='a'.repeat(262145)
  const large=unzipSync(new Uint8Array(await sourceArchive(w).arrayBuffer()))
  assert.equal(large['sources/ios/Home.swift'].length,262145)
  assert.ok(!('trusted'in JSON.parse(strFromU8(large['studio.json']))))
})
