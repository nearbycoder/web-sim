import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, phone, runtime, sdkTest } from './dex-helpers.mjs'

// A public, no-argument android.app.Fragment, with no View or container.
// Its activity's button records callbacks as observed by guest Java code.
const source = `
import android.app.*;
import android.content.Context;
import android.os.Bundle;
import android.widget.Button;

@SuppressWarnings("deprecation")
public class Probe extends Fragment {
    Host host;
    String key;
    String phases = "";
    public Probe() {}
    void phase(String name) {
        phases += name;
        host.record(key + "." + name);
    }
    void attached(String name) {
        if (!isAdded() || getActivity() != host || getContext() != host
            || getFragmentManager() != host.manager || !key.equals(getTag())
            || getArguments().getInt("number") != 17) host.record("bad-owner");
        phase(name);
    }
    public void onAttach(Context context) {
        super.onAttach(context);
        host = (Host)context;
        key = getArguments().getString("key");
        attached("attach");
    }
    public void onCreate(Bundle state) { super.onCreate(state); attached("create"); }
    public void onActivityCreated(Bundle state) { super.onActivityCreated(state); attached("ready"); }
    public void onStart() { super.onStart(); attached("start"); }
    public void onResume() { super.onResume(); attached("resume"); }
    public void onPause() { phase("pause"); super.onPause(); }
    public void onStop() { phase("stop"); super.onStop(); }
    public void onDestroy() { phase("destroy"); super.onDestroy(); }
    public void onDetach() { phase("detach"); super.onDetach(); }
}

@SuppressWarnings("deprecation")
abstract class Host extends Activity {
    FragmentManager manager;
    Button button;
    String events = "";
    void record(String event) {
        events += (events.isEmpty() ? "" : " ") + event;
        button.setText(events);
    }
    Probe fresh(String key) {
        Probe f = new Probe();
        if (f.getActivity() != null || f.getContext() != null || f.getFragmentManager() != null
            || f.getTag() != null || f.getArguments() != null || f.isAdded()) record("bad-fresh");
        Bundle args = new Bundle();
        args.putString("key",key);
        args.putInt("number",17);
        f.setArguments(args);
        if (f.getArguments() != args) record("bad-arguments");
        return f;
    }
    void pending(Probe f, String key) {
        FragmentTransaction tx = manager.beginTransaction();
        if (tx.add(f,key) != tx || !key.equals(f.getTag())) record("bad-chain");
        int result = tx.commit();
        if (result != -1 || manager.findFragmentByTag(key) != null || f.isAdded()
            || f.getActivity() != null || f.getContext() != null) record("bad-pending");
        record("pending");
    }
    boolean found(Probe f,String key) {
        return manager.findFragmentByTag(new String(key)) == f && f.isAdded()
            && f.getActivity() == this && f.getContext() == this && key.equals(f.getTag())
            && f.getFragmentManager() == manager && manager == getFragmentManager();
    }
    boolean removed(Probe f,String key) {
        return manager.findFragmentByTag(key) == null && !f.isAdded() && f.getActivity() == null
            && f.getContext() == null && f.getFragmentManager() == null;
    }
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        manager = getFragmentManager();
        button = new Button(this);
        button.setAllCaps(false);
        button.setOnClickListener(v -> pressed());
        setContentView(button);
        record("H.create");
        install(state);
        record("H.end");
    }
    void install(Bundle state) {}
    void pressed() {}
    protected void onStart() { super.onStart(); record("H.start"); }
    protected void onResume() { super.onResume(); record("H.resume"); }
    protected void onPostResume() { super.onPostResume(); record("H.post"); }
    protected void onPause() { record("H.pause"); super.onPause(); }
    protected void onStop() { record("H.stop"); super.onStop(); }
    protected void onRestart() { super.onRestart(); record("H.restart"); }
    protected void onDestroy() { record("H.destroy"); super.onDestroy(); }
}

@SuppressWarnings("deprecation")
class Queued extends Host {
    Probe one;
    void install(Bundle state) {
        one = fresh("one");
        pending(one,"one");
    }
    void pressed() {
        record(found(one,"one") + "/" + (manager.findFragmentByTag("absent") == null)
            + "/" + manager.executePendingTransactions());
    }
}
@SuppressWarnings("deprecation")
class Explicit extends Queued {
    void install(Bundle state) {
        super.install(state);
        boolean ran = manager.executePendingTransactions();
        record("drain:" + ran + "/" + found(one,"one") + "/" + manager.executePendingTransactions());
    }
}
class Recreate extends Queued {
    static String previous;
    void install(Bundle state) {
        if (state == null) super.install(state);
        else record("previous:" + previous);
    }
    protected void onDestroy() {
        // Queued inherits onDestroy from Host. invoke-super must reach it.
        super.onDestroy();
        previous = events;
    }
}
@SuppressWarnings("deprecation")
class Late extends Host {
    Probe item;
    void pressed() {
        events = "";
        if (item == null) {
            item = fresh("late");
            pending(item,"late");
            record("returned");
        } else {
            if (!found(item,"late")) record("missing");
            manager.beginTransaction().remove(item).commit();
            record(found(item,"late") ? "pending" : "early");
            boolean ran = manager.executePendingTransactions();
            record("removed:" + ran + "/" + removed(item,"late") + "/" + manager.executePendingTransactions());
        }
    }
}
@SuppressWarnings("deprecation")
class Immediate extends Host {
    void pressed() {
        events = "";
        Probe item = fresh("now");
        manager.beginTransaction().add(item,"now").commitNow();
        record("added:" + found(item,"now") + "/" + manager.executePendingTransactions());
        manager.beginTransaction().remove(item).commitNow();
        record("removed:" + removed(item,"now") + "/" + manager.executePendingTransactions());
    }
}
@SuppressWarnings("deprecation")
class Independent extends Host {
    void pressed() {
        events = "";
        Probe later = fresh("later"), now = fresh("now");
        pending(later,"later");
        manager.beginTransaction().add(now,"now").commitNow();
        record("only:" + (found(now,"now") && !later.isAdded() && manager.findFragmentByTag("later") == null));
        boolean ran = manager.executePendingTransactions();
        record("both:" + ran + "/" + (found(later,"later") && later.isResumed() && now.isResumed()));
    }
}
@SuppressWarnings("deprecation")
class Multiple extends Host {
    void pressed() {
        events = "";
        Probe first = fresh("left"), second = fresh("right");
        pending(first,"left");
        pending(second,"right");
        boolean ran = manager.executePendingTransactions();
        boolean both = found(first,"left") && found(second,"right");
        boolean drained = !manager.executePendingTransactions();
        manager.beginTransaction().remove(first).commitNow();
        boolean remaining = removed(first,"left") && found(second,"right");
        String result = ran + "/" + both + "/" + drained + "/" + remaining;
        if (events.indexOf("bad-") >= 0) result = events;
        button.setText(result + "/" + first.phases + "/" + second.phases);
    }
}
`

