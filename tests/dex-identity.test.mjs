import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, runtime, sdkTest } from './dex-helpers.mjs'

const source = `
import android.app.Activity;
import android.os.Bundle;
import android.widget.TextView;
import java.util.*;
import java.io.Serializable;

@SuppressWarnings({"deprecation","unchecked"})
abstract class Probe extends Activity {
    String result="";
    Integer a=new Integer(2500), b=new Integer(2500), c=new Integer(2500);
    String first=new String("same"), second=new String("same");
    IdentityHashMap<Object,Object> map=new IdentityHashMap<>(3);
    void ok(String flag){result+=flag;}
    abstract void check();
    public void onCreate(Bundle b){
        super.onCreate(b);
        check();
        TextView label=new TextView(this);
        label.setText(result);
        setContentView(label);
    }
}

class MapSet extends Probe {
    void check(){
        IdentityHashMap<Object,Boolean> base=new IdentityHashMap<>();
        Set<Object> set=Collections.newSetFromMap(base);
        if(set.add(a) && !set.add(a) && set.add(b) && set.add(null) && set.size()==3 &&
            !set.contains(c) && base.get(a)==Boolean.TRUE && base.containsKey(null)) ok("A");
        base.remove(a); base.put(c,Boolean.TRUE);
        if(set.contains(c) && !set.contains(a) && set.remove(null) && base.size()==2) ok("B");
        Iterator<Object> it=set.iterator();
        while(it.hasNext()) { if(it.next()==b) it.remove(); }
        if(set.size()==1 && base.containsKey(c) && !base.containsKey(b)) ok("I");
        try{Collections.newSetFromMap(base);}catch(IllegalArgumentException expected){ok("E");}
        set.clear(); if(base.isEmpty()) ok("C");
        Map<Object,Boolean> normal=new HashMap<>();
        Set<Object> regular=Collections.newSetFromMap(normal);
        if(regular.add(a) && !regular.add(b) && regular.contains(c) && normal.size()==1) ok("N");
        try{Collections.newSetFromMap(null);}catch(NullPointerException expected){ok("Z");}
    }
}
class Update extends Probe {
    void check(){
        map.put(a,first); map.put(b,second); map.put(null,null);
        int hash=(System.identityHashCode(a)^System.identityHashCode(first))+
                 (System.identityHashCode(b)^System.identityHashCode(second));
        if(map.hashCode()==hash && map.entrySet().hashCode()==hash) ok("H");
        Map<?,?> copy=(Map<?,?>)map.clone();
        if(map.equals(copy) && copy.equals(map) && map!=copy) ok("C");
        if(!map.replace(a,second,c) && map.replace(a,first,c) && map.replace(null,second)==null &&
           map.get(null)==second && !map.remove(b,first) && map.remove(b,second)) ok("R");
        if(!map.equals(copy) && copy.get(a)==first && copy.size()==3) ok("D");
        Set<Object> keys=map.keySet(); Collection<Object> values=map.values();
        map.put(b,first);
        if(keys.size()==3 && keys.contains(b) && !keys.contains(c) && values.contains(first) &&
            !values.contains(new String("same")) && values.remove(first) && !keys.contains(b)) ok("V");
        if(keys.remove(null) && keys.size()==1 && map.size()==1 && map.get(a)==c) ok("K");
        Map.Entry<Object,Object> e=map.entrySet().iterator().next();
        if(e.getKey()==a && e.getValue()==c && e.setValue(first)==c && map.get(a)==first &&
           e.hashCode()==(System.identityHashCode(a)^System.identityHashCode(first))) ok("E");
        if(map.entrySet().contains(e) && map.entrySet().remove(e) && map.isEmpty()) ok("X");
    }
}
class Many extends Probe {
    void check(){
        IdentityHashMap<Object,Boolean> base=new IdentityHashMap<>();
        Set<Object> keys=Collections.newSetFromMap(base);
        List<Object> names=new ArrayList<>(); names.add(first); names.add(second); names.add(first);
        if(keys.addAll(names) && !keys.addAll(keys) && keys.size()==2 && keys.containsAll(names)) ok("A");
        names.clear(); names.add(new String("same"));
        if(!keys.containsAll(names)) ok("I");
        names.clear(); names.add(a); names.add(b); keys.add(c);
        if(keys.addAll(names) && keys.size()==5 && keys.removeAll(names) && keys.contains(c)) ok("B");
        keys.remove(c); keys.addAll(names); if(keys.retainAll(names) && keys.size()==2 && keys.contains(a) && keys.contains(b)) ok("R");
        if(keys.toArray().length==2 && new ArrayList<>(keys).size()==2 && keys.removeAll(keys) && keys.isEmpty()) ok("S");
        Set<Object> readonly=Collections.unmodifiableSet(keys); keys.add(a);
        if(readonly.contains(a) && !readonly.contains(b)) ok("W");
        try{readonly.remove(a);}catch(UnsupportedOperationException expected){ok("X");}
    }
}
class Cursors extends Probe {
    void check(){
        map.put(a,first); map.put(b,second);
        Iterator<Object> cursor=map.keySet().iterator();
        try{cursor.remove();}catch(IllegalStateException expected){ok("I");}
        Object k=cursor.next();
        map.put(k,c);
        cursor.remove();
        if(map.size()==1 && !map.containsKey(k)) ok("R");
        try{cursor.remove();}catch(IllegalStateException expected){ok("D");}
        map.put(null,null);
        try{cursor.next();}catch(ConcurrentModificationException expected){ok("F");}
        Iterator<Object> values=map.values().iterator();
        while(values.hasNext()){values.next(); values.remove();}
        try{values.next();}catch(NoSuchElementException expected){ok("N");}
        if(map.isEmpty()) ok("E");
    }
}
class Direct extends Probe {
    void check(){
        Map<Object,Object> m=map;
        if(a!=b && a.equals(b) && first!=second && first.equals(second)) ok("D");
        m.put(a,first); m.put(b,second); m.put(null,null);
        if(m.size()==3 && m.get(a)==first && m.get(b)==second && m.get(c)==null && !m.containsKey(c)) ok("K");
        if(m.containsValue(first) && !m.containsValue(new String("same")) && m.containsKey(null) &&
            m.containsValue(null) && map.getOrDefault(null,c)==null && map.getOrDefault(c,b)==b) ok("V");
        if(map.putIfAbsent(null,c)==null && map.get(null)==c && map.put(a,b)==first && map.remove(a)==b &&
            map.remove(a)==null && map.size()==2 && map.get(b)==second) ok("U");
        Object o=map;
        if(o instanceof IdentityHashMap && o instanceof Map && o instanceof AbstractMap && o instanceof Serializable &&
            o instanceof Cloneable && !(o instanceof HashMap) && !(o instanceof java.util.concurrent.ConcurrentMap)) ok("T");
        try{new IdentityHashMap<>(-1);}catch(IllegalArgumentException expected){ok("E");}
        m.clear(); if(m.isEmpty()) ok("C");
    }
}

class Copy extends Probe {
    void check(){
        map.put(first,a); map.put(second,b); map.put(null,null);
        IdentityHashMap<Object,Object> copied=new IdentityHashMap<>(map);
        Map<Object,Object> m=new IdentityHashMap<>();
        m.putAll(map); m.putAll(m);
        if(copied.size()==3 && m.size()==3 && m.get(first)==a && m.get(second)==b &&
            m.containsKey(null) && copied.get(first)==a && copied.get(second)==b) ok("M");
        int seen=0;
        for(Map.Entry<Object,Object> e:copied.entrySet()){
            if(e.getKey()==first && e.getValue()==a) seen|=1;
            if(e.getKey()==second && e.getValue()==b) seen|=2;
            if(e.getKey()==null && e.getValue()==null) seen|=4;
        }
        if(seen==7) ok("E");
        Map<Object,Object> read=Collections.unmodifiableMap(m);
        if(read.get(first)==a && read.get(second)==b && !read.containsKey(new String("same"))) ok("R");
        map.clear(); if(m.size()==3 && copied.size()==3) ok("C");
        Map<Object,Object> ordinary=new HashMap<>(); ordinary.putAll(copied);
        if(ordinary.size()==2 && ordinary.containsKey(new String("same"))) ok("H");
    }
}
`
let dex
for (const [name,expected,title] of [
  ['Update','HCRDVKEX','exposes live views, shallow clone and identity-based entry updates'],
  ['Many','AIBRSWX','keeps newSetFromMap bulk operations and read-only views live'],
  ['Cursors','IRDFNE','supports iterator removal and reports invalid cursor operations'],
  ['MapSet','ABIECNZ','backs Collections.newSetFromMap with the supplied map and its key semantics'],
  ['Direct','DKVUTEC','distinguishes equal keys and values through Map and concrete dispatch'],
  ['Copy','MERCH','preserves equal keys when copying, iterating entries and wrapping maps'],
]) test('IdentityHashMap '+title,sdkTest,t=>{
  dex ??= compileJava(source,26)
  const {guest,draw}=runtime(dex,name)
  t.after(()=>guest.close())
  assert.deepEqual(draw(),[expected])
})
