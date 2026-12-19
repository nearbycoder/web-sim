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

type FrameEntry = {
  id: number
  iframe: HTMLIFrameElement
  nonce: string
  mode: 'srcdoc' | 'remote'
  contentKey: string
  handlers: Set<string>
  lastPos: string
}

const SANDBOX_ATTR = 'allow-scripts allow-forms'

function generateNonce(): string {
  const bytes = new Uint8Array(16)
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
  }
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

function escapeScriptTag(source: string): string {
  return source.replace(/<\//g, '<\\/')
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function sanitizeRemoteUrl(raw: string | null | undefined): string {
  if (!raw) return 'about:blank'
  const trimmed = raw.trim()
  if (trimmed === 'about:blank') return 'about:blank'
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.href
    }
  } catch {
    // Reject invalid URLs
  }
  return 'about:blank'
}

function buildBridgeScript(webViewId: number, nonce: string, handlers: string[]): string {
  const safeHandlers = escapeScriptTag(JSON.stringify(handlers))
  const safeNonce = escapeScriptTag(JSON.stringify(nonce))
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
  const scripts = options.userScripts ?? []
  const handlers = options.handlers ?? []
  const startScripts = scripts.filter(s => s.injectionTime === 0)
  const endScripts = scripts.filter(s => s.injectionTime !== 0)

  let baseTag = ''
  if (options.baseURL && !/<base[\s>]/i.test(html)) {
    const safeBase = sanitizeRemoteUrl(options.baseURL)
    if (safeBase !== 'about:blank') {
      baseTag = `<base href="${escapeHtmlAttr(safeBase)}">`
    }
  }

  const headInjection =
    baseTag +
    `<script>${buildBridgeScript(options.webViewId, options.nonce, handlers)}</script>` +
    startScripts.map(s => `<script>${escapeScriptTag(s.source)}</script>`).join('')

  const endInjection = endScripts
    .map(s => `<script>${escapeScriptTag(s.source)}</script>`)
    .join('')

  let doc = html
  const headMatch = doc.match(/<head(?:\s[^>]*)?>/i)
  if (headMatch && headMatch.index !== undefined) {
    const pos = headMatch.index + headMatch[0].length
    doc = doc.slice(0, pos) + headInjection + doc.slice(pos)
  } else {
    const htmlMatch = doc.match(/<html(?:\s[^>]*)?>/i)
    if (htmlMatch && htmlMatch.index !== undefined) {
      const pos = htmlMatch.index + htmlMatch[0].length
      doc = doc.slice(0, pos) + `<head>${headInjection}</head>` + doc.slice(pos)
    } else {
      doc = headInjection + doc
    }
  }

  if (endInjection) {
    const bodyCloseMatch = doc.match(/<\/body>/i)
    if (bodyCloseMatch && bodyCloseMatch.index !== undefined) {
      doc = doc.slice(0, bodyCloseMatch.index) + endInjection + doc.slice(bodyCloseMatch.index)
    } else {
      doc = doc + endInjection
    }
  }

  return doc
}

function computeContentKey(node: WebViewDescriptor): string {
  if (node.html !== null) {
    return JSON.stringify([
      'srcdoc',
      node.html,
      node.baseURL ?? '',
      node.userScripts ?? [],
      node.handlers ?? [],
    ])
  }
  return JSON.stringify(['remote', node.url ?? ''])
}

function formatPercent(value: number, total: number): string {
  if (!Number.isFinite(value) || !Number.isFinite(total) || total <= 0) return '0%'
  return `${(value / total) * 100}%`
}

function removeElement(el: HTMLElement): void {
  if (typeof el.remove === 'function') {
    el.remove()
  } else if (el.parentNode && typeof el.parentNode.removeChild === 'function') {
    el.parentNode.removeChild(el)
  }
}

export class IOSWebViewHost {
  private readonly mount: HTMLElement
  private readonly onScriptMessage?: (webViewId: number, handlerName: string, body: unknown) => void
  private readonly onNavigation?: (webViewId: number, event: WebViewNavigationEvent) => void
  private readonly onEvalResult?: (evalId: number, value: unknown, error?: string) => void
  private readonly targetWindow?: EventTarget
  private readonly targetDocument?: Document
  private readonly frames = new Map<number, FrameEntry>()
  private readonly handleMessageBound: (event: Event) => void
  private disposed = false

  constructor(options: IOSWebViewHostOptions) {
    this.mount = options.mount
    this.onScriptMessage = options.onScriptMessage
    this.onNavigation = options.onNavigation
    this.onEvalResult = options.onEvalResult
    this.targetWindow = options.targetWindow ?? (typeof window !== 'undefined' ? window : undefined)
    this.targetDocument = options.targetDocument ?? options.mount.ownerDocument ?? (typeof document !== 'undefined' ? document : undefined)

    this.handleMessageBound = (event: Event) => {
      this.handleMessage(event as MessageEvent)
    }
    this.targetWindow?.addEventListener?.('message', this.handleMessageBound)
  }

  get count(): number {
    return this.frames.size
  }

  getIframe(webViewId: number): HTMLIFrameElement | undefined {
    return this.frames.get(webViewId)?.iframe
  }

