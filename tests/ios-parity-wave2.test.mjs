import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { compileUIKit } from '../scripts/build-uikit.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { applyView, viewCall, viewValue, views } from '../runtime/ios/views-wasm.mjs'
import {
  buildAsyncJavaScript,
  deliverEvalResult,
  drainWebViewEvals,
  emitWebViewNodes,
} from '../runtime/ios/webview.mjs'
import { getHostPasteboardText, setHostPasteboardText } from '../runtime/ios/clipboard.mjs'
import { getEnvironment, getMotion, setEnvironment, setMotion } from '../runtime/ios/iosservices.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const compiler = ['clang', 'ld64.lld'].every(c => spawnSync(c, ['--version']).status === 0)
const uc = await MUnicorn()
const oil = await loadOil(await readFile(new URL('../public/ios.wasm', import.meta.url)))

const webBundle = runInNewContext(buildSync({
  stdin: {
    contents: `
      export * from './web/ios-webview.ts'
      export { IOSGestures } from './web/ios-gestures.ts'
      export { iosScene } from './web/ios-scene.ts'
      export { ios } from './web/ios.ts'
    `,
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  bundle: true,
  format: 'iife',
  globalName: 'wave2',
  write: false,
}).outputFiles[0].text + ';wave2', {
  URL, TextEncoder, TextDecoder, crypto, setTimeout, clearTimeout,
  performance: globalThis.performance ?? { now: () => Date.now() },
})

const { IOSWebViewHost, IOSGestures, iosScene } = webBundle

// ---------------------------------------------------------------------------
// Deliverable 1: WKWebView.callAsyncJavaScript & Offscreen WebView Execution
// ---------------------------------------------------------------------------

test('Swift WKWebView.callAsyncJavaScript extracts Dictionary<String, Any>, executes async JS, and resumes Swift Task with Any? or NSError', async t => {
  // 0x200: async resume landing: store x0, x20, x21 into [x22+16..32], then ret
  const g = new Views(uc, arm64Fixture(put => {
    put(0x200,
      0xf9000ac0, // str x0, [x22, #16]
      0xf9000ed4, // str x20, [x22, #24]
      0xf90012d5, // str x21, [x22, #32]
      0xd65f03c0, // ret
    )
  }), { oil })
  t.after(() => g.close())

  const encoder = new TextEncoder()
  const bundleMap = new Map([
    ['mermaid.min.js', encoder.encode('window.mermaid = { render: async (id, code) => ({ svg: "<svg id=\\"" + id + "\\">" + code + "</svg>" }) };')],
  ])
  g.bundleResources = {
    contains: key => bundleMap.has(key),
    read: key => bundleMap.get(key),
  }

  const cls = name => g.symbol('_OBJC_CLASS_$_' + name)
  const send = (obj, sel, ...args) => Number(g.call(g.symbol('_objc_msgSend'), [obj, g.cstring(sel), ...args])[0])

  // WKContentWorld.pageWorld / defaultClientWorld / worldWithName:
  const pageWorld = send(cls('WKContentWorld'), 'pageWorld')
  assert.ok(pageWorld > 0)
  assert.equal(g.objects.get(send(pageWorld, 'name'))?.value, 'page')
  const clientWorld = send(cls('WKContentWorld'), 'defaultClientWorld')
  assert.equal(g.objects.get(send(clientWorld, 'name'))?.value, 'defaultClient')
  const namedWorld = send(cls('WKContentWorld'), 'worldWithName:', g.object('NSString', 'mermaid'))
  assert.equal(g.objects.get(send(namedWorld, 'name'))?.value, 'mermaid')

  // Offscreen WKWebView created without adding to any superview and with zero frame
  const wk = send(cls('WKWebView'), 'new')
  send(wk, 'loadHTMLString:baseURL:', g.object('NSString', '<html><head><script src="mermaid.min.js"></script></head><body></body></html>'), g.object('NSURL', 'file:///app/'))

  const emitted = emitWebViewNodes(g)
  assert.equal(emitted.length, 1)
  assert.equal(emitted[0].offscreen, true)
  assert.deepEqual(emitted[0].bounds, { x: 0, y: 0, width: 800, height: 600 })
  assert.ok(emitted[0].html.includes('window.mermaid = { render:'))

  // Default argument generators for callAsyncJavaScript
  const callSym = '_$sSo9WKWebViewC6WebKitE19callAsyncJavaScript_9arguments2in12contentWorldypSgSS_SDySSypGSo11WKFrameInfoCSgSo09WKContentL0CtYaKF'
  assert.equal(Number(g.call(g.symbol(callSym + 'fA0_'), {})[0]), g.emptyDict)
  assert.equal(Number(g.call(g.symbol(callSym + 'fA1_'), {})[0]), 0)

  // Build Swift Dictionary<String, Any> with strings, numbers, bools, arrays, nested dict
  const argsDict = g.bridgeDictionary({
    code: 'sequenceDiagram\nA->>B: Hello',
    theme: 'dark',
    scale: 2,
    compact: true,
    tags: ['seq', 'cosmos'],
    opts: { curve: 'linear' },
  }, 'yp', 'SS')
  assert.ok(argsDict > 0)

  const body = `
    const rendered = await window.mermaid.render('m1', code);
    return { svg: rendered.svg, theme, scale, compact, count: tags.length, curve: opts.curve };
  `
  const [bodyLo, bodyHi] = g.pair(body)
  const outPtr = g.alloc(32)
  const frame = g.alloc(64)
  g.put(frame, 0, g.image.entry)
  const task = { handle: g.alloc(96), address: g.image.entry, status: 'running' }
  g.tasks.push(task)
  g.currentTask = task
  g.call(g.symbol(callSym), {
    0: outPtr, 1: bodyLo, 2: bodyHi, 3: argsDict, 4: 0, 5: pageWorld, 20: wk, 22: frame,
  })
  g.currentTask = undefined
  assert.equal(task.status, 'waiting')

  const [job] = drainWebViewEvals(g)
  assert.ok(job)
  assert.equal(job.webViewId, emitted[0].id)

  // Execute the generated async JS wrapper inside a sandboxed VM simulating the iframe
  const sandbox = { window: { mermaid: { render: async (id, code) => ({ svg: `<svg id="${id}">${code}</svg>` }) } } }
  const resolved = await runInNewContext(job.script, sandbox)
  assert.equal(resolved.svg, '<svg id="m1">sequenceDiagram\nA->>B: Hello</svg>')
  assert.equal(resolved.theme, 'dark')
  assert.equal(resolved.scale, 2)
  assert.equal(resolved.compact, true)
  assert.equal(resolved.count, 2)
  assert.equal(resolved.curve, 'linear')

  // Deliver result back -> resumes Swift Task and writes Any? (NSDictionary) into outPtr
  assert.equal(deliverEvalResult(g, job.evalId, resolved, null), true)
  assert.equal(task.status, 'complete')
  assert.equal(g.ptr(frame + 16), outPtr)
  assert.equal(g.ptr(frame + 24), 0) // x20 error == 0

  const dictObjPtr = g.ptr(outPtr)
  const dictRec = g.objects.get(dictObjPtr)
  assert.equal(dictRec.name, 'NSDictionary')
  assert.equal(dictRec.value.svg, '<svg id="m1">sequenceDiagram\nA->>B: Hello</svg>')
  assert.equal(dictRec.value.scale, 2)

  // Also test JS rejection -> resumes Swift Task with WKErrorDomain NSError in x20
  const errOut = g.alloc(32)
  const errFrame = g.alloc(64)
  g.put(errFrame, 0, g.image.entry)
  const errTask = { handle: g.alloc(96), address: g.image.entry, status: 'running' }
  g.tasks.push(errTask)
  g.currentTask = errTask
  const [eLo, eHi] = g.pair('throw new Error("Mermaid syntax error")')
  g.call(g.symbol(callSym), {
    0: errOut, 1: eLo, 2: eHi, 3: g.emptyDict, 4: 0, 5: pageWorld, 20: wk, 22: errFrame,
  })
  g.currentTask = undefined
  assert.equal(errTask.status, 'waiting')
  const [errJob] = drainWebViewEvals(g)
  assert.equal(deliverEvalResult(g, errJob.evalId, undefined, 'Mermaid syntax error'), true)
  assert.equal(errTask.status, 'complete')
  const errPtr = g.ptr(errFrame + 24)
  assert.ok(errPtr > 0)
  assert.equal(g.objects.get(errPtr)?.name, 'NSError')
  assert.equal(g.objects.get(errPtr)?.value?.domain, 'WKErrorDomain')
  assert.equal(g.objects.get(errPtr)?.value?.localizedDescription, 'Mermaid syntax error')
  assert.equal(g.ptr(errOut + 24), 0) // nil Any?
})

test('ObjC callAsyncJavaScript:arguments:inFrame:inContentWorld:completionHandler: bridges NSDictionary args and return values', async t => {
  // 0x200: block imp: record x1 (result) and x2 (error) at [x0+32] and [x0+40], ret
  const g = new Views(uc, arm64Fixture(put => {
    put(0x200,
      0xf9001001, // str x1, [x0, #32]
      0xf9001402, // str x2, [x0, #40]
      0xd65f03c0, // ret
    )
  }), { oil })
  t.after(() => g.close())

  const cls = name => g.symbol('_OBJC_CLASS_$_' + name)
  const send = (obj, sel, ...args) => Number(g.call(g.symbol('_objc_msgSend'), [obj, g.cstring(sel), ...args])[0])

  const wk = send(cls('WKWebView'), 'new')
  const world = send(cls('WKContentWorld'), 'pageWorld')
  const block = g.alloc(48), desc = g.alloc(16)
  g.put(desc, 0, 48)
  g.put(block, g.symbol('__NSConcreteGlobalBlock'), 0, g.image.entry, desc, 0, 0)

  const nsArgs = g.object('NSDictionary', {
    title: g.object('NSString', 'Flow'),
    nums: g.object('NSArray', [g.object('NSNumber', 3), g.object('NSNumber', 4)]),
    enabled: g.object('NSNumber', true),
    nested: g.object('NSDictionary', { ok: g.object('NSString', 'yes') }),
  })
  send(
    wk,
    'callAsyncJavaScript:arguments:inFrame:inContentWorld:completionHandler:',
    g.object('NSString', 'return { label: title, sum: nums[0] + nums[1], enabled, ok: nested.ok };'),
    nsArgs,
    0,
    world,
    block,
  )

  // Pending eval alone makes an offscreen WKWebView emit with offscreen: true
  const nodes = emitWebViewNodes(g)
  assert.equal(nodes.length, 1)
  assert.equal(nodes[0].offscreen, true)

  const [job] = drainWebViewEvals(g)
  const val = await runInNewContext(job.script, { window: {} })
  assert.deepEqual({ ...val }, { label: 'Flow', sum: 7, enabled: true, ok: 'yes' })

  assert.equal(deliverEvalResult(g, job.evalId, val, null), true)
  const resPtr = g.ptr(block + 32)
  const errPtr = g.ptr(block + 40)
  assert.equal(errPtr, 0)
  assert.equal(g.objects.get(resPtr)?.name, 'NSDictionary')
  assert.equal(g.objects.get(resPtr)?.value?.sum, 7)
  assert.equal(g.objects.get(resPtr)?.value?.ok, 'yes')
})

test('IOSWebViewHost mounts offscreen iframes hidden at -9999px (800x600) and queues evals until iframe load', () => {
  const mounted = [], listeners = new Set(), evalResults = []
  const targetWindow = {
    addEventListener: (_n, fn) => listeners.add(fn),
    removeEventListener: (_n, fn) => listeners.delete(fn),
  }
  const targetDocument = {
    createElement() {
      const loadListeners = []
      let srcdoc = '', src = ''
      return {
        style: {},
        attributes: {},
        setAttribute(k, v) { this.attributes[k] = v },
        removeAttribute(k) { delete this.attributes[k]; if (k === 'srcdoc') srcdoc = ''; if (k === 'src') src = '' },
        addEventListener(ev, fn) { if (ev === 'load') loadListeners.push(fn) },
        fireLoad() { for (const fn of loadListeners) fn() },
        remove() { const idx = mounted.indexOf(this); if (idx >= 0) mounted.splice(idx, 1) },
        get srcdoc() { return srcdoc },
        set srcdoc(html) { srcdoc = html },
        get src() { return src },
        set src(url) { src = url },
        contentWindow: { posted: [], postMessage(data) { this.posted.push(data) } },
      }
    },
  }
  const host = new IOSWebViewHost({
    mount: { appendChild: el => mounted.push(el) },
    targetWindow,
    targetDocument,
    onEvalResult: (...args) => evalResults.push(args),
  })
  const node = {
    kind: 'webview',
    id: 42,
    offscreen: true,
    bounds: { x: 0, y: 0, width: 800, height: 600 },
    url: 'file:///app/',
    html: '<html><body>Mermaid</body></html>',
  }
  host.sync([node], { width: 393, height: 852 })
  const iframe = host.getIframe(42)
  assert.ok(iframe)
  assert.equal(iframe.style.position, 'fixed')
  assert.equal(iframe.style.left, '-9999px')
  assert.equal(iframe.style.width, '800px')
  assert.equal(iframe.style.height, '600px')
  assert.equal(iframe.style.opacity, '0')
  assert.equal(iframe.style.pointerEvents, 'none')
  assert.equal(iframe.style.visibility, 'visible')
  assert.equal(iframe.attributes.sandbox, 'allow-scripts allow-forms')
  assert.equal(iframe.attributes['data-webview-offscreen'], 'true')

  // Eval sent before iframe load is queued rather than lost
  assert.equal(host.evaluateJavaScript(42, 101, buildAsyncJavaScript('return { svg: "<svg/>" }', {})), true)
  assert.equal(iframe.contentWindow.posted.length, 0)

  // Once iframe loads, queued eval flushes immediately
  iframe.fireLoad()
  assert.equal(iframe.contentWindow.posted.length, 1)
  assert.equal(iframe.contentWindow.posted[0].evalId, 101)
  host.dispose()
})

// ---------------------------------------------------------------------------
// Deliverable 2: UIKit Auto Layout Linear Constraint Solver
// ---------------------------------------------------------------------------

test('real ARM64 clang Objective-C binary resolves Auto Layout anchors, safeAreaLayoutGuide, multipliers, reversed constraints, nested chains, and dynamic constants',
  { skip: !compiler }, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'web-sim-autolayout-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const source = join(dir, 'AutoLayout.m')
    await writeFile(source, `
      #import "Declarations.h"
      #define NO ((BOOL)0)
      @interface NSArray : NSObject
      + (instancetype)arrayWithObjects:(const id *)objects count:(NSUInteger)cnt;
      @end
      @interface NSLayoutAnchor : NSObject
      - (id)constraintEqualToAnchor:(NSLayoutAnchor *)anchor;
      - (id)constraintEqualToAnchor:(NSLayoutAnchor *)anchor constant:(CGFloat)c;
      - (id)constraintEqualToAnchor:(NSLayoutAnchor *)anchor multiplier:(CGFloat)m;
      - (id)constraintEqualToAnchor:(NSLayoutAnchor *)anchor multiplier:(CGFloat)m constant:(CGFloat)c;
      - (id)constraintEqualToConstant:(CGFloat)c;
      @end
      @interface UILayoutGuide : NSObject
      @property (readonly) NSLayoutAnchor *topAnchor;
      @property (readonly) NSLayoutAnchor *bottomAnchor;
      @property (readonly) NSLayoutAnchor *leadingAnchor;
      @property (readonly) NSLayoutAnchor *trailingAnchor;
      @end
      @interface NSLayoutConstraint : NSObject
      @property BOOL active;
      @property CGFloat constant;
      + (void)activateConstraints:(NSArray *)constraints;
      + (void)deactivateConstraints:(NSArray *)constraints;
      @end
      @interface UIView (AutoLayout)
      @property BOOL translatesAutoresizingMaskIntoConstraints;
      @property (readonly) UILayoutGuide *safeAreaLayoutGuide;
      @property (readonly) NSLayoutAnchor *leadingAnchor;
      @property (readonly) NSLayoutAnchor *trailingAnchor;
      @property (readonly) NSLayoutAnchor *leftAnchor;
      @property (readonly) NSLayoutAnchor *rightAnchor;
      @property (readonly) NSLayoutAnchor *topAnchor;
      @property (readonly) NSLayoutAnchor *bottomAnchor;
      @property (readonly) NSLayoutAnchor *centerXAnchor;
      @property (readonly) NSLayoutAnchor *centerYAnchor;
      @property (readonly) NSLayoutAnchor *widthAnchor;
      @property (readonly) NSLayoutAnchor *heightAnchor;
      - (void)layoutIfNeeded;
      @end

      @interface LayoutVC : UIViewController {
        UILabel *header;
        UIView *card;
        UILabel *badge;
        UIButton *footer;
        UILabel *manual;
        NSLayoutConstraint *headerHeight;
      }
      @end
      @implementation LayoutVC
      - (void)growHeader {
        headerHeight.constant = 64.0;
        [self.view layoutIfNeeded];
      }
      - (void)viewDidLoad {
        [super viewDidLoad];
        header = [[UILabel alloc] init];
        header.text = @"Header";
        header.translatesAutoresizingMaskIntoConstraints = NO;
        [self.view addSubview:header];

        card = [[UIView alloc] init];
        card.accessibilityIdentifier = @"card";
        card.backgroundColor = [UIColor colorWithRed:0.0 green:0.5 blue:1.0 alpha:1.0];
        card.translatesAutoresizingMaskIntoConstraints = NO;
        [self.view addSubview:card];

        badge = [[UILabel alloc] init];
        badge.text = @"B";
        badge.translatesAutoresizingMaskIntoConstraints = NO;
        [card addSubview:badge];

        footer = [[UIButton alloc] init];
        [footer setTitle:@"Grow" forState:UIControlStateNormal];
        footer.translatesAutoresizingMaskIntoConstraints = NO;
        [footer addTarget:self action:@selector(growHeader) forControlEvents:UIControlEventTouchUpInside];
        [self.view addSubview:footer];

        // Manual view keeps translatesAutoresizingMaskIntoConstraints = YES
        manual = [[UILabel alloc] initWithFrame:CGRectMake(10, 20, 80, 30)];
        manual.text = @"Manual";
        [self.view addSubview:manual];

        headerHeight = [header.heightAnchor constraintEqualToConstant:44.0];

        NSLayoutConstraint *c1 = [header.topAnchor constraintEqualToAnchor:self.view.safeAreaLayoutGuide.topAnchor constant:12.0];
        NSLayoutConstraint *c2 = [header.leadingAnchor constraintEqualToAnchor:self.view.leadingAnchor constant:16.0];
        NSLayoutConstraint *c3 = [header.trailingAnchor constraintEqualToAnchor:self.view.trailingAnchor constant:-16.0];

        NSLayoutConstraint *c4 = [card.topAnchor constraintEqualToAnchor:header.bottomAnchor constant:20.0];
        NSLayoutConstraint *c5 = [card.centerXAnchor constraintEqualToAnchor:self.view.centerXAnchor];
        NSLayoutConstraint *c6 = [card.widthAnchor constraintEqualToAnchor:self.view.widthAnchor multiplier:0.5];
        NSLayoutConstraint *c7 = [card.heightAnchor constraintEqualToAnchor:card.widthAnchor multiplier:0.5];

        NSLayoutConstraint *c8 = [badge.trailingAnchor constraintEqualToAnchor:card.trailingAnchor constant:-8.0];
        NSLayoutConstraint *c9 = [badge.bottomAnchor constraintEqualToAnchor:card.bottomAnchor constant:-8.0];
        NSLayoutConstraint *c10 = [badge.widthAnchor constraintEqualToConstant:24.0];
        NSLayoutConstraint *c11 = [badge.heightAnchor constraintEqualToConstant:24.0];

        // Reversed parent-to-child constraints on footer
        NSLayoutConstraint *c12 = [self.view.safeAreaLayoutGuide.bottomAnchor constraintEqualToAnchor:footer.bottomAnchor constant:16.0];
        NSLayoutConstraint *c13 = [self.view.trailingAnchor constraintEqualToAnchor:footer.trailingAnchor constant:16.0];
        NSLayoutConstraint *c14 = [footer.leadingAnchor constraintEqualToAnchor:self.view.leadingAnchor constant:16.0];
        NSLayoutConstraint *c15 = [footer.heightAnchor constraintEqualToConstant:50.0];

        id list[] = { c1, c2, c3, headerHeight, c4, c5, c6, c7, c8, c9, c10, c11, c12, c13, c14, c15 };
        NSArray *all = [NSArray arrayWithObjects:list count:16];
        [NSLayoutConstraint activateConstraints:all];
      }
      @end

      @interface Delegate : UIResponder <UIApplicationDelegate> { UIWindow *window; } @end
      @implementation Delegate
      - (void)applicationDidFinishLaunching:(UIApplication *)app {
        window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
        window.rootViewController = [[LayoutVC alloc] init];
        [window makeKeyAndVisible];
      }
      @end
      int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"Delegate"); }
    `)

    const binary = await compileUIKit(source, { debug: true })
    const display = { width: 393, height: 852, top: 59, left: 0, bottom: 34, right: 0, scale: 3 }
    const g = new Views(uc, binary, { oil, display })
    t.after(() => g.close())
    g.launch()

    const byText = label => g.tree[0].elements.find(e => e.text === label || e.children?.some(c => c.text === label))
    const header = byText('Header')
    const badge = byText('B')
    const footer = byText('Grow')
    const manual = byText('Manual')
    const card = g.tree[0].elements.find(e => e.identifier === 'card')

    assert.deepEqual(header.bounds, { x: 16, y: 71, width: 361, height: 44 })
    assert.deepEqual(card.bounds, { x: 98.25, y: 135, width: 196.5, height: 98.25 })
    assert.deepEqual(badge.bounds, { x: 262.75, y: 201.25, width: 24, height: 24 })
    assert.deepEqual(footer.bounds, { x: 16, y: 752, width: 361, height: 50 })
    assert.deepEqual(manual.bounds, { x: 10, y: 20, width: 80, height: 30 })

    // Tap footer -> mutates headerHeight.constant = 64 and calls layoutIfNeeded
    g.activate(footer.action)
    const headerAfter = g.tree[0].elements.find(e => e.text === 'Header')
    const cardAfter = g.tree[0].elements.find(e => e.identifier === 'card')
    assert.deepEqual(headerAfter.bounds, { x: 16, y: 71, width: 361, height: 64 })
    assert.deepEqual(cardAfter.bounds, { x: 98.25, y: 155, width: 196.5, height: 98.25 })
  })

