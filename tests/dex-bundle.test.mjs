import assert from 'node:assert/strict'
import test from 'node:test'
import { byId, metrics } from '../runtime/devices.mjs'
import { compileJava, phone, runtime, sdkTest } from './dex-helpers.mjs'

// This fixture stores references only within one guest. The Parcel writer
// deliberately throws so recreation cannot silently rely on a host codec.
const source = `
import android.app.Activity;
import android.content.Intent;
import android.os.*;
import android.util.Size;
import android.util.SizeF;
import android.util.SparseArray;
import android.widget.TextView;
import java.io.Serializable;
import java.util.ArrayList;

@SuppressWarnings("deprecation")
abstract class Screen extends Activity {
    String log = "";
    abstract void check(Bundle state);
    void add(String s) { log += s; }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        check(state);
        TextView label = new TextView(this);
        label.setText(log);
        setContentView(label);
    }
}

@SuppressWarnings("deprecation")
class Scalars extends Screen {
    void check(Bundle state) {
        Bundle b = new Bundle(8);
        BaseBundle base = b;
        base.putInt("i",-37); b.putByte("b",(byte)-3); b.putShort("s",(short)-12345);
        b.putFloat("f",1.25f); b.putChar("c",'\u4e16'); b.putBoolean("z",true);
        b.putLong("l",0x100000009L); b.putDouble("d",-2.125);
        if (b.getByte("b")==-3 && b.getByte("b",(byte)1).byteValue()==-3 &&
             b.getShort("s")==-12345 && b.getChar("c")=='\u4e16' && b.getFloat("f")==1.25f) add("P");
        if (base.getLong("l")==0x100000009L && base.getDouble("d")==-2.125 &&
             base.getInt("i")==-37 && base.getBoolean("z")) add("W");
        if (base.get("i") instanceof Integer && ((Integer)base.get("i")).intValue()==-37 &&
             b.get("z")==Boolean.TRUE && b.get("f") instanceof Float && b.get("d") instanceof Double) add("B");
        if (b.getInt("b",12)==12 && b.getLong("i",44)==44 && b.getBoolean("i",false)==false &&
             b.getByte("s",(byte)-5).byteValue()==-5 && b.getString("i","fallback").equals("fallback")) add("D");
        b.putString(null,null);
        if (b.containsKey(null) && b.get(null)==null && "or".equals(b.getString(null,"or"))) add("N");
        b.putString("i","replaced");
        if (b.size()==9 && b.keySet().contains("z") && b.getInt("i")==0 && "replaced".equals(b.getCharSequence("i"))) add("R");
        b.remove(null); b.remove("unused");
        if(b.size()==8 && !b.containsKey(null)) add("K");
        b.clear(); if(b.isEmpty() && b.size()==0 && !base.containsKey("s")) add("C");
    }
}

class ArraysOnly extends Screen {
    void check(Bundle state) {
        Bundle b = new Bundle();
        int[] ints={1,2}; b.putIntArray("int",ints); ints[1]=9;
        b.putLongArray("long",new long[]{-1L,0x200000007L});
        b.putBooleanArray("bool",new boolean[]{true,false});
        b.putFloatArray("float",new float[]{-0.5f});
        b.putDoubleArray("double",new double[]{2.125});
        b.putCharArray("char",new char[]{'A'});
        b.putByteArray("byte",new byte[]{-123});
        b.putShortArray("short",new short[]{-1234});
        b.putStringArray("s",new String[]{"yes",null});
        b.putCharSequenceArray("c",new CharSequence[]{"seven"});
        if(b.getIntArray("int")==ints && b.getIntArray("int")[1]==9 && b.getLongArray("long")[1]==0x200000007L &&
            b.getBooleanArray("bool")[0] && b.getShortArray("short")[0]==-1234) add("I");
        if(b.getFloatArray("float")[0]==-0.5f && b.getDoubleArray("double")[0]==2.125 &&
            b.getByteArray("byte")[0]==-123 && b.getCharArray("char")[0]=='A') add("F");
        if(b.getStringArray("s")[1]==null && "seven".equals(b.getCharSequenceArray("c")[0])) add("S");
        if(b.getLongArray("int")==null && b.getIntArray("missing")==null && b.getByteArray("short")==null) add("T");
    }
}

class Card implements Parcelable {
    int id;
    Card(int n){id=n;}
    public void writeToParcel(Parcel parcel,int flags){ throw new AssertionError(); }
    public int describeContents(){return 0;}
}
class Saved implements Serializable { int n=91; }
@SuppressWarnings("deprecation")
class ObjectsOnly extends Screen {
    void check(Bundle state){
        Card c = new Card(7);
        Bundle b = new Bundle();
        b.putParcelable("card",c);
        if(b.getParcelable("card")==c && b.getParcelable("card",Card.class)==c &&
            b.getParcelable("card",Parcelable.class)==c && b.getParcelable("card",Intent.class)==null) add("C");
        Card[] cards={null,c}; b.putParcelableArray("array",cards);
        if(b.getParcelableArray("array")==cards && b.getParcelableArray("array",Card.class)==cards &&
            (Object)b.getParcelableArray("array",Intent.class)==cards) add("A");
        ArrayList<Card> list = new ArrayList<>(); list.add(c); list.add(null);
        b.putParcelableArrayList("list",list);
        if(b.getParcelableArrayList("list",Card.class)==list &&
            (Object)b.getParcelableArrayList("list",Intent.class)==list && (Object)b.getStringArrayList("list")==list) add("L");
        SparseArray<Card> sparse=new SparseArray<>(); sparse.put(101,c);
        b.putSparseParcelableArray("sparse",sparse);
        if(b.getSparseParcelableArray("sparse",Card.class)==sparse &&
             (Object)b.getSparseParcelableArray("sparse",Intent.class)==sparse) add("S");
        Saved s=new Saved(); b.putSerializable("saved",s);
        if(b.getSerializable("saved")==s && b.getSerializable("saved",Saved.class)==s &&
             b.getSerializable("saved",String.class)==null && b.getSerializable("card")==null &&
             b.getParcelable("saved",Saved.class)==null) add("J");
        Binder binder=new Binder(); b.putBinder("binder",binder);
        Size size=new Size(22,33); SizeF sizeF=new SizeF(1.25f,47.5f);
        b.putSize("size",size); b.putSizeF("sizeF",sizeF);
        if(b.getBinder("binder")==binder && b.getSize("size")==size &&
             b.getSizeF("sizeF")==sizeF && b.getSizeF("sizeF").getHeight()==47.5f) add("V");
    }
}

class Copies extends Screen {
    void check(Bundle state) {
        PersistableBundle saved = new PersistableBundle(); saved.putInt("n",17);
        PersistableBundle parent = new PersistableBundle(); parent.putPersistableBundle("child",saved);
        PersistableBundle cloned = (PersistableBundle)parent.clone();
        if(cloned.getPersistableBundle("child")==saved && cloned!=parent) add("P");
        Bundle b = new Bundle(saved); b.putBundle("self",b);
        ClassLoader loader = b.getClassLoader(); b.setClassLoader(loader);
        Bundle copy = new Bundle(b); copy.putAll(b); copy.putAll(copy); b.clear();
        if(copy.size()==2 && copy.getInt("n")==17 && copy.getBundle("self")==b &&
            copy.getClassLoader()==loader && loader!=null) add("C");
        Bundle x = new Bundle(loader); x.putAll(saved); x.setClassLoader(null);
        if(x.getClassLoader()==null && x.getInt("n")==17) add("L");
        Intent i = new Intent().putExtra("count",7).putExtra("shown",true).putExtra("title","yes");
        Intent j = new Intent(i); Bundle extras=j.getExtras();
        if(extras.size()==3 && extras.getInt("count")==7 && extras.getBoolean("shown") &&
            "yes".equals(extras.getString("title")) && j.getBooleanExtra("shown",false) &&
            j.getIntExtra("shown",-1)==-1 && j.getStringExtra("count")==null) add("I");
        extras.clear(); if(j.hasExtra("shown") && j.getIntExtra("count",0)==7) add("D");
    }
}

class FoldState extends Screen {
    public void onSaveInstanceState(Bundle b){
        super.onSaveInstanceState(b);
        ArrayList<Integer> ids = new ArrayList<>(); ids.add(11); ids.add(-9); b.putIntegerArrayList("ids",ids);
        ArrayList<String> names = new ArrayList<>(); names.add("ready"); b.putStringArrayList("names",names);
        ArrayList<CharSequence> titles = new ArrayList<>(); titles.add(new StringBuilder("list")); b.putCharSequenceArrayList("titles",titles);
        b.putParcelable("item",new Card(13)); b.putSerializable("saved",new Saved());
        b.putLong("bits",0x100000009L);
    }
    void check(Bundle b) {
        if(b==null){add("initial");return;}
        if(b.getIntegerArrayList("ids").get(1)==-9 && "ready".equals(b.getStringArrayList("names").get(0)) &&
            (Object)b.getStringArrayList("ids")==b.getIntegerArrayList("ids") &&
            (Object)b.getIntegerArrayList("names")==b.getStringArrayList("names")) add("L");
        if("list".equals(b.getCharSequenceArrayList("titles").get(0).toString())) add("T");
        if(b.getParcelable("item",Card.class).id==13 && b.getSerializable("saved",Saved.class).n==91 &&
            b.getLong("bits")==0x100000009L) add("R");
    }
}
class Keys extends Screen {
    String order(java.util.Set<String> keys){
        String result="";
        for(String key:keys) result+=key==null?"_":key;
        return result;
    }
    void check(Bundle state) {
        Bundle b = new Bundle();
        java.util.Set<String> keys=b.keySet();
        b.putInt("BB",1); b.putInt("z",2); b.putInt("Aa",3);
        b.putInt("a",4); b.putString(null,null); b.putInt("zzzzzz",5);
        if(keys.size()==6 && keys.contains(null) && keys.contains(new String("z"))) add("L");
        // "zzzzzz" has a negative hash and "BB" collides with "Aa".
        if(order(keys).equals("zzzzzz_azBBAa")) add("O");
        Bundle copy = new Bundle(b); b.putInt("BB",8);
        if(order(copy.keySet()).equals(order(keys)) && copy.getInt("BB")==1) add("C");
        b.remove("a"); keys.remove(null);
        if(!keys.contains("a") && !b.containsKey(null) && b.size()==4) add("R");
        java.util.Iterator<String> it=keys.iterator();
        while(it.hasNext()) if("BB".equals(it.next())) it.remove();
        if(!b.containsKey("BB") && "zzzzzzzAa".equals(order(keys))) add("I");
        try { keys.add("not allowed"); } catch(UnsupportedOperationException expected){add("A");}
        keys.clear(); if(b.isEmpty() && copy.size()==6) add("Z");
    }
}
class RetainedKeys extends Screen {
    static java.util.Set<String> keys;
    static java.util.Iterator<String> cursor;
    static java.lang.ref.WeakReference<Card> item;
    static java.lang.ref.WeakReference<Object> marker;
    Object churn;
    void check(Bundle state) {
        if(keys==null){
            Bundle b = new Bundle();
            Card c = new Card(71);
            item = new java.lang.ref.WeakReference<>(c);
            marker = new java.lang.ref.WeakReference<>(new Object());
            b.putParcelable(new String("a"),c); b.putInt("b",2);
            keys=b.keySet(); cursor=keys.iterator();
            if("a".equals(cursor.next())) add("held");
        } else if(keys.size()==2){
            if(marker.get()==null && item.get()!=null && item.get().id==71) add("live");
            cursor.remove();
            if(!keys.contains("a") && "b".equals(cursor.next())) add(" cursor");
        } else {
            if(item.get()==null && keys.contains("b")) add("released");
        }
        for(int i=0;i<750;i++) churn=new Object();
    }
}
class ParcelProbe extends Screen {
    void check(Bundle state){ new Bundle().writeToParcel(null,0); }
}
`

