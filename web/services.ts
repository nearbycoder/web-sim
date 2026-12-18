import type { App } from './types'

export type Permission = 'notifications'|'location'|'camera'|'microphone'|'contacts'
export type Decision = 'granted'|'denied'|'ask'
export type Payload = Record<string,unknown>
export type Notification = {
  id:string, app:string, title:string, body:string, time:number, read:boolean,
  data:Payload, badge?:number, protocol:'apns'|'fcm'|'local'
}
export type EventRecord = {sequence:number, time:number, app:string, type:string, detail:unknown}
export type Hardware = {
  battery:number, charging:boolean, online:boolean, dark:boolean, wifi:boolean, airplane:boolean,
  latitude:number, longitude:number, fontScale:number, reduceMotion:boolean, quiet:boolean,
}
const defaults:Hardware = {battery:87,charging:false,online:true,dark:false,wifi:true,airplane:false,
  latitude:37.3349,longitude:-122.009,fontScale:1,reduceMotion:false,quiet:false}

function object(value:unknown):Payload {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Payload : {}
}
function string(value:unknown, fallback:string) { return typeof value === 'string' ? value.slice(0,2000) : fallback }
function permission(value:string):Permission {
  if (value === 'android.permission.POST_NOTIFICATIONS') return 'notifications'
  if (['notifications','location','camera','microphone','contacts'].includes(value)) return value as Permission
  throw new Error('Unsupported simulated permission: '+value)
}

export function notification(app:App, raw:Payload): Notification {
  const aps = object(raw.aps)
  const message = object(raw.message)
  const alert = object(aps.alert ?? message.notification ?? raw.notification)
  const protocol = raw.aps ? 'apns' : raw.notification || raw.message ? 'fcm' : 'local'
  const {aps:_aps,...custom} = raw
  const data = protocol === 'apns' ? custom : object(message.data ?? raw.data)
  const title = string(alert.title ?? raw.title,app.title)
  const body = string(typeof aps.alert === 'string' ? aps.alert : alert.body ?? raw.body,'')
  const badge = aps.badge ?? raw.badge
  return {
    id:crypto.randomUUID(),app:app.id,title,body,data,protocol,time:Date.now(),read:false,
    badge:typeof badge === 'number' ? Math.max(0,Math.min(9999,Math.trunc(badge))) : undefined,
  }
}

export type Prompt = {app:App, permission:Permission, reply:(granted:boolean)=>void}
type Saved = {grants:Record<string,Decision>,hardware:Hardware,notifications:Notification[],badges:Record<string,number>}

// One simulated device per tab. Permission answers never call the host OS.
// A reload restores the local inbox and grants, but never replays a live prompt.
export class Services {
  state:Saved = {grants:{},hardware:{...defaults},notifications:[],badges:{}}
  events:EventRecord[] = []
  prompt?: Prompt
  private seq = 0
  private queue:Prompt[] = []
  active:(app:App)=>boolean = ()=>true
  updatePrompts() {
    if (this.prompt && !this.active(this.prompt.app)) {
      this.queue.unshift(this.prompt)
      this.prompt=undefined
    }
    if (this.prompt) return
    const next=this.queue.findIndex(prompt=>this.active(prompt.app))
    if (next>=0) this.prompt=this.queue.splice(next,1)[0]
  }
  changed:()=>void = ()=>{}
  receive:(item:Notification)=>void = ()=>{}
  constructor(private readonly storage:Storage) {
    try {
      const saved = JSON.parse(storage.getItem('web-sim.device.v1') || 'null')
      if (saved) this.state = {...saved,hardware:{...defaults,...saved.hardware}}
    } catch {}
  }
  private save() {
    try { this.storage.setItem('web-sim.device.v1',JSON.stringify(this.state)) } catch {}
    this.changed()
  }
  log(app:string,type:string,detail:unknown = null) {
    this.events.push({sequence:++this.seq,time:Date.now(),app,type,detail})
    if (this.events.length>250) this.events.shift()
  }
  decision(id:string,kind:string):Decision {
    return this.state.grants[id+'.'+permission(kind)] || 'ask'
  }
  request(app:App,kind:string,reply:(value:boolean)=>void) {
    const key = permission(kind), decision = this.decision(app.id,key)
    this.log(app.id,'permission.request',{permission:key,decision})
    if (decision !== 'ask') { queueMicrotask(()=>reply(decision === 'granted')); return }
    const prompt = {app,permission:key,reply}
    this.queue.push(prompt)
    this.updatePrompts()
    this.changed()
  }
  decide(app:App,kind:string,decision:Decision) {
    const key = permission(kind)
    this.state.grants[app.id+'.'+key] = decision
    this.log(app.id,'permission.change',{permission:key,decision})
    if (this.prompt?.app.id === app.id && this.prompt.permission === key && decision !== 'ask') {
      const prompt = this.prompt
      this.prompt = undefined
      this.updatePrompts()
      queueMicrotask(()=>prompt.reply(decision === 'granted'))
    }
    this.save()
    return {app:app.id,permission:key,decision}
  }
  deliver(app:App,payload:Payload) {
    const message = notification(app,payload)
    const decision = this.decision(app.id,'notifications')
    if (decision !== 'granted') {
      this.log(app.id,'push.blocked',{reason:decision,protocol:message.protocol})
      return {delivered:false,reason:decision}
    }
    this.state.notifications.unshift(message)
    this.state.notifications.length = Math.min(this.state.notifications.length,50)
    this.state.badges[app.id] = message.badge ?? ((this.state.badges[app.id]||0)+1)
    this.log(app.id,'push.received',message)
    this.save()
    this.receive(message)
    return {delivered:true,id:message.id,protocol:message.protocol}
  }
  open(id:string) {
    const message = this.state.notifications.find(n=>n.id === id)
    if (!message) throw new Error('No notification with ID '+id)
    if (!message.read) this.state.badges[message.app] = Math.max(0,(this.state.badges[message.app]||1)-1)
    message.read = true
    this.log(message.app,'push.opened',message)
    this.save()
    return message
  }
  clear(visible?:Set<string>) {
    this.state.notifications = this.state.notifications.filter(item=>visible && !visible.has(item.app))
    for(const id of Object.keys(this.state.badges)) if(!visible || visible.has(id)) delete this.state.badges[id]
    this.log('system','notifications.cleared')
    this.save()
  }
  configure(patch:Partial<Hardware>) {
    Object.assign(this.state.hardware,patch)
    this.log('system','configuration',patch)
    this.save()
    return this.state.hardware
  }
  describe(app:string) {
    const h = this.state.hardware
    const {latitude,longitude,...common} = h
    return {...common,online:h.online && (!h.airplane || h.wifi),
      location:this.decision(app,'location') === 'granted' ? {latitude,longitude} : null,
      permissions:Object.fromEntries(['notifications','location','camera','microphone','contacts'].map(k=>[k,this.decision(app,k)])),
    }
  }
}
