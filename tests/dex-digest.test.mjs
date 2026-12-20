import assert from 'node:assert/strict'
import test from 'node:test'
import { openDex } from '../runtime/android/dex.mjs'
import { javaFixture, phone, sdkTest } from './dex-helpers.mjs'

// Exercise the same MessageDigest calls on a desktop JDK and in a guest
// thread. The inputs are local byte arrays. No requests are made.
const checks = `
class Checks {
    static String encoded(byte[] bytes) {
        return Base64.getEncoder().encodeToString(bytes);
    }
    static String cacheKey() throws Exception {
        MessageDigest d = MessageDigest.getInstance("MD5");
        byte[] key = "https://example.invalid/café?q=1".getBytes("UTF-8");
        String result = d.getAlgorithm() + "/" + d.getDigestLength() + "/" + encoded(d.digest(key));
        d.update((byte)1);
        d.reset();
        d.update(key[0]);
        d.update(key, 1, key.length - 2);
        d.update(new byte[]{key[key.length - 1]});
        return result + "/" + encoded(d.digest()) + "/" + encoded(d.digest());
    }
    static String lookup() throws Exception {
        MessageDigest d = MessageDigest.getInstance("mD5");
        String result = d.getAlgorithm() + "/" + d.getDigestLength();
        try { MessageDigest.getInstance("MD5", "MissingProvider"); }
        catch (NoSuchProviderException expected) { result += "/provider"; }
        try { MessageDigest.getInstance("MD5extra"); }
        catch (NoSuchAlgorithmException expected) { result += "/algorithm"; }
        return result;
    }
    static String websocket() throws Exception {
        byte[] sample = "dGhlIHNhbXBsZSBub25jZQ==258EAFA5-E914-47DA-95CA-C5AB0DC85B11".getBytes("UTF-8");
        MessageDigest digest = MessageDigest.getInstance("SHA-1");
        digest.update((byte)42);
        digest.reset();
        digest.update(sample,0,24);
        digest.update(sample,24,sample.length-24);
        String accept = encoded(digest.digest());
        return digest.getDigestLength() + "/" + accept + "/" + encoded(digest.digest())
            + "/" + encoded(MessageDigest.getInstance("sHa1").digest(sample));
    }
    static String mainThread() throws Exception {
        byte[] value = "A local café 🌗".getBytes("UTF-8");
        MessageDigest d = MessageDigest.getInstance("SHA-256");
        d.update((byte)42);
        d.reset();
        d.update(value, 0, 2);
        d.update(value, 2, value.length - 2);
        byte[] first = d.digest();
        byte[] empty = d.digest();
        byte[] next = d.digest(value);
        first[0] = 0;
        return d.getDigestLength() + "/" + encoded(next) + "/" + encoded(empty)
            + "/" + encoded(MessageDigest.getInstance("sHa256").digest(value));
    }
}`
const android = `
class DigestWorker extends Activity implements Runnable {
    TextView text;
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        text = new TextView(this);
        text.setText("ready");
        setContentView(text);
        new Thread(this).start();
    }
    public void run() {
        try { text.setText(Checks.cacheKey()); }
        catch (Exception e) { text.setText("Unexpected guest exception"); }
    }
}`
let fixture
function launch(t, activity) {
  fixture ??= javaFixture({
    imports:'import java.security.*; import java.util.Base64;',
    checks, android, names:['cacheKey','lookup','websocket','mainThread'], minApi:26,
  })
  const updates = [], labels = []
  const guest = openDex(fixture.dex, {android:{activity,target:35},bundle:'example.probe',title:'Probe'},
    { measure:(s,n) => s.length*n/2, box(){}, control(){}, label:s => labels.push(s) },
    undefined, undefined, undefined, {update:action => updates.push(action)})
  t.after(guest.close)
  guest.connectivity(false,false)
  guest.configure(phone,false)
  const draw = () => { labels.length = 0; guest.render(); return labels.join('') }
  return {guest,draw,updates}
}

for (const activity of ['CheckcacheKey','DigestWorker']) {
  test(`Java ${activity} cache digests match the JDK for repeated, sliced, reset and empty inputs without I/O`, sdkTest, t => {
    const {draw,updates} = launch(t,activity)
    assert.equal(draw(),fixture.expected[0])
    assert.deepEqual(updates,[])
  })
}

test('Java digest lookup preserves the requested name and rejects unknown providers and algorithms', sdkTest, t => {
  const {draw} = launch(t, 'Checklookup')
  assert.equal(draw(),fixture.expected[1])
})

test('WebSocket accept digest and SHA-1 reset match the JDK with no transport', sdkTest, t => {
  const {draw,updates} = launch(t, 'Checkwebsocket')
  assert.equal(draw(),fixture.expected[2])
  assert.match(draw(),/^20\/s3pPLMBiTxaQ9kYGzzhZRbK\+xOo=\//)
  assert.deepEqual(updates,[])
})

test('SHA-256 completes synchronously in Activity.onCreate, with no worker or network', sdkTest, t => {
  const {draw,updates} = launch(t, 'CheckmainThread')
  assert.equal(draw(),fixture.expected[3])
  assert.deepEqual(updates,[])
})
