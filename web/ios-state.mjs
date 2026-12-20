import makeGuestWorker from '../runtime/wasm/guestworker.mjs'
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
    const through=policy.watermark(),patch={}
    for(const [i,field] of fields.entries()) {
      if(!(mask&(1<<i)))continue
      const rows=[...guest[field]]
      if(field==='files')for(const row of rows)row.push(guest.fileDates.get(row[0])??null)
      patch[savedFields[i]]=rows
    }
    if(mask&8)patch.cookies=guest.cookies.save()
    // Retain the detached value across transient failures. Only a newer
    // durable commit invalidates it while encryption is in progress.
    if(mask&16) {
      this.#modelSnapshot??=snapshotSwiftData(guest)
      patch.swiftData=this.#modelSnapshot
    }
    try { await this.store.save(patch) }
    catch(e) {
      const failure=policy.write_failure(owner,typeof e?.name==='string'?e.name.slice(0,64):'')
      if(failure==='throw')throw e
      if(failure)this.emit({kind:'storage.pending',full:failure==='full'})
      return
    }
    const recovered=policy.committed(owner,through,version)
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