let dex
function start(t,name) {
  const app = runtime(dex ??= compileJava(source),name)
  t.after(()=>app.guest.destroy())
  return app
}

// Insertion during Activity.onCreate can reach Fragment.onCreate synchronously.
// Activity creation must finish before onActivityCreated. Upward start/resume
// follow the host callbacks, while pause/stop/destruction run in reverse.
const ready = 'one.ready H.start one.start H.resume one.resume H.post'
const launched = 'H.create pending H.end one.attach one.create '+ready
const stopped = 'one.pause H.pause one.stop H.stop'

test('a headless commit during creation is pending until the host advances',sdkTest,t=>{
  const app = start(t,'Queued')
  assert.deepEqual(app.draw(),[launched])
  assert.deepEqual(app.click(),[launched+' true/true/false'])
})

test('executePendingTransactions catches up only through the current host phase',sdkTest,t=>{
  const app = start(t,'Explicit')
  assert.deepEqual(app.draw(),['H.create pending one.attach one.create drain:true/true/false H.end '+ready])
})

test('pause and restart retain arguments, manager, tag and fragment identity without recreating',sdkTest,t=>{
  const app = start(t,'Queued')
  app.guest.suspend(true)
  app.guest.suspend(true)
  assert.deepEqual(app.draw(),[launched+' '+stopped])
  app.guest.suspend(false)
  app.guest.suspend(false)
  const resumed = launched+' '+stopped+' H.restart H.start one.start H.resume one.resume H.post'
  assert.deepEqual(app.draw(),[resumed])
  assert.deepEqual(app.click(),[resumed+' true/true/false'])
})

test('old fragments are destroyed and detached before the old activity finishes recreation',sdkTest,t=>{
  const app = start(t,'Recreate')
  app.guest.configure(phone,true)
  const previous = launched+' '+stopped+' one.destroy one.detach H.destroy'
  const [trace] = app.draw()
  assert.ok(trace.includes('previous:'+previous),trace)
})

test('a resumed add runs after its listener and queued removal is observable when explicitly drained',sdkTest,t=>{
  const app = start(t,'Late')
  app.draw()
  assert.deepEqual(app.click(),['pending returned late.attach late.create late.ready late.start late.resume'])
  assert.deepEqual(app.click(),['pending late.pause late.stop late.destroy late.detach removed:true/true/false'])
})

test('commitNow runs add and removal callbacks before returning and leaves no pending work',sdkTest,t=>{
  const app = start(t,'Immediate')
  app.draw()
  assert.deepEqual(app.click(),['now.attach now.create now.ready now.start now.resume added:true/false '+
    'now.pause now.stop now.destroy now.detach removed:true/false'])
})

test('commitNow leaves an earlier ordinary commit pending until its own flush',sdkTest,t=>{
  const app = start(t,'Independent')
  app.draw()
  assert.deepEqual(app.click(),['pending now.attach now.create now.ready now.start now.resume only:true '+
    'later.attach later.create later.ready later.start later.resume both:true/true'])
})

test('one drain applies two separately committed tags and removing one leaves the other resumed',sdkTest,t=>{
  const app = start(t,'Multiple')
  app.draw()
  const added = 'attachcreatereadystartresume'
  assert.deepEqual(app.click(),['true/true/true/true/'+added+'pausestopdestroydetach/'+added])
})
