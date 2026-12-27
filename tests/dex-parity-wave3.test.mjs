import assert from 'node:assert/strict'
import test from 'node:test'
import { openDex } from '../runtime/android/dex.mjs'
import { compileJava, phone, runtime, sdkTest } from './dex-helpers.mjs'

// ---------------------------------------------------------------------------
// 1. VectorDrawable & SVG pathData + GradientDrawable + Shape/Inset/StateList
// ---------------------------------------------------------------------------
const drawablesProbeSource = `
import android.app.Activity;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Rect;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.InsetDrawable;
import android.graphics.drawable.ShapeDrawable;
import android.graphics.drawable.StateListDrawable;
import android.graphics.drawable.VectorDrawable;
import android.graphics.drawable.shapes.OvalShape;
import android.graphics.drawable.shapes.RoundRectShape;
import android.os.Bundle;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.TextView;

class DrawablesProbe extends Activity {
    static final int RES_VECTOR = 0x7f080001;
    static final int RES_SHAPE = 0x7f080002;
    TextView status;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);

        // 1a. VectorDrawable via Resources.getDrawable() and Drawable.createFromXml()
        Drawable d1 = getResources().getDrawable(RES_VECTOR, null);
        Drawable d2 = null;
        try {
            d2 = Drawable.createFromXml(getResources(), getResources().getXml(RES_VECTOR));
        } catch (Exception e) {
            throw new RuntimeException(e);
        }
        boolean isVec = (d1 instanceof VectorDrawable) && (d2 instanceof VectorDrawable);
        int vw = d1.getIntrinsicWidth();
        int vh = d1.getIntrinsicHeight();

        View vecView = new View(this);
        vecView.setBackground(d1);
        root.addView(vecView, new LinearLayout.LayoutParams(96, 96));

        // 1b. Enhanced GradientDrawable (OVAL, stroke, radii, gradient colors + orientation)
        GradientDrawable oval = new GradientDrawable();
        oval.setShape(GradientDrawable.OVAL);
        oval.setColor(0xFF112233);
        oval.setStroke(4, 0xFF445566);

        GradientDrawable grad = new GradientDrawable(
            GradientDrawable.Orientation.LEFT_RIGHT,
            new int[] { 0xFFFF0000, 0xFF0000FF }
        );
        grad.setShape(GradientDrawable.RECTANGLE);
        grad.setCornerRadii(new float[] { 8f, 8f, 16f, 16f, 4f, 4f, 12f, 12f });
        grad.setStroke(2, 0xFF00FF00);
        grad.setOrientation(GradientDrawable.Orientation.TL_BR);

        View ovalView = new View(this);
        ovalView.setBackground(oval);
        root.addView(ovalView, new LinearLayout.LayoutParams(60, 60));

        View gradView = new View(this);
        gradView.setBackground(grad);
        root.addView(gradView, new LinearLayout.LayoutParams(80, 40));

        // 1c. ShapeDrawable (OvalShape + RoundRectShape) & InsetDrawable
        ShapeDrawable shapeDr = new ShapeDrawable(new OvalShape());
        shapeDr.getPaint().setColor(0xFFAA00BB);
        shapeDr.setIntrinsicWidth(32);
        shapeDr.setIntrinsicHeight(32);

        ShapeDrawable rrDr = new ShapeDrawable(new RoundRectShape(
            new float[] { 6f, 6f, 6f, 6f, 6f, 6f, 6f, 6f }, null, null));
        rrDr.getPaint().setColor(0xFF00AABB);

        InsetDrawable insetDr = new InsetDrawable(shapeDr, 6, 8, 10, 12);
        Rect pad = new Rect();
        boolean hasPad = insetDr.getPadding(pad);

        View insetView = new View(this);
        insetView.setBackground(insetDr);
        root.addView(insetView, new LinearLayout.LayoutParams(64, 64));

        // 1d. StateListDrawable state switching
        ColorDrawable pressedDr = new ColorDrawable(0xFFFF0000);
        ColorDrawable normalDr = new ColorDrawable(0xFF00FF00);
        StateListDrawable sld = new StateListDrawable();
        sld.addState(new int[] { android.R.attr.state_pressed }, pressedDr);
        sld.addState(new int[] {}, normalDr);

        boolean sldStateful = sld.isStateful();
        int sldCount = sld.getStateCount();
        boolean changed1 = sld.setState(new int[] { android.R.attr.state_pressed });
        Drawable cur1 = sld.getCurrent();
        boolean changed2 = sld.setState(new int[] {});
        Drawable cur2 = sld.getCurrent();

        View sldView = new View(this);
        sldView.setBackground(sld);
        root.addView(sldView, new LinearLayout.LayoutParams(50, 30));

        // 1e. XML <shape> via Resources.getDrawable()
        Drawable xmlShape = getResources().getDrawable(RES_SHAPE);
        boolean isXmlGrad = (xmlShape instanceof GradientDrawable) &&
            ((GradientDrawable) xmlShape).getShape() == GradientDrawable.OVAL;

        status = new TextView(this);
        status.setText(
            isVec + "," + vw + "x" + vh + "|" +
            oval.getShape() + "," + grad.getOrientation().name() + "," + grad.getColors().length + "," + grad.getCornerRadii()[2] + "|" +
            hasPad + ":" + pad.left + "," + pad.top + "," + pad.right + "," + pad.bottom + "," + (insetDr.getDrawable() == shapeDr) + "|" +
            sldStateful + "," + sldCount + "," + changed1 + "," + (cur1 == pressedDr) + "," + changed2 + "," + (cur2 == normalDr) + "|" +
            isXmlGrad
        );
        root.addView(status);
        setContentView(root);
    }
}
`

