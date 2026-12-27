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
  bundle: true, format: 'iife', globalName: 'uiKitMod', write: false,
}).outputFiles[0].text + ';uiKitMod', {
  URL, TextEncoder, TextDecoder, performance: globalThis.performance ?? { now: () => Date.now() },
})
const { iosUIKit } = uiBundle

async function compileAndLaunch(t, body, display = { width: 393, height: 852, top: 59, left: 0, bottom: 34, right: 0, scale: 2 }) {
  const dir = await mkdtemp(join(tmpdir(), 'web-sim-w8-uikit-'))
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
  const ops = [], hits = [], labels = [], boxes = []
  const ctx = {
    globalAlpha: 1, fillStyle: '', strokeStyle: '', lineWidth: 1, lineCap: 'butt', lineJoin: 'miter', lineDashOffset: 0,
    font: '', textAlign: 'left', textBaseline: 'middle',
    save: () => ops.push(['save']), restore: () => ops.push(['restore']),
    beginPath: () => ops.push(['beginPath']), closePath: () => ops.push(['closePath']),
    rect: (...a) => ops.push(['rect', ...a]), roundRect: (...a) => ops.push(['roundRect', ...a]),
    arc: (...a) => ops.push(['arc', ...a]), moveTo: (...a) => ops.push(['moveTo', ...a]),
    lineTo: (...a) => ops.push(['lineTo', ...a]), clip: () => ops.push(['clip']),
    fill: () => ops.push(['fill', ctx.fillStyle]), stroke: () => ops.push(['stroke', ctx.strokeStyle, ctx.lineWidth]),
    fillRect: (...a) => ops.push(['fillRect', ...a, ctx.fillStyle]),
    fillText: (t, x, y) => ops.push(['fillText', t, x, y]),
    measureText: t => ({ width: String(t).length * 7 }),
    translate: (...a) => ops.push(['translate', ...a]), transform: (...a) => ops.push(['transform', ...a]),
    setLineDash: d => ops.push(['setLineDash', d]),
    createLinearGradient: (...a) => {
      const stops = []
      const grad = { type: 'linear', args: a, stops, addColorStop: (o, c) => stops.push([o, c]) }
      ops.push(['linearGradient', a])
      return grad
    },
  }
  const paint = {
    ctx,
    m: { width, height, px: width, py: height, top: 0, bottom: 0, left: 0, right: 0, scale: 1 },
    box: (x, y, w, h, r, color) => boxes.push({ x, y, w, h, r, color }),
    label: (text, x, y, size, weight, color, align) => labels.push({ text, x, y, size, weight, color, align }),
    hit: (label, x, y, w, h, perform) => hits.push({ label, x, y, w, h, perform }),
    image: () => {}, save: () => ctx.save(), restore: () => ctx.restore(),
  }
  return { paint, ops, hits, labels, boxes }
}

