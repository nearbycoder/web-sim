import assert from 'node:assert/strict'
import test from 'node:test'
import { openDex } from '../runtime/android/dex.mjs'
import { compileJava, phone, sdkTest } from './dex-helpers.mjs'

// Real javac/D8 callers. Run the large transfers from a button event so
// they use the normal interactive budget, independently of app startup.
const source = String.raw`
import android.app.Activity;
import android.os.Bundle;
import android.os.StatFs;
import android.view.View;
import android.widget.Button;
import android.database.sqlite.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.Arrays;

public abstract class Probe extends Activity implements View.OnClickListener {
    Button button;
    int step;
    abstract String run(File cache, int step) throws IOException;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        button = new Button(this);
        button.setAllCaps(false);
        button.setText("ready");
        button.setOnClickListener(this);
        setContentView(button);
    }
    public void onClick(View v) {
        try { button.setText(run(getCacheDir(),step++)); }
        catch (IOException unexpected) { button.setText("unexpected I/O error"); }
    }
    void fillDurable(File file) throws IOException {
        byte[] chunk = new byte[1048576];
        try (FileOutputStream out = new FileOutputStream(file)) {
            for (int i=0; i<8; i++) out.write(chunk);
        }
    }
    void write(File file, byte[] data) throws IOException {
        try (FileOutputStream out = new FileOutputStream(file)) { out.write(data); }
    }
}

class UnicodeFile extends Probe {
    String run(File cache, int step) throws IOException {
        File dir = new File(cache,"feed/雪");
        if (!dir.mkdirs()) return "mkdirs";
        File tmp = new File(dir,"items.json.tmp"), file = new File(dir,"items.json");
        String line = "hë雪🙂";
        byte[] row = (line+"\n").getBytes(StandardCharsets.UTF_8);
        byte[] data = new byte[866436]; // 78,767 lines, no trailing newline
        System.arraycopy(row,0,data,0,row.length);
        for (int i=row.length; i<data.length; i*=2)
            System.arraycopy(data,0,data,i,Math.min(i,data.length-i));
        write(tmp,data);
        if (!tmp.setLastModified(1701234567890L) || !tmp.renameTo(file) || tmp.exists()) return "rename";
        if (file.length()!=data.length || file.lastModified()!=1701234567890L) return "metadata";
        byte[] result = new byte[data.length];
        try (FileInputStream in = new FileInputStream(file.getPath())) {
            if (in.available()!=data.length || in.read(result)!=data.length || in.read()!=-1 ||
                in.read(result,1,0)!=0 || !Arrays.equals(result,data)) return "bytes";
        }
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(new FileInputStream(file),"UTF-8"))) {
            if (!line.equals(reader.readLine())) return "line";
            int units = line.length()+1, n;
            char[] buffer = new char[8191];
            while ((n=reader.read(buffer))!=-1) units += n;
            if (units!=78767*6-1) return "utf16";
        }
        return file.delete() && dir.delete() && cache.getFreeSpace()==cache.getTotalSpace() ? "ok" : "delete";
    }
}

class Replace extends Probe {
    String run(File cache, int step) throws IOException {
        File dst = new File(cache,"live"), tmp = File.createTempFile("new",null);
        if (!tmp.getParentFile().equals(cache)) return "tmp";
        write(dst,new byte[]{10,11});
        FileInputStream prior = new FileInputStream(dst);
        FileOutputStream append = new FileOutputStream(dst,true);
        FileDescriptor fd = append.getFD();
        FileOutputStream out = new FileOutputStream(tmp);
        out.write(new byte[]{9,1,2,-1,9},1,3);
        try { out.write(new byte[3],-1,2); return "bounds"; } catch (IndexOutOfBoundsException expected) {}
        File dir = new File(cache,"nonempty");
        if (!dir.mkdir() || !new File(dir,"item").createNewFile() || tmp.renameTo(dir) || !tmp.exists()) return "conflict";
        if (!tmp.renameTo(dst) || tmp.exists() || !dst.renameTo(dst)) return "replace";
        out.write(4);
        out.close();
        if (prior.read()!=10 || append.getChannel().position()!=2) return "position";
        append.write(12);
        append.getFD().sync();
        if (!fd.valid() || prior.read()!=11 || prior.read()!=12 || prior.read()!=-1) return "old";
        append.close();
        append.close();
        if (fd.valid()) return "descriptor";
        try { fd.sync(); return "sync"; } catch (IOException expected) {}
        try { append.write(5); return "write closed"; } catch (IOException expected) {}
        FileInputStream current = new FileInputStream(dst);
        if (current.available()!=4 || current.skip(1)!=1 || !dst.delete() || dst.exists()) return "unlink";
        byte[] bytes = new byte[5];
        if (current.read(bytes,1,4)!=3 || bytes[0]!=0 || bytes[1]!=2 || bytes[2]!=-1 ||
            bytes[3]!=4 || bytes[4]!=0 || current.read()!=-1) return "new";
        current.close();
        if (cache.getFreeSpace()==cache.getTotalSpace()) return "orphan";
        prior.close();
        if (cache.getFreeSpace()!=cache.getTotalSpace()) return "last close";
        return "ok";
    }
}

class Wrappers extends Probe {
    String run(File cache, int step) throws IOException {
        File file = new File(cache,"journal");
        FileOutputStream raw = new FileOutputStream(file);
        DataOutputStream data = new DataOutputStream(raw);
        byte[] block = new byte[300000];
        block[2] = -128;
        block[299998] = -1;
        data.writeInt(0x12345678);
        data.writeUTF("é\0漢");
        try { data.write(block,1,block.length); return "write range"; } catch (IndexOutOfBoundsException expected) {}
        data.write(block,2,299997);
        data.flush();
        data.close();
        if (raw.getFD().valid()) return "writer";
        FileInputStream original = new FileInputStream(file);
        DataInputStream in = new DataInputStream(new BufferedInputStream(original));
        if (!file.delete() || in.readInt()!=0x12345678 || !"é\0漢".equals(in.readUTF())) return "header";
        byte[] target = new byte[300001];
        try { in.readFully(target,-1,3); return "read range"; } catch (IndexOutOfBoundsException expected) {}
        in.readFully(target,3,299997);
        if (target[3]!=-128 || target[299999]!=-1 || target[300000]!=0) return "payload";
        try { in.readFully(target); return "eof"; } catch (EOFException expected) {}
        in.close();
        in.close();
        if (original.getFD().valid() || cache.getFreeSpace()!=cache.getTotalSpace()) return "reader";
        FileOutputStream first = new FileOutputStream(file);
        first.write(new byte[]{1,2,3,4});
        write(file,new byte[]{9});
        first.write(5);
        first.close();
        try (FileInputStream stream = new FileInputStream(file)) {
            if (stream.read()!=9 || stream.read()!=0 || stream.read()!=0 || stream.read()!=0 ||
                stream.read()!=5 || stream.read()!=-1) return "truncate";
        }
        return "ok";
    }
}

class Quotas extends Probe {
    String run(File cache, int step) throws IOException {
        File durable = new File(getFilesDir(),"ordinary");
        fillDurable(durable);
        long cap = cache.getTotalSpace();
        StatFs stat = new StatFs(cache.getPath());
        if (cap!=16777216L || stat.getTotalBytes()!=cap || stat.getAvailableBytes()!=cap ||
            durable.getTotalSpace()!=8388608L || durable.getFreeSpace()!=0) return "volumes";
        File a = new File(cache,"a"), b = new File(cache,"b");
        byte[] chunk = new byte[1048576];
        chunk[chunk.length-1] = 69;
        FileOutputStream live = new FileOutputStream(a);
        for (int i=0; i<15; i++) live.write(chunk);
        FileOutputStream tail = new FileOutputStream(b);
        tail.write(chunk,0,chunk.length-1);
        try { tail.write(chunk,0,2); return "partial"; } catch (IOException expected) {}
        if (b.length()!=chunk.length-1) return "changed";
        tail.write(99);
        if (cache.getUsableSpace()!=0 || stat.getFreeBytes()!=cap) return "live";
        stat.restat(b.getPath());
        if (stat.getFreeBytes()!=0 || stat.getBlockCountLong()*stat.getBlockSizeLong()!=cap) return "stat";
        if (!a.delete() || a.exists()) return "unlink";
        try { tail.write(1); return "orphan quota"; } catch (IOException expected) {}
        live.getChannel().close();
        if (cache.getFreeSpace()!=cap-chunk.length) return "release";
        tail.write(77);
        tail.close();
        try (FileInputStream in = new FileInputStream(b)) {
            if (in.skip(chunk.length-1)!=chunk.length-1 || in.read()!=99 || in.read()!=77) return "retry";
        }
        if (b.renameTo(durable) || durable.renameTo(b) || !b.exists() || durable.length()!=8388608L) return "cross-volume";
        try (FileOutputStream out = new FileOutputStream(durable,true)) {
            try { out.write(1); return "persistent quota"; } catch (IOException expected) {}
        }
        return b.delete() && cache.getFreeSpace()==cap && durable.getFreeSpace()==0 ? "ok" : "independent";
    }
}

class Names extends Probe {
    String run(File cache, int step) throws IOException {
        File dir = new File(cache,"parent/./child");
        if (!dir.mkdirs() || cache.delete() || cache.renameTo(new File(getDataDir(),"other"))) return "mount";
        File tmp = new File(dir,"temp");
        write(tmp,new byte[]{65});
        File file = new File(cache,"parent/entry");
        write(file,new byte[]{66});
        FileInputStream old = new FileInputStream(file);
        Files.move(tmp.toPath(),file.toPath(),StandardCopyOption.ATOMIC_MOVE,StandardCopyOption.REPLACE_EXISTING);
        if (tmp.exists() || old.read()!=66 || Files.size(file.toPath())!=1) return "nio";
        old.close();
        File moved = new File(cache,"moved");
        if (!file.getParentFile().renameTo(moved) || file.exists() || !new File(moved,"entry").exists()) return "tree";
        if (new File(cache,"missing/../moved").exists() || new File(cache,"bad\0file").mkdirs() ||
            new File(cache,"../../elsewhere/cache/x").mkdirs() || new File("/tmp/x").mkdirs()) return "path";
        if (!cache.setWritable(false) || new File(cache,"forbidden").mkdir() || !cache.setWritable(true)) return "permission";
        File escape = new File(cache,"../files/under-quota");
        fillDurable(escape);
        if (escape.getTotalSpace()!=8388608L || cache.getFreeSpace()==0) return "parent";
        try (FileOutputStream out = new FileOutputStream(escape,true)) {
            try { out.write(1); return "alias"; } catch (IOException expected) {}
        }
        return "ok";
    }
}

class EntryQuota extends Probe {
    String run(File cache, int step) throws IOException {
        for (int i=0; i<512; i++) if (!new File(cache,"file"+i).createNewFile()) return "early";
        File extra = new File(cache,"extra"), first = new File(cache,"file0");
        if (cache.list().length!=512 || extra.mkdir() || !new File(getFilesDir(),"unrelated").createNewFile()) return "limit";
        FileOutputStream out = new FileOutputStream(first);
        if (!first.delete() || extra.mkdir()) return "open";
        out.write(7);
        out.close();
        return extra.mkdir() && cache.getFreeSpace()==cache.getTotalSpace() ? "ok" : "reuse";
    }
}

class Collect extends Probe {
    FileInputStream in;
    FileOutputStream out;
    String run(File cache, int step) throws IOException {
        File file = new File(cache,"held");
        if (step==0) {
            out = new FileOutputStream(file);
            in = new FileInputStream(file);
            if (!file.delete()) return "delete";
        }
        if (step==12) {
            in.close();
            out.close();
            return cache.getTotalSpace()==cache.getFreeSpace() ? "done" : "leak";
        }
        out.write(step+1);
        if (in.read()!=step+1 || in.read()!=-1) return "lost";
        if (cache.getFreeSpace()!=cache.getTotalSpace()-4096) return step + "/" + (cache.getTotalSpace()-cache.getFreeSpace());
        FileOutputStream lost = new FileOutputStream(file);
        // Abandon an open handle after allocating enough live input
        // to trigger a collection at this event boundary.
        lost.write(new byte[262144]);
        if (!file.delete()) return "orphan";
        return "ok";
    }
}

class Concurrent extends Probe {
    static boolean created;
    String run(File cache, int step) throws IOException {
        File file = new File(cache,"same");
        if (!created) {
            if (file.exists()) return "shared";
            created = true;
            write(file,new byte[]{42});
            return "created";
        }
        try (FileInputStream in = new FileInputStream(file)) {
            return in.read()==42 && file.delete() ? "deleted" : "wrong";
        }
    }
}

class Save extends Probe {
    String run(File cache, int step) throws IOException {
        File dir = new File(cache,"PRIVATE-CACHE-DIRECTORY");
        dir.mkdirs();
        File tmp = new File(dir,"PRIVATE-CACHE-NAME");
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write("PRIVATE-CACHE-PAYLOAD".getBytes(StandardCharsets.UTF_8));
            out.write(new byte[866436]);
            out.getFD().sync();
        }
        if (!getSharedPreferences("test",0).edit().putInt("mark",88).commit()) return "pref";
        write(new File(getFilesDir(),"kept"),new byte[]{77});
        write(new File(getNoBackupFilesDir(),"after"),new byte[]{11});
        if (!tmp.setReadOnly() || !tmp.renameTo(new File(dir,"renamed"))) return "metadata";
        return "ok";
    }
}
class Restore extends Probe {
    String run(File cache, int step) throws IOException {
        if (cache.list().length!=0 || cache.getFreeSpace()!=cache.getTotalSpace()) return "stale";
        if (getSharedPreferences("test",0).getInt("mark",-1)!=88) return "pref";
        try (FileInputStream a=openFileInput("kept");
             FileInputStream b=new FileInputStream(new File(getNoBackupFilesDir(),"after"))) {
            return a.read()==77 && b.read()==11 && getFilesDir().getTotalSpace()==8388608L ? "ok" : "lost";
        }
    }
}

class Database extends Probe {
    String run(File cache, int step) throws IOException {
        File file = new File(cache,"scratch.db");
        SQLiteDatabase db = SQLiteDatabase.openOrCreateDatabase(file,null);
        db.execSQL("CREATE TABLE t(n INTEGER)");
        db.execSQL("INSERT INTO t VALUES(77)");
        db.close();
        db = SQLiteDatabase.openOrCreateDatabase(file,null);
        if (db.getMaximumSize()>4194304L || db.compileStatement("SELECT n FROM t").simpleQueryForLong()!=77) return "database";
        db.close();
        try (FileOutputStream out = new FileOutputStream(file)) {
            byte[] chunk = new byte[1048576];
            for (int i=0; i<4; i++) out.write(chunk);
            out.write(1);
        }
        try { SQLiteDatabase.openOrCreateDatabase(file,null); return "oversize"; }
        catch (SQLiteException expected) {}
        return file.length()==4194305L && file.delete() ? "ok" : "changed";
    }
}
`

