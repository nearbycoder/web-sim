import assert from 'node:assert/strict'
import test from 'node:test'
import { javaFixture, runtime, sdkTest } from './dex-helpers.mjs'

// Run exactly the same Java expressions on a desktop JDK and in SDK-built
// Activities. Print numeric units to preserve NULs and unpaired surrogates.
const cases = {
  NormalizerForms: `
    return form(Form.NFD) + form(Form.NFC) + form(Form.NFKD) + form(Form.NFKC);`,
  CanonicalNormalization: String.raw`
    String text = "éA\u030a\u0301|a\u0315\u0300|\u1100\u1161\u11a8";
    return normalize(text, Form.NFD) + normalize(text, Form.NFC)
        + "/" + Normalizer.isNormalized("e\u0301", Form.NFD)
        + "/" + Normalizer.isNormalized("e\u0301", Form.NFC);`,
  CompatibilityNormalization: String.raw`
    String text = "\ufb03\u00b2\u2460\uff21e\u0301";
    return normalize(text, Form.NFKD) + normalize(text, Form.NFKC)
        + "/" + Normalizer.isNormalized("\ufb03", Form.NFC)
        + "/" + Normalizer.isNormalized("\ufb03", Form.NFKC);`,
  NormalizationWithSurrogates: String.raw`
    String text = "\ud800e\u0301\0\udc00🪐\udbff";
    return normalize(text, Form.NFC) + normalize(text, Form.NFKD);`,
  LongUnicodeSequence: String.raw`
    String text = "漢";
    for (int i = 0; i < 15; i++) text += text;
    StringBuilder source = new StringBuilder().append(text).append("A\u030a");
    String value = Normalizer.normalize(source, Form.NFC);
    return value.length() + "/" + (int) value.charAt(0) + "/" + (int) value.charAt(32768)
        + "/" + Normalizer.isNormalized(value, Form.NFC);`,
  CharsetIdentity: `
    return describe(UTF_8, "uTf-8") + describe(UTF_16, "utf-16")
        + describe(UTF_16BE, "UtF-16bE") + describe(UTF_16LE, "utf-16le")
        + describe(US_ASCII, "us-ascii") + describe(ISO_8859_1, "Iso-8859-1");`,
  DefaultAndAliases: `
    return Charset.defaultCharset().name() + "/" + (Charset.defaultCharset() == UTF_8)
        + "/" + (Charset.forName("UTF8") == UTF_8) + "/" + (Charset.forName("ascii") == US_ASCII)
        + "/" + UTF_8.equals(UTF_16) + "/" + UTF_8.equals("UTF-8");`,
  UnknownAndInvalidNames: `
    String s = "" + Charset.isSupported("X-Web-Sim-Missing");
    try { Charset.forName("X-Web-Sim-Missing"); } catch (UnsupportedCharsetException e) { s += "/unknown"; }
    try { Charset.forName("UTF 8"); } catch (IllegalCharsetNameException e) { s += "/space"; }
    try { Charset.isSupported(""); } catch (IllegalCharsetNameException e) { s += "/empty"; }
    try { Charset.isSupported("-abc"); } catch (IllegalCharsetNameException e) { s += "/leading"; }
    return s;`,
  NamedEncodingExceptions: `
    String s = "";
    try { "A".getBytes("x-web-sim-missing"); } catch (UnsupportedEncodingException e) { s += "/encode"; }
    try { "A".getBytes("UTF 8"); } catch (UnsupportedEncodingException e) { s += "/malformed"; }
    try { new String(octets(65), "x-web-sim-missing"); } catch (UnsupportedEncodingException e) { s += "/decode"; }
    try { new String(octets(65), 0, 1, ""); } catch (UnsupportedEncodingException e) { s += "/empty"; }
    return s;`,
  NullEncodingArguments: `
    String s = "";
    try { "A".getBytes((String)null); } catch (NullPointerException e) { s += "/name"; }
    try { "A".getBytes((Charset)null); } catch (NullPointerException e) { s += "/charset"; }
    try { new String(octets(65), (String)null); } catch (NullPointerException e) { s += "/named"; }
    try { new String(octets(65), 0, 1, (Charset)null); } catch (NullPointerException e) { s += "/slice"; }
    try { new String((byte[])null, UTF_8); } catch (NullPointerException e) { s += "/bytes"; }
    try { new String((char[])null); } catch (NullPointerException e) { s += "/chars"; }
    try { new String((String)null); } catch (NullPointerException e) { s += "/copy"; }
    return s;`,
  EmptyAndCopy: String.raw`
    String empty = new String();
    String source = "A\0🪐\ud800";
    String copy = new String(source);
    return units(empty) + "/" + (empty == "") + "/" + empty.equals("") + "/" + (copy == source)
        + "/" + copy.equals(source) + units(copy) + units(new String(new byte[0]))
        + units(new String(new char[0])) + bytes("".getBytes(UTF_16));`,
  CharacterSlices: `
    char[] data = {'X', 0, 0x20ac, 0xd83e, 0xde90, 'Y'};
    String whole = new String(data), part = new String(data, 1, 4);
    data[1] = '!';
    return units(whole) + units(part) + units(new String(data, 2, 2))
        + units(new String(data, 4, 1)) + units(new String(data, data.length, 0));`,
  ByteSlices: `
    byte[] data = octets(88, 0, 0xc3, 0xa9, 0xf0, 0x9f, 0xaa, 0x90, 89);
    String a = new String(data, 1, 7), b = new String(data, 1, 7, "utf-8");
    String c = new String(data, 1, 7, UTF_8);
    data[2] = 65;
    return units(a) + units(b) + units(c) + units(new String(data, 4, 3))
        + units(new String(data, 5, 3, "UTF-8")) + units(new String(data, data.length, 0, UTF_8));`,
  InvalidRanges: `
    String s = "";
    byte[] b = octets(65, 66);
    char[] c = {'A','B'};
    try { new String(b, -1, 1); } catch (StringIndexOutOfBoundsException e) { s += "/start"; }
    try { new String(b, 1, 2, UTF_8); } catch (StringIndexOutOfBoundsException e) { s += "/end"; }
    try { new String(b, 0, -1, "UTF-8"); } catch (StringIndexOutOfBoundsException e) { s += "/negative"; }
    try { new String(c, 1, Integer.MAX_VALUE); } catch (StringIndexOutOfBoundsException e) { s += "/overflow"; }
    try { new String(c, 3, 0); } catch (StringIndexOutOfBoundsException e) { s += "/outside"; }
    return s;`,
  DefaultUtf8: String.raw`
    String text = "\0Aé漢🪐\ud800x\udc00";
    return bytes(text.getBytes()) + bytes(text.getBytes("UTF-8")) + bytes(text.getBytes(UTF_8))
        + units(new String(text.getBytes())) + units(new String(text.getBytes(), "uTf-8"));`,
  Utf8Boundaries: String.raw`
    String text = "\0\u007f\u0080\u07ff\u0800\ud7ff\ue000\uffff\ud800\udc00\udbff\udfff";
    return roundTrip(text, UTF_8) + decode(UTF_8, 0xef, 0xbb, 0xbf, 65);`,
  MalformedUtf8: `
    return decode(UTF_8, 0x80, 0xbf, 0xc0, 0xaf, 0xff)
        + decode(UTF_8, 0xe0, 0x80, 0xaf, 0xe2, 40, 0xa1)
        + decode(UTF_8, 0xed, 0xa0, 0x80, 0xed, 0xbf, 0xbf)
        + decode(UTF_8, 0xf0, 0x80, 0x80, 0x80, 0xf4, 0x90, 0x80, 0x80, 0xf5, 0xff);`,
  TruncatedUtf8: `
    return decode(UTF_8, 65, 0xc2) + decode(UTF_8, 0xe2, 0x82)
        + decode(UTF_8, 0xf0, 0x9f, 0xaa) + decode(UTF_8, 0xe2, 0x82, 65)
        + decode(UTF_8, 0xf0, 0x9f, 0xaa, 65);`,
  Utf16Encoding: String.raw`
    String value = "\0Aé漢🪐\ud800Z\udc00";
    return roundTrip(value, UTF_16) + roundTrip(value, UTF_16BE)
        + roundTrip(value, UTF_16LE) + bytes("AB".getBytes("uTF-16le"));`,
  Utf16ByteOrder: `
    byte[] b = octets(1, 0xff, 0xfe, 65, 0, 0, 0, 2);
    return units(new String(b, 1, 6, UTF_16)) + units(new String(b, 1, 6, "UTF-16LE"))
        + decode(UTF_16, 0xfe, 0xff, 0, 65) + decode(UTF_16, 0, 65)
        + decode(UTF_16BE, 0xfe, 0xff, 0, 65) + decode(UTF_16LE, 0xfe, 0xff, 0, 65)
        + decode(UTF_16, 0xff, 0xfe);`,
  MalformedUtf16: `
    return decode(UTF_16BE, 0, 65, 0xdc, 0, 0, 66, 97)
        + decode(UTF_16BE, 0xd8, 0, 0, 65, 0, 66)
        + decode(UTF_16LE, 0, 0xd8, 65) + decode(UTF_16, 0xfe, 0xff, 0xd8, 0)
        + decode(UTF_16, 0xff, 0xfe, 0, 0xdc, 65, 0, 0);`,
  SingleByteEncodings: String.raw`
    String value = "\0A\u007f\u0080éÿ\u0100€🪐\ud800x\udc00";
    return roundTrip(value, US_ASCII) + roundTrip(value, ISO_8859_1)
        + decode(US_ASCII, 0, 127, 128, 233, 255) + decode(ISO_8859_1, 0, 127, 128, 233, 255);`,
}

