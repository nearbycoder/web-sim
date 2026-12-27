import { installFile, packages } from '../../web/packages'
import { library } from '../../runtime/library.mjs'
import type { App } from '../../web/types'

// Web Sim's package loader stages verified binaries in IndexedDB. The running
// VM owns its own bytes after launch, so remove only rows created by this
// preview. Serialize the brief staging period across tabs of this origin.
async function discard(app:App){
  const db=await new Promise<IDBDatabase>((resolve,reject)=>{
    const request=indexedDB.open(library.db_name(),library.db_version())
    request.onsuccess=()=>resolve(request.result)
    request.onerror=()=>reject(request.error)
  })
  try{
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction(['catalog','builds'],'readwrite')
      const catalog=tx.objectStore('catalog')
      const check=catalog.get(app.id)
      check.onsuccess=()=>{
        if(check.result?.revision!==app.revision||check.result?.bundle!==app.bundle)return
        catalog.delete(app.id)
        tx.objectStore('builds').delete(app.id)
      }
      tx.oncomplete=()=>resolve()
      tx.onabort=()=>reject(tx.error)
    })
  }finally{db.close()}
}
export async function withPackage(file:File,signal:AbortSignal,launch:(app:App)=>Promise<void>){
  await navigator.locks.request('web-sim-studio-import',{signal},async()=>{
    const previous=await packages()
    signal.throwIfAborted()
    const app=await installFile(file,previous)
    try{
      signal.throwIfAborted()
      await launch(app)
    }finally{
      if(!previous.some(a=>a.id===app.id))await discard(app)
    }
  })
}
