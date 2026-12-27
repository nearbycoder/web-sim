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
import { deliverWebViewNavigation, emitWebViewNodes } from '../runtime/ios/webview.mjs'
import { applyView } from '../runtime/ios/views-wasm.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const compiler = ['clang', 'ld64.lld'].every(c => spawnSync(c, ['--version']).status === 0)

const webBundle = runInNewContext(buildSync({
  stdin: {
    contents: `
      export * from './web/ios-webview.ts'
      export { beginWebViewPass, collectWebViewBounds } from './web/ios-draw.ts'
      export { iosScene } from './web/ios-scene.ts'
      export { iosUIKit, sliderTarget } from './web/ios-uikit.ts'
    `,
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  bundle: true,
  format: 'iife',
  globalName: 'webSimTest',
  write: false,
}).outputFiles[0].text + ';webSimTest', {
  URL, TextEncoder, TextDecoder, crypto,
  performance: globalThis.performance ?? { now: () => Date.now() },
})

const { IOSWebViewHost, beginWebViewPass, collectWebViewBounds, iosScene, iosUIKit, sliderTarget } = webBundle

function mockPaint(display) {
  const labels = [], hits = [], boxes = [], lines = []
  const ctx = {
    font: '16px Inter, sans-serif',
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    textAlign: 'left',
    globalAlpha: 1,
    save() {}, restore() {}, beginPath() {}, rect() {}, roundRect() {}, clip() {},
    moveTo() {}, lineTo() {}, stroke() {}, fill() {}, arc() {},
    translate() {}, scale() {}, rotate() {},
    measureText: s => ({ width: String(s || '').length * 8 }),
    fillText() {},
  }
  const paint = {
    m: display,
    ctx,
    controls: [],
    text: [],
    save() {}, restore() {}, invalidate() {},
    label: (text, x, y, size, weight, color, align, width) => labels.push({ text, x, y, size, weight, color, align, width }),
    box: (x, y, width, height, radius, color) => boxes.push({ x, y, width, height, radius, color }),
    line: (x1, y1, x2, y2, color) => lines.push({ x1, y1, x2, y2, color }),
    hit: (label, x, y, width, height, perform) => hits.push({ label, x, y, width, height, perform }),
  }
  return { paint, labels, hits, boxes, lines }
}

test('SwiftUI WebPage ABI and WebView(page) wire end-to-end into oil/webview registry', async () => {
  const uc = await MUnicorn()
  const oil = await loadOil(await readFile(new URL('../public/ios.wasm', import.meta.url)))
  const g = new Views(uc, arm64Fixture(write => write(0x200, 0xd65f03c0)), { oil })
  try {
    g.page = { type: 'ContentView', elements: [] }
    g.tree = [g.page]

    // WebPage.init(configuration:)
    assert.equal(applyView(g, '_$s6WebKit0A4PageC13configurationA2C13ConfigurationV_tcfC'), true)
    const pagePtr = g.x(0)
    assert.ok(pagePtr > 0)

    // WebPage.load(html:baseURL:)
    const [lo, hi] = g.pair('<html><head><title>Cosmos Diagram</title></head><body>Hi</body></html>')
    const baseUrlObj = g.object('NSURL', 'https://example.test/docs/')
    const urlSlot = g.alloc(16)
    g.put(urlSlot, baseUrlObj)
    const outSlot = g.alloc(32)
    g.reg(0, lo)
    g.reg(1, hi)
    g.reg(2, urlSlot)
    g.reg(8, outSlot)
    g.reg(20, pagePtr)
    assert.equal(applyView(g, '_$s6WebKit0A4PageC4load4html7baseURLQrSS_10Foundation0G0VtF'), true)

    // WebPage.title
    g.reg(20, pagePtr)
    assert.equal(applyView(g, '_$s6WebKit0A4PageC5titleSSvg'), true)
    assert.equal(g.str(0), 'Cosmos Diagram')

    // WebPage.url
    const optUrlOut = g.alloc(16)
    g.reg(8, optUrlOut)
    g.reg(20, pagePtr)
    assert.equal(applyView(g, '_$s6WebKit0A4PageC3url10Foundation3URLVSgvg'), true)
    assert.equal(g.byte(optUrlOut + 8), 0)
    assert.equal(g.objects.get(g.ptr(optUrlOut))?.value, 'https://example.test/docs/')

    // WebPage.isLoading & estimatedProgress
    g.reg(20, pagePtr)
    assert.equal(applyView(g, '_$s6WebKit0A4PageC9isLoadingSbvg'), true)
    assert.equal(g.x(0), 0)
    g.reg(20, pagePtr)
    assert.equal(applyView(g, '_$s6WebKit0A4PageC17estimatedProgressSdvg'), true)
    assert.equal(g.double(0), 1)

    // WebView.init(_ page: WebPage) emits a real webview element with webViewId
    const viewOut = g.alloc(16)
    g.reg(0, pagePtr)
    g.reg(8, viewOut)
    assert.equal(applyView(g, '_$s15_WebKit_SwiftUI0A4ViewVyAC0aB00A4PageCcfC'), true)
    assert.equal(g.page.elements.length, 1)
    const el = g.page.elements[0]
    assert.equal(el.kind, 'webview')
    assert.ok(el.webViewId > 0)
    assert.equal(el.title, 'Cosmos Diagram')
    assert.equal(el.url, 'https://example.test/docs/')

    // emitWebViewNodes emits the descriptor for SwiftUI-hosted WebPage
    const nodes = emitWebViewNodes(g)
    assert.equal(nodes.length, 1)
    assert.equal(nodes[0].id, el.webViewId)
    assert.equal(nodes[0].swiftUI, true)
    assert.equal(nodes[0].title, 'Cosmos Diagram')

    // WebPage.load(_ request: URLRequest)
    const reqObj = g.object('NSURLRequest', { url: g.object('NSURL', 'https://example.test/next') })
    const reqSlot = g.alloc(16)
    g.put(reqSlot, reqObj)
    g.reg(0, reqSlot)
    g.reg(8, outSlot)
    g.reg(20, pagePtr)
    assert.equal(applyView(g, '_$s6WebKit0A4PageC4loadyQr10Foundation10URLRequestVF'), true)
    assert.equal(emitWebViewNodes(g)[0].url, 'https://example.test/next')

    // WebPage.reload(fromOrigin:)
    g.reg(0, 1)
    g.reg(8, outSlot)
    g.reg(20, pagePtr)
    assert.equal(applyView(g, '_$s6WebKit0A4PageC6reload10fromOriginQrSb_tF'), true)
    assert.equal(emitWebViewNodes(g)[0].url, 'https://example.test/next')

    // Navigation delivery updates WebPage title cleanly
    assert.equal(deliverWebViewNavigation(g, el.webViewId, { type: 'finish', title: 'Updated Title' }), true)
    g.reg(20, pagePtr)
    assert.equal(applyView(g, '_$s6WebKit0A4PageC5titleSSvg'), true)
    assert.equal(g.str(0), 'Updated Title')
  } finally { g.close() }
})

test('UIViewRepresentable returning WKWebView emits a SwiftUI webview node with webViewId, height, and isOpaque', async () => {
  const uc = await MUnicorn()
  const oil = await loadOil(await readFile(new URL('../public/ios.wasm', import.meta.url)))
  // Simple ARM64 stubs:
  // 0x200: ret (empty root body)
  // 0x240: ldr x0, [x20]; ret (makeUIView returns WKWebView pointer stored in self)
  // 0x280: ret (updateUIView no-op)
  const g = new Views(uc, arm64Fixture(put => {
    put(0x200, 0xd65f03c0)
    put(0x240, 0xf9400280, 0xd65f03c0)
    put(0x280, 0xd65f03c0)
  }), { oil })
  const cls = name => g.symbol('_OBJC_CLASS_$_' + name)
  const send = (obj, sel, ...args) => Number(g.call(g.symbol('_objc_msgSend'), [obj, g.cstring(sel), ...args])[0])
  const bits = n => new BigUint64Array(new Float64Array([n]).buffer)[0]
  try {
    const wk = send(cls('WKWebView'), 'alloc')
    g.call(g.symbol('_objc_msgSend'), {
      0: wk, 1: g.cstring('initWithFrame:configuration:'), 2: 0,
      D0: bits(0), D1: bits(0), D2: bits(0), D3: bits(280),
    })
    send(wk, 'setOpaque:', 0)
    send(wk, 'loadHTMLString:baseURL:', g.object('NSString', '<title>SVG Diagram</title><svg></svg>'), 0)

    const base = g.image.base, table = base + 0x500, desc = base + 0x510
    const meta = g.frameworkType('SVGWebView', 0, 8)
    g.typesByAddress.get(meta).desc = desc
    g.conformances.set(desc, new Map([
      ['_$s7SwiftUI4ViewMp', base + 0x580],
      ['_$s7SwiftUI19UIViewRepresentableMp', table],
    ]))
    g.tables.set(table, {
      meta,
      addr: base + 0x540,
      requirements: new Map([
        ['_$s7SwiftUI19UIViewRepresentableP04makeC07context0C4TypeQzAA0cD7ContextVyxG_tFTq', base + 0x240],
        ['_$s7SwiftUI19UIViewRepresentableP06updateC0_7contexty0C4TypeQz_AA0cD7ContextVyxGtFTq', base + 0x280],
      ]),
    })
    const rootMeta = g.frameworkType('RootHost', 0, 8)
    g.views.push({ meta: rootMeta, type: g.typeAt(rootMeta), body: base + 0x200, value: g.alloc(8) })
    g.render()
    g.advance()

    const selfSlot = g.alloc(8)
    g.put(selfSlot, wk)
    assert.equal(g.captureView(meta, selfSlot), true)
    g.render(1)

    const el = g.tree[1].elements[0]
    assert.equal(el.kind, 'webview')
    assert.ok(el.webViewId > 0)
    assert.equal(el.height, 280)
    assert.equal(el.isOpaque, false)
    assert.equal(el.title, 'SVG Diagram')

    const [node] = emitWebViewNodes(g)
    assert.equal(node.id, el.webViewId)
    assert.equal(node.swiftUI, true)
    assert.equal(node.isOpaque, false)
    assert.equal(node.title, 'SVG Diagram')
  } finally { g.close() }
})

test('WKWebView inlines local file:// bundle assets, respects isOpaque=false, and guards path traversal', async () => {
  const uc = await MUnicorn()
  const oil = await loadOil(await readFile(new URL('../public/ios.wasm', import.meta.url)))
  const encoder = new TextEncoder()
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const bundleMap = new Map([
    ['mermaid.min.js', encoder.encode('window.mermaid = { version: "11</script>" };')],
    ['styles/theme.css', encoder.encode('body { color: #123456; }')],
    ['assets/logo.png', pngBytes],
  ])
  const g = new Views(uc, arm64Fixture(write => write(0x200, 0xd65f03c0)), { oil })
  g.bundleResources = {
    contains: key => bundleMap.has(key),
    read: key => bundleMap.get(key),
  }
  const cls = name => g.symbol('_OBJC_CLASS_$_' + name)
  const invoke = (name, ...args) => Number(g.call(g.symbol(name), args)[0])
  const send = (obj, sel, ...args) => invoke('_objc_msgSend', obj, g.cstring(sel), ...args)
  const bits = n => new BigUint64Array(new Float64Array([n]).buffer)[0]
  try {
    const view = send(cls('WKWebView'), 'alloc')
    g.call(g.symbol('_objc_msgSend'), {
      0: view, 1: g.cstring('initWithFrame:configuration:'), 2: 0,
      D0: bits(0), D1: bits(0), D2: bits(320), D3: bits(240),
    })
    send(view, 'setOpaque:', 0)
    const html = `<!doctype html><html><head>
      <link rel="stylesheet" href="styles/theme.css">
      <script src="file:///app/mermaid.min.js"></script>
      <script src="../outside.js"></script>
    </head><body><img src="assets/logo.png"></body></html>`
    send(view, 'loadHTMLString:baseURL:', g.object('NSString', html), g.object('NSURL', 'file:///app/'))

    const [node] = emitWebViewNodes(g)
    assert.equal(node.isOpaque, false)
    assert.ok(node.html.includes('window.mermaid = { version: "11<\\/script>" };'))
    assert.ok(node.html.includes('<style>body { color: #123456; }</style>'))
    assert.ok(node.html.includes('data:image/png;base64,iVBORw0KGgo='))
    assert.ok(node.html.includes('<script src="../outside.js"></script>'))
  } finally { g.close() }
})

test('iosdraw lays out SwiftUI webview nodes with scroll, viewport clipping, and sheet occlusion', () => {
  const display = { width: 390, height: 844, left: 0, top: 54, right: 0, bottom: 34, px: 390, py: 844, scale: 1, radius: 0 }
  const scene = {
    colors: [],
    tree: [{
      type: 'ContentView',
      elements: [
        { kind: 'text', text: 'Diagram Header' },
        { kind: 'webview', webViewId: 42, height: 300 },
        { kind: 'text', text: 'Diagram Footer' },
      ],
    }],
  }
  const render = (scroll, extraPages = []) => {
    const { paint } = mockPaint(display)
    beginWebViewPass()
    iosScene({
      paint,
      scene: { ...scene, tree: [...scene.tree, ...extraPages] },
      images: {},
      scroll,
      dark: false,
      repaint() {},
      activate() {},
    })
    return collectWebViewBounds()
  }

  const atTop = render(0)
  assert.ok(atTop.has(42))
  const r0 = atTop.get(42)
  assert.ok(r0.width > 300)
  assert.equal(Math.round(r0.height), 300)

  const scrolled = render(80)
  const r1 = scrolled.get(42)
  assert.ok(r1)
  assert.ok(r1.y < r0.y || r1.height < r0.height)

  const offscreen = render(1200)
  assert.equal(offscreen.has(42), false)

  // Sheet on top occludes the underlay webview
  const covered = render(0, [{ type: 'ModalSheet', sheet: 1, elements: [{ kind: 'text', text: 'Sheet' }] }])
  assert.equal(covered.has(42), false)
})

test('IOSWebViewHost applies occlusion hiding, dark mode, transparent background, and commit/finish nav events without reloading', () => {
  const listeners = new Set(), navEvents = []
  const targetWindow = {
    addEventListener(_n, fn) { listeners.add(fn) },
    removeEventListener(_n, fn) { listeners.delete(fn) },
  }
  const targetDocument = {
    createElement() {
      let srcdoc = '', src = ''
      return {
        style: {}, attributes: {}, writes: 0,
        setAttribute(k, v) { this.attributes[k] = v },
        removeAttribute(k) { if (k === 'srcdoc') srcdoc = ''; if (k === 'src') src = '' },
        remove() {},
        get srcdoc() { return srcdoc },
        set srcdoc(v) { this.writes++; srcdoc = v },
        get src() { return src },
        set src(v) { this.writes++; src = v },
        contentWindow: { postMessage() {} },
      }
    },
  }
  const host = new IOSWebViewHost({
    mount: { appendChild() {} },
    targetWindow,
    targetDocument,
    onNavigation: (...args) => navEvents.push(args),
  })
  const display = { width: 390, height: 844 }
  const base = { kind: 'webview', id: 1, bounds: { x: 16, y: 100, width: 358, height: 300 }, url: null, html: '<title>Doc</title>' }

  host.sync([base], display)
  const iframe = host.getIframe(1)
  assert.equal(iframe.style.visibility, 'visible')
  assert.equal(iframe.style.pointerEvents, 'auto')
  assert.equal(iframe.style.background, '#ffffff')
  assert.equal(iframe.style.colorScheme, 'light')
  assert.equal(iframe.writes, 1)

  // Dark mode + no reload
  host.sync([{ ...base, dark: true }], display)
  assert.equal(iframe.style.background, '#1c1c1e')
  assert.equal(iframe.style.colorScheme, 'dark')
  assert.equal(iframe.writes, 1)

  // Transparent / isOpaque = false + no reload
  host.sync([{ ...base, dark: true, isOpaque: false }], display)
  assert.equal(iframe.style.background, 'transparent')
  assert.equal(iframe.writes, 1)

  // Modal occlusion hides iframe without reloading
  host.sync([{ ...base, hidden: true }], display)
  assert.equal(iframe.style.visibility, 'hidden')
  assert.equal(iframe.style.pointerEvents, 'none')
  assert.equal(iframe.attributes['aria-hidden'], 'true')
  assert.equal(iframe.writes, 1)

  // Bridge script emits both DOMContentLoaded (commit) and load (finish)
  assert.match(iframe.srcdoc, /DOMContentLoaded[\s\S]*eventType:'commit'/)
  assert.match(iframe.srcdoc, /eventType:'finish'/)
  const nonce = iframe.srcdoc.match(/NONCE="([0-9a-f]+)"/)[1]
  for (const fn of listeners) {
    fn({ data: { __webSimWebView: true, webViewId: 1, nonce, kind: 'navigation', eventType: 'commit', title: 'Doc' }, source: iframe.contentWindow })
    fn({ data: { __webSimWebView: true, webViewId: 1, nonce, kind: 'navigation', eventType: 'finish', title: 'Doc' }, source: iframe.contentWindow })
  }
  assert.deepEqual(navEvents.map(([, e]) => e.type), ['commit', 'finish'])
  host.dispose()
})

test('NSString stringWithFormat: supports full C/ObjC specifiers, flags, precision, length modifiers, and floats on ARM64',
  { skip: !compiler }, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'web-sim-fmt-test-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const source = join(dir, 'FormatTest.m')
    await writeFile(source, `
      #import "Declarations.h"
      @interface FmtVC : UIViewController @end
      @implementation FmtVC
      - (void)viewDidLoad {
        [super viewDidLoad];
        UILabel *l1 = [[UILabel alloc] initWithFrame:CGRectMake(0, 0, 300, 30)];
        l1.text = [NSString stringWithFormat:@"%.2f|%g|%.2e|%02d|%+d", 3.14159, 42.5, 1234.5, 7, 5];
        [self.view addSubview:l1];

        UILabel *l2 = [[UILabel alloc] initWithFrame:CGRectMake(0, 30, 300, 30)];
        l2.text = [NSString stringWithFormat:@"%x|%X|%#x|%o|%c|%%", 255u, 255u, 26u, 64u, 'Z'];
        [self.view addSubview:l2];

        UILabel *l3 = [[UILabel alloc] initWithFrame:CGRectMake(0, 60, 300, 30)];
        l3.text = [NSString stringWithFormat:@"%8s|%.3s|%-6@|%p", "hi", "abcdef", @"ok", (void *)0x1234];
        [self.view addSubview:l3];

        UILabel *l4 = [[UILabel alloc] initWithFrame:CGRectMake(0, 90, 300, 30)];
        long long big = -9000000000LL;
        unsigned long long ubig = 18000000000ULL;
        unsigned long sz = 4096UL;
        l4.text = [NSString stringWithFormat:@"%lld|%llu|%zd|%*d|%.*f", big, ubig, sz, 5, 9, 1, 2.75];
        [self.view addSubview:l4];
      }
      @end
      @interface Entry : UIResponder <UIApplicationDelegate> { UIWindow *window; } @end
      @implementation Entry
      - (void)applicationDidFinishLaunching:(UIApplication *)app {
        window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
        window.rootViewController = [[FmtVC alloc] init];
        [window makeKeyAndVisible];
      }
      @end
      int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"Entry"); }
    `)
    const binary = await compileUIKit(source, { debug: true })
    const oil = await loadOil(await readFile('public/ios.wasm'))
    const guest = new Views(await MUnicorn(), binary, { oil })
    t.after(() => guest.close())
    guest.launch()
    const texts = guest.tree[0].elements.map(e => e.text)
    assert.equal(texts[0], '3.14|42.5|1.23e+03|07|+5')
    assert.equal(texts[1], 'ff|FF|0x1a|100|Z|%')
    assert.equal(texts[2], '      hi|abc|ok    |0x1234')
    assert.equal(texts[3], '-9000000000|18000000000|4096|    9|2.8')
  })

