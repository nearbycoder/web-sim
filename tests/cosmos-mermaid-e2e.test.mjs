import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { rootCertificates } from 'node:tls'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import { unzipSync } from 'fflate'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { openDex } from '../runtime/android/dex.mjs'
import { publicIssuers } from '../runtime/android/issuers.mjs'
import {
  dexProgram, listAssets, readAsset, readClassResource, readResourceFile,
  readResourceFont, readResourceXML, refreshResources, unpackAPK,
} from '../runtime/android/package.mjs'
import { byId, metrics } from '../runtime/devices.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { unpackIPA } from '../runtime/ios/package.mjs'
import { BundleResources, encodedResource } from '../runtime/ios/resources.mjs'
import { Views } from '../runtime/ios/views.mjs'
import {
  buildAsyncJavaScript, deliverEvalResult, deliverWebViewNavigation,
  drainWebViewEvals, emitWebViewNodes,
} from '../runtime/ios/webview.mjs'
import { openDexPreferences } from '../web/dex-preferences.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const COSMOS_IPA = new URL('../.work/pages-studio/desktop-qa/Cosmos.ipa', import.meta.url)
const COSMOS_APK = new URL('../.work/pages-studio/desktop-qa/Cosmos.apk', import.meta.url)

const hostBundle = runInNewContext(buildSync({
  stdin: {
    contents: `
      export * from './web/ios-webview.ts'
      export { resolveAndroidWebViewDocument, buildAndroidWebViewBridge } from './web/dex.ts'
    `,
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  bundle: true,
  format: 'iife',
  globalName: 'cosmosMermaidHost',
  write: false,
}).outputFiles[0].text + ';cosmosMermaidHost', {
  URL, TextEncoder, TextDecoder, crypto, btoa, atob,
})

const { IOSWebViewHost, resolveAndroidWebViewDocument } = hostBundle

// Simulated iframe DOM host that actually executes injected srcdoc <script> tags
// inside a fresh VM realm, including async Promises and postMessage delivery.
function createExecutableWebViewDOM(callbacks) {
  const parentListeners = new Set()
  const targetWindow = {
    addEventListener(type, fn) { if (type === 'message') parentListeners.add(fn) },
    removeEventListener(type, fn) { if (type === 'message') parentListeners.delete(fn) },
  }
  const frames = new Map()
  const targetDocument = {
    createElement(tag) {
      assert.equal(tag, 'iframe')
      let srcdoc = '', src = ''
      const iframeListeners = new Map()
      const winListeners = new Map()
      const contentWindow = {
        posted: [],
        postMessage(data) {
          this.posted.push(data)
          for (const fn of winListeners.get('message') ?? []) fn({ data })
        },
      }
      const frame = {
        style: {},
        attributes: {},
        writes: 0,
        contentWindow,
        setAttribute(k, v) { this.attributes[k] = v },
        removeAttribute(k) {
          delete this.attributes[k]
          if (k === 'srcdoc') srcdoc = ''
          if (k === 'src') src = ''
        },
        addEventListener(type, fn) {
          let set = iframeListeners.get(type)
          if (!set) iframeListeners.set(type, set = new Set())
          set.add(fn)
        },
        remove() { frames.delete(this) },
        get srcdoc() { return srcdoc },
        set srcdoc(html) {
          this.writes++
          srcdoc = html
        },
        get src() { return src },
        set src(url) {
          this.writes++
          src = url
        },
        finishLoad() {
          winListeners.clear()
          const sandbox = {
            console,
            Math,
            String,
            Number,
            Boolean,
            Array,
            Object,
            JSON,
            Promise,
            RegExp,
            Error,
            document: {
              title: (srcdoc.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '').trim(),
              querySelectorAll: () => [],
            },
            parent: {
              postMessage(data) {
                for (const fn of parentListeners) fn({ data, source: contentWindow })
              },
            },
            addEventListener(type, fn) {
              let set = winListeners.get(type)
              if (!set) winListeners.set(type, set = new Set())
              set.add(fn)
            },
          }
          sandbox.window = sandbox
          sandbox.globalThis = sandbox
          const scriptRegex = /<script\b[^>]*>([\s\S]*?)<\/script>/gi
          let match
          while ((match = scriptRegex.exec(srcdoc)) !== null) {
            if (match[1].trim()) runInNewContext(match[1], sandbox)
          }
          for (const fn of winListeners.get('DOMContentLoaded') ?? []) fn({})
          for (const fn of winListeners.get('load') ?? []) fn({})
          for (const fn of iframeListeners.get('load') ?? []) fn({})
          return sandbox
        },
      }
      frames.set(frame, true)
      return frame
    },
  }
  const host = new IOSWebViewHost({
    mount: { appendChild(el) { frames.set(el, true) } },
    targetWindow,
    targetDocument,
    ...callbacks,
  })
  return { host, frames, targetWindow }
}

test('WebKit Mermaid plumbing: bundleResources local assets, WKWebsiteDataStore, WKScrollView, callAsyncJavaScript, and offscreen eval ordering', async () => {
  const uc = await MUnicorn()
  const oil = await loadOil(await readFile(new URL('../public/ios.wasm', import.meta.url)))
  const mermaidSource = 'window.mermaid={initialize(){},async render(id,code){const esc=String(code).replace(/</g,"&lt;");return{svg:`<svg viewBox="0 0 640 360"><text>${esc}</text></svg>`}}};/*</script>*/'
  const resources = {
    'mermaid.min.js': encodedResource(new TextEncoder().encode(mermaidSource)),
    'outside.js': encodedResource(new TextEncoder().encode('window.leaked = true;')),
  }
  const g = new Views(uc, arm64Fixture(write => write(0x200, 0xd65f03c0)), { oil, resources })
  // Verify real BundleResources instance holds raw files even when .js is outside oil/ipa extension allowlist.
  assert.ok(g.bundleResources instanceof BundleResources)
  const cls = name => g.symbol('_OBJC_CLASS_$_' + name)
  const invoke = (name, ...args) => Number(g.call(g.symbol(name), args)[0])
  const send = (obj, sel, ...args) => invoke('_objc_msgSend', obj, g.cstring(sel), ...args)
  const bits = n => new BigUint64Array(new Float64Array([n]).buffer)[0]
  try {
    // 1. WKWebsiteDataStore & WKHTTPCookieStore + WKWebViewConfiguration
    const config = send(cls('WKWebViewConfiguration'), 'new')
    const nonPersistent = send(cls('WKWebsiteDataStore'), 'nonPersistentDataStore')
    const persistent = send(cls('WKWebsiteDataStore'), 'defaultDataStore')
    assert.equal(send(nonPersistent, 'isPersistent'), 0)
    assert.equal(send(persistent, 'isPersistent'), 1)
    assert.ok(send(cls('WKWebsiteDataStore'), 'allWebsiteDataTypes') > 0)
    send(config, 'setWebsiteDataStore:', nonPersistent)
    assert.equal(send(config, 'websiteDataStore'), nonPersistent)
    const cookieStore = send(nonPersistent, 'httpCookieStore')
    assert.ok(cookieStore > 0)
    send(cookieStore, 'setCookie:completionHandler:', g.object('NSHTTPCookie', { name: 'sid' }), 0)

    // 2. WKWebView + WKScrollView zoom/scroll properties & userInteractionEnabled
    const wv = send(cls('WKWebView'), 'alloc')
    g.call(g.symbol('_objc_msgSend'), {
      0: wv, 1: g.cstring('initWithFrame:configuration:'), 2: config,
      D0: bits(0), D1: bits(0), D2: bits(800), D3: bits(600),
    })
    send(wv, 'setUserInteractionEnabled:', 0)
    assert.equal(send(wv, 'isUserInteractionEnabled'), 0)
    const sv = send(wv, 'scrollView')
    assert.ok(sv > 0)
    send(sv, 'setScrollEnabled:', 0)
    assert.equal(send(sv, 'isScrollEnabled'), 0)
    send(sv, 'setBounces:', 0)
    assert.equal(send(sv, 'bounces'), 0)
    g.call(g.symbol('_objc_msgSend'), { 0: sv, 1: g.cstring('setMinimumZoomScale:'), D0: bits(1.0) })
    g.call(g.symbol('_objc_msgSend'), { 0: sv, 1: g.cstring('setMaximumZoomScale:'), D0: bits(6.0) })
    g.call(g.symbol('_objc_msgSend'), { 0: sv, 1: g.cstring('setZoomScale:animated:'), 2: 1, D0: bits(2.5) })
    const svState = g.objects.get(sv)?.value
    assert.equal(svState.minimumZoomScale, 1.0)
    assert.equal(svState.maximumZoomScale, 6.0)
    assert.equal(svState.zoomScale, 2.5)

    // 3. loadHTMLString:baseURL: inlines mermaid.min.js from BundleResources & blocks ../ traversal
    const html = `<!doctype html><html><head><meta charset="utf-8">
      <script src="mermaid.min.js"></script>
      <script src="../outside.js"></script>
      <script>window.cosmosRender = async (code, theme) => {
        const { svg } = await mermaid.render('m1', code);
        return { svg, theme };
      };</script>
    </head><body></body></html>`
    send(wv, 'loadHTMLString:baseURL:', g.object('NSString', html), g.object('NSURL', 'file:///app/'))

    // Simulate SwiftUI scene so unmounted 800x600 WKWebView is classified as offscreen
    g.tree = [{ type: 'ChatView', elements: [] }]
    const [node] = emitWebViewNodes(g)
    assert.equal(node.offscreen, true)
    assert.deepEqual(node.bounds, { x: 0, y: 0, width: 800, height: 600 })
    assert.ok(node.html.includes('window.mermaid='), 'mermaid.min.js should be inlined from BundleResources')
    assert.ok(node.html.includes('.replace(/</g,"&lt;")'), '/</g regex literals must not be corrupted by </script escaping')
    assert.ok(node.html.includes('/*<\\/script>*/'), '</script> must still be safely escaped')
    assert.ok(node.html.includes('<script src="../outside.js"></script>'), '../outside.js must not escape /app/')

    // 4. Offscreen IOSWebViewHost buffers evals until load/finish, executes async JS, and returns SVG
    const evalReplies = [], navEvents = []
    const { host } = createExecutableWebViewDOM({
      onEvalResult: (evalId, val, err) => evalReplies.push({ evalId, val, err }),
      onNavigation: (id, ev) => navEvents.push({ id, ev }),
    })
    host.sync([node], { width: 393, height: 852 })
    const iframe = host.getIframe(node.id)
    assert.equal(iframe.attributes['data-webview-offscreen'], 'true')
    assert.equal(iframe.style.position, 'fixed')
    assert.equal(iframe.style.left, '-9999px')
    assert.equal(iframe.style.width, '800px')
    assert.equal(iframe.style.height, '600px')
    assert.equal(iframe.style.background, 'transparent')

    // Queue eval BEFORE iframe finishes loading: must buffer, not post prematurely
    const diagramCode = 'sequenceDiagram\n    App->>Proxy: SendMessage\u2028\n    Proxy-->>App: OK'
    const asyncScript = buildAsyncJavaScript('return await window.cosmosRender(code, theme)', {
      code: diagramCode,
      theme: 'dark',
    })
    assert.equal(host.evaluateJavaScript(node.id, 10, asyncScript), true)
    assert.equal(iframe.contentWindow.posted.length, 0, 'eval must buffer while iframe is pendingLoad')

    // Finish iframe load -> bridge fires commit + finish -> buffered eval flushes and resolves!
    iframe.finishLoad()
    await new Promise(resolve => setImmediate().then(resolve))
    assert.equal(iframe.contentWindow.posted.length, 1, 'buffered eval must flush once on finish/load')
    assert.deepEqual(navEvents.map(n => n.ev.type), ['commit', 'finish'])
    assert.equal(evalReplies.length, 1)
    assert.equal(evalReplies[0].evalId, 10)
    assert.equal(evalReplies[0].err, undefined)
    assert.equal(evalReplies[0].val.theme, 'dark')
    assert.ok(evalReplies[0].val.svg.includes('<svg viewBox="0 0 640 360">'))
    assert.ok(evalReplies[0].val.svg.includes('App->>Proxy: SendMessage'))

    // 5. Transparent SVGView in dark mode avoids opaque color-scheme backdrop
    host.sync([{
      kind: 'webview', id: 2, swiftUI: true, isOpaque: false, dark: true,
      bounds: { x: 16, y: 120, width: 361, height: 240 }, url: null,
      html: '<!doctype html><html><body style="background:transparent"><svg></svg></body></html>',
    }], { width: 393, height: 852 })
    const svgFrame = host.getIframe(2)
    assert.equal(svgFrame.style.background, 'transparent')
    assert.equal(svgFrame.style.colorScheme, '')
    host.dispose()
  } finally {
    g.close()
  }
})

test('Cosmos.ipa offline e2e: MermaidRenderer offscreen WKWebView -> callAsyncJavaScript(sequenceDiagram) -> SVGView', {
  skip: existsSync(COSMOS_IPA) ? false : 'Cosmos.ipa fixture not present',
  timeout: 60000,
}, async () => {
  const ipaBytes = new Uint8Array(await readFile(COSMOS_IPA))
  const ipa = await unpackIPA(ipaBytes)

  // Verify unpackIPA includes the real bundled Payload/Cosmos.app/mermaid.min.js (~3.31 MB)
  assert.ok(Object.hasOwn(ipa.resources, 'mermaid.min.js'),
    'unpackIPA must include bundled mermaid.min.js resource')
  const rawMermaidZip = unzipSync(ipaBytes, { filter: f => f.name === 'Payload/Cosmos.app/mermaid.min.js' })
  assert.ok(rawMermaidZip['Payload/Cosmos.app/mermaid.min.js']?.byteLength > 3_000_000,
    'Cosmos.ipa must contain bundled Payload/Cosmos.app/mermaid.min.js')

  const uc = await MUnicorn()
  const oil = await loadOil(await readFile(new URL('../public/ios.wasm', import.meta.url)))
  const display = metrics(byId.get('iphone-16'))
  const g = new Views(uc, ipa.binary, { oil, online: false, display, resources: ipa.resources })

  // Verify Bundle.main.url(forResource: "mermaid.min", withExtension: "js") resolves natively
  assert.deepEqual(g.bundleResources.resource('mermaid.min', 'js'), {
    url: 'file:///app/mermaid.min.js',
    path: '/app/mermaid.min.js',
  })

  // Light executable mermaid stub for Node vm iframe sandbox (Node vm has no SVG DOM/getBBox)
  const mermaidStubSource =
    'window.mermaid = {' +
    '  initialize(cfg) { window.__mermaidConfig = cfg; },' +
    '  async render(id, code) {' +
    '    const safe = String(code).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");' +
    '    return { svg: `<svg id="${id}" viewBox="0 0 640 360" xmlns="http://www.w3.org/2000/svg"><text>${safe}</text></svg>` };' +
    '  }' +
    '};'

  const buttonLabel = el => {
    const parts = []
    const walk = e => {
      if (!e) return
      if (e.text) parts.push(e.text)
      if (e.label) parts.push(e.label)
      if (e.children) e.children.forEach(walk)
    }
    walk(el)
    return parts.join(' | ')
  }
  const findButtons = tree => {
    const out = []
    const walk = (els, page) => {
      for (const e of els || []) {
        if (e.action) out.push({ page, kind: e.kind, action: e.action, label: buttonLabel(e), id: e.identifier })
        if (e.children) walk(e.children, page)
      }
    }
    for (const p of tree) walk(p.elements, p.type)
    return out
  }

  const evalResults = []
  const { host } = createExecutableWebViewDOM({
    onEvalResult: (evalId, value, error) => evalResults.push({ evalId, value, error }),
    onNavigation: (webViewId, event) => deliverWebViewNavigation(g, webViewId, event),
  })

  try {
    g.launch()
    g.advance()

    const demoBtn = findButtons(g.tree).find(b => /Try demo/i.test(b.label))
    assert.ok(demoBtn, 'Cosmos.ipa SignInView should expose Try demo button')
    g.activate(demoBtn.action)
    g.advance()

    const adrBtn = findButtons(g.tree).find(b => /Draft ADR/i.test(b.label))
    assert.ok(adrBtn, 'Cosmos.ipa demo list should include Draft ADR session')
    g.activate(adrBtn.action)
    g.advance()

    // 1. MermaidRenderer loads REAL bundled 3.31 MB mermaid.min.js via String(contentsOf:encoding:)
    //    and injects it as a WKUserScript on its offscreen WKWebView!
    const wvs1 = emitWebViewNodes(g)
    assert.equal(wvs1.length, 1, 'Expected MermaidRenderer offscreen WKWebView')
    const rendererNode = wvs1[0]
    assert.equal(rendererNode.offscreen, true, 'MermaidRenderer WKWebView must be offscreen in SwiftUI app')
    assert.deepEqual(rendererNode.bounds, { x: 0, y: 0, width: 800, height: 600 })
    assert.equal(rendererNode.userScripts.length, 1)
    assert.equal(rendererNode.userScripts[0].injectionTime, 0)
    assert.ok(rendererNode.userScripts[0].source.length > 3_000_000,
      'WKUserScript must contain real bundled >3MB mermaid.min.js')
    assert.ok(rendererNode.html.includes('window.cosmosRender = async (code, theme)'))

    // Mount into IOSWebViewHost (substituting the Node-vm-safe mermaid stub for browser SVG DOM)
    const sandboxRendererNode = {
      ...rendererNode,
      userScripts: [{ ...rendererNode.userScripts[0], source: mermaidStubSource }],
    }
    host.sync([sandboxRendererNode], display)
    const rendererIframe = host.getIframe(rendererNode.id)
    assert.equal(rendererIframe.attributes['data-webview-offscreen'], 'true')
    const iframeGlobal = rendererIframe.finishLoad()
    assert.equal(typeof iframeGlobal.mermaid, 'object')
    assert.equal(typeof iframeGlobal.cosmosRender, 'function')

    // 2. Wake MermaidRenderer's readiness polling sleep -> readiness check evaluates inside real iframe
    let readyEvals = drainWebViewEvals(g)
    for (let attempt = 0; attempt < 5 && readyEvals.length === 0; attempt++) {
      const sleeps = g.waiters.filter(w => w.reason === 'sleep' && w.until !== undefined).sort((a, b) => a.until - b.until)
      assert.ok(sleeps.length > 0, 'Expected MermaidRenderer readiness sleep waiter')
      g.resume(sleeps[0])
      g.advance()
      readyEvals = drainWebViewEvals(g)
    }
    assert.equal(readyEvals.length, 1)
    assert.match(readyEvals[0].script, /typeof window\.mermaid !== 'undefined' && typeof window\.cosmosRender === 'function'/)
    assert.equal(host.evaluateJavaScript(readyEvals[0].webViewId, readyEvals[0].evalId, readyEvals[0].script), true)
    assert.equal(evalResults.length, 1)
    assert.equal(evalResults[0].value, true)
    deliverEvalResult(g, evalResults[0].evalId, evalResults[0].value, evalResults[0].error ?? null)
    g.advance()

    // 3. Cosmos invokes WKWebView.callAsyncJavaScript(_:arguments:in:contentWorld:) with sequenceDiagram + theme!
    const renderEvals = drainWebViewEvals(g)
    assert.equal(renderEvals.length, 1)
    assert.ok(renderEvals[0].script.includes('return await window.cosmosRender(code, theme)'))
    assert.ok(renderEvals[0].script.includes('sequenceDiagram'))
    assert.ok(renderEvals[0].script.includes('participant App as iOS app'))
    assert.ok(renderEvals[0].script.includes('participant Proxy as web_rpc_proxy'))
    assert.ok(renderEvals[0].script.includes('participant P as Poseidon'))

    // Execute callAsyncJavaScript payload inside the offscreen iframe and wait for its Promise!
    evalResults.length = 0
    assert.equal(host.evaluateJavaScript(renderEvals[0].webViewId, renderEvals[0].evalId, renderEvals[0].script), true)
    await new Promise(resolve => setImmediate().then(resolve))
    assert.equal(evalResults.length, 1)
    assert.equal(evalResults[0].error, undefined)
    assert.ok(typeof evalResults[0].value?.svg === 'string' && evalResults[0].value.svg.includes('<svg'))
    assert.equal(iframeGlobal.__mermaidConfig?.theme, 'default')

    // Deliver { svg } back to Cosmos -> MermaidBlockView IMMEDIATELY mounts inline SVGView!
    deliverEvalResult(g, evalResults[0].evalId, evalResults[0].value, null)
    g.advance()
    const mermaidPage = g.tree.find(p => p.type === 'MermaidBlockView')
    assert.ok(mermaidPage)
    assert.equal(mermaidPage.elements.some(e => e.kind === 'progress'), false, 'Progress spinner should disappear after SVG renders')
    assert.equal('pendingAttach' in mermaidPage, false, 'Internal pendingAttach must not leak into g.tree')

    const inlineSvgPage = g.tree.find(p => p.type === 'SVGView')
    assert.ok(inlineSvgPage, 'Rendered MermaidBlockView must mount inline SVGView without tapping')
    const inlineSvgEl = inlineSvgPage.elements.find(e => e.kind === 'webview')
    assert.ok(inlineSvgEl && inlineSvgEl.webViewId > 0)
    assert.equal(inlineSvgEl.isOpaque, false)
    assert.equal(inlineSvgEl.identifier, 'mermaid.diagram')
    assert.equal(inlineSvgEl.accessibility, 'Diagram')
    assert.ok(inlineSvgEl.action > 0, 'Inline SVGView must retain its onTapGesture action')

    const wvsInline = emitWebViewNodes(g)
    assert.equal(wvsInline.length, 2, 'Both offscreen MermaidRenderer and inline SwiftUI SVGView should be emitted')
    const svgNode = wvsInline.find(n => n.id === inlineSvgEl.webViewId)
    assert.ok(svgNode)
    assert.equal(svgNode.swiftUI, true)
    assert.equal(svgNode.offscreen, undefined)
    assert.equal(svgNode.isOpaque, false)
    assert.ok(svgNode.html.includes('<svg '))
    assert.ok(svgNode.html.includes('sequenceDiagram'))
    assert.ok(svgNode.html.includes('background: transparent'))

    // 4. Tap inline SVGView (mermaid.diagram) -> MermaidFullScreen presents fullscreen SVGView too!
    g.activate(inlineSvgEl.action)
    g.advance()
    const allSvgPages = g.tree.filter(p => p.type === 'SVGView')
    assert.equal(allSvgPages.length, 2, 'Tapping mermaid.diagram should present fullscreen SVGView')
    const wvsFull = emitWebViewNodes(g)
    assert.equal(wvsFull.length, 3, 'Offscreen renderer, inline SVGView, and fullscreen SVGView should be emitted')

    // Sync both nodes into IOSWebViewHost and verify transparent SVGView styling
    host.sync([
      sandboxRendererNode,
      { ...svgNode, bounds: { x: 0, y: 80, width: display.width, height: 600 }, dark: true },
    ], display)
    const svgIframe = host.getIframe(svgNode.id)
    assert.equal(svgIframe.style.background, 'transparent')
    assert.equal(svgIframe.style.colorScheme, '')
    assert.equal(svgIframe.style.visibility, 'visible')
  } finally {
    host.dispose()
    g.close()
  }
})

test('Cosmos.apk Android Mermaid WebView e2e: readAsset(mermaid.min.js), file:///android_asset/mermaid/ inlining, and CosmosMermaid.done RPC', {
  skip: existsSync(COSMOS_APK) ? false : 'Cosmos.apk fixture not present',
  timeout: 60000,
}, async t => {
  const bytes = new Uint8Array(await readFile(COSMOS_APK))
  const { app, binary } = await unpackAPK(bytes)

  // 1. Verify assets/mermaid/mermaid.min.js resolves via readAsset() and listAssets()
  const mermaidBytes = readAsset(binary, 'mermaid/mermaid.min.js')
  assert.ok(mermaidBytes instanceof Uint8Array)
  assert.ok(mermaidBytes.byteLength > 3_000_000, 'Expected real >3MB mermaid.min.js asset')
  assert.ok(listAssets(binary, 'mermaid').includes('mermaid.min.js'))

  // 2. Boot Cosmos.apk offline and open Draft ADR session containing sequenceDiagram
  let clock = 10000
  t.mock.method(performance, 'now', () => clock)
  const display = metrics(byId.get('pixel-7'))
  const resources = { density: display.dpi, dark: false, strings: new Map() }
  const program = dexProgram(binary, resources)
  const { strings, resourceNames, resourceValues, resourceConfiguration, density, dark, ...verified } = resources
  Object.assign(app.android, verified)
  const prefs = await openDexPreferences(app, () => {}, crypto.randomUUID())
  const issuers = publicIssuers(rootCertificates).map(value => Buffer.from(value, 'base64'))

  const actions = [], update = fn => actions.push(fn)
  const wvEvents = []
  const guest = openDex(program, app, {
    measure: (s, size) => s.length * size / 2, box() {}, label() {}, control() {}, raster() {}, operation() {},
  }, strings, {
    profile: 'cosmos-mermaid-e2e', update, issuers,
    fetcher: () => { throw new Error('Unexpected offline network request') },
    localHttp: verified.localHttp, verifiedBaseConfig: verified.verifiedBaseConfig,
    store: { async load() { return { cookies: [] } }, async save() {} },
  }, prefs, {
    update, cooperativeIO: true, resourceNames, resourceValues,
    offerURL: (_req, reply) => reply(),
    request: (_n, reply) => reply(false),
    classResource: p => readClassResource(binary, p),
    assetFile: p => readAsset(binary, p),
    assetList: p => listAssets(binary, p),
    resourceXML: id => readResourceXML(binary, resources, id),
    resourceFont: (id, i) => readResourceFont(binary, resources, id, i),
    resourceFile: id => readResourceFile(binary, resources, id),
    selectResources: (dpi, d) => refreshResources(binary, resources, dpi, d),
    webview: {
      load(id, op) { wvEvents.push(['load', id, op]); return true },
      eval(id, evalId, script) { wvEvents.push(['eval', id, evalId, script]); return true },
      jsInterface(id, add, name) { wvEvents.push(['jsInterface', id, add, name]) },
    },
  })

  async function advance(count) {
    for (let i = 0; i < count; i++) {
      await setImmediate()
      clock += 50
      if (guest.responsePending()) guest.continueResponse()
      else if (guest.slicedWork() || guest.wakeDelay() === 1) guest.wake()
      else for (const run of actions.splice(0, 16)) run()
      if (guest.responsePending()) continue
      guest.frame(clock)
      guest.render()
    }
  }
  const find = label => guest.accessibility().find(n => !n.disabled && (n.actions & 16) && n.label?.includes(label))
  async function tap(label) {
    const node = find(label)
    assert.ok(node, `Expected tappable Android node matching "${label}"`)
    const x = node.x + node.width / 2, y = node.y + node.height / 2
    guest.pointer(0, x, y)
    clock += 32
    guest.pointer(1, x, y)
    await advance(24)
  }

  try {
    guest.connectivity(false, false)
    guest.configure(display, false)
    await advance(24)
    await tap('Try demo')
    await advance(32)
    await tap('Draft ADR')
    await advance(72)

    // Verify Cosmos.apk created its offscreen Mermaid renderer WebView with CosmosMermaid interface
    const wvs = guest.webviews()
    assert.equal(wvs.length, 1)
    const [wv] = wvs
    assert.equal(wv.baseUrl, 'file:///android_asset/mermaid/')
    assert.deepEqual(wv.interfaces, ['CosmosMermaid'])
    assert.ok(wv.html.includes('<script src="mermaid.min.js"></script>'))
    assert.ok(wv.html.includes('window.cosmosRender = async (token, code, theme)'))
    assert.ok(wvEvents.some(e => e[0] === 'jsInterface' && e[1] === wv.id && e[2] === true && e[3] === 'CosmosMermaid'))

    // 3. Verify resolveAndroidWebViewDocument inlines the REAL 3.31MB assets/mermaid/mermaid.min.js
    const fullDoc = resolveAndroidWebViewDocument(wv.html, wv.baseUrl, p => readAsset(binary, p), {
      id: wv.id, nonce: 'android-test-nonce', interfaces: wv.interfaces, url: wv.url,
    })
    assert.ok(fullDoc.length > 3_300_000, 'Expected full 3.3MB mermaid.min.js to be inlined into srcdoc')
    assert.equal(fullDoc.includes('<script src="mermaid.min.js"></script>'), false)
    assert.ok(fullDoc.includes('CosmosMermaid'))

    // 4. Execute the resolved Android WebView bridge + cosmosRender in a VM sandbox with a light mermaid stub
    // to verify pageFinished -> readiness eval -> CosmosMermaid.done(token, svg, null) RPC into guest!
    const stubMermaidBytes = new TextEncoder().encode(
      'window.mermaid={initialize(){},async render(id,code){return{svg:`<svg id="${id}" viewBox="0 0 640 360"><text>${code}</text></svg>`}}};'
    )
    const execDoc = resolveAndroidWebViewDocument(
      wv.html, wv.baseUrl,
      p => p === 'mermaid/mermaid.min.js' ? stubMermaidBytes : readAsset(binary, p),
      { id: wv.id, nonce: 'android-exec-nonce', interfaces: wv.interfaces, url: wv.url },
    )
    const postedToParent = []
    const winListeners = new Map()
    const sandbox = {
      console, Math, String, Number, Boolean, Array, Object, JSON, Promise, Proxy,
      document: { title: '', querySelectorAll: () => [] },
      parent: { postMessage: data => postedToParent.push(data) },
      addEventListener(type, fn) {
        let set = winListeners.get(type)
        if (!set) winListeners.set(type, set = new Set())
        set.add(fn)
      },
    }
    sandbox.window = sandbox
    sandbox.globalThis = sandbox
    const scriptRegex = /<script\b[^>]*>([\s\S]*?)<\/script>/gi
    let m
    while ((m = scriptRegex.exec(execDoc)) !== null) {
      if (m[1].trim()) runInNewContext(m[1], sandbox)
    }
    for (const fn of winListeners.get('DOMContentLoaded') ?? []) fn({})
    for (const fn of winListeners.get('load') ?? []) fn({})

    // Bridge posted 'finish' -> deliver webviewPageFinished to guest -> guest queues readiness eval!
    const finishMsg = postedToParent.find(d => d.__webSimAndroidWV && d.kind === 'finish')
    assert.ok(finishMsg && finishMsg.id === wv.id && finishMsg.nonce === 'android-exec-nonce')
    assert.equal(guest.webviewPageFinished(wv.id, finishMsg.url), true)
    await advance(16)

    const readyEval = wvEvents.find(e => e[0] === 'eval')
    assert.ok(readyEval, 'Cosmos.apk should evaluate mermaid readiness after pageFinished')
    assert.match(readyEval[3], /typeof window\.mermaid !== 'undefined' && typeof window\.cosmosRender === 'function'/)

    // Dispatch readiness eval into the Android WebView bridge -> returns 'true'
    for (const fn of winListeners.get('message') ?? []) {
      fn({ data: { __webSimAndroidWVEval: true, id: wv.id, nonce: 'android-exec-nonce', evalId: readyEval[2], script: readyEval[3] } })
    }
    const evalReply = postedToParent.find(d => d.kind === 'evalResult' && d.evalId === readyEval[2])
    assert.ok(evalReply && evalReply.value === 'true')

    // Deliver readiness 'true' into live Cosmos.apk -> passes org.json.JSONObject.quote and emits window.cosmosRender(...)!
    assert.equal(guest.webviewEvalResult(readyEval[2], evalReply.value), true)
    await advance(24)

    const renderEval = wvEvents.find(e => e[0] === 'eval' && e[2] !== readyEval[2])
    assert.ok(renderEval, 'Cosmos.apk must emit window.cosmosRender(...) after readiness eval succeeds')
    assert.ok(renderEval[3].includes('window.cosmosRender('))
    assert.ok(renderEval[3].includes('sequenceDiagram'))
    assert.ok(renderEval[3].includes('participant App as Android app'))
    assert.ok(renderEval[3].includes('participant Proxy as web_rpc_proxy'))

    // Dispatch the REAL guest-emitted window.cosmosRender(...) script into the bridge -> triggers CosmosMermaid.done!
    for (const fn of winListeners.get('message') ?? []) {
      fn({ data: { __webSimAndroidWVEval: true, id: wv.id, nonce: 'android-exec-nonce', evalId: renderEval[2], script: renderEval[3] } })
    }
    await new Promise(resolve => setImmediate().then(resolve))
    const rpcMsg = postedToParent.find(d => d.kind === 'rpc' && d.iface === 'CosmosMermaid' && d.method === 'done')
    assert.ok(rpcMsg, 'window.cosmosRender must invoke @JavascriptInterface CosmosMermaid.done(token, svg, null)')
    assert.equal(rpcMsg.args[0], 1)
    assert.ok(typeof rpcMsg.args[1] === 'string' && rpcMsg.args[1].includes('<svg ') && rpcMsg.args[1].includes('sequenceDiagram'))
    assert.equal(rpcMsg.args[2], null)

    // Deliver the @JavascriptInterface RPC into the live Android Cosmos guest cleanly!
    assert.equal(guest.webviewInvokeInterface(wv.id, rpcMsg.iface, rpcMsg.method, rpcMsg.args), true)
    await advance(12)

    // Verify Cosmos.apk mounts its inline AndroidView WebView displaying the rendered <svg>!
    const afterWvs = guest.webviews()
    assert.equal(afterWvs.length, 2, 'Cosmos.apk should mount the inline SVG WebView after CosmosMermaid.done')
    const svgWv = afterWvs.find(item => item.id !== wv.id)
    assert.ok(svgWv && svgWv.width > 0 && svgWv.height > 0, 'Inline Android SVG WebView must have laid-out bounds')
    assert.ok(svgWv.html.includes('<svg ') && svgWv.html.includes('sequenceDiagram'))
  } finally {
    guest.destroy()
    guest.close()
    await prefs.dispose()
  }
})
