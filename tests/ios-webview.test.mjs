import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { buildSync } from 'esbuild'
import { loadOil } from '../runtime/ios/oil.mjs'
import { Foundation } from '../runtime/ios/foundation.mjs'
import {
  WKNavigationActionPolicyAllow,
  WKNavigationActionPolicyCancel,
  WKNavigationTypeBackForward,
  WKNavigationTypeOther,
  WKNavigationTypeReload,
  WKUserScriptInjectionTimeAtDocumentEnd,
  WKUserScriptInjectionTimeAtDocumentStart,
  deliverEvalResult,
  deliverWebViewMessage,
  deliverWebViewNavigation,
  drainWebViewEvals,
  emitWebViewNodes,
  isWebViewClass,
  webViewHostNames,
  webViewImport,
  webViewMessage,
} from '../runtime/ios/webview.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc = await MUnicorn()
const oil = await loadOil(await readFile('public/ios.wasm'))

const webviewBundle = buildSync({
  entryPoints: ['web/ios-webview.ts'],
  bundle: true,
  format: 'iife',
  globalName: 'webviewHost',
  write: false,
})
const { IOSWebViewHost, injectWebViewBridge } = runInNewContext(
  webviewBundle.outputFiles[0].text + ';webviewHost',
  { URL, crypto, TextEncoder, TextDecoder },
)

class WebViewFoundation extends Foundation {
  dispatch(name) {
    if (webViewImport(this, name)) return
    return super.dispatch(name)
  }
  message(superclass = false, obj = superclass ? this.ptr(this.x(0)) : this.x(0), selector = this.string(this.x(1))) {
    if (obj && webViewMessage(this, obj, selector)) return
    return super.message(superclass, obj, selector)
  }
}

function f64Bits(v) {
  return new BigUint64Array(new Float64Array([v]).buffer)[0]
}

function bitsToF64(bits) {
  return new Float64Array(new BigUint64Array([BigInt(bits)]).buffer)[0]
}

