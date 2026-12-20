import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { decode } from 'fast-png'
import { renderPDF, renderPNG } from '../runtime/ios/graphics.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc=await MUnicorn(),oil=await loadOil(await readFile('public/ios.wasm'))
const image=(width,height,ops)=>decode(renderPNG({width,height},ops))
const pixel=(image,x,y)=>{
  const i=(y*image.width+x)*4
  return [...image.data.slice(i,i+4)]
}
function fixture(t) {
  const g=new Views(uc,arm64Fixture(put=>put(0x200,0xd65f03c0)),{oil})
  t.after(()=>g.close())
  const call=(symbol,args=[],scalars=[])=>{
    scalars.forEach((v,i)=>g.double(i,v))
    return Number(g.call(g.symbol(symbol),args)[0])
  }
  const send=(p,s,args=[],scalars=[])=>call('_objc_msgSend',[p,g.cstring(s),...args],scalars)
  const doubles=p=>[0,1,2,3,4,5].map(i=>g.view(p+i*8,8).getFloat64(0,true))
  const write=values=>{
    const p=g.alloc(values.length*8)
    g.write(p,new Uint8Array(new Float64Array(values).buffer))
    return p
  }
  return {g,call,send,doubles,write}
}

test('affine composition and inversion return six full-width doubles via x8',t=>{
  const {g,doubles,write,call}=fixture(t)
  const a=write([2,0,0,4,1.125,3.75]),b=write([1,0,0,1,7,-1]),out=g.alloc(48)
  call('_CGAffineTransformConcat',{0:a,1:b,8:out})
  assert.deepEqual(doubles(out),[2,0,0,4,8.125,2.75])
  const inverse=g.alloc(48)
  call('_CGAffineTransformInvert',{0:out,8:inverse})
  assert.deepEqual(doubles(inverse),[.5,-0,-0,.25,-4.0625,-.6875])
  call('_CGAffineTransformConcat',{0:out,1:inverse,8:out})
  assert.equal(call('_CGAffineTransformIsIdentity',[out]),1)
  const singular=write([1,1,2,2,0,0])
  call('_CGAffineTransformInvert',{0:singular,8:out})
  assert.deepEqual(doubles(out),[1,0,0,1,0,0])
})

test('a mixed quadratic, cubic and straight Bézier path maintains independent CGPath snapshots',t=>{
  const {g,send,call}=fixture(t)
  const path=send(g.object('UIBezierPath'),'bezierPath')
  send(path,'moveToPoint:',[],[2,3])
  send(path,'addQuadCurveToPoint:controlPoint:',[],[4,7,5,1])
  send(path,'addCurveToPoint:controlPoint1:controlPoint2:',[],[9,11,8,2,6,10])
  send(path,'addLineToPoint:',[],[8,3])
  send(path,'closePath')
  const frozen=send(path,'CGPath')
  const expected=[['M',2,3],['Q',5,1,4,7],['C',8,2,6,10,9,11],['L',8,3],['Z']]
  assert.deepEqual(g.property(frozen).segments,expected)
  const copy=call('_CGPathCreateMutableCopy',[frozen])
  call('_CGPathAddArc',[copy,0,0],[0,0,8,0,Math.PI])
  assert.equal(g.property(copy).segments.length,8)
  assert.deepEqual(g.property(frozen).segments,expected)
  assert.equal(call('_CGPathIsEmpty',[copy]),0)
})

test('a rectangular Bézier path can be extended, frozen and appended to itself',t=>{
  const {g,send}=fixture(t)
  const path=send(g.object('UIBezierPath'),'bezierPathWithRect:',[],[1,2,3,4])
  send(path,'moveToPoint:',[],[10,20])
  send(path,'addLineToPoint:',[],[11,21])
  send(path,'addQuadCurveToPoint:controlPoint:',[],[13,25,15,23])
  const frozen=send(path,'CGPath')
  const first=[['M',1,2],['L',4,2],['L',4,6],['L',1,6],['Z'],['M',10,20],['L',11,21],['Q',15,23,13,25]]
  send(path,'appendPath:',[path])
  assert.deepEqual(g.property(frozen).segments,first)
  assert.deepEqual(g.property(send(path,'CGPath')).segments,[...first,...first])
})

