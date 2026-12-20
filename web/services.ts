import makeSystem from '../runtime/wasm/system.mjs'
import makeSession from '../runtime/wasm/session.mjs'
import { oilRefs } from '../runtime/oil-refs.mjs'
import type { App } from './types'

export type Permission = 'notifications'|'location'|'camera'|'microphone'|'contacts'
export type Decision = 'granted'|'denied'|'ask'
export type Payload = Record<string,unknown>
export type BiometricKind = 'faceId'|'touchId'
export type BiometricResult = 'idle'|'matched'|'failed'
export type BiometricsState = {
  enrolled:boolean, kind:BiometricKind, lastResult:BiometricResult, lastEventTime:number
}
export type BiometricOutcome = {
  ok:boolean, enrolled:boolean, kind:BiometricKind, result:BiometricResult, app:string, time:number
}
export type ShakeEvent = { app:string, source:'ui'|'shortcut'|'agent', time:number }
export type SimulatedLocation = { preset:string, latitude:number, longitude:number, name:string }
export type SimulatorLocationPresetId = 'cupertino'|'san_francisco'|'new_york'|'london'|'tokyo'
export const SIMULATOR_LOCATIONS:Readonly<Record<SimulatorLocationPresetId, Readonly<SimulatedLocation>>> = Object.freeze({
  cupertino: Object.freeze({ preset:'cupertino', name:'Apple Park', latitude:37.3346, longitude:-122.0090 }),
  san_francisco: Object.freeze({ preset:'san_francisco', name:'San Francisco', latitude:37.7749, longitude:-122.4194 }),
  new_york: Object.freeze({ preset:'new_york', name:'New York', latitude:40.7128, longitude:-74.0060 }),
  london: Object.freeze({ preset:'london', name:'London', latitude:51.5074, longitude:-0.1278 }),
  tokyo: Object.freeze({ preset:'tokyo', name:'Tokyo', latitude:35.6762, longitude:139.6503 }),
})
const locations=Object.values(SIMULATOR_LOCATIONS)
export function matchLocationPreset(latitude:number,longitude:number):Readonly<SimulatedLocation>|undefined {
  return value(defaultRules().match_location,latitude,longitude)
}
export const DYNAMIC_TYPE_PRESETS = [
  { id:'small', label:'Small', scale:0.85 },
  { id:'default', label:'Default', scale:1.0 },
  { id:'large', label:'Large', scale:1.2 },
  { id:'accessibility', label:'Accessibility', scale:1.5 },
] as const
export type DynamicTypePresetId = (typeof DYNAMIC_TYPE_PRESETS)[number]['id']
export function dynamicTypePresetForScale(scale:number):DynamicTypePresetId {
  return value(defaultRules().dynamic_type,scale).id
}
export type Notification = {
  id:string, app:string, title:string, body:string, time:number, read:boolean,
  data:Payload, badge?:number, protocol:'apns'|'fcm'|'local'
  // Set only by a guest post. An injected payload cannot claim this identity.
  nativeKey?:string, flags?:number
}
type EventRecord = {sequence:number, time:number, app:string, type:string, detail:unknown}
export type Hardware = {
  battery:number, charging:boolean, online:boolean, dark:boolean, wifi:boolean, airplane:boolean,
  latitude:number, longitude:number, fontScale:number, reduceMotion:boolean, quiet:boolean,
  biometricsEnrolled?:boolean, biometricsKind?:BiometricKind, biometricsResult?:BiometricResult,
}
export type Prompt = {app:App, permission:Permission, reply:(granted:boolean)=>void}
type Saved = {
  grants:Record<string,Decision>,hardware:Hardware,notifications:Notification[],badges:Record<string,number>,
  location?:SimulatedLocation,
}
type Kernel=ReturnType<typeof makeSystem>
class AppTableFull extends Error {}

// Prevent finite JSON values wrapping around the signed Wasm argument before
// the kernel can clamp them to the simulated hardware or badge range.
const integer=(n:number)=>Math.min(Number.MAX_SAFE_INTEGER,Math.max(Number.MIN_SAFE_INTEGER,n))
const {refs,pin,call,value,access,methods}=oilRefs()
const floats=new Float64Array(1),words=new BigUint64Array(floats.buffer)

