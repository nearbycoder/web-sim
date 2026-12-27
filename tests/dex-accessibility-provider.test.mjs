import assert from 'node:assert/strict'
import test from 'node:test'
import { openDex } from '../runtime/android/dex.mjs'
import { compileJava, phone, runtime, sdkTest } from './dex-helpers.mjs'

const source = `
import android.app.Activity;
import android.app.Dialog;
import android.graphics.Rect;
import android.graphics.Region;
import android.os.Bundle;
import android.os.ext.SdkExtensions;
import android.view.View;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityNodeInfo.AccessibilityAction;
import android.view.accessibility.AccessibilityNodeInfo.CollectionInfo;
import android.view.accessibility.AccessibilityNodeInfo.CollectionItemInfo;
import android.view.accessibility.AccessibilityNodeInfo.RangeInfo;
import android.view.accessibility.AccessibilityNodeProvider;
import android.widget.FrameLayout;
import android.widget.TextView;
import static android.view.accessibility.AccessibilityNodeInfo.*;

@SuppressWarnings("deprecation")
class Board extends Activity {
    FrameLayout root;
    TextView status;
    View host;
    int queries;
    int presses;
    boolean changed;
    AccessibilityNodeProvider virtual = new AccessibilityNodeProvider() {
        public AccessibilityNodeInfo createAccessibilityNodeInfo(int id) {
            queries++;
            return read(id);
        }
        public boolean performAction(int id,int action,Bundle extras) {
            if (extras!=null) return false;
            presses++;
            status.setText("action "+id+"/"+action+"/"+presses);
            if (id==17 && action==ACTION_CLICK) changed=true;
            return action!=ACTION_SCROLL_BACKWARD;
        }
    };
    class Direct extends View {
        Direct() { super(Board.this); }
        public AccessibilityNodeProvider getAccessibilityNodeProvider(){return virtual;}
    }
    View makeHost(){return new Direct();}
    void setup(){}
    AccessibilityNodeInfo create(int id) {
        AccessibilityNodeInfo n=AccessibilityNodeInfo.obtain(host,id);
        n.setClassName("android.view.View");
        n.setEnabled(true);
        n.setVisibleToUser(true);
        if (id!=-1) n.setParent(host);
        return n;
    }
    AccessibilityNodeInfo read(int id) {
        AccessibilityNodeInfo n=create(id);
        if (id==-1) {
            n.setBoundsInScreen(new Rect(60,80,460,440));
            if (!changed) { n.addChild(host,17); n.addChild(host,17); }
            n.addChild(host,-7);
            n.addChild(host,18);
            n.addChild(host,19);
            for (int child=21;child<=27;child++) n.addChild(host,child);
            return n;
        }
        n.setBoundsInParent(new Rect(10,15,180,60));
        if (id==17) {
            n.setClassName("android.widget.Button");
            n.setClickable(true);
            n.addAction(AccessibilityAction.ACTION_CLICK);
            n.addChild(host,40);
            n.addChild(host,41);
            n.addChild(host,id);
        } else if (id==40 || id==41) {
            n.setParent(host,17);
            n.setClassName("android.widget.TextView");
            n.setBoundsInParent(new Rect(id==40 ? 5:75,2,id==40 ? 70:135,39));
            n.setText(id==40 ? "Test":"flight");
            n.addChild(host,17);
            n.addAction(ACTION_ACCESSIBILITY_FOCUS);
        } else if (id==-7) {
            n.setBoundsInScreen(new Rect(40,170,190,230));
            n.setContentDescription("History");
            n.setText("Secondary");
            n.setLongClickable(true);
            n.addAction(ACTION_LONG_CLICK | ACTION_SCROLL_FORWARD);
            n.addAction(AccessibilityAction.ACTION_SCROLL_BACKWARD);
        } else if (id==18) {
            n.setHintText("Unavailable");
            n.setEnabled(false);
            n.addAction(ACTION_CLICK);
        } else if (id==19) {
            n.setBoundsInWindow(new Rect(390,405,600,500));
            n.setClickable(true);
            n.setText("Only text");
            n.addAction(ACTION_FOCUS);
        } else if (id>=21 && id<=26) {
            n.setText("private");
            n.setContentDescription("private");
            n.setHintText("private");
            n.addAction(ACTION_CLICK);
            if (id==21) { n.setPassword(true); n.addChild(host,51); }
            if (id==22) { n.setAccessibilityDataSensitive(true); n.addChild(host,52); }
            if (id==23) n.setVisibleToUser(false);
            if (id==24) n.setBoundsInScreen(new Rect(-90,-90,-10,-10));
            if (id==25) n.setInputType(129);
            if (id==26) n.setSource(status,26);
        } else if (id==51 || id==52) {
            n.setText("private child");
        } else return null;
        return n;
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setDecorFitsSystemWindows(false);
        root=new FrameLayout(this);
        host=makeHost();
        FrameLayout.LayoutParams p=new FrameLayout.LayoutParams(400,360);
        p.leftMargin=60; p.topMargin=80;
        root.addView(host,p);
        status=new TextView(this);
        status.setText("Ready");
        root.addView(status,1000,65);
        setContentView(root);
        setup();
    }
    public void onBackPressed(){ status.setText("read "+queries+" performed "+presses); }
}
class Windows extends Board {
    // Back drives each fixture's next step. A dialog receives the key
    // first on Android, so these pass it on to their Activity.
    class Front extends Dialog {
        Front(android.content.Context c) { super(c); }
        Front(android.content.Context c, int style) { super(c,style); }
        public void onBackPressed() { Windows.this.onBackPressed(); }
    }
    Dialog first, second;
    int stage;
    Dialog window(String title) {
        Dialog dialog = new Front(this);
        View child = new View(this) {
            public void onInitializeAccessibilityNodeInfo(AccessibilityNodeInfo n) {
                super.onInitializeAccessibilityNodeInfo(n);
                n.setText(title);
                n.addAction(AccessibilityAction.ACTION_CLICK);
            }
            public boolean performAccessibilityAction(int action, Bundle extra) {
                status.setText(title);
                return true;
            }
        };
        dialog.setContentView(child, new FrameLayout.LayoutParams(200,200));
        return dialog;
    }
    public void onBackPressed() {
        if (stage==0) { first=window("Sheet"); first.show(); }
        if (stage==1) { second=window("Date picker"); second.show(); }
        if (stage==2) second.dismiss();
        if (stage==3) first.dismiss();
        stage++;
    }
}
class ByDelegate extends Board {
    View makeHost() {
        View child=new View(this);
        child.setAccessibilityDelegate(new View.AccessibilityDelegate() {
            public AccessibilityNodeProvider getAccessibilityNodeProvider(View view) {
                return view==host ? virtual : null;
            }
        });
        return child;
    }
    public void onBackPressed() {
        AccessibilityNodeInfo n=host.createAccessibilityNodeInfo();
        status.setText((host.getAccessibilityNodeProvider()==virtual)+"/"+n.getChildCount());
    }
}
class HostMetadata extends Board {
    View makeHost() {
        View v=new View(this);
        v.setOnClickListener(x->status.setText("clicked"));
        v.setAccessibilityDelegate(new View.AccessibilityDelegate() {
            public void onInitializeAccessibilityNodeInfo(View view,AccessibilityNodeInfo n) {
                super.onInitializeAccessibilityNodeInfo(view,n);
                n.setClassName("android.widget.Button");
                n.setContentDescription("Inspection");
                n.addAction(ACTION_LONG_CLICK);
            }
            public boolean performAccessibilityAction(View view,int action,Bundle extras) {
                if (action==ACTION_LONG_CLICK) { status.setText("held"); return true; }
                return super.performAccessibilityAction(view,action,extras);
            }
        });
        return v;
    }
    public void onBackPressed() {
        AccessibilityNodeInfo n=host.createAccessibilityNodeInfo();
        status.setText(n.getContentDescription()+"/"+n.isEnabled()+"/"+n.getActions());
    }
}
class Creation extends Board {
    View makeHost() {
        return new View(this) {
            public void onInitializeAccessibilityNodeInfo(AccessibilityNodeInfo n) {
                super.onInitializeAccessibilityNodeInfo(n);
                n.setText("Custom");
                n.addAction(AccessibilityAction.ACTION_CLICK);
            }
            public boolean performAccessibilityAction(int action,Bundle extras) {
                status.setText("actual "+action);
                return true;
            }
        };
    }
    public void onBackPressed() { status.setText(host.createAccessibilityNodeInfo().getText()); }
}
@SuppressWarnings("deprecation")
class InspectorApi extends Board {
    void setup() {
        AccessibilityNodeInfo n=new AccessibilityNodeInfo(host,67);
        n.setClassName("example.Label");
        n.setBoundsInScreen(new Rect(-1,5,10,40));
        n.setText("abc");
        n.setTextSelection(1,2);
        n.setEnabled(true);
        n.setCheckable(true);
        n.setChecked(true);
        n.setHeading(true);
        n.setStateDescription("busy");
        n.addChild(host,8); n.addChild(host,8); n.addChild(host,9);
        n.getExtras().putString("word","old");
        n.addAction(ACTION_CLICK|ACTION_SCROLL_FORWARD);
        n.addAction(new AccessibilityAction(ACTION_CLICK,"go"));
        n.addAction(AccessibilityAction.ACTION_SHOW_ON_SCREEN);
        AccessibilityNodeInfo copy=AccessibilityNodeInfo.obtain(n);
        Rect b=new Rect(); copy.getBoundsInScreen(b);
        copy.removeChild(host,8);
        copy.addChild(host,10);
        copy.removeAction(AccessibilityAction.ACTION_CLICK);
        copy.getExtras().putString("word","new");
        copy.setText("updated");
        boolean ok=b.left==-1 && b.top==5 && b.right==10 && b.bottom==40 && copy.isCheckable() &&
            copy.isChecked() && copy.isEnabled() && copy.isHeading() && copy.equals(n) &&
            copy.hashCode()==n.hashCode() && copy.getChildCount()==2 && n.getChildCount()==2 &&
            !copy.removeChild(host,8) && n.removeChild(host,8) &&
            copy.getActionList().size()==2 && n.getActionList().size()==3 && copy.getActions()==ACTION_SCROLL_FORWARD &&
            n.getActions()==(ACTION_CLICK|ACTION_SCROLL_FORWARD) && "go".equals(n.getActionList().get(1).getLabel()) &&
            "old".equals(n.getExtras().getString("word")) && "abc".equals(n.getText()) &&
            copy.getTextSelectionStart()==1 && copy.getTextSelectionEnd()==2 &&
            "busy".equals(copy.getStateDescription()) && "example.Label".equals(copy.getClassName());
        status.setText("copy "+ok);
    }
}
class Dimensions extends Board {
    void setup() {
        AccessibilityNodeInfo n=new AccessibilityNodeInfo(host);
        n.setCollectionInfo(new CollectionInfo(5,2,true,CollectionInfo.SELECTION_MODE_SINGLE));
        n.setCollectionItemInfo(new CollectionItemInfo(1,3,4,2,false,true));
        n.setRangeInfo(new RangeInfo(RangeInfo.RANGE_TYPE_FLOAT,1.25f,10.5f,2.5f));
        CollectionInfo c=n.getCollectionInfo();
        CollectionItemInfo i=n.getCollectionItemInfo();
        RangeInfo r=n.getRangeInfo();
        boolean good=c.getColumnCount()==2 && c.getRowCount()==5 && c.isHierarchical() && c.getSelectionMode()==1 &&
            i.getRowIndex()==1 && i.getRowSpan()==3 && i.getColumnIndex()==4 && i.getColumnSpan()==2 &&
            i.isSelected() && !i.isHeading() && r.getType()==RangeInfo.RANGE_TYPE_FLOAT &&
            r.getMin()==1.25f && r.getMax()==10.5f && r.getCurrent()==2.5f;
        status.setText("metadata "+good);
    }
}
class Occlusion extends Board {
    void setup() {
        Region clip=new Region(-10,0,100,100);
        Region saved=new Region(clip);
        boolean good=clip.op(new Rect(10,15,50,70),Region.Op.DIFFERENCE);
        good=good && clip.contains(-1,10) && !clip.contains(12,25) && clip.contains(50,30) && saved.contains(12,25);
        Rect out=new Rect();
        good=good && clip.getBounds(out) && out.left==-10 && out.right==100;
        Region pair=new Region();
        good=good && pair.op(clip,saved,Region.Op.XOR) && pair.getBounds().equals(new Rect(10,15,50,70)) &&
            !pair.op(clip,Region.Op.INTERSECT) && pair.isEmpty();
        good=good && pair.op(clip,saved,Region.Op.REVERSE_DIFFERENCE) && pair.contains(12,25) &&
            pair.union(new Rect(-5,-5,0,0)) && pair.contains(-2,-3) && !pair.contains(8,9);
        status.setText("clip "+good);
    }
}
class Modules extends Board {
    void setup() {
        int errors=0;
        try { SdkExtensions.getExtensionVersion(-1); } catch(IllegalArgumentException ok){errors++;}
        try { SdkExtensions.getExtensionVersion(29); } catch(IllegalArgumentException ok){errors++;}
        java.util.Map<Integer,Integer> modules=SdkExtensions.getAllExtensionVersions();
        try { modules.put(31,9); } catch(UnsupportedOperationException ok){errors++;}
        boolean none=SdkExtensions.getExtensionVersion(30)==0 && SdkExtensions.getExtensionVersion(35)==0 &&
            SdkExtensions.getExtensionVersion(SdkExtensions.AD_SERVICES)==0 &&
            SdkExtensions.getExtensionVersion(9999999)==0 && modules.isEmpty();
        status.setText("extensions "+none+"/"+errors);
    }
}
class Appending extends Board {
    void setup() {
        Appendable out=new StringBuilder();
        try {
            out.append("source",1,4).append(':').append("end").append((CharSequence)null);
            out.append("abc",2,1);
        } catch(IndexOutOfBoundsException expected) { status.setText(out.toString()); }
        catch(java.io.IOException unexpected) { status.setText("wrong"); }
    }
}
class NoCustom extends Board { View makeHost(){return new View(this);} }
class Hidden extends Board { void setup(){host.setVisibility(View.INVISIBLE);} }
class Suppressed extends Board { void setup(){root.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);} }
class Sensitive extends Board { void setup(){host.setAccessibilityDataSensitive(View.ACCESSIBILITY_DATA_SENSITIVE_YES);} }
class LargeHeap extends Board {
    Object[] retained=new Object[4200];
    void setup(){
        for (int i=0;i<retained.length;i++) retained[i]=new Object();
    }
}
class AllocatingProvider extends Board {
    View makeHost() {
        return new View(this) {
            public AccessibilityNodeProvider getAccessibilityNodeProvider() {
                // No live guest field retains this provider. The detached
                // traversal must hold it and all earlier labels across GC.
                return new AccessibilityNodeProvider() {
                    Object last;
                    int reads;
                    public AccessibilityNodeInfo createAccessibilityNodeInfo(int id) {
                        queries++;
                        for (int i=0; i<2200; i++) last=new Object();
                        AccessibilityNodeInfo n=create(id);
                        n.setBoundsInScreen(new Rect(70,90,90,130));
                        n.setText("child "+id+"/"+(++reads));
                        if (id<99) n.addChild(host,id+1);
                        return n;
                    }
                };
            }
        };
    }
}
class Hostile extends Board {
    AccessibilityNodeInfo read(int id) { while (queries>0) queries=1; return null; }
}
class Forbidden extends Board {
    AccessibilityNodeInfo read(int id) { getSharedPreferences("probe",0).edit().putInt("n",42).commit(); return null; }
}
class Many extends Board {
    AccessibilityNodeInfo read(int id) {
        AccessibilityNodeInfo n=create(id);
        n.setBoundsInScreen(new Rect(70,90,90,130));
        n.setText("OK");
        n.addChild(host,id+1);
        return n;
    }
}
class RetainedValues extends Many {
    // The live graph alone exceeds the pressure threshold. Collecting it
    // again for each child would exhaust the shared inspection budget.
    int[][] retained = new int[45][];
    View makeHost() {
        return new Direct() {
            protected void onAttachedToWindow() {
                super.onAttachedToWindow();
                for (int i=0;i<retained.length;i++) {
                    retained[i]=new int[30000];
                    retained[i][29999]=i;
                }
            }
        };
    }
    public void onBackPressed() { status.setText("held "+retained[44][29999]); }
}
class LongLabels extends Many {
    AccessibilityNodeInfo read(int id) {
        AccessibilityNodeInfo n=super.read(id);
        n.setText("${'A'.repeat(255)}😀more");
        return n;
    }
}
`

