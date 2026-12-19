import { views, viewCall, applyView } from './views-wasm.mjs'
import { Changes } from './changes.mjs'

export class Split extends Changes {
  // Only a concrete, non-generic View has a payload that can be captured
  // directly from a result buffer using its descriptor alone.
  concreteView(ref,excluding) {
    return ref?viewCall({guest:this,excluding},views.concrete_view,ref):0
  }
  observeCopy(meta,source,target,take,entry) {
    if(this.splitLayout) {
      this.captureGeometry(meta,source)
      if(entry?.splitChild)viewCall({guest:this,child:entry.splitChild},views.inline_column,meta,source)
    }
    super.observeCopy(meta,source,target,take,entry)
  }
  dispatch(name) {
    if(applyView(this,name))return
    return super.dispatch(name)
  }
  renderSplit(view,output) {
    const refs=this.image.sections.get('__swift5_typeref'),code=this.image.sections.get('__text')
    if(refs)viewCall({guest:this,view},views.render_split,view.type.desc??0,output,refs.addr,refs.size,
      code?.addr??0,code?.size??0)
  }
  geometryColumns(reader,context) {
    const parent=this.splitLayout,layout=[]
    this.splitLayout=layout
    try {
      // Preserve the body's modifier fields in output while evaluating the
      // geometry closure. Its ABI passes the GeometryProxy indirectly.
      const result=this.geometryBuffer??=this.alloc(this.clearBuffer.length)
      this.write(result,this.clearBuffer)
      this.call(reader,{0:this.alloc(64),8:result,20:context,21:0})
    } finally {this.splitLayout=parent}
    return layout
  }
  captureColumn(target,value,start,hasPath=false) {
    if(!this.splitLayout)return
    const ref=this.typeAt(target)?.typeref
    viewCall({guest:this,ref},views.capture_column,target,value,start,hasPath,ref?.key??'')
  }
  columnWidth(width,maximum=false) {
    viewCall({guest:this,width},views.column_width,maximum)
  }
  captureSplitPayload(value,ref,tag) {
    return viewCall({guest:this,ref},views.capture_split_payload,value,ref.key,tag)
  }
}
