import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { setImmediate, setTimeout } from 'node:timers/promises'
import { rootCertificates } from 'node:tls'
import test from 'node:test'
import jpeg from 'jpeg-js'
import { openDex } from '../runtime/android/dex.mjs'
import { publicIssuers } from '../runtime/android/issuers.mjs'
import { dexProgram, readClassResource, readResourceFile, readResourceFont, readResourceXML,
  refreshResources, unpackAPK } from '../runtime/android/package.mjs'
import { byId, metrics } from '../runtime/devices.mjs'
import { pack, unpack } from '../runtime/http-protocol.mjs'

// These pinned debug builds provide their original OkHttp, Okio, Kotlin,
// Coil, interceptors, caches, callbacks and UI. No APK is distributed here.
// Run under node --permission with read access to this file, package.json,
// node_modules, runtime, web and the APKs selected by the variables below.
const fixtures = [
  ['THUMB','com.nearbycoder.thumbpotato','8b04d77f5018e03e3d31e6f4228fdc639566d55d78ea2b45416adb8de8b379c4',35],
  ['COUCH','com.nearbycoder.couchpotato','593a9ac9e774159c9252ecbe905d3f4afb23537e9f35d47edd9539295bd18870',76],
]
const display = metrics(byId.get('pixel-7'))
const title = 'Orbit 79625'
const art = 'https://covers.example.test/79625.jpg'
const appId = 424243

function imageFixture(quality,width=320,height=480) {
  let seed = 456
  const data = Uint8Array.from({length:width*height*4},(_,i) =>
    i%4===3 ? 255 : (seed=(Math.imul(seed,1664525)+1013904223)>>>0)>>>24)
  const jpegBytes = jpeg.encode({width,height,data},quality).data
  assert.ok(jpegBytes.length > 65536 && jpegBytes.length < 200*1024)
  const decoded = jpeg.decode(jpegBytes,{useTArray:true,maxMemoryUsageInMB:32,maxResolutionInMP:1,tolerantDecoding:false})
  return {width,height,jpegBytes,pixels:Buffer.from(decoded.data)}
}
function catalog(url) {
  const host = url.hostname
  if (host==='api.tvmaze.com') return [{id:100,show:{name:title+' series',id:101,image:{original:art}}}]
  if (host==='itunes.apple.com') return {feed:{entry:[{
    'im:name':{label:title+' premiere'},'im:image':[{label:art}],id:{attributes:{'im:id':'8675309'}},
  }]}}
  if (host==='store.steampowered.com') return {}
  if (host==='www.cheapshark.com') return [{
    title:title+' sale',storeID:'1',steamAppID:String(appId),normalPrice:'30',salePrice:'20',savings:'33',
  }]
  if (host==='nearbycoder.github.io' && url.pathname.includes('/thumb-potato/')) return [{
    id:'Q75101', name:title+' '+url.pathname.split('/').at(-1).split('.')[0],
    date:new Date(Date.now()-86400000).toISOString().slice(0,10),datePrecision:'day',
    cover:art,platforms:['switch','ps5','pc'],
  }]
  return []
}

