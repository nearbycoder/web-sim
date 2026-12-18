import { Split } from './split.mjs'

export const textSizes={largeTitle:34,title:28,title2:22,title3:20,headline:17,body:17,callout:16,subheadline:15,footnote:13,caption:12,caption2:11}

export class Sheets extends Split {
  sheets=[]
  get activeSheet(){return this.sheets.at(-1)}
  get presentedDestination(){
    return this.modifiers.findLast(m=>m.name==='presented'&&m.level===this.sheets.length)
  }
  get directDestination() {
    const root=this.views?.[this.activeSheet?.start??0]
    return root?.presenter&&root
  }

  // NavigationLink(destination:label:) supplies a concrete destination,
  // not a value in a bound NavigationPath. Retain its presenting root and
  // replace only the content of the active presentation.
  pushDirect({direct,value}) {
    const first=this.activeSheet?.start??0,presenter=this.views[first]
    if(!presenter||!this.captureView(direct,value))
      throw new Error('Unsupported navigation destination '+this.describe(direct))
    const view=this.views.pop()
    view.presenter=presenter
    this.replaceDirect(view)
  }
  replaceDirect(view) {
    const first=this.activeSheet?.start??0
    // An adaptive layout can move this root while its child is visible.
    // Restore the current offsets so a Back never retires sibling controls.
    view.actionStart=this.views[first].actionStart
    view.modifierStart=this.views[first].modifierStart
    // A sheet's root has no queued siblings. Its old breadth-first end
    // index may now fall before the root after a compact-to-split change.
    if(this.activeSheet)view.pendingEnd=first+1
    this.views[first]=view
    if(this.activeSheet)this.activeSheet.direct=view.presenter?view:undefined
    this.dirty=true
    this.dirtyFrom=first
  }

  hasPresentedItem(item,meta) {
    if(!item)return false
    const getTag=this.ptr(this.ptr(meta-8)+48)
    if(getTag!==this.handlers[6])return !(this.call(getTag,{0:item,1:1,2:meta})[0]&1n)
    const {size,extra,offset,type,bool,ref}=this.optionalLayout(meta)
    if(!extra)return !this.byte(item+size)
    if(bool)return this.byte(item+offset)<2
    if(ref) {
      const string=['String','SS'].includes(this.describe(type))
      return !!this.word(item+offset+(string?8:0))
    }
    const witness=this.ptr(this.ptr(type-8)+48)
    return !(this.call(witness,{0:item+offset,1:1,2:type})[0]&1n)
  }

  // The Bool overload passes its binding in registers. The item overload
  // passes Binding<Item?> indirectly, with the optional after two words.
  registerSheet(item) {
    const binding=item?this.ptr(this.x(0)+8):this.x(1)
    const sheet={name:'sheet',binding,owner:this.activeView,level:this.sheets.length,
      dismiss:this.x(item?1:3),content:this.x(item?3:5),
      target:item?this.x(7):this.ptr(this.x('SP'))}
    if(item) {
      const meta=this.x(6),source=this.x(0)+16
      sheet.itemType=meta
      sheet.shown=this.hasPresentedItem(source,meta)
      if(sheet.shown) {
        const size=this.sizeOf(meta)
        sheet.item=this.alloc(Math.max(size,16))
        this.copy(sheet.item,source,size)
      }
    }else sheet.shown=!!(this.x(2)&1)
    if(sheet.shown) {
      sheet.context=this.savedContext(this.x(item?4:6))
      if(sheet.dismiss)sheet.dismissContext=this.savedContext(this.x(item?2:4))
    }
    this.modifiers.push(sheet)
  }

