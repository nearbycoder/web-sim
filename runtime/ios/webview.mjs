// WebKit and SafariServices share the same Oil state machine in Node and
// the worker. Only guest ABI access, JS value conversion and async eval
// leave the synchronous Oil entry.
import { oilRefs } from '../oil-refs.mjs'
import makeWebView from '../wasm/webview.mjs'
import { invokeGuestBlock, retainGuestBlock } from './services.mjs'

const decoder = new TextDecoder()

const { refs, pin, access, methods, call, value } = oilRefs()
const wk = makeWebView({
  ...access, ...methods,
  is_object: i => refs[i] != null && typeof refs[i] === 'object',
  is_number: i => typeof refs[i] === 'number',
  as_number: i => Number.isSafeInteger(refs[i]) ? refs[i] : 0,
  float_bits: i => { floats[0] = Number(refs[i]); return wk.cells[0] },
  float_ref: () => pin(floats[0]),
})
const floats = new Float64Array(wk.cells.buffer, wk.cells.byteOffset, 1)
const decisionSymbol = '__wkwebview_decision_handler'
export const {
  WKNavigationActionPolicyCancel, WKNavigationActionPolicyAllow,
  WKNavigationTypeLinkActivated, WKNavigationTypeFormSubmitted, WKNavigationTypeBackForward,
  WKNavigationTypeReload, WKNavigationTypeFormResubmitted, WKNavigationTypeOther,
  WKUserScriptInjectionTimeAtDocumentStart, WKUserScriptInjectionTimeAtDocumentEnd,
} = value(wk.wk_constants)
export const webViewHostNames = new Set(value(wk.wk_classes))
export function isWebViewClass(name) { return webViewHostNames.has(name) }

function clonePlain(val, depth = 0) {
  if (depth > 16 || val === null || typeof val !== 'object') return val
  if (Array.isArray(val)) return val.map(item => clonePlain(item, depth + 1))
  const out = Object.create(null)
  for (const key of Object.keys(val)) {
    out[key] = clonePlain(val[key], depth + 1)
  }
  return out
}

function guestFile(g, path) {
  const v = g.files?.get(path)
  if (v instanceof Uint8Array) return decoder.decode(v)
  if (typeof v === 'string') return v
  if (g.bundleResources?.contains?.(path)) {
    try {
      const bytes = g.bundleResources.read(path)
      if (bytes instanceof Uint8Array) return decoder.decode(bytes)
    } catch {}
  }
}

function decisionBlock(g) {
  const block = g.alloc(40), descriptor = g.alloc(16)
  g.put(descriptor, 0, 40)
  g.put(block, g.symbol('__NSConcreteGlobalBlock'), 0, g.symbol(decisionSymbol), descriptor, 0)
  return block
}

function evaluate(g, job) {
  const { evalId } = job
  const resolve = v => deliverEvalResult(g, evalId, v, null)
  const reject = err => deliverEvalResult(g, evalId, undefined, err)
  let result
  try { result = g.options.webViewEval(job) }
  catch (error) { reject(error); return }
  if (result && typeof result.then === 'function') result.then(resolve, reject)
  else if (result !== undefined) resolve(result)
}

const bridges = new WeakMap()
function bridge(g) {
  let host = bridges.get(g)
  if (host) return host
  host = {
    guest: g,
    signed: i => Number(BigInt.asIntN(64, g.reg(i))),
    wordBits: v => BigInt.asUintN(64, BigInt(v)),
    word: ptr => Number(g.word(ptr)),
    objName: ptr => g.objName?.(ptr),
    isFunction: v => typeof v === 'function',
    isURL: v => v instanceof URL,
    isMap: v => v instanceof Map,
    newSet: () => new Set(),
    dictionary: () => Object.create(null),
    file: path => guestFile(g, path),
    titleText: html => html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1],
    collapseSpace: text => text.replace(/\s+/g, ' ').trim(),
    isNull: (record, key) => record[key] === null,
    wrapNull: kind => g.object(kind, null),
    clonePlain,
    method(receiver, selector) {
      try {
        const cls = g.ptr(receiver)
        if (cls) return g.method(cls, selector)
      } catch {}
    },
    call(receiver, method, args) {
      const regs = { 0: receiver, 1: method.sel, 21: 0 }
      args.forEach((v, i) => { regs[i + 2] = v })
      g.call(method.imp, regs)
    },
    decisionBlock: () => decisionBlock(g),
    retainBlock: block => retainGuestBlock(g, block),
    invokeBlock: (block, ...args) => invokeGuestBlock(g, block, ...args),
    evaluate: job => evaluate(g, job),
  }
  bridges.set(g, host)
  return host
}

export function webViewImport(g, name) {
  if (name !== decisionSymbol) return false
  call(wk.wk_decide, bridge(g))
  return true
}

export function webViewMessage(g, obj, selector) {
  if (!obj || typeof selector !== 'string' || selector.length > 128) return false
  const rec = g.objects?.get(obj)
  const kind = isWebViewClass(rec?.base) ? rec.base : isWebViewClass(rec?.name) ? rec.name : g.objName?.(obj)
  return isWebViewClass(kind) && call((h, id) => wk.wk_message(h, id, kind, selector), bridge(g), obj)
}

export function deliverWebViewMessage(g, webViewId, handlerName, body) {
  return call(wk.wk_deliver_message, bridge(g), webViewId, handlerName, { value: body })
}

export function deliverWebViewNavigation(g, webViewId, event) {
  return call(wk.wk_navigation, bridge(g), webViewId, event)
}

export function deliverEvalResult(g, evalId, result, error) {
  return call(wk.wk_eval_result, bridge(g), evalId, { value: result }, error)
}

export function drainWebViewEvals(g) { return value(wk.wk_drain, bridge(g)) }
export function emitWebViewNodes(g) { return value(wk.wk_nodes, bridge(g)) }