// One populated day in the APK's multi-day schedule, plus a full movie
// feed. Keep the real nesting and HTML summaries for its Kotlin decoders.
// A smaller day can finish reading in one worker turn, covering only the
// main looper's continuations.
function schedule(airdate) {
  return Array.from({length:252},(_,i)=>{
    const id = 20000+i, name = title+' #'+i
    const href = 'https://studio.example.test/shows/'+id
    const image = {medium:art,original:art}
    const show = {
      id, name, url:href, language:'English', type:'Scripted', genres:['Drama','Nature'],
      status:'Running', runtime:52, averageRuntime:51, premiered:'2020-03-07', ended:null,
      schedule:{time:'20:00',days:['Saturday','Sunday']},
      rating:{average:7.8}, weight:54, externals:{tvrage:null,thetvdb:id,imdb:'tt'+id},
      network:null, webChannel:{id:1,name:'Netflix',country:null}, image,
      summary:'<p>Friends compare notes on the wildlife they spotted in the forest during a long walk along the lakeshore.</p>'.repeat(12),
      _links:{self:{href},previousepisode:{href:href+'/7',name:'A long journey'},nextepisode:{href:href+'/8',name:'The last trip'}},
    }
    return {
      id:id+1000, url:href+'/8', name:'The last trip', season:2, number:8, type:'regular',
      airdate, airtime:'20:00', airstamp:airdate+'T23:00:00+00:00', runtime:51, image,
      summary:'<p>A surprise rainstorm forces the group to change their plans for the weekend.</p>'.repeat(3),
      _links:{self:{href:href+'/8'},show:{href,name}},
      _embedded:{show},
    }
  })
}
function movieFeed() {
  return {feed:{entry:Array.from({length:50},(_,i)=>({
    'im:name':{label:title+' premiere '+i}, id:{attributes:{'im:id':String(3000000+i)}},
    'im:image':[40,80,120].map(height=>({label:art,attributes:{height:String(height)}})),
    'im:releaseDate':{label:'2026-12-01T00:00:00-08:00'}, category:{attributes:{label:'Nature'}},
    summary:{label:'A year in the garden with friends and neighbors, from planting the first seeds to the autumn harvest. '.repeat(6)+i},
  }))}}
}

