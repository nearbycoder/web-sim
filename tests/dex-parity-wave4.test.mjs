import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import http from 'node:http'
import { setImmediate, setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { openDex } from '../runtime/android/dex.mjs'
import { pack, partLength, unpack } from '../runtime/http-protocol.mjs'
import { compileJava, phone, sdkTest } from './dex-helpers.mjs'

// ---------------------------------------------------------------------------
// 1. XML LayoutInflater, Activity.setContentView(int), Fragment.onCreateView,
//    Custom View(Context, AttributeSet), ImageView, ScrollView, RelativeLayout
// ---------------------------------------------------------------------------
const layoutProbeSource = `
import android.app.Activity;
import android.app.Fragment;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.drawable.Drawable;
import android.os.Bundle;
import android.util.AttributeSet;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.ProgressBar;
import android.widget.RelativeLayout;
import android.widget.ScrollView;
import android.widget.TextView;

class CustomBanner extends TextView {
    public String attrLabel = "";
    public CustomBanner(Context ctx, AttributeSet attrs) {
        super(ctx, attrs);
        if (attrs != null) {
            String v = attrs.getAttributeValue(null, "bannerTag");
            if (v != null) attrLabel = v;
        }
        setText("custom:" + attrLabel);
    }
}

class PanelFragment extends Fragment {
    static final int RES_FRAG = 0x7f0c0002;
    @Override
    public View onCreateView(LayoutInflater inflater, ViewGroup container, Bundle saved) {
        return inflater.inflate(RES_FRAG, container, false);
    }
}

class LayoutProbe extends Activity {
    static final int RES_MAIN = 0x7f0c0001;
    static final int RES_VEC = 0x7f080001;
    static final int ID_SCROLL = 0x7f0a0001;
    static final int ID_REL = 0x7f0a0002;
    static final int ID_HEADER = 0x7f0a0003;
    static final int ID_HERO = 0x7f0a0004;
    static final int ID_BANNER = 0x7f0a0005;
    static final int ID_EDIT = 0x7f0a0006;
    static final int ID_PROG = 0x7f0a0007;
    static final int ID_FRAG_HOST = 0x7f0a0008;
    static final int ID_FRAG_TEXT = 0x7f0a0009;
    static final int ID_STATUS = 0x7f0a000a;

    TextView status;
    PanelFragment frag;

    @Override
    public void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(RES_MAIN);

        ScrollView sv = (ScrollView) findViewById(ID_SCROLL);
        RelativeLayout rl = (RelativeLayout) findViewById(ID_REL);
        TextView header = (TextView) findViewById(ID_HEADER);
        ImageView hero = (ImageView) findViewById(ID_HERO);
        CustomBanner banner = (CustomBanner) findViewById(ID_BANNER);
        EditText edit = (EditText) findViewById(ID_EDIT);
        ProgressBar prog = (ProgressBar) findViewById(ID_PROG);
        status = (TextView) findViewById(ID_STATUS);

        // Exercise ImageView APIs
        boolean hadXmlDr = hero.getDrawable() != null;
        Bitmap bmp = Bitmap.createBitmap(32, 24, Bitmap.Config.ARGB_8888);
        hero.setImageBitmap(bmp);
        hero.setScaleType(ImageView.ScaleType.CENTER_CROP);
        boolean scaleOk = hero.getScaleType() == ImageView.ScaleType.CENTER_CROP;

        // Exercise ScrollView APIs
        sv.scrollTo(0, 45);
        int scrollY = sv.getScrollY();
        boolean fillVp = sv.isFillViewport();

        // Exercise EditText & ProgressBar APIs
        String hint = edit.getHint() != null ? edit.getHint().toString() : "";
        String editVal = edit.getText().toString();
        prog.incrementProgressBy(15);
        int progVal = prog.getProgress();

        // Exercise RelativeLayout.LayoutParams programmatic rule
        RelativeLayout.LayoutParams rlp = new RelativeLayout.LayoutParams(100, 40);
        rlp.addRule(RelativeLayout.BELOW, ID_HEADER);
        rlp.addRule(RelativeLayout.ALIGN_PARENT_RIGHT);
        boolean ruleOk = rlp.getRule(RelativeLayout.BELOW) == ID_HEADER && rlp.getRule(RelativeLayout.ALIGN_PARENT_RIGHT) != 0;

        // Exercise Fragment.onCreateView inflation
        frag = new PanelFragment();
        getFragmentManager().beginTransaction().add(ID_FRAG_HOST, frag, "panel").commit();

        // LayoutInflater.from(this) standalone inflation
        LayoutInflater inf = LayoutInflater.from(this);
        View detached = inf.inflate(PanelFragment.RES_FRAG, null, false);
        boolean detachedOk = detached instanceof FrameLayout && detached.findViewById(ID_FRAG_TEXT) != null;

        status.setText(
            "hdr=" + header.getText() +
            "|dr=" + hadXmlDr +
            "|sc=" + scaleOk +
            "|sy=" + scrollY +
            "|fv=" + fillVp +
            "|cb=" + banner.attrLabel +
            "|ed=" + hint + ":" + editVal +
            "|pg=" + progVal +
            "|rl=" + ruleOk +
            "|dt=" + detachedOk
        );
    }

    @Override
    public void onBackPressed() {
        View header = findViewById(ID_HEADER);
        View hero = findViewById(ID_HERO);
        View banner = findViewById(ID_BANNER);
        View fragView = frag.getView();
        TextView fragTv = fragView != null ? (TextView) fragView.findViewById(ID_FRAG_TEXT) : null;
        String fragText = fragTv != null ? fragTv.getText().toString() : "missing";
        status.setText(
            "fg=" + fragText +
            "|below1=" + (hero.getTop() >= header.getBottom()) +
            "|below2=" + (banner.getTop() >= hero.getBottom()) +
            "|center=" + (header.getLeft() > 0) +
            "|hero=" + (hero.getWidth() > 0 && hero.getHeight() > 0)
        );
    }
}
`

function xmlAttr(name, resourceId, type, data, string) {
  return { name, namespace: 'http://schemas.android.com/apk/res/android', resourceId, type, data: data >>> 0, string, raw: string }
}

function layoutXmlTree() {
  return {
    name: 'ScrollView',
    line: 1,
    attributeList: [
      xmlAttr('id', 16842960, 1, 0x7f0a0001),
      xmlAttr('layout_width', 16842996, 16, -1),
      xmlAttr('layout_height', 16842997, 16, -1),
      xmlAttr('fillViewport', 16843130, 18, 1),
    ],
    children: [
      {
        name: 'RelativeLayout',
        line: 2,
        attributeList: [
          xmlAttr('id', 16842960, 1, 0x7f0a0002),
          xmlAttr('layout_width', 16842996, 16, -1),
          xmlAttr('layout_height', 16842997, 16, -2),
          xmlAttr('padding', 16842965, 3, 0, '8dp'),
        ],
        children: [
          {
            name: 'TextView',
            line: 3,
            attributeList: [
              xmlAttr('id', 16842960, 1, 0x7f0a0003),
              xmlAttr('layout_width', 16842996, 16, -2),
              xmlAttr('layout_height', 16842997, 16, -2),
              xmlAttr('layout_alignParentTop', 16843150, 18, 1),
              xmlAttr('layout_centerHorizontal', 16843154, 18, 1),
              xmlAttr('text', 16843087, 3, 0, 'Wave4Header'),
              xmlAttr('textColor', 16842904, 28, 0xff224466),
              xmlAttr('textSize', 16842901, 3, 0, '18sp'),
            ],
          },
          {
            name: 'ImageView',
            line: 4,
            attributeList: [
              xmlAttr('id', 16842960, 1, 0x7f0a0004),
              xmlAttr('layout_width', 16842996, 3, 0, '64dp'),
              xmlAttr('layout_height', 16842997, 3, 0, '48dp'),
              xmlAttr('layout_below', 16843143, 1, 0x7f0a0003),
              xmlAttr('src', 16843033, 1, 0x7f080001),
              xmlAttr('scaleType', 16843037, 3, 0, 'fitCenter'),
            ],
          },
          {
            name: 'CustomBanner',
            line: 5,
            attributeList: [
              xmlAttr('id', 16842960, 1, 0x7f0a0005),
              xmlAttr('layout_width', 16842996, 16, -2),
              xmlAttr('layout_height', 16842997, 16, -2),
              xmlAttr('layout_below', 16843143, 1, 0x7f0a0004),
              { name: 'bannerTag', namespace: '', resourceId: 0, type: 3, data: 0, string: 'hello-attrs', raw: 'hello-attrs' },
            ],
          },
          {
            name: 'EditText',
            line: 6,
            attributeList: [
              xmlAttr('id', 16842960, 1, 0x7f0a0006),
              xmlAttr('layout_width', 16842996, 16, -1),
              xmlAttr('layout_height', 16842997, 16, -2),
              xmlAttr('layout_below', 16843143, 1, 0x7f0a0005),
              xmlAttr('hint', 16843088, 3, 0, 'TypeHere'),
              xmlAttr('text', 16843087, 3, 0, 'seed'),
            ],
          },
          {
            name: 'ProgressBar',
            line: 7,
            attributeList: [
              xmlAttr('id', 16842960, 1, 0x7f0a0007),
              xmlAttr('layout_width', 16842996, 16, -1),
              xmlAttr('layout_height', 16842997, 3, 0, '16dp'),
              xmlAttr('layout_below', 16843143, 1, 0x7f0a0006),
              xmlAttr('max', 16843062, 16, 100),
              xmlAttr('progress', 16843063, 16, 40),
            ],
          },
          {
            name: 'FrameLayout',
            line: 8,
            attributeList: [
              xmlAttr('id', 16842960, 1, 0x7f0a0008),
              xmlAttr('layout_width', 16842996, 16, -1),
              xmlAttr('layout_height', 16842997, 16, -2),
              xmlAttr('layout_below', 16843143, 1, 0x7f0a0007),
            ],
          },
          {
            name: 'TextView',
            line: 9,
            attributeList: [
              xmlAttr('id', 16842960, 1, 0x7f0a000a),
              xmlAttr('layout_width', 16842996, 16, -1),
              xmlAttr('layout_height', 16842997, 16, -2),
              xmlAttr('layout_below', 16843143, 1, 0x7f0a0008),
              xmlAttr('text', 16843087, 3, 0, 'pending'),
            ],
          },
        ],
      },
    ],
  }
}

function fragXmlTree() {
  return {
    name: 'FrameLayout',
    line: 1,
    attributeList: [
      xmlAttr('layout_width', 16842996, 16, -1),
      xmlAttr('layout_height', 16842997, 16, -2),
    ],
    children: [
      {
        name: 'TextView',
        line: 2,
        attributeList: [
          xmlAttr('id', 16842960, 1, 0x7f0a0009),
          xmlAttr('layout_width', 16842996, 16, -2),
          xmlAttr('layout_height', 16842997, 16, -2),
          xmlAttr('text', 16843087, 3, 0, 'FromFragmentXML'),
        ],
      },
    ],
  }
}

function vectorXmlTree() {
  return {
    name: 'vector',
    line: 1,
    attributeList: [
      xmlAttr('width', 16843097, 3, 0, '24dp'),
      xmlAttr('height', 16843093, 3, 0, '24dp'),
      xmlAttr('viewportWidth', 16843828, 4, 0x41c00000),
      xmlAttr('viewportHeight', 16843829, 4, 0x41c00000),
    ],
    children: [
      {
        name: 'path',
        line: 2,
        attributeList: [
          xmlAttr('fillColor', 16843780, 28, 0xff00aa44),
          xmlAttr('pathData', 16843781, 3, 0, 'M2,2 L22,2 L22,22 L2,22 Z'),
        ],
      },
    ],
  }
}

test('XML LayoutInflater, Activity.setContentView(int), Fragment.onCreateView, ImageView, ScrollView, RelativeLayout', sdkTest, t => {
  const dex = compileJava(layoutProbeSource, 34)
  const labels = []
  let bitmapDraws = 0
  let boxDraws = 0
  const guest = openDex(
    dex,
    { android: { activity: 'LayoutProbe', target: 35 }, bundle: 'example.layout', title: 'Layout' },
    {
      measure: (s, n) => s.length * n / 2,
      box() { boxDraws++ },
      label: s => labels.push(s),
      control() {},
      operation(code) { if (code === 20) bitmapDraws++ },
      batch(words, _scalars, start, end) {
        let i = start
        while (i < end) {
          const header = words[i]
          const op = header & 255
          const cells = (header >>> 8) & 255
          if (op === 20) bitmapDraws++
          i += 1 + cells * 2
        }
      },
    },
    undefined,
    undefined,
    undefined,
    {
      resourceXML(id) {
        if (id === 0x7f0c0001) return layoutXmlTree()
        if (id === 0x7f0c0002) return fragXmlTree()
        if (id === 0x7f080001) return vectorXmlTree()
        return undefined
      },
    },
  )
  t.after(() => guest.close())
  guest.configure(phone, false)
  guest.render()
  const joined = labels.join(' | ')
  assert.ok(joined.includes('Wave4Header'), 'Header text missing: ' + joined)
  assert.ok(joined.includes('custom:hello-attrs'), 'CustomBanner attrs missing: ' + joined)
  assert.ok(joined.includes('FromFragmentXML'), 'Fragment XML text missing: ' + joined)
  assert.ok(
    joined.includes('hdr=Wave4Header|dr=true|sc=true|sy=45|fv=true|cb=hello-attrs|ed=TypeHere:seed|pg=55|rl=true|dt=true'),
    'Unexpected status: ' + joined,
  )
  assert.ok(boxDraws > 0, 'Expected ProgressBar/box draws')
  assert.ok(bitmapDraws > 0, 'Expected ImageView bitmap draw on canvas')

  // Verify RelativeLayout geometry and Fragment.getView() after layout + lifecycle
  labels.length = 0
  guest.back()
  guest.render()
  assert.ok(
    labels.join(' | ').includes('fg=FromFragmentXML|below1=true|below2=true|center=true|hero=true'),
    'Unexpected layout/fragment check: ' + labels.join(' | '),
  )
})

// ---------------------------------------------------------------------------
// 2A. Streaming SSE / Chunked HTTP incremental delivery
// ---------------------------------------------------------------------------
const sseProbeSource = `
import android.app.Activity;
import android.os.Bundle;
import android.widget.TextView;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;

class SseProbe extends Activity implements Runnable {
    TextView output;
    final StringBuilder log = new StringBuilder();

    @Override
    public void onCreate(Bundle state) {
        super.onCreate(state);
        output = new TextView(this);
        output.setText("init");
        setContentView(output);
        new Thread(this).start();
    }

    @Override
    public void run() {
        try {
            HttpURLConnection conn = (HttpURLConnection) new URL("https://stream.test/events").openConnection();
            int code = conn.getResponseCode();
            log.append("code=").append(code);
            output.setText(log.toString());
            BufferedReader reader = new BufferedReader(new InputStreamReader(conn.getInputStream(), "UTF-8"));
            String line;
            while ((line = reader.readLine()) != null) {
                if (line.length() > 0) {
                    log.append("|").append(line);
                    output.setText(log.toString());
                }
            }
            log.append("|eof");
            output.setText(log.toString());
            reader.close();
        } catch (Exception e) {
            output.setText("err:" + e.getClass().getSimpleName() + ":" + e.getMessage());
        }
    }
}
`

test('Streaming SSE / chunked HTTP delivers chunks incrementally before stream EOF', sdkTest, async t => {
  const dex = compileJava(sseProbeSource, 34)
  const labels = []
  const actions = []
  let enqueueChunk
  let closeStream

  const bodyStream = new ReadableStream({
    start(controller) {
      controller.enqueue(pack({ status: 200, headers: { 'content-type': 'text/event-stream' } }))
      enqueueChunk = text => {
        const bytes = new TextEncoder().encode(text)
        controller.enqueue(partLength(bytes.byteLength))
        controller.enqueue(bytes)
      }
      closeStream = () => {
        controller.enqueue(partLength(0))
        controller.close()
      }
    },
  })

  const guest = openDex(
    dex,
    {
      bundle: 'example.sse',
      title: 'SSE',
      android: { activity: 'SseProbe', target: 35, internet: true, permissions: ['android.permission.INTERNET'], networkSecurityConfig: false },
    },
    { measure: (s, n) => s.length * n / 2, box() {}, label: s => labels.push(s), control() {} },
    undefined,
    {
      profile: 'offline',
      update: action => actions.push(action),
      store: { async load() { return { cookies: [] } }, async save() {} },
      async fetcher(_path, init) {
        unpack(init.body)
        return new Response(bodyStream, { headers: { 'x-web-sim-stream': '1' } })
      },
    },
  )
  t.after(() => guest.close())

  const draw = () => { labels.length = 0; guest.render(); return labels.join('') }
  const pump = async (n = 15) => {
    for (let i = 0; i < n; i++) {
      await setImmediate()
      for (const fn of actions.splice(0)) fn()
      if (guest.wakeDelay() === 1) guest.wake()
    }
    return draw()
  }

  guest.connectivity(true, true)
  guest.configure(phone, false)
  assert.equal(await pump(), 'code=200')

  // Emit chunk 1 while stream is STILL OPEN — guest must receive it immediately!
  enqueueChunk('data: first-event\n\n')
  assert.equal(await pump(), 'code=200|data: first-event')

  // Emit chunk 2 while stream is STILL OPEN
  enqueueChunk('data: second-event\n\n')
  assert.equal(await pump(), 'code=200|data: first-event|data: second-event')

  // Now close stream — guest must observe EOF cleanly
  closeStream()
  assert.equal(await pump(), 'code=200|data: first-event|data: second-event|eof')
})

// ---------------------------------------------------------------------------
// 2B. OkHttpClient.newWebSocket bidirectional text & close against local Node server
// ---------------------------------------------------------------------------
const wsProbeSource = `
package okhttp3;

import android.app.Activity;
import android.os.Bundle;
import android.widget.TextView;

interface WebSocket {
    Request request();
    long queueSize();
    boolean send(String text);
    boolean close(int code, String reason);
    void cancel();
}

abstract class WebSocketListener {
    public void onOpen(WebSocket ws, Response response) {}
    public void onMessage(WebSocket ws, String text) {}
    public void onClosing(WebSocket ws, int code, String reason) {}
    public void onClosed(WebSocket ws, int code, String reason) {}
    public void onFailure(WebSocket ws, Throwable t, Response response) {}
}

class HttpUrl {
    final String url;
    HttpUrl(String u) { this.url = u; }
}

class Request {
    final HttpUrl url;
    Request(String u) { this.url = new HttpUrl(u); }
}

class Response {
    int code;
    String message;
    Request request;
}

class OkHttpClient {
    public WebSocket newWebSocket(Request request, WebSocketListener listener) {
        throw new UnsupportedOperationException("intercepted by VM");
    }
}

class WsProbe extends Activity {
    TextView out;
    final StringBuilder log = new StringBuilder();
    WebSocket socket;

    @Override
    public void onCreate(Bundle state) {
        super.onCreate(state);
        out = new TextView(this);
        out.setText("connecting");
        setContentView(out);
        String url = getIntent().getStringExtra("ws_url");
        OkHttpClient client = new OkHttpClient();
        Request req = new Request(url);
        socket = client.newWebSocket(req, new WebSocketListener() {
            @Override
            public void onOpen(WebSocket ws, Response response) {
                log.append("open:").append(response != null ? response.code : -1);
                out.setText(log.toString());
                ws.send("hello-ws");
            }
            @Override
            public void onMessage(WebSocket ws, String text) {
                log.append("|msg:").append(text);
                out.setText(log.toString());
                ws.close(1000, "done");
            }
            @Override
            public void onClosing(WebSocket ws, int code, String reason) {
                log.append("|closing:").append(code);
                out.setText(log.toString());
            }
            @Override
            public void onClosed(WebSocket ws, int code, String reason) {
                log.append("|closed:").append(code).append(":").append(reason);
                out.setText(log.toString());
            }
            @Override
            public void onFailure(WebSocket ws, Throwable t, Response response) {
                log.append("|fail:").append(t != null ? t.getMessage() : "null");
                out.setText(log.toString());
            }
        });
    }
}
`

function startLocalWebSocketServer() {
  const server = http.createServer()
  const sockets = new Set()
  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key']
    const accept = createHash('sha1')
      .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64')
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    )
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    let buf = Buffer.alloc(0)
    socket.on('data', chunk => {
      buf = Buffer.concat([buf, chunk])
      while (buf.length >= 2) {
        const opcode = buf[0] & 0x0f
        const masked = (buf[1] & 0x80) !== 0
        let len = buf[1] & 0x7f
        let off = 2
        if (len === 126) {
          if (buf.length < 4) return
          len = buf.readUInt16BE(2); off = 4
        }
        const maskLen = masked ? 4 : 0
        if (buf.length < off + maskLen + len) return
        const mask = masked ? buf.subarray(off, off + 4) : null
        const payload = Buffer.from(buf.subarray(off + maskLen, off + maskLen + len))
        if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3]
        buf = buf.subarray(off + maskLen + len)
        if (opcode === 0x1) {
          // Echo text frame back with "echo:" prefix
          const reply = Buffer.from('echo:' + payload.toString('utf8'))
          const frame = Buffer.alloc(2 + reply.length)
          frame[0] = 0x81
          frame[1] = reply.length
          reply.copy(frame, 2)
          socket.write(frame)
        } else if (opcode === 0x8) {
          // Echo close frame back
          const frame = Buffer.alloc(2 + payload.length)
          frame[0] = 0x88
          frame[1] = payload.length
          payload.copy(frame, 2)
          socket.end(frame)
        }
      }
    })
  })
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      resolve({
        url: `ws://127.0.0.1:${port}/chat`,
        close: () => new Promise(done => {
          for (const s of sockets) s.destroy()
          server.close(() => done())
        }),
      })
    })
  })
}