  sameSheet(a,b) {
    if(!a||!b||a.content!==b.content||a.itemType!==b.itemType)return false
    if(!a.itemType||a.item===b.item)return true
    const size=this.sizeOf(a.itemType)
    const left=this.read(a.item,size),right=this.read(b.item,size)
    return left.every((byte,i)=>byte===right[i])
  }
  // An observation change may rebuild the presenter while the sheet is
  // still visible. Restore the state of unique children of that exact
  // presentation. Never share state between repeated rows or different
  // item payloads. Outside a sheet, only its own binding can be restored.
  rememberSheetViews(start) {
    if(!this.sheets.length)return
    const levels=this.sheets.map(()=>new Map())
    for(let i=start;i<this.views.length;i++) {
      const depth=this.sheets.findLastIndex(s=>s.start<=i)
      if(depth<0)continue
      const item=this.views[i],level=levels[depth]
      level.set(item.meta,level.has(item.meta)?null:item)
    }
    this.sheetRedraw={levels,sheets:this.sheets.slice(),owner:this.views[this.sheets[0].owner]}
  }
  retainedSheetView(view) {
    const redraw=this.sheetRedraw
    if(!redraw)return
    if(!this.sheets.length) {
      if(view.meta===redraw.owner?.meta)return redraw.owner
      return
    }
    const level=redraw.levels[this.sheets.length-1]
    const previous=level?.get(view.meta)
    if(!previous||!this.sheets.every((s,i)=>this.sameSheet(s,redraw.sheets[i])))return
    level.delete(view.meta)
    return previous
  }

  // A child can invalidate its own body without rebuilding the presenter.
  // Retain those parent sheets, but let rebuilt presenters choose again.
  beginSheets(start) {
    const depth=start?this.sheets.findLastIndex(sheet=>sheet.start<=start)+1:0
    const replaced=this.sheets.splice(depth)
    // A partial redraw can discard a sheet without rebuilding the
    // NavigationStack that presented it. Restore that stack for Back.
    if(start&&replaced.length)this.navigation=replaced[0].parentNavigation
    return replaced
  }
  renderSheets(start,replaced) {
    const active=this.activeSheet
    if(active) {
      for(let i=start;i<this.tree.length;i++) {
        const page=this.tree[i]
        page.sheet=this.sheets.length
        if(active.direct)page.direct=true
        if(active.detents?.length)page.detents=active.detents
        if(active.dismissDisabled)page.dismissDisabled=true
      }
    }
    const depth=this.sheets.length
    const sheet=this.modifiers.findLast(m=>m.name==='sheet'&&m.shown&&m.level===depth)
    if(sheet)this.presentSheet(sheet)
    let kept=0
    while(kept<replaced.length&&this.sameSheet(replaced[kept],this.sheets[depth+kept]))kept++
    for(let i=replaced.length-1;i>=kept;i--) {
      const old=replaced[i]
      if(old.dismiss)this.call(old.dismiss,{20:old.dismissContext,21:0})
    }
  }
  presentSheet(sheet) {
    if(this.sheets.length>=8)throw new Error('Sheet nesting limit reached')
    const first=this.views.length
    const page={type:'Sheet',sheet:this.sheets.length+1,elements:[]}
    const old=this.sheetRedraw?.sheets[this.sheets.length]
    const direct=old?.direct&&this.sameSheet(sheet,old)?old.direct:undefined
    this.sheets.push({...sheet,start:first,actionStart:this.actions.size,parentNavigation:this.navigation,direct})
    this.navigation=undefined
    if(direct) {
      this.views.push(direct)
      return this.render(first)
    }
    this.page=page
    const result=this.resultBuffer()
    this.call(sheet.content,{0:sheet.item||0,8:result,20:sheet.context,21:0})
    if(this.views.length===first) {
      // A single if-let in a result builder returns Optional<V> inline.
      // Use the original value witness before interpreting its payload.
      let target=sheet.target
      const ref=this.typeAt(target)?.typeref
      if(ref?.key.match(/^\[\w+\]Sg$/)){
        const child=this.descriptors.get(ref.parts[0].ref)
        if(child&&!(child.flags&0x80)&&this.conformances.get(child.desc)?.has('_$s7SwiftUI4ViewMp')){
          const metadata=this.resolveType(child)
          if(this.hasPresentedItem(result,metadata))target=metadata
        }
      }
      this.captureView(target,result)
    }
    if(first===this.views.length) {
      const active=this.activeSheet
      if(active.detents?.length)page.detents=active.detents
      if(active.dismissDisabled)page.dismissDisabled=true
      this.tree.push(page)
    }
    else {
      this.render(first)
      if(page.elements.length)this.tree[first].elements.unshift(...page.elements)
    }
  }