  private handleMessage(event: MessageEvent): void {
    if (this.disposed) return
    const data = event?.data as Record<string, unknown> | null | undefined
    if (!data || typeof data !== 'object' || data.__webSimWebView !== true) return
    if (typeof data.webViewId !== 'number' || typeof data.nonce !== 'string') return

    const entry = this.frames.get(data.webViewId)
    if (!entry) return

    // Per-instance cryptographic nonce check prevents spoofing.
    if (data.nonce !== entry.nonce) return

    // Verify event.source matches the managed iframe when available.
    const win = entry.iframe.contentWindow
    if (win && event.source && event.source !== win) return

    if (data.kind === 'scriptMessage') {
      if (typeof data.handler !== 'string' || !data.handler) return
      if (entry.handlers.size > 0 && !entry.handlers.has(data.handler)) return
      this.onScriptMessage?.(entry.id, data.handler, data.body)
      return
    }

    if (data.kind === 'evalResult') {
      if (typeof data.evalId !== 'number') return
      const err = typeof data.error === 'string' ? data.error : undefined
      this.onEvalResult?.(data.evalId, data.value, err)
      return
    }

    if (data.kind === 'navigation') {
      const eventType = data.eventType
      if (
        eventType === 'start' ||
        eventType === 'commit' ||
        eventType === 'finish' ||
        eventType === 'fail' ||
        eventType === 'navigate' ||
        eventType === 'title' ||
        eventType === 'progress'
      ) {
        const navEvent: WebViewNavigationEvent = { type: eventType }
        if (typeof data.url === 'string') navEvent.url = data.url
        if (typeof data.title === 'string') navEvent.title = data.title
        if (typeof data.message === 'string') navEvent.message = data.message
        this.onNavigation?.(entry.id, navEvent)
      }
    }
  }

  sync(nodes: readonly WebViewDescriptor[], display: WebViewDisplay): void {
    if (this.disposed) return
    const doc = this.targetDocument
    if (!doc || typeof doc.createElement !== 'function') return

    const seen = new Set<number>()
    for (const node of nodes) {
      if (!node || node.kind !== 'webview') continue
      seen.add(node.id)
      const contentKey = computeContentKey(node)
      let entry = this.frames.get(node.id)

      if (!entry) {
        const iframe = doc.createElement('iframe')
        iframe.setAttribute('sandbox', SANDBOX_ATTR)
        iframe.setAttribute('referrerpolicy', 'no-referrer')
        iframe.setAttribute('data-webview-id', String(node.id))
        iframe.className = 'ios-webview-frame'
        iframe.style.position = 'absolute'
        iframe.style.border = '0'
        iframe.style.background = '#ffffff'
        iframe.style.boxSizing = 'border-box'
        iframe.style.zIndex = '2'

        entry = {
          id: node.id,
          iframe,
          nonce: generateNonce(),
          mode: node.html !== null ? 'srcdoc' : 'remote',
          contentKey: '',
          handlers: new Set(node.handlers ?? []),
          lastPos: '',
        }
        this.frames.set(node.id, entry)
        if (typeof this.mount.appendChild === 'function') {
          this.mount.appendChild(iframe)
        } else if (typeof this.mount.append === 'function') {
          this.mount.append(iframe)
        }
      }

      entry.handlers = new Set(node.handlers ?? [])

      // Position via percentage coordinates over the logical display screen.
      const left = formatPercent(node.bounds.x, display.width)
      const top = formatPercent(node.bounds.y, display.height)
      const width = formatPercent(node.bounds.width, display.width)
      const height = formatPercent(node.bounds.height, display.height)
      const posKey = `${left}|${top}|${width}|${height}`
      if (entry.lastPos !== posKey) {
        entry.iframe.style.left = left
        entry.iframe.style.top = top
        entry.iframe.style.width = width
        entry.iframe.style.height = height
        entry.lastPos = posKey
      }

      // Only reload when HTML/URL/scripts/handlers actually changed.
      if (entry.contentKey !== contentKey) {
        entry.iframe.setAttribute('sandbox', SANDBOX_ATTR)
        if (node.html !== null) {
          entry.mode = 'srcdoc'
          if (typeof entry.iframe.removeAttribute === 'function') {
            entry.iframe.removeAttribute('src')
          }
          entry.iframe.srcdoc = injectWebViewBridge(node.html, {
            webViewId: node.id,
            nonce: entry.nonce,
            baseURL: node.baseURL,
            userScripts: node.userScripts,
            handlers: node.handlers,
          })
        } else {
          entry.mode = 'remote'
          if (typeof entry.iframe.removeAttribute === 'function') {
            entry.iframe.removeAttribute('srcdoc')
          }
          entry.iframe.src = sanitizeRemoteUrl(node.url)
        }
        entry.contentKey = contentKey
      }
    }

    // Remove iframes for unmounted or hidden WebViews.
    for (const [id, entry] of this.frames.entries()) {
      if (!seen.has(id)) {
        removeElement(entry.iframe)
        this.frames.delete(id)
      }
    }
  }

  evaluateJavaScript(webViewId: number, evalId: number, script: string): boolean {
    if (this.disposed) return false
    const entry = this.frames.get(webViewId)
    const target = entry?.iframe.contentWindow
    if (!entry || !target || typeof target.postMessage !== 'function') {
      this.onEvalResult?.(evalId, undefined, 'WebView is not mounted or unavailable')
      return false
    }
    target.postMessage(
      {
        __webSimWebViewEval: true,
        webViewId,
        nonce: entry.nonce,
        evalId,
        script,
      },
      '*',
    )
    return true
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.targetWindow?.removeEventListener?.('message', this.handleMessageBound)
    for (const entry of this.frames.values()) {
      removeElement(entry.iframe)
    }
    this.frames.clear()
  }
}
