import assert from 'node:assert/strict'
import test from 'node:test'
import {crc32} from 'node:zlib'
import {zlibSync} from 'fflate'
import {assetRules,decodeIcon,imageInput,pixelBuffer} from '../runtime/assets.mjs'

function chunk(tag,bytes) {
  const out=Buffer.alloc(12+bytes.length)
  out.writeUInt32BE(bytes.length)
  out.write(tag,4)
  out.set(bytes,8)
  out.writeUInt32BE(crc32(out.subarray(4,-4)),out.length-4)
  return out
}
function png({color=3,depth=8,width=1,height=1,palette,alpha,rows=[0,0],before=[],after=[]}) {
  const header=Buffer.alloc(13)
  header.writeUInt32BE(width); header.writeUInt32BE(height,4)
  header[8]=depth; header[9]=color
  const payload=zlibSync(Uint8Array.from(rows))
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),
    ...before,...(palette?[chunk('PLTE',palette)]:[]),...(alpha?[chunk('tRNS',alpha)]:[]),
    chunk('IDAT',payload.subarray(0,3)),chunk('IDAT',payload.subarray(3)),...after,chunk('IEND',[])])
}
function pixels(bytes) {
  assert.equal(imageInput(bytes,assetRules.decode_png,false),true)
  const {width,height,channels,data}=pixelBuffer()
  assert.equal(data.length,width*height*4)
  assert.equal(channels,4)
  return [...data]
}

test('indexed PNGs unpack 1, 2, 4 and 8 bit samples per row after filtering bytes, with partial tRNS',()=>{
  for(const depth of [1,2,4,8]) {
    const width=11,height=3,n=1<<depth,mask=n-1
    const palette=Array.from({length:n},(_,i)=>[i,255-i,13*i&255]).flat()
    const alpha=n===2?[0]:[23,0,255,121]
    const stride=Math.ceil(width*depth/8)
    const rows=[],expected=[]
    let previous=Buffer.alloc(stride)
    for(let y=0;y<height;y++) {
      const row=Buffer.alloc(stride)
      for(let x=0;x<width;x++) {
        const index=(x+y*7===0?mask:x+y*7)&mask
        const bit=x*depth
        row[bit>>3]|=index<<(8-depth-(bit&7))
        expected.push(...palette.slice(3*index,3*index+3),alpha[index]??255)
      }
      // Deliberately set the low padding bits. The next row starts fresh.
      row[stride-1]|=(1<<(stride*8-width*depth))-1
      rows.push(y,...row.map((p,i)=>p-(y===0?0:y===1?(row[i-1]??0):previous[i])))
      previous=row
    }
    const bytes=png({width,height,depth,palette,alpha,rows})
    const copy=Buffer.from(bytes)
    assert.deepEqual(pixels(bytes),expected)
    assert.equal(decodeIcon(bytes),bytes,'ordinary bundle icons still pass through')
    assert.deepEqual(bytes,copy)
  }
})

test('palette and transparency bytes survive a file window crossing and never leak into the next frame',()=>{
  const palette=Array.from({length:768},(_,i)=>i&255)
  const alpha=Array.from({length:256},(_,i)=>255-i)
  const padding=chunk('tEXt',Buffer.alloc(262144-128))
  const bytes=png({palette,alpha,rows:[0,255],before:[padding]})
  assert.deepEqual(pixels(bytes),[253,254,255,0])
  assert.deepEqual(pixels(png({palette:[1,2,3]})),[1,2,3,255])
})

test('tRNS keys compare complete RGB or unscaled grayscale samples before expansion',()=>{
  const red=[1,2,3],other=[1,2,4]
  assert.deepEqual(pixels(png({color:2,width:2,rows:[0,...red,...other],alpha:[0,1,0,2,0,3]})),
    [...red,0,...other,255])
  assert.deepEqual(pixels(png({color:0,width:2,rows:[0,22,23],alpha:[0,22]})),
    [22,22,22,0,23,23,23,255])
  assert.deepEqual(pixels(png({color:0,depth:2,width:4,rows:[0,0b00011011],alpha:[0,2]})),
    [0,0,0,255,85,85,85,255,170,170,170,0,255,255,255,255])
  assert.deepEqual(pixels(png({color:0,rows:[0,22]})),[22,22,22,255])
})

test('invalid palettes, alpha tables, offsets and expanded image lengths reject before returning pixels',()=>{
  const palette=[5,6,7]
  for(const options of [
    {},{palette:[]},{palette:[2,3]},{palette:Buffer.alloc(769)},
    {depth:1,palette:Buffer.alloc(9)},{depth:3,palette},{palette,rows:[0,1]},
    {palette,alpha:[1,2]},{palette,rows:[0]},{palette,rows:[0,0,0]},
    {palette,before:[chunk('PLTE',palette)]},{palette,before:[chunk('tRNS',[1])]},
    {palette,before:[chunk('IDAT',[])]},{color:0,alpha:[0,1],before:[chunk('IDAT',[])]},
    {palette,alpha:[1],after:[chunk('tRNS',[1])]},{palette,after:[chunk('PLTE',palette)]},
    {color:0,alpha:[1,0]},{color:2,rows:[0,1,2,3],alpha:[0,1,0,2]},
    {color:4,rows:[0,1,2],alpha:[0,1]},{color:6,rows:[0,1,2,3,4],alpha:[0,1]},
    {palette,width:4097},{palette,width:1024,height:1025},
  ])assert.throws(()=>pixels(png(options)),/PNG|image|icon/,JSON.stringify(options))
  assert.deepEqual(pixels(png({palette})),[5,6,7,255])
})
