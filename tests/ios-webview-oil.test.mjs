import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import * as webview from '../runtime/ios/webview.mjs'

// Guest class pointers, selector dispatch and blocks without a device or DOM.
// Every nested message saves and restores the caller's register frame.
function fixture(options = {}, api = webview) {
  const symbols = new Map(), words = new Map(), classes = new Map()
  let cursor = 0x10000, x = [], d = [], result
  const g = {
    objects: new Map(), files: new Map(), options,
    alloc(n) { const addr = cursor; cursor += n + 8; return addr },
    put(start, ...values) { values.forEach((v, i) => words.set(start + i * 8, v)) },
    ptr: p => words.get(p) ?? 0,
    word: p => words.get(p) ?? 0,
    symbol(name) {
      if (!symbols.has(name)) symbols.set(name, this.alloc(8))
      return symbols.get(name)
    },
    objName(ptr) { return [...symbols].find(([, id]) => ptr === id)?.[0].slice(14) },
    object(name, value) {
      const id = this.alloc(64)
      this.objects.set(id, { name, value })
      return id
    },
    reg: i => BigInt.asUintN(64, BigInt(x[i] ?? 0)),
    x: i => Number(BigInt.asUintN(64, BigInt(x[i] ?? 0))),
    double(i, value) { if (value === undefined) return d[i] ?? 0; d[i] = value },
    ret(value) { result = value },
    method(cls, sel) { const imp = classes.get(cls)?.[sel]; return imp ? { imp, sel } : null },
    call(imp, regs) { imp(regs); return [0n] },
  }
  function run(args, floats, fn) {
    const outer = [x, d, result]
    x = args
    d = floats
    result = undefined
    try {
      const handled = fn()
      return { handled, result, floats: d }
    } finally { [x, d, result] = outer }
  }
  function message(id, sel, args = [], floats = []) {
    return run([id, 0, ...args], floats, () => api.webViewMessage(g, id, sel))
  }
  function send(id, sel, ...args) {
    const { handled, result } = message(id, sel, args)
    assert.equal(handled, true, sel)
    return result
  }
  const alloc = name => send(g.symbol('_OBJC_CLASS_$_' + name), 'new')
  function view(configuration = 0) {
    const id = alloc('WKWebView')
    return message(id, 'initWithFrame:configuration:', [configuration], [0, 0, 300, 440]).result
  }
  function delegate(methods) {
    const id = g.object('Delegate'), cls = g.alloc(8)
    classes.set(cls, methods)
    g.put(id, cls)
    return id
  }
  function block(imp) {
    const id = g.alloc(40)
    g.put(id, g.symbol('__NSConcreteGlobalBlock'), 0, imp)
    return id
  }
  function decide(ptr, policy) {
    return run([ptr, policy], [], () => api.webViewImport(g, '__wkwebview_decision_handler')).handled
  }
  const str = s => g.object('NSString', s)
  const url = s => g.object('NSURL', s)
  const value = id => g.objects.get(id)?.value
  const nodes = () => api.emitWebViewNodes(g)
  return { g, alloc, message, send, view, delegate, block, decide, str, url, value, nodes }
}

test('deferred decisions are guest-local, one-shot and keep the original request snapshot', () => {
  const a = fixture(), b = fixture()
  for (const f of [a, b]) {
    f.id = f.view()
    const delegate = f.delegate({
      'webView:decidePolicyForNavigationAction:decisionHandler:': regs => { f.pending = regs[4] },
    })
    f.send(f.id, 'setNavigationDelegate:', delegate)
    f.send(f.id, 'loadHTMLString:baseURL:', f.str(f === a ? '<title>A</title>' : '<title>B</title>'), 0)
    assert.equal(f.nodes()[0].title, '')
  }
  assert.equal(a.pending, b.pending)
  b.decide(b.pending, 0)
  a.decide(a.pending, 1)
  b.decide(b.pending, 1)
  a.decide(a.pending, 1)
  assert.equal(a.nodes()[0].title, 'A')
  assert.equal(a.value(a.id).history.length, 1)
  assert.equal(b.value(b.id).history.length, 0)
  assert.equal(b.value(b.id).lastDecision, 0)
  assert.equal(webview.webViewImport(a.g, '_unknown_symbol'), false)
})