const common = `
#import "Declarations.h"
#define NO ((BOOL)0)
#define YES ((BOOL)1)
static inline CGPoint CGPointMake(CGFloat x, CGFloat y) { return (CGPoint){x, y}; }
static inline CGSize CGSizeMake(CGFloat w, CGFloat h) { return (CGSize){w, h}; }
static inline UIEdgeInsets UIEdgeInsetsMake(CGFloat t, CGFloat l, CGFloat b, CGFloat r) { return (UIEdgeInsets){t, l, b, r}; }
enum {
  UIControlEventValueChanged = 1 << 12,
  UISemanticContentAttributeUnspecified = 0,
  UISemanticContentAttributeForceLeftToRight = 1,
  UISemanticContentAttributeForceRightToLeft = 2,
  UIStackViewDistributionFill = 0,
  UIStackViewDistributionFillEqually = 1,
  UIStackViewAlignmentFill = 0,
  UIStackViewAlignmentCenter = 3,
  UIMenuElementAttributesDestructive = 1 << 1,
  UIMenuElementAttributesHidden = 1 << 2,
  UIMenuElementAttributesDisabled = 1 << 0,
};
@interface NSArray<ObjectType> : NSObject
+ (instancetype)arrayWithObjects:(const ObjectType *)objects count:(NSUInteger)cnt;
@property(readonly) NSUInteger count;
- (ObjectType)objectAtIndex:(NSUInteger)index;
- (ObjectType)objectAtIndexedSubscript:(NSUInteger)index;
@end
@interface NSMutableArray<ObjectType> : NSArray
- (void)addObject:(ObjectType)object;
- (void)removeObjectAtIndex:(NSUInteger)index;
- (void)insertObject:(ObjectType)object atIndex:(NSUInteger)index;
@end
@interface NSAttributedString : NSObject
- (instancetype)initWithString:(NSString *)string;
- (NSString *)string;
@end
@interface NSMutableAttributedString : NSAttributedString
@end
@interface NSIndexPath : NSObject
+ (instancetype)indexPathForRow:(NSInteger)row inSection:(NSInteger)section;
@property(nonatomic, readonly) NSInteger section, row;
@end
@interface UIColor (W8)
+ (UIColor *)colorWithRed:(CGFloat)r green:(CGFloat)g blue:(CGFloat)b alpha:(CGFloat)a;
+ (UIColor *)redColor;
+ (UIColor *)blueColor;
+ (UIColor *)greenColor;
+ (UIColor *)whiteColor;
+ (UIColor *)blackColor;
+ (UIColor *)grayColor;
- (BOOL)getRed:(CGFloat *)r green:(CGFloat *)g blue:(CGFloat *)b alpha:(CGFloat *)a;
@end
@protocol UITableViewDataSource @end
@protocol UITableViewDelegate @end
@protocol UITextViewDelegate @end
@protocol UIPickerViewDataSource @end
@protocol UIPickerViewDelegate @end
@protocol UIContextMenuInteractionDelegate @end
@protocol UIColorPickerViewControllerDelegate @end
@interface UIView (W8)
@property(nonatomic) NSInteger semanticContentAttribute;
@property(nonatomic, readonly) NSInteger effectiveUserInterfaceLayoutDirection;
@property(nonatomic) UIEdgeInsets layoutMargins;
@property(nonatomic) BOOL clipsToBounds;
- (void)addInteraction:(id)interaction;
- (void)removeInteraction:(id)interaction;
@property(nonatomic, readonly) NSArray *interactions;
@end
@interface UIScrollView : UIView
@property(nonatomic) CGSize contentSize;
@property(nonatomic) CGPoint contentOffset;
@property(nonatomic, assign) id delegate;
@property(nonatomic, strong) id refreshControl;
@property(nonatomic) BOOL scrollEnabled;
@property(nonatomic) UIEdgeInsets contentInset;
- (void)setContentOffset:(CGPoint)point animated:(BOOL)animated;
@end
@interface UIStackView : UIView
- (instancetype)initWithArrangedSubviews:(NSArray *)views;
- (void)addArrangedSubview:(UIView *)view;
@property(nonatomic, readonly) NSArray *arrangedSubviews;
@property(nonatomic) NSInteger axis;
@property(nonatomic) CGFloat spacing;
@property(nonatomic) NSInteger alignment;
@property(nonatomic) NSInteger distribution;
@property(nonatomic) BOOL isLayoutMarginsRelativeArrangement;
- (void)setCustomSpacing:(CGFloat)spacing afterView:(UIView *)view;
- (CGFloat)customSpacingAfterView:(UIView *)view;
@end
@interface UITableViewCell : UIView
- (instancetype)initWithStyle:(NSInteger)style reuseIdentifier:(NSString *)identifier;
@property(nonatomic, readonly) UILabel *textLabel, *detailTextLabel;
@property(nonatomic, readonly) UIView *contentView;
@property(nonatomic) NSInteger accessoryType;
@property(nonatomic) BOOL editing;
@end
@interface UITableView : UIScrollView
- (instancetype)initWithFrame:(CGRect)frame style:(NSInteger)style;
@property(nonatomic, assign) id dataSource;
@property(nonatomic, assign) id delegate;
@property(nonatomic) CGFloat rowHeight;
@property(nonatomic, getter=isEditing) BOOL editing;
- (void)setEditing:(BOOL)editing animated:(BOOL)animated;
- (id)dequeueReusableCellWithIdentifier:(NSString *)identifier;
- (void)reloadData;
- (void)deleteRowsAtIndexPaths:(NSArray *)paths withRowAnimation:(NSInteger)animation;
@end
@interface UITextView : UIScrollView
@property(nonatomic, copy) NSString *text;
@property(nonatomic, copy) id attributedText;
@property(nonatomic, getter=isEditable) BOOL editable;
@property(nonatomic, getter=isSelectable) BOOL selectable;
@property(nonatomic, copy) NSString *placeholder;
@property(nonatomic, assign) id delegate;
@property(nonatomic, strong) UIColor *textColor;
@property(nonatomic, strong) UIFont *font;
@end
@interface UIPickerView : UIView
@property(nonatomic, assign) id dataSource;
@property(nonatomic, assign) id delegate;
@property(nonatomic, readonly) NSInteger numberOfComponents;
- (NSInteger)numberOfRowsInComponent:(NSInteger)component;
- (void)selectRow:(NSInteger)row inComponent:(NSInteger)component animated:(BOOL)animated;
- (NSInteger)selectedRowInComponent:(NSInteger)component;
- (void)reloadAllComponents;
- (void)reloadComponent:(NSInteger)component;
@end
@class UIMenu;
@interface UIAction : NSObject
+ (instancetype)actionWithTitle:(NSString *)title image:(id)image identifier:(NSString *)identifier handler:(void (^)(UIAction *action))handler;
@property(nonatomic, copy) NSString *title;
@property(nonatomic, copy) NSString *identifier;
@property(nonatomic) NSInteger attributes;
@property(nonatomic) NSInteger state;
@property(nonatomic) BOOL enabled;
@end
@interface UIMenu : NSObject
+ (instancetype)menuWithTitle:(NSString *)title children:(NSArray *)children;
+ (instancetype)menuWithChildren:(NSArray *)children;
@property(nonatomic, copy) NSString *title;
@property(nonatomic, readonly) NSArray *children;
@end
@interface UIContextMenuConfiguration : NSObject
+ (instancetype)configurationWithIdentifier:(id)identifier previewProvider:(id)preview actionProvider:(UIMenu *(^)(NSArray *suggested))provider;
@property(nonatomic, readonly) id identifier;
@end
@interface UIContextMenuInteraction : NSObject
- (instancetype)initWithDelegate:(id)delegate;
@property(nonatomic, assign) id delegate;
- (CGPoint)locationInView:(UIView *)view;
@end
@interface UIColorWell : UIControl
@property(nonatomic, strong) UIColor *selectedColor;
@property(nonatomic) BOOL supportsAlpha;
@property(nonatomic, copy) NSString *title;
@end
@interface UIColorPickerViewController : UIViewController
@property(nonatomic, assign) id delegate;
@property(nonatomic, strong) UIColor *selectedColor;
@property(nonatomic) BOOL supportsAlpha;
@end
@interface UIBarButtonItem : NSObject
- (instancetype)initWithTitle:(NSString *)title style:(NSInteger)style target:(id)target action:(SEL)action;
@end
@interface UINavigationItem : NSObject
@property(nonatomic, copy) NSString *title;
@property(nonatomic, strong) UIBarButtonItem *leftBarButtonItem, *rightBarButtonItem;
@property(nonatomic) NSInteger largeTitleDisplayMode;
@end
@interface UINavigationBar : UIView
@property(nonatomic) BOOL prefersLargeTitles;
@property(nonatomic) BOOL translucent;
@end
@interface UINavigationController : UIViewController
- (instancetype)initWithRootViewController:(UIViewController *)root;
- (void)pushViewController:(UIViewController *)vc animated:(BOOL)animated;
- (void)setViewControllers:(NSArray *)vcs animated:(BOOL)animated;
@property(nonatomic, readonly) UINavigationBar *navigationBar;
@property(nonatomic, readonly) UIViewController *topViewController;
@property(nonatomic, readonly) NSArray *viewControllers;
@end
@interface UITabBarItem : NSObject
- (instancetype)initWithTitle:(NSString *)title image:(id)image tag:(NSInteger)tag;
@property(nonatomic, copy) NSString *title;
@property(nonatomic, copy) NSString *badgeValue;
@property(nonatomic, strong) UIColor *badgeColor;
@end
@interface UITabBar : UIView
@property(nonatomic) BOOL translucent;
@end
@interface UITabBarController : UIViewController
@property(nonatomic, copy) NSArray *viewControllers;
@property(nonatomic) NSUInteger selectedIndex;
@property(nonatomic, readonly) UITabBar *tabBar;
@property(nonatomic, readonly) UIViewController *selectedViewController;
@end
@interface UIViewController (W8)
@property(nonatomic, copy) NSString *title;
@property(nonatomic, readonly) UINavigationItem *navigationItem;
@property(nonatomic, readonly) UITabBarItem *tabBarItem;
@property(nonatomic, readonly) UINavigationController *navigationController;
@property(nonatomic, readonly) UITabBarController *tabBarController;
- (void)presentViewController:(UIViewController *)vc animated:(BOOL)animated completion:(void (^)(void))completion;
- (void)dismissViewControllerAnimated:(BOOL)flag completion:(void (^)(void))completion;
@end
`

