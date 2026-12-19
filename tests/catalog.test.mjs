import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises'
import {execFileSync} from 'node:child_process'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {byId,deviceRules} from '../runtime/devices.mjs'
import {appCatalog,installedCatalog,ipaDestination,library,mergePackages,publishPackage,rememberLibrary,samePackage,sourceLink,visibleBuilds} from '../runtime/library.mjs'
import makeSystem from '../runtime/wasm/system.mjs'

test('the sandbox catalog discovers arbitrary supported build directories, preserving platform boundaries',async t=>{
  const root=await mkdtemp(join(tmpdir(),'web-sim-gallery-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const write=async(id,engine,extra={},store='public/builds')=>{
    const path=join(root,store,id)
    await mkdir(path,{recursive:true})
    await writeFile(join(path,'manifest.json'),engine?JSON.stringify({engine,id,title:'Sample',...extra}):'{')
  }
  const read=()=>JSON.parse(execFileSync(process.execPath,['--input-type=module','-e',
    'import {installedBuilds} from '+JSON.stringify(new URL('../runtime/install.mjs',import.meta.url).href)+
    '; console.log(JSON.stringify(await installedBuilds()))'],{cwd:root,encoding:'utf8'}))
  assert.deepEqual(read(),[])
  await write('sample-ios','Swift')
  await write('app-2026','Compose')
  await write('sample-game','Unity',{platforms:['ios']})
  await write('wrong-os','Swift',{platforms:['android']})
  await write('wrong-id','Unity',{id:'sample-ios'})
  await write('sample-ipa','IPA',{},'.work/ios-apps')
  await write('apk-demo','APK',{},'.work/android-apps')
  await write('apk-blocked','Unity')
  await write('unsupported','Unknown')
  await write('sample-native','IPA')
  await write('bad-place','Compose',{},'.work/ios-apps')
  await write('home','Unity')
  await write('unfinished',null)
  await write('system','Swift')
  await write('.import-temp','Unity')
  const rows=read()
  assert.deepEqual(rows.map(a=>a.id),['app-2026','sample-game','sample-ios','sample-ipa','apk-demo'])
  assert.ok(rows.every(a=>a.title==='Sample'))
  await write('book','IPA',{bundle:'example.reader',programId:'ignored'},'.work/ios-apps')
  assert.equal(read().find(a=>a.id==='book').programId,undefined)
  await write('book','Compose')
  const other=read()
  assert.equal(other.find(a=>a.id==='book').engine,'Compose')
  assert.deepEqual(other.find(a=>a.id==='ios-book'),{id:'ios-book',title:'Sample',engine:'IPA',bundle:'example.reader',programId:'book'})
})

test('installed and pinned builds load independently of other tabs and use only web source links',()=>{
  for(const type of ['IPA','APK'])assert.ok(library.show_build(type,true,false,false))
  for(const type of ['Compose','Swift','Unity']) {
    assert.equal(library.show_build(type,true,false,false),false)
    assert.equal(library.show_build(type,false,false,false),true)
    assert.equal(library.show_build(type,true,false,true),true)
  }
  assert.ok(library.needs_ipa_prefix('sample-game',true))
  assert.ok(library.needs_ipa_prefix('apk-123',false))
  for(const id of ['example','traffic','thumb','math','reading','mitts'])assert.equal(library.needs_ipa_prefix(id,false),false)
  assert.equal(library.install_action(false,true,false),'add')
  assert.equal(library.install_action(true,false,true),'keep')
  assert.equal(library.install_action(true,true,true),'leave')
  assert.equal(library.install_action(true,true,false),'replace')
  for(const input of ['','Local Swift source','file:///example','not a source','https://example@example.com'])assert.equal(sourceLink(input),undefined)
  assert.equal(sourceLink('https://example.org/project'),'https://example.org/project')
})

test('status indicators track visible Swift and Compose tasks, wall clock and cached frames',()=>{
  const oil=makeSystem()
  for(const [index,engine] of ['swift','compose','apk','ios','unity','android'].entries()){
    const id=index+1
    const ticket=oil.open_task(id,engine)
    assert.equal(oil.indicator_delay(true,51000),0)
    oil.finish_loading(id,ticket,true)
    const decorated=index<2
    assert.equal(oil.indicator_delay(true,51000),decorated?9000:0)
    assert.equal(oil.indicator_delay(false,0),0)
    assert.equal(oil.capture_layer(id),decorated?'compose':'guest')
    assert.equal(oil.capture_layer(id),decorated?'reuse':'guest')
    oil.invalidate_capture(id)
    assert.equal(oil.capture_layer(id),decorated?'compose':'guest')
    oil.task_focus(id,false)
    assert.equal(oil.capture_layer(id),'guest')
    assert.equal(oil.indicator_delay(true,1000),0)
    oil.close_task(id)
  }
})

test('new sandbox builds appear once in existing profiles and previous choices survive a partial refresh',()=>{
  const keys=new Map([['web-sim.installed','["old","offline"]']])
  const store={getItem:key=>keys.get(key)??null,setItem:(key,value)=>keys.set(key,value)}
  const old={engine:'Unity',id:'old'},fresh={engine:'Swift',id:'source'},offline={engine:'Compose',id:'offline'}
  const imported={engine:'APK',id:'apk-demo'}
  assert.deepEqual(visibleBuilds(store,[old,fresh]),[old,fresh])
  assert.deepEqual(visibleBuilds(store,[old,fresh,offline]),[old,fresh,offline])
  rememberLibrary(store,[old],[old,fresh,imported])
  assert.deepEqual(visibleBuilds(store,[fresh,old,imported,offline]),[old,imported,offline])
  assert.deepEqual(visibleBuilds(store,[fresh,old],'source'),[fresh,old])
  keys.set('web-sim.installed','{')
  assert.deepEqual(visibleBuilds(store,[old,fresh]),[old,fresh])
})

test('a local and server copy of one archive have one launcher entry without losing a local deep link',()=>{
  const app={engine:'IPA',bundle:'sample.test',id:'sample',revision:'archive',hashes:{program:'a',resources:'json'}}
  const local={...app,id:'local-ios-123'}
  const other={...local,id:'local-ios-456',revision:'updated'}
  assert.deepEqual(mergePackages([app],[local,other]),[app,other])
  assert.deepEqual(mergePackages([app],[local,other],local.id),[local,other])
  assert.deepEqual(mergePackages([app],[local,other],app.id),[app,other])
  for(const change of [{engine:'APK'},{bundle:'other.test'},{revision:''},{hashes:{program:'b',resources:'json'}},
      {hashes:{program:'a',resources:'other'}}])assert.equal(samePackage(app,{...app,...change}),false)
  const apk={engine:'APK',bundle:'example',id:'apk-1',revision:'apk'}
  assert.deepEqual(mergePackages([apk],[{...apk,local:true}]),[apk])
  assert.equal(samePackage({engine:'IPA'},{engine:'IPA'}),false)
  assert.equal(samePackage({...app,engine:'Swift'},{...app,engine:'Swift'}),false)
})


test('replacing a running build retires its old identity before publishing the new package',()=>{
  const old={id:'sample',bundle:'org.example',engine:'IPA',revision:'1',programId:'old',local:true}
  const next={id:'sample',bundle:'org.example',engine:'IPA',revision:'2'}
  const available=[old],installed=[old]
  const calls=[]
  const retire=(app,leave)=>{
    calls.push([app,leave])
    assert.equal(available[0],old)
    assert.equal(installed[0],old)
    assert.equal(mergePackages(available,[],app.id)[0],old)
  }
  const kept=publishPackage(available,installed,{...old},old,retire)
  assert.equal(kept.installed,old)
  assert.equal(kept.retired,undefined)
  const replaced=publishPackage(available,installed,next,old,retire)
  assert.equal(replaced.installed,next)
  assert.equal(replaced.retired,old)
  assert.deepEqual(calls,[[old,true]])
  assert.equal(available[0],next)
  assert.equal(installed[0],next)
  assert.equal('local' in installed[0],false)
  const extra={...next,id:'extra',revision:'extra'}
  assert.equal(publishPackage(available,installed,extra,next,retire).installed,extra)
  assert.deepEqual(available,[next,extra])
  assert.deepEqual(installed,[next])
})

test('blocked session storage leaves the catalog readable',()=>{
  const denied={getItem(){throw new Error('blocked')},setItem(){throw new Error('blocked')}}
  const app={engine:'Swift',id:'demo'}
  assert.deepEqual(visibleBuilds(denied,[app]),[app])
  assert.doesNotThrow(()=>rememberLibrary(denied,[app],[app]))
})

test('IPA aliases reserve actual directories before allocating suffixes and keep reinstall destinations',()=>{
  const web=[{id:'sample',engine:'Swift'}]
  const ipa={id:'sample',engine:'IPA',bundle:'org.sample',revision:'abc123457'}
  const taken=['ios-sample','ios-sample-abc12345','ios-sample-abc12345-1'].map(id=>({...ipa,id,bundle:id}))
  const builds=installedCatalog(web,[ipa,...taken],[])
  const alias=builds.at(-1)
  assert.deepEqual(alias,{...ipa,id:'ios-sample-abc12345-2',programId:'sample'})
  assert.deepEqual(ipaDestination(ipa,builds),{id:alias.id,programId:'sample'})
  assert.deepEqual(ipaDestination(taken[1],builds),{id:taken[1].id,programId:taken[1].id})
  assert.equal(ipa.id,'sample')
  assert.equal(ipa.programId,undefined)
  const long='a'.repeat(55)+'-abc12345'
  const conflict={id:long,engine:'IPA',bundle:'other'}
  const dest=ipaDestination({...ipa,id:long},[conflict])
  assert.equal(dest.id,'a'.repeat(53)+'-abc12345-1')
  assert.equal(dest.id.length,64)
  assert.equal(dest.programId,dest.id)
})

test('deep links combine local builds with the remembered compatible panel and leave home idle',()=>{
  const values=new Map([['web-sim.last.ios','iphone-duo'],['web-sim.fold.iphone-duo','open']])
  const store={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)}
  const local={id:'reader',title:'Reader',engine:'IPA',local:true}
  function load(search,builds=[],imports=[local]) {
    const query=new URLSearchParams(search)
    const first=appCatalog.initialDevice(store,query)
    return appCatalog.open(store,query,{builds},imports,first)
  }
  const reader=load('app=reader&device=pixel-7&angle=74')
  assert.equal(reader.device.id,'iphone-duo')
  assert.equal(reader.app,local)
  assert.equal(reader.launch,true)
  assert.equal(deviceRules.unfolded(),true)
  assert.equal(deviceRules.angle(),74)
  assert.equal(appCatalog.runtime(reader.app,reader.device,reader.installed),'ios')
  load('app=reader&device=pixel-7&fold=closed')
  assert.equal(deviceRules.unfolded(),false)
  const idle=load('app=removed&device=unknown&fold='+'a'.repeat(70000))
  assert.equal(idle.launch,false)
  assert.equal(idle.device.id,'pixel-7')
  assert.equal(idle.app,local)
  const home=load('',[],[])
  assert.equal(home.launch,false)
  assert.equal(home.app.title,'Home')
  assert.deepEqual(home.apps,[])
})

