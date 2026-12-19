import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, runtime, sdkTest } from './dex-helpers.mjs'

const source = `
import android.app.Activity;
import android.graphics.Canvas;
import android.os.Bundle;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.FrameLayout;

@SuppressWarnings("deprecation")
abstract class Screen extends Activity {
    FrameLayout root,group;
    Button status;
    String log = "";
    void note(String s) { log += s; status.setText(log); }
    View tile(int id) { View v = new View(this); v.setId(id); return v; }
    FrameLayout.LayoutParams pos(int x,int y,int w,int h) {
        FrameLayout.LayoutParams p=new FrameLayout.LayoutParams(w,h);
        p.leftMargin=x; p.topMargin=y;
        return p;
    }
    String order() {
        String s = "";
        int n=group.getChildCount();
        for(int i=0;i<n;i++){
            View child = group.getChildAt(i);
            if (child.getParent()!=group || group.indexOfChild(child)!=i ||
                group.findViewById(child.getId())!=child) s+="!";
            s+=child.getId();
        }
        if (group.getChildAt(n)!=null) s+="?";
        return s;
    }
    FrameLayout container() { return new FrameLayout(this); }
    abstract void install();
    public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setDecorFitsSystemWindows(false);
        root = new FrameLayout(this);
        status = new Button(this);
        status.setAllCaps(false); status.setText("ready");
        group = container();
        root.addView(group,pos(80,120,500,440));
        root.addView(status,pos(0,700,1020,150));
        install();
        setContentView(root);
    }
}
class Ranges extends Screen {
    void install() {
        View a=tile(1),b=tile(2),c=tile(3),d=tile(4),e=tile(5);
        for (View v:new View[]{a,b,c,d,e}) group.addView(v,20,20);
        group.removeView(tile(3)); group.removeView(null);
        note(order()+"/");
        group.removeViews(1,2);
        if (group.indexOfChild(b)!=-1 || b.getParent()!=null || c.getParent()!=null ||
            group.findViewById(3)!=null) note("stale");
        note(order()+"/");
        group.removeViewAt(0); group.removeView(e); group.removeView(e);
        group.addView(a,0); group.addView(c); group.addView(b,2);
        note(order()+"/");
        group.removeViews(4,0);
        group.removeViewsInLayout(0,2);
        group.removeViewInLayout(b);
        group.addView(e);
        note(order()+"/");
        group.removeAllViewsInLayout();
        group.addView(a); group.removeViewAt(0); group.addView(e);
        note(order());
    }
}
class Invalid extends Screen {
    void install() {
        for(int i=1;i<=3;i++) group.addView(tile(i),40,40);
        try { group.removeViewAt(-1); } catch (IndexOutOfBoundsException expected) { note("a"); }
        try { group.removeViewAt(3); } catch (IndexOutOfBoundsException expected) { note("b"); }
        try { group.removeViews(-1,1); } catch (IndexOutOfBoundsException expected) { note("c"); }
        try { group.removeViews(1,-1); } catch (IndexOutOfBoundsException expected) { note("d"); }
        try { group.removeViewsInLayout(2,2); } catch (IndexOutOfBoundsException expected) { note("e"); }
        try { group.removeViews(1,Integer.MAX_VALUE); } catch (IndexOutOfBoundsException expected) { note("f"); }
        try { group.removeViews(4,0); } catch (IndexOutOfBoundsException expected) { note("g"); }
        note("/"+order());
    }
}
class Callbacks extends Screen implements ViewGroup.OnHierarchyChangeListener {
    class Group extends FrameLayout {
        Group(){super(Callbacks.this);}
        public void onViewAdded(View v){super.onViewAdded(v);note("A"+v.getId());}
        public void onViewRemoved(View v){super.onViewRemoved(v);note("R"+v.getId());}
        boolean insert(View v) { return addViewInLayout(v,-1,new FrameLayout.LayoutParams(20,20),true); }
    }
    FrameLayout container(){return new Group();}
    public void onChildViewAdded(View parent,View child){
        if (parent!=group || child.getParent()!=group) note("wrong");
        note("+"+child.getId());
    }
    public void onChildViewRemoved(View parent,View child){
        if (parent!=group || child.getParent()!=null) note("wrong");
        note("-"+child.getId());
    }
    void install(){
        group.setOnHierarchyChangeListener(this);
        group.addView(tile(1),20,20);
        if(!((Group)group).insert(tile(2))) note("bad");
        group.addView(tile(3),20,20);
        group.addView(tile(4),20,20);
        note("/");
        group.removeViews(1,2);
        note("/");
        group.removeAllViews();
        note("/");
        group.setOnHierarchyChangeListener(null);
        group.addView(tile(5),20,20);
        group.removeAllViewsInLayout();
        note(".");
    }
}
class Reentrant extends Screen implements ViewGroup.OnHierarchyChangeListener {
    class Group extends FrameLayout {
        Group(){super(Reentrant.this);}
        public void onViewRemoved(View v){
            note("R"+v.getId());
            if(v.getId()==1){removeViewAt(0); addView(tile(4),30,30);}
            if(v.getId()==3) throw new IllegalStateException("declined");
            if(v.getId()==4) setOnHierarchyChangeListener(null);
        }
    }
    FrameLayout container(){return new Group();}
    public void onChildViewAdded(View parent,View child){note("+"+child.getId());}
    public void onChildViewRemoved(View parent,View child){note("-"+child.getId());}
    void install(){
        for(int i=1;i<=3;i++)group.addView(tile(i),30,30);
        group.setOnHierarchyChangeListener(this);
        group.removeViewAt(0);
        note("/"+order()+"/");
        try {group.removeViewAt(0);} catch (IllegalStateException e){note(e.getMessage());}
        note("/"+order()+"/");
        group.removeViewAt(0); group.addView(tile(5),30,30);
        note("/"+order());
    }
}
class Detach extends Screen implements View.OnAttachStateChangeListener {
    FrameLayout branch;
    View leaf;
    public void onViewAttachedToWindow(View v) { note(v==branch?"P":"C"); }
    public void onViewDetachedFromWindow(View v) { note(v==branch?"p":"c"); }
    void install(){
        branch=new FrameLayout(this); leaf=tile(7);
        leaf.setFocusableInTouchMode(true);
        leaf.setOnFocusChangeListener((v,gain)->note(gain?"F":"f"));
        branch.addView(leaf,pos(11,17,70,80));
        group.addView(branch,pos(23,31,170,180));
        group.addView(tile(8),50,40);
        branch.addOnAttachStateChangeListener(this); leaf.addOnAttachStateChangeListener(this);
        status.setOnClickListener(button->{
            if (!leaf.requestFocus() || !branch.hasFocus()) note("focus");
            note("/");
            group.removeView(branch);
            if (branch.isAttachedToWindow() || leaf.isAttachedToWindow() || leaf.isLaidOut() ||
                leaf.isShown() || leaf.getWindowToken()!=null || leaf.isFocused() || group.hasFocus() ||
                branch.getParent()!=null || leaf.getParent()!=branch || branch.getLeft()!=23 || branch.getTop()!=31 ||
                leaf.getLeft()!=11 || leaf.getTop()!=17 || leaf.getLayoutParams().height!=80) note("bad");
            note("/");
            root.addView(branch);
            if (!leaf.isAttachedToWindow() || leaf.getWindowToken()!=root.getWindowToken() || leaf.isLaidOut() ||
                leaf.getLeft()!=11 || branch.getTop()!=31 || root.findViewById(7)!=leaf) note("reused");
            note(".");
        });
    }
}
class Cancel extends Screen {
    class Pad extends View {
        Pad(){super(Cancel.this);}
        protected void onDetachedFromWindow(){super.onDetachedFromWindow();note("D");}
    }
    void install(){
        Pad pad=new Pad();
        pad.setOnClickListener(v->note("clicked"));
        pad.setOnLongClickListener(v->{note("held");return true;});
        pad.setOnTouchListener((v,e)->{
            note(""+e.getActionMasked());
            if(e.getActionMasked()==MotionEvent.ACTION_MOVE){
                group.removeView(v);note("!");
            }
            if(e.getActionMasked()==MotionEvent.ACTION_CANCEL && (e.getX()!=14.5f || e.getY()!=21)) note("wrong");
            return false;
        });
        pad.setPivotX(0); pad.setScaleX(2);
        group.addView(pad,pos(10,20,120,100));
    }
}
class InLayout extends Screen {
    class Group extends FrameLayout {
        int passes;
        Group(){super(InLayout.this);}
        protected void onLayout(boolean changed,int x,int y,int r,int b){
            super.onLayout(changed,x,y,r,b);
            if(++passes!=1) {note("repeat");return;}
            removeViewInLayout(getChildAt(1));
            removeViewsInLayout(1,2);
            note(order()+"/"+isLayoutRequested());
        }
    }
    FrameLayout container(){return new Group();}
    void install(){for(int i=1;i<=5;i++)group.addView(tile(i),30,30);}
}
class DuringDraw extends Screen {
    class First extends View {
        First(){super(DuringDraw.this);}
        protected void onDraw(Canvas c) {
            if (group.getChildCount()>1) group.removeViewAt(1);
        }
    }
    void install() {
        status.setOnClickListener(v->note("active"));
        group.addView(new First(),100,100);
        Button stale=new Button(this);
        stale.setOnClickListener(v->note("bad")); stale.setText("stale");
        group.addView(stale,240,180);
    }
}
class ActivityContent extends Activity implements ViewGroup.OnHierarchyChangeListener {
    Button old, next;
    ViewGroup content;
    String log="";
    public void onCreate(Bundle state) {
        super.onCreate(state);
        old = new Button(this); old.setText("one"); old.setAllCaps(false);
        next = new Button(this); next.setText("two"); next.setAllCaps(false);
        setContentView(old);
        content = findViewById(android.R.id.content);
        content.setOnHierarchyChangeListener(this);
        old.setOnClickListener(v -> setContentView(next));
    }
    public void onChildViewRemoved(View parent,View v) {
        log += parent==content && v==old && !v.isAttachedToWindow() ? "removed/" : "bad";
    }
    public void onChildViewAdded(View parent,View v) {
        if (parent==content && v==next && v.isAttachedToWindow()) next.setText(log+"added");
    }
}
class Reuse extends Screen implements ViewGroup.OnHierarchyChangeListener {
    int changes;
    Object churn;
    public void onChildViewAdded(View parent, View child) { changes++; }
    public void onChildViewRemoved(View parent, View child) { changes++; }
    void install(){
        group.setOnHierarchyChangeListener(this);
        View target=tile(9);
        target.setPivotX(0); target.setScaleX(2); target.setTranslationX(3);
        target.setContentDescription("target");
        target.setOnClickListener(v->note("bad"));
        group.addView(target,pos(5,7,60,70));
        status.setOnClickListener(v->{
            group.removeViewAt(0);
            group.addView(target);
            for (int i=0;i<550;i++) churn=new Object();
            status.setText(""+changes);
        });
    }
}
class Generic extends Screen {
    class Panel extends ViewGroup {
        Panel(){super(Generic.this);}
        protected void onLayout(boolean changed,int l,int t,int r,int b) {}
    }
    void exercise(ViewGroup parent) {
        View a=tile(1), b=tile(2), c=tile(3);
        parent.addView(a,20,20); parent.addView(b,20,20); parent.addView(c,20,20);
        parent.removeView(b);
        parent.removeViewInLayout(a);
        parent.addView(a,0);
        parent.removeViews(1,1);
        if (parent.getChildCount()==1 && parent.getChildAt(0)==a &&
            a.getParent()==parent && b.getParent()==null && c.getParent()==null) note("ok");
        parent.removeAllViews();
    }
    void install() {
        exercise(new Panel());
        exercise(new android.widget.LinearLayout(this));
    }
}
`

