import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, runtime, sdkTest } from './dex-helpers.mjs'

// A single SDK compilation provides independent Activity entry points. Each
// test starts with a private VM and observes the guest's rendered TextView.
const source=String.raw`
import android.app.Activity;
import android.os.Bundle;
import android.view.View;
import android.widget.Button;
import android.widget.TextView;
import java.util.*;

abstract class Screen extends Activity {
    abstract String run();
    public void onCreate(Bundle state) {
        super.onCreate(state);
        TextView output = new TextView(this);
        output.setText(run());
        setContentView(output);
    }
}

// The collection owns its values in guest fields. It supplies a fresh
// snapshot through toArray(), including when the callback is inherited.
class Batch extends AbstractCollection<String> {
    int calls;
    final String[] data;
    Batch(String... data) { this.data = data; }
    public int size() { return data.length; }
    public Iterator<String> iterator() { return Arrays.asList(data).iterator(); }
    public Object[] toArray() {
        calls++;
        return Arrays.copyOf(data, data.length, Object[].class);
    }
}
class DerivedBatch extends Batch {
    DerivedBatch(String... data) { super(data); }
}
class Copies extends Screen {
    String run() {
        Batch input = new DerivedBatch("A", "B");
        List<String> list = new ArrayList<>(input);
        input.data[0] = "C";
        if (!list.addAll(input) || list.addAll(new Batch())) return "addAll";
        int copies = input.calls;
        Set<String> set = new LinkedHashSet<>(input);
        if (set.addAll(input) || !set.addAll(new Batch("B", "D", "D"))) return "set";
        return list.get(0) + list.get(1) + list.get(2) + list.get(3)
                + " " + list.size() + " " + set.size() + " " + copies;
    }
}
class VirtualBatch extends AbstractList<String> {
    int calls;
    public int size() { return 2; }
    public String get(int index) { return index == 0 ? "A" : "B"; }
    public Object[] toArray() {
        calls++;
        return new String[]{get(0), get(1)};
    }
}
class ListOverrides extends Screen {
    String run() {
        VirtualBatch virtual = new VirtualBatch();
        List<String> list = new ArrayList<>(virtual);
        if (!list.addAll(virtual)) return "missing override";
        return list.get(0) + list.get(1) + list.get(2) + list.get(3) + " " + virtual.calls;
    }
}
class ArraySubclass extends ArrayList<String> {
    int calls;
    String marker = "kept";
    public Object[] toArray() {
        calls++;
        return super.toArray();
    }
}
class SubclassFields extends Screen {
    String run() {
        ArraySubclass stored = new ArraySubclass();
        stored.add("C");
        stored.add("A");
        stored.add("B");
        // Java fields and zero-based list indices can have the same ID.
        // Updating either namespace must not read or overwrite the other.
        if (stored.calls != 0 || !"kept".equals(stored.marker)) return "field collision";
        List<String> copy = new ArrayList<>(stored);
        Collections.sort(stored);
        if (!copy.addAll(stored)) return "missing snapshot";
        stored.clear();
        return copy.get(0) + copy.get(3) + " " + stored.calls + " " + stored.marker + " " + stored.size();
    }
}
class RecordTable extends LinkedHashMap<String,ArraySubclass> {
    final Batch owner = new Batch("root");
    int updates;
}
class StorageButton extends Button {
    int presses;
    StorageButton(android.content.Context context) { super(context); }
}
class CollectionHeap extends Activity implements View.OnClickListener {
    final RecordTable table = new RecordTable();
    StorageButton button;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        ArraySubclass row = new ArraySubclass();
        row.marker = "row-" + table.size();
        row.add("Z");
        row.add("A");
        table.put("key", row);
        button = new StorageButton(this);
        button.setAllCaps(false);
        button.setText("Ready");
        button.setOnClickListener(this);
        setContentView(button);
    }
    public void onClick(View view) {
        ArraySubclass row = table.get("key");
        for (int i = 0; i < 64; i++) {
            List<String> copy = new ArrayList<>(row);
            Collections.sort(copy);
            if (!"A".equals(copy.get(0))) {
                button.setText("bad copy");
                return;
            }
        }
        table.updates++;
        // Device layout writes both dimensions on every render. Neither
        // that work nor heap compaction may replace a view subclass field.
        if (++button.presses != table.updates) {
            button.setText("lost field");
            return;
        }
        button.setText(table.owner.data[0] + " " + table.updates + " " + row.marker
                + " " + row.get(0) + " " + row.calls);
    }
}
class Matrix extends AbstractCollection<String[]> {
    final String[][] rows = {{"A", "B"}, {"C", "D"}};
    public int size() { return rows.length; }
    public Iterator<String[]> iterator() { return Arrays.asList(rows).iterator(); }
    public Object[] toArray() { return rows.clone(); }
}
class ArrayElements extends Screen {
    String run() {
        Matrix grid = new Matrix();
        List<String[]> rows = new ArrayList<>(grid);
        rows.addAll(grid);
        grid.rows[0][0] = "L";
        return rows.get(0)[0] + rows.get(1)[1] + rows.get(2)[0] + rows.get(3)[1];
    }
}
class ArrayCopies extends Screen {
    String run() {
        Object[] raw = {"first", "second"};
        String[] words = Arrays.copyOf(raw, 4, String[].class);
        Object[] shorter = Arrays.copyOf(words, 1, Object[].class);
        String[] normal = Arrays.copyOf(words, 2);
        raw[0] = "changed";
        words[1] = "after";
        if (words.getClass() != String[].class || shorter.getClass() != Object[].class
                || normal.getClass() != String[].class || words.length != 4
                || words[2] != null || words[3] != null || shorter.length != 1) return "array types";
        shorter[0] = new Object();
        short[] s = Arrays.copyOf(new short[]{-9, 3}, 1);
        char[] c = Arrays.copyOf(new char[]{65535}, 2);
        float[] f = Arrays.copyOf(new float[]{-0.25f}, 2);
        double[] d = Arrays.copyOf(new double[]{7.125}, 2);
        boolean[] b = Arrays.copyOf(new boolean[]{true}, 2);
        if (s[0] != -9 || s.length != 1 || c[0] != 65535 || c[1] != 0
                || f[0] != -0.25f || f[1] != 0 || d[0] != 7.125 || d[1] != 0
                || !b[0] || b[1]) return "primitive copies";
        return words[0] + " " + normal[1] + " " + words[1];
    }
}
class SetValues extends Screen {
    String run() {
        String[] source = {"A", "B"};
        List<String> view = Arrays.asList(source);
        List<String> copy = new ArrayList<>(view);
        String a = view.set(0, "V");
        String b = copy.set(1, "L");
        if (copy.set(0, null) != a || copy.set(0, "C") != null) return "previous value";
        source[1] = "R";
        return a + b + " " + source[0] + view.get(1) + " " + copy.get(0) + copy.get(1);
    }
}
class NaturalOrder extends Screen {
    String run() {
        String[] words = {"z", "🌿", "ab", "a", "a\u0000", "\ue000", "", "A"};
        List<String> view = Arrays.asList(words);
        Collections.sort(view);
        Integer[] keys = {Integer.MAX_VALUE, 7, -20, Integer.MIN_VALUE, 0, 7};
        Collections.sort(Arrays.asList(keys), null);
        if (keys[0] != Integer.MIN_VALUE || keys[1] != -20 || keys[2] != 0 ||
                keys[3] != 7 || keys[4] != 7 || keys[5] != Integer.MAX_VALUE) return "integer";
        List<Integer> small = new ArrayList<>();
        Collections.sort(small);
        small.add(-1);
        Collections.sort(small);
        if (small.size() != 1 || small.get(0) != -1) return "small";
        String result = "";
        for (int i = 0; i < words.length; i++) result += "[" + words[i] + "]";
        return result;
    }
}
class BoxedOrder extends Screen {
    String run() {
        List<Long> values = Arrays.asList(Long.MAX_VALUE, 0L, Long.MIN_VALUE, -1L, 1L);
        List<Boolean> flags = Arrays.asList(true, true, false, true, false);
        Collections.sort(values);
        Collections.sort(flags);
        if (values.get(0) != Long.MIN_VALUE || values.get(1) != -1L || values.get(2) != 0L
                || values.get(3) != 1L || values.get(4) != Long.MAX_VALUE) return "long";
        if (flags.get(0) || flags.get(1) || !flags.get(2) || !flags.get(3) || !flags.get(4)) return "boolean";
        return "ordered";
    }
}
class Item implements Comparable<Item> {
    final String name;
    final int key;
    Item(String name, int key) { this.name = name; this.key = key; }
    public int compareTo(Item other) {
        if (key == other.key) return 0;
        return key < other.key ? Integer.MIN_VALUE : Integer.MAX_VALUE;
    }
    static Item[] sample() {
        return new Item[]{new Item("a",2), new Item("b",1), new Item("c",2),
                          new Item("d",0), new Item("e",1), new Item("f",2)};
    }
    static String names(List<Item> values) {
        String result = "";
        for (int i = 0; i < values.size(); i++) result += values.get(i).name;
        return result;
    }
}
class Reverse implements Comparator<Item> {
    int calls;
    public int compare(Item a, Item b) {
        calls++;
        return b.compareTo(a);
    }
}
class StableOrder extends Screen {
    String run() {
        Item[] raw = Item.sample();
        List<Item> ascending = new ArrayList<>(Arrays.asList(raw));
        Collections.sort(ascending);
        Reverse cmp = new Reverse();
        Collections.sort(Arrays.asList(raw), cmp);
        if (cmp.calls == 0) return "no comparator";
        return Item.names(ascending) + " " + Item.names(Arrays.asList(raw));
    }
}
class NestedBatch extends Batch {
    public Object[] toArray() {
        calls++;
        List<String> inner = new ArrayList<>(new Batch("B", "A"));
        Collections.sort(inner);
        return inner.toArray();
    }
}
class NestedCompare implements Comparator<Item> {
    final NestedBatch nested = new NestedBatch();
    public int compare(Item a, Item b) {
        List<String> letters = new ArrayList<>(nested);
        List<Item> inner = Arrays.asList(Item.sample());
        Collections.sort(inner, new Reverse());
        if (!"A".equals(letters.get(0)) || !"acfbed".equals(Item.names(inner))) {
            throw new IllegalStateException("nested state");
        }
        return a.compareTo(b);
    }
}
class Nested extends Screen {
    String run() {
        NestedCompare cmp = new NestedCompare();
        List<Item> outer = new ArrayList<>(Arrays.asList(Item.sample()));
        Collections.sort(outer, cmp);
        return cmp.nested.calls > 1 ? Item.names(outer) : "callbacks missing";
    }
}
class FailingBatch extends Batch {
    public Object[] toArray() { throw new IllegalStateException("copy"); }
}
class FailingCompare implements Comparator<Item> {
    int count;
    public int compare(Item a, Item b) {
        count++;
        if (count == 3) throw new IllegalArgumentException("sort");
        return a.compareTo(b);
    }
}
class Throwing extends Screen {
    String run() {
        String result = "";
        List<String> list = new ArrayList<>();
        list.add("before");
        try {
            list.addAll(new FailingBatch());
            return "copy did not throw";
        } catch (IllegalStateException expected) {
            result += expected.getMessage() + " " + list.size() + " " + list.get(0);
        }
        Item[] source = Item.sample();
        List<Item> dest = Arrays.asList(source);
        try {
            Collections.sort(dest, new FailingCompare());
            return "sort did not throw";
        } catch (IllegalArgumentException expected) {
            result += " " + expected.getMessage() + " " + Item.names(Arrays.asList(source));
        }
        // A failed callback must not leave a continuation on the caller.
        list.addAll(new Batch("after"));
        Collections.sort(dest);
        return result + " " + list.get(1) + " " + Item.names(dest);
    }
}
class NestedFailure implements Comparator<Item> {
    public int compare(Item a, Item b) {
        try {
            new ArrayList<>(new FailingBatch());
            return 0;
        } catch (IllegalStateException expected) {
            if (!"copy".equals(expected.getMessage())) throw expected;
        }
        List<Item> inner = new ArrayList<>(Arrays.asList(Item.sample()));
        Collections.sort(inner, new FailingCompare());
        return 1;
    }
}
class Unwind extends Screen {
    String run() {
        List<Item> outer = new ArrayList<>(Arrays.asList(Item.sample()));
        try {
            Collections.sort(outer, new NestedFailure());
            return "nested sort did not throw";
        } catch (IllegalArgumentException expected) {
            String before = Item.names(outer);
            Collections.sort(outer, new Reverse());
            return expected.getMessage() + " " + before + " " + Item.names(outer);
        }
    }
}
`

