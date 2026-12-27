import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import { strToU8, zipSync } from 'fflate'
import { openDex, parseWebPHeader } from '../runtime/android/dex.mjs'
import { listAssets, readAsset } from '../runtime/android/package.mjs'
import { compileJava, phone, sdkTest } from './dex-helpers.mjs'

function compileFiles(files, minApi = 31) {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || resolve('.work/android-sdk')
  const java = process.env.JAVA_HOME || (existsSync('.work/jdk/bin/javac') ? resolve('.work/jdk') : '')
  const tools = join(sdk, 'build-tools/35.0.0')
  const jar = join(sdk, 'platforms/android-35/android.jar')
  const env = { ...process.env, ANDROID_HOME: sdk }
  if (java) { env.JAVA_HOME = java; env.PATH = join(java, 'bin') + ':' + env.PATH }
  const dir = mkdtempSync(join(tmpdir(), 'web-sim-dex-w2-'))
  try {
    const paths = []
    for (const [rel, src] of Object.entries(files)) {
      const full = join(dir, rel)
      mkdirSync(dirname(full), { recursive: true })
      writeFileSync(full, src)
      paths.push(full)
    }
    execFileSync('javac', ['-encoding', 'UTF-8', '-Xlint:-options', '-g:none', '-source', '8', '-target', '8',
      '-bootclasspath', join(tools, 'core-lambda-stubs.jar') + ':' + jar, '-d', dir, ...paths], { env })
    const classes = readdirSync(dir, { recursive: true }).filter(p => p.endsWith('.class')).map(p => join(dir, p))
    execFileSync(join(tools, 'd8'), ['--release', '--min-api', String(minApi), '--lib', jar, '--output', dir, ...classes], { env })
    return new Uint8Array(readFileSync(join(dir, 'classes.dex')))
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

// ---------------------------------------------------------------------------
// 1. Android WebView + @JavascriptInterface + file:///android_asset/ + eval
// ---------------------------------------------------------------------------
const webViewProbeSource = `
import android.app.Activity;
import android.os.Bundle;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.LinearLayout;
import android.widget.TextView;

class WebViewProbe extends Activity {
    TextView status;
    WebView offscreen;
    WebView visible;
    String evalReply = "none";
    String mermaidReply = "none";
    String finishedUrl = "none";
    String chromeInfo = "none";
    int scoreSum = 0;

    public class MermaidBridge {
        public void done(String token, String svg, String err) {
            mermaidReply = token + ":" + (svg != null ? svg : "ERR:" + err);
            updateStatus();
        }
        public void score(int n, boolean ok) {
            if (ok) scoreSum += n;
            updateStatus();
        }
    }

    void updateStatus() {
        WebSettings s = offscreen.getSettings();
        String settings = s.getJavaScriptEnabled() + "," + s.getDomStorageEnabled() + "," +
            s.getAllowFileAccess() + "," + s.getAllowContentAccess() + "," +
            s.getLoadWithOverviewMode() + "," + s.getUseWideViewPort() + "," +
            s.getCacheMode() + "," + s.getUserAgentString();
        String hist = visible.canGoBack() + "/" + visible.canGoForward() + "/" + visible.getUrl();
        status.setText(settings + "|" + finishedUrl + "|" + evalReply + "|" + mermaidReply + "|" + scoreSum + "|" + chromeInfo + "|" + hist);
    }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        status = new TextView(this);
        root.addView(status);

        // Offscreen headless WebView (mirrors Cosmos Mermaid renderer)
        offscreen = new WebView(this);
        WebSettings os = offscreen.getSettings();
        os.setJavaScriptEnabled(true);
        os.setDomStorageEnabled(true);
        os.setAllowFileAccess(true);
        os.setAllowContentAccess(false);
        os.setLoadWithOverviewMode(true);
        os.setUseWideViewPort(true);
        os.setCacheMode(WebSettings.LOAD_NO_CACHE);
        os.setUserAgentString("CosmosTest/1.0");
        offscreen.setBackgroundColor(0x00000000);
        offscreen.addJavascriptInterface(new MermaidBridge(), "CosmosMermaid");
        offscreen.setWebViewClient(new WebViewClient() {
            @Override public void onPageFinished(WebView view, String url) {
                finishedUrl = url;
                view.evaluateJavascript("window.cosmosRender('tok-1','sequenceDiagram','dark')", new ValueCallback<String>() {
                    @Override public void onReceiveValue(String value) {
                        evalReply = value;
                        updateStatus();
                    }
                });
                updateStatus();
            }
        });
        offscreen.setWebChromeClient(new WebChromeClient() {
            @Override public void onReceivedTitle(WebView view, String title) {
                chromeInfo = title + ":" + view.getProgress();
                updateStatus();
            }
        });
        offscreen.loadDataWithBaseURL(
            "file:///android_asset/mermaid/",
            "<!doctype html><html><head><script src=\\"mermaid.min.js\\"></script></head><body></body></html>",
            "text/html", "utf-8", null
        );

        // Visible attached WebView testing history navigation
        visible = new WebView(this);
        visible.getSettings().setJavaScriptEnabled(true);
        visible.loadUrl("https://example.com/page1");
        visible.loadUrl("https://example.com/page2");
        visible.goBack();
        root.addView(visible, new LinearLayout.LayoutParams(400, 300));

        setContentView(root);
        updateStatus();
    }
}
`

let webViewDex
test('WebView supports WebSettings, history, evaluateJavascript, and @JavascriptInterface RPC into DEX VM', sdkTest, t => {
  const loads = []
  const evals = []
  const labels = []
  const guest = openDex(webViewDex ??= compileJava(webViewProbeSource, 31), {
    android: { activity: 'WebViewProbe', target: 35 }, bundle: 'example.webview', title: 'WebView',
  }, {
    measure: (s, n) => s.length * n / 2, box() {}, label: s => labels.push(s), control() {},
  }, undefined, undefined, undefined, {
    webview: {
      load(id, op, url, html, baseUrl) {
        loads.push({ id, op, url, html, baseUrl })
        return true
      },
      eval(id, evalId, script) {
        evals.push({ id, evalId, script })
        return true
      },
    },
  })
  t.after(() => guest.close())
  guest.configure(phone, false)
  guest.render()

  const views = guest.webviews()
  assert.equal(views.length, 2)
  const off = views[0], vis = views[1]
  assert.equal(off.attached, false)
  assert.equal(off.visible, false)
  assert.equal(off.baseUrl, 'file:///android_asset/mermaid/')
  assert.deepEqual(off.interfaces, ['CosmosMermaid'])
  assert.equal(off.jsEnabled, true)

  assert.equal(vis.attached, true)
  assert.equal(vis.visible, true)
  assert.equal(vis.width, 400)
  assert.equal(vis.height, 300)
  assert.equal(vis.url, 'https://example.com/page1')
  assert.equal(vis.canGoBack, false)
  assert.equal(vis.canGoForward, true)

  // Verify loadDataWithBaseURL notified host
  assert.ok(loads.some(l => l.id === off.id && l.op === 2 && l.baseUrl === 'file:///android_asset/mermaid/'))

  // Simulate iframe load finishing -> WebViewClient.onPageFinished -> evaluateJavascript
  assert.equal(guest.webviewMeta(off.id, 'Mermaid Host', 100), true)
  assert.equal(guest.webviewPageFinished(off.id, 'file:///android_asset/mermaid/'), true)
  assert.equal(evals.length, 1)
  assert.equal(evals[0].id, off.id)
  assert.match(evals[0].script, /window\.cosmosRender/)

  // Simulate evaluateJavascript returning JSON result -> ValueCallback.onReceiveValue
  assert.equal(guest.webviewEvalResult(evals[0].evalId, '"rendered"'), true)

  // Simulate iframe calling CosmosMermaid.done(token, svg, null) and CosmosMermaid.score(42, true)
  assert.equal(guest.webviewInvokeInterface(off.id, 'CosmosMermaid', 'done', ['tok-1', '<svg>seq</svg>', null]), true)
  assert.equal(guest.webviewInvokeInterface(off.id, 'CosmosMermaid', 'score', [42, true]), true)

  labels.length = 0
  guest.render()
  assert.equal(labels.length, 1)
  assert.equal(
    labels[0],
    'true,true,true,false,true,true,2,CosmosTest/1.0|file:///android_asset/mermaid/|"rendered"|tok-1:<svg>seq</svg>|42|Mermaid Host:100|false/true/https://example.com/page1',
  )
})

test('dexActivity mounts sandboxed WebView iframes, resolves file:///android_asset/, and bridges RPC end-to-end', sdkTest, async () => {
  const { outputFiles } = buildSync({ entryPoints: ['web/dex.ts'], bundle: true, format: 'iife', globalName: 'ui', write: false })
  const archive = zipSync({
    'META-INF/MANIFEST.MF': strToU8('Manifest-Version: 1.0\n'),
    'assets/mermaid/mermaid.min.js': strToU8('window.MERMAID_LOADED=true;window.cosmosRender=function(t){CosmosMermaid.done(t,"<svg>ok</svg>",null);return "started";};'),
    'assets/mermaid/style.css': strToU8('body{color:red}'),
    'assets/logos/icon.svg': strToU8('<svg/>'),
  })

  // Direct unit check on resolveAndroidWebViewDocument
  const helperRealm = { TextDecoder, TextEncoder, btoa, crypto }
  const { resolveAndroidWebViewDocument } = runInNewContext(outputFiles[0].text + ';ui', helperRealm)
  const resolved = resolveAndroidWebViewDocument(
    '<!doctype html><html><head><link rel="stylesheet" href="style.css"><script src="mermaid.min.js"></script><script src="../META-INF/MANIFEST.MF"></script></head><body><img src="../logos/icon.svg"></body></html>',
    'file:///android_asset/mermaid/',
    p => readAsset(archive, p),
    { id: 1, nonce: 'n1', interfaces: ['CosmosMermaid'], url: 'file:///android_asset/mermaid/' },
  )
  assert.match(resolved, /window\.MERMAID_LOADED=true/)
  assert.match(resolved, /<style>body\{color:red\}<\/style>/)
  assert.match(resolved, /data:image\/svg\+xml;base64,/)
  assert.doesNotMatch(resolved, /Manifest-Version/, 'traversal above assets/ must not be inlined')

  // Full dexActivity iframe lifecycle + sandboxed script execution
  const drawn = []
  const ctx = {
    clearRect() { drawn.length = 0 }, setTransform() {}, resetTransform() {}, save() {}, restore() {},
    beginPath() {}, rect() {}, clip() {}, roundRect() {}, fill() {}, stroke() {}, fillRect() {},
    arc() {}, moveTo() {}, lineTo() {},
    measureText: v => ({ width: v.length, fontBoundingBoxAscent: 12, fontBoundingBoxDescent: 4 }),
    fillText(t) { drawn.push(t) },
  }
  const iframes = []
  const winListeners = []
  const surface = { getContext: () => ctx, setAttribute() {}, remove() {} }
  const measureCanvas = { getContext: () => ({ measureText: v => ({ width: v.length, fontBoundingBoxAscent: 12, fontBoundingBoxDescent: 4 }), textBaseline: 'alphabetic' }) }
  const mount = {
    children: [],
    append(el) { this.children.push(el) },
    appendChild(el) { this.children.push(el); return el },
  }
  let createdCanvas = 0
  const realm = {
    queueMicrotask, setTimeout, clearTimeout, performance, TextEncoder, TextDecoder, btoa, crypto,
    window: {
      addEventListener(type, fn) { if (type === 'message') winListeners.push(fn) },
      removeEventListener(type, fn) { const i = winListeners.indexOf(fn); if (i >= 0) winListeners.splice(i, 1) },
    },
    document: {
      fonts: { add() {}, delete() {} },
      createElement(tag) {
        if (tag === 'iframe') {
          const attrs = {}
          const iframe = {
            tagName: 'IFRAME', style: {}, attrs, srcdoc: '', src: '', className: '',
            contentWindow: {
              postMessage(msg) { iframe._inbox?.forEach(fn => fn({ data: msg })) },
            },
            setAttribute(k, v) { attrs[k] = v },
            removeAttribute(k) { delete attrs[k] },
            remove() { const i = mount.children.indexOf(iframe); if (i >= 0) mount.children.splice(i, 1) },
          }
          iframes.push(iframe)
          return iframe
        }
        return createdCanvas++ ? measureCanvas : surface
      },
    },
  }
  const { dexActivity } = runInNewContext(outputFiles[0].text + ';ui', realm)
  const session = dexActivity({
    app: { id: 'wv', version: '1', title: 'WV', bundle: 'example.webview', source: '', engine: 'dex', targets: ['android'], android: { activity: 'WebViewProbe', permissions: [], target: 35, dexCount: 1, nativeLibraries: 0, compose: false, unity: false, requiresSplits: false } },
    mount, device: { id: 'pixel-7' }, display: phone, muted: true, dark: false,
    ready() {}, frame() {}, source() {}, error(m) { throw new Error(m) }, notice() {}, home() {}, request() {}, post() {}, log() {},
  }, webViewDex, { source: archive, strings: new Map() })

  try {
    assert.equal(iframes.length, 2)
    const offFrame = iframes[0], visFrame = iframes[1]
    assert.equal(offFrame.attrs.sandbox, 'allow-scripts')
    assert.equal(offFrame.style.visibility, 'hidden')
    assert.equal(offFrame.style.width, '360px')
    assert.equal(visFrame.style.visibility, 'visible')
    assert.match(offFrame.srcdoc, /MERMAID_LOADED=true/)

    // Execute the scripts inside offFrame.srcdoc in a fresh VM realm representing the sandboxed iframe!
    const scriptBodies = [...offFrame.srcdoc.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1])
    assert.ok(scriptBodies.length >= 2)
    const iframeListeners = { message: [], load: [], DOMContentLoaded: [] }
    offFrame._inbox = iframeListeners.message
    const iframeWindow = {
      parent: {
        postMessage(data) {
          for (const fn of [...winListeners]) fn({ data, source: offFrame.contentWindow })
        },
      },
      addEventListener(type, fn) { (iframeListeners[type] ??= []).push(fn) },
    }
    const iframeGlobal = { window: iframeWindow, document: { title: 'Mermaid Sandbox' }, Proxy, Object, JSON, String, Number, Array }
    iframeGlobal.globalThis = iframeGlobal
    Object.assign(iframeWindow, iframeGlobal)
    const ctxObj = iframeWindow
    for (const code of scriptBodies) runInNewContext(code, ctxObj)
    assert.equal(ctxObj.MERMAID_LOADED, true)

    // Fire iframe load event -> triggers onPageFinished -> evaluateJavascript("window.cosmosRender(...)") -> CosmosMermaid.done(...)!
    for (const fn of iframeListeners.load) fn()
    for (let i = 0; i < 25; i++) {
      if (drawn.some(s => s.includes('tok-1:<svg>ok</svg>') && s.includes('"started"'))) break
      await new Promise(r => setTimeout(r, 20))
    }
    assert.ok(drawn.some(s => s.includes('tok-1:<svg>ok</svg>') && s.includes('"started"')),
      'Expected CosmosMermaid.done RPC and evaluateJavascript result to render: ' + JSON.stringify(drawn))
  } finally {
    session.dispose()
    assert.equal(iframes.every(f => !mount.children.includes(f)), true)
    assert.equal(winListeners.length, 0)
  }
})

// ---------------------------------------------------------------------------
// 2. Multi-Activity In-VM Back Stack
// ---------------------------------------------------------------------------
const multiActivityFiles = {
  'example/multi/Trace.java': `
package example.multi;
import java.util.ArrayList;
public class Trace {
    public static final ArrayList<String> log = new ArrayList<>();
    public static void add(String s) { log.add(s); }
    public static String join() {
        StringBuilder b = new StringBuilder();
        for (int i = 0; i < log.size(); i++) {
            if (i > 0) b.append(',');
            b.append(log.get(i));
        }
        return b.toString();
    }
}
`,
  'example/multi/RootActivity.java': `
package example.multi;
import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

public class RootActivity extends Activity {
    TextView label;
    String reply = "init";

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        Trace.add("R:create");
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        label = new TextView(this);
        label.setText("Root:" + reply);
        Button open = new Button(this);
        open.setText("Open Detail");
        open.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                Intent i = new Intent(RootActivity.this, DetailActivity.class);
                i.putExtra("item", "alpha");
                startActivityForResult(i, 77);
            }
        });
        box.addView(label);
        box.addView(open);
        setContentView(box);
    }
    @Override public void onPause() { super.onPause(); Trace.add("R:pause"); }
    @Override public void onResume() { super.onResume(); Trace.add("R:resume"); label.setText("Root:" + reply + "|" + Trace.join()); }
    @Override public void onActivityResult(int req, int res, Intent data) {
        Trace.add("R:result=" + req + ":" + res + ":" + (data != null ? data.getStringExtra("reply") : "null"));
        if (req == 77 && res == Activity.RESULT_OK && data != null) {
            reply = data.getStringExtra("reply");
        }
    }
}
`,
  'example/multi/DetailActivity.java': `
package example.multi;
import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

public class DetailActivity extends Activity {
    TextView label;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        String item = getIntent() != null ? getIntent().getStringExtra("item") : "none";
        Trace.add("D:create:" + item);
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        label = new TextView(this);
        label.setText("Detail:" + item);
        Button nested = new Button(this);
        nested.setText("Push Nested");
        nested.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                startActivity(new Intent(DetailActivity.this, NestedActivity.class));
            }
        });
        Button done = new Button(this);
        done.setText("Confirm");
        done.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                Intent out = new Intent();
                out.putExtra("reply", "confirmed");
                setResult(Activity.RESULT_OK, out);
                finish();
            }
        });
        box.addView(label);
        box.addView(nested);
        box.addView(done);
        setContentView(box);
    }
    @Override public void onStart() { super.onStart(); Trace.add("D:start"); }
    @Override public void onResume() { super.onResume(); Trace.add("D:resume"); }
    @Override public void onPause() { super.onPause(); Trace.add("D:pause"); }
    @Override public void onStop() { super.onStop(); Trace.add("D:stop"); }
    @Override public void onDestroy() { super.onDestroy(); Trace.add("D:destroy"); }
}
`,
  'example/multi/NestedActivity.java': `
package example.multi;
import android.app.Activity;
import android.os.Bundle;
import android.widget.TextView;

public class NestedActivity extends Activity {
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        Trace.add("N:create");
        TextView tv = new TextView(this);
        tv.setText("Nested:" + getComponentName().getClassName());
        setContentView(tv);
    }
    @Override public void onDestroy() { super.onDestroy(); Trace.add("N:destroy"); }
}
`,
}

let multiDex
test('Multi-Activity back stack handles startActivity, startActivityForResult, setResult, finish and Back', sdkTest, t => {
  const labels = []
  const controls = []
  const guest = openDex(multiDex ??= compileFiles(multiActivityFiles, 31), {
    android: { activity: 'example.multi.RootActivity', target: 35 }, bundle: 'example.multi', title: 'Multi',
  }, {
    measure: (s, n) => s.length * n / 2, box() {},
    label: s => labels.push(s),
    control: (id, label) => controls.push({ id, label }),
  })
  t.after(() => guest.close())
  const draw = () => { labels.length = 0; controls.length = 0; guest.render(); return [...labels] }

  guest.configure(phone, false)
  let ui = draw()
  assert.ok(ui[0].startsWith('Root:init|R:create,R:resume'))
  assert.equal(guest.finished(), false)

  // Launch DetailActivity for result (req=77)
  const openBtn = controls.find(c => c.label === 'Open Detail')
  assert.ok(openBtn)
  assert.equal(guest.activate(openBtn.id), true)
  assert.equal(guest.finished(), false)
  ui = draw()
  assert.equal(ui[0], 'Detail:alpha')

  // Push NestedActivity
  const nestedBtn = controls.find(c => c.label === 'Push Nested')
  assert.ok(nestedBtn)
  assert.equal(guest.activate(nestedBtn.id), true)
  assert.equal(guest.finished(), false)
  ui = draw()
  assert.equal(ui[0], 'Nested:example.multi.NestedActivity')

  // Hardware Back pops NestedActivity -> restores DetailActivity without exiting
  guest.back()
  assert.equal(guest.finished(), false)
  ui = draw()
  assert.equal(ui[0], 'Detail:alpha')

  // DetailActivity calls setResult(RESULT_OK, data) + finish() -> pops to RootActivity with onActivityResult
  const confirmBtn = controls.find(c => c.label === 'Confirm')
  assert.ok(confirmBtn)
  assert.equal(guest.activate(confirmBtn.id), true)
  assert.equal(guest.finished(), false)
  ui = draw()
  assert.equal(
    ui[0],
    'Root:confirmed|R:create,R:resume,R:pause,D:create:alpha,D:start,D:resume,D:pause,N:create,N:destroy,D:resume,D:pause,D:stop,D:destroy,R:result=77:-1:confirmed,R:resume',
  )

  // Back on root Activity exits cleanly
  guest.back()
  assert.equal(guest.finished(), true)
})

// ---------------------------------------------------------------------------
// 3. ColorMatrixColorFilter, LightingColorFilter, WebP, Clipboard, Time/Locale/Power/Location, openURL
// ---------------------------------------------------------------------------
const parityProbeSource = `
import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.ColorMatrix;
import android.graphics.ColorMatrixColorFilter;
import android.graphics.LightingColorFilter;
import android.graphics.Paint;
import android.location.Location;
import android.location.LocationManager;
import android.os.Bundle;
import android.os.PowerManager;
import android.provider.Settings;
import android.text.format.DateFormat;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.time.ZoneId;
import java.util.Locale;
import java.util.TimeZone;

class ParityWave2Probe extends Activity {
    TextView tv;
    String lastUrl = "none";

    static class FilterCanvasView extends View {
        Bitmap bmp;
        FilterCanvasView(Context c) {
            super(c);
            bmp = Bitmap.createBitmap(4, 4, Bitmap.Config.ARGB_8888);
        }
        @Override protected void onDraw(Canvas canvas) {
            Paint p1 = new Paint();
            p1.setColor(0xFF804020);
            p1.setColorFilter(new LightingColorFilter(0xFF8040, 0x102030));
            canvas.drawRect(0, 0, 10, 10, p1);
            canvas.drawBitmap(bmp, 0, 0, p1);

            ColorMatrix cm = new ColorMatrix();
            cm.setScale(0.5f, 1.0f, 2.0f, 1.0f);
            ColorMatrixColorFilter cmf = new ColorMatrixColorFilter(cm);
            Paint p2 = new Paint();
            p2.setColor(0xFF804020);
            p2.setColorFilter(cmf);
            canvas.drawRect(10, 0, 20, 10, p2);
            canvas.drawBitmap(bmp, 10, 0, p2);

            float[] inv = new float[]{
                -1, 0, 0, 0, 255,
                 0,-1, 0, 0, 255,
                 0, 0,-1, 0, 255,
                 0, 0, 0, 1, 0
            };
            Paint p3 = new Paint();
            p3.setColor(0xFF102030);
            p3.setColorFilter(new ColorMatrixColorFilter(inv));
            canvas.drawRect(20, 0, 30, 10, p3);
        }
    }

    void refresh() {
        ClipboardManager cb = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
        CharSequence clip = cb.getText();
        String clipText = clip != null ? clip.toString() : "empty";
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        LocationManager lm = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
        Location loc = lm.getLastKnownLocation("gps");
        String locStr = loc != null ? (Math.round(loc.getLatitude() * 100) + "," + Math.round(loc.getLongitude() * 100)) : "null";
        TimeZone tz = TimeZone.getDefault();
        TimeZone tokyo = TimeZone.getTimeZone("Asia/Tokyo");
        android.icu.util.TimeZone icuDef = android.icu.util.TimeZone.getDefault();
        int h1224 = Settings.System.getInt(getContentResolver(), "time_12_24", -1);
        boolean is24 = DateFormat.is24HourFormat(this);
        Locale defLoc = Locale.getDefault();
        int dir = getResources().getConfiguration().getLayoutDirection();
        long now = System.currentTimeMillis();

        // Decode a synthetic VP8L 2x2 WebP byte array
        byte[] webp = new byte[32];
        webp[0] = 'R'; webp[1] = 'I'; webp[2] = 'F'; webp[3] = 'F';
        webp[8] = 'W'; webp[9] = 'E'; webp[10] = 'B'; webp[11] = 'P';
        webp[12] = 'V'; webp[13] = 'P'; webp[14] = '8'; webp[15] = 'L';
        webp[20] = 0x2f;
        // width-1 = 1, height-1 = 1, hasAlpha = 1
        int bits = 1 | (1 << 14) | (1 << 28);
        webp[21] = (byte) (bits & 0xff);
        webp[22] = (byte) ((bits >>> 8) & 0xff);
        webp[23] = (byte) ((bits >>> 16) & 0xff);
        webp[24] = (byte) ((bits >>> 24) & 0xff);
        Bitmap wbmp = BitmapFactory.decodeByteArray(webp, 0, webp.length);
        String webpInfo = wbmp != null ? (wbmp.getWidth() + "x" + wbmp.getHeight() + ":" + wbmp.hasAlpha()) : "null";

        tv.setText(
            clipText + "|" +
            tz.getID() + ":" + tz.getRawOffset() + "|" +
            tokyo.getID() + ":" + tokyo.getRawOffset() + "|" +
            icuDef.getID() + "|" +
            ZoneId.systemDefault().getId() + "|" +
            defLoc.toLanguageTag() + ":dir=" + dir + "|" +
            is24 + ":" + h1224 + "|" +
            now + "|" +
            pm.isPowerSaveMode() + "|" +
            locStr + "|" +
            webpInfo + "|" +
            lastUrl
        );
    }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        tv = new TextView(this);
        root.addView(tv);
        root.addView(new FilterCanvasView(this), new LinearLayout.LayoutParams(40, 40));
        setContentView(root);
        refresh();
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        lastUrl = intent != null ? (intent.getAction() + ":" + intent.getDataString() + ":" + getIntent().getDataString()) : "null";
        ClipboardManager cb = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
        cb.setPrimaryClip(ClipData.newPlainText("url", "copied:" + intent.getDataString()));
        refresh();
    }
}
`

let parityDex
test('ColorMatrixColorFilter, LightingColorFilter, WebP, Clipboard, Time/Locale/Power/Location and openURL work end-to-end', sdkTest, t => {
  // Verify WebP header parser for VP8X, VP8L, VP8
  const vp8x = new Uint8Array(32)
  vp8x.set(strToU8('RIFF'), 0); vp8x.set(strToU8('WEBP'), 8); vp8x.set(strToU8('VP8X'), 12)
  vp8x[20] = 0x10 // alpha
  vp8x[24] = 99; vp8x[27] = 49 // 100x50
  assert.deepEqual(parseWebPHeader(vp8x), { width: 100, height: 50, hasAlpha: true })

  const labels = []
  const rectColors = []
  const filterOps = []
  const hostClipboardEvents = []
  const guest = openDex(parityDex ??= compileJava(parityProbeSource, 31), {
    android: { activity: 'ParityWave2Probe', target: 35 }, bundle: 'example.parity2', title: 'Parity2',
  }, {
    measure: (s, n) => s.length * n / 2, box() {}, label: s => labels.push(s), control() {},
    raster() {},
    operation(code, words, floats) {
      if (code === 7) rectColors.push(words[8] >>> 0)
      if (code === 66) filterOps.push({ code, mul: words[0] >>> 0, add: words[1] >>> 0 })
      if (code === 67) filterOps.push({ code, m0: floats[0], m6: floats[6], m12: floats[12], m18: floats[18] })
    },
  }, undefined, undefined, undefined, {
    onClipboard: v => hostClipboardEvents.push(v),
    decodeWebP: (_id, _bytes, w, h) => new Uint8Array(w * h * 4).fill(200),
  })
  t.after(() => guest.close())

  // Push host environment settings before first onCreate
  guest.clipboardSet('from-host')
  guest.setLocale('ar-SA')
  guest.setTimeZone('America/New_York')
  guest.setHour24(true)
  guest.setClock(1700000000000)
  guest.setLowPower(true)
  guest.setLocation(35.6762, 139.6503)

  guest.configure(phone, false)
  guest.render()

  // Check filtered solid colors:
  // 1) LightingColorFilter(0xFF8040, 0x102030) on 0xFF804020:
  //    r = round(0x80*0xFF/255)+0x10 = 0x80+0x10 = 0x90
  //    g = round(0x40*0x80/255)+0x20 = 0x20+0x20 = 0x40
  //    b = round(0x20*0x40/255)+0x30 = 0x08+0x30 = 0x38
  //    => 0xFF904038
  assert.equal(rectColors[0], 0xFF904038)
  // 2) ColorMatrix.setScale(0.5, 1.0, 2.0, 1.0) on 0xFF804020:
  //    r = 0x40, g = 0x40, b = 0x40 => 0xFF404040
  assert.equal(rectColors[1], 0xFF404040)
  // 3) Invert matrix on 0xFF102030 => 0xFFEFDFCF
  assert.equal(rectColors[2], 0xFFEFDFCF)

  // Check bitmap filter ops 66 and 67 emitted
  assert.deepEqual(filterOps[0], { code: 66, mul: 0xFF8040, add: 0x102030 })
  assert.deepEqual(filterOps[1], { code: 67, m0: 0.5, m6: 1, m12: 2, m18: 1 })

  // Check host locale (ar-SA -> RTL dir=1), timeZone (America/New_York at 2023-11-14 = EST -5h = -18000000),
  // Asia/Tokyo (+9h = +32400000), hour24, clockMs, lowPower, location, WebP 2x2:true, clipboard
  assert.equal(
    labels[0],
    'from-host|America/New_York:-18000000|Asia/Tokyo:32400000|America/New_York|America/New_York|ar-SA:dir=1|true:24|1700000000000|true|3568,13965|2x2:true|none',
  )

  // Dispatch openURL -> invokes Activity.onNewIntent(ACTION_VIEW, uri), updates getIntent(), writes to ClipboardManager
  assert.equal(guest.openURL('cosmos://session/abc123'), true)
  assert.equal(guest.clipboardGet(), 'copied:cosmos://session/abc123')
  assert.deepEqual(hostClipboardEvents, ['copied:cosmos://session/abc123'])

  labels.length = 0
  guest.render()
  assert.ok(labels[0].includes('copied:cosmos://session/abc123|'))
  assert.ok(labels[0].endsWith('|android.intent.action.VIEW:cosmos://session/abc123:cosmos://session/abc123'))
})

test('dexActivity Session exposes openURL, clipboard, shake, clearData and propagates configuration updates', sdkTest, async () => {
  const { outputFiles } = buildSync({ entryPoints: ['web/dex.ts'], bundle: true, format: 'iife', globalName: 'ui', write: false })
  const drawn = []
  const logs = []
  let cleared = 0
  const putPixels = []
  const ctx = {
    clearRect() { drawn.length = 0 }, setTransform() {}, resetTransform() {}, save() {}, restore() {},
    beginPath() {}, rect() {}, clip() {}, roundRect() {}, fill() {}, stroke() {}, fillRect() {},
    arc() {}, moveTo() {}, lineTo() {},
    drawImage() {},
    createImageData(w, h) { return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) } },
    putImageData(frame) { putPixels.push(Uint8Array.from(frame.data.slice(0, 4))) },
    getImageData(x, y, w, h) { return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4).fill(128) } },
    measureText: v => ({ width: v.length, fontBoundingBoxAscent: 12, fontBoundingBoxDescent: 4 }),
    fillText(t) { drawn.push(t) },
  }
  const makeCanvas = () => ({ width: 0, height: 0, getContext: () => ctx, setAttribute() {}, remove() {} })
  const realm = {
    queueMicrotask, setTimeout, clearTimeout, performance, TextEncoder, TextDecoder, crypto,
    document: { fonts: { add() {}, delete() {} }, createElement: makeCanvas },
  }
  const { dexActivity } = runInNewContext(outputFiles[0].text + ';ui', realm)
  const session = dexActivity({
    app: { id: 'p2', version: '1', title: 'P2', bundle: 'example.parity2', source: '', engine: 'dex', targets: ['android'], android: { activity: 'ParityWave2Probe', permissions: [], target: 35, dexCount: 1, nativeLibraries: 0, compose: false, unity: false, requiresSplits: false } },
    mount: { append() {} }, device: { id: 'pixel-7' }, display: phone, muted: true, dark: false,
    ready() {}, frame() {}, source() {}, error(m) { throw new Error(m) }, notice() {}, home() {}, request() {}, post() {},
    log(kind, val) { logs.push({ kind, val }) },
  }, parityDex, undefined, {
    save() {}, invalid() {},
    async clear() { cleared++ },
  })
  try {
    session.clipboard('set', 'session-clip')
    assert.equal(session.clipboard('get'), 'session-clip')
    session.event('configuration', JSON.stringify({
      locale: 'fr-FR', timeZone: 'Europe/Paris', hour24: true, clockMs: 1700000001234, lowPower: true,
      location: { latitude: 48.8566, longitude: 2.3522 },
    }))
    assert.equal(session.openURL('https://example.com/deep'), true)
    assert.equal(session.clipboard('get'), 'copied:https://example.com/deep')
    assert.ok(drawn.some(s => s.includes('Europe/Paris') && s.includes('fr-FR') && s.includes('true:24') && s.includes('1700000001234') && s.includes('4886,235')),
      'Expected configuration seam updates in drawn text: ' + JSON.stringify(drawn))
    // Verify Canvas2D pixel ColorFilter transforms (LightingColorFilter & ColorMatrixColorFilter) ran on drawBitmap
    // Input RGBA=(128,128,128,128):
    // Lighting(0xFF8040, 0x102030) => R=128+16=144, G=64+32=96, B=32+48=80, A=128
    assert.ok(putPixels.some(p => p[0] === 144 && p[1] === 96 && p[2] === 80 && p[3] === 128),
      'Expected LightingColorFilter bitmap pixel output: ' + JSON.stringify(putPixels))
    // ColorMatrix setScale(0.5, 1.0, 2.0, 1.0) => R=64, G=128, B=255, A=128
    assert.ok(putPixels.some(p => p[0] === 64 && p[1] === 128 && p[2] === 255 && p[3] === 128),
      'Expected ColorMatrixColorFilter bitmap pixel output: ' + JSON.stringify(putPixels))

    session.shake()
    assert.ok(logs.some(l => l.kind === 'android.shake'))

    await session.clearData()
    assert.equal(cleared, 1)
  } finally {
    session.dispose()
  }
})
