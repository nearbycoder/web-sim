import assert from 'node:assert/strict'
import test from 'node:test'
import 'fake-indexeddb/auto'
import { openDexPreferences } from '../web/dex-preferences.mjs'
import { openDex } from '../runtime/android/dex.mjs'
import { androidKeyStore } from '../runtime/android/keystore.mjs'
import { compileJava, phone, sdkTest } from './dex-helpers.mjs'

function memoryField() {
  return {
    invalidated:0,
    invalid() { this.invalidated++ },
    save(bytes) {
      this.snapshot?.fill(0)
      this.snapshot = Uint8Array.from(bytes)
    },
  }
}

// Inject only a disposable, independently generated key through the
// private storage boundary. No key export method is needed for testing.
async function disposable(t) {
  const secret = crypto.getRandomValues(new Uint8Array(32))
  const field = memoryField()
  const snapshot = field.snapshot = new Uint8Array(38)
  snapshot.set([1,1,3,1,120,0]) // One AES key, both purposes, alias "x".
  snapshot.set(secret,6)
  t.after(()=>field.snapshot.fill(0))
  try {
    const key = await crypto.subtle.importKey('raw',secret,'AES-GCM',false,['encrypt','decrypt'])
    return {field,key}
  } finally { secret.fill(0) }
}

test('software AES-256-GCM interoperates with Web Crypto and never publishes unauthenticated bytes', async t=>{
  const {field,key} = await disposable(t)
  const bytes = new Uint8Array(2048)
  const store = androidKeyStore({bytes},field)
  t.after(store.close)
  field.snapshot.fill(0) // The adapter must already own its key copy.
  const id = store.entry('x',0)
  assert.ok(id)
  for (const n of [0,1,15,16,17,31,64,311]) {
    const input = crypto.getRandomValues(new Uint8Array(n))
    bytes.set(input,100)
    assert.equal(store.init(id,1,20),1)
    const iv = bytes.slice(20,32)
    assert.equal(store.finish(id,1,20,100,n,512),1)
    const plain = await crypto.subtle.decrypt({name:'AES-GCM',iv},key,bytes.slice(512,528+n))
    assert.deepEqual(new Uint8Array(plain),input)
    const nonce = crypto.getRandomValues(new Uint8Array(12))
    const sealed = await crypto.subtle.encrypt({name:'AES-GCM',iv:nonce},key,input)
    bytes.set(nonce,20)
    bytes.set(new Uint8Array(sealed),512)
    assert.equal(store.init(id,2,20),1)
    assert.equal(store.finish(id,2,20,512,n+16,1024),1)
    assert.deepEqual(bytes.slice(1024,1024+n),input)
    bytes.fill(0xa5,1024,1536)
    bytes[527+n] ^= 1
    assert.equal(store.finish(id,2,20,512,n+16,1024),2)
    assert.ok(bytes.subarray(1024,1536).every(v=>v===0xa5))
  }
  store.close()
  assert.equal(store.entry('x',0),0)
  assert.equal(store.init(id,1,20),0)
  assert.equal(store.finish(id,2,20,512,16,1024),0)
})

