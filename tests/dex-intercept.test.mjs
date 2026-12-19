import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, runtime, sdkTest } from './dex-helpers.mjs'

const source = `
import android.app.Activity;
import android.os.Bundle;
import android.view.MotionEvent;
import android.view.View;
import android.widget.Button;
import android.widget.FrameLayout;

@SuppressWarnings("deprecation")
class Screen extends Activity {
    FrameLayout root;
    Gate gate;
    Button status;
    View child;
    String log="";
    int intercept=-1;
    int consume=-1;
    int block=-1;
    int swallow=-1;
    long first;
    void note(String value) { log+=value; status.setText(log); }
    FrameLayout.LayoutParams at(int x,int y,int w,int h) {
        FrameLayout.LayoutParams p=new FrameLayout.LayoutParams(w,h);
        p.leftMargin=x; p.topMargin=y;
        return p;
    }
    class Gate extends FrameLayout {
        Gate(){super(Screen.this);}
        public boolean dispatchTouchEvent(MotionEvent event) {
            int a=event.getAction();
            note("D"+a);
            if (a==swallow) return true;
            boolean result=super.dispatchTouchEvent(event);
            if (event.getAction()!=a) note("changed");
            return result;
        }
        public boolean onInterceptTouchEvent(MotionEvent event) {
            note("I"+event.getActionMasked());
            return event.getAction()==intercept || super.onInterceptTouchEvent(event);
        }
        public boolean onTouchEvent(MotionEvent event) {
            note("P"+event.getAction());
            return true;
        }
    }
    class Leaf extends View {
        Leaf(){super(Screen.this);}
        public boolean dispatchTouchEvent(MotionEvent event) {
            note("d"+event.getAction());
            return super.dispatchTouchEvent(event);
        }
        public boolean onTouchEvent(MotionEvent event) {
            note("t"+event.getAction());
            boolean result=super.onTouchEvent(event);
            if (event.getAction()==0 && (!isPressed() || !result)) note("!");
            return result;
        }
    }
    boolean listen(View v,MotionEvent event) {
        int a=event.getAction();
        note("l"+a);
        if (a==block) v.getParent().requestDisallowInterceptTouchEvent(true);
        return a==consume;
    }
    void setup(){}
    public void onCreate(Bundle b) {
        super.onCreate(b);
        getWindow().setDecorFitsSystemWindows(false);
        root=new FrameLayout(this);
        gate=new Gate();
        child=new Leaf();
        child.setOnTouchListener(this::listen);
        child.setOnClickListener(v->note("*"));
        child.setOnLongClickListener(v->{ note("long"); return true; });
        gate.addView(child,at(60,85,310,220));
        root.addView(gate,at(40,70,670,590));
        status=new Button(this);
        status.setAllCaps(false); status.setText("ready");
        root.addView(status,at(0,800,1000,110));
        setContentView(root);
        setup();
    }
}
class StealDown extends Screen { void setup(){intercept=0;} }
class StealMove extends Screen { void setup(){intercept=2;} }
class Swallow extends Screen { void setup(){swallow=0;} }
class SwallowUp extends Screen { void setup(){swallow=1;} }
class ConsumeUp extends Screen { void setup(){consume=1;} }
class Blocking extends Screen {
    int downs;
    void setup(){intercept=2;}
    boolean listen(View v,MotionEvent e){
        if(e.getAction()==0 && ++downs==1) v.getParent().requestDisallowInterceptTouchEvent(true);
        return super.listen(v,e);
    }
}
class Release extends Screen {
    int moves;
    class Outer extends FrameLayout {
        Outer(){super(Release.this);}
        public boolean onInterceptTouchEvent(MotionEvent e){
            note("O"+e.getAction());
            return e.getAction()==2;
        }
        public void requestDisallowInterceptTouchEvent(boolean value){
            note(value?"[":"]");
            super.requestDisallowInterceptTouchEvent(value);
        }
        public boolean onTouchEvent(MotionEvent e){note("T"+e.getAction());return true;}
    }
    void setup(){
        root.removeView(gate);
        Outer outer=new Outer();
        outer.addView(gate,670,590);
        root.addView(outer,at(40,70,680,610));
    }
    boolean listen(View v,MotionEvent e) {
        if(e.getAction()==0) v.getParent().requestDisallowInterceptTouchEvent(true);
        if(e.getAction()==2 && ++moves==1) v.getParent().requestDisallowInterceptTouchEvent(false);
        return super.listen(v,e);
    }
}
class Siblings extends Screen {
    void setup() {
        View sibling=new View(this);
        sibling.setOnTouchListener((v,e)->{ note("s"+e.getAction()); return false; });
        gate.addView(sibling,at(60,85,310,220));
        View other=new View(this);
        other.setOnTouchListener((v,e)->{ note("unrelated"); return true; });
        gate.addView(other,at(480,20,150,110));
        intercept=2;
    }
}
class CapturedPosition extends Screen {
    void setup(){
        gate.scrollTo(10,20);
        gate.setPivotX(0); gate.setPivotY(0); gate.setScaleX(2); gate.setScaleY(2);
        child.setPivotX(0); child.setPivotY(0); child.setScaleX(2); child.setScaleY(2);
    }
    boolean listen(View v,MotionEvent e){
        if(e.getAction()==0) first=e.getDownTime();
        if(first!=e.getDownTime() || e.getEventTime()<first ||
            e.getX()!=(e.getRawX()-140)/4 || e.getY()!=(e.getRawY()-200)/4) note("wrong");
        note("p"+(int)(e.getX()*4)+","+(int)(e.getY()*4)+"/");
        return true;
    }
}
class Detached extends Screen {
    class Passive extends View {
        Passive(){super(Detached.this);}
        public boolean onTouchEvent(MotionEvent e) {
            note("v"+e.getAction());
            return super.onTouchEvent(e);
        }
        protected void onDetachedFromWindow() {
            note("-");
            super.onDetachedFromWindow();
        }
    }
    void setup() {
        gate.removeView(child);
        View p=new Passive();
        p.setOnClickListener(v->note("wrong"));
        p.setOnLongClickListener(v->{note("late");return true;});
        p.setOnTouchListener((v,e)->{
            note("a"+e.getAction());
            if(e.getAction()==2) {
                gate.removeView(v);
                note("!");
                return true;
            }
            return false;
        });
        gate.addView(p,at(60,85,310,220));
    }
}
class RemovedDuringUp extends Screen {
    boolean listen(View v,MotionEvent event){
        note("m"+event.getAction());
        if(event.getAction()==1) gate.removeView(v);
        return false;
    }
}
class CustomClick extends Screen {
    class Tappable extends View {
        Tappable(){super(CustomClick.this);}
        public boolean performClick(){
            note("A");
            boolean result=super.performClick();
            note(result?"B":"b");
            return result;
        }
    }
    void setup(){
        gate.removeView(child);
        child=new Tappable();
        child.setContentDescription("press");
        child.setOnClickListener(v->note("!"));
        gate.addView(child,at(60,85,310,220));
    }
}
class Direct extends CustomClick {
    void setup(){
        super.setup();
        status.setOnClickListener(v->{
            MotionEvent d=MotionEvent.obtain(100,100,0,110.5f,134.5f,0);
            MotionEvent u=MotionEvent.obtain(100,113,1,110.5f,134.5f,0);
            if(!gate.dispatchTouchEvent(d) || !child.isPressed()) note("down?");
            if(!gate.dispatchTouchEvent(u) || child.isPressed()) note("up?");
            if(d.getAction()!=0 || d.getX()!=110.5f || u.getAction()!=1 || u.getY()!=134.5f) note("modified");
            d.recycle();u.recycle();
            note("/");
        });
        child.setOnTouchListener((v,e)->{
            if(e.getX()!=50.5f || e.getY()!=49.5f || e.getRawX()!=110.5f || e.getRawY()!=134.5f) note("wrong");
            return false;
        });
    }
}
class DirectTouch extends Screen {
    void setup(){
        status.setOnClickListener(v->{
            MotionEvent down=MotionEvent.obtain(1,1,0,98.5f,122.5f,0);
            MotionEvent up=MotionEvent.obtain(1,4,1,98.5f,122.5f,0);
            if(!child.onTouchEvent(down)) note("?");
            if(!child.onTouchEvent(up)) note("?");
            down.recycle(); up.recycle();
            note("/");
        });
    }
}
class StopPending extends Screen {
    class Tile extends View {
        Tile(){super(StopPending.this);}
        public boolean onTouchEvent(MotionEvent event) {
            note("e"+event.getAction());
            boolean handled=super.onTouchEvent(event);
            if(event.getAction()==0) cancelPendingInputEvents();
            return handled;
        }
        public void onCancelPendingInputEvents(){
            super.onCancelPendingInputEvents();
            note("stop");
        }
    }
    void setup(){
        gate.removeView(child);
        Tile t=new Tile();
        t.setOnClickListener(v->note("wrong"));
        t.setOnLongClickListener(v->{note("wrong");return true;});
        gate.addView(t,at(60,85,310,220));
    }
}
class Throwing extends Screen {
    int moves;
    boolean listen(View v,MotionEvent event){
        if(event.getAction()==2 && ++moves==1) throw new IllegalArgumentException("caught");
        return false;
    }
    class Recovery extends Gate {
        public boolean dispatchTouchEvent(MotionEvent e){
            try {return super.dispatchTouchEvent(e);}
            catch(IllegalArgumentException ex){note("caught");return true;}
        }
    }
    void setup(){
        root.removeView(gate);
        gate.removeView(child);
        gate=new Recovery(); gate.addView(child);
        root.addView(gate,at(40,70,670,590));
    }
}

class DirectCheck extends Screen {
    void setup(){
        android.widget.CheckBox toggle=new android.widget.CheckBox(this);
        toggle.setOnCheckedChangeListener((v,value)->note(value?"on":"off"));
        status.setOnClickListener(v->{
            MotionEvent d=MotionEvent.obtain(1,1,0,1,1,0);
            MotionEvent u=MotionEvent.obtain(1,9,1,1,1,0);
            if(toggle.dispatchTouchEvent(d) && toggle.dispatchTouchEvent(u)) note(".");
            d.recycle();u.recycle();
        });
    }
}
class DisabledLeaf extends Screen {
    void setup(){
        View disabled=new View(this);
        disabled.setOnClickListener(v->note("wrong"));
        disabled.setOnTouchListener((v,e)->{note("wrong");return true;});
        disabled.setEnabled(false);
        gate.addView(disabled,at(60,85,310,220));
    }
}

class NestedDirect extends Screen {
    View secondary;
    void setup(){
        secondary=new View(this);
        secondary.setOnClickListener(v->note("extra"));
    }
    boolean listen(View v,MotionEvent event){
        if(event.getAction()==0){
            MotionEvent d=MotionEvent.obtain(2,2,0,0,0,0);
            MotionEvent u=MotionEvent.obtain(2,3,1,0,0,0);
            secondary.dispatchTouchEvent(d);
            secondary.dispatchTouchEvent(u);
            d.recycle(); u.recycle();
        }
        return false;
    }
}
class RestoreAction extends Screen {
    class Consulting extends Gate {
        public boolean onInterceptTouchEvent(MotionEvent event) {
            note("i"+event.getAction());
            event.setAction(MotionEvent.ACTION_CANCEL);
            return false;
        }
    }
    void setup(){
        root.removeView(gate); gate.removeView(child);
        gate=new Consulting(); gate.addView(child);
        root.addView(gate,at(40,70,670,590));
    }
}
class Deep extends Screen {
    int count;
    Object keep;
    class Host extends FrameLayout {
        Host(){super(Deep.this);}
        public boolean onInterceptTouchEvent(MotionEvent e){return false;}
    }
    void setup(){
        root.removeView(gate);
        FrameLayout box=new Host();
        root.addView(box,at(40,70,670,590));
        for(int i=0;i<32;i++){
            FrameLayout next=new FrameLayout(this);
            box.addView(next);
            box=next;
        }
        View target=new View(this);
        target.setOnTouchListener((v,e)->{
            if(e.getAction()==0) first=e.getDownTime();
            if(e.getDownTime()!=first || e.getX()!=e.getRawX()-40 || e.getY()!=e.getRawY()-70) note("wrong");
            count++;
            if((count&15)==0) for(int i=0;i<160;i++) keep=new Object();
            if(e.getAction()==1) note("done"+count);
            return true;
        });
        box.addView(target);
    }
}

`