function fixture(t, options = {}) {
  const image = arm64Fixture(put => {
    // 0x200: ObjC block trampoline — records [count, x1, x2] into buf at [x0, #32]
    put(0x200,
      0xf9401009, // ldr x9, [x0, #32]
      0xf940012a, // ldr x10, [x9]
      0x9100054a, // add x10, x10, #1
      0xf900012a, // str x10, [x9]
      0xf9000521, // str x1, [x9, #8]
      0xf9000922, // str x2, [x9, #16]
      0xd65f03c0, // ret
    )
    // 0x240: Delegate recorder — records [count, x1, x2, x3, x4] into [x0, #16]
    // and appends x1 (selector ptr) to selector log at [x0, #24]
    put(0x240,
      0xf9400809, // ldr x9, [x0, #16]
      0xf9400c0b, // ldr x11, [x0, #24]
      0xf940012a, // ldr x10, [x9]
      0x8b0a0d6c, // add x12, x11, x10, lsl #3
      0xf9000181, // str x1, [x12]
      0x9100054a, // add x10, x10, #1
      0xf900012a, // str x10, [x9]
      0xf9000521, // str x1, [x9, #8]
      0xf9000922, // str x2, [x9, #16]
      0xf9000d23, // str x3, [x9, #24]
      0xf9001124, // str x4, [x9, #32]
      0xd65f03c0, // ret
    )
    // 0x280: Policy delegate — records [count, x1, x2, x3, x4] into [x0, #16],
    // appends x1 to [x0, #24], then invokes decisionHandler(x4) with policy from [x0, #32]
    put(0x280,
      0xa9bf7bfd, // stp x29, x30, [sp, #-16]!
      0xf9400809, // ldr x9, [x0, #16]
      0xf9400c0b, // ldr x11, [x0, #24]
      0xf940012a, // ldr x10, [x9]
      0x8b0a0d6c, // add x12, x11, x10, lsl #3
      0xf9000181, // str x1, [x12]
      0x9100054a, // add x10, x10, #1
      0xf900012a, // str x10, [x9]
      0xf9000521, // str x1, [x9, #8]
      0xf9000922, // str x2, [x9, #16]
      0xf9000d23, // str x3, [x9, #24]
      0xf9001124, // str x4, [x9, #32]
      0xf940100b, // ldr x11, [x0, #32] (policy: 0=Cancel, 1=Allow)
      0xaa0403e0, // mov x0, x4 (decisionBlock)
      0xaa0b03e1, // mov x1, x11 (policy)
      0xf9400808, // ldr x8, [x0, #16] (decisionBlock->invoke)
      0xd63f0100, // blr x8
      0xa8c17bfd, // ldp x29, x30, [sp], #16
      0xd65f03c0, // ret
    )
    // 0x2e0: Call x8 and return D0 bits in x0
    put(0x2e0,
      0xa9bf7bfd, // stp x29, x30, [sp, #-16]!
      0xd63f0100, // blr x8
      0x9e660000, // fmov x0, d0
      0xa8c17bfd, // ldp x29, x30, [sp], #16
      0xd65f03c0, // ret
    )
    // 0x300: Call x8 and store D0..D3 (CGRect) into [x19, #0..#24]
    put(0x300,
      0xa9bf7bfd, // stp x29, x30, [sp, #-16]!
      0xd63f0100, // blr x8
      0xfd000260, // str d0, [x19, #0]
      0xfd000661, // str d1, [x19, #8]
      0xfd000a62, // str d2, [x19, #16]
      0xfd000e63, // str d3, [x19, #24]
      0xa8c17bfd, // ldp x29, x30, [sp], #16
      0xd65f03c0, // ret
    )
  })

  const guest = new WebViewFoundation(uc, image, { oil, ...options })
  t.after(() => guest.close())

  const prop = ptr => guest.objects.get(ptr)?.value
  const cls = name => guest.symbol('_OBJC_CLASS_$_' + name)
  const str = value => guest.object('NSString', value)
  const url = value => guest.object('NSURL', value)
  const call = (name, ...args) => guest.call(guest.symbol(name), args)
  const send = (obj, selector, ...args) => Number(call('_objc_msgSend', obj, guest.cstring(selector), ...args)[0])
  const sendRaw = (obj, selector, ...args) => call('_objc_msgSend', obj, guest.cstring(selector), ...args)[0]

  const sendDouble = (obj, selector, dbl, ...args) => {
    const regs = { 0: obj, 1: guest.cstring(selector), D0: f64Bits(dbl) }
    args.forEach((v, i) => { regs[i + 2] = v })
    return Number(guest.call(guest.symbol('_objc_msgSend'), regs)[0])
  }

  const sendRect = (obj, selector, rect, ...args) => {
    const regs = {
      0: obj,
      1: guest.cstring(selector),
      D0: f64Bits(rect.x),
      D1: f64Bits(rect.y),
      D2: f64Bits(rect.width),
      D3: f64Bits(rect.height),
    }
    args.forEach((v, i) => { regs[i + 2] = v })
    return Number(guest.call(guest.symbol('_objc_msgSend'), regs)[0])
  }

  const getDouble = (obj, selector, ...args) => {
    const regs = { 0: obj, 1: guest.cstring(selector), 8: guest.symbol('_objc_msgSend') }
    args.forEach((v, i) => { regs[i + 2] = v })
    return bitsToF64(guest.call(guest.image.base + 0x2e0, regs)[0])
  }

  const getRect = (obj, selector) => {
    const out = guest.alloc(32)
    guest.call(guest.image.base + 0x300, {
      0: obj,
      1: guest.cstring(selector),
      8: guest.symbol('_objc_msgSend'),
      19: out,
    })
    return {
      x: bitsToF64(guest.word(out)),
      y: bitsToF64(guest.word(out + 8)),
      width: bitsToF64(guest.word(out + 16)),
      height: bitsToF64(guest.word(out + 24)),
    }
  }

  const makeBlock = (stack = false) => {
    const buf = guest.alloc(32)
    guest.put(buf, 0, 0, 0)
    const block = guest.alloc(40)
    const desc = guest.alloc(16)
    guest.put(desc, 0, 40)
    const isa = guest.symbol(stack ? '__NSConcreteStackBlock' : '__NSConcreteGlobalBlock')
    guest.put(block, isa, 0, guest.image.base + 0x200, desc, buf)
    return {
      block,
      buf,
      count: () => Number(guest.word(buf)),
      arg1: () => guest.ptr(buf + 8),
      arg2: () => guest.ptr(buf + 16),
    }
  }

  const makeDelegate = (methods, initialPolicy = WKNavigationActionPolicyAllow) => {
    const clsAddr = guest.alloc(48)
    const ro = guest.alloc(48)
    const list = guest.alloc(8 + methods.length * 24)
    guest.put(clsAddr + 32, ro)
    guest.put(ro + 32, list)
    guest.put32(list, 24) // large method list, stride 24
    guest.put32(list + 4, methods.length)
    methods.forEach((m, idx) => {
      const sel = guest.cstring(m.selector)
      const imp = guest.image.base + (m.policy ? 0x280 : 0x240)
      guest.put(list + 8 + idx * 24, sel, 0, imp)
    })
    const target = guest.object('TestWebDelegate', {}, clsAddr)
    const buf = guest.alloc(48)
    const log = guest.alloc(256)
    guest.put(buf, 0, 0, 0, 0, 0)
    guest.put(target + 16, buf, log, initialPolicy)
    return {
      target,
      setPolicy: p => guest.put(target + 32, p),
      count: () => Number(guest.word(buf)),
      lastSel: () => guest.string(guest.ptr(buf + 8)),
      lastArg2: () => guest.ptr(buf + 16),
      lastArg3: () => guest.ptr(buf + 24),
      lastArg4: () => guest.ptr(buf + 32),
      events: () => {
        const n = Number(guest.word(buf))
        const out = []
        for (let i = 0; i < n; i++) out.push(guest.string(guest.ptr(log + i * 8)))
        return out
      },
      reset: () => guest.put(buf, 0, 0, 0, 0, 0),
    }
  }

  return {
    guest,
    prop,
    cls,
    str,
    url,
    send,
    sendRaw,
    sendDouble,
    sendRect,
    getDouble,
    getRect,
    makeBlock,
    makeDelegate,
  }
}

