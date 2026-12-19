import {drawing,oilPin} from './ios-draw'
import {fixed} from './ios-oil'
import type {SceneArgs} from './ios-scene'
import type {Rect} from './paint'

// The guest supplies layoutSubviews' window coordinates. Oil clips the
// visible area before sending the matching label and target to Canvas.
export function iosUIKit({paint:p,scene,dark,pressed,activate,animate,repaint}:SceneArgs):number {
  const texts:string[]=[],labels:string[]=[],colors:string[]=[],actions:number[]=[],icons:string[]=[],targets:{id:number,r:Rect}[]=[]
  drawing(p,ui=>ui.paint_uikit(oilPin(scene),fixed(p.m.width),fixed(p.m.height),dark,oilPin(pressed),
    oilPin(texts),oilPin(labels),oilPin(colors),oilPin(actions),oilPin(icons)),
    {texts,colors,icons,animate:animate??repaint,target:(id,r)=>targets.push({id,r})})
  for(const {id,r} of targets.reverse())p.hit(labels[id],r.x,r.y,r.width,r.height,()=>activate(actions[id]))
  return 0
}
