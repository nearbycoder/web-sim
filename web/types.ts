import type { devices, metrics } from '../runtime/devices.mjs';

export type Device = (typeof devices)[number]
export type Display = ReturnType<typeof metrics>
export type App = {
  id: string
  version: string
  title: string
  bundle: string
  source: string
  icon?: string
  engine: string
  targets: string[]
  landscapeOnly?: boolean
  revision?: string
  hashes?: Record<string,string>
  files?: string[]
}
export type Launch = {
  app: App
  mount: HTMLElement
  device: Device
  display: Display
  muted: boolean
  ready: () => void
  frame: () => void
  source: () => void
  error: (message: string) => void
  notice: (message: string) => void
  home: () => void
  request: (permission: string, reply:(granted:boolean)=>void) => void
  post: (title:string,body:string,data?:Record<string,unknown>)=>void
  log: (kind:string,value:unknown)=>void
}
export type Point = { x: number, y: number }
export type Quality = 'auto'|'native'|'fast'
export type Control = Point & { width: number, height: number, label: string, disabled?: boolean }
export type Inspection = { text: string[], controls: Control[], description?: string }
export type Touch = (action: 'down' | 'move' | 'up', point: Point) => void
export type Session = {
  dispose: () => void
  sound: (muted: boolean) => void
  resize: (device: Device, display: Display) => void
  capture: () => HTMLCanvasElement | null
  snapshot?: () => Promise<HTMLCanvasElement>
  quality?: (mode?:Quality)=>{mode:Quality,renderer:string}
  restart: () => void
  key: (code: string, up?: boolean) => void
  text?: (value: string) => void
  inspect?: () => Inspection
  touch: Touch
  scroll?: (dy:number,dx:number,at?:Point)=>void
  cancel?: ()=>void
  event?: (type:string, value?:string)=>void
  options?: () => HTMLElement
}
