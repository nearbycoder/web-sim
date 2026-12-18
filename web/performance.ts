// Count delivered frames separately from rAF opportunities. A static Swift view
// can legitimately produce zero frames for the entire measurement interval.
export const delay = (ms:number) => new Promise<void>(resolve => setTimeout(resolve,ms))

export class FrameMeter {
  private rendered = 0
  private produced = 0
  private last = 0
  private intervals?: number[]
  private start = performance.now()
  private count = 0
  fps = 0

  source() { this.produced++ }
  frame() {
    const now = performance.now()
    this.rendered++
    if (this.last && this.intervals) this.intervals.push(now - this.last)
    this.last = now
    this.count++
    if (now - this.start < 1000) return
    this.fps = Math.round(1000 * this.count / (now-this.start))
    this.start = now
    this.count = 0
    const counter = document.getElementById('fps')
    if (counter) counter.textContent = this.fps + ' fps'
  }

  async sample(duration:number) {
    const start = performance.now()
    const base = this.rendered, produced = this.produced
    let ticks = 0, raf = 0
    const frames = this.intervals = [] as number[]
    this.last = 0
    const tick = () => { ticks++; raf = requestAnimationFrame(tick) }
    raf = requestAnimationFrame(tick)
    await delay(duration)
    cancelAnimationFrame(raf)
    this.intervals = undefined
    const elapsed = performance.now() - start
    const perSecond = (n:number) => Math.round(n*10000/elapsed)/10
    frames.sort((a,b) => a-b)
    const percentile = (q:number) => frames.length ? Math.round(frames[Math.floor(q*(frames.length-1))]*100)/100 : null
    return {
      elapsedMs:Math.round(elapsed), frames:this.rendered - base,
      deliveredFps:perSecond(this.rendered - base), sourceFps:perSecond(this.produced-produced),
      browserRafHz:perSecond(ticks), medianFrameMs:percentile(.5), p95FrameMs:percentile(.95),
      over25ms:frames.filter(n=>n>25).length, visible:document.visibilityState === 'visible',
    }
  }
}
