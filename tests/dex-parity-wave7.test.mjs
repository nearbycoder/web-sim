import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import { encode } from 'fast-png'
import { openDex } from '../runtime/android/dex.mjs'
import { byId } from '../runtime/devices.mjs'
import { compileJava, phone, runtime, sdkTest } from './dex-helpers.mjs'

const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || resolve('.work/android-sdk')
const javaHome = process.env.JAVA_HOME || (existsSync('.work/jdk/bin/javac') ? resolve('.work/jdk') : '')
const tools = join(sdk, 'build-tools/35.0.0')
const androidJar = join(sdk, 'platforms/android-35/android.jar')
const env = { ...process.env, ANDROID_HOME: sdk }
if (javaHome) {
  env.JAVA_HOME = javaHome
  env.PATH = join(javaHome, 'bin') + ':' + env.PATH
}

// Compile-only declarations. They never enter classes.dex, so each call
// reaches the runtime's fallback for a library the APK did not bundle.
const stubs = {
  'com/google/android/material/bottomsheet/BottomSheetBehavior': `
package com.google.android.material.bottomsheet;
import android.view.View;
public class BottomSheetBehavior<V extends View> {
  public abstract static class BottomSheetCallback {
    public abstract void onStateChanged(View sheet, int state);
    public abstract void onSlide(View sheet, float offset);
  }
  public static <V extends View> BottomSheetBehavior<V> from(V view) { return null; }
  public void setState(int state) {}
  public int getState() { return 0; }
  public void setPeekHeight(int px) {}
  public int getPeekHeight() { return 0; }
  public void setHideable(boolean value) {}
  public void setDraggable(boolean value) {}
  public void addBottomSheetCallback(BottomSheetCallback value) {}
}`,
  'com/google/android/material/bottomsheet/BottomSheetDialog': `
package com.google.android.material.bottomsheet;
import android.app.Dialog;
import android.content.Context;
import android.widget.FrameLayout;
public class BottomSheetDialog extends Dialog {
  public BottomSheetDialog(Context context) { super(context); }
  public BottomSheetBehavior<FrameLayout> getBehavior() { return null; }
}`,
  'com/google/android/material/snackbar/Snackbar': `
package com.google.android.material.snackbar;
import android.view.View;
public final class Snackbar {
  public static Snackbar make(View view, CharSequence text, int duration) { return null; }
  public Snackbar setAction(CharSequence text, View.OnClickListener listener) { return this; }
  public void show() {}
  public void dismiss() {}
  public boolean isShown() { return false; }
}`,
  'androidx/recyclerview/widget/RecyclerView': `
package androidx.recyclerview.widget;
import android.view.View;
import android.view.ViewGroup;
public class RecyclerView {
  public abstract static class ViewHolder {
    public final View itemView;
    public ViewHolder(View view) { itemView = view; }
  }
  public abstract static class Adapter<VH extends ViewHolder> {
    public abstract VH onCreateViewHolder(ViewGroup parent, int type);
    public abstract void onBindViewHolder(VH holder, int position);
    public abstract int getItemCount();
  }
}`,
  'androidx/viewpager2/widget/ViewPager2': `
package androidx.viewpager2.widget;
import android.content.Context;
import android.view.ViewGroup;
import androidx.recyclerview.widget.RecyclerView;
public final class ViewPager2 extends ViewGroup {
  public abstract static class OnPageChangeCallback {
    public void onPageSelected(int position) {}
  }
  public ViewPager2(Context context) { super(context); }
  @Override protected void onLayout(boolean c, int l, int t, int r, int b) {}
  public void setAdapter(RecyclerView.Adapter adapter) {}
  public void setCurrentItem(int item) {}
  public int getCurrentItem() { return 0; }
  public void setOrientation(int orientation) {}
  public void setUserInputEnabled(boolean value) {}
  public void registerOnPageChangeCallback(OnPageChangeCallback callback) {}
}`,
  'androidx/fragment/app/FragmentActivity': `
package androidx.fragment.app;
public class FragmentActivity extends android.app.Activity {}`,
  'androidx/biometric/BiometricManager': `
package androidx.biometric;
import android.content.Context;
public class BiometricManager {
  public static BiometricManager from(Context context) { return null; }
  public int canAuthenticate(int authenticators) { return 0; }
}`,
  'androidx/biometric/BiometricPrompt': `
package androidx.biometric;
import androidx.fragment.app.FragmentActivity;
import java.util.concurrent.Executor;
public class BiometricPrompt {
  public static class CryptoObject {}
  public static class AuthenticationResult { public int getAuthenticationType() { return 0; } }
  public abstract static class AuthenticationCallback {
    public void onAuthenticationError(int code, CharSequence message) {}
    public void onAuthenticationSucceeded(AuthenticationResult result) {}
    public void onAuthenticationFailed() {}
  }
  public static class PromptInfo {
    public static class Builder {
      public Builder setTitle(CharSequence value) { return this; }
      public Builder setSubtitle(CharSequence value) { return this; }
      public Builder setNegativeButtonText(CharSequence value) { return this; }
      public PromptInfo build() { return null; }
    }
  }
  public BiometricPrompt(FragmentActivity activity, Executor executor, AuthenticationCallback callback) {}
  public void authenticate(PromptInfo info) {}
  public void cancelAuthentication() {}
}`,
}

