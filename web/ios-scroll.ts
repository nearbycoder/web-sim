import makeUI from '../runtime/wasm/iosui.mjs'
import {fixed,points} from './ios-oil'
import type {Scene} from './ios-scene'
import type {Display} from './types'

export type Area='sidebar'|'content'|'supplementary'|'sheet'
type AnchorState={anchoredOnce:boolean,pinnedToBottom:boolean,lastMax:number}
const areaNames:Area[]=['sidebar','content','supplementary','sheet']

// Stream the page and label metadata into the device's Oil instance. The
// pane assignments, presentation state and bounded history all live there.
export class IOSScroll {
  readonly ui=makeUI()
  #anchorState=new Map<string,AnchorState>()
  #bottomAnchored:Record<Area,boolean>={sidebar:false,content:false,supplementary:false,sheet:false}
  #paneKey:Record<Area,string>={sidebar:'',content:'',supplementary:'',sheet:''}
  constructor(){this.reset()}
  get active():Area{return this.ui.pane_area()}
  get depth():number{return this.ui.pane_depth()}
  get expanded():boolean{return this.ui.pane_expanded()}
  set expanded(expand:boolean){this.ui.pane_expand(expand)}
  get left(){return points(this.ui.pane_left())}
  get right(){return points(this.ui.pane_right())}
  get rangeChanged():boolean{return this.ui.pane_changed()}
  set rangeChanged(value:boolean){this.ui.pane_change(value)}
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
    const ui=this.ui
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
  }
  select(x:number){this.ui.select_pane(fixed(x))}
  position(area=this.active){return points(this.ui.pane_scroll(area))}
  max(area=this.active){return this.#stateFor(area).lastMax}
  pan(value:number){
    const area=this.active
    this.ui.pane_pan(fixed(value))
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
    this.#anchorState.clear()
    this.#bottomAnchored={sidebar:false,content:false,supplementary:false,sheet:false}
    this.#paneKey={sidebar:'',content:'',supplementary:'',sheet:''}
    this.ui.pane_reset()
  }
}