// One stateful system kernel per device. Preparation only needs the
// scalar system rules. Handle maps and callbacks belong to the owning tab.
function session(oil:Kernel,host?:Services,save=()=>{}) {
  const fields=oil.hardware_names().split('|'), callbacks=new Map<number,Prompt>()
  let messages=new Map<number,Notification>()
  const rules=makeSession({
    ...oil,...access,...methods, now_ms:()=>Date.now(), save,
    float_bits:(i:number)=>{floats[0]=refs[i];return words[0]},
    location_presets:()=>pin(locations),type_presets:()=>pin(DYNAMIC_TYPE_PRESETS),
    permission_kind:(i:number)=>typeof refs[i]==='string' && refs[i].length<128 ? oil.permission_id(refs[i]) : 0,
    permission_label:(id:number)=>pin(oil.permission_name(id)),
    decision_code:(i:number)=>typeof refs[i]==='string' && refs[i].length<16 ? oil.decision_value(refs[i]) : 0,
    decision_label:(id:number)=>pin(oil.decision_name(id)),
    is_active:(app:number)=>host!.active(refs[app]),
    callbacks_map:()=>pin(callbacks), host_state:()=>pin(host!.state), events_list:()=>pin(host!.events),
    schedule_reply:(i:number,granted:boolean)=>{ const reply=refs[i]; queueMicrotask(()=>reply(granted)) },
    changed:()=>host!.changed(), hardware_names:()=>pin(fields),
    scaled:(i:number,unit:number)=>integer(Math.round(refs[i]*unit)),
    reading:(n:number,unit:number)=>pin(unit?n/unit:!!n),
    set_key:(i:number,k:number,v:number)=>{refs[i][refs[k]]=refs[v]},
    fail:(i:number)=>{throw new Error(refs[i])},
    last_dot:(i:number)=>Math.max(0,refs[i].lastIndexOf('.')),
    unsigned_value:(i:number)=>refs[i],
    is_record:(i:number)=>!!refs[i] && typeof refs[i]==='object' && !Array.isArray(refs[i]),
    is_true:(i:number)=>refs[i]===true, finite:(i:number)=>Number.isFinite(refs[i]),
    signed_value:(i:number)=>integer(Math.trunc(refs[i])),
    envelope:(app:number)=>pin({id:crypto.randomUUID(),app:refs[app].id,time:Date.now(),read:false,badge:undefined}),
    protocol_name:(apns:boolean,fcm:boolean)=>pin(oil.push_protocol(apns,fcm)),
    json_text:(i:number)=>pin(JSON.stringify(refs[i])),
    app_handle:(name:number)=>host!.handle(refs[name]),
    saved_notice:(token:number)=>pin(messages.get(token)),
    replace_notice:(token:number,i:number)=>messages.set(token,refs[i]),
    publish_inbox:(i:number)=>{ messages=refs[i]; host!.state.notifications=[...messages.values()] },
    receive:(i:number,token:number,alert:boolean)=>host!.receive(refs[i],alert,token),
  })
  return {rules,callbacks,banner:()=>messages.get(oil.banner_id())}
}
let standalone:ReturnType<typeof session> | undefined
function defaultRules() {return (standalone??=session(makeSystem())).rules}
export function notification(app:App,raw:Payload,oil?:Kernel):Notification {
  return value((oil ? session(oil).rules : defaultRules()).normalize,app,raw)
}

// Oil owns hardware, grants, prompt ordering, badge counts and inbox state.
// JavaScript keeps opaque payloads and callbacks and serializes the snapshots.
export class Services {
  readonly oil=makeSystem({})
  readonly state:Saved={grants:{},hardware:{} as Hardware,notifications:[],badges:{}}
  readonly events:EventRecord[]=[]
  private ids=new Map<string,number>()
  private port=session(this.oil,this,()=>this.save())
  active:(app:App)=>boolean=()=>true
  changed:()=>void=()=>{}
  receive:(item:Notification,alert:boolean,token:number)=>void=()=>{}
  onBiometrics?:(outcome:BiometricOutcome)=>void
  onShake?:(event:ShakeEvent)=>void
  onLocation?:(location:SimulatedLocation)=>void

