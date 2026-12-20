import assert from 'node:assert/strict'
import test from 'node:test'
import {compileJava, javaFixture, runtime, sdkTest} from './dex-helpers.mjs'

const names=['markers','masks','combinations','capacity','bounds','empty']
const checks=`
class Checks {
    static String state(BitSet b) {
        return b.toString()+"/"+b.cardinality()+"/"+b.length()+"/"+b.size()+"/"+b.hashCode();
    }
    static String markers() {
        BitSet b=new BitSet();
        for(int c:new int[]{0,1,31,32,63,64,65,127,128,255,1023,65535})b.set(c);
        String text=state(b);
        BitSet c=(BitSet)b.clone();
        c.clear(31);
        return text+"/"+b.get(63)+"/"+b.get(64)+"/"+b.get(65535)+"/"+b.get(65536)
          +"/"+c.get(31)+"/"+b.get(31)+"/"+b.equals(c)+"/"+b.equals(b.clone());
    }
    static String masks() {
        BitSet b=new BitSet(0);
        b.set(62,132); b.clear(66,124); b.flip(63,65); b.flip(128);
        b.set(12,true); b.set(12,false); b.set(125,128,false); b.clear(127,127);
        String s=state(b);
        for(int i:new int[]{0,62,63,64,65,66,127,128,129,132,191,299})
            s+="/"+b.nextSetBit(i)+":"+b.nextClearBit(i);
        return s;
    }
    static String combinations() {
        BitSet a=new BitSet(1), b=new BitSet(80);
        a.set(31);a.set(63);a.set(65);b.set(63);b.set(128);
        BitSet c=(BitSet)a.clone();c.or(b);
        String s=state(c);
        c.xor(b);s+="/"+state(c);
        a.andNot(c);s+="/"+state(a);
        b.and(a);s+="/"+state(b);
        b.xor(b);return s+"/"+state(b);
    }
    static String capacity() {
        BitSet explicit=new BitSet(200), grown=new BitSet();
        grown.set(200);grown.clear(200);grown.set(1);
        BitSet a=(BitSet)explicit.clone(),b=(BitSet)grown.clone();
        return explicit.size()+"/"+a.size()+"/"+grown.size()+"/"+b.size()+"/"+a.isEmpty();
    }
    static String bounds() {
        BitSet b=new BitSet(0);
        String s="";
        try {new BitSet(-1);} catch(NegativeArraySizeException e){s+="size";}
        try {b.get(-1);} catch(IndexOutOfBoundsException e){s+="/get";}
        try {b.set(-1);} catch(IndexOutOfBoundsException e){s+="/set";}
        try {b.clear(2,1);} catch(IndexOutOfBoundsException e){s+="/clear";}
        try {b.flip(-1);} catch(IndexOutOfBoundsException e){s+="/flip";}
        try {b.nextSetBit(-2);} catch(IndexOutOfBoundsException e){s+="/next";}
        try {b.or(null);} catch(NullPointerException e){s+="/null";}
        return s;
    }
    static String empty() {
        BitSet b=new BitSet();
        b.flip(1024,1024);b.clear(Integer.MAX_VALUE);
        String text=state(b)+"/"+b.get(Integer.MAX_VALUE)+"/"+b.nextClearBit(Integer.MAX_VALUE);
        b.set(63,128);b.clear();return text+"/"+state(b)+"/"+b.isEmpty();
    }
}`
let fixture
for(const [index,name] of names.entries())test('BitSet agrees with the JDK for '+name,sdkTest,t=>{
  fixture??=javaFixture({imports:'import java.util.BitSet;',checks,names,minApi:26})
  const app=runtime(fixture.dex,'Check'+name)
  t.after(()=>app.guest.destroy())
  assert.deepEqual(app.draw(),[fixture.expected[index]])
})

test('BitSet preserves raw words through compaction and bounds storage growth',sdkTest,t=>{
  const dex=compileJava(`
    import android.app.Activity;
    import android.os.Bundle;
    import android.widget.Button;
    import java.util.BitSet;
    class Bits extends Activity {
      BitSet bits=new BitSet();
      Object garbage;
      public void onCreate(Bundle b) {
        super.onCreate(b);
        bits.set(63,65);
        bits.set(1048575);
        Button result=new Button(this);
        result.setText("start");
        result.setOnClickListener(v -> {
          for(int i=0;i<1500;i++)garbage=new Object();
          bits.flip(1);
          result.setText(bits.toString());
        });
        setContentView(result);
      }
    }
    class Oversized extends Activity {
      public void onCreate(Bundle b) {super.onCreate(b);new BitSet(1048577);}
    }
    class TooWide extends Activity {
      public void onCreate(Bundle b) {super.onCreate(b);new BitSet().set(1048576);}
    }
  `)
  const app=runtime(dex,'Bits')
  t.after(()=>app.guest.destroy())
  app.draw()
  for(let i=0;i<4;i++)assert.deepEqual(app.click(),[i%2?'{63, 64, 1048575}':'{1, 63, 64, 1048575}'])
  for(const name of ['Oversized','TooWide'])assert.throws(()=>runtime(dex,name),/Java BitSet storage limit/)
})