test('NSLayoutConstraint constraintWithItem:attribute:relatedBy:toItem:attribute:multiplier:constant: and inequalities solve accurately', async t => {
  const g = new Views(uc, arm64Fixture(put => put(0x200, 0xd65f03c0)), {
    oil,
    display: { width: 400, height: 800, top: 40, left: 0, bottom: 20, right: 0, scale: 2 },
  })
  t.after(() => g.close())

  const cls = name => g.symbol('_OBJC_CLASS_$_' + name)
  const send = (obj, sel, ...args) => Number(g.call(g.symbol('_objc_msgSend'), [obj, g.cstring(sel), ...args])[0])
  const bits = n => new BigUint64Array(new Float64Array([n]).buffer)[0]

  const parent = g.object('UIView')
  g.objects.get(parent).frame = { x: 0, y: 0, width: 400, height: 800 }
  const child = g.object('UIView')
  g.objects.get(child).frame = { x: 0, y: 0, width: 0, height: 0 }
  send(parent, 'addSubview:', child)
  send(child, 'setTranslatesAutoresizingMaskIntoConstraints:', 0)

  // constraintWithItem:child attribute:left(1) relatedBy:equal(0) toItem:parent attribute:left(1) multiplier:1 constant:20
  const cLeft = Number(g.call(g.symbol('_objc_msgSend'), {
    0: cls('NSLayoutConstraint'),
    1: g.cstring('constraintWithItem:attribute:relatedBy:toItem:attribute:multiplier:constant:'),
    2: child, 3: 1, 4: 0, 5: parent, 6: 1,
    D0: bits(1), D1: bits(20),
  })[0])
  const cTop = Number(g.call(g.symbol('_objc_msgSend'), {
    0: cls('NSLayoutConstraint'),
    1: g.cstring('constraintWithItem:attribute:relatedBy:toItem:attribute:multiplier:constant:'),
    2: child, 3: 3, 4: 0, 5: parent, 6: 3,
    D0: bits(1), D1: bits(30),
  })[0])
  // width = 50, but >= 120 inequality clamps width up to 120
  const cW = Number(g.call(g.symbol('_objc_msgSend'), {
    0: cls('NSLayoutConstraint'),
    1: g.cstring('constraintWithItem:attribute:relatedBy:toItem:attribute:multiplier:constant:'),
    2: child, 3: 7, 4: 0, 5: 0, 6: 0,
    D0: bits(1), D1: bits(50),
  })[0])
  const cMinW = Number(g.call(g.symbol('_objc_msgSend'), {
    0: cls('NSLayoutConstraint'),
    1: g.cstring('constraintWithItem:attribute:relatedBy:toItem:attribute:multiplier:constant:'),
    2: child, 3: 7, 4: 1, 5: 0, 6: 0,
    D0: bits(1), D1: bits(120),
  })[0])
  const cH = Number(g.call(g.symbol('_objc_msgSend'), {
    0: cls('NSLayoutConstraint'),
    1: g.cstring('constraintWithItem:attribute:relatedBy:toItem:attribute:multiplier:constant:'),
    2: child, 3: 8, 4: 0, 5: parent, 6: 8,
    D0: bits(0.25), D1: bits(10),
  })[0])

  send(cls('NSLayoutConstraint'), 'activateConstraints:', g.object('NSArray', [cLeft, cTop, cW, cMinW, cH]))
  send(parent, 'layoutIfNeeded')
  assert.deepEqual(g.objects.get(child).frame, { x: 20, y: 30, width: 120, height: 210 })

  // Deactivating cMinW allows width to return to 50
  send(cls('NSLayoutConstraint'), 'deactivateConstraints:', g.object('NSArray', [cMinW]))
  send(parent, 'layoutIfNeeded')
  assert.deepEqual(g.objects.get(child).frame, { x: 20, y: 30, width: 50, height: 210 })
})

