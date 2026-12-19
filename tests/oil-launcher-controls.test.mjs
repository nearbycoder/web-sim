import assert from 'node:assert/strict'
import test from 'node:test'
import {runInNewContext} from 'node:vm'
import {buildSync} from 'esbuild'
import {byId,metrics} from '../runtime/devices.mjs'

const script=buildSync({stdin:{contents:`
  export {Phone} from './web/system'
  export {Paint} from './web/paint'
  export {panel} from './web/launcher'
`,resolveDir:process.cwd()},bundle:true,format:'iife',globalName:'browser',write:false}).outputFiles[0].text

function fixture() {
  const drawn=[],backgrounds=[]
  let now=1
  const ctx=new Proxy({
    measureText:text=>({width:Array.from(text).length*10}),
    fillText:(...args)=>drawn.push(args),
    createLinearGradient:()=>({addColorStop(){}}),
    scale:(x,y)=>backgrounds.push([x,y]),
  },{get:(target,k)=>target[k]??(()=>{})})
  const element=()=>({
    style:{},children:[],getContext:()=>ctx,
    append(...nodes){this.children.push(...nodes)},appendChild(node){this.children.push(node)},
    replaceChildren(){this.children=[]},setAttribute(name,value){this[name]=value},
  })
  const sandbox={
    document:{createElement:element,createElementNS:element},window:{addEventListener(){},setTimeout:()=>1},
    crypto,performance:{now:()=>now},sessionStorage:{getItem:()=>null,setItem(){}},clearTimeout,queueMicrotask,
    requestAnimationFrame:()=>1,Image:class {},Path2D:class {},XMLSerializer:class {serializeToString(){return '<svg/>'}},
  }
  runInNewContext(script,sandbox)
  const {Phone,Paint,panel}=sandbox.browser
  const device=byId.get('iphone-15'),display={...metrics(device)}
  const apps=['Alpha','Beta'].map(title=>({id:title,title,engine:'Unity'}))
  const model={device,display,apps,tasks:[...apps],available:[],app:apps[0],session:{capture:()=>null}}
  const launched=[]
  const host={get:()=>model,launch:app=>launched.push(app),screen(){},close(){},preview(){},receive(){},update(){},importBuild(){}}
  const mount=element(),phone=new Phone(host,mount)
  const action=name=>{
    const button=mount.children[1].children.find(b=>b['aria-label']===name)
    assert.ok(button,'Missing button '+name)
    return button.onclick
  }
  return {phone,model,host,action,launched,drawn,backgrounds,ctx,panel,advance:n=>{now+=n},paint:new Paint(element(),display)}
}

test('projected controls and topmost hit agree on signed, half-open bounds',()=>{
  const {paint:p}=fixture()
  p.m={width:100,height:200,px:250,py:500}
  p.hit('under',-1,-1,8,20,()=>{})
  p.hit('over',0,0,4.2,10,()=>{})
  assert.equal(p.target({x:-1,y:-1}).label,'under')
  assert.equal(p.target({x:0,y:0}).label,'over')
  assert.equal(p.target({x:4.2,y:5}).label,'under')
  assert.equal(p.target({x:7,y:5}),undefined)
  assert.equal(p.target({x:0,y:19}),undefined)
  const [a,b]=p.inspect().controls
  assert.deepEqual({...a},{label:'under',x:-2,y:-2,width:20,height:50})
  assert.deepEqual({...b},{label:'over',x:0,y:0,width:11,height:25})
})

test('a nested, failing measurement restores the outer words and retains whole scalars',()=>{
  const {paint:p,drawn,ctx}=fixture()
  const measure=ctx.measureText
  let nested=false
  ctx.measureText=text=>{
    if (!nested) {
      nested=true
      assert.throws(()=>p.label('abcdefgh',0,0,10,400,'black','left',20),/shaping/)
    } else if (text.includes('…') && text.startsWith('a')) throw Error('shaping')
    return measure(text)
  }
  p.wrap('🐋🐋🐋🐋 ok',5,7,30,12,400,'black')
  assert.deepEqual(drawn,[['🐋🐋…',5,7,30],['ok',5,24,30]])
  p.label('🐋'.repeat(33_000),0,0,10,400,'black','left',2)
  assert.equal(drawn.at(-1)[0],'🐋…')
})

test('a saved button uses its rendered row while a permission toggle reads the latest grant',()=>{
  const {phone,launched,model,action}=fixture()
  phone.go('library')
  const open=action('Open Alpha')
  phone.session.text('Beta')
  open()
  action('Open Beta')()
  assert.deepEqual(launched,model.apps)
  phone.go('settings')
  const toggle=action('Alpha notifications')
  phone.services.decide(model.apps[0],'notifications','granted')
  toggle()
  assert.equal(phone.services.decision('Alpha','notifications'),'denied')
})

test('removed notification apps fail before delivery and a later command can still redraw',()=>{
  const {phone,launched,action,model}=fixture()
  phone.go('app')
  phone.services.decide(model.apps[0],'notifications','granted')
  phone.services.deliver(model.apps[0],{title:'Hello'})
  const open=action('Open Hello')
  model.apps.shift()
  assert.throws(open,/App is no longer installed/)
  assert.throws(()=>phone.openNotification(),/Notification not found/)
  assert.equal(launched.length,0)
  phone.deviceChanged()
  assert.equal(phone.active,false)
  assert.throws(()=>phone.answer(true),/No permission prompt/)
  assert.throws(()=>phone.session.text('abc'),/Open Apps to search/)
  phone.go('library')
  action('Open Beta')()
  assert.deepEqual(launched,model.apps)
})

test('wallpaper dimensions are snapshotted even when a host reuses its display object',()=>{
  const {phone,backgrounds,model}=fixture()
  phone.go('home')
  phone.draw()
  assert.equal(backgrounds.length,1)
  model.display.width+=1
  phone.draw()
  assert.equal(backgrounds.length,2)
  model.display.scale+=1
  phone.draw()
  assert.equal(backgrounds.length,3)
})

test('stopwatch formatting uses monotonic time with unbounded minutes and tenths',()=>{
  const {phone,action,advance}=fixture()
  phone.go('clock')
  action('Start')()
  advance(123*60_000+5_999.999)
  action('Stop')()
  assert.ok(phone.session.inspect().text.includes('123:05.9'))
  advance(2)
  action('Start')()
  advance(.001)
  action('Stop')()
  assert.ok(phone.session.inspect().text.includes('123:06.0'))
  action('Reset')()
  assert.ok(phone.session.inspect().text.includes('00:00.0'))
})

test('public panel callbacks survive a nested redraw and a failing task preview',()=>{
  const {phone,host,panel,paint}=fixture()
  host.preview=()=>{throw Error('preview failed')}
  assert.throws(()=>phone.go('recents'),/preview failed/)
  host.preview=()=>null
  let launched
  panel(paint,{
    apple:true,refresh(){},preview:()=>null,
    icons:{app:()=>undefined},labels:{app:()=>{phone.draw();return 'Outside'}},
    checked:()=>false,actions:{launch:i=>{launched=i}},toggle(){},
  },{page:'library',dark:false,scroll:0,apps:1,offers:0,notes:0,tasks:0,focus:0})
  paint.controls.find(c=>c.label==='Open Outside').perform()
  assert.equal(launched,0)
  assert.ok(phone.session.inspect().text.includes('1 of 2'))
})
