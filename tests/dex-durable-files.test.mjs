import assert from 'node:assert/strict'
import test from 'node:test'
import 'fake-indexeddb/auto'
import { openDex } from '../runtime/android/dex.mjs'
import { openDexPreferences } from '../web/dex-preferences.mjs'
import { openAppStorage } from '../web/storage.mjs'
import { compileJava, phone, sdkTest } from './dex-helpers.mjs'

const app = { bundle:'example.volume', revision:'3'.repeat(64), title:'Volume' }
const MiB = 1024*1024
const source = String.raw`
import android.app.Activity;
import android.app.Application;
import android.content.SharedPreferences;
import android.database.sqlite.*;
import android.graphics.ImageDecoder;
import android.os.Bundle;
import android.view.View;
import android.widget.Button;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

public abstract class Probe extends Activity implements View.OnClickListener {
    public static class Startup extends Application {
        static long size;
        static int mark, cached;
        public void onCreate() {
            super.onCreate();
            size = new File(getFilesDir(),"primary").length();
            cached = getCacheDir().list().length;
            mark = getSharedPreferences("state",0).getInt("mark",-1);
        }
    }
    static final int M = 1048576;
    Button button;
    abstract String run(File files, File primary) throws IOException;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        button = new Button(this);
        button.setAllCaps(false);
        button.setText("ready");
        button.setOnClickListener(this);
        setContentView(button);
    }
    public void onClick(View v) {
        try { button.setText(run(getFilesDir(),new File(getFilesDir(),"primary"))); }
        catch (IOException unexpected) { button.setText("unexpected I/O error"); }
    }
    boolean mark(int n) { return getSharedPreferences("state",0).edit().putInt("mark",n).commit(); }
    byte[] data() {
        byte[] data = new byte[866436];
        Arrays.fill(data,(byte)'z');
        byte[] intro = "PRIVATE-DURABLE-DATA".getBytes(StandardCharsets.UTF_8);
        System.arraycopy(intro,0,data,0,intro.length);
        byte[] text = "🌐雪\0©".getBytes(StandardCharsets.UTF_8);
        System.arraycopy(text,0,data,8191,text.length);
        return data;
    }
}

class Save extends Probe {
    String run(File files, File primary) throws IOException {
        try (FileOutputStream out = new FileOutputStream(new File(getCacheDir(),"PRIVATE-CACHE-NAME"))) {
            out.write("PRIVATE-CACHE-DATA".getBytes(StandardCharsets.UTF_8));
        }
        File tmp = new File(files,"primary.tmp");
        byte[] data = data();
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            for (int i=0; i<data.length; i+=8192) out.write(data,i,Math.min(8192,data.length-i));
        }
        if (!tmp.setLastModified(1701234567890L) || !tmp.renameTo(primary) || !primary.setReadOnly()) return "rename";
        File directory = new File(getNoBackupFilesDir(),"nested/雪");
        if (!directory.mkdirs()) return "directory";
        try (FileOutputStream out = new FileOutputStream(new File(directory,"another"))) {
            byte[] chunk = new byte[M];
            chunk[0] = 28;
            chunk[M-1] = -1;
            out.write(chunk);
            out.write(chunk);
            out.write(new byte[]{2,3,4,5,6});
            out.getFD().sync();
        }
        SQLiteDatabase db = openOrCreateDatabase("state.db",0,null);
        db.execSQL("CREATE TABLE demo(n INTEGER)");
        db.execSQL("INSERT INTO demo VALUES (42)");
        db.close();
        return mark(17) ? "ok" : "commit";
    }
}
class Reload extends Probe {
    String run(File files, File primary) throws IOException {
        if (Startup.mark!=17 || Startup.size!=866436 || Startup.cached!=0) return "startup";
        if (primary.canWrite() || primary.lastModified()!=1701234567890L ||
            new File(files,"primary.tmp").exists()) return "metadata";
        StringWriter writer = new StringWriter();
        try (Reader in = new InputStreamReader(new FileInputStream(primary),StandardCharsets.UTF_8)) {
            char[] buffer = new char[8192];
            int n;
            while ((n=in.read(buffer))!=-1) writer.write(buffer,0,n);
        }
        if (!writer.toString().equals(new String(data(),StandardCharsets.UTF_8))) return "reader";
        File other = new File(getNoBackupFilesDir(),"nested/雪/another");
        try (FileInputStream in = new FileInputStream(other)) {
            if (in.available()!=2*M+5 || in.read()!=28 || in.skip(M-2)!=M-2 || in.read()!=255 ||
                in.read()!=28 || in.skip(M-2)!=M-2 || in.read()!=255 ||
                in.read()!=2 || in.skip(3)!=3 || in.read()!=6 || in.read()!=-1) return "payload";
        }
        SQLiteDatabase db = openOrCreateDatabase("state.db",0,null);
        if (db.getMaximumSize()>4194304 || db.compileStatement("SELECT n FROM demo").simpleQueryForLong()!=42) return "database";
        db.close();
        return "ok";
    }
}
class Empty extends Probe {
    String run(File files, File primary) {
        return Startup.mark==-1 && Startup.size==0 && Startup.cached==0 && files.list().length==0 && mark(2)
            ? "ok" : "partial";
    }
}
class ManyKeys extends Probe {
    String run(File files, File primary) throws IOException {
        SharedPreferences p = getSharedPreferences("other",0);
        int base = p.getInt("count",0);
        SharedPreferences.Editor edit = p.edit();
        if (base==0) {
            try (FileOutputStream out = new FileOutputStream(primary)) { out.write(new byte[300001]); }
            // Exercise Java hash collisions and the distinct null and empty keys.
            edit.putInt("Aa",11).putInt("BB",12).putInt(null,13).putInt("",14);
            if (!mark(17)) return "mark";
        }
        for (int i=0; i<100; i++) edit.putInt("key"+(base+i),base+i);
        return edit.putInt("count",base+100).commit() ? "ok" : "keys";
    }
}
class ReadManyKeys extends Probe {
    String run(File files, File primary) {
        SharedPreferences p = getSharedPreferences("other",0);
        if (Startup.size!=300001 || Startup.mark!=17 || p.getInt("count",0)!=3000 ||
            p.getAll().size()!=3005 || p.getInt("key0",-1)!=0 || p.getInt("key2999",-1)!=2999) return "missing";
        if (p.getInt("Aa",0)!=11 || p.getInt("BB",0)!=12 || p.getInt(null,0)!=13 || p.getInt("",0)!=14)
            return "collision";
        return "ok";
    }
}
class ReadDenseKeys extends Probe {
    String run(File files, File primary) {
        SharedPreferences p = getSharedPreferences("state",0);
        return Startup.size==262145 && Startup.mark==17 && p.getAll().size()==32000 &&
            p.getInt("0",-1)==0 && p.getInt("oou",-1)==31998 && mark(17) ? "ok" : "dense";
    }
}
class RejectEdit extends Probe {
    String run(File files, File primary) throws IOException {
        try (FileOutputStream out = new FileOutputStream(primary)) { out.write(new byte[300001]); }
        SharedPreferences p = getSharedPreferences("state",0);
        if (!p.edit().putInt("mark",17).putInt("keep",42).commit()) return "initial";
        String over = new String(new byte[65536], StandardCharsets.UTF_8);
        if (p.edit().putString("bad",over).remove("keep").putInt("mark",99).commit()) return "long value";
        p.edit().clear().putInt(over,1).apply();
        String legal = over.substring(1);
        SharedPreferences.Editor edit = p.edit();
        for (int i=0; i<9; i++) edit.putString("large"+i,legal);
        if (edit.commit()) return "metadata";
        return p.getInt("mark",0)==17 && p.getInt("keep",0)==42 && p.getAll().size()==2 ? "ok" : "partial";
    }
}
class ContinueAfterReject extends RejectEdit {
    String run(File files, File primary) throws IOException {
        String check = super.run(files,primary);
        if (!"ok".equals(check)) return check;
        if (!getSharedPreferences("other",0).edit().putInt("new",23).commit()) return "other";
        try (FileOutputStream out = new FileOutputStream(new File(files,"later"))) { out.write(59); }
        return "ok";
    }
}
class ReadAccepted extends Probe {
    String run(File files, File primary) throws IOException {
        SharedPreferences p = getSharedPreferences("state",0);
        return Startup.mark==17 && Startup.size==300001 && p.getInt("keep",0)==42 &&
            p.getAll().size()==2 ? "ok" : "previous";
    }
}
class ReadContinued extends ReadAccepted {
    String run(File files, File primary) throws IOException {
        if (getSharedPreferences("other",0).getInt("new",0)!=23) return "other";
        try (FileInputStream in = new FileInputStream(new File(files,"later"))) {
            if (in.read()!=59 || in.read()!=-1) return "later";
        }
        return super.run(files,primary);
    }
}
class Frozen extends Probe {
    String run(File files, File primary) throws IOException {
        try (FileOutputStream edit = new FileOutputStream(primary);
             FileOutputStream out = new FileOutputStream(primary)) {
            byte[] data = new byte[262145];
            data[0] = 12;
            data[data.length-1] = 42;
            out.write(data);
            out.flush();
            edit.write(100);
            edit.flush();
            out.write(14);
            out.flush();
            out.write(15);
            out.flush();
        }
        try (FileOutputStream truncate = new FileOutputStream(primary)) { truncate.write(77); }
        return "ok";
    }
}
class Tiny extends Probe {
    String run(File files, File primary) throws IOException {
        try (FileInputStream in = new FileInputStream(primary)) {
            return Startup.size==1 && in.read()==77 && in.read()==-1 ? "ok" : "tiny";
        }
    }
}
class Replace extends Probe {
    String run(File files, File primary) throws IOException {
        File tmp = new File(files,"tmp");
        byte[] chunk = new byte[M];
        chunk[0] = 9;
        try (FileOutputStream out = new FileOutputStream(primary)) {
            for (int i=0; i<6; i++) out.write(chunk);
        }
        FileInputStream prior = new FileInputStream(primary);
        FileOutputStream append = new FileOutputStream(primary,true);
        chunk[0] = 19;
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write(chunk);
            out.write(new byte[]{8,7,6});
        }
        if (!tmp.renameTo(primary)) return "replace";
        append.write(chunk,0,M-3);
        try { append.write(1); return "oversize"; } catch (IOException expected) {}
        append.close();
        if (files.getFreeSpace()!=0 || !mark(17) || prior.read()!=9 ||
            prior.skip(6L*M-1)!=6L*M-1 || prior.read()!=19) return "old";
        prior.close();
        return files.getFreeSpace()==7L*M-4096 ? "ok" : "release";
    }
}
class Reopen extends Probe {
    String run(File files, File primary) throws IOException {
        if (Startup.mark!=17 || Startup.size!=M+3 || files.list().length!=1) return "snapshot";
        try (FileInputStream in = new FileInputStream(primary)) {
            return in.read()==19 && in.skip(M+1)==M+1 && in.read()==6 && in.read()==-1 ? "ok" : "bytes";
        }
    }
}
class NearlyFull extends Probe {
    String run(File files, File primary) throws IOException {
        if (Startup.size!=9 || Startup.mark!=17 || !mark(18)) return "v3";
        try (FileOutputStream out = new FileOutputStream(primary)) { out.write(77); }
        return "ok";
    }
}
class Full extends Probe {
    String run(File files, File primary) throws IOException {
        if (Startup.size!=8L*M || Startup.mark!=17 || files.getFreeSpace()!=0) return "quota";
        try (FileInputStream in = new FileInputStream(primary)) {
            if (in.read()!=3 || in.skip(8L*M-2)!=8L*M-2 || in.read()!=249 || in.read()!=-1) return "bounds";
        }
        try (FileOutputStream out = new FileOutputStream(primary,true)) {
            try { out.write(99); return "overflow"; } catch (IOException expected) {}
        }
        try { SQLiteDatabase.openOrCreateDatabase(primary,null); return "database"; } catch (SQLiteException expected) {}
        try { ImageDecoder.decodeBitmap(ImageDecoder.createSource(primary)); return "image"; } catch (IOException expected) {}
        return mark(18) ? "ok" : "save";
    }
}
`

