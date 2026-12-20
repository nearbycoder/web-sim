import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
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
import { unpackIPA } from '../runtime/ios/package.mjs'
import { workerPolicy } from '../web/ios-state.mjs'

const compiler=['clang','ld64.lld'].every(name=>spawnSync(name,['--version']).status===0)
const display=metrics(byId.get('iphone-15'))
const script=buildSync({stdin:{contents:`
  export {ios} from './web/ios.ts'
  export {iosUIKit,spriteTarget} from './web/ios-uikit.ts'
`,resolveDir:process.cwd()},bundle:true,format:'iife',globalName:'bridge',write:false}).outputFiles[0].text

// Ordinary Objective-C declarations and guest method implementations.
// No test callbacks or framework helpers are injected into the runtime.
const declarations=`
#import "Declarations.h"
@interface NSNumber : NSObject
+ (instancetype)numberWithInt:(int)value;
@end
@interface CABasicAnimation : NSObject
+ (instancetype)animationWithKeyPath:(NSString *)key;
@property(nonatomic, strong) id fromValue, toValue;
@property(nonatomic) double duration;
@property(nonatomic) BOOL removedOnCompletion;
@end
@interface CALayer (Motion)
- (void)addAnimation:(CABasicAnimation *)animation forKey:(NSString *)key;
@end
@interface SKAction : NSObject
+ (instancetype)moveByX:(CGFloat)x y:(CGFloat)y duration:(double)t;
@end
@interface SKNode : NSObject
@property(nonatomic) CGPoint position;
@property(nonatomic,copy) NSString *name;
- (void)addChild:(SKNode *)child;
- (void)runAction:(SKAction *)action;
@end
@interface SKScene : SKNode
+ (instancetype)sceneWithSize:(CGSize)size;
@property(nonatomic,strong) UIColor *backgroundColor;
@end
@interface SKView : UIView
- (void)presentScene:(SKScene *)scene;
@property(nonatomic,getter=isPaused) BOOL paused;
@property(nonatomic) NSInteger preferredFramesPerSecond;
@end
@interface SKScene (View)
@property(nonatomic,readonly) SKView *view;
@end
@interface SKSpriteNode : SKNode
+ (instancetype)spriteNodeWithColor:(UIColor *)color size:(CGSize)size;
@end
@interface SKLabelNode : SKNode
+ (instancetype)labelNodeWithText:(NSString *)text;
@property(nonatomic,copy) NSString *text;
@property(nonatomic) CGFloat fontSize;
@end
@interface UITouch : NSObject
- (CGPoint)locationInNode:(SKNode *)node;
@end
@interface NSSet : NSObject
- (UITouch *)anyObject;
@end
@interface Entry : UIResponder <UIApplicationDelegate> { UIWindow *window; } @end`
const main=`
@implementation Entry
- (void)applicationDidFinishLaunching:(UIApplication *)app {
  window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
  window.rootViewController = [[Panel alloc] init];
  [window makeKeyAndVisible];
}
@end
int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"Entry"); }`

