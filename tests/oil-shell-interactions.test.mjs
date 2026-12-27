import assert from 'node:assert/strict'
import test from 'node:test'
import {runInNewContext} from 'node:vm'
import {buildSync} from 'esbuild'
import makeLauncher from '../runtime/wasm/launcher.mjs'
import makeDexHost from '../runtime/wasm/dexhost.mjs'

const code=buildSync({stdin:{contents:`
  export {SoftKeyboard,applyKeyToInput,SimulatorControls,FpsHud,fpsHudTier,formatFpsHud} from './web/system'
  export {Services,dynamicTypePresetForScale,matchLocationPreset} from './web/services'
  export {drawLiquidGlass} from './web/launcher'
  export {dexEditor} from './web/dex-editor'
`,resolveDir:process.cwd()},format:'iife',globalName:'sim',bundle:true,write:false}).outputFiles[0].text

function fixture(){
  let now=1000,next=0
  const frames=new Map(),listeners=new Map()
  const document={
    activeElement:null,hidden:false,
    createElement:element,createElementNS:(_,tag)=>element(tag),
    addEventListener:(name,fn)=>listeners.set(name,fn),
    removeEventListener:(name,fn)=>{if(listeners.get(name)===fn)listeners.delete(name)},
  }
  function element(tag){
    const attrs=new Map(),events=new Map()
    return {
      tagName:tag.toUpperCase(),children:[],dataset:{},value:'',className:'',
      append(...nodes){this.children.push(...nodes)},appendChild(node){this.append(node)},
      replaceChildren(...nodes){this.children=nodes},
      setAttribute:(name,value)=>attrs.set(name,String(value)),getAttribute:name=>attrs.get(name),
      addEventListener:(name,fn)=>events.set(name,fn),
      dispatchEvent(event){events.get(event.type)?.(event);this['on'+event.type]?.(event)},
      focus(){document.activeElement=this;listeners.get('focusin')?.({target:this})},
      blur(){document.activeElement=null;listeners.get('focusout')?.({target:this})},
      setSelectionRange(start,end){this.selectionStart=start;this.selectionEnd=end},
    }
  }
  const sim=runInNewContext(code+';sim',{
    document,crypto,queueMicrotask,
    Date:class extends Date {static now(){return now}},
    requestAnimationFrame:fn=>{frames.set(++next,fn);return next},
    cancelAnimationFrame:id=>frames.delete(id),
  })
  const root=element('div')
  function find(predicate,node=root) {
    if(predicate(node))return node
    for(const child of node.children){const match=find(predicate,child);if(match)return match}
  }
  function key(id){
    const node=find(node=>node.getAttribute('data-key')===id)
    assert.ok(node,'key '+id)
    let prevented=false,stopped=false
    node.dispatchEvent({type:'pointerdown',preventDefault(){prevented=true},stopPropagation(){stopped=true}})
    node.dispatchEvent({type:'pointerup',preventDefault(){},stopPropagation(){}})
    assert.ok(prevented&&stopped)
    return node
  }
  function frame(t){
    const callbacks=Array.from(frames.values())
    frames.clear()
    for(const fn of callbacks)fn(t)
  }
  return {...sim,root,element,document,key,frame,frames,byId:id=>find(node=>node.id===id),
    advance:ms=>{now+=ms},visibility:hidden=>{document.hidden=hidden;listeners.get('visibilitychange')()}}
}

