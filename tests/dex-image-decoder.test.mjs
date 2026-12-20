import assert from 'node:assert/strict'
import test from 'node:test'
import {encode} from 'fast-png'
import jpeg from 'jpeg-js'
import {assetRules,imageInput,pixelBuffer} from '../runtime/assets.mjs'
import {compileJava,runtime,sdkTest} from './dex-helpers.mjs'

// Feed the original bytes through ordinary class streams in small slices,
// then let the guest create and decode a real private file.
const source=`
import android.app.Activity;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.ImageDecoder;
import android.os.Bundle;
import android.widget.Button;
import java.io.*;

class Probe extends Activity {
    int width, height;
    boolean outOfRange() { return false; }
    boolean natural() { return false; }
    Bitmap decode(File file) throws IOException {
        ImageDecoder.Source source = ImageDecoder.createSource(file);
        return ImageDecoder.decodeBitmap(source,new ImageDecoder.OnHeaderDecodedListener() {
            public void onHeaderDecoded(ImageDecoder decoder, ImageDecoder.ImageInfo info, ImageDecoder.Source src) {
                width = info.getSize().getWidth();
                height = info.getSize().getHeight();
                decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
                if (outOfRange()) decoder.setTargetSize(1025,1024);
                else if (!natural()) decoder.setTargetSize(137,205);
                // Replacing the file cannot change the pending decode.
                try (FileOutputStream out = new FileOutputStream(file)) { out.write(0); }
                catch (IOException failure) { throw new RuntimeException(failure); }
            }
        });
    }
    String run() throws IOException {
        File file = new File(getCacheDir(),"image");
        try (FileOutputStream out = new FileOutputStream(file)) {
            byte[] buffer = new byte[8192];
            for (int i=0;;i++) {
                InputStream part = Probe.class.getResourceAsStream("/part" + i);
                if (part == null) break;
                int n;
                while ((n=part.read(buffer)) > 0) out.write(buffer,0,n);
                part.close();
            }
        }
        try {
            Bitmap b = decode(file);
            if (b == null) return "null";
            return width+"x"+height+" to "+b.getWidth()+"x"+b.getHeight()+" "+
                b.getPixel(0,0)+" "+b.getPixel(68,102)+" "+b.getPixel(136,204);
        } catch (IOException expected) { return "rejected "+width+"x"+height; }
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Button button = new Button(this);
        button.setText("ready");
        button.setAllCaps(false);
        button.setOnClickListener(v -> {
            try { button.setText(run()); }
            catch (IOException unexpected) { button.setText("write failed"); }
        });
        setContentView(button);
    }
}
class TooLarge extends Probe {
    boolean outOfRange() { return true; }
}
class Natural extends Probe {
    boolean natural() { return true; }
}
class ArrayInput extends Probe {
    Bitmap decode(File file) throws IOException {
        try (FileInputStream in = new FileInputStream(file)) {
            byte[] bytes = new byte[(int)file.length()];
            if (in.read(bytes)!=bytes.length) throw new IOException();
            return BitmapFactory.decodeByteArray(bytes,0,bytes.length);
        }
    }
}
`

let dex
function run(bytes,activity='Probe') {
  dex??=compileJava(source,28)
  const {guest,draw,click}=runtime(dex,activity,{classResource(path){
    const start=Number(path.slice(4))*131072
    if(start<bytes.length)return bytes.subarray(start,start+131072)
  }})
  try {
    assert.deepEqual(draw(),['ready'])
    return click()[0]
  } finally {guest.destroy()}
}

function photo(width,height) {
  let seed=456
  const data=Uint8Array.from({length:width*height*4},(_,i)=>i%4===3?255:
    (seed=(Math.imul(seed,1664525)+1013904223)>>>0)>>>24)
  return jpeg.encode({width,height,data},83).data
}

// Each 8x8 DCT block has the same pattern. Decoding a single tile with
// jpeg-js gives an independent reference without expanding a full frame.
function tiled(width,height) {
  const data=Buffer.alloc(width*height*4)
  let p=0
  for(let y=0;y<height;y++)for(let x=0;x<width;x++) {
    data[p++]=x%8*10+y%8*4
    data[p++]=120+y%8*2
    data[p++]=245-x%8*5
    data[p++]=255
  }
  return jpeg.encode({width,height,data},75).data
}

