import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { compileUIKit } from '../scripts/build-uikit.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { UIKit } from '../runtime/ios/uikit.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc = await MUnicorn()
const oil = await loadOil(await readFile('public/ios.wasm'))
const hasCompiler = ['clang', 'ld64.lld'].every(c => spawnSync(c, ['--version']).status === 0)

const EXTENDED_DECLS = `
#import "Declarations.h"
typedef struct { CGFloat width, height; } _UnusedSize;
static inline CGPoint CGPointMake(CGFloat x, CGFloat y) { return (CGPoint){x, y}; }
static inline CGSize CGSizeMake(CGFloat w, CGFloat h) { return (CGSize){w, h}; }
static inline UIEdgeInsets UIEdgeInsetsMake(CGFloat t, CGFloat l, CGFloat b, CGFloat r) {
    return (UIEdgeInsets){t, l, b, r};
}
#define NO ((BOOL)0)
enum {
    UIControlEventValueChanged = 1 << 12,
    UILayoutConstraintAxisHorizontal = 0,
    UILayoutConstraintAxisVertical = 1,
    UIStackViewDistributionFill = 0,
    UIStackViewDistributionFillEqually = 1,
    UIStackViewAlignmentFill = 0,
    UIStackViewAlignmentCenter = 3,
    UITableViewStylePlain = 0,
    UITableViewCellStyleSubtitle = 3,
    UITableViewCellAccessoryDisclosureIndicator = 1,
    UIActivityIndicatorViewStyleMedium = 100,
    UIProgressViewStyleDefault = 0,
    UIImpactFeedbackStyleLight = 0,
    UIImpactFeedbackStyleMedium = 1,
    UIImpactFeedbackStyleHeavy = 2,
    UINotificationFeedbackTypeSuccess = 0,
    UINotificationFeedbackTypeWarning = 1,
    UINotificationFeedbackTypeError = 2,
};

@interface NSArray<ObjectType> : NSObject
+ (instancetype)arrayWithObjects:(const ObjectType *)objects count:(NSUInteger)cnt;
@property(readonly) NSUInteger count;
- (ObjectType)objectAtIndex:(NSUInteger)index;
@end

@interface NSIndexPath : NSObject
+ (instancetype)indexPathForRow:(NSInteger)row inSection:(NSInteger)section;
@property(nonatomic, readonly) NSInteger section;
@property(nonatomic, readonly) NSInteger row;
@end

typedef const void *CGColorRef;
@interface UIColor (Extended)
@property(nonatomic, readonly) CGColorRef CGColor;
+ (instancetype)redColor;
+ (instancetype)blueColor;
+ (instancetype)greenColor;
+ (instancetype)blackColor;
+ (instancetype)grayColor;
@end

@interface UIImage : NSObject
@end

@interface CALayer (Extended)
+ (instancetype)layer;
@property(nonatomic) BOOL masksToBounds;
@property(nonatomic) CGFloat borderWidth;
@property(nonatomic) CGColorRef borderColor;
@property(nonatomic) CGColorRef backgroundColor;
@property(nonatomic) float opacity;
@property(nonatomic, getter=isHidden) BOOL hidden;
@property(nonatomic) CGColorRef shadowColor;
@property(nonatomic) float shadowOpacity;
@property(nonatomic) CGSize shadowOffset;
@property(nonatomic) CGFloat shadowRadius;
@property(nonatomic) CGFloat zPosition;
@property(nonatomic) CGRect bounds;
@property(nonatomic) CGRect frame;
@property(nonatomic, readonly) NSArray<CALayer *> *sublayers;
- (void)addSublayer:(CALayer *)layer;
- (void)removeFromSuperlayer;
- (void)setNeedsDisplay;
- (void)setNeedsLayout;
@end

@interface UIView (Extended)
@property(nonatomic) CGFloat alpha;
@property(nonatomic) BOOL clipsToBounds;
@property(nonatomic, getter=isHidden) BOOL hidden;
@property(nonatomic) NSInteger contentMode;
@property(nonatomic, strong) UIColor *tintColor;
@property(nonatomic, readonly) NSArray<UIView *> *subviews;
+ (void)animateWithDuration:(double)duration animations:(void (^)(void))animations;
+ (void)animateWithDuration:(double)duration animations:(void (^)(void))animations completion:(void (^)(BOOL finished))completion;
+ (void)animateWithDuration:(double)duration delay:(double)delay options:(NSUInteger)options animations:(void (^)(void))animations completion:(void (^)(BOOL finished))completion;
+ (void)animateWithDuration:(double)duration delay:(double)delay usingSpringWithDamping:(CGFloat)damping initialSpringVelocity:(CGFloat)velocity options:(NSUInteger)options animations:(void (^)(void))animations completion:(void (^)(BOOL finished))completion;
+ (void)transitionWithView:(UIView *)view duration:(double)duration options:(NSUInteger)options animations:(void (^)(void))animations completion:(void (^)(BOOL finished))completion;
@end

@interface UISwitch : UIControl
@property(nonatomic, getter=isOn) BOOL on;
- (void)setOn:(BOOL)on animated:(BOOL)animated;
@property(nonatomic, strong) UIColor *onTintColor;
@end

@interface UISlider : UIControl
@property(nonatomic) float value;
- (void)setValue:(float)value animated:(BOOL)animated;
@property(nonatomic) float minimumValue;
@property(nonatomic) float maximumValue;
@property(nonatomic, strong) UIColor *minimumTrackTintColor;
@end

@interface UISegmentedControl : UIControl
- (instancetype)initWithItems:(NSArray *)items;
@property(nonatomic, readonly) NSUInteger numberOfSegments;
@property(nonatomic) NSInteger selectedSegmentIndex;
- (NSString *)titleForSegmentAtIndex:(NSUInteger)segment;
- (void)insertSegmentWithTitle:(NSString *)title atIndex:(NSUInteger)segment animated:(BOOL)animated;
- (void)removeAllSegments;
@end

@interface UIActivityIndicatorView : UIView
- (instancetype)initWithActivityIndicatorStyle:(NSInteger)style;
- (void)startAnimating;
- (void)stopAnimating;
@property(nonatomic, readonly, getter=isAnimating) BOOL animating;
@property(nonatomic) BOOL hidesWhenStopped;
@property(nonatomic, strong) UIColor *color;
@end

@interface UIProgressView : UIView
- (instancetype)initWithProgressViewStyle:(NSInteger)style;
@property(nonatomic) float progress;
- (void)setProgress:(float)progress animated:(BOOL)animated;
@property(nonatomic, strong) UIColor *progressTintColor;
@property(nonatomic, strong) UIColor *trackTintColor;
@end

@interface UIImageView : UIView
- (instancetype)initWithImage:(UIImage *)image;
@property(nonatomic, strong) UIImage *image;
@end

@interface UIStackView : UIView
- (instancetype)initWithArrangedSubviews:(NSArray<UIView *> *)views;
@property(nonatomic, readonly) NSArray<UIView *> *arrangedSubviews;
- (void)addArrangedSubview:(UIView *)view;
- (void)removeArrangedSubview:(UIView *)view;
- (void)insertArrangedSubview:(UIView *)view atIndex:(NSUInteger)stackIndex;
@property(nonatomic) NSInteger axis;
@property(nonatomic) CGFloat spacing;
@property(nonatomic) NSInteger alignment;
@property(nonatomic) NSInteger distribution;
@end

@interface UIScrollView : UIView
@property(nonatomic) CGSize contentSize;
@property(nonatomic) CGPoint contentOffset;
- (void)setContentOffset:(CGPoint)contentOffset animated:(BOOL)animated;
@property(nonatomic) UIEdgeInsets contentInset;
@property(nonatomic, getter=isScrollEnabled) BOOL scrollEnabled;
@property(nonatomic, getter=isPagingEnabled) BOOL pagingEnabled;
@property(nonatomic, assign) id delegate;
@end

@interface UITableViewCell : UIView
- (instancetype)initWithStyle:(NSInteger)style reuseIdentifier:(NSString *)reuseIdentifier;
@property(nonatomic, readonly) UILabel *textLabel;
@property(nonatomic, readonly) UILabel *detailTextLabel;
@property(nonatomic, readonly) UIView *contentView;
@property(nonatomic) NSInteger accessoryType;
@end

@interface UITableView : UIScrollView
- (instancetype)initWithFrame:(CGRect)frame style:(NSInteger)style;
@property(nonatomic, assign) id dataSource;
@property(nonatomic) CGFloat rowHeight;
- (void)registerClass:(Class)cellClass forCellReuseIdentifier:(NSString *)identifier;
- (UITableViewCell *)dequeueReusableCellWithIdentifier:(NSString *)identifier;
- (UITableViewCell *)dequeueReusableCellWithIdentifier:(NSString *)identifier forIndexPath:(NSIndexPath *)indexPath;
- (void)reloadData;
@end

@interface UINavigationItem : NSObject
@property(nonatomic, copy) NSString *title;
@end
@interface UINavigationBar : UIView
@property(nonatomic) BOOL prefersLargeTitles;
@end
@interface UITabBarItem : NSObject
@property(nonatomic, copy) NSString *title;
@end
@interface UITabBar : UIView
@end

@interface UIViewController (Extended)
@property(nonatomic, readonly) UINavigationItem *navigationItem;
@property(nonatomic, readonly) UITabBarItem *tabBarItem;
@property(nonatomic, copy) NSString *title;
@end

@interface UINavigationController : UIViewController
- (instancetype)initWithRootViewController:(UIViewController *)rootViewController;
- (void)pushViewController:(UIViewController *)viewController animated:(BOOL)animated;
- (UIViewController *)popViewControllerAnimated:(BOOL)animated;
- (NSArray<UIViewController *> *)popToRootViewControllerAnimated:(BOOL)animated;
@property(nonatomic, copy) NSArray<UIViewController *> *viewControllers;
- (void)setViewControllers:(NSArray<UIViewController *> *)viewControllers animated:(BOOL)animated;
@property(nonatomic, readonly) UIViewController *topViewController;
@property(nonatomic, readonly) UIViewController *visibleViewController;
@property(nonatomic, readonly) UINavigationBar *navigationBar;
@end

@interface UITabBarController : UIViewController
@property(nonatomic, copy) NSArray<UIViewController *> *viewControllers;
- (void)setViewControllers:(NSArray<UIViewController *> *)viewControllers animated:(BOOL)animated;
@property(nonatomic) NSUInteger selectedIndex;
@property(nonatomic, readonly) UIViewController *selectedViewController;
@property(nonatomic, readonly) UITabBar *tabBar;
@end

@interface UIImpactFeedbackGenerator : NSObject
- (instancetype)initWithStyle:(NSInteger)style;
- (void)prepare;
- (void)impactOccurred;
- (void)impactOccurredWithIntensity:(CGFloat)intensity;
@end

@interface UINotificationFeedbackGenerator : NSObject
- (void)prepare;
- (void)notificationOccurred:(NSInteger)notificationType;
@end

@interface UISelectionFeedbackGenerator : NSObject
- (void)prepare;
- (void)selectionChanged;
@end
`

