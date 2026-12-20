import {encode} from 'fast-png'
import {inflateSync,unzlibSync} from 'fflate'
import makeAssets from './wasm/assets.mjs'

function decompress(engine,data,expected) {
  const scratch=engine.__heap_base.value
  const input=scratch+engine.lzfse_decode_scratch_size()
  const output=input+data.length+16
  const pages=Math.ceil((output+expected+1-engine.memory.buffer.byteLength)/65536)
  if (pages>0)engine.memory.grow(pages)
  const bytes=new Uint8Array(engine.memory.buffer)
  bytes.set(data,input)
  const size=engine.lzfse_decode_buffer_with_scratch(output,expected+1,input,data.length,scratch)
  if (size===expected)return bytes.subarray(output,output+size)
}

// Each operation is synchronous once its codec is available. Keep views of
// original inputs and borrowed codec output only until that operation ends.
let source,compressed,engine,images
export const assetRules=makeAssets({
  read_input:(offset,length,dest)=>assetRules.bytes.set(source.subarray(offset,offset+length),dest),
  collect_idat:(offset,length,dest)=>{
    const chunk=source.subarray(offset,offset+length)
    if(!dest) {compressed=chunk;return}
    if(compressed.buffer===source.buffer) {
      const first=compressed
      compressed=new Uint8Array(source.length)
      compressed.set(first)
    }
    compressed.set(chunk,dest)
  },
  inflate_idat:(raw,length,dest,capacity)=>{
    const out=assetRules.bytes.subarray(dest,dest+capacity)
    return (raw?inflateSync:unzlibSync)(compressed.subarray(0,length),{out}).length
  },
  rendition:(name,count,width,height,offset,length,expected)=>{
    const samples=decompress(engine,source.subarray(offset,offset+length),expected)
    if(samples)images[String.fromCharCode(...source.subarray(name,name+count))]=
      encode({width,height,data:samples,channels:2})
  },
  reject:message=>{throw new Error(message)},
})

export function imageInput(bytes,action,...args) {
  source=bytes
  try {return action(bytes.length,...args)}
  finally {source=compressed=undefined}
}

export function pixelBuffer() {
  const width=assetRules.width(),height=assetRules.height(),channels=assetRules.channels()
  const start=assetRules.output()
  const data=assetRules.bytes.subarray(start,start+width*height*channels)
  return {width,height,channels,data}
}

export function decodeIcon(bytes) {
  return imageInput(bytes,assetRules.decode_png,true)?encode(pixelBuffer()):bytes
}

export function bundlePNG(bytes,budget) {
  const kind=imageInput(bytes,assetRules.bundle_png,budget)
  if(kind)return {pixels:assetRules.width()*assetRules.height(),bytes:kind===2?encode(pixelBuffer()):bytes}
}

export async function readAssets(catalog,wasm) {
  const result=Object.create(null)
  if(!catalog||!wasm)return result
  const loaded=await WebAssembly.instantiate(wasm)
  engine=(loaded.instance||loaded).exports
  images=result
  try {imageInput(catalog,assetRules.read_catalog)}
  finally {engine=images=undefined}
  return result
}