test('synchronous policy returns before callbacks and stopLoading within didStart prevents commit', () => {
  const { view, send, delegate, decide, str, value } = fixture()
  const id = view(), events = []
  const d = delegate({
    'webView:decidePolicyForNavigationAction:decisionHandler:': regs => {
      events.push('policy')
      decide(regs[4], 1)
      events.push('return')
    },
    'webView:didStartProvisionalNavigation:': () => { events.push('start'); send(id, 'stopLoading') },
    'webView:didCommitNavigation:': () => events.push('commit'),
    'webView:didFinishNavigation:': () => events.push('finish'),
    'webView:didFailNavigation:withError:': regs => events.push(value(regs[4]).code),
  })
  send(id, 'setNavigationDelegate:', d)
  send(id, 'loadHTMLString:baseURL:', str('test'), 0)
  assert.deepEqual(events, ['policy', 'return', 'start', -999])
  assert.equal(send(id, 'isLoading'), 0)
  assert.equal(value(id).currentNavigation, 0)
})

test('manual navigation updates history in place and handles signed relative offsets', () => {
  const { g, view, value, send, nodes, url, str, message } = fixture({ webViewManualNavigation: true })
  const id = view()
  const list = send(id, 'backForwardList')
  for (const title of ['First', 'Second', 'Third']) {
    send(id, 'loadHTMLString:baseURL:', str('<title>' + title + '</title>'), url('https://unit.invalid/' + title))
    assert.equal(value(id).estimatedProgress, 0.5)
    assert.equal(webview.deliverWebViewNavigation(g, id, { type: 'finish' }), true)
  }
  const second = send(list, 'itemAtIndex:', -1)
  assert.equal(value(second).title, 'Second')
  assert.equal(send(list, 'itemAtIndex:', 0x7fffffffffffffffn), 0)
  assert.equal(send(list, 'itemAtIndex:', 0x8000000000000000n), 0)
  send(id, 'goToBackForwardListItem:', second)
  const key = nodes()[0].id
  for (const [n, expected] of [[0.4375, 0.4375], [NaN, 0.4375], [20, 1], [-1, 0]]) {
    assert.equal(webview.deliverWebViewNavigation(g, key, { type: 'progress', progress: n }), true)
    assert.equal(message(id, 'estimatedProgress').floats[0], expected)
  }
  webview.deliverWebViewNavigation(g, key, { type: 'load', title: 'Redirect', url: 'https://unit.invalid/new' })
  assert.equal(value(send(list, 'currentItem')).title, 'Redirect')
  assert.equal(value(send(list, 'currentItem')).url, 'https://unit.invalid/new')
  assert.deepEqual(value(send(list, 'backList')).map(ptr => value(ptr).title), ['First'])
  assert.deepEqual(value(send(list, 'forwardList')).map(ptr => value(ptr).title), ['Third'])
  send(id, 'reloadFromOrigin')
  assert.equal(value(id).history.length, 3)
  assert.equal(nodes()[0].title, 'Redirect')
  assert.equal(webview.deliverWebViewNavigation(g, id, { type: 'invalid' }), false)
  const circular = g.object('NSURLRequest', {})
  value(circular).url = circular
  send(id, 'loadRequest:', circular)
  assert.equal(nodes()[0].url, 'about:blank')
  assert.equal(send(id, 'canGoForward'), 0)
})

