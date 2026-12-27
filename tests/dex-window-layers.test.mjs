import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { unzipSync, zipSync } from 'fflate'
import { primaryDex, refreshResources } from '../runtime/android/package.mjs'
import { primary } from './apk-fixture.mjs'
import { compileJava, phone, runtime, sdkTest } from './dex-helpers.mjs'

const sdk=process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || resolve('.work/android-sdk')
const aapt=join(sdk,'build-tools/35.0.0/aapt2')
const jar=join(sdk,'platforms/android-35/android.jar')
const withResources={skip:sdkTest.skip || (!existsSync(aapt) && 'Requires aapt2')}
const base = `
import android.app.*;
import android.content.DialogInterface;
import android.os.Bundle;
import android.graphics.PixelFormat;
import android.view.*;
import android.view.WindowManager.LayoutParams;
import android.widget.*;
class Layers extends Activity {
    // Back drives each fixture's next step. A dialog receives the key
    // first on Android, so these pass it on to their Activity.
    class Front extends Dialog {
        Front(android.content.Context c) { super(c); }
        Front(android.content.Context c, int style) { super(c,style); }
        public void onBackPressed() { Layers.this.onBackPressed(); }
    }
    Dialog sheet, alert;
    int step;
    View panel(int color) {
        View v = new View(this);
        v.setBackgroundColor(color);
        return v;
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(panel(0xff101010));
        setup();
    }
    void setup() {
        sheet = new Front(this);
        sheet.getWindow().setDimAmount(.25f);
        sheet.setContentView(panel(0xff112233),new FrameLayout.LayoutParams(600,400));
        sheet.show();
        alert = new Front(this);
        alert.setContentView(panel(0xff445566));
        alert.getWindow().setLayout(200,120);
        alert.show();
    }
    public void onBackPressed() {
        Window w = alert.getWindow();
        switch (step++) {
        case 0: w.clearFlags(LayoutParams.FLAG_DIM_BEHIND); break;
        case 1: w.addFlags(LayoutParams.FLAG_DIM_BEHIND); w.setDimAmount(.5f); break;
        case 2:
            LayoutParams a = w.getAttributes();
            a.gravity = Gravity.BOTTOM|Gravity.RIGHT;
            a.x = 11; a.y = 17; a.dimAmount = .125f;
            w.setAttributes(a);
            break;
        case 3: w.setDimAmount(0f); break;
        case 4: alert.dismiss(); break;
        case 5: sheet.dismiss(); break;
        }
    }
}
class Panel extends Layers {
    View overlay;
    LayoutParams p;
    void setup() {
        overlay=panel(0xff445566);
        p=new LayoutParams(180,130,17,9,LayoutParams.TYPE_APPLICATION_PANEL,
            LayoutParams.FLAG_DIM_BEHIND,PixelFormat.TRANSLUCENT);
        p.gravity=Gravity.TOP|Gravity.RIGHT;
        p.dimAmount=.5f;
        getWindowManager().addView(overlay,p);
    }
    public void onBackPressed() {
        if (step++ == 0) {
            p.x=-30; p.y=27;
            p.width=240; p.height=144;
            p.gravity=Gravity.CENTER;
            p.flags &= ~LayoutParams.FLAG_DIM_BEHIND;
            getWindowManager().updateViewLayout(overlay,p);
        } else getWindowManager().removeViewImmediate(overlay);
    }
}
class Immediate extends Layers {
    TextView status;
    View overlay;
    void record(String text){ status.setText(status.getText().toString()+text); }
    void setup(){
        status=new TextView(this);
        setContentView(status);
        overlay=new View(this){
            protected void onDetachedFromWindow(){
                super.onDetachedFromWindow();
                record("detach|");
                if (fail()) throw new IllegalStateException("detach");
            }
        };
        LayoutParams p=new LayoutParams(180,130,LayoutParams.TYPE_APPLICATION_PANEL,0,PixelFormat.TRANSLUCENT);
        getWindowManager().addView(overlay,p);
    }
    boolean fail(){return false;}
    public void onBackPressed(){
        status.setText("before|");
        try{
            getWindowManager().removeViewImmediate(overlay);
            record("return");
        }catch(IllegalStateException expected){record("caught");}
    }
}
class ImmediateFailure extends Immediate {
    boolean fail(){return true;}
}
class Copied extends Layers {
    void setup() {
        alert = new Front(this);
        alert.setContentView(panel(0xff445566));
        Window w = alert.getWindow();
        w.setLayout(180,130);
        w.setDimAmount(.5f);
        w.getAttributes().setTitle("dialog");
        alert.show();
        LayoutParams original=w.getAttributes();
        LayoutParams copy=new LayoutParams();
        copy.copyFrom(original);
        if (copy.copyFrom(original)!=0 || copy.token!=original.token || !"dialog".equals(copy.getTitle()))
            throw new AssertionError("copy changed or lost values");
        copy.gravity=Gravity.BOTTOM|Gravity.LEFT;
        copy.x=17; copy.y=9; copy.dimAmount=.25f;
        LayoutParams other=new LayoutParams();
        other.copyFrom(original);
        if (other.copyFrom(copy)!=(1|32)) throw new AssertionError("layout and dim bits");
        w.setAttributes(copy);
        if (original!=w.getAttributes()) throw new AssertionError("changed identity");
        copy.x=0; copy.dimAmount=0; copy.flags=0;
    }
}
class Modal extends Layers implements View.OnClickListener, DialogInterface.OnCancelListener,
        DialogInterface.OnDismissListener {
    TextView status;
    public void onClick(View v) { status.setText("clicked"); }
    public void onCancel(DialogInterface d) { status.setText("cancel"); }
    public void onDismiss(DialogInterface d) { status.setText(status.getText().toString()+" then dismiss"); }
    void setup() {
        status=new TextView(this);
        status.setText("blocked");
        status.setOnClickListener(this);
        sheet=new Front(this);
        sheet.setContentView(status,new FrameLayout.LayoutParams(600,400));
        sheet.show();
        alert=new Front(this);
        alert.setOnCancelListener(this);
        alert.setOnDismissListener(this);
        alert.setCanceledOnTouchOutside(false);
        alert.setContentView(panel(0xff445566));
        alert.getWindow().setLayout(200,120);
        alert.show();
    }
    public void onBackPressed() {
        if (step++==0) { alert.setCanceledOnTouchOutside(true); alert.setCancelable(false); }
        else alert.setCanceledOnTouchOutside(true);
    }
}
class PassThrough extends Layers implements View.OnClickListener {
    TextView status;
    View overlay;
    LayoutParams p;
    int count;
    public void onClick(View v) { status.setText("clicked "+(++count)); }
    void setup() {
        status=new TextView(this);
        status.setText("blocked");
        status.setOnClickListener(this);
        setContentView(status);
        overlay=panel(0xff445566);
        p=new LayoutParams(200,120,LayoutParams.TYPE_APPLICATION_PANEL,
                LayoutParams.FLAG_NOT_TOUCH_MODAL,PixelFormat.TRANSLUCENT);
        p.gravity=Gravity.CENTER;
        getWindowManager().addView(overlay,p);
    }
    public void onBackPressed() {
        p.flags=step++==0 ? LayoutParams.FLAG_NOT_FOCUSABLE : LayoutParams.FLAG_NOT_TOUCHABLE;
        getWindowManager().updateViewLayout(overlay,p);
    }
}
class GestureOverride extends Layers {
    TextView log;
    class Custom extends Dialog {
        Custom(){ super(GestureOverride.this); }
        public void cancel(){ log.setText(log.getText().toString()+"K"); }
        public boolean onTouchEvent(MotionEvent e) {
            log.setText(log.getText().toString()+e.getActionMasked());
            super.onTouchEvent(e);
            return true;
        }
    }
    void setup() {
        log=new TextView(this);
        log.setText("actions:");
        setContentView(log);
        alert=new Custom();
        alert.setContentView(panel(0xff445566));
        alert.getWindow().setLayout(200,120);
        alert.show();
    }
}
class Keys extends Layers implements View.OnClickListener {
    Button button(String title) {
        Button b = new Button(this);
        b.setText(title);
        b.setFocusable(true);
        b.setOnClickListener(this);
        return b;
    }
    public void onClick(View v) { ((Button)v).setText("clicked"); }
    void setup() {
        setContentView(button("activity"));
        sheet=new Front(this);
        sheet.setContentView(button("sheet"));
        sheet.getWindow().setLayout(600,400);
        alert=new Front(this);
        alert.setContentView(button("alert"));
        alert.getWindow().setLayout(240,144);
    }
    public void onBackPressed() {
        switch (step++) {
        case 0: sheet.show(); break;
        case 1: alert.show(); break;
        case 2: alert.getWindow().addFlags(LayoutParams.FLAG_NOT_FOCUSABLE); break;
        default: alert.dismiss(); sheet.dismiss();
        }
    }
}
`
let dex
function start(t,name,program=dex??=compileJava(base),resources) {
  const vm=runtime(program,name,resources)
  t.after(vm.guest.close)
  const read=()=>{
    vm.draw()
    return vm.boxes.map(({x,y,w,h,color})=>[color,x,y,w,h])
  }
  return {read,next(){ vm.guest.back(); return read() },outside(){
    vm.guest.pointer(0,50,300); vm.guest.pointer(1,50,300)
    return read()
  }}
}
const paper=[0xff101010,0,0,phone.px,phone.py]
const dim=alpha=>[alpha*0x1000000,0,0,phone.px,phone.py]
const top=Math.round(phone.top*phone.py/phone.height), bottom=Math.round(phone.bottom*phone.py/phone.height)
const center=(w,h)=>[(phone.px-w)>>1,top+((phone.py-top-bottom-h)>>1),w,h]
test('nested dialog dim layers follow drawing order, flags, gravity, amount and dismissal',sdkTest,t=>{
  const {read,next}=start(t,'Layers')
  const sheet=[paper,dim(64),[0xff112233,...center(600,400)]]
  const alert=[0xff445566,...center(200,120)]
  const corner=[0xff445566,phone.px-200-11,phone.py-bottom-120-17,200,120]
  assert.deepEqual(read(),[...sheet,dim(153),alert])
  assert.deepEqual(next(),[...sheet,alert])
  assert.deepEqual(next(),[...sheet,dim(128),alert])
  assert.deepEqual(next(),[...sheet,dim(32),corner])
  assert.deepEqual(next(),[...sheet,corner])
  assert.deepEqual(next(),sheet)
  assert.deepEqual(next(),[paper])
})

