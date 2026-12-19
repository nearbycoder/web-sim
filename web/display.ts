import { deviceRules } from '../runtime/devices.mjs'
import type { Display } from './types'

// DOM measurements are fractional CSS pixels. Use the raw Wasm path for
// pointer events, avoiding argument arrays and strings on every move.
const length = (css:number) => BigInt(Math.max(0,Math.round(css*1024)))
export function project(offset:number,extent:number,pixels:number) {
  return Number(deviceRules.raw.project(length(offset),length(extent),BigInt(pixels)))
}
export function contentSize(m:Display) {
  return {
    width:deviceRules.safe_extent(m.width,m.left,m.right),
    height:deviceRules.safe_extent(m.height,m.top,m.bottom),
  }
}
