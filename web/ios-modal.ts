import type {SceneArgs,Element} from './ios-scene'
import {textRevision} from './ios-text'
import {project,type Frame} from './ios-handles'
import {canvas,oilCall,oilValue} from './ios-draw'
import {fixed} from './ios-oil'
import makeMenuCore from '../runtime/wasm/web-ios-menu-core.mjs'

const menuCore=makeMenuCore({})

export function iosAlert(args:SceneArgs) {
  const alert=args.scene.alert!,p=args.paint
  const progress=args.alertProgress??1
  p.controls=[];p.text=[]
  const dialog=alert.kind==='dialog'
  const animated=menuCore.modal_begin_geometry(dialog?1:0,progress,p.m.width,p.m.height,
    p.m.top,p.m.bottom,p.m.left,p.m.right,args.keyboardHeight??0)
  if(animated){
    const clamped=menuCore.modal_layout_value(0)
    const scrim=menuCore.modal_layout_value(1)
    const slideY=menuCore.modal_layout_value(2)
    if(dialog){
      if(slideY>0)p.box(0,0,p.m.width,slideY,0,'rgba(0,0,0,'+scrim.toFixed(3)+')')
      if(p.save)p.save();else p.ctx.save()
      if(p.setAlpha)p.setAlpha(clamped);else p.ctx.globalAlpha=clamped
      p.ctx.translate(0,slideY)
    }else{
      const scale=menuCore.modal_layout_value(3)
      const ox=menuCore.modal_layout_value(4),oy=menuCore.modal_layout_value(5)
      if(p.save)p.save();else p.ctx.save()
      if(p.setAlpha)p.setAlpha(clamped);else p.ctx.globalAlpha=clamped
      p.ctx.translate(ox,oy)
      p.ctx.scale(scale,scale)
      p.ctx.translate(-ox,-oy)
    }
  }
  try {
    project(args,alert,a=>a.prepare_alert_scene(),a=>a.paint_alert(alert.kind==='dialog'))
  } finally {
    if(animated){if(p.restore)p.restore();else p.ctx.restore()}
  }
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
  const p=args.paint
  if(!pane){p.controls=[];p.text=[]}
  const progress=pane?1:(args.sheetProgress??1)
  const animated=menuCore.modal_begin_geometry(pane?3:2,progress,p.m.width,p.m.height,
    p.m.top,p.m.bottom,p.m.left,p.m.right,args.keyboardHeight??0)
  if(animated){
    const clamped=menuCore.modal_layout_value(0)
    const scrim=menuCore.modal_layout_value(1)
    const slideY=menuCore.modal_layout_value(2)
    if(slideY>0)p.box(0,0,p.m.width,slideY,0,'rgba(0,0,0,'+scrim.toFixed(3)+')')
    if(p.save)p.save();else p.ctx.save()
    if(p.setAlpha)p.setAlpha(clamped);else p.ctx.globalAlpha=clamped
    p.ctx.translate(0,slideY)
  }
  try {
    return project(args,level,a=>a.prepare_sheet(level,!!pane,!!pane?.rail,args.scene.tree.length),
      a=>a.paint_sheet(fixed(pane?.x||0),fixed(pane?.width||0),args.scrolls?.expanded,
        fixed(args.sheetOffset||0),!!args.scene.alert,textRevision))
  } finally {
    if(animated){if(p.restore)p.restore();else p.ctx.restore()}
  }
}
