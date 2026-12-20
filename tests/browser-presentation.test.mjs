import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { runInNewContext } from 'node:vm'

const {outputFiles}=buildSync({stdin:{resolveDir:process.cwd(),contents:`
  export * from './web/presentation'
  export {catalog} from './web/catalog'
  export {byId,devices,metrics,profileIndex,deviceRules} from './runtime/devices.mjs'
`},bundle:true,format:'iife',globalName:'ui',write:false})

// These tests need DOM identity and event handlers, without page navigation
// or a guest engine. Keep labels and attached nodes individually inspectable.
class Node {
  children=[]
  attrs={}
  classes=new Set()
  classList={toggle:(name,enabled)=>enabled?this.classes.add(name):this.classes.delete(name)}
  style={setProperty:(key,value)=>{this.style[key]=value},removeProperty:key=>{delete this.style[key]}}
  matches(selector) { return selector.split(',').includes(this.tag) }
  querySelector(key) { return this.nodes().find(n=>n.className===key.slice(1)) }
  constructor(tag) { this.tag=tag }
  append(...children) {
    for (const child of children) {
      if (child instanceof Node) child.parent=this
      this.children.push(child)
    }
  }
  appendChild(child){this.append(child)}
  replaceChildren(...items) { this.children=[];this.append(...items) }
  replaceWith(node) {
    const parent=this.parent
    parent.children[parent.children.indexOf(this)]=node
    node.parent=parent
  }
  setAttribute(key,value) { this.attrs[key]=String(value);if(key==='id')this.id=value }
  get textContent() { return this.children.map(c=>c instanceof Node?c.textContent:c).join('') }
  set textContent(value) { this.replaceChildren(String(value)) }
  nodes() { return [this,...this.children.flatMap(item=>item instanceof Node?item.nodes():[])] }
  all(tag) { return this.nodes().filter(node=>node.tag===tag) }
}
class Button extends Node {}
function shell() {
  const root=new Node('body'), node=tag=>new Node(tag)
  const get=id=>root.nodes().find(n=>n.id===id)
  const put=(id,tag='div')=>{const element=node(tag);element.id=id;root.append(element);return element}
  const doc={createElement:node,createElementNS:(_,tag)=>node(tag),getElementById:get}
  const saved=new Map()
  const api=runInNewContext(outputFiles[0].text+';ui',{document:doc,URL,HTMLElement:Node,HTMLButtonElement:Button,sessionStorage:{setItem:(k,v)=>saved.set(k,v)}})
  return {get,put,root,saved,doc,...api}
}
test('display inspector preserves hinge capture and shows live buffer, FPS and verified source data',()=>{
  const {get,put,inspect,byId,metrics}=shell()
  const body=put('detail-body'), device=byId.get('galaxy-z-fold7')
  const app={id:'demo',title:'%1 <button>',engine:'APK',version:'a',bundle:'org.example',source:'https://example.com/demo',
    android:{activity:'Main',target:35,permissions:['Camera','Location'],nativeLibraries:0,dexCount:2}}
  const changes=[], hinge=new Node('label')
  const model={app,device,display:metrics(device),runtime:'android',fps:57,hinge,sessionId:'tab%3',installed:true,
    frame:v=>changes.push(v),guides:v=>changes.push(v),reference:v=>changes.push(v),
    session:{options:()=>new Node('options'),quality:mode=>mode?changes.push(mode):{mode:'fast'},
      framebuffer:()=>({width:331,height:657}),capture:()=>assert.fail('should use live framebuffer')}}
  inspect(model)
  assert.equal(get('fps').textContent,'≈57 fps')
  assert.equal(get('buffer-size').textContent,'331 × 657')
  assert.deepEqual(body.children.map(c=>c.tag),['section','options','section'])
  assert.ok(body.textContent.includes(app.title))
  assert.ok(body.textContent.includes('Requested permissions (2)CameraLocation'))
  assert.ok(body.textContent.includes('Native libraries0'))
  assert.ok(body.textContent.includes('tab%3'))
  assert.equal(body.all('a')[0].href,app.source)
  const menu=body.all('select')[0]
  assert.equal(menu.value,'fast')
  menu.value='native'
  menu.onchange()
  const inputs=body.all('input')
  assert.equal(inputs.length,3)
  inputs[0].checked=false
  inputs[0].onchange()
  assert.deepEqual(changes,['native',false])
  const geometry=get('geometry'), parent=hinge.parent
  inspect({...model,hingeOnly:true,display:metrics(device,true)})
  assert.equal(parent,hinge.parent)
  assert.equal(menu,body.all('select')[0])
  assert.notEqual(geometry,get('geometry'))
  assert.notEqual(geometry.textContent,get('geometry').textContent)
  inspect({...model,app:{...app,source:'file:///local'},fps:0,session:null})
  assert.equal(get('fps').textContent,'Idle')
  assert.equal(body.all('a').length,0)
  assert.equal(get('buffer-size'),undefined)
})
test('home inspector displays only display and session details with safe layout units',()=>{
  const {put,inspect,byId,metrics}=shell()
  const body=put('detail-body'),device=byId.get('iphone-duo')
  inspect({device,display:metrics(device),content:{width:390,height:764},runtime:'ios',hinge:new Node('label')})
  assert.equal(body.all('section').length,1)
  assert.match(body.textContent,/ pt/)
  assert.match(body.textContent,/Safe area390 × 764/)
  assert.match(body.textContent,/Agent sessionConnecting…/)
})
test('app groups and pins update by platform without replacing focused application rows',()=>{
  const {get,put,renderLibrary,byId}=shell()
  for(const id of ['apps','app-count','pins','device-group','device-options']) put(id)
  const app=(engine,id)=>({id,title:'Build '+id,engine,version:'1.0'})
  const portable=app('Unity','shared'),ios=app('IPA','native'),android=app('APK','apk')
  const apps=[portable,android,ios],rows=new Map(),chosen=[],device=byId.get('galaxy-z-fold7')
  const model={apps,rows,device,choose:d=>chosen.push(d.id),select:a=>chosen.push(a.id)}
  renderLibrary(model)
  const list=get('apps'),pins=get('pins')
  assert.deepEqual(list.all('h3').map(h=>h.textContent),['iOS','Android','iOS & Android'])
  assert.equal(get('app-count').textContent,'3')
  assert.equal(rows.get('apk').all('img')[0].src,'/builds/apk/icon.png')
  assert.equal(pins.children[0].attrs['aria-pressed'],'true')
  const row=rows.get('apk')
  row.onclick()
  pins.children[0].onclick()
  assert.deepEqual(chosen,['apk',device.id])
  renderLibrary({...model,app:android})
  assert.equal(row,rows.get('apk'))
  assert.equal(row.attrs['aria-pressed'],'true')
  assert.equal(get('device-options').textContent,'All Android devices')
  assert.doesNotMatch(pins.textContent,/iPhone|iPad/)
  const pinned=pins.children[0]
  renderLibrary({...model,app:android})
  assert.equal(pins.children[0],pinned)
  renderLibrary({...model,app:ios,device:byId.get('iphone-duo')})
  assert.equal(row.attrs['aria-pressed'],'false')
  assert.equal(rows.get('native').attrs['aria-pressed'],'true')
  assert.equal(get('device-group').textContent,'iOS devices')
  renderLibrary({...model,apps:[portable,android,{...ios,title:'Revised'}],revised:true})
  assert.notEqual(row,rows.get('apk'))
  assert.match(list.textContent,/Revised/)
})
test('device catalog filters physical panels and retires only the current callbacks',()=>{
  const {put,renderCatalog,byId}=shell()
  const results=put('results'),filters=put('filters'),heading=put('heading')
  const chosen=[],device=byId.get('galaxy-z-fold7')
  const model={heading,device,filter:'All',app:{engine:'APK'},query:'Fold7',tab:f=>chosen.push(f),choose:d=>chosen.push(d)}
  renderCatalog(model)
  assert.equal(heading.textContent,'Choose an Android device')
  assert.deepEqual(filters.children.map(c=>c.textContent),['All','Phones','Foldables','Tablets'])
  const row=results.all('button').find(n=>n.attrs['aria-pressed']==='true')
  assert.match(row.textContent,/Outer .*Inner /)
  filters.children[2].onclick()
  row.onclick()
  assert.deepEqual(chosen,['Foldables',device])
  renderCatalog({...model,query:'iPhone'})
  assert.equal(results.textContent,'No devices match your search.')
  renderCatalog({...model,app:{engine:'IPA'},query:'iPhone',filter:'iPhone'})
  assert.equal(heading.textContent,'Choose an iOS device')
  assert.ok(results.all('button').length>0)
  assert.ok(results.all('button').every(btn=>btn.textContent.includes('iPhone')))
  assert.equal(results.scrollTop,0)
})
test('frame CSS follows measured viewport and panel geometry across models, zoom and rotation',()=>{
  const {put,get,windowView,devices,metrics,profileIndex,deviceRules:oil}=shell()
  for(const id of ['device','stage','screen','safe','zoom','minus','plus']) put(id)
  const viewport=put('viewport')
  viewport.clientWidth=947
  viewport.clientHeight=733
  for (const d of devices) for (const open of d.inner?[false,true]:[false]) for(const turn of [false,true]){
    oil.boot_profile(profileIndex(d),open?'open':'','','','')
    const m=metrics(d,open,turn)
    windowView.layout(d,m,'ios',false,false)
    const frame=get('device'), screen=get('screen')
    assert.equal(frame.style.width,oil.case_width()+'px')
    assert.equal(frame.style.left,oil.origin_x()/1e6+'px')
    assert.equal(frame.style['--case-radius'],d.shell==='home'?'36px':undefined)
    assert.equal(frame.attrs['data-pixel-width'],String(m.px))
    assert.equal(frame.attrs['data-pixel-height'],String(m.py))
    assert.equal(frame.className.includes('rotated'),turn)
    assert.equal(frame.className.includes('unfolded'),open)
    assert.equal(frame.className.includes('system-active'),true)
    assert.equal(get('stage').classes.has('android'),d.os==='android')
    assert.equal(get('safe').style.inset,[m.top,m.right,m.bottom,m.left].map(n=>n+'px').join(' '))
    assert.equal(screen.style.height,m.height+'px')
    assert.equal(screen.style.left,oil.inset_x()+'px')
    assert.equal(viewport.classes.has('fitting'),true)
    assert.equal(get('zoom').textContent,'Fit')
    oil.step_zoom(1)
    windowView.layout(d,m,'ios',true,false)
    assert.equal(get('zoom').textContent,Math.round(oil.window_scale()/10000)+'%')
    assert.equal(frame.style.transform,'scale('+oil.window_scale()/1e6+')')
    assert.equal(frame.className.includes('system-active'),false)
    assert.equal(viewport.classes.has('fitting'),false)
  }
})
test('a fold updates the toolbar and only simulator parameters, then returns to home',()=>{
  const {get,put,windowView,byId,metrics,profileIndex,deviceRules:oil,saved,doc}=shell()
  for(const id of ['dev-icon','model','fold','rotate','meta','runtime','retry','reference','load-message','launch-title','launch-icon']) put(id)
  const loading=put('loading'), loader=new Node('div')
  loader.className='loader'
  loading.append(loader)
  const device=byId.get('iphone-duo'),app={id:'foo',title:'%1 <foo>',landscapeOnly:true}
  oil.boot_profile(profileIndex(device),'open','128','1','reference')
  const url=new URL('https://example.test/?device=stale&extra=kept#fragment')
  windowView.location(url.searchParams,device,app)
  for(const [name,value] of Object.entries({extra:'kept',device:device.id,app:'foo',fold:'open',angle:'128',rotate:'1',runtime:'reference'}))
    assert.equal(url.searchParams.get(name),value)
  assert.equal(url.hash,'#fragment')
  windowView.toolbar(device,app,app.title)
  assert.equal(doc.title,app.title+' · '+device.name+' — Web Sim')
  assert.equal(get('rotate').disabled,true)
  assert.equal(get('fold').attrs['aria-label'],'Fold device')
  assert.equal(saved.get('web-sim.fold.'+device.id),'open')
  assert.equal(saved.get('web-sim.last.ios'),device.id)
  windowView.loading(app,'apk',true,'error','Failure')
  assert.equal(get('retry').hidden,false)
  assert.equal(get('reference').hidden,true)
  windowView.loading(app,'apk',true,'error','Failure',['different-build'])
  assert.equal(get('reference').hidden,true)
  windowView.loading(app,'apk',true,'error','Failure',[app.id])
  assert.equal(get('reference').hidden,false)
  assert.equal(get('retry').hidden,false)
  assert.equal(get('load-message').textContent,'Failure')
  assert.equal(loader.hidden,true)
  assert.equal(get('launch-icon').src,'/builds/foo/icon.png')
  windowView.loading(app,'ios',false,'live')
  assert.equal(loading.hidden,true)
  assert.equal(get('reference').hidden,true)
  assert.equal(get('retry').hidden,true)
  const other=byId.get('pixel-7'),m=metrics(other)
  oil.boot_profile(profileIndex(other),'','','','')
  windowView.location(url.searchParams,other)
  assert.equal(url.href,'https://example.test/?device=pixel-7&extra=kept&app=home#fragment')
  windowView.toolbar(other,undefined,'Home')
  assert.equal(get('rotate').disabled,false)
  assert.equal(get('fold').hidden,true)
  windowView.status(other,m,'apk',false,'Home','live')
  assert.equal(get('runtime').textContent,'Android · Home')
  assert.equal(get('meta').attrs['data-state'],'live')
  assert.equal(get('meta').textContent,'Running'+m.px+' × '+m.py+' px')
})

