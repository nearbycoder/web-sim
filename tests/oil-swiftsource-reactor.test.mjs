import assert from 'node:assert/strict'
import test from 'node:test'
import makeSource from '../runtime/wasm/swiftsource.mjs'

const reactor=host=>makeSource(new Proxy(host,{get:(o,k)=>o[k]??(()=>{})}))

test('the reactor commits Unicode scalars once, stops on rejection and ignores stale jobs',()=>{
  let input='',accept=true,back=false
  const sent=[]
  const ui=reactor({
    reactor_call(name,id){sent.push([name,id]);return back},
    reactor_scalar:i=>input.codePointAt(i),
    reactor_text(code){sent.push(code);return accept},
  })
  const epoch=ui.session_start()
  assert.equal(ui.session_install(epoch),true)
  ui.focus_field(1)
  input='🙂A界'
  assert.equal(ui.reactor_input(input.length),2)
  assert.deepEqual(sent,[0x1f642,65,0x754c])
  sent.length=0
  accept=false
  assert.equal(ui.reactor_input(input.length),0)
  assert.deepEqual(sent,[0x1f642])
  assert.equal(ui.reactor_key(27,false),3)
  back=true
  assert.equal(ui.reactor_key(27,false),2)
  assert.equal(ui.reactor_key(8,true),0)
  assert.equal(ui.reactor_key(8,false),0)
  ui.background(true)
  assert.equal(ui.reactor_job(epoch,5),1)
  assert.equal(ui.reactor_input(input.length),0)
  ui.background(false)
  assert.equal(ui.reactor_job(epoch,-3),2)
  ui.session_start()
  assert.equal(ui.reactor_job(epoch,5),0)
  assert.deepEqual(sent,[0x1f642,['uiBack',0],['uiBack',0],8,['uiResume',-3]])
})

test('Swift paragraph metrics use all style fields and remeasure colliding text identities',()=>{
  const measured=[],painted=[]
  let key=1,single=true
  const ui=reactor({
    token_count:()=>key*0x200000+(single?0x100000:0)+4,
    newline:(_id,index)=>!single&&index===1,
    measure(_id,start,end,size,weight,design,tracking){
      measured.push([start,end,size,weight,design,tracking])
      return (end-start)*size
    },
    text_run:(_id,start,end)=>painted.push([start,end]),
  })
  const draw=(style=[])=>{
    ui.begin_frame(0,0)
    const id=ui.node(1,1,0,-1,0,0)
    if(!style.some(([property])=>property===1))ui.attribute(id,1,15000)
    for(const [property,value] of style)ui.attribute(id,property,value)
    ui.arrange(id)
    painted.length=0
    ui.paint()
  }
  ui.configure(200000,160000,400,320,0,20000,0,20000,true,1000)
  draw()
  assert.deepEqual(painted,[[0,4]])
  assert.equal(measured.length,1)
  draw()
  assert.equal(measured.length,1)
  for(const attributes of [[[1,16000]],[[2,700]],[[3,1]],[[7,10]]])draw(attributes)
  assert.equal(measured.length,5)
  for(let n=1;n<=10;n++){key=1+n*2048;draw()}
  assert.equal(measured.length,15)
  key++;single=false
  draw()
  assert.deepEqual(painted,[[0,1],[2,4]])
})
