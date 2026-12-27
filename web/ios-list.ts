import makeListCore from '../runtime/wasm/web-ios-list-core.mjs'
import {project} from './ios-handles'
import {fixed,points} from './ios-oil'
import {textRevision} from './ios-text'
import {type SceneArgs,type Scene} from './ios-scene'

// Virtualized list row-height, offset, visible-range and reveal math lives in
// the zero-import Blood Wasm engine and is shared with the scroll host.
const listCore=makeListCore({})
export { listCore as webListCore }
const signedCell=(i:number)=>Number(BigInt.asIntN(64,listCore.cells[i] as bigint))
const sanitizedWidth=(value:number)=>points(listCore.snap_to_bounds_fixed(fixed(value),-1073741823,1073741823))

export function rowHeight(base:number,extra=0):number {
  return points(listCore.row_height(fixed(base),fixed(extra)))
}
export const listRowHeight=rowHeight
export function rowOffset(index:number,height:number,spacing=0,header=0):number {
  return points(listCore.list_row_offset(Math.trunc(index),fixed(height),fixed(spacing),fixed(header)))
}
export const listRowOffset=rowOffset
export function listContentHeight(rowCount:number,height:number,spacing=0,header=0,footer=0):number {
  return points(listCore.list_content_height(Math.max(0,Math.trunc(rowCount)),fixed(height),fixed(spacing),fixed(header),fixed(footer)))
}
export const contentHeight=listContentHeight
export function visibleRange(rowCount:number,height:number,spacing:number,header:number,footer:number,offset:number,viewport:number):{
  first:number,end:number,count:number,firstTop:number,lastBottom:number,total:number,maxOffset:number,offset:number
} {
  const count=listCore.list_visible_range(Math.max(0,Math.trunc(rowCount)),fixed(height),fixed(spacing),fixed(header),fixed(footer),fixed(offset),fixed(viewport))
  return {first:signedCell(0),end:signedCell(1),count,firstTop:points(signedCell(3)),lastBottom:points(signedCell(4)),
    total:points(signedCell(5)),maxOffset:points(signedCell(6)),offset:points(signedCell(7))}
}
export const listVisibleRange=visibleRange
export const visibleRows=visibleRange
export function revealOffset(offset:number,targetTop:number,targetBottom:number,viewport:number,content:number):number {
  return points(listCore.list_reveal_offset(fixed(offset),fixed(targetTop),fixed(targetBottom),fixed(viewport),fixed(content)))
}
export const listRevealOffset=revealOffset
export function listOffsetsFromHeights(heights:number[],spacing=0,header=0,footer=0):{offsets:number[],total:number} {
  const bytes=new Uint8Array(heights.length*8)
  const view=new DataView(bytes.buffer)
  heights.forEach((height,index)=>view.setBigInt64(index*8,BigInt(fixed(height)),true))
  const total=listCore.list_offsets_from_heights(bytes,heights.length,fixed(spacing),fixed(header),fixed(footer))
  const offsets=heights.map((_,index)=>points(signedCell(index)))
  return {offsets,total:points(total)}
}

export function iosDetail(args:SceneArgs) {
  return project(args,iosDetail,a=>a.prepare_pane(args.scene.tree.length,false),a=>a.paint_detail())
}

// A cached list holds only static row descriptions. The visible controls,
// newly revealed swipe actions, and current draft belong to this paint.
export function iosList(args:SceneArgs,page:Scene['tree'][number]) {
  const columnWidth=sanitizedWidth(page.columnWidth||0)
  return project(args,page,(a,f)=>a.prepare_list(f.plan.append(page.elements)),
    a=>a.paint_list(fixed(columnWidth),page.column==='sidebar',
      args.scene.canGoBack,!!args.scene.menu,!!args.scene.alert,!!page.refreshable,page.refreshID||0,
      args.swipe?.id||0,fixed(args.swipe?.offset||0),textRevision))
}
