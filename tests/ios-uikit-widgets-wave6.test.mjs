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

async function compileAndLaunch(t, body, display = { width: 393, height: 852, top: 59, left: 0, bottom: 34, right: 0, scale: 2 }) {
  const dir = await mkdtemp(join(tmpdir(), 'web-sim-w6-uikit-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const source = join(dir, 'App.m')
  await writeFile(source, body)
  const binary = await compileUIKit(source, { debug: true })
  const g = new Views(uc, binary, { oil, display })
  t.after(() => g.close())
  g.launch()
  return g
}

function makeMockPaint(width = 393, height = 852) {
  const ops = []
  const hits = []
  const labels = []
  const boxes = []
  const glasses = []
  const drawnImages = []
  const ctx = {
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    lineDashOffset: 0,
    font: '',
    textAlign: 'left',
    textBaseline: 'middle',
    save: () => ops.push(['save']),
    restore: () => ops.push(['restore']),
    beginPath: () => ops.push(['beginPath']),
    closePath: () => ops.push(['closePath']),
    rect: (...a) => ops.push(['rect', ...a]),
    roundRect: (...a) => ops.push(['roundRect', ...a]),
    arc: (...a) => ops.push(['arc', ...a]),
    moveTo: (...a) => ops.push(['moveTo', ...a]),
    lineTo: (...a) => ops.push(['lineTo', ...a]),
    clip: () => ops.push(['clip']),
    fill: () => ops.push(['fill', ctx.fillStyle]),
    stroke: () => ops.push(['stroke', ctx.strokeStyle, ctx.lineWidth]),
    fillRect: (...a) => ops.push(['fillRect', ...a, ctx.fillStyle]),
    fillText: (t, x, y) => ops.push(['fillText', t, x, y]),
    measureText: t => ({ width: String(t).length * 7 }),
    translate: (...a) => ops.push(['translate', ...a]),
    transform: (...a) => ops.push(['transform', ...a]),
    setLineDash: d => ops.push(['setLineDash', d]),
    createLinearGradient: (...a) => {
      const stops = []
      const grad = { type: 'linear', args: a, stops, addColorStop: (o, c) => stops.push([o, c]) }
      ops.push(['linearGradient', a])
      return grad
    },
    drawImage: (img, x, y, w, h) => {
      drawnImages.push({ img, x, y, w, h })
      ops.push(['drawImage', x, y, w, h])
    },
  }
  const paint = {
    ctx,
    m: { width, height, px: width, py: height, top: 0, bottom: 0, left: 0, right: 0, scale: 1 },
    box: (x, y, w, h, r, color) => boxes.push({ x, y, w, h, r, color }),
    label: (text, x, y, size, weight, color, align) => labels.push({ text, x, y, size, weight, color, align }),
    glass: (x, y, w, h, r, dark, elev, opts) => glasses.push({ x, y, w, h, r, dark, elev, opts }),
    image: (img, x, y, w, h) => drawnImages.push({ img, x, y, w, h }),
    hit: (label, x, y, w, h, perform) => hits.push({ label, x, y, w, h, perform }),
    save: () => ctx.save(),
    restore: () => ctx.restore(),
  }
  return { paint, ops, hits, labels, boxes, glasses, drawnImages }
}

const commonHeader = `
#import "Declarations.h"
#define NO ((BOOL)0)
#define YES ((BOOL)1)
static inline CGPoint CGPointMake(CGFloat x, CGFloat y) { return (CGPoint){x, y}; }
static inline CGSize CGSizeMake(CGFloat w, CGFloat h) { return (CGSize){w, h}; }
static inline UIEdgeInsets UIEdgeInsetsMake(CGFloat t, CGFloat l, CGFloat b, CGFloat r) {
  return (UIEdgeInsets){t, l, b, r};
}
enum {
  UIControlEventValueChanged = 1 << 12,
  UICollectionViewScrollDirectionVertical = 0,
  UICollectionViewScrollDirectionHorizontal = 1,
  UIDatePickerModeTime = 0,
  UIDatePickerModeDate = 1,
  UIDatePickerModeDateAndTime = 2,
  UIDatePickerModeCountDownTimer = 3,
  UIBlurEffectStyleExtraLight = 0,
  UIBlurEffectStyleLight = 1,
  UIBlurEffectStyleDark = 2,
  UIBlurEffectStyleRegular = 4,
  UIBlurEffectStyleProminent = 5,
  UIBlurEffectStyleSystemUltraThinMaterial = 6,
  UIBlurEffectStyleSystemMaterial = 8,
  UIBlurEffectStyleSystemMaterialDark = 18,
};

@interface NSArray<ObjectType> : NSObject
+ (instancetype)arrayWithObjects:(const ObjectType *)objects count:(NSUInteger)cnt;
@property(readonly) NSUInteger count;
- (ObjectType)objectAtIndex:(NSUInteger)index;
@end

@interface NSIndexPath : NSObject
+ (instancetype)indexPathForItem:(NSInteger)item inSection:(NSInteger)section;
@property(nonatomic, readonly) NSInteger section;
@property(nonatomic, readonly) NSInteger item;
@property(nonatomic, readonly) NSInteger row;
@end

@interface NSDate : NSObject
+ (instancetype)date;
+ (instancetype)dateWithTimeIntervalSince1970:(double)secs;
+ (instancetype)dateWithTimeIntervalSinceReferenceDate:(double)ti;
@property(readonly) double timeIntervalSince1970;
@property(readonly) double timeIntervalSinceReferenceDate;
@end

@interface NSURL : NSObject
+ (instancetype)URLWithString:(NSString *)str;
@end

@interface UIColor (Wave6)
+ (UIColor *)redColor;
+ (UIColor *)greenColor;
+ (UIColor *)blueColor;
+ (UIColor *)whiteColor;
+ (UIColor *)blackColor;
+ (UIColor *)grayColor;
@end

@interface UIView (Wave6)
@property(nonatomic) BOOL clipsToBounds;
- (void)setNeedsDisplay;
@end

@interface CALayer (Wave6)
- (void)setNeedsDisplay;
@end

@interface UIScrollView : UIView
@property(nonatomic) CGSize contentSize;
@property(nonatomic) CGPoint contentOffset;
@property(nonatomic, assign) id delegate;
@end

@interface UICollectionViewLayout : NSObject
- (void)invalidateLayout;
@end

@interface UICollectionViewFlowLayout : UICollectionViewLayout
@property(nonatomic) CGSize itemSize;
@property(nonatomic) CGFloat minimumInteritemSpacing;
@property(nonatomic) CGFloat minimumLineSpacing;
@property(nonatomic) UIEdgeInsets sectionInset;
@property(nonatomic) NSInteger scrollDirection;
@end

@interface UICollectionViewCell : UIView
@property(nonatomic, readonly) UIView *contentView;
@property(nonatomic, readonly, copy) NSString *reuseIdentifier;
@end

@interface UICollectionView : UIScrollView
- (instancetype)initWithFrame:(CGRect)frame collectionViewLayout:(UICollectionViewLayout *)layout;
@property(nonatomic, strong) UICollectionViewLayout *collectionViewLayout;
@property(nonatomic, assign) id dataSource;
- (void)registerClass:(Class)cellClass forCellWithReuseIdentifier:(NSString *)identifier;
- (UICollectionViewCell *)dequeueReusableCellWithReuseIdentifier:(NSString *)identifier forIndexPath:(NSIndexPath *)indexPath;
- (void)reloadData;
- (NSInteger)numberOfSections;
- (NSInteger)numberOfItemsInSection:(NSInteger)section;
- (NSIndexPath *)indexPathForItemAtPoint:(CGPoint)point;
- (UICollectionViewCell *)cellForItemAtIndexPath:(NSIndexPath *)indexPath;
@end

@interface UISearchBar : UIView
@property(nonatomic, copy) NSString *text;
@property(nonatomic, copy) NSString *placeholder;
@property(nonatomic) BOOL showsCancelButton;
@property(nonatomic, assign) id delegate;
@end

@interface UIDatePicker : UIControl
@property(nonatomic, strong) NSDate *date;
- (void)setDate:(NSDate *)date animated:(BOOL)animated;
@property(nonatomic) NSInteger datePickerMode;
@property(nonatomic, strong) NSDate *minimumDate;
@property(nonatomic, strong) NSDate *maximumDate;
@property(nonatomic) double countDownDuration;
@end

@interface UIVisualEffect : NSObject
@end

@interface UIBlurEffect : UIVisualEffect
+ (UIBlurEffect *)effectWithStyle:(NSInteger)style;
@end

@interface UIVibrancyEffect : UIVisualEffect
+ (UIVibrancyEffect *)effectForBlurEffect:(UIBlurEffect *)blurEffect;
@end

@interface UIVisualEffectView : UIView
- (instancetype)initWithEffect:(UIVisualEffect *)effect;
@property(nonatomic, copy) UIVisualEffect *effect;
@property(nonatomic, readonly) UIView *contentView;
@end

@interface UIActivityViewController : UIViewController
- (instancetype)initWithActivityItems:(NSArray *)activityItems applicationActivities:(NSArray *)applicationActivities;
@property(nonatomic, copy) void (^completionWithItemsHandler)(NSString *activityType, BOOL completed, NSArray *returnedItems, id activityError);
@end

@interface UIViewController (Present)
- (void)presentViewController:(UIViewController *)vc animated:(BOOL)flag completion:(void (^)(void))completion;
- (void)dismissViewControllerAnimated:(BOOL)flag completion:(void (^)(void))completion;
@end

typedef void *CGContextRef;
extern CGContextRef UIGraphicsGetCurrentContext(void);
extern void CGContextSetRGBFillColor(CGContextRef c, CGFloat r, CGFloat g, CGFloat b, CGFloat a);
extern void CGContextFillRect(CGContextRef c, CGRect rect);
extern void UIRectFill(CGRect rect);
`

// ---------------------------------------------------------------------------
// 1. UICollectionView Vertical Multi-Column Grid + Cell Selection + Hit Test
// ---------------------------------------------------------------------------

test('UICollectionView arranges cells in a multi-column flow grid, resolves indexPathForItemAtPoint:, dispatches didSelectItemAtIndexPath:, and reloads',
  { skip: !compiler }, async t => {
    const g = await compileAndLaunch(t, `
      ${commonHeader}
      @interface GridCell : UICollectionViewCell {
        UILabel *_title;
      }
      @property(nonatomic, readonly) UILabel *title;
      @end
      @implementation GridCell
      - (instancetype)initWithFrame:(CGRect)frame {
        self = [super initWithFrame:frame];
        _title = [[UILabel alloc] initWithFrame:CGRectMake(4, 4, frame.size.width - 8, frame.size.height - 8)];
        _title.textAlignment = 1;
        [self.contentView addSubview:_title];
        self.backgroundColor = [UIColor colorWithRed:0.9 green:0.95 blue:1.0 alpha:1.0];
        return self;
      }
      - (UILabel *)title { return _title; }
      @end

      @interface GridVC : UIViewController {
        UICollectionView *cv;
        UILabel *status;
        UILabel *probe;
        NSInteger sec0Count;
      }
      @end
      @implementation GridVC
      - (void)viewDidLoad {
        sec0Count = 5;
        self.view.backgroundColor = [UIColor whiteColor];
        status = [[UILabel alloc] initWithFrame:CGRectMake(16, 20, 360, 28)];
        status.text = @"selected:none";
        [self.view addSubview:status];

        probe = [[UILabel alloc] initWithFrame:CGRectMake(16, 52, 360, 28)];
        [self.view addSubview:probe];

        UICollectionViewFlowLayout *layout = [[UICollectionViewFlowLayout alloc] init];
        layout.itemSize = CGSizeMake(100, 80);
        layout.minimumInteritemSpacing = 12;
        layout.minimumLineSpacing = 16;
        layout.sectionInset = UIEdgeInsetsMake(10, 16, 10, 16);
        layout.scrollDirection = UICollectionViewScrollDirectionVertical;

        cv = [[UICollectionView alloc] initWithFrame:CGRectMake(10, 90, 360, 400) collectionViewLayout:layout];
        cv.dataSource = self;
        cv.delegate = self;
        [cv registerClass:[GridCell class] forCellWithReuseIdentifier:@"tile"];
        [self.view addSubview:cv];
        [cv reloadData];

        NSIndexPath *hitA = [cv indexPathForItemAtPoint:CGPointMake(140, 20)];
        NSIndexPath *hitB = [cv indexPathForItemAtPoint:CGPointMake(140, 120)];
        NSIndexPath *miss = [cv indexPathForItemAtPoint:CGPointMake(120, 20)];
        probe.text = [NSString stringWithFormat:@"sec=%ld n0=%ld n1=%ld hitA=%ld:%ld hitB=%ld:%ld miss=%d",
          (long)[cv numberOfSections],
          (long)[cv numberOfItemsInSection:0],
          (long)[cv numberOfItemsInSection:1],
          (long)hitA.section, (long)hitA.item,
          (long)hitB.section, (long)hitB.item,
          miss == nil ? 1 : 0];

        UIButton *reloadBtn = [UIButton buttonWithType:1];
        reloadBtn.frame = CGRectMake(16, 520, 140, 40);
        [reloadBtn setTitle:@"Grow" forState:0];
        [reloadBtn addTarget:self action:@selector(grow) forControlEvents:64];
        [self.view addSubview:reloadBtn];
      }
      - (void)grow {
        sec0Count = 6;
        [cv reloadData];
        probe.text = [NSString stringWithFormat:@"after=%ld", (long)[cv numberOfItemsInSection:0]];
      }
      - (NSInteger)numberOfSectionsInCollectionView:(UICollectionView *)collectionView {
        return 2;
      }
      - (NSInteger)collectionView:(UICollectionView *)collectionView numberOfItemsInSection:(NSInteger)section {
        return section == 0 ? sec0Count : 2;
      }
      - (UICollectionViewCell *)collectionView:(UICollectionView *)collectionView cellForItemAtIndexPath:(NSIndexPath *)indexPath {
        GridCell *cell = (GridCell *)[collectionView dequeueReusableCellWithReuseIdentifier:@"tile" forIndexPath:indexPath];
        cell.title.text = [NSString stringWithFormat:@"S%ld-I%ld", (long)indexPath.section, (long)indexPath.item];
        return cell;
      }
      - (void)collectionView:(UICollectionView *)collectionView didSelectItemAtIndexPath:(NSIndexPath *)indexPath {
        status.text = [NSString stringWithFormat:@"selected:%ld:%ld", (long)indexPath.section, (long)indexPath.item];
      }
      @end

      @interface AppDelegate : NSObject { UIWindow *window; } @end
      @implementation AppDelegate
      - (BOOL)application:(UIApplication *)app didFinishLaunchingWithOptions:(id)opts {
        window = [[UIWindow alloc] initWithFrame:[[UIScreen mainScreen] bounds]];
        window.rootViewController = [[GridVC alloc] init];
        [window makeKeyAndVisible];
        return YES;
      }
      @end
      int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"AppDelegate"); }
    `)

    const page = g.tree[0]
    assert.equal(page.framework, 'UIKit')

    // Verify probe: 2 sections (5 + 2 items), hitA at (140,20) = (0,1), hitB at (140,120) = (0,4), gutter (120,20) = nil
    const probeNode = page.elements.find(e => e.text?.startsWith('sec='))
    assert.equal(probeNode?.text, 'sec=2 n0=5 n1=2 hitA=0:1 hitB=0:4 miss=1')

    // Verify exact multi-column grid coordinates (cv starts at x=10, y=90; inset left=16, top=10; item=100x80; inter=12, line=16)
    // Row 0: x = 10+16=26, 10+128=138, 10+240=250 at y = 90+10=100
    // Row 1: x = 26, 138 at y = 90+10+80+16=196
    // Section 1 starts at y = 90 + (10 + 80 + 16 + 80 + 10) + 10 = 296
    const tileLabel = txt => page.elements.find(e => e.text === txt)
    assert.equal(tileLabel('S0-I0')?.bounds.x, 30)  // cell.x(26) + label.x(4)
    assert.equal(tileLabel('S0-I0')?.bounds.y, 104) // cell.y(100) + label.y(4)
    assert.equal(tileLabel('S0-I1')?.bounds.x, 142) // cell.x(138) + 4
    assert.equal(tileLabel('S0-I1')?.bounds.y, 104)
    assert.equal(tileLabel('S0-I2')?.bounds.x, 254) // cell.x(250) + 4
    assert.equal(tileLabel('S0-I2')?.bounds.y, 104)
    assert.equal(tileLabel('S0-I3')?.bounds.x, 30)  // wrapped to row 2
    assert.equal(tileLabel('S0-I3')?.bounds.y, 200) // cell.y(196) + 4
    assert.equal(tileLabel('S0-I4')?.bounds.x, 142)
    assert.equal(tileLabel('S0-I4')?.bounds.y, 200)
    assert.equal(tileLabel('S1-I0')?.bounds.x, 30)  // section 1 starts below section 0 insetBottom + insetTop
    assert.equal(tileLabel('S1-I0')?.bounds.y, 300) // cell.y(296) + 4

    // Render in web/ios-uikit.ts and tap cell S0-I4 (bounds x=138, y=196, 100x80)
    const cellNodes = page.elements.filter(e => e.kind === 'view' && e.action && e.bounds?.width === 100 && e.bounds?.height === 80)
    assert.equal(cellNodes.length, 7)
    const { paint, hits } = makeMockPaint()
    const activated = []
    iosUIKit({
      paint, scene: { tree: g.tree, colors: [] }, dark: false,
      images: {}, scroll: 0, repaint: () => {},
      activate: id => { activated.push(id); g.activateUIKit(id) },
    })
    const hitS0I4 = hits.find(h => h.x === 138 && h.y === 196 && h.w === 100 && h.h === 80)
    assert.ok(hitS0I4, 'expected hit target for cell (0,4)')
    hitS0I4.perform()
    assert.equal(activated.length, 1)
    assert.equal(g.tree[0].elements.find(e => e.text?.startsWith('selected:'))?.text, 'selected:0:4')

    // Tap Grow button -> reloadData updates section 0 count to 6
    const growBtn = g.tree[0].elements.find(e => e.kind === 'button' && e.children?.[0]?.text === 'Grow')
    assert.ok(growBtn?.action)
    g.activateUIKit(growBtn.action)
    assert.equal(g.tree[0].elements.find(e => e.text === 'after=6')?.text, 'after=6')
    assert.ok(g.tree[0].elements.find(e => e.text === 'S0-I5'))
  })

// ---------------------------------------------------------------------------
// 2. UICollectionView Horizontal Flow Layout + ScrollView Integration
// ---------------------------------------------------------------------------

test('UICollectionView supports horizontal scrollDirection, delegate sizeForItemAtIndexPath:, and scrollView scrolling',
  { skip: !compiler }, async t => {
    const g = await compileAndLaunch(t, `
      ${commonHeader}
      @interface HVC : UIViewController {
        UICollectionView *cv;
      }
      @end
      @implementation HVC
      - (void)viewDidLoad {
        UICollectionViewFlowLayout *layout = [[UICollectionViewFlowLayout alloc] init];
        layout.itemSize = CGSizeMake(120, 100);
        layout.minimumLineSpacing = 10;
        layout.sectionInset = UIEdgeInsetsMake(10, 12, 10, 12);
        layout.scrollDirection = UICollectionViewScrollDirectionHorizontal;

        cv = [[UICollectionView alloc] initWithFrame:CGRectMake(0, 100, 300, 120) collectionViewLayout:layout];
        cv.dataSource = self;
        cv.delegate = self;
        [cv registerClass:[UICollectionViewCell class] forCellWithReuseIdentifier:@"h"];
        [self.view addSubview:cv];
        [cv reloadData];
      }
      - (NSInteger)collectionView:(UICollectionView *)collectionView numberOfItemsInSection:(NSInteger)section {
        return 4;
      }
      - (CGSize)collectionView:(UICollectionView *)collectionView layout:(UICollectionViewLayout *)layout sizeForItemAtIndexPath:(NSIndexPath *)indexPath {
        return indexPath.item == 0 ? CGSizeMake(140, 100) : CGSizeMake(100, 100);
      }
      - (UICollectionViewCell *)collectionView:(UICollectionView *)collectionView cellForItemAtIndexPath:(NSIndexPath *)indexPath {
        UICollectionViewCell *cell = [collectionView dequeueReusableCellWithReuseIdentifier:@"h" forIndexPath:indexPath];
        UILabel *lbl = [[UILabel alloc] initWithFrame:CGRectMake(0, 0, 80, 30)];
        lbl.text = [NSString stringWithFormat:@"H%ld", (long)indexPath.item];
        [cell.contentView addSubview:lbl];
        return cell;
      }
      @end

      @interface AppDelegate : NSObject { UIWindow *window; } @end
      @implementation AppDelegate
      - (BOOL)application:(UIApplication *)app didFinishLaunchingWithOptions:(id)opts {
        window = [[UIWindow alloc] initWithFrame:[[UIScreen mainScreen] bounds]];
        window.rootViewController = [[HVC alloc] init];
        [window makeKeyAndVisible];
        return YES;
      }
      @end
      int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"AppDelegate"); }
    `)

    const page = g.tree[0]
    // Item 0: x=12 (width 140), Item 1: x=12+140+10=162 (width 100), Item 2: x=272, Item 3: x=382
    assert.equal(page.elements.find(e => e.text === 'H0')?.bounds.x, 12)
    assert.equal(page.elements.find(e => e.text === 'H1')?.bounds.x, 162)
    assert.equal(page.elements.find(e => e.text === 'H2')?.bounds.x, 272)
    assert.equal(page.elements.find(e => e.text === 'H3')?.bounds.x, 382)

    // Registered as horizontal scrollView (contentSize.width = 12 + 140 + 10 + 100 + 10 + 100 + 10 + 100 + 12 = 494 > 300)
    const sv = scrollViewTarget({ tree: g.tree, colors: [] }, { x: 100, y: 150 })
    assert.ok(sv)
    assert.equal(sv.contentSize.width, 494)
    assert.equal(g.scrollUIKit(0, 80, { x: 100, y: 150 }), true)
    assert.equal(g.tree[0].elements.find(e => e.text === 'H0')?.bounds.x, 12 - 80)
  })

// ---------------------------------------------------------------------------
// 3. UISearchBar Delegate Callbacks & iOS Pill Rendering
// ---------------------------------------------------------------------------

test('UISearchBar fires textDidChange:, searchBarSearchButtonClicked:, and searchBarCancelButtonClicked: and renders pill UI',
  { skip: !compiler }, async t => {
    const g = await compileAndLaunch(t, `
      ${commonHeader}
      @interface SearchVC : UIViewController {
        UISearchBar *bar;
        UILabel *logLabel;
      }
      @end
      @implementation SearchVC
      - (void)viewDidLoad {
        bar = [[UISearchBar alloc] initWithFrame:CGRectMake(12, 80, 369, 48)];
        bar.placeholder = @"Filter cities";
        bar.showsCancelButton = YES;
        bar.delegate = self;
        [self.view addSubview:bar];

        logLabel = [[UILabel alloc] initWithFrame:CGRectMake(16, 150, 360, 32)];
        logLabel.text = @"idle";
        [self.view addSubview:logLabel];
      }
      - (void)searchBar:(UISearchBar *)searchBar textDidChange:(NSString *)searchText {
        logLabel.text = [NSString stringWithFormat:@"change:%@", searchText];
      }
      - (void)searchBarSearchButtonClicked:(UISearchBar *)searchBar {
        logLabel.text = [NSString stringWithFormat:@"search:%@", searchBar.text];
      }
      - (void)searchBarCancelButtonClicked:(UISearchBar *)searchBar {
        searchBar.text = @"";
        logLabel.text = @"cancelled";
      }
      @end

      @interface AppDelegate : NSObject { UIWindow *window; } @end
      @implementation AppDelegate
      - (BOOL)application:(UIApplication *)app didFinishLaunchingWithOptions:(id)opts {
        window = [[UIWindow alloc] initWithFrame:[[UIScreen mainScreen] bounds]];
        window.rootViewController = [[SearchVC alloc] init];
        [window makeKeyAndVisible];
        return YES;
      }
      @end
      int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"AppDelegate"); }
    `)

    const sbNode = g.tree[0].elements.find(e => e.controlKind === 'searchbar')
    assert.ok(sbNode)
    assert.equal(sbNode.kind, 'field')
    assert.equal(sbNode.placeholder, 'Filter cities')
    assert.equal(sbNode.showsCancelButton, true)
    assert.ok(sbNode.action > 0)
    assert.ok(sbNode.cancelAction > 0)

    // Render in web/ios-uikit.ts
    const { paint, hits, labels, boxes } = makeMockPaint()
    let focusedNode = null
    iosUIKit({
      paint, scene: { tree: g.tree, colors: [] }, dark: false,
      images: {}, scroll: 0, repaint: () => {},
      focus: n => { focusedNode = n },
      activate: id => g.activateUIKit(id),
    })
    assert.ok(boxes.some(b => b.r >= 12), 'expected pill box radius')
    assert.ok(labels.some(l => l.text === 'Filter cities'))
    assert.ok(labels.some(l => l.text === 'Cancel'))
    const searchHit = hits.find(h => h.label === 'Filter cities')
    const cancelHit = hits.find(h => h.label === 'Cancel')
    assert.ok(searchHit && cancelHit)
    searchHit.perform()
    assert.equal(focusedNode?.controlKind, 'searchbar')

    // Type query -> searchBar:textDidChange:
    assert.equal(g.editUIKitSearchBar(sbNode.action, 'Tokyo', false), true)
    assert.equal(g.tree[0].elements.find(e => e.kind === 'text')?.text, 'change:Tokyo')

    // Submit query -> searchBarSearchButtonClicked:
    assert.equal(g.editUIKitSearchBar(sbNode.action, 'Kyoto', true), true)
    assert.equal(g.tree[0].elements.find(e => e.kind === 'text')?.text, 'search:Kyoto')

    // Tap Cancel -> searchBarCancelButtonClicked:
    cancelHit.perform()
    assert.equal(g.tree[0].elements.find(e => e.kind === 'text')?.text, 'cancelled')
    assert.equal(g.tree[0].elements.find(e => e.controlKind === 'searchbar')?.value, '')
  })

// ---------------------------------------------------------------------------
// 4. UIDatePicker Modes, Min/Max Clamping, ValueChanged & Pill Rendering
// ---------------------------------------------------------------------------

test('UIDatePicker supports modes, min/max clamping, valueChanged target-action, and renders clean iOS date pill',
  { skip: !compiler }, async t => {
    const g = await compileAndLaunch(t, `
      ${commonHeader}
      @interface DateVC : UIViewController {
        UIDatePicker *picker;
        UILabel *status;
        NSInteger changes;
      }
      @end
      @implementation DateVC
      - (void)viewDidLoad {
        picker = [[UIDatePicker alloc] initWithFrame:CGRectMake(20, 120, 260, 40)];
        picker.datePickerMode = UIDatePickerModeDateAndTime;
        // 2026-06-15T14:30:00Z = 1781533800
        picker.date = [NSDate dateWithTimeIntervalSince1970:1781533800.0];
        // Min: 2026-06-01T00:00:00Z = 1780272000, Max: 2026-06-30T23:59:00Z = 1782863940
        picker.minimumDate = [NSDate dateWithTimeIntervalSince1970:1780272000.0];
        picker.maximumDate = [NSDate dateWithTimeIntervalSince1970:1782863940.0];
        [picker addTarget:self action:@selector(dateChanged:) forControlEvents:UIControlEventValueChanged];
        [self.view addSubview:picker];

        status = [[UILabel alloc] initWithFrame:CGRectMake(20, 180, 340, 30)];
        status.text = [NSString stringWithFormat:@"init:%.0f", [picker.date timeIntervalSince1970]];
        [self.view addSubview:status];
      }
      - (void)dateChanged:(UIDatePicker *)sender {
        changes++;
        status.text = [NSString stringWithFormat:@"changed#%ld:%.0f", (long)changes, [sender.date timeIntervalSince1970]];
      }
      @end

      @interface AppDelegate : NSObject { UIWindow *window; } @end
      @implementation AppDelegate
      - (BOOL)application:(UIApplication *)app didFinishLaunchingWithOptions:(id)opts {
        window = [[UIWindow alloc] initWithFrame:[[UIScreen mainScreen] bounds]];
        window.rootViewController = [[DateVC alloc] init];
        [window makeKeyAndVisible];
        return YES;
      }
      @end
      int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"AppDelegate"); }
    `)

    const dpNode = g.tree[0].elements.find(e => e.controlKind === 'datepicker')
    assert.ok(dpNode)
    assert.equal(dpNode.kind, 'datepicker')
    assert.equal(dpNode.datePickerMode, 'dateAndTime')
    assert.equal(dpNode.value, 'Jun 15, 2026, 2:30 PM')
    assert.ok(dpNode.minWall && dpNode.maxWall)
    assert.equal(g.tree[0].elements.find(e => e.kind === 'text')?.text, 'init:1781533800')

    // Render in web/ios-uikit.ts -> two clean iOS date + time pills
    const { paint, hits, labels, boxes } = makeMockPaint()
    iosUIKit({
      paint, scene: { tree: g.tree, colors: [] }, dark: false,
      images: {}, scroll: 0, repaint: () => {},
      activate: id => g.activateUIKit(id),
    })
    assert.ok(labels.some(l => l.text === 'Jun 15, 2026'))
    assert.ok(labels.some(l => l.text === '2:30 PM'))
    assert.ok(boxes.some(b => b.r === 10))
    assert.equal(hits.length, 1)

    // Update within range -> fires .valueChanged
    // 2026-06-20T09:00:00Z = 1781946000 -> Apple ref seconds = 1781946000 - 978307200 = 803638800
    assert.equal(g.setUIKitDatePicker(dpNode.action, new Date('2026-06-20T09:00:00Z')), true)
    assert.equal(g.tree[0].elements.find(e => e.kind === 'text')?.text, 'changed#1:1781946000')
    assert.equal(g.tree[0].elements.find(e => e.controlKind === 'datepicker')?.value, 'Jun 20, 2026, 9:00 AM')

    // Update past maximumDate -> clamps to 1782863940 and fires .valueChanged
    assert.equal(g.setUIKitDatePicker(dpNode.action, new Date('2027-01-01T00:00:00Z')), true)
    assert.equal(g.tree[0].elements.find(e => e.kind === 'text')?.text, 'changed#2:1782863940')

    // Update before minimumDate -> clamps to 1780272000 and fires .valueChanged
    assert.equal(g.setUIKitDatePicker(dpNode.action, new Date('2025-01-01T00:00:00Z')), true)
    assert.equal(g.tree[0].elements.find(e => e.kind === 'text')?.text, 'changed#3:1780272000')

    // Direct tap via hit target -> advances 1 day (+86400) and fires .valueChanged
    hits[0].perform()
    assert.equal(g.tree[0].elements.find(e => e.kind === 'text')?.text, 'changed#4:1780358400')
  })

// ---------------------------------------------------------------------------
// 5. UIVisualEffectView + UIBlurEffect + UIVibrancyEffect Frosted Glass
// ---------------------------------------------------------------------------

test('UIVisualEffectView + UIBlurEffect emits blurStyle metadata, lays out contentView, and paints frosted glass',
  { skip: !compiler }, async t => {
    const g = await compileAndLaunch(t, `
      ${commonHeader}
      @interface BlurVC : UIViewController {
        UIVisualEffectView *card;
      }
      @end
      @implementation BlurVC
      - (void)viewDidLoad {
        UIBlurEffect *blur = [UIBlurEffect effectWithStyle:UIBlurEffectStyleSystemMaterialDark];
        card = [[UIVisualEffectView alloc] initWithEffect:blur];
        card.frame = CGRectMake(24, 140, 345, 160);
        card.layer.cornerRadius = 20;
        card.clipsToBounds = YES;

        UILabel *title = [[UILabel alloc] initWithFrame:CGRectMake(16, 16, 300, 32)];
        title.text = @"Frosted Card";
        [card.contentView addSubview:title];
        [self.view addSubview:card];

        UIBlurEffect *lightBlur = [UIBlurEffect effectWithStyle:UIBlurEffectStyleExtraLight];
        UIVibrancyEffect *vib = [UIVibrancyEffect effectForBlurEffect:lightBlur];
        UIVisualEffectView *vibView = [[UIVisualEffectView alloc] initWithEffect:vib];
        vibView.frame = CGRectMake(24, 330, 200, 60);
        [self.view addSubview:vibView];
      }
      @end

      @interface AppDelegate : NSObject { UIWindow *window; } @end
      @implementation AppDelegate
      - (BOOL)application:(UIApplication *)app didFinishLaunchingWithOptions:(id)opts {
        window = [[UIWindow alloc] initWithFrame:[[UIScreen mainScreen] bounds]];
        window.rootViewController = [[BlurVC alloc] init];
        [window makeKeyAndVisible];
        return YES;
      }
      @end
      int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"AppDelegate"); }
    `)

    const effectNodes = g.tree[0].elements.filter(e => e.controlKind === 'visualeffect')
    assert.equal(effectNodes.length, 2)
    assert.equal(effectNodes[0].blurStyle, 'systemMaterialDark')
    assert.equal(effectNodes[0].glass, true)
    assert.equal(effectNodes[0].cornerRadius, 20)
    assert.equal(effectNodes[1].blurStyle, 'extraLight')
    assert.equal(effectNodes[1].vibrancy, true)

    // Verify contentView subview is positioned relative to visualEffectView
    const titleNode = g.tree[0].elements.find(e => e.text === 'Frosted Card')
    assert.ok(titleNode)
    assert.equal(titleNode.bounds.x, 40)  // 24 + 16
    assert.equal(titleNode.bounds.y, 156) // 140 + 16

    // Render in web/ios-uikit.ts -> verify frosted glass & gradient stroke painted
    const { paint, glasses, ops } = makeMockPaint()
    iosUIKit({
      paint, scene: { tree: g.tree, colors: [] }, dark: false,
      images: {}, scroll: 0, repaint: () => {}, activate: () => {},
    })
    assert.equal(glasses.length, 2)
    assert.equal(glasses[0].dark, true)  // systemMaterialDark forces dark glass
    assert.equal(glasses[0].r, 20)
    assert.equal(glasses[1].dark, false) // extraLight forces light glass
    assert.ok(ops.some(op => op[0] === 'linearGradient'))
    assert.ok(ops.some(op => op[0] === 'stroke'))
  })

// ---------------------------------------------------------------------------
// 6. UIActivityViewController Native iOS Share Sheet (Copy & Close)
// ---------------------------------------------------------------------------

test('UIActivityViewController presents Share Sheet overlay with Copy and Close actions and completion handler',
  { skip: !compiler }, async t => {
    const g = await compileAndLaunch(t, `
      ${commonHeader}
      @interface ShareVC : UIViewController {
        UILabel *status;
      }
      @end
      @implementation ShareVC
      - (void)viewDidLoad {
        status = [[UILabel alloc] initWithFrame:CGRectMake(20, 80, 350, 32)];
        status.text = @"ready";
        [self.view addSubview:status];

        UIButton *shareBtn = [UIButton buttonWithType:1];
        shareBtn.frame = CGRectMake(20, 140, 140, 44);
        [shareBtn setTitle:@"Share" forState:0];
        [shareBtn addTarget:self action:@selector(openShare) forControlEvents:64];
        [self.view addSubview:shareBtn];
      }
      - (void)openShare {
        id items[2] = { @"Check out web-sim!", [NSURL URLWithString:@"https://example.com/demo"] };
        NSArray *arr = [NSArray arrayWithObjects:items count:2];
        UIActivityViewController *vc = [[UIActivityViewController alloc] initWithActivityItems:arr applicationActivities:nil];
        vc.completionWithItemsHandler = ^(NSString *activityType, BOOL completed, NSArray *returnedItems, id error) {
          status.text = [NSString stringWithFormat:@"done:%d:%@", completed ? 1 : 0, activityType ?: @"none"];
        };
        [self presentViewController:vc animated:YES completion:nil];
      }
      @end

      @interface AppDelegate : NSObject { UIWindow *window; } @end
      @implementation AppDelegate
      - (BOOL)application:(UIApplication *)app didFinishLaunchingWithOptions:(id)opts {
        window = [[UIWindow alloc] initWithFrame:[[UIScreen mainScreen] bounds]];
        window.rootViewController = [[ShareVC alloc] init];
        [window makeKeyAndVisible];
        return YES;
      }
      @end
      int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"AppDelegate"); }
    `)

    const shareBtn = g.tree[0].elements.find(e => e.kind === 'button')
    assert.ok(shareBtn?.action)
    assert.equal(g.tree[0].activitySheet, undefined)

    // Present Share Sheet
    g.activateUIKit(shareBtn.action)
    const sheet = g.tree[0].activitySheet
    assert.ok(sheet, 'expected page.activitySheet')
    assert.deepEqual(sheet.items, ['Check out web-sim!', 'https://example.com/demo'])
    assert.equal(sheet.copyText, 'Check out web-sim!\nhttps://example.com/demo')
    assert.ok(sheet.copyAction > 0 && sheet.closeAction > 0)

    // Render in web/ios-uikit.ts -> verify Share Sheet UI & Copy/Close hits (and underlying Share button blocked!)
    const { paint, hits, labels } = makeMockPaint()
    iosUIKit({
      paint, scene: { tree: g.tree, colors: [] }, dark: false,
      images: {}, scroll: 0, repaint: () => {},
      activate: id => g.activateUIKit(id),
    })
    assert.ok(labels.some(l => l.text === 'Share'))
    assert.ok(labels.some(l => l.text === 'Check out web-sim!'))
    assert.ok(labels.some(l => l.text === 'https://example.com/demo'))
    assert.ok(labels.some(l => l.text === 'Copy'))
    assert.ok(labels.some(l => l.text === 'Close'))
    assert.equal(hits.some(h => h.label === 'Share'), false, 'underlying Share button should be blocked by sheet')
    const copyHit = hits.find(h => h.label === 'Copy')
    assert.ok(copyHit)

    // Tap Copy -> copies to clipboard, dismisses sheet, invokes completionWithItemsHandler(CopyToPasteboard, YES)
    copyHit.perform()
    assert.equal(g.clipboard, 'Check out web-sim!\nhttps://example.com/demo')
    assert.equal(g.tree[0].activitySheet, undefined)
    assert.equal(g.tree[0].elements.find(e => e.kind === 'text')?.text, 'done:1:com.apple.UIKit.activity.CopyToPasteboard')

    // Re-present and tap Close -> dismisses sheet, invokes completionWithItemsHandler(nil, NO)
    const shareBtn2 = g.tree[0].elements.find(e => e.kind === 'button')
    g.activateUIKit(shareBtn2.action)
    assert.ok(g.tree[0].activitySheet)
    const closeRender = makeMockPaint()
    iosUIKit({
      paint: closeRender.paint, scene: { tree: g.tree, colors: [] }, dark: true,
      images: {}, scroll: 0, repaint: () => {},
      activate: id => g.activateUIKit(id),
    })
    const closeHit = closeRender.hits.find(h => h.label === 'Close')
    assert.ok(closeHit)
    closeHit.perform()
    assert.equal(g.tree[0].activitySheet, undefined)
    assert.equal(g.tree[0].elements.find(e => e.kind === 'text')?.text, 'done:0:none')
  })

// ---------------------------------------------------------------------------
// 7. UIView.drawRect: Custom CoreGraphics Drawing + setNeedsDisplay Pixels
// ---------------------------------------------------------------------------

test('UIView subclass drawRect: renders CoreGraphics pixels via UIGraphics context, updates on setNeedsDisplay, and blits in web/ios-uikit.ts',
  { skip: !compiler }, async t => {
    const g = await compileAndLaunch(t, `
      ${commonHeader}
      @interface CustomCanvasView : UIView {
        NSInteger _mode;
        NSInteger _drawCount;
      }
      @property(nonatomic) NSInteger mode;
      @property(nonatomic, readonly) NSInteger drawCount;
      @end
      @implementation CustomCanvasView
      - (NSInteger)mode { return _mode; }
      - (void)setMode:(NSInteger)m { _mode = m; }
      - (NSInteger)drawCount { return _drawCount; }
      - (void)drawRect:(CGRect)rect {
        _drawCount++;
        CGContextRef ctx = UIGraphicsGetCurrentContext();
        CGFloat halfW = rect.size.width * 0.5;
        if (_mode == 0) {
          CGContextSetRGBFillColor(ctx, 1.0, 0.0, 0.0, 1.0);
          CGContextFillRect(ctx, CGRectMake(0, 0, halfW, rect.size.height));
          CGContextSetRGBFillColor(ctx, 0.0, 1.0, 0.0, 1.0);
          CGContextFillRect(ctx, CGRectMake(halfW, 0, halfW, rect.size.height));
        } else {
          CGContextSetRGBFillColor(ctx, 0.0, 0.0, 1.0, 1.0);
          UIRectFill(rect);
        }
      }
      @end

      @interface DrawVC : UIViewController {
        CustomCanvasView *canvasView;
        UILabel *countLabel;
      }
      @end
      @implementation DrawVC
      - (void)viewDidLoad {
        canvasView = [[CustomCanvasView alloc] initWithFrame:CGRectMake(30, 100, 120, 80)];
        canvasView.accessibilityIdentifier = @"custom-canvas";
        [self.view addSubview:canvasView];

        countLabel = [[UILabel alloc] initWithFrame:CGRectMake(30, 200, 200, 28)];
        countLabel.text = @"initial";
        [self.view addSubview:countLabel];

        UIButton *redrawBtn = [UIButton buttonWithType:1];
        redrawBtn.frame = CGRectMake(30, 240, 140, 44);
        [redrawBtn setTitle:@"Redraw" forState:0];
        [redrawBtn addTarget:self action:@selector(redraw) forControlEvents:64];
        [self.view addSubview:redrawBtn];

        UIButton *noopBtn = [UIButton buttonWithType:1];
        noopBtn.frame = CGRectMake(190, 240, 140, 44);
        [noopBtn setTitle:@"Count" forState:0];
        [noopBtn addTarget:self action:@selector(updateCount) forControlEvents:64];
        [self.view addSubview:noopBtn];
      }
      - (void)redraw {
        canvasView.mode = 1;
        [canvasView setNeedsDisplay];
        countLabel.text = [NSString stringWithFormat:@"draws:%ld", (long)canvasView.drawCount];
      }
      - (void)updateCount {
        countLabel.text = [NSString stringWithFormat:@"draws:%ld", (long)canvasView.drawCount];
      }
      @end

      @interface AppDelegate : NSObject { UIWindow *window; } @end
      @implementation AppDelegate
      - (BOOL)application:(UIApplication *)app didFinishLaunchingWithOptions:(id)opts {
        window = [[UIWindow alloc] initWithFrame:[[UIScreen mainScreen] bounds]];
        window.rootViewController = [[DrawVC alloc] init];
        [window makeKeyAndVisible];
        return YES;
      }
      @end
      int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"AppDelegate"); }
    `, { width: 393, height: 852, top: 59, left: 0, bottom: 34, right: 0, scale: 1 })

    const px = (img, x, y) => {
      const i = (y * img.width + x) * 4
      return [img.rgba[i], img.rgba[i + 1], img.rgba[i + 2], img.rgba[i + 3]]
    }

    const drawNode = g.tree[0].elements.find(e => e.identifier === 'custom-canvas')
    assert.ok(drawNode?.drawImage, 'expected drawImage on custom UIView node')
    assert.equal(drawNode.drawImage.width, 120)
    assert.equal(drawNode.drawImage.height, 80)
    assert.equal(drawNode.drawImage.rgba.length, 120 * 80 * 4)
    // Left half solid red, right half solid green
    assert.deepEqual(px(drawNode.drawImage, 20, 40), [255, 0, 0, 255])
    assert.deepEqual(px(drawNode.drawImage, 90, 40), [0, 255, 0, 255])

    // Render in web/ios-uikit.ts -> verify Canvas2D blit at exact view bounds
    const { paint, drawnImages } = makeMockPaint()
    iosUIKit({
      paint, scene: { tree: g.tree, colors: [] }, dark: false,
      images: {}, scroll: 0, repaint: () => {}, activate: () => {},
    })
    assert.equal(drawnImages.length, 1)
    assert.equal(drawnImages[0].x, 30)
    assert.equal(drawnImages[0].y, 100)
    assert.equal(drawnImages[0].w, 120)
    assert.equal(drawnImages[0].h, 80)

    // Refresh without setNeedsDisplay -> cached drawImage reused (drawCount stays 1)
    const countBtn = g.tree[0].elements.find(e => e.kind === 'button' && e.children?.[0]?.text === 'Count')
    g.activateUIKit(countBtn.action)
    assert.equal(g.tree[0].elements.find(e => e.text?.startsWith('draws:'))?.text, 'draws:1')

    // Tap Redraw -> calls setNeedsDisplay -> drawRect: runs again with UIRectFill blue!
    const redrawBtn = g.tree[0].elements.find(e => e.kind === 'button' && e.children?.[0]?.text === 'Redraw')
    g.activateUIKit(redrawBtn.action)
    const updatedNode = g.tree[0].elements.find(e => e.identifier === 'custom-canvas')
    assert.deepEqual(px(updatedNode.drawImage, 20, 40), [0, 0, 255, 255])
    assert.deepEqual(px(updatedNode.drawImage, 90, 40), [0, 0, 255, 255])

    // Verify drawCount incremented to 2
    g.activateUIKit(countBtn.action)
    assert.equal(g.tree[0].elements.find(e => e.text?.startsWith('draws:'))?.text, 'draws:2')
  })
