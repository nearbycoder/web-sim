import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, runtime, sdkTest } from './dex-helpers.mjs'

const source = `
import android.app.Activity;
import android.os.Bundle;
import android.view.MotionEvent;
import android.view.View;
import android.widget.Button;

class Release extends Activity implements View.OnTouchListener {
    Button button;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        button = new Button(this);
        button.setText("ready");
        button.setAllCaps(false);
        button.setOnClickListener(v -> {});
        button.setOnTouchListener(this);
        setContentView(button);
    }
    int phase() { return MotionEvent.ACTION_UP; }
    int count() { return 2400000; }
    void work() {
        int limit = count(), i = 0;
        while (i < limit) i++;
        button.setText("done/" + i);
    }
    public boolean onTouch(View v, MotionEvent event) {
        if (event.getActionMasked() == phase()) work();
        return true;
    }
}
class Press extends Release {
    int phase() { return MotionEvent.ACTION_DOWN; }
    int count() { return 4500000; }
}
class Drag extends Release {
    int phase() { return MotionEvent.ACTION_MOVE; }
    int count() { return 1500000; }
}
class CustomDrag extends Drag {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        button = new Button(this) {
            public boolean onTouchEvent(MotionEvent event) {
                return CustomDrag.this.onTouch(this,event);
            }
        };
        button.setText("ready");
        button.setAllCaps(false);
        button.setOnClickListener(v -> {});
        setContentView(button);
    }
}
class EndlessDrag extends CustomDrag {
    int count() { return 2400000; }
}
class EndlessRelease extends Release {
    void work() { while (true) {} }
}
class CopyRelease extends Release {
    void work() {
        int[] data = new int[4096];
        for (int i=0; i<9500; i++) System.arraycopy(data,0,data,0,data.length);
    }
}
`

let dex
function open(t, name) {
  const app = runtime(dex ??= compileJava(source),name)
  t.after(() => app.guest.close())
  assert.deepEqual(app.draw(), ['ready'])
  const {x,y,w,h} = app.controls[0]
  return {send: action => app.guest.pointer(action,x+w/2,y+h/2), draw:app.draw}
}

test('a large finite release callback can replace a screen within its own instruction limit', sdkTest, t => {
  const {send,draw} = open(t,'Release')
  send(0)
  send(1)
  assert.deepEqual(draw(),['done/2400000'])
})
test('a custom MOVE handler can synchronously place a new row and finish the gesture',sdkTest,t=>{
  const {send,draw} = open(t,'CustomDrag')
  send(0)
  send(2)
  send(1)
  assert.deepEqual(draw(),['done/1500000'])
})
for (const [name, phase, error] of [
  ['Press',0,/DEX instruction limit exceeded/],
  ['Drag',2,/DEX instruction limit exceeded/],
  ['EndlessDrag',2,/DEX instruction limit exceeded/],
  ['EndlessRelease',1,/DEX instruction limit exceeded/],
  ['CopyRelease',1,/DEX work limit exceeded/],
]) test(name + ' retains a bounded input callback', sdkTest, t => {
  const {send} = open(t,name)
  if (phase !== 0) send(0)
  assert.throws(() => send(phase),error)
})