async function runObjCApp(t, code, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'web-sim-uikit-complete-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const source = join(dir, 'App.m')
  await writeFile(source, EXTENDED_DECLS + '\n' + code)
  const binary = await compileUIKit(source, { debug: true })
  const guest = new UIKit(uc, binary, { oil, ...options })
  guest.activate = id => guest.activateUIKit(id)
  t.after(() => guest.close())
  guest.launch()
  return guest
}

test('CALayer supports all visual properties, sublayers, and syncs onto UIKit scene nodes',
  { skip: !hasCompiler }, async t => {
    const guest = await runObjCApp(t, `
      @interface LayerVC : UIViewController {
        UILabel *card;
        UILabel *hiddenByLayer;
        UILabel *backLabel;
        UILabel *frontLabel;
        UILabel *status;
        CALayer *subA;
        CALayer *subB;
      } @end
      @implementation LayerVC
      - (void)removeSub {
        [subA removeFromSuperlayer];
        status.text = [NSString stringWithFormat:@"subs=%lu", (unsigned long)card.layer.sublayers.count];
      }
      - (void)viewDidLoad {
        [super viewDidLoad];
        card = [[UILabel alloc] initWithFrame:CGRectMake(20, 40, 200, 80)];
        card.text = @"Card";
        card.accessibilityIdentifier = @"card";
        card.alpha = 0.8;
        card.clipsToBounds = YES;
        card.layer.cornerRadius = 14.0;
        card.layer.borderWidth = 2.5;
        card.layer.borderColor = [UIColor redColor].CGColor;
        card.layer.backgroundColor = [UIColor blueColor].CGColor;
        card.layer.opacity = 0.5;
        card.layer.shadowColor = [UIColor blackColor].CGColor;
        card.layer.shadowOpacity = 0.6f;
        card.layer.shadowOffset = CGSizeMake(2, 4);
        card.layer.shadowRadius = 8.0;
        card.layer.zPosition = 5.0;
        [card.layer setNeedsDisplay];
        [card.layer setNeedsLayout];

        subA = [CALayer layer];
        subA.frame = CGRectMake(4, 4, 20, 20);
        subA.backgroundColor = [UIColor greenColor].CGColor;
        subB = [CALayer layer];
        subB.bounds = CGRectMake(0, 0, 10, 10);
        [card.layer addSublayer:subA];
        [card.layer addSublayer:subB];
        [self.view addSubview:card];

        hiddenByLayer = [[UILabel alloc] initWithFrame:CGRectMake(0, 0, 50, 20)];
        hiddenByLayer.text = @"Invisible";
        hiddenByLayer.layer.hidden = YES;
        [self.view addSubview:hiddenByLayer];

        frontLabel = [[UILabel alloc] initWithFrame:CGRectMake(20, 140, 100, 20)];
        frontLabel.text = @"Front";
        frontLabel.layer.zPosition = 10.0;
        backLabel = [[UILabel alloc] initWithFrame:CGRectMake(20, 140, 100, 20)];
        backLabel.text = @"Back";
        backLabel.layer.zPosition = 1.0;
        [self.view addSubview:frontLabel];
        [self.view addSubview:backLabel];

        status = [[UILabel alloc] initWithFrame:CGRectMake(20, 180, 260, 30)];
        status.accessibilityIdentifier = @"status";
        CGSize off = card.layer.shadowOffset;
        status.text = [NSString stringWithFormat:@"masks=%d r=%d bw=%d so=%d ow=%d oh=%d z=%d subs=%lu",
          (int)card.layer.masksToBounds, (int)card.layer.cornerRadius, (int)(card.layer.borderWidth * 10),
          (int)(card.layer.shadowOpacity * 10), (int)off.width, (int)off.height, (int)card.layer.zPosition,
          (unsigned long)card.layer.sublayers.count];
        [self.view addSubview:status];

        UIButton *btn = [[UIButton alloc] initWithFrame:CGRectMake(20, 220, 120, 40)];
        btn.accessibilityIdentifier = @"removeBtn";
        [btn setTitle:@"RemoveSub" forState:UIControlStateNormal];
        [btn addTarget:self action:@selector(removeSub) forControlEvents:UIControlEventTouchUpInside];
        [self.view addSubview:btn];
      }
      @end
      @interface AppDel : UIResponder <UIApplicationDelegate> { UIWindow *window; } @end
      @implementation AppDel
      - (void)applicationDidFinishLaunching:(UIApplication *)app {
        window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
        window.rootViewController = [[LayerVC alloc] init];
        [window makeKeyAndVisible];
      }
      @end
      int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"AppDel"); }
    `)

    const elements = guest.tree[0].elements
    const card = elements.find(e => e.identifier === 'card')
    assert.ok(card)
    assert.equal(card.cornerRadius, 14)
    assert.equal(card.radius, 14)
    assert.equal(card.borderWidth, 2.5)
    assert.equal(card.borderColor, '#ff0000')
    assert.equal(card.background, '#0000ff')
    assert.ok(Math.abs(card.opacity - 0.4) < 1e-5, `expected ~0.4 opacity, got ${card.opacity}`)
    assert.equal(card.clipsToBounds, true)
    assert.equal(card.shadowRadius, 8)
    assert.equal(card.shadowColor, '#000000')

    // Hidden via layer.hidden = YES must not be emitted
    assert.equal(elements.find(e => e.text === 'Invisible'), undefined)

    // zPosition sorts Back (z=1) before Front (z=10) even though Front was added first
    const backIdx = elements.findIndex(e => e.text === 'Back')
    const frontIdx = elements.findIndex(e => e.text === 'Front')
    assert.ok(backIdx >= 0 && frontIdx > backIdx)

    // Standalone styled sublayer subA is emitted
    const subNode = elements.find(e => e.kind === 'view' && e.background === '#00ff00')
    assert.ok(subNode)
    assert.deepEqual(subNode.bounds, { x: 24, y: 44, width: 20, height: 20 })

    // Verify all getters reported exact values
    const status = elements.find(e => e.identifier === 'status')
    assert.equal(status.text, 'masks=1 r=14 bw=25 so=6 ow=2 oh=4 z=5 subs=2')

    // Remove sublayer and verify count drops and sublayer disappears
    const btn = elements.find(e => e.identifier === 'removeBtn')
    guest.activate(btn.action)
    assert.equal(guest.tree[0].elements.find(e => e.identifier === 'status').text, 'subs=1')
    assert.equal(guest.tree[0].elements.find(e => e.kind === 'view' && e.background === '#00ff00'), undefined)
  })

