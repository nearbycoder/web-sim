import assert from 'node:assert/strict'
import test from 'node:test'
import {javaFixture, runtime, sdkTest} from './dex-helpers.mjs'

// Compile a single SDK image and run the same Java methods on a JDK.
// Navigation, mutations, exceptions and virtual calls all stay in Java.
const cases = {
  Directions: `
    List<String> data = new ArrayList<>(Arrays.asList("a", null, "c"));
    ListIterator<String> it = data.listIterator(1);
    Iterator<String> forward = it;
    String s = it.hasPrevious()+"/"+it.previousIndex()+"/"+it.nextIndex()+"/"+it.previous();
    s += "/"+it.hasPrevious()+"/"+it.previousIndex()+"/"+forward.next()+"/"+forward.next()+"/"+it.previous();
    while (forward.hasNext()) s += ":"+it.nextIndex()+"="+forward.next();
    while (it.hasPrevious()) s += ":"+it.previousIndex()+"="+it.previous();
    return s+"/"+(forward instanceof ListIterator)+"/"+(data.iterator() instanceof ListIterator);`,
  Edits: `
    ArrayList<String> data = new ArrayList<>(Arrays.asList("a","b","c"));
    ListIterator<String> it = data.listIterator(data.size());
    String s = it.previous();
    it.set("C"); it.set("3"); it.remove();
    s += "/"+it.nextIndex()+"/"+it.hasNext()+"/"+it.previous();
    it.add("B"); it.add(null);
    s += "/"+it.previous()+"/"+it.next();
    it.remove();
    s += "/"+it.nextIndex()+"/"+it.next();
    it.set("2"); it.add("z");
    return s+"/"+show(data)+"/"+it.previousIndex();`,
  Exceptions: `
    List<Integer> data = new ArrayList<>();
    ListIterator<Integer> it = data.listIterator();
    String s = "";
    try { it.remove(); } catch (IllegalStateException e) { s += "r"; }
    try { it.set(1); } catch (IllegalStateException e) { s += "s"; }
    try { it.next(); } catch (NoSuchElementException e) { s += "n"; }
    try { it.previous(); } catch (NoSuchElementException e) { s += "p"; }
    try { data.listIterator(-1); } catch (IndexOutOfBoundsException e) { s += "-"; }
    try { data.listIterator(1); } catch (IndexOutOfBoundsException e) { s += "+"; }
    try { data.set(-1,1); } catch (IndexOutOfBoundsException e) { s += "S"; }
    it.add(1);
    try { it.remove(); } catch (IllegalStateException e) { s += "a"; }
    it.previous(); it.remove();
    try { it.remove(); } catch (IllegalStateException e) { s += "R"; }
    return s+"/"+data.size()+"/"+it.nextIndex();`,
  Updates: `
    List<String> list = new ArrayList<>(Arrays.asList("a","b","c"));
    ListIterator<String> it = list.listIterator();
    list.set(0,"new");
    String s = it.next();
    Iterator<String> second = list.iterator();
    s += "/"+second.next();
    second.remove();
    try { it.next(); } catch (ConcurrentModificationException e) { s += "n"; }
    try { it.set("x"); } catch (ConcurrentModificationException e) { s += "s"; }
    try { it.add("y"); } catch (ConcurrentModificationException e) { s += "a"; }
    try { it.remove(); } catch (ConcurrentModificationException e) { s += "r"; }
    return s+"/"+second.next()+"/"+show(list);`,
  ArrayView: `
    String[] array = {"a","b","c"};
    List<String> view = Arrays.asList(array);
    ListIterator<String> it = view.listIterator();
    array[0] = "A";
    String s = it.next();
    it.set("z");
    try { it.remove(); } catch (UnsupportedOperationException e) { s += "r"; }
    try { it.add("new"); } catch (UnsupportedOperationException e) { s += "a"; }
    return s+"/"+array[0]+"/"+it.previous()+"/"+show(view);`,
  ReadOnly: `
    List<String> list = new ArrayList<>(Arrays.asList("x","y"));
    List<String> view = Collections.unmodifiableList(list);
    ListIterator<String> it = view.listIterator();
    list.set(0,"X");
    String s = it.next();
    try { it.set("z"); } catch (UnsupportedOperationException e) { s += "s"; }
    try { it.remove(); } catch (UnsupportedOperationException e) { s += "r"; }
    try { it.add("a"); } catch (UnsupportedOperationException e) { s += "a"; }
    try { view.remove(0); } catch (UnsupportedOperationException e) { s += "x"; }
    try { view.clear(); } catch (UnsupportedOperationException e) { s += "c"; }
    return s+"/"+show(list);`,
  CopyOnWrite: `
    List<String> data = new CopyOnWriteArrayList<>(Arrays.asList("a","b"));
    ListIterator<String> cursor = data.listIterator();
    data.set(0,"A"); data.add("c");
    String s = cursor.next();
    try { cursor.set("z"); } catch (UnsupportedOperationException e) { s += "s"; }
    try { cursor.remove(); } catch (UnsupportedOperationException e) { s += "r"; }
    try { cursor.add("a"); } catch (UnsupportedOperationException e) { s += "a"; }
    return s+"/"+cursor.next()+"/"+cursor.hasNext()+"/"+show(data);`,
  Indexed: `
    ArrayList<String> list = new ArrayList<>(Arrays.asList("a","d"));
    Batch added = new Batch("b","c");
    String s = list.addAll(1,added)+"/"+added.calls+"/"+show(list);
    s += "/"+list.addAll(0,Arrays.asList("z",null))+"/"+list.addAll(list.size(),Collections.singleton("a"));
    s += "/"+list.addAll(2,list)+"/"+show(list);
    try { list.addAll(-1,added); } catch (IndexOutOfBoundsException e) { s += "i"; }
    try { list.addAll(list.size()+1,added); } catch (IndexOutOfBoundsException e) { s += "j"; }
    try { list.addAll(0,null); } catch (NullPointerException e) { s += "n"; }
    return s+"/"+added.calls+"/"+list.indexOf("a")+"/"+list.lastIndexOf("a")+"/"+list.lastIndexOf(null)
        +"/"+list.lastIndexOf("absent");`,
  Filter: `
    List<String> list = new ArrayList<>(Arrays.asList("a","b",null,"D","b","e","a","D"));
    Collection<String> selected = new LinkedHashSet<>(Arrays.asList(null,new String("a"),"missing"));
    String s = list.containsAll(selected)+"/"+list.removeAll(selected)+"/"+show(list);
    s += "/"+list.containsAll(Arrays.asList("D","e"))+"/"+list.removeAll(selected);
    s += "/"+list.retainAll(Arrays.asList("b","D","b"))+"/"+show(list)+"/"+list.retainAll(list);
    try { list.removeAll(null); } catch (NullPointerException e) { s += "n"; }
    return s+"/"+list.removeAll(list)+"/"+list.isEmpty();`,
  Slices: `
    List<String> root = new ArrayList<>(Arrays.asList("1","2","3","4","5","6"));
    List<String> part = root.subList(1,5);
    List<String> middle = part.subList(1,3);
    String s = middle.set(1,"four")+"/"+part.get(2)+"/"+root.get(3);
    middle.add(0,"+"); middle.addAll(2,Arrays.asList("a","b")); middle.remove(1);
    ListIterator<String> it = middle.listIterator(2);
    s += "/"+it.previous(); it.remove(); it.add("x");
    s += "/"+show(root)+"/"+show(part)+"/"+show(middle);
    middle.clear();
    s += "/"+show(root)+"/"+show(part)+"/"+show(middle);
    part.add(0,"Z");
    try { middle.size(); } catch (ConcurrentModificationException e) { s += "m"; }
    root.add("7");
    try { part.get(0); } catch (ConcurrentModificationException e) { s += "p"; }
    return s;`,
  SliceArray: `
    String[] raw = {"w","c","a","b","x"};
    List<String> all = Arrays.asList(raw), sub = all.subList(1,4);
    Collections.sort(sub);
    String s = show(all)+"/"+show(sub);
    sub.listIterator().next();
    sub.set(0,"A");
    try { sub.clear(); } catch (UnsupportedOperationException e) { s += "c"; }
    try { sub.add("D"); } catch (UnsupportedOperationException e) { s += "a"; }
    List<String> fixed = Collections.unmodifiableList(sub);
    try { fixed.subList(0,1).set(0,"Y"); } catch (UnsupportedOperationException e) { s += "s"; }
    return s+"/"+show(fixed)+"/"+raw[1];`,
  Equal: `
    List<String> list = new ArrayList<>(Arrays.asList("a",null,"b","c"));
    List<String> other = new LinkedList<>(Arrays.asList(new String("a"),null,"b","c"));
    String s = list.equals(other)+"/"+other.equals(list)+"/"+(list.hashCode() == other.hashCode());
    s += "/"+list.equals(new HashSet<>(list))+"/"+list.equals(null)+"/"+list.equals(list);
    other.remove(0);
    return s+"/"+list.equals(other)+"/"+list.subList(1,4).equals(other)+"/"+list.equals(Collections.unmodifiableList(list));`,
  Custom: `
    List<String> list = new Records();
    ListIterator<String> it = list.listIterator(1);
    String s = it.next();
    it.set("B"); it.add("x"); it.previous(); it.remove();
    s += "/"+it.previous()+"/"+show(list);
    Iterator<String> cursor = new Delegating(list.listIterator());
    s += "/"+cursor.next(); cursor.remove();
    return s+"/"+show(list);`,
  ElementCallbacks: `
    List<Key> items = new ArrayList<>(Arrays.asList(new Key(3),new Key(5),null,new Key(3)));
    List<Key> values = new ArrayList<>(Arrays.asList(new Key(3),new Key(5),null,new Key(3)));
    Key key = new Key(3);
    String s = items.indexOf(key)+"/"+items.lastIndexOf(key)+"/"+items.contains(key);
    s += "/"+items.equals(values)+"/"+items.hashCode()+"/"+items.remove(key)+"/"+items.equals(values);
    try { items.indexOf(new Key(-1)); } catch (IllegalStateException e) { s += "e"; }
    return s+"/"+items.indexOf(new Key(5))+"/"+items.size();`,
  FilterCallbacks: `
    List<Key> items = new ArrayList<>(Arrays.asList(new Key(1),new Key(4),new Key(5),new Key(4)));
    List<Key> keep = Arrays.asList(new Key(5),new Key(4));
    String s = items.containsAll(keep)+"/"+items.retainAll(keep)+"/"+items.size();
    s += "/"+items.removeAll(Collections.singletonList(new Key(4)))+"/"+items.get(0).id;
    KeyFilter filter = new KeyFilter();
    return s+"/"+items.removeAll(filter)+"/"+items.isEmpty()+"/"+filter.calls;`,
  Bounds: `
    List<String> data = new ArrayList<>(Arrays.asList("a","b","c"));
    String s = "";
    try { data.subList(-2,2); } catch (IndexOutOfBoundsException ok) { s += "-"; }
    try { data.subList(1,4); } catch (IndexOutOfBoundsException ok) { s += "+"; }
    try { data.subList(2,1); } catch (IllegalArgumentException ok) { s += "i"; }
    try { data.get(-1); } catch (IndexOutOfBoundsException ok) { s += "g"; }
    try { data.set(data.size(),"x"); } catch (IndexOutOfBoundsException ok) { s += "s"; }
    try { data.toArray((String[])null); } catch (NullPointerException ok) { s += "a"; }
    try { Collections.unmodifiableList(null); } catch (NullPointerException ok) { s += "u"; }
    List<Object> raw = Arrays.<Object>asList((Object[])new String[]{"a","b"});
    ListIterator<Object> it = raw.listIterator(); it.next();
    try { it.set(new Object()); } catch (ArrayStoreException ok) { s += "t"; }
    return s+"/"+it.previous()+"/"+show(data);`,
  Overlap: `
    List<String> data = new ArrayList<>(Arrays.asList("a","b","c","d","a"));
    List<String> tail = data.subList(1,5);
    List<String> prefix = data.subList(0,2);
    tail.addAll(1,prefix);
    String s = show(tail)+"/"+show(data);
    try { prefix.size(); } catch (ConcurrentModificationException e) { s += "c"; }
    List<String> inner = tail.subList(1,4);
    inner.removeAll(Arrays.asList("b","a"));
    s += "/"+show(tail)+"/"+show(inner)+"/"+show(data);
    inner.add(0,"B");
    tail.retainAll(Arrays.asList("a","B","b"));
    return s+"/"+show(tail)+"/"+show(data);`,
  GuestErrors: `
    List<String> data = new FailingRecords();
    ListIterator<String> it = data.listIterator();
    String s = it.next();
    try { it.set("bad"); } catch (IllegalArgumentException expected) { s += "s"; }
    it.set("A");
    try { it.add("bad"); } catch (IllegalArgumentException expected) { s += "a"; }
    it.remove();
    s += "/"+it.nextIndex()+"/"+it.next();
    try { data.listIterator(15); } catch (IndexOutOfBoundsException expected) { s += "x"; }
    List<String> target = new ArrayList<>(Arrays.asList("a","b"));
    try { target.addAll(1,new FailingBatch()); } catch (IllegalStateException expected) { s += "e"; }
    return s+"/"+show(data)+"/"+show(target);`,
  Order: `
    List<String> list = new LinkedList<>(Arrays.asList("d","a","b"));
    list.sort(null);
    Deque<String> queue = new ArrayDeque<>();
    queue.addFirst("y"); queue.addFirst("x"); queue.addLast("z");
    list.addAll(1,queue);
    List<String> duplicate = new ArrayList<>(queue);
    list.removeAll(queue);
    return show(duplicate)+"/"+show(list)+"/"+show(queue);`,
  Large: `
    String[] data = new String[1800];
    Arrays.fill(data,"v"); data[0] = "A"; data[1799] = "Z";
    List<String> list = new ArrayList<>(Arrays.asList(data));
    list.addAll(1,list);
    int count = 0;
    ListIterator<String> cursor = list.listIterator();
    while (cursor.hasNext()) { cursor.next(); count++; }
    return count+"/"+list.size()+"/"+list.indexOf("Z")+"/"+list.lastIndexOf("A")+"/"+list.contains("missing");`,
  Unrelated: `
    Map<String,String> map = new LinkedHashMap<>();
    map.put("x","1"); map.put("y","2");
    Deque<String> queue = new ArrayDeque<>();
    queue.addFirst("z"); queue.addFirst("a"); queue.addLast("x");
    TreeSet<String> trees = new TreeSet<>(Arrays.asList("s","q","r"));
    Iterator<String> tree = trees.iterator(); tree.next(); tree.remove();
    return show(map.keySet())+"/"+show(map.values())+"/"+show(queue)+"/"+show(trees);`,
}
const imports = 'import java.util.*; import java.util.concurrent.CopyOnWriteArrayList;'
const names = Object.keys(cases)
const checks = `
class Batch extends AbstractCollection<String> {
    final String[] values;
    int calls;
    Batch(String... values) { this.values = values; }
    public Object[] toArray() { calls++; return values.clone(); }
    public Iterator<String> iterator() { return Arrays.asList(values).iterator(); }
    public int size() { return values.length; }
}
class Records extends AbstractList<String> {
    final List<String> data = new ArrayList<>(Arrays.asList("a","b","c"));
    public int size() { return data.size(); }
    public String get(int i) { return data.get(i); }
    public void add(int i,String s) { data.add(i,s); modCount++; }
    public String set(int i,String s) { return data.set(i,s); }
    public String remove(int i) { modCount++; return data.remove(i); }
}
class Key {
    final int id;
    Key(int id) { this.id=id; }
    public boolean equals(Object value) {
        if (id<0) throw new IllegalStateException();
        return value instanceof Key && ((Key)value).id == id && Arrays.asList("x","y").indexOf("y")==1;
    }
    public int hashCode() { return id*910-10000; }
}
class KeyFilter extends AbstractCollection<Key> {
    int calls;
    public Iterator<Key> iterator() { return Collections.<Key>emptyList().iterator(); }
    public boolean contains(Object obj) { calls++; return obj instanceof Key && ((Key)obj).id == 5; }
    public int size() { return 1; }
}
class FailingBatch extends Batch {
    public Object[] toArray() { throw new IllegalStateException(); }
}
class FailingRecords extends Records {
    public String set(int i,String value) {
        if ("bad".equals(value)) throw new IllegalArgumentException();
        return super.set(i,value);
    }
    public void add(int i,String value) {
        if ("bad".equals(value)) throw new IllegalArgumentException();
        super.add(i,value);
    }
}
class Delegating implements ListIterator<String> {
    final ListIterator<String> inner;
    Delegating(ListIterator<String> source) { inner=source; }
    public boolean hasNext() { return inner.hasNext(); }
    public boolean hasPrevious() { return inner.hasPrevious(); }
    public int nextIndex() { return inner.nextIndex(); }
    public int previousIndex() { return inner.previousIndex(); }
    public String next() { return inner.next(); }
    public String previous() { return inner.previous(); }
    public void add(String value) { inner.add(value); }
    public void set(String value) { inner.set(value); }
    public void remove() { inner.remove(); }
}
class Checks {
    static String show(Iterable<String> values) {
        String s = "";
        for (String v:values) s += v == null ? "-" : v;
        return s;
    }
    ${names.map(name=>'static String '+name+'() {'+cases[name]+'}').join('\n')}
}
`
const android = `
class Durable extends Activity {
    final List<String> list = new ArrayList<>();
    List<String> slice;
    ListIterator<String> it;
    Object trash;
    int phase;
    void churn() { for (int i=0;i<720;i++) trash = new Object(); }
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        android.widget.Button button = new android.widget.Button(this);
        button.setAllCaps(false);
        for (int i=0;i<120;i++) list.add("v"+i);
        slice = list.subList(20,100);
        it = slice.listIterator(25);
        button.setText(it.next());
        button.setOnClickListener(v -> {
            if (phase++ == 0) {
                list.set(46,"updated");
                String old = it.next();
                it.remove(); it.add("inserted");
                button.setText(old+"/"+it.previous()+"/"+list.get(46));
            } else {
                it.set("edited");
                String actual = list.get(46);
                slice.subList(12,14).clear();
                try { it.next(); button.setText("stale"); }
                catch (ConcurrentModificationException expected) {
                    button.setText(actual+"/"+list.get(44)+"/"+slice.get(24)+"/"+slice.size());
                }
            }
            churn();
        });
        setContentView(button);
        churn();
    }
}
`
let fixture
function load() { return fixture ??= javaFixture({imports,checks,names,android}) }
for (const [index,name] of names.entries()) {
  test('DEX list operations match Java for '+name,sdkTest,t=>{
    const {dex,expected} = load()
    const {guest,draw} = runtime(dex,'Check'+name)
    t.after(()=>guest.destroy())
    assert.deepEqual(draw(),[expected[index]])
  })
}
test('live list cursors, indexed lookups and views survive guest heap compaction across clicks',sdkTest,t=>{
  const {guest,draw,click} = runtime(load().dex,'Durable')
  t.after(()=>guest.destroy())
  assert.deepEqual(draw(),['v45'])
  assert.deepEqual(click(),['updated/inserted/inserted'])
  assert.deepEqual(click(),['edited/edited/edited/78'])
})
