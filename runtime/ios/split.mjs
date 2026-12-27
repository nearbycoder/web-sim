import makeSheetsCore from '../wasm/ios-sheets-core.mjs'
import { views, viewCall, applyView } from './views-wasm.mjs'
import { Changes } from './changes.mjs'

const splitCore=makeSheetsCore({})
export { splitCore }

export const NavigationSplitVisibility=Object.freeze({
  automatic:0,
  all:1,
  doubleColumn:2,
  detailOnly:3,
})
export const SplitDisplayMode=Object.freeze({
  automatic:0,
  secondaryOnly:1,
  oneBesideSecondary:2,
  twoBesideSecondary:3,
  twoDisjoint:4,
})

// Pure split-view column widths, visibility masks and compact/regular
// collapse decisions are provided by the zero-import Blood Wasm engine.
export function splitProportional(width,percent) {
  return splitCore.split_proportional(width,percent)
}
export function navigationColumnWidth(room,count,slot,active) {
  return splitCore.navigation_column_width(room,count,slot,active)
}
export const navigationWidth=navigationColumnWidth
export function acceptsInline(count,path,measured,lastInline) {
  return splitCore.accepts_inline(count,path,measured,lastInline)
}
export function splitColumnCount(count,path,measured,inline) {
  return splitCore.split_column_count(count,path,measured,inline)
}
export function splitSizeClass(extent,vertical=false) {
  return splitCore.size_class_code(extent,vertical)
}
export function splitVisibilityMask(regular,visibility=0,displayMode=0,count=2,active=1) {
  return splitCore.split_visibility_mask(regular,visibility,displayMode,count,active)
}
export function splitCollapsed(regular,visibility=0,displayMode=0,count=2) {
  return splitCore.split_collapsed(regular,visibility,displayMode,count)
}
export function splitActiveColumn(regular,visibility=0,displayMode=0,count=2,active=1) {
  return splitCore.split_active_column(regular,visibility,displayMode,count,active)
}
export function splitPrimaryWidth(room,fractionMilli=250,minimum=320,maximum=400) {
  return splitCore.split_primary_width(room,fractionMilli,minimum,maximum)
}
export function splitSupplementaryWidth(room,fractionMilli=250,minimum=320,maximum=400) {
  return splitCore.split_supplementary_width(room,fractionMilli,minimum,maximum)
}
export function splitSecondaryWidth(room,primary,supplementary) {
  return splitCore.split_secondary_width(room,primary,supplementary)
}
export function splitColumnWidth(room,regular,visibility=0,displayMode=0,count=2,active=1,
  column=3,primaryWidth=320,supplementaryWidth=320) {
  return splitCore.split_column_width(room,regular,visibility,displayMode,count,active,
    column,primaryWidth,supplementaryWidth)
}
export function splitWidthUsable(width,maximum=false) {
  return splitCore.split_width_usable(width,maximum)
}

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
    if(!splitWidthUsable(width,maximum))return
    viewCall({guest:this,width},views.column_width,maximum)
  }
  captureSplitPayload(value,ref,tag) {
    return viewCall({guest:this,ref},views.capture_split_payload,value,ref.key,tag)
  }
  navigationColumnWidth(room,count,slot,active) {
    return navigationColumnWidth(room,count,slot,active)
  }
  splitVisibilityMask(regular,visibility=0,displayMode=0,count=2,active=1) {
    return splitVisibilityMask(regular,visibility,displayMode,count,active)
  }
  splitCollapsed(regular,visibility=0,displayMode=0,count=2) {
    return splitCollapsed(regular,visibility,displayMode,count)
  }
  splitActiveColumn(regular,visibility=0,displayMode=0,count=2,active=1) {
    return splitActiveColumn(regular,visibility,displayMode,count,active)
  }
  splitColumnWidth(room,regular,visibility=0,displayMode=0,count=2,active=1,column=3,
    primaryWidth=320,supplementaryWidth=320) {
    return splitColumnWidth(room,regular,visibility,displayMode,count,active,column,
      primaryWidth,supplementaryWidth)
  }
  splitWidthUsable(width,maximum=false) {return splitWidthUsable(width,maximum)}
}
