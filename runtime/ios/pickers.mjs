import { Readers } from './readers.mjs'
import { displayThumbnail } from './image-codecs.mjs'

// The picker transports bytes selected by this browser session. It never
// accepts a host path. Imported URLs refer only to these guest-owned objects.
const maxFiles=32,maxBytes=8*1024*1024
const types={
  item:['public.item'],data:['public.data'],text:['public.text','text/*'],image:['public.image','image/*'],
  txt:['public.plain-text','text/plain'],md:['net.daringfireball.markdown','text/markdown'],
  html:['public.html','text/html'],css:['public.css','text/css'],csv:['public.comma-separated-values-text','text/csv'],
  json:['public.json','application/json'],xml:['public.xml','application/xml'],
  png:['public.png','image/png'],jpg:['public.jpeg','image/jpeg'],gif:['com.compuserve.gif','image/gif'],
  heic:['public.heic','image/heic'],webp:['org.webmproject.webp','image/webp'],svg:['public.svg-image','image/svg+xml'],
  pdf:['com.adobe.pdf','application/pdf'],zip:['public.zip-archive','application/zip'],
  mp4:['public.mpeg-4','video/mp4'],mov:['com.apple.quicktime-movie','video/quicktime'],
  m4a:['public.mpeg-4-audio','audio/mp4'],mp3:['public.mp3','audio/mpeg'],
}
const aliases=new Map([['jpeg','jpg'],['htm','html'],['markdown','md']])
const typeInfo=(key,mime='')=>{
  const ext=aliases.get(key)||key
  if(!Object.hasOwn(types,ext))return {id:'public.data',ext:key,mime}
  const [id,type]=types[ext]
  return {id,mime:type,ext:type&&!type.endsWith('/*')?ext:undefined}
}
const conforms=(type,other)=>!!type&&!!other&&(type.id===other.id||other.id==='public.item'||
  other.id==='public.data'&&type.id!=='public.item'||other.mime?.endsWith('/*')&&type.mime?.startsWith(other.mime.slice(0,-1)))
const pickerItem='_$s015_PhotosUI_SwiftB00A10PickerItemV'
const uniformType='_$s22UniformTypeIdentifiers6UTTypeV'
const modifierProtocol='_$s7SwiftUI12ViewModifierMp'
const modifierBody='_$s7SwiftUI12ViewModifierP4body7content4BodyQzAA01_cD8_ContentVyxG_tFTq'

export class Pickers extends Readers {
  pickerSequence=0
  get activePicker() {
    return this.modifiers?.findLast(m=>m.name==='picker'&&m.level===this.sheets.length&&m.shown)
  }
  get picker() {
    const active=this.activePicker
    if(!active)return
    const {id,kind,accept,multiple,limit}=active
    return {id,kind,accept:[...accept],multiple,limit}
  }

  refresh() {
    const current=this.lastPicker&&this.activePicker
    if(current&&current.display!==this.options.display&&
        this.views.filter(v=>v.meta===current.owner).length===1)this.movingPicker=current
    return super.refresh()
  }

  advance() {
    // A split view can populate its columns over several synchronous
    // invalidations. Keep the pending request until the display settles.
    try{return super.advance()}
    finally {
      this.movingPicker=undefined
      if(this.lastPicker)this.lastPicker=this.activePicker
    }
  }

  // Optimized Swift may inline a custom ViewModifier directly into the
  // ModifiedContent passed to the next presentation modifier. Invoke its
  // body witness so its actual picker bindings and callbacks are installed.
  registerSheet(item) {
    const meta=this.x(item?5:7),ref=this.typesByAddress.get(meta)?.typeref
    if(ref?.key.startsWith('[ModifiedContent]y')&&ref.key.endsWith(']G')) {
      const type=this.descriptors.get(ref.parts.at(-1)?.ref)
      const conformance=this.conformances.get(type?.desc)?.get(modifierProtocol)
      if(conformance&&!(type.flags&0x80)&&ref.key.endsWith('['+type.name+']G'))
        this.pickerModifier(meta,type,conformance)
    }
    return super.registerSheet(item)
  }

