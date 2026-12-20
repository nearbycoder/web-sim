import { views, viewCall } from './views-wasm.mjs'
import { Sheets } from './sheets.mjs'
import { swift, swiftValue } from './swift-wasm.mjs'
import { invokeGuestBlock, retainGuestBlock } from './services.mjs'

function hashBytes(bytes) {
  let h = 2166136261 >>> 0
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i]
    h = Math.imul(h, 16777619) >>> 0
  }
  return h
}
function sameBytes(a, b) {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}
function cloneElement(node, origStart, origEnd, baseAction, map) {
  const out = { ...node }
  if (map) map.set(node, out)
  if (out.action > origStart && out.action <= origEnd) out.action = baseAction + (out.action - origStart)
  if (out.decrementAction > origStart && out.decrementAction <= origEnd) out.decrementAction = baseAction + (out.decrementAction - origStart)
  if (node.children) out.children = node.children.map(c => cloneElement(c, origStart, origEnd, baseAction, map))
  if (node.menu) out.menu = node.menu.map(c => cloneElement(c, origStart, origEnd, baseAction, map))
  if (node.leading) out.leading = node.leading.map(c => cloneElement(c, origStart, origEnd, baseAction, map))
  if (node.trailing) out.trailing = node.trailing.map(c => cloneElement(c, origStart, origEnd, baseAction, map))
  return out
}
function hasProgressNode(nodes) {
  if (!nodes) return false
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]
    if (n.kind === 'progress' || hasProgressNode(n.children)) return true
  }
  return false
}
function snapshotChild(c) {
  const out = {}
  for (const k of ['meta','body','value','type','parent','route','column','columnWidth','proposedWidth',
    'leading','placement','label','menu','navigationKey','navigationDepth','inlineAppearance','presenter','direct',
    'glassContainer','glassGroupId']) {
    if (c[k] !== undefined) out[k] = c[k]
  }
  if (c.glassProps) out.glassProps = { ...c.glassProps }
  if (c.buttonGlassStyle) out.buttonGlassStyle = { ...c.buttonGlassStyle }
  if (c.environmentValues) out.environmentValues = new Map(c.environmentValues)
  return out
}

function applyGlassPropsToNode(node, props, overwrite = true) {
  if (!node || typeof node !== 'object' || !props) return
  if (overwrite || node.glass === undefined) node.glass = true
  if (props.glassStyle !== undefined && (overwrite || node.glassStyle === undefined)) node.glassStyle = props.glassStyle
  if (props.glassShape !== undefined && (overwrite || node.glassShape === undefined)) node.glassShape = props.glassShape
  if (props.glassTint !== undefined && (overwrite || node.glassTint === undefined)) node.glassTint = props.glassTint
  if (props.glassInteractive) node.glassInteractive = true
  else if (overwrite && props.glassInteractive === false) delete node.glassInteractive
}

function applyButtonGlassStyleToNode(node, styleSpec) {
  if (!node || typeof node !== 'object' || !styleSpec) return
  if (node.kind === 'button') {
    if (styleSpec.glass) {
      node.glass = true
      if (styleSpec.glassStyle !== undefined) node.glassStyle = styleSpec.glassStyle
      if (styleSpec.glassInteractive) node.glassInteractive = true
      if (styleSpec.glassShape !== undefined) node.glassShape = styleSpec.glassShape
      if (styleSpec.glassTint !== undefined) node.glassTint = node.tint || styleSpec.glassTint
    }
    if (styleSpec.style) node.style = styleSpec.style
    return
  }
  if (styleSpec.glass && Array.isArray(node.children)) {
    for (const child of node.children) applyButtonGlassStyleToNode(child, styleSpec)
  }
}

function quickLookTitleAndIcon(urlOrPath) {
  const raw = String(urlOrPath || '')
  let path = raw
  if (URL.canParse(raw)) {
    try { path = new URL(raw).pathname || raw } catch { path = raw }
  }
  const seg = path.split('/').filter(Boolean).at(-1) || ''
  let text = 'Quick Look'
  if (seg) {
    try { text = decodeURIComponent(seg) } catch { text = seg }
  }
  const dot = text.lastIndexOf('.')
  const ext = dot >= 0 ? text.slice(dot + 1).toLowerCase() : ''
  let system = 'doc'
  if (ext === 'pdf') system = 'doc.richtext'
  else if (['png','jpg','jpeg','heic','heif','gif','webp','bmp','tiff','svg'].includes(ext)) system = 'photo'
  else if (['mp4','mov','m4v','avi','mkv','webm'].includes(ext)) system = 'film'
  else if (['mp3','m4a','wav','aac','flac','ogg','opus'].includes(ext)) system = 'waveform'
  else if (['txt','md','json','xml','csv','swift','js','ts','py','html','css','rtf'].includes(ext)) system = 'doc.text'
  else if (['usdz','obj','reality'].includes(ext)) system = 'arkit'
  return { text, system }
}

function lookupObjcMethod(g, receiver, selector) {
  if (!receiver || !selector) return null
  const classes = g.uiKit?.classes || g.hostedClasses
  if (classes?.size) {
    const rec = g.objects?.get(receiver)
    let cls = rec?.cls || (classes.has(receiver) ? Number(g.word(receiver)) : 0)
    for (let i = 0; i < 64 && cls && classes.has(cls); i++) {
      const info = classes.get(cls)
      if (!info.methods.has(selector)) info.methods.set(selector, g.method(cls, selector))
      const entry = info.methods.get(selector)
      if (entry?.imp) return entry
      cls = info.parent
    }
  }
  let cls = 0
  try { cls = g.ptr(receiver) } catch { cls = 0 }
  if (!cls) return null
  try {
    const method = g.method(cls, selector)
    return method?.imp ? method : null
  } catch {
    return null
  }
}

function callObjcDelegate(g, receiver, selector, ...args) {
  const method = lookupObjcMethod(g, receiver, selector)
  if (!method) return { found: false, value: 0n }
  const regs = { 0: receiver, 1: method.sel, 21: 0 }
  for (let i = 0; i < args.length; i++) regs[i + 2] = args[i]
  const out = g.call(method.imp, regs)
  return { found: true, value: out?.[0] ?? 0n }
}

const SPEECH_CLASSES = new Set([
  'SFSpeechRecognizer',
  'SFSpeechAudioBufferRecognitionRequest',
  'SFSpeechURLRecognitionRequest',
  'SFSpeechRecognitionTask',
  'SFSpeechRecognitionResult',
  'SFTranscription',
])

const EVENTKIT_CLASSES = new Set([
  'EKEventStore',
  'EKEvent',
  'EKCalendar',
  'EKReminder',
  'EKAlarm',
  'EKRecurrenceRule',
])

const QUICKLOOK_CLASSES = new Set([
  'QLPreviewController',
])

const INTERCEPT_STUBS = new Set([
  '_$s7SwiftUI10FocusStateV12wrappedValuexvg',
  '_$s7SwiftUI10FocusStateV7BindingV12wrappedValuexvg',
  '_$s7SwiftUI10FocusStateV12wrappedValuexvs',
  '_$s7SwiftUI10FocusStateV7BindingV12wrappedValuexvs',
  '_$s7SwiftUI4ViewPAAE7focusedyQrAA10FocusStateV7BindingVySb_GF',
  '_$s11Observation0A9RegistrarV7willSet_7keyPathyx_s03KeyF0Cyxq_GtAA10ObservableRzr0_lF',
])

