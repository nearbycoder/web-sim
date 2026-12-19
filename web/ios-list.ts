import {project} from './ios-handles'
import {fixed} from './ios-oil'
import {textRevision} from './ios-text'
import {type SceneArgs,type Scene} from './ios-scene'

export function iosDetail(args:SceneArgs) {
  return project(args,iosDetail,a=>a.prepare_pane(args.scene.tree.length,false),a=>a.paint_detail())
}

// A cached list holds only static row descriptions. The visible controls,
// newly revealed swipe actions, and current draft belong to this paint.
export function iosList(args:SceneArgs,page:Scene['tree'][number]) {
  return project(args,page,(a,f)=>a.prepare_list(f.plan.append(page.elements)),
    a=>a.paint_list(fixed(page.columnWidth||0),page.column==='sidebar',
      args.scene.canGoBack,!!args.scene.menu,!!args.scene.alert,!!page.refreshable,page.refreshID||0,
      args.swipe?.id||0,fixed(args.swipe?.offset||0),textRevision))
}
