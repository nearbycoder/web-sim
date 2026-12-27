import makeSheetsCore from '../wasm/ios-sheets-core.mjs'
import { views, viewCall, viewValue } from './views-wasm.mjs'
import { swift, swiftCall } from './swift-wasm.mjs'
import { Split } from './split.mjs'

const sheetsCore=makeSheetsCore({})
export { sheetsCore }
export const SHEET_ACTIONS=Object.freeze(['snap','expand','collapse','dismiss'])

// Pure sheet presentation detents, release thresholds and rubber-banding
// live in the zero-import Blood Wasm engine. The wrappers below adapt the
// core's fixed-point workspace and numeric action codes for runtime callers.
export function resolveSheetDetent(offset,velocityY,adjustable=false,expanded=false) {
  return SHEET_ACTIONS[sheetsCore.resolve_sheet_detent(offset,velocityY,adjustable,expanded)]??'snap'
}
export function sheetReleaseCode(offset,velocityY,adjustable=false,expanded=false) {
  return sheetsCore.resolve_sheet_detent(offset,velocityY,adjustable,expanded)
}
export function sheetReleaseName(code) {
  return sheetsCore.sheet_release_name(code)
}
export function rubberBand(offset,dimension,coefficient=0.55) {
  return coefficient===0.55
    ? sheetsCore.rubber_band(offset,dimension)
    : sheetsCore.rubber_band_coeff(offset,dimension,coefficient)
}
export function rubberBandFixed(offset,dimension,coefficientMilli=550) {
  return sheetsCore.rubber_band_fixed(offset,dimension,coefficientMilli)
}
export function sheetDragAction(dx,dy,up,adjustable,expanded) {
  return sheetsCore.sheet_drag_action(dx,dy,up,adjustable,expanded)
}
export function sheetKeyboardLift(offset,height,viewW,viewH,viewLeft,viewRight,
  viewTop,viewBottom,bits=0,expanded=false) {
  return sheetsCore.sheet_keyboard_lift(offset,height,viewW,viewH,viewLeft,viewRight,
    viewTop,viewBottom,bits,expanded)
}
export function sheetGeometry(width,height,left=0,right=0,top=0,bottom=0,
  panelX=0,panelWidth=0,bits=0,expanded=false,tabs=0,scroll=0,offset=0) {
  const large=sheetsCore.sheet_begin_geometry(width,height,left,right,top,bottom,
    panelX,panelWidth,bits,expanded,tabs,scroll,offset)
  const cells=sheetsCore.cells
  const signed=i=>Number(BigInt.asIntN(64,cells[i]))
  return {
    large,
    top:signed(0),
    bottom:signed(1),
    boundary:signed(2),
    pageLeft:signed(3),
    pageWidth:signed(4),
    mid:signed(5),
    bodyX:signed(6),
    inner:signed(7),
    header:signed(8),
    limit:signed(9),
    navH:signed(10),
    navY:signed(11),
    navStart:signed(12),
    navEnd:signed(13),
    pad:signed(14),
    room:signed(15),
    ideal:signed(16),
    drag:signed(17),
    span:signed(18),
    wide:!!signed(19),
    cover:!!signed(21),
    scroll:signed(22),
  }
}

export const textSizes=Object.fromEntries(Array.from({length:11},(_,i)=>[views.style_name(i+1),views.style_size(i+1)]))

export class Sheets extends Split {
  sheets=[]
  get activeSheet(){return this.sheets.at(-1)}
  get presentedDestination(){
    return this.modifiers.findLast(m=>m.name==='presented'&&m.level===this.sheets.length)
  }
  get directDestination() {
    const root=this.views?.[this.activeSheet?.start??0]
    return root?.presenter&&root
  }

  pushDirect({direct,value}) {this.bumpMutation?.();viewCall(this,views.push_direct,direct,value)}
  hasPresentedItem(item,meta) {
    return swiftCall(this,swift.presented_item,item,meta,this.handlers[6])
  }

  registerSheet(item) {
    const binding=item?this.ptr(this.x(0)+8):this.x(1)
    if(binding&&this.states?.has(binding))this.noteStateRead?.(binding)
    viewCall(this,views.register_sheet,item)
  }

  // Redrawing a nested child keeps the original parent NavigationStack.
  // Rebuilding its presenter may replace the whole subtree.
  beginSheets(start) {
    if(this.sheets.length)return viewValue(this,views.begin_sheets,start)
  }
  renderSheets(start,replaced) {
    const parent=this.replacing
    try {viewCall({guest:this,replaced},views.render_layers,start)}
    finally {this.replacing=parent}
  }

  resolveSheetDetent(offset,velocityY,adjustable=false,expanded=false) {
    return resolveSheetDetent(offset,velocityY,adjustable,expanded)
  }
  sheetReleaseCode(offset,velocityY,adjustable=false,expanded=false) {
    return sheetReleaseCode(offset,velocityY,adjustable,expanded)
  }
  sheetDragAction(dx,dy,up,adjustable,expanded) {
    return sheetDragAction(dx,dy,up,adjustable,expanded)
  }
  sheetKeyboardLift(offset,height,viewW,viewH,viewLeft,viewRight,viewTop,viewBottom,
    bits=0,expanded=false) {
    return sheetKeyboardLift(offset,height,viewW,viewH,viewLeft,viewRight,viewTop,
      viewBottom,bits,expanded)
  }
  sheetGeometry(...args) {return sheetGeometry(...args)}
  rubberBand(offset,dimension,coefficient=0.55) {return rubberBand(offset,dimension,coefficient)}

  sectionStarts=new WeakMap()
}