test('core UIKit controls emit schema fields and handle actions cleanly',
  { skip: !hasCompiler }, async t => {
    const guest = await runObjCApp(t, `
      @interface ControlsVC : UIViewController {
        UISwitch *toggle;
        UISlider *slider;
        UISegmentedControl *seg;
        UIActivityIndicatorView *spinner;
        UIProgressView *progress;
        UIImageView *imageView;
        UILabel *log;
        NSInteger toggleCount;
      } @end
      @implementation ControlsVC
      - (void)onSwitch:(UISwitch *)sender {
        toggleCount++;
        log.text = [NSString stringWithFormat:@"on=%d count=%ld", (int)sender.isOn, (long)toggleCount];
      }
      - (void)onSegment:(UISegmentedControl *)sender {
        NSString *t = [sender titleForSegmentAtIndex:(NSUInteger)sender.selectedSegmentIndex];
        log.text = [NSString stringWithFormat:@"seg=%ld:%@", (long)sender.selectedSegmentIndex, t];
      }
      - (void)toggleSpinner {
        if (spinner.isAnimating) {
          [spinner stopAnimating];
          spinner.hidesWhenStopped = NO;
        } else {
          spinner.hidesWhenStopped = YES;
        }
      }
      - (void)clearSegments {
        [seg removeAllSegments];
        log.text = [NSString stringWithFormat:@"segs=%lu sel=%ld", (unsigned long)seg.numberOfSegments, (long)seg.selectedSegmentIndex];
      }
      - (void)viewDidLoad {
        [super viewDidLoad];
        toggle = [[UISwitch alloc] initWithFrame:CGRectMake(20, 30, 51, 31)];
        toggle.accessibilityIdentifier = @"sw";
        toggle.onTintColor = [UIColor greenColor];
        [toggle setOn:NO animated:NO];
        [toggle addTarget:self action:@selector(onSwitch:) forControlEvents:UIControlEventValueChanged];
        [self.view addSubview:toggle];

        slider = [[UISlider alloc] initWithFrame:CGRectMake(20, 80, 200, 34)];
        slider.accessibilityIdentifier = @"sl";
        slider.minimumValue = 10.0f;
        slider.maximumValue = 50.0f;
        [slider setValue:35.0f animated:YES];
        slider.minimumTrackTintColor = [UIColor blueColor];
        [self.view addSubview:slider];

        seg = [[UISegmentedControl alloc] initWithItems:@[@"Day", @"Week"]];
        seg.frame = CGRectMake(20, 130, 240, 32);
        seg.accessibilityIdentifier = @"seg";
        [seg insertSegmentWithTitle:@"Month" atIndex:2 animated:NO];
        seg.selectedSegmentIndex = 1;
        [seg addTarget:self action:@selector(onSegment:) forControlEvents:UIControlEventValueChanged];
        [self.view addSubview:seg];

        spinner = [[UIActivityIndicatorView alloc] initWithActivityIndicatorStyle:UIActivityIndicatorViewStyleMedium];
        spinner.frame = CGRectMake(20, 180, 24, 24);
        spinner.accessibilityIdentifier = @"spin";
        spinner.color = [UIColor redColor];
        [spinner startAnimating];
        [self.view addSubview:spinner];

        progress = [[UIProgressView alloc] initWithProgressViewStyle:UIProgressViewStyleDefault];
        progress.frame = CGRectMake(20, 220, 200, 4);
        progress.accessibilityIdentifier = @"prog";
        [progress setProgress:0.625f animated:YES];
        progress.progressTintColor = [UIColor greenColor];
        progress.trackTintColor = [UIColor grayColor];
        [self.view addSubview:progress];

        UIImage *img = [[UIImage alloc] init];
        imageView = [[UIImageView alloc] initWithImage:img];
        imageView.frame = CGRectMake(20, 250, 64, 64);
        imageView.contentMode = 2;
        imageView.tintColor = [UIColor blueColor];
        imageView.accessibilityIdentifier = @"img";
        [self.view addSubview:imageView];

        log = [[UILabel alloc] initWithFrame:CGRectMake(20, 330, 300, 30)];
        log.accessibilityIdentifier = @"log";
        log.text = [NSString stringWithFormat:@"v=%d p=%d n=%lu t=%@",
          (int)slider.value, (int)(progress.progress * 1000),
          (unsigned long)seg.numberOfSegments, [seg titleForSegmentAtIndex:2]];
        [self.view addSubview:log];

        UIButton *stopBtn = [[UIButton alloc] initWithFrame:CGRectMake(20, 370, 120, 36)];
        stopBtn.accessibilityIdentifier = @"stopSpin";
        [stopBtn addTarget:self action:@selector(toggleSpinner) forControlEvents:UIControlEventTouchUpInside];
        [self.view addSubview:stopBtn];

        UIButton *clearBtn = [[UIButton alloc] initWithFrame:CGRectMake(160, 370, 120, 36)];
        clearBtn.accessibilityIdentifier = @"clearSeg";
        [clearBtn addTarget:self action:@selector(clearSegments) forControlEvents:UIControlEventTouchUpInside];
        [self.view addSubview:clearBtn];
      }
      @end
      @interface AppDel : UIResponder <UIApplicationDelegate> { UIWindow *window; } @end
      @implementation AppDel
      - (void)applicationDidFinishLaunching:(UIApplication *)app {
        window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
        window.rootViewController = [[ControlsVC alloc] init];
        [window makeKeyAndVisible];
      }
      @end
      int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"AppDel"); }
    `)

    const byId = id => guest.tree[0].elements.find(e => e.identifier === id)

    assert.equal(byId('log').text, 'v=35 p=625 n=3 t=Month')

    // UISwitch
    const sw = byId('sw')
    assert.equal(sw.controlKind, 'switch')
    assert.equal(sw.selected, false)
    assert.equal(sw.color, '#00ff00')
    guest.activate(sw.action)
    assert.equal(byId('sw').selected, true)
    assert.equal(byId('log').text, 'on=1 count=1')
    guest.activate(byId('sw').action)
    assert.equal(byId('sw').selected, false)
    assert.equal(byId('log').text, 'on=0 count=2')

    // UISlider
    const sl = byId('sl')
    assert.equal(sl.controlKind, 'slider')
    assert.equal(sl.value, 35)
    assert.equal(sl.min, 10)
    assert.equal(sl.max, 50)
    assert.equal(sl.color, '#0000ff')

    // UISegmentedControl
    const seg = byId('seg')
    assert.equal(seg.controlKind, 'segmented')
    assert.deepEqual(seg.segments, ['Day', 'Week', 'Month'])
    assert.equal(seg.selectedSegment, 1)
    guest.activate(seg.action)
    assert.equal(byId('seg').selectedSegment, 2)
    assert.equal(byId('log').text, 'seg=2:Month')

    // UIActivityIndicatorView (animating -> emitted; stopped + hidesWhenStopped=NO -> emitted; hidesWhenStopped=YES -> hidden)
    const spin = byId('spin')
    assert.equal(spin.controlKind, 'spinner')
    assert.equal(spin.animating, true)
    assert.equal(spin.color, '#ff0000')
    guest.activate(byId('stopSpin').action)
    assert.equal(byId('spin')?.controlKind, 'spinner')
    assert.equal(byId('spin')?.animating, false)
    guest.activate(byId('stopSpin').action)
    assert.equal(byId('spin'), undefined)

    // UIProgressView
    const prog = byId('prog')
    assert.equal(prog.controlKind, 'progress')
    assert.equal(prog.progress, 0.625)
    assert.equal(prog.color, '#00ff00')
    assert.equal(prog.background, '#808080')

    // UIImageView
    const img = byId('img')
    assert.equal(img.controlKind, 'image')
    assert.equal(img.contentMode, 2)
    assert.equal(img.color, '#0000ff')

    // removeAllSegments
    guest.activate(byId('clearSeg').action)
    assert.equal(byId('log').text, 'segs=0 sel=-1')
    assert.deepEqual(byId('seg').segments, [])
    assert.equal(byId('seg').selectedSegment, -1)
  })

