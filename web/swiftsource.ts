import { deviceRules } from '../runtime/devices.mjs'
import { engineRules } from '../runtime/engines.mjs'
import makeSwiftSourceCore from '../runtime/wasm/web-swiftsource-core.mjs'
import { fixed } from './ios-oil'
import { swiftCanvas, type SwiftExports } from './swiftsource-canvas'
import { swiftBundle, swiftFiles } from './swiftsource-wasi'
import type { Inspection, Launch, Session } from './types'

const sourceCore=makeSwiftSourceCore({})

// One Swift reactor, one Oil view hierarchy and one virtual filesystem per task.
// A restart discards Swift's heap and outstanding jobs, keeping the documents.
export function swiftsource(launch:Launch):Session {
  const surface=document.createElement('canvas')
  surface.setAttribute('aria-label',launch.app.title)
  launch.mount.append(surface)
  const pictures=new Map<string,ImageBitmap>(),stop=new AbortController(),decoder=new TextDecoder(),jobs=new Map<()=>void,number>()
  let audio:AudioContext|undefined,input:HTMLInputElement|undefined,display=launch.display
  let inspection:Inspection={text:[],controls:[]},guest:SwiftExports|undefined,flush=()=>{}
  const canvas=swiftCanvas(surface,pictures,()=>guest!),{oil}=canvas
  oil.appearance(true,launch.dark,true,fixed(1)); oil.set_muted(launch.muted)
  const bytes=(p:number,n:number)=>new Uint8Array(guest!.memory.buffer,p,n)
  const text=(p:number,n:number)=>decoder.decode(bytes(p,n))

  function end() {
    canvas.clear(); inspection={text:[],controls:[]}; guest=undefined
    input?.remove(); input=undefined
    for (const timer of jobs.values()) window.clearTimeout(timer)
    jobs.clear()
    void audio?.close(); audio=undefined
  }
  function fail(error:unknown) {
    if (!oil.session_stop(false)) return
    end(); launch.error(error instanceof Error ? error.message : String(error))
  }
  function draw(layout=true) {
    inspection=canvas.draw(layout)
    if (layout) { flush(); focusInput() }
    launch.source(); launch.frame()
  }
  const configure=()=>{ canvas.configure(display); if (guest) draw() }
  function update(action:()=>number|void) {
    if (!guest) return
    try {
      const mode=action()
      if (mode===3) launch.home()
      else if (mode) draw(mode===2)
    } catch (error) { fail(error) }
  }
  const sendKey=(code:string,up=false)=>update(()=>oil.reactor_key(engineRules.engine_key(code,false),up))
  const sendText=(value:string)=>update(()=>canvas.commit(value))
  // Capture committed characters in the same hidden input used by the IPA
  // runtime. Swift owns the field contents. Shell shortcuts ignore inputs.
  function focusInput() {
    const act=oil.input_action(!!input)
    if (act===1) { input!.remove(); input=undefined }
    if (act<2) return
    if (act===2) {
      const field=input=Object.assign(document.createElement('input'),{className:'guest-text-input',autocomplete:'off',spellcheck:false})
      field.setAttribute('aria-label',launch.app.title+' text input')
      field.onkeydown=e=>{ if (oil.field_keydown(field===input,engineRules.engine_key(e.key,false),e.isComposing)) { e.preventDefault(); sendKey(e.key) } }
      field.onbeforeinput=e=>{ if (oil.field_before_input(field===input,e.inputType??'',e.isComposing)) { e.preventDefault(); sendKey('Backspace') } }
      field.oninput=e=>{ if (oil.field_commit(field===input,(e as InputEvent).isComposing)) { const v=field.value; field.value=''; sendText(v) } }
      launch.mount.append(field)
    }
    input!.focus({preventScroll:true})
  }
  function schedule(id:number,delay:number) {
    const gen=oil.session_generation()
    const due=()=>{ if (jobs.delete(due)) update(()=>oil.reactor_due(gen,id)) }
    jobs.set(due,window.setTimeout(due,delay))
  }
  const syncSound=()=>{ const act=oil.audio_sync(!!audio); if (act) void (act===1 ? audio!.resume() : audio!.suspend()) }
  function play(p:number,n:number) {
    if (!oil.audio_play(!!globalThis.AudioContext)) return
    const context=audio??=new AudioContext()
    void context.decodeAudioData(bytes(p,n).slice().buffer).then(buffer=>{
      if (!oil.audio_commit(context===audio)) return
      const s=context.createBufferSource(); s.buffer=buffer; s.connect(context.destination); s.start()
    }).catch(()=>{ if (context===audio) launch.log('audio','Could not decode local audio.') })
  }
  const host={
    string:(p:number,n:number)=>canvas.string(text(p,n)),
    notice:(p:number,n:number)=>launch.notice(text(p,n)),
    graphics:canvas.graphics,play,schedule,
  }
  const sourceError=String(sourceCore.source_build_error(launch.app.id,!!launch.app.files?.includes('app.wasm')))
  const loading=Promise.all([
    sourceError ? Promise.reject(new Error(sourceError)) : swiftBundle(launch.app,pictures,stop.signal,oil),
    swiftFiles(launch.app,()=>{ if (!stop.signal.aborted) launch.log('storage','Progress is available only in this session.') },oil),
  ])
  async function start() {
    const current=oil.session_start()
    if (!current) return
    end()
    try {
      const [{program,resources},files]=await loading
      if (!oil.session_pending(current)) return
      const disk=files(resources)
      const instance=await WebAssembly.instantiate(program,{wasi_snapshot_preview1:disk.wasi.wasiImport,oil:oil.raw,host})
      if (!oil.session_install(current)) return
      guest=instance.exports as unknown as SwiftExports
      flush=disk.flush; disk.wasi.initialize({exports:guest}); guest.uiInstall()
      configure(); launch.ready()
    } catch (error) { if (current===oil.session_generation()) fail(error) }
  }
  void start()
  const capture=()=>guest ? surface : null
  return {
    restart:()=>{ void start() },
    capture,framebuffer:capture,inspect:()=>inspection,darkMode:()=>!!oil.metric(1),
    sound(value) { oil.set_muted(value); syncSound() },
    resize(_device,next) { display=next; update(configure) },
    touch(action,at) { update(()=>oil.reactor_pointer(deviceRules.touch_action(action),fixed(at.x),fixed(at.y))) },
    cancel() { update(()=>oil.reactor_pointer(3,0,0)) },
    scroll(dy,dx,at={x:display.px/2,y:display.py/2}) { update(()=>+oil.wheel(fixed(at.x),fixed(at.y),fixed(dx),fixed(dy))) },
    key:sendKey,text:sendText,
    event(type,value) {
      const cfg=type==='configuration' && value ? JSON.parse(value) : null
      const route=oil.session_event(type,!!cfg,cfg?.dark!=null,!!cfg?.dark,cfg?.fontScale!=null,fixed(cfg?.fontScale??1))
      if (route===1) update(configure)
      else if (route) {
        syncSound()
        if (route===3) for (let i=0,n=oil.drain_waiting(); i<n; i++) schedule(oil.waiting_job(i),0)
        update(draw)
      }
    },
    dispose() {
      if (!oil.session_stop(true)) return
      stop.abort(); end()
      for (const picture of pictures.values()) picture.close()
      pictures.clear(); surface.remove()
    },
  }
}
