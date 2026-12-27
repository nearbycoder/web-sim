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

function unwrapGuestValue(g, val, depth = 0) {
  if (depth > 16 || val === null || val === undefined) return val
  if (typeof val === 'boolean' || typeof val === 'string') return val
  if (typeof val === 'bigint') return Number(val)
  if (typeof val === 'number') {
    const rec = g?.objects?.get(val)
    if (rec) {
      if (rec.name === 'NSNull') return null
      if (rec.name === 'NSString' || rec.name === 'NSURL') return typeof rec.value === 'string' ? rec.value : String(rec.value ?? '')
      if (rec.name === 'NSNumber') return typeof rec.value === 'boolean' || typeof rec.value === 'number' ? rec.value : Number(rec.value ?? 0)
      if (rec.name === 'NSArray' && Array.isArray(rec.value)) return rec.value.map(item => unwrapGuestValue(g, item, depth + 1))
      if (rec.name === 'NSDictionary' && rec.value && typeof rec.value === 'object') return unwrapGuestValue(g, rec.value, depth + 1)
      return unwrapGuestValue(g, rec.value, depth + 1)
    }
    return val
  }
  if (Array.isArray(val)) return val.map(item => unwrapGuestValue(g, item, depth + 1))
  if (typeof val === 'object') {
    const out = Object.create(null)
    for (const key of Object.keys(val)) {
      out[key] = unwrapGuestValue(g, val[key], depth + 1)
    }
    return out
  }
  return val
}

export function extractJSArguments(g, ptr) {
  if (!ptr || ptr === g?.emptyDict) return Object.create(null)
  const rec = g?.objects?.get(ptr)
  if (rec) {
    if (rec.name === 'NSDictionary' && rec.value && typeof rec.value === 'object') {
      return unwrapGuestValue(g, rec.value)
    }
    return Object.create(null)
  }
  if (typeof g?.dictionary === 'function') {
    try {
      const raw = g.dictionary(ptr, 32, pos => g.anyValue(pos), 'SS')
      if (raw && typeof raw === 'object') return unwrapGuestValue(g, raw)
    } catch {}
  }
  return Object.create(null)
}

function safeJsonLiteral(val) {
  if (val === undefined) return 'undefined'
  const raw = JSON.stringify(val)
  if (raw === undefined) return 'undefined'
  return raw.replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
}

export function buildAsyncJavaScript(body, args) {
  const entries = args && typeof args === 'object' ? Object.entries(args) : []
  const valid = entries.filter(([k]) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k))
  const names = valid.map(([k]) => k).join(', ')
  const values = '[' + valid.map(([, v]) => safeJsonLiteral(v)).join(',') + ']'
  return `(async function(${names}){\n${String(body ?? '')}\n}).apply(window,${values})`
}

function makeWKError(g, error) {
  if (typeof error === 'number' && g.objects?.has(error)) return error
  const message = typeof error === 'string'
    ? error
    : (error && typeof error === 'object' && typeof error.message === 'string' ? error.message : String(error ?? 'JavaScript evaluation failed'))
  const domain = error && typeof error === 'object' && typeof error.domain === 'string' ? error.domain : 'WKErrorDomain'
  const code = error && typeof error === 'object' && typeof error.code === 'number' ? error.code : 4
  return g.object('NSError', { domain, code, localizedDescription: message })
}

function writeSwiftAnyOptional(g, outPtr, val) {
  if (!outPtr) return
  if (val === undefined) {
    g.zeroBytes?.(outPtr, 32)
    return
  }
  if (typeof g.bridgeAny === 'function') {
    g.bridgeAny(outPtr, clonePlain(val))
    return
  }
  g.zeroBytes?.(outPtr, 32)
}

