import makeGuestWorker from '../runtime/wasm/guestworker.mjs'
import makeStateCodec from '../runtime/wasm/state-codec.mjs'
import { restoreSwiftData, snapshotSwiftData } from '../runtime/ios/swiftdata.mjs'

// Dispatch only names chosen by Oil. The JS guest and the queued message
// never enter the shared Wasm scratch memory.
export function workerPolicy(operations) {
  let source
  const policy=makeGuestWorker({
    read_sample(offset,at,n){
      const buffer=policy.bytes
      for(let i=0;i<n;i++)buffer[at+i]=Math.min(128,source.charCodeAt(offset+i))
    },
    perform:name=>name in operations?operations[name]():operations.guest?.()[name](),
    publish_guest:(phase,background)=>operations.publish(phase,background),
    same_sheet:(page,front)=>operations.sameSheet(page,front),
    matching_fields:(page,alert)=>operations.matchingFields(page,alert),
  })
  const sample=(value,fn)=>{const prev=source;source=value;try{return fn()}finally{source=prev}}
  policy.inspect=(kind,value)=>sample(value,()=>policy.inspect_text(kind,value.length))
  policy.inspectField=(key,value)=>sample(value,()=>policy.inspect_field(key,value.length))
  return policy
}

// These guest maps are mutated synchronously by Foundation. Map construction
// is a restore, so seed via Map.set before tracking subsequent guest writes.
const fields=['prefs','keychain','files']
export const savedFields=['preferences','keychain','files','cookies','swiftData']
const hashView=new DataView(new ArrayBuffer(8))
const hashScratch=1048576
let stateCodec
const hashText=s=>{
  const out=new Uint8Array(s.length*2+2)
  out[0]=255
  for(let i=0;i<s.length;i++){const c=s.charCodeAt(i);out[1+i*2]=c&255;out[2+i*2]=c>>>8}
  out[out.length-1]=254
  return out
}
function hashChunks(chunks) {
  const codec=stateCodec??=makeStateCodec({})
  let total=0
  for(const chunk of chunks)total+=chunk.length
  if(total<=hashScratch) {
    const data=new Uint8Array(total)
    for(let i=0,p=0;i<chunks.length;i++){data.set(chunks[i],p);p+=chunks[i].length}
    return codec.bucket_hash(data)
  }
  const raw=codec.raw,memory=raw.memory,ptr=raw.blood_alloc(total,16)>>>0,out=raw.blood_alloc(16,16)>>>0
  if(!ptr||!out){if(ptr)raw.blood_free(ptr);if(out)raw.blood_free(out);throw new RangeError('Blood bucket hash allocation failed')}
  try {
    const buffer=new Uint8Array(memory.buffer)
    for(let i=0,p=ptr;i<chunks.length;i++){buffer.set(chunks[i],p);p+=chunks[i].length}
    const written=raw.bucket_hash(ptr,total,out,16)>>>0,result=new Uint8Array(memory.buffer,out,written)
    let hash=''
    for(let i=0;i<written;i++)hash+=String.fromCharCode(result[i])
    return hash
  } finally {
    raw.blood_free(out);raw.blood_free(ptr)
  }
}
// Deterministic synchronous content hash used to skip re-encrypting buckets
// whose serialized value did not actually change (for example set same value
// or a model save with no durable mutation). The Blood state-codec hashes the
// canonical byte stream, spilling large inputs outside the module scratch.
export function bucketHash(value) {
  const chunks=[],push=chunk=>chunks.push(chunk),byte=n=>push(Uint8Array.of(n)),text=s=>push(hashText(s))
  const bytes=view=>{
    byte(250);text(String(view.byteLength));push(view);byte(249)
  }
  const walk=(v,seen,depth)=>{
    if(depth>512){text('depth');return}
    if(v===null){text('null');return}
    switch(typeof v){
      case 'undefined':text('undefined');return
      case 'boolean':text(v?'true':'false');return
      case 'string':text('str:'+v);return
      case 'number':
        hashView.setFloat64(0,Object.is(v,-0)?-0:v,true)
        push(Uint8Array.of(251,...new Uint8Array(hashView.buffer)));return
      case 'bigint':text('big:'+v.toString());return
      case 'symbol':text('sym:'+String(v.description??''));return
      case 'function':text('fn');return
    }
    if(v instanceof Date){text('date:'+v.getTime());return}
    if(v instanceof ArrayBuffer){bytes(new Uint8Array(v));return}
    if(ArrayBuffer.isView(v)){bytes(new Uint8Array(v.buffer,v.byteOffset,v.byteLength));return}
    if(seen.has(v)){text('cycle');return}
    seen.add(v)
    if(Array.isArray(v)){
      byte(252);text(String(v.length))
      for(let i=0;i<v.length;i++){
        if(!(i in v)){text('hole')}else walk(v[i],seen,depth+1)
      }
      seen.delete(v);return
    }
    if(v instanceof Map){
      byte(253);text(String(v.size))
      for(const [k,val] of v){walk(k,seen,depth+1);walk(val,seen,depth+1)}
      seen.delete(v);return
    }
    if(v instanceof Set){
      byte(247);text(String(v.size))
      for(const item of v)walk(item,seen,depth+1)
      seen.delete(v);return
    }
    byte(248)
    const keys=Object.keys(v).sort()
    text(String(keys.length))
    for(const key of keys){text(key);walk(v[key],seen,depth+1)}
    seen.delete(v)
  }
  walk(value,new Set(),0)
  return hashChunks(chunks)
}
class GuestMap extends Map {
  #owner;#policy;#index
  constructor(entries,policy,owner,index) {
    super()
    for(const [k,v] of entries??[])super.set(k,v)
    this.#policy=policy;this.#owner=owner;this.#index=index
  }
  get changed(){return this.#policy.dirty(this.#owner,this.#index)}
  mark(){this.#policy.edited(this.#owner,this.#index)}
  set(k,v){this.mark();return super.set(k,v)}
  delete(k){const r=super.delete(k);if(r)this.mark();return r}
  clear(){this.mark();super.clear()}
}

export class IOSState {
  #modelSnapshot
  #bucketHashes=new Map()
  constructor(guest,store,emit,policy=workerPolicy(),models=guest.options?.storage?.swiftData) {
    this.guest=guest;this.store=store;this.emit=emit;this.policy=policy
    this.owner=policy.bind_storage(guest.cookies.version)
    fields.forEach((field,i)=>{guest[field]=new GuestMap(guest[field],policy,this.owner,i)})
    if(models?.version===1)restoreSwiftData(guest,models)
    guest._swiftDataDidSave=()=>{policy.edited(this.owner,4);this.#modelSnapshot=undefined}
  }
  async flush() {
    const {guest,policy,owner}=this,version=guest.cookies.version,mask=policy.save_fields(owner,version)
    if(!mask)return
    const through=policy.watermark(),patch={},hashes=new Map()
    for(const [i,field] of fields.entries()) {
      if(!(mask&(1<<i)))continue
      const rows=[...guest[field]]
      if(field==='files')for(const row of rows)row.push(guest.fileDates.get(row[0])??null)
      const key=savedFields[i],hash=bucketHash(rows)
      hashes.set(key,hash)
      if(this.#bucketHashes.get(key)!==hash)patch[key]=rows
    }
    if(mask&8) {
      const cookies=guest.cookies.save(),hash=bucketHash(cookies)
      hashes.set('cookies',hash)
      if(this.#bucketHashes.get('cookies')!==hash)patch.cookies=cookies
    }
    // Retain the detached value across transient failures. Only a newer
    // durable commit invalidates it while encryption is in progress.
    if(mask&16) {
      this.#modelSnapshot??=snapshotSwiftData(guest)
      const hash=bucketHash(this.#modelSnapshot)
      hashes.set('swiftData',hash)
      if(this.#bucketHashes.get('swiftData')!==hash)patch.swiftData=this.#modelSnapshot
    }
    const keys=Object.keys(patch)
    if(!keys.length) {
      const recovered=policy.committed(owner,through,version)
      if(mask&16)this.#modelSnapshot=undefined
      if(recovered)this.emit({kind:'storage.saved'})
      return
    }
    try { await this.store.save(patch) }
    catch(e) {
      const failure=policy.write_failure(owner,typeof e?.name==='string'?e.name.slice(0,64):'')
      if(failure==='throw')throw e
      if(failure)this.emit({kind:'storage.pending',full:failure==='full'})
      return
    }
    const recovered=policy.committed(owner,through,version)
    for(const key of keys)this.#bucketHashes.set(key,hashes.get(key))
    if((mask&16)&&this.#modelSnapshot===patch.swiftData)this.#modelSnapshot=undefined
    if(recovered)this.emit({kind:'storage.saved'})
  }
}

let diagnostics
export function workerIssue(error,policy=diagnostics??=workerPolicy()) {
  const message=String(error?.message||error),syntax=error instanceof SyntaxError
  const issue=policy.issue_kind(syntax?0:policy.inspect(0,message),syntax,error instanceof DOMException)
  return {category:policy.issue_category(issue),reason:policy.issue_reason(issue)||message.slice(0,policy.issue_cap())}
}
