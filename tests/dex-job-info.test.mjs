import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, runtime, sdkTest } from './dex-helpers.mjs'

const source = `
import android.app.Activity;
import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.net.ConnectivityManager;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.os.Bundle;
import android.os.PersistableBundle;
import android.os.UserManager;
import android.widget.TextView;

class Constraints extends Activity {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        TextView label = new TextView(this);
        label.setText(check());
        setContentView(label);
    }
    String check() {
        int internet=NetworkCapabilities.NET_CAPABILITY_INTERNET;
        int wifi=NetworkCapabilities.TRANSPORT_WIFI;
        NetworkRequest.Builder network=new NetworkRequest.Builder().addCapability(internet).addTransportType(wifi);
        NetworkRequest request=network.build();
        network.removeCapability(internet).removeTransportType(wifi);
        if (!request.hasCapability(internet) || !request.hasTransport(wifi) ||
            network.build().hasCapability(internet) || network.build().hasTransport(wifi)) return "shared request";

        PersistableBundle extras = new PersistableBundle();
        extras.putInt("attempt",1);
        ComponentName service = new ComponentName(this,"example.probe.LocalJob");
        JobInfo.Builder builder = new JobInfo.Builder(17,service);
        JobInfo defaults=builder.build();
        if (defaults.getExtras().size()!=0 || defaults.getRequiredNetwork()!=null ||
            defaults.getNetworkType()!=JobInfo.NETWORK_TYPE_NONE ||
            defaults.getInitialBackoffMillis()!=JobInfo.DEFAULT_INITIAL_BACKOFF_MILLIS) return "defaults";
        JobInfo first=builder.setExtras(extras).setRequiredNetwork(request)
            .setBackoffCriteria(46000L,JobInfo.BACKOFF_POLICY_LINEAR).setRequiresCharging(true)
            .setRequiresBatteryNotLow(true).setRequiresStorageNotLow(true).setRequiresDeviceIdle(false)
            .setMinimumLatency(4300000000L).setPersisted(false).setTraceTag("local").build();
        extras.putInt("attempt",2);
        JobInfo second=builder.setRequiredNetworkType(JobInfo.NETWORK_TYPE_UNMETERED)
            .setRequiresCharging(false).setMinimumLatency(1L).build();
        if (first.getId()!=17 || !service.equals(first.getService()) ||
            first.getExtras().getInt("attempt")!=1 || second.getExtras().getInt("attempt")!=2) return "snapshot";
        if (first.getNetworkType()!=JobInfo.NETWORK_TYPE_ANY || !first.getRequiredNetwork().hasTransport(wifi) ||
            second.getNetworkType()!=JobInfo.NETWORK_TYPE_UNMETERED ||
            !second.getRequiredNetwork().hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)) return "network";
        if (!first.isRequireCharging() || second.isRequireCharging() || first.isRequireDeviceIdle() ||
            !first.isRequireBatteryNotLow() || !first.isRequireStorageNotLow() || first.isPersisted()) return "flags";
        if (first.getInitialBackoffMillis()!=46000L || first.getBackoffPolicy()!=JobInfo.BACKOFF_POLICY_LINEAR ||
            first.getMinLatencyMillis()!=4300000000L || second.getMinLatencyMillis()!=1L ||
            !"local".equals(first.getTraceTag())) return "parameters";
        return "snapshots";
    }
}
class Scheduling extends Constraints {
    String check() {
        UserManager user=(UserManager)getSystemService(USER_SERVICE);
        if (user!=getSystemService(UserManager.class) || !user.isUserUnlocked() || isDeviceProtectedStorage()) return "locked";
        JobScheduler manager=(JobScheduler)getSystemService(JOB_SCHEDULER_SERVICE);
        JobScheduler namespace = manager.forNamespace("  work  ");
        if (manager!=getSystemService(JobScheduler.class) || manager.getNamespace()!=null ||
            !"work".equals(namespace.getNamespace())) return "namespace";
        try { manager.forNamespace("  "); return "empty"; } catch (IllegalArgumentException expected) {}
        JobInfo info=new JobInfo.Builder(6,new ComponentName(this,"example.probe.LocalJob"))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).build();
        if (namespace.schedule(info)!=JobScheduler.RESULT_SUCCESS) return "unexpected failure";
        if (namespace.getPendingJob(6)==null || namespace.getAllPendingJobs().size()!=1 ||
            manager.getPendingJobsInAllNamespaces().size()!=1) return "missing job";
        namespace.cancel(6);
        if (namespace.getPendingJob(6)!=null || !namespace.getAllPendingJobs().isEmpty() ||
            !manager.getPendingJobsInAllNamespaces().isEmpty()) return "not cancelled";
        namespace.cancelAll();
        return "scheduled";
    }
}
class LazyType extends Constraints {
    String check() {
        // A linked image can see getClass before the first check-cast.
        Object service = getSystemService(CONNECTIVITY_SERVICE);
        String name = service.getClass().getName();
        ConnectivityManager manager = (ConnectivityManager) service;
        return manager==null ? "absent" : name;
    }
}
`
let image
for (const [activity,expected] of [
  ['Constraints','snapshots'],
  ['Scheduling','scheduled'],
  ['LazyType','android.net.ConnectivityManager'],
]) test('Android job APIs · ' + activity, sdkTest, t => {
  image ??= compileJava(source,26)
  const app = runtime([image],activity)
  t.after(app.guest.close)
  assert.deepEqual(app.draw(),[expected])
})