test('toolbar callbacks keep their arguments after nested updates and preserve both pressed states',()=>{
  const {get,put,doc,deviceRules:oil,windowView:view}=shell()
  for(const id of ['home','back','recent','lock','notifications','minus','plus','zoom','picker','all-devices',
    'shortcuts','about','appearance','expand','sound','inspect','details']) put(id)
  const keys=[],steps=[],help=[]
  let pickers=0
  view.controls(k=>{view.settings(true);keys.push(k)},n=>steps.push(n),()=>pickers++,open=>help.push(open))
  for(const id of ['home','back','recent','lock','notifications','minus','plus','zoom','picker','all-devices','shortcuts','about'])
    get(id).onclick()
  assert.deepEqual(keys,['Home','Back','Recents','Lock','Notifications'])
  assert.deepEqual(steps,[-1,1,0])
  assert.equal(pickers,2)
  assert.deepEqual(help,[true,false])
  assert.equal(get('details').hidden,false)
  assert.ok(get('inspect').classes.has('on'))
  view.settings(false)
  assert.equal(get('details').hidden,true)
  assert.ok(!get('inspect').classes.has('on'))
  oil.boot_window(false,false,0,false,false)
  for(const full of [true,false]) {
    doc.fullscreenElement=full?{}:null
    view.fullscreen()
    assert.equal(get('expand').title,oil.full_screen_title(full))
    view.volume()
    assert.equal(get('sound').title,oil.sound_action()+' (M)')
    assert.equal(get('sound').attrs['aria-label'],oil.sound_action())
    oil.toggle_sound()
  }
  doc.documentElement={dataset:{}}
  const meta={}
  doc.querySelector=selector=>{assert.equal(selector,'meta[name=theme-color]');return meta}
  for(const dark of [false,true]) {
    const mode=dark?'dark':'light'
    const model={state:{hardware:{dark}},oil:{appearance_name:()=>mode,appearance_color:()=>dark?'#19191f':'#ffffff',
      appearance_action:()=>dark?'Light':'Dark',appearance_symbol:()=>dark?'Sun':'Moon'}}
    view.appearance(model)
    const icon=get('appearance').children[0]
    assert.equal(doc.documentElement.dataset.theme,mode)
    assert.equal(meta.content,model.oil.appearance_color())
    assert.equal(get('appearance').title,model.oil.appearance_action())
    assert.equal(get('appearance').attrs['aria-pressed'],String(dark))
    view.appearance(model)
    assert.equal(get('appearance').children[0],icon)
  }
})

