import { parse as parsePlist } from '@plist/parse'
import { oilRefs } from '../oil-refs.mjs'
import makeIPA from '../wasm/ipa.mjs'

const encoder=new TextEncoder(),decoder=new TextDecoder('utf-8',{ignoreBOM:true})
const {refs,pin,access,value,call}=oilRefs()
export {value as ipaValue}
const decoded=(start,length)=>decoder.decode(ipaRules.bytes.subarray(start,start+length))
let selection
export const ipaRules=makeIPA({
  ...access,add:access.append,lowercase:access.lower,
  concat:(i,j)=>pin(refs[i]+refs[j]),decoded:(p,n)=>pin(decoded(p,n)),staged:i=>stageName(refs[i]),
  put_file:(map,key,data)=>{refs[map][refs[key]]=refs[data]},
  scope_mark:()=>refs.length,scope_release:i=>{refs.length=i},
  own_file:(i,key)=>Object.hasOwn(refs[i],refs[key]),
  selected_path:encode=>pin(encode?selection.entry.split('/').map(encodeURIComponent).join('/'):selection.entry),
  decoded_uri:i=>{try{return pin(decodeURIComponent(refs[i]))}catch{return 0}},
  read_entries:(reader,i,info)=>pin(refs[reader].read(refs[i],info?ipaRules.select_info:ipaRules.select_file)),
  parse_info:(reader,i)=>pin(refs[reader].parse(refs[i].buffer)),
  // A shortened view must not expose adjacent ZIP entries to plist or the worker.
  exact_bytes:i=>refs[i].byteLength===refs[i].buffer.byteLength?i:pin(new Uint8Array(refs[i])),
  inspect:(reader,i)=>pin(refs[reader].inspectImage(refs[i])),
  hex_address:i=>pin('0x'+refs[i].toString(16)),
  decode_icon:(reader,i)=>{try{return pin(refs[reader].decodeIcon(refs[i]))}catch{return 0}},
  bundle_png:(reader,i,budget)=>{try{return pin(refs[reader].bundlePNG(refs[i],budget))}catch{return 0}},
  encode_resource:i=>pin(encodedResource(refs[i])),
  reject:message=>{throw new Error(message)},
  has_resource:(start,length)=>{
    selection.entry=decoded(start,length)
    return Object.hasOwn(selection.files,selection.entry)
  },
})

// A ZIP file name can occupy the entire 64 KiB Oil argument area before
// UTF-8 conversion. Stage names directly in the larger packed workspace.
const start=ipaRules.input_start()
const input=ipaRules.bytes.subarray(start,start+ipaRules.input_limit())
export function stageName(text) {
  if(typeof text!=='string')return 0
  const {read,written}=encoder.encodeInto(text,input)
  return read===text.length?written:input.length+1
}

const fileRoot=ipaRules.file_root(),pathRoot=ipaRules.root(),limit=ipaRules.path_limit()
export function resourcePath(path) {return call(ipaRules.valid_key,path)}

export function encodedResource(bytes,width=0,newline='') {
  let value=bytes.toBase64?.()
  if(value===undefined) {
    value=''
    // Whole triples avoid padding until the final chunk.
    for(let i=0;i<bytes.length;i+=12288)value+=btoa(String.fromCharCode(...bytes.subarray(i,i+12288)))
  }
  return width?value.match(new RegExp('.{1,'+width+'}','g'))?.join(newline)??'':value
}
export function decodedResource(text) {
  return Uint8Array.fromBase64?Uint8Array.fromBase64(text):Uint8Array.from(atob(text),c=>c.charCodeAt(0))
}

const IMAGE_EXTENSIONS=new Set(['png','jpg','jpeg','gif','webp','heic','pdf','tiff','tif','bmp','svg'])
const SAFE_EXTRA_EXTENSIONS=new Set([...IMAGE_EXTENSIONS,'plist','wav','mp3','m4a','ttf','otf','html','css','js'])
const BLOCKED_SEGMENTS=new Set(['frameworks','plugins','_codesignature'])

