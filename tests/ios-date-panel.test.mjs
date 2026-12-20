import assert from 'node:assert/strict'
import test from 'node:test'
import {runInNewContext} from 'node:vm'
import {buildSync} from 'esbuild'
import {metrics,byId} from '../runtime/devices.mjs'
import {digest} from '../runtime/digest.mjs'

// Exercise the actual session, Paint pixel projection, and Oil renderer.
// Only the DOM, animation clock and the worker transport are stand-ins.
const script=buildSync({entryPoints:['web/ios.ts'],bundle:true,format:'iife',globalName:'bridge',write:false}).outputFiles[0].text
const phone=metrics(byId.get('iphone-18-pro'))
const date={kind:'datepicker',text:'Date',action:30,components:1,wallValue:'2032-03-13T10:00',
  value:'2032-03-13T18:00:03.000Z',minWall:'2032-03-13T00:00'}
const time={kind:'datepicker',text:'Time',action:32,components:2,wallValue:'2032-03-13T09:00'}
const sheet=(...elements)=>[{type:'WhenPicker',sheet:2,elements}]
const center=hit=>({x:hit.x+hit.width/2,y:hit.y+hit.height/2})

async function fixture(t,tree){
  const posts=[],frames=new Map(),effects=[],nodes=[]
  const ctx=new Proxy({measureText:s=>({width:s.length*8}),createLinearGradient:()=>({addColorStop(){}})},
    {get:(o,key)=>o[key]??(()=>{})})
  function element(tag){
    const node={tag,value:'',style:{},getContext:()=>ctx,append(){},addEventListener(){},setAttribute(){},
      replaceChildren(){},remove(){},focus(){this.focused=true},blur(){this.focused=false}}
    nodes.push(node)
    return node
  }
  const program=Uint8Array.of(7).buffer
  const hashes={program:await digest(program)}
  const {promise,resolve,reject}=Promise.withResolvers()
  let worker,id=0
  const realm={
    TextEncoder,TextDecoder,crypto,performance,sessionStorage:{getItem:()=> 'test'},
    document:{createElement:element},window:{setTimeout(){},setInterval(){},matchMedia:()=>({matches:true})},
    clearTimeout(){},clearInterval(){},requestAnimationFrame:fn=>{frames.set(++id,fn);return id},
    cancelAnimationFrame:key=>frames.delete(key),
    fetch:async()=>({ok:true,arrayBuffer:async()=>program,json:async()=>({})}),
    Worker:class {
      constructor(){worker=this}
      postMessage(message){if(message.type==='start')resolve();else posts.push(structuredClone(message))}
      terminate(){}
    },
  }
  runInNewContext(script,realm)
  const session=realm.bridge.ios({app:{id:'guest',title:'Example',bundle:'example.test',hashes},mount:element('main'),
    display:phone,dark:false,error:reject,log(){},ready(){},source(){},frame(){},home:()=>effects.push('home')})
  t.after(()=>session.dispose())
  await promise
  const draw=()=>{for(const fn of [...frames.values()])fn()}
  const frame=(tree,extra={})=>worker.onmessage({data:{type:'frame',epoch:1,tree,events:[],colors:[],
    diagnostics:{phase:'running',blocks:0,calls:0,views:[],windows:[],oil:{layout:0}},...extra}})
  const inspect=()=>session.inspect()
  const hit=label=>inspect().controls.find(c=>c.label===label)
  const at=label=>{const c=hit(label);assert.ok(c,'Missing '+label);return center(c)}
  const touch=(action,p)=>{session.touch(action,p);draw()}
  const tap=label=>{const p=typeof label==='string'?at(label):label;touch('down',p);touch('up',p)}
  const key=(name,up)=>{session.key(name,up);draw()}
  const inputs=()=>posts.filter(m=>m.type==='input')
  frame(tree)
  return {session,draw,frame,inspect,at,hit,tap,touch,key,posts,inputs,effects,input:nodes.find(n=>n.tag==='input')}
}

