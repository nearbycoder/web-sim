import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, runtime, sdkTest } from './dex-helpers.mjs'

const cases = [
  ['LongValues','SparseLongArray preserves both long register words and sorted signed keys',`
    SparseLongArray a = new SparseLongArray(0);
    if (a.size() != 0 || a.get(7) != 0L || a.get(1,Long.MAX_VALUE) != Long.MAX_VALUE) return "default";
    a.append(7,Long.MAX_VALUE);
    a.put(-3,Long.MIN_VALUE);
    a.append(0,-5000000001L);
    a.put(Integer.MIN_VALUE,0x123456789abcdefL);
    a.append(Integer.MAX_VALUE,-1L);
    if (a.size() != 5 || a.keyAt(0) != Integer.MIN_VALUE || a.keyAt(1) != -3 || a.keyAt(2) != 0
        || a.keyAt(3) != 7 || a.keyAt(4) != Integer.MAX_VALUE) return "order";
    if (a.valueAt(0) != 0x123456789abcdefL || a.valueAt(1) != Long.MIN_VALUE
        || a.get(0,15) != -5000000001L || a.get(7) != Long.MAX_VALUE) return "wide";
    a.append(0,4L);
    if (a.indexOfValue(4L) != 2 || a.indexOfValue(-5000000001L) != -1 || a.indexOfKey(7) != 3
        || a.indexOfKey(1) >= 0 || a.size() != 5) return "replace";
    a.delete(0); a.delete(0); a.removeAt(0);
    if (a.size() != 3 || a.keyAt(0) != -3 || a.get(0,99L) != 99L) return "erase";
    a.clear(); a.append(42,9000000000L);
    if (a.size() != 1 || a.keyAt(0) != 42 || a.get(42) != 9000000000L) return "clear";
    SparseLongArray b = a.clone(); b.put(-1,Long.MIN_VALUE);
    if (a.size() != 1 || !"{-1=-9223372036854775808, 42=9000000000}".equals(b.toString())) return "clone";
  `],
  ['IntegerValues','SparseIntArray grows from a nonzero capacity and replaces without shifting keys',`
    SparseIntArray a = new SparseIntArray(3);
    if (a.get(0) != 0 || a.get(0,-12) != -12 || a.indexOfKey(1) >= 0) return "empty";
    for (int i=0;i<257;i++) {
        int key = (i*113)%257-128;
        a.append(key,3*key);
    }
    for (int i=0;i<257;i++) {
        int key = i-128;
        if (a.keyAt(i) != key || a.valueAt(i) != 3*key || a.get(key) != 3*key
            || a.indexOfKey(key) != i) return "ordered";
    }
    a.put(20,0); a.setValueAt(0,Integer.MIN_VALUE);
    if (a.size() != 257 || a.indexOfValue(Integer.MIN_VALUE) != 0 || a.indexOfValue(0) != 128) return "index";
    SparseIntArray b = a.clone();
    a.removeAt(0); b.put(40,7); b.delete(20);
    if (a.get(40) != 120 || b.get(40) != 7 || b.indexOfKey(20) >= 0 || a.get(20,99) != 0) return "independent";
    b.clear();
    if (b.size() != 0 || !"{}".equals(b.toString()) || a.size() != 256) return "clear";
  `],
  ['BooleanValues','SparseBooleanArray distinguishes false from absent and compares logical contents',`
    SparseBooleanArray a = new SparseBooleanArray();
    if (a.get(1) || !a.get(1,true)) return "default";
    a.append(2,false); a.put(-1,true); a.append(9,true);
    if (a.get(2,true) || !a.valueAt(0) || a.keyAt(0) != -1 || a.indexOfValue(false) != 1) return "lookup";
    SparseBooleanArray b = a.clone();
    if (!b.equals(a) || b.hashCode() != a.hashCode() || b.equals(null)) return "equals";
    b.setValueAt(1,true); b.delete(-1); b.removeAt(1);
    if (b.size() != 1 || b.equals(a) || !b.get(2) || a.get(2)) return "independent";
    if (!"{-1=true, 2=false, 9=true}".equals(a.toString())) return "text";
  `],
  ['References','SparseArray stores null, compares by identity for lookup and supports range deletion',`
    String first = "item4";
    String equal = new String(new char[]{'i','t','e','m','4'});
    SparseArray<String> a = new SparseArray<>(), b = new SparseArray<>(2);
    a.put(4,first); a.append(8,null); a.set(-9,"start");
    if (first == equal || a.indexOfValue(equal) != -1 || a.indexOfValue(first) != 1) return "identity";
    if (!a.contains(8) || a.get(8,"missing") != null || a.contains(7)
        || !"missing".equals(a.get(7,"missing")) || a.indexOfValue(null) != 2) return "absent";
    b.put(-9,"start"); b.set(4,equal); b.append(8,null);
    if (!a.contentEquals(b) || a.contentHashCode() != b.contentHashCode()) return "content";
    SparseArray<String> c = a.clone();
    if (c.get(4) != first) return "shallow clone";
    c.setValueAt(1,"new"); c.put(7,"middle"); c.put(13,"tail");
    c.removeAtRange(1,2);
    if (c.size() != 3 || c.keyAt(0) != -9 || c.keyAt(1) != 8 || c.keyAt(2) != 13) return "range";
    c.removeAtRange(2,99); c.remove(-9); c.delete(8);
    if (c.size() != 0 || a.contentEquals(c) || a.valueAt(1) != first) return "remove";
    if (!"{-9=start, 4=item4, 8=null}".equals(a.toString())) return "text";
  `],
  ['WideKeys','LongSparseArray keeps distinct 64-bit signed keys and nullable object defaults',`
    LongSparseArray<String> a = new LongSparseArray<>(1);
    a.append(Long.MAX_VALUE,"max"); a.append(Long.MIN_VALUE,"min");
    a.put(0x100000001L,"wide"); a.put(-0x100000001L,"negative"); a.append(1L,null);
    if (a.keyAt(0) != Long.MIN_VALUE || a.keyAt(1) != -0x100000001L || a.keyAt(2) != 1L
        || a.keyAt(3) != 0x100000001L || a.keyAt(4) != Long.MAX_VALUE) return "order";
    if (a.get(1L,"absent") != null || a.get(2) != null || !"absent".equals(a.get(2,"absent"))
        || !"wide".equals(a.get(0x100000001L)) || a.indexOfValue(null) != 2) return "values";
    LongSparseArray<String> b = a.clone();
    b.remove(Long.MAX_VALUE); b.delete(-0x100000001L); b.setValueAt(0,"other"); b.removeAt(1);
    if (b.size() != 2 || b.indexOfKey(0x100000001L) != 1 || !"other".equals(b.valueAt(0))
        || !"min".equals(a.get(Long.MIN_VALUE))) return "independent";
    if (!"{-9223372036854775808=other, 4294967297=wide}".equals(b.toString())) return "text";
  `],
  ['Invalid','sparse index failures are catchable in the guest and leave prior entries intact',`
    SparseIntArray a = new SparseIntArray(1);
    a.put(-1,4);
    try { new SparseIntArray(-1); return "capacity"; } catch (NegativeArraySizeException ok) {}
    try { a.keyAt(-1); return "negative"; } catch (ArrayIndexOutOfBoundsException ok) {}
    try { a.valueAt(1); return "past end"; } catch (IndexOutOfBoundsException ok) {}
    try { a.setValueAt(1,9); return "store"; } catch (IndexOutOfBoundsException ok) {}
    try { a.removeAt(-1); return "remove"; } catch (IndexOutOfBoundsException ok) {}
    if (a.size() != 1 || a.get(-1) != 4) return "contents";
  `],
]