  pickerModifier(meta,type,conformance) {
    const fields=this.fields(type)
    const indices=fields.flatMap((field,i)=>/^\[LazyState\]y(?:Say\[PickerItem\]G|\[PickerItem\]Sg)G$/.test(this.typeName(field.type).key)?[i]:[])
    if(!indices.length||!this.building)return
    const md=this.resolveType(type),wt=this.witness(conformance,md)
    const body=this.tables.get(conformance)?.requirements.get(modifierBody)
    if(!body)return
    const value=this.x(20)+this.u32(meta+36)
    // Tie each State location to this presenting view and field, never
    // another navigation destination using the same concrete Swift type.
    const slots=this.building.pickerStates??=new Map()
    for(const index of indices) {
      const stateType=this.lookup(fields[index].type),key=meta+'/'+index
      const address=value+this.u32(md+type.offsets+4*index)+this.u32(stateType+20)
      const previous=slots.get(key)
      if(this.states.has(previous))this.put(address,previous)
      const location=this.ptr(address),state=this.states.get(location)
      if(state){slots.set(key,location);state.view=this.activeView}
    }
    this.call(body,{0:this.alloc(64),1:md,2:wt,8:this.resultBuffer(),20:value,21:0})
  }

  registerPicker(name,photo) {
    const binding=this.x(1),previous=this.lastPicker,caller=this.x(30),level=this.sheets.length
    const owner=this.building?.meta,route=this.building?.route,kind=photo?'photo':'file'
    const same=previous?.shown&&previous.caller===caller&&previous.owner===owner&&previous.kind===kind
    let shown=!!(this.x(2)&1)
    // During a display change a unique sheet can move into a split column.
    // Restore only its pending Bool, using the new presenter's own callbacks.
    const moved=same&&previous===this.movingPicker&&previous.level!==level&&
      this.allocations.has(previous.model)&&previous.model===this.ptr(this.building.value)
    if(!shown&&moved) {
      const state=this.states.get(binding)
      if(state?.view===this.activeView&&state.type===this.states.get(previous.binding)?.type) {
        this.put8(state.value,1)
        shown=true
      }
    }
    if(shown){
      const model=owner&&this.sizeOf(owner)>=8?this.ptr(this.building.value):0
      const setter=this.property(binding)?.set
      const picker={name:'picker',binding,shown:true,kind,level,caller,owner,model,route,setter,display:this.options.display,
        multiple:false,limit:1,accept:[]}
      if(photo){
        const many=name.includes('maxSelectionCount')
        picker.selection=many?this.x(4):this.ptr(this.x(3)+8)
        picker.multiple=many
        picker.limit=many?(this.x(7)&1?maxFiles:Math.min(maxFiles,this.x(6)||maxFiles)):1
        picker.accept=['image/*']
      } else {
        const list=this.x(3),count=this.ptr(list+16)
        if(count>128)throw new Error('Too many file picker types')
        const stride=this.ptr(this.ptr(this.frameworkType('UTType')-8)+72)
        const allowed=Array.from({length:count},(_,i)=>this.property(this.ptr(list+32+i*stride)))
        if(!allowed.some(t=>!t?.mime))picker.accept=[...new Set(allowed.map(t=>t.mime))]
        const many=name.includes('allowsMultipleSelection')
        picker.array=many
        picker.multiple=many&&!!(this.x(4)&1)
        picker.limit=picker.multiple?maxFiles:1
        picker.callback=this.x(many?5:4)
        picker.context=this.savedContext(this.x(many?6:5))
      }
      // A computed Binding is reallocated on every render. A timer-driven
      // redraw must not replace the browser dialog and its pending selection.
      const computed=setter&&previous?.setter===setter&&previous.route===route&&previous.level===level
      const keep=same&&(previous.binding===binding||moved||computed)&&
        previous.multiple===picker.multiple&&previous.limit===picker.limit&&previous.accept.join()===picker.accept.join()
      picker.id=keep?previous.id:++this.pickerSequence
      this.modifiers.push(picker)
      this.lastPicker=picker
    }
    return this.put(this.x(8),this.ptr(this.x(20)))
  }

