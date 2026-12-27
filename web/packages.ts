import { checkPackage, library, samePackage, staleAPKIcon } from '../runtime/library.mjs'
import makeWebPresentationCore from '../runtime/wasm/web-presentation-core.mjs'
import type { App } from './types'

type Assets=Record<string,string>|{images:Record<string,string>,resources:Record<string,string>}
type CatalogApp=App & {apkIconVersion?:number}
export type Package={app:CatalogApp,program:ArrayBuffer,assets:Assets}
type DexResult={dex:Uint8Array|Uint8Array[],archive:ArrayBuffer,resourceConfiguration?:{key:number,mask:number},strings:Map<number,string>,
  resourceNames:Map<number,[string,string]>,resourceValues:Map<number,{type:number,data:number,string?:string,density?:number}>,
  browserReturns?:NonNullable<App['android']>['browserReturns'],
  application?:string,applicationFlags:number,processLifecycle:boolean,widgetProviders:string[],needsIssuers:boolean,
  services:{name:string,types:number}[],servicePermissions:string[],
  internet:boolean,networkSecurityConfig:boolean,verifiedBaseConfig:boolean,localHttp:number,permissions:string[]}

type IconSource=Pick<App,'id'|'bundle'|'revision'|'icon'>
const presentationCore=makeWebPresentationCore({})
const androidHeaders={[library.runtime_header()]:'android'}
const defaultIcon=library.default_icon(),pngPrefix=library.png_data_prefix()

function normalizePackageInPlace<T extends Partial<CatalogApp>>(app:T):T {
  if(!app||typeof app!=='object')return app
  const next:Partial<CatalogApp>=app
  if(typeof app.id==='string')next.id=String(presentationCore.normalize_id(app.id))
  if(typeof app.title==='string'||typeof app.id==='string')
    next.title=String(presentationCore.normalize_title(app.title??'',app.id??''))
  if(typeof app.engine==='string')next.engine=String(presentationCore.normalize_engine(app.engine))
  if(typeof app.bundle==='string')next.bundle=String(presentationCore.normalize_bundle(app.bundle))
  if(typeof app.version==='string')next.version=String(presentationCore.normalize_version(app.version))
  if(typeof app.source==='string')next.source=String(presentationCore.normalize_source(app.source))
  if(typeof app.icon==='string')next.icon=String(presentationCore.normalize_icon(app.icon))
  if(typeof app.revision==='string')next.revision=String(presentationCore.normalize_revision(app.revision))
  return next as T
}

export function normalizePackageMetadata<T extends Partial<CatalogApp>>(app:T):T {
  if(!app||typeof app!=='object')return app
  return normalizePackageInPlace({...app})
}

export function validatePackage(app:Partial<CatalogApp>):app is CatalogApp {
  return !!app&&Boolean(presentationCore.package_valid(
    app.id??'',app.title??'',app.engine??'',app.bundle??''))
}

export function packageGroup(engine:string):string {
  return String(presentationCore.package_group(engine))
}

export function matchesPackageQuery(app:Pick<App,'id'|'title'|'bundle'>,query:string):boolean {
  return Boolean(presentationCore.package_matches_query(app.title??'',app.id??'',app.bundle??'',query??''))
}

export function matchesPackageGroup(app:Pick<App,'engine'>,group:string):boolean {
  return Boolean(presentationCore.package_group_matches(app.engine??'',group??''))
}

export function supportsPackagePlatform(app:Pick<App,'engine'>,os:string):boolean {
  return Boolean(presentationCore.package_supports_platform(app.engine??'',os??''))
}

function comparePackageMetadata(a:Pick<App,'id'|'title'>,b:Pick<App,'id'|'title'>):number {
  return Number(presentationCore.compare_metadata(
    a.title??'',a.id??'',b.title??'',b.id??''))
}

export function sortPackages<T extends App>(apps:readonly T[]):T[] {
  return [...apps].sort(comparePackageMetadata)
}

