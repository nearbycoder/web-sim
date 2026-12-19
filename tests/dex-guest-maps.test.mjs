import assert from 'node:assert/strict'
import test from 'node:test'
import {javaFixture,runtime,sdkTest} from './dex-helpers.mjs'

// The source implements Map directly, with no framework Map superclass.
// Its contents live entirely in guest fields. Calling a shortcut such as
// keySet/get, values, or toArray is deliberately observable.
const stages='SEIHNKV'
const checks=`
class Source implements Map<String,String> {
    static final int SDK_SET=0, SDK_ITERATOR=1, SDK_ENTRIES=2, GUEST=3, MIXED=4, DIRECT=5;
    static final int NULL_SET=6, NULL_ITER=7, NULL_ENTRY=8;
    static final int ARRAY=9, LIST=10, ABSTRACT=11, STALE=12, SHRINK=13, TREE=14, REVERSE_TREE=15;
    ArrayList<Entry<String,String>> items;
    Iterator<Entry<String,String>> cursor;
    final Map<String,String> rows = new LinkedHashMap<>();
    final int mode;
    String trace = "";
    char fail;
    int failOn, matches;
    Source nested;
    Source(int mode) { this.mode=mode; }
    void step(char point) {
        trace += point;
        if (fail == point && ++matches == failOn) throw new IllegalStateException();
    }
    public int size() { step('S'); return rows.size(); }
    public Set<Entry<String,String>> entrySet() {
        step('E');
        if (rows.isEmpty()) throw new UnsupportedOperationException();
        Set<Entry<String,String>> entries=rows.entrySet();
        if (mode==SDK_SET) return entries;
        if (mode==NULL_SET) return null;
        if (mode==MIXED) {
            Set<Entry<String,String>> copy=new LinkedHashSet<>();
            for (Entry<String,String> entry : entries) copy.add(new Item(this,entry));
            return copy;
        }
        Set<Entry<String,String>> custom=new Entries(this,entries);
        return mode==DIRECT ? new DirectSet<>(custom) : custom;
    }
    public boolean isEmpty() { throw new UnsupportedOperationException(); }
    public boolean containsKey(Object key) { throw new UnsupportedOperationException(); }
    public boolean containsValue(Object value) { throw new UnsupportedOperationException(); }
    public String get(Object key) { throw new UnsupportedOperationException(); }
    public String put(String key,String value) { throw new UnsupportedOperationException(); }
    public String remove(Object key) { throw new UnsupportedOperationException(); }
    public void putAll(Map<? extends String,? extends String> map) { throw new UnsupportedOperationException(); }
    public void clear() { throw new UnsupportedOperationException(); }
    public Set<String> keySet() { throw new UnsupportedOperationException(); }
    public Collection<String> values() { throw new UnsupportedOperationException(); }
}
class Inherited extends Source { Inherited() { super(GUEST); } }
// Do not rely on AbstractSet being a recognized platform class. This
// second view implements Set on a plain object and exposes only iterator.
class DirectSet<E> implements Set<E> {
    final Iterable<E> source;
    DirectSet(Iterable<E> source) { this.source=source; }
    public Iterator<E> iterator() { return source.iterator(); }
    public int size() { throw new UnsupportedOperationException(); }
    public boolean isEmpty() { throw new UnsupportedOperationException(); }
    public boolean contains(Object value) { throw new UnsupportedOperationException(); }
    public Object[] toArray() { throw new UnsupportedOperationException(); }
    public <T> T[] toArray(T[] items) { throw new UnsupportedOperationException(); }
    public boolean add(E item) { throw new UnsupportedOperationException(); }
    public boolean remove(Object value) { throw new UnsupportedOperationException(); }
    public boolean containsAll(Collection<?> values) { throw new UnsupportedOperationException(); }
    public boolean addAll(Collection<? extends E> values) { throw new UnsupportedOperationException(); }
    public boolean retainAll(Collection<?> values) { throw new UnsupportedOperationException(); }
    public boolean removeAll(Collection<?> values) { throw new UnsupportedOperationException(); }
    public void clear() { throw new UnsupportedOperationException(); }
}
class Entries extends AbstractSet<Map.Entry<String,String>> {
    final Source owner;
    final Set<Map.Entry<String,String>> entries;
    Entries(Source owner,Set<Map.Entry<String,String>> entries) { this.owner=owner; this.entries=entries; }
    public int size() { throw new UnsupportedOperationException(); }
    public Object[] toArray() { throw new UnsupportedOperationException(); }
    public Iterator<Map.Entry<String,String>> iterator() {
        owner.step('I');
        if (owner.mode==Source.NULL_ITER) return null;
        if (owner.mode==Source.TREE || owner.mode==Source.REVERSE_TREE) {
            TreeSet<Map.Entry<String,String>> tree=new TreeSet<>(new EntryOrder());
            for (Map.Entry<String,String> entry : entries) tree.add(entry);
            return owner.mode==Source.REVERSE_TREE ? tree.descendingIterator() : tree.iterator();
        }
        if (owner.mode>=Source.ARRAY) {
            owner.items=new ArrayList<>();
            if (owner.mode==Source.LIST) owner.items.add(null);
            for (Map.Entry<String,String> entry : entries) owner.items.add(new KeyEntry(owner,entry));
            List<Map.Entry<String,String>> list=owner.mode==Source.ABSTRACT ? new EntryList(owner) : owner.items;
            owner.cursor=owner.mode==Source.LIST ? list.listIterator(1) : list.iterator();
            return owner.cursor;
        }
        Iterator<Map.Entry<String,String>> delegate=entries.iterator();
        return owner.mode==Source.SDK_ITERATOR ? delegate : new Cursor(owner,delegate);
    }
}
class EntryOrder implements Comparator<Map.Entry<String,String>> {
    public int compare(Map.Entry<String,String> a,Map.Entry<String,String> b) {
        return String.valueOf(a.getKey()).compareTo(String.valueOf(b.getKey()));
    }
}
class EntryList extends AbstractList<Map.Entry<String,String>> {
    final Source owner;
    EntryList(Source owner) { this.owner=owner; }
    public int size() { return owner.items.size(); }
    public Map.Entry<String,String> get(int i) { return owner.items.get(i); }
}
class Cursor implements Iterator<Map.Entry<String,String>> {
    final Source owner;
    final Iterator<Map.Entry<String,String>> delegate;
    Cursor(Source owner,Iterator<Map.Entry<String,String>> delegate) { this.owner=owner; this.delegate=delegate; }
    public boolean hasNext() { owner.step('H'); return delegate.hasNext(); }
    public Map.Entry<String,String> next() {
        owner.step('N');
        if (owner.mode==Source.NULL_ENTRY) return null;
        Map.Entry<String,String> entry=delegate.next();
        return owner.mode==Source.SDK_ENTRIES ? entry : new Item(owner,entry);
    }
    public void remove() { throw new UnsupportedOperationException(); }
}
class Item implements Map.Entry<String,String> {
    final Source owner;
    final Map.Entry<String,String> delegate;
    Item(Source owner,Map.Entry<String,String> delegate) { this.owner=owner; this.delegate=delegate; }
    public String getKey() { owner.step('K'); return delegate.getKey(); }
    public String getValue() {
        owner.step('V');
        if (owner.nested!=null) {
            Source other=owner.nested;
            owner.nested=null;
            return new LinkedHashMap<>(other).get("a");
        }
        return delegate.getValue();
    }
    public String setValue(String value) { throw new UnsupportedOperationException(); }
}
class KeyEntry extends Item {
    KeyEntry(Source owner,Map.Entry<String,String> delegate) { super(owner,delegate); }
    public String getKey() { return "key="+super.getKey(); }
    public String getValue() {
        if (owner.mode==Source.STALE) owner.items.add(this);
        if (owner.mode==Source.SHRINK) owner.items.clear();
        return "value="+super.getValue();
    }
}
class Checks {
    static Source populate(Source source) {
        source.rows.put("b","B");
        source.rows.put(null,"null key");
        source.rows.put("a","A");
        source.rows.put("missing",null);
        return source;
    }
    static String ordered(Map<String,String> map) {
        String result="";
        for (Map.Entry<String,String> entry : map.entrySet()) {
            result += "["+entry.getKey()+":"+entry.getValue()+"]";
        }
        return result;
    }
    static String empty() {
        Source source=new Source(Source.GUEST);
        Map<String,String> a=new HashMap<>(source), b=new LinkedHashMap<>(source);
        a.put("old","A"); b.put("old","B");
        a.putAll(source); b.putAll(source);
        return source.trace+"/"+ordered(a)+"/"+ordered(b);
    }
    static String copy(Source source) {
        populate(source);
        Map<String,String> a=new HashMap<>(source);
        Map<String,String> b=new LinkedHashMap<>(source);
        source.rows.put("a","changed");
        source.rows.remove(null);
        return source.trace+"/"+a.size()+"/"+a.get(null)+"/"+a.get("a")+"/"+a.containsKey("missing")+"/"+ordered(b);
    }
    static String sdkSet() { return copy(new Source(Source.SDK_SET)); }
    static String sdkIterator() { return copy(new Source(Source.SDK_ITERATOR)); }
    static String sdkEntry() { return copy(new Source(Source.SDK_ENTRIES)); }
    static String sdkSetGuestEntries() { return copy(new Source(Source.MIXED)); }
    static String guest() { return copy(new Source(Source.GUEST)); }
    static String listCopy(int mode) {
        Source source=populate(new Source(mode));
        Map<String,String> copy=new LinkedHashMap<>();
        boolean changed=false;
        try { copy.putAll(source); }
        catch (ConcurrentModificationException expected) { changed=true; }
        String result=source.trace+"/"+ordered(copy)+"/"+changed+"/"+source.cursor.hasNext();
        if (!changed && mode!=Source.ABSTRACT) {
            source.cursor.remove();
            result+="/"+source.items.size();
        }
        return result;
    }
    static String arrayIterator() { return listCopy(Source.ARRAY); }
    static String listIterator() { return listCopy(Source.LIST); }
    static String abstractIterator() { return listCopy(Source.ABSTRACT); }
    static String shrinkIterator() { return listCopy(Source.SHRINK); }
    static String treeIterator() { return copy(new Source(Source.TREE)); }
    static String descendingIterator() { return copy(new Source(Source.REVERSE_TREE)); }
    static String staleIterator() { return listCopy(Source.STALE); }
    static String directSet() { return copy(new Source(Source.DIRECT)); }
    static String invalidEntries() {
        String result="";
        for(int i=Source.NULL_SET;i<=Source.NULL_ENTRY;i++) {
            Source broken=populate(new Source(i));
            Map<String,String> dest=new LinkedHashMap<>();
            dest.put("old","kept");
            try { dest.putAll(broken); result+="missed"; }
            catch (NullPointerException expected) { result+=broken.trace+ordered(dest); }
        }
        return result;
    }
    static String inherited() { return copy(new Inherited()); }
    static String updates(boolean access) {
        Source source=populate(new Inherited());
        Map<String,String> map=new LinkedHashMap<>(16,0.75f,access);
        map.put("a","prior"); map.put("stable","value"); map.put(null,null);
        map.putAll(source);
        String first=ordered(map);
        source.rows.clear();
        source.rows.put("stable","update"); source.rows.put("z",null);
        map.putAll(source);
        return source.trace+"/"+first+"/"+ordered(map);
    }
    static String insertionOrder() { return updates(false); }
    static String accessOrder() { return updates(true); }
    static String hashUpdate() {
        Source source=populate(new Source(Source.GUEST));
        HashMap<String,String> dest=new HashMap<>();
        dest.put(null,"old"); dest.put("b",null); dest.put("stable","kept");
        dest.putAll(source);
        return source.trace+"/"+dest.size()+"/"+dest.get("stable")+"/"+dest.get(null)+"/"+dest.get("b")
            +"/"+dest.containsKey("missing")+"/"+dest.get("missing");
    }
    static String nested() {
        Source outer=populate(new Source(Source.GUEST));
        Source inner=populate(new Source(Source.GUEST));
        inner.rows.put("a","inner");
        outer.nested=inner;
        LinkedHashMap<String,String> dest=new LinkedHashMap<>(outer);
        return outer.trace+"/"+inner.trace+"/"+ordered(dest);
    }
    static String fail(char point,int count) {
        Source source=populate(new Source(Source.GUEST));
        source.fail=point;
        source.failOn=count;
        Map<String,String> dest=new LinkedHashMap<>();
        dest.put("old","kept"); dest.put("a","old");
        try { dest.putAll(source); return "did not throw"; }
        catch (IllegalStateException expected) {}
        String result=source.trace+"/"+ordered(dest);
        source.fail=0;
        dest.putAll(source);
        return result+"/"+ordered(dest);
    }
    static String failedConstructor() {
        Source source=populate(new Source(Source.GUEST));
        source.fail='V'; source.failOn=2;
        try { new HashMap<>(source); return "did not throw"; }
        catch (IllegalStateException expected) {}
        String trace=source.trace;
        source.fail=0;
        return trace+"/"+ordered(new LinkedHashMap<>(source));
    }
    static String nullInput() {
        String result="";
        try { new LinkedHashMap<String,String>(null); } catch (NullPointerException expected) { result+="L"; }
        try { new HashMap<String,String>(null); } catch (NullPointerException expected) { result+="H"; }
        Map<String,String> dest=new LinkedHashMap<>();
        dest.put("old",null);
        try { dest.putAll(null); } catch (NullPointerException expected) { result+="P"; }
        return result+"/"+ordered(dest);
    }
    ${[...stages].map((stage,i)=>"static String fail"+stage+"() { return fail('"+stage+"',"+(i<3?1:2)+"); }").join('\n')}
}
`

const names=['empty','sdkSet','sdkIterator','sdkEntry','sdkSetGuestEntries','guest','directSet','inherited','invalidEntries',
  'arrayIterator','listIterator','abstractIterator','staleIterator','shrinkIterator','treeIterator','descendingIterator',
  'insertionOrder','accessOrder','hashUpdate','nested','failedConstructor','nullInput',
  ...[...stages].map(stage=>'fail'+stage)]
let fixture
for(const [i,name] of names.entries()) {
  test('DEX copies a guest Map like Java for '+name,sdkTest,t=>{
    fixture??=javaFixture({imports:'import java.util.*;',checks,names})
    const {guest,draw}=runtime(fixture.dex,'Check'+name)
    t.after(()=>guest.destroy())
    assert.deepEqual(draw(),[fixture.expected[i]])
  })
}
