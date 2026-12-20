import { oilRefs } from '../runtime/oil-refs.mjs'
import makeWebView from '../runtime/wasm/webview.mjs'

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
    `window.addEventListener('message',function(ev){` +
      `var d=ev&&ev.data;` +
      `if(!d||d.__webSimWebViewEval!==true||d.nonce!==NONCE||d.webViewId!==ID)return;` +
      `try{` +
        `var res=(0,eval)(String(d.script));` +
        `window.parent.postMessage({__webSimWebView:true,kind:'evalResult',webViewId:ID,nonce:NONCE,evalId:d.evalId,value:res},'*');` +
      `}catch(err){` +
        `window.parent.postMessage({__webSimWebView:true,kind:'evalResult',webViewId:ID,nonce:NONCE,evalId:d.evalId,error:String(err&&err.message?err.message:err)},'*');` +
      `}` +
    `});` +
    `window.addEventListener('load',function(){` +
      `window.parent.postMessage({__webSimWebView:true,kind:'navigation',webViewId:ID,nonce:NONCE,eventType:'finish',title:document.title||''},'*');` +
    `});` +
  `})();`
}

const documentHost = {
  parseURL(raw: string) {
    try { return new URL(raw.trim()) } catch { return undefined }
  },
  json: (input: unknown) => JSON.stringify(input),
  match: (html: string, pattern: string) => html.match(new RegExp(pattern, 'i')),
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

type FrameEntry = { iframe: HTMLIFrameElement }
type ScriptMessage = { webViewId: number; handler: string; body: unknown }
type EvalResult = { evalId: number; value: unknown }

// DOM access stays on the UI thread. The Wasm module receives a fresh
// synchronous reference frame for each render, event and eval request.
function createHost(options: IOSWebViewHostOptions) {
  const { mount, onScriptMessage, onNavigation, onEvalResult } = options
  const target = options.targetWindow ?? (typeof window !== 'undefined' ? window : undefined)
  const doc = options.targetDocument ?? mount.ownerDocument ?? (typeof document !== 'undefined' ? document : undefined)
  const listener = (event: Event) => { call(wk.wk_dom_message, host, event) }
  const host = {
    ...documentHost,
    frames: new Map<number, FrameEntry>(),
    disposed: false,
    available: () => typeof doc?.createElement === 'function',
    nonce: generateNonce,
    isNull: (record: Record<string, unknown>, key: string) => record[key] === null,
    handlerSet: (names?: string[]) => new Set(names),
    createFrame(id: number) {
      const iframe = doc!.createElement('iframe')
      iframe.setAttribute('data-webview-id', String(id))
      iframe.className = 'ios-webview-frame'
      Object.assign(iframe.style, {
        position: 'absolute', border: '0', background: '#ffffff', boxSizing: 'border-box', zIndex: '2',
      })
      return iframe
    },
    mount(iframe: HTMLIFrameElement) {
      if (typeof mount.appendChild === 'function') mount.appendChild(iframe)
      else mount.append?.(iframe)
    },
    remove: removeElement,
    setDocument(iframe: HTMLIFrameElement, html: string) {
      iframe.removeAttribute?.('src')
      iframe.srcdoc = html
    },
    setURL(iframe: HTMLIFrameElement, url: string) {
      iframe.removeAttribute?.('srcdoc')
      iframe.src = url
    },
    canPost: (win: Window) => typeof win.postMessage === 'function',
    post: (win: Window, packet: unknown) => win.postMessage(packet, '*'),
    scriptMessage: (d: ScriptMessage) => onScriptMessage?.(d.webViewId, d.handler, d.body),
    evalResult: (d: EvalResult, error?: string) => onEvalResult?.(d.evalId, d.value, error),
    unavailable: (evalId: number, error: string) => onEvalResult?.(evalId, undefined, error),
    navigation: (id: number, event: WebViewNavigationEvent) => onNavigation?.(id, event),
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

  sync(nodes: readonly WebViewDescriptor[], display: WebViewDisplay): void {
    call(wk.wk_sync, this.host, nodes, display)
  }

  evaluateJavaScript(webViewId: number, evalId: number, script: string): boolean {
    return call(wk.wk_dom_eval, this.host, webViewId, evalId, script)
  }

  dispose(): void { call(wk.wk_dispose, this.host) }
}
