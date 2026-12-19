import makeViews from '../wasm/views.mjs'
import { hex } from './image.mjs'
import { recordScope } from './oil.mjs'
import { swift, swiftCall } from './swift-wasm.mjs'

// Guest callbacks can synchronously re-enter a builder. Scope references to
// the current call and restore the previous guest even on a CPU exception.
let guest,context
const {refs,pin,host}=recordScope(()=>guest)
export function fileType(key,mime='') {
  return viewValue({key,mime},views.describe_file,key.length<=32?key:'')
}
export function viewCall(vm,fn,...args) {
  const previous=guest,scope=context,mark=refs.length
  guest=vm.guest??vm
  context=vm
  try {return fn(...args)}
  finally {
    if(refs.length!==mark)refs.length=mark
    guest=previous
    context=scope
  }
}
export function viewValue(vm,fn,...args) {
  return viewCall(vm,()=>refs[fn(...args)])
}
const viewProtocol='_$s7SwiftUI4ViewMp'
const encoder=new TextEncoder()
const decoder=new TextDecoder('utf-8',{ignoreBOM:true})
const float=new DataView(new ArrayBuffer(8))
const floatArg=i=>{
  float.setBigUint64(0,guest.reg(i),true)
  return float.getFloat64(0,true)
}
const channel=i=>Math.max(0,Math.min(1,guest.double(i)))||0
// The host owns references, including closures and input text. The Oil
// dispatcher selects an operation without copying those values into a
// shared workspace. A guest callback may immediately enter another view.
const effects={
  begin:()=>{guest.begin();guest.closeMenu()},
  uikit:()=>guest.activateUIKit(context.id),
  share:()=>guest.presentShare(context.action),
  copy:()=>guest.writeClipboard(context.action.copySelection),
  url:()=>guest.options.openURL?.(context.action.url),
  menu:()=>guest.openMenu(context.action),
  log:()=>guest.info('action',{id:context.id,callback:hex(context.action.action)}),
  cancelPicker:()=>guest.pickerResult(guest.activePicker.id),
  dismissMenu:()=>guest.closeMenu(),
}
export const views=makeViews({
  // Opaque host references are scoped to one synchronous Wasm entry.
  ...host,
  scope_ref:()=>pin(context),
  ref_pop:i=>pin(refs[i].pop()),
  mapped_number:(i,k)=>pin(refs[i]?.get(k)),
  same_data:(a,b)=>equalBytes(refs[a],refs[b]),
  store_number:(i,key,v)=>refs[i].set(key,refs[v]),
  map_entries:i=>pin([...refs[i]]),
  copy_shared:i=>guest.writeClipboard(refs[i].value),
  link_origin:i=>{
    const url=URL.canParse(refs[i])?new URL(refs[i]):null
    return url&&['https:','http:'].includes(url.protocol)?pin(url.origin):0
  },
  control_effect:command=>{context.result=effects[command]()},
  custom_control:editing=>!!guest.customControl?.(context.action,editing,context.text),
  ui_control:op=>guest.uiControl?.(op,context.name),
  ui_framework:op=>guest.uiFramework?.(op,context.name),
  nav_path_stack:(source,binding,first,start,output)=>!!guest.navPathStack?.(source,binding,first,start,output),
  nav_path_change:(nav,route,value)=>!!guest.navPathChange?.(refs[nav],route,value),
  inject_focus:(address,offset,previous,reuse)=>guest.injectFocus?.(address,offset,previous,reuse),

  // Picker presentations and selected file capabilities.
  uniform_type:(i,j)=>pin(fileType(refs[i],refs[j])),
  selected_name:i=>views.file_name(refs[i].name,refs[i].name.length),
  selected_mime:(i,j)=>views.matches_mime(refs[i].type.mime||'',refs[j]),
  picker_type:name=>guest.frameworkType(name,0,8),
  picker_image:ref=>guest.pickerImage(ref),
  picker_getter:start=>views.named_type(context.name.slice(start,-5),0,true),
  extension_type:parent=>{
    const ext=guest.str().toLowerCase()
    return ext.length<=32?views.named_type(ext,parent,false):0
  },
  same_type:(i,j)=>!!i&&!!j&&views.conforms(refs[i].id,refs[i].mime||'',refs[j].id,refs[j].mime||''),
  store_data:(p,i)=>guest.put(p,...guest.dataPair(refs[i])),
  decoded_component:ref=>pin(decodeURIComponent(new URL(guest.property(ref)).pathname.split('/').at(-1))),
  selection_url:(i,name)=>pin('file:///guest/Imports/'+context.id+'/'+i+'/'+encodeURIComponent(refs[name])),
  deliver_selection:(fn,capture,result)=>guest.call(fn,{0:result,1:0,20:capture,21:0}),

  // Attributed text, range handles and mutations of a selected run.
  markdown_value:i=>pin(guest.inlineMarkdown(refs[i])),
  string_characters:i=>pin(guest.stringIndices(refs[i]).chars),
  utf8_length:i=>encoder.encode(refs[i]||'').length,
  text_fragment:(a,b)=>pin(decoder.decode(views.bytes.subarray(a,b))),

  // Reader closures, geometry, coordinates and animation transactions.
  mutate_view:fn=>{
    const [value,,,,,,,,error]=guest.call(fn,{8:guest.reg(8),20:guest.reg(2),21:0})
    guest.reg(21,error)
    guest.ret(value)
  },
  animation_value:standard=>guest.object('Animation',{duration:standard?0.35:guest.double(0)}),

  // Modal presentation records and transient builders.
  retained_capture:p=>guest.savedContext(p),
  presented_item:(p,type)=>guest.hasPresentedItem(p,type),
  normalized_strings:(left,right)=>guest.strAt(left).normalize()===guest.strAt(right).normalize(),
  normalized_string_arrays:(left,right)=>{
    const a=guest.collection(guest.ptr(left),'SaySSG'),b=guest.collection(guest.ptr(right),'SaySSG')
    return Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&
      a.every((s,i)=>String(s).normalize()===String(b[i]).normalize())
  },
  compare_guest:(fn,left,right,meta,witness)=>!!(guest.call(fn,{0:left,1:right,2:meta,3:witness,20:meta,21:0})[0]&1n),
  same_payload:(item,old,size)=>equalBytes(guest.read(item,size),guest.read(old,size)),
  prepend_content:(first,page)=>guest.tree[first].elements.unshift(...refs[page].elements),
  wrapper_shape:(i,padded)=>(padded?views.padded_content:views.optional_content)(refs[i]),
  render_layer:first=>guest.render(first),
  alert_builder:(fn,capture,item)=>pin(guest.alertBuilder(fn,capture,item)),

  // Controls, form sections and navigation bindings.
  make_element:(kind,i)=>guest.element(kind,refs[i]),
  text_ref:(p,indirect)=>pin(indirect?guest.strAt(p):guest.str(p)),
  protocol_text:(p,m)=>pin(guest.stringProtocol(p,m)),
  move_item:(i,from,to)=>refs[i].splice(to,0,...refs[i].splice(from,1)),
  picker_pair_type:meta=>{
    const key=guest.typeAt(meta)?.typeref?.key
    return !!key&&views.picker_pair(key)
  },
  navigation_array:(nav,value,size)=>{
    guest.bumpMutation?.()
    const {array,count,stride,meta}=refs[nav]
    return swiftCall(guest,swift.navigation_path,array,count,stride,meta,value,size)
  },
  absent_payload:meta=>swiftCall(guest,swift.absent_item,meta,guest.handlers[7]),
  absent_width:()=>Number(swift.cells[348]),

  // View metadata and fixed-layout field vectors.
  resize_witness:(meta,size)=>{
    context.entry.size=size
    guest.makeVWT(size,guest.ptr(meta-8))
  },
  concrete_component:i=>guest.concreteView?.(context.ref.parts[i]?.ref)??0,
  nominal_metadata:desc=>guest.resolveType(guest.descriptors.get(desc)),
  nominal_witness:(desc,meta)=>guest.witness(desc,meta),
  inspect_fields:desc=>(context.fields=guest.fields(guest.descriptors.get(desc))).length,
  field_shape:(i,picker)=>{
    const ref=guest.typeName(context.fields[i].type)
    return picker?(ref.pickerField??=views.picker_field(ref.key)):(ref.readerField??=views.reader_field(ref.key))
  },
  field_metadata:i=>guest.lookup(context.fields[i].type),
  reader_layout:()=>pin(guest.oil.layout(context.layout,false)),
  write_reader_layout:(m,o,a,v)=>{guest.put(m+16,a,0);guest.put32(m+o,...refs[v])},
  invoke_modifier:(body,content,meta,witness,result,value)=>guest.call(body,{0:content,1:meta,2:witness,8:result,20:value,21:0}),
  capture_nominal:(desc,source)=>guest.captureView(guest.resolveType(guest.descriptors.get(desc)),source),
  selected_slot:(key,wrapper,tag)=>views.inline_appearance_slot(refs[key],refs[wrapper],tag),

  // Dynamic properties, appearance callbacks and Environment values.
  part_kind:i=>{
    const argument=context.ref.parts[i]
    return guest.conformances.get(argument.ref)?.has(viewProtocol)?1:views.primitive_child(argument.name??'')?2:0
  },
  synthesized_type:(i,size)=>guest.frameworkType(refs[i],0,size),
  initialize_state:(i,address)=>guest.call(refs[i].init,{8:address,20:refs[i].context,21:0}),
  select_property:i=>{
    const ref=context.ref=guest.typeName(context.fields[i].type)
    const kind=ref.fieldKind??=views.field_kind(ref.key)
    return kind===4&&!ref.parts[1]?0:kind
  },
  environment_scalar:(offset,spelling)=>guest.environmentScalar(context.item,offset,spelling),
  inject_special:p=>guest.injectAuthentication?.(context.ref.parts[1].ref,p),

  // Binding projections and actions captured by control labels.
  binding_width:meta=>{
    const info=guest.typesByAddress.get(meta)
    const scalar=info?.typeref&&views.binding_scalar(info.typeref.key)
    const type=info?.parameter||(scalar&&guest.frameworkType('S'+String.fromCharCode(scalar)))
    return type?guest.sizeOf(type):Math.max(0,guest.sizeOf(meta)-16)
  },
  invoke_setter:(fn,source,root,capture)=>guest.call(fn,root?{0:source,1:root,20:0,21:0}:{0:source,20:capture,21:0}),
  equatable_key:i=>!!views.equatable_child(refs[i]),

  // Gestures, scroll containers, overlays and toolbars.
  measure_now:i=>{guest.noteBodyDynamic?.();return guest.measureGeometry(refs[i])},
  record_update:(i,j)=>{
    if(refs[j]?.scrollGeometry)guest.noteBodyTracked?.()
    else guest.noteBodyDynamic?.()
    return guest.recordChange(refs[i],refs[j])
  },
  transform_geometry:(transform,proxy,value,capture)=>{
    const previous=guest.measuringWidth
    guest.measuringWidth=context.width
    try {guest.call(transform,{0:proxy,8:value,20:capture,21:0})}
    finally {guest.measuringWidth=previous}
  },
  follow_url:ref=>guest.options.openURL?.(guest.property(ref)),
  property_ref:ref=>{
    const rec=guest.objects?.get(ref)
    if(rec&&Object.getOwnPropertyDescriptor(rec,'value')?.get)guest.noteDarkRead?.()
    return pin(rec?rec.value:guest.property(ref))
  },
  type_record:meta=>pin(guest.typeAt(meta)),
  capture_geometry:(meta,source)=>guest.captureGeometry(meta,source),
  collection_rows:(meta,shift)=>{
    const type=guest.typeAt(meta)?.typeref
    const status=viewCall({guest,type},views.for_each,type?.key||'',shift)
    if(status===1)throw new Error('Invalid Range<Int> bounds')
    if(status===2)throw new Error('Invalid ArraySlice bounds')
    if(status)throw new Error('Unsupported Swift collection '+type?.key?.slice(0,80))
  },

  // Primitive view records, text interpolation, frames, fonts and colors.
  progress_value:(opt,totalPtr,meta)=>{
    const size=meta?guest.sizeOf(meta):8
    const readNum=p=>size===4?guest.view(p,4).getFloat32(0,true):guest.view(p,8).getFloat64(0,true)
    const hasValue=opt&&(guest.byte(opt+size)&1)===0
    if(hasValue) {
      const value=readNum(opt)
      const total=totalPtr?readNum(totalPtr):1
      return guest.element('progress',{
        value:Number.isFinite(value)?value:0,
        total:Number.isFinite(total)&&total>0?total:1,
      })
    }
    return guest.element('progress',{})
  },
  scroll_geometry:kind=>{
    guest.noteBodyTracked?.()
    const {width=393,height=852,top=59,bottom=34,left=0,right=0}=guest.options.display||{}
    const containerW=guest.scrollMetrics?.containerWidth??(guest.building?.proposedWidth??(width-left-right))
    const containerH=guest.scrollMetrics?.containerHeight??Math.max(1,height-top-bottom)
    const contentW=guest.scrollMetrics?.contentWidth??containerW
    const contentH=guest.scrollMetrics?.contentHeight??containerH
    const bottomAnchored=guest.page?.anchor==='bottom'
    const defaultY=bottomAnchored?Math.max(0,contentH-containerH):0
    const offsetX=guest.scrollMetrics?.offsetX??0
    const offsetY=guest.scrollMetrics?.offsetY??defaultY
    const insets=guest.scrollMetrics?.insets??[top,left,bottom,right]
    if(kind===0){guest.double(0,offsetX);guest.double(1,offsetY)}
    else if(kind===1){guest.double(0,contentW);guest.double(1,contentH)}
    else if(kind===2){guest.double(0,containerW);guest.double(1,containerH)}
    else if(kind===3){guest.double(0,offsetX);guest.double(1,offsetY);guest.double(2,containerW);guest.double(3,containerH)}
    else if(kind===4){for(let i=0;i<4;i++)guest.double(i,insets[i]??0)}
  },
  view_opacity:selfRef=>{
    const alpha=guest.double(0)
    const refObj=selfRef?guest.objects.get(selfRef)?.value:null
    const node=(refObj&&typeof refObj==='object'&&'kind' in refObj)?refObj:guest.page?.elements?.at(-1)
    if(node&&typeof node==='object') {
      if(Number.isFinite(alpha)) {
        node.opacity=alpha
        if(alpha<=0.001)node.hidden=true
      }
    }
  },
  float_ref:i=>pin(floatArg(i)),
  report_font:i=>guest.options.style?.('font',refs[i]),
  format_value:(p,wide)=>pin(String(wide?guest.view(p,8).getFloat64(0,true):BigInt.asIntN(64,guest.word(p)))),
  date_distance:source=>{
    guest.noteBodyDynamic?.(true)
    context.time=(guest.view(source,8).getFloat64(0,true)+978307200)*1000
    const delta=Date.now()-context.time
    context.future=delta<0
    return Number.isFinite(delta)?Math.floor(Math.abs(delta)):0
  },
  fixed_points:i=>points(refs[i]),point_value:n=>pin(n/unit),
  pane_environment:(meta,source,i)=>guest.captureEnvironment(meta,source,refs[i]),
  report_frame:()=>guest.options.style?.('frame',[floatArg(0),floatArg(2)]),
  insets_all:()=>{
    const amount=guest.double(0)
    guest.options.style?.('insets',amount)
    for(let i=1;i<4;i++)guest.double(i,amount)
  },
  native_color:(ref,opacity)=>{
    const source=guest.objects.get(ref)
    const desc=source&&Object.getOwnPropertyDescriptor(source,'value')
    if(desc?.get) {
      guest.noteDarkRead?.()
      const a=opacity?guest.double(0):null
      const resolve=()=>{
        guest.noteDarkRead?.()
        const base=source.value||'primary'
        return a!==null?base.replace(/,[\d.]+\)$/,','+a+')'):base
      }
      const out=guest.color(resolve())
      Object.defineProperty(guest.objects.get(out),'value',{configurable:true,enumerable:true,get:resolve})
      return out
    }
    const base=guest.property(ref)||'primary'
    return guest.color(opacity?base.replace(/,[\d.]+\)$/,','+guest.double(0)+')'):base)
  },
  modified_view_child:meta=>{
    const ref=guest.typeAt(meta)?.typeref
    if(!ref)return 0
    const idx=ref.modifiedChild??=views.modified_child(ref.key)
    const desc=idx?ref.parts[idx]?.ref??0:0
    return desc?guest.concreteView?.(desc)??0:0
  },
  color_unit:i=>Math.round(channel(i)*1e9),
  color_byte:i=>Math.round(channel(i)*255),
  rgba:(r,g,b,limit)=>guest.color('rgba('+[r,g,b,limit?channel(3):guest.double(3)].join(',')+')'),
  invoke_builder:(fn,input,out,capture,mask)=>{
    const registers={21:0}
    if(mask&1)registers[0]=input
    if(mask&2)registers[8]=out
    if(mask&4)registers[20]=capture
    guest.call(fn,registers)
  },

  // Guest metadata and NavigationStack paths.
  capture_pane:(target,p,start,path)=>guest.captureColumn?.(target,p,start,path),
  add_sheet:item=>guest.registerSheet(item),

  // Property wrappers, invalidations and the mounted view lifecycle.
  data_ref:(p,indirect)=>pin(indirect?guest.data(guest.word(p),guest.word(p+8)):guest.data()),
  same_scalar:(id,address,size)=>guest.sameScalarState(guest.states.get(id),address,size),
  view_fields:i=>{
    const view=guest.views[i]
    context.fields=guest.fields(view.type)
    return view.meta+(view.type.offsets??0)
  },
  invalidate:i=>guest.invalidateView(i),
  invalidate_state:(i,id)=>guest.invalidateState?guest.invalidateState(i,id):guest.invalidateView(i),
  invalidate_pref:i=>guest.invalidatePref?guest.invalidatePref(refs[i]):guest.invalidateView(0),
  note_state_read:id=>guest.noteStateRead?.(id),
  note_new_state:()=>guest.noteNewState?.(),
  note_dark_read:()=>guest.noteDarkRead?.(),
  note_pref_read:i=>guest.notePrefRead?.(refs[i]),
  note_body_opaque:()=>guest.noteBodyDynamic?.(false),
  note_mutation:()=>guest.bumpMutation?.(),
  inline_appearance:(meta,source,single)=>guest.captureAppearances(meta,source,single),
  scene_geometry:insets=>{
    if(guest.measuringWidth!==undefined)guest.noteBodyDynamic?.()
    else guest.noteBodyTracked?.()
    const {width=393,height=852,top=59,bottom=34,left=0,right=0}=guest.options.display||{}
    const values=insets?[top,left,bottom,right]:
      [guest.measuringWidth??guest.building?.proposedWidth??(width-left-right),height-top-bottom]
    values.forEach((value,i)=>guest.double(i,value))
  },

  // Application, scene and window lifetimes.
  app_delegate:type=>guest.object(guest.objName(type),undefined,type),

  // Selector results and labels on the current element.
  describe_word:p=>guest.ret(...guest.pair(String(guest.word(p)))),
  capture_control:(meta,value)=>guest.captureInlineControl(meta,value),
  create_placement:()=>guest.object(context.type,context.value),
  write_point:(x,y)=>{guest.double(0,x/2);guest.double(1,y/2)},

  // ARM64 memory and register access. Pointers are safe integers, values keep all 64 bits.
  register_ref:i=>pin(guest.reg(i)),
  write_double:hundredths=>guest.double(0,hundredths/100),
  make_color:css=>guest.color(css),

  // ForEach content and option builders.
  result_buffer:()=>guest.resultBuffer(),
  build_row:(callback,item,buffer,capture)=>{
    const outer=guest.payloadStart
    guest.payloadStart=guest.views.length
    try {guest.call(callback,{0:item,8:buffer,20:capture,21:0})}
    finally {guest.payloadStart=outer}
  },
  capture_view:(meta,p)=>guest.captureView(meta,p),

  // The scheduler owns traversal. The host runs guest code and retains view identities.
  reconcile_tasks:()=>guest.reconcileTasks(),
  run_task:i=>guest.runTask(guest.tasks[i]),
  run_work:()=>{
    guest.bumpMutation?.()
    const block=guest.workQueue.shift()
    if(typeof block==='function')block()
    else guest.call(guest.ptr(block+16),{0:block,21:0})
  },
  redraw:()=>guest.refresh(),
  collect_views:()=>guest.collectHeap?.(),
  inject_view:i=>guest.inject(refs[i]),
  evaluate_body:(i,j)=>{
    const view=refs[i],page=refs[j],parent=guest.building
    guest.info('view.body',{type:page.type,body:hex(view.body)})
    guest.building=view
    try {return guest.renderBody(view,page)??0}
    finally {guest.building=parent}
  },
  mount:i=>guest.mountView(i),
  call_body:(i,out)=>{
    const {body,meta,value}=refs[i]
    guest.call(body,{0:meta,8:out,20:value,21:0})
  },
  build_columns:output=>guest.renderSplit?.(context.view,output,context.page),
  result_shape:p=>{
    const ref=context.ref=guest.typeName(p)
    return ref.readerBody??=views.reader_body(ref.key)
  },
  concrete_result:()=>guest.concreteView(context.ref.parts[0]?.ref,context.view.type),
  geometry_columns:(reader,capture)=>{
    const layout=context.layout=guest.geometryColumns(reader,capture)
    const {width=393,left=0,right=0}=guest.options?.display||{}
    return splitWidths(layout,width-left-right,true)
  },
  measure_column:(i,j)=>guest.measureGeometry(refs[i],refs[j]),
  invoke_pair:(action,old,value,capture)=>guest.call(action,{0:old,1:value,20:capture,21:0}),
  resume_cancelled:i=>guest.resumeOne(refs[i],{20:guest.object('NSError',{domain:'NSCocoaErrorDomain',code:3072})}),

  // Environment keys and the current parent chain.
  boolean_key:path=>pin(guest.booleanKey(path)),
  env_spelling:(address,name)=>guest.typeName(address).key===name,
  env_evaluate:(path,input,output,boolean,i)=>{
    guest.noteBodyDynamic?.()
    const key=refs[i],previous=guest.readingEnvironment
    guest.readingEnvironment=key
    try {
      guest.call(guest.symbol('_swift_getAtKeyPath'),{0:input,1:path,8:output,21:0})
      key.fallback=boolean?!!guest.byte(output):guest.word(output)
    } finally {guest.readingEnvironment=previous}
  },
  env_default:(fn,meta,witness,out)=>{guest.noteBodyDynamic?.();return guest.call(fn,{0:meta,1:witness,8:out,20:meta,21:0})},
})