// Legal APP2 segments put the frame header beyond the first codec window.
function padded(bytes,length) {
  const parts=[bytes.subarray(0,2)]
  for(let left=length-bytes.length;left>0;) {
    const n=Math.min(65535,left)
    assert.ok(n>=4)
    const segment=Buffer.alloc(n)
    segment.writeUInt16BE(0xffe2)
    segment.writeUInt16BE(n-2,2)
    parts.push(segment)
    left-=n
  }
  return Buffer.concat([...parts,bytes.subarray(2)])
}

function expected(bytes) {
  const {width,height,data}=jpeg.decode(bytes,{useTArray:true,tolerantDecoding:false,maxMemoryUsageInMB:32,maxResolutionInMP:1})
  function pixel(x,y) {
    const p=4*(Math.floor((y+.5)*height/205)*width+Math.floor((x+.5)*width/137))
    return (data[p+3]<<24)|(data[p]<<16)|(data[p+1]<<8)|data[p+2]
  }
  return `${width}x${height} to 137x205 ${pixel(0,0)} ${pixel(68,102)} ${pixel(136,204)}`
}

test('ImageDecoder downscales a large compressed JPEG from a snapshot even when its listener truncates the file',sdkTest,()=>{
  const bytes=photo(680,950)
  assert.ok(bytes.length>900*1024 && bytes.length<1048576)
  assert.equal(run(bytes),expected(bytes))
})

test('ImageDecoder accepts exactly 1 MiB, rejects the next byte, and leaves the byte array limit unchanged',sdkTest,()=>{
  const bytes=padded(photo(192,256),1048576)
  assert.equal(run(bytes),expected(bytes))
  assert.equal(run(Buffer.concat([bytes,Buffer.of(0)])),'rejected 0x0')
  assert.equal(run(bytes,'ArrayInput'),'null')
})

test('malformed compressed data and oversized source and target dimensions do not publish a bitmap',sdkTest,()=>{
  const bytes=padded(photo(192,256),304758)
  assert.equal(run(bytes.subarray(0,bytes.length-128)),'rejected 192x256')
  assert.equal(run(bytes,'TooLarge'),'rejected 192x256')
  const frame=bytes.indexOf(Buffer.from([0xff,0xc0]))
  assert.ok(frame>0)
  bytes.writeUInt16BE(4097,frame+7)
  assert.equal(run(bytes),'rejected 0x0')
})

test('large file JPEGs report their source size to the guest and fit the requested or natural size into one megapixel',sdkTest,()=>{
  const bytes=padded(tiled(3840,1240),975057)
  assert.match(run(bytes),/^3840x1240 to 137x205 /)
  assert.match(run(bytes,'Natural'),/^3840x1240 to 1801x581 /)
  assert.equal(run(bytes.subarray(0,bytes.length-1)),'rejected 3840x1240')
  const small=tiled(1536,768)
  assert.ok(small.length<262144)
  assert.equal(run(small,'ArrayInput'),'null')
})

test('the file-only baseline JPEG decoder samples exact pixel centers across every block',()=>{
  const bytes=padded(tiled(3840,1240),975057)
  assert.equal(imageInput(bytes,assetRules.image_kind),'')
  assert.equal(imageInput(bytes,assetRules.image_decoder_kind),'sampled-jpeg')
  const reference=jpeg.decode(tiled(8,8)).data
  for(const [w,h] of [[137,205],[1024,1024],[1,1]]) {
    imageInput(bytes,assetRules.decode_sampled_jpeg,w,h)
    const {width,height,data}=pixelBuffer()
    assert.equal(width,w)
    assert.equal(height,h)
    let worst=0
    for(let y=0;y<h;y++)for(let x=0;x<w;x++) {
      const sx=Math.floor((x+.5)*3840/w)%8,sy=Math.floor((y+.5)*1240/h)%8
      const p=4*(y*w+x),q=4*(sy*8+sx)
      for(let c=0;c<4;c++)worst=Math.max(worst,Math.abs(data[p+c]-reference[q+c]))
    }
    assert.ok(worst<=3,`unexpected maximum channel error ${worst}`)
  }
})

