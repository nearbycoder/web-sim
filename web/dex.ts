import makeDexHost from '../runtime/wasm/dexhost.mjs'
import type { apkProgram } from './packages'
import { readResourceFile, readResourceFont, readResourceXML, refreshResources } from '../runtime/android/package.mjs'
import { openDex } from '../runtime/android/dex.mjs'
import { deviceRules } from '../runtime/devices.mjs'
import { status } from './launcher'
import { Paint } from './paint'
import { performanceRules } from './performance'
import { profileId } from './storage.mjs'
import type { Hardware } from './services'
import type { AccessibilityAction, Inspection, Launch, Session } from './types'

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
  if (cssCache.size >= 4096) cssCache.clear()
  cached = '#' + dexHost.argb_to_rgba(key).toString(16).padStart(8, '0')
  cssCache.set(key, cached)
  return cached
}
function cacheCanvas(ctx:CanvasRenderingContext2D) {
  const proto=Object.getPrototypeOf(ctx),props=['font','fillStyle','strokeStyle','textAlign','textBaseline'] as const
  const descs=proto?props.map(k=>Object.getOwnPropertyDescriptor(proto,k)):[]
  if(descs.length!==5||descs.some(d=>!d?.get||!d?.set))return ()=>{}
  const cur:unknown[]=Array(5),stack:unknown[][]=[]
  props.forEach((k,i)=>{
    const {get,set}=descs[i]!
    Object.defineProperty(ctx,k,{configurable:true,
      get:()=>get!.call(ctx),
      set(v:unknown){if(v!==cur[i]){set!.call(ctx,v);cur[i]=v}},
    })
  })
  const origSave=ctx.save,origRestore=ctx.restore
  ctx.save=()=>(stack.push([...cur]),origSave.call(ctx))
  ctx.restore=()=>{const s=stack.pop();if(s)cur.splice(0,5,...s);else cur.fill(undefined);return origRestore.call(ctx)}
  return ()=>{cur.fill(undefined);stack.length=0}
}

