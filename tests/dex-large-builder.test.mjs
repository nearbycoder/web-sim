import assert from 'node:assert/strict'
import test from 'node:test'
import { javaFixture, runtime, sdkTest } from './dex-helpers.mjs'

const names = ['transcript', 'snapshot', 'edit', 'maximum', 'finish']
const checks = String.raw`
class Checks {
    static String previous;
    static String report(String s) {
        int prior = previous == null ? 0 : previous.hashCode();
        previous = s;
        return prior + "/" + s.length() + "/" + s.hashCode();
    }
    static String transcript() {
        String body = new String(new byte[113521], java.nio.charset.StandardCharsets.UTF_8);
        StringBuilder b = new StringBuilder();
        b.append(body);
        String first = b.toString();
        b.setCharAt(0, 'X');
        b.append(body, 1, body.length()).append("🪐");
        return first.hashCode() + "/" + report(b.toString());
    }
    static String snapshot() {
        StringBuilder b = new StringBuilder();
        b.setLength(65536);
        b.setCharAt(65535, 'a');
        String first = b.substring(0);
        b.setCharAt(65535, 'b');
        String second = b.toString();
        b.setLength(0);
        b.append("new");
        return first.hashCode() + "/" + second.hashCode() + "/" + report(b.toString());
    }
    static String edit() {
        StringBuilder b = new StringBuilder("header");
        b.setLength(65535);
        b.append("🪐");
        b.insert(65535, 'a').delete(1, 3);
        b.append(b);
        String s = b.substring(0, b.length());
        b.deleteCharAt(1);
        return s.hashCode() + "/" + report(b.toString());
    }
    static String maximum() {
        StringBuilder b = new StringBuilder();
        b.setLength(1048575);
        b.append('X');
        return report(b.toString());
    }
    static String finish() { return report("done"); }
}`
const android = `
class Probe extends Activity {
    int step;
    String next() {
        switch (step++ % ` + names.length + `) {
            ` + names.map((name, i) => 'case ' + i + ': return Checks.' + name + '();').join('\n') + `
            default: return "unexpected step";
        }
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        android.widget.Button b = new android.widget.Button(this);
        b.setText("start");
        b.setAllCaps(false);
        b.setOnClickListener(v -> b.setText(next()));
        setContentView(b);
    }
}
class Overflow extends Activity {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        android.widget.Button b = new android.widget.Button(this);
        b.setText("start");
        b.setOnClickListener(v -> {
            StringBuilder builder = new StringBuilder();
            builder.setLength(1048576);
            builder.append('x');
            b.setText("" + builder.length());
        });
        setContentView(b);
    }
}`
let compiled
const fixture = () => compiled ??= javaFixture({ imports: '', checks, names, android })

test('Java builders match the JDK across large writes, snapshots, edits and collection', sdkTest, t => {
  const { dex, expected } = fixture()
  const { guest, draw, click } = runtime(dex)
  t.after(() => guest.close())
  assert.deepEqual(draw(), ['start'])
  for (const [i, name] of names.entries()) assert.deepEqual(click(), [expected[i]], name)
})

test('Java builders reject a write beyond the guest string limit', sdkTest, t => {
  const { guest, draw, click } = runtime(fixture().dex, 'Overflow')
  t.after(() => guest.close())
  draw()
  assert.throws(click, /DEX string exceeds the maximum length \(1048577\)/)
})
