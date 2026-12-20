import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import { byId,metrics } from '../runtime/devices.mjs'

// Exercise the browser's list renderer, gesture recognizer, menu hit testing
// and inspection on one logical canvas. No browser, server or network needed.
const {outputFiles}=buildSync({stdin:{contents:`
  export {IOSGestures} from './web/ios-gestures'
  export {iosScene,title} from './web/ios-scene'
  export {iosMenu,iosPull} from './web/ios-menu'
  export {Paint} from './web/paint'
`,resolveDir:process.cwd()},bundle:true,format:'iife',globalName:'ui',write:false})

function fixture(scene,display=metrics(byId.get('iphone-15')),clock=performance) {
  const timers=new Map(),events=[],refreshIDs=[]
  const realm={
    performance:clock,clearTimeout:id=>timers.delete(id),
    window:{setTimeout:(fn,delay)=>{timers.set(fn,delay);return fn}},
    document:{createElementNS:()=>({setAttribute(){},appendChild(){}})},
    XMLSerializer:class {serializeToString(){return '<svg/>'}},
    Image:class {complete=true;naturalWidth=96},
  }
  runInNewContext(outputFiles[0].text,realm)
  const {IOSGestures,iosScene,iosMenu,iosPull,Paint}=realm.ui
  const ctx=new Proxy({measureText:t=>({width:t.length*7})},{get:(o,key)=>o[key]??(()=>{})})
  const p=new Paint({getContext:()=>ctx},display)
  let scroll=0
  const activate=id=>events.push(id),repaint=()=>{}
  const g=new IOSGestures({controls:()=>p.controls,scroll:()=>scroll,pan:n=>scroll=Math.max(0,n),activate,
    repaint,refresh:id=>{events.push('refresh');refreshIDs.push(id)},back:()=>events.push('back')})
  function draw(dark=false) {
    p.controls=[];p.text=[]
    g.beginPaint()
    const args={paint:p,scene,images:{},scroll:scroll-g.overscroll,activate,repaint,dark,sheetOffset:g.sheetOffset,refreshArea:g.refreshArea,back:()=>events.push('back'),
      row:node=>g.rows.set(p.controls.at(-1),node),swipe:g.swipe,pressed:g.pressed?.label}
    iosScene(args)
    if(g.overscroll)iosPull(args,g)
    if(g.menu)iosMenu(args,g.menu)
  }
  const point=c=>({x:c.x+c.width/2,y:c.y+c.height/2})
  const at=label=>point(p.controls.find(hit=>hit.label===label))
  const tap=q=>{g.touch('down',q);g.touch('up',q);draw()}
  const hold=q=>{
    g.touch('down',q)
    assert.equal(timers.size,1)
    for(const [fn,delay] of timers) {
      assert.ok(delay>=400&&delay<=550)
      timers.delete(fn);fn()
    }
    draw(true)
  }
  const drag=(q,dx,dy)=>{
    g.touch('down',q)
    for(const k of [.25,.5,1]){
      g.touch('move',{x:q.x+dx*k,y:q.y+dy*k})
      draw()
    }
    g.touch('up',{x:q.x+dx,y:q.y+dy})
    draw()
  }
  g.frame(scene)
  draw()
  return {g,p,draw,timers,events,refreshIDs,point,at,tap,hold,drag,title:realm.ui.title,scroll:()=>scroll}
}

const button=(action,text,system)=>({kind:'button',action,children:[{kind:system?'label':'text',text,system}]})
const row=id=>({kind:'link',action:id,children:[{kind:'text',text:'Repeated row'}],
  menu:[button(id+1,'One','pin'),button(id+2,undefined,'archivebox'),
    {...button(id+3,'Hidden'),hidden:true},{...button(id+4,'Disabled'),disabled:true}],
  trailing:[button(id+5,'Trailing')],leading:[button(id+6,'Leading')],leadingFullSwipe:true})