let drawablesDex
test('VectorDrawable XML + SVG pathData, enhanced GradientDrawable, ShapeDrawable, InsetDrawable, and StateListDrawable', sdkTest, t => {
  const ops = []
  const labels = []
  const vectorTree = {
    name: 'vector',
    attributes: {
      width: { type: 3, string: '48px' },
      height: { type: 3, string: '48px' },
      viewportWidth: { type: 4, data: 0x41c00000 },  // 24.0f
      viewportHeight: { type: 4, data: 0x41c00000 }, // 24.0f
    },
    children: [
      {
        name: 'group',
        attributes: {
          translateX: { type: 3, string: '2' },
          translateY: { type: 3, string: '1' },
          scaleX: { type: 3, string: '1.0' },
          scaleY: { type: 3, string: '1.0' },
          rotation: { type: 3, string: '15' },
        },
        children: [
          {
            name: 'path',
            attributes: {
              pathData: {
                type: 3,
                string: 'M2,2 L20,2 h2 v18 H4 V6 l2,2 C8,10 12,10 14,14 S18,18 20,16 Q16,20 10,20 q-4,0 -6,-4 c-1,-2 -1,-4 0,-6 s2,-2 4,-2 Z',
              },
              fillColor: { type: 3, string: '#FF336699' },
              fillAlpha: { type: 3, string: '0.8' },
              strokeColor: { type: 3, string: '#FF112233' },
              strokeWidth: { type: 3, string: '1.5' },
              strokeAlpha: { type: 3, string: '0.9' },
              fillType: { type: 3, string: 'evenOdd' },
            },
          },
        ],
      },
    ],
  }
  const shapeTree = {
    name: 'shape',
    attributes: { shape: { type: 3, string: 'oval' } },
    children: [
      { name: 'solid', attributes: { color: { type: 3, string: '#FFABCDEF' } } },
      { name: 'stroke', attributes: { width: { type: 3, string: '2px' }, color: { type: 3, string: '#FF000000' } } },
    ],
  }
  const guest = openDex(drawablesDex ??= compileJava(drawablesProbeSource, 31), {
    android: { activity: 'DrawablesProbe', target: 35 }, bundle: 'example.drawables', title: 'Drawables',
  }, {
    measure: (s, n) => s.length * n / 2,
    box() {},
    label: s => labels.push(s),
    control() {},
    operation(code, u32, f32) {
      ops.push({ code, w0: u32[0], w1: u32[1], f0: f32[0], f1: f32[1], color: u32[8], style: u32[9] })
    },
  }, undefined, undefined, undefined, {
    resourceXML(id) {
      if (id === 0x7f080001) return vectorTree
      if (id === 0x7f080002) return shapeTree
      return null
    },
  })
  t.after(() => guest.close())
  guest.configure(phone, false)
  guest.render()

  assert.equal(labels.length, 1)
  assert.equal(
    labels[0],
    'true,48x48|1,TL_BR,2,16.0|true:6,8,10,12,true|true,2,true,true,true,true|true',
  )
  // Verify VectorDrawable emitted path start (code 21 with evenOdd=1), path verbs (code 22), and fill+stroke drawPath (code 23)
  assert.ok(ops.some(o => o.code === 21 && o.w0 === 1), 'expected evenOdd path begin (code 21)')
  const verbOps = ops.filter(o => o.code === 22)
  assert.ok(verbOps.length >= 12, `expected >= 12 SVG path verbs, got ${verbOps.length}`)
  // Move(1), Line(2), Quad(3), Cubic(4), Close(5) should all appear in the SVG path!
  const verbKinds = new Set(verbOps.map(o => o.w0))
  for (const kind of [1, 2, 3, 4, 5]) {
    assert.ok(verbKinds.has(kind), `expected SVG path verb kind ${kind}`)
  }
  const drawPathOps = ops.filter(o => o.code === 23)
  assert.ok(drawPathOps.some(o => o.style === 0), 'expected filled drawPath')
  assert.ok(drawPathOps.some(o => o.style === 1), 'expected stroked drawPath')
  // Verify GradientDrawable emitted oval (code 11) and linear gradient shader (code 27)
  assert.ok(ops.some(o => o.code === 11), 'expected oval draw command (code 11)')
  assert.ok(ops.some(o => o.code === 27), 'expected gradient shader command (code 27)')
  // Verify transforms (code 4) emitted for VectorDrawable viewport scaling & group rotation
  assert.ok(ops.some(o => o.code === 4), 'expected canvas transform (code 4)')
})

