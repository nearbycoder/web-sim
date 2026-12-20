import assert from 'node:assert/strict'
import {test} from 'node:test'
import {javaFixture,runtime,sdkTest} from './dex-helpers.mjs'

// Run the same method on a desktop JDK and in an SDK-compiled button
// callback. Large batches fit in one ordinary input event. No test-only
// execution budget, network or prebuilt DEX is involved.
const cases = {
  Merge: `
    List<List<Record>> inputs = new ArrayList<>();
    Map<String,Record> byName = new HashMap<>();
    Map<Integer,Record> byNumber = new LinkedHashMap<>();
    for (int group=0; group<4; group++) {
        List<Record> page = new ArrayList<>();
        for (int i=0; i<1200; i++) {
            Record row = new Record(group*900+i,group*1200+i,300-i/4);
            page.add(row);
            byName.putIfAbsent(row.key,row);
            byNumber.putIfAbsent(row.id,row);
        }
        inputs.add(page);
    }
    List<Record> all = new ArrayList<>();
    for (List<Record> page:inputs) all.addAll(page);
    Set<String> seen = new HashSet<>();
    List<Record> unique = new ArrayList<>();
    for (Record row:all) if (seen.add(new String(row.key))) unique.add(row);
    Record[] rows = unique.toArray(new Record[0]);
    Arrays.sort(rows,new Rank());
    int digest = 1;
    for (Record row:rows) {
        if (byName.get(row.key)!=row || byNumber.get(row.id)!=row) return "wrong duplicate";
        digest = 31*digest+row.position;
    }
    return all.size()+"/"+seen.size()+"/"+byNumber.size()+"/"+digest;`,
  Ordered: `
    LinkedHashMap<String,Integer> map = new LinkedHashMap<>(64,0.75f,true);
    LinkedHashSet<String> keys = new LinkedHashSet<>();
    // Aa and BB have the same Java hash. Keep colliding entries reachable
    // after moving, deleting, and reinserting their neighbors.
    for (int i=0; i<180; i++) {
        String a = "Aa"+i, b = "BB"+i;
        map.put(a,i); map.put(b,-i); keys.add(a); keys.add(b);
    }
    map.put(null,null); keys.add(null);
    if (map.putIfAbsent(null,7)!=null || map.putIfAbsent(null,9)!=7) return "null";
    for (int i=0; i<180; i++) {
        String a = "Aa"+i, b = "BB"+i;
        if (!map.containsKey(a) || map.get(b)!=-i || map.putIfAbsent(a,-1)!=i) return "move";
        if (map.remove(b)!=-i || !keys.remove(a) || keys.contains(a)) return "remove";
        if (map.get(a)!=i || map.get(b)!=null || !keys.contains(b)) return "collision";
        map.put(b,i+1000); keys.add(a);
    }
    int digest = 1;
    for (Integer v:map.values()) digest = digest*31+v;
    Iterator<String> cursor = keys.iterator();
    while (cursor.hasNext()) {
        String s = cursor.next();
        if (s==null) cursor.remove();
        else digest = digest*31+s.hashCode();
    }
    if (keys.contains(null)) return "cursor";
    Object[] order = map.keySet().toArray();
    String[] items = keys.toArray(new String[keys.size()+1]);
    if (items[keys.size()]!=null) return "array";
    return map.size()+"/"+order[1]+"/"+items[0]+"/"+items[359]+"/"+digest;`,
  Identity: `
    Map<Object,Integer> identity = new IdentityHashMap<>();
    List<Object> refs = new ArrayList<>();
    for (int i=0; i<250; i++) {
        String key = new String("equal");
        if (identity.putIfAbsent(key,i)!=null) return "merged";
        refs.add(key);
    }
    int digest = 1;
    for (int i=0; i<250; i++) {
        Object key = refs.get(i);
        if (identity.get(key)!=i || identity.putIfAbsent(key,-1)!=i) return "identity";
        if ((i&1)==0) digest = digest*31+identity.remove(key);
    }
    int total = 0;
    for (Integer value:identity.values()) total+=value;
    return identity.size()+"/"+total+"/"+digest+"/"+identity.containsKey(new String("equal"));`,
  Sequence: `
    List<Integer> list = new ArrayList<>();
    int digest = 0;
    for (int i=0; i<8192; i++) {
        list.add(i); digest += list.get(i/2);
    }
    List<Integer> slice = list.subList(41,8043);
    slice.addAll(73,slice.subList(14,345));
    slice.subList(3000,3400).clear();
    Collections.reverse(slice);
    ListIterator<Integer> iter = slice.listIterator();
    while (iter.hasNext()) iter.set(iter.next()+1);
    Integer[] data = list.toArray(new Integer[0]);
    Arrays.sort(data,2,data.length-2);
    for (int n:data) digest = digest*31+n;
    return data.length+"/"+data[0]+"/"+data[8122]+"/"+digest;`,
  Capacity: `
    LinkedHashSet<Integer> seen = new LinkedHashSet<>();
    LinkedHashMap<Integer,Integer> counts = new LinkedHashMap<>();
    for (int i=12288; i>0; i--) {
        seen.add(i);
        counts.putIfAbsent(i,i);
    }
    List<Integer> list = new ArrayList<>(seen);
    Collections.sort(list);
    int digest = 1;
    for (int key:counts.keySet()) digest = 31*digest+counts.get(key);
    return seen.size()+"/"+seen.add(10)+"/"+list.get(0)+"/"+list.get(12287)+"/"+digest;`,
  Descending: `
    // A strictly decreasing object array creates the maximum number
    // of single-element runs and fills all 15 pending run slots.
    Integer[] data = new Integer[32768];
    for (int i=0; i<data.length; i++) data[i] = data.length-i;
    Arrays.sort(data);
    for (int i=0; i<data.length; i++) if (data[i]!=i+1) return "order";
    return data[0]+"/"+data[data.length-1];`,
  Mixed: `
    Map<Object,Integer> data = new LinkedHashMap<>();
    Set<Object> keys = new LinkedHashSet<>();
    for (int i=0; i<160; i++) { data.put(i,i); keys.add(i); }
    Object[] extra = { null, -1, -1L, 1L, 0.0, -0.0, Float.NaN, Double.NaN, true, "🌿", "Aa", "BB" };
    for (Object key:extra) { data.putIfAbsent(key,7); keys.add(key); }
    Key guest = new Key(9,data,keys);
    data.put(guest,99); keys.add(guest);
    Key same = new Key(9,data,keys);
    if (data.get(same)!=99 || !keys.contains(same)) return "callback";
    if (!keys.remove(same) || data.remove(same)!=99) return "guest remove";
    for (Object key:extra) if (!keys.contains(key) || data.get(key)!=7) return "mixed";
    int old = data.size();
    data.clear(); keys.clear();
    for (int i=0; i<old; i++) { data.put(2000+i,i); keys.add(2000+i); }
    if (data.containsKey(9) || keys.contains(9)) return "stale";
    return old+"/"+data.get(2010)+"/"+keys.iterator().next()+"/"+keys.size();`,
}
const imports = 'import java.util.*;'
const names = Object.keys(cases)
const checks = `
class Record {
    final String key;
    final int id, position, rank;
    Record(int id,int position,int rank) {
        this.id=id; this.position=position; this.rank=rank; key="row-"+id;
    }
}
class Rank implements Comparator<Record> {
    public int compare(Record a,Record b) { return b.rank-a.rank; }
}
class Key {
    final int id;
    final Map<Object,Integer> map;
    final Set<Object> keys;
    Key(int id,Map<Object,Integer> map,Set<Object> keys) { this.id=id; this.map=map; this.keys=keys; }
    public int hashCode() { return id; }
    public boolean equals(Object other) {
        return other instanceof Key && ((Key)other).id==id && map.get(112)==112 && keys.contains(112);
    }
}
class Checks {
    ${names.map(name=>'static String '+name+'() {'+cases[name]+'}').join('\n')}
}`
const android = `
abstract class BatchScreen extends Activity {
    abstract String run();
    public void onCreate(Bundle state) {
        super.onCreate(state);
        android.widget.Button button = new android.widget.Button(this);
        button.setAllCaps(false);
        button.setText("ready");
        button.setOnClickListener(v -> button.setText(run()));
        setContentView(button);
    }
}
${names.map(name=>'class Run'+name+' extends BatchScreen { String run() { return Checks.'+name+'(); }}').join('\n')}
class Retained extends BatchScreen {
    final LinkedHashMap<String,Integer> map = new LinkedHashMap<>(64,0.75f,true);
    final LinkedHashSet<String> set = new LinkedHashSet<>();
    final List<String> list = new ArrayList<>();
    Iterator<String> cursor;
    int step;
    Object trash;
    String run() {
        if (cursor==null) {
            for (int i=0;i<240;i++) {
                String key = "item-"+i;
                map.put(key,i); set.add(key); list.add(key);
            }
            cursor = set.iterator();
        }
        String key = "item-"+step;
        if (map.remove(key)!=step || !set.remove(key) || !key.equals(list.set(step,"removed"))) return "stale";
        if (!key.equals(cursor.next()) || map.get("item-200")!=200 || !set.contains("item-200")) return "order";
        step++;
        // Force a collection at the event boundary. The next click must
        // locate the copied nodes and the retained iterator's snapshot.
        trash = new int[32768];
        return step+"/"+map.size()+"/"+set.iterator().next();
    }
}
class Oversize extends BatchScreen {
    String run() { return ""+Collections.nCopies(12289,"entry").size(); }
}
class WeakKeys extends BatchScreen {
    final WeakHashMap<String,Integer> map = new WeakHashMap<>();
    final List<String> keep = new ArrayList<>();
    Object trash;
    String run() {
        if (keep.isEmpty()) {
            for (int i=0; i<160; i++) {
                String key = "weak-"+i;
                map.put(key,i);
                if ((i&1)==0) keep.add(key);
            }
            trash = new int[32768];
            return map.size()+"/"+map.get("weak-159");
        }
        return map.size()+"/"+map.get("weak-158")+"/"+map.containsKey("weak-159");
    }
}
`
let fixture
function load() { return fixture ??= javaFixture({imports,checks,names,android,minApi:26}) }
function screen(t,name) {
  const {guest,draw,click} = runtime(load().dex,name)
  t.after(()=>guest.destroy())
  assert.deepEqual(draw(),['ready'])
  return click
}
for(const [index,name] of names.entries()) {
  test('large Java collections agree with the JDK · '+name,sdkTest,t=>{
    const click = screen(t,'Run'+name)
    assert.deepEqual(click(),[load().expected[index]])
  })
}
test('collection indexes rebuild after compaction and preserve a held iterator',sdkTest,t=>{
  const click = screen(t,'Retained')
  for(let i=1;i<=12;i++) assert.deepEqual(click(),[i+'/'+(240-i)+'/item-'+i])
})
test('large Java collections retain an explicit size ceiling',sdkTest,t=>{
  const click = screen(t,'Oversize')
  assert.throws(click,/Java collection size limit exceeded/)
})
test('hash indexes do not retain weak keys across heap compaction',sdkTest,t=>{
  const click = screen(t,'WeakKeys')
  assert.deepEqual(click(),['160/159'])
  assert.deepEqual(click(),['80/158/false'])
})
