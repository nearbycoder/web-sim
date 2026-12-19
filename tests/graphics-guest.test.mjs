import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {decode} from 'fast-png'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import {loadOil} from '../runtime/ios/oil.mjs'
import {Views} from '../runtime/ios/views.mjs'
import {arm64Fixture} from './arm64-fixture.mjs'

const uc=await MUnicorn(),oil=await loadOil(await readFile('public/ios.wasm'))

// Exercise the actual message dispatcher, CPU register bridge and guest
// objects. Only the bodies of the synchronous drawing blocks are fixtures.
function fixture(t) {
  const guest=new Views(uc,arm64Fixture(words=>words(0x200,0xd65f03c0)),{oil})
  t.after(()=>guest.close())
  const call=guest.call.bind(guest),blocks=new Map()
  guest.call=(address,regs)=>{
    const block=blocks.get(address)
    if(!block)return call(address,regs)
    assert.equal(regs[0],address)
    assert.equal(regs[21],0)
    block(regs[1])
    return [0n]
  }
  function actions(fn) {
    const p=guest.alloc(24)
    guest.put(p+16,p)
    blocks.set(p,fn)
    return p
  }
  function send(obj,selector,scalars=[],arg=0) {
    scalars.forEach((v,i)=>guest.double(i,v))
    return Number(guest.call(guest.symbol('_objc_msgSend'),[obj,guest.cstring(selector),arg])[0])
  }
  const value=obj=>guest.objects.get(obj)?.value
  return {guest,actions,send,value}
}

test('nested UIKit actions isolate commands, preserve named UIColor traits and return usable UIImage data',t=>{
  const {guest,actions,send,value}=fixture(t)
  const format=guest.object('UIGraphicsImageRendererFormat')
  send(format,'setScale:',[2])
  const renderer=send(guest.object('UIGraphicsImageRenderer'),'initWithBounds:format:',[-1,2,3,1],format)
  assert.equal(send(renderer,'CGContext'),renderer)
  const label=send(guest.object('UIColor'),'labelColor')
  const red=send(guest.object('UIColor'),'redColor')
  assert.equal(value(label),'#000000')
  let png
  const image=send(renderer,'imageWithActions:',[],actions(ctx=>{
    assert.equal(send(ctx,'CGContext'),ctx)
    send(red,'setFill')
    send(ctx,'fillRect:',[-1,2,1,1])
    const parent=guest.graphics
    guest.options.dark=true
    assert.equal(value(label),'#ffffff')
    png=send(renderer,'PNGDataWithActions:',[],actions(inner=>{
      assert.notEqual(ctx,inner)
      send(label,'setFill')
      send(inner,'fillRect:',[-1,2,3,1])
    }))
    assert.equal(guest.graphics,parent)
    send(ctx,'fillRect:',[1,2,1,1])
  }))
  assert.equal(guest.graphics,undefined)
  assert.equal(guest.objName(image),'UIImage')
  assert.equal(guest.objName(png),'NSData')
  assert.deepEqual([value(image).width,value(image).height],[3,1])
  const {width,height,data}=decode(value(image).png)
  assert.deepEqual([width,height],[6,2])
  const row=[255,0,0,255,255,0,0,255,0,0,0,0,0,0,0,0,255,0,0,255,255,0,0,255]
  assert.deepEqual([...data],[...row,...row])
  assert.ok(decode(value(png)).data.every(v=>v===255))
  const target=guest.object('UIImage')
  assert.equal(send(target,'initWithData:',[],png),target)
  assert.deepEqual([value(target).width,value(target).height],[6,2])
  assert.equal(send(target,'initWithData:',[],guest.object('NSData',new Uint8Array(2))),0)
  assert.equal(send(target,'initWithCGImage:',[],guest.object('CGImage',value(image))),target)
  assert.equal(value(target),value(image))
  send(format,'setScale:',[3])
  const fractional=send(guest.object('UIGraphicsImageRenderer'),'initWithSize:format:',[200/3,2/3],format)
  const precise=value(send(fractional,'imageWithActions:',[],actions(()=>{})))
  assert.equal(precise.width,200/3)
  const decoded=decode(precise.png)
  assert.deepEqual([decoded.width,decoded.height],[200,2])
})