// ---------------------------------------------------------------------------
// 2. ObjectAnimator (View props, ARGB, reflective setter) & AnimatorSet
// ---------------------------------------------------------------------------
const animatorProbeSource = `
import android.animation.Animator;
import android.animation.AnimatorListenerAdapter;
import android.animation.AnimatorSet;
import android.animation.ObjectAnimator;
import android.animation.ValueAnimator;
import android.app.Activity;
import android.os.Bundle;
import android.view.View;
import android.view.animation.LinearInterpolator;
import android.widget.LinearLayout;
import android.widget.TextView;

class AnimatorProbe extends Activity {
    TextView status;
    View box;
    View box2;
    CustomModel model = new CustomModel();
    StringBuilder events = new StringBuilder();
    int updateTicks = 0;
    AnimatorSet togetherSet;
    AnimatorSet seqSet;
    AnimatorSet builderSet;

    public static class CustomModel {
        public float progress = 0f;
        public void setProgress(float v) {
            this.progress = v;
        }
    }

    void refresh() {
        status.setText(
            Math.round(box.getAlpha() * 100) + "," +
            Math.round(box.getTranslationX()) + "," +
            Math.round(box.getScaleX() * 100) + "," +
            Math.round(box2.getTranslationY()) + "," +
            Math.round(box2.getRotation()) + "," +
            Math.round(model.progress * 10) + "," +
            (updateTicks > 0) + "," +
            (togetherSet != null && togetherSet.isRunning()) + "," +
            (seqSet != null && seqSet.isRunning()) + "," +
            (builderSet != null && builderSet.isRunning()) + "|" +
            events.toString()
        );
    }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);

        status = new TextView(this);
        box = new View(this);
        box2 = new View(this);
        root.addView(box, new LinearLayout.LayoutParams(40, 40));
        root.addView(box2, new LinearLayout.LayoutParams(40, 40));

        // 2a. ObjectAnimator on View alpha + translationX + AnimatorSet.playTogether
        ObjectAnimator fade = ObjectAnimator.ofFloat(box, "alpha", 1.0f, 0.2f);
        fade.setInterpolator(new LinearInterpolator());
        fade.addUpdateListener(new ValueAnimator.AnimatorUpdateListener() {
            @Override public void onAnimationUpdate(ValueAnimator va) {
                updateTicks++;
                refresh();
            }
        });
        ObjectAnimator slide = ObjectAnimator.ofFloat(box, "translationX", 0f, 100f);
        slide.setInterpolator(new LinearInterpolator());
        slide.addUpdateListener(new ValueAnimator.AnimatorUpdateListener() {
            @Override public void onAnimationUpdate(ValueAnimator va) { refresh(); }
        });

        togetherSet = new AnimatorSet();
        togetherSet.setDuration(200);
        togetherSet.playTogether(fade, slide);
        togetherSet.addListener(new AnimatorListenerAdapter() {
            @Override public void onAnimationStart(Animator a) { events.append("TS;"); refresh(); }
            @Override public void onAnimationEnd(Animator a) { events.append("TE;"); refresh(); }
        });
        togetherSet.start();

        // 2b. AnimatorSet.playSequentially: scaleX (100ms) then custom reflective setProgress (100ms)
        ObjectAnimator grow = ObjectAnimator.ofFloat(box, "scaleX", 1.0f, 2.0f);
        grow.setDuration(100);
        grow.setInterpolator(new LinearInterpolator());
        grow.addUpdateListener(new ValueAnimator.AnimatorUpdateListener() {
            @Override public void onAnimationUpdate(ValueAnimator va) { refresh(); }
        });

        ObjectAnimator prog = ObjectAnimator.ofFloat(model, "progress", 0f, 5.0f);
        prog.setDuration(100);
        prog.setInterpolator(new LinearInterpolator());
        prog.addUpdateListener(new ValueAnimator.AnimatorUpdateListener() {
            @Override public void onAnimationUpdate(ValueAnimator va) { refresh(); }
        });

        seqSet = new AnimatorSet();
        seqSet.playSequentially(grow, prog);
        seqSet.addListener(new AnimatorListenerAdapter() {
            @Override public void onAnimationEnd(Animator a) { events.append("SE;"); refresh(); }
        });
        seqSet.start();

        // 2c. AnimatorSet.play(a).with(b).before(c)
        ObjectAnimator moveY = ObjectAnimator.ofFloat(box2, "translationY", 0f, 50f);
        moveY.setDuration(100);
        moveY.setInterpolator(new LinearInterpolator());
        moveY.addUpdateListener(new ValueAnimator.AnimatorUpdateListener() {
            @Override public void onAnimationUpdate(ValueAnimator va) { refresh(); }
        });

        ObjectAnimator argb = ObjectAnimator.ofArgb(box2, "backgroundColor", 0xFFFF0000, 0xFF0000FF);
        argb.setDuration(100);
        argb.setInterpolator(new LinearInterpolator());

        ObjectAnimator spin = ObjectAnimator.ofFloat(box2, "rotation", 0f, 90f);
        spin.setDuration(100);
        spin.setInterpolator(new LinearInterpolator());
        spin.addUpdateListener(new ValueAnimator.AnimatorUpdateListener() {
            @Override public void onAnimationUpdate(ValueAnimator va) { refresh(); }
        });

        builderSet = new AnimatorSet();
        builderSet.play(moveY).with(argb).before(spin);
        builderSet.addListener(new AnimatorListenerAdapter() {
            @Override public void onAnimationEnd(Animator a) { events.append("BE;"); refresh(); }
        });
        builderSet.start();

        root.addView(status);
        setContentView(root);
        refresh();
    }
}
`