test('OkHttpClient.newWebSocket connects, exchanges text messages, and closes cleanly against local Node WS server', sdkTest, async t => {
  const wsServer = await startLocalWebSocketServer()
  t.after(() => wsServer.close())

  const labels = []
  const actions = []
  const boundDex = compileJava(wsProbeSource.replace('getIntent().getStringExtra("ws_url")', `"${wsServer.url}"`), 34)
  const guest2 = openDex(
    boundDex,
    {
      bundle: 'example.ws',
      title: 'WS',
      android: { activity: 'okhttp3.WsProbe', target: 35, internet: true, permissions: ['android.permission.INTERNET'], networkSecurityConfig: false },
    },
    { measure: (s, n) => s.length * n / 2, box() {}, label: s => labels.push(s), control() {} },
    undefined,
    {
      profile: 'offline',
      update: action => actions.push(action),
      store: { async load() { return { cookies: [] } }, async save() {} },
      fetcher: async () => new Response(new Uint8Array()),
    },
  )
  t.after(() => guest2.close())

  const draw = () => { labels.length = 0; guest2.render(); return labels.join('') }
  guest2.connectivity(true, true)
  guest2.configure(phone, false)

  let text = ''
  for (let i = 0; i < 60; i++) {
    await delay(15)
    for (const fn of actions.splice(0)) fn()
    text = draw()
    if (text.includes('|closed:1000:done')) break
  }
  assert.equal(text, 'open:101|msg:echo:hello-ws|closed:1000:done')
})

