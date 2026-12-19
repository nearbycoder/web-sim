import { TaskGroups } from './task-groups.mjs'

import { swift, swiftCall, swiftValue } from './swift-wasm.mjs'

// Swift native collections have an inline occupancy bitmap followed by
// separate buffers for keys and values. Keep them accessible to guest loops.
export class Collections extends TaskGroups {
  dictionaryKeyType(meta) {
    const type=this.typeAt?.(meta)?.name||this.describe(meta)
    return swift.bridge_key(type)||undefined
  }
  bridgeDictionary(value,member='yp',keyType='SS') {
    return swiftCall({guest:this,value,member},swift.bridge_dictionary,member,keyType)
  }
  bridgeAny(dest,value) {
    return swiftCall({guest:this,value},swift.bridge_any,dest)
  }
  anyValue(p,meta=this.ptr(p+24)) {
    return swiftValue(this,swift.read_any,p,meta)
  }
  readElement(p,kind,type) {
    return swiftValue({guest:this,type},swift.read_element,p,kind)
  }
  collection(p,type) {
    if(p)return swiftValue({guest:this,type},swift.read_collection,p,type)
  }
  dictionary(p,width=32,read=pos=>this.anyValue(pos),keyType='SS') {
    return swiftValue({guest:this,read},swift.read_dictionary,p,width,keyType)
  }
  cast() {
    return this.ret(+swiftCall({guest:this},swift.dynamic_cast,this.x(0),this.x(1),this.x(2),this.x(3)))
  }
  dispatch(name) {
    // A higher framework can supply its own error-object representation.
    if(name==='_swift_dynamicCast')return this.cast()
    return super.dispatch(name)
  }
}
