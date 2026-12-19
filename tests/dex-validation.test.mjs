import { test } from 'node:test'
import assert from 'node:assert/strict'
import makeDex from '../runtime/wasm/dex.mjs'
import { runtime } from './dex-helpers.mjs'

// A tiny in-memory DEX builder lets the parser and instruction tests run
// without a downloaded SDK. No fixture offsets depend on a D8 release.
// Signature and checksum bytes stay zero, neither is used for execution.
function fixture(label = 'Original text') {
  const bytes = new Uint8Array(2048 + label.length)
  const data = new DataView(bytes.buffer)
  let pos = 112
  const put = (at,n)=>data.setUint32(at,n,true)
  const u32 = n=>{put(pos,n);pos+=4}
  const u16 = n=>{data.setUint16(pos,n,true);pos+=2}
  const leb = n=>{do {bytes[pos++]=(n&127)|(n>=128?128:0);n>>>=7} while(n)}
  const align = ()=>{pos=(pos+3)&~3}
  const sections = [[0,1,0]]
  const ids = (kind,header,n)=>{
    sections.push([kind,n,pos])
    put(header,n)
    put(header+4,pos)
    return pos
  }
  bytes.set([100,101,120,10,48,51,53,0])
  put(36,112)
  put(40,0x12345678)
  const strings = ['<init>','Landroid/app/Activity;','Landroid/content/Context;','Landroid/os/Bundle;',
    'Landroid/view/View;','Landroid/widget/TextView;','Ljava/lang/CharSequence;','Ltest/Probe;',
    label,'V','VL','onCreate','setContentView','setText']
  const stringsAt = ids(1,56,strings.length)
  pos += strings.length*4
  ids(2,64,8)
  for (const name of [1,2,3,4,5,6,7,9]) u32(name)
  const protos = ids(3,72,5)
  for (let i=0;i<5;i++) {u32(i?10:9);u32(7);u32(0)}
  ids(5,88,6)
  for (const [type,proto,name] of [[0,0,0],[4,1,0],[4,4,13],[6,0,0],[6,2,11],[6,3,12]]) {
    u16(type);u16(proto);u32(name)
  }
  const def = ids(6,96,1)
  for (const n of [6,1,0,0,0xffffffff,0,0,0]) u32(n)
  const start = pos
  put(108,start)
  sections.push([0x1001,4,pos])
  for (const [i,type] of [1,2,3,5].entries()) {
    put(protos+12*(i+1)+8,pos)
    u32(1);u16(type);align()
  }
  function code(regs,args,out,units) {
    const at=pos
    u16(regs);u16(args);u16(out);u16(0);u32(0);u32(units.length)
    units.forEach(u16)
    align()
    return at
  }
  sections.push([0x2001,2,pos])
  const ctor=code(1,1,1,[0x1070,0,0,0x000e])
  const create=code(3,2,2,[
    0x0022,4,                // new-instance v0, TextView
    0x2070,1,0x10,           // invoke-direct {v0,v1}, TextView.<init>
    0x021a,8,                // const-string v2
    0x206e,2,0x20,           // invoke-virtual {v0,v2}, TextView.setText
    0x206e,5,0x01,0x000e,    // this.setContentView(v0), return-void
  ])
  const classData = pos
  sections.push([0x2000,1,pos])
  put(def+24,pos)
  ;[0,0,1,1,3,0x10001,ctor,4,4,create].forEach(leb)
  sections.push([0x2002,strings.length,pos])
  const offsets=[]
  for (const [i,s] of strings.entries()) {
    offsets.push(pos)
    put(stringsAt+i*4,pos)
    leb(s.length)
    bytes.set(new TextEncoder().encode(s),pos)
    pos+=s.length+1
  }
  align()
  sections.push([0x1000,1,pos])
  put(52,pos)
  u32(sections.length)
  for (const [kind,count,offset] of sections) {u32(kind);u32(count);u32(offset)}
  put(32,pos)
  put(104,pos-start)
  return {dex:bytes.subarray(0,pos),data,ctor,create,pc:create+16,stringsAt,offsets,classData}
}

const run = dex=>runtime(dex,'test.Probe')

