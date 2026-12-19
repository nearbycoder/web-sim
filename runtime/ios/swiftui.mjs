import { views, viewCall } from './views-wasm.mjs'
import { Sheets } from './sheets.mjs'
import { swift, swiftValue } from './swift-wasm.mjs'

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
    'leading','placement','label','menu','navigationKey','navigationDepth','inlineAppearance','presenter','direct']) {
    if (c[k] !== undefined) out[k] = c[k]
  }
  if (c.environmentValues) out.environmentValues = new Map(c.environmentValues)
  return out
}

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
    return super.symbol(name)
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
        ctxKey = `${view.meta}:${view.body}:${page.type}:${view.column||''}:${view.columnWidth??''}:${view.proposedWidth??''}:${view.leading||''}:${view.placement||''}:${view.navigationDepth||0}:${view.route||0}:${view.navigationKey||''}`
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
    viewCall({guest:this,view:this.views[i]},views.mount_view,i)
    const rec = this.#lastRecordedSubtree
    if (rec && rec.view === this.views[i]) {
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
    return false
  }
}
