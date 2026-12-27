import { ConsoleStdout, Directory, File, PreopenDirectory, WASI, type Inode } from '@bjorn3/browser_wasi_shim'
import { digest } from '../runtime/digest.mjs'
import makeSwiftSourceCore from '../runtime/wasm/web-swiftsource-core.mjs'
import { openAppStorage, profileId } from './storage.mjs'
import type { App } from './types'

type Entries = Map<string, Inode>
type Files = Map<string, Uint8Array | Files>
const sourceCore = makeSwiftSourceCore({})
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
export async function swiftFiles(app:App, warn:()=>void, _oil?:unknown) {
  let store:Awaited<ReturnType<typeof openAppStorage>>|undefined
  let files:Entries=new Map()
  try {
    const disk=await openAppStorage(profileId(),app)
    files=restore((await disk.load(['files'])).files)
    store=disk
  } catch { warn() }
  return (resources:Entries)=>{
    const wasiArgs=String(sourceCore.wasi_argv_encode('preview')).split('\0').filter(Boolean)
    const wasiEnv=String(sourceCore.wasi_env_encode('')).split('\0').filter(Boolean)
    const data=new PreopenDirectory('/data',files),sink=()=>ConsoleStdout.lineBuffered(()=>{})
    const wasi=new WASI(wasiArgs,wasiEnv,[sink(),sink(),sink(),new PreopenDirectory('/bundle',resources),data],{debug:false})
    let dirty=false
    const abi=wasi.wasiImport
    for (const name of String(sourceCore.wasi_write_hooks()).split(',')) {
      const write=abi[name]
      abi[name]=(...args)=>{
        const status=write(...args)
        if (sourceCore.wasi_errno_success(status) && sourceCore.wasi_fd_is_preopen(args[0] as number)) dirty=true
        return status
      }
    }
    function flush() {
      if (!dirty) return
      dirty=false; files=data.dir.contents
      store?.save({files:snapshot(files)}).catch(()=>{store=undefined;warn()})
    }
    return {wasi,flush}
  }
}

export async function swiftBundle(app:App,pictures:Map<string,ImageBitmap>,signal:AbortSignal,_oil?:unknown) {
  const files=app.files??[]
  const buildError=String(sourceCore.source_build_error(app.id,files.includes('app.wasm')))
  if (buildError) throw new Error(buildError)
  const resources:Entries=new Map()
  async function read(file:string) {
    const path=String(sourceCore.bundle_path(app.id,file))
    if (!path) throw new Error(String(sourceCore.source_entry_error(app.id,file)))
    const response=await fetch(path,{signal,mode:'same-origin',redirect:'error'})
    if (!response.ok) throw new Error(String(sourceCore.source_resource_error(file)))
    const bytes=await response.arrayBuffer(),hash=app.hashes?.[file]
    if (hash) {
      const actual=await digest(bytes)
      if (sourceCore.source_reload_required(hash,actual)) {
        throw new Error(String(sourceCore.source_reload_error(hash,actual)))
      }
    }
    signal.throwIfAborted()
    return bytes
  }
  const [program]=await Promise.all([
    read('app.wasm').then(bytes=>WebAssembly.compile(bytes)),
    ...files.filter(file=>Number(sourceCore.bundle_asset_kind(file))>0).map(async file=>{
      const bytes=await read(file)
      if (Number(sourceCore.bundle_asset_kind(file))===2) {
        const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/png'}))
        if (signal.aborted) bitmap.close()
        else pictures.set(file.slice(0,-4),bitmap)
      } else resources.set(file,new File(bytes,{readonly:true}))
    }),
    document.fonts?.load('700 17px Nunito'),document.fonts?.load('500 17px Inter'),
  ])
  return {program,resources}
}
