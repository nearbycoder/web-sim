import assert from 'node:assert/strict'
import {test} from 'node:test'
import {runInNewContext} from 'node:vm'
import {buildSync} from 'esbuild'
import makeUI from '../runtime/wasm/iosui.mjs'

function device(){
  const ui=makeUI()
  ui.session_begin(false)
  ui.pane_reset()
  return ui
}

test('a draft follows only a unique live field of the same kind in its original presentation',()=>{
  const ui=device()
  assert.equal(ui.input_focus('secure',true,false),'password')
  assert.ok(ui.input_scope(false))
  for(const flags of [
    [false,true,true,true,true,false,false], // different kind
    [true,false,true,true,true,false,false], // different identifier
    [true,true,true,true,false,false,false], // no action
    [true,true,true,true,true,true,false],   // hidden
    [true,true,true,true,true,false,true],   // disabled
  ])assert.equal(ui.input_candidate(...flags),false)
  assert.equal(ui.input_chosen(),false)
  const match=original=>ui.input_candidate(true,true,false,original,true,false,false)
  assert.ok(match(false))
  assert.ok(ui.input_chosen())
  assert.equal(match(false),false)
  assert.equal(ui.input_chosen(),false)
  assert.ok(match(true))
  assert.ok(ui.input_chosen())
  assert.equal(match(true),false)
  assert.equal(ui.input_chosen(),false)
  assert.equal(ui.input_scope(true),false)
  ui.input_focus('field',false,false)
  assert.ok(ui.input_scope(false))
  assert.equal(ui.input_candidate(true,true,false,true,true,false,false),false)
  assert.ok(ui.input_candidate(true,false,true,false,true,false,false))
  ui.pane_begin(390000,0,0)
  ui.pane_page(1,1,-1,false,'Sheet')
  ui.pane_finish()
  assert.equal(ui.input_scope(false),false)
})

test('stale replies and background notices cannot finish a request after a restart',()=>{
  const ui=device()
  assert.equal(ui.verified_start(true,true),'start')
  const first=ui.session_epoch()
  assert.equal(ui.session_reset(false),'restart')
  const epoch=ui.session_epoch()
  ui.set_refreshing(true)
  for(const kind of ['frame','notification','permission','error','external','authentication']){
    assert.equal(ui.worker_message(kind,true,first,7),0)
  }
  assert.ok(ui.refreshing())
  assert.equal(ui.worker_message('notification',true,epoch,7),1)
  assert.equal(ui.worker_message('cancelNotification',true,epoch,7),0)
  assert.equal(ui.worker_message('events',false,0,0),1)
  assert.equal(ui.worker_message('unknown',true,epoch,8),0)
  assert.equal(ui.worker_message('frame',true,epoch,8),2)
  assert.equal(ui.worker_message('error',false,0,0),3)
  assert.equal(ui.refreshing(),false)
  ui.session_dispose()
  assert.equal(ui.worker_message('frame',true,epoch,8),0)
})

const realm={clearTimeout}
runInNewContext(buildSync({stdin:{contents:`
  export {IOSGestures} from './web/ios-gestures'
  export {IOSScroll} from './web/ios-scroll'
`,resolveDir:process.cwd()},bundle:true,format:'iife',globalName:'ui',write:false}).outputFiles[0].text,realm)

test('hidden headings and deselected bold tabs leave the selected tab scroll position intact',()=>{
  const panes=new realm.ui.IOSScroll()
  const display={width:390,left:0,right:0}
  const tab=(text,selected)=>({kind:'button',placement:'header',selected,children:[{kind:'text',text,font:{family:'Bold'}}]})
  const show=(active,extra=[])=>panes.update({tree:[{elements:[...extra,tab(active,true)]}]},display)
  show('A')
  panes.limit('content',800)
  panes.pan(240)
  show('B')
  assert.equal(panes.position(),0)
  show('A',[{kind:'title',text:'Ignore',hidden:true},{...tab('Hidden',true),hidden:true},tab('B',false)])
  assert.equal(panes.position(),240)
})

test('a full swipe cannot invoke a hidden or disabled option',()=>{
  const events=[]
  const row={x:0,y:0,width:300,height:50,perform:()=>events.push('tap')}
  const g=new realm.ui.IOSGestures({controls:()=>[row],scroll:()=>0,repaint(){},activate:id=>events.push(id)})
  const swipe=disabled=>{
    g.rows.set(row,{action:1,leadingFullSwipe:true,leading:[{action:2,hidden:true},{action:3,disabled},{action:4}]})
    g.touch('down',{x:10,y:35})
    g.touch('move',{x:175,y:35})
    g.touch('up',{x:285,y:35})
  }
  swipe(true)
  assert.deepEqual(events,[])
  assert.equal(g.swipe.id,1)
  assert.ok(g.dismiss())
  swipe(false)
  assert.deepEqual(events,[3])
})
