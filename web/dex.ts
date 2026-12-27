import { dexEditor } from './dex-editor'
import { dexPicker } from './dex-picker'
import { webRequest } from './ios-auth'
import makeDexHost from '../runtime/wasm/dexhost.mjs'
import type { apkProgram } from './packages'
import { listAssets, readAsset, readClassResource, readResourceFile, readResourceFont, readResourceXML, refreshResources } from '../runtime/android/package.mjs'
import { openDex } from '../runtime/android/dex.mjs'
import { deviceRules } from '../runtime/devices.mjs'
import { status } from './launcher'
import { Paint } from './paint'
import { performanceRules } from './performance'
import { profileId } from './storage.mjs'
import type { Hardware } from './services'
import type { AccessibilityAction, Inspection, Launch, PinchEvent, Session } from './types'

const MAX_WEBVIEW_ASSET_BYTES = 4 * 1024 * 1024
const MAX_WEBVIEW_TOTAL_INLINED = 6 * 1024 * 1024
const utf8Decoder = new TextDecoder('utf-8')

function assetMime(path: string): string {
  const dot = path.lastIndexOf('.')
  const ext = dot >= 0 ? path.slice(dot + 1).toLowerCase() : ''
  switch (ext) {
    case 'svg': return 'image/svg+xml'
    case 'png': return 'image/png'
    case 'jpg': case 'jpeg': return 'image/jpeg'
    case 'webp': return 'image/webp'
    case 'gif': return 'image/gif'
    case 'css': return 'text/css'
    case 'js': case 'mjs': return 'application/javascript'
    case 'json': return 'application/json'
    case 'html': case 'htm': return 'text/html'
    default: return 'application/octet-stream'
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 12288) {
    out += btoa(String.fromCharCode(...bytes.subarray(i, i + 12288)))
  }
  return out
}

function resolveAndroidAssetPath(ref: string, baseUrl: string): string | undefined {
  const clean = ref.trim().split(/[?#]/)[0]
  if (!clean) return undefined
  const prefix = 'file:///android_asset/'
  let rel: string | undefined
  if (clean.startsWith(prefix)) {
    rel = clean.slice(prefix.length)
  } else if (baseUrl.startsWith(prefix) && !/^(?:[a-z][a-z0-9+.-]*:|\/\/|\/|#)/i.test(clean)) {
    const baseTail = baseUrl.slice(prefix.length).split(/[?#]/)[0]
    const slash = baseTail.lastIndexOf('/')
    const dir = slash >= 0 ? baseTail.slice(0, slash + 1) : ''
    rel = dir + clean
  }
  if (!rel) return undefined
  const parts: string[] = []
  for (const seg of rel.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      if (!parts.length) return undefined
      parts.pop()
    } else parts.push(seg)
  }
  return parts.length ? parts.join('/') : undefined
}

function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value).replace(/<\//g, '<\\/')
}

export function buildAndroidWebViewBridge(id: number, nonce: string, interfaces: readonly string[], url: string): string {
  const safeNonce = safeJsonForScript(nonce)
  const safeIfaces = safeJsonForScript([...interfaces])
  const safeUrl = safeJsonForScript(url || 'about:blank')
  return `(function(){` +
    `var ID=${Number(id)},NONCE=${safeNonce},URL=${safeUrl};` +
    `function makeIface(name){` +
      `return new Proxy(Object.create(null),{` +
        `get:function(_t,prop){` +
          `if(typeof prop!=='string'||prop==='then'||prop==='toJSON')return undefined;` +
          `return function(){` +
            `var args=[];` +
            `for(var i=0;i<arguments.length;i++){` +
              `var a=arguments[i];` +
              `if(a===null||a===undefined)args.push(null);` +
              `else if(typeof a==='string'||typeof a==='number'||typeof a==='boolean')args.push(a);` +
              `else args.push(String(a));` +
            `}` +
            `window.parent.postMessage({__webSimAndroidWV:true,kind:'rpc',id:ID,nonce:NONCE,iface:name,method:prop,args:args},'*');` +
          `};` +
        `}` +
      `});` +
    `}` +
    `function install(names){` +
      `for(var i=0;i<names.length;i++){try{window[names[i]]=makeIface(names[i]);}catch(_){}}` +
    `}` +
    `install(${safeIfaces});` +
    `window.addEventListener('message',function(ev){` +
      `var d=ev&&ev.data;` +
      `if(!d||d.nonce!==NONCE||d.id!==ID)return;` +
      `if(d.__webSimAndroidWVIfaces===true){` +
        `if(d.add&&d.name){try{window[d.name]=makeIface(d.name);}catch(_){}}` +
        `else if(!d.add&&d.name){try{delete window[d.name];}catch(_){}}` +
        `return;` +
      `}` +
      `if(d.__webSimAndroidWVEval!==true)return;` +
      `var json='null';` +
      `try{` +
        `var res=(0,eval)(String(d.script));` +
        `if(res!==undefined){try{var s=JSON.stringify(res);json=s===undefined?'null':s;}catch(_){json='null';}}` +
      `}catch(_){json='null';}` +
      `window.parent.postMessage({__webSimAndroidWV:true,kind:'evalResult',id:ID,nonce:NONCE,evalId:d.evalId,value:json},'*');` +
    `});` +
    `window.addEventListener('DOMContentLoaded',function(){` +
      `window.parent.postMessage({__webSimAndroidWV:true,kind:'meta',id:ID,nonce:NONCE,title:document.title||'',progress:50},'*');` +
    `});` +
    `window.addEventListener('load',function(){` +
      `window.parent.postMessage({__webSimAndroidWV:true,kind:'finish',id:ID,nonce:NONCE,title:document.title||'',url:URL},'*');` +
    `});` +
  `})();`
}

export function resolveAndroidWebViewDocument(
  html: string,
  baseUrl: string,
  readAssetFn: ((path: string) => Uint8Array | undefined) | undefined,
  options: { id: number; nonce: string; interfaces: readonly string[]; url?: string },
): string {
  let remaining = MAX_WEBVIEW_TOTAL_INLINED
  let out = html
  if (readAssetFn) {
    out = out.replace(
      /<script\b([^>]*?)\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))([^>]*)>\s*<\/script>/gi,
      (full, pre, q1, q2, q3, post) => {
        const src = q1 ?? q2 ?? q3 ?? ''
        const path = resolveAndroidAssetPath(src, baseUrl)
        if (!path) return full
        const bytes = readAssetFn(path)
        if (!bytes || bytes.byteLength > MAX_WEBVIEW_ASSET_BYTES || bytes.byteLength > remaining) return full
        remaining -= bytes.byteLength
        const code = utf8Decoder.decode(bytes).replace(/<\/script/gi, '<\\/script')
        const attrs = (pre + post).trim()
        return `<script${attrs ? ' ' + attrs : ''}>${code}</script>`
      },
    )
    out = out.replace(/<link\b([^>]*?)>/gi, (full, attrs) => {
      if (!/\brel\s*=\s*(?:"stylesheet"|'stylesheet'|stylesheet\b)/i.test(attrs)) return full
      const hrefMatch = /\bhref\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(attrs)
      if (!hrefMatch) return full
      const href = hrefMatch[1] ?? hrefMatch[2] ?? hrefMatch[3] ?? ''
      const path = resolveAndroidAssetPath(href, baseUrl)
      if (!path) return full
      const bytes = readAssetFn(path)
      if (!bytes || bytes.byteLength > MAX_WEBVIEW_ASSET_BYTES || bytes.byteLength > remaining) return full
      remaining -= bytes.byteLength
      const cssText = utf8Decoder.decode(bytes).replace(/<\/style/gi, '<\\/style')
      return `<style>${cssText}</style>`
    })
    out = out.replace(
      /<img\b([^>]*?)\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))([^>]*)>/gi,
      (full, pre, q1, q2, q3, post) => {
        const src = q1 ?? q2 ?? q3 ?? ''
        const path = resolveAndroidAssetPath(src, baseUrl)
        if (!path) return full
        const bytes = readAssetFn(path)
        if (!bytes || bytes.byteLength > 1048576 || bytes.byteLength > remaining) return full
        remaining -= bytes.byteLength
        const dataUri = `data:${assetMime(path)};base64,${bytesToBase64(bytes)}`
        return `<img${pre} src="${dataUri}"${post}>`
      },
    )
  }
  const bridge = `<script>${buildAndroidWebViewBridge(options.id, options.nonce, options.interfaces, options.url || baseUrl || 'about:blank')}</script>`
  if (/<head\b[^>]*>/i.test(out)) {
    return out.replace(/<head\b[^>]*>/i, m => m + bridge)
  }
  if (/<html\b[^>]*>/i.test(out)) {
    return out.replace(/<html\b[^>]*>/i, m => m + `<head>${bridge}</head>`)
  }
  return `<!doctype html><html><head>${bridge}</head><body>${out}</body></html>`
}

function webViewNonce(): string {
  const bytes = new Uint8Array(12)
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
  }
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

let nextFontSet = 0
const dexHost = makeDexHost()
const androidActions:AccessibilityAction[] = [0,1,2,3].map(i=>dexHost.action_name(i) as AccessibilityAction)
const caps:CanvasLineCap[] = [0,1,2].map(i=>dexHost.line_cap(i) as CanvasLineCap)
const joins:CanvasLineJoin[] = [0,1,2].map(i=>dexHost.line_join(i) as CanvasLineJoin)
const alignments:CanvasTextAlign[] = [0,1,2].map(i=>dexHost.text_align(i) as CanvasTextAlign)

