import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'

const {outputFiles}=buildSync({entryPoints:['web/capture.ts'],bundle:true,format:'iife',globalName:'capture',write:false})
const vp8='video/webm;codecs=vp8'
function fixture(options={}) {
  let now=123456,serial=0
  const raf=new Map(),ticks=new Map(),downloads=[],recorders=[],streams=[],draws=[],types=[]
  const toast={},button={
    classList:{toggle(_,on){button.on=on}},on:false,
    append(node){this.time=node},setAttribute(key,value){this[key]=value},
  }
  class MediaRecorder {
    static isTypeSupported(type) {
      types.push(type)
      return (options.supported??[vp8]).includes(type)
    }
    constructor(stream,settings) {
      if(options.fail==='constructor')throw new Error('missing codec')
      recorders.push(this)
      this.stream=stream
      this.settings=settings
      this.mimeType=options.actual??settings.mimeType
      this.state='inactive'
      this.stops=0
    }
    start(ms) {
      this.slice=ms
      this.state='recording'
      if(options.fail==='start')throw new Error('permission denied')
      if(options.fail==='sync')this.onerror()
    }
    stop(){
      this.state='inactive'
      this.stops++
      if(options.fail==='stop')throw new Error('stream ended')
    }
    chunk(text) {this.ondataavailable({data:new Blob([text],{type:this.mimeType})})}
    finish(){this.state='inactive';this.onstop()}
  }
  const document={
    getElementById:id=>id==='record'?button:toast,
    createTextNode:textContent=>({textContent,remove(){delete button.time}}),
    createElement(tag){
      if(tag==='a')return {click(){downloads.push({file:this.href,name:this.download})}}
      assert.equal(tag,'canvas')
      return {
        getContext:()=>({fillRect(){},drawImage(frame,...dest){draws.push(dest)}}),
        captureStream(fps){
          if(options.fail==='stream')throw new Error('unsupported capture')
          const tracks=[0,1].map(()=>({stops:0,stop(){this.stops++}}))
          const stream={fps,width:this.width,height:this.height,getTracks:()=>tracks}
          streams.push(stream)
          return stream
        },
      }
    },
  }
  const env={document,MediaRecorder,Blob,Date:{now:()=>now},URL:{createObjectURL:file=>file},
    requestAnimationFrame(fn){
      if(options.fail==='raf')throw new Error('page closed')
      raf.set(++serial,fn)
      return serial
    },cancelAnimationFrame:id=>raf.delete(id),
    setInterval(fn,ms){ticks.set(++serial,{fn,ms});return serial},clearInterval:id=>ticks.delete(id),
    setTimeout(){},clearTimeout(){}}
  if(options.fail==='unsupported')delete env.MediaRecorder
  env.window=env
  runInNewContext(outputFiles[0].text,env)
  return {
    button,toast,downloads,recorders,streams,draws,types,raf,ticks,...env.capture,
    start:(name='clip',source=()=>({width:320,height:240}))=>env.capture.toggleRecord(source,name),
    advance(ms){now+=ms;for(const {fn} of [...ticks.values()])fn()},
    draw(){for(const [id,fn] of [...raf]){raf.delete(id);fn()}},
    clean(){
      assert.equal(raf.size+ticks.size,0)
      assert.equal(button.on,false)
      assert.equal(button.time,undefined)
      for(const stream of streams)assert.deepEqual(stream.getTracks().map(t=>t.stops),[1,1])
    },
  }
}

for(const fail of ['constructor','start','sync'])test('recorder releases all resources on '+fail+' failure',()=>{
  const options={fail},f=fixture(options)
  f.start()
  assert.equal(f.streams.length,1)
  f.clean()
  assert.match(f.toast.textContent,/unavailable/)
  options.fail=undefined
  f.start('next')
  assert.equal(f.button.on,true)
  f.stopRecording()
  f.clean()
})

test('an inactive recorder error discards the partial file and its queued callbacks',()=>{
  const f=fixture()
  f.start()
  const [video]=f.recorders
  video.chunk('partial')
  video.state='inactive'
  video.onerror()
  video.chunk('tail')
  video.finish()
  f.clean()
  assert.equal(video.stops,0)
  assert.equal(f.downloads.length,0)
  assert.match(f.toast.textContent,/failed/)
})

