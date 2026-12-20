import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import {runInNewContext} from 'node:vm'
import {buildSync} from 'esbuild'
import {byId,metrics} from '../runtime/devices.mjs'

// Exercise the same Oil projection, canvas adapter and hit ordering used by
// a live simulator. Only the canvas surface and font metrics are substituted.
const script = buildSync({stdin:{contents:`
  export {iosScene,title} from './web/ios-scene'
  export {editorIndex} from './web/ios-draw'
  export {IOSGestures} from './web/ios-gestures'
  export {iosMenu} from './web/ios-menu'
  export {iosSymbol} from './web/ios-symbols'
  export {IOSScroll} from './web/ios-scroll'
  export {Paint} from './web/paint'
`,resolveDir:process.cwd()},bundle:true,format:'iife',globalName:'ui',write:false})
const realm = {Path2D:class {constructor(path){this.path=path}},clearTimeout,window:{setTimeout}}
runInNewContext(script.outputFiles[0].text,realm)
const {iosScene,IOSScroll,Paint} = realm.ui
const phone = metrics(byId.get('iphone-18-pro'))
const closed = metrics(byId.get('iphone-duo'))
const open = metrics(byId.get('iphone-duo'),true)
const pad = metrics(byId.get('ipad-pro-13-m5'))
const span = d => d.width-d.left-d.right
const label = (text,action,extra={}) => ({kind:'label',text,action,...extra})
const button = (text,action) => ({kind:'button',text,action})

function draw(scene, display, scrolls=new IOSScroll(), options={}) {
  const {gesture,...settings}=options
  const actions=[],labels=[],paths=[],rows=[],refresh=[],lines=[],boxes=[]
  const ctx=new Proxy({
    measureText:s=>({width:Array.from(s).length*7}),
    fillText:(text,x,y)=>labels.push({text,x,y}),
    stroke:p=>{if (p?.path) paths.push(p.path)},
    fill:p=>{if (p?.path) paths.push(p.path)},
  },{get:(o,k)=>o[k]??(()=>{})})
  const paint=new Paint({getContext:()=>ctx},display)
  const line=paint.line.bind(paint),box=paint.box.bind(paint)
  paint.line=(...args)=>{lines.push(args);return line(...args)}
  paint.box=(...args)=>{boxes.push(args);return box(...args)}
  scrolls.update(scene,display)
  gesture?.beginPaint()
  const range=iosScene({scene,paint,images:{},scrolls,scroll:scrolls.position(),dark:false,
    activate:id=>actions.push(id),focus:n=>actions.push('focus '+n.action),back:()=>actions.push('back'),
    row:n=>{rows.push(n);gesture?.rows.set(paint.controls.at(-1),n)},accessory:gesture,
    refreshArea:(...args)=>refresh.push(args),repaint(){},...settings})
  const hit=s=>paint.controls.find(n=>n.label===s)
  const tap=s=>{
    const c=hit(s)
    assert.ok(c,'Missing '+s)
    const resolved=paint.target({x:c.x+c.width/2,y:c.y+c.height/2})
    assert.equal(resolved,c,'Occluded '+s)
    resolved.perform()
  }
  return {actions,paint,paths,labels,rows,refresh,range,hit,tap,lines,boxes}
}

const names=['sidebar','detail','supplementary']
const areas=['sidebar','content','supplementary']
function split(widths, count=1) {
  const pages=names.map((column,i)=>({
    type:'Page'+i,column,columnWidth:widths[i],collection:'list',refreshable:true,refreshID:i+1,
    elements:[{kind:'title',text:'Column '+i},
      ...Array.from({length:count},(_,j)=>({kind:'link',text:column+' '+j,action:100*(i+1)+j}))]
  }))
  return {canGoBack:widths[0]===0,tree:[{type:'Root',elements:[]},...pages]}
}