const motionApp=`
@interface Arena : SKScene { SKSpriteNode *dot; SKLabelNode *label; }
@end
@implementation Arena
- (void)didMoveToView:(SKView *)view {
  self.backgroundColor = [UIColor colorWithRed:0 green:0 blue:1 alpha:1];
  dot = [SKSpriteNode spriteNodeWithColor:[UIColor whiteColor] size:(CGSize){10,12}];
  dot.position = (CGPoint){10,25};
  [self addChild:dot];
  [dot runAction:[SKAction moveByX:60 y:0 duration:0.5]];
  label = [SKLabelNode labelNodeWithText:@"Ready"];
  label.position = (CGPoint){60,62};
  label.fontSize = 10;
  [self addChild:label];
}
- (void)touchesBegan:(NSSet *)touches withEvent:(id)event {
  dot.position = [[touches anyObject] locationInNode:self];
  label.text = @"Down";
}
- (void)touchesMoved:(NSSet *)touches withEvent:(id)event {
  dot.position = [[touches anyObject] locationInNode:self];
  label.text = @"Move";
}
- (void)touchesEnded:(NSSet *)touches withEvent:(id)event {
  label.text = @"Up";
  [dot runAction:[SKAction moveByX:10 y:0 duration:0.2]];
}
- (void)touchesCancelled:(NSSet *)touches withEvent:(id)event { label.text = @"Cancelled"; }
@end
@interface Panel : UIViewController { SKView *arena; UIButton *toggle; }
@end
@implementation Panel
- (void)toggle { arena.paused = !arena.paused; [toggle setTitle:arena.paused?@"Resume":@"Pause" forState:0]; }
- (void)viewDidLoad {
  [super viewDidLoad];
  UIView *box = [[UIView alloc] initWithFrame:CGRectMake(24,90,310,260)];
  [self.view addSubview:box];
  arena = [[SKView alloc] initWithFrame:CGRectMake(7,13,240,160)];
  [box addSubview:arena];
  arena.preferredFramesPerSecond = 30;
  [arena presentScene:[Arena sceneWithSize:(CGSize){120,80}]];
  UILabel *note = [[UILabel alloc] initWithFrame:CGRectMake(5,180,120,30)];
  note.text = @"Fade";
  [box addSubview:note];
  CABasicAnimation *fade = [CABasicAnimation animationWithKeyPath:@"opacity"];
  fade.fromValue = @0;
  fade.toValue = @1;
  fade.duration = 0.25;
  fade.removedOnCompletion = 0;
  [note.layer addAnimation:fade forKey:@"entry"];
  toggle = [[UIButton alloc] initWithFrame:CGRectMake(195,123,80,44)];
  [toggle setTitle:@"Pause" forState:0];
  [toggle addTarget:self action:@selector(toggle) forControlEvents:UIControlEventTouchUpInside];
  [box addSubview:toggle];
}
@end
`

