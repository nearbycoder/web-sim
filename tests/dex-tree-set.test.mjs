import assert from 'node:assert/strict'
import test from 'node:test'
import { javaFixture, runtime, sdkTest } from './dex-helpers.mjs'

// Run the same Java methods first on the JDK and then through javac/D8
// in separate guest Activities. Comparator and iterator calls stay in Java.
const cases = {
  Natural: `
    TreeSet<Integer> numbers = new TreeSet<>();
    Set<Integer> set = numbers;
    Collection<Integer> values = set;
    boolean inserted = values.addAll(Arrays.asList(8, -11, 4, 8, Integer.MAX_VALUE, 0, Integer.MIN_VALUE));
    String result = inserted + "/" + numbers.size() + "/" + members(values);
    result += "/" + numbers.first() + "/" + numbers.last() + "/" + (numbers.comparator() == null);
    result += "/" + set.add(-11) + "/" + set.contains(4) + "/" + values.remove(5) + "/" + set.remove(4);
    result += "/" + members(numbers) + "/" + values.contains(4) + "/" + values.addAll(numbers);
    values.clear();
    return result + "/" + numbers.isEmpty() + "/" + set.add(3) + "/" + members(set);`,
  Strings: `
    List<String> source = Arrays.asList("z", "aa", "a", "a", "A", "", "🌿", "\ue000");
    SortedSet<String> keys = new TreeSet<>(source);
    String[] target = {"x", "x", "x", "x", "x", "x", "x", "x", "x"};
    String[] array = keys.toArray(target);
    List<String> copied = new ArrayList<>(keys);
    String result = members(keys) + "/" + (target == array) + "/" + array[7] + "/" + array[8];
    keys.remove("aa");
    return result + "/" + members(copied) + "/" + members(keys) + "/" + keys.toArray().length;`,
  CompareTo: `
    TreeSet<Key> set = new TreeSet<>();
    Key a = new Key(3,"a"), b = new Key(1,"b"), c = new Key(3,"c"), d = new Key(7,"d");
    set.addAll(Arrays.asList(a,b,c,d));
    String result = labels(set) + "/" + set.contains(c) + "/" + (set.floor(c) == a) + "/" + set.add(c);
    return result + "/" + set.remove(c) + "/" + labels(set) + "/" + set.contains(a);`,
  Comparator: `
    Comparator<Key> cmp = new Reverse();
    TreeSet<Key> keys = new TreeSet<>(cmp);
    Key a = new Key(3,"a"), b = new Key(1,"b"), c = new Key(3,"c"), d = new Key(7,"d");
    keys.addAll(Arrays.asList(a,b,c,d));
    SortedSet<Key> ordered = keys;
    TreeSet<Key> copy = new TreeSet<>(ordered);
    Key found = new Key(3,"z");
    String result = labels(keys) + "/" + labels(copy) + "/" + (ordered.comparator() == cmp)
        + "/" + (copy.comparator() == cmp) + "/" + keys.contains(found) + "/" + (copy.ceiling(c) == a);
    return result + "/" + copy.remove(found) + "/" + labels(copy) + "/" + labels(keys);`,
  NullAndEmpty: `
    TreeSet<String> set = new TreeSet<>();
    String result = "";
    try { set.first(); } catch (NoSuchElementException e) { result += "f"; }
    try { set.last(); } catch (NoSuchElementException e) { result += "l"; }
    try { set.add(null); } catch (NullPointerException e) { result += "a"; }
    try { set.contains(null); } catch (NullPointerException e) { result += "c"; }
    try { set.remove(null); } catch (NullPointerException e) { result += "r"; }
    try { new TreeSet<String>((Collection<String>) null); } catch (NullPointerException e) { result += "n"; }
    try { new TreeSet<String>((SortedSet<String>) null); } catch (NullPointerException e) { result += "s"; }
    try { set.addAll(null); } catch (NullPointerException e) { result += "b"; }
    set.add("ok");
    try { set.contains(3); } catch (ClassCastException e) { result += "x"; }
    return result + "/" + set.size() + "/" + set.first() + "/" + set.last();`,
  NullComparator: `
    TreeSet<Integer> set = new TreeSet<>(new NullFirst());
    String result = set.add(null) + "/" + set.add(null) + "/" + set.add(3) + "/" + set.add(-1);
    result += "/" + members(set) + "/" + set.contains(null) + "/" + (set.first() == null);
    return result + "/" + set.remove(null) + "/" + members(set);`,
  Navigation: `
    NavigableSet<Integer> set = new TreeSet<>(Arrays.asList(-8,0,7));
    String result = "";
    for (int key : new int[]{-11,-8,-1,0,2,7,9}) {
        result += set.lower(key) + "," + set.floor(key) + "," + set.ceiling(key) + "," + set.higher(key) + ";";
    }
    return result + "/" + set.pollLast() + "/" + set.pollFirst() + "/" + set.pollFirst() + "/" + set.pollLast();`,
  Iterator: `
    NavigableSet<Integer> set = new TreeSet<>(Arrays.asList(5,2,1,4,7));
    Iterator<Integer> it = set.iterator();
    String result = "";
    try { it.remove(); } catch (IllegalStateException e) { result += "i"; }
    while (it.hasNext()) {
        int k = it.next();
        result += k;
        if (k == 2) {
            it.remove();
            try { it.remove(); } catch (IllegalStateException e) { result += "r"; }
        }
    }
    try { it.next(); } catch (NoSuchElementException e) { result += "e"; }
    it = set.descendingIterator();
    while (it.hasNext()) {
        int k = it.next();
        result += k;
        if (k == 5 || k == 4) it.remove();
    }
    it = set.iterator();
    set.add(10);
    try { it.next(); } catch (ConcurrentModificationException e) { result += "m"; }
    return result + "/" + members(set);`,
  Nested: `
    TreeSet<Integer> set = new TreeSet<>(new Reentrant());
    set.addAll(Arrays.asList(3,-9,1,2,6));
    return members(set) + "/" + set.remove(2) + "/" + set.contains(2) + "/" + members(set);`,
  Throwing: `
    TreeSet<Integer> set = new TreeSet<>(new Guard());
    String result = "";
    try { set.add(13); } catch (IllegalArgumentException expected) { result += "e"; }
    try { set.addAll(Arrays.asList(3,-1,13,8)); } catch (IllegalArgumentException expected) { result += "a"; }
    try { set.contains(13); } catch (IllegalArgumentException expected) { result += "c"; }
    try { set.remove(13); } catch (IllegalArgumentException expected) { result += "r"; }
    return result + "/" + members(set) + "/" + set.add(9) + "/" + members(set);`,
}

