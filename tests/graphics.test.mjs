import test from 'node:test'
import assert from 'node:assert/strict'
import {decode} from 'fast-png'
import {renderPDF,renderPNG} from '../runtime/ios/graphics.mjs'

const black=[0,0,0,1],white=[255,255,255,1]
const tiny={x:0,y:0,width:5,height:3}
const pdfText=bytes=>new TextDecoder().decode(bytes)
const image=(bounds,ops)=>decode(renderPNG(bounds,ops))

test('surface dimensions round up after scaling, including adjacent doubles at the image limit',()=>{
  for(const [width,scale,expected] of [[200/3,3,200],[2/3,3,2],[8192/3,3,8192],[2.00000001,1,3],
    [1e-7,1,1],[1.25,1.6,2],[10,.1,1],[13.75,0,14]]) {
    const png=image({...tiny,width,height:1,scale},[])
    assert.equal(png.width,expected)
  }
  assert.throws(()=>image({...tiny,width:8192/3+1e-9,scale:3},[]),/image size limit/)
})

test('scaled clips, odd row widths and unpremultiplied source-over preserve all four channels',()=>{
  const bounds={x:-.5,y:1.25,width:2.25,height:1.125,scale:2}
  const {data,width,height}=image(bounds,[
    {rect:[-4,-3,5.5,5],color:[255,0,0,.5]},
    {rect:[0,1,2,2],color:[0,0,255,.5]},
    {rect:[0,1,3,3],color:[1,2,3,0]},
  ])
  const red=[255,0,0,128],purple=[85,0,170,192],blue=[0,0,255,128]
  const row=[red,purple,purple,purple,blue]
  assert.deepEqual([width,height],[5,3])
  assert.deepEqual([...data],[...row,...row,[0,0,0,0],blue,blue,blue,blue].flat())
  assert.deepEqual([...image(tiny,[{rect:[0,0,5,3],color:white}]).data],Array(60).fill(255))
  assert.deepEqual([...image(tiny,[]).data],Array(60).fill(0))
})

test('software strokes clip at the viewport and skip moves between subpaths',()=>{
  const points=[[true,-1,0],[false,1,0],[true,3,2],[false,5,2]]
  const {data}=image(tiny,[{points,stroke:1,color:[85,120,180,1]}])
  const dot=[85,120,180,255],empty=[0,0,0,0]
  assert.deepEqual([...data],[dot,dot,...Array(11).fill(empty),dot,dot].flat())
  const diagonal=image(tiny,[{points:[[true,0,0],[false,2,2]],stroke:1,color:black}])
  assert.deepEqual([...diagonal.data.filter((_,i)=>i%4===3)],[255,0,0,0,0,0,255,0,0,0,0,0,255,0,0])
})

test('path clipping preserves visible samples, including a reversed line millions of steps long',()=>{
  const points=[[true,1000000,1],[false,-1000000,1]]
  const {data}=image(tiny,[{points,stroke:1,color:white}])
  assert.deepEqual([...data],[...Array(20).fill(0),...Array(20).fill(255),...Array(20).fill(0)])
  const half=[[true,.5,0],[false,1.5,2]]
  const {data:sample}=image(tiny,[{points:half,stroke:1,color:black}])
  assert.equal(sample[(5+1)*4+3],255)
  assert.equal(sample[5*4+3],0)
})

test('command batches preserve ordering and stay disjoint from the largest path payload',()=>{
  const cmds=Array(255).fill({rect:[0,0,5,3],color:black})
  cmds.push({points:Array(8192).fill([true,0,0]),stroke:1,color:white})
  cmds.push({gradient:[{offset:0,color:black},{offset:1,color:white}],line:[0,0,5,0]})
  cmds.push({rect:[2,0,1,1],color:[255,0,0,1]})
  const {data}=image(tiny,cmds)
  assert.deepEqual([...data.slice(0,20)],[26,26,26,255,77,77,77,255,255,0,0,255,179,179,179,255,230,230,230,255])
  const text={text:'ABC',size:12,x:1,y:2,color:black}
  const [body]=verifyPDF(renderPDF(tiny,[[...cmds.slice(0,255),text,{...text,text:'XYZ'}]]),1)
  assert.ok(body.indexOf('(ABC) Tj')>0)
  assert.ok(body.indexOf('(XYZ) Tj')>body.indexOf('(ABC) Tj'))
})