let dex
function start(t,name='Board') {
  const app = runtime(dex ??= compileJava(source),name)
  t.after(()=>app.guest.destroy())
  return app
}

test('the provider runs only on explicit inspection and its getters mutate the isolated VM',sdkTest,t=>{
  const {guest,draw} = start(t)
  assert.deepEqual(draw(),['Ready'])
  const first = guest.accessibility()
  assert.deepEqual(guest.accessibility(),first)
  assert.deepEqual(first.map(v=>[v.virtual,v.label,v.actions,v.disabled]),[
    [17,'Test flight',16,false],[-7,'History',12320,false],
    [18,'Unavailable',16,true],[19,'Only text',0,false],[40,'Test',0,false],[41,'flight',0,false],
  ])
  const bounds = ({x,y,width,height})=>[x,y,width,height]
  assert.equal(first[0].role,'android.widget.Button')
  assert.deepEqual(first.map(bounds),[
    [70,95,170,45],[60,170,130,60],[70,95,170,45],[390,405,70,35],[75,97,65,37],[145,97,60,37],
  ])
  assert.ok(first.every(n=>n.host===first[0].host))
  assert.deepEqual(draw(),['Ready'])
  guest.back()
  assert.deepEqual(draw(),['read 0 performed 0'])
})

test('only the front dialog can be inspected or activated until its dismissal',sdkTest,t=>{
  const {guest,draw}=start(t,'Windows')
  draw()
  const home=guest.accessibility()
  const next=() => { guest.back(); draw(); return guest.accessibility() }
  const sheet=next()
  assert.deepEqual(sheet.map(n=>n.label),['Sheet'])
  const picker=next()
  assert.deepEqual(picker.map(n=>n.label),['Date picker'])
  assert.equal(guest.accessibilityAction(home[0].host,17,16),false)
  assert.equal(guest.accessibilityAction(sheet[0].host,-1,16),false)
  assert.equal(guest.accessibilityAction(picker[0].host,-1,16),true)
  assert.deepEqual(draw(),['Date picker'])
  assert.deepEqual(next(),sheet)
  assert.deepEqual(next(),home)
})

