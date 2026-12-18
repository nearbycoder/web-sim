import type { Display, Quality } from './types'

// Keep layout size fixed. The Unity hosts accept a separate render resolution
// and scale their own pixel insets against it. Never change the device's DP.
export function resolution(display:Display,budget:number) {
  const scale=Math.min(1,Math.sqrt(budget/(display.px*display.py)))
  return {
    w:Math.round(display.px*scale),
    h:Math.round(display.py*scale),
    scale:display.scale*scale,
  }
}

export class Resolution {
  private limit=Infinity
  private last=0
  private count=0
  private peak=0
  private software=false
  private ceiling=0
  private previous=0
  private stopped=false
  private warmup=0
  mode:Quality='auto'

  setup(mode:Quality,software:boolean) {
    this.mode=mode
    this.software=software
    this.ceiling=software?420_000:5_800_000
    this.limit=mode==='native'?Infinity:mode==='fast' ? (software?155_000:570_000) : (software?240_000:1_650_000)
    this.peak=this.previous=0
    this.stopped=false
    this.reset()
  }
  get pixels() { return this.limit }
  reset() {
    this.warmup=performance.now()+550
    this.last=this.count=0
  }
  frame(now:number,display:Display) {
    if (this.mode!=='auto' || this.stopped || now<this.warmup || document.hidden) return false
    if (!this.last || now-this.last>2400) {this.last=now;this.count=0;return false}
    this.count++
    const elapsed=now-this.last
    if (elapsed<900) return false
    const fps=this.count*1000/elapsed
    this.peak=Math.max(this.peak,fps)
    this.count=0
    this.last=now
    const pixels=Math.min(display.px*display.py,this.limit)
    const goal=this.peak>70?120:60
    let next=pixels
    if (fps<goal*.91) {
      next=Math.max(this.software?150000:330000,pixels*Math.max(.55,fps/goal))
    } else if (fps>goal*1.12) {
      next=Math.min(this.ceiling,pixels*1.18,display.px*display.py)
    } else return false
    if (Math.abs(next/pixels-1)<.1) return false
    if (this.previous && fps/this.previous<1.05 && next<pixels) {
      // A CPU or refresh-rate limit cannot be fixed with fewer pixels.
      this.stopped=true
      return false
    }
    this.previous=next<pixels ? fps : 0
    this.limit=next
    this.reset()
    return true
  }
}
