import makeCatalog from './wasm/catalog.mjs'
import { oilRefs } from './oil-refs.mjs'
import makeLibrary from './wasm/library.mjs'
import { preferredDevice, assertCompatible, platformMask, supportsPlatform } from './platforms.mjs'
import { byId, deviceRules, profileIndex } from './devices.mjs'

export const library=makeLibrary()

export function staleAPKIcon(app) {
  const version=app?.apkIconVersion??0
  return app?.engine==='APK' && !app.companion && typeof app.bundle==='string' && !!app.bundle &&
    typeof app.id==='string' && app.id.length===36 && typeof app.revision==='string' && app.revision.length===64 &&
    app.hashes?.apk===app.revision && Number.isSafeInteger(version) && version>=0 &&
    library.apk_icon_source(app.id,app.revision,version)
}

export function checkPackage(path,bytes) {
  const kind=library.package_kind(path)
  const error=library.archive_error(kind,bytes)
  if(error)throw new Error(error)
  return kind
}

// A manifest may also have a plain-text source label.
export function sourceLink(source) {
  if(!source)return
  try {
    const url=new URL(source)
    if(library.source_link(url.protocol,!!(url.username||url.password)))return url.href
  } catch {}
}

// Keep storage reads and writes at the browser boundary. Missing records,
// blocked storage and legacy arrays are all valid inputs to the catalog.
const {refs,access,pin,call,value}=oilRefs()
// Bound only values sent to the device kernel's byte-string ABI. The
// catalog walks the original model and build IDs as host references.
const option = i => refs[i]?.slice(0,16) ?? ''
const catalog=makeCatalog({
  ...deviceRules,...access,
  model:i=>pin(byId.get(refs[i])),
  preferred:(app,d,store)=>pin(preferredDevice(refs[app],refs[d],refs[store])),
  compatible:(app,d)=>assertCompatible(refs[app],refs[d]),
  stored:(i,key)=>pin(refs[i].getItem(refs[key])),
  parameter:(q,key)=>pin(refs[q].get(key)),
  boot_profile:(d,panel,angle,turn,mode)=>deviceRules.boot_profile(
    profileIndex(refs[d]),option(panel),option(angle),option(turn),option(mode)),
  select_profile:(d,panel,orientation,...flags)=>pin(deviceRules.select_profile(
    profileIndex(refs[d]),refs[panel]||'',refs[orientation]||'',...flags)),
  runtime_for:(engine,alternate,ref)=>pin(library.runtime_for(refs[engine],refs[alternate]||'',ref)),
  installable:i=>library.installable(refs[i]),
  platform_group:i=>pin(library.group(platformMask(refs[i]))),
  supports:(a,os)=>supportsPlatform(refs[a],refs[os]),
  issue:i=>{throw new Error(refs[i])},
  needs_ipa_prefix:(i,web)=>library.needs_ipa_prefix(refs[i],web),
  ipa_existing:(engine,same)=>library.ipa_conflict(refs[engine],same)==='existing',
  same_install:(a,b,...flags)=>library.same_install(refs[a],refs[b],...flags),
  companion:(engine,id,bundle,digest)=>library.companion(refs[engine],refs[id],bundle,digest),
  supports_android:i=>supportsPlatform(refs[i],'android'),
  icon_path:id=>pin('/builds/'+refs[id]+'/icon.png'),
  install_action:(...args)=>pin(library.install_action(...args)),
  retire:(callback,i,leave)=>refs[callback](refs[i],leave),
  show_build:(engine,...flags)=>library.show_build(refs[engine],...flags),
  read_list:(store,key)=>{
    try {return pin(JSON.parse(refs[store].getItem(key)))} catch {return 0}
  },
  persist:(i,installed,known)=>{
    try {
      refs[i].setItem('web-sim.installed',JSON.stringify([...refs[installed].keys()]))
      refs[i].setItem('web-sim.known',JSON.stringify([...refs[known].keys()]))
    } catch {}
  },
})

export const installedCatalog=(web,ios,android)=>value(catalog.installed,web,ios,android)
export const ipaDestination=(app,builds)=>value(catalog.destination,app,builds)
export const attachCompanion=(app,builds)=>value(catalog.attach,app,builds)
export const samePackage=(a,b)=>call(catalog.same_package,a,b)
export const mergePackages=(builds,local,requested)=>value(catalog.merge,builds,local,requested)
export const rememberLibrary=(store,apps,available)=>call(catalog.remember,store,apps,available)
export const visibleBuilds=(store,available,requested)=>value(catalog.visible,store,available,requested)
export const publishPackage=(available,apps,item,front,retire)=>value(catalog.publish,available,apps,item,front,retire)

// Each operation completes synchronously. A failed selection never publishes
// a partial change to either the active app or the display profile.
export const appCatalog = {
  initialDevice:(store,query)=>value(catalog.initial_device,store,query),
  open:(store,query,info,local,device)=>value(catalog.open_catalog,store,query,info,local,device),
  select:(store,query,apps,app,device,games,active,state)=>value(catalog.select,store,query,apps,app,device,games,active,state),
  runtime:(app,device,games)=>value(catalog.runtime,app,device,games),
  install:(store,apps,available,app,device)=>value(catalog.install,store,apps,available,app,device),
  release:(builds,id)=>value(catalog.installed_release,builds,id),
}
