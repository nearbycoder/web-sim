import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import {Script} from 'node:vm'
import {build} from 'esbuild'
import {IDBFactory,IDBDatabase} from 'fake-indexeddb'
import {decode} from 'fast-png'
import {digest} from '../runtime/digest.mjs'
import {library} from '../runtime/library.mjs'
import {workers} from '../scripts/browser-options.mjs'
import {apkFixture} from './apk-fixture.mjs'
import {fixture,mipmap,adaptive,argb} from './apk-icon-fixture.mjs'

const bundle=async (entry,options={})=>new Script((await build({...workers,...options,
  entryPoints:[entry],write:false,logLevel:'silent'})).outputFiles[0].text)
const page=await bundle('web/packages.ts',{globalName:'api'})
const worker=await bundle('web/import-worker.mjs')
const sample=(color=0x80ff0000)=>fixture([[mipmap,'res/i.xml',65534,26]],{
  'res/i.xml':adaptive(argb(0xff0000ff),argb(color)),
})

// Run the actual bundled worker in an isolated realm. Only IndexedDB is
// shared with the page. Count all build transactions, including hidden reads.
async function browser(t) {
  const indexedDB=new IDBFactory(),network=[],access=[],jobs=[],databases=new Set()
  const transaction=IDBDatabase.prototype.transaction
  t.mock.method(IDBDatabase.prototype,'transaction',function(...args) {
    const tx=transaction.apply(this,args)
    databases.add(tx.db.name)
    if(tx.objectStoreNames.contains('builds'))access.push(tx.mode)
    return tx
  })
  const realm={indexedDB,crypto,TextEncoder,TextDecoder,atob,btoa,fetch:url=>{network.push(url);throw Error('unexpected fetch')}}
  let active=0,peak=0
  const hooks={}
  class Worker {
    constructor(url) {
      assert.equal(url,'/ui/import-worker.js')
      peak=Math.max(peak,++active)
    }
    postMessage(data) {
      const self={}
      let reply
      worker.runInNewContext({...realm,self,postMessage:(value,transfer)=>{reply=structuredClone(value,{transfer})}})
      if(data.iconFor)jobs.push(data)
      self.onmessage({data}).then(async()=>{
        await hooks.beforeReply?.(reply)
        this.onmessage({data:reply})
      }).catch(error=>this.onerror(error))
    }
    terminate(){active--}
  }
  const context={...realm,Worker,window:{setTimeout},clearTimeout}
  page.runInNewContext(context)
  const {packages,installFile,refreshPackageIcons:refresh}=context.api
  await packages()
  const db=await new Promise((resolve,reject)=>{
    const req=indexedDB.open(library.db_name())
    req.onsuccess=()=>resolve(req.result)
    req.onerror=()=>reject(req.error)
  })
  t.after(()=>{
    db.close()
    assert.deepEqual([...databases],[library.db_name()])
    assert.deepEqual(network,[])
    assert.equal(active,0)
    assert.ok(peak<=1)
  })
  function row(name,id,...update) {
    return new Promise((resolve,reject)=>{
      const tx=db.transaction(name,update.length?'readwrite':'readonly'),s=tx.objectStore(name)
      const request=!update.length?s.get(id):update[0]?s.put(update[0],id):s.delete(id)
      tx.oncomplete=()=>resolve(request.result)
      tx.onabort=()=>reject(tx.error)
    })
  }
  const install=bytes=>installFile(new File([bytes],'Original.apk'),[])
  return {packages,install,refresh,row,access,jobs,hooks}
}

function legacy(app,icon=library.default_icon()) {
  const old={...app,icon}
  delete old.apkIconVersion
  return old
}

test('old fallback and thumbnail migrate once in the background, preserving identity and original build bytes',async t=>{
  const {packages,install,refresh,row,access,jobs,hooks}=await browser(t)
  const first=await install(sample()),second=await install(sample(0xff00bb44))
  const img=decode(Buffer.from(first.icon.split(',')[1],'base64'))
  assert.deepEqual([img.width,img.height,...img.data.slice(0,4)],[288,288,128,0,127,255])
  const a=legacy(first),b=legacy(second,first.icon)
  const unchanged={...await row('builds',first.id),app:a}
  await row('builds',a.id,unchanged)
  await row('catalog',a.id,a)
  await row('catalog',b.id,b)
  access.length=0
  const apps=await packages(),other=await packages()
  assert.deepEqual(access,[])
  hooks.beforeReply=async result=>{
    assert.deepEqual(Object.keys(result).sort(),['bundle','icon','id','revision'])
    if(result.id===a.id)await row('catalog',a.id,{...a,title:'Preserve this title'})
  }
  const updates=[]
  const paint=(app,icon)=>updates.push([app,icon])
  await Promise.all([refresh(apps,paint),refresh(other,paint)])
  assert.deepEqual(access,['readonly','readonly'])
  assert.deepEqual(jobs.map(j=>j.iconFor).sort(),[a.id,b.id].sort())
  assert.equal(updates.length,4)
  for(const list of [apps,other])for(const app of list) {
    const expected=app.id===first.id?first:second
    assert.deepEqual(app,expected)
    assert.ok(updates.some(([target,icon])=>target===app&&icon===expected.icon))
  }
  assert.deepEqual(await row('catalog',a.id),{...first,title:'Preserve this title'})
  assert.deepEqual(await row('catalog',b.id),second)
  assert.deepEqual(await row('builds',a.id),unchanged)
  assert.equal(await digest(unchanged.program),first.revision)
  access.length=0
  await refresh(await packages(),assert.fail)
  assert.deepEqual(access,[])
  assert.equal(jobs.length,2)
})

