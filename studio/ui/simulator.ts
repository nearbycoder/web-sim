import { devices, metrics } from '../../runtime/devices.mjs'
import { apkProgram } from '../../web/packages'
import { openAppStorage, profileId, exportStateSnapshot, importStateSnapshot, validateStateSnapshot } from '../../web/storage.mjs'
import { openDexPreferences } from '../../web/dex-preferences.mjs'
import {
  DYNAMIC_TYPE_PRESETS,
  LOCATION_ROUTES,
  SIMULATOR_LOCATIONS,
  Services,
  type AppearanceMode,
  type BiometricKind,
  type BiometricOutcome,
  type LocationRouteId,
  type ShakeEvent,
  type SimulatedLocation,
} from '../../web/services'
import type { App, Launch, Session, Device, Control, Point } from '../../web/types'
import { digest } from '../../runtime/digest.mjs'
import makeStudioUiSimulator from '../../runtime/wasm/studio-ui-simulator.mjs'

const core = makeStudioUiSimulator({})

export { DYNAMIC_TYPE_PRESETS, LOCATION_ROUTES, SIMULATOR_LOCATIONS }
export type { AppearanceMode, BiometricKind, BiometricOutcome, LocationRouteId, ShakeEvent, SimulatedLocation }

export const STUDIO_LOCATIONS:readonly Readonly<SimulatedLocation>[] = Object.freeze([
  SIMULATOR_LOCATIONS.san_francisco,
  SIMULATOR_LOCATIONS.new_york,
  SIMULATOR_LOCATIONS.london,
  SIMULATOR_LOCATIONS.tokyo,
  Object.freeze({ preset:'sydney', name:'Sydney', latitude:-33.8688, longitude:151.2093 }),
  SIMULATOR_LOCATIONS.cupertino,
])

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
function memoryStorage():Storage {
  const map=new Map<string,string>()
  return {
    get length(){return map.size},
    clear(){map.clear()},
    getItem(key:string){return map.get(key)??null},
    key(index:number){return [...map.keys()][index]??null},
    removeItem(key:string){map.delete(key)},
    setItem(key:string,value:string){map.set(key,String(value))},
  }
}
function studioStorage():Storage {
  try {
    if(typeof sessionStorage!=='undefined'){
      sessionStorage.getItem('web-sim.device.v1')
      return sessionStorage
    }
  } catch {}
  return memoryStorage()
}
const tick=()=>new Promise<void>(resolve=>typeof requestAnimationFrame==='function'?requestAnimationFrame(()=>resolve()):setTimeout(resolve,0))
const empty=()=>({text:[] as string[],controls:[] as Control[]})

export class Simulator<Build extends PreviewBuild = PreviewBuild> {
  readonly services=new Services(studioStorage())
  device=getModel('ios')
  display=metrics(this.device)
  muted=true
  rotated=false
  unfolded=false
  hingeAngle=180
  paused=false
  zoom=1
  layoutBounds=false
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
  private boundsLayer?:HTMLElement
  private keyboardEl?:HTMLElement
  private keyboardOpen=false
  private keyboardMode:'letters'|'symbols'='letters'
  private keyboardShift=false
  private lastGuestInput?:HTMLInputElement|HTMLTextAreaElement
  private wheelTimer=0
  private shakeTimer=0
  private suppressLocationEvent=false

  get dark():boolean { return !!this.services.state.hardware.dark }
  set dark(value:boolean) {
    this.services.configure({dark:value,appearance:value?'dark':'light'})
  }
  get appearanceMode():AppearanceMode { return this.services.appearanceMode }
  get fontScale():number { return this.services.state.hardware.fontScale || 1 }
  get reduceMotion():boolean { return !!this.services.state.hardware.reduceMotion }
  get locale():string { return this.services.state.hardware.locale || 'en-US' }
  get hour24():boolean|null { return this.services.state.hardware.hour24 ?? null }
  get location():SimulatedLocation { return this.services.location }
  get route():LocationRouteId { return this.services.route }
  get softKeyboard():boolean { return this.keyboardOpen }

