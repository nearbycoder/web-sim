import {encode} from 'fast-png'

function decompress(engine,data,expected) {
  const scratch=engine.__heap_base.value
  const input=scratch+engine.lzfse_decode_scratch_size()
  const output=input+data.length+16
  const pages=Math.ceil((output+expected+1-engine.memory.buffer.byteLength)/65536)
  if (pages>0)engine.memory.grow(pages)
  const bytes=new Uint8Array(engine.memory.buffer)
  bytes.set(data,input)
  const size=engine.lzfse_decode_buffer_with_scratch(output,expected+1,input,data.length,scratch)
  if (size===expected)return bytes.slice(output,output+size)
}

// A limited reader for named, single-block GA8 CoreUI Deepmap2 renditions.
// Other renditions are left out instead of displaying unrelated artwork.
export async function readAssets(catalog,wasm) {
  const result=Object.create(null)
  if(!catalog || !wasm)return result
  const {instance}=await WebAssembly.instantiate(wasm)
  const data=new DataView(catalog.buffer,catalog.byteOffset,catalog.length)
  const u32=n=>data.getUint32(n,true)
  const tag=n=>String.fromCharCode(...catalog.subarray(n,n+4))
  const decoder=new TextDecoder()
  let pixels=0
  for(let p=0;p+184<=catalog.length;p+=4) {
    if(u32(p)!==0x43545349 || tag(p+24)!==' 8AG')continue
    const zero=catalog.subarray(p+40,p+168).indexOf(0)
    if(zero<0)continue
    const name=decoder.decode(catalog.subarray(p+40,p+40+zero))
    if(!/^[a-zA-Z0-9_-]{1,100}\.png$/.test(name))continue
    const w=u32(p+12),h=u32(p+16),payload=p+184+u32(p+168)
    const length=u32(p+180)
    if(w<1||h<1||w>2048||h>2048||length<48||payload+length>catalog.length)continue
    if(tag(payload)!=='MLEC'||tag(payload+32)!=='dmp2'||u32(payload+44)!==length-48)continue
    if((pixels+=w*h)>8*1024*1024)break
    const samples=decompress(instance.exports,catalog.subarray(payload+48,payload+length),w*h*2)
    if(samples) result[name.slice(0,-4)]=encode({width:w,height:h,data:samples,channels:2})
  }
  return result
}