export function filterPackages<T extends App>(apps:readonly T[],options:{
  query?:string,group?:string,os?:string
} = {}):T[] {
  const query=options.query??'',group=options.group??'',os=options.os??''
  return apps.filter(app=>validatePackage(app)&&
    Boolean(presentationCore.package_visible(
      app.engine??'',app.title??'',app.id??'',app.bundle??'',group,query))&&
    (!os||supportsPackagePlatform(app,os)))
}
const done=<T>(req:IDBRequest<T>)=>new Promise<T>((resolve,reject)=>{
  req.onsuccess=()=>resolve(req.result)
  req.onerror=()=>reject(req.error)
})
function open() {
  const req=indexedDB.open(library.db_name(),library.db_version())
  req.onupgradeneeded=()=>{
    for(const store of ['builds','catalog'])
      if(!req.result.objectStoreNames.contains(store))req.result.createObjectStore(store)
  }
  return done(req)
}
async function read<T>(name:string,action:(s:IDBObjectStore)=>IDBRequest<T>) {
  const db=await open()
  try {return await done(action(db.transaction(name).objectStore(name)))} finally {db.close()}
}

export const packages=():Promise<App[]>=>read<unknown[]>('catalog',s=>s.getAll()).then(rows=>{
  if(!Array.isArray(rows))return []
  for(let index=rows.length-1;index>=0;index--) {
    const row=rows[index]
    if(!row||typeof row!=='object') { rows.splice(index,1); continue }
    normalizePackageInPlace(row as CatalogApp)
    if(!validatePackage(row as Partial<CatalogApp>))rows.splice(index,1)
  }
  rows.sort((a,b)=>comparePackageMetadata(a as App,b as App))
  return rows as App[]
}).catch(()=>[])
export async function localProgram(id:string):Promise<[ArrayBuffer,Assets]> {
  const file=await read<Package>('builds',s=>s.get(id))
  if(!file?.program)throw new Error(library.package_error('reinstall'))
  return [file.program,file.assets]
}

const apkIconVersion=library.apk_icon_version()
function needsIcon(app:CatalogApp) {
  const fallback=typeof app?.icon==='string'
    ? Boolean(presentationCore.is_fallback_icon(app.icon,defaultIcon,pngPrefix))
    : !app?.icon
  return app?.local===true && staleAPKIcon(app) && fallback
}
function sameSource(app:CatalogApp,source:IconSource) {
  if(!needsIcon(app)||typeof app.id!=='string'||typeof app.bundle!=='string'||typeof app.revision!=='string')
    return false
  if(typeof app.icon==='string'&&typeof source.icon==='string')
    return Boolean(presentationCore.same_source(
      app.id,app.bundle,app.revision,app.icon,source.id,source.bundle,source.revision,source.icon))
  return app.id===source.id && app.bundle===source.bundle &&
    app.revision===source.revision && app.icon===source.icon
}

async function refreshIcon(source:IconSource) {
  const next=await decode<IconSource>(library.worker_task('APK'),{iconFor:source.id})
  if(!Boolean(presentationCore.same_identity(
    next.id??'',next.bundle??'',next.revision??'',source.id,source.bundle,source.revision)))return
  const db=await open()
  try {
    // A delete or reimport may have won while the worker was running. Read
    // and patch only the live catalog row in one transaction, never builds.
    return await new Promise<string|undefined>((resolve,reject)=>{
      const tx=db.transaction('catalog','readwrite'),store=tx.objectStore('catalog')
      const req=store.get(source.id)
      let saved:string|undefined
      tx.oncomplete=()=>resolve(saved)
      tx.onabort=()=>reject(tx.error)
      req.onsuccess=()=>{
        const current:CatalogApp=req.result
        if(!sameSource(current,source))return
        // A verified APK may have no supported artwork. Keep its old image
        // and remember the completed scan just as we would for a new import.
        saved=next.icon||current.icon||library.default_icon()
        current.icon=saved
        current.apkIconVersion=apkIconVersion
        store.put(current,current.id)
      }
    })
  } finally {db.close()}
}

// Keep catalog startup metadata-only. Decode one stale original at a time
// in the background, sharing work across concurrent readers of the same row.
const refreshing=new Map<string,{source:IconSource,pending:Promise<string|undefined>}>()
export async function refreshPackageIcons(apps:CatalogApp[],changed:(app:App,icon:string)=>void) {
  for(const app of apps) {
    if(!needsIcon(app))continue
    let job=refreshing.get(app.id)
    if(!job) {
      const {id,bundle,revision,icon}=app,source={id,bundle,revision,icon}
      // An unavailable worker, bad archive or failed write leaves this row
      // eligible to retry without blocking the rest of the catalog.
      const pending=refreshIcon(source).catch(()=>undefined).finally(()=>refreshing.delete(id))
      job={source,pending}
      refreshing.set(id,job)
    }
    const saved=await job.pending
    if(!saved || !apps.includes(app) || !sameSource(app,job.source))continue
    app.apkIconVersion=apkIconVersion
    if(saved!==app.icon) { app.icon=saved; changed(app,saved) }
  }
}