test('generated DEX module imports only approved display, runtime and app-scoped services',()=>{
  const requested = []
  const vm = makeDex(new Proxy({}, {get(_target,key){requested.push(key);return ()=>0}}))
  assert.deepEqual(requested.sort(),[
    'accessibility_node','bitmap_resource','cancel_https','cancel_notification','canvas_op','double_extra','draw_box','draw_control','draw_text','failure','float_extra','font_metric','font_resource',
    'https_url','issuer_bytes','measure_paint','measure_text','monotonic_ms','prompt_permission','publish_notification','random_word','raster_io','refresh_rate','request_https',
    'resource_component','resource_id','resource_text','resource_value','resource_xml','save_preferences','segment_units','select_resources','unicode_property','unicode_transform','unsupported','view_feedback','wall_time_ms','webkit_cookie',
  ])
  assert.equal(vm.bytes.length,128*1024*1024)
  assert.ok(vm.image_start()+vm.image_limit()+8 <= vm.bytes.length)
  assert.throws(()=>run(new Uint8Array(vm.image_limit()+1)),/16 MiB/)
})

test('an independent programmatic TextView runs from the encoded launcher, prototype and string tables',()=>{
  const {dex,offsets} = fixture()
  assert.deepEqual(run(dex).draw(),['Original text'])
  dex.set(new TextEncoder().encode('Modified text'),offsets[8]+1)
  assert.deepEqual(run(dex).draw(),['Modified text'])
})

test('DEX rejects out-of-range table and data offsets, lengths, modified UTF-8 and malformed variable integers',()=>{
  const bad = (edit,expected)=>{
    const input=fixture()
    edit(input)
    assert.throws(()=>run(input.dex),expected)
  }
  bad(({data})=>data.setUint32(60,0xfffffffc,true),/table offset/)
  bad(({data})=>data.setUint32(88,0xffffffff,true),/table size/)
  bad(({data,stringsAt})=>data.setUint32(stringsAt,0xffffffff,true),/offset/)
  bad(({data,create})=>data.setUint32(create+12,0xffffffff,true),/offset|truncated/)
  bad(({dex,offsets})=>{dex[offsets[8]+1]=0xff},/modified UTF-8/)
  bad(({dex,offsets})=>{dex[offsets[3]+1]=91},/descriptor/)
  bad(({dex,classData})=>dex.fill(255,classData,classData+5),/ULEB128/)
  bad(({dex})=>{dex[6]=54},/version/)
  assert.throws(()=>run(fixture().dex.slice(0,-1)),/header/)
  assert.throws(()=>run(new Uint8Array(3)),/invalid or oversized/i)
})

test('DEX rejects bad instructions, operands, forged references and branches into data',()=>{
  const bad = (units,expected)=>{
    const {dex,data,pc}=fixture()
    units.forEach((unit,i)=>data.setUint16(pc+i*2,unit,true))
    assert.throws(()=>run(dex),expected)
  }
  bad([0x00ff],/Unsupported DEX opcode.*0xff/)
  bad([0x0322],/Invalid DEX register/)
  bad([0x0022,0xffff],/Invalid DEX type index/)
  bad([0x0228,0x0013,1,0x000e,0],/boundary/)
  bad([0xff28,0],/outside method/)
  bad([0x000c,0],/move-result/)
  bad([0x0100,0xffff],/payload/)
  bad([0x022b,0,0,0x000e,0],/payload reference/)
  bad([0x022b,4,0,0x000e,0x0200,0,0],/payload reference/)
  bad([0x0028,0],/instruction limit/)
  bad([0x1012,0],/reference|receiver/)
  bad([0x0207,0],/Uninitialized DEX register/)
  bad([0x0022,4,0x2070,0xffff,0x0010],/Invalid DEX method index/)
  const {dex,data,create}=fixture()
  data.setUint16(create,0xffff,true)
  assert.throws(()=>run(dex),/oversized DEX frame/)
})

test('DEX accepts large UTF-16 constants through 65535 units and rejects longer strings',()=>{
  for (const length of [24772,65535]) {
    const value = 'Q'.repeat(length)
    assert.deepEqual(run(fixture(value).dex).draw(),[value])
  }
  assert.throws(()=>run(fixture('Q'.repeat(65536)).dex),/string heap limit/)
})
