import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import { IDBFactory } from 'fake-indexeddb'
import { byId, metrics } from '../runtime/devices.mjs'

const script=buildSync({entryPoints:['web/swiftsource.ts'],bundle:true,format:'iife',globalName:'bridge',write:false}).outputFiles[0].text
const folder=id=>'public/builds/'+id+'/'
const local=id=>({skip:!existsSync(folder(id)+'manifest.json') && 'Build the optional local Swift example first.'})
const phone=byId.get('iphone-15-pro'),pad=byId.get('ipad-pro-11-m5')
const noop=()=>{}

// Simulate only the display primitives and the browser clock. Input travels
// through the real Session, Oil hit tests, Swift view closures and model.
function machine() {
  const timers=new Map(),effects=[],errors=[],audio=[],notices=[],sources=[]
  let now=1000,serial=0,frames=0,paths=0,images=0,painted=[]
  const context=new Proxy({
    measureText(s){const size=Number(/([\d.]+)px/.exec(this.font)?.[1]??17);return {width:Array.from(s).length*size*.5}},
    createRadialGradient:()=>({addColorStop:noop}),
    fillText(s,x,y){assert.ok(Number.isFinite(x+y));painted.push(s)},
    drawImage(){images++},
    stroke(){paths++},
    save:noop,restore:noop,globalAlpha:1,
  },{get:(o,k)=>o[k]??noop})
  const device={
    setTimeout(fn,delay){timers.set(++serial,{fn,at:now+Math.ceil(delay)});return serial},
    clearTimeout:id=>timers.delete(id),
  }
  function tick(ms=1500) {
    const target=now+ms
    for (let i=0;i<200;i++) {
      const [id,job]=Array.from(timers).sort((a,b)=>a[1].at-b[1].at)[0]||[]
      if (!job || job.at>target) {now=target;return}
      timers.delete(id)
      now=job.at
      job.fn()
    }
    assert.fail('Swift jobs did not yield')
  }
  let input
  const realm={
    TextDecoder,TextEncoder,WebAssembly,Uint8Array,ArrayBuffer,DataView,Blob,AbortController,
    crypto,indexedDB:new IDBFactory(),sessionStorage:{getItem:()=> 'local-preview'},
    window:device,performance:{now:()=>now},Date:class extends Date {static now(){return 1797572190000+now}},
    document:{createElement:tag=>{
      if (tag==='input') return input={setAttribute:noop,focus(){this.focused=true},remove(){input=undefined}}
      assert.equal(tag,'canvas')
      return {getContext:()=>context,setAttribute:noop,remove:noop}
    }},
    Path2D:class {constructor(){return new Proxy({},{get:()=>noop})}},
    AudioContext:class {
      close(){} suspend(){} resume(){}
      async decodeAudioData(wav){audio.push(new TextDecoder().decode(wav.slice(0,12)))}
      createBufferSource(){return {connect:noop,start:noop}}
    },
    createImageBitmap:async blob=>{
      const header=new DataView(await blob.arrayBuffer())
      return {width:header.getUint32(16),height:header.getUint32(20),close:noop}
    },
    async fetch(path,options) {
      assert.match(path,/^\/builds\/[\w-]+\/[\w-]+\.(wasm|json|png)$/)
      assert.equal(options.mode,'same-origin')
      assert.equal(options.redirect,'error')
      sources.push(path)
      if (path==='/builds/test/app.wasm') return {ok:true,arrayBuffer:async()=>new ArrayBuffer(8)}
      const data=readFileSync('public'+path)
      return {ok:true,arrayBuffer:async()=>data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength)}
    },
  }
  runInNewContext(script,realm)
  let session,ready
  async function open(app,restart=false) {
    ready=Promise.withResolvers()
    if (restart) session.restart()
    else {
      session?.dispose()
      if (typeof app==='string') app=JSON.parse(readFileSync(folder(app)+'manifest.json'))
      session=realm.bridge.swiftsource({
        app,mount:{append:noop},device:phone,display:metrics(phone),muted:false,dark:false,
        ready:()=>ready.resolve(),error:s=>{errors.push(s);ready.reject(Error(s))},
        frame:()=>frames++,source:noop,home:()=>effects.push('home'),log:(k,v)=>effects.push(k+' '+v),
        request:()=>assert.fail('unexpected device request'),post:()=>assert.fail('unexpected notification'),
        notice:s=>notices.push(s),
      })
    }
    await ready.promise
    return session
  }
  function inspect() {
    assert.deepEqual(errors,[])
    const current=session.inspect(),surface=session.capture()
    for(const hit of current.controls) {
      assert.ok(hit.x>=0 && hit.y>=0 && hit.width>0 && hit.height>0 &&
        hit.x+hit.width<=surface.width && hit.y+hit.height<=surface.height,JSON.stringify(hit))
    }
    return current
  }
  const has=label=>inspect().controls.find(hit=>typeof label==='string' ? label===hit.label : label.test(hit.label))
  const content=()=>inspect().text.join(' | ')
  function tap(label,cancel=false) {
    const hit=has(label)
    assert.ok(hit,'Missing '+label+' among '+inspect().controls.map(c=>c.label).join(', '))
    const p={x:hit.x+hit.width/2,y:hit.y+hit.height/2}
    session.touch('down',p)
    if (cancel) session.cancel()
    session.touch('up',p)
  }
  function close(){
    session.dispose()
    assert.equal(timers.size,0)
    assert.equal(session.capture(),null)
    assert.deepEqual(errors,[])
    assert.deepEqual(effects,[])
    assert.ok(frames>0 && images>0 && paths>0 && painted.length>0)
  }
  return {get input(){return input},open,restart:()=>open(null,true),tick,inspect,has,tap,content,close,timers,effects,audio,sources,notices}
}