test('only the visible split column owns taps, refresh and scroll on compact devices',()=>{
  for (const display of [phone,closed]) {
    const scrolls=new IOSScroll()
    for (const active of [0,1,2,1,0]) {
      const scene=split(names.map((_,i)=>i===active?span(display):0),50)
      const current=draw(scene,display,scrolls)
      assert.equal(scrolls.active,areas[active])
      assert.ok(current.range>0)
      assert.deepEqual(current.refresh.map(s=>s[0]),[active+1])
      for (const [i,column] of names.entries()) {
        assert.equal(!!current.hit(column+' 0'),i===active)
        assert.equal(current.paint.text.includes('Column '+i),i===active)
      }
      current.tap(names[active]+' 0')
      assert.equal(!!current.hit('Back'),active!==0)
      if (active!==0) current.tap('Back')
      assert.deepEqual(current.actions,active===0?[100]:[100*(active+1),'back'])
    }
  }
})

test('a collapsed middle list cannot cover the foreground editor or leak tabs',()=>{
  const scene=split([0,0,span(closed)])
  scene.tree[2].elements.push({kind:'tabbar',children:[button('Hidden tab',92)]})
  scene.tree[3].elements=[{kind:'field',action:44,text:'Write',multiline:true},
    {...button('Options',47),placement:'topBarTrailing'}]
  const current=draw(scene,closed)
  assert.equal(current.hit('Hidden tab'),undefined)
  assert.equal(current.hit('detail 0'),undefined)
  current.tap('Write')
  current.tap('Options')
  current.tap('Back')
  assert.deepEqual(current.actions,['focus 44',47,'back'])
})

test('scroll history survives collapse, a sheet, and expansion back to independent columns',()=>{
  const scrolls=new IOSScroll()
  const expanded=split([240,span(open)-480,240],60)
  draw(expanded,open,scrolls)
  for (const [x,offset] of [[100,81],[350,126],[open.width-open.right-5,212]]) {
    scrolls.select(x)
    scrolls.pan(offset)
  }
  const compact=split([span(closed),0,0],60)
  const side=draw(compact,closed,scrolls)
  assert.equal(scrolls.active,'sidebar')
  assert.equal(scrolls.position(),81)
  assert.equal(side.hit('sidebar 0'),undefined)
  const sheet=draw({...compact,tree:[...compact.tree,{type:'Prompt',sheet:1,elements:[button('Apply',300)]}]},closed,scrolls)
  assert.equal(scrolls.active,'sheet')
  assert.equal(sheet.hit('sidebar 2'),undefined)
  sheet.tap('Apply')
  assert.deepEqual(sheet.actions,[300])
  draw(compact,closed,scrolls)
  assert.equal(scrolls.active,'sidebar')
  draw(expanded,open,scrolls)
  assert.deepEqual(areas.map(area=>scrolls.position(area)),[81,126,212])
})

test('direct and wrapped labels render their own symbol, badge and exact action',()=>{
  const scene=split([240,span(pad)-240,0])
  scene.tree[1].elements=[
    label('Available',21,{system:'folder',badge:12,selected:true}),
    {kind:'link',action:22,children:[label('Pending',undefined,{system:'calendar',badge:5})]},
    label('Finished',23,{badge:0}),
    {kind:'link',action:24,children:[label('Inbox'),{kind:'text',text:'101'}]},
  ]
  const current=draw(scene,pad)
  const at=s=>current.labels.find(n=>n.text===s)
  for (const [title,count] of [['Available','12'],['Pending','5']]) {
    assert.ok(at(count))
    assert.equal(at(title).y,at(count).y)
    assert.ok(at(title).x>at('Finished').x)
    assert.ok(at(title).x<at(count).x && at(count).x<240)
    current.tap(title)
  }
  assert.ok(current.paths.length>=2)
  assert.equal(at('0'),undefined)
  assert.equal(at('Inbox').y,at('101').y)
  assert.ok(at('Inbox').x<at('101').x)
  assert.equal(current.hit('101'),undefined)
  current.tap('Inbox')
  assert.deepEqual(current.actions,[21,22,24])
})

test('swipe targets stay inside the owning column even during an overshooting drag',()=>{
  for (const display of [open,pad]) {
    const widths=[190,220,span(display)-410]
    const scene=split(widths)
    const row=scene.tree[2].elements[1]
    row.leading=[button('Flag',711)]
    row.trailing=[button('File',712),button('Move',713)]
    for (const offset of [420,-510]) {
      const current=draw(scene,display,new IOSScroll(),{swipe:{id:row.action,offset}})
      for (const name of offset>0?['Flag']:['File','Move']) {
        const hit=current.hit(name)
        assert.ok(hit.x>=display.left+190 && hit.x+hit.width<=display.left+410)
        current.tap(name)
      }
      assert.deepEqual(current.actions,offset>0?[711]:[712,713])
    }
  }
})

