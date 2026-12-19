import { invokeGuestBlock, retainGuestBlock } from './services.mjs'

const decoder = new TextDecoder()

export const WKNavigationActionPolicyCancel = 0
export const WKNavigationActionPolicyAllow = 1

export const WKNavigationTypeLinkActivated = 0
export const WKNavigationTypeFormSubmitted = 1
export const WKNavigationTypeBackForward = 2
export const WKNavigationTypeReload = 3
export const WKNavigationTypeFormResubmitted = 4
export const WKNavigationTypeOther = -1

export const WKUserScriptInjectionTimeAtDocumentStart = 0
export const WKUserScriptInjectionTimeAtDocumentEnd = 1

export const webViewHostNames = new Set([
  'WKWebView',
  'WKWebViewConfiguration',
  'WKPreferences',
  'WKWebpagePreferences',
  'WKUserContentController',
  'WKUserScript',
  'WKScriptMessage',
  'WKNavigationAction',
  'WKFrameInfo',
  'WKNavigation',
  'WKBackForwardList',
  'WKBackForwardListItem',
  'SFSafariViewController',
  'SFSafariViewControllerConfiguration',
])

export function isWebViewClass(name) {
  return webViewHostNames.has(name)
}

// Stored under a property name > 32 chars so GuestArena.trace() always treats it
// as a strong root and never prematurely collects pending blocks or WebViews.
const REGISTRY_KEY = '_iosWebViewRuntimeStateRegistry'
const DECISION_HANDLER_SYMBOL = '__wkwebview_decision_handler'

function ensureRegistry(g) {
  let reg = g[REGISTRY_KEY]
  if (!reg) {
    reg = {
      nextWebViewId: 1,
      nextNavigationId: 1,
      nextEvalId: 1,
      webViewsById: new Map(),
      webViewsByPtr: new Map(),
      safariControllers: new Set(),
      decisionBlocks: new Map(),
      pendingEvals: new Map(),
      evalQueue: [],
    }
    g[REGISTRY_KEY] = reg
  }
  return reg
}

function webViewKind(g, obj) {
  if (!obj) return null
  const rec = g.objects?.get(obj)
  if (rec?.base && webViewHostNames.has(rec.base)) return rec.base
  if (rec?.name && webViewHostNames.has(rec.name)) return rec.name
  const name = g.objName?.(obj)
  if (webViewHostNames.has(name)) return name
  return null
}

function readString(g, ptr) {
  if (!ptr) return ''
  const v = g.objects?.get(ptr)?.value
  if (typeof v === 'string') return v
  if (v instanceof URL) return v.href
  return v == null ? '' : String(v)
}

function readURLString(g, ptr) {
  if (!ptr) return null
  const v = g.objects?.get(ptr)?.value
  if (typeof v === 'string') return v
  if (v instanceof URL) return v.href
  if (v && typeof v === 'object') {
    if (typeof v.url === 'number') return readURLString(g, v.url)
    if (typeof v.url === 'string') return v.url
    if (v.url instanceof URL) return v.url.href
    if (typeof v.URL === 'number') return readURLString(g, v.URL)
    if (typeof v.URL === 'string') return v.URL
  }
  return null
}

function readRequestURLString(g, reqPtr) {
  if (!reqPtr) return null
  const val = g.objects?.get(reqPtr)?.value
  if (typeof val === 'string') return val
  if (val instanceof URL) return val.href
  if (val && typeof val === 'object') {
    if (typeof val.url === 'number') return readURLString(g, val.url)
    if (typeof val.url === 'string') return val.url
    if (val.url instanceof URL) return val.url.href
    if (typeof val.URL === 'number') return readURLString(g, val.URL)
    if (typeof val.URL === 'string') return val.URL
  }
  return null
}