  constructor(private stage:HTMLElement,private shell:HTMLElement,private mount:HTMLElement,
    private plane:HTMLElement,private handles:Handlers) {
    this.services.on('location',loc=>{
      if(this.suppressLocationEvent)return
      if(this.running&&!this.paused){
        this.session?.event?.('location',JSON.stringify(loc))
        this.configure()
      }
      this.handles.event('location',loc)
      this.handles.changed()
    })
    if(typeof document!=='undefined'&&typeof document.createElement==='function'&&typeof shell.appendChild==='function'){
      const layer=document.createElement('div')
      layer.className='layout-bounds'
      layer.hidden=true
      layer.setAttribute('aria-hidden','true')
      Object.assign(layer.style,{
        position:'absolute',inset:'0',pointerEvents:'none',zIndex:'5',overflow:'hidden',
      })
      shell.appendChild(layer)
      this.boundsLayer=layer
      const kbd=document.createElement('div')
      if(!document.getElementById?.('ios-soft-keyboard'))kbd.id='ios-soft-keyboard'
      kbd.className='studio-soft-keyboard'
      kbd.hidden=true
      kbd.setAttribute('role','region')
      kbd.setAttribute('aria-label','Software keyboard')
      const swallow=(e:Event)=>{e.preventDefault();e.stopPropagation()}
      kbd.addEventListener?.('pointerdown',swallow)
      kbd.addEventListener?.('mousedown',swallow)
      kbd.addEventListener?.('click',e=>e.stopPropagation())
      shell.appendChild(kbd)
      this.keyboardEl=kbd
      this.renderKeyboard()
    }
    // Studio uses the browser keyboard. The full simulator normally provides
    // its own soft keyboard and suppresses the OS keyboard on Android.
    mount.addEventListener('focusin',e=>{
      const input=e.target
      if(input instanceof HTMLInputElement||input instanceof HTMLTextAreaElement){
        if(input.inputMode==='none')input.inputMode='text'
        if(input.classList.contains('guest-text-input'))this.lastGuestInput=input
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
      return {
        x:core.hit_coordinate(e.clientX,r.x,r.width,this.display.px),
        y:core.hit_coordinate(e.clientY,r.y,r.height,this.display.py),
      }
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
      if(this.layoutBounds)this.renderLayoutBounds()
    }
    plane.onpointercancel=plane.onlostpointercapture=()=>{
      if(this.pointer!=null)this.session?.cancel?.()
      this.pointer=undefined
    }
    const onWheel=(e:WheelEvent)=>{
      if(!this.session?.scroll||this.paused)return
      const factor=core.wheel_factor(e.deltaMode,this.display.height)
      const dy=e.deltaY*factor, dx=e.deltaX*factor
      if(!Number.isFinite(dy)||!Number.isFinite(dx)||(!dy&&!dx))return
      e.preventDefault()
      this.session.scroll(dy,dx,hit(e))
      clearTimeout(this.wheelTimer)
      this.wheelTimer=setTimeout(()=>{
        this.wheelTimer=0
        if(this.layoutBounds)this.renderLayoutBounds()
        this.handles.changed()
      },160) as unknown as number
    }
    if(typeof plane.addEventListener==='function') plane.addEventListener('wheel',onWheel,{passive:false})
    else plane.onwheel=onWheel
    plane.onkeydown=e=>{if(this.session&&!this.paused&&!e.metaKey&&!e.ctrlKey&&e.key!=='Tab'){
      e.preventDefault();this.session.key(e.key)
    }}
    plane.onkeyup=e=>this.session?.key(e.key,true)
    if(typeof ResizeObserver!=='undefined')new ResizeObserver(()=>this.layout()).observe(stage)
    this.layout()
  }

  setOS(platform:Platform) {
    if(this.device.os!==platform){
      this.rotated=false
      this.unfolded=false
      this.hingeAngle=180
      this.choose(getModel(platform))
    }
  }
  choose(device:Device) {
    this.device=device
    try { localStorage.setItem('studio-device-'+device.os,device.id) } catch {}
    if(!device.inner)this.unfolded=false
    this.resize()
  }
  setOrientation(mode:'portrait'|'landscape') {
    const wantLandscape=core.orientation_is_landscape(mode)
    if(this.display.landscape!==wantLandscape){
      this.rotated=!this.rotated
      this.resize()
    }
  }
  setFold(state:'open'|'closed') {
    if(!this.device.inner)throw new Error('Select a foldable device first.')
    const open=state==='open'
    this.hingeAngle=core.fold_angle(open)
    if(this.unfolded!==open){
      this.unfolded=open
      this.resize()
    }
    this.display.angle=this.hingeAngle
    this.session?.hinge?.(this.hingeAngle)
    this.handles.changed()
  }
  setHinge(angle:number) {
    if(!this.device.inner)throw new Error('Select a foldable device first.')
    if(!core.hinge_angle_valid(angle))throw new Error('Use a hinge angle between 0 and 180 degrees.')
    this.hingeAngle=angle
    const open=angle>0
    if(this.unfolded!==open){
      this.unfolded=open
      this.resize()
    }
    this.display.angle=angle
    this.session?.hinge?.(angle)
    this.handles.changed()
  }
  resize() {
    this.display=metrics(this.device,this.unfolded,this.rotated)
    if(this.device.inner)this.display.angle=this.unfolded?this.hingeAngle:0
    this.highlight()
    this.layout()
    if(this.build?.platform===this.device.os)this.session?.resize(this.device,this.display)
    if(this.layoutBounds)this.renderLayoutBounds()
    this.handles.changed()
  }
  layout() {
    const {width,height,radius,pad,bottom,landscape,top}=this.display
    const scale=core.viewport_scale(this.stage.clientWidth,this.stage.clientHeight,width,height,this.zoom)
    const style=this.shell.style
    style.width=(width*scale)+'px'
    style.height=(height*scale)+'px'
    style.setProperty('--device-radius',core.device_radius(radius,scale)+'px')
    style.setProperty('--device-scale',String(scale))
    const isIOS=this.device.os==='ios', isAndroid=this.device.os==='android'
    this.shell.dataset.os=this.device.os
    this.shell.dataset.island=String(core.device_island(landscape,!!pad,isIOS,top))
    this.shell.dataset.camera=String(core.device_camera(landscape,!!pad,isAndroid,top))
    this.shell.dataset.bar=String(core.device_bar(landscape,!!pad,bottom))
    this.shell.dataset.dark=String(this.dark)
    if(this.keyboardEl){
      this.keyboardEl.dataset.os=this.device.os
      this.keyboardEl.dataset.dark=String(this.dark)
    }
    if(this.selected)this.highlight(this.selected)
    if(this.layoutBounds)this.renderLayoutBounds()
  }
  configure() {
    const hw=this.services.state.hardware
    const online=!this.handles.offline&&(typeof navigator==='undefined'?true:navigator.onLine)
    this.session?.event?.('configuration',JSON.stringify({
      dark:this.dark,
      appearance:this.appearanceMode,
      online,
      wifi:!this.handles.offline,
      airplane:false,
      fontScale:this.fontScale,
      charging:!!hw.charging,
      battery:typeof hw.battery==='number'?hw.battery:89,
      reduceMotion:this.reduceMotion,
      locale:this.locale,
      timeZone:hw.timeZone||'system',
      hour24:this.hour24,
      latitude:hw.latitude,
      longitude:hw.longitude,
      biometricsEnrolled:hw.biometricsEnrolled,
      biometricsKind:hw.biometricsKind,
      biometricsResult:hw.biometricsResult,
    }))
    this.layout()
  }
  setAppearance(mode:AppearanceMode,systemDark?:boolean) {
    const resolvedSystem=typeof systemDark==='boolean'
      ? systemDark
      : (typeof matchMedia==='function'?matchMedia('(prefers-color-scheme: dark)').matches:false)
    this.services.setAppearanceMode(mode,resolvedSystem)
    this.configure()
    this.handles.changed()
  }
  applySystemDark(dark:boolean) {
    if(this.appearanceMode!=='system')return
    this.services.applySystemDark(dark)
    this.configure()
    this.handles.changed()
  }
  setFontScale(scale:number) {
    if(!Number.isFinite(scale)||scale<0.5||scale>3)throw new Error('Unsupported font scale.')
    this.services.configure({fontScale:scale})
    this.configure()
    this.handles.changed()
  }
  setReduceMotion(enabled:boolean) {
    this.services.configure({reduceMotion:!!enabled})
    this.configure()
    this.handles.changed()
  }
  setLocale(locale:string) {
    this.services.configure({locale})
    this.configure()
    this.handles.changed()
  }
  setHour24(hour24:boolean|null) {
    this.services.configure({hour24})
    this.configure()
    this.handles.changed()
  }
  setLocation(input:Partial<SimulatedLocation>|string):SimulatedLocation {
    let resolved:Partial<SimulatedLocation>|string=input
    if(typeof input==='string'){
      resolved=STUDIO_LOCATIONS.find(loc=>loc.preset===input)??input
    } else if(typeof input.latitude==='number'&&typeof input.longitude==='number'&&(!input.preset||input.preset==='custom')){
      const matched=STUDIO_LOCATIONS.find(loc=>
        Math.abs(loc.latitude-input.latitude!)<1e-3&&Math.abs(loc.longitude-input.longitude!)<1e-3)
      if(matched)resolved=matched
    }
    this.suppressLocationEvent=true
    let loc:SimulatedLocation
    try{
      loc=this.services.setLocation(resolved,this.app?.id??'system')
    }finally{
      this.suppressLocationEvent=false
    }
    this.session?.event?.('location',JSON.stringify(loc))
    this.configure()
    this.handles.event('location',loc)
    this.handles.changed()
    return loc
  }
  setRoute(routeId:LocationRouteId):LocationRouteId {
    const next=this.services.setRoute(routeId,{app:this.app?.id??'system'})
    this.handles.changed()
    return next
  }
  biometricKind():BiometricKind {
    return core.biometric_face_id(this.device.os==='ios',!!this.device.pad,this.display.top)?'faceId':'touchId'
  }
  biometrics(matched:boolean,kind?:BiometricKind):BiometricOutcome {
    const resolved=kind??this.biometricKind()
    const outcome=this.services.authenticateBiometrics(!!matched,this.app?.id??'system',resolved)
    this.session?.event?.('biometrics',JSON.stringify({...outcome,matched:outcome.ok}))
    this.handles.event('biometrics',outcome)
    this.handles.changed()
    return outcome
  }
  shake(source:ShakeEvent['source']='ui'):ShakeEvent {
    const event=this.services.shake(this.app?.id??'system',source)
    if(!this.reduceMotion&&this.shell.classList){
      this.shell.classList.remove('shaking')
      void this.shell.offsetWidth
      this.shell.classList.add('shaking')
      clearTimeout(this.shakeTimer)
      this.shakeTimer=setTimeout(()=>{this.shell.classList.remove('shaking');this.shakeTimer=0},480) as unknown as number
    }
    this.session?.shake?.()
    this.session?.event?.('device.shake',JSON.stringify(event))
    this.handles.event('device.shake',event)
    this.handles.changed()
    return event
  }
  async openURL(url:string):Promise<boolean> {
    const trimmed=String(url??'').trim()
    if(!trimmed||trimmed.length>4096)throw new Error('Enter a valid URL.')
    let parsed:URL
    try{parsed=new URL(trimmed)}catch{throw new Error('Enter a valid URL.')}
    if(/^(?:javascript|data|vbscript|file):$/i.test(parsed.protocol))throw new Error('Unsupported URL scheme.')
    const normalized=parsed.toString()
    this.services.log(this.app?.id??'system','openURL',{url:normalized})
    let handled=false
    if(this.session?.openURL){
      const result=await this.session.openURL(normalized)
      handled=result!==false
    }else if(this.session?.event){
      this.session.event('openURL',JSON.stringify({url:normalized}))
      handled=true
    }
    this.handles.event('openURL',{url:normalized,handled})
    this.handles.changed()
    return handled
  }
  setLayoutBounds(enabled:boolean) {
    this.layoutBounds=!!enabled
    this.renderLayoutBounds()
    this.handles.changed()
  }
  setSoftKeyboard(visible:boolean) {
    const next=!!visible
    if(this.keyboardOpen===next)return
    this.keyboardOpen=next
    if(this.keyboardEl){
      this.keyboardEl.hidden=!next
      this.keyboardEl.dataset.os=this.device.os
      this.keyboardEl.dataset.dark=String(this.dark)
      if(next)this.renderKeyboard()
    }
    this.handles.changed()
  }
  toggleSoftKeyboard() {
    this.setSoftKeyboard(!this.keyboardOpen)
    return this.keyboardOpen
  }
  private activeGuestInput():HTMLInputElement|HTMLTextAreaElement|undefined {
    const active=typeof document!=='undefined'?document.activeElement:null
    if((active instanceof HTMLInputElement||active instanceof HTMLTextAreaElement)&&active.classList.contains('guest-text-input')&&active.isConnected){
      this.lastGuestInput=active
      return active
    }
    if(this.lastGuestInput?.isConnected)return this.lastGuestInput
    const found=this.mount.querySelector?.<HTMLInputElement|HTMLTextAreaElement>('.guest-text-input')
    return found??undefined
  }
  private pressSoftKey(kind:'char'|'shift'|'backspace'|'mode'|'space'|'return'|'dismiss', value='') {
    if(kind==='dismiss'){this.setSoftKeyboard(false);return}
    if(kind==='shift'){this.keyboardShift=!this.keyboardShift;this.renderKeyboard();return}
    if(kind==='mode'){
      this.keyboardMode=this.keyboardMode==='letters'?'symbols':'letters'
      this.keyboardShift=false
      this.renderKeyboard()
      return
    }
    if(!this.session||this.paused)return
    const input=this.activeGuestInput()
    const fireInput=(el:HTMLInputElement|HTMLTextAreaElement,data:string|null,inputType:string)=>{
      const evt=typeof InputEvent==='function'
        ? new InputEvent('input',{bubbles:true,cancelable:false,data,inputType})
        : new Event('input',{bubbles:true})
      el.dispatchEvent(evt)
    }
    if(kind==='char'||kind==='space'){
      const ch=kind==='space'?' ':(this.keyboardMode==='letters'&&this.keyboardShift?value.toUpperCase():value)
      if(input){
        const start=input.selectionStart??input.value.length
        const end=input.selectionEnd??input.value.length
        input.value=input.value.slice(0,start)+ch+input.value.slice(end)
        const caret=start+ch.length
        try{input.setSelectionRange(caret,caret)}catch{}
        fireInput(input,ch,'insertText')
      } else {
        try{this.session.text?.(ch)}catch{this.session.key(ch,false);this.session.key(ch,true)}
      }
      if(this.keyboardShift&&this.keyboardMode==='letters'){
        this.keyboardShift=false
        this.renderKeyboard()
      }
    } else if(kind==='backspace'){
      if(input){
        const start=input.selectionStart??input.value.length
        const end=input.selectionEnd??input.value.length
        if(end>start){
          input.value=input.value.slice(0,start)+input.value.slice(end)
          try{input.setSelectionRange(start,start)}catch{}
          fireInput(input,null,'deleteContentBackward')
        } else if(start>0){
          input.value=input.value.slice(0,start-1)+input.value.slice(end)
          try{input.setSelectionRange(start-1,start-1)}catch{}
          fireInput(input,null,'deleteContentBackward')
        } else {
          this.session.key('Backspace',false);this.session.key('Backspace',true)
        }
      } else {
        this.session.key('Backspace',false);this.session.key('Backspace',true)
      }
    } else if(kind==='return'){
      if(input&&typeof KeyboardEvent==='function'){
        const down=new KeyboardEvent('keydown',{key:'Enter',code:'Enter',bubbles:true,cancelable:true})
        input.dispatchEvent(down)
        input.dispatchEvent(new KeyboardEvent('keyup',{key:'Enter',code:'Enter',bubbles:true}))
        if(!down.defaultPrevented){this.session.key('Enter',false);this.session.key('Enter',true)}
      } else {
        this.session.key('Enter',false);this.session.key('Enter',true)
      }
    }
    if(this.layoutBounds)this.renderLayoutBounds()
  }
  private renderKeyboard() {
    const root=this.keyboardEl
    if(!root||typeof document==='undefined')return
    const rows=this.keyboardMode==='letters'
      ? [
          ['q','w','e','r','t','y','u','i','o','p'],
          ['a','s','d','f','g','h','j','k','l'],
          ['shift','z','x','c','v','b','n','m','backspace'],
          ['mode','space','return','dismiss'],
        ]
      : [
          ['1','2','3','4','5','6','7','8','9','0'],
          ['-','/',':',';','(',')','$','&','@','"'],
          ['.',',','?','!',"'",'_','#','+','=','backspace'],
          ['mode','space','return','dismiss'],
        ]
    const frag=document.createDocumentFragment()
    for(let r=0;r<rows.length;r++){
      const rowEl=document.createElement('div')
      rowEl.className=r===1&&this.keyboardMode==='letters'?'studio-kbd-row studio-kbd-inset':'studio-kbd-row'
      for(const token of rows[r]){
        const btn=document.createElement('button')
        btn.type='button'
        btn.tabIndex=-1
        let kind:'char'|'shift'|'backspace'|'mode'|'space'|'return'|'dismiss'='char'
        let label=token
        if(token==='shift'){
          kind='shift'; label='⇧'; btn.className='studio-kbd-key studio-kbd-fn'
          btn.setAttribute('aria-pressed',String(this.keyboardShift))
          btn.setAttribute('aria-label','Shift')
        } else if(token==='backspace'){
          kind='backspace'; label='⌫'; btn.className='studio-kbd-key studio-kbd-fn'
          btn.setAttribute('aria-label','Backspace')
        } else if(token==='mode'){
          kind='mode'; label=this.keyboardMode==='letters'?'123':'ABC'
          btn.className='studio-kbd-key studio-kbd-fn'
          btn.setAttribute('aria-label',this.keyboardMode==='letters'?'Numbers and symbols':'Letters')
        } else if(token==='space'){
          kind='space'; label='space'; btn.className='studio-kbd-key studio-kbd-space'
          btn.setAttribute('aria-label','Space')
        } else if(token==='return'){
          kind='return'; label='return'; btn.className='studio-kbd-key studio-kbd-return'
          btn.setAttribute('aria-label','Return')
        } else if(token==='dismiss'){
          kind='dismiss'; label='⌄'; btn.className='studio-kbd-key studio-kbd-fn studio-kbd-dismiss'
          btn.setAttribute('aria-label','Hide keyboard')
        } else {
          label=this.keyboardMode==='letters'&&this.keyboardShift?token.toUpperCase():token
          btn.className='studio-kbd-key'
          btn.setAttribute('aria-label',label)
        }
        btn.dataset.key=token
        btn.textContent=label
        const keyKind=kind, keyValue=token
        btn.addEventListener?.('pointerdown',e=>{e.preventDefault();e.stopPropagation();this.pressSoftKey(keyKind,keyValue)})
        btn.addEventListener?.('mousedown',e=>{e.preventDefault();e.stopPropagation()})
        rowEl.appendChild(btn)
      }
      frag.appendChild(rowEl)
    }
    root.replaceChildren(frag)
  }
  renderLayoutBounds(controls?:Control[]) {
    const layer=this.boundsLayer
    if(!layer)return
    if(!this.layoutBounds||!this.running||!this.session){
      layer.hidden=true
      layer.replaceChildren()
      return
    }
    let list:Control[]
    try{list=controls??this.inspect().controls}catch{layer.hidden=true;layer.replaceChildren();return}
    const {px,py}=this.display
    if(!px||!py){layer.hidden=true;layer.replaceChildren();return}
    const visible=list.filter(c=>core.control_visible(c.x,c.y,c.width,c.height,px,py)).slice(0,120)
    const frag=document.createDocumentFragment()
    const sel=this.selected
    for(const c of visible){
      const box=document.createElement('div')
      box.className='layout-bound'
      const active=!!sel&&sel.label===c.label&&sel.x===c.x&&sel.y===c.y&&sel.width===c.width&&sel.height===c.height
      if(active)box.dataset.active='true'
      Object.assign(box.style,{
        position:'absolute',
        left:core.bounds_percent(c.x,px)+'%',
        top:core.bounds_percent(c.y,py)+'%',
        width:core.bounds_percent(c.width,px)+'%',
        height:core.bounds_percent(c.height,py)+'%',
      })
      const text=(c.label||c.role?.split('.').at(-1)||'').trim()
      if(text){
        const tag=document.createElement('span')
        tag.className='layout-bound-label'
        tag.textContent=text.length>22?text.slice(0,21)+'…':text
        box.appendChild(tag)
      }
      frag.appendChild(box)
    }
    layer.replaceChildren(frag)
    layer.hidden=false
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
    clearTimeout(this.wheelTimer);this.wheelTimer=0
    clearTimeout(this.shakeTimer);this.shakeTimer=0
    this.shell.classList?.remove('shaking')
    this.keyboardOpen=false
    if(this.keyboardEl)this.keyboardEl.hidden=true
    this.lastGuestInput=undefined
    this.highlight()
    this.renderLayoutBounds()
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

  async exportStorageSnapshot() {
    if(!this.app)throw new Error('Open a build first.')
    const app=this.app
    await this.preferences?.flush()
    return exportStateSnapshot(profileId(),app)
  }

  async importStorageSnapshot(raw:string) {
    if(!this.app)throw new Error('Open a build first.')
    const app=this.app
    await validateStateSnapshot(raw,{expectedBundle:app.bundle})
    await this.stop()
    return importStateSnapshot(profileId(),app,raw)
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
      if(this.layoutBounds)this.renderLayoutBounds()
      this.handles.changed()
    }catch(e){
      if(active())await this.stop()
      throw e
    }finally{clearTimeout(timeout);signal.onabort=null}
  }

  inspect() { return this.session?.inspect?.()??empty() }
  highlight(control?:Control) {
    this.selected=control
    const mark=this.plane.firstElementChild as HTMLElement|null
    if(mark){
      mark.hidden=!control
      if(control){
        const {px,py}=this.display
        Object.assign(mark.style,{left:control.x/px*100+'%',top:control.y/py*100+'%',
          width:control.width/px*100+'%',height:control.height/py*100+'%'})
      }
    }
    if(this.layoutBounds)this.renderLayoutBounds()
  }
  private resolvePoint(value:string|Point|Control):Point {
    const {px,py,width,height}=this.display
    let target=value
    if(typeof target==='string') {
      const controls=this.inspect().controls.filter(c=>!c.disabled)
      const query=target.toLowerCase()
      const exact=controls.filter(c=>c.label===target)
      const found=exact.length?exact:controls.filter(c=>c.label.toLowerCase().includes(query))
      if(found.length!==1)throw new Error(found.length?'Several controls match. Use a full label.':'No matching control.')
      target=found[0]
    }
    const point='width'in target
      ? {x:core.center_point(target.x,target.width),y:core.center_point(target.y,target.height)}
      : {x:core.scale_point(target.x,width,px),y:core.scale_point(target.y,height,py)}
    if(!core.point_valid(point.x,point.y,px,py))throw new Error('Outside the display.')
    return point
  }
  async tap(value:string|Point|Control) {
    const s=this.session
    if(!s||this.paused)throw new Error('Run or resume the app first.')
    const point=this.resolvePoint(value)
    s.touch('down',point)
    await tick()
    if(this.session!==s)return
    s.touch('up',point)
    await tick()
    if(this.layoutBounds)this.renderLayoutBounds()
    this.handles.changed()
  }
  async longPress(value:string|Point|Control,durationMs=600,signal?:AbortSignal) {
    const s=this.session
    if(!s||this.paused)throw new Error('Run or resume the app first.')
    const point=this.resolvePoint(value)
    s.touch('down',point)
    try{
      const end=performance.now()+Math.max(100,durationMs)
      while(performance.now()<end){
        signal?.throwIfAborted()
        if(this.session!==s||this.paused)throw new Error('The app stopped or paused.')
        await new Promise<void>(resolve=>setTimeout(resolve,Math.min(50,Math.max(1,end-performance.now()))))
      }
      signal?.throwIfAborted()
      if(this.session!==s)return
      s.touch('up',point)
      await tick()
      if(this.layoutBounds)this.renderLayoutBounds()
      this.handles.changed()
    }catch(e){
      if(this.session===s)s.cancel?.()
      throw e
    }
  }
  async snapshot() {
    const s=this.session
    const canvas=await s?.snapshot?.(1920)??s?.capture()
    if(!canvas)throw new Error('Wait for the first rendered frame.')
    return canvas.toDataURL('image/png')
  }
  async snapshotBlob():Promise<Blob> {
    const s=this.session
    const canvas=await s?.snapshot?.(1920)??s?.capture()
    if(!canvas)throw new Error('Wait for the first rendered frame.')
    const blob=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,'image/png'))
    if(!blob)throw new Error('Could not encode screenshot PNG.')
    return blob
  }
  frameStats(){
    const now=performance.now()
    const fps=core.frame_fps(this.frames,now-this.captured)
    this.captured=now;this.frames=0
    return fps
  }
}