test('nested list rows keep independent tap targets and ignore label owners, sheets and collapsed siblings',()=>{
  const scene=split([240,span(pad)-240,0])
  const child=(parent,elements,extra={})=>({type:'Child',parent,elements,...extra})
  const item=(text,action)=>({kind:'text',text,action})
  scene.tree.push(
    child(2,[item('Editable',31),{kind:'image',system:'doc.text',action:31}]),
    child(2,[item('Next',32)]),
    child(4,[{kind:'button',action:33,children:[],accessibility:'Mark finished'}]),
    child(5,[{kind:'button',action:34,children:[{kind:'image',system:'checkmark'}],accessibility:'Undo'}]),
    child(2,[item('Not a row',41)],{owner:31}),
    child(8,[item('Not a child',42)]),
    child(3,[item('Collapsed',43)],{column:'supplementary',columnWidth:0}),
    child(2,[item('Other column',44)],{column:'sidebar'}),
    child(2,[item('Heading',0),{kind:'button',action:35,children:[item('Match',0),{kind:'text',text:'Context',font:{size:13}}]}]),
  )
  const saved=structuredClone(scene)
  const layout=new Map()
  for (const dark of [false,true]) {
    const current=draw(scene,pad,new IOSScroll(),{layout,dark})
    for (const [main,accessory] of [['Editable','Mark finished'],['Next','Undo']]) {
      const a=current.hit(main), b=current.hit(accessory)
      assert.ok(a&&b)
      assert.ok(a.x>=240 && a.x+a.width<=b.x && b.x+b.width<=pad.width-pad.right)
      assert.equal(a.y+a.height/2,b.y+b.height/2)
      current.tap(main)
      current.tap(accessory)
    }
    current.tap('Match')
    assert.deepEqual(current.actions,[31,33,32,34,35])
    assert.equal(current.paint.controls.filter(c=>c.label==='Editable').length,1)
    for (const hidden of ['Not a row','Not a child','Collapsed','Other column']) assert.equal(current.hit(hidden),undefined)
    assert.deepEqual(scene,saved)
  }
})

test('common split-view system images have distinct vector paths',()=>{
  const {paint,paths}=draw({tree:[]},phone)
  const names=['calendar','checklist','note.text','tag','tag.slash','checkmark.square','circle','circle.circle',
    'ellipsis.circle','flag','pin.fill','arrow.right.circle','tray.fill',
    'number','bold','italic','strikethrough','highlighter','list.bullet','list.number','text.quote',
    'chevron.left.forwardslash.chevron.right','curlybraces','link','text.badge.plus','tablecells','minus',
    'increase.indent','decrease.indent','paperclip','keyboard.chevron.compact.down']
  const signatures=new Set()
  for (const symbol of names) {
    paths.length=0
    assert.equal(realm.ui.iosSymbol(paint,symbol,0,0,24,'#111'),true,symbol)
    assert.ok(paths.length)
    signatures.add(paths.join(' '))
  }
  assert.equal(signatures.size,names.length)
})

test('a standalone multiline detail uses the full pane and long content remains scrollable',()=>{
  for (const display of [phone,closed,open,pad]) {
    const small=span(display)<600
    const widths=small?[0,0,span(display)]:[210,260,span(display)-470]
    const scene=split(widths)
    const field={kind:'field',action:81,text:'Notes',multiline:true}
    scene.tree[3].elements=[{...button('Share',82),placement:'primaryAction'},field]
    const base=draw(scene,display)
    const hit=base.hit('Notes')
    assert.ok(hit.height>(display.height-display.top-display.bottom)*.8)
    assert.ok(hit.x>=display.left+widths[0]+widths[1])
    assert.ok(hit.x+hit.width<=display.width-display.right)
    assert.ok(hit.y+hit.height<=display.height-display.bottom)
    base.tap('Notes')
    assert.deepEqual(base.actions,['focus 81'])
    const scrolls=new IOSScroll()
    field.value='A full line of editable text.\n'.repeat(180)
    draw(scene,display,scrolls)
    scrolls.select(hit.x+10)
    assert.equal(scrolls.active,'supplementary')
    assert.ok(scrolls.max()>1000)
    scrolls.pan(scrolls.max())
    const end=draw(scene,display,scrolls)
    assert.ok(end.hit('Notes').y>=display.top)
    end.tap('Notes')
    assert.deepEqual(end.actions,['focus 81'])
    const sheet=draw({tree:[{type:'Modal',sheet:1,elements:[field]}]},display)
    assert.ok(sheet.hit('Notes').height<=255)
    scene.tree[3].elements.push(button('Archive',83))
    assert.ok(draw(scene,display).hit('Notes').height<=255)
  }
})