let image
function launch(t,name){
  let now=100
  t.mock.method(performance,'now',()=>now)
  const app=runtime(image??=compileJava(source,26),name)
  t.after(()=>app.guest.destroy())
  app.draw()
  function send(action,x=150,y=204) {
    now+=16
    return app.guest.pointer(action,x,y)
  }
  return {...app,send}
}

test('dispatch, interception, passive listener and super.onTouchEvent maintain a single physical press',sdkTest,t=>{
  const {draw,send,guest}=launch(t,'Screen')
  assert.equal(send(0),true)
  assert.equal(guest.touchDelay(),500)
  assert.deepEqual(draw(),['D0I0d0l0t0'])
  assert.equal(send(1),true)
  assert.deepEqual(draw(),['D0I0d0l0t0D1I1d1l1t1*'])
  assert.equal(guest.touchDelay(),0)
})
test('interception on DOWN bypasses every child and does not intercept its own following events',sdkTest,t=>{
  const {draw,send,guest}=launch(t,'StealDown')
  send(0); send(2); send(1)
  assert.deepEqual(draw(),['D0I0P0D2P2D1P1'])
  assert.equal(guest.touchDelay(),0)
})
test('interception on MOVE sends CANCEL once, retires the hold and delivers subsequent events to the group',sdkTest,t=>{
  const {draw,send,guest}=launch(t,'StealMove')
  send(0); send(2)
  assert.deepEqual(draw(),['D0I0d0l0t0D2I2d3l3t3'])
  assert.equal(guest.touchDelay(),0)
  send(2); send(1)
  assert.deepEqual(draw(),['D0I0d0l0t0D2I2d3l3t3D2P2D1P1'])
  assert.equal(send(1),false)
})
test('a dispatch override can consume DOWN or suppress UP without falling through to a click',sdkTest,t=>{
  const down=launch(t,'Swallow')
  down.send(0); down.send(1)
  assert.deepEqual(down.draw(),['D0D1P1'])
  const up=launch(t,'SwallowUp')
  up.send(0); up.send(1)
  assert.deepEqual(up.draw(),['D0I0d0l0t0D1'])
  const listener=launch(t,'ConsumeUp')
  listener.send(0); listener.send(1)
  assert.deepEqual(listener.draw(),['D0I0d0l0t0D1I1d1l1'])
})
test('requestDisallowInterceptTouchEvent protects a gesture and resets before the next DOWN',sdkTest,t=>{
  const {draw,send}=launch(t,'Blocking')
  send(0); send(2); send(1)
  assert.deepEqual(draw(),['D0I0d0l0t0D2d2l2t2D1d1l1t1*'])
  send(0); send(2); send(1)
  assert.ok(draw()[0].endsWith('D0I0d0l0t0D2I2d3l3t3D1P1'))
})
test('disallow and release propagate through nested parent overrides before a later steal',sdkTest,t=>{
  const {draw,send}=launch(t,'Release')
  send(0); send(2); send(2); send(1)
  assert.deepEqual(draw(),['O0D0I0d0[l0t0D2d2]l2t2O2D3d3l3t3T1'])
})
test('a declining sibling sees only DOWN and never receives a cancellation for another child',sdkTest,t=>{
  const {draw,send}=launch(t,'Siblings')
  send(0); send(2); send(1)
  assert.deepEqual(draw(),['D0I0s0d0l0t0D2I2d3l3t3D1P1'])
})
test('two nested zooms and a scroll preserve fractional positions, raw pixels and time through CANCEL',sdkTest,t=>{
  const {draw,send}=launch(t,'CapturedPosition')
  send(0,175,235); send(2,85,102); send(3,127,190)
  assert.deepEqual(draw(),['D0I0d0p35,35/D2I2d2p-55,-98/D3d3p-13,-10/'])
})
test('a passive listener and onTouchEvent see one CANCEL before detachment, with no late release',sdkTest,t=>{
  const {draw,send,guest}=launch(t,'Detached')
  send(0)
  assert.equal(guest.touchDelay(),500)
  send(2)
  assert.deepEqual(draw(),['D0I0a0v0D2I2a2a3v3-!'])
  assert.equal(send(1),false)
  assert.equal(guest.touchDelay(),0)
})
test('UP detachment does not synthesize a cancellation or a default click',sdkTest,t=>{
  const {draw,send}=launch(t,'RemovedDuringUp')
  send(0); send(1)
  assert.deepEqual(draw(),['D0I0d0m0t0D1I1d1m1t1'])
})
test('a guest performClick override runs once per pointer tap and once per semantic activation',sdkTest,t=>{
  const {draw,send,controls,guest}=launch(t,'CustomClick')
  send(0); send(1)
  assert.deepEqual(draw(),['D0I0D1I1A!B'])
  assert.equal(guest.activate(controls.find(c=>c.label==='press').id),true)
  assert.deepEqual(draw(),['D0I0D1I1A!BA!B'])
})
test('manual dispatch from a guest click preserves event coordinates and nested return values',sdkTest,t=>{
  const {draw,send}=launch(t,'Direct')
  send(0,100,825); send(1,100,825)
  assert.deepEqual(draw(),['D0I0D1I1A!B/'])
})
test('direct Java calls to super.onTouchEvent activate once without browser capture',sdkTest,t=>{
  const {draw,send}=launch(t,'DirectTouch')
  send(0,100,825); send(1,100,825)
  assert.deepEqual(draw(),['t0t1*/'])
})
test('cancelPendingInputEvents inside DOWN cannot be undone when the listener returns',sdkTest,t=>{
  const {draw,send,guest}=launch(t,'StopPending')
  send(0)
  assert.equal(guest.touchDelay(),0)
  send(1)
  assert.deepEqual(draw(),['D0I0e0stopD1I1e1'])
})
test('a child exception unwinds to the dispatch override and leaves later moves and clicks live',sdkTest,t=>{
  const {draw,send}=launch(t,'Throwing')
  send(0); send(2); send(2); send(1)
  assert.deepEqual(draw(),['D0I0d0t0D2I2d2caughtD2I2d2t2D1I1d1t1*'])
})
test('a direct CompoundButton dispatch returns true after a checked listener with no click handler',sdkTest,t=>{
  const {draw,send}=launch(t,'DirectCheck')
  send(0,100,825); send(1,100,825)
  send(0,100,825); send(1,100,825)
  assert.deepEqual(draw(),['on.off.'])
})
test('a disabled clickable child blocks lower siblings and no listener receives a synthetic cancel',sdkTest,t=>{
  const {draw,send}=launch(t,'DisabledLeaf')
  send(0)
  assert.equal(send(1),false)
  assert.deepEqual(draw(),['D0I0'])
})
test('a synthesized touch on a different view inside a listener cannot steal the physical target',sdkTest,t=>{
  const {draw,send,guest}=launch(t,'NestedDirect')
  send(0)
  assert.equal(guest.touchDelay(),500)
  send(1)
  assert.deepEqual(draw(),['D0I0d0extrat0D1I1d1t1*'])
})
test('onInterceptTouchEvent changing the action cannot change the enclosing dispatch',sdkTest,t=>{
  const {draw,send}=launch(t,'RestoreAction')
  send(0); send(1)
  assert.deepEqual(draw(),['D0i0d0l0t0D1i1d1l1t1*'])
})
test('a deep captured branch remains live and ordered across guest collection and off-screen moves',sdkTest,t=>{
  const {draw,send}=launch(t,'Deep')
  assert.equal(send(0),true)
  for (let i=0;i<240;i++) {
    assert.equal(send(2,150-i,204-i),true)
    if(i%30===0) assert.deepEqual(draw(),['ready'])
  }
  assert.equal(send(1),true)
  assert.deepEqual(draw(),['done242'])
  assert.equal(send(2),false)
})