  dismissTop() {
    if(this.directDestination)return this.replaceDirect(this.directDestination.presenter)
    const dest=this.presentedDestination
    if(dest) {
      const flag=this.alloc(1)
      this.put8(flag,0)
      this.setBinding(dest.binding,flag,1)
      this.dirty=true
      this.dirtyFrom=dest.owner
    } else if(this.navigation?.count)this.changePath()
    else if(this.activeSheet)this.dismissSheet()
  }

  dismissSheet() {
    const sheet=this.activeSheet
    if(!sheet)return
    const meta=sheet.itemType,layout=meta&&this.optionalLayout(meta)
    const size=layout?layout.size+(layout.extra?0:1):1
    const nil=this.alloc(Math.max(size,16))
    // A concrete guest witness can encode nil in a nested resilient
    // field even when its outer metadata reports no extra inhabitants.
    const store=meta&&this.ptr(this.ptr(meta-8)+56)
    if(store&&store!==this.handlers[7])this.call(store,{0:nil,1:1,2:1,3:meta})
    else if(layout)this.writeOptional(layout,nil)
    else this.put8(nil,0)
    const state=this.states.get(sheet.binding)
    this.setBinding(sheet.binding,nil,state?.type?Math.min(size,this.sizeOf(state.type)):size)
    // A toolbar action can update child state after dismissing the sheet.
    // The next pass must include the presenter even if a later write names
    // a more deeply nested view.
    sheet.dismissed=true
    this.dirty=true
    this.dirtyFrom=sheet.owner
  }

  // LabeledContent passes its label and value as separate views. Keep the
  // native pair intact while exposing their relation to layout and inspection.
  labeledContent(label,value) {
    const term=this.property(label),definition=this.property(value)
    if(term?.kind==='text'&&definition?.kind==='text') {
      term.role='term'
      definition.role='definition'
    }
    return this.put(this.x(8),label,value)
  }

  sectionStarts=new WeakMap()
  finishSection() {
    const page=this.page
    if(!page||!this.activeSheet)return
    const nodes=page.elements,start=this.sectionStarts.get(page)||0
    this.sectionStarts.set(page,nodes.length)
    // Section.create receives its content first and header/footer last.
    // EmptyView has no payload, so its address must not be dereferenced.
    const mark=(address,meta,role)=>{
      const type=this.typesByAddress.get(meta)
      if(!type||type.name==='EmptyView'||!address)return
      const node=this.property(this.ptr(address))
      const index=nodes.indexOf(node,start)
      if(index<0||node?.kind!=='text')return
      node.role=role
      if(role==='heading')nodes.splice(start,0,...nodes.splice(index,1))
    }
    mark(this.x(4),this.x(6),'heading')
    mark(this.x(5),this.ptr(this.x('SP')),'note')
  }

  presentationDetents(set) {
    const slots=2**this.byte(set+32),keys=this.ptr(set+48)
    if(slots>65536)throw new Error('Invalid presentation detents')
    const stride=this.ptr(this.ptr(this.frameworkType('PresentationDetent')-8)+72)
    const values=[]
    for(let i=0;i<slots;i++) {
      if(!(this.byte(set+56+(i>>3))&(1<<(i&7))))continue
      const value=this.ptr(keys+i*stride)
      if(value===1||value===2)values.push(value===1?'medium':'large')
    }
    return values
  }

