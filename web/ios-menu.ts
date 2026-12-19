import type {SceneArgs} from './ios-scene'
import type {IOSGestures,Menu} from './ios-gestures'
import {drawing,oilPin} from './ios-draw'
import {fixed} from './ios-oil'

export function iosMenu({paint:p,dark,pressed,activate}:SceneArgs,menu:Menu) {
  const {m}=p,texts:string[]=[],icons:string[]=[]
  p.controls=[];p.text=[]
  drawing(p,ui=>ui.paint_menu(oilPin(menu),oilPin(pressed),fixed(m.left),fixed(m.width-m.right),fixed(m.top),
    fixed(m.height-m.bottom),dark,oilPin(texts),oilPin(icons)),
    {menu,icons,texts,target:(id,r)=>p.hit(texts[id],r.x,r.y,r.width,r.height,()=>activate(menu.items[id].action!))})
}

export function iosPull({paint:p,dark,repaint}:SceneArgs,gesture:IOSGestures) {
  const animate=drawing(p,ui=>ui.pull_spinner(gesture.refreshX,gesture.refreshTop,fixed(gesture.overscroll),
    fixed(gesture.progress),gesture.refreshing,Math.floor(performance.now()),dark))
  if(animate)repaint()
}
