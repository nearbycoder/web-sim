import assert from 'node:assert/strict'
import test from 'node:test'
import {fileURLToPath} from 'node:url'
import {runInNewContext} from 'node:vm'
import {buildSync} from 'esbuild'
import {encode} from 'fast-png'
import {openDex} from '../runtime/android/dex.mjs'
import {byId} from '../runtime/devices.mjs'
import {compileJava, phone, runtime, sdkTest} from './dex-helpers.mjs'

const source = `
import android.app.Activity;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Bitmap.Config;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ColorSpace;
import android.graphics.Paint;
import android.graphics.Matrix;
import android.graphics.Path;
import android.graphics.Rect;
import android.graphics.drawable.BitmapDrawable;
import android.os.Bundle;
import android.util.DisplayMetrics;
import android.view.View;
import android.view.ViewConfiguration;
import android.widget.Button;

abstract class Probe extends Activity {
    String failures = "";
    Button title;
    Bitmap make(int w,int h) {
        return Bitmap.createBitmap(w,h,Config.ARGB_8888);
    }
    void expect(boolean ok,String key) { if (!ok) failures += key + "/"; }
    abstract void check();
    public void onCreate(Bundle state) {
        super.onCreate(state);
        title = new Button(this);
        title.setAllCaps(false);
        setContentView(title);
        check();
        title.setText(failures.equals("") ? "ok" : failures);
    }
}
class Encoded extends Probe {
    void check() {
        byte[] png=java.util.Base64.getDecoder().decode("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4XmN4yir4n/US138AEFID2zRCkNQAAAAASUVORK5CYII=");
        byte[] value=new byte[png.length+8];
        System.arraycopy(png,0,value,3,png.length);
        Bitmap b=BitmapFactory.decodeByteArray(value,3,png.length);
        expect(b!=null && b.getWidth()==2 && b.getHeight()==1 && !b.isMutable(),"dimensions");
        expect(b.getPixel(0,0)==Color.parseColor("#E50511") &&
            b.getPixel(1,0)==Color.parseColor("#ff05d20a"),"pixels");
        expect(Color.parseColor("DarkGrey")==0xff444444 && Color.parseColor("aquA")==0xff00ffff,"named");
        try { Color.parseColor("#rgb"); failures+="color"; } catch(IllegalArgumentException expected) {}
        try { Color.parseColor("#GFFFFF"); failures+="hex"; } catch(IllegalArgumentException expected) {}
        try { Color.parseColor("nonsense"); failures+="name"; } catch(IllegalArgumentException expected) {}
        Bitmap copy=BitmapFactory.decodeByteArray(png,0,png.length,null);
        expect(copy!=b && copy.getPixel(0,0)==b.getPixel(0,0),"copy");
        java.util.Arrays.fill(png,(byte)0);
        expect(BitmapFactory.decodeByteArray(png,0,png.length)==null,"invalid");
        expect(BitmapFactory.decodeByteArray(value,3,8)==null,"short");
        try { BitmapFactory.decodeByteArray(null,0,0); failures+="null"; } catch(NullPointerException expected) {}
        try { BitmapFactory.decodeByteArray(value,-1,1); failures+="negative"; } catch(ArrayIndexOutOfBoundsException expected) {}
        try { BitmapFactory.decodeByteArray(value,1,Integer.MAX_VALUE); failures+="limit"; } catch(ArrayIndexOutOfBoundsException expected) {}
        expect(copy.getPixel(0,0)==0xffe50511,"independent");
    }
}
class Properties extends Probe {
    void check() {
        Bitmap a = make(5,7);
        expect(a.isMutable() && !a.isRecycled() && a.hasAlpha(),"mutable");
        expect(a.getWidth()==5 && a.getHeight()==7 && a.getByteCount()==140 &&
            a.getAllocationByteCount()==140 && a.getRowBytes()==20,"geometry");
        expect(a.getDensity()==getResources().getDisplayMetrics().densityDpi &&
            a.getConfig()==Config.ARGB_8888,"config");
        ColorSpace rgb = ColorSpace.get(ColorSpace.Named.SRGB);
        expect(rgb==a.getColorSpace() && rgb.isSrgb() && !rgb.isWideGamut() && rgb.getId()==0 &&
            rgb.getComponentCount()==3 && rgb.getMaxValue(1)==1f,"srgb");
        DisplayMetrics display = new DisplayMetrics();
        display.densityDpi = 320;
        Bitmap b = Bitmap.createBitmap(display,9,11,Config.ARGB_8888,false,rgb);
        expect(!b.hasAlpha() && b.getDensity()==320 && b.getPixel(3,2)==0xff000000,"opaque");
        Canvas canvas = new Canvas(b);
        expect(canvas.getWidth()==9 && canvas.getHeight()==11 && canvas.getDensity()==320 &&
            !canvas.isHardwareAccelerated() && canvas.isOpaque(),"canvas");
        expect(canvas.getMaximumBitmapHeight()>=11 && canvas.getMaximumBitmapWidth()>=9,"limit");
        canvas.setDensity(180);
        expect(b.getDensity()==180 && canvas.getDensity()==180,"density");
        canvas.setBitmap(a);
        expect(canvas.getWidth()==5 && !canvas.isOpaque(),"attach");
        canvas.setBitmap(null);
        expect(canvas.getWidth()==0 && canvas.getHeight()==0 && canvas.getDensity()==0,"clear");
    }
}
class Pixels extends Probe {
    void check() {
        Bitmap a = make(5,4);
        expect(a.getPixel(2,1)==0,"blank");
        a.eraseColor(0xff3157fe);
        a.setPixel(4,3,0xff112233);
        expect(a.getPixel(0,0)==0xff3157fe && a.getPixel(4,3)==0xff112233,"rgba");
        int[] values = {0,0xffb01e11,0xff16a8ef,0xff09cd11,0,0xff123456,0xff334455,0xff765432};
        a.setPixels(values,1,4,1,1,3,2);
        expect(a.getPixel(1,1)==values[1] && a.getPixel(3,2)==values[7] && a.getPixel(0,2)==0xff3157fe,"copy");
        int[] read = new int[10];
        a.getPixels(read,6,-5,1,1,3,2);
        expect(read[1]==values[5] && read[3]==values[7] && read[8]==values[3] &&
            read[5]==0 && read[9]==0,"reverse read");
        a.setPixels(read,6,-5,2,0,3,2);
        expect(a.getPixel(3,0)==values[2] && a.getPixel(4,1)==values[7],"reverse write");
        a.setPixel(4,1,0x00010203);
        expect(a.getPixel(4,1)==0,"transparent");
        Bitmap big = make(503,300);
        big.eraseColor(0xff94abd5);
        expect(big.getPixel(502,299)==0xff94abd5 && big.getPixel(0,130)==0xff94abd5,"chunked");
        expect(a.getPixel(0,0)==0xff3157fe,"independent");
    }
}
class Invalid extends Probe {
    void check() {
        Bitmap a = make(2,3);
        Canvas c = new Canvas(a);
        int[] data = new int[4];
        try { make(0,2); failures+="size"; } catch (IllegalArgumentException ok) {}
        try { make(1,-1); failures+="negative"; } catch (IllegalArgumentException ok) {}
        try { Bitmap.createBitmap(1,1,Config.HARDWARE); failures+="hw"; } catch (IllegalArgumentException ok) {}
        try { Bitmap.createBitmap(1,1,null); failures+="config"; } catch (NullPointerException ok) {}
        try { Bitmap.createBitmap(1,1,Config.ARGB_8888,true,null); failures+="rgb"; } catch (IllegalArgumentException ok) {}
        try { a.getPixel(-1,0); failures+="get"; } catch (IllegalArgumentException ok) {}
        try { a.setPixel(1,3,7); failures+="set"; } catch (IllegalArgumentException ok) {}
        try { a.setPixels(data,0,1,0,0,2,2); failures+="stride"; } catch (IllegalArgumentException ok) {}
        try { a.getPixels(data,0,-2,0,0,2,2); failures+="underflow"; } catch (ArrayIndexOutOfBoundsException ok) {}
        try { a.getPixels(data,1,2,0,0,2,2); failures+="overflow"; } catch (ArrayIndexOutOfBoundsException ok) {}
        try { a.setPixels(null,0,1,0,0,1,1); failures+="null"; } catch (NullPointerException ok) {}
        a.recycle();
        a.recycle();
        expect(a.isRecycled() && !a.isMutable(),"recycled");
        try { a.setPixel(0,0,0); failures+="recycled"; } catch (IllegalStateException ok) {}
        try { c.drawColor(-1); failures+="bound"; } catch (IllegalStateException ok) {}
        try { new Canvas(a); failures+="rebind"; } catch (IllegalStateException ok) {}
        c.setBitmap(null);
    }
}
@SuppressWarnings("deprecation")
class Imported extends Probe {
    Bitmap read() { return ((BitmapDrawable)getResources().getDrawable(0x7f010002)).getBitmap(); }
    void check() {
        ViewConfiguration old = ViewConfiguration.get(this);
        Bitmap src = read();
        expect(!src.isMutable() && src.getPixel(1,0)==0xff184abc,"resource");
        try { src.setPixel(0,0,0); failures+="write"; } catch (IllegalStateException ok) {}
        try { src.eraseColor(0); failures+="erase"; } catch (IllegalStateException ok) {}
        try { new Canvas(src); failures+="bind"; } catch (IllegalStateException ok) {}
        Bitmap other = read();
        src.recycle();
        expect(other.getPixel(1,0)==0xff184abc && !other.isRecycled(),"shared immutable");
        expect(old==ViewConfiguration.get(this),"separate resource caches");
    }
}
class Copies extends Probe {
    void check() {
        Bitmap src = make(5,4);
        src.setPixel(3,2,0xff113abb);
        src.setDensity(220);
        Bitmap copy = Bitmap.createBitmap(src);
        expect(copy!=src && copy.isMutable() && copy.getPixel(3,2)==0xff113abb,"copy");
        Bitmap crop = Bitmap.createBitmap(src,2,1,2,2);
        expect(crop.getPixel(1,1)==0xff113abb && crop.getDensity()==220 && crop.getWidth()==2 &&
            crop.getHeight()==2,"crop");
        Bitmap immutable = src.copy(Config.ARGB_8888,false);
        expect(!immutable.isMutable() && Bitmap.createBitmap(immutable)==immutable,"immutable");
        expect(Bitmap.createScaledBitmap(immutable,5,4,true)==immutable,"identity scale");
        Bitmap writable = immutable.copy(Config.ARGB_8888,true);
        writable.eraseColor(0);
        expect(immutable.getPixel(3,2)==0xff113abb && writable.getPixel(3,2)==0,"independent");
        try { Bitmap.createBitmap(src,4,0,2,1); failures+="bounds"; } catch (IllegalArgumentException ok) {}
        try { Bitmap.createScaledBitmap(src,4,0,true); failures+="zero"; } catch (IllegalArgumentException ok) {}
        try { Bitmap.createBitmap(src,-1,0,1,1); failures+="negative"; } catch (IllegalArgumentException ok) {}
        try { immutable.setPixel(0,0,1); failures+="mutation"; } catch (IllegalStateException ok) {}
        src.recycle();
        expect(crop.getPixel(1,1)==0xff113abb,"after recycle");
    }
}
class Scaled extends Activity {
    class Card extends View {
        final Bitmap src = Bitmap.createBitmap(7,5,Config.ARGB_8888);
        final Bitmap crop, doubled;
        Card() {
            super(Scaled.this);
            Matrix m = new Matrix();
            m.setRotate(90);
            crop = Bitmap.createBitmap(src,2,1,4,3,m,false);
            doubled = Bitmap.createScaledBitmap(src,14,15,true);
            if (crop.getWidth()!=3 || crop.getHeight()!=4 || doubled.getWidth()!=14 || doubled.getHeight()!=15)
                throw new IllegalStateException("Affine output bounds");
        }
        @SuppressWarnings("deprecation")
        @Override protected void onDraw(Canvas dest) {
            Matrix mat = new Matrix();
            mat.setTranslate(4,8);
            dest.drawBitmap(crop,mat,null);
            if (!dest.getMatrix().isIdentity() || dest.getSaveCount()!=1)
                throw new IllegalStateException("Blit changed parent transform");
            dest.drawBitmap(doubled,50,60,null);
        }
    }
    public void onCreate(Bundle saved) { super.onCreate(saved); setContentView(new Card()); }
}
class Collect extends Probe {
    final Bitmap retained = make(2,2);
    int count;
    void check() {
        retained.setPixel(0,0,0xff2437af);
        title.setOnClickListener(v -> {
            for(int i=0;i<32;i++) make(2,2);
            int[] fill = new int[31000];
            fill[0] = ++count;
            if (retained.getPixel(0,0)==0xff2437af) title.setText("frame " + fill[0]);
        });
    }
}
class Excess extends Probe {
    void check() { make(4096,4096); }
}
class Icon extends Activity {
    class Badge extends View {
        final Bitmap icon = Bitmap.createBitmap(32,24,Config.ARGB_8888);
        Badge() { super(Icon.this); }
        @Override protected void onDraw(Canvas dest) {
            Canvas scratch = new Canvas(icon);
            Paint ink = new Paint();
            ink.setColor(0xff12be98);
            scratch.drawColor(0xff243780);
            scratch.save();
            scratch.translate(2,3);
            scratch.clipRect(0,0,13,15);
            scratch.drawRect(1,1,6,8,ink);
            Path route = new Path();
            route.moveTo(1,17); route.lineTo(3,8); route.lineTo(16,1); route.close();
            scratch.drawPath(route,ink);
            scratch.restore();
            scratch.save();
            scratch.clipRect(0,0,1,1);
            scratch.setBitmap(icon);
            if (scratch.getSaveCount()!=1 || !scratch.getClipBounds().equals(new Rect(0,0,32,24)))
                throw new IllegalStateException("Canvas was not reset");
            scratch.drawRect(8,9,14,13,ink);
            scratch.setBitmap(null);
            dest.drawBitmap(icon,null,new Rect(10,12,42,36),null);
            dest.drawBitmap(icon,50,60,null);
        }
    }
    public void onCreate(Bundle saved) { super.onCreate(saved); setContentView(new Badge()); }
}
`

