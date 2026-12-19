import { agent } from '../agent/rules.mjs'
import makeObservations from './wasm/observations.mjs'
import { oilRefs } from './oil-refs.mjs'
import { assertCompatible, defaultDeviceId, platformMask, supportedPlatforms, supportsPlatform } from './platforms.mjs'
import { byId, deviceRules, devices, metrics } from './devices.mjs'

// Device metadata is immutable. Cache the indexed display variants, including
// active panel dimensions, and leave all matching rules to the Oil kernel.
const index = new WeakMap()
export function matchesDevice(device, term) {
  if (!term) return true
  if (term.length > 1024) return false
  let fields = index.get(device)
  if (!fields) {
    fields=value(rules.search_index,device)
    index.set(device, fields)
  }
  return agent.device_matches(term, device.brand || '', fields)
}

// The browser and control server project the same observed models. Keep
// display and guest object references scoped to one synchronous observation.
const {access,methods,refs,call,value,pin}=oilRefs()
const invalidPosition=()=>{throw new Error('Coordinates outside screen.')}
const rules=makeObservations({
  ...access,...methods,...agent,
  needs_frame:i=>agent.needs_frame(refs[i]),
  tab_op:(n,live,hinge,quality,typing,screen,decision,action,app,launch)=>pin(agent.tab_op(
    refs[n],live,hinge,quality,typing,refs[screen]||'',refs[decision]||'',refs[action]||'',app,launch)),
  merge_fields:(a,b)=>pin({...refs[a],...refs[b]}),
  rotate_to:(o,wide)=>pin(agent.rotate_to(refs[o]||'',wide)),
  empty_reply:()=>pin(()=>{}),
  by_id:i=>pin(byId.get(refs[i])),
  choose_build:(wanted,app,requested)=>agent.choose_build(refs[wanted]||'',refs[app].id,
    requested?supportsPlatform(refs[app],refs[requested].os):!!platformMask(refs[app])),
  selection_issue:(name,...flags)=>pin(agent.selection_issue(refs[name],...flags)),
  default_device:i=>pin(byId.get(defaultDeviceId(refs[i]))),
  assert_compatible:(a,d)=>assertCompatible(refs[a],refs[d]),
  selection_error:(folds,panel,fixed,turn)=>pin(deviceRules.selection_error(folds,refs[panel]||'',fixed,refs[turn]||'')),
  selected_rotation:(fixed,natural,turn,same,rotated)=>deviceRules.selected_rotation(fixed,natural,refs[turn]||'',same,rotated),
  publish_confirmed:(id,launch,app,launched)=>agent.publish_confirmed(refs[id],launch,refs[app]||'',launched),
  fail:i=>{throw new Error(refs[i])},
  inspect:i=>pin(refs[i]?.inspect?.()),
  quality:i=>pin(refs[i]?.quality?.()),
  framebuffer:i=>pin(refs[i]?.framebuffer ? refs[i].framebuffer() : refs[i]?.capture()),
  wait_matches:(query,view)=>{
    const a=refs[query],s=refs[view]
    return agent.wait_matches(a.app||'',a.device||'',a.runtime||'',a.fold||'',a.orientation||'',a.screen||'',
      a.width||0,a.height||0,s.app,s.device,s.runtime,s.fold||'',s.orientation,s.screen,s.width,s.height)
  },
  fixed:i=>{
    const n=Math.round(refs[i]*1e6)
    if(n<0 || !Number.isSafeInteger(n)) invalidPosition()
    return n
  },
  agent_axis:(n,points,pixels,units)=>agent.agent_axis(n,points,pixels,refs[units]),
  label_matches:(a,b,disabled)=>agent.label_matches(refs[a],refs[b],disabled),
  lines:i=>pin(refs[i].split('\n')),
  center:i=>{const c=refs[i];return pin({x:c.x+c.width/2,y:c.y+c.height/2})},
  ambiguous:(i,n)=>{throw new Error('Expected one visible, enabled control named "'+refs[i]+'", found '+n)},
  invalid_position:invalidPosition,
  metrics:(d,open)=>pin(metrics(refs[d],open)),
  rotated_metrics:(d,open)=>pin(metrics(refs[d],open,true)),
  catalog_section:i=>{
    const {os,family,inner}=refs[i]
    return pin(deviceRules.catalog_section(os,family,!!inner))
  },
  platforms:i=>pin(supportedPlatforms(refs[i])),
  show_device:(os,d,app)=>agent.show_device(refs[os]||'',refs[d].os,!app || supportsPlatform(refs[app],refs[d].os)),
  matches_device:(d,q)=>matchesDevice(refs[d],refs[q]),
  visible_event:(n,after,wanted,app)=>agent.visible_event(n,after,refs[wanted]||'',refs[app]||''),
})
export const observations={
  prepare:(name,args,snapshot)=>value(rules.prepare,name,args,snapshot),
  accessibility:(snapshot,touch,visible,frame)=>value(rules.accessibility,snapshot,touch,visible,frame),
  input:(op,snapshot,args)=>value(rules.input,op,snapshot,args),
  command:(op,host,args,snapshot,visible)=>value(rules.command,op,host,args,snapshot,visible),
  selection:(name,args,builds)=>value(rules.selection,name,args,builds),
  installed:(args,snapshot)=>value(rules.installed,args,snapshot),
  confirm:(app,args,reply)=>call(rules.confirm,app,args,reply),
  receipt:(app,launched,session)=>value(rules.receipt,app,launched,session),
  status:(snapshot,touch,visible)=>value(rules.status,snapshot,touch,visible),
  satisfied:(args,view,session)=>call(rules.satisfied,args,view,session),
  position:(args,display,session)=>value(rules.position,args,display,session),
  gesture:(args,display,session,drag)=>value(rules.gesture,args,display,session,drag),
  apps:manifest=>value(rules.apps,manifest),
  devices:(args,app)=>value(rules.devices,args,app,devices),
  events:(args,history)=>value(rules.events,args,history),
  inbox:(apps,state)=>value(rules.inbox,apps,state),
  notifications:(apps,notes)=>value(rules.notifications,apps,notes),
  panel:(page,host,search,notes,banner)=>value(rules.panel_data,page,host,search,notes,banner),
}