test('Swift loader rejects missing or changed local resources before execution',async()=>{
  const m=machine()
  const app={id:'test',bundle:'test.swift',revision:'one',files:['app.wasm'],hashes:{'app.wasm':'mismatch'}}
  await assert.rejects(m.open({...app,id:'../outside'}),/Missing Swift/)
  assert.deepEqual(m.sources,[])
  await assert.rejects(m.open(app),/build changed/)
  assert.deepEqual(m.sources,['/builds/test/app.wasm'])
})

// Derive answers from visible prompts and accessibility descriptions. No
// game code, private question bank, test mode or model state is read here.
function answer(text) {
  let match=/What is (\d+) (more|less) than (\d+)\?/.exec(text)
  if (match) return +match[3]+(match[2]==='more'?1:-1)*Number(match[1])
  match=/(\d+) hundreds, (\d+) tens, (\d+) ones/.exec(text)
  if (match) return 100*match[1]+10*match[2]+Number(match[3])
  match=/Count by (\d+)s\..*? (\d+) \| \?/.exec(text)
  if (match) return +match[1]+Number(match[2])
  assert.fail('Unexpected first-round prompt '+text)
}
test('compiled Math solves a complete round with real keypad, timed feedback and persistence',local('math'),async()=>{
  const m=machine()
  const s=await m.open('math')
  m.tap(/play Count/,true)
  assert.ok(m.has('Home'))
  m.tap(/play Count/)
  assert.ok(m.has('Check answer').disabled)
  m.tap('Check answer')
  assert.match(m.content(),/PROBLEM 1 OF 10/)
  for (let n=1;n<=10;n++) {
    assert.ok(m.content().includes('PROBLEM '+n+' OF 10'))
    const solution=String(answer(m.content()))
    if (n===1) {
      m.tap('0')
      m.tap('Delete')
      assert.ok(m.has('Check answer').disabled)
      m.tap(solution[0])
      s.resize(pad,metrics(pad,false,true))
      s.event('configuration',JSON.stringify({dark:true,fontScale:1}))
      assert.equal(s.darkMode(),false)
      assert.ok(m.has('Close game'))
      assert.ok(m.has('0').x>s.capture().width/2,'side-by-side keypad')
      for (const key of solution.slice(1)) s.key('Digit'+key)
    } else for (const digit of solution) m.tap(digit)
    m.tap('Check answer')
    assert.ok(m.content().includes(n+' star'))
    assert.ok(m.has('0').disabled)
    if (n===1) {
      m.tick(100)
      s.event('pause')
      m.tick()
      m.tap('Close game')
      assert.match(m.content(),/PROBLEM 1 OF 10/)
      s.event('resume')
    }
    m.tick()
    if (n===1) s.resize(phone,metrics(phone))
  }
  assert.match(m.content(),/ROUND COMPLETE/)
  assert.match(m.content(),/10 of 10/)
  assert.ok(m.audio.length>=10 && m.audio.every(sample=>/^RIFF....WAVE$/s.test(sample)))
  m.tap('Next round')
  assert.match(m.content(),/PROBLEM 1 OF 10/)
  s.key('Back')
  m.tap('Progress')
  assert.match(m.content(),/solved 10 problems/)
  await m.restart()
  m.tap('Progress')
  assert.match(m.content(),/solved 10 problems/)
  await m.open('math')
  m.tap('Progress')
  assert.match(m.content(),/solved 10 problems/)
  m.close()
})

