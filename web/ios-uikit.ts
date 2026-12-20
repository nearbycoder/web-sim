import {canvas,drawing,oilCall,oilPin} from './ios-draw'
import {fixed} from './ios-oil'
import {loadPicture} from './launcher'
import type {Scene,SceneArgs} from './ios-scene'
import type {Rect} from './paint'
import type {Point} from './types'

export function spriteTarget(scene:Scene,point:Point):number {
  return oilCall(canvas.sprite_target,scene,point)
}

// Keep lazy decodes scoped to this verified program. A guest supplies only
// a key into the installed resources, never a fetch URL or host filename.
export function bundlePictures(resources:Record<string,string>,repaint:()=>void) {
  const pictures=new Map<string,HTMLImageElement>()
  return (key:string)=>{
    let image=pictures.get(key)
    if(!image) {
      if(!Object.hasOwn(resources,key)||typeof resources[key]!=='string'||!/\.png$/i.test(key))return
      image=new Image()
      pictures.set(key,image)
      image.onload=repaint
      image.src='data:image/png;base64,'+resources[key]
    }
    if(image.complete&&image.naturalWidth)return image
  }
}

// The guest supplies layoutSubviews' window coordinates. Oil clips the
// visible area before sending the matching label and target to Canvas.
export function iosUIKit({paint:p,scene,dark,pressed,activate,animate,repaint,images,bundleImage}:SceneArgs):number {
  const texts:string[]=[],labels:string[]=[],colors:string[]=[],actions:number[]=[],icons:string[]=[],targets:{id:number,r:Rect}[]=[]
  const pictures={
    texture(node:{texture:string,bounds:Rect,textureBounds?:Rect,bundleImage?:boolean}) {
      const src=images?.[node.texture],b=node.textureBounds??node.bounds
      const image=node.bundleImage ? bundleImage?.(node.texture) : typeof src==='string'&&loadPicture(src,repaint)
      if(image)p.image(image,b.x,b.y,b.width,b.height)
    },
  }
  drawing(p,ui=>ui.paint_uikit(oilPin(scene),fixed(p.m.width),fixed(p.m.height),dark,oilPin(pressed),
    oilPin(texts),oilPin(labels),oilPin(colors),oilPin(actions),oilPin(icons),oilPin(pictures)),
    {texts,colors,icons,animate:animate??repaint,target:(id,r)=>targets.push({id,r})})
  for(const {id,r} of targets.reverse())p.hit(labels[id],r.x,r.y,r.width,r.height,()=>activate(actions[id]))
  return 0
}
