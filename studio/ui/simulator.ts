import { devices, metrics } from '../../runtime/devices.mjs'
import { apkProgram } from '../../web/packages'
import { openAppStorage,profileId } from '../../web/storage.mjs'
import { openDexPreferences } from '../../web/dex-preferences.mjs'
import type { App, Launch, Session, Device, Control, Point } from '../../web/types'
import { digest } from '../../runtime/digest.mjs'

export type Platform='ios'|'android'
export type PreviewBuild={platform:Platform,format:'apk'|'ipa'|'wasm',app:{id:string,name:string}}

type Handlers={
  notice:(text:string)=>void
  error:(text:string)=>void
  event:(kind:string,data:unknown)=>void
  changed:()=>void
  permission:(name:string)=>Promise<boolean>
  offline?:boolean
}
export const models:Device[]=devices
const studioDevices = (os:Platform) => models.filter(d=>d.os===os)
const defaults={ios:'iphone-18-pro',android:'pixel-7'}
function getModel(os:Platform) {
  let id = defaults[os]
  try { id = localStorage.getItem('studio-device-'+os) || id } catch {}
  return studioDevices(os).find(d=>d.id===id) || studioDevices(os)[0]
}
const tick=()=>new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()))
const empty=()=>({text:[] as string[],controls:[] as Control[]})

export class Simulator<Build extends PreviewBuild = PreviewBuild> {
  device=getModel('ios')
  display=metrics(this.device)
  dark=false
  muted=true
  rotated=false
  unfolded=false
  paused=false
  zoom=1
  session?:Session
  app?:App
  build?:Build
  running=false
  private preferences?:Awaited<ReturnType<typeof openDexPreferences>>
  private pointer?:number
  private frames=0
  get frameCount(){return this.frames}
  private captured=0
  private selected?:Control

  constructor(private stage:HTMLElement,private shell:HTMLElement,private mount:HTMLElement,
    private plane:HTMLElement,private handles:Handlers) {
    // Studio uses the browser keyboard. The full simulator normally provides
    // its own soft keyboard and suppresses the OS keyboard on Android.
    mount.addEventListener('focusin',e=>{
      const input=e.target
      if((input instanceof HTMLInputElement||input instanceof HTMLTextAreaElement)&&input.inputMode==='none'){
        input.inputMode='text'
      }
    })
    // SwiftUI uses an invisible single-line HTML input as its keyboard bridge.
    // Forward line breaks before the browser strips them during a paste.
    mount.addEventListener('paste',e=>{
      if(this.paused||this.build?.format!=='wasm'||!this.session?.text||
          !(e.target instanceof HTMLInputElement)||!e.target.classList.contains('guest-text-input'))return
      const value=e.clipboardData?.getData('text/plain')
      if(!value||!/[\r\n]/.test(value))return
      e.preventDefault()
      this.session.text(value.replace(/\r\n?/g,'\n'))
    })
    const hit = (e:MouseEvent) => {
      const r=plane.getBoundingClientRect()
      return {x:(e.clientX-r.x)*this.display.px/r.width,y:(e.clientY-r.y)*this.display.py/r.height}
    }
    plane.onpointerdown=e=>{
      if(this.paused||!e.isPrimary||e.button!==0||!this.session)return
      e.preventDefault()
      this.pointer=e.pointerId
      plane.focus({preventScroll:true})
      plane.setPointerCapture(e.pointerId)
      this.highlight()
      this.syncAudio()
      this.session.touch('down',hit(e))
    }
    plane.onpointermove=e=>{if(e.pointerId===this.pointer)this.session?.touch('move',hit(e))}
    plane.onpointerup=e=>{
      if(e.pointerId!==this.pointer)return
      this.pointer=undefined
      this.session?.touch('up',hit(e))
      this.handles.changed()
    }
    plane.onpointercancel=plane.onlostpointercapture=()=>{
      if(this.pointer!=null)this.session?.cancel?.()
      this.pointer=undefined
    }
    plane.onwheel=e=>{
      if(!this.session?.scroll||this.paused)return
      e.preventDefault();this.session.scroll(e.deltaY,e.deltaX,hit(e))
    }
    plane.onkeydown=e=>{if(this.session&&!this.paused&&!e.metaKey&&!e.ctrlKey&&e.key!=='Tab'){
      e.preventDefault();this.session.key(e.key)
    }}
    plane.onkeyup=e=>this.session?.key(e.key,true)
    new ResizeObserver(()=>this.layout()).observe(stage)
    this.layout()
  }

