import makeUI from '../runtime/wasm/iosui.mjs'
import makeListCore from '../runtime/wasm/web-ios-list-core.mjs'
import {fixed,points} from './ios-oil'
import type {Scene} from './ios-scene'
import type {Display} from './types'

export type Area='sidebar'|'content'|'supplementary'|'sheet'
type AnchorState={anchoredOnce:boolean,pinnedToBottom:boolean,lastMax:number}
const areaNames:Area[]=['sidebar','content','supplementary','sheet']

// Pure list geometry, deceleration, rubber-banding, bounds snapping and
// scrollbar thumb metrics live in the zero-import Blood Wasm engine.
const listCore=makeListCore({})
export { listCore as webListScrollCore }
const f64Scratch=new Float64Array(1)
const u64Scratch=new BigUint64Array(f64Scratch.buffer)
const readFloat=(bits:bigint)=>Number((u64Scratch[0]=bits,f64Scratch[0]))

// Apple UIScrollView asymptotic rubber-band damping formula:
// f(x, d) = d * (1 - 1 / (x * 0.55 / d + 1))
export const RUBBER_BAND_COEFFICIENT=0.55
export const DECELERATION_RATE_NORMAL=0.998
export const FLING_MIN_VELOCITY=60
export const FLING_STOP_VELOCITY=8
export function rubberBand(offset:number,dimension:number,coefficient=RUBBER_BAND_COEFFICIENT):number {
  return coefficient===RUBBER_BAND_COEFFICIENT
    ? listCore.rubber_band(offset,dimension)
    : listCore.rubber_band_coeff(offset,dimension,coefficient)
}
export function rubberBandFixed(offset:number,dimension:number,coefficientMilli=550):number {
  return listCore.rubber_band_fixed(offset,dimension,Math.round(coefficientMilli))
}
export function stepDeceleration(velocity:number,dtSeconds:number,rate=DECELERATION_RATE_NORMAL):{delta:number,velocity:number,active:boolean} {
  const active=!!listCore.deceleration_step(velocity,dtSeconds,rate)
  const cells=listCore.cells
  return {delta:readFloat(cells[0]!),velocity:readFloat(cells[1]!),active}
}
export const stepScrollDeceleration=stepDeceleration
export function flingDistance(velocity:number,rate=DECELERATION_RATE_NORMAL):number {
  return listCore.fling_distance(velocity,rate)
}
export function snapToBounds(offset:number,minOffset=0,maxOffset=Number.POSITIVE_INFINITY):number {
  return listCore.snap_to_bounds(offset,minOffset,Number.isFinite(maxOffset)?maxOffset:offset)
}
export function scrollSnapTarget(offset:number,velocity:number,minOffset:number,maxOffset:number,rate=DECELERATION_RATE_NORMAL):number {
  return listCore.scroll_snap_target(offset,velocity,minOffset,maxOffset,rate)
}
export function scrollbarGeometry(content:number,viewport:number,offset:number,track:number,minThumb=36):{
  start:number,length:number,end:number,ratio:number,maxOffset:number,visible:boolean,travel:number,progress:number
} {
  listCore.scrollbar_geometry(content,viewport,offset,track,minThumb)
  const c=listCore.cells
  return {start:readFloat(c[0]!),length:readFloat(c[1]!),end:readFloat(c[2]!),ratio:readFloat(c[3]!),
    maxOffset:readFloat(c[4]!),visible:readFloat(c[5]!)!==0,travel:readFloat(c[6]!),progress:readFloat(c[7]!)}
}
export function scrollbarThumb(content:number,viewport:number,offset:number,track:number,minThumb=36):{
  start:number,length:number,end:number,ratio:number,maxOffset:number,visible:boolean,travel:number,progress:number
} {return scrollbarGeometry(content,viewport,offset,track,minThumb)}
export function scrollbarThumbGeometry(content:number,viewport:number,offset:number,track:number,minThumb=36) {
  return scrollbarGeometry(content,viewport,offset,track,minThumb)
}
export function scrollbarThumbLength(content:number,viewport:number,track:number,minThumb=36):number {
  return listCore.scrollbar_thumb_length(content,viewport,track,minThumb)
}
export function scrollbarThumbOffset(content:number,viewport:number,offset:number,track:number,minThumb=36):number {
  return listCore.scrollbar_thumb_offset(content,viewport,offset,track,minThumb)
}

