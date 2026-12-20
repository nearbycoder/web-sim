import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, phone, runtime, sdkTest } from './dex-helpers.mjs'

const source = `
import android.app.Activity;
import android.app.Dialog;
import android.graphics.PixelFormat;
import android.os.Bundle;
import android.view.*;
import android.view.WindowManager.LayoutParams;
import android.widget.*;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;

class PanelInput extends Activity {
    TextView status;
    Panel panel;
    LayoutParams params;
    class Panel extends FrameLayout {
        Panel() { super(PanelInput.this); }
        public boolean onTouchEvent(MotionEvent e) {
            int action=e.getActionMasked();
            int x=(int)e.getX();
            status.setText(status.getText().toString()+" "+action+":"+x+":"+(int)e.getY());
            if (action==MotionEvent.ACTION_UP && x<0) getWindowManager().removeView(this);
            return true;
        }
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        status=new TextView(this);
        status.setText("ready");
        status.setOnClickListener(v->status.setText("activity click"));
        setContentView(status);
        panel=new Panel();
        params=new LayoutParams(200,120,LayoutParams.TYPE_APPLICATION_PANEL,0,PixelFormat.TRANSLUCENT);
        params.gravity=Gravity.CENTER;
        getWindowManager().addView(panel,params);
    }
    public void onBackPressed() { status.setText("activity back"); }
}
class PanelBack extends PanelInput {
    class Observer implements OnBackInvokedCallback {
        final String id;
        Observer(String id) { this.id=id; }
        public void onBackInvoked() {
            status.setText(status.getText().toString()+" "+id);
            panel.findOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(this);
        }
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        panel.post(this::install);
    }
    void install() {
        View child=new View(this);
        panel.addView(child,50,50);
        OnBackInvokedDispatcher dispatch=panel.findOnBackInvokedDispatcher();
        if (dispatch==null || dispatch!=child.findOnBackInvokedDispatcher() ||
                dispatch==getOnBackInvokedDispatcher()) {
            status.setText(dispatch==null?"not attached":dispatch==getOnBackInvokedDispatcher()?"activity dispatcher":"different child dispatcher");
            return;
        }
        Observer first=new Observer("first");
        Observer gone=new Observer("gone");
        dispatch.registerOnBackInvokedCallback(0,first);
        dispatch.registerOnBackInvokedCallback(10,new Observer("top"));
        dispatch.registerOnBackInvokedCallback(0,new Observer("second"));
        dispatch.registerOnBackInvokedCallback(0,first);
        dispatch.registerOnBackInvokedCallback(100,gone);
        dispatch.unregisterOnBackInvokedCallback(gone);
    }
}
class PassKeys extends PanelBack {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        params.flags=LayoutParams.FLAG_NOT_FOCUSABLE;
        getWindowManager().updateViewLayout(panel,params);
    }
}
class Reattach extends PanelBack {
    void install() {
        super.install();
        getWindowManager().removeViewImmediate(panel);
        getWindowManager().addView(panel,params);
    }
}
class DialogBack extends PanelBack {
    void install() {
        super.install();
        Dialog sheet=new Dialog(this);
        View child=new View(this);
        sheet.setContentView(child);
        OnBackInvokedDispatcher dispatch=sheet.getOnBackInvokedDispatcher();
        dispatch.registerOnBackInvokedCallback(0,()->{
            status.setText(status.getText().toString()+" dismissed");
            sheet.dismiss();
        });
        sheet.show();
        if (dispatch!=child.findOnBackInvokedDispatcher() ||
                dispatch==getOnBackInvokedDispatcher() ||
                dispatch==panel.findOnBackInvokedDispatcher()) {
            status.setText("wrong window");
            return;
        }
        child.findOnBackInvokedDispatcher().registerOnBackInvokedCallback(10,new OnBackInvokedCallback() {
            public void onBackInvoked() {
                status.setText(status.getText().toString()+" collapsed");
                sheet.getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(this);
            }
        });
        Dialog tooltip=new Dialog(this);
        tooltip.setContentView(new View(this));
        tooltip.getWindow().addFlags(LayoutParams.FLAG_NOT_FOCUSABLE);
        tooltip.getOnBackInvokedDispatcher().registerOnBackInvokedCallback(100,()->status.setText("wrong focus"));
        tooltip.show();
    }
}
class PassTouch extends PanelInput {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        params.flags=LayoutParams.FLAG_NOT_TOUCH_MODAL;
        getWindowManager().updateViewLayout(panel,params);
    }
}
`
let dex
function start(t,activity) {
  const {guest,draw}=runtime(dex??=compileJava(source,33),activity)
  t.after(()=>guest.close())
  assert.deepEqual(draw(),['ready'])
  const left=(phone.px-200)>>1
  const top=Math.round(phone.top*phone.py/phone.height)
  const bottom=Math.round(phone.bottom*phone.py/phone.height)
  const y=top+((phone.py-top-bottom-120)>>1)+60
  return {
    tap(x) {
      for(const phase of [0,1]) guest.pointer(phase,left+x,y)
      return draw()[0]
    },
    back() { guest.back(); return draw()[0] },
  }
}

test('a modal panel receives an outside motion stream in its own coordinates',sdkTest,t=>{
  const {tap}=start(t,'PanelInput')
  assert.equal(tap(-15),'ready 0:-15:60 1:-15:60')
  assert.equal(tap(-15),'activity click')
})
test('a nonmodal panel only receives taps inside its bounds',sdkTest,t=>{
  const {tap}=start(t,'PassTouch')
  assert.equal(tap(20),'ready 0:20:60 1:20:60')
  assert.equal(tap(-15),'activity click')
})
test('panel Back dispatch honors priorities, replacement, removal and fallback',sdkTest,t=>{
  const {back}=start(t,'PanelBack')
  assert.equal(back(),'ready top')
  assert.equal(back(),'ready top first')
  assert.equal(back(),'ready top first second')
  assert.equal(back(),'activity back')
})
test('Back uses the focused dialog dispatcher until its own callback dismisses it',sdkTest,t=>{
  const {back}=start(t,'DialogBack')
  assert.equal(back(),'ready collapsed')
  assert.equal(back(),'ready collapsed dismissed')
  assert.equal(back(),'ready collapsed dismissed top')
})
for(const screen of ['PassKeys','Reattach'])test(screen+' cannot consume Back using an inactive panel callback',sdkTest,t=>{
  const {back}=start(t,screen)
  assert.equal(back(),'activity back')
})