  dispatch(name) {
    const style=name.startsWith('_$s7SwiftUI4FontV')&&name.match(/V\d+(\w+)ACvgZ$/)?.[1]
    if(style&&Object.hasOwn(textSizes,style))
      return this.ret(this.object('Font',{family:style==='headline'?'system-SemiBold':'system',size:textSizes[style]}))
    switch(name){
      case '_$s7SwiftUI5ColorV8gradientAA11AnyGradientVvg':
        return this.ret(this.object('AnyGradient',{color:this.property(this.x(0))}))
      case '_$s7SwiftUI8GradientV4StopV5color8locationAeA5ColorV_12CoreGraphics7CGFloatVtcfC':
        return this.ret(this.reg(0),this.reg('D0'))
      case '_$s7SwiftUI8GradientV5stopsACSayAC4StopVG_tcfC':
        return this.ret(this.reg(0))
      case '_$s7SwiftUI8GradientV6colorsACSayAA5ColorVG_tcfC':{
        const colors=this.x(0),count=this.ptr(colors+16)
        if(count>65536)throw new Error('Invalid SwiftUI gradient')
        const stops=this.alloc(32+16*count)
        this.put(stops,this.ptr(colors),3,count,count*2+1)
        const stopsData=new Uint8Array(count*16),view=new DataView(stopsData.buffer)
        for(let i=0;i<count;i++) {
          view.setBigUint64(16*i,this.word(colors+32+8*i),true)
          view.setFloat64(16*i+8,i/Math.max(1,count-1),true)
        }
        this.write(stops+32,stopsData)
        return this.ret(stops)
      }
      case '_$s7SwiftUI14LinearGradientV8gradient10startPoint03endG0AcA0D0V_AA04UnitG0VAJtcfC':
        return this.put(this.x(8),this.reg(0),this.reg('D0'),this.reg('D1'),this.reg('D2'),this.reg('D3'))
      case '_$s7SwiftUI10TextEditorV4textAcA7BindingVySSG_tcfC':{
        const ref=this.field('field',this.x(1),'',this.str(2))
        this.property(ref).multiline=true
        return this.put(this.x(8),ref)
      }
      case '_$s7SwiftUI6ToggleVA2A4TextVRszrlE_4isOnACyAEGAA18LocalizedStringKeyV_AA7BindingVySbGtcfC':{
        const action=this.actions.size+1,selected=!!(this.x(6)&1)
        this.actions.set(action,{binding:this.x(5),toggle:selected})
        return this.put(this.x(8),this.element('toggle',{action,selected,text:this.str()}))
      }
      case '_$s7SwiftUI14LabeledContentVA2A4TextVRszAERs_rlE_5valueACyA2EGAA18LocalizedStringKeyV_qd__tcSyRd__lufC':{
        const label=this.element('text',{text:this.str()})
        const value=this.element('text',{text:this.strAt(this.x(4))})
        return this.labeledContent(label,value)
      }
      case '_$s7SwiftUI14LabeledContentVA2A4TextVRszAA4ViewR_rlE_7contentACyAEq_GAA18LocalizedStringKeyV_q_yXEtcfC':
      case '_$s7SwiftUI14LabeledContentVA2A4TextVRszAA4ViewR_rlE_7contentACyAEq_Gqd___q_yXEtcSyRd__lufC':{
        const cursor=name.includes('LocalizedStringKey')?4:1
        const label=this.element('text',{text:cursor===4?this.str():this.strAt(this.x(0))})
        const value=this.resultBuffer()
        this.call(this.x(cursor),{8:value,20:this.x(cursor+1),21:0})
        return this.labeledContent(label,this.ptr(value))
      }
      case '_$s7SwiftUI14LabeledContentVA2A4ViewRzAaDR_rlE7content5labelACyxq_Gq_yXE_xyXEtcfC':{
        const value=this.resultBuffer()
        this.call(this.x(2),{8:value,20:this.x(3),21:0})
        const label=this.ptr(value)
        this.call(this.x(0),{8:value,20:this.x(1),21:0})
        return this.labeledContent(label,this.ptr(value))
      }
      case '_$ss9OptionSetP8rawValuex03RawD0Qz_tcfCTj':
        if(this.typeAt(this.x(1))?.name==='PinnedScrollableViews')
          return this.copy(this.x(8),this.x(0),4)
        break
      case '_$s7SwiftUI22HierarchicalShapeStyleV7primaryACvgZ':return this.ret(0)
      case '_$s7SwiftUI22HierarchicalShapeStyleV9secondaryACvgZ':return this.ret(1)
      case '_$s7SwiftUI14TintShapeStyleVACycfC':return this.put8(this.x(8),1)
      case '_$s7SwiftUI27TextInputAutocapitalizationV5neverACvgZ':
        return this.put8(this.x(8),0)
      case '_$s7SwiftUI4ViewPAAE12keyboardTypeyQrSo010UIKeyboardE0VF':
      case '_$s7SwiftUI4ViewPAAE21disableAutocorrectionyQrSbSgF':{
        const field=this.page?.elements.at(-1)
        if(field?.kind==='field'||field?.kind==='secure'||field?.kind==='search') {
          if(name.includes('keyboardType'))field.keyboardType=this.x(0)
          else if(this.x(0)<2)field.autocorrect=!this.x(0)
        }
        return this.copy(this.x(8),this.x(20),8)
      }
      case '_$s7SwiftUI7SectionV6create10isExpanded7content6header6footerACyxq_q0_GAA7BindingVySbGSg_q_xq0_tFZ':
        this.finishSection()
        return this.put(this.x(8),this.reg(3),this.reg(4),this.reg(5))
      case '_$s7SwiftUI4FormV7contentACyxGxyXE_tcfC':{
        const result=this.resultBuffer()
        this.page.collection='form'
        this.call(this.x(0),{8:result,20:this.x(1),21:0})
        this.captureView(this.x(2),result)
        return this.put(this.x(8),result)
      }
      case '_$s7SwiftUI30PresentationContentInteractionV7scrollsACvgZ':
        return this.put8(this.x(8),1)
      case '_$s7SwiftUI4ViewPAAE30presentationContentInteractionyQrAA012PresentationeF0VF':
        if(this.activeSheet)this.activeSheet.scrolls=!!this.byte(this.x(0))
        return this.put(this.x(8),this.x(20))
      case '_$s7SwiftUI18PresentationDetentV5largeACvgZ':
      case '_$s7SwiftUI18PresentationDetentV6mediumACvgZ':
        return this.put(this.x(8),name.includes('medium')?1:2)
      case '_$s7SwiftUI4ViewPAAE19presentationDetents_9selectionQrShyAA18PresentationDetentVG_AA7BindingVyAGGtF':
      case '_$s7SwiftUI4ViewPAAE19presentationDetentsyQrShyAA18PresentationDetentVGF':
        if(this.activeSheet)this.activeSheet.detents=this.presentationDetents(this.x(0))
        this.captureView(this.x(name.includes('9selection')?2:1),this.x(20))
        return this.put(this.x(8),this.x(20))
      case '_$s7SwiftUI4ViewPAAE26interactiveDismissDisabledyQrSbF':
        if(this.activeSheet)this.activeSheet.dismissDisabled=!!(this.x(0)&1)
        return this.put(this.x(8),this.x(20))
      case '_$s7SwiftUI4ViewPAAE22presentationBackgroundyQrqd__AA10ShapeStyleRd__lF':
        return this.put(this.x(8),this.x(20),this.x(0))
      case '_$s7SwiftUI4ViewPAAE21navigationDestination11isPresented11destinationQrAA7BindingVySbG_qd__yXEtAaBRd__lF':{
        const shown=!!(this.x(2)&1)
        if(shown) {
          this.modifiers.push({name:'presented',binding:this.x(1),owner:this.activeView,level:this.sheets.length})
          const result=this.resultBuffer()
          this.call(this.x(3),{8:result,20:this.x(4),21:0})
          this.captureView(this.x(6),result)
        }else this.captureView(this.x(5),this.x(20))
        return this.put(this.x(8),this.x(20))
      }
      case '_$s7SwiftUI13DismissActionV14callAsFunctionyyF':
        if(this.activeSheet&&!this.directDestination&&this.x(20)&&this.ptr(this.x(20))===this.sheets.length)
          return this.dismissSheet()
        return this.dismissTop()
      case '_$s7SwiftUI17EnvironmentValuesV7dismissAA13DismissActionVvg':
        return this.put(this.x(8),this.sheets.length)
    }
    return super.dispatch(name)
  }
}