test('guest actions revalidate the current visible ID, advertised action, enabled state and label',sdkTest,t=>{
  const {guest,draw} = start(t)
  draw()
  const [{host}] = guest.accessibility()
  for (const [id,mask] of [[999,16],[18,16],[19,16],[21,16],[17,48],[17,32],[17,0],[-7,64]]) {
    assert.equal(guest.accessibilityAction(host,id,mask),false)
  }
  assert.equal(guest.accessibilityAction(host+1,17,16),false)
  assert.equal(guest.accessibilityAction(host,17,16,'another'),false)
  assert.deepEqual(draw(),['Ready'])
  assert.equal(guest.accessibilityAction(host,17,guest.actionMask('click'),'Test flight'),true)
  assert.deepEqual(draw(),['action 17/16/1'])
  assert.equal(guest.accessibilityAction(host,17,16),false)
  assert.equal(guest.accessibilityAction(host,-7,guest.actionMask('longClick')),true)
  assert.deepEqual(draw(),['action -7/32/2'])
  assert.equal(guest.accessibilityAction(host,-7,guest.actionMask('scrollForward')),true)
  assert.deepEqual(draw(),['action -7/4096/3'])
  assert.equal(guest.accessibilityAction(host,-7,guest.actionMask('scrollBackward')),false)
  assert.deepEqual(draw(),['action -7/8192/4'])
  guest.suspend(true)
  assert.deepEqual(guest.accessibility(),[])
  assert.equal(guest.accessibilityAction(host,-7,32),false)
  guest.suspend(false)
  assert.ok(guest.accessibility().some(v=>v.virtual===-7))
})

