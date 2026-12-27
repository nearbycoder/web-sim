import assert from 'node:assert/strict'
import test from 'node:test'
import { openDex } from '../runtime/android/dex.mjs'
import { compileJava, phone, sdkTest } from './dex-helpers.mjs'

let image
function dex() {
  return image ??= compileJava(`
    import android.app.Activity;
    import android.content.ClipData;
    import android.content.ClipboardManager;
    import android.content.Context;
    import android.graphics.Canvas;
    import android.graphics.LinearGradient;
    import android.graphics.Paint;
    import android.graphics.RadialGradient;
    import android.graphics.RenderNode;
    import android.graphics.Shader;
    import android.os.Bundle;
    import android.text.TextUtils;
    import android.view.View;
    import android.widget.EdgeEffect;
    import android.widget.TextView;
    import java.io.FileNotFoundException;
    import java.nio.charset.StandardCharsets;
    import java.util.Base64;
    import java.util.Locale;

    class GradientView extends View {
      private final RenderNode node = new RenderNode("grad");
      GradientView(Context c) { super(c); }
      @Override protected void onDraw(Canvas canvas) {
        if (!node.hasDisplayList()) {
          node.setPosition(0, 0, 120, 80);
          Canvas rc = node.beginRecording();
          Paint p = new Paint();
          p.setShader(new LinearGradient(0f, 0f, 0f, 80f,
            new int[]{0x00FFFFFF, 0xCC112233, 0xFF445566},
            new float[]{0f, 0.5f, 1f}, Shader.TileMode.CLAMP));
          p.setAlpha(128);
          rc.drawRect(0f, 0f, 120f, 80f, p);
          Paint r = new Paint();
          r.setShader(new RadialGradient(40f, 40f, 30f, 0xFF112233, 0x00112233, Shader.TileMode.CLAMP));
          rc.drawRect(10f, 10f, 70f, 70f, r);
          node.endRecording();
        }
        canvas.drawRenderNode(node);
      }
    }

    class GradientProbe extends Activity {
      @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(new GradientView(this));
      }
    }

    class RuntimeHelpersProbe extends Activity {
      @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        StringBuilder out = new StringBuilder();

        // Base64 standard & URL-safe without padding
        byte[] raw = "Cosmos-120fps!?>".getBytes(StandardCharsets.UTF_8);
        String std = Base64.getEncoder().encodeToString(raw);
        String url = Base64.getUrlEncoder().withoutPadding().encodeToString(raw);
        String decStd = new String(Base64.getDecoder().decode(std), StandardCharsets.UTF_8);
        String decUrl = new String(Base64.getUrlDecoder().decode(url), StandardCharsets.UTF_8);
        out.append(std.equals("Q29zbW9zLTEyMGZwcyE/Pg==") && url.equals("Q29zbW9zLTEyMGZwcyE_Pg") &&
          decStd.equals("Cosmos-120fps!?>") && decUrl.equals("Cosmos-120fps!?>"));

        // EdgeEffect pull/clamp/release
        EdgeEffect edge = new EdgeEffect(this);
        float c1 = edge.onPullDistance(0.4f, 0.5f);
        float c2 = edge.onPullDistance(0.9f, 0.5f);
        boolean active = !edge.isFinished() && Math.abs(edge.getDistance() - 1.0f) < 0.001f &&
          Math.abs(c1 - 0.4f) < 0.001f && Math.abs(c2 - 0.6f) < 0.001f;
        edge.onRelease();
        boolean decaying = !edge.isFinished() && edge.getDistance() > 0f;
        edge.finish();
        out.append(':').append(active && decaying && edge.isFinished() && edge.getDistance() == 0f);

        // Private in-VM ClipboardManager
        ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
        boolean emptyBefore = !cm.hasPrimaryClip();
        cm.setPrimaryClip(ClipData.newPlainText("note", "hello-cosmos"));
        boolean hasClip = cm.hasPrimaryClip() && cm.getPrimaryClip().getItemCount() == 1 &&
          "hello-cosmos".equals(cm.getPrimaryClip().getItemAt(0).getText().toString()) &&
          cm.getPrimaryClipDescription().hasMimeType("text/plain");
        cm.clearPrimaryClip();
        out.append(':').append(emptyBefore && hasClip && !cm.hasPrimaryClip());

        // AssetManager open throws catchable FileNotFoundException, list returns empty
        boolean assetMissed = false;
        try { getAssets().open("missing.txt"); }
        catch (FileNotFoundException expected) { assetMissed = true; }
        catch (Exception other) { assetMissed = false; }
        int assetCount = -1;
        try { assetCount = getAssets().list("").length; } catch (Exception ignored) {}
        out.append(':').append(assetMissed && assetCount == 0);

        // Layout direction from locale
        int ltr = TextUtils.getLayoutDirectionFromLocale(Locale.US);
        int rtl = TextUtils.getLayoutDirectionFromLocale(new Locale("ar"));
        out.append(':').append(ltr == View.LAYOUT_DIRECTION_LTR && rtl == View.LAYOUT_DIRECTION_RTL);

        TextView tv = new TextView(this);
        tv.setText(out.toString());
        setContentView(tv);
      }
    }
  `, 31)
}

