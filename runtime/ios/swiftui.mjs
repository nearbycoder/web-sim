import { views, viewCall, viewOperation, viewValue } from './views-wasm.mjs'
import { Sheets } from './sheets.mjs'
import { swift, swiftValue } from './swift-wasm.mjs'
import makeSwiftUIBridge from '../wasm/ios-swiftui-bridge.mjs'

// Stateless pure helpers compiled from blood/ios-swiftui-bridge. The same
// implementation backs both SwiftUI's adapter and the inherited Views helpers.
const swiftUIBridge = makeSwiftUIBridge()

export class SwiftUI extends Sheets {
  #memo = { pure: new Map(), tracked: new Map(), observations: new Map(), fields: new Map() }
  _mutationGen = 0
  _scrollGen = 0
  #bodyFlags = null
  constructor(uc,bytes,options) {
    // One guest transaction can decode an entire stream and rebuild both
    // navigation columns. Keep a finite call/instruction and wall-clock cap.
    super(uc,bytes,{maxCalls:1500000,budget:30000000,...options})
    this.buffers=[]
    this.clearBuffer=new Uint8Array(65536)
    this.windows=[]
    this.states=new Map()
    this._slotGen=new Map()
    this.tree=[]
    this.views=[]
    this.environment=new Map()
    this.modifiers=[]
    this.startedModifiers=new Map()
    this.appearanceLayouts=new Map()
    this.tabSelections=new Map()
    this.disclosureStates=new Map()
    this.focusStates=new Map()
    this.sceneStorage=new Map()
    this._obsTrackStack=[]
    this._obsTrackListeners=new Map()
    this._tabContext=null
    this._namespaceSeq=1
    this._speechAuthStatus=2
    this._appIntents=[]
    this._eventKit={ events: [], calendars: null, eventAuth: 3, reminderAuth: 3, nextId: 1 }
    this._systemLanguageModel=0
  }
  symbol(name) {
    if (views.needs_view_trap(name)) {
      let p = this.symbols.get(name)
      if (!p) {
        p = super.symbol('__view_trap:' + name)
        this.symbols.delete('__view_trap:' + name)
        this.symbols.set(name, p)
        this.names.set(p, name)
      }
      return p
    }
    const p = super.symbol(name)
    if (name.startsWith('_$s16FoundationModels') && name.endsWith('FWC')) {
      viewCall(this,views.model_tag,name,p)
    }
    return p
  }
  bumpMutation() { this._mutationGen = (this._mutationGen | 0) + 1 }
  noteStateMutation(id) {
    if (id !== undefined && this._slotGen) this._slotGen.set(id, (this._slotGen.get(id) || 0) + 1)
    else this.bumpMutation()
  }
  notePrefMutation(key) {
    if (key !== undefined && this._slotGen) this._slotGen.set('pref:' + key, (this._slotGen.get('pref:' + key) || 0) + 1)
    else this.bumpMutation()
  }
  noteObservationMutation(reg) {
    if (reg) this.#memo.observations.set(reg, (this.#memo.observations.get(reg) || 0) + 1)
    else this.bumpMutation()
  }
  noteStateRead(id) {
    if (this.#bodyFlags) {
      this.#bodyFlags.dynamic = true
      ;(this.#bodyFlags.states ??= new Set()).add(id)
    }
  }
  notePrefRead(key) {
    if (this.#bodyFlags) {
      this.#bodyFlags.dynamic = true
      ;(this.#bodyFlags.states ??= new Set()).add('pref:' + key)
    }
  }
  noteNewState() {
    if (this.#bodyFlags) {
      this.#bodyFlags.dynamic = true
      this.#bodyFlags.newState = true
    }
  }
  noteDarkRead() {
    if (this.#bodyFlags) this.#bodyFlags.readsDark = true
  }
  noteBodyTracked() {
    if (this.#bodyFlags) this.#bodyFlags.dynamic = true
  }
  noteBodyDynamic(isTime = false) {
    if (this.#bodyFlags) {
      this.#bodyFlags.dynamic = true
      this.#bodyFlags.opaque = true
      if (isTime) this.#bodyFlags.time = true
    }
  }
  clearMemo() { viewCall({guest:this,memo:this.#memo},views.reset_memo) }
  collectHeap(force = false) {
    const collected = super.collectHeap(force)
    if (collected) this.clearMemo()
    return collected
  }
  // View builder results are transient. Keep one indirect-result buffer
  // per nesting level, copying concrete guest values before reusing it.
  resultBuffer() {
    const value=this.buffers[this.depth]??=this.alloc(this.clearBuffer.length)
    this.write(value,this.clearBuffer)
    return value
  }
  typeAt(meta) {
    const type=this.typesByAddress.get(meta)
    return type||!meta?type:swiftValue(this,swift.resolve_type_at,meta)
  }
  captureView(meta,source) {
    if(!meta)return false
    const ref=this.typesByAddress.get(meta)?.typeref
    const child=ref&&(ref.equatableChild??=views.equatable_child(ref.key))
    return viewCall(this,views.capture_result,meta,source,child?ref.parts[child]?.ref??0:0)
  }
  inject(item) {
    viewCall({guest:this,item,fields:this.fields(item.type),memo:this.#memo},views.mount_properties)
  }
  optionalStorage(meta) {
    const ref=this.typesByAddress.get(meta)?.typeref
    return ref&&(ref.optionalStorage??=views.storage_optional(ref.key))
  }
  observeCopy(meta,source,target,take,entry) {
    // Avoid a Wasm entry on ordinary witness copies. This structural
    // classification is immutable once the type has been registered.
    if(this.page&&entry) {
      const ref=entry.typeref
      const leading=ref&&(ref.leadingChild??=views.leading_child(ref.key))
      if(leading||entry.inlineAppearances||entry.inlineTail||entry.paddedView)
        viewCall({guest:this,entry},views.observe_builder,meta,source,leading??0)
    }
    super.observeCopy(meta,source,target,take,entry)
  }
  payload(value,meta,tag) {
    const entry=this.typeAt(meta),ref=entry?.typeref
    if(ref)viewCall({guest:this,entry,ref},views.capture_payload,value,ref.key,tag)
  }
  refresh() {
    if(this.uiKit)return this.refreshUIKit()
    if(this.menu)this.closeMenu()
    const prior=this.redrawing
    try {viewCall(this,views.rebuild)}
    finally {this.redrawing=prior}
  }
  advance() {
    this.begin()
    const result=viewCall(this,views.settle)
    if(result===1)return this.tree
    if(result===2)throw new Error('Too many application tasks')
    throw new Error('SwiftUI tasks did not settle')
  }
  reconcileTasks() {
    if(this.tasksChanged)viewCall(this,views.bind_tasks)
  }
  renderBody(view,page) {
    const parent=this.#bodyFlags
    const scope={guest:this,memo:this.#memo,view,page,parent,navigation:this.navigation}
    if(viewCall(scope,views.prepare_body))return scope.output
    this.#bodyFlags=scope.flags
    let output
    try {output=viewCall(scope,views.render_body,this.activeView,view.actionStart)}
    finally {
      this.#bodyFlags=parent
      if(parent)viewCall(scope,views.inherit_body)
    }
    if(scope.entry)viewCall(scope,views.record_body)
    return output
  }
  render(start=0) {
    const replaced=this.beginSheets(start)
    if(!viewCall(this,views.mount_children,start))throw new Error('View nesting limit reached')
    this.renderSheets(start,replaced)
  }
  mountView(i) {
    viewCall({guest:this,view:this.views[i],memo:this.#memo},views.mount_view,i)
  }
  captureAppearances(meta,source,allowSingle=false) {
    const entry=this.typesByAddress.get(meta),view=this.building
    if(!view||!entry)return
    const ref=entry.typeref
    if(!entry.appearancePair&&!(allowSingle&&ref&&((ref.appearances??=views.appearance_mask(ref.key))&1)))return
    viewCall({guest:this,view},views.capture_appearances,meta,source,entry.appearancePair)
  }
  sameScalarState(state,source,size) {
    const type=this.typesByAddress.get(state.type)
    const same=viewCall(this,views.same_scalar_value,type?.name||'',type?.desc,state.value,source,size)
    if(!same)this.noteStateMutation(state.id)
    return same
  }

  // --- Shared SwiftUI helpers ---
  markDirtyFrom(owner = 0) {
    if (this.foundation) this.foundation.run('mark_dirty', owner)
    else {
      this.dirtyFrom = this.dirty ? Math.min(this.dirtyFrom || 0, owner) : owner
      this.dirty = true
    }
  }
  nextActionId() {
    return this.actions.size + (this.menu?.offset || 0) + 1
  }
  param(index) {
    return index < 8 ? this.x(index) : this.ptr(this.x('SP') + (index - 8) * 8)
  }
  readFloatAt(ptr, size = 8) {
    if (!ptr) return 0
    return size === 4 ? this.view(ptr, 4).getFloat32(0, true) : this.view(ptr, 8).getFloat64(0, true)
  }
  writeFloatAt(ptr, value, size = 8) {
    const buf = new ArrayBuffer(size === 4 ? 4 : 8)
    const dv = new DataView(buf)
    if (size === 4) dv.setFloat32(0, value, true)
    else dv.setFloat64(0, value, true)
    this.write(ptr, new Uint8Array(buf))
  }
  readInt64At(ptr) {
    return ptr ? Number(BigInt.asIntN(64, this.word(ptr))) : 0
  }
  writeInt64At(ptr, value) {
    this.put(ptr, BigInt.asUintN(64, BigInt(Math.trunc(value))))
  }
  isFloatType(meta) { return viewCall(this,views.float_type,meta??0) }
  readStringProto(p,meta) { return viewValue(this,views.indirect_string,p??0,meta??0) }
  evalTempElements(fn,ctx) { return viewValue(this,views.temporary_elements,fn??0,ctx??0) }
  extractLabelInfo(elements) { return viewValue({guest:this,elements},views.extract_label) }
  targetNode(p) { return viewValue(this,views.target_node,p??0)??null }
  readBinding(p,size=8) { return viewValue(this,views.binding_snapshot,p??0,size) }
  readNumericBinding(p,meta=0) { return viewValue(this,views.numeric_binding,p??0,meta) }
  readBoolBinding(id,fallback=0) { return viewCall(this,views.bool_binding,id??0,fallback) }

  // --- Pure bridge helpers: identity, modifiers, geometry, accessibility ---
  viewIdentity(type,key='',index=0) {
    return swiftUIBridge.view_identity(String(type??''),String(key??''),Math.max(0,Math.trunc(Number(index)||0)))
  }
  viewIdentityHash(type,key='',index=0) {
    return swiftUIBridge.view_identity_hex(String(type??''),String(key??''),Math.max(0,Math.trunc(Number(index)||0)))
  }
  structuralHash(data) {
    return swiftUIBridge.structural_hash_hex(String(data??''))
  }
  normalizeViewNode(kind,label='',identifier='') {
    return JSON.parse(swiftUIBridge.normalize_view_node(String(kind??''),String(label??''),String(identifier??'')))
  }
  resolveColorCSS(css,opacity) {
    const text=String(css??'')
    if (opacity===undefined||opacity===null) return swiftUIBridge.resolve_color(text)
    return swiftUIBridge.color_opacity(text,Number.isFinite(Number(opacity))?Number(opacity):1)
  }
  resolveModifierDescriptor(name,enabled=true,amount=0,width=0,height=0) {
    return JSON.parse(swiftUIBridge.resolve_modifier(String(name??''),!!enabled,
      Number.isFinite(Number(amount))?Number(amount):0,
      Number.isFinite(Number(width))?Number(width):0,
      Number.isFinite(Number(height))?Number(height):0))
  }
  resolveFrameGeometry(availableWidth,availableHeight,width=-1,height=-1,
                       minWidth=-1,minHeight=-1,maxWidth=-1,maxHeight=-1) {
    const num=(value,fallback)=>Number.isFinite(Number(value))?Number(value):fallback
    return JSON.parse(swiftUIBridge.resolve_frame(num(availableWidth,0),num(availableHeight,0),
      num(width,-1),num(height,-1),num(minWidth,-1),num(minHeight,-1),num(maxWidth,-1),num(maxHeight,-1)))
  }
  resolveInsets(top=0,right=top,bottom=top,left=right) {
    const num=(value,fallback)=>Number.isFinite(Number(value))?Number(value):fallback
    return JSON.parse(swiftUIBridge.resolve_edge_insets(num(top,0),num(right,0),num(bottom,0),num(left,0)))
  }
  accessibilityRole(kind) {
    return swiftUIBridge.accessibility_role(String(kind??''))
  }
  accessibilityRecords(root) {
    const text=value=>value==null?'':String(value)
    const num=(value,fallback=0)=>Number.isFinite(Number(value))?Number(value):fallback
    const field=value=>text(value).replace(/[\t\r\n]+/g,' ').trim()
    const roots=root===undefined?(this.tree?.length?this.tree:(this.page?[this.page]:[])):root
    const lines=[]
    const visit=node=>{
      if (!node) return
      if (Array.isArray(node)) { for (const item of node) visit(item); return }
      if (typeof node!=='object') return
      if (node.kind===undefined&&node.type!==undefined&&node.elements!==undefined) {
        visit(node.elements)
        return
      }
      const kind=text(node.kind??node.type??'group')
      const flags=Number(swiftUIBridge.accessibility_traits(kind,
        (node.selected?2:0)|(node.disabled?4:0)|(node.hidden?8:0)))
      const x=num(node.x??node.bounds?.x),y=num(node.y??node.bounds?.y)
      const width=num(node.width??node.bounds?.width),height=num(node.height??node.bounds?.height)
      lines.push([field(kind),field(node.text??node.title??node.placeholder??node.label??''),
        field(node.value??''),field(node.identifier??node.accessibilityIdentifier??''),
        String(flags),String(x),String(y),String(width),String(height)].join('\t'))
      for (const key of ['children','elements','leading','trailing','menu','tabs','rows','items']) {
        if (node[key]) visit(node[key])
      }
      if (node.alert?.elements) visit(node.alert.elements)
    }
    visit(roots)
    return lines.join('\n')
  }
  accessibilityTree(root,options={}) {
    const records=this.accessibilityRecords(root)
    return JSON.parse(options?.includeHidden?swiftUIBridge.accessibility_tree_all(records):swiftUIBridge.accessibility_tree(records))
  }
  accessibilitySummary(root) {
    return JSON.parse(swiftUIBridge.accessibility_summary(this.accessibilityRecords(root)))
  }

  // --- 1. Swift Observation (@Observable / ObservationRegistrar) ---
  obsInit() { this.uiFramework(73) }
  obsAccess() { this.uiFramework(74) }
  obsWillSet() { this.uiFramework(75) }
  fireObservationTracking(reg) { viewCall(this,views.fire_observation,reg) }
  invalidateObservation(reg) {
    if(reg===undefined)this.uiFramework(76)
    else viewCall(this,views.invalidate_observer,reg)
  }
  obsWithMutation() { this.uiFramework(77) }
  obsWithTracking() { this.uiFramework(78) }

  resolveColorHandle(handle) { return viewValue(this,views.color_handle,handle??0) }
  resolveGlassShape(meta,p) { return viewValue(this,views.glass_shape,meta??0,p??0) }
  readGlassStruct(p) { return viewValue(this,views.glass_struct,p??0) }
  readHashableId(p,meta,optional) { return viewValue(this,views.hashable_id,p??0,meta??0,!!optional)??null }

  // Direct entry points share the same Oil handlers as imported symbols.
  uiControl(op,name='') { viewOperation({guest:this,name},views.supplementary_control,op) }
  tabViewOp(name) { this.uiControl(0,name) }
  tabEntryOp(name) { this.uiControl(1,name) }
  tabItemOp() { this.uiControl(2) }
  tagOp(name) { this.uiControl(3,name) }
  badgeOp(name) { this.uiControl(4,name) }
  sliderOp(name) { this.uiControl(5,name) }
  stepperOp(name) { this.uiControl(6,name) }
  disclosureOp(name) { this.uiControl(7,name) }
  gaugeOp(name) { this.uiControl(8,name) }
  gaugeStyleOp() { this.uiControl(9) }
  unavailableOp(name) { this.uiControl(10,name) }
  datePickerOp(name) { this.uiControl(11,name) }
  colorPickerOp(name) { this.uiControl(12,name) }
  gridOp(name) { this.uiControl(13,name) }
  redactedOp(name) { this.uiControl(14,name) }
  glassEffectOp(name) { this.uiControl(15,name) }
  glassEffectContainerOp(name) { this.uiControl(16,name) }
  glassEffectIdOp(name) { this.uiControl(17,name) }
  glassMetaOp(name) { this.uiControl(18,name) }
  namespaceOp(name) { this.uiControl(19,name) }
  quickLookPreviewOp(name) { this.uiControl(20,name) }
  buttonStyleOp() { this.uiControl(21) }
  fileExporterOp(name) { this.uiControl(22,name) }
  linkTextOp(name) { this.uiControl(23,name) }
  stackInitOp(name) { this.uiControl(24,name) }
  tupleViewInitOp() { this.uiControl(25) }
  sectionInitOp(name) { this.uiControl(27,name) }
  navLinkTextOp() { this.uiControl(30) }
  labelBuilderOp() { this.uiControl(31) }
  labeledContentStrOp() { this.uiControl(32) }
  menuExtOp(name) { this.uiControl(33,name) }
  outlineGroupOp() { this.uiControl(34) }
  timelineViewOp(name) { this.uiControl(35,name) }
  pasteButtonOp() { this.uiControl(36) }
  inspectorOp() { this.uiControl(37) }
  pathLayoutOp(name) { this.uiControl(38,name) }
  commandsFocusOp(name) { this.uiControl(39,name) }
  extValueOp(name) { this.uiControl(41,name) }

  uiFramework(op,name='') { viewCall({guest:this,name},views.framework_extension,op) }
  focusInit(isBool) { this.uiFramework(isBool?13:80) }
  focusGet() { this.uiFramework(81) }
  focusSet() { this.uiFramework(82) }
  focusedOp(name) { this.uiFramework(83,name) }
  injectFocus(address,offset,previous,reuse) {
    viewCall(this,views.inject_focus,address,offset,previous??0,reuse)
  }
  sceneStorageInit(name) { this.uiFramework(84,name) }
  sceneStorageGet() { this.uiFramework(85) }
  sceneStorageSet(name) { this.uiFramework(86,name) }
  sceneStorageBind() { this.uiFramework(87) }
  navPathInit() { this.uiFramework(88) }
  navPathCount() { this.uiFramework(89) }
  navPathEmpty() { this.uiFramework(90) }
  navPathAppend() { this.uiFramework(91) }
  navPathRemoveLast() { this.uiFramework(92) }
  navPathStack(source,binding,first,start,output) {
    return viewCall(this,views.nav_path_stack,source,binding,first,start,output)
  }
  navPathChange(nav,route,value) {
    return viewCall({guest:this,nav},views.update_navigation_path,route,value)
  }

  popoverOp(name) { this.uiFramework(95,name) }
  envPropOp(name) { this.uiFramework(101,name) }
  witnessDefaultOp(name) { this.uiFramework(102,name) }

  customControl(action,editing,text) {
    return viewCall({guest:this,action,text},views.custom_control,editing)
  }

  dispatchModernFramework(name) {
    const op=views.modern_import(name)
    return !!op && viewCall({guest:this,name},views.dispatch_view,op)
  }
  message(superclass = false) {
    const input = this.x(0), obj = superclass ? this.ptr(input) : input
    if (!obj || this.uiKit?.classes.has(obj)) return super.message(superclass)
    const selector = this.string(this.x(1))
    const name = this.objName(obj)
    if (!name || !viewCall(this,views.modern_message,obj,name,selector)) return super.message(superclass)
    const key = name + '.' + selector
    this.objcCalls.add(key)
    this.options.objc?.(key, this)
  }
}
