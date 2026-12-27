// The real browser session, worker and ARM64 guest run together here. Only
// browser I/O is replaced, so a swipe travels the same path as in the app.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import 'fake-indexeddb/auto'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { compileUIKit } from '../scripts/build-uikit.mjs'
import { byId, metrics } from '../runtime/devices.mjs'
import { digest } from '../runtime/digest.mjs'
import { pack, unpack } from '../runtime/http-protocol.mjs'

const compiler = ['clang', 'ld64.lld'].every(name => spawnSync(name, ['--version']).status === 0)
const guestTest = { skip: !compiler && 'Requires clang and ld64.lld', timeout: 20000 }
const display = metrics(byId.get('iphone-15'))
const script = buildSync({ entryPoints: ['web/ios.ts'], bundle: true, format: 'iife', globalName: 'bridge', write: false }).outputFiles[0].text

const declarations = `
#import "Declarations.h"
#define NO ((BOOL)0)
#define YES ((BOOL)1)
@interface NSArray<ObjectType> : NSObject
+ (instancetype)arrayWithObjects:(const ObjectType *)objects count:(NSUInteger)cnt;
@property(readonly) NSUInteger count;
- (ObjectType)objectAtIndexedSubscript:(NSUInteger)index;
@end
@interface NSMutableArray<ObjectType> : NSArray
- (void)addObject:(ObjectType)object;
- (void)removeObjectAtIndex:(NSUInteger)index;
@end
@interface NSIndexPath : NSObject
@property(nonatomic, readonly) NSInteger section, row;
@end
@interface UIScrollView : UIView
@property(nonatomic) CGSize contentSize;
@property(nonatomic) CGPoint contentOffset;
@property(nonatomic, assign) id delegate;
@property(nonatomic, strong) id refreshControl;
@end
@interface UITableViewCell : UIView
- (instancetype)initWithStyle:(NSInteger)style reuseIdentifier:(NSString *)identifier;
@property(nonatomic, readonly) UILabel *textLabel, *detailTextLabel;
@property(nonatomic, readonly) UIView *contentView;
@property(nonatomic) NSInteger accessoryType;
@end
@interface UITableView : UIScrollView
- (instancetype)initWithFrame:(CGRect)frame style:(NSInteger)style;
@property(nonatomic, assign) id dataSource;
@property(nonatomic) CGFloat rowHeight;
- (id)dequeueReusableCellWithIdentifier:(NSString *)identifier;
- (void)reloadData;
- (void)deleteRowsAtIndexPaths:(NSArray *)paths withRowAnimation:(NSInteger)animation;
@end
@interface UIContextualAction : NSObject
+ (instancetype)contextualActionWithStyle:(NSInteger)style title:(NSString *)title
  handler:(void (^)(UIContextualAction *action, UIView *view, void (^done)(BOOL)))handler;
@property(nonatomic, strong) UIColor *backgroundColor;
@end
@interface UISwipeActionsConfiguration : NSObject
+ (instancetype)configurationWithActions:(NSArray *)actions;
@property(nonatomic) BOOL performsFirstActionWithFullSwipe;
@end
@interface UIRefreshControl : UIControl
- (void)beginRefreshing;
- (void)endRefreshing;
@property(nonatomic, readonly, getter=isRefreshing) BOOL refreshing;
@end
@interface UISwitch : UIControl
@property(nonatomic, getter=isOn) BOOL on;
@property(nonatomic, strong) UIColor *onTintColor;
@end
@interface UIActivityIndicatorView : UIView
- (instancetype)initWithActivityIndicatorStyle:(NSInteger)style;
- (void)startAnimating;
- (void)stopAnimating;
@property(nonatomic, readonly, getter=isAnimating) BOOL animating;
@property(nonatomic) BOOL hidesWhenStopped;
@end
@interface UIProgressView : UIView
- (instancetype)initWithProgressViewStyle:(NSInteger)style;
- (void)setProgress:(float)progress animated:(BOOL)animated;
@property(nonatomic) float progress;
@property(nonatomic, strong) UIColor *progressTintColor, *trackTintColor;
@end
@interface UIBarButtonItem : NSObject
- (instancetype)initWithTitle:(NSString *)title style:(NSInteger)style target:(id)target action:(SEL)action;
- (instancetype)initWithBarButtonSystemItem:(NSInteger)item target:(id)target action:(SEL)action;
@property(nonatomic, getter=isEnabled) BOOL enabled;
@end
@interface UIToolbar : UIView
- (void)setItems:(NSArray *)items animated:(BOOL)animated;
@end
@interface Entry : UIResponder <UIApplicationDelegate> { UIWindow *window; } @end`