// ---------------------------------------------------------------------------
// 3. In-Task JobScheduler / JobService & AlarmManager delayed + cancelled
// ---------------------------------------------------------------------------
const jobsAlarmsSource = `
import android.app.Activity;
import android.app.AlarmManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.Bundle;
import android.os.PersistableBundle;
import android.os.SystemClock;
import android.widget.TextView;

class SyncJobService extends JobService {
    public static String ran = "";
    @Override
    public boolean onStartJob(JobParameters params) {
        ran += "job:" + params.getJobId() + ":" + params.getExtras().getString("tag", "?") + ";";
        if (params.getJobId() == 103) {
            jobFinished(params, false);
            return true;
        }
        return false;
    }
    @Override
    public boolean onStopJob(JobParameters params) {
        return false;
    }
}

class AlarmTargetReceiver extends BroadcastReceiver {
    public static String fired = "";
    @Override
    public void onReceive(Context ctx, Intent intent) {
        fired += intent.getStringExtra("who") + ";";
    }
}

class JobsAlarmsProbe extends Activity {
    TextView out;
    String dynFired = "";
    BroadcastReceiver dyn;

    @Override
    public void onCreate(Bundle state) {
        super.onCreate(state);
        out = new TextView(this);
        setContentView(out);

        JobScheduler js = (JobScheduler) getSystemService(JOB_SCHEDULER_SERVICE);
        ComponentName svc = new ComponentName(this, SyncJobService.class);

        PersistableBundle b1 = new PersistableBundle();
        b1.putString("tag", "sync1");
        JobInfo j1 = new JobInfo.Builder(101, svc).setMinimumLatency(15).setExtras(b1).build();
        JobInfo j2 = new JobInfo.Builder(102, svc).setMinimumLatency(15).build();
        PersistableBundle b3 = new PersistableBundle();
        b3.putString("tag", "async3");
        JobInfo j3 = new JobInfo.Builder(103, svc).setMinimumLatency(15).setExtras(b3).build();

        int r1 = js.schedule(j1);
        int r2 = js.schedule(j2);
        int r3 = js.schedule(j3);
        int beforeCancel = js.getAllPendingJobs().size();
        boolean has101 = js.getPendingJob(101) != null;
        js.cancel(102);
        int afterCancel = js.getAllPendingJobs().size();

        // Register dynamic receiver for alarm broadcast too
        dyn = new BroadcastReceiver() {
            @Override
            public void onReceive(Context ctx, Intent intent) {
                dynFired += intent.getAction() + ";";
            }
        };
        registerReceiver(dyn, new IntentFilter("example.ALARM_PING"));

        AlarmManager am = (AlarmManager) getSystemService(ALARM_SERVICE);
        boolean canExact = am.canScheduleExactAlarms();
        long trigger = SystemClock.elapsedRealtime() + 20;

        Intent ia = new Intent(this, AlarmTargetReceiver.class);
        ia.setAction("example.ALARM_PING");
        ia.putExtra("who", "alarmA");
        PendingIntent piA = PendingIntent.getBroadcast(this, 1, ia, PendingIntent.FLAG_IMMUTABLE);

        Intent ib = new Intent(this, AlarmTargetReceiver.class);
        ib.putExtra("who", "alarmB");
        PendingIntent piB = PendingIntent.getBroadcast(this, 2, ib, PendingIntent.FLAG_IMMUTABLE);

        am.setExactAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, trigger, piA);
        am.set(AlarmManager.ELAPSED_REALTIME_WAKEUP, trigger, piB);
        am.cancel(piB);

        out.setText("sched=" + r1 + "," + r2 + "," + r3 + "|cnt=" + beforeCancel + "->" + afterCancel +
            "|has=" + has101 + "|exact=" + canExact);
    }

    @Override
    public void onBackPressed() {
        out.setText("ran=" + SyncJobService.ran + "|alm=" + AlarmTargetReceiver.fired + "|dyn=" + dynFired);
    }
}
`

