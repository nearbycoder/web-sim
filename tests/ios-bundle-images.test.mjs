import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {runInNewContext} from 'node:vm'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import {buildSync} from 'esbuild'
import {decode,encode} from 'fast-png'
import {strToU8,zipSync} from 'fflate'
import {compileUIKit} from '../scripts/build-uikit.mjs'
import {loadOil} from '../runtime/ios/oil.mjs'
import {digest,unpackIPA} from '../runtime/ios/package.mjs'
import {BundleResources,decodedResource} from '../runtime/ios/resources.mjs'
import {loadUnicorn} from '../runtime/ios/unicorn.mjs'
import {Views} from '../runtime/ios/views.mjs'
import {arm64Fixture} from './arm64-fixture.mjs'

const metadata=strToU8(`<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>local.photo</string><key>CFBundleExecutable</key><string>Photo</string>
  <key>DTPlatformName</key><string>iphoneos</string><key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleSupportedPlatforms</key><array><string>iPhoneOS</string></array></dict></plist>`)
const program=arm64Fixture(words=>words(0x200,0xd65f03c0))
function install(files,kind='IPA',binary=program) {
  const root=(kind==='IPA'?'Payload/':'')+'Démo.app/'
  const entries=Object.entries({'Info.plist':metadata,Photo:binary,...files})
  return unpackIPA(zipSync(Object.fromEntries(entries.map(([k,v])=>[root+k,v])),{level:0}),undefined,kind)
}
function png(width,height,channels=4) {
  const data=new Uint8Array(width*height*channels).fill(128)
  data.set([32,140,212])
  return encode({width,height,channels,depth:8,data})
}

test('loose PNGs share the verified resource map in device IPAs and app ZIPs',async()=>{
  const icon=png(12,8),tile=png(6,4),files={'Art/Tile.png':tile,'Art/Tile@2x.png':icon,'fr.lproj/Art/Label@3x.png':icon}
  for(const format of ['IPA','APP']) {
    const {app,resources,images}=await install(files,format)
    assert.deepEqual(Object.keys(resources).sort(),Object.keys(files).sort())
    assert.equal(app.hashes.resources,await digest(strToU8(JSON.stringify(resources))))
    assert.equal(Object.keys(images).length,0)
    const bundle=new BundleResources(resources)
    for(const name of ['Art/Tile','Art/Tile.png']) {
      const match=bundle.resource(name,'','','en',2)
      assert.equal(match.bundleTexture,'Art/Tile@2x.png')
      assert.equal(match.scale,2)
      assert.deepEqual(decodedResource(resources[match.bundleTexture]),icon)
    }
    assert.equal(bundle.resource('Art/Label','','','fr-CA',3).bundleTexture,'fr.lproj/Art/Label@3x.png')
    assert.equal(bundle.resource('Art/Tile@2x.png','','','en',1).scale,2)
    assert.equal(bundle.resource('Art/../Tile.png',''),undefined)
    const file=bundle.resource('Art/Tile','png','','en',2)
    const shared=bundle.imageBytes(file.path)
    assert.equal(bundle.imageBytes(file.url),shared)
    assert.notEqual(bundle.read(file.path),shared)
    assert.notEqual(new BundleResources(resources).imageBytes(file.path),shared)
  }
})

test('invalid, oversized and non-app images stay out of the package without excluding valid resources',async()=>{
  const ok=png(12,8),large=png(1024,1024)
  const {resources}=await install({
    'AppIcon.png':ok,'Frameworks/Other.framework/Img.png':ok,'../Escape.png':ok,'Art/../Escape.png':ok,
    'Bad.png':new Uint8Array(124),'MissingEnd.png':ok.slice(0,-12),'Big.png':png(1025,1024),
    'Info.txt':strToU8('ok'),...Object.fromEntries(Array.from({length:9},(_,i)=>[i+'.png',large])),
  })
  assert.deepEqual(Object.keys(resources).sort(),[...Array.from({length:8},(_,i)=>i+'.png'),'Info.txt'])
  assert.deepEqual(decodedResource(resources['7.png']),large)
  assert.deepEqual(Object.keys((await install({'New.png':ok})).resources),['New.png'])
})