// ============================================================================
// 1. Class registry & configuration/preferences/user scripts
// ============================================================================
test('WebView class registry and configuration/preferences/userScripts work cleanly', t => {
  assert.equal(isWebViewClass('WKWebView'), true)
  assert.equal(isWebViewClass('WKWebViewConfiguration'), true)
  assert.equal(isWebViewClass('WKPreferences'), true)
  assert.equal(isWebViewClass('WKUserContentController'), true)
  assert.equal(isWebViewClass('WKUserScript'), true)
  assert.equal(isWebViewClass('WKScriptMessage'), true)
  assert.equal(isWebViewClass('WKNavigationAction'), true)
  assert.equal(isWebViewClass('WKFrameInfo'), true)
  assert.equal(isWebViewClass('WKNavigation'), true)
  assert.equal(isWebViewClass('SFSafariViewController'), true)
  assert.equal(isWebViewClass('UIView'), false)
  assert.ok(webViewHostNames.has('WKWebView'))

  const { prop, cls, str, send, sendDouble, sendRect, getDouble, getRect } = fixture(t)

  const config = send(send(cls('WKWebViewConfiguration'), 'alloc'), 'init')
  const prefs = send(config, 'preferences')
  assert.equal(send(prefs, 'javaScriptEnabled'), 1)
  send(prefs, 'setJavaScriptEnabled:', 0)
  assert.equal(send(prefs, 'javaScriptEnabled'), 0)
  sendDouble(prefs, 'setMinimumFontSize:', 14.5)
  assert.equal(getDouble(prefs, 'minimumFontSize'), 14.5)

  const ucc = send(config, 'userContentController')
  const script1 = send(
    send(cls('WKUserScript'), 'alloc'),
    'initWithSource:injectionTime:forMainFrameOnly:',
    str('window.__boot = true;'),
    WKUserScriptInjectionTimeAtDocumentStart,
    1,
  )
  assert.equal(prop(send(script1, 'source')), 'window.__boot = true;')
  assert.equal(send(script1, 'injectionTime'), WKUserScriptInjectionTimeAtDocumentStart)
  assert.equal(send(script1, 'isForMainFrameOnly'), 1)

  send(ucc, 'addUserScript:', script1)
  assert.equal(prop(send(ucc, 'userScripts')).length, 1)

  const webView = sendRect(
    send(cls('WKWebView'), 'alloc'),
    'initWithFrame:configuration:',
    { x: 10, y: 44, width: 370, height: 700 },
    config,
  )
  assert.equal(send(webView, 'configuration'), config)
  assert.deepEqual(getRect(webView, 'frame'), { x: 10, y: 44, width: 370, height: 700 })
  assert.deepEqual(getRect(webView, 'bounds'), { x: 0, y: 0, width: 370, height: 700 })

  sendRect(webView, 'setFrame:', { x: 0, y: 20, width: 390, height: 800 })
  assert.deepEqual(getRect(webView, 'frame'), { x: 0, y: 20, width: 390, height: 800 })

  assert.equal(send(webView, 'isHidden'), 0)
  send(webView, 'setHidden:', 1)
  assert.equal(send(webView, 'hidden'), 1)
  send(webView, 'setHidden:', 0)

  const scrollView = send(webView, 'scrollView')
  assert.ok(scrollView !== 0)
  assert.equal(send(webView, 'scrollView'), scrollView)

  send(webView, 'setCustomUserAgent:', str('WebSimApp/1.0'))
  assert.equal(prop(send(webView, 'customUserAgent')), 'WebSimApp/1.0')

  send(ucc, 'removeAllUserScripts')
  assert.equal(prop(send(ucc, 'userScripts')).length, 0)
})

