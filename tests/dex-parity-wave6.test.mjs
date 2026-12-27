import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { openDex } from '../runtime/android/dex.mjs'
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

// Compile app sources against compile-only AndroidX stub classes (excluded from classes.dex)
// so D8 emits direct framework references to androidx.recyclerview & androidx.swiperefreshlayout.
function compileWithAndroidXStubs(appSource) {
  const dir = mkdtempSync(join(tmpdir(), 'web-sim-w6-'))
  try {
    const stubSrc = join(dir, 'stubs-src')
    const stubOut = join(dir, 'stubs-out')
    const appOut = join(dir, 'app-out')
    mkdirSync(join(stubSrc, 'androidx/recyclerview/widget'), { recursive: true })
    mkdirSync(join(stubSrc, 'androidx/swiperefreshlayout/widget'), { recursive: true })
    mkdirSync(stubOut, { recursive: true })
    mkdirSync(appOut, { recursive: true })

    writeFileSync(join(stubSrc, 'androidx/recyclerview/widget/RecyclerView.java'), `
package androidx.recyclerview.widget;
import android.content.Context;
import android.view.View;
import android.view.ViewGroup;
public class RecyclerView extends ViewGroup {
    public static final int HORIZONTAL = 0;
    public static final int VERTICAL = 1;
    public static final int NO_POSITION = -1;
    public RecyclerView(Context c) { super(c); }
    @Override protected void onLayout(boolean c, int l, int t, int r, int b) {}
    public void setLayoutManager(LayoutManager lm) {}
    public LayoutManager getLayoutManager() { return null; }
    public void setAdapter(Adapter<?> a) {}
    public Adapter<?> getAdapter() { return null; }
    public void setHasFixedSize(boolean f) {}
    public boolean hasFixedSize() { return false; }
    public void scrollToPosition(int pos) {}
    public abstract static class LayoutManager {
        public int getChildCount() { return 0; }
        public View getChildAt(int i) { return null; }
    }
    public abstract static class ViewHolder {
        public final View itemView;
        public ViewHolder(View v) { this.itemView = v; }
        public final int getAdapterPosition() { return -1; }
    }
    public abstract static class Adapter<VH extends ViewHolder> {
        public abstract VH onCreateViewHolder(ViewGroup parent, int viewType);
        public abstract void onBindViewHolder(VH holder, int position);
        public abstract int getItemCount();
        public int getItemViewType(int position) { return 0; }
        public final void notifyDataSetChanged() {}
        public final void notifyItemInserted(int pos) {}
    }
}
`)
    writeFileSync(join(stubSrc, 'androidx/recyclerview/widget/LinearLayoutManager.java'), `
package androidx.recyclerview.widget;
import android.content.Context;
public class LinearLayoutManager extends RecyclerView.LayoutManager {
    public LinearLayoutManager(Context c) {}
    public LinearLayoutManager(Context c, int orientation, boolean reverseLayout) {}
    public int getOrientation() { return 1; }
    public void setOrientation(int o) {}
}
`)
    writeFileSync(join(stubSrc, 'androidx/recyclerview/widget/GridLayoutManager.java'), `
package androidx.recyclerview.widget;
import android.content.Context;
public class GridLayoutManager extends LinearLayoutManager {
    public GridLayoutManager(Context c, int spanCount) { super(c); }
    public GridLayoutManager(Context c, int spanCount, int orientation, boolean reverseLayout) { super(c, orientation, reverseLayout); }
    public int getSpanCount() { return 1; }
    public void setSpanCount(int s) {}
}
`)
    writeFileSync(join(stubSrc, 'androidx/swiperefreshlayout/widget/SwipeRefreshLayout.java'), `
package androidx.swiperefreshlayout.widget;
import android.content.Context;
import android.view.ViewGroup;
public class SwipeRefreshLayout extends ViewGroup {
    public interface OnRefreshListener { void onRefresh(); }
    public SwipeRefreshLayout(Context c) { super(c); }
    @Override protected void onLayout(boolean c, int l, int t, int r, int b) {}
    public void setOnRefreshListener(OnRefreshListener l) {}
    public void setRefreshing(boolean r) {}
    public boolean isRefreshing() { return false; }
    public boolean canChildScrollUp() { return false; }
}
`)
    const stubFiles = [
      join(stubSrc, 'androidx/recyclerview/widget/RecyclerView.java'),
      join(stubSrc, 'androidx/recyclerview/widget/LinearLayoutManager.java'),
      join(stubSrc, 'androidx/recyclerview/widget/GridLayoutManager.java'),
      join(stubSrc, 'androidx/swiperefreshlayout/widget/SwipeRefreshLayout.java'),
    ]
    execFileSync('javac', ['-encoding', 'UTF-8', '-g:none', '--release', '11', '-cp', androidJar, '-d', stubOut, ...stubFiles], { env })
    const appFile = join(dir, 'Probe.java')
    writeFileSync(appFile, appSource)
    execFileSync('javac', ['-encoding', 'UTF-8', '-g:none', '--release', '11', '-cp', androidJar + ':' + stubOut, '-d', appOut, appFile], { env })
    const classes = readdirSync(appOut, { recursive: true })
      .filter(p => p.endsWith('.class'))
      .map(p => join(appOut, p))
    execFileSync(join(tools, 'd8'), ['--release', '--min-api', '26', '--lib', androidJar, '--lib', stubOut, '--output', dir, ...classes], { env })
    return new Uint8Array(readFileSync(join(dir, 'classes.dex')))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
// 1. AlertDialog & AlertDialog.Builder (buttons, items, custom view, dismiss)
// ---------------------------------------------------------------------------
const alertDialogSource = `
import android.app.Activity;
import android.app.AlertDialog;
import android.content.DialogInterface;
import android.os.Bundle;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

class AlertProbe extends Activity {
    TextView status;
    AlertDialog activeDialog;
    int dismissCount = 0;

    @Override
    public void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);

        status = new TextView(this);
        status.setText("idle");
        root.addView(status);

        Button openBtns = new Button(this);
        openBtns.setText("OpenConfirm");
        openBtns.setAllCaps(false);
        openBtns.setOnClickListener(v -> {
            TextView customNote = new TextView(this);
            customNote.setText("Extra detail");
            activeDialog = new AlertDialog.Builder(this)
                .setTitle("Delete file?")
                .setMessage("This action cannot be undone.")
                .setView(customNote)
                .setCancelable(true)
                .setPositiveButton("Delete", (d, which) -> status.setText("pos:" + which + ":showing=" + ((AlertDialog) d).isShowing()))
                .setNegativeButton("Cancel", (d, which) -> status.setText("neg:" + which))
                .setNeutralButton("Later", (d, which) -> status.setText("neu:" + which))
                .setOnDismissListener(d -> dismissCount++)
                .create();
            boolean hasButtons = activeDialog.getButton(DialogInterface.BUTTON_POSITIVE) != null
                && activeDialog.getButton(DialogInterface.BUTTON_NEGATIVE) != null
                && activeDialog.getButton(DialogInterface.BUTTON_NEUTRAL) != null;
            if (!hasButtons) status.setText("missing-buttons");
            activeDialog.show();
        });
        root.addView(openBtns);

        Button openItems = new Button(this);
        openItems.setText("OpenItems");
        openItems.setAllCaps(false);
        openItems.setOnClickListener(v -> {
            CharSequence[] choices = new CharSequence[] { "Alpha", "Beta", "Gamma" };
            activeDialog = new AlertDialog.Builder(this)
                .setTitle("Pick option")
                .setItems(choices, (d, which) -> status.setText("item:" + which + ":" + choices[which]))
                .show();
        });
        root.addView(openItems);

        Button checkState = new Button(this);
        checkState.setText("CheckState");
        checkState.setAllCaps(false);
        checkState.setOnClickListener(v -> {
            boolean showing = activeDialog != null && activeDialog.isShowing();
            status.setText(status.getText() + "|showing=" + showing + "|dismisses=" + dismissCount);
        });
        root.addView(checkState);

        setContentView(root);
    }
}
`

test('AlertDialog.Builder renders modal dialog with positive/negative/neutral buttons, items, custom view and dismisses on click', sdkTest, t => {
  const dex = compileJava(alertDialogSource)
  const app = runtime(dex, 'AlertProbe')
  t.after(() => app.guest.close())

  const tapControl = label => {
    const ctrl = app.controls.find(c => c.label === label)
    assert.ok(ctrl, `Missing control "${label}". Controls: ${app.controls.map(c => c.label).join(', ')}`)
    const x = ctrl.x + ctrl.w / 2
    const y = ctrl.y + ctrl.h / 2
    app.guest.pointer(0, x, y)
    app.guest.pointer(1, x, y)
    return app.draw()
  }

  let labels = app.draw()
  assert.ok(labels.includes('idle'))

  // 1. Open confirmation dialog & click Positive button (-1)
  labels = tapControl('OpenConfirm')
  assert.ok(labels.includes('Delete file?'))
  assert.ok(labels.includes('This action cannot be undone.'))
  assert.ok(labels.includes('Extra detail'))
  assert.ok(labels.includes('Delete'))
  assert.ok(labels.includes('Cancel'))
  assert.ok(labels.includes('Later'))
  // Modal window isolates controls to the dialog buttons only
  assert.deepEqual(app.controls.map(c => c.label).sort(), ['Cancel', 'Delete', 'Later'])

  labels = tapControl('Delete')
  assert.ok(!labels.includes('Delete file?'), 'Dialog should dismiss after Positive button click')
  assert.ok(labels.includes('pos:-1:showing=true'))

  labels = tapControl('CheckState')
  assert.ok(labels.includes('pos:-1:showing=true|showing=false|dismisses=1'))

  // 2. Reopen & click Negative button (-2)
  tapControl('OpenConfirm')
  labels = tapControl('Cancel')
  assert.ok(!labels.includes('Delete file?'))
  assert.ok(labels.includes('neg:-2'))

  // 3. Reopen & click Neutral button (-3)
  tapControl('OpenConfirm')
  labels = tapControl('Later')
  assert.ok(!labels.includes('Delete file?'))
  assert.ok(labels.includes('neu:-3'))

  // 4. Open setItems dialog & click "Beta" (index 1)
  labels = tapControl('OpenItems')
  assert.ok(labels.includes('Pick option'))
  assert.deepEqual(app.controls.map(c => c.label), ['Alpha', 'Beta', 'Gamma'])
  labels = tapControl('Beta')
  assert.ok(!labels.includes('Pick option'))
  assert.ok(labels.includes('item:1:Beta'))
})

// ---------------------------------------------------------------------------
// 2. Visual Toast.makeText(...).show() + inspect + cooperative timer auto-dismiss
// ---------------------------------------------------------------------------
const toastSource = `
import android.app.Activity;
import android.os.Bundle;
import android.view.Gravity;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.Toast;

class ToastProbe extends Activity {
    Toast current;

    @Override
    public void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);

        Button shortBtn = new Button(this);
        shortBtn.setText("ShowShort");
        shortBtn.setAllCaps(false);
        shortBtn.setOnClickListener(v -> {
            current = Toast.makeText(this, "Saved draft", Toast.LENGTH_SHORT);
            current.show();
        });
        root.addView(shortBtn);

        Button longBtn = new Button(this);
        longBtn.setText("ShowLongRes");
        longBtn.setAllCaps(false);
        longBtn.setOnClickListener(v -> {
            current = Toast.makeText(this, 0x7f010010, Toast.LENGTH_LONG);
            current.setGravity(Gravity.TOP | Gravity.CENTER_HORIZONTAL, 0, 24);
            current.show();
        });
        root.addView(longBtn);

        Button cancelBtn = new Button(this);
        cancelBtn.setText("CancelToast");
        cancelBtn.setAllCaps(false);
        cancelBtn.setOnClickListener(v -> {
            if (current != null) current.cancel();
        });
        root.addView(cancelBtn);

        setContentView(root);
    }
}
`

test('Toast.makeText().show() paints a Material pill overlay, exposes text in inspect/draw, and auto-dismisses via cooperative timers', sdkTest, t => {
  let clock = 10000
  t.mock.method(performance, 'now', () => clock)

  const dex = compileJava(toastSource)
  const boxes = []
  const labels = []
  const controls = []
  const strings = { get: id => id === 0x7f010010 ? 'Synced to cloud' : undefined }
  const guest = openDex(
    dex,
    { android: { activity: 'ToastProbe', target: 35 }, bundle: 'example.toast', title: 'ToastProbe' },
    {
      measure: (s, n) => s.length * n / 2,
      box: (x, y, w, h, radius, color) => boxes.push({ x, y, w, h, radius, color }),
      label: (s, x, y, w, size, bold, color, align) => labels.push({ s, x, y, w, size, bold, color, align }),
      control: (id, label, x, y, w, h, disabled) => controls.push({ id, label, x, y, w, h, disabled }),
    },
    strings,
  )
  t.after(() => guest.close())
  guest.configure(phone, false)

  const draw = () => {
    boxes.length = 0
    labels.length = 0
    controls.length = 0
    guest.render()
    return labels.map(l => l.s)
  }
  const tap = name => {
    const c = controls.find(x => x.label === name)
    assert.ok(c, `Missing button ${name}`)
    guest.pointer(0, c.x + c.w / 2, c.y + c.h / 2)
    guest.pointer(1, c.x + c.w / 2, c.y + c.h / 2)
    return draw()
  }

  assert.deepEqual(draw(), ['ShowShort', 'ShowLongRes', 'CancelToast'])
  assert.equal(guest.wakeDelay(), 0)

  // Show LENGTH_SHORT toast -> paints pill box + text near bottom of canvas
  let shown = tap('ShowShort')
  assert.ok(shown.includes('Saved draft'), 'Toast text must be drawn & inspectable')
  const pillBox = boxes.find(b => b.radius > 0 && b.radius === Math.floor(b.h / 2) && b.y > phone.py / 2)
  assert.ok(pillBox, 'Expected rounded Material pill box at bottom of canvas')
  const delayShort = guest.wakeDelay()
  assert.ok(delayShort >= 1900 && delayShort <= 2000, `Expected ~2000ms SHORT delay, got ${delayShort}`)

  // Still visible before 2000ms
  clock += 1500
  assert.equal(guest.wake(), false)
  assert.ok(draw().includes('Saved draft'))

  // Auto-dismisses once >= 2000ms elapsed via cooperative wake()
  clock += 600
  assert.equal(guest.wakeDelay(), 1)
  assert.equal(guest.wake(), true)
  assert.ok(!draw().includes('Saved draft'), 'Toast must auto-dismiss after LENGTH_SHORT')
  assert.equal(guest.wakeDelay(), 0)

  // Show LENGTH_LONG toast from resource ID with TOP gravity, then cancel() immediately
  shown = tap('ShowLongRes')
  assert.ok(shown.includes('Synced to cloud'))
  const topPill = boxes.find(b => b.radius > 0 && b.radius === Math.floor(b.h / 2) && b.y < phone.py / 3)
  assert.ok(topPill, 'Expected top-aligned pill box after setGravity(TOP)')
  const delayLong = guest.wakeDelay()
  assert.ok(delayLong >= 3400 && delayLong <= 3500, `Expected ~3500ms LONG delay, got ${delayLong}`)

  shown = tap('CancelToast')
  assert.ok(!shown.includes('Synced to cloud'), 'cancel() should dismiss toast immediately')
  assert.equal(guest.wakeDelay(), 0)
})

// ---------------------------------------------------------------------------
// 3. ListView + ArrayAdapter & Custom BaseAdapter (layout, clicks, notifyDataSetChanged)
// ---------------------------------------------------------------------------
const listViewSource = `
import android.app.Activity;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.widget.ArrayAdapter;
import android.widget.BaseAdapter;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ListView;
import android.widget.TextView;
import java.util.ArrayList;

class ListProbe extends Activity {
    TextView status;
    ListView listView;
    ArrayList<String> items;
    ArrayAdapter<String> arrayAdapter;

    @Override
    public void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);

        status = new TextView(this);
        status.setText("ready");
        root.addView(status);

        Button addBtn = new Button(this);
        addBtn.setText("AddItem");
        addBtn.setAllCaps(false);
        addBtn.setOnClickListener(v -> {
            items.add("Delta");
            arrayAdapter.notifyDataSetChanged();
        });
        root.addView(addBtn);

        Button switchBase = new Button(this);
        switchBase.setText("UseBase");
        switchBase.setAllCaps(false);
        switchBase.setOnClickListener(v -> {
            ArrayList<String> custom = new ArrayList<>();
            custom.add("Row-A");
            custom.add("Row-B");
            BaseAdapter ba = new BaseAdapter() {
                @Override public int getCount() { return custom.size(); }
                @Override public Object getItem(int pos) { return custom.get(pos); }
                @Override public long getItemId(int pos) { return pos * 100L + 7L; }
                @Override public View getView(int pos, View convertView, ViewGroup parent) {
                    LinearLayout row = new LinearLayout(parent.getContext());
                    row.setOrientation(LinearLayout.HORIZONTAL);
                    TextView tv = new TextView(parent.getContext());
                    tv.setText("Custom:" + custom.get(pos));
                    row.addView(tv);
                    return row;
                }
            };
            listView.setAdapter(ba);
        });
        root.addView(switchBase);

        listView = new ListView(this);
        listView.setLayoutParams(new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, 400
        ));
        items = new ArrayList<>();
        items.add("Alpha");
        items.add("Beta");
        items.add("Gamma");
        arrayAdapter = new ArrayAdapter<>(this, android.R.layout.simple_list_item_1, items);
        listView.setAdapter(arrayAdapter);
        listView.setOnItemClickListener((parent, view, pos, id) -> {
            status.setText("clicked:" + pos + ":" + id);
        });
        root.addView(listView);

        setContentView(root);
    }

    @Override
    public void onBackPressed() {
        listView.smoothScrollToPosition(2);
        status.setText("scrollY=" + listView.getScrollY() + "|count=" + listView.getChildCount());
    }
}
`

test('ListView renders ArrayAdapter & custom BaseAdapter rows, dispatches OnItemClickListener, and updates on notifyDataSetChanged', sdkTest, t => {
  const dex = compileJava(listViewSource)
  const app = runtime(dex, 'ListProbe')
  t.after(() => app.guest.close())

  const tapControl = label => {
    const ctrl = app.controls.find(c => c.label === label)
    assert.ok(ctrl, `Missing control "${label}". Controls: ${app.controls.map(c => c.label).join(', ')}`)
    app.guest.pointer(0, ctrl.x + ctrl.w / 2, ctrl.y + ctrl.h / 2)
    app.guest.pointer(1, ctrl.x + ctrl.w / 2, ctrl.y + ctrl.h / 2)
    return app.draw()
  }

  let labels = app.draw()
  assert.ok(labels.includes('Alpha') && labels.includes('Beta') && labels.includes('Gamma'))
  // Verify vertical non-overlapping layout of ListView rows
  const cAlpha = app.controls.find(c => c.label === 'Alpha')
  const cBeta = app.controls.find(c => c.label === 'Beta')
  const cGamma = app.controls.find(c => c.label === 'Gamma')
  assert.ok(cAlpha && cBeta && cGamma)
  assert.ok(cBeta.y >= cAlpha.y + cAlpha.h, 'Beta must be placed below Alpha')
  assert.ok(cGamma.y >= cBeta.y + cBeta.h, 'Gamma must be placed below Beta')

  // Tap item 1 ("Beta")
  labels = tapControl('Beta')
  assert.ok(labels.includes('clicked:1:1'))

  // Mutate backing list + notifyDataSetChanged() -> "Delta" appears and is clickable!
  labels = tapControl('AddItem')
  assert.ok(labels.includes('Delta'))
  labels = tapControl('Delta')
  assert.ok(labels.includes('clicked:3:3'))

  // Smooth scroll updates scrollY
  app.guest.back()
  labels = app.draw()
  const scrollLabel = labels.find(l => l.startsWith('scrollY='))
  assert.ok(scrollLabel && !scrollLabel.startsWith('scrollY=0|') && scrollLabel.endsWith('|count=4'), `Got ${scrollLabel}`)

  // Switch to custom BaseAdapter with custom getItemId(pos) = pos*100+7 and LinearLayout rows
  labels = tapControl('UseBase')
  assert.ok(labels.includes('Custom:Row-A') && labels.includes('Custom:Row-B'))
  labels = tapControl('Custom:Row-B')
  assert.ok(labels.includes('clicked:1:107'))
})

// ---------------------------------------------------------------------------
// 4. RecyclerView (LinearLayoutManager & GridLayoutManager) + SwipeRefreshLayout
// ---------------------------------------------------------------------------
const recyclerSwipeSource = `
import android.app.Activity;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.recyclerview.widget.GridLayoutManager;
import androidx.recyclerview.widget.LinearLayoutManager;
import androidx.recyclerview.widget.RecyclerView;
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout;
import java.util.ArrayList;

class CardVH extends RecyclerView.ViewHolder {
    final TextView label;
    CardVH(TextView tv) {
        super(tv);
        this.label = tv;
    }
}

class CardAdapter extends RecyclerView.Adapter<CardVH> {
    final ArrayList<String> data;
    CardAdapter(ArrayList<String> data) { this.data = data; }
    @Override
    public CardVH onCreateViewHolder(ViewGroup parent, int viewType) {
        TextView tv = new TextView(parent.getContext());
        tv.setMinHeight(80);
        return new CardVH(tv);
    }
    @Override
    public void onBindViewHolder(CardVH holder, int position) {
        holder.label.setText(data.get(position) + "@" + holder.getAdapterPosition());
    }
    @Override
    public int getItemCount() { return data.size(); }
}

class RecyclerSwipeProbe extends Activity {
    TextView status;
    SwipeRefreshLayout swipe;
    RecyclerView rv;
    ArrayList<String> data;
    CardAdapter adapter;
    int refreshCount = 0;

    @Override
    public void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);

        status = new TextView(this);
        status.setText("init");
        root.addView(status);

        Button toGrid = new Button(this);
        toGrid.setText("Grid2");
        toGrid.setAllCaps(false);
        toGrid.setOnClickListener(v -> {
            rv.setLayoutManager(new GridLayoutManager(this, 2));
            data.add("Four");
            adapter.notifyDataSetChanged();
        });
        root.addView(toGrid);

        Button toggleRefresh = new Button(this);
        toggleRefresh.setText("ToggleRef");
        toggleRefresh.setAllCaps(false);
        toggleRefresh.setOnClickListener(v -> {
            swipe.setRefreshing(!swipe.isRefreshing());
            status.setText("ref=" + swipe.isRefreshing() + "|cnt=" + refreshCount);
        });
        root.addView(toggleRefresh);

        swipe = new SwipeRefreshLayout(this);
        swipe.setLayoutParams(new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, 600
        ));
        swipe.setOnRefreshListener(() -> {
            refreshCount++;
            status.setText("pulled:" + refreshCount + ":ref=" + swipe.isRefreshing());
        });

        rv = new RecyclerView(this);
        rv.setHasFixedSize(true);
        rv.setLayoutManager(new LinearLayoutManager(this));
        data = new ArrayList<>();
        data.add("One");
        data.add("Two");
        data.add("Three");
        adapter = new CardAdapter(data);
        rv.setAdapter(adapter);

        swipe.addView(rv);
        root.addView(swipe);
        setContentView(root);
    }

    @Override
    public void onBackPressed() {
        View c0 = rv.getChildAt(0);
        View c1 = rv.getChildAt(1);
        View c2 = rv.getChildAt(2);
        status.setText("grid=" + (c0.getTop() == c1.getTop() && c1.getLeft() > c0.getLeft() && c2.getTop() >= c0.getBottom()));
    }
}
`

test('RecyclerView (LinearLayoutManager & GridLayoutManager) and SwipeRefreshLayout native fallback render, update, and refresh', sdkTest, t => {
  const dex = compileWithAndroidXStubs(recyclerSwipeSource)
  const app = runtime(dex, 'RecyclerSwipeProbe')
  t.after(() => app.guest.close())

  const tapControl = label => {
    const ctrl = app.controls.find(c => c.label === label)
    assert.ok(ctrl, `Missing control "${label}"`)
    app.guest.pointer(0, ctrl.x + ctrl.w / 2, ctrl.y + ctrl.h / 2)
    app.guest.pointer(1, ctrl.x + ctrl.w / 2, ctrl.y + ctrl.h / 2)
    return app.draw()
  }

  let labels = app.draw()
  assert.ok(labels.includes('One@0') && labels.includes('Two@1') && labels.includes('Three@2'))

  // Switch to GridLayoutManager(span=2) and notifyDataSetChanged -> 4 items laid out in 2x2 grid
  labels = tapControl('Grid2')
  assert.ok(labels.includes('Four@3'))
  app.guest.back()
  labels = app.draw()
  assert.ok(labels.includes('grid=true'), `Expected 2-column grid layout, got ${labels.join(', ')}`)

  // SwipeRefreshLayout setRefreshing / isRefreshing toggle
  labels = tapControl('ToggleRef')
  assert.ok(labels.includes('ref=true|cnt=0'))
  labels = tapControl('ToggleRef')
  assert.ok(labels.includes('ref=false|cnt=0'))

  // Pull-to-refresh downward drag (> 64dp) triggers OnRefreshListener.onRefresh()
  app.guest.pointer(0, 200, 400)
  app.guest.pointer(2, 200, 620)
  app.guest.pointer(1, 200, 720)
  labels = app.draw()
  assert.ok(labels.includes('pulled:1:ref=true'), `Expected pull-to-refresh callback, got ${labels.join(', ')}`)
})