test('linear gradients project pixel centers, interpolate opacity and honor abrupt and degenerate stops',()=>{
  const bounds={x:10,y:1,width:2,height:.5,scale:2}
  const gradient=[{offset:0,color:[0,0,255,.25]},{offset:.5,color:[128,0,127,.75]},{offset:1,color:[255,255,0,1]}]
  const shade=(line,stops=gradient)=>[...image(bounds,[{line,gradient:stops}]).data]
  assert.deepEqual(shade([10,1,12,1]),[32,0,223,96,96,0,159,159,160,64,95,207,223,191,32,239])
  assert.deepEqual(shade([10,1,10,1]),Array(4).fill([0,0,255,64]).flat())
  const abrupt=[{offset:0,color:black},{offset:.5,color:black},{offset:.5,color:white},{offset:1,color:white}]
  assert.deepEqual(shade([12,1,10,1],abrupt),[...Array(8).fill(255),0,0,0,255,0,0,0,255])
  const stops=Array.from({length:64},(_,i)=>({offset:i/63,color:[4*i,0,0,1]}))
  assert.deepEqual(shade([10,1,12,1],stops),[32,0,0,255,95,0,0,255,158,0,0,255,221,0,0,255])
})

function verifyPDF(bytes,pages) {
  const pdf=pdfText(bytes)
  assert.equal(pdf.length,bytes.length)
  assert.match(pdf,/^%PDF-1\.4\n/)
  const xref=Number(pdf.match(/startxref\n(\d+)\n%%EOF\n$/)[1])
  const lines=pdf.slice(xref).split('\n')
  const count=4+pages*2
  assert.deepEqual(lines.slice(0,3),['xref','0 '+count,'0000000000 65535 f '])
  for(let id=1;id<count;id++) {
    const location=lines[id+2]
    assert.match(location,/^\d{10} 00000 n $/)
    assert.ok(pdf.startsWith(id+' 0 obj\n',Number(location.slice(0,10))))
  }
  const streams=[...pdf.matchAll(/<< \/Length (\d+) >>\nstream\n([\s\S]*?)endstream\n/g)]
  assert.equal(streams.length,pages)
  for(const [,size,body] of streams)assert.equal(body.length,Number(size))
  return streams.map(([,size,body])=>body)
}

test('PDF writes bounded Helvetica lines, escaped UTF-16 units and precise vector commands',()=>{
  const bounds={x:-2.25,y:3.125,width:112.75,height:90}
  const text={text:'alpha beta  gamma\r\n\n(é)\\📄',size:10,x:-3.25,y:2.125,width:32,color:[112,20,255,.5]}
  const path={points:[[true,-.125,1.25],[false,80,23.5]],stroke:.75,color:[0,255,0,1]}
  const bytes=renderPDF(bounds,[[text],[path,{rect:[-1,0,12,8],color:black},{...text,height:24}]])
  const [a,b]=verifyPDF(bytes,2)
  assert.match(pdfText(bytes),/\/MediaBox \[0 0 112\.75 90\]/)
  assert.ok(a.startsWith('q\n1 0 0 -1 2.25 93.125 cm\n0.4392 0.0784 1.0000 rg\n'))
  assert.ok(a.includes('BT /F1 10 Tf 1 0 0 -1 -3.25 12.125 Tm (alpha) Tj ET'))
  assert.deepEqual([...a.matchAll(/Tm \((.*)\) Tj/g)].map(m=>m[1]),['alpha','beta','gamma','','\\(?\\)\\\\??'])
  assert.ok(b.includes('0.0000 1.0000 0.0000 RG\n-0.125 1.25 m\n80 23.5 l\n0.75 w S\n'))
  assert.ok(b.includes('-1 0 12 8 re\nf\n'))
  assert.deepEqual([...b.matchAll(/Tm \((.*)\) Tj/g)].map(m=>m[1]),['alpha','beta'])
  renderPNG(tiny,[{rect:[0,0,5,3],color:white}])
  assert.deepEqual(verifyPDF(bytes,2),[a,b])
})

test('PDF accepts the full UTF-16 command budget and all 64 pages without sharing old output',()=>{
  const text={text:'漢'.repeat(65536),size:10,x:0,y:0,color:black}
  const pages=Array.from({length:64},()=>[])
  pages.at(-1).push(text)
  const pdf=renderPDF(tiny,pages)
  const streams=verifyPDF(pdf,64)
  assert.ok(streams.at(-1).includes('?'.repeat(65536)))
  assert.throws(()=>renderPDF(tiny,[[text],[{text:'',color:black}]]),/command limit/)
  assert.throws(()=>renderPDF(tiny,[...pages,[]]),/page limit/)
  assert.ok(verifyPDF(pdf,64).at(-1).includes('?'.repeat(65536)))
})