test('WindowManager panel uses its own dim flag and signed offsets on update',sdkTest,t=>{
  const {read,next}=start(t,'Panel')
  assert.deepEqual(read(),[paper,dim(128),[0xff445566,phone.px-180-17,top+9,180,130]])
  const [x,y]=center(240,144)
  assert.deepEqual(next(),[paper,[0xff445566,x-30,y+27,240,144]])
  assert.deepEqual(next(),[paper])
})

test('Window copies layout, flags and dim settings while keeping its own parameters',sdkTest,t=>{
  const {read}=start(t,'Copied')
  assert.deepEqual(read(),[paper,dim(64),[0xff445566,17,phone.py-bottom-130-9,180,130]])
})

for (const [name,last] of [['Immediate','return'],['ImmediateFailure','caught']]) {
  test(`removeViewImmediate delivers guest detachment before caller resumes · ${last}`,sdkTest,t=>{
    const {guest,draw}=runtime(dex??=compileJava(base),name)
    t.after(guest.close)
    draw()
    guest.back()
    assert.deepEqual(draw(),['before|detach|'+last])
  })
}

function touchFixture(t,name) {
  const {guest,draw}=runtime(dex??=compileJava(base),name)
  t.after(guest.close)
  const [x,y]=center(200,120)
  const stroke=(offset,actions=[0,1])=>{
    for (const action of actions) guest.pointer(action,x+offset,y+60)
    return draw()[0]
  }
  draw()
  return {stroke,advance(){ guest.back(); draw() }}
}
test('a modal blocks covered controls and applies cancellation policy only on an outside release',sdkTest,t=>{
  const {stroke,advance}=touchFixture(t,'Modal')
  assert.equal(stroke(100),'blocked','empty space in the modal')
  assert.equal(stroke(320),'blocked','outside dismissal disabled')
  advance()
  assert.equal(stroke(320),'blocked','non-cancelable dialog')
  advance()
  assert.equal(stroke(201),'blocked','inside window touch slop')
  assert.equal(stroke(320,[0,3]),'blocked','canceled pointer')
  assert.equal(stroke(320,[0]),'blocked','down alone')
  assert.equal(stroke(320,[1]),'cancel then dismiss','listeners fired in order')
  assert.equal(stroke(320),'clicked','underlying sheet receives a new gesture')
})

