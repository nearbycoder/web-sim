import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, runtime, sdkTest } from './dex-helpers.mjs'

const source = `
import android.app.Activity;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.widget.TextView;
import java.util.*;

class GuestSet implements Set<String> {
    Object[] values;
    int calls;
    GuestSet(Object... items) { values = items; }
    public Object[] toArray() { calls++; return values; }
    public int size() { return values.length; }
    public boolean isEmpty() { return values.length == 0; }
    public <T> T[] toArray(T[] dest) { throw new UnsupportedOperationException(); }
    public Iterator<String> iterator() { throw new UnsupportedOperationException(); }
    public boolean contains(Object item) { throw new UnsupportedOperationException(); }
    public boolean containsAll(Collection<?> c) { throw new UnsupportedOperationException(); }
    public boolean remove(Object item) { throw new UnsupportedOperationException(); }
    public boolean removeAll(Collection<?> c) { throw new UnsupportedOperationException(); }
    public boolean retainAll(Collection<?> c) { throw new UnsupportedOperationException(); }
    public void clear() { throw new UnsupportedOperationException(); }
    public boolean add(String item) { throw new UnsupportedOperationException(); }
    public boolean addAll(Collection<? extends String> c) { throw new UnsupportedOperationException(); }
}
class BadSet extends GuestSet {
    public Object[] toArray() { throw new IllegalArgumentException("rejected"); }
}
class GuestPreferences extends Activity {
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        SharedPreferences p = getSharedPreferences("local", MODE_PRIVATE);
        GuestSet empty = new GuestSet();
        GuestSet input = new GuestSet("first", "second");
        SharedPreferences.Editor editor = p.edit().putStringSet("empty",empty).putStringSet("items",input);
        input.values[0] = "changed";
        String caught = "";
        try { editor.putStringSet("items", new BadSet()); }
        catch (IllegalArgumentException expected) { caught = expected.getMessage(); }
        editor.putString("after","done").commit();
        Set<String> items = p.getStringSet("items",null);
        items.remove("first");
        TreeSet<String> sorted = new TreeSet<>();
        sorted.add("before"); sorted.add("after");
        p.edit().putStringSet("sorted",sorted).apply();
        String answer = empty.calls + "/" + input.calls + "/" + p.getStringSet("empty",null).size()
            + "/" + p.getStringSet("items",null).contains("first") + "/" + items.contains("second")
            + "/" + caught + "/" + p.getString("after","missing") + "/" + p.getStringSet("sorted",null).size();
        TextView output = new TextView(this);
        output.setText(answer);
        setContentView(output);
    }
}
class NonStringPreferences extends Activity {
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        getSharedPreferences("local",0).edit().putStringSet("bad",new GuestSet(7)).apply();
    }
}
`

let dex
test('putStringSet copies actual guest sets once, preserves the editor on failure and isolates reads', sdkTest, t => {
  dex ??= compileJava(source)
  const {guest, draw} = runtime(dex, 'GuestPreferences')
  t.after(() => guest.close())
  assert.deepEqual(draw(), ['1/1/0/true/true/rejected/done/2'])
})

test('a guest toArray result cannot introduce non-string preference values', sdkTest, () => {
  dex ??= compileJava(source)
  assert.throws(() => runtime(dex, 'NonStringPreferences'), /Expected string set values/)
})
