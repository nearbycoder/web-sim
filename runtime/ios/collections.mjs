import { TaskGroups } from './task-groups.mjs'

import { swift, swiftCall, swiftValue } from './swift-wasm.mjs'
import makeChangesCore from '../wasm/ios-changes-core.mjs'

const collectionsCore=makeChangesCore({})
export { collectionsCore }

const MAX_SAFE_BIGINT=9007199254740991n

function toU64(value) {
  if (typeof value==='bigint') return BigInt.asUintN(64,value)
  return BigInt.asUintN(64,BigInt(Math.trunc(Number(value)||0)))
}

function toI64(value) {
  if (typeof value==='bigint') return BigInt.asIntN(64,value)
  return BigInt.asIntN(64,BigInt(Math.trunc(Number(value)||0)))
}

function fromU64(value) {
  return value<=MAX_SAFE_BIGINT?Number(value):value
}

function encodeValues(values) {
  if (values instanceof Uint8Array) return values
  const list=Array.isArray(values)?values:Array.from(values??[])
  const bytes=new Uint8Array(list.length*8)
  const view=new DataView(bytes.buffer)
  for (let i=0;i<list.length;i++) view.setBigUint64(i*8,toU64(list[i]),true)
  return bytes
}

function sequenceLength(values) {
  return values instanceof Uint8Array?Math.floor(values.byteLength/8):(values?.length??0)
}

function readCells(count) {
  const cells=collectionsCore.cells
  const out=new Array(count)
  for (let i=0;i<count;i++) out[i]=fromU64(cells[i])
  return out
}

function rangeEndpoints(entry) {
  if (Array.isArray(entry)) return [toU64(entry[0]),toU64(entry[1])]
  if (entry&&typeof entry==='object') {
    if (entry.start!==undefined) return [toU64(entry.start),toU64(entry.end??entry.start)]
    if (entry.location!==undefined) {
      const start=toU64(entry.location)
      return [start,BigInt.asUintN(64,start+toU64(entry.length??0))]
    }
  }
  const same=toU64(entry)
  return [same,same]
}

function encodeRanges(ranges) {
  const list=Array.isArray(ranges)?ranges:Array.from(ranges??[])
  const bytes=new Uint8Array(list.length*16)
  const view=new DataView(bytes.buffer)
  for (let i=0;i<list.length;i++) {
    const [start,end]=rangeEndpoints(list[i])
    view.setBigUint64(i*16,start,true)
    view.setBigUint64(i*16+8,end,true)
  }
  return bytes
}

function readRanges(count) {
  const cells=collectionsCore.cells
  const out=new Array(count)
  for (let i=0;i<count;i++) out[i]=[fromU64(cells[i*2]),fromU64(cells[i*2+1])]
  return out
}

// IndexSet ranges are half-open [start, end) pairs encoded for the Wasm core.
export function coalesceRanges(ranges) {
  return readRanges(Number(collectionsCore.coalesce_ranges(encodeRanges(ranges))))
}

export function coalesceRangeCount(ranges) {
  return Number(collectionsCore.coalesce_range_count(encodeRanges(ranges)))
}

export function rangeTotalCount(ranges) {
  return Number(collectionsCore.range_total_count(encodeRanges(ranges)))
}

export function rangeContains(ranges,value) {
  return !!collectionsCore.range_contains(encodeRanges(ranges),toU64(value))
}

export function rangeUnion(a,b) {
  return readRanges(Number(collectionsCore.range_union(encodeRanges(a),encodeRanges(b))))
}

export function rangeIntersection(a,b) {
  return readRanges(Number(collectionsCore.range_intersection(encodeRanges(a),encodeRanges(b))))
}

export function rangeDifference(a,b) {
  return readRanges(Number(collectionsCore.range_difference(encodeRanges(a),encodeRanges(b))))
}

export function rangeSymmetricDifference(a,b) {
  return readRanges(Number(collectionsCore.range_symmetric_difference(encodeRanges(a),encodeRanges(b))))
}

export function indexSetCoalesce(ranges) {
  return readRanges(Number(collectionsCore.index_set_coalesce(encodeRanges(ranges))))
}

export function indexSetCount(ranges) {
  return Number(collectionsCore.index_set_count(encodeRanges(ranges)))
}

export function indexSetContains(ranges,value) {
  return !!collectionsCore.index_set_contains(encodeRanges(ranges),toU64(value))
}

