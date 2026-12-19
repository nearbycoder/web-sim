import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { buildUIKit, compileUIKit } from '../scripts/build-uikit.mjs'
import { devices, metrics } from '../runtime/devices.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { unpackIPA, digest } from '../runtime/ios/package.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { buildSync } from 'esbuild'
import { runInNewContext } from 'node:vm'

const bundle=buildSync({entryPoints:['web/ios-uikit.ts'],bundle:true,format:'iife',globalName:'ui',write:false})
const {iosUIKit}=runInNewContext(bundle.outputFiles[0].text+';ui')

// Exercise the same positioning, hit registration and callbacks as the browser,
// substituting only the canvas drawing primitives.
function paintScene(tree, display, activate) {
  const labels=[],hits=[],boxes=[]
  const paint={
    m:display,ctx:{save(){},beginPath(){},rect(){},clip(){},restore(){}},
    label:(text,x,y,size,weight,color,align,width)=>labels.push({text,x,y,size,weight,color,align,width}),
    box:(x,y,width,height,radius,color)=>boxes.push({x,y,width,height,radius,color}),
    hit:(label,x,y,width,height,perform)=>hits.push({label,x,y,width,height,perform}),
  }
  const limit=iosUIKit({paint,scene:{tree,colors:[]},dark:false,activate})
  assert.equal(limit,0)
  return {labels,hits,boxes}
}

test('UIKit keeps visible hit targets inside the display and prioritizes the frontmost view',()=>{
  const bounds={x:-10,y:40,width:80,height:600}
  const elements=[1,2,3,4].map(action=>({
    kind:'button',action,bounds,text:'Item '+action,hidden:action===3,disabled:action===4,
  }))
  const events=[]
  const {hits,labels}=paintScene([{elements}],{width:390,height:500},id=>events.push(id))
  assert.deepEqual(labels.map(l=>l.text),['Item 1','Item 2','Item 4'])
  assert.deepEqual(hits.map(h=>h.label),['Item 2','Item 1'])
  const {x,y,width,height}=hits[0]
  assert.deepEqual([x,y,width,height],[0,40,70,460])
  hits[0].perform()
  assert.deepEqual(events,[2])
})

const compiler=['clang','ld64.lld'].every(c=>spawnSync(c,['--version']).status===0)
test('unoptimized Objective-C subclasses use inherited methods and retire removed controls',
  {skip:!compiler},async t=>{
    const dir=await mkdtemp(join(tmpdir(),'web-sim-uikit-test-'))
    t.after(()=>rm(dir,{recursive:true,force:true}))
    const source=join(dir,'Card.m')
    await writeFile(source,`
      #import "Declarations.h"
      @interface Message : UILabel @end
      @implementation Message @end
      @interface Panel : UIViewController { Message *note; UIButton *confirm; } @end
      @implementation Panel
      - (void)done {
        note.text = [NSString stringWithFormat:@"%@ %d%%", @"Ready ✓", 100];
        [confirm removeFromSuperview];
      }
      - (void)viewDidLoad {
        [super viewDidLoad];
        UIView *box = [[UIView alloc] initWithFrame:CGRectMake(30, 80, 240, 180)];
        [self.view addSubview:box];
        note = [[Message alloc] initWithFrame:CGRectMake(5, 10, 200, 30)];
        note.text = @"Continue?";
        [box addSubview:note];
        confirm = [[UIButton alloc] initWithFrame:CGRectMake(5, 60, 120, 48)];
        [confirm setTitle:@"Confirm" forState:UIControlStateNormal];
        [confirm addTarget:self action:@selector(done) forControlEvents:UIControlEventTouchUpInside];
        [box addSubview:confirm];
      }
      @end
      @interface Card : Panel @end
      @implementation Card
      - (void)viewDidLoad { [super viewDidLoad]; }
      @end
      @interface Entry : UIResponder <UIApplicationDelegate> { UIWindow *window; } @end
      @implementation Entry
      - (void)applicationDidFinishLaunching:(UIApplication *)app {
        window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
        window.rootViewController = [[Card alloc] init];
        [window makeKeyAndVisible];
      }
      @end
      int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"Entry"); }`)
    const binary=await compileUIKit(source,{debug:true})
    const oil=await loadOil(await readFile('public/ios.wasm'))
    const guest=new Views(await MUnicorn(),binary,{oil})
    t.after(()=>guest.close())
    guest.launch()
    const [note,confirm]=guest.tree[0].elements
    assert.equal(note.text,'Continue?')
    assert.deepEqual(confirm.bounds,{x:35,y:140,width:120,height:48})
    guest.activate(confirm.action)
    assert.deepEqual(guest.tree[0].elements.map(node=>node.text),['Ready ✓ 100%'])
    assert.throws(()=>guest.activate(confirm.action),/no longer visible/)
  })

