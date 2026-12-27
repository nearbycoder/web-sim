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
import { stepAnimations } from '../runtime/ios/animation.mjs'
import { Views } from '../runtime/ios/views.mjs'

const compiler = ['clang', 'ld64.lld'].every(c => spawnSync(c, ['--version']).status === 0)
const uc = await MUnicorn()
const oil = await loadOil(await readFile(new URL('../public/ios.wasm', import.meta.url)))

const uiBundle = runInNewContext(buildSync({
  entryPoints: ['web/ios-uikit.ts'],
  bundle: true,
  format: 'iife',
  globalName: 'uiKitMod',
  write: false,
}).outputFiles[0].text + ';uiKitMod', {
  URL, TextEncoder, TextDecoder, performance: globalThis.performance ?? { now: () => Date.now() },
})
const { iosUIKit, scrollViewTarget } = uiBundle

async function compileAndLaunch(t, body, display = { width: 393, height: 852, top: 59, left: 0, bottom: 34, right: 0, scale: 3 }) {
  const dir = await mkdtemp(join(tmpdir(), 'web-sim-ca-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const source = join(dir, 'App.m')
  await writeFile(source, body)
  const binary = await compileUIKit(source, { debug: true })
  const g = new Views(uc, binary, { oil, display })
  t.after(() => g.close())
  g._mediaTimeSec = 10.0
  g.launch()
  return g
}

const commonHeader = `
#import "Declarations.h"
#define NO ((BOOL)0)
#define YES ((BOOL)1)
typedef struct { CGFloat a, b, c, d, tx, ty; } CGAffineTransform;
typedef struct {
  CGFloat m11, m12, m13, m14;
  CGFloat m21, m22, m23, m24;
  CGFloat m31, m32, m33, m34;
  CGFloat m41, m42, m43, m44;
} CATransform3D;
extern CGAffineTransform CGAffineTransformMakeScale(CGFloat sx, CGFloat sy);
extern CGAffineTransform CGAffineTransformMakeRotation(CGFloat angle);
extern CGAffineTransform CGAffineTransformMakeTranslation(CGFloat tx, CGFloat ty);
extern CATransform3D CATransform3DMakeScale(CGFloat sx, CGFloat sy, CGFloat sz);
extern CATransform3D CATransform3DMakeAffineTransform(CGAffineTransform m);
extern CGAffineTransform CATransform3DGetAffineTransform(CATransform3D t);
typedef struct { NSUInteger location; NSUInteger length; } NSRange;

@interface NSString (Eq)
- (BOOL)isEqualToString:(NSString *)other;
@end
@interface NSNumber : NSObject
+ (instancetype)numberWithDouble:(double)value;
+ (instancetype)numberWithInt:(int)value;
@end
@interface NSArray : NSObject
+ (instancetype)arrayWithObjects:(const id *)objects count:(NSUInteger)cnt;
- (NSUInteger)count;
- (id)objectAtIndex:(NSUInteger)index;
@end
@interface UIColor (CG)
- (id)CGColor;
+ (UIColor *)redColor;
+ (UIColor *)blueColor;
+ (UIColor *)greenColor;
+ (UIColor *)whiteColor;
+ (UIColor *)blackColor;
@end
@interface UIBezierPath : NSObject
+ (instancetype)bezierPath;
- (void)moveToPoint:(CGPoint)point;
- (void)addLineToPoint:(CGPoint)point;
- (void)closePath;
- (id)CGPath;
@end
@interface CALayer (CoreAnim)
+ (instancetype)layer;
@property CGRect frame;
@property CGFloat cornerRadius;
@property CGFloat borderWidth;
@property id borderColor;
@property id backgroundColor;
@property float opacity;
@property CATransform3D transform;
- (CGAffineTransform)affineTransform;
- (void)setAffineTransform:(CGAffineTransform)m;
- (void)addSublayer:(CALayer *)layer;
- (NSArray *)animationKeys;
@end
@interface CAGradientLayer : CALayer
@property (copy) NSArray *colors;
@property (copy) NSArray *locations;
@property CGPoint startPoint;
@property CGPoint endPoint;
@property (copy) NSString *type;
@end
@interface CAShapeLayer : CALayer
@property id path;
@property id fillColor;
@property id strokeColor;
@property CGFloat lineWidth;
@property CGFloat strokeStart;
@property CGFloat strokeEnd;
@property (copy) NSString *lineCap;
@property (copy) NSString *lineJoin;
@property (copy) NSArray *lineDashPattern;
@end
@interface CATextLayer : CALayer
@property (copy) NSString *string;
@property CGFloat fontSize;
@property id foregroundColor;
@property (copy) NSString *alignmentMode;
@end
@interface UIView (TransformAndAnim)
@property CGAffineTransform transform;
@property CGFloat alpha;
+ (void)performWithoutAnimation:(void (^)(void))actionsWithoutAnimation;
+ (void)animateWithDuration:(double)duration animations:(void (^)(void))animations;
+ (void)animateWithDuration:(double)duration animations:(void (^)(void))animations completion:(void (^)(BOOL finished))completion;
+ (void)animateWithDuration:(double)duration delay:(double)delay options:(NSUInteger)options animations:(void (^)(void))animations completion:(void (^)(BOOL finished))completion;
+ (void)animateWithDuration:(double)duration delay:(double)delay usingSpringWithDamping:(CGFloat)damping initialSpringVelocity:(CGFloat)velocity options:(NSUInteger)options animations:(void (^)(void))animations completion:(void (^)(BOOL finished))completion;
@end
`

// ---------------------------------------------------------------------------
// 1. UIView.animateWithDuration: Real Interpolated Tracks + Spring + Delay
// ---------------------------------------------------------------------------

test('UIView.animateWithDuration: records real interpolated tracks for alpha, frame, backgroundColor, cornerRadius, and transform and fires retained completion',
  { skip: !compiler }, async t => {
    const g = await compileAndLaunch(t, `
      ${commonHeader}
      @interface AnimVC : UIViewController {
        UIView *box;
        UILabel *status;
      }
      @end
      @implementation AnimVC
      - (void)startAnim {
        [UIView animateWithDuration:0.5 delay:0.0 options:(3 << 16) animations:^{
          box.alpha = 0.2;
          box.frame = CGRectMake(120, 200, 200, 120);
          box.backgroundColor = [UIColor colorWithRed:0.0 green:0.0 blue:1.0 alpha:1.0];
          box.layer.cornerRadius = 24.0;
          box.transform = CGAffineTransformMakeScale(2.0, 2.0);
        } completion:^(BOOL finished) {
          status.text = finished ? @"done:yes" : @"done:no";
        }];
      }
      - (void)viewDidLoad {
        [super viewDidLoad];
        box = [[UIView alloc] initWithFrame:CGRectMake(20, 100, 100, 60)];
        box.accessibilityIdentifier = @"box";
        box.alpha = 1.0;
        box.backgroundColor = [UIColor colorWithRed:1.0 green:0.0 blue:0.0 alpha:1.0];
        box.layer.cornerRadius = 4.0;
        [self.view addSubview:box];

        status = [[UILabel alloc] initWithFrame:CGRectMake(20, 340, 200, 30)];
        status.accessibilityIdentifier = @"status";
        status.text = @"idle";
        [self.view addSubview:status];

        UIButton *go = [[UIButton alloc] initWithFrame:CGRectMake(20, 380, 120, 44)];
        [go setTitle:@"Animate" forState:UIControlStateNormal];
        [go addTarget:self action:@selector(startAnim) forControlEvents:UIControlEventTouchUpInside];
        [self.view addSubview:go];
      }
      @end
      @interface AppDel : UIResponder <UIApplicationDelegate> { UIWindow *window; } @end
      @implementation AppDel
      - (void)applicationDidFinishLaunching:(UIApplication *)app {
        window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
        window.rootViewController = [[AnimVC alloc] init];
        [window makeKeyAndVisible];
      }
      @end
      int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"AppDel"); }
    `)

    const byId = id => g.tree[0].elements.find(e => e.identifier === id)
    const btn = g.tree[0].elements.find(e => e.kind === 'button')
    assert.equal(byId('status').text, 'idle')

    g._mediaTimeSec = 10.0
    g.activate(btn.action)

    // Real tracks are attached and completion has NOT fired yet!
    assert.ok(g._animatedLayers?.size >= 1, 'animated layer should be registered')
    assert.equal(byId('status').text, 'idle', 'completion must not fire before animation completes')

    // Sample at t = 10.0 (start)
    stepAnimations(g, 10.0)
    g.ui.refresh(true)
    const atStart = byId('box')
    assert.ok(Math.abs((atStart.opacity ?? 1) - 1.0) < 0.02, 'start opacity should be ~1.0')
    assert.ok(Math.abs(atStart.bounds.x - 20) < 1, 'start x should be ~20')
    assert.ok(Math.abs(atStart.cornerRadius - 4) < 0.5, 'start cornerRadius should be ~4')

    // Sample at t = 10.25 (exact binary midpoint 0.25 / 0.5 = 0.5)
    stepAnimations(g, 10.25)
    g.ui.refresh(true)
    const atMid = byId('box')
    assert.ok(atMid.opacity > 0.55 && atMid.opacity < 0.65, `midpoint opacity expected ~0.6, got ${atMid.opacity}`)
    assert.ok(atMid.bounds.x > 65 && atMid.bounds.x < 75, `midpoint x expected ~70, got ${atMid.bounds.x}`)
    assert.ok(atMid.bounds.width > 145 && atMid.bounds.width < 155, `midpoint width expected ~150, got ${atMid.bounds.width}`)
    assert.ok(atMid.cornerRadius > 13 && atMid.cornerRadius < 15, `midpoint cornerRadius expected ~14, got ${atMid.cornerRadius}`)
    assert.equal(atMid.background, 'rgba(128,0,128,1)', `midpoint background expected purple rgba(128,0,128,1), got ${atMid.background}`)
    assert.ok(Array.isArray(atMid.transform), 'midpoint transform should be emitted')
    assert.ok(Math.abs(atMid.transform[0] - 1.5) < 0.05 && Math.abs(atMid.transform[3] - 1.5) < 0.05,
      `midpoint scale expected ~1.5, got [${atMid.transform}]`)
    assert.equal(byId('status').text, 'idle', 'completion still pending at midpoint')

    // Sample at t = 10.55 (completed)
    stepAnimations(g, 10.55)
    g.ui.refresh(true)
    const atEnd = byId('box')
    assert.ok(Math.abs(atEnd.opacity - 0.2) < 0.01, `end opacity expected 0.2, got ${atEnd.opacity}`)
    assert.ok(Math.abs(atEnd.bounds.x - 120) < 0.5 && Math.abs(atEnd.bounds.width - 200) < 0.5)
    assert.ok(Math.abs(atEnd.cornerRadius - 24) < 0.5)
    assert.equal(atEnd.background, 'rgba(0,0,255,1)')
    assert.ok(Math.abs(atEnd.transform[0] - 2.0) < 0.01 && Math.abs(atEnd.transform[3] - 2.0) < 0.01)
    assert.equal(byId('status').text, 'done:yes', 'completion block should fire with YES')
    assert.equal(g._animatedLayers.size, 0, 'all completed tracks should clean up')
  })

test('UIView spring animation respects delay & damping and performWithoutAnimation suppresses tracks',
  { skip: !compiler }, async t => {
    const g = await compileAndLaunch(t, `
      ${commonHeader}
      @interface SpringVC : UIViewController { UIView *springBox; UIView *instantBox; UILabel *doneLabel; }
      @end
      @implementation SpringVC
      - (void)go {
        [UIView animateWithDuration:0.5 delay:0.2 usingSpringWithDamping:0.5 initialSpringVelocity:1.0 options:0 animations:^{
          springBox.frame = CGRectMake(200, 100, 50, 50);
          [UIView performWithoutAnimation:^{
            instantBox.alpha = 0.3;
          }];
        } completion:^(BOOL finished) {
          doneLabel.text = finished ? @"spring-done" : @"spring-cancelled";
        }];
      }
      - (void)viewDidLoad {
        [super viewDidLoad];
        springBox = [[UIView alloc] initWithFrame:CGRectMake(20, 100, 50, 50)];
        springBox.accessibilityIdentifier = @"spring";
        springBox.backgroundColor = [UIColor greenColor];
        [self.view addSubview:springBox];

        instantBox = [[UIView alloc] initWithFrame:CGRectMake(20, 200, 50, 50)];
        instantBox.accessibilityIdentifier = @"instant";
        instantBox.backgroundColor = [UIColor redColor];
        [self.view addSubview:instantBox];

        doneLabel = [[UILabel alloc] initWithFrame:CGRectMake(20, 280, 200, 30)];
        doneLabel.accessibilityIdentifier = @"done";
        doneLabel.text = @"waiting";
        [self.view addSubview:doneLabel];

        UIButton *btn = [[UIButton alloc] initWithFrame:CGRectMake(20, 320, 100, 40)];
        [btn setTitle:@"Go" forState:UIControlStateNormal];
        [btn addTarget:self action:@selector(go) forControlEvents:UIControlEventTouchUpInside];
        [self.view addSubview:btn];
      }
      @end
      @interface AppDel : UIResponder <UIApplicationDelegate> { UIWindow *window; } @end
      @implementation AppDel
      - (void)applicationDidFinishLaunching:(UIApplication *)app {
        window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
        window.rootViewController = [[SpringVC alloc] init];
        [window makeKeyAndVisible];
      }
      @end
      int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"AppDel"); }
    `)

    const byId = id => g.tree[0].elements.find(e => e.identifier === id)
    const btn = g.tree[0].elements.find(e => e.kind === 'button')
    g._mediaTimeSec = 5.0
    g.activate(btn.action)

    // instantBox changed inside performWithoutAnimation -> only springBox has tracks
    assert.equal(g._animatedLayers.size, 1)
    assert.ok(Math.abs(byId('instant').opacity - 0.3) < 0.01)

    // During delay (t = 5.1 < 5.2): backwards fill holds start position x = 20
    stepAnimations(g, 5.1)
    g.ui.refresh(true)
    assert.ok(Math.abs(byId('spring').bounds.x - 20) < 0.5, 'should hold start x during delay')

    // Mid-spring (t = 5.45): moving between 20 and 200 (or overshooting slightly)
    stepAnimations(g, 5.45)
    g.ui.refresh(true)
    assert.ok(byId('spring').bounds.x > 60, `spring should advance past 60, got ${byId('spring').bounds.x}`)

    // Settled (t = 5.8 > 5.2 + 0.5)
    stepAnimations(g, 5.8)
    g.ui.refresh(true)
    assert.ok(Math.abs(byId('spring').bounds.x - 200) < 0.5)
    assert.equal(byId('done').text, 'spring-done')
  })

// ---------------------------------------------------------------------------
// 2. CoreAnimation Layer Subclasses & Transforms (ARM64 + web/ios-uikit.ts)
// ---------------------------------------------------------------------------

test('CAGradientLayer, CAShapeLayer, CATextLayer, and UIView/CALayer transforms serialize and render in web/ios-uikit.ts',
  { skip: !compiler }, async t => {
    const g = await compileAndLaunch(t, `
      ${commonHeader}
      @interface LayersVC : UIViewController @end
      @implementation LayersVC
      - (void)viewDidLoad {
        [super viewDidLoad];
        UIView *host = [[UIView alloc] initWithFrame:CGRectMake(16, 80, 300, 260)];
        host.accessibilityIdentifier = @"host";
        [self.view addSubview:host];

        // 1. CAGradientLayer
        CAGradientLayer *grad = [CAGradientLayer layer];
        grad.frame = CGRectMake(0, 0, 280, 80);
        grad.cornerRadius = 12.0;
        id cols[] = { [[UIColor colorWithRed:1 green:0 blue:0 alpha:1] CGColor], [[UIColor colorWithRed:0 green:0 blue:1 alpha:1] CGColor] };
        grad.colors = [NSArray arrayWithObjects:cols count:2];
        id locs[] = { [NSNumber numberWithDouble:0.0], [NSNumber numberWithDouble:1.0] };
        grad.locations = [NSArray arrayWithObjects:locs count:2];
        grad.startPoint = (CGPoint){ 0.0, 0.5 };
        grad.endPoint = (CGPoint){ 1.0, 0.5 };
        grad.type = @"axial";
        [host.layer addSublayer:grad];

        // 2. CAShapeLayer
        CAShapeLayer *shape = [CAShapeLayer layer];
        shape.frame = CGRectMake(0, 96, 120, 80);
        UIBezierPath *bp = [UIBezierPath bezierPath];
        [bp moveToPoint:(CGPoint){ 10, 10 }];
        [bp addLineToPoint:(CGPoint){ 110, 10 }];
        [bp addLineToPoint:(CGPoint){ 60, 70 }];
        [bp closePath];
        shape.path = [bp CGPath];
        shape.fillColor = [[UIColor colorWithRed:0 green:0.8 blue:0.4 alpha:1] CGColor];
        shape.strokeColor = [[UIColor colorWithRed:0 green:0 blue:0 alpha:1] CGColor];
        shape.lineWidth = 3.0;
        shape.strokeStart = 0.1;
        shape.strokeEnd = 0.9;
        shape.lineCap = @"round";
        shape.lineJoin = @"bevel";
        id dashes[] = { [NSNumber numberWithInt:6], [NSNumber numberWithInt:3] };
        shape.lineDashPattern = [NSArray arrayWithObjects:dashes count:2];
        [host.layer addSublayer:shape];

        // 3. CATextLayer
        CATextLayer *tl = [CATextLayer layer];
        tl.frame = CGRectMake(130, 96, 150, 40);
        tl.string = @"Vector Label";
        tl.fontSize = 22.0;
        tl.foregroundColor = [[UIColor colorWithRed:0.1 green:0.2 blue:0.3 alpha:1] CGColor];
        tl.alignmentMode = @"center";
        [host.layer addSublayer:tl];

        // 4. UIView.transform round-trip + CALayer CATransform3D
        UIView *rotated = [[UIView alloc] initWithFrame:CGRectMake(20, 360, 100, 50)];
        rotated.accessibilityIdentifier = @"rotated";
        rotated.backgroundColor = [UIColor colorWithRed:0.9 green:0.5 blue:0.1 alpha:1];
        rotated.transform = CGAffineTransformMakeScale(1.5, 0.75);
        CGAffineTransform readBack = rotated.transform;
        [self.view addSubview:rotated];

        UILabel *check = [[UILabel alloc] initWithFrame:CGRectMake(20, 430, 260, 30)];
        check.accessibilityIdentifier = @"check";
        CATransform3D t3 = CATransform3DMakeScale(2.5, 3.0, 1.0);
        CGAffineTransform back2d = CATransform3DGetAffineTransform(t3);
        check.text = [NSString stringWithFormat:@"sx=%.2f sy=%.2f t3=%.1f,%.1f", readBack.a, readBack.d, back2d.a, back2d.d];
        [self.view addSubview:check];
      }
      @end
      @interface AppDel : UIResponder <UIApplicationDelegate> { UIWindow *window; } @end
      @implementation AppDel
      - (void)applicationDidFinishLaunching:(UIApplication *)app {
        window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
        window.rootViewController = [[LayersVC alloc] init];
        [window makeKeyAndVisible];
      }
      @end
      int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"AppDel"); }
    `)

    const els = g.tree[0].elements
    const gradNode = els.find(e => e.gradient)
    const shapeNode = els.find(e => e.shape)
    const textLayerNode = els.find(e => e.textLayer)
    const rotatedNode = els.find(e => e.identifier === 'rotated')
    const checkNode = els.find(e => e.identifier === 'check')

    assert.ok(gradNode, 'CAGradientLayer should emit a gradient display node')
    assert.deepEqual(gradNode.gradient.colors, ['rgba(255,0,0,1)', 'rgba(0,0,255,1)'])
    assert.deepEqual(gradNode.gradient.locations, [0, 1])
    assert.deepEqual(gradNode.gradient.startPoint, { x: 0, y: 0.5 })
    assert.deepEqual(gradNode.gradient.endPoint, { x: 1, y: 0.5 })
    assert.equal(gradNode.gradient.type, 'axial')

    assert.ok(shapeNode, 'CAShapeLayer should emit a shape display node')
    assert.equal(shapeNode.shape.segments.length, 4)
    assert.equal(shapeNode.shape.segments[0][0], 'M')
    assert.equal(shapeNode.shape.segments[3][0], 'Z')
    assert.equal(shapeNode.shape.fillColor, 'rgba(0,204,102,1)')
    assert.equal(shapeNode.shape.strokeColor, 'rgba(0,0,0,1)')
    assert.equal(shapeNode.shape.lineWidth, 3)
    assert.equal(shapeNode.shape.strokeStart, 0.1)
    assert.equal(shapeNode.shape.strokeEnd, 0.9)
    assert.equal(shapeNode.shape.lineCap, 'round')
    assert.equal(shapeNode.shape.lineJoin, 'bevel')
    assert.deepEqual(shapeNode.shape.lineDashPattern, [6, 3])

    assert.ok(textLayerNode, 'CATextLayer should emit a textLayer display node')
    assert.equal(textLayerNode.textLayer.string, 'Vector Label')
    assert.equal(textLayerNode.textLayer.fontSize, 22)
    assert.equal(textLayerNode.textLayer.alignmentMode, 'center')
    assert.equal(textLayerNode.textLayer.foregroundColor, 'rgba(26,51,77,1)')

    assert.deepEqual(rotatedNode.transform, [1.5, 0, 0, 0.75, 0, 0])
    assert.equal(checkNode.text, 'sx=1.50 sy=0.75 t3=2.5,3.0')

    // Verify web/ios-uikit.ts paints all 4 cleanly on Canvas2D
    const calls = { gradients: [], stops: [], dashes: [], transforms: [], strokes: 0, fills: 0, labels: [] }
    const ctx = {
      globalAlpha: 1, fillStyle: '', strokeStyle: '', lineWidth: 1, lineCap: 'butt', lineJoin: 'miter', lineDashOffset: 0,
      save() {}, restore() {}, beginPath() {}, rect() {}, roundRect() {}, clip() {},
      moveTo() {}, lineTo() {}, quadraticCurveTo() {}, bezierCurveTo() {}, closePath() {},
      fill() { calls.fills++ }, stroke() { calls.strokes++ },
      translate() {},
      transform(...args) { calls.transforms.push(args) },
      setLineDash(pat) { if (pat.length) calls.dashes.push(pat) },
      createLinearGradient(...args) {
        calls.gradients.push(args)
        return { addColorStop(o, col) { calls.stops.push([o, col]) } }
      },
    }
    const paint = {
      m: { width: 393, height: 852 }, ctx,
      box() {}, hit() {},
      label(text, x, y, size, weight, color, align) { calls.labels.push({ text, size, color, align }) },
    }
    iosUIKit({ paint, scene: { tree: g.tree, colors: [] }, dark: false, activate: () => {} })

    assert.equal(calls.gradients.length, 1)
    assert.deepEqual(calls.stops, [[0, 'rgba(255,0,0,1)'], [1, 'rgba(0,0,255,1)']])
    assert.deepEqual(calls.dashes, [[6, 3]])
    assert.ok(calls.strokes >= 1 && calls.fills >= 2)
    assert.deepEqual(calls.transforms, [[1.5, 0, 0, 0.75, 0, 0]])
    assert.ok(calls.labels.some(l => l.text === 'Vector Label' && l.size === 22 && l.align === 'center'))
  })

// ---------------------------------------------------------------------------
// 3. UIKit Widgets: UITextField, UIStepper, UIPageControl, UIAlertController
// ---------------------------------------------------------------------------

test('UITextField, UIStepper, UIPageControl, and UIAlertController work end-to-end in ARM64 ObjC and web/ios-uikit.ts',
  { skip: !compiler }, async t => {
    const g = await compileAndLaunch(t, `
      ${commonHeader}
      @interface UITextField : UIView
      @property (copy) NSString *text;
      @property (copy) NSString *placeholder;
      @property BOOL secureTextEntry;
      @property NSInteger borderStyle;
      @property id delegate;
      - (void)addTarget:(id)target action:(SEL)action forControlEvents:(NSUInteger)events;
      @end
      @interface UIStepper : UIView
      @property double value;
      @property double minimumValue;
      @property double maximumValue;
      @property double stepValue;
      @property BOOL wraps;
      - (void)addTarget:(id)target action:(SEL)action forControlEvents:(NSUInteger)events;
      @end
      @interface UIPageControl : UIView
      @property NSInteger numberOfPages;
      @property NSInteger currentPage;
      - (void)addTarget:(id)target action:(SEL)action forControlEvents:(NSUInteger)events;
      @end
      @interface UIAlertAction : NSObject
      + (instancetype)actionWithTitle:(NSString *)title style:(NSInteger)style handler:(void (^)(UIAlertAction *action))handler;
      @property (readonly) NSString *title;
      @end
      @interface UIAlertController : UIViewController
      + (instancetype)alertControllerWithTitle:(NSString *)title message:(NSString *)message preferredStyle:(NSInteger)style;
      - (void)addAction:(UIAlertAction *)action;
      - (void)addTextFieldWithConfigurationHandler:(void (^)(UITextField *tf))handler;
      @end
      @interface UIViewController (AlertPresent)
      - (void)presentViewController:(UIViewController *)vc animated:(BOOL)flag completion:(void (^)(void))completion;
      @end

      @interface WidgetsVC : UIViewController {
        UITextField *passField;
        UIStepper *qtyStepper;
        UIPageControl *pager;
        UILabel *summary;
        NSInteger returnHits;
        NSInteger editingChanges;
        NSString *alertChoice;
      }
      @end
      @implementation WidgetsVC
      - (void)updateSummary {
        summary.text = [NSString stringWithFormat:@"tf=%@ chg=%ld ret=%ld qty=%.0f pg=%ld alert=%@",
          passField.text ? passField.text : @"",
          (long)editingChanges,
          (long)returnHits,
          qtyStepper.value,
          (long)pager.currentPage,
          alertChoice ? alertChoice : @"none"];
      }
      - (void)onTextChanged {
        editingChanges++;
        [self updateSummary];
      }
      - (BOOL)textField:(UITextField *)tf shouldChangeCharactersInRange:(NSRange)range replacementString:(NSString *)string {
        if ([string isEqualToString:@"VETO"]) return NO;
        return YES;
      }
      - (BOOL)textFieldShouldReturn:(UITextField *)tf {
        returnHits++;
        [self updateSummary];
        return YES;
      }
      - (void)onStepperChanged { [self updateSummary]; }
      - (void)onPageChanged { [self updateSummary]; }
      - (void)showAlert {
        UIAlertController *ac = [UIAlertController alertControllerWithTitle:@"Confirm Delete"
                                                                    message:@"Remove item permanently?"
                                                             preferredStyle:1];
        [ac addTextFieldWithConfigurationHandler:^(UITextField *tf) {
          tf.placeholder = @"Reason";
        }];
        [ac addAction:[UIAlertAction actionWithTitle:@"Cancel" style:1 handler:^(UIAlertAction *a) {
          alertChoice = @"cancelled";
          [self updateSummary];
        }]];
        [ac addAction:[UIAlertAction actionWithTitle:@"Delete" style:2 handler:^(UIAlertAction *a) {
          alertChoice = a.title;
          [self updateSummary];
        }]];
        [self presentViewController:ac animated:YES completion:nil];
      }
      - (void)viewDidLoad {
        [super viewDidLoad];
        alertChoice = @"none";
        passField = [[UITextField alloc] initWithFrame:CGRectMake(20, 80, 260, 36)];
        passField.accessibilityIdentifier = @"pass";
        passField.placeholder = @"Password";
        passField.secureTextEntry = YES;
        passField.borderStyle = 3;
        passField.delegate = self;
        [passField addTarget:self action:@selector(onTextChanged) forControlEvents:(1 << 17)];
        [self.view addSubview:passField];

        qtyStepper = [[UIStepper alloc] initWithFrame:CGRectMake(20, 130, 94, 32)];
        qtyStepper.accessibilityIdentifier = @"qty";
        qtyStepper.minimumValue = 0;
        qtyStepper.maximumValue = 6;
        qtyStepper.stepValue = 2;
        qtyStepper.value = 2;
        [qtyStepper addTarget:self action:@selector(onStepperChanged) forControlEvents:(1 << 12)];
        [self.view addSubview:qtyStepper];

        pager = [[UIPageControl alloc] initWithFrame:CGRectMake(20, 180, 120, 28)];
        pager.accessibilityIdentifier = @"pager";
        pager.numberOfPages = 4;
        pager.currentPage = 1;
        [pager addTarget:self action:@selector(onPageChanged) forControlEvents:(1 << 12)];
        [self.view addSubview:pager];

        UIButton *alertBtn = [[UIButton alloc] initWithFrame:CGRectMake(20, 220, 140, 44)];
        alertBtn.accessibilityIdentifier = @"openAlert";
        [alertBtn setTitle:@"Open Alert" forState:UIControlStateNormal];
        [alertBtn addTarget:self action:@selector(showAlert) forControlEvents:UIControlEventTouchUpInside];
        [self.view addSubview:alertBtn];

        summary = [[UILabel alloc] initWithFrame:CGRectMake(20, 280, 340, 30)];
        summary.accessibilityIdentifier = @"summary";
        [self updateSummary];
        [self.view addSubview:summary];
      }
      @end
      @interface AppDel : UIResponder <UIApplicationDelegate> { UIWindow *window; } @end
      @implementation AppDel
      - (void)applicationDidFinishLaunching:(UIApplication *)app {
        window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
        window.rootViewController = [[WidgetsVC alloc] init];
        [window makeKeyAndVisible];
      }
      @end
      int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"AppDel"); }
    `)

    const byId = id => g.tree[0].elements.find(e => e.identifier === id)

    // 1. UITextField editing sync + delegate veto + submit
    const tf = byId('pass')
    assert.equal(tf.kind, 'secure')
    assert.equal(tf.controlKind, 'textfield')
    assert.equal(tf.placeholder, 'Password')
    assert.equal(tf.secure, true)

    g.input(tf.action, 'Hunter2')
    assert.equal(byId('pass').value, 'Hunter2')
    assert.equal(byId('summary').text, 'tf=Hunter2 chg=1 ret=0 qty=2 pg=1 alert=none')

    // Delegate vetoes "VETO"
    g.input(tf.action, 'VETO')
    assert.equal(byId('pass').value, 'Hunter2', 'delegate returning NO should veto text change')

    // Submit triggers textFieldShouldReturn:
    g.editUIKitTextField(tf.action, 'Hunter2', true)
    assert.equal(byId('summary').text, 'tf=Hunter2 chg=1 ret=1 qty=2 pg=1 alert=none')

    // 2. UIStepper + / - actions and clamping
    const stepper = byId('qty')
    assert.equal(stepper.controlKind, 'stepper')
    assert.equal(stepper.value, 2)
    g.activate(stepper.plusAction)
    g.activate(stepper.plusAction)
    g.activate(stepper.plusAction) // clamped at max 6
    assert.equal(byId('qty').value, 6)
    g.activate(stepper.minusAction)
    assert.equal(byId('qty').value, 4)

    // 3. UIPageControl direct page & wrap
    const pager = byId('pager')
    assert.equal(pager.controlKind, 'pagecontrol')
    assert.equal(pager.numberOfPages, 4)
    assert.equal(pager.currentPage, 1)
    g.activate(pager.pageActions[3])
    assert.equal(byId('pager').currentPage, 3)
    g.activate(byId('pager').action) // wraps 3 -> 0
    assert.equal(byId('pager').currentPage, 0)

    // Verify web/ios-uikit.ts paints all 3 widgets with interactive hit targets
    const hits = [], labels = []
    const paint = {
      m: { width: 393, height: 852 },
      ctx: {
        globalAlpha: 1, save() {}, restore() {}, beginPath() {}, rect() {}, roundRect() {}, clip() {},
        moveTo() {}, lineTo() {}, stroke() {}, arc() {}, fill() {},
      },
      box() {},
      label(text) { labels.push(text) },
      hit(label, x, y, w, h, perform) { hits.push({ label, x, y, w, h, perform }) },
    }
    iosUIKit({ paint, scene: { tree: g.tree, colors: [] }, dark: false, activate: id => g.activate(id), focus: () => {} })
    assert.ok(labels.includes('•••••••'), 'secureTextEntry should mask value with bullets')
    assert.ok(hits.some(h => h.label.includes('−')) && hits.some(h => h.label.includes('+')), 'stepper should expose - and + hit targets')
    assert.ok(hits.some(h => h.label === 'Page 1'), 'page control should expose dot hit targets')

    // 4. UIAlertController presentation, Canvas rendering, and retained handler execution
    g.activate(byId('openAlert').action)
    const alert = g.tree[0].alert
    assert.ok(alert, 'UIAlertController should emit page.alert')
    assert.equal(alert.title, 'Confirm Delete')
    assert.equal(alert.message, 'Remove item permanently?')
    assert.equal(alert.elements.filter(e => e.controlKind === 'textfield').length, 1)
    const deleteBtn = alert.elements.find(e => e.title === 'Delete')
    assert.equal(deleteBtn.role, 'destructive')

    // When alert is presented, web/ios-uikit.ts registers ONLY alert hits (blocking background controls)
    const alertHits = []
    const alertPaint = { ...paint, hit(label, x, y, w, h, perform) { alertHits.push({ label, perform }) } }
    iosUIKit({ paint: alertPaint, scene: { tree: g.tree, colors: [] }, dark: false, activate: id => g.activate(id), focus: () => {} })
    assert.ok(alertHits.some(h => h.label === 'Delete') && alertHits.some(h => h.label === 'Cancel'))
    assert.ok(!alertHits.some(h => h.label.includes('+')), 'background stepper hit must be blocked while alert is visible')

    // Tap Delete -> dismisses alert and executes retained ObjC handler block!
    alertHits.find(h => h.label === 'Delete').perform()
    assert.equal(g.tree[0].alert, undefined, 'alert should dismiss after action tap')
    assert.equal(byId('summary').text, 'tf=Hunter2 chg=1 ret=1 qty=4 pg=0 alert=Delete')
  })

// ---------------------------------------------------------------------------
// 4. UIScrollView Interactive Scroll in UIKit Mode (ARM64 + web/ios.ts)
// ---------------------------------------------------------------------------

test('UIScrollView updates contentOffset on interactive scrollGeometry and web/ios.ts forwards wheel/drag deltas in UIKit mode',
  { skip: !compiler }, async t => {
    const g = await compileAndLaunch(t, `
      ${commonHeader}
      @interface UIScrollView : UIView
      @property CGSize contentSize;
      @property CGPoint contentOffset;
      @property id delegate;
      @end

      @interface ScrollVC : UIViewController {
        UIScrollView *scroll;
        UILabel *item;
        UILabel *hud;
      }
      @end
      @implementation ScrollVC
      - (void)scrollViewDidScroll:(UIScrollView *)sv {
        CGPoint off = sv.contentOffset;
        hud.text = [NSString stringWithFormat:@"y=%.0f", off.y];
      }
      - (void)viewDidLoad {
        [super viewDidLoad];
        scroll = [[UIScrollView alloc] initWithFrame:CGRectMake(0, 100, 393, 300)];
        scroll.contentSize = (CGSize){ 393, 900 };
        scroll.delegate = self;
        [self.view addSubview:scroll];

        item = [[UILabel alloc] initWithFrame:CGRectMake(16, 500, 200, 30)];
        item.accessibilityIdentifier = @"item";
        item.text = @"Row 20";
        [scroll addSubview:item];

        hud = [[UILabel alloc] initWithFrame:CGRectMake(16, 60, 200, 30)];
        hud.accessibilityIdentifier = @"hud";
        hud.text = @"y=0";
        [self.view addSubview:hud];
      }
      @end
      @interface AppDel : UIResponder <UIApplicationDelegate> { UIWindow *window; } @end
      @implementation AppDel
      - (void)applicationDidFinishLaunching:(UIApplication *)app {
        window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
        window.rootViewController = [[ScrollVC alloc] init];
        [window makeKeyAndVisible];
      }
      @end
      int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"AppDel"); }
    `)

    const byId = id => g.tree[0].elements.find(e => e.identifier === id)
    assert.equal(g.tree[0].scrollViews?.length, 1)
    const sv = g.tree[0].scrollViews[0]
    assert.deepEqual(sv.contentSize, { width: 393, height: 900 })
    assert.equal(byId('item').bounds.y, 600) // scroll.y (100) + item.y (500)
    assert.ok(g.modifiers.some(m => m.name === 'scrollGeometry'), 'UIKit scrollView should register scrollGeometry listener')

    // Scroll via updateScrollGeometry (same entry point ios-worker.mjs calls!)
    g.updateScrollGeometry({ viewId: sv.id, deltaX: 0, deltaY: 180, offsetX: 0, offsetY: 180, phase: 'interacting' })
    assert.equal(byId('item').bounds.y, 420) // 600 - 180
    assert.equal(byId('hud').text, 'y=180')

    // Clamps to maxY = contentSize.height (900) - frame.height (300) = 600
    g.updateScrollGeometry({ viewId: sv.id, deltaX: 0, deltaY: 2000, offsetX: 0, offsetY: 2180, phase: 'interacting' })
    assert.equal(byId('item').bounds.y, 0) // 600 - 600
    assert.equal(byId('hud').text, 'y=600')

    // Verify scrollViewTarget + web/ios.ts Session forwards wheel & drag in UIKit mode
    const scene = { tree: g.tree, colors: [] }
    assert.equal(scrollViewTarget(scene, { x: 100, y: 200 })?.id, sv.id)

    const posted = []
    class MockWorker {
      onmessage = null
      onerror = null
      postMessage(msg) {
        posted.push(msg)
        if (msg.type === 'start') {
          queueMicrotask(() => this.onmessage?.({
            data: {
              type: 'frame', epoch: msg.options.epoch,
              tree: [{
                type: 'ScrollVC', framework: 'UIKit', elements: [],
                scrollViews: [{ id: sv.id, bounds: { x: 0, y: 100, width: 393, height: 300 }, contentSize: { width: 393, height: 900 }, contentOffset: { x: 0, y: 0 }, scrollEnabled: true }],
              }],
              colors: [],
              diagnostics: { entry: 'main', guest: 'ScrollVC', translatedInstructions: 0, blocks: 0, calls: 0, views: [], services: 0, windows: [], startupMs: 1, ms: 1, bindings: 0, rebases: 0, oil: { layout: 0, hash: 0 }, phase: 'running' },
              events: [],
            },
          }))
        }
      }
      terminate() {}
    }
    const makeEl = () => ({
      style: {}, setAttribute() {}, removeAttribute() {}, append() {}, appendChild() {}, replaceChildren() {},
      remove() {}, addEventListener() {}, removeEventListener() {}, focus() {}, blur() {},
      getContext: () => ({
        setTransform() {}, clearRect() {}, save() {}, restore() {}, beginPath() {}, rect() {},
        roundRect() {}, clip() {}, fill() {}, stroke() {}, moveTo() {}, lineTo() {}, arc() {},
        fillText() {}, measureText: () => ({ width: 8 }), drawImage() {},
      }),
      width: 393, height: 852, value: '', autocomplete: '',
    })
    const fakeProgram = new Uint8Array([5, 6, 7, 8])
    const programHash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', fakeProgram)), b => b.toString(16).padStart(2, '0')).join('')
    const sandbox = {
      URL, TextEncoder, TextDecoder, crypto, Worker: MockWorker,
      sessionStorage: { getItem: () => null, setItem() {} },
      document: { createElement: makeEl, hidden: false, addEventListener() {}, removeEventListener() {} },
      window: { setTimeout, clearTimeout, setInterval, clearInterval, matchMedia: () => ({ matches: true }) },
      setTimeout, clearTimeout, setInterval, clearInterval,
      requestAnimationFrame: cb => setTimeout(cb, 0),
      cancelAnimationFrame: id => clearTimeout(id),
      fetch: async () => ({ ok: true, status: 200, arrayBuffer: async () => fakeProgram.slice().buffer, json: async () => ({}) }),
      performance: globalThis.performance ?? { now: () => Date.now() },
    }
    const iosBundle = runInNewContext(buildSync({
      entryPoints: ['web/ios.ts'], bundle: true, format: 'iife', globalName: 'iosMod', write: false,
    }).outputFiles[0].text + ';iosMod', sandbox)

    let resolveReady
    const readyPromise = new Promise(res => { resolveReady = res })
    const session = iosBundle.ios({
      app: { id: 'scroll-demo', version: '1.0', title: 'Scroll', bundle: 'app.scroll', source: '', engine: 'ios', targets: ['ios'], hashes: { program: programHash } },
      mount: makeEl(),
      device: { id: 'iphone-18-pro', os: 'ios' },
      display: { px: 1179, py: 2556, width: 393, height: 852, left: 0, top: 59, right: 0, bottom: 34, scale: 3, radius: 44, pad: false, landscape: false, open: false, rotated: false },
      muted: false, dark: false,
      ready: () => resolveReady(), frame() {}, source() {}, error() {}, notice() {}, home() {}, request() {}, post() {}, log() {},
    })
    try {
      await readyPromise
      // Wheel scroll inside scroll view bounds
      session.scroll(120, 0, { x: 100 * 3, y: 200 * 3 })
      // Touch drag inside scroll view bounds (finger moves up by 50pt -> scrolls down by +50pt)
      session.touch('down', { x: 100 * 3, y: 250 * 3 })
      session.touch('move', { x: 100 * 3, y: 200 * 3 })
      session.touch('up', { x: 100 * 3, y: 200 * 3 })

      const scrollMsgs = posted.filter(m => m.type === 'scrollGeometry')
      assert.ok(scrollMsgs.length >= 2, `expected wheel + drag scrollGeometry messages, got ${scrollMsgs.length}`)
      assert.equal(scrollMsgs[0].geometry.viewId, sv.id)
      assert.equal(scrollMsgs[0].geometry.deltaY, 120)
      assert.equal(scrollMsgs[0].geometry.offsetY, 120)
      assert.equal(scrollMsgs[1].geometry.viewId, sv.id)
      assert.equal(scrollMsgs[1].geometry.deltaY, 50)
      assert.equal(scrollMsgs[1].geometry.offsetY, 170)
    } finally {
      session.dispose()
    }
  })
