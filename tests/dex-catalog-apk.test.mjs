import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { setImmediate, setTimeout } from 'node:timers/promises'
import { rootCertificates } from 'node:tls'
import test from 'node:test'
import { encode } from 'fast-png'
import { openDex } from '../runtime/android/dex.mjs'
import { publicIssuers } from '../runtime/android/issuers.mjs'
import { dexProgram, readClassResource, readResourceFile, readResourceFont, readResourceXML,
  refreshResources, unpackAPK } from '../runtime/android/package.mjs'
import { byId, metrics } from '../runtime/devices.mjs'
import { pack, unpack } from '../runtime/http-protocol.mjs'
import { openDexPreferences } from '../web/dex-preferences.mjs'

// Use the APK and docs/catalog/v1/ps5.json from nearbycoder/thumb-potato
// 20a74ab242110db7e7b2490bda43c37664836ec1. Neither file is distributed here.
// Run with node --permission and read access to package.json, node_modules,
// runtime, web, this test, the debug APK and the catalog. No network or writes.
const apk = process.env.WEB_SIM_TEST_THUMB_APK
const file = process.env.WEB_SIM_TEST_PS5_CATALOG
const hash = data => createHash('sha256').update(data).digest('hex')
const code = '8b04d77f5018e03e3d31e6f4228fdc639566d55d78ea2b45416adb8de8b379c4'
const route = 'https://nearbycoder.github.io/thumb-potato/catalog/v1/ps5.json'

