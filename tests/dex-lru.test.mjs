import assert from 'node:assert/strict'
import test from 'node:test'
import { byId, metrics } from '../runtime/devices.mjs'
import { compileJava, phone, runtime, sdkTest } from './dex-helpers.mjs'

const source = `
import android.app.Activity;
import android.os.Bundle;
import android.util.LruCache;
import android.widget.TextView;
import java.util.Map;

abstract class Probe extends Activity {
    String log="";
    void ok(String s){log+=s;}
    abstract void check();
    public void onCreate(Bundle state) {
        super.onCreate(state);
        check();
        TextView text=new TextView(this);
        text.setText(log); setContentView(text);
    }
}

class Basic extends Probe {
    void check(){
        LruCache<String,Integer> c=new LruCache<>(2);
        if(c.size()==0 && c.maxSize()==2 && c.get("x")==null) ok("I");
        c.put("a",1); c.put("b",2);
        if(c.get(new String("a"))==1) ok("H");
        Map<String,Integer> before=c.snapshot();
        String order="";
        for(String key:before.keySet()) order+=key;
        if(order.equals("ba")) ok("O");
        c.put("c",3);
        if(c.get("b")==null && c.size()==2 && c.evictionCount()==1) ok("E");
        if(c.put("a",5)==1 && c.putCount()==4 && c.createCount()==0 && c.remove("c")==3 && c.remove("c")==null) ok("P");
        if(c.hitCount()==1 && c.missCount()==2 && c.toString().equals("LruCache[maxSize=2,hits=1,misses=2,hitRate=33%]")) ok("S");
        c.evictAll();
        if(c.size()==0 && c.evictionCount()==2 && before.size()==2 && before.get("a")==1) ok("D");
        before.clear(); if(c.size()==0) ok("C");
    }
}
class Weights extends LruCache<String,String>{
    String events="";
    int weighed;
    Weights(int n){super(n);}
    protected int sizeOf(String k,String v){weighed++;return v.length();}
    protected String create(String k){ return "d".equals(k) ? "new" : super.create(k); }
    protected void entryRemoved(boolean evicted,String key,String old,String next){
        super.entryRemoved(evicted,key,old,next);
        events+=(evicted?"E":"R")+key+old+(next==null?"-":next)+"/";
    }
}
class Child extends Weights { Child(){super(5);} }
class Weighted extends Probe {
    void check(){
        Child c=new Child();
        c.put("a","12"); c.put("b","345"); c.get("a"); c.put("c","x");
        if(c.size()==3 && c.events.equals("Eb345-/")) ok("W");
        if("12".equals(c.put("a","44")) && "x".equals(c.remove("c")) &&
            c.events.equals("Eb345-/Ra1244/Rcx-/")) ok("R");
        if("new".equals(c.get("d")) && c.get("none")==null && c.createCount()==1 && c.missCount()==2 &&
            c.size()==5 && c.hitCount()==1 && c.putCount()==4) ok("C");
        c.resize(1);
        if(c.size()==0 && c.maxSize()==1 && c.evictionCount()==3 && c.weighed==10) ok("T");
        if(c.events.equals("Eb345-/Ra1244/Rcx-/Ea44-/Ednew-/")) ok("O");
        c.put("zero",""); c.trimToSize(0);
        if(c.snapshot().containsKey("zero") && c.size()==0) ok("Z");
        c.evictAll();
        if(c.snapshot().isEmpty() && c.evictionCount()==4) ok("A");
    }
}
class Racing extends LruCache<String,String> {
    String log="";
    Racing(){super(1);}
    protected String create(String key) {
        put(key,"winner"); return "discarded";
    }
    protected void entryRemoved(boolean evict,String key,String old,String value){
        if(!evict && "discarded".equals(old) && "winner".equals(value) && get(key)==value) log+="C";
        if(evict && "k".equals(key)) { log+="E"; put("nested","inside"); }
        if(evict && "outer".equals(key)) log+="N";
    }
}
class Nested extends Probe {
    void check(){
        Racing r=new Racing();
        if("winner".equals(r.get("k")) && r.createCount()==1 && r.missCount()==1 &&
            r.hitCount()==1 && r.putCount()==1 && r.size()==1) ok("W");
        r.put("outer","value");
        if("inside".equals(r.get("nested")) && r.size()==1 && r.evictionCount()==2) ok("I");
        ok(r.log);
    }
}
class Faults extends LruCache<String,String> {
    Faults(){super(2);}
    protected int sizeOf(String key,String value){
        if("negative".equals(key)) return -1;
        if("throw".equals(key)) throw new ArithmeticException("size");
        return super.sizeOf(key,value);
    }
    protected String create(String key){throw new IllegalArgumentException("create");}
    protected void entryRemoved(boolean evicted,String key,String old,String next){
        if(evicted || next!=null) throw new IllegalArgumentException("retire");
    }
}
class Errors extends Probe {
    void check(){
        try{new LruCache<>(0);}catch(IllegalArgumentException expected){ok("M");}
        Faults c=new Faults();
        try{c.resize(-1);}catch(IllegalArgumentException expected){ok("R");}
        try{c.put("a",null);}catch(NullPointerException expected){ok("P");}
        try{c.get(null);}catch(NullPointerException expected){ok("G");}
        try{c.remove(null);}catch(NullPointerException expected){ok("N");}
        try{c.put("negative","x");}catch(IllegalStateException expected){ok("S");}
        try{c.put("throw","x");}catch(ArithmeticException expected){ok("T");}
        try{c.get("absent");}catch(IllegalArgumentException expected){ok("C");}
        if(c.size()==0 && c.putCount()==2 && c.missCount()==1) ok("U");
        c.put("a","one");
        try{c.put("a","two");}catch(IllegalArgumentException expected){ok("X");}
        if("two".equals(c.get("a")) && c.size()==1) ok("W");
        try{c.evictAll();}catch(IllegalArgumentException expected){ok("E");}
        if(c.evictionCount()==1 && c.size()==0) ok("A");
    }
}
class Survives extends Probe {
    static Weights c=new Weights(6);
    void check(){
        if(c.size()==0) c.put("held","base");
        c.put("one","a"); c.put("two","b"); c.get("held"); c.put("three","c");
        if(c.size()==6 && !c.snapshot().containsKey("one") && "base".equals(c.get("held"))) ok("S");
        c.remove("two"); c.remove("three"); c.events="";
    }
}
`

let dex
function open(t,name) {
  dex ??=compileJava(source,26)
  const session=runtime(dex,name)
  t.after(()=>session.guest.close())
  return session
}
for (const [name,expected,title] of [
  ['Basic','IHOEPSDC','orders snapshots by access, evicts the oldest and tracks statistics'],
  ['Weighted','WRCTOZA','uses inherited guest sizeOf, create and entryRemoved with zero-size entries'],
  ['Nested','WICEN','preserves a reentrant winning value and nested eviction callbacks'],
  ['Errors','MRPGNSTCUXWEA','propagates validation and guest callback errors to the original invoke'],
]) test('LruCache '+title,sdkTest,t=>assert.deepEqual(open(t,name).draw(),[expected]))

test('LruCache entries and callbacks remain valid after repeated activity recreation and collection',sdkTest,t=>{
  const {guest,draw}=open(t,'Survives')
  assert.deepEqual(draw(),['S'])
  const folded=metrics(byId.get('galaxy-z-fold8'),true,false)
  for(let i=0;i<32;i++){
    assert.equal(guest.configure(i%2?phone:folded,false),true)
    assert.deepEqual(draw(),['S'])
  }
})
