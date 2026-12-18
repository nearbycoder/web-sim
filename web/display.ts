import type { Display } from './types'

type Oil = {
  fit: (vw:bigint, vh:bigint, w:bigint, h:bigint) => bigint
  project: (offset:bigint, extent:bigint, pixels:bigint) => bigint
  safe_extent: (size:bigint, start:bigint, end:bigint) => bigint
  inner_panel: (degrees:bigint, wasOpen:number) => number
  pixels_to_points: (pixels:bigint, dpi:bigint) => bigint
}
let oil: Oil
const length = (css: number) => BigInt(Math.max(0,Math.round(css * 1024)))
export async function loadDisplay() {
  const { instance } = await WebAssembly.instantiateStreaming(fetch('/display.wasm'))
  oil = instance.exports as unknown as Oil
}
export function fit(vw: number, vh: number, width: number, height: number) {
  return Number(oil.fit(length(vw),length(vh),length(width),length(height))) / 1_000_000
}
export function project(offset: number, extent: number, pixels: number) {
  return Number(oil.project(length(offset),length(extent),BigInt(pixels)))
}
export function contentSize(m: Display) {
  const w = m.dpi ? Number(oil.pixels_to_points(BigInt(m.px),BigInt(m.dpi))) : m.width
  const h = m.dpi ? Number(oil.pixels_to_points(BigInt(m.py),BigInt(m.dpi))) : m.height
  return {
    width: Number(oil.safe_extent(BigInt(w),BigInt(m.left),BigInt(m.right))),
    height: Number(oil.safe_extent(BigInt(h),BigInt(m.top),BigInt(m.bottom))),
  }
}
export function innerPanel(angle: number, open: boolean) {
  return !!oil.inner_panel(BigInt(Math.round(angle)),open ? 1 : 0)
}