test('mounted geometry follows visible scroll and controller ancestry and resists view cycles', () => {
  const { g, view, nodes, send, message } = fixture()
  const id = view()
  const parent = view()
  message(parent, 'setFrame:', [], [7.75, -10.5, 100, 100])
  message(id, 'setFrame:', [], [3.625, 40.5, 10.75, 30])
  message(id, 'setBounds:', [], [100, 100, 10.25, 25])
  send(parent, 'addSubview:', id)
  send(id, 'addSubview:', parent)
  assert.equal(send(parent, 'superview'), 0)
  g.objects.get(parent).contentOffset = { x: 0.125, y: 12.25 }
  const root = g.object('RootController')
  g.objects.get(root).view = parent
  const tab = g.object('UITabBarController')
  Object.assign(g.objects.get(tab), { selectedIndex: 4, viewControllers: [0, root] })
  const nav = g.object('UINavigationController')
  g.objects.get(nav).viewControllers = [tab]
  g.uiKit = { window: g.object('UIWindow'), controller: nav }
  assert.equal(nodes().length, 2)
  assert.deepEqual(nodes()[0].bounds, { x: 11.25, y: 17.75, width: 10.25, height: 25 })
  g.objects.get(tab).selectedIndex = 0
  assert.deepEqual(nodes(), [])
  g.objects.get(tab).selectedIndex = 1
  const layer = g.object('CALayer')
  g.objects.get(parent).layer = layer
  g.objects.get(layer).opacity = 0
  assert.deepEqual(nodes(), [])
  g.objects.get(layer).opacity = 1
  message(id, 'setAlpha:', [], [-2])
  assert.equal(nodes().length, 1)
  message(id, 'setAlpha:', [], [NaN])
  assert.equal(nodes().length, 1)
  message(id, 'setAlpha:', [], [12])
  assert.equal(message(id, 'alpha').floats[0], 1)
  g.objects.get(root).view = 0
  g.objects.get(root).presentedViewController = tab
  assert.deepEqual(nodes(), [])
})

test('eval completions preserve null and nested values and ignore late promises', async () => {
  const completions = [], jobs = []
  const { g, view, send, str, block, value } = fixture({
    webViewEval(job) { jobs.push(job); return Promise.resolve('late') },
  })
  const id = view()
  const handler = block(regs => completions.push([regs[1], regs[2]]))
  for (const result of [null, undefined, false, { nested: [null, 'x'] }]) {
    send(id, 'evaluateJavaScript:completionHandler:', str('fixture'), handler)
    const evalId = jobs.at(-1).evalId
    assert.equal(webview.deliverEvalResult(g, evalId, result), true)
    assert.equal(webview.deliverEvalResult(g, evalId, 'duplicate'), false)
  }
  await Promise.resolve()
  assert.equal(completions.length, 4)
  assert.equal(g.objects.get(completions[0][0]).name, 'NSNull')
  assert.deepEqual(completions[1], [0, 0])
  assert.equal(value(completions[2][0]), 0)
  assert.deepEqual(value(completions[3][0]).nested, [null, 'x'])
  assert.equal(Object.getPrototypeOf(value(completions[3][0])), null)
  assert.deepEqual(webview.drainWebViewEvals(g), [])
})

