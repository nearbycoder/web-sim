import makeUI from '../runtime/wasm/iosui.mjs'
import {fixed,points} from './ios-oil'
import type {Scene} from './ios-scene'
import type {Display} from './types'

export type Area='sidebar'|'content'|'supplementary'|'sheet'

// Stream the page and label metadata into the device's Oil instance. The
// pane assignments, presentation state and bounded history all live there.
export class IOSScroll {
  readonly ui=makeUI()
  constructor(){this.reset()}
  get active():Area{return this.ui.pane_area()}
  get depth():number{return this.ui.pane_depth()}
  get expanded():boolean{return this.ui.pane_expanded()}
  set expanded(expand:boolean){this.ui.pane_expand(expand)}
  get left(){return points(this.ui.pane_left())}
  get right(){return points(this.ui.pane_right())}
  get rangeChanged():boolean{return this.ui.pane_changed()}
  set rangeChanged(value:boolean){this.ui.pane_change(value)}
  update(scene:Scene,display:Display) {
    const ui=this.ui
    ui.pane_begin(fixed(display.width),fixed(display.left),fixed(display.right))
    for(const page of scene.tree) {
      const area=ui.pane_page_named(page.sheet??0,page.column||'',page.columnWidth===undefined?-1:fixed(page.columnWidth),!!page.owner,page.type||'')
      if(area===4)continue
      for(const node of page.elements) {
        if(node.hidden)continue
        const label=node.placement==='header'?node.children?.find(n=>!n.hidden&&n.text):undefined
        ui.pane_node(area,node.kind,node.placement||'',node.placement==='header'?label?.text||'':node.text||'',
          node.identifier||'',node.selected!=null,!!node.selected,label?.font?.family||'')
      }
    }
    ui.pane_finish()
  }
  select(x:number){this.ui.select_pane(fixed(x))}
  position(area=this.active){return points(this.ui.pane_scroll(area))}
  pan(value:number){this.ui.pane_pan(fixed(value))}
  limit(area:Area,max:number){this.ui.pane_bound(area,fixed(max))}
  reset(){this.ui.pane_reset()}
}