test('PDF clips precede the drawing matrix and paths preserve cubic, quadratic and even-odd paint',()=>{
  const path={
    extended:true,ctm:[1,0,0,1,2,3],clipRects:[[1,2,7,8]],
    clipPaths:[{polygons:[{points:[[0,0],[9,0],[9,9]]}],fillRule:'evenodd'}],
    segments:[['M',1,2],['Q',4,2,4,5],['C',7,8,8,9,6,9],['L',9,9],['Z']],
    fillRule:'evenodd',fillColor:[255,0,0,1],stroke:1,strokeColor:[0,0,255,1],
  }
  const doc=new TextDecoder().decode(renderPDF({width:10,height:10},[[path],[{...path,stroke:0}]]))
  const streams=[...doc.matchAll(/\/Length (\d+) >>\nstream\n([\s\S]*?)endstream/g)]
  assert.equal(streams.length,2)
  for(const [,length,stream] of streams) {
    assert.equal(stream.length,Number(length))
    assert.ok(stream.includes('1 2 7 8 re\nW n\n0 0 m\n9 0 l\n9 9 l\nh\nW* n\n1 0 0 1 2 3 cm'))
    assert.ok(stream.includes('1 2 m\n3 2 4 3 4 5 c\n7 8 8 9 6 9 c\n9 9 l\nh\n'))
  }
  assert.ok(streams[0][2].includes('0.0000 0.0000 1.0000 RG\n1 w\n'))
  assert.ok(streams[0][2].includes('B*\nQ\n'))
  assert.ok(streams[1][2].includes('f*\nQ\n'))
  assert.throws(()=>renderPDF({width:1,height:1},[[{...path,segments:Array(65537)}]]),/command limit/)
})

test('an image renderer copies its format and gradients honor an explicit outer CGContext',t=>{
  const {g,send,call}=fixture(t)
  const format=send(g.object('UIGraphicsImageRendererFormat'),'defaultFormat')
  send(format,'setScale:',[],[2.5])
  send(format,'setOpaque:',[1])
  const renderer=send(g.object('UIGraphicsImageRenderer'),'initWithSize:format:',[format],[8,8])
  send(format,'setOpaque:',[0])
  assert.deepEqual(g.property(send(renderer,'format')),{scale:2.5,opaque:true})
  call('_UIGraphicsBeginImageContext',[],[2,1])
  const outer=call('_UIGraphicsGetCurrentContext')
  call('_UIGraphicsBeginImageContext',[],[1,1])
  const colors=g.object('NSArray',['#000000','#ffffff'])
  const linear=call('_CGGradientCreateWithColors',[0,colors,0])
  call('_CGContextDrawLinearGradient',[outer,linear,0],[0,0,2,0])
  assert.equal(g.graphics.ops,0)
  assert.equal(g.property(outer).ops,1)
  call('_UIGraphicsEndImageContext')
  const result=decode(g.property(call('_UIGraphicsGetImageFromCurrentImageContext')).png)
  assert.deepEqual([...result.data],[64,64,64,255,191,191,191,255])
  call('_UIGraphicsEndImageContext')
})

test('nested UIGraphics contexts isolate color state and preserve a transformed clip after CTM changes',t=>{
  const {g,call}=fixture(t)
  call('_UIGraphicsBeginImageContext',[],[8,6])
  const outer=call('_UIGraphicsGetCurrentContext')
  call('_CGContextSaveGState',[outer])
  call('_CGContextTranslateCTM',[outer],[6,1])
  call('_CGContextRotateCTM',[outer],[Math.PI/2])
  call('_CGContextClipToRect',[outer],[0,0,4,3])
  call('_CGContextRotateCTM',[outer],[-Math.PI/2])
  call('_CGContextTranslateCTM',[outer],[-6,-1])
  call('_CGContextSetRGBFillColor',[outer],[0,1,0,.5])
  call('_UIGraphicsBeginImageContext',[],[2,1])
  const inner=call('_UIGraphicsGetCurrentContext')
  call('_CGContextSetGrayFillColor',[inner],[.25,1])
  call('_CGContextFillRect',[inner],[0,0,2,1])
  const png=()=>decode(g.property(call('_UIGraphicsGetImageFromCurrentImageContext')).png)
  assert.deepEqual(pixel(png(),0,0),[64,64,64,255])
  call('_UIGraphicsEndImageContext')
  assert.equal(call('_UIGraphicsGetCurrentContext'),outer)
  call('_CGContextFillRect',[outer],[0,0,8,6])
  call('_CGContextRestoreGState',[outer])
  call('_CGContextClearRect',[outer],[4,2,1,2])
  const result=png()
  for(let y=0;y<6;y++)for(let x=0;x<8;x++) {
    const inside=x>=3 && x<6 && y>=1 && y<5 && !(x===4 && (y===2||y===3))
    assert.deepEqual(pixel(result,x,y),inside?[0,255,0,128]:[0,0,0,0])
  }
  call('_UIGraphicsEndImageContext')
  assert.equal(g.graphics,undefined)
})