test('select validates device changes atomically and resets reference routing only on a build change',()=>{
  const values=new Map([['web-sim.last.ios','iphone-duo'],['web-sim.fold.iphone-duo','open']])
  const store={getItem:key=>values.get(key)??null}
  const device=appCatalog.initialDevice(store,new URLSearchParams('device=galaxy-z-fold8&fold=open&angle=52&runtime=reference'))
  const apk={id:'game',title:'Game',engine:'APK'}, reader={id:'reader',title:'Reader',engine:'IPA'}
  const apps=[apk,reader],installed=['game']
  const select=(query,active=true,state='live')=>appCatalog.select(store,query,apps,apk,device,installed,active,state)
  assert.equal(appCatalog.runtime(apk,device,installed),'android')
  assert.throws(()=>select({app:'unknown'}),/Unknown app/)
  assert.throws(()=>select({device:'removed'}),/Unknown device/)
  assert.throws(()=>select({device:'iphone-duo'}),/requires Android/)
  assert.throws(()=>select({device:'pixel-7',fold:'open'}),/foldable/)
  assert.equal(deviceRules.angle(),52)
  assert.equal(deviceRules.reference(),true)
  assert.deepEqual(select({orientation:'portrait'}),{app:apk,device,moved:false,launch:false})
  assert.equal(deviceRules.angle(),52)
  assert.equal(select({},true,'error').launch,true)
  assert.equal(select({},false,'error').launch,false)
  assert.equal(select({app:apk.id}).launch,true)
  assert.equal(deviceRules.reference(),true)
  const next=select({app:reader.id})
  assert.equal(next.app,reader)
  assert.equal(next.device.id,'iphone-duo')
  assert.ok(next.moved && next.launch)
  assert.equal(deviceRules.reference(),false)
  assert.equal(deviceRules.unfolded(),true)
})

test('library install resolves only packaged apps, keeps app identity and reports the target platform',()=>{
  const values=new Map(), apps=[], device=byId.get('pixel-7')
  const store={getItem:key=>values.get(key),setItem:(key,value)=>values.set(key,value)}
  const ipa={id:'reader',title:'Reader',engine:'IPA'}, web={id:'site',engine:'Unity'}
  const builds=[web,ipa]
  assert.equal(appCatalog.release(builds,ipa.id),ipa)
  for (const id of ['site','missing']) assert.throws(()=>appCatalog.release(builds,id),/missing/)
  for(let i=0;i<2;i++) assert.equal(appCatalog.install(store,apps,builds,ipa,device),'Reader installed in the iOS library')
  assert.deepEqual(apps,[ipa])
  assert.deepEqual(JSON.parse(values.get('web-sim.installed')),['reader'])
})