async function launch(t,body,options) {
  const dir=await mkdtemp(join(tmpdir(),'web-sim-motion-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const source=join(dir,'Motion.m')
  await writeFile(source,declarations+body+main)
  const binary=await compileUIKit(source)
  const app={id:'motion',title:'Motion',bundle:'test.websim.motion',revision:'1',hashes:{program:await digest(binary)}}
  return runApp(t,{app,binary,resources:{},images:{}},options)
}

// Run the production session in its own JS realm. Substitute browser I/O
// only. Both message directions clone data, and the real worker's FIFO,
// storage, Oil dispatch and Unicorn/Wasm guest run without a browser/server.
async function runApp(t,{app,binary,resources,images},{hidden=false,allowError=false}={}) {
  const program=Uint8Array.from(binary).buffer
  const inbox=[],frames=[],errors=[],posts=[],tasks=[],timers=new Map(),listeners=new Map(),draws=[],paints=new Map()
  let now=1000,token=0,worker
  const started=Promise.withResolvers()
  const restore=[]
  t.mock.method(performance,'now',()=>now)
  const globals={MUnicorn,importScripts(){},onmessage:undefined,
    async fetch(path){assert.equal(path,'/ios.wasm');return new Response(await readFile('public/ios.wasm'))},
    postMessage(data){inbox.push(structuredClone(data))},
    setTimeout(fn,ms){timers.set(++token,{fn,due:now+ms});return token},
    clearTimeout(id){timers.delete(id)},
  }
  for(const [key,value] of Object.entries(globals)){
    const descriptor=Object.getOwnPropertyDescriptor(globalThis,key)
    Object.defineProperty(globalThis,key,{value,configurable:true,writable:true})
    restore.push(()=>descriptor?Object.defineProperty(globalThis,key,descriptor):Reflect.deleteProperty(globalThis,key))
  }
  t.after(async()=>{
    try{await globalThis.onmessage?.({data:{type:'stop'}})}finally{for(const undo of restore)undo()}
  })
  await import('../web/ios-worker.mjs?motion='+crypto.randomUUID())
  const ctx=new Proxy({measureText:s=>({width:s.length*7}),createLinearGradient:()=>({addColorStop(){}}),
    fillText:(s,x,y)=>draws.push([s,x,y]),rect:(...r)=>draws.push(r),
  },{get:(o,k)=>o[k]??(()=>{})})
  const node=()=>({value:'',classList:{remove(){}},getContext:()=>ctx,append(){},appendChild(){},replaceChildren(){},
    addEventListener(){},remove(){},setAttribute(){},removeAttribute(){},focus(){},blur(){}})
  const document={hidden,createElement:node,createTextNode:s=>s,createElementNS:node,
    addEventListener:(name,fn)=>listeners.set(name,fn),removeEventListener:name=>listeners.delete(name)}
  const realm={document,URL,TextDecoder,TextEncoder,performance,crypto,sessionStorage:{getItem:()=>app.bundle},
    Image:class {complete=true;naturalWidth=96},XMLSerializer:class {serializeToString(){return '<svg/>'}},
    window:{setTimeout(){return 1},setInterval(){return 2}},clearTimeout(){},clearInterval(){},
    requestAnimationFrame:fn=>{paints.set(++token,fn);return token},cancelAnimationFrame:id=>paints.delete(id),
    fetch:async()=>({ok:true,arrayBuffer:async()=>program,json:async()=>({resources,images})}),
    Worker:class {
      constructor(){worker=this}
      postMessage(value){
        const data=structuredClone(value)
        posts.push(data)
        tasks.push(globalThis.onmessage({data}))
        if(data.type==='start')started.resolve()
      }
      terminate(){this.stopped=true}
    },
  }
  runInNewContext(script,realm)
  const session=realm.bridge.ios({app,display,mount:node(),dark:false,source(){},frame(){},ready(){},
    // Dabble requests simulated reminders as its root view appears.
    request(_permission,reply){reply(false)},
    log(){},home(){},notice(){},error:reason=>started.reject(new Error(reason))})
  async function flush(){
    while(tasks.length||inbox.length){
      await Promise.all(tasks.splice(0))
      for(const data of inbox.splice(0)){
        if(data.type==='error'){errors.push(data);assert.ok(allowError,data.reason)}
        if(data.type==='frame')frames.push(data)
        worker.onmessage({data})
      }
    }
    for(const [id,draw] of [...paints])if(paints.delete(id))draw(now)
  }
  async function tick(ms){
    const end=now+ms
    while(timers.size){
      assert.equal(timers.size,1,'all media uses one outstanding worker timer')
      const [id,{fn,due}]=timers.entries().next().value
      if(due>end)break
      assert.ok(due>now,'no zero-delay polling')
      timers.delete(id)
      now=due
      await fn()
      await flush()
    }
    now=end
  }
  await started.promise
  await flush()
  return {frames,errors,posts,timers,draws,session,worker,flush,tick,listeners,
    elements:()=>frames.at(-1).tree[0].elements,
    touch:async(action,x,y)=>{session.touch(action,{x:x*display.px/display.width,y:y*display.py/display.height});await flush()},
    event:async kind=>{session.event(kind);await flush()},
    hide:async value=>{document.hidden=value;listeners.get('visibilitychange')();await flush()},
  }
}

test('an ARM64 UIKit guest animates, pauses, handles projected touches and returns to idle',
  {skip:!compiler,timeout:15000},async t=>{
    const {session,worker,frames,posts,timers,draws,flush,tick,elements,touch,event,hide,listeners}=await launch(t,motionApp)
    const sprite=()=>elements()[0].children.find(n=>n.nodeKind==='sprite').bounds
    const label=()=>elements()[0].children.find(n=>n.nodeKind==='label').text
    const opacity=()=>elements()[1].opacity
    assert.deepEqual(frames.map(f=>f.diagnostics.phase),['initial','running'])
    assert.ok(frames[0].diagnostics.translatedInstructions>0)
    assert.deepEqual(elements().map(n=>n.kind),['spritekit','text','button'])
    assert.deepEqual(elements()[0].bounds,{x:31,y:103,width:240,height:160})
    assert.equal(elements()[0].skView,1)
    assert.ok(!('scene' in elements()[0])&&elements()[0].children.every(n=>!('node' in n)))
    assert.deepEqual(sprite(),{x:41,y:201,width:20,height:24})
    assert.deepEqual(frames.map(f=>f.tree[0].elements[1].opacity),[0,0],'no opaque flash at launch')
    assert.ok(draws.some(([text])=>text==='Ready'),'the session sends the guest label to Canvas')
    assert.ok(draws.some(([x,y,w,h])=>x===31&&y===103&&w===240&&h===160),'clip at the absolute SKView origin')
    assert.equal(timers.size,1)
    await tick(17)
    assert.equal(sprite().x,41,'the 30 Hz scene skips the first layer tick')
    assert.ok(opacity()>0&&opacity()<0.1)
    await tick(102)
    assert.ok(sprite().x>41&&sprite().x<161)
    const before=frames.length,half=opacity()
    await event('pause')
    assert.equal(timers.size,0)
    await hide(true)
    await event('resume')
    await tick(9000)
    assert.equal(frames.length,before,'showing the app in a hidden tab must not restart it')
    await hide(false)
    await tick(17)
    assert.ok(opacity()>half&&opacity()<0.6,'media time excludes the background interval')

    // Hold the overlaid UIKit button across motion frames. It must take
    // precedence over the SKView, and its target pauses only the scene.
    await touch('down',240,230)
    await tick(40)
    await touch('up',240,230)
    assert.equal(posts.at(-1).type,'action')
    assert.equal(elements()[2].children[0].text,'Resume')
    assert.equal(label(),'Ready')
    const frozen=sprite().x
    await tick(1000)
    assert.equal(sprite().x,frozen)
    assert.equal(opacity(),1)
    assert.equal(timers.size,0,'a retained completed CAAnimation needs no clock')
    await touch('down',240,230)
    await touch('up',240,230)
    await tick(750)
    assert.ok(Math.abs(sprite().x-161)<1e-6)
    assert.equal(timers.size,0)
    const idle=frames.length
    await tick(5000)
    assert.equal(frames.length,idle)

    await touch('down',91,143)
    const oldTouch=posts.at(-1)
    assert.equal(label(),'Down')
    assert.deepEqual(sprite(),{x:81,y:131,width:20,height:24})
    await touch('move',311,180)
    assert.equal(label(),'Move')
    assert.equal(sprite().x,301,'a drag continues outside the original SKView')
    session.cancel()
    await flush()
    assert.equal(label(),'Cancelled')
    await touch('up',311,180)
    assert.equal(label(),'Cancelled')
    await touch('down',91,143)
    await touch('move',111,163)
    await touch('up',111,163)
    assert.equal(label(),'Up')
    assert.equal(timers.size,1)
    await tick(300)
    assert.ok(Math.abs(sprite().x-121)<1e-6)
    assert.equal(timers.size,0)
    await touch('down',91,143)
    await event('pause')
    assert.equal(label(),'Cancelled')
    await event('resume')
    await touch('down',91,143)
    await touch('up',91,143)
    const oldTimer=timers.values().next().value.fn
    session.restart()
    const point={x:91*display.px/display.width,y:143*display.py/display.height}
    session.touch('down',point)
    session.touch('up',point)
    assert.equal(posts.at(-1).type,'restart','a fading old frame cannot send a contact to the replacement guest')
    await flush()
    await oldTimer()
    worker.postMessage(oldTouch)
    await flush()
    assert.equal(label(),'Ready','a stale contact cannot target the new guest')
    const stale=timers.values().next().value.fn
    const count=frames.length
    await globalThis.onmessage({data:{type:'stop'}})
    assert.equal(timers.size,0)
    await stale()
    await flush()
    assert.equal(frames.length,count)
    session.dispose()
    assert.equal(worker.stopped,true)
    assert.equal(listeners.size,0)
  })

test('a scene-only ARM64 app gets update: while visible and skips its detached sibling',
  {skip:!compiler,timeout:15000},async t=>{
    const {frames,timers,elements,hide,tick,session,touch}=await launch(t,`
    static NSInteger updates;
    @interface Loop : SKScene { SKLabelNode *label; } @end
    @implementation Loop
    - (void)didMoveToView:(SKView *)view {
      label = [SKLabelNode labelNodeWithText:@"Static"];
      label.position = (CGPoint){100,100};
      [self addChild:label];
    }
    - (void)update:(double)time {
      label.text = [NSString stringWithFormat:@"Frame %ld", (long)++updates];
      if (time >= 0.149) self.view.paused = YES;
    }
    - (void)touchesBegan:(NSSet *)touches withEvent:(id)event {
      self.view.paused = 0;
    }
    @end
    @interface Panel : UIViewController { SKView *detached; } @end
    @implementation Panel
    - (void)viewDidLoad {
      detached = [[SKView alloc] initWithFrame:CGRectMake(0,0,200,200)];
      [detached presentScene:[Loop sceneWithSize:(CGSize){200,200}]];
      SKView *board = [[SKView alloc] initWithFrame:CGRectMake(0,0,200,200)];
      board.preferredFramesPerSecond = 20;
      [board presentScene:[Loop sceneWithSize:(CGSize){200,200}]];
      self.view = board;
    }
    @end`,{hidden:true})
    const label=()=>elements()[0].children[0].text
    assert.equal(elements().length,1)
    assert.equal(label(),'Static')
    assert.equal(timers.size,0)
    await tick(3000)
    await hide(false)
    await tick(49)
    assert.equal(label(),'Static')
    await tick(1)
    assert.equal(label(),'Frame 1')
    await tick(500)
    assert.equal(label(),'Frame 3')
    assert.equal(frames.filter(f=>f.diagnostics.phase==='motion').length,3)
    assert.equal(timers.size,0)
    await touch('down',100,200)
    await touch('up',100,200)
    await tick(50)
    assert.equal(label(),'Frame 4')
    assert.equal(timers.size,0)
    session.dispose()
  })

for(const [order,install] of [
  ['before mounting','dot.physicsBody = body; [group addChild:dot]; [self addChild:group];'],
  ['after mounting','[group addChild:dot]; [self addChild:group]; dot.physicsBody = body;'],
])test(`a guest timer wakes default physics with a body installed ${order}, then a touch stops it`,
  {skip:!compiler,timeout:15000},async t=>{
    const {frames,timers,tick,elements,touch,session}=await launch(t,`
    @interface NSTimer : NSObject
    + (instancetype)scheduledTimerWithTimeInterval:(double)t target:(id)target selector:(SEL)sel
      userInfo:(id)userInfo repeats:(BOOL)repeat;
    @end
    @interface SKPhysicsBody : NSObject
    + (instancetype)bodyWithCircleOfRadius:(CGFloat)radius;
    @property(nonatomic,getter=isDynamic) BOOL dynamic;
    @end
    @interface SKNode (Physics)
    @property(nonatomic,strong) SKPhysicsBody *physicsBody;
    @end
    @interface Board : SKScene { SKPhysicsBody *body; } @end
    @implementation Board
    - (void)didMoveToView:(SKView *)view {
      SKSpriteNode *dot = [SKSpriteNode spriteNodeWithColor:[UIColor whiteColor] size:(CGSize){12,12}];
      dot.name = @"Marble";
      dot.position = (CGPoint){100,100};
      body = [SKPhysicsBody bodyWithCircleOfRadius:6];
      body.dynamic = 0;
      SKNode *group = [[SKNode alloc] init];
      ${install}
      [NSTimer scheduledTimerWithTimeInterval:0.1 target:self selector:@selector(drop:) userInfo:nil repeats:0];
    }
    - (void)drop:(NSTimer *)timer { body.dynamic = YES; }
    - (void)touchesBegan:(NSSet *)touches withEvent:(id)event { body.dynamic = 0; }
    @end
    @interface Panel : UIViewController @end
    @implementation Panel
    - (void)viewDidLoad {
      SKView *board = [[SKView alloc] initWithFrame:CGRectMake(20,80,200,200)];
      [board presentScene:[Board sceneWithSize:(CGSize){200,200}]];
      [self.view addSubview:board];
    }
    @end`)
    const marble=()=>elements()[0].children.find(n=>n.name==='Marble')
    const top=marble().bounds.y
    assert.equal(timers.size,1,'only the guest NSTimer is pending')
    await tick(99)
    assert.equal(frames.length,2)
    await tick(1)
    assert.equal(timers.size,1,'the single guest wake has handed off to the frame clock')
    await tick(200)
    assert.ok(marble().bounds.y>top)
    await touch('down',120,160)
    await touch('up',120,160)
    assert.equal(timers.size,0)
    session.dispose()
  })

test('replacing or removing a guest scene during down releases its contact without retargeting up',
  {skip:!compiler,timeout:15000},async t=>{
    const {elements,timers,posts,touch,session,worker,flush}=await launch(t,`
    static BOOL replaced;
    @interface Board : SKScene { SKLabelNode *label; } @end
    @implementation Board
    - (void)didMoveToView:(SKView *)view {
      label = [SKLabelNode labelNodeWithText:@"Untouched"];
      [self addChild:label];
    }
    - (void)touchesBegan:(NSSet *)touches withEvent:(id)event {
      if (!replaced) {
        replaced = YES;
        [self.view presentScene:[Board sceneWithSize:(CGSize){200,200}]];
      } else [self.view removeFromSuperview];
    }
    - (void)touchesEnded:(NSSet *)touches withEvent:(id)event { label.text = @"Ended"; }
    @end
    @interface Panel : UIViewController @end
    @implementation Panel
    - (void)viewDidLoad {
      for (int i=0; i<2; ++i) {
        SKView *board = [[SKView alloc] initWithFrame:CGRectMake(20,80,200,200)];
        [board presentScene:[Board sceneWithSize:(CGSize){200,200}]];
        [self.view addSubview:board];
      }
    }
    @end`)
    assert.equal(elements().length,2)
    const lower=elements()[0].skView,upper=elements()[1].skView
    await touch('down',120,160)
    const retired=posts.at(-1)
    await touch('up',120,160)
    assert.notEqual(elements()[1].skView,upper)
    assert.equal(elements()[1].children[0].text,'Untouched')
    worker.postMessage(retired)
    await flush()
    assert.equal(elements().length,2,'old down cannot remove the replacement scene')
    await touch('down',120,160)
    await touch('up',120,160)
    assert.equal(elements().length,1)
    assert.equal(elements()[0].skView,lower)
    assert.equal(elements()[0].children[0].text,'Untouched')
    await touch('down',120,160)
    await touch('up',120,160)
    assert.equal(elements().length,0,'the remaining view can take the next down')
    assert.equal(timers.size,0)
    session.dispose()
  })

test('a guest frame callback failure stops its clock and reports one terminal error',
  {skip:!compiler,timeout:15000},async t=>{
    const {worker,errors,timers,frames,tick}=await launch(t,`
    @interface SKScene (Unsupported)
    - (void)unsupportedTick;
    @end
    @interface Board : SKScene @end
    @implementation Board
    - (void)update:(double)time { [self unsupportedTick]; }
    @end
    @interface Panel : UIViewController @end
    @implementation Panel
    - (void)viewDidLoad {
      SKView *board = [[SKView alloc] initWithFrame:CGRectMake(20,80,200,200)];
      [board presentScene:[Board sceneWithSize:(CGSize){200,200}]];
      [self.view addSubview:board];
    }
    @end`,{allowError:true})
    await tick(20)
    assert.equal(errors.length,1)
    assert.match(errors[0].reason,/unsupportedTick/)
    assert.equal(errors[0].recoverable,false)
    assert.equal(timers.size,0)
    assert.equal(worker.stopped,true)
    await tick(5000)
    assert.equal(errors.length,1)
    assert.equal(frames.length,2)
  })

test('a UIKit display link shares the foreground clock and invalidates without a stray dispatch timer',
  {skip:!compiler,timeout:15000},async t=>{
    const {session,frames,timers,elements,tick,event}=await launch(t,`
    @interface NSRunLoop : NSObject
    + (instancetype)mainRunLoop;
    @end
    @interface CADisplayLink : NSObject
    + (instancetype)displayLinkWithTarget:(id)target selector:(SEL)selector;
    - (void)addToRunLoop:(NSRunLoop *)loop forMode:(NSString *)mode;
    - (void)invalidate;
    @property(nonatomic) NSInteger preferredFramesPerSecond;
    @end
    @interface UIView (Layout)
    - (void)setNeedsLayout;
    @end
    @interface Panel : UIViewController { UILabel *note; NSInteger fired; NSInteger layouts; } @end
    @implementation Panel
    - (void)viewDidLayoutSubviews { ++layouts; }
    - (void)tick:(CADisplayLink *)link {
      note.text = [NSString stringWithFormat:@"Tick %ld layout %ld", (long)++fired, (long)layouts];
      if(fired==2)[self.view setNeedsLayout];
      if(fired==3)[link invalidate];
    }
    - (void)viewDidLoad {
      note = [[UILabel alloc] initWithFrame:CGRectMake(40,100,180,40)];
      note.text = @"Waiting";
      [self.view addSubview:note];
      CADisplayLink *link = [CADisplayLink displayLinkWithTarget:self selector:@selector(tick:)];
      link.preferredFramesPerSecond = 20;
      [link addToRunLoop:[NSRunLoop mainRunLoop] forMode:@"default"];
    }
    @end`)
    assert.equal(elements()[0].text,'Waiting')
    await tick(5)
    assert.equal(elements()[0].text,'Tick 1 layout 1')
    await event('pause')
    assert.equal(timers.size,0)
    await tick(5000)
    await event('resume')
    await tick(30)
    assert.equal(elements()[0].text,'Tick 1 layout 1')
    await tick(200)
    assert.equal(elements()[0].text,'Tick 3 layout 2','only explicitly requested layout runs during motion')
    assert.equal(frames.filter(f=>f.diagnostics.phase==='motion').length,3)
    assert.equal(timers.size,0)
    session.dispose()
  })

const dabble='.work/github-ipas/Dabble-iOS-unsigned.ipa'
test('a real SwiftUI IPA still routes taps through its controls across pause and visibility changes',
  {skip:!existsSync(dabble)&&'Local Dabble IPA unavailable',timeout:20000},async t=>{
    const {session,posts,frames,flush,event,hide}=await runApp(t,await unpackIPA(await readFile(dabble)))
    const hit=session.inspect().controls.find(c=>c.label==='Today')
    assert.ok(hit,'Dabble presents a Today link')
    const point={x:hit.x+hit.width/2,y:hit.y+hit.height/2}
    session.touch('down',point)
    await event('pause')
    await hide(true)
    await event('resume')
    await hide(false)
    session.touch('up',point)
    await flush()
    assert.equal(posts.filter(m=>m.type==='action').length,0,'pause cancels a held SwiftUI link')
    session.touch('down',point)
    session.touch('up',point)
    await flush()
    assert.equal(posts.filter(m=>m.type==='action').length,1)
    assert.equal(posts.filter(m=>m.type==='touch').length,0)
    assert.ok(frames.at(-1).tree.some(page=>page.type==='ListScreen'&&
      page.elements.some(n=>n.kind==='title'&&n.text==='Today')))
    session.dispose()
  })

test('the frame scheduler keeps cadence under jitter and drops missed slots after a stall',()=>{
  const policy=workerPolicy()
  policy.start_media(1500000,1000000,false)
  policy.scan_frames()
  policy.layer_deadline(4000000,false,false)
  assert.equal(policy.frame_delay(policy.frame_deadline()),3000,'sleep until a future animation starts')
  const first=policy.scene_deadline(1000000,0,30)
  assert.equal(policy.frame_delay(policy.frame_deadline()),34)
  assert.equal(policy.sample_media(1534200),1034200,'installation time is excluded')
  assert.equal(policy.scene_delta(1000000,first),34200)
  policy.scan_frames()
  const next=policy.scene_deadline(1034200,first,30)
  assert.equal(next,1066666,'a late timer does not permanently shift the phase')
  policy.sample_media(4900000)
  assert.equal(policy.scene_delta(1034200,next),100000)
  policy.scan_frames()
  const after=policy.scene_deadline(4400000,next,30)
  assert.ok(after>4400000&&after<=4433333)
  assert.equal(policy.frame_delay(Number.MAX_SAFE_INTEGER),2147483647)
})

test('Oil rejects stale frame generations, malformed touch phases and contacts over UIKit controls',()=>{
  const policy=workerPolicy()
  policy.start_media(1000000,1000000,false)
  const retired=policy.launch_id()
  policy.shutdown()
  assert.equal(policy.dispatch('',3,retired,true,0),'')
  assert.equal(policy.dispatch('motion',0,0,true,0),'')
  assert.equal(policy.touch_phase('down',7,8,true,true),'','stopping retires all contacts')
  policy.start_media(1100000,1100000,false)
  assert.equal(policy.touch_phase('down',7,8,true,false),'')
  assert.equal(policy.touch_phase('down',7,8,true,true),'began')
  assert.equal(policy.touch_phase('bogus',7,8,true,true),'')
  assert.equal(policy.touch_phase('move',9,8,true,true),'')
  assert.equal(policy.touch_phase('move',7,8,true,false),'moved')
  assert.equal(policy.touch_phase('up',7,10,true,false),'','replacement scene cannot inherit a contact')
  assert.equal(policy.touch_phase('up',7,8,true,false),'')
  policy.scan_frames()
  policy.layer_deadline(1000000,true,false)
  policy.layer_deadline(1000000,false,true)
  assert.equal(policy.frame_deadline(),0)
  const {spriteTarget,iosUIKit}=runInNewContext(script+';bridge',{TextEncoder,TextDecoder,Image:class {complete=true;naturalWidth=16}})
  const bounds={x:40,y:50,width:160,height:120},point={x:100,y:70}
  const surface={kind:'spritekit',skView:12,bounds,interactive:true,children:[
    {kind:'uikit',nodeKind:'sprite',texture:'token',rotation:0.25,bounds:{x:35,y:55,width:20,height:12}},
  ]}
  const elements=[{kind:'button',action:1,bounds},surface]
  const scene={tree:[{framework:'UIKit',elements}]}
  assert.equal(spriteTarget(scene,point),12)
  assert.equal(spriteTarget({...scene,alert:{}},point),0)
  assert.equal(spriteTarget({...scene,menu:[{}]},point),0)
  assert.equal(spriteTarget(scene,{x:210,y:70}),0)
  elements.reverse()
  assert.equal(spriteTarget(scene,point),0)
  const log=[]
  const paint={m:display,ctx:{save(){},restore(){},beginPath(){},rect(...args){log.push(args)},clip(){},
    translate(){},rotate(angle){log.push(angle)}},
    label(){},box(){},hit(){},image:(img,...args)=>log.push([img.src,...args])}
  iosUIKit({paint,scene,images:{token:'data:image/png;base64,AA=='},dark:false,repaint(){}})
  assert.ok(log.includes(-0.25))
  assert.ok(log.filter(Array.isArray).some(([src,x,y,w,h])=>src==='data:image/png;base64,AA=='&&x===35&&y===55&&w===20&&h===12))
})