test('UIKit UISegmentedControl selects exact tapped segment, UISlider scrubs value, and UITapGestureRecognizer dispatches taps',
  { skip: !compiler }, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'web-sim-controls-test-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const source = join(dir, 'Controls.m')
    await writeFile(source, `
      #import "Declarations.h"
      @interface NSArray : NSObject
      + (instancetype)arrayWithObjects:(const id *)objects count:(unsigned long)cnt;
      @end
      @interface UISegmentedControl : UIControl
      - (instancetype)initWithItems:(NSArray *)items;
      @property (nonatomic) NSInteger selectedSegmentIndex;
      @end
      @interface UISlider : UIControl
      @property (nonatomic) float value;
      @property (nonatomic) float minimumValue;
      @property (nonatomic) float maximumValue;
      @end
      @interface UIGestureRecognizer : NSObject
      - (instancetype)initWithTarget:(id)target action:(SEL)action;
      @property (nonatomic, readonly) NSInteger state;
      @property (nonatomic, readonly) UIView *view;
      @end
      @interface UITapGestureRecognizer : UIGestureRecognizer
      @end
      @interface UIView (Gestures)
      - (void)addGestureRecognizer:(UIGestureRecognizer *)gestureRecognizer;
      @end

      @interface ControlsVC : UIViewController {
        UILabel *status;
        UISegmentedControl *seg;
        UISlider *slider;
        UIView *tapBox;
        int tapCount;
      } @end
      @implementation ControlsVC
      - (void)segChanged:(UISegmentedControl *)sender {
        status.text = [NSString stringWithFormat:@"seg=%ld", (long)sender.selectedSegmentIndex];
      }
      - (void)sliderChanged:(UISlider *)sender {
        status.text = [NSString stringWithFormat:@"val=%.1f", sender.value];
      }
      - (void)boxTapped:(UITapGestureRecognizer *)gr {
        tapCount++;
        status.text = [NSString stringWithFormat:@"tap=%d state=%ld same=%d", tapCount, (long)gr.state, gr.view == tapBox ? 1 : 0];
      }
      - (void)viewDidLoad {
        [super viewDidLoad];
        status = [[UILabel alloc] initWithFrame:CGRectMake(20, 40, 300, 30)];
        status.accessibilityIdentifier = @"status";
        status.text = @"init";
        [self.view addSubview:status];

        id rawItems[3] = {@"Alpha", @"Beta", @"Gamma"};
        NSArray *items = [NSArray arrayWithObjects:rawItems count:3];
        seg = [[UISegmentedControl alloc] initWithItems:items];
        seg.frame = CGRectMake(20, 90, 300, 36);
        seg.selectedSegmentIndex = 0;
        [seg addTarget:self action:@selector(segChanged:) forControlEvents:4096];
        [self.view addSubview:seg];

        slider = [[UISlider alloc] initWithFrame:CGRectMake(20, 150, 300, 32)];
        slider.minimumValue = 10.0f;
        slider.maximumValue = 110.0f;
        slider.value = 10.0f;
        [slider addTarget:self action:@selector(sliderChanged:) forControlEvents:4096];
        [self.view addSubview:slider];

        tapBox = [[UIView alloc] initWithFrame:CGRectMake(20, 210, 200, 60)];
        tapBox.accessibilityIdentifier = @"tapBox";
        UITapGestureRecognizer *tap = [[UITapGestureRecognizer alloc] initWithTarget:self action:@selector(boxTapped:)];
        [tapBox addGestureRecognizer:tap];
        [self.view addSubview:tapBox];
      }
      @end
      @interface Entry : UIResponder <UIApplicationDelegate> { UIWindow *window; } @end
      @implementation Entry
      - (void)applicationDidFinishLaunching:(UIApplication *)app {
        window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
        window.rootViewController = [[ControlsVC alloc] init];
        [window makeKeyAndVisible];
      }
      @end
      int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"Entry"); }
    `)
    const binary = await compileUIKit(source, { debug: true })
    const oil = await loadOil(await readFile('public/ios.wasm'))
    const display = { width: 390, height: 844, left: 0, top: 0, right: 0, bottom: 0, px: 390, py: 844, scale: 1, radius: 0 }
    const guest = new Views(await MUnicorn(), binary, { oil, display })
    t.after(() => guest.close())
    guest.launch()

    const statusText = () => guest.tree[0].elements.find(e => e.identifier === 'status').text
    const paintHits = () => {
      const { paint, hits } = mockPaint(display)
      iosUIKit({ paint, scene: { tree: guest.tree, colors: [] }, dark: false, activate: id => guest.activate(id) })
      return hits
    }

    // Directly tap "Gamma" (index 2) — must jump straight from 0 to 2, NOT 1!
    let hits = paintHits()
    hits.find(h => h.label === 'Gamma').perform()
    assert.equal(statusText(), 'seg=2')
    assert.equal(guest.tree[0].elements.find(e => e.controlKind === 'segmented').selectedSegment, 2)

    // Directly tap "Alpha" (index 0)
    hits = paintHits()
    hits.find(h => h.label === 'Alpha').perform()
    assert.equal(statusText(), 'seg=0')

    // Directly tap "Beta" (index 1)
    hits = paintHits()
    hits.find(h => h.label === 'Beta').perform()
    assert.equal(statusText(), 'seg=1')

    // Interactive UISlider hit-test and value scrubbing
    const slHit = sliderTarget({ tree: guest.tree, colors: [] }, { x: 170, y: 166 })
    assert.ok(slHit && slHit.id > 0)
    assert.equal(guest.setUIKitSlider(slHit.id, 0.25), true)
    assert.equal(statusText(), 'val=35.0')
    assert.equal(guest.setUIKitSlider(slHit.id, 0.75), true)
    assert.equal(statusText(), 'val=85.0')

    // UITapGestureRecognizer tap dispatch
    hits = paintHits()
    const boxHit = hits.find(h => h.label === 'tapBox')
    assert.ok(boxHit)
    boxHit.perform()
    assert.equal(statusText(), 'tap=1 state=3 same=1')
    paintHits().find(h => h.label === 'tapBox').perform()
    assert.equal(statusText(), 'tap=2 state=3 same=1')
  })

