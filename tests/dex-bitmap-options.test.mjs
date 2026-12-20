import assert from 'node:assert/strict'
import test from 'node:test'
import { encode } from 'fast-png'
import { assetRules, imageInput, pixelBuffer } from '../runtime/assets.mjs'
import { compileJava, runtime, sdkTest } from './dex-helpers.mjs'

const probe = `
import android.app.Activity;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.ColorSpace;
import android.media.ExifInterface;
import android.os.Bundle;
import android.widget.Button;
import java.io.*;

class Probe extends Activity {
    String failures = "";
    void check(boolean ok, String label) { if (!ok) failures += label + "/"; }
    int orientation(byte[] data, int offset, int n) throws IOException {
        ExifInterface exif = new ExifInterface(new ByteArrayInputStream(data,offset,n));
        return exif.getAttributeInt("Orientation",42);
    }
    String run() throws IOException {
        BitmapFactory.Options opts = new BitmapFactory.Options();
        check(opts.inScaled && opts.inPremultiplied && !opts.inMutable &&
              opts.inPreferredConfig == Bitmap.Config.ARGB_8888 && opts.outConfig == null,"defaults");
        byte[] bytes = new byte[131072];
        InputStream input = Probe.class.getResourceAsStream("/image");
        int n = input.read(bytes,7,bytes.length-7);
        opts.inJustDecodeBounds = true;
        check(BitmapFactory.decodeByteArray(bytes,7,n,opts) == null,"bounds");
        check(opts.outWidth == 1800 && opts.outHeight == 720 && "image/png".equals(opts.outMimeType),"header");
        check(opts.outConfig == Bitmap.Config.ARGB_8888 &&
              opts.outColorSpace == ColorSpace.get(ColorSpace.Named.SRGB),"color");
        opts.inJustDecodeBounds = false;
        opts.inMutable = true;
        opts.inPreferredConfig = Bitmap.Config.ARGB_8888;
        opts.inSampleSize = 3;
        opts.inDensity = 320;
        opts.inTargetDensity = 160;
        Bitmap image = BitmapFactory.decodeByteArray(bytes,7,n,opts);
        check(image != null && image.isMutable() && image.getWidth() == 450 &&
              image.getHeight() == 180 && image.getDensity() == 160,"scaled");
        check(image.getPixel(449,179) == 0xff224466,"pixels");
        image.setPixel(1,1,0xff00ff00);
        check(image.getPixel(1,1) == 0xff00ff00,"mutable");
        opts.inScaled = false;
        opts.inSampleSize = 1;
        opts.inMutable = false;
        Bitmap full = BitmapFactory.decodeByteArray(bytes,7,n,opts);
        check(full != null && full.getWidth() == 1800 && full.getHeight() == 720 &&
              full.getPixel(1799,719) == 0xff123456 && !full.isMutable(),"full");
        opts.inPreferredConfig = Bitmap.Config.HARDWARE;
        opts.inMutable = true;
        try { BitmapFactory.decodeByteArray(bytes,7,n,opts); failures += "hardware/"; }
        catch (IllegalArgumentException expected) {}
        check(BitmapFactory.decodeByteArray(bytes,7,12,opts) == null &&
              opts.outWidth == -1 && opts.outHeight == -1 && opts.outMimeType == null &&
              opts.outConfig == null && opts.outColorSpace == null,"reset");
        check(orientation(bytes,7,n)==42,"absent");
        return failures.isEmpty() ? "ok" : failures;
    }
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        Button b = new Button(this);
        b.setAllCaps(false);
        b.setText("start");
        b.setOnClickListener(v -> {
            try { b.setText(run()); } catch (IOException e) { b.setText("I/O error"); }
        });
        setContentView(b);
    }
}
class Metadata extends Probe {
    String run() throws IOException {
        byte[] bytes = new byte[4096];
        int n = Probe.class.getResourceAsStream("/image").read(bytes,11,4085);
        int value = orientation(bytes,11,n);
        return value + "/" + orientation(bytes,11,n-9);
    }
}`
let dex
function run(data, activity = 'Probe') {
  dex ??= compileJava(probe, 28)
  const { guest, draw, click } = runtime(dex, activity, { classResource: () => data })
  try {
    assert.deepEqual(draw(), ['start'])
    return click()[0]
  } finally { guest.destroy() }
}

function picture(width,height) {
  const data = Buffer.alloc(width*height*4)
  data.fill(Buffer.from([0x22,0x44,0x66,255]))
  data.writeUInt32BE(0x123456ff,data.length-4)
  return { width,height,data,channels:4 }
}

test('BitmapFactory honors independent bounds, sampling, density and mutability options', sdkTest, () => {
  assert.equal(run(encode(picture(1800,720))), 'ok')
})

test('the larger byte-array PNG decoder stays in its existing workspace and enforces both limits', () => {
  const image = picture(2048,1024), bytes = encode(image)
  const size = assetRules.bytes.byteLength
  assert.equal(imageInput(bytes,assetRules.image_kind),'')
  assert.equal(imageInput(bytes,assetRules.image_decoder_kind),'')
  assert.equal(imageInput(bytes,assetRules.bitmap_factory_kind),'bitmap-png')
  assert.equal(imageInput(bytes,assetRules.decode_bitmap_png),true)
  assert.equal(Buffer.compare(pixelBuffer().data,image.data),0)
  assert.equal(assetRules.bytes.byteLength,size)
  const large = Buffer.from(bytes)
  large.writeUInt32BE(1025,20)
  assert.equal(imageInput(large,assetRules.bitmap_factory_kind),'')
  assert.throws(() => imageInput(large,assetRules.decode_bitmap_png),/Invalid image size/)
  assert.throws(() => imageInput(bytes.subarray(0,-12),assetRules.decode_bitmap_png),/terminator/)
  const padded = Buffer.alloc(262145)
  padded.set(bytes)
  assert.equal(imageInput(padded,assetRules.bitmap_factory_kind),'')
  assert.equal(imageInput(padded,assetRules.decode_bitmap_png),false)
})

test('ExifInterface reads orientation inside bounded stream slices and handles malformed offsets', sdkTest, () => {
  // A single inline TIFF SHORT, in little and big endian order.
  const little = Buffer.from('49492a0008000000010012010300010000000600000000000000','hex')
  const big = Buffer.from('4d4d002a00000008000101120003000000010008000000000000','hex')
  assert.equal(run(little,'Metadata'),'6/42')
  assert.equal(run(big,'Metadata'),'8/42')
  const app1 = Buffer.from('ffd8ffe10022457869660000','hex')
  assert.equal(run(Buffer.concat([app1,little]),'Metadata'),'6/42')
  const png = Buffer.from('89504e470d0a1a0a0000001a65584966','hex')
  assert.equal(run(Buffer.concat([png,big,Buffer.alloc(4)]),'Metadata'),'8/42')
  little.writeUInt32LE(0xfffffff0,4)
  assert.equal(run(little,'Metadata'),'42/42')
})
