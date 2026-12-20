import type {Element,SceneArgs} from './ios-scene'
import {Frame,prepared,project} from './ios-handles'
import {canvas,oilCall} from './ios-draw'
import {fixed} from './ios-oil'

export const contentTraits=(n:Element):number=>oilCall(canvas.content_traits,n)

const thumbnails=new WeakMap<Pick<Element,'thumbnail'>,HTMLImageElement>()
export function preview(item:Pick<Element,'thumbnail'>,ready:()=>void) {
  let value=thumbnails.get(item)
  if(!value&&item.thumbnail?.startsWith('data:image/png;base64,')){
    value=new Image()
    value.onload=ready
    value.src=item.thumbnail
    thumbnails.set(item,value)
  }
  return value?.complete&&value.naturalWidth?value:undefined
}

export function panelRail(args:SceneArgs) {
  return prepared(args,panelRail,()=>{
    const {m}=args.paint,f=new Frame(args)
    const enabled=f.run(a=>a.can_rail(fixed(m.right),fixed(m.height))&&a.prepare_pane(args.scene.tree.length,true))
    return enabled?f.plan.sections[0].map(id=>f.plan.refs[id]):[]
  })
}

export function iosActionRail(args:SceneArgs,trailing:Element[]) {
  const f=new Frame(args),{m}=args.paint
  f.run(a=>a.paint_rail(f.plan.append(trailing),fixed(m.width),fixed(m.height),args.dark))
}
export function iosContentBar(args:SceneArgs) {
  const {tree,canGoBack}=args.scene
  return project(args,tree,(a,f)=>a.prepare_document(tree.length,f.plan.append(args.panelWidth?panelRail(args):[])),
    a=>a.paint_document(!!canGoBack))
}
