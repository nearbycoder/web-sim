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
  map.set(node, out)
  if (out.action > origStart && out.action <= origEnd) out.action = baseAction + (out.action - origStart)
  if (node.children) out.children = node.children.map(c => cloneElement(c, origStart, origEnd, baseAction, map))
  if (node.menu) out.menu = node.menu.map(c => cloneElement(c, origStart, origEnd, baseAction, map))
  if (node.leading) out.leading = node.leading.map(c => cloneElement(c, origStart, origEnd, baseAction, map))
  if (node.trailing) out.trailing = node.trailing.map(c => cloneElement(c, origStart, origEnd, baseAction, map))
  return out
}
function snapshotChild(c) {
  const out = {}
  for (const k of ['meta','body','value','type','parent','route','column','columnWidth','proposedWidth',
    'leading','placement','label','menu','navigationKey','navigationDepth','inlineAppearance','presenter','direct']) {
    if (c[k] !== undefined) out[k] = c[k]
  }
  return out
}

export class SwiftUI extends Sheets {
  #pureMemo = new Map()
  #subtreeMemo = new Map()
  #pureMemoCount = 0
  #subtreeMemoCount = 0
  #obsGen = new Map()
  _mutationGen = 0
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
    this.tree=[]
    this.views=[]
    this.environment=new Map()
    this.modifiers=[]
    this.startedModifiers=new Map()
    this.appearanceLayouts=new Map()
  }
  bumpMutation() { this._mutationGen = (this._mutationGen | 0) + 1 }
  noteObservationMutation(reg) {
    if (reg) this.#obsGen.set(reg, (this.#obsGen.get(reg) || 0) + 1)
  }
  noteBodyDynamic(isTime = false) {
    if (this.#bodyFlags) {
      this.#bodyFlags.dynamic = true
      if (isTime) this.#bodyFlags.time = true
    }
  }
  clearMemo() {
    this.#pureMemo.clear()
    this.#subtreeMemo.clear()
    this.#pureMemoCount = 0
    this.#subtreeMemoCount = 0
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
    return `${d.width||393},${d.height||852},${d.top||59},${d.bottom||34},${d.left||0},${d.right||0}|${+!!o.dark}|${+!!o.background}|${+!!o.tablet}|${+!!o.reduceMotion}|${o.locale||''}|${this.sheets.length}|${this.movingPicker?1:0}${env}`
  }
  #replayMemo(entry, view, page) {
    if (entry.observed.length) view.observed = new Set(entry.observed)
    else view.observed?.clear()
    if (entry.taskSlot !== undefined) view.taskSlot = entry.taskSlot
    if (entry.disappear && !view.disappear) view.disappear = entry.disappear
    for (const [k, v] of entry.pageProps) page[k] = v
    const baseAction = this.actions.size
    for (let i = 0; i < entry.actions.length; i++) {
      this.actions.set(baseAction + i + 1, { ...entry.actions[i] })
    }
    const elemMap = new Map()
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
      if (child.parent !== undefined) child.parent = this.activeView
      if (c.label) child.label = elemMap.get(c.label) ?? c.label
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
    viewCall({guest:this,item,fields:this.fields(item.type)},views.mount_properties)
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
    let size = 0, bytes = null, hash = 0, envKey = '', ctxKey = ''
    if (canMemo && view.value && view.meta) {
      size = this.sizeOf(view.meta)
      if (size > 0 && size <= 8192) {
        bytes = this.read(view.value, size)
        hash = hashBytes(bytes)
        envKey = this.#envKey()
        ctxKey = `${view.meta}:${view.body}:${page.type}:${view.column||''}:${view.columnWidth??''}:${view.proposedWidth??''}:${view.leading||''}:${view.placement||''}:${view.navigationDepth||0}:${view.route||0}:${view.navigationKey||''}`
        const needsAppear = !view.appeared && this.appearanceLayouts.has(view.meta)
        if (!needsAppear) {
          const pureKey = ctxKey + '|' + hash
          const pureList = this.#pureMemo.get(pureKey)
          if (pureList) {
            for (let i = 0; i < pureList.length; i++) {
              const e = pureList[i]
              if (e.envKey === envKey && sameBytes(e.bytes, bytes)) return this.#replayMemo(e, view, page)
            }
          }
        }
        const subKey = ctxKey + '|' + this.activeView + '|' + hash
        const subList = this.#subtreeMemo.get(subKey)
        if (subList) {
          for (let i = 0; i < subList.length; i++) {
            const e = subList[i]
            if (e.envKey !== envKey || e.mutationGen !== this._mutationGen) continue
            if (needsAppear && !e.verifiedNoAppear) continue
            if (e.hadAppear && !view.appeared) continue
            if (!sameBytes(e.bytes, bytes)) continue
            let obsOk = true
            for (const [reg, gen] of e.obsSnap) {
              if ((this.#obsGen.get(reg) || 0) !== gen) { obsOk = false; break }
            }
            if (!obsOk) continue
            if (e.navAfter) {
              if (this.navigation) continue
              if (Number(this.word(e.navAfter.array + 16)) !== e.navCount) continue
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
    const flags = { dynamic: false, time: false }
    this.#bodyFlags = flags
    view.observed?.clear()
    let output
    try {
      output = viewCall({guest:this,view,page,navigation:this.navigation},views.render_body,this.activeView,view.actionStart)
    } finally {
      this.#bodyFlags = parentFlags
      if (parentFlags) {
        if (flags.dynamic) parentFlags.dynamic = true
        if (flags.time) parentFlags.time = true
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
      for (let i = childStart; i < childEnd; i++) {
        const c = snapshotChild(this.views[i])
        if (c.label) c.label = elemMap.get(c.label) ?? c.label
        if (c.menu) c.menu = c.menu.map(el => cloneElement(el, actionStart, actionEnd, actionStart, elemMap))
        children.push(c)
      }
      const observed = view.observed ? [...view.observed] : []
      const hasAppearLayout = this.appearanceLayouts.has(view.meta)
      const isPure = !flags.dynamic && observed.length === 0 && actions.length === 0 && modifiers.length === 0 &&
        !view.changes?.size && !view.pendingChanges?.length && !view.appeared && !view.disappear &&
        !hasAppearLayout && this.navigation === navBefore
      if (isPure) {
        if (this.#pureMemoCount >= 256) { this.#pureMemo.clear(); this.#pureMemoCount = 0 }
        const pureKey = ctxKey + '|' + hash
        const entry = {
          envKey, bytes, observed, pageProps, elements, actions, modifiers, children,
          origActionStart: actionStart, origActionEnd: actionEnd, origViewIndex: this.activeView,
          taskSlot: undefined, disappear: undefined, navAfter: null, navCount: 0,
        }
        let list = this.#pureMemo.get(pureKey)
        if (!list) this.#pureMemo.set(pureKey, list = [])
        list.push(entry)
        this.#pureMemoCount++
      } else {
        if (this.#subtreeMemoCount >= 96) { this.#subtreeMemo.clear(); this.#subtreeMemoCount = 0 }
        const subKey = ctxKey + '|' + this.activeView + '|' + hash
        const obsSnap = new Map()
        for (const reg of observed) obsSnap.set(reg, this.#obsGen.get(reg) || 0)
        const navChanged = this.navigation !== navBefore && this.navigation
        const entry = {
          envKey, bytes, mutationGen: this._mutationGen, observed, obsSnap,
          hadAppear: !!view.appeared, verifiedNoAppear: false, disappear: view.disappear, taskSlot: view.taskSlot,
          pageProps, elements, actions, modifiers, children,
          origActionStart: actionStart, origActionEnd: actionEnd, origViewIndex: this.activeView,
          navAfter: navChanged ? { ...this.navigation } : null,
          navCount: navChanged ? Number(this.word(this.navigation.array + 16)) : 0,
        }
        this.#subtreeMemo.set(subKey, [entry])
        this.#subtreeMemoCount++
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
    if(!same)this.bumpMutation()
    return same
  }
}