test('UIStackView lays out arranged subviews along axis and UIScrollView tracks content geometry',
  { skip: !hasCompiler }, async t => {
    const guest = await runObjCApp(t, `
      @interface StackVC : UIViewController {
        UIStackView *vstack;
        UIStackView *hstack;
        UIScrollView *scroll;
        UILabel *a, *b, *hiddenView, *c, *d, *inScroll, *info;
      } @end
      @implementation StackVC
      - (void)viewDidLoad {
        [super viewDidLoad];
        a = [[UILabel alloc] init]; a.text = @"A"; a.accessibilityIdentifier = @"a";
        b = [[UILabel alloc] init]; b.text = @"B"; b.accessibilityIdentifier = @"b";
        hiddenView = [[UILabel alloc] init]; hiddenView.text = @"Skip"; hiddenView.hidden = YES;

        vstack = [[UIStackView alloc] initWithArrangedSubviews:@[b]];
        vstack.frame = CGRectMake(20, 40, 300, 110);
        vstack.axis = UILayoutConstraintAxisVertical;
        vstack.spacing = 10.0;
        vstack.distribution = UIStackViewDistributionFillEqually;
        vstack.alignment = UIStackViewAlignmentFill;
        [vstack insertArrangedSubview:a atIndex:0];
        [vstack addArrangedSubview:hiddenView];
        [self.view addSubview:vstack];

        c = [[UILabel alloc] initWithFrame:CGRectMake(0, 0, 80, 20)]; c.text = @"C"; c.accessibilityIdentifier = @"c";
        d = [[UILabel alloc] initWithFrame:CGRectMake(0, 0, 100, 40)]; d.text = @"D"; d.accessibilityIdentifier = @"d";
        hstack = [[UIStackView alloc] initWithArrangedSubviews:@[c, d]];
        hstack.frame = CGRectMake(10, 180, 300, 60);
        hstack.axis = UILayoutConstraintAxisHorizontal;
        hstack.spacing = 12.0;
        hstack.distribution = UIStackViewDistributionFill;
        hstack.alignment = UIStackViewAlignmentCenter;
        [self.view addSubview:hstack];

        scroll = [[UIScrollView alloc] initWithFrame:CGRectMake(10, 260, 200, 100)];
        scroll.contentSize = CGSizeMake(200, 600);
        [scroll setContentOffset:CGPointMake(5, 25) animated:YES];
        scroll.contentInset = UIEdgeInsetsMake(10, 0, 20, 0);
        scroll.scrollEnabled = NO;
        scroll.pagingEnabled = YES;
        scroll.delegate = self;
        inScroll = [[UILabel alloc] initWithFrame:CGRectMake(15, 50, 120, 30)];
        inScroll.text = @"Scrolled";
        inScroll.accessibilityIdentifier = @"inScroll";
        [scroll addSubview:inScroll];
        [self.view addSubview:scroll];

        info = [[UILabel alloc] initWithFrame:CGRectMake(10, 400, 320, 30)];
        info.accessibilityIdentifier = @"info";
        CGSize cs = scroll.contentSize;
        CGPoint co = scroll.contentOffset;
        UIEdgeInsets ci = scroll.contentInset;
        info.text = [NSString stringWithFormat:@"arr=%lu cs=%dx%d co=%d,%d ci=%d,%d se=%d pe=%d",
          (unsigned long)vstack.arrangedSubviews.count, (int)cs.width, (int)cs.height,
          (int)co.x, (int)co.y, (int)ci.top, (int)ci.bottom,
          (int)scroll.isScrollEnabled, (int)scroll.isPagingEnabled];
        [self.view addSubview:info];
      }
      @end
      @interface AppDel : UIResponder <UIApplicationDelegate> { UIWindow *window; } @end
      @implementation AppDel
      - (void)applicationDidFinishLaunching:(UIApplication *)app {
        window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
        window.rootViewController = [[StackVC alloc] init];
        [window makeKeyAndVisible];
      }
      @end
      int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"AppDel"); }
    `)

    const byId = id => guest.tree[0].elements.find(e => e.identifier === id)

    // Vertical FillEqually with spacing=10 inside (20,40,300,110), hidden child excluded -> each 50pt tall
    assert.deepEqual(byId('a').bounds, { x: 20, y: 40, width: 300, height: 50 })
    assert.deepEqual(byId('b').bounds, { x: 20, y: 100, width: 300, height: 50 })

    // Horizontal Fill with spacing=12, alignment=Center inside (10,180,300,60)
    assert.deepEqual(byId('c').bounds, { x: 10, y: 200, width: 80, height: 20 })
    assert.deepEqual(byId('d').bounds, { x: 102, y: 190, width: 100, height: 40 })

    // UIScrollView shifts child bounds by -contentOffset (10+15-5=20, 260+50-25=285)
    assert.deepEqual(byId('inScroll').bounds, { x: 20, y: 285, width: 120, height: 30 })
    assert.equal(byId('info').text, 'arr=3 cs=200x600 co=5,25 ci=10,20 se=0 pe=1')
  })