let dex
function launch(t, activity, preferences) {
  dex ??= compileJava(source,31)
  const labels = []
  let button
  const guest = openDex(dex,{android:{activity,target:35},bundle:'example.cache',title:'Cache'},{
    measure:(text,size)=>text.length*size/2, box(){}, label:text=>labels.push(text),
    control(id,label,x,y,w,h){ button = [x+w/2,y+h/2] },
  },undefined,undefined,preferences)
  t.after(()=>guest.close())
  function draw() {
    labels.length = 0
    guest.render()
    return labels.join('')
  }
  guest.configure(phone,false)
  assert.equal(draw(),'ready')
  return {
    guest, draw,
    click() {
      guest.pointer(0,...button)
      guest.pointer(1,...button)
      return draw()
    },
  }
}

function disk() {
  return {
    saves: [],
    save(bytes) { this.saves.push(this.snapshot = Buffer.from(bytes)) },
    invalid() { assert.fail('unexpected preference invalidation') },
  }
}

for (const [activity,description] of [
  ['UnicodeFile','round-trips an 866,436-byte UTF-8 file and reads across character boundaries'],
  ['Replace','replaces atomically while old and new handles keep distinct contents'],
  ['Wrappers','supports data streams, wrapped close, signed ranges and truncation holes'],
  ['Database','allows transient SQLite databases while preserving SQLite’s original size limit'],
]) {
  test('Android cache ' + description, sdkTest, t=>{
    const preferences = disk()
    assert.equal(launch(t,activity,preferences).click(),'ok')
    assert.equal(preferences.saves.length,0)
  })
}

