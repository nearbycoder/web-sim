import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {WebSocket} from 'ws'
import {emulatorRoutes} from '../host/emulator.mjs'
import {deviceRoutes} from '../host/device.mjs'
import {artifactStore} from '../host/artifacts.mjs'

async function fixture(t,start,logs){
  const builds=artifactStore(), events=[]
  const app={name:'Test Notes',id:'test.studio.notes'}
  const add=(app,format='apk')=>builds.save({bytes:Buffer.from('test'),format,filename:'build.'+format},app,format==='apk'?'android':'ios',1).id
  const id=add(app),other=add({...app,id:'test.studio.other'}),ios=add(app,'ipa')
  const fake={id:'emulator-5582',name:'Studio API 35',check:async()=>events.push('check'),close:async()=>events.push('close')}
  const devices=deviceRoutes(builds,{deploy:async({device,app})=>{
    assert.equal(device,fake.id)
    events.push('install '+app.id)
    return {detail:'installed'}
  }})
  const display={frame:async()=>Buffer.from('PNG'),input:async action=>events.push(action)}
  const route=emulatorRoutes(builds,devices,{
    logs,
    async start(options){events.push('start');if(start)await start(options);return fake},
    async display(options){assert.equal(options.emulator,fake);assert.equal(options.app.id,app.id);return display},
  })
  const http=createServer()
  http.on('upgrade',route.upgrade)
  http.listen(0,'127.0.0.1')
  await once(http,'listening')
  t.after(async()=>{
    await route.close();devices.close();builds.close()
    await new Promise(resolve=>http.close(resolve))
  })
  async function open(){
    const ws=new WebSocket('ws://127.0.0.1:'+http.address().port)
    await once(ws,'open')
    const queue=[],waiting=[]
    ws.on('message',(data,binary)=>{
      const item=binary?data:JSON.parse(data.toString())
      if(waiting.length)waiting.shift()(item)
      else queue.push(item)
    })
    const request=msg=>{ws.send(JSON.stringify(msg));return next()}
    const next=()=>queue.length?Promise.resolve(queue.shift()):new Promise(resolve=>waiting.push(resolve))
    const boot=async()=>{
      assert.equal((await request({action:'start',id,confirm:true})).type,'progress')
      assert.equal((await next()).type,'progress')
      const response=await next()
      assert.equal(response.type,'ready')
      assert.match(response.grant,/^[0-9a-f]{48}$/)
      return response
    }
    return {ws,request,next,boot}
  }
  return {id,other,ios,events,open,devices,route,fake,display}
}

test('a live SDK session only accepts an explicit local Android build', {timeout:5000},async t=>{
  const {id,ios,events,open}=await fixture(t)
  for(const invalid of [{id,action:'start'}, {id,action:'start',confirm:true,device:'emulator-5554'},
    {id:ios,action:'start',confirm:true},{action:'frame'},{action:'input',input:{type:'tap',x:0,y:0}}]){
    const {request}=await open()
    assert.equal((await request(invalid)).type,'error')
  }
  assert.deepEqual(events,[])
})
test('logs are requested explicitly and scoped to this session even with no foreground frame', {timeout:5000},async t=>{
  let reads=0
  const {open,display,fake}=await fixture(t,undefined,async({emulator,app,signal})=>{
    assert.equal(emulator,fake)
    assert.deepEqual(app,{id:'test.studio.notes'})
    assert.equal(signal.aborted,false)
    if(++reads===2)throw Object.assign(new Error('No records'),{code:'APP_LOGS_UNAVAILABLE'})
    return {lines:['Studio test'],truncated:true}
  })
  const {boot,request}=await open()
  await boot()
  display.frame=()=>{throw Object.assign(new Error('App backgrounded'),{code:'APP_NOT_FOREGROUND'})}
  assert.equal((await request({action:'frame'})).type,'wait')
  assert.equal(reads,0)
  assert.deepEqual(await request({action:'logs'}),{type:'logs',lines:['Studio test'],truncated:true})
  assert.deepEqual(await request({action:'logs'}),{type:'logs',lines:[],message:'No records'})
  assert.equal((await request({action:'logs',app:'other'})).type,'error')
  assert.equal(reads,2)
})
test('screen input, update and release stay bound to the managed emulator and original package', {timeout:5000},async t=>{
  const {id,other,events,open,devices,route,fake,display}=await fixture(t)
  const {boot,request,next}=await open()
  const grant=(await boot()).grant
  assert.deepEqual(events,['start','check','install test.studio.notes'])
  await assert.rejects(devices.execute('/studio/install',{id,device:fake.id,confirm:true},new AbortController().signal),/reserved/)
  const second=await open()
  assert.match((await second.request({action:'start',id,confirm:true})).message,/already/)
  assert.deepEqual(await request({action:'frame'}),Buffer.from('PNG'))
  const input={type:'tap',x:.2,y:.5}
  assert.equal((await request({action:'input',input})).type,'accepted')
  assert.deepEqual(events.at(-1),input)
  display.frame=()=>{throw Object.assign(new Error('App backgrounded'),{code:'APP_NOT_FOREGROUND'})}
  assert.equal((await request({action:'frame'})).type,'wait')
  assert.equal((await request({action:'install',id,confirm:true})).type,'progress')
  const updated=await next()
  assert.equal(updated.type,'ready')
  assert.notEqual(updated.grant,grant)
  assert.match((await request({action:'install',id:other,confirm:true})).message,/different app/)
  await route.close()
  assert.equal(events.filter(event=>event==='close').length,1)
})
test('closing during boot releases the child even when the launcher finishes late', {timeout:5000},async t=>{
  const {promise,resolve}=Promise.withResolvers()
  const {open,route,id,events}=await fixture(t,()=>promise)
  const {request}=await open()
  assert.equal((await request({action:'start',id,confirm:true})).type,'progress')
  const stopped=route.close()
  resolve()
  await stopped
  assert.deepEqual(events,['start','close'])
})
