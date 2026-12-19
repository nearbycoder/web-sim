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
  activate(id) {return this.sendControl(id,false)}
  sendControl(id,editing,text) {
    const action=this.actions.get(id)
    if(!editing && ((action && !action.input && !action.selection && action.toggle===undefined &&
        !action.share && !action.copySelection && !action.url && !action.menu) ||
        (!action && (this.alert || this.uiKit)))) {
      this.bumpMutation()
    }
    const scope={guest:this,action,id,text}
    if(viewCall(scope,views.dispatch_control,id??0,editing))return this.advance()
    return scope.result
  }
  get backTarget() {
    const sheet=this.activeSheet
    return views.back_target(this.activePicker,this.alert,this.menu,this.directDestination,this.presentedDestination,
      this.navigation?.count,sheet&&!sheet.dismissDisabled)
  }
  get canGoBack() {return !!this.backTarget}
  back() {
    this.bumpMutation()
    const target=this.backTarget
    if(target&&viewCall({guest:this},views.dispatch_back,target))this.advance()
  }
  pullRefresh(id=0) {
    if(!Number.isSafeInteger(id)||id<0)return
    this.bumpMutation()
    if(viewCall(this,views.pull_refresh,id,this.alert||this.activePicker||this.menu))this.advance()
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