function isSafeRelativePath(rel) {
  if(typeof rel!=='string'||!rel||rel.length>limit)return false
  if(rel.startsWith('/')||rel.includes('\\')||rel.includes('\0'))return false
  const parts=rel.split('/')
  for(const part of parts) {
    if(!part||part.startsWith('.'))return false
    const lower=part.toLowerCase()
    if(BLOCKED_SEGMENTS.has(lower)||lower.endsWith('.app')||lower.endsWith('.appex')||lower.endsWith('.framework'))return false
  }
  return true
}

function hasAllowedExtension(rel) {
  if(resourcePath(rel))return true
  const dot=rel.lastIndexOf('.'),slash=rel.lastIndexOf('/')
  if(dot<=slash||dot===rel.length-1)return false
  return SAFE_EXTRA_EXTENSIONS.has(rel.slice(dot+1).toLowerCase())
}

function localePrefixes(locale='en',localizedFirst=false) {
  const norm=String(locale||'en').replace(/_/g,'-')
  const lang=norm.split('-')[0]
  const lprojs=[]
  if(norm&&norm.length<=32)lprojs.push(norm+'.lproj/')
  if(lang&&lang!==norm&&lang.length<=32)lprojs.push(lang+'.lproj/')
  lprojs.push('Base.lproj/','en.lproj/')
  const unique=[...new Set(lprojs)]
  return localizedFirst?[...unique,'']:['',...unique]
}

function scaleOrder(scale=1) {
  if(scale>=3)return [[3,'@3x'],[2,'@2x'],[1,'']]
  if(scale>=2)return [[2,'@2x'],[3,'@3x'],[1,'']]
  return [[1,''],[2,'@2x'],[3,'@3x']]
}

function encodeEntryURL(entry) {
  return fileRoot+entry.split('/').map(encodeURIComponent).join('/')
}