test('AccessibilityDelegate supplies a virtual provider to both guest code and agent inspection',sdkTest,t=>{
  const {guest,draw} = start(t,'ByDelegate')
  draw()
  const [button] = guest.accessibility()
  assert.equal(button.label,'Test flight')
  guest.back()
  assert.deepEqual(draw(),['true/11'])
  assert.equal(guest.accessibilityAction(button.host,button.virtual,16),true)
  assert.deepEqual(draw(),['action 17/16/1'])
})

test('delegate host metadata uses real bounds, native click fallback and a guest long click',sdkTest,t=>{
  const {guest,draw} = start(t,'HostMetadata')
  draw()
  const [node] = guest.accessibility()
  assert.deepEqual(node,{host:node.host,virtual:-1,label:'Inspection',role:'android.widget.Button',
    x:60,y:80,width:400,height:360,disabled:false,actions:48})
  assert.equal(guest.accessibilityAction(node.host,-1,32),true)
  assert.deepEqual(draw(),['held'])
  assert.equal(guest.accessibilityAction(node.host,-1,16),true)
  assert.deepEqual(draw(),['clicked'])
  guest.back()
  assert.deepEqual(draw(),['Inspection/true/48'])
})

test('direct host overrides run through the regular guest stack inside createAccessibilityNodeInfo',sdkTest,t=>{
  const {guest,draw} = start(t,'Creation')
  draw()
  const [node] = guest.accessibility()
  assert.equal(node.label,'Custom')
  assert.equal(guest.accessibilityAction(node.host,-1,16),true)
  assert.deepEqual(draw(),['actual 16'])
  guest.back()
  assert.deepEqual(draw(),['Custom'])
})