let image
function open(t,name) {
  image ??= compileJava(source)
  const session=runtime(image,name)
  t.after(()=>session.guest.close())
  return session
}
for (const [name,expected,title] of [
  ['Scalars','PWBDNRKC','boxed and primitive values, null keys, defaults and replacement'],
  ['ArraysOnly','IFST','all primitive and text arrays retain their Java array types'],
  ['ObjectsOnly','CALSJV','same-process Parcelable and Serializable class checks, Binder and dimensions'],
  ['Copies','PCLID','copy constructors, clone, class loaders and isolated Intent extras'],
  ['Keys','LOCRIAZ','live and ordered keySet across equal hash collisions, copies and removal'],
]) test('Bundle handles '+title,sdkTest,t=>assert.deepEqual(open(t,name).draw(),[expected]))

test('saved Bundle lists and object references survive fold, rotation and subsequent heap collections',sdkTest,t=>{
  const {guest,draw}=open(t,'FoldState')
  assert.deepEqual(draw(),['initial'])
  const fold=byId.get('galaxy-z-fold8')
  for(let i=0;i<9;i++) for(const display of [metrics(fold,true,false),metrics(fold,true,true),phone]){
    assert.equal(guest.configure(display,false),true)
    assert.deepEqual(draw(),['LTR'])
  }
})
test('a retained Bundle key iterator survives compaction and releases removed values',sdkTest,t=>{
  const {guest,draw}=open(t,'RetainedKeys')
  assert.deepEqual(draw(),['held'])
  assert.equal(guest.configure(metrics(byId.get('galaxy-z-fold8'),true,false),false),true)
  assert.deepEqual(draw(),['live cursor'])
  assert.equal(guest.configure(phone,false),true)
  assert.deepEqual(draw(),['released'])
})
test('Bundle does not pretend to implement Parcel IO',sdkTest,t=>{
  assert.throws(()=>open(t,'ParcelProbe'),/writeToParcel/)
})
