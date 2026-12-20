import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import { strToU8, zipSync } from 'fflate'
import { openDex } from '../runtime/android/dex.mjs'
import { readClassResource } from '../runtime/android/package.mjs'
import { compileJava, phone, sdkTest } from './dex-helpers.mjs'

// A precompiled copy of this SDK 35 probe can also run read-only under
// node --permission without launching javac or D8 from the test process.
const prebuilt = process.env.WEB_SIM_TEST_OKHTTP_SUPPORT_DEX
const options = prebuilt ? {} : sdkTest
const source = String.raw`
package probe;
import android.app.Activity;
import android.graphics.*;
import android.os.Bundle;
import android.view.View;
import android.widget.TextView;
import java.io.*;
import java.security.*;
import java.util.*;

public class Probe extends Activity {
    static int created;
    public interface Plugin { String value(); }
    public static class First implements Plugin {
        static String code = "A";
        public First() { created++; }
        public String value() { return code; }
    }
    public static class Second implements Plugin {
        public Second() { created++; }
        public String value() { return "B"; }
    }
    public static class Invalid implements Plugin {
        private Invalid() {}
        public String value() { return "bad"; }
    }
    public static class Broken implements Plugin {
        public Broken() { throw new IllegalArgumentException("constructor"); }
        public String value() { return "bad"; }
    }
    public static class Wrong {}
    String load() {
        ServiceLoader<Plugin> loader = ServiceLoader.load(Plugin.class, Plugin.class.getClassLoader());
        Iterator<Plugin> it = loader.iterator();
        if (!it.hasNext()) return "empty";
        String result = "" + created;
        Plugin first = it.next();
        result += first.value() + created;
        result += it.next().value() + created;
        if (it.hasNext()) return "duplicate";
        try { it.next(); return "next"; } catch (NoSuchElementException expected) {}
        if (loader.iterator().next() != first) return "identity";
        loader.reload();
        if (loader.iterator().next() == first) return "stale";
        return result + created;
    }
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        TextView v = new TextView(this);
        try { v.setText(load()); }
        catch (ServiceConfigurationError e) {
            v.setText(e.getCause() instanceof IllegalArgumentException ? "constructor" : "invalid");
        }
        setContentView(v);
    }
}

class Digests extends Activity {
    TextView label;
    int done, failures;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        label = new TextView(this);
        setContentView(label);
        for (int i=0; i<12; i++) {
            final int index = i;
            new Thread(new Runnable() {
                public void run() {
                    try {
                        MessageDigest d = MessageDigest.getInstance("SHA-256");
                        d.update((byte)17);
                        byte[] result;
                        try { result = d.digest(new byte[]{(byte)index}); }
                        catch (ProviderException failed) {
                            failures++;
                            result = d.digest(new byte[]{42});
                        }
                        if (result.length == 32) done++;
                        label.setText(done + "/" + failures);
                    } catch (Exception e) { label.setText("bad"); }
                }
            }).start();
        }
    }
}

class Images extends Activity {
    File file;
    void write(byte[] bytes) throws IOException {
        FileOutputStream output = new FileOutputStream(file);
        output.write(bytes);
        output.close();
    }
    String decode() throws Exception {
        file = new File(getCacheDir(), "cover");
        byte[] data = Base64.getDecoder().decode("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4XmN4yir4n/US138AEFID2zRCkNQAAAAASUVORK5CYII=");
        write(data);
        final ImageDecoder.Source source = ImageDecoder.createSource(file);
        Bitmap first = ImageDecoder.decodeBitmap(source,new ImageDecoder.OnHeaderDecodedListener() {
            public void onHeaderDecoded(ImageDecoder d, ImageDecoder.ImageInfo info, ImageDecoder.Source current) {
                if (current != source || info.getSize().getWidth()!=2 || info.getSize().getHeight()!=1) return;
                d.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
                d.setTargetSize(4,2);
                try { write(new byte[]{0,1}); } catch (IOException e) {}
            }
        });
        if (first.getWidth()!=4 || first.getHeight()!=2 || first.isMutable()) return "target";
        if (first.getPixel(0,0)!=0xffe50511 || first.getPixel(3,1)!=0xff05d20a) return "pixels";
        try { ImageDecoder.decodeBitmap(source); return "bad"; } catch (IOException expected) {}
        write(data);
        Bitmap display = ImageDecoder.decodeBitmap(source,new ImageDecoder.OnHeaderDecodedListener() {
            public void onHeaderDecoded(ImageDecoder d, ImageDecoder.ImageInfo info, ImageDecoder.Source source) {
                d.setAllocator(ImageDecoder.ALLOCATOR_HARDWARE);
            }
        });
        if (display.isMutable() || display.getConfig()!=Bitmap.Config.HARDWARE) return "config";
        try { display.getPixel(0,0); return "read"; } catch (IllegalStateException expected) {}
        file.delete();
        try { ImageDecoder.decodeBitmap(source); return "file"; } catch (FileNotFoundException expected) {}
        return "pixels-ok";
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        TextView label = new TextView(this);
        try { label.setText(decode()); } catch (Exception e) { label.setText("exception"); }
        setContentView(label);
    }
}

class Effects extends Activity {
    final RenderNode node = new RenderNode("composite");
    public void onCreate(Bundle state) {
        super.onCreate(state);
        node.setPosition(0,0,60,80);
        RecordingCanvas c = node.beginRecording();
        c.drawColor(0xff0000ff);
        c.drawColor(0x4400ff00);
        node.endRecording();
        setContentView(new View(this) {
            protected void onDraw(Canvas c) {
                RenderEffect a = RenderEffect.createBlurEffect(40,40,Shader.TileMode.CLAMP);
                if (!node.setRenderEffect(a) || node.setRenderEffect(a)) return;
                c.drawRenderNode(node);
                node.setRenderEffect(RenderEffect.createBlurEffect(10,10,Shader.TileMode.DECAL));
                c.drawRenderNode(node);
                if (!node.setRenderEffect(null) || node.setRenderEffect(null)) return;
                c.drawRenderNode(node);
            }
        });
    }
}
`
let dex
function launch(t,activity,services={},extra={}) {
  dex ??= prebuilt ? new Uint8Array(readFileSync(prebuilt)) : compileJava(source,28)
  const labels = []
  const guest = openDex(dex,{bundle:'probe.okhttp',title:'Probe',android:{activity:'probe.'+activity,target:35}},{
    measure:(s,n)=>s.length*n/2, box(){}, control(){}, label:s=>labels.push(s),...extra,
  },undefined,undefined,undefined,services)
  t.after(guest.close)
  guest.connectivity(false,false)
  guest.configure(phone,false)
  return {guest,draw(){labels.length=0;guest.render();return labels.join('')}}
}
const name = 'probe.Probe$'
const file = 'META-INF/services/'+name+'Plugin'
for (const [providers,expected] of [
  [undefined,'empty'], ['  # no entries\r\n','empty'],
  ['  '+name+'First # comment\r\n'+name+'Second\n'+name+'First\n','0A1B23'],
  ['../provider','invalid'], [name+'Missing','invalid'], [name+'Wrong','invalid'],
  [name+'Invalid','invalid'], [name+'Broken','constructor'],
]) {
  test('APK ServiceLoader · '+JSON.stringify(providers)+' → '+expected,options,t=>{
    const archive = zipSync(providers===undefined ? {} : {[file]:strToU8(providers)})
    const paths = []
    const {draw} = launch(t,'Probe',{classResource:path=>{
      paths.push(path)
      return readClassResource(archive,path)
    }})
    assert.equal(draw(),expected)
    assert.deepEqual(paths,expected==='0A1B23' ? [file,file] : [file])
  })
}