const listing=()=>({tree:[{collection:'list',refreshable:true,elements:[row(10),row(20)]}]})

test('a sheet grabber follows the finger and never refreshes the list behind it',()=>{
  const scene=listing()
  const modal={sheet:1,elements:[button(30,'Child')]}
  scene.tree.push(modal)
  // This test isolates distance thresholds. Rendering time under load can
  // turn the same scripted 46-point drag into a velocity-driven dismissal.
  let ms=0
  const {g,p,draw,events,at,drag}=fixture(scene,undefined,{now:()=>ms+=120})
  const start=at('Dismiss sheet')
  g.touch('down',start)
  g.touch('move',{...start,y:start.y+46})
  draw()
  assert.equal(at('Dismiss sheet').y,start.y+46)
  g.touch('up',{...start,y:start.y+46})
  draw()
  assert.equal(at('Dismiss sheet').y,start.y)
  drag(at('Child'),0,130)
  assert.deepEqual(events,[])
  drag(start,0,105)
  assert.deepEqual(events,['back'])
  assert.equal(g.sheetOffset,0)
  modal.dismissDisabled=true
  g.frame(scene)
  draw()
  assert.ok(!p.controls.some(c=>c.label==='Dismiss sheet'))
  drag(start,0,105)
  assert.deepEqual(events,['back'])
})

test('long presses target the correct duplicate row and have modal, clipped hit areas',()=>{
  const {g,p,draw,events,hold,at,tap,point}=fixture(listing())
  const second=point(p.controls[1])
  hold(second)
  g.touch('up',second)
  draw()
  assert.deepEqual(Array.from(p.inspect().controls,c=>c.label),['One','archivebox'])
  assert.ok(!p.inspect().text.includes('Hidden'))
  for(const hit of p.inspect().controls) {
    assert.ok(hit.x>=0 && hit.x+hit.width<=p.m.px)
    assert.ok(hit.y>=p.m.top*p.m.scale && hit.y+hit.height<=(p.m.height-p.m.bottom)*p.m.scale)
  }
  tap(at('archivebox'))
  assert.deepEqual(events,[22])
  hold(second)
  g.touch('move',at('One'))
  g.touch('up',at('One'))
  assert.deepEqual(events,[22,21])
  draw()
  hold(second)
  g.touch('up',second)
  tap({x:16,y:66})
  assert.equal(g.menu,undefined)
  assert.deepEqual(events,[22,21])
})

test('drag direction locks, cancel stops a hold, and full swipe obeys the guest flag',()=>{
  const {g,p,draw,events,timers,point,drag,at,tap,scroll}=fixture(listing())
  const q=point(p.controls[0])
  g.touch('down',q)
  g.cancel()
  assert.equal(timers.size,0)
  tap(q)
  drag(q,-95,2)
  assert.equal(g.swipe.id,10)
  assert.ok(g.swipe.offset<0)
  assert.equal(scroll(),0)
  tap(at('Trailing'))
  assert.deepEqual(events,[10,15])
  drag(q,72,-3)
  assert.ok(g.swipe.offset>0)
  tap(q)
  assert.equal(g.swipe,undefined)
  drag({...q,x:330},-308,2)
  assert.equal(g.swipe.id,10)
  tap(at('Trailing'))
  drag({...q,x:30},330,0)
  assert.equal(g.swipe,undefined)
  assert.deepEqual(events,[10,15,15,16])
  drag(q,11,-60)
  assert.equal(scroll(),60)
  assert.equal(timers.size,0)
  assert.equal(g.swipe,undefined)
  draw()
})

test('pulling beyond the top refreshes once and waits for a frame',()=>{
  const scene=listing()
  const {g,p,point,drag,events}=fixture(scene)
  const q=point(p.controls[0])
  drag(q,0,46)
  assert.deepEqual(events,[])
  drag(q,0,104)
  assert.equal(g.refreshing,true)
  drag(q,0,104)
  assert.deepEqual(events,['refresh'])
  g.frame(scene)
  assert.equal(g.refreshing,false)
  scene.tree[0].refreshable=false
  g.frame(scene)
  drag(q,0,104)
  assert.deepEqual(events,['refresh'])
})