test('JobScheduler/JobService and AlarmManager dispatch delayed work and honor cancellation', sdkTest, async t => {
  const dex = compileJava(jobsAlarmsSource, 34)
  const labels = []
  const guest = openDex(
    dex,
    { android: { activity: 'JobsAlarmsProbe', target: 35 }, bundle: 'example.jobs', title: 'Jobs' },
    { measure: (s, n) => s.length * n / 2, box() {}, label: s => labels.push(s), control() {} },
  )
  t.after(() => guest.close())

  const draw = () => { labels.length = 0; guest.render(); return labels.join('') }
  guest.configure(phone, false)
  assert.equal(draw(), 'sched=1,1,1|cnt=3->2|has=true|exact=true')
  assert.ok(guest.wakeDelay() > 0, 'Expected scheduled wakeDelay for pending jobs/alarms')

  await delay(40)
  guest.wake()
  guest.back()
  assert.equal(
    draw(),
    'ran=job:101:sync1;job:103:async3;|alm=alarmA;|dyn=example.ALARM_PING;',
  )
})

// ---------------------------------------------------------------------------
// 4. AudioManager, Vibrator/VibrationEffect, MediaPlayer, SoundPool, ToneGenerator
// ---------------------------------------------------------------------------
const mediaProbeSource = `
import android.app.Activity;
import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.media.SoundPool;
import android.media.ToneGenerator;
import android.os.Bundle;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.widget.TextView;

class MediaProbe extends Activity {
    TextView out;
    boolean completed = false;
    int loadedSoundId = 0;
    MediaPlayer player;
    String base;

    @Override
    public void onCreate(Bundle state) {
        super.onCreate(state);
        out = new TextView(this);
        setContentView(out);

        AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        int maxVol = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
        am.setStreamVolume(AudioManager.STREAM_MUSIC, 12, 0);
        int vol = am.getStreamVolume(AudioManager.STREAM_MUSIC);
        am.setRingerMode(AudioManager.RINGER_MODE_VIBRATE);
        int ringer = am.getRingerMode();
        int focus = am.requestAudioFocus(null, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN);
        int abandon = am.abandonAudioFocus(null);

        Vibrator vib = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
        boolean hasVib = vib.hasVibrator();
        vib.vibrate(40);
        vib.vibrate(VibrationEffect.createOneShot(75, 200));
        vib.vibrate(VibrationEffect.createWaveform(new long[] { 10, 30, 20 }, -1));
        vib.cancel();

        ToneGenerator tg = new ToneGenerator(AudioManager.STREAM_MUSIC, 80);
        boolean toneOk = tg.startTone(ToneGenerator.TONE_PROP_BEEP, 100);
        tg.stopTone();
        tg.release();

        SoundPool sp = new SoundPool.Builder().setMaxStreams(4).build();
        sp.setOnLoadCompleteListener(new SoundPool.OnLoadCompleteListener() {
            @Override
            public void onLoadComplete(SoundPool pool, int sampleId, int status) {
                loadedSoundId = sampleId;
            }
        });
        int sid = sp.load("/sound/click.ogg", 1);
        int streamId = sp.play(sid, 0.8f, 0.8f, 1, 0, 1.0f);
        sp.release();

        player = new MediaPlayer();
        try {
            player.setDataSource("test://clip.mp3");
            player.prepare();
        } catch (Exception e) {
            throw new RuntimeException(e);
        }
        int dur = player.getDuration();
        player.setOnCompletionListener(new MediaPlayer.OnCompletionListener() {
            @Override
            public void onCompletion(MediaPlayer mp) {
                completed = true;
                out.setText(base + "|done=" + completed + "|playing=" + mp.isPlaying() + "|pos=" + mp.getCurrentPosition());
            }
        });
        player.start();
        boolean playingNow = player.isPlaying();
        boolean musicActive = am.isMusicActive();
        player.seekTo(dur - 20);
        int afterSeek = player.getCurrentPosition();

        base = "vol=" + vol + "/" + maxVol + "|ring=" + ringer + "|foc=" + focus + "," + abandon +
            "|vib=" + hasVib + "|tone=" + toneOk + "|sp=" + sid + "," + streamId +
            "|mp=" + dur + "," + playingNow + "," + musicActive + "," + afterSeek;
        out.setText(base);
    }
}
`

