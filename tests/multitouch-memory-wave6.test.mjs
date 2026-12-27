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
import { byId, metrics } from '../runtime/devices.mjs'
import { digest } from '../runtime/digest.mjs'
import { compileJava, runtime as runDex, sdkTest } from './dex-helpers.mjs'

const hasObjcCompiler = ['clang', 'ld64.lld'].every(c => spawnSync(c, ['--version']).status === 0)
const uc = await MUnicorn()
const iosOil = await loadOil(await readFile(new URL('../public/ios.wasm', import.meta.url)))

const webBundle = buildSync({
  stdin: {
    contents: `
      export { ios } from './web/ios'
      export { dexActivity } from './web/dex'
      export { Gestures } from './web/gestures'
      export { readMemorySnapshot } from './web/performance'
    `,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: 'iife',
  globalName: 'simMod',
  write: false,
}).outputFiles[0].text

function makeMockCanvas(width = 393, height = 852) {
  const ctx = {
    canvas: null,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    miterLimit: 10,
    lineCap: 'butt',
    lineJoin: 'miter',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    direction: 'ltr',
    font: '14px sans-serif',
    shadowColor: 'transparent',
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    save() {},
    restore() {},
    setTransform() {},
    resetTransform() {},
    getTransform() { return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 } },
    transform() {},
    translate() {},
    scale() {},
    rotate() {},
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    beginPath() {},
    closePath() {},
    rect() {},
    roundRect() {},
    arc() {},
    moveTo() {},
    lineTo() {},
    clip() {},
    fill() {},
    stroke() {},
    fillText() {},
    strokeText() {},
    drawImage() {},
    setLineDash() {},
    measureText: t => ({ width: String(t).length * 7, actualBoundingBoxAscent: 11, actualBoundingBoxDescent: 3, fontBoundingBoxAscent: 12, fontBoundingBoxDescent: 4 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
  }
  const el = {
    tagName: 'CANVAS',
    width,
    height,
    style: { setProperty(k, v) { this[k] = String(v) }, removeProperty(k) { delete this[k] } },
    dataset: {},
    attrs: new Map(),
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute(k, v) { this.attrs.set(k, String(v)) },
    getAttribute(k) { return this.attrs.get(k) ?? null },
    removeAttribute(k) { this.attrs.delete(k) },
    getContext: () => ctx,
    getBoundingClientRect: () => ({ left: 0, top: 0, width, height }),
    addEventListener() {},
    removeEventListener() {},
    append() {},
    remove() {},
    focus() {},
    blur() {},
  }
  ctx.canvas = el
  return el
}

function makeMockElement(tag) {
  if (tag === 'canvas') return makeMockCanvas()
  const children = []
  const attrs = new Map()
  const listeners = new Map()
  return {
    tagName: tag.toUpperCase(),
    id: '',
    value: '',
    hidden: false,
    children,
    style: { setProperty(k, v) { this[k] = String(v) }, removeProperty(k) { delete this[k] } },
    dataset: {},
    classList: {
      set: new Set(),
      add(...xs) { xs.forEach(x => this.set.add(x)) },
      remove(...xs) { xs.forEach(x => this.set.delete(x)) },
      toggle(x, v) { v ? this.set.add(x) : this.set.delete(x) },
      contains(x) { return this.set.has(x) },
    },
    append(...xs) { children.push(...xs) },
    appendChild(x) { children.push(x); return x },
    replaceChildren(...xs) { children.length = 0; children.push(...xs) },
    setAttribute(k, v) { attrs.set(k, String(v)) },
    getAttribute(k) { return attrs.get(k) ?? null },
    removeAttribute(k) { attrs.delete(k) },
    querySelector: () => makeMockElement('div'),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 393, height: 852 }),
    setPointerCapture() {},
    hasPointerCapture: () => false,
    releasePointerCapture() {},
    addEventListener(n, fn) { if (!listeners.has(n)) listeners.set(n, new Set()); listeners.get(n).add(fn) },
    removeEventListener(n, fn) { listeners.get(n)?.delete(fn) },
    remove() {},
    focus() {},
    blur() {},
  }
}

