// Private host for this compiled Compose build. Configuration changes reuse the
// existing scene and Kotlin state. Dimensions are device DP, independent of zoom.
(() => {
  const root = document.querySelector('#root')
  const host = parent.webSimActivities.get(window)
  let receiver
  const pending = []
  const requests = new Set()
  window.addEventListener('pagehide',() => {
    for (const controller of requests) controller.abort()
  })
  const send = (type,value='') => receiver ? receiver(type,value) : pending.push([type,value])
  Object.defineProperty(window,'devicePixelRatio',{get:() => host.display().scale})
  function resize() {
    const m = host.display()
    root.style.inset = [m.top,m.right,m.bottom,m.left].map(n => n+'px').join(' ')
    window.dispatchEvent(new Event('resize'))
  }

  // Skia renders on invalidation. Count only browser frames with a real GPU draw.
  const get = HTMLCanvasElement.prototype.getContext
  HTMLCanvasElement.prototype.getContext = function(type,options) {
    if (type !== 'webgl2') return get.call(this,type,options)
    const ctx = get.call(this,type,{...options,preserveDrawingBuffer:true})
    if (!ctx || ctx.webSimMeasured) return ctx
    ctx.webSimMeasured = true
    let queued = false
    for (const key of ['drawElements','drawArrays','drawElementsInstanced','drawArraysInstanced']) {
      const draw = ctx[key].bind(ctx)
      ctx[key] = (...args) => {
        const result = draw(...args)
        if (this.isConnected && !queued) {
          queued = true
          requestAnimationFrame(() => { queued = false; host.frame() })
        }
        return result
      }
    }
    return ctx
  }
  window.webSim = {
    ...host,
    http(url,method,fields,body,timeout,done) {
      const controller = new AbortController()
      requests.add(controller)
      host.request({url,method,headers:JSON.parse(fields),body,timeout,signal:controller.signal}).then(reply => {
        requests.delete(controller)
        if (controller.signal.aborted) return
        const bytes = reply.body
        done(reply.error ?? reply.status,reply.url ?? '',JSON.stringify(reply.headers ?? {}),
          bytes ? new Int8Array(bytes.buffer,bytes.byteOffset,bytes.byteLength) : new Int8Array())
      })
      return controller
    },
    send(type,value) {
      if (type === 'dark') document.body.style.background = value === 'true' ? '#0b0c10' : '#f4f5f7'
      send(type,value)
    },
    register(callback) {
      receiver = callback
      for (const pair of pending.splice(0)) send(...pair)
      host.register()
    },
    resize,
  }
  window.addEventListener('error',e => host.error(e.message || 'Could not load Compose.'))
  window.addEventListener('unhandledrejection',e => host.error(String(e.reason)))
  resize()
})()