async function launch(t, body) {
  return compileAndLaunch(t, common + body)
}

const render = (g, opts = {}) => {
  const m = makeMockPaint(opts.width ?? 393, opts.height ?? 852)
  iosUIKit({ paint: m.paint, scene: { tree: g.tree, colors: [] }, dark: false, images: {}, scroll: 0,
    repaint: () => {}, activate: id => g.activateUIKit(id), ...opts })
  return m
}

// 11. UITableView editing mode minus and confirm delete.
test('UITableView editing draws a minus control, reveals confirm delete, and commits', { skip: !compiler }, async t => {
  const g = await launch(t, `
    @interface EditVC : UIViewController <UITableViewDataSource, UITableViewDelegate> { UITableView *table; UILabel *status; }
    @end
    @implementation EditVC
    - (void)viewDidLoad {
      [super viewDidLoad];
      status = [[UILabel alloc] initWithFrame:CGRectMake(10, 40, 300, 30)];
      status.text = @"idle";
      [self.view addSubview:status];
      table = [[UITableView alloc] initWithFrame:CGRectMake(0, 100, 393, 300) style:0];
      table.dataSource = self; table.delegate = self; table.rowHeight = 50;
      [self.view addSubview:table];
      [table reloadData];
      [table setEditing:YES animated:NO];
    }
    - (NSInteger)tableView:(UITableView *)t numberOfRowsInSection:(NSInteger)s { return 2; }
    - (UITableViewCell *)tableView:(UITableView *)t cellForRowAtIndexPath:(NSIndexPath *)p {
      UITableViewCell *c = [t dequeueReusableCellWithIdentifier:@"c"];
      if (!c) c = [[UITableViewCell alloc] initWithStyle:0 reuseIdentifier:@"c"];
      c.textLabel.text = p.row == 0 ? @"Alpha" : @"Bravo";
      return c;
    }
    - (BOOL)tableView:(UITableView *)t canEditRowAtIndexPath:(NSIndexPath *)p { return p.row == 0; }
    - (NSString *)tableView:(UITableView *)t titleForDeleteConfirmationButtonForRowAtIndexPath:(NSIndexPath *)p { return @"Remove"; }
    - (void)tableView:(UITableView *)t commitEditingStyle:(NSInteger)style forRowAtIndexPath:(NSIndexPath *)p {
      status.text = [NSString stringWithFormat:@"commit %ld at %ld.%ld", (long)style, (long)p.section, (long)p.row];
    }
    @end
    @interface AppDel : NSObject <UIApplicationDelegate> { UIWindow *window; } @end
    @implementation AppDel
    - (void)applicationDidFinishLaunching:(UIApplication *)app {
      window = [[UIWindow alloc] initWithFrame:[[UIScreen mainScreen] bounds]];
      window.rootViewController = [[EditVC alloc] init];
      [window makeKeyAndVisible];
    }
    @end
    int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"AppDel"); }
  `)
  let cells = g.tree[0].elements.filter(e => e.controlKind === 'tablecell')
  assert.equal(cells.length, 2)
  assert.equal(cells[0].editing, true)
  assert.ok(cells[0].editMinusAction > 0)
  assert.equal(cells[1].canDeleteRow, false)
  let m = render(g)
  assert.ok(m.hits.some(h => h.label === 'Delete Control'))
  const x = cells[0].bounds.x, y = cells[0].bounds.y
  assert.ok(m.boxes.some(b => b.color === '#ff3b30' && b.x <= x + 30 && b.y >= y && b.r === 11))
  g.activateUIKit(cells[0].editMinusAction)
  cells = g.tree[0].elements.filter(e => e.controlKind === 'tablecell')
  assert.equal(cells[0].editDeleteRevealed, true)
  assert.ok(cells[0].editDeleteAction > 0)
  m = render(g)
  const del = m.hits.find(h => h.label === 'Remove')
  assert.ok(del)
  del.perform()
  assert.ok(g.tree[0].elements.some(e => e.text === 'commit 1 at 0.0'))
})

