import { test } from 'node:test'
import assert from 'node:assert/strict'
import makeDex from '../runtime/wasm/dex.mjs'
import { runtime } from './dex-helpers.mjs'

// A tiny in-memory DEX builder lets the parser and instruction tests run
// without a downloaded SDK. No fixture offsets depend on a D8 release.
// Signature and checksum bytes stay zero, neither is used for execution.
function fixture(label = 'Original text', helpers = [], helperRegisters = 1) {
  const bytes = new Uint8Array(2048 + label.length + helpers.reduce((n,body)=>n+body.length*2+96,0))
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
    label,'V','VL','onBackPressed','onCreate','setContentView','setText',...helpers.map((_,i)=>'z'+String(i).padStart(2,'0'))]
  const stringsAt = ids(1,56,strings.length)
  pos += strings.length*4
  ids(2,64,8)
  for (const name of [1,2,3,4,5,6,7,9]) u32(name)
  const protos = ids(3,72,5)
  for (let i=0;i<5;i++) {u32(i?10:9);u32(7);u32(0)}
  ids(5,88,7+helpers.length)
  for (const [type,proto,name] of [[0,0,0],[4,1,0],[4,4,14],[6,0,0],[6,0,11],[6,2,12],[6,3,13]]) {
    u16(type);u16(proto);u32(name)
  }
  helpers.forEach((_,i)=>{u16(6);u16(0);u32(15+i)})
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
  sections.push([0x2001,3+helpers.length,pos])
  const ctor=code(1,1,1,[0x1070,0,0,0x000e])
  const create=code(3,2,2,[
    0x0022,4,                // new-instance v0, TextView
    0x2070,1,0x10,           // invoke-direct {v0,v1}, TextView.<init>
    0x021a,8,                // const-string v2
    0x206e,2,0x20,           // invoke-virtual {v0,v2}, TextView.setText
    0x206e,6,0x01,0x000e,    // this.setContentView(v0), return-void
  ])
  const back=code(1,1,0,[...helpers.flatMap((_,i)=>[0x0071,7+i,0]),0x000e])
  const statics=helpers.map(body=>code(helperRegisters,0,0,body))
  const classData = pos
  sections.push([0x2000,1,pos])
  put(def+24,pos)
  ;[0,0,1+statics.length,2,3,0x10001,ctor].forEach(leb)
  statics.forEach((address,i)=>[i===0?4:1,9,address].forEach(leb))
  ;[4,1,back,1,4,create].forEach(leb)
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
    'accessibility_node','asset_file','asset_list','bitmap_resource','cache_read','cache_resize','cache_write','cancel_https','cancel_notification','canvas_op','class_resource','decode_raster','dex_page','double_extra','draw_box','draw_control','draw_text','failure','float_extra','font_metric','font_resource',
    'host_clipboard_changed','host_share','https_url','issuer_bytes','keystore_entry','keystore_gcm','keystore_init','measure_paint','measure_text','media_audio','media_vibrate','monotonic_ms','offer_url','picker_read','picker_status','prompt_permission','publish_notification','random_word','raster_io','refresh_rate','request_certificate','request_digest','request_https','request_key',
    'resource_component','resource_id','resource_text','resource_value','resource_xml','restore_file','save_file','save_preferences','segment_units','select_resources',
    'sqlite_bind','sqlite_column','sqlite_control','sqlite_open','sqlite_prepare','tz_offset_ms','unicode_compare','unicode_property','unicode_transform','unsupported','view_feedback','wall_time_ms','webkit_cookie','webview_eval','webview_js_iface','webview_load','ws_close','ws_open','ws_send',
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
  bad([0x00f9],/Unsupported DEX opcode.*0xf9/)
  for (const gap of [62,67,115,121,122,227]) bad([gap],/Unsupported DEX opcode/)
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

// Branch over a real array-data payload. Each verified code item can
// span 65,536 code units without executing a long synthetic workload.
function largeMethod(n=65536) {
  const body=new Uint16Array(n)
  body.set([0x002a,n-1,0,0,0x0300,2,n-9,0])
  body[n-1]=0x000e
  return body
}
function exercise(helpers,registers) {
  const vm=run(fixture(undefined,helpers,registers).dex)
  try {
    vm.guest.back()
    vm.guest.back() // Repeat using cached method marks in both banks.
    assert.deepEqual(vm.draw(),['Original text'])
  } finally { vm.guest.close() }
}
test('DEX dispatch preserves signed and wide values across hot and uncommon instructions',()=>{
  // Each successful comparison skips an illegal move-exception. The
  // negative control also checks that the branch actually ran.
  const words = divisor => [
    0xb012,                   // const/4 v0, -5
    0x0003,1,0,               // move/16 v1, v0
    0x01d8,0x0201,            // add-int/lit8 v1, v1, 2
    0x11d2,7,                 // mul-int/lit16 v1, v1, 7
    0x11d3,divisor,           // div-int/lit16 v1, v1, divisor
    0x1032,3,0x000d,          // if-eq v0, v1
    0x013a,3,0x000d,          // if-ltz v1
    0x0218,1,0,0,0x8000,      // const-wide v2, Long.MIN_VALUE + 1
    0x0006,4,2,               // move-wide/16 v4, v2
    0x0631,0x0402,            // cmp-long v6, v2, v4
    0x0638,3,0x000d,          // if-eqz v6
    0x0281,                   // int-to-long v2, v0
    0x0416,1,                 // const-wide/16 v4, 1
    0x02a3,0x0402,            // shl-long v2, v2, v4
    0x2684,                   // long-to-int v6, v2
    0x0113,0xfff6,            // const/16 v1, -10
    0x1632,3,0x000d,          // if-eq v6, v1
    0x000e,
  ]
  exercise([words(4)],7)
  assert.throws(()=>exercise([words(3)],7),/Invalid DEX move-exception/)
})
test('DEX verifies exactly 2,097,152 code units and refuses the next one',()=>{
  // The constructor, onCreate and onBackPressed occupy 4, 14 and 1 units
  // plus three for each invoke-static. One helper straddles the two banks.
  const helpers=Array(32).fill(largeMethod())
  const last=65536-4-14-1-3*helpers.length
  helpers[31]=largeMethod(last)
  exercise(helpers)
  helpers[31]=largeMethod(last+1)
  assert.throws(()=>exercise(helpers),/DEX code limit exceeded/)
})
test('DEX high-nibble payload and operand marks are independent of low-nibble instructions',()=>{
  const helpers=Array(16).fill(largeMethod())
  // An earlier method has a valid instruction at PC 2 in the low
  // nibble. The same byte's high nibble now describes a switch operand.
  helpers[0]=new Uint16Array(65536)
  helpers[0][2]=0x000e
  const last=[0x0012,0x002b,5,0,0x000e,0,0x0100,1,0,0,3,0]
  helpers.push(last)
  exercise(helpers)
  last[0]=0x0228
  assert.throws(()=>exercise(helpers),/not an instruction boundary/)
})
