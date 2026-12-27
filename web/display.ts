import makeWebResolutionCore from '../runtime/wasm/web-resolution-core.mjs'
import type { Display } from './types'

const resolutionCore = makeWebResolutionCore({})

export type SafeArea = {
  top: number
  right: number
  bottom: number
  left: number
  width: number
  height: number
}

// DOM measurements are fractional CSS pixels. The fixed-point length and
// projection stay in the pure Blood Wasm engine, avoiding argument arrays and
// strings on every pointer move.
export function project(offset:number,extent:number,pixels:number) {
  return Number(resolutionCore.project(
    resolutionCore.css_length(offset),
    resolutionCore.css_length(extent),
    BigInt(pixels),
  ))
}
export function contentSize(m:Display) {
  return {
    width:Number(resolutionCore.safe_extent(m.width,m.left,m.right)),
    height:Number(resolutionCore.safe_extent(m.height,m.top,m.bottom)),
  }
}
export function safeArea(m:Display): SafeArea {
  return JSON.parse(String(resolutionCore.safe_area_json(
    m.width, m.height, m.top, m.right, m.bottom, m.left,
  ))) as SafeArea
}
export function projectPoint(x:number, y:number, m:Display) {
  return JSON.parse(String(resolutionCore.project_point_json(
    x, y, m.width, m.height, m.px, m.py,
  ))) as { x:number, y:number }
}
export const pointsToPixels = (points:number, scale:number): number =>
  Number(resolutionCore.point_to_pixel(points, scale))
export const pixelsToPoints = (pixels:number, scale:number): number =>
  Number(resolutionCore.pixel_to_point(pixels, scale))
export const bezelSize = (scale:number, isPad:boolean): number =>
  Number(resolutionCore.bezel_size(scale, isPad))
export const bezelFrameWidth = (
  screenWidth:number, scale:number, isPad:boolean, isHome:boolean, landscape:boolean,
): number => Number(resolutionCore.bezel_frame_width(screenWidth, scale, isPad, isHome, landscape))
export const bezelFrameHeight = (
  screenHeight:number, scale:number, isPad:boolean, isHome:boolean, landscape:boolean,
): number => Number(resolutionCore.bezel_frame_height(screenHeight, scale, isPad, isHome, landscape))