test('a stopped recorder can finish its own download without changing a newer recording',async()=>{
  const f=fixture()
  f.start('first')
  const [old]=f.recorders,[staleDraw]=f.raf.values(),[staleTimer]=f.ticks.values()
  old.chunk('a')
  f.start()
  f.clean()
  f.start('second')
  const next=f.recorders[1]
  old.onerror()
  staleDraw()
  staleTimer.fn()
  old.chunk('')
  old.chunk('b')
  old.finish()
  old.finish()
  assert.equal(f.downloads.length,1)
  assert.equal(f.downloads[0].name,'first.webm')
  assert.equal(await f.downloads[0].file.text(),'ab')
  assert.equal(f.button.on,true)
  assert.equal(f.button['aria-label'],'Stop recording')
  assert.equal(next.stops,0)
  assert.equal(f.ticks.size,1)
  assert.equal(f.raf.size,1)
  assert.equal(f.draws.length,2)
  f.stopRecording()
  next.finish()
  assert.match(f.toast.textContent,/No video frames/)
  assert.equal(f.button.title,'Start recording')
  f.clean()
})

test('letterboxing uses real frame dimensions, and duration follows the clock even when ticks stall',()=>{
  const f=fixture()
  let frame={width:320,height:240}
  f.start('rotate',()=>frame)
  const [video]=f.recorders
  assert.equal(video.settings.videoBitsPerSecond,8_000_000)
  assert.equal(video.stream.fps,30)
  assert.equal(video.slice,1000)
  assert.equal([...f.ticks.values()][0].ms,500)
  frame={width:240,height:320}
  f.draw()
  frame=null
  f.draw()
  frame={width:0,height:10}
  f.draw()
  frame={width:667,height:201}
  f.draw()
  assert.deepEqual(f.draws,[[0,0,320,240],[70,0,180,240],[0,(240*667-320*201)/(2*667),320,320*201/667]])
  assert.deepEqual([video.stream.width,video.stream.height],[320,240])
  f.advance(61_999)
  assert.equal(f.button.time.textContent,'1:01')
  f.advance(238_000)
  assert.equal(f.button.time.textContent,'4:59')
  f.advance(1)
  assert.equal(video.stops,1)
  f.clean()
})

test('browser-initiated stop cleans up and selects the actual container, independent of codec parameters',()=>{
  for(const [supported,actual,suffix,probes] of [
    [[vp8],'video/webm;codecs=mp4a','.webm',[vp8]],
    [['video/mp4'],'video/MP4;codecs=avc1','.mp4',[vp8,'video/mp4']],
    [['video/webm'],'video/webm','.webm',[vp8,'video/mp4','video/webm']],
    [[], 'video/mp4','.mp4',[vp8,'video/mp4','video/webm']],
  ]) {
    const f=fixture({supported,actual})
    f.start()
    const [video]=f.recorders
    assert.deepEqual(f.types,probes)
    assert.equal(video.settings.mimeType,supported[0])
    video.chunk('frame')
    video.finish()
    f.clean()
    assert.equal(video.stops,0)
    assert.equal(f.downloads[0].name,'clip'+suffix)
    assert.equal(f.downloads[0].file.type,actual.toLowerCase())
  }
})

test('a source that fails mid-recording cannot leave a background stream or timer',()=>{
  const f=fixture()
  let calls=0
  f.start('error',()=>{
    if(calls++)throw new Error('lost canvas')
    return {width:10,height:10}
  })
  f.draw()
  assert.equal(f.recorders[0].stops,1)
  f.clean()
})

test('screenshots retain native dimensions and missing frames do not open streams',()=>{
  const f=fixture()
  f.start('missing',()=>null)
  assert.equal(f.streams.length,0)
  assert.match(f.toast.textContent,/first frame/)
  const png=new Blob(['image'],{type:'image/png'})
  f.screenshot({width:1440,height:2560,toBlob:fn=>fn(png)},'page')
  assert.deepEqual(f.downloads,[{file:png,name:'page.png'}])
  assert.match(f.toast.textContent,/1440 × 2560/)
})

test('unavailable sources, streams, or browser support never open a live recorder',()=>{
  for(const fail of ['source','stream','unsupported']){
    const f=fixture({fail})
    f.start('clip',()=>{
      if(fail==='source')throw new Error('display unavailable')
      return {width:100,height:100}
    })
    assert.equal(f.recorders.length,0)
    assert.match(f.toast.textContent,/unavailable|does not support/)
    f.clean()
  }
})

test('recorder and track cleanup survives animation scheduling and stop errors',()=>{
  for(const fail of ['raf','stop']){
    const f=fixture({fail})
    f.start()
    if(fail==='stop')f.stopRecording()
    assert.equal(f.recorders[0].stops,1)
    f.clean()
  }
})
