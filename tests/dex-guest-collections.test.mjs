import assert from 'node:assert/strict'
import test from 'node:test'
import { javaFixture, runtime, sdkTest } from './dex-helpers.mjs'

// Both the JDK and the guest execute these same classes. The element
// counts and iteration state belong to the subclass, outside the VM's
// built-in collection backing store.
const checks = `
class Names extends AbstractSet<String> {
    int estimate, fail, sizes, iterators;
    String[] data;
    Names(int size, String... names){ estimate=size; data=names; }
    public int size(){ sizes++; if(fail==1) throw new IllegalStateException("size"); return estimate; }
    public Iterator<String> iterator(){
        iterators++;
        if(fail==2) throw new IllegalStateException("iterator");
        return new Iterator<String>(){
            int pos;
            public boolean hasNext() {
                if(fail==3 && pos==1) throw new IllegalStateException("hasNext");
                return pos<data.length;
            }
            public String next(){
                if(fail==4 && pos==1) throw new IllegalStateException("next");
                if(pos>=data.length) throw new NoSuchElementException();
                return data[pos++];
            }
        };
    }
}
class Derived extends Names { Derived(){super(3,"one",null,"three");} }
class Forward extends AbstractCollection<Object> {
    final List<Object> values=new ArrayList<>();
    public int size(){return values.size();}
    public Iterator<Object> iterator(){return values.iterator();}
}
class Indexed extends AbstractList<String> {
    public int size(){return 3;}
    public String get(int i){if (i<0 || i>=3) throw new IndexOutOfBoundsException(); return "row"+i;}
}
class Remaining extends AbstractCollection<String> {
    final Iterator<String> active=new Indexed().iterator();
    public int size(){return 2;}
    public Iterator<String> iterator(){active.next(); return active;}
}
class Broken extends AbstractCollection<String> {
    public int size(){return 2;}
    public Iterator<String> iterator(){return null;}
}
class Custom extends Names {
    Custom(){super(1,"first");}
    public Object[] toArray(){return new Object[]{"own",super.toArray()[0]};}
}
class Checks {
    static String show(Object[] values){
        StringBuilder out=new StringBuilder();
        for(Object value:values) out.append(value).append("|");
        return out.toString();
    }
    static String scalar(){
        Names names=new Derived();
        StringBuilder out=new StringBuilder();
        out.append(names.size()).append("/").append(names.isEmpty()).append("/");
        for(String item:names) out.append(item).append("|");
        return out+"/"+names.sizes+"/"+names.iterators;
    }
    static String untyped(){
        Names names=new Derived();
        Object[] values=names.toArray();
        return (values.getClass()==Object[].class)+"/"+show(values)+names.sizes+"/"+names.iterators;
    }
    static String typed(){
        Set<String> names=new Derived();
        String[] target={"x","y","z","sentinel","tail"};
        String[] result=names.toArray(target);
        String[] exact={"a","b","c"};
        return (target==result)+"/"+show(result)+"/"+(names.toArray(exact)==exact)+"/"+show(exact);
    }
    static String shortTarget(){
        String[] first={"initial"};
        String[] result=new Derived().toArray(first);
        return (first==result)+"/"+(result.getClass()==String[].class)+"/"+show(result)+"/"+show(first);
    }
    static String estimate(){
        String[] a={"A","B","C"};
        String[] b={"D","E"};
        String[] reduced=new Names(8,"one","two").toArray(a);
        String[] grown=new Names(0,"a","b","c","d").toArray(b);
        return (a==reduced)+"/"+show(reduced)+"/"+(b==grown)+"/"+show(grown)+"/"+show(b);
    }
    static String nativeIterator(){
        Forward rows=new Forward();
        rows.values.add("apple"); rows.values.add(null);
        Object[] a=rows.toArray();
        rows.values.add("pear");
        return show(a)+"/"+show(rows.toArray(new String[0]));
    }
    static String typeFailure(){
        Forward rows=new Forward();
        rows.values.add("written"); rows.values.add(Integer.valueOf(2));
        String[] target={"old","second","tail"};
        try { rows.toArray(target); return "missed"; }
        catch(ArrayStoreException expected){ return show(target); }
    }
    static String iteratorFailure(){
        StringBuilder out=new StringBuilder();
        for(int failure=1;failure<=4;failure++){
            Names rows=new Names(2,"first","second");
            rows.fail=failure;
            String[] target={"x","y"};
            try { rows.toArray(target); return "missed"; }
            catch(IllegalStateException expected){ out.append(expected.getMessage()).append("/").append(show(target)); }
        }
        return out.toString();
    }
    static String empty(){
        Names empty=new Names(0);
        String[] target={"x","tail"};
        try { empty.toArray((String[])null); return "missed"; }
        catch(NullPointerException expected){}
        return show(empty.toArray(target))+empty.toArray(new String[0]).length+"/"+empty.sizes+"/"+empty.iterators;
    }
    static String indexed(){
        Indexed rows=new Indexed();
        return show(rows.toArray())+"/"+show(rows.toArray(new String[0]));
    }
    static String position(){
        Remaining items=new Remaining();
        return show(items.toArray(new String[0]))+items.active.hasNext();
    }
    static String nullIterator(){
        try { new Broken().toArray(); return "missed"; }
        catch(NullPointerException expected){return "null iterator";}
    }
    static String delegate(){
        Collection<String> view=Collections.unmodifiableSet(new Derived());
        return show(view.toArray(new String[0]))+"/"+show(new Custom().toArray());
    }
    static String batch(){
        ArrayList<String> copy=new ArrayList<>(new Derived());
        copy.addAll(1,new Names(1,"inserted"));
        return show(copy.toArray());
    }
    static String failedBatch(){
        ArrayList<String> copy=new ArrayList<>();
        copy.add("before");
        Names rows=new Names(2,"first","second");
        rows.fail=4;
        try{copy.addAll(rows);return "missed";}
        catch(IllegalStateException expected){return show(copy.toArray());}
    }
}
`
const names=['scalar','untyped','typed','shortTarget','estimate','nativeIterator','typeFailure',
  'iteratorFailure','empty','indexed','position','nullIterator','delegate','batch','failedBatch']
let fixture
for(const [index,name] of names.entries()) {
  test('inherited collection methods match the JDK · '+name,sdkTest,t=>{
    fixture ??= javaFixture({imports:'import java.util.*;',checks,names})
    const {guest,draw}=runtime(fixture.dex,'Check'+name)
    t.after(guest.close)
    assert.deepEqual(draw(),[fixture.expected[index]])
  })
}
