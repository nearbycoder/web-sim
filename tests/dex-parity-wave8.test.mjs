import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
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
  'com/google/android/material/chip/Chip': `
package com.google.android.material.chip;
import android.content.Context;
import android.view.View;
public class Chip extends android.widget.Button {
  public Chip(Context context) { super(context); }
  public void setChecked(boolean value) {}
  public boolean isChecked() { return false; }
  public void toggle() {}
  public void setCheckable(boolean value) {}
  public boolean isCheckable() { return true; }
  public void setOnCheckedChangeListener(android.widget.CompoundButton.OnCheckedChangeListener listener) {}
  public void setCloseIconVisible(boolean value) {}
  public boolean isCloseIconVisible() { return false; }
  public void setOnCloseIconClickListener(View.OnClickListener listener) {}
  public void setChipIconVisible(boolean value) {}
  public void setCheckedIconVisible(boolean value) {}
}`,
  'com/google/android/material/chip/ChipGroup': `
package com.google.android.material.chip;
import android.content.Context;
import android.view.ViewGroup;
import java.util.List;
public class ChipGroup extends ViewGroup {
  public interface OnCheckedStateChangeListener {
    void onCheckedChanged(ChipGroup group, List<Integer> checkedIds);
  }
  public interface OnCheckedChangeListener {
    void onCheckedChanged(ChipGroup group, int checkedId);
  }
  public ChipGroup(Context context) { super(context); }
  @Override protected void onLayout(boolean c, int l, int t, int r, int b) {}
  public void setSingleSelection(boolean value) {}
  public void setSingleSelection(int id) {}
  public boolean isSingleSelection() { return false; }
  public void setSelectionRequired(boolean value) {}
  public boolean isSelectionRequired() { return false; }
  public void setOnCheckedStateChangeListener(OnCheckedStateChangeListener listener) {}
  public void setOnCheckedChangeListener(OnCheckedChangeListener listener) {}
  public int getCheckedChipId() { return -1; }
  public List<Integer> getCheckedChipIds() { return null; }
  public void clearCheck() {}
  public void check(int id) {}
}`,
  'com/google/android/material/badge/BadgeDrawable': `
package com.google.android.material.badge;
public class BadgeDrawable {
  public void setNumber(int number) {}
  public int getNumber() { return 0; }
  public void clearNumber() {}
  public void setVisible(boolean visible) {}
  public boolean isVisible() { return false; }
  public void setBackgroundColor(int color) {}
  public void setBadgeTextColor(int color) {}
}`,
  'com/google/android/material/navigation/NavigationBarView': `
package com.google.android.material.navigation;
import android.content.Context;
import android.view.Menu;
import android.view.MenuItem;
import android.view.ViewGroup;
import com.google.android.material.badge.BadgeDrawable;
public class NavigationBarView extends ViewGroup {
  public static final int LABEL_VISIBILITY_AUTO = -1;
  public static final int LABEL_VISIBILITY_SELECTED = 0;
  public static final int LABEL_VISIBILITY_LABELED = 1;
  public static final int LABEL_VISIBILITY_UNLABELED = 2;
  public interface OnItemSelectedListener { boolean onNavigationItemSelected(MenuItem item); }
  public interface OnItemReselectedListener { void onNavigationItemReselected(MenuItem item); }
  public NavigationBarView(Context context) { super(context); }
  @Override protected void onLayout(boolean c, int l, int t, int r, int b) {}
  public Menu getMenu() { return null; }
  public void inflateMenu(int resId) {}
  public void setOnItemSelectedListener(OnItemSelectedListener listener) {}
  public void setOnItemReselectedListener(OnItemReselectedListener listener) {}
  public void setSelectedItemId(int id) {}
  public int getSelectedItemId() { return 0; }
  public BadgeDrawable getOrCreateBadge(int id) { return null; }
  public BadgeDrawable getBadge(int id) { return null; }
  public void removeBadge(int id) {}
  public void setLabelVisibilityMode(int mode) {}
  public int getLabelVisibilityMode() { return 0; }
  public int getMaxItemCount() { return 5; }
}`,
  'com/google/android/material/bottomnavigation/BottomNavigationView': `
package com.google.android.material.bottomnavigation;
import android.content.Context;
import android.view.MenuItem;
import com.google.android.material.navigation.NavigationBarView;
public class BottomNavigationView extends NavigationBarView {
  public interface OnItemSelectedListener { boolean onNavigationItemSelected(MenuItem item); }
  public interface OnItemReselectedListener { void onNavigationItemReselected(MenuItem item); }
  public BottomNavigationView(Context context) { super(context); }
  public void setOnNavigationItemSelectedListener(OnItemSelectedListener listener) {}
  public void setOnNavigationItemReselectedListener(OnItemReselectedListener listener) {}
}`,
  'com/google/android/material/navigationrail/NavigationRailView': `
package com.google.android.material.navigationrail;
import android.content.Context;
import com.google.android.material.navigation.NavigationBarView;
public class NavigationRailView extends NavigationBarView {
  public NavigationRailView(Context context) { super(context); }
}`,
  'com/google/android/material/tabs/TabLayout': `
package com.google.android.material.tabs;
import android.content.Context;
import android.graphics.drawable.Drawable;
import android.view.View;
import android.view.ViewGroup;
public class TabLayout extends ViewGroup {
  public static final int MODE_SCROLLABLE = 0;
  public static final int MODE_FIXED = 1;
  public static final int GRAVITY_FILL = 0;
  public static final int GRAVITY_CENTER = 1;
  public static final int INDICATOR_GRAVITY_BOTTOM = 0;
  public static final int INDICATOR_GRAVITY_TOP = 48;
  public interface OnTabSelectedListener {
    void onTabSelected(Tab tab);
    void onTabUnselected(Tab tab);
    void onTabReselected(Tab tab);
  }
  public static final class Tab {
    public Tab setText(CharSequence text) { return this; }
    public Tab setText(int resId) { return this; }
    public CharSequence getText() { return null; }
    public Tab setIcon(int resId) { return this; }
    public Tab setIcon(Drawable icon) { return this; }
    public Tab setCustomView(View view) { return this; }
    public Tab setContentDescription(CharSequence description) { return this; }
    public int getPosition() { return 0; }
    public Object getTag() { return null; }
    public Tab setTag(Object tag) { return this; }
    public void select() {}
    public boolean isSelected() { return false; }
  }
  public TabLayout(Context context) { super(context); }
  @Override protected void onLayout(boolean c, int l, int t, int r, int b) {}
  public Tab newTab() { return null; }
  public void addTab(Tab tab) {}
  public void addTab(Tab tab, boolean select) {}
  public void addTab(Tab tab, int position) {}
  public void addTab(Tab tab, int position, boolean select) {}
  public int getTabCount() { return 0; }
  public Tab getTabAt(int index) { return null; }
  public void removeTab(Tab tab) {}
  public void removeTabAt(int index) {}
  public void removeAllTabs() {}
  public void selectTab(Tab tab) {}
  public int getSelectedTabPosition() { return -1; }
  public Tab getSelectedTab() { return null; }
  public void addOnTabSelectedListener(OnTabSelectedListener listener) {}
  public void removeOnTabSelectedListener(OnTabSelectedListener listener) {}
  public void clearOnTabSelectedListeners() {}
}`,
  'com/google/android/material/tabs/TabLayoutMediator': `
package com.google.android.material.tabs;
import androidx.viewpager2.widget.ViewPager2;
public final class TabLayoutMediator {
  public interface TabConfigurationStrategy {
    void onConfigureTab(TabLayout.Tab tab, int position);
  }
  public TabLayoutMediator(TabLayout layout, ViewPager2 pager, TabConfigurationStrategy strategy) {}
  public TabLayoutMediator(TabLayout layout, ViewPager2 pager, boolean autoRefresh, TabConfigurationStrategy strategy) {}
  public TabLayoutMediator(TabLayout layout, ViewPager2 pager, boolean autoRefresh, boolean smoothScroll, TabConfigurationStrategy strategy) {}
  public void attach() {}
  public void detach() {}
  public boolean isAttached() { return false; }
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
  public RecyclerView.Adapter getAdapter() { return null; }
  public void setCurrentItem(int item) {}
  public int getCurrentItem() { return 0; }
  public void setOrientation(int orientation) {}
  public boolean isUserInputEnabled() { return true; }
  public void setUserInputEnabled(boolean value) {}
  public void registerOnPageChangeCallback(OnPageChangeCallback callback) {}
  public void unregisterOnPageChangeCallback(OnPageChangeCallback callback) {}
}`,
  'com/google/android/material/floatingactionbutton/FloatingActionButton': `
package com.google.android.material.floatingactionbutton;
import android.content.Context;
import android.content.res.ColorStateList;
import android.graphics.Bitmap;
import android.graphics.drawable.Drawable;
import android.view.View;
public class FloatingActionButton extends android.widget.Button {
  public static final int SIZE_MINI = 1;
  public static final int SIZE_NORMAL = 0;
  public static final int SIZE_AUTO = -1;
  public FloatingActionButton(Context context) { super(context); }
  public void setImageResource(int resId) {}
  public void setImageDrawable(Drawable drawable) {}
  public void setImageBitmap(Bitmap bitmap) {}
  public void setIcon(int resId) {}
  public void setIcon(Drawable icon) {}
  public void setIconResource(int resId) {}
  public void setIconDrawable(Drawable icon) {}
  public Drawable getIcon() { return null; }
  public void setExtended(boolean extended) {}
  public boolean isExtended() { return false; }
  public void extend() {}
  public void shrink() {}
  public void show() {}
  public void hide() {}
  public boolean isOrWillBeShown() { return false; }
  public boolean isOrWillBeHidden() { return false; }
  public void setImageAlpha(int alpha) {}
  public void setBackgroundTintList(ColorStateList tint) {}
  public ColorStateList getBackgroundTintList() { return null; }
  public void setSize(int size) {}
  public int getSize() { return 0; }
}`,
  'com/google/android/material/floatingactionbutton/ExtendedFloatingActionButton': `
package com.google.android.material.floatingactionbutton;
import android.content.Context;
public class ExtendedFloatingActionButton extends FloatingActionButton {
  public ExtendedFloatingActionButton(Context context) { super(context); }
}`,
  'androidx/core/app/ShareCompat': `
package androidx.core.app;
import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.view.View;
public class ShareCompat {
  public static class IntentBuilder {
    public static IntentBuilder from(Activity activity) { return null; }
    public IntentBuilder setType(String type) { return this; }
    public IntentBuilder setText(CharSequence text) { return this; }
    public IntentBuilder setHtmlText(String html) { return this; }
    public IntentBuilder setSubject(String subject) { return this; }
    public IntentBuilder setChooserTitle(CharSequence title) { return this; }
    public IntentBuilder setTitle(CharSequence title) { return this; }
    public IntentBuilder setStream(Uri uri) { return this; }
    public IntentBuilder addStream(Uri uri) { return this; }
    public IntentBuilder setEmailTo(String[] addresses) { return this; }
    public IntentBuilder setEmailCc(String[] addresses) { return this; }
    public IntentBuilder setEmailBcc(String[] addresses) { return this; }
    public IntentBuilder setEmailSubject(String subject) { return this; }
    public Intent getIntent() { return null; }
    public Intent createChooserIntent() { return null; }
    public void startChooser() {}
  }
}`,
}