function extractHTMLTitle(html) {
  if (typeof html !== 'string' || !html) return ''
  const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
  if (!match) return ''
  return match[1]
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

function clonePlain(val, depth = 0) {
  if (depth > 16 || val === null || typeof val !== 'object') return val
  if (Array.isArray(val)) return val.map(item => clonePlain(item, depth + 1))
  const out = Object.create(null)
  for (const key of Object.keys(val)) {
    out[key] = clonePlain(val[key], depth + 1)
  }
  return out
}

function jsToObjC(g, value) {
  if (value === undefined) return 0
  if (value === null) return g.object('NSNull', null)
  if (typeof value === 'string') return g.object('NSString', value)
  if (typeof value === 'number') return g.object('NSNumber', value)
  if (typeof value === 'boolean') return g.object('NSNumber', value ? 1 : 0)
  if (Array.isArray(value)) return g.object('NSArray', clonePlain(value))
  if (typeof value === 'object') return g.object('NSDictionary', clonePlain(value))
  return g.object('NSString', String(value))
}

function lookupDelegateMethod(g, receiver, selector) {
  if (!receiver || !selector) return null
  const classes = g.uiKit?.classes || g.hostedClasses
  if (classes?.size) {
    const rec = g.objects?.get(receiver)
    let cls = rec?.cls || (classes.has(receiver) ? Number(g.word(receiver)) : 0)
    for (let i = 0; i < 64 && cls && classes.has(cls); i++) {
      const info = classes.get(cls)
      if (!info.methods.has(selector)) info.methods.set(selector, g.method(cls, selector))
      const entry = info.methods.get(selector)
      if (entry?.imp) return entry
      cls = info.parent
    }
  }
  let cls = 0
  try { cls = g.ptr(receiver) } catch { cls = 0 }
  if (!cls) return null
  try {
    const method = g.method(cls, selector)
    return method?.imp ? method : null
  } catch {
    return null
  }
}

function callDelegate(g, delegate, selector, ...args) {
  const method = lookupDelegateMethod(g, delegate, selector)
  if (!method) return { found: false, value: 0n }
  const regs = { 0: delegate, 1: method.sel, 21: 0 }
  for (let i = 0; i < args.length; i++) regs[i + 2] = args[i]
  const out = g.call(method.imp, regs)
  return { found: true, value: out?.[0] ?? 0n }
}

function readGuestFileHTML(g, fileURL) {
  if (typeof fileURL !== 'string' || !fileURL) return null
  const candidates = [fileURL]
  if (fileURL.startsWith('file://')) candidates.push(fileURL.slice(7))
  else if (fileURL.startsWith('/')) candidates.push('file://' + fileURL)
  for (const path of candidates) {
    const val = g.files?.get(path)
    if (val instanceof Uint8Array) return decoder.decode(val)
    if (typeof val === 'string') return val
    if (g.bundleResources?.contains?.(path)) {
      try {
        const bytes = g.bundleResources.read(path)
        if (bytes instanceof Uint8Array) return decoder.decode(bytes)
      } catch {}
    }
  }
  return null
}

function createPreferencesState() {
  return {
    javaScriptEnabled: true,
    javaScriptCanOpenWindowsAutomatically: false,
    minimumFontSize: 0,
    isFraudulentWebsiteWarningEnabled: true,
  }
}

function createWebpagePreferencesState() {
  return {
    allowsContentJavaScript: true,
    preferredContentMode: 0,
  }
}

function createUserContentControllerState() {
  return {
    handlers: new Map(),
    userScripts: [],
  }
}

function createConfigurationState() {
  return {
    preferences: 0,
    defaultWebpagePreferences: 0,
    userContentController: 0,
    allowsInlineMediaPlayback: false,
    allowsAirPlayForMediaPlayback: true,
    allowsPictureInPictureMediaPlayback: true,
    mediaTypesRequiringUserActionForPlayback: 0,
    applicationNameForUserAgent: null,
    suppressesIncrementalRendering: false,
  }
}

function createWebViewState(g, obj) {
  const reg = ensureRegistry(g)
  const id = reg.nextWebViewId++
  const state = {
    id,
    ptr: obj,
    configuration: 0,
    navigationDelegate: 0,
    UIDelegate: 0,
    scrollView: 0,
    customUserAgent: null,
    allowsBackForwardNavigationGestures: false,
    allowsLinkPreview: true,
    history: [],
    historyIndex: -1,
    isLoading: false,
    estimatedProgress: 0,
    url: null,
    html: null,
    baseURL: null,
    title: '',
    currentNavigation: 0,
    lastDecision: null,
  }
  reg.webViewsById.set(id, state)
  reg.webViewsByPtr.set(obj, state)
  return state
}

function createSafariState(g, obj) {
  const reg = ensureRegistry(g)
  const state = {
    ptr: obj,
    url: null,
    urlRef: 0,
    configuration: 0,
    delegate: 0,
    preferredBarTintColor: 0,
    preferredControlTintColor: 0,
    dismissButtonStyle: 0,
    dismissed: false,
  }
  reg.safariControllers.add(state)
  return state
}

function ensureState(g, obj, kind) {
  const rec = g.objects?.get(obj)
  if (!rec) return null
  switch (kind) {
    case 'WKPreferences':
      if (!rec.value || typeof rec.value !== 'object') rec.value = createPreferencesState()
      return rec.value
    case 'WKWebpagePreferences':
      if (!rec.value || typeof rec.value !== 'object') rec.value = createWebpagePreferencesState()
      return rec.value
    case 'WKUserContentController':
      if (!rec.value || !(rec.value.handlers instanceof Map)) rec.value = createUserContentControllerState()
      return rec.value
    case 'WKUserScript':
      if (!rec.value || typeof rec.value !== 'object') {
        rec.value = { source: '', injectionTime: WKUserScriptInjectionTimeAtDocumentStart, forMainFrameOnly: true }
      }
      return rec.value
    case 'WKScriptMessage':
      if (!rec.value || typeof rec.value !== 'object') {
        rec.value = { name: '', body: 0, webView: 0, frameInfo: 0 }
      }
      return rec.value
    case 'WKWebViewConfiguration':
      if (!rec.value || typeof rec.value !== 'object') rec.value = createConfigurationState()
      return rec.value
    case 'WKNavigationAction':
      if (!rec.value || typeof rec.value !== 'object') {
        rec.value = { request: 0, navigationType: WKNavigationTypeOther, targetFrame: 0, sourceFrame: 0 }
      }
      return rec.value
    case 'WKFrameInfo':
      if (!rec.value || typeof rec.value !== 'object') {
        rec.value = { isMainFrame: true, request: 0, webView: 0 }
      }
      return rec.value
    case 'WKNavigation':
      if (!rec.value || typeof rec.value !== 'object') rec.value = { id: 0, webView: 0, url: null }
      return rec.value
    case 'WKBackForwardList':
      if (!rec.value || typeof rec.value !== 'object') rec.value = { webView: 0 }
      return rec.value
    case 'WKBackForwardListItem':
      if (!rec.value || typeof rec.value !== 'object') rec.value = { url: null, initialURL: null, title: '', index: -1 }
      return rec.value
    case 'WKWebView':
      if (!rec.webView) {
        const state = createWebViewState(g, obj)
        rec.webView = state
        rec.value = state
        rec.frame ??= { x: 0, y: 0, width: 0, height: 0 }
      }
      return rec.webView
    case 'SFSafariViewController':
      if (!rec.safari) {
        const state = createSafariState(g, obj)
        rec.safari = state
        rec.value = state
      }
      return rec.safari
    case 'SFSafariViewControllerConfiguration':
      if (!rec.value || typeof rec.value !== 'object') {
        rec.value = { entersReaderIfAvailable: false, barCollapsingEnabled: true }
      }
      return rec.value
    default:
      return rec.value ?? null
  }
}

function ensureConfigSubobject(g, configState, field, className) {
  if (!configState[field]) {
    const ptr = g.object(className)
    ensureState(g, ptr, className)
    configState[field] = ptr
  }
  return configState[field]
}

function ensureWebViewConfiguration(g, state) {
  if (!state.configuration) {
    const ptr = g.object('WKWebViewConfiguration')
    ensureState(g, ptr, 'WKWebViewConfiguration')
    state.configuration = ptr
  }
  return state.configuration
}

function makeBackForwardItem(g, entry, index) {
  if (!entry) return 0
  return g.object('WKBackForwardListItem', {
    url: entry.url,
    initialURL: entry.url,
    title: entry.title || '',
    index,
  })
}

function createDecisionBlock(g, onDecision) {
  const reg = ensureRegistry(g)
  const block = g.alloc(40)
  const desc = g.alloc(16)
  g.put(desc, 0, 40)
  const isa = g.symbol('__NSConcreteGlobalBlock')
  const invoke = g.symbol(DECISION_HANDLER_SYMBOL)
  g.put(block, isa, 0, invoke, desc, 0)
  let decided = false
  reg.decisionBlocks.set(block, policy => {
    if (decided) return
    decided = true
    reg.decisionBlocks.delete(block)
    onDecision(policy)
  })
  return block
}

function createErrorObject(g, error, defaultDomain = 'NSURLErrorDomain', defaultCode = -1009) {
  if (typeof error === 'number' && g.objects?.has(error)) return error
  const domain = (error && typeof error === 'object' && typeof error.domain === 'string') ? error.domain : defaultDomain
  const code = (error && typeof error === 'object' && typeof error.code === 'number') ? error.code : defaultCode
  const localizedDescription = typeof error === 'string'
    ? error
    : (error && typeof error === 'object' && typeof error.message === 'string' ? error.message : String(error ?? 'Error'))
  return g.object('NSError', { domain, code, localizedDescription })
}

function commitNavigation(g, webViewObj, state, navObj, spec) {
  const title = spec.title ?? extractHTMLTitle(spec.html) ?? ''
  if (spec.pushHistory) {
    if (state.historyIndex < state.history.length - 1) {
      state.history.splice(state.historyIndex + 1)
    }
    state.history.push({
      url: spec.url ?? null,
      html: spec.html ?? null,
      baseURL: spec.baseURL ?? null,
      title,
    })
    state.historyIndex = state.history.length - 1
  } else if (typeof spec.targetHistoryIndex === 'number' &&
      spec.targetHistoryIndex >= 0 &&
      spec.targetHistoryIndex < state.history.length) {
    state.historyIndex = spec.targetHistoryIndex
  }

  state.url = spec.url ?? null
  state.html = spec.html ?? null
  state.baseURL = spec.baseURL ?? null
  state.title = title
  state.currentNavigation = navObj
  state.isLoading = true
  state.estimatedProgress = 0.1
  g.dirty = true

  const delegate = state.navigationDelegate
  if (delegate) {
    callDelegate(g, delegate, 'webView:didStartProvisionalNavigation:', webViewObj, navObj)
  }

  // If stopLoading was called inside didStartProvisionalNavigation:, abort commit.
  if (state.currentNavigation !== navObj) return

  state.estimatedProgress = 0.5
  if (delegate) {
    callDelegate(g, delegate, 'webView:didCommitNavigation:', webViewObj, navObj)
  }

  if (state.currentNavigation !== navObj) return

  if (!g.options?.webViewManualNavigation) {
    state.isLoading = false
    state.estimatedProgress = 1.0
    g.dirty = true
    if (delegate) {
      callDelegate(g, delegate, 'webView:didFinishNavigation:', webViewObj, navObj)
    }
  }
}

function beginNavigation(g, webViewObj, state, spec) {
  const reg = ensureRegistry(g)
  const navId = reg.nextNavigationId++
  const navObj = g.object('WKNavigation', {
    id: navId,
    webView: webViewObj,
    url: spec.url ?? null,
    navigationType: spec.navigationType,
  })

  let requestPtr = spec.requestPtr || 0
  if (!requestPtr) {
    const urlObj = g.object('NSURL', spec.url || 'about:blank')
    requestPtr = g.object('NSURLRequest', { url: urlObj, headers: Object.create(null) })
  }
  const frameInfo = g.object('WKFrameInfo', {
    isMainFrame: true,
    request: requestPtr,
    webView: webViewObj,
  })
  const actionObj = g.object('WKNavigationAction', {
    request: requestPtr,
    navigationType: spec.navigationType,
    targetFrame: frameInfo,
    sourceFrame: frameInfo,
  })

  const applyDecision = policy => {
    const allowed = Number(policy) !== WKNavigationActionPolicyCancel
    state.lastDecision = allowed ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel
    if (!allowed) {
      state.isLoading = false
      if (state.currentNavigation === navObj) state.currentNavigation = 0
      return
    }
    commitNavigation(g, webViewObj, state, navObj, spec)
  }

  const delegate = state.navigationDelegate
  const policyMethod = delegate
    ? lookupDelegateMethod(g, delegate, 'webView:decidePolicyForNavigationAction:decisionHandler:')
    : null

  if (policyMethod) {
    let inSyncCall = true
    let syncDecision = null
    const decisionBlock = createDecisionBlock(g, policy => {
      if (inSyncCall) {
        syncDecision = policy
      } else {
        applyDecision(policy)
      }
    })
    g.call(policyMethod.imp, {
      0: delegate,
      1: policyMethod.sel,
      2: webViewObj,
      3: actionObj,
      4: decisionBlock,
      21: 0,
    })
    inSyncCall = false
    if (syncDecision !== null) {
      applyDecision(syncDecision)
    }
  } else {
    applyDecision(WKNavigationActionPolicyAllow)
  }

  return navObj
}

function findWebViewState(g, webViewId) {
  const reg = g[REGISTRY_KEY]
  if (!reg) return null
  return reg.webViewsById.get(webViewId) || reg.webViewsByPtr.get(webViewId) || null
}

function removeChildView(g, childPtr) {
  const child = g.objects?.get(childPtr)
  if (!child) return
  const oldParent = child.parent
  if (oldParent) {
    const parent = g.objects?.get(oldParent)
    if (parent?.children) {
      const idx = parent.children.indexOf(childPtr)
      if (idx >= 0) parent.children.splice(idx, 1)
    }
  }
  child.parent = 0
  child.removedFromSuperview = true
}

function addChildView(g, parentPtr, childPtr) {
  const parent = g.objects?.get(parentPtr)
  const child = g.objects?.get(childPtr)
  if (!parent || !child) return
  let cur = parentPtr
  for (let i = 0; i < 129 && cur; i++) {
    if (i >= 128 || cur === childPtr) return
    cur = g.objects.get(cur)?.parent || 0
  }
  removeChildView(g, childPtr)
  parent.children ??= []
  parent.children.push(childPtr)
  child.parent = parentPtr
  child.removedFromSuperview = false
}

function handleCommonObjectSelectors(g, obj, kind, selector) {
  if (!g.objects?.has(obj)) {
    if (selector === 'alloc' || selector === 'allocWithZone:') {
      const inst = g.object(kind)
      ensureState(g, inst, kind)
      g.ret(inst)
      return true
    }
    if (selector === 'new') {
      const inst = g.object(kind)
      ensureState(g, inst, kind)
      g.ret(inst)
      return true
    }
    if (selector === 'class') {
      g.ret(obj)
      return true
    }
    return false
  }
  switch (selector) {
    case 'init':
      ensureState(g, obj, kind)
      g.ret(obj)
      return true
    case 'retain':
    case 'autorelease':
      g.ret(obj)
      return true
    case 'release':
    case 'dealloc':
      return true
    case 'class':
      g.ret(g.symbol('_OBJC_CLASS_$_' + kind))
      return true
    case 'isEqual:':
      g.ret(obj === g.x(2) ? 1 : 0)
      return true
    default:
      return false
  }
}

export function webViewImport(g, name) {
  if (name === DECISION_HANDLER_SYMBOL) {
    const blockPtr = g.x(0)
    const policy = Number(BigInt.asIntN(64, g.reg(1)))
    const reg = g[REGISTRY_KEY]
    const handler = reg?.decisionBlocks.get(blockPtr)
    if (handler) handler(policy)
    return true
  }
  return false
}

export function webViewMessage(g, obj, selector) {
  const kind = webViewKind(g, obj)
  if (!kind) return false

  if (handleCommonObjectSelectors(g, obj, kind, selector)) return true
  if (!g.objects?.has(obj)) return false

  const rec = g.objects.get(obj)
  const state = ensureState(g, obj, kind)

  // --- WKPreferences ---
  if (kind === 'WKPreferences') {
    switch (selector) {
      case 'javaScriptEnabled':
      case 'isJavaScriptEnabled':
        g.ret(state.javaScriptEnabled ? 1 : 0)
        return true
      case 'setJavaScriptEnabled:':
        state.javaScriptEnabled = g.x(2) !== 0
        return true
      case 'javaScriptCanOpenWindowsAutomatically':
        g.ret(state.javaScriptCanOpenWindowsAutomatically ? 1 : 0)
        return true
      case 'setJavaScriptCanOpenWindowsAutomatically:':
        state.javaScriptCanOpenWindowsAutomatically = g.x(2) !== 0
        return true
      case 'minimumFontSize':
        g.double(0, state.minimumFontSize ?? 0)
        return true
      case 'setMinimumFontSize:':
        state.minimumFontSize = g.double(0)
        return true
      case 'isFraudulentWebsiteWarningEnabled':
      case 'fraudulentWebsiteWarningEnabled':
        g.ret(state.isFraudulentWebsiteWarningEnabled ? 1 : 0)
        return true
      case 'setFraudulentWebsiteWarningEnabled:':
        state.isFraudulentWebsiteWarningEnabled = g.x(2) !== 0
        return true
    }
    return false
  }

  // --- WKWebpagePreferences ---
  if (kind === 'WKWebpagePreferences') {
    switch (selector) {
      case 'allowsContentJavaScript':
        g.ret(state.allowsContentJavaScript ? 1 : 0)
        return true
      case 'setAllowsContentJavaScript:':
        state.allowsContentJavaScript = g.x(2) !== 0
        return true
      case 'preferredContentMode':
        g.ret(state.preferredContentMode ?? 0)
        return true
      case 'setPreferredContentMode:':
        state.preferredContentMode = Number(BigInt.asIntN(64, g.reg(2)))
        return true
    }
    return false
  }

  // --- WKUserScript ---
  if (kind === 'WKUserScript') {
    switch (selector) {
      case 'initWithSource:injectionTime:forMainFrameOnly:': {
        state.source = readString(g, g.x(2))
        state.injectionTime = Number(BigInt.asIntN(64, g.reg(3)))
        state.forMainFrameOnly = g.x(4) !== 0
        g.ret(obj)
        return true
      }
      case 'source':
        g.ret(g.object('NSString', state.source))
        return true
      case 'injectionTime':
        g.ret(state.injectionTime)
        return true
      case 'isForMainFrameOnly':
      case 'forMainFrameOnly':
        g.ret(state.forMainFrameOnly ? 1 : 0)
        return true
    }
    return false
  }

  // --- WKScriptMessage ---
  if (kind === 'WKScriptMessage') {
    switch (selector) {
      case 'name':
        g.ret(g.object('NSString', state.name))
        return true
      case 'body':
        g.ret(state.body || 0)
        return true
      case 'webView':
        g.ret(state.webView || 0)
        return true
      case 'frameInfo':
        g.ret(state.frameInfo || 0)
        return true
    }
    return false
  }

  // --- WKUserContentController ---
  if (kind === 'WKUserContentController') {
    switch (selector) {
      case 'addScriptMessageHandler:name:': {
        const handler = g.x(2)
        const name = readString(g, g.x(3))
        if (name && handler) {
          state.handlers.set(name, handler)
          g.dirty = true
        }
        return true
      }
      case 'addScriptMessageHandler:contentWorld:name:': {
        const handler = g.x(2)
        const name = readString(g, g.x(4))
        if (name && handler) {
          state.handlers.set(name, handler)
          g.dirty = true
        }
        return true
      }
      case 'removeScriptMessageHandlerForName:':
      case 'removeScriptMessageHandlerForName:contentWorld:': {
        const name = readString(g, g.x(2))
        if (name) {
          state.handlers.delete(name)
          g.dirty = true
        }
        return true
      }
      case 'removeAllScriptMessageHandlers':
      case 'removeAllScriptMessageHandlersFromContentWorld:':
        state.handlers.clear()
        g.dirty = true
        return true
      case 'addUserScript:': {
        const scriptPtr = g.x(2)
        if (scriptPtr) {
          state.userScripts.push(scriptPtr)
          g.dirty = true
        }
        return true
      }
      case 'removeAllUserScripts':
        state.userScripts.length = 0
        g.dirty = true
        return true
      case 'userScripts':
        g.ret(g.object('NSArray', [...state.userScripts]))
        return true
    }
    return false
  }

  // --- WKWebViewConfiguration ---
  if (kind === 'WKWebViewConfiguration') {
    switch (selector) {
      case 'preferences':
        g.ret(ensureConfigSubobject(g, state, 'preferences', 'WKPreferences'))
        return true
      case 'setPreferences:':
        state.preferences = g.x(2)
        return true
      case 'defaultWebpagePreferences':
        g.ret(ensureConfigSubobject(g, state, 'defaultWebpagePreferences', 'WKWebpagePreferences'))
        return true
      case 'setDefaultWebpagePreferences:':
        state.defaultWebpagePreferences = g.x(2)
        return true
      case 'userContentController':
        g.ret(ensureConfigSubobject(g, state, 'userContentController', 'WKUserContentController'))
        return true
      case 'setUserContentController:':
        state.userContentController = g.x(2)
        return true
      case 'allowsInlineMediaPlayback':
        g.ret(state.allowsInlineMediaPlayback ? 1 : 0)
        return true
      case 'setAllowsInlineMediaPlayback:':
        state.allowsInlineMediaPlayback = g.x(2) !== 0
        return true
      case 'allowsAirPlayForMediaPlayback':
        g.ret(state.allowsAirPlayForMediaPlayback ? 1 : 0)
        return true
      case 'setAllowsAirPlayForMediaPlayback:':
        state.allowsAirPlayForMediaPlayback = g.x(2) !== 0
        return true
      case 'allowsPictureInPictureMediaPlayback':
        g.ret(state.allowsPictureInPictureMediaPlayback ? 1 : 0)
        return true
      case 'setAllowsPictureInPictureMediaPlayback:':
        state.allowsPictureInPictureMediaPlayback = g.x(2) !== 0
        return true
      case 'mediaTypesRequiringUserActionForPlayback':
        g.ret(state.mediaTypesRequiringUserActionForPlayback ?? 0)
        return true
      case 'setMediaTypesRequiringUserActionForPlayback:':
        state.mediaTypesRequiringUserActionForPlayback = Number(g.reg(2))
        return true
      case 'applicationNameForUserAgent':
        g.ret(state.applicationNameForUserAgent != null ? g.object('NSString', state.applicationNameForUserAgent) : 0)
        return true
      case 'setApplicationNameForUserAgent:': {
        const ptr = g.x(2)
        state.applicationNameForUserAgent = ptr ? readString(g, ptr) : null
        return true
      }
      case 'suppressesIncrementalRendering':
        g.ret(state.suppressesIncrementalRendering ? 1 : 0)
        return true
      case 'setSuppressesIncrementalRendering:':
        state.suppressesIncrementalRendering = g.x(2) !== 0
        return true
      case 'copy':
      case 'copyWithZone:': {
        const cloned = g.object('WKWebViewConfiguration', { ...state })
        g.ret(cloned)
        return true
      }
    }
    return false
  }

  // --- WKFrameInfo ---
  if (kind === 'WKFrameInfo') {
    switch (selector) {
      case 'isMainFrame':
      case 'mainFrame':
        g.ret(state.isMainFrame ? 1 : 0)
        return true
      case 'request':
        g.ret(state.request || 0)
        return true
      case 'webView':
        g.ret(state.webView || 0)
        return true
    }
    return false
  }

  // --- WKNavigationAction ---
  if (kind === 'WKNavigationAction') {
    switch (selector) {
      case 'request':
        g.ret(state.request || 0)
        return true
      case 'navigationType':
        g.ret(BigInt.asUintN(64, BigInt(state.navigationType ?? WKNavigationTypeOther)))
        return true
      case 'targetFrame':
        g.ret(state.targetFrame || 0)
        return true
      case 'sourceFrame':
        g.ret(state.sourceFrame || 0)
        return true
    }
    return false
  }

  // --- WKNavigation ---
  if (kind === 'WKNavigation') {
    return false
  }

  // --- WKBackForwardListItem ---
  if (kind === 'WKBackForwardListItem') {
    switch (selector) {
      case 'URL':
        g.ret(state.url ? g.object('NSURL', state.url) : 0)
        return true
      case 'initialURL':
        g.ret(state.initialURL ? g.object('NSURL', state.initialURL) : 0)
        return true
      case 'title':
        g.ret(g.object('NSString', state.title || ''))
        return true
    }
    return false
  }

  // --- WKBackForwardList ---
  if (kind === 'WKBackForwardList') {
    const wv = state.webView ? g.objects.get(state.webView)?.webView : null
    if (!wv) return false
    switch (selector) {
      case 'currentItem':
        g.ret(wv.historyIndex >= 0 ? makeBackForwardItem(g, wv.history[wv.historyIndex], wv.historyIndex) : 0)
        return true
      case 'backItem':
        g.ret(wv.historyIndex > 0 ? makeBackForwardItem(g, wv.history[wv.historyIndex - 1], wv.historyIndex - 1) : 0)
        return true
      case 'forwardItem':
        g.ret(wv.historyIndex >= 0 && wv.historyIndex < wv.history.length - 1
          ? makeBackForwardItem(g, wv.history[wv.historyIndex + 1], wv.historyIndex + 1)
          : 0)
        return true
      case 'backList': {
        const items = wv.historyIndex > 0
          ? wv.history.slice(0, wv.historyIndex).map((e, i) => makeBackForwardItem(g, e, i))
          : []
        g.ret(g.object('NSArray', items))
        return true
      }
      case 'forwardList': {
        const items = wv.historyIndex >= 0 && wv.historyIndex < wv.history.length - 1
          ? wv.history.slice(wv.historyIndex + 1).map((e, i) => makeBackForwardItem(g, e, wv.historyIndex + 1 + i))
          : []
        g.ret(g.object('NSArray', items))
        return true
      }
      case 'itemAtIndex:': {
        const offset = Number(BigInt.asIntN(64, g.reg(2)))
        const target = wv.historyIndex + offset
        g.ret(target >= 0 && target < wv.history.length ? makeBackForwardItem(g, wv.history[target], target) : 0)
        return true
      }
    }
    return false
  }

  // --- SFSafariViewControllerConfiguration ---
  if (kind === 'SFSafariViewControllerConfiguration') {
    switch (selector) {
      case 'entersReaderIfAvailable':
        g.ret(state.entersReaderIfAvailable ? 1 : 0)
        return true
      case 'setEntersReaderIfAvailable:':
        state.entersReaderIfAvailable = g.x(2) !== 0
        return true
      case 'barCollapsingEnabled':
        g.ret(state.barCollapsingEnabled ? 1 : 0)
        return true
      case 'setBarCollapsingEnabled:':
        state.barCollapsingEnabled = g.x(2) !== 0
        return true
    }
    return false
  }

  // --- SFSafariViewController ---
  if (kind === 'SFSafariViewController') {
    switch (selector) {
      case 'initWithURL:':
      case 'initWithURL:configuration:':
      case 'initWithURL:entersReaderIfAvailable:': {
        const urlPtr = g.x(2)
        state.urlRef = urlPtr
        state.url = readURLString(g, urlPtr)
        if (selector === 'initWithURL:configuration:') {
          state.configuration = g.x(3) || 0
        } else if (selector === 'initWithURL:entersReaderIfAvailable:') {
          const cfg = g.object('SFSafariViewControllerConfiguration')
          const cfgState = ensureState(g, cfg, 'SFSafariViewControllerConfiguration')
          cfgState.entersReaderIfAvailable = g.x(3) !== 0
          state.configuration = cfg
        }
        state.dismissed = false
        g.dirty = true
        g.ret(obj)
        return true
      }
      case 'URL':
      case 'url':
        g.ret(state.url ? g.object('NSURL', state.url) : 0)
        return true
      case 'configuration': {
        if (!state.configuration) {
          state.configuration = g.object('SFSafariViewControllerConfiguration')
          ensureState(g, state.configuration, 'SFSafariViewControllerConfiguration')
        }
        g.ret(state.configuration)
        return true
      }
      case 'delegate':
        g.ret(state.delegate || 0)
        return true
      case 'setDelegate:':
        state.delegate = g.x(2)
        return true
      case 'preferredBarTintColor':
        g.ret(state.preferredBarTintColor || 0)
        return true
      case 'setPreferredBarTintColor:':
        state.preferredBarTintColor = g.x(2)
        g.dirty = true
        return true
      case 'preferredControlTintColor':
        g.ret(state.preferredControlTintColor || 0)
        return true
      case 'setPreferredControlTintColor:':
        state.preferredControlTintColor = g.x(2)
        g.dirty = true
        return true
      case 'dismissButtonStyle':
        g.ret(state.dismissButtonStyle ?? 0)
        return true
      case 'setDismissButtonStyle:':
        state.dismissButtonStyle = Number(BigInt.asIntN(64, g.reg(2)))
        g.dirty = true
        return true
      case 'dismiss':
      case 'dismissViewControllerAnimated:completion:': {
        state.dismissed = true
        g.dirty = true
        if (selector === 'dismissViewControllerAnimated:completion:') {
          const completion = g.x(3)
          if (completion) invokeGuestBlock(g, completion)
        }
        if (state.delegate) {
          callDelegate(g, state.delegate, 'safariViewControllerDidFinish:', obj)
        }
        return true
      }
    }
    return false
  }

  // --- WKWebView ---
  if (kind === 'WKWebView') {
    switch (selector) {
      case 'initWithFrame:':
      case 'initWithFrame:configuration:': {
        const x = g.double(0), y = g.double(1), width = g.double(2), height = g.double(3)
        if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(width) && Number.isFinite(height)) {
          rec.frame = { x, y, width, height }
        }
        if (selector === 'initWithFrame:configuration:') {
          const cfgPtr = g.x(2)
          if (cfgPtr) {
            state.configuration = cfgPtr
            ensureState(g, cfgPtr, 'WKWebViewConfiguration')
          } else {
            ensureWebViewConfiguration(g, state)
          }
        } else {
          ensureWebViewConfiguration(g, state)
        }
        g.dirty = true
        g.ret(obj)
        return true
      }
      case 'configuration':
        g.ret(ensureWebViewConfiguration(g, state))
        return true
      case 'frame': {
        const f = rec.frame || { x: 0, y: 0, width: 0, height: 0 }
        g.double(0, f.x || 0)
        g.double(1, f.y || 0)
        g.double(2, f.width || 0)
        g.double(3, f.height || 0)
        return true
      }
      case 'setFrame:': {
        const x = g.double(0), y = g.double(1), width = g.double(2), height = g.double(3)
        if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(width) && Number.isFinite(height)) {
          rec.frame = { x, y, width, height }
          g.dirty = true
        }
        return true
      }
      case 'bounds': {
        const f = rec.frame || { x: 0, y: 0, width: 0, height: 0 }
        g.double(0, 0)
        g.double(1, 0)
        g.double(2, f.width || 0)
        g.double(3, f.height || 0)
        return true
      }
      case 'setBounds:': {
        const width = g.double(2), height = g.double(3)
        if (Number.isFinite(width) && Number.isFinite(height)) {
          const f = rec.frame || { x: 0, y: 0, width: 0, height: 0 }
          rec.frame = { ...f, width, height }
          g.dirty = true
        }
        return true
      }
      case 'hidden':
      case 'isHidden':
        g.ret(rec.hidden ? 1 : 0)
        return true
      case 'setHidden:':
        rec.hidden = g.x(2) !== 0
        g.dirty = true
        return true
      case 'alpha':
        g.double(0, rec.alpha ?? 1.0)
        return true
      case 'setAlpha:': {
        const a = g.double(0)
        if (Number.isFinite(a)) {
          rec.alpha = Math.max(0, Math.min(1, a))
          g.dirty = true
        }
        return true
      }
      case 'opaque':
      case 'isOpaque':
        g.ret((rec.opaque ?? true) ? 1 : 0)
        return true
      case 'setOpaque:':
        rec.opaque = g.x(2) !== 0
        g.dirty = true
        return true
      case 'clipsToBounds':
        g.ret((rec.clipsToBounds ?? true) ? 1 : 0)
        return true
      case 'setClipsToBounds:':
        rec.clipsToBounds = g.x(2) !== 0
        g.dirty = true
        return true
      case 'backgroundColor':
        g.ret(rec.backgroundRef ?? 0)
        return true
      case 'setBackgroundColor:': {
        const arg = g.x(2)
        rec.backgroundRef = arg
        rec.background = g.objects.get(arg)
        g.dirty = true
        return true
      }
      case 'tag':
        g.ret(BigInt.asUintN(64, BigInt(rec.tag ?? 0)))
        return true
      case 'setTag:':
        rec.tag = Number(BigInt.asIntN(64, g.reg(2)))
        return true
      case 'translatesAutoresizingMaskIntoConstraints':
        g.ret((rec.translatesAutoresizingMaskIntoConstraints ?? true) ? 1 : 0)
        return true
      case 'setTranslatesAutoresizingMaskIntoConstraints:':
        rec.translatesAutoresizingMaskIntoConstraints = g.x(2) !== 0
        return true
      case 'autoresizingMask':
        g.ret(rec.autoresizingMask ?? 0)
        return true
      case 'setAutoresizingMask:':
        rec.autoresizingMask = g.x(2)
        return true
      case 'accessibilityIdentifier':
        g.ret(rec.identifier ? g.object('NSString', rec.identifier) : 0)
        return true
      case 'setAccessibilityIdentifier:':
        rec.identifier = readString(g, g.x(2))
        return true
      case 'accessibilityLabel':
        g.ret(rec.accessibility ? g.object('NSString', rec.accessibility) : 0)
        return true
      case 'setAccessibilityLabel:':
        rec.accessibility = readString(g, g.x(2))
        return true
      case 'superview':
        g.ret(rec.parent || 0)
        return true
      case 'subviews':
        g.ret(g.object('NSArray', [...(rec.children || [])]))
        return true
      case 'addSubview:':
        addChildView(g, obj, g.x(2))
        g.dirty = true
        return true
      case 'removeFromSuperview':
        removeChildView(g, obj)
        g.dirty = true
        return true
      case 'navigationDelegate':
        g.ret(state.navigationDelegate || 0)
        return true
      case 'setNavigationDelegate:':
        state.navigationDelegate = g.x(2)
        return true
      case 'UIDelegate':
        g.ret(state.UIDelegate || 0)
        return true
      case 'setUIDelegate:':
        state.UIDelegate = g.x(2)
        return true
      case 'scrollView': {
        if (!state.scrollView) {
          state.scrollView = g.object('UIScrollView')
        }
        g.ret(state.scrollView)
        return true
      }
      case 'customUserAgent':
        g.ret(state.customUserAgent != null ? g.object('NSString', state.customUserAgent) : 0)
        return true
      case 'setCustomUserAgent:': {
        const ptr = g.x(2)
        state.customUserAgent = ptr ? readString(g, ptr) : null
        return true
      }
      case 'allowsBackForwardNavigationGestures':
        g.ret(state.allowsBackForwardNavigationGestures ? 1 : 0)
        return true
      case 'setAllowsBackForwardNavigationGestures:':
        state.allowsBackForwardNavigationGestures = g.x(2) !== 0
        return true
      case 'allowsLinkPreview':
        g.ret(state.allowsLinkPreview ? 1 : 0)
        return true
      case 'setAllowsLinkPreview:':
        state.allowsLinkPreview = g.x(2) !== 0
        return true
      case 'URL':
        g.ret(state.url ? g.object('NSURL', state.url) : 0)
        return true
      case 'title':
        g.ret(g.object('NSString', state.title || ''))
        return true
      case 'isLoading':
      case 'loading':
        g.ret(state.isLoading ? 1 : 0)
        return true
      case 'canGoBack':
        g.ret(state.historyIndex > 0 ? 1 : 0)
        return true
      case 'canGoForward':
        g.ret((state.historyIndex >= 0 && state.historyIndex < state.history.length - 1) ? 1 : 0)
        return true
      case 'estimatedProgress':
        g.double(0, state.estimatedProgress ?? 0)
        return true
      case 'backForwardList':
        g.ret(g.object('WKBackForwardList', { webView: obj }))
        return true
      case 'loadRequest:': {
        const reqPtr = g.x(2)
        const url = readRequestURLString(g, reqPtr) || 'about:blank'
        const nav = beginNavigation(g, obj, state, {
          url,
          html: null,
          baseURL: null,
          requestPtr: reqPtr,
          navigationType: WKNavigationTypeOther,
          pushHistory: true,
        })
        g.ret(nav)
        return true
      }
      case 'loadHTMLString:baseURL:': {
        const html = readString(g, g.x(2))
        const baseURL = readURLString(g, g.x(3))
        const effectiveURL = baseURL || 'about:blank'
        const nav = beginNavigation(g, obj, state, {
          url: effectiveURL,
          html,
          baseURL: baseURL || null,
          requestPtr: 0,
          navigationType: WKNavigationTypeOther,
          pushHistory: true,
        })
        g.ret(nav)
        return true
      }
      case 'loadFileURL:allowingReadAccessToURL:': {
        const fileURL = readURLString(g, g.x(2)) || 'about:blank'
        const readAccessURL = readURLString(g, g.x(3))
        const fileHTML = readGuestFileHTML(g, fileURL)
        const nav = beginNavigation(g, obj, state, {
          url: fileURL,
          html: fileHTML,
          baseURL: readAccessURL || fileURL,
          requestPtr: 0,
          navigationType: WKNavigationTypeOther,
          pushHistory: true,
        })
        g.ret(nav)
        return true
      }
      case 'goBack': {
        if (state.historyIndex <= 0) {
          g.ret(0)
          return true
        }
        const targetIndex = state.historyIndex - 1
        const entry = state.history[targetIndex]
        const nav = beginNavigation(g, obj, state, {
          url: entry.url,
          html: entry.html,
          baseURL: entry.baseURL,
          title: entry.title,
          requestPtr: 0,
          navigationType: WKNavigationTypeBackForward,
          pushHistory: false,
          targetHistoryIndex: targetIndex,
        })
        g.ret(nav)
        return true
      }
      case 'goForward': {
        if (state.historyIndex < 0 || state.historyIndex >= state.history.length - 1) {
          g.ret(0)
          return true
        }
        const targetIndex = state.historyIndex + 1
        const entry = state.history[targetIndex]
        const nav = beginNavigation(g, obj, state, {
          url: entry.url,
          html: entry.html,
          baseURL: entry.baseURL,
          title: entry.title,
          requestPtr: 0,
          navigationType: WKNavigationTypeBackForward,
          pushHistory: false,
          targetHistoryIndex: targetIndex,
        })
        g.ret(nav)
        return true
      }
      case 'goToBackForwardListItem:': {
        const item = g.objects.get(g.x(2))?.value
        const idx = typeof item?.index === 'number' ? item.index : -1
        if (idx < 0 || idx >= state.history.length) {
          g.ret(0)
          return true
        }
        const entry = state.history[idx]
        const nav = beginNavigation(g, obj, state, {
          url: entry.url,
          html: entry.html,
          baseURL: entry.baseURL,
          title: entry.title,
          requestPtr: 0,
          navigationType: WKNavigationTypeBackForward,
          pushHistory: false,
          targetHistoryIndex: idx,
        })
        g.ret(nav)
        return true
      }
      case 'reload':
      case 'reloadFromOrigin': {
        if (state.historyIndex < 0 || !state.history[state.historyIndex]) {
          g.ret(0)
          return true
        }
        const entry = state.history[state.historyIndex]
        const nav = beginNavigation(g, obj, state, {
          url: entry.url,
          html: entry.html,
          baseURL: entry.baseURL,
          title: entry.title,
          requestPtr: 0,
          navigationType: WKNavigationTypeReload,
          pushHistory: false,
          targetHistoryIndex: state.historyIndex,
        })
        g.ret(nav)
        return true
      }
      case 'stopLoading': {
        const prevNav = state.currentNavigation
        const wasLoading = state.isLoading
        state.isLoading = false
        state.estimatedProgress = 1.0
        state.currentNavigation = 0
        g.dirty = true
        if (wasLoading && prevNav && state.navigationDelegate) {
          const err = createErrorObject(g, { domain: 'NSURLErrorDomain', code: -999, message: 'Cancelled' })
          callDelegate(g, state.navigationDelegate, 'webView:didFailNavigation:withError:', obj, prevNav, err)
        }
        return true
      }
      case 'evaluateJavaScript:completionHandler:': {
        const script = readString(g, g.x(2))
        const block = retainGuestBlock(g, g.x(3))
        const reg = ensureRegistry(g)
        const evalId = reg.nextEvalId++
        const entry = { evalId, webViewId: state.id, webView: obj, script, block }
        reg.pendingEvals.set(evalId, entry)

        if (typeof g.options?.webViewEval === 'function') {
          let result
          try {
            result = g.options.webViewEval({
              webViewId: state.id,
              evalId,
              script,
              url: state.url,
              html: state.html,
            })
          } catch (err) {
            deliverEvalResult(g, evalId, undefined, err)
            return true
          }
          if (result && typeof result.then === 'function') {
            result.then(
              val => { if (reg.pendingEvals.has(evalId)) deliverEvalResult(g, evalId, val, null) },
              err => { if (reg.pendingEvals.has(evalId)) deliverEvalResult(g, evalId, undefined, err) },
            )
          } else if (result !== undefined && reg.pendingEvals.has(evalId)) {
            deliverEvalResult(g, evalId, result, null)
          }
        } else {
          reg.evalQueue.push({ evalId, webViewId: state.id, script })
        }
        return true
      }
    }
    return false
  }

  return false
}