test('UINavigationController push/pop and UITabBarController switching expose active views',
  { skip: !hasCompiler }, async t => {
    const guest = await runObjCApp(t, `
      @interface LeafVC : UIViewController {
        NSString *labelText;
        UINavigationController *navRef;
        UITabBarController *tabRef;
      } @end
      @implementation LeafVC
      - (instancetype)initWithName:(NSString *)n nav:(UINavigationController *)nav tab:(UITabBarController *)tab {
        self = [super init];
        labelText = n;
        navRef = nav;
        tabRef = tab;
        self.navigationItem.title = n;
        self.tabBarItem.title = n;
        return self;
      }
      - (void)pushNext {
        LeafVC *next = [[LeafVC alloc] initWithName:@"Detail" nav:navRef tab:tabRef];
        [navRef pushViewController:next animated:YES];
      }
      - (void)pushThird {
        LeafVC *third = [[LeafVC alloc] initWithName:@"Deep" nav:navRef tab:tabRef];
        [navRef pushViewController:third animated:YES];
      }
      - (void)popOne { [navRef popViewControllerAnimated:YES]; }
      - (void)popRoot { [navRef popToRootViewControllerAnimated:YES]; }
      - (void)switchTab { tabRef.selectedIndex = tabRef.selectedIndex == 0 ? 1 : 0; }
      - (void)viewDidLoad {
        [super viewDidLoad];
        UILabel *hdr = [[UILabel alloc] initWithFrame:CGRectMake(20, 40, 300, 32)];
        hdr.accessibilityIdentifier = @"hdr";
        hdr.text = [NSString stringWithFormat:@"%@ depth=%lu tab=%lu",
          labelText, (unsigned long)navRef.viewControllers.count, (unsigned long)tabRef.selectedIndex];
        [self.view addSubview:hdr];

        UIButton *b1 = [[UIButton alloc] initWithFrame:CGRectMake(20, 90, 120, 36)];
        b1.accessibilityIdentifier = @"push";
        [b1 addTarget:self action:@selector(pushNext) forControlEvents:UIControlEventTouchUpInside];
        [self.view addSubview:b1];

        UIButton *b2 = [[UIButton alloc] initWithFrame:CGRectMake(150, 90, 120, 36)];
        b2.accessibilityIdentifier = @"pushThird";
        [b2 addTarget:self action:@selector(pushThird) forControlEvents:UIControlEventTouchUpInside];
        [self.view addSubview:b2];

        UIButton *b3 = [[UIButton alloc] initWithFrame:CGRectMake(20, 140, 120, 36)];
        b3.accessibilityIdentifier = @"pop";
        [b3 addTarget:self action:@selector(popOne) forControlEvents:UIControlEventTouchUpInside];
        [self.view addSubview:b3];

        UIButton *b4 = [[UIButton alloc] initWithFrame:CGRectMake(150, 140, 120, 36)];
        b4.accessibilityIdentifier = @"popRoot";
        [b4 addTarget:self action:@selector(popRoot) forControlEvents:UIControlEventTouchUpInside];
        [self.view addSubview:b4];

        UIButton *b5 = [[UIButton alloc] initWithFrame:CGRectMake(20, 190, 120, 36)];
        b5.accessibilityIdentifier = @"switchTab";
        [b5 addTarget:self action:@selector(switchTab) forControlEvents:UIControlEventTouchUpInside];
        [self.view addSubview:b5];
      }
      @end

      @interface AppDel : UIResponder <UIApplicationDelegate> { UIWindow *window; } @end
      @implementation AppDel
      - (void)applicationDidFinishLaunching:(UIApplication *)app {
        window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
        UITabBarController *tabs = [[UITabBarController alloc] init];
        UINavigationController *nav = [[UINavigationController alloc] init];
        nav.navigationBar.prefersLargeTitles = YES;
        LeafVC *home = [[LeafVC alloc] initWithName:@"Home" nav:nav tab:tabs];
        [nav setViewControllers:@[home] animated:NO];
        LeafVC *settings = [[LeafVC alloc] initWithName:@"Settings" nav:nav tab:tabs];
        [tabs setViewControllers:@[nav, settings] animated:NO];
        window.rootViewController = tabs;
        [window makeKeyAndVisible];
      }
      @end
      int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"AppDel"); }
    `)

    const byId = id => guest.tree[0].elements.find(e => e.identifier === id)

    // Starts on Tab 0 -> Nav -> Home
    assert.equal(byId('hdr').text, 'Home depth=1 tab=0')

    // Push Detail onto Nav
    guest.activate(byId('push').action)
    assert.equal(byId('hdr').text, 'Detail depth=2 tab=0')

    // Push Deep onto Nav
    guest.activate(byId('pushThird').action)
    assert.equal(byId('hdr').text, 'Deep depth=3 tab=0')

    // Pop one -> back to Detail
    guest.activate(byId('pop').action)
    assert.equal(byId('hdr').text, 'Detail depth=2 tab=0')

    // Push again then popToRoot -> back to Home
    guest.activate(byId('pushThird').action)
    assert.equal(byId('hdr').text, 'Deep depth=3 tab=0')
    guest.activate(byId('popRoot').action)
    assert.equal(byId('hdr').text, 'Home depth=1 tab=0')

    // Switch to Tab 1 -> Settings
    guest.activate(byId('switchTab').action)
    assert.equal(byId('hdr').text, 'Settings depth=1 tab=1')

    // Switch back to Tab 0 -> Home
    guest.activate(byId('switchTab').action)
    assert.equal(byId('hdr').text, 'Home depth=1 tab=0')
  })

