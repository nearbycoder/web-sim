import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadOil } from '../runtime/ios/oil.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { drainWebViewEvals, emitWebViewNodes } from '../runtime/ios/webview.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

// Exercise the normal Views -> UIKit -> Foundation routes. No message, symbol
// or dispatch overrides should be necessary to use either framework.
test('ARM64 WebKit and Network.framework objects survive collection in an offline guest', async () => {
  const uc = await MUnicorn()
  const oil = await loadOil(await readFile(new URL('../public/ios.wasm', import.meta.url)))
  const block = () => assert.fail('unexpected host action')
  const g = new Views(uc, arm64Fixture(write => write(0x200, 0xd65f03c0)), {
    oil, online: false, nwTransport: block, request: block, openURL: block, authenticate: block, permission: block,
  })
  const cls = name => g.symbol('_OBJC_CLASS_$_' + name)
  const invoke = (name, ...args) => Number(g.call(g.symbol(name), args)[0])
  const send = (object, selector, ...args) => invoke('_objc_msgSend', object, g.cstring(selector), ...args)
  const str = text => g.object('NSString', text)
  const bits = n => new BigUint64Array(new Float64Array([n]).buffer)[0]
  try {
    const config = send(cls('WKWebViewConfiguration'), 'new')
    const controller = send(config, 'userContentController')
    const view = send(cls('WKWebView'), 'alloc')
    g.call(g.symbol('_objc_msgSend'), {
      0: view, 1: g.cstring('initWithFrame:configuration:'), 2: config,
      D0: bits(10.25), D1: bits(21.125), D2: bits(300), D3: bits(500),
    })
    send(view, 'loadHTMLString:baseURL:', str('<title>Local</title>'), 0)
    send(view, 'loadHTMLString:baseURL:', str('<title>Next</title>'), 0)
    send(view, 'goBack')
    send(view, 'evaluateJavaScript:completionHandler:', str('document.title'), 0)
    const monitor = invoke('_nw_path_monitor_create')
    invoke('_nw_path_monitor_start', monitor)
    const listener = invoke('_nw_listener_create', 0)
    invoke('_nw_listener_start', listener)
    assert.ok(g.collectHeap(true))
    assert.ok(controller)
    assert.equal(send(send(view, 'configuration'), 'userContentController'), controller)
    const [node] = emitWebViewNodes(g)
    assert.equal(node.title, 'Local')
    assert.deepEqual(node.bounds, { x: 10.25, y: 21.125, width: 300, height: 500 })
    assert.equal(send(view, 'canGoForward'), 1)
    send(view, 'setHidden:', 1)
    assert.deepEqual(emitWebViewNodes(g), [])
    send(view, 'setHidden:', 0)
    assert.equal(emitWebViewNodes(g)[0].id, node.id)
    const [job] = drainWebViewEvals(g)
    assert.equal(job.webViewId, node.id)
    assert.equal(job.script, 'document.title')
    assert.deepEqual(drainWebViewEvals(g), [])
    assert.equal(send(send(monitor, 'currentPath'), 'status'), 2)
    assert.equal(send(listener, 'port'), 49152)
    invoke('_nw_path_monitor_cancel', monitor)
    invoke('_nw_listener_cancel', listener)
    assert.equal(g._network.listenersByPort.size, 0)
  } finally { g.close() }
})