let animatorDex
test('ObjectAnimator animates View properties, ARGB, reflective setters, and AnimatorSet playTogether/playSequentially/Builder', sdkTest, t => {
  const { guest, draw } = runtime(animatorDex ??= compileJava(animatorProbeSource, 31), 'AnimatorProbe')
  t.after(() => guest.close())

  // Initial state right after start()
  const [t0] = draw()
  assert.equal(t0, '100,0,100,0,0,0,false,true,true,true|TS;')

  // Frame 1: establish anchor at t = baseMs (guest.frame takes milliseconds!)
  const baseMs = 1_000_000
  guest.frame(baseMs)

  // Midpoint: +100ms (togetherSet at 50%: alpha=0.60, tx=50; grow finished scaleX=2.0 -> prog starts; moveY finished -> spin starts!)
  guest.frame(baseMs + 100)
  const [mid] = draw()
  assert.equal(mid, '60,50,200,50,0,0,true,true,true,true|TS;')

  // Midpoint of second sequential stage (+150ms): togetherSet at 75% (alpha=0.40, tx=75), prog at 50% (2.5 -> 25), spin at 50% (45deg)
  guest.frame(baseMs + 150)
  const [mid2] = draw()
  assert.equal(mid2, '40,75,200,50,45,25,true,true,true,true|TS;')

  // End (+200ms): all sets complete on the exact completion frame!
  guest.frame(baseMs + 200)
  const [end] = draw()
  assert.equal(end, '20,100,200,50,90,50,true,false,false,false|TS;TE;SE;BE;')
})