test('Android keyboard targets only an opted-in focused field and preserves iOS pinning',async()=>{
  const {SoftKeyboard,root,key,element,document,advance}=fixture()
  let ios=false
  const keyboard=new SoftKeyboard(root,{isIOS:()=>ios})
  const ordinary=element('input')
  ordinary.className='guest-text-input'
  ordinary.focus()
  assert.equal(keyboard.visible,false)
  assert.equal(keyboard.show(),false)
  const input=element('input')
  input.className='android-text-input guest-text-input'
  input.focus()
  keyboard.syncDevice(false,true)
  assert.ok(keyboard.androidFocused&&keyboard.visible)
  assert.equal(keyboard.root.getAttribute('data-os'),'android')
  const shift=key('shift')
  advance(399)
  assert.equal(key('shift'),shift,'Shift should update existing buttons')
  assert.equal(shift.getAttribute('aria-label'),'Caps Lock on')
  key('a');key('b');key('shift')
  assert.equal(input.value,'AB')
  assert.equal(document.activeElement,input)
  key('shift');advance(400);key('shift')
  assert.equal(keyboard.shift,'off')
  key('mode-123');key('"');key('mode-sym');key('\\');key('€');key('mode-abc')
  assert.equal(input.value,'AB"\\€')
  input.blur()
  await Promise.resolve()
  assert.equal(keyboard.visible,false)
  key('x')
  assert.equal(input.value,'AB"\\€','a hidden key cannot type into a stale Android editor')
  ios=true
  keyboard.syncDevice(true)
  assert.equal(keyboard.toggle(),true)
  ordinary.blur()
  await Promise.resolve()
  assert.equal(keyboard.visible,true)
  ordinary.focus()
  assert.equal(keyboard.root.getAttribute('data-os'),'ios')
  key('z')
  assert.equal(ordinary.value,'z')
  ordinary.blur()
  await Promise.resolve()
  assert.equal(keyboard.visible,false)
  keyboard.dispose()
})

test('Android action hints follow the editor and Next retains the keyboard through IME focus changes',()=>{
  const {SoftKeyboard,root,element,key,document}=fixture()
  const keyboard=new SoftKeyboard(root,{isIOS:()=>false})
  const input=element('input'),next=element('textarea')
  input.className=next.className='guest-text-input android-text-input'
  const button=()=>keyboard.root.children[0].children[3].children[2]
  for(const [hint,label] of [['','Done'],['go','Go'],['search','Search'],['send','Send'],['done','Done'],['previous','Previous'],['next','Next']]){
    input.enterKeyHint=hint
    input.focus()
    assert.equal(button().textContent,label)
    assert.equal(button().getAttribute('aria-label'),label)
  }
  input.onkeydown=e=>{e.preventDefault();next.focus()}
  key('return')
  assert.equal(document.activeElement,next)
  assert.equal(keyboard.visible,true)
  assert.equal(button().textContent,'return')
  key('return')
  assert.equal(next.value,'\n')
  next.enterKeyHint='previous'
  next.onkeydown=e=>{e.preventDefault();next.enterKeyHint='done'}
  key('return')
  assert.equal(keyboard.visible,true)
  assert.equal(button().textContent,'Done')
  key('return')
  assert.equal(keyboard.visible,false)
  keyboard.dispose()
})

test('Android input classes and flags select the keypad without leaking into text or iOS fields',()=>{
  const {SoftKeyboard,root,element,key,document}=fixture()
  let ios=false
  const keyboard=new SoftKeyboard(root,{isIOS:()=>ios})
  const focus=type=>{
    const field=element('input')
    field.className=ios?'guest-text-input':'guest-text-input android-text-input'
    field.setAttribute('data-android-input-type',type)
    field.focus()
    return field
  }
  for(const [type,mode,characters] of [
    [2,'pad-number',''],[0x80012,'pad-number',''],[0x1002,'pad-signed','-+'],
    [0x2002,'pad-decimal','.,'],[0x3002,'pad-signed-decimal','-+.'],
    [3,'pad-phone','+*#'],[4,'pad-datetime','/:-'],[0x14,'pad-date','/-'],[0x24,'pad-time',':'],
  ]){
    const field=focus(type)
    assert.equal(keyboard.mode,mode)
    const rows=keyboard.root.children[0].children
    assert.deepEqual(Array.from(rows.slice(0,3),row=>row.children.slice(0,3).map(b=>b.textContent).join('')),['123','456','789'])
    for(const id of '0123456789'+characters) key(id)
    assert.equal(field.value,'0123456789'+characters)
    assert.equal(document.activeElement,field)
    assert.equal(key('backspace').getAttribute('aria-label'),'Delete')
    assert.equal(field.value,('0123456789'+characters).slice(0,-1))
  }
  focus(0x3001)
  assert.equal(keyboard.mode,'letters','text capitalization and number flags overlap')
  focus(2)
  ios=true
  keyboard.syncDevice(true)
  focus(2)
  assert.equal(keyboard.mode,'letters')
  keyboard.dispose()
})

