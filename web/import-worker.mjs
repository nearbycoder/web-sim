import { unpackIPA } from '../runtime/ios/package.mjs'
import { unpackAPK,dexProgram } from '../runtime/android/package.mjs'
import { digest } from '../runtime/digest.mjs'
import { checkPackage,library } from '../runtime/library.mjs'
import { localProgram } from './packages.ts'

// ZIP and image decoding never block device input. Archives never leave
// this browser. Only iOS assets need the additional LZFSE codec.
function png(bytes) {
  if(!bytes)return
  let raw='',step=library.png_chunk_size()
  for(let i=0;i<bytes.length;i+=step)raw+=String.fromCharCode(...bytes.subarray(i,i+step))
  return library.png_data_prefix()+btoa(raw)
}
self.onmessage=async ({data})=>{
  try {
    if('iconFor' in data) {
      // Read the original inside this worker. The shell only receives the
      // artwork and identity computed from the archive by the import path.
      const [archive]=await localProgram(data.iconFor)
      const {app:{id,bundle,revision},icon}=await unpackAPK(new Uint8Array(archive))
      return postMessage({id,bundle,revision,icon:png(icon)})
    }
    if(data.archive) {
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
      Object.assign(app,{icon:png(icon)||library.default_icon(),local:true})
      return postMessage({app,assets:{},program:archive},[archive])
    }
    const [archive,codec]=await Promise.all([data.arrayBuffer(),fetch(library.lzfse_path()).then(r=>r.arrayBuffer())])
    const {app,icon,images,binary,resources}=await unpackIPA(new Uint8Array(archive),codec,kind)
    Object.assign(app,{
      id:library.local_ios_prefix()+app.revision.slice(0,library.local_ios_length()),
      icon:png(icon)||library.default_icon(),files:Object.keys(images),
    })
    const assets=Object.fromEntries(Object.entries(images).map(([k,b])=>[k,png(b)]))
    postMessage({app,assets:{images:assets,resources},program:binary.buffer},[binary.buffer])
  } catch(e) { postMessage({error:String(e?.message||e).slice(0,library.error_limit())}) }
}
