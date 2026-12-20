import assert from 'node:assert/strict'
import test from 'node:test'
import { javaFixture, runtime, sdkTest } from './dex-helpers.mjs'

const names = ['lookups','bounds','slices','offsets','nested','failure','content','contentUnits','shortCircuit','contentError']
const checks = `
class Sequence implements CharSequence {
    final String text;
    String calls = "";
    Sequence(String text) { this.text = text; }
    public int length() { calls += "L"; return text.length(); }
    public char charAt(int i) { calls += i; return text.charAt(i); }
    public CharSequence subSequence(int i,int j) { throw new IllegalStateException(); }
    public String toString() { throw new IllegalStateException(); }
}
class Wrapped extends Sequence {
    Sequence inner;
    Wrapped(Sequence inner) { super(inner.text); this.inner = inner; }
    public char charAt(int i) { return (char)Character.codePointAt(inner,i); }
}
class Checks {
    static String content() {
        String s = "AB🙂";
        Sequence guest = new Sequence(s);
        java.nio.CharBuffer b = java.nio.CharBuffer.wrap(("!" + s).toCharArray());
        b.position(1);
        return s.contentEquals(guest) + "/" + guest.calls + "/" + s.contentEquals(new StringBuilder(s))
            + "/" + s.contentEquals(b) + "/" + s.contentEquals((CharSequence)s)
            + "/" + "".contentEquals(new Sequence("")) + "/" + s.contentEquals(new StringBuilder("AB🙃"));
    }
    static String contentUnits() {
        String text = "X" + (char)0xd803 + "Z" + (char)0xdc02;
        Sequence s = new Sequence(text);
        StringBuffer b = new StringBuffer(text);
        return text.contentEquals(new Wrapped(s)) + "/" + s.calls + "/" + text.contentEquals(b)
            + "/" + text.contentEquals((CharSequence)b.append('!'));
    }
    static String shortCircuit() {
        Sequence s = new Sequence("abc");
        String answer = "a".contentEquals(s) + "/" + s.calls;
        s.calls = "";
        return answer + "/" + "abc".contentEquals(s) + "/" + s.calls
            + "/" + "aXc".contentEquals(s) + "/" + s.calls;
    }
    static String contentError() {
        Sequence throwing = new Sequence("x") {
            public char charAt(int i) { throw new IllegalArgumentException("unreadable"); }
        };
        String out = "";
        try { "x".contentEquals((CharSequence)null); }
        catch (NullPointerException expected) { out += "null/"; }
        try { "x".contentEquals(throwing); }
        catch (IllegalArgumentException expected) { out += expected.getMessage(); }
        try { "x".contentEquals(new Sequence("x") {
            public int length() { throw new IllegalStateException("length"); }
        }); }
        catch (IllegalStateException expected) { out += "/" + expected.getMessage(); }
        return out;
    }
    static String lookups() {
        Sequence s = new Sequence("A😃B");
        return Character.codePointAt(s,0) + "/" + Character.codePointAt(s,1)
            + "/" + Character.codePointBefore(s,3) + "/" + Character.codePointBefore(s,4) + "/" + s.calls;
    }
    static String slices() {
        Sequence s = new Sequence("a😃" + (char)0xd801 + "b" + (char)0xdc02);
        int hash = 0;
        for (int i=0; i<=s.text.length(); i++)
            for (int j=i; j<=s.text.length(); j++) hash = hash*31 + Character.codePointCount(s,i,j);
        return hash + "/" + Character.codePointAt(s,3) + "/" + Character.codePointBefore(s,6);
    }
    static String offsets() {
        Sequence s = new Sequence("A😃B🙂Z");
        return Character.offsetByCodePoints(s,0,2) + "/" + Character.offsetByCodePoints(s,7,-4)
            + "/" + Character.offsetByCodePoints(s,2,0) + "/" + Character.offsetByCodePoints(s,2,1)
            + "/" + Character.offsetByCodePoints(s,5,-1) + "/" + s.calls;
    }
    static String bounds() {
        Sequence s = new Sequence("😃");
        String out = "";
        try { Character.codePointAt(s,2); } catch (IndexOutOfBoundsException expected) { out += "a"; }
        try { Character.codePointBefore(s,0); } catch (IndexOutOfBoundsException expected) { out += "b"; }
        try { Character.codePointCount(s,-1,1); } catch (IndexOutOfBoundsException expected) { out += "c"; }
        try { Character.codePointCount(s,1,0); } catch (IndexOutOfBoundsException expected) { out += "d"; }
        try { Character.offsetByCodePoints(s,0,2); } catch (IndexOutOfBoundsException expected) { out += "e"; }
        try { Character.offsetByCodePoints(s,3,-1); } catch (IndexOutOfBoundsException expected) { out += "f"; }
        try { Character.offsetByCodePoints(s,2,-2); } catch (IndexOutOfBoundsException expected) { out += "g"; }
        return out;
    }
    static String nested() {
        Sequence s = new Sequence("ABC");
        Wrapped outer = new Wrapped(s);
        return Character.codePointBefore(outer,2) + "/" + Character.codePointAt(outer,2)
            + "/" + Character.codePointCount(outer,0,3) + "/" + s.calls;
    }
    static String failure() {
        Sequence s = new Sequence("🤔") {
            public char charAt(int i) {
                if (i == 1) throw new IllegalArgumentException("second");
                return super.charAt(i);
            }
        };
        try { Character.codePointAt(s,0); return "!"; }
        catch (IllegalArgumentException expected) { return expected.getMessage() + "/" + s.calls; }
    }
}
`

const android = `
class HugeSequence extends Activity {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Sequence sequence = new Sequence("") {
            public int length() { return Integer.MAX_VALUE; }
            public char charAt(int i) { return 'a'; }
        };
        Character.codePointCount(sequence,0,Integer.MAX_VALUE);
    }
}
class StuckRead extends Activity {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        "a".contentEquals(new Sequence("a") {
            public char charAt(int i) { while (true) {} }
        });
    }
}
`

let compiled
const fixture = () => compiled ??= javaFixture({imports: '', checks, names, android})
for (const [i, name] of names.entries()) test('Character on a guest CharSequence ' + name + ' agrees with the JDK', sdkTest, t => {
  const {dex, expected} = fixture()
  const {guest, draw} = runtime(dex, 'Check' + name)
  t.after(() => guest.close())
  assert.deepEqual(draw(), [expected[i]])
})

test('guest CharSequence iteration uses the original event budget even when length is unbounded', sdkTest, () => {
  const {dex} = fixture()
  assert.throws(() => runtime(dex,'HugeSequence'), /DEX (instruction|work) limit exceeded/)
})

test('String.contentEquals cannot reset the work limit in a guest charAt', sdkTest, () => {
  const {dex} = fixture()
  assert.throws(() => runtime(dex,'StuckRead'), /DEX instruction limit exceeded/)
})