let dex
function run(activity, preferences, clicks=1) {
  dex ??= compileJava(source,31)
  let point
  const labels = []
  const guest = openDex(dex,{...app,android:{activity,application:'Probe$Startup',target:35}},{
    measure:(text,size)=>text.length*size/2, box(){}, label:text=>labels.push(text),
    control(id,label,x,y,w,h){point=[x+w/2,y+h/2]},
  },undefined,undefined,preferences)
  try {
    guest.connectivity(false,false)
    guest.configure(phone,false)
    guest.render()
    assert.deepEqual(labels,['ready'])
    for (let i=0; i<clicks; i++) {
      labels.length=0
      guest.pointer(0,...point)
      guest.pointer(1,...point)
      guest.render()
      assert.deepEqual(labels,['ok'],activity)
    }
  } finally { guest.destroy() }
}

function memory(snapshot) {
  return {
    snapshot, invalidated:false,
    save(bytes) { this.snapshot=Uint8Array.from(bytes) },
    invalid() { this.invalidated=true },
  }
}

test('thousands of committed keys reload alongside a durable file and duplicate records are still rejected',sdkTest,async()=>{
  const profile=crypto.randomUUID(), notices=[]
  const open=()=>openDexPreferences(app,s=>notices.push(s),profile)
  const prefs=await open()
  run('ManyKeys',prefs,30)
  await prefs.dispose()
  const cold=await open()
  assert.equal(cold.snapshot[0],3)
  run('ReadManyKeys',cold)
  for (const [from,to] of [['BB','Aa'],['other','state']]) {
    const damaged=Buffer.from(cold.snapshot)
    const at=damaged.indexOf(from,0,'utf16le')
    assert.ok(at>0)
    damaged.write(to,at,'utf16le')
    const disk=memory(damaged)
    run('Empty',disk)
    assert.equal(disk.invalidated,true)
  }
  await cold.dispose()
  assert.deepEqual(notices,[])
})