// 12. UITableView reorder handle and drag dispatch.
test('UITableView editing reorder handle dispatches moveRowAtIndexPath on drag', { skip: !compiler }, async t => {
  const g = await launch(t, `
    @interface MoveVC : UIViewController <UITableViewDataSource, UITableViewDelegate> { UITableView *table; UILabel *status; }
    @end
    @implementation MoveVC
    - (void)viewDidLoad {
      [super viewDidLoad];
      status = [[UILabel alloc] initWithFrame:CGRectMake(10, 40, 300, 30)];
      status.text = @"idle";
      [self.view addSubview:status];
      table = [[UITableView alloc] initWithFrame:CGRectMake(0, 100, 393, 300) style:0];
      table.dataSource = self; table.delegate = self; table.rowHeight = 50;
      [self.view addSubview:table];
      [table reloadData];
      [table setEditing:YES animated:NO];
    }
    - (NSInteger)tableView:(UITableView *)t numberOfRowsInSection:(NSInteger)s { return 3; }
    - (UITableViewCell *)tableView:(UITableView *)t cellForRowAtIndexPath:(NSIndexPath *)p {
      UITableViewCell *c = [t dequeueReusableCellWithIdentifier:@"c"];
      if (!c) c = [[UITableViewCell alloc] initWithStyle:0 reuseIdentifier:@"c"];
      c.textLabel.text = [NSString stringWithFormat:@"Row %ld", (long)p.row];
      return c;
    }
    - (BOOL)tableView:(UITableView *)t canMoveRowAtIndexPath:(NSIndexPath *)p { return YES; }
    - (void)tableView:(UITableView *)t moveRowAtIndexPath:(NSIndexPath *)from toIndexPath:(NSIndexPath *)to {
      status.text = [NSString stringWithFormat:@"move %ld.%ld -> %ld.%ld", (long)from.section, (long)from.row, (long)to.section, (long)to.row];
    }
    @end
    @interface AppDel : NSObject <UIApplicationDelegate> { UIWindow *window; } @end
    @implementation AppDel
    - (void)applicationDidFinishLaunching:(UIApplication *)app {
      window = [[UIWindow alloc] initWithFrame:[[UIScreen mainScreen] bounds]];
      window.rootViewController = [[MoveVC alloc] init];
      [window makeKeyAndVisible];
    }
    @end
    int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"AppDel"); }
  `)
  const cells = g.tree[0].elements.filter(e => e.controlKind === 'tablecell')
  assert.equal(cells.length, 3)
  assert.equal(cells[0].canMoveRow, true)
  assert.ok(cells[0].reorderAction > 0)
  const m = render(g)
  assert.ok(m.labels.some(l => l.text === '≡'))
  const tableEntry = [...g.objects].find(([, r]) => (r.base || r.name) === 'UITableView')
  assert.ok(tableEntry)
  const tablePtr = tableEntry[0]
  const grabX = 376, y0 = cells[0].bounds.y + 25, y2 = cells[2].bounds.y + 25
  assert.equal(g.applyUIKitScroll({ viewId: tablePtr, x: grabX, y: y0 - 2, deltaX: 0, deltaY: 4, phase: 'interacting' }), true)
  assert.equal(g.applyUIKitScroll({ viewId: tablePtr, x: grabX, y: y2, deltaX: 0, deltaY: 0, phase: 'idle' }), true)
  assert.ok(g.tree[0].elements.some(e => e.text === 'move 0.0 -> 0.2'), g.tree[0].elements.map(e => e.text).filter(Boolean).join('|'))
})

// 13. RTL mirroring for stack, table cell, and navigation items.
test('semanticContentAttribute mirrors horizontal stacks, table cells, and navigation buttons', { skip: !compiler }, async t => {
  const g = await launch(t, `
    @interface RootVC : UIViewController <UITableViewDataSource, UITableViewDelegate> { }
    @end
    @implementation RootVC
    - (void)viewDidLoad {
      [super viewDidLoad];
      self.title = @"Home";
      self.navigationItem.leftBarButtonItem = [[UIBarButtonItem alloc] initWithTitle:@"Cancel" style:0 target:nil action:0];
      self.navigationItem.rightBarButtonItem = [[UIBarButtonItem alloc] initWithTitle:@"Add" style:0 target:nil action:0];
      UIStackView *stack = [[UIStackView alloc] initWithFrame:CGRectMake(10, 120, 300, 40)];
      stack.axis = 0; stack.spacing = 10;
      UILabel *a = [[UILabel alloc] initWithFrame:CGRectMake(0, 0, 50, 40)]; a.text = @"A";
      UILabel *b = [[UILabel alloc] initWithFrame:CGRectMake(0, 0, 50, 40)]; b.text = @"B";
      UILabel *c = [[UILabel alloc] initWithFrame:CGRectMake(0, 0, 50, 40)]; c.text = @"C";
      [stack addArrangedSubview:a]; [stack addArrangedSubview:b]; [stack addArrangedSubview:c];
      [stack setCustomSpacing:20 afterView:a];
      stack.semanticContentAttribute = 2;
      [self.view addSubview:stack];

      UIStackView *margins = [[UIStackView alloc] initWithFrame:CGRectMake(10, 200, 300, 60)];
      margins.axis = 0; margins.spacing = 10;
      margins.isLayoutMarginsRelativeArrangement = YES;
      margins.layoutMargins = UIEdgeInsetsMake(10, 20, 10, 30);
      UILabel *d = [[UILabel alloc] initWithFrame:CGRectMake(0, 0, 50, 20)]; d.text = @"D";
      UILabel *e = [[UILabel alloc] initWithFrame:CGRectMake(0, 0, 50, 20)]; e.text = @"E";
      [margins addArrangedSubview:d]; [margins addArrangedSubview:e];
      [self.view addSubview:margins];

      UITableView *table = [[UITableView alloc] initWithFrame:CGRectMake(0, 300, 393, 160) style:0];
      table.dataSource = self; table.rowHeight = 50;
      table.semanticContentAttribute = 2;
      [self.view addSubview:table]; [table reloadData];
    }
    - (NSInteger)tableView:(UITableView *)t numberOfRowsInSection:(NSInteger)s { return 1; }
    - (UITableViewCell *)tableView:(UITableView *)t cellForRowAtIndexPath:(NSIndexPath *)p {
      UITableViewCell *cell = [t dequeueReusableCellWithIdentifier:@"c"];
      if (!cell) cell = [[UITableViewCell alloc] initWithStyle:0 reuseIdentifier:@"c"];
      cell.textLabel.text = @"RtlRow";
      cell.accessoryType = 1;
      return cell;
    }
    @end
    @interface AppDel : NSObject <UIApplicationDelegate> { UIWindow *window; } @end
    @implementation AppDel
    - (void)applicationDidFinishLaunching:(UIApplication *)app {
      window = [[UIWindow alloc] initWithFrame:[[UIScreen mainScreen] bounds]];
      UINavigationController *nav = [[UINavigationController alloc] initWithRootViewController:[[RootVC alloc] init]];
      nav.navigationBar.semanticContentAttribute = 2;
      window.rootViewController = nav;
      [window makeKeyAndVisible];
    }
    @end
    int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"AppDel"); }
  `, )
  // stack configured RTL on stack itself; display passed default top/left; root is nav.
  const els = g.tree[0].elements
  const txt = s => els.find(e => e.text === s)
  // RTL stack: A at right, custom spacing 20 after A
  assert.equal(txt('A').bounds.x, 260)
  assert.equal(txt('B').bounds.x, 190)
  assert.equal(txt('C').bounds.x, 130)
  // margins arrangement: local x = 20, y = 200 + 10; height fill = 40
  const d = els.find(e => e.text === 'D'), e = els.find(el => el.text === 'E')
  assert.deepEqual([d.bounds.x, d.bounds.y, d.bounds.width, d.bounds.height], [30, 210, 50, 40])
  assert.deepEqual([e.bounds.x, e.bounds.y], [90, 210])
  // table cell RTL
  const cell = els.find(n => n.controlKind === 'tablecell')
  assert.equal(cell.rtl, true)
  const row = els.find(n => n.text === 'RtlRow')
  assert.equal(row.bounds.x, 36)
  assert.equal(row.align, 'right')
  // nav bar buttons mirrored: Cancel (left) moves right, Add (right) moves left
  const cancel = els.find(n => n.kind === 'button' && n.text === 'Cancel')
  const add = els.find(n => n.kind === 'button' && n.text === 'Add')
  assert.equal(cancel.bounds.x, 309)
  assert.equal(add.bounds.x, 12)
})