const imports = `
import java.io.UnsupportedEncodingException;
import java.nio.charset.*;
import static java.nio.charset.StandardCharsets.*;
import java.text.Normalizer;
import java.text.Normalizer.Form;
`
const names = Object.keys(cases)
const checks = `
class Checks {
    static String form(Form f) {
        return f.name() + "/" + f.ordinal() + ";";
    }
    static String normalize(String source, Form f) {
        String value = Normalizer.normalize(source, f);
        return units(value) + "/" + Normalizer.isNormalized(source, f)
                + "/" + Normalizer.isNormalized(value, f);
    }
    static String describe(Charset c, String key) {
        Charset other = Charset.forName(key);
        return c.name() + "/" + c.toString() + "/" + (c == other) + "/" + c.equals(other)
                + "/" + c.hashCode() + "/" + Charset.isSupported(key) + ";";
    }
    static byte[] octets(int... values) {
        byte[] data = new byte[values.length];
        for (int i = 0; i < values.length; i++) data[i] = (byte) values[i];
        return data;
    }
    static String bytes(byte[] value) {
        String out = "[";
        for (int i = 0; i < value.length; i++) out += (value[i] & 255) + ".";
        return out + "]";
    }
    static String units(String value) {
        String out = "(";
        for (int i = 0; i < value.length(); i++) out += (int) value.charAt(i) + ".";
        return out + ")";
    }
    static String decode(Charset charset, int... values) {
        return units(new String(octets(values), charset));
    }
    static String roundTrip(String value, Charset charset) {
        byte[] data = value.getBytes(charset);
        return bytes(data) + units(new String(data, charset));
    }
    ${names.map(name=>`static String ${name}() throws Exception { ${cases[name]} }`).join('\n')}
}`

let fixture
test.before(()=>{
  if (!sdkTest.skip) fixture = javaFixture({imports,checks,names})
})

for (const [i,name] of names.entries()) {
  const label = name.replace(/([a-z0-9])([A-Z])/g,'$1 $2').toLowerCase().replace(/utf(8|16)/g,'UTF-$1')
  test('DEX agrees with the JDK on '+label,sdkTest,()=>{
    const {guest,draw} = runtime(fixture.dex,'Check'+name)
    try { assert.deepEqual(draw(),[fixture.expected[i]]) }
    finally { guest.destroy() }
  })
}