test('even-odd intersections, repeated translucent strokes and separable shadows composite once per sample',()=>{
  const rect=(x,y,w,h)=>[['M',x,y],['L',x+w,y],['L',x+w,y+h],['L',x,y+h],['Z']]
  const outer=rect(1,1,7,7),inner=rect(3,3,3,3)
  const result=image(10,10,[
    {segments:[...outer,...inner],fillRule:'evenodd',fillColor:[100,0,0,1]},
    {segments:[['M',0,4.5],['L',10,4.5],['L',0,4.5]],stroke:1,strokeColor:[0,0,255,.5]},
  ])
  assert.deepEqual(pixel(result,0,0),[0,0,0,0])
  assert.deepEqual(pixel(result,1,4),[50,0,128,255])
  assert.deepEqual(pixel(result,4,4),[0,0,255,128])
  assert.deepEqual(pixel(result,4,3),[0,0,0,0])
  const shadow=image(7,7,[{
    segments:rect(1,1,1,1),fillColor:[255,0,0,1],
    shadow:{offsetX:3,offsetY:3,blur:2,color:[10,20,30,1]},
  }])
  for(let y=3;y<6;y++)for(let x=3;x<6;x++)assert.deepEqual(pixel(shadow,x,y),[10,20,30,28])
  assert.deepEqual(pixel(shadow,2,3),[0,0,0,0])
})

test('a source larger than one Oil staging chunk can be inverted and scaled through a clipping path',()=>{
  const w=2048,h=2048
  const rgba=new Uint8Array(w*h*4)
  for(let y=0;y<2;y++)for(let x=0;x<2;x++){
    const index=(512+y*1024)*w+512+x*1024
    rgba.set([x*128,y*90,200,255],index*4)
  }
  const result=image(2,2,[{
    drawImage:{width:w,height:h,rgba},rect:[0,0,2,2],ctm:[-1,0,0,-1,2,2],
    clipPaths:[{polygons:[{points:[[0,0],[2,0],[2,2],[1,2],[1,1],[0,1]]}]}],
  }])
  assert.deepEqual(pixel(result,0,0),[128,90,200,255])
  assert.deepEqual(pixel(result,0,1),[0,0,0,0])
  assert.deepEqual(pixel(result,1,0),[0,90,200,255])
  assert.deepEqual(pixel(result,1,1),[0,0,200,255])
})

test('gradient components and uneven radial stops preserve the first and last colors',t=>{
  const {g,call,write}=fixture(t)
  const data=write([1,0,0,1,0,1,0,.5,0,0,1,1])
  const locations=write([0,.25,1])
  const gradient=g.property(call('_CGGradientCreateWithColorComponents',[0,data,locations,3]))
  const result=image(7,1,[{gradient,radial:[.5,.5,0,.5,.5,4]}])
  assert.deepEqual(pixel(result,0,0),[255,0,0,255])
  assert.deepEqual(pixel(result,1,0),[0,255,0,128])
  assert.deepEqual(pixel(result,2,0),[0,170,85,170])
  assert.deepEqual(pixel(result,6,0),[0,0,255,255])
})

test('mixed software pages composite Canvas glyphs under the saved clip in bounded strips',t=>{
  const prior=Object.getOwnPropertyDescriptor(globalThis,'OffscreenCanvas')
  t.after(()=>{
    if(prior)Object.defineProperty(globalThis,'OffscreenCanvas',prior)
    else delete globalThis.OffscreenCanvas
  })
  const reads=[],lines=[],matrices=[]
  globalThis.OffscreenCanvas=class {
    getContext(){return this}
    resetTransform(){}
    clearRect(){}
    scale(){}
    translate(){}
    transform(...m){matrices.push(m)}
    fillText(s,x,y){lines.push([s,x,y])}
    getImageData(x,y,w,h) {
      reads.push([x,y,w,h])
      const data=new Uint8ClampedArray(w*h*4)
      for(let i=0;i<data.length;i+=4)data.set([255,0,0,128],i)
      return {data}
    }
  }
  const ctm=[1,0,0,1,.25,.5]
  const text={
    text:'字\nA',x:1,y:1,size:10,color:[255,0,0,.5],ctm,alpha:.5,clipRects:[[1,0,3,257]],
    clipPaths:[{polygons:[{points:[[0,0],[3,0],[3,257],[0,257]]}]}],
  }
  const result=image(4,257,[{rect:[0,0,4,257],color:[0,0,255,1]},text,{clearRect:[2,1,1,1]}])
  assert.deepEqual(matrices,[ctm])
  assert.deepEqual(lines,[['字',1,1],['A',1,13]])
  assert.deepEqual(reads,[[1,0,3,256],[1,256,3,1]])
  assert.deepEqual(pixel(result,0,0),[0,0,255,255])
  assert.deepEqual(pixel(result,1,0),[64,0,191,255])
  assert.deepEqual(pixel(result,2,1),[0,0,0,0])
  assert.deepEqual(pixel(result,2,256),[64,0,191,255])
  assert.deepEqual(pixel(result,3,256),[0,0,255,255])
  assert.throws(()=>image(4,4,[{...text,text:'x'.repeat(65537)}]),/command limit/)
})