const source = `
import android.app.Activity;
import android.os.Bundle;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.widget.TextView;
import java.security.*;
import java.util.Arrays;
import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;

public class Probe extends Activity {
    static final String PROVIDER = "AndroidKeyStore";
    static final String AES = KeyProperties.KEY_ALGORITHM_AES;
    static final int BOTH = KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT;
    static final String ALG = "AES/GCM/NoPadding";
    static final String ALIAS = "test-alias";
    static KeyStore keys() throws Exception {
        KeyStore store = KeyStore.getInstance(PROVIDER);
        store.load(null);
        return store;
    }
    static KeyGenParameterSpec.Builder builder(String alias, int purposes) {
        return new KeyGenParameterSpec.Builder(alias, purposes)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256);
    }
    static SecretKey generate(String alias, int purposes) throws Exception {
        KeyGenerator generator = KeyGenerator.getInstance(AES, PROVIDER);
        generator.init(builder(alias,purposes).build());
        return generator.generateKey();
    }
    static SecretKey key() throws Exception {
        Key previous = keys().getKey(ALIAS,null);
        if (previous instanceof SecretKey) return (SecretKey)previous;
        return generate(ALIAS,BOTH);
    }
    static String seal(SecretKey key, byte[] input) throws Exception {
        Cipher cipher = Cipher.getInstance(ALG);
        cipher.init(Cipher.ENCRYPT_MODE,key);
        byte[] iv = cipher.getIV();
        byte[] output = cipher.doFinal(input);
        byte[] sealed = new byte[iv.length + output.length];
        System.arraycopy(iv,0,sealed,0,iv.length);
        System.arraycopy(output,0,sealed,iv.length,output.length);
        return Base64.encodeToString(sealed,Base64.NO_WRAP);
    }
    static byte[] open(SecretKey key, String encoded) throws Exception {
        byte[] sealed = Base64.decode(encoded,Base64.NO_WRAP);
        Cipher cipher = Cipher.getInstance(ALG);
        cipher.init(Cipher.DECRYPT_MODE,key,new GCMParameterSpec(128,Arrays.copyOfRange(sealed,0,12)));
        return cipher.doFinal(Arrays.copyOfRange(sealed,12,sealed.length));
    }
    String probe() throws Exception {
        if (keys().getKey(ALIAS,null) != null) return "unexpected key";
        SecretKey k = key();
        Key again = keys().getKey(ALIAS,null);
        if (!(again instanceof SecretKey) || !AES.equals(again.getAlgorithm()) ||
            again.getEncoded()!=null || k.getEncoded()!=null || k.getFormat()!=null) return "key format";
        byte[] message = "offline demo — café".getBytes("UTF-8");
        String a = seal(k,message), b = seal(k,message);
        if (a.equals(b) || !Arrays.equals(message,open(key(),a)) || !Arrays.equals(message,open(key(),b)))
            return "round trip";
        return "ok";
    }
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        TextView label = new TextView(this);
        try { label.setText(probe()); }
        catch (Exception ex) { label.setText("unexpected guest exception"); }
        setContentView(label);
    }
}
class Gcm extends Probe {
    String probe() throws Exception {
        SecretKey k = key();
        Cipher enc = Cipher.getInstance("aes/gcm/nopadding");
        if (enc.getIV()!=null) return "early iv";
        enc.init(Cipher.ENCRYPT_MODE,k);
        byte[] iv = enc.getIV();
        if (iv.length != 12) return "iv length";
        iv[0] ^= 1;
        if (Arrays.equals(iv,enc.getIV())) return "borrowed cipher iv";
        iv = enc.getIV();
        byte[] data = enc.doFinal(new byte[]{0,1,2,3,4},1,3);
        if (data.length != 19) return "tag length";
        try { enc.doFinal(new byte[0]); return "nonce reuse"; }
        catch (IllegalStateException expected) {}
        GCMParameterSpec spec = new GCMParameterSpec(128,iv,0,12);
        iv[0] ^= 1;
        if (spec.getTLen()!=128 || Arrays.equals(iv,spec.getIV())) return "borrowed spec iv";
        byte[] copy = spec.getIV();
        copy[1] ^= 1;
        if (Arrays.equals(copy,spec.getIV())) return "copied spec iv";
        Cipher dec = Cipher.getInstance(ALG);
        dec.init(Cipher.DECRYPT_MODE,k,spec);
        if (!Arrays.equals(new byte[]{1,2,3},dec.doFinal(data))) return "slice";
        enc.init(Cipher.ENCRYPT_MODE,k);
        if (Arrays.equals(enc.getIV(),spec.getIV())) return "duplicate iv";
        dec.init(Cipher.DECRYPT_MODE,k,new GCMParameterSpec(128,enc.getIV()));
        if (dec.doFinal(enc.doFinal()).length != 0) return "empty";
        return "ok";
    }
}
class Authentication extends Probe {
    String probe() throws Exception {
        SecretKey k = key();
        Cipher enc = Cipher.getInstance(ALG);
        enc.init(Cipher.ENCRYPT_MODE,k);
        byte[] data = enc.doFinal(new byte[]{1,2,3});
        GCMParameterSpec spec = new GCMParameterSpec(128,enc.getIV());
        Cipher dec = Cipher.getInstance(ALG);
        dec.init(Cipher.DECRYPT_MODE,k,spec);
        data[0] ^= 1;
        try { dec.doFinal(data); return "tampered body"; }
        catch (BadPaddingException ex) { if (!(ex instanceof AEADBadTagException)) return "wrong tag error"; }
        data[0] ^= 1;
        data[data.length-1] ^= 1;
        dec.init(Cipher.DECRYPT_MODE,k,spec);
        try { dec.doFinal(data); return "tampered tag"; }
        catch (AEADBadTagException expected) {}
        data[data.length-1] ^= 1;
        dec.init(Cipher.DECRYPT_MODE,generate("other",BOTH),spec);
        try { dec.doFinal(data); return "wrong key"; }
        catch (GeneralSecurityException ex) { if (!(ex instanceof AEADBadTagException)) return "wrong type"; }
        dec.init(Cipher.DECRYPT_MODE,k,spec);
        try { dec.doFinal(new byte[15]); return "truncated"; }
        catch (AEADBadTagException expected) {}
        return "ok";
    }
}
class Save extends Probe {
    String probe() throws Exception {
        String encoded = seal(key(),new byte[]{3,5,7,9});
        getSharedPreferences("local",MODE_PRIVATE).edit().putString("sealed",encoded).apply();
        return "saved";
    }
}
class Load extends Probe {
    String probe() throws Exception {
        String encoded = getSharedPreferences("local",MODE_PRIVATE).getString("sealed",null);
        return Arrays.equals(open(key(),encoded),new byte[]{3,5,7,9}) ? "restored" : "wrong bytes";
    }
}
class Absent extends Probe {
    String probe() throws Exception { return keys().containsAlias(ALIAS) ? "present" : "absent"; }
}
class Remove extends Probe {
    String probe() throws Exception {
        SecretKey old = key();
        SecretKey current = generate(ALIAS,BOTH);
        Cipher cipher = Cipher.getInstance(ALG);
        try { cipher.init(Cipher.ENCRYPT_MODE,old); return "stale"; }
        catch (InvalidKeyException expected) {}
        cipher.init(Cipher.ENCRYPT_MODE,current);
        keys().deleteEntry(ALIAS);
        try { cipher.doFinal(new byte[1]); return "deleted"; }
        catch (IllegalBlockSizeException expected) {}
        return keys().getKey(ALIAS,null)==null ? "ok" : "present";
    }
}
class Reject extends Probe {
    String probe() throws Exception {
        try { KeyStore.getInstance("JKS"); return "unsupported store"; }
        catch (KeyStoreException expected) {}
        try { KeyStore.getInstance(PROVIDER).getKey(ALIAS,null); return "unloaded"; }
        catch (KeyStoreException expected) {}
        try { KeyGenerator.getInstance(AES,"missing"); return "unknown provider"; }
        catch (NoSuchProviderException expected) {}
        try { KeyGenerator.getInstance("DES",PROVIDER); return "unknown algorithm"; }
        catch (NoSuchAlgorithmException expected) {}
        try { Cipher.getInstance("AES/CBC/NoPadding"); return "unsupported mode"; }
        catch (NoSuchAlgorithmException expected) {}
        try { Cipher.getInstance("AES/GCM/PKCS5Padding"); return "unsupported padding"; }
        catch (NoSuchPaddingException expected) {}
        try { builder("",BOTH); return "empty alias"; }
        catch (IllegalArgumentException expected) {}
        KeyGenerator gen = KeyGenerator.getInstance(AES,PROVIDER);
        try { gen.generateKey(); return "uninitialized"; }
        catch (IllegalStateException expected) {}
        KeyGenParameterSpec.Builder b = builder(ALIAS,BOTH);
        KeyGenParameterSpec valid = b.build();
        gen.init(valid);
        try { gen.init(b.setKeySize(128).build()); return "unsupported size"; }
        catch (InvalidAlgorithmParameterException expected) {}
        try { gen.generateKey(); return "stale init"; }
        catch (IllegalStateException expected) {}
        try { gen.init(builder(ALIAS,BOTH).setBlockModes("GCM","CBC").build()); return "extra mode"; }
        catch (InvalidAlgorithmParameterException expected) {}
        try { gen.init(builder(ALIAS,BOTH).setEncryptionPaddings("PKCS7Padding").build()); return "padding"; }
        catch (InvalidAlgorithmParameterException expected) {}
        try { gen.init(builder(ALIAS,KeyProperties.PURPOSE_SIGN).build()); return "bad purpose"; }
        catch (InvalidAlgorithmParameterException expected) {}
        if (keys().containsAlias(ALIAS)) return "generated early";
        gen.init(valid);
        SecretKey k = gen.generateKey();
        try { keys().getKey(ALIAS,new char[0]); return "unsupported password"; }
        catch (UnrecoverableKeyException expected) {}
        Cipher c = Cipher.getInstance(ALG);
        try { c.init(Cipher.DECRYPT_MODE,k); return "missing iv"; }
        catch (InvalidKeyException expected) {}
        try { c.init(Cipher.ENCRYPT_MODE,(Key)null); return "missing key"; }
        catch (InvalidKeyException expected) {}
        try { c.init(Cipher.ENCRYPT_MODE,generate("decrypt",KeyProperties.PURPOSE_DECRYPT)); return "decrypt only"; }
        catch (InvalidKeyException expected) {}
        try { c.init(Cipher.DECRYPT_MODE,generate("encrypt",KeyProperties.PURPOSE_ENCRYPT),
                new GCMParameterSpec(128,new byte[12])); return "encrypt only"; }
        catch (InvalidKeyException expected) {}
        c.init(Cipher.ENCRYPT_MODE,k);
        try { c.init(Cipher.ENCRYPT_MODE,k,new GCMParameterSpec(128,new byte[12])); return "caller iv"; }
        catch (InvalidAlgorithmParameterException expected) {}
        try { c.doFinal(new byte[]{7}); return "failed reinit"; }
        catch (IllegalStateException expected) {}
        try { c.init(Cipher.DECRYPT_MODE,k,new GCMParameterSpec(96,new byte[12])); return "short tag"; }
        catch (InvalidAlgorithmParameterException expected) {}
        try { c.init(Cipher.DECRYPT_MODE,k,new GCMParameterSpec(128,new byte[11])); return "short iv"; }
        catch (InvalidAlgorithmParameterException expected) {}
        try { new GCMParameterSpec(128,new byte[12],1,12); return "bad slice"; }
        catch (IllegalArgumentException expected) {}
        return "ok";
    }
}
class Exchange extends Probe {
    String probe() throws Exception {
        SecretKey k = (SecretKey)keys().getKey("x",null);
        byte[] clear = open(k,getString(0x7f010001));
        return seal(k,clear);
    }
}
class Encoding extends Probe {
    String probe() throws Exception {
        byte[] data = new byte[76];
        Arrays.fill(data,(byte)-1);
        String s = Base64.encodeToString(data,Base64.NO_WRAP);
        if (s.length()!=104 || s.charAt(0)!='/' || !s.endsWith("==") ||
            !Arrays.equals(data,Base64.decode(s,Base64.NO_WRAP))) return "invalid NO_WRAP";
        try { Base64.decode("A",Base64.NO_WRAP); return "bad encoding"; }
        catch (IllegalArgumentException expected) {}
        String u = Base64.encodeToString(data,Base64.URL_SAFE | Base64.NO_WRAP);
        if (!Arrays.equals(data,Base64.decode(u,Base64.URL_SAFE | Base64.NO_WRAP))) return "invalid URL_SAFE";
        try { Base64.encodeToString(data,0x10); return "ignored flags"; }
        catch (IllegalArgumentException expected) {}
        return "ok";
    }
}
`
const app = {bundle:'example.keys',revision:'a'.repeat(64),title:'Key probe'}
let dex
function run(activity,preferences,strings,identity=app) {
  dex ??= compileJava(source,26)
  return launch(dex,activity,preferences,strings,identity)
}
function launch(program,activity,preferences,strings,identity=app) {
  const labels = []
  const guest = openDex(program,{...identity,android:{activity,target:35}},
    {measure:(s,n)=>s.length*n/2,box(){},control(){},label:s=>labels.push(s)},strings,undefined,preferences)
  try {
    guest.connectivity(false,false)
    guest.configure(phone,false)
    guest.render()
    return labels.join('')
  } finally { guest.close() }
}