export function deliverWebViewMessage(g, webViewId, handlerName, body) {
  const state = findWebViewState(g, webViewId)
  if (!state || typeof handlerName !== 'string' || !handlerName) return false
  const config = state.configuration ? g.objects?.get(state.configuration)?.value : null
  const uccPtr = config?.userContentController || 0
  const ucc = uccPtr ? g.objects?.get(uccPtr)?.value : null
  const handlerPtr = ucc?.handlers?.get(handlerName) || 0
  if (!handlerPtr) return false

  const bodyObj = jsToObjC(g, body)
  const reqObj = g.object('NSURLRequest', {
    url: g.object('NSURL', state.url || 'about:blank'),
    headers: Object.create(null),
  })
  const frameInfo = g.object('WKFrameInfo', {
    isMainFrame: true,
    request: reqObj,
    webView: state.ptr,
  })
  const msgObj = g.object('WKScriptMessage', {
    name: handlerName,
    body: bodyObj,
    webView: state.ptr,
    frameInfo,
  })

  const res = callDelegate(g, handlerPtr, 'userContentController:didReceiveScriptMessage:', uccPtr, msgObj)
  return res.found
}

export function deliverWebViewNavigation(g, webViewId, event) {
  const state = findWebViewState(g, webViewId)
  if (!state || !event || typeof event !== 'object') return false
  const webViewObj = state.ptr
  const delegate = state.navigationDelegate
  const navObj = state.currentNavigation || g.object('WKNavigation', {
    id: ensureRegistry(g).nextNavigationId++,
    webView: webViewObj,
    url: event.url ?? state.url,
    navigationType: event.navigationType ?? WKNavigationTypeLinkActivated,
  })

  switch (event.type) {
    case 'navigate': {
      beginNavigation(g, webViewObj, state, {
        url: event.url ?? 'about:blank',
        html: event.html ?? null,
        baseURL: event.baseURL ?? null,
        title: event.title,
        requestPtr: 0,
        navigationType: event.navigationType ?? WKNavigationTypeLinkActivated,
        pushHistory: event.pushHistory !== false,
      })
      return true
    }
    case 'start':
    case 'provisional': {
      state.isLoading = true
      state.estimatedProgress = 0.1
      state.currentNavigation = navObj
      if (typeof event.url === 'string') state.url = event.url
      g.dirty = true
      if (delegate) callDelegate(g, delegate, 'webView:didStartProvisionalNavigation:', webViewObj, navObj)
      return true
    }
    case 'commit': {
      state.estimatedProgress = 0.5
      if (typeof event.url === 'string') state.url = event.url
      if (typeof event.title === 'string') state.title = event.title
      g.dirty = true
      if (delegate) callDelegate(g, delegate, 'webView:didCommitNavigation:', webViewObj, navObj)
      return true
    }
    case 'finish':
    case 'load': {
      state.isLoading = false
      state.estimatedProgress = 1.0
      if (typeof event.url === 'string') state.url = event.url
      if (typeof event.title === 'string') state.title = event.title
      if (state.historyIndex >= 0 && state.history[state.historyIndex]) {
        if (typeof event.url === 'string') state.history[state.historyIndex].url = event.url
        if (typeof event.title === 'string') state.history[state.historyIndex].title = event.title
      }
      g.dirty = true
      if (delegate) callDelegate(g, delegate, 'webView:didFinishNavigation:', webViewObj, navObj)
      return true
    }
    case 'fail':
    case 'error': {
      state.isLoading = false
      state.estimatedProgress = 1.0
      const errObj = createErrorObject(g, event.error ?? {
        domain: event.domain || 'NSURLErrorDomain',
        code: typeof event.code === 'number' ? event.code : -1009,
        message: event.message || 'Navigation failed',
      })
      g.dirty = true
      if (delegate) {
        const sel = event.provisional
          ? 'webView:didFailProvisionalNavigation:withError:'
          : 'webView:didFailNavigation:withError:'
        callDelegate(g, delegate, sel, webViewObj, navObj, errObj)
      }
      return true
    }
    case 'title': {
      if (typeof event.title === 'string') {
        state.title = event.title
        if (state.historyIndex >= 0 && state.history[state.historyIndex]) {
          state.history[state.historyIndex].title = event.title
        }
        g.dirty = true
      }
      return true
    }
    case 'progress': {
      if (typeof event.progress === 'number' && Number.isFinite(event.progress)) {
        state.estimatedProgress = Math.max(0, Math.min(1, event.progress))
        g.dirty = true
      }
      return true
    }
    default:
      return false
  }
}

