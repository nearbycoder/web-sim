import assert from 'node:assert/strict'
import test from 'node:test'
import {decode,encode} from 'fast-png'
import jpeg from 'jpeg-js'
import {unpackAPK,primaryDex} from '../runtime/android/package.mjs'
import {digest} from '../runtime/digest.mjs'
import {primary} from './apk-fixture.mjs'
import {mipmap,drawable,color,ref,argb,float,xml,fixture,adaptive} from './apk-icon-fixture.mjs'

function png(paint,side=4) {
  const data=new Uint8Array(side*side*4)
  for(let i=0;i<side*side;i++)data.set(paint(i%side,Math.floor(i/side)),4*i)
  return encode({width:side,height:side,channels:4,data})
}
const red=png(()=>[255,0,0,255]), blue=png(()=>[0,0,255,255])
const files={'res/D.png':red,'res/E.png':blue}
const pixel=({width,data},x,y)=>Array.from(data.slice(4*(y*width+x),4*(y*width+x+1)))
const vector=(...paths)=>xml(['vector',{viewportWidth:float(108),viewportHeight:float(108)},...paths],true)

test('launcher IDs, aliases, dense/sparse/short offsets and compact values use the best supported density',async()=>{
  for(const flags of [0,1,2])for(const wide of [true,false]) {
    const source=fixture([[mipmap,ref(drawable+3)],[drawable+3,'res/D.png',160],
      [drawable+3,'res/E.png',640],[drawable+3,'res/D.png',65534,36],
      [drawable+3,'res/D.png',640,28,32],[mipmap+9,'res/D.png']],files,{flags,wide,compact:wide})
    const before=await digest(source)
    const {app,binary,icon}=await unpackAPK(source)
    assert.equal(app.android.activity,'example.icons.Main')
    assert.equal(binary,source)
    assert.equal(app.hashes.apk,before)
    assert.deepEqual(icon,blue)
    assert.deepEqual(primaryDex(source,{}),primary)
    assert.equal(await digest(source),before)
  }
})

test('only the selected launcher alias overrides the application icon, with roundIcon as fallback',async()=>{
  const entries=[[mipmap,'res/D.png'],[mipmap+1,'res/E.png'],[mipmap+9,'res/E.png']]
  for(const [options,expected] of [
    [{},red],
    [{activity:{icon:ref(mipmap+1)}},blue],
    [{activity:{enabled:[18,0],icon:ref(mipmap+1)}},red],
    [{activity:{icon:ref(drawable)}},red],
    [{application:{roundIcon:ref(mipmap+1)}},blue],
    [{application:{icon:ref(mipmap),roundIcon:ref(mipmap+1)}},red],
    [{application:{}},undefined],
  ])assert.deepEqual((await unpackAPK(fixture(entries,files,options))).icon,expected)
})

test('damaged high-density artwork cannot hide a valid smaller raster and JPEG icons become PNGs',async()=>{
  for(const bad of [Buffer.from('not a PNG'),blue.slice(0,-12),blue.slice(0,-1)]) {
    const broken=fixture([[mipmap,'res/D.png',320],[mipmap,'res/X.png',640]],{
      ...files,'res/X.png':bad,
    })
    assert.deepEqual((await unpackAPK(broken)).icon,red)
  }
  const data=Buffer.from(Array(16).fill([47,193,88,255]).flat())
  const encoded=jpeg.encode({data,width:4,height:4},95).data
  const {icon}=await unpackAPK(fixture([[mipmap,'res/art.jpg']],{'res/art.jpg':encoded}))
  const image=decode(icon)
  const sample=pixel(image,12,12)
  assert.ok(sample.every((n,i)=>Math.abs(n-data[i])<=3))
})