test('an oversized edit leaves the prior commit pending and permits unrelated file and preference writes',sdkTest,async()=>{
  for (const [save,read] of [['RejectEdit','ReadAccepted'],['ContinueAfterReject','ReadContinued']]) {
    const profile=crypto.randomUUID(), notices=[]
    const open=()=>openDexPreferences(app,s=>notices.push(s),profile)
    const prefs=await open()
    run(save,prefs)
    assert.equal(await prefs.flush(),true)
    await prefs.dispose()
    const cold=await open()
    run(read,cold)
    await cold.dispose()
    assert.deepEqual(notices,[])
  }
})

test('disposal drains the last accepted snapshot and ignores late eager and deferred saves',async()=>{
  for (const late of [prefs=>prefs.save(Uint8Array.of(1)),prefs=>prefs.saveDeferred(()=>Uint8Array.of(2))]) {
    const profile=crypto.randomUUID()
    const prefs=await openDexPreferences(app,undefined,profile)
    const accepted=Uint8Array.from(record().bytes)
    prefs.saveDeferred(()=>accepted)
    const closing=prefs.dispose()
    late(prefs)
    await closing
    late(prefs)
    assert.equal(prefs.snapshot,undefined)
    const cold=await openDexPreferences(app,undefined,profile)
    assert.deepEqual(cold.snapshot,accepted)
    await cold.dispose()
  }
})

