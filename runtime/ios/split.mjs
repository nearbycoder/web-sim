import { Changes } from './changes.mjs'

const viewProtocol='_$s7SwiftUI4ViewMp'
const columns=['sidebar','detail','supplementary']
const sizes={_EnvironmentKeyWritingModifier:16,_FrameLayout:48,_FlexFrameLayout:112,
  _AnimationModifier:16,_TraitWritingModifier:8}
const detailFirst=layout=>layout[0]?.hasPath&&layout[0].measurement&&(layout.length===1||layout[1].inline)

export class Split extends Changes {
  lookup(p,n) {
    const meta=super.lookup(p,n)
    const entry=this.typesByAddress.get(meta),ref=entry?.typeref
    if(!ref||entry.splitChild||!/^\[ModifiedContent\]y(?:AAy)*\[IDView\]y\[\w+\]SOG/.test(ref.key))return meta
    const child=this.descriptors.get(ref.parts[2]?.ref)
    if(!child||child.flags&0x80||!this.conformances.get(child.desc)?.has(viewProtocol))return meta
    // In a split stack a third column can be an inline view, with a
    // Hashable ObjectIdentifier after its content. Give each following
    // fixed-layout modifier its own slot instead of clobbering that view.
    const tail=ref.key.slice(ref.key.indexOf('SOG')+3)
    const slots=[...tail.matchAll(/\[(_\w+)\](?:y(?:Sb|\[TransitionTraitKey\])G)?G/g)]
    if(!slots.length||slots.map(m=>m[0]).join('')!==tail||slots.some(m=>!Object.hasOwn(sizes,m[1])))return meta
    const target=this.resolveType(child)
    const fields=[this.sizeOf(target),8,...slots.map(m=>sizes[m[1]])]
    const layout=this.oil.layout(fields.map(size=>({size,mask:7})),false)
    const [,id,...offsets]=layout.offsets
    if(layout.size>entry.size) {
      entry.size=layout.size
      this.makeVWT(entry.size,this.ptr(meta-8))
    }
    this.put32(meta+36,offsets.at(-1))
    const offset=name=>offsets[slots.findIndex(m=>m[1]===name)]
    const environment=offset('_EnvironmentKeyWritingModifier')
    if(environment!==undefined)entry.environmentSlot={offset:environment}
    entry.splitChild={target,id,frame:offset('_FrameLayout')}
    return meta
  }
  value(op) {
    const layout=this.splitLayout
    if(layout&&(op==='copy'||op==='take')) {
      const meta=this.x(2),source=this.x(1),child=this.typesByAddress.get(meta)?.splitChild
      this.captureGeometry(meta,source)
      if(child&&(layout.length===2||detailFirst(layout))&&!layout.at(-1).inline&&this.captureView(child.target,source)) {
        const root=this.views.at(-1),pane={roots:[root],inline:true}
        root.navigationKey=this.ptr(source+child.id)
        this.captureEnvironment(meta,source,pane)
        if(child.frame!==undefined&&!this.byte(source+child.frame+8)) {
          const width=this.view(source+child.frame,8).getFloat64(0,true)
          if(Number.isFinite(width)&&width>0)pane.width=width
        }
        layout.push(pane)
      }
    }
    return super.value(op)
  }
  dispatch(name) {
    switch(name) {
      case '_$s7SwiftUI29NavigationSplitViewVisibilityV10detailOnlyACvgZ':return this.put(this.x(8),1)
      case '_$s7SwiftUI29NavigationSplitViewVisibilityV2eeoiySbAC_ACtFZ':
        return this.ret(+(this.word(this.x(0))===this.word(this.x(1))))
      case '_$s7SwiftUI18RoundedCornerStyleO2eeoiySbAC_ACtFZ':
        return this.ret(+(this.byte(this.x(0))===this.byte(this.x(1))))
      case '_$s7SwiftUI13withAnimationyxAA0D0VSg_xyKXEtKlF':{
        // SwiftUI executes the mutation synchronously. Preserve the generic
        // result buffer and rethrow any error from the application closure.
        const [value,,,,,,,,error]=this.call(this.x(1),{8:this.reg(8),20:this.reg(2),21:0})
        this.reg(21,error)
        return this.ret(value)
      }
      case '_$s7SwiftUI9AnimationV7defaultACvgZ':
        return this.ret(this.object('Animation',{duration:0.35}))
      case '_$s7SwiftUI9AnimationV7easeOut8durationACSd_tFZ':
      case '_$s7SwiftUI9AnimationV9easeInOut8durationACSd_tFZ':
        return this.ret(this.object('Animation',{duration:this.double(0)}))
      case '_$s7SwiftUI14MoveTransitionV4edgeAcA4EdgeO_tcfC':return this.put8(this.x(8),this.x(0))
    }
    return super.dispatch(name)
  }
  // The low bit distinguishes a relative type reference from an accessor.
  // A builder closure is the leading field only for a GeometryReader (or
  // modifiers around one). Do not interpret other body values as functions.
  renderSplit(view,output) {
    const desc=this.conformances.get(view.type.desc)?.get(viewProtocol)
    const body=this.tables.get(desc)?.requirements.get('_$s4Body7SwiftUI4ViewPTl')
    const refs=this.image.sections.get('__swift5_typeref')
    if(!(body&1) || !refs || body-1<refs.addr || body>=refs.addr+refs.size)return
    const {key,parts}=this.typeName(body-1)
    // A concrete custom body returns its value directly into the indirect
    // result buffer. No ViewBuilder import is needed for this path.
    if(/^\[\w+\]$/.test(key)) {
      const inner=this.descriptors.get(parts[0]?.ref)
      if(inner&&inner!==view.type&&!(inner.flags&0x80)&&this.conformances.get(inner.desc)?.has(viewProtocol))
        this.captureView(this.resolveType(inner),output)
      return
    }
    if(!/^(?:\[ModifiedContent\]y)*\[GeometryReader\]y/.test(key) || !key.includes('[NavigationStack]'))return
    const reader=this.ptr(output),context=this.ptr(output+8)
    const code=this.image.sections.get('__text')
    if(!code || reader<code.addr || reader>=code.addr+code.size || reader%4)return
    const parent=this.splitLayout,layout=[]
    this.splitLayout=layout
    try {
      // Preserve the body's modifier fields in output while evaluating the
      // geometry closure. Its ABI passes the GeometryProxy indirectly.
      const result=this.geometryBuffer??=this.alloc(this.clearBuffer.length)
      this.write(result,this.clearBuffer)
      this.call(reader,{0:this.alloc(64),8:result,20:context,21:0})
    } finally {this.splitLayout=parent}
    // A collapsed sidebar is absent from its builder. The remaining
    // path-bound stack still owns its geometry and environment modifiers.
    const offset=detailFirst(layout)?1:0
    if(layout.length<2&&!offset)return
    const {width=393,left=0,right=0}=this.options?.display||{}
    // An inner fixed frame can stay mounted behind an outer maxWidth: 0.
    // Its geometry reader still sees the content width, while the other
    // columns receive all of the screen space released by the outer frame.
    let room=width-left-right
    const flexible=[]
    for(const pane of layout) {
      if(pane.width===undefined)flexible.push(pane)
      else {
        pane.visible=Math.min(pane.width,pane.maxWidth??Infinity)
        room-=pane.visible
      }
    }
    flexible.sort((a,b)=>(a.maxWidth??Infinity)-(b.maxWidth??Infinity))
    for(const [i,pane] of flexible.entries()) {
      pane.visible=Math.min(pane.maxWidth??Infinity,Math.max(0,room/(flexible.length-i)))
      room-=pane.visible
    }
    // A child can trigger another render on its own, for instance after its
    // task loads records. Keep its sibling roots alive during that refresh.
    for(const [index,pane] of layout.entries()) {
      if(index+offset>=columns.length)break
      const proposed=pane.width??pane.visible
      if(pane.measurement)this.measureGeometry(pane.measurement,proposed)
      for(const root of pane.roots) {
        if(layout.environmentValues||pane.environmentValues)
          root.environmentValues=new Map([...(layout.environmentValues||[]),...(pane.environmentValues||[])])
        root.column=columns[index+offset]
        root.columnEnd=this.views.length
        if(this.options?.display||pane.width!==undefined)root.columnWidth=pane.visible
        if(this.options?.display)root.proposedWidth=proposed
      }
    }
  }
  captureColumn(target,value,start,hasPath=false) {
    if(!this.splitLayout)return
    const ref=this.typeAt(target)?.typeref
    if(start===this.views.length && ref?.key.startsWith('[ModifiedContent]y[')) {
      // ModifiedContent stores its content inline at offset zero.
      const part=ref.parts.find(p=>p.name!=='ModifiedContent')
      const type=this.descriptors.get(part?.ref)
      if(type && !(type.flags&0x80) && this.conformances.get(type.desc)?.has(viewProtocol))
        this.captureView(this.resolveType(type),value)
    }
    const pane={roots:this.views.slice(start),hasPath}
    if(ref)this.captureEnvironment(target,value,pane)
    this.splitLayout.push(pane)
  }
  columnWidth(width,maximum=false) {
    const pane=this.splitLayout?.at(-1)
    if(!pane||pane.measurement||!Number.isFinite(width)||width<0)return
    if(maximum)pane.maxWidth=Math.min(pane.maxWidth??Infinity,width)
    else if(width===0)pane.width=0
    else if(width>1)pane.width??=width
  }
  // A conditional may choose a concrete first child while the other branch
  // wraps several custom views inside a navigation container. Its tag indexes
  // branches, not the flattened list of all child View conformances.
  captureSplitPayload(value,ref,tag) {
    const first=ref.parts[1]
    if(tag!==0 || !first || !/^\[Storage\]y\[\w+\]\[Navigation(?:Stack|SplitView)\]y/.test(ref.key))return false
    if(!this.conformances.get(first.ref)?.has(viewProtocol))return false
    const type=this.descriptors.get(first.ref)
    if(!type || (type.flags&0x80))return false
    if(this.views.some(view=>view.type.desc===first.ref))return true
    return this.captureView(this.resolveType(type),value)
  }
}