test('adaptive bitmap layers crop the overscan, blend straight alpha and ignore themed monochrome artwork',async()=>{
  const bg=png((x,y)=>x<18||x>=90||y<18||y>=90?[255,0,0,255]:[20,50,80,255],108)
  const fg=png(x=>x<54?[220,150,80,128]:[128,0,20,0],108)
  const source=fixture([[mipmap,'res/D.png',640],[mipmap,'res/a.xml',65534,26],
    [drawable,'res/bg.png',640],[drawable+1,'res/fg.png',640],[drawable+11,'res/E.png']],{
    ...files,'res/a.xml':adaptive(ref(drawable),ref(drawable+1)),'res/bg.png':bg,'res/fg.png':fg,
  })
  const {icon}=await unpackAPK(source)
  const img=decode(icon)
  assert.deepEqual([img.width,img.height],[288,288])
  assert.deepEqual(pixel(img,0,0),[120,100,80,255])
  assert.deepEqual(pixel(img,143,287),[120,100,80,255])
  assert.deepEqual(pixel(img,144,0),[20,50,80,255])
  assert.deepEqual(pixel(img,287,287),[20,50,80,255])
})

test('adaptive indexed foregrounds blend palette transparency over a compiled background color',async()=>{
  const fg=encode({width:2,height:2,channels:1,data:Uint8Array.of(0,1,2,1),
    palette:[[21,46,32,0],[255,0,0,128],[12,34,56,255]]})
  const source=fixture([[mipmap,'res/D.png',640],[mipmap,'res/a.xml',65534,26],
    [drawable,'res/f.png'],[color,argb(0xff0000ff)]],{
    ...files,'res/a.xml':adaptive(ref(color),ref(drawable)),'res/f.png':fg,
  })
  const image=decode((await unpackAPK(source)).icon)
  assert.deepEqual([image.width,image.height],[288,288])
  assert.deepEqual(pixel(image,32,32),[0,0,255,255])
  assert.deepEqual(pixel(image,240,32),[128,0,127,255])
  assert.deepEqual(pixel(image,32,240),[12,34,56,255])
})

const layers=[[mipmap,'res/q.xml',65534,26],[drawable,'res/p.xml'],[color,argb(0xff112233)]]
test('vector groups, clips, fill rules, aliases and resource colors compose in drawing order',async()=>{
  const path=vector(
    ['group',{scaleX:float(2),translateX:float(18),translateY:float(18)},
      ['clip-path',{pathData:'M0 0H24V72H0Z'}],
      ['path',{pathData:'M0,0h36v72H0z M5 10h10v30H5z',fillColor:ref(color+1),fillType:[16,1]}]],
    ['path',{pathData:'M70.5 55L90,55L90,90 70.5,90z',fillColor:argb(0x800000ff)}])
  const source=fixture([...layers,[color+1,ref(color+2)],[color+2,argb(0xff22ee33)]],{
    'res/q.xml':adaptive(ref(color),ref(drawable)),'res/p.xml':path,
  },{flags:1,compact:true})
  const image=decode((await unpackAPK(source)).icon)
  assert.deepEqual(pixel(image,8,8),[34,238,51,255])
  assert.deepEqual(pixel(image,60,60),[17,34,51,255])
  assert.deepEqual(pixel(image,200,220),[17,34,51,255])
  assert.deepEqual(pixel(image,240,220),[8,17,153,255])
})

test('AAPT gradient files respect typed offsets and transformed path masks for linear and radial paint',async()=>{
  for(const radial of [false,true]) {
    const gradient=xml(['gradient',radial?
      {type:[16,1],centerX:float(18),centerY:float(18),gradientRadius:float(12)}:
      {type:[16,0],startX:float(6),endX:float(30)},
      ['item',{color:argb(0xffff0000),offset:float(0)}],
      ['item',{color:argb(0xff00ff00),offset:float(.5)}],
      ['item',{color:argb(0xff0000ff),offset:float(1)}]])
    const layer=vector(['group',{scaleX:float(2),scaleY:float(2),translateX:float(18),translateY:float(18)},
      ['path',{pathData:'M2 2h32v32h-32z',fillColor:ref(drawable+1)}]])
    const source=fixture([...layers,[drawable+1,'res/drawable/$gradient__0.xml']],{
      'res/q.xml':adaptive(ref(color),ref(drawable)),'res/p.xml':layer,'res/drawable/$gradient__0.xml':gradient,
    })
    const image=decode((await unpackAPK(source)).icon)
    assert.deepEqual(pixel(image,1,1),[17,34,51,255])
    const middle=pixel(image,144,144)
    assert.ok(middle[radial?0:1]>248)
    assert.ok(pixel(image,radial?192:144,144)[1]>248)
    assert.deepEqual(pixel(image,260,144),[0,0,255,255])
  }
})