// ---------------------------------------------------------------------------
// 3. Dynamic BroadcastReceiver Registration, IntentFilter & sendBroadcast
// ---------------------------------------------------------------------------
const broadcastProbeSource = `
import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.Bundle;
import android.widget.TextView;

class BroadcastProbe extends Activity {
    StringBuilder log = new StringBuilder();

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);

        IntentFilter f1 = new IntentFilter("com.example.ACTION_PING");
        f1.addAction("com.example.ACTION_BOTH");
        boolean filterMeta = f1.hasAction("com.example.ACTION_PING") &&
            f1.matchAction("com.example.ACTION_BOTH") &&
            !f1.hasAction("com.example.OTHER") &&
            f1.countActions() == 2 &&
            "com.example.ACTION_PING".equals(f1.getAction(0)) &&
            "com.example.ACTION_BOTH".equals(f1.getAction(1));

        IntentFilter f2 = new IntentFilter();
        f2.addAction("com.example.ACTION_BOTH");

        BroadcastReceiver rx1 = new BroadcastReceiver() {
            @Override public void onReceive(Context ctx, Intent intent) {
                log.append("rx1:").append(intent.getAction())
                   .append(":").append(intent.getStringExtra("msg"))
                   .append(":").append(intent.getIntExtra("num", -1)).append(";");
            }
        };
        BroadcastReceiver rx2 = new BroadcastReceiver() {
            @Override public void onReceive(Context ctx, Intent intent) {
                log.append("rx2:").append(intent.getAction())
                   .append(":").append(intent.getStringExtra("msg")).append(";");
            }
        };

        registerReceiver(rx1, f1);
        registerReceiver(rx2, f2, Context.RECEIVER_NOT_EXPORTED);

        Intent ping = new Intent("com.example.ACTION_PING");
        ping.putExtra("msg", "hello");
        ping.putExtra("num", 42);
        sendBroadcast(ping);

        Intent both = new Intent("com.example.ACTION_BOTH");
        both.putExtra("msg", "all");
        both.putExtra("num", 7);
        sendBroadcast(both);

        Intent unmatched = new Intent("com.example.UNMATCHED");
        sendBroadcast(unmatched);

        unregisterReceiver(rx1);

        Intent afterUnreg = new Intent("com.example.ACTION_BOTH");
        afterUnreg.putExtra("msg", "only2");
        sendBroadcast(afterUnreg);

        TextView tv = new TextView(this);
        tv.setText(filterMeta + "|" + log.toString());
        setContentView(tv);
    }
}
`

