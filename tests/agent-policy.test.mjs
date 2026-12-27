import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { WebSocket } from 'ws'
import { control, listenControl } from '../runtime/control.mjs'
import { commands, parseCommand } from '../agent/protocol.mjs'
import { agent } from '../agent/rules.mjs'
import { devices } from '../runtime/devices.mjs'
import { matchesDevice } from '../runtime/agent.mjs'

test('Oil command routes, CLI arguments and session use agree with every MCP schema',()=>{
  for(const [name,{schema}] of Object.entries(commands)) {
    const usesSession=Object.hasOwn(schema.shape,'session')
    assert.equal(agent.uses_session(name),usesSession,name)
    for(const key of agent.syntax(name).split(' ').filter(Boolean))
      assert.ok(key==='out'&&name==='screenshot'||Object.hasOwn(schema.shape,key),name+' '+key)
    assert.equal(agent.route(name,2,false,false),usesSession?'ambiguous':name)
    assert.equal(agent.route(name,0,false,true),usesSession?'offline':name)
  }
  assert.equal(agent.route('install',0,false,false),'install')
  assert.equal(agent.route('install',0,true,false),'offline')
  assert.equal(agent.route('install',2,true,false),'publish')
  assert.equal(agent.route('install',1,false,true),'publish')
  assert.equal(agent.route('status',1,false,false),'relay')
  assert.equal(agent.route('close',2,true,false),'close')
  assert.throws(()=>parseCommand('touch',{action:'down'}),/both x and y/)
  assert.throws(()=>parseCommand('touch',{action:'up',y:10}),/both x and y/)
  assert.throws(()=>parseCommand('tap',{x:0,y:1,label:'start'}),/one label/)
  assert.throws(()=>parseCommand('tap',{}),/one label/)
  const request={label:'Next slide',action:'scrollForward'}
  for(const action of ['click','longClick','scrollForward','scrollBackward'])
    assert.deepEqual(parseCommand('perform',{...request,action}),{...request,action})
  for(const invalid of [{label:''},{action:'tap'},{x:2,y:3},{action:undefined}])
    assert.throws(()=>parseCommand('perform',{...request,...invalid}))
  assert.equal(agent.command_lane('perform'),'input')
  assert.deepEqual(parseCommand('touch',{action:'cancel'}),{action:'cancel',units:'px'})
  assert.deepEqual(parseCommand('touch',{action:'up',finger:2}),{action:'up',units:'px',finger:2})
  assert.equal(agent.field_type('finger'),'number')
  for(const finger of [0,1.5,3,'2']) assert.throws(()=>parseCommand('touch',{action:'up',finger}))
  assert.throws(()=>parseCommand('tap',{x:0,y:1,finger:2}))
  assert.deepEqual(parseCommand('events',{}),{after:0,limit:30})
  assert.deepEqual(parseCommand('wait',{}),{delay:0,timeout:15000})
  assert.equal(parseCommand('key',{code:'Enter'}).duration,55)
  assert.equal(parseCommand('performance',{}).duration,3000)
})

test('shared agent and browser search covers aliases, screen dimensions, whitespace and literal X models',()=>{
  const found=term=>devices.filter(d=>matchesDevice(d,term)).map(d=>d.name)
  assert.deepEqual(found('  SAmSung Fold 8 ULTRA '),['Galaxy Z Fold8 Ultra'])
  assert.deepEqual(found('2448×1848'),['Galaxy Z Fold8'])
  assert.deepEqual(found('2448 X 1848'),['Galaxy Z Fold8'])
  assert.deepEqual(found('Pixel-9 Pro FOLD'),['Pixel 9 Pro Fold'])
  assert.ok(found('iPhone X').includes('iPhone X'))
  assert.ok(!found('iPhone X').includes('iPhone 17'))
  assert.equal(found(' ').length,devices.length)
  assert.equal(found('q'.repeat(70000)).length,0)
})

async function workspace(t) {
  const cwd=await mkdtemp(join(tmpdir(),'web-sim-agent-test-'))
  const previous=process.env.LOCALAPPDATA
  if(process.platform==='win32')process.env.LOCALAPPDATA=cwd
  t.after(async()=>{
    if(previous===undefined)delete process.env.LOCALAPPDATA
    else process.env.LOCALAPPDATA=previous
    await rm(cwd,{recursive:true,force:true})
  })
  return cwd
}

