import assert from 'node:assert/strict'
import test from 'node:test'
import { observations as read } from '../runtime/agent.mjs'
import { byId,metrics } from '../runtime/devices.mjs'

const device=byId.get('iphone-duo'), display=metrics(device,true)
const app={id:'demo',title:'Démo',engine:'IPA',version:'1.0',targets:['arm64']}
const other={id:'test',title:'Another',engine:'APK'}
test('agent app and model listings expose public fields and only compatible devices',()=>{
  const {builds}=read.apps({builds:[{...app,secretField:'private'}]})
  assert.deepEqual(builds,[{...app,platforms:['ios']}])
  const [listed]=read.devices({search:'iPhone Duo'},app)
  assert.equal(listed.id,device.id)
  assert.deepEqual(listed.inner.pixels,[display.px,display.py])
  assert.deepEqual(listed.inner.layout,[display.width,display.height])
  assert.deepEqual(read.devices({os:'android'},app),[])
  assert.deepEqual(read.devices({search:'iPhone'},other),[])
})
test('waiting inspects matching live screens only and keeps actual layout, touch and quality',()=>{
  const touch={x:20,y:4,down:true}, query={app:app.id,fold:'open',text:'test'}
  let inspections=0
  const session={
    framebuffer:()=>({width:502,height:709}),capture:()=>assert.fail('unexpected capture'),
    quality:()=>({mode:'fast'}),inspect(){inspections++;return {text:[],controls:[{label:'Tap test'}]}},
  }
  const input={state:'live',screen:'app',app:app.id,runtime:'unity',device,display,session,angle:153,meter:{fps:38}}
  const view=read.status(input,touch,true)
  assert.deepEqual(view.framebuffer,[502,709])
  assert.deepEqual(view.panel,[display.panelWidth,display.panelHeight])
  assert.deepEqual(view.layout,[display.width,display.height])
  assert.equal(view.touch,touch)
  assert.equal(view.fps,38)
  assert.equal(view.angle,153)
  assert.equal(read.satisfied({...query,fold:'closed'},view,session),false)
  assert.equal(read.satisfied(query,{...view,quality:{mode:'native'}},session),false)
  assert.equal(inspections,0)
  assert.equal(read.satisfied(query,view,session),true)
  assert.equal(inspections,1)
  const home=read.status({...input,screen:'home',session:null},undefined,false)
  assert.equal(home.fps,undefined)
  assert.equal(home.framebuffer,null)
  assert.equal(home.ready,false)
  assert.equal(home.visible,false)
})
test('targeting scans whole lines in long transcripts and never treats a disabled match as actionable',()=>{
  const target={x:10,y:15,width:5,height:9,label:'💬'.repeat(40000)+'\nContinue\nContinue'}
  const controls=[target,{label:'Continue',disabled:true}]
  const session={inspect:()=>({controls})}
  assert.deepEqual(read.position({label:'Continue'},display,session),{x:12.5,y:19.5})
  assert.throws(()=>read.position({label:'Cont'},display,session),/found 0/)
  controls.push({label:'Continue'})
  assert.throws(()=>read.position({label:'Continue'},display,session),/found 2/)
  assert.throws(()=>read.position({x:display.px,y:1,units:'px'},display,session),/outside screen/)
  assert.throws(()=>read.position({x:1e300,y:1,units:'px'},display,session),/outside screen/)
  assert.deepEqual(read.position({x:1,y:1,units:'normalized'},display,session),{x:display.px-1,y:display.py-1})
})
test('inbox and event projections filter before limiting and never expose another platform’s badges',()=>{
  const history=Array.from({length:10},(_,i)=>({sequence:i+1,app:i%2?app.id:other.id}))
  assert.deepEqual(read.events({app:other.id,after:3,limit:2},history).events,[history[6],history[8]])
  const notes=[{app:other.id},{app:app.id,read:true},{app:app.id,read:false}]
  const state={notifications:notes,badges:{demo:2,test:1}}
  assert.deepEqual(read.inbox([app],state),{badges:{demo:2},notifications:notes.slice(1)})
  const host={apps:[app],get available(){throw new Error('unused library accessed')}}
  assert.deepEqual(read.panel('lock',host,'',notes).notes,notes.slice(2))
  assert.deepEqual(read.panel('notifications',host,'',notes).notes,notes.slice(1))
  const view=read.panel('library',{apps:[app],available:[other,app]},'DÉMO',notes)
  assert.deepEqual(view.listed,[app])
  assert.deepEqual(view.offers,[])
  assert.deepEqual(read.panel('library',{apps:[app],available:[app,other]},'',notes).offers,[other])
})

test('an open command resolves both panels and applies orientation relative to the active panel',()=>{
  for(const fold of ['open','closed']) for(const orientation of ['portrait','landscape']) {
    const {app:selected,device:chosen,query}=read.selection('open',{device:device.id,fold,orientation},[other,app])
    assert.equal(selected,app)
    assert.equal(chosen,device)
    assert.equal(query.app,app.id)
    assert.equal(query.fold==='open',fold==='open')
    assert.equal(query.rotate==='1',metrics(device,fold==='open').landscape!==(orientation==='landscape'))
  }
  assert.equal(read.selection('open',{app:app.id},[other,app]).device.os,'ios')
  assert.throws(()=>read.selection('open',{device:device.id,app:other.id},[other]),/requires Android/)
  assert.throws(()=>read.selection('open',{device:'iphone-15',fold:'open'},[app]),/foldable/)
  assert.throws(()=>read.selection('open',{orientation:'portrait'},[{...app,landscapeOnly:true}]),/requires landscape/)
  assert.throws(()=>read.selection('open',{device:'none'},[]),/Unknown device/)
  assert.throws(()=>read.selection('open',{app:'local'},[]),/Unknown build/)
  assert.equal(read.selection('launch',{app:'local'},[]).app,undefined)
})

test('install receipts require the exact build, launch result and compatible device',()=>{
  const request={app:app.id,launch:true}
  const current=read.installed(request,{app:app.id,device})
  assert.equal(read.confirm(app,request,current),true)
  const background=read.installed({...request,launch:false},{app:'home',device})
  assert.equal(read.confirm(app,{launch:false},background),false)
  assert.deepEqual(read.receipt(app,true,'first'),{app:app.id,title:app.title,version:app.version,
    platforms:['ios'],installed:true,launched:true,session:'first'})
  for(const invalid of [{app:'other'},{launched:false},{launched:1},{launched:undefined}])
    assert.throws(()=>read.confirm(app,request,{...current,...invalid}),/did not confirm/)
  assert.throws(()=>read.confirm(app,request,{...current,device:'pixel-7'}),/requires iOS/)
})