test('a failed SHA-256 worker releases its shared I/O slot and all queued digests complete exactly once',options,async t=>{
  const digest = crypto.subtle.digest.bind(crypto.subtle)
  const inputs = [], queue = []
  let active = 0, peak = 0
  t.mock.method(crypto.subtle,'digest',async (algorithm,input)=>{
    const bytes = Uint8Array.from(input)
    inputs.push([...bytes])
    peak = Math.max(peak,++active)
    try {
      await setImmediate()
      if (bytes[1]===5) throw new Error('injected digest provider failure')
      return await digest(algorithm,bytes)
    } finally { active-- }
  })
  const {guest,draw} = launch(t,'Digests',{update:action=>queue.push(action)})
  for (let i=0;i<500 && (active || queue.length);i++) {
    await setImmediate()
    for (const action of queue.splice(0)) action()
  }
  assert.equal(draw(),'12/1')
  assert.equal(peak,4)
  assert.deepEqual(inputs.filter(b=>b.length===2).sort((a,b)=>a[1]-b[1]),Array.from({length:12},(_,i)=>[17,i]))
  assert.deepEqual(inputs.filter(b=>b.length!==2),[[42]])
  assert.equal(queue.length,0)
  assert.equal(guest.wakeDelay(),0)
  assert.equal(active,0)
})

test('ImageDecoder snapshots private files, invokes guest headers and protects hardware bitmap pixels',options,t=>{
  assert.equal(launch(t,'Images').draw(),'pixels-ok')
})
test('RenderNode applies and clears a single CLAMP or DECAL blur around each subtree',options,t=>{
  const commands = []
  const {draw} = launch(t,'Effects',{},{
    operation(code,w,f){if (code===28) commands.push([code,f[0],f[1],w[2],f[3]])
      else if (code===29 || code===6) commands.push([code])},
  })
  draw()
  assert.deepEqual(commands,[[28,60,80,3,40],[6],[6],[29],[28,60,80,1,10],[6],[6],[29],[6],[6]])
})
