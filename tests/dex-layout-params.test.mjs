import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, runtime, sdkTest } from './dex-helpers.mjs'

const source = `
import android.app.Activity;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewGroup.LayoutParams;
import android.view.ViewGroup.MarginLayoutParams;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import static android.view.ViewGroup.LayoutParams.MATCH_PARENT;
import static android.view.ViewGroup.LayoutParams.WRAP_CONTENT;

abstract class Screen extends Activity {
    Button status;
    String error;
    String log = "";
    void check(boolean value,String message) { if(!value && error==null) error=message; }
    void show() { status.setText(error==null ? log : error); }
    View tile() { return new View(this); }
    abstract void install();
    public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setDecorFitsSystemWindows(false);
        status=new Button(this); status.setAllCaps(false);
        setContentView(status);
        install();
        show();
    }
}
class Defaults extends Screen {
    class Panel extends ViewGroup {
        Panel(){ super(Defaults.this); }
        protected void onLayout(boolean changed,int l,int t,int r,int b) {}
        LayoutParams create(){ return super.generateDefaultLayoutParams(); }
        boolean valid(LayoutParams p){ return super.checkLayoutParams(p); }
        LayoutParams convert(LayoutParams p){ return super.generateLayoutParams(p); }
    }
    class Overlay extends FrameLayout {
        Overlay(){ super(Defaults.this); }
        LayoutParams create(){ return super.generateDefaultLayoutParams(); }
        boolean valid(ViewGroup.LayoutParams p){ return super.checkLayoutParams(p); }
        ViewGroup.LayoutParams convert(ViewGroup.LayoutParams p){ return super.generateLayoutParams(p); }
    }
    class Row extends LinearLayout {
        Row(){ super(Defaults.this); }
        LayoutParams create(){ return super.generateDefaultLayoutParams(); }
        boolean valid(ViewGroup.LayoutParams p){ return super.checkLayoutParams(p); }
        LayoutParams convert(ViewGroup.LayoutParams p){ return super.generateLayoutParams(p); }
    }
    void expect(LayoutParams p,Class<?> type,int w,int h) {
        check(p.getClass()==type,"wrong type");
        check(p.width==w && p.height==h,"wrong size");
        log+=p.width+","+p.height+"/";
    }
    void install(){
        Panel group=new Panel();
        Overlay frame=new Overlay();
        Row row=new Row();
        ViewGroup.LayoutParams p=group.create();
        FrameLayout.LayoutParams f=frame.create();
        LinearLayout.LayoutParams r=row.create();
        expect(p,LayoutParams.class,WRAP_CONTENT,WRAP_CONTENT);
        expect(f,FrameLayout.LayoutParams.class,MATCH_PARENT,MATCH_PARENT);
        expect(r,LinearLayout.LayoutParams.class,WRAP_CONTENT,WRAP_CONTENT);
        row.setOrientation(LinearLayout.VERTICAL);
        expect(row.create(),LinearLayout.LayoutParams.class,MATCH_PARENT,WRAP_CONTENT);
        check(f.gravity==-1 && r.gravity==-1 && r.weight==0,"gravity or weight");
        check(p!=group.create() && f!=frame.create() && r!=row.create(),"shared defaults");
        check(!group.valid(null) && group.valid(f) && group.convert(r)==r,"group");
        check(frame.valid(f) && !frame.valid(r) && !frame.valid(p),"frame");
        check(row.valid(r) && !row.valid(f) && !row.valid(null),"row");
        check(!(p instanceof MarginLayoutParams) && !((Object)r instanceof FrameLayout.LayoutParams) &&
            !((Object)f instanceof LinearLayout.LayoutParams) && f instanceof MarginLayoutParams,"instanceof");
        check(frame.convert(p) instanceof FrameLayout.LayoutParams && row.convert(f).weight==0,"conversion");
        check(status.getLayoutParams().getClass()==FrameLayout.LayoutParams.class,"window content type");
    }
}
class Implicit extends Screen {
    void install(){
        FrameLayout overlay=new FrameLayout(this);
        LinearLayout row=new LinearLayout(this);
        View first=tile(), second=tile(), third=tile();
        check(first.getLayoutParams()==null,"detached");
        row.addView(first);
        row.setOrientation(LinearLayout.VERTICAL);
        row.addView(second,0);
        overlay.addView(third);
        LayoutParams a=first.getLayoutParams(), b=second.getLayoutParams(), c=third.getLayoutParams();
        check(a!=b && a.width==WRAP_CONTENT && a.height==WRAP_CONTENT,"horizontal");
        check(b.width==MATCH_PARENT && b.height==WRAP_CONTENT && row.getChildAt(0)==second,"vertical");
        check(c.width==MATCH_PARENT && c.height==MATCH_PARENT,"overlay");
        check(a instanceof LinearLayout.LayoutParams && b instanceof LinearLayout.LayoutParams &&
            c instanceof FrameLayout.LayoutParams,"family");
        row.removeView(first);
        a.width=125;
        row.addView(first);
        check(first.getLayoutParams()==a && a.width==125,"existing");
        row.removeView(first);
        row.addView(first,137,60);
        check(first.getLayoutParams()!=a && first.getLayoutParams().width==137 && first.getLayoutParams().height==60 &&
            a.width==125 && a.height==WRAP_CONTENT,"sized");
        log="defaults";
    }
}
class Copies extends Screen {
    void install() {
        LinearLayout.LayoutParams linear=new LinearLayout.LayoutParams(185,74,3.5f);
        linear.gravity=11;
        linear.setMargins(7,8,9,10);
        LinearLayout.LayoutParams clone=new LinearLayout.LayoutParams(linear);
        check(clone.weight==3.5f && clone.gravity==11 && clone.rightMargin==9 && clone.width==185,"linear clone");
        FrameLayout.LayoutParams frame=new FrameLayout.LayoutParams((MarginLayoutParams)linear);
        frame.gravity=17;
        FrameLayout.LayoutParams copy=new FrameLayout.LayoutParams(frame);
        check(copy.gravity==17 && copy.leftMargin==7 && copy.height==74 && copy.topMargin==8,"frame clone");
        MarginLayoutParams margins=new MarginLayoutParams(frame);
        check(margins.getClass()==MarginLayoutParams.class && margins.bottomMargin==10,"margins");
        LayoutParams base=new LayoutParams(frame);
        check(base.getClass()==LayoutParams.class && base.width==185 && base.height==74,"base");
        frame.leftMargin=1;
        check(copy.leftMargin==7 && margins.leftMargin==7,"alias");
        View child=tile();
        FrameLayout overlay=new FrameLayout(this);
        overlay.addView(child,linear);
        LayoutParams p=child.getLayoutParams();
        check(p!=linear && p instanceof FrameLayout.LayoutParams && ((FrameLayout.LayoutParams)p).gravity==-1 &&
            ((MarginLayoutParams)p).leftMargin==7 && p.width==185,"conversion");
        overlay.removeView(child);
        overlay.addView(child,0,copy);
        check(child.getLayoutParams()==copy,"explicit");
        overlay.removeView(child);
        LinearLayout col=new LinearLayout(this);
        col.addView(child);
        check(child.getLayoutParams()!=copy && child.getLayoutParams() instanceof LinearLayout.LayoutParams &&
            ((LinearLayout.LayoutParams)child.getLayoutParams()).bottomMargin==10,"new parent");
        log="copies";
    }
}
class GuestFactory extends Screen {
    class Params extends FrameLayout.LayoutParams {
        Params(int w,int h){ super(w,h,17); leftMargin=6; }
    }
    class Group extends FrameLayout {
        Group(){ super(GuestFactory.this); }
        @Override protected Params generateDefaultLayoutParams() {
            log+="D";
            LayoutParams defaults=super.generateDefaultLayoutParams();
            check(defaults.width==MATCH_PARENT && defaults.height==MATCH_PARENT,"wrong super");
            return new Params(173,68);
        }
        @Override protected boolean checkLayoutParams(ViewGroup.LayoutParams value){
            log+="C";
            return super.checkLayoutParams(value) && value instanceof Params;
        }
        @Override protected Params generateLayoutParams(ViewGroup.LayoutParams value){
            log+="G";
            return new Params(value.width,value.height);
        }
        @Override public void onViewAdded(View v){
            super.onViewAdded(v);
            log+="A";
            check(v.getParent()==this && v.getLayoutParams() instanceof Params,"late params");
        }
        boolean insert(View child,ViewGroup.LayoutParams params){ return addViewInLayout(child,0,params,true); }
    }
    void install(){
        Group g=new Group();
        g.setOnHierarchyChangeListener(new ViewGroup.OnHierarchyChangeListener(){
            public void onChildViewAdded(View p,View c) { log+="+"; }
            public void onChildViewRemoved(View p,View c) { log+="-"; }
        });
        View x=tile(),y=tile(),z=tile();
        g.addView(x);
        Params initial=(Params)x.getLayoutParams();
        check(initial.width==173 && initial.height==68 && initial.leftMargin==6,"default");
        g.removeView(x); g.addView(x,0);
        check(initial==x.getLayoutParams(),"reused");
        g.addView(y,102,58);
        Params sized=(Params)y.getLayoutParams();
        check(sized.width==102 && sized.height==58 && sized.gravity==17,"sized");
        check(g.insert(z,new LayoutParams(105,47)),"in layout");
        check(z.getLayoutParams().height==47 && z.getLayoutParams().width==105 && g.getChildAt(0)==z,"converted");
        log+="/"+g.getChildCount();
    }
}
class Reentrant extends Screen {
    class Panel extends ViewGroup {
        Object garbage;
        int mode;
        View inner;
        Panel(){ super(Reentrant.this); }
        protected void onLayout(boolean changed,int l,int t,int r,int b) {}
        @Override protected LayoutParams generateDefaultLayoutParams() {
            log+="d";
            if(mode==1) return null;
            if(mode==2) throw new IllegalStateException("no");
            if(mode==3){
                mode=0;
                addView(inner=tile(),80,60);
                log+="/"+getChildCount();
            }
            for(int i=0;i<1500;i++) garbage=new Object();
            return new LayoutParams(138,90);
        }
        @Override public void onViewAdded(View child) { log+=child.getLayoutParams().width+"."; }
    }
    void install(){
        Panel p=new Panel();
        View v=tile();
        p.mode=1;
        try { p.addView(v); } catch(IllegalArgumentException e) { log+="n"; }
        p.mode=2;
        try { p.addView(v); } catch(IllegalStateException e) { log+="e"; }
        check(p.getChildCount()==0 && v.getParent()==null && v.getLayoutParams()==null,"failed inserts");
        p.mode=3; p.addView(v,0);
        check(p.getChildAt(0)==v && p.getChildAt(1)==p.inner && p.getChildCount()==2,"nested");
        check(v.getLayoutParams().height==90 && p.inner.getLayoutParams().height==60,"sizes");
        try { v.setLayoutParams(null); } catch(NullPointerException e) { log+="!"; }
    }
}
class Mutable extends Screen {
    void install(){
        FrameLayout root=new FrameLayout(this);
        View item=tile();
        item.setContentDescription("child");
        item.setOnClickListener(v -> {
            FrameLayout.LayoutParams lp=(FrameLayout.LayoutParams)v.getLayoutParams();
            lp.width+=12; lp.height+=15;
            lp.leftMargin+=10; lp.topMargin+=7;
            v.requestLayout();
        });
        FrameLayout.LayoutParams lp=new FrameLayout.LayoutParams(198,93);
        lp.setMargins(13,26,0,0);
        item.setLayoutParams(lp);
        root.addView(item);
        setContentView(root);
        check(item.getLayoutParams()==lp,"new object");
    }
}

`

