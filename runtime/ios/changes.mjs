import { views, viewCall } from './views-wasm.mjs'
import { Environment } from './environment.mjs'
import makeChangesCore from '../wasm/ios-changes-core.mjs'

const changesCore=makeChangesCore({})
export { changesCore }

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
  const cells=changesCore.cells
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
  const cells=changesCore.cells
  const out=new Array(count)
  for (let i=0;i<count;i++) out[i]=[fromU64(cells[i*2]),fromU64(cells[i*2+1])]
  return out
}

function opKind(value) {
  if (typeof value==='string') return value==='keep'?0:value==='delete'||value==='remove'?1:2
  return Number(value)||0
}

function encodePatch(ops) {
  if (ops instanceof Uint8Array) return ops
  const list=Array.isArray(ops)?ops:Array.from(ops??[])
  const bytes=new Uint8Array(list.length*32)
  const view=new DataView(bytes.buffer)
  for (let i=0;i<list.length;i++) {
    const op=list[i]
    let kind,oldIndex,newIndex,value
    if (Array.isArray(op)) {
      kind=opKind(op[0])
      oldIndex=op[1]??null
      newIndex=op[2]??null
      value=op[3]??0
    } else {
      const mark=op?.operation??op?.op??op?.kind
      kind=opKind(mark)
      oldIndex=op?.oldIndex??op?.old??null
      newIndex=op?.newIndex??op?.new??null
      value=op?.value??0
    }
    const sentinel=0xffffffffffffffffn
    view.setBigUint64(i*32,BigInt(kind),true)
    view.setBigUint64(i*32+8,oldIndex==null?sentinel:toU64(oldIndex),true)
    view.setBigUint64(i*32+16,newIndex==null?sentinel:toU64(newIndex),true)
    view.setBigUint64(i*32+24,toU64(value),true)
  }
  return bytes
}

// Pure diffing and patch application through the zero-import Wasm engine.
export function diffSequences(before,after) {
  const oldBytes=encodeValues(before),newBytes=encodeValues(after)
  let count=Number(changesCore.diff_sequences(oldBytes,newBytes))
  if (!Number.isSafeInteger(count)) throw new RangeError('Diff too large for workspace')
  const cells=changesCore.cells
  const sentinel=0xffffffffffffffffn
  const ops=[]
  for (let i=0;i<count;i++) {
    const at=i*4
    const operation=Number(cells[at])
    const oldRaw=cells[at+1],newRaw=cells[at+2]
    ops.push({
      kind:operation===0?'keep':operation===1?'delete':'insert',
      operation,
      oldIndex:oldRaw===sentinel?null:fromU64(oldRaw),
      newIndex:newRaw===sentinel?null:fromU64(newRaw),
      value:fromU64(cells[at+3]),
    })
  }
  return ops
}

export const diffArrays=diffSequences

export function diffDistance(before,after) {
  return Number(changesCore.diff_distance(encodeValues(before),encodeValues(after)))
}

export function diffEqual(before,after) {
  return !!changesCore.diff_equal(encodeValues(before),encodeValues(after))
}

export function applyPatch(base,patch) {
  const count=Number(changesCore.apply_patch(encodeValues(base),encodePatch(patch)))
  if (!Number.isSafeInteger(count)) throw new RangeError('Patch result too large for workspace')
  return readCells(count)
}

export const patchSequence=applyPatch

// Range coalescing and IndexSet algebra over half-open [start, end) pairs.
export function coalesceRanges(ranges) {
  const count=Number(changesCore.coalesce_ranges(encodeRanges(ranges)))
  return readRanges(count)
}

export function coalesceRangeCount(ranges) {
  return Number(changesCore.coalesce_range_count(encodeRanges(ranges)))
}

export function rangeTotalCount(ranges) {
  return Number(changesCore.range_total_count(encodeRanges(ranges)))
}

export function rangeContains(ranges,value) {
  return !!changesCore.range_contains(encodeRanges(ranges),toU64(value))
}

export function rangeUnion(a,b) {
  return readRanges(Number(changesCore.range_union(encodeRanges(a),encodeRanges(b))))
}

export function rangeIntersection(a,b) {
  return readRanges(Number(changesCore.range_intersection(encodeRanges(a),encodeRanges(b))))
}

export function rangeDifference(a,b) {
  return readRanges(Number(changesCore.range_difference(encodeRanges(a),encodeRanges(b))))
}

export function rangeSymmetricDifference(a,b) {
  return readRanges(Number(changesCore.range_symmetric_difference(encodeRanges(a),encodeRanges(b))))
}

export function indexSetCoalesce(ranges) {
  return readRanges(Number(changesCore.index_set_coalesce(encodeRanges(ranges))))
}

export function indexSetCount(ranges) {
  return Number(changesCore.index_set_count(encodeRanges(ranges)))
}

export function indexSetContains(ranges,value) {
  return !!changesCore.index_set_contains(encodeRanges(ranges),toU64(value))
}

export function indexSetUnion(a,b) {
  return readRanges(Number(changesCore.index_set_union(encodeRanges(a),encodeRanges(b))))
}

export function indexSetIntersection(a,b) {
  return readRanges(Number(changesCore.index_set_intersection(encodeRanges(a),encodeRanges(b))))
}

export function indexSetDifference(a,b) {
  return readRanges(Number(changesCore.index_set_difference(encodeRanges(a),encodeRanges(b))))
}