  pickerArray(items,type) {
    const array=this.alloc(32+8*items.length)
    this.put(array,this.frameworkType('Array<'+type+'>'),3,items.length,items.length*2+1,...items)
    return array
  }

  pickerResult(id,files=[]) {
    const picker=this.activePicker
    if(!picker||picker.id!==id)return false
    if(!Array.isArray(files)||files.length>picker.limit)throw new Error('Invalid picker selection count')
    let total=0
    const selected=files.map(file=>{
      if(!(file?.bytes instanceof Uint8Array)||(total+=file.bytes.byteLength)>maxBytes)
        throw new Error('Selected files exceed the 8 MiB limit')
      const name=String(file.name||'').split(/[\\/]/).at(-1)
      if(!name||name.length>255||/[\0-\x1f]/.test(name)||name==='.'||name==='..')throw new Error('Invalid selected filename')
      const extension=name.includes('.')?name.split('.').at(-1).toLowerCase():''
      const type=typeInfo(extension,file.type)
      if(picker.accept.length&&!picker.accept.some(a=>a.endsWith('/*')?type.mime?.startsWith(a.slice(0,-1)):a===type.mime))
        throw new Error('This file type is not accepted by the picker')
      return {name,type,bytes:new Uint8Array(file.bytes)}
    })
    this.begin()
    picker.shown=false
    this.lastPicker=undefined
    const closed=this.alloc(8)
    this.put(closed,0)
    this.setBinding(picker.binding,closed,1)
    if(selected.length===0)return true
    const result=this.alloc(32)
    if(picker.kind==='photo') {
      const refs=selected.map(file=>this.object('PickerItem',file))
      this.put(result,picker.multiple?this.pickerArray(refs,'PickerItem'):refs[0],0,0,0)
      this.setBinding(picker.selection,result,8)
    } else {
      const urls=selected.map((file,i)=>{
        const url='file:///guest/Imports/'+id+'/'+i+'/'+encodeURIComponent(file.name)
        const ref=this.object('NSURL',url)
        this.objects.get(ref).selection=file
        return ref
      })
      const item=picker.array?this.pickerArray(urls,'URL'):urls[0]
      this.put(result,item,0,0,0)
      // The array form of Result is loadable and travels in registers.
      // The resilient URL result uses indirect passing.
      this.call(picker.callback,{0:picker.array?item:result,1:0,20:picker.context,21:0})
    }
    return true
  }

  equalChange(old,next) {
    const key=this.typeAt(next.meta)?.typeref?.key
    if(key==='[PickerItem]Sg'||key==='Say[PickerItem]G')return this.ptr(old.value)===this.ptr(next.value)
    return super.equalChange(old,next)
  }

