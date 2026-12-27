import { oilRefs } from '../runtime/oil-refs.mjs'
import makeWebIosWebviewCore from '../runtime/wasm/web-ios-webview-core.mjs'
import makeWebView from '../runtime/wasm/webview.mjs'

const webviewCore = makeWebIosWebviewCore({})

export type WebViewUserScript = {
  source: string
  injectionTime: number
  forMainFrameOnly: boolean
}

export type WebViewDescriptor = {
  kind: 'webview'
  id: number
  bounds: { x: number; y: number; width: number; height: number }
  url: string | null
  html: string | null
  baseURL?: string | null
  title?: string
  canGoBack?: boolean
  canGoForward?: boolean
  isOpaque?: boolean
  background?: string | null
  dark?: boolean
  hidden?: boolean
  swiftUI?: boolean
  offscreen?: boolean
  userScripts?: WebViewUserScript[]
  handlers?: string[]
}

export type WebViewDisplay = {
  width: number
  height: number
}

export type WebViewNavigationEvent = {
  type: 'start' | 'commit' | 'finish' | 'fail' | 'navigate' | 'title' | 'progress'
  url?: string
  title?: string
  message?: string
  code?: number
  progress?: number
}

export type IOSWebViewHostOptions = {
  mount: HTMLElement
  onScriptMessage?: (webViewId: number, handlerName: string, body: unknown) => void
  onNavigation?: (webViewId: number, event: WebViewNavigationEvent) => void
  onEvalResult?: (evalId: number, value: unknown, error?: string) => void
  targetWindow?: EventTarget
  targetDocument?: Document
}

const { refs, pin, access, methods, call, value } = oilRefs()
const wk = makeWebView({
  ...access, ...methods,
  is_object: (i: number) => refs[i] != null && typeof refs[i] === 'object',
  is_number: (i: number) => typeof refs[i] === 'number',
  as_number: (i: number) => Number.isSafeInteger(refs[i]) ? refs[i] : 0,
  float_bits: (i: number) => { floats[0] = Number(refs[i]); return wk.cells[0] },
  float_ref: () => pin(floats[0]),
})
const floats = new Float64Array(wk.cells.buffer, wk.cells.byteOffset, 1)

function generateNonce(): string {
  const bytes = new Uint8Array(16)
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
  }
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

// Runs inside the sandboxed iframe. Oil supplies script-tag-safe JSON.
function buildBridgeScript(webViewId: number, safeNonce: string, safeHandlers: string): string {
  return `(function(){` +
    `var ID=${Number(webViewId)},NONCE=${safeNonce},NAMES=${safeHandlers};` +
    `var mh=Object.create(null);` +
    `for(var i=0;i<NAMES.length;i++){` +
      `(function(name){` +
        `mh[name]={postMessage:function(body){` +
          `window.parent.postMessage({__webSimWebView:true,kind:'scriptMessage',webViewId:ID,nonce:NONCE,handler:name,body:body},'*');` +
        `}};` +
      `})(NAMES[i]);` +
    `}` +
    `window.webkit=window.webkit||{};` +
    `window.webkit.messageHandlers=mh;` +
    `function postEval(evalId,val,err){` +
      `if(err!==undefined){window.parent.postMessage({__webSimWebView:true,kind:'evalResult',webViewId:ID,nonce:NONCE,evalId:evalId,error:String(err&&err.message?err.message:err)},'*');return;}` +
      `try{window.parent.postMessage({__webSimWebView:true,kind:'evalResult',webViewId:ID,nonce:NONCE,evalId:evalId,value:val},'*');}` +
      `catch(_){try{window.parent.postMessage({__webSimWebView:true,kind:'evalResult',webViewId:ID,nonce:NONCE,evalId:evalId,value:val===undefined?undefined:JSON.parse(JSON.stringify(val))},'*');}` +
      `catch(e2){window.parent.postMessage({__webSimWebView:true,kind:'evalResult',webViewId:ID,nonce:NONCE,evalId:evalId,error:String(e2&&e2.message?e2.message:e2)},'*');}}` +
    `}` +
    `window.addEventListener('message',function(ev){` +
      `var d=ev&&ev.data;` +
      `if(!d||d.__webSimWebViewEval!==true||d.nonce!==NONCE||d.webViewId!==ID)return;` +
      `try{` +
        `var res=(0,eval)(String(d.script));` +
        `if(res&&typeof res.then==='function'){` +
          `res.then(function(v){postEval(d.evalId,v,undefined);},function(err){postEval(d.evalId,undefined,err);});` +
        `}else{` +
          `postEval(d.evalId,res,undefined);` +
        `}` +
      `}catch(err){` +
        `postEval(d.evalId,undefined,err);` +
      `}` +
    `});` +
    `window.addEventListener('DOMContentLoaded',function(){` +
      `window.parent.postMessage({__webSimWebView:true,kind:'navigation',webViewId:ID,nonce:NONCE,eventType:'commit',title:document.title||''},'*');` +
    `});` +
    `window.addEventListener('load',function(){` +
      `window.parent.postMessage({__webSimWebView:true,kind:'navigation',webViewId:ID,nonce:NONCE,eventType:'finish',title:document.title||''},'*');` +
    `});` +
  `})();`
}

