import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, runtime, sdkTest } from './dex-helpers.mjs'

// Name and value tables have different domains. For example a drawable
// can be named, but reading its archive path through getString is invalid.
const source = `
import android.app.Activity;
import android.os.Bundle;
import android.content.res.Resources;
import android.widget.TextView;
import android.content.Intent;
import android.text.TextUtils;

public class Probe extends Activity {
    static final int ICON = 0x7f030022, TITLE = 0x7f050004;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Resources r = getResources();
        TextView label = new TextView(this);
        String status = r.getResourceName(ICON) + "/" + r.getResourceTypeName(ICON)
            + "/" + r.getResourceEntryName(ICON) + "/" + r.getResourcePackageName(ICON)
            + "/" + r.getResourceName(android.R.id.content);
        label.setText(status + "/" + r.getResourceName(TITLE) + "/" + getString(TITLE));
        setContentView(label);
    }
}
class Missing extends Activity {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Resources r = getResources();
        TextView label = new TextView(this);
        label.setText("kept");
        int caught = 0;
        try { r.getResourceName(0); } catch (Resources.NotFoundException missing) { caught++; }
        try { r.getResourceEntryName(5); } catch (RuntimeException missing) { caught++; }
        try { r.getString(Probe.ICON); } catch (Resources.NotFoundException missing) { caught++; }
        try { r.getString(Probe.ICON, 1); } catch (Resources.NotFoundException missing) { caught++; }
        try { label.setText(Probe.ICON); } catch (Resources.NotFoundException missing) { caught++; }
        label.setText(label.getText() + "/" + caught);
        setContentView(label);
    }
}
class Formatted extends Activity {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Resources r = getResources();
        String first = r.getString(Probe.TITLE, "Café", 3);
        String second = getString(Probe.TITLE, "Tile", 11);
        String third = getApplicationContext().getString(Probe.TITLE, "Slot", 2);
        TextView view = new TextView(this);
        view.setText(first + "/" + second + "/" + third + "/" + getString(Probe.TITLE));
        setContentView(view);
    }
}
class Copied extends Activity {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        TextView label = new TextView(this);
        Intent original = new Intent("sample").addCategory("category").putExtra("value", "original");
        Intent copy = new Intent(original);
        copy.putExtra("value", "copy").removeCategory("category");
        original.getExtras().putString("value", "mutated");
        String value = original.getStringExtra("value");
        if (!TextUtils.isEmpty(value) && TextUtils.isEmpty(null)
            && TextUtils.equals(value, new StringBuilder(value)) && TextUtils.equals(null,null)
            && !TextUtils.equals(null, "") && !TextUtils.equals("", null) && TextUtils.isEmpty("")) {
            label.setText(value + "/" + original.hasCategory("category") + "/"
                + copy.getStringExtra("value") + "/" + copy.hasCategory("category"));
        }
        setContentView(label);
    }
}`

let image
function open(t,activity,options) {
  const app = runtime(image ??= compileJava(source),activity,options)
  t.after(()=>app.guest.destroy())
  return app
}

test('Android symbolic resource names are cached separately from translated strings',sdkTest,t=>{
  const names = new Map([[0x7f030022,['drawable','paint']],[0x7f050004,['string','caption']]])
  let count = 0
  const app = open(t,'Probe',{
    resourceNames:{get(id){count++; return names.get(id)}},
    strings:new Map([[0x7f050004,'Café 🎨']]),
  })
  assert.deepEqual(app.draw(),['example.probe:drawable/paint/drawable/paint/example.probe/android:id/content/example.probe:string/caption/Café 🎨'])
  assert.equal(count,4)
})
test('Resources.NotFoundException is catchable and failed setText leaves the label intact',sdkTest,t=>{
  const resourceNames = new Map([[0x7f030022,['drawable','paint']]])
  assert.deepEqual(open(t,'Missing',{resourceNames}).draw(),['kept/5'])
})
test('Resources and Context format guest arguments independently of the cached template',sdkTest,t=>{
  const template = '%2$d %1$s %%'
  const strings = new Map([[0x7f050004,template]])
  assert.deepEqual(open(t,'Formatted',{strings}).draw(),['3 Café %/11 Tile %/2 Slot %/'+template])
})
test('Intent copies retain independent categories and extras and TextUtils handles null sequences',sdkTest,t=>{
  assert.deepEqual(open(t,'Copied').draw(),['original/true/copy/false'])
})