// ============================================================================
// 2. loadHTMLString / loadRequest / loadFileURL + navigationDelegate allow vs cancel
// ============================================================================
test('WKWebView navigationDelegate enforces Allow vs Cancel policy and fires lifecycle callbacks', t => {
  const { guest: g, prop, cls, str, url, send, sendRaw, sendRect, getDouble, makeDelegate } = fixture(t)

  const webView = sendRect(
    send(cls('WKWebView'), 'alloc'),
    'initWithFrame:',
    { x: 0, y: 0, width: 390, height: 844 },
  )

  const delegate = makeDelegate([
    { selector: 'webView:decidePolicyForNavigationAction:decisionHandler:', policy: true },
    { selector: 'webView:didStartProvisionalNavigation:' },
    { selector: 'webView:didCommitNavigation:' },
    { selector: 'webView:didFinishNavigation:' },
    { selector: 'webView:didFailNavigation:withError:' },
  ], WKNavigationActionPolicyAllow)

  send(webView, 'setNavigationDelegate:', delegate.target)
  assert.equal(send(webView, 'navigationDelegate'), delegate.target)

  // Allow HTML load
  const nav1 = send(
    webView,
    'loadHTMLString:baseURL:',
    str('<html><head><title>Hello &amp; Welcome</title></head><body><h1>Hi</h1></body></html>'),
    url('https://app.example/home'),
  )
  assert.ok(nav1 !== 0)
  assert.equal(prop(send(webView, 'URL')), 'https://app.example/home')
  assert.equal(prop(send(webView, 'title')), 'Hello & Welcome')
  assert.equal(send(webView, 'isLoading'), 0)
  assert.equal(getDouble(webView, 'estimatedProgress'), 1.0)
  assert.deepEqual(delegate.events(), [
    'webView:decidePolicyForNavigationAction:decisionHandler:',
    'webView:didStartProvisionalNavigation:',
    'webView:didCommitNavigation:',
    'webView:didFinishNavigation:',
  ])
  assert.equal(delegate.lastArg2(), webView)
  assert.equal(delegate.lastArg3(), nav1)

  // Inspect WKNavigationAction passed to decidePolicyForNavigationAction:
  delegate.reset()
  const inspectDelegate = makeDelegate([
    { selector: 'webView:decidePolicyForNavigationAction:decisionHandler:', policy: true },
  ], WKNavigationActionPolicyAllow)
  send(webView, 'setNavigationDelegate:', inspectDelegate.target)
  const req2 = g.object('NSURLRequest', { url: url('https://app.example/page2') })
  send(webView, 'loadRequest:', req2)
  const actionObj = inspectDelegate.lastArg3()
  assert.equal(send(actionObj, 'request'), req2)
  assert.equal(Number(BigInt.asIntN(64, sendRaw(actionObj, 'navigationType'))), WKNavigationTypeOther)
  const targetFrame = send(actionObj, 'targetFrame')
  assert.equal(send(targetFrame, 'isMainFrame'), 1)
  assert.equal(send(targetFrame, 'request'), req2)

  // Now switch back to full delegate with CANCEL policy!
  delegate.reset()
  delegate.setPolicy(WKNavigationActionPolicyCancel)
  send(webView, 'setNavigationDelegate:', delegate.target)
  const blockedReq = g.object('NSURLRequest', { url: url('https://blocked.example/secret') })
  send(webView, 'loadRequest:', blockedReq)

  // Must ONLY invoke decidePolicy, never commit/start/finish, and URL stays page2!
  assert.deepEqual(delegate.events(), [
    'webView:decidePolicyForNavigationAction:decisionHandler:',
  ])
  assert.equal(prop(send(webView, 'URL')), 'https://app.example/page2')

  // Test loadFileURL reading from guest filesystem
  delegate.reset()
  delegate.setPolicy(WKNavigationActionPolicyAllow)
  g.files.set('/guest/Documents/local.html', new TextEncoder().encode('<title>Local Doc</title><p>Offline</p>'))
  send(
    webView,
    'loadFileURL:allowingReadAccessToURL:',
    url('file:///guest/Documents/local.html'),
    url('file:///guest/Documents/'),
  )
  assert.equal(prop(send(webView, 'URL')), 'file:///guest/Documents/local.html')
  assert.equal(prop(send(webView, 'title')), 'Local Doc')

  // Test deliverWebViewNavigation failure event -> didFailNavigation:withError:
  delegate.reset()
  const nodes = emitWebViewNodes(g)
  assert.equal(nodes.length, 1)
  assert.equal(deliverWebViewNavigation(g, nodes[0].id, { type: 'fail', code: -1009, message: 'Offline' }), true)
  assert.deepEqual(delegate.events(), ['webView:didFailNavigation:withError:'])
  assert.equal(prop(delegate.lastArg4()).code, -1009)
})

// ============================================================================
// 3. Back/forward history stack
// ============================================================================
test('WKWebView maintains a real back/forward history stack with goBack, goForward, reload, and truncation', t => {
  const { guest: g, prop, cls, url, send, sendRaw, sendRect, makeDelegate } = fixture(t)

  const webView = sendRect(
    send(cls('WKWebView'), 'alloc'),
    'initWithFrame:',
    { x: 0, y: 0, width: 390, height: 844 },
  )
  const delegate = makeDelegate([
    { selector: 'webView:decidePolicyForNavigationAction:decisionHandler:', policy: true },
  ], WKNavigationActionPolicyAllow)
  send(webView, 'setNavigationDelegate:', delegate.target)

  assert.equal(send(webView, 'canGoBack'), 0)
  assert.equal(send(webView, 'canGoForward'), 0)
  assert.equal(send(webView, 'goBack'), 0)
  assert.equal(send(webView, 'goForward'), 0)

  const load = u => send(webView, 'loadRequest:', g.object('NSURLRequest', { url: url(u) }))

  load('https://site.test/1')
  assert.equal(send(webView, 'canGoBack'), 0)
  assert.equal(send(webView, 'canGoForward'), 0)

  load('https://site.test/2')
  load('https://site.test/3')
  assert.equal(prop(send(webView, 'URL')), 'https://site.test/3')
  assert.equal(send(webView, 'canGoBack'), 1)
  assert.equal(send(webView, 'canGoForward'), 0)

  // goBack -> /2
  const backNav = send(webView, 'goBack')
  assert.ok(backNav !== 0)
  assert.equal(prop(send(webView, 'URL')), 'https://site.test/2')
  assert.equal(send(webView, 'canGoBack'), 1)
  assert.equal(send(webView, 'canGoForward'), 1)
  assert.equal(Number(BigInt.asIntN(64, sendRaw(delegate.lastArg3(), 'navigationType'))), WKNavigationTypeBackForward)

  // reload -> stays on /2 with WKNavigationTypeReload
  send(webView, 'reload')
  assert.equal(prop(send(webView, 'URL')), 'https://site.test/2')
  assert.equal(Number(BigInt.asIntN(64, sendRaw(delegate.lastArg3(), 'navigationType'))), WKNavigationTypeReload)

  // goForward -> /3
  send(webView, 'goForward')
  assert.equal(prop(send(webView, 'URL')), 'https://site.test/3')
  assert.equal(send(webView, 'canGoForward'), 0)

  // goBack twice -> /1, then load /4 truncates /2 and /3
  send(webView, 'goBack')
  send(webView, 'goBack')
  assert.equal(prop(send(webView, 'URL')), 'https://site.test/1')
  assert.equal(send(webView, 'canGoBack'), 0)
  assert.equal(send(webView, 'canGoForward'), 1)

  load('https://site.test/4')
  assert.equal(prop(send(webView, 'URL')), 'https://site.test/4')
  assert.equal(send(webView, 'canGoBack'), 1)
  assert.equal(send(webView, 'canGoForward'), 0)

  const bfList = send(webView, 'backForwardList')
  assert.equal(prop(send(send(bfList, 'currentItem'), 'URL')), 'https://site.test/4')
  assert.equal(prop(send(send(bfList, 'backItem'), 'URL')), 'https://site.test/1')
  assert.equal(send(bfList, 'forwardItem'), 0)
})