export function deliverEvalResult(g, evalId, value, error) {
  const reg = g[REGISTRY_KEY]
  if (!reg) return false
  const entry = reg.pendingEvals.get(evalId)
  if (!entry) return false
  reg.pendingEvals.delete(evalId)
  if (!entry.block) return true

  if (error != null) {
    const errObj = createErrorObject(g, error, 'WKErrorDomain', 4)
    invokeGuestBlock(g, entry.block, 0, errObj)
  } else {
    const resultObj = jsToObjC(g, value)
    invokeGuestBlock(g, entry.block, resultObj, 0)
  }
  return true
}

export function drainWebViewEvals(g) {
  const reg = g[REGISTRY_KEY]
  if (!reg || !reg.evalQueue.length) return []
  return reg.evalQueue.splice(0, reg.evalQueue.length)
}

function isLayerHidden(g, rec) {
  if (!rec) return true
  if (rec.hidden) return true
  if (rec.alpha !== undefined && rec.alpha <= 0) return true
  if (rec.layer) {
    const layer = g.objects?.get(rec.layer)
    if (layer?.hidden) return true
    if (layer?.opacity !== undefined && layer.opacity <= 0) return true
  }
  return false
}

function resolveMountedBounds(g, ptr) {
  const rec = g.objects?.get(ptr)
  if (!rec || isLayerHidden(g, rec)) return null
  if (rec.removedFromSuperview && !rec.parent) return null

  const frame = rec.frame || { x: 0, y: 0, width: 0, height: 0 }
  let x = frame.x || 0
  let y = frame.y || 0
  const width = frame.width || 0
  const height = frame.height || 0

  let root = ptr
  let cur = rec.parent || 0
  const seen = new Set([ptr])
  while (cur && !seen.has(cur)) {
    seen.add(cur)
    const anc = g.objects?.get(cur)
    if (!anc || isLayerHidden(g, anc)) return null
    const af = anc.frame || { x: 0, y: 0, width: 0, height: 0 }
    const off = anc.contentOffset || { x: 0, y: 0 }
    x += (af.x || 0) - (off.x || 0)
    y += (af.y || 0) - (off.y || 0)
    root = cur
    cur = anc.parent || 0
  }

  // When a UIKit window is active, require attachment to the window or active VC root view.
  const win = g.uiKit?.window || 0
  if (win) {
    let attached = root === win
    if (!attached) {
      let vc = g.uiKit?.controller || g.objects?.get(win)?.rootViewController || 0
      const visited = new Set()
      while (vc && !visited.has(vc)) {
        visited.add(vc)
        const vcRec = g.objects?.get(vc)
        if (!vcRec) break
        if (vcRec.view && root === vcRec.view) { attached = true; break }
        if (vcRec.presentedViewController) { vc = vcRec.presentedViewController; continue }
        const vcKind = vcRec.base || vcRec.name || g.objName?.(vc)
        if (vcKind === 'UINavigationController' && vcRec.viewControllers?.length) {
          vc = vcRec.viewControllers[vcRec.viewControllers.length - 1]
          continue
        }
        if (vcKind === 'UITabBarController' && vcRec.viewControllers?.length) {
          const idx = Math.max(0, Math.min(vcRec.selectedIndex ?? 0, vcRec.viewControllers.length - 1))
          vc = vcRec.viewControllers[idx]
          continue
        }
        break
      }
    }
    if (!attached) return null
  } else {
    // Standalone mode: require either a parent view or a non-empty frame.
    if (!rec.parent && (width <= 0 || height <= 0)) return null
  }

  return { x, y, width, height }
}