// 14. UITextView text, attributedText, delegate callbacks, placeholder and scroll offset.
test('UITextView supports text editing delegates, placeholder, attributed text, and scroll offsets', { skip: !compiler }, async t => {
  const g = await launch(t, `
    @interface TVC : UIViewController <UITextViewDelegate> { UITextView *tv; UILabel *status; }
    - (void)setAttr;
    @end
    @implementation TVC
    - (void)setAttr {
      NSMutableAttributedString *a = [[NSMutableAttributedString alloc] initWithString:@"Attributed"];
      tv.attributedText = a;
    }
    - (void)viewDidLoad {
      [super viewDidLoad];
      status = [[UILabel alloc] initWithFrame:CGRectMake(10, 40, 360, 30)];
      status.text = @"idle";
      [self.view addSubview:status];
      tv = [[UITextView alloc] initWithFrame:CGRectMake(20, 100, 300, 160)];
      tv.delegate = self;
      tv.placeholder = @"Write notes";
      tv.font = [UIFont systemFontOfSize:16];
      tv.textColor = [UIColor blackColor];
      tv.contentSize = CGSizeMake(300, 600);
      [self.view addSubview:tv];
      UIButton *attr = [UIButton buttonWithType:1];
      attr.frame = CGRectMake(20, 280, 120, 40);
      [attr setTitle:@"Attr" forState:0];
      [attr addTarget:self action:@selector(setAttr) forControlEvents:1 << 6];
      [self.view addSubview:attr];
    }
    - (void)textViewDidBeginEditing:(UITextView *)textView { status.text = @"begin"; }
    - (void)textViewDidChange:(UITextView *)textView {
      status.text = [NSString stringWithFormat:@"change:%@", textView.text];
    }
    - (void)textViewDidEndEditing:(UITextView *)textView { status.text = @"end"; }
    @end
    @interface AppDel : NSObject <UIApplicationDelegate> { UIWindow *window; } @end
    @implementation AppDel
    - (void)applicationDidFinishLaunching:(UIApplication *)app {
      window = [[UIWindow alloc] initWithFrame:[[UIScreen mainScreen] bounds]];
      window.rootViewController = [[TVC alloc] init];
      [window makeKeyAndVisible];
    }
    @end
    int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"AppDel"); }
  `)
  let node = g.tree[0].elements.find(e => e.controlKind === 'textview')
  assert.ok(node)
  assert.equal(node.multiline, true)
  assert.equal(node.placeholder, 'Write notes')
  assert.equal(node.editable, true)
  assert.equal(node.selectable, true)
  assert.ok(node.action > 0)
  // placeholder rendering uses muted style
  let m = render(g)
  assert.ok(m.labels.some(l => l.text === 'Write notes'))
  assert.ok(m.hits.some(h => h.label === 'Write notes'))
  // tap begins editing
  g.activateUIKit(node.action)
  assert.ok(g.tree[0].elements.some(e => e.text === 'begin'))
  // edit triggers change
  assert.equal(g.editUIKitTextView(node.action, 'line one\\nline two', false), true)
  assert.ok(g.tree[0].elements.some(e => e.text === 'change:line one\\nline two'), JSON.stringify(g.tree[0].elements.filter(e=>e.text).map(e=>e.text)))
  // attributed text -> text mirrors
  g.activateUIKit(node.action)
  assert.equal(g.editUIKitTextView(node.action, 'real change', false), true)
  // set attributed via direct guest? use runtime message through a button isn't needed; edit text setter tested via runtime
  // scroll offset updates node and rendered position
  node = g.tree[0].elements.find(e => e.controlKind === 'textview')
  const sb = node.bounds
  // simulate scroll via updateScrollGeometry/scrollUIKit: deltaY=-? scrollUIKit(deltaY) subtracts current; use positive down
  g.scrollUIKit(80, 0, { x: sb.x + 20, y: sb.y + 20 })
  node = g.tree[0].elements.find(e => e.controlKind === 'textview')
  assert.equal(node.scrollOffsetY, 80)
  // end editing
  assert.equal(g.editUIKitTextView(node.action, 'done', true), true)
  assert.ok(g.tree[0].elements.some(e => e.text === 'end'))
  // attributedText updates displayed text
  const attrBtn = g.tree[0].elements.find(e => e.kind === 'button')
  g.activateUIKit(attrBtn.action)
  node = g.tree[0].elements.find(e => e.controlKind === 'textview')
  assert.equal(node.value, 'Attributed')
  // selectable flag and placeholder when cleared
  assert.equal(g.editUIKitTextView(node.action, '', false), true)
  node = g.tree[0].elements.find(e => e.controlKind === 'textview')
  assert.equal(node.value, '')
  assert.equal(node.selectable, true)
})