// ============================================================================
// 4. WKUserContentController + WKScriptMessageHandler delivery & emitWebViewNodes
// ============================================================================
test('WKUserContentController script message delivery and emitWebViewNodes', t => {
  const { guest: g, prop, cls, str, send, sendRect, makeDelegate } = fixture(t)

  const config = send(send(cls('WKWebViewConfiguration'), 'alloc'), 'init')
  const ucc = send(config, 'userContentController')
  const handler = makeDelegate([
    { selector: 'userContentController:didReceiveScriptMessage:' },
  ])
  send(ucc, 'addScriptMessageHandler:name:', handler.target, str('bridge'))
  send(ucc, 'addUserScript:', send(
    send(cls('WKUserScript'), 'alloc'),
    'initWithSource:injectionTime:forMainFrameOnly:',
    str('window.injected = 1;'),
    WKUserScriptInjectionTimeAtDocumentEnd,
    1,
  ))

  const webView = sendRect(
    send(cls('WKWebView'), 'alloc'),
    'initWithFrame:configuration:',
    { x: 16, y: 60, width: 358, height: 600 },
    config,
  )
  send(webView, 'loadHTMLString:baseURL:', str('<title>Bridge Page</title><p>Ready</p>'), 0)

  const nodes = emitWebViewNodes(g)
  assert.equal(nodes.length, 1)
  assert.equal(nodes[0].kind, 'webview')
  assert.deepEqual(nodes[0].bounds, { x: 16, y: 60, width: 358, height: 600 })
  assert.equal(nodes[0].title, 'Bridge Page')
  assert.deepEqual(nodes[0].handlers, ['bridge'])
  assert.deepEqual(nodes[0].userScripts, [{
    source: 'window.injected = 1;',
    injectionTime: WKUserScriptInjectionTimeAtDocumentEnd,
    forMainFrameOnly: true,
  }])

  // Deliver script message
  const delivered = deliverWebViewMessage(g, nodes[0].id, 'bridge', { action: 'ping', seq: 7 })
  assert.equal(delivered, true)
  assert.equal(handler.count(), 1)
  assert.equal(handler.lastArg2(), ucc)
  const msgObj = handler.lastArg3()
  assert.equal(prop(send(msgObj, 'name')), 'bridge')
  assert.equal(send(msgObj, 'webView'), webView)
  assert.deepEqual({ ...prop(send(msgObj, 'body')) }, { action: 'ping', seq: 7 })

  // Remove handler -> further delivery returns false
  send(ucc, 'removeScriptMessageHandlerForName:', str('bridge'))
  assert.equal(deliverWebViewMessage(g, nodes[0].id, 'bridge', 'ignored'), false)
  assert.equal(handler.count(), 1)

  // Hidden / removed views are omitted from emitWebViewNodes
  send(webView, 'setHidden:', 1)
  assert.equal(emitWebViewNodes(g).length, 0)
  send(webView, 'setHidden:', 0)
  assert.equal(emitWebViewNodes(g).length, 1)

  // Mounted inside a parent container applies parent offset
  const parent = g.object('UIView')
  g.objects.get(parent).frame = { x: 4, y: 40, width: 390, height: 800 }
  g.objects.get(webView).parent = parent
  assert.deepEqual(emitWebViewNodes(g)[0].bounds, { x: 20, y: 100, width: 358, height: 600 })

  // removeFromSuperview unmounts it
  send(webView, 'removeFromSuperview')
  assert.equal(emitWebViewNodes(g).length, 0)
})

