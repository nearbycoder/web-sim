import assert from 'node:assert/strict'
import test from 'node:test'
import { openDex } from '../runtime/android/dex.mjs'
import { compileJava, phone, runtime, sdkTest } from './dex-helpers.mjs'

// A stock SDK 35 activity can draw individual direct children inside a
// suspended dispatchDraw. Each call must restore the caller's Canvas and
// resume the correct bytecode frame before selecting the next subtree.
const source = `
import android.app.Activity;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.os.Bundle;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.TextView;

abstract class Screen extends Activity {
    Paint ink = new Paint();
    String log = "";
    void note(Canvas canvas,String value) {
        log += value + "/";
        canvas.drawText(value,0,0,ink);
    }
    class Tile extends View {
        final String name;
        Tile(String value) { super(Screen.this); name = value; }
        protected void onDraw(Canvas canvas) {
            note(canvas,name);
            canvas.save();
            canvas.translate(200,300);
            canvas.clipRect(0,0,1,1);
        }
    }
    abstract class Group extends FrameLayout {
        Group() { super(Screen.this); }
        void show(Canvas canvas, View child) {
            int depth = canvas.getSaveCount();
            boolean animation = drawChild(canvas,child,getDrawingTime());
            if (animation || canvas.getSaveCount()!=depth || canvas.getWidth()!=getWidth()) note(canvas,"state");
        }
        void all(Canvas canvas) { super.dispatchDraw(canvas); }
    }
}

class Selected extends Screen {
    class Nested extends Group {
        protected void dispatchDraw(Canvas c) {
            note(c,"nest");
            show(c,getChildAt(1));
            show(c,getChildAt(0));
            note(c,"close");
        }
    }
    class Root extends Group {
        protected void dispatchDraw(Canvas c) {
            log = "";
            note(c,"start");
            int depth = c.save();
            c.translate(17,23);
            show(c,getChildAt(2));
            note(c,"after");
            show(c,getChildAt(0));
            show(c,getChildAt(2));
            c.restoreToCount(depth);
            note(c,"done");
            c.drawText(log,0,0,ink);
        }
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Root group = new Root();
        group.addView(new Tile("first"),120,100);
        group.addView(new Tile("skip"),120,100);
        Nested nested = new Nested();
        nested.addView(new Tile("a"),50,50);
        nested.addView(new Tile("b"),50,50);
        nested.addView(new Tile("skip"),50,50);
        group.addView(nested,120,100);
        setContentView(group);
    }
}

class Mixed extends Screen {
    class Root extends Group {
        protected void dispatchDraw(Canvas c) {
            note(c,"single");
            show(c,getChildAt(1));
            note(c,"all");
            all(c);
            note(c,"single");
            show(c,getChildAt(0));
            note(c,"finish");
        }
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Root group = new Root();
        TextView stock = new TextView(this);
        stock.setText("label");
        group.addView(stock,350,140);
        FrameLayout plain = new FrameLayout(this);
        plain.addView(new Tile("tile"),90,90);
        group.addView(plain,120,120);
        Tile hidden = new Tile("hidden"); hidden.setVisibility(View.INVISIBLE);
        group.addView(hidden,120,120);
        setContentView(group);
    }
}

class Recovery extends Screen {
    int attempt;
    class Failing extends View {
        Failing() { super(Recovery.this); }
        protected void onDraw(Canvas c) {
            c.save(); c.scale(2,3);
            if (++attempt==1) throw new IllegalArgumentException("recover");
            note(c,"retry");
        }
    }
    class Root extends Group {
        protected void dispatchDraw(Canvas c) {
            attempt=0;
            try { show(c,getChildAt(0)); }
            catch (IllegalArgumentException failure) { note(c,failure.getMessage()); }
            show(c,getChildAt(1));
            show(c,getChildAt(0));
            note(c,"finish");
        }
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Root group = new Root();
        FrameLayout plain = new FrameLayout(this);
        plain.addView(new Failing(),80,90);
        plain.addView(new Tile("end"),70,90);
        group.addView(plain,120,120);
        group.addView(new Tile("sibling"),120,120);
        setContentView(group);
    }
}

class Timing extends Screen {
    View detached;
    long stamp;
    class Clock extends View {
        Clock() { super(Timing.this); }
        protected void onDraw(Canvas canvas) {
            note(canvas,"child:"+getDrawingTime());
            if (getDrawingTime()!=stamp || detached.getDrawingTime()!=0) note(canvas,"wrong");
        }
    }
    class Root extends Group {
        protected void dispatchDraw(Canvas c) {
            stamp=getDrawingTime();
            note(c,"parent:"+stamp);
            show(c,getChildAt(0));
            note(c,"resume:"+getDrawingTime());
        }
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        detached = new View(this);
        Root group = new Root();
        group.addView(new Clock(),120,120);
        setContentView(group);
    }
}

class Rates extends Activity {
    String failures = "";
    void verify(View view, float expected) {
        if (Float.floatToIntBits(view.getRequestedFrameRate())!=Float.floatToIntBits(expected)) failures+="bad/";
    }
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        FrameLayout root = new FrameLayout(this);
        TextView a = new TextView(this), b = new TextView(this);
        verify(a,View.REQUESTED_FRAME_RATE_CATEGORY_DEFAULT);
        a.setRequestedFrameRate(120);
        verify(a,120); verify(b,Float.NaN);
        root.addView(a,500,150); root.addView(b,200,120);
        setContentView(root);
        float[] rates = {View.REQUESTED_FRAME_RATE_CATEGORY_HIGH,View.REQUESTED_FRAME_RATE_CATEGORY_NORMAL,
            View.REQUESTED_FRAME_RATE_CATEGORY_LOW,View.REQUESTED_FRAME_RATE_CATEGORY_NO_PREFERENCE,
            View.REQUESTED_FRAME_RATE_CATEGORY_DEFAULT,59.94f};
        for (float rate : rates) {
            b.setRequestedFrameRate(rate);
            verify(b,rate); verify(a,120); verify(root,Float.NaN);
        }
        root.removeAllViews();
        verify(a,120); verify(b,59.94f);
        root.addView(a,500,150); root.addView(b,200,120);
        verify(b,59.94f); verify(a,120);
        a.setText(failures+"ok");
        a.setOnClickListener(v->{
            verify(b,59.94f); verify(a,120);
            a.setRequestedFrameRate(View.REQUESTED_FRAME_RATE_CATEGORY_DEFAULT);
            verify(a,Float.NaN); verify(b,59.94f);
            a.setText(failures+"reset");
        });
    }
}
`

