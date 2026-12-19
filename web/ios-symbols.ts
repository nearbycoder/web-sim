import {drawing} from './ios-draw'
import type {Paint} from './paint'

export function iosSymbol(p:Paint,name:string,x:number,y:number,size:number,color:string):boolean {
  const c=p.ctx
  if(p.save)p.save();else c.save()
  try {
    c.translate(x,y)
    c.scale(size/24,size/24)
    if(p.setStroke)p.setStroke(color);else c.strokeStyle=color
    if(p.setFill)p.setFill(color);else c.fillStyle=color
    c.lineJoin='round'
    if(p.setLineCap)p.setLineCap('round');else c.lineCap='round'
    return drawing(p,api=>api.mark(name.length<128?name:''))
  } finally {if(p.restore)p.restore();else c.restore()}
}