test('the Android pad preserves manual mode changes, selection edits and action routing',()=>{
  const {SoftKeyboard,root,key,element,document}=fixture()
  const keyboard=new SoftKeyboard(root,{isIOS:()=>false})
  const date=element('input'),notes=element('input')
  date.className=notes.className='android-text-input guest-text-input'
  date.setAttribute('data-android-input-type','2')
  date.enterKeyHint='next'
  date.value='12/24/2026'
  date.setSelectionRange(4,5)
  date.focus()
  key('5')
  assert.equal(date.value,'12/25/2026')
  assert.equal(date.selectionStart,5)
  key('mode-abc')
  keyboard.syncDevice(false)
  keyboard.show()
  keyboard.toggle()
  keyboard.toggle()
  date.blur()
  date.focus()
  assert.equal(keyboard.mode,'letters')
  key('mode-123')
  assert.equal(keyboard.mode,'pad-number')
  key('mode-sym')
  assert.equal(keyboard.mode,'numbers')
  key('mode-sym')
  assert.equal(keyboard.mode,'symbols')
  key('mode-123')
  assert.equal(keyboard.mode,'pad-number')
  date.onkeydown=e=>{e.preventDefault();notes.focus()}
  assert.equal(key('return').getAttribute('aria-label'),'Next')
  assert.equal(document.activeElement,notes)
  assert.equal(keyboard.mode,'letters')
  assert.equal(keyboard.visible,true)
  date.onkeydown=e=>e.preventDefault()
  date.enterKeyHint='done'
  date.focus()
  assert.equal(key('return').textContent,'Done')
  assert.equal(keyboard.visible,false)
  date.focus()
  assert.equal(key('dismiss').getAttribute('aria-label'),'Dismiss keyboard')
  assert.equal(document.activeElement,null)
  assert.equal(keyboard.visible,false)
  keyboard.dispose()
})

test('a DEX editor restart selects a fresh keypad and delivers edits and Done to the current guest',()=>{
  const {SoftKeyboard,dexEditor,root,key,document}=fixture()
  const keyboard=new SoftKeyboard(root,{isIOS:()=>false})
  const mount={append(input){input.remove=()=>{input.isConnected=false}}}
  const calls=[]
  let current={id:4,value:'12/24/2026',start:4,end:5,action:6,secure:false,multiline:false}
  const guest={
    editor(){return current},
    editorInputType(id){assert.equal(id,current.id);return 2},
    edit(value,start,end,id){
      calls.push(['edit',value,start,end,id])
      current={...current,value,start,end}
      return true
    },
    submitEditor(id){calls.push(['submit',id]);current=undefined;return true},
  }
  const editor=dexEditor(mount,makeDexHost(),()=>guest,()=>({}),action=>{action();editor.sync()})
  editor.sync()
  const first=document.activeElement
  key('5')
  assert.equal(first.value,'12/25/2026')
  key('mode-abc')
  editor.sync(true)
  assert.equal(keyboard.mode,'letters')
  current={...current,id:5}
  editor.sync()
  assert.equal(first.value,'')
  assert.equal(keyboard.mode,'pad-number')
  key('return')
  assert.equal(keyboard.visible,false)
  assert.deepEqual(calls,[['edit','12/25/2026',5,5,4],['submit',5]])
  keyboard.dispose()
})

test('collapsed Backspace removes a surrogate pair while respecting explicit selection boundaries',()=>{
  const {applyKeyToInput,element}=fixture()
  const input=element('input')
  input.value='a🌊b'
  input.setSelectionRange(3,3)
  applyKeyToInput(input,'backspace')
  assert.equal(input.value,'ab')
  assert.equal(input.selectionStart,1)
  input.value='🐋🌊b'
  input.setSelectionRange(2,4)
  applyKeyToInput(input,'backspace')
  assert.equal(input.value,'🐋b')
  assert.equal(input.selectionStart,2)
})