for (const activity of ['Probe','Gcm','Authentication','Remove','Reject','Encoding']) {
  test('D8 AndroidKeyStore '+activity,sdkTest,()=>assert.equal(run(activity),'ok'))
}
test('D8 reopens a sealed local message through encrypted, build-scoped app storage',sdkTest,async()=>{
  const profile = crypto.randomUUID(), notices = []
  async function reopen(activity,identity=app,tab=profile) {
    const prefs = await openDexPreferences(identity,message=>notices.push(message),tab)
    try {
      const result = run(activity,prefs,undefined,identity)
      assert.equal(await prefs.flush(),true)
      if (activity === 'Save') {
        assert.ok(prefs.snapshot?.length && prefs.keystore.snapshot?.length)
        const alias = Buffer.from('test-alias','utf16le')
        assert.ok(!Buffer.from(prefs.snapshot).includes(alias))
      }
      return result
    } finally { await prefs.dispose() }
  }
  assert.equal(await reopen('Save'),'saved')
  assert.equal(await reopen('Load'),'restored')
  assert.equal(await reopen('Absent',app,crypto.randomUUID()),'absent')
  assert.equal(await reopen('Absent',{...app,revision:'b'.repeat(64)}),'absent')
  assert.equal(await reopen('Absent',{...app,bundle:'example.other'}),'absent')
  assert.equal(await reopen('Remove'),'ok')
  assert.equal(await reopen('Absent'),'absent')
  assert.deepEqual(notices,[])
})

