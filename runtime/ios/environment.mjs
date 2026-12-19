import { UIKit } from './uikit.mjs'
import { viewCall, viewValue, views } from './views-wasm.mjs'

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
    if(slot)viewCall({guest:this,target,slot},views.environment_write,source)
  }
  environmentBool(item,offset) {return this.environmentScalar(item,offset,'Sb')}
  environmentScalar(item,offset,spelling) {
    return viewValue({guest:this,item},views.field_environment,offset,spelling)??(spelling==='Sb'?false:0n)
  }
  observeCopy(meta,source) {
    if(this.splitLayout)this.captureEnvironment(meta,source)
  }
  dispatch(name) {
    if(this.readingEnvironment&&viewCall(this,views.environment_getter,name,this.options.tablet,this.options.reduceMotion))return
    return super.dispatch(name)
  }
}