// ============================================================================
// 5. evaluateJavaScript:completionHandler: & deliverEvalResult
// ============================================================================
test('WKWebView evaluateJavaScript supports sync host eval, error reporting, and deferred deliverEvalResult', t => {
  // 5a: Synchronous host webViewEval callback (success + error)
  {
    const { prop, cls, str, send, sendRect, makeBlock } = fixture(t, {
      webViewEval: ({ script }) => {
        if (script === 'throw!') throw new Error('ReferenceError: boom')
        return `eval:${script}`
      },
    })
    const webView = sendRect(send(cls('WKWebView'), 'alloc'), 'initWithFrame:', { x: 0, y: 0, width: 300, height: 400 })

    const okBlock = makeBlock(true) // stack block retention check
    send(webView, 'evaluateJavaScript:completionHandler:', str('1+1'), okBlock.block)
    assert.equal(okBlock.count(), 1)
    assert.equal(prop(okBlock.arg1()), 'eval:1+1')
    assert.equal(okBlock.arg2(), 0)

    const errBlock = makeBlock(false)
    send(webView, 'evaluateJavaScript:completionHandler:', str('throw!'), errBlock.block)
    assert.equal(errBlock.count(), 1)
    assert.equal(errBlock.arg1(), 0)
    assert.equal(prop(errBlock.arg2()).domain, 'WKErrorDomain')
    assert.match(prop(errBlock.arg2()).localizedDescription, /boom/)
  }

  // 5b: Deferred eval queued for browser host and resolved via deliverEvalResult
  {
    const { guest: g, prop, cls, str, send, sendRect, makeBlock } = fixture(t)
    const webView = sendRect(send(cls('WKWebView'), 'alloc'), 'initWithFrame:', { x: 0, y: 0, width: 300, height: 400 })
    const cb = makeBlock(true)
    send(webView, 'evaluateJavaScript:completionHandler:', str('document.title'), cb.block)
    assert.equal(cb.count(), 0)

    const pending = drainWebViewEvals(g)
    assert.equal(pending.length, 1)
    assert.equal(pending[0].script, 'document.title')

    assert.equal(deliverEvalResult(g, pending[0].evalId, { ok: true, count: 42 }, null), true)
    assert.equal(cb.count(), 1)
    assert.deepEqual({ ...prop(cb.arg1()) }, { ok: true, count: 42 })
    assert.equal(cb.arg2(), 0)
    // Duplicate delivery is ignored
    assert.equal(deliverEvalResult(g, pending[0].evalId, 'late', null), false)
  }
})

// ============================================================================
// 6. SFSafariViewController
// ============================================================================
test('SFSafariViewController supports initWithURL, configuration, tint colors, dismissButtonStyle, and dismiss delegate', t => {
  const { guest: g, prop, cls, url, send, makeDelegate, makeBlock } = fixture(t)

  const cfg = send(send(cls('SFSafariViewControllerConfiguration'), 'alloc'), 'init')
  send(cfg, 'setEntersReaderIfAvailable:', 1)
  assert.equal(send(cfg, 'entersReaderIfAvailable'), 1)

  const sfvc = send(
    send(cls('SFSafariViewController'), 'alloc'),
    'initWithURL:configuration:',
    url('https://docs.example/help'),
    cfg,
  )
  assert.equal(prop(send(sfvc, 'URL')), 'https://docs.example/help')
  assert.equal(send(sfvc, 'configuration'), cfg)

  const barTint = g.object('UIColor', '#112233')
  const ctrlTint = g.object('UIColor', '#007aff')
  send(sfvc, 'setPreferredBarTintColor:', barTint)
  send(sfvc, 'setPreferredControlTintColor:', ctrlTint)
  send(sfvc, 'setDismissButtonStyle:', 1) // Close
  assert.equal(send(sfvc, 'preferredBarTintColor'), barTint)
  assert.equal(send(sfvc, 'preferredControlTintColor'), ctrlTint)
  assert.equal(send(sfvc, 'dismissButtonStyle'), 1)

  const delegate = makeDelegate([{ selector: 'safariViewControllerDidFinish:' }])
  send(sfvc, 'setDelegate:', delegate.target)
  assert.equal(send(sfvc, 'delegate'), delegate.target)

  const doneBlock = makeBlock(false)
  send(sfvc, 'dismissViewControllerAnimated:completion:', 1, doneBlock.block)
  assert.equal(doneBlock.count(), 1)
  assert.equal(delegate.count(), 1)
  assert.equal(delegate.lastSel(), 'safariViewControllerDidFinish:')
  assert.equal(delegate.lastArg2(), sfvc)

  // Also test direct dismiss selector
  delegate.reset()
  send(sfvc, 'dismiss')
  assert.equal(delegate.count(), 1)
  assert.equal(delegate.lastSel(), 'safariViewControllerDidFinish:')
})

// ============================================================================
// 7. IOSWebViewHost browser sandboxed overlay & nonce-validated postMessage bridge
// ============================================================================
function createMockDOM() {
  const windowListeners = new Map()
  const mockWindow = {
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, new Set())
      windowListeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      windowListeners.get(type)?.delete(fn)
    },
    dispatchMessage(data, source) {
      for (const fn of [...(windowListeners.get('message') || [])]) {
        fn({ data, source })
      }
    },
    listenerCount(type) {
      return windowListeners.get(type)?.size || 0
    },
  }

  const makeElement = tag => {
    const attrs = new Map()
    let _src = ''
    let _srcdoc = ''
    let srcSetCount = 0
    let srcdocSetCount = 0
    const children = []
    const el = {
      tagName: tag.toUpperCase(),
      attrs,
      style: {},
      className: '',
      children,
      parentNode: null,
      ownerDocument: null,
      contentWindow: {
        posted: [],
        postMessage(msg, targetOrigin) {
          this.posted.push({ msg, targetOrigin })
        },
      },
      setAttribute(k, v) { attrs.set(k, String(v)) },
      getAttribute(k) { return attrs.get(k) ?? null },
      removeAttribute(k) {
        attrs.delete(k)
        if (k === 'src') _src = ''
        if (k === 'srcdoc') _srcdoc = ''
      },
      appendChild(child) {
        child.parentNode = el
        children.push(child)
        return child
      },
      removeChild(child) {
        const idx = children.indexOf(child)
        if (idx >= 0) children.splice(idx, 1)
        child.parentNode = null
        return child
      },
      remove() {
        el.parentNode?.removeChild(el)
      },
      get src() { return _src },
      set src(v) { _src = String(v); srcSetCount++ },
      get srcdoc() { return _srcdoc },
      set srcdoc(v) { _srcdoc = String(v); srcdocSetCount++ },
      get _srcSetCount() { return srcSetCount },
      get _srcdocSetCount() { return srcdocSetCount },
    }
    return el
  }

  const mockDocument = {
    createElement(tag) {
      const el = makeElement(tag)
      el.ownerDocument = mockDocument
      return el
    },
  }

  const mount = mockDocument.createElement('div')
  return { mockWindow, mockDocument, mount }
}