test('deferred app file snapshots retain exact prefixes across overwrites, append, truncate and VM disposal',sdkTest,()=>{
  const disk=memory(), saved=[]
  disk.saveDeferred=assemble=>saved.push(assemble)
  run('Frozen',disk)
  assert.equal(saved.length,4)
  for (const [i,assemble] of saved.entries()) {
    const bytes=Buffer.from(assemble()), size=Number(bytes.readBigUInt64LE(8))
    assert.equal(bytes[0],3)
    assert.equal(size,262145+Math.max(0,i-1))
    assert.equal(bytes.at(-size),i===0?12:100)
    assert.equal(bytes.at(-1),[42,42,14,15][i])
  }
  assert.equal(disk.snapshot[0],2)
  run('Tiny',disk)
  assert.equal(disk.invalidated,false)
})

test('replaced but open inodes stay charged and never enter the byte-only v3 snapshot',sdkTest,()=>{
  const disk=memory()
  run('Replace',disk)
  const bytes=Buffer.from(disk.snapshot)
  assert.equal(bytes[0],3)
  assert.equal(bytes.readBigUInt64LE(8),BigInt(MiB+3))
  assert.ok(bytes.length<MiB+1024)
  run('Reopen',disk)
  assert.equal(disk.invalidated,false)
})

// Inspect the actual IndexedDB row, independently of the storage decoder.
async function sealedRecord(profile) {
  const identity=JSON.stringify([profile,app.bundle,app.revision])
  const scope=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(identity))
  const db=await new Promise((resolve,reject)=>{
    const req=indexedDB.open('web-sim-state',1)
    req.onsuccess=()=>resolve(req.result)
    req.onerror=()=>reject(req.error)
  })
  try {
    return await new Promise((resolve,reject)=>{
      const tx=db.transaction('guest','readonly')
      const store=tx.objectStore('guest')
      const row=store.get([scope,'dexPreferences'])
      const keys=store.getAllKeys(IDBKeyRange.bound([scope],[scope,[]]))
      tx.oncomplete=()=>resolve({row:row.result,fields:keys.result.map(([,name])=>name)})
      tx.onabort=()=>reject(tx.error)
    })
  } finally {db.close()}
}

