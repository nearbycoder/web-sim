import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, runtime, sdkTest } from './dex-helpers.mjs'

// SDK 35 probes use both a browser-delivered contact and Java's static
// MotionEvent factories, including the deprecated pointer-array overload.
const source=`
import android.app.Activity;
import android.os.Bundle;
import android.view.InputDevice;
import android.view.InputEvent;
import android.view.MotionEvent;
import android.view.MotionEvent.PointerCoords;
import android.view.MotionEvent.PointerProperties;
import android.widget.Button;
import android.widget.FrameLayout;

abstract class Screen extends Activity {
    Button status;
    String trace="";
    public void onCreate(Bundle state) {
        super.onCreate(state);
        FrameLayout root=new FrameLayout(this);
        root.setPadding(13,25,0,0);
        status=new Button(this);
        status.setAllCaps(false);
        status.setText("pending");
        root.addView(status,360,200);
        setContentView(root);
        begin();
    }
    void log(String token) { status.setText(trace+=token); }
    abstract void begin();
    PointerProperties props(int id,int tool) {
        PointerProperties p=new PointerProperties(); p.id=id; p.toolType=tool; return p;
    }
    PointerCoords coords(float x,float y) {
        PointerCoords point=new PointerCoords();
        point.x=x; point.y=y; point.pressure=.625f; point.size=.25f;
        point.touchMajor=7; point.touchMinor=4; point.toolMajor=9; point.toolMinor=3;
        point.orientation=-.5f;
        point.setAxisValue(MotionEvent.AXIS_VSCROLL,-3.75f);
        point.setAxisValue(MotionEvent.AXIS_GENERIC_16,.75f);
        return point;
    }
}
class Contact extends Screen {
    void begin() {
        status.setOnClickListener(v->{});
        status.setOnTouchListener((v,e)->{
            InputEvent base=e;
            if(base.getDevice()!=null || base.getDeviceId()!=0 ||
                !base.isFromSource(InputDevice.SOURCE_TOUCHSCREEN) || base.isFromSource(InputDevice.SOURCE_MOUSE) ||
                base.getSource()!=InputDevice.SOURCE_TOUCHSCREEN || e.getClassification()!=MotionEvent.CLASSIFICATION_NONE ||
                e.getXPrecision()!=1 || e.getYPrecision()!=1 || e.getActionButton()!=0 || e.isButtonPressed(MotionEvent.BUTTON_PRIMARY) ||
                base.getEventTime()!=e.getEventTime() || e.getEventTimeNanos()!=1000000L*e.getEventTime()) log("meta!");
            PointerCoords pc=coords(7,9);
            PointerProperties pp=new PointerProperties();
            e.getPointerCoords(0,pc); e.getPointerProperties(0,pp);
            float pressure=e.getAction()==0 || e.getAction()==2 ? 1 : 0;
            if(pc.x!=e.getAxisValue(MotionEvent.AXIS_X) || pc.y!=e.getAxisValue(MotionEvent.AXIS_Y,0)
                || e.getAxisValue(MotionEvent.AXIS_PRESSURE,0)!=pressure || pc.pressure!=pressure ||
                pc.size!=0 || pc.getAxisValue(MotionEvent.AXIS_VSCROLL)!=0 || pc.isResampled() ||
                pp.id!=0 || pp.toolType!=MotionEvent.TOOL_TYPE_FINGER) log("point!");
            MotionEvent copy=MotionEvent.obtainNoHistory(e);
            copy.offsetLocation(-.5f,1.25f);
            copy.setAction(MotionEvent.ACTION_CANCEL);
            copy.setSource(InputDevice.SOURCE_MOUSE);
            if(copy.getPressure()!=pressure || copy.getRawX(0)!=e.getRawX() || copy.getRawY()!=e.getRawY(0)
                || copy.getX()!=e.getX()-.5f || copy.getY()!=e.getY()+1.25f ||
                copy.getSource()!=InputDevice.SOURCE_MOUSE || copy.getAction()!=3 ||
                copy.getDownTime()!=e.getDownTime() || copy.getHistorySize()!=0) log("copy!");
            copy.recycle();
            status.setText(trace+e.getAction()+":"+Math.round(pc.x)+","+Math.round(pc.y)
                +"/"+Math.round(e.getRawX())+","+Math.round(e.getRawY()));
            return true;
        });
    }
}
class Scalar extends Screen {
    void begin() {
        MotionEvent e=MotionEvent.obtain(123L,154L,MotionEvent.ACTION_MOVE,8.25f,-2.5f,7);
        if(e.getX()==8.25f && e.getY()==-2.5f && e.getMetaState()==7 &&
            e.getPressure()==1 && e.getSize()==1 && e.getDownTime()==123 && e.getEventTime()==154) log("S");
        e.offsetLocation(.5f,-1);
        MotionEvent copy=MotionEvent.obtain(e);
        e.setLocation(0,5); e.setEdgeFlags(MotionEvent.EDGE_LEFT);
        e.setSource(InputDevice.SOURCE_STYLUS);
        if(e.getX()==0 && e.getY()==5 && e.getRawX()==8.25f && e.getRawY()==-2.5f &&
            e.isFromSource(InputDevice.SOURCE_STYLUS) && e.getEdgeFlags()==MotionEvent.EDGE_LEFT) log("L");
        if(copy.getX()==8.75f && copy.getY()==-3.5f && copy.getRawX(0)==8.25f &&
            copy.getRawY(0)==-2.5f && copy.getEdgeFlags()==0 && copy!=e) log("C");
        copy.recycle();
        // API 35 retains the last native sample until a pooled event is reused.
        if (copy.getAction()!=MotionEvent.ACTION_MOVE || copy.getX()!=8.75f) log("sample!");
        try { copy.recycle(); } catch(RuntimeException repeated) { log("R"); }
        MotionEvent full=MotionEvent.obtain(4294967297L,4294967333L,1,1.5f,2,.25f,.75f,3,.5f,.625f,12,17);
        if(full.getPressure()==.25f && full.getSize()==.75f && full.getMetaState()==3 &&
            full.getXPrecision()==.5f && full.getYPrecision()==.625f && full.getEdgeFlags()==17 &&
            full.getDeviceId()==12 && full.getDownTime()==4294967297L && full.getEventTime()==4294967333L) log("F");
        if(full.getDevice()==null && InputDevice.getDevice(12)==null && InputDevice.getDeviceIds().length==0) log("D");
    }
}
class Carriers extends Screen {
    void begin() {
        PointerProperties p=new PointerProperties();
        if(p.id==-1 && p.toolType==MotionEvent.TOOL_TYPE_UNKNOWN) log("P");
        p.copyFrom(props(19,MotionEvent.TOOL_TYPE_STYLUS));
        PointerProperties q=new PointerProperties(p);
        if(q.equals(p) && p.hashCode()==q.hashCode() && q.id==19 && q.toolType==MotionEvent.TOOL_TYPE_STYLUS) log("Q");
        q.clear(); if(q.id==-1 && q.toolType==0 && !q.equals(p)) log("C");
        PointerCoords a=coords(19.75f,-.25f);
        PointerCoords b=new PointerCoords(a);
        a.clear();
        if(a.x==0 && a.getAxisValue(MotionEvent.AXIS_GENERIC_16)==0 && b.x==19.75f && b.y==-.25f &&
            b.getAxisValue(MotionEvent.AXIS_VSCROLL)==-3.75f && b.getAxisValue(MotionEvent.AXIS_GENERIC_16)==.75f) log("A");
        a.copyFrom(b); b.setAxisValue(MotionEvent.AXIS_PRESSURE,1);
        if(a.pressure==.625f && b.pressure==1 && a.getAxisValue(MotionEvent.AXIS_ORIENTATION)==-.5f &&
            a.touchMajor==7 && a.toolMinor==3) log("B");
        try { a.setAxisValue(64,.5f); } catch(IllegalArgumentException bad) { log("X"); }
    }
}
class Contacts extends Screen {
    void begin() {
        PointerProperties[] p={props(3,MotionEvent.TOOL_TYPE_FINGER),props(7,MotionEvent.TOOL_TYPE_STYLUS)};
        PointerCoords[] c={coords(1,2),coords(9.5f,-2.25f)};
        int action=MotionEvent.ACTION_POINTER_DOWN | (1 << MotionEvent.ACTION_POINTER_INDEX_SHIFT);
        MotionEvent e=MotionEvent.obtain(5L,9L,action,2,p,c,5,3,.5f,.75f,23,4,InputDevice.SOURCE_TOUCHSCREEN,0,9,MotionEvent.CLASSIFICATION_DEEP_PRESS);
        p[1].id=4; c[1].clear();
        if(e.getAction()==action && e.getActionIndex()==1 && e.getActionMasked()==MotionEvent.ACTION_POINTER_DOWN
            && e.getPointerCount()==2 && e.getPointerId(1)==7 && e.findPointerIndex(3)==0 && e.findPointerIndex(7)==1 &&
            e.findPointerIndex(4)==-1 && e.getToolType(1)==MotionEvent.TOOL_TYPE_STYLUS) log("P");
        if(e.getX(0)==1 && e.getY(1)==-2.25f && e.getAxisValue(MotionEvent.AXIS_X,1)==9.5f &&
            e.getTouchMajor(1)==7 && e.getTouchMinor()==4 && e.getToolMajor()==9 && e.getToolMinor(1)==3 &&
            e.getOrientation(1)==-.5f && e.getPressure(1)==.625f && e.getSize(1)==.25f &&
            e.getAxisValue(MotionEvent.AXIS_VSCROLL,1)==-3.75f) log("A");
        if(e.getMetaState()==5 && e.getButtonState()==3 && e.getClassification()==MotionEvent.CLASSIFICATION_DEEP_PRESS &&
            e.getDeviceId()==23 && e.getFlags()==9 && e.getEdgeFlags()==4 && e.isButtonPressed(3) &&
            !e.isButtonPressed(0) && !e.isButtonPressed(5) && e.isFromSource(InputDevice.SOURCE_CLASS_POINTER)) log("M");
        MotionEvent other=MotionEvent.obtainNoHistory(e);
        other.offsetLocation(3,-1); other.setLocation(5,6); other.setAction(1); other.setSource(InputDevice.SOURCE_MOUSE);
        e.getPointerCoords(1,c[1]); e.getPointerProperties(1,p[1]);
        if(other.getX(1)==13.5f && other.getY(1)==1.75f && other.getRawX(1)==9.5f && other.getRawY(1)==-2.25f &&
            e.getX()==1 && e.getY()==2 && c[1].x==9.5f && p[1].id==7 && other.getActionIndex()==0 &&
            other.getPointerId(1)==7 && other.getAxisValue(MotionEvent.AXIS_GENERIC_16,1)==.75f) log("C");
        e.recycle(); other.recycle();
        MotionEvent one=MotionEvent.obtain(1L,2L,0,1,p,c,3,4,.25f,.75f,2,5,InputDevice.SOURCE_TOUCHSCREEN,11);
        if(one.getFlags()==11 && one.getClassification()==0 && one.getButtonState()==4 && one.getPointerId(0)==3 &&
            one.getXPrecision()==.25f && one.getYPrecision()==.75f && one.getSize()==.25f) log("O");
    }
}
@SuppressWarnings("deprecation")
class InvalidPointers extends Screen {
    void begin() {
        PointerProperties[] p={props(1,1),props(1,1)};
        PointerCoords[] c={coords(1,2),coords(3,4)};
        MotionEvent e=MotionEvent.obtain(1L,2L,0,2,new int[]{4,9},c,1,1,1,22,5,InputDevice.SOURCE_TOUCHSCREEN,7);
        if(e.getPointerId(0)==4 && e.getPointerId(1)==9 && e.getToolType(0)==0 && e.getFlags()==7 && e.getDeviceId()==22) log("L");
        try { e.getAxisValue(0,2); } catch(IllegalArgumentException bad) { log("I"); }
        try { e.getPointerProperties(-1,p[0]); } catch(IllegalArgumentException bad) { log("N"); }
        try { MotionEvent.obtain(0L,0L,0,2,p,c,0,0,1,1,0,0,0,0); } catch(IllegalArgumentException bad) { log("D"); }
        try { MotionEvent.obtain(0L,0L,0,17,p,c,0,0,1,1,0,0,0,0); } catch(IllegalArgumentException bad) { log("M"); }
        try { MotionEvent.obtain(0L,0L,0,1,p,new PointerCoords[0],0,0,1,1,0,0,0,0); } catch(IllegalArgumentException bad) { log("S"); }
    }
}
`

let image
function open(t,name) {
  image??=compileJava(source)
  const session=runtime(image,name)
  t.after(()=>session.guest.close())
  return session
}

test('live synthetic touch exposes InputEvent metadata and mutable copies without changing the source',sdkTest,t=>{
  const {guest,draw,controls}=open(t,'Contact')
  draw()
  const {x,y}=controls[0]
  for(const [action,dx,dy] of [[0,25,50],[2,-50,-15],[1,81,67]]) {
    guest.pointer(action,x+dx,y+dy)
    assert.deepEqual(draw(),[action+':'+dx+','+dy+'/'+(x+dx)+','+(y+dy)])
  }
})

for(const [name,expected,title] of [
  ['Scalar','SLCRFD','fractional raw and local coordinates, copy ownership and device isolation'],
  ['Carriers','PQCABX','public PointerCoords and PointerProperties fields, custom axes, copies and clearing'],
  ['Contacts','PAMCO','snapshotted SDK pointer arrays, pressure, metadata and relative multi-contact movement'],
  ['InvalidPointers','LINDMS','legacy IDs and catchable bounds and duplicate-ID errors'],
]) test(title,sdkTest,t=>assert.deepEqual(open(t,name).draw(),[expected]))