// ---------------------------------------------------------------------------
// Deliverable 3: SwiftUI Slider Drag, Non-Bool Environment, & Cross-Layer Seams
// ---------------------------------------------------------------------------

test('SwiftUI Slider renders track bounds and supports continuous horizontal drag scrubbing in IOSGestures + Views.setSlider', async t => {
  const display = { width: 393, height: 852, left: 0, top: 59, right: 0, bottom: 34, scale: 3, px: 1179, py: 2556, radius: 44 }
  const scrubbed = []
  let repaints = 0
  const controls = []
  const paint = {
    m: display,
    controls,
    text: [],
    ctx: {
      font: '16px Inter, sans-serif', fillStyle: '#000', strokeStyle: '#000', lineWidth: 1, textAlign: 'left', globalAlpha: 1,
      save() {}, restore() {}, beginPath() {}, rect() {}, roundRect() {}, clip() {},
      moveTo() {}, lineTo() {}, stroke() {}, fill() {}, arc() {}, translate() {}, scale() {},
      measureText: s => ({ width: String(s || '').length * 8 }), fillText() {},
    },
    save() {}, restore() {}, invalidate() {},
    label() {}, box() {}, line() {},
    hit(label, x, y, width, height, perform) { controls.push({ label, x, y, width, height, perform }) },
  }
  const gesture = new IOSGestures({
    controls: () => controls,
    scroll: () => 0,
    pan: () => {},
    repaint: () => { repaints++ },
    activate: () => assert.fail('slider drag should scrub instead of firing tap activate'),
    refresh: () => {},
    back: () => {},
    scrubSlider: (id, ratio, phase) => scrubbed.push({ id, ratio: Math.round(ratio * 1000) / 1000, phase }),
  })
  const scene = {
    tree: [{
      type: 'SettingsView',
      elements: [{ kind: 'slider', action: 9, text: 'Volume', value: 25, min: 0, max: 100 }],
    }],
    colors: [],
  }
  const scrolls = {
    rangeChanged: false, targetSequence: 0, bounce: 0,
    position: () => 0, max: () => 0, pan: () => {}, limit: () => {}, update: () => {},
    zone: () => {}, list: () => {},
  }
  gesture.beginPaint()
  iosScene({
    paint, scene, layout: new Map(), images: {}, dark: false, repaint: () => {}, activate: () => {}, back: () => {},
    scrolls, scroll: 0, sheetOffset: 0, sheetProgress: 1, alertProgress: 1,
    row: node => gesture.rows.set(controls.at(-1), node),
  })

  const sliderHit = controls.find(c => c.label === 'Volume')
  assert.ok(sliderHit, 'slider hit target should be emitted')
  const sliderRow = gesture.rows.get(sliderHit)
  assert.equal(sliderRow?.kind, 'slider')
  assert.ok(sliderRow?.bounds?.width > 0)

  const midY = sliderHit.y + sliderHit.height / 2
  const trackLeft = sliderRow.bounds.x
  const trackWidth = sliderRow.bounds.width
  gesture.touch('down', { x: trackLeft + trackWidth * 0.2, y: midY })
  gesture.touch('move', { x: trackLeft + trackWidth * 0.5, y: midY })
  // Live scene update during drag must NOT cancel active slider scrubbing
  gesture.frame({
    tree: [{ type: 'SettingsView', elements: [{ kind: 'slider', action: 9, text: 'Volume', value: 50, min: 0, max: 100 }] }],
    colors: [],
  }, scene)
  gesture.touch('move', { x: trackLeft + trackWidth * 0.85, y: midY })
  gesture.touch('up', { x: trackLeft + trackWidth * 0.9, y: midY })

  assert.equal(scrubbed.length, 4)
  assert.equal(scrubbed[0].phase, 'start')
  assert.equal(scrubbed[1].phase, 'move')
  assert.equal(scrubbed[2].phase, 'move')
  assert.equal(scrubbed[3].phase, 'end')
  assert.ok(scrubbed[0].ratio < scrubbed[1].ratio)
  assert.ok(scrubbed[1].ratio < scrubbed[2].ratio)
  assert.ok(scrubbed[2].ratio < scrubbed[3].ratio)
  assert.ok(repaints >= 4)

  // Verify Views.setSlider maps [0..1] ratio into SwiftUI slider binding value
  const g = new Views(uc, arm64Fixture(put => put(0x200, 0xd65f03c0)), { oil })
  t.after(() => g.close())
  const calls = []
  g.actions.set(9, { slider: true, min: 10, max: 110 })
  g.input = (id, text) => { calls.push({ id, text }); return true }
  assert.equal(g.setSlider(9, 0.5), true)
  assert.deepEqual(calls, [{ id: 9, text: '60' }])
})

