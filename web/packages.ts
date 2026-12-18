import type { App } from './types'

type Assets=Record<string,string>|{images:Record<string,string>,resources:Record<string,string>}
type Package={app:App,program:ArrayBuffer,assets:Assets}
function open() {
  return new Promise<IDBDatabase>((resolve,reject)=>{
    const request=indexedDB.open('web-sim-packages',2)
    request.onupgradeneeded=()=>{
      const db=request.result
      if(!db.objectStoreNames.contains('builds'))db.createObjectStore('builds')
      if(!db.objectStoreNames.contains('catalog'))db.createObjectStore('catalog')
    }
    request.onsuccess=()=>resolve(request.result)
    request.onerror=()=>reject(request.error)
  })
}
async function read<T>(name:string,action:(s:IDBObjectStore)=>IDBRequest<T>) {
  const db=await open()
  try {
    return await new Promise<T>((resolve,reject)=>{
      const request=action(db.transaction(name).objectStore(name))
      request.onsuccess=()=>resolve(request.result)
      request.onerror=()=>reject(request.error)
    })
  } finally {db.close()}
}

export async function packages():Promise<App[]> {
  try {return await read('catalog',s=>s.getAll())} catch {return []}
}
export async function localProgram(id:string):Promise<[ArrayBuffer,Assets]> {
  const file=await read<Package>('builds',s=>s.get(id))
  if(!file?.program)throw new Error('Reinstall the local development IPA.')
  return [file.program,file.assets]
}
export async function installFile(file:File,apps:App[]) {
  if (!/\.ipa$/i.test(file.name))throw new Error('Select an unencrypted .ipa file for ARM64 iOS. Android requires a supported browser build.')
  if (file.size>128*1024*1024)throw new Error('This IPA exceeds 128 MiB.')
  const worker=new Worker('/ui/import-worker.js',{name:'Install IPA'})
  let timer=0
  let pack:Package
  try {
    pack=await new Promise<Package>((resolve,reject)=>{
      timer=window.setTimeout(()=>reject(new Error('Timed out reading this IPA.')),60000)
      worker.onmessage=({data})=>data.error?reject(new Error(data.error)):resolve(data)
      worker.onerror=e=>reject(new Error(e.message||'Could not open this IPA.'))
      worker.postMessage(file)
    })
  } finally {worker.terminate();clearTimeout(timer)}
  const previous=apps.find(a=>a.engine==='IPA' && a.hashes?.ipa===pack.app.hashes?.ipa && a.hashes?.program===pack.app.hashes?.program && a.hashes?.resources===pack.app.hashes?.resources)
  if(previous)return previous
  const db=await open()
  try {
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction(['catalog','builds'],'readwrite')
      tx.oncomplete=()=>resolve()
      tx.onabort=()=>reject(tx.error||new Error('Browser storage could not save this build.'))
      tx.objectStore('catalog').put(pack.app,pack.app.id)
      tx.objectStore('builds').put(pack,pack.app.id)
    })
  } finally {db.close()}
  return pack.app
}
