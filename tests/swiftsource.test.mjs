import test from 'node:test'
import assert from 'node:assert/strict'
import makeSource from '../runtime/wasm/swiftsource.mjs'

// Exercise the framework with no SDK, private app or browser present.
const text=1,shape=4,column=8,grid=10,fits=11,scroll=12,frame=13,button=20
const disabled=18,action=20,label=21,scrollID=31
function view() {
  const controls=[],runs=[]
  let stack=0
  const host={
    control:(...args)=>controls.push(args),
    push(){stack++},pop(){assert.ok(stack>0);stack--},
    single_char:id=>id===2?50:0,
    token_count:()=>3,newline:()=>false,
    measure:(_id,a,b,size)=>size*(b-a)*2,
    text_run:(...args)=>runs.push(args),
  }
  const oil=makeSource(new Proxy(host,{get:(o,k)=>o[k]??(()=>{})}))
  function node(kind,params=[],children=[]) {
    const id=oil.node(kind,...[...params,0,0,0,0,0].slice(0,5))
    for (const child of children) oil.append_child(id,child)
    return id
  }
  function control(name,w=100,h=64) {
    const box=node(frame,[w*1000,w*1000,h*1000,h*1000],[node(shape)])
    const id=node(button,[],[box])
    oil.attribute(id,action,name+100)
    oil.attribute(id,label,name)
    return id
  }
  function paint() {
    controls.length=runs.length=0
    oil.paint()
    assert.equal(stack,0)
  }
  oil.configure(200000,160000,400,320,0,20000,0,20000,true,1000)
  oil.begin_frame(0,0)
  return {oil,node,control,controls,runs,paint}
}

test('Swift source view state follows explicit identity and project appearance overrides',()=>{
  const {oil}=view()
  assert.equal(oil.metric(1),1)
  assert.equal(oil.metric(2),0)
  const a=oil.state_slot(1,1,true)
  assert.equal(oil.state_slot(1,1,true),a,'alternate presentations can share state')
  const b=oil.state_slot(1,1,false)
  assert.notEqual(a,b,'separate occurrences have independent storage')
  assert.notEqual(oil.state_slot(1,2,true),a)
  oil.configure(1024000,768000,2048,1536,0,24000,0,20000,true,1000)
  oil.begin_frame(1,0)
  assert.equal(oil.metric(1),0,'explicit light scheme')
  assert.equal(oil.metric(2),1)
  assert.equal(oil.metric(5),1,'system appearance still available')
  assert.equal(oil.state_slot(1,1,false),a)
  assert.equal(oil.alive(a),true)
  assert.equal(oil.alive(b),false)
  oil.begin_frame(2,0)
  const fresh=oil.state_slot(1,2,true)
  assert.equal(oil.metric(1),1)
  assert.notEqual(fresh,a)
  assert.notEqual(fresh,b)
  oil.reset()
  assert.equal(oil.alive(fresh),false)
})

test('native-pixel inspection, clipping, pan, cancellation and keyboard focus share one hierarchy',()=>{
  const {oil,node,control,controls,paint}=view()
  const list=()=>{
    const rows=[1,2,3].map(n=>control(n))
    oil.attribute(rows[2],disabled,1)
    const root=node(scroll,[1],[node(column,[],rows)])
    oil.attribute(root,scrollID,oil.state_slot(10,0,false))
    oil.arrange(root)
    paint()
  }
  list()
  assert.deepEqual(controls,[[1,100,40,200,128,false],[2,100,168,200,112,false]])
  assert.equal(oil.pointer(0,180000,10000),0,'safe area')
  assert.equal(oil.pointer(0,180000,120000),-1)
  assert.equal(oil.pointer(3,0,0),-1)
  assert.equal(oil.pointer(1,180000,120000),0)
  assert.equal(oil.pointer(0,180000,120000),-1)
  assert.equal(oil.pointer(1,180000,120000),101)
  assert.equal(oil.key_action(50),102,'single digit key')
  assert.equal(oil.key_action(40),-1)
  assert.equal(oil.key_action(13),101)
  oil.pointer(0,180000,120000)
  assert.equal(oil.pointer(2,180000,40000),-1)
  paint()
  assert.equal(oil.pointer(1,180000,40000),0,'no action after a drag')
  assert.deepEqual(controls[0],[1,100,40,200,48,false])
  assert.equal(oil.wheel(180000,120000,0,1000000),true)
  paint()
  assert.deepEqual(controls,[[2,100,40,200,112,false],[3,100,152,200,128,true]])
  assert.equal(oil.pointer(0,180000,180000),0,'disabled')
  oil.begin_frame(0,0)
  list()
  assert.equal(controls[0][0],2,'scroll position survived rebuilding the view')
  oil.background(true)
  assert.equal(oil.paused(),true)
  assert.equal(oil.pointer(0,180000,120000),0)
  assert.equal(oil.key_action(50),0)
  assert.equal(oil.wheel(180000,120000,0,-80000),false)
  oil.background(false)
  assert.equal(oil.wheel(180000,120000,0,-80000),true)
})

test('Oil picks the fitting candidate, wraps text and derives a grid from its proposed width',()=>{
  const {oil,node,control,controls,runs,paint}=view()
  const wide=control(1,250,20)
  const narrow=node(grid,[10000,10000,0,90000,0],[2,3,4].map(n=>control(n,70,30)))
  const choice=node(fits,[0],[wide,narrow])
  const paragraph=node(text,[9,0,-1])
  oil.attribute(paragraph,1,12000)
  const root=node(column,[],[choice,node(frame,[50000,50000,-1,-1],[paragraph])])
  oil.arrange(root)
  paint()
  assert.equal(oil.present(wide),false)
  assert.equal(oil.present(narrow),true)
  assert.deepEqual(controls.map(c=>c[0]),[2,3,4])
  assert.equal(controls[0][2],controls[1][2])
  assert.equal(controls[0][1],controls[2][1])
  assert.ok(controls[2][2]>controls[0][2])
  assert.deepEqual(runs.map(r=>r.slice(1,3)),[[0,2],[2,3]])
})