test('stroked elliptical arcs sweep in opposite directions, with per-stroke opacity and round caps',async()=>{
  const segment=(sweep,alpha)=>['path',{pathData:'M54 34A20 20 0 0 '+sweep+' 54 74',strokeColor:argb(0xffffffff),
    strokeWidth:float(6),strokeLineCap:[16,1],strokeLineJoin:[16,1],strokeAlpha:float(alpha)}]
  const path=vector(segment(0,.5),segment(1,1))
  const source=fixture(layers,{'res/q.xml':adaptive(ref(color),ref(drawable)),'res/p.xml':path})
  const image=decode((await unpackAPK(source)).icon)
  assert.deepEqual(pixel(image,64,144),[136,145,153,255])
  assert.deepEqual(pixel(image,224,144),[255,255,255,255])
  assert.deepEqual(pixel(image,144,144),[17,34,51,255])
  assert.deepEqual(pixel(image,144,58),[255,255,255,255])
})

test('unsupported, malformed, external or missing artwork cannot block import, escape res/, or leave a partial icon',async()=>{
  const invalid=[
    [[mipmap,ref(mipmap+1)],[mipmap+1,ref(mipmap)]],
    [[mipmap,ref(0x7f040000)],[0x7f040000,'res/E.png']],
    [[mipmap,'assets/E.png']],[[mipmap,'res/../E.png']],[[mipmap,'https://example.invalid/res/E.png']],
    [[mipmap,'res/x.svg']],[[mipmap,'res/x.xml']],[[mipmap,'res/missing.png']],[[mipmap,'res/bad.png']],
    [[mipmap,'res/big.png']],[[mipmap,'res/no.xml']],[[mipmap,'res/arc.xml']],
    [[mipmap,'res/partial.xml'],[drawable,'res/missing.png']],
  ]
  const large=Buffer.from(blue)
  large.writeUInt32BE(65535,16)
  const svg=Buffer.from('<svg><image href="https://example.invalid"/></svg>')
  const extras={...files,'assets/E.png':red,'res/../E.png':red,'res/x.svg':svg,'res/x.xml':svg,'res/bad.png':svg,
    'res/big.png':large,'res/no.xml':xml(['animated-vector',{}]),'res/partial.xml':adaptive(argb(0xffff0000),ref(drawable)),
    'res/arc.xml':vector(['path',{fillColor:argb(0xffffffff),pathData:'M2 3A5 4 0 2 2 10 10'}])}
  for(const entries of invalid) {
    const source=fixture(entries,extras)
    const {app,binary,icon}=await unpackAPK(source)
    assert.equal(app.title,'Icon sample')
    assert.deepEqual(binary,source)
    assert.equal(icon,undefined,JSON.stringify(entries))
  }
  const source=fixture([[mipmap,'res/partial.xml',65534,26],[mipmap,'res/E.png',640],[drawable,'res/no.xml']],extras)
  assert.deepEqual((await unpackAPK(source)).icon,blue)
})

test('concurrent worker imports return PNG data URLs, unchanged APK buffers and no codec fetch',async t=>{
  const received=[],worker={}
  let requests=0
  for(const [name,value] of Object.entries({self:worker,postMessage:message=>received.push(message),
    fetch:()=>{requests++;throw Error('no remote codecs')}})) {
    const old=Object.getOwnPropertyDescriptor(globalThis,name)
    Object.defineProperty(globalThis,name,{value,configurable:true})
    t.after(()=>{if(old)Object.defineProperty(globalThis,name,old);else delete globalThis[name]})
  }
  await import('../web/import-worker.mjs')
  const inputs=[0xffdd0022,0xff00bb44].map(c=>fixture(layers,{
    'res/q.xml':adaptive(ref(color),ref(drawable)),
    'res/p.xml':vector(['path',{pathData:'M18,18H90V90H18Z',fillColor:argb(c)}]),
  }))
  await Promise.all(inputs.map(bytes=>worker.onmessage({data:new File([bytes],'Local.apk')})))
  assert.equal(requests,0)
  for(const [index,source] of inputs.entries()) {
    const hash=await digest(source)
    const {app,program}=received.find(result=>result.app?.revision===hash)
    assert.deepEqual(new Uint8Array(program),source)
    assert.match(app.icon,/^data:image\/png;base64,/)
    const image=decode(Buffer.from(app.icon.split(',')[1],'base64'))
    assert.deepEqual(pixel(image,144,144),index?[0,187,68,255]:[221,0,34,255])
  }
})