const imports = 'import java.util.*;'
const names = Object.keys(cases)
const checks = `
class Key implements Comparable<Key> {
    final int value;
    final String label;
    Key(int value,String label) { this.value = value; this.label = label; }
    public int compareTo(Key other) {
        return value == other.value ? 0 : value < other.value ? Integer.MIN_VALUE : Integer.MAX_VALUE;
    }
}
class Reverse implements Comparator<Key> {
    public int compare(Key a, Key b) { return b.compareTo(a); }
}
class NullFirst implements Comparator<Integer> {
    public int compare(Integer a, Integer b) {
        if (a == null || b == null) return a == b ? 0 : a == null ? -1 : 1;
        return Integer.compare(a,b);
    }
}
class Reentrant implements Comparator<Integer> {
    public int compare(Integer a, Integer b) {
        TreeSet<Key> nested = new TreeSet<>(new Reverse());
        nested.add(new Key(5,"x"));
        nested.add(new Key(2,"y"));
        if (!nested.first().label.equals("x") || nested.contains(new Key(4,"z"))) {
            throw new IllegalStateException("lost nested comparator");
        }
        return Integer.compare(b,a);
    }
}
class Guard implements Comparator<Integer> {
    public int compare(Integer a, Integer b) {
        if (a == 13 || b == 13) throw new IllegalArgumentException("forbidden");
        return Integer.compare(a,b);
    }
}
class Checks {
    static String labels(Iterable<Key> keys) {
        String result = "";
        for (Key k : keys) result += k.label;
        return result;
    }
    static String members(Iterable<?> items) {
        String result = "";
        for (Object item : items) result += "[" + item + "]";
        return result;
    }
    ${names.map(name => 'static String ' + name + '() {' + cases[name] + '}').join('\n')}
}`

let fixture
for (const [i,name] of names.entries()) {
  test('TreeSet matches JDK ' + name,sdkTest,t=>{
    fixture ??= javaFixture({imports,checks,names})
    const app = runtime(fixture.dex,'Check'+name)
    t.after(()=>app.guest.destroy())
    assert.deepEqual(app.draw(),[fixture.expected[i]])
  })
}