test('oil/views/environment.oil propagates String, Int, Double, ColorScheme, and DynamicTypeSize down the view tree', async t => {
  const g = new Views(uc, arm64Fixture(put => put(0x200, 0xd65f03c0)), {
    oil,
    dark: false,
    fontScale: 1.5,
  })
  t.after(() => g.close())

  // dynamicTypeSize getter maps fontScale accurately
  const dtOut = g.alloc(8)
  g.reg(8, dtOut)
  assert.equal(applyView(g, '_$s7SwiftUI17EnvironmentValuesV15dynamicTypeSizeAA07DynamicdE0Ovg'), true)
  assert.equal(g.byte(dtOut), 7) // accessibility1 for 1.5x

  g.options.fontScale = 0.85
  g.reg(8, dtOut)
  assert.equal(applyView(g, '_$s7SwiftUI17EnvironmentValuesV15dynamicTypeSizeAA07DynamicdE0Ovg'), true)
  assert.equal(g.byte(dtOut), 1) // small for 0.85x

  // field_kind recognizes non-Bool Environment types
  assert.equal(views.field_kind('[Environment]ySbG'), 2)
  assert.equal(views.field_kind('[Environment]y[CGFloat]G'), 3)
  assert.equal(views.field_kind('[Environment]ySiG'), 6)
  assert.equal(views.field_kind('[Environment]ySdG'), 7)
  assert.equal(views.field_kind('[Environment]ySSG'), 8)
  assert.equal(views.field_kind('[Environment]y[ColorScheme]G'), 9)
  assert.equal(views.field_kind('[Environment]y[DynamicTypeSize]G'), 10)

  // environment_layout records spelling for String, Int, ColorScheme, DynamicTypeSize modifiers
  const registerLayout = (key, size) => {
    const meta = g.frameworkType(key, 0, size)
    g.put32(meta + 36, 16)
    viewCall({ guest: g }, views.environment_layout, meta, key, true)
    return g.typesByAddress.get(meta).environmentSlot
  }
  assert.equal(registerLayout('[ModifiedContent]y[Child]y[_EnvironmentKeyWritingModifier]ySSGG', 40)?.spelling, 'SS')
  assert.equal(registerLayout('[ModifiedContent]y[Child]y[_EnvironmentKeyWritingModifier]ySiGG', 32)?.spelling, 'Si')
  assert.equal(registerLayout('[ModifiedContent]y[Child]y[_EnvironmentKeyWritingModifier]ySdGG', 32)?.spelling, 'Sd')
  assert.equal(registerLayout('[ModifiedContent]y[Child]y[_EnvironmentKeyWritingModifier]y[ColorScheme]GG', 32)?.spelling, '[ColorScheme]')
  assert.equal(registerLayout('[ModifiedContent]y[Child]y[_EnvironmentKeyWritingModifier]y[DynamicTypeSize]GG', 32)?.spelling, '[DynamicTypeSize]')

  // Propagate String, Int, ColorScheme, and DynamicTypeSize from parent -> child -> grandchild via environment_write + inject_typed_environment
  const registerKey = (spelling, id, fallback) => {
    const path = g.alloc(32)
    const desc = g.alloc(32)
    g.put(path + 16, desc)
    g.keypaths.set(desc, path)
    g.scalarKeys ??= new Map()
    g.scalarKeys.set(path, { spelling, id, fallback })
    return path
  }
  const strKeyPath = registerKey('SS', 'customTitle', 'Default')
  const intKeyPath = registerKey('Si', 'retryLimit', 3n)
  const csKeyPath = registerKey('[ColorScheme]', 'colorScheme', 0)
  const dtKeyPath = registerKey('[DynamicTypeSize]', 'dynamicTypeSize', 3)

  const parentView = { value: g.alloc(32) }
  const childView = { value: g.alloc(32), parent: 0 }
  const grandChildVal = g.alloc(128)
  const grandChildView = { value: grandChildVal, parent: 1 }
  g.views = [parentView, childView, grandChildView]

  // Write String, Int, ColorScheme(.dark=1), DynamicTypeSize(.xxLarge=5) onto parentView using environment_write
  const strBuf = g.alloc(32)
  g.put(strBuf, strKeyPath, ...g.pair('Cosmos Workspace'))
  viewCall({ guest: g, target: parentView, slot: { offset: 0, spelling: 'SS' } }, views.environment_write, strBuf)

  const intBuf = g.alloc(16)
  g.put(intBuf, intKeyPath, 42n)
  viewCall({ guest: g, target: parentView, slot: { offset: 0, spelling: 'Si' } }, views.environment_write, intBuf)

  const csBuf = g.alloc(16)
  g.put(csBuf, csKeyPath, 1n)
  viewCall({ guest: g, target: parentView, slot: { offset: 0, spelling: '[ColorScheme]' } }, views.environment_write, csBuf)

  const dtBuf = g.alloc(16)
  g.put(dtBuf, dtKeyPath, 5n)
  viewCall({ guest: g, target: parentView, slot: { offset: 0, spelling: '[DynamicTypeSize]' } }, views.environment_write, dtBuf)

  // Grandchild fields initially store keyPath pointers at offsets 0, 32, 64, 96
  g.put(grandChildVal + 0, strKeyPath)
  g.put(grandChildVal + 32, intKeyPath)
  g.put(grandChildVal + 64, csKeyPath)
  g.put(grandChildVal + 96, dtKeyPath)

  assert.equal(viewCall({ guest: g, item: grandChildView }, views.inject_typed_environment, 0, grandChildVal + 0, 8), true)
  assert.equal(viewCall({ guest: g, item: grandChildView }, views.inject_typed_environment, 32, grandChildVal + 32, 6), true)
  assert.equal(viewCall({ guest: g, item: grandChildView }, views.inject_typed_environment, 64, grandChildVal + 64, 9), true)
  assert.equal(viewCall({ guest: g, item: grandChildView }, views.inject_typed_environment, 96, grandChildVal + 96, 10), true)

  assert.equal(g.strAt(grandChildVal + 0), 'Cosmos Workspace')
  assert.equal(g.byte(grandChildVal + 16), 1)
  assert.equal(g.word(grandChildVal + 32), 42n)
  assert.equal(g.byte(grandChildVal + 40), 1)
  assert.equal(g.word(grandChildVal + 64), 1n) // ColorScheme.dark
  assert.equal(g.byte(grandChildVal + 79), 1)
  assert.equal(g.word(grandChildVal + 96), 5n) // DynamicTypeSize.xxLarge
  assert.equal(g.byte(grandChildVal + 111), 1)
})

