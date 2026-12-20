import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { rootCertificates } from 'node:tls'
import { encode } from 'fast-png'
import { openDex } from '../runtime/android/dex.mjs'
import { publicIssuers } from '../runtime/android/issuers.mjs'
import { dexProgram, readClassResource, readResourceFile, readResourceFont, readResourceXML,
  refreshResources, unpackAPK } from '../runtime/android/package.mjs'
import { byId, metrics } from '../runtime/devices.mjs'
import { pack, unpack } from '../runtime/http-protocol.mjs'
import { openDexPreferences } from '../web/dex-preferences.mjs'

// The same unmodified debug APKs as dex-okhttp-apk. Run with node
// --permission, granting read access to this file, package.json, runtime,
// web, node_modules and each selected APK. No real service or account.
const fixtures = [
  ['THUMB','com.nearbycoder.thumbpotato','8b04d77f5018e03e3d31e6f4228fdc639566d55d78ea2b45416adb8de8b379c4'],
  ['COUCH','com.nearbycoder.couchpotato','593a9ac9e774159c9252ecbe905d3f4afb23537e9f35d47edd9539295bd18870'],
]
const display = metrics(byId.get('pixel-tablet'))
const title = 'Pine Coast 251'
const cover = 'https://covers.example.test/pine.png'
const summary = 'The expedition crosses a forest at sunset.'
const game = {id:'Q75101',name:title,wiki:'Pine_Coast_251',date:'2025-12-06',datePrecision:'day',
  genres:['Adventure','Strategy'],dev:'Oak Works',cover,art:cover,hero:cover,platforms:['switch','ps5','pc']}
const series = {id:2183,name:title,runtime:51,premiered:'2020-03-07',genres:['Drama','Nature'],
  status:'Running',webChannel:{id:1,name:'Netflix'},image:{original:cover},rating:{average:7.8}}