test('compiled Reading completes a local library round with assisted scoring and keeps progress',local('reading'),async()=>{
  const m=machine(),s=await m.open('reading')
  const library=JSON.parse(readFileSync(folder('reading')+'library.json'))
  const words=library.activities['Word Hop'].filter(item=>item.level===library.levels.indexOf('1st grade'))
  m.tap(/play Word/)
  m.tap('Hear the word')
  m.tick()
  assert.ok(m.notices.length)
  for(let i=0;i<10;i++) {
    assert.ok(m.inspect().text.includes(words[i].text))
    if (i===0) {
      for (const [d,open,rotated] of [[pad,false,true],[byId.get('iphone-duo'),true,false],[phone,false,true],[phone,false,false]]) {
        s.resize(d,metrics(d,open,rotated))
        assert.ok(m.has('Close adventure'))
        assert.ok(m.inspect().text.includes(words[i].text))
      }
      s.event('configuration',JSON.stringify({dark:true,fontScale:1.05}))
      assert.equal(s.darkMode(),false)
    }
    m.tap(/grown-up heard/)
    assert.ok(m.has(/grown-up heard/).disabled)
    m.tap(/grown-up heard/)
    assert.ok(m.content().includes(i+1+' star'))
    m.tick(900)
  }
  assert.match(m.content(),/10 words read. 10 stars earned/)
  m.tap('Next words')
  assert.ok(m.inspect().text.includes(words[10].text))
  m.tap('Close adventure')
  const reopened=await m.open('reading')
  m.tap('Progress')
  assert.match(m.content(),/read 10 words/)
  m.tap('Home')
  m.tap(/play Word/)
  reopened.sound(true)
  const count=m.audio.length
  m.tap(/grown-up heard/)
  assert.equal(m.audio.length,count)
  assert.ok(m.timers.size)
  m.close()
})

test('compiled sentence builder uses a custom Swift Layout and retains selected tiles after rotation',local('reading'),async()=>{
  const m=machine(),s=await m.open('reading')
  const library=JSON.parse(readFileSync(folder('reading')+'library.json'))
  const sentence=library.activities['Sentence Scramble'].find(item=>item.level===library.levels.indexOf('1st grade')).text
  const words=sentence.split(/\s+/)
  m.tap('Games')
  s.scroll(8000,0)
  m.tap(/build a sentence/)
  assert.ok(m.has(/grown-up heard/).disabled)
  const p=metrics(phone)
  s.touch('down',{x:p.px*.5,y:p.py*.64})
  s.touch('move',{x:p.px*.5,y:p.py*.28})
  s.touch('up',{x:p.px*.5,y:p.py*.28})
  assert.ok(m.has('Check my sentence').disabled)
  m.tap(words[0])
  s.resize(pad,metrics(pad))
  assert.ok(m.has('Put '+words[0]+' back'))
  m.tap('Start over')
  for (const word of [...words].reverse()) m.tap(word)
  m.tap('Check my sentence')
  assert.match(m.content(),/Try another order/)
  m.tap('Start over')
  for (const word of words) m.tap(word)
  m.tap('Check my sentence')
  assert.ok(m.inspect().text.includes(sentence))
  m.tap(/grown-up heard/)
  m.tick()
  assert.match(m.content(),/SENTENCE 2 OF/)
  m.close()
})