test('IOSWebViewHost manages sandboxed iframes, avoids unnecessary reloads, and validates nonces', () => {
  const { mockWindow, mockDocument, mount } = createMockDOM()
  const scriptMessages = []
  const evalResults = []
  const navEvents = []

  const host = new IOSWebViewHost({
    mount,
    targetWindow: mockWindow,
    targetDocument: mockDocument,
    onScriptMessage: (id, handler, body) => scriptMessages.push({ id, handler, body }),
    onEvalResult: (evalId, value, error) => evalResults.push({ evalId, value, error }),
    onNavigation: (id, event) => navEvents.push({ id, event }),
  })

  const display = { width: 400, height: 800 }
  const localNode = {
    kind: 'webview',
    id: 1,
    bounds: { x: 20, y: 80, width: 360, height: 600 },
    url: 'https://local.example/',
    html: '<!doctype html><html><head><title>App</title></head><body><p>Hi</p></body></html>',
    baseURL: 'https://local.example/',
    title: 'App',
    canGoBack: false,
    canGoForward: false,
    userScripts: [
      { source: 'window.__start = "ok";', injectionTime: 0, forMainFrameOnly: true },
      { source: 'window.__end = "done";', injectionTime: 1, forMainFrameOnly: true },
    ],
    handlers: ['bridge'],
  }

  const remoteNode = {
    kind: 'webview',
    id: 2,
    bounds: { x: 0, y: 0, width: 400, height: 400 },
    url: 'https://example.org/docs',
    html: null,
    baseURL: null,
    title: '',
    userScripts: [],
    handlers: [],
  }

  host.sync([localNode, remoteNode], display)
  assert.equal(host.count, 2)
  assert.equal(mount.children.length, 2)

  const f1 = host.getIframe(1)
  const f2 = host.getIframe(2)
  assert.equal(f1.getAttribute('sandbox'), 'allow-scripts allow-forms')
  assert.equal(f2.getAttribute('sandbox'), 'allow-scripts allow-forms')
  assert.ok(!f2.getAttribute('sandbox').includes('allow-same-origin'))
  assert.equal(f1.style.left, '5%')
  assert.equal(f1.style.top, '10%')
  assert.equal(f1.style.width, '90%')
  assert.equal(f1.style.height, '75%')
  assert.equal(f2.src, 'https://example.org/docs')
  assert.equal(f1._srcdocSetCount, 1)
  assert.equal(f2._srcSetCount, 1)

  // Verify user script placement in srcdoc
  const startIdx = f1.srcdoc.indexOf('window.__start = "ok";')
  const bodyIdx = f1.srcdoc.indexOf('<body>')
  const endIdx = f1.srcdoc.indexOf('window.__end = "done";')
  const bodyCloseIdx = f1.srcdoc.indexOf('</body>')
  assert.ok(startIdx > 0 && startIdx < bodyIdx, 'AtDocumentStart script injected before <body>')
  assert.ok(endIdx > bodyIdx && endIdx < bodyCloseIdx, 'AtDocumentEnd script injected before </body>')

  // Moving bounds without changing content MUST NOT reload iframe!
  host.sync([
    { ...localNode, bounds: { x: 40, y: 120, width: 320, height: 500 } },
    remoteNode,
  ], display)
  assert.equal(f1.style.left, '10%')
  assert.equal(f1._srcdocSetCount, 1)
  assert.equal(f2._srcSetCount, 1)

  // Unsafe remote URLs are sanitized to about:blank
  host.sync([localNode, { ...remoteNode, url: 'javascript:alert(1)' }], display)
  assert.equal(f2.src, 'about:blank')

  // Execute the injected bridge script inside a sandboxed vm context to test real postMessage round-trip!
  const scriptMatches = [...f1.srcdoc.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1])
  assert.ok(scriptMatches.length >= 3)
  const iframeListeners = new Map()
  const iframeSandbox = {
    document: { title: 'App' },
    parent: {
      postMessage(data) {
        mockWindow.dispatchMessage(data, f1.contentWindow)
      },
    },
    addEventListener(type, fn) {
      if (!iframeListeners.has(type)) iframeListeners.set(type, new Set())
      iframeListeners.get(type).add(fn)
    },
  }
  iframeSandbox.window = iframeSandbox
  for (const code of scriptMatches) runInNewContext(code, iframeSandbox)
  assert.equal(iframeSandbox.__start, 'ok')
  assert.equal(iframeSandbox.__end, 'done')

  // 1) Legitimate message via window.webkit.messageHandlers.bridge.postMessage
  iframeSandbox.webkit.messageHandlers.bridge.postMessage({ hello: 'ios' })
  assert.deepEqual(scriptMessages, [{ id: 1, handler: 'bridge', body: { hello: 'ios' } }])

  // 2) Forged message with WRONG nonce must be rejected!
  mockWindow.dispatchMessage({
    __webSimWebView: true,
    kind: 'scriptMessage',
    webViewId: 1,
    nonce: '00000000000000000000000000000000',
    handler: 'bridge',
    body: 'forged',
  }, f1.contentWindow)
  assert.equal(scriptMessages.length, 1)

  // 3) Forged message with valid nonce but WRONG source window must be rejected!
  const nonceMatch = f1.srcdoc.match(/NONCE="([0-9a-f]+)"/)
  assert.ok(nonceMatch)
  const validNonce = nonceMatch[1]
  mockWindow.dispatchMessage({
    __webSimWebView: true,
    kind: 'scriptMessage',
    webViewId: 1,
    nonce: validNonce,
    handler: 'bridge',
    body: 'wrong-source',
  }, { otherWindow: true })
  assert.equal(scriptMessages.length, 1)

  // 4) Unregistered handler name must be rejected!
  mockWindow.dispatchMessage({
    __webSimWebView: true,
    kind: 'scriptMessage',
    webViewId: 1,
    nonce: validNonce,
    handler: 'unregistered',
    body: 'nope',
  }, f1.contentWindow)
  assert.equal(scriptMessages.length, 1)

  // 5) evaluateJavaScript round-trip (success + error)
  assert.equal(host.evaluateJavaScript(1, 101, '20 + 22'), true)
  assert.equal(f1.contentWindow.posted.length, 1)
  for (const fn of iframeListeners.get('message')) {
    fn({ data: f1.contentWindow.posted[0].msg })
  }
  assert.deepEqual(evalResults, [{ evalId: 101, value: 42, error: undefined }])

  assert.equal(host.evaluateJavaScript(1, 102, 'throw new Error("bad js")'), true)
  for (const fn of iframeListeners.get('message')) {
    fn({ data: f1.contentWindow.posted[1].msg })
  }
  assert.equal(evalResults.length, 2)
  assert.equal(evalResults[1].evalId, 102)
  assert.match(evalResults[1].error, /bad js/)

  // Load event forwards navigation finish + title
  for (const fn of iframeListeners.get('load')) fn()
  assert.equal(navEvents.length, 1)
  assert.equal(navEvents[0].id, 1)
  assert.equal(navEvents[0].event.type, 'finish')
  assert.equal(navEvents[0].event.title, 'App')

  // Unmounting removes stale iframe
  host.sync([localNode], display)
  assert.equal(host.count, 1)
  assert.equal(host.getIframe(2), undefined)
  assert.equal(mount.children.length, 1)

  // Dispose removes all iframes and window listeners
  host.dispose()
  assert.equal(host.count, 0)
  assert.equal(mount.children.length, 0)
  assert.equal(mockWindow.listenerCount('message'), 0)

  // Verify escaping of </script> in user scripts
  const escaped = injectWebViewBridge('<p>ok</p>', {
    webViewId: 9,
    nonce: 'abc',
    userScripts: [{ source: 'const x = "</script><img onerror=1>";', injectionTime: 0, forMainFrameOnly: true }],
    handlers: [],
  })
  assert.ok(!escaped.includes('"</script>'))
})

