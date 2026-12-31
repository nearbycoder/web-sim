import makeViews from '../wasm/views.mjs'
import { pencilCanvas } from './pencilkit.mjs'
import { createWebPage, ensureWebView, webPageInfo, webPageLoadHTML, webPageLoadRequest, webPageReload } from './webview.mjs'
import { hex } from './image.mjs'
import { calendarInput, calendarNextDay, calendarWallValue } from './calendar.mjs'
import { invokeGuestBlock, retainGuestBlock } from './services.mjs'
import { doubleBits, recordScope } from './oil.mjs'
import { swift, swiftCall } from './swift-wasm.mjs'
import makeEngineBridges from '../wasm/ios-engine-bridges.mjs'

// Pure fixed-point, color, environment and field-layout helpers from Blood.
const engine = makeEngineBridges({})

// Guest callbacks can synchronously re-enter a builder. Scope references to
// the current call and restore the previous guest even on a CPU exception.
let guest,context,markdownSpan=null
export function setMarkdownSpan(start,length) { markdownSpan=length?[start,length]:null }
const {refs,pin,host}=recordScope(()=>guest)
export function fileType(key,mime='') {
  return viewValue({key,mime},views.describe_file,typeof key==='string'&&key.length<=128&&engine.view_type_key_valid(key)?key:'')
}
export function viewCall(vm,fn,...args) {
  const previous=guest,scope=context,mark=refs.length
  guest=vm.guest??vm
  context=vm
  try {return fn(...args)}
  catch(error) {
    // A throwing body can skip the end-of-settle release in Oil.
    if((fn===views.rebuild||fn===views.settle)&&guest.adaptivePath)guest.adaptivePath=undefined
    throw error
  }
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
// Oil selects fields using compiled literals. Cache their names only, never
// guest values, so many nodes can reuse a projection in a single render.
const projections=new Map()
function fieldNames(fields) {
  let names=projections.get(fields)
  if(!names)projections.set(fields,names=engine.view_field_names(fields).split('\n'))
  return names
}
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
  hash_data:i=>views.memo_hash(refs[i]),
  store_copies:(i,first,j)=>{
    const target=refs[i],items=refs[j]
    for(let k=0;k<items.length;k++)target.set(first+k,{...items[k]})
  },
  append_all:(i,j)=>{
    const target=refs[i]
    for(const item of refs[j])target.push(item)
  },
  key_set:i=>pin(new Set(Object.keys(refs[i]))),
  other_entries:(i,excluded)=>pin(Object.entries(refs[i]).filter(([key])=>!refs[excluded].has(key))),
  contains_member:(i,j,key,id)=>!!refs[i]?.[j]?.[key]?.has(id),
  append_pairs:(i,map,sep)=>{
    const target=refs[i]
    // Match ref_item's absent handle for both null and undefined.
    for(const [key,value] of [...refs[map]])target.push((key??undefined)+sep+(value??undefined))
  },
  // Oil selects the nested fields. Only the copies have their children
  // replaced as each subsequent level is visited.
  copy_records:(i,labels,pending,fields)=>{
    const source=refs[i],result=[],keys=fieldNames(fields)
    const count=source?.length??0
    for(let j=0;j<count;j++) {
      const item=source[j]??undefined,copy={...item}
      if(labels)refs[labels].set(item,copy)
      result.push(copy)
      for(const key of keys)if(copy[key]){refs[pending].push(copy);break}
    }
    return pin(result)
  },
  append_defaults:(i,j,fields,fallback)=>{
    const result=refs[i],source=refs[j]
    for(const field of fieldNames(fields))result.push(source?.[field]||refs[fallback])
  },
  project_record:(i,fields)=>{
    const source=refs[i],result={}
    for(const field of fieldNames(fields))if(source?.[field]!==undefined)result[field]=source[field]
    return pin(result)
  },
  any_field:(i,fields)=>{
    const source=refs[i]
    for(const field of fieldNames(fields))if(source?.[field])return true
    return false
  },
  same_fields:(i,j,fields)=>{
    const a=refs[i],b=refs[j]
    for(const field of fieldNames(fields))if(a?.[field]!==b?.[field])return false
    return true
  },
  apply_pair:(i,j)=>{const [key,value]=refs[j];refs[i][key]=value},
  store_number:(i,key,v)=>refs[i].set(key,refs[v]),
  map_entries:i=>pin([...refs[i]]),
  copy_shared:i=>guest.writeClipboard(refs[i].value),
  link_origin:i=>{
    const url=URL.canParse(refs[i])?new URL(refs[i]):null
    return url&&['https:','http:'].includes(url.protocol)?pin(url.origin):0
  },
  control_effect:command=>{context.result=effects[command]()},
  real_value:(lo,hi)=>{
    float.setUint32(0,lo,true)
    float.setUint32(4,hi,true)
    return pin(float.getFloat64(0,true))
  },
  clock_milliseconds:()=>typeof guest.options?.clock==='function'?guest.options.clock():Date.now(),
  iso_date:i=>pin(new Date(refs[i]).toISOString()),
  number_input:i=>pin(Number(refs[i])),
  wall_date:i=>pin(calendarWallValue(guest,refs[i])),
  date_input:i=>pin(calendarInput(guest,refs[i])),
  next_day:i=>pin(calendarNextDay(guest,refs[i])),
  blank_input:i=>refs[i].trim()==='',
  color_ref:i=>guest.color(refs[i]),
  guest_method:(cls,selector,optional)=>{
    if(!optional)return pin(guest.method(cls,selector))
    try {return pin(guest.method(cls,selector))} catch {return 0}
  },
  guest_block:(block,count,a,b)=>invokeGuestBlock(guest,retainGuestBlock(guest,block),...[a,b].slice(0,count)),
  symbol_ref:i=>guest.symbol(refs[i]),
  preview_name:i=>{
    const raw=String(refs[i]||'')
    const path=URL.canParse(raw)?new URL(raw).pathname||raw:raw
    const segment=path.split('/').filter(Boolean).at(-1)||''
    try {return pin(decodeURIComponent(segment))} catch {return pin(segment)}
  },
  try_pointer:p=>{try{return guest.ptr(p)}catch{return 0}},
  zero_guest:(p,n)=>guest.zeroBytes(p,n),
  mapped_guest:(p,n)=>guest.mappedBytes(p,n),
  read_guest:(p,n)=>pin(guest.read(p,n)),
  write_guest:(p,i)=>guest.write(p,refs[i]),
  is_set:i=>refs[i] instanceof Set,
  try_keypath:(fn,p,path,out)=>{
    try {guest.call(fn,{0:p,1:path,8:out,21:0});return guest.ptr(out)}
    catch {return 0}
  },
  set_member:(set,i)=>refs[set].add(refs[i]),
  data_word:(i,offset,width)=>{
    const bytes=refs[i],view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
    return width===4?view.getUint32(offset,true):view.getBigUint64(offset,true)
  },
  note_key_read:i=>guest.noteStateRead(refs[i]),
  invalidate_key:(i,k)=>guest.invalidateState(i,refs[k]),
  scoped_builder:(fn,out,capture,key,i)=>{
    const prior=guest[key]
    guest[key]=refs[i]
    try {guest.call(fn,{8:out,20:capture,21:0})}
    finally {guest[key]=prior}
  },
  put_double:(i,j)=>guest.double(i,refs[j]),
  note_observation:id=>guest.noteObservationMutation(id),
  dirty_from:i=>guest.markDirtyFrom(i),
  // Keep the stack balanced even if a nested ARM64 callback throws.
  closure_registers:(fn,capture,out,indirect,stack,item)=>{
    const registers={20:capture,21:0}
    if(indirect)registers[8]=out
    if(stack)refs[stack].push(refs[item])
    try {return pin(guest.call(fn,registers))}
    finally {if(stack)refs[stack].pop()}
  },


  // Picker presentations and selected file capabilities.
  uniform_type:(i,j)=>pin(fileType(refs[i],refs[j])),
  selected_name:i=>views.file_name(refs[i].name,refs[i].name.length),
  selected_mime:(i,j)=>views.matches_mime(refs[i].type.mime||'',refs[j]),
  picker_type:name=>guest.frameworkType(name,0,8),
  picker_image:ref=>guest.pickerImage(ref),
  attachment_preview:(ref,limit)=>pin(guest.pickerThumbnail(ref,limit)),
  canvas_sync:(p,node,points)=>pencilCanvas(guest,p,refs[node],refs[points]),
  ensure_webview:p=>pin(ensureWebView(guest,p)),
  webpage_init:()=>createWebPage(guest),
  webpage_info:p=>pin(webPageInfo(guest,p)),
  webpage_load_html:(p,html,base)=>webPageLoadHTML(guest,p,refs[html],base),
  webpage_load_request:(p,req)=>webPageLoadRequest(guest,p,req),
  webpage_reload:(p,fromOrigin)=>webPageReload(guest,p,fromOrigin),
  picker_getter:start=>views.named_type(context.name.slice(start,-5),0,true),
  extension_type:parent=>{
    const ext=guest.str().toLowerCase()
    return engine.view_type_key_valid(ext)?views.named_type(ext,parent,false):0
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
    const animArg=Number(guest.reg(0))
    const animRec=animArg?guest.objects.get(animArg):null
    let durationMs=220
    if(animRec?.name==='Animation'&&typeof animRec.value?.duration==='number'&&Number.isFinite(animRec.value.duration)&&animRec.value.duration>0) {
      durationMs=Math.max(80,Math.min(1000,Math.round(animRec.value.duration*1000)))
    }
    guest._animSeq=(guest._animSeq|0)+1
    guest._pendingAnimation={seq:guest._animSeq,durationMs}
    const [value,,,,,,,,error]=guest.call(fn,{8:guest.reg(8),20:guest.reg(2),21:0})
    guest.reg(21,error)
    guest.ret(value)
  },
  animation_value:standard=>guest.object('Animation',{duration:standard?0.22:guest.double(0)}),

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
  associated_type:ref=>guest.lookup(ref),
  inspect_fields:desc=>(context.fields=guest.fields(guest.descriptors.get(desc))).length,
  field_shape:(i,picker)=>{
    const ref=guest.typeName(context.fields[i].type)
    return picker?(ref.pickerField??=views.picker_field(ref.key)):(ref.readerField??=views.reader_field(ref.key))
  },
  field_metadata:i=>guest.lookup(context.fields[i].type),
  reader_layout:()=>pin(guest.oil.layout(context.layout,false)),
  write_reader_layout:(m,o,a,v)=>{guest.put(m+16,a,0);guest.put32(m+o,...refs[v])},
  invoke_modifier:(body,content,meta,witness,result,value)=>guest.call(body,{0:content,1:meta,2:witness,8:result,20:value,21:0}),
  call_representable:(fn,self,out,a,b,c,d)=>guest.call(fn,{0:a,1:b,2:c,3:d,8:out,20:self,21:0})[0],
  edit_hosted:p=>guest.foundation.run('edit_text_view',p,context),
  focus_hosted:p=>guest.foundation.run('focus_text_view',p),
  end_hosted:p=>guest.foundation.run('end_text_editing',p),
  hosted_target:(target,selector,sender)=>guest.foundation.run('button_target',target,refs[selector],sender),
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
  fixed_points:i=>points(refs[i]),point_value:n=>pin(engine.view_point_value(n)),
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
      // A color may resolve after viewCall returns, even during heap tracing.
      const owner=guest
      const a=opacity?guest.double(0):null
      const resolve=()=>{
        owner.noteDarkRead?.()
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
  color_unit:i=>engine.view_color_unit(guest.double(i)),
  color_byte:i=>engine.view_color_byte(guest.double(i)),
  rgba:(r,g,b,limit)=>guest.color('rgba('+[r,g,b,limit?engine.view_channel_clamp(guest.double(3)):guest.double(3)].join(',')+')'),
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
  note_body_tracked:()=>guest.noteBodyTracked?.(),
  note_body_opaque:()=>guest.noteBodyDynamic?.(false),
  note_mutation:()=>guest.bumpMutation?.(),
  inline_appearance:(meta,source,single)=>guest.captureAppearances(meta,source,single),
  // Application, scene and window lifetimes.
  app_delegate:type=>{
    const ptr=guest.object(guest.objName(type),undefined,type)
    guest._appDelegate=ptr
    return ptr
  },

  // Selector results and labels on the current element.
  describe_word:(p,size,signed)=>{
    const word=size===1?BigInt(guest.byte(p)):size===2?BigInt(guest.view(p,2).getUint16(0,true)):
      size===4?BigInt(guest.u32(p)):guest.word(p)
    guest.ret(...guest.pair(String(signed?BigInt.asIntN(8*size,word):word)))
  },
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
    const outer=guest.payloadStart, elements=guest.payloadElements
    guest.payloadStart=guest.views.length
    guest.payloadElements=guest.page?.elements?.length
    try {guest.call(callback,{0:item,8:buffer,20:capture,21:0})}
    finally {guest.payloadStart=outer;guest.payloadElements=elements}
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
  env_real_result:i=>guest.double(0,refs[i]),
  env_real_bits:i=>pin(doubleBits(refs[i])),
  env_word_ref:(lo,hi)=>pin((BigInt(hi>>>0)<<32n)|BigInt(lo>>>0)),
  write_env_word:(p,i)=>{
    const v=refs[i]
    guest.put(p,typeof v==='bigint'?v:BigInt(Math.trunc(Number(v)||0)))
  },
  write_env_string:(p,i)=>guest.put(p,...guest.pair(refs[i]==null?'':String(refs[i]))),
  boolean_key:path=>pin(guest.booleanKey(path)),
  env_spelling:(address,name)=>guest.typeName(address).key===name,
  env_evaluate:(path,input,output,boolean,i)=>{
    guest.noteBodyDynamic?.()
    const key=refs[i],previous=guest.readingEnvironment
    guest.readingEnvironment=key
    try {
      guest.call(guest.symbol('_swift_getAtKeyPath'),{0:input,1:path,8:output,21:0})
      const kind=engine.view_environment_kind(key?.spelling??'',boolean?1:0)
      if(kind===1)key.fallback=!!guest.byte(output)
      else if(kind===2)key.fallback=guest.strAt(output)
      else if(kind===3)key.fallback=guest.byte(output)
      else key.fallback=guest.word(output)
    } finally {guest.readingEnvironment=previous}
  },
  env_default:(fn,meta,witness,out)=>{guest.noteBodyDynamic?.();return guest.call(fn,{0:meta,1:witness,8:out,20:meta,21:0})},
},{reentrantWsBytes:32768,reentrantExtra:()=>markdownSpan})