test('LinearGradient and RadialGradient emit multi-stop shader ops through RenderNode replay', sdkTest, t => {
  const gradients = []
  const guest = openDex(dex(), {
    android: { activity: 'GradientProbe', target: 35 }, bundle: 'example.grad', title: 'Grad', version: '1', build: '1',
  }, {
    measure: (s, sz) => s.length * sz / 2,
    box() {}, label() {}, control() {},
    batch(w, f, start, end) {
      for (let i = start; i < end; ) {
        const h0 = w[i], code = h0 & 255, cells = (h0 >>> 8) & 255
        if (code === 27) {
          const p = i + 2
          const kind = w[p + 4] & 255, count = (w[p + 4] >>> 8) & 15, alpha = w[p + 5] & 255
          const stops = []
          for (let j = 0; j < count; j++) stops.push({ pos: +f[p + 6 + j * 2].toFixed(2), argb: w[p + 7 + j * 2] >>> 0 })
          gradients.push({ kind, count, alpha, coords: [f[p], f[p + 1], f[p + 2], f[p + 3]], stops })
        }
        i += 2 + cells * 2
      }
    },
    operation() {},
  })
  t.after(() => guest.destroy())
  guest.configure(phone, false, 1)
  guest.render()
  assert.equal(gradients.length, 2)
  assert.equal(gradients[0].kind, 1)
  assert.equal(gradients[0].count, 3)
  assert.equal(gradients[0].alpha, 128)
  assert.deepEqual(gradients[0].coords, [0, 0, 0, 80])
  assert.deepEqual(gradients[0].stops, [
    { pos: 0, argb: 0x00ffffff },
    { pos: 0.5, argb: 0xcc112233 },
    { pos: 1, argb: 0xff445566 },
  ])
  assert.equal(gradients[1].kind, 2)
  assert.equal(gradients[1].count, 2)
  assert.equal(gradients[1].alpha, 255)
  assert.deepEqual(gradients[1].coords, [40, 40, 30, 0])
  assert.deepEqual(gradients[1].stops, [
    { pos: 0, argb: 0xff112233 },
    { pos: 1, argb: 0x00112233 },
  ])
})

test('Base64, EdgeEffect, ClipboardManager, AssetManager and TextUtils layout direction match Android semantics', sdkTest, t => {
  const labels = []
  const guest = openDex(dex(), {
    android: { activity: 'RuntimeHelpersProbe', target: 35 }, bundle: 'example.helpers', title: 'Helpers', version: '1', build: '1',
  }, {
    measure: (s, sz) => s.length * sz / 2,
    box() {}, label: s => labels.push(s), control() {}, operation() {},
  })
  t.after(() => guest.destroy())
  guest.configure(phone, false, 1)
  guest.render()
  assert.deepEqual(labels, ['true:true:true:true:true'])
})