test('worker menus scroll independently and outside taps dismiss exactly once',()=>{
  const scene={...listing(),menu:Array.from({length:18},(_,i)=>button(i+1,'Option '+i))}
  const {g,draw,p,tap,events,scroll}=fixture(scene,metrics(byId.get('iphone-se-1'),false,true))
  assert.ok(g.menu.limit>0)
  assert.ok(!p.inspect().text.includes('Option 17'))
  g.wheel(1000)
  draw()
  assert.ok(p.inspect().text.includes('Option 17'))
  assert.equal(scroll(),0)
  tap({x:15,y:160})
  assert.equal(g.menu,undefined)
  assert.deepEqual(events,['back'])
})

test('a transient worker menu retains its full action ID through rendering and touch',()=>{
  const id=0x100000000+11
  const {at,tap,events,p}=fixture({...listing(),menu:[button(id,'Select option')]})
  assert.deepEqual(Array.from(p.inspect().controls,c=>c.label),['Select option'])
  tap(at('Select option'))
  assert.deepEqual(events,[id])
})

const axolotl='.work/github-ipas/Axolotl-iOS.ipa'
test('Axolotl settings retain the tapped row as the font menu anchor and dispatch real option actions',{
  skip:!existsSync(axolotl)&&'Axolotl development IPA is unavailable',
},async t=>{
  const {Views}=await import('../runtime/ios/views.mjs')
  const {loadOil}=await import('../runtime/ios/oil.mjs')
  const {loadUnicorn}=await import('../runtime/ios/unicorn.mjs')
  const {unpackIPA}=await import('../runtime/ios/package.mjs')
  const {default:MUnicorn}=await import('@alexaltea/unicorn-js/aarch64')
  const {app,binary,resources,images}=await unpackIPA(await readFile(axolotl))
  const oil=await loadOil(await readFile('public/ios.wasm'))
  const display=metrics(byId.get('iphone-duo'))
  const blocked=()=>assert.fail('Unexpected external request')
  const guest=new Views(await loadUnicorn(MUnicorn),binary,{oil,bundle:app.bundle,display,app,resources,images,
    request:blocked,webSocket:blocked,authenticate:blocked,openURL:blocked})
  t.after(()=>guest.close())
  guest.launch(app.bundle)
  const frame=()=>({tree:guest.tree,menu:guest.menu?.elements,canGoBack:guest.canGoBack})
  const scene=frame()
  const {g,p,events,tap,point,draw}=fixture(scene,display)
  const selection=title=>guest.tree.find(page=>page.type==='AppearanceSettings')?.elements
    .find(e=>e.kind==='picker'&&e.text===title)?.children.find(e=>e.selected)?.text
  for(const label of ['Settings','Dark','Font','New York','Light','Font','Menlo']){
    const row=p.controls.find(hit=>hit.label===label)
    assert.ok(row,label)
    tap(point(row))
    assert.equal(events.length,1,label)
    guest.activate(events.pop())
    Object.assign(scene,frame())
    g.frame(scene)
    draw()
    if(label==='Font'){
      assert.equal(g.menu.items.length,9)
      for(const field of ['x','y','width','height'])assert.equal(g.menu.anchor[field],row[field])
      assert.ok(!p.controls.some(hit=>hit.label==='Font'))
    }else if(label!=='Settings'){
      assert.equal(g.menu,undefined)
      assert.equal(selection(['Dark','Light'].includes(label)?'Appearance':'Font'),label)
    }
  }
})