test('AudioManager, Vibrator/VibrationEffect, ToneGenerator, SoundPool, and MediaPlayer work end-to-end', sdkTest, async t => {
  const dex = compileJava(mediaProbeSource, 34)
  const labels = []
  const vibrations = []
  const audioOps = []
  const guest = openDex(
    dex,
    { android: { activity: 'MediaProbe', target: 35 }, bundle: 'example.media', title: 'Media' },
    { measure: (s, n) => s.length * n / 2, box() {}, label: s => labels.push(s), control() {} },
    undefined,
    undefined,
    undefined,
    {
      media: {
        vibrate(ms, amp) { vibrations.push([ms, amp]) },
        audio(op, id, a, b, data) {
          audioOps.push([op, id, a, b, data])
          if (op === 3) return 80 // report 80ms clip duration for fast completion test
          return 0
        },
      },
    },
  )
  t.after(() => guest.close())

  const draw = () => { labels.length = 0; guest.render(); return labels.join('') }
  guest.configure(phone, false)
  const initial = draw()
  assert.equal(initial, 'vol=12/15|ring=1|foc=1,1|vib=true|tone=true|sp=1,1|mp=80,true,true,60')
  assert.deepEqual(vibrations, [[40, 255], [75, 200], [60, 180], [0, 0]])
  assert.ok(audioOps.some(op => op[0] === 1 && op[2] === 100), 'Expected ToneGenerator audio op')
  assert.ok(audioOps.some(op => op[0] === 2 && op[1] === 1), 'Expected SoundPool play op')
  assert.ok(audioOps.some(op => op[0] === 3 && op[4] === 'test://clip.mp3'), 'Expected MediaPlayer prepare op')
  assert.ok(audioOps.some(op => op[0] === 4), 'Expected MediaPlayer start op')

  // Wait for MediaPlayer completion callback (remaining 20ms)
  await delay(35)
  guest.wake()
  assert.equal(draw(), initial + '|done=true|playing=false|pos=80')
})

