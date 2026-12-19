import type {SceneArgs} from './ios-scene'
import type {IOSGestures,Menu} from './ios-gestures'
import {drawing,oilPin} from './ios-draw'
import {fixed} from './ios-oil'

export function iosMenu({paint:p,dark,pressed,activate}:SceneArgs,menu:Menu,progress=1,interactive=true) {
  const {m}=p,texts:string[]=[],icons:string[]=[]
  const savedControls=interactive?undefined:p.controls.slice()
  const savedText=interactive?undefined:p.text.slice()
  p.controls=[];p.text=[]
  const animated=progress<0.999||progress>1.001
  if(animated){
    const alpha=Math.max(0,Math.min(1,progress*1.25))
    const scale=0.82+0.18*progress
    const a=menu.anchor,b=menu.bounds
    const ox=a?a.x+a.width/2:b?b.x+b.width:m.width-m.right-22
    const oy=a?a.y+a.height/2:b?b.y:m.top+22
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