const demo=process.env.WEB_SIM_TEST_DEMO_IPA
async function openOfflineDemo(t,display) {
  const {Views}=await import('../runtime/ios/views.mjs')
  const {loadOil}=await import('../runtime/ios/oil.mjs')
  const {unpackIPA}=await import('../runtime/ios/package.mjs')
  const {default:MUnicorn}=await import('@alexaltea/unicorn-js/aarch64')
  const {app,binary,resources}=await unpackIPA(await readFile(demo))
  const oil=await loadOil(await readFile('public/ios.wasm'))
  const guest=new Views(await MUnicorn(),binary,{oil,bundle:app.bundle,display,app,resources,
    request:()=>({error:-1009}),permissions:{notifications:'denied'}})
  t.after(()=>guest.close())
  guest.launch(app.bundle)
  guest.advance()
  const demoButton=guest.tree.flatMap(p=>p.elements).find(e=>e.children?.some(n=>/Try demo/i.test(n.text)))
  const home=fixture({tree:guest.tree},display)
  const demoHit=home.p.controls.find(hit=>/Try demo/i.test(hit.label))
  assert.ok(demoHit?.width>0&&demoHit.height>0)
  home.tap(home.point(demoHit))
  assert.deepEqual(home.events,[demoButton.action])
  guest.activate(home.events[0])
  return guest
}

test('an offline toolbar menu delivers the rendered Settings action and Back restores the toolbar',{skip:!demo},async t=>{
  const display=metrics(byId.get('iphone-15'))
  const guest=await openOfflineDemo(t,display)
  const screen=()=>fixture({tree:guest.tree,menu:guest.menu?.elements,canGoBack:guest.canGoBack},display)
  const root=screen()
  root.tap(root.at('More'))
  guest.activate(root.events.at(-1))
  const menu=screen()
  const labels=menu.p.inspect().controls.map(c=>c.label)
  assert.ok(labels.includes('Search everything')&&labels.includes('Connectors')&&labels.includes('Settings'))
  const settings=guest.menu.elements.find(n=>menu.title(n)==='Settings')
  menu.tap(menu.at('Settings'))
  assert.equal(menu.events.at(-1),settings.action)
  guest.activate(menu.events.at(-1))
  assert.equal(guest.sheets.length,1)
  assert.ok(screen().p.inspect().controls.some(c=>c.label==='Done'))
  guest.back()
  assert.equal(guest.sheets.length,0)
  assert.equal(guest.canGoBack,false)
  assert.ok(screen().p.inspect().controls.some(c=>c.label==='More'))
})

test('an offline guest exposes real context and swipe actions on compact and wide screens',{skip:!demo},async t=>{
  const guest=await openOfflineDemo(t,metrics(byId.get('iphone-15')))
  for(const id of ['iphone-15','ipad-air-13','iphone-duo']) {
    const display=metrics(byId.get(id),id==='iphone-duo')
    guest.options.display=display;guest.options.tablet=display.pad
    guest.begin();guest.refresh();guest.advance()
    const {g,p,point,hold,tap,drag,draw,events,refreshIDs}=fixture({tree:guest.tree},display)
    const [hit,first]=[...g.rows.entries()].find(([,node])=>node.menu?.length&&node.leading?.length&&node.trailing?.length)
    const q=point(hit)
    hold(q);g.touch('up',q)
    assert.equal(p.controls.length,first.menu.filter(n=>n.action&&!n.disabled&&!n.hidden).length)
    tap(point(p.controls[0]))
    for(const direction of [-1,1]){
      drag(q,direction*78,2)
      const target=p.controls.find(c=>c.y===hit.y&&!g.rows.has(c))
      assert.ok(target?.label)
      tap(point(target))
    }
    draw()
    assert.deepEqual(events,[first.menu[0].action,first.trailing[0].action,first.leading[0].action])
    assert.ok(events.every(action=>guest.actions.has(action)))
    if(id!=='iphone-15')continue
    // Dispatch the selected controls against a disposable guest. Resolve
    // the row again after each mutation, since SwiftUI rebuilds action IDs.
    const find=()=>[...g.rows].find(([h,node])=>h.label===hit.label&&node.menu?.length)
    const update=()=>{
      guest.activate(events.at(-1))
      g.frame({tree:guest.tree})
      draw()
    }
    for(const kind of ['menu','leading']){
      const name=()=>find()[1][kind][0].children[0].text
      const initial=name()
      for(let n=0;n<2;n++){
        const at=point(find()[0])
        if(kind==='menu'){hold(at);g.touch('up',at)}
        else drag(at,76,0)
        tap(point(p.controls.find(c=>c.label===name())))
        update()
        assert.equal(name()===initial,n===1)
      }
    }
    drag(point(find()[0]),-75,0)
    tap(point(p.controls.find(c=>c.label===first.trailing[0].children[0].text)))
    update()
    assert.ok(!find())
    drag(point([...g.rows.keys()][0]),0,104)
    assert.equal(events.at(-1),'refresh')
    assert.ok(refreshIDs.at(-1)>0)
    assert.equal(refreshIDs.at(-1),guest.tree.find(p=>p.refreshable).refreshID)
    guest.pullRefresh(refreshIDs.at(-1))
    assert.ok(guest.tree.some(page=>page.collection==='list'))
  }
})

