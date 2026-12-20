import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { promisify } from 'node:util'
import { createServer } from 'node:net'
import { execFile, spawn, spawnSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import { WebSocket } from 'ws'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { parseCommand } from '../agent/protocol.mjs'
import { publicIssuers } from '../runtime/android/issuers.mjs'
import { apkFixture } from './apk-fixture.mjs'
import { adaptive, argb, fixture, mipmap } from './apk-icon-fixture.mjs'
import { unpackAPK } from '../runtime/android/package.mjs'
import { library } from '../runtime/library.mjs'
import { buildUIKit } from '../scripts/build-uikit.mjs'
import { byId, metrics } from '../runtime/devices.mjs'
import { digest, unpackIPA } from '../runtime/ios/package.mjs'

test('install accepts an IPA or APK path and an optional boolean launch',()=>{
  assert.equal(parseCommand('install',{path:'Example.ipa'}).launch,false)
  assert.equal(parseCommand('install',{path:'Example.APK',launch:true}).launch,true)
  assert.equal(parseCommand('install',{path:'Demo.app.zip'}).launch,false)
  assert.equal(parseCommand('install',{path:'Example-iOS-unsigned.zip',launch:true}).launch,true)
  assert.throws(()=>parseCommand('install',{path:'Example-iOS-Simulator.zip'}))
  assert.throws(()=>parseCommand('install',{path:'Example.apk.zip'}))
  assert.throws(()=>parseCommand('install',{path:'Example.ipa',launch:'true'}))
  assert.throws(()=>parseCommand('install',{path:'invalid\0.ipa'}))
})

test('the private APK catalog refreshes old icons once without replacing programs, custom art or unrelated metadata',async t=>{
  const cwd=await mkdtemp(join(tmpdir(),'web-sim-icons-'))
  t.after(()=>rm(cwd,{recursive:true,force:true}))
  const root=join(cwd,library.store_root('android'))
  const script=new URL('../runtime/install.mjs',import.meta.url).href
  const refresh=()=>promisify(execFile)(process.execPath,['--input-type=module','-e',
    `import {refreshInstalledIcons} from ${JSON.stringify(script)}; await refreshInstalledIcons()`],{cwd})
  async function legacy(color,custom={}) {
    const bytes=fixture([[mipmap,'res/i.xml',65534,26]],{
      'res/i.xml':adaptive(argb(0xff0000ff),argb(color)),
    })
    const {app,icon}=await unpackAPK(bytes)
    const path=join(root,app.id),program=join(path,'program'),metadata=join(path,'manifest.json')
    const value=JSON.stringify({...app,title:'My local copy',icon:library.default_icon(),...custom})
    await mkdir(path,{recursive:true})
    await writeFile(program,bytes)
    await writeFile(metadata,value)
    return {path,initial:JSON.parse(value),icon,program,metadata,read:async()=>JSON.parse(await readFile(metadata,'utf8'))}
  }
  const old=await legacy(0x80ff0000)
  const other=await legacy(0xff00bb44,{icon:'/mine.png'})
  const replaced=await legacy(0xff447722)
  const missing=await legacy(0xff44ff44)
  await copyFile(old.program,replaced.program)
  await rm(missing.program)
  const before=await stat(old.program)
  await refresh()
  assert.deepEqual(await old.read(),{...old.initial,apkIconVersion:library.apk_icon_version(),
    icon:'/api/android/'+old.initial.id+'/icon.png'})
  const art=join(old.path,'icon.png')
  assert.deepEqual(await readFile(art),Buffer.from(old.icon))
  assert.equal(await digest(await readFile(old.program)),old.initial.revision)
  assert.equal((await stat(old.program)).ino,before.ino)
  const after=await stat(old.metadata)
  await refresh()
  assert.equal((await stat(old.metadata)).ino,after.ino)
  for(const skipped of [other,replaced,missing])assert.deepEqual(await skipped.read(),skipped.initial)
})

// Use the real control bridge in an isolated realm. Emulate only the browser
// shell so the test cannot open or send commands to a developer's own tabs.
async function connectTab(origin,behavior='normal') {
  const {outputFiles}=buildSync({entryPoints:['web/control.ts'],bundle:true,format:'iife',globalName:'bridge',write:false})
  let socket,stop
  let active='home',device=byId.get('pixel-7')
  const get=()=>({app:active,device,display:metrics(device),state:'live',runtime:'system'})
  const received=[],launches=[],installed=[],android=new Set()
  const realm={
    location:new URL(origin),URLSearchParams,document:{hidden:false},
    sessionStorage:{getItem:()=>null},
    window:{addEventListener:(_,callback)=>{stop=callback}},
    WebSocket:class extends WebSocket {
      constructor(url) {
        super(url,{origin})
        socket=this
        this.on('message',data=>{
          const message=JSON.parse(data)
          if(message.id)received.push(message)
        })
      }
    },
  }
  runInNewContext(outputFiles[0].text,realm)
  const session=await new Promise((resolve,reject)=>{
    realm.bridge.control({
      phone:{services:{}},gestures:{},get,
      connected:id=>{if(id)resolve(id)},
      async install(id) {
        const {builds}=await fetch(origin+'/api/builds').then(r=>r.json())
        const build=builds.find(item=>item.id===id)
        if(!build)throw new Error('Build not found in catalog')
        if(build.engine==='APK')android.add(id)
        installed.push(id)
      },
      select:({app,device:model})=>{
        launches.push(app)
        if(behavior==='ignore')return
        active=app
        if(behavior!=='wrong-platform')device=byId.get(model||(android.has(app)?'pixel-7':'iphone-18-pro'))
      },
    })
    socket.once('error',reject)
  })
  return {session,installed,launches,received,get,close:()=>{stop();socket.terminate()}}
}

const compiler=['clang','ld64.lld'].every(c=>spawnSync(c,['--version']).status===0)
test('CLI and MCP install on the private socket and launch only in the requested tab',
  {skip:!compiler,timeout:30000},async t=>{
    const cwd=await mkdtemp(join(tmpdir(),'web-sim-install-'))
    const file='My development build.IPA',path=join(cwd,file)
    const bytes=await buildUIKit(),{app}=await unpackIPA(bytes)
    await mkdir(join(cwd,'public'))
    await copyFile('public/lzfse.wasm',join(cwd,'public/lzfse.wasm'))
    await writeFile(path,bytes)

    const reserve=createServer().listen(0,'127.0.0.1')
    await once(reserve,'listening')
    const port=reserve.address().port,origin='http://127.0.0.1:'+port
    await new Promise(resolve=>reserve.close(resolve))
    const env={...process.env,PORT:String(port),WEB_SIM_SESSION:''}
    const server=spawn(process.execPath,[resolve('runtime/server.mjs')],{cwd,env,stdio:['ignore','pipe','inherit']})
    const client=new Client({name:'install-test',version:'1'})
    const tabs=[]
    t.after(async()=>{
      for(const tab of tabs)tab.close()
      await client.close()
      if(server.exitCode===null && server.signalCode===null) {
        const done=once(server,'exit')
        server.kill()
        await done
      }
      await rm(cwd,{recursive:true,force:true})
    })
    await Promise.race([once(server.stdout,'data'),once(server,'exit').then(()=>{throw new Error('Fixture server exited')})])
    const command=async(...args)=>{
      const {stdout}=await promisify(execFile)(process.execPath,[resolve('agent/cli.mjs'),...args,'--json'],{cwd,env})
      return JSON.parse(stdout)
    }
    await assert.rejects(command('install',file,'--launch'),/No connected tabs/)
    await assert.rejects(command('install','missing.ipa'),e=>/Cannot read the local IPA/.test(e.stderr) && !e.stderr.includes(cwd))
    assert.deepEqual((await command('apps')).builds,[])
    const result=await command('install',file)
    assert.deepEqual(result,{app:app.id,title:app.title,version:app.version,platforms:['ios'],installed:true,launched:false})
    assert.equal((await command('apps')).builds[0].id,app.id)
    assert.deepEqual((await command('apps')).builds[0].platforms,['ios'])
    assert.deepEqual(await command('devices','--app',app.id,'--os','android'),[])
    const profiles=await command('devices','--app',app.id)
    assert.ok(profiles.length>0&&profiles.every(p=>p.os==='ios'))
    await assert.rejects(command('devices','--app','missing'),/Unknown build/)
    await assert.rejects(command('open',app.id,'pixel-7'),/requires iOS/)
    const program=await readFile(join(cwd,'.work','ios-apps',app.id,'program'))
    assert.equal(await digest(program),app.hashes.executable)
    const media=JSON.parse(await readFile(join(cwd,'.work','ios-apps',app.id,'assets'),'utf8'))
    assert.ok(media.images&&media.resources)
    assert.equal((await fetch(origin+'/api/ios/'+app.id+'/assets')).status,403)
    assert.equal((await fetch(origin+'/command',{method:'POST'})).status,403)

    await client.connect(new StdioClientTransport({command:process.execPath,args:[resolve('agent/mcp.mjs')],cwd,env}))
    assert.ok((await client.listTools()).tools.some(tool=>tool.name==='sim_install'))
    const first=await connectTab(origin)
    tabs.push(first)
    const second=await connectTab(origin)
    tabs.push(second)
    await assert.rejects(command('install',file),/Specify one of the session IDs/)
    await command('install',file,'--session',first.session)
    assert.deepEqual(first.installed,[app.id])
    assert.deepEqual(first.launches,[])
    assert.equal(first.get().device.os,'android')
    assert.equal(first.get().app,'home')
    const reply=await client.callTool({name:'sim_install',arguments:{path,session:second.session,launch:true}})
    assert.ok(!reply.isError,reply.content[0].text)
    assert.deepEqual(JSON.parse(reply.content[0].text),{...result,session:second.session,launched:true})
    assert.deepEqual(second.installed,[app.id])
    assert.deepEqual(second.launches,[app.id])
    assert.equal(second.get().device.os,'ios')
    const devices=await client.callTool({name:'sim_devices',arguments:{app:app.id,search:'Duo'}})
    assert.deepEqual(JSON.parse(devices.content[0].text).map(d=>d.id),['iphone-duo'])
    await assert.rejects(command('launch',app.id,'pixel-7','--session',first.session),/requires iOS/)
    for(const tab of tabs) {
      assert.equal(tab.received.length,1)
      assert.equal(tab.received[0].name,'install')
      assert.deepEqual(tab.received[0].args,{app:app.id,launch:tab===second})
    }
    const launched=await command('launch',app.id,'--session',first.session)
    assert.equal(launched.app,app.id)
    assert.equal(launched.device,'iphone-18-pro')
    for(const behavior of ['ignore','wrong-platform']) {
      const broken=await connectTab(origin,behavior)
      tabs.push(broken)
      await assert.rejects(command('install',file,'--session',broken.session,'--launch'),
        behavior==='ignore'?/did not confirm/:/requires iOS/)
    }
    assert.equal((await command('apps')).builds.length,1)
    assert.equal(await digest(await readFile(path)),app.hashes.ipa)

    const apk=apkFixture(),fileName='Local.Android.APK',apkPath=join(cwd,fileName)
    await writeFile(apkPath,apk)
    const hash=await digest(apk),id='apk-'+hash.slice(0,32)
    const android=await command('install',fileName,'--session',first.session)
    assert.deepEqual(android,{app:id,title:'Hello ✓',version:'1.2.3',platforms:['android'],
      installed:true,launched:false,session:first.session})
    assert.equal(first.get().app,app.id)
    assert.equal(first.get().device.os,'ios')
    const androidReply=await client.callTool({name:'sim_install',arguments:{path:apkPath,session:second.session,launch:true}})
    assert.ok(!androidReply.isError,androidReply.content[0].text)
    assert.deepEqual(JSON.parse(androidReply.content[0].text),{...android,session:second.session,launched:true})
    assert.equal(second.get().device.os,'android')
    assert.equal(second.get().app,id)
    assert.deepEqual(second.received.at(-1).args,{app:id,launch:true})
    assert.deepEqual(await command('devices','--app',id,'--os','ios'),[])
    await assert.rejects(command('launch',id,'iphone-duo','--session',second.session),/requires Android/)
    assert.equal((await command('apps')).builds.length,2)
    assert.equal(await digest(await readFile(join(cwd,'.work','android-apps',id,'program'))),hash)
    assert.equal(await digest(await readFile(apkPath)),hash)
    const issuers=origin+'/api/android/public-issuers'
    assert.equal((await fetch(issuers)).status,403)
    const ca=await fetch(issuers,{headers:{'Sec-Fetch-Site':'same-origin','X-Web-Sim-Runtime':'android'}})
    const current=publicIssuers()
    assert.equal(ca.status,current?200:204)
    assert.equal(ca.headers.get('cache-control'),'no-store')
    if(current)assert.deepEqual(await ca.json(),current)
    const url=origin+'/api/android/'+id+'/program'
    assert.equal((await fetch(url)).status,403)
    const resource=await fetch(url,{headers:{'Sec-Fetch-Site':'same-origin','X-Web-Sim-Runtime':'android'}})
    assert.equal(resource.status,200)
    assert.equal(await digest(await resource.arrayBuffer()),hash)
  })