const cssCache = new Map<number, string>()
function css(argb:number) {
  const key = argb >>> 0
  let cached = cssCache.get(key)
  if (cached !== undefined) return cached
  if (cssCache.size >= 1024) cssCache.clear()
  const rgba = (((key & 0xffffff) << 8) | (key >>> 24)) >>> 0
  cached = '#' + rgba.toString(16).padStart(8, '0')
  cssCache.set(key, cached)
  return cached
}
const sharedRadii = { x: 0, y: 0 }
class CanvasTracker {
  font:string|undefined
  fillStyle:string|CanvasGradient|CanvasPattern|undefined
  strokeStyle:string|CanvasGradient|CanvasPattern|undefined
  lineWidth:number|undefined
  miterLimit:number|undefined
  lineCap:CanvasLineCap|undefined
  lineJoin:CanvasLineJoin|undefined
  textAlign:CanvasTextAlign|undefined
  textBaseline:CanvasTextBaseline|undefined
  direction:CanvasDirection|undefined
  alpha = 1
  shadowOn = false
  appValid = false
  appA = 1; appB = 0; appC = 0; appD = 1; appE = 0; appF = 0
  txValid = false
  txPending = false
  txA = 1; txB = 0; txC = 0; txD = 1; txE = 0; txF = 0
  private sp = 0
  private sNative:boolean[] = []
  private sFont:(string|undefined)[] = []
  private sFill:(string|CanvasGradient|CanvasPattern|undefined)[] = []
  private sStroke:(string|CanvasGradient|CanvasPattern|undefined)[] = []
  private sLw:(number|undefined)[] = []
  private sMl:(number|undefined)[] = []
  private sLc:(CanvasLineCap|undefined)[] = []
  private sLj:(CanvasLineJoin|undefined)[] = []
  private sTa:(CanvasTextAlign|undefined)[] = []
  private sTb:(CanvasTextBaseline|undefined)[] = []
  private sDir:(CanvasDirection|undefined)[] = []
  private sNAlpha:number[] = []
  private sVAlpha:number[] = []
  private sNSh:boolean[] = []
  private sVSh:boolean[] = []
  private sAv:boolean[] = []
  private sAa:number[] = []; private sAb:number[] = []; private sAc:number[] = []
  private sAd:number[] = []; private sAe:number[] = []; private sAf:number[] = []
  private sTv:boolean[] = []
  private sTa2:number[] = []; private sTb2:number[] = []; private sTc2:number[] = []
  private sTd2:number[] = []; private sTe2:number[] = []; private sTf2:number[] = []
  constructor(public ctx:CanvasRenderingContext2D) {}
  reset() {
    this.font = this.fillStyle = this.strokeStyle = undefined
    this.lineWidth = this.miterLimit = undefined
    this.lineCap = this.lineJoin = this.textAlign = this.textBaseline = this.direction = undefined
    this.alpha = 1
    this.shadowOn = false
    this.appValid = this.txValid = this.txPending = false
    this.sp = 0
  }
  private snapshotNative(i:number) {
    this.sNative[i] = true
    this.sFont[i] = this.font
    this.sFill[i] = this.fillStyle
    this.sStroke[i] = this.strokeStyle
    this.sLw[i] = this.lineWidth
    this.sMl[i] = this.miterLimit
    this.sLc[i] = this.lineCap
    this.sLj[i] = this.lineJoin
    this.sTa[i] = this.textAlign
    this.sTb[i] = this.textBaseline
    this.sDir[i] = this.direction
    this.sNAlpha[i] = this.alpha
    this.sNSh[i] = this.shadowOn
    this.sAv[i] = this.appValid
    this.sAa[i] = this.appA; this.sAb[i] = this.appB; this.sAc[i] = this.appC
    this.sAd[i] = this.appD; this.sAe[i] = this.appE; this.sAf[i] = this.appF
    this.ctx.save()
  }
  // Virtual save: avoids native ctx.save() until clip/blend/untracked transform needs it.
  save() {
    const i = this.sp++
    this.sNative[i] = false
    this.sVAlpha[i] = this.alpha
    this.sVSh[i] = this.shadowOn
    this.sTv[i] = this.txValid
    this.sTa2[i] = this.txA; this.sTb2[i] = this.txB; this.sTc2[i] = this.txC
    this.sTd2[i] = this.txD; this.sTe2[i] = this.txE; this.sTf2[i] = this.txF
  }
  saveNative() {
    const i = this.sp++
    this.sVAlpha[i] = this.alpha
    this.sVSh[i] = this.shadowOn
    this.sTv[i] = this.txValid
    this.sTa2[i] = this.txA; this.sTb2[i] = this.txB; this.sTc2[i] = this.txC
    this.sTd2[i] = this.txD; this.sTe2[i] = this.txE; this.sTf2[i] = this.txF
    this.snapshotNative(i)
  }
  ensureNativeSave() {
    if (this.sp > 0 && !this.sNative[this.sp - 1]) {
      this.snapshotNative(this.sp - 1)
    }
  }
  restore() {
    if (this.sp > 0) {
      const i = --this.sp
      const wasNative = this.sNative[i]
      if (wasNative) {
        this.ctx.restore()
        this.font = this.sFont[i]
        this.fillStyle = this.sFill[i]
        this.strokeStyle = this.sStroke[i]
        this.lineWidth = this.sLw[i]
        this.miterLimit = this.sMl[i]
        this.lineCap = this.sLc[i]
        this.lineJoin = this.sLj[i]
        this.textAlign = this.sTa[i]
        this.textBaseline = this.sTb[i]
        this.direction = this.sDir[i]
        this.alpha = this.sNAlpha[i]
        this.shadowOn = this.sNSh[i]
        this.appValid = this.sAv[i]
        this.appA = this.sAa[i]; this.appB = this.sAb[i]; this.appC = this.sAc[i]
        this.appD = this.sAd[i]; this.appE = this.sAe[i]; this.appF = this.sAf[i]
      }
      const targetAlpha = this.sVAlpha[i]
      if (this.alpha !== targetAlpha) {
        this.ctx.globalAlpha = targetAlpha
        this.alpha = targetAlpha
      }
      if (this.shadowOn && !this.sVSh[i]) {
        this.ctx.shadowColor = 'transparent'
        this.ctx.shadowBlur = 0
        this.shadowOn = false
      }
      this.txValid = this.sTv[i]
      this.txA = this.sTa2[i]; this.txB = this.sTb2[i]; this.txC = this.sTc2[i]
      this.txD = this.sTd2[i]; this.txE = this.sTe2[i]; this.txF = this.sTf2[i]
      this.txPending = this.txValid && (!this.appValid ||
        this.txA !== this.appA || this.txB !== this.appB || this.txC !== this.appC ||
        this.txD !== this.appD || this.txE !== this.appE || this.txF !== this.appF)
    } else {
      this.ctx.restore()
      this.reset()
    }
  }
  mulAlpha(factor:number) {
    if (factor !== 1) {
      this.alpha *= factor
      this.ctx.globalAlpha = this.alpha
    }
  }
  setAlpha(a:number) {
    if (this.alpha !== a) {
      this.alpha = a
      this.ctx.globalAlpha = a
    }
  }
  deferTransform(a:number,b:number,c:number,d:number,e:number,f:number) {
    this.txA = a; this.txB = b; this.txC = c; this.txD = d; this.txE = e; this.txF = f
    this.txValid = true
    this.txPending = !this.appValid ||
      a !== this.appA || b !== this.appB || c !== this.appC ||
      d !== this.appD || e !== this.appE || f !== this.appF
  }
  flushTx() {
    if (this.txPending) {
      this.ctx.setTransform(this.txA,this.txB,this.txC,this.txD,this.txE,this.txF)
      this.appA = this.txA; this.appB = this.txB; this.appC = this.txC
      this.appD = this.txD; this.appE = this.txE; this.appF = this.txF
      this.appValid = true
      this.txPending = false
    }
  }
  setTransformImmediate(a:number,b:number,c:number,d:number,e:number,f:number) {
    this.txA = a; this.txB = b; this.txC = c; this.txD = d; this.txE = e; this.txF = f
    this.txValid = true
    if (!this.appValid || a !== this.appA || b !== this.appB || c !== this.appC ||
        d !== this.appD || e !== this.appE || f !== this.appF) {
      this.ctx.setTransform(a,b,c,d,e,f)
      this.appA = a; this.appB = b; this.appC = c; this.appD = d; this.appE = e; this.appF = f
      this.appValid = true
    }
    this.txPending = false
  }
  resetTransform() {
    this.ctx.resetTransform()
    this.appA = 1; this.appB = 0; this.appC = 0; this.appD = 1; this.appE = 0; this.appF = 0
    this.appValid = true
    this.txValid = false
    this.txPending = false
  }
  markTransformUnknown() {
    this.appValid = this.txValid = this.txPending = false
  }
  setFont(v:string) { if (this.font !== v) { this.ctx.font = v; this.font = v } }
  setFill(v:string|CanvasGradient|CanvasPattern) { if (this.fillStyle !== v) { this.ctx.fillStyle = v; this.fillStyle = v } }
  setStroke(v:string|CanvasGradient|CanvasPattern) { if (this.strokeStyle !== v) { this.ctx.strokeStyle = v; this.strokeStyle = v } }
  setLineWidth(v:number) { if (this.lineWidth !== v) { this.ctx.lineWidth = v; this.lineWidth = v } }
  setMiterLimit(v:number) { if (this.miterLimit !== v) { this.ctx.miterLimit = v; this.miterLimit = v } }
  setLineCap(v:CanvasLineCap) { if (this.lineCap !== v) { this.ctx.lineCap = v; this.lineCap = v } }
  setLineJoin(v:CanvasLineJoin) { if (this.lineJoin !== v) { this.ctx.lineJoin = v; this.lineJoin = v } }
  setTextAlign(v:CanvasTextAlign) { if (this.textAlign !== v) { this.ctx.textAlign = v; this.textAlign = v } }
  setTextBaseline(v:CanvasTextBaseline) { if (this.textBaseline !== v) { this.ctx.textBaseline = v; this.textBaseline = v } }
  setDirection(v:CanvasDirection) { if (this.direction !== v) { this.ctx.direction = v; this.direction = v } }
}
const trackers = new WeakMap<CanvasRenderingContext2D, CanvasTracker>()
function trackerFor(ctx:CanvasRenderingContext2D) {
  let t = trackers.get(ctx)
  if (!t) { t = new CanvasTracker(ctx); trackers.set(ctx, t) }
  return t
}
const cleanCanvases = new WeakSet<HTMLCanvasElement>()