test('the guest demo navigates from rendered Duo controls through a reply to a live supplementary pane',{skip:!demo},async t=>{
  const display=metrics(byId.get('iphone-duo'),true)
  const guest=await openOfflineDemo(t,display)
  // The split ancestor supplies a toolbar control before its detail
  // has content. Collapsing the list must leave that control available.
  for(const expanded of [true,false]){
    const split=fixture({tree:guest.tree},display)
    const side=guest.tree.find(page=>page.column==='sidebar'&&page.columnWidth)
    assert.equal(!!side,expanded)
    const toggle=guest.tree.flatMap(p=>p.elements).find(n=>!n.hidden&&n.placement==='topBarLeading'&&
      n.children?.some(c=>c.system==='sidebar.left'))
    const control=split.p.controls.find(hit=>hit.label===split.title(toggle))
    assert.ok(control&&control.x>=display.left+(side?.columnWidth||0))
    split.tap(split.point(control))
    assert.equal(split.events.at(-1),toggle.action)
    guest.activate(toggle.action)
  }
  const {g,point,tap,events}=fixture({tree:guest.tree},display)
  const [hit,first]=[...g.rows].find(([,node])=>node.menu?.length&&node.leading?.length&&node.trailing?.length)
  // Drive the actual selected row and the guest's trailing sidebar
  // control using the same rendered bounds as a browser touch.
  tap(point(hit))
  assert.equal(events.at(-1),first.action)
  guest.activate(events.at(-1))
  const hasReply=()=>guest.tree.some(page=>page.type==='ReplyActionsRow')
  for(let i=0;i<12&&!hasReply();i++){
    const timer=guest.waiters.filter(w=>w.reason==='dispatch'&&w.until-performance.now()<1000)
      .sort((a,b)=>a.until-b.until)[0]
    if(!timer)break
    assert.ok(guest.resume(timer))
    guest.advance()
  }
  assert.ok(hasReply())
  const editor=fixture({tree:guest.tree},display)
  const button=guest.tree.find(page=>page.type==='ChatScreen').elements
    .find(e=>e.children?.some(c=>c.system==='sidebar.trailing'))
  editor.tap(editor.at(editor.title(button)))
  assert.equal(editor.events.at(-1),button.action)
  guest.activate(editor.events.at(-1))
  const panel=fixture({tree:guest.tree},display)
  const right=guest.tree.find(page=>page.column==='supplementary'&&page.columnWidth)
  assert.ok(right)
  const edge=display.width-display.right-right.columnWidth
  assert.ok(panel.p.controls.some(c=>c.x>=edge&&c.x+c.width<=display.width-display.right+.01))
  assert.ok(panel.p.controls.some(c=>c.x>=display.width-display.right))
})