  dispatch(name) {
    if(name.startsWith('_$s7SwiftUI4ViewPAAE12fileImporter11isPresented'))return this.registerPicker(name,false)
    if(name.startsWith('_$s7SwiftUI4ViewP07_Photosb1_aB0E12photosPicker11isPresented'))return this.registerPicker(name,true)
    if(name.startsWith(uniformType)) {
      const type=name.slice(uniformType.length).match(/^\d+([a-zA-Z]+)ACvgZ$/)?.[1]
      if(type&&Object.hasOwn(types,type))return this.put(this.x(8),this.object('UTType',typeInfo(type)))
    }
    switch(name){
      case '_$s7SwiftUI5ImageV02uiC0ACSo7UIImageC_tcfC':{
        const ref=this.objects.get(this.x(0)),image=ref?.name==='UIImage'&&ref.value
        const thumbnail=image&&typeof image==='object'&&(image.thumbnail??=displayThumbnail(image))
        return this.ret(this.element('image',thumbnail?{thumbnail}:{}))
      }
      case '_$s7SwiftUI4ViewPAAE15fullScreenCover11isPresented9onDismiss7contentQrAA7BindingVySbG_yycSgqd__yctAaBRd__lF':
        this.registerSheet(false)
        return this.copy(this.x(8),this.x(20),8)
      case '_$s8PhotosUI14PHPickerFilterV6imagesACvgZ':
        return this.put(this.x(8),this.object('PHPickerFilter','image/*'))
      case pickerItem+'28EncodingDisambiguationPolicyV9automaticAEvgZ':
      case '_$s015_PhotosUI_SwiftB00A23PickerSelectionBehaviorV7defaultACvgZ':
        return this.put(this.x(8),0)
      case pickerItem+'28EncodingDisambiguationPolicyV10compatibleAEvgZ':
        return this.put(this.x(8),1)
      case pickerItem+'Ma':return this.ret(this.frameworkType('PickerItem',0,8),0)
      case uniformType+'Ma':return this.ret(this.frameworkType('UTType',0,8),0)
      case uniformType+'17filenameExtension12conformingToACSgSS_ACtcfC':{
        const ext=this.str().toLowerCase(),type=typeInfo(ext)
        const parent=this.property(this.ptr(this.x(2)))
        const valid=/^[a-z0-9]{1,32}$/.test(ext)&&(!parent||conforms(type,parent))
        this.put(this.x(8),valid?this.object('UTType',type):0)
        return this.put8(this.x(8)+8,+!valid)
      }
      case uniformType+'19_bridgeToObjectiveCSoABCyF':return this.ret(this.ptr(this.x(20)))
      case uniformType+'17preferredMIMETypeSSSgvg':
      case uniformType+'26preferredFilenameExtensionSSSgvg':{
        const type=this.property(this.ptr(this.x(20)))
        return this.ret(...this.pair(name.includes('MIME')?type?.mime:type?.ext))
      }
      case uniformType+'8conforms2toSbAC_tF':
        return this.ret(+!!conforms(this.property(this.ptr(this.x(20))),this.property(this.ptr(this.x(0)))))
      case pickerItem+'21supportedContentTypesSay22UniformTypeIdentifiers6UTTypeVGvg':{
        const file=this.property(this.ptr(this.x(20)))
        return this.ret(this.pickerArray([this.object('UTType',file.type)],'UTType'))
      }
      case pickerItem+'16loadTransferable4typexSgxm_tYaK04CoreG00G0RzlF':{
        const file=this.objects.get(this.ptr(this.x(20)))
        const data=this.typeAt(this.x(1))?.name==='Data'
        if(!data)throw new Error('Only Data is available for this picker selection')
        if(file?.name==='PickerItem')this.put(this.x(0),...this.dataPair(file.value.bytes))
        else this.put(this.x(0),0,0xf000000000000000n)
        this.reg(20,0)
        this.reg(21,0)
        this.continuation=this.ptr(this.x(22)+8)
        return
      }
      case '_$s10Foundation3URLV36startAccessingSecurityScopedResourceSbyF':
      case '_$s10Foundation3URLV35stopAccessingSecurityScopedResourceyyF':{
        const url=this.objects.get(this.ptr(this.x(20)))
        if(!url?.selection)return this.ret(0)
        const grant=name.includes('startAccessing')
        url.accessCount=Math.max(0,(url.accessCount||0)+(grant?1:-1))
        return this.ret(+grant)
      }
      case '_$s10Foundation3URLV13pathExtensionSSvg':{
        const url=this.property(this.ptr(this.x(20)))
        const file=decodeURIComponent(new URL(url).pathname.split('/').at(-1))
        return this.ret(...this.pair(file.lastIndexOf('.')>0?file.slice(file.lastIndexOf('.')+1):''))
      }
      case '_$s10Foundation4DataV10contentsOf7optionsAcA3URLVh_So20NSDataReadingOptionsVtKcfC':
      case '_$s10Foundation3URLV14resourceValues7forKeysAA011URLResourceD0VShySo16NSURLResourceKeyaG_tKF':{
        const data=name.includes('contentsOf')
        const file=this.objects.get(this.ptr(this.x(data?0:20)))?.selection
        if(file)return data?this.ret(...this.dataPair(file.bytes)):
          this.put(this.x(8),this.object('URLResourceValues',{size:file.bytes.length}))
        break
      }
    }
    return super.dispatch(name)
  }
}