for (const [activity,description] of [
  ['Quotas','enforces independent byte quotas and retains unlinked bytes until channel close'],
  ['Names','resolves NIO and File paths by inode and rejects escapes and cross-volume moves'],
  ['EntryQuota','bounds its own entries, including unlinked open files'],
]) {
  test('Android cache ' + description, sdkTest, t=>assert.equal(launch(t,activity).click(),'ok'))
}

test('Android cache preserves live streams across collections and reclaims abandoned orphans',sdkTest,t=>{
  const task = launch(t,'Collect')
  for (let i=0; i<12; i++) assert.equal(task.click(),'ok')
  assert.equal(task.click(),'done')
})

test('identical packages in simultaneous VMs have private caches that survive Activity recreation',sdkTest,t=>{
  const first = launch(t,'Concurrent'), second = launch(t,'Concurrent')
  assert.equal(first.click(),'created')
  assert.equal(second.click(),'created')
  first.guest.configure(phone,true)
  assert.equal(first.draw(),'ready')
  assert.equal(first.click(),'deleted')
  first.guest.destroy()
  assert.equal(second.click(),'deleted')
})

test('cache names and payloads never enter preferences, even with durable files on both sides of the mount',sdkTest,t=>{
  const preferences = disk()
  assert.equal(launch(t,'Save',preferences).click(),'ok')
  assert.deepEqual(preferences.saves.map(bytes=>bytes[0]),[1,2,2])
  for (const bytes of preferences.saves) {
    assert.ok(bytes.length<1024)
    assert.equal(bytes.includes('PRIVATE-CACHE'),false)
    assert.equal(bytes.includes('PRIVATE-CACHE',0,'utf16le'),false)
  }
  assert.equal(launch(t,'Restore',preferences).click(),'ok')
})