// A task runs its own bounded Oil/Wasm VM. Paint uses logical points,
// while the Android view hierarchy and the Session API use native pixels.
export function dexActivity(launch:Launch, dex:Uint8Array|Uint8Array[], resources?:Awaited<ReturnType<typeof apkProgram>>['resources'],
  preferences?:Parameters<typeof openDex>[5] & {clear?:()=>Promise<void>, dispose?:()=>Promise<void>}): Session {
  const surface = document.createElement('canvas')
  surface.setAttribute('aria-label', launch.app.title + ' on Android')
  let display = launch.display
  let permissions = launch.permissions
  let hardware:Hardware = {
    battery:87, charging:false, online:true, dark:launch.dark, wifi:true, airplane:false,
    fontScale:1, reduceMotion:false, quiet:false, latitude:0, longitude:0,
  }
  let disposed = false, failed = false, paused = false
  let executing = false
  let paint:Paint
  let mainState:CanvasTracker
  // Android lays out native pixels from an alphabetic baseline. The
  // visible panel also draws widgets with textBaseline='middle' and a
  // density transform. Never borrow its current paint state for layout.
  let measureContext: CanvasRenderingContext2D | undefined
  let measureFont = ''
  let fontProbe: TextMetrics | undefined
  const fontSpecCache = new Map<string, string>()
  const measureCache = new Map<string, number>()
  function clearTextCaches() {
    fontSpecCache.clear()
    measureCache.clear()
    measureFont = ''
    fontProbe = undefined
  }
  function textMetrics(size:number,bold:boolean,face?:number) {
    if (!measureContext) {
      const canvas = document.createElement('canvas')
      if (canvas !== surface) canvas.width = canvas.height = 1
      measureContext = canvas.getContext('2d')!
      measureContext.textBaseline = 'alphabetic'
      measureFont = ''
    }
    const spec = fontSpec(size,bold,face)
    if (measureFont !== spec) {
      measureContext.font = spec
      measureFont = spec
    }
    return measureContext
  }
  let inspection:Inspection = {text:[], controls:[]}
  let virtual:ReturnType<ReturnType<typeof openDex>['accessibility']> | undefined
  const sx = (x:number) => x * display.width / display.px
  const sy = (y:number) => y * display.height / display.py
  const fontSet = ++nextFontSet
  const fonts = new Map<number,FontFace>()
  function fontSpec(size:number,bold:boolean,token=0) {
    const key = size + '|' + (bold ? 1 : 0) + '|' + token
    let cached = fontSpecCache.get(key)
    if (cached !== undefined) return cached
    if (fontSpecCache.size >= 512) fontSpecCache.clear()
    const id = dexHost.font_id(token)
    const face = fonts.get(id)
    const family = face ? face.family + ', sans-serif' : dexHost.font_family(id)
    const style = dexHost.font_italic(token) ? 'italic ' : ''
    cached = style + dexHost.font_weight(token,bold) + ' ' + size + 'px ' + family
    fontSpecCache.set(key, cached)
    return cached
  }
  function releaseFonts() {
    for (const face of fonts.values()) document.fonts.delete(face)
    fonts.clear()
    clearTextCaches()
  }
  // Oil records drawing in Android pixels. Borrow one typed view per
  // instance and map the primitive onto the current browser surface.
  let originX = 0, originY = 0, scopes = 0
  const parentTransforms:DOMMatrix[] = []
  let outline:Path2D | undefined
  // Paths arrive in native panel pixels under the Canvas transform. Build
  // the complement in device space so an inverse stroke never gains a border.
  function finishPath(ctx:CanvasRenderingContext2D, mode:number, clip:boolean, difference:boolean, style:number) {
    if (!outline) throw new Error('Android Path was not started.')
    const shape = outline
    outline = undefined
    if (clip || style !== 1) {
      if (dexHost.path_complement(mode,difference)) {
        const transform = ctx.getTransform()
        const outside = new Path2D()
        const target = ctx.canvas ?? surface
        outside.rect(0,0,target.width,target.height)
        outside.addPath(shape,transform)
        ctx.resetTransform()
        try {
          if (clip) ctx.clip(outside,'evenodd')
          else ctx.fill(outside,'evenodd')
        } finally { ctx.setTransform(transform) }
      } else {
        const rule = dexHost.path_rule(mode) as CanvasFillRule
        if (clip) ctx.clip(shape,rule)
        else ctx.fill(shape,rule)
      }
    }
    if (!clip && style !== 0) ctx.stroke(shape)
  }
  const images = new Map<number,HTMLCanvasElement>()
  const rasterDepth = new Map<number,number>()
  const offscreenPool: HTMLCanvasElement[] = []
  type LayerEntry = {
    canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D, state: CanvasTracker,
    parent: CanvasRenderingContext2D, parentState: CanvasTracker,
    bx: number, by: number, bw: number, bh: number, full: boolean,
    sigma: number, clamp: boolean, layerAlpha: number, layerBlend: number,
  }
  const layerStack: LayerEntry[] = []
  const bitmapLayers = new Map<number, LayerEntry[]>()
  let blurSource:HTMLCanvasElement | undefined
  let blurPixels = 0
  // CSS blur takes a standard deviation in panel pixels. For CLAMP, extend
  // the four edge strips and corners before filtering the composed subtree.
  // DECAL leaves out-of-bounds samples transparent.
  function drawBlur(layer:typeof layerStack[number]) {
    const {parent,canvas,bx,by,bw,bh,sigma,clamp} = layer
    if (!bw || !bh) return
    const pad = clamp ? Math.ceil(sigma * 3) : 0
    const width = bw + pad * 2, height = bh + pad * 2
    blurPixels += width * height
    if (blurPixels > 16_777_216) throw new Error('Android blur pixel budget exceeded.')
    if (!('filter' in parent)) throw new Error('Android blur requires Canvas filter support.')
    parent.filter = `blur(${sigma}px)`
    if (!pad) {
      parent.drawImage(canvas,bx,by,bw,bh,bx,by,bw,bh)
      return
    }
    const tmp = blurSource ??= document.createElement('canvas')
    if (tmp.width !== width) tmp.width = width
    if (tmp.height !== height) tmp.height = height
    const ctx = tmp.getContext('2d')!
    ctx.clearRect(0,0,width,height)
    ctx.imageSmoothingEnabled = false
    for (const [sx,sw,x,w] of [[bx,1,0,pad],[bx,bw,pad,bw],[bx+bw-1,1,pad+bw,pad]]) {
      ctx.drawImage(canvas,sx,by,sw,1,x,0,w,pad)
      ctx.drawImage(canvas,sx,by,sw,bh,x,pad,w,bh)
      ctx.drawImage(canvas,sx,by+bh-1,sw,1,x,pad+bh,w,pad)
    }
    parent.drawImage(tmp,bx-pad,by-pad)
  }
  function releaseImages() {
    if (blurSource) { blurSource.width = blurSource.height = 0; blurSource = undefined }
    for (const layer of images.values()) layer.width = layer.height = 0
    images.clear()
    rasterDepth.clear()
    for (const layer of offscreenPool) layer.width = layer.height = 0
    offscreenPool.length = 0
    layerStack.length = 0
    bitmapLayers.clear()
  }
  let tintLayer:HTMLCanvasElement | undefined
  let tintedSource:HTMLCanvasElement | undefined, tintMode = 0, tintColor = 0
  type PixelColorFilter = { kind:'lighting', mul:number, add:number } | { kind:'matrix', m:Float32Array }
  let activeColorFilter: PixelColorFilter | undefined
  function tinted(image:HTMLCanvasElement,mode:number,color:number,immutable:boolean) {
    if (mode === 2) return image
    const op = dexHost.compositor(mode) as GlobalCompositeOperation | ''
    if (!op) throw new Error('Unsupported Android bitmap color filter.')
    const layer = tintLayer ??= document.createElement('canvas')
    if (immutable && image === tintedSource && tintMode === mode && tintColor === color) return layer
    if (layer.width !== image.width) layer.width = image.width
    if (layer.height !== image.height) layer.height = image.height
    const ctx = layer.getContext('2d')!
    ctx.globalCompositeOperation = 'copy'
    ctx.drawImage(image,0,0)
    ctx.globalCompositeOperation = op
    ctx.fillStyle = css(color)
    ctx.fillRect(0,0,layer.width,layer.height)
    tintedSource = immutable ? image : undefined
    tintMode = mode
    tintColor = color
    return layer
  }
  function filteredBitmap(image:HTMLCanvasElement, filter:PixelColorFilter) {
    const layer = tintLayer ??= document.createElement('canvas')
    if (layer.width !== image.width) layer.width = image.width
    if (layer.height !== image.height) layer.height = image.height
    const ctx = layer.getContext('2d')!
    ctx.globalCompositeOperation = 'copy'
    ctx.drawImage(image, 0, 0)
    if (typeof ctx.getImageData === 'function' && typeof ctx.putImageData === 'function') {
      const frame = ctx.getImageData(0, 0, layer.width, layer.height)
      const d = frame.data
      if (filter.kind === 'lighting') {
        const mr = (filter.mul >>> 16) & 255, mg = (filter.mul >>> 8) & 255, mb = filter.mul & 255
        const ar = (filter.add >>> 16) & 255, ag = (filter.add >>> 8) & 255, ab = filter.add & 255
        for (let i = 0; i < d.length; i += 4) {
          d[i] = Math.min(255, ((d[i] * mr + 127) / 255 | 0) + ar)
          d[i + 1] = Math.min(255, ((d[i + 1] * mg + 127) / 255 | 0) + ag)
          d[i + 2] = Math.min(255, ((d[i + 2] * mb + 127) / 255 | 0) + ab)
        }
      } else {
        const m = filter.m
        for (let i = 0; i < d.length; i += 4) {
          const r = d[i], g = d[i + 1], b = d[i + 2], a = d[i + 3]
          d[i] = Math.max(0, Math.min(255, Math.round(m[0]*r + m[1]*g + m[2]*b + m[3]*a + m[4])))
          d[i + 1] = Math.max(0, Math.min(255, Math.round(m[5]*r + m[6]*g + m[7]*b + m[8]*a + m[9])))
          d[i + 2] = Math.max(0, Math.min(255, Math.round(m[10]*r + m[11]*g + m[12]*b + m[13]*a + m[14])))
          d[i + 3] = Math.max(0, Math.min(255, Math.round(m[15]*r + m[16]*g + m[17]*b + m[18]*a + m[19])))
        }
      }
      ctx.putImageData(frame, 0, 0)
    }
    tintedSource = undefined
    return layer
  }
  let activeBlend = 0
  let activeBrush: CanvasGradient | CanvasPattern | undefined
  let activeBrushAlpha = 1
  let activeShaderMatrix: number[] | undefined
  let activeDash: { intervals: number[], offset: number } | undefined
  function pushOffscreenLayer(output: HTMLCanvasElement, ctx: CanvasRenderingContext2D, st: CanvasTracker,
    stack: LayerEntry[], bx: number, by: number, bw: number, bh: number, full: boolean,
    sigma: number, clamp: boolean, layerAlpha: number, layerBlend: number) {
    const lc = offscreenPool.pop() ?? document.createElement('canvas')
    const resized = lc.width !== output.width || lc.height !== output.height
    if (lc.width !== output.width) lc.width = output.width
    if (lc.height !== output.height) lc.height = output.height
    const lctx = lc.getContext('2d')!
    const lst = trackerFor(lctx)
    lst.reset()
    if (resized) cleanCanvases.add(lc)
    const m = ctx.getTransform()
    lctx.setTransform(1,0,0,1,0,0)
    lctx.globalCompositeOperation = 'source-over'
    lctx.globalAlpha = 1
    if (!cleanCanvases.has(lc)) {
      lctx.clearRect(0,0,lc.width,lc.height)
      cleanCanvases.add(lc)
    }
    lst.saveNative()
    if (!full) {
      lctx.beginPath()
      lctx.rect(bx, by, bw, bh)
      lctx.clip()
    }
    lctx.setTransform(m)
    lst.markTransformUnknown()
    stack.push({ canvas: lc, ctx: lctx, state: lst, parent: ctx, parentState: st, bx, by, bw, bh, full, sigma, clamp, layerAlpha, layerBlend })
  }
  function popOffscreenLayer(stack: LayerEntry[]) {
    const layer = stack.pop()
    if (!layer) return
    layer.state.restore()
    const needsNative = !!layer.sigma || layer.layerBlend !== 3 || layer.layerAlpha < 1
    if (needsNative) layer.parentState.saveNative()
    else layer.parentState.save()
    try {
      layer.parentState.setTransformImmediate(1,0,0,1,0,0)
      if (layer.layerBlend !== 2 && layer.layerAlpha > 0) {
        if (layer.layerAlpha < 1) layer.parentState.mulAlpha(layer.layerAlpha)
        if (layer.layerBlend === 0) {
          layer.parent.globalCompositeOperation = 'destination-out'
          layer.parentState.setAlpha(1)
        } else if (layer.layerBlend !== 3) {
          const op = dexHost.compositor(layer.layerBlend) as GlobalCompositeOperation | ''
          if (op) layer.parent.globalCompositeOperation = op
        }
        if (layer.sigma) drawBlur(layer)
        else if (layer.full) layer.parent.drawImage(layer.canvas,0,0)
        else if (layer.bw > 0 && layer.bh > 0) {
          layer.parent.drawImage(layer.canvas,layer.bx,layer.by,layer.bw,layer.bh,layer.bx,layer.by,layer.bw,layer.bh)
        }
      }
    } finally {
      layer.ctx.setTransform(1,0,0,1,0,0)
      layer.ctx.clearRect(layer.bx,layer.by,layer.bw,layer.bh)
      cleanCanvases.add(layer.canvas)
      layer.parentState.restore()
      offscreenPool.push(layer.canvas)
    }
  }
  function runOp(code:number,w:Uint32Array,f:Float32Array,p:number,text:string,target:number) {
    const output = target ? images.get(target) : surface
    if (!output) throw new Error('Android drawing target is unavailable.')
    const stack = target ? bitmapLayers.get(target) : layerStack
    const topLayer = stack?.length ? stack[stack.length - 1] : undefined
    const ctx = topLayer ? topLayer.ctx : (target ? output.getContext('2d')! : paint.ctx)
    const st = topLayer ? topLayer.state : (target ? trackerFor(ctx) : mainState)
    if (code === 64) {
      if (typeof document !== 'undefined') {
        st.flushTx()
        const flags = w[p+4] >>> 0
        const alpha = (flags & 255) / 255
        const blend = (flags >>> 8) & 255
        const hasBounds = (flags & 65536) !== 0
        let bx = 0, by = 0, bw = output.width, bh = output.height, full = true
        if (hasBounds && output.width > 0 && output.height > 0) {
          const m = ctx.getTransform()
          const l = f[p], t = f[p+1], r = f[p+2], b = f[p+3]
          const x0 = m.a * l + m.c * t + m.e, y0 = m.b * l + m.d * t + m.f
          const x1 = m.a * r + m.c * t + m.e, y1 = m.b * r + m.d * t + m.f
          const x2 = m.a * l + m.c * b + m.e, y2 = m.b * l + m.d * b + m.f
          const x3 = m.a * r + m.c * b + m.e, y3 = m.b * r + m.d * b + m.f
          const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2, x3)))
          const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2, y3)))
          const maxX = Math.min(output.width, Math.ceil(Math.max(x0, x1, x2, x3)))
          const maxY = Math.min(output.height, Math.ceil(Math.max(y0, y1, y2, y3)))
          bx = minX; by = minY
          bw = Math.max(0, maxX - minX); bh = Math.max(0, maxY - minY)
          full = false
        }
        let targetStack = stack
        if (!targetStack) { targetStack = []; bitmapLayers.set(target, targetStack) }
        pushOffscreenLayer(output, ctx, st, targetStack, bx, by, bw, bh, full, 0, false, alpha, blend)
      }
      return
    }
    if (code === 65) {
      if (stack?.length) popOffscreenLayer(stack)
      return
    }
    if (code === 66) {
      activeColorFilter = { kind: 'lighting', mul: w[p] >>> 0, add: w[p + 1] >>> 0 }
      return
    }
    if (code === 67) {
      const m = new Float32Array(20)
      for (let i = 0; i < 20; i++) m[i] = f[p + i]
      activeColorFilter = { kind: 'matrix', m }
      return
    }
    if (!target && code === 28) {
      if (typeof document !== 'undefined') {
        st.flushTx()
        const m = ctx.getTransform()
        const lw = f[p], lh = f[p+1], clipped = !!(w[p+2]&1), clamp = !!(w[p+2]&2)
        const radius = f[p+3]
        const scale = Math.max(Math.hypot(m.a,m.b),Math.hypot(m.c,m.d))
        const sigma = radius > 0 ? (radius / Math.sqrt(3) + 0.5) * scale : 0
        if (!Number.isFinite(sigma) || sigma > 192) throw new Error('Unsupported Android blur transform.')
        let bx = 0, by = 0, bw = output.width, bh = output.height, full = true
        if ((clipped || clamp) && lw > 0 && lh > 0 && output.width > 0 && output.height > 0) {
          const x0 = m.e, y0 = m.f
          const x1 = m.a * lw + m.e, y1 = m.b * lw + m.f
          const x2 = m.c * lh + m.e, y2 = m.d * lh + m.f
          const x3 = m.a * lw + m.c * lh + m.e, y3 = m.b * lw + m.d * lh + m.f
          const margin = clamp ? 0 : 2
          const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2, x3)) - margin)
          const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2, y3)) - margin)
          const maxX = Math.min(output.width, Math.ceil(Math.max(x0, x1, x2, x3)) + margin)
          const maxY = Math.min(output.height, Math.ceil(Math.max(y0, y1, y2, y3)) + margin)
          bx = minX; by = minY
          bw = Math.max(0, maxX - minX); bh = Math.max(0, maxY - minY)
          full = false
        }
        pushOffscreenLayer(output, ctx, st, layerStack, bx, by, bw, bh, full, sigma, clamp, 1, 3)
      }
      return
    }
    if (!target && code === 29) {
      popOffscreenLayer(layerStack)
      return
    }
    if (code === 62) {
      const count = w[p] & 255
      const append = (w[p] & 256) !== 0
      if (!append || !activeDash) activeDash = { intervals: [], offset: f[p+1] }
      for (let i = 0; i < count; i++) activeDash.intervals.push(f[p+2+i])
      return
    }
    if (code === 63) {
      activeShaderMatrix = [f[p], f[p+1], f[p+2], f[p+3], f[p+4], f[p+5]]
      return
    }
    if (code === 27) {
      activeBrush = undefined
      activeBrushAlpha = 1
      const lm = activeShaderMatrix
      activeShaderMatrix = undefined
      const kind = w[p+4] & 255
      const count = (w[p+4] >>> 8) & 15
      const alpha = w[p+5] & 255
      const tx = (px:number, py:number) => lm ? lm[0]*px + lm[2]*py + lm[4] : px
      const ty = (px:number, py:number) => lm ? lm[1]*px + lm[3]*py + lm[5] : py
      if (kind === 4) {
        const source = images.get(w[p])
        if (source && typeof ctx.createPattern === 'function') {
          const tileX = w[p+2], tileY = w[p+3]
          const rep = tileX && tileY ? 'repeat' : tileX ? 'repeat-x' : tileY ? 'repeat-y' : 'no-repeat'
          const pat = ctx.createPattern(source, rep)
          if (pat) {
            if (lm && typeof pat.setTransform === 'function' && typeof DOMMatrix !== 'undefined') {
              pat.setTransform(new DOMMatrix(lm))
            }
            activeBrush = pat
            activeBrushAlpha = alpha / 255
          }
        }
        return
      }
      if (count >= 2 && (
          (kind === 1 && typeof ctx.createLinearGradient === 'function') ||
          (kind === 2 && typeof ctx.createRadialGradient === 'function') ||
          (kind === 3 && typeof ctx.createConicGradient === 'function'))) {
        let g: CanvasGradient
        if (kind === 1) {
          g = ctx.createLinearGradient(tx(f[p],f[p+1]),ty(f[p],f[p+1]),tx(f[p+2],f[p+3]),ty(f[p+2],f[p+3]))
        } else if (kind === 2) {
          const scale = lm ? Math.max(0.001, Math.hypot(lm[0], lm[1])) : 1
          const cx = tx(f[p],f[p+1]), cy = ty(f[p],f[p+1])
          g = ctx.createRadialGradient(cx,cy,0,cx,cy,Math.max(0.001,f[p+2]*scale))
        } else {
          const angle = lm ? Math.atan2(lm[1], lm[0]) : 0
          g = ctx.createConicGradient(angle,tx(f[p],f[p+1]),ty(f[p],f[p+1]))
        }
        for (let i = 0; i < count; i++) {
          const pos = Math.min(1,Math.max(0,Number.isFinite(f[p+6+i*2]) ? f[p+6+i*2] : i/(count-1)))
          const argb = w[p+7+i*2] >>> 0
          const sa = (argb >>> 24) & 255
          const ma = ((sa * alpha + 127) / 255) | 0
          g.addColorStop(pos,css(((ma << 24) | (argb & 0xffffff)) >>> 0))
        }
        activeBrush = g
      }
      return
    }
    if (code === 30) { st.mulAlpha(f[p]); return }
    if (code === 61) { activeBlend = 0; st.restore(); return }
    if (code >= 32 && code < 61) {
      const blend = dexHost.paint_blend(code) as GlobalCompositeOperation | ''
      if (!blend) throw new Error('Unsupported Android paint blend mode.')
      st.saveNative()
      ctx.globalCompositeOperation = blend
      if (code === 32) st.setAlpha(1)
      activeBlend = code
      return
    }
    // Oil supplies the view-local transform and clip in panel pixels.
    // Preserve a suspended dispatchDraw's Canvas as the parent basis.
    if (!target && code === 25) {
      const flags = w[p+7]
      if (flags & 1) {
        st.saveNative()
        scopes++
        if (parentTransforms.length) {
          ctx.setTransform(parentTransforms[parentTransforms.length-1])
          st.markTransformUnknown()
        } else st.setTransformImmediate(1,0,0,1,0,0)
      } else { st.ensureNativeSave(); st.flushTx() }
      ctx.transform(f[p],f[p+1],f[p+2],f[p+3],f[p+4],f[p+5])
      st.markTransformUnknown()
      st.mulAlpha(f[p+6])
      if (flags & 4) {
        st.ensureNativeSave()
        ctx.beginPath()
        ctx.rect(f[p+8],f[p+9],f[p+10]-f[p+8],f[p+11]-f[p+9])
        ctx.clip()
      }
      if (flags & 2) {
        parentTransforms.push(ctx.getTransform())
        ctx.scale(display.px/display.width,display.py/display.height)
        st.markTransformUnknown()
      }
      return
    }
    if (!target && code === 26) {
      parentTransforms.pop()
      st.restore()
      scopes--
      return
    }
    if (code === 0) {
      st.saveNative()
      scopes++
      originX = w[p] | 0
      originY = w[p+1] | 0
      if (parentTransforms.length) {
        ctx.setTransform(parentTransforms[parentTransforms.length-1])
        ctx.translate(originX,originY)
        st.markTransformUnknown()
      } else st.setTransformImmediate(1,0,0,1,originX,originY)
      ctx.beginPath()
      ctx.rect(0,0,w[p+2],w[p+3])
      ctx.clip()
      return
    }
    if (code === 1 || code === 2 || code === 3) {
      if (code === 1) { if (target) st.saveNative(); else st.save() }
      else st.restore()
      const change = code === 1 ? 1 : -1
      if (target) rasterDepth.set(target,(rasterDepth.get(target)??0)+change)
      else if (!layerStack.length) scopes += change
      return
    }
    if (code === 18) {
      st.flushTx()
      st.saveNative()
      scopes++
      ctx.beginPath()
      ctx.rect(sx(w[p]),sy(w[p+1]),sx(w[p+2]),sy(w[p+3]))
      ctx.clip()
      return
    }
    if (code === 19) { st.restore(); scopes--; return }
    if (code === 16) {
      st.flushTx()
      st.saveNative()
      scopes++
      // Descendant widget coordinates are absolute device pixels.
      ctx.translate((w[p]|0)-originX,(w[p+1]|0)-originY)
      parentTransforms.push(ctx.getTransform())
      ctx.scale(display.px/display.width,display.py/display.height)
      st.markTransformUnknown()
      st.setTextBaseline('middle')
      paint.invalidate()
      return
    }
    if (code === 17) {
      st.restore()
      scopes--
      parentTransforms.pop()
      originX = w[p] | 0
      originY = w[p+1] | 0
      paint.invalidate()
      return
    }
    if (code === 4) {
      if (target) st.deferTransform(f[p],f[p+1],f[p+2],f[p+3],f[p+4],f[p+5])
      else if (parentTransforms.length) {
        st.ensureNativeSave()
        ctx.setTransform(parentTransforms[parentTransforms.length-1])
        ctx.transform(f[p],f[p+1],f[p+2],f[p+3],f[p+4]+originX,f[p+5]+originY)
        st.markTransformUnknown()
      } else st.deferTransform(f[p],f[p+1],f[p+2],f[p+3],f[p+4]+originX,f[p+5]+originY)
      return
    }
    if (code === 21) { outline = new Path2D(); return }
    if (code === 22) {
      if (!outline) throw new Error('Android Path was not started.')
      switch (w[p]) {
        case 1: outline.moveTo(f[p+1],f[p+2]); break
        case 2: outline.lineTo(f[p+1],f[p+2]); break
        case 3: outline.quadraticCurveTo(f[p+1],f[p+2],f[p+3],f[p+4]); break
        case 4: outline.bezierCurveTo(f[p+1],f[p+2],f[p+3],f[p+4],f[p+5],f[p+6]); break
        case 5: outline.closePath(); break
        default: throw new Error('Unsupported Android Path command.')
      }
      return
    }
    if (code === 24) { st.ensureNativeSave(); st.flushTx(); finishPath(ctx,w[p],true,!!w[p+1],0); return }
    const x=f[p], y=f[p+1], width=f[p+2]-x, height=f[p+3]-y
    if (code === 20) {
      const cf = activeColorFilter
      activeColorFilter = undefined
      const source = images.get(w[p+8])
      if (!source) throw new Error('Android bitmap is unavailable.')
      if (w[p+13] === 1) return
      st.flushTx()
      const image = w[p+13] ? tinted(source,w[p+13]-1,w[p+12],w[p+8] <= 256)
        : (cf ? filteredBitmap(source, cf) : source)
      const prevSmooth = ctx.imageSmoothingEnabled
      const wantSmooth = !!w[p+10]
      const prevAlpha = st.alpha
      const a = w[p+9] / 255
      if (a !== 1) st.mulAlpha(a)
      if (prevSmooth !== wantSmooth) ctx.imageSmoothingEnabled = wantSmooth
      if (st.shadowOn) { ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; st.shadowOn = false }
      ctx.drawImage(image,x,y,width,height,f[p+4],f[p+5],f[p+6]-f[p+4],f[p+7]-f[p+5])
      if (prevSmooth !== wantSmooth) ctx.imageSmoothingEnabled = prevSmooth
      if (a !== 1) st.setAlpha(prevAlpha)
      return
    }
    if (code === 5 || code === 14) {
      st.ensureNativeSave()
      st.flushTx()
      ctx.beginPath()
      if (code === 14) {
        st.saveNative()
        st.resetTransform()
        ctx.rect(0,0,output.width,output.height)
        st.restore()
        st.flushTx()
      }
      ctx.rect(x,y,width,height)
      ctx.clip('evenodd')
      return
    }
    const shadowBlur = f[p+23]
    if (shadowBlur > 0) {
      st.shadowOn = true
      ctx.shadowColor = css(w[p+22])
      ctx.shadowBlur = shadowBlur
      ctx.shadowOffsetX = f[p+24]
      ctx.shadowOffsetY = f[p+25]
    } else if (st.shadowOn) {
      ctx.shadowColor = 'transparent'
      ctx.shadowBlur = 0
      st.shadowOn = false
    }
    const color = css(w[p+8])
    const brush:string|CanvasGradient|CanvasPattern = activeBrush ?? color
    const brushAlpha = activeBrush ? activeBrushAlpha : 1
    activeBrush = undefined
    activeBrushAlpha = 1
    const dash = activeDash
    activeDash = undefined
    if (code === 6) {
      st.setFill(color)
      st.saveNative()
      st.resetTransform()
      ctx.fillRect(0,0,output.width,output.height)
      st.restore()
      return
    }
    const style = w[p+9]
    const prevBrushAlpha = st.alpha
    if (brushAlpha !== 1) st.mulAlpha(brushAlpha)
    try {
    if (code === 7 && style === 0 && !target) {
      if (width>0 && height>0) {
        st.flushTx()
        if (!topLayer && (activeBlend === 38 || activeBlend === 37 || activeBlend === 39 || activeBlend === 42)) {
          st.saveNative()
          ctx.beginPath()
          ctx.rect(x,y,width,height)
          ctx.clip()
          st.setFill(brush)
          ctx.fillRect(x,y,width,height)
          st.restore()
        } else {
          st.setFill(brush)
          ctx.fillRect(x,y,width,height)
        }
      }
      return
    }
    st.flushTx()
    const fills = style !== 1 || code === 13 || (code === 12 && (w[p+19] & 24) !== 0)
    const strokes = style !== 0 || code === 10
    const dashed = !!(dash && strokes && typeof ctx.setLineDash === 'function')
    if (fills) st.setFill(brush)
    if (strokes) {
      st.setStroke(brush)
      st.setLineWidth(f[p+10]>0 ? f[p+10] : 1)
      st.setMiterLimit(f[p+11]>0 ? f[p+11] : 1)
      st.setLineCap(caps[w[p+12]])
      st.setLineJoin(joins[w[p+13]])
      if (dashed) { ctx.setLineDash(dash!.intervals); ctx.lineDashOffset = dash!.offset }
    }
    try {
    if (code === 23) { finishPath(ctx,w[p],false,false,style); return }
    if (code === 12) {
      const fontSize = f[p+14]
      if (!text || !(fontSize>0)) return
      if (!target) paint.text.push(text)
      const simple = f[p+16] === 1 && f[p+17] === 0 && f[p+20] === 0 && f[p+21] === 0
      if (simple) {
        st.setFont(fontSpec(fontSize,!!w[p+18],w[p+2]))
        st.setTextAlign(alignments[w[p+15]])
        if (w[p+3]) st.setDirection(w[p+3] === 2 ? 'rtl' : 'ltr')
        st.setTextBaseline('alphabetic')
        if (style !== 1) ctx.fillText(text,x,y)
        if (style !== 0) ctx.strokeText(text,x,y)
        if (w[p+19] & 24) {
          const advance = ctx.measureText(text).width
          const start = x - w[p+15]*advance/2
          if (w[p+19] & 8) ctx.fillRect(start,y+fontSize/9,advance,Math.max(1,fontSize/16))
          if (w[p+19] & 16) ctx.fillRect(start,y-fontSize*0.32,advance,Math.max(1,fontSize/16))
        }
      } else {
        st.saveNative()
        ctx.translate(x,y)
        if (f[p+16] !== 1 || f[p+17] !== 0) ctx.transform(f[p+16],0,f[p+17],1,0,0)
        st.markTransformUnknown()
        st.setFont(fontSpec(fontSize,!!w[p+18],w[p+2]))
        st.setTextAlign(alignments[w[p+15]])
        if (w[p+3]) st.setDirection(w[p+3] === 2 ? 'rtl' : 'ltr')
        st.setTextBaseline('alphabetic')
        if (f[p+20] !== 0) ctx.letterSpacing = f[p+20]*fontSize + 'px'
        if (f[p+21] !== 0) ctx.wordSpacing = f[p+21] + 'px'
        if (style !== 1) ctx.fillText(text,0,0)
        if (style !== 0) ctx.strokeText(text,0,0)
        if (w[p+19] & 24) {
          const advance = ctx.measureText(text).width
          const start = -w[p+15]*advance/2
          if (w[p+19] & 8) ctx.fillRect(start,fontSize/9,advance,Math.max(1,fontSize/16))
          if (w[p+19] & 16) ctx.fillRect(start,-fontSize*0.32,advance,Math.max(1,fontSize/16))
        }
        st.restore()
      }
      return
    }
    ctx.beginPath()
    if (code === 10) {
      ctx.moveTo(x,y)
      ctx.lineTo(f[p+2],f[p+3])
      ctx.stroke()
      return
    }
    if (code === 13) {
      const r=(f[p+10]>0 ? f[p+10] : 1)/2
      if (w[p+12] === 1) ctx.arc(x,y,r,0,Math.PI*2)
      else ctx.rect(x-r,y-r,2*r,2*r)
      ctx.fill()
      return
    }
    if (code === 9) {
      if (!(f[p+2] > 0)) return
      ctx.arc(x,y,f[p+2],0,Math.PI*2)
    } else {
      if (!(width>0 && height>0)) return
      if (code === 7) ctx.rect(x,y,width,height)
      else if (code === 8) {
        const rx = f[p+4] > 0 ? f[p+4] : 0, ry = f[p+5] > 0 ? f[p+5] : 0
        if (rx === ry) ctx.roundRect(x,y,width,height,rx)
        else { sharedRadii.x = rx; sharedRadii.y = ry; ctx.roundRect(x,y,width,height,sharedRadii) }
      }
      else if (code === 11) ctx.ellipse(x+width/2,y+height/2,width/2,height/2,0,0,Math.PI*2)
      else if (code === 15) {
        const a = f[p+4]*Math.PI/180, sweep = f[p+5]*Math.PI/180
        if (w[p+6] && Math.abs(f[p+5])<360) ctx.moveTo(x+width/2,y+height/2)
        ctx.ellipse(x+width/2,y+height/2,width/2,height/2,0,a,a+sweep,sweep<0)
        if (w[p+6]) ctx.closePath()
      } else throw new Error('Unknown Android drawing command')
    }
    if (style !== 1) ctx.fill()
    if (style !== 0) ctx.stroke()
    } finally {
      if (dashed) { ctx.setLineDash([]); ctx.lineDashOffset = 0 }
    }
    } finally {
      if (brushAlpha !== 1) st.setAlpha(prevBrushAlpha)
    }
  }
  const canvas:Parameters<typeof openDex>[2] = {
    font(id,bytes,w,slant) {
      const family = 'WebSimFont' + fontSet + '_' + id
      const face = new FontFace(family,bytes as Uint8Array<ArrayBuffer>,{
        weight:String(w), style:slant ? 'italic' : 'normal',
      })
      fonts.set(id,face)
      clearTextCaches()
      document.fonts.add(face)
      void face.loaded.then(()=>{
        if (fonts.get(id) === face && !paused && !disposed && !failed) {
          clearTextCaches()
          update(()=>guest.fontsReady())
        }
      },()=>{
        if (fonts.get(id) === face) {
          document.fonts.delete(face)
          fonts.delete(id)
          clearTextCaches()
          launch.log('font.unavailable',id)
        }
      })
    },
    bitmap(id,width,height,pixels) {
      const layer = document.createElement('canvas')
      layer.width = width
      layer.height = height
      const ctx = layer.getContext('2d')!
      const rgba = ctx.createImageData(width,height)
      rgba.data.set(pixels)
      ctx.putImageData(rgba,0,0)
      images.set(id,layer)
    },
    raster(action,id,x,y,w,h,rgba) {
      if (action === 1) {
        const layer = document.createElement('canvas')
        layer.width = w
        layer.height = h
        const ctx = layer.getContext('2d')!
        if (x) { ctx.fillStyle = '#000'; ctx.fillRect(0,0,w,h) }
        ctx.save()
        images.set(id,layer)
        rasterDepth.set(id,0)
        return
      }
      const layer = images.get(id)
      if (action === 2) {
        if (layer) layer.width = layer.height = 0
        images.delete(id)
        rasterDepth.delete(id)
        return
      }
      if (!layer) throw new Error('Android bitmap is unavailable.')
      const ctx = layer.getContext('2d')!
      if (action === 3) {
        // setBitmap clears the clip and transform, preserving the pixels.
        for (let i=rasterDepth.get(id)??0; i>=0; i--) ctx.restore()
        ctx.save()
        trackerFor(ctx).reset()
        rasterDepth.set(id,0)
      } else if (action === 4) rgba!.set(ctx.getImageData(x,y,w,h).data)
      else if (action === 5) {
        const frame = ctx.createImageData(w,h)
        frame.data.set(rgba!)
        ctx.putImageData(frame,x,y)
      }
    },
    batch(w,f,start,end,read) {
      for (let i = start; i < end; ) {
        const h0 = w[i], target = w[i + 1]
        const code = h0 & 255, cells = (h0 >>> 8) & 255
        const next = i + 2 + cells * 2
        // Each code 4 replaces the local matrix. Inside dispatchDraw it
        // starts from the saved parent, independent of the previous matrix.
        if (code === 4 && next < end && (w[next] & 255) === 4 &&
            w[next+1] === target) {
          i = next
          continue
        }
        if (code === 12) runOp(12,w,f,i + 4,read(w[i + 2],w[i + 3]),target)
        else runOp(code,w,f,i + 2,'',target)
        i = next
      }
    },
    operation(code,w,f,text,target=0) {
      runOp(code,w,f,0,text,target)
    },
    fontMetric(size,bold,slot,face) {
      // prepare_metrics reads all five slots in sequence. Re-measure on
      // slot zero, including after an asynchronous FontFace change.
      if (slot === 0 || !fontProbe) fontProbe = textMetrics(size,bold,face).measureText('Hg')
      const value = slot < 2 ? -fontProbe.fontBoundingBoxAscent : slot < 4 ? fontProbe.fontBoundingBoxDescent : 0
      return Number.isFinite(value) ? value : 0
    },
    measure(value, size, bold, face) {
      if (value.length <= 96) {
        const key = fontSpec(size,bold,face) + '\0' + value
        const cached = measureCache.get(key)
        if (cached !== undefined) return cached
        const width = textMetrics(size,bold,face).measureText(value).width
        if (measureCache.size >= 4096) measureCache.clear()
        measureCache.set(key,width)
        return width
      }
      return textMetrics(size,bold,face).measureText(value).width
    },
    box(x,y,w,h,r,color) {
      if (!r && paint.ctx.fillRect) {
        paint.setFill(css(color))
        paint.ctx.fillRect(sx(x),sy(y),sx(w),sy(h))
      } else paint.box(sx(x),sy(y),sx(w),sy(h),sx(r),css(color))
    },
    label(value,x,y,w,size,bold,color,align,face) {
      const anchor = dexHost.label_anchor(x,w,align)
      paint.label(value,sx(anchor),sy(y),sy(size),dexHost.font_weight(0,bold),css(color),
        dexHost.label_align(align) as CanvasTextAlign,sx(w),face ? fontSpec(sy(size),bold,face) : undefined)
    },
    control(id,label,x,y,w,h,disabled) {
      paint.hit(label || 'Button',sx(x),sy(y),sx(w),sy(h),()=>update(()=>guest.activate(id)))
      if (disabled) paint.controls[paint.controls.length-1].disabled = true
    },
  }
  let muted = launch.muted
  let audio:AudioContext|undefined
  function feedback(haptic:boolean,effect:number) {
    if (haptic) {
      launch.log('android.haptic',{effect})
      return true
    }
    if (muted || typeof AudioContext === 'undefined') return false
    try {
      const context=audio??=new AudioContext()
      if (context.state==='suspended') void context.resume().catch(()=>{})
      const tone=context.createOscillator(), gain=context.createGain(), now=context.currentTime
      tone.frequency.setValueAtTime(1100,now)
      tone.frequency.exponentialRampToValueAtTime(380,now+.021)
      gain.gain.setValueAtTime(.03,now)
      gain.gain.exponentialRampToValueAtTime(.0001,now+.024)
      tone.connect(gain).connect(context.destination)
      tone.start(now)
      tone.stop(now+.025)
      return true
    } catch { return false }
  }
  let prompt:HTMLDialogElement|undefined
  function closeBrowser() {
    // Run the dialog's normal cancellation path to stop the return
    // listener, clear the private field, and retire the pending request.
    prompt?.dispatchEvent(new Event('cancel',{cancelable:true}))
    prompt=undefined
  }
  const hasWebViewHost = typeof window !== 'undefined' && typeof window.addEventListener === 'function' &&
    typeof document !== 'undefined' && typeof document.createElement === 'function'
  type WebViewFrame = {
    iframe: HTMLIFrameElement
    nonce: string
    loaded: boolean
    url: string
    docKey: string
  }
  const webViewFrames = new Map<number, WebViewFrame>()
  const pendingWebViewEvals = new Map<number, Array<{ evalId: number, script: string }>>()
  const readApkAsset = (path: string) => resources ? readAsset(resources.source, path) : undefined
  function postToWebView(entry: WebViewFrame, packet: unknown) {
    const win = entry.iframe.contentWindow
    if (win && typeof win.postMessage === 'function') win.postMessage(packet, '*')
  }
  function flushWebViewEvals(id: number, entry: WebViewFrame) {
    if (!entry.loaded) return
    const list = pendingWebViewEvals.get(id)
    if (!list?.length) return
    pendingWebViewEvals.delete(id)
    for (const item of list) {
      postToWebView(entry, {
        __webSimAndroidWVEval: true, id, nonce: entry.nonce, evalId: item.evalId, script: item.script,
      })
    }
  }
  function removeWebViewFrame(id: number) {
    const entry = webViewFrames.get(id)
    if (!entry) return
    webViewFrames.delete(id)
    pendingWebViewEvals.delete(id)
    if (typeof entry.iframe.remove === 'function') entry.iframe.remove()
    else entry.iframe.parentNode?.removeChild?.(entry.iframe)
  }
  function clearWebViews() {
    for (const id of [...webViewFrames.keys()]) removeWebViewFrame(id)
    pendingWebViewEvals.clear()
  }
  const onWebViewMessage = (me: MessageEvent) => {
    if (disposed || failed) return
    const d = me?.data
    if (!d || d.__webSimAndroidWV !== true || typeof d.id !== 'number') return
    const entry = webViewFrames.get(d.id)
    if (!entry || d.nonce !== entry.nonce) return
    if (entry.iframe.contentWindow && me.source && me.source !== entry.iframe.contentWindow) return
    if (d.kind === 'finish') {
      entry.loaded = true
      flushWebViewEvals(d.id, entry)
      if (typeof d.title === 'string' && d.title) {
        update(() => guest.webviewMeta(d.id, d.title, 100))
      }
      update(() => guest.webviewPageFinished(d.id, typeof d.url === 'string' ? d.url : entry.url))
    } else if (d.kind === 'meta') {
      update(() => guest.webviewMeta(d.id, typeof d.title === 'string' ? d.title : '', typeof d.progress === 'number' ? d.progress : 50))
    } else if (d.kind === 'evalResult' && typeof d.evalId === 'number') {
      update(() => guest.webviewEvalResult(d.evalId, typeof d.value === 'string' ? d.value : 'null'))
    } else if (d.kind === 'rpc' && typeof d.iface === 'string' && typeof d.method === 'string') {
      const args = Array.isArray(d.args) ? d.args : []
      update(() => guest.webviewInvokeInterface(d.id, d.iface, d.method, args))
    }
  }
  if (hasWebViewHost) window.addEventListener('message', onWebViewMessage)
  function syncWebViews() {
    if (!hasWebViewHost || disposed || failed) return
    const list = guest.webviews()
    const liveIds = new Set<number>()
    const overlayBlocking = paused || !!prompt || picker.visible()
    for (const wv of list) {
      liveIds.add(wv.id)
      let entry = webViewFrames.get(wv.id)
      if (!entry) {
        const iframe = document.createElement('iframe')
        iframe.setAttribute('sandbox', 'allow-scripts')
        iframe.setAttribute('data-webview-id', String(wv.id))
        iframe.className = 'android-webview-frame'
        Object.assign(iframe.style, {
          position: 'absolute', border: '0', boxSizing: 'border-box',
        })
        if (typeof launch.mount.appendChild === 'function') launch.mount.appendChild(iframe)
        else launch.mount.append?.(iframe)
        entry = { iframe, nonce: webViewNonce(), loaded: false, url: wv.url || 'about:blank', docKey: '' }
        webViewFrames.set(wv.id, entry)
      }
      const visible = wv.visible && wv.width > 0 && wv.height > 0 && !overlayBlocking
      if (visible) {
        const px = Math.max(1, display.px), py = Math.max(1, display.py)
        Object.assign(entry.iframe.style, {
          left: (wv.x / px * 100) + '%',
          top: (wv.y / py * 100) + '%',
          width: (wv.width / px * 100) + '%',
          height: (wv.height / py * 100) + '%',
          visibility: 'visible',
          pointerEvents: 'auto',
          opacity: '1',
          zIndex: '2',
        })
        entry.iframe.setAttribute?.('aria-hidden', 'false')
      } else {
        Object.assign(entry.iframe.style, {
          left: '0',
          top: '0',
          width: '360px',
          height: '240px',
          visibility: 'hidden',
          pointerEvents: 'none',
          opacity: '0',
          zIndex: '-1',
        })
        entry.iframe.setAttribute?.('aria-hidden', 'true')
      }
      entry.iframe.style.background = wv.background ? css(wv.background) : (hardware.dark ? '#121212' : '#ffffff')
      const docKey = `${wv.revision}\0${wv.url}\0${wv.baseUrl}\0${wv.html.length}`
      if (docKey !== entry.docKey && (wv.html || wv.url)) {
        entry.docKey = docKey
        entry.url = wv.url || 'about:blank'
        entry.loaded = false
        let html = wv.html
        let baseUrl = wv.baseUrl
        if (!html && wv.url.startsWith('file:///android_asset/')) {
          const assetPath = resolveAndroidAssetPath(wv.url, '')
          const bytes = assetPath ? readApkAsset(assetPath) : undefined
          if (bytes) {
            html = utf8Decoder.decode(bytes)
            baseUrl = wv.url
          }
        }
        if (html || wv.url === 'about:blank' || wv.url.startsWith('file:///android_asset/')) {
          const doc = resolveAndroidWebViewDocument(html || '', baseUrl, readApkAsset, {
            id: wv.id, nonce: entry.nonce, interfaces: wv.interfaces, url: entry.url,
          })
          entry.iframe.removeAttribute?.('src')
          entry.iframe.srcdoc = doc
        } else if (/^https?:\/\//i.test(wv.url)) {
          entry.iframe.removeAttribute?.('srcdoc')
          entry.iframe.src = wv.url
        }
      }
    }
    for (const id of [...webViewFrames.keys()]) {
      if (!liveIds.has(id)) removeWebViewFrame(id)
    }
  }
  const canDecodeWebP = typeof createImageBitmap === 'function' && typeof Blob === 'function'
  function decodeWebP(id: number, bytes: Uint8Array, w: number, h: number): boolean {
    if (!canDecodeWebP) return false
    const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'image/webp' })
    void createImageBitmap(blob).then(bitmap => {
      try {
        if (disposed || failed) return
        const layer = images.get(id)
        if (!layer) return
        const ctx = layer.getContext('2d')
        if (!ctx) return
        ctx.clearRect(0, 0, w, h)
        ctx.drawImage(bitmap, 0, 0, w, h)
        if (!paused) update(() => true)
      } finally { bitmap.close() }
    }, () => {})
    return true
  }
  function open() {
    // Oil applies the verified manifest and transport policy in one place.
    const network = typeof fetch === 'function' ? {
      profile:profileId(), log:launch.log, update:deliver, issuers:launch.androidIssuers,
      verifiedBaseConfig:resources?.verifiedBaseConfig, localHttp:resources?.localHttp,
    } : undefined
    clearWebViews()
    releaseImages()
    tintLayer = tintedSource = undefined
    releaseFonts()
    return openDex(dex,launch.app,canvas,resources?.strings,network,preferences,{
      feedback, refreshRate:performanceRules.panel_rate, cooperativeIO:true,
      permissions, resourceNames:resources?.resourceNames, resourceValues:resources?.resourceValues,
      selectResources:(dpi,dark)=>resources ? refreshResources(resources.source,resources,dpi,dark) : false,
      resourceFont:(id,index)=>resources && readResourceFont(resources.source,resources,id,index),
      resourceFile:id=>resources && readResourceFile(resources.source,resources,id),
      classResource:path=>resources && readClassResource(resources.source,path),
      assetFile:path=>resources && readAsset(resources.source,path),
      assetList:path=>resources ? listAssets(resources.source,path) : [],
      resourceXML:id=>resources && readResourceXML(resources.source,resources,id),
      decodeWebP: canDecodeWebP ? decodeWebP : undefined,
      media: {
        vibrate(durationMs: number) {
          if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return
          try { navigator.vibrate(durationMs > 0 ? Math.min(5000, durationMs) : 0) } catch {}
        },
        audio(op: number, id: number, a: number, b: number) {
          if (typeof AudioContext === 'undefined') return 0
          if (op === 1 && id !== 0xffffffff && a > 0) {
            try {
              const ctx = new AudioContext()
              const osc = ctx.createOscillator()
              const gain = ctx.createGain()
              osc.frequency.value = 440 + (id % 12) * 55
              gain.gain.value = Math.max(0.01, Math.min(0.2, (b / 100) * 0.15))
              osc.connect(gain).connect(ctx.destination)
              const dur = Math.min(2, Math.max(0.02, a / 1000))
              osc.start()
              osc.stop(ctx.currentTime + dur)
              osc.onended = () => { ctx.close().catch(() => {}) }
            } catch {}
          }
          return 0
        },
      },
      webview: hasWebViewHost ? {
        load(id: number, op: number) {
          if (op === 5) { removeWebViewFrame(id); return true }
          if (op === 4) return true
          return true
        },
        eval(id: number, evalId: number, script: string) {
          const entry = webViewFrames.get(id)
          if (entry?.loaded) {
            postToWebView(entry, { __webSimAndroidWVEval: true, id, nonce: entry.nonce, evalId, script })
          } else {
            let q = pendingWebViewEvals.get(id)
            if (!q) pendingWebViewEvals.set(id, q = [])
            q.push({ evalId, script })
          }
          return true
        },
        jsInterface(id: number, add: boolean, name: string) {
          const entry = webViewFrames.get(id)
          if (entry?.loaded) {
            postToWebView(entry, { __webSimAndroidWVIfaces: true, id, nonce: entry.nonce, add, name })
          }
        },
      } : undefined,
      request:launch.request, post:launch.post,
      offerURL:(request,reply)=>{
        prompt=webRequest(launch.app.title,request,value=>{
          prompt=undefined
          reply(value)
        })
      },
      pickerUnavailable:(reason:string)=>launch.notice(dexHost.picker_notice(reason)),
      onClipboard(text:string) {
        launch.log('android.clipboard.write', { text, length: text.length })
      },
      onShare(payload:{mime:string,title:string,text:string}) {
        launch.log('android.share', payload)
      },
      cancelNotification:launch.cancelNotification, update,
      isActive:()=>!disposed && !failed && !paused && (launch.isActive?.() ?? true),
    })
  }
  let guest = open()
  const editor = dexEditor(launch.mount,dexHost,()=>guest,()=>display,update)
  const picker = dexPicker(launch.app.title,()=>guest,update,()=>launch.notice(dexHost.picker_notice('invalid')))
  // The shell owns the authentication sheet. Announce each guest request
  // once, and again after a mismatch because Android leaves it open.
  let promptedAuth = 0
  let authRetry:ReturnType<typeof setTimeout>|undefined
  function stopAuthRetry() {
    if (authRetry !== undefined) clearTimeout(authRetry)
    authRetry = undefined
  }
  function syncAuth() {
    const request = guest.pendingBiometric()
    if ((request?.id ?? 0) === promptedAuth) return
    stopAuthRetry()
    if (promptedAuth && !request) launch.log('android.biometrics.dismiss',{id:promptedAuth})
    promptedAuth = request?.id ?? 0
    if (request) launch.log('android.biometrics.prompt',
      {...request,reason:request.subtitle || request.description})
  }
  function closeAuth() {
    stopAuthRetry()
    if (promptedAuth) launch.log('android.biometrics.dismiss',{id:promptedAuth})
    promptedAuth = 0
  }
  function authenticate(value?:string) {
    let outcome:{ok?:boolean,matched?:boolean,cancelled?:boolean}
    try { outcome = JSON.parse(value ?? '') } catch { return }
    const result = outcome?.cancelled ? 'cancelled' : outcome?.matched ?? outcome?.ok ? 'matched' : 'failed'
    update(()=>{
      const id = guest.pendingBiometric()?.id
      if (!id || !guest.biometricResult(id,result)) return false
      if (result === 'failed' && guest.pendingBiometric()?.id === id) {
        // Leave the shell time to show that the attempt failed.
        stopAuthRetry()
        authRetry = setTimeout(()=>{ if (!disposed && !failed && promptedAuth === id) { promptedAuth = 0; if (!paused && !busy()) syncAuth() } },1800)
      } else promptedAuth = 0
      return true
    })
  }
  let timer:ReturnType<typeof setTimeout>|undefined
  let frame:number|undefined, wakeAt = 0
  let channel:MessageChannel|undefined
  let queued = false
  let held = false
  let pendingConfiguration:string|undefined
  // Only one callback can own Android's main looper. Its register file
  // stays live across browser turns. Queue user events in order and give
  // them priority over the next ready network response.
  type Event = { action:()=>unknown, refocus:boolean }
  const inputs:Event[] = []
  const replies:(()=>unknown)[] = []
  const busy = () => held || executing || inputs.length > 0
  function deliver(action:()=>unknown) {
    if (disposed || failed) return
    // Finish decoding one response before bringing another into the
    // moving heap. The host still has at most four requests in flight.
    if (busy() || paused || replies.length || guest.slicedWork()) {
      replies.push(action)
      if (!executing) schedule()
    } else update(action)
  }
  function releaseChannel() {
    channel?.port1.close()
    channel?.port2.close()
    channel = undefined
    queued = false
  }
  function cancelWake() {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    releaseChannel()
  }
  function stopClock() {
    cancelWake()
    if (frame !== undefined) cancelAnimationFrame(frame)
    frame = undefined
  }
  function wake() {
    timer = undefined
    queued = false
    if (paused || disposed || failed) return
    if (held) {
      held = false
      execute(guest.continueResponse)
    } else if (inputs.length) {
      const next = inputs.shift()!
      execute(next.action,next.refocus)
    } else if (replies.length && !guest.slicedWork()) execute(replies.shift()!)
    else execute(()=>guest.displayWake(frame !== undefined))
    if (!queued && channel) releaseChannel()
  }
  // Oil owns the work queue and all deadlines. Keep one browser wakeup
  // and one pending animation frame, and no active loop in an idle app.
  function schedule() {
    const active = !paused && !disposed && !failed && (held || !guest.finished())
    const immediate = held || inputs.length > 0 || replies.length > 0
    const clock = active && !busy() ? guest.displayClock() : 0
    const ready = (clock & 1) !== 0
    const delay = active && immediate ? 1 : clock >>> 1
    const due = delay ? performance.now()+delay : 0
    const plan = dexHost.schedule_plan(active,ready,frame!==undefined,delay,queued || timer!==undefined,due < wakeAt - 1)
    if (plan & 1) { stopClock(); return }
    if (plan & 2) frame = requestAnimationFrame(ms=>{ frame = undefined; update(()=>guest.frame(ms) || guest.motionPending()) })
    if (plan & 4) { cancelAnimationFrame(frame!); frame = undefined }
    if (plan & 8) cancelWake()
    if (plan & 16) {
      wakeAt = due
      // Runnable work needs a browser task boundary between slices. A
      // chain of nested timers adds a 4 ms wait to each small slice.
      if (delay === 1 && (immediate || guest.slicedWork()) && typeof MessageChannel !== 'undefined') {
        if (!channel) {
          const pair = channel = new MessageChannel()
          pair.port1.onmessage = () => { if (queued && channel === pair) wake() }
        }
        queued = true
        channel.port2.postMessage(0)
      } else timer = setTimeout(wake,delay)
    }
  }
  function draw() {
    blurPixels = 0
    paint = new Paint(surface,display)
    mainState = trackerFor(paint.ctx)
    mainState.reset()
    activeBlend = 0
    activeBrush = undefined
    activeBrushAlpha = 1
    activeShaderMatrix = undefined
    activeDash = undefined
    activeColorFilter = undefined
    let statusInk:number
    try { statusInk = guest.render() }
    finally {
      while (layerStack.length) {
        const layer = layerStack.pop()!
        layer.state.restore()
        cleanCanvases.delete(layer.canvas)
        offscreenPool.push(layer.canvas)
      }
      for (const stack of bitmapLayers.values()) {
        while (stack.length) {
          const layer = stack.pop()!
          layer.state.restore()
          cleanCanvases.delete(layer.canvas)
          offscreenPool.push(layer.canvas)
        }
      }
      bitmapLayers.clear()
      while (scopes>0) { mainState.restore(); scopes-- }
      parentTransforms.length = 0
      paint.invalidate()
    }
    virtual = undefined
    inspection = paint.inspect()
    paint.controls.forEach((item,i)=>{ if (item.disabled) inspection.controls[i].disabled = true })
    status(paint,display,false,hardware,css(statusInk))
    syncWebViews()
    launch.source()
    launch.frame()
  }
  function configure() {
    guest.setLocale(hardware.locale)
    guest.setTimeZone(hardware.timeZone)
    guest.setHour24(hardware.hour24)
    guest.setClock(hardware.clockMs)
    guest.setLowPower(!!hardware.lowPower)
    if (Number.isFinite(hardware.latitude) && Number.isFinite(hardware.longitude)) {
      guest.setLocation(hardware.latitude, hardware.longitude)
    }
    guest.setBiometrics(!!hardware.biometricsEnrolled, hardware.biometricsResult)
    guest.reduceMotion(hardware.reduceMotion)
    guest.connectivity(hardware.online && !hardware.airplane && hardware.networkProfile !== 'offline',hardware.wifi)
    guest.configure(display,hardware.dark,hardware.fontScale)
  }
  function update(action:()=>unknown,refocus=false) {
    if (disposed || failed) return
    if (busy()) {
      // Retain every movement sample. A drag can reverse direction
      // before the guest even returns from the current callback.
      inputs.push({action,refocus})
      if (!executing) schedule()
      return
    }
    execute(action,refocus)
  }
  function execute(action:()=>unknown,refocus=false) {
    executing = true
    try {
      dispatch(action,refocus)
      // The shell broadcasts its latest configuration synchronously when
      // Java changes the inbox. Finish the Java call before applying it.
      if (pendingConfiguration && !held && !disposed && !guest.finished()) {
        const value = pendingConfiguration
        pendingConfiguration = undefined
        dispatch(()=>applyConfiguration(value),false)
        // A second broadcast during the repaint needs a fresh turn.
        if (pendingConfiguration && !held && !disposed && !guest.finished()) {
          const next = pendingConfiguration
          pendingConfiguration = undefined
          inputs.unshift({action:()=>applyConfiguration(next),refocus:false})
        }
      }
    } catch (error) {
      failed = true
      closeAuth()
      closeBrowser()
      picker.close()
      editor.close()
      clearWebViews()
      guest.close()
      releaseFonts()
      launch.error(error instanceof Error ? error.message : String(error))
    } finally {
      executing = false
      schedule()
    }
  }
  function dispatch(action:()=>unknown,refocus:boolean) {
    const changed = action()
    held = guest.responsePending()
    if (held) return
    if (guest.finished()) { closeAuth(); closeBrowser(); picker.close(); editor.close(); clearWebViews(); if (!paused) launch.home(); return }
    if (paused) { picker.close(); editor.close(); syncWebViews() }
    else if (!inputs.length) {
      if (picker.sync()) editor.close()
      else editor.sync(refocus)
      syncAuth()
    }
    else if (refocus) inputs[inputs.length-1].refocus = true
    if (changed !== false) draw()
    else syncWebViews()
  }
  function configuration(value:string) {
    if (executing && !inputs.length) { pendingConfiguration = value; return }
    update(()=>applyConfiguration(value))
  }
  function applyConfiguration(value:string) {
    const next = JSON.parse(value)
    if (next.permissions) {
      permissions = next.permissions
      guest.permissions(permissions)
    }
    if (next.location && typeof next.location === 'object') {
      next.latitude = next.location.latitude
      next.longitude = next.location.longitude
    }
    hardware = {...hardware,...next}
    configure()
  }
  function restart() {
    if (disposed) return
    stopClock()
    held = false
    pendingConfiguration = undefined
    inputs.length = replies.length = 0
    closeAuth()
    closeBrowser()
    picker.close()
    editor.close()
    clearWebViews()
    if (!failed) {
      try { guest.destroy() }
      catch (error) { launch.log('activity.destroy',String(error)) }
    }
    failed = false
    update(()=>{
      guest = open()
      configure()
      if (paused) guest.suspend(true)
    })
  }

  // Queue ready first. It publishes the actual device connectivity before
  // any worker created by onCreate can enter the asynchronous transport.
  queueMicrotask(()=>{
    if (disposed || failed) return
    launch.ready()
    if (guest.finished()) launch.home()
    else if (!paused && !busy()) {
      if (picker.sync()) editor.close()
      syncAuth()
    }
  })
  try {
    configure()
    draw()
    launch.mount.append(surface)
    editor.sync()
    schedule()
  } catch (error) {
    failed = true
    closeBrowser()
    picker.close()
    editor.close()
    clearWebViews()
    guest.close()
    releaseFonts()
    throw error
  }
  const framebuffer = () => disposed || failed ? null : surface
  function flushMotion() {
    if (!disposed && !failed && !busy() && guest.motionPending()) update(()=>true)
  }
  // Query virtual nodes at most once per rendered frame, solely on demand.
  // Passive inspection runs in a detached VM. Actions run on the live app.
  function inspect() {
    flushMotion()
    if (virtual || disposed || failed || paused || busy()) return inspection
    try {
      virtual = guest.accessibility()
      if (virtual.length) {
        const labels = new Set(inspection.text)
        for (const {role,label,x,y,width,height,disabled,actions} of virtual) {
          if (label) labels.add(label)
          if (!actions || !label || !width || !height) continue
          inspection.controls.push({label,x,y,width,height,disabled,role,
            actions:androidActions.filter(action=>!!(actions & guest.actionMask(action)))})
        }
        inspection.text = [...labels]
      }
    } catch {
      virtual = []
      inspection.description = 'The Android accessibility provider is unavailable. Showing drawn text and standard controls.'
    }
    return inspection
  }
  function accessibilityAction(label:string,action:AccessibilityAction) {
    if (!label || disposed || failed || paused || busy() || prompt || picker.visible()) return false
    inspect()
    const mask = guest.actionMask(action)
    const eligible = virtual?.filter(n=>n.label===label && dexHost.node_eligible(n.disabled,n.actions,mask))
    if (eligible?.length !== 1) return false
    const {host,virtual:id} = eligible[0]
    let handled = false
    update(()=>handled = guest.accessibilityAction(host,id,mask,label))
    return handled
  }
  let lastMemory: { runtime: string, guestBytes: number, guestCapacityBytes: number, limitBytes: number } | null = null
  let wheel: { x: number, y: number, timer: ReturnType<typeof setTimeout> | undefined } | undefined
  function endWheel(release:boolean) {
    if (!wheel) return
    const current = wheel
    wheel = undefined
    if (current.timer !== undefined) clearTimeout(current.timer)
    if (release && !disposed && !failed && !paused) {
      update(()=>guest.pointer(1,current.x,current.y) || guest.motionPending())
    }
  }
  return {
    resize(_device,next) {
      display = next
      update(configure)
    },
    hinge(angle) {
      display.angle = angle
      update(()=>guest.configure(display,hardware.dark,hardware.fontScale))
    },
    capture() { flushMotion(); return framebuffer() },
    framebuffer,
    memory() {
      if (disposed || failed) return null
      if (executing) return lastMemory
      const guestBytes = guest.heapUsed()
      const guestCapacityBytes = guest.heapCapacity()
      lastMemory = { runtime: 'apk', guestBytes, guestCapacityBytes, limitBytes: guestCapacityBytes }
      return lastMemory
    },
    inspect, accessibilityAction,
    text(value) {
      // The external command reports a synchronous result. Never enqueue
      // an edit that the caller will see as rejected and might retry.
      if (busy() || disposed || failed || paused || prompt || picker.visible()) throw new Error(dexHost.editor_error(false))
      editor.text(value)
    },
    restart() { endWheel(false); restart() },
    sound(value) {
      muted=value
      if (value && audio) { void audio.close().catch(()=>{}); audio=undefined }
    },
    touch(action,point) {
      if (paused || prompt || picker.visible()) return
      endWheel(false)
      const code = deviceRules.touch_action(action)
      const {x,y} = point
      update(()=>{
        const changed = guest.pointer(code,x,y)
        if (code === 2 && typeof requestAnimationFrame === 'function' && !guest.finished()) return false
        return changed || guest.motionPending()
      },code === 1)
    },
    multiTouch() { return !disposed && !failed && !paused },
    pinch(event:PinchEvent) {
      if (paused || disposed || failed || prompt || picker.visible()) return
      endWheel(false)
      const [p1, p2] = event.points
      if (!p1 || !p2) return
      const x1 = p1.x, y1 = p1.y, x2 = p2.x, y2 = p2.y
      if (event.phase === 'start') {
        update(() => {
          const c1 = guest.pointer(0, x1, y1)
          const c2 = guest.pointer2(5 | (1 << 8), x1, y1, x2, y2)
          return c1 || c2 || guest.motionPending()
        })
      } else if (event.phase === 'move') {
        update(() => {
          const changed = guest.pointer2(2, x1, y1, x2, y2)
          if (typeof requestAnimationFrame === 'function' && !guest.finished()) return false
          return changed || guest.motionPending()
        })
      } else if (event.phase === 'end') {
        update(() => {
          const c1 = guest.pointer2(6 | (1 << 8), x1, y1, x2, y2)
          const c2 = guest.pointer(1, x1, y1)
          return c1 || c2 || guest.motionPending()
        }, true)
      } else {
        update(() => guest.pointer2(3, x1, y1, x2, y2) || guest.motionPending())
      }
    },
    scroll(dy,dx,at) {
      if (paused || disposed || failed || prompt || picker.visible()) return
      if (!Number.isFinite(dy) || !Number.isFinite(dx) || (!dy && !dx)) return
      const scaleX = display.px / Math.max(1, display.width)
      const scaleY = display.py / Math.max(1, display.height)
      const capX = display.px * 0.45, capY = display.py * 0.45
      const moveX = Math.max(-capX, Math.min(capX, -dx * scaleX))
      const moveY = Math.max(-capY, Math.min(capY, -dy * scaleY))
      if (!wheel) {
        const startX = at ? at.x : display.px / 2
        const startY = at ? at.y : display.py / 2
        const mag = Math.hypot(moveX, moveY)
        const slop = Math.ceil(8 * display.dpi / 160) + 2
        const slopX = mag > 0 ? (moveX / mag) * slop : 0
        const slopY = mag > 0 ? (moveY / mag) * slop : 0
        const nextX = startX + slopX + moveX
        const nextY = startY + slopY + moveY
        wheel = { x: nextX, y: nextY, timer: undefined }
        update(()=>{
          guest.pointer(0, startX, startY)
          guest.pointer(2, startX + slopX, startY + slopY)
          const changed = guest.pointer(2, nextX, nextY)
          return changed || guest.motionPending()
        })
      } else {
        if (wheel.timer !== undefined) clearTimeout(wheel.timer)
        wheel.x += moveX
        wheel.y += moveY
        const nx = wheel.x, ny = wheel.y
        update(()=>{
          const changed = guest.pointer(2, nx, ny)
          return changed || guest.motionPending()
        })
      }
      if (wheel) wheel.timer = setTimeout(()=>endWheel(true), 120)
    },
    cancel() { endWheel(false); update(()=>guest.pointer(3,0,0)) },
    openURL(url) {
      if (disposed || failed || paused || typeof url !== 'string' || !url) return false
      let handled = false
      update(() => { handled = guest.openURL(url); return true })
      return handled
    },
    clipboard(action, text) {
      if (disposed || failed) return action === 'get' ? '' : undefined
      if (action === 'get') return guest.clipboardGet()
      guest.clipboardSet(String(text ?? ''))
    },
    shake() {
      if (disposed || failed || paused) return
      launch.log('android.shake', { time: Date.now() })
    },
    async clearData() {
      if (disposed) return
      endWheel(false)
      await preferences?.clear?.()
      restart()
    },
    event(type,value) {
      if (type === 'configuration' && value) {
        configuration(value)
      } else if (type === 'biometrics') {
        if (!disposed && !failed && !paused) authenticate(value)
      } else if (type === 'pause' || type === 'resume') {
        const value = type === 'pause'
        paused = value
        if (value) { endWheel(false); stopClock(); closeBrowser(); picker.close(); editor.close(); syncWebViews() }
        // A host can pause synchronously in home() while Back is still
        // dispatching. A finished guest has no wakeup to drain that queue.
        if (!held && guest.finished()) {
          if (!value) restart()
        } else update(()=>guest.suspend(value))
      }
    },
    key(code,up) {
      if (disposed || failed || paused) return
      if (prompt) {
        if (!up && dexHost.key_action(code,false)===1) closeBrowser()
        return
      }
      if (picker.visible()) {
        if (!up && dexHost.key_action(code,false)===1) picker.cancel()
        return
      }
      if (!up && editor.command(code)) return
      const keycode = dexHost.android_keycode(code)
      if (keycode) {
        update(()=>{
          const handled = guest.keyEvent(up ? 1 : 0, keycode, 0)
          if (handled) return true
          if (up) return false
          const action = dexHost.key_action(code,!held && guest.finished())
          if (action === 1) { guest.back(); return true }
          if (action === 2) return guest.activate(0)
          if (action === 3 || action === 4) return guest.focusNext(action === 4)
          return false
        })
        return
      }
      if (up) return
      const action = dexHost.key_action(code,!held && guest.finished())
      if (action === 1) update(guest.back)
      else if (action === 2) update(()=>guest.activate(0))
      else if (action === 3 || action === 4) update(()=>guest.focusNext(action === 4))
      else if (action === 5) restart()
    },
    dispose() {
      if (disposed) return
      disposed = true
      endWheel(false)
      stopClock()
      pendingConfiguration = undefined
      inputs.length = replies.length = 0
      closeAuth()
      closeBrowser()
      picker.close()
      editor.close()
      clearWebViews()
      if (hasWebViewHost) window.removeEventListener('message', onWebViewMessage)
      surface.remove()
      if (audio) { void audio.close().catch(()=>{}); audio=undefined }
      if (measureContext?.canvas && measureContext.canvas !== surface) {
        measureContext.canvas.width = measureContext.canvas.height = 0
      }
      measureContext = undefined
      fontProbe = undefined
      releaseImages()
      tintLayer = tintedSource = undefined
      releaseFonts()
      if (!failed) {
        try { guest.destroy() }
        catch (error) { launch.log('activity.destroy',String(error)) }
      }
      void preferences?.dispose?.()
    },
  }
}