test('WhenPicker edits Date and Time locally, committing exact guest wall strings only on Done',async t=>{
  const {session,frame,tap,hit,inspect,posts,input}=await fixture(t,sheet(date,{kind:'toggle',text:'Add Reminder',action:31},time,
    {kind:'button',action:33,text:'Done'}))
  assert.ok(inspect().text.includes('Mar 13, 2032'))
  assert.ok(inspect().text.includes('9:00 AM'))
  tap('Date')
  assert.equal(input.focused,false)
  assert.throws(()=>session.text('2032-03-12'),/Tap a text field/)
  for(const label of ['Time','Add Reminder','Dismiss sheet','Previous month','March 12, 2032','Next hour'])assert.ok(!hit(label),label)
  assert.equal(inspect().controls.filter(c=>c.label==='Done').length,1)
  tap('March 15, 2032')
  assert.ok(inspect().text.includes('Mar 15, 2032'))
  assert.deepEqual(posts,[])
  tap('Done')
  assert.deepEqual(posts,[{type:'input',id:30,kind:'datepicker',identifier:undefined,placeholder:'Date',text:'2032-03-15'}])
  frame(sheet({...date,wallValue:'2032-03-15T00:00'},{...time,identifier:'reminder'}))
  tap('Time')
  assert.ok(!hit('Next month'))
  tap('Next hour')
  tap('Set minutes to 45')
  assert.ok(inspect().text.includes('10:45 AM'))
  assert.equal(posts.length,1)
  tap('Done')
  assert.deepEqual(posts[1],{type:'input',id:32,kind:'datepicker',identifier:'reminder',placeholder:'Time',text:'2032-03-13T10:45'})
})

test('opening a date flushes the previous text edit and keeps the selection visible when browsing',async t=>{
  const field={kind:'field',action:28,text:'Task'}
  const {session,frame,tap,input,inputs,inspect}=await fixture(t,sheet(field,date))
  tap('Task')
  input.value='Draft'
  input.oninput({isComposing:false})
  tap('Date')
  assert.equal(input.focused,false)
  assert.deepEqual(inputs(),[{type:'input',id:28,kind:'field',identifier:undefined,placeholder:'Task',text:'Draft'}])
  frame(sheet({...field,value:'Draft'},{...date}))
  tap('March 15, 2032')
  tap('Next month')
  assert.ok(inspect().text.includes('April 2032')&&inspect().text.includes('Mar 15, 2032'))
  assert.throws(()=>session.text('edited'),/Tap a text field/)
  tap('Done')
  assert.equal(inputs()[1].text,'2032-03-15')
})

test('Gregorian day columns, leap years, partial midnight ranges and month navigation',async t=>{
  const picker={...date,wallValue:'2000-01-31T11:00',minWall:'1999-12-30T16:00',maxWall:'2000-03-01T18:45'}
  const {frame,at,tap,hit,posts}=await fixture(t,[{type:'Root',elements:[picker]}])
  tap('Date')
  tap('Previous month')
  assert.ok(!hit('Previous month')&&!hit('December 30, 1999')&&hit('December 31, 1999'))
  tap('Choose month and year')
  assert.ok(!hit('November 1999')&&!hit('Previous year'))
  tap('Next year')
  assert.ok(!hit('Next year')&&!hit('April 2000'))
  tap('February 2000')
  // February 1 and 29, 2000 were Tuesdays.
  assert.equal(at('February 1, 2000').x,at('February 29, 2000').x)
  assert.ok(at('February 1, 2000').x>at('February 7, 2000').x)
  assert.ok(!hit('February 30, 2000'))
  tap('Next month')
  assert.ok(!hit('Next month')&&!hit('March 2, 2000')&&hit('March 1, 2000'))
  tap('Previous month')
  tap('February 29, 2000')
  tap('Done')
  assert.equal(posts[0].text,'2000-02-29')
  frame([{type:'List',collection:'list',elements:[{...date,wallValue:'2100-02-28T12:00'}]}])
  tap('Date')
  assert.ok(hit('February 28, 2100')&&!hit('February 29, 2100'))
})