test('actionable rows with a title, preview text and metadata give each its own line',()=>{
  const scene=split([240,280,span(pad)-520])
  scene.tree.push({type:'Entry',parent:2,column:'detail',columnWidth:280,elements:[
    {kind:'text',text:'An entry',font:{size:17},action:41,selected:true},
    {kind:'text',text:'A longer summary that extends past the width of this column.',font:{size:15}},
    {kind:'text',text:'Earlier today'},{kind:'image',system:'pin.fill'},{kind:'image',system:'circle.dashed'}
  ]})
  const current=draw(scene,pad)
  const hit=current.hit('An entry')
  const lines=current.labels.filter(p=>p.y>=hit.y&&p.y<hit.y+hit.height&&p.x>=hit.x&&p.x<hit.x+hit.width)
  assert.equal(lines.length,3)
  assert.equal(lines[0].text,'An entry')
  assert.ok(lines[1].text.startsWith('A longer'))
  assert.equal(lines[2].text,'Earlier today')
  assert.ok(lines[0].y<lines[1].y&&lines[1].y<lines[2].y)
  current.tap('An entry')
  assert.deepEqual(current.actions,[41])
})

async function offlineDevice(t,file,display) {
  let bytes
  try {bytes=await readFile('.work/github-ipas/'+file)}
  catch (error) {
    if (error.code!=='ENOENT') throw error
    t.skip('Missing optional local development IPA')
    return
  }
  const {default:MUnicorn}=await import('@alexaltea/unicorn-js/aarch64')
  const {Views}=await import('../runtime/ios/views.mjs')
  const {loadOil}=await import('../runtime/ios/oil.mjs')
  const {unpackIPA}=await import('../runtime/ios/package.mjs')
  const {loadUnicorn}=await import('../runtime/ios/unicorn.mjs')
  const {app,binary,resources,images}=await unpackIPA(bytes)
  const oil=await loadOil(await readFile('public/ios.wasm'))
  const deny=t.mock.fn(()=>assert.fail('Offline guest requested network access'))
  const guest=new Views(await loadUnicorn(MUnicorn),binary,{oil,app,bundle:app.bundle,resources,images,
    display,tablet:display.pad,storage:{},online:false,airplane:true,request:deny,nwTransport:deny,
    webSocket:deny,authenticate:deny,openURL:deny})
  t.after(()=>{guest.close();assert.equal(deny.mock.callCount(),0)})
  guest.launch(app.bundle)
  const scrolls=new IOSScroll()
  const frame=options=>draw({tree:guest.tree,canGoBack:guest.canGoBack},display,scrolls,options)
  const field=()=>guest.tree.filter(p=>p.columnWidth!==0).flatMap(p=>p.elements).find(n=>n.inputAccessoryView)
  return {
    frame,field,
    accessory(system,location,length,menuTitle){
      const current=field()
      const tool=current.inputAccessoryView.find(n=>n.system===system)
      const name=realm.ui.title(tool)
      const activated=[]
      let painted
      const activate=id=>activated.push(id)
      const redraw=()=>{
        painted=frame({focused:current.action,query:current.value,gesture,activate})
        if (gesture.menu)realm.ui.iosMenu({paint:painted.paint,dark:false,activate},gesture.menu)
      }
      const gesture=new realm.ui.IOSGestures({controls:()=>painted.paint.controls,scroll:()=>0,repaint:redraw,
        activate,back:()=>assert.fail('Unexpected Back'),pan:()=>assert.fail('Unexpected pan')},scrolls.ui)
      const center=c=>({x:c.x+c.width/2,y:c.y+c.height/2})
      redraw()
      if(!painted.hit(name)){
        const input=painted.hit('Text field'),y=input.y+input.height+22
        for(let n=0;n<8&&!painted.hit(name);n++){
          gesture.touch('down',{x:input.x+input.width-20,y})
          gesture.touch('move',{x:input.x+40,y})
          gesture.touch('up',{x:input.x+40,y})
        }
      }
      assert.ok(painted.hit(name),name)
      let at=center(painted.hit(name))
      if(menuTitle){
        let hold
        const timer=t.mock.method(realm.window,'setTimeout',(fn,delay)=>{assert.equal(delay,480);hold=fn;return 0})
        gesture.touch('down',at);hold();gesture.touch('up',at)
        timer.mock.restore()
        assert.ok(painted.hit(menuTitle))
        at=center(painted.hit(menuTitle))
      }
      gesture.touch('down',at);gesture.touch('up',at)
      const action=(menuTitle?tool.menu.find(n=>n.text===menuTitle):tool).action
      assert.deepEqual(activated,[action])
      guest.activate(action,{id:current.action,selectedRange:{location,length}})
      return field()
    },
    expand() {
      assert.ok(scrolls.depth>0)
      scrolls.expanded=true
      return frame()
    },
    perform(name,input) {
      const current=frame()
      current.tap(name)
      const [action]=current.actions
      if (input!==undefined) {
        assert.match(action,/^focus \d+$/)
        guest.input(Number(action.slice(6)),input)
      } else if (action==='back') guest.back()
      else {
        assert.ok(guest.actions.has(action))
        guest.activate(action)
      }
      return frame()
    },
    change(next) {
      display=next
      Object.assign(guest.options,{display,tablet:display.pad})
      guest.begin()
      guest.refresh()
      guest.advance()
      return frame()
    },
  }
}

