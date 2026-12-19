import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, runtime, sdkTest } from './dex-helpers.mjs'

// Each Activity only inspects local Android Uri objects. The encoded strings
// deliberately include delimiters that must not be mistaken for separators.
const cases = [
  ['Parts','preserves the original spelling and splits before decoding',`
    String raw = "Test://a%40b@Ex%61mple.invalid:8042/a%2Fb/../d%20e?i=2%263+#f%23g";
    Uri u = Uri.parse(raw);
    if (!raw.equals(u.toString()) || !u.isAbsolute() || !u.isHierarchical()) return "spelling";
    if (!"a%40b@Ex%61mple.invalid:8042".equals(u.getEncodedAuthority())
        || !"a@b@Example.invalid:8042".equals(u.getAuthority())) return "authority";
    if (!"a%40b".equals(u.getEncodedUserInfo()) || !"a@b".equals(u.getUserInfo())) return "user info";
    return u.getScheme() + "|" + u.getHost() + "|" + u.getPort() + "|" + u.getEncodedPath() + "|" + u.getPath()
        + "|" + u.getEncodedQuery() + "|" + u.getQuery() + "|" + u.getEncodedFragment() + "|" + u.getFragment();
  `,'Test|Example.invalid|8042|/a%2Fb/../d%20e|/a/b/../d e|i=2%263+|i=2&3+|f%23g|f#g'],
  ['Relative','distinguishes an absent component from a present empty component',`
    Uri path = Uri.parse("../one?value#hash?more"), bare = Uri.parse(""), empty = Uri.parse("file:///?#");
    if (!path.isRelative() || path.isAbsolute() || path.isOpaque() || path.getHost() != null
        || path.getScheme() != null || path.getAuthority() != null || path.getPort() != -1) return "relative";
    if (bare.getQuery() != null || bare.getFragment() != null || bare.getLastPathSegment() != null
        || !"".equals(bare.getPath()) || bare.getPathSegments().size() != 0) return "absent";
    return path.getPath() + "|" + path.getQuery() + "|" + path.getFragment() + "|" + empty.getAuthority()
        + "|" + empty.getPath() + "|" + empty.getQuery() + "|" + empty.getFragment();
  `,'../one|value|hash?more||/||'],
  ['Opaque','preserves opaque scheme-specific parts and rejects hierarchical parameter lookup',`
    Uri u = Uri.parse("urn:example:a%23b#suffix");
    if (!u.isOpaque() || u.isHierarchical() || u.isRelative() || u.getPath() != null
        || u.getEncodedPath() != null || u.getHost() != null || u.getPort() != -1
        || u.getLastPathSegment() != null || u.getPathSegments().size() != 0) return "opaque";
    try { u.getQueryParameter("x"); } catch (UnsupportedOperationException expected) {
        return u.getSchemeSpecificPart() + "|" + u.getEncodedSchemeSpecificPart() + "|" + u.getFragment();
    }
    return "no exception";
  `,'example:a#b|example:a%23b|suffix'],
  ['Servers','keeps IPv6 host brackets, empty paths and Java integer port semantics',`
    Uri v6 = Uri.parse("demo://[2001:db8::1]:0900?q"), literal = Uri.parse("demo://[2001:db8::2]");
    Uri relative = Uri.parse("//example.invalid?q");
    if (!relative.isRelative() || !"example.invalid".equals(relative.getAuthority())
        || !"".equals(v6.getPath()) || !"".equals(literal.getEncodedPath())) return "path";
    return v6.getHost() + "|" + v6.getPort() + "|" + literal.getHost() + "|" + literal.getPort()
        + "|" + Uri.parse("demo://host:2147483647/").getPort()
        + "|" + Uri.parse("demo://host:2147483648/").getPort() + "|" + Uri.parse("demo://host:bad/").getPort();
  `,'[2001:db8::1]|900|[2001:db8::2]|-1|2147483647|-1|-1'],
  ['Segments','decodes each nonempty path segment after splitting literal slashes',`
    Uri u = Uri.parse("content://example.invalid//a%2Fb////c+d/%E2%98%80///?query#hash");
    List<String> parts = u.getPathSegments();
    return parts.size() + "|" + parts.get(0) + "|" + parts.get(1) + "|" + parts.get(2) + "|" + u.getLastPathSegment();
  `,'3|a/b|c+d|☀|☀'],
  ['Parameters','uses the first matching key and applies form decoding only to parameter values',`
    Uri u = Uri.parse("/?a%20b=f%26g+%2B%3D&a%20b=second&flag&off=FaLsE&zero=0&empty=#fragment");
    if (u.getQueryParameter("missing") != null || u.getBooleanQueryParameter("off",true)
        || u.getBooleanQueryParameter("zero",true) || !u.getBooleanQueryParameter("missing",true)
        || !u.getBooleanQueryParameter("flag",false)) return "boolean";
    return u.getQueryParameter("a b") + "|" + u.getQueryParameter("flag") + "|" + u.getQueryParameter("empty");
  `,'f&g +=||'],
  ['Codec','encodes UTF-8 scalars and preserves allowed characters and literal plus signs',`
    String raw = "Az09_-.!~'()*/+ é🚀", encoded = Uri.encode(raw);
    if (!raw.equals(Uri.decode(encoded)) || !"é🚀+".equals(Uri.decode("%c3%a9%f0%9f%9a%80+"))) return "round trip";
    return encoded + "|" + Uri.encode("A/B +", "/+") + "|" + Uri.decode("%E2%82") + "|" + Uri.decode("%");
  `,"Az09_-.!~'()*%2F%2B%20%C3%A9%F0%9F%9A%80|A/B%20+|�|�"],
  ['Edges','bounds malformed UTF-8 to each component and keeps embedded NULs',`
    Uri u = Uri.parse("t://%FF/%C3?x=%E2%82#%F0%9F%9A");
    String mixed = "A\\000Bé中🚀/%2F";
    if (!mixed.equals(Uri.decode(Uri.encode(mixed)))) return "round trip";
    return u.getHost() + "|" + u.getPath() + "|" + u.getQuery() + "|" + u.getFragment()
        + "|" + Uri.encode(mixed);
  `,'�|/�|x=�|�|A%00B%C3%A9%E4%B8%AD%F0%9F%9A%80%2F%252F'],
  ['Missing','returns null for nullable codecs and throws guest exceptions for null inputs',`
    if (Uri.encode(null) != null || Uri.decode(null) != null) return "nullable";
    String result = "";
    try { Uri.parse(null); } catch (NullPointerException expected) { result += "parse"; }
    try { Uri.parse("/?x").getQueryParameter(null); } catch (NullPointerException expected) { result += "/key"; }
    return result;
  `,'parse/key'],
  ['StoredUri','handles content URIs issued by Android Settings and compares encoded identity',`
    Uri value = Settings.Global.getUriFor("animator_duration_scale");
    Uri copy = Uri.parse(value.toString());
    if (!value.equals(copy) || value.hashCode() != copy.hashCode() || value.equals(null)
        || value.equals(value.toString()) || Uri.parse("/%41").equals(Uri.parse("/A"))) return "identity";
    return value.getScheme() + "|" + value.getHost() + "|" + value.getPath() + "|" + value.getLastPathSegment();
  `,'content|settings|/global/animator_duration_scale|animator_duration_scale'],
]

let dex
const source = `
import android.app.Activity;
import android.os.Bundle;
import android.net.Uri;
import android.provider.Settings;
import android.widget.TextView;
import java.util.List;
abstract class Screen extends Activity {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        TextView output = new TextView(this);
        output.setText(probe());
        setContentView(output);
    }
    abstract String probe();
}
${cases.map(([name,,body])=>`class ${name} extends Screen { String probe() { ${body} } }`).join('\n')}
`
for (const [activity,title,,expected] of cases) test('Uri '+title,sdkTest,t=>{
  const app = runtime(dex ??= compileJava(source),activity)
  t.after(()=>app.guest.destroy())
  assert.deepEqual(app.draw(),[expected])
})