test('the hinge slider retains the same input while updating the readout and accessible degrees',()=>{
  const {windowView:view,deviceRules:oil}=shell()
  const calls=[]
  const label=view.slider(n=>calls.push(n),()=>calls.push('commit'))
  const input=label.all('input')[0]
  label.lastElementChild=input
  label.firstChild=new Node('#text')
  assert.equal(input.type,'range')
  assert.deepEqual([input.min,input.max,input.attrs['aria-label']],['0','180','Hinge angle'])
  for(const angle of [0,28,105,180]) {
    oil.boot_window(true,true,angle,false,false)
    input.valueAsNumber=angle
    input.oninput()
    view.hinge(label)
    assert.equal(input.value,String(angle))
    assert.equal(input.attrs['aria-valuetext'],angle+' degrees')
    assert.equal(label.firstChild.textContent,'Hinge · '+angle+'°')
    assert.equal(label.all('input')[0],input)
  }
  input.onchange()
  assert.deepEqual(calls,[0,28,105,180,'commit'])
})


test('keyboard routes preserve editing, modal, Escape and native button ownership',()=>{
  const {put,doc,windowView:view}=shell()
  const details=put('details'),toggle=put('rotate'),calls=[]
  let modal=null,drawer=true
  doc.querySelector=selector=>selector==='dialog[open]'?modal:null
  doc.body={classList:{contains:name=>name==='collapsed'&&!drawer}}
  const actions={settings(open){calls.push(['details',open]);details.hidden=!open},
    collapse(closed){calls.push(['drawer',closed]);drawer=!closed},key(code,up){calls.push([code,up])}}
  toggle.click=()=>calls.push('rotate')
  const key=(key,code,extra={})=>view.keyboard({
    key,code,type:'keydown',target:new Node('body'),preventDefault(){calls.push('prevented')},...extra
  },'ios',true,actions)
  details.hidden=false
  for(const overlay of ['details','drawer']) {
    key('Escape','Escape')
    key('Escape','Escape',{repeat:true})
    key('Escape','Escape',{type:'keyup'})
    assert.deepEqual(calls.splice(0),[[overlay,overlay==='drawer']])
  }
  for (const extra of [{ctrlKey:true},{metaKey:true},{altKey:true},{isComposing:true},{target:new Node('input')}])
    key('o','KeyO',extra)
  key('Enter','Enter',{target:new Button('button')})
  key('Tab','Tab')
  modal={}
  key('o','KeyO')
  modal=null
  toggle.hidden=true
  key('o','KeyO')
  toggle.hidden=false
  key('O','KeyO')
  key('O','KeyO',{type:'keyup'})
  key('ArrowUp','ArrowUp')
  key('ArrowUp','ArrowUp',{type:'keyup'})
  assert.deepEqual(calls,['rotate','prevented',['ArrowUp',false],'prevented',['ArrowUp',true]])
})

test('physical key actions meter only inputs that reach the guest and Unity Back goes home once',()=>{
  const {windowView:view}=shell(),calls=[]
  const phone={active:false,key:(...args)=>calls.push(['phone',...args]),go:page=>calls.push(page)}
  const session={key:(...args)=>calls.push(['app',...args])}
  const meter={input:()=>calls.push('input')}
  function press(key,runtime='unity') {
    for(const up of [false,true])view.key(phone,session,meter,runtime,key,up)
  }
  press('Back')
  press('Home','ios')
  press('KeyQ')
  phone.active=true
  press('KeyQ')
  assert.deepEqual(calls,['home',['phone','Home',false],['phone','Home',true],
    'input',['app','KeyQ',false],'input',['app','KeyQ',true],['phone','KeyQ',false],['phone','KeyQ',true]])
})