export function indexSetUnion(a,b) {
  return readRanges(Number(collectionsCore.index_set_union(encodeRanges(a),encodeRanges(b))))
}

export function indexSetIntersection(a,b) {
  return readRanges(Number(collectionsCore.index_set_intersection(encodeRanges(a),encodeRanges(b))))
}

export function indexSetDifference(a,b) {
  return readRanges(Number(collectionsCore.index_set_difference(encodeRanges(a),encodeRanges(b))))
}

export function indexSetSymmetricDifference(a,b) {
  return readRanges(Number(collectionsCore.index_set_symmetric_difference(encodeRanges(a),encodeRanges(b))))
}

export function indexSetInsertRange(ranges,start,end) {
  return readRanges(Number(collectionsCore.index_set_insert_range(encodeRanges(ranges),toU64(start),toU64(end))))
}

export function indexSetInsert(ranges,value) {
  return readRanges(Number(collectionsCore.index_set_insert(encodeRanges(ranges),toU64(value))))
}

export function indexSetRemoveRange(ranges,start,end) {
  return readRanges(Number(collectionsCore.index_set_remove_range(encodeRanges(ranges),toU64(start),toU64(end))))
}

export function indexSetRemove(ranges,value) {
  return readRanges(Number(collectionsCore.index_set_remove(encodeRanges(ranges),toU64(value))))
}

export function indexSetToIndices(ranges) {
  return readCells(Number(collectionsCore.index_set_to_indices(encodeRanges(ranges))))
}

export function indicesToRanges(indices) {
  return readRanges(Number(collectionsCore.indices_to_ranges(encodeValues(indices))))
}

export function lowerBound(sorted,key) {
  return Number(collectionsCore.lower_bound(encodeValues(sorted),toU64(key)))
}

export function upperBound(sorted,key) {
  return Number(collectionsCore.upper_bound(encodeValues(sorted),toU64(key)))
}

export function binarySearch(sorted,key) {
  const index=Number(collectionsCore.binary_search(encodeValues(sorted),toU64(key)))
  return index<sequenceLength(sorted)?index:-1
}

export function containsSorted(sorted,key) {
  return !!collectionsCore.contains_sorted(encodeValues(sorted),toU64(key))
}

export function lowerBoundSigned(sorted,key) {
  return Number(collectionsCore.lower_bound_i64(encodeValues(sorted),toI64(key)))
}

export function upperBoundSigned(sorted,key) {
  return Number(collectionsCore.upper_bound_i64(encodeValues(sorted),toI64(key)))
}

export function binarySearchSigned(sorted,key) {
  const index=Number(collectionsCore.binary_search_i64(encodeValues(sorted),toI64(key)))
  return index<sequenceLength(sorted)?index:-1
}

export function sortValues(values) {
  return readCells(Number(collectionsCore.sort_values(encodeValues(values))))
}

export function sortValuesDesc(values) {
  return readCells(Number(collectionsCore.sort_values_desc(encodeValues(values))))
}

export function stableOrderIndices(values) {
  return readCells(Number(collectionsCore.stable_order_indices(encodeValues(values))))
}

export const orderIndices=stableOrderIndices

export function stableOrderIndicesDesc(values) {
  return readCells(Number(collectionsCore.stable_order_indices_desc(encodeValues(values))))
}

export function isSorted(values) {
  return !!collectionsCore.is_sorted(encodeValues(values))
}

export function isStrictlySorted(values) {
  return !!collectionsCore.is_strictly_sorted(encodeValues(values))
}

export function insertSorted(values,value) {
  return readCells(Number(collectionsCore.insert_sorted(encodeValues(values),toU64(value))))
}

export function moveCollection(count,selected,destination=count) {
  return readCells(Number(collectionsCore.move_collection(Number(count),encodeValues(selected),toI64(destination))))
}

export const collectionMove=moveCollection

export function moveValues(values,selected,destination=sequenceLength(values)) {
  return readCells(Number(collectionsCore.move_values(encodeValues(values),encodeValues(selected),toI64(destination))))
}

export function moveStart(count,selected,destination=count) {
  return Number(collectionsCore.move_start(Number(count),encodeValues(selected),toI64(destination)))
}