// Parse Apple .strings text format (UTF-8 or UTF-16 with BOM).
export function parseStringsTable(bytes) {
  const table=new Map()
  if(!bytes||!bytes.length)return table
  let text
  if(bytes.length>=2&&bytes[0]===0xff&&bytes[1]===0xfe) {
    text=new TextDecoder('utf-16le').decode(bytes.subarray(2))
  } else if(bytes.length>=2&&bytes[0]===0xfe&&bytes[1]===0xff) {
    text=new TextDecoder('utf-16be').decode(bytes.subarray(2))
  } else {
    text=decoder.decode(bytes)
  }
  const unescape=s=>s.replace(/\\(?:([\\"nrt])|U([0-9a-fA-F]{4}))/g,(_,ch,hex)=>{
    if(hex)return String.fromCharCode(parseInt(hex,16))
    return ch==='n'?'\n':ch==='r'?'\r':ch==='t'?'\t':ch
  })
  let i=0,n=text.length
  const skipWS=()=>{
    while(i<n) {
      if(/\s/.test(text[i])){i++;continue}
      if(text[i]==='/'&&text[i+1]==='/'){i+=2;while(i<n&&text[i]!=='\n')i++;continue}
      if(text[i]==='/'&&text[i+1]==='*'){
        i+=2
        while(i+1<n&&!(text[i]==='*'&&text[i+1]==='/'))i++
        i=Math.min(n,i+2)
        continue
      }
      break
    }
  }
  const readToken=()=>{
    skipWS()
    if(i>=n)return null
    if(text[i]==='"') {
      i++
      let raw=''
      while(i<n&&text[i]!=='"') {
        if(text[i]==='\\'&&i+1<n){raw+=text[i]+text[i+1];i+=2}
        else raw+=text[i++]
      }
      if(text[i]==='"')i++
      return unescape(raw)
    }
    let bare=''
    while(i<n&&!/[\s=;]/.test(text[i]))bare+=text[i++]
    return bare||null
  }
  while(i<n) {
    const key=readToken()
    if(key===null)break
    skipWS()
    if(text[i]!=='='){while(i<n&&text[i]!==';')i++;if(text[i]===';')i++;continue}
    i++
    const val=readToken()
    skipWS()
    if(text[i]===';')i++
    if(val!==null)table.set(key,val)
  }
  return table
}

export class BundleResources {
  constructor(files={}) {
    this.files=files
    this._stringsCache=new Map()
    this._imageBytes=new Map()
  }
  resource(name,ext,folder='',locale='en',scale=1) {
    if(typeof name!=='string'||!name)return
    const extStr=typeof ext==='string'?ext:''
    const folderStr=typeof folder==='string'?folder:''
    if(!extStr && /\.png$/i.test(name))return this.resource(name.slice(0,-4),name.slice(-3),folderStr,locale,scale)
    const lowerExt=extStr.toLowerCase()
    const isImage=IMAGE_EXTENSIONS.has(lowerExt)
    const explicitScale=/@([123])x$/i.exec(name)

    // For image resources (or scale > 1 image lookups), check @3x/@2x/1x variants with .lproj fallback.
    if(isImage||(!extStr&&scale>=1)) {
      const basePath=folderStr?folderStr+'/'+name:name
      const prefixes=localePrefixes(locale,false)
      const variants=isImage&&!explicitScale?scaleOrder(scale):[[Number(explicitScale?.[1]??1),'']]
      for(const prefix of prefixes) {
        for(const [matchedScale,suffix] of variants) {
          const candidate=prefix+basePath+suffix+(extStr?'.'+extStr:'')
          if(isSafeRelativePath(candidate)&&hasAllowedExtension(candidate)&&Object.hasOwn(this.files,candidate)) {
            const file={path:pathRoot+candidate,url:encodeEntryURL(candidate),scale:matchedScale}
            if(lowerExt==='png')file.bundleTexture=candidate
            return file
          }
        }
      }
      if(!extStr) {
        // Also try implicit .png / .jpg if caller omitted extension on an image lookup
        for(const implicitExt of ['png','jpg','jpeg']) {
          const hit=this.resource(name,implicitExt,folderStr,locale,scale)
          if(hit)return hit
        }
      }
    }

    // Primary Oil lookup (preserves exact validation & semantics for data resources)
    const language=String(locale||'en').slice(0,limit+1)
    const prior=selection
    selection={files:this.files}
    let found
    try {found=value((...args)=>ipaRules.find_resource(...args,language),name,extStr,folderStr)}
    finally {selection=prior}
    if(found)return found

    // Extended .lproj fallback (full locale tag like zh-Hans.lproj, plus en.lproj fallback)
    const basePath=folderStr?folderStr+'/'+name:name
    const rel=extStr?basePath+'.'+extStr:basePath
    if(!isSafeRelativePath(rel)||!hasAllowedExtension(rel))return
    for(const prefix of localePrefixes(locale,false)) {
      const candidate=prefix+rel
      if(isSafeRelativePath(candidate)&&Object.hasOwn(this.files,candidate)) {
        return {path:pathRoot+candidate,url:encodeEntryURL(candidate),scale:1}
      }
    }
  }
  localizedString(key,fallbackValue='',table='Localizable',locale='en') {
    if(typeof key!=='string')return ''
    const tableName=(typeof table==='string'&&table)?table:'Localizable'
    const fileName=tableName.endsWith('.strings')?tableName:tableName+'.strings'
    for(const prefix of localePrefixes(locale,true)) {
      const candidate=prefix+fileName
      if(!isSafeRelativePath(candidate)||!Object.hasOwn(this.files,candidate))continue
      let parsed=this._stringsCache.get(candidate)
      if(!parsed) {
        parsed=parseStringsTable(decodedResource(this.files[candidate]))
        this._stringsCache.set(candidate,parsed)
      }
      if(parsed.has(key))return parsed.get(key)
    }
    return (typeof fallbackValue==='string'&&fallbackValue.length>0)?fallbackValue:key
  }
  localizations() {
    const langs=new Set()
    for(const key of Object.keys(this.files)) {
      const m=/^([^/]+)\.lproj\//.exec(key)
      if(m)langs.add(m[1])
    }
    return [...langs]
  }
  contains(path) {return typeof path==='string'&&!!ipaRules.root_length(path.slice(0,fileRoot.length))}
  key(path) {
    const oilKey=value(ipaRules.resource_key,this.files,path)
    if(oilKey)return oilKey
    if(typeof path!=='string')return
    let rel
    if(path.startsWith(fileRoot)) {
      try {rel=decodeURIComponent(path.slice(fileRoot.length))}
      catch {return}
    } else if(path.startsWith(pathRoot)) {
      rel=path.slice(pathRoot.length)
    } else return
    if(isSafeRelativePath(rel)&&hasAllowedExtension(rel)&&Object.hasOwn(this.files,rel))return rel
  }
  read(path) {
    const key=this.key(path)
    if(!key)return
    return decodedResource(this.files[key])
  }
  // Named images are immutable and can share their encoded bytes. Keep
  // ordinary NSData reads separate, including reads of the same file.
  imageBytes(path) {
    const key=this.key(path)
    if(!key)return
    if(!this._imageBytes.has(key))this._imageBytes.set(key,decodedResource(this.files[key]))
    return this._imageBytes.get(key)
  }
  _bundleRelDir(path) {
    if(typeof path!=='string'||!path)return null
    let rel
    if(path.startsWith('file:///app')) {
      try {rel=decodeURIComponent(path.slice('file:///app'.length))}
      catch {return null}
    } else if(path==='/app'||path.startsWith('/app/')) {
      rel=path.slice('/app'.length)
    } else return null
    rel=rel.replace(/^\/+|\/+$/g,'')
    return rel
  }
  hasDirectory(path) {
    const rel=this._bundleRelDir(path)
    if(rel===null)return false
    if(rel==='')return true
    const prefix=rel+'/'
    for(const key of Object.keys(this.files)) {
      if(key.startsWith(prefix))return true
    }
    return false
  }
  listDirectory(path,asURL=false,skipHidden=false) {
    const rel=this._bundleRelDir(path)
    if(rel===null)return null
    const prefix=rel?rel+'/':''
    let exists=rel===''
    const seen=new Set()
    const out=[]
    for(const key of Object.keys(this.files)) {
      if(prefix&&!key.startsWith(prefix))continue
      exists=true
      const rest=key.slice(prefix.length)
      if(!rest)continue
      const slash=rest.indexOf('/')
      const name=slash<0?rest:rest.slice(0,slash)
      if(!name||(skipHidden&&name.startsWith('.')))continue
      if(seen.has(name))continue
      seen.add(name)
      const full=prefix+name+(slash>=0?'/':'')
      out.push(asURL?encodeEntryURL(full):name)
    }
    return exists?out:null
  }
  subBundleResource(subdir,name,ext='',folder='',locale='en',scale=1) {
    if(typeof subdir!=='string'||!subdir||typeof name!=='string'||!name)return
    if(name.includes('..')||name.includes('\0')||name.startsWith('/'))return
    const extStr=typeof ext==='string'?ext:''
    const folderStr=typeof folder==='string'?folder:''
    if(extStr.includes('/')||extStr.includes('\0')||folderStr.includes('..')||folderStr.includes('\0'))return
    const cleanSub=subdir.replace(/^\/+|\/+$/g,'')
    const cleanFolder=folderStr.replace(/^\/+|\/+$/g,'')
    const baseSub=cleanFolder?cleanSub+'/'+cleanFolder:cleanSub
    // Try standard resource lookup first when subdir is a regular directory.
    const std=this.resource(name,extStr,baseSub,locale,scale)
    if(std)return std
    // Also allow direct lookup inside sub-bundle directories (e.g. Frameworks/*.framework, *.bundle).
    const lowerExt=extStr.toLowerCase()
    const isImage=IMAGE_EXTENSIONS.has(lowerExt)
    const explicitScale=/@([123])x$/i.exec(name)
    const variants=isImage&&!explicitScale?scaleOrder(scale):[[Number(explicitScale?.[1]??1),'']]
    const relBase=cleanFolder?cleanFolder+'/'+name:name
    for(const prefix of localePrefixes(locale,false)) {
      for(const [matchedScale,suffix] of variants) {
        const candidate=cleanSub+'/'+prefix+relBase+suffix+(extStr?'.'+extStr:'')
        if(Object.hasOwn(this.files,candidate)) {
          return {path:pathRoot+candidate,url:encodeEntryURL(candidate),scale:matchedScale}
        }
      }
    }
  }
}

function normalizeBundlePath(raw) {
  if(typeof raw!=='string'||!raw||raw.includes('\0'))return null
  let p=raw
  if(p.startsWith('file://')) {
    try {p=decodeURIComponent(p.slice(7))}
    catch {return null}
  }
  p=p.replace(/\/{2,}/g,'/')
  if(p.length>1)p=p.replace(/\/+$/,'')
  return p||null
}

function toBundleFileURL(path,trailingSlash=true) {
  const encoded=path.split('/').map((seg,i)=>i===0&&seg===''?'':encodeURIComponent(seg)).join('/')
  const url='file://'+encoded
  return trailingSlash&&!url.endsWith('/')?url+'/':url
}

function bundleNameFromPath(path) {
  const base=path.split('/').filter(Boolean).pop()||'Bundle'
  return base.replace(/\.(framework|bundle|app|appex)$/i,'')||base
}

function readSubBundleInfo(g,normPath,subdir) {
  let bytes=null
  if(subdir&&g.bundleResources?.files) {
    const key=subdir+'/Info.plist'
    if(Object.hasOwn(g.bundleResources.files,key)) {
      try {bytes=decodedResource(g.bundleResources.files[key])} catch {}
    }
  }
  if(!bytes&&g.files) {
    const candidates=[normPath+'/Info.plist',toBundleFileURL(normPath+'/Info.plist',false)]
    for(const c of candidates) {
      const hit=g.files.get(c)
      if(hit instanceof Uint8Array){bytes=hit;break}
    }
  }
  let parsed=null
  if(bytes&&bytes.length) {
    try {
      const text=decoder.decode(bytes)
      if(text.trimStart().startsWith('{'))parsed=JSON.parse(text)
      else parsed=parsePlist(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength))
    } catch {}
  }
  const name=bundleNameFromPath(normPath)
  const lower=normPath.toLowerCase()
  const pkgType=lower.endsWith('.framework')?'FMWK':(lower.endsWith('.app')?'APPL':'BNDL')
  const mainId=g.bundleInfo?.CFBundleIdentifier||g.options?.bundle||g.options?.app?.bundle||'local.app'
  const info=(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))?{...parsed}:{}
  if(!info.CFBundleName)info.CFBundleName=name
  if(!info.CFBundleExecutable)info.CFBundleExecutable=name
  if(!info.CFBundlePackageType)info.CFBundlePackageType=pkgType
  if(!info.CFBundleIdentifier)info.CFBundleIdentifier=`${mainId}.${name}`
  return info
}