function createWebRealm(extra = {}) {
  const timers = new Set()
  const realm = {
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    crypto,
    AbortController,
    queueMicrotask,
    Path2D: class { rect() {}; addPath() {}; moveTo() {}; lineTo() {}; closePath() {} },
    DOMMatrix: class { constructor() { this.a = 1; this.b = 0; this.c = 0; this.d = 1; this.e = 0; this.f = 0 } },
    HTMLCanvasElement: class {},
    performance: { now: () => Date.now() },
    setTimeout: (fn, ms) => { const id = setTimeout(fn, ms); timers.add(id); return id },
    clearTimeout: id => { timers.delete(id); clearTimeout(id) },
    setInterval: (fn, ms) => { const id = setInterval(fn, ms); timers.add(id); return id },
    clearInterval: id => { timers.delete(id); clearInterval(id) },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    window: {
      setTimeout: (fn, ms) => { const id = setTimeout(fn, ms); timers.add(id); return id },
      clearTimeout: id => { timers.delete(id); clearTimeout(id) },
      setInterval: (fn, ms) => { const id = setInterval(fn, ms); timers.add(id); return id },
      clearInterval: id => { timers.delete(id); clearInterval(id) },
      addEventListener() {},
      removeEventListener() {},
      matchMedia: () => ({ matches: false }),
    },
    document: {
      hidden: false,
      createElement: makeMockElement,
      getElementById: () => null,
      addEventListener() {},
      removeEventListener() {},
      fonts: { add() {}, delete() {} },
    },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    ...extra,
  }
  runInNewContext(webBundle, realm)
  return {
    simMod: realm.simMod,
    realm,
    cleanup() { for (const id of timers) { clearTimeout(id); clearInterval(id) } timers.clear() },
  }
}

