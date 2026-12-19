import type {SceneArgs,Element} from './ios-scene'
import {textRevision} from './ios-text'
import {project,type Frame} from './ios-handles'
import {canvas,oilCall,oilValue} from './ios-draw'
import {fixed} from './ios-oil'

export function iosAlert(args:SceneArgs) {
  const alert=args.scene.alert!
  args.paint.controls=[];args.paint.text=[]
  project(args,alert,a=>a.prepare_alert_scene(),a=>a.paint_alert(alert.kind==='dialog'))
}

export const rowTitle=(n:Element):string=>oilValue(canvas.node_row_title,n)
export const fragmentTraits=(n:Element):number=>oilCall(canvas.fragment_traits,n)
export function formItem(f:Frame,index:number,child:number,role:number,_shapes?:BigUint64Array):number {
  return f.run(a=>a.form_item_at(index,child,role))
}

// A sheet owns the entire focus and hit-test order. Lower layers remain
// visible through the scrim but cannot consume touches or scroll with it.
type Pane={x:number,width:number,rail:boolean}
export function iosSheet(args:SceneArgs,level:number,pane?:Pane) {
  if(!pane){args.paint.controls=[];args.paint.text=[]}
  return project(args,level,a=>a.prepare_sheet(level,!!pane,!!pane?.rail,args.scene.tree.length),
    a=>a.paint_sheet(fixed(pane?.x||0),fixed(pane?.width||0),args.scrolls?.expanded,
      fixed(args.sheetOffset||0),!!args.scene.alert,textRevision))
}