test('UITableView and NSIndexPath query dataSource, populate cells, and reloadData',
  { skip: !hasCompiler }, async t => {
    const guest = await runObjCApp(t, `
      @interface TableVC : UIViewController {
        UITableView *table;
        NSInteger itemCount;
        UILabel *selectedLog;
      } @end
      @implementation TableVC
      - (NSInteger)numberOfSectionsInTableView:(UITableView *)tv { return 2; }
      - (NSInteger)tableView:(UITableView *)tv numberOfRowsInSection:(NSInteger)section {
        return section == 0 ? itemCount : 1;
      }
      - (UITableViewCell *)tableView:(UITableView *)tv cellForRowAtIndexPath:(NSIndexPath *)indexPath {
        UITableViewCell *cell = [tv dequeueReusableCellWithIdentifier:@"RowCell" forIndexPath:indexPath];
        cell.textLabel.text = [NSString stringWithFormat:@"S%ld-R%ld", (long)indexPath.section, (long)indexPath.row];
        cell.detailTextLabel.text = @"Detail";
        cell.accessoryType = UITableViewCellAccessoryDisclosureIndicator;
        return cell;
      }
      - (void)tableView:(UITableView *)tv didSelectRowAtIndexPath:(NSIndexPath *)indexPath {
        selectedLog.text = [NSString stringWithFormat:@"picked=%ld:%ld", (long)indexPath.section, (long)indexPath.row];
      }
      - (void)addRow {
        itemCount++;
        [table reloadData];
      }
      - (void)viewDidLoad {
        [super viewDidLoad];
        itemCount = 2;
        table = [[UITableView alloc] initWithFrame:CGRectMake(0, 50, 320, 300) style:UITableViewStylePlain];
        table.rowHeight = 50.0;
        [table registerClass:[UITableViewCell class] forCellReuseIdentifier:@"RowCell"];
        table.dataSource = self;
        table.delegate = self;
        [self.view addSubview:table];
        [table reloadData];

        selectedLog = [[UILabel alloc] initWithFrame:CGRectMake(10, 360, 200, 30)];
        selectedLog.accessibilityIdentifier = @"picked";
        selectedLog.text = @"none";
        [self.view addSubview:selectedLog];

        UIButton *addBtn = [[UIButton alloc] initWithFrame:CGRectMake(10, 400, 120, 36)];
        addBtn.accessibilityIdentifier = @"addRow";
        [addBtn addTarget:self action:@selector(addRow) forControlEvents:UIControlEventTouchUpInside];
        [self.view addSubview:addBtn];
      }
      @end
      @interface AppDel : UIResponder <UIApplicationDelegate> { UIWindow *window; } @end
      @implementation AppDel
      - (void)applicationDidFinishLaunching:(UIApplication *)app {
        window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
        window.rootViewController = [[TableVC alloc] init];
        [window makeKeyAndVisible];
      }
      @end
      int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"AppDel"); }
    `)

    const texts = () => guest.tree[0].elements.filter(e => e.kind === 'text').map(e => e.text)
    assert.ok(texts().includes('S0-R0'))
    assert.ok(texts().includes('S0-R1'))
    assert.ok(texts().includes('S1-R0'))
    assert.ok(!texts().includes('S0-R2'))

    // Verify stacked vertical bounds of populated rows
    const row0 = guest.tree[0].elements.find(e => e.text === 'S0-R0')
    const row1 = guest.tree[0].elements.find(e => e.text === 'S0-R1')
    const row2 = guest.tree[0].elements.find(e => e.text === 'S1-R0')
    assert.equal(row0.bounds.y, 54)
    assert.equal(row1.bounds.y, 104)
    assert.equal(row2.bounds.y, 154)

    // Tapping a cell invokes tableView:didSelectRowAtIndexPath:
    const cellViews = guest.tree[0].elements.filter(e => e.kind === 'view' && e.action)
    assert.equal(cellViews.length, 3)
    guest.activate(cellViews[1].action)
    assert.equal(guest.tree[0].elements.find(e => e.identifier === 'picked').text, 'picked=0:1')

    // Adding a row and calling reloadData populates the new cell
    guest.activate(guest.tree[0].elements.find(e => e.identifier === 'addRow').action)
    assert.ok(texts().includes('S0-R2'))
  })