export function equalBytes(left,right) {
  if(left.length!==right.length)return false
  for(let i=0;i<left.length;i+=32768)
    if(!views.equal_bytes(left.subarray(i,i+32768),right.subarray(i,i+32768)))return false
  return true
}

// The Wasm layout uses fixed-point points. Zero in an input slot means
// unspecified, so an explicit zero-width frame remains distinguishable.
const unit=2**20
function points(width) {
  return Math.max(0,Math.min(Number.MAX_SAFE_INTEGER-1,Math.round(width*unit)))
}
export function splitWidths(layout,room,compose=false) {
  return viewCall({layout},views.layout_columns,points(room),compose)
}

// Resolve each imported name once and share its decoded operation across
// every SwiftUI superclass. A nested builder always gets its own page scope.
function opFlags(op) {
  let opaque = false, tracked = false, mutates = false
  if (op === 299) {
    opaque = true
  } else if (op >= 338 && op <= 344) {
    tracked = true
  } else if (op >= 512 && op < 768) {
    const f = op - 512
    if (f === 8 || f === 9 || f === 11 || f === 13 || f === 16 || f === 20 || f === 21 || f === 22 || f === 27 || f === 70 || f === 71 || f === 80 || f === 94 || f === 95) {
      tracked = true
    } else if ((f >= 10 && f <= 17) || (f >= 23 && f <= 26) || f === 68 || f === 72) {
      opaque = true
    }
  } else if (op >= 768 && op < 1024) {
    const m = op - 768
    if (m === 22 || m === 23 || m >= 33) opaque = true
  } else if (op >= 1536 && op < 2048) {
    opaque = true
  } else if (op >= 1024 && op < 1280) {
    const r = op - 1024
    if (r === 2 || r === 3 || r === 4 || r === 5 || r === 7) opaque = true
    if (r === 7) mutates = true
  }
  return { opaque, tracked, mutates }
}
export function applyView(vm,name) {
  const cache=vm.viewOperations??=new Map()
  let entry=cache.get(name)
  if(entry===undefined) {
    const op=views.view_import(name)
    entry=op?{op,name,...opFlags(op)}:null
    if(op===128) {
      const [start,end,member]=Array.from(views.cells.subarray(2240,2243),Number)
      entry.type=name.slice(start,end)
      entry.value=name.slice(member,-5)
    }
    cache.set(name,entry)
  }
  if(!entry)return false
  if(entry.invoke) {
    entry.invoke(vm,entry.op)
    return true
  }
  if(entry.opaque)vm.noteBodyDynamic?.()
  else if(entry.tracked)vm.noteBodyTracked?.()
  if(entry.mutates)vm.bumpMutation?.()
  const scope={guest:vm,name:entry.name,type:entry.type,value:entry.value}
  try {return viewCall(scope,views.dispatch_view,entry.op)}
  finally {if('outerPage' in scope)vm.page=scope.outerPage}
}
