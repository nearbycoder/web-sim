import assert from 'node:assert/strict'
import test from 'node:test'
import { javaFixture, runtime, sdkTest } from './dex-helpers.mjs'

const imports = `
import java.nio.*;
import java.nio.charset.*;
import java.util.Arrays;
import static java.nio.charset.StandardCharsets.*;
`
const names = ['basic', 'boundaries', 'malformed', 'unmappable', 'replacement', 'wide', 'lifecycle', 'results',
  'representable', 'convenience', 'retry']
const checks = String.raw`
class Checks {
    static CharBuffer chars(String s) { return CharBuffer.wrap(s.toCharArray()); }
    static String span(ByteBuffer b) {
        byte[] data = new byte[b.remaining()];
        b.get(data);
        return data.length + ":" + Arrays.hashCode(data);
    }
    static String info(Charset charset) throws Exception {
        CharsetEncoder e = charset.newEncoder();
        if (e.charset() != charset || e.malformedInputAction() != CodingErrorAction.REPORT ||
            e.unmappableCharacterAction() != CodingErrorAction.REPORT) return "bad default";
        e.onMalformedInput(CodingErrorAction.REPLACE).onUnmappableCharacter(CodingErrorAction.REPLACE);
        CharBuffer src = chars("xA\0é漢🪐\ud800X\udc00z");
        src.position(1);
        src.limit(src.limit()-1);
        ByteBuffer bytes = e.encode(src);
        return (int)(e.averageBytesPerChar()*100) + "/" + (int)e.maxBytesPerChar() + "/"
            + Arrays.hashCode(e.replacement()) + "/" + src.position() + "/" + span(bytes) + ";";
    }
    static String basic() throws Exception {
        return info(UTF_8) + info(UTF_16) + info(UTF_16BE) + info(UTF_16LE) + info(US_ASCII) + info(ISO_8859_1);
    }
    static String probe(Charset cs) {
        CharsetEncoder e = cs.newEncoder().onMalformedInput(CodingErrorAction.IGNORE)
            .onUnmappableCharacter(CodingErrorAction.REPLACE);
        CharBuffer in = chars("\udc00A🪐\ud800");
        in.position(1);
        in = in.slice().asReadOnlyBuffer();
        in.position(1);
        in.limit(3);
        String value = e.canEncode('a') + "/" + e.canEncode('é') + "/" + e.canEncode('\ud800')
            + "/" + e.canEncode("") + "/" + e.canEncode("abc\udc00") + "/" + e.canEncode(in)
            + "/" + e.canEncode(new StringBuilder("é")) + "/" + in.position();
        ByteBuffer out = ByteBuffer.allocate(12);
        e.encode(in, out, false);
        value += "/" + e.canEncode('a');
        try { e.canEncode("a"); } catch (IllegalStateException ex) { value += "I"; }
        e.encode(in, out, true);
        e.flush(out);
        return value + "/" + e.canEncode("a") + "/" + (e.malformedInputAction() == CodingErrorAction.IGNORE)
            + "/" + (e.unmappableCharacterAction() == CodingErrorAction.REPLACE) + ";";
    }
    static String representable() {
        return probe(UTF_8) + probe(US_ASCII) + probe(ISO_8859_1) + probe(UTF_16LE);
    }
    static String shortcut(Charset cs) {
        String value = "aé🪐\ud800b";
        CharBuffer in = chars("_" + value);
        in.position(1);
        String measured = span(cs.encode(value)) + "/" + span(cs.encode(in));
        return measured + "/" + in.position() + "/" + span(cs.encode("")) + ";";
    }
    static String convenience() {
        return shortcut(UTF_8) + shortcut(UTF_16) + shortcut(US_ASCII) + shortcut(ISO_8859_1);
    }
    static String retry() {
        // Only the units inspected at each retry should consume the event budget.
        CharBuffer src = CharBuffer.allocate(32768);
        ByteBuffer dst = ByteBuffer.allocate(16);
        CharsetEncoder e = UTF_8.newEncoder();
        int total = 0;
        while (e.encode(src, dst, true).isOverflow()) {
            total += dst.position();
            dst.clear();
        }
        return (total + dst.position()) + "/" + src.position() + "/" + e.flush(dst).isUnderflow();
    }
    static String step(CharsetEncoder e, CharBuffer src, ByteBuffer dst, boolean end) {
        CoderResult status = e.encode(src, dst, end);
        return status.toString() + ":" + src.position() + ":" + dst.position() + "/";
    }
    static String boundaries() {
        CharsetEncoder e = UTF_8.newEncoder();
        CharBuffer in = chars("!a🪐éb?");
        in.position(1);
        in = in.slice().asReadOnlyBuffer();
        ByteBuffer whole = ByteBuffer.allocate(13);
        whole.put(0, (byte)91).put(12, (byte)93);
        whole.position(1);
        ByteBuffer out = whole.slice();
        out.position(1);
        in.limit(2);
        String s = step(e, in, out, false);
        in.limit(5);
        out.limit(5);
        s += step(e, in, out, true);
        out.limit(7);
        s += step(e, in, out, true);
        out.limit(11);
        s += step(e, in, out, true);
        return s + (e.flush(out) == CoderResult.UNDERFLOW) + "/" + Arrays.hashCode(whole.array());
    }
    static String malformed() throws Exception {
        CharsetEncoder e = UTF_8.newEncoder();
        CharBuffer in = chars("A\ud800B\udc00C\ud800");
        String s = "";
        try { e.encode(in); } catch (MalformedInputException ex) {
            s += in.position() + "/" + ex.getInputLength();
        }
        e.reset().onMalformedInput(CodingErrorAction.IGNORE);
        s += "/" + span(e.encode(in));
        in.rewind();
        e.onMalformedInput(CodingErrorAction.REPLACE);
        return s + "/" + span(e.encode(in)) + "/" + (e.malformedInputAction() == CodingErrorAction.REPLACE);
    }
    static String unmappable() throws Exception {
        CharsetEncoder e = US_ASCII.newEncoder();
        CharBuffer in = chars("A🪐Bé\ud800C");
        ByteBuffer out = ByteBuffer.allocate(15);
        CoderResult result = e.encode(in, out, true);
        String s = result.isError() + "/" + result.isUnmappable() + "/" + result.length();
        try { result.throwException(); } catch (UnmappableCharacterException ex) {
            s += "/" + ex.getInputLength() + "/" + in.position();
        }
        e.onUnmappableCharacter(CodingErrorAction.IGNORE);
        s += "/" + step(e, in, out, true);
        e.onMalformedInput(CodingErrorAction.REPLACE);
        s += step(e, in, out, true);
        out.flip();
        return s + span(out) + "/" + (e.unmappableCharacterAction() == CodingErrorAction.IGNORE);
    }
    static String replacement() throws Exception {
        CharsetEncoder e = UTF_8.newEncoder().onMalformedInput(CodingErrorAction.REPLACE);
        byte[] mark = "✓".getBytes(UTF_8);
        e.replaceWith(mark);
        mark[0] = 65;
        e.replacement()[1] = 66;
        String s = "" + e.isLegalReplacement(mark) + "/" + Arrays.hashCode(e.replacement());
        try { e.replaceWith(new byte[0]); } catch (IllegalArgumentException ex) { s += "E"; }
        try { e.replaceWith(new byte[]{-1}); } catch (IllegalArgumentException ex) { s += "B"; }
        try { e.replaceWith(new byte[4]); } catch (IllegalArgumentException ex) { s += "L"; }
        try { e.onMalformedInput(null); } catch (IllegalArgumentException ex) { s += "M"; }
        CharBuffer in = chars("x\udc00");
        ByteBuffer out = ByteBuffer.allocate(4);
        out.limit(3);
        s += step(e, in, out, true);
        out.limit(4);
        s += step(e, in, out, true);
        return s + Arrays.hashCode(out.array());
    }
    static String wide() {
        CharsetEncoder e = UTF_16.newEncoder();
        ByteBuffer out = ByteBuffer.allocate(12);
        CharBuffer a = chars("A");
        out.limit(1);
        String s = step(e, a, out, false);
        out.limit(2);
        s += step(e, a, out, false);
        out.limit(12);
        s += step(e, a, out, false);
        s += step(e, chars("🪐"), out, true);
        e.flush(out);
        s += step(e.reset(), chars("B"), out, true);
        return s + Arrays.hashCode(out.array());
    }
    static String lifecycle() {
        CharsetEncoder e = UTF_8.newEncoder();
        CharBuffer in = chars("ab");
        ByteBuffer out = ByteBuffer.allocate(1);
        String s = "";
        try { e.flush(out); } catch (IllegalStateException ex) { s += "F"; }
        if (e.encode(in,out,true) == CoderResult.OVERFLOW) s += "O";
        try { e.encode(in,out,false); } catch (IllegalStateException ex) { s += "C"; }
        out.clear();
        if (e.encode(in,out,true) == CoderResult.UNDERFLOW) s += "U";
        if (e.flush(out).isUnderflow() && e.flush(out).isUnderflow()) s += "D";
        try { e.encode(in,out,true); } catch (IllegalStateException ex) { s += "A"; }
        if (e.reset() == e && e.encode(in,out,false).isUnderflow()) s += "R";
        return s;
    }
    static String results() throws Exception {
        String s = CoderResult.OVERFLOW.isOverflow() + "/" + CoderResult.UNDERFLOW.isError();
        CoderResult bad = CoderResult.malformedForLength(7);
        s += "/" + bad.isMalformed() + "/" + bad.length();
        try { bad.throwException(); } catch (MalformedInputException ex) { s += "/" + ex.getInputLength(); }
        try { CoderResult.OVERFLOW.throwException(); } catch (BufferOverflowException ex) { s += "O"; }
        try { CoderResult.UNDERFLOW.throwException(); } catch (BufferUnderflowException ex) { s += "U"; }
        try { CoderResult.UNDERFLOW.length(); } catch (UnsupportedOperationException ex) { s += "L"; }
        try { CoderResult.unmappableForLength(0); } catch (IllegalArgumentException ex) { s += "Z"; }
        return s;
    }
}`

let compiled
const fixture = () => compiled ??= javaFixture({ imports, checks, names })
for (const [i,name] of names.entries()) {
  test('Java CharsetEncoder agrees with the JDK on ' + name, sdkTest, t => {
    const { dex, expected } = fixture()
    const { guest, draw } = runtime(dex, 'Check' + name)
    t.after(() => guest.close())
    assert.deepEqual(draw(), [expected[i]])
  })
}