function createSubBundleState(g,normPath) {
  const subdir=normPath.startsWith('/app/')?normPath.slice(5):null
  const infoDictionary=readSubBundleInfo(g,normPath,subdir)
  return {
    bundlePath:normPath,
    resourcePath:normPath,
    bundleURL:toBundleFileURL(normPath,true),
    subdir,
    loaded:false,
    infoDictionary,
  }
}

function resolveVfsSubBundleResource(g,bundlePath,resName,ext,folder,locale) {
  if(!g.files||typeof resName!=='string'||!resName)return null
  if(resName.includes('..')||resName.includes('\0')||resName.startsWith('/'))return null
  const extStr=typeof ext==='string'?ext:''
  const folderStr=typeof folder==='string'?folder:''
  if(extStr.includes('/')||extStr.includes('\0')||folderStr.includes('..')||folderStr.includes('\0'))return null
  const cleanFolder=folderStr.replace(/^\/+|\/+$/g,'')
  const rel=cleanFolder?cleanFolder+'/'+resName:resName
  const fileRel=extStr?rel+'.'+extStr:rel
  for(const prefix of localePrefixes(locale,false)) {
    const fullPath=bundlePath+'/'+prefix+fileRel
    const fullURL=toBundleFileURL(fullPath,false)
    if(g.files.has(fullPath)||g.files.has(fullURL)) {
      return {path:fullPath,url:fullURL,scale:1}
    }
  }
  return null
}

