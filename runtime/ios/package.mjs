import { unzipSync,inflateSync } from 'fflate'
import { parse } from '@plist/parse'
import { encode } from 'fast-png'
import { readAssets } from './assets.mjs'
import { parseImage } from './image.mjs'
import { encodedResource, resourcePath } from './resources.mjs'

const MiB=1024*1024
export const maxArchive=128*MiB
export async function digest(bytes) {
  const hash=await crypto.subtle.digest('SHA-256',bytes)
  return [...new Uint8Array(hash)].map(n=>n.toString(16).padStart(2,'0')).join('')
}
function paeth(a,b,c) {
  const p=a+b-c
  const da=Math.abs(p-a),db=Math.abs(p-b),dc=Math.abs(p-c)
  return da<=db && da<=dc?a:db<=dc?b:c
}

// CgBI application icons use raw DEFLATE and premultiplied BGRA samples.
export function decodeIcon(bytes) {
  const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.length)
  if (v.getUint32(0)!==0x89504e47 || v.getUint32(4)!==0x0d0a1a0a)throw new Error('Missing PNG signature')
  let width=0,height=0,n=0,optimized=false,channels=0
  const compressed=new Uint8Array(bytes.length)
  for(let p=8;p+12<=bytes.length;) {
    const length=v.getUint32(p)
    if (p+12+length>bytes.length)throw new Error('Truncated icon')
    const tag=String.fromCharCode(...bytes.subarray(p+4,p+8))
    if (tag==='CgBI') optimized=true
    if (tag==='IHDR') {
      width=v.getUint32(p+8);height=v.getUint32(p+12)
      if(!width||!height||width>2048||height>2048)throw new Error('Invalid icon size')
      if(bytes[p+16]!==8 || bytes[p+20]) throw new Error('Unsupported icon format')
      channels=bytes[p+17]===6?4:bytes[p+17]===2?3:0
    }
    if(tag==='IDAT') {
      compressed.set(bytes.subarray(p+8,p+8+length),n)
      n+=length
    }
    p+=12+length
  }
  if (!optimized) return bytes
  if(!channels||!n)throw new Error('Invalid CgBI icon')
  const stride=width*channels
  const expected=(stride+1)*height
  const raw=inflateSync(compressed.subarray(0,n),{out:new Uint8Array(expected)})
  if(raw.length!==expected)throw new Error('Invalid icon data length')
  const pixels=new Uint8Array(stride*height)
  for(let y=0;y<height;y++) {
    const filter=raw[y*(stride+1)]
    if(filter>4)throw new Error('Unknown icon row filter')
    for(let x=0;x<stride;x++) {
      const i=y*stride+x
      const a=x>=channels?pixels[i-channels]:0
      const b=y?pixels[i-stride]:0
      const c=y&&x>=channels?pixels[i-stride-channels]:0
      const delta=filter===0?0:filter===1?a:filter===2?b:filter===3?(a+b)>>1:paeth(a,b,c)
      pixels[i]=raw[i+y+1]+delta
    }
  }
  for(let i=0;i<pixels.length;i+=channels) {
    const k=channels===4&&pixels[i+3]?255/pixels[i+3]:1
    const blue=pixels[i]
    pixels[i]=Math.min(255,Math.round(pixels[i+2]*k))
    pixels[i+1]=Math.min(255,Math.round(pixels[i+1]*k))
    pixels[i+2]=Math.min(255,Math.round(blue*k))
  }
  return encode({width,height,data:pixels,channels})
}

function read(bytes,select,limit) {
  let count=0,total=0
  const seen=new Set()
  return unzipSync(bytes,{filter:f=>{
    if(++count>15000)throw new Error('Too many entries in the IPA.')
    if(!select(f.name))return false
    if(seen.has(f.name))throw new Error('Duplicate IPA entry.')
    seen.add(f.name)
    if(!f.originalSize || (total+=f.originalSize)>limit)throw new Error('Oversized or empty IPA entry.')
    return true
  }})
}
export async function unpackIPA(bytes,codec) {
  if(bytes.length>maxArchive)throw new Error('This IPA exceeds 128 MiB.')
  const infoFiles=read(bytes,k=>/^Payload\/[^/]+\.app\/Info\.plist$/.test(k),2*MiB)
  const [key]=Object.keys(infoFiles)
  if(!key||Object.keys(infoFiles).length!==1)throw new Error('An IPA must contain one main application.')
  const info=parse(new Uint8Array(infoFiles[key]).buffer)
  const dir=key.slice(0,-'Info.plist'.length)
  const exe=info?.CFBundleExecutable,bundle=info?.CFBundleIdentifier
  if(typeof exe!=='string' || !exe.length || /[\/\\\0]/.test(exe) || typeof bundle!=='string' || !/^[\w.-]{1,255}$/.test(bundle))
    throw new Error('Invalid application metadata.')
  const files=read(bytes,k=>k===dir+exe||(codec&&k===dir+'Assets.car')||k.startsWith(dir)&&/^AppIcon[^/]*\.png$/i.test(k.slice(dir.length)),192*MiB)
  if (!files[dir+exe]) throw new Error('No main executable in this IPA.')
  // Preserve the complete signed executable, including every architecture.
  // parseImage selects the ARM64 slice and links only into a new guest image.
  const binary=new Uint8Array(files[dir+exe])
  const {libraries,imports,entry}=parseImage(binary)
  let icon
  for (const file of Object.keys(files).filter(k=>k.toLowerCase().endsWith('.png')).sort((a,b)=>files[b].length-files[a].length)) {
    try {icon=decodeIcon(files[file]);break} catch { /* try another idiom */ }
  }
  const revision=await digest(bytes)
  const executable=await digest(binary)
  const id=exe.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,40)
  const app={
    id:id||'ios-'+revision.slice(0,8),title:String(info.CFBundleDisplayName||info.CFBundleName||exe).slice(0,64),
    bundle,version:String(info.CFBundleShortVersionString||'1.0').slice(0,24),build:String(info.CFBundleVersion||'').slice(0,32),
    engine:'IPA',targets:['ios','arm64','wasm'],source:'',revision,minimum:String(info.MinimumOSVersion||''),
    hashes:{ipa:revision,executable,program:executable},entry:'0x'+entry.toString(16),
    libraries:libraries.length,imports:imports.length,
  }
  const images=await readAssets(files[dir+'Assets.car'],codec)
  // Keep optional bundle data bounded independently of icons and program
  // bytes. Skip large resources without breaking otherwise valid installs.
  let total=0
  const names=new Set()
  const data=unzipSync(bytes,{filter:f=>{
    if(!f.name.startsWith(dir)||f.name===dir+exe||!resourcePath(f.name.slice(dir.length)))return false
    if(f.originalSize>4*MiB||total+f.originalSize>16*MiB)return false
    if(names.has(f.name))throw new Error('Duplicate IPA resource.')
    names.add(f.name)
    total+=f.originalSize
    return true
  }})
  const resources=Object.fromEntries(Object.entries(data).map(([k,b])=>[k.slice(dir.length),encodedResource(b)]))
  if(Object.keys(resources).length)app.hashes.resources=await digest(new TextEncoder().encode(JSON.stringify(resources)))
  return {app,binary,icon,images,resources}
}