function completeSwiftEval(g, completion, payload, error) {
  const hasError = error !== undefined && error !== null && error !== 0
  const val = payload ? payload.value : undefined
  completion.resolved = true
  completion.value = val
  completion.error = hasError ? error : null
  if (completion.outPtr) {
    if (hasError) g.zeroBytes?.(completion.outPtr, 32)
    else writeSwiftAnyOptional(g, completion.outPtr, val)
  }
  if (completion.waiter) {
    const waiter = completion.waiter
    completion.waiter = null
    const errObj = hasError ? makeWKError(g, error) : 0
    g.resume?.(waiter, { 0: completion.outPtr || 0, 20: errObj, 21: 0 })
  }
}

const MAX_INLINE_ASSET_BYTES = 8 * 1024 * 1024
const ASSET_MIMES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', svg: 'image/svg+xml', ico: 'image/x-icon',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
  css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', json: 'application/json',
}

function bytesToBase64(bytes) {
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

function base64ToBytes(encoded) {
  if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(encoded)
  if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(encoded, 'base64'))
  const binary = atob(encoded)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

function normalizeLocalPath(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath) return null
  let clean = rawPath.split(/[?#]/, 1)[0]
  try { clean = decodeURIComponent(clean) } catch {}
  if (clean.includes('\0') || clean.includes('\\')) return null
  const parts = []
  for (const seg of clean.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      if (!parts.length) return null
      parts.pop()
    } else parts.push(seg)
  }
  return parts.length ? parts.join('/') : null
}

function resolveCandidatePaths(ref, baseURL) {
  if (typeof ref !== 'string') return []
  const trimmed = ref.trim()
  if (!trimmed || /^(https?:|data:|blob:|javascript:|mailto:|tel:|#)/i.test(trimmed)) return []
  const out = []
  const add = p => { if (p && !out.includes(p)) out.push(p) }
  const addNormalized = raw => {
    const stripped = raw.startsWith('/app/') ? raw.slice(5) : raw.replace(/^\/+/, '')
    const norm = normalizeLocalPath(stripped)
    if (!norm) return
    add(norm)
    add('/app/' + norm)
    add('file:///app/' + norm.split('/').map(encodeURIComponent).join('/'))
    add('/' + norm)
  }
  if (/^file:\/\//i.test(trimmed)) {
    const rawPath = trimmed.slice(7)
    if (rawPath.includes('..') && !normalizeLocalPath(rawPath.replace(/^\/app\//, ''))) return []
    add(trimmed)
    add(rawPath)
    addNormalized(rawPath)
    return out
  }
  if (typeof baseURL === 'string' && /^file:\/\//i.test(baseURL.trim())) {
    try {
      const baseTrimmed = baseURL.trim()
      const resolved = new URL(trimmed, baseTrimmed)
      if (resolved.protocol === 'file:') {
        const p = resolved.pathname
        if (/^file:\/\/\/app(?:\/|$)/i.test(baseTrimmed) && !p.startsWith('/app/')) return []
        add(resolved.href)
        add(p)
        addNormalized(p)
        return out
      }
    } catch {}
  }
  const norm = normalizeLocalPath(trimmed)
  if (norm) {
    add(norm)
    add('/app/' + norm)
    add('file:///app/' + norm.split('/').map(encodeURIComponent).join('/'))
    add('/' + norm)
  }
  return out
}

function readGuestAssetBytes(g, candidates) {
  const encoder = new TextEncoder()
  for (const key of candidates) {
    const file = g.files?.get(key)
    if (file instanceof Uint8Array && file.byteLength <= MAX_INLINE_ASSET_BYTES) return file
    if (typeof file === 'string') {
      const encoded = encoder.encode(file)
      if (encoded.byteLength <= MAX_INLINE_ASSET_BYTES) return encoded
    }
    if (g.bundleResources?.contains?.(key)) {
      try {
        const bytes = g.bundleResources.read(key)
        if (bytes instanceof Uint8Array && bytes.byteLength <= MAX_INLINE_ASSET_BYTES) return bytes
      } catch {}
    }
    const rawFiles = g.bundleResources?.files
    if (rawFiles && typeof rawFiles === 'object' && !key.startsWith('/') && !key.startsWith('file://') && Object.hasOwn(rawFiles, key)) {
      try {
        const entry = rawFiles[key]
        const bytes = entry instanceof Uint8Array
          ? entry
          : (typeof entry === 'string' ? base64ToBytes(entry) : null)
        if (bytes && bytes.byteLength <= MAX_INLINE_ASSET_BYTES) return bytes
      } catch {}
    }
  }
  return null
}

function guestFile(g, path) {
  const candidates = resolveCandidatePaths(path, 'file:///app/')
  if (typeof path === 'string' && !candidates.includes(path)) candidates.unshift(path)
  const bytes = readGuestAssetBytes(g, candidates)
  if (bytes) return decoder.decode(bytes)
}

function resolveLocalAssets(g, html, baseURL) {
  if (typeof html !== 'string' || !html) return html
  const hasResources = (g.files && g.files.size > 0) ||
    (g.bundleResources && (typeof g.bundleResources.contains === 'function' || (g.bundleResources.files && Object.keys(g.bundleResources.files).length > 0)))
  if (!hasResources) return html
  const allowRelative = !baseURL || /^file:\/\//i.test(String(baseURL).trim())
  let out = html
  // Inline local <script ... src="..."></script>
  out = out.replace(/<script\b([^>]*?)\bsrc\s*=\s*(["'])([^"']+)\2([^>]*)>\s*<\/script>/gi, (match, pre, _q, src, post) => {
    if (!allowRelative && !/^file:\/\//i.test(src.trim())) return match
    const bytes = readGuestAssetBytes(g, resolveCandidatePaths(src, baseURL))
    if (!bytes) return match
    const source = decoder.decode(bytes).replace(/<\/(script)/gi, '<\\/$1')
    const attrs = (pre + ' ' + post).replace(/\s+/g, ' ').trim()
    return attrs ? `<script ${attrs}>${source}</script>` : `<script>${source}</script>`
  })
  // Inline local <link ... rel="stylesheet" ... href="...">
  out = out.replace(/<link\b([^>]*?)>/gi, (match, attrs) => {
    if (!/\brel\s*=\s*(["'])stylesheet\1/i.test(attrs)) return match
    const hrefMatch = attrs.match(/\bhref\s*=\s*(["'])([^"']+)\1/i)
    if (!hrefMatch) return match
    const href = hrefMatch[2]
    if (!allowRelative && !/^file:\/\//i.test(href.trim())) return match
    const bytes = readGuestAssetBytes(g, resolveCandidatePaths(href, baseURL))
    if (!bytes) return match
    const css = decoder.decode(bytes).replace(/<\/style/gi, '<\\/style')
    return `<style>${css}</style>`
  })
  // Inline local <img|source ... src="..."> as data: URLs
  out = out.replace(/(<(?:img|source)\b[^>]*?\bsrc\s*=\s*)(["'])([^"']+)\2/gi, (match, prefix, quote, src) => {
    if (!allowRelative && !/^file:\/\//i.test(src.trim())) return match
    const bytes = readGuestAssetBytes(g, resolveCandidatePaths(src, baseURL))
    if (!bytes) return match
    const ext = src.split(/[?#]/, 1)[0].split('.').pop()?.toLowerCase() || ''
    const mime = ASSET_MIMES[ext] || 'application/octet-stream'
    return `${prefix}${quote}data:${mime};base64,${bytesToBase64(bytes)}${quote}`
  })
  return out
}

function collectSwiftUIWebViews(g) {
  const ids = new Map()
  if (!Array.isArray(g.tree)) return ids
  const walk = list => {
    if (!Array.isArray(list)) return
    for (const node of list) {
      if (!node || node.hidden) continue
      if (node.kind === 'webview' && typeof node.webViewId === 'number' && node.webViewId > 0) {
        ids.set(node.webViewId, true)
      }
      if (Array.isArray(node.children)) walk(node.children)
    }
  }
  for (const page of g.tree) {
    if (page && Array.isArray(page.elements)) walk(page.elements)
  }
  return ids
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
    resolveAssets: (html, baseURL) => resolveLocalAssets(g, html, baseURL),
    swiftUIWebViews: () => collectSwiftUIWebViews(g),
    titleText: html => html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1],
    collapseSpace: text => text.replace(/\s+/g, ' ').trim(),
    isNull: (record, key) => record[key] === null,
    wrapNull: kind => g.object(kind, null),
    wrapBool: val => g.object('NSNumber', typeof g.bridgeAny === 'function' ? !!val : (val ? 1 : 0)),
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
    buildAsyncScript: (body, argsPtr) => buildAsyncJavaScript(body, extractJSArguments(g, argsPtr)),
    completeSwiftEval: (completion, payload, error) => completeSwiftEval(g, completion, payload, error),
    evaluate: job => evaluate(g, job),
  }
  bridges.set(g, host)
  return host
}

export function webViewImport(g, name) {
  if (name === decisionSymbol) {
    call(wk.wk_decide, bridge(g))
    return true
  }
  if (name === '_$sSo9WKWebViewC6WebKitE19callAsyncJavaScript_9arguments2in12contentWorldypSgSS_SDySSypGSo11WKFrameInfoCSgSo09WKContentL0CtYaKF') {
    callAsyncJavaScriptSwift(g)
    return true
  }
  if (name === '_$sSo9WKWebViewC6WebKitE19callAsyncJavaScript_9arguments2in12contentWorldypSgSS_SDySSypGSo11WKFrameInfoCSgSo09WKContentL0CtYaKFfA0_') {
    g.ret(g.emptyDict ?? 0)
    return true
  }
  if (name === '_$sSo9WKWebViewC6WebKitE19callAsyncJavaScript_9arguments2in12contentWorldypSgSS_SDySSypGSo11WKFrameInfoCSgSo09WKContentL0CtYaKFfA1_') {
    g.ret(0)
    return true
  }
  return false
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
export function createWebPage(g) { return value(wk.wk_create_page, bridge(g)) }
export function ensureWebView(g, ptr) { return value(wk.wk_ensure_view, bridge(g), ptr) }
export function webPageInfo(g, ptr) { return value(wk.wk_page_info, bridge(g), ptr) }
export function webPageLoadHTML(g, ptr, html, baseURL) { return call(wk.wk_page_load_html, bridge(g), ptr, html, baseURL) }
export function webPageLoadRequest(g, ptr, req) { return call(wk.wk_page_load_request, bridge(g), ptr, req) }
export function webPageReload(g, ptr, fromOrigin) { return call(wk.wk_page_reload, bridge(g), ptr, !!fromOrigin) }

export function callAsyncJavaScriptSwift(g) {
  const self = g.x(20)
  const isStringHi = w => (BigInt.asUintN(64, w) >> 60n) >= 8n
  let outPtr, body, argsPtr
  if (isStringHi(g.reg(2))) {
    outPtr = g.x(0)
    body = g.str(1)
    argsPtr = g.x(3)
  } else {
    outPtr = g.x(8)
    body = g.str(0)
    argsPtr = g.x(2)
  }
  const args = extractJSArguments(g, argsPtr)
  const script = buildAsyncJavaScript(body, args)
  const completion = { outPtr, resolved: false, value: undefined, error: null, waiter: null }
  value(wk.wk_eval_async, bridge(g), self, script, completion)
  if (completion.resolved) {
    const errObj = completion.error != null ? makeWKError(g, completion.error) : 0
    g.reg(0, BigInt(outPtr || 0))
    g.reg(20, BigInt(errObj))
    g.reg(21, 0n)
    if (g.currentTask && g.x(22)) g.continuation = g.ptr(g.x(22) + 8)
    return
  }
  if (g.currentTask) {
    g.suspend('webview_eval')
    const waiter = g.waiters.at(-1)
    if (waiter) {
      waiter.out = outPtr
      completion.waiter = waiter
    }
  }
}