// Stream the page and label metadata into the device's Oil instance. The
// pane assignments, presentation state and bounded history all live there.
export class IOSScroll {
  readonly ui=makeUI()
  #anchorState=new Map<string,AnchorState>()
  #bottomAnchored:Record<Area,boolean>={sidebar:false,content:false,supplementary:false,sheet:false}
  #paneKey:Record<Area,string>={sidebar:'',content:'',supplementary:'',sheet:''}
  #bounce=0
  #targetSequence=0
  constructor(){this.reset()}
  get active():Area{return this.ui.pane_area()}
  get targetSequence(){return this.#targetSequence}
  get depth():number{return this.ui.pane_depth()}
  get expanded():boolean{return this.ui.pane_expanded()}
  set expanded(expand:boolean){this.ui.pane_expand(expand)}
  get left(){return points(this.ui.pane_left())}
  get right(){return points(this.ui.pane_right())}
  get rangeChanged():boolean{return this.ui.pane_changed()}
  set rangeChanged(value:boolean){this.ui.pane_change(value)}
  get bounce():number{return this.#bounce}
  set bounce(value:number){this.#bounce=Math.abs(value)<0.001?0:value}
  isBottomAnchored(area=this.active):boolean{return this.#bottomAnchored[area]}
  #stateFor(area:Area):AnchorState {
    const key=this.#paneKey[area]||area
    let state=this.#anchorState.get(key)
    if(!state) {
      if(this.#anchorState.size>=64) {
        const oldest=this.#anchorState.keys().next().value
        if(oldest!==undefined)this.#anchorState.delete(oldest)
      }
      state={anchoredOnce:false,pinnedToBottom:true,lastMax:0}
      this.#anchorState.set(key,state)
    }
    return state
  }
  #probeX(area:Area):number {
    if(area==='sidebar')return 0
    if(area==='supplementary')return this.right+1
    return this.left+1
  }
  #setAreaScroll(area:Area,value:number) {
    const prev=this.active
    if(area===prev) {
      this.ui.pane_pan(fixed(value))
      return
    }
    if(area==='sheet'||this.depth>0)return
    this.ui.select_pane(fixed(this.#probeX(area)))
    if(this.active===area)this.ui.pane_pan(fixed(value))
    if(prev!=='sheet')this.ui.select_pane(fixed(this.#probeX(prev)))
  }
  update(scene:Scene,display:Display) {
    const ui=this.ui,prevActive=this.active
    this.#bottomAnchored={sidebar:false,content:false,supplementary:false,sheet:false}
    const firstType:Record<Area,string>={sidebar:'',content:'',supplementary:'',sheet:''}
    const titles:Record<Area,string>={sidebar:'',content:'',supplementary:'',sheet:''}
    ui.pane_begin(fixed(display.width),fixed(display.left),fixed(display.right))
    for(const page of scene.tree) {
      const area=ui.pane_page_named(page.sheet??0,page.column||'',page.columnWidth===undefined?-1:fixed(page.columnWidth),!!page.owner,page.type||'')
      if(area===4)continue
      const name=areaNames[area]
      if(!firstType[name])firstType[name]=page.type||''
      if((page as {anchor?:string}).anchor==='bottom')this.#bottomAnchored[name]=true
      for(const node of page.elements) {
        if(node.hidden)continue
        if(node.kind==='title'&&node.text)titles[name]=node.text
        const label=node.placement==='header'?node.children?.find(n=>!n.hidden&&n.text):undefined
        ui.pane_node(area,node.kind,node.placement||'',node.placement==='header'?label?.text||'':node.text||'',
          node.identifier||'',node.selected!=null,!!node.selected,label?.font?.family||'')
      }
    }
    for(const name of areaNames)this.#paneKey[name]=`${name}:${firstType[name]}:${titles[name]}`
    ui.pane_finish()
    if(this.active!==prevActive)this.#bounce=0
  }
  select(x:number){const prev=this.active;this.ui.select_pane(fixed(x));if(this.active!==prev)this.#bounce=0}
  position(area=this.active){return points(this.ui.pane_scroll(area))}
  max(area=this.active){return this.#stateFor(area).lastMax}
  // An immutable scene can paint many times. Consume each scrollTo only
  // once, after the target pane's latest content range has been installed.
  revealTarget(area:Area,{sequence,offset}:{sequence:number,offset:number}) {
    if(!Number.isSafeInteger(sequence)||sequence<=this.#targetSequence||!Number.isFinite(offset))return
    if((this.depth>0)!==(area==='sheet'))return
    this.#targetSequence=sequence
    const before=this.position(area)
    if(area===this.active)this.pan(offset)
    else this.#setAreaScroll(area,offset)
    if(this.position(area)!==before)this.rangeChanged=true
  }
  pan(value:number,options?:{bounce?:boolean,dimension?:number,allowTopBounce?:boolean}){
    const area=this.active
    this.ui.pane_pan(fixed(value))
    if(options?.bounce) {
      const max=this.max(area),dim=options.dimension??600
      this.#bounce=listCore.overscroll_bounce(value,0,max,dim,!!options.allowTopBounce)
    } else {
      this.#bounce=0
    }
    if(this.#bottomAnchored[area]) {
      const state=this.#stateFor(area)
      state.anchoredOnce=true
      state.pinnedToBottom=(state.lastMax-this.position(area))<=48
    }
  }
  limit(area:Area,max:number){
    const bound=Math.max(0,max)
    this.ui.pane_bound(area,fixed(bound))
    const state=this.#stateFor(area)
    if(this.#bottomAnchored[area]) {
      if(bound>0&&(!state.anchoredOnce||(state.pinnedToBottom&&bound!==state.lastMax))) {
        this.#setAreaScroll(area,bound)
        state.anchoredOnce=true
        state.pinnedToBottom=true
        this.rangeChanged=true
      }
    }
    state.lastMax=bound
  }
  reset(){
    this.#targetSequence=0
    this.#anchorState.clear()
    this.#bottomAnchored={sidebar:false,content:false,supplementary:false,sheet:false}
    this.#paneKey={sidebar:'',content:'',supplementary:'',sheet:''}
    this.#bounce=0
    this.ui.pane_reset()
  }
}