export function indexSetSymmetricDifference(a,b) {
  return readRanges(Number(changesCore.index_set_symmetric_difference(encodeRanges(a),encodeRanges(b))))
}

export function indexSetInsertRange(ranges,start,end) {
  return readRanges(Number(changesCore.index_set_insert_range(encodeRanges(ranges),toU64(start),toU64(end))))
}

export function indexSetInsert(ranges,value) {
  return readRanges(Number(changesCore.index_set_insert(encodeRanges(ranges),toU64(value))))
}

export function indexSetRemoveRange(ranges,start,end) {
  return readRanges(Number(changesCore.index_set_remove_range(encodeRanges(ranges),toU64(start),toU64(end))))
}

export function indexSetRemove(ranges,value) {
  return readRanges(Number(changesCore.index_set_remove(encodeRanges(ranges),toU64(value))))
}

export function indexSetToIndices(ranges) {
  return readCells(Number(changesCore.index_set_to_indices(encodeRanges(ranges))))
}

export function indicesToRanges(indices) {
  return readRanges(Number(changesCore.indices_to_ranges(encodeValues(indices))))
}

// Binary search helpers for sorted sequences.
export function lowerBound(sorted,key) {
  return Number(changesCore.lower_bound(encodeValues(sorted),toU64(key)))
}

export function upperBound(sorted,key) {
  return Number(changesCore.upper_bound(encodeValues(sorted),toU64(key)))
}

export function binarySearch(sorted,key) {
  const index=Number(changesCore.binary_search(encodeValues(sorted),toU64(key)))
  return index<sequenceLength(sorted)?index:-1
}

export function containsSorted(sorted,key) {
  return !!changesCore.contains_sorted(encodeValues(sorted),toU64(key))
}

export function lowerBoundSigned(sorted,key) {
  return Number(changesCore.lower_bound_i64(encodeValues(sorted),toI64(key)))
}

export function upperBoundSigned(sorted,key) {
  return Number(changesCore.upper_bound_i64(encodeValues(sorted),toI64(key)))
}

export function binarySearchSigned(sorted,key) {
  const index=Number(changesCore.binary_search_i64(encodeValues(sorted),toI64(key)))
  return index<sequenceLength(sorted)?index:-1
}

// Stable ordering helpers.
export function sortValues(values) {
  return readCells(Number(changesCore.sort_values(encodeValues(values))))
}

export function sortValuesDesc(values) {
  return readCells(Number(changesCore.sort_values_desc(encodeValues(values))))
}

export function stableOrderIndices(values) {
  return readCells(Number(changesCore.stable_order_indices(encodeValues(values))))
}

export const orderIndices=stableOrderIndices

export function stableOrderIndicesDesc(values) {
  return readCells(Number(changesCore.stable_order_indices_desc(encodeValues(values))))
}

export function isSorted(values) {
  return !!changesCore.is_sorted(encodeValues(values))
}

export function isStrictlySorted(values) {
  return !!changesCore.is_strictly_sorted(encodeValues(values))
}

export function insertSorted(values,value) {
  return readCells(Number(changesCore.insert_sorted(encodeValues(values),toU64(value))))
}

// Collection move helpers returning old-to-new position permutations.
export function moveCollection(count,selected,destination=count) {
  return readCells(Number(changesCore.move_collection(Number(count),encodeValues(selected),toI64(destination))))
}

export const collectionMove=moveCollection

export function moveValues(values,selected,destination=sequenceLength(values)) {
  return readCells(Number(changesCore.move_values(encodeValues(values),encodeValues(selected),toI64(destination))))
}

export function moveStart(count,selected,destination=count) {
  return Number(changesCore.move_start(Number(count),encodeValues(selected),toI64(destination)))
}

// A modifier is attached to a mounted view and a stable call site. Its input
// is borrowed for the duration of the call, often from a reused stack slot.
// Keep the value, never the borrowed pointer or the previous closure context.
export class Changes extends Environment {
  diffChanges(before,after) { return diffSequences(before,after) }
  diffArrays(before,after) { return diffSequences(before,after) }
  diffDistance(before,after) { return diffDistance(before,after) }
  diffEqual(before,after) { return diffEqual(before,after) }
  applyChangePatch(base,patch) { return applyPatch(base,patch) }
  applyPatch(base,patch) { return applyPatch(base,patch) }
  patchSequence(base,patch) { return applyPatch(base,patch) }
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
  captureGeometry(meta,source) {
    const offset=this.typesByAddress.get(meta)?.geometryOffset
    if(offset===undefined)return
    const code=this.image.sections.get('__text')
    if(code)viewCall(this,views.geometry_closures,source+offset,code.addr,code.size)
  }
  measureGeometry({transform,context,action,write,type},width) {
    viewCall({guest:this,view:this.building,width},views.measure_geometry,transform,context??0,action,write??0,type??0)
  }
  recordChange(view,change) {
    const {site,action,meta}=change,type=this.typeAt(meta)
    const key=site+'/'+action+'/'+meta
    const kind=type&&(type.changeKind??=views.change_type(type.name||'',type.typeref?.key||''))
    viewCall({guest:this,view,change,key},views.record_change,kind??0)
  }
  deliverChanges(view) {
    viewCall({guest:this,view},views.deliver_changes)
  }
}