test('Dabble hit testing reaches a saved task, completion and Quick Find in the original IPA',async t=>{
  const device=await offlineDevice(t,'Dabble-iOS-unsigned.ipa',phone)
  if (!device) return
  device.perform('New To-Do')
  device.expand()
  device.perform('New To-Do','Rain check')
  device.perform('Notes','Find this memo')
  const home=device.perform('Done')
  assert.ok(home.hit('Inbox'))
  assert.ok(home.paint.text.includes('1'))
  assert.ok(device.perform('Inbox').hit('Rain check'))
  assert.ok(device.perform('Complete').hit('Mark as open'))
  assert.ok(device.perform('Mark as open').hit('Complete'))
  device.perform('Back')
  assert.ok(device.perform('Quick Find','memo').hit('Rain check'))
  device.perform('Rain check')
  const reopened=device.expand()
  assert.ok(reopened.paint.text.includes('Find this memo'))
})

test('Axolotl exposes three distinct columns with tappable note rows and a live editor on iPad and open Duo',async t=>{
  const device=await offlineDevice(t,'Axolotl-iOS.ipa',pad)
  if (!device) return
  const first=device.frame()
  assert.ok(first.hit('Notes'))
  assert.ok(first.hit('Welcome to Axolotl'))
  assert.ok(first.hit('Markdown Cheatsheet'))
  assert.equal(first.paint.controls.filter(h=>h.label==='New Note').length,2)
  const editor=device.perform('New Note')
  assert.ok(editor.hit('Untitled'))
  assert.ok(editor.hit('Text field').height>1000)
  const value='An editable line\nA second line'
  const changed=device.perform('Text field',value)
  assert.ok(changed.paint.text.includes(value))
  const unfolded=device.change(open)
  for (const current of [changed,unfolded]) {
    const side=current.hit('Notes'), list=current.hit('Welcome to Axolotl'), field=current.hit('Text field')
    assert.ok(side.x+side.width<=list.x)
    assert.ok(list.x+list.width<=field.x)
    assert.ok(current.paint.text.includes(value))
    assert.ok(current.hit('Info')&&current.hit('Share')&&current.hit('More'))
  }
})