test('Views delivers inbound openURL (SwiftUI onOpenURL + UIKit delegate), shake events, environment/motion, and clipboard', async t => {
  // 0x200: onOpenURL closure: reads NSURL ptr from [x0] and stores at [x20], ret
  // 0x220: UIKit application:openURL:options: stores x3 (url) at [x0+16], returns 1
  // 0x240: UIKit motionEnded:withEvent: stores x2 (subtype) at [x0+24], ret
  const g = new Views(uc, arm64Fixture(put => {
    put(0x200,
      0xf9400009, // ldr x9, [x0]
      0xf9000289, // str x9, [x20]
      0xd65f03c0, // ret
    )
    put(0x220,
      0xf9000803, // str x3, [x0, #16]
      0xd2800020, // mov x0, #1
      0xd65f03c0, // ret
    )
    put(0x240,
      0xf9000c02, // str x2, [x0, #24]
      0xd65f03c0, // ret
    )
  }), { oil })
  t.after(() => g.close())

  // 1. SwiftUI onOpenURL(perform:)
  const captureBuf = g.alloc(16)
  g.modifiers = [{
    name: '_$s7SwiftUI4ViewPAAE9onOpenURL7performQry10Foundation0F0Vc_tF',
    openURLFn: g.image.base + 0x200,
    openURLCtx: captureBuf,
  }]

  // 2. UIKit UIApplicationDelegate + responder
  const delegateCls = g.alloc(16)
  const delegateObj = g.alloc(48)
  g.objects.set(delegateObj, { name: 'AppDelegate', cls: delegateCls })
  const origMethod = g.method.bind(g)
  g.method = (cls, sel) => {
    if (cls === delegateCls && sel === 'application:openURL:options:') return { imp: g.image.base + 0x220, sel: g.cstring(sel) }
    if (cls === delegateCls && sel === 'motionEnded:withEvent:') return { imp: g.image.base + 0x240, sel: g.cstring(sel) }
    return origMethod(cls, sel)
  }
  g.uiKit = { delegate: delegateObj, app: g.sharedObject('UIApplication') }

  assert.equal(g.deliverOpenURL('cosmos://diagram/seq-1'), true)
  const swiftUrlPtr = g.ptr(captureBuf)
  const uikitUrlPtr = g.ptr(delegateObj + 16)
  assert.equal(g.objects.get(swiftUrlPtr)?.value, 'cosmos://diagram/seq-1')
  assert.equal(g.objects.get(uikitUrlPtr)?.value, 'cosmos://diagram/seq-1')

  // 3. Shake delivery
  assert.equal(g.deliverShake(), true)
  assert.equal(g.ptr(delegateObj + 24), 1) // UIEventSubtypeMotionShake == 1

  // 4. Environment, Motion, and Clipboard helpers
  setEnvironment(g, { locale: 'ja-JP', timeZone: 'Asia/Tokyo', clockMs: 1700000000000, lowPower: true })
  assert.deepEqual(getEnvironment(g), {
    locale: 'ja-JP', timeZone: 'Asia/Tokyo', clockMs: 1700000000000, nowMs: 1700000000000, lowPower: true,
  })
  setMotion(g, { ax: 0.25, ay: -0.75, az: 0.5, roll: 12, pitch: 45, yaw: -5 })
  assert.equal(getMotion(g).acceleration.x, 0.25)
  assert.equal(getMotion(g).attitude.pitch, 45)
  setHostPasteboardText(g, 'mermaid-snippet')
  assert.equal(getHostPasteboardText(g), 'mermaid-snippet')
})