const main = `
@implementation Entry
- (void)applicationDidFinishLaunching:(UIApplication *)app {
  window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
  window.rootViewController = [[Panel alloc] init];
  [window makeKeyAndVisible];
}
@end
int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"Entry"); }`

async function launch(t, body, http = () => assert.fail('unexpected request')) {
  const dir = await mkdtemp(join(tmpdir(), 'web-sim-w7-uikit-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, 'App.m'), declarations + body + main)
  const binary = await compileUIKit(join(dir, 'App.m'))
  const app = { id: 'w7', title: 'Wave 7', bundle: 'test.websim.w7', revision: '1', hashes: { program: await digest(binary) } }
  const program = Uint8Array.from(binary).buffer
  const inbox = [], frames = [], posts = [], tasks = [], paints = new Map(), restore = [], drawn = []
  let worker, token = 0
  const started = Promise.withResolvers()
  const globals = {
    MUnicorn, importScripts() {}, onmessage: undefined,
    async fetch(path, init) {
      if (path === '/ios.wasm') return new Response(await readFile('public/ios.wasm'))
      assert.equal(path, '/api/http', 'guest traffic only uses the local transport')
      return new Response(pack(...http(unpack(new Uint8Array(init.body)))))
    },
    postMessage(data) { inbox.push(structuredClone(data)) },
  }
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
    restore.push(() => old ? Object.defineProperty(globalThis, key, old) : Reflect.deleteProperty(globalThis, key))
  }
  t.after(async () => {
    try { await globalThis.onmessage?.({ data: { type: 'stop' } }) } finally { for (const undo of restore) undo() }
  })
  await import('../web/ios-worker.mjs?w7=' + crypto.randomUUID())
  const ctx = new Proxy({
    measureText: s => ({ width: s.length * 7 }), createLinearGradient: () => ({ addColorStop() {} }),
    fillText: (s, x) => drawn.push([s, x]),
  }, { get: (o, k) => o[k] ?? (() => {}) })
  const node = () => ({ value: '', classList: { remove() {} }, getContext: () => ctx, append() {}, appendChild() {}, replaceChildren() {},
    addEventListener() {}, remove() {}, setAttribute() {}, removeAttribute() {}, focus() {}, blur() {} })
  const realm = {
    document: { createElement: node, createTextNode: s => s, createElementNS: node, addEventListener() {}, removeEventListener() {} },
    URL, TextDecoder, TextEncoder, performance, crypto, sessionStorage: { getItem: () => app.bundle },
    Image: class { complete = true; naturalWidth = 96 }, XMLSerializer: class { serializeToString() { return '<svg/>' } },
    window: { setTimeout() { return 1 }, setInterval() { return 2 } }, clearTimeout() {}, clearInterval() {},
    requestAnimationFrame: fn => { paints.set(++token, fn); return token }, cancelAnimationFrame: id => paints.delete(id),
    fetch: async () => ({ ok: true, arrayBuffer: async () => program, json: async () => ({ resources: {}, images: {} }) }),
    Worker: class {
      constructor() { worker = this }
      postMessage(value) {
        const data = structuredClone(value)
        posts.push(data)
        tasks.push(globalThis.onmessage({ data }))
        if (data.type === 'start') started.resolve()
      }
      terminate() {}
    },
  }
  runInNewContext(script, realm)
  const session = realm.bridge.ios({ app, display, mount: node(), dark: false, source() {}, frame() {}, ready() {}, log() {}, home() {}, notice() {},
    request(_, reply) { reply(false) }, error: reason => started.reject(new Error(reason)) })
  async function flush() {
    while (tasks.length || inbox.length) {
      await Promise.all(tasks.splice(0))
      for (const data of inbox.splice(0)) {
        assert.notEqual(data.type, 'error', data.reason)
        if (data.type === 'frame') frames.push(data)
        worker.onmessage({ data })
      }
    }
    for (const [id, draw] of [...paints]) if (paints.delete(id)) draw(performance.now())
  }
  await started.promise
  await flush()
  const elements = () => frames.at(-1).tree[0].elements
  const touch = async (action, x, y) => {
    drawn.length = 0
    session.touch(action, { x: x * display.px / display.width, y: y * display.py / display.height })
    await flush()
  }
  return {
    session, posts, inbox, frames, drawn, flush, elements, touch,
    text: () => elements().filter(n => n.text).map(n => n.text),
    find: label => elements().find(n => n.text === label),
    row: label => {
      const b = elements().find(n => n.text === label)?.bounds
      return elements().find(n => n.controlKind === 'tablecell' && b && b.y >= n.bounds.y && b.y < n.bounds.y + n.bounds.height)
    },
    controls: () => session.inspect().controls.map(c => c.label),
    async tap(x, y) { await touch('down', x, y); await touch('up', x, y) },
    async drag(from, to, steps = 6, release = true) {
      await touch('down', ...from)
      for (let i = 1; i <= steps; i++) await touch('move', from[0] + (to[0] - from[0]) * i / steps, from[1] + (to[1] - from[1]) * i / steps)
      if (release) await touch('up', ...to)
    },
  }
}

const inbox = `
@interface Panel : UIViewController {
  UITableView *table; UILabel *status; NSMutableArray<NSString *> *mail, *archive; UIRefreshControl *refresh; int refreshes; BOOL noFull;
}
@end
@implementation Panel
- (void)viewDidLoad {
  [super viewDidLoad];
  mail = [[NSMutableArray alloc] init];
  [mail addObject:@"Alpha"]; [mail addObject:@"Bravo"]; [mail addObject:@"Charlie"];
  archive = [[NSMutableArray alloc] init];
  [archive addObject:@"Delta"]; [archive addObject:@"Echo"];
  status = [[UILabel alloc] initWithFrame:CGRectMake(10, 60, 370, 30)];
  status.text = @"idle";
  [self.view addSubview:status];
  table = [[UITableView alloc] initWithFrame:CGRectMake(0, 100, 393, 600) style:0];
  table.dataSource = self; table.delegate = self; table.rowHeight = 50;
  refresh = [[UIRefreshControl alloc] init];
  [refresh addTarget:self action:@selector(reload) forControlEvents:1 << 12];
  table.refreshControl = refresh;
  [self.view addSubview:table];
  UIButton *done = [UIButton buttonWithType:1];
  done.frame = CGRectMake(10, 740, 120, 44);
  [done setTitle:@"Finish" forState:0];
  [done addTarget:self action:@selector(finish) forControlEvents:64];
  [self.view addSubview:done];
}
- (void)reload { status.text = [NSString stringWithFormat:@"refresh %d %d", ++refreshes, refresh.isRefreshing]; }
- (void)finish { [refresh endRefreshing]; }
- (void)flip:(UISwitch *)sender { status.text = sender.isOn ? @"switch on" : @"switch off"; }
- (NSInteger)numberOfSectionsInTableView:(UITableView *)t { return 2; }
- (NSInteger)tableView:(UITableView *)t numberOfRowsInSection:(NSInteger)s { return s == 0 ? mail.count : archive.count; }
- (NSString *)tableView:(UITableView *)t titleForHeaderInSection:(NSInteger)s { return s == 0 ? @"Mail" : @"Archive"; }
- (NSString *)tableView:(UITableView *)t titleForFooterInSection:(NSInteger)s { return s == 1 ? @"End of list" : nil; }
- (double)tableView:(UITableView *)t heightForHeaderInSection:(NSInteger)s { return s == 0 ? 40 : 24; }
- (double)tableView:(UITableView *)t heightForRowAtIndexPath:(NSIndexPath *)p { return p.section == 0 && p.row == 1 ? 90 : 50; }
- (UITableViewCell *)tableView:(UITableView *)t cellForRowAtIndexPath:(NSIndexPath *)p {
  UITableViewCell *cell = [t dequeueReusableCellWithIdentifier:@"row"];
  if (!cell) cell = [[UITableViewCell alloc] initWithStyle:p.section == 0 ? 3 : 1 reuseIdentifier:p.section == 0 ? @"row" : @"value"];
  cell.textLabel.text = p.section == 0 ? mail[p.row] : archive[p.row];
  cell.detailTextLabel.text = [NSString stringWithFormat:@"%ld.%ld", p.section, p.row];
  cell.accessoryType = p.section == 0 ? p.row : 4;
  if (p.section == 1 && p.row == 1) {
    UISwitch *toggle = [[UISwitch alloc] initWithFrame:CGRectMake(150, 9, 51, 31)];
    [toggle addTarget:self action:@selector(flip:) forControlEvents:1 << 12];
    [cell.contentView addSubview:toggle];
  }
  return cell;
}
- (void)tableView:(UITableView *)t didSelectRowAtIndexPath:(NSIndexPath *)p { status.text = [NSString stringWithFormat:@"select %ld.%ld", p.section, p.row]; }
- (void)tableView:(UITableView *)t accessoryButtonTappedForRowWithIndexPath:(NSIndexPath *)p { status.text = [NSString stringWithFormat:@"info %ld.%ld", p.section, p.row]; }
- (UISwipeActionsConfiguration *)tableView:(UITableView *)t trailingSwipeActionsConfigurationForRowAtIndexPath:(NSIndexPath *)p {
  if (p.section == 1) return nil;
  NSInteger row = p.row;
  UIContextualAction *remove = [UIContextualAction contextualActionWithStyle:1 title:@"Trash" handler:^(UIContextualAction *a, UIView *v, void (^done)(BOOL)) {
    [mail removeObjectAtIndex:row];
    status.text = [NSString stringWithFormat:@"trashed %ld", row];
    [table reloadData];
    done(YES);
  }];
  UIContextualAction *flag = [UIContextualAction contextualActionWithStyle:0 title:@"Flag" handler:^(UIContextualAction *a, UIView *v, void (^done)(BOOL)) {
    status.text = [NSString stringWithFormat:@"flagged %ld", row];
    done(YES);
  }];
  flag.backgroundColor = [UIColor colorWithRed:1 green:0.5 blue:0 alpha:1];
  UISwipeActionsConfiguration *config = [UISwipeActionsConfiguration configurationWithActions:@[remove, flag]];
  config.performsFirstActionWithFullSwipe = row != 0;
  return config;
}
- (BOOL)tableView:(UITableView *)t canEditRowAtIndexPath:(NSIndexPath *)p { return p.row == 0; }
- (NSString *)tableView:(UITableView *)t titleForDeleteConfirmationButtonForRowAtIndexPath:(NSIndexPath *)p { return @"Remove"; }
- (void)tableView:(UITableView *)t commitEditingStyle:(NSInteger)style forRowAtIndexPath:(NSIndexPath *)p {
  [archive removeObjectAtIndex:p.row];
  status.text = [NSString stringWithFormat:@"commit %ld at %ld.%ld", style, p.section, p.row];
  [t deleteRowsAtIndexPaths:@[p] withRowAnimation:0];
}
@end`

test('UITableView lays out sections, header and footer bands, measured rows, detail text and accessories', guestTest, async t => {
  const app = await launch(t, inbox)
  const kinds = app.elements().filter(n => n.controlKind?.startsWith('table')).map(n => [n.controlKind, n.bounds.y, n.bounds.height])
  assert.deepEqual(kinds, [
    ['tableheader', 100, 40], ['tablecell', 140, 50], ['tablecell', 190, 90], ['tablecell', 280, 50],
    ['tableheader', 330, 24], ['tablecell', 354, 50], ['tablecell', 404, 50], ['tablefooter', 454, 24],
  ])
  assert.ok(['Mail', 'Alpha', '0.0', 'Echo', '1.1', 'End of list'].every(label => app.text().includes(label)))
  // The subtitle style stacks its labels; the value style shares one line.
  assert.ok(app.find('0.1').bounds.y > app.find('Bravo').bounds.y)
  assert.equal(app.find('1.0').bounds.y, app.find('Delta').bounds.y)
  assert.ok(app.find('1.0').bounds.x > app.find('Delta').bounds.x)
  assert.deepEqual(['Alpha', 'Bravo', 'Charlie', 'Delta'].map(label => app.row(label).accessoryType), [0, 1, 2, 4])
  assert.ok(app.drawn.some(([text]) => text === 'MAIL'))
  await app.tap(60, 215)
  assert.ok(app.text().includes('select 0.1'))
  await app.tap(370, 379)
  assert.ok(app.text().includes('info 1.0'))
})

test('a switch inside a selectable row receives its own tap', guestTest, async t => {
  const app = await launch(t, inbox)
  await app.tap(175, 429)
  assert.ok(app.text().includes('switch on'), app.text().join())
  await app.tap(60, 429)
  assert.ok(app.text().includes('select 1.1'))
})

test('a leftward swipe reveals contextual actions, runs the chosen one, and closes on an outside touch', guestTest, async t => {
  const app = await launch(t, inbox)
  assert.ok(!app.controls().includes('Trash'))
  await app.drag([300, 165], [180, 168], 6, false)
  const still = app.drawn.find(([text]) => text === 'Alpha')
  assert.ok(still && still[1] < 0, 'the row follows the finger before release')
  await app.touch('up', 180, 168)
  assert.equal(app.row('Alpha').revealedSwipe, true)
  assert.ok(app.controls().includes('Trash') && app.controls().includes('Flag'))
  // The touch that closes the row does not select what it lands on.
  await app.tap(60, 230)
  assert.ok(!app.controls().includes('Trash'))
  assert.ok(app.text().includes('idle'))
  await app.drag([300, 165], [180, 165])
  const flag = app.session.inspect().controls.find(c => c.label === 'Flag')
  app.session.touch('down', { x: flag.x + flag.width / 2, y: flag.y + flag.height / 2 })
  app.session.touch('up', { x: flag.x + flag.width / 2, y: flag.y + flag.height / 2 })
  await app.flush()
  assert.ok(app.text().includes('flagged 0'))
  assert.ok(!app.controls().includes('Flag'), 'completion closes the row')
  // Opening another row closes the first; a short drag springs back.
  await app.drag([300, 165], [180, 165])
  await app.touch('down', 60, 300)
  await app.touch('up', 60, 300)
  await app.drag([300, 305], [280, 305])
  assert.ok(!app.controls().includes('Trash'))
})

test('a full swipe performs the first action only when the configuration allows it', guestTest, async t => {
  const app = await launch(t, inbox)
  await app.drag([380, 165], [60, 165])
  assert.ok(app.text().includes('Alpha') && app.text().includes('idle'), 'row 0 opted out')
  assert.ok(app.controls().includes('Trash'))
  await app.tap(60, 600)
  await app.drag([380, 235], [60, 235])
  assert.ok(app.text().includes('trashed 1'))
  assert.ok(!app.text().includes('Bravo') && app.text().includes('Charlie'))
  assert.ok(!app.controls().includes('Trash'), 'a reused cell starts closed')
  assert.equal(app.row('Charlie').bounds.y, 190)
})

test('swipe-to-delete commits through the data source and respects canEditRowAtIndexPath', guestTest, async t => {
  const app = await launch(t, inbox)
  await app.drag([300, 429], [120, 429])
  assert.ok(!app.controls().includes('Remove'), 'Echo is not editable')
  await app.drag([300, 379], [180, 379])
  assert.ok(app.controls().includes('Remove'))
  await app.tap(370, 379)
  assert.ok(app.text().includes('commit 1 at 1.0'), app.text().join())
  assert.ok(!app.text().includes('Delta') && app.text().includes('Echo'))
})

test('a slow pull from the top refreshes once, moves the rows down, and ends when the guest says so', guestTest, async t => {
  const app = await launch(t, inbox)
  const top = app.row('Alpha').bounds.y
  await app.drag([200, 200], [200, 240], 8)
  assert.ok(app.text().includes('idle'), 'a short pull does nothing')
  await app.drag([200, 200], [204, 360], 32)
  assert.ok(app.text().includes('refresh 1 1'), app.text().join())
  assert.ok(app.elements().some(n => n.controlKind === 'refreshcontrol'))
  assert.equal(app.row('Alpha').bounds.y, top + 44)
  await app.drag([200, 200], [200, 360], 32)
  assert.ok(app.text().includes('refresh 1 1'), 'no second refresh while one is running')
  await app.tap(70, 762)
  assert.ok(!app.elements().some(n => n.controlKind === 'refreshcontrol'))
  assert.equal(app.row('Alpha').bounds.y, top)
  await app.drag([200, 200], [200, 360], 32)
  assert.ok(app.text().includes('refresh 2 1'))
})

test('NSMutableArray edits by index and value, and an out-of-range removal names the exception', guestTest, async t => {
  const source = range => `
@interface NSMutableArray (Edits)
+ (instancetype)arrayWithArray:(NSArray *)other;
- (void)insertObject:(id)o atIndex:(NSUInteger)i;
- (void)replaceObjectAtIndex:(NSUInteger)i withObject:(id)o;
- (void)setObject:(id)o atIndexedSubscript:(NSUInteger)i;
- (void)removeObject:(id)o;
- (void)removeLastObject;
- (NSUInteger)indexOfObject:(id)o;
- (BOOL)containsObject:(id)o;
@end
@interface Panel : UIViewController @end
@implementation Panel
- (void)viewDidLoad {
  [super viewDidLoad];
  NSMutableArray *a = [NSMutableArray arrayWithArray:@[@"b", @"c", @"d", @"c"]];
  [a insertObject:@"a" atIndex:0];
  [a replaceObjectAtIndex:3 withObject:@"D"];
  a[1] = @"B";
  [a removeObject:@"c"];
  UILabel *out = [[UILabel alloc] initWithFrame:CGRectMake(0, 60, 390, 30)];
  out.text = [NSString stringWithFormat:@"%@%@%@ %ld at %ld has %d missing %d", a[0], a[1], a[2], a.count,
    [a indexOfObject:@"D"], [a containsObject:@"B"], [a indexOfObject:@"z"] == 0x7fffffffffffffff];
  [self.view addSubview:out];
  [a removeLastObject];
  [a removeObjectAtIndex:${range}];
}
@end`
  const app = await launch(t, source(1))
  assert.deepEqual(app.text(), ['aBD 3 at 2 has 1 missing 1'])
  await assert.rejects(launch(t, source(9)), /NSRangeException/)
})

test('UISwitch, UIActivityIndicatorView, UIProgressView and UIToolbar draw their state and dispatch actions', guestTest, async t => {
  const app = await launch(t, `
@interface Panel : UIViewController { UISwitch *toggle; UIActivityIndicatorView *spin; UIProgressView *bar; UILabel *status; UIBarButtonItem *later; }
@end
@implementation Panel
- (void)viewDidLoad {
  [super viewDidLoad];
  status = [[UILabel alloc] initWithFrame:CGRectMake(10, 60, 370, 30)];
  status.text = @"idle";
  [self.view addSubview:status];
  toggle = [[UISwitch alloc] initWithFrame:CGRectMake(20, 120, 51, 31)];
  toggle.onTintColor = [UIColor colorWithRed:1 green:0 blue:0 alpha:1];
  [toggle addTarget:self action:@selector(flip) forControlEvents:1 << 12];
  [self.view addSubview:toggle];
  spin = [[UIActivityIndicatorView alloc] initWithActivityIndicatorStyle:100];
  spin.frame = CGRectMake(100, 120, 30, 30);
  [self.view addSubview:spin];
  bar = [[UIProgressView alloc] initWithProgressViewStyle:0];
  bar.frame = CGRectMake(20, 180, 200, 4);
  bar.progress = 0.25;
  [self.view addSubview:bar];
  UIToolbar *tools = [[UIToolbar alloc] initWithFrame:CGRectMake(0, 700, 393, 44)];
  later = [[UIBarButtonItem alloc] initWithTitle:@"Later" style:0 target:self action:@selector(wait)];
  later.enabled = NO;
  [tools setItems:@[
    [[UIBarButtonItem alloc] initWithTitle:@"Step" style:0 target:self action:@selector(step)],
    [[UIBarButtonItem alloc] initWithBarButtonSystemItem:5 target:nil action:0], later,
    [[UIBarButtonItem alloc] initWithBarButtonSystemItem:0 target:self action:@selector(done)],
  ] animated:NO];
  [self.view addSubview:tools];
}
- (void)flip { if (toggle.isOn) [spin startAnimating]; else [spin stopAnimating]; status.text = [NSString stringWithFormat:@"spin %d", spin.isAnimating]; }
- (void)step { [bar setProgress:bar.progress + 0.5 animated:YES]; status.text = [NSString stringWithFormat:@"progress %d", (int)(bar.progress * 100)]; }
- (void)wait { status.text = @"must not run"; }
- (void)done { later.enabled = YES; status.text = @"done"; }
@end`)
  const kind = name => app.elements().find(n => n.controlKind === name)
  const press = async label => {
    const c = app.session.inspect().controls.find(item => item.label === label)
    assert.ok(c, `${label} in ${app.controls()}`)
    const point = { x: c.x + c.width / 2, y: c.y + c.height / 2 }
    app.session.touch('down', point); app.session.touch('up', point)
    await app.flush()
    return c
  }
  assert.equal(kind('spinner'), undefined, 'a stopped spinner hides by default')
  assert.equal(kind('progress').progress, 0.25)
  await app.tap(45, 135)
  assert.ok(app.text().includes('spin 1'))
  assert.equal(kind('switch').selected, true)
  assert.equal(kind('spinner').animating, true)
  await app.tap(45, 135)
  assert.ok(app.text().includes('spin 0'))
  assert.equal(kind('spinner'), undefined)
  assert.ok(!app.controls().includes('Later'), 'a disabled item has no target')
  const step = await press('Step'), done = await press('Done')
  assert.equal(kind('progress').progress, 0.75)
  assert.ok(done.x > step.x + 200, 'flexible space separates the ends')
  assert.ok(app.text().includes('done') && app.controls().includes('Later'))
  await press('Step')
  assert.equal(kind('progress').progress, 1, 'progress clamps')
})

test('remote pictures load through the guest transport and report failures without a body', guestTest, async t => {
  const requests = []
  const app = await launch(t, `
@interface Panel : UIViewController @end
@implementation Panel
- (void)viewDidLoad {
  [super viewDidLoad];
  UILabel *label = [[UILabel alloc] initWithFrame:CGRectMake(10, 60, 370, 30)];
  label.text = @"ready";
  [self.view addSubview:label];
}
@end`, request => {
    requests.push([request.method, request.url, request.headers?.accept])
    if (request.url.endsWith('/ok.png')) return [{ status: 200, headers: { 'content-type': 'image/png' }, url: request.url }, new Uint8Array([1, 2, 3])]
    if (request.url.endsWith('/missing.png')) return [{ status: 404, headers: {}, url: request.url }, new Uint8Array([9])]
    return [{ error: -1009 }]
  })
  const ask = async url => {
    const id = crypto.randomUUID()
    await globalThis.onmessage({ data: { type: 'asyncImage', id, url } })
    for (let i = 0; i < 200; i++) {
      const reply = app.inbox.find(m => m.type === 'hostReply' && m.id === id)
      if (reply) return [reply.body && [...new Uint8Array(reply.body)], reply.mime]
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    assert.fail('no reply for ' + url)
  }
  assert.deepEqual(await ask('https://img.test/ok.png'), [[1, 2, 3], 'image/png'])
  assert.equal((await ask('https://img.test/missing.png'))[0], undefined)
  assert.equal((await ask('https://img.test/offline.png'))[0], undefined)
  assert.equal((await ask(7))[0], undefined)
  assert.deepEqual(requests.map(r => r[1].split('/').at(-1)), ['ok.png', 'missing.png', 'offline.png'])
  assert.match(requests[0][2], /^image\//)
})
