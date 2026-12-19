import assert from 'node:assert/strict'
import test from 'node:test'
import {compileJava,runtime,phone,sdkTest} from './dex-helpers.mjs'
import makeDex from '../runtime/wasm/dex.mjs'

const source=`
import android.app.Activity;
import android.os.Bundle;
import android.view.View;
import android.widget.Button;
import java.util.WeakHashMap;
import java.lang.ref.WeakReference;

class Load extends Activity {
    Object[] pinned = new Object[5000];
    Object last;
    int generation;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        for (int i=0; i<pinned.length; ++i) pinned[i]=new Object();
        last = pinned[4999];
        Button button = new Button(this);
        button.setAllCaps(false);
        button.setText("start");
        button.setOnClickListener(v -> {
            for (int i=0; i<1200; ++i) pinned[i]=new Object();
            if (last!=pinned[4999] || pinned[4100]==pinned[4] || last==null)
                button.setText("lost");
            else button.setText("pass "+(++generation));
        });
        setContentView(button);
    }
}
class Tail extends Activity {
    final Object[][] pinned = new Object[7][];
    public void onCreate(Bundle state) {
        super.onCreate(state);
        pinned[0]=new Object[10000];
        for(int i=0; i<10000; i++) pinned[0][i]=new Object();
        setContentView(new View(this) {
            protected void onAttachedToWindow() {
                super.onAttachedToWindow();
                for(int g=1; g<7; g++) {
                    pinned[g]=new Object[28500];
                    for(int i=0; i<28500; i++) pinned[g][i]=new Object();
                }
            }
        });
    }
}
class Wide extends Activity {
    final int[][] banks = new int[6][];
    int epoch;
    Object abandoned;
    Wide persistent;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        persistent=this;
        for (int i=0; i<6; i++) {
            abandoned=new int[37+i];
            banks[i]=new int[26000];
            banks[i][0]=11+i;
            banks[i][25999]=900+i;
        }
        Button button = new Button(this);
        button.setAllCaps(false);
        button.setText("start");
        button.setOnClickListener(v -> {
            boolean correct=persistent==this;
            for (int i=0; i<6; i++) {
                correct &= banks[i][0]==11+i && banks[i][25999]==900+i+epoch;
                banks[i][25999]++;
            }
            epoch++;
            // Allocate a disposable range to force relocation and the next
            // collection to reverse the direction of the copy.
            abandoned=new int[31000];
            button.setText(correct ? "same "+epoch : "lost");
        });
        setContentView(button);
    }
}
class Oversize extends Activity {
    final int[][] banks = new int[50][];
    public void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(new View(this) {
            protected void onAttachedToWindow() {
                super.onAttachedToWindow();
                for(int i=0; i<50; i++) banks[i]=new int[32000];
                setTitle("unreachable "+banks.length);
            }
        });
    }
}
class Keys extends Activity {
    WeakHashMap<Object,Object> keys = new WeakHashMap<>();
    Object keep = new Object();
    Object last;
    WeakReference<Object> dropped;
    Object churn;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        keys.put(null,"null");
        keys.put(keep,"keep");
        Object cycle = new Object();
        keys.put(cycle,cycle);
        Object gone = new Object();
        keys.put(gone,"gone");
        dropped = new WeakReference<>(gone);
        keys.put("literal","fixed");
        keys.put(new StringBuilder("temporary").append(keys.size()).toString(),"weak");
        Button button = new Button(this);
        button.setAllCaps(false);
        button.setText("entries " + keys.size());
        button.setOnClickListener(v -> {
            button.setText(keys.size()+"/"+keys.get(null)+"/"+keys.get(keep)+"/"+keys.get("literal")+"/"+
                (dropped.get()==null)+"/"+keys.containsValue("weak"));
            keep=null;
            for (int i=0; i<780; i++) churn=new Object();
        });
        setContentView(button);
        for (int i=0; i<780; i++) churn=new Object();
    }
}
class Access extends Activity {
    Object churn;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Button button=new Button(this);
        View.AccessibilityDelegate helper=new View.AccessibilityDelegate();
        button.setAccessibilityDelegate(helper);
        button.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        button.setScreenReaderFocusable(true);
        button.setAccessibilityPaneTitle("Title");
        button.setAllCaps(false);
        button.setText("start");
        button.setOnClickListener(v -> {
            button.setText((helper==button.getAccessibilityDelegate())+"/"+button.getAccessibilityLiveRegion()+"/"+
              button.isScreenReaderFocusable()+"/"+button.getAccessibilityPaneTitle());
            button.setAccessibilityDelegate(null);
        });
        setContentView(button);
        for (int i=0; i<800; i++) churn=new Object();
    }
}`
let dex
const get=()=>dex??=compileJava(source)

