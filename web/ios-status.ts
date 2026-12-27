import {drawing} from './ios-draw'
import {fixed} from './ios-oil'
import type {Paint} from './paint'
import type {Hardware} from './services'
import makeWebIosDateCore from '../runtime/wasm/web-ios-date-core.mjs'

export type StatusHardware = Pick<Hardware,'battery'|'charging'|'online'|'wifi'|'airplane'>

const statusCore=makeWebIosDateCore({})
type StatusPlan={mode:number}
const coreJson=<T>(value:unknown):T=>JSON.parse(String(value)) as T

function statusClock():string {
  const now=new Date()
  return String(statusCore.format_status_clock(now.getHours()%24,now.getMinutes()))
}

// Platform chrome is visible on captures without creating guest controls.
export function iosStatus(p:Paint,dark:boolean,hw?:StatusHardware) {
  const {ctx:c,m}=p
  const charge=fixed(hw?.battery??0)
  const plan=coreJson<StatusPlan>(statusCore.status_layout(fixed(m.width),fixed(m.top),fixed(m.right),
    !!m.pad,dark,!!hw,charge,!!hw?.charging,!!hw?.online,!!hw?.wifi,!!hw?.airplane))
  if(!plan.mode)return
  if(p.save)p.save();else c.save()
  try {
    if(p.setLineCap)p.setLineCap('round');else c.lineCap='round'
    c.textBaseline='middle'
    drawing(p,api=>api.status(fixed(m.width),fixed(m.top),fixed(m.right),!!m.pad,dark,!!hw,
      charge,hw?.charging,hw?.online,hw?.wifi,hw?.airplane,statusClock()))
  } finally {if(p.restore)p.restore();else c.restore()}
}
