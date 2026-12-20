import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, runtime, sdkTest } from './dex-helpers.mjs'

const source = `
import android.app.Activity;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.widget.Button;
import java.util.concurrent.locks.LockSupport;

abstract class Window extends Activity {
    Button label;
    Handler ui = new Handler(Looper.getMainLooper());
    public void onCreate(Bundle state) {
        super.onCreate(state);
        label = new Button(this) {
            protected void onAttachedToWindow() {
                super.onAttachedToWindow();
                attached();
            }
        };
        label.setAllCaps(false);
        setContentView(label);
    }
    abstract void attached();
}
class ComposeWork extends Window {
    void attached() {
        int i = 0;
        while (i < 3000000) i++;
        label.setText("done/" + i);
    }
}
class EndlessWork extends Window {
    void attached() { while (true) {} }
}
class ExcessCopies extends Window {
    void attached() {
        int[] data = new int[4096];
        for (int i = 0; i < 6000; i++) System.arraycopy(data,0,data,0,data.length);
    }
}
class FullQueue extends Window {
    void attached() {
        for (int i = 0; i < 129; i++) ui.post(() -> {});
    }
}
class Rotate extends Window implements Runnable {
    int calls;
    int limit() { return 255; }
    void attached() {
        ui.post(this);
        label.setOnClickListener(v -> { calls = 0; ui.post(this); });
    }
    public void run() {
        if (++calls < limit()) ui.post(this);
        else label.setText("batch/" + calls);
    }
}
class BeyondLimit extends Rotate {
    int limit() { return 256; }
}
class Order extends Window implements Runnable {
    int calls;
    String trace = "";
    Runnable removed = () -> { trace += "!"; };
    void attached() { ui.post(this); }
    public void run() {
        if (++calls == 63 || calls == 121) {
            Thread main = Thread.currentThread();
            ui.post(() -> { trace += "A"; ui.removeCallbacks(removed); });
            ui.post(removed);
            ui.post(() -> trace += "B");
            new Thread(() -> {
                trace += "W";
                ui.postAtFrontOfQueue(() -> trace += "F");
                LockSupport.unpark(main);
            }).start();
            LockSupport.park();
            trace += "M";
        }
        if (calls < 192) ui.post(this);
        else label.setText(trace);
    }
}
`

let dex
function launch(t,activity) {
  dex ??= compileJava(source)
  const app = runtime(dex,activity)
  t.after(() => app.guest.close())
  return app
}

test('first window attachment allows finite work and still terminates loops and excessive copying', sdkTest, t => {
  assert.deepEqual(launch(t,'ComposeWork').draw(),['done/3000000'])
  assert.throws(() => launch(t,'EndlessWork'),/DEX instruction limit exceeded/)
  assert.throws(() => launch(t,'ExcessCopies'),/DEX work limit exceeded/)
})

test('window attachment reuses completed slots while retaining the pending and total limits', sdkTest, t => {
  const {draw,click} = launch(t,'Rotate')
  assert.deepEqual(draw(),['batch/255'])
  assert.throws(() => click(),/Android callback limit exceeded/)
  assert.throws(() => launch(t,'FullQueue'),/Android callback limit exceeded/)
  assert.throws(() => launch(t,'BeyondLimit'),/Android callback limit exceeded/)
})

test('reclaiming completed slots preserves front posts, FIFO callbacks, cancellation and a synchronous wake', sdkTest, t => {
  assert.deepEqual(launch(t,'Order').draw(),['WMFABWMFAB'])
})
