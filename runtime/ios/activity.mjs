import { Alerts } from './alerts.mjs'
import { textSizes } from './sheets.mjs'

const styles=Object.keys(textSizes)
const designs=['default','monospaced','rounded','serif']

export class Activity extends Alerts {
  constructor(...args) {
    super(...args)
    // Resilient SwiftUI enums obtain their case tags from imported globals.
    // Keep distinct tags even when two styles have the same point size.
    for(const [name,address] of this.symbols) {
      const match=name.match(/^_\$s7SwiftUI4FontV(9TextStyle|6Design)O\d+(\w+)yA2EmFWC$/)
      if(!match)continue
      const values=match[1]==='9TextStyle'?styles:designs
      const tag=values.indexOf(match[2])
      if(tag>=0)this.put32(address,tag+1)
    }
  }

  dispatch(name) {
    switch(name) {
      case '_$s7SwiftUI4ViewPAAE9draggableyQrqd__yXA16CoreTransferable0F0Rd__lF':{
        // Keep the payload lazy. Rendering a draggable item must not
        // evaluate its export closure or hand anything to the host.
        const source=this.x(20),ref=this.ptr(source)
        const node=this.property(ref),type=this.x(2)
        this.modifiers.push({name:'drag',type:this.x(3),action:this.x(0),context:this.x(1)})
        if(node?.kind)node.draggable=true
        if(this.captureView(type,source))return this.copy(this.x(8),source,this.sizeOf(type))
        return this.put(this.x(8),ref)
      }
      case '_$s7SwiftUI4TextV13strikethrough_5colorACSb_AA5ColorVSgtF':{
        const text=this.property(this.x(2))
        if(text?.kind==='text')text.strikethrough=!!(this.x(0)&1)
        return this.ret(this.reg(2),this.reg(3),this.reg(4),this.reg(5))
      }
      case '_$s7SwiftUI19AccessibilityTraitsV10isSelectedACvgZ':return this.put(this.x(8),1<<3)
      case '_$s7SwiftUI19AccessibilityTraitsV7isImageACvgZ':return this.put(this.x(8),1<<2)
      case '_$s7SwiftUI4FontV6system_6design6weightA2C9TextStyleO_AC6DesignOSgAC6WeightVSgtFZ':{
        const style=styles[this.byte(this.x(0))-1]||'body'
        const design=designs[this.byte(this.x(1))-1]
        const family=design==='monospaced'?'monospace':style==='headline'?'system-SemiBold':'system'
        return this.ret(this.object('Font',{family,size:textSizes[style]}))
      }
    }
    return super.dispatch(name)
  }
}
