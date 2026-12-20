import assert from 'node:assert/strict'
import test from 'node:test'
import { javaFixture, runtime, sdkTest } from './dex-helpers.mjs'

const cases = {
  Natural: `
    TreeMap<Integer,String> sorted = new TreeMap<>();
    Map<Integer,String> map = sorted;
    Set<Integer> keys = map.keySet();
    Collection<String> values = sorted.values();
    map.put(2,"two"); map.put(-5,null); map.put(0,"zero"); map.put(7,"seven"); map.put(6,"six");
    String out = list(keys) + "/" + list(values) + "/" + sorted.firstKey() + "/" + sorted.lastKey();
    out += "/" + map.getOrDefault(-5,"miss") + "/" + map.getOrDefault(-7,"miss");
    out += "/" + map.putIfAbsent(-5,"five") + "/" + map.putIfAbsent(7,"dup");
    out += "/" + map.put(2,"TWO") + "/" + sorted.remove(6) + "/" + keys.remove(-5);
    out += "/" + list(keys) + "/" + list(values) + "/" + map.size() + "/" + map.containsValue("seven");
    map.clear();
    return out + "/" + values.isEmpty() + "/" + keys.size() + "/" + sorted.isEmpty();`,
  Callback: `
    Comparator<String> cmp = new ByLength();
    NavigableMap<String,String> map = new TreeMap<>(cmp);
    SortedMap<String,String> sorted = map;
    Map<String,String> base = sorted;
    base.put("size","first"); map.put("x","one"); map.put("yy","two");
    String old = sorted.put("same","second");
    String out = (sorted.comparator() == cmp) + "/" + old + "/" + sorted.lastKey() + "/" + base.get("four");
    out += "/" + base.containsKey("aa") + "/" + map.keySet().contains("a");
    out += "/" + list(base.keySet()) + "/" + list(base.values()) + "/" + map.keySet().remove("cc");
    out += "/" + base.remove("1234") + "/" + base.remove("no");
    return out + "/" + sorted.firstKey() + "/" + base.size();`,
  Views: `
    TreeMap<Integer,String> map = new TreeMap<>();
    map.put(3,"c"); map.put(2,"b"); map.put(1,"a");
    Iterator<Map.Entry<Integer,String>> cursor = map.entrySet().iterator();
    String out = "";
    while (cursor.hasNext()) {
        Map.Entry<Integer,String> entry = cursor.next();
        out += entry.getKey() + entry.getValue();
        if (entry.getKey()==1) out += entry.setValue("A");
        if (entry.getKey()==2) cursor.remove();
    }
    Iterator<Integer> keys = map.keySet().iterator();
    map.put(9,"i");
    try { keys.next(); } catch (ConcurrentModificationException expected) { out += "!"; }
    return out + "/" + list(map.keySet()) + "/" + list(map.values()) + "/" + map.get(1);`,
  Failures: `
    SortedMap<String,String> map = new TreeMap<>();
    String out = "";
    try { map.firstKey(); } catch (NoSuchElementException e) { out += "f"; }
    try { map.lastKey(); } catch (NoSuchElementException e) { out += "l"; }
    try { map.put(null,"x"); } catch (NullPointerException e) { out += "p"; }
    try { map.get(null); } catch (NullPointerException e) { out += "g"; }
    map.put("test","first");
    try { map.containsKey(3); } catch (ClassCastException e) { out += "x"; }
    map = new TreeMap<>(new ByLength());
    map.put("one","OK");
    try { map.put("reject","no"); } catch (IllegalArgumentException e) { out += "r"; }
    return out + "/" + map.size() + "/" + map.get("two");`,
}
const names = Object.keys(cases)
const checks = `
class ByLength implements Comparator<String> {
    public int compare(String a, String b) {
        if ("reject".equals(a)) throw new IllegalArgumentException();
        TreeSet<Integer> inner = new TreeSet<>();
        inner.add(a.length());
        return Integer.compare(inner.first(), b.length());
    }
}
class Checks {
    static String list(Iterable<?> items) {
        String out = "";
        for (Object item : items) out += "[" + item + "]";
        return out;
    }
    ${names.map(name => 'static String ' + name + '() {' + cases[name] + '}').join('\n')}
}`
let fixture
for (const [i,name] of names.entries()) {
  test('TreeMap matches JDK ' + name, sdkTest, t => {
    fixture ??= javaFixture({imports:'import java.util.*;', checks, names, minApi:26})
    const app = runtime(fixture.dex, 'Check'+name)
    t.after(app.guest.close)
    assert.deepEqual(app.draw(), [fixture.expected[i]])
  })
}