let image
function dex() { return image ??= compileJava(source,26) }
function app(activity) { return {android:{activity,target:35},bundle:'example.raster',title:'Raster'} }
function launch(t,activity) {
  const session = runtime(dex(),activity)
  t.after(()=>session.guest.destroy())
  return session
}
const empty = {measure:()=>0,box(){},control(){},label(){}}

test('BitmapFactory decodes bounded byte array slices and Android color names and hex values',sdkTest,t=>{
  assert.deepEqual(launch(t,'Encoded').draw(),['ok'])
})
test('mutable ARGB bitmaps expose selected density, color space, size and Canvas rebinding',sdkTest,t=>{
  assert.deepEqual(launch(t,'Properties').draw(),['ok'])
})
test('pixel and signed-stride region transfers preserve ARGB order, offsets and isolation',sdkTest,t=>{
  assert.deepEqual(launch(t,'Pixels').draw(),['ok'])
})
test('invalid dimensions, strides, bounds, configs and recycling raise catchable guest exceptions',sdkTest,t=>{
  assert.deepEqual(launch(t,'Invalid').draw(),['ok'])
})
test('a shared imported PNG remains immutable and independent of ViewConfiguration',sdkTest,t=>{
  const resourceValues = new Map([[0x7f010002,{type:3,data:1,density:160,string:'res/drawable/icon.png'}]])
  const bytes = encode({width:2,height:1,data:new Uint8Array([3,4,7,255,24,74,188,255])})
  const labels=[]
  let reads=0
  const guest = openDex(dex(),app('Imported'),{...empty,label:s=>labels.push(s)},undefined,undefined,undefined,{
    resourceValues,resourceFile(){reads++;return bytes},
  })
  t.after(()=>guest.destroy())
  guest.configure(phone,false)
  guest.render()
  assert.deepEqual(labels,['ok'])
  assert.equal(reads,1)
})
test('bitmap allocations cannot cross the guest pixel budget',sdkTest,t=>{
  const guest = openDex(dex(),app('Excess'),empty)
  t.after(()=>guest.destroy())
  assert.throws(()=>guest.configure(phone,false),/raster allocation limit/)
})

