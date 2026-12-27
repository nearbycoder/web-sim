import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import test from 'node:test'
import {compileJava,runtime,phone,sdkTest} from './dex-helpers.mjs'
import makeDex from '../runtime/wasm/dex.mjs'

const source=`
import android.app.Activity;
import android.os.Bundle;
import android.view.View;
import android.view.accessibility.AccessibilityNodeInfo;
import android.widget.Button;
import java.util.WeakHashMap;
import java.lang.ref.WeakReference;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;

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
class StringBanks extends Activity {
    final String[][] rows=new String[12][];
    int step;
    int capacity() { return 6; }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Button b=new Button(this);
        b.setAccessibilityDelegate(new View.AccessibilityDelegate() {
            public void onInitializeAccessibilityNodeInfo(View host,AccessibilityNodeInfo node) {
                super.onInitializeAccessibilityNodeInfo(host,node);
                node.setContentDescription(step==0?"initial":rows[(step-1)%capacity()][23999]);
            }
        });
        b.setAllCaps(false);
        b.setText("start");
        b.setOnClickListener(v -> {
            int index=step++ % capacity();
            String[] row=rows[index]=new String[24000];
            String value="line "+step;
            for (int i=0; i<row.length; i++) row[i]=new String(value);
            String oldest=step<capacity()?rows[0][0]:rows[step%capacity()][0];
            b.setText(oldest+" to "+row[23999]);
        });
        setContentView(b);
    }
}
class TooManyNames extends StringBanks { int capacity() { return 12; } }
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
                    pinned[g]=new Object[25000];
                    for(int i=0; i<25000; i++) pinned[g][i]=new Object();
                }
            }
        });
    }
}
class Constrained extends Activity {
    final Object[] pinned = new Object[16000];
    final int[][] values = new int[4][];
    Object saved, scratch;
    int step;
    void churn(int count) {
        for (int i=0; i<count; i++) scratch = new Object();
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Button button = new Button(this) {
            protected void onAttachedToWindow() {
                super.onAttachedToWindow();
                for (int i=0; i<pinned.length; i++) pinned[i] = new Object();
                saved = pinned[15999];
                for (int i=0; i<values.length; i++) {
                    values[i] = new int[24000];
                    values[i][23999] = i;
                }
                // Keep the initial attachment below the object ceiling, then
                // allow the first render to collect the transient objects.
                churn(17000);
            }
        };
        button.setAllCaps(false);
        button.setText("start");
        button.setOnClickListener(v -> {
            churn(13500);
            boolean ok = saved != null && saved == pinned[15999] && pinned[0] != saved;
            for (int i=0; i<values.length; i++) ok &= values[i][23999]++ == i + step;
            button.setText(ok ? "step "+(++step) : "lost");
        });
        setContentView(button);
    }
}
class Packed extends Activity {
    static final class Link {
        int id;
        Link previous;
        Link(int id, Link previous) { this.id = id; this.previous = previous; }
    }
    Link head, scratch;
    final Object[] markers = new Object[54];
    int step;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Button button = new Button(this) {
            protected void onAttachedToWindow() {
                super.onAttachedToWindow();
                // 54k retained guest records would not fit in the remaining
                // workspace at 448 bytes each. Interleave array headers.
                for (int i=0; i<54000; i++) {
                    head = new Link(i,head);
                    if (i%1000==0) markers[i/1000] = new Link[]{head};
                }
            }
        };
        button.setAllCaps(false);
        button.setText("start");
        button.setOnClickListener(v -> {
            Link p = head;
            boolean ok = true;
            for (int i=53999; i>=0; i--) {
                ok &= p.id == i;
                if (i%1000==0) ok &= ((Link[])markers[i/1000])[0] == p;
                p = p.previous;
            }
            for (int i=0; i<14000; i++) scratch = new Link(i,head);
            ok &= scratch.previous == head && scratch.id == 13999;
            button.setText(ok && p == null ? "step "+(++step) : "lost");
        });
        setContentView(button);
    }
}
class Segments extends Activity {
    final Object[] pinned = new Object[4300];
    final byte[][] segments = new byte[160][];
    AtomicReference<Integer> marker;
    AtomicLong stamp;
    byte[] response;
    int step;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Button button = new Button(this) {
            protected void onAttachedToWindow() {
                super.onAttachedToWindow();
                // Force compact headers and unaligned byte counts. Hold both
                // a large response and a pool of Okio-sized segments alive.
                for (int i=0; i<pinned.length; i++) pinned[i] = new Object();
                marker = new AtomicReference<>(Integer.valueOf(654321));
                stamp = new AtomicLong(0x123456789abcdef0L);
                response = new byte[866003];
                response[0] = -127;
                response[866002] = -1;
                for (int i=0; i<segments.length; i++) {
                    byte[] block = new byte[8192];
                    block[0] = (byte)i;
                    block[8191] = (byte)~i;
                    segments[i] = block;
                }
            }
        };
        button.setAllCaps(false);
        button.setText("start");
        button.setOnClickListener(v -> {
            byte[] temporary = new byte[1048576];
            boolean ok = temporary[7] == 0 && temporary[866009] == 0;
            ok &= marker.getAndSet(Integer.valueOf(654322+step)).intValue() == 654321+step;
            ok &= stamp.getAndIncrement() == 0x123456789abcdef0L+step;
            System.arraycopy(response,0,temporary,7,response.length);
            ok &= temporary[6] == 0 && temporary[7] == -127 && temporary[866009] == -1 && temporary[866010] == 0;
            for (int i=0; i<segments.length; i++) {
                byte[] block = segments[i];
                ok &= block.length == 8192 && block[0] == (byte)i && block[8191] == (byte)~i;
                ok &= block[1]++ == step;
            }
            button.setText(ok ? "step "+(++step) : "lost");
        });
        setContentView(button);
    }
}
class OversizedBytes extends Activity {
    byte[] bytes = new byte[1048577];
}
class OversizedInts extends Activity {
    int[] ints = new int[131073];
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

test('more than 131,072 live String spans survive compaction, inspection and slot reuse',sdkTest,t=>{
  const {draw,click,guest}=runtime(get(),'StringBanks')
  t.after(()=>guest.close())
  assert.deepEqual(draw(),['start'])
  // Reuse the same detached inspector before and after the second
  // span table starts growing down from the image boundary.
  const labels=()=>guest.accessibility().map(node=>node.label)
  assert.deepEqual(labels(),['initial'])
  for(let i=1;i<=15;i++) {
    assert.deepEqual(click(),['line '+Math.max(1,i-5)+' to line '+i])
    if(i>=6) assert.deepEqual(labels(),['line '+i])
  }
})

test('a full second String table stops allocations before touching the text heap',sdkTest,t=>{
  const {draw,click,guest}=runtime(get(),'TooManyNames')
  t.after(()=>guest.close())
  assert.deepEqual(draw(),['start'])
  for(let i=1;i<=10;i++) assert.deepEqual(click(),['line 1 to line '+i])
  assert.throws(()=>click(),/DEX string heap limit exceeded/)
})

test('an allocation beyond both reserved banks is rejected before it can overwrite live objects',sdkTest,()=>{
  assert.throws(()=>runtime(get(),'Oversize'),/heap limit exceeded/)
})

test('only byte arrays admit more than 131072 elements and the cap remains one MiB',sdkTest,()=>{
  assert.throws(()=>runtime(get(),'OversizedBytes'),/oversized DEX array \(1048577\)/)
  assert.throws(()=>runtime(get(),'OversizedInts'),/oversized DEX array \(131073\)/)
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
  // The 32 MiB prefix and guarded 16 MiB image precede two 8 MiB banks.
  // The 64 MiB tail holds 149,796 complete 56-cell slots in addition to
  // the 4,096 permanent ones. Each additional slot consumes 448 bytes.
  for(const {free,objects} of [{free:0,objects:153892},{free:16,objects:153892},{free:464,objects:153893},{free:448*9000}]){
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

let secondary
for (const activity of ['Constrained','Packed','Segments']) test(`80 MiB class path preserves ${activity} objects across first attach and repeated clicks`,sdkTest,()=>{
  const MiB = 1024*1024
  let control,tail,reads=0
  const vm=makeDex(new Proxy({
    failure(reason,detail){throw Error(reason+' '+detail)},
    unsupported(kind){throw Error('unsupported '+kind)},
    dex_page(offset,dest,count) {
      assert.ok(offset+count <= tail.length && count>0 && count<=4104)
      vm.bytes.set(tail.subarray(offset,offset+count),dest)
      reads++
    },
    draw_control(_id,span,x,y,w,h) {
      const start=span>>>0, count=Math.floor(span/0x100000000)
      const label=Buffer.from(vm.bytes.subarray(start,start+2*count)).toString('utf16le')
      control={x:x+Math.floor(w/2),y:y+Math.floor(h/2),label}
    },
  },{get:(host,key)=>host[key]??(()=>0)}))
  // Give the two D8 images inert tails. The second image, including
  // its header and code, is wholly beyond the direct mapping. Exercise
  // the same split and unaligned read guard as the production loader.
  const resident=vm.plan_dex(80*MiB,2)
  assert.equal(resident,8*MiB)
  const first=vm.reserve_dex(64*MiB)
  const second=vm.reserve_dex(16*MiB)
  assert.equal(second,first+64*MiB)
  tail=new Uint8Array(80*MiB-resident)
  function extend(bytes,start,image,size) {
    bytes.set(image,start)
    const data=new DataView(bytes.buffer,bytes.byteOffset+start,image.byteLength)
    data.setUint32(32,size,true)
    data.setUint32(104,size-data.getUint32(108,true),true)
  }
  extend(vm.bytes,first,get(),64*MiB)
  extend(tail,second-first-resident,secondary??=compileJava('class Secondary {}'),16*MiB)
  const guard=vm.bytes.subarray(first+resident,first+resident+8)
  tail.fill(0x23,0,8)
  guard.set(tail.subarray(0,8))
  const images=()=>createHash('sha256').update(vm.bytes.subarray(first,first+resident)).update(tail).digest('hex')
  const before=images()
  vm.link_dex('L'+activity+';')
  vm.identify('example.probe','Load')
  vm.configure(phone.px,phone.py,phone.dpi,0,0,0,0,false,1000)
  vm.render()
  assert.equal(control.label,'start')
  for (let i=1; i<=6; i++) {
    assert.equal(vm.pointer(0,control.x,control.y),true)
    assert.equal(vm.pointer(1,control.x,control.y),true)
    vm.render()
    assert.equal(control.label,'step '+i)
  }
  assert.ok(reads>0)
  assert.equal(images(),before)
  assert.ok(guard.every(byte=>byte===0x23))
  assert.equal(vm.bytes.byteLength,128*1024*1024)
})