test('combined selection clamps boundary days, partial hours and meridiems to the guest range',async t=>{
  const picker={...date,components:3,text:'Meeting',wallValue:'2032-05-01T13:45',
    minWall:'2032-05-01T13:45',maxWall:'2032-05-02T00:10'}
  const {tap,hit,inspect,inputs,key}=await fixture(t,sheet(picker))
  tap('Meeting')
  assert.ok(!hit('Previous minute')&&!hit('Previous hour')&&!hit('AM')&&!hit('Set minutes to 30'))
  tap('Next hour')
  tap('Set minutes to 00')
  tap('Previous hour')
  assert.ok(inspect().text.includes('1:45 PM'))
  tap('May 2, 2032')
  assert.ok(inspect().text.includes('12:10 AM'))
  for(const label of ['Next hour','Next minute','PM','Set minutes to 15','May 3, 2032'])assert.ok(!hit(label),label)
  tap('Previous minute')
  assert.deepEqual(inputs(),[])
  key('Enter')
  assert.equal(inputs()[0].text,'2032-05-02T00:09')
})

test('the modal owns its gestures, including wheel movement, outside taps, Cancel and Escape',async t=>{
  const {at,tap,hit,touch,draw,key,session,inspect,posts,effects}=await fixture(t,sheet(time,{kind:'button',action:80,text:'Save'}))
  const origin=at('Time')
  tap('Time')
  const done=at('Done')
  touch('down',done)
  touch('move',{x:done.x-140,y:done.y+200})
  touch('up',done)
  assert.ok(hit('Cancel'))
  const outside={x:phone.px/2,y:phone.top*phone.scale+10}
  touch('down',outside)
  touch('move',{...outside,y:outside.y+400})
  touch('up',outside)
  assert.ok(hit('Cancel'))
  const minute=at('Next minute')
  touch('down',minute)
  const end={x:minute.x,y:minute.y-hit('Next minute').height*3}
  touch('move',end)
  touch('up',end)
  assert.ok(inspect().text.includes('9:03 AM'))
  session.scroll(42,0,at('Next hour'))
  draw()
  assert.ok(inspect().text.includes('10:03 AM'))
  session.scroll(300,0,outside)
  tap('PM')
  assert.ok(inspect().text.includes('10:03 PM'))
  tap('Cancel')
  assert.deepEqual(at('Time'),origin)
  for(const action of ['Escape','Back',outside]){
    tap('Time')
    assert.ok(inspect().text.includes('9:00 AM'))
    tap('Previous minute')
    assert.ok(inspect().text.includes('9:59 AM'))
    if(typeof action==='string')key(action);else tap(action)
    assert.ok(hit('Save')&&!hit('Cancel'))
  }
  assert.deepEqual(effects,[])
  assert.deepEqual(posts,[])
})

test('a wheel drag stops at the last valid minute and reverses from the original contact',async t=>{
  const limited={...time,wallValue:'2032-03-13T09:02',minWall:'2032-03-13T09:00',maxWall:'2032-03-13T09:05'}
  const {tap,at,hit,touch,inspect,inputs}=await fixture(t,sheet(limited))
  tap('Time')
  const start=at('Next minute'),delta=hit('Next minute').height*8
  touch('down',start)
  touch('move',{...start,y:start.y-delta})
  assert.ok(inspect().text.includes('9:05 AM')&&!hit('Next minute'))
  touch('move',start)
  assert.ok(inspect().text.includes('9:02 AM'))
  touch('up',{...start,y:start.y+delta})
  assert.ok(inspect().text.includes('9:00 AM')&&!hit('Previous minute'))
  tap('Done')
  assert.equal(inputs()[0].text,'2032-03-13T09:00')
})

