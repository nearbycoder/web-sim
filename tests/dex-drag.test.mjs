import assert from 'node:assert/strict'
import test from 'node:test'
import {compileJava,phone,runtime,sdkTest} from './dex-helpers.mjs'

// Compile the actual public Android API with javac and D8. In particular,
// there's no public DragEvent constructor. The guest starts its own drag.
const source = `
import android.app.Activity;
import android.os.Bundle;
import android.content.ClipData;
import android.content.ClipDescription;
import android.view.DragEvent;
import android.view.MotionEvent;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

public class Probe extends Activity {
    TextView status;
    Button source, target, other;
    LinearLayout root;
    ClipData clip = ClipData.newPlainText("caption","local");
    Object token = new Object();
    View.DragShadowBuilder shadow;
    String trace = "";
    void note(String text) { trace += text; status.setText(trace); }
    Button button(String name) {
        Button b = new Button(this);
        b.setAllCaps(false);
        b.setText(name);
        b.setOnClickListener(v -> note("!"));
        root.addView(b,660,160);
        return b;
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(43,49,0,0);
        status = new TextView(this);
        status.setText("ready");
        root.addView(status,800,110);
        source = button("source");
        target = button("target");
        other = button("other");
        shadow = new View.DragShadowBuilder(source);
        setContentView(root);
        setup();
    }
    void setup() {
        source.setOnTouchListener((v,e) -> {
            if (e.getAction() == MotionEvent.ACTION_DOWN && !v.startDragAndDrop(clip,shadow,token,0)) note("?");
            if (e.getAction() == MotionEvent.ACTION_CANCEL) note("C");
            return false;
        });
        target.setOnDragListener(this::receive);
        other.setOnClickListener(v -> source.cancelDragAndDrop());
    }
    boolean receive(View view, DragEvent e) {
        int action = e.getAction();
        if (view != target || token != e.getLocalState()) note("state");
        if (action != DragEvent.ACTION_DROP && e.getClipData() != null) note("early");
        if (action == DragEvent.ACTION_DRAG_STARTED) {
            ClipDescription d = e.getClipDescription();
            if (!"caption".equals(d.getLabel()) || !d.hasMimeType("text/*") || d.hasMimeType("image/*")) note("mime");
        }
        if (action == DragEvent.ACTION_DRAG_LOCATION || action == DragEvent.ACTION_DROP) {
            if (e.getX() != 21f || e.getY() != 13f) note("xy");
        }
        if (action == DragEvent.ACTION_DROP && !"local".equals(e.getClipData().getItemAt(0).getText())) note("data");
        note(action == DragEvent.ACTION_DRAG_ENDED ? (e.getResult() ? "T" : "F") : "" + action);
        return true;
    }
}

class Decline extends Probe {
    void setup() {
        super.setup();
        other.setOnDragListener((v,e) -> { note("R"); return false; });
    }
    boolean receive(View view, DragEvent e) {
        super.receive(view,e);
        return e.getAction() != DragEvent.ACTION_DROP;
    }
}

class Hold extends Probe {
    void setup() {
        source.setOnTouchListener((v,e) -> {
            if (e.getAction() == MotionEvent.ACTION_CANCEL) note("C");
            return false;
        });
        source.setOnLongClickListener(v -> v.startDragAndDrop(clip,shadow,token,View.DRAG_FLAG_OPAQUE));
        source.setOnDragListener((v,e) -> { note("" + e.getAction()); return true; });
    }
}

class Detached extends Probe {
    void setup() {
        super.setup();
        other.setOnClickListener(v -> {
            root.removeAllViews();
            setContentView(status);
        });
    }
}

class Forward extends Probe {
    class Receiver extends View {
        int calls;
        Receiver() { super(Forward.this); }
        public boolean onDragEvent(DragEvent event) {
            calls++;
            return !super.onDragEvent(event);
        }
    }
    boolean receive(View view, DragEvent event) {
        if (event.getAction() == DragEvent.ACTION_DRAG_STARTED) {
            View leaf = new View(this);
            if (leaf.dispatchDragEvent(event) || leaf.onDragEvent(event)) note("base");
            Receiver r = new Receiver();
            r.setOnDragListener((v,e) -> { note(v == r && e == event ? "A" : "?"); return true; });
            if (!r.dispatchDragEvent(event) || r.calls != 0) note("consumed");
            r.setOnDragListener((v,e) -> { note("B"); return false; });
            if (!r.dispatchDragEvent(event) || r.calls != 1) note("fallback");
            r.setEnabled(false);
            if (!r.dispatchDragEvent(event) || r.calls != 2) note("disabled");
            r.setEnabled(true);
            r.setOnDragListener((v,e) -> { throw new IllegalStateException(); });
            try { r.dispatchDragEvent(event); note("thrown"); }
            catch (IllegalStateException expected) { note("E"); }
            r.setOnDragListener(null);
            if (!r.dispatchDragEvent(event) || r.calls != 3) note("removed");
            try { r.dispatchDragEvent(null); note("null"); }
            catch (NullPointerException expected) { note("N"); }
        }
        return super.receive(view,event);
    }
}

class Payload extends Probe {
    void setup() {
        ClipData rich = ClipData.newHtmlText("title","fallback","<b>word</b>");
        ClipDescription desc = new ClipDescription(rich.getDescription());
        String[] types = desc.filterMimeTypes("text/*");
        if (desc.getMimeTypeCount() != 2 || types.length != 2 || !"text/html".equals(types[0])
            || !"text/plain".equals(desc.getMimeType(1)) || desc.filterMimeTypes("audio/*") != null
            || !ClipDescription.compareMimeTypes("text/plain","*/*")
            || !ClipDescription.compareMimeTypes("text/plain","text/plain")
            || ClipDescription.compareMimeTypes("text/plain","text/html")) note("types");
        ClipData copy = new ClipData(rich);
        copy.addItem(new ClipData.Item("added"));
        if (rich.getItemCount() != 1 || copy.getItemCount() != 2
            || !"<b>word</b>".equals(copy.getItemAt(0).getHtmlText())
            || !"fallback".equals(copy.getItemAt(0).coerceToText(this))
            || !"added".equals(copy.getItemAt(1).getText())) note("items");
        try { copy.getItemAt(2); note("bounds"); }
        catch (IndexOutOfBoundsException expected) { note("B"); }
        if (new View.DragShadowBuilder().getView() != null || shadow.getView() != source) note("shadow");
        note("ok");
    }
}

@SuppressWarnings("deprecation")
class Programmatic extends Probe {
    void setup() {
        target.setOnDragListener(this::receive);
        source.setOnClickListener(v -> {
            if (new View(this).startDragAndDrop(clip,shadow,token,0)) note("detached");
            if (v.startDragAndDrop(clip,shadow,token,View.DRAG_FLAG_GLOBAL)) note("global");
            if (!v.startDrag(clip,shadow,token,0)) note("start");
            if (v.startDragAndDrop(clip,shadow,token,0)) note("double");
            v.updateDragShadow(new View.DragShadowBuilder(v));
        });
    }
}

class Series extends Probe {
    int moves;
    boolean receive(View view, DragEvent e) {
        if (e.getAction() == DragEvent.ACTION_DRAG_LOCATION) {
            moves++;
            return true;
        }
        if (e.getAction() == DragEvent.ACTION_DROP) note("" + moves);
        return super.receive(view,e);
    }
}

class Virtual extends Probe {
    class DropZone extends Button {
        DropZone() { super(Virtual.this); }
        public boolean dispatchDragEvent(DragEvent e) {
            note("D");
            return super.dispatchDragEvent(e);
        }
        public boolean onDragEvent(DragEvent e) {
            note("" + e.getAction());
            return true;
        }
    }
    void setup() {
        super.setup();
        target.setOnDragListener(null);
        other.setOnDragListener((v,e) -> { note("hidden"); return true; });
        other.setVisibility(View.INVISIBLE);
        Button zone = new DropZone();
        zone.setText("drop");
        zone.setOnClickListener(v -> note("!"));
        zone.setOnDragListener((v,e) -> { note("L"); return false; });
        root.addView(zone,660,160);
    }
}

class Recreate extends Probe {
    static int ends;
    void setup() {
        super.setup();
        if (ends != 0) note("new" + ends);
    }
    boolean receive(View v, DragEvent e) {
        if (e.getAction() == DragEvent.ACTION_DRAG_ENDED && !e.getResult()) ends++;
        return super.receive(v,e);
    }
}

class Restart extends Probe {
    boolean receive(View v, DragEvent e) {
        if (e.getAction() == DragEvent.ACTION_DRAG_ENDED) {
            source.cancelDragAndDrop();
            if (source.startDragAndDrop(clip,shadow,token,0)) note("recaptured");
        }
        return super.receive(v,e);
    }
}

class RemoveDuringMove extends Probe {
    boolean receive(View v, DragEvent e) {
        if (e.getAction() == DragEvent.ACTION_DRAG_LOCATION) root.removeAllViews();
        if (e.getAction() == DragEvent.ACTION_DRAG_ENDED) setContentView(status);
        return super.receive(v,e);
    }
}
`

