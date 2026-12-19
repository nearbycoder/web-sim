import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import {loadOil} from '../runtime/ios/oil.mjs'
import {Views} from '../runtime/ios/views.mjs'
import {arm64Fixture} from './arm64-fixture.mjs'

const uc=await MUnicorn(),oil=await loadOil(await readFile('public/ios.wasm'))
function fixture(t) {
  const g=new Views(uc,arm64Fixture(words=>words(0x200,0xd65f03c0)),{oil})
  t.after(()=>g.close())
  const send=(obj,s,...args)=>Number(g.call(g.symbol('_objc_msgSend'),[obj,g.cstring(s),...args])[0])
  const value=p=>g.objects.get(p)?.value
  return {g,send,value}
}

test('UIColor returns exact CGFloat components, tolerates null outputs and preserves the source color',t=>{
  const {g,send,value}=fixture(t)
  const obj=g.object('UIColor','#bB4Ad7'),out=g.alloc(32)
  const read='getRed:green:blue:alpha:'
  assert.equal(send(g.object('UIColor'),read,out),0)
  assert.equal(send(obj,read,0,0,0,0),1)
  for(const alpha of [0,.375,1/3,Number.MIN_VALUE,1e-10,1,1.5,-.375]) {
    const expected=Math.max(0,Math.min(1,alpha))
    g.double(0,alpha)
    const result=send(obj,'colorWithAlphaComponent:')
    assert.equal(value(result),'rgba(187,74,215,'+expected+')')
    assert.equal(value(send(result,'CGColor')),value(result))
    g.put(out,0,0xdeadbeefn,0,0)
    assert.equal(send(result,read,out,0,out+16,out+24),1)
    assert.equal(g.view(out,8).getFloat64(0,true),187/255)
    assert.equal(g.word(out+8),0xdeadbeefn)
    assert.equal(g.view(out+16,8).getFloat64(0,true),215/255)
    assert.equal(g.view(out+24,8).getFloat64(0,true),expected)
    assert.equal(value(obj),'#bB4Ad7')
  }
})

test('a nested named color lookup keeps the original guest and CGColor captures the current style',t=>{
  const a=fixture(t),b=fixture(t)
  const one=a.g.object('UIColor'),two=b.g.object('UIColor')
  const shared=a.g.sharedObject.bind(a.g)
  b.g.options.dark=true
  let other
  a.g.sharedObject=(name,value)=>{
    if(name==='UIColor.systemBlueColor')other=b.send(two,'systemBlueColor')
    return shared(name,value)
  }
  const color=a.send(one,'systemBlueColor')
  const snapshot=a.send(color,'CGColor')
  assert.equal(a.send(one,'systemBlueColor'),color)
  assert.equal(a.value(color),'#007aff')
  assert.equal(b.value(other),'#0a84ff')
  a.g.options.dark=true
  b.g.options.dark=false
  assert.equal(a.value(color),'#0a84ff')
  assert.equal(b.value(other),'#007aff')
  assert.equal(a.value(snapshot),'#007aff')
  assert.equal(a.send(a.g.object('UITraitCollection'),'userInterfaceStyle'),2)
  assert.equal(b.send(b.g.object('UITraitCollection'),'userInterfaceStyle'),1)
})

test('a gradient and a drawing context use identical channel and alpha decoding',t=>{
  const {g,send,value}=fixture(t)
  const colors=['#c6C6C8','rgba(8, 127, 230, 1e-7)','transparent','#FAgE00']
  const source=g.object('NSArray',colors)
  const gradient=Number(g.call(g.symbol('_CGGradientCreateWithColors'),[0,source,0])[0])
  const expected=[[198,198,200,1],[8,127,230,1e-7],[0,0,0,0],[0,0,0,1]]
  assert.deepEqual(value(gradient).map(stop=>stop.color),expected)
  g.graphics={pages:[],ops:0}
  for(const [i,css] of colors.entries()) {
    const ref=g.object('UIColor',css)
    send(ref,'setFill')
    send(ref,'setStroke')
    assert.deepEqual(g.graphics.fill,expected[i])
    assert.deepEqual(g.graphics.stroke,expected[i])
  }
})

test('Oil charges UTF-16 units and path vertices before appending a drawing command',t=>{
  const {g,send}=fixture(t)
  const ctx=g.graphics={pages:[],ops:65532,fill:[0,0,0,1],stroke:[0,0,0,1]}
  const path=g.object('UIBezierPath',{points:[[true,0,0],[false,1,1]]})
  send(path,'stroke')
  assert.equal(ctx.ops,65534)
  send(g.object('NSString','📄'),'drawAtPoint:withAttributes:')
  assert.equal(ctx.ops,65536)
  assert.throws(()=>send(path,'fill'),/UIGraphics command limit reached/)
  assert.equal(ctx.ops,65536)
  assert.equal(ctx.pages[0].length,2)
})

test('UIKit formatting reads signed minima, unsigned maxima and object references from ARM64 varargs',t=>{
  const {g,send,value}=fixture(t)
  g.uiKit={classes:new Map(),named:new Map()}
  const format=g.object('NSString','%@ %d %i %u %lld %llu %zd %zu %% %@')
  const obj=g.object('NSString','✓')
  g.put(g.x('SP'),obj,0xfeedface80000000n,0x00000000ffffffffn,0xffffffffffffffffn,
    0x8000000000000000n,0xffffffffffffffffn,0x8000000000000000n,0xffffffffffffffffn,0)
  const result=send(g.object('NSString'),'stringWithFormat:',format)
  assert.equal(value(result),'✓ -2147483648 -1 4294967295 -9223372036854775808 18446744073709551615 -9223372036854775808 18446744073709551615 % (null)')
})

test('a class import that first fell through to Foundation can subsequently resolve in UIKit',t=>{
  const {g}=fixture(t)
  const cls=g.alloc(48),name=g.cstring('GuestController')
  const lookup=()=>Number(g.call(g.symbol('_objc_getClass'),[name])[0])
  assert.notEqual(lookup(),cls)
  g.uiKit={classes:new Map(),named:new Map([['GuestController',cls]])}
  assert.equal(lookup(),cls)
  g.uiKit.named.clear()
  assert.notEqual(lookup(),cls)
})