test('D8 also supports immediate in-memory restart and standalone ephemeral VMs',sdkTest,t=>{
  const preferences = memoryField()
  preferences.keystore = memoryField()
  t.after(()=>preferences.keystore.snapshot?.fill(0))
  assert.equal(run('Save',preferences),'saved')
  assert.equal(preferences.invalidated,0)
  assert.equal(preferences.keystore.invalidated,0)
  assert.ok(preferences.snapshot?.length && preferences.keystore.snapshot?.length)
  assert.equal(run('Load',preferences),'restored')
  assert.equal(run('Absent',preferences),'present')
  assert.equal(run('Absent',{...preferences,keystore:memoryField()}),'absent')
  assert.equal(run('Absent'),'absent')
  assert.equal(run('Remove',preferences),'ok')
  assert.equal(run('Absent',preferences),'absent')
})

test('D8 opens a Web Crypto envelope and reseals it with a new IV using Android NO_WRAP',sdkTest, async t=>{
  const {field,key} = await disposable(t)
  const message = crypto.getRandomValues(new Uint8Array(97))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const data = await crypto.subtle.encrypt({name:'AES-GCM',iv},key,message)
  const sealed = Buffer.concat([iv,new Uint8Array(data)]).toString('base64')
  const strings = new Map([[0x7f010001,sealed]])
  const encoded = run('Exchange',{...memoryField(),keystore:field},strings)
  const result = Buffer.from(encoded,'base64')
  assert.equal(result.length,message.length+28)
  assert.notDeepEqual(result.subarray(0,12),Buffer.from(iv))
  const clear = await crypto.subtle.decrypt({name:'AES-GCM',iv:result.subarray(0,12)},key,result.subarray(12))
  assert.deepEqual(new Uint8Array(clear),message)
})