test('collector releases unreachable raster slots while keeping live pixels available',sdkTest,t=>{
  const {draw,click} = launch(t,'Collect')
  assert.deepEqual(draw(),['ok'])
  for (let i=1;i<=8;i++) assert.deepEqual(click(),['frame '+i])
})
test('Canvas(Bitmap) sends actual operations to one private target before drawing it to the screen',sdkTest,t=>{
  const groups=[], events=[]
  const guest = openDex(dex(),app('Icon'),{
    ...empty,
    raster(op,id,x,y,w,h) { events.push([op,id,w,h]) },
    operation(code,words,scalars,label,target) {
      groups.push({code,target,words:[...words],values:[...scalars]})
    },
  })
  t.after(()=>{
    guest.destroy()
    assert.deepEqual(events.at(-1),[2,events[0][1],0,0])
  })
  guest.configure(phone,false)
  guest.render()
  const slot=events[0][1]
  assert.ok(slot>256 && slot<=0xffffffff)
  assert.deepEqual(events,[[1,slot,32,24],[3,slot,0,0],[3,slot,0,0]])
  assert.deepEqual(groups.filter(op=>op.target===slot).map(op=>op.code),[6,1,4,5,7,21,22,22,22,22,23,2,1,5,7])
  const screen=groups.filter(op=>op.target===0 && op.code===20)
  assert.deepEqual(screen.map(op=>op.words[8]),[slot,slot])
  assert.deepEqual(screen.map(op=>op.values.slice(0,8)),[
    [0,0,32,24,10,12,42,36],[0,0,32,24,50,60,82,84],
  ])
})
test('a host without a renderer never reports successful offscreen Canvas drawing',sdkTest,t=>{
  const {draw} = launch(t,'Icon')
  assert.throws(draw,/needs a Canvas host/)
})