test('Thumb Potato · dense PS5 catalog, search and encrypted offline restart',{
  skip:apk && file ? false : 'Set WEB_SIM_TEST_THUMB_APK and WEB_SIM_TEST_PS5_CATALOG',
  timeout:120000,
},async t=>{
  assert.equal(process.permission?.has('net'),false)
  assert.equal(process.permission.has('fs.write'),false)
  let external = 0
  t.mock.method(globalThis,'fetch',()=>{ external++; throw new Error('Unexpected fetch') })
  const catalog = await readFile(file)
  assert.equal(hash(catalog),'d911d5c6b1bbf72e3b46ca54df61bde921b53f5cafc58e2c72b35f687bb68f9f')
  const records = JSON.parse(catalog)
  assert.equal(records.length,1152)
  const last = records.at(-1)
  const details = last.date.slice(0,4)+' · '+last.genres[0]
  const titleSet = new Set(records.map(game=>game.name))
  const {app,binary} = await unpackAPK(new Uint8Array(await readFile(apk)))
  assert.equal(app.bundle,'com.nearbycoder.thumbpotato')
  const display = metrics(byId.get('pixel-tablet'))
  const resources = {density:display.dpi,dark:false,strings:new Map()}
  const dex = dexProgram(binary,resources)
  const signature = () => hash(Buffer.concat(dex))
  assert.equal(signature(),code)
  const {strings,resourceNames,resourceValues,resourceConfiguration,density,dark,...verified} = resources
  Object.assign(app.android,verified)
  const notices = [], profile = crypto.randomUUID()
  const image = encode({width:16,height:24,data:new Uint8Array(16*24*4).fill(255),channels:4,depth:8})
  let snapshot
  for (const restored of [false,true]) {
    const prefs = await openDexPreferences(app,message=>notices.push(message),profile)
    if (restored) assert.equal(hash(prefs.snapshot),snapshot)
    else assert.equal(prefs.snapshot,undefined)
    const labels = [], queue = [], update = action=>queue.push(action)
    const requests = []
    let fetched = 0, active = 0, slices = 0, resumes = 0
    async function fetcher(path,init) {
      const packet = unpack(init.body)
      requests.push([path,packet.method])
      if (restored) throw new Error('No gateway on restart')
      const url = new URL(packet.url)
      active++
      await setImmediate()
      active--
      // No other platform, store or remote search can contribute a game.
      const art = url.hostname.endsWith('.wikimedia.org') || url.hostname.endsWith('.steamstatic.com')
      let bytes = art ? image : Buffer.from(url.hostname==='store.steampowered.com' ? '{}' : '[]')
      if (url.href===route) {
        fetched++
        bytes = catalog
      }
      return new Response(pack({status:200,headers:{'content-type':art ? 'image/png':'application/json; charset=utf-8'}},bytes))
    }
    const guest = openDex(dex,app,{
      measure:(s,n)=>s.length*n/2,box(){},control(){},label:s=>labels.push(s),
      operation(op,words,geometry,label,target) { if (op===12 && !target) labels.push(label) },
      raster(){},
    },strings,{
      profile:'offline',update,fetcher,verifiedBaseConfig:resources.verifiedBaseConfig,
      issuers:publicIssuers(rootCertificates).map(v=>Buffer.from(v,'base64')),
    },prefs,{
      update,cooperativeIO:true,resourceNames,resourceValues,request:(_name,answer)=>answer(false),
      classResource:path=>readClassResource(binary,path),
      resourceFile:id=>readResourceFile(binary,resources,id),
      resourceFont:(id,index)=>readResourceFont(binary,resources,id,index),
      resourceXML:id=>readResourceXML(binary,resources,id),
      selectResources:(dpi,dark)=>refreshResources(binary,resources,dpi,dark),
    })
    let clock = performance.now(), durable, saved
    function pulse() {
      clock = Math.max(clock+45,performance.now())
      guest.frame(clock)
    }
    async function drain() {
      for (let turn=0;turn<6000;turn++) {
        await setImmediate()
        if (guest.responsePending()) {
          resumes++
          guest.continueResponse()
        } else if (guest.slicedWork()) {
          slices++
          guest.wake()
        } else if (queue.length) queue.shift()()
        else if (guest.wakeDelay()===1) guest.wake()
        else if (!active) return
        if (!guest.responsePending() && guest.frameDelay()===1) pulse()
      }
      assert.fail('Guest did not finish the catalog operation')
    }
    async function paint() {
      for (let i=0;i<5;i++) {
        await drain()
        pulse()
        labels.length = 0
        guest.render()
      }
      await drain()
    }
    async function tap(predicate) {
      const find = ()=>guest.accessibility().find(n=>!n.disabled && n.actions && predicate(n))
      let control = find()
      // Compose can publish Browse's search field a frame after navigation.
      // Wait for its accessibility node before sending either pointer event.
      if (!control) {
        await paint()
        control = find()
      }
      assert.ok(control,'Missing enabled guest control in '+labels.join(' | '))
      for (const phase of [0,1]) assert.ok(guest.pointer(phase,control.x+control.width/2,control.y+control.height/2))
      await paint()
    }
    try {
      guest.connectivity(!restored,!restored)
      guest.configure(display,false)
      await paint()
      if (!restored) await tap(n=>n.label==='Skip')
      assert.equal(fetched,restored ? 0 : 1)
      const title = labels.find(text=>titleSet.has(text))
      assert.ok(title,'No game from PS5 reached Tonight')
      assert.ok(slices>0,'Expected a sliced read of the full catalog')
      await tap(n=>n.label==='Browse Browse')
      await tap(n=>n.role==='android.widget.EditText')
      // A prefix cannot match the complete title by echoing the input.
      const editor = guest.editor(), query = last.name.slice(0,-1)
      assert.ok(editor?.id)
      assert.ok(guest.edit(query,query.length,query.length,editor.id))
      await paint()
      // Respect the guest's debounce even when its input callback ran late.
      for (let i=0;i<12 && !labels.includes(last.name);i++) {
        await setTimeout(i===0 ? 350 : 50)
        await paint()
      }
      assert.ok(labels.includes(last.name) && labels.includes(details),'Missing the final PS5 record in Browse')
      if (restored) assert.equal(requests.length,0)
      for (const request of requests) assert.deepEqual(request,['/api/http','GET'])
      assert.equal(external,0)
      assert.equal(guest.responsePending(),false)
      assert.equal(guest.slicedWork(),false)
      t.diagnostic((restored ? 'Offline restart' : 'Fresh install')+' · '+title+' · '+query+' → '+last.name+
        ' · '+requests.length+' mock GETs, '+slices+' worker slices, '+resumes+' continuations')
    } finally {
      guest.close()
      durable = await prefs.flush()
      saved = prefs.snapshot
      await prefs.dispose()
    }
    assert.equal(durable,true)
    if (!restored) {
      const bytes = Buffer.from(saved)
      assert.ok(bytes.includes(catalog))
      assert.ok(bytes.includes('ps5.json',0,'utf16le'))
      assert.ok(!bytes.includes('ps5.json.tmp',0,'utf16le'))
      snapshot = hash(bytes)
    }
  }
  assert.deepEqual(notices,[])
  assert.equal(signature(),code)
})
