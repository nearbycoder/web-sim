import makeSystem from '../runtime/wasm/system.mjs'
import makeSession from '../runtime/wasm/session.mjs'
import { oilRefs } from '../runtime/oil-refs.mjs'
import type { App } from './types'

export type Permission = 'notifications'|'location'|'camera'|'microphone'|'contacts'
export type Decision = 'granted'|'denied'|'ask'
export type Payload = Record<string,unknown>
export type BiometricKind = 'faceId'|'touchId'
export type BiometricResult = 'idle'|'matched'|'failed'|'cancelled'
export type NetworkProfile = 'normal'|'lte'|'3g'|'edge'|'lossy'|'offline'
export type AppearanceMode = 'light'|'dark'|'system'
export type NetworkProfileSpec = {
  id:NetworkProfile, label:string, latencyMs:number, kbps:number, lossRate:number, offline:boolean
}
export const NETWORK_PROFILES:Readonly<Record<NetworkProfile, Readonly<NetworkProfileSpec>>> = Object.freeze({
  normal: Object.freeze({ id:'normal', label:'Normal', latencyMs:0, kbps:0, lossRate:0, offline:false }),
  lte: Object.freeze({ id:'lte', label:'LTE', latencyMs:50, kbps:12000, lossRate:0, offline:false }),
  '3g': Object.freeze({ id:'3g', label:'3G', latencyMs:150, kbps:780, lossRate:0, offline:false }),
  edge: Object.freeze({ id:'edge', label:'Edge', latencyMs:400, kbps:240, lossRate:0, offline:false }),
  lossy: Object.freeze({ id:'lossy', label:'Lossy', latencyMs:200, kbps:1500, lossRate:0.25, offline:false }),
  offline: Object.freeze({ id:'offline', label:'Offline', latencyMs:0, kbps:0, lossRate:1, offline:true }),
})
export type BiometricsState = {
  enrolled:boolean, kind:BiometricKind, lastResult:BiometricResult, lastEventTime:number
}
export type BiometricRequest = { title?:string, reason?:string, negative?:string }
export type BiometricOutcome = {
  ok:boolean, enrolled:boolean, kind:BiometricKind, result:BiometricResult, app:string, time:number, cancelled?:boolean
}
export type ShakeEvent = { app:string, source:'ui'|'shortcut'|'agent', time:number }
export type MotionPresetId = 'portrait'|'flat'|'landscape-left'|'landscape-right'|'face-down'|'custom'
export type NamedMotionPresetId = Exclude<MotionPresetId,'custom'>
export type MotionState = {
  ax:number, ay:number, az:number,
  gx:number, gy:number, gz:number,
  roll:number, pitch:number, yaw:number,
  preset:MotionPresetId,
}
export const MOTION_PRESETS:Readonly<Record<NamedMotionPresetId, Readonly<MotionState>>> = Object.freeze({
  portrait: Object.freeze({ ax:0, ay:-1, az:0, gx:0, gy:0, gz:0, roll:0, pitch:90, yaw:0, preset:'portrait' }),
  flat: Object.freeze({ ax:0, ay:0, az:-1, gx:0, gy:0, gz:0, roll:0, pitch:0, yaw:0, preset:'flat' }),
  'landscape-left': Object.freeze({ ax:-1, ay:0, az:0, gx:0, gy:0, gz:0, roll:-90, pitch:0, yaw:0, preset:'landscape-left' }),
  'landscape-right': Object.freeze({ ax:1, ay:0, az:0, gx:0, gy:0, gz:0, roll:90, pitch:0, yaw:0, preset:'landscape-right' }),
  'face-down': Object.freeze({ ax:0, ay:0, az:1, gx:0, gy:0, gz:0, roll:180, pitch:0, yaw:0, preset:'face-down' }),
})
export type NetworkLogEntry = {
  id:number, ts:number, method:string, origin:string, path:string,
  status:number|null, ok:boolean, ms:number, bytes:number, profile:string, error:number|null,
}
export const NETWORK_LOG_LIMIT = 200
export type LocationRouteId = 'off'|'walk-sf'|'bike-nyc'|'drive-tokyo'|'freeway'
export type NamedLocationRouteId = Exclude<LocationRouteId,'off'>
export type LocationRouteWaypoint = { latitude:number, longitude:number }
export type LocationRouteSpec = {
  id:NamedLocationRouteId
  label:string
  speedMps:number
  intervalMs:number
  waypoints:readonly Readonly<LocationRouteWaypoint>[]
}
export const LOCATION_ROUTES:Readonly<Record<NamedLocationRouteId, Readonly<LocationRouteSpec>>> = Object.freeze({
  'walk-sf': Object.freeze({
    id:'walk-sf',
    label:'Walk · San Francisco',
    speedMps:1.4,
    intervalMs:1000,
    waypoints:Object.freeze([
      Object.freeze({ latitude:37.7955, longitude:-122.3937 }), // Ferry Building
      Object.freeze({ latitude:37.8014, longitude:-122.4017 }), // Embarcadero
      Object.freeze({ latitude:37.8087, longitude:-122.4098 }), // Pier 39
      Object.freeze({ latitude:37.8005, longitude:-122.4091 }), // North Beach
      Object.freeze({ latitude:37.7952, longitude:-122.4028 }), // Transamerica
    ]),
  }),
  'bike-nyc': Object.freeze({
    id:'bike-nyc',
    label:'Bike · New York City',
    speedMps:5.5,
    intervalMs:1000,
    waypoints:Object.freeze([
      Object.freeze({ latitude:40.7681, longitude:-73.9819 }), // Columbus Circle
      Object.freeze({ latitude:40.7794, longitude:-73.9735 }), // West Drive
      Object.freeze({ latitude:40.7851, longitude:-73.9683 }), // Reservoir West
      Object.freeze({ latitude:40.7829, longitude:-73.9590 }), // East Drive
      Object.freeze({ latitude:40.7644, longitude:-73.9730 }), // Grand Army Plaza
    ]),
  }),
  'drive-tokyo': Object.freeze({
    id:'drive-tokyo',
    label:'Drive · Tokyo',
    speedMps:12.5,
    intervalMs:1000,
    waypoints:Object.freeze([
      Object.freeze({ latitude:35.6595, longitude:139.7004 }), // Shibuya Crossing
      Object.freeze({ latitude:35.6654, longitude:139.7123 }), // Omotesando
      Object.freeze({ latitude:35.6764, longitude:139.6993 }), // Meiji Shrine
      Object.freeze({ latitude:35.6895, longitude:139.7004 }), // Shinjuku
      Object.freeze({ latitude:35.6627, longitude:139.7314 }), // Roppongi
    ]),
  }),
  freeway: Object.freeze({
    id:'freeway',
    label:'Freeway · Silicon Valley',
    speedMps:29.0,
    intervalMs:1000,
    waypoints:Object.freeze([
      Object.freeze({ latitude:37.3346, longitude:-122.0090 }), // Apple Park / Cupertino
      Object.freeze({ latitude:37.3861, longitude:-122.0839 }), // Mountain View
      Object.freeze({ latitude:37.4419, longitude:-122.1430 }), // Palo Alto
      Object.freeze({ latitude:37.4020, longitude:-122.0320 }), // Sunnyvale North
      Object.freeze({ latitude:37.3688, longitude:-122.0363 }), // Sunnyvale
    ]),
  }),
})
export type ServicesEventMap = {
  motion: MotionState
  location: SimulatedLocation
  network: NetworkLogEntry | null
  event: EventRecord | null
}
export type SimulatedLocation = {
  preset:string, latitude:number, longitude:number, name:string,
  speed?:number, bearing?:number, route?:LocationRouteId,
}
export function haversineDistanceMeters(a:LocationRouteWaypoint, b:LocationRouteWaypoint):number {
  const R = 6371000
  const toRad = (deg:number) => deg * Math.PI / 180
  const dLat = toRad(b.latitude - a.latitude)
  const dLon = toRad(b.longitude - a.longitude)
  const lat1 = toRad(a.latitude)
  const lat2 = toRad(b.latitude)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)))
}
export function computeBearingDegrees(a:LocationRouteWaypoint, b:LocationRouteWaypoint):number {
  const toRad = (deg:number) => deg * Math.PI / 180
  const lat1 = toRad(a.latitude)
  const lat2 = toRad(b.latitude)
  const dLon = toRad(b.longitude - a.longitude)
  const y = Math.sin(dLon) * Math.cos(lat2)
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon)
  const brng = (Math.atan2(y, x) * 180 / Math.PI + 360) % 360
  return Math.round(brng * 100) / 100
}
export function interpolateRoutePosition(routeId:NamedLocationRouteId, elapsedMs:number):SimulatedLocation {
  const spec = LOCATION_ROUTES[routeId]
  if (!spec) throw new Error('Unknown location route: ' + routeId)
  const pts = spec.waypoints
  const segLengths:number[] = []
  let total = 0
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length]
    const len = Math.max(0.01, haversineDistanceMeters(a, b))
    segLengths.push(len)
    total += len
  }
  const safeElapsed = Number.isFinite(elapsedMs) && elapsedMs > 0 ? elapsedMs : 0
  let dist = (spec.speedMps * safeElapsed / 1000) % total
  let segIndex = 0
  while (segIndex < segLengths.length - 1 && dist >= segLengths[segIndex]) {
    dist -= segLengths[segIndex]
    segIndex++
  }
  const from = pts[segIndex]
  const to = pts[(segIndex + 1) % pts.length]
  const t = Math.min(1, Math.max(0, dist / segLengths[segIndex]))
  const latitude = Math.round((from.latitude + (to.latitude - from.latitude) * t) * 1e7) / 1e7
  const longitude = Math.round((from.longitude + (to.longitude - from.longitude) * t) * 1e7) / 1e7
  const bearing = computeBearingDegrees(from, to)
  return {
    preset: routeId,
    name: spec.label,
    latitude,
    longitude,
    speed: spec.speedMps,
    bearing,
    route: routeId,
  }
}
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
  lowPower?:boolean, networkProfile?:NetworkProfile, latencyMs?:number, kbps?:number,
  locale?:string, timeZone?:string, hour24?:boolean|null, clockMs?:number|null,
  appearance?:AppearanceMode,
  boldText?:boolean, increaseContrast?:boolean, reduceTransparency?:boolean,
  route?:LocationRouteId,
  biometricsEnrolled?:boolean, biometricsKind?:BiometricKind, biometricsResult?:BiometricResult,
}

