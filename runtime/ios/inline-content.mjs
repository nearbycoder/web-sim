import { Activity } from './activity.mjs'

// A result builder can write the members of a stack's TupleContent in place.
// No SwiftUI initializer is called for an inline custom View. The guest uses
// offsets supplied by three different metadata accessors to build this value.
export class InlineContent extends Activity {
  lookup(p,n) {
    const meta=super.lookup(p,n)
    const entry=this.typesByAddress.get(meta),ref=entry?.typeref
    if(!ref||entry.inlineTail||entry.inlineHead||entry.appearanceOffset!==undefined)return meta
    // A concrete view followed by an inline appearance modifier stores the
    // view first, then two optional callbacks. The view can itself be the
    // payload of one branch of _ConditionalContent.
    if(/^\[ModifiedContent\]y\[\w+\]\[_AppearanceActionModifier\]G$/.test(ref.key)) {
      const type=this.descriptors.get(ref.parts[1].ref)
      if(type&&!(type.flags&0x80)&&this.conformances.get(type.desc)?.has('_$s7SwiftUI4ViewMp')) {
        const layout=this.oil.layout([this.sizeOf(this.resolveType(type)),32].map(size=>({size,mask:7})),false)
        entry.appearanceOffset=layout.offsets[1]
        this.put32(meta+36,entry.appearanceOffset)
        entry.size=layout.size
        this.makeVWT(entry.size,this.ptr(meta-8))
      }
      return meta
    }
    if(ref.key.startsWith('[_InsetViewModifier]y')) {
      const tail=ref.key.match(/_\[(\w+)\]QPGG/)
      const child=tail&&ref.parts.findLast(part=>part.name===tail[1])
      if(child)(this.inlineInsets??=new Set()).add(child.ref)
      return meta
    }
    const storage=ref.key.startsWith('[Storage]y')
    const inner=storage?ref.key.slice('[Storage]y'.length):ref.key
    const stack=inner.match(/^(\[ModifiedContent\]y)?(?:\[[VH]Stack\]y|\[Tree\]y_\[_[VH]StackLayout\])\[TupleContent\]y/)
    const key=inner.slice(stack?.[0].length||0)
    // In a stack combining a concrete view with an optional control,
    // Swift writes the tuple, layout and frame through three accessors.
    // Keep these offsets in agreement, including the conditional payload.
    const head=key.match(/^\[(\w+)\]_(?:\[ModifiedContent\]|[A-Z]+)y(?:\[ProgressView\]|\[\]y\[Button\]).+?Sg(t$|QPGG)/)
    if(head&&!!stack===(head[2]==='QPGG')) {
      const child=ref.parts.find(part=>part.name===head[1]),type=this.descriptors.get(child?.ref)
      if(type&&!(type.flags&0x80)&&this.conformances.get(type.desc)?.has('_$s7SwiftUI4ViewMp')) {
        const target=this.resolveType(type),modified=!!stack?.[1]
        const layout=this.oil.layout([stack?24:0,this.sizeOf(target),512,modified?112:0].map(size=>({size,mask:7})),false)
        const [,offset,progress,modifier]=layout.offsets
        entry.inlineHead={target,offset}
        entry.size=layout.size+(storage?1:0)
        this.makeVWT(entry.size,this.ptr(meta-8))
        if(modified)this.put32(meta+36,modifier)
        else if(stack)this.put32(meta+44,offset)
        else this.put32(meta+48,progress)
      }
      return meta
    }
    if(storage)return meta
    const tail=key.match(/^\[_ConditionalContent\]y(?:(?!_\[).)+G(?:Sg)?_\[(\w+)\](t$|QPGG)/)
    if(!tail||!!stack!==(tail[2]==='QPGG'))return meta
    const child=ref.parts.findLast(part=>part.name===tail[1])
    const type=this.descriptors.get(child?.ref)
    if(!type||type.flags&0x80||!this.conformances.get(type.desc)?.has('_$s7SwiftUI4ViewMp'))return meta
    const target=this.resolveType(type)
    const modified=!!stack?.[1]
    // The runtime models a resilient conditional value with 512 bytes.
    // Separate it from the concrete child, layout header and trailing modifier.
    const layout=this.oil.layout([stack?24:0,512,this.sizeOf(target),modified?256:0].map(size=>({size,mask:7})),false)
    const [,header,offset,modifier]=layout.offsets
    entry.size=layout.size
    this.makeVWT(entry.size,this.ptr(meta-8))
    if(modified)this.put32(meta+36,modifier)
    else if(stack)this.put32(meta+44,header)
    else this.put32(meta+48,offset)
    entry.inlineTail={target,offset}
    return meta
  }

  payload(value,meta,tag) {
    const entry=this.typesByAddress.get(meta),key=entry?.typeref?.key
    if(tag===0&&entry?.inlineHead&&key.startsWith('[Storage]y'))
      return this.captureView(entry.inlineHead.target,value+entry.inlineHead.offset)
    const before=this.views.length
    super.payload(value,meta,tag)
    if(before===this.views.length||!key?.includes('[_AppearanceActionModifier]'))return
    const child=this.views.at(-1)
    const wrapper='[ModifiedContent]y['+child.type.name+'][_AppearanceActionModifier]G'
    const modified=this.metadata.get(wrapper),offset=this.typesByAddress.get(modified)?.appearanceOffset
    if(offset===undefined||!(tag===0?key.startsWith('[Storage]y'+wrapper):key.endsWith(wrapper+'_G')))return
    // This appearance belongs to the selected child, not the surrounding
    // picker. Preserve its closures before the guest reuses the stack.
    if(this.appearanceLayouts.get(this.building?.meta)===modified)this.appearanceLayouts.delete(this.building.meta)
    const storage=this.alloc(32)
    this.copy(storage,value+offset,32)
    child.inlineAppearance=storage
  }

  captureInlineTail(meta,source) {
    if(!this.page)return
    const tail=this.typesByAddress.get(meta)?.inlineTail
    if(!tail||this.views.some(view=>view.meta===tail.target&&view.inlineOwner===this.activeView))return
    if(this.captureView(tail.target,source+tail.offset))
      this.views.at(-1).inlineOwner=this.activeView
  }

  captureInlineInsets(meta,source) {
    const wrapper=this.typesByAddress.get(meta)
    if(!wrapper?.inlineView||!wrapper.typeref?.key.includes('[_InsetViewModifier]'))return
    // The guest can also construct an inset without calling safeAreaInset.
    // Its trailing modifier stores regions, optional spacing, edge, alignment.
    const offset=this.u32(meta+36)
    if(offset<this.sizeOf(wrapper.inlineView)||offset+32>wrapper.size)return
    const edge=this.byte(source+offset+17)
    if(edge!==0&&edge!==2)return
    const view=this.views.findLast(view=>view.inlineOwner===this.activeView&&
      this.inlineInsets?.has(view.type.desc)&&wrapper.typeref.parts.some(p=>p.ref===view.type.desc))
    if(view)view.placement??=edge===2?'bottomBar':'topBar'
  }

  // A label can be the first SwiftUI call made on a concrete custom
  // control. Materialize its body before associating the accessibility
  // attributes, otherwise the label would overwrite the previous sibling.
  captureInlineControl(meta,source) {
    if(!this.page||this.building?.meta===meta||!this.captureView(meta,source))return
    const view=this.views.pop(),page=this.page,building=this.building
    try {
      this.inject(view)
      this.building=view
      this.call(view.body,{0:view.meta,8:this.resultBuffer(),20:view.value,21:0})
    } finally {
      this.page=page
      this.building=building
    }
  }

  value(op) {
    if(op==='copy'||op==='take')this.captureInlineTail(this.x(2),this.x(1))
    return super.value(op)
  }

  textField(name) {
    if(!name.includes('6prompt4axis')||!name.includes('AA18LocalizedStringKey'))
      return super.textField(name)
    // The localized title and the Binding<String> occupy x0...x7. The
    // optional Text and the Axis are the next arguments on the stack.
    const stack=this.x('SP'),prompt=this.property(this.ptr(stack))
    if(prompt?.kind==='text'&&this.page?.elements.at(-1)===prompt)this.page.elements.pop()
    super.textField(name)
    const field=this.property(this.ptr(this.x(8)))
    if(prompt?.kind==='text')field.text=prompt.text
    field.multiline=this.byte(stack+32)===1
  }

  tapGesture(count,action,context) {
    const node=this.page?.elements.at(-1)
    if(node&&count===1&&action&&!node.action) {
      node.action=this.actions.size+1
      this.actions.set(node.action,{action,context:this.savedContext(context)})
    }
    return this.put(this.x(8),this.x(20))
  }

  // A Menu builder may construct primitive controls directly or return a
  // concrete View with its own body. Evaluate those views on the transient
  // menu surface without adding pages to the underlying NavigationStack.
  openMenu(action) {
    const page=this.page,building=this.building,first=this.views.length
    const menu=this.page=this.menu={type:'Menu',elements:[]}
    try {
      const output=this.resultBuffer()
      this.call(action.action,{8:output,20:action.context,21:0})
      if(action.content&&this.views.length===first)this.captureView(action.content,output)
      for(let i=first;i<this.views.length;i++) {
        if(i-first>=128)throw new Error('Menu nesting limit reached')
        const view=this.building=this.views[i]
        this.inject(view)
        this.page=view.label?{type:'Label',elements:view.label.children}:menu
        this.call(view.body,{0:view.meta,8:this.resultBuffer(),20:view.value,21:0})
      }
    } finally {
      this.views.length=first
      this.page=page
      this.building=building
    }
  }

  dispatch(name) {
    if(name.startsWith('_$s7SwiftUI4ViewPAAE8onChange2of7initial'))
      this.captureInlineTail(this.x(4),this.x(20))
    if(name==='_$s7SwiftUI7BindingV14projectedValueACyxGvg')
      return this.copy(this.x(8),this.x(20),this.sizeOf(this.x(0)))
    if(name==='_$s7SwiftUI7BindingV12wrappedValuexvs') {
      const id=this.ptr(this.x(20)+8),state=this.states.get(id)
      return this.setBinding(id,this.x(0),state?this.sizeOf(state.type):0)
    }
    if(name==='_$s7SwiftUI7BindingV12wrappedValuexvg') {
      const source=this.x(20),id=this.ptr(source+8)
      const state=this.states.get(id),binding=this.property(id)
      if(state)return this.copy(this.x(8),state.value,this.sizeOf(state.type))
      if(binding?.constant)return this.copy(this.x(8),source+16,binding.size)
      if(binding?.get)
        return this.call(binding.get,{0:binding.root||0,8:this.x(8),20:binding.read||0,21:0})
      // A constant Binding stores a snapshot after its transaction and
      // location. The result buffer holds the wrapped value without padding.
      const meta=this.x(0),info=this.typesByAddress.get(meta)
      const scalar=info?.typeref?.key.match(/^\[Binding\]y(S[bidfuJSs])G$/)?.[1]
      const type=info?.parameter||(scalar&&this.frameworkType(scalar))
      const size=type?this.sizeOf(type):Math.max(0,this.sizeOf(meta)-16)
      return this.copy(this.x(8),source+16,size)
    }
    switch(name) {
      case '_$s7SwiftUI13KeyEquivalentV6returnACvgZ':
        return this.put(this.x(8),...this.pair('\r'))
      case '_$s7SwiftUI14EventModifiersV7commandACvgZ':return this.ret(1<<20)
      case '_$s7SwiftUI14EventModifiersV5shiftACvgZ':return this.ret(1<<17)
      case '_$s7SwiftUI14EventModifiersV6optionACvgZ':return this.ret(1<<19)
      case '_$s7SwiftUI14EventModifiersV8rawValueACSi_tcfC':return this.ret(this.reg(0))
      case '_$s7SwiftUI16KeyboardShortcutV_9modifiersAcA13KeyEquivalentV_AA14EventModifiersVtcfC':
        return this.put(this.x(8),this.object('KeyboardShortcut',{key:this.strAt(this.x(0)),modifiers:this.x(1)}))
      case '_$s7SwiftUI4ViewPAAE16keyboardShortcutyQrAA08KeyboardE0VSgF':{
        const node=this.page?.elements.at(-1),ref=this.objects.get(this.ptr(this.x(0)))
        if(node&&ref?.name==='KeyboardShortcut')node.shortcut=ref.value
        return this.put(this.x(8),this.x(20))
      }
      case '_$s7SwiftUI10TapGestureV5countACSi_tcfC':
        return this.put(this.x(8),this.object('TapGesture',this.x(0)))
      case '_$s7SwiftUI11GestureMaskV3allACvgZ':return this.ret(3)
      case '_$s7SwiftUI7GesturePAAE7onEndedyAA01_eC0VyxGy5ValueQzcF':
        return this.put(this.x(8),this.ptr(this.x(20)),this.x(0),this.x(1))
      case '_$s7SwiftUI4ViewPAAE12onTapGesture5count7performQrSi_yyctF':
        return this.tapGesture(this.x(0),this.x(1),this.x(2))
      case '_$s7SwiftUI4ViewPAAE19simultaneousGesture_9includingQrqd___AA0E4MaskVtAA0E0Rd__lF':
      case '_$s7SwiftUI4ViewPAAE7gesture_9includingQrqd___AA11GestureMaskVtAA0F0Rd__lF':{
        const gesture=this.x(0),recognizer=this.objects.get(this.ptr(gesture))
        if(recognizer?.name!=='TapGesture'||!(this.x(1)&1))return this.put(this.x(8),this.x(20))
        return this.tapGesture(recognizer.value,this.ptr(gesture+8),this.ptr(gesture+16))
      }
    }
    return super.dispatch(name)
  }
}