test('software keystore commits are bounded, wipe temporary buffers and roll back failed changes',t=>{
  const field = memoryField(), oil = {bytes:new Uint8Array(64)}
  let reject = false, borrowed
  const store = androidKeyStore(oil,{save(bytes) {
    borrowed = bytes
    if (reject) throw new Error('Simulated storage failure')
    field.save(bytes)
  }})
  t.after(()=>{ store.close(); field.snapshot?.fill(0) })
  const alias = i=>String.fromCharCode(0xfeff,0xd800,i).padEnd(128,'🌿')
  const id = store.entry(alias(1),3)
  assert.ok(id)
  assert.ok(borrowed.every(b=>b===0))
  reject = true
  assert.equal(store.entry(alias(1),3),0)
  assert.ok(borrowed.every(b=>b===0))
  assert.equal(store.entry(alias(1),4),0)
  assert.equal(store.entry(alias(1),0),id)
  reject = false
  for (let i=2; i<=32; i++) assert.ok(store.entry(alias(i),1))
  assert.equal(field.snapshot.length,9282)
  assert.equal(store.entry(alias(33),3),0)
  assert.equal(store.entry(alias(33)+'x',3),0)
  assert.equal(store.entry(alias(2),4),1)
  assert.ok(store.entry(alias(33),2))
  const next = androidKeyStore(oil,field)
  t.after(next.close)
  assert.equal(field.invalidated,0)
  assert.equal(next.entry(alias(2),0),0)
  assert.equal(next.init(next.entry(alias(1),0),1,20),1)
  assert.equal(next.init(next.entry(alias(33),0),1,20),0)
  assert.equal(next.init(next.entry(alias(33),0),2,20),1)
})