// A task runs its own bounded Oil/Wasm VM. Paint uses logical points,
// while the Android view hierarchy and the Session API use native pixels.
export function dexActivity(launch:Launch, dex:Uint8Array, resources?:Awaited<ReturnType<typeof apkProgram>>['resources'],
  preferences?:Parameters<typeof openDex>[5]): Session {
  const surface = document.createElement('canvas')
  surface.setAttribute('aria-label', launch.app.title + ' on Android')
  let display = launch.display
  let permissions = launch.permissions
  let hardware:Hardware = {
    battery:87, charging:false, online:true, dark:launch.dark, wifi:true, airplane:false,
    fontScale:1, reduceMotion:false, quiet:false, latitude:0, longitude:0,
  }
  let disposed = false, failed = false, paused = false
  let executing = false, pendingConfiguration:string|undefined
  let paint:Paint
  let resetCanvas:(()=>void)|undefined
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
  const layerStack: { canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D, parent: CanvasRenderingContext2D }[] = []
  function releaseImages() {
    for (const layer of images.values()) layer.width = layer.height = 0
    images.clear()
    rasterDepth.clear()
    for (const layer of offscreenPool) layer.width = layer.height = 0
    offscreenPool.length = 0
    layerStack.length = 0
  }
  let tintLayer:HTMLCanvasElement | undefined
  let tintedSource:HTMLCanvasElement | undefined, tintMode = 0, tintColor = 0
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
  let hasShadow = false
  let activeBlend = 0
  let activeGradient: CanvasGradient | undefined
  function runOp(code:number,w:Uint32Array,f:Float32Array,p:number,text:string,target:number) {
    const output = target ? images.get(target) : surface
    if (!output) throw new Error('Android drawing target is unavailable.')
    const ctx = target ? output.getContext('2d')! : (layerStack.length ? layerStack[layerStack.length - 1].ctx : paint.ctx)
    if (!target && code === 28) {
      if (typeof document !== 'undefined') {
        const lc = offscreenPool.pop() ?? document.createElement('canvas')
        if (lc.width !== surface.width) lc.width = surface.width
        if (lc.height !== surface.height) lc.height = surface.height
        const lctx = lc.getContext('2d')!
        lctx.setTransform(1,0,0,1,0,0)
        lctx.globalCompositeOperation = 'source-over'
        lctx.globalAlpha = 1
        lctx.clearRect(0,0,lc.width,lc.height)
        lctx.save()
        lctx.setTransform(ctx.getTransform())
        layerStack.push({ canvas: lc, ctx: lctx, parent: ctx })
      }
      return
    }
    if (!target && code === 29) {
      const layer = layerStack.pop()
      if (layer) {
        layer.ctx.restore()
        layer.parent.save()
        layer.parent.setTransform(1,0,0,1,0,0)
        layer.parent.drawImage(layer.canvas,0,0)
        layer.parent.restore()
        offscreenPool.push(layer.canvas)
      }
      return
    }
    if (code === 27) {
      activeGradient = undefined
      const kind = w[p+4] & 255
      const count = (w[p+4] >>> 8) & 15
      const alpha = w[p+5] & 255
      if (count >= 2 && ((kind === 1 && typeof ctx.createLinearGradient === 'function') ||
          (kind === 2 && typeof ctx.createRadialGradient === 'function'))) {
        const g = kind === 1
          ? ctx.createLinearGradient(f[p],f[p+1],f[p+2],f[p+3])
          : ctx.createRadialGradient(f[p],f[p+1],0,f[p],f[p+1],Math.max(0.001,f[p+2]))
        for (let i = 0; i < count; i++) {
          const pos = Math.min(1,Math.max(0,Number.isFinite(f[p+6+i*2]) ? f[p+6+i*2] : i/(count-1)))
          const argb = w[p+7+i*2] >>> 0
          const sa = (argb >>> 24) & 255
          const ma = ((sa * alpha + 127) / 255) | 0
          g.addColorStop(pos,css(((ma << 24) | (argb & 0xffffff)) >>> 0))
        }
        activeGradient = g
      }
      return
    }
    if (code === 30) { ctx.globalAlpha *= f[p]; return }
    if (code === 61) { activeBlend = 0; ctx.restore(); return }
    if (code >= 32 && code < 61) {
      const blend = dexHost.paint_blend(code) as GlobalCompositeOperation | ''
      if (!blend) throw new Error('Unsupported Android paint blend mode.')
      ctx.save()
      ctx.globalCompositeOperation = blend
      if (code === 32) ctx.globalAlpha = 1
      activeBlend = code
      return
    }
    // Oil supplies the view-local transform and clip in panel pixels.
    // Preserve a suspended dispatchDraw's Canvas as the parent basis.
    if (!target && code === 25) {
      const flags = w[p+7]
      if (flags & 1) {
        ctx.save()
        scopes++
        if (parentTransforms.length) ctx.setTransform(parentTransforms[parentTransforms.length-1])
        else ctx.setTransform(1,0,0,1,0,0)
      }
      ctx.transform(f[p],f[p+1],f[p+2],f[p+3],f[p+4],f[p+5])
      ctx.globalAlpha *= f[p+6]
      if (flags & 4) {
        ctx.beginPath()
        ctx.rect(f[p+8],f[p+9],f[p+10]-f[p+8],f[p+11]-f[p+9])
        ctx.clip()
      }
      if (flags & 2) {
        parentTransforms.push(ctx.getTransform())
        ctx.scale(display.px/display.width,display.py/display.height)
      }
      return
    }
    if (!target && code === 26) {
      parentTransforms.pop()
      ctx.restore()
      scopes--
      return
    }
    if (code === 0) {
      ctx.save()
      scopes++
      originX = w[p] | 0
      originY = w[p+1] | 0
      if (parentTransforms.length) {
        ctx.setTransform(parentTransforms[parentTransforms.length-1])
        ctx.translate(originX,originY)
      } else ctx.setTransform(1,0,0,1,originX,originY)
      ctx.beginPath()
      ctx.rect(0,0,w[p+2],w[p+3])
      ctx.clip()
      return
    }
    if (code === 1 || code === 2 || code === 3) {
      if (code === 1) ctx.save()
      else ctx.restore()
      const change = code === 1 ? 1 : -1
      if (target) rasterDepth.set(target,(rasterDepth.get(target)??0)+change)
      else if (!layerStack.length) scopes += change
      return
    }
    if (code === 18) {
      ctx.save()
      scopes++
      ctx.beginPath()
      ctx.rect(sx(w[p]),sy(w[p+1]),sx(w[p+2]),sy(w[p+3]))
      ctx.clip()
      return
    }
    if (code === 19) { ctx.restore(); scopes--; return }
    if (code === 16) {
      ctx.save()
      scopes++
      // Descendant widget coordinates are absolute device pixels.
      ctx.translate((w[p]|0)-originX,(w[p+1]|0)-originY)
      parentTransforms.push(ctx.getTransform())
      ctx.scale(display.px/display.width,display.py/display.height)
      ctx.textBaseline = 'middle'
      return
    }
    if (code === 17) {
      ctx.restore()
      scopes--
      parentTransforms.pop()
      originX = w[p] | 0
      originY = w[p+1] | 0
      return
    }
    if (code === 4) {
      if (target) ctx.setTransform(f[p],f[p+1],f[p+2],f[p+3],f[p+4],f[p+5])
      else if (parentTransforms.length) {
        ctx.setTransform(parentTransforms[parentTransforms.length-1])
        ctx.transform(f[p],f[p+1],f[p+2],f[p+3],f[p+4]+originX,f[p+5]+originY)
      } else ctx.setTransform(f[p],f[p+1],f[p+2],f[p+3],f[p+4]+originX,f[p+5]+originY)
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
    if (code === 24) { finishPath(ctx,w[p],true,!!w[p+1],0); return }
    const x=f[p], y=f[p+1], width=f[p+2]-x, height=f[p+3]-y
    if (code === 20) {
      const source = images.get(w[p+8])
      if (!source) throw new Error('Android bitmap is unavailable.')
      if (w[p+13] === 1) return
      const image = w[p+13] ? tinted(source,w[p+13]-1,w[p+12],w[p+8] <= 256) : source
      ctx.save()
      ctx.globalAlpha *= w[p+9] / 255
      ctx.imageSmoothingEnabled = !!w[p+10]
      if (hasShadow) ctx.shadowColor = 'transparent'
      ctx.drawImage(image,x,y,width,height,f[p+4],f[p+5],f[p+6]-f[p+4],f[p+7]-f[p+5])
      ctx.restore()
      return
    }
    if (code === 5 || code === 14) {
      ctx.beginPath()
      if (code === 14) {
        ctx.save()
        ctx.resetTransform()
        ctx.rect(0,0,output.width,output.height)
        ctx.restore()
      }
      ctx.rect(x,y,width,height)
      ctx.clip('evenodd')
      return
    }
    const shadowBlur = f[p+23]
    if (shadowBlur > 0) {
      hasShadow = true
      ctx.shadowColor = css(w[p+22])
      ctx.shadowBlur = shadowBlur
      ctx.shadowOffsetX = f[p+24]
      ctx.shadowOffsetY = f[p+25]
    } else if (hasShadow) {
      ctx.shadowColor = 'transparent'
      ctx.shadowBlur = 0
    }
    const color = css(w[p+8])
    const brush:string|CanvasGradient = activeGradient ?? color
    activeGradient = undefined
    if (code === 6) {
      ctx.fillStyle = color
      ctx.save()
      ctx.resetTransform()
      ctx.fillRect(0,0,output.width,output.height)
      ctx.restore()
      return
    }
    const style = w[p+9]
    if (code === 7 && style === 0 && !target) {
      if (width>0 && height>0) {
        if (activeBlend === 38 || activeBlend === 37 || activeBlend === 39 || activeBlend === 42) {
          ctx.save()
          ctx.beginPath()
          ctx.rect(x,y,width,height)
          ctx.clip()
          ctx.fillStyle = brush
          ctx.fillRect(x,y,width,height)
          ctx.restore()
        } else {
          ctx.fillStyle = brush
          ctx.fillRect(x,y,width,height)
        }
      }
      return
    }
    const fills = style !== 1 || code === 13 || (code === 12 && (w[p+19] & 24) !== 0)
    const strokes = style !== 0 || code === 10
    if (fills) ctx.fillStyle = brush
    if (strokes) {
      ctx.strokeStyle = brush
      ctx.lineWidth = f[p+10]>0 ? f[p+10] : 1
      ctx.miterLimit = f[p+11]>0 ? f[p+11] : 1
      ctx.lineCap = caps[w[p+12]]
      ctx.lineJoin = joins[w[p+13]]
    }
    if (code === 23) { finishPath(ctx,w[p],false,false,style); return }
    if (code === 12) {
      const fontSize = f[p+14]
      if (!text || !(fontSize>0)) return
      if (!target) paint.text.push(text)
      ctx.save()
      ctx.translate(x,y)
      if (f[p+16] !== 1 || f[p+17] !== 0) ctx.transform(f[p+16],0,f[p+17],1,0,0)
      ctx.font = fontSpec(fontSize,!!w[p+18],w[p+2])
      ctx.textAlign = alignments[w[p+15]]
      if (w[p+3]) ctx.direction = w[p+3] === 2 ? 'rtl' : 'ltr'
      ctx.textBaseline = 'alphabetic'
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
      ctx.restore()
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
      else if (code === 8) ctx.roundRect(x,y,width,height,{x:Math.max(0,f[p+4]),y:Math.max(0,f[p+5])})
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
        paint.ctx.fillStyle = css(color)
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
  function open() {
    const network = launch.app.android?.internet === true && launch.app.android.networkSecurityConfig === false &&
      typeof fetch === 'function' ? { profile:profileId(), log:launch.log, update, issuers:launch.androidIssuers } : undefined
    releaseImages()
    tintLayer = tintedSource = undefined
    releaseFonts()
    return openDex(dex,launch.app,canvas,resources?.strings,network,preferences,{
      feedback, refreshRate:performanceRules.panel_rate,
      permissions, resourceNames:resources?.resourceNames, resourceValues:resources?.resourceValues,
      selectResources:(dpi,dark)=>resources ? refreshResources(resources.source,resources,dpi,dark) : false,
      resourceFont:(id,index)=>resources && readResourceFont(resources.source,resources,id,index),
      resourceFile:id=>resources && readResourceFile(resources.source,resources,id),
      resourceXML:id=>resources && readResourceXML(resources.source,resources,id),
      request:launch.request, post:launch.post,
      cancelNotification:launch.cancelNotification, update,
      isActive:()=>!disposed && !failed && !paused && (launch.isActive?.() ?? true),
    })
  }
  let guest = open()
  let timer:ReturnType<typeof setTimeout>|undefined
  let frame:number|undefined, wakeAt = 0
  function stopClock() {
    if (timer !== undefined) clearTimeout(timer)
    if (frame !== undefined) cancelAnimationFrame(frame)
    timer = frame = undefined
  }
  // Oil owns the work queue and all deadlines. Keep one browser wakeup
  // and one pending animation frame, and no active loop in an idle app.
  function schedule() {
    const active = !paused && !disposed && !failed && !guest.finished()
    const ready = active && (guest.motionPending() || guest.frameDelay() === 1)
    const delay = active ? guest.wakeDelay() : 0
    const due = delay ? performance.now()+delay : 0
    const plan = dexHost.schedule_plan(active,ready,frame!==undefined,delay,timer!==undefined,due < wakeAt - 1)
    if (plan & 1) { stopClock(); return }
    if (plan & 2) frame = requestAnimationFrame(ms=>{ frame = undefined; update(()=>guest.frame(ms) || guest.motionPending()) })
    if (plan & 4) { cancelAnimationFrame(frame!); frame = undefined }
    if (plan & 8) { clearTimeout(timer); timer = undefined }
    if (plan & 16) {
      wakeAt = due
      timer = setTimeout(()=>{ timer = undefined; update(()=>guest.wake() || guest.touchDelay() === 1) },delay)
    }
  }
  function draw() {
    paint = new Paint(surface,display)
    if (!resetCanvas) resetCanvas = cacheCanvas(paint.ctx)
    else resetCanvas()
    hasShadow = false
    activeBlend = 0
    activeGradient = undefined
    let statusInk:number
    try { statusInk = guest.render() }
    finally {
      while (layerStack.length) {
        const layer = layerStack.pop()!
        layer.ctx.restore()
        offscreenPool.push(layer.canvas)
      }
      while (scopes>0) { paint.ctx.restore(); scopes-- }
      parentTransforms.length = 0
    }
    virtual = undefined
    inspection = paint.inspect()
    paint.controls.forEach((item,i)=>{ if (item.disabled) inspection.controls[i].disabled = true })
    status(paint,display,false,hardware,css(statusInk))
    launch.source()
    launch.frame()
  }
  function configure() {
    guest.reduceMotion(hardware.reduceMotion)
    guest.connectivity(hardware.online && !hardware.airplane,hardware.wifi)
    guest.configure(display,hardware.dark,hardware.fontScale)
  }
  function update(action:()=>unknown) {
    if (disposed || failed) return
    executing = true
    try {
      if (action() === false) return
      if (guest.finished()) { if (!paused) launch.home(); return }
      draw()
    } catch (error) {
      failed = true
      guest.close()
      releaseFonts()
      launch.error(error instanceof Error ? error.message : String(error))
    } finally {
      executing = false
      schedule()
      if (pendingConfiguration) {
        const value = pendingConfiguration
        pendingConfiguration = undefined
        configuration(value)
      }
    }
  }
  function configuration(value:string) {
    // Posting or cancelling can synchronously broadcast a device update.
    // Never render or collect the guest heap while Java frames are live.
    if (executing) { pendingConfiguration = value; return }
    update(()=>{
      const next = JSON.parse(value)
      if (next.permissions) {
        permissions = next.permissions
        guest.permissions(permissions)
      }
      hardware = {...hardware,...next}
      configure()
    })
  }
  function restart() {
    if (disposed) return
    stopClock()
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
  })
  try {
    configure()
    draw()
    launch.mount.append(surface)
    schedule()
  } catch (error) {
    failed = true
    guest.close()
    releaseFonts()
    throw error
  }
  const framebuffer = () => disposed || failed ? null : surface
  function flushMotion() {
    if (!disposed && !failed && !executing && guest.motionPending()) update(()=>true)
  }
  // Query virtual nodes at most once per rendered frame, solely on demand.
  // Passive inspection runs in a detached VM. Actions run on the live app.
  function inspect() {
    flushMotion()
    if (virtual || disposed || failed || paused || executing) return inspection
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
    if (!label || disposed || failed || paused || executing) return false
    inspect()
    const mask = guest.actionMask(action)
    const eligible = virtual?.filter(n=>n.label===label && dexHost.node_eligible(n.disabled,n.actions,mask))
    if (eligible?.length !== 1) return false
    const {host,virtual:id} = eligible[0]
    let handled = false
    update(()=>handled = guest.accessibilityAction(host,id,mask,label))
    return handled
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
    inspect, accessibilityAction,
    restart,
    sound(value) {
      muted=value
      if (value && audio) { void audio.close().catch(()=>{}); audio=undefined }
    },
    touch(action,point) {
      update(()=>{
        const code = deviceRules.touch_action(action)
        const changed = guest.pointer(code,point.x,point.y)
        if (code === 2 && typeof requestAnimationFrame === 'function' && !guest.finished()) return false
        return changed || guest.motionPending()
      })
    },
    cancel() { update(()=>guest.pointer(3,0,0)) },
    event(type,value) {
      if (type === 'configuration' && value) {
        configuration(value)
      } else if (type === 'pause' || type === 'resume') {
        paused = type === 'pause'
        if (!paused && guest.finished()) restart()
        else update(()=>guest.suspend(paused))
      }
    },
    key(code,up) {
      if (up || disposed || failed) return
      const action = dexHost.key_action(code,guest.finished())
      if (action === 1) update(guest.back)
      else if (action === 2) update(()=>guest.activate(0))
      else if (action === 3 || action === 4) update(()=>guest.focusNext(action === 4))
      else if (action === 5) restart()
    },
    dispose() {
      if (disposed) return
      disposed = true
      stopClock()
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
    },
  }
}