let dex
function start(t,name='Probe') {
  let time = 1000
  t.mock.method(performance,'now',()=>time)
  const app = runtime(dex ??= compileJava(source),name)
  t.after(()=>app.guest.destroy())
  app.draw()
  function send(action,index=0,ms=0) {
    time += ms
    const {x,y} = app.controls[index]
    return app.guest.pointer(action,x+21,y+13)
  }
  return {...app, send, status:()=>app.draw()[0]}
}

test('a guest drag cancels the original press and carries the local payload only on drop',sdkTest,t=>{
  const {send,status} = start(t)
  assert.equal(send(0),true)
  assert.equal(status(),'1C')
  assert.equal(send(2,1),true)
  assert.equal(status(),'1C52')
  send(2,0)
  send(2,1)
  assert.equal(status(),'1C52652')
  send(1,1)
  assert.equal(status(),'1C526523T')
  assert.equal(send(1,0),false)
})

test('a rejected start gets no further events and an unconsumed drop ends with false',sdkTest,t=>{
  const {send,status} = start(t,'Decline')
  send(0)
  send(2,2)
  assert.equal(status(),'1RC')
  send(1,1)
  assert.equal(status(),'1RC53F')
})

test('a long press that matures on UP may drag and drop without clicking',sdkTest,t=>{
  const {send,status} = start(t,'Hold')
  send(0)
  assert.equal(status(),'ready')
  send(1,0,501)
  assert.equal(status(),'1C534')
})

