import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, runtime, sdkTest } from './dex-helpers.mjs'

const source = `
import android.app.Activity;
import android.net.Uri;
import android.os.Bundle;
import android.widget.TextView;
import java.util.List;
import java.util.Set;
class Query extends Activity {
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        TextView label = new TextView(this);
        label.setText(check());
        setContentView(label);
    }
    String check() {
        Uri uri = Uri.parse("app://path/a?name=one&flag&k%26y=a%3Db&name=two+words&n%61me=x&flag=#ignore=1");
        Set<String> keys = uri.getQueryParameterNames();
        List<String> values = uri.getQueryParameters("name");
        String out = "";
        for (String key : keys) out += key + "/";
        out += values.size() + "/" + values.get(0) + "/" + values.get(1) + "/";
        out += uri.getQueryParameters("k&y").get(0) + "/" + uri.getQueryParameters("flag").size();
        try { keys.add("extra"); } catch (UnsupportedOperationException expected) { out += "/set"; }
        try { values.clear(); } catch (UnsupportedOperationException expected) { out += "/list"; }
        try { uri.getQueryParameters(null); } catch (NullPointerException expected) { out += "/null"; }
        try { Uri.parse("opaque:data").getQueryParameterNames(); }
        catch (UnsupportedOperationException expected) { out += "/opaque"; }
        return out + "/" + Uri.parse("/empty").getQueryParameterNames().size();
    }
}
`

test('Uri enumerates ordered, decoded, immutable query names and repeated values', sdkTest, t => {
  const {guest, draw} = runtime(compileJava(source), 'Query')
  t.after(() => guest.close())
  assert.deepEqual(draw(), ['name/flag/k&y/2/one/two+words/a=b/2/set/list/null/opaque/0'])
})