// Share the archive policy, worker and DEX verification between the persistent
// desktop library and the browser-only Studio's short-lived launch buffer.
async function decode<T>(name:string,input:unknown,transfer:Transferable[]=[],signal?:AbortSignal):Promise<T> {
  signal?.throwIfAborted()
  const worker=new Worker('/ui/import-worker.js',{name})
  let timer=0,abort:(()=>void)|undefined
  try {
    return await new Promise<T>((resolve,reject)=>{
      abort=()=>reject(signal?.reason)
      signal?.addEventListener('abort',abort,{once:true})
      timer=window.setTimeout(()=>reject(new Error(library.package_error('timeout'))),library.package_timeout())
      worker.onmessage=({data})=>data.error?reject(new Error(data.error)):resolve(data)
      worker.onerror=e=>reject(new Error(e.message||library.package_error('open')))
      worker.postMessage(input,transfer)
    })
  } finally {
    if(abort)signal?.removeEventListener('abort',abort)
    worker.terminate()
    clearTimeout(timer)
  }
}

export async function unpackFile(file:File,signal?:AbortSignal) {
  const kind=checkPackage(file.name,file.size)
  const pack=await decode<Package>(library.worker_task(kind),file,[],signal)
  normalizePackageInPlace(pack.app)
  return pack
}

export async function unpackDex(app:App,archive:ArrayBuffer,signal:AbortSignal,density:number,dark:boolean) {
  const {needsIssuers,verifiedBaseConfig,localHttp,archive:source,resourceConfiguration,strings,resourceNames,resourceValues,...program}=await decode<DexResult>(
    library.worker_task('dex'),{archive,sha256:app.hashes?.apk,density,dark},[archive],signal)
  const resources={source:new Uint8Array(source),resourceConfiguration,strings,resourceNames,resourceValues,verifiedBaseConfig,localHttp}
  return {...program,resources,needsIssuers}
}

// Only public CA metadata from the same server as the guest HTTPS client.
// An absent or incompatible provider leaves issuer enumeration unavailable.
async function publicIssuers(signal?:AbortSignal) {
  try {
    const res=await fetch(library.android_api_path('issuers'),{headers:androidHeaders,cache:'no-store',redirect:'error',signal})
    if(res.status!==200)return
    const list:unknown=await res.json()
    if(library.issuer_list_valid(Array.isArray(list),Array.isArray(list)?list.length:0) &&
       (list as unknown[]).every(x=>library.issuer_entry_valid(typeof x==='string',typeof x==='string'?x.length:0)))
      return (list as string[]).map(x=>Uint8Array.from(atob(x),c=>c.charCodeAt(0)))
  } catch {signal?.throwIfAborted()}
}

export async function apkProgram(app:App,signal:AbortSignal,density:number,dark:boolean) {
  let archive:ArrayBuffer
  if(app.local) [archive]=await localProgram(app.id)
  else {
    const res=await fetch(library.android_api_path('program').replace('%1',app.id),{headers:androidHeaders,cache:'no-store',signal})
    if(!res.ok)throw new Error(library.package_error('read_apk'))
    archive=await res.arrayBuffer()
  }
  const {needsIssuers,...program}=await unpackDex(app,archive,signal,density,dark)
  return {...program,issuers:needsIssuers?await publicIssuers(signal):undefined}
}

export async function installFile(file:File,apps:App[]) {
  const pack=await unpackFile(file)
  normalizePackageInPlace(pack.app)
  const previous=apps.find(a=>samePackage(pack.app,a))
  if(previous)return previous
  if(pack.app.engine==='APK')pack.app.apkIconVersion=apkIconVersion
  const db=await open()
  try {
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction(['catalog','builds'],'readwrite')
      tx.oncomplete=()=>resolve()
      tx.onabort=()=>reject(tx.error||new Error(library.package_error('save')))
      tx.objectStore('catalog').put(pack.app,pack.app.id)
      tx.objectStore('builds').put(pack,pack.app.id)
    })
  } finally {db.close()}
  return pack.app
}
