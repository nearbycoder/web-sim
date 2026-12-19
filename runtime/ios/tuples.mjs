import {swift,swiftCall} from './swift-wasm.mjs'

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
  scope.tupleKey=frame.tupleKey
  frame.items.forEach((meta,i)=>{cells[start+2*i]=BigInt(meta)})
  return labels
}