let dex
function render(name) {
  const { guest, draw } = runtime(dex ??= compileJava(source),name)
  try { return draw() }
  finally { guest.destroy() }
}

test('ArrayList copies an inherited guest collection snapshot and addAll reports changes',sdkTest,()=>{
  assert.deepEqual(render('Copies'),['ABCB 4 3 2'])
})
test('a guest AbstractList supplies its own snapshot to ArrayList and addAll',sdkTest,()=>{
  assert.deepEqual(render('ListOverrides'),['ABAB 2'])
})
test('guest list subclass fields survive indexed writes, overridden toArray, sort and clear',sdkTest,()=>{
  assert.deepEqual(render('SubclassFields'),['CA 2 kept 0'])
})
test('collection elements and guest instance fields remain distinct across repeated heap collections',sdkTest,t=>{
  const { guest, draw, click } = runtime(dex ??= compileJava(source),'CollectionHeap')
  t.after(()=>guest.destroy())
  assert.deepEqual(draw(),['Ready'])
  // More than 4,096 objects are allocated in total. Each event builds
  // 64 temporary lists, their arrays and their private sorting jobs.
  for (let i = 1; i <= 32; i++) {
    assert.deepEqual(click(),[`root ${i} row-0 Z ${i*64}`])
  }
})
test('a guest toArray can return a covariant array whose elements are themselves arrays',sdkTest,()=>{
  assert.deepEqual(render('ArrayElements'),['LDLD'])
})
test('Arrays.copyOf honors an explicit component type, truncation and default primitive padding',sdkTest,()=>{
  assert.deepEqual(render('ArrayCopies'),['first second after'])
})
test('List.set returns previous values and preserves backing-array aliasing',sdkTest,()=>{
  assert.deepEqual(render('SetValues'),['AB VR CL'])
})
test('natural ordering uses signed integers and Java UTF-16 strings, including prefixes',sdkTest,()=>{
  assert.deepEqual(render('NaturalOrder'),['[][A][a][a\0][ab][z][🌿][\ue000]'])
})
test('natural ordering preserves all 64 bits of a boxed Long and orders false before true',sdkTest,()=>{
  assert.deepEqual(render('BoxedOrder'),['ordered'])
})
test('Collections.sort invokes Comparable and Comparator bridge methods and preserves ties',sdkTest,()=>{
  assert.deepEqual(render('StableOrder'),['dbeacf acfbed'])
})
test('a guest comparator can itself copy a guest collection and start a nested guest sort',sdkTest,()=>{
  assert.deepEqual(render('Nested'),['dbeacf'])
})
test('caught copy and sort failures preserve the destination and allow later callbacks',sdkTest,()=>{
  assert.deepEqual(render('Throwing'),['copy 1 before sort abcdef after dbeacf'])
})
test('exceptions can be caught inside a comparator or unwind through two guest sorts',sdkTest,()=>{
  assert.deepEqual(render('Unwind'),['sort abcdef acfbed'])
})
