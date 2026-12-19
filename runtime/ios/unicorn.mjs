// Load Unicorn.js and capture its live WebAssembly.Memory without copying.
// Safe with both browser (importScripts / instantiateStreaming) and Node ESM.

let activeLoads = 0
let savedInstantiate = null
let savedStreaming = null
let listeners = null

function extractMemory(obj, imports) {
  const inst = obj?.instance || obj
  if (inst?.exports) {
    for (const val of Object.values(inst.exports)) {
      if (val instanceof WebAssembly.Memory) return val
    }
  }
  if (imports && typeof imports === 'object') {
    for (const ns of Object.values(imports)) {
      if (ns && typeof ns === 'object') {
        for (const val of Object.values(ns)) {
          if (val instanceof WebAssembly.Memory) return val
        }
      }
    }
  }
  return null
}

function installCapture(onMemory) {
  if (activeLoads === 0) {
    listeners = new Set()
    savedInstantiate = WebAssembly.instantiate
    savedStreaming = WebAssembly.instantiateStreaming
    WebAssembly.instantiate = function patchedInstantiate(...args) {
      const p = savedInstantiate.apply(WebAssembly, args)
      return Promise.resolve(p).then(res => {
        const mem = extractMemory(res, args[1])
        if (mem && listeners) for (const fn of listeners) fn(mem)
        return res
      })
    }
    if (typeof savedStreaming === 'function') {
      WebAssembly.instantiateStreaming = function patchedStreaming(...args) {
        const p = savedStreaming.apply(WebAssembly, args)
        return Promise.resolve(p).then(res => {
          const mem = extractMemory(res, args[1])
          if (mem && listeners) for (const fn of listeners) fn(mem)
          return res
        })
      }
    }
  }
  activeLoads++
  listeners.add(onMemory)
  return () => {
    listeners?.delete(onMemory)
    activeLoads--
    if (activeLoads === 0) {
      WebAssembly.instantiate = savedInstantiate
      if (savedStreaming !== undefined) WebAssembly.instantiateStreaming = savedStreaming
      savedInstantiate = null
      savedStreaming = null
      listeners = null
    }
  }
}

export async function loadUnicorn(factory = globalThis.MUnicorn) {
  if (!factory) throw new Error('Unicorn factory is required')
  if (typeof factory !== 'function') return factory
  let captured = null
  const release = installCapture(mem => { captured = mem })
  try {
    const uc = await factory()
    if (captured && !uc.wasmMemory) uc.wasmMemory = captured
    return uc
  } finally {
    release()
  }
}