  setOS(platform:Platform) {
    if(this.device.os!==platform){
      this.rotated=false
      this.unfolded=false
      this.choose(getModel(platform))
    }
  }
  choose(device:Device) {
    this.device=device
    try { localStorage.setItem('studio-device-'+device.os,device.id) } catch {}
    if(!device.inner)this.unfolded=false
    this.resize()
  }
  resize() {
    this.display=metrics(this.device,this.unfolded,this.rotated)
    this.highlight()
    this.layout()
    if(this.build?.platform===this.device.os)this.session?.resize(this.device,this.display)
    this.handles.changed()
  }
  layout() {
    const {width,height,radius,pad,landscape,top}=this.display
    const x=this.stage.clientWidth-58,y=this.stage.clientHeight-56
    const scale=Math.max(0.1,Math.min(x/width,y/height,1.25)*this.zoom)
    const style=this.shell.style
    style.width=(width*scale)+'px'
    style.height=(height*scale)+'px'
    style.setProperty('--device-radius',(Math.max(4,radius)*scale)+'px')
    style.setProperty('--device-scale',String(scale))
    this.shell.dataset.os=this.device.os
    this.shell.dataset.island=String(!landscape&&!pad&&this.device.os==='ios'&&top>=56)
    this.shell.dataset.camera=String(!landscape&&!pad&&this.device.os==='android'&&top>=26)
    this.shell.dataset.bar=String(!landscape&&!pad&&this.display.bottom>=18)
    this.shell.dataset.dark=String(this.dark)
    if(this.selected)this.highlight(this.selected)
  }
  configure() {
    this.session?.event?.('configuration',JSON.stringify({dark:this.dark,online:!this.handles.offline&&navigator.onLine,wifi:!this.handles.offline,
      airplane:false,fontScale:1,charging:false,battery:89,reduceMotion:false}))
    this.layout()
  }
  syncAudio(){
    // The IPA audio host accepts an enabled flag. Android and Swift accept muted.
    this.session?.sound(this.build?.format==='ipa'?!this.muted:this.muted)
  }
  pause(value:boolean) {
    if(!this.session||this.paused===value)return
    this.paused=value
    this.session.event?.(value?'pause':'resume')
    this.handles.changed()
  }
  restart() {
    if(!this.session)return
    this.pause(false)
    this.session.restart()
    this.handles.changed()
  }
  async stop() {
    this.running=false
    this.paused=false
    this.pointer=undefined
    this.highlight()
    const session=this.session,prefs=this.preferences
    this.session=undefined;this.app=undefined;this.build=undefined;this.preferences=undefined
    session?.dispose()
    this.mount.replaceChildren()
    await prefs?.flush()
    await prefs?.dispose()
  }

  async clearStorage() {
    if(!this.app)return
    const app=this.app
    await this.stop()
    const store=await openAppStorage(profileId(),app)
    await store.clear()
  }

  protected async createIOS(build:Build):Promise<(launch:Launch)=>Session> {
    if(build.format!=='ipa')throw new Error('An iOS device build is required.')
    return (await import('../../web/ios')).ios
  }

