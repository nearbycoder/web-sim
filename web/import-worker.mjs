import { unpackIPA } from '../runtime/ios/package.mjs'

// Parsing and asset decoding never block input on the simulator surface.
// File contents remain on the device. Only the codec is fetched.
function png(bytes) {
  if(!bytes)return
  let raw=''
  for(let i=0;i<bytes.length;i+=32768)raw+=String.fromCharCode(...bytes.subarray(i,i+32768))
  return 'data:image/png;base64,'+btoa(raw)
}
self.onmessage=async ({data:file})=>{
  try {
    const [archive,codec]=await Promise.all([file.arrayBuffer(),fetch('/lzfse.wasm').then(r=>r.arrayBuffer())])
    const {app,icon,images,binary,resources}=await unpackIPA(new Uint8Array(archive),codec)
    app.id='local-ios-'+app.revision.slice(0,32)
    app.icon=png(icon)||'/mark.svg'
    app.files=Object.keys(images)
    const assets=Object.fromEntries(Object.entries(images).map(([k,b])=>[k,png(b)]))
    postMessage({app,assets:{images:assets,resources},program:binary.buffer},[binary.buffer])
  } catch(e) {
    postMessage({error:String(e?.message||e).slice(0,256)})
  }
}