test('a panel can forward outside touches or allow all input through to lower windows',sdkTest,t=>{
  const {stroke,advance}=touchFixture(t,'PassThrough')
  assert.equal(stroke(100),'blocked')
  assert.equal(stroke(320),'clicked 1')
  advance()
  assert.equal(stroke(100),'clicked 1')
  assert.equal(stroke(320),'clicked 2')
  advance()
  assert.equal(stroke(100),'clicked 3')
})

test('a guest dialog receives a full outside motion stream and its own cancel override',sdkTest,t=>{
  const {stroke}=touchFixture(t,'GestureOverride')
  assert.equal(stroke(320,[0,2,3]),'actions:023')
  assert.equal(stroke(320),'actions:02301K')
  assert.equal(stroke(320),'actions:02301K01K')
})

test('keyboard traversal and direct activation cannot reach a covered window',sdkTest,t=>{
  const {guest,draw,controls}=runtime(dex??=compileJava(base),'Keys')
  t.after(guest.close)
  const labels=()=>draw().map(value=>value.toLowerCase())
  function only(name) {
    assert.deepEqual(controls.map(c=>c.label.toLowerCase()),[name])
    return controls[0].id
  }
  assert.deepEqual(labels(),['activity'])
  const main=only('activity')
  guest.back()
  assert.deepEqual(labels(),['activity','sheet'])
  const sheet=only('sheet')
  guest.back()
  assert.deepEqual(labels(),['activity','sheet','alert'])
  const alert=only('alert')
  assert.equal(guest.activate(main),false)
  assert.equal(guest.activate(sheet),false)
  assert.ok(guest.focusNext(false))
  assert.ok(guest.activate(0))
  assert.deepEqual(labels(),['activity','sheet','clicked'])
  guest.back()
  labels()
  assert.equal(only('sheet'),sheet)
  assert.equal(guest.activate(alert),false)
  assert.equal(guest.activate(main),false)
  assert.ok(guest.focusNext(true))
  assert.ok(guest.activate(0))
  assert.deepEqual(labels(),['activity','clicked','clicked'])
  guest.back()
  labels()
  assert.equal(only('activity'),main)
  assert.equal(guest.activate(sheet),false)
  assert.ok(guest.activate(main))
  assert.deepEqual(labels(),['clicked'])
})

