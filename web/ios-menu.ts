import type {SceneArgs} from './ios-scene'
import type {IOSGestures,Menu} from './ios-gestures'
import {drawing,oilPin} from './ios-draw'
import {fixed} from './ios-oil'
import makeMenuCore from '../runtime/wasm/web-ios-menu-core.mjs'

const menuCore=makeMenuCore({})

export function iosMenu({paint:p,dark,pressed,activate}:SceneArgs,menu:Menu,progress=1,interactive=true) {
  const {m}=p,texts:string[]=[],icons:string[]=[]
  const savedControls=interactive?undefined:p.controls.slice()
  const savedText=interactive?undefined:p.text.slice()
  p.controls=[];p.text=[]
  const a=menu.anchor,b=menu.bounds
  const animated=menuCore.menu_begin_transform(progress,!!a,a?.x??0,a?.y??0,a?.width??0,a?.height??0,
    !!b,b?.x??0,b?.y??0,b?.width??0,m.width,m.right,m.top)
  if(animated){
    const alpha=menuCore.menu_transform_value(0)
    const scale=menuCore.menu_transform_value(1)
    const ox=menuCore.menu_transform_value(2)
    const oy=menuCore.menu_transform_value(3)
    if(p.save)p.save();else p.ctx.save()
    if(p.setAlpha)p.setAlpha(alpha);else p.ctx.globalAlpha=alpha
    p.ctx.translate(ox,oy)
    p.ctx.scale(scale,scale)
    p.ctx.translate(-ox,-oy)
  }
  try {
    drawing(p,ui=>ui.paint_menu(oilPin(menu),oilPin(pressed),fixed(m.left),fixed(m.width-m.right),fixed(m.top),
      fixed(m.height-m.bottom),dark,oilPin(texts),oilPin(icons)),
      {menu,icons,texts,target:(id,r)=>{if(interactive)p.hit(texts[id],r.x,r.y,r.width,r.height,()=>activate(menu.items[id].action!))}})
  } finally {
    if(animated){if(p.restore)p.restore();else p.ctx.restore()}
    if(!interactive){p.controls=savedControls!;p.text=savedText!}
  }
}

export function iosPull({paint:p,dark,repaint}:SceneArgs,gesture:IOSGestures) {
  const animate=drawing(p,ui=>ui.pull_spinner(gesture.refreshX,gesture.refreshTop,fixed(gesture.overscroll),
    fixed(gesture.progress),gesture.refreshing,Math.floor(performance.now()),dark))
  if(animate)repaint()
}