function boxFoundationValue(g,val) {
  if(val===undefined||val===null)return 0
  if(typeof val==='string')return g.object('NSString',val)
  if(val instanceof Uint8Array)return g.object('NSData',new Uint8Array(val))
  if(Array.isArray(val))return g.object('NSArray',val)
  if(typeof val==='object')return g.object('NSDictionary',val)
  return g.object('NSNumber',val)
}

function isSubBundleState(val) {
  return !!(val&&typeof val==='object'&&typeof val.bundlePath==='string')
}

export function bundleMessage(g,obj,name,selector) {
  if(name!=='NSBundle')return false
  const scale=g.options.scale||g.options.display?.scale||1
  const locale=g.options.locale||'en'
  const rec=g.objects.get(obj)
  const state=rec?.value
  const isSub=isSubBundleState(state)
  switch(selector) {
    case 'bundleWithPath:':
    case 'bundleWithURL:': {
      const raw=g.objects.get(g.x(2))?.value
      const normPath=normalizeBundlePath(raw)
      if(!normPath){g.ret(0);return true}
      if(normPath==='/app'){g.ret(g.sharedObject('NSBundle'));return true}
      g._bundles??=new Map()
      if(g._bundles.has(normPath)){g.ret(g._bundles.get(normPath));return true}
      const ptr=g.object('NSBundle',createSubBundleState(g,normPath))
      g._bundles.set(normPath,ptr)
      g.ret(ptr)
      return true
    }
    case 'initWithPath:':
    case 'initWithURL:': {
      const raw=g.objects.get(g.x(2))?.value
      const normPath=normalizeBundlePath(raw)
      if(!normPath){g.ret(0);return true}
      if(normPath==='/app'){g.ret(g.sharedObject('NSBundle'));return true}
      g._bundles??=new Map()
      if(g._bundles.has(normPath)){g.ret(g._bundles.get(normPath));return true}
      const created=createSubBundleState(g,normPath)
      if(rec)rec.value=created
      g._bundles.set(normPath,obj)
      g.ret(obj)
      return true
    }
    case 'load': {
      if(isSub)state.loaded=true
      g.ret(1)
      return true
    }
    case 'loadAndReturnError:': {
      if(isSub)state.loaded=true
      const errPtr=g.x(2)
      if(errPtr)g.put(errPtr,0)
      g.ret(1)
      return true
    }
    case 'unload': {
      if(isSub)state.loaded=false
      g.ret(1)
      return true
    }
    case 'isLoaded': {
      g.ret(isSub?(state.loaded?1:0):1)
      return true
    }
    case 'infoDictionary': {
      const info=isSub?{...state.infoDictionary}:{...(g.bundleInfo||{})}
      g.ret(g.object('NSDictionary',info))
      return true
    }
    case 'objectForInfoDictionaryKey:': {
      const key=g.objects.get(g.x(2))?.value
      const info=isSub?state.infoDictionary:(g.bundleInfo||{})
      const val=(typeof key==='string'&&Object.hasOwn(info,key))?info[key]:undefined
      g.ret(boxFoundationValue(g,val))
      return true
    }
    case 'bundleIdentifier': {
      const info=isSub?state.infoDictionary:(g.bundleInfo||{})
      const id=info?.CFBundleIdentifier
      g.ret(typeof id==='string'&&id?g.object('NSString',id):0)
      return true
    }
    case 'pathForResource:ofType:':
    case 'pathForResource:ofType:inDirectory:':
    case 'URLForResource:withExtension:':
    case 'URLForResource:withExtension:subdirectory:': {
      const resName=g.objects.get(g.x(2))?.value
      const ext=g.objects.get(g.x(3))?.value??''
      const folder=(selector.endsWith('inDirectory:')||selector.endsWith('subdirectory:'))?(g.objects.get(g.x(4))?.value??''):''
      let file
      if(isSub) {
        if(state.subdir)file=g.bundleResources?.subBundleResource(state.subdir,resName,ext,folder,locale,scale)
        if(!file)file=resolveVfsSubBundleResource(g,state.bundlePath,resName,ext,folder,locale)
      } else {
        file=g.bundleResources?.resource(resName,ext,folder,locale,scale)
      }
      if(!file){g.ret(0);return true}
      if(selector.startsWith('URL'))g.ret(g.object('NSURL',file.url))
      else g.ret(g.object('NSString',file.path))
      return true
    }
    case 'localizedStringForKey:value:table:': {
      const key=g.objects.get(g.x(2))?.value
      const fallback=g.objects.get(g.x(3))?.value??''
      const table=g.objects.get(g.x(4))?.value??'Localizable'
      const resolved=g.bundleResources?g.bundleResources.localizedString(key,fallback,table,locale):(fallback||key||'')
      g.ret(g.object('NSString',resolved))
      return true
    }
    case 'bundlePath':
    case 'resourcePath':
      g.ret(g.object('NSString',isSub?state.bundlePath:'/app'))
      return true
    case 'bundleURL':
    case 'resourceURL':
      g.ret(g.object('NSURL',isSub?state.bundleURL:'file:///app/'))
      return true
    case 'executablePath': {
      const base=isSub?state.bundlePath:'/app'
      const info=isSub?state.infoDictionary:(g.bundleInfo||{})
      const execName=info?.CFBundleExecutable||info?.CFBundleName||'App'
      g.ret(g.object('NSString',base+'/'+execName))
      return true
    }
    case 'executableURL': {
      const base=isSub?state.bundlePath:'/app'
      const info=isSub?state.infoDictionary:(g.bundleInfo||{})
      const execName=info?.CFBundleExecutable||info?.CFBundleName||'App'
      g.ret(g.object('NSURL',toBundleFileURL(base+'/'+execName,false)))
      return true
    }
    case 'privateFrameworksPath':
    case 'sharedFrameworksPath':
      g.ret(g.object('NSString',(isSub?state.bundlePath:'/app')+'/Frameworks'))
      return true
    case 'builtInPlugInsPath':
      g.ret(g.object('NSString',(isSub?state.bundlePath:'/app')+'/PlugIns'))
      return true
    case 'localizations':
      g.ret(g.object('NSArray',g.bundleResources?.localizations()||[]))
      return true
    case 'preferredLocalizations': {
      const available=g.bundleResources?.localizations()||[]
      const norm=String(locale).replace(/_/g,'-'),lang=norm.split('-')[0]
      const matched=available.filter(l=>l===norm||l===lang||l==='Base'||l==='en')
      g.ret(g.object('NSArray',matched.length?matched:(available.length?[available[0]]:['en'])))
      return true
    }
    case 'bundleForClass:':
      g.ret(g.sharedObject('NSBundle'))
      return true
    case 'bundleWithIdentifier:': {
      const id=g.objects.get(g.x(2))?.value
      const own=g.bundleInfo?.CFBundleIdentifier||g.options.bundle||g.options.app?.bundle
      if(id&&id===own){g.ret(g.sharedObject('NSBundle'));return true}
      if(id&&g._bundles) {
        for(const ptr of g._bundles.values()) {
          if(g.objects.get(ptr)?.value?.infoDictionary?.CFBundleIdentifier===id) {
            g.ret(ptr);return true
          }
        }
      }
      g.ret(0)
      return true
    }
    case 'allBundles': {
      const list=[g.sharedObject('NSBundle')]
      if(g._bundles) {
        for(const [p,ptr] of g._bundles) {
          if(!p.toLowerCase().endsWith('.framework'))list.push(ptr)
        }
      }
      g.ret(g.object('NSArray',list))
      return true
    }
    case 'allFrameworks': {
      const list=[]
      if(g._bundles) {
        for(const [p,ptr] of g._bundles) {
          if(p.toLowerCase().endsWith('.framework'))list.push(ptr)
        }
      }
      g.ret(g.object('NSArray',list))
      return true
    }
    case 'principalClass': {
      const info=isSub?state.infoDictionary:(g.bundleInfo||{})
      const clsName=info?.NSPrincipalClass||(isSub&&state.bundlePath.toLowerCase().endsWith('.framework')?info?.CFBundleExecutable:null)
      const symName=clsName?'_OBJC_CLASS_$_'+clsName:null
      const hit=symName&&g.symbols?.has(symName)?g.symbols.get(symName):0
      g.ret(hit)
      return true
    }
    default:
      return false
  }
}
