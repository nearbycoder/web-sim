import { SwiftUI } from './swiftui.mjs'
import { hex } from './image.mjs'

// SwiftUI primitives bridge to value objects and render instructions. This
// consumes the app's constructor arguments, including Swift small strings,
// rather than using localized resource searches to guess what is visible.
export class Views extends SwiftUI {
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
  activate(id) {
    const action=this.actions.get(id)
    if(!action)throw new Error('The selected control is no longer visible')
    this.begin()
    this.info('action',{id,callback:hex(action.action)})
    this.call(action.action,{0:action.item||0,8:this.alloc(256),20:action.context,21:0})
    this.advance()
  }
  button(action,context,label,closure,result) {
    const index=this.actions.size+1
    this.actions.set(index,{action,context})
    const ref=this.element('button',{action:index,children:[]})
    const button=this.property(ref)
    const page=this.page
    this.page={type:'Label',elements:button.children}
    this.call(label,{8:this.alloc(32768),20:closure,21:0})
    this.page=page
    this.put(result,ref,action,context)
  }
  dispatch(name) {
    const alignment=name.match(/^_\$s7SwiftUI(?:19Horizontal|17Vertical|9)AlignmentV\d+([a-zA-Z]+)ACvgZ$/)
    if(alignment) {
      const h=/leading/i.test(alignment[1])?1:/trailing/i.test(alignment[1])?2:0
      const v=/top/i.test(alignment[1])?1:/bottom/i.test(alignment[1])?2:0
      return name.includes('Vertical')?this.ret(v):this.ret(h,v)
    }
    switch(name) {
      case '_$s7SwiftUI7ForEachVAA7Element_2IDQZRs_s12IdentifiableADRpzrlE6create_7contentACyxq_q0_Gx_q0_AHctFZ':{
        const array=this.ptr(this.x(0)),callback=this.x(1),context=this.x(2)
        const type=this.typeAt(this.x(3))?.typeref
        const desc=this.descriptors.get(type?.parts[0]?.ref)
        const count=this.ptr(array+16)
        if(count>512 || !desc)throw new Error('Unsupported Swift collection '+type?.key?.slice(0,80))
        const meta=this.resolveType(desc)
        const stride=this.ptr(this.ptr(meta-8)+72)
        const buffer=this.alloc(4096)
        for(let i=0;i<count;i++) {
          const item=array+32+i*stride
          const first=this.page.elements.length
          this.call(callback,{0:item,8:buffer,20:context,21:0})
          if(this.page.binding && this.page.elements[first]) {
            const node=this.page.elements[first]
            const selected=this.page.selection
            node.selected=this.strAt(item)===this.strAt(selected)
            const action=this.actions.size+1
            this.actions.set(action,{action:this.page.binding.set,context:this.page.binding.write,item})
            node.action=action
          }
        }
        return this.put(this.x(8),array,callback,context)
      }
      case '_$s7SwiftUI7BindingV3get3setACyxGxyc_yxctcfC':{
        const binding={get:this.x(0),read:this.x(1),set:this.x(2),write:this.x(3),type:this.x(4)}
        const dest=this.x(8)
        const ref=this.object('Binding',binding)
        this.put(dest,0,ref)
        this.call(binding.get,{8:dest+16,20:binding.read,21:0})
        return
      }
      case '_$s7SwiftUI6PickerVA2A4TextVRszrlE_9selection7contentACyAEq_q0_GAA18LocalizedStringKeyV_AA7BindingVyq_Gq0_yXEtcfC':{
        const page=this.page
        const binding=this.x(4)
        const value=this.ptr(binding+8)
        const ref=this.element('picker',{text:this.str(),children:[]})
        const picker=this.property(ref)
        this.page={type:'Picker',elements:picker.children,binding:this.property(value),selection:binding+16}
        this.call(this.x(5),{8:this.alloc(16384),20:this.x(6),21:0})
        this.page=page
        this.put(this.x(8),ref)
        return
      }
      case '_$s7SwiftUI20SegmentedPickerStyleVACycfC':return this.put8(this.x(8),0)
      case '_$s7SwiftUI4ViewPAAE11pickerStyleyQrqd__AA06PickerE0Rd__lF':return this.copy(this.x(8),this.x(20),8)
      case '_$s7SwiftUI4ViewPAAE23accessibilityIdentifieryAA15ModifiedContentVyxAA31AccessibilityAttachmentModifierVGSSF':
      case '_$s7SwiftUI4ViewPAAE18accessibilityLabelyAA15ModifiedContentVyxAA31AccessibilityAttachmentModifierVGAA18LocalizedStringKeyVF':{
        const node=this.page?.elements.at(-1)
        if(node)node[name.includes('Identifier')?'identifier':'accessibility']=this.str()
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
        return this.button(this.x(0),this.x(1),this.x(2),this.x(3),this.x(8))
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
      case '_$s7SwiftUI4TextVyACxcSyRzlufC':{
        const ref=this.element('text',{text:this.strAt(this.x(0))})
        return this.ret(ref,0,0,0)
      }
    }
    return super.dispatch(name)
  }
}