// 15. UIPickerView multi-component selection.
test('UIPickerView supports multiple components, titles, selection, and delegate callbacks', { skip: !compiler }, async t => {
  const g = await launch(t, `
    @interface PickVC : UIViewController <UIPickerViewDataSource, UIPickerViewDelegate> { UIPickerView *picker; UILabel *status; }
    @end
    @implementation PickVC
    - (void)viewDidLoad {
      [super viewDidLoad];
      status = [[UILabel alloc] initWithFrame:CGRectMake(10, 40, 360, 30)];
      status.text = @"idle";
      [self.view addSubview:status];
      picker = [[UIPickerView alloc] initWithFrame:CGRectMake(20, 100, 340, 180)];
      picker.dataSource = self; picker.delegate = self;
      [self.view addSubview:picker];
      [picker reloadAllComponents];
    }
    - (NSInteger)numberOfComponentsInPickerView:(UIPickerView *)p { return 2; }
    - (NSInteger)pickerView:(UIPickerView *)p numberOfRowsInComponent:(NSInteger)c { return c == 0 ? 3 : 2; }
    - (NSString *)pickerView:(UIPickerView *)p titleForRow:(NSInteger)row forComponent:(NSInteger)c {
      return c == 0 ? @[@"Red", @"Green", @"Blue"][row] : @[@"Small", @"Large"][row];
    }
    - (void)pickerView:(UIPickerView *)p didSelectRow:(NSInteger)row inComponent:(NSInteger)c {
      status.text = [NSString stringWithFormat:@"pick %ld:%ld", (long)c, (long)row];
    }
    @end
    @interface AppDel : NSObject <UIApplicationDelegate> { UIWindow *window; } @end
    @implementation AppDel
    - (void)applicationDidFinishLaunching:(UIApplication *)app {
      window = [[UIWindow alloc] initWithFrame:[[UIScreen mainScreen] bounds]];
      window.rootViewController = [[PickVC alloc] init];
      [window makeKeyAndVisible];
    }
    @end
    int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"AppDel"); }
  `)
  let node = g.tree[0].elements.find(e => e.controlKind === 'picker')
  assert.ok(node)
  assert.equal(node.componentCount, 2)
  assert.deepEqual(node.selectedRows, [0, 0])
  assert.deepEqual(node.pickerComponents[0].titles, ['Red', 'Green', 'Blue'])
  assert.deepEqual(node.pickerComponents[1].titles, ['Small', 'Large'])
  const m = render(g)
  assert.ok(m.labels.some(l => l.text === 'Red'))
  assert.ok(m.labels.some(l => l.text === 'Small'))
  const green = m.hits.find(h => h.label === 'Green')
  assert.ok(green)
  green.perform()
  assert.ok(g.tree[0].elements.some(e => e.text === 'pick 0:1'))
  node = g.tree[0].elements.find(e => e.controlKind === 'picker')
  assert.deepEqual(node.selectedRows, [1, 0])
  // selectRow:inComponent: does not call delegate
  g.activateUIKit(node.pickerComponents[1].rowActions[1])
  assert.ok(g.tree[0].elements.some(e => e.text === 'pick 1:1'))
  node = g.tree[0].elements.find(e => e.controlKind === 'picker')
  assert.deepEqual(node.selectedRows, [1, 1])
  // direct runtime helper too
  assert.equal(g.selectUIKitPickerRow(node.pickerComponents[0].rowActions[2], 0, 2, true), true)
  assert.ok(g.tree[0].elements.some(e => e.text === 'pick 0:2'))
  // vertical drag selects a new row through the picker wheel
  assert.equal(g.selectUIKitPickerRow(node.pickerComponents[0].rowActions[0], 0, 0, false), true)
  const pickerPtr = [...g.objects].find(([, r]) => (r.base || r.name) === 'UIPickerView')[0]
  assert.equal(g.applyUIKitScroll({ viewId: pickerPtr, x: 100, y: 186, deltaX: 0, deltaY: 4, phase: 'interacting' }), true)
  assert.equal(g.applyUIKitScroll({ viewId: pickerPtr, x: 100, y: 126, deltaX: 0, deltaY: 60, phase: 'interacting' }), true)
  assert.equal(g.applyUIKitScroll({ viewId: pickerPtr, x: 100, y: 126, deltaX: 0, deltaY: 0, phase: 'idle' }), true)
  assert.ok(g.tree[0].elements.some(e => e.text === 'pick 0:2'), g.tree[0].elements.map(e => e.text).filter(Boolean).join('|'))
})

// 16. UIContextMenuInteraction with UIMenu and UIAction.
test('UIContextMenuInteraction resolves UIMenu and UIAction handlers', { skip: !compiler }, async t => {
  const g = await launch(t, `
    @interface MenuVC : UIViewController <UIContextMenuInteractionDelegate> { UILabel *box; UILabel *status; }
    @end
    @implementation MenuVC
    - (void)viewDidLoad {
      [super viewDidLoad];
      status = [[UILabel alloc] initWithFrame:CGRectMake(10, 40, 360, 30)];
      status.text = @"idle";
      [self.view addSubview:status];
      box = [[UILabel alloc] initWithFrame:CGRectMake(20, 100, 220, 100)];
      box.text = @"Hold me";
      box.backgroundColor = [UIColor whiteColor];
      [self.view addSubview:box];
      UIContextMenuInteraction *mi = [[UIContextMenuInteraction alloc] initWithDelegate:self];
      [box addInteraction:mi];
    }
    - (UIContextMenuConfiguration *)contextMenuInteraction:(UIContextMenuInteraction *)interaction configurationForMenuAtLocation:(CGPoint)location {
      return [UIContextMenuConfiguration configurationWithIdentifier:nil previewProvider:nil actionProvider:^UIMenu *(NSArray *suggested) {
        UIAction *copy = [UIAction actionWithTitle:@"Copy" image:nil identifier:nil handler:^(UIAction *a) {
          status.text = @"copied";
        }];
        UIAction *delete = [UIAction actionWithTitle:@"Delete" image:nil identifier:nil handler:^(UIAction *a) {
          status.text = @"deleted";
        }];
        delete.attributes = UIMenuElementAttributesDestructive;
        return [UIMenu menuWithTitle:@"" children:@[copy, delete]];
      }];
    }
    @end
    @interface AppDel : NSObject <UIApplicationDelegate> { UIWindow *window; } @end
    @implementation AppDel
    - (void)applicationDidFinishLaunching:(UIApplication *)app {
      window = [[UIWindow alloc] initWithFrame:[[UIScreen mainScreen] bounds]];
      window.rootViewController = [[MenuVC alloc] init];
      [window makeKeyAndVisible];
    }
    @end
    int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"AppDel"); }
  `)
  const boxNode = g.tree[0].elements.find(e => e.text === 'Hold me')
  assert.ok(boxNode)
  assert.ok(Array.isArray(boxNode.ctxMenu) && boxNode.ctxMenu.length === 2)
  assert.equal(boxNode.ctxMenu[0].text, 'Copy')
  assert.equal(boxNode.ctxMenu[1].text, 'Delete')
  assert.equal(boxNode.ctxMenu[1].role, 'destructive')
  const m = render(g)
  // long press row registration via renderer row callback
  let registered = null
  const m2 = makeMockPaint()
  iosUIKit({ paint: m2.paint, scene: { tree: g.tree, colors: [] }, dark: false, images: {}, scroll: 0,
    repaint: () => {}, activate: id => g.activateUIKit(id), row: node => { registered = node } })
  assert.ok(registered && Array.isArray(registered.menu) && registered.menu.length === 2)
  // invoking the menu action dispatches the handler
  g.activateUIKit(boxNode.ctxMenu[0].action)
  assert.ok(g.tree[0].elements.some(e => e.text === 'copied'))
})