// Real CLI and MCP transports, isolated private endpoint, and a fake response-only
// session. No physical devices, app state, emulator, or browser are touched.
test('CLI batches and MCP agree on routing, inherited sessions, typed arguments and image delivery',async t=>{
  const cwd=await workspace(t)
  const token=process.pid*100000+Date.now()%100000
  const env={...process.env,PORT:String(token),WEB_SIM_SESSION:'existing'}
  const received=[], png=Buffer.from('stand-in image').toString('base64')
  const local=await listenControl(token,async(req,res)=>{
    let raw=''
    for await(const data of req) raw+=data
    const {name,args}=JSON.parse(raw)
    received.push({name,args})
    const result=name==='open'?{session:'first'}:name==='screenshot'?{width:1,height:1,png}:{ok:true}
    res.end(JSON.stringify({result}))
  })
  t.after(()=>{local.close();local.closeAllConnections()})
  const cli=async(...args)=>{
    const {stdout}=await promisify(execFile)(process.execPath,[resolve('agent/cli.mjs'),...args,'--json'],{env,cwd})
    return stdout.trim().split('\n').map(line=>JSON.parse(line))
  }
  await cli('fold','open')
  await cli('fold','closed','-s','other')
  await cli('swipe','0','0.5','0.4','1','--units','normalized','--hold','320')
  await cli('configure','{"dark":true}')
  await cli('perform','Select size','longClick')
  await assert.rejects(cli('perform','Select size','longClick','--action','click'),/Provided twice: action/)
  await assert.rejects(cli('configure','null'),/expected object/i)
  await cli('devices','Fold 8')
  assert.deepEqual(received.splice(0),[
    {name:'fold',args:{session:'existing',angle:180}},
    {name:'fold',args:{session:'other',angle:0}},
    {name:'swipe',args:{session:'existing',x:0,y:0.5,toX:0.4,toY:1,units:'normalized',duration:330,hold:320}},
    {name:'configure',args:{session:'existing',settings:{dark:true}}},
    {name:'perform',args:{session:'existing',label:'Select size',action:'longClick'}},
    {name:'devices',args:{search:'Fold 8'}},
  ])
  const steps=[{command:'open'},{command:'tap',x:0,y:0},{command:'close',session:'other'},
    {command:'screenshot',out:'artifacts/capture.png'},{command:'close'},{command:'status'}]
  await writeFile(join(cwd,'steps.json'),JSON.stringify(steps))
  const results=await cli('run','steps.json')
  assert.equal(results.length,steps.length)
  assert.deepEqual(received.map(row=>row.args.session),[undefined,'first','other','first','first',undefined])
  assert.deepEqual(received[1].args,{x:0,y:0,session:'first',units:'px',duration:65})
  assert.equal((await readFile(results[3].result.path)).toString('base64'),png)
  assert.ok(!Object.hasOwn(results[3].result,'png'))
  received.length=0
  await writeFile(join(cwd,'broken.json'),JSON.stringify([{command:'tap',x:2},{command:'restart'}]))
  await assert.rejects(cli('run','broken.json'),/Step 1 \(tap\)/)
  assert.equal(received.length,0)
  const client=new Client({name:'isolated-policy-test',version:'1'})
  await client.connect(new StdioClientTransport({command:process.execPath,args:[resolve('agent/mcp.mjs')],env,cwd}))
  t.after(()=>client.close())
  const {tools}=await client.listTools()
  assert.equal(tools.find(t=>t.name==='sim_install').annotations.destructiveHint,true)
  assert.equal(tools.find(t=>t.name==='sim_screenshot').annotations.readOnlyHint,true)
  const perform=tools.find(t=>t.name==='sim_perform')
  assert.equal(perform.annotations.readOnlyHint,false)
  assert.deepEqual(perform.inputSchema.properties.action.enum,['click','longClick','scrollForward','scrollBackward'])
  const act={session:'first',label:'Article',action:'scrollBackward'}
  const result=await client.callTool({name:'sim_perform',arguments:act})
  assert.deepEqual(JSON.parse(result.content[0].text),{ok:true})
  assert.deepEqual(received.splice(0),[{name:'perform',args:act}])
  const reply=await client.callTool({name:'sim_screenshot',arguments:{session:'first',maxWidth:900}})
  assert.deepEqual(reply.content[1],{type:'image',mimeType:'image/png',data:png})
  assert.deepEqual(JSON.parse(reply.content[0].text),{width:1,height:1})
  assert.deepEqual(received,[{name:'screenshot',args:{session:'first',maxWidth:900}}])
})

test('full search scratch does not overwrite a held finger in the compact workspace',()=>{
  const id=agent.begin_path(true,1000000,2000000,3000000,1000000,200,50)
  assert.equal(agent.path_step(id,100000,true),'move')
  assert.ok(!agent.device_matches('y'.repeat(1024),'a'.repeat(1024),'a'.repeat(4096)))
  assert.equal(agent.path_x(),2000000)
  assert.equal(agent.path_y(),1500000)
  assert.equal(agent.path_step(id,200000,true),'move')
  assert.equal(agent.path_delay(id),50)
  assert.equal(agent.path_step(id,250000,true),'up')
})

