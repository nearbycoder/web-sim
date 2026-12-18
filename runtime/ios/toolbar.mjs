import { Attributed } from './attributed.mjs'

const toolbarProtocol='_$s7SwiftUI14ToolbarContentMp'
const toolbarBody='_$s7SwiftUI14ToolbarContentP4body4BodyQzvgTq'

// ToolbarContent has a separate conformance table from View. Executing
// its body is what registers the app's own navigation and menu callbacks.
// The caller's temporary tuple can be reused by nested toolbar builders.
export class Toolbar extends Attributed {
  captureToolbar(meta,source) {
    const type=this.typeAt(meta)
    const desc=this.conformances.get(type?.desc)?.get(toolbarProtocol)
    if(!desc)return this.captureView(meta,source)
    this.witness(desc,meta)
    const body=this.tables.get(desc).requirements.get(toolbarBody)
    if(!body)return false
    const value=this.alloc(Math.max(16,this.sizeOf(meta)))
    this.copy(value,source,this.sizeOf(meta))
    this.inject({meta,type,value})
    const first=this.page.elements.length
    this.info('toolbar.body',{type:type.name,body:'0x'+body.toString(16)})
    this.call(body,{0:meta,8:this.resultBuffer(),20:value,21:0})
    for(const element of this.page.elements.slice(first))element.placement??='automatic'
    return true
  }
  dispatch(name) {
    switch(name) {
      case '_$s7SwiftUI5GlassV7regularACvgZ':
        return this.put(this.x(8),1,0,0,0)
      case '_$s7SwiftUI5GlassV11interactiveyACSbF':
        return this.put(this.x(8),this.ptr(this.x(20)),this.ptr(this.x(20)+8),this.x(0)&1,0)
      case '_$s7SwiftUI5GlassV4tintyAcA5ColorVSgF':
        return this.put(this.x(8),this.ptr(this.x(20)),this.x(0),this.ptr(this.x(20)+16),0)
      case '_$s7SwiftUI4ViewPAAE11glassEffect_2inQrAA5GlassV_qd__tAA5ShapeRd__lF':{
        const element=this.page.elements.at(-1)
        if(element)element.glass=true
        return this.copy(this.x(8),this.x(20),8)
      }
      case '_$s7SwiftUI14SymbolVariantsV4noneACvgZ':
      case '_$s7SwiftUI14SymbolVariantsV4fillACvgZ':return this.put8(this.x(8),+name.includes('4fill'))
      case '_$s7SwiftUI4ViewPAAE13symbolVariantyQrAA14SymbolVariantsVF':
        return this.copy(this.x(8),this.x(20),8)
    }
    return super.dispatch(name)
  }
}
