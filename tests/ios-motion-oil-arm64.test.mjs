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
import { stepAnimations } from '../runtime/ios/animation.mjs'
import { emitSpriteKitScene, stepSpriteKit } from '../runtime/ios/spritekit.mjs'

const compiler = ['clang', 'ld64.lld'].every(name => spawnSync(name, ['--version']).status === 0)

// No replacements for block invocation or objc_msgSend. The captured
// label outlives -viewDidLoad:, and a transaction changes the node before
// the next action captures its initial state.
const source = `
#import "Declarations.h"
@interface NSNumber : NSObject
+ (instancetype)numberWithInt:(int)value;
@end
@interface NSArray : NSObject
+ (instancetype)arrayWithObjects:(const id *)objects count:(NSUInteger)count;
@end
@interface CABasicAnimation : NSObject
+ (instancetype)animationWithKeyPath:(NSString *)key;
@property(nonatomic,strong) id fromValue, toValue;
@property(nonatomic,weak) id delegate;
@end
@interface CALayer (Motion)
- (void)addAnimation:(CABasicAnimation *)animation forKey:(NSString *)key;
@end
@interface CATransaction : NSObject
+ (void)begin;
+ (void)setAnimationDuration:(double)value;
+ (void)setCompletionBlock:(void (^)(void))block;
+ (void)commit;
@end
@interface SKAction : NSObject
+ (instancetype)moveByX:(CGFloat)x y:(CGFloat)y duration:(double)t;
+ (instancetype)sequence:(NSArray *)actions;
+ (instancetype)runBlock:(void (^)(void))block;
@end
@interface SKNode : NSObject
+ (instancetype)node;
@property(nonatomic) CGPoint position;
@property(nonatomic,copy) NSString *name;
- (void)addChild:(SKNode *)child;
- (void)runAction:(SKAction *)action completion:(void (^)(void))block;
@end
@interface SKScene : SKNode
+ (instancetype)sceneWithSize:(CGSize)size;
@end
@interface SKView : UIView
- (void)presentScene:(SKScene *)scene;
@end
@interface SKLabelNode : SKNode
+ (instancetype)labelNodeWithText:(NSString *)text;
@property(nonatomic,copy) NSString *text;
@property(nonatomic) CGFloat fontSize;
@end
@interface Panel : UIViewController { SKLabelNode *label; }
@end
@implementation Panel
- (void)animationDidStop:(CABasicAnimation *)animation finished:(BOOL)finished {
  label.fontSize = finished ? 18 : 9;
}
- (void)viewDidLoad {
  [super viewDidLoad];
  SKView *view = [[SKView alloc] initWithFrame:CGRectMake(0,0,200,100)];
  [self.view addSubview:view];
  SKScene *scene = [SKScene sceneWithSize:(CGSize){200,100}];
  [view presentScene:scene];
  SKLabelNode *captured = [SKLabelNode labelNodeWithText:@"Ready"];
  label = captured;
  captured.name = @"SKScene";
  [scene addChild:captured];
  SKAction *steps = [SKAction sequence:@[
    [SKAction moveByX:12 y:4 duration:0.25],
    [SKAction runBlock:^{ captured.text = @"Middle"; }],
    [SKAction moveByX:8 y:4 duration:0.5]
  ]];
  [captured runAction:steps completion:^{ captured.text = @"Done"; }];
  SKNode *driver = [SKNode node];
  [scene addChild:driver];
  [driver runAction:[SKAction moveByX:0 y:1 duration:0.25] completion:^{
    captured.fontSize = 14;
  }];

  [CATransaction begin];
  [CATransaction setAnimationDuration:0.5];
  [CATransaction setCompletionBlock:^{ captured.position = (CGPoint){10,20}; }];
  CABasicAnimation *fade = [CABasicAnimation animationWithKeyPath:@"opacity"];
  fade.fromValue = @0;
  fade.toValue = @1;
  fade.delegate = self;
  [self.view.layer addAnimation:fade forKey:@"fade"];
  [CATransaction commit];
}
@end
@interface Entry : UIResponder <UIApplicationDelegate> { UIWindow *window; }
@end
@implementation Entry
- (void)applicationDidFinishLaunching:(UIApplication *)app {
  window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
  window.rootViewController = [[Panel alloc] init];
  [window makeKeyAndVisible];
}
@end
int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"Entry"); }
`

test('ARM64 captured blocks and a CA delegate update a renamed SpriteKit node between sequence steps',
  { skip: !compiler, timeout: 15000 }, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'web-sim-motion-oil-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const file = join(dir, 'Steps.m')
    await writeFile(file, source)
    const binary = await compileUIKit(file)
    const oil = await loadOil(await readFile('public/ios.wasm'))
    const g = new UIKit(await MUnicorn(), binary, { oil })
    t.after(() => g.close())
    g._mediaTimeSec = 0
    g.launch()
    const [view] = g._skViews
    const rendered = () => emitSpriteKitScene(g, view)[0]
    const node = g.objects.get(rendered().node)
    assert.equal(rendered().text, 'Ready')
    assert.equal(rendered().name, 'SKScene')
    assert.equal(stepSpriteKit(g, 0.25), 1)
    assert.equal(rendered().text, 'Middle')
    assert.equal(rendered().font.size, 14)
    assert.deepEqual(node.position, { x: 12, y: 4 })
    assert.equal(stepAnimations(g, 0.25), 1)
    assert.deepEqual(node.position, { x: 12, y: 4 })
    assert.equal(stepAnimations(g, 0.5), 1)
    assert.equal(rendered().font.size, 18)
    assert.deepEqual(node.position, { x: 10, y: 20 })
    assert.equal(stepSpriteKit(g, 0.5), 1)
    assert.deepEqual(node.position, { x: 18, y: 24 })
    assert.equal(rendered().text, 'Done')
    assert.equal(node.actions.length, 0)
    assert.equal(g._animatedLayers.size, 0)
  })
