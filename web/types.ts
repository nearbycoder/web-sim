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
  local?: boolean
  programId?: string
  companion?: {id:string,engine:string}
  android?: {
    browserReturns?:{activity:string,scheme:string,host:string,path?:string}[]
    activity:string,application?:string,applicationFlags?:number,processLifecycle?:boolean,widgetProviders?:string[],permissions:string[],internet?:boolean,networkSecurityConfig?:boolean,target:number,dexCount:number,nativeLibraries:number,
    compose:boolean,unity:boolean,requiresSplits:boolean,
  }
  revision?: string
  hashes?: Record<string,string>
  files?: string[]
}
export type Launch = {
  app: App
  /** Initial device permissions. Later decisions arrive through configuration. */
  permissions?: Record<string,string>
  isActive?: () => boolean
  androidIssuers?: Uint8Array[]
  mount: HTMLElement
  device: Device
  display: Display
  muted: boolean
  dark: boolean
  ready: () => void
  frame: () => void
  source: () => void
  error: (message: string) => void
  notice: (message: string) => void
  home: () => void
  request: (permission: string, reply:(granted:boolean)=>void) => void
  post: (title:string,body:string,data?:Record<string,unknown>,badge?:number,identifier?:string)=>boolean|void
  cancelNotification?: (id?:number|string,tag?:string) => void
  log: (kind:string,value:unknown)=>void
}
export type Point = { x: number, y: number }
export type Quality = 'auto'|'native'|'fast'
export type AccessibilityAction = 'click' | 'longClick' | 'scrollForward' | 'scrollBackward'
export type Control = Point & {
  width: number, height: number, label: string, disabled?: boolean,
  role?: string, actions?: AccessibilityAction[]
}
export type Inspection = { text: string[], controls: Control[], description?: string }
export type Touch = (action: 'down' | 'move' | 'up', point: Point) => void
export type Session = {
  dispose: () => void
  sound: (muted: boolean) => void
  resize: (device: Device, display: Display) => void
  hinge?: (angle:number) => void
  darkMode?: () => boolean
  /** Frame dimensions without compositing, pixel copies or a GPU readback. */
  framebuffer?: () => {width:number,height:number} | null
  capture: () => HTMLCanvasElement | null
  snapshot?: (maxWidth?:number) => Promise<HTMLCanvasElement>
  quality?: (mode?:Quality)=>{mode:Quality,renderer:string}
  restart: () => void
  key: (code: string, up?: boolean) => void
  text?: (value: string) => void
  inspect?: () => Inspection
  accessibilityAction?: (label:string, action:AccessibilityAction) => boolean
  touch: Touch
  multiTouch?: () => boolean
  secondTouch?: (action:'down'|'move'|'up'|'cancel',point:Point) => void
  cancelFirst?: () => void
  scroll?: (dy:number,dx:number,at?:Point)=>void
  cancel?: ()=>void
  event?: (type:string, value?:string)=>void
  options?: () => HTMLElement
}