test('static WebP uses a bounded in-memory codec only when available and preserves a PNG fallback',async t=>{
  // Tiny 2x2 VP8L, VP8 and extended VP8+ALPH bitstreams.
  const bitmaps=[
    'UklGRhwAAABXRUJQVlA4TA8AAAAvAUAAAAcQ0f/+ByKi/wEA',
    'UklGRjgAAABXRUJQVlA4ICwAAACQAQCdASoCAAIAAgA0JaACdLoAA5gA/vmTb/+QH/+QH/+QH/8gP+IXeyAwAA==',
    'UklGRlgAAABXRUJQVlA4WAoAAAAQAAAAAQAAAQAAQUxQSAUAAAAAgICAgABWUDggLAAAAJABAJ0BKgIAAgACADQloAJ0ugADmAD++ZNv/5Af/5Af/5Af/yA/4hd7IDAA',
  ].map(data=>Buffer.from(data,'base64'))
  const archive=webp=>fixture([[mipmap,'res/D.png',160],[mipmap,'res/x.webp',640]],{...files,'res/x.webp':webp})
  let calls=0,closed=0,mismatch=false
  const codec=async blob=>{
    calls++
    assert.equal(blob.type,'image/webp')
    assert.ok(bitmaps.some(bytes=>bytes.equals(Buffer.from(current))))
    assert.deepEqual(Buffer.from(await blob.arrayBuffer()),current)
    return {width:mismatch?3:2,height:2,close(){closed++}}
  }
  class Canvas {
    constructor(w,h) { assert.deepEqual([w,h],[2,2]) }
    getContext(type) {
      assert.equal(type,'2d')
      return {drawImage(){},getImageData:()=>({data:Uint8ClampedArray.from(Array(4).fill([1,2,3,255]).flat())})}
    }
  }
  for(const name of ['createImageBitmap','OffscreenCanvas']) {
    const old=Object.getOwnPropertyDescriptor(globalThis,name)
    Object.defineProperty(globalThis,name,{value:undefined,configurable:true,writable:true})
    t.after(()=>{if(old)Object.defineProperty(globalThis,name,old);else delete globalThis[name]})
  }
  let current=bitmaps[0]
  assert.deepEqual((await unpackAPK(archive(current))).icon,red)
  globalThis.createImageBitmap=codec
  globalThis.OffscreenCanvas=Canvas
  for(const bytes of bitmaps) {
    current=bytes
    const image=decode((await unpackAPK(archive(current))).icon)
    assert.deepEqual(pixel(image,5,5),[1,2,3,255])
  }
  assert.equal(calls,3)
  assert.equal(closed,3)
  mismatch=true
  assert.deepEqual((await unpackAPK(archive(current))).icon,red)
  assert.equal(closed,4)
  for(const [which,offset,value] of [[0,4,0],[0,20,0],[0,22,255],[1,23,0],[2,20,2],[2,24,3]]) {
    const invalid=Buffer.from(bitmaps[which])
    invalid[offset]=value
    assert.deepEqual((await unpackAPK(archive(invalid))).icon,red)
  }
  assert.equal(calls,4,'invalid frame headers must not reach the decoder')
})

test('nested solid backgrounds, framework colors, bitmap drawables and full-size layer lists preserve order',async()=>{
  const art=xml(['adaptive-icon',{},
    ['background',{},['shape',{},['solid',{color:ref(0x0106000b)}]]],
    ['foreground',{},['layer-list',{},
      ['item',{},['bitmap',{src:ref(drawable)}]],
      ['item',{drawable:ref(drawable+1)}]]]])
  const left=png(x=>x<2?[60,20,10,255]:[0,0,0,0])
  const top=png((x,y)=>y<2?[4,6,9,255]:[0,0,0,0])
  const source=fixture([[mipmap,'res/root.xml'],[drawable,'res/l.png'],[drawable+1,'res/t.png']],{
    'res/root.xml':art,'res/l.png':left,'res/t.png':top,
  })
  const image=decode((await unpackAPK(source)).icon)
  assert.deepEqual(pixel(image,10,240),[60,20,10,255])
  assert.deepEqual(pixel(image,240,240),[255,255,255,255])
  assert.deepEqual(pixel(image,10,10),[4,6,9,255])
})