const source=`#import "Declarations.h"
@interface UIImage : NSObject
+ (instancetype)imageNamed:(NSString *)name;
@end
@interface UIImageView : UIView
- (instancetype)initWithImage:(UIImage *)image;
@property(nonatomic,strong) UIImage *image;
@property(nonatomic) NSInteger contentMode;
@end
@interface Controller : UIViewController @end
@implementation Controller
- (void)viewDidLoad {
  [super viewDidLoad];
  UIImageView *hero=[[UIImageView alloc] initWithImage:[UIImage imageNamed:@"Alpine.png"]];
  hero.frame=CGRectMake(0,0,335,728.5);
  [self.view addSubview:hero];
  UIImageView *icon=[[UIImageView alloc] initWithFrame:CGRectMake(20,40,80,80)];
  icon.image=[UIImage imageNamed:@"Art/Sky"];
  icon.contentMode=1;
  [self.view addSubview:icon];
  UIImageView *fill=[[UIImageView alloc] initWithImage:[UIImage imageNamed:@"Art/Sky@2x.png"]];
  fill.frame=CGRectMake(140,40,80,80);
  fill.contentMode=2;
  [self.view addSubview:fill];
  UIImageView *empty=[[UIImageView alloc] initWithFrame:CGRectMake(10,200,40,40)];
  empty.image=[UIImage imageNamed:@"Missing"];
  [self.view addSubview:empty];
}
@end
@interface Delegate : UIResponder <UIApplicationDelegate>
@property(nonatomic,strong) UIWindow *window;
@end
@implementation Delegate
- (BOOL)application:(UIApplication *)app didFinishLaunchingWithOptions:(NSDictionary *)options {
  self.window=[[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
  self.window.rootViewController=[[Controller alloc] init];
  [self.window makeKeyAndVisible];
  return YES;
}
@end
int main(int argc,char **argv) {
  @autoreleasepool { return UIApplicationMain(argc,argv,nil,NSStringFromClass([Delegate class])); }
}`

const llvm=['clang','ld64.lld'].every(command=>spawnSync(command,['--version']).status===0)
test('ARM64 imageNamed through UIImageView, Oil drawing and Canvas preserves pixels, scale, fit and fill',{skip:!llvm},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'ws-img-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const file=join(dir,'Photo.m')
  await writeFile(file,source)
  const hero=png(670,1457,3),icon=png(8,4)
  const {resources,binary}=await install({'Alpine.png':hero,'Art/Sky@2x.png':icon},'IPA',await compileUIKit(file))
  const display={width:390,height:844,px:1170,py:2532,scale:3}
  const guest=new Views(await loadUnicorn(MUnicorn),binary,{
    oil:await loadOil(await readFile('public/ios.wasm')),display,resources,scale:3,
    request:()=>assert.fail('unexpected network request'),
  })
  t.after(()=>guest.close())
  guest.launch()
  const tree=structuredClone(guest.tree)
  assert.deepEqual(tree[0].elements.filter(e=>e.bundleImage).map(e=>[e.texture,e.imageWidth,e.imageHeight]),[
    ['Alpine.png',670,1457],['Art/Sky@2x.png',4,2],['Art/Sky@2x.png',4,2],
  ])
  assert.ok(!JSON.stringify(tree).includes(resources['Alpine.png']))
  const {outputFiles}=buildSync({
    stdin:{contents:"export {Paint} from './web/paint';export {iosUIKit,bundlePictures} from './web/ios-uikit'",resolveDir:process.cwd()},
    bundle:true,format:'iife',globalName:'ui',write:false,
  })
  const pending=[],calls=[]
  const realm={
    document:{fonts:{addEventListener(){}}},performance:{now:()=>0},Path2D:class{},
    Image:class {
      set src(value) {
        assert.match(value,/^data:image\/png;base64,/)
        const bytes=Buffer.from(value.split(',')[1],'base64')
        this.pixels=decode(bytes)
        pending.push(()=>{this.naturalWidth=this.pixels.width;this.complete=true;this.onload()})
      }
    },
  }
  runInNewContext(outputFiles[0].text,realm)
  const {Paint,iosUIKit,bundlePictures}=realm.ui
  const ctx={
    setTransform(){},clearRect(){},save(){},restore(){},beginPath(){},roundRect(){},rect(){},clip(){},fill(){},fillRect(){},
    drawImage(image,...rect){calls.push({pixels:image.pixels,rect})},
  }
  const paint=new Paint({getContext:()=>ctx},display)
  let repaints=0
  const repaint=()=>repaints++
  const bundleImage=bundlePictures(resources,repaint)
  const draw=()=>iosUIKit({paint,scene:{tree},dark:false,images:{},repaint,bundleImage,activate:()=>{}})
  assert.equal(bundleImage('https://invalid.example/Test.png'),undefined)
  assert.equal(bundleImage('constructor'),undefined)
  draw()
  assert.equal(calls.length,0)
  assert.equal(pending.length,2)
  for(const finish of pending)finish()
  assert.equal(repaints,2)
  draw()
  assert.equal(pending.length,2)
  assert.deepEqual(calls.map(c=>c.rect),[[0,0,335,728.5],[20,60,80,40],[100,40,160,80]])
  assert.deepEqual(calls[0].pixels.data,decode(hero).data)
  assert.deepEqual(calls[1].pixels.data,decode(icon).data)
  assert.equal(calls[2].pixels,calls[1].pixels)
})
