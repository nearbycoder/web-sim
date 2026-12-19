import { swift, swiftCall, swiftValue, applyIntrinsic, short } from './swift-wasm.mjs'
import { Arm64 } from './cpu.mjs'
import { resolveTypeReference } from './tuples.mjs'
import { hex } from './image.mjs'

// Swift's value witness tables describe how ARM64 code lays out, copies and
// destroys values. Platform types here have a browser-side representation.
// Guest-defined types use their own completion functions and field offsets.
export class Swift extends Arm64 {
  constructor(uc,bytes,opts) {
    super(uc,bytes,opts)
    swiftCall({guest:this},swift.prepare_swift)
    this.index()
  }
  info(kind,data) {
    const event={kind,...data}
    this.events.push(event)
    if (this.events.length>256) this.events.shift()
    this.options.event?.(event)
  }
  index() {swiftCall(this,swift.index_swift)}
  fields(t) {
    const p=t?.fields||0
    const sec=this.staticFields
    const inSec=sec&&p>=sec.start&&p<sec.end
    if(inSec) {
      const hit=sec.items.get(p)
      if(hit)return hit
    }
    if(!p)return []
    const count=this.u32(p+12),stride=this.u32(p+8)>>>16
    const out=[]
    if(count<=2048&&stride>=12) {
      for(let i=0;i<count;i++) {
        const f=p+16+i*stride
        out.push({name:this.string(this.rel(f+8,false)),type:this.rel(f+4,false)})
      }
    }
    if(inSec)sec.items.set(p,out)
    return out
  }
  makeVWT(size,v=0,alignment=0,extra=0) {
    return swiftCall(this,swift.make_witness,size,v,alignment,extra)
  }
  frameworkType(key,addr=0,size) {
    if (!addr && this.metadata.has(key)) return this.metadata.get(key)
    const name=key.split(/[<:[ ]/)[0]
    return swiftCall({guest:this,key,name},swift.framework_metadata,name,addr,key.endsWith('t>'),size!==undefined,size??0)
  }
  describe(p) {
    return this.typesByAddress.get(p)?.key || this.names.get(p) || this.descriptors.get(p)?.name || hex(p)
  }
  sizeOf(type) {
    const size=this.typesByAddress.get(type)?.size
    return size===undefined?swiftCall(this,swift.unresolved_size,type):size
  }
  singleton(desc) {return swiftCall(this,swift.resolve_singleton,desc)}
  resolveType(type) {
    return type.meta||swiftCall({guest:this,type},swift.resolve_descriptor_type)
  }
  // Symbolic references in the __swift5_typeref section are signed, relative
  // to the byte after the control code. 0x02 points through a dyld slot.
  typeName(p,n) {
    if(!p)return {key:'()',parts:[]}
    const limit=n??4096
    if(limit>65536||limit<0)throw new Error('Invalid Swift typeref length '+limit)
    const terminated=n==null
    const sec=this.staticTypeNames
    const inSec=sec&&p>=sec.start&&p<sec.end
    const cacheKey=p*131072+(terminated?65537:limit)
    if(inSec) {
      const hit=sec.items.get(cacheKey)
      if(hit)return hit
    }
    const maxLen=inSec?Math.min(limit,sec.end-p):limit
    const slice=this.immutableSlice?.(p,maxLen)
    if(!slice)return swiftValue(this,swift.type_spelling,p,limit,terminated)
    const parts=[]
    let out='',runStart=0,i=0
    while(i<slice.length) {
      const c=slice[i]
      if(c===0)break
      if(c<=31) {
        if(i>runStart) {
          for(let j=runStart;j<i;j++)out+=String.fromCharCode(slice[j])
        }
        const raw=i+5<=slice.length?(slice[i+1]|(slice[i+2]<<8)|(slice[i+3]<<16)|(slice[i+4]<<24)):0
        const pointer=i+5<=slice.length?(raw===0?0:p+i+1+raw):this.rel(p+i+1,false)
        const ref=(c<=12&&(c&1)===0)?this.ptr(pointer):pointer
        const sym=this.names.get(ref)
        const name=sym?short(sym):(this.descriptors.get(ref)?.name||hex(ref))
        out+='['+name+']'
        parts.push({ref,name,c})
        i+=5
        runStart=i
      } else {
        i++
      }
    }
    if(i>runStart) {
      for(let j=runStart;j<i;j++)out+=String.fromCharCode(slice[j])
    }
    const result={key:out,parts}
    if(inSec&&sec.items.size<16384&&p+i<=sec.end)sec.items.set(cacheKey,result)
    return result
  }
  genericWrapper(type,argument,key) {
    return swiftCall({guest:this,type,argument,key},swift.generic_wrapper)||undefined
  }
  lookup(p,n) {return resolveTypeReference(this,p,n)}
  witness(desc,meta) {
    return swiftCall(this,swift.conformance_table,desc,meta)
  }
  runTask(task) {
    if(task.status)return
    this.bumpMutation?.()
    this.executeTask(task,()=>swiftCall(this,swift.run_current_task))
  }
  // Both a fresh guest entry and an async resume must restore the caller
  // even when the host CPU throws or the guest suspends a second time.
  executeTask(task,enter) {
    const parent=this.currentTask
    this.currentTask=task
    task.status='running'
    try {
      enter()
      if(task.status==='running')task.status='complete'
    } catch(error) {
      task.status='failed'
      throw error
    } finally {this.currentTask=parent}
    this.info('task.'+task.status,{address:hex(task.address)})
  }
  suspend(reason) {swiftCall(this,swift.suspend_guest,reason)}
  // Native array, set and dictionary buffers start with one owner. A copy
  // can publish a handle inside a tuple or a packed aggregate without a
  // separate retain. Scan the bytes already read for that copy. A Swift
  // take transfers the old owner and creates no new reference.
  copy(dest,src,size,take=false) {
    if(dest===src||!size)return
    if(take||size<8||!this.freshCollections?.size)return super.copy(dest,src,size)
    const data=this.read(src,size)
    this.arena.scanBuffer(data,true)
    this.scanGuestFresh?.(data)
    this.write(dest,data)
  }
  // After an event boundary, a retain or heap recycling, ownership can
  // no longer be proved. A release alone never re-enables in-place updates.
  begin() {
    this.freshCollections?.clear()
    super.begin()
  }
  collectHeap(force=false) {
    this.freshCollections.clear()
    return super.collectHeap(force)
  }
  dispatch(name) {
    if(applyIntrinsic(this,name))return
    return super.dispatch(name)
  }
}