test('a draft survives rotation and theme changes, with all active targets inside safe bounds',async t=>{
  const meeting={...date,components:3,text:'Schedule',wallValue:'2032-05-01T23:59'}
  const {session,frame,inspect,tap,draw,inputs}=await fixture(t,sheet(meeting))
  tap('Schedule')
  tap('May 31, 2032')
  tap('Next hour')
  tap('Set minutes to 00')
  session.event('configuration',JSON.stringify({dark:true}))
  draw()
  frame(sheet({...meeting,action:42}))
  let action=42
  for(const model of ['iphone-4','iphone-18-pro','ipad-pro-13-m5','iphone-duo']){
    for(const rotated of [true,false]){
      const d=byId.get(model),m=metrics(d,model==='iphone-duo',rotated)
      session.resize(d,m)
      frame(sheet({...meeting,action:++action}))
      const {text,controls}=inspect()
      assert.ok(text.includes('May 31, 2032')&&text.includes('12:00 AM'))
      assert.ok(controls.length>=40,model)
      for(const c of controls){
        assert.ok(c.width>0&&c.height>0,c.label)
        assert.ok(c.x>=m.left*m.px/m.width-1&&c.x+c.width<=m.px-m.right*m.px/m.width+1,model+' '+c.label)
        assert.ok(c.y>=m.top*m.py/m.height-1&&c.y+c.height<=m.py-m.bottom*m.py/m.height+1,model+' '+c.label)
      }
    }
  }
  session.resize(null,phone)
  tap('Done')
  assert.deepEqual(inputs(),[])
  frame(sheet({...meeting,action:99}))
  frame(sheet({...meeting,action:99}))
  assert.deepEqual(inputs(),[{type:'input',id:99,kind:'datepicker',identifier:undefined,placeholder:'Schedule',text:'2032-05-31T00:00'}])
})

test('a confirmation waiting for a new binding can still be cancelled',async t=>{
  const {session,frame,tap,hit,draw,inputs,key}=await fixture(t,sheet(time))
  for(const dismiss of ['Escape','Cancel',{x:phone.px/2,y:phone.top*phone.scale+10}]){
    frame(sheet(time))
    tap('Time')
    tap('Next hour')
    session.event('configuration',JSON.stringify({dark:true}))
    draw()
    tap('Done')
    frame(sheet({...time,action:50}),{diagnostics:{phase:'motion'}})
    assert.ok(hit('Cancel')&&!hit('Done'))
    if(dismiss==='Escape')key(dismiss);else tap(dismiss)
    assert.ok(hit('Time'))
    frame(sheet({...time,action:51}))
  }
  assert.deepEqual(inputs(),[])
})

test('stale, ambiguous or replaced picker targets cannot commit a draft',async t=>{
  const {session,frame,tap,hit,at,touch,inputs,key,draw}=await fixture(t,sheet(date))
  for(const replacement of [{action:60},{text:'Other'},{identifier:'different'},{components:2},{disabled:true},{hidden:true},
      {wallValue:'2032-04-13T10:00'},{minWall:'2032-03-14T00:00'},{maxWall:'2032-03-16T08:30'}]){
    frame(sheet(date))
    tap('Date')
    const done=at('Done')
    touch('down',done)
    frame(sheet({...date,...replacement}))
    touch('up',done)
    assert.ok(!hit('Cancel'))
  }
  for(const tree of [[...sheet(date),{type:'Next',sheet:3,elements:[date]}],[{...sheet(date)[0],type:'Other'}],[]]){
    frame(sheet(date))
    tap('Date')
    frame(tree)
    assert.ok(!hit('Cancel'))
  }
  frame(sheet(date))
  tap('Date')
  session.event('configuration',JSON.stringify({dark:true}))
  draw()
  tap('Done')
  frame(sheet({...date,action:60},{...date,action:61}))
  assert.ok(!hit('Cancel'))
  frame(sheet(date))
  tap('Date')
  session.restart()
  draw()
  frame(sheet(date),{epoch:1})
  assert.ok(!hit('Cancel'))
  key('Enter')
  assert.deepEqual(inputs(),[])
})

test('invalid wall values and unavailable bindings do not expose actionable rows',async t=>{
  const {frame,hit}=await fixture(t,sheet(date))
  for(const change of [{wallValue:'2100-02-29T11:22'},{wallValue:'2032-02-29T24:00'},{wallValue:'2032-02-29T12:60'},
      {wallValue:'2032-05-03T12:30Z'},{wallValue:undefined},{minWall:'bad'},{maxWall:'2032-03-01T00:00'},
      {action:undefined},{hidden:true},{disabled:true},{redacted:true}]){
    frame(sheet({...date,...change}))
    assert.ok(!hit('Date'),JSON.stringify(change))
  }
  frame(sheet({...time,minWall:'2032-03-14T00:00'}))
  assert.ok(!hit('Time'))
})
