import assert from 'node:assert/strict'
import test from 'node:test'
import {javaFixture, runtime, sdkTest} from './dex-helpers.mjs'

const names=['presence','nulls','failures','customKeys','nested','mutation','accessOrder']
const checks=`
class Checks {
    static String presence(){
        HashMap<String,String> m=new HashMap<>();
        int[] calls={0};
        Function<String,String> f=s -> s+(++calls[0]);
        String a=m.computeIfAbsent("one",f);
        String b=m.computeIfAbsent("one",f);
        Map<String,String> other=m;
        other.put("two",null);
        String c=other.computeIfAbsent("two",f);
        return (a==b)+"/"+c+"/"+calls[0]+"/"+other.size()+"/"+other.get("one");
    }
    static String nulls() {
        Map<String,String> m=new HashMap<>();
        m.put("one",null);
        String a=m.computeIfAbsent("one",k -> null);
        String b=m.computeIfAbsent("two",k -> null);
        String c=m.computeIfAbsent(null,k -> k==null?"found":"bad");
        return (a==null)+"/"+(b==null)+"/"+c+"/"+m.size()+"/"+m.containsKey("one")+"/"+m.containsKey("two");
    }
    static String failures(){
        HashMap<String,String> m=new HashMap<>();
        m.put("one","value");
        String result="";
        try { m.computeIfAbsent("one",null); } catch(NullPointerException e){ result+="null"; }
        try { m.computeIfAbsent("two",k -> {throw new IllegalArgumentException("expected");}); }
        catch(IllegalArgumentException e){ result+="/"+e.getMessage(); }
        try { Collections.unmodifiableMap(m).computeIfAbsent("one",k->"invalid"); }
        catch(UnsupportedOperationException e){ result+="/readonly"; }
        return result+"/"+m.size()+"/"+m.containsKey("two");
    }
    static class Key {
        final int id;
        Key(int id){this.id=id;}
        public boolean equals(Object o){return o instanceof Key && ((Key)o).id==id;}
        public int hashCode(){return id;}
    }
    static String customKeys(){
        HashMap<Key,String> m=new HashMap<>();
        Key stored=new Key(7), requested=new Key(7);
        m.put(stored,null);
        String first=m.computeIfAbsent(requested,k -> k==requested?"called":"wrong");
        String second=m.computeIfAbsent(new Key(7),k -> "again");
        String third=m.computeIfAbsent(new Key(8),k -> "other");
        return first+"/"+second+"/"+third+"/"+m.size()+"/"+m.get(stored);
    }
    static String nested(){
        HashMap<Integer,String> left=new HashMap<>(),right=new HashMap<>();
        for(int i=0;i<80;i++)left.put(i,"v"+i);
        String a=left.computeIfAbsent(95,k -> right.computeIfAbsent(k,s -> "v"+s));
        return a+"/"+(right.get(95)==left.get(95))+"/"+left.size()+"/"+left.get(50);
    }
    static String mutation(){
        HashMap<String,String> m=new HashMap<>();
        String status="bad";
        try {m.computeIfAbsent("x",k -> {m.put("y","kept");return "wrong";});}
        catch(ConcurrentModificationException e){status="changed";}
        return status+"/"+m.get("y")+"/"+m.containsKey("x");
    }
    static String accessOrder(){
        LinkedHashMap<String,String> m=new LinkedHashMap<>(8,0.75f,true);
        m.put("first","a");m.put("second","b");m.put("third","c");
        String hit=m.computeIfAbsent("first",k -> "wrong");
        return hit+"/"+m.keySet().iterator().next();
    }
}`
let fixture
for(const [index,name] of names.entries())test('Map.computeIfAbsent agrees with the JDK for '+name,sdkTest,t=>{
  fixture??=javaFixture({imports:'import java.util.*; import java.util.function.Function;',checks,names,minApi:26})
  const app=runtime(fixture.dex,'Check'+name)
  t.after(()=>app.guest.destroy())
  assert.deepEqual(app.draw(),[fixture.expected[index]])
})