test('encrypted v3 restores multiple files, SQLite and preferences before offline application startup',sdkTest,async()=>{
  const profile=crypto.randomUUID(), notices=[]
  const open=(identity=app,tab=profile)=>openDexPreferences(identity,s=>notices.push(s),tab)
  const disk=await open(), defer=disk.saveDeferred
  let scheduled=0, assembled=0
  disk.saveDeferred=assemble=>{
    scheduled++
    defer(()=>{assembled++; return assemble()})
  }
  run('Save',disk)
  assert.ok(scheduled>3)
  assert.equal(assembled,0)
  // Immediate restart while the encrypted write is still queued.
  run('Reload',disk)
  assert.equal(assembled,1)
  assert.equal(await disk.flush(),true)
  assert.equal(assembled,1)
  const bytes=Buffer.from(disk.snapshot)
  const size=Number(bytes.readBigUInt64LE(8))
  assert.equal(bytes[0],3)
  assert.ok(size>2*MiB+866441 && size<3*MiB)
  assert.equal((bytes.length-size)%8,0)
  assert.equal(bytes.length%8,1)
  assert.equal(bytes.includes('PRIVATE-CACHE'),false)
  assert.equal(bytes.includes('PRIVATE-CACHE',0,'utf16le'),false)
  assert.ok(bytes.includes('PRIVATE-DURABLE-DATA'))
  assert.ok(bytes.includes('SQLite format 3\0'))
  const {fields,row}=await sealedRecord(profile)
  assert.deepEqual(fields,['','dexPreferences'])
  assert.equal(row.iv.length,12)
  assert.ok(row.data.byteLength>bytes.length)
  assert.equal(Buffer.from(row.data).includes('PRIVATE-DURABLE-DATA'),false)
  await disk.dispose()
  for (const other of [await open(app,crypto.randomUUID()),await open({...app,bundle:'example.other'}),
    await open({...app,revision:'7'.repeat(64)})]) {
    assert.equal(other.snapshot,undefined)
    await other.dispose()
  }
  const cold=await open()
  assert.ok(bytes.equals(cold.snapshot))
  run('Reload',cold)
  await cold.dispose()
  assert.deepEqual(notices,[])
})

// Build a v3 snapshot independently of the runtime. At the upper limit,
// eight legal preference strings fill the metadata arena exactly.
function record(size=262145,full=false,keys=0) {
  const header=Buffer.alloc(MiB)
  let cursor=0
  function word(value) {
    const at=cursor
    cursor=header.writeBigUInt64LE(BigInt(value),cursor)
    return at
  }
  function string(text) {
    word(text.length)
    const at=cursor
    header.write(text,cursor,'utf16le')
    cursor+=8*Math.ceil(text.length/4)
    return at
  }
  word(3)
  word(size)
  word(1)
  string('state')
  word((full?9:1)+keys)
  string('mark')
  word(1)
  word(17)
  for (let i=0;i<keys;i++) {
    string(i.toString(36))
    word(1)
    word(i)
  }
  const pads=[]
  if (full) for (let i=0;i<8;i++) {
    string('p'+i)
    word(5)
    pads.push(word(0))
  }
  const tree=cursor
  const owner=string(app.bundle)
  word(15)
  word(1)
  const count=word(2)
  word(0)
  const directory=string('files')
  word(15)
  word(1)
  word(0)
  const parent=word(1)
  const name=string('primary')
  const flags=word(6)
  word(1)
  const length=word(size)
  let metadata=header.subarray(0,cursor)
  if (full) {
    const chunks=[]
    let position=0, left=MiB-cursor
    for (const slot of pads) {
      const n=Math.min(65532*2,left)
      header.writeBigUInt64LE(BigInt(n/2),slot)
      chunks.push(header.subarray(position,slot+8),Buffer.alloc(n,65))
      left-=n
      position=slot+8
    }
    assert.equal(position,tree)
    assert.equal(left,0)
    metadata=Buffer.concat([...chunks,metadata.subarray(tree)])
  }
  const payload=Buffer.alloc(size)
  payload[0]=3
  payload[size-1]=249
  return {bytes:Buffer.concat([metadata,payload]),owner,count,directory,parent,name,flags,length}
}