for (const [name,bundle,code,quality] of fixtures) {
  const variable = 'WEB_SIM_TEST_'+name+'_APK'
  const path = process.env[variable]
  test(bundle+' · original OkHttp callbacks, Coil provider and cover pixels through the Android gateway',{
    skip:path ? false : 'Set '+variable+' to the pinned debug APK',
    timeout:90000,
  },async t=>{
    assert.equal(process.permission?.has('net'),false,'Requires Node offline permissions')
    assert.equal(process.permission.has('fs.write'),false,'Use a read-only fixture')
    let external = 0
    t.mock.method(globalThis,'fetch',()=>{ external++; throw new Error('Unexpected fetch') })
    const {app,binary} = await unpackAPK(new Uint8Array(await readFile(path)))
    assert.equal(app.bundle,bundle)
    const resources = {density:display.dpi,dark:false,strings:new Map()}
    const dex = dexProgram(binary,resources)
    const hash = () => {
      const digest = createHash('sha256')
      for (const bytes of dex) digest.update(bytes)
      return digest.digest('hex')
    }
    assert.equal(hash(),code)
    const {strings,resourceNames,resourceValues,resourceConfiguration,density,dark,...verified} = resources
    Object.assign(app.android,verified)
    const hero = imageFixture(quality)
    let snapshot
    const launches = name==='COUCH' ? ['offline','disconnect','reload','online','catalog'] :
      ['offline','online','tablet','saved','removed']
    for (const mode of launches) {
      const cooperative = mode==='catalog'
      // With just the streaming schedule populated, Tonight paints
      // tablet-sized posters instead of the full-width hero carousel.
      const cover = cooperative ? imageFixture(quality,300,450) : hero
      const thumbTablet = name==='THUMB' && ['tablet','saved','removed'].includes(mode)
      const restore = mode==='saved' || mode==='removed'
      const online = mode==='online' || mode==='tablet' || cooperative
      const disconnect = mode==='disconnect' || mode==='reload'
      const panel = disconnect || thumbTablet || cooperative ? metrics(byId.get('pixel-tablet')) : display
      if (mode==='reload' || restore) assert.ok(snapshot?.length)
      const preferences = disconnect || thumbTablet ? {
        snapshot, save(data) { snapshot = data.slice() }, invalid() { assert.fail('Invalid cold restore') },
      } : undefined
      const queue = [], update = action => queue.push(action)
      const requests = [], services = [], labels = []
      const written = new Set(), drawn = new Set()
      let inFlight = 0, peak = 0, stores = 0, blurred = false
      let scheduleBytes = 0, feeds = 0
      function payload(url) {
        if (cooperative && url.hostname==='api.tvmaze.com') {
          if (scheduleBytes || !url.pathname.endsWith('/web')) return Buffer.from('[]')
          const bytes = Buffer.from(JSON.stringify(schedule(url.searchParams.get('date'))))
          scheduleBytes = bytes.length
          return bytes
        }
        if (cooperative && url.hostname==='itunes.apple.com') {
          feeds++
          return Buffer.from(JSON.stringify(movieFeed()))
        }
        // Put the switch record after the old transport cap. The app has
        // to read, encode and write the whole catalog before parsing it.
        const padded = url.pathname.endsWith('/switch.json')
        return Buffer.from(JSON.stringify(catalog(url)).padStart(padded ? 164098 : 0))
      }
      async function fetcher(path,init) {
        const packet = unpack(init.body)
        const url = new URL(packet.url)
        requests.push({path,init,packet,url})
        peak = Math.max(peak,++inFlight)
        await setImmediate()
        inFlight--
        const image = url.href === art
        const body = image ? cover.jpegBytes : payload(url)
        return new Response(pack({status:200,cookies:['unused=ignored; Secure; Path=/'],
          headers:{'content-type':image ? 'image/jpeg':'application/json; charset=utf-8'}},body))
      }
      const guest = openDex(dex,app,{
        measure:(s,n)=>s.length*n/2, box(){}, control(){}, label:s=>labels.push(s),
        operation(op,words,geometry,label,target) {
          if (op===12 && !target) labels.push(label)
          if (op===28 && geometry[3]>0 && (words[2]&2)) blurred = true
          if (op===20 && !target && written.has(words[8]) && words[9] && words[13]!==1 &&
            geometry[6]>geometry[4] && geometry[7]>geometry[5]) drawn.add(words[8])
        },
        raster(action,id,x,y,w,h,rgba) {
          if (action===2) written.delete(id)
          if (action===5 && !x && !y && w===cover.width && h===cover.height &&
              cover.pixels.equals(rgba)) written.add(id)
          if (action===4) throw new Error('Unexpected bitmap readback')
        },
      },strings,{
        profile:'offline',update,fetcher,verifiedBaseConfig:resources.verifiedBaseConfig,
        issuers:publicIssuers(rootCertificates).map(v=>Buffer.from(v,'base64')),
        store:{async load(){stores++;return {cookies:[]}},async save(){stores++}},
      },preferences,{
        update,cooperativeIO:cooperative,resourceNames,resourceValues,request:(_name,answer)=>answer(false),
        classResource:path=>{
          if (path.startsWith('META-INF/services/')) services.push(path)
          return readClassResource(binary,path)
        },
        resourceFile:id=>readResourceFile(binary,resources,id),
        resourceFont:(id,index)=>readResourceFont(binary,resources,id,index),
        resourceXML:id=>readResourceXML(binary,resources,id),
        selectResources:(dpi,dark)=>refreshResources(binary,resources,dpi,dark),
      })
      try {
        const initialNetwork = online || disconnect
        guest.connectivity(initialNetwork,initialNetwork)
        guest.configure(panel,false)
        if (disconnect) {
          // The browser paints once, then publishes the real device state
          // from ready() before any queued request reaches the gateway.
          guest.render()
          guest.connectivity(false,false)
          guest.configure(panel,false)
          guest.render()
        }
        let clock = performance.now()
        async function frame() {
          await setImmediate()
          for (const action of queue.splice(0,32)) action()
          if (guest.wakeDelay()===1) guest.wake()
          guest.frame(clock+=45)
          labels.length = 0
          guest.render()
        }
        if (name==='THUMB' && !restore) {
          for (let i=0;i<6;i++) await frame()
          const skip = guest.accessibility().find(n=>n.label==='Skip' && n.actions && !n.disabled)
          assert.ok(skip)
          for (const phase of [0,1]) guest.pointer(phase,skip.x+skip.width/2,skip.y+skip.height/2)
        }
        if (cooperative) {
          // A held continuation owns the VM until the callback returns.
          // Queued gateway replies then wait for the guest's worker slices.
          let resumes = 0, deferred = 0
          function pulse() {
            clock = Math.max(clock+45,performance.now())
            guest.frame(clock)
          }
          async function drain() {
            for (let turn=0;turn<4096;turn++) {
              await setImmediate()
              if (guest.responsePending()) {
                resumes++
                guest.continueResponse()
              } else if (guest.slicedWork()) {
                if (queue.length) deferred++
                guest.wake()
              } else if (queue.length) queue.shift()()
              else if (guest.wakeDelay()===1) guest.wake()
              else if (!inFlight) return
              if (!guest.responsePending() && guest.frameDelay()===1) pulse()
            }
            assert.fail('Cooperative HTTP queue did not drain')
          }
          await drain()
          // Compose schedules Coil on its first draw. Let the decoded
          // posters fade in on subsequent frames with the same gating.
          for (let i=0; i<10 && !drawn.size; i++) {
            pulse()
            labels.length = 0
            guest.render()
            await drain()
          }
          assert.equal(guest.responsePending(),false)
          assert.equal(guest.slicedWork(),false)
          assert.equal(queue.length,0)
          assert.equal(inFlight,0)
          assert.ok(resumes>1,'No main-looper response yielded')
          assert.ok(deferred>0,'No worker yielded with a reply queued')
          assert.ok(peak>1 && feeds>0 && scheduleBytes>640*1024,'Missing overlapping catalog requests')
          assert.ok(labels.includes('New on streaming') && labels.includes(title+' #0'),
            'The populated schedule did not reach Tonight')
          t.diagnostic(scheduleBytes+' schedule bytes, '+resumes+' continuations, '+deferred+' worker turns with replies queued')
        } else {
          for (let i=0;i<160;i++) {
            await frame()
            if (i>=10 && !queue.length && !inFlight && (!online || drawn.size)) break
            await setTimeout(8)
          }
        }
        const fetchedRecord = labels.includes(title+' switch')
        if (thumbTablet) {
          // The database publishes changes through the APK's own Room
          // observers. A new VM alone could conceal a missing invalidation.
          async function onScreen(label) {
            for (let i=0; i<50 && !labels.includes(label); i++) {
              await setTimeout(4)
              await frame()
            }
            assert.ok(labels.includes(label), 'Missing live label '+label+' during '+mode)
          }
          const targets=()=>guest.accessibility().filter(n=>(n.actions&16) && !n.disabled)
          async function settle() {
            for (let i=0; i<8; i++) await frame()
          }
          async function tap(target, expected) {
            const button=typeof target==='string'
              ? targets().filter(n=>n.label===target).sort((a,b)=>b.width-a.width)[0] : target
            assert.ok(button,'Missing enabled '+target)
            for (const phase of [0,1]) {
              assert.ok(guest.pointer(phase,button.x+button.width/2,button.y+button.height/2))
            }
            await settle()
            if (expected) await onScreen(expected)
          }
          async function resume(expected) {
            guest.suspend(true)
            await setImmediate()
            guest.suspend(false)
            await settle()
            await onScreen(expected)
          }
          async function planSession() {
            await tap('Planner Planner','A free evening')
            await tap('Plan a Session','Saturday 2 PM')
            await tap(title+' switch')
            await tap('Saturday 2 PM')
            await tap('PC')
            // The APK exposes the reminder and calendar switches as two
            // unlabelled actions in that order. Leave both turned off.
            const toggles=targets().filter(n=>!n.label).sort((a,b)=>a.y-b.y)
            assert.equal(toggles.length,2)
            await tap(toggles[0])
            await tap(targets().find(n=>n.role==='android.widget.EditText'))
            const edit=guest.editor(), note='Co-op after lunch'
            assert.ok(edit?.id)
            assert.ok(guest.keyboardHeight(482))
            await settle()
            assert.ok(guest.edit(note,note.length,note.length,edit.id))
            await settle()
            assert.ok(guest.hideEditor(edit.id))
            guest.keyboardHeight(0)
            await settle()
            await tap('Plan Session','One play session.')
            assert.ok(labels.includes(title+' switch') && labels.includes('PC') && labels.includes(note))
            assert.ok(labels.some(text=>/^Saturday, /.test(text)))
            assert.ok(labels.some(text=>/^2:00\s*PM\s*–\s*3:00\s*PM$/.test(text)))
            assert.ok(!labels.includes('A free evening'))
            await tap('Delete','A free evening')
            assert.ok(!labels.includes(note) && !labels.includes('One play session.'))
            await tap('Tonight Tonight','In Backlog')
            t.diagnostic('Planner published the saved session, then its deletion, without restarting')
          }
          if (mode==='tablet') {
            await tap('Add to Backlog','In Backlog')
            await tap('Backlog Backlog','in backlog')
            assert.ok(labels.includes('1') && labels.includes(title+' switch'))
            await resume('in backlog')
            assert.ok(labels.includes('1') && labels.includes(title+' switch'))
            await tap('Tonight Tonight','In Backlog')
            t.diagnostic('Thumb Pixel Tablet · Room insert reached both tabs across pause and resume')
            await planSession()
          } else if (mode==='saved') {
            await onScreen('In Backlog')
            await tap('In Backlog','Add to Backlog')
            await tap('Backlog Backlog','Your backlog is empty')
            await resume('Your backlog is empty')
            await tap('Tonight Tonight','Add to Backlog')
            t.diagnostic('Restored game · both tabs reflect Room deletion before and after resume')
          } else {
            await onScreen('Add to Backlog')
            await tap('Backlog Backlog','Your backlog is empty')
            t.diagnostic('A second cold launch confirms the game stayed removed')
          }
        }
        assert.equal(external,0)
        assert.equal(stores,0,'NO_COOKIES must not access the URLConnection jar')
        if (!online) {
          assert.equal(requests.length,0)
          assert.equal(drawn.size,0)
          if (!restore) assert.ok(!labels.some(label=>label.includes(title)))
          if (disconnect) {
            assert.ok(labels.includes('Retry') && labels.includes('Moods'),mode)
            assert.equal(queue.length,0)
            if (mode==='reload') t.diagnostic('Pixel Tablet cold launch and restore reached Retry after losing connectivity before the first GET')
          }
          continue
        }
        for (const {path,init,packet,url} of requests) {
          assert.equal(path,'/api/http')
          assert.equal(init.credentials,'omit')
          assert.equal(init.mode,'same-origin')
          assert.equal(init.redirect,'error')
          assert.equal(packet.method,'GET')
          assert.equal(url.protocol,'https:')
          assert.equal(packet.headers.cookie,undefined)
          assert.equal(packet.headers.authorization,undefined)
        }
        assert.ok(peak>0 && peak<=4)
        assert.ok(requests.some(({packet})=>packet.headers.accept==='application/json' &&
          packet.headers['user-agent']?.includes('Potato/1.0')))
        // The first response's ID and cover URL must become later guest
        // requests. Only a guest callback can produce either packet.
        if (name==='THUMB') {
          assert.ok(requests.some(({url})=>url.hostname==='api.steampowered.com' &&
            JSON.parse(url.searchParams.get('input_json'))?.ids.some(id=>id.appid===appId)))
          assert.ok(fetchedRecord,'No record from the large catalog reached the guest UI')
        }
        assert.ok(requests.some(({url})=>url.href===art))
        assert.ok(services.includes('META-INF/services/coil3.util.FetcherServiceLoaderTarget'))
        assert.ok(labels.some(label=>label.includes(title)))
        if (!cooperative) assert.ok(blurred)
        assert.ok(drawn.size,'No decoded gateway image reached a visible guest Canvas draw')
        t.diagnostic(requests.length+' local GETs, peak '+peak+', '+cover.jpegBytes.length+' JPEG bytes')
      } finally { guest.close() }
    }
    assert.equal(hash(),code)
  })
}