test('PDF actions snapshot paths, track independent stroke and fill colors, and shape attributed text',t=>{
  const {guest,send,actions,value}=fixture(t)
  const renderer=send(guest.object('UIGraphicsPDFRenderer'),'initWithSize:',[240,320])
  const path=send(guest.object('UIBezierPath'),'init')
  const green=send(guest.object('UIColor'),'greenColor')
  const font=guest.object('NSDictionary',{NSFontAttributeName:{size:10},NSForegroundColorAttributeName:'#0000ff'})
  const result=send(renderer,'PDFDataWithActions:',[],actions(ctx=>{
    send(ctx,'beginPage')
    send(green,'setStroke')
    send(path,'moveToPoint:',[5,10])
    send(path,'addLineToPoint:',[15,20])
    send(path,'stroke')
    send(path,'setLineWidth:',[2.5])
    send(path,'addLineToPoint:',[25,30])
    send(path,'stroke')
    const box=send(guest.object('UIBezierPath'),'bezierPathWithRoundedRect:cornerRadius:',[1,2,3,4,-2])
    assert.equal(value(box).radius,0)
    send(box,'fill')
    send(ctx,'beginPage')
    send(guest.object('NSString','first second third'),'drawInRect:withAttributes:',[4,5,32,24],font)
    send(guest.object('NSString','tail'),'drawAtPoint:withAttributes:',[1,2])
  }))
  assert.equal(guest.objName(result),'NSData')
  const pdf=new TextDecoder().decode(value(result))
  assert.ok(pdf.includes('/Count 2'))
  assert.ok(pdf.includes('0.0000 1.0000 0.0000 RG\n5 10 m\n15 20 l\n1 w S'))
  assert.ok(pdf.includes('5 10 m\n15 20 l\n25 30 l\n2.5 w S'))
  assert.ok(pdf.includes('0.0000 0.0000 0.0000 rg\n1 2 3 4 re\nf'))
  assert.ok(pdf.includes('0.0000 0.0000 1.0000 rg\nBT /F1 10 Tf 1 0 0 -1 4 15 Tm (first)'))
  assert.ok(pdf.includes('4 27 Tm (second)'))
  assert.ok(!pdf.includes('(third)'))
  assert.ok(pdf.includes('/F1 12 Tf 1 0 0 -1 1 14 Tm (tail)'))
})

test('Core Graphics validates guest stop doubles before interpolation and supports default locations',t=>{
  const {guest,actions,send,value}=fixture(t)
  const make=guest.symbol('_CGGradientCreateWithColors'),draw=guest.symbol('_CGContextDrawLinearGradient')
  const stops=guest.alloc(24)
  function create(locations,colors=['#000000','#ff0000','#ffffff']) {
    if(locations)guest.write(stops,new Uint8Array(new Float64Array(locations).buffer))
    return Number(guest.call(make,[0,guest.object('NSArray',colors),locations?stops:0])[0])
  }
  assert.equal(create(null,['#000000']),0)
  assert.equal(create(null,Array(65).fill('#ffffff')),0)
  for(const locations of [[-1e-12,0,1],[0,NaN,1],[0,.5,Infinity],[0,1,1+1e-12],[0,.5,.5-1e-12]]) {
    assert.equal(create(locations),0)
  }
  const supplied=create([-0,.25,1])
  assert.deepEqual(value(supplied).map(stop=>stop.offset),[0,.25,1])
  const gradient=create(null)
  assert.deepEqual(value(gradient).map(stop=>stop.offset),[0,.5,1])
  const renderer=send(guest.object('UIGraphicsImageRenderer'),'initWithSize:',[2,1])
  const result=send(renderer,'PNGDataWithActions:',[],actions(ctx=>{
    const line=[0,0,2,0]
    line.forEach((v,i)=>guest.double(i,v))
    guest.call(draw,[ctx,gradient,0])
  }))
  assert.deepEqual([...decode(value(result)).data],[128,0,0,255,255,128,128,255])
})

test('a rejected action restores the outer context and drawing limits precede host allocation',t=>{
  const {guest,actions,send,value}=fixture(t)
  const invalid=send(guest.object('UIGraphicsImageRenderer'),'initWithSize:',[4000,4000])
  const block=actions(()=>assert.fail('oversized renderer entered its actions'))
  assert.throws(()=>send(invalid,'imageWithActions:',[],block),/image size limit/)
  const renderer=send(guest.object('UIGraphicsPDFRenderer'),'initWithSize:',[100,100])
  const outer={pages:[],ops:0}
  guest.graphics=outer
  const run=fn=>send(renderer,'PDFDataWithActions:',[],actions(fn))
  assert.throws(()=>run(ctx=>send(ctx,'fillRect:',[0,0,1,NaN])),/Invalid UIKit drawing coordinate/)
  assert.equal(guest.graphics,outer)
  assert.throws(()=>run(ctx=>{for(let i=0;i<65;i++)send(ctx,'beginPage')}),/page limit/)
  assert.equal(guest.graphics,outer)
  assert.throws(()=>run(()=>send(guest.object('NSString','a'.repeat(65537)),'drawAtPoint:withAttributes:',[0,0])),/command limit/)
  assert.equal(guest.graphics,outer)
  const result=run(()=>{})
  assert.ok(new TextDecoder().decode(value(result)).includes('/Count 1'))
  assert.equal(guest.graphics,outer)
})