test('32,000 preferences with short base-36 keys survive restore and reserialization within the normal budget',sdkTest,()=>{
  const disk=memory(record(262145,false,31999).bytes)
  run('ReadDenseKeys',disk)
  run('ReadDenseKeys',disk)
  assert.equal(disk.invalidated,false)
})

test('a full 8 MiB volume plus 1 MiB of metadata survives an encrypted read and update',sdkTest,async()=>{
  const profile=crypto.randomUUID(), notices=[]
  const {bytes}=record(8*MiB,true)
  assert.equal(bytes.length,9*MiB)
  const store=await openAppStorage(profile,app)
  await store.save({dexPreferences:Uint8Array.from(bytes)})
  const prefs=await openDexPreferences(app,s=>notices.push(s),profile)
  run('Full',prefs)
  assert.equal(await prefs.flush(),true)
  assert.equal(prefs.snapshot.length,9*MiB)
  assert.ok(!bytes.equals(prefs.snapshot))
  assert.ok(bytes.subarray(MiB).equals(prefs.snapshot.subarray(MiB)))
  const saved=await store.load(['dexPreferences'])
  assert.ok(Buffer.from(prefs.snapshot).equals(saved.dexPreferences))
  await prefs.dispose()
  assert.deepEqual(notices,[])
})

test('the encrypted bridge rejects one byte past 9 MiB before passing data to a VM',async()=>{
  const profile=crypto.randomUUID(), notices=[]
  const store=await openAppStorage(profile,app)
  const over=new Uint8Array(9*MiB+1)
  over[0]=3
  over[over.length-1]=101
  await store.save({dexPreferences:over})
  const prefs=await openDexPreferences(app,s=>notices.push(s),profile)
  assert.equal(prefs.snapshot,undefined)
  assert.equal(notices.length,1)
  prefs.save(Uint8Array.of(1))
  assert.equal(await prefs.flush(),false)
  assert.deepEqual((await store.load(['dexPreferences'])).dexPreferences,over)
  await prefs.dispose()
})

test('a large preference store uses v3 only while the padded v2 file data would overflow',sdkTest,()=>{
  const disk=memory(record(9,true).bytes), sizes=[]
  disk.save=bytes=>{
    disk.snapshot=Uint8Array.from(bytes)
    sizes.push([bytes[0],bytes.length])
  }
  run('NearlyFull',disk)
  assert.deepEqual(sizes,[[3,MiB+9],[2,MiB]])
  run('Tiny',disk)
  assert.equal(disk.invalidated,false)
})

test('invalid v3 lengths, metadata, tree and reserved cache names cannot expose partial state',sdkTest,()=>{
  const {bytes,owner,count,directory,parent,name,flags,length}=record()
  const change=(at,n)=>{const data=Buffer.from(bytes);data.writeBigUInt64LE(BigInt(n),at);return data}
  const rename=(at,text)=>{const data=Buffer.from(bytes);data.write(text,at,'utf16le');return data}
  for (const source of [
    bytes.subarray(0,-1),bytes.subarray(0,-8),Buffer.concat([bytes,Buffer.alloc(8)]),
    change(0,4),change(8,0),change(8,262144),change(8,262153),change(8,8*MiB+1),
    change(length,262144),change(length,262146),change(length,2n**64n-1n),change(count,513),
    rename(owner,'other'),rename(directory,'cache'),rename(name,'x/y'),change(flags,15),change(parent,2),
    record(8,true).bytes,record(262144).bytes,Buffer.alloc(9*MiB+1),
  ]) {
    const disk=memory(source)
    run('Empty',disk)
    assert.equal(disk.invalidated,true)
  }
})

test('a damaged encrypted file record stays intact when the guest writes to temporary fallback state',sdkTest,async()=>{
  const profile=crypto.randomUUID(), notices=[]
  const store=await openAppStorage(profile,app)
  const {bytes}=record()
  const damaged=Uint8Array.from(bytes.subarray(0,-1))
  await store.save({dexPreferences:damaged})
  const prefs=await openDexPreferences(app,s=>notices.push(s),profile)
  run('Empty',prefs)
  assert.equal(await prefs.flush(),false)
  assert.equal(notices.length,1)
  assert.deepEqual((await store.load(['dexPreferences'])).dexPreferences,damaged)
  await prefs.dispose()
})
