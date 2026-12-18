import { Foundation } from './foundation.mjs'
import { hex } from './image.mjs'

export class SwiftUI extends Foundation {
  constructor(uc,bytes,options) {
    super(uc,bytes,options)
    this.windows=[]
    this.states=new Map()
    this.tree=[]
    this.views=[]
    this.environment=new Map()
    this.modifiers=[]
    this.startedModifiers=new Set()
  }
  appMain() {
    const meta=this.x(0),table=this.tables.get(this.ptr(this.x(1)))
    const type=this.describe(meta)
    const init=table?.requirements.get('_$s7SwiftUI3AppPxycfCTq')
    const body=table?.requirements.get('_$s7SwiftUI3AppP4body4BodyQzvgTq')
    if (!init || !body) throw new Error('The SwiftUI.App entry lacks a supported init or body witness')
    this.info('app.main',{type,init:hex(init),body:hex(body)})
    const instance=this.alloc(this.sizeOf(meta))
    this.app={type,meta,instance,init,body}
    this.call(init,{0:meta,8:instance,20:meta,21:0})
    this.inject({type:this.typeAt(meta),meta,value:instance})
    this.info('app.init',{type})
    const scene=this.alloc(0x20000)
    this.call(body,{0:meta,8:scene,20:instance,21:0})
    this.info('app.body',{type,windows:this.windows.length})
    if (!this.windows.length) throw new Error('No supported SwiftUI window was constructed.')
    this.openWindow(this.windows[0])
  }
  openWindow(window) {
    const result=this.alloc(0x20000)
    this.call(window.content,{8:result,20:window.context,21:0})
    this.info('window.content',{result:hex(result)})
    this.render()
  }
  typeAt(meta) {
    let type=this.typesByAddress.get(meta)
    if (!type && meta) {
      type=this.descriptors.get(this.ptr(meta+8))
      if (type) {
        type.meta=meta
        type.key=type.name
        this.typesByAddress.set(meta,type)
      }
    }
    return type
  }
  captureView(meta,source) {
    const type=this.typeAt(meta)
    const desc=this.conformances.get(type?.desc)?.get('_$s7SwiftUI4ViewMp')
    if (!desc) return false
    this.witness(desc,meta)
    const body=this.tables.get(desc).requirements.get('_$s7SwiftUI4ViewP4body4BodyQzvgTq')
    if (!body)return false
    const size=this.sizeOf(meta)
    const value=this.alloc(Math.max(size,16))
    this.copy(value,source,size)
    const item={meta,type,body,value}
    this.views.push(item)
    return true
  }
  inject(item) {
    const {type,value,meta}=item
    const fields=this.fields(type)
    for(let i=0;i<fields.length;i++) {
      const {key,parts}=this.typeName(fields[i].type)
      if(!key.startsWith('[Environment]y') || !parts[1])continue
      const instance=this.environment.get(parts[1].ref)
      const offset=this.u32(meta+type.offsets+i*4)
      if(parts[1].name==='UserInterfaceSizeClass') {
        const {width=393,height=852}=this.options.display||{}
        const horizontal=!/height|vertical/i.test(fields[i].name)
        const regular=horizontal?width>=600:height>=500
        this.put(value+offset,+regular,0)
        this.put8(value+offset+15,1)
        continue
      }
      if(parts[1].name==='ScenePhase') {
        this.put(value+offset,0,0)
        this.put8(value+offset+15,1)
        continue
      }
      if(!instance)continue
      if(offset+9>this.sizeOf(meta))throw new Error('Invalid environment offset for '+type.name)
      this.put(value+offset,instance)
      this.put8(value+offset+8,1)
    }
  }
  value(op) {
    // SwiftUI stacks and modifiers are often initialized inline. Recover a
    // leading custom view from the concrete generic arguments and execute its
    // body on the value that the guest just submitted for copying.
    if ((op==='copy'||op==='take') && this.page) {
      const ref=this.typesByAddress.get(this.x(2))?.typeref
      const match=ref?.key.match(/^\[VStack\]y\[TupleContent\]y(?:\[ModifiedContent\]y)?\[(\w+)\]/)
      if (match) {
        const item=ref.parts.find(p=>p.name===match[1])
        const type=this.descriptors.get(item?.ref)
        if(type && this.conformances.get(type.desc)?.has('_$s7SwiftUI4ViewMp') && !this.views.some(v=>v.type.desc===type.desc)) {
          if(this.captureView(this.resolveType(type),this.x(1))) this.views.at(-1).leading=this.page.type
        }
      }
    }
    return super.value(op)
  }
  payload(value,meta,tag) {
    const ref=this.typeAt(meta)?.typeref
    if (!ref?.key.startsWith('[Storage]y'))return
    const candidates=ref.parts.filter(p=>this.conformances.get(p.ref)?.has('_$s7SwiftUI4ViewMp'))
    // A nested true branch has already emitted its own storage tag.
    // On the outer false branch the last concrete child owns the payload.
    const nested=ref.key.startsWith('[Storage]y[_ConditionalContent]y')
    const selected=nested && candidates.length===3 ? (tag===1?candidates[2]:null)
      : candidates.length===2?candidates[tag]:null
    if(!selected)return
    const t=this.descriptors.get(selected.ref)
    if (this.views.some(v=>v.type.desc===t.desc)) return
    this.captureView(this.resolveType(t),value)
  }
  refresh() {
    this.dirty=false
    const start=this.dirtyFrom??0
    this.dirtyFrom=undefined
    this.tree.length=start
    this.views.length=Math.min(this.views.length,start+1)
    this.modifiers=[]
    this.actions?.clear()
    this.render(start)
  }
  advance() {
    this.begin()
    for(const modifier of this.modifiers) {
      if (modifier.name!=='task' || this.startedModifiers.has(modifier.desc)) continue
      this.startedModifiers.add(modifier.desc)
      this.tasks.push({handle:this.alloc(96),address:this.rel(modifier.desc),size:this.u32(modifier.desc+4),context:modifier.context})
    }
    for (const t of this.tasks) {
      if (this.tasks.length>512) throw new Error('Too many application tasks')
      if (!t.status)this.runTask(t)
    }
    while(this.workQueue.length) {
      const block=this.workQueue.shift()
      this.call(this.ptr(block+16),{0:block,21:0})
    }
    if(this.dirty)this.refresh()
    return this.tree
  }
  render(start=0) {
    for(let i=start;i<this.views.length;i++) {
      if (i>=64)throw new Error('View nesting limit reached')
      this.activeView=i
      const view=this.views[i]
      this.inject(view)
      const page={type:view.type.name,leading:view.leading,elements:[]}
      this.page=page
      this.tree.push(page)
      this.info('view.body',{type:page.type,body:hex(view.body)})
      const output=this.alloc(0x8000)
      this.call(view.body,{0:view.meta,8:output,20:view.value,21:0})
      view.output=output
    }
  }
  lazyState(self) {
    const container=this.typesByAddress.get(this.x(0))
    const offset=container?.name==='LazyState' ? this.u32(this.x(0)+20) : 24
    const id=this.ptr(self+offset)
    let state=this.states.get(id)
    if (!state && !id) {
      const type=this.typesByAddress.get(this.x(0))
      // A stored (non-closure) LazyState can have a nil location before it
      // is installed. Its enum payload starts at offset zero.
      const inner=type?.typeref?.key?.replace(/^\[LazyState\]y/,'').slice(0,-1)||'SSSg'
      const meta=type?.parameter||this.metadata.get(inner)||this.frameworkType(inner,0,inner==='Sb'?1:16)
      const addr=this.alloc(16)
      state={type:meta,value:self}
      this.put(self+offset,addr)
      this.states.set(addr,state)
      state.id=addr
    }
    if (!state) throw new Error('Missing LazyState storage '+hex(id))
    if (!state.value) {
      const size=this.sizeOf(state.type)
      state.value=this.alloc(Math.max(size,32))
      this.call(state.init,{8:state.value,20:state.context,21:0})
      state.id=id
      this.info('state.init',{type:this.describe(state.type)})
    }
    return state
  }
  dispatch(name) {
    switch(name) {
      case '_$s7SwiftUI4ViewPAAE21navigationDestination3for11destinationQrqd__m_qd_0_qd__ctSHRd__AaBRd_0_r0_lF':{
        const source=this.x(20)
        this.modifiers.push({name:'destination',route:this.x(0),content:this.x(1),context:this.x(2),target:this.x(5)})
        this.captureView(this.x(3),source)
        return this.put(this.x(8),source)
      }
      case '_$s7SwiftUI10FocusStateVACySbGycSbRszrlufC':return this.ret(0,this.alloc(16),0)
      case '_$s7SwiftUI15NavigationStackV4path4rootACyxq_GAA7BindingVyxG_q_yXEtcSMRzSkRzSmRzSH7ElementSTRpzrlufC':
      case '_$s7SwiftUI15NavigationStackV4rootACyAA0C4PathVq_Gq_yXE_tcAFRszrlufC':{
        const withPath=name.includes('4path')
        const root=this.x(withPath?1:0),context=this.x(withPath?2:1)
        const value=this.alloc(0x8000)
        const target=this.x(withPath?4:2)
        this.call(root,{8:value,20:context,21:0})
        this.captureView(target,value)
        return this.put(this.x(8),value)
      }
      case '_$s7SwiftUI4ViewPAAE5sheet4item9onDismiss7contentQrAA7BindingVyqd__SgG_yycSgqd_0_qd__cts12IdentifiableRd__AaBRd_0_r0_lF':{
        const sheet={name:'sheet',binding:this.ptr(this.x(0)+8),item:this.x(0)+16,shown:!!this.ptr(this.x(0)+16),content:this.x(3),context:this.x(4)}
        this.modifiers.push(sheet)
        return this.put(this.x(8),this.x(20))
      }
      case '_$s7SwiftUI8BindableVAARlzClE13dynamicMemberAA7BindingVyqd__Gs24ReferenceWritableKeyPathCyxqd__G_tcluig':{
        const desc=this.ptr(this.x(0)+16),dest=this.x(8),self=this.alloc(8)
        this.put(self,this.ptr(this.x(20)))
        const getter=this.rel(desc+32),setter=this.rel(desc+36)
        if((this.u32(desc+24)&0x7000000)!==0x2000000)throw new Error('Unsupported SwiftUI key path component')
        const ref=this.object('Binding',{get:getter,set:setter,root:self})
        this.put(dest,0,ref)
        this.call(getter,{0:self,8:dest+16,21:0})
        return
      }
      case '_$s7SwiftUI8BindableVAARlzC11Observation10ObservableRzlE12wrappedValueACyxGx_tcfC':
        return this.put(this.x(8),this.x(0))
      case '_$s7SwiftUI8BindableV12wrappedValuexvg':return this.ret(this.ptr(this.x(20)))
      case '_$s7SwiftUI8BindableV14projectedValueACyxGvg':return this.put(this.x(8),this.ptr(this.x(20)))
      case '_$s7SwiftUI9LazyStateV14projectedValueAA7BindingVyxGvg':{
        const state=this.lazyState(this.x(20))
        const out=this.x(8)
        this.put(out,0,state.id)
        return this.copy(out+16,state.value,this.sizeOf(state.type))
      }
      case '_$s7SwiftUI9LazyStateV12wrappedValuexvs':{
        const state=this.lazyState(this.x(20))
        this.copy(state.value,this.x(0),this.sizeOf(state.type))
        this.dirty=true
        this.dirtyFrom=this.views.findIndex(v=>this.x(20)>=v.value && this.x(20)<v.value+this.sizeOf(v.meta))
        if (this.dirtyFrom<0) this.dirtyFrom=this.views.findIndex(v=>this.fields(v.type).some((f,i)=>{
          if(!this.typeName(f.type).key.startsWith('[LazyState]'))return false
          const addr=v.value+this.u32(v.meta+v.type.offsets+i*4)
          return this.ptr(addr+24)===state.id
        }))
        if (this.dirtyFrom<0) this.dirtyFrom=undefined
        return
      }
      case '_$s7SwiftUI4ViewPAAE5sheet11isPresented9onDismiss7contentQrAA7BindingVySbG_yycSgqd__yctAaBRd__lF':{
        const source=this.x(20),out=this.x(8),type=this.typeAt(this.x(7))
        const sheet={name:'sheet',binding:this.x(1),shown:!!this.x(2),content:this.x(5),context:this.x(6)}
        this.modifiers.push(sheet)
        if(type?.name==='GeometryReader') {
          this.call(this.ptr(source),{0:this.alloc(64),8:out,20:this.ptr(source+8),21:0})
        } else this.copy(out,source,this.sizeOf(this.x(7)))
        return
      }
      case '_$s7SwiftUI13GeometryProxyV4sizeSo6CGSizeVvg':{
        const {width=393,height=852,top=59,bottom=34,left=0,right=0}=this.options.display||{}
        this.double(0,width-left-right)
        this.double(1,height-top-bottom)
        return
      }
      case '_$s7SwiftUI13GeometryProxyV14safeAreaInsetsAA04EdgeG0Vvg':{
        const {top=59,bottom=34,left=0,right=0}=this.options.display||{}
        ;[top,left,bottom,right].forEach((p,i)=>this.double(i,p))
        return
      }
      case '_$s7SwiftUI29NavigationSplitViewVisibilityV3allACvgZ':return this.put(this.x(8),3)
      case '_$s7SwiftUI4ViewPAAE11environmentyQrqd__SgRld__C11Observation10ObservableRd__lF':{
        const type=this.typeAt(this.x(2))
        if(type?.desc)this.environment.set(type.desc,this.x(0))
        this.captureView(this.x(1),this.x(20))
        return this.put(this.x(8),this.x(20),this.x(0))
      }
      case '_$s7SwiftUI4ViewPAAE8onChange2of7initial_Qrqd___SbyyctSQRd__lF':
      case '_$s7SwiftUI4ViewPAAE8onChange2of7initial_Qrqd___Sbyqd___qd__tctSQRd__lF':
      case '_$s7SwiftUI4ViewPAAE17focusedSceneValueyQrs15WritableKeyPathCyAA13FocusedValuesVqd__SgG_qd__tlF':
      case '_$s7SwiftUI4ViewPAAE22onContinueUserActivity_7performQrSS_ySo06NSUserG0CctF':
      case '_$s7SwiftUI4ViewPAAE9onOpenURL7performQry10Foundation0F0Vc_tF':
        this.modifiers.push({name,context:this.x(20),arg:this.reg(0),action:this.reg(2)})
        return this.put(this.x(8),this.x(20))
      case '_$s7SwiftUI14_TaskModifier2V4name18executorPreference8priority6actionACSS_Sch_pSgScPyyYaYAcntcfC':
        this.modifiers.push({name:'task',task:this.str(),desc:this.x(5),context:this.x(6)})
        return this.put(this.x(8),this.reg(0),this.reg(1),this.reg(5),this.reg(6))
      case '_$sScP13userInitiatedScPvgZ':return this.put8(this.x(8),25)
      case '_$sScP8rawValues5UInt8Vvg':return this.ret(this.byte(this.x(20)))
      case '_$ss23CustomStringConvertibleP11descriptionSSvgTj':return this.ret(...this.pair(String(this.word(this.x(20)))))
      case '_$s7SwiftUI9AlignmentV6centerACvgZ':return this.ret(0,0)
      case '_$s7SwiftUI19HorizontalAlignmentV6centerACvgZ':
      case '_$s7SwiftUI17VerticalAlignmentV6centerACvgZ':return this.ret(0)
      case '_$s7SwiftUI17OpacityTransitionVACycfC':return this.put8(this.x(8),1)
      case '_$s7SwiftUI13AnyTransitionVyACxcAA0D0RzlufC':return this.ret(this.object('AnyTransition'))
      case '_$s7SwiftUI13AnyShapeStyleVyACxcAA0dE0RzlufC':return this.ret(this.object('AnyShapeStyle'))
      case '_$s7SwiftUI15SafeAreaRegionsV3allACvgZ':return this.ret(3)
      case '_$s7SwiftUI4EdgeO3SetV3allAEvgZ':return this.ret(15)
      case '_$s7SwiftUI9AnimationV6spring8response15dampingFraction13blendDurationACSd_S2dtFZ':
        return this.ret(this.object('Animation',{duration:this.double(0)}))
      case '_$s7SwiftUI11WindowGroupV2id3for7contentACyAA09PresentedC7ContentVyqd__qd_0_GGSS_qd__mqd_0_AA7BindingVyqd__SgGctcAIRszSeRd__SERd__SHRd__AA4ViewRd_0_r0_lufC':{
        const window={id:this.str(),content:this.x(3),context:this.x(4),type:this.x(6)}
        this.windows.push(window)
        this.info('window.group',{id:window.id,content:hex(window.content),type:this.describe(window.type)})
        this.put(this.x(8),window.content,window.context)
        return
      }
      case '_$s7SwiftUI5ScenePAAE8commands7contentQrqd__yXE_tAA8CommandsRd__lF':
        this.commands={content:this.x(0),context:this.x(1)}
        return this.copy(this.x(8),this.x(20),16)
      case '_$s7SwiftUI14BackgroundTaskV10appRefreshyACyytytGSSFZ':
        this.info('background.refresh',{id:this.str()})
        return this.put(this.x(8),this.reg(0),this.reg(1))
      case '_$s7SwiftUI5ScenePAAE14backgroundTask_6actionQrAA010BackgroundE0Vyqd__qd_0_G_qd_0_qd__YaYbcts8SendableRd__sAIRd_0_r0_lF':
        return this.copy(this.x(8),this.x(20),16)
      case '_$s7SwiftUI11_TupleSceneVyACyxGxcfC':return this.copy(this.x(8),this.x(0),16)
      case '_$s7SwiftUI11EnvironmentVyACyxGxmcRlzC11Observation10ObservableRzlufC':
        return this.ret(this.reg(0),0)
      case '_$s7SwiftUI9LazyStateV12wrappedValuexvg':{
        const self=this.x(20),out=this.x(8)
        const state=this.lazyState(self)
        return this.copy(out,state.value,this.sizeOf(state.type))
      }
      case '_$s7SwiftUI3AppPAAE4mainyyFZ':return this.appMain()
      case '_$s7SwiftUI9LazyStateV12wrappedValueACyxGxyXA_tcfC':{
        const p=this.x(8)
        const id=this.alloc(32)
        this.states.set(id,{init:this.x(0),context:this.reg(1),type:this.x(2)})
        const offset=Math.max(24,Math.ceil((this.sizeOf(this.x(2))+1)/8)*8)
        this.put(p,this.reg(0),this.reg(1),0)
        this.put(p+offset,id)
        return
      }
      case '_$s7SwiftUI28UIApplicationDelegateAdaptorVyACyxGxmcfC':{
        const ptr=this.object(this.objName(this.x(1)),undefined,this.x(1))
        this.put(this.x(8),ptr,this.x(1))
        return
      }
      case '_$s7SwiftUI11WindowGroupV2id5title11lazyContentACyxGSSSg_AA4TextVSgxyctcfC':{
        const window={id:this.str(),content:this.x(6),context:this.x(7),type:this.ptr(this.x('SP'))}
        this.windows.push(window)
        this.info('window.group',{id:window.id,content:hex(window.content),type:this.describe(window.type)})
        this.put(this.x(8),window.content,window.context)
        return
      }
    }
    return super.dispatch(name)
  }
}