test('additional Android objects remain distinct across the 4096-slot boundary and repeated collections',sdkTest,t=>{
  const {draw,click,guest}=runtime(get(),'Load')
  t.after(()=>guest.close())
  assert.deepEqual(draw(),['start'])
  for(let i=1;i<=12;i++)assert.deepEqual(click(),['pass '+i])
})

test('more than 120,000 values and cached instance fields survive alternating collection banks',sdkTest,t=>{
  const {draw,click,guest}=runtime(get(),'Wide')
  t.after(()=>guest.close())
  assert.deepEqual(draw(),['start'])
  for(let i=1;i<=12;i++) assert.deepEqual(click(),['same '+i])
})

test('an allocation beyond both reserved banks is rejected before it can overwrite live objects',sdkTest,()=>{
  assert.throws(()=>runtime(get(),'Oversize'),/heap limit exceeded/)
})

test('weak map drops keys after reachability, retains null keys and honors value-to-key links',sdkTest,t=>{
  const {draw,click,guest}=runtime(get(),'Keys')
  t.after(()=>guest.close())
  assert.deepEqual(draw(),['entries 6'])
  assert.deepEqual(click(),['4/null/keep/fixed/true/false'])
  assert.deepEqual(click(),['3/null/null/fixed/true/false'])
})

test('bound accessibility delegate and pane metadata survive collection and can be removed',sdkTest,t=>{
  const {draw,click,guest}=runtime(get(),'Access')
  t.after(()=>guest.close())
  assert.deepEqual(draw(),['start'])
  assert.deepEqual(click(),['true/1/true/Title'])
  assert.deepEqual(click(),['false/1/true/Title'])
})

test('tail slots are checked against the actual DEX size and leave the original bytes and eight-byte guard untouched',sdkTest,()=>{
  // A private test DEX with extra data exercises both sides of the gap.
  // The 16 MiB image ends below both 12 MiB value banks in the 128 MiB workspace.
  for(const {free,objects} of [{free:0,objects:172617},{free:16,objects:172617},{free:464,objects:172618},{free:448*9000}]){
    const vm=makeDex(new Proxy({
      failure(reason,detail){throw Error(reason+' '+detail)},
      unsupported(kind){throw Error('unsupported '+kind)}
    },{get:(host,key)=>host[key]??(()=>0)}))
    const size=vm.image_limit()-free
    const source=new Uint8Array(size)
    source.set(get())
    const data=new DataView(source.buffer)
    data.setUint32(32,size,true)
    data.setUint32(104,size-data.getUint32(108,true),true)
    source.fill(0xad,source.length-96)
    const start=vm.image_start()
    vm.bytes.set(source,start)
    const guard=vm.bytes.subarray(start+size,start+size+8)
    guard.fill(0x23)
    vm.read_dex(size,'LTail;')
    vm.identify('example.probe','Load')
    const configure=()=>vm.configure(phone.px,phone.py,phone.dpi,0,0,0,0,false,1000)
    if(objects)assert.throws(configure,new RegExp('DEX object limit exceeded '+objects))
    else assert.equal(configure(),true)
    assert.equal(Buffer.compare(vm.bytes.subarray(start,start+size),source),0)
    assert.ok(guard.every(byte=>byte===0x23))
    assert.equal(vm.bytes.byteLength,128*1024*1024)
  }
})
