import { Toolbar } from './toolbar.mjs'

const viewProtocol='_$s7SwiftUI4ViewMp'

// Optimized SwiftUI stacks can initialize a GeometryReader closure and its
// preceding child inline. Give each value its own slot before the guest fills
// in the tuple, including the layout header used by _VariadicView.Tree.
export class Readers extends Toolbar {
  // A generic view with an (Int) -> Content builder stores its closure,
  // binding and state inline. Recover the field offsets from the descriptor
  // before the caller initializes them. Only specialize layouts we can
  // account for in full. Other generic views retain their existing metadata.
  specializeReader(meta,entry,ref) {
    const type=this.descriptors.get(ref.parts[0]?.ref)
    if(!type||type.kind!==17||!(type.flags&0x80)||!this.conformances.get(type.desc)?.has(viewProtocol))return
    const properties=this.fields(type).map(f=>({address:f.type,key:this.typeName(f.type).key}))
    if(!properties.some(f=>f.key==='xSic'))return
    const fields=[]
    for(const {address,key} of properties) {
      if(key==='xSic')fields.push({size:16,mask:7})
      else if(key==='[Binding]ySiSgG')fields.push({size:25,mask:7})
      else if(/^(Si|SS|Sd|Sb|\[LazyState\]y\[CGFloat\]G)$/.test(key)) {
        const field=this.lookup(address)
        fields.push({size:this.sizeOf(field),mask:this.byte(this.ptr(field-8)+80)})
      } else return
    }
    const {size,offsets}=this.oil.layout(fields,false)
    const key=ref.key.slice(('['+type.name+']y').length,-1)
    const argument=this.frameworkType(ref.parts[1].name+'<'+key+'>',0,512)
    this.typesByAddress.get(argument).typeref??={key,parts:ref.parts.slice(1)}
    Object.assign(entry,{...type,meta,size,key:entry.key,readerParameter:argument})
    this.makeVWT(size,this.ptr(meta-8))
    this.put(meta+16,argument,0)
    this.put32(meta+type.offsets,...offsets)
    this.readerSpecializations??=new Map()
    this.readerSpecializations.set(type.desc+'/'+argument,meta)
  }
  lookup(p,n) {
    const meta=super.lookup(p,n)
    const entry=this.typesByAddress.get(meta),ref=entry?.typeref
    if(!ref||entry.readerLayout||entry.paddedView)return meta
    const key=ref.key
    // A custom view padded twice may be constructed entirely in-place.
    // Both modifiers have a one-byte edge mask and optional EdgeInsets.
    if(/^\[ModifiedContent\]yAAy\[\w+\]\[_PaddingLayout\]GA[A-Z]G$/.test(key)) {
      const type=this.descriptors.get(ref.parts[1]?.ref)
      if(type&&!(type.flags&0x80)&&this.conformances.get(type.desc)?.has(viewProtocol)) {
        const target=this.resolveType(type)
        const layout=this.oil.layout([this.sizeOf(target),41,41].map(size=>({size,mask:7})),false)
        entry.size=layout.size
        this.makeVWT(layout.size,this.ptr(meta-8))
        this.put32(meta+36,layout.offsets[2])
        entry.paddedView=target
      }
      return meta
    }
    if(!entry.readerParameter&&key.startsWith('['+entry.name+']y[_ConditionalContent]y'))
      this.specializeReader(meta,entry,ref)
    const match=key.match(/G(?:Sg)?_\[(\w+)\]\[GeometryReader\]y/)
    if(!match)return meta
    const stack=key.match(/^(\[ModifiedContent\]y)?(?:\[[VH]Stack\]y|\[Tree\]y_\[_[VH]StackLayout\])\[TupleContent\]y/)
    if(!stack&&!key.endsWith('t'))return meta
    const index=ref.parts.findIndex((p,i)=>p.name===match[1]&&ref.parts[i+1]?.name==='GeometryReader')
    const child=this.descriptors.get(ref.parts[index]?.ref)
    if(!child||child.flags&0x80||!this.conformances.get(child.desc)?.has(viewProtocol))return meta
    const target=this.resolveType(child)
    const header=stack?24:0,modified=!!stack?.[1]
    const layout=this.oil.layout([header,512,this.sizeOf(target),16,modified?128:0].map(size=>({size,mask:7})),false)
    entry.size=layout.size
    this.makeVWT(layout.size,this.ptr(meta-8))
    const [,prefix,offset,reader,modifier]=layout.offsets
    if(modified)this.put32(meta+36,modifier)
    else if(stack)this.put32(meta+44,prefix)
    else {this.put32(meta+48,offset);this.put32(meta+64,reader)}
    entry.readerLayout={target,offset,reader,scroll:ref.parts[index+2]?.name==='ScrollViewReader'}
    return meta
  }

  value(op) {
    if(this.page&&(op==='copy'||op==='take')) {
      const target=this.typesByAddress.get(this.x(2))?.paddedView
      if(target&&!this.views.some((v,i)=>i>=(this.payloadStart??0)&&v.meta===target&&v.parent===this.activeView))
        this.captureView(target,this.x(1))
    }
    return super.value(op)
  }

  invokeReader(source,scroll=false) {
    const reader=this.ptr(source),context=this.ptr(source+8)
    const code=this.image.sections.get('__text')
    if(!code||reader<code.addr||reader>=code.addr+code.size||reader%4)return
    const result=this.resultBuffer()
    this.call(reader,{0:this.alloc(64),8:result,20:context,21:0})
    if(scroll)this.invokeReader(result)
  }

