import {time} from './launcher'
import {drawing} from './ios-draw'
import {fixed} from './ios-oil'
import type {Paint} from './paint'
import type {Hardware} from './services'

export type StatusHardware = Pick<Hardware,'battery'|'charging'|'online'|'wifi'|'airplane'>

// Platform chrome is visible on captures without creating guest controls.
export function iosStatus(p:Paint,dark:boolean,hw?:StatusHardware) {
  const {ctx:c,m}=p
  c.save()
  try {
    c.lineCap='round'
    c.textBaseline='middle'
    drawing(p,api=>api.status(fixed(m.width),fixed(m.top),fixed(m.right),!!m.pad,dark,!!hw,
      fixed(hw?.battery??0),hw?.charging,hw?.online,hw?.wifi,hw?.airplane,time()))
  } finally {c.restore()}
}
