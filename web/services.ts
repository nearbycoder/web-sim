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
function clampCoordinate(value:number, min:number, max:number):number {
  const clamped = Math.min(max, Math.max(min, value))
  return Math.round(clamped * 1e7) / 1e7
}
export function matchLocationPreset(latitude:number, longitude:number):Readonly<SimulatedLocation>|undefined {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return undefined
  for (const preset of Object.values(SIMULATOR_LOCATIONS)) {
    if (Math.abs(latitude - preset.latitude) < 5e-4 && Math.abs(longitude - preset.longitude) < 5e-4) {
      return preset
    }
  }
  return undefined
}
export const DYNAMIC_TYPE_PRESETS = [
  { id:'small', label:'Small', scale:0.85 },
  { id:'default', label:'Default', scale:1.0 },
  { id:'large', label:'Large', scale:1.2 },
  { id:'accessibility', label:'Accessibility', scale:1.5 },
] as const
export type DynamicTypePresetId = (typeof DYNAMIC_TYPE_PRESETS)[number]['id']
export function dynamicTypePresetForScale(scale:number):DynamicTypePresetId {
  let best: (typeof DYNAMIC_TYPE_PRESETS)[number] = DYNAMIC_TYPE_PRESETS[1]
  let bestDelta = Infinity
  for (const preset of DYNAMIC_TYPE_PRESETS) {
    const delta = Math.abs((Number.isFinite(scale) ? scale : 1) - preset.scale)
    if (delta < bestDelta) { bestDelta = delta; best = preset }
  }
  return best.id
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

// One stateful system kernel per device. Preparation only needs the
// scalar system rules. Handle maps and callbacks belong to the owning tab.
function session(oil:Kernel,host?:Services,save=()=>{}) {
  const fields=oil.hardware_names().split('|'), callbacks=new Map<number,Prompt>()
  let messages=new Map<number,Notification>()
  const rules=makeSession({
    ...oil,...access,...methods, now_ms:Date.now, save,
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
export function notification(app:App,raw:Payload,oil?:Kernel):Notification {
  return value((oil ? session(oil) : standalone??=session(makeSystem({}))).rules.normalize,app,raw)
}

// Oil owns hardware, grants, prompt ordering, badge counts and inbox state.
// JavaScript keeps opaque payloads and callbacks and serializes the snapshots.
export class Services {
  readonly oil=makeSystem({})
  readonly state:Saved={grants:{},hardware:{} as Hardware,notifications:[],badges:{}}
  readonly events:EventRecord[]=[]
  private ids=new Map<string,number>()
  private port=session(this.oil,this,()=>this.save())
  private lastBiometricTime=0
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
      call(this.port.rules.restore,{hardware:saved?.hardware},this.state.hardware)
    }
    this.restoreBiometrics(saved?.hardware)
    this.restoreLocation(saved?.location)
  }
  private restoreBiometrics(saved?:Partial<Hardware>) {
    this.state.hardware.biometricsEnrolled = typeof saved?.biometricsEnrolled === 'boolean' ? saved.biometricsEnrolled : true
    this.state.hardware.biometricsKind = saved?.biometricsKind === 'touchId' ? 'touchId' : 'faceId'
    this.state.hardware.biometricsResult = 'idle'
  }
  private restoreLocation(saved?:Partial<SimulatedLocation>) {
    if (saved && typeof saved === 'object' && Number.isFinite(saved.latitude) && Number.isFinite(saved.longitude)) {
      const latitude = clampCoordinate(saved.latitude!, -90, 90)
      const longitude = clampCoordinate(saved.longitude!, -180, 180)
      const presetKey = typeof saved.preset === 'string' && saved.preset.trim() ? saved.preset.trim() : undefined
      const known = presetKey && presetKey in SIMULATOR_LOCATIONS
        ? SIMULATOR_LOCATIONS[presetKey as SimulatorLocationPresetId]
        : undefined
      const matched = known ?? matchLocationPreset(latitude, longitude)
      const preset = presetKey ?? matched?.preset ?? 'custom'
      const name = typeof saved.name === 'string' && saved.name.trim()
        ? saved.name.trim()
        : (known?.name ?? (preset !== 'custom' && matched ? matched.name : 'Custom'))
      this.state.location = { preset, latitude, longitude, name }
      return
    }
    this.syncLocationFromHardware()
  }
  private syncLocationFromHardware(latOverride?:number, lonOverride?:number) {
    const latitude = Number.isFinite(latOverride)
      ? clampCoordinate(latOverride!, -90, 90)
      : Number.isFinite(this.state.hardware.latitude)
        ? this.state.hardware.latitude
        : SIMULATOR_LOCATIONS.cupertino.latitude
    const longitude = Number.isFinite(lonOverride)
      ? clampCoordinate(lonOverride!, -180, 180)
      : Number.isFinite(this.state.hardware.longitude)
        ? this.state.hardware.longitude
        : SIMULATOR_LOCATIONS.cupertino.longitude
    const matched = matchLocationPreset(latitude, longitude)
    this.state.location = matched
      ? { preset: matched.preset, name: matched.name, latitude, longitude }
      : { preset: 'custom', name: 'Custom', latitude, longitude }
  }
  get location():SimulatedLocation {
    if (!this.state.location) this.syncLocationFromHardware()
    return { ...this.state.location! }
  }
  setLocation(input:Partial<SimulatedLocation>|string, app='system'):SimulatedLocation {
    let resolved:SimulatedLocation
    if (typeof input === 'string') {
      const key = input.trim().toLowerCase() as SimulatorLocationPresetId
      const preset = SIMULATOR_LOCATIONS[key]
      if (!preset) {
        const current = this.location
        resolved = { ...current, preset: 'custom', name: input.trim() || 'Custom' }
      } else {
        resolved = { ...preset }
      }
    } else {
      const key = typeof input.preset === 'string' ? input.preset.trim() : ''
      const known = key && key in SIMULATOR_LOCATIONS
        ? SIMULATOR_LOCATIONS[key as SimulatorLocationPresetId]
        : undefined
      const hasCoords = Number.isFinite(input.latitude) || Number.isFinite(input.longitude)
      const rawLat = Number.isFinite(input.latitude)
        ? input.latitude!
        : (known && !hasCoords ? known.latitude : this.location.latitude)
      const rawLon = Number.isFinite(input.longitude)
        ? input.longitude!
        : (known && !hasCoords ? known.longitude : this.location.longitude)
      const latitude = clampCoordinate(rawLat, -90, 90)
      const longitude = clampCoordinate(rawLon, -180, 180)
      const matched = matchLocationPreset(latitude, longitude)
      const preset = key
        ? (known && hasCoords && (!matched || matched.preset !== known.preset) ? 'custom' : key)
        : (matched?.preset ?? 'custom')
      const name = typeof input.name === 'string' && input.name.trim()
        ? input.name.trim()
        : (preset !== 'custom' && preset in SIMULATOR_LOCATIONS
          ? SIMULATOR_LOCATIONS[preset as SimulatorLocationPresetId].name
          : 'Custom')
      resolved = { preset, latitude, longitude, name }
    }
    this.state.location = { ...resolved }
    call(this.port.rules.configure_device, this.state.hardware, {
      latitude: resolved.latitude,
      longitude: resolved.longitude,
    })
    this.state.location.latitude = this.state.hardware.latitude
    this.state.location.longitude = this.state.hardware.longitude
    const finalLoc:SimulatedLocation = { ...this.state.location }
    this.log(app, 'device.location', { ...finalLoc })
    this.onLocation?.({ ...finalLoc })
    return finalLoc
  }
  get biometrics():BiometricsState {
    return {
      enrolled: this.state.hardware.biometricsEnrolled !== false,
      kind: this.state.hardware.biometricsKind === 'touchId' ? 'touchId' : 'faceId',
      lastResult: this.state.hardware.biometricsResult ?? 'idle',
      lastEventTime: this.lastBiometricTime,
    }
  }
  setBiometricsEnrolled(enrolled:boolean, kind?:BiometricKind):BiometricsState {
    const patch:Partial<Hardware> = {
      biometricsEnrolled: !!enrolled,
      biometricsResult: 'idle',
      ...(kind ? { biometricsKind: kind } : {}),
    }
    this.configure(patch)
    this.log('system', 'biometrics.enrolled', { enrolled: !!enrolled, kind: this.biometrics.kind })
    return this.biometrics
  }
  authenticateBiometrics(matched:boolean, app='system', kind?:BiometricKind):BiometricOutcome {
    const enrolled = this.state.hardware.biometricsEnrolled !== false
    const activeKind:BiometricKind = kind ?? (this.state.hardware.biometricsKind === 'touchId' ? 'touchId' : 'faceId')
    const ok = enrolled && !!matched
    const result:BiometricResult = ok ? 'matched' : 'failed'
    const time = Date.now()
    this.lastBiometricTime = time
    this.state.hardware.biometricsKind = activeKind
    this.state.hardware.biometricsResult = result
    this.log(app, 'biometrics.attempt', {
      enrolled, matched: ok, kind: activeKind, result, ...(enrolled ? {} : { reason: 'not_enrolled' }),
    })
    this.save()
    const outcome:BiometricOutcome = { ok, enrolled, kind: activeKind, result, app, time }
    this.onBiometrics?.(outcome)
    return outcome
  }
  shake(app='system', source:ShakeEvent['source']='ui'):ShakeEvent {
    const event:ShakeEvent = { app, source, time: Date.now() }
    this.log(app, 'device.shake', { source, time: event.time })
    this.onShake?.(event)
    return event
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
    if (typeof patch.biometricsEnrolled === 'boolean') {
      this.state.hardware.biometricsEnrolled = patch.biometricsEnrolled
      if (!patch.biometricsEnrolled) this.state.hardware.biometricsResult = 'idle'
    }
    if (patch.biometricsKind === 'faceId' || patch.biometricsKind === 'touchId') {
      this.state.hardware.biometricsKind = patch.biometricsKind
    }
    if (patch.biometricsResult === 'idle' || patch.biometricsResult === 'matched' || patch.biometricsResult === 'failed') {
      this.state.hardware.biometricsResult = patch.biometricsResult
    }
    if (Number.isFinite(patch.latitude) || Number.isFinite(patch.longitude)) {
      this.syncLocationFromHardware(patch.latitude, patch.longitude)
    }
    call(this.port.rules.configure_device,this.state.hardware,patch)
    if (this.state.location && (Number.isFinite(patch.latitude) || Number.isFinite(patch.longitude))) {
      this.state.location.latitude = this.state.hardware.latitude
      this.state.location.longitude = this.state.hardware.longitude
    }
    return this.state.hardware
  }
  describe(app:string):Omit<Hardware,'latitude'|'longitude'> & {
    location:Pick<Hardware,'latitude'|'longitude'>|null,permissions:Record<Permission,Decision>
  } { return value(this.port.rules.describe_device,app,this.state.hardware) }
}