test('web/ios.ts Session forwards environment/motion/shake events and implements openURL, clipboard, shake, clearData', async () => {
  const posted = []
  let activeWorker
  class MockWorker {
    onmessage = null
    onerror = null
    constructor() { activeWorker = this }
    postMessage(msg) {
      posted.push(msg)
      if (msg.type === 'start') {
        queueMicrotask(() => this.onmessage?.({
          data: {
            type: 'frame', epoch: msg.options.epoch, tree: [{ type: 'Root', elements: [] }], colors: [],
            diagnostics: { entry: 'main', guest: 'Test', translatedInstructions: 0, blocks: 0, calls: 0, views: [], services: 0, windows: [], startupMs: 1, ms: 1, bindings: 0, rebases: 0, oil: { layout: 0, hash: 0 }, phase: 'running' },
            events: [],
          },
        }))
      }
      if (msg.type === 'openURL' && msg.id != null) {
        queueMicrotask(() => this.onmessage?.({ data: { type: 'hostReply', id: msg.id, handled: true } }))
      }
      if (msg.type === 'clipboard' && msg.id != null) {
        const text = msg.action === 'set' ? msg.text : 'from-guest-pasteboard'
        queueMicrotask(() => this.onmessage?.({ data: { type: 'hostReply', id: msg.id, text } }))
      }
      if (msg.type === 'clear') {
        queueMicrotask(() => this.onmessage?.({
          data: {
            type: 'frame', epoch: msg.epoch, tree: [{ type: 'Root', elements: [] }], colors: [],
            diagnostics: { entry: 'main', guest: 'Test', translatedInstructions: 0, blocks: 0, calls: 0, views: [], services: 0, windows: [], startupMs: 1, ms: 1, bindings: 0, rebases: 0, oil: { layout: 0, hash: 0 }, phase: 'running' },
            events: [],
          },
        }))
      }
    }
    terminate() {}
  }
  const makeEl = () => ({
    style: {},
    setAttribute() {},
    removeAttribute() {},
    append() {},
    appendChild() {},
    replaceChildren() {},
    remove() {},
    addEventListener() {},
    removeEventListener() {},
    focus() {},
    blur() {},
    getContext: () => ({
      setTransform() {}, clearRect() {}, save() {}, restore() {}, beginPath() {}, rect() {},
      roundRect() {}, clip() {}, fill() {}, stroke() {}, moveTo() {}, lineTo() {}, arc() {},
      fillText() {}, measureText: () => ({ width: 8 }), drawImage() {},
    }),
    width: 393, height: 852, value: '', autocomplete: '',
  })
  const fakeProgram = new Uint8Array([1, 2, 3, 4])
  const hashBuf = await crypto.subtle.digest('SHA-256', fakeProgram)
  const programHash = Array.from(new Uint8Array(hashBuf), b => b.toString(16).padStart(2, '0')).join('')
  const sandbox = {
    URL, TextEncoder, TextDecoder, crypto, Worker: MockWorker,
    sessionStorage: { getItem: () => null, setItem() {} },
    document: { createElement: makeEl, hidden: false, addEventListener() {}, removeEventListener() {} },
    window: { setTimeout, clearTimeout, setInterval, clearInterval, matchMedia: () => ({ matches: true }) },
    setTimeout, clearTimeout, setInterval, clearInterval,
    requestAnimationFrame: cb => setTimeout(cb, 0),
    cancelAnimationFrame: id => clearTimeout(id),
    fetch: async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => fakeProgram.slice().buffer,
      json: async () => ({}),
    }),
    performance: globalThis.performance ?? { now: () => Date.now() },
  }
  const iosBundle = runInNewContext(buildSync({
    entryPoints: ['web/ios.ts'], bundle: true, format: 'iife', globalName: 'iosMod', write: false,
  }).outputFiles[0].text + ';iosMod', sandbox)

  let resolveReady, rejectReady
  const readyPromise = new Promise((res, rej) => { resolveReady = res; rejectReady = rej })
  const session = iosBundle.ios({
    app: { id: 'cosmos', version: '1.0', title: 'Cosmos', bundle: 'app.cosmos', source: '', engine: 'ios', targets: ['ios'], hashes: { program: programHash } },
    mount: makeEl(),
    device: { id: 'iphone-18-pro', os: 'ios' },
    display: { px: 1179, py: 2556, width: 393, height: 852, left: 0, top: 59, right: 0, bottom: 34, scale: 3, radius: 44, pad: false, landscape: false, open: false, rotated: false },
    muted: false, dark: false,
    ready: () => resolveReady(), frame() {}, source() {}, error: msg => rejectReady(new Error(msg)), notice() {}, home() {}, request() {}, post() {}, log() {},
  })

  try {
    await readyPromise
    session.event('configuration', JSON.stringify({
      dark: false, permissions: {}, locale: 'fr-FR', timeZone: 'Europe/Paris', clockMs: 1710000000000, lowPower: true,
    }))
    session.event('motion', JSON.stringify({ ax: 0, ay: -1, az: 0, gx: 0, gy: 0, gz: 0, roll: 0, pitch: 90, yaw: 0, preset: 'portrait' }))
    session.event('device.shake', JSON.stringify({ source: 'ui' }))
    session.shake()

    assert.equal(await session.openURL('cosmos://open/123'), true)
    assert.equal(await session.clipboard('set', 'copied-value'), undefined)
    assert.equal(await session.clipboard('get'), 'from-guest-pasteboard')
    await session.clearData()

    assert.ok(posted.some(m => m.type === 'environment' && m.environment.locale === 'fr-FR' && m.environment.timeZone === 'Europe/Paris' && m.environment.lowPower === true))
    assert.ok(posted.some(m => m.type === 'motion' && m.motion.preset === 'portrait'))
    assert.equal(posted.filter(m => m.type === 'shake').length, 2)
    assert.ok(posted.some(m => m.type === 'openURL' && m.url === 'cosmos://open/123'))
    assert.ok(posted.some(m => m.type === 'clipboard' && m.action === 'set' && m.text === 'copied-value'))
    assert.ok(posted.some(m => m.type === 'clipboard' && m.action === 'get'))
    assert.ok(posted.some(m => m.type === 'clear'))
    assert.ok(activeWorker)
  } finally {
    session.dispose()
  }
})