test('launcher artwork rejects duplicate paths, inconsistent local headers, bad CRCs and oversized ZIP members',async()=>{
  const initial=Buffer.from(fixture([[mipmap,'res/D.png']],files))
  const local=initial.indexOf('res/D.png')-30
  const central=initial.lastIndexOf('res/D.png')-46
  assert.equal(initial.readUInt32LE(local),0x04034b50)
  assert.equal(initial.readUInt32LE(central),0x02014b50)
  for(const mutate of [
    b=>{b.write('res/D.png',b.indexOf('res/E.png'));b.write('res/D.png',b.lastIndexOf('res/E.png'))},
    b=>b.write('res/X.png',local+30),
    b=>{b[local+14]^=1;b[central+16]^=1},
    b=>{b[local+6]|=1;b[central+8]|=1},
    b=>{b.writeUInt16LE(99,local+8);b.writeUInt16LE(99,central+10)},
    b=>b.writeUInt32LE(initial.indexOf('res/E.png')-30,central+42),
  ]) {
    const source=Buffer.from(initial)
    mutate(source)
    const {app,icon}=await unpackAPK(source)
    assert.equal(app.bundle,'example.icons')
    assert.equal(icon,undefined)
  }
  const oversized=Buffer.alloc(4194305)
  oversized.set(red)
  assert.equal((await unpackAPK(fixture([[mipmap,'res/D.png']],{'res/D.png':oversized}))).icon,undefined)
  // A central offset outside the entire archive is a ZIP error, even
  // before the resource reader makes its optional icon selection.
  const broken=Buffer.from(initial)
  broken.writeUInt32LE(0xffffff00,central+42)
  await assert.rejects(unpackAPK(broken),/invalid zip data/)
  assert.deepEqual((await unpackAPK(initial)).icon,red)
})

test('undefined colors, excessive paths, unbounded strokes and invalid transforms fall back to legacy art',async()=>{
  const base=['path',{fillColor:argb(0xffab351c),pathData:'M0 0h108v108h-108z'}]
  const stroke=['path',{pathData:'M0 0C20 5 4 20 104 108',strokeWidth:float(5),strokeColor:argb(0xffffffff)}]
  const excessive=Array.from({length:129},()=>base)
  let nested=base
  for(let i=0;i<17;i++)nested=['group',{},nested]
  for(const path of [
    vector(...excessive),vector(...Array(54).fill(stroke)),vector(nested),
    vector(base,['path',{fillColor:ref(color+2),pathData:'M2,3h44v44z'}]),
    vector(base,['group',{translateY:float(Infinity)},base]),
    vector(base,['path',{fillColor:argb(0xffffffff),pathData:'M,2,3z9'}]),
  ]) {
    const source=fixture([[mipmap,'res/D.png',640],[mipmap,'res/i.xml',65534,26]],{...files,'res/i.xml':path})
    assert.deepEqual((await unpackAPK(source)).icon,red)
  }
})

test('a standalone vector supports rotation about a pivot, exponent notation and smooth curve controls',async()=>{
  const shape=vector(['group',{rotation:float(90),pivotX:float(54),pivotY:float(54)},
    ['path',{pathData:'M1e1 20 h20 v15 H1e1 z',fillColor:argb(0xffab351c)}],
    ['path',{pathData:'M40 40 C40 30 50 30 50 40 s10 10 10 0 q5-8 10 0 t10 0 V75 H40 Z',fillColor:argb(0xff123456)}]])
  const {icon}=await unpackAPK(fixture([[mipmap,'res/A.xml']],{'res/A.xml':shape}))
  const image=decode(icon)
  assert.deepEqual([image.width,image.height],[216,216])
  assert.deepEqual(pixel(image,165,40),[171,53,28,255])
  assert.deepEqual(pixel(image,100,120),[18,52,86,255])
  assert.deepEqual(pixel(image,20,20),[0,0,0,0])
})