test('compiled Math supports retries, answer reveal, typed profile names and a nested grade menu',local('math'),async()=>{
  const m=machine(),s=await m.open('math')
  m.tap(/play Count/)
  for (let attempt=0;attempt<2;attempt++) {
    m.tap('0')
    m.tap('Check answer')
  }
  assert.ok(m.has('Next problem'))
  assert.match(m.content(),/0 stars/)
  m.tap('Next problem')
  assert.match(m.content(),/PROBLEM 2 OF 10/)
  m.tap('Close game')
  m.tap(/Switch player/)
  m.tap('Add player')
  assert.ok(m.has('Create').disabled)
  assert.ok(m.input.focused)
  m.input.value='Sk'
  m.input.oninput({isComposing:true})
  assert.equal(m.input.value,'Sk')
  m.input.oninput({isComposing:false})
  assert.equal(m.input.value,'')
  s.text('y')
  s.key('Digit1')
  assert.ok(m.inspect().text.includes('Sky1'))
  m.input.onbeforeinput({inputType:'deleteContentBackward',preventDefault:noop})
  m.input.onkeydown({key:'Enter',preventDefault:noop})
  assert.equal(m.input,undefined)
  m.tap(/Matches age/)
  m.tap(/^2nd grade/)
  assert.ok(m.inspect().text.includes('Sky'))
  m.tap('Create')
  assert.match(m.content(),/2ND GRADE MATH/)
  m.tap(/Switch player/)
  m.tap('Player')
  assert.match(m.content(),/1ST GRADE MATH/)
  m.close()
})

for (const id of ['math','reading']) {
  test('compiled '+id+' activities launch from the scrolling Games tab and return to the same card',local(id),async()=>{
    const m=machine(),s=await m.open(id),seen=new Set()
    m.tap('Games')
    for (let step=0;step<12;step++) {
      const actions=m.inspect().controls.filter(c=>c.label.startsWith("Let's ") && c.height>40)
      for (const {label} of actions) {
        if (seen.has(label)) continue
        seen.add(label)
        m.tap(label)
        m.tap(/hint/i)
        m.tick()
        assert.ok(m.has(/^Close /))
        const first=m.content()
        m.tap(/^Skip /)
        m.tick()
        assert.notEqual(m.content(),first)
        m.tap(/^Close /)
        assert.ok(m.has(label),'Lost the card for '+label)
      }
      s.scroll(330,0)
    }
    assert.equal(seen.size,id==='math'?7:6)
    m.tap('Rewards')
    assert.match(m.content(),/My rewards/)
    m.tap('Parents')
    assert.match(m.content(),/Parent corner/)
    m.close()
  })

  test('compiled '+id+' keeps controls reachable at each distinct iOS display size and orientation',local(id),async()=>{
    const m=machine(),s=await m.open(id),seen=new Set()
    m.tap(/^Let's play /)
    const prompt=id==='math'? /What is / : m.inspect().text[m.inspect().text.indexOf('WORD 1 OF 10')+1]
    for(const d of byId.values()) if (d.os==='ios') {
      for (const rotated of [false,true]) for(const open of d.inner?[false,true]:[false]) {
        const screen=metrics(d,open,rotated)
        const {px,py,top,right,bottom,left}=screen
        const key=[px,py,screen.width,screen.height,top,right,bottom,left].join(',')
        if (seen.has(key)) continue
        seen.add(key)
        s.resize(d,screen)
        assert.equal(s.capture().width,px)
        assert.equal(s.capture().height,py)
        const at={x:px*.5,y:py*.83}
        s.scroll(-10000,0,at)
        assert.ok(m.has(/^Close /),d.id)
        if (id==='math') {
          assert.match(m.content(),prompt)
          assert.ok(m.has('Check answer'),d.id)
          // The source uses an outer ScrollView for very short screens.
          if (!m.has('0') || !m.has('Hint')) s.scroll(10000,0,at)
          assert.ok(m.has('0'),d.id)
        } else {
          assert.ok(m.inspect().text.includes(prompt),d.id)
          assert.ok(m.has(/grown-up heard/),d.id)
        }
        assert.ok(m.has(/hint/i) && m.has(/^Skip /),d.id)
      }
    }
    assert.ok(seen.size>10)
    m.close()
  })
}
