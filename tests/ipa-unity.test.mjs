import {test} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {readFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {appCatalog,attachCompanion,installedCatalog,library} from '../runtime/library.mjs'
import {supportedPlatforms} from '../runtime/platforms.mjs'
import {unpackIPA} from '../runtime/ios/package.mjs'

const revision='acd3195a'.repeat(8),bundle='example.studio.puzzle'
const ipa={id:'puzzle',engine:'IPA',bundle,version:'1.2.3',revision,hashes:{ipa:revision,executable:'other'},icon:'original.png'}
const web={id:'demo-play',engine:'Unity',bundle,version:'1.2.3',hashes:{'iOS-unsigned.ipa':revision},landscapeOnly:true}
const runtime=app=>library.runtime_for(app.engine,app.companion?.engine||'',false)

test('an exact IPA companion selects the published Unity player and keeps IPA identity and device restrictions',()=>{
  const item={...ipa}
  attachCompanion(item,[{...web,id:'invalid',platforms:['android']},web])
  assert.equal(runtime(item),'unity')
  assert.equal(item.companion.id,web.id)
  assert.equal(item.landscapeOnly,true)
  assert.deepEqual(supportedPlatforms(item),['ios'])
  assert.equal(item.id,ipa.id)
  assert.equal(item.revision,ipa.revision)
  assert.equal(item.icon,ipa.icon)
  assert.equal(library.library_label(item.engine,item.companion.engine),'IPA · Unity Web')
  assert.equal(library.runtime_for('IPA','Compose',true),'ios')
  attachCompanion(item,[web])
  attachCompanion(item,[])
  assert.equal(runtime(item),'ios')
  assert.deepEqual(item,ipa)
})

test('device ZIP matches require a device ZIP release and a verified archive hash',()=>{
  const item={...ipa,hashes:{appZip:revision}}
  const build={...web,hashes:{'iOS-unsigned.zip':revision}}
  assert.equal(runtime(attachCompanion(item,[build])),'unity')
  assert.equal(runtime(attachCompanion(item,[web])),'ios')
  assert.equal(runtime(attachCompanion({...ipa},[build])),'ios')
  assert.equal(runtime(attachCompanion({...item,hashes:{appZip:'different'}},[build])),'ios')
  assert.equal(runtime(attachCompanion(item,[{...web,hashes:{'iOS-Simulator.zip':revision}}])),'ios')
})

test('removing or replacing the web build restores the native orientation preference',()=>{
  for(const landscapeOnly of [false,true]){
    const item={...ipa,landscapeOnly}
    attachCompanion(item,[{...web,landscapeOnly:!landscapeOnly}])
    assert.equal(item.landscapeOnly,!landscapeOnly)
    const {landscapeOnly:unused,...unspecified}=web
    attachCompanion(item,[unspecified])
    assert.equal(item.landscapeOnly,landscapeOnly)
    attachCompanion(item,[])
    assert.deepEqual(item,{...ipa,landscapeOnly})
  }
})

test('the web product, bundle, platform, launch path and full archive digest must agree',()=>{
  for(const change of [
    {id:'../demo'}, {id:''}, {id:'bad%2fpath'}, {id:42}, {id:'x'.repeat(65)}, {platforms:['android']},
    {engine:'Compose'}, {engine:'Swift'}, {bundle:'wrong'}, {bundle:undefined},
    {hashes:{'Android.apk':revision}}, {hashes:{'iOS-Simulator.zip':revision}},
    {hashes:{'iOS-unsigned.ipa':revision.slice(0,-1)+'0'}}, {hashes:{}},
  ]) {
    const item={...ipa,companion:{id:web.id,engine:'Unity'}}
    attachCompanion(item,[{...web,...change}])
    assert.equal(runtime(item),'ios',JSON.stringify(change))
    assert.equal(item.companion,undefined)
  }
  for(const invalid of ['',undefined,revision.slice(0,62),'g'.repeat(64)]) {
    const item={...ipa,revision:invalid,hashes:{ipa:invalid}}
    attachCompanion(item,[{...web,hashes:{'iOS-unsigned.ipa':invalid}}])
    assert.equal(runtime(item),'ios')
  }
  assert.equal(runtime(attachCompanion({...ipa,hashes:{ipa:'other'}},[web])),'ios')
  assert.equal(runtime(attachCompanion({...ipa,bundle:''},[{...web,bundle:''}])),'ios')
})

test('browser-local and server-installed IPAs resolve an exact release after a reload with a public id collision',()=>{
  const store={getItem:()=>null,setItem(){}}
  for(const local of [false,true]){
    const installed=installedCatalog([{...web,id:'puzzle'}],local?[]:[{...ipa}],[])
    const requested=local?'local-ios-test':'ios-puzzle'
    const query=new URLSearchParams({app:requested,device:'pixel-7'})
    const imported=local?[{...ipa,id:requested,local:true}]:[]
    const state=appCatalog.open(store,query,{builds:installed},imported,appCatalog.initialDevice(store,query))
    assert.equal(state.app.id,requested)
    assert.equal(state.device.os,'ios')
    assert.equal(state.app.companion?.id,'puzzle')
    assert.equal(appCatalog.runtime(state.app,state.device,state.installed),'unity')
    if(!local)assert.equal(state.app.programId,'puzzle')
    assert.equal(installed[0].engine,'Unity')
  }
})

for(const [id,file] of [
  ['tangle','big-tangle/BigTangle-iOS-unsigned.ipa'],
  ['bumbershooter','bumbershooter/Bumbershooter-iOS-unsigned.ipa'],
  ['tabby','tabby/GizmosNightShift-iOS-unsigned.ipa'],
  ['ebbfall','ebbfall/ebbfall-1.0.1-ios-unsigned.ipa'],
  ['hills','the-hills-are-snoring/The-Hills-Are-Snoring-iOS-unsigned.ipa'],
  ['claw','claw-and-effect/Claw-And-Effect-iOS-unsigned.ipa'],
  ['windwick','windwick/Windwick-iOS-unsigned.zip'],
  ['fizzlift','fizzlift/Fizzlift-iOS-unsigned.zip'],
]){
  const archive='.work/'+file,manifest='public/builds/'+id+'/manifest.json'
  const zip=file.endsWith('.zip')
  test(id+' · unmodified iOS device release selects its matching prepared web player',
    {skip:existsSync(archive)&&existsSync(manifest)?false:'Run npm run games -- '+id},async()=>{
      const bytes=await readFile(archive)
      const hash=()=>createHash('sha256').update(bytes).digest('hex')
      const release=JSON.parse(await readFile(manifest,'utf8'))
      assert.equal(hash(),release.hashes[zip?'iOS-unsigned.zip':'iOS-unsigned.ipa'])
      const {app}=await unpackIPA(bytes,await readFile('public/lzfse.wasm'),zip?'APP':'IPA')
      assert.equal(runtime(attachCompanion(app,[release])),'unity')
      assert.equal(app.companion.id,id)
      assert.equal(app.landscapeOnly,release.landscapeOnly)
      assert.equal(app.revision,hash())
      assert.equal(app.hashes[zip?'appZip':'ipa'],hash())
    })
}
