import assert from 'node:assert/strict'
import test from 'node:test'
import { javaFixture, runtime, sdkTest } from './dex-helpers.mjs'

// The same Java code runs on the JDK and in SDK-built DEX. Run the guest
// operations on successive button releases so each one has a real event
// budget and the retained string can move between calls.
const names = ['small', 'large', 'maximum', 'tight', 'buffer', 'sliced', 'malformed', 'finish']
const imports = `
import java.nio.*;
import java.nio.charset.*;
import java.util.Arrays;
import static java.nio.charset.StandardCharsets.UTF_8;
`
const checks = String.raw`
class Checks {
    static String retained;
    static CharsetEncoder encoder;
    static String report(String value, byte[] output) {
        int prior = retained == null ? 0 : retained.hashCode();
        retained = value;
        return prior + "/" + value.length() + "/" + value.hashCode()
            + "/" + output.length + "/" + Arrays.hashCode(output);
    }
    static void repeat(byte[] data, int at, int count, byte[] block) {
        System.arraycopy(block, 0, data, at, block.length);
        for (int n = block.length; n < count; n *= 2)
            System.arraycopy(data, at, data, at + n, Math.min(n, count - n));
    }
    static boolean streamed(String s, byte[] expected) {
        if (encoder == null) encoder = UTF_8.newEncoder()
            .onMalformedInput(CodingErrorAction.REPLACE)
            .onUnmappableCharacter(CodingErrorAction.REPLACE);
        encoder.reset();
        if (encoder.replacement()[0] != '?') return false;
        CharBuffer chars = CharBuffer.allocate(8192);
        ByteBuffer bytes = ByteBuffer.allocate(8192 * (int)encoder.maxBytesPerChar());
        byte[] actual = new byte[expected.length];
        int consumed = 0, written = 0, carried = 0;
        while (consumed < s.length()) {
            int count = Math.min(chars.remaining(), s.length() - consumed);
            s.getChars(consumed, consumed + count, chars.array(), chars.position());
            consumed += count;
            chars.position(chars.position() + count);
            chars.flip();
            if (!encoder.encode(chars, bytes, consumed == s.length()).isUnderflow()) return false;
            System.arraycopy(bytes.array(), 0, actual, written, bytes.position());
            written += bytes.position();
            bytes.clear();
            // The fourth chunk ends on a high surrogate. Carry it to
            // the next iteration without encoding a replacement byte.
            carried += chars.remaining();
            chars.compact();
        }
        return encoder.flush(bytes).isUnderflow() && carried > 0 && written == actual.length
            && Arrays.equals(expected, actual);
    }
    static String catalog(int size) throws Exception {
        byte[] data = new byte[size];
        byte[] row = "{\"name\":\"Café 漢 🪐\",\"release\":2032,\"ready\":false},".getBytes(UTF_8);
        int used = (size - 6) / row.length * row.length;
        data[0] = '[';
        repeat(data, 1, used, row);
        System.arraycopy("null]".getBytes(), 0, data, used + 1, 5);
        Arrays.fill(data, used + 6, size, (byte)' ');
        String s = new String(data, "uTf-8");
        byte[] encoded = s.getBytes(UTF_8);
        if (!Arrays.equals(data, encoded)) return "byte mismatch";
        if (!streamed(s, data)) return "stream mismatch";
        data[1] = 0;
        String copy = new String(s);
        if (s == copy || !copy.equals(s) || copy.charAt(1) != '{') return "aliased";
        return report(copy, encoded);
    }
    static String small() throws Exception { return catalog(164098); }
    static String large() throws Exception { return catalog(866436); }
    static String maximum() {
        byte[] data = new byte[1048576];
        repeat(data, 0, data.length, "ABC\0def\1770123456789".getBytes());
        String s = new String(data);
        byte[] encoded = s.getBytes();
        if (!Arrays.equals(data, encoded)) return "byte mismatch";
        return report(s, encoded);
    }
    static String tight() {
        // Before collection, ten full strings leave fewer than 1,048,576
        // UTF-16 units in the 22 MiB arena. The decoded text still fits.
        String second = retained;
        for (int i = 1; i < 10; ++i) second = new String(second);
        byte[] data = new byte[1048576];
        repeat(data, 0, data.length, "é".getBytes(UTF_8));
        String s = new String(data, UTF_8);
        return second.hashCode() + "/" + report(s, s.getBytes(UTF_8));
    }
    static String buffer() {
        byte[] data = new byte[1048576];
        repeat(data, 0, data.length, "AB\0🪐C".getBytes(UTF_8));
        String s = new String(data, UTF_8);
        if (!UTF_8.newEncoder().canEncode(s)) return "unencodable";
        ByteBuffer buffer = UTF_8.encode(s);
        byte[] output = new byte[buffer.remaining()];
        buffer.get(output);
        if (!Arrays.equals(data, output)) return "buffer mismatch";
        return report(s, output);
    }
    static String sliced() throws Exception {
        byte[] data = new byte[164105];
        Arrays.fill(data, (byte)'b');
        byte[] pair = "🪐".getBytes();
        System.arraycopy(pair, 0, data, 3, 4);
        System.arraycopy(pair, 0, data, 8191, 4);
        System.arraycopy(pair, 0, data, data.length - 8, 4);
        String s = new String(data, 3, 164098, UTF_8);
        // Splitting both outer pairs leaves unpaired low and high units.
        String sub = s.substring(1, s.length() - 1);
        return report(sub, sub.getBytes("UTF-8"));
    }
    static String malformed() {
        byte[] data = new byte[164098];
        Arrays.fill(data, (byte)'a');
        byte[] bad = {-19,-96,-128, -30,-126, 65, -12,-112,-128,-128, -17,-65,-67};
        System.arraycopy(bad, 0, data, 65534, bad.length);
        data[data.length - 3] = -16;
        data[data.length - 2] = -97;
        data[data.length - 1] = -86;
        String s = new String(data, 0, data.length);
        return report(s, s.getBytes(UTF_8));
    }
    static String finish() { return report("", new byte[0]); }
}`
const limits = [
  ['Expanded', 'reject UTF-8 output beyond one MiB', `
    data[data.length - 1] = -1;
    return new String(data, UTF_8).getBytes(UTF_8).length;`,
  /Invalid or oversized DEX array \(1048578\)/],
  ['Longer', 'reject strings beyond 1,048,576 UTF-16 units', `
    return new String(data, UTF_8).concat("!").length();`,
  /DEX string heap limit exceeded \(1048577\)/],
  ['Full', 'cannot exceed the 22 MiB character arena', `
    String copy = new String(data, UTF_8);
    for (int i = 1; i < 11; ++i) copy = new String(copy);
    return copy.length();`,
  /DEX string heap limit exceeded \(1048576\)/],
  ['Budget', 'charge both passes of repeated encoding to the event', `
    String s = new String(data, UTF_8);
    int total = 0;
    for (int i = 0; i < 5; i++) total += s.getBytes(UTF_8).length;
    return total;`,
  /DEX work limit exceeded/, true],
]
const android = `
class Probe extends Activity {
    int step;
    String next() throws Exception {
        switch (step++ % ${names.length}) {
            ${names.map((name,i) => 'case '+i+': return Checks.'+name+'();').join('\n')}
            default: return "unexpected step";
        }
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        android.widget.Button b = new android.widget.Button(this);
        b.setAllCaps(false);
        b.setText("start");
        b.setOnClickListener(v -> {
            try { b.setText(next()); } catch (Exception e) { b.setText("unexpected failure"); }
        });
        setContentView(b);
    }
}
${limits.map(([name,,body,,onBack]) => `
class ${name} extends Activity {
    int run(byte[] data) { ${body} }
    android.widget.Button b;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        b = new android.widget.Button(this);
        b.setText("start");
        ${onBack ? '' : 'b.setOnClickListener(v -> b.setText("" + run(new byte[1048576])));'}
        setContentView(b);
    }
    ${onBack ? 'public void onBackPressed() { b.setText("" + run(new byte[1048576])); }' : ''}
}`).join('\n')}`

let compiled
const fixture = () => compiled ??= javaFixture({ imports, checks, names, android })

test('large UTF-8 Java strings round-trip and survive repeated collections like the JDK', sdkTest, t => {
  const { dex, expected } = fixture()
  for (const line of expected) assert.match(line, /^-?\d+(?:\/-?\d+){4,5}$/)
  const { guest, draw, click } = runtime(dex)
  t.after(() => guest.close())
  assert.deepEqual(draw(), ['start'])
  for (let pass = 0; pass < 2; pass++) {
    for (const [i, name] of names.entries()) assert.deepEqual(click(), [expected[i]], name)
  }
})

for (const [name, label,, failure, onBack] of limits) {
  test('large Java strings ' + label, sdkTest, t => {
    const { guest, draw, click } = runtime(fixture().dex, name)
    t.after(() => guest.close())
    draw()
    assert.throws(onBack ? () => guest.back() : click, failure)
  })
}
