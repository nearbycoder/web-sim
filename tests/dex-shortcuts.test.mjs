import test from 'node:test'
import assert from 'node:assert/strict'
import { compileJava, phone, runtime, sdkTest } from './dex-helpers.mjs'

// One SDK image, with a fresh VM per test. All observations come from guest
// Java through Android's public API and the Activity's rendered button.
const source = `
import android.app.Activity;
import android.content.*;
import android.content.pm.*;
import android.graphics.drawable.Icon;
import android.os.Bundle;
import android.os.PersistableBundle;
import android.widget.Button;
import java.util.*;

public abstract class Probe extends Activity {
    ShortcutManager service;
    Button button;
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        service = getSystemService(ShortcutManager.class);
        button = new Button(this);
        button.setAllCaps(false);
        button.setText(probe());
        setContentView(button);
    }
    abstract String probe();
    ShortcutInfo.Builder builder(String id) { return new ShortcutInfo.Builder(this,id); }
    ShortcutInfo item(String id, int rank) {
        return builder(id).setShortLabel(id).setIntent(new Intent(id)).setRank(rank).build();
    }
    ShortcutInfo find(String id) {
        for (ShortcutInfo info : service.getDynamicShortcuts())
            if (id.equals(info.getId())) return info;
        return null;
    }
}
class Services extends Probe {
    String probe() {
        if (service != getSystemService(Context.SHORTCUT_SERVICE) ||
            service != getApplicationContext().getSystemService(ShortcutManager.class)) return "identity";
        if (!service.getDynamicShortcuts().isEmpty() || service.isRateLimitingActive()) return "initial state";
        if (service.isRequestPinShortcutSupported() || service.requestPinShortcut(item("pin",0),null) ||
            service.createShortcutResultIntent(item("pin",0)) != null || !service.getPinnedShortcuts().isEmpty() ||
            !service.getManifestShortcuts().isEmpty()) return "pin";
        Icon a = Icon.createWithResource(this, 0x7f020001);
        Icon b = Icon.createWithResource("another.package", 0x01080001);
        if (a.getType() != Icon.TYPE_RESOURCE || !getPackageName().equals(a.getResPackage()) ||
            a.getResId() != 0x7f020001 || b.getType() != Icon.TYPE_RESOURCE ||
            !"another.package".equals(b.getResPackage()) || b.getResId() != 0x01080001) return "icon";
        return "limit " + service.getMaxShortcutCountPerActivity();
    }
}
class Snapshots extends Probe {
    String probe() {
        Intent root = new Intent("first").addCategory("open").addFlags(128);
        Intent last = new Intent("second").putExtra("count",9).putExtra("title","demo");
        Intent[] stack = {root,last};
        Set<String> categories = new HashSet<>();
        categories.add("group");
        ComponentName activity = new ComponentName(this, Snapshots.class);
        ShortcutInfo.Builder builder = builder("row").setShortLabel("Brief").setLongLabel("Detailed")
            .setDisabledMessage("Inactive").setIntents(stack).setActivity(activity).setCategories(categories)
            .setIcon(Icon.createWithResource(this, 0x7f010000)).setRank(3);
        ShortcutInfo item = builder.build();
        builder.setShortLabel("Changed").setRank(0).setIntent(new Intent("new"));
        stack[0] = null;
        last.setAction("edited").putExtra("count",0);
        root.removeCategory("open");
        categories.clear();
        if (!item.getId().equals("row") || !item.getShortLabel().equals("Brief") ||
            !item.getLongLabel().equals("Detailed") || !item.getDisabledMessage().equals("Inactive") ||
            !item.getPackage().equals(getPackageName()) || !item.getActivity().equals(activity) ||
            item.getRank() != 3 || item.isDynamic() || !item.isEnabled() || item.isPinned()) return "metadata";
        if (item.isCached() || item.isDeclaredInManifest() || item.isImmutable() ||
            item.hasKeyFieldsOnly() || item.getDisabledReason() != 0) return "flags";
        Intent[] copy = item.getIntents();
        if (copy.length != 2 || !copy[0].getAction().equals("first") || !copy[0].hasCategory("open") ||
            copy[0].getFlags() != 128 || !item.getIntent().getAction().equals("second") ||
            !item.getIntent().getStringExtra("title").equals("demo")) return "stack";
        copy[0] = null;
        copy[1].putExtra("count",42);
        item.getIntent().setAction("edited");
        if (!item.getCategories().contains("group") || !service.addDynamicShortcuts(Collections.singletonList(item))) return "add";
        ShortcutInfo published = find("row");
        if (item.isDynamic() || !published.isDynamic() || published.getLastChangedTimestamp() <= 0 ||
            published.getRank() != 0 || !published.getCategories().contains("group") ||
            !published.getIntents()[0].getAction().equals("first") ||
            !published.getIntent().getAction().equals("second") || published.getIntent().getIntExtra("count",-1) != 9)
            return "published snapshot";
        return "ok";
    }
}
class Edits extends Probe {
    String probe() {
        if (!service.setDynamicShortcuts(Arrays.asList(item("one",5),item("two",1)))) return "initial";
        List<ShortcutInfo> snapshot = service.getDynamicShortcuts();
        snapshot.clear();
        ShortcutInfo old = find("one");
        if (old.getRank() != 1 || find("two").getRank() != 0 ||
            !old.getActivity().getPackageName().equals(getPackageName()) ||
            !old.getActivity().getClassName().equals("Edits")) return "initial ranks";
        ShortcutInfo update = builder(new String("one")).setLongLabel("extended").setRank(0).build();
        if (!service.updateShortcuts(Arrays.asList(update,builder("missing").build()))) return "update";
        ShortcutInfo current = find("one");
        if (current.getRank() != 0 || find("two").getRank() != 1 || old.getRank() != 1 ||
            !current.getLongLabel().equals("extended") || !current.getIntent().getAction().equals("one") ||
            old.getLongLabel() != null || find("missing") != null) return "merge";
        if (!service.addDynamicShortcuts(Arrays.asList(item(new String("one"),1),item("three",2))) ||
            find("one").getLongLabel() != null || service.getDynamicShortcuts().size() != 3) return "replace";
        if (service.getShortcuts(ShortcutManager.FLAG_MATCH_DYNAMIC|ShortcutManager.FLAG_MATCH_PINNED).size() != 3 ||
            !service.getShortcuts(ShortcutManager.FLAG_MATCH_MANIFEST).isEmpty()) return "query";
        service.removeDynamicShortcuts(Arrays.asList("absent",new String("one"),"one"));
        if (find("one") != null || service.getDynamicShortcuts().size() != 2 || find("three").getRank() != 1) return "remove";
        ShortcutInfo kept = builder("saved").setLongLived(true).setShortLabel("Saved").setIntent(new Intent("view")).build();
        if (!service.addDynamicShortcuts(Collections.singletonList(kept)) || find("saved").isCached()) return "long lived";
        service.removeLongLivedShortcuts(Collections.singletonList("saved"));
        if (find("saved") != null || !service.getShortcuts(ShortcutManager.FLAG_MATCH_CACHED).isEmpty()) return "cached";
        if (!service.setDynamicShortcuts(Collections.singletonList(item("four",0))) || find("three") != null) return "set";
        service.removeAllDynamicShortcuts();
        return service.getDynamicShortcuts().isEmpty() ? "ok" : "clear";
    }
}
class Metadata extends Probe {
    String probe() {
        PersistableBundle data = new PersistableBundle();
        data.putString("slot","saved");
        data.putInt("size",7);
        int surface = ShortcutInfo.SURFACE_LAUNCHER;
        ShortcutInfo first = builder("local").setShortLabel("Local").setIntent(new Intent("route"))
            .setLongLived(true).setExcludedFromSurfaces(surface).setExtras(data).build();
        data.putString("slot","changed");
        if (!first.isExcludedFromSurfaces(surface) || first.getExcludedFromSurfaces() != surface ||
            !"saved".equals(first.getExtras().getString("slot"))) return "builder data";
        service.pushDynamicShortcut(first);
        service.reportShortcutUsed("local");
        service.reportShortcutUsed("unknown");
        ShortcutInfo current = find("local");
        current.getExtras().putInt("size",42);
        service.updateShortcuts(Collections.singletonList(builder("local").setShortLabel("Edited").build()));
        ShortcutInfo edited = find("local");
        if (!edited.isExcludedFromSurfaces(surface) || edited.getExtras().getInt("size") != 7 ||
            !"Edited".equals(edited.getShortLabel())) return "merged data";
        service.updateShortcuts(Collections.singletonList(builder("local").setExcludedFromSurfaces(0).setLongLived(false).build()));
        return find("local").getExcludedFromSurfaces() == 0 && !find("local").isExcludedFromSurfaces(surface) ? "ok" : "cleared";
    }
}
class Limits extends Probe {
    String probe() {
        int max = service.getMaxShortcutCountPerActivity();
        ArrayList<ShortcutInfo> list = new ArrayList<>();
        for (int i=0; i<max; ++i) list.add(item("entry"+i,i));
        if (!service.setDynamicShortcuts(list)) return "fill";
        try {
            service.addDynamicShortcuts(Arrays.asList(item("entry0",4),item("extra",0)));
            return "overflow accepted";
        } catch (IllegalArgumentException ok) {}
        if (find("entry0").getRank() != 0 || find("extra") != null) return "failed batch mutated";
        ShortcutInfo other = builder("different").setShortLabel("Other")
            .setActivity(new ComponentName(this,Edits.class)).setIntent(new Intent("edit")).build();
        if (!service.addDynamicShortcuts(Collections.singletonList(other)) || find("different").getRank() != 0)
            return "per activity";
        service.pushDynamicShortcut(builder("latest").setShortLabel("Latest").setIntent(new Intent("new")).build());
        if (service.getDynamicShortcuts().size() != max+1 || find("entry"+(max-1)) != null ||
            find("latest").getRank() != 0 || find("different") == null) return "push";
        service.pushDynamicShortcut(item("low",99));
        service.pushDynamicShortcut(item("latest",0));
        return find("low").getRank() == max-1 && find("entry"+(max-2)) == null &&
            service.getDynamicShortcuts().size() == max+1 ? "ok" : "low priority";
    }
}
class Invalid extends Probe {
    String probe() {
        service.setDynamicShortcuts(Collections.singletonList(item("original",0)));
        try { builder(""); return "empty id"; } catch (IllegalArgumentException ok) {}
        try { builder("bad").setShortLabel(""); return "empty label"; } catch (IllegalArgumentException ok) {}
        try { builder("bad").setRank(-1); return "negative rank"; } catch (IllegalArgumentException ok) {}
        try { builder("bad").setIntents(new Intent[0]); return "empty stack"; } catch (IllegalArgumentException ok) {}
        try { builder("bad").setIntent(new Intent()); return "empty action"; } catch (NullPointerException ok) {}
        try { service.setDynamicShortcuts(Arrays.asList(item("valid",0),builder("incomplete").build()));
              return "incomplete"; } catch (IllegalArgumentException ok) {}
        return service.getDynamicShortcuts().size() == 1 && find("original") != null ? "ok" : "rollback";
    }
}
class Retained extends Probe {
    String probe() {
        button.setOnClickListener(v -> {
            for(int i=0;i<550;i++) new Object();
            button.setText(find("record").getIntent().getStringExtra("text"));
        });
        if (find("record") != null) return "restored";
        Intent intent = new Intent("view").putExtra("text","retained " + service.getMaxShortcutCountPerActivity());
        ShortcutInfo info = builder("record").setShortLabel("Keep").setIntent(intent).build();
        service.addDynamicShortcuts(Collections.singletonList(info));
        return "new";
    }
}
`

let image
function open(t,activity) {
  const instance=runtime(image??=compileJava(source),activity)
  t.after(()=>instance.guest.close())
  return instance
}
for(const [activity,title,expected='ok'] of [
  ['Services','dynamic shortcut service, resource icons and unavailable pinning','limit 5'],
  ['Snapshots','shortcut builder, categories and defensive Intent stack copies'],
  ['Edits','shortcut set, replace, partial update, query, rank and removal'],
  ['Metadata','shortcut extras, excluded surfaces and local usage reporting'],
  ['Limits','per-activity shortcut quota, atomic rollback and push eviction'],
  ['Invalid','invalid shortcut data uses Java exceptions and preserves existing records'],
]) test(title,sdkTest,t=>assert.deepEqual(open(t,activity).draw(),[expected]))

test('dynamic shortcuts survive collection and recreation but stay local to one task',sdkTest,t=>{
  const first=open(t,'Retained')
  assert.deepEqual(first.draw(),['new'])
  assert.deepEqual(first.click(),['retained 5'])
  assert.deepEqual(first.click(),['retained 5'])
  first.guest.configure(phone,true)
  assert.deepEqual(first.draw(),['restored'])
  assert.deepEqual(open(t,'Retained').draw(),['new'])
})
