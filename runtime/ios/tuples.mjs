import makeEnvironmentCore from '../wasm/ios-environment-core.mjs'
import {swift,swiftCall} from './swift-wasm.mjs'

const environmentCore = makeEnvironmentCore()

export function tupleBaseKey(key,optional) {
  return environmentCore.tuple_base_key(key,!!optional)
}

// Pure field-layout calculation shared with the guest tuple metadata builder.
// Records are {size,mask} pairs (mask = alignment - 1). A class/object layout
// starts after a 16-byte header. Invalid masks or oversized fields reject.
export function tupleLayout(records,isClass=false) {
  if(records.length>4096)throw new Error('Too many Swift fields')
  const input=new Uint8Array(records.length*16)
  const view=new DataView(input.buffer)
  records.forEach((record,i)=>{
    const size=typeof record==='number'?record:record.size
    const mask=typeof record==='number'
      ? environmentCore.value_mask(size)
      : record.mask ?? (record.alignment?record.alignment-1:environmentCore.value_mask(size))
    view.setBigUint64(i*16,BigInt(size),true)
    view.setBigUint64(i*16+8,BigInt(mask),true)
  })
  const written=environmentCore.tuple_layout_records(input,!!isClass)
  if(!written)throw new Error('invalid Swift field layout')
  const out=environmentCore.bytes
  const fields=new DataView(out.buffer,out.byteOffset,written)
  const count=Number(fields.getBigUint64(0,true))
  return {
    size:Number(fields.getBigUint64(8,true)),
    alignment:Number(fields.getBigUint64(16,true)),
    stride:Number(fields.getBigUint64(24,true)),
    offsets:Array.from({length:count},(_,i)=>Number(fields.getBigUint64(32+i*8,true))),
  }
}

// Each recursive element needs its own spelling and descriptor list. A
// mangled-name observer can synchronously publish the metadata it observed.
export function resolveTypeReference(guest,p,n) {
  const {key,parts}=guest.typeName(p,n)
  guest.options.mangled?.(key,p)
  if(guest.metadata.has(key))return guest.metadata.get(key)
  return swiftCall({guest,key,parts},swift.resolve_typeref,p,key,parts[0]?.name||'',parts.length)
}

// Callers inspecting a private parser buffer borrow the same tuple resolver
// as the guest without exposing their output cells to recursive lookups.
export function resolveTupleItems(scope,cells,p,count,optional,start) {
  const frame={guest:scope.guest,key:scope.key,spans:cells.slice(8,8+count*5)}
  const labels=swiftCall(frame,swift.resolve_tuple_items,p,count,optional)
  scope.tupleKey=frame.tupleKey??tupleBaseKey(scope.key??'',optional)
  frame.items.forEach((meta,i)=>{cells[start+2*i]=BigInt(meta)})
  return labels
}
