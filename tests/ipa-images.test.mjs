import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import {crc32} from 'node:zlib'
import {decode,encode} from 'fast-png'
import {deflateSync,zlibSync} from 'fflate'
import {bundlePNG,readAssets} from '../runtime/assets.mjs'
import {decodeIcon} from '../runtime/ios/package.mjs'
import {imageFromData,imageRepresentation,imageThumbnail} from '../runtime/ios/image-codecs.mjs'

function chunk(tag,data) {
  const result=Buffer.alloc(data.length+12)
  result.writeUInt32BE(data.length)
  result.write(tag,4)
  result.set(data,8)
  result.writeUInt32BE(crc32(result.subarray(4,-4)),result.length-4)
  return result
}
function png(width,height,channels,rows,optimized=false) {
  const header=Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height,4)
  header[8]=8
  header[9]=[0,0,4,2,6][channels]
  const payload=(optimized?deflateSync:zlibSync)(rows)
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a','hex'),
    ...(optimized?[chunk('CgBI',Buffer.alloc(4))]:[]),
    chunk('IHDR',header),
    chunk('IDAT',payload.subarray(0,3)),
    chunk('IDAT',payload.subarray(3)),
    chunk('IEND',Buffer.alloc(0)),
  ])
}

test('all five filters reconstruct split IDAT grayscale, GA, RGB and RGBA samples',()=>{
  for(const channels of [1,2,3,4]) {
    const stride=1+channels*5
    const raw=Uint8Array.from({length:5*stride},(_,i)=>i%stride?37*i+29:Math.floor(i/stride))
    const bytes=png(5,5,channels,raw),before=bytes.slice().toString('hex')
    const identity=imageFromData(bytes)
    assert.equal(decodeIcon(bytes),bytes)
    assert.equal(imageRepresentation(identity,true),bytes)
    assert.equal(imageThumbnail(identity),identity)
    const result=decode(imageThumbnail(identity,5,true).png)
    const reference=decode(bytes)
    assert.equal(result.channels,4)
    const expected=[]
    for(let i=0;i<reference.data.length;i+=channels) {
      const [r,g,b,a]=reference.data.subarray(i,i+channels)
      if(channels<3)expected.push(r,r,r,g??255)
      else expected.push(r,g,b,a??255)
    }
    assert.deepEqual(result.data,new Uint8Array(expected))
    if(channels===3||channels===4) {
      const icon=decode(decodeIcon(png(5,5,channels,raw,true)))
      assert.equal(icon.channels,channels)
      for(let i=0;i<icon.data.length;i+=channels) {
        const [b,g,r,a]=reference.data.subarray(i,i+channels)
        const scale=a?255/a:1
        const rgb=[r,g,b].map(v=>Math.min(255,Math.round(v*scale)))
        assert.deepEqual([...icon.data.subarray(i,i+channels)],channels===4?[...rgb,a]:rgb)
      }
    }
    assert.equal(bytes.toString('hex'),before)
  }
})

test('CgBI conversion preserves rounding for every 8-bit color and alpha pair',()=>{
  const raw=new Uint8Array(256*1025),expected=new Uint8Array(256*256*4)
  for(let alpha=0;alpha<256;alpha++)for(let value=0;value<256;value++) {
    const pos=(alpha*256+value)*4
    raw.set([value,value,value,alpha],pos+alpha+1)
    const channel=Math.min(255,Math.round(value*(alpha?255/alpha:1)))
    expected.set([channel,channel,channel,alpha],pos)
  }
  const bytes=png(256,256,4,raw,true),original=Buffer.from(bytes)
  assert.deepEqual(decode(decodeIcon(bytes)).data,expected)
  assert.equal(bundlePNG(bytes,65535),undefined)
  const resource=bundlePNG(bytes,65536)
  assert.equal(resource.pixels,65536)
  assert.deepEqual(decode(resource.bytes).data,expected)
  assert.deepEqual(bytes,original)
})

test('a bundle PNG must be a single complete static image before entering the lazy display cache',()=>{
  const bytes=png(1,1,4,new Uint8Array([0,128,32,64,255]))
  const frames=Buffer.alloc(8)
  frames.writeUInt32BE(2)
  const animation=Buffer.concat([bytes.subarray(0,33),chunk('acTL',frames),bytes.subarray(33)])
  assert.throws(()=>bundlePNG(animation,1),/Animated PNG/)
  assert.throws(()=>bundlePNG(bytes.subarray(0,-12),1),/Missing PNG terminator/)
  assert.throws(()=>bundlePNG(Buffer.concat([bytes,bytes]),1),/Invalid PNG terminator/)
  assert.equal(bundlePNG(bytes,1).bytes,bytes)
})