let broadcastDex
test('BroadcastReceiver dynamic registration, IntentFilter matching, sendBroadcast, and unregisterReceiver', sdkTest, t => {
  const { guest, draw } = runtime(broadcastDex ??= compileJava(broadcastProbeSource, 33), 'BroadcastProbe')
  t.after(() => guest.close())

  const [text] = draw()
  assert.equal(
    text,
    'true|rx1:com.example.ACTION_PING:hello:42;rx1:com.example.ACTION_BOTH:all:7;rx2:com.example.ACTION_BOTH:all;rx2:com.example.ACTION_BOTH:only2;',
  )
})

// ---------------------------------------------------------------------------
// 4. java.lang.reflect.Proxy & InvocationHandler
// ---------------------------------------------------------------------------
const proxyProbeSource = `
import android.app.Activity;
import android.os.Bundle;
import android.widget.TextView;
import java.lang.reflect.InvocationHandler;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;

class ProxyProbe extends Activity {
    interface ApiService {
        String greet(String name, int count);
        int add(int a, int b);
        long multiply(long x, double factor);
        boolean checkFlag(boolean in, char ch);
        void ping();
    }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        final StringBuilder calls = new StringBuilder();
        InvocationHandler handler = new InvocationHandler() {
            @Override public Object invoke(Object proxy, Method method, Object[] args) throws Throwable {
                String name = method.getName();
                calls.append(name).append("(").append(args == null ? 0 : args.length).append(");");
                if ("greet".equals(name)) {
                    return "Hi " + args[0] + " x" + ((Integer) args[1]).intValue();
                }
                if ("add".equals(name)) {
                    return Integer.valueOf(((Integer) args[0]).intValue() + ((Integer) args[1]).intValue());
                }
                if ("multiply".equals(name)) {
                    long x = ((Long) args[0]).longValue();
                    double f = ((Double) args[1]).doubleValue();
                    return Long.valueOf((long) (x * f));
                }
                if ("checkFlag".equals(name)) {
                    boolean b = ((Boolean) args[0]).booleanValue();
                    char c = ((Character) args[1]).charValue();
                    return Boolean.valueOf(b && c == 'Z');
                }
                if ("ping".equals(name)) {
                    return null;
                }
                if ("toString".equals(name)) {
                    return "ProxyApi";
                }
                if ("hashCode".equals(name)) {
                    return Integer.valueOf(1337);
                }
                if ("equals".equals(name)) {
                    return Boolean.valueOf(proxy == args[0]);
                }
                return null;
            }
        };

        Object raw = Proxy.newProxyInstance(
            ApiService.class.getClassLoader(),
            new Class<?>[] { ApiService.class },
            handler
        );
        boolean isIface = raw instanceof ApiService;
        boolean isProxy = Proxy.isProxyClass(raw.getClass());
        boolean notProxy = !Proxy.isProxyClass(String.class);
        boolean sameHandler = Proxy.getInvocationHandler(raw) == handler;

        ApiService api = (ApiService) raw;
        String g = api.greet("Retrofit", 3);
        int sum = api.add(19, 23);
        long prod = api.multiply(100000L, 2.5);
        boolean flg = api.checkFlag(true, 'Z');
        api.ping();
        String ts = api.toString();
        int hc = api.hashCode();
        boolean eqSelf = api.equals(api);
        boolean eqOther = api.equals("other");

        TextView tv = new TextView(this);
        tv.setText(
            isIface + "," + isProxy + "," + notProxy + "," + sameHandler + "|" +
            g + "|" + sum + "|" + prod + "|" + flg + "|" +
            ts + "," + hc + "," + eqSelf + "," + eqOther + "|" +
            calls.toString()
        );
        setContentView(tv);
    }
}
`

let proxyDex
test('java.lang.reflect.Proxy boxes primitive/String args, invokes InvocationHandler, and unboxes return values', sdkTest, t => {
  const { guest, draw } = runtime(proxyDex ??= compileJava(proxyProbeSource, 31), 'ProxyProbe')
  t.after(() => guest.close())

  const [text] = draw()
  assert.equal(
    text,
    'true,true,true,true|Hi Retrofit x3|42|250000|true|ProxyApi,1337,true,false|greet(2);add(2);multiply(2);checkFlag(2);ping(0);toString(0);hashCode(0);equals(1);equals(1);',
  )
})
