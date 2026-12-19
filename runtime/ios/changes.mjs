import { views, viewCall } from './views-wasm.mjs'
import { Environment } from './environment.mjs'

// A modifier is attached to a mounted view and a stable call site. Its input
// is borrowed for the duration of the call, often from a reused stack slot.
// Keep the value, never the borrowed pointer or the previous closure context.
export class Changes extends Environment {
  captureGeometry(meta,source) {
    const offset=this.typesByAddress.get(meta)?.geometryOffset
    if(offset===undefined)return
    const code=this.image.sections.get('__text')
    if(code)viewCall(this,views.geometry_closures,source+offset,code.addr,code.size)
  }
  measureGeometry({transform,context,action,write,type},width) {
    viewCall({guest:this,view:this.building,width},views.measure_geometry,transform,context??0,action,write??0,type??0)
  }
  recordChange(view,change) {
    const {site,action,meta}=change,type=this.typeAt(meta)
    const key=site+'/'+action+'/'+meta
    const kind=type&&(type.changeKind??=views.change_type(type.name||'',type.typeref?.key||''))
    viewCall({guest:this,view,change,key},views.record_change,kind??0)
  }
  deliverChanges(view) {
    viewCall({guest:this,view},views.deliver_changes)
  }
}
