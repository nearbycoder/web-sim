import {drawing} from './ios-draw'
import type {Paint} from './paint'

export function iosSymbol(p:Paint,name:string,x:number,y:number,size:number,color:string):boolean {
  const c=p.ctx
  c.save()
  try {
    c.translate(x,y)
    c.scale(size/24,size/24)
    c.strokeStyle=c.fillStyle=color
    c.lineJoin=c.lineCap='round'
    return drawing(p,api=>api.mark(name.length<128?name:''))
  } finally {c.restore()}
}
