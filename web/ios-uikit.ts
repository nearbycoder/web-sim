import {canvas,drawing,oilCall,oilPin} from './ios-draw'
import {fixed} from './ios-oil'
import {loadPicture} from './launcher'
import type {Scene,SceneArgs} from './ios-scene'
import type {Rect} from './paint'
import type {Point} from './types'

export function spriteTarget(scene:Scene,point:Point):number {
  return oilCall(canvas.sprite_target,scene,point)
}

// The guest supplies layoutSubviews' window coordinates. Oil clips the
// visible area before sending the matching label and target to Canvas.
export function iosUIKit({paint:p,scene,dark,pressed,activate,animate,repaint,images}:SceneArgs):number {
  const texts:string[]=[],labels:string[]=[],colors:string[]=[],actions:number[]=[],icons:string[]=[],targets:{id:number,r:Rect}[]=[]
  const pictures={
    texture({texture,bounds:b}:{texture:string,bounds:Rect}) {
      const src=images?.[texture]
      const image=typeof src==='string'&&loadPicture(src,repaint)
      if(image)p.image(image,b.x,b.y,b.width,b.height)
    },
  }
  drawing(p,ui=>ui.paint_uikit(oilPin(scene),fixed(p.m.width),fixed(p.m.height),dark,oilPin(pressed),
    oilPin(texts),oilPin(labels),oilPin(colors),oilPin(actions),oilPin(icons),oilPin(pictures)),
    {texts,colors,icons,animate:animate??repaint,target:(id,r)=>targets.push({id,r})})
  for(const {id,r} of targets.reverse())p.hit(labels[id],r.x,r.y,r.width,r.height,()=>activate(actions[id]))
  return 0
}