test('editing preserves large UTF-16 strings and emits DOM input and submit events in order',()=>{
  const {element,applyKeyToInput}=fixture(),input=element('textarea')
  const prefix='🐋'.repeat(40000),events=[]
  input.value=prefix+'old!'
  input.setSelectionRange(prefix.length,prefix.length+3)
  input.oninput=e=>events.push([e.inputType,e.data,input.selectionStart])
  input.onkeydown=e=>events.push(e.type)
  input.onkeyup=e=>events.push(e.type)
  const edit=(kind,text)=>applyKeyToInput(input,kind,text)
  assert.equal(edit('insert','🌊').value,prefix+'🌊!')
  input.setSelectionRange(prefix.length,prefix.length+2)
  edit('backspace')
  assert.equal(edit('return').value,prefix+'\n!')
  input.onkeydown=e=>{events.push('submit');e.preventDefault()}
  assert.equal(edit('return').submitted,true)
  input.setSelectionRange(0,0)
  edit('backspace')
  assert.deepEqual(events,[
    ['insertText','🌊',80002],['deleteContentBackward',null,80000],
    'keydown',['insertLineBreak','\n',80001],'keyup','submit','keyup',
  ])
})

test('the HUD evicts old samples, ignores invalid intervals and resumes with a new baseline',()=>{
  const {FpsHud,root,frame,frames,visibility,formatFpsHud,fpsHudTier}=fixture()
  const hud=new FpsHud(root)
  hud.show()
  frame(0);frame(10)
  assert.equal(hud.fps,100)
  for(let i=1;i<=30;i++)frame(10+40*i)
  assert.equal(hud.fps,25)
  assert.equal(hud.frameTimeMs,40)
  frame(1210);frame(1200);frame(2200)
  assert.equal(hud.frameTimeMs,40)
  visibility(true)
  assert.equal(frames.size,0)
  visibility(false)
  frame(2250);frame(2270)
  assert.equal(hud.fps,50)
  assert.equal(hud.root.getAttribute('data-tier'),'good')
  assert.equal(fpsHudTier(30),'warn')
  assert.equal(fpsHudTier(29.99999),'poor')
  for(const n of [0,-1,NaN,Infinity,-Infinity]){
    assert.equal(fpsHudTier(n),'idle')
    assert.equal(formatFpsHud(n,15),'-- FPS · --.- ms')
    assert.equal(formatFpsHud(60,n),'-- FPS · --.- ms')
  }
  hud.dispose()
  assert.equal(frames.size,0)
})

test('control actions keep in-progress coordinates and respect a denied push permission',()=>{
  const {SimulatorControls,Services,root,byId}=fixture()
  const services=new Services({getItem:()=>null,setItem(){}})
  let selected,notice
  const controls=new SimulatorControls(root,{
    services,getApp:()=>selected,biometricKind:()=>'touchId',isKeyboardVisible:()=>false,
    onNotice:message=>{notice=message},onLocation:loc=>{services.setLocation(loc)},
  })
  assert.equal(controls.sendPush().reason,'no_app')
  selected={id:'maps',title:'Maps'}
  services.decide(selected,'notifications','denied')
  assert.equal(controls.sendPush().reason,'denied')
  assert.match(notice,/denied for Maps/)
  assert.equal(services.state.notifications.length,0)
  const lat=byId('sim-location-lat'),lon=byId('sim-location-lon')
  lat.focus()
  lat.value='  '
  assert.equal(controls.applyLocation(),null)
  lat.value='12.2500'
  lon.value='-125.5'
  lat.oninput()
  services.configure({latitude:90})
  controls.sync()
  assert.equal(lat.value,'12.2500')
  assert.equal(lon.value,'-125.5')
  let prevented=false
  lon.onkeydown({key:'Enter',preventDefault(){prevented=true}})
  assert.ok(prevented)
  assert.deepEqual({...services.location},{name:'Custom',preset:'custom',latitude:12.25,longitude:-125.5})
  assert.match(notice,/12\.2500, -125\.5000/)
  const audio=byId('sim-audio-mute')
  audio.onclick()
  assert.equal(audio.getAttribute('aria-pressed'),'true')
  services.onLocation=loc=>{loc.latitude=80}
  assert.equal(services.setLocation('  ToKYo  ').latitude,35.6762)
  assert.equal(services.location.latitude,35.6762)
})