// 17. UIColorWell and UIColorPickerViewController preset/RGB selection.
test('UIColorWell and UIColorPickerViewController present pickers and dispatch delegate/target callbacks', { skip: !compiler }, async t => {
  const g = await launch(t, `
    @interface ColorVC : UIViewController <UIColorPickerViewControllerDelegate> { UIColorWell *well; UILabel *status; UIColorPickerViewController *pvc; }
    @end
    @implementation ColorVC
    - (void)viewDidLoad {
      [super viewDidLoad];
      status = [[UILabel alloc] initWithFrame:CGRectMake(10, 40, 360, 30)];
      status.text = @"idle";
      [self.view addSubview:status];
      well = [[UIColorWell alloc] initWithFrame:CGRectMake(20, 100, 48, 48)];
      well.selectedColor = [UIColor colorWithRed:1 green:0 blue:0 alpha:1];
      [well addTarget:self action:@selector(wellChanged) forControlEvents:UIControlEventValueChanged];
      [self.view addSubview:well];
    }
    - (void)wellChanged { status.text = @"well"; }
    - (void)colorPickerViewControllerDidSelectColor:(UIColorPickerViewController *)vc {
      status.text = @"picker";
    }
    - (void)openPicker {
      pvc = [[UIColorPickerViewController alloc] init];
      pvc.delegate = self;
      pvc.selectedColor = [UIColor blueColor];
      [self presentViewController:pvc animated:NO completion:nil];
    }
    @end
    @interface AppDel : NSObject <UIApplicationDelegate> { UIWindow *window; } @end
    @implementation AppDel
    - (void)applicationDidFinishLaunching:(UIApplication *)app {
      window = [[UIWindow alloc] initWithFrame:[[UIScreen mainScreen] bounds]];
      window.rootViewController = [[ColorVC alloc] init];
      [window makeKeyAndVisible];
    }
    @end
    int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"AppDel"); }
  `)
  const wellNode = g.tree[0].elements.find(e => e.controlKind === 'colorwell')
  assert.ok(wellNode)
  assert.match(wellNode.selectedColor, /255/)
  let m = render(g)
  const wellHit = m.hits.find(h => h.label === 'Color Well')
  assert.ok(wellHit)
  wellHit.perform()
  let picker = g.tree[0].elements.find(e => e.controlKind === 'colorpicker')
  assert.ok(picker)
  assert.equal(picker.source, 'well')
  assert.equal(picker.presets.length, 12)
  assert.equal(picker.channels.length, 3)
  m = render(g)
  assert.ok(m.hits.some(h => h.label === 'Red'))
  // choose green preset
  g.activateUIKit(picker.presets[3].action)
  assert.ok(g.tree[0].elements.some(e => e.text === 'well'))
  let updated = g.tree[0].elements.find(e => e.controlKind === 'colorpicker')
  assert.equal(updated.selectedColor, '#34c759')
  // adjust RGB red channel to max
  g.activateUIKit(updated.channels[0].actions[7])
  const after = g.tree[0].elements.find(e => e.controlKind === 'colorpicker')
  assert.match(after.selectedColor, /rgba\(255,/)
  // close well picker
  g.activateUIKit(after.closeAction)
  assert.equal(g.tree[0].elements.some(e => e.controlKind === 'colorpicker'), false)
  // presented view controller picker
  assert.equal(g.setUIKitColorRGBA(wellNode.action, 10, 20, 30, 255, false), true)
})

test('UIColorPickerViewController presents and selects color through delegate', { skip: !compiler }, async t => {
  const g = await launch(t, `
    @interface ColorVC2 : UIViewController <UIColorPickerViewControllerDelegate> { UILabel *status; UIButton *open; }
    @end
    @implementation ColorVC2
    - (void)viewDidLoad {
      [super viewDidLoad];
      status = [[UILabel alloc] initWithFrame:CGRectMake(10, 40, 360, 30)];
      status.text = @"idle";
      [self.view addSubview:status];
      open = [UIButton buttonWithType:1];
      open.frame = CGRectMake(20, 100, 140, 40);
      [open setTitle:@"Open" forState:0];
      [open addTarget:self action:@selector(openPicker) forControlEvents:1 << 6];
      [self.view addSubview:open];
    }
    - (void)openPicker {
      UIColorPickerViewController *pvc = [[UIColorPickerViewController alloc] init];
      pvc.delegate = self;
      pvc.selectedColor = [UIColor blueColor];
      [self presentViewController:pvc animated:NO completion:nil];
    }
    - (void)colorPickerViewControllerDidSelectColor:(UIColorPickerViewController *)vc { status.text = @"picked"; }
    @end
    @interface AppDel : NSObject <UIApplicationDelegate> { UIWindow *window; } @end
    @implementation AppDel
    - (void)applicationDidFinishLaunching:(UIApplication *)app {
      window = [[UIWindow alloc] initWithFrame:[[UIScreen mainScreen] bounds]];
      window.rootViewController = [[ColorVC2 alloc] init];
      [window makeKeyAndVisible];
    }
    @end
    int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"AppDel"); }
  `)
  const btn = g.tree[0].elements.find(e => e.kind === 'button')
  g.activateUIKit(btn.action)
  let picker = g.tree[0].elements.find(e => e.controlKind === 'colorpicker')
  assert.ok(picker)
  assert.equal(picker.source, 'viewcontroller')
  g.activateUIKit(picker.presets[0].action)
  assert.ok(g.tree[0].elements.some(e => e.text === 'picked'))
  picker = g.tree[0].elements.find(e => e.controlKind === 'colorpicker')
  assert.equal(picker.selectedColor, '#ff3b30')
  // dismiss via close action
  g.activateUIKit(picker.closeAction)
  assert.equal(g.tree[0].elements.some(e => e.controlKind === 'colorpicker'), false)
})

// 18. UINavigationBar prefersLargeTitles collapse.
test('UINavigationBar prefersLargeTitles draws a 34pt large title and collapses inline on scroll', { skip: !compiler }, async t => {
  const g = await launch(t, `
    @interface NavVC : UIViewController { UIScrollView *scroll; }
    @end
    @implementation NavVC
    - (void)viewDidLoad {
      [super viewDidLoad];
      self.title = @"Library";
      scroll = [[UIScrollView alloc] initWithFrame:CGRectMake(0, 100, 393, 500)];
      scroll.contentSize = CGSizeMake(393, 1000);
      UILabel *body = [[UILabel alloc] initWithFrame:CGRectMake(20, 20, 200, 30)];
      body.text = @"Body";
      [scroll addSubview:body];
      [self.view addSubview:scroll];
    }
    @end
    @interface AppDel : NSObject <UIApplicationDelegate> { UIWindow *window; } @end
    @implementation AppDel
    - (void)applicationDidFinishLaunching:(UIApplication *)app {
      window = [[UIWindow alloc] initWithFrame:[[UIScreen mainScreen] bounds]];
      UINavigationController *nav = [[UINavigationController alloc] initWithRootViewController:[[NavVC alloc] init]];
      nav.navigationBar.prefersLargeTitles = YES;
      window.rootViewController = nav;
      [window makeKeyAndVisible];
    }
    @end
    int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"AppDel"); }
  `)
  let bar = g.tree[0].elements.find(e => e.controlKind === 'navbar')
  assert.ok(bar)
  assert.equal(bar.largeTitleActive, true)
  assert.equal(bar.titleFontSize, 34)
  assert.equal(bar.bounds.height, 59 + 96)
  let m = render(g, { width: 393, height: 852 })
  let title = m.labels.find(l => l.text === 'Library')
  assert.ok(title)
  assert.equal(title.size, 34)
  assert.equal(title.weight, 700)
  // scroll down beyond collapse threshold
  g.scrollUIKit(120, 0, { x: 100, y: 200 })
  bar = g.tree[0].elements.find(e => e.controlKind === 'navbar')
  assert.equal(bar.largeTitleActive, false)
  assert.equal(bar.largeTitleCollapsed, true)
  assert.equal(bar.titleFontSize, 17)
  assert.equal(bar.bounds.height, 59 + 44)
  m = render(g)
  title = m.labels.find(l => l.text === 'Library')
  assert.ok(title)
  assert.equal(title.size, 17)
  // scroll back to top restores large title
  g.scrollUIKit(-200, 0, { x: 100, y: 200 })
  bar = g.tree[0].elements.find(e => e.controlKind === 'navbar')
  assert.equal(bar.largeTitleActive, true)
  assert.equal(bar.titleFontSize, 34)
})

// 20. UITabBarItem badgeValue and badgeColor live updates.
test('UITabBarItem badgeValue and badgeColor paint a rounded pill and update live', { skip: !compiler }, async t => {
  const g = await launch(t, `
    @class SettingsVC;
    @interface HomeVC : UIViewController
    @property(nonatomic) SettingsVC *settingsRef;
    - (void)changeBadge;
    @end
    @interface SettingsVC : UIViewController @end
    @implementation SettingsVC
    - (void)viewDidLoad { [super viewDidLoad]; self.title = @"Settings"; }
    @end
    @implementation HomeVC
    - (void)viewDidLoad {
      [super viewDidLoad];
      self.title = @"Home";
      UIButton *change = [UIButton buttonWithType:1];
      change.frame = CGRectMake(20, 140, 140, 40);
      [change setTitle:@"Change" forState:0];
      [change addTarget:self action:@selector(changeBadge) forControlEvents:1 << 6];
      [self.view addSubview:change];
    }
    - (void)changeBadge {
      self.settingsRef.tabBarItem.badgeValue = @"9";
      self.settingsRef.tabBarItem.badgeColor = [UIColor colorWithRed:0 green:1 blue:0 alpha:1];
    }
    @end
    @interface AppDel : NSObject <UIApplicationDelegate> { UIWindow *window; } @end
    @implementation AppDel
    - (void)applicationDidFinishLaunching:(UIApplication *)app {
      window = [[UIWindow alloc] initWithFrame:[[UIScreen mainScreen] bounds]];
      UITabBarController *tabs = [[UITabBarController alloc] init];
      HomeVC *home = [[HomeVC alloc] init];
      SettingsVC *settings = [[SettingsVC alloc] init];
      home.settingsRef = settings;
      home.tabBarItem.badgeValue = @"3";
      settings.title = @"Settings";
      settings.tabBarItem.badgeValue = @"12";
      settings.tabBarItem.badgeColor = [UIColor colorWithRed:0 green:0.5 blue:1 alpha:1];
      tabs.viewControllers = @[home, settings];
      window.rootViewController = tabs;
      [window makeKeyAndVisible];
    }
    @end
    int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"AppDel"); }
  `)
  let items = g.tree[0].elements.filter(e => e.controlKind === 'tabitem')
  assert.deepEqual(items.map(e => [e.text, e.badge]), [['Home', '3'], ['Settings', '12']])
  assert.ok(items[1].badgeColor && items[1].badgeColor.includes('rgba(0,128,255'))
  let m = render(g)
  assert.ok(m.boxes.some(b => b.color === '#ff3b30' && b.r === 8))
  assert.ok(m.boxes.some(b => b.color && b.color.includes('rgba(0,128,255') && b.r === 8))
  assert.ok(m.labels.some(l => l.text === '3') && m.labels.some(l => l.text === '12'))
  const change = g.tree[0].elements.find(e => e.kind === 'button')
  assert.ok(change && change.action)
  g.activateUIKit(change.action)
  items = g.tree[0].elements.filter(e => e.controlKind === 'tabitem')
  assert.deepEqual(items.map(e => [e.text, e.badge]), [['Home', '3'], ['Settings', '9']])
  assert.ok(items[1].badgeColor && items[1].badgeColor.includes('rgba(0,255,0'))
  m = render(g)
  assert.ok(m.labels.some(l => l.text === '9'))
  assert.ok(m.boxes.some(b => b.color && b.color.includes('rgba(0,255,0') && b.r === 8))
})