let dex
const source = `
import android.app.Activity;
import android.os.Bundle;
import android.util.LongSparseArray;
import android.util.SparseArray;
import android.util.SparseBooleanArray;
import android.util.SparseIntArray;
import android.util.SparseLongArray;
import android.widget.Button;
import android.widget.TextView;
import java.lang.ref.WeakReference;
abstract class Screen extends Activity {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        TextView output = new TextView(this);
        output.setText(probe());
        setContentView(output);
    }
    abstract String probe();
}
${cases.map(([name,,body])=>`class ${name} extends Screen { String probe() { ${body} return "ok"; } }`).join('\n')}
class Retained extends Activity {
    SparseArray<StringBuilder> items = new SparseArray<>(8);
    LongSparseArray<StringBuilder> other = new LongSparseArray<>();
    SparseLongArray counts = new SparseLongArray();
    WeakReference<StringBuilder> gone;
    Object churn;
    int clicks;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        items.put(1,new StringBuilder("first").append(1));
        items.put(2,new StringBuilder("removed"));
        gone = new WeakReference<>(items.get(2));
        items.delete(2);
        other.put(Long.MIN_VALUE,new StringBuilder("second").append(2));
        counts.put(-1,Long.MAX_VALUE);
        Button b = new Button(this);
        b.setAllCaps(false); b.setText("start");
        b.setOnClickListener(v -> {
            b.setText(items.get(1).toString()+"/"+other.get(Long.MIN_VALUE).toString()+"/"
                +(counts.get(-1)==Long.MAX_VALUE)+"/"+(gone.get()==null)+"/"+(++clicks));
            items.put(clicks+2,new StringBuilder("next"));
            counts.put(clicks,Long.MIN_VALUE+clicks);
            for (int i=0;i<720;i++) churn=new Object();
        });
        setContentView(b);
        for (int i=0;i<720;i++) churn=new Object();
    }
}
`
for (const [activity,title] of cases) test(title,sdkTest,t=>{
  const app = runtime(dex ??= compileJava(source),activity)
  t.after(()=>app.guest.destroy())
  assert.deepEqual(app.draw(),['ok'])
})

test('sparse storage survives guest heap compaction and released values are collectible',sdkTest,t=>{
  const {guest,draw,click} = runtime(dex ??= compileJava(source),'Retained')
  t.after(()=>guest.destroy())
  assert.deepEqual(draw(),['start'])
  for (let i=1;i<=12;i++) assert.deepEqual(click(),['first1/second2/true/true/'+i])
})
