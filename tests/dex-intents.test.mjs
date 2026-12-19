import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, runtime, sdkTest } from './dex-helpers.mjs'

// These SDK fixtures only construct and inspect Intent values. No resolver,
// activity launch, storage, or data access is involved.
const source = `
import android.app.Activity;
import android.content.ComponentName;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.widget.TextView;

abstract class Check extends Activity {
    static final String DATA = "sample://viewer/a%20b?item=4#top";
    static class Destination extends Activity {}
    String failure;
    void check(boolean condition, String label) {
        if (!condition && failure == null) failure = label;
    }
    abstract void verify();
    public void onCreate(Bundle state) {
        super.onCreate(state);
        verify();
        TextView label = new TextView(this);
        label.setText(failure == null ? "ok" : failure);
        setContentView(label);
    }
}

public class Probe extends Check {
    void verify() {
        Intent launch = getIntent();
        check(launch == getIntent() && Intent.ACTION_MAIN.equals(launch.getAction()), "launcher action");
        check(launch.hasCategory(Intent.CATEGORY_LAUNCHER) && !launch.hasCategory(Intent.CATEGORY_DEFAULT), "launcher categories");
        check(launch.getFlags() == (Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED), "launcher flags");
        check(launch.getComponent().equals(getComponentName()) && "Probe".equals(launch.getComponent().getClassName()), "launcher component");
        Intent blank = new Intent();
        check(blank.getComponent() == null && blank.getPackage() == null && blank.getAction() == null, "implicit target");
        check(blank.getData() == null && blank.getDataString() == null && blank.getType() == null, "implicit data");
        check(blank.getFlags() == 0 && !blank.hasCategory(Intent.CATEGORY_LAUNCHER) && blank.getExtras() == null, "implicit metadata");
        Intent action = new Intent(Intent.ACTION_SEND);
        check(Intent.ACTION_SEND.equals(action.getAction()) && action.getComponent() == null, "action constructor");
        check(action.setAction(Intent.ACTION_VIEW) == action && Intent.ACTION_VIEW.equals(action.getAction()), "new action");
        action.setAction(null);
        check(action.getAction() == null && Intent.ACTION_MAIN.equals(launch.getAction()), "clear action");
    }
}

class Explicit extends Check {
    void verify() {
        Intent direct = new Intent(this,Destination.class);
        ComponentName first = direct.getComponent();
        check("example.probe".equals(first.getPackageName()) && "Check$Destination".equals(first.getClassName()), "explicit class");
        check(direct.getPackage() == null && direct.getData() == null && direct.getAction() == null, "explicit defaults");
        check(direct.setPackage("example.filter") == direct && "example.filter".equals(direct.getPackage()), "package filter");
        check(direct.setClass(getApplicationContext(),Explicit.class) == direct, "setClass return");
        check("Explicit".equals(direct.getComponent().getClassName()) && "Check$Destination".equals(first.getClassName()), "replaced target");
        check("example.filter".equals(direct.getPackage()) && getPackageName().equals(direct.getComponent().getPackageName()), "independent package");
        direct.setPackage(null);
        check(direct.getPackage() == null && direct.getComponent().equals(getComponentName()), "clear filter");
        Uri data = Uri.parse(DATA);
        Intent full = new Intent(Intent.ACTION_VIEW,data,this,Destination.class);
        check(Intent.ACTION_VIEW.equals(full.getAction()) && full.getData() == data && DATA.equals(full.getDataString()), "full route");
        check(full.getComponent().equals(first) && full.getPackage() == null && full.getType() == null, "full component");
        full.setClass(this,getClass());
        check(full.getComponent().equals(getComponentName()) && full.getData() == data && Intent.ACTION_VIEW.equals(full.getAction()), "retarget");
    }
}

class Names extends Check {
    void verify() {
        ComponentName literal = new ComponentName(this,Destination.class);
        ComponentName context = new ComponentName(getApplicationContext(),Destination.class.getName());
        ComponentName named = new ComponentName("example.probe","Check$Destination");
        check("example.probe/Check$Destination".equals(literal.flattenToString()), "class flatten");
        check(literal != context && literal.equals(context) && context.equals(named) && named.equals(literal), "component value equality");
        check(!literal.equals(null) && !literal.equals("example.probe/Check$Destination"), "foreign object");
        check(!named.equals(new ComponentName("example.other","Check$Destination")), "different package");
        check(!named.equals(new ComponentName("example.probe","Destination")), "different class");
        ComponentName qualified = new ComponentName(this,getPackageName() + ".ui.Reader");
        check("example.probe/example.probe.ui.Reader".equals(qualified.flattenToString()), "qualified flatten");
        check(qualified.equals(new ComponentName("example.probe","example.probe.ui.Reader")), "computed class name");
    }
}

class Data extends Check {
    void verify() {
        Uri first = Uri.parse(DATA);
        Uri second = Uri.parse("sample:local");
        Intent route = new Intent(Intent.ACTION_VIEW,first);
        check(route.getData() == first && DATA.equals(route.getDataString()) && route.getType() == null, "data constructor");
        check(route.setType("image/png") == route && route.getData() == null && route.getDataString() == null, "type clears data");
        check("image/png".equals(route.getType()) && route.setData(second) == route, "data return");
        check(route.getType() == null && route.getData() == second && "sample:local".equals(route.getDataString()), "data clears type");
        check(route.setDataAndType(first,"text/plain") == route, "pair return");
        check(route.getData() == first && DATA.equals(route.getDataString()) && "text/plain".equals(route.getType()), "pair");
        route.setDataAndType(null,"application/json");
        check(route.getData() == null && route.getDataString() == null && "application/json".equals(route.getType()), "type only");
        route.setData(null);
        check(route.getData() == null && route.getType() == null, "null data clears type");
        route.setDataAndType(second,null).setType(null);
        check(route.getDataString() == null && route.getType() == null && Intent.ACTION_VIEW.equals(route.getAction()), "null type clears data");
    }
}

class Flags extends Check {
    void verify() {
        int read = Intent.FLAG_GRANT_READ_URI_PERMISSION;
        int task = Intent.FLAG_ACTIVITY_NEW_TASK;
        int high = 0x80000000;
        Intent route = new Intent();
        check(route.setFlags(high | read) == route && route.getFlags() == (high | read), "high flag");
        check(route.addFlags(task | read) == route && route.getFlags() == (high | task | read), "union");
        route.removeFlags(read | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        check(route.getFlags() == (task | high), "remove present and missing");
        route.removeFlags(high);
        check(route.getFlags() == task, "clear high only");
        route.setFlags(read).addFlags(0);
        check(route.getFlags() == read, "replace");
        route.removeFlags(-1);
        check(route.getFlags() == 0, "remove all");
    }
}

class Categories extends Check {
    void verify() {
        Intent route = new Intent(Intent.ACTION_MAIN);
        String key = getPackageName() + ".LOCAL";
        check(route.addCategory(Intent.CATEGORY_LAUNCHER) == route, "category return");
        route.addCategory(key).addCategory(Intent.CATEGORY_DEFAULT).addCategory(key);
        check(route.hasCategory("example.probe.LOCAL") && !route.hasCategory("example.probe.local"), "category name");
        route.removeCategory("missing");
        route.removeCategory("example.probe.LOCAL");
        check(!route.hasCategory(key) && route.hasCategory(Intent.CATEGORY_DEFAULT), "deduplicated category");
        route.removeCategory(Intent.CATEGORY_LAUNCHER);
        check(!route.hasCategory(Intent.CATEGORY_LAUNCHER) && getIntent().hasCategory(Intent.CATEGORY_LAUNCHER), "separate launcher");
        Intent launch = getIntent();
        launch.removeCategory(Intent.CATEGORY_LAUNCHER);
        check(!launch.hasCategory(Intent.CATEGORY_LAUNCHER), "remove launch category");
        launch.addCategory(Intent.CATEGORY_LAUNCHER);
        check(launch.hasCategory(Intent.CATEGORY_LAUNCHER) && !route.hasCategory(Intent.CATEGORY_LAUNCHER), "restore launch category");
    }
}

class Extras extends Check {
    void verify() {
        Intent route = new Intent("local.action");
        check(!route.hasExtra("missing") && route.getStringExtra("missing") == null
            && route.getIntExtra("missing",-7) == -7 && route.getBooleanExtra("missing",true), "fallback");
        check(route.putExtra("item","note").putExtra("count",4).putExtra("active",false) == route, "extra return");
        route.putExtra("absent",(String)null).putExtra("count",0);
        route.setAction(Intent.ACTION_SEND).setPackage("example.filter").addCategory("item")
            .setDataAndType(Uri.parse(DATA),"text/plain").setClass(this,Destination.class).setFlags(23);
        route.removeCategory("item");
        Bundle values = route.getExtras();
        check(values.containsKey("count") && values.getInt("count",8) == 0 && route.getIntExtra("count",8) == 0, "overwritten int");
        check(!route.getBooleanExtra("active",true) && !values.getBoolean("active",true), "false extra");
        check("note".equals(route.getStringExtra("item")) && "note".equals(values.getString("item")), "category collisions");
        check(route.hasExtra("absent") && route.getStringExtra("absent") == null && !getIntent().hasExtra("item"), "nullable extra");
        check(route.getFlags() == 23 && "example.filter".equals(route.getPackage()) && DATA.equals(route.getDataString())
            && "text/plain".equals(route.getType()) && Intent.ACTION_SEND.equals(route.getAction()), "independent fields");
    }
}
`

let dex
for (const [name,description] of Object.entries({
  Probe:'launch and action-only intents keep separate defaults',
  Explicit:'explicit class construction and retargeting preserve independent package and data fields',
  Names:'ComponentName equality uses package and class names and flattening keeps fully qualified names',
  Data:'data and MIME setters clear each other unless set together',
  Flags:'flag replacement, union and removal preserve signed Java bit patterns',
  Categories:'categories are independent value sets, including on the launcher intent',
  Extras:'string, integer, boolean and null extras survive metadata changes',
})) {
  test(description,sdkTest,t=>{
    const {guest,draw} = runtime(dex ??= compileJava(source),name)
    t.after(()=>guest.destroy())
    assert.deepEqual(draw(),['ok'])
  })
}