test('UIKit UINavigationController and UITabBarController render interactive chrome for push/pop, bar buttons, and tab switching',
  { skip: !compiler }, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'web-sim-chrome-test-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const source = join(dir, 'Chrome.m')
    await writeFile(source, `
      #import "Declarations.h"
      @interface NSArray : NSObject
      + (instancetype)arrayWithObjects:(const id *)objects count:(unsigned long)cnt;
      @end
      @interface UIBarButtonItem : NSObject
      - (instancetype)initWithTitle:(NSString *)title style:(NSInteger)style target:(id)target action:(SEL)action;
      @end
      @interface UINavigationItem : NSObject
      @property (nonatomic, copy) NSString *title;
      @property (nonatomic, strong) UIBarButtonItem *leftBarButtonItem;
      @property (nonatomic, strong) UIBarButtonItem *rightBarButtonItem;
      @end
      @interface UITabBarItem : NSObject
      - (instancetype)initWithTitle:(NSString *)title image:(id)image tag:(NSInteger)tag;
      @property (nonatomic, copy) NSString *badgeValue;
      @end
      @interface UIViewController (Bars)
      @property (nonatomic, copy) NSString *title;
      @property (nonatomic, readonly) UINavigationItem *navigationItem;
      @property (nonatomic, readonly) UITabBarItem *tabBarItem;
      @property (nonatomic, readonly) id navigationController;
      @end
      @interface UINavigationController : UIViewController
      - (instancetype)initWithRootViewController:(UIViewController *)rootViewController;
      - (void)pushViewController:(UIViewController *)viewController animated:(BOOL)animated;
      @end
      @interface UITabBarController : UIViewController
      @property (nonatomic, copy) NSArray *viewControllers;
      @property (nonatomic) NSUInteger selectedIndex;
      @end

      @interface DetailVC : UIViewController @end
      @implementation DetailVC
      - (void)viewDidLoad {
        [super viewDidLoad];
        self.title = @"Detail";
        UILabel *l = [[UILabel alloc] initWithFrame:CGRectMake(20, 120, 260, 30)];
        l.text = @"Detail Body";
        [self.view addSubview:l];
      }
      @end

      @interface HomeVC : UIViewController { UILabel *counter; int n; } @end
      @implementation HomeVC
      - (void)increment {
        n++;
        counter.text = [NSString stringWithFormat:@"Count %d", n];
      }
      - (void)openDetail {
        [self.navigationController pushViewController:[[DetailVC alloc] init] animated:YES];
      }
      - (void)viewDidLoad {
        [super viewDidLoad];
        self.title = @"Home";
        self.navigationItem.rightBarButtonItem = [[UIBarButtonItem alloc] initWithTitle:@"Add" style:0 target:self action:@selector(increment)];
        counter = [[UILabel alloc] initWithFrame:CGRectMake(20, 120, 200, 30)];
        counter.text = @"Count 0";
        [self.view addSubview:counter];
        UIButton *push = [[UIButton alloc] initWithFrame:CGRectMake(20, 170, 140, 44)];
        [push setTitle:@"Open Detail" forState:UIControlStateNormal];
        [push addTarget:self action:@selector(openDetail) forControlEvents:UIControlEventTouchUpInside];
        [self.view addSubview:push];
      }
      @end

      @interface SettingsVC : UIViewController @end
      @implementation SettingsVC
      - (void)viewDidLoad {
        [super viewDidLoad];
        self.title = @"Settings";
        UILabel *l = [[UILabel alloc] initWithFrame:CGRectMake(20, 120, 260, 30)];
        l.text = @"Settings Body";
        [self.view addSubview:l];
      }
      @end

      @interface Entry : UIResponder <UIApplicationDelegate> { UIWindow *window; } @end
      @implementation Entry
      - (void)applicationDidFinishLaunching:(UIApplication *)app {
        window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
        HomeVC *home = [[HomeVC alloc] init];
        UINavigationController *nav = [[UINavigationController alloc] initWithRootViewController:home];
        nav.title = @"Home";
        SettingsVC *settings = [[SettingsVC alloc] init];
        settings.title = @"Settings";
        settings.tabBarItem.badgeValue = @"3";
        UITabBarController *tabs = [[UITabBarController alloc] init];
        id tabVCs[2] = {nav, settings};
        tabs.viewControllers = [NSArray arrayWithObjects:tabVCs count:2];
        window.rootViewController = tabs;
        [window makeKeyAndVisible];
      }
      @end
      int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"Entry"); }
    `)
    const binary = await compileUIKit(source, { debug: true })
    const oil = await loadOil(await readFile('public/ios.wasm'))
    const display = { width: 390, height: 844, left: 0, top: 54, right: 0, bottom: 34, px: 390, py: 844, scale: 1, radius: 0 }
    const guest = new Views(await MUnicorn(), binary, { oil, display })
    t.after(() => guest.close())
    guest.launch()

    const paint = () => {
      const ctx = mockPaint(display)
      iosUIKit({ paint: ctx.paint, scene: { tree: guest.tree, colors: [] }, dark: false, activate: id => guest.activate(id) })
      return ctx
    }

    // Initial state: Home tab active, UINavigationBar shows "Home" + "Add" bar button, no Back button
    let els = guest.tree[0].elements
    assert.equal(els.find(e => e.controlKind === 'navbar')?.text, 'Home')
    assert.equal(els.find(e => e.controlKind === 'navback'), undefined)
    assert.equal(guest.canGoBack, false)
    const tabItems = els.filter(e => e.controlKind === 'tabitem')
    assert.deepEqual(tabItems.map(t => [t.text, t.selected, t.badge ?? null]), [
      ['Home', true, null],
      ['Settings', false, '3'],
    ])

    // Tap right UIBarButtonItem ("Add")
    let p = paint()
    p.hits.find(h => h.label === 'Add').perform()
    assert.ok(guest.tree[0].elements.some(e => e.text === 'Count 1'))

    // Push DetailVC -> UINavigationBar shows "Detail" + Back button
    p = paint()
    p.hits.find(h => h.label === 'Open Detail').perform()
    els = guest.tree[0].elements
    assert.equal(els.find(e => e.controlKind === 'navbar')?.text, 'Detail')
    assert.ok(els.some(e => e.text === 'Detail Body'))
    const backBtn = els.find(e => e.controlKind === 'navback')
    assert.ok(backBtn && backBtn.action > 0)
    assert.equal(backBtn.text, 'Home')
    assert.equal(guest.canGoBack, true)

    // Tap Back button -> pops back to HomeVC
    p = paint()
    p.hits.find(h => h.label === 'Back').perform()
    els = guest.tree[0].elements
    assert.equal(els.find(e => e.controlKind === 'navbar')?.text, 'Home')
    assert.equal(els.find(e => e.controlKind === 'navback'), undefined)
    assert.ok(els.some(e => e.text === 'Count 1'))

    // Switch to Settings tab via UITabBar
    p = paint()
    p.hits.find(h => h.label === 'Settings').perform()
    els = guest.tree[0].elements
    assert.ok(els.some(e => e.text === 'Settings Body'))
    assert.equal(els.find(e => e.controlKind === 'navbar'), undefined)
    assert.deepEqual(els.filter(e => e.controlKind === 'tabitem').map(t => [t.text, t.selected]), [
      ['Home', false],
      ['Settings', true],
    ])

    // Switch back to Home tab
    p = paint()
    p.hits.find(h => h.label === 'Home').perform()
    assert.ok(guest.tree[0].elements.some(e => e.text === 'Count 1'))
  })
