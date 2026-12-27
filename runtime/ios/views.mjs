import { swift, swiftCall } from './swift-wasm.mjs'
import { views, viewCall } from './views-wasm.mjs'
import { Pickers } from './pickers.mjs'

// SwiftUI primitives bridge to value objects and render instructions. This
// consumes the app's constructor arguments, including Swift small strings,
// rather than using localized resource searches to guess what is visible.
export class Views extends Pickers {
  constructor(uc,bytes,options) {
    super(uc,bytes,options)
    this.colors=[]
    this.actions=new Map()
    this.scrollMetrics=null
    this.scrollPhase=0
    this._animSeq=0
    this._pendingAnimation=null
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
    return viewCall({guest:this,text,value},views.create_field,kind,binding)
  }
  addOption(node,source) {
    viewCall({guest:this,node},views.picker_option,source)
  }
  observeCopy(meta,source,target,take,entry) {
    if(this.page?.type==='Picker') {
      const type=entry??this.typeAt(meta),ref=type?.typeref
      const offset=ref&&(ref.pickerTag??=views.picker_tag_offset(ref.key))
      if(offset||take&&type?.name==='Label')viewCall(this,views.copy_picker_tag,meta,source,target,offset??0)
    }
    super.observeCopy(meta,source,target,take,entry)
  }
  setBinding(id,p,size) {
    viewCall(this,views.write_binding,id,p,size)
  }
  input(id,text) {return this.sendControl(id,true,text)}
  selectText(id,selectedRange) {
    return Number.isSafeInteger(id)&&id>0&&!!selectedRange&&viewCall({guest:this,selectedRange},views.select_text,id)
  }
  canvasStroke(id,points) {
    if(!Number.isSafeInteger(id)||id<=0||!Array.isArray(points))return false
    return viewCall({guest:this,points},views.commit_canvas,id)
  }
  activate(id,inputAccessory) {return this.sendControl(id,false,undefined,inputAccessory)}
  setSlider(id,ratio) {
    if(!Number.isSafeInteger(id)||id<=0||typeof ratio!=='number'||!Number.isFinite(ratio))return false
    const clamped=Math.max(0,Math.min(1,ratio))
    const action=this.actions.get(id)
    if(action?.slider) {
      const low=typeof action.min==='number'&&Number.isFinite(action.min)?action.min:0
      const high=typeof action.max==='number'&&Number.isFinite(action.max)?action.max:1
      const target=low+clamped*(high-low)
      this.input(id,String(target))
      return true
    }
    return !!this.setUIKitSlider?.(id,clamped)
  }
  deliverOpenURL(rawUrl) {
    if(typeof rawUrl!=='string'||!rawUrl.trim())return false
    const url=rawUrl.trim()
    this.begin()
    this.bumpMutation()
    let handled=false
    // 1. SwiftUI View.onOpenURL(perform:) modifiers
    const openMods=(this.modifiers||[]).filter(m=>
      m?.name==='_$s7SwiftUI4ViewPAAE9onOpenURL7performQry10Foundation0F0Vc_tF'||m?.name==='openURL'
    )
    for(const m of openMods) {
      const fn=m.openURLFn||(typeof m.arg==='bigint'?Number(m.arg):m.arg)||m.content
      if(!fn)continue
      const ctx=m.openURLCtx??(typeof m.arg1==='bigint'?Number(m.arg1):m.arg1)??m.context??0
      const urlObj=this.object('NSURL',url)
      const slot=this.alloc(8)
      this.put(slot,urlObj)
      try {
        this.call(fn,{0:slot,20:ctx,21:0})
        handled=true
      } catch {}
    }
    // 2. UIKit UIApplicationDelegate.application(_:open:options:)
    const delegate=this.uiKit?.delegate||this._appDelegate
    if(delegate) {
      const app=this.uiKit?.app||this.sharedObject('UIApplication')
      const urlObj=this.object('NSURL',url)
      const opts=this.object('NSDictionary',Object.create(null))
      const cls=this.objects.get(delegate)?.cls||(this.ptr?this.ptr(delegate):0)
      const trySel=(sel,args)=>{
        if(!cls)return false
        let m
        try { m=this.method(cls,sel) } catch { return false }
        if(!m?.imp)return false
        const regs={0:delegate,1:m.sel,21:0}
        args.forEach((v,i)=>{regs[2+i]=v})
        const [r0]=this.call(m.imp,regs)
        return r0!==0n
      }
      if(trySel('application:openURL:options:',[app,urlObj,opts])||
         trySel('application:openURL:sourceApplication:annotation:',[app,urlObj,0,0])) {
        handled=true
      }
    }
    this.info?.('device.open_url',{url,handled})
    if(handled)this.advance()
    return handled
  }
  deliverShake() {
    this.begin()
    this.bumpMutation()
    let handled=false
    const subtype=1 // UIEventSubtypeMotionShake
    const eventObj=this.object('UIEvent',{type:1,subtype})
    const candidates=[]
    const add=p=>{if(p&&!candidates.includes(p))candidates.push(p)}
    add(this.firstResponder)
    const ctrl=this.uiKit?.controller
    if(ctrl) {
      add(this.objects.get(ctrl)?.view)
      add(ctrl)
    }
    add(this.uiKit?.window)
    add(this.uiKit?.delegate)
    const seen=new Set()
    for(const start of candidates) {
      let cur=start
      for(let hop=0;hop<32&&cur&&!seen.has(cur);hop++) {
        seen.add(cur)
        const rec=this.objects.get(cur)
        const cls=rec?.cls
        if(cls) {
          for(const sel of ['motionBegan:withEvent:','motionEnded:withEvent:']) {
            let m
            try { m=this.method(cls,sel) } catch { m=null }
            if(m?.imp) {
              this.call(m.imp,{0:cur,1:m.sel,2:subtype,3:eventObj,21:0})
              handled=true
            }
          }
        }
        cur=rec?.parent||0
      }
    }
    this.info?.('device.shake',{subtype,handled})
    if(handled)this.advance()
    return handled
  }
  sendControl(id,editing,text,inputAccessory) {
    const action=this.actions.get(id)
    if(!editing && ((action && !action.custom && !action.input && !action.selection && action.toggle===undefined &&
        !action.share && !action.copySelection && !action.url && !action.menu) ||
        (!action && (this.alert || this.uiKit)))) {
      this.bumpMutation()
    }
    const scope={guest:this,action,id,text,inputAccessory}
    if(viewCall(scope,views.dispatch_control,id??0,editing))return this.advance()
    return scope.result
  }
  get backTarget() {
    const sheet=this.activeSheet
    return views.back_target(this.activePicker,this.alert,this.menu,this.directDestination,this.presentedDestination,
      this.navigation?.count,sheet&&!sheet.dismissDisabled,!sheet&&this.splitBack)
  }
  get canGoBack() {
    if(this.backTarget)return true
    const nav=this.uiKit?.activeNav
    return !!(nav&&(this.objects.get(nav)?.viewControllers?.length>1))
  }
  back() {
    this.bumpMutation()
    const target=this.backTarget
    if(target&&viewCall({guest:this},views.dispatch_back,target)){this.advance();return}
    const nav=this.uiKit?.activeNav
    const rec=nav&&this.objects.get(nav)
    if(rec?.viewControllers?.length>1&&rec.backActionId)this.activateUIKit(rec.backActionId)
  }
  pullRefresh(id=0) {
    if(!Number.isSafeInteger(id)||id<0)return
    this.bumpMutation()
    if(viewCall(this,views.pull_refresh,id,this.alert||this.activePicker||this.menu))this.advance()
  }
  timelineIntervalMs() {
    let min=0
    for(const m of this.modifiers||[]) {
      if(m?.name==='timeline'&&typeof m.intervalMs==='number'&&Number.isFinite(m.intervalMs)&&m.intervalMs>0) {
        const clamped=Math.max(100,Math.min(3600000,Math.round(m.intervalMs)))
        if(!min||clamped<min)min=clamped
      }
    }
    return min
  }
  tickTimelines() {
    let earliest=Infinity
    for(const m of this.modifiers||[]) {
      if(m?.name==='timeline'&&typeof m.intervalMs==='number'&&m.intervalMs>0) {
        const owner=Number.isSafeInteger(m.owner)?m.owner:0
        if(owner<earliest)earliest=owner
      }
    }
    if(!Number.isFinite(earliest))return false
    this.begin()
    this.bumpMutation()
    this.markDirtyFrom(earliest)
    this.advance()
    return true
  }
  updateScrollGeometry(metrics={}) {
    const phases={idle:0,tracking:1,interacting:2,decelerating:3,animating:4}
    const {phase,...rest}=metrics
    this.scrollMetrics={...(this.scrollMetrics||{}),...rest}
    this._scrollGen=(this._scrollGen|0)+1
    this.begin()
    this.bumpMutation()
    if(phase!==undefined) {
      const next=typeof phase==='string'?(phases[phase]??0):(phase&255)
      const prev=this.scrollPhase??0
      if(next!==prev) {
        this.scrollPhase=next
        for(const m of this.modifiers.filter(m=>m.name==='scrollPhase'&&m.action)) {
          this.call(m.action,{0:prev,1:next,20:m.context||0,21:0})
        }
      }
    }
    const geoMods=this.modifiers.filter(m=>m.name==='scrollGeometry'&&m.transform&&m.action&&m.type)
    if(geoMods.length) {
      const proxy=this.alloc(64)
      for(const m of geoMods) {
        const size=m.size||this.sizeOf(m.type)
        if(!size||size>65536)continue
        const nextVal=this.alloc(Math.max(8,size))
        this.call(m.transform,{0:proxy,8:nextVal,20:m.context||0,21:0})
        const prevVal=m.lastValue||nextVal
        const prevBytes=this.read(prevVal,size),nextBytes=this.read(nextVal,size)
        let same=prevVal!==nextVal&&prevBytes.length===nextBytes.length
        if(same)for(let i=0;i<size;i++)if(prevBytes[i]!==nextBytes[i]){same=false;break}
        m.lastValue=nextVal
        if(!same)this.call(m.action,{0:prevVal,1:nextVal,20:m.write||0,21:0})
      }
    }
    return this.advance()
  }
  openMenu(action) {
    this.bumpMutation()
    const scope={guest:this,action}
    try {viewCall(scope,views.open_menu)}
    finally {viewCall(scope,views.finish_menu)}
  }
  closeMenu() {
    if(this.menu){viewCall(this,views.close_menu)}
  }
  savedContext(context) {
    // Swift passes nonescaping builders in stack storage. A menu may be
    // opened after that frame returns, so retain the capture and any inline
    // pointers to other local captures, independently of the CPU stack.
    return swiftCall(this,swift.saved_context,context,this.x(29))
  }
}