test('Oil dispatch covers each protocol tool and rejects absent tabs and manual close requests',()=>{
  const hostHandled = new Set(['shake','biometrics','open_url','clipboard','clear_data','pinch','motion','logs','picker_respond','record'])
  for (const [name,command] of Object.entries(commands)) {
    const count=agent.syntax(name).split(' ').filter(Boolean).length
    assert.equal(agent.invocation(name,false,count),'command',name)
    assert.equal(agent.invocation(name,false,count+1),'unexpected',name)
    assert.equal(agent.inherit_session(name,false,true),!!command.schema.shape.session,name)
    assert.equal(agent.inherit_session(name,true,true),false,name)
    const op=agent.server_op(name,1,true,true,false,true)
    if (command.schema.shape.session) {
      assert.equal(agent.server_op(name,1,true,false,false,false),'ambiguous',name)
      if (name==='close') {
        assert.equal(op,'close')
        assert.equal(agent.server_op(name,1,true,true,false,false),'manual')
      } else if (!hostHandled.has(name)) {
        const action=agent.tab_op(name,true,true,true,true,'home','','down',true,false)
        assert.match(action,/^[a-z_]+$/,name)
      }
    } else assert.equal(op,name)
  }
  for (const command of ['tap','swipe','touch','inspect','perform','text','key','performance','screenshot']) {
    assert.match(agent.tab_op(command,false,true,true,true,'','','down',true,false),/framebuffer/)
  }
  assert.equal(agent.tab_op('status',false,false,false,false,'','','',false,false),'status')
  assert.equal(agent.tab_op('install',false,false,false,false,'','','',true,true),'install_and_select')
  assert.equal(agent.tab_op('permission',false,false,false,false,'','request','',true,true),'request')
  assert.equal(agent.tab_op('permission',false,false,false,false,'','granted','',true,true),'decide')
  assert.equal(agent.tab_op('permission',false,false,false,false,'','','',true,true),'check')
  assert.equal(agent.server_op('install',0,false,false,false,false),'install')
  assert.equal(agent.server_op('install',0,false,false,true,false),'offline')
  assert.equal(agent.headless_vulkan('',true,true),true)
  assert.equal(agent.headless_vulkan('auto',true,true),false)
  assert.equal(agent.headless_vulkan('vulkan',false,false),true)
  assert.equal(agent.delivery('screenshot',true,false),'image')
  assert.equal(agent.delivery('screenshot',false,false),'file')
  assert.match(agent.delivery('launch',false,true),/Only screenshot/)
  assert.equal(agent.valid_image(true,8,1,1),true)
  assert.equal(agent.valid_image(true,0,0,0),false)
})

test('a live MCP performance sample can observe CLI and MCP inputs without releasing other commands',{timeout:12000},async t=>{
  if(process.platform==='win32')await workspace(t)
  const server=createServer().listen(0,'127.0.0.1')
  await once(server,'listening')
  const port=server.address().port
  const channel=control(port,async()=>({builds:[]}))
  server.on('upgrade',channel.upgrade)
  await channel.listen()
  const tab=new WebSocket('ws://127.0.0.1:'+port+'/control')
  const client=new Client({name:'input-observation-test',version:'1'})
  t.after(async()=>{await client.close();tab.terminate();channel.close();server.close()})
  await once(tab,'open')
  tab.send(JSON.stringify({type:'status',app:'test',device:'pixel-7',runtime:'compose',state:'live'}))
  const [raw]=await once(tab,'message')
  const {session}=JSON.parse(raw)
  const env={...process.env,PORT:String(port),WEB_SIM_SESSION:session}
  await client.connect(new StdioClientTransport({command:process.execPath,args:[resolve('agent/mcp.mjs')],env}))
  const first=Promise.withResolvers(),tasks=[]
  tab.on('message',data=>{
    const {id,name}=JSON.parse(data)
    tasks.push(name)
    if (name==='performance') first.resolve(id)
    else tab.send(JSON.stringify({id,result:{ok:true}}))
  })
  const observe=client.callTool({name:'sim_performance',arguments:{session,duration:3000}})
  const id=await first.promise
  const cli=(...args)=>promisify(execFile)(process.execPath,[resolve('agent/cli.mjs'),...args,'--json'],{env,timeout:4000})
  await cli('tap','12','15')
  const typed=await client.callTool({name:'sim_text',arguments:{session,value:'test'}})
  assert.ok(!typed.isError)
  assert.deepEqual(tasks,['performance','tap','text'])
  const status=client.callTool({name:'sim_status',arguments:{session}})
  tasks.push('finish')
  tab.send(JSON.stringify({id,result:{inputToVisibleUpdate:{events:3}}}))
  const answer=await observe
  assert.equal(JSON.parse(answer.content[0].text).inputToVisibleUpdate.events,3)
  assert.ok(!(await status).isError)
  assert.deepEqual(tasks,['performance','tap','text','finish','status'])
})
