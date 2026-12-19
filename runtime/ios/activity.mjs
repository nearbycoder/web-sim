import { Alerts } from './alerts.mjs'
import { textSizes } from './sheets.mjs'
import { uiClasses } from './hosted.mjs'

export class Activity extends Alerts {
  constructor(...args) {
    super(...args)
    for(const [name,address] of this.symbols) {
      if(!name.startsWith('_$s7SwiftUI4FontV'))continue
      const tag=uiClasses.font_tag(name)
      if(tag)this.put32(address,tag)
    }
  }

  dispatch(name) {
    if(name==='_$s7SwiftUI4FontV6system_6design6weightA2C9TextStyleO_AC6DesignOSgAC6WeightVSgtFZ') {
      const style=this.byte(this.x(0)),design=this.byte(this.x(1))
      return this.ret(this.object('Font',{family:uiClasses.font_family(style,design),size:textSizes[uiClasses.font_style(style)]}))
    }
    return super.dispatch(name)
  }
}