function compileWithLibraries(source) {
  const dir = mkdtempSync(join(tmpdir(), 'web-sim-w7-'))
  try {
    const src = join(dir, 'stubs'), stubOut = join(dir, 'stub-classes'), appOut = join(dir, 'app-classes')
    mkdirSync(stubOut)
    mkdirSync(appOut)
    const files = Object.entries(stubs).map(([name, text]) => {
      const path = join(src, name + '.java')
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, text)
      return path
    })
    const javac = ['-encoding', 'UTF-8', '-nowarn', '-g:none', '--release', '11']
    execFileSync('javac', [...javac, '-cp', androidJar, '-d', stubOut, ...files], { env, stdio: 'pipe' })
    const app = join(dir, 'Probe.java')
    writeFileSync(app, source)
    execFileSync('javac', [...javac, '-cp', androidJar + ':' + stubOut, '-d', appOut, app], { env, stdio: 'pipe' })
    const classes = readdirSync(appOut).filter(name => name.endsWith('.class')).map(name => join(appOut, name))
    // Real apps bundle their Activity base class.
    classes.push(join(stubOut, 'androidx/fragment/app/FragmentActivity.class'))
    execFileSync(join(tools, 'd8'), ['--release', '--min-api', '26', '--lib', androidJar, '--classpath', stubOut, '--output', dir, ...classes], { env, stdio: 'pipe' })
    return new Uint8Array(readFileSync(join(dir, 'classes.dex')))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function drive(t, app) {
  t.after(() => app.guest.close())
  return {
    ...app,
    tap(label) {
      const c = app.controls.find(item => item.label === label)
      assert.ok(c, `Missing control "${label}" in ${app.controls.map(item => item.label).join(', ')}`)
      const x = c.x + c.w / 2, y = c.y + c.h / 2
      app.guest.pointer(0, x, y)
      app.guest.pointer(1, x, y)
      return app.draw()
    },
    swipe(x1, y1, x2, y2) {
      app.guest.pointer(0, x1, y1)
      app.guest.pointer(2, (x1 + x2) / 2, (y1 + y2) / 2)
      app.guest.pointer(1, x2, y2)
      return app.draw()
    },
  }
}

// Buttons keep the test sources short. Each opens one surface.
const page = (body, base = 'Activity', imports = '') => `
import android.app.Activity;
import android.os.Bundle;
import android.view.*;
import android.widget.*;
${imports}
class Probe extends ${base} {
  LinearLayout root;
  TextView status;
  Button button(String label, View.OnClickListener action) {
    Button b = new Button(this);
    b.setText(label);
    b.setAllCaps(false);
    b.setOnClickListener(action);
    root.addView(b);
    return b;
  }
  void say(String text) { status.setText(text); }
  @Override public void onCreate(Bundle state) {
    super.onCreate(state);
    root = new LinearLayout(this);
    root.setOrientation(LinearLayout.VERTICAL);
    status = new TextView(this);
    status.setText("idle");
    root.addView(status);
    build();
    setContentView(root);
  }
  ${body}
}`

test('BottomSheetDialog rises from the bottom edge, reports behavior state, and dismisses on a downward drag', sdkTest, t => {
  const { draw, tap, swipe, labels, boxes } = drive(t, runtime(compileWithLibraries(page(`
    BottomSheetDialog sheet;
    void build() {
      button("Open", v -> {
        sheet = new BottomSheetDialog(this);
        TextView body = new TextView(this);
        body.setText("Sheet body");
        body.setMinimumHeight(600);
        sheet.setContentView(body);
        sheet.setOnDismissListener(d -> say("dismissed"));
        sheet.getBehavior().setDraggable(true);
        sheet.show();
        say("state=" + sheet.getBehavior().getState());
      });
      button("Lock", v -> { sheet.getBehavior().setDraggable(false); });
    }`, 'Activity', 'import com.google.android.material.bottomsheet.*;'))))
  draw()
  assert.ok(tap('Open').includes('Sheet body'))
  assert.ok(labels.some(l => l.text === 'state=3'), 'show() expands the sheet')
  const body = labels.find(l => l.text === 'Sheet body')
  assert.ok(body.y > phone.py / 2, `sheet content sits in the lower half, got ${body.y}`)
  const surface = boxes.filter(b => b.radius > 0 && b.w === phone.px).at(-1)
  assert.ok(surface && surface.y + surface.h >= phone.py - 1, 'the sheet meets the bottom edge')
  // A short drag is not a dismissal.
  assert.ok(swipe(500, surface.y + 80, 500, surface.y + 120).includes('Sheet body'))
  const after = swipe(500, surface.y + 80, 500, surface.y + 700)
  assert.ok(!after.includes('Sheet body'))
  assert.ok(after.includes('dismissed'))
})

test('Snackbar runs its action once, times out on the guest clock, and honours INDEFINITE and dismiss()', sdkTest, async t => {
  const { guest, draw, tap } = drive(t, runtime(compileWithLibraries(page(`
    Snackbar bar;
    int undone;
    void show(int duration) {
      bar = Snackbar.make(root, "Message archived", duration).setAction("Undo", v -> say("undone " + ++undone));
      bar.show();
    }
    void build() {
      button("Timed", v -> show(120));
      button("Sticky", v -> show(-2));
      button("Hide", v -> { bar.dismiss(); say("shown=" + bar.isShown()); });
    }`, 'Activity', 'import com.google.android.material.snackbar.Snackbar;'))))
  draw()
  assert.ok(tap('Sticky').includes('Message archived'))
  const undone = tap('Undo')
  assert.ok(undone.includes('undone 1'))
  assert.ok(!undone.includes('Message archived'))
  assert.ok(tap('Sticky').includes('Message archived'))
  const hidden = tap('Hide')
  assert.ok(hidden.includes('shown=false') && !hidden.includes('Message archived'))
  assert.ok(tap('Timed').includes('Message archived'))
  await new Promise(done => setTimeout(done, 160))
  guest.tick?.()
  assert.ok(!draw().includes('Message archived'))
})

test('PopupMenu anchors below its view, skips hidden items, reports the choice, and closes on Back', sdkTest, t => {
  const { guest, draw, tap, labels, controls } = drive(t, runtime(compileJava(page(`
    void build() {
      button("More", v -> {
        PopupMenu menu = new PopupMenu(this, v);
        menu.getMenu().add(0, 11, 0, "Rename");
        menu.getMenu().add(0, 12, 1, "Delete");
        menu.getMenu().add(0, 13, 2, "Secret").setVisible(false);
        menu.setOnMenuItemClickListener(item -> { say("chose " + item.getItemId() + " " + item.getTitle()); return true; });
        menu.setOnDismissListener(m -> root.setTag("closed"));
        menu.show();
      });
      button("Tag", v -> say("tag=" + root.getTag()));
    }`), 26)))
  draw()
  const anchor = { ...controls.find(c => c.label === 'More') }
  const open = tap('More')
  assert.ok(open.includes('Rename') && open.includes('Delete') && !open.includes('Secret'))
  assert.ok(labels.find(l => l.text === 'Rename').y >= anchor.y + anchor.h, 'menu opens under its anchor')
  assert.ok(tap('Delete').includes('chose 12 Delete'))
  assert.ok(tap('Tag').includes('tag=closed'))
  assert.ok(tap('More').includes('Rename'))
  guest.back()
  assert.ok(!draw().includes('Rename'))
})

test('Back cancels a dialog, is ignored by a non-cancelable one, and never reaches the Activity behind it', sdkTest, t => {
  const { guest, draw, tap } = drive(t, runtime(compileJava(page(`
    void ask(boolean cancelable) {
      new AlertDialog.Builder(this).setMessage("Discard draft?").setCancelable(cancelable)
        .setPositiveButton("Discard", (d, which) -> say("discarded"))
        .setOnCancelListener(d -> say("cancelled")).show();
    }
    void build() {
      button("Ask", v -> ask(true));
      button("Force", v -> ask(false));
      button("Custom", v -> new Dialog(this) {
        { TextView body = new TextView(Probe.this); body.setText("Custom body"); setContentView(body); }
        @Override public void onBackPressed() { say("intercepted"); super.onBackPressed(); }
      }.show());
    }`, 'Activity', 'import android.app.*;'), 26)))
  draw()
  assert.ok(tap('Ask').includes('Discard draft?'))
  guest.back()
  let labels = draw()
  assert.ok(labels.includes('cancelled') && !labels.includes('Discard draft?'))
  assert.equal(guest.finished(), false)
  tap('Force')
  guest.back()
  assert.ok(draw().includes('Discard draft?'))
  assert.equal(guest.finished(), false)
  assert.ok(tap('Discard').includes('discarded'))
  assert.ok(tap('Custom').includes('Custom body'))
  guest.back()
  labels = draw()
  assert.ok(labels.includes('intercepted') && !labels.includes('Custom body'))
  guest.back()
  assert.equal(guest.finished(), true)
})

test('ViewPager2 pages by swipe and setCurrentItem, clamps at both ends, and stops when input is disabled', sdkTest, t => {
  const { draw, tap, swipe } = drive(t, runtime(compileWithLibraries(page(`
    ViewPager2 pager;
    int calls;
    static class Holder extends RecyclerView.ViewHolder { Holder(View v) { super(v); } }
    void build() {
      button("Last", v -> pager.setCurrentItem(2));
      button("Freeze", v -> pager.setUserInputEnabled(false));
      pager = new ViewPager2(this);
      pager.setAdapter(new RecyclerView.Adapter<Holder>() {
        @Override public Holder onCreateViewHolder(ViewGroup parent, int type) {
          TextView text = new TextView(Probe.this);
          text.setLayoutParams(new ViewGroup.LayoutParams(-1, -1));
          return new Holder(text);
        }
        @Override public void onBindViewHolder(Holder holder, int i) { ((TextView) holder.itemView).setText("Page " + (i + 1)); }
        @Override public int getItemCount() { return 3; }
      });
      pager.registerOnPageChangeCallback(new ViewPager2.OnPageChangeCallback() {
        @Override public void onPageSelected(int i) { say("selected " + i + " of " + ++calls); }
      });
      root.addView(pager, new LinearLayout.LayoutParams(-1, 900));
    }`, 'Activity', 'import androidx.recyclerview.widget.RecyclerView; import androidx.viewpager2.widget.ViewPager2;'))))
  const pageOf = labels => labels.filter(text => /^Page \d$/.test(text)).join()
  assert.equal(pageOf(draw()), 'Page 1')
  const left = () => swipe(900, 900, 200, 910), right = () => swipe(200, 900, 900, 910)
  assert.equal(pageOf(right()), 'Page 1', 'no page before the first')
  let labels = left()
  assert.equal(pageOf(labels), 'Page 2')
  assert.ok(labels.includes('selected 1 of 1'))
  labels = tap('Last')
  assert.equal(pageOf(labels), 'Page 3')
  assert.ok(labels.includes('selected 2 of 2'))
  assert.equal(pageOf(left()), 'Page 3', 'no page after the last')
  assert.equal(pageOf(right()), 'Page 2')
  tap('Freeze')
  assert.equal(pageOf(right()), 'Page 2')
})

const androidxAuth = page(`
  BiometricPrompt prompt;
  void build() {
    say("can=" + BiometricManager.from(this).canAuthenticate(15));
    prompt = new BiometricPrompt(this, getMainExecutor(), new BiometricPrompt.AuthenticationCallback() {
      @Override public void onAuthenticationError(int code, CharSequence message) { say("error " + code + " " + message); }
      @Override public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) { say("ok " + result.getAuthenticationType()); }
      @Override public void onAuthenticationFailed() { say("mismatch"); }
    });
    button("Unlock", v -> prompt.authenticate(new BiometricPrompt.PromptInfo.Builder()
      .setTitle("Vault").setSubtitle("Confirm it is you").setNegativeButtonText("Use PIN").build()));
    button("Stop", v -> prompt.cancelAuthentication());
  }`, 'FragmentActivity', 'import androidx.biometric.*; import androidx.fragment.app.FragmentActivity;')

test('AndroidX BiometricPrompt waits for the shell, stays open after a mismatch, and maps each outcome', sdkTest, t => {
  const { guest, draw, tap } = drive(t, runtime(compileWithLibraries(androidxAuth)))
  guest.setBiometrics(true)
  assert.ok(draw().includes('can=0'))
  assert.equal(guest.pendingBiometric(), undefined)
  tap('Unlock')
  const request = guest.pendingBiometric()
  assert.deepEqual({ ...request, id: 0 }, { id: 0, title: 'Vault', subtitle: 'Confirm it is you', description: '', negative: 'Use PIN' })
  assert.equal(guest.biometricResult(request.id + 1, 'matched'), false, 'a stale reply is ignored')
  assert.equal(guest.biometricResult(request.id, 'failed'), true)
  assert.ok(draw().includes('mismatch'))
  assert.equal(guest.pendingBiometric().id, request.id)
  assert.equal(guest.biometricResult(request.id, 'matched'), true)
  assert.ok(draw().includes('ok 2'))
  assert.equal(guest.pendingBiometric(), undefined)
  assert.equal(guest.biometricResult(request.id, 'matched'), false, 'one success per request')

  tap('Unlock')
  guest.biometricResult(guest.pendingBiometric().id, 'cancelled')
  assert.ok(draw().includes('error 13 Use PIN'))
  tap('Unlock')
  assert.ok(tap('Stop').includes('error 5 Authentication canceled'))
  assert.equal(guest.pendingBiometric(), undefined)
  guest.setBiometrics(false)
  assert.ok(tap('Unlock').includes('error 11 No biometrics enrolled'))
  assert.equal(guest.pendingBiometric(), undefined)
})

test('the Android session announces each prompt to the shell and delivers its answer', sdkTest, t => {
  const { outputFiles } = buildSync({ entryPoints: ['web/dex.ts'], bundle: true, format: 'iife', globalName: 'ui', write: false })
  const context = new Proxy({ measureText: text => ({ width: text.length * 10 }) }, { get: (o, key) => o[key] ?? (() => {}) })
  const timers = new Map()
  const realm = {
    queueMicrotask, performance, TextEncoder, TextDecoder,
    setTimeout: (run, delay) => { timers.set(run, delay); return run }, clearTimeout: id => timers.delete(id),
    document: { createElement: () => ({ getContext: () => context, setAttribute() {}, remove() {} }) },
  }
  const { dexActivity } = runInNewContext(outputFiles[0].text + ';ui', realm)
  const logs = []
  const session = dexActivity({
    app: { id: 'vault', title: 'Vault', bundle: 'test.vault', version: '1', source: '', engine: 'APK', targets: ['android'], android: { activity: 'Probe', permissions: [], target: 35 } },
    device: byId.get('pixel-7'), display: phone, dark: false, mount: { append() {} }, frame() {}, source() {}, ready() {}, home() {}, notice() {},
    log: (kind, data) => { if (kind.includes('biometrics')) logs.push([kind, data && { ...data }]) }, error: message => assert.fail(message),
  }, compileWithLibraries(androidxAuth))
  t.after(() => session.dispose())
  const shown = () => session.inspect().text
  const tap = label => {
    const { x, y, width, height } = session.inspect().controls.find(c => c.label === label)
    session.touch('down', { x: x + width / 2, y: y + height / 2 }); session.touch('up', { x: x + width / 2, y: y + height / 2 })
  }
  const answer = value => session.event('biometrics', JSON.stringify(value))
  const prompts = () => logs.splice(0).map(([kind, data]) => [kind.split('.').at(-1), data?.title, data?.reason, data?.negative])
  const asked = ['prompt', 'Vault', 'Confirm it is you', 'Use PIN']
  session.event('configuration', JSON.stringify({ biometricsEnrolled: true }))
  tap('Unlock')
  assert.deepEqual(prompts(), [asked])
  answer({ matched: false })
  assert.ok(shown().includes('mismatch'))
  assert.deepEqual(prompts(), [], 'the failed state stays visible first')
  const [retry] = [...timers].find(([, delay]) => delay === 1800)
  timers.delete(retry); retry()
  assert.deepEqual(prompts(), [asked], 'Android leaves the sheet open after a mismatch')
  answer({ matched: true })
  assert.ok(shown().includes('ok 2'))
  tap('Unlock'); answer({ cancelled: true })
  assert.ok(shown().includes('error 13 Use PIN'))
  tap('Unlock'); prompts()
  session.restart()
  assert.deepEqual(prompts(), [['dismiss', undefined, undefined, undefined]], 'a restart takes its sheet away')
  answer({ matched: true })
  assert.ok(!shown().includes('ok 2'))
})

test('the platform BiometricPrompt supports its manager, negative button, CancellationSignal and result type', sdkTest, t => {
  const { guest, draw, tap } = drive(t, runtime(compileJava(page(`
    CancellationSignal signal;
    void build() {
      BiometricManager manager = getSystemService(BiometricManager.class);
      say("can=" + manager.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG) + " same=" + (manager == getSystemService("biometric")));
      button("Pay", v -> {
        signal = new CancellationSignal();
        signal.setOnCancelListener(() -> root.setTag("signalled"));
        new BiometricPrompt.Builder(this).setTitle("Pay $4").setDescription("Card 1234")
          .setNegativeButton("Not now", getMainExecutor(), (d, which) -> say("negative " + which))
          .build().authenticate(signal, getMainExecutor(), new BiometricPrompt.AuthenticationCallback() {
            @Override public void onAuthenticationError(int code, CharSequence message) { say("error " + code + " " + root.getTag()); }
            @Override public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) { say("paid " + (result.getCryptoObject() == null)); }
          });
      });
      button("Abort", v -> signal.cancel());
      button("Tag", v -> say("tag=" + root.getTag()));
    }`, 'Activity', 'import android.hardware.biometrics.*; import android.os.CancellationSignal;'), 30)))
  guest.setBiometrics(true)
  assert.ok(draw().includes('can=0 same=true'))
  tap('Pay')
  assert.equal(guest.pendingBiometric().title, 'Pay $4')
  assert.equal(guest.pendingBiometric().description, 'Card 1234')
  guest.biometricResult(guest.pendingBiometric().id, 'matched')
  assert.ok(draw().includes('paid true'))
  tap('Pay')
  guest.biometricResult(guest.pendingBiometric().id, 'cancelled')
  assert.ok(draw().includes('negative -2'))
  tap('Pay')
  assert.ok(tap('Abort').some(text => text.startsWith('error 5')))
  assert.equal(guest.pendingBiometric(), undefined)
  assert.ok(tap('Tag').includes('tag=signalled'))
})

test('ACTION_IMAGE_CAPTURE asks the host for one image and returns a decoded thumbnail, or RESULT_CANCELED', sdkTest, t => {
  const dex = compileJava(page(`
    void build() {
      button("Snap", v -> startActivityForResult(new Intent(MediaStore.ACTION_IMAGE_CAPTURE), 7));
    }
    @Override protected void onActivityResult(int request, int result, Intent data) {
      Bitmap shot = data == null || data.getExtras() == null ? null : (Bitmap) data.getExtras().get("data");
      say(request + ":" + result + ":" + (shot == null ? "none" : shot.getWidth() + "x" + shot.getHeight()));
    }`, 'Activity', 'import android.content.Intent; import android.graphics.Bitmap; import android.provider.MediaStore;'), 26)
  const { guest, draw, tap } = drive(t, runtime(dex))
  draw()
  tap('Snap')
  const first = guest.pendingPicker()
  assert.equal(first.kind, 'media')
  assert.equal(first.limit, 1)
  assert.deepEqual(first.accept, ['image/*'])
  assert.equal(guest.pickerResult(first.id, []), true)
  assert.ok(draw().includes('7:0:none'))
  tap('Snap')
  const png = encode({ width: 12, height: 8, data: new Uint8Array(12 * 8 * 4).fill(200), channels: 4 })
  assert.equal(guest.pickerResult(guest.pendingPicker().id, [{ name: 'shot.png', type: 'image/png', bytes: new Uint8Array(png) }]), true)
  assert.ok(draw().includes('7:-1:12x8'))
})
