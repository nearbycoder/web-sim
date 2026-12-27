import makeEnvironmentCore from '../wasm/ios-environment-core.mjs'
import { UIKit } from './uikit.mjs'
import { viewCall, viewValue, views } from './views-wasm.mjs'

const environmentCore = makeEnvironmentCore()
const booleanSpellings = new Map()
const getterKinds = new Map()
const scopeKinds = new Uint8Array(8)
const scopeResolved = new Uint8Array(8)

function isBooleanSpelling(spelling) {
  let result = booleanSpellings.get(spelling)
  if (result === undefined) {
    result = environmentCore.environment_is_boolean(spelling)
    booleanSpellings.set(spelling, result)
  }
  return result
}

function getterKind(name) {
  let kind = getterKinds.get(name)
  if (kind === undefined) {
    kind = environmentCore.environment_getter_kind(name)
    if (getterKinds.size < 256) getterKinds.set(name, kind)
  }
  return kind
}

function scopeTarget(explicit, stack, navigation) {
  const key = (explicit ? 4 : 0) | (stack ? 1 : 0) | (navigation ? 2 : 0)
  if (!scopeResolved[key]) {
    scopeKinds[key] = environmentCore.environment_scope_target(explicit, stack, navigation)
    scopeResolved[key] = 1
  }
  return scopeKinds[key]
}

export class Environment extends UIKit {
  lookup(p,n) {
    const meta=super.lookup(p,n),entry=this.typesByAddress.get(meta)
    const ref=entry?.typeref
    if(ref&&entry.viewLayout!==ref.key) {
      // A metadata accessor may itself trigger lookup. The key prevents
      // recursive initialization and is cleared if the accessor throws.
      entry.viewLayout=ref.key
      try {viewCall({guest:this,entry,ref},views.view_layout,meta,ref.key,entry.name??'',entry.size??0)}
      catch(error) {delete entry.viewLayout;throw error}
    }
    if(this.building&&(ref?.appearances&8))this.appearanceLayouts.set(this.building.meta,meta)
    return meta
  }
  booleanKey(path) {return this.scalarKey(path,'Sb')}
  scalarKey(path,spelling) {
    return viewValue(this,views.environment_key,path,spelling)
  }
  captureEnvironment(meta,source,target) {
    const slot=this.typesByAddress.get(meta)?.environmentSlot
    if(!slot)return
    const kind=scopeTarget(!!target,!!slot.stack,!!slot.navigation)
    const destination=kind===1?target:kind===2?this.splitLayout:kind===3?this.splitLayout?.at(-1):undefined
    if(destination)viewCall({guest:this,target:destination,slot},views.environment_write,source)
  }
  environmentBool(item,offset) {return this.environmentScalar(item,offset,'Sb')}
  environmentScalar(item,offset,spelling) {
    return viewValue({guest:this,item},views.field_environment,offset,spelling)??(isBooleanSpelling(spelling)?false:0n)
  }
  observeCopy(meta,source) {
    if(this.splitLayout)this.captureEnvironment(meta,source)
  }
  dispatch(name) {
    if(this.readingEnvironment&&getterKind(name)&&viewCall(this,views.environment_getter,name,this.options.tablet,this.options.reduceMotion))return
    return super.dispatch(name)
  }
}