const episodes = ['Above the Moon','Pacific dawn','Small satellites'].map((name,i)=>({
  id:6712+i,season:1,number:i+1,name,airdate:'2020-03-0'+(7+i),runtime:54,
}))
function response(url) {
  const {hostname,pathname} = url
  if (hostname==='nearbycoder.github.io' && pathname==='/thumb-potato/catalog/v1/ps5.json') return [game]
  if (hostname==='en.wikipedia.org' && pathname==='/api/rest_v1/page/summary/'+game.wiki) return {title,extract:summary}
  if (hostname==='api.tvmaze.com') {
    if (pathname==='/schedule/web') return [{id:100,season:1,number:1,_embedded:{show:series}}]
    if (pathname==='/shows/'+series.id) return {...series,summary:'<p>'+summary+'</p>',_embedded:{seasons:[{number:1,episodeOrder:3}]}}
    if (pathname==='/shows/'+series.id+'/episodes') return episodes
  }
  if (hostname==='itunes.apple.com') return {feed:{entry:[]}}
  if (hostname==='store.steampowered.com') return {}
  return []
}
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
for (const [name,bundle,code] of fixtures) {
  const variable = 'WEB_SIM_TEST_'+name+'_APK', path = process.env[variable]
  test(bundle+' · save through Details, replace a selected word, restore offline and remove',{
    skip:path ? false : 'Set '+variable+' to the pinned debug APK',timeout:120000,
  },async t=>{
    assert.equal(process.permission?.has('net'),false)
    assert.equal(process.permission.has('fs.write'),false)
    let external = 0, clock = 10000
    t.mock.method(globalThis,'fetch',()=>{ external++; throw new Error('Unexpected fetch') })
    t.mock.method(performance,'now',()=>clock)
    t.mock.method(Date,'now',()=>Date.UTC(2026,11,20,15)+clock)
    const {app,binary} = await unpackAPK(new Uint8Array(await readFile(path)))
    assert.equal(app.bundle,bundle)
    const resources = {density:display.dpi,dark:false,strings:new Map()}
    const dex = dexProgram(binary,resources)
    const signature = ()=>{
      const digest = createHash('sha256')
      for (const file of dex) digest.update(file)
      return digest.digest('hex')
    }
    assert.equal(signature(),code)
    const {strings,resourceNames,resourceValues,resourceConfiguration,density,dark,...verified} = resources
    Object.assign(app.android,verified)
    const profile = crypto.randomUUID(), notices = []
    const image = encode({width:16,height:24,data:new Uint8Array(16*24*4).fill(255),channels:4,depth:8})
    const thumb = name==='THUMB', list = thumb ? 'Backlog' : 'Watchlist'
    const status = thumb ? 'Playing' : 'Watching', initial = thumb ? 'Play' : 'Watch'
    const replacement = thumb ? 'Replay' : 'Stream'
    const note = replacement+' again tomorrow'
    const progress = thumb ? '50% · 1h' : 'Seen through S01E02'
    let saved
    for (const mode of ['install','offline','removed']) {
      const online = mode==='install'
      const prefs = await openDexPreferences(app,message=>notices.push(message),profile)
      if (online) assert.equal(prefs.snapshot,undefined)
      else assert.equal(hash(prefs.snapshot),saved)
      if (mode==='offline') assert.ok(Buffer.from(prefs.snapshot).includes(note))
      const queue = [], update = action=>queue.push(action), labels = [], requests = []
      let active = 0
      async function fetcher(path,init) {
        const packet = unpack(init.body)
        requests.push({path,packet})
        if (!online) throw new Error('Gateway disabled')
        active++
        await setImmediate()
        active--
        const url = new URL(packet.url), art = url.href===cover
        const bytes = art ? image : Buffer.from(JSON.stringify(response(url)))
        return new Response(pack({status:200,headers:{'content-type':art?'image/png':'application/json'}},bytes))
      }
      const guest = openDex(dex,app,{
        measure:(s,n)=>s.length*n/2,box(){},control(){},raster(){},label:s=>labels.push(s),
        operation(op,words,geometry,label,target) { if (op===12 && !target) labels.push(label) },
      },strings,{
        profile:'offline',update,fetcher,verifiedBaseConfig:resources.verifiedBaseConfig,
        issuers:publicIssuers(rootCertificates).map(v=>Buffer.from(v,'base64')),
      },prefs,{
        update,cooperativeIO:true,resourceNames,resourceValues,request:(_name,answer)=>answer(false),
        classResource:file=>readClassResource(binary,file),
        resourceFile:id=>readResourceFile(binary,resources,id),
        resourceFont:(id,index)=>readResourceFont(binary,resources,id,index),
        resourceXML:id=>readResourceXML(binary,resources,id),
        selectResources:(dpi,dark)=>refreshResources(binary,resources,dpi,dark),
      })
      async function drain() {
        for (let turn=0;turn<4096;turn++) {
          await setImmediate()
          if (guest.responsePending()) guest.continueResponse()
          else if (guest.slicedWork()) guest.wake()
          else if (queue.length) queue.shift()()
          else if (guest.wakeDelay()===1) {
            // A 1 ms timeout can still be in the future on a fixed clock.
            // The next render() delivers a pending touch hold.
            clock++
            if (!guest.wake() && !active) return
          }
          else if (!active) return
        }
        assert.fail('Guest work did not settle')
      }
      async function advance(frames=8) {
        for (let i=0;i<frames;i++) {
          clock += 55
          await drain()
          guest.frame(clock)
          labels.length = 0
          guest.render()
        }
        await drain()
      }
      const nodes = ()=>guest.accessibility().filter(n=>!n.disabled && n.actions)
      const buttons = ()=>nodes().filter(n=>n.actions&16)
      const button = label=>buttons().filter(n=>n.label===label).sort((a,b)=>b.width-a.width)[0]
      function visible(label) {
        assert.ok(labels.includes(label),'Expected '+label+' during '+mode+' in '+labels.join(' | '))
      }
      async function point(x,y,hold=false) {
        assert.ok(guest.pointer(0,x,y))
        if (hold) await advance(12)
        clock += 32
        assert.ok(guest.pointer(1,x,y))
        await advance()
      }
      async function press(target,hold=false) {
        const node = typeof target==='string' ? button(target) : target
        assert.ok(node,'Missing '+target+' during '+mode+' in '+labels.join(' | '))
        await point(node.x+node.width/2,node.y+node.height/2,hold)
      }
      async function scroll(distance) {
        // Drag away from the switches and the progress slider. Pause
        // before lifting so the scroll doesn't turn into a fling.
        const x = 2000, y = 1380
        assert.ok(guest.pointer(0,x,y))
        for (let i=1;i<=8;i++) {
          clock += 30
          assert.ok(guest.pointer(2,x,y-distance*i/8))
          await advance(1)
        }
        clock += 160
        assert.ok(guest.pointer(1,x,y-distance))
        await advance()
      }
      async function type(value,caret=value.length) {
        const {id} = guest.editor()
        assert.ok(guest.edit(value,caret,caret,id))
        await advance()
        assert.equal(guest.editor().value,value)
      }
      async function hide() {
        assert.ok(guest.hideEditor(guest.editor().id))
        guest.keyboardHeight(0)
        await advance()
      }
      async function editNote() {
        await press('Notes')
        assert.ok(guest.editor().multiline)
        assert.ok(guest.keyboardHeight(480))
        await advance()
        const draft = initial+' again tomorrow'
        await type(draft)
        const field = button(draft)
        assert.ok(field)
        // Press inside the first word, then replace only the range
        // reported by the APK's own InputConnection.
        await point(field.x+80,field.y+50,true)
        const {start,end,value} = guest.editor()
        assert.deepEqual([start,end],[0,initial.length])
        assert.equal(value.slice(start,end),initial)
        await type(value.slice(0,start)+replacement+value.slice(end),start+replacement.length)
        await advance(6) // Give the guest's 600 ms delayed Room update time to run.
        await hide()
        visible(note)
      }
      async function couchNight() {
        await press('Planner Planner')
        if (mode==='removed') {
          visible('A free evening')
          assert.ok(!labels.includes('No spoilers'))
          return
        }
        if (online) {
          await press('Plan a night')
          await press(title)
          await press('Tonight 8pm')
          await press('Longer')
          // The APK's switches lack labels. Turn off the top switch
          // (reminder) and leave the calendar switch off.
          const switches = buttons().filter(n=>!n.label).sort((a,b)=>a.y-b.y)
          assert.equal(switches.length,2)
          await press(switches[0])
          await press(buttons().find(n=>n.role==='android.widget.EditText'))
          await type('No spoilers')
          await hide()
          await press('Plan it')
          await press('Mark done')
        }
        visible('One couch night.')
        visible(title)
        visible('No spoilers')
        assert.ok(button('Done'))
        assert.ok(labels.some(label=>/^8:00\s*PM\s*–\s*9:15\s*PM$/.test(label)),labels.join(' | '))
        if (!online) {
          await press('Delete')
          visible('A free evening')
        }
      }
      try {
        guest.connectivity(online,online)
        guest.configure(display,false)
        await advance()
        if (online) {
          if (thumb) await press('Skip')
          visible(title)
          assert.ok(!labels.includes(summary))
          await press('Details')
          visible(thumb ? 'Plan a Session' : 'Plan it')
          await press('Add to '+list)
          await press('Want to '+initial)
          await press(status)
          await scroll(thumb ? 1280 : 990)
          visible(summary)
          if (thumb) {
            await press('PC')
            await press('+1h')
            await press(nodes().find(n=>n.role==='android.widget.SeekBar'))
            visible('50%')
          }
          await editNote()
          if (!thumb) {
            await scroll(720)
            await press(buttons().find(n=>n.label.startsWith('Not watched 2. Pacific dawn')))
            visible(progress)
            assert.ok(buttons().some(n=>n.label.startsWith('Watched 1. Above the Moon')))
          }
          const urls = requests.map(r=>r.packet.url)
          assert.ok(urls.includes(cover))
          assert.ok(urls.includes(thumb ? 'https://en.wikipedia.org/api/rest_v1/page/summary/'+game.wiki :
            'https://api.tvmaze.com/shows/'+series.id+'/episodes'))
          for (const {path,packet} of requests) {
            assert.equal(path,'/api/http')
            assert.equal(packet.method,'GET')
            assert.equal(packet.headers.authorization,undefined)
            assert.equal(packet.headers.cookie,undefined)
          }
        }
        if (!thumb) await couchNight()
        await press(list+' '+list)
        if (mode==='removed') {
          visible('Your '+list.toLowerCase()+' is empty')
          assert.ok(!labels.includes(title))
        } else {
          await press(status+' 1')
          visible(title)
          visible(progress)
          if (!online) {
            if (thumb) {
              await press('Browse Browse')
              await press(buttons().find(n=>n.role==='android.widget.EditText'))
              // Rule out an unfiltered list and an echo of the input.
              await type('No such expedition')
              assert.ok(!labels.includes(title))
              await type(title.slice(0,-2))
              await hide()
              visible(title)
              await press(buttons().find(n=>n.label.startsWith(title+' ')))
              visible(status)
              await scroll(1280)
              visible('50%')
              visible(note)
              await press('Back')
              await press('Backlog Backlog')
              if (button('Playing 1')) await press('Playing 1')
            } else {
              // This APK's Browse and full details always require TVmaze.
              // Its own Watchlist reads and filters Room rows offline.
              await press('Movies')
              assert.ok(!labels.includes(title))
              await press('Series')
              visible(title)
              visible(progress)
            }
            await press(buttons().find(n=>n.label.startsWith(title+' '+progress)),true)
            await press('Remove from '+list)
            visible('Your '+list.toLowerCase()+' is empty')
          }
        }
        if (!online) assert.equal(requests.length,0)
        assert.equal(external,0)
        assert.equal(guest.slicedWork(),false)
        assert.equal(guest.responsePending(),false)
        assert.ok(await prefs.flush())
        saved = hash(prefs.snapshot)
        t.diagnostic(mode+' · '+title+' · '+requests.length+' fixture GETs')
      } finally {
        guest.close()
        await prefs.dispose()
      }
    }
    assert.deepEqual(notices,[])
    assert.equal(signature(),code)
  })
}