async function compileAndLaunchObjC(t, body, display = { width: 393, height: 852, top: 59, left: 0, bottom: 34, right: 0, scale: 2 }) {
  const dir = await mkdtemp(join(tmpdir(), 'web-sim-w6-mt-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const source = join(dir, 'App.m')
  await writeFile(source, body)
  const binary = await compileUIKit(source, { debug: true })
  const g = new Views(uc, binary, { oil: iosOil, display })
  t.after(() => g.close())
  g.launch()
  return g
}

test('iOS UIPinchGestureRecognizer & UIRotationGestureRecognizer dispatch scale, rotation, velocity, state, and locationInView: on real ARM64 ObjC guest', { skip: !hasObjcCompiler }, async t => {
  const g = await compileAndLaunchObjC(t, `
#import "Declarations.h"
#define NO ((BOOL)0)
#define YES ((BOOL)1)

@interface UIGestureRecognizer : NSObject
- (instancetype)initWithTarget:(id)target action:(SEL)action;
@property(nonatomic, readonly) NSInteger state;
@property(nonatomic, getter=isEnabled) BOOL enabled;
@property(nonatomic, readonly) UIView *view;
@property(nonatomic, readonly) NSUInteger numberOfTouches;
- (CGPoint)locationInView:(UIView *)view;
@end

@interface UIPinchGestureRecognizer : UIGestureRecognizer
@property(nonatomic) CGFloat scale;
@property(nonatomic, readonly) CGFloat velocity;
@end

@interface UIRotationGestureRecognizer : UIGestureRecognizer
@property(nonatomic) CGFloat rotation;
@property(nonatomic, readonly) CGFloat velocity;
@end

@interface UIView (Gestures)
- (void)addGestureRecognizer:(UIGestureRecognizer *)recognizer;
@end

@interface PinchVC : UIViewController {
  UIView *_card;
  UILabel *_pinchLabel;
  UILabel *_rotLabel;
  UILabel *_disabledLabel;
  UIPinchGestureRecognizer *_pinch;
  UIRotationGestureRecognizer *_rot;
  UIPinchGestureRecognizer *_disabledPinch;
  double _accumScale;
  double _accumRot;
  int _pinchCalls;
  int _rotCalls;
  int _disabledCalls;
  int _lastPinchState;
  int _lastRotState;
}
@end

@implementation PinchVC
- (void)viewDidLoad {
  [super viewDidLoad];
  _accumScale = 1.0;
  _accumRot = 0.0;
  _pinchCalls = 0;
  _rotCalls = 0;
  _disabledCalls = 0;

  _card = [[UIView alloc] initWithFrame:CGRectMake(40, 80, 260, 260)];
  [self.view addSubview:_card];

  _pinchLabel = [[UILabel alloc] initWithFrame:CGRectMake(10, 360, 360, 30)];
  [_pinchLabel setText:@"pinch:none"];
  [self.view addSubview:_pinchLabel];

  _rotLabel = [[UILabel alloc] initWithFrame:CGRectMake(10, 400, 360, 30)];
  [_rotLabel setText:@"rot:none"];
  [self.view addSubview:_rotLabel];

  _disabledLabel = [[UILabel alloc] initWithFrame:CGRectMake(10, 440, 360, 30)];
  [_disabledLabel setText:@"disabled:0"];
  [self.view addSubview:_disabledLabel];

  _pinch = [[UIPinchGestureRecognizer alloc] initWithTarget:self action:@selector(onPinch:)];
  [_card addGestureRecognizer:_pinch];

  _rot = [[UIRotationGestureRecognizer alloc] initWithTarget:self action:@selector(onRotate:)];
  [_card addGestureRecognizer:_rot];

  _disabledPinch = [[UIPinchGestureRecognizer alloc] initWithTarget:self action:@selector(onDisabledPinch:)];
  [_disabledPinch setEnabled:NO];
  [_card addGestureRecognizer:_disabledPinch];
}

- (void)onPinch:(UIPinchGestureRecognizer *)gr {
  _pinchCalls++;
  _lastPinchState = (int)gr.state;
  double s = gr.scale;
  _accumScale *= s;
  CGPoint local = [gr locationInView:_card];
  CGPoint win = [gr locationInView:nil];
  int touches = (int)gr.numberOfTouches;
  int velSign = gr.velocity > 0.0 ? 1 : (gr.velocity < 0.0 ? -1 : 0);
  // Reset scale to 1.0 (standard UIKit incremental pinch pattern)
  [gr setScale:1.0];
  [_pinchLabel setText:[NSString stringWithFormat:@"p:%d st:%d acc:%.2f s:%.2f loc:%.0f,%.0f win:%.0f,%.0f t:%d vs:%d",
    _pinchCalls, _lastPinchState, _accumScale, s, local.x, local.y, win.x, win.y, touches, velSign]];
}

- (void)onRotate:(UIRotationGestureRecognizer *)gr {
  _rotCalls++;
  _lastRotState = (int)gr.state;
  double r = gr.rotation;
  _accumRot += r;
  CGPoint local = [gr locationInView:_card];
  [gr setRotation:0.0];
  [_rotLabel setText:[NSString stringWithFormat:@"r:%d st:%d acc:%.2f d:%.2f loc:%.0f,%.0f",
    _rotCalls, _lastRotState, _accumRot, r, local.x, local.y]];
}

- (void)onDisabledPinch:(UIPinchGestureRecognizer *)gr {
  _disabledCalls++;
  [_disabledLabel setText:[NSString stringWithFormat:@"disabled:%d", _disabledCalls]];
}
@end

@interface AppDelegate : NSObject { UIWindow *_w; }
@end
@implementation AppDelegate
- (BOOL)application:(id)app didFinishLaunchingWithOptions:(id)opts {
  _w = [[UIWindow alloc] initWithFrame:CGRectMake(0, 0, 393, 852)];
  [_w setRootViewController:[[PinchVC alloc] init]];
  [_w makeKeyAndVisible];
  return YES;
}
@end

int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"AppDelegate"); }
`)

  const texts = () => (g.tree[0]?.elements || []).filter(e => e.text).map(e => e.text)
  assert.ok(texts().includes('pinch:none'))
  assert.ok(texts().includes('rot:none'))

  // Verify live arena memory telemetry directly on the ARM64 guest
  const arenaMem = g.arena.memory()
  assert.ok(arenaMem.usedBytes > 0, 'iOS guest arena should report positive usedBytes')
  assert.ok(arenaMem.capacityBytes >= arenaMem.usedBytes, 'arena capacity should cover usedBytes')
  assert.equal(g.arena.usedBytes, arenaMem.usedBytes)
  assert.equal(g.stats().heapBytes, arenaMem.usedBytes)

  // Dispatch simultaneous pinch + rotation at (160, 200) inside _card (frame 40,80,260,260 => local 120,120)
  assert.equal(g.dispatchUIKitGesture({ phase: 'start', scale: 1.0, rotation: 0.0, cx: 160, cy: 200 }), true)
  let t1 = texts()
  assert.ok(t1.includes('p:1 st:1 acc:1.00 s:1.00 loc:120,120 win:160,200 t:2 vs:0'), `got ${t1.join(' | ')}`)
  assert.ok(t1.includes('r:1 st:1 acc:0.00 d:0.00 loc:120,120'), `got ${t1.join(' | ')}`)
  assert.ok(t1.includes('disabled:0'), 'disabled recognizer must not fire')

  // Move 1: scale 1.0 -> 1.5, rotation 0 -> 0.50 rad
  assert.equal(g.dispatchUIKitGesture({ phase: 'move', scale: 1.5, rotation: 0.50, cx: 170, cy: 210 }), true)
  let t2 = texts()
  assert.ok(t2.includes('p:2 st:2 acc:1.50 s:1.50 loc:130,130 win:170,210 t:2 vs:1'), `got ${t2.join(' | ')}`)
  assert.ok(t2.includes('r:2 st:2 acc:0.50 d:0.50 loc:130,130'), `got ${t2.join(' | ')}`)

  // Move 2: cumulative scale 1.5 -> 2.25 (incremental ratio = 1.50!), rotation 0.50 -> 0.80 (delta = 0.30)
  assert.equal(g.dispatchUIKitGesture({ phase: 'move', scale: 2.25, rotation: 0.80, cx: 180, cy: 220 }), true)
  let t3 = texts()
  assert.ok(t3.includes('p:3 st:2 acc:2.25 s:1.50 loc:140,140 win:180,220 t:2 vs:1'), `got ${t3.join(' | ')}`)
  assert.ok(t3.includes('r:3 st:2 acc:0.80 d:0.30 loc:140,140'), `got ${t3.join(' | ')}`)

  // End gesture
  assert.equal(g.dispatchUIKitGesture({ phase: 'end', scale: 2.25, rotation: 0.80, cx: 180, cy: 220 }), true)
  let t4 = texts()
  assert.ok(t4.includes('p:4 st:3 acc:2.25 s:1.00 loc:140,140 win:180,220 t:0 vs:0'), `got ${t4.join(' | ')}`)
  assert.ok(t4.includes('r:4 st:3 acc:0.80 d:0.00 loc:140,140'), `got ${t4.join(' | ')}`)
  assert.ok(t4.includes('disabled:0'))

  // Pinch-only dispatch should fire only pinch recognizer, not rotation
  assert.equal(g.dispatchUIKitPinch({ phase: 'start', scale: 1.0, cx: 160, cy: 200 }), true)
  assert.equal(g.dispatchUIKitPinch({ phase: 'end', scale: 2.0, cx: 160, cy: 200 }), true)
  let t5 = texts()
  assert.ok(t5.some(s => s.startsWith('p:6 st:3 acc:4.50')), `got ${t5.join(' | ')}`)
  assert.ok(t5.some(s => s.startsWith('r:4 st:3 acc:0.80')), `rotation count should stay at 4: ${t5.join(' | ')}`)

  // Rotation-only dispatch should fire only rotation recognizer
  assert.equal(g.dispatchUIKitRotation({ phase: 'start', rotation: 0.0, cx: 160, cy: 200 }), true)
  assert.equal(g.dispatchUIKitRotation({ phase: 'end', rotation: 0.20, cx: 160, cy: 200 }), true)
  let t6 = texts()
  assert.ok(t6.some(s => s.startsWith('p:6 st:3')), `pinch count should stay at 6: ${t6.join(' | ')}`)
  assert.ok(t6.some(s => s.startsWith('r:6 st:3 acc:1.00')), `got ${t6.join(' | ')}`)
})

test('web/ios.ts exposes non-blocking Session.memory() and forwards Session.pinch() with logical coordinates to worker', async t => {
  const posted = []
  let workerRef = null
  const progBytes = new Uint8Array([1, 2, 3, 4])
  const progHash = await digest(progBytes)
  const { simMod, cleanup } = createWebRealm({
    fetch: async () => ({
      ok: true,
      arrayBuffer: async () => progBytes.slice().buffer,
      json: async () => ({}),
    }),
    Worker: class {
      constructor() { workerRef = this }
      postMessage(msg) { posted.push(msg) }
      terminate() {}
    },
  })
  t.after(cleanup)

  const device = byId.get('iphone-17-pro')
  const display = metrics(device, true, false, 180)
  const mount = makeMockElement('div')
  const errors = []
  const session = simMod.ios({
    app: { id: 'pinch-app', title: 'PinchApp', bundle: 'com.test.pinch', version: '1', source: '', engine: 'IPA', targets: ['ios'], hashes: { program: progHash } },
    mount,
    device,
    display,
    muted: true,
    dark: false,
    ready() {},
    frame() {},
    source() {},
    error(msg) { errors.push(msg) },
    notice() {},
    home() {},
    request() {},
    post() {},
    log() {},
  })
  t.after(() => session.dispose())

  // Wait for load() promise to finish posting 'start'
  await new Promise(r => setTimeout(r, 30))
  assert.deepEqual(errors, [])
  assert.ok(workerRef, 'worker should be instantiated')
  const startMsg = posted.find(m => m.type === 'start')
  assert.ok(startMsg, 'start message should have been posted')
  const epoch = startMsg.options.epoch

  // Before first frame, memory() returns null safely
  assert.equal(session.memory?.(), null)

  // Simulate worker frame with diagnostics including arena guestBytes & guestCapacityBytes
  workerRef.onmessage({
    data: {
      type: 'frame',
      epoch,
      tree: [{ type: 'PinchVC', framework: 'UIKit', elements: [] }],
      colors: [],
      canGoBack: false,
      events: [],
      diagnostics: {
        entry: '0x1000', guest: 'PinchApp', translatedInstructions: 100, blocks: 5, calls: 2,
        views: ['PinchVC'], services: 1, windows: ['main'], startupMs: 12, ms: 3,
        bindings: 0, rebases: 0, oil: { layout: 1, hash: 1 }, phase: 'launch',
        heapBytes: 262144, guestBytes: 262144, guestCapacityBytes: 67108864,
      },
    },
  })

  // Session.memory() samples cleanly from diagnostics without blocking
  const mem = session.memory?.()
  assert.equal(mem?.runtime, 'ios')
  assert.equal(mem?.guestBytes, 262144)
  assert.equal(mem?.guestCapacityBytes, 67108864)
  assert.equal(mem?.limitBytes, 67108864)

  // Connects cleanly to W6-9 readMemorySnapshot
  const perfSnap = simMod.readMemorySnapshot(session, 'ios')
  assert.equal(perfSnap.runtime, 'ios')
  assert.equal(perfSnap.guestBytes, 262144)

  // Drive Session.pinch() through Gestures.pinch() (same path as Alt+drag & CLI pinch)
  posted.length = 0
  const root = makeMockElement('div')
  const gestures = new simMod.Gestures({
    get: () => ({ device, display, session, app: true, active: true, reduce: false }),
    go() {}, cycle() {}, back() {}, log() {},
  }, root)

  const result = await gestures.pinch({
    scale: 2.0,
    rotation: 45,
    center: { x: display.px / 2, y: display.py / 2 },
    duration: 0,
  })
  assert.equal(result.mode, 'pinch')

  const pinchMsgs = posted.filter(m => m.type === 'pinch')
  assert.ok(pinchMsgs.length >= 3, `expected start/move/end pinch messages, got ${pinchMsgs.length}`)
  assert.equal(pinchMsgs[0].phase, 'start')
  assert.equal(pinchMsgs[0].scale, 1)
  assert.equal(pinchMsgs.at(-1).phase, 'end')
  assert.ok(Math.abs(pinchMsgs.at(-1).scale - 2.0) < 1e-6)
  assert.ok(Math.abs(pinchMsgs.at(-1).rotation - Math.PI / 4) < 1e-4)
  // Coordinates converted from physical px to logical iOS points
  assert.ok(Math.abs(pinchMsgs[0].cx - display.width / 2) < 1.5, `cx=${pinchMsgs[0].cx}, expected ~${display.width / 2}`)
  assert.ok(Math.abs(pinchMsgs[0].cy - display.height / 2) < 1.5, `cy=${pinchMsgs[0].cy}, expected ~${display.height / 2}`)
})

test('Android MotionEvent multi-pointer (ACTION_POINTER_DOWN/UP, getPointerCount/Id/X/Y, getActionMasked/Index) & ScaleGestureDetector & heap telemetry', sdkTest, async () => {
  const dex = compileJava(`
package test;
import android.app.Activity;
import android.os.Bundle;
import android.view.MotionEvent;
import android.view.ScaleGestureDetector;
import android.view.View;
import android.widget.TextView;

public class Probe extends Activity {
  private TextView tv;
  private StringBuilder log = new StringBuilder();
  private float totalScale = 1.0f;
  private int scaleBegins = 0;
  private int scaleMoves = 0;
  private int scaleEnds = 0;
  private float lastFocusX = 0f;
  private float lastFocusY = 0f;
  private float lastSpan = 0f;
  private int extraAllocs = 0;

  @Override
  protected void onCreate(Bundle savedInstanceState) {
    super.onCreate(savedInstanceState);
    tv = new TextView(this);
    tv.setText("ready");
    final ScaleGestureDetector sgd = new ScaleGestureDetector(this, new ScaleGestureDetector.SimpleOnScaleGestureListener() {
      @Override
      public boolean onScaleBegin(ScaleGestureDetector d) {
        scaleBegins++;
        lastFocusX = d.getFocusX();
        lastFocusY = d.getFocusY();
        lastSpan = d.getCurrentSpan();
        return true;
      }
      @Override
      public boolean onScale(ScaleGestureDetector d) {
        scaleMoves++;
        totalScale *= d.getScaleFactor();
        lastFocusX = d.getFocusX();
        lastFocusY = d.getFocusY();
        lastSpan = d.getCurrentSpan();
        // Allocate small objects so heap_used visibly reflects guest activity
        byte[] tmp = new byte[1024];
        extraAllocs += tmp.length;
        return true;
      }
      @Override
      public void onScaleEnd(ScaleGestureDetector d) {
        scaleEnds++;
      }
    });
    tv.setOnTouchListener(new View.OnTouchListener() {
      @Override
      public boolean onTouch(View v, MotionEvent e) {
        sgd.onTouchEvent(e);
        int masked = e.getActionMasked();
        int idx = e.getActionIndex();
        int cnt = e.getPointerCount();
        int id0 = e.getPointerId(0);
        int x0 = (int) e.getX(0);
        int y0 = (int) e.getY(0);
        if (cnt >= 2) {
          int id1 = e.getPointerId(1);
          int x1 = (int) e.getX(1);
          int y1 = (int) e.getY(1);
          log.append("M:").append(masked).append(",I:").append(idx).append(",C:").append(cnt)
             .append(",P0:").append(id0).append("@").append(x0).append(",").append(y0)
             .append(",P1:").append(id1).append("@").append(x1).append(",").append(y1).append("|");
        } else {
          log.append("S:").append(masked).append(",C:").append(cnt)
             .append(",P0:").append(id0).append("@").append(x0).append(",").append(y0).append("|");
        }
        int scaledInt = (int) (totalScale * 100f + 0.5f);
        tv.setText("SB=" + scaleBegins + ",SM=" + scaleMoves + ",SE=" + scaleEnds
          + ",SC=" + scaledInt + ",FX=" + (int)lastFocusX + ",FY=" + (int)lastFocusY
          + ",SP=" + (int)lastSpan + ",IP=" + (sgd.isInProgress() ? 1 : 0) + ";" + log.toString());
        return true;
      }
    });
    setContentView(tv);
  }
}
`)

  const vm = runDex(dex, 'test.Probe')
  try {
    assert.deepEqual(vm.draw(), ['ready'])

    // Verify DEX heap_used / heap_capacity telemetry before gestures
    const cap = vm.guest.heapCapacity()
    const usedBefore = vm.guest.heapUsed()
    assert.ok(usedBefore > 0, `expected positive heapUsed, got ${usedBefore}`)
    assert.ok(cap > usedBefore, `expected heapCapacity (${cap}) > heapUsed (${usedBefore})`)
    const mem0 = vm.guest.memory()
    assert.equal(mem0.runtime, 'apk')
    assert.equal(mem0.guestBytes, usedBefore)
    assert.equal(mem0.guestCapacityBytes, cap)

    // 1. Finger 0 DOWN at (150, 200)
    vm.guest.pointer(0, 150, 200)
    // 2. Finger 1 POINTER_DOWN at (250, 200) => span = 100, focus = (200, 200)
    vm.guest.pointer2(5 | (1 << 8), 150, 200, 250, 200)
    // 3. MOVE expanding to (100, 200) & (300, 200) => span = 200 (2.0x)
    vm.guest.pointer2(2, 100, 200, 300, 200)
    // 4. MOVE expanding to (75, 200) & (325, 200) => span = 250 (1.25x, total = 2.50x)
    vm.guest.pointer2(2, 75, 200, 325, 200)
    // Verify in-progress state before lifting finger 1 (local y subtracts top inset)
    let midText = vm.draw()[0]
    const yMatch = /FY=(\d+)/.exec(midText)
    assert.ok(yMatch, `expected FY in ${midText}`)
    const localY = Number(yMatch[1])
    assert.ok(localY > 0 && localY <= 200, `expected valid localY <= 200, got ${localY}`)
    assert.match(midText, new RegExp(`SB=1,SM=2,SE=0,SC=250,FX=200,FY=${localY},SP=250,IP=1;`), `midText=${midText}`)

    // 5. Finger 1 POINTER_UP
    vm.guest.pointer2(6 | (1 << 8), 75, 200, 325, 200)
    // 6. Finger 0 UP
    vm.guest.pointer(1, 75, 200)

    const finalText = vm.draw()[0]
    assert.match(finalText, new RegExp(`^SB=1,SM=2,SE=1,SC=250,FX=200,FY=${localY},SP=250,IP=0;`), `finalText=${finalText}`)
    assert.ok(finalText.includes(`S:0,C:1,P0:0@150,${localY}|`), `missing ACTION_DOWN: ${finalText}`)
    assert.ok(finalText.includes(`M:5,I:1,C:2,P0:0@150,${localY},P1:1@250,${localY}|`), `missing ACTION_POINTER_DOWN: ${finalText}`)
    assert.ok(finalText.includes(`M:2,I:0,C:2,P0:0@100,${localY},P1:1@300,${localY}|`), `missing first ACTION_MOVE: ${finalText}`)
    assert.ok(finalText.includes(`M:2,I:0,C:2,P0:0@75,${localY},P1:1@325,${localY}|`), `missing second ACTION_MOVE: ${finalText}`)
    assert.ok(finalText.includes(`M:6,I:1,C:2,P0:0@75,${localY},P1:1@325,${localY}|`), `missing ACTION_POINTER_UP: ${finalText}`)
    assert.ok(finalText.includes(`S:1,C:1,P0:0@75,${localY}|`), `missing ACTION_UP: ${finalText}`)

    // Verify heapUsed grew after guest allocations during touch events
    const usedAfter = vm.guest.heapUsed()
    assert.ok(usedAfter > usedBefore, `expected heapUsed to grow (${usedBefore} -> ${usedAfter})`)
  } finally {
    vm.guest.close()
  }
})

test('web/dex.ts Session.pinch(), Session.multiTouch(), and Session.memory() connect Gestures.pinch() and W6-9 profiler to a real Android APK', sdkTest, async t => {
  const dex = compileJava(`
package test;
import android.app.Activity;
import android.os.Bundle;
import android.view.MotionEvent;
import android.view.ScaleGestureDetector;
import android.view.View;
import android.widget.TextView;

public class Probe extends Activity {
  private float zoom = 1.0f;
  private int twoFingerMoves = 0;

  @Override
  protected void onCreate(Bundle savedInstanceState) {
    super.onCreate(savedInstanceState);
    final TextView tv = new TextView(this);
    tv.setText("zoom=100,moves=0");
    final ScaleGestureDetector sgd = new ScaleGestureDetector(this, new ScaleGestureDetector.SimpleOnScaleGestureListener() {
      @Override
      public boolean onScale(ScaleGestureDetector d) {
        zoom *= d.getScaleFactor();
        return true;
      }
    });
    tv.setOnTouchListener(new View.OnTouchListener() {
      @Override
      public boolean onTouch(View v, MotionEvent e) {
        sgd.onTouchEvent(e);
        if (e.getPointerCount() == 2 && e.getActionMasked() == 2) twoFingerMoves++;
        tv.setText("zoom=" + (int)(zoom * 100f + 0.5f) + ",moves=" + twoFingerMoves);
        return true;
      }
    });
    setContentView(tv);
  }
}
`)

  const { simMod, cleanup } = createWebRealm({
    // Omit requestAnimationFrame so dexActivity repaints synchronously on move for deterministic test assertions
    requestAnimationFrame: undefined,
  })
  t.after(cleanup)

  const device = byId.get('pixel-9-pro')
  const display = metrics(device, true, false, 180)
  const mount = makeMockElement('div')
  const session = simMod.dexActivity({
    app: {
      id: 'apk-pinch', title: 'ApkPinch', bundle: 'test.pinch', version: '1', source: '', engine: 'APK', targets: ['android'],
      android: { activity: 'test.Probe', permissions: [], target: 35, dexCount: 1, nativeLibraries: 0, compose: false, unity: false, requiresSplits: false },
    },
    mount,
    device,
    display,
    muted: true,
    dark: false,
    ready() {},
    frame() {},
    source() {},
    error(msg) { throw new Error('Unexpected dex error: ' + msg) },
    notice() {},
    home() {},
    request() {},
    post() {},
    log() {},
  }, dex)
  t.after(() => session.dispose())

  assert.equal(session.multiTouch?.(), true)

  // Session.memory() reports real guest heap bytes and integrates with W6-9 readMemorySnapshot
  const mem = session.memory?.()
  assert.equal(mem?.runtime, 'apk')
  assert.ok((mem?.guestBytes ?? 0) > 0, `expected positive guestBytes, got ${JSON.stringify(mem)}`)
  assert.ok((mem?.guestCapacityBytes ?? 0) > (mem?.guestBytes ?? 0))
  const perfMem = simMod.readMemorySnapshot(session, 'apk')
  assert.equal(perfMem.runtime, 'apk')
  assert.equal(perfMem.guestBytes, mem.guestBytes)

  // Drive a real 2.0x pinch through Gestures.pinch() (Alt+drag / CLI pinch pipeline)
  const root = makeMockElement('div')
  const gestures = new simMod.Gestures({
    get: () => ({ device, display, session, app: true, active: true, reduce: false }),
    go() {}, cycle() {}, back() {}, log() {},
  }, root)

  const pinchResult = await gestures.pinch({
    scale: 2.0,
    center: { x: display.px / 2, y: display.py / 2 },
    duration: 0,
  })
  assert.equal(pinchResult.mode, 'pinch')

  const inspected = session.inspect?.()
  const label = inspected?.text.find(s => s.startsWith('zoom=')) || ''
  assert.match(label, /^zoom=(\d+),moves=(\d+)$/, `unexpected label: ${label}`)
  const [, zoomStr, movesStr] = /^zoom=(\d+),moves=(\d+)$/.exec(label)
  const zoomPct = Number(zoomStr)
  const moves = Number(movesStr)
  assert.ok(moves >= 3, `expected >= 3 two-finger moves, got ${moves}`)
  assert.ok(zoomPct >= 180 && zoomPct <= 220, `expected ~200% zoom from 2.0x pinch, got ${zoomPct}% (${label})`)
})
