import { Pickers } from './pickers.mjs'
import { hex } from './image.mjs'

// SwiftUI primitives bridge to value objects and render instructions. This
// consumes the app's constructor arguments, including Swift small strings,
// rather than using localized resource searches to guess what is visible.
export class Views extends Pickers {
  constructor(uc,bytes,options) {
    super(uc,bytes,options)
    this.colors=[]
    this.actions=new Map()
  }
  element(kind,props={}) {
    const node={kind,...props}
    const ref=this.object(kind,node)
    if (this.page) this.page.elements.push(node)
    this.options.element?.(node,this)
    return ref
  }
  color(css) {
    this.colors.push(css)
    return this.object('Color',css)
  }
  property(p) {return this.objects.get(p)?.value}
  field(kind,binding,text,value) {
    const action=this.actions.size+1
    this.actions.set(action,{binding,input:true})
    return this.element(kind,{action,text,value})
  }
  addOption(node,source) {
    const {selection,binding}=this.page
    if(!node||node.action||!binding?.type)return
    const size=this.sizeOf(binding.type)
    if(size>256)return
    const action=this.actions.size+1
    const item=this.alloc(size)
    this.copy(item,source,size)
    const option=this.read(item,size).slice()
    const current=this.read(selection,size)
    node.selected=option.every((b,i)=>b===current[i])
    this.actions.set(action,binding.id&&this.states.has(binding.id)
      ?{selection:binding.id,size,item}:{action:binding.set,context:binding.write,item})
    node.action=action
  }
  value(op) {
    if(this.page?.type==='Picker'&&(op==='copy'||op==='take')) {
      const ref=this.typeAt(this.x(2))?.typeref
      if(ref?.key.match(/^\[\w+\]y\[Text\]_.+Qo_$/)) {
        // A tagged Text is copied together with its inline tag. The tag
        // may itself be nil, which is a valid selectable optional value.
        const node=this.property(this.ptr(this.x(1)))
        if(this.page.elements.includes(node))this.addOption(node,this.x(1)+32)
      }
    }
    if(this.page?.type==='Picker' && op==='take' && this.typeAt(this.x(2))?.name==='Label') {
      // A tagged label's payload has already been initialized when the
      // guest moves its label into the leading field of ModifiedContent.
      const node=this.property(this.ptr(this.x(1)))
      if(this.page.elements.includes(node))this.addOption(node,this.x(0)+this.sizeOf(this.x(2)))
    }
    return super.value(op)
  }
  setBinding(id,p,size) {
    const state=this.states.get(id)
    const binding=this.property(id)
    if(binding?.constant)return
    if(state) {
      this.copy(state.value,p,size)
      this.invalidateView(state.view)
    } else if(binding?.root) {
      this.call(binding.set,{0:p,1:binding.root,20:0,21:0})
    } else if(binding?.set) {
      this.call(binding.set,{0:p,20:binding.write,21:0})
    } else throw new Error('This binding is read only')
  }
  input(id,text) {
    if(this.picker)return
    if(this.alert&&!this.alert.elements.some(e=>e.action===id))return
    if(this.activeSheet&&id<=this.activeSheet.actionStart)return
    const action=this.actions.get(id)
    if(!action?.input)throw new Error('The selected field is no longer active')
    this.begin()
    const p=this.alloc(16)
    this.put(p,...this.pair(text))
    this.setBinding(action.binding,p,16)
    this.advance()
  }
  get canGoBack() {
    const sheet=this.activeSheet
    return !!(this.picker||this.menu||this.alert||this.navigation?.count||this.presentedDestination||this.directDestination||(sheet&&!sheet.dismissDisabled))
  }
  changePath(route) {
    const nav=this.navigation
    if(!nav || route && nav.dest.route!==route.route)throw new Error('No destination for the selected value')
    const {array,count,stride,meta,binding}=nav
    const size=count+(route?1:-1)
    if(size<0)return
    const next=this.alloc(32+size*stride)
    this.put(next,meta,3,size,size*2+1)
    this.copy(next+32,array+32,Math.min(size,count)*stride)
    if(route)this.copy(next+32+count*stride,route.value,this.sizeOf(route.route))
    const ref=this.alloc(8)
    this.put(ref,next)
    this.setBinding(binding,ref,8)
    this.dirty=true
    this.dirtyFrom=undefined
  }
  back() {
    if(this.picker){this.pickerResult(this.picker.id);return this.advance()}
    if(this.alert)return this.dismissAlert()
    if(this.menu) {this.menu=undefined;return}
    if(!this.canGoBack)return
    this.begin()
    this.dismissTop()
    this.advance()
  }
  pullRefresh() {
    if(this.alert||this.picker)return
    const modifier=this.modifiers.findLast(m=>m.name==='refresh'&&m.level===this.sheets.length)
    if(modifier)this.tasks.push({handle:this.alloc(96),address:this.rel(modifier.desc),size:this.u32(modifier.desc+4),context:modifier.context})
    this.advance()
  }
  activate(id) {
    if(this.picker)return
    if(this.uiKit)return this.activateUIKit(id)
    if(this.alert)return this.dismissAlert(id)
    if(this.activeSheet&&id<=this.activeSheet.actionStart)return
    const action=this.actions.get(id)
    if(!action)throw new Error('The selected control is no longer visible')
    this.begin()
    this.menu=undefined
    if(action.share!==undefined)return this.presentShare(action)
    if(action.copySelection!==undefined)return this.writeClipboard(action.copySelection)
    if(action.selection) {
      this.setBinding(action.selection,action.item,action.size)
      return this.advance()
    }
    if(action.toggle!==undefined) {
      const payload=this.alloc(1)
      this.put8(payload,+!action.toggle)
      this.setBinding(action.binding,payload,1)
      return this.advance()
    }
    if(action.direct) {
      this.pushDirect(action)
      return this.advance()
    }
    if(action.route) {
      this.changePath(action)
      return this.advance()
    }
    if(action.url)return this.options.openURL?.(action.url)
    if(action.menu)return this.openMenu(action)
    this.info('action',{id,callback:hex(action.action)})
    this.call(action.action,{0:action.item||0,8:this.alloc(256),20:action.context,21:0})
    this.advance()
  }
  savedContext(context) {
    // Swift passes nonescaping builders in stack storage. A menu may be
    // opened after that frame returns, so retain the capture and any inline
    // pointers to other local captures, independently of the CPU stack.
    const fp=this.x(29)
    if(context<0x300000000||context>=0x300800000||fp<context)return context
    const length=Math.min(0x8000,fp+16-context)
    const value=this.alloc(length)
    const bytes=this.read(context,length).slice()
    const words=new BigUint64Array(bytes.buffer,0,Math.floor(length/8))
    for(let i=0;i<words.length;i++){
      const target=Number(words[i])
      if(target>=context&&target<context+length)words[i]=BigInt(value+target-context)
    }
    this.write(value,bytes)
    return value
  }
  button(action,context,label,closure,result,meta=0) {
    const index=this.actions.size+1
    this.actions.set(index,{action,context})
    const ref=this.element('button',{action:index,children:[]})
    const button=this.property(ref)
    const page=this.page
    this.page={type:'Label',elements:button.children}
    const output=this.resultBuffer(),before=this.views.length
    this.call(label,{8:output,20:closure,21:0})
    if(meta && this.views.length===before)this.captureView(meta,output)
    for(const child of this.views.slice(before))child.label=button
    this.page=page
    this.put(result,ref,action,context)
  }
  dispatch(name) {
    if(name.startsWith('_$s7SwiftUI')&&name.includes('AccessibilityAttachmentModifier')&&name.endsWith('F')) {
      if(name.startsWith('_$s7SwiftUI4ViewPAAE18accessibilityLabel')&&name.endsWith('AA18LocalizedStringKeyVF'))
        this.captureInlineControl(this.x(4),this.x(20))
      const node=this.page?.elements.at(-1)
      if(node) {
        const key=name.match(/accessibility(Label|Value|Identifier|Hint|Hidden|AddTraits)/)?.[1]
        if(key==='Hidden')node.hidden=!!this.x(0)
        else if(key&&key!=='AddTraits') {
          const prop=({Label:'accessibility',Value:'value',Identifier:'identifier',Hint:'hint'})[key]
          node[prop]=name.includes('SyRd__lF')?this.strAt(this.x(0)):this.str()
        }
      }
      return this.copy(this.x(8),this.x(20),8)
    }
    if(name.startsWith('_$s7SwiftUI13AnyTransitionV') && /(?:FZ?|vgZ)$/.test(name)) {
      const transition={name,parameters:[this.double(0),this.double(1)]}
      return this.ret(this.object('AnyTransition',transition))
    }
    const point=name.match(/^_\$s7SwiftUI9UnitPointV\d+([a-zA-Z]+)ACvgZ$/)
    if(point) {
      this.double(0,/leading/i.test(point[1])?0:/trailing/i.test(point[1])?1:.5)
      return this.double(1,/top/i.test(point[1])?0:/bottom/i.test(point[1])?1:.5)
    }
    const placement=name.match(/^_\$s7SwiftUI\d+(ToolbarTitleDisplayMode|ToolbarPlacement|ToolbarItemPlacement|ToolbarDefaultItemKind|SearchFieldPlacement|SearchToolbarBehavior|ScrollDismissesKeyboardMode|SubmitLabel)V(?:\d+\w+V)?\d+([a-zA-Z]+)(?:AC|AE)vgZ$/)
    if(placement) return this.put(this.x(8),this.object(placement[1],placement[2]))
    const alignment=name.match(/^_\$s7SwiftUI(?:19Horizontal|17Vertical|9)AlignmentV\d+([a-zA-Z]+)ACvgZ$/)
    if(alignment) {
      const h=/leading/i.test(alignment[1])?1:/trailing/i.test(alignment[1])?2:0
      const v=/top/i.test(alignment[1])?1:/bottom/i.test(alignment[1])?2:0
      return name.includes('Vertical')?this.ret(v):this.ret(h,v)
    }
    switch(name) {
      case '_$s7SwiftUI9ShareLinkVAAs5NeverORs_AERs0_rlE4item7subject7message5labelACys15CollectionOfOneVySSGA2Eq1_GSS_AA4TextVSgAPq1_yXEtcALRszrlufC':
      case '_$s7SwiftUI9ShareLinkVAAs5NeverORs_AERs0_rlE4item7subject7message5labelACys15CollectionOfOneVy10Foundation3URLVGA2Eq1_GAN_AA4TextVSgASq1_yXEtcAORszrlufC':{
        const url=name.includes('3URL'),stack=this.x('SP')+(url?8:16)
        const value=url?this.property(this.ptr(this.x(0))):this.str()
        const action=this.actions.size+1
        this.actions.set(action,{share:value,link:url})
        const children=this.alertBuilder(this.ptr(stack),this.ptr(stack+8),0)
        return this.put(this.x(8),this.element('button',{action,children}))
      }
      case '_$s7SwiftUI17ContentTransitionV7opacityACvgZ':return this.put8(this.x(8),1)
      case '_$s7SwiftUI24EnabledTextSelectabilityVACycfC':return this.put8(this.x(8),1)
      case '_$s7SwiftUI4ViewPAAE16onGeometryChange3for2of6actionQrqd__m_qd__AA0E5ProxyVcyqd___qd__tctSQRd__lF':{
        const modifier={name:'geometry',type:this.x(0),transform:this.x(1),context:this.x(2),action:this.x(3),write:this.x(4)}
        this.modifiers.push(modifier)
        this.measureGeometry(modifier)
        return this.put(this.x(8),this.x(20))
      }
      case '_$s7SwiftUI22ContentMarginPlacementV06scrollC0ACvgZ':return this.put8(this.x(8),1)
      case '_$s7SwiftUI25ScrollIndicatorVisibilityV6hiddenACvgZ':return this.put8(this.x(8),0)
      case '_$s7SwiftUI25ScrollIndicatorVisibilityV9automaticACvgZ':return this.put8(this.x(8),1)
      case '_$s7SwiftUI4ViewPAAE14contentMargins__3forQrAA4EdgeO3SetV_12CoreGraphics7CGFloatVSgAA22ContentMarginPlacementVtF':
        this.page.margins={edges:this.x(0),amount:this.double(0)}
        return this.put(this.x(8),this.x(20))
      case '_$s7SwiftUI4AxisO3SetV10horizontalAEvgZ':return this.ret(1)
      case '_$s7SwiftUI4AxisO3SetV8verticalAEvgZ':return this.ret(2)
      case '_$s7SwiftUI4AxisO3SetV8rawValueAEs4Int8V_tcfC':return this.ret(this.x(0)&3)
      case '_$s7SwiftUI10ScrollViewV_15showsIndicators7contentACyxGAA4AxisO3SetV_SbxyXEtcfC':{
        const target=this.resultBuffer()
        this.page.axis=this.x(0)
        this.call(this.x(2),{8:target,20:this.x(3),21:0})
        // Padded content is still inline in the builder's result. After
        // ScrollView is wrapped, its first word belongs to the wrapper.
        let meta=this.x(4)
        const ref=this.typeAt(meta)?.typeref
        if(ref?.key.match(/^\[ModifiedContent\]y(?:AAy)*\[\w+\]\[_PaddingLayout\]/)){
          const type=this.descriptors.get(ref.parts[1]?.ref)
          if(type&&!(type.flags&0x80)&&this.conformances.get(type.desc)?.has('_$s7SwiftUI4ViewMp'))
            meta=this.resolveType(type)
        }
        this.captureView(meta,target)
        return this.put(this.x(8),this.ptr(target))
      }
      case '_$s7SwiftUI10LazyHStackV9alignment7spacing11pinnedViews7contentACyxGAA17VerticalAlignmentV_12CoreGraphics7CGFloatVSgAA016PinnedScrollableH0VxyXEtcfC':
      case '_$s7SwiftUI10LazyVStackV9alignment7spacing11pinnedViews7contentACyxGAA19HorizontalAlignmentV_12CoreGraphics7CGFloatVSgAA016PinnedScrollableH0VxyXEtcfC':{
        const target=this.resultBuffer()
        this.call(this.x(4),{8:target,20:this.x(5),21:0})
        this.captureView(this.x(6),target)
        return this.put(this.x(8),this.ptr(target))
      }
      case '_$s7SwiftUI20ScrollBounceBehaviorV11basedOnSizeACvgZ':
      case '_$s7SwiftUI14ScrollPositionV6idType4edgeACxm_AA4EdgeOtcSHRzs8SendableRzlufC':
        return this.put(this.x(8),this.x(0),this.x(1)&255,0,0)
      case '_$s7SwiftUI14ScrollPositionV8scrollTo4edgeyAA4EdgeO_tF':
        return this.put(this.x(20)+8,this.x(0)&255,0,0)
      case '_$s7SwiftUI14ScrollPositionV8scrollTo1yy12CoreGraphics7CGFloatV_tF':
        return this.put(this.x(20)+8,0,this.reg('D0'),1)
      case '_$s7SwiftUI11ScrollPhaseO2eeoiySbAC_ACtFZ':
        return this.ret(+(this.byte(this.x(0))===this.byte(this.x(1))))
      case '_$s7SwiftUI31ViewAlignedScrollTargetBehaviorV05LimitG0V11alwaysByOneAEvgZ':
      case '_$s7SwiftUI31ViewAlignedScrollTargetBehaviorV05limitG0A2C05LimitG0V_tcfC':
      case '_$s7SwiftUI16ScrollAnchorRoleV11sizeChangesACvgZ':
      case '_$s7SwiftUI16ScrollAnchorRoleV13initialOffsetACvgZ':return this.put8(this.x(8),1)
      case '_$s7SwiftUI4ViewPAAE14scrollPosition2id6anchorQrAA7BindingVyqd__SgG_AA9UnitPointVSgtSHRd__lF':
      case '_$s7SwiftUI4ViewPAAE14scrollPosition_6anchorQrAA7BindingVyAA06ScrollE0VG_AA9UnitPointVSgtF':
      case '_$s7SwiftUI4ViewPAAE16scrollIndicators_4axesQrAA25ScrollIndicatorVisibilityV_AA4AxisO3SetVtF':
      case '_$s7SwiftUI4ViewPAAE18scrollClipDisabledyQrSbF':
      case '_$s7SwiftUI4ViewPAAE18scrollTargetLayout9isEnabledQrSb_tF':
      case '_$s7SwiftUI4ViewPAAE19defaultScrollAnchor_3forQrAA9UnitPointVSg_AA0eF4RoleVtF':
      case '_$s7SwiftUI4ViewPAAE19defaultScrollAnchoryQrAA9UnitPointVSgF':
      case '_$s7SwiftUI4ViewPAAE19onScrollPhaseChangeyQryAA0eF0O_AFtcF':
      case '_$s7SwiftUI4ViewPAAE20scrollBounceBehavior_4axesQrAA06ScrolleF0V_AA4AxisO3SetVtF':
      case '_$s7SwiftUI4ViewPAAE20scrollTargetBehavioryQrqd__AA06ScrolleF0Rd__lF':
      case '_$s7SwiftUI4ViewPAAE22onScrollGeometryChange3for2of6actionQrqd__m_qd__AA0eF0Vcyqd___qd__tctSQRd__lF':
        return this.put(this.x(8),this.ptr(this.x(20)))
      case '_$s7SwiftUI7DividerVACycfC':{
        const node=this.element('divider')
        return this.put(this.x(8),node)
      }
      case '_$s7SwiftUI19AccessibilityTraitsV8isHeaderACvgZ':return this.put(this.x(8),1n<<16n)
      case '_$s7SwiftUI4ViewPAAE15dropDestination3for6action10isTargetedQrqd__m_SbSayqd__G_So7CGPointVtcySbct16CoreTransferable0L0Rd__lF':
        this.modifiers.push({name:'drop',type:this.x(0),action:this.x(1),context:this.x(2)})
        this.captureView(this.x(5),this.x(20))
        return this.put(this.x(8),this.ptr(this.x(20)))
      case '_$s7SwiftUI10FocusStateV14projectedValueAC7BindingVyx_Gvg':
      case '_$s7SwiftUI10FocusStateV7BindingV14projectedValueAEyx_Gvg':
        return this.copy(this.x(8),this.x(20),16)
      case '_$s7SwiftUI10FocusStateV12wrappedValuexvg':
      case '_$s7SwiftUI10FocusStateV7BindingV12wrappedValuexvg':
        return this.put8(this.x(8),this.byte(this.x(20)))
      case '_$s7SwiftUI10FocusStateV12wrappedValuexvs':
      case '_$s7SwiftUI10FocusStateV7BindingV12wrappedValuexvs':
        return this.put8(this.x(20),this.byte(this.x(0)))
      case '_$s7SwiftUI4ViewPAAE11submitLabelyQrAA06SubmitE0VF':
      case '_$s7SwiftUI4ViewPAAE27textInputAutocapitalizationyQrAA04TexteF0VSgF':
        return this.put(this.x(8),this.ptr(this.x(20)))
      case '_$s7SwiftUI4EdgeO8rawValueACSgs4Int8V_tcfC':return this.ret(Math.min(4,this.x(0)&255))
      case '_$s7SwiftUI13OpenURLActionV7handlerA2C6ResultV10Foundation3URLVc_tcfC':{
        const urlHandler={content:this.x(0),context:this.x(1)}
        this.modifiers.push({name:'openURL',...urlHandler})
        return this.put(this.x(8),urlHandler.content,urlHandler.context)
      }
      case '_$s7SwiftUI13OpenURLActionV14callAsFunctionyy10Foundation3URLVF':
        return this.options.openURL?.(this.property(this.ptr(this.x(0))))
      case '_$s7SwiftUI13OpenURLActionV6ResultV12systemActionyAE10Foundation3URLVFZ':
        return this.put(this.x(8),this.ptr(this.x(0)))
      case '_$s7SwiftUI13OpenURLActionV6ResultV7handledAEvgZ':return this.put(this.x(8),0)
      case '_$s7SwiftUI15SafeAreaRegionsV3allACvgZ':return this.ret(7)
      case '_$s7SwiftUI18LocalizedStringKeyV0D13InterpolationV06appendF0yyAA4TextVF':{
        const node=this.property(this.x(0))
        const index=this.page?.elements.lastIndexOf(node)
        if(index>=0)this.page.elements.splice(index,1)
        return this.put(this.x(20),...this.pair(this.strAt(this.x(20))+(node?.text||'')))
      }
      case '_$s7SwiftUI4FontVyACSo9CTFontRefacfC':return this.ret(this.x(0))
      case '_$s7SwiftUI4FontV10monospacedACyF':
      case '_$s7SwiftUI4FontV15monospacedDigitACyF':
      case '_$s7SwiftUI4FontV6italicACyF':
      case '_$s7SwiftUI4FontV6weightyA2C6WeightVF':
        return this.ret(this.reg(0))
      case '_$s7SwiftUI4TextV6italicyACSbF':{
        const text=this.property(this.x(1))
        if(text?.kind==='text')text.italic=!!(this.x(0)&1)
        return this.ret(this.reg(1),this.reg(2),this.reg(3),this.reg(4))
      }
      case '_$s7SwiftUI4TextV15monospacedDigitACyF':
      case '_$s7SwiftUI4TextV6italicACyF':
      case '_$s7SwiftUI4TextV8trackingyAC12CoreGraphics7CGFloatVF':
        return this.ret(this.reg(0),this.reg(1),this.reg(2),this.reg(3))
      case '_$s7SwiftUI26AccessibilityChildBehaviorV6ignoreACvgZ':
      case '_$s7SwiftUI26AccessibilityChildBehaviorV7combineACvgZ':
      case '_$s7SwiftUI26AccessibilityChildBehaviorV7containACvgZ':
        return this.put8(this.x(8),name.includes('ignore')?0:name.includes('combine')?1:2)
      case '_$s7SwiftUI4ViewPAAE13textSelectionyQrqd__AA17TextSelectabilityRd__lF':{
        const node=this.property(this.ptr(this.x(20)))
        if(node?.kind==='text')node.selectable=this.typeAt(this.x(2))?.name==='EnabledTextSelectability'
        if(this.typesByAddress.get(this.x(1))?.readerParameter)this.captureView(this.x(1),this.x(20))
        return this.put(this.x(8),this.ptr(this.x(20)))
      }
      case '_$s7SwiftUI4ViewPAAE20accessibilityElement8childrenQrAA26AccessibilityChildBehaviorV_tF':
      case '_$s7SwiftUI4ViewPAAE9lineLimityQrSNySiGF':
      case '_$s7SwiftUI4ViewPAAE9lineLimityQrSiSgF':
        return this.put(this.x(8),this.ptr(this.x(20)))
      case '_$s7SwiftUI17ContentTransitionV11interpolateACvgZ':return this.put8(this.x(8),0)
      case '_$s7Symbols12SymbolEffectP13configurationAA0bC13ConfigurationVvgTj':return this.put(this.x(8),this.x(0))
      case '_$s7SwiftUI4TextV_5styleAC10Foundation4DateV_AC0F5StyleVtcfC':{
        const time=(this.view(this.x(0),8).getFloat64(0,true)+978307200)*1000
        const seconds=(Date.now()-time)/1000
        const [unit,scale]=Math.abs(seconds)<60?['s',1]:Math.abs(seconds)<3600?['m',60]:Math.abs(seconds)<86400?['h',3600]:['d',86400]
        return this.ret(this.element('text',{text:Math.max(0,Math.round(seconds/scale))+unit,time}),0,0,0)
      }
      case '_$s7SwiftUI4TextV9DateStyleV8relativeAEvgZ':
      case '_$s7Symbols19SymbolEffectOptionsV14RepeatBehaviorV10continuousAEvgZ':
      case '_$s7Symbols19SymbolEffectOptionsV7defaultACvgZ':
        return this.put8(this.x(8),0)
      case '_$s7Symbols17PulseSymbolEffectVACycfC':
      case '_$s7Symbols18RotateSymbolEffectVACycfC':
      case '_$s7Symbols19ReplaceSymbolEffectVACycfC':
      case '_$s7Symbols19SymbolEffectOptionsV6repeatyA2C14RepeatBehaviorVFZ':
      case '_$s7Symbols25VariableColorSymbolEffectV9iterativeACvg':
      case '_$s7Symbols25VariableColorSymbolEffectVACycfC':
      case '_$s7SwiftUI17ContentTransitionV12symbolEffect_7optionsACx_7Symbols06SymbolF7OptionsVtAF0cdiF0RzAF0iF0RzlFZ':
        return this.put8(this.x(8),0)
      case '_$s7SwiftUI4LinkV11destination5labelACyxG10Foundation3URLV_xyXEtcfC':{
        const index=this.actions.size+1
        this.actions.set(index,{url:this.property(this.ptr(this.x(0)))})
        const children=[],ref=this.element('button',{action:index,children})
        const page=this.page
        this.page={type:'Label',elements:children}
        this.call(this.x(1),{8:this.resultBuffer(),20:this.x(2),21:0})
        this.page=page
        return this.put(this.x(8),ref)
      }
      case '_$s7SwiftUI4ViewPAAE11contextMenu9menuItems7previewQrqd__yXE_qd_0_yXEtAaBRd__AaBRd_0_r0_lF':
      case '_$s7SwiftUI4ViewPAAE11contextMenu9menuItemsQrqd__yXE_tAaBRd__lF':
      case '_$s7SwiftUI4ViewPAAE12swipeActions4edge15allowsFullSwipe7contentQrAA14HorizontalEdgeO_Sbqd__yXEtAaBRd__lF':{
        const menu=name.includes('contextMenu'),offset=menu?0:2
        const preview=name.includes('7preview'),meta=menu?this.x(preview?4:2):0
        const concrete=preview&&this.conformances.get(this.typeAt(meta)?.desc)?.has('_$s7SwiftUI4ViewMp')
        // A stack wrapped in a context menu can contain an inline row.
        // The menu's opaque result no longer contains its original bytes.
        const head=this.typesByAddress.get(meta)?.inlineHead
        const captured=head&&this.captureView(head.target,this.x(20)+head.offset)
        const owner=captured?this.views.at(-1):concrete?this.building:this.page.elements.at(-1)
        if(owner){
          const placement=menu?'menu':this.x(0)?'trailing':'leading'
          const page=this.page
          if(!menu)owner[placement+'FullSwipe']=!!this.x(1)
          const children=owner[placement]=[]
          this.page={type:'Menu',elements:children}
          try {this.call(this.x(offset),{8:this.resultBuffer(),20:this.x(offset+1),21:0})}
          finally {this.page=page}
        }
        if(concrete)return this.copy(this.x(8),this.x(20),this.sizeOf(meta))
        return this.put(this.x(8),this.ptr(this.x(20)))
      }
      case '_$s7SwiftUI14NavigationLinkV11destination5labelACyxq_Gq__xyXEtcfC':
      case '_$s7SwiftUI14NavigationLinkVAAs5NeverORs_rlE5value5labelACyxAEGqd__Sg_xyXEtcSHRd__lufC':{
        const meta=this.x(4),value=this.alloc(this.sizeOf(meta))
        this.copy(value,this.x(0),this.sizeOf(meta))
        const index=this.actions.size+1
        this.actions.set(index,name.includes('11destination')?{direct:meta,value}:{route:meta,value})
        const ref=this.element('link',{action:index,children:[]})
        const page=this.page
        const link=this.property(ref)
        this.page={type:'Label',elements:link.children}
        const label=this.resultBuffer(),first=this.views.length
        this.call(this.x(1),{8:label,20:this.x(2),21:0})
        if(this.views.length===first && !this.captureView(this.x(3),label)){
          const ref=this.typeAt(this.x(3))?.typeref
          const child=ref?.parts.find(p=>this.conformances.get(p.ref)?.has('_$s7SwiftUI4ViewMp'))
          if(child&&ref.key.match(/^\[ModifiedContent\]y(?:[A-Z]+y)*\[EquatableView\]y/))this.captureView(this.resolveType(this.descriptors.get(child.ref)),label)
        }
        for(const child of this.views.slice(first))child.label=link
        this.page=page
        this.put(this.x(8),ref)
        return
      }
      case '_$s7SwiftUI12ScaledMetricV12wrappedValue10relativeToACyxGx_AA4FontV9TextStyleOtcfC':
        return this.copy(this.x(8),this.x(0),this.sizeOf(this.x(2)))
      case '_$s7SwiftUI12ScaledMetricV12wrappedValuexvg':
        return this.copy(this.x(8),this.x(20),8)
      case '_$s7SwiftUI17EnvironmentValuesV23defaultMinListRowHeight12CoreGraphics7CGFloatVvg':
        return this.double(0,44)
      case '_$s7SwiftUI7AnyViewVyACxcAA0D0RzlufC':{
        const type=this.x(1),addr=this.x(0)
        this.captureView(type,addr)
        return this.ret(this.object('AnyView',{type,value:this.ptr(addr)}))
      }
      case '_$s7SwiftUI4ViewPAAE10searchable4text11isPresented9placement6promptQrAA7BindingVySSG_AJySbGAA20SearchFieldPlacementVAA18LocalizedStringKeyVtF':
      case '_$s7SwiftUI4ViewPAAE10searchable4text9placement6promptQrAA7BindingVySSG_AA20SearchFieldPlacementVAA18LocalizedStringKeyVtF':
      case '_$s7SwiftUI4ViewPAAE10searchable4text9placement6promptQrAA7BindingVySSG_AA20SearchFieldPlacementVqd__tSyRd__lF':{
        const prompt=name.includes('isPresented')?this.strAt(this.x('SP')):name.includes('SyRd')?this.strAt(this.x(5)):this.str(5)
        this.field('search',this.x(1),prompt,this.str(2))
        return this.put(this.x(8),this.x(20))
      }
      case '_$s7SwiftUI4ViewPAAE13safeAreaInset4edge9alignment7spacing7contentQrAA12VerticalEdgeO_AA19HorizontalAlignmentV12CoreGraphics7CGFloatVSgqd__yXEtAaBRd__lF':{
        const start=this.page.elements.length,first=this.views.length,content=this.resultBuffer()
        const placement=this.x(0)?'bottomBar':'topBar'
        this.call(this.x(4),{8:content,20:this.x(5),21:0})
        this.captureView(this.x(7),content)
        for(const v of this.page.elements.slice(start))v.placement=placement
        for(const view of this.views.slice(first))view.placement??=placement
        return this.put(this.x(8),this.x(20))
      }
      case '_$s7SwiftUI18DefaultToolbarItemV4kind9placementAcA0dcE4KindV_AA0dE9PlacementVtcfC':
        return this.put(this.x(8),this.ptr(this.x(0)),this.ptr(this.x(1)))
      case '_$s7SwiftUI19TupleToolbarContentVyACyxGxcfC':return this.copy(this.x(8),this.x(0),8)
      case '_$s7SwiftUI15SafeAreaRegionsV9containerACvgZ':return this.ret(1)
      case '_$s7SwiftUI4EdgeO3SetV8rawValueAEs4Int8V_tcfC':return this.ret(this.x(0)&255)
      case '_$s7SwiftUI18IconOnlyLabelStyleVACycfC':
      case '_$s7SwiftUI15SensoryFeedbackV6WeightV5lightAEvgZ':
      case '_$s7SwiftUI15SensoryFeedbackV7successACvgZ':
      case '_$s7SwiftUI15SensoryFeedbackV7warningACvgZ':
      case '_$s7SwiftUI15SensoryFeedbackV9selectionACvgZ':
      case '_$s7SwiftUI15SensoryFeedbackV6impact6weight9intensityA2C6WeightV_SdtFZ':
        return this.put8(this.x(8),0)
      case '_$s7SwiftUI4ViewPAAE10labelStyleyQrqd__AA05LabelE0Rd__lF':
      case '_$s7SwiftUI4ViewPAAE15ignoresSafeArea_5edgesQrAA0eF7RegionsV_AA4EdgeO3SetVtF':
      case '_$s7SwiftUI4ViewPAAE15sensoryFeedback_7trigger9conditionQrAA07SensoryE0V_qd__Sbqd___qd__tctSQRd__lF':
      case '_$s7SwiftUI4ViewPAAE15sensoryFeedback_7triggerQrAA07SensoryE0V_qd__tSQRd__lF':
        return this.copy(this.x(8),this.x(20),8)
      case '_$s7SwiftUI12SpacerSizingV8flexibleACvgZ':return this.put(this.x(8),1)
      case '_$s7SwiftUI13ToolbarSpacerV_9placementAcA0D6SizingV_AA0C13ItemPlacementVtcfC':return this.put(this.x(8),0)
      case '_$s7SwiftUI5LabelVA2A4TextVRszAA5ImageVRs_rlE_06systemE0ACyAeGGAA18LocalizedStringKeyV_SStcfC':
        return this.put(this.x(8),this.element('label',{text:this.str(),system:this.str(4)}))
      case '_$s7SwiftUI10ButtonRoleV11destructiveACvgZ':case '_$s7SwiftUI10ButtonRoleV6cancelACvgZ':
        return this.put(this.x(8),name.includes('cancel')?2:1)
      case '_$s7SwiftUI18LocalizedStringKeyV0D13InterpolationV06appendF0_9specifieryx_SStAA18_FormatSpecifiableRzlF':{
        const type=this.describe(this.x(3))
        const value=type==='SS'?this.strAt(this.x(0)):type==='Sd'?this.view(this.x(0),8).getFloat64(0,true):BigInt.asIntN(64,this.word(this.x(0)))
        return this.put(this.x(20),...this.pair(this.strAt(this.x(20))+value))
      }
      case '_$s7SwiftUI15ScaleTransitionV_6anchorACSd_AA9UnitPointVtcfC':return this.put(this.x(8),this.reg('D0'),this.reg('D1'),this.reg('D2'))
      case '_$s7SwiftUI10TransitionPAAE8combined4withQrqd___tAaBRd__lF':return this.put(this.x(8),this.x(20),this.x(0))
      case '_$s7SwiftUI13KeyEquivalentV30extendedGraphemeClusterLiteralACSJ_tcfC':
      case '_$s7SwiftUI13KeyEquivalentVyACSJcfC':return this.put(this.x(8),this.reg(0),this.reg(1))
      case '_$s7SwiftUI14EventModifiersV7commandACvgZ':return this.ret(1<<20)
      case '_$s7SwiftUI14EventModifiersV6optionACvgZ':return this.ret(1<<19)
      case '_$s7SwiftUI14EventModifiersV5shiftACvgZ':return this.ret(1<<17)
      case '_$s7SwiftUI14EventModifiersV8rawValueACSi_tcfC':return
      case '_$s7SwiftUI21BorderlessButtonStyleVACycfC':return this.put8(this.x(8),0)
      case '_$s7SwiftUI4ViewPAAE16keyboardShortcut_9modifiersQrAA13KeyEquivalentV_AA14EventModifiersVtF':
      case '_$s7SwiftUI4ViewPAAE16keyboardShortcutyQrAA08KeyboardE0VSgF':
      case '_$s7SwiftUI4ViewPAAE9animation_5valueQrAA9AnimationVSg_qd__tSQRd__lF':
      case '_$s7SwiftUI4ViewPAAE15foregroundStyleyQrqd__AA05ShapeE0Rd__lF':
      case '_$s7SwiftUI4ViewPAAE4tintyQrqd__SgAA10ShapeStyleRd__lF':
        return this.copy(this.x(8),this.x(20),8)
      case '_$s7SwiftUI4MenuV7content5labelACyxq_Gq_yXE_xyXEtcfC':{
        const index=this.actions.size+1
        const ref=this.button(this.x(0),this.x(1),this.x(2),this.x(3),this.x(8),this.x(4))
        const menu=this.actions.get(index)
        menu.menu=true
        menu.content=this.x(5)
        menu.context=this.savedContext(menu.context)
        return ref
      }
      case '_$s7SwiftUI11ToolbarItemVAAytRszrlE9placement7contentACyytq_GAA0cD9PlacementV_q_yXEtcfC':
      case '_$s7SwiftUI16ToolbarItemGroupV9placement7contentACyxGAA0cD9PlacementV_xyXEtcfC':{
        const content=this.resultBuffer()
        const first=this.page.elements.length,start=this.views.length
        const placement=this.property(this.ptr(this.x(0)))
        this.call(this.x(1),{8:content,20:this.x(2),21:0})
        this.captureView(this.x(3),content)
        for(const item of this.page.elements.slice(first))item.placement=placement
        for(const view of this.views.slice(start))if(!view.label)view.placement=placement
        return this.put(this.x(8),content)
      }
      case '_$s7SwiftUI21ToolbarContentBuilderV10buildBlockyQrxAA0cD0RzlFZ':
      case '_$s7SwiftUI21ToolbarContentBuilderV7buildIfyxSgAeA0cD0RzlFZ':
        return this.copy(this.x(8),this.x(0),8)
      case '_$s7SwiftUI12VerticalEdgeO3SetV3allAEvgZ':return this.ret(3)
      case '_$s7SwiftUI12VerticalEdgeO3SetV3topAEvgZ':return this.ret(1)
      case '_$s7SwiftUI12VerticalEdgeO3SetV6bottomAEvgZ':return this.ret(2)
      case '_$s7SwiftUI12VerticalEdgeO8rawValues4Int8Vvg':return this.ret(this.x(0)&1)
      case '_$s7SwiftUI20SearchFieldPlacementV19navigationBarDrawer11displayModeA2C010Navigationgh7DisplayJ0V_tFZ':
        return this.put(this.x(8),this.object('SearchFieldPlacement','navigationBarDrawer'))
      case '_$s7SwiftUI4ViewPAAE15navigationTitleyQrAA18LocalizedStringKeyVF':
      case '_$s7SwiftUI4ViewPAAE15navigationTitleyQrqd__SyRd__lF':
      case '_$s7SwiftUI4ViewPAAE18navigationSubtitleyQrqd__SyRd__lF':{
        const meta=this.x(name.endsWith('KeyVF')?4:1)
        const content=this.typesByAddress.get(meta)?.inlineView
        this.captureInlineInsets(meta,this.x(20))
        if(content)this.captureView(content,this.x(20))
        const text=name.endsWith('KeyVF')?this.str():this.strAt(this.x(0))
        this.element(name.includes('Subtitle')?'subtitle':'title',{text})
        return this.put(this.x(8),this.x(20))
      }
      case '_$s7SwiftUI4ViewPAAE11refreshable6actionQryyYaYbc_tF':{
        this.page.refreshable=true
        this.modifiers.push({name:'refresh',level:this.sheets.length,desc:this.x(0),context:this.x(1)})
        return this.put(this.x(8),this.x(20))
      }
      case '_$s7SwiftUI4ViewPAAE7toolbar7contentQrqd__yXE_tAA14ToolbarContentRd__lF':
      case '_$s7SwiftUI4ViewPAAE7toolbar7contentQrqd__yXE_tAaBRd__lF':{
        // A sheet can return a concrete V.toolbar { ... } directly. Its
        // body must be captured before the toolbar erases the root value.
        if(this.activeSheet)this.captureView(this.x(2),this.x(20))
        const value=this.resultBuffer()
        this.call(this.x(0),{8:value,20:this.x(1),21:0})
        this.captureToolbar(this.x(3),value)
        return this.put(this.x(8),this.x(20))
      }
      case '_$s7SwiftUI4ViewPAAE5badgeyQrSiF':{
        const item=this.page.elements.at(-1),count=Number(BigInt.asIntN(64,this.reg(0)))
        if(item&&count)item.badge=count
        return this.put(this.x(8),this.ptr(this.x(20)))
      }
      case '_$s7SwiftUI4ViewPAAE7toolbar_3forQrAA10VisibilityO_AA16ToolbarPlacementVdtF':
        this.captureGeometry(this.x(2),this.x(20))
        return this.put(this.x(8),this.x(20))
      case '_$s7SwiftUI4ViewPAAE23toolbarTitleDisplayModeyQrAA07ToolbarefG0VF':
      case '_$s7SwiftUI4ViewPAAE29navigationBarTitleDisplayModeyQrAA010NavigationE4ItemV0fgH0OF':
      case '_$s7SwiftUI4ViewPAAE21searchToolbarBehavioryQrAA06SearcheF0VF':
      case '_$s7SwiftUI4ViewPAAE7focusedyQrAA10FocusStateV7BindingVySb_GF':
        return this.put(this.x(8),this.x(20))
      case '_$s7SwiftUI14PlainListStyleVACycfC':case '_$s7SwiftUI16PlainButtonStyleVACycfC':
        return this.put8(this.x(8),0)
      case '_$s7SwiftUI4ViewPAAE9listStyleyQrqd__AA04ListE0Rd__lF':
      case '_$s7SwiftUI4ViewPAAE16listRowSeparator_5edgesQrAA10VisibilityO_AA12VerticalEdgeO3SetVtF':
      case '_$s7SwiftUI4ViewPAAE20listRowSeparatorTint_5edgesQrAA5ColorVSg_AA12VerticalEdgeO3SetVtF':
      case '_$s7SwiftUI4ViewPAAE23scrollContentBackgroundyQrAA10VisibilityOF':
      case '_$s7SwiftUI4ViewPAAE23scrollDismissesKeyboardyQrAA06ScrolleF4ModeVF':
        return this.copy(this.x(8),this.x(20),8)
      case '_$s7SwiftUI4ListVAAs5NeverORszrlE7contentACyAEq_Gq_yXE_tcfC':{
        const body=this.x(0),context=this.x(1)
        const content=this.resultBuffer()
        this.page.collection='list'
        this.call(body,{8:content,20:context,21:0})
        return this.put(this.x(8),content)
      }
      case '_$s7SwiftUI7ForEachVAAE6create_2id7contentACyxq_q0_Gx_s7KeyPathCy7ElementQzq_Gq0_AKctFZ':
      case '_$s7SwiftUI7ForEachVAA7Element_2IDQZRs_s12IdentifiableADRpzrlE6create_7contentACyxq_q0_Gx_q0_AHctFZ':{
        const shift=name.includes('_2id')?1:0
        const array=this.ptr(this.x(0)),callback=this.x(1+shift),context=this.x(2+shift)
        const type=this.typeAt(this.x(3+shift))?.typeref
        const slice=type?.key.startsWith('[ArraySlice]y'),range=type?.key==='SnySiG'
        const reversed=type?.key.match(/^\[ReversedCollection\]ySay(.+)GG$/)?.[1]
        const desc=this.descriptors.get(type?.parts[slice||reversed?1:0]?.ref)
        // A native ArraySlice keeps the backing array alive, a pointer to
        // subscript zero and a half-open range. The low bit flags native storage.
        const start=range?Number(BigInt.asIntN(64,this.word(this.x(0)))):slice?this.ptr(this.x(0)+16):0
        const end=range?Number(BigInt.asIntN(64,this.word(this.x(0)+8))):slice?Math.floor(this.ptr(this.x(0)+24)/2):this.ptr(array+16)
        const count=end-start
        if(range&&(count<0||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)))throw new Error('Invalid Range<Int> bounds')
        if(slice&&(count<0||end>this.ptr(array+16)))throw new Error('Invalid ArraySlice bounds')
        // An enumerated array stores (offset, element) tuples. Use the
        // complete element metadata for its stride, including both fields.
        const element=slice?this.metadata.get(type.key.slice('[ArraySlice]y'.length,-1))
          :reversed?this.metadata.get(reversed)
          :type?.key.startsWith('Say')&&this.metadata.get(type.key.slice(3,-1))
        const enumerated=type?.key.match(/^SaySi6offset_(.+)7elementtG$/)?.[1]
        const scalar=enumerated?.startsWith('Say')?'Array':['SS','Si','Sb','Sd'].includes(enumerated)?enumerated:null
        const meta=range?this.frameworkType('Si'):element || (scalar?this.frameworkType(scalar):desc&&this.resolveType(desc))
        if(count>512 || !meta)throw new Error('Unsupported Swift collection '+type?.key?.slice(0,80))
        const witness=this.ptr(meta-8)
        let stride=this.ptr(witness+72)
        if(!element&&enumerated) {
          const {size,alignment}=this.oil.layout([{size:8,mask:7},{size:this.sizeOf(meta),mask:this.byte(witness+80)}],false)
          stride=(size+alignment-1)&-alignment
        }
        // Generic arguments follow the closure in Data, ID, Content order.
        // Specialized signatures can omit the separate ID metadata.
        const content=this.x(4+shift),row=this.x(5+shift)
        const buffer=this.resultBuffer()
        const base=range?this.alloc(8):slice?this.ptr(this.x(0)+8):array+32
        for(let i=0;i<count;i++) {
          const item=range?base:base+(reversed?end-1-i:i+start)*stride
          if(range)this.put(item,start+i)
          const first=this.page.elements.length
          const outer=this.payloadStart
          this.payloadStart=this.views.length
          try {this.call(callback,{0:item,8:buffer,20:context,21:0})}
          finally {this.payloadStart=outer}
          if(this.page.binding)this.addOption(this.page.elements[first],item)
          // A concrete row has a body of its own. Its builder returns an
          // initialized Swift value without constructing primitive views.
          else if(this.page.elements.length===first&&!this.captureView(content,buffer)&&row!==content)
            this.captureView(row,buffer)
        }
        if(range)return this.put(this.x(8),start,end,callback,context)
        return this.put(this.x(8),array,callback,context)
      }
      case '_$s7SwiftUI7BindingV8constantyACyxGxFZ':{
        const type=this.x(1),dest=this.x(8)
        const size=this.describe(type)==='SiSg'?9:this.sizeOf(type)
        this.put(dest,0,this.object('Binding',{constant:true,type,size}))
        return this.copy(dest+16,this.x(0),size)
      }
      case '_$s7SwiftUI7BindingV3get3setACyxGxyc_yxctcfC':{
        const binding={get:this.x(0),read:this.x(1),set:this.x(2),write:this.x(3),type:this.x(4)}
        const dest=this.x(8)
        const ref=this.object('Binding',binding)
        this.put(dest,0,ref)
        this.call(binding.get,{8:dest+16,20:binding.read,21:0})
        return
      }
      case '_$s7SwiftUI6ToggleV4isOn5labelACyxGAA7BindingVySbG_xyXEtcfC':{
        const binding=this.x(1),toggle=!!(this.x(2)&1)
        const id=this.actions.size+1
        this.button(0,0,this.x(3),this.x(4),this.x(8),this.x(5))
        this.actions.set(id,{binding,toggle})
        const node=this.property(this.ptr(this.x(8)))
        node.kind='toggle'
        node.selected=toggle
        return
      }
      case '_$s7SwiftUI6PickerVA2A4TextVRszrlE_9selection7contentACyAEq_q0_GAA18LocalizedStringKeyV_AA7BindingVyq_Gq0_yXEtcfC':{
        const page=this.page
        const binding=this.x(4)
        const value=this.ptr(binding+8)
        const ref=this.element('picker',{text:this.str(),children:[]})
        const picker=this.property(ref)
        this.page={type:'Picker',elements:picker.children,binding:this.states.get(value)||this.property(value),selection:binding+16}
        this.call(this.x(5),{8:this.resultBuffer(),20:this.x(6),21:0})
        this.page=page
        this.put(this.x(8),ref)
        return
      }
      case '_$s7SwiftUI6PickerV9selection5label7contentACyxq_q0_GAA7BindingVyq_G_xq0_yXEtcfC':{
        const page=this.page,binding=this.x(0)
        const pair=this.typeAt(this.x(4))?.typeref?.key.match(/^\[TupleContent\]y\[Label\]y\[Text\]\[Image\]G_[A-Z]+QPG$/)
        const start=pair?page.elements.length-2:page.elements.indexOf(this.property(this.ptr(this.x(1))))
        const label=start>=0?page.elements.splice(start):[]
        const ref=this.element('picker',{text:label[0]?.text,system:label[0]?.system,value:label[1]?.text,children:[]})
        const picker=this.property(ref)
        const id=this.ptr(binding+8)
        this.page={type:'Picker',elements:picker.children,binding:this.states.get(id)||this.property(id),selection:binding+16}
        this.call(this.x(2),{8:this.resultBuffer(),20:this.x(3),21:0})
        this.page=page
        return this.put(this.x(8),ref)
      }
      case '_$s7SwiftUI15MenuPickerStyleVACycfC':
      case '_$s7SwiftUI17InlinePickerStyleVACycfC':
      case '_$s7SwiftUI20SegmentedPickerStyleVACycfC':return this.put8(this.x(8),0)
      case '_$s7SwiftUI4ViewPAAE11pickerStyleyQrqd__AA06PickerE0Rd__lF':return this.copy(this.x(8),this.x(20),8)
      case '_$s7SwiftUI4ViewPAAE12labelsHiddenQryF':{
        const node=this.property(this.ptr(this.x(20)))
        if(node?.kind==='picker') {
          node.accessibility??=node.text
          node.text=''
        }
        return this.copy(this.x(8),this.x(20),8)
      }
      case '_$s7SwiftUI5ImageV9resizable9capInsets12resizingModeAcA04EdgeF0V_AC08ResizingH0OtF':return this.ret(this.reg(1))
      case '_$s7SwiftUI5LabelVA2A4TextVRszAA5ImageVRs_rlE_06systemE0ACyAeGGqd___SStcSyRd__lufC':{
        const label=this.element('label',{text:this.strAt(this.x(0)),system:this.str(1)})
        return this.put(this.x(8),label)
      }
      case '_$s7SwiftUI11StrokeStyleV9lineWidth0E3Cap0E4Join10miterLimit4dash0K5PhaseAC12CoreGraphics7CGFloatV_So06CGLineG0VSo0pH0VALSayALGALtcfC':
        return this.put(this.x(8),this.reg('D0'),this.reg(0)|(this.reg(1)<<32n),this.reg('D1'),this.reg(2),this.reg('D2'))
      case '_$s7SwiftUI5ColorV7opacityyACSdF':{
        const base=this.property(this.x(0))||'primary'
        return this.ret(this.color(base.replace(/,[\d.]+\)$/,','+this.double(0)+')')))
      }
      case '_$s7SwiftUI4FontV6WeightV6mediumAEvgZ':return this.double(0,0.23)
      case '_$s7SwiftUI4FontV6WeightV7regularAEvgZ':return this.double(0,0)
      case '_$s7SwiftUI4FontV6WeightV8semiboldAEvgZ':return this.double(0,0.3)
      case '_$s7SwiftUI4FontV6WeightV4boldAEvgZ':return this.double(0,0.4)
      case '_$s7SwiftUI4EdgeO3SetV3topAEvgZ':return this.ret(1)
      case '_$s7SwiftUI4EdgeO3SetV6bottomAEvgZ':return this.ret(4)
      case '_$s7SwiftUI4EdgeO3SetV7leadingAEvgZ':return this.ret(2)
      case '_$s7SwiftUI4EdgeO3SetV8trailingAEvgZ':return this.ret(8)
      case '_$s7SwiftUI4EdgeO3SetV10horizontalAEvgZ':return this.ret(10)
      case '_$s7SwiftUI4EdgeO3SetV8verticalAEvgZ':return this.ret(5)
      case '_$s7SwiftUI10EdgeInsetsV4_allAC12CoreGraphics7CGFloatV_tcfC':{
        const amount=this.double(0)
        this.options.style?.('insets',amount)
        for(let i=1;i<4;i++)this.double(i,amount)
        return
      }
      case '_$s7SwiftUI6ButtonV6action5labelACyxGyyc_xyXEtcfC':
        return this.button(this.x(0),this.x(1),this.x(2),this.x(3),this.x(8),this.x(4))
      case '_$s7SwiftUI4ViewPAAE11buttonStyleyQrqd__AA06ButtonE0Rd__lF':
      case '_$s7SwiftUI4ViewPAAE11buttonStyleyQrqd__AA015PrimitiveButtonE0Rd__lF':{
        const button=this.property(this.ptr(this.x(20)))
        if(button?.kind==='button')button.style=this.typeAt(this.x(2))?.name||this.describe(this.x(2))
        return this.copy(this.x(8),this.x(20),8)
      }
      case '_$s7SwiftUI4TextV4fontyAcA4FontVSgF':
      case '_$s7SwiftUI4TextV15foregroundStyleyACxAA05ShapeE0RzlF':{
        const text=this.property(this.x(1))
        if (text?.kind==='text') {
          if (name.includes('font')) text.font=this.property(this.x(0))
          else text.color=this.property(this.ptr(this.x(0)))
        }
        return this.ret(this.reg(1),this.reg(2),this.reg(3),this.reg(4))
      }
      case '_$s7SwiftUI18LocalizedStringKeyV0D13InterpolationV15literalCapacity18interpolationCountAESi_SitcfC':
        return this.put(this.x(8),...this.pair(''))
      case '_$s7SwiftUI18LocalizedStringKeyV0D13InterpolationV13appendLiteralyySSF':
      case '_$s7SwiftUI18LocalizedStringKeyV0D13InterpolationV06appendF0yySSF':
        return this.put(this.x(20),...this.pair(this.strAt(this.x(20))+this.str()))
      case '_$s7SwiftUI18LocalizedStringKeyV19stringInterpolationA2C0dG0V_tcfC':
        return this.ret(this.word(this.x(0)),this.word(this.x(0)+8),0,this.emptyArray)
      case '_$s7SwiftUI12_FrameLayoutV5width6height9alignmentAC12CoreGraphics7CGFloatVSg_AjA9AlignmentVtcfC':
      case '_$s7SwiftUI16_FlexFrameLayoutV8minWidth05idealG003maxG00F6Height0hJ00iJ09alignmentAC12CoreGraphics7CGFloatVSg_A5nA9AlignmentVtcfC':
      {
        const asFloat=i=>new Float64Array(new BigUint64Array([this.reg(i)]).buffer)[0]
        if(this.splitLayout) {
          const flex=name.includes('FlexFrameLayout')
          if(!(this.x(flex?5:1)&1))this.columnWidth(asFloat(flex?4:0),flex)
        }
        const node=this.page?.elements.at(-1)
        if (name.includes('12_FrameLayout') && node?.kind==='image') {
          if(!this.x(1))node.width=asFloat(0)
          if(!this.x(3))node.height=asFloat(2)
        }
        this.options.style?.('frame',[asFloat(0),asFloat(2)])
        return this.put(this.x(8),...Array.from({length:6},(_,i)=>this.reg(i)))
      }
      case '_$s7SwiftUI4FontV6custom_4size10relativeToACSS_12CoreGraphics7CGFloatVAC9TextStyleOtFZ':{
        const font={family:this.str(),size:this.double(0)}
        this.options.style?.('font',font)
        return this.ret(this.object('Font',font))
      }
      case '_$s7SwiftUI4FontV6system4size6weight6designAC12CoreGraphics7CGFloatV_AC6WeightVSgAC6DesignOSgtFZ':
        return this.ret(this.object('Font',{family:'system',size:this.double(0)}))
      case '_$s7SwiftUI5ColorV5whiteACvgZ':return this.ret(this.color('#ffffff'))
      case '_$s7SwiftUI5ColorV4grayACvgZ':return this.ret(this.color('#8e8e93'))
      case '_$s7SwiftUI5ColorV5blackACvgZ':return this.ret(this.color('#000000'))
      case '_$s7SwiftUI5ColorV5clearACvgZ':return this.ret(this.color('transparent'))
      case '_$s7SwiftUI5ColorV7primaryACvgZ':return this.ret(this.color('primary'))
      case '_$s7SwiftUI5ColorV9secondaryACvgZ':return this.ret(this.color('secondary'))
      case '_$s7SwiftUI5ColorV02uiC0ACSo7UIColorC_tcfC':
      case '_$s7SwiftUI5ColorVyACSo7UIColorCcfC':return this.ret(this.color(this.property(this.x(0))||'primary'))
      case '_$s7SwiftUI5ColorV3hue10saturation10brightness7opacityACSd_S3dtcfC':{
        const [h,s,v,a]=[0,1,2,3].map(i=>Math.max(0,Math.min(1,this.double(i))))
        const rgb=[5,3,1].map(offset=>{
          const k=(offset+6*h)%6
          return Math.round(255*v*(1-s*Math.max(0,Math.min(1,k,4-k))))
        })
        return this.ret(this.color('rgba('+rgb.join(',')+','+a+')'))
      }
      case '_$s7SwiftUI5ColorV_3red5green4blue7opacityA2C13RGBColorSpaceO_S4dtcfC':{
        const rgb=[0,1,2].map(i=>Math.max(0,Math.min(255,Math.round(this.double(i)*255))))
        return this.ret(this.color('rgba('+rgb.join(',')+','+this.double(3)+')'))
      }
      case '_$s7SwiftUI12ProgressViewVA2A05EmptyD0VRs_rlEACyA2EGycAERszrlufC':
        return this.put(this.x(8),this.element('progress'))
      case '_$s7SwiftUI5ImageV10systemNameACSS_tcfC':
        return this.ret(this.element('image',{system:this.str()}))
      case '_$s7SwiftUI5ImageV_6bundleACSS_So8NSBundleCSgtcfC':
        return this.ret(this.element('image',{name:this.str()}))
      case '_$s7SwiftUI18LocalizedStringKeyV13stringLiteralACSS_tcfC':
        return this.ret(this.reg(0),this.reg(1),0,this.emptyArray)
      case '_$s7SwiftUI4TextV_9tableName6bundle7commentAcA18LocalizedStringKeyV_SSSgSo8NSBundleCSgs06StaticI0VSgtcfC':{
        const ref=this.element('text',{text:this.str()})
        return this.ret(ref,0,0,0)
      }
      case '_$s7SwiftUI4TextV18accessibilityLabelyAcA18LocalizedStringKeyVF':{
        // LocalizedStringKey occupies x0...x3, followed by the Text value.
        const node=this.property(this.x(4))
        if(node?.kind==='text')node.accessibility=this.str()
        return this.ret(this.reg(4),this.reg(5),this.reg(6),this.reg(7))
      }
      case '_$s7SwiftUI4TextV18accessibilityLabelyACxSyRzlF':{
        const node=this.page?.elements.at(-1)
        if(node?.kind==='text')node.accessibility=this.stringProtocol(this.x(0),this.x(5))
        return this.ret(this.reg(1),this.reg(2),this.reg(3),this.reg(4))
      }
      case '_$s7SwiftUI4TextVyACxcSyRzlufC':{
        const ref=this.element('text',{text:this.stringProtocol(this.x(0),this.x(1))})
        return this.ret(ref,0,0,0)
      }
    }
    return super.dispatch(name)
  }
}
