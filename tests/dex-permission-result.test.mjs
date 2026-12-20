import assert from 'node:assert/strict'
import test from 'node:test'
import { openDex } from '../runtime/android/dex.mjs'
import { compileJava, phone, sdkTest } from './dex-helpers.mjs'

const source = `
import android.app.Activity;
import android.os.Bundle;
import android.widget.TextView;
import java.util.concurrent.locks.LockSupport;

class Requested extends Activity {
    TextView output;
    void ask() { requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"},7); }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        output = new TextView(this);
        setContentView(output);
        ask();
    }
    public void onRequestPermissionsResult(int code, String[] names, int[] decisions) {
        int i = 0;
        while (i < 24000) i++;
        output.setText(code + "/" + decisions[0] + "/" + i);
    }
}
class RunawayResult extends Requested {
    public void onRequestPermissionsResult(int code, String[] names, int[] decisions) {
        while (true) {}
    }
}
class HeavyResult extends Requested {
    void load() {
        int[] data = new int[4096];
        for (int i = 0; i < 150; i++) System.arraycopy(data,0,data,0,data.length);
    }
    public void onRequestPermissionsResult(int code, String[] names, int[] decisions) {
        load();
        Thread main = Thread.currentThread();
        new Thread(() -> { load(); LockSupport.unpark(main); }).start();
        LockSupport.park();
    }
}
class RepeatResult extends Requested {
    public void onRequestPermissionsResult(int code, String[] names, int[] decisions) { ask(); }
}
`

let dex
async function request(t, activity, granted = false) {
  dex ??= compileJava(source)
  const prompts = [], updates = [], labels = []
  const guest = openDex(dex, {
    android:{activity,target:35,permissions:['android.permission.POST_NOTIFICATIONS']},
    bundle:'example.result',title:'Permissions',version:'1',
  }, {
    measure:(text,size) => text.length * size / 2,
    box() {}, label:text => labels.push(text), control() {},
  }, undefined, undefined, undefined, {
    update: action => updates.push(action),
    request(name,reply) { prompts.push(name); reply(granted) },
  })
  t.after(() => guest.close())
  const next = async () => {
    await Promise.resolve()
    assert.equal(updates.length,1)
    return updates.shift()()
  }
  guest.configure(phone,false)
  assert.equal(await next(),false)
  assert.deepEqual(prompts,['notifications'])
  return {guest,labels,next,prompts}
}

for (const granted of [false,true]) {
  test('a permission result can resume lengthy UI work after ' + (granted ? 'grant' : 'denial'), sdkTest, async t => {
    const {guest,labels,next} = await request(t,'Requested',granted)
    assert.equal(await next(),true)
    guest.render()
    assert.deepEqual(labels,[granted ? '7/0/24000' : '7/-1/24000'])
  })
}

test('the instruction limit still terminates an infinite permission callback', sdkTest, async t => {
  const {next} = await request(t,'RunawayResult')
  await assert.rejects(next(),/DEX instruction limit exceeded/)
})

test('a worker shares the work limit with the permission callback waiting for it', sdkTest, async t => {
  const {next} = await request(t,'HeavyResult')
  await assert.rejects(next(),/DEX work limit exceeded/)
})

test('repeated immediate permission decisions still stop at the request burst limit', sdkTest, async t => {
  const {next,prompts} = await request(t,'RepeatResult')
  for (let i=0; i<15; i++) assert.equal(await next(),true)
  await assert.rejects(next(),/Too many Android permission requests/)
  assert.deepEqual(prompts,['notifications'])
})
