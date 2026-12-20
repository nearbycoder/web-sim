import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import test from 'node:test'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { control } from '../runtime/control.mjs'
import { run } from '../agent/client.mjs'

// Exercise the private control socket and the real managed-session handshake.
// The test child only echoes the URL that would be passed to a fresh Chrome
// profile. It never opens a browser, connects to an existing tab or loads apps.
test('agent open selects compatible models and verifies the resulting tab', {timeout:15000}, async t=>{
  const server=createServer().listen(0,'127.0.0.1')
  await once(server,'listening')
  const dir=await mkdtemp(join(tmpdir(),'web-sim-agent-'))
  const port=server.address().port
  const previous={PORT:process.env.PORT,WEB_SIM_CHROME:process.env.WEB_SIM_CHROME,LOCALAPPDATA:process.env.LOCALAPPDATA}
  process.env.PORT=String(port)
  process.env.WEB_SIM_CHROME=join(dir,'echo-tab.mjs')
  if(process.platform==='win32'){
    // Windows cannot execute a script's Unix shebang. Use Node as the
    // interpreter for this single fixture, preserving its argv and options.
    process.env.LOCALAPPDATA=dir
    const spawn=childProcess.spawn
    const wrapped=t.mock.method(childProcess,'spawn',(binary,args,options)=>
      binary===process.env.WEB_SIM_CHROME ? spawn(process.execPath,[binary,...args],options) : spawn(binary,args,options))
    syncBuiltinESMExports()
    t.after(()=>{wrapped.mock.restore();syncBuiltinESMExports()})
  }
  const builds=[
    {id:'android-app',engine:'Compose'}, {id:'reader',engine:'Swift'},
    {id:'portable',engine:'Unity'}, {id:'restricted',engine:'Unity',platforms:['android']},
    {id:'mismatch',engine:'IPA'},
  ]
  const agent=control(port,async()=>({builds}))
  t.after(async()=>{
    agent.close()
    server.close()
    for(const [key,value] of Object.entries(previous)) {
      if(value===undefined)delete process.env[key]
      else process.env[key]=value
    }
    await rm(dir,{recursive:true,force:true})
  })
  server.on('upgrade',agent.upgrade)
  await agent.listen()
  await writeFile(process.env.WEB_SIM_CHROME,`#!/usr/bin/env node
import {WebSocket} from ${JSON.stringify(import.meta.resolve('ws'))}
const url=new URL(process.argv.at(-1))
const token=new URLSearchParams(url.hash.slice(1)).get('agent')
const app=url.searchParams.get('app')
const device=app==='mismatch'?'pixel-7':url.searchParams.get('device')
const socket=new WebSocket('ws://'+url.host+'/control')
socket.on('open',()=>socket.send(JSON.stringify({type:'status',token,app,device,state:'loading'})))
`,{mode:0o700})

  for(const [args,app,device] of [
    [{app:'android-app'},'android-app','pixel-7'],
    [{app:'reader'},'reader','iphone-18-pro'],
    [{device:'iphone-duo'},'reader','iphone-duo'],
    [{app:'portable',device:'pixel-tablet'},'portable','pixel-tablet'],
    [{app:'restricted'},'restricted','pixel-7'],
  ]) {
    const status=await run('open',args)
    assert.equal(status.app,app)
    assert.equal(status.device,device)
    assert.equal(status.managed,true)
    await run('close',{session:status.session})
  }
  await assert.rejects(run('open',{app:'android-app',device:'iphone-18-pro'}),/requires Android/)
  await assert.rejects(run('open',{app:'restricted',device:'iphone-duo'}),/requires Android/)
  await assert.rejects(run('open',{app:'mismatch'}),/did not select/)
  await assert.rejects(run('open',{app:'reader',device:'invalid'}),/Unknown device/)
  const profiles=await run('devices',{app:'portable',os:'android',search:'fold'})
  assert.ok(profiles.length&&profiles.every(p=>p.inner&&p.os==='android'))
  const samsung=await run('devices',{search:'Samsung'})
  assert.ok(samsung.length&&samsung.every(p=>p.brand==='Samsung'))
  const tri=samsung.find(d=>d.name==='Galaxy Z TriFold')
  assert.deepEqual([tri.densityDpi,tri.inner.densityDpi],[420,320])
  for(const search of ['Fold 8','SAMSUNG FOLD-8','Fold8']) {
    assert.deepEqual((await run('devices',{search})).map(p=>p.name).sort(),['Galaxy Z Fold8','Galaxy Z Fold8 Ultra'])
  }
  for(const search of ['2448x1848','1848 × 2448']) {
    assert.deepEqual((await run('devices',{search})).map(p=>p.name),['Galaxy Z Fold8'])
  }
  assert.deepEqual((await run('apps')).builds.map(app=>app.platforms),
    [['android'],['ios'],['ios','android'],['android'],['ios']])
})