test('focused accessory taps, drags and holds are clipped to one field and local to its responder',t=>{
  const buttons=Array.from({length:20},(_,i)=>button('Tool '+i,201+i))
  buttons[0].menu=[button('First option',300)]
  buttons[2].disabled=true
  buttons[3].hidden=true
  const scene=split([0,0,span(closed)])
  const field={kind:'field',text:'Journal',action:101,multiline:true,inputAccessoryView:buttons}
  scene.tree[3].elements=[field]
  const scrolls=new IOSScroll(),performed=[]
  let painted,hold,focused=101
  t.mock.method(realm.window,'setTimeout',(fn,delay)=>{assert.equal(delay,480);hold=fn;return 0})
  const activate=id=>performed.push(id)
  const redraw=()=>{painted=draw(scene,closed,scrolls,{gesture,focused,activate})}
  const gesture=new realm.ui.IOSGestures({controls:()=>painted.paint.controls,scroll:()=>0,repaint:redraw,activate,
    pan:()=>assert.fail('Toolbar scrolled page'),refresh:()=>assert.fail('Toolbar refreshed'),
    back:()=>assert.fail('Toolbar triggered edge Back'),
    onPanEnd:(_,editor)=>scrolls.ui.editor_momentum(editor,-350000)},scrolls.ui)
  const center=r=>({x:r.x+r.width/2,y:r.y+r.height/2})
  const contact=(p,q=p)=>{
    gesture.touch('down',p)
    if(p!==q)gesture.touch('move',q)
    gesture.touch('up',q)
  }
  gesture.frame(scene)
  scrolls.ui.input_mode('field',false,false,true)
  redraw()
  const editor=painted.hit('Journal')
  const initial=painted.hit('Tool 0')
  assert.ok(initial)
  assert.equal(initial.width,44)
  assert.equal(initial.height,44)
  assert.equal(painted.hit('Tool 2'),undefined)
  assert.equal(painted.hit('Tool 3'),undefined)
  assert.equal(painted.hit('Tool 19'),undefined)
  const p=center(initial)
  contact(center(painted.hit('Tool 1')))
  assert.deepEqual(performed,[202])
  gesture.touch('down',p);hold();gesture.touch('up',p)
  assert.equal(gesture.menu.items[0].action,300)
  assert.ok(gesture.dismiss())
  assert.equal(gesture.menu,undefined)
  for(let i=0;i<4;i++)contact({x:editor.x+editor.width-10,y:p.y},p)
  assert.deepEqual(performed,[202])
  const end=painted.hit('Tool 19')
  assert.ok(end&&end.x+end.width<=editor.x+editor.width)
  assert.equal(painted.hit('Tool 0'),undefined)
  contact(center(end))
  assert.deepEqual(performed,[202,220])
  const start={x:initial.x+1,y:p.y}
  contact(start,{x:start.x+89,y:p.y})
  assert.equal(gesture.edgeBackActive,false)
  assert.equal(painted.hit('Tool 19'),undefined)
  const anchor=painted.hit('Tool 14').x
  assert.equal(scrolls.ui.editor_step(-12000,true),2)
  redraw()
  assert.equal(painted.hit('Tool 14').x,anchor+12)
  assert.equal(scrolls.ui.editor_step(-12000,false),1)
  redraw()
  const hits=painted.paint.controls.filter(n=>n.label.startsWith('Tool '))
  for(const c of hits) {
    assert.ok(c.x>=initial.x&&c.x+c.width<=editor.x+editor.width)
    assert.ok(c.y>=editor.y+editor.height&&c.y+c.height<=closed.height-closed.bottom)
  }
  gesture.wheel(0,-9999,p.x*1000,p.y*1000)
  assert.ok(painted.hit('Tool 0'))
  gesture.wheel(9999,0,p.x*1000,p.y*1000)
  assert.ok(painted.hit('Tool 19'))
  gesture.touch('down',center(painted.hit('Tool 19')))
  gesture.cancel()
  gesture.touch('up',center(painted.hit('Tool 19')))
  assert.deepEqual(performed,[202,220])
  scrolls.ui.input_blur();focused=undefined;redraw()
  assert.equal(painted.hit('Tool 19'),undefined)
  assert.equal(painted.hit('Tool 0'),undefined)
  assert.equal(scrolls.ui.over_accessory(p.x*1000,p.y*1000),false)
  scrolls.ui.input_mode('field',false,false,true);focused=101;redraw()
  assert.ok(painted.hit('Tool 0'))
})