for (const activity of ['NoCustom','Hidden','Suppressed','Sensitive']) {
  test('no virtual inspection results for '+activity,sdkTest,t=>{
    const {guest,draw} = start(t,activity)
    assert.deepEqual(draw(),['Ready'])
    assert.deepEqual(guest.accessibility(),[])
    assert.deepEqual(draw(),['Ready'])
  })
}

test('node and UTF-16 budgets bound unending trees without splitting emoji',sdkTest,t=>{
  const a = start(t,'Many'), b = start(t,'LongLabels')
  a.draw(); b.draw()
  assert.equal(a.guest.accessibility().length,192)
  const nodes = b.guest.accessibility()
  assert.ok(nodes.length>1 && nodes.length<192)
  assert.equal(nodes[0].label,'A'.repeat(255))
  assert.ok(nodes.reduce((n,v)=>n+v.role.length+v.label.length,0)<=8192)
  assert.ok(nodes.every(v=>!v.label.includes('�')))
})

test('a repeated query starts with empty transient slots above the inline object bank',sdkTest,t=>{
  const {guest,draw} = start(t,'LargeHeap')
  draw()
  const first=guest.accessibility()
  assert.equal(first[0].label,'Test flight')
  assert.deepEqual(guest.accessibility(),first)
  assert.deepEqual(draw(),['Ready'])
})