test('an unmodified UIKit IPA runs its ARM64 launch, layout, preferences and target/actions in Wasm',
  {skip:!compiler},async t=>{
    const bytes=await buildUIKit(),original=await digest(bytes)
    const {app,binary,icon}=await unpackIPA(bytes)
    assert.equal(app.hashes.ipa,original)
    assert.ok(icon?.length>0)
    const oil=await loadOil(await readFile('public/ios.wasm'))
    const uc=await MUnicorn()
    const initial=metrics(devices.find(device=>device.os==='ios'))
    function launch(storage,dark=false) {
      const guest=new Views(uc,binary,{oil,display:initial,storage,dark,bundle:app.bundle})
      t.after(()=>guest.close())
      assert.equal(guest.launch(app.bundle)[0],0n)
      guest.advance()
      assert.equal(guest.tree[0].framework,'UIKit')
      return guest
    }
    const guest=launch()
    const signature=guest.image.signature
    assert.ok(signature?.length>0)
    const blob=new DataView(binary.buffer,binary.byteOffset+signature.offset,signature.length)
    assert.equal(blob.getUint32(0),0xfade0cc0)
    const directory=blob.getUint32(16)
    assert.equal(blob.getUint32(directory),0xfade0c02)
    assert.ok(blob.getUint32(directory+12)&2,'ad-hoc code signature')
    assert.ok(guest.image.imports.some(imp=>imp.name==='_UIApplicationMain'))
    assert.ok(guest.stats().bindings>0 && guest.stats().rebases>0)
    assert.ok(guest.objcCalls.has('UIButton.addTarget:action:forControlEvents:'))
    assert.ok(guest.objcCalls.has('UIView.safeAreaInsets'))
    const element=(runtime,id)=>runtime.tree[0].elements.find(node=>node.identifier===id)
    const value=runtime=>element(runtime,'count').text
    assert.equal(value(guest),'0')
    const painted=paintScene(guest.tree,initial,id=>guest.activate(id))
    assert.deepEqual(painted.labels.map(l=>l.text),['Tally','0','Taps recorded','＋ Add one','Reset'])
    const add=painted.hits.find(h=>h.label==='＋ Add one')
    assert.equal(painted.boxes[1].radius,16)
    assert.equal(painted.boxes[1].color,'rgba(5,117,89,1)')
    const before=guest.stats().translatedInstructions
    add.perform()
    assert.equal(value(guest),'1')
    assert.equal(guest.tree[0].elements[2].text,'Tap recorded')
    assert.ok(guest.stats().translatedInstructions>before)
    add.perform()
    assert.equal(value(guest),'2')
    assert.equal(guest.prefs.get('total'),2)
    assert.throws(()=>guest.activate(99),/no longer visible/)

    // Tally sets these UIColor objects once in viewDidLoad. A trait change
    // must update the existing views, preserving state and app-defined jade.
    for(const dark of [true,false,true,false]) {
      guest.options.dark=dark
      guest.begin()
      guest.refresh()
      assert.equal(guest.tree[0].background,dark?'#000000':'#ffffff')
      assert.equal(element(guest,'count').color,dark?'#ffffff':'#000000')
      assert.equal(element(guest,'reset').color,dark?'#ababaf':'#68686e')
      assert.equal(guest.tree[0].elements.find(n=>n.style==='Prominent').background,'rgba(5,117,89,1)')
      assert.equal(value(guest),'2')
      assert.equal(guest.prefs.get('total'),2)
    }

    let displays=0
    for(const device of devices.filter(d=>d.os==='ios')) {
      for(const open of device.inner?[false,true]:[false])for(const rotated of [false,true]) {
        const display=metrics(device,open,rotated)
        Object.assign(guest.options,{display,tablet:display.pad})
        guest.begin()
        guest.refresh()
        const {width,height,left,top,right,bottom}=display
        const expectedCenter=(width+left-right)/2
        for(const node of guest.tree[0].elements) {
          const b=node.bounds
          assert.ok(b.width>0 && b.height>0)
          assert.equal(b.x+b.width/2,expectedCenter)
          assert.ok(b.x>=left && b.x+b.width<=width-right,device.id+' exceeded horizontal insets')
          assert.ok(b.y>=top && b.y+b.height<=height-bottom,device.id+' exceeded vertical insets')
        }
        const painted=paintScene(guest.tree,display,id=>guest.activate(id))
        assert.equal(painted.hits.length,2)
        const {x,y,width:w,height:h}=painted.hits.find(hit=>hit.label==='Reset')
        assert.deepEqual({x,y,width:w,height:h},element(guest,'reset').bounds)
        assert.equal(value(guest),'2')
        displays++
      }
    }
    t.diagnostic('Guest layout and both controls verified on '+displays+' iOS display/orientation combinations')
    const storage={preferences:[...guest.prefs]}
    guest.close()
    const restored=launch(storage,true)
    assert.equal(restored.tree[0].background,'#000000')
    assert.equal(value(restored),'2')
    restored.activate(element(restored,'reset').action)
    assert.equal(value(restored),'0')
    assert.equal(restored.prefs.get('total'),0)
    restored.close()
    const fresh=launch()
    assert.equal(value(fresh),'0')
    assert.equal(fresh.prefs.has('total'),false)
    assert.equal(await digest(binary),app.hashes.executable)
    assert.equal(await digest(bytes),original)
  })