test('copies preserve pixels, mutability, requested subsets and independent lifetimes',sdkTest,t=>{
  assert.deepEqual(launch(t,'Copies').draw(),['ok'])
})
test('scaled and rotated bitmap subsets use the real matrix, filter and save/restore commands',sdkTest,t=>{
  const transforms=[], blits=[], layers=[]
  const guest=openDex(dex(),app('Scaled'),{
    ...empty,
    raster(op,id) { if (op===1) layers.push(id) },
    operation(code,w,f,label,target) {
      if (code===4) transforms.push([target,...f.slice(0,6)].map(n=>n||0))
      if (code===20) blits.push([target,w[8],w[10],...f.slice(0,8)])
    },
  })
  t.after(()=>guest.destroy())
  guest.configure(phone,false)
  guest.render()
  const [src,crop,scaled]=layers
  assert.deepEqual(transforms,[
    [crop,0,1,-1,0,3,0],[scaled,2,0,0,3,0,0],[0,1,0,0,1,4,8],
  ])
  assert.deepEqual(blits,[
    [crop,src,0,2,1,6,4,0,0,4,3],[scaled,src,1,0,0,7,5,0,0,7,5],
    [0,crop,1,0,0,3,4,0,0,3,4],[0,scaled,1,0,0,14,15,50,60,64,75],
  ])
})