test('thumbnail sampling uses pixel centers and retains the original half-pixel rounding',()=>{
  const width=100,height=50,data=Uint8Array.from({length:width*height*4},(_,i)=>i*73)
  const image=imageFromData(encode({width,height,data,channels:4}))
  for(const limit of [1,2,2.5-Number.EPSILON*2,29,32.5,96,99.9999999999,1024]) {
    const scale=Math.min(1,limit/width)
    const result=decode(imageThumbnail(image,limit,true).png)
    assert.equal(result.width,Math.max(1,Math.round(width*scale)))
    assert.equal(result.height,Math.max(1,Math.round(height*scale)))
    for(let y=0;y<result.height;y++)for(let x=0;x<result.width;x++) {
      const src=4*(Math.floor((y+0.5)*height/result.height)*width+Math.floor((x+0.5)*width/result.width))
      const dst=4*(y*result.width+x)
      assert.deepEqual(result.data.subarray(dst,dst+4),data.subarray(src,src+4))
    }
  }
})

test('invalid frame and scanline bounds fail before pixels can escape',()=>{
  assert.throws(()=>decodeIcon(Buffer.alloc(8)),/Missing PNG signature/)
  assert.throws(()=>decodeIcon(png(2049,1,3,new Uint8Array(),true)),/Invalid icon size/)
  assert.throws(()=>decodeIcon(png(1,1,4,new Uint8Array(6),true)),/Invalid icon data length/)
  assert.throws(()=>decodeIcon(png(1,1,4,new Uint8Array(4),true)),/Invalid icon data length/)
  const raw=Uint8Array.of(5,0,0,0,0)
  assert.throws(()=>decodeIcon(png(1,1,4,raw,true)),/Unknown icon row filter/)
  assert.equal(imageThumbnail(imageFromData(png(1,1,4,raw))),undefined)
  const truncated=png(1,1,4,raw,true)
  truncated.writeUInt32BE(0xffffffff,8)
  assert.throws(()=>decodeIcon(truncated),/Truncated icon/)
  const jpeg=Buffer.alloc(24)
  jpeg.set([255,216,255,192,0,2,8,0,10,0,10])
  assert.equal(imageFromData(jpeg),undefined)
  jpeg[5]=17
  assert.deepEqual(imageFromData(jpeg),{jpeg,width:10,height:10})
  jpeg.writeUInt16BE(4097,9)
  assert.equal(imageFromData(jpeg),undefined)
})

function rendition(name,width=1,height=2) {
  const data=Buffer.alloc(248)
  data.write('ISTC')
  data.writeUInt32LE(width,12)
  data.writeUInt32LE(height,16)
  data.write(' 8AG',24)
  data.write(name,40)
  data.writeUInt32LE(64,180)
  data.write('MLEC',184)
  data.write('dmp2',216)
  data.writeUInt32LE(16,228)
  // A single uncompressed LZFSE block and its end-of-stream marker.
  data.write('bvx-',232)
  data.writeUInt32LE(4,236)
  data.set([1,2,3,4],240)
  data.write('bvx$',244)
  return data
}
test('CoreUI accepts bounded GA8 Deepmap2 renditions across file windows',async()=>{
  const wasm=await readFile('public/lzfse.wasm')
  const incomplete=rendition('bad.png')
  incomplete.writeUInt32LE(0xffffffff,168)
  const catalog=Buffer.concat([Buffer.alloc(262088),rendition('Logo-2.png'),incomplete,
    rendition('Folder/Logo.png'),rendition('skip.png',2049),rendition('wrong.png',1,3)])
  const before=Buffer.from(catalog)
  const results=await Promise.all([readAssets(catalog,wasm),readAssets(rendition('Other.png'),wasm)])
  assert.deepEqual(Object.keys(results[0]),['Logo-2'])
  assert.deepEqual(Object.keys(results[1]),['Other'])
  assert.deepEqual(decode(results[0]['Logo-2']).data,Uint8Array.of(1,2,3,4))
  assert.deepEqual(catalog,before)
  const tooMany=Buffer.concat([rendition('first.png',2048,2048),rendition('second.png',2048,2048),rendition('last.png')])
  assert.deepEqual(Object.keys(await readAssets(tooMany,wasm)),[])
})