test('UIView animation class methods execute animation blocks and completion blocks with YES',
  { skip: !hasCompiler }, async t => {
    const guest = await runObjCApp(t, `
      @interface AnimVC : UIViewController {
        UILabel *target;
        UILabel *summary;
      } @end
      @implementation AnimVC
      - (void)viewDidLoad {
        [super viewDidLoad];
        target = [[UILabel alloc] initWithFrame:CGRectMake(10, 10, 100, 30)];
        target.accessibilityIdentifier = @"target";
        target.text = @"Animated";
        [self.view addSubview:target];

        __block NSInteger animRuns = 0;
        __block NSInteger compYes = 0;

        [UIView animateWithDuration:0.25 animations:^{
          animRuns++;
          target.alpha = 0.75;
        }];
        [UIView animateWithDuration:0.25 animations:^{
          animRuns++;
        } completion:^(BOOL finished) {
          if (finished) compYes++;
        }];
        [UIView animateWithDuration:0.25 delay:0.1 options:0 animations:^{
          animRuns++;
        } completion:^(BOOL finished) {
          if (finished) compYes++;
        }];
        [UIView animateWithDuration:0.3 delay:0.0 usingSpringWithDamping:0.8 initialSpringVelocity:0.5 options:0 animations:^{
          animRuns++;
        } completion:^(BOOL finished) {
          if (finished) compYes++;
        }];
        [UIView transitionWithView:target duration:0.2 options:0 animations:^{
          animRuns++;
          target.frame = CGRectMake(30, 40, 120, 40);
        } completion:^(BOOL finished) {
          if (finished) compYes++;
        }];

        summary = [[UILabel alloc] initWithFrame:CGRectMake(10, 100, 240, 30)];
        summary.accessibilityIdentifier = @"summary";
        summary.text = [NSString stringWithFormat:@"anim=%ld comp=%ld", (long)animRuns, (long)compYes];
        [self.view addSubview:summary];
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

    const byId = id => guest.tree[0].elements.find(e => e.identifier === id)
    assert.equal(byId('summary').text, 'anim=5 comp=4')
    assert.equal(byId('target').opacity, 0.75)
    assert.deepEqual(byId('target').bounds, { x: 30, y: 40, width: 120, height: 40 })
  })

test('Haptic feedback generators emit structured haptic events in UIKit and hybrid apps',
  { skip: !hasCompiler }, async t => {
    const emitted = []
    const guest = await runObjCApp(t, `
      @interface HapticVC : UIViewController @end
      @implementation HapticVC
      - (void)viewDidLoad {
        [super viewDidLoad];
        UIImpactFeedbackGenerator *impact = [[UIImpactFeedbackGenerator alloc] initWithStyle:UIImpactFeedbackStyleHeavy];
        [impact prepare];
        [impact impactOccurred];
        [impact impactOccurredWithIntensity:0.4];

        UINotificationFeedbackGenerator *notif = [[UINotificationFeedbackGenerator alloc] init];
        [notif prepare];
        [notif notificationOccurred:UINotificationFeedbackTypeWarning];

        UISelectionFeedbackGenerator *sel = [[UISelectionFeedbackGenerator alloc] init];
        [sel prepare];
        [sel selectionChanged];
      }
      @end
      @interface AppDel : UIResponder <UIApplicationDelegate> { UIWindow *window; } @end
      @implementation AppDel
      - (void)applicationDidFinishLaunching:(UIApplication *)app {
        window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
        window.rootViewController = [[HapticVC alloc] init];
        [window makeKeyAndVisible];
      }
      @end
      int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"AppDel"); }
    `, { event: e => { if (e.kind === 'haptic') emitted.push(e) } })

    assert.equal(emitted.length, 4)
    assert.deepEqual(emitted[0], { kind: 'haptic', generator: 'impact', style: 'heavy', styleCode: 2, intensity: 1 })
    assert.equal(emitted[1].generator, 'impact')
    assert.equal(emitted[1].style, 'heavy')
    assert.ok(Math.abs(emitted[1].intensity - 0.4) < 1e-6)
    assert.deepEqual(emitted[2], { kind: 'haptic', generator: 'notification', type: 'warning', typeCode: 1 })
    assert.deepEqual(emitted[3], { kind: 'haptic', generator: 'selection' })

    // Also verify hybrid (non-UIApplicationMain) haptic + NSIndexPath dispatch
    const hybridEvents = []
    const g = new UIKit(uc, arm64Fixture(words => words(0x200, 0xd65f03c0)), {
      oil,
      event: e => { if (e.kind === 'haptic') hybridEvents.push(e) },
    })
    t.after(() => g.close())
    const send = (obj, sel, ...args) => Number(g.call(g.symbol('_objc_msgSend'), [obj, g.cstring(sel), ...args])[0])

    const genCls = g.symbol('_OBJC_CLASS_$_UIImpactFeedbackGenerator')
    const gen = send(send(genCls, 'alloc'), 'initWithStyle:', 0)
    send(gen, 'prepare')
    send(gen, 'impactOccurred')
    assert.deepEqual(hybridEvents, [{ kind: 'haptic', generator: 'impact', style: 'light', styleCode: 0, intensity: 1 }])

    const ipCls = g.symbol('_OBJC_CLASS_$_NSIndexPath')
    const ip = send(ipCls, 'indexPathForRow:inSection:', 7, 3)
    assert.equal(send(ip, 'row'), 7)
    assert.equal(send(ip, 'section'), 3)
  })

test('edge cases: CALayer/clipsToBounds reverse sync, clamping, stack removal, dequeue without indexPath, and nav initWithRootViewController',
  { skip: !hasCompiler }, async t => {
    const guest = await runObjCApp(t, `
      @interface EdgeVC : UIViewController {
        UILabel *out;
      } @end
      @implementation EdgeVC
      - (void)viewDidLoad {
        [super viewDidLoad];
        UIView *v = [[UIView alloc] initWithFrame:CGRectMake(0, 0, 50, 50)];
        v.layer.masksToBounds = YES;
        BOOL clips = v.clipsToBounds;

        UISlider *s = [[UISlider alloc] init];
        s.minimumValue = 0.0f;
        s.maximumValue = 10.0f;
        s.value = 99.0f;
        float clampedMax = s.value;
        s.value = -5.0f;
        float clampedMin = s.value;

        UIProgressView *p = [[UIProgressView alloc] initWithProgressViewStyle:0];
        p.progress = 2.5f;
        float pMax = p.progress;

        UILabel *x = [[UILabel alloc] init];
        UILabel *y = [[UILabel alloc] init];
        UIStackView *sv = [[UIStackView alloc] initWithArrangedSubviews:@[x, y]];
        [sv removeArrangedSubview:x];
        NSUInteger afterRemoveArranged = sv.arrangedSubviews.count;
        NSUInteger subviewsStillHaveBoth = sv.subviews.count;
        [y removeFromSuperview];
        NSUInteger afterRemoveFromSuper = sv.arrangedSubviews.count;

        UITableView *tv = [[UITableView alloc] initWithFrame:CGRectMake(0, 0, 200, 200) style:0];
        UITableViewCell *unreg = [tv dequeueReusableCellWithIdentifier:@"Missing"];
        [tv registerClass:[UITableViewCell class] forCellReuseIdentifier:@"Reg"];
        UITableViewCell *reg = [tv dequeueReusableCellWithIdentifier:@"Reg"];

        out = [[UILabel alloc] initWithFrame:CGRectMake(10, 10, 320, 40)];
        out.accessibilityIdentifier = @"out";
        out.text = [NSString stringWithFormat:@"clips=%d max=%d min=%d p=%d ra=%lu sv=%lu rfs=%lu unreg=%d reg=%d",
          (int)clips, (int)clampedMax, (int)clampedMin, (int)(pMax * 10),
          (unsigned long)afterRemoveArranged, (unsigned long)subviewsStillHaveBoth,
          (unsigned long)afterRemoveFromSuper, unreg == nil ? 1 : 0, reg != nil ? 1 : 0];
        [self.view addSubview:out];
      }
      @end
      @interface AppDel : UIResponder <UIApplicationDelegate> { UIWindow *window; } @end
      @implementation AppDel
      - (void)applicationDidFinishLaunching:(UIApplication *)app {
        window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
        EdgeVC *root = [[EdgeVC alloc] init];
        UINavigationController *nav = [[UINavigationController alloc] initWithRootViewController:root];
        if (nav.topViewController != root || nav.visibleViewController != root) return;
        window.rootViewController = nav;
        [window makeKeyAndVisible];
      }
      @end
      int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"AppDel"); }
    `)

    const out = guest.tree[0].elements.find(e => e.identifier === 'out')
    assert.equal(out.text, 'clips=1 max=10 min=0 p=10 ra=1 sv=2 rfs=0 unreg=1 reg=1')
  })