export function emitWebViewNodes(g) {
  const reg = g[REGISTRY_KEY]
  if (!reg || !reg.webViewsById.size) return []
  const nodes = []
  for (const state of reg.webViewsById.values()) {
    if (!g.objects?.has(state.ptr)) continue
    const bounds = resolveMountedBounds(g, state.ptr)
    if (!bounds) continue
    const config = state.configuration ? g.objects.get(state.configuration)?.value : null
    const ucc = config?.userContentController ? g.objects.get(config.userContentController)?.value : null
    const userScripts = []
    if (ucc?.userScripts?.length) {
      for (const scriptPtr of ucc.userScripts) {
        const s = g.objects.get(scriptPtr)?.value
        if (s && typeof s.source === 'string') {
          userScripts.push({
            source: s.source,
            injectionTime: s.injectionTime ?? WKUserScriptInjectionTimeAtDocumentStart,
            forMainFrameOnly: Boolean(s.forMainFrameOnly),
          })
        }
      }
    }
    const handlers = ucc?.handlers ? [...ucc.handlers.keys()] : []
    nodes.push({
      kind: 'webview',
      id: state.id,
      bounds,
      url: state.url,
      html: state.html,
      baseURL: state.baseURL,
      title: state.title,
      canGoBack: state.historyIndex > 0,
      canGoForward: state.historyIndex >= 0 && state.historyIndex < state.history.length - 1,
      userScripts,
      handlers,
    })
  }
  return nodes
}