  constructor(private readonly storage:Storage) {
    let saved:Saved|undefined
    try { saved=JSON.parse(storage.getItem('web-sim.device.v1')||'null') } catch {}
    try { call(this.port.rules.restore,saved,this.state.hardware) } catch (error) {
      if (!(error instanceof AppTableFull)) throw error
      // Partial app handles already occupy the kernel. Keep device settings
      // and start a fresh app table so the next launch can allocate a slot.
      this.oil=makeSystem({}); this.port=session(this.oil,this,()=>this.save())
      this.ids.clear(); this.state.grants={}; this.state.badges={}
      call(this.port.rules.restore,{hardware:saved?.hardware,location:saved?.location},this.state.hardware)
    }
  }
  get location():SimulatedLocation { return value(this.port.rules.current_location) }
  matchLocation(latitude:number,longitude:number):Readonly<SimulatedLocation>|undefined {
    return value(this.port.rules.match_location,latitude,longitude)
  }
  get dynamicType():(typeof DYNAMIC_TYPE_PRESETS)[number] {
    return value(this.port.rules.dynamic_type,this.state.hardware.fontScale)
  }
  setLocation(input:Partial<SimulatedLocation>|string,app='system'):SimulatedLocation {
    return value(this.port.rules.set_location,this,input,app)
  }
  get biometrics():BiometricsState {return value(this.port.rules.biometrics)}
  setBiometricsEnrolled(enrolled:boolean,kind?:BiometricKind):BiometricsState {
    return value(this.port.rules.set_enrollment,enrolled,kind)
  }
  authenticateBiometrics(matched:boolean,app='system',kind?:BiometricKind):BiometricOutcome {
    return value(this.port.rules.authenticate,this,matched,app,kind)
  }
  shake(app='system',source:ShakeEvent['source']='ui'):ShakeEvent {
    return value(this.port.rules.shake_device,this,app,source)
  }
  handle(id:string):number {
    let token=this.ids.get(id)
    if (!token) {
      token=this.oil.add_app()
      if (!token) throw new AppTableFull('Simulated application table is full.')
      this.ids.set(id,token)
    }
    return token
  }
  private save() {
    try { this.storage.setItem('web-sim.device.v1',JSON.stringify(this.state)) } catch {}
    this.changed()
  }
  log(app:string,type:string,detail:unknown=null) { call(this.port.rules.record_event,app,type,detail) }
  get prompt() { return this.port.callbacks.get(this.oil.prompt_id()) }
  get banner() { return this.port.banner() }
  updatePrompts() { call(this.port.rules.refresh_prompts,this.port.callbacks) }
  decision(id:string,kind:string):Decision { return value(this.port.rules.permission_status,id,kind) }
  request(app:App,kind:string,reply:(value:boolean)=>void) { call(this.port.rules.ask,app,kind,reply) }
  cancelPrompts(app:App) { call(this.port.rules.discard_prompts,app) }
  decide(app:App,kind:string,decision:Decision):{app:string,permission:Permission,decision:Decision} {
    return value(this.port.rules.answer,app,kind,decision)
  }
  cancel(app:App,id?:number|string,tag?:string) { call(this.port.rules.cancel_local,app,id,tag) }
  deliver(app:App,payload:Payload,nativeAndroid=false,identifier?:string):
      {delivered:true,id:string,protocol:Notification['protocol']}|{delivered:false,reason:Decision} {
    return value(this.port.rules.post,app,payload,nativeAndroid,identifier)
  }
  open(id:string):Notification { return value(this.port.rules.open_notice,id) }
  clear(visible?:Set<string>) { call(this.port.rules.clear_visible,visible && [...visible],this.state) }
  configure(patch:Partial<Hardware>) {
    call(this.port.rules.configure_device,this.state.hardware,patch)
    return this.state.hardware
  }
  describe(app:string):Omit<Hardware,'latitude'|'longitude'> & {
    location:Pick<Hardware,'latitude'|'longitude'>|null,permissions:Record<Permission,Decision>
  } { return value(this.port.rules.describe_device,app,this.state.hardware) }
}