export class SwiftUI extends Sheets {
  #pureMemo = new Map()
  #subtreeMemo = new Map()
  #pureMemoCount = 0
  #subtreeMemoCount = 0
  #obsGen = new Map()
  #envFieldsByValue = new Map()
  _mutationGen = 0
  _scrollGen = 0
  #bodyFlags = null
  #lastRecordedSubtree = null
  #zeroOutput = 0
  constructor(uc,bytes,options) {
    // One guest transaction can decode an entire stream and rebuild both
    // navigation columns. Keep a finite call/instruction and wall-clock cap.
    super(uc,bytes,{maxCalls:1500000,budget:28000000,...options})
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
    if (INTERCEPT_STUBS.has(name)) {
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
      this.#initFoundationModelsTag(name, p)
    }
    return p
  }
  #initFoundationModelsTag(name, addr) {
    if (!addr) return
    if (name.includes('UnavailableReasonO')) {
      const tag = name.includes('appleIntelligenceNotEnabled') ? 1 : name.includes('modelNotReady') ? 2 : 0
      this.put32(addr, tag)
    } else if (name.includes('AvailabilityO')) {
      const tag = name.includes('9available') && !name.includes('11unavailable') ? 1 : 0
      this.put32(addr, tag)
    }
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
    if (reg) this.#obsGen.set(reg, (this.#obsGen.get(reg) || 0) + 1)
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
  clearMemo() {
    this.#pureMemo.clear()
    this.#subtreeMemo.clear()
    this.#pureMemoCount = 0
    this.#subtreeMemoCount = 0
    this.#envFieldsByValue.clear()
    this.#zeroOutput = 0
  }
  collectHeap(force = false) {
    const collected = super.collectHeap(force)
    if (collected) this.clearMemo()
    return collected
  }
  #envKey() {
    const o = this.options, d = o.display || {}
    let env = ''
    if (this.environment.size) {
      for (const [k, v] of this.environment) env += ',' + k + '=' + v
    }
    return `${d.width||393},${d.height||852},${d.top||59},${d.bottom||34},${d.left||0},${d.right||0}|${+!!o.background}|${+!!o.tablet}|${+!!o.reduceMotion}|${o.fontScale||1}|${o.locale||''}|${this.sheets.length}|${this.movingPicker?1:0}|${this._scrollGen|0}${env}`
  }
  #replayMemo(entry, view, page) {
    if (entry.observed.length) view.observed = new Set(entry.observed)
    else view.observed?.clear()
    if (this.#bodyFlags) {
      if (entry.readsDark) this.#bodyFlags.readsDark = true
      if (entry.opaque) { this.#bodyFlags.dynamic = true; this.#bodyFlags.opaque = true }
      if (entry.stateSnap?.length) {
        this.#bodyFlags.dynamic = true
        const set = this.#bodyFlags.states ??= new Set()
        for (let i = 0; i < entry.stateSnap.length; i++) set.add(entry.stateSnap[i][0])
      }
      if (entry.pinView) this.#bodyFlags.newState = true
    }
    if (entry.taskSlot !== undefined) view.taskSlot = entry.taskSlot
    if (entry.disappear && !view.disappear) view.disappear = entry.disappear
    for (const [k, v] of entry.pageProps) page[k] = v
    const baseAction = this.actions.size
    for (let i = 0; i < entry.actions.length; i++) {
      const copy = { ...entry.actions[i] }
      if (copy.owner === entry.origViewIndex) copy.owner = this.activeView
      this.actions.set(baseAction + i + 1, copy)
    }
    const elemMap = entry.hasChildLabel ? new Map() : null
    for (const el of entry.elements) {
      page.elements.push(cloneElement(el, entry.origActionStart, entry.origActionEnd, baseAction, elemMap))
    }
    for (const m of entry.modifiers) {
      const copy = { ...m }
      if (copy.owner === entry.origViewIndex) copy.owner = this.activeView
      this.modifiers.push(copy)
    }
    for (const c of entry.children) {
      const child = { ...c }
      if (c.environmentValues) child.environmentValues = new Map(c.environmentValues)
      if (child.parent !== undefined) child.parent = this.activeView
      if (c.label) child.label = elemMap?.get(c.label) ?? c.label
      if (c.menu) child.menu = c.menu.map(el => cloneElement(el, entry.origActionStart, entry.origActionEnd, baseAction, elemMap))
      this.views.push(child)
    }
    if (entry.navAfter) this.navigation = { ...entry.navAfter }
    if (!view.appeared && this.appearanceLayouts.has(view.meta)) {
      return this.#zeroOutput ||= this.alloc(8192)
    }
    return 0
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
    if (item.value && !item.environmentFields) {
      const saved = this.#envFieldsByValue.get(item.value)
      if (saved) item.environmentFields = saved
    }
    viewCall({guest:this,item,fields:this.fields(item.type)},views.mount_properties)
    if (item.value && item.environmentFields) this.#envFieldsByValue.set(item.value, item.environmentFields)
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
    this.#lastRecordedSubtree = null
    const canMemo = !this.splitLayout && !this.readingEnvironment && !this.menu && !this.uiKit &&
      !this.options.element && !this.options.style && !this.options.objc && !this.options.trace && !this.options.block &&
      !view.inlineAppearance
    let size = 0, bytes = null, hash = 0, envKey = '', ctxKey = '', dark = +!!this.options.dark
    if (canMemo && view.value && view.meta) {
      size = this.sizeOf(view.meta)
      if (size > 0 && size <= 8192) {
        bytes = this.read(view.value, size)
        hash = hashBytes(bytes)
        envKey = this.#envKey()
        const gKey = (view.glassContainer ? '1' : '') + ':' + (view.glassGroupId || '') + ':' +
          (view.glassProps ? `${view.glassProps.glassStyle || ''},${view.glassProps.glassTint || ''},${+!!view.glassProps.glassInteractive},${view.glassProps.glassShape || ''}` : '') + ':' +
          (view.buttonGlassStyle ? `${view.buttonGlassStyle.style || ''},${view.buttonGlassStyle.glassStyle || ''}` : '')
        ctxKey = `${view.meta}:${view.body}:${page.type}:${view.column||''}:${view.columnWidth??''}:${view.proposedWidth??''}:${view.leading||''}:${view.placement||''}:${view.navigationDepth||0}:${view.route||0}:${view.navigationKey||''}:${gKey}`
        const needsAppear = !view.appeared && this.appearanceLayouts.has(view.meta)
        const baseKey = ctxKey + '|' + hash
        if (!needsAppear) {
          const pureList = this.#pureMemo.get(baseKey)
          if (pureList) {
            for (let i = 0; i < pureList.length; i++) {
              const e = pureList[i]
              if (e.envKey === envKey && (!e.readsDark || e.dark === dark) && sameBytes(e.bytes, bytes)) {
                return this.#replayMemo(e, view, page)
              }
            }
          }
        }
        const subList = this.#subtreeMemo.get(baseKey)
        if (subList) {
          for (let i = 0; i < subList.length; i++) {
            const e = subList[i]
            if (e.envKey !== envKey) continue
            if (e.readsDark && e.dark !== dark) continue
            if (e.pinView && e.origViewIndex !== this.activeView) continue
            if (e.opaque && e.mutationGen !== this._mutationGen) continue
            if (needsAppear && !e.verifiedNoAppear) continue
            if (e.hadAppear && !view.appeared) continue
            if (!sameBytes(e.bytes, bytes)) continue
            let depsOk = true
            for (let j = 0; j < e.stateSnap.length; j++) {
              const pair = e.stateSnap[j]
              if ((this._slotGen.get(pair[0]) || 0) !== pair[1]) { depsOk = false; break }
            }
            if (!depsOk) continue
            for (let j = 0; j < e.obsSnap.length; j++) {
              const pair = e.obsSnap[j]
              if ((this.#obsGen.get(pair[0]) || 0) !== pair[1]) { depsOk = false; break }
            }
            if (!depsOk) continue
            if (e.navAfter) {
              if (this.navigation) continue
              if (e.navAfter.isPath) {
                const cur = this.states.has(e.navAfter.binding)
                  ? this.ptr(this.states.get(e.navAfter.binding).value)
                  : e.navAfter.pathHandle
                if (cur !== e.navAfter.pathHandle) continue
              } else {
                if (Number(this.word(e.navAfter.array + 16)) !== e.navCount) continue
              }
            }
            return this.#replayMemo(e, view, page)
          }
        }
      }
    }
    const actionStart = this.actions.size
    const modStart = this.modifiers.length
    const childStart = this.views.length
    const navBefore = this.navigation
    const envSizeBefore = this.environment.size
    const sheetsBefore = this.sheets.length
    const alertBefore = this.alert
    const menuBefore = this.menu
    const tasksBefore = this.tasks.length
    const workBefore = this.workQueue.length
    const pageKeysBefore = new Set(Object.keys(page))
    const parentFlags = this.#bodyFlags
    const flags = { dynamic: false, opaque: false, time: false, newState: false, readsDark: false, states: null }
    this.#bodyFlags = flags
    view.observed?.clear()
    let output
    try {
      output = viewCall({guest:this,view,page,navigation:this.navigation},views.render_body,this.activeView,view.actionStart)
    } finally {
      this.#bodyFlags = parentFlags
      if (parentFlags) {
        if (flags.dynamic) parentFlags.dynamic = true
        if (flags.opaque) parentFlags.opaque = true
        if (flags.time) parentFlags.time = true
        if (flags.newState) parentFlags.newState = true
        if (flags.readsDark) parentFlags.readsDark = true
        if (flags.states) {
          const ps = parentFlags.states ??= new Set()
          for (const s of flags.states) ps.add(s)
        }
      }
    }
    if (bytes && !flags.time && !view.columnEnd && !this.splitLayout && !this.readingEnvironment && !this.uiKit &&
        !this.dirty && this.environment.size === envSizeBefore && this.sheets.length === sheetsBefore &&
        this.alert === alertBefore && this.menu === menuBefore && this.tasks.length === tasksBefore &&
        this.workQueue.length === workBefore) {
      const actionEnd = this.actions.size
      const modEnd = this.modifiers.length
      const childEnd = this.views.length
      const pageProps = []
      for (const k of Object.keys(page)) {
        if (k !== 'elements' && !pageKeysBefore.has(k)) pageProps.push([k, page[k]])
      }
      const elemMap = new Map()
      const elements = page.elements.map(el => cloneElement(el, actionStart, actionEnd, actionStart, elemMap))
      const actions = []
      for (let id = actionStart + 1; id <= actionEnd; id++) actions.push({ ...this.actions.get(id) })
      const modifiers = []
      for (let i = modStart; i < modEnd; i++) modifiers.push({ ...this.modifiers[i] })
      const children = []
      let hasChildLabel = false
      for (let i = childStart; i < childEnd; i++) {
        const c = snapshotChild(this.views[i])
        if (c.label) { c.label = elemMap.get(c.label) ?? c.label; hasChildLabel = true }
        if (c.menu) c.menu = c.menu.map(el => cloneElement(el, actionStart, actionEnd, actionStart, elemMap))
        children.push(c)
      }
      // Scan 8-byte words of view.value for embedded @State/@Binding/@FocusState slot IDs,
      // because native ARM64 stubs for LazyState/Binding getters bypass JS traps.
      if ((this.states.size || this.focusStates.size) && bytes.length >= 8) {
        const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        const n = bytes.length - 7
        for (let off = 0; off < n; off += 8) {
          const lo = dv.getUint32(off, true), hi = dv.getUint32(off + 4, true)
          if (hi < 0x200000) {
            const addr = hi * 4294967296 + lo
            if (addr && (this.states.has(addr) || this.focusStates.has(addr))) {
              flags.dynamic = true
              ;(flags.states ??= new Set()).add(addr)
            }
          }
        }
      }
      const observed = view.observed ? [...view.observed] : []
      if (hasProgressNode(elements)) return output
      const hasAppearLayout = this.appearanceLayouts.has(view.meta)
      const isPure = !flags.dynamic && observed.length === 0 && actions.length === 0 && modifiers.length === 0 &&
        !view.changes?.size && !view.pendingChanges?.length && !view.appeared && !view.disappear &&
        !hasAppearLayout && this.navigation === navBefore
      const baseKey = ctxKey + '|' + hash
      if (isPure) {
        if (this.#pureMemoCount >= 512) { this.#pureMemo.clear(); this.#pureMemoCount = 0 }
        const entry = {
          envKey, dark, readsDark: flags.readsDark, bytes, observed, pageProps, elements, actions, modifiers, children,
          hasChildLabel, origActionStart: actionStart, origActionEnd: actionEnd, origViewIndex: this.activeView,
          taskSlot: undefined, disappear: undefined, navAfter: null, navCount: 0,
          opaque: false, stateSnap: null, pinView: false,
        }
        let list = this.#pureMemo.get(baseKey)
        if (!list) this.#pureMemo.set(baseKey, list = [])
        list.push(entry)
        this.#pureMemoCount++
      } else {
        if (this.#subtreeMemoCount >= 512) { this.#subtreeMemo.clear(); this.#subtreeMemoCount = 0 }
        const obsSnap = []
        for (let i = 0; i < observed.length; i++) obsSnap.push([observed[i], this.#obsGen.get(observed[i]) || 0])
        const stateSnap = []
        if (flags.states) {
          for (const slot of flags.states) stateSnap.push([slot, this._slotGen.get(slot) || 0])
        }
        const navChanged = this.navigation !== navBefore && this.navigation
        const pinView = flags.newState || view.taskSlot !== undefined || !!navChanged ||
          !!view.changes?.size || !!view.pendingChanges?.length || !!view.appeared || !!view.disappear
        const entry = {
          envKey, dark, readsDark: flags.readsDark, bytes,
          opaque: flags.opaque, mutationGen: this._mutationGen,
          observed, obsSnap, stateSnap, pinView, hasChildLabel,
          hadAppear: !!view.appeared, verifiedNoAppear: false, disappear: view.disappear, taskSlot: view.taskSlot,
          pageProps, elements, actions, modifiers, children,
          origActionStart: actionStart, origActionEnd: actionEnd, origViewIndex: this.activeView,
          navAfter: navChanged ? { ...this.navigation } : null,
          navCount: navChanged ? (this.navigation.isPath ? this.navigation.count : Number(this.word(this.navigation.array + 16))) : 0,
        }
        let list = this.#subtreeMemo.get(baseKey)
        if (!list) {
          this.#subtreeMemo.set(baseKey, [entry])
          this.#subtreeMemoCount++
        } else {
          let replaced = false
          for (let i = 0; i < list.length; i++) {
            if (list[i].origViewIndex === this.activeView && list[i].dark === dark && list[i].envKey === envKey) {
              list[i] = entry; replaced = true; break
            }
          }
          if (!replaced) {
            if (list.length >= 8) list.shift()
            else this.#subtreeMemoCount++
            list.push(entry)
          }
        }
        this.#lastRecordedSubtree = { view, entry }
      }
    }
    return output
  }
  render(start=0) {
    const replaced=this.beginSheets(start)
    if(!viewCall(this,views.mount_children,start))throw new Error('View nesting limit reached')
    this.renderSheets(start,replaced)
  }
  mountView(i) {
    const view = this.views[i]
    const childStart = this.views.length
    viewCall({guest:this,view},views.mount_view,i)
    const page = this.tree[i]
    if (view && page?.elements?.length) {
      if (view.glassProps) {
        for (const el of page.elements) applyGlassPropsToNode(el, view.glassProps, false)
      }
      if (view.glassContainer) {
        for (const el of page.elements) el.glassContainer = true
      }
      if (view.glassGroupId) {
        for (const el of page.elements) if (!el.glassGroupId) el.glassGroupId = view.glassGroupId
      }
      if (view.buttonGlassStyle) {
        for (const el of page.elements) applyButtonGlassStyleToNode(el, view.buttonGlassStyle)
      }
    }
    if (view?.glassContainer) {
      for (let k = childStart; k < this.views.length; k++) {
        if (this.views[k]) this.views[k].glassContainer = true
      }
    }
    const rec = this.#lastRecordedSubtree
    if (rec && rec.view === view) {
      this.#lastRecordedSubtree = null
      if (rec.view.appeared) rec.entry.hadAppear = true
      else rec.entry.verifiedNoAppear = true
    }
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
  isFloatType(meta) {
    const name = meta ? (this.typeAt(meta)?.name || '') : ''
    return name === 'Sd' || name === 'Sf' || name === 'Double' || name === 'Float' || name === 'CGFloat'
  }
  readStringProto(ptr, meta) {
    if (!ptr) return ''
    if (meta) {
      const name = this.typeAt(meta)?.name || ''
      if (name && name !== 'SS' && name !== 'String') return this.stringProtocol(ptr, meta)
    }
    return this.strAt(ptr)
  }
  evalTempElements(fn, ctx) {
    if (!fn) return []
    const prev = this.page
    const elements = []
    this.page = { type: 'Label', elements }
    try {
      this.call(fn, { 8: this.resultBuffer(), 20: ctx || 0, 21: 0 })
    } finally {
      this.page = prev
    }
    return elements
  }
  extractLabelInfo(elements) {
    let text = '', system = ''
    for (const el of elements) {
      if (!el || typeof el !== 'object') continue
      if (el.kind === 'label') {
        if (el.text && !text) text = el.text
        if (el.system && !system) system = el.system
      } else if (el.kind === 'text' && el.text) {
        text = text ? text + ' ' + el.text : el.text
      } else if (el.kind === 'image' && (el.system || el.name) && !system) {
        system = el.system || el.name
      } else if (el.children?.length) {
        const sub = this.extractLabelInfo(el.children)
        if (sub.text && !text) text = sub.text
        if (sub.system && !system) system = sub.system
      }
    }
    return { text, system }
  }
  targetNode(selfAddr) {
    const ref = selfAddr ? this.ptr(selfAddr) : 0
    const val = ref ? this.objects.get(ref)?.value : null
    if (val && typeof val === 'object' && 'kind' in val) return val
    return this.page?.elements?.at(-1) || null
  }
  readBinding(bindingPtr, sizeHint = 8) {
    if (!bindingPtr) return { id: 0, bytes: new Uint8Array(sizeHint), size: sizeHint, meta: 0 }
    const id = this.ptr(bindingPtr + 8)
    const state = id ? this.states.get(id) : null
    if (state) {
      this.noteStateRead(id)
      const size = state.type ? this.sizeOf(state.type) : sizeHint
      return { id, bytes: this.read(state.value, size), size, meta: state.type || 0 }
    }
    const obj = id ? this.objects.get(id)?.value : null
    if (obj?.get) {
      const size = obj.type ? this.sizeOf(obj.type) : sizeHint
      const tmp = this.alloc(Math.max(8, size))
      this.call(obj.get, { 0: obj.root || 0, 8: tmp, 20: obj.read || 0, 21: 0 })
      return { id, bytes: this.read(tmp, size), size, meta: obj.type || 0 }
    }
    const size = obj?.size || sizeHint
    return { id, bytes: this.read(bindingPtr + 16, size), size, meta: obj?.type || 0 }
  }
  readNumericBinding(bindingPtr, metaHint = 0) {
    const hintSize = metaHint ? this.sizeOf(metaHint) : 8
    const info = this.readBinding(bindingPtr, hintSize)
    const meta = metaHint || info.meta
    const isFloat = meta ? this.isFloatType(meta) : (info.size === 4 || info.size === 8)
    const dv = new DataView(info.bytes.buffer, info.bytes.byteOffset, info.bytes.byteLength)
    let value = 0
    if (isFloat) value = info.size === 4 ? dv.getFloat32(0, true) : dv.getFloat64(0, true)
    else value = Number(dv.getBigInt64(0, true))
    return { id: info.id, value, size: info.size, meta, isFloat }
  }
  readBoolBinding(id, fallbackVal = 0) {
    if (id && this.states.has(id)) {
      this.noteStateRead(id)
      return this.byte(this.states.get(id).value) !== 0
    }
    const obj = id ? this.objects.get(id)?.value : null
    if (obj?.get) {
      const tmp = this.alloc(8)
      this.call(obj.get, { 0: obj.root || 0, 8: tmp, 20: obj.read || 0, 21: 0 })
      return this.byte(tmp) !== 0
    }
    return (fallbackVal & 1) !== 0
  }

  // --- 1. Swift Observation (@Observable / ObservationRegistrar) ---
  obsInit() {
    const ref = this.object('ObservationRegistrar', 0)
    if (this.x(8)) this.put(this.x(8), ref)
    else this.ret(ref)
  }
  obsAccess() {
    const addr = this.x(20)
    const reg = addr ? this.ptr(addr) : 0
    if (!reg || this.objects.get(reg)?.name !== 'ObservationRegistrar') return
    if (this.building) (this.building.observed ??= new Set()).add(reg)
    for (let i = 0; i < this._obsTrackStack.length; i++) this._obsTrackStack[i].add(reg)
  }
  fireObservationTracking(reg) {
    const listeners = this._obsTrackListeners.get(reg)
    if (!listeners?.size) return
    const pending = [...listeners]
    for (const l of pending) {
      for (const r of l.registrars) this._obsTrackListeners.get(r)?.delete(l)
    }
    const code = this.image.sections.get('__text')
    for (const l of pending) {
      if (l.fired) continue
      l.fired = true
      const regs = this.call(l.fn, { 20: l.ctx, 21: 0 })
      const innerFn = Number(regs?.[0] || 0n)
      if (code && innerFn >= code.addr && innerFn < code.addr + code.size && innerFn !== l.fn) {
        this.call(innerFn, { 20: Number(regs?.[1] || 0n), 21: 0 })
      }
    }
  }
  obsWillSet() {
    const addr = this.x(20)
    const reg = addr ? this.ptr(addr) : 0
    if (reg) this.fireObservationTracking(reg)
  }
  invalidateObservation(explicitReg) {
    const reg = explicitReg !== undefined ? explicitReg : (this.x(20) ? this.ptr(this.x(20)) : 0)
    if (reg) {
      this.fireObservationTracking(reg)
      this.noteObservationMutation(reg)
    } else {
      this.bumpMutation()
    }
    let owner = 0
    if (reg && this.views?.length && !this.uiKit && !(this.dirty && this.dirtyFrom === 0)) {
      const idx = this.views.findIndex(v => v?.observed?.has(reg))
      owner = idx >= 0 ? idx : 0
    }
    this.markDirtyFrom(owner)
  }
  obsWithMutation() {
    const addr = this.x(20)
    const reg = addr ? this.ptr(addr) : 0
    const fn = this.x(2), ctx = this.x(3), out = this.x(8)
    if (reg) this.fireObservationTracking(reg)
    const regs = this.call(fn, { 8: out, 20: ctx, 21: 0 })
    this.invalidateObservation(reg)
    if (regs) {
      this.reg(0, regs[0] ?? 0n)
      this.reg(21, regs[8] ?? 0n)
    }
  }
  obsWithTracking() {
    const applyFn = this.x(0), applyCtx = this.x(1)
    const changeFn = this.x(2), changeCtx = this.x(3), out = this.x(8)
    const savedCtx = changeFn ? this.savedContext(changeCtx) : 0
    const tracked = new Set()
    this._obsTrackStack.push(tracked)
    let regs
    try {
      regs = this.call(applyFn, { 8: out, 20: applyCtx, 21: 0 })
    } finally {
      this._obsTrackStack.pop()
    }
    if (tracked.size && changeFn) {
      const listener = { fn: changeFn, ctx: savedCtx, fired: false, registrars: tracked }
      for (const r of tracked) {
        let set = this._obsTrackListeners.get(r)
        if (!set) this._obsTrackListeners.set(r, set = new Set())
        set.add(listener)
      }
    }
    if (regs) {
      for (let i = 0; i < 4; i++) this.reg(i, regs[i] ?? 0n)
      this.reg(21, regs[8] ?? 0n)
    }
  }

  // --- 2. TabView, Tab(...), .tabItem, .tag, .badge ---
  tabViewOp(name) {
    const hasSelection = name.includes('9selection')
    const out = this.x(8)
    let bindingId = 0, selectionMeta = 0, selectionBytes = null, selectionSize = 0
    let contentFn = 0, contentCtx = 0, contentMeta = 0
    if (hasSelection) {
      const selPtr = this.x(0)
      contentFn = this.x(1); contentCtx = this.x(2)
      selectionMeta = this.x(3); contentMeta = this.x(4)
      if (selPtr) {
        const info = this.readBinding(selPtr, selectionMeta ? this.sizeOf(selectionMeta) : 8)
        if (info.id) {
          bindingId = info.id
          selectionBytes = info.bytes
          selectionSize = info.size
          if (!selectionMeta) selectionMeta = info.meta
        }
      }
    } else {
      contentFn = this.x(0); contentCtx = this.x(1); contentMeta = this.x(2)
    }
    const tabKey = 'tab:' + (this.activeView ?? 0) + ':' + this.x(30)
    if (!bindingId) this.noteStateRead(tabKey)

    const elemStart = this.page.elements.length
    const viewStart = this.views.length
    const modStart = this.modifiers.length
    const prevTab = this._tabContext
    const ctx = {
      tabs: [],
      elemCursor: elemStart,
      viewCursor: viewStart,
      modCursor: modStart,
      pendingTag: null,
      pendingBadge: undefined,
    }
    this._tabContext = ctx
    const buf = this.resultBuffer()
    try {
      this.call(contentFn, { 8: buf, 20: contentCtx || 0, 21: 0 })
    } finally {
      this._tabContext = prevTab
    }
    if (contentMeta && this.views.length === viewStart && this.page.elements.length === elemStart) {
      this.captureView(contentMeta, buf)
    }

    let selectedIndex = 0
    if (ctx.tabs.length > 0) {
      if (bindingId && selectionBytes) {
        let matched = -1
        for (let i = 0; i < ctx.tabs.length; i++) {
          const t = ctx.tabs[i]
          if (t.tagBytes && sameBytes(t.tagBytes, selectionBytes)) { matched = i; break }
        }
        if (matched < 0 && selectionSize === 8) {
          const idx = Number(new DataView(selectionBytes.buffer, selectionBytes.byteOffset, 8).getBigInt64(0, true))
          if (idx >= 0 && idx < ctx.tabs.length) matched = idx
        }
        selectedIndex = matched >= 0 ? matched : 0
      } else {
        const saved = this.tabSelections.get(tabKey) ?? 0
        selectedIndex = Math.max(0, Math.min(ctx.tabs.length - 1, saved))
      }

      // Keep ONLY the selected tab's content (elements, child views, and modifiers).
      this.page.elements.length = elemStart
      this.views.length = viewStart
      this.modifiers.length = modStart
      const chosen = ctx.tabs[selectedIndex]
      if (chosen) {
        for (const el of chosen.elements) this.page.elements.push(el)
        for (const v of chosen.views) this.views.push(v)
        for (const m of chosen.modifiers) this.modifiers.push(m)
      }

      const tabItems = ctx.tabs.map((tab, idx) => {
        const actionId = this.nextActionId()
        this.actions.set(actionId, {
          custom: true,
          tabSelect: true,
          tabKey,
          tabIndex: idx,
          binding: bindingId,
          tagBytes: tab.tagBytes || null,
          tagSize: tab.tagSize || selectionSize || 8,
          owner: this.activeView ?? 0,
        })
        const item = {
          text: tab.text || `Tab ${idx + 1}`,
          selected: idx === selectedIndex,
          action: actionId,
        }
        if (tab.system) item.system = tab.system
        if (tab.badge !== undefined && tab.badge !== null && tab.badge !== '') item.badge = String(tab.badge)
        return item
      })
      const barRef = this.element('tabbar', { children: tabItems })
      if (out) this.put(out, barRef)
    } else if (out) {
      this.put(out, this.ptr(buf))
    }
  }
  tabEntryOp(name) {
    const localized = name.includes('18LocalizedStringKey')
    const hasSystem = name.includes('11systemImage')
    const hasValue = name.includes('5value')
    const hasLabel = name.includes('5label')
    let text = '', system = '', tagBytes = null, tagSize = 0
    let contentFn = 0, contentCtx = 0, contentMeta = 0
    if (hasLabel) {
      let c = 0
      const valPtr = hasValue ? this.param(c++) : 0
      contentFn = this.param(c++); contentCtx = this.param(c++)
      const labelFn = this.param(c++), labelCtx = this.param(c++)
      const valMeta = hasValue ? this.param(c++) : 0
      contentMeta = this.param(c++)
      const info = this.extractLabelInfo(this.evalTempElements(labelFn, labelCtx))
      text = info.text; system = info.system
      if (hasValue && valPtr) {
        tagSize = valMeta ? this.sizeOf(valMeta) : 8
        tagBytes = this.read(valPtr, tagSize)
      }
    } else if (localized) {
      text = this.str(0)
      let c = 4
      if (hasSystem) { system = this.str(c); c += 2 }
      const valPtr = hasValue ? this.param(c++) : 0
      contentFn = this.param(c++); contentCtx = this.param(c++)
      const valMeta = hasValue ? this.param(c++) : 0
      contentMeta = this.param(c++)
      if (hasValue && valPtr) {
        tagSize = valMeta ? this.sizeOf(valMeta) : 8
        tagBytes = this.read(valPtr, tagSize)
      }
    } else {
      const titlePtr = this.x(0)
      let c = 1
      if (hasSystem) { system = this.str(c); c += 2 }
      const valPtr = hasValue ? this.param(c++) : 0
      contentFn = this.param(c++); contentCtx = this.param(c++)
      const valMeta = hasValue ? this.param(c++) : 0
      contentMeta = this.param(c++)
      const strMeta = this.param(c++)
      text = this.readStringProto(titlePtr, strMeta)
      if (hasValue && valPtr) {
        tagSize = valMeta ? this.sizeOf(valMeta) : 8
        tagBytes = this.read(valPtr, tagSize)
      }
    }
    const ctx = this._tabContext
    const elemStart = this.page.elements.length
    const viewStart = this.views.length
    const modStart = this.modifiers.length
    const buf = this.resultBuffer()
    if (contentFn) this.call(contentFn, { 8: buf, 20: contentCtx || 0, 21: 0 })
    if (contentMeta && this.views.length === viewStart && this.page.elements.length === elemStart) {
      this.captureView(contentMeta, buf)
    }
    if (ctx) {
      const elements = this.page.elements.slice(elemStart)
      const views = this.views.slice(viewStart)
      const modifiers = this.modifiers.slice(modStart)
      ctx.tabs.push({
        text, system, tagBytes, tagSize,
        badge: ctx.pendingBadge,
        elements, views, modifiers,
      })
      ctx.pendingTag = null
      ctx.pendingBadge = undefined
      ctx.elemCursor = this.page.elements.length
      ctx.viewCursor = this.views.length
      ctx.modCursor = this.modifiers.length
    }
    if (this.x(8)) this.put(this.x(8), this.ptr(buf))
  }
  tabItemOp() {
    const labelFn = this.x(0), labelCtx = this.x(1), selfMeta = this.x(2)
    const info = this.extractLabelInfo(this.evalTempElements(labelFn, labelCtx))
    const ctx = this._tabContext
    if (ctx) {
      if (this.views.length === ctx.viewCursor && this.page.elements.length === ctx.elemCursor && selfMeta && this.x(20)) {
        this.captureView(selfMeta, this.x(20))
      }
      const elements = this.page.elements.slice(ctx.elemCursor)
      const views = this.views.slice(ctx.viewCursor)
      const modifiers = this.modifiers.slice(ctx.modCursor)
      ctx.tabs.push({
        text: info.text,
        system: info.system,
        tagBytes: ctx.pendingTag?.bytes || null,
        tagSize: ctx.pendingTag?.size || 0,
        badge: ctx.pendingBadge,
        elements, views, modifiers,
      })
      ctx.pendingTag = null
      ctx.pendingBadge = undefined
      ctx.elemCursor = this.page.elements.length
      ctx.viewCursor = this.views.length
      ctx.modCursor = this.modifiers.length
    }
    if (this.x(8)) this.put(this.x(8), this.x(20) ? this.ptr(this.x(20)) : 0)
  }
  tagOp(name) {
    const includeOpt = name.includes('15includeOptional')
    const tagPtr = this.x(0)
    const tagMeta = this.x(includeOpt ? 3 : 2)
    if (this.page?.type === 'Picker') {
      const node = this.page.elements.at(-1)
      if (node && tagPtr) this.addOption(node, tagPtr)
    } else if (this._tabContext && tagPtr) {
      const ctx = this._tabContext
      const tagSize = tagMeta ? this.sizeOf(tagMeta) : 8
      const tagBytes = this.read(tagPtr, tagSize)
      if (ctx.tabs.length > 0 && this.page.elements.length === ctx.elemCursor && this.views.length === ctx.viewCursor) {
        const lastTab = ctx.tabs.at(-1)
        lastTab.tagBytes = tagBytes
        lastTab.tagSize = tagSize
      } else {
        ctx.pendingTag = { bytes: tagBytes, size: tagSize }
      }
    }
    if (this.x(8)) this.put(this.x(8), this.x(20) ? this.ptr(this.x(20)) : 0)
  }
  badgeOp(name) {
    const isInt = name.endsWith('QrSiF')
    const isTabContent = name.includes('TabContent')
    let badgeVal
    if (isInt) {
      const n = Number(BigInt.asIntN(64, this.reg(0)))
      badgeVal = n > 0 ? (this._tabContext || isTabContent ? String(n) : n) : undefined
    } else if (name.includes('18LocalizedStringKey')) {
      const isNil = (this.x(4) & 1) !== 0
      badgeVal = isNil ? undefined : (this.str(0) || undefined)
    } else if (name.includes('4TextV')) {
      const ref = this.x(0)
      const node = ref ? this.objects.get(ref)?.value : null
      if (node?.kind === 'text') {
        const idx = this.page?.elements?.lastIndexOf(node) ?? -1
        if (idx >= 0) this.page.elements.splice(idx, 1)
        badgeVal = node.text || undefined
      }
    } else {
      // Optional<S: StringProtocol> passed indirectly in x0
      const ptr = this.x(0), strMeta = this.x(2)
      const size = strMeta ? this.sizeOf(strMeta) : 16
      const isNil = !ptr || (size === 16 ? this.word(ptr + 8) === 0n : (this.byte(ptr + size) & 1) !== 0)
      badgeVal = isNil ? undefined : (this.readStringProto(ptr, strMeta) || undefined)
    }
    const ctx = this._tabContext
    if (ctx) {
      if (isTabContent || (ctx.tabs.length > 0 && this.page.elements.length === ctx.elemCursor && this.views.length === ctx.viewCursor)) {
        if (ctx.tabs.length > 0) ctx.tabs.at(-1).badge = badgeVal !== undefined ? String(badgeVal) : undefined
      } else {
        ctx.pendingBadge = badgeVal !== undefined ? String(badgeVal) : undefined
      }
    } else {
      const node = this.targetNode(this.x(20))
      if (node && badgeVal !== undefined) node.badge = badgeVal
    }
    if (this.x(8)) this.put(this.x(8), this.x(20) ? this.ptr(this.x(20)) : 0)
  }

  // --- 3. Interactive Controls & Containers ---
  sliderOp(name) {
    const bindingPtr = this.x(0)
    const hasBounds = name.includes('2in')
    const hasStep = name.includes('4step')
    const hasLabel = name.includes('5label')
    const hasMinMax = name.includes('17minimumValueLabel')
    let c = 1
    const boundsPtr = hasBounds ? this.param(c++) : 0
    const stepPtr = hasStep ? this.param(c++) : 0
    const labelFn = hasLabel ? this.param(c++) : 0
    const labelCtx = hasLabel ? this.param(c++) : 0
    if (hasMinMax) c += 4
    const onEditFn = name.includes('16onEditingChanged') ? this.param(c++) : 0
    const onEditCtx = name.includes('16onEditingChanged') ? this.param(c++) : 0
    const vMeta = this.param(c)
    const bindingInfo = this.readNumericBinding(bindingPtr, vMeta && this.typesByAddress.has(vMeta) ? vMeta : 0)
    const size = bindingInfo.size === 4 ? 4 : 8
    const min = boundsPtr ? this.readFloatAt(boundsPtr, size) : 0
    const max = boundsPtr ? this.readFloatAt(boundsPtr + size, size) : 1
    const step = stepPtr ? this.readFloatAt(stepPtr, size) : undefined
    const text = labelFn ? this.extractLabelInfo(this.evalTempElements(labelFn, labelCtx)).text : ''
    const actionId = this.nextActionId()
    this.actions.set(actionId, {
      custom: true,
      slider: true,
      binding: bindingInfo.id,
      min, max, step, size,
      value: bindingInfo.value,
      onEditFn,
      onEditCtx: onEditFn ? this.savedContext(onEditCtx) : 0,
    })
    const props = { value: bindingInfo.value, min, max, action: actionId }
    if (text) props.text = text
    if (step !== undefined) props.step = step
    const ref = this.element('slider', props)
    if (this.x(8)) this.put(this.x(8), ref)
  }
  stepperOp(name) {
    const localized = name.includes('18LocalizedStringKey')
    const hasValue = name.includes('5value')
    const hasBounds = name.includes('2in')
    const hasStep = name.includes('4step')
    const hasCallbacks = name.includes('11onIncrement')
    const hasLabel = name.includes('5label')
    const hasOnEdit = name.includes('16onEditingChanged')
    let text = '', c = 0
    if (localized) { text = this.str(0); c = 4 }
    else if (!hasLabel) { c = 1 } // indirect StringProtocol in x0

    if (hasValue) {
      const bindingPtr = this.param(c++)
      const boundsPtr = hasBounds ? this.param(c++) : 0
      const stepPtr = hasStep ? this.param(c++) : 0
      const labelFn = hasLabel ? this.param(c++) : 0
      const labelCtx = hasLabel ? this.param(c++) : 0
      const onEditFn = hasOnEdit ? this.param(c++) : 0
      const onEditCtx = hasOnEdit ? this.param(c++) : 0
      let vMeta = 0, strMeta = 0
      if (!localized && !hasLabel) {
        strMeta = this.param(c++)
        vMeta = this.param(c++)
        // If only V meta was passed at strMeta slot (or S is string), handle cleanly
        if (strMeta && this.typesByAddress.has(strMeta)) {
          const n = this.typeAt(strMeta)?.name || ''
          if (n === 'Si' || n === 'Sd' || n === 'Sf' || n === 'Int' || n === 'Double' || n === 'Float') {
            vMeta = strMeta; strMeta = 0
          }
        }
        text = this.readStringProto(this.x(0), strMeta)
      } else {
        vMeta = this.param(c++)
      }
      if (hasLabel && labelFn) text = this.extractLabelInfo(this.evalTempElements(labelFn, labelCtx)).text
      const resolvedMeta = vMeta && this.typesByAddress.has(vMeta) ? vMeta : 0
      const bindingInfo = this.readNumericBinding(bindingPtr, resolvedMeta)
      const isFloat = resolvedMeta ? this.isFloatType(resolvedMeta) : (bindingInfo.meta ? this.isFloatType(bindingInfo.meta) : false)
      const size = bindingInfo.size === 4 ? 4 : 8
      const readNum = p => isFloat ? this.readFloatAt(p, size) : this.readInt64At(p)
      const min = boundsPtr ? readNum(boundsPtr) : -Infinity
      const max = boundsPtr ? readNum(boundsPtr + size) : Infinity
      const step = stepPtr ? readNum(stepPtr) : 1
      const savedEditCtx = onEditFn ? this.savedContext(onEditCtx) : 0
      const incId = this.nextActionId()
      this.actions.set(incId, {
        custom: true, stepper: true, delta: step, binding: bindingInfo.id,
        min, max, size, isFloat, value: bindingInfo.value, onEditFn, onEditCtx: savedEditCtx,
      })
      const decId = this.nextActionId()
      this.actions.set(decId, {
        custom: true, stepper: true, delta: -step, binding: bindingInfo.id,
        min, max, size, isFloat, value: bindingInfo.value, onEditFn, onEditCtx: savedEditCtx,
      })
      const props = { value: bindingInfo.value, action: incId, decrementAction: decId }
      if (text) props.text = text
      const ref = this.element('stepper', props)
      if (this.x(8)) this.put(this.x(8), ref)
    } else if (hasCallbacks) {
      this.noteBodyDynamic(false)
      const incFn = this.param(c++), incCtx = this.param(c++)
      const decFn = this.param(c++), decCtx = this.param(c++)
      const onEditFn = hasOnEdit ? this.param(c++) : 0
      const onEditCtx = hasOnEdit ? this.param(c++) : 0
      const labelFn = hasLabel ? this.param(c++) : 0
      const labelCtx = hasLabel ? this.param(c++) : 0
      if (!localized && !hasLabel) {
        const strMeta = this.param(c)
        text = this.readStringProto(this.x(0), strMeta && this.typesByAddress.has(strMeta) ? strMeta : 0)
      } else if (hasLabel && labelFn) {
        text = this.extractLabelInfo(this.evalTempElements(labelFn, labelCtx)).text
      }
      const incId = this.nextActionId()
      this.actions.set(incId, {
        custom: true, stepperCallback: true, fn: incFn, ctx: incFn ? this.savedContext(incCtx) : 0,
        onEditFn, onEditCtx: onEditFn ? this.savedContext(onEditCtx) : 0,
      })
      const decId = this.nextActionId()
      this.actions.set(decId, {
        custom: true, stepperCallback: true, fn: decFn, ctx: decFn ? this.savedContext(decCtx) : 0,
        onEditFn, onEditCtx: onEditFn ? this.savedContext(onEditCtx) : 0,
      })
      const props = { value: 0, action: incId, decrementAction: decId }
      if (text) props.text = text
      const ref = this.element('stepper', props)
      if (this.x(8)) this.put(this.x(8), ref)
    }
  }
  disclosureOp(name) {
    const localized = name.includes('18LocalizedStringKey')
    const hasExpanded = name.includes('10isExpanded')
    const hasLabel = name.includes('5label')
    let text = '', bindingId = 0, fallbackExpanded = 0
    let contentFn = 0, contentCtx = 0, contentMeta = 0
    let c = 0
    if (localized) { text = this.str(0); c = 4 }
    else if (!hasLabel) { c = 1 }
    if (hasExpanded) {
      c++ // transaction
      bindingId = this.param(c++)
      fallbackExpanded = this.param(c++)
    }
    contentFn = this.param(c++); contentCtx = this.param(c++)
    if (hasLabel) {
      const labelFn = this.param(c++), labelCtx = this.param(c++)
      text = this.extractLabelInfo(this.evalTempElements(labelFn, labelCtx)).text
      contentMeta = this.param(c++)
    } else if (!localized) {
      const strMeta = this.param(c++)
      contentMeta = this.param(c++)
      text = this.readStringProto(this.x(0), strMeta && this.typesByAddress.has(strMeta) ? strMeta : 0)
    } else {
      contentMeta = this.param(c++)
    }

    const discKey = 'disc:' + (this.activeView ?? 0) + ':' + this.x(30)
    let isExpanded
    if (hasExpanded && bindingId) {
      isExpanded = this.readBoolBinding(bindingId, fallbackExpanded)
    } else {
      this.noteStateRead(discKey)
      isExpanded = this.disclosureStates.get(discKey) ?? false
    }
    const actionId = this.nextActionId()
    if (hasExpanded && bindingId) {
      this.actions.set(actionId, { binding: bindingId, toggle: isExpanded })
    } else {
      this.actions.set(actionId, {
        custom: true, disclosureToggle: true, discKey, selected: isExpanded, owner: this.activeView ?? 0,
      })
    }
    const children = []
    const ref = this.element('disclosure', { text: text || '', selected: isExpanded, action: actionId, children })
    const node = this.objects.get(ref).value
    if (isExpanded && contentFn) {
      const prevPage = this.page
      const firstView = this.views.length
      const buf = this.resultBuffer()
      this.page = { type: 'DisclosureGroup', elements: children }
      try {
        this.call(contentFn, { 8: buf, 20: contentCtx || 0, 21: 0 })
        if (contentMeta && this.views.length === firstView && children.length === 0) {
          this.captureView(contentMeta, buf)
        }
      } finally {
        this.page = prevPage
      }
      for (let i = firstView; i < this.views.length; i++) this.views[i].label = node
    }
    if (this.x(8)) this.put(this.x(8), ref)
  }
  gaugeOp(name) {
    const valPtr = this.x(0)
    const hasBounds = name.includes('2in')
    let c = 1
    const boundsPtr = hasBounds ? this.param(c++) : 0
    const labelFn = this.param(c++), labelCtx = this.param(c++)
    const vMeta = this.param(c)
    const size = vMeta && this.typesByAddress.has(vMeta) && this.sizeOf(vMeta) === 4 ? 4 : 8
    const value = this.readFloatAt(valPtr, size)
    const min = boundsPtr ? this.readFloatAt(boundsPtr, size) : 0
    const max = boundsPtr ? this.readFloatAt(boundsPtr + size, size) : 1
    const text = labelFn ? this.extractLabelInfo(this.evalTempElements(labelFn, labelCtx)).text : ''
    const props = { value, min, max }
    if (text) props.text = text
    const ref = this.element('gauge', props)
    if (this.x(8)) this.put(this.x(8), ref)
  }
  gaugeStyleOp() {
    const node = this.targetNode(this.x(20))
    const styleMeta = this.x(2)
    if (node?.kind === 'gauge' && styleMeta) {
      const styleName = this.typeAt(styleMeta)?.name || ''
      if (styleName) node.style = styleName
    }
    if (this.x(8) && this.x(20)) this.copy(this.x(8), this.x(20), 8)
  }
  unavailableOp(name) {
    let props
    if (name.includes('6search')) {
      const query = name.includes('4text') ? this.str(0) : ''
      props = {
        text: query ? `No Results for "${query}"` : 'No Results',
        system: 'magnifyingglass',
        value: 'Check the spelling or try a new search.',
      }
    } else if (name.includes('5label')) {
      const labelInfo = this.extractLabelInfo(this.evalTempElements(this.x(0), this.x(1)))
      const descInfo = this.extractLabelInfo(this.evalTempElements(this.x(2), this.x(3)))
      const actions = this.evalTempElements(this.x(4), this.x(5))
      props = { text: labelInfo.text || '' }
      if (labelInfo.system) props.system = labelInfo.system
      if (descInfo.text) props.value = descInfo.text
      if (actions.length) props.children = actions
    } else {
      const localized = name.includes('18LocalizedStringKey')
      const hasSystem = name.includes('11systemImage')
      let text = '', system = '', descRef = 0
      if (localized) {
        text = this.str(0)
        system = this.str(4)
        descRef = this.param(6)
      } else {
        const titlePtr = this.x(0)
        system = this.str(1)
        descRef = this.param(3)
        // Optional<Text> is 4 words + optional tag; string meta follows if passed
        text = this.strAt(titlePtr)
      }
      let value = ''
      if (descRef) {
        const descNode = this.objects.get(descRef)?.value
        if (descNode?.kind === 'text') {
          const idx = this.page?.elements?.lastIndexOf(descNode) ?? -1
          if (idx >= 0) this.page.elements.splice(idx, 1)
          value = descNode.text || ''
        }
      }
      props = { text: text || '' }
      if (system) props.system = system
      if (value) props.value = value
    }
    const ref = this.element('empty', props)
    if (this.x(8)) this.put(this.x(8), ref)
  }
  datePickerOp(name) {
    const localized = name.includes('18LocalizedStringKey')
    const hasLabel = name.includes('5label')
    let text = '', bindingId = 0, fallbackSecs = 0, c = 0
    if (localized) { text = this.str(0); c = 4 }
    else if (!hasLabel) { c = 1 }
    // Binding<Date>: tx, id, snapshot (Double in d0 or x register)
    c++ // transaction
    bindingId = this.param(c++)
    const snapWord = this.param(c++)
    if (hasLabel) {
      c++ // displayedComponents
      const labelFn = this.param(c++), labelCtx = this.param(c++)
      text = this.extractLabelInfo(this.evalTempElements(labelFn, labelCtx)).text
    } else if (!localized) {
      text = this.strAt(this.x(0))
    }
    if (bindingId && this.states.has(bindingId)) {
      this.noteStateRead(bindingId)
      fallbackSecs = this.readFloatAt(this.states.get(bindingId).value, 8)
    } else {
      const d0 = this.double(0)
      if (d0 !== 0 && Number.isFinite(d0)) fallbackSecs = d0
      else if (snapWord) {
        const b = new ArrayBuffer(8)
        new DataView(b).setBigUint64(0, BigInt(snapWord), true)
        fallbackSecs = new DataView(b).getFloat64(0, true)
      }
    }
    const ms = (Number.isFinite(fallbackSecs) ? fallbackSecs : 0) * 1000 + 978307200000
    const iso = new Date(ms).toISOString()
    const actionId = this.nextActionId()
    this.actions.set(actionId, { custom: true, datePicker: true, binding: bindingId, seconds: fallbackSecs })
    const props = { value: iso, action: actionId }
    if (text) props.text = text
    const ref = this.element('datepicker', props)
    if (this.x(8)) this.put(this.x(8), ref)
  }
  colorPickerOp(name) {
    const localized = name.includes('18LocalizedStringKey')
    const hasLabel = name.includes('5label')
    let text = '', bindingId = 0, colorHandle = 0, c = 0
    if (localized) { text = this.str(0); c = 4 }
    else if (!hasLabel) { c = 1 }
    c++ // transaction
    bindingId = this.param(c++)
    colorHandle = this.param(c++)
    if (hasLabel) {
      c++ // supportsOpacity
      const labelFn = this.param(c++), labelCtx = this.param(c++)
      text = this.extractLabelInfo(this.evalTempElements(labelFn, labelCtx)).text
    } else if (!localized) {
      text = this.strAt(this.x(0))
    }
    if (bindingId && this.states.has(bindingId)) {
      this.noteStateRead(bindingId)
      colorHandle = this.ptr(this.states.get(bindingId).value)
    }
    const color = this.property(colorHandle) || '#007aff'
    const actionId = this.nextActionId()
    this.actions.set(actionId, { custom: true, colorPicker: true, binding: bindingId, color })
    const props = { color, action: actionId }
    if (text) props.text = text
    const ref = this.element('colorpicker', props)
    if (this.x(8)) this.put(this.x(8), ref)
  }
  gridOp(name) {
    if (name.startsWith('_$s7SwiftUI8GridItemV')) {
      if (this.x(8)) this.put(this.x(8), 0, 0, 0)
      return
    }
    let fn = 0, ctx = 0, meta = 0
    if (name.includes('9LazyVGridV') || name.includes('9LazyHGridV')) {
      fn = this.x(5); ctx = this.x(6); meta = this.x(7)
    } else if (name.includes('4GridV')) {
      fn = this.x(6); ctx = this.x(7); meta = this.param(8)
    } else if (name.includes('7GridRowV')) {
      if (this.x(1)) { fn = this.x(1); ctx = this.x(2); meta = this.x(3) }
      else { fn = this.x(2); ctx = this.x(3); meta = this.x(4) }
    }
    const buf = this.resultBuffer()
    const firstView = this.views.length, firstElem = this.page?.elements?.length || 0
    if (fn) this.call(fn, { 8: buf, 20: ctx || 0, 21: 0 })
    if (meta && this.views.length === firstView && (this.page?.elements?.length || 0) === firstElem) {
      this.captureView(meta, buf)
    }
    if (this.x(8)) this.put(this.x(8), this.ptr(buf))
  }
  redactedOp(name) {
    const isUnredacted = name.includes('10unredacted')
    const reasons = isUnredacted ? 0 : this.x(0)
    const node = this.targetNode(this.x(20))
    if (node) {
      if (reasons !== 0) node.redacted = true
      else delete node.redacted
    }
    if (this.x(8) && this.x(20)) this.copy(this.x(8), this.x(20), 8)
  }
  // --- 3B. iOS 26 Liquid Glass & QuickLook SwiftUI APIs ---
  resolveColorHandle(handle) {
    if (!handle) return undefined
    const rec = this.objects.get(handle)
    if (!rec) return undefined
    if (Object.getOwnPropertyDescriptor(rec, 'value')?.get) this.noteDarkRead?.()
    const val = rec.value
    return typeof val === 'string' && val ? val : undefined
  }
  resolveGlassShape(shapeMeta, shapePtr) {
    let name = shapeMeta ? (this.typeAt(shapeMeta)?.name || '') : ''
    if (!name && shapePtr) {
      const ref = this.ptr(shapePtr)
      name = this.objects.get(ref)?.name || ''
    }
    const low = name.toLowerCase()
    if (low.includes('circle')) return 'circle'
    if (low.includes('rect') || low.includes('containerrelative')) return 'rect'
    return 'capsule'
  }
  readGlassStruct(glassPtr) {
    if (!glassPtr) return { style: 'regular', tint: undefined, interactive: false }
    const base = Number(this.word(glassPtr))
    const style = base === 2 ? 'clear' : base === 3 ? 'identity' : 'regular'
    const tintHandle = this.ptr(glassPtr + 8)
    const tint = tintHandle ? this.resolveColorHandle(tintHandle) : undefined
    const interactive = (Number(this.word(glassPtr + 16)) & 1) !== 0
    return { style, tint, interactive }
  }
  readHashableId(ptr, meta, isOptional) {
    if (!ptr) return null
    const typeName = meta ? (this.typeAt(meta)?.name || '') : ''
    if (typeName === 'SS' || typeName === 'String') {
      if (isOptional && this.word(ptr + 8) === 0n) return null
      return this.strAt(ptr)
    }
    if (typeName === 'Si' || typeName === 'Int') {
      if (isOptional && (this.byte(ptr + 8) & 1) !== 0) return null
      return String(this.readInt64At(ptr))
    }
    if (typeName === 'Sb' || typeName === 'Bool') {
      const b = this.byte(ptr)
      if (isOptional && b > 1) return null
      return String(b !== 0)
    }
    const size = meta && this.typesByAddress.has(meta) ? this.sizeOf(meta) : 8
    if (isOptional && size > 0 && size <= 64) {
      if (size === 16 && this.word(ptr + 8) === 0n && this.word(ptr) === 0n) return null
      if (size !== 16 && (this.byte(ptr + size) & 1) !== 0) return null
    }
    if (!meta) {
      const w1 = this.word(ptr + 8)
      const hiByte = Number((w1 >> 56n) & 0xffn)
      if ((hiByte >= 0xe0 && hiByte <= 0xef) || (hiByte >= 0x80 && hiByte <= 0xaf)) {
        return this.strAt(ptr)
      }
      if (isOptional && w1 === 0n && (this.byte(ptr + 8) & 1) !== 0) return null
      return String(this.readInt64At(ptr))
    }
    if (size <= 8) return String(this.readInt64At(ptr))
    const raw = this.read(ptr, Math.min(size, 64))
    let hexStr = ''
    for (let i = 0; i < raw.length; i++) hexStr += raw[i].toString(16).padStart(2, '0')
    return hexStr
  }
  glassEffectOp(name) {
    // Handle Swift default-argument generators for .glassEffect(_:in:isEnabled:)
    if (name.endsWith('fA_')) {
      if (this.x(8)) { this.put(this.x(8), 1, 0, 0, 0) }
      return
    }
    if (name.endsWith('fA0_')) {
      if (name.includes('2in')) { if (this.x(8)) this.put(this.x(8), 0) }
      else this.ret(1)
      return
    }
    if (name.endsWith('fA1_')) {
      this.ret(1)
      return
    }
    const hasGlass = name.includes('AA5GlassV')
    const hasShape = name.includes('2in')
    const hasIsEnabled = name.includes('9isEnabled')
    let c = 0
    const glassPtr = hasGlass ? this.x(c++) : 0
    const shapePtr = hasShape ? this.x(c++) : 0
    const isEnabled = hasIsEnabled ? ((this.x(c++) & 1) !== 0) : true
    const selfMeta = this.x(c++)
    const shapeMeta = hasShape ? this.x(c++) : 0

    const { style, tint, interactive } = this.readGlassStruct(glassPtr)
    const shape = hasShape ? this.resolveGlassShape(shapeMeta, shapePtr) : 'capsule'
    const selfAddr = this.x(20)
    const ref = selfAddr ? this.ptr(selfAddr) : 0
    const objVal = ref ? this.objects.get(ref)?.value : null
    const directNode = objVal && typeof objVal === 'object' && 'kind' in objVal ? objVal : null
    const viewsBefore = this.views.length
    if (!directNode && selfMeta && selfAddr && this.typesByAddress.has(selfMeta)) {
      this.captureView(selfMeta, selfAddr)
    }

    if (isEnabled && style !== 'identity') {
      const props = { glass: true, glassStyle: style, glassShape: shape }
      if (tint) props.glassTint = tint
      if (interactive) props.glassInteractive = true
      if (this.views.length > viewsBefore) {
        for (let i = viewsBefore; i < this.views.length; i++) {
          this.views[i].glassProps = { ...props }
        }
      } else {
        const node = directNode || this.page?.elements?.at(-1) || null
        if (node) applyGlassPropsToNode(node, props, true)
      }
    }
    if (this.x(8)) {
      if (this.views.length > viewsBefore) this.put(this.x(8), 0)
      else if (selfAddr) this.copy(this.x(8), selfAddr, 8)
    }
  }
  glassEffectContainerOp(name) {
    if (name.endsWith('fA_')) {
      this.double(0, 0)
      this.ret(1) // Optional<CGFloat>.none
      return
    }
    const hasSpacing = name.includes('7spacing')
    const fn = this.x(hasSpacing ? 1 : 0)
    const ctx = this.x(hasSpacing ? 2 : 1)
    const meta = this.x(hasSpacing ? 3 : 2)
    const elemStart = this.page ? this.page.elements.length : 0
    const viewStart = this.views.length
    const buf = this.resultBuffer()
    if (fn) this.call(fn, { 8: buf, 20: ctx || 0, 21: 0 })
    if (meta && this.views.length === viewStart && (this.page?.elements?.length || 0) === elemStart) {
      this.captureView(meta, buf)
    }
    if (this.page) {
      for (let i = elemStart; i < this.page.elements.length; i++) {
        this.page.elements[i].glassContainer = true
      }
    }
    for (let i = viewStart; i < this.views.length; i++) {
      this.views[i].glassContainer = true
    }
    if (this.x(8)) this.put(this.x(8), this.ptr(buf))
  }
  glassEffectIdOp(name) {
    const idPtr = this.x(0)
    const ns = this.x(1)
    const selfMeta = this.x(2)
    const idMeta = this.x(3)
    const isOptional = name.includes('qd__Sg')
    const idStr = this.readHashableId(idPtr, idMeta, isOptional)
    const groupId = idStr !== null ? (ns ? `${ns}:${idStr}` : idStr) : null

    const selfAddr = this.x(20)
    const ref = selfAddr ? this.ptr(selfAddr) : 0
    const objVal = ref ? this.objects.get(ref)?.value : null
    const directNode = objVal && typeof objVal === 'object' && 'kind' in objVal ? objVal : null
    const viewsBefore = this.views.length
    if (!directNode && selfMeta && selfAddr && this.typesByAddress.has(selfMeta)) {
      this.captureView(selfMeta, selfAddr)
    }
    if (groupId !== null) {
      if (this.views.length > viewsBefore) {
        for (let i = viewsBefore; i < this.views.length; i++) {
          this.views[i].glassGroupId = groupId
        }
      } else {
        const node = directNode || this.page?.elements?.at(-1) || null
        if (node) node.glassGroupId = groupId
      }
    }
    if (this.x(8)) {
      if (this.views.length > viewsBefore) this.put(this.x(8), 0)
      else if (selfAddr) this.copy(this.x(8), selfAddr, 8)
    }
  }
  glassMetaOp(name) {
    if (name === '_$s7SwiftUI5GlassV2eeoiySbAC_ACtFZ') {
      const a = this.readGlassStruct(this.x(0))
      const b = this.readGlassStruct(this.x(1))
      const eq = a.style === b.style && a.tint === b.tint && a.interactive === b.interactive
      this.ret(eq ? 1 : 0)
      return
    }
    if (name === '_$s7SwiftUI16GlassButtonStyleVyAcA5GlassVcfC') {
      if (this.x(8) && this.x(0)) this.copy(this.x(8), this.x(0), 32)
      return
    }
    if (name === '_$s7SwiftUI5GlassVMa') {
      this.ret(this.frameworkType('Glass', 0, 32), 0)
      return
    }
    if (name === '_$s7SwiftUI16GlassButtonStyleVMa') {
      this.ret(this.frameworkType('GlassButtonStyle', 0, 32), 0)
      return
    }
    if (name === '_$s7SwiftUI25GlassProminentButtonStyleVMa') {
      this.ret(this.frameworkType('GlassProminentButtonStyle', 0, 8), 0)
      return
    }
  }
  namespaceOp(name) {
    if (name.endsWith('Ma')) {
      this.ret(this.frameworkType(name.includes('2IDV') ? 'Namespace.ID' : 'Namespace', 0, 8), 0)
      return
    }
    if (name.includes('12wrappedValue')) {
      const id = (this.x(20) ? this.ptr(this.x(20)) : 0) || this.x(0) || 1
      if (this.x(8)) this.put(this.x(8), id)
      this.ret(id)
      return
    }
    const id = this._namespaceSeq++
    if (this.x(8)) this.put(this.x(8), id)
    this.ret(id)
  }
  buttonStyleOp() {
    const stylePtr = this.x(0)
    const selfMeta = this.x(1)
    const styleMeta = this.x(2)
    const selfAddr = this.x(20)
    const styleName = styleMeta ? (this.typeAt(styleMeta)?.name || '') : ''
    let styleSpec = null
    if (styleName.includes('GlassProminentButtonStyle')) {
      this.noteDarkRead?.()
      const accent = this.options?.dark ? '#0a84ff' : '#007aff'
      styleSpec = {
        glass: true,
        glassStyle: 'regular',
        glassInteractive: true,
        glassShape: 'capsule',
        glassTint: accent,
        style: 'prominent',
      }
    } else if (styleName.includes('GlassButtonStyle')) {
      const base = stylePtr ? Number(this.word(stylePtr)) : 0
      const g = base >= 1 && base <= 3 ? this.readGlassStruct(stylePtr) : { style: 'regular', tint: undefined, interactive: true }
      if (g.style === 'identity') {
        styleSpec = { glass: false, style: 'GlassButtonStyle' }
      } else {
        styleSpec = {
          glass: true,
          glassStyle: g.style,
          glassInteractive: true,
          glassShape: 'capsule',
          style: 'GlassButtonStyle',
        }
        if (g.tint) styleSpec.glassTint = g.tint
      }
    } else if (styleName) {
      styleSpec = { glass: false, style: styleName }
    }

    const ref = selfAddr ? this.ptr(selfAddr) : 0
    const objVal = ref ? this.objects.get(ref)?.value : null
    const directNode = objVal && typeof objVal === 'object' && 'kind' in objVal ? objVal : null
    const viewsBefore = this.views.length
    if (styleSpec?.glass && !directNode && selfMeta && selfAddr && this.typesByAddress.has(selfMeta)) {
      this.captureView(selfMeta, selfAddr)
    }
    if (styleSpec) {
      if (this.views.length > viewsBefore) {
        for (let i = viewsBefore; i < this.views.length; i++) {
          this.views[i].buttonGlassStyle = { ...styleSpec }
        }
      } else {
        const node = directNode || this.page?.elements?.at(-1) || null
        if (node) applyButtonGlassStyleToNode(node, styleSpec)
      }
    }
    if (this.x(8)) {
      if (this.views.length > viewsBefore) this.put(this.x(8), 0)
      else if (selfAddr) this.copy(this.x(8), selfAddr, 8)
    }
  }
  quickLookPreviewOp(name) {
    // Support both direct 3-word Binding<URL?> in (x0, x1, x2) and indirect Binding ptr in x0.
    let bindingId = 0, snapshotUrl = 0, selfMeta = 0
    const x0 = this.x(0), x1 = this.x(1), x2 = this.x(2)
    if (x1 && (this.states.has(x1) || this.objects.get(x1)?.name === 'Binding')) {
      bindingId = x1
      snapshotUrl = x2
      selfMeta = name.includes('2in') ? this.x(4) : this.x(3)
    } else if (x0 && x0 > 0x1000 && !this.objects.has(x0)) {
      const candId = this.ptr(x0 + 8)
      const candVal = this.ptr(x0 + 16)
      if ((candId && (this.states.has(candId) || this.objects.get(candId)?.name === 'Binding')) ||
          (candVal && this.objects.has(candVal))) {
        bindingId = candId
        snapshotUrl = candVal
        selfMeta = name.includes('2in') ? this.x(2) : this.x(1)
      } else {
        bindingId = x1
        snapshotUrl = x2
        selfMeta = name.includes('2in') ? this.x(4) : this.x(3)
      }
    } else {
      bindingId = x1
      snapshotUrl = x2
      selfMeta = name.includes('2in') ? this.x(4) : this.x(3)
    }

    let urlHandle = snapshotUrl
    if (bindingId && this.states.has(bindingId)) {
      this.noteStateRead(bindingId)
      urlHandle = this.ptr(this.states.get(bindingId).value)
    } else if (bindingId && this.objects.get(bindingId)?.value?.get) {
      const obj = this.objects.get(bindingId).value
      const tmp = this.alloc(8)
      this.call(obj.get, { 0: obj.root || 0, 8: tmp, 20: obj.read || 0, 21: 0 })
      urlHandle = this.ptr(tmp)
    }

    let urlOrPath = ''
    if (urlHandle) {
      const rec = this.objects.get(urlHandle)
      if (typeof rec?.value === 'string') urlOrPath = rec.value
      else if (typeof rec?.value?.url === 'string') urlOrPath = rec.value.url
      else if (typeof rec?.value?.path === 'string') urlOrPath = rec.value.path
    }

    const selfAddr = this.x(20)
    const ref = selfAddr ? this.ptr(selfAddr) : 0
    const objVal = ref ? this.objects.get(ref)?.value : null
    const directNode = objVal && typeof objVal === 'object' && 'kind' in objVal ? objVal : null
    const viewsBefore = this.views.length
    if (!directNode && selfMeta && selfAddr && this.typesByAddress.has(selfMeta)) {
      this.captureView(selfMeta, selfAddr)
    }

    if (urlOrPath) {
      const { text, system } = quickLookTitleAndIcon(urlOrPath)
      const actionId = this.nextActionId()
      this.actions.set(actionId, {
        custom: true,
        quickLookDismiss: true,
        binding: bindingId,
        owner: this.activeView ?? 0,
      })
      this.element('quicklook', { text, value: urlOrPath, system, action: actionId })
    }
    if (this.x(8)) {
      if (this.views.length > viewsBefore) this.put(this.x(8), 0)
      else if (selfAddr) this.copy(this.x(8), selfAddr, 8)
    }
  }

  #passthroughSelfView(selfMeta) {
    const selfAddr = this.x(20)
    const ref = selfAddr ? this.ptr(selfAddr) : 0
    const objVal = ref ? this.objects.get(ref)?.value : null
    const directNode = objVal && typeof objVal === 'object' && 'kind' in objVal ? objVal : null
    const viewsBefore = this.views.length
    if (!directNode && selfMeta && selfAddr && this.typesByAddress.has(selfMeta)) {
      this.captureView(selfMeta, selfAddr)
    }
    if (this.x(8)) {
      if (this.views.length > viewsBefore) this.put(this.x(8), 0)
      else if (selfAddr) this.copy(this.x(8), selfAddr, 8)
    }
    return this.views.length > viewsBefore
  }

  fileExporterOp(name) {
    const binding = this.x(1)
    if (binding && this.states.has(binding)) this.noteStateRead(binding)
    const selfMeta = this.param(9)
    this.#passthroughSelfView(selfMeta)
  }

  linkTextOp(name) {
    const isStringProto = name.includes('SyRd__')
    let text = '', urlArg = 0
    if (isStringProto) {
      text = this.readStringProto(this.x(0), this.x(2))
      urlArg = this.x(1)
    } else {
      text = this.str(0)
      urlArg = this.x(4)
    }
    const urlRef = urlArg ? (this.objects.has(urlArg) ? urlArg : this.ptr(urlArg)) : 0
    const urlObj = urlRef ? this.objects.get(urlRef)?.value : null
    const url = typeof urlObj === 'string' ? urlObj : (typeof urlObj?.url === 'string' ? urlObj.url : '')
    const actionId = this.nextActionId()
    this.actions.set(actionId, { url })
    const ref = this.element('button', { role: 'link', text, url, action: actionId })
    if (this.x(8)) this.put(this.x(8), ref)
  }

  stackInitOp(name) {
    const isZStack = name.includes('6ZStackV')
    const fn = isZStack ? this.x(2) : this.x(3)
    const ctx = isZStack ? this.x(3) : this.x(4)
    const meta = isZStack ? this.x(4) : this.x(5)
    const out = this.resultBuffer()
    const viewsBefore = this.views.length
    if (fn) this.call(fn, { 8: out, 20: ctx || 0, 21: 0 })
    if (meta && this.views.length === viewsBefore) this.captureView(meta, out)
    if (this.x(8)) {
      if (this.views.length > viewsBefore) this.put(this.x(8), 0)
      else this.put(this.x(8), this.ptr(out))
    }
  }

  tupleViewInitOp() {
    const src = this.x(0), meta = this.x(1), out = this.x(8)
    const size = meta && this.typesByAddress.has(meta) ? this.sizeOf(meta) : 0
    if (out && src && size > 0 && size <= 65536) this.copy(out, src, size)
    if (!meta || !src) return
    const kind = Number(this.word(meta))
    if (kind === 0x301) {
      const count = Number(this.word(meta + 8))
      if (count > 0 && count <= 64) {
        for (let i = 0; i < count; i++) {
          const elemMeta = this.ptr(meta + 24 + i * 16)
          const elemOff = Number(this.word(meta + 32 + i * 16))
          if (elemMeta) this.captureView(elemMeta, src + elemOff)
        }
      }
    } else if (this.typesByAddress.has(meta)) {
      this.captureView(meta, src)
    }
  }

  conditionalContentInitOp() {
    const src = this.x(0), trueMeta = this.x(1), falseMeta = this.x(2), out = this.x(8)
    if (!out || !src) return
    const s1 = trueMeta && this.typesByAddress.has(trueMeta) ? this.sizeOf(trueMeta) : 8
    const s2 = falseMeta && this.typesByAddress.has(falseMeta) ? this.sizeOf(falseMeta) : 8
    const width = Math.min(512, Math.max(8, s1, s2) + 1)
    this.copy(out, src, width)
  }

  sectionInitOp(name) {
    const out = this.x(8)
    const buf = this.resultBuffer()
    const inMenu = this.page?.type === 'Menu'
    const markRole = (ref, meta, ptr, role) => {
      const node = ref ? this.objects.get(ref)?.value : null
      if (node && typeof node === 'object' && 'kind' in node) {
        if (!node.role) node.role = role
      } else if (meta && ptr && this.typesByAddress.has(meta)) {
        this.captureView(meta, ptr)
      }
    }
    const buildContent = (fn, ctx, meta) => {
      const before = this.views.length
      if (fn) this.call(fn, { 8: buf, 20: ctx || 0, 21: 0 })
      if (meta && this.views.length === before) this.captureView(meta, buf)
      return this.views.length > before
    }
    let captured = false
    if (name.includes('6header6footer7content')) {
      markRole(this.ptr(this.x(0)), this.x(4), this.x(0), 'heading')
      captured = buildContent(this.x(2), this.x(3), this.x(5))
      markRole(this.ptr(this.x(1)), this.x(6), this.x(1), 'note')
    } else if (name.includes('6header7content')) {
      markRole(this.ptr(this.x(0)), this.x(3), this.x(0), 'heading')
      captured = buildContent(this.x(1), this.x(2), this.x(4))
    } else if (name.includes('6footer7content')) {
      captured = buildContent(this.x(1), this.x(2), this.x(3))
      markRole(this.ptr(this.x(0)), this.x(4), this.x(0), 'note')
    } else if (name.includes('7content6header6footer')) {
      const hdrEls = this.evalTempElements(this.x(2), this.x(3))
      for (const el of hdrEls) { if (!el.role) el.role = 'heading'; this.page?.elements?.push(el) }
      captured = buildContent(this.x(0), this.x(1), this.x(6))
      const ftrEls = this.evalTempElements(this.x(4), this.x(5))
      for (const el of ftrEls) { if (!el.role) el.role = 'note'; this.page?.elements?.push(el) }
    } else if (name.includes('7content6header')) {
      const hdrEls = this.evalTempElements(this.x(2), this.x(3))
      for (const el of hdrEls) { if (!el.role) el.role = 'heading'; this.page?.elements?.push(el) }
      captured = buildContent(this.x(0), this.x(1), this.x(5))
    } else if (name.includes('7content6footer')) {
      captured = buildContent(this.x(0), this.x(1), this.x(4))
      const ftrEls = this.evalTempElements(this.x(2), this.x(3))
      for (const el of ftrEls) { if (!el.role) el.role = 'note'; this.page?.elements?.push(el) }
    } else if (name.includes('_7content') && name.includes('LocalizedStringKey')) {
      const title = this.str(0)
      if (title) this.element('text', { text: title, role: 'heading' })
      captured = buildContent(this.x(4), this.x(5), this.x(6))
    } else if (name.includes('_7content') && name.includes('SyRd__')) {
      const title = this.readStringProto(this.x(0), this.x(4))
      if (title) this.element('text', { text: title, role: 'heading' })
      captured = buildContent(this.x(1), this.x(2), this.x(3))
    } else {
      // Section(content:)
      captured = buildContent(this.x(0), this.x(1), this.x(2))
    }
    if (inMenu && this.page?.elements?.length) {
      const last = this.page.elements.at(-1)
      if (last && last.kind !== 'divider') this.element('divider', {})
    }
    if (out) this.put(out, captured ? 0 : this.ptr(buf))
  }

  listSelectionOp(name) {
    if (this.page) this.page.collection = 'list'
    const isSet = name.includes('VyShyxGGSg')
    const fn = isSet ? this.x(3) : this.x(1)
    const ctx = isSet ? this.x(4) : this.x(2)
    const contentMeta = isSet ? this.x(6) : this.x(4)
    const buf = this.resultBuffer()
    const before = this.views.length
    if (fn) this.call(fn, { 8: buf, 20: ctx || 0, 21: 0 })
    if (contentMeta && this.views.length === before) this.captureView(contentMeta, buf)
    if (this.x(8)) this.put(this.x(8), this.views.length > before ? 0 : this.ptr(buf))
  }

  splitViewInitOp(name) {
    const hasVis = name.includes('16columnVisibility')
    const hasMiddle = name.includes('7content6detail')
    if (hasVis) {
      const visPtr = this.x(0)
      const binding = visPtr ? this.ptr(visPtr + 8) : 0
      if (binding && this.states.has(binding)) this.noteStateRead(binding)
    }
    let c = hasVis ? 1 : 0
    const sideFn = this.param(c++), sideCtx = this.param(c++)
    const midFn = hasMiddle ? this.param(c++) : 0
    const midCtx = hasMiddle ? this.param(c++) : 0
    const detFn = this.param(c++), detCtx = this.param(c++)
    const sideMeta = this.param(c++)
    const midMeta = hasMiddle ? this.param(c++) : 0
    const detMeta = this.param(c++)

    const display = this.options.display || {}
    const logicalW = display.width || (this.options.tablet ? 768 : 393)
    const isWide = !!this.options.tablet || logicalW >= 600
    const runCol = (fn, ctx, meta, column, width) => {
      if (!fn) return
      const buf = this.resultBuffer()
      const start = this.views.length
      this.call(fn, { 8: buf, 20: ctx || 0, 21: 0 })
      if (meta && this.views.length === start) this.captureView(meta, buf)
      for (let i = start; i < this.views.length; i++) {
        if (!this.views[i].column) this.views[i].column = column
        if (width !== undefined && this.views[i].columnWidth === undefined) this.views[i].columnWidth = width
      }
    }
    if (isWide) {
      if (hasMiddle) {
        const sideW = Math.round(Math.min(240, Math.max(190, logicalW * 0.27)))
        const midW = Math.round(Math.min(280, Math.max(220, logicalW * 0.34)))
        const detW = Math.max(220, Math.round(logicalW - sideW - midW))
        runCol(sideFn, sideCtx, sideMeta, 'sidebar', sideW)
        runCol(midFn, midCtx, midMeta, 'detail', midW)
        runCol(detFn, detCtx, detMeta, 'supplementary', detW)
      } else {
        const sideW = Math.round(Math.min(300, Math.max(240, logicalW * 0.36)))
        runCol(sideFn, sideCtx, sideMeta, 'sidebar', sideW)
        runCol(detFn, detCtx, detMeta, 'detail')
      }
    } else {
      runCol(sideFn, sideCtx, sideMeta, 'sidebar')
      if (hasMiddle) runCol(midFn, midCtx, midMeta, 'content', 0)
      runCol(detFn, detCtx, detMeta, 'detail', 0)
    }
    if (this.x(8)) this.put(this.x(8), 0)
  }

  navLinkTextOp() {
    const text = this.str(0)
    const destPtr = this.x(4), destMeta = this.x(5)
    const size = destMeta && this.typesByAddress.has(destMeta) ? this.sizeOf(destMeta) : 8
    const copy = this.alloc(Math.max(16, size))
    if (destPtr && size > 0) this.copy(copy, destPtr, size)
    const actionId = this.nextActionId()
    this.actions.set(actionId, { direct: destMeta, value: copy })
    const ref = this.element('link', { text, action: actionId })
    if (this.x(8)) this.put(this.x(8), ref)
  }

  labelBuilderOp() {
    const titleEls = this.evalTempElements(this.x(0), this.x(1))
    const iconEls = this.evalTempElements(this.x(2), this.x(3))
    const text = titleEls.map(e => e.text).filter(Boolean).join(' ')
    const system = iconEls.find(e => e.system)?.system || ''
    const props = {}
    if (text) props.text = text
    if (system) props.system = system
    const ref = this.element('label', props)
    if (this.x(8)) this.put(this.x(8), ref)
  }

  labeledContentStrOp() {
    const termText = this.readStringProto(this.x(0), this.x(2))
    const valText = this.readStringProto(this.x(1), this.x(3))
    const tRef = this.element('text', { text: termText, role: 'term' })
    const vRef = this.element('text', { text: valText, role: 'value' })
    if (this.x(8)) this.put(this.x(8), tRef, vRef)
  }

  menuExtOp(name) {
    const out = this.x(8)
    const actionId = this.nextActionId()
    if (name.includes('13primaryAction')) {
      const contentFn = this.x(0), contentCtx = this.savedContext(this.x(1))
      const labelFn = this.x(2), labelCtx = this.x(3)
      const labelMeta = this.x(6), contentMeta = this.x(7)
      this.actions.set(actionId, {
        menu: true,
        action: contentFn,
        context: contentCtx,
        content: contentMeta,
        owner: this.activeView ?? 0,
      })
      const children = this.evalTempElements(labelFn, labelCtx)
      const ref = this.element('button', { action: actionId, children })
      if (out) this.put(out, ref, contentFn, contentCtx)
    } else {
      // Menu(_ titleKey: LocalizedStringKey, @ViewBuilder content:)
      const text = this.str(0)
      const contentFn = this.x(4), contentCtx = this.savedContext(this.x(5)), contentMeta = this.x(6)
      this.actions.set(actionId, {
        menu: true,
        action: contentFn,
        context: contentCtx,
        content: contentMeta,
        owner: this.activeView ?? 0,
      })
      const ref = this.element('button', { text, action: actionId })
      if (out) this.put(out, ref, contentFn, contentCtx)
    }
  }

  outlineGroupOp() {
    const dataPtr = this.x(0), childrenKeyPath = this.x(1)
    const fn = this.x(2), ctx = this.x(3), dataMeta = this.x(4), leafMeta = this.x(5)
    const buf = this.resultBuffer()
    const elemType = (() => {
      const ref = dataMeta ? this.typeAt(dataMeta)?.typeref : null
      const key = ref?.key || ''
      if (key.startsWith('Say') && key.endsWith('G')) {
        const inner = key.slice(3, -1)
        const hit = this.metadata.get(inner)
        if (hit) return hit
      }
      const desc = ref?.parts?.[0]?.ref
      if (desc && this.descriptors.has(desc)) return this.resolveType(this.descriptors.get(desc))
      return 0
    })()
    const stride = elemType ? (this.ptr(this.ptr(elemType - 8) + 72) || this.sizeOf(elemType)) : 0
    let emitted = 0
    const walkArray = (arrHandle, depth) => {
      if (!arrHandle || depth > 8 || emitted >= 256) return
      const count = Number(this.word(arrHandle + 16))
      if (count <= 0 || count > 256 || !stride) return
      for (let i = 0; i < count && emitted < 256; i++) {
        emitted++
        const itemPtr = arrHandle + 32 + i * stride
        const before = this.views.length
        if (fn) this.call(fn, { 0: itemPtr, 8: buf, 20: ctx || 0, 21: 0 })
        if (leafMeta && this.views.length === before) this.captureView(leafMeta, buf)
        if (childrenKeyPath && this.symbols.has('_swift_getAtKeyPath')) {
          const optOut = this.alloc(16)
          try {
            this.call(this.symbol('_swift_getAtKeyPath'), { 0: itemPtr, 1: childrenKeyPath, 8: optOut, 21: 0 })
            const childArr = this.ptr(optOut)
            if (childArr && childArr > 0x1000 && this.allocations.has(childArr)) {
              walkArray(childArr, depth + 1)
            }
          } catch {}
        }
      }
    }
    if (dataPtr) walkArray(this.ptr(dataPtr), 0)
    if (this.x(8)) this.put(this.x(8), 0)
  }

  timelineViewOp(name) {
    if (name.includes('PeriodicTimelineSchedule')) {
      if (this.x(8)) {
        this.writeFloatAt(this.x(8), this.double(0), 8)
        this.writeFloatAt(this.x(8) + 8, this.double(1), 8)
      }
      return
    }
    const fn = this.x(1), ctx = this.x(2), contentMeta = this.x(4)
    const tlCtx = this.alloc(24)
    const swiftEpochSecs = (Date.now() - 978307200000) / 1000
    this.writeFloatAt(tlCtx, swiftEpochSecs, 8)
    this.put(tlCtx + 8, 0) // cadence = .live
    const buf = this.resultBuffer()
    const before = this.views.length
    if (fn) this.call(fn, { 0: tlCtx, 8: buf, 20: ctx || 0, 21: 0 })
    if (contentMeta && this.views.length === before) this.captureView(contentMeta, buf)
    if (this.x(8)) this.put(this.x(8), this.views.length > before ? 0 : this.ptr(buf))
  }

  pasteButtonOp() {
    const actionId = this.nextActionId()
    const onPasteFn = this.x(1), onPasteCtx = this.savedContext(this.x(2))
    this.actions.set(actionId, { custom: true, paste: true, action: onPasteFn, context: onPasteCtx })
    const ref = this.element('button', { text: 'Paste', system: 'doc.on.clipboard', action: actionId })
    if (this.x(8)) this.put(this.x(8), ref)
  }

  inspectorOp() {
    const binding = this.x(1)
    let shown = (this.x(2) & 1) !== 0
    if (binding && this.states.has(binding)) {
      this.noteStateRead(binding)
      shown = this.byte(this.states.get(binding).value) !== 0
    }
    const contentFn = this.x(3), contentCtx = this.x(4)
    const selfMeta = this.x(5), contentMeta = this.x(6)
    this.#passthroughSelfView(selfMeta)
    if (shown && contentFn) {
      const buf = this.resultBuffer()
      const before = this.views.length
      this.call(contentFn, { 8: buf, 20: contentCtx || 0, 21: 0 })
      if (contentMeta && this.views.length === before) this.captureView(contentMeta, buf)
    }
  }

  pathLayoutOp(name) {
    if (name.startsWith('_$s7SwiftUI4PathV')) {
      if (name.endsWith('ACycfC')) {
        const ref = this.object('Path', { ops: [] })
        if (this.x(8)) this.put(this.x(8), ref)
        this.ret(ref)
        return
      }
      const pRef = this.x(20) ? this.ptr(this.x(20)) : 0
      const ops = this.objects.get(pRef)?.value?.ops
      if (ops) {
        if (name.includes('4move2to')) ops.push({ op: 'move', x: this.double(0), y: this.double(1) })
        else if (name.includes('6addArc')) ops.push({ op: 'arc', cx: this.double(0), cy: this.double(1), r: this.double(2) })
        else if (name.includes('12closeSubpath')) ops.push({ op: 'close' })
      }
      return
    }
    if (name.startsWith('_$s7SwiftUI13LayoutSubviewV')) {
      if (name.includes('12sizeThatFits')) {
        this.double(0, 44); this.double(1, 44)
      }
      return
    }
    if (name.startsWith('_$s7SwiftUI14LayoutSubviewsV')) {
      const ref = this.object('LayoutSubview', { index: this.x(0) })
      if (this.x(8)) this.put(this.x(8), ref)
      this.ret(ref)
      return
    }
    if (name.startsWith('_$s7SwiftUI14ViewDimensionsV')) {
      this.double(0, 0)
      return
    }
    if (name.startsWith('_$s7SwiftUI24ButtonStyleConfigurationV')) {
      if (name.includes('9isPressed')) { this.ret(0); return }
      const selfAddr = this.x(20)
      const val = selfAddr ? this.ptr(selfAddr) : 0
      if (this.x(8)) this.put(this.x(8), val)
      this.ret(val)
      return
    }
    if (name.startsWith('_$s7SwiftUI8EditModeO9isEditing')) {
      const tag = this.x(20) ? this.byte(this.x(20)) : 1
      this.ret(tag === 0 ? 1 : 0)
      return
    }
    if (name.startsWith('_$sSM7SwiftUIE4move')) {
      // MutableCollection.move(fromOffsets: IndexSet, toOffset: Int)
      const selfPtr = this.x(20), indexSet = this.x(0), toOffset = Number(BigInt.asIntN(64, this.reg(1))), meta = this.x(2)
      const arr = selfPtr ? this.ptr(selfPtr) : 0
      if (!arr || !this.allocations.has(arr)) return
      const count = Number(this.word(arr + 16))
      if (count <= 1 || count > 4096) return
      const ref = meta ? this.typeAt(meta)?.typeref : null
      const key = ref?.key || ''
      let elemMeta = 0
      if (key.startsWith('Say') && key.endsWith('G')) elemMeta = this.metadata.get(key.slice(3, -1)) || 0
      if (!elemMeta && ref?.parts?.[0]?.ref && this.descriptors.has(ref.parts[0].ref)) {
        elemMeta = this.resolveType(this.descriptors.get(ref.parts[0].ref))
      }
      const stride = elemMeta ? (this.ptr(this.ptr(elemMeta - 8) + 72) || this.sizeOf(elemMeta)) : 8
      if (!stride || stride > 4096) return
      const idxObj = this.objects.get(indexSet)?.value
      const indices = idxObj instanceof Set ? [...idxObj].filter(i => i >= 0 && i < count).sort((a, b) => a - b)
        : Array.isArray(idxObj) ? idxObj.filter(i => i >= 0 && i < count).sort((a, b) => a - b) : []
      if (!indices.length) return
      const moving = new Set(indices)
      const kept = [], moved = []
      let target = Math.max(0, Math.min(count, toOffset))
      for (const idx of indices) if (idx < target) target--
      for (let i = 0; i < count; i++) {
        const chunk = this.read(arr + 32 + i * stride, stride)
        if (moving.has(i)) moved.push(chunk)
        else kept.push(chunk)
      }
      const reordered = [...kept.slice(0, target), ...moved, ...kept.slice(target)]
      for (let i = 0; i < reordered.length; i++) this.write(arr + 32 + i * stride, reordered[i])
    }
  }

  commandsFocusOp(name) {
    const out = this.x(8)
    const validOut = out >= 0x100000
    if (name.startsWith('_$s7SwiftUI21CommandGroupPlacementV')) {
      this.ret(0)
      return
    }
    if (name.startsWith('_$s7SwiftUI12FocusedValueV')) {
      if (name.includes('7content')) {
        if (validOut) { this.put(out, 0, 0); this.put8(out, 1) }
      } else if (validOut) {
        this.put(out, this.x(0), 0)
      }
      return
    }
    if (name.startsWith('_$s7SwiftUI13FocusedValuesV')) {
      if (name.endsWith('ig') && validOut) {
        const meta = this.x(0)
        const sz = meta && this.typesByAddress.has(meta) ? this.sizeOf(meta) : 8
        this.zeroBytes(out, sz)
        this.put8(out + sz, 1) // .none
      }
      return
    }
    // CommandMenu / CommandGroup / TupleCommandContent
    if (validOut) this.put(out, 0, 0)
    this.ret(0)
  }

  keyframeModOp(name) {
    if (name.startsWith('_$s7SwiftUI4ViewPAAE16keyframeAnimator')) {
      this.#passthroughSelfView(this.x(6))
      return
    }
    if (name.startsWith('_$s7SwiftUI4ViewPAAE17searchSuggestions')) {
      this.#passthroughSelfView(this.x(2))
      return
    }
    if (name.startsWith('_$s7SwiftUI4ViewPAAE015navigationSplitC11ColumnWidth') ||
        name.startsWith('_$s7SwiftUI4ViewPAAE20inspectorColumnWidth')) {
      this.#passthroughSelfView(this.x(4))
      return
    }
    if (this.x(8) >= 0x100000) this.put(this.x(8), 0, 0)
    this.ret(0)
  }

  extValueOp(name) {
    if (name.startsWith('_$s7SwiftUI5ColorV_5white7opacity')) {
      const w = Math.max(0, Math.min(1, this.double(0)))
      const a = Math.max(0, Math.min(1, this.double(1)))
      const c = Math.round(w * 255)
      this.ret(this.color(`rgba(${c},${c},${c},${a})`))
      return
    }
    if (name.startsWith('_$s7SwiftUI4TextV10fontWeight')) {
      // Optional<Font.Weight> is 2 words (x0, x1); self: Text is 4 words (x2..x5)
      this.ret(this.reg(2), this.reg(3), this.reg(4), this.reg(5))
      return
    }
    if (name.startsWith('_$s7SwiftUI7BindingV9animation')) {
      const selfAddr = this.x(20), meta = this.x(1), out = this.x(8)
      const valSize = meta && this.typesByAddress.has(meta) ? this.sizeOf(meta) : 16
      const width = 16 + Math.max(16, valSize)
      if (out && selfAddr) this.copy(out, selfAddr, width)
      return
    }
    if (name.startsWith('_$s7SwiftUI18ListSectionSpacingV6custom')) {
      if (this.x(8)) this.writeFloatAt(this.x(8), this.double(0), 8)
      this.ret(this.reg(0))
      return
    }
    if (name.startsWith('_$s7SwiftUI16ProposedViewSizeV11unspecified')) {
      if (this.x(8)) {
        this.zeroBytes(this.x(8), 32)
        this.put8(this.x(8) + 8, 1)
        this.put8(this.x(8) + 24, 1)
      }
      this.ret(0, 1, 0, 1)
      return
    }
    if (name.startsWith('_$s7SwiftUI13KeyEquivalentV6delete')) {
      if (this.x(8)) this.put(this.x(8), ...this.pair('\x7f'))
      return
    }
  }

  envPropOp(name) {
    const out = this.x(8)
    const reading = this.readingEnvironment
    if (name.includes('9isEnabledSbvg')) {
      if (reading) reading.id = 'isEnabled'
      this.ret(1)
      return
    }
    if (name.includes('19horizontalSizeClass')) {
      if (reading) reading.id = 'horizontalSizeClass'
      const width = this.options?.display?.width ?? 393
      const regular = width >= 600 ? 1 : 0
      if (out) { this.put8(out, regular); this.put8(out + 1, 0) }
      this.ret(regular)
      return
    }
    if (name.includes('11undoManager')) {
      this.ret(0)
      return
    }
    if (name.includes('9lineLimitSiSgvg')) {
      this.ret(0, 1) // Optional<Int>.none
      return
    }
    if (name.includes('15textContentTypeSSSgvg')) {
      this.ret(0, 0) // Optional<String>.none
      return
    }
    if (name.includes('10imageScale') || name.includes('11controlSize')) {
      if (out) this.put8(out, 1) // .medium / .regular
      this.ret(1)
      return
    }
    if (name.includes('22multilineTextAlignment')) {
      if (out) this.put8(out, 0) // .leading
      this.ret(0)
      return
    }
    if (name.includes('8editMode')) {
      if (out) { this.zeroBytes(out, 32); this.put8(out + 32, 1) } // nil Binding<EditMode>?
      this.ret(0)
      return
    }
    // font / tint / tintColor / contentTransition / listSectionSpacing / symbolRenderingMode -> nil/default
    if (out) this.zeroBytes(out, 16)
    this.ret(0, 0)
  }

  witnessDefaultOp(name) {
    if (name.includes('11coordinator11CoordinatorQzvg')) {
      const selfAddr = this.x(20), out = this.x(8)
      if (out && selfAddr) this.copy(out, selfAddr, 8)
      this.ret(selfAddr ? this.ptr(selfAddr) : 0)
      return
    }
    if (name.includes('20writableContentTypes')) {
      this.ret(this.emptyArray())
      return
    }
    if (name.includes('29FileDocumentReadConfigurationV4file')) {
      this.ret(this.x(20) ? this.ptr(this.x(20)) : 0)
      return
    }
    if (name.includes('12sizeThatFits')) {
      this.double(0, 44); this.double(1, 44)
      if (this.x(8)) { this.writeFloatAt(this.x(8), 44, 8); this.writeFloatAt(this.x(8) + 8, 44, 8) }
      return
    }
    if (name.includes('14_viewListCount')) {
      this.ret(1, 0) // Optional<Int>.some(1)
      return
    }
    if (name.includes('17explicitAlignment')) {
      this.ret(0, 1) // Optional<CGFloat>.none
      return
    }
    if (this.x(8) >= 0x100000) this.put(this.x(8), 0, 0)
    this.ret(0, 0)
  }

  uiControl(op, name) {
    switch (op) {
      case 0: return this.tabViewOp(name)
      case 1: return this.tabEntryOp(name)
      case 2: return this.tabItemOp()
      case 3: return this.tagOp(name)
      case 4: return this.badgeOp(name)
      case 5: return this.sliderOp(name)
      case 6: return this.stepperOp(name)
      case 7: return this.disclosureOp(name)
      case 8: return this.gaugeOp(name)
      case 9: return this.gaugeStyleOp()
      case 10: return this.unavailableOp(name)
      case 11: return this.datePickerOp(name)
      case 12: return this.colorPickerOp(name)
      case 13: return this.gridOp(name)
      case 14: return this.redactedOp(name)
      case 15: return this.glassEffectOp(name)
      case 16: return this.glassEffectContainerOp(name)
      case 17: return this.glassEffectIdOp(name)
      case 18: return this.glassMetaOp(name)
      case 19: return this.namespaceOp(name)
      case 20: return this.quickLookPreviewOp(name)
      case 21: return this.buttonStyleOp()
      case 22: return this.fileExporterOp(name)
      case 23: return this.linkTextOp(name)
      case 24: return this.stackInitOp(name)
      case 25: return this.tupleViewInitOp()
      case 26: return this.conditionalContentInitOp()
      case 27: return this.sectionInitOp(name)
      case 28: return this.listSelectionOp(name)
      case 29: return this.splitViewInitOp(name)
      case 30: return this.navLinkTextOp()
      case 31: return this.labelBuilderOp()
      case 32: return this.labeledContentStrOp()
      case 33: return this.menuExtOp(name)
      case 34: return this.outlineGroupOp()
      case 35: return this.timelineViewOp(name)
      case 36: return this.pasteButtonOp()
      case 37: return this.inspectorOp()
      case 38: return this.pathLayoutOp(name)
      case 39: return this.commandsFocusOp(name)
      case 40: return this.keyframeModOp(name)
      case 41: return this.extValueOp(name)
    }
  }

  // --- 4. FocusState, SceneStorage, NavigationPath, Popover ---
  focusInit(isBool) {
    const id = this.alloc(16)
    if (isBool) {
      const storage = this.alloc(16)
      this.focusStates.set(id, {
        id, type: this.frameworkType('Sb', 0, 1), value: storage, size: 1, innerSize: 1, isOptional: false, owner: this.activeView ?? 0,
      })
      this.ret(0, id, 0)
    } else {
      const innerMeta = this.x(0)
      const innerSize = innerMeta && this.typesByAddress.has(innerMeta) ? this.sizeOf(innerMeta) : 8
      const optSize = innerSize + 1
      const storage = this.alloc(Math.max(16, optSize + 8))
      this.put8(storage + innerSize, 1) // .none
      this.focusStates.set(id, {
        id, type: innerMeta, value: storage, size: optSize, innerSize, isOptional: true, owner: this.activeView ?? 0,
      })
      if (this.x(8)) this.put(this.x(8), 0, id, 0)
      this.ret(0, id, 0)
    }
  }
  focusGet() {
    const self = this.x(20), meta = this.x(0), out = this.x(8)
    const id = self ? this.ptr(self + 8) : 0
    const fs = id ? this.focusStates.get(id) : null
    if (fs && out) {
      this.noteStateRead(id)
      const width = meta && this.typesByAddress.has(meta) ? Math.min(this.sizeOf(meta), fs.size) : fs.size
      this.copy(out, fs.value, width)
    } else if (self && out) {
      this.put8(out, this.byte(self))
    }
  }
  focusSet() {
    const source = this.x(0), meta = this.x(1), self = this.x(20)
    const id = self ? this.ptr(self + 8) : 0
    let fs = id ? this.focusStates.get(id) : null
    if (!fs) {
      if (id) {
        const size = meta && this.typesByAddress.has(meta) ? this.sizeOf(meta) : 1
        fs = { id, type: meta, value: this.alloc(Math.max(16, size)), size, innerSize: size, isOptional: false, owner: this.activeView ?? 0 }
        this.focusStates.set(id, fs)
      } else if (self) {
        this.put8(self, this.byte(source))
        return
      }
    }
    const width = meta && this.typesByAddress.has(meta) ? Math.min(this.sizeOf(meta), fs.size) : fs.size
    const prev = this.read(fs.value, width), next = this.read(source, width)
    if (!sameBytes(prev, next)) {
      this.copy(fs.value, source, width)
      this.noteStateMutation(id)
      this.markDirtyFrom(fs.owner ?? 0)
    }
  }
  focusedOp(name) {
    const isEquals = name.includes('6equals')
    let id = this.x(1)
    if (!this.focusStates.has(id) && this.x(0)) {
      const candidate = this.ptr(this.x(0) + 8)
      if (this.focusStates.has(candidate)) id = candidate
    }
    const fs = id ? this.focusStates.get(id) : null
    let isFocused = false
    if (fs) {
      this.noteStateRead(id)
      if (isEquals) {
        const valPtr = this.x(2), valMeta = this.x(4)
        const innerSize = valMeta && this.typesByAddress.has(valMeta) ? this.sizeOf(valMeta) : fs.innerSize
        if (fs.isOptional) {
          const isSome = this.byte(fs.value + innerSize) === 0
          if (isSome && valPtr) isFocused = sameBytes(this.read(fs.value, innerSize), this.read(valPtr, innerSize))
        } else if (valPtr) {
          isFocused = sameBytes(this.read(fs.value, innerSize), this.read(valPtr, innerSize))
        }
      } else {
        isFocused = this.byte(fs.value) !== 0
      }
    }
    const node = this.targetNode(this.x(20))
    if (node) node.focused = isFocused
    if (this.x(8)) this.put(this.x(8), this.x(20))
  }
  injectFocus(address, offset, previous, reuse) {
    if (previous && reuse) {
      const old = this.ptr(previous + offset + 8)
      if (old && this.focusStates.has(old)) {
        this.put(address + 8, old)
        this.focusStates.get(old).owner = this.activeView ?? 0
        return
      }
    }
    const cur = this.ptr(address + 8)
    if (cur && this.focusStates.has(cur)) this.focusStates.get(cur).owner = this.activeView ?? 0
  }

  sceneStorageInit(name) {
    const hasDefault = name.includes('12wrappedValue')
    let kind = 'string', fallback = '', key = '', optional = !hasDefault
    if (name.includes('ACySbG') || name.includes('ACySbSgG')) {
      kind = 'bool'
      fallback = hasDefault ? (this.x(0) & 1) !== 0 : null
      key = this.str(hasDefault ? 1 : 0)
    } else if (name.includes('ACySiG') || name.includes('ACySiSgG')) {
      kind = 'int'
      fallback = hasDefault ? Number(BigInt.asIntN(64, this.reg(0))) : null
      key = this.str(hasDefault ? 1 : 0)
    } else if (name.includes('ACySdG') || name.includes('ACySdSgG')) {
      kind = 'double'
      fallback = hasDefault ? this.double(0) : null
      key = this.str(0)
    } else if (name.includes('4DataV')) {
      kind = 'data'
      fallback = hasDefault ? this.data(this.reg(0), this.reg(1)) : null
      key = this.str(hasDefault ? 2 : 0)
    } else {
      kind = 'string'
      fallback = hasDefault ? this.str(0) : null
      key = this.str(hasDefault ? 2 : 0)
    }
    const ref = this.object('SceneStorage', { key, kind, fallback, optional })
    this.ret(ref)
  }
  #encodeSceneValue(out, rec, val) {
    if (rec.optional && (val === null || val === undefined)) {
      if (rec.kind === 'string') { this.put(out, 0, 0) }
      else if (rec.kind === 'bool') { this.put8(out, 2) }
      else if (rec.kind === 'data') { this.put(out, 0, 0) }
      else { this.put(out, 0); this.put8(out + 8, 1) }
      return
    }
    if (rec.kind === 'bool') this.put8(out, val ? 1 : 0)
    else if (rec.kind === 'int') { this.writeInt64At(out, val); if (rec.optional) this.put8(out + 8, 0) }
    else if (rec.kind === 'double') { this.writeFloatAt(out, val, 8); if (rec.optional) this.put8(out + 8, 0) }
    else if (rec.kind === 'data') this.put(out, ...this.dataPair(val))
    else this.put(out, ...this.pair(String(val)))
  }
  #decodeSceneValue(source, rec) {
    if (rec.optional) {
      if (rec.kind === 'bool') { const b = this.byte(source); return b > 1 ? null : b !== 0 }
      if (rec.kind === 'string') { return this.word(source + 8) === 0n ? null : this.strAt(source) }
      if (rec.kind === 'data') { return this.word(source + 8) === 0n ? null : this.data(this.word(source), this.word(source + 8)) }
      if ((this.byte(source + 8) & 1) !== 0) return null
    }
    if (rec.kind === 'bool') return this.byte(source) !== 0
    if (rec.kind === 'int') return this.readInt64At(source)
    if (rec.kind === 'double') return this.readFloatAt(source, 8)
    if (rec.kind === 'data') return this.data(this.word(source), this.word(source + 8))
    return this.strAt(source)
  }
  sceneStorageGet() {
    const ref = this.x(0) || (this.x(20) ? this.ptr(this.x(20)) : 0)
    const rec = this.objects.get(ref)?.value
    if (!rec) return
    this.notePrefRead('scene:' + rec.key)
    const val = this.sceneStorage.has(rec.key) ? this.sceneStorage.get(rec.key) : rec.fallback
    this.#encodeSceneValue(this.x(8), rec, val)
  }
  sceneStorageSet(name) {
    const source = this.x(0)
    const ref = name === 'sceneStorage.set' ? this.x(20) : (this.x(1) || (this.x(20) ? this.ptr(this.x(20)) : 0))
    const rec = this.objects.get(ref)?.value
    if (!rec) return
    const nextVal = this.#decodeSceneValue(source, rec)
    const prevVal = this.sceneStorage.has(rec.key) ? this.sceneStorage.get(rec.key) : rec.fallback
    const same = rec.kind === 'data' && prevVal instanceof Uint8Array && nextVal instanceof Uint8Array
      ? sameBytes(prevVal, nextVal)
      : prevVal === nextVal
    if (!same) {
      if (nextVal === null) this.sceneStorage.delete(rec.key)
      else this.sceneStorage.set(rec.key, nextVal)
      this.invalidatePref('scene:' + rec.key)
    }
  }
  sceneStorageBind() {
    const ref = this.x(0) || (this.x(20) ? this.ptr(this.x(20)) : 0)
    const rec = this.objects.get(ref)?.value
    const out = this.x(8)
    if (!rec || !out) return
    this.notePrefRead('scene:' + rec.key)
    const bindingId = this.object('Binding', { set: this.symbol('sceneStorage.set'), write: ref })
    this.put(out, 0, bindingId)
    const val = this.sceneStorage.has(rec.key) ? this.sceneStorage.get(rec.key) : rec.fallback
    this.#encodeSceneValue(out + 16, rec, val)
  }

  navPathInit() {
    const handle = this.object('NavigationPath', { items: [] })
    if (this.x(8)) this.put(this.x(8), handle)
    this.ret(handle)
  }
  navPathCount() {
    const handle = this.x(20) ? this.ptr(this.x(20)) : this.x(0)
    const obj = this.objects.get(handle)?.value
    this.ret(obj?.items?.length || 0)
  }
  navPathEmpty() {
    const handle = this.x(20) ? this.ptr(this.x(20)) : this.x(0)
    const obj = this.objects.get(handle)?.value
    this.ret(!obj?.items?.length ? 1 : 0)
  }
  #notifyNavPathState(selfPtr) {
    if (!selfPtr) return
    for (const [id, st] of this.states) {
      if (st.value === selfPtr) {
        this.noteStateMutation(id)
        this.markDirtyFrom(st.view ?? 0)
        return
      }
    }
  }
  navPathAppend() {
    const valPtr = this.x(0), meta = this.x(1), selfPtr = this.x(20)
    const oldHandle = selfPtr ? this.ptr(selfPtr) : 0
    const oldItems = this.objects.get(oldHandle)?.value?.items || []
    const size = meta && this.typesByAddress.has(meta) ? this.sizeOf(meta) : 8
    const buf = this.alloc(Math.max(8, size))
    this.copy(buf, valPtr, size)
    const newHandle = this.object('NavigationPath', { items: [...oldItems, { meta, value: buf, size }] })
    if (selfPtr) this.put(selfPtr, newHandle)
    this.#notifyNavPathState(selfPtr)
  }
  navPathRemoveLast() {
    const k = Number(BigInt.asIntN(64, this.reg(0)))
    const selfPtr = this.x(20)
    const oldHandle = selfPtr ? this.ptr(selfPtr) : 0
    const oldItems = this.objects.get(oldHandle)?.value?.items || []
    const drop = Math.max(0, k)
    const next = drop >= oldItems.length ? [] : oldItems.slice(0, oldItems.length - drop)
    const newHandle = this.object('NavigationPath', { items: next })
    if (selfPtr) this.put(selfPtr, newHandle)
    this.#notifyNavPathState(selfPtr)
  }
  navPathStack(source, binding, first, start, output) {
    const handle = binding && this.states.has(binding)
      ? this.ptr(this.states.get(binding).value)
      : this.ptr(source + 16)
    const obj = handle ? this.objects.get(handle) : null
    if (!obj || obj.name !== 'NavigationPath') return false
    if (binding && this.states.has(binding)) this.noteStateRead(binding)
    const dests = this.modifiers.slice(first).filter(m => m.name === 'destination')
    const items = obj.value.items
    const count = items.length
    this.navigation = { isPath: true, binding, pathHandle: handle, array: handle, count, dests }
    if (count > 0 && dests.length > 0) {
      const top = items[count - 1]
      const topName = top.meta ? this.typeAt(top.meta)?.name : ''
      const dest = dests.find(d => d.route === top.meta || (topName && d.route && this.typeAt(d.route)?.name === topName))
        || (dests.length === 1 && !top.meta ? dests[0] : null)
      if (dest) {
        this.views.length = start
        this.call(dest.content, { 0: top.value, 8: output, 20: dest.context || 0, 21: 0 })
        if (dest.target && this.views.length === start) this.captureView(dest.target, output)
        for (let i = start; i < this.views.length; i++) {
          this.views[i].route = handle
          this.views[i].navigationKey = handle
          this.views[i].navigationDepth = count
        }
      }
    }
    return true
  }
  navPathChange(nav, route, value) {
    const curHandle = nav.binding && this.states.has(nav.binding)
      ? this.ptr(this.states.get(nav.binding).value)
      : nav.pathHandle
    const items = this.objects.get(curHandle)?.value?.items || []
    if (!route) {
      if (!items.length) return true
      const nextHandle = this.object('NavigationPath', { items: items.slice(0, -1) })
      const ref = this.alloc(8); this.put(ref, nextHandle)
      this.setBinding(nav.binding, ref, 8)
      this.dirty = true; this.dirtyFrom = 0
      return true
    }
    const routeName = this.typeAt(route)?.name || ''
    const matched = nav.dests?.find(d => d.route === route || (routeName && d.route && this.typeAt(d.route)?.name === routeName))
    if (!matched) return false
    const size = this.sizeOf(route)
    const buf = this.alloc(Math.max(8, size))
    this.copy(buf, value, size)
    const nextHandle = this.object('NavigationPath', { items: [...items, { meta: route, value: buf, size }] })
    const ref = this.alloc(8); this.put(ref, nextHandle)
    this.setBinding(nav.binding, ref, 8)
    this.dirty = true; this.dirtyFrom = 0
    return true
  }

  popoverOp(name) {
    const isItem = name.includes('4item')
    const hasAnchor = name.includes('16attachmentAnchor')
    const hasArrow = name.includes('9arrowEdge')
    let mod
    if (isItem) {
      const ptr = this.x(0)
      const binding = this.ptr(ptr + 8)
      if (binding && this.states.has(binding)) this.noteStateRead(binding)
      const c = 1 + (hasAnchor ? 1 : 0) + (hasArrow ? 1 : 0)
      const content = this.param(c), ctx = this.param(c + 1)
      const meta = this.param(c + 3), target = this.param(c + 4)
      const source = ptr + 16
      const shown = this.hasPresentedItem(source, meta)
      let payload = 0
      if (shown) {
        const size = this.sizeOf(meta)
        payload = this.alloc(Math.max(16, size))
        this.copy(payload, source, size)
      }
      mod = {
        name: 'sheet', presentation: 'popover', binding, dismiss: 0, content, target, shown,
        owner: this.activeView, level: this.sheets.length,
      }
      if (meta) mod.itemType = meta
      if (payload) mod.item = payload
      if (shown) mod.context = this.savedContext(ctx)
    } else {
      const binding = this.x(1), shown = (this.x(2) & 1) !== 0
      if (binding && this.states.has(binding)) this.noteStateRead(binding)
      const c = 3 + (hasAnchor ? 1 : 0) + (hasArrow ? 1 : 0)
      const content = this.param(c), ctx = this.param(c + 1)
      const target = this.param(c + 3)
      mod = {
        name: 'sheet', presentation: 'popover', binding, dismiss: 0, content, target, shown,
        owner: this.activeView, level: this.sheets.length,
      }
      if (shown) mod.context = this.savedContext(ctx)
    }
    this.modifiers.push(mod)
    if (this.x(8)) this.put(this.x(8), this.x(20))
  }

  uiFramework(op, name) {
    switch (op) {
      case 13: return this.focusInit(true)
      case 73: return this.obsInit()
      case 74: return this.obsAccess()
      case 75: return this.obsWillSet()
      case 76: return this.invalidateObservation()
      case 77: return this.obsWithMutation()
      case 78: return this.obsWithTracking()
      case 79: return this.ret(this.frameworkType('ObservationRegistrar', 0, 8), 0)
      case 80: return this.focusInit(false)
      case 81: return this.focusGet()
      case 82: return this.focusSet()
      case 83: return this.focusedOp(name)
      case 84: return this.sceneStorageInit(name)
      case 85: return this.sceneStorageGet()
      case 86: return this.sceneStorageSet(name)
      case 87: return this.sceneStorageBind()
      case 88: return this.navPathInit()
      case 89: return this.navPathCount()
      case 90: return this.navPathEmpty()
      case 91: return this.navPathAppend()
      case 92: return this.navPathRemoveLast()
      case 93: return this.ret(this.frameworkType('NavigationPath', 0, 8), 0)
      case 95: return this.popoverOp(name)
      case 101: return this.envPropOp(name)
      case 102: return this.witnessDefaultOp(name)
    }
  }

  customControl(action, editing, text) {
    if (action.tabSelect) {
      if (action.binding) {
        const size = action.tagSize || 8
        const buf = this.alloc(Math.max(8, size))
        if (action.tagBytes) this.write(buf, action.tagBytes)
        else this.writeInt64At(buf, action.tabIndex)
        this.setBinding(action.binding, buf, size)
      } else {
        this.tabSelections.set(action.tabKey, action.tabIndex)
        this.noteStateMutation(action.tabKey)
        this.markDirtyFrom(action.owner ?? 0)
      }
      return true
    }
    if (action.slider) {
      let next
      if (editing) {
        next = Number(text)
        if (!Number.isFinite(next)) return false
      } else {
        const delta = action.step && action.step > 0 ? action.step : (action.max - action.min) / 10
        next = action.value + delta
      }
      if (action.step && action.step > 0) {
        next = action.min + Math.round((next - action.min) / action.step) * action.step
      }
      next = Math.max(action.min, Math.min(action.max, next))
      const buf = this.alloc(8)
      this.writeFloatAt(buf, next, action.size)
      this.setBinding(action.binding, buf, action.size)
      if (action.onEditFn) {
        this.call(action.onEditFn, { 0: 1, 20: action.onEditCtx || 0, 21: 0 })
        this.call(action.onEditFn, { 0: 0, 20: action.onEditCtx || 0, 21: 0 })
      }
      return true
    }
    if (action.stepper) {
      const next = Math.max(action.min, Math.min(action.max, action.value + action.delta))
      const buf = this.alloc(8)
      if (action.isFloat) this.writeFloatAt(buf, next, action.size)
      else this.writeInt64At(buf, next)
      this.setBinding(action.binding, buf, action.size)
      if (action.onEditFn) {
        this.call(action.onEditFn, { 0: 1, 20: action.onEditCtx || 0, 21: 0 })
        this.call(action.onEditFn, { 0: 0, 20: action.onEditCtx || 0, 21: 0 })
      }
      return true
    }
    if (action.stepperCallback) {
      if (!action.fn) return false
      this.bumpMutation()
      this.call(action.fn, { 20: action.ctx || 0, 21: 0 })
      return true
    }
    if (action.disclosureToggle) {
      this.disclosureStates.set(action.discKey, !action.selected)
      this.noteStateMutation(action.discKey)
      this.markDirtyFrom(action.owner ?? 0)
      return true
    }
    if (action.datePicker) {
      let nextSecs
      if (editing) {
        const asNum = Number(text)
        if (typeof text === 'number' || (typeof text === 'string' && text.trim() !== '' && Number.isFinite(asNum))) {
          nextSecs = Math.abs(asNum) > 1e11 ? asNum / 1000 - 978307200 : asNum
        } else {
          const parsed = Date.parse(String(text))
          if (!Number.isFinite(parsed)) return false
          nextSecs = parsed / 1000 - 978307200
        }
      } else {
        nextSecs = (Number.isFinite(action.seconds) ? action.seconds : 0) + 86400
      }
      const buf = this.alloc(8)
      this.writeFloatAt(buf, nextSecs, 8)
      this.setBinding(action.binding, buf, 8)
      return true
    }
    if (action.colorPicker) {
      const nextColor = editing ? String(text) : (action.color === '#ff3b30' ? '#007aff' : '#ff3b30')
      const handle = this.color(nextColor)
      const buf = this.alloc(8)
      this.put(buf, handle)
      this.setBinding(action.binding, buf, 8)
      return true
    }
    if (action.quickLookDismiss) {
      if (action.binding) {
        const buf = this.alloc(8)
        this.put(buf, 0)
        this.setBinding(action.binding, buf, 8)
        return true
      }
      if (action.controller) {
        const rec = this.objects.get(action.controller)?.value
        if (rec) {
          rec.dismissed = true
          if (rec.delegate) callObjcDelegate(this, rec.delegate, 'previewControllerDidDismiss:', action.controller)
        }
        this.bumpMutation()
        this.markDirtyFrom(action.owner ?? 0)
        return true
      }
      return false
    }
    return false
  }

  // --- 5. Modern Apple Framework Fallbacks (FoundationModels, Speech, AppIntents, EventKit, QuickLook) ---
  dispatch(name) {
    if (this.dispatchModernFramework(name)) return
    return super.dispatch(name)
  }
  dispatchModernFramework(name) {
    if (name.startsWith('_$s16FoundationModels')) return this.#dispatchFoundationModels(name)
    if (name.startsWith('_$s10AppIntents') || name.includes('10AppIntents')) return this.#dispatchAppIntents(name)
    if (name.startsWith('_$s6Speech') || name.startsWith('_$sSo18SFSpeechRecognizerC')) return this.#dispatchSpeechSwift(name)
    if (name.startsWith('_$s8EventKit') || name.startsWith('_$sSo12EKEventStoreC')) return this.#dispatchEventKitSwift(name)
    if (name.startsWith('_$s9QuickLook')) return this.#dispatchQuickLookSwift(name)
    return false
  }
  #dispatchFoundationModels(name) {
    if (name.endsWith('Ma')) {
      const isEnum = name.includes('AvailabilityO') || name.includes('UnavailableReasonO')
      this.ret(this.frameworkType(name, 0, isEnum ? 1 : 8), 0)
      return true
    }
    // SystemLanguageModel.default
    if (name.includes('19SystemLanguageModelC7default')) {
      if (!this._systemLanguageModel) {
        this._systemLanguageModel = this.object('SystemLanguageModel', {
          availability: 'unavailable',
          reason: 'deviceNotEligible',
          isAvailable: false,
        })
      }
      this.ret(this._systemLanguageModel)
      return true
    }
    // SystemLanguageModel.isAvailable -> false
    if (name.includes('19SystemLanguageModelC11isAvailable')) {
      this.ret(0)
      return true
    }
    // SystemLanguageModel.availability -> .unavailable(.deviceNotEligible)
    // Tag 0 = .unavailable (payload case), payload byte 0 = .deviceNotEligible
    if (name.includes('19SystemLanguageModelC12availability')) {
      if (this.x(8)) {
        this.put(this.x(8), 0)
      }
      this.ret(0)
      return true
    }
    // Availability.available static / constructor -> tag 1
    if (name.includes('AvailabilityO9available')) {
      if (this.x(8)) { this.put8(this.x(8), 1) }
      this.ret(1)
      return true
    }
    // Availability.unavailable(_ reason:) -> tag 0, payload = reason
    if (name.includes('AvailabilityO11unavailable')) {
      const reason = this.x(0) & 255
      if (this.x(8)) { this.put8(this.x(8), 0); this.put8(this.x(8) + 1, reason) }
      this.ret(0)
      return true
    }
    // Availability.== / UnavailableReason.==
    if (name.includes('2eeoiySb')) {
      const a = this.x(0) ? this.byte(this.x(0)) : 0
      const b = this.x(1) ? this.byte(this.x(1)) : 0
      let eq = a === b
      if (eq && name.includes('AvailabilityO') && !name.includes('UnavailableReasonO') && a === 0) {
        const ra = this.x(0) ? this.byte(this.x(0) + 1) : 0
        const rb = this.x(1) ? this.byte(this.x(1) + 1) : 0
        eq = ra === rb
      }
      this.ret(eq ? 1 : 0)
      return true
    }
    // SystemLanguageModel.init(...)
    if (name.includes('19SystemLanguageModelC') && (name.endsWith('cfC') || name.endsWith('ufC'))) {
      this.ret(this.object('SystemLanguageModel', {
        availability: 'unavailable',
        reason: 'deviceNotEligible',
        isAvailable: false,
      }))
      return true
    }
    // LanguageModelSession.init(...)
    if (name.includes('20LanguageModelSessionC') && (name.endsWith('cfC') || name.endsWith('ufC'))) {
      this.ret(this.object('LanguageModelSession', { isResponding: false }))
      return true
    }
    // LanguageModelSession.isResponding -> false
    if (name.includes('20LanguageModelSessionC12isResponding')) {
      this.ret(0)
      return true
    }
    // LanguageModelSession.respond(...) -> throw clean unavailable error
    if (name.includes('20LanguageModelSessionC7respond')) {
      const err = this.object('NSError', {
        domain: 'FoundationModels.LanguageModelSession.GenerationError',
        code: -1,
        localizedDescription: 'Apple Intelligence is not available on this device.',
      })
      this.reg(21, BigInt(err))
      this.ret(0)
      return true
    }
    // Graceful no-op fallback for any other FoundationModels symbol
    this.reg(21, 0n)
    this.ret(0, 0)
    return true
  }
  #dispatchAppIntents(name) {
    if (name.endsWith('Ma')) {
      this.ret(this.frameworkType(name, 0, 16), 0)
      return true
    }
    if (name.includes('updateAppShortcutParameters') || name.includes('06updateB18ShortcutParameters')) {
      this._appIntents.push({ kind: 'updateAppShortcutParameters' })
      this.reg(21, 0n)
      this.ret(0)
      return true
    }
    if (name.includes('AppDependencyManager') && name.includes('6shared')) {
      this._appDependencyManager ||= this.object('AppDependencyManager', { dependencies: [] })
      this.ret(this._appDependencyManager)
      return true
    }
    if (name.includes('14openAppWhenRun') || name.includes('04openA7WhenRun')) {
      this.ret(0)
      return true
    }
    if (name.includes('14isDiscoverable')) {
      this.ret(1)
      return true
    }
    if (name.includes('20persistentIdentifierSSvgZ')) {
      this.ret(...this.pair(''))
      return true
    }
    if ((name.includes('15IntentParameterC') || name.includes('14EntityPropertyC'))) {
      if (name.endsWith('cfC') || name.endsWith('ufC')) {
        const ref = this.object('IntentParameter', { storage: this.alloc(64) })
        this.reg(21, 0n)
        this.ret(ref)
        return true
      }
      if (name.includes('14projectedValue')) {
        this.ret(this.x(20))
        return true
      }
      if (name.includes('12wrappedValuexvg')) {
        const rec = this.objects.get(this.x(20))?.value
        const meta = this.x(0), out = this.x(8)
        const sz = meta && this.typesByAddress.has(meta) ? Math.min(64, this.sizeOf(meta)) : 16
        if (out) {
          if (rec?.storage) this.copy(out, rec.storage, sz)
          else this.zeroBytes(out, sz)
        }
        return true
      }
      if (name.includes('12wrappedValuexvs')) {
        const rec = this.objects.get(this.x(20))?.value
        const meta = this.x(1)
        const sz = meta && this.typesByAddress.has(meta) ? Math.min(64, this.sizeOf(meta)) : 16
        if (rec?.storage && this.x(0)) this.copy(rec.storage, this.x(0), sz)
        return true
      }
    }
    if (name.includes('10buildBlockySay') || name.includes('15buildExpressionySay')) {
      this.reg(21, 0n)
      this.ret(this.emptyArray())
      return true
    }
    if ((name.includes('11AppShortcutV') || name.includes('0A8ShortcutV')) && (name.endsWith('cfC') || name.endsWith('ufC'))) {
      this._appIntents.push({ kind: 'AppShortcut' })
      if (this.x(8) >= 0x100000) this.put(this.x(8), 0, 0)
      this.reg(21, 0n)
      this.ret(0)
      return true
    }
    if (name.includes('6result') && (name.includes('AppIntent') || name.includes('12IntentResultP'))) {
      if (this.x(8) >= 0x100000) this.put(this.x(8), 0, 0)
      this.reg(21, 0n)
      this.ret(0)
      return true
    }
    if (name.endsWith('cfC') || name.endsWith('ufC')) {
      if (this.x(8) >= 0x100000) this.put(this.x(8), 0, 0)
      this.reg(21, 0n)
      this.ret(0, 0)
      return true
    }
    if (this.x(8) >= 0x100000) this.put(this.x(8), 0, 0)
    this.reg(21, 0n)
    this.ret(0, 0)
    return true
  }
  #dispatchSpeechSwift(name) {
    if (name.endsWith('Ma')) {
      this.ret(this.frameworkType(name, 0, 8), 0)
      return true
    }
    if (name.includes('authorizationStatus')) {
      this.ret(this._speechAuthStatus)
      return true
    }
    if (name.includes('isAvailable')) {
      this.ret(0)
      return true
    }
    this.reg(21, 0n)
    this.ret(0)
    return true
  }
  #dispatchEventKitSwift(name) {
    if (name.endsWith('Ma')) {
      this.ret(this.frameworkType(name, 0, 8), 0)
      return true
    }
    if (name.includes('authorizationStatus')) {
      const entity = this.x(0)
      this.ret(entity === 1 ? this._eventKit.reminderAuth : this._eventKit.eventAuth)
      return true
    }
    this.reg(21, 0n)
    this.ret(0)
    return true
  }
  #dispatchQuickLookSwift(name) {
    if (name.endsWith('Ma')) {
      this.ret(this.frameworkType(name, 0, 8), 0)
      return true
    }
    this.reg(21, 0n)
    this.ret(0)
    return true
  }

  message(superclass = false) {
    const input = this.x(0), obj = superclass ? this.ptr(input) : input
    if (!obj || this.uiKit?.classes.has(obj)) return super.message(superclass)
    const selector = this.string(this.x(1))
    const name = this.objName(obj)
    let handled = false
    if (SPEECH_CLASSES.has(name)) handled = this.#speechMessage(obj, name, selector)
    else if (EVENTKIT_CLASSES.has(name)) handled = this.#eventKitMessage(obj, name, selector)
    else if (QUICKLOOK_CLASSES.has(name)) handled = this.#quickLookMessage(obj, name, selector)
    else if (name === 'NSURL' && (selector === 'previewItemURL' || selector === 'previewItemTitle')) {
      if (selector === 'previewItemURL') this.ret(obj)
      else {
        const url = this.objects.get(obj)?.value || ''
        const { text } = quickLookTitleAndIcon(url)
        this.ret(this.object('NSString', text))
      }
      handled = true
    }
    if (handled) {
      const key = name + '.' + selector
      this.objcCalls.add(key)
      this.options.objc?.(key, this)
      return
    }
    return super.message(superclass)
  }

  #speechMessage(obj, name, selector) {
    if (selector === 'retain' || selector === 'autorelease' || selector === 'self') { this.ret(obj); return true }
    if (selector === 'release' || selector === 'dealloc') return true
    if (selector === 'class') { this.ret(this.symbol('_OBJC_CLASS_$_' + name)); return true }

    if (name === 'SFSpeechRecognizer') {
      if (selector === 'alloc' || selector === 'new') {
        this.ret(this.object('SFSpeechRecognizer', {
          locale: 'en_US',
          available: false,
          supportsOnDeviceRecognition: false,
          delegate: 0,
          defaultTaskHint: 0,
        }))
        return true
      }
      if (selector === 'authorizationStatus') {
        this.noteBodyDynamic?.(false)
        this.ret(this._speechAuthStatus)
        return true
      }
      if (selector === 'requestAuthorization:') {
        const block = this.x(2)
        if (block) invokeGuestBlock(this, retainGuestBlock(this, block), this._speechAuthStatus)
        return true
      }
      if (selector === 'supportedLocales') {
        this.ret(this.object('NSSet', []))
        return true
      }
      const rec = this.objects.get(obj)
      const val = (rec?.value && typeof rec.value === 'object') ? rec.value : (rec ? (rec.value = { locale: 'en_US', available: false, delegate: 0 }) : {})
      switch (selector) {
        case 'init':
          this.ret(obj)
          return true
        case 'initWithLocale:': {
          const loc = this.objects.get(this.x(2))?.value
          val.locale = typeof loc === 'string' ? loc : (loc?.identifier || 'en_US')
          this.ret(obj)
          return true
        }
        case 'isAvailable':
          this.noteBodyDynamic?.(false)
          this.ret(0) // cleanly unavailable in simulator
          return true
        case 'supportsOnDeviceRecognition':
          this.ret(0)
          return true
        case 'setSupportsOnDeviceRecognition:':
          val.supportsOnDeviceRecognition = !!this.x(2)
          return true
        case 'delegate':
          this.ret(val.delegate || 0)
          return true
        case 'setDelegate:':
          val.delegate = this.x(2)
          return true
        case 'locale':
          this.ret(this.object('NSLocale', val.locale || 'en_US'))
          return true
        case 'defaultTaskHint':
          this.ret(val.defaultTaskHint || 0)
          return true
        case 'setDefaultTaskHint:':
          val.defaultTaskHint = this.x(2)
          return true
        case 'recognitionTaskWithRequest:resultHandler:': {
          const handler = this.x(3)
          const task = this.object('SFSpeechRecognitionTask', { state: 4, cancelled: true, finishing: false })
          if (handler) {
            const err = this.object('NSError', { domain: 'kAFAssistantErrorDomain', code: 201, localizedDescription: 'Speech recognition is not available in the simulator.' })
            invokeGuestBlock(this, retainGuestBlock(this, handler), 0, err)
          }
          this.ret(task)
          return true
        }
        case 'recognitionTaskWithRequest:delegate:':
          this.ret(this.object('SFSpeechRecognitionTask', { state: 4, cancelled: true, finishing: false }))
          return true
        default:
          return false
      }
    }

    if (name === 'SFSpeechAudioBufferRecognitionRequest' || name === 'SFSpeechURLRecognitionRequest') {
      if (selector === 'alloc' || selector === 'new') { this.ret(this.object(name, { shouldReportPartialResults: false })); return true }
      if (selector === 'init' || selector === 'initWithURL:') { this.ret(obj); return true }
      if (selector === 'endAudio' || selector === 'appendAudioPCMBuffer:' || selector === 'appendAudioSampleBuffer:' ||
          selector === 'setShouldReportPartialResults:' || selector === 'setRequiresOnDeviceRecognition:' ||
          selector === 'setTaskHint:' || selector === 'setContextualStrings:') return true
      if (selector === 'shouldReportPartialResults' || selector === 'requiresOnDeviceRecognition') { this.ret(0); return true }
      return false
    }
    if (name === 'SFSpeechRecognitionTask') {
      const rec = this.objects.get(obj)?.value
      if (selector === 'cancel') { if (rec) rec.cancelled = true; return true }
      if (selector === 'finish') { if (rec) rec.finishing = true; return true }
      if (selector === 'isCancelled') { this.ret(rec?.cancelled ? 1 : 0); return true }
      if (selector === 'isFinishing') { this.ret(rec?.finishing ? 1 : 0); return true }
      if (selector === 'state') { this.ret(rec?.state ?? 4); return true }
      return false
    }
    if (name === 'SFSpeechRecognitionResult') {
      if (selector === 'bestTranscription') { this.ret(this.object('SFTranscription', { formattedString: '' })); return true }
      if (selector === 'isFinal') { this.ret(1); return true }
      return false
    }
    if (name === 'SFTranscription') {
      if (selector === 'formattedString') { this.ret(this.object('NSString', '')); return true }
      if (selector === 'segments') { this.ret(this.object('NSArray', [])); return true }
      return false
    }
    return false
  }

  #defaultEventKitCalendar() {
    if (!this._eventKit.calendars) {
      const cal = this.object('EKCalendar', {
        calendarIdentifier: 'default-calendar',
        title: 'Calendar',
        type: 0,
        allowsContentModifications: true,
        immutable: false,
      })
      this._eventKit.calendars = [cal]
    }
    return this._eventKit.calendars[0]
  }

  #eventKitMessage(obj, name, selector) {
    if (selector === 'retain' || selector === 'autorelease' || selector === 'self') { this.ret(obj); return true }
    if (selector === 'release' || selector === 'dealloc') return true
    if (selector === 'class') { this.ret(this.symbol('_OBJC_CLASS_$_' + name)); return true }

    if (name === 'EKEventStore') {
      if (selector === 'alloc' || selector === 'new') {
        this.ret(this.object('EKEventStore', { store: this._eventKit }))
        return true
      }
      if (selector === 'init') { this.ret(obj); return true }
      if (selector === 'authorizationStatusForEntityType:') {
        this.noteBodyDynamic?.(false)
        const entityType = this.x(2)
        this.ret(entityType === 1 ? this._eventKit.reminderAuth : this._eventKit.eventAuth)
        return true
      }
      if (selector === 'requestFullAccessToEventsWithCompletion:') {
        this._eventKit.eventAuth = 3
        const block = this.x(2)
        if (block) invokeGuestBlock(this, retainGuestBlock(this, block), 1, 0)
        return true
      }
      if (selector === 'requestFullAccessToRemindersWithCompletion:') {
        this._eventKit.reminderAuth = 3
        const block = this.x(2)
        if (block) invokeGuestBlock(this, retainGuestBlock(this, block), 1, 0)
        return true
      }
      if (selector === 'requestWriteOnlyAccessToEventsWithCompletion:') {
        this._eventKit.eventAuth = 4
        const block = this.x(2)
        if (block) invokeGuestBlock(this, retainGuestBlock(this, block), 1, 0)
        return true
      }
      if (selector === 'requestAccessToEntityType:completion:') {
        const entityType = this.x(2), block = this.x(3)
        if (entityType === 1) this._eventKit.reminderAuth = 3
        else this._eventKit.eventAuth = 3
        if (block) invokeGuestBlock(this, retainGuestBlock(this, block), 1, 0)
        return true
      }
      if (selector === 'predicateForEventsWithStartDate:endDate:calendars:') {
        const startObj = this.objects.get(this.x(2))?.value
        const endObj = this.objects.get(this.x(3))?.value
        const calsObj = this.objects.get(this.x(4))?.value
        this.ret(this.object('NSPredicate', {
          kind: 'EKEventPredicate',
          startDate: typeof startObj === 'number' ? startObj : null,
          endDate: typeof endObj === 'number' ? endObj : null,
          calendars: Array.isArray(calsObj) ? [...calsObj] : null,
        }))
        return true
      }
      if (selector === 'eventsMatchingPredicate:') {
        this.noteBodyDynamic?.(false)
        const pred = this.objects.get(this.x(2))?.value
        const hasRange = pred && typeof pred === 'object' && (pred.startDate !== null || pred.endDate !== null)
        const calFilter = pred && Array.isArray(pred.calendars) && pred.calendars.length ? new Set(pred.calendars) : null
        const matched = this._eventKit.events.filter(evHandle => {
          const ev = this.objects.get(evHandle)?.value
          if (!ev) return false
          if (calFilter && ev.calendar && !calFilter.has(ev.calendar)) return false
          if (hasRange) {
            const s = typeof ev.startDate === 'number' ? ev.startDate : null
            const e = typeof ev.endDate === 'number' ? ev.endDate : s
            if (s !== null) {
              if (pred.endDate !== null && s > pred.endDate) return false
              if (pred.startDate !== null && e < pred.startDate) return false
            }
          }
          return true
        })
        this.ret(this.object('NSArray', matched))
        return true
      }
      if (selector === 'saveEvent:span:error:' || selector === 'saveEvent:span:commit:error:') {
        const evHandle = this.x(2)
        const errOut = selector === 'saveEvent:span:commit:error:' ? this.x(5) : this.x(4)
        const rec = evHandle ? this.objects.get(evHandle) : null
        if (!rec || rec.name !== 'EKEvent') {
          if (errOut) this.put(errOut, this.object('NSError', { domain: 'EKErrorDomain', code: 1, localizedDescription: 'Invalid event' }))
          this.ret(0)
          return true
        }
        const ev = rec.value
        if (!ev.eventIdentifier) ev.eventIdentifier = 'ek-event-' + (this._eventKit.nextId++)
        if (!ev.calendar) ev.calendar = this.#defaultEventKitCalendar()
        if (!this._eventKit.events.includes(evHandle)) {
          const existingIdx = this._eventKit.events.findIndex(h => this.objects.get(h)?.value?.eventIdentifier === ev.eventIdentifier)
          if (existingIdx >= 0) this._eventKit.events[existingIdx] = evHandle
          else this._eventKit.events.push(evHandle)
        }
        if (errOut) this.put(errOut, 0)
        this.bumpMutation()
        this.ret(1)
        return true
      }
      if (selector === 'removeEvent:span:error:' || selector === 'removeEvent:span:commit:error:') {
        const evHandle = this.x(2)
        const errOut = selector === 'removeEvent:span:commit:error:' ? this.x(5) : this.x(4)
        const evId = evHandle ? this.objects.get(evHandle)?.value?.eventIdentifier : null
        const idx = this._eventKit.events.findIndex(h => h === evHandle || (evId && this.objects.get(h)?.value?.eventIdentifier === evId))
        if (idx >= 0) this._eventKit.events.splice(idx, 1)
        if (errOut) this.put(errOut, 0)
        this.bumpMutation()
        this.ret(1)
        return true
      }
      if (selector === 'eventWithIdentifier:') {
        const targetId = this.objects.get(this.x(2))?.value
        const found = targetId ? this._eventKit.events.find(h => this.objects.get(h)?.value?.eventIdentifier === targetId) : 0
        this.ret(found || 0)
        return true
      }
      if (selector === 'defaultCalendarForNewEvents' || selector === 'defaultCalendarForNewReminders') {
        this.ret(this.#defaultEventKitCalendar())
        return true
      }
      if (selector === 'calendarsForEntityType:' || selector === 'calendars') {
        this.#defaultEventKitCalendar()
        this.ret(this.object('NSArray', [...this._eventKit.calendars]))
        return true
      }
      if (selector === 'commit:') {
        const errOut = this.x(2)
        if (errOut) this.put(errOut, 0)
        this.ret(1)
        return true
      }
      if (selector === 'reset') return true
      return false
    }

    if (name === 'EKEvent') {
      if (selector === 'eventWithEventStore:' || selector === 'alloc' || selector === 'new') {
        this.ret(this.object('EKEvent', {
          eventIdentifier: null,
          title: '',
          notes: '',
          location: '',
          startDate: null,
          endDate: null,
          allDay: false,
          calendar: this.#defaultEventKitCalendar(),
          url: null,
          alarms: [],
          recurrenceRules: [],
          availability: 0,
        }))
        return true
      }
      if (selector === 'init') { this.ret(obj); return true }
      const rec = this.objects.get(obj)
      const ev = (rec?.value && typeof rec.value === 'object') ? rec.value : (rec ? (rec.value = {}) : {})
      switch (selector) {
        case 'eventIdentifier':
          this.ret(ev.eventIdentifier ? this.object('NSString', ev.eventIdentifier) : 0)
          return true
        case 'title':
          this.ret(this.object('NSString', ev.title || ''))
          return true
        case 'setTitle:':
          ev.title = this.objects.get(this.x(2))?.value ?? ''
          return true
        case 'notes':
          this.ret(ev.notes ? this.object('NSString', ev.notes) : 0)
          return true
        case 'setNotes:':
          ev.notes = this.objects.get(this.x(2))?.value ?? ''
          return true
        case 'location':
          this.ret(ev.location ? this.object('NSString', ev.location) : 0)
          return true
        case 'setLocation:':
          ev.location = this.objects.get(this.x(2))?.value ?? ''
          return true
        case 'startDate':
          this.ret(typeof ev.startDate === 'number' ? this.object('NSDate', ev.startDate) : 0)
          return true
        case 'setStartDate:': {
          const d = this.objects.get(this.x(2))?.value
          ev.startDate = typeof d === 'number' ? d : null
          return true
        }
        case 'endDate':
          this.ret(typeof ev.endDate === 'number' ? this.object('NSDate', ev.endDate) : 0)
          return true
        case 'setEndDate:': {
          const d = this.objects.get(this.x(2))?.value
          ev.endDate = typeof d === 'number' ? d : null
          return true
        }
        case 'isAllDay':
          this.ret(ev.allDay ? 1 : 0)
          return true
        case 'setAllDay:':
          ev.allDay = !!this.x(2)
          return true
        case 'calendar':
          this.ret(ev.calendar || this.#defaultEventKitCalendar())
          return true
        case 'setCalendar:':
          ev.calendar = this.x(2)
          return true
        case 'URL':
          this.ret(ev.url ? this.object('NSURL', ev.url) : 0)
          return true
        case 'setURL:':
          ev.url = this.objects.get(this.x(2))?.value ?? null
          return true
        case 'alarms':
          this.ret(this.object('NSArray', ev.alarms || []))
          return true
        case 'setAlarms:': {
          const list = this.objects.get(this.x(2))?.value
          ev.alarms = Array.isArray(list) ? [...list] : []
          return true
        }
        case 'addAlarm:':
          (ev.alarms ??= []).push(this.x(2))
          return true
        case 'recurrenceRules':
          this.ret(this.object('NSArray', ev.recurrenceRules || []))
          return true
        case 'setRecurrenceRules:': {
          const list = this.objects.get(this.x(2))?.value
          ev.recurrenceRules = Array.isArray(list) ? [...list] : []
          return true
        }
        case 'addRecurrenceRule:':
          (ev.recurrenceRules ??= []).push(this.x(2))
          return true
        case 'availability':
          this.ret(ev.availability || 0)
          return true
        case 'setAvailability:':
          ev.availability = this.x(2)
          return true
        case 'status':
          this.ret(0)
          return true
        default:
          return false
      }
    }

    if (name === 'EKCalendar') {
      if (selector === 'calendarForEntityType:eventStore:' || selector === 'alloc' || selector === 'new') {
        const cal = this.object('EKCalendar', {
          calendarIdentifier: 'ek-cal-' + (this._eventKit.nextId++),
          title: 'Calendar',
          type: 0,
          allowsContentModifications: true,
          immutable: false,
        })
        this.ret(cal)
        return true
      }
      if (selector === 'init') { this.ret(obj); return true }
      const cal = this.objects.get(obj)?.value || {}
      switch (selector) {
        case 'calendarIdentifier': this.ret(this.object('NSString', cal.calendarIdentifier || 'default-calendar')); return true
        case 'title': this.ret(this.object('NSString', cal.title || 'Calendar')); return true
        case 'setTitle:': cal.title = this.objects.get(this.x(2))?.value ?? ''; return true
        case 'type': this.ret(cal.type || 0); return true
        case 'allowsContentModifications': this.ret(cal.allowsContentModifications !== false ? 1 : 0); return true
        case 'isImmutable': this.ret(cal.immutable ? 1 : 0); return true
        default: return false
      }
    }

    if (name === 'EKReminder' || name === 'EKAlarm' || name === 'EKRecurrenceRule') {
      if (selector === 'alloc' || selector === 'new' || selector === 'reminderWithEventStore:' || selector === 'alarmWithRelativeOffset:') {
        this.ret(this.object(name, {}))
        return true
      }
      if (selector === 'init') { this.ret(obj); return true }
      return false
    }
    return false
  }

  #resolveQuickLookItems(controllerObj, val) {
    const items = []
    if (val.dataSource) {
      const dsObj = this.objects.get(val.dataSource)?.value
      if (dsObj && Array.isArray(dsObj.items)) {
        for (const it of dsObj.items) items.push(it)
      } else {
        const countRes = callObjcDelegate(this, val.dataSource, 'numberOfPreviewItemsInPreviewController:', controllerObj)
        if (countRes.found) {
          const count = Math.max(0, Math.min(256, Number(countRes.value)))
          for (let i = 0; i < count; i++) {
            const itemRes = callObjcDelegate(this, val.dataSource, 'previewController:previewItemAtIndex:', controllerObj, i)
            if (itemRes.found && itemRes.value) items.push(Number(itemRes.value))
          }
        }
      }
    } else if (Array.isArray(val.items) && val.items.length) {
      for (const it of val.items) items.push(it)
    }
    val.resolvedItems = items
    return items
  }
  #extractQuickLookItem(item) {
    if (!item) return null
    if (typeof item === 'string') {
      const { text, system } = quickLookTitleAndIcon(item)
      return { text, value: item, system }
    }
    if (typeof item === 'object' && item.url) {
      const { text, system } = quickLookTitleAndIcon(item.url)
      return { text: item.title || text, value: item.url, system }
    }
    const rec = this.objects.get(item)
    if (typeof rec?.value === 'string') {
      const { text, system } = quickLookTitleAndIcon(rec.value)
      return { text, value: rec.value, system }
    }
    let url = '', title = ''
    if (rec?.value && typeof rec.value === 'object') {
      if (typeof rec.value.previewItemURL === 'string') url = rec.value.previewItemURL
      else if (typeof rec.value.url === 'string') url = rec.value.url
      if (typeof rec.value.previewItemTitle === 'string') title = rec.value.previewItemTitle
      else if (typeof rec.value.title === 'string') title = rec.value.title
    }
    if (!url) {
      const urlRes = callObjcDelegate(this, item, 'previewItemURL')
      if (urlRes.found && urlRes.value) {
        const uRec = this.objects.get(Number(urlRes.value))
        if (typeof uRec?.value === 'string') url = uRec.value
      }
    }
    if (!title) {
      const titleRes = callObjcDelegate(this, item, 'previewItemTitle')
      if (titleRes.found && titleRes.value) {
        const tRec = this.objects.get(Number(titleRes.value))
        if (typeof tRec?.value === 'string') title = tRec.value
      }
    }
    if (!url) return null
    const info = quickLookTitleAndIcon(url)
    return { text: title || info.text, value: url, system: info.system }
  }
  #emitQuickLookFromController(obj, val) {
    const items = this.#resolveQuickLookItems(obj, val)
    if (!items.length) return null
    const idx = Math.max(0, Math.min(items.length - 1, val.currentPreviewItemIndex || 0))
    const info = this.#extractQuickLookItem(items[idx])
    if (!info) return null
    const actionId = this.nextActionId()
    this.actions.set(actionId, {
      custom: true,
      quickLookDismiss: true,
      controller: obj,
      owner: this.activeView ?? 0,
    })
    const ref = this.element('quicklook', { text: info.text, value: info.value, system: info.system, action: actionId })
    val.element = this.objects.get(ref)?.value || null
    return val.element
  }
  #quickLookMessage(obj, name, selector) {
    if (selector === 'retain' || selector === 'autorelease' || selector === 'self') { this.ret(obj); return true }
    if (selector === 'release' || selector === 'dealloc') return true
    if (selector === 'class') { this.ret(this.symbol('_OBJC_CLASS_$_' + name)); return true }

    if (selector === 'alloc' || selector === 'new') {
      this.ret(this.object('QLPreviewController', {
        dataSource: 0,
        delegate: 0,
        currentPreviewItemIndex: 0,
        items: [],
        resolvedItems: [],
        dismissed: false,
        element: null,
      }))
      return true
    }
    if (selector === 'canPreviewItem:') {
      this.ret(this.x(2) ? 1 : 0)
      return true
    }
    const rec = this.objects.get(obj)
    const val = (rec?.value && typeof rec.value === 'object') ? rec.value : (rec ? (rec.value = { dataSource: 0, delegate: 0, currentPreviewItemIndex: 0, items: [], resolvedItems: [] }) : {})
    switch (selector) {
      case 'init':
      case 'initWithNibName:bundle:':
        this.ret(obj)
        return true
      case 'dataSource':
        this.ret(val.dataSource || 0)
        return true
      case 'setDataSource:':
        val.dataSource = this.x(2)
        return true
      case 'delegate':
        this.ret(val.delegate || 0)
        return true
      case 'setDelegate:':
        val.delegate = this.x(2)
        return true
      case 'currentPreviewItemIndex':
        this.ret(val.currentPreviewItemIndex || 0)
        return true
      case 'setCurrentPreviewItemIndex:':
        val.currentPreviewItemIndex = Math.max(0, Number(BigInt.asIntN(64, this.reg(2))))
        return true
      case 'currentPreviewItem': {
        const items = this.#resolveQuickLookItems(obj, val)
        const item = items[val.currentPreviewItemIndex || 0]
        this.ret(typeof item === 'number' ? item : 0)
        return true
      }
      case 'reloadData':
      case 'refreshCurrentPreviewItem':
      case 'viewWillAppear:':
      case 'viewDidAppear:':
        val.dismissed = false
        this.#emitQuickLookFromController(obj, val)
        return true
      case 'dismissViewControllerAnimated:completion:': {
        val.dismissed = true
        if (val.delegate) callObjcDelegate(this, val.delegate, 'previewControllerDidDismiss:', obj)
        const completion = this.x(3)
        if (completion) invokeGuestBlock(this, retainGuestBlock(this, completion))
        return true
      }
      default:
        return false
    }
  }
}