let image
function launch(t,name){
  const session=runtime(image??=compileJava(source,26),name)
  t.after(()=>session.guest.destroy())
  return session
}

test('removeView, removeViewAt and range mutations keep direct-child identity and tail insertion',sdkTest,t=>{
  assert.deepEqual(launch(t,'Ranges').draw(),['12345/145/1423/35/5'])
})
test('bad indices and overflowing ranges throw before any child is detached',sdkTest,t=>{
  assert.deepEqual(launch(t,'Invalid').draw(),['abcdefg/123'])
})
test('hierarchy overrides precede listeners synchronously, including addViewInLayout and reverse clear',sdkTest,t=>{
  assert.deepEqual(launch(t,'Callbacks').draw(),['A1+1A2+2A3+3A4+4/R2-2R3-3/R4-4R1-1/A5R5.'])
})
test('a hierarchy callback may remove a sibling, add, throw and replace its listener',sdkTest,t=>{
  assert.deepEqual(launch(t,'Reentrant').draw(),['R1R2-2+4-1/34/R3declined/4/R4/5'])
})
test('subtree removal clears focus and attachment, preserving local layout and child identity on reuse',sdkTest,t=>{
  const {draw,click}=launch(t,'Detach')
  assert.deepEqual(draw(),['PC'])
  assert.deepEqual(click(),['PCF/fcp/PC.'])
})
test('removing a zoomed touch target cancels its stream before detachment and disarms clicks and holds',sdkTest,t=>{
  const {draw,guest}=launch(t,'Cancel')
  assert.deepEqual(draw(),['ready'])
  assert.equal(guest.pointer(0,104,160),true)
  assert.equal(guest.pointer(2,119,161),true)
  assert.equal(guest.touchDelay(),0)
  assert.deepEqual(draw(),['023D!'])
  assert.equal(guest.pointer(1,119,161),false)
  assert.deepEqual(draw(),['023D!'])
})
test('in-layout removals update traversal without requesting another layout pass',sdkTest,t=>{
  assert.deepEqual(launch(t,'InLayout').draw(),['15/false'])
})
test('a sibling removed during onDraw cannot leave stale labels or controls in that same frame',sdkTest,t=>{
  const {draw,controls}=launch(t,'DuringDraw')
  assert.deepEqual(draw(),['ready'])
  assert.deepEqual(controls.map(c=>c.label),['ready'])
  assert.deepEqual(draw(),['ready'])
})

test('the implicit Android content frame reports both sides of Activity.setContentView replacement',sdkTest,t=>{
  const {draw,click}=launch(t,'ActivityContent')
  assert.deepEqual(draw(),['one'])
  assert.deepEqual(click(),['removed/added'])
})

test('listener, projection and per-child layout survive repeated detachments and guest heap collection',sdkTest,t=>{
  const {draw,click,controls}=launch(t,'Reuse')
  assert.deepEqual(draw(),['ready'])
  const id=controls[0].id
  for (let i=1;i<=8;i++) {
    assert.deepEqual(click(1),[String(1+2*i)])
    const c=controls[0]
    assert.deepEqual([c.id,c.label,c.x,c.y,c.w,c.h],[id,'target',88,127,120,70])
  }
})

test('calls declared on ViewGroup apply to guest containers and LinearLayout',sdkTest,t=>{
  assert.deepEqual(launch(t,'Generic').draw(),['okok'])
})