test('graphics rejects oversized surfaces, excessive path work and overdraw even with reversed rectangles',()=>{
  for(const [width,height,scale] of [[0,1,1],[8193,1,1],[2049,2048,1],[1025,1024,2],[1,1,-2],[Infinity,1,1],[NaN,1,1]]) {
    assert.throws(()=>renderPNG({...tiny,width,height,scale},[]),/image size limit/)
  }
  assert.throws(()=>renderPNG(tiny,[{rect:[0,0,Infinity,1],color:white}]),/Invalid UIKit drawing coordinate/)
  assert.throws(()=>renderPNG(tiny,[{points:Array(8193),stroke:1,color:black}]),/point limit/)
  const points=[[true,-1000000,0],[false,1000000,0]]
  assert.throws(()=>renderPNG({...tiny,scale:9},[{points,stroke:1,color:black}]),/Excessive path length/)
  const large={x:0,y:0,width:2048,height:2048}
  const fill={rect:[0,0,2048,2048],color:[0,0,0,0]}
  const reverse={rect:[2048,0,-2048,2048],color:white}
  assert.throws(()=>renderPNG(large,[reverse,...Array(5).fill(fill)]),/Excessive image overdraw/)
  assert.throws(()=>renderPNG(tiny,[{line:[0,0,1,1],gradient:[{color:black,offset:1},{color:white,offset:0}]}]),/Invalid CGGradient/)
  assert.deepEqual([...image(tiny,[]).data],Array(60).fill(0))
})

test('OffscreenCanvas receives transformed path, gradient, measured lines and clipped height from Oil',t=>{
  const original=Object.getOwnPropertyDescriptor(globalThis,'OffscreenCanvas')
  t.after(()=>{if(original)Object.defineProperty(globalThis,'OffscreenCanvas',original)
    else delete globalThis.OffscreenCanvas})
  const calls=[]
  globalThis.OffscreenCanvas=class {
    constructor(w,h) {calls.push(['surface',w,h])}
    getContext(type) {assert.equal(type,'2d');return this}
    scale(...args) {calls.push(['scale',...args])}
    translate(...args) {calls.push(['translate',...args])}
    beginPath() {calls.push(['begin'])}
    roundRect(...args) {calls.push(['rect',...args])}
    moveTo(...args) {calls.push(['move',...args])}
    lineTo(...args) {calls.push(['line',...args])}
    stroke() {calls.push(['stroke',this.lineWidth,this.strokeStyle])}
    fill() {calls.push(['fill',this.fillStyle])}
    createLinearGradient(...args) {calls.push(['gradient',...args]);return this}
    addColorStop(...args) {calls.push(['stop',...args])}
    fillRect(...args) {calls.push(['shade',...args])}
    measureText(text) {return {width:text.length*4}}
    fillText(...args) {calls.push(['text',this.font,...args])}
    getImageData(x,y,w,h) {return {data:new Uint8ClampedArray(w*h*4).fill(128)}}
  }
  const bounds={x:3,y:2,width:5,height:3,scale:2}
  const {data}=image(bounds,[
    {rect:[3,2,1,1],radius:.25,color:white},
    {points:[[true,-1,0],[false,2,3]],stroke:1.5,color:black},
    {line:[3,2,5,2],gradient:[{offset:0,color:white},{offset:1,color:black}]},
    {text:'📄  名 blue\r\nnext',size:10,family:'monospace',x:3,y:2,width:16,height:24,color:black},
  ])
  assert.deepEqual(calls,[
    ['surface',10,6],['scale',2,2],['translate',-3,-2],
    ['begin'],['rect',3,2,1,1,.25],['fill','rgba(255,255,255,1)'],
    ['begin'],['move',-1,0],['line',2,3],['stroke',1.5,'rgba(0,0,0,1)'],
    ['gradient',3,2,5,2],['stop',0,'rgba(255,255,255,1)'],['stop',1,'rgba(0,0,0,1)'],['shade',3,2,5,3],
    ['text','10px monospace','📄 名',3,2],['text','10px monospace','blue',3,14],
  ])
  assert.ok(data.every(c=>c===128))
})
