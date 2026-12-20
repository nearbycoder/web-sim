import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, runtime, sdkTest } from './dex-helpers.mjs'

// These SDK APIs read the VM's own clock settings, permissions and
// listeners. No OS service, notification or calendar access is requested.
const source = `
import android.app.Activity;
import android.app.AlarmManager;
import android.content.Context;
import android.icu.text.DateFormat;
import android.icu.text.DisplayContext;
import android.icu.util.TimeZone;
import android.os.Bundle;
import android.provider.Settings;
import android.view.accessibility.AccessibilityManager;
import android.widget.TextView;
import java.util.Date;
import java.util.Locale;

abstract class Device extends Activity {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        TextView output = new TextView(this);
        output.setText(check());
        setContentView(output);
    }
    abstract String check();
}
class CalendarFormat extends Device {
    String check() {
        Date date = new Date(1709208000000L);
        DateFormat format = DateFormat.getInstanceForSkeleton("yMMMMEEEEd",Locale.US);
        format.setTimeZone(TimeZone.getTimeZone("UTC"));
        format.setContext(DisplayContext.CAPITALIZATION_FOR_STANDALONE);
        return format.getTimeZone().getID() + "/" + format.format(date) + "/"
            + DateFormat.getInstanceForSkeleton("MMMEd").format(date) + "/"
            + DateFormat.getInstanceForSkeleton("yMMMM").format(date) + "/"
            + android.text.format.DateFormat.getBestDateTimePattern(Locale.US,"yMd");
    }
}
class ClockSettings extends Device {
    String check() {
        AlarmManager a = getSystemService(AlarmManager.class);
        if (a != getSystemService(Context.ALARM_SERVICE)) return "different manager";
        return a.canScheduleExactAlarms() + "/" + android.text.format.DateFormat.is24HourFormat(this) +
            "/" + Settings.System.getString(getContentResolver(),Settings.System.TIME_12_24);
    }
}
class Registered extends Device {
    boolean called;
    String check() {
        AccessibilityManager manager = getSystemService(AccessibilityManager.class);
        AccessibilityManager.AccessibilityServicesStateChangeListener listener = changed -> called = true;
        manager.addAccessibilityServicesStateChangeListener(listener);
        if (!manager.removeAccessibilityServicesStateChangeListener(listener)) return "first";
        if (manager.removeAccessibilityServicesStateChangeListener(listener)) return "duplicate";
        for (int i=0; i<70; i++) {
            manager.addAccessibilityServicesStateChangeListener(Runnable::run,listener);
            if (!manager.removeAccessibilityServicesStateChangeListener(listener)) return "executor";
        }
        return called ? "spurious" : "idle";
    }
}
`

let dex
for (const [activity,expected] of [
  ['CalendarFormat','UTC/Thursday, February 29, 2024/Thu, Feb 29/February 2024/M/d/y'],
  ['ClockSettings','false/false/12'],
  ['Registered','idle'],
]) {
  test('Android calendar controls use local services for ' + activity, sdkTest, t => {
    dex ??= compileJava(source,33)
    const {guest,draw} = runtime(dex,activity)
    t.after(() => guest.close())
    assert.deepEqual(draw(),[expected])
  })
}