const documentHost = {
  parseURL(raw: string) {
    const trimmed = String(raw ?? '').trim()
    if (!webviewCore.url_allowed(trimmed)) return undefined
    try { return new URL(trimmed) } catch { return undefined }
  },
  json: (input: unknown) => JSON.stringify(input),
  match: (html: string, pattern: string) => html.match(new RegExp(pattern, 'i')),
  escapeScript: (source: string) => String(source).replace(/<\/(script)/gi, '<\\/$1'),
  bridgeScript: buildBridgeScript,
}

export function injectWebViewBridge(
  html: string,
  options: {
    webViewId: number
    nonce: string
    baseURL?: string | null
    userScripts?: WebViewUserScript[]
    handlers?: string[]
  },
): string {
  return value(wk.wk_inject, documentHost, html, options)
}

function removeElement(el: HTMLElement): void {
  if (typeof el.remove === 'function') {
    el.remove()
  } else if (el.parentNode && typeof el.parentNode.removeChild === 'function') {
    el.parentNode.removeChild(el)
  }
}

type FrameEntry = { iframe: HTMLIFrameElement; pendingLoad?: boolean; pendingEvals?: unknown[] }
type HistoryState = { index: number; length: number }
type ScriptMessage = { webViewId: number; handler: string; body: unknown }
type EvalResult = { evalId: number; value: unknown }