test('direct dispatch honors enabled listeners, fallback, replacement, removal and exceptions',sdkTest,t=>{
  const {send,status} = start(t,'Forward')
  send(0)
  send(1,1)
  assert.equal(status(),'ABEN1C53T')
})

test('clip descriptions, HTML alternatives, filtered MIME types and item lists stay in the guest',sdkTest,t=>{
  assert.equal(start(t,'Payload').status(),'Bok')
})

test('legacy startDrag owns one local drag and cannot start detached or global drags',sdkTest,t=>{
  const {guest,controls,send,status} = start(t,'Programmatic')
  guest.activate(controls[0].id)
  assert.equal(status(),'1')
  send(2,1)
  send(1,1)
  assert.equal(status(),'1523T')
})

test('the active recipient set, listener and payload survive repeated guest collections',sdkTest,t=>{
  const {send,status} = start(t,'Series')
  send(0)
  for (let i=0;i<1200;i++) send(2,1)
  send(1,1)
  assert.equal(status(),'1C512003T')
})

test('a visible guest override delegates through its listener to onDragEvent',sdkTest,t=>{
  const {send,status,controls} = start(t,'Virtual')
  send(0)
  const zone = controls.length-1
  send(2,zone)
  send(1,zone)
  assert.equal(status(),'DL1CDL5DL2DL3DL4')
})

test('a recreated activity receives no stale motion or duplicate drag completion',sdkTest,t=>{
  const {send,status,guest} = start(t,'Recreate')
  send(0)
  send(2,1)
  assert.equal(guest.configure(phone,true),true)
  assert.equal(status(),'new1')
  assert.equal(send(1,1),false)
  send(0)
  send(1,1)
  assert.equal(status(),'new11C53T')
})

test('a cancellation callback cannot reacquire the pointer during pause',sdkTest,t=>{
  const {send,status,guest} = start(t,'Restart')
  send(0)
  guest.suspend(true)
  guest.suspend(false)
  assert.equal(send(1,1),false)
  assert.equal(status(),'1CF')
  send(0)
  send(3)
  assert.equal(status(),'1CF1CF')
})

test('a recipient can remove the view tree inside a location callback without reentry',sdkTest,t=>{
  const {send,status,guest} = start(t,'RemoveDuringMove')
  send(0)
  send(2,1)
  assert.equal(status(),'1C52F')
  assert.equal(guest.pointer(1,50,100),false)
})

for (const cause of ['ACTION_CANCEL','cancelDragAndDrop','pause','detach']) {
  test('a local drag ends exactly once on '+cause,sdkTest,t=>{
    const {send,status,guest,controls} = start(t,cause==='detach'?'Detached':'Probe')
    send(0)
    send(2,1)
    const {x,y} = controls[1]
    if (cause==='ACTION_CANCEL') send(3,1)
    else if (cause==='pause') { guest.suspend(true); guest.suspend(false) }
    else guest.activate(controls[2].id)
    assert.equal(status(),'1C52F')
    assert.equal(guest.pointer(1,x+21,y+13),false)
    assert.equal(status(),'1C52F')
  })
}