function validLocale(value:unknown):string|undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (trimmed.length < 2 || trimmed.length > 35) return undefined
  try {
    return Intl.DateTimeFormat.supportedLocalesOf([trimmed])[0] || trimmed
  } catch { return undefined }
}

function validTimeZone(value:unknown):string|undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 64) return undefined
  if (trimmed.toLowerCase() === 'system') return 'system'
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed })
    return trimmed
  } catch { return undefined }
}

function validNetworkProfile(value:unknown):NetworkProfile|undefined {
  return typeof value === 'string' && Object.hasOwn(NETWORK_PROFILES, value) ? (value as NetworkProfile) : undefined
}

function validAppearance(value:unknown):AppearanceMode|undefined {
  return value === 'light' || value === 'dark' || value === 'system' ? value : undefined
}
function validLocationRoute(value:unknown):LocationRouteId|undefined {
  if (value === 'off') return 'off'
  return typeof value === 'string' && Object.hasOwn(LOCATION_ROUTES, value) ? (value as LocationRouteId) : undefined
}
const clampNum = (value:number, low:number, high:number) => Math.min(high, Math.max(low, value))
const roundSensor = (value:number) => Math.round(value * 1000) / 1000
function matchMotionPreset(m:Omit<MotionState,'preset'>):MotionPresetId {
  for (const [id, spec] of Object.entries(MOTION_PRESETS) as [NamedMotionPresetId, Readonly<MotionState>][]) {
    if (
      Math.abs(m.ax - spec.ax) < 1e-4 && Math.abs(m.ay - spec.ay) < 1e-4 && Math.abs(m.az - spec.az) < 1e-4 &&
      Math.abs(m.gx - spec.gx) < 1e-4 && Math.abs(m.gy - spec.gy) < 1e-4 && Math.abs(m.gz - spec.gz) < 1e-4 &&
      Math.abs(m.roll - spec.roll) < 1e-2 && Math.abs(m.pitch - spec.pitch) < 1e-2 && Math.abs(m.yaw - spec.yaw) < 1e-2
    ) return id
  }
  return 'custom'
}
function normalizeMotion(input:Partial<MotionState>|string|undefined, fallback:MotionState):MotionState {
  if (typeof input === 'string') {
    if (Object.hasOwn(MOTION_PRESETS, input)) return { ...MOTION_PRESETS[input as NamedMotionPresetId] }
    return { ...fallback }
  }
  if (!input || typeof input !== 'object') return { ...fallback }
  const hasNamedPreset = typeof input.preset === 'string' && Object.hasOwn(MOTION_PRESETS, input.preset)
  const base = hasNamedPreset ? MOTION_PRESETS[input.preset as NamedMotionPresetId] : fallback
  const pick = (key:keyof Omit<MotionState,'preset'>, low:number, high:number) => {
    const v = input[key]
    return typeof v === 'number' && Number.isFinite(v) ? roundSensor(clampNum(v, low, high)) : base[key]
  }
  const values:Omit<MotionState,'preset'> = {
    ax: pick('ax', -20, 20), ay: pick('ay', -20, 20), az: pick('az', -20, 20),
    gx: pick('gx', -50, 50), gy: pick('gy', -50, 50), gz: pick('gz', -50, 50),
    roll: pick('roll', -360, 360), pitch: pick('pitch', -360, 360), yaw: pick('yaw', -360, 360),
  }
  return { ...values, preset: matchMotionPreset(values) }
}
export type Prompt = {app:App, permission:Permission, reply:(granted:boolean)=>void}
type Saved = {
  grants:Record<string,Decision>,hardware:Hardware,notifications:Notification[],badges:Record<string,number>,
  location?:SimulatedLocation, motion?:MotionState,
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
  readonly networkLogs:NetworkLogEntry[]=[]
  private ids=new Map<string,number>()
  private port=session(this.oil,this,()=>this.save())
  private _clipboard=''
  private _motion:MotionState={...MOTION_PRESETS.portrait}
  private _route:LocationRouteId='off'
  private _routeTimer?:ReturnType<typeof setInterval>
  private _routeStartMs=0
  private _nextNetId=1
  private listeners=new Map<keyof ServicesEventMap,Set<(detail:unknown)=>void>>()
  active:(app:App)=>boolean=()=>true
  changed:()=>void=()=>{}
  receive:(item:Notification,alert:boolean,token:number)=>void=()=>{}
  onBiometrics?:(outcome:BiometricOutcome)=>void
  /** A guest opened its authentication prompt, or withdrew it (undefined). */
  onBiometricRequest?:(app:string,request?:BiometricRequest)=>void
  onShake?:(event:ShakeEvent)=>void
  onLocation?:(location:SimulatedLocation)=>void
  onMotion?:(motion:MotionState)=>void
  onNetwork?:(entry:NetworkLogEntry|null)=>void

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
    this.syncExtendedHardware(saved?.hardware)
    this._motion=normalizeMotion(saved?.motion,MOTION_PRESETS.portrait)
    this.state.motion={...this._motion}
    this.oil.set_motion_preset(this.oil.motion_preset_id(this._motion.preset))
  }
  on<K extends keyof ServicesEventMap>(type:K, listener:(detail:ServicesEventMap[K])=>void):()=>void {
    let set=this.listeners.get(type)
    if (!set) { set=new Set(); this.listeners.set(type,set) }
    const wrapped=listener as (detail:unknown)=>void
    set.add(wrapped)
    return () => { set?.delete(wrapped) }
  }
  off<K extends keyof ServicesEventMap>(type:K, listener:(detail:ServicesEventMap[K])=>void) {
    this.listeners.get(type)?.delete(listener as (detail:unknown)=>void)
  }
  private emit<K extends keyof ServicesEventMap>(type:K, detail:ServicesEventMap[K]) {
    const set=this.listeners.get(type)
    if (!set) return
    for (const fn of set) {
      try { fn(detail) } catch {}
    }
  }
  private syncExtendedHardware(input?:Partial<Hardware>) {
    const hw=this.state.hardware
    const profile=validNetworkProfile(input?.networkProfile) ?? validNetworkProfile(hw.networkProfile) ?? 'normal'
    hw.networkProfile=profile
    this.oil.set_network_profile(this.oil.network_profile_id(profile))
    hw.locale=validLocale(input?.locale) ?? validLocale(hw.locale) ?? 'en-US'
    hw.timeZone=validTimeZone(input?.timeZone) ?? validTimeZone(hw.timeZone) ?? 'system'
    if (input && Object.hasOwn(input,'hour24')) {
      hw.hour24=typeof input.hour24==='boolean' ? input.hour24 : null
    } else if (typeof hw.hour24!=='boolean') {
      hw.hour24=null
    }
    this.oil.set_hour24_mode(hw.hour24===true ? 2 : hw.hour24===false ? 1 : 0)
    if (input && Object.hasOwn(input,'clockMs')) {
      hw.clockMs=typeof input.clockMs==='number' && Number.isFinite(input.clockMs) && input.clockMs>=0
        ? Math.trunc(input.clockMs) : null
    } else if (!(typeof hw.clockMs==='number' && Number.isFinite(hw.clockMs))) {
      hw.clockMs=null
    }
    this.oil.set_clock_override(hw.clockMs ?? 0)
    const explicitMode=validAppearance(input?.appearance)
    if (explicitMode) {
      hw.appearance=explicitMode
      this.oil.set_appearance_mode(explicitMode)
    } else if (input && typeof input.dark==='boolean') {
      hw.appearance=input.dark ? 'dark' : 'light'
      this.oil.set_appearance_mode(hw.appearance)
    } else {
      const current=validAppearance(hw.appearance) ?? (hw.dark ? 'dark' : 'light')
      hw.appearance=current
      this.oil.set_appearance_mode(current)
    }
    const route = validLocationRoute(input?.route) ?? validLocationRoute(hw.route) ?? this._route
    hw.route = route
    this.oil.set_location_route(this.oil.location_route_id(route))
  }
  get appearanceMode():AppearanceMode { return this.state.hardware.appearance ?? (this.state.hardware.dark ? 'dark' : 'light') }
  setAppearanceMode(mode:AppearanceMode,systemDark?:boolean) {
    const patch:Partial<Hardware>={appearance:mode}
    if (mode==='dark') patch.dark=true
    else if (mode==='light') patch.dark=false
    else if (typeof systemDark==='boolean') patch.dark=systemDark
    return this.configure(patch)
  }
  applySystemDark(dark:boolean) {
    if (this.appearanceMode!=='system') return this.state.hardware
    return this.configure({appearance:'system',dark})
  }
  get clipboardText():string { return this._clipboard }
  setClipboard(text:string,logEvent=true):string {
    this._clipboard=String(text ?? '')
    if (logEvent) this.log('system','clipboard.set',{length:this._clipboard.length})
    return this._clipboard
  }
  get location():SimulatedLocation { return value(this.port.rules.current_location) }
  matchLocation(latitude:number,longitude:number):Readonly<SimulatedLocation>|undefined {
    return value(this.port.rules.match_location,latitude,longitude)
  }
  get motion():MotionState { return { ...this._motion } }
  setMotion(input:Partial<MotionState>|NamedMotionPresetId|string,app='system'):MotionState {
    const next=normalizeMotion(input,this._motion)
    this._motion=next
    this.state.motion={...next}
    this.oil.set_motion_preset(this.oil.motion_preset_id(next.preset))
    this.log(app,'motion',next)
    this.save()
    this.onMotion?.({...next})
    this.emit('motion',{...next})
    return { ...next }
  }
  recordNetwork(raw:Partial<NetworkLogEntry>):NetworkLogEntry {
    const status=typeof raw.status==='number' && Number.isInteger(raw.status) && raw.status>=100 && raw.status<=599 ? raw.status : null
    const error=typeof raw.error==='number' && Number.isFinite(raw.error) ? Math.trunc(raw.error) : null
    const entry:NetworkLogEntry={
      id: this._nextNetId++,
      ts: typeof raw.ts==='number' && Number.isFinite(raw.ts) ? Math.trunc(raw.ts) : Date.now(),
      method: typeof raw.method==='string' && raw.method ? raw.method.toUpperCase().slice(0,16) : 'GET',
      origin: typeof raw.origin==='string' ? raw.origin.replace(/\/\/[^/@]+@/,'//').split('?')[0].split('#')[0] : '',
      path: typeof raw.path==='string' ? raw.path.split('?')[0].split('#')[0] : '',
      status,
      ok: error===null && status!==null && status>=200 && status<400,
      ms: typeof raw.ms==='number' && Number.isFinite(raw.ms) ? Math.max(0,Math.round(raw.ms)) : 0,
      bytes: typeof raw.bytes==='number' && Number.isFinite(raw.bytes) ? Math.max(0,Math.round(raw.bytes)) : 0,
      profile: typeof raw.profile==='string' && Object.hasOwn(NETWORK_PROFILES,raw.profile) ? raw.profile : 'normal',
      error,
    }
    this.networkLogs.push(entry)
    if (this.networkLogs.length > NETWORK_LOG_LIMIT) {
      this.networkLogs.splice(0, this.networkLogs.length - NETWORK_LOG_LIMIT)
    }
    this.onNetwork?.(entry)
    this.emit('network',entry)
    return entry
  }
  clearNetworkLogs() {
    this.networkLogs.length=0
    this.onNetwork?.(null)
    this.emit('network',null)
  }
  clearEvents() {
    this.events.length=0
    this.emit('event',null)
  }
  getLogs(kind:'all'|'events'|'network'='all', limit=50, after=0) {
    const cap=Math.max(1,Math.min(200,Math.trunc(Number(limit) || 50)))
    const cursor=Math.max(0,Math.trunc(Number(after) || 0))
    const events=kind==='network'
      ? undefined
      : this.events.filter(e=>e.sequence>cursor).slice(-cap)
    const network=kind==='events'
      ? undefined
      : this.networkLogs.filter(e=>e.id>cursor).slice(-cap)
    return {
      kind,
      ...(events ? { events } : {}),
      ...(network ? { network } : {}),
    }
  }
  get dynamicType():(typeof DYNAMIC_TYPE_PRESETS)[number] {
    return value(this.port.rules.dynamic_type,this.state.hardware.fontScale)
  }
  get route():LocationRouteId { return this._route }
  private stopRouteTimer() {
    if (this._routeTimer !== undefined) {
      clearInterval(this._routeTimer)
      this._routeTimer = undefined
    }
  }
  private emitRouteLocation(sample:SimulatedLocation, app='system'):SimulatedLocation {
    const latScaled = integer(Math.round(sample.latitude * 10000000))
    const lonScaled = integer(Math.round(sample.longitude * 10000000))
    this.oil.configure(8, latScaled)
    this.oil.configure(9, lonScaled)
    this.state.hardware.latitude = this.oil.hardware(8) / 10000000
    this.state.hardware.longitude = this.oil.hardware(9) / 10000000
    const next:SimulatedLocation = {
      ...sample,
      latitude: this.state.hardware.latitude,
      longitude: this.state.hardware.longitude,
    }
    this.state.location = { ...next }
    this.log(app, 'device.location', { ...next })
    this.save()
    this.onLocation?.({ ...next })
    this.emit('location', { ...next })
    return next
  }
  stepRoute(elapsedMs?:number, app='system'):SimulatedLocation|null {
    if (this._route === 'off') return null
    const elapsed = typeof elapsedMs === 'number' && Number.isFinite(elapsedMs)
      ? Math.max(0, elapsedMs)
      : Math.max(0, Date.now() - this._routeStartMs)
    const sample = interpolateRoutePosition(this._route, elapsed)
    return this.emitRouteLocation(sample, app)
  }
  setRoute(routeId:LocationRouteId, options:{ intervalMs?:number, tickImmediately?:boolean, app?:string }={}):LocationRouteId {
    const next = validLocationRoute(routeId)
    if (!next) throw new Error('Unknown location route: ' + String(routeId))
    this.stopRouteTimer()
    this._route = next
    this.state.hardware.route = next
    this.oil.set_location_route(this.oil.location_route_id(next))
    this.log(options.app || 'system', 'device.route', { route: next })
    if (next === 'off') {
      this.save()
      return 'off'
    }
    const spec = LOCATION_ROUTES[next]
    const interval = typeof options.intervalMs === 'number' && Number.isFinite(options.intervalMs) && options.intervalMs >= 16
      ? Math.round(options.intervalMs)
      : spec.intervalMs
    this._routeStartMs = Date.now()
    if (options.tickImmediately !== false) {
      this.stepRoute(0, options.app || 'system')
    } else {
      this.save()
    }
    const timer = setInterval(() => {
      if (this._route === 'off') { this.stopRouteTimer(); return }
      this.stepRoute(Date.now() - this._routeStartMs, options.app || 'system')
    }, interval)
    const maybeUnref = (timer as unknown as { unref?: () => void })?.unref
    if (typeof maybeUnref === 'function') maybeUnref.call(timer)
    this._routeTimer = timer
    return next
  }
  dispose() {
    this.stopRouteTimer()
    this._route = 'off'
    this.state.hardware.route = 'off'
    this.oil.set_location_route(0)
  }
  setLocation(input:Partial<SimulatedLocation>|string,app='system'):SimulatedLocation {
    if (this._route !== 'off') {
      this.stopRouteTimer()
      this._route = 'off'
      this.state.hardware.route = 'off'
      this.oil.set_location_route(0)
    }
    const applied:SimulatedLocation = value(this.port.rules.set_location,this,input,app)
    this.emit('location',{...applied})
    return applied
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
  log(app:string,type:string,detail:unknown=null) {
    call(this.port.rules.record_event,app,type,detail)
    const latest=this.events.at(-1)
    if (latest) this.emit('event',latest)
  }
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
    const normalized:Partial<Hardware>={...patch}
    const requestedRoute = normalized.route !== undefined ? validLocationRoute(normalized.route) : undefined
    const mode=validAppearance(normalized.appearance)
    if (mode==='dark') normalized.dark=true
    else if (mode==='light') normalized.dark=false
    this.syncExtendedHardware(normalized)
    call(this.port.rules.configure_device,this.state.hardware,normalized)
    // Re-sync appearance mode into Oil in case configure_device updated dark cell.
    const finalMode=this.state.hardware.appearance ?? (this.state.hardware.dark ? 'dark' : 'light')
    this.oil.set_appearance_mode(finalMode)
    if (requestedRoute !== undefined) {
      this.setRoute(requestedRoute)
    }
    return this.state.hardware
  }
  describe(app:string):Omit<Hardware,'latitude'|'longitude'> & {
    location:Pick<Hardware,'latitude'|'longitude'>|null,permissions:Record<Permission,Decision>
  } { return value(this.port.rules.describe_device,app,this.state.hardware) }
}