test('WKWebView stopLoading and manual navigation lifecycle + Node-safe IOSWebViewHost without DOM globals', t => {
  const { guest: g, prop, cls, url, send, sendRect, getDouble, makeDelegate } = fixture(t, {
    webViewManualNavigation: true,
  })
  const webView = sendRect(send(cls('WKWebView'), 'alloc'), 'initWithFrame:', { x: 0, y: 0, width: 390, height: 844 })
  const delegate = makeDelegate([
    { selector: 'webView:didStartProvisionalNavigation:' },
    { selector: 'webView:didCommitNavigation:' },
    { selector: 'webView:didFinishNavigation:' },
    { selector: 'webView:didFailNavigation:withError:' },
  ])
  send(webView, 'setNavigationDelegate:', delegate.target)

  const req = g.object('NSURLRequest', { url: url('https://slow.example/page') })
  send(webView, 'loadRequest:', req)
  assert.equal(send(webView, 'isLoading'), 1)
  assert.equal(getDouble(webView, 'estimatedProgress'), 0.5)
  assert.deepEqual(delegate.events(), [
    'webView:didStartProvisionalNavigation:',
    'webView:didCommitNavigation:',
  ])

  send(webView, 'stopLoading')
  assert.equal(send(webView, 'isLoading'), 0)
  assert.equal(getDouble(webView, 'estimatedProgress'), 1.0)
  assert.equal(delegate.events().at(-1), 'webView:didFailNavigation:withError:')
  assert.equal(prop(delegate.lastArg4()).code, -999)

  // Node-safe IOSWebViewHost with minimal stub mount and no window/document globals
  const errors = []
  const headlessHost = new IOSWebViewHost({
    mount: {},
    onEvalResult: (evalId, _v, error) => errors.push({ evalId, error }),
  })
  headlessHost.sync([], { width: 390, height: 844 })
  assert.equal(headlessHost.evaluateJavaScript(1, 55, '1+1'), false)
  assert.equal(errors.length, 1)
  assert.equal(errors[0].evalId, 55)
  headlessHost.dispose()
})
