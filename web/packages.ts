import { checkPackage, library, samePackage } from '../runtime/library.mjs'
import type { App } from './types'

type Assets=Record<string,string>|{images:Record<string,string>,resources:Record<string,string>}
type Package={app:App,program:ArrayBuffer,assets:Assets}
type DexResult={dex:Uint8Array,archive:ArrayBuffer,resourceConfiguration?:{key:number,mask:number},strings:Map<number,string>,
  resourceNames:Map<number,[string,string]>,resourceValues:Map<number,{type:number,data:number,string?:string,density?:number}>,
  application?:string,applicationFlags:number,widgetProviders:string[],needsIssuers:boolean,
  internet:boolean,networkSecurityConfig:boolean,permissions:string[]}
const androidHeaders={[library.runtime_header()]:'android'}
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

export const packages=():Promise<App[]>=>read('catalog',s=>s.getAll()).catch(()=>[])
export async function localProgram(id:string):Promise<[ArrayBuffer,Assets]> {
  const file=await read<Package>('builds',s=>s.get(id))
  if(!file?.program)throw new Error(library.package_error('reinstall'))
  return [file.program,file.assets]
}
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
  const {needsIssuers,archive:source,resourceConfiguration,strings,resourceNames,resourceValues,...program}=await decode<DexResult>(
    library.worker_task('dex'),{archive,sha256:app.hashes?.apk,density,dark},[archive],signal)
  const resources={source:new Uint8Array(source),resourceConfiguration,strings,resourceNames,resourceValues}
  return {...program,resources,issuers:needsIssuers?await publicIssuers(signal):undefined}
}

export async function installFile(file:File,apps:App[]) {
  const kind=checkPackage(file.name,file.size),pack=await decode<Package>(library.worker_task(kind),file)
  const previous=apps.find(a=>samePackage(pack.app,a))
  if(previous)return previous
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
