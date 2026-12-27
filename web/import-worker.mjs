import { unpackIPA } from '../runtime/ios/package.mjs'
import { unpackAPK,dexProgram } from '../runtime/android/package.mjs'
import { digest } from '../runtime/digest.mjs'
import { checkPackage,library } from '../runtime/library.mjs'
import { localProgram } from './packages.ts'
import makeWebWorkersCore from '../runtime/wasm/web-workers-core.mjs'

const core=makeWebWorkersCore({})

// ZIP and image decoding never block device input. Archives never leave
// this browser. Only iOS assets need the additional LZFSE codec.
function png(bytes,data) {
  if(!bytes)return
  let raw='',step=Number(core.png_chunk_size()),total=Number(core.png_chunk_count(bytes.length))
  for(let index=0;index<total;index++){
    const start=Number(core.png_chunk_start(index)),end=Number(core.png_chunk_end(index,bytes.length))
    raw+=String.fromCharCode(...bytes.subarray(start,end))
    if(data?.progress)postMessage(JSON.parse(core.progress_frame('icon',index+1,total)))
  }
  return library.png_data_prefix()+btoa(raw)
}
self.onmessage=async ({data})=>{
  try {
    const job=core.job_kind('iconFor' in data,!!data?.archive)
    if(job==='icon') {
      // Read the original inside this worker. The shell only receives the
      // artwork and identity computed from the archive by the import path.
      const [archive]=await localProgram(data.iconFor)
      const {app:{id,bundle,revision},icon}=await unpackAPK(new Uint8Array(archive))
      return postMessage({id,bundle,revision,icon:png(icon,data)})
    }
    if(job==='dex') {
      if(await digest(data.archive)!==data.sha256)throw new Error(library.package_error('changed_apk'))
      const launch={strings:new Map(),density:data.density,dark:data.dark}
      const dex=dexProgram(new Uint8Array(data.archive),launch)
      const {density,dark,...program}=launch
      const buffers=Array.isArray(dex)?dex.map(image=>image.buffer):[dex.buffer]
      return postMessage({dex,...program,archive:data.archive},[...buffers,data.archive])
    }
    const kind=checkPackage(data.name ?? library.blob_name(data.type||''),data.size)
    if(kind==='APK') {
      const archive=await data.arrayBuffer(),{app,icon}=await unpackAPK(new Uint8Array(archive))
      Object.assign(app,{icon:png(icon,data)||library.default_icon(),local:true})
      return postMessage({app,assets:{},program:archive},[archive])
    }
    const [archive,codec]=await Promise.all([data.arrayBuffer(),fetch(library.lzfse_path()).then(r=>r.arrayBuffer())])
    const {app,icon,images,binary,resources}=await unpackIPA(new Uint8Array(archive),codec,kind)
    Object.assign(app,{
      id:library.local_ios_prefix()+app.revision.slice(0,library.local_ios_length()),
      icon:png(icon,data)||library.default_icon(),files:Object.keys(images),
    })
    const assets=Object.fromEntries(Object.entries(images).map(([k,b])=>[k,png(b,data)]))
    postMessage({app,assets:{images:assets,resources},program:binary.buffer},[binary.buffer])
  } catch(e) { postMessage(JSON.parse(core.error_frame(String(e?.message||e)))) }
}