test('a bad keystore record discards all aliases, including a previously valid prefix',async t=>{
  const {field} = await disposable(t)
  const valid = field.snapshot
  const duplicate = new Uint8Array(2+2*(valid.length-2))
  duplicate.set(valid)
  duplicate.set(valid.subarray(2),valid.length)
  duplicate[1] = 2
  const truncated = valid.slice(0,-1)
  const unknown = valid.slice()
  unknown[0]++
  const trailing = new Uint8Array(valid.length+1)
  trailing.set(valid)
  const purpose = valid.slice()
  purpose[2] = 7
  for (const snapshot of [truncated,unknown,duplicate,trailing,purpose]) {
    const storage = {...memoryField(),snapshot}
    const store = androidKeyStore({bytes:new Uint8Array(16)},storage)
    try {
      assert.equal(storage.invalidated,1)
      assert.equal(store.entry('x',0),0)
    } finally { store.close(); snapshot.fill(0) }
  }
})

test('D8 can initialize a cipher even when no byte array type occurs in the image',sdkTest,()=>{
  const image = compileJava(`
    import android.app.Activity;
    import android.os.Bundle;
    import android.widget.TextView;
    import android.security.keystore.KeyGenParameterSpec;
    import javax.crypto.*;
    public class Probe extends Activity {
        public void onCreate(Bundle state) {
            super.onCreate(state);
            TextView label = new TextView(this);
            try {
                KeyGenerator gen = KeyGenerator.getInstance("AES","AndroidKeyStore");
                gen.init(new KeyGenParameterSpec.Builder("local",3).setKeySize(256)
                    .setBlockModes("GCM").setEncryptionPaddings("NoPadding").build());
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.ENCRYPT_MODE,gen.generateKey());
                label.setText(cipher.getAlgorithm());
            } catch (Exception ex) { label.setText("failed"); }
            setContentView(label);
        }
    }
  `,26)
  assert.equal(launch(image,'Probe'),'AES/GCM/NoPadding')
})