// A constant grayscale or YCbCr frame. A zero-bit value encoded by one
// Huffman bit for both DC and EOB makes each 8x8 block consume two bits.
function flat(sampling,width=2047,height=1025) {
  const segment=(id,body)=>{
    const n=body.length+2
    return Buffer.from([255,id,n>>8,n,...body])
  }
  const channels=sampling?3:1
  const sx=sampling>>4||1,sy=sampling&15||1
  const interval=511
  const code=[1,...Array(15).fill(0),0]
  const parts=[
    Buffer.from([255,216]),
    segment(219,[0,...Array(64).fill(1)]),
    segment(192,[8,height>>8,height,width>>8,width,channels,1,sampling||17,0,...(sampling?[2,17,0,3,17,0]:[])]),
    segment(196,[0,...code,16,...code]),
    segment(221,[interval>>8,interval]),
    segment(218,[channels,1,0,...(sampling?[2,0,3,0]:[]),0,63,0]),
  ]
  const count=Math.ceil(width/(sx*8))*Math.ceil(height/(sy*8))
  for(let i=0;i<count;i+=interval) {
    if(i)parts.push(Buffer.from([255,208+((i/interval-1)%8)]))
    const bits=Math.min(interval,count-i)*(sx*sy+channels-1)*2
    const entropy=Buffer.alloc(Math.ceil(bits/8))
    entropy[entropy.length-1]=(1<<((8-bits%8)%8))-1
    parts.push(entropy)
  }
  return Buffer.concat([...parts,Buffer.from([255,217])])
}

test('the sampled decoder handles restart boundaries, odd edges, grayscale and chroma subsampling',()=>{
  for(const sampling of [0,0x11,0x21,0x12,0x22]) {
    imageInput(flat(sampling),assetRules.decode_sampled_jpeg,139,73)
    const {data}=pixelBuffer()
    assert.ok(data.every((v,i)=>v===(i%4===3?255:128)))
  }
})

test('invalid or truncated JPEG tables, scans, restart markers and targets never publish partial pixels',()=>{
  const bytes=flat(0x22)
  const reject=(data,w=89,h=33)=>{
    assert.throws(()=>imageInput(data,assetRules.decode_sampled_jpeg,w,h),/Invalid or unsupported JPEG/)
    assert.equal(pixelBuffer().data.length,0)
  }
  for(const [marker,at,value] of [
    [219,5,0], [196,5,3], [192,11,0x44], [192,1,194], [192,4,12], [218,6,0x33],
    [208,1,209], [217,1,0], [217,-1,255],
  ]) {
    const invalid=Buffer.from(bytes)
    const pos=invalid.indexOf(Buffer.from([255,marker]))
    assert.ok(pos>=0)
    invalid[pos+at]=value
    reject(invalid)
  }
  reject(bytes.subarray(0,bytes.length-8))
  reject(bytes,1025,1024)
  reject(bytes,0,0)
  reject(bytes,2048,1)
  reject(padded(bytes,1048577))
  assert.equal(imageInput(bytes,assetRules.image_decoder_kind),'sampled-jpeg')
  imageInput(bytes,assetRules.decode_sampled_jpeg,89,33)
  assert.equal(pixelBuffer().data.length,89*33*4)
})

test('Android file probes keep the original PNG limit and reject oversized JPEG geometry',()=>{
  const bytes=flat(0x11,4096,1280)
  assert.equal(imageInput(bytes,assetRules.image_decoder_kind),'sampled-jpeg')
  imageInput(padded(bytes,1048576),assetRules.decode_sampled_jpeg,4096,256)
  assert.equal(pixelBuffer().data.length,4*1048576)
  const frame=bytes.indexOf(Buffer.from([255,192]))
  for(const [w,h] of [[4096,1281],[4097,512],[65535,65535],[0,4000]]) {
    bytes.writeUInt16BE(w,frame+7)
    bytes.writeUInt16BE(h,frame+5)
    assert.equal(imageInput(bytes,assetRules.image_decoder_kind),'')
    assert.throws(()=>imageInput(bytes,assetRules.decode_sampled_jpeg,32,32),/Invalid or unsupported JPEG/)
  }
  const png=encode({width:1,height:1,data:Uint8Array.of(0,1,2,255),channels:4})
  const paddedPng=Buffer.alloc(262145)
  paddedPng.set(png)
  assert.equal(imageInput(paddedPng,assetRules.image_kind),'png')
  assert.equal(imageInput(paddedPng,assetRules.image_decoder_kind),'')
  assert.equal(imageInput(paddedPng.subarray(0,262144),assetRules.image_decoder_kind),'png')
})