// ---------------------------------------------------------------------------
// 5. VM Ceilings: Array cap > 40960 (up to 131072) & Deep Register Stack (> 20766)
// ---------------------------------------------------------------------------
const ceilingsProbeSource = `
import android.app.Activity;
import android.os.Bundle;
import android.widget.TextView;

class CeilingsProbe extends Activity {
    // Frame with ~36 registers per call; 620 deep -> ~27,000+ register stack words (> old 16,896 limit & > Dex 20,766)
    static int deepSum(int n) {
        if (n <= 0) return 0;
        int a1 = n + 1, a2 = n + 2, a3 = n + 3, a4 = n + 4;
        int a5 = n + 5, a6 = n + 6, a7 = n + 7, a8 = n + 8;
        int a9 = a1 ^ a2, a10 = a3 ^ a4, a11 = a5 ^ a6, a12 = a7 ^ a8;
        int a13 = a9 + a10, a14 = a11 + a12;
        int sub = deepSum(n - 1);
        return sub + ((a13 + a14) == (a9 + a10 + a11 + a12) ? 1 : 0);
    }

    @Override
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Object[] bigObj = new Object[40960];
        bigObj[0] = "first";
        bigObj[40959] = "last";
        int[] bigInt = new int[65536];
        bigInt[0] = 7;
        bigInt[65535] = 42;
        int depth = deepSum(620);

        TextView tv = new TextView(this);
        tv.setText(bigObj.length + ":" + bigObj[0] + ":" + bigObj[40959] + "|" +
                   bigInt.length + ":" + bigInt[0] + ":" + bigInt[65535] + "|stack=" + depth);
        setContentView(tv);
    }
}
`

test('VM ceilings support arrays > 40960 (new Object[40960], new int[65536]) and deep register stacks (> 20766 words)', sdkTest, t => {
  const dex = compileJava(ceilingsProbeSource, 34)
  const labels = []
  const guest = openDex(
    dex,
    { android: { activity: 'CeilingsProbe', target: 35 }, bundle: 'example.ceilings', title: 'Ceilings' },
    { measure: (s, n) => s.length * n / 2, box() {}, label: s => labels.push(s), control() {} },
  )
  t.after(() => guest.close())
  guest.configure(phone, false)
  guest.render()
  assert.equal(labels.join(''), '40960:first:last|65536:7:42|stack=620')
})