  payload(value,meta,tag) {
    // A nested true branch can repeat one view using a substitution. Its
    // sibling is a specialized view whose generic argument contains more
    // child views. Select the actual sibling before walking its children.
    if(tag===1&&this.readerSpecializations?.size) {
      const ref=this.typesByAddress.get(meta)?.typeref
      const match=ref?.key.match(/^\[Storage\]y\[_ConditionalContent\]y[A-Z]+y\[\w+\][A-Z]+G\[(\w+)\]y/)
      if(match) {
        const index=ref.parts.findIndex(part=>part.name===match[1])
        const descriptor=ref.parts[index]?.ref
        const candidates=[...this.readerSpecializations.values()].filter(m=>this.typeAt(m).desc===descriptor)
        const target=this.readerTarget(candidates,ref.parts.slice(index+1))
        if(target)return this.captureView(target,value)
      }
    }
    return super.payload(value,meta,tag)
  }

  readerTarget(candidates,parts) {
    if(candidates.length===1)return candidates[0]
    // Multiple specializations of a reader may have the same type descriptor
    // but different row bodies. Swift's nested substitution letters depend on
    // the enclosing type. Compare actual child descriptor references instead.
    const known=new Set(parts.map(p=>p.ref).filter(ref=>this.descriptors.has(ref)))
    const rows=candidates.map(meta=>{
      const nested=this.typeAt(meta).typeref?.parts?.slice(1)||[]
      return {meta,refs:new Set(nested.map(p=>p.ref).filter(ref=>this.descriptors.has(ref)))}
    })
    const distinct=rows.filter(row=>[...row.refs].some(id=>known.has(id)&&
      rows.every(other=>row===other||!other.refs.has(id))))
    if(distinct.length===1)return distinct[0].meta
  }

  captureInlineInsets(meta,source) {
    super.captureInlineInsets(meta,source)
    const layout=this.typesByAddress.get(meta)?.readerLayout
    if(!layout)return
    if(this.captureView(layout.target,source+layout.offset)) {
      const item=this.views.at(-1)
      item.placement='header'
      this.invokeReader(source+layout.reader,layout.scroll)
    }
  }

  renderSplit(view,output) {
    const desc=this.conformances.get(view.type.desc)?.get(viewProtocol)
    const body=this.tables.get(desc)?.requirements.get('_$s4Body7SwiftUI4ViewPTl')
    const refs=this.image.sections.get('__swift5_typeref')
    if(body&1&&refs&&body>refs.addr&&body<refs.addr+refs.size) {
      const {key}=this.typeName(body-1)
      if(/^(?:\[ModifiedContent\]y(?:[A-Z]+y)*)?\[ScrollViewReader\]y/.test(key))
        return this.invokeReader(output)
    }
    return super.renderSplit(view,output)
  }

  dispatch(name) {
    switch(name) {
      case '_swift_getGenericMetadata':{
        const meta=this.readerSpecializations?.get(this.x(2)+'/'+this.ptr(this.x(1)))
        if(meta)return this.ret(meta,0)
        break
      }
      case '_$s7SwiftUI23_GeometryActionModifierV5value6actionACyxGxAA0C5ProxyVc_yxctcfC':{
        const geometry={name:'geometry',type:this.x(4),transform:this.x(0),context:this.x(1),action:this.x(2),write:this.x(3)}
        this.modifiers.push(geometry)
        return this.put(this.x(8),geometry.transform,geometry.context,geometry.action,geometry.write)
      }
      case '_$s7SwiftUI4ViewPAAE11environmentyQrs15WritableKeyPathCyAA17EnvironmentValuesVqd__G_qd__tlF':
      case '_$s7SwiftUI4ViewPAAE2idyQrqd__SHRd__lF':
      case '_$s7SwiftUI4ViewPAAE7paddingyQrAA4EdgeO3SetV_12CoreGraphics7CGFloatVSgtF':
      case '_$s7SwiftUI4ViewPAAE5frame8minWidth05idealF003maxF00E6Height0gI00hI09alignmentQr12CoreGraphics7CGFloatVSg_A5oA9AlignmentVtF':
        // Preserve the opaque view handle after its result builder ran.
        return this.copy(this.x(8),this.x(20),16)
      case '_$s7SwiftUI23CoordinateSpaceProtocolPA2A05NamedcD0VRszrlE5namedyAEqd__SHRd__lFZ':
        return this.put(this.x(8),this.x(1)===this.frameworkType('SS')?this.object('CoordinateSpace',this.strAt(this.x(0))):this.x(0))
      case '_$s7SwiftUI4ViewPAAE15coordinateSpaceyQrAA015NamedCoordinateE0VF':
        this.page.coordinateSpace=this.property(this.ptr(this.x(0)))
        return this.put(this.x(8),this.ptr(this.x(20)))
      case '_$s7SwiftUI16ScrollViewReaderV7contentACyxGxAA0cD5ProxyVc_tcfC':
        return this.put(this.x(8),this.x(0),this.x(1))
      case '_$s7SwiftUI15ScrollViewProxyV8scrollTo_6anchoryx_AA9UnitPointVSgtSHRzlF':
        this.info('scroll.target',{id:this.byte(this.x(0))})
        return
    }
    return super.dispatch(name)
  }
}