// DOM access stays on the UI thread. The Wasm module receives a fresh
// synchronous reference frame for each render, event and eval request.
function createHost(options: IOSWebViewHostOptions) {
  const { mount, onScriptMessage, onNavigation, onEvalResult } = options
  const target = options.targetWindow ?? (typeof window !== 'undefined' ? window : undefined)
  const doc = options.targetDocument ?? mount.ownerDocument ?? (typeof document !== 'undefined' ? document : undefined)
  const histories = new Map<number, HistoryState>()
  const pushHistory = (id: number) => {
    const state = histories.get(id) ?? { index: -1, length: 0 }
    const index = Number(webviewCore.history_push_index(state.index, state.length))
    const length = Number(webviewCore.history_push_length(state.index, state.length))
    histories.set(id, { index, length })
  }
  const listener = (event: Event) => {
    const detail = event as Event & { origin?: unknown; data?: { webViewId?: unknown } }
    const origin = detail.origin
    const id = detail.data?.webViewId
    if (typeof origin === 'string' && origin !== '' && typeof id === 'number') {
      const iframe = host.frames.get(id)?.iframe
      if (iframe) {
        const srcdoc = typeof iframe.srcdoc === 'string' && iframe.srcdoc.length > 0
        const frameURL = srcdoc ? '' : String(iframe.src ?? '')
        if (!webviewCore.message_origin_allowed(origin, frameURL, srcdoc)) return
      }
    }
    call(wk.wk_dom_message, host, event)
  }
  const flushPendingEvals = (entry: FrameEntry) => {
    entry.pendingLoad = false
    const queue = entry.pendingEvals
    if (!queue?.length) return
    entry.pendingEvals = undefined
    const win = entry.iframe.contentWindow
    if (!win || typeof win.postMessage !== 'function') return
    for (const packet of queue) win.postMessage(packet, '*')
  }
  const host = {
    ...documentHost,
    frames: new Map<number, FrameEntry>(),
    histories,
    disposed: false,
    available: () => typeof doc?.createElement === 'function',
    nonce: generateNonce,
    isNull: (record: Record<string, unknown>, key: string) => record[key] === null,
    handlerSet: (names?: string[]) => new Set(names),
    createFrame(id: number) {
      const iframe = doc!.createElement('iframe')
      iframe.setAttribute('data-webview-id', String(id))
      iframe.setAttribute('sandbox', String(webviewCore.sandbox_policy()))
      iframe.setAttribute('referrerpolicy', String(webviewCore.referrer_policy()))
      iframe.className = 'ios-webview-frame'
      histories.set(id, { index: -1, length: 0 })
      Object.assign(iframe.style, {
        position: 'absolute', border: '0', background: '#ffffff', boxSizing: 'border-box', zIndex: '2',
      })
      if (typeof iframe.addEventListener === 'function') {
        iframe.addEventListener('load', () => {
          const entry = host.frames.get(id)
          if (entry && entry.iframe === iframe) flushPendingEvals(entry)
        })
      }
      return iframe
    },
    applyAppearance(iframe: HTMLIFrameElement, node: WebViewDescriptor) {
      if (node.offscreen) {
        const w = node.bounds?.width && node.bounds.width > 0 ? Math.round(node.bounds.width) : 800
        const h = node.bounds?.height && node.bounds.height > 0 ? Math.round(node.bounds.height) : 600
        Object.assign(iframe.style, {
          position: 'fixed',
          left: '-9999px',
          top: '0px',
          width: `${w}px`,
          height: `${h}px`,
          opacity: '0',
          pointerEvents: 'none',
          visibility: 'visible',
          background: 'transparent',
          border: '0',
          boxSizing: 'border-box',
          zIndex: '-1',
        })
        iframe.setAttribute?.('aria-hidden', 'true')
        iframe.setAttribute?.('data-webview-offscreen', 'true')
        iframe.style.colorScheme = node.dark ? 'dark' : 'light'
        return
      }
      iframe.removeAttribute?.('data-webview-offscreen')
      iframe.style.position = 'absolute'
      iframe.style.opacity = ''
      iframe.style.zIndex = '2'
      const b = node.bounds
      const hidden = !!node.hidden || !b || !(b.width > 0 && b.height > 0)
      iframe.style.visibility = hidden ? 'hidden' : 'visible'
      iframe.style.pointerEvents = hidden ? 'none' : 'auto'
      iframe.setAttribute?.('aria-hidden', hidden ? 'true' : 'false')
      const bg = node.isOpaque === false
        ? 'transparent'
        : (typeof node.background === 'string' && node.background
            ? node.background
            : (node.dark ? '#1c1c1e' : '#ffffff'))
      iframe.style.background = bg
      iframe.style.colorScheme = node.isOpaque === false ? '' : (node.dark ? 'dark' : 'light')
    },
    mount(iframe: HTMLIFrameElement) {
      if (typeof mount.appendChild === 'function') mount.appendChild(iframe)
      else mount.append?.(iframe)
    },
    remove: removeElement,
    setDocument(iframe: HTMLIFrameElement, html: string) {
      for (const [id, entry] of host.frames) {
        if (entry.iframe === iframe) {
          if (typeof iframe.addEventListener === 'function') {
            entry.pendingLoad = true
            entry.pendingEvals = undefined
          }
          pushHistory(id)
          break
        }
      }
      iframe.removeAttribute?.('src')
      iframe.srcdoc = html
    },
    setURL(iframe: HTMLIFrameElement, url: string) {
      for (const [id, entry] of host.frames) {
        if (entry.iframe === iframe) {
          if (typeof iframe.addEventListener === 'function') {
            entry.pendingLoad = true
            entry.pendingEvals = undefined
          }
          pushHistory(id)
          break
        }
      }
      iframe.removeAttribute?.('srcdoc')
      iframe.src = String(webviewCore.remote_url(url))
    },
    canPost: (win: Window) => typeof win.postMessage === 'function',
    post(win: Window, packet: { webViewId?: number }) {
      const entry = typeof packet?.webViewId === 'number' ? host.frames.get(packet.webViewId) : undefined
      if (entry?.pendingLoad) {
        entry.pendingEvals ??= []
        entry.pendingEvals.push(packet)
        return
      }
      win.postMessage(packet, '*')
    },
    scriptMessage: (d: ScriptMessage) => onScriptMessage?.(d.webViewId, d.handler, d.body),
    evalResult: (d: EvalResult, error?: string) => onEvalResult?.(d.evalId, d.value, error),
    unavailable: (evalId: number, error: string) => onEvalResult?.(evalId, undefined, error),
    navigation(id: number, event: WebViewNavigationEvent) {
      if (event?.type === 'finish') {
        const entry = host.frames.get(id)
        if (entry?.pendingLoad) flushPendingEvals(entry)
      }
      onNavigation?.(id, event)
    },
    historyState(webViewId: number): HistoryState & { canGoBack: boolean; canGoForward: boolean } | undefined {
      const state = histories.get(webViewId)
      if (!state) return undefined
      return {
        index: state.index,
        length: state.length,
        canGoBack: Boolean(webviewCore.history_can_back(state.index)),
        canGoForward: Boolean(webviewCore.history_can_forward(state.index, state.length)),
      }
    },
    unlisten: () => target?.removeEventListener?.('message', listener),
  }
  target?.addEventListener?.('message', listener)
  return host
}

export class IOSWebViewHost {
  private readonly host: ReturnType<typeof createHost>

  constructor(options: IOSWebViewHostOptions) { this.host = createHost(options) }

  get count(): number { return this.host.frames.size }

  getIframe(webViewId: number): HTMLIFrameElement | undefined {
    return this.host.frames.get(webViewId)?.iframe
  }

  historyState(webViewId: number) {
    return this.host.historyState(webViewId)
  }

  sync(nodes: readonly WebViewDescriptor[], display: WebViewDisplay): void {
    call(wk.wk_sync, this.host, nodes, display)
  }

  evaluateJavaScript(webViewId: number, evalId: number, script: string): boolean {
    return call(wk.wk_dom_eval, this.host, webViewId, evalId, script)
  }

  dispose(): void { call(wk.wk_dispose, this.host) }
}