test('Axolotl compact navigation, editor and formatting actions use the original IPA',async t=>{
  const device=await offlineDevice(t,'Axolotl-iOS.ipa',phone)
  if (!device)return
  const root=device.frame()
  assert.ok(root.hit('Notes')&&!root.hit('Back')&&!root.hit('Welcome to Axolotl'))
  const list=device.perform('Notes')
  assert.ok(list.hit('Back')&&!list.hit('Notes')&&list.hit('Markdown Cheatsheet'))
  for (const title of ['Welcome to Axolotl','Markdown Cheatsheet']) {
    const detail=device.perform(title)
    assert.ok(detail.hit('Text field')&&detail.hit('Back')&&!detail.hit('New Note'))
    assert.ok(device.perform('Back').hit('Welcome to Axolotl'))
  }
  const sidebar=device.perform('Back')
  assert.ok(sidebar.hit('Notes')&&!sidebar.hit('New Note')&&!sidebar.hit('Back'))
  device.perform('Notes')
  const created=device.perform('New Note')
  assert.ok(created.hit('Text field'))
  device.perform('Text field','Draft')
  const field=device.field()
  assert.equal(field.inputAccessoryView.length,20)
  const bold=field.inputAccessoryView.find(n=>n.system==='bold')
  assert.ok(!created.hit(realm.ui.title(bold)))
  const edited=device.accessory('bold',0,5)
  assert.equal(edited.value,'**Draft**')
  assert.deepEqual(edited.selectedRange,{location:2,length:5})
  const folded=device.change(closed)
  assert.ok(folded.paint.text.includes('**Draft**'))
  const heading=device.accessory('number',2,5,'Heading 3')
  assert.equal(heading.value,'### **Draft**')
  const dismissed=device.accessory('keyboard.chevron.compact.down',6,5)
  assert.equal(dismissed.resignedFirstResponder,true)
  assert.equal(dismissed.value,heading.value)
})

test('editor caret and selected range use UIKit UTF-16 offsets and measured lines',()=>{
  const scene=split([0,0,span(phone)])
  const field={kind:'field',text:'Journal',action:101,multiline:true}
  scene.tree[3].elements=[field]
  const layout=new Map(),scrolls=new IOSScroll()
  const render=(query,start,end=start)=>draw(scene,phone,scrolls,{layout,focused:101,query,
    selectionStart:start,selectionEnd:end})
  const sample='A🪴b\n\nNext\nEnd\n'
  const first=render(sample,3)
  const hit=layout.get(field)
  assert.ok(hit)
  const {x,y}=hit,{leading}=hit.layout
  const index=(x0,y0)=>realm.ui.editorIndex(first.paint,hit,x+x0,y+leading*(y0+.5))
  assert.equal(index(0,0),0)
  assert.equal(index(7,0),1)
  assert.equal(index(14,0),3)
  assert.equal(index(24,0),4)
  assert.equal(index(6,1),5)
  assert.equal(index(14,2),8)
  assert.equal(index(21,3),14)
  assert.equal(index(0,4),15)
  assert.equal(index(31,120),sample.length)
  const caret=first.lines.find(line=>line[5]===1.6)
  assert.equal(caret[0],x+14)
  assert.equal(caret[1]+10,y+leading/2)
  const empty=render(sample,5)
  assert.equal(empty.lines.find(line=>line[5]===1.6)[1]+10,y+leading*1.5)
  const partial=render(sample,1,4)
  assert.ok(partial.boxes.some(([a,b,w,h])=>a===x+7&&b===y&&w===14&&h===leading))
  const two=render(sample,1,8)
  assert.ok(two.boxes.some(([a,b,w,h])=>a===x&&b===y+leading*2&&w===14&&h===leading))
  const tab=render('A\tB',2)
  assert.ok(tab.lines.some(line=>line[0]===x+35&&line[5]===1.6))
  assert.equal(realm.ui.editorIndex(tab.paint,layout.get(field),x+35,y+1),2)
  const wrapped='A'.repeat(40)+' longword123456789'
  const second=render(wrapped,43)
  assert.ok(second.lines.some(line=>line[0]===x+14&&line[1]+10===y+leading*1.5))
  assert.equal(realm.ui.editorIndex(second.paint,layout.get(field),x+14,y+leading+1),43)
})