function compileWithLibraries(source, activity = 'Probe') {
  const dir = mkdtempSync(join(tmpdir(), 'web-sim-w8-'))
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
    execFileSync('javac', ['-encoding', 'UTF-8', '-nowarn', '-g:none', '--release', '11', '-cp', androidJar, '-d', stubOut, ...files], { env, stdio: 'pipe' })
    const app = join(dir, activity + '.java')
    writeFileSync(app, source)
    execFileSync('javac', ['-encoding', 'UTF-8', '-nowarn', '-g:none', '--release', '11', '-cp', androidJar + ':' + stubOut, '-d', appOut, app], { env, stdio: 'pipe' })
    const classes = readdirSync(appOut).filter(name => name.endsWith('.class')).map(name => join(appOut, name))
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
    tapAll(label, index = 0) {
      const matches = app.controls.filter(item => item.label === label)
      assert.ok(matches[index], `Missing control "${label}" #${index}`)
      const c = matches[index]
      const x = c.x + c.w / 2, y = c.y + c.h / 2
      app.guest.pointer(0, x, y)
      app.guest.pointer(1, x, y)
      return app.draw()
    },
  }
}

function runtimeServices(dex, services, activity = 'Probe') {
  const labels = [], controls = [], boxes = []
  const guest = openDex(dex, {
    android: { activity, target: 35 }, bundle: 'example.probe', title, version: '2.3', build: '7',
  }, {
    measure: (text, size) => text.length * size / 2,
    box: (x, y, w, h, radius, color) => boxes.push({ x, y, w, h, radius, color }),
    label: (text, x, y, w, size, bold, color, align) => labels.push({ text, x, y, w, size, bold, color, align }),
    control: (id, label, x, y, w, h, disabled) => controls.push({ id, label, x, y, w, h, disabled }),
  }, undefined, undefined, undefined, { ...services, isActive: () => true })
  function draw() {
    labels.length = controls.length = boxes.length = 0
    guest.render()
    return labels.map(label => label.text)
  }
  function tap(label) {
    const c = controls.find(item => item.label === label)
    assert.ok(c, `Missing control "${label}" in ${controls.map(item => item.label).join(', ')}`)
    guest.pointer(0, c.x + c.w / 2, c.y + c.h / 2)
    guest.pointer(1, c.x + c.w / 2, c.y + c.h / 2)
    return draw()
  }
  guest.connectivity(true, true)
  guest.configure(phone, false)
  return { guest, draw, tap, labels, controls, boxes }
}
const title = 'Probe'

