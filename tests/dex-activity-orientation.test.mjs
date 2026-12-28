import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, runtime, sdkTest } from './dex-helpers.mjs'

const source = `
package app.bloodcraft;
import android.app.Activity;
import android.os.Bundle;
import android.widget.TextView;

class Play extends Activity {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        StringBuilder result = new StringBuilder();
        result.append(getRequestedOrientation()).append(',');
        setRequestedOrientation(0);
        result.append(getRequestedOrientation()).append(',');
        setRequestedOrientation(1);
        result.append(getRequestedOrientation()).append(',');
        result.append(getVolumeControlStream()).append(',');
        setVolumeControlStream(3);
        result.append(getVolumeControlStream()).append(',');
        result.append(isTaskRoot()).append(',');
        result.append(hasWindowFocus()).append(',');
        result.append(isChangingConfigurations()).append(',');
        result.append(getChangingConfigurations()).append(',');
        result.append(getTaskId()).append(',');
        result.append(getParent() == null).append(',');
        result.append(getCallingPackage() == null).append(',');
        overridePendingTransition(0, 0);
        result.append(moveTaskToBack(false));
        TextView label = new TextView(this);
        label.setText(result.toString());
        setContentView(label);
    }
}
`

test('Activity orientation, volume stream and launch methods have Android defaults in DEX', sdkTest, t => {
  const dex = compileJava(source)
  const { guest, draw } = runtime(dex, 'app.bloodcraft.Play')
  t.after(() => guest.close())
  assert.deepEqual(draw(), ['-1,0,1,-2147483648,3,true,true,false,0,1,true,true,false'])
})
