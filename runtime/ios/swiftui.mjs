import { Sheets } from './sheets.mjs'
import { hex } from './image.mjs'

const scalarState=new Set(['Sb','Si','Su','Sf','Sd','SS','Bool','String','CGFloat','CGSize','ScrollPosition'])

export class SwiftUI extends Sheets {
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
  // View builder results are transient. Keep one indirect-result buffer
  // per nesting level, copying concrete guest values before reusing it.
  resultBuffer() {
    const value=this.buffers[this.depth]??=this.alloc(this.clearBuffer.length)
    this.write(value,this.clearBuffer)
    return value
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
    // IDView and EquatableView wrap the actual result builder value at
    // offset zero. Render each occurrence, even when the row type repeats.
    const ref=this.typesByAddress.get(meta)?.typeref
    if(ref?.key.match(/^(?:\[IDView\]y)?(?:\[ModifiedContent\]y(?:[A-Z]+y)*)?\[EquatableView\]y\[\w+\]/)) {
      const index=ref.parts.findIndex(t=>t.name==='EquatableView')
      const wrapped=this.descriptors.get(ref.parts[index+1]?.ref)
      if(wrapped&&!(wrapped.flags&0x80))meta=this.resolveType(wrapped)
    }
    const type=this.typeAt(meta)
    const desc=this.conformances.get(type?.desc)?.get('_$s7SwiftUI4ViewMp')
    if (!desc) return false
    this.witness(desc,meta)
    const body=this.tables.get(desc).requirements.get('_$s7SwiftUI4ViewP4body4BodyQzvgTq')
    if (!body)return false
    const size=this.sizeOf(meta)
    const value=this.alloc(Math.max(size,16))
    this.copy(value,source,size)
    const item={meta,type,body,value,route:this.building?.route}
    if(this.building)item.parent=this.activeView
    if(this.building?.column)item.column=this.building.column
    if(this.building?.columnWidth!==undefined)item.columnWidth=this.building.columnWidth
    if(this.building?.proposedWidth!==undefined)item.proposedWidth=this.building.proposedWidth
    this.views.push(item)
    return true
  }
  inject(item) {
    const {type,value,meta}=item
    const mounted=!this.activeSheet&&this.redrawing?.get(meta)
    // A compact path can become a split detail with an explicit .id().
    // Keep the mounted route across that layout change. A different ID
    // selected in the same layout must get its own state and view tasks.
    if(item.navigationKey!==undefined) {
      const moved=mounted&&mounted.display!==this.options.display&&
        (mounted.column==='detail')!==(item.column==='detail')
      if(mounted&&(moved||mounted.navigationKey===item.navigationKey))item.route=mounted.route
      else item.route??=this.alloc(8)
      item.display=this.options.display
    }
    const reuse=mounted&&mounted.route===item.route&&mounted
    if(reuse)this.redrawing.delete(meta)
    const previous=reuse||this.retainedSheetView(item)
    if(previous&&previous!==item) {
      item.changes=previous.changes
      item.appeared=previous.appeared
      item.appearanceActions=previous.appearanceActions
      item.disappear=previous.disappear
    }
    const fields=this.fields(type)
    for(let i=0;i<fields.length;i++) {
      const {key,parts}=this.typeName(fields[i].type)
      const offset=this.u32(meta+type.offsets+i*4)
      if(key.startsWith('[LazyState]y')) {
        const container=this.metadata.get(key)||this.lookup(fields[i].type)
        const location=value+offset+this.u32(container+20)
        if(previous&&previous!==item) {
          const old=this.ptr(previous.value+location-value)
          if(this.states.has(old)&&(reuse||this.activeSheet||old===this.sheetRedraw.sheets[0].binding))
            this.put(location,old)
        }
        if(!this.ptr(location))this.lazyState(value+offset,container)
        const state=this.states.get(this.ptr(location))
        if(state)state.view=this.activeView
        continue
      }
      if(!key.startsWith('[Environment]y'))continue
      if(key==='[Environment]ySbG') {
        const flag=this.environmentBool(item,offset)
        this.put(value+offset,+flag)
        this.put8(value+offset+8,1)
        continue
      }
      if(key==='[Environment]y[CGFloat]G') {
        this.put(value+offset,this.environmentScalar(item,offset,'[CGFloat]'))
        this.put8(value+offset+8,1)
        continue
      }
      if(!parts[1])continue
      if(this.injectAuthentication?.(parts[1].ref,value+offset))continue
      if(parts[1].name==='DismissAction') {
        this.put(value+offset,this.sheets.length,0)
        this.put8(value+offset+15,1)
        continue
      }
      const instance=this.environment.get(parts[1].ref)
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
    if(op==='inject'||op==='enumTag') {
      const meta=this.x(op==='inject'?2:1)
      const key=this.typesByAddress.get(meta)?.typeref?.key
      // LazyState.Storage.value contains an inline Optional. Its own
      // discriminator must not overwrite that optional's nil tag.
      if(key?.startsWith('[Storage]y')&&key.endsWith('Sg_G')) {
        const tag=this.x(0)+this.sizeOf(meta)-1
        return op==='inject'?this.put8(tag,this.x(1)):this.ret(this.byte(tag))
      }
    }
    // SwiftUI stacks and modifiers are often initialized inline. Recover a
    // leading custom view from the concrete generic arguments and execute its
    // body on the value that the guest just submitted for copying.
    if ((op==='copy'||op==='take') && this.page) {
      const entry=this.typesByAddress.get(this.x(2)),ref=entry?.typeref
      // Some builders wrap the inline modifiers in an opaque return type.
      // Capture their callbacks while both closures still share a buffer.
      if(entry?.inlineAppearances)this.captureAppearances(this.x(2),this.x(1))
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
    if(this.captureSplitPayload(value,ref,tag))return
    const candidates=ref.parts.filter(p=>this.conformances.get(p.ref)?.has('_$s7SwiftUI4ViewMp'))
    // A nested true branch has already emitted its own storage tag.
    // On the outer false branch the last concrete child owns the payload.
    const direct=tag===0?ref.parts[1]:ref.parts.at(-1)
    const concrete=tag===0||ref.key.endsWith('['+direct?.name+']_G')?direct:null
    const nested=ref.key.startsWith('[Storage]y[_ConditionalContent]y')
    // A primitive trailing branch may follow a subtree containing any
    // number of custom types. Its payload holds the primitive itself, not
    // the previous branch's last row or label.
    const trailing=ref.parts.indexOf(candidates.at(-1))
    const modifiedChild=tag===1&&candidates.length===3&&trailing>0&&
      !ref.parts.slice(trailing+1).some(part=>/^(ProgressView|EmptyView|ScrollView|NavigationLink|Button|Text|Image|List)$/.test(part.name))
    const selected=nested?(modifiedChild?candidates[2]:concrete)
      : candidates.length===2?candidates[tag]:concrete
    if(!selected||!this.conformances.get(selected.ref)?.has('_$s7SwiftUI4ViewMp'))return
    const t=this.descriptors.get(selected.ref)
    // A nested conditional may store the same tag twice within one row.
    // The next ForEach iteration can legitimately repeat that same type.
    for(let i=this.payloadStart??0;i<this.views.length;i++) {
      const v=this.views[i]
      if(v.type.desc===t.desc&&v.parent===this.activeView)return
    }
    const captured=this.captureView(this.resolveType(t),value)
    const offset=this.typeAt(meta)?.identityOffset
    if(captured&&this.splitLayout&&tag===0&&offset!==undefined)
      this.views.at(-1).navigationKey=this.strAt(value+offset)
  }
  refresh() {
    if(this.uiKit)return this.refreshUIKit()
    this.dirty=false
    const start=Math.min(this.dirtyFrom??0,this.activeSheet?.dismissed?this.activeSheet.owner:Infinity)
    this.dirtyFrom=undefined
    // Observation rebuilds transient values, while a mounted view keeps its
    // state and appearance callbacks. Repeated rows require explicit IDs,
    // so only reconcile unique view types in the same navigation path here.
    this.redrawing=new Map()
    const end=this.sheets[0]?.start??this.views.length
    for(let i=start;i<end;i++) {
      const view=this.views[i]
      this.redrawing.set(view.meta,this.redrawing.has(view.meta)?null:view)
    }
    this.rememberSheetViews(start)
    // Body evaluation is breadth-first. Siblings already queued before this
    // body was evaluated still belong to parents outside the invalidation.
    // Keep their values and rerun their bodies, replacing old label nodes.
    const mounted=this.views[start]
    const remaining=Math.min(this.views.length,Math.max(mounted?.columnEnd??0,mounted?.pendingEnd??(start+1)))
    for(let i=start;i<remaining;i++) {
      const label=this.views[i].label,previous=this.tree[i]?.elements
      if(label&&previous?.length) {
        const stale=new Set(previous)
        label.children=label.children.filter(element=>!stale.has(element))
      }
    }
    this.tree.length=start
    if(!start)this.navigation=undefined
    this.views.length=remaining
    this.modifiers.length=this.views[start]?.modifierStart||0
    this.tasksChanged=true
    const keep=this.views[start]?.actionStart||0
    for(const key of this.actions.keys())if(key>keep)this.actions.delete(key)
    this.collectHeap?.()
    try {
      this.render(start)
      // Reused views were removed from these maps during injection. Retire
      // unmatched views in a dismissed sheet as well as on the main stack.
      for(const pending of [this.redrawing,...(this.sheetRedraw?.levels??[])])for(const view of pending.values()) {
        if(!view?.disappear||!view.appeared)continue
        this.call(view.disappear.action,{20:view.disappear.context,21:0})
      }
    } finally {this.sheetRedraw=this.redrawing=undefined}
  }
  advance() {
    this.begin()
    for(let pass=0;pass<10;pass++) {
      this.runPass()
      if(!this.dirty && !this.tasksChanged && !this.tasks.some(t=>!t.status) && !this.workQueue.length)return this.tree
    }
    throw new Error('SwiftUI tasks did not settle')
  }
  registerTask(keyed) {
    const desc=this.x(keyed?6:5),context=this.x(keyed?7:6)
    // Match the same view across redraws, even if a preceding column moved.
    const owner=this.building
    if(owner&&owner.taskSlot===undefined) {
      let ordinal=0
      for(let i=0;i<this.activeView;i++)if(this.views[i].meta===owner.meta)ordinal++
      owner.taskSlot=[owner.meta,ordinal,this.sheets.length,owner.route||0].join('/')
    }
    const slot=[owner?.taskSlot||'root',this.x(30),desc,+keyed].join('/')
    let id
    if(keyed) {
      // The generic ID is passed indirectly in x0. Its metadata and
      // Equatable witness follow the closure on the caller's stack.
      const sp=this.x('SP'),meta=this.ptr(sp),witness=this.ptr(sp+8)
      const size=this.sizeOf(meta),value=this.alloc(size)
      this.copy(value,this.x(0),size)
      id={meta,witness,value,size}
    }
    this.modifiers.push({name:'task',task:this.str(+keyed),desc,context,slot,id})
    this.tasksChanged=true
    if(keyed)return this.put(this.x(8),desc,context)
    this.put(this.x(8),this.reg(0),this.reg(1),desc,context)
  }
  sameTaskID(a,b) {
    if(!a||!b)return a===b
    if(a.meta!==b.meta||a.size!==b.size)return false
    const {meta,witness,size}=b
    const lhs=this.read(a.value,size),rhs=this.read(b.value,size)
    if(lhs.every((byte,i)=>byte===rhs[i]))return true
    const name=this.typeAt(meta)?.name
    if(name==='SS'||name==='String')return this.strAt(a.value).normalize()===this.strAt(b.value).normalize()
    const equal=witness&&this.tables.get(this.ptr(witness))?.requirements.get('_$sSQ2eeoiySbx_xtFZTq')
    return !!(equal&&this.call(equal,{0:a.value,1:b.value,2:meta,3:witness,20:meta,21:0})[0]&1n)
  }
  reconcileTasks() {
    if(!this.tasksChanged)return
    const active=new Map()
    for(const {name,desc,context,slot,id} of this.modifiers) {
      if(name!=='task')continue
      if(!active.has(slot))active.set(slot,[])
      const current=active.get(slot),old=this.startedModifiers.get(slot)
      if(!id&&current.length)continue
      const keep=old?.findIndex(record=>this.sameTaskID(record.id,id))
      if(keep>=0)current.push(...old.splice(keep,1))
      else {
        const task={handle:this.alloc(96),address:this.rel(desc),size:this.u32(desc+4),context,viewTask:true}
        current.push({id,task})
        this.tasks.push(task)
      }
    }
    // Modifier tasks belong to their displayed view. Retire only these
    // private handles. Other Swift tasks can still be awaited by the guest.
    for(const [slot,records] of this.startedModifiers) {
      // An onAppear can briefly substitute a placeholder during a redraw.
      // Keep its missing subtree until the hierarchy is settled.
      if(this.dirty&&!active.has(slot))active.set(slot,records)
      else for(const {task} of records)task.cancelled=true
    }
    // Sleep is a cancellation point. Resume its throwing path so defer
    // blocks run and a retired view cannot leave a dormant timer rooted.
    for(const waiter of [...this.waiters]) {
      if(waiter.reason==='sleep'&&waiter.task?.viewTask&&waiter.task.cancelled)
        this.resumeOne(waiter,{20:this.object('NSError',{domain:'NSCocoaErrorDomain',code:3072})})
    }
    this.tasks=this.tasks.filter(t=>!(t.viewTask&&t.cancelled&&t.status==='complete'))
    this.startedModifiers=active
    this.tasksChanged=false
  }
  runPass() {
    this.reconcileTasks()
    for (const t of this.tasks) {
      if (this.tasks.length>512) throw new Error('Too many application tasks')
      if (!t.status)this.runTask(t)
    }
    while(this.workQueue.length) {
      const block=this.workQueue.shift()
      if(typeof block==='function')block()
      else this.call(this.ptr(block+16),{0:block,21:0})
    }
    this.resumeReady()
    if(this.dirty)this.refresh()
  }
  renderBody(view,page) {
    const navigation=this.navigation
    view.observed?.clear()
    let output
    for(let pass=0;pass<2;pass++) {
      output=this.resultBuffer()
      this.call(view.body,{0:view.meta,8:output,20:view.value,21:0})
      if(!page.elements.length)this.renderSplit?.(view,output,page)
      // A geometry callback can immediately hide one of the columns just
      // built. Recompute that layout once before starting child bodies,
      // appearance callbacks or tasks. Keep the normal outer invalidation
      // pending, including any write targeting an ancestor.
      const measured=!pass&&!this.dirty&&!this.activeSheet&&!page.elements.length&&
        this.views[view.pendingEnd]?.columnEnd&&view.pendingChanges?.some(change=>change.args===1)
      this.deliverChanges(view)
      if(!measured||!this.dirty||this.dirtyFrom>this.activeView||this.actions.size!==view.actionStart)break
      this.navigation=navigation
      this.views.length=view.pendingEnd
      this.modifiers.length=view.modifierStart
    }
    return output
  }
  render(start=0) {
    const replaced=this.beginSheets(start)
    for(let i=start;i<this.views.length;i++) {
      if (i>=512)throw new Error('View nesting limit reached')
      this.activeView=i
      const view=this.views[i]
      view.pendingEnd=this.views.length
      view.modifierStart=this.modifiers.length
      view.actionStart=this.actions.size
      this.inject(view)
      const page={type:view.type.name,leading:view.leading,elements:[]}
      if(view.parent!==undefined&&view.parent<i)page.parent=view.parent
      if(view.column)page.column=view.column
      if(view.navigationDepth)page.direct=true
      if(view.columnWidth!==undefined)page.columnWidth=view.columnWidth
      this.page=page
      this.tree.push(page)
      this.info('view.body',{type:page.type,body:hex(view.body)})
      this.building=view
      const output=this.renderBody(view,page)
      this.building=undefined
      if(view.inlineAppearance)this.captureAppearance(view,view.inlineAppearance)
      const modifier=this.appearanceLayouts.get(view.meta)
      if(modifier && !view.appeared) {
        const p=output+this.u32(modifier+36)
        const action=this.ptr(p)
        if(action && this.image.segments.some(s=>s.protection&4 && action>=s.addr && action<s.addr+s.size)) {
          view.appeared=true
          this.call(action,{20:this.ptr(p+8),21:0})
        }
      }
      if(view.placement)for(const element of page.elements)element.placement??=view.placement
      if(view.menu?.length)for(const element of page.elements)element.menu??=view.menu
      // SwiftUI supplies a standard copy action for selectable Text. Explicit
      // guest context menus take precedence, including their custom callbacks.
      for(const element of page.elements)if(element.selectable&&element.text&&!element.menu?.length) {
        const action=this.actions.size+1
        this.actions.set(action,{copySelection:element.text})
        element.menu=[{kind:'button',action,children:[{kind:'label',text:'Copy',system:'doc.on.doc'}]}]
      }
      if(view.label) {
        view.label.children.push(...page.elements)
        page.owner=view.label.action
      }
    }
    this.renderSheets(start,replaced)
  }
  lookup(p,n) {
    const meta=super.lookup(p,n)
    const entry=this.typesByAddress.get(meta)
    const key=entry?.typeref?.key
    if(this.building && key?.endsWith('[_AppearanceActionModifier]G'))
      this.appearanceLayouts.set(this.building.meta,meta)
    // Two trailing modifiers with the same Swift generic substitution
    // each contain two optional closures. An onDisappear must not overwrite
    // the immediately preceding onAppear before the body is evaluated.
    if(key?.startsWith('[ModifiedContent]yAAy') && key.includes('[_AppearanceActionModifier]')) {
      // The first occurrence can be spelled out, with just the outer one
      // substituted, or both can refer to the same earlier occurrence.
      entry.inlineAppearances=/\[_AppearanceActionModifier\]GA\d+_G$/.test(key)
      if(entry.inlineAppearances||/(A\d+_G)\1$/.test(key)) {
        entry.appearancePair=true
        this.put32(meta+36,32)
      }
    }
    return meta
  }
  captureAppearances(meta,source,allowSingle=false) {
    const entry=this.typesByAddress.get(meta)
    const view=this.building
    if(!view||!entry)return
    if(!entry.appearancePair) {
      // A directly imported onDisappear can wrap a separately inlined
      // onAppear. Swift reuses the same modifier substitution after an
      // earlier pair, even across intervening generic view modifiers.
      const key=entry.typeref?.key
      if(!allowSingle||!key?.startsWith('[ModifiedContent]y')||!key.includes('[_AppearanceActionModifier]')||
         !(key.endsWith('[_AppearanceActionModifier]G')||/(A\d+_G)\1.*\1$/.test(key)))return
    }
    const last=source+this.u32(meta+36)
    if(entry.appearancePair)this.captureAppearance(view,source)
    this.captureAppearance(view,last)
  }
  captureAppearance(view,p) {
    const executable=p=>this.image.segments.some(s=>s.protection&4 && p>=s.addr && p<s.addr+s.size && !(p%4))
    const appear=this.ptr(p),disappear=this.ptr(p+16)
    if(executable(disappear))view.disappear={action:disappear,context:this.ptr(p+24)}
    if(!executable(appear))return
    view.appearanceActions??=new Set()
    if(view.appearanceActions.has(appear))return
    view.appearanceActions.add(appear)
    view.appeared=true
    this.call(appear,{20:this.ptr(p+8),21:0})
  }
  lazyState(self,metadata=this.x(0)) {
    const container=this.typesByAddress.get(metadata)
    const offset=container?.name==='LazyState' ? this.u32(metadata+20) : 24
    const id=this.ptr(self+offset)
    let state=this.states.get(id)
    if (!state && !id) {
      const type=container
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
  // AppStorage is a single reference. The getter writes a generic value
  // indirectly, and its projected Binding shares the same preference key.
  readPreference(ref,out) {
    const {key,fallback}=this.appStorage(ref)
    const saved=this.prefs.get(key)
    if(typeof fallback==='boolean')
      return this.put8(out,+((typeof saved==='boolean'||typeof saved==='number')?!!saved:fallback))
    if(typeof fallback==='string')
      return this.put(out,...this.pair(typeof saved==='string'?saved:fallback))
    this.put(out,...this.dataPair(saved instanceof Uint8Array?saved:fallback))
  }
  appStorage(ref) {
    const record=this.objects.get(ref)
    if(record?.name!=='AppStorage')throw new Error('Invalid AppStorage reference')
    return record.value
  }
  sameScalarState(state,source,size) {
    // A repeated scroll command commonly writes the same scalar value.
    // Never use byte equality for a class, binding or opaque guest type.
    const type=this.typesByAddress.get(state.type)
    if(source===state.value||size>32||type?.desc||!scalarState.has(type?.name))return false
    const current=this.read(state.value,size),next=this.read(source,size)
    return current.every((v,i)=>v===next[i])
  }
  writePreference(ref,source) {
    const {key,fallback}=this.appStorage(ref)
    const value=typeof fallback==='boolean'?!!this.byte(source):typeof fallback==='string'?this.strAt(source)
      :this.data(this.word(source),this.word(source+8))
    const old=this.prefs.get(key)
    if(old===value || (value instanceof Uint8Array && old instanceof Uint8Array &&
       value.length===old.length && value.every((b,i)=>b===old[i])))return
    this.prefs.set(key,value)
    this.invalidateView()
  }
  dispatch(name) {
    switch(name) {
      case '_$s7SwiftUI10AppStorageV12wrappedValue_5storeACy10Foundation4DataVGAH_SSSo14NSUserDefaultsCSgtcAHRszlufC':
      case '_$s7SwiftUI10AppStorageV12wrappedValue_5storeACySSGSS_SSSo14NSUserDefaultsCSgtcSSRszlufC':
      case '_$s7SwiftUI10AppStorageV12wrappedValue_5storeACySbGSb_SSSo14NSUserDefaultsCSgtcSbRszlufC':{
        const fallback=name.includes('ACySb')?!!this.x(0):name.includes('ACySS')?this.str():this.data()
        const key=this.str(typeof fallback==='boolean'?1:2)
        return this.ret(this.object('AppStorage',{key,fallback}))
      }
      case '_$s7SwiftUI10AppStorageV12wrappedValuexvg':return this.readPreference(this.x(0),this.x(8))
      case '_$s7SwiftUI10AppStorageV12wrappedValuexvs':return this.writePreference(this.x(1),this.x(0))
      case 'appStorage.set':return this.writePreference(this.x(20),this.x(0))
      case '_$s7SwiftUI10AppStorageV14projectedValueAA7BindingVyxGvg':{
        const ref=this.x(0),out=this.x(8)
        this.put(out,0,this.object('Binding',{set:this.symbol('appStorage.set'),write:ref}))
        return this.readPreference(ref,out+16)
      }
      case '_$s7SwiftUI4ViewPAAE11onDisappear7performQryycSg_tF':
      case '_$s7SwiftUI4ViewPAAE8onAppear7performQryycSg_tF':{
        const action=this.x(0),context=this.x(1),appear=name.includes('8onAppear')
        const view=this.views[this.activeView]
        if(!appear)this.captureAppearances(this.x(2),this.x(20),true)
        if(action&&view){
          if(!appear)view.disappear={action,context}
          else if(!view.appeared){view.appeared=true;this.call(action,{20:context,21:0})}
        }
        return this.put(this.x(8),this.ptr(this.x(20)))
      }
      case '_$s7SwiftUI4ViewPAAE12userActivity_7element_QrSS_qd__Sgyqd___So06NSUserE0CtctlF':
        this.modifiers.push({name:'activity',type:this.str(),content:this.x(3),context:this.x(4)})
        return this.put(this.x(8),this.ptr(this.x(20)))
      case '_$s7SwiftUI4ViewPAAE8modifieryAA15ModifiedContentVyxqd__Gqd__lF':
        return this.put(this.x(8),this.x(20),this.x(0))
      case '_$s7SwiftUI19_TaskValueModifier2V2id4name18executorPreference8priority6actionACyxGx_SSSch_pSgScPyyYaYAcntcfC':{
        return this.registerTask(true)
      }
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
        const target=this.x(withPath?4:2),start=this.views.length
        const first=this.modifiers.length
        this.call(root,{8:value,20:context,21:0})
        this.captureView(target,value)
        if(withPath){
          const binding=this.ptr(this.x(0)+8),array=this.ptr(this.x(0)+16),count=this.ptr(array+16)
          const dest=this.modifiers.slice(first).find(x=>x.name==='destination')
          if(dest && this.typeAt(this.x(3))?.typeref?.key.startsWith('Say')){
            const stride=this.ptr(this.ptr(dest.route-8)+72)
            if(count>512||stride>0x400000)throw new Error('Navigation stack exceeds limit')
            this.navigation={binding,array,count,stride,meta:this.x(3),dest}
            if(count) {
              this.views.length=start
              this.call(dest.content,{0:array+32+(count-1)*stride,8:value,20:dest.context,21:0})
              this.captureView(dest.target,value)
              for(let i=start;i<this.views.length;i++) {
                this.views[i].route=this.views[i].navigationKey=array
                this.views[i].navigationDepth=count
              }
            }
          }
        }
        this.captureColumn?.(target,value,start,withPath)
        return this.put(this.x(8),value)
      }
      case '_$s7SwiftUI4ViewPAAE5sheet4item9onDismiss7contentQrAA7BindingVyqd__SgG_yycSgqd_0_qd__cts12IdentifiableRd__AaBRd_0_r0_lF':{
        this.registerSheet(true)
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
      case '_$s7SwiftUI8BindableV12wrappedValuexvg':return this.put(this.x(8),this.ptr(this.x(20)))
      case '_$s7SwiftUI8BindableV14projectedValueACyxGvg':return this.put(this.x(8),this.ptr(this.x(20)))
      case '_$s7SwiftUI9LazyStateV14projectedValueAA7BindingVyxGvg':{
        const state=this.lazyState(this.x(20))
        const out=this.x(8)
        this.put(out,0,state.id)
        return this.copy(out+16,state.value,this.sizeOf(state.type))
      }
      case '_$s7SwiftUI9LazyStateV12wrappedValuexvs':{
        const state=this.lazyState(this.x(20),this.x(1))
        const source=this.x(0),size=this.sizeOf(state.type)
        if(this.sameScalarState(state,source,size))return
        this.copy(state.value,source,size)
        if(state.view!==undefined)return this.invalidateView(state.view)
        let owner=this.views.findIndex(v=>this.x(20)>=v.value && this.x(20)<v.value+this.sizeOf(v.meta))
        if (owner<0) owner=this.views.findIndex(v=>this.fields(v.type).some((f,i)=>{
          if(!this.typeName(f.type).key.startsWith('[LazyState]'))return false
          const addr=v.value+this.u32(v.meta+v.type.offsets+i*4)
          return this.ptr(addr+24)===state.id
        }))
        return this.invalidateView(Math.max(owner,0))
      }
      case '_$s7SwiftUI4ViewPAAE5sheet11isPresented9onDismiss7contentQrAA7BindingVySbG_yycSgqd__yctAaBRd__lF':{
        const source=this.x(20),out=this.x(8),type=this.typeAt(this.x(7))
        this.registerSheet(false)
        if(type?.name==='GeometryReader') {
          this.call(this.ptr(source),{0:this.alloc(64),8:out,20:this.ptr(source+8),21:0})
        } else this.copy(out,source,this.sizeOf(this.x(7)))
        return
      }
      case '_$s7SwiftUI13GeometryProxyV4sizeSo6CGSizeVvg':{
        const {width=393,height=852,top=59,bottom=34,left=0,right=0}=this.options.display||{}
        this.double(0,this.measuringWidth??this.building?.proposedWidth??(width-left-right))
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
        if(this.splitLayout)this.captureEnvironment(this.x(4),this.x(20))
        this.captureAppearances(this.x(4),this.x(20))
        this.observeChange(name)
        return this.put(this.x(8),this.x(20))
      case '_$s7SwiftUI4ViewPAAE17focusedSceneValueyQrs15WritableKeyPathCyAA13FocusedValuesVqd__SgG_qd__tlF':
      case '_$s7SwiftUI4ViewPAAE22onContinueUserActivity_7performQrSS_ySo06NSUserG0CctF':
      case '_$s7SwiftUI4ViewPAAE9onOpenURL7performQry10Foundation0F0Vc_tF':
        this.modifiers.push({name,context:this.x(20),arg:this.reg(0),action:this.reg(2)})
        return this.put(this.x(8),this.x(20))
      case '_$s7SwiftUI14_TaskModifier2V4name18executorPreference8priority6actionACSS_Sch_pSgScPyyYaYAcntcfC':
        return this.registerTask(false)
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
