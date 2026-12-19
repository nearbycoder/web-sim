import { ConsoleStdout, Directory, File, PreopenDirectory, WASI, type Inode } from '@bjorn3/browser_wasi_shim'
import { digest } from '../runtime/digest.mjs'
import createLayout from '../runtime/wasm/swiftsource.mjs'
import { openAppStorage, profileId } from './storage.mjs'
import type { App } from './types'

type Entries = Map<string, Inode>
type Files = Map<string, Uint8Array | Files>
type Oil = ReturnType<typeof createLayout>
const decoder = new TextDecoder()
let fallback:Oil|undefined
const rules = () => fallback ??= createLayout(new Proxy({},{get:()=>()=>{}}))
function restore(files:Files):Entries {
  const entries:Entries=new Map()
  for (const [name,value] of files) entries.set(name,value instanceof Map ? new Directory(restore(value)) : new File(value))
  return entries
}
function snapshot(entries:Entries):Files {
  const files:Files=new Map()
  for (const [name,entry] of entries) {
    if (entry instanceof File) files.set(name,entry.data)
    if (entry instanceof Directory) files.set(name,snapshot(entry.contents))
  }
  return files
}

// A reactor has only these two virtual directories. No host paths, network
// imports, inherited environment, guest stdout forwarding or device access.
export async function swiftFiles(app:App, warn:()=>void, oil:Oil=rules()) {
  let store:Awaited<ReturnType<typeof openAppStorage>>|undefined
  let files:Entries=new Map()
  try {
    const disk=await openAppStorage(profileId(),app)
    files=restore((await disk.load(['files'])).files)
    store=disk
  } catch { warn() }
  return (resources:Entries)=>{
    const data=new PreopenDirectory('/data',files),sink=()=>ConsoleStdout.lineBuffered(()=>{})
    const wasi=new WASI(['preview'],[],[sink(),sink(),sink(),new PreopenDirectory('/bundle',resources),data],{debug:false})
    let dirty=false
    const abi=wasi.wasiImport
    for (const name of (oil.wasi_write_hooks() as string).split(',')) {
      const write=abi[name]
      abi[name]=(...args)=>{ const status=write(...args); if (oil.wasi_marks_dirty(status,args[0] as number)) dirty=true; return status }
    }
    function flush() {
      if (!dirty) return
      dirty=false; files=data.dir.contents
      store?.save({files:snapshot(files)}).catch(()=>{store=undefined;warn()})
    }
    return {wasi,flush}
  }
}

export async function swiftBundle(app:App,pictures:Map<string,ImageBitmap>,signal:AbortSignal,oil:Oil=rules()) {
  if (!oil.valid_app_id(app.id) || !app.files?.includes('app.wasm')) throw new Error('Missing Swift source build.')
  const resources:Entries=new Map(),textAt=oil.text_offset()
  async function read(file:string) {
    const length=oil.bundle_path(app.id,file)
    if (!length) throw new Error('Invalid Swift bundle entry.')
    const response=await fetch(decoder.decode(oil.bytes.subarray(textAt,textAt+length)),{signal,mode:'same-origin',redirect:'error'})
    if (!response.ok) throw new Error('Missing local Swift resource '+file)
    const bytes=await response.arrayBuffer(),hash=app.hashes?.[file]
    if (hash && await digest(bytes)!==hash) throw new Error('Swift build changed. Reload Web Sim.')
    signal.throwIfAborted()
    return bytes
  }
  const [program]=await Promise.all([
    read('app.wasm').then(bytes=>WebAssembly.compile(bytes)),
    ...app.files.filter(file=>oil.bundle_asset_kind(file)>0).map(async file=>{
      const bytes=await read(file)
      if (oil.bundle_asset_kind(file)===2) {
        const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/png'}))
        if (signal.aborted) bitmap.close()
        else pictures.set(file.slice(0,-4),bitmap)
      } else resources.set(file,new File(bytes,{readonly:true}))
    }),
    document.fonts?.load('700 17px Nunito'),document.fonts?.load('500 17px Inter'),
  ])
  return {program,resources}
}
