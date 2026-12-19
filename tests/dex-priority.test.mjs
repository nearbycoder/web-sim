import assert from 'node:assert/strict'
import test from 'node:test'
import {javaFixture,runtime,sdkTest} from './dex-helpers.mjs'

const names=[
  'Single','Natural','Reverse','Callback','KeyOrder','Checked','Invalid','WrongTypes',
  'Iterate','Delete','RemoveMoving','ArrayCopy','Bulk','Factories','ReversedGuest',
  'QueueTransfer','Heapify','ReverseSet','RawErrors','MixedUpdates',
]

const checks=`
class Key implements Comparable<Key> {
    int key;
    Key(int k){ key=k; }
    public int compareTo(Key b){ return key-b.key; }
    public boolean equals(Object other){ return other instanceof Key && ((Key)other).key==key; }
}
class Descending implements Comparator<Integer> {
    int calls;
    public int compare(Integer a,Integer b){
        calls++;
        PriorityQueue<Integer> nested=new PriorityQueue<>();
        nested.add(b); nested.add(a);
        if (nested.remove()!=Math.min(a,b)) throw new IllegalStateException();
        return b-a;
    }
}
class Switch implements Comparator<Integer> {
    int countdown;
    public int compare(Integer a,Integer b){
        if (--countdown==0) throw new IllegalStateException();
        return Integer.compare(a,b);
    }
}
class Snapshot extends ArrayList<Key> {
    int calls;
    public Object[] toArray(){
        calls++;
        return new Key[]{new Key(18),new Key(2),new Key(9),new Key(-3)};
    }
}
class Checks {
    static String QueueTransfer(){
        PriorityQueue<Integer> q=fixed();
        ArrayList<Integer> copy=new ArrayList<>(q);
        copy.addAll(1,q);
        int hash=0;
        for(Integer x:copy) hash=31*hash+x;
        return hash+"/"+copy.size()+"/"+q.size()+"/"+q.peek();
    }
    static String Heapify(){
        Snapshot items=new Snapshot();
        PriorityQueue<Key> q=new PriorityQueue<>(items);
        String s="calls:"+items.calls;
        while(!q.isEmpty()) s+="/"+q.poll().key;
        TreeSet<Integer> tree=new TreeSet<>(Collections.reverseOrder());
        tree.add(2); tree.add(7); tree.add(3);
        PriorityQueue<Integer> copy=new PriorityQueue<>(tree);
        return s+"/"+(tree.comparator()==copy.comparator())+"/"+drain(copy);
    }
    static String ReverseSet(){
        Comparator<Key> cmp=Collections.reverseOrder();
        TreeSet<Key> tree=new TreeSet<>(cmp);
        tree.add(new Key(-3)); tree.add(new Key(9)); tree.add(new Key(5));
        int best=tree.first().key;
        Comparator<Integer> extreme=new Comparator<Integer>(){
            public int compare(Integer a,Integer b){ return a<b ? Integer.MIN_VALUE : (a>b ? 1 : 0); }
        };
        return best+"/"+tree.last().key+"/"+Collections.reverseOrder(extreme).compare(1,8);
    }
    @SuppressWarnings({"rawtypes","unchecked"})
    static String RawErrors(){
        int errors=0;
        Comparator raw=Comparator.naturalOrder();
        try { raw.compare(3,"bad"); } catch(ClassCastException e){ errors++; }
        try { raw.compare(null,1); } catch(NullPointerException e){ errors++; }
        try { raw.compare("a",null); } catch(NullPointerException e){ errors++; }
        PriorityQueue q=new PriorityQueue(Comparator.reverseOrder());
        q.add(3);
        try { q.add("bad"); } catch(ClassCastException e){ errors++; }
        try { new PriorityQueue<>((Collection<Integer>)null); } catch(NullPointerException e){ errors++; }
        try { q.addAll(null); } catch(NullPointerException e){ errors++; }
        return errors+"/"+drain(q);
    }
    static String MixedUpdates(){
        PriorityQueue<Integer> q=new PriorityQueue<>();
        int state=71, hash=1;
        for(int i=0;i<125;i++) {
            state=state*1103515245+12345;
            int key=(state>>>20)%23;
            if(i%4==0 && !q.isEmpty()) hash=hash*31+q.poll();
            else if(i%3==0) hash=hash*31+(q.remove(key)?1:0);
            else q.offer(key);
        }
        Iterator<Integer> cursor=q.iterator();
        while(cursor.hasNext()) if((cursor.next()&1)!=0) cursor.remove();
        return hash+"/"+drain(q);
    }
    static String drain(Queue<?> q){
        String out="";
        while(!q.isEmpty()) out+=q.poll()+",";
        return out;
    }
    static String Single(){
        Queue<Integer> q=new PriorityQueue<>(1);
        String s=q.peek()+"/"+q.poll();
        q.offer(5);
        s+="/"+q.element()+"/"+q.poll()+"/"+q.poll()+"/"+q.isEmpty()+"/"+q.size();
        q.add(17);
        s+="/"+q.remove();
        try { q.remove(); } catch(NoSuchElementException e) { s+="/remove"; }
        try { q.element(); } catch(NoSuchElementException e) { s+="/element"; }
        return s;
    }
    static String Natural(){
        PriorityQueue<Integer> q=new PriorityQueue<>();
        for(int i=0;i<70;i++) q.offer((i*13)%31-14);
        q.add(Integer.MIN_VALUE); q.add(Integer.MAX_VALUE);
        String s=q.size()+"/"+(q.comparator()==null)+"/"+q.peek()+"/"+drain(q);
        PriorityQueue<String> words=new PriorityQueue<>();
        words.offer("xyz"); words.add("aa"); words.offer("ab"); words.add("A");
        PriorityQueue<Double> real=new PriorityQueue<>();
        real.add(Double.NaN); real.add(0d); real.add(-0d); real.add(4.25); real.add(-1.5);
        s+="/"+drain(words);
        while(!real.isEmpty()) s+="/"+Double.doubleToLongBits(real.poll());
        return s;
    }
    static String Reverse(){
        Comparator<Integer> order=Comparator.reverseOrder();
        PriorityQueue<Integer> q=new PriorityQueue<>(1,order);
        for(int i:new int[]{4,7,3,2,8,6,2,-1}) q.add(i);
        return (q.comparator()==order)+"/"+drain(q);
    }
    static String Callback(){
        Descending cmp=new Descending();
        PriorityQueue<Integer> q=new PriorityQueue<>(cmp);
        for(int i:new int[]{3,-2,7,7,1,3,10,9}) q.add(i);
        return (q.comparator()==cmp)+"/"+drain(q)+"/"+(cmp.calls>10);
    }
    static String KeyOrder(){
        PriorityQueue<Key> q=new PriorityQueue<>();
        for(int i:new int[]{4,1,-5,1,9,4}) q.offer(new Key(i));
        String s="";
        while(!q.isEmpty()) s+="/"+q.remove().key;
        return s;
    }
    static String Checked(){
        Switch cmp=new Switch();
        PriorityQueue<Integer> q=new PriorityQueue<>(cmp);
        for(int i=0;i<10;i++) q.add(i);
        String s="";
        cmp.countdown=1;
        try { q.offer(-1); } catch(IllegalStateException e) { s+="offer"; }
        return s+"/"+q.size()+"/"+q.peek()+"/"+drain(q);
    }
    static String Invalid(){
        int n=0;
        try { new PriorityQueue<Integer>(0); } catch(IllegalArgumentException e){ n++; }
        try { new PriorityQueue<Integer>(-1,null); } catch(IllegalArgumentException e){ n++; }
        PriorityQueue<Integer> q=new PriorityQueue<>();
        try { q.add(null); } catch(NullPointerException e){ n++; }
        q.add(1);
        try { q.offer(null); } catch(NullPointerException e){ n++; }
        return n+"/"+drain(q);
    }
    static String WrongTypes(){
        PriorityQueue<Object> q=new PriorityQueue<>();
        int n=0;
        try { q.offer(new Object()); } catch(ClassCastException e){ n++; }
        q.add(1);
        try { q.offer("abc"); } catch(ClassCastException e){ n++; }
        try { q.offer(new Object()); } catch(ClassCastException e){ n++; }
        return n+"/"+drain(q);
    }
    static PriorityQueue<Integer> fixed(){
        PriorityQueue<Integer> q=new PriorityQueue<>();
        for(int n:new int[]{1,5,2,6,7,3,4}) q.offer(n);
        return q;
    }
    static String Iterate(){
        PriorityQueue<Integer> q=fixed();
        Iterator<Integer> it=q.iterator();
        String s="";
        while(it.hasNext()) s+=it.next()+",";
        try { it.next(); } catch(NoSuchElementException e) { s+="end"; }
        it=q.iterator(); q.add(12);
        try { it.next(); } catch(ConcurrentModificationException e) { s+="/changed"; }
        q.clear(); q.add(3);
        return s+"/"+q.size()+"/"+q.poll();
    }
    static String Delete(){
        PriorityQueue<Key> q=new PriorityQueue<>();
        for(int i:new int[]{1,5,2,6,7,3,4}) q.add(new Key(i));
        String s=q.contains(new Key(6))+"/"+q.remove(new Key(7))+"/"+q.remove(new Key(5));
        s+="/"+q.contains(new Key(7))+"/"+q.contains(null)+"/"+q.remove(null);
        while(!q.isEmpty()) s+="/"+q.remove().key;
        return s;
    }
    static String RemoveMoving(){
        PriorityQueue<Integer> q=fixed();
        Iterator<Integer> it=q.iterator();
        String s="";
        try { it.remove(); } catch(IllegalStateException e){ s+="early/"; }
        while(it.hasNext()) {
            int n=it.next();
            s+=n+",";
            if(n>=4) it.remove();
        }
        try { it.remove(); } catch(IllegalStateException e){ s+="again"; }
        return s+"/"+drain(q);
    }
    static String ArrayCopy(){
        PriorityQueue<Integer> q=fixed();
        Integer[] small=q.toArray(new Integer[1]);
        Integer[] buffer={0,0,0,0,0,0,0,0,7};
        boolean same=q.toArray(buffer)==buffer;
        Object[] obj=q.toArray();
        obj[0]=null;
        String s=same+"/"+small.length+"/"+buffer[7]+"/"+buffer[8]+"/"+q.peek();
        try { q.toArray(new String[0]); } catch(ArrayStoreException e){ s+="/bad"; }
        try { q.toArray((Object[])null); } catch(NullPointerException e){ s+="/null"; }
        return s;
    }
    static String Bulk(){
        PriorityQueue<Integer> q=new PriorityQueue<>(Arrays.asList(8,2,6,7,4,5,1));
        PriorityQueue<Integer> reverse=new PriorityQueue<>(new Descending());
        boolean added=reverse.addAll(q);
        boolean empty=reverse.addAll(Collections.<Integer>emptyList());
        PriorityQueue<Integer> other=new PriorityQueue<>(reverse);
        String s=added+"/"+empty+"/"+(other.comparator()==reverse.comparator());
        try { reverse.addAll(reverse); } catch(IllegalArgumentException e){s+="/self";}
        try { q.addAll(Arrays.asList(3,null,20)); } catch(NullPointerException e){s+="/partial";}
        return s+"/"+drain(q)+"/"+drain(other)+"/"+drain(reverse);
    }
    static String Factories(){
        Comparator<String> a=Comparator.naturalOrder(), b=Collections.reverseOrder();
        Comparator<String> names=Collections.reverseOrder(String.CASE_INSENSITIVE_ORDER);
        String s=(a.reversed()==b)+"/"+(b.reversed()==a)+"/"+(b==Comparator.<String>reverseOrder());
        s+="/"+(Collections.<String>reverseOrder(null)==b)+"/"+(names.reversed()==String.CASE_INSENSITIVE_ORDER);
        s+="/"+a.compare("b","z")+"/"+b.compare("b","z")+"/"+names.compare("b","Z");
        PriorityQueue<String> q=new PriorityQueue<>(names);
        q.add("A"); q.add("z"); q.add("abc");
        return s+"/"+drain(q);
    }
    static String ReversedGuest(){
        Comparator<Key> reverse=Comparator.reverseOrder();
        Key[] keys={new Key(1),new Key(8),new Key(5)};
        Arrays.sort(keys,reverse);
        PriorityQueue<Key> q=new PriorityQueue<>(reverse);
        for(Key k:keys) q.add(k);
        Descending cmp=new Descending();
        Comparator<Integer> flipped=cmp.reversed();
        String s=reverse.compare(keys[0],keys[2])+"/"+keys[0].key+"/"+q.remove().key;
        s+="/"+flipped.compare(1,9)+"/"+(flipped.reversed()==cmp);
        PriorityQueue<Integer> integers=new PriorityQueue<>(flipped);
        integers.add(8); integers.add(1); integers.add(5);
        return s+"/"+drain(integers);
    }
}
`
const android=`
class Retry extends Activity {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Switch cmp=new Switch();
        PriorityQueue<Integer> q=new PriorityQueue<>(cmp);
        for(int i=0;i<15;i++) q.offer(i);
        int failures=0;
        cmp.countdown=3;
        try { q.offer(-1); } catch(IllegalStateException expected){ failures++; }
        cmp.countdown=4;
        try { q.poll(); } catch(IllegalStateException expected){ failures++; }
        cmp.countdown=2;
        try { q.remove(2); } catch(IllegalStateException expected){ failures++; }
        TextView label=new TextView(this);
        label.setText(failures+"/"+q.size()+"/"+Checks.drain(q));
        setContentView(label);
    }
}
class Reentrant extends Activity implements Comparator<Integer> {
    PriorityQueue<Integer> q;
    boolean clear;
    public int compare(Integer a,Integer b){
        if(clear){clear=false; q.clear();}
        return a-b;
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        q=new PriorityQueue<>(this);
        q.offer(8);
        clear=true;
        String outcome="missed";
        try { q.offer(2); } catch(ConcurrentModificationException expected){outcome="changed";}
        q.add(4);
        TextView label=new TextView(this);
        label.setText(outcome+"/"+q.size()+"/"+q.poll());
        setContentView(label);
    }
}
class Retained extends Activity {
    PriorityQueue<Key> q=new PriorityQueue<>(Comparator.reverseOrder());
    PriorityQueue<Integer> cursorQueue=Checks.fixed();
    Iterator<Integer> it=cursorQueue.iterator();
    int frame;
    public void onCreate(Bundle state){
        super.onCreate(state);
        for(int i=0;i<25;i++) q.add(new Key(i));
        for(int i=0;i<5;i++) it.next();
        it.remove();
        android.widget.Button label=new android.widget.Button(this);
        label.setAllCaps(false);
        label.setText("ready");
        label.setOnClickListener(v->{
            int[] scratch=new int[31000];
            scratch[0]=++frame;
            if(q.comparator()!=Comparator.<Key>reverseOrder() || q.size()!=25 || q.poll().key!=25-frame){
                label.setText("lost queue"); return;
            }
            q.offer(new Key(-frame));
            if(frame==3 && it.next()!=3 || frame==5 && it.next()!=4){
                label.setText("lost cursor"); return;
            }
            if(frame==6){ it.remove(); if(it.hasNext() || cursorQueue.contains(4)){ label.setText("moved"); return; } }
            label.setText("frame "+scratch[0]);
        });
        setContentView(label);
    }
}
`
let fixture
function launch(t,activity) {
  fixture??=javaFixture({imports:'import java.util.*;',checks,names,android,minApi:31})
  const app=runtime(fixture.dex,activity)
  t.after(()=>app.guest.close())
  return app
}
for(const [i,name] of names.entries()) {
  test('PriorityQueue and comparator behavior agrees with Java for '+name,sdkTest,t=>{
    const app=launch(t,'Check'+name)
    assert.deepEqual(app.draw(),[fixture.expected[i]])
  })
}

// The runtime stages a sift until all callbacks return. These are VM
// invariants, including cases where Java leaves behavior unspecified.
test('Throwing during a later comparison preserves pending offers, polls and removals',sdkTest,t=>{
  assert.deepEqual(launch(t,'Retry').draw(),['3/15/0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,'])
})
test('A reentrant clear invalidates an active sift without writing stale positions',sdkTest,t=>{
  assert.deepEqual(launch(t,'Reentrant').draw(),['changed/1/4'])
})
test('Queue, guest keys, comparator singleton and deferred cursor entries survive repeated GC',sdkTest,t=>{
  const {draw,click}=launch(t,'Retained')
  assert.deepEqual(draw(),['ready'])
  for(let i=1;i<=9;i++) assert.deepEqual(click(),['frame '+i])
})