let image
function launch(t,name){
  const session=runtime(image??=compileJava(source,26),name)
  t.after(()=>session.guest.destroy())
  return session
}

test('protected factories use fresh concrete types and FrameLayout and LinearLayout defaults',sdkTest,t=>{
  assert.deepEqual(launch(t,'Defaults').draw(),['-2,-2/-1,-1/-2,-2/-1,-2/'])
})
test('addView reuses parameters after detaching, except the width and height overload',sdkTest,t=>{
  assert.deepEqual(launch(t,'Implicit').draw(),['defaults'])
})
test('layout copy constructors and parent conversion preserve margins without aliasing',sdkTest,t=>{
  assert.deepEqual(launch(t,'Copies').draw(),['copies'])
})
test('parameter factory, checker and converter run before onViewAdded and hierarchy callbacks',sdkTest,t=>{
  assert.deepEqual(launch(t,'GuestFactory').draw(),['DCA+-CA+DCA+CGA+/3'])
})
test('a nested add survives heap collection and a failed factory leaves the child unattached',sdkTest,t=>{
  assert.deepEqual(launch(t,'Reentrant').draw(),['dndedd80./1138.!'])
})
test('requestLayout refreshes width, height and margins from the same Java object',sdkTest,t=>{
  const {draw,click,controls}=launch(t,'Mutable')
  const box=()=>controls.map(({x,y,w,h})=>[x,y,w,h])
  draw()
  assert.deepEqual(box(),[[13,26,198,93]])
  click()
  assert.deepEqual(box(),[[23,33,210,108]])
  click()
  assert.deepEqual(box(),[[33,40,222,123]])
})