let image
function dex() { return image ??= compileJava(source,26) }
function open(t,activity) {
  const labels=[], commands=[]
  let now=1234.9
  t.mock.method(performance,'now',()=>now)
  const guest=openDex(dex(),{android:{activity,target:35},bundle:'example.selective',title:'Drawing'},{
    measure:(value,size)=>value.length*size/2,box(){},control(){},label(value){labels.push(value)},
    operation(code,w,f,label) {
      commands.push(code)
      if (code===12) {
        labels.push(label)
        // Force the host clock to advance during an in-progress traversal.
        if (activity==='Timing') now+=7
      }
    },
  })
  t.after(()=>guest.destroy())
  guest.configure(phone,false)
  function draw(){
    labels.length=commands.length=0
    guest.render()
    const enters=commands.filter(code=>code===16).length
    assert.equal(commands.filter(code=>code===17).length,enters)
    assert.equal(commands.filter(code=>code===0).length,commands.filter(code=>code===3).length)
    return [...labels]
  }
  return {draw}
}

test('drawChild selects only the requested subtree, including nested and repeated draws',sdkTest,t=>{
  const {draw}=open(t,'Selected')
  const labels=['start','nest','b','a','close','after','first','nest','b','a','close','done']
  const expected=[...labels,labels.join('/')+'/']
  assert.deepEqual(draw(),expected)
  assert.deepEqual(draw(),expected)
})

test('explicit drawChild passes and the default dispatch pass resume in bytecode order',sdkTest,t=>{
  const {draw}=open(t,'Mixed')
  assert.deepEqual(draw(),['single','tile','all','label','tile','single','label','finish'])
})

test('a guest exception unwinds the selected subtree before a sibling and retry',sdkTest,t=>{
  const {draw}=open(t,'Recovery')
  const expected=['recover','sibling','retry','end','finish']
  assert.deepEqual(draw(),expected)
  assert.deepEqual(draw(),expected)
})

test('getDrawingTime shares one monotonic millisecond timestamp across a whole frame',sdkTest,t=>{
  const {draw}=open(t,'Timing')
  assert.deepEqual(draw(),['parent:1234','child:1234','resume:1234'])
  assert.deepEqual(draw(),['parent:1255','child:1255','resume:1255'])
})

test('SDK frame-rate requests are independent per view and do not force a display loop',sdkTest,t=>{
  const {guest,draw,click}=runtime(dex(),'Rates')
  t.after(()=>guest.destroy())
  assert.deepEqual(draw(),['ok'])
  assert.equal(guest.frameDelay(),0)
  assert.deepEqual(click(),['reset'])
  assert.equal(guest.frameDelay(),0)
})