test('inspection releases transient objects without losing its temporary provider, queue or labels',sdkTest,t=>{
  const {guest,draw}=start(t,'AllocatingProvider')
  draw()
  const expected=Array.from({length:101},(_,i)=>'child '+(i-1)+'/'+(i+1))
  for (let i=0;i<2;i++) assert.deepEqual(guest.accessibility().map(n=>n.label),expected)
  guest.back()
  assert.deepEqual(draw(),['read 0 performed 0'])
})

test('a large retained graph does not cause a full collection at every inspection node',sdkTest,t=>{
  const {guest,draw}=start(t,'RetainedValues')
  draw()
  assert.equal(guest.accessibility().length,192)
  guest.back()
  assert.deepEqual(draw(),['held 44'])
})

test('a runaway guest inspection fails within budget and leaves ordinary input live',sdkTest,t=>{
  const {guest,draw} = start(t,'Hostile')
  draw()
  assert.throws(()=>guest.accessibility(),/instruction limit exceeded/i)
  guest.back()
  assert.deepEqual(draw(),['read 0 performed 0'])
})

test('guest storage changes are denied during detached information gathering',sdkTest,t=>{
  let writes=0
  const guest = openDex(dex ??= compileJava(source),{
    android:{activity:'Forbidden',target:35},bundle:'example.probe',title:'Probe',
  },{measure:s=>s.length*12,label(){},box(){},control(){}},undefined,undefined,{
    save(){writes++},invalid(){writes++},
  })
  t.after(()=>guest.destroy())
  guest.configure(phone,false)
  guest.render()
  assert.throws(()=>guest.accessibility(),/unavailable service/i)
  assert.equal(writes,0)
  guest.render()
})

for (const [activity,expected] of [
  ['InspectorApi','copy true'],
  ['Dimensions','metadata true'],
  ['Occlusion','clip true'],
  ['Modules','extensions true/3'],
  ['Appending','our:endnull'],
]) {
  test('accessibility SDK support for '+activity,sdkTest,t=>{
    assert.deepEqual(start(t,activity).draw(),[expected])
  })
}