test('script messages project Foundation values and detach mutable bodies before the delegate runs', () => {
  const { g, view, send, delegate, value, str, nodes } = fixture()
  const id = view()
  const controller = send(send(id, 'configuration'), 'userContentController')
  const seen = []
  const receiver = delegate({
    'userContentController:didReceiveScriptMessage:': regs => {
      assert.equal(regs[2], controller)
      const message = regs[3]
      assert.equal(send(message, 'webView'), id)
      assert.equal(value(send(message, 'name')), 'fixture')
      const body = send(message, 'body')
      seen.push([g.objects.get(body)?.name, value(body)])
    },
  })
  send(controller, 'addScriptMessageHandler:name:', receiver, str('fixture'))
  const list = [1, false, null]
  const record = { ['__proto__']: { flag: true }, list }
  const key = nodes()[0].id
  for (const body of [undefined, null, true, false, 3.5, 'text', list, record]) {
    assert.equal(webview.deliverWebViewMessage(g, key, 'fixture', body), true)
  }
  record.__proto__.flag = false
  list.length = 0
  assert.deepEqual(seen.slice(0, 7), [
    [undefined, undefined], ['NSNull', null], ['NSNumber', 1], ['NSNumber', 0],
    ['NSNumber', 3.5], ['NSString', 'text'], ['NSArray', [1, false, null]],
  ])
  const [name, dictionary] = seen[7]
  assert.equal(name, 'NSDictionary')
  assert.equal(Object.getPrototypeOf(dictionary), null)
  assert.equal(dictionary.__proto__.flag, true)
  assert.deepEqual(dictionary.list, [1, false, null])
  send(controller, 'removeAllScriptMessageHandlers')
  assert.equal(webview.deliverWebViewMessage(g, key, 'fixture', 'removed'), false)
})

const ui = runInNewContext(buildSync({
  entryPoints: ['web/ios-webview.ts'], write: false, bundle: true, format: 'iife', globalName: 'host',
}).outputFiles[0].text + ';host', { URL, TextEncoder, TextDecoder, crypto })

function dom() {
  const frames = new Set(), messages = [], events = [], results = [], listeners = new Set()
  const targetWindow = {
    addEventListener(_name, listener) { listeners.add(listener) },
    removeEventListener(_name, listener) { listeners.delete(listener) },
  }
  const targetDocument = {
    createElement() {
      let srcdoc = '', src = ''
      return {
        style: {}, attributes: {}, writes: 0,
        setAttribute(k, v) { this.attributes[k] = v },
        removeAttribute(k) { if (k === 'srcdoc') srcdoc = ''; if (k === 'src') src = '' },
        remove() { frames.delete(this) },
        get srcdoc() { return srcdoc },
        set srcdoc(html) { this.writes++; srcdoc = html },
        get src() { return src },
        set src(url) { this.writes++; src = url },
        contentWindow: { posted: [], postMessage(data) { this.posted.push(data) } },
      }
    },
  }
  const host = new ui.IOSWebViewHost({
    mount: { appendChild(frame) { frames.add(frame) } }, targetWindow, targetDocument,
    onScriptMessage: (...args) => messages.push(args),
    onNavigation: (...args) => events.push(args),
    onEvalResult: (...args) => results.push(args),
  })
  const submit = (data, source) => { for (const listener of listeners) listener({ data, source }) }
  const display = { width: 320, height: 640 }
  const node = { kind: 'webview', id: 3, bounds: { x: 5, y: -5, width: 90, height: 25 }, url: null, html: 'local' }
  return { host, frames, messages, events, results, listeners, submit, display, node }
}

test('large documents, scripts and handlers stay out of the 64 KiB span arena and retain injection order', () => {
  const payload = '🌐'.repeat(40000)
  const source = 'const html = "</script><button>";' + payload
  const options = {
    webViewId: 7, nonce: 'x</script>', handlers: ['bridge</script>', payload],
    baseURL: 'https://unit.invalid/path?x=1&y=2',
    userScripts: [{ source: 'END', injectionTime: 1 }, { source, injectionTime: 0 }],
  }
  const doc = ui.injectWebViewBridge('<HTML lang="en"><BODY>' + payload + '</BODY></HTML>', options)
  assert.ok(doc.startsWith('<HTML lang="en"><head><base href="https://unit.invalid/path?x=1&amp;y=2">'))
  assert.equal(doc.match(/<\/script>/gi).length, 3)
  assert.ok(doc.includes('const html = "<\\/script><button>";' + payload))
  assert.ok(doc.endsWith('<BODY>' + payload + '<script>END</script></BODY></HTML>'))
  const existing = ui.injectWebViewBridge('<head><BASE href="https://unit.invalid/"></head>', options)
  assert.equal(existing.match(/<base /gi).length, 1)
  const reject = ui.injectWebViewBridge('body', { ...options, baseURL: 'file:///guest/' })
  assert.doesNotMatch(reject, /<base /i)
})

