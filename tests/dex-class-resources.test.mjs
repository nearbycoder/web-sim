import test from 'node:test'
import assert from 'node:assert/strict'
import { zipSync, strToU8 } from 'fflate'
import { readClassResource } from '../runtime/android/package.mjs'
import { compileJava, javaFixture, runtime, sdkTest } from './dex-helpers.mjs'

const path = 'example/catalog/models.json'
const sample = '{"model":"café 🛶"}'
const data = strToU8(sample)

test('classpath members are bounded, exact, independent and scoped to the provided APK', () => {
  const a = zipSync({[path]:data, empty:new Uint8Array(), full:new Uint8Array(262144), over:new Uint8Array(262145)})
  const b = zipSync({[path]:strToU8('other application')},{level:0})
  const first = readClassResource(a,path)
  assert.deepEqual(first,data)
  first.fill(0)
  assert.deepEqual(readClassResource(b.buffer,path),strToU8('other application'))
  assert.deepEqual(readClassResource(a,path),data)
  assert.equal(readClassResource(a,'empty').length,0)
  assert.equal(readClassResource(a,'full').length,262144)
  assert.equal(readClassResource(a,'over'),undefined)
  assert.equal(readClassResource(a,path.toUpperCase()),undefined)
  assert.equal(readClassResource(a,'models.json'),undefined)
  assert.equal(readClassResource(null,path),undefined)
  assert.equal(readClassResource(a,null),undefined)
})

test('classpath lookup refuses ambiguous names, local-header disagreement and damaged content', () => {
  for (const bad of ['../name','a/../x','./a','name/.','folder/','a//b','/root','C:/tmp','a\\b','\0x','a\rb','a'.repeat(1025)]) {
    assert.equal(readClassResource(zipSync({[bad]:data}),bad),undefined,bad)
  }
  const zip = zipSync({file:data},{level:0})
  for (const offset of [6,8,14,18,22,26,30,34]) {
    const broken = zip.slice()
    broken[offset] ^= 1
    assert.equal(readClassResource(broken,'file'),undefined,'offset '+offset)
  }
  const dupe = zipSync({file:data,copy:data},{level:0})
  for (let i=0;i<dupe.length-3;i++) {
    if (dupe[i]===99 && dupe[i+1]===111 && dupe[i+2]===112 && dupe[i+3]===121) dupe.set(strToU8('file'),i)
  }
  assert.equal(readClassResource(dupe,'file'),undefined)
  assert.deepEqual(readClassResource(zip,'file'),data)
})

const program = String.raw`
package example.catalog;
import android.app.Activity;
import android.app.Application;
import android.os.Bundle;
import android.widget.TextView;
import java.io.*;

class Probe extends Activity {
    static String read(InputStream input) throws Exception {
        if (input == null) return "missing";
        Reader source = new InputStreamReader(input, "UTF-8");
        StringWriter target = new StringWriter();
        char[] buffer = new char[5];
        int n;
        while ((n = source.read(buffer, 1, 3)) != -1) target.write(buffer, 1, n);
        source.close();
        return target.toString();
    }
    String load() throws Exception {
        ClassLoader loader = Probe.class.getClassLoader();
        if (getClassLoader() != loader || getApplicationContext().getClassLoader() != loader) return "wrong loader";
        StringBuilder b = new StringBuilder();
        b.append(read(Probe.class.getResourceAsStream("models.json")));
        b.append(read(Probe[][].class.getResourceAsStream("models.json")));
        b.append(read(Probe.class.getResourceAsStream("/root.txt")));
        b.append(read(loader.getResourceAsStream("root.txt")));
        b.append(read(loader.getResourceAsStream("/root.txt")));
        b.append(read(Probe.class.getResourceAsStream("../root.txt")));
        return b.toString();
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        TextView t = new TextView(this);
        try { t.setText(load()); } catch (Exception e) { t.setText("exception"); }
        setContentView(t);
    }
}
class ParseCatalog extends Application {
    static int n;
    public void onCreate() {
        super.onCreate();
        InputStream stream = Probe.class.getResourceAsStream("models.json");
        while (n < 125000) n++;
    }
}
class DecodeCatalog extends Application {
    public void onCreate() {
        super.onCreate();
        InputStream stream = Probe.class.getResourceAsStream("models.json");
        int[] buffer = new int[4096];
        for (int i = 0; i < 620; i++) System.arraycopy(buffer,0,buffer,0,buffer.length);
        while (ParseCatalog.n < 195000) ParseCatalog.n++;
    }
}
class ReopenCatalog extends Application {
    public void onCreate() {
        super.onCreate();
        for (int i = 0; i < 50; i++) {
            InputStream stream = Probe.class.getResourceAsStream("models.json");
            int n = 0;
            while (n < 35000) n++;
            ParseCatalog.n = n;
        }
    }
}
class ParsingActivity extends Probe {
    String load() {
        InputStream stream = Probe.class.getResourceAsStream("models.json");
        int n = 0;
        while (n < 125000) n++;
        return String.valueOf(n);
    }
}
class EmptyActivity extends Probe {
    String load() { return String.valueOf(ParseCatalog.n); }
}
`
let fixture
function launch(name,load,application) {
  fixture ??= compileJava(program)
  return runtime(fixture,'example.catalog.'+name,{
    application:application && 'example.catalog.'+application, classResource:load
  })
}