  protected async launch(app:App,build:Build,key:string,signal:AbortSignal) {
    // Keep authentication of each binary independent from its development
    // data. A new workspace or a different OS always gets a new store.
    const storage=await digest(new TextEncoder().encode('studio/'+key+'/'+build.platform))
    signal.throwIfAborted()
    await this.stop()
    signal.throwIfAborted()
    this.build=build
    this.setOS(build.platform)
    this.app={...app,revision:storage}
    this.frames=0
    this.captured=performance.now()
    let resolve!:()=>void, reject!:(reason:unknown)=>void
    const promise=new Promise<void>((ok,fail)=>{resolve=ok;reject=fail})
    const ready={promise,resolve,reject}
    const active=()=>this.build===build
    const error=(message:string)=>{
      if(!active())return
      if(this.running){this.running=false;this.handles.error(message)}
      ready.reject(new Error(message))
    }
    const launch:Launch={
      app:this.app,device:this.device,display:this.display,mount:this.mount,muted:this.muted,dark:this.dark,
      notice:this.handles.notice,home:()=>{if(active())this.pause(true)},
      ready:()=>ready.resolve(),error,source:()=>{},
      frame:()=>{if(active())this.frames++},
      isActive:()=>active()&&!this.paused,
      log:(kind,data)=>{if(active())this.handles.event(kind,data)},
      post:(title,body)=>{if(active())this.handles.notice(title+' · '+body);return active()},
      request:(permission,reply)=>void this.handles.permission(permission).then(granted=>{if(active())reply(granted)}),
    }
    signal.onabort=()=>ready.reject(signal.reason)
    const timeout=window.setTimeout(()=>error('The app did not reach its first screen in 35 seconds.'),35000)
    // Rejections may arrive while the engine module is still loading.
    void ready.promise.catch(()=>{})
    try {
      if(build.format==='apk'){
        const [{dexActivity},{dex,resources,issuers,...verified}]=await Promise.all([
          import('../../web/dex'),apkProgram(app,signal,this.display.dpi??160,this.dark)])
        signal.throwIfAborted()
        Object.assign(launch.app.android!,verified)
        launch.androidIssuers=issuers
        const prefs=await openDexPreferences(this.app,this.handles.notice)
        if(signal.aborted||!active()){await prefs.dispose();throw new DOMException('Build cancelled','AbortError')}
        this.preferences=prefs
        this.session=dexActivity(launch,dex,resources,prefs)
      } else {
        const create=await this.createIOS(build)
        signal.throwIfAborted()
        if(!active())throw new DOMException('Build superseded','AbortError')
        this.session=create(launch)
      }
      await ready.promise
      signal.throwIfAborted()
      if(!active())throw new DOMException('Build superseded','AbortError')
      if(launch.display!==this.display)this.session.resize(this.device,this.display)
      this.configure()
      this.syncAudio()
      this.running=true
      this.handles.changed()
    }catch(e){
      if(active())await this.stop()
      throw e
    }finally{clearTimeout(timeout);signal.onabort=null}
  }

  inspect() { return this.session?.inspect?.()??empty() }
  highlight(control?:Control) {
    this.selected=control
    const mark=this.plane.firstElementChild as HTMLElement
    mark.hidden=!control
    if(!control)return
    const {px,py}=this.display
    Object.assign(mark.style,{left:control.x/px*100+'%',top:control.y/py*100+'%',
      width:control.width/px*100+'%',height:control.height/py*100+'%'})
  }
  async tap(value:string|Point|Control) {
    const s=this.session
    if(!s||this.paused)throw new Error('Run or resume the app first.')
    const {px,py,width,height}=this.display
    let point:Point
    if(typeof value==='string') {
      const controls=this.inspect().controls.filter(c=>!c.disabled)
      const query=value.toLowerCase()
      const exact=controls.filter(c=>c.label===value)
      const found=exact.length?exact:controls.filter(c=>c.label.toLowerCase().includes(query))
      if(found.length!==1)throw new Error(found.length?'Several controls match. Use a full label.':'No matching control.')
      value=found[0]
    }
    if('width'in value)point={x:value.x+value.width/2,y:value.y+value.height/2}
    else point={x:value.x*px/width,y:value.y*py/height}
    if(!Number.isFinite(point.x+point.y)||point.x<0||point.y<0||point.x>=px||point.y>=py)throw new Error('Outside the display.')
    s.touch('down',point)
    await tick()
    if(this.session!==s)return
    s.touch('up',point)
    await tick()
    this.handles.changed()
  }
  async snapshot() {
    const s=this.session
    const canvas=await s?.snapshot?.(1920)??s?.capture()
    if(!canvas)throw new Error('Wait for the first rendered frame.')
    return canvas.toDataURL('image/png')
  }
  frameStats(){
    const now=performance.now()
    const fps=Math.round(this.frames*1000/Math.max(1,now-this.captured))
    this.captured=now;this.frames=0
    return fps
  }
}
