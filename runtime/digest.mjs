import makeStateCodec from './wasm/state-codec.mjs'

const scratchBytes=1048576
let codec
const instance=()=>codec??=makeStateCodec({})

// Blood state-codec computes SHA-256 synchronously. Inputs larger than the
// module's input scratch are copied into a temporary Wasm allocation instead.
export async function digest(bytes) {
  const view=ArrayBuffer.isView(bytes)?new Uint8Array(bytes.buffer,bytes.byteOffset,bytes.byteLength)
    :bytes instanceof ArrayBuffer||Object.prototype.toString.call(bytes)==='[object ArrayBuffer]'?new Uint8Array(bytes)
    :null
  if(!view)throw new TypeError('digest expects an ArrayBuffer or byte view')
  const state=instance()
  if(view.length<=scratchBytes)return state.sha256_hex(view)
  const raw=state.raw,memory=raw.memory,ptr=raw.blood_alloc(view.length,16)>>>0,out=raw.blood_alloc(64,16)>>>0
  if(!ptr||!out){if(ptr)raw.blood_free(ptr);if(out)raw.blood_free(out);throw new RangeError('Blood SHA-256 allocation failed')}
  try {
    new Uint8Array(memory.buffer,ptr,view.length).set(view)
    const written=raw.sha256_hex(ptr,view.length,out,64)>>>0,result=new Uint8Array(memory.buffer,out,written)
    let hash=''
    for(let i=0;i<written;i++)hash+=String.fromCharCode(result[i])
    return hash
  } finally {
    raw.blood_free(out);raw.blood_free(ptr)
  }
}