test('service preferences retain custom names but reset transient biometrics on load',()=>{
  const {Services,matchLocationPreset,dynamicTypePresetForScale}=fixture()
  let saved,writes=0
  const storage={getItem:()=>saved,setItem:(_,s)=>{saved=s;writes++}}
  const services=new Services(storage)
  assert.equal(writes,0)
  const name='🐋'.repeat(35000)
  const result=services.setLocation({name:'  '+name+'  ',preset:'tokyo',latitude:0,longitude:0})
  assert.equal(result.preset,'custom')
  assert.equal(result.name,name)
  services.setBiometricsEnrolled(false,'touchId')
  const outcome=services.authenticateBiometrics(true,'vault')
  assert.equal(outcome.ok,false)
  assert.equal(services.biometrics.lastEventTime,outcome.time)
  assert.equal(services.events.at(-1).detail.reason,'not_enrolled')
  writes=0
  const restored=new Services(storage)
  assert.equal(writes,0)
  assert.equal(restored.location.name,name)
  assert.deepEqual({...restored.biometrics},{enrolled:false,kind:'touchId',lastResult:'idle',lastEventTime:0})
  assert.equal(matchLocationPreset(35.67669999,139.6503)?.preset,'tokyo')
  assert.equal(matchLocationPreset(35.67670001,139.6503),undefined)
  assert.equal(dynamicTypePresetForScale(NaN),'default')
  assert.equal(dynamicTypePresetForScale(1.35),'accessibility')
})

test('the last app remains reachable beyond a 32-bit scroll extent in every launcher list',()=>{
  const hits=[]
  const shell=makeLauncher(new Proxy({
    app_hit:(i,...bounds)=>hits.push(['home',i,...bounds]),
    bind_action:(action,i,_,x,y,w,h)=>hits.push([action,i,x,y,w,h]),
  },{get:(host,key)=>host[key]??(()=>0)}))
  const bounds=[393000,852000,0,0,59000,34000,true]
  for(const [page,action] of [['home','home'],['library','launch'],['settings','notifications']]){
    const draw=offset=>page==='home'?shell.home(...bounds,65535,offset):
      shell.panel(page,...bounds,false,offset,65535,0,0,0,0,'')
    const max=draw(0)
    if(page!=='home')assert.ok(max>2**32)
    hits.length=0
    assert.equal(draw(max),max)
    const rows=hits.filter(row=>row[0]===action)
    assert.ok(rows.length>0&&rows.length<30)
    assert.equal(rows.at(-1)[1],65534)
    assert.ok(rows.every(([,i,x,y,w,h])=>i>65500&&x>=0&&y>=0&&x+w<=393000&&y+h<=852000))
  }
})

test('fractional backdrop sampling clips to the canvas and unwinds after a failed blit',()=>{
  const samples=[],blits=[]
  let depth=0
  class Canvas {
    width=100
    height=75
    getContext(){return {clearRect(){},drawImage:(_, ...args)=>samples.push(args)}}
  }
  const {drawLiquidGlass}=runInNewContext(code+';sim',{
    HTMLCanvasElement:Canvas,document:{createElement:()=>new Canvas()},
  })
  const ctx={
    save(){depth++},restore(){depth--},beginPath(){},roundRect(){},fill(){},clip(){},stroke(){},filter:'none',
    getTransform:()=>({a:1.25,d:1.5,e:-2.25,f:3.25,b:0,c:0}),
    drawImage(_, ...args){blits.push(args);if(blits.length===1)throw Error('blit')},
  }
  const draw=()=>drawLiquidGlass({ctx,canvas:new Canvas()},8,21,64,34,14,'dock')
  assert.throws(draw,/blit/)
  assert.equal(depth,0)
  assert.equal(ctx.filter,'none')
  draw()
  assert.equal(depth,0)
  assert.deepEqual(samples[1],[0,7,100,68,0,0,50,34])
  assert.deepEqual(blits[1],[0,0,50,34,1.8,2.5,80,68/1.5])
})

test('Android toolbar is notified of focus loss even when the IME was already hidden',async()=>{
  const {SoftKeyboard,root,element}=fixture()
  const states=[]
  const keyboard=new SoftKeyboard(root,{isIOS:()=>false,
    onChange({visible}){states.push([keyboard.androidFocused,visible])}})
  const input=element('input')
  input.className='guest-text-input android-text-input'
  input.focus()
  keyboard.toggle()
  input.blur()
  await Promise.resolve()
  input.focus()
  keyboard.toggle()
  assert.deepEqual(states,[[true,true],[true,false],[false,false],[true,false],[true,true]])
  keyboard.dispose()
})