// Compile style references, parent chains and alternatives with AAPT2.
// The VM reads them back through its usual resource table, without names.
function fixture() {
  const dir=mkdtempSync(join(tmpdir(),'window-themes-'))
  try {
    const write=(path,content)=>writeFileSync(join(dir,path),content)
    mkdirSync(join(dir,'res/values'),{recursive:true})
    mkdirSync(join(dir,'res/values-night'))
    write('AndroidManifest.xml','<manifest package="example.windows"><application/></manifest>')
    write('res/values/themes.xml',`<resources>
      <style name="Page" parent="@android:style/Theme.DeviceDefault.Dialog">
        <item name="android:windowIsFloating">false</item>
      </style>
      <style name="Screen" parent="@style/Page"/>
      <style name="Wrapper"><item name="android:dialogTheme">@style/Screen</item></style>
      <style name="Indirect" parent="@style/Wrapper"/>
      <bool name="use_dim">true</bool>
      <style name="Background" parent="@style/Screen">
        <item name="android:backgroundDimEnabled">@bool/use_dim</item>
        <item name="android:backgroundDimAmount">0.375</item>
      </style>
      <style name="Nested" parent="@style/Background"/>
      <style name="NoDim">
        <item name="android:backgroundDimEnabled">false</item>
        <item name="android:windowCloseOnTouchOutside">false</item>
      </style>
    </resources>`)
    write('res/values-night/themes.xml',`<resources>
      <style name="Nested" parent="@style/Background">
        <item name="android:backgroundDimAmount">0</item>
      </style>
    </resources>`)
    execFileSync(aapt,['compile','--dir','res','-o','res.zip'],{cwd:dir})
    execFileSync(aapt,['link','-I',jar,'--manifest','AndroidManifest.xml','--min-sdk-version','26',
      '--target-sdk-version','35','-o','compiled.apk','res.zip'],{cwd:dir})
    const files=unzipSync(readFileSync(join(dir,'compiled.apk')))
    const bytes=zipSync({...files,'classes.dex':primary},{level:1})
    const launch={}
    primaryDex(bytes,launch)
    const ids=new Map([...launch.resourceNames].map(([id,[,name]])=>[name,id]))
    return {bytes,launch,ids}
  } finally { rmSync(dir,{recursive:true,force:true}) }
}

test('inherited dialogTheme, floating policy, explicit dim flags and a night override use packaged styles',withResources,t=>{
  const {bytes,launch,ids}=fixture()
  const program=compileJava(base+`
    class Styled extends Layers {
        void setup() {
            sheet=new Front(new ContextThemeWrapper(this,${ids.get('Indirect')}));
            sheet.setContentView(panel(0xff112233));
            sheet.show();
            alert=new Front(this,${ids.get('Nested')});
            alert.setContentView(panel(0xff445566));
            alert.getWindow().setLayout(200,120);
            alert.show();
        }
        public void onBackPressed(){
            alert.dismiss();
            alert=new Front(this,${ids.get('NoDim')});
            alert.setContentView(panel(0xff445566));
            alert.getWindow().setLayout(200,120);
            alert.show();
        }
    }
  `)
  const frame=[paper,[0xff112233,0,top,phone.px,phone.py-top-bottom]]
  const alert=[0xff445566,...center(200,120)]
  const light=start(t,'Styled',program,launch)
  assert.deepEqual(light.read(),[...frame,dim(96),alert])
  assert.deepEqual(light.next(),[...frame,alert])
  assert.deepEqual(light.outside(),[...frame,alert])
  refreshResources(bytes,launch,phone.dpi,true)
  assert.deepEqual(start(t,'Styled',program,launch).read(),[...frame,alert])
})