test('focused editor and its entire accessory strip clear an occupied software keyboard',()=>{
  const short=metrics(byId.get('iphone-se-1'),false,true)
  const landscape=metrics(byId.get('iphone-18-pro'),false,true)
  for(const [display,keyboardHeight] of [[phone,220],[closed,220],[open,220],[pad,300],[short,139],[landscape,190]]){
    const scene=split([0,0,span(display)])
    const field={kind:'field',text:'Journal',action:101,multiline:true,inputAccessoryView:[button('Format',102)]}
    scene.tree[3].elements=[field]
    const current=draw(scene,display,new IOSScroll(),{focused:101,query:'Abc',keyboardHeight})
    const input=current.hit('Journal'),tool=current.hit('Format')
    assert.ok(input&&tool)
    assert.ok(input.height>=51)
    assert.equal(tool.height,44)
    assert.ok(input.y+input.height<=tool.y)
    assert.ok(tool.y+tool.height<=display.height-keyboardHeight)
  }
})

test('a focused document scrolls without moving its toolbar, another column or the caret',()=>{
  const scene=split([240,290,span(pad)-530],80)
  const field={kind:'field',text:'Writing',action:700,multiline:true,inputAccessoryView:[button('Format',701)]}
  scene.tree[3].elements=[field]
  const scrolls=new IOSScroll(),layout=new Map(),ends=[]
  const query=Array.from({length:200},(_,i)=>'Paragraph '+(i+1)).join('\n')
  let painted,index=0
  const redraw=()=>{painted=draw(scene,pad,scrolls,{layout,gesture,focused:700,query,
    selectionStart:index,selectionEnd:index,keyboardHeight:300})}
  const gesture=new realm.ui.IOSGestures({controls:()=>painted.paint.controls,scroll:()=>0,repaint:redraw,
    pan:()=>assert.fail('Editor moved the split pane'),refresh:()=>assert.fail('Editor refreshed'),
    back:()=>assert.fail('Editor triggered Back'),onPanEnd:(_,editor)=>ends.push(editor)},scrolls.ui)
  gesture.frame(scene)
  scrolls.ui.input_mode('field',false,false,true)
  redraw()
  scrolls.select(100)
  scrolls.pan(150)
  redraw()
  const box=painted.hit('Writing'),bar=painted.hit('Format')
  const origin=layout.get(field).y
  const p={x:box.x+50,y:box.y+box.height-90}
  const up={...p,y:p.y-178}
  gesture.touch('down',p);gesture.touch('move',up);gesture.touch('up',up)
  assert.deepEqual(ends,[true])
  assert.equal(layout.get(field).y,origin-178)
  assert.equal(scrolls.position('sidebar'),150)
  assert.equal(painted.hit('Format').y,bar.y)
  assert.equal(scrolls.ui.editor_momentum(true,430000),true)
  assert.equal(scrolls.ui.editor_step(12000,true),2)
  redraw()
  assert.equal(layout.get(field).y,origin-190)
  assert.equal(scrolls.ui.editor_step(10000000,true),1)
  redraw()
  const bottom=layout.get(field).y
  assert.ok(bottom<origin-3000)
  gesture.wheel(-90,0,p.x*1000,p.y*1000)
  assert.equal(layout.get(field).y,bottom+90)
  assert.equal(scrolls.position('sidebar'),150)
  assert.equal(painted.hit('Format').y,bar.y)
  // Moving the insertion point reveals it. A plain repaint never snaps.
  assert.equal(scrolls.ui.editor_momentum(true,430000),true)
  index=3;redraw()
  assert.equal(scrolls.ui.editor_step(74000,true),1)
  redraw()
  assert.equal(layout.get(field).y,origin)
  index=query.length;redraw()
  assert.equal(layout.get(field).y,bottom)
  assert.equal(scrolls.ui.editor_momentum(true,-430000),true)
  scrolls.ui.input_blur()
  assert.equal(scrolls.ui.editor_step(-100000,true),1)
  assert.equal(scrolls.ui.editor_step(-100000,true),0)
  assert.equal(scrolls.position('sidebar'),150)
})