// Swift native collections have an inline occupancy bitmap followed by
// separate buffers for keys and values. Keep them accessible to guest loops.
export class Collections extends TaskGroups {
  coalesceRanges(ranges) { return coalesceRanges(ranges) }
  rangeCount(ranges) { return coalesceRangeCount(ranges) }
  rangeTotalCount(ranges) { return rangeTotalCount(ranges) }
  rangeContains(ranges,value) { return rangeContains(ranges,value) }
  rangeUnion(a,b) { return rangeUnion(a,b) }
  rangeIntersection(a,b) { return rangeIntersection(a,b) }
  rangeDifference(a,b) { return rangeDifference(a,b) }
  rangeSymmetricDifference(a,b) { return rangeSymmetricDifference(a,b) }
  indexSetCoalesce(ranges) { return indexSetCoalesce(ranges) }
  indexSetCount(ranges) { return indexSetCount(ranges) }
  indexSetContains(ranges,value) { return indexSetContains(ranges,value) }
  indexSetUnion(a,b) { return indexSetUnion(a,b) }
  indexSetIntersection(a,b) { return indexSetIntersection(a,b) }
  indexSetDifference(a,b) { return indexSetDifference(a,b) }
  indexSetSymmetricDifference(a,b) { return indexSetSymmetricDifference(a,b) }
  indexSetInsertRange(ranges,start,end) { return indexSetInsertRange(ranges,start,end) }
  indexSetInsert(ranges,value) { return indexSetInsert(ranges,value) }
  indexSetRemoveRange(ranges,start,end) { return indexSetRemoveRange(ranges,start,end) }
  indexSetRemove(ranges,value) { return indexSetRemove(ranges,value) }
  indexSetToIndices(ranges) { return indexSetToIndices(ranges) }
  indicesToRanges(indices) { return indicesToRanges(indices) }
  lowerBound(sorted,key) { return lowerBound(sorted,key) }
  upperBound(sorted,key) { return upperBound(sorted,key) }
  binarySearch(sorted,key) { return binarySearch(sorted,key) }
  containsSorted(sorted,key) { return containsSorted(sorted,key) }
  lowerBoundSigned(sorted,key) { return lowerBoundSigned(sorted,key) }
  upperBoundSigned(sorted,key) { return upperBoundSigned(sorted,key) }
  binarySearchSigned(sorted,key) { return binarySearchSigned(sorted,key) }
  sortValues(values) { return sortValues(values) }
  sortValuesDesc(values) { return sortValuesDesc(values) }
  orderValues(values) { return sortValues(values) }
  stableOrderIndices(values) { return stableOrderIndices(values) }
  orderIndices(values) { return stableOrderIndices(values) }
  stableOrderIndicesDesc(values) { return stableOrderIndicesDesc(values) }
  isSorted(values) { return isSorted(values) }
  isStrictlySorted(values) { return isStrictlySorted(values) }
  insertSorted(values,value) { return insertSorted(values,value) }
  moveCollection(count,selected,destination=count) { return moveCollection(count,selected,destination) }
  collectionMove(count,selected,destination=count) { return moveCollection(count,selected,destination) }
  moveValues(values,selected,destination) { return destination===undefined
    ? moveValues(values,selected,values?.length??0)
    : moveValues(values,selected,destination) }
  moveStart(count,selected,destination=count) { return moveStart(count,selected,destination) }
  dictionaryKeyType(meta) {
    const type=this.typeAt?.(meta)?.name||this.describe(meta)
    return swift.bridge_key(type)||undefined
  }
  bridgeDictionary(value,member='yp',keyType='SS') {
    return swiftCall({guest:this,value,member},swift.bridge_dictionary,member,keyType)
  }
  bridgeAny(dest,value) {
    return swiftCall({guest:this,value},swift.bridge_any,dest)
  }
  anyValue(p,meta=this.ptr(p+24)) {
    return swiftValue(this,swift.read_any,p,meta)
  }
  readElement(p,kind,type) {
    return swiftValue({guest:this,type},swift.read_element,p,kind)
  }
  collection(p,type) {
    if(p)return swiftValue({guest:this,type},swift.read_collection,p,type)
  }
  dictionary(p,width=32,read=pos=>this.anyValue(pos),keyType='SS') {
    return swiftValue({guest:this,read},swift.read_dictionary,p,width,keyType)
  }
  cast() {
    return this.ret(+swiftCall({guest:this},swift.dynamic_cast,this.x(0),this.x(1),this.x(2),this.x(3)))
  }
  dispatch(name) {
    // A higher framework can supply its own error-object representation.
    if(name==='_swift_dynamicCast')return this.cast()
    return super.dispatch(name)
  }
}