test('D8 Class and array names resolve against the package, ClassLoader uses the APK root',sdkTest,t=>{
  const archive = zipSync({[path]:data,'root.txt':strToU8('ROOT')})
  const v = launch('Probe',p=>readClassResource(archive,p))
  t.after(()=>v.guest.close())
  assert.deepEqual(v.draw(),[sample+sample+'ROOTROOTmissingmissing'])
  const noArchive = launch('Probe',undefined)
  t.after(()=>noArchive.guest.close())
  assert.deepEqual(noArchive.draw(),['missing'.repeat(6)])
})

test('decoder instruction allowance is bounded and expires before Activity construction',sdkTest,t=>{
  const read = () => new Uint8Array(16384)
  const v = launch('EmptyActivity',read,'ParseCatalog')
  t.after(()=>v.guest.close())
  assert.deepEqual(v.draw(),['125000'])
  assert.throws(()=>launch('EmptyActivity',()=>undefined,'ParseCatalog'),/DEX instruction limit/)
  assert.throws(()=>launch('EmptyActivity',read,'ReopenCatalog'),/DEX instruction limit/)
  assert.throws(()=>launch('ParsingActivity',read,'ParseCatalog'),/DEX instruction limit/)
  assert.throws(()=>launch('ParsingActivity',read),/DEX instruction limit/)
})

test('class startup pays for both decoder loops and bulk copies in proportion to available bytes',sdkTest,t=>{
  const v = launch('EmptyActivity',()=>new Uint8Array(25459),'DecodeCatalog')
  t.after(()=>v.guest.close())
  assert.deepEqual(v.draw(),['195000'])
  assert.throws(()=>launch('EmptyActivity',()=>new Uint8Array(1024),'DecodeCatalog'),/DEX work limit/)
})

const checks = String.raw`
class Checks {
    static String breaks() throws Exception {
        BufferedReader r = new BufferedReader(new StringReader("a\r\nb\rc\n\n📝\r🍏\nend"),2);
        StringBuilder out = new StringBuilder();
        String s;
        while ((s = r.readLine()) != null) out.append("[").append(s).append("]");
        return out.append(r.readLine()).toString();
    }
    static String marks() throws Exception {
        byte[] raw = "A🌐éB".getBytes("UTF-8");
        BufferedReader r = new BufferedReader(new InputStreamReader(new ByteArrayInputStream(raw)),2);
        int a = r.read(), hi = r.read();
        r.mark(5);
        int lo = r.read();
        long n = r.skip(1L);
        int b = r.read();
        r.reset();
        return a+"/"+hi+"/"+lo+"/"+n+"/"+b+"/"+r.read()+"/"+r.read()+"/"+r.skip(Long.MAX_VALUE)+"/"+r.read();
    }
    static String bom() throws Exception {
        byte[] raw = {(byte)255,(byte)254,88,0,61,(byte)216,11,(byte)222,89,0};
        BufferedReader r = new BufferedReader(new InputStreamReader(new ByteArrayInputStream(raw),"UTF-16"));
        r.mark(16);
        String a = r.readLine();
        r.reset();
        return a+"/"+r.readLine()+"/"+r.readLine();
    }
    static String copy() throws Exception {
        Reader r = new StringReader("AΩ🌊Z");
        char[] v = new char[5];
        int n = r.read(v,0,5);
        StringWriter w = new StringWriter(1);
        w.write('!');
        w.write(v);
        String before = w.toString();
        w.write("first",1,2);
        w.write(v,1,3);
        w.close();
        w.write("done");
        return before+"/"+w.toString()+"/"+n+"/"+r.read(v,5,0)+"/"+r.read(v);
    }
    static String faults() throws Exception {
        BufferedReader r = new BufferedReader(new StringReader("abc"));
        int count = 0;
        try { r.reset(); } catch (IOException expected) { count++; }
        try { r.skip(-1); } catch (IllegalArgumentException expected) { count++; }
        try { r.mark(-1); } catch (IllegalArgumentException expected) { count++; }
        try { r.read(new char[2],1,2); } catch (IndexOutOfBoundsException expected) { count++; }
        try { new StringWriter().write(new char[2],-1,1); } catch (IndexOutOfBoundsException expected) { count++; }
        try { new InputStreamReader(new ByteArrayInputStream(new byte[0]),"unavailable-x"); }
        catch (UnsupportedEncodingException expected) { count++; }
        r.close(); r.close();
        try { r.readLine(); } catch (IOException expected) { count++; }
        return ""+count;
    }
}
`
const names = ['breaks','marks','bom','copy','faults']
let comparison
for (const [i,name] of names.entries()) test('D8 reader and writer agree with the JDK on '+name,sdkTest,t=>{
  comparison ??= javaFixture({imports:'import java.io.*;',checks,names})
  const v = runtime(comparison.dex,'Check'+name)
  t.after(()=>v.guest.close())
  assert.deepEqual(v.draw(),[comparison.expected[i]])
})
