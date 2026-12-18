import { UIKit } from './uikit.mjs'

const writer='[_EnvironmentKeyWritingModifier]ySbG'
const defaultValue='_$s7SwiftUI14EnvironmentKeyP12defaultValue0F0QzvgZTq'

// A repeated specialization can be encoded as a short Swift substitution.
// Count only a simple prefix of nominal references and generic openings.
// With a completed generic, pack, or opaque result in that prefix, the
// substitution table is more complex and we leave the layout untouched.
function trailingWriter(key) {
  if(key.endsWith(writer+'G'))return true
  const end=key.match(/A([A-Z])G$/)
  if(!end)return false
  const prefix=key.slice(0,key.indexOf(writer))
  if(!/^(?:\[\w+\]|A[A-Z]|y)+$/.test(prefix))return false
  const position=prefix.split('[').length
  return end[1].charCodeAt(0)-65===position
}

export class Environment extends UIKit {
  lookup(p,n) {
    const meta=super.lookup(p,n)
    const entry=this.typesByAddress.get(meta),key=entry?.typeref?.key
    if(!key?.startsWith('[ModifiedContent]y')||!key.includes(writer)||entry.environmentSlot)return meta
    const stack=/^\[ModifiedContent\]y(?:AAy)*\[[HVZ]Stack\]y/.test(key)
    const navigation=key.includes('[NavigationStack]y')
    if(entry.inlineView)entry.environmentSlot={offset:this.u32(meta+36)}
    else if(navigation&&this.sizeOf(meta)>=32) {
      // Opaque wrappers normally share a short handle prefix. Reserve a
      // separate aligned key-path + Bool pair so outer animations and
      // frames don't overwrite an inlined environment write.
      const offset=Math.floor((this.sizeOf(meta)-16)/8)*8
      if(trailingWriter(key))this.put32(meta+36,offset)
      entry.environmentSlot={offset,stack,navigation}
    }
    return meta
  }
  booleanKey(path) {return this.scalarKey(path,'Sb')}
  scalarKey(path,spelling) {
    if(!path||!(this.allocations.get(path)>=24))return
    const cache=this.scalarKeys??=new Map()
    if(cache.has(path))return cache.get(path).spelling===spelling?cache.get(path):undefined
    const desc=this.ptr(path+16)
    if(this.keypaths.get(desc)!==path)return
    // Only evaluate a registered, single-component EnvironmentValues ->
    // scalar key path. The standard key-path bridge checks the code bounds.
    const refs=this.image.sections.get('__swift5_typeref')
    const typeAt=field=>{
      const ref=this.rel(desc+field)
      if(ref&1&&refs&&ref>refs.addr&&ref<refs.addr+refs.size)return this.typeName(ref-1).key
    }
    if(typeAt(8)!=='[EnvironmentValues]'||typeAt(12)!==spelling)return
    const previous=this.readingEnvironment,key={id:path,spelling}
    const scratch=this.alloc(64)
    this.readingEnvironment=key
    try {
      this.call(this.symbol('_swift_getAtKeyPath'),{0:scratch,1:path,8:scratch+32,21:0})
      key.fallback=spelling==='Sb'?!!this.byte(scratch+32):this.word(scratch+32)
    } finally {this.readingEnvironment=previous}
    cache.set(path,key)
    return key
  }
  captureEnvironment(meta,source,target) {
    const slot=this.typesByAddress.get(meta)?.environmentSlot
    if(!slot)return
    target??=slot.stack?this.splitLayout:slot.navigation?this.splitLayout?.at(-1):undefined
    if(!target)return
    const p=source+slot.offset
    const value=this.byte(p+8)
    if(value>1)return
    const key=this.booleanKey(this.ptr(p))
    if(key)(target.environmentValues??=new Map()).set(key.id,!!value)
  }
  environmentBool(item,offset) {return this.environmentScalar(item,offset,'Sb')}
  environmentScalar(item,offset,spelling) {
    // Installing a dynamic property replaces the key path with the value.
    // A mounted view can render again without reconstructing its fields.
    const fields=item.environmentFields??=new Map()
    const key=fields.get(offset)||this.scalarKey(this.ptr(item.value+offset),spelling)
    if(!key)return spelling==='Sb'?false:0n
    fields.set(offset,key)
    for(let parent=item;parent;parent=this.views[parent.parent]) {
      if(parent.environmentValues?.has(key.id))return parent.environmentValues.get(key.id)
    }
    if(key.id==='supportsMultipleWindows')return !!this.options.tablet
    if(key.id==='accessibilityReduceMotion')return !!this.options.reduceMotion
    return key.fallback
  }
  value(op) {
    if(this.splitLayout&&(op==='copy'||op==='take'))this.captureEnvironment(this.x(2),this.x(1))
    return super.value(op)
  }
  dispatch(name) {
    const key=this.readingEnvironment
    if(key)switch(name) {
      case '_$s7SwiftUI17EnvironmentValuesV23supportsMultipleWindowsSbvg':
        key.id='supportsMultipleWindows';return this.ret(+!!this.options.tablet)
      case '_$s7SwiftUI17EnvironmentValuesV25accessibilityReduceMotionSbvg':
        key.id='accessibilityReduceMotion';return this.ret(+!!this.options.reduceMotion)
      case '_$s7SwiftUI17EnvironmentValuesV9isEnabledSbvg':
        key.id='isEnabled';return this.ret(1)
      case '_$s7SwiftUI17EnvironmentValuesVy5ValueQzxmcAA0C3KeyRzluig':{
        // Getter thunks in separate compilation units have distinct paths
        // and addresses. Both carry the same EnvironmentKey type metadata.
        const type=this.x(0),witness=this.x(2)
        key.id=type
        const fn=this.tables.get(this.ptr(witness))?.requirements.get(defaultValue)
        if(fn)this.call(fn,{0:type,1:witness,8:this.x(8),20:type,21:0})
        return
      }
    }
    return super.dispatch(name)
  }
}