test('a verified APK without usable artwork keeps its old thumbnail and does not rescan',async t=>{
  const {install,packages,refresh,row,access}=await browser(t)
  const thumbnail=(await install(sample())).icon
  const app=await install(apkFixture())
  await row('catalog',app.id,legacy(app,thumbnail))
  access.length=0
  await refresh(await packages(),assert.fail)
  assert.deepEqual(await row('catalog',app.id),{...app,icon:thumbnail})
  await refresh(await packages(),assert.fail)
  assert.deepEqual(access,['readonly'])
})

test('missing, broken and mismatched archives keep the old catalog row and can retry',async t=>{
  const {packages,install,refresh,row,jobs}=await browser(t)
  const app=await install(sample()),old=legacy(app),id=app.id
  const original=await row('builds',id)
  await row('catalog',id,old)
  const apps=await packages()
  for(const build of [undefined,{program:new ArrayBuffer(8)},{program:sample(0xffffffff).buffer}]) {
    await row('builds',id,build)
    await refresh(apps,assert.fail)
    assert.deepEqual(apps,[old])
    assert.deepEqual(await row('catalog',id),old)
  }
  await row('builds',id,original)
  await refresh(apps,()=>{})
  assert.deepEqual(apps,[app])
  assert.equal(jobs.length,4)
})

test('an in-flight icon cannot revive a deletion or overwrite newer artwork or a replacement',async t=>{
  const {packages,install,refresh,row,hooks}=await browser(t)
  const app=await install(sample()),old=legacy(app),id=app.id
  const newer=await install(sample(0xff11aa22))
  for(const replacement of [undefined,app,{...old,icon:newer.icon},{...legacy(newer),id}]) {
    await row('catalog',id,old)
    const apps=await packages()
    hooks.beforeReply=()=>row('catalog',id,replacement)
    await refresh(apps,assert.fail)
    assert.deepEqual(await row('catalog',id),replacement)
    assert.deepEqual(apps.find(a=>a.id===id),old)
  }
})

test('new imports, nonlocal, companion, unsupported and incomplete catalog rows need no build read',async t=>{
  const {install,packages,refresh,access,jobs}=await browser(t)
  const app=await install(sample()),old=legacy(app)
  await install(apkFixture())
  access.length=0
  const apps=await packages()
  await refresh([...apps,{...old,local:false},{...old,engine:'IPA'},{...old,revision:undefined},
    {...old,hashes:{}},{...old,hashes:{apk:'f'.repeat(64)}},{...old,apkIconVersion:999},
    {...old,companion:{id:'matching',engine:'Unity'}},{...old,icon:'/custom.png'}],assert.fail)
  assert.deepEqual(jobs,[])
  assert.deepEqual(access,[])
})

const path=process.env.WEB_SIM_TEST_APK
test('a private local release retains its original digest and caches its regenerated artwork',{skip:!path},async t=>{
  const {install,packages,refresh,row,access}=await browser(t)
  const bytes=await readFile(path)
  const app=await install(bytes)
  assert.equal(app.revision,await digest(bytes))
  await row('catalog',app.id,legacy(app))
  access.length=0
  const painted=[]
  await refresh(await packages(),(_,icon)=>painted.push(icon))
  assert.deepEqual(painted,app.icon===library.default_icon()?[]:[app.icon])
  if(painted.length) {
    const png=Buffer.from(painted[0].slice(library.png_data_prefix().length),'base64')
    const {width,height}=decode(png)
    t.diagnostic(`${bytes.length} APK bytes, ${width}×${height} PNG, SHA-256 ${await digest(png)}`)
  }
  assert.deepEqual(await row('catalog',app.id),app)
  await refresh(await packages(),assert.fail)
  assert.deepEqual(access,['readonly'])
  assert.equal(await digest((await row('builds',app.id)).program),app.hashes.apk)
})