test('frame diffing avoids reloads, drops malformed descriptors and rejects non-web schemes', () => {
  const { host, frames, node, display } = dom()
  host.sync([node], display)
  const frame = host.getIframe(node.id)
  assert.equal(frame.attributes.sandbox, 'allow-scripts allow-forms')
  assert.equal(frame.attributes.referrerpolicy, 'no-referrer')
  host.sync([{ ...node, bounds: { ...node.bounds, x: 3.25, y: NaN } }], { width: 320, height: 0 })
  assert.equal(frame.style.left, '1.015625%')
  assert.equal(frame.style.top, '0%')
  assert.equal(frame.style.height, '0%')
  assert.equal(frame.writes, 1)
  for (const url of ['javascript:fixture', 'file:///fixture', 'data:text/plain,fixture', 'custom://route', 'bad', '']) {
    host.sync([{ ...node, html: null, url }], display)
    assert.equal(frame.src, 'about:blank')
    assert.equal(frame.srcdoc, '')
  }
  host.sync([{ ...node, html: null, url: '  https://UNIT.invalid:443/path  ' }], display)
  assert.equal(frame.src, 'https://unit.invalid/path')
  host.sync([node], display)
  assert.equal(frame.src, '')
  assert.match(frame.srcdoc, /messageHandlers/)
  host.sync([{ ...node, html: undefined, url: 'https://unit.invalid/' }], display)
  assert.equal(frames.size, 0)
  assert.equal(frame.src, '')
  host.dispose()
})

test('frame channel validates typed markers, nonce, source and names, then rejects stale events after removal', () => {
  const { host, node, display, submit, messages, events, results, listeners } = dom()
  const local = { ...node, handlers: ['bridge'] }
  host.sync([local], display)
  const frame = host.getIframe(node.id)
  const win = frame.contentWindow
  const nonce = frame.srcdoc.match(/NONCE="([0-9a-f]+)"/)[1]
  const data = { __webSimWebView: true, webViewId: node.id, kind: 'scriptMessage', nonce, handler: 'bridge', body: null }
  for (const patch of [
    { __webSimWebView: 1 }, { webViewId: String(node.id) }, { nonce: '' }, { kind: 'unknown' },
    { handler: 'other' }, { handler: '__proto__' }, { handler: '' }, { handler: 1 },
  ]) submit({ ...data, ...patch }, win)
  submit(data, {})
  assert.equal(messages.length, 0)
  submit(data, win)
  assert.deepEqual(messages, [[node.id, 'bridge', null]])
  submit({ ...data, kind: 'navigation', eventType: 'error' }, win)
  submit({ ...data, kind: 'navigation', eventType: 'finish', title: 'ready', url: 9 }, win)
  assert.equal(events.length, 1)
  assert.deepEqual({ ...events[0][1] }, { type: 'finish', title: 'ready' })
  assert.equal(host.evaluateJavaScript(node.id, 4, 'fixture'), true)
  assert.equal(win.posted[0].nonce, nonce)
  submit({ ...data, kind: 'evalResult', evalId: '4', value: 'wrong' }, win)
  submit({ ...data, kind: 'evalResult', evalId: 4, value: 42 }, win)
  assert.deepEqual(results, [[4, 42, undefined]])
  host.sync([], display)
  host.sync([local], display)
  submit(data, host.getIframe(node.id).contentWindow)
  assert.equal(messages.length, 1)
  host.dispose()
  host.dispose()
  assert.equal(listeners.size, 0)
  assert.equal(host.count, 0)
  assert.equal(host.evaluateJavaScript(node.id, 4, 'fixture'), false)
})