// Record the browser API boundary, including which canvas owns each save,
// transform, clip and image. The test runs the real DEX and bridge. It
// does not make rasterization or GPU-performance claims about the mock.
let script
async function browser(t,activity) {
  if (!script) {
    const entry = fileURLToPath(new URL('../web/dex.ts',import.meta.url))
    script = buildSync({entryPoints:[entry],bundle:true,format:'iife',globalName:'ui',write:false}).outputFiles[0].text
  }
  const surfaces = [], errors=[]
  class Outline {
    commands=[]
    moveTo(...args){this.commands.push(['move',...args])}
    lineTo(...args){this.commands.push(['line',...args])}
    closePath(){this.commands.push(['close'])}
  }
  function createElement() {
    const calls=[], text=[]
    let buffer
    const layer={calls,text,setAttribute(){},remove(){},getContext(){return ctx}}
    const pixels=()=>buffer??=new Uint8ClampedArray(layer.width*layer.height*4)
    const ctx = {
      canvas:layer,globalAlpha:1,stack:0,
      save(){this.stack++},restore(){assert.ok(this.stack>0);this.stack--},
      beginPath(){},rect(){},closePath(){},roundRect(){},arc(){},moveTo(){},lineTo(){},
      setTransform(...args){calls.push(['matrix',...args])},
      resetTransform(){},clearRect(){},
      fillRect(...args){calls.push(['fillRect',...args])},
      fill(shape){if(shape instanceof Outline)calls.push(['fill',...shape.commands])},
      stroke(){},clip(){calls.push(['clip'])},
      measureText(value){return {width:value.length*8}},fillText(value){text.push(value)},
      drawImage(image,...args){calls.push(['drawImage',surfaces.indexOf(image),...args])},
      createImageData(w,h){return {width:w,height:h,data:new Uint8ClampedArray(w*h*4)}},
      putImageData(frame,x,y){
        const width=frame.width*4
        for(let row=0;row<frame.height;row++)pixels().set(
          frame.data.subarray(row*width,(row+1)*width),((row+y)*layer.width+x)*4)
      },
      getImageData(x,y,w,h){
        const frame=this.createImageData(w,h)
        for(let row=0;row<h;row++) {
          const offset=((row+y)*layer.width+x)*4
          frame.data.set(pixels().subarray(offset,offset+w*4),row*w*4)
        }
        return frame
      },
    }
    surfaces.push(layer)
    return layer
  }
  const ui=runInNewContext(script+';ui',{document:{createElement},Path2D:Outline,
    queueMicrotask,TextEncoder,TextDecoder,performance,setTimeout,clearTimeout})
  const session=ui.dexActivity({
    app:app(activity),device:byId.get('pixel-7'),display:phone,dark:false,mount:{append(){}},
    ready(){},home(){},log(){},source(){},frame(){},error(message){errors.push(message)},
  },dex())
  t.after(()=>{
    session.dispose()
    for(const layer of surfaces.slice(1))assert.equal(layer.width*layer.height,0)
  })
  await Promise.resolve()
  assert.deepEqual(errors,[])
  return surfaces
}

test('web bridge isolates offscreen clip state and delivers the two guest blits to the panel',sdkTest,async t=>{
  const [screen,icon]=await browser(t,'Icon')
  assert.deepEqual([icon.width,icon.height],[32,24])
  assert.equal(screen.getContext().stack,0)
  assert.equal(icon.getContext().stack,1)
  assert.deepEqual(icon.calls.filter(c=>c[0]==='matrix'),[['matrix',1,0,0,1,2,3]])
  assert.deepEqual(icon.calls.filter(c=>c[0]==='fillRect'),[['fillRect',0,0,32,24]])
  assert.deepEqual(icon.calls.filter(c=>c[0]==='fill'),[
    ['fill',['move',1,17],['line',3,8],['line',16,1],['close']],
  ])
  assert.deepEqual(screen.calls.filter(c=>c[0]==='drawImage'),[
    ['drawImage',1,0,0,32,24,10,12,32,24],
    ['drawImage',1,0,0,32,24,50,60,32,24],
  ])
})
test('web bitmap transfers honor the guest readback including partial and reversed rows',sdkTest,async t=>{
  const [screen]=await browser(t,'Pixels')
  assert.ok(screen.text.includes('ok'))
})