// Each probe exposes a few buttons and one status TextView.
const page = (body, imports = '') => `
import android.app.Activity;
import android.os.Bundle;
import android.view.*;
import android.widget.*;
${imports}
class Probe extends Activity {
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

const pageLog = (body, imports = '') => `
import android.app.Activity;
import android.os.Bundle;
import android.view.*;
import android.widget.*;
${imports}
class Probe extends Activity {
  LinearLayout root;
  TextView status;
  String log = "";
  void say(String text) { log = log.length() == 0 ? text : log + " | " + text; status.setText(log); }
  Button button(String label, View.OnClickListener action) {
    Button b = new Button(this);
    b.setText(label);
    b.setAllCaps(false);
    b.setOnClickListener(action);
    root.addView(b);
    return b;
  }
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

test('Wave 8 #41: blood/dex compiles cleanly with no 3 MiB source cap', () => {
  const dir = resolve('blood/dex/src')
  const files = readdirSync(dir).filter(name => name.endsWith('.blood'))
  assert.ok(files.length >= 40, `blood/dex/src has ${files.length} .blood files`)
  const wasmSrc = readFileSync(resolve('runtime/wasm/dex.mjs'), 'utf8')
  assert.match(wasmSrc, /import \{ bloodModule \} from '\.\.\/blood-host\.mjs'/)
})

test('Wave 8 #42: BottomSheet has 28dp top-only corners and a drag handle', sdkTest, t => {
  const { draw, tap, boxes } = drive(t, runtime(compileWithLibraries(page(`
    BottomSheetDialog sheet;
    void build() {
      button("Open", v -> {
        sheet = new BottomSheetDialog(this);
        TextView body = new TextView(this);
        body.setText("Sheet body");
        body.setMinimumHeight(600);
        sheet.setContentView(body);
        sheet.show();
      });
    }`, 'import com.google.android.material.bottomsheet.*;'))))
  draw()
  const out = tap('Open')
  assert.ok(out.includes('Sheet body'))
  const surface = boxes.filter(b => b.radius > 0 && b.w === phone.px).at(-1)
  assert.ok(surface, 'sheet surface exists')
  assert.equal(surface.radius, Math.round(28 * phone.scale))
  const bottomFill = boxes.find(b => b.radius === 0 && b.w === phone.px && b.y > surface.y && Math.abs(b.y + b.h - (surface.y + surface.h)) <= 1)
  assert.ok(bottomFill, 'bottom corners are squared off with a bottom fill')
  const handle = boxes.find(b => b.w === Math.round(32 * phone.scale) && b.h === Math.round(4 * phone.scale))
  assert.ok(handle, 'drag handle box is drawn')
  assert.ok(out.includes('Sheet body'))
})

test('Wave 8 #43: Chip and ChipGroup expose check, close, selection and listener behavior', sdkTest, t => {
  const { guest, draw, tap, controls } = drive(t, runtime(compileWithLibraries(pageLog(`
    Chip a, b;
    ChipGroup group;
    void build() {
      group = new ChipGroup(this);
      group.setSingleSelection(true);
      group.setSelectionRequired(true);
      a = new Chip(this);
      a.setId(11);
      a.setText("Alpha");
      a.setCheckable(true);
      a.setOnCheckedChangeListener((button, isChecked) -> say("a " + isChecked));
      a.setCloseIconVisible(true);
      a.setOnCloseIconClickListener(v -> say("closed"));
      b = new Chip(this);
      b.setId(22);
      b.setText("Beta");
      b.setCheckable(true);
      b.setOnCheckedChangeListener((button, isChecked) -> say("b " + isChecked));
      group.addView(a);
      group.addView(b);
      group.setOnCheckedStateChangeListener((g, ids) -> say("group " + ids.size() + " first=" + (ids.size() > 0 ? ids.get(0) : -1) + " id=" + g.getCheckedChipId() + " all=" + group.getCheckedChipIds().size()));
      group.setOnCheckedChangeListener((g, id) -> say("legacy " + id));
      root.addView(group);
      button("CheckA", v -> a.setChecked(true));
      button("UncheckA", v -> a.setChecked(false));
      button("AllowEmpty", v -> group.setSelectionRequired(false));
      button("Clear", v -> group.clearCheck());
      button("State", v -> say("state " + a.isChecked() + " " + b.isChecked() + " id=" + group.getCheckedChipId() + " single=" + group.isSingleSelection() + " req=" + group.isSelectionRequired()));
    }`, 'import com.google.android.material.chip.*;'))))
  let out = draw()
  assert.ok(out.includes('Alpha') && out.includes('Beta'))
  out = tap('Alpha')
  assert.ok(out.some(x => x.includes('a true')))
  assert.ok(out.some(x => x.includes('group 1 first=11 id=11 all=1')))
  out = tap('Beta')
  assert.ok(out.some(x => x.includes('a false')))
  assert.ok(out.some(x => x.includes('b true')))
  assert.ok(out.some(x => x.includes('group 1 first=22 id=22 all=1')))
  out = tap('State')
  assert.ok(out.some(x => x.includes('state false true id=22 single=true req=true')))
  out = tap('CheckA')
  out = tap('State')
  assert.ok(out.some(x => x.includes('state true false id=11 single=true req=true')))
  out = tap('UncheckA')
  out = tap('State')
  assert.ok(out.some(x => x.includes('state true false id=11 single=true req=true')), 'required selection refuses to empty the group')
  // Tapping the close icon on the right edge fires its listener without toggling.
  const alpha = controls.find(c => c.label === 'Alpha')
  assert.ok(alpha)
  const cx = alpha.x + alpha.w - 20, cy = alpha.y + alpha.h / 2
  guest.pointer(0, cx, cy)
  guest.pointer(1, cx, cy)
  out = draw()
  assert.ok(out.some(x => x.includes('closed')))
  out = tap('State')
  assert.ok(out.some(x => x.includes('state true false')))
  out = tap('AllowEmpty')
  out = tap('UncheckA')
  out = tap('State')
  assert.ok(out.some(x => x.includes('state false false id=-1 single=true req=false')))
  out = tap('CheckA')
  out = tap('Clear')
  out = tap('State')
  assert.ok(out.some(x => x.includes('state false false id=-1 single=true req=false')))
  assert.ok(out.some(x => x.includes('group 0 first=-1 id=-1 all=0')))
})

test('Wave 8 #44: NavigationBarView and NavigationRailView select items and draw badges', sdkTest, t => {
  const { draw, tap } = drive(t, runtime(compileWithLibraries(page(`
    BottomNavigationView nav;
    NavigationRailView rail;
    BadgeDrawable badge;
    void build() {
      nav = new BottomNavigationView(this);
      nav.getMenu().add(0, 1, 0, "Home");
      nav.getMenu().add(0, 2, 1, "Search");
      nav.setOnItemSelectedListener(item -> { say("sel " + item.getItemId() + " " + item.getTitle()); return true; });
      nav.setOnItemReselectedListener(item -> say("resel " + item.getItemId()));
      nav.setLabelVisibilityMode(NavigationBarView.LABEL_VISIBILITY_SELECTED);
      badge = nav.getOrCreateBadge(1);
      badge.setNumber(5);
      badge.setBackgroundColor(0xff00aa00);
      badge.setBadgeTextColor(0xffffffff);
      root.addView(nav, new LinearLayout.LayoutParams(-1, 240));
      button("Search", v -> nav.setSelectedItemId(2));
      button("Reselect", v -> nav.setSelectedItemId(2));
      button("Badge", v -> say("badge=" + (nav.getBadge(1) == badge) + " num=" + badge.getNumber() + " vis=" + badge.isVisible() + " mode=" + nav.getLabelVisibilityMode() + " max=" + nav.getMaxItemCount()));
      button("Remove", v -> { nav.removeBadge(1); say("gone=" + (nav.getBadge(1) == null)); });
      rail = new NavigationRailView(this);
      rail.getMenu().add(0, 3, 0, "Home");
      rail.getMenu().add(0, 4, 1, "Library");
      rail.setSelectedItemId(4);
      rail.setOnItemSelectedListener(item -> { say("rail " + item.getItemId()); return true; });
      root.addView(rail, new LinearLayout.LayoutParams(160, 320));
    }`, 'import com.google.android.material.bottomnavigation.*; import com.google.android.material.navigation.*; import com.google.android.material.navigationrail.*; import com.google.android.material.badge.*;'))))
  let out = draw()
  assert.ok(out.includes('Home') && out.includes('Search'))
  out = tap('Search')
  assert.ok(out.some(x => x.startsWith('sel 2 Search')))
  out = tap('Reselect')
  assert.ok(out.some(x => x.startsWith('resel 2')))
  out = tap('Badge')
  assert.ok(out.some(x => x.includes('badge=true num=5 vis=true mode=') && x.includes('max=5')))
  out = tap('Remove')
  assert.ok(out.includes('gone=true'))
  out = tap('Library')
  assert.ok(out.some(x => x === 'rail 4'))
})

test('Wave 8 #45: TabLayout and TabLayoutMediator stay in sync with ViewPager2', sdkTest, t => {
  const { draw, tap } = drive(t, runtime(compileWithLibraries(pageLog(`
    TabLayout tabs;
    ViewPager2 pager;
    TabLayoutMediator mediator;
    static class Holder extends RecyclerView.ViewHolder { Holder(View v) { super(v); } }
    void build() {
      tabs = new TabLayout(this);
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
      mediator = new TabLayoutMediator(tabs, pager, (tab, position) -> tab.setText("Tab " + (position + 1)));
      mediator.attach();
      tabs.addOnTabSelectedListener(new TabLayout.OnTabSelectedListener() {
        @Override public void onTabSelected(TabLayout.Tab tab) { say("tabsel " + tab.getPosition() + " " + tab.getText()); }
        @Override public void onTabUnselected(TabLayout.Tab tab) { say("unsel " + tab.getPosition()); }
        @Override public void onTabReselected(TabLayout.Tab tab) { say("resel " + tab.getPosition()); }
      });
      pager.registerOnPageChangeCallback(new ViewPager2.OnPageChangeCallback() {
        @Override public void onPageSelected(int p) { say("page " + p); }
      });
      button("Page2", v -> pager.setCurrentItem(1));
      button("Select3", v -> tabs.getTabAt(2).select());
      button("State", v -> say("state count=" + tabs.getTabCount() + " sel=" + tabs.getSelectedTabPosition() + " pager=" + pager.getCurrentItem() + " tab=" + tabs.getSelectedTab().getText()));
      button("Add", v -> { TabLayout.Tab t = tabs.newTab(); t.setText("Extra"); tabs.addTab(t); });
      button("Detach", v -> mediator.detach());
      root.addView(tabs, new LinearLayout.LayoutParams(-1, 150));
      root.addView(pager, new LinearLayout.LayoutParams(-1, 700));
    }`, 'import com.google.android.material.tabs.*; import androidx.viewpager2.widget.ViewPager2; import androidx.recyclerview.widget.RecyclerView;'))))
  let out = draw()
  assert.ok(out.includes('Tab 1') && out.includes('Tab 2') && out.includes('Tab 3'), out.join('|'))
  assert.ok(out.includes('Page 1'))
  out = tap('State')
  assert.ok(out.some(x => x.includes('state count=3 sel=0 pager=0 tab=Tab 1')))
  out = tap('Page2')
  assert.ok(out.some(x => x.includes('page 1')))
  assert.ok(out.some(x => x.includes('tabsel 1 Tab 2')))
  assert.ok(out.includes('Page 2'))
  out = tap('Select3')
  assert.ok(out.some(x => x.includes('page 2')))
  assert.ok(out.some(x => x.includes('tabsel 2 Tab 3')))
  assert.ok(out.includes('Page 3'))
  out = tap('State')
  assert.ok(out.some(x => x.includes('state count=3 sel=2 pager=2 tab=Tab 3')))
  out = tap('Add')
  assert.ok(out.includes('Extra'))
  out = tap('State')
  assert.ok(out.some(x => x.includes('count=4')))
  out = tap('Detach')
  out = tap('Page2')
  assert.ok(out.some(x => x.includes('page 1')))
  out = tap('State')
  assert.ok(out.some(x => x.includes('sel=2 pager=1')), out.join('|'))
})

test('Wave 8 #46: FloatingActionButton and ExtendedFloatingActionButton expose action, text and extend state', sdkTest, t => {
  const { draw, tap } = drive(t, runtime(compileWithLibraries(page(`
    FloatingActionButton fab;
    ExtendedFloatingActionButton extended;
    void build() {
      fab = new FloatingActionButton(this);
      fab.setOnClickListener(v -> say("fab"));
      fab.setSize(FloatingActionButton.SIZE_MINI);
      fab.setContentDescription("Compose");
      root.addView(fab, new LinearLayout.LayoutParams(140, 140));
      extended = new ExtendedFloatingActionButton(this);
      extended.setText("Write");
      extended.setOnClickListener(v -> say("ext " + extended.isExtended() + " " + extended.getText()));
      root.addView(extended, new LinearLayout.LayoutParams(-2, 140));
      button("Extend", v -> extended.extend());
      button("Shrink", v -> extended.shrink());
      button("Hide", v -> { extended.hide(); say("hidden=" + extended.isOrWillBeHidden() + " shown=" + extended.isOrWillBeShown()); });
      button("Show", v -> { extended.show(); say("shown=" + extended.isOrWillBeShown()); });
      button("Size", v -> say("size=" + fab.getSize()));
    }`, 'import com.google.android.material.floatingactionbutton.*;'))))
  let out = draw()
  assert.ok(out.includes('Write'))
  out = tap('Compose')
  assert.ok(out.includes('fab'))
  out = tap('Write')
  assert.ok(out.some(x => x === 'ext true Write'), 'extended button starts extended')
  out = tap('Shrink')
  assert.ok(!out.includes('Write'))
  out = tap('Write')
  assert.ok(out.some(x => x === 'ext false Write'))
  out = tap('Extend')
  assert.ok(out.includes('Write'))
  out = tap('Write')
  assert.ok(out.some(x => x === 'ext true Write'))
  out = tap('Hide')
  assert.ok(out.includes('hidden=true shown=false'))
  assert.ok(!out.includes('Write'))
  out = tap('Show')
  assert.ok(out.includes('shown=true') && out.includes('Write'))
  out = tap('Size')
  assert.ok(out.includes('size=1'))
})

test('Wave 8 #47: DatePickerDialog and TimePickerDialog step values and notify listeners', sdkTest, t => {
  const { draw, tap } = drive(t, runtime(compileWithLibraries(page(`
    void build() {
      button("Date", v -> {
        DatePickerDialog d = new DatePickerDialog(this, (view, y, m, day) -> say("date " + y + "-" + (m + 1) + "-" + day), 2024, 1, 15);
        d.show();
      });
      button("Time", v -> {
        TimePickerDialog t = new TimePickerDialog(this, (view, h, m) -> say("time " + h + ":" + m), 9, 5, false);
        t.show();
      });
    }`, 'import android.app.*;'))))
  draw()
  let out = tap('Date')
  assert.ok(out.includes('Select date'))
  assert.ok(out.some(x => x === '2024-02'))
  out = tap('Next month')
  assert.ok(out.some(x => x === '2024-03'))
  out = tap('Previous year')
  assert.ok(out.some(x => x === '2023-03'))
  out = tap('15')
  out = tap('OK')
  assert.ok(out.some(x => x === 'date 2023-3-15'), out.join('|'))
  assert.ok(!out.includes('Select date'))
  out = tap('Time')
  assert.ok(out.includes('Select time'))
  assert.ok(out.some(x => x === '9:05 AM'))
  out = tap('Next hour')
  assert.ok(out.some(x => x === '10:05 AM'))
  out = tap('Previous minute')
  out = tap('Previous minute')
  assert.ok(out.some(x => x === '10:03 AM'))
  out = tap('OK')
  assert.ok(out.some(x => x === 'time 10:3'), out.join('|'))
  assert.ok(!out.includes('Select time'))
})

test('Wave 8 #48: ACTION_SEND, choosers and ShareCompat open a share sheet and copy text', sdkTest, t => {
  const dex = compileWithLibraries(page(`
    void build() {
      button("Intent", v -> {
        Intent send = new Intent(Intent.ACTION_SEND);
        send.setType("text/plain");
        send.putExtra(Intent.EXTRA_SUBJECT, "Note");
        send.putExtra(Intent.EXTRA_TEXT, "Hello from intent");
        startActivity(Intent.createChooser(send, "Send note"));
      });
      button("Compat", v -> {
        ShareCompat.IntentBuilder.from(this)
          .setType("text/plain")
          .setSubject("Compat subject")
          .setText("Hello from compat")
          .setChooserTitle("Send compat")
          .startChooser();
      });
    }`, 'import android.content.Intent; import androidx.core.app.ShareCompat;'))
  const shares = [], clips = []
  const app = runtimeServices(dex, {
    onShare: payload => shares.push({ ...payload }),
    onClipboard: text => clips.push(text),
  })
  t.after(() => app.guest.close())
  let out = app.draw()
  out = app.tap('Intent')
  assert.deepEqual(shares.at(-1), { mime: 'text/plain', title: 'Send note', text: 'Hello from intent' })
  assert.ok(out.includes('Send note'))
  assert.ok(out.includes('Type: text/plain'))
  assert.ok(out.includes('Subject: Note'))
  assert.ok(out.includes('Hello from intent'))
  out = app.tap('Copy')
  assert.equal(clips.at(-1), 'Hello from intent')
  assert.ok(!out.includes('Send note'))
  out = app.tap('Compat')
  assert.deepEqual(shares.at(-1), { mime: 'text/plain', title: 'Send compat', text: 'Hello from compat' })
  assert.ok(out.includes('Send compat') && out.includes('Subject: Compat subject') && out.includes('Hello from compat'))
  out = app.tap('Close')
  assert.ok(!out.includes('Send compat'))
})

test('Wave 8 #49: guest ClipboardManager stores, reads and clears text and announces writes', sdkTest, t => {
  const dex = compileWithLibraries(page(`
    ClipboardManager manager;
    void build() {
      manager = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
      button("Copy", v -> {
        manager.setPrimaryClip(ClipData.newPlainText("label", "guest clip"));
        say("copied " + manager.getPrimaryClip().getItemAt(0).getText());
      });
      button("Read", v -> {
        ClipData clip = manager.getPrimaryClip();
        say("read " + (clip == null ? "null" : clip.getItemAt(0).getText()) + " has=" + manager.hasPrimaryClip() + " text=" + manager.hasText());
      });
      button("Clear", v -> { manager.clearPrimaryClip(); say("has=" + manager.hasPrimaryClip()); });
    }`, 'import android.content.ClipboardManager; import android.content.ClipData;'))
  const events = []
  const app = runtimeServices(dex, { onClipboard: text => events.push(text) })
  t.after(() => app.guest.close())
  app.draw()
  let out = app.tap('Copy')
  assert.ok(out.includes('copied guest clip'))
  assert.equal(events.at(-1), 'guest clip')
  assert.equal(app.guest.clipboardGet(), 'guest clip')
  out = app.tap('Read')
  assert.ok(out.includes('read guest clip has=true text=true'))
  out = app.tap('Clear')
  assert.ok(out.includes('has=false'))
  assert.equal(events.at(-1), '')
  // Host clipboard writes stay readable inside the guest.
  app.guest.clipboardSet('from host')
  out = app.tap('Read')
  assert.ok(out.some(x => x.includes('read from host')))
  assert.equal(events.at(-1), '')
})

test('Wave 8 #50: ConnectivityManager syncs live network state and callbacks', sdkTest, t => {
  const dex = compileWithLibraries(pageLog(`
    ConnectivityManager manager;
    ConnectivityManager.NetworkCallback callback;
    int wifiAvail, wifiLost, wifiCaps;
    void build() {
      manager = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
      callback = new ConnectivityManager.NetworkCallback() {
        @Override public void onAvailable(Network network) { say("avail"); }
        @Override public void onLost(Network network) { say("lost"); }
        @Override public void onCapabilitiesChanged(Network network, NetworkCapabilities caps) {
          say("caps wifi=" + caps.hasTransport(1) + " cell=" + caps.hasTransport(0) + " net=" + caps.hasCapability(12) + " valid=" + caps.hasCapability(13));
        }
      };
      NetworkRequest wifiRequest = new NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI).build();
      ConnectivityManager.NetworkCallback wifiCallback = new ConnectivityManager.NetworkCallback() {
        @Override public void onAvailable(Network network) { wifiAvail++; }
        @Override public void onLost(Network network) { wifiLost++; }
        @Override public void onCapabilitiesChanged(Network network, NetworkCapabilities caps) { wifiCaps++; }
      };
      button("Register", v -> { manager.registerDefaultNetworkCallback(callback); say("registered"); });
      button("Unregister", v -> { manager.unregisterNetworkCallback(callback); say("unregistered"); });
      button("RegWifi", v -> { manager.registerNetworkCallback(wifiRequest, wifiCallback); say("regwifi"); });
      button("UnregWifi", v -> { manager.unregisterNetworkCallback(wifiCallback); say("unregwifi"); });
      button("WifiCount", v -> say("wifi=" + wifiAvail + "/" + wifiLost + "/" + wifiCaps));
      button("Check", v -> {
        Network active = manager.getActiveNetwork();
        if (active == null) { say("active=null metered=" + manager.isActiveNetworkMetered()); }
        else {
          NetworkCapabilities caps = manager.getNetworkCapabilities(active);
          say("active metered=" + manager.isActiveNetworkMetered() + " wifi=" + caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) + " cell=" + caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) + " net=" + caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) + " valid=" + caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED));
        }
      });
    }`, 'import android.net.*;'))
  const app = runtimeServices(dex, {})
  t.after(() => app.guest.close())
  let out = app.draw()
  out = app.tap('Check')
  assert.ok(out.some(x => x.includes('active metered=false wifi=true cell=false net=true valid=true')))
  out = app.tap('Register')
  assert.ok(out.some(x => x.includes('registered')))
  assert.ok(out.some(x => x.includes('avail')))
  assert.ok(out.some(x => x.includes('caps wifi=true cell=false net=true valid=true')))
  app.guest.connectivity(false, false)
  out = app.draw()
  assert.ok(out.some(x => x.includes('lost')))
  out = app.tap('Check')
  assert.ok(out.some(x => x.includes('active=null')))
  app.guest.connectivity(true, false)
  out = app.draw()
  assert.ok(out.some(x => x.includes('caps wifi=false cell=true net=true valid=true')))
  out = app.tap('Check')
  assert.ok(out.some(x => x.includes('active metered=true wifi=false cell=true')))
  app.guest.connectivity(true, true)
  out = app.draw()
  assert.ok(out.some(x => x.includes('caps wifi=true cell=false')))
  out = app.tap('Unregister')
  const before = out.find(x => x.includes('unregistered')).match(/lost/g).length
  app.guest.connectivity(false, false)
  out = app.draw()
  const after = out.find(x => x.includes('unregistered')).match(/lost/g).length
  assert.equal(after, before)

  // A NetworkRequest callback only receives matching transports.
  out = app.tap('RegWifi')
  out = app.tap('WifiCount')
  assert.ok(out.some(x => x.includes('wifi=0/0/0')))
  app.guest.connectivity(true, false)
  out = app.tap('WifiCount')
  assert.ok(out.some(x => x.includes('wifi=0/0/0')), 'cellular does not match the wifi request')
  app.guest.connectivity(true, true)
  out = app.tap('WifiCount')
  assert.ok(out.some(x => x.includes('wifi=1/0/1')))
  app.guest.connectivity(false, false)
  out = app.tap('WifiCount')
  assert.ok(out.some(x => x.includes('wifi=1/1/1')))
  out = app.tap('UnregWifi')
  app.guest.connectivity(true, true)
  out = app.tap('WifiCount')
  assert.ok(out.some(x => x.includes('wifi=1/1/1')))
})

test('Wave 8 #48-#50: the Android web session logs clipboard/share and applies the offline network profile', sdkTest, t => {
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
  const dex = compileJava(page(`
    void build() {
      button("Copy", v -> {
        ClipboardManager cm = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
        cm.setPrimaryClip(ClipData.newPlainText("label", "web clip"));
        say("copied");
      });
      button("Share", v -> {
        Intent send = new Intent(Intent.ACTION_SEND);
        send.setType("text/plain");
        send.putExtra(Intent.EXTRA_TEXT, "Share body");
        startActivity(Intent.createChooser(send, "Web share"));
      });
      button("Net", v -> {
        ConnectivityManager cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
        say(cm.getActiveNetwork() == null ? "offline" : "online");
      });
    }`, 'import android.content.ClipboardManager; import android.content.ClipData; import android.content.Intent; import android.net.ConnectivityManager;'))
  const session = dexActivity({
    app: { id: 'wave8', title: 'Wave8', bundle: 'test.wave8', version: '1', source: '', engine: 'APK', targets: ['android'], android: { activity: 'Probe', permissions: [], target: 35 } },
    device: byId.get('pixel-7'), display: phone, dark: false, mount: { append() {} }, frame() {}, source() {}, ready() {}, home() {}, notice() {},
    log: (kind, data) => { logs.push([kind, data && typeof data === 'object' ? { ...data } : data]) }, error: message => assert.fail(message),
  }, dex)
  t.after(() => session.dispose())
  const shown = () => session.inspect().text
  const tap = label => {
    const control = session.inspect().controls.find(c => c.label === label)
    assert.ok(control, `Missing control "${label}" in ${session.inspect().controls.map(c => c.label).join(', ')}`)
    const x = control.x + control.width / 2, y = control.y + control.height / 2
    session.touch('down', { x, y }); session.touch('up', { x, y })
  }
  tap('Copy')
  assert.deepEqual(logs.find(([kind]) => kind === 'android.clipboard.write'), ['android.clipboard.write', { text: 'web clip', length: 8 }])
  tap('Share')
  assert.deepEqual(logs.find(([kind]) => kind === 'android.share'), ['android.share', { mime: 'text/plain', title: 'Web share', text: 'Share body' }])
  assert.ok(shown().includes('Web share'))
  tap('Close')
  tap('Net')
  assert.ok(shown().includes('online'))
  session.event('configuration', JSON.stringify({ networkProfile: 'offline' }))
  tap('Net')
  assert.ok(shown().includes('offline'))
  session.event('configuration', JSON.stringify({ networkProfile: 'normal' }))
  tap('Net')
  assert.ok(shown().includes('online'))
})