export function equalBytes(left,right) {
  if(left.length!==right.length)return false
  if(left.length<=8192)return views.equal_bytes(left,right)
  for(let i=0;i<left.length;i+=32768)
    if(!views.equal_bytes(left.subarray(i,i+32768),right.subarray(i,i+32768)))return false
  return true
}

// The Wasm layout uses fixed-point points. Zero in an input slot means
// unspecified, so an explicit zero-width frame remains distinguishable.
function points(width) {
  return engine.view_fixed_points(width)
}
export function splitWidths(layout,room,compose=false) {
  return viewCall({layout},views.layout_columns,points(room),compose)
}

// Resolve each imported name once and share its decoded operation across
// every SwiftUI superclass. A nested builder always gets its own page scope.
export function viewOperation(scope,fn,op) {
  try {return viewCall(scope,fn,op)}
  finally {
    if(scope.buildingRowActions)viewCall(scope,views.abort_row_actions)
    if('outerPage' in scope)scope.guest.page=scope.outerPage
  }
}
export function applyView(vm,name) {
  const cache=vm.viewOperations??=new Map()
  let entry=cache.get(name)
  if(entry===undefined) {
    const op=views.view_import(name)
    if(op) {
      const effects=views.view_effects(op)
      entry={op,name,effects,
        tracked:engine.view_effect_active(effects,1),
        dynamic:engine.view_effect_active(effects,2),
        mutation:engine.view_effect_active(effects,4)}
    } else entry=null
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
  if(entry.dynamic)vm.noteBodyDynamic?.()
  else if(entry.tracked)vm.noteBodyTracked?.()
  if(entry.mutation)vm.bumpMutation?.()
  const scope={guest:vm,name:entry.name,type:entry.type,value:entry.value}
  return viewOperation(scope,views.dispatch_view,entry.op)
}
