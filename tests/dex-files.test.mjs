import assert from 'node:assert/strict'
import test from 'node:test'
import 'fake-indexeddb/auto'
import {openDexPreferences} from '../web/dex-preferences.mjs'
import {openDex} from '../runtime/android/dex.mjs'
import {compileJava,phone,sdkTest} from './dex-helpers.mjs'

// No guest path is sent to the host. All probes are ordinary SDK activities
// that operate on a new VM's private tree, including simulated reloads.
const source=String.raw`
import android.app.Activity;
import android.os.Bundle;
import android.widget.TextView;
import java.io.*;

public abstract class Probe extends Activity {
    abstract String run(File files) throws IOException;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        TextView text=new TextView(this);
        try { text.setText(run(getFilesDir())); }
        catch(IOException e){ text.setText("unexpected I/O failure"); }
        setContentView(text);
    }
}
class Directories extends Probe {
    String run(File files) throws IOException {
        for(File f:new File[]{getDataDir(),files,getCacheDir(),getNoBackupFilesDir(),getCodeCacheDir()}) {
            if(!f.exists() || !f.isDirectory() || f.isFile() || !f.canWrite() || !f.canExecute() || !f.canRead()) return "directories";
        }
        if(files.list().length!=0 || new File(files,"missing").listFiles()!=null) return "empty";
        File nested=new File(files,"a//β/雪");
        if(nested.mkdir() || !nested.mkdirs() || nested.mkdirs()) return "mkdirs";
        if(!new File(files,"./a/β/../β/雪").exists()) return "lookup";
        File missing=new File(files,"missing/../a");
        if(missing.exists() || !missing.getCanonicalFile().equals(new File(files,"a"))) return "missing";
        if(!new File("/../../one/./two/../three").getCanonicalPath().equals("/one/three")) return "canonical";
        File one=new File(nested,".one"),two=new File(nested,"two");
        if(!one.createNewFile() || !two.createNewFile() || one.createNewFile() || one.length()!=0) return "touch";
        if(one.isDirectory() || !one.isFile() || !one.isHidden() || two.isHidden() || one.list()!=null) return "kind";
        if(!new File(files,"a").isDirectory() || !one.canRead() || one.canExecute() || !one.canWrite()) return "mode";
        File[] entries=nested.listFiles();
        if(entries.length!=2 || !entries[0].equals(one) || !entries[1].equals(two)) return "entries";
        if(!nested.list()[1].equals("two") || nested.delete() || new File(one,"invalid").mkdir()) return "children";
        if(!one.delete() || one.delete() || !two.delete() || !nested.delete() || nested.exists()) return "delete";
        return "ok";
    }
}
class Rename extends Probe {
    String run(File files) throws IOException {
        File a=new File(files,"a"),b=new File(files,"b"),c=new File(a,"child");
        if(!a.mkdir() || !b.mkdir() || !c.createNewFile()) return "setup";
        if(a.renameTo(new File(a,"sub")) || b.renameTo(a) || c.renameTo(b)) return "invalid";
        if(!a.renameTo(b) || a.exists() || c.exists()) return "move";
        File item=new File(b,"child"),dst=new File(files,"dest");
        if(!item.isFile() || !dst.createNewFile() || !item.setLastModified(1234567890123L)) return "moved";
        if(!item.renameTo(dst) || item.exists() || dst.lastModified()!=1234567890123L || !dst.renameTo(dst)) return "replace";
        if(!b.delete() || files.listFiles().length!=1 || !dst.delete()) return "unlink";
        try { dst.renameTo(null); return "null"; } catch(NullPointerException expected){}
        return "ok";
    }
}
class Bounds extends Probe {
    String run(File files) throws IOException {
        File f=new File(files,"f");
        if(!f.createNewFile() || !f.setReadOnly() || f.canWrite() || !f.canRead()) return "readonly";
        if(!f.setReadable(false,false) || f.canRead() || !f.setWritable(true) || !f.setExecutable(true,true) || !f.canExecute()) return "modes";
        if(f.lastModified()<=0 || !f.setLastModified(0) || f.lastModified()!=0) return "time";
        try { f.setLastModified(-1); return "negative"; } catch(IllegalArgumentException expected){}
        File bad=new File(files,"bad\000path");
        if(bad.exists() || bad.mkdirs() || bad.delete()) return "nul";
        try { bad.getCanonicalPath(); return "canonical"; } catch(IOException expected){}
        try { new File(files,"missing/child").createNewFile(); return "no parent"; } catch(IOException expected){}
        if(!files.setWritable(false) || new File(files,"dir").mkdir() || !files.setWritable(true)) return "mode";
        File outside=new File(files,"../../not.this.package");
        if(outside.exists() || outside.mkdirs() || f.renameTo(outside) || getDataDir().delete()) return "outside";
        if(new File("/").canWrite() || new File("/data/user/0").list()!=null) return "parent";
        if(new File("").exists() || new File("relative").mkdir()) return "relative";
        String name="雪";for(int i=0;i<7;i++) name+=name;
        if(new File(files,name).mkdir()) return "name";
        return "ok";
    }
}
class Streams extends Probe {
    String run(File files) throws IOException {
        File item=getFileStreamPath("data");
        try { new FileInputStream(item); return "missing"; } catch(FileNotFoundException expected){}
        try { new FileOutputStream(files); return "directory"; } catch(FileNotFoundException expected){}
        try { openFileOutput("a/b",MODE_PRIVATE); return "name"; } catch(IllegalArgumentException expected){}
        OutputStream writer=openFileOutput("data",MODE_PRIVATE);
        writer.write(257);
        byte[] data={99,0,127,-128,-1,21};
        writer.write(data,1,4);
        writer.write(new byte[0]);
        try { writer.write(data,4,9); return "write bounds"; } catch(IndexOutOfBoundsException expected){}
        writer.flush(); writer.close(); writer.close();
        try { writer.write(7); return "closed"; } catch(IOException expected){}
        if(item.length()!=5 || fileList().length!=1 || !fileList()[0].equals("data")) return "listing";
        FileOutputStream tail=new FileOutputStream(item.getPath(),true);
        tail.write(258); tail.close();
        InputStream stream=new FileInputStream(item.getPath());
        if(stream.available()!=6 || stream.read()!=1 || stream.read()!=0) return "read";
        byte[] dest=new byte[6];
        if(stream.read(dest,1,3)!=3 || dest[0]!=0 || dest[1]!=127 || dest[2]!=-128 || dest[3]!=-1 || dest[4]!=0) return "range";
        if(stream.read()!=2 || stream.read()!=-1 || stream.read(dest)!=-1 || stream.read(dest,2,0)!=0) return "end";
        stream.close();
        try { stream.available(); return "closed input"; } catch(IOException expected){}
        FileInputStream keep=openFileInput("data");
        if(keep.read()!=1 || keep.skip(2L)!=2L || keep.read()!=128 || keep.read()!=255) return "skip";
        if(!deleteFile("data") || item.exists() || deleteFile("data") || keep.read()!=2) return "open handle";
        keep.close();
        return "ok";
    }
}
class Overlap extends Probe {
    String run(File files) throws IOException {
        File f=new File(files,"a");
        FileOutputStream a=new FileOutputStream(f);
        a.write(new byte[]{1,2,3,4});
        FileOutputStream b=new FileOutputStream(f);
        b.write(9);
        b.close();
        a.write(5);
        File changed=new File(files,"b");
        if(!f.renameTo(changed)) return "rename";
        a.write(6);
        a.close();
        FileInputStream in=new FileInputStream(changed);
        if(in.read()!=9 || in.read()!=0 || in.read()!=0 || in.read()!=0 || in.read()!=5 || in.read()!=6) return "gap";
        in.close();
        return "ok";
    }
}
class Save extends Probe {
    String run(File files) throws IOException {
        File dir=new File(files,"子");
        File f=new File(dir,"nested");
        if(!dir.mkdir() || !f.createNewFile() || !f.setReadOnly() || !f.setLastModified(3901234567890L)) return "metadata";
        FileOutputStream stream=openFileOutput("binary",MODE_PRIVATE);
        stream.write(new byte[]{0,-1,51,-128,0,77,8,5,9});
        stream.close();
        FileOutputStream extra=openFileOutput("binary",MODE_APPEND);
        extra.write(14);
        extra.close();
        if(!getSharedPreferences("test",MODE_PRIVATE).edit().putInt("n",11).commit()) return "commit";
        return "ok";
    }
}
class CheckSaved extends Probe {
    String run(File files) throws IOException {
        if(getSharedPreferences("test",MODE_PRIVATE).getInt("n",-1)!=11) return "preferences";
        File f=new File(files,"子/nested");
        if(!f.isFile() || f.canWrite() || f.lastModified()!=3901234567890L || !f.getParentFile().isDirectory()) return "tree";
        if(getFileStreamPath("binary").length()!=10) return "length";
        FileInputStream stream=openFileInput("binary");
        byte[] bytes=new byte[10];
        if(stream.read(bytes)!=10 || bytes[0]!=0 || bytes[1]!=-1 || bytes[3]!=-128 || bytes[9]!=14 || stream.read()!=-1) return "bytes";
        stream.close();
        if(!deleteFile("binary") || !f.delete() || !f.getParentFile().delete()) return "delete";
        return "ok";
    }
}
class Initial extends Probe {
    String run(File files) {
        return fileList().length==0 && !getSharedPreferences("test",MODE_PRIVATE).contains("n")?"ok":"stale";
    }
}
class UserPrefs extends Probe {
    String run(File files) {
        return getSharedPreferences("test",MODE_PRIVATE).edit().putInt("previous",4).commit()?"ok":"old";
    }
}
class Removed extends Probe {
    String run(File files) {
        return fileList().length==0 && getSharedPreferences("test",MODE_PRIVATE).getInt("previous",-1)==4?"ok":"removed";
    }
}
class Limit extends Activity {
    // Filling the volume is an interactive-size transfer. Run it after
    // startup under the ordinary initial window attachment budget.
    public void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(new TextView(this) {
            protected void onAttachedToWindow() {
                super.onAttachedToWindow();
                try { setText(Limit.this.run(getFilesDir())); }
                catch(IOException e) { setText("unexpected I/O failure"); }
            }
        });
    }
    String run(File files) throws IOException {
        File full=new File(files,"max");
        byte[] block=new byte[32768];
        block[32767]=-1;
        FileOutputStream out=new FileOutputStream(full);
        for(int i=0;i<256;i++) out.write(block);
        try { out.write(1); return "over"; } catch(IOException expected){}
        out.close();
        if(full.length()!=8388608L) return "limit";
        FileOutputStream other=openFileOutput("other",MODE_PRIVATE);
        try { other.write(7); return "total"; } catch(IOException expected){}
        if(!full.delete()) return "release";
        other.write(1);
        other.close();
        return "ok";
    }
}
class Collect extends Activity implements android.view.View.OnClickListener {
    FileOutputStream out;
    FileInputStream in;
    android.widget.Button button;
    int count;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        button=new android.widget.Button(this);
        button.setAllCaps(false);
        try {
            out=openFileOutput("buffer",MODE_PRIVATE);
            in=openFileInput("buffer");
            button.setText("ready");
        } catch(IOException expected){ button.setText("failed"); }
        button.setOnClickListener(this);
        setContentView(button);
    }
    public void onClick(android.view.View v){
        int[] garbage=new int[30000];
        garbage[0]=++count;
        try {
            out.write(garbage[0]);
            if(in.read()!=count || in.read()!=-1 || getFileStreamPath("buffer").length()!=count)
                throw new IllegalStateException();
            out.flush();
            button.setText("ok");
        } catch(IOException e){ button.setText("failure"); }
    }
}
class RestoreCollected extends Probe {
    String run(File files) throws IOException {
        FileInputStream in=openFileInput("buffer");
        for(int i=1;i<=40;i++) if(in.read()!=i) return "reload";
        return in.read()==-1?"ok":"tail";
    }
}
@SuppressWarnings("deprecation")
class Stats extends Probe {
    String run(File files) throws IOException {
        android.os.StatFs stat=new android.os.StatFs(files.getPath());
        long cap=files.getTotalSpace(), block=stat.getBlockSizeLong();
        if(block!=4096L || stat.getBlockSize()!=block || cap!=8388608L || stat.getTotalBytes()!=cap ||
           stat.getBlockCountLong()*block!=cap || stat.getBlockCount()!=stat.getBlockCountLong() ||
           stat.getFreeBlocks()!=stat.getFreeBlocksLong() || stat.getFreeBytes()!=files.getFreeSpace() ||
           stat.getAvailableBlocks()!=stat.getAvailableBlocksLong() || stat.getAvailableBytes()!=files.getUsableSpace()) return "initial";
        File file=new File(files,"blocks");
        if(file.getTotalSpace()!=0 || file.getFreeSpace()!=0 || file.getUsableSpace()!=0) return "missing";
        try { new android.os.StatFs(file.getPath()); return "missing stat"; } catch(IllegalArgumentException expected){}
        FileOutputStream out=new FileOutputStream(file);
        out.write(new byte[4097]);
        out.close();
        if(stat.getFreeBytes()!=cap || file.getUsableSpace()!=cap-block*2 || files.getFreeSpace()!=cap-block*2) return "live";
        stat.restat(file.getAbsolutePath());
        if(stat.getAvailableBytes()!=cap-block*2 || stat.getFreeBlocks()!=stat.getBlockCount()-2 ||
           stat.getFreeBlocksLong()!=stat.getAvailableBlocksLong()) return "refresh";
        if(!file.delete()) return "remove";
        try { stat.restat(file.getPath()); return "no failure"; } catch(IllegalArgumentException expected){}
        if(stat.getAvailableBytes()!=cap-block*2) return "changed";
        stat.restat(getCacheDir().getPath()+"///");
        if(stat.getFreeBytes()!=getCacheDir().getTotalSpace() || stat.getTotalBytes()<=cap ||
           files.getFreeSpace()!=cap) return "release";
        return "ok";
    }
}
class EntryLimit extends Probe {
    String run(File files) throws IOException {
        if(files.list().length!=511) return "restore";
        File extra=new File(files,"new");
        if(extra.mkdir()) return "mkdir";
        try { extra.createNewFile(); return "create"; } catch(IOException expected){}
        if(!new File(files,"f0").delete() || !extra.createNewFile()) return "release";
        return "ok";
    }
}
class LegacyCache extends Probe {
    String run(File files) throws IOException {
        File cache=getCacheDir();
        if(!cache.isDirectory() || !cache.canWrite() || cache.list().length!=0) return "cache";
        if(new File(files,"ordinary").length()!=8 || new File(getDataDir(),"other").length()!=16) return "files";
        if(files.getFreeSpace()!=8388608L-4096L) return "quota";
        return getSharedPreferences("test",MODE_PRIVATE).edit().putInt("n",1).commit()?"ok":"commit";
    }
}
class Named extends Probe {
    String run(File files) throws IOException {
        File dir=getDir("local",MODE_PRIVATE);
        if(!dir.isDirectory() || !dir.equals(new File(getDataDir(),"app_local")) ||
           !dir.equals(getApplicationContext().getDir("local",MODE_PRIVATE))) return "directory";
        File path=getDatabasePath("local.db");
        if(!path.getParentFile().isDirectory() || !path.equals(new File(getDataDir(),"databases/local.db")) ||
           path.exists() || !path.equals(getDatabasePath(path.getPath()))) return "path";
        File first=File.createTempFile("tmp",null,dir);
        File second=File.createTempFile("tmp",".dat",dir);
        if(!first.isFile() || first.length()!=0 || !first.getName().endsWith(".tmp") ||
            !second.isFile() || second.equals(first) || !second.getName().endsWith(".dat")) return "temporary";
        File local=File.createTempFile("abc",null);
        if(!local.getParentFile().equals(getCacheDir())) return "default";
        File[] roots=File.listRoots();
        if(roots.length!=1 || !roots[0].equals(new File("/")) || roots[0].canWrite()) return "roots";
        try { File.createTempFile("x",null,files); return "short"; } catch(IllegalArgumentException expected){}
        try { File.createTempFile("tmp",null,first); return "not directory"; } catch(IOException expected){}
        try { getDir("a/b",MODE_PRIVATE); return "separator"; } catch(IllegalArgumentException expected){}
        return "ok";
    }
}
`
let dex
function launch(t,activity,disk,bundle='example.probe'){
  dex??=compileJava(source,31)
  const labels=[]
  const guest=openDex(dex,{android:{activity,target:35},bundle,title:'Files'},{
    measure:(text,size)=>text.length*size/2,
    box(){},label:(text)=>labels.push(text),control(){},
  },undefined,undefined,disk)
  t.after(()=>guest.close())
  guest.configure(phone,false)
  guest.render()
  return labels.join('')
}

for(const [activity,name] of Object.entries({
  Directories:'private roots, Unicode names, canonicalization and listing',
  Rename:'directory moves, nonempty destinations, cycles and replacement',
  Streams:'context streams, File constructors, ranges, EOF and caught failures',
  Overlap:'open descriptors survive renames and external truncation',
  Limit:'the aggregate contents quota and reuse after deletion',
  Named:'named directories, database paths and exclusive temporary files',
  Stats:'StatFs snapshots, failed restat and live File quota reports',
  Bounds:'access modes, timestamps and invalid or out-of-scope paths',
})){
  test('Guest files support '+name,sdkTest,t=>assert.equal(launch(t,activity),'ok'))
}

function memory(snapshot){
  return {
    snapshot, invalidated:false,
    save(data){this.snapshot=Uint8Array.from(data)},
    invalid(){this.invalidated=true},
  }
}
test('An existing v1 preference snapshot upgrades only after file changes, then restores every directory, byte and attribute',sdkTest,t=>{
  const disk=memory()
  assert.equal(launch(t,'UserPrefs',disk),'ok')
  assert.equal(disk.snapshot[0],1)
  assert.equal(launch(t,'Removed',disk),'ok')
  assert.equal(launch(t,'Save',disk),'ok')
  assert.equal(disk.snapshot[0],2)
  assert.equal(launch(t,'Initial',memory()),'ok')
  assert.equal(launch(t,'CheckSaved',disk),'ok')
  assert.equal(launch(t,'Removed',disk),'ok')
  assert.equal(disk.invalidated,false)
})
test('A truncated or different-package v2 snapshot starts a fresh VM without partial stores',sdkTest,t=>{
  const disk=memory()
  assert.equal(launch(t,'Save',disk),'ok')
  const bad=memory(disk.snapshot.slice(0,-8))
  assert.equal(launch(t,'Initial',bad),'ok')
  assert.equal(bad.invalidated,true)
  const other=memory(disk.snapshot)
  assert.equal(launch(t,'Initial',other,'example.different'),'ok')
  assert.equal(other.invalidated,true)
})
test('Open stream handles and linked file data survive repeated collections and reload after flush',sdkTest,t=>{
  const disk=memory(), labels=[],controls=[]
  dex??=compileJava(source,31)
  const task=openDex(dex,{android:{activity:'Collect',target:35},bundle:'example.probe',title:'Files'},{
    measure:(text,size)=>text.length*size/2,box(){},label:s=>labels.push(s),control:id=>controls.push(id),
  },undefined,undefined,disk)
  t.after(()=>task.close())
  task.configure(phone,false)
  task.render()
  assert.deepEqual(labels,['ready'])
  for(let i=0;i<40;i++){
    task.activate(controls[0])
    controls.length=labels.length=0
    task.render()
    assert.deepEqual(labels,['ok'])
  }
  assert.equal(launch(t,'RestoreCollected',disk),'ok')
})
test('The existing encrypted browser store scopes files by profile, APK package and revision',sdkTest,async t=>{
  const app={bundle:'example.probe',revision:'5'.repeat(64)}, profile=crypto.randomUUID()
  const notices=[]
  const open=(identity=app,tab=profile)=>openDexPreferences(identity,s=>notices.push(s),tab)
  const disk=await open()
  assert.equal(launch(t,'Save',disk),'ok')
  assert.equal(await disk.flush(),true)
  assert.equal(launch(t,'Initial',await open(app,crypto.randomUUID())),'ok')
  assert.equal(launch(t,'Initial',await open({...app,revision:'6'.repeat(64)})),'ok')
  const other={...app,bundle:'example.second'}
  assert.equal(launch(t,'Initial',await open(other),other.bundle),'ok')
  const again=await open()
  assert.equal(launch(t,'CheckSaved',again),'ok')
  await again.flush()
  assert.deepEqual(notices,[])
})

// Synthetic version-2 records contain a package name, root metadata and
// parent-first entries. The validation tests never read a real snapshot.
function fileRecord(entries){
  const words=[2n,0n]
  function string(text){
    words.push(BigInt(text.length))
    const bytes=Buffer.alloc(Math.ceil(text.length/4)*8)
    bytes.write(text,'utf16le')
    for(let i=0;i<bytes.length;i+=8)words.push(bytes.readBigUInt64LE(i))
  }
  string('example.probe')
  words.push(15n,0n,BigInt(entries.length))
  for(const [parent,name,flags=6,size=0] of entries){
    words.push(BigInt(parent))
    string(name)
    words.push(BigInt(flags),1n,BigInt(size))
    for(let i=0;i<size;i+=8)words.push(0n)
  }
  const payload=Buffer.alloc(words.length*8)
  words.forEach((word,index)=>payload.writeBigUInt64LE(word,index*8))
  return payload
}
test('File snapshot validation rejects duplicate children, invalid parent links, flags, names and quotas',sdkTest,t=>{
  for(const entries of [
    [[0,'file'],[0,'file']], [[1,'later']], [[0,'file'],[1,'child']],
    [[0,'files',15],[0,'other',15],[1,'stale']], [[0,'..']], [[0,'x/y']], [[0,'nul\0']],
    [[0,'file',16]], [[0,'dir',15,1]], [[0,'max',6,262144],[0,'more',6,1]],
  ]){
    const disk=memory(fileRecord(entries))
    assert.equal(launch(t,'Initial',disk),'ok')
    assert.equal(disk.invalidated,true)
  }
})
test('The entry limit permits reuse only after a linked name is deleted',sdkTest,t=>{
  const entries=[[0,'files',15],...Array.from({length:511},(_,i)=>[1,'f'+i])]
  const full=memory(fileRecord(entries))
  assert.equal(launch(t,'EntryLimit',full),'ok')
  assert.equal(full.invalidated,false)
  const over=memory(fileRecord([...entries,[1,'extra']]))
  assert.equal(launch(t,'Initial',over),'ok')
  assert.equal(over.invalidated,true)
})
test('v2 migration drops only the old cache after validating every entry against the original quota',sdkTest,t=>{
  const entries=[
    [0,'files',15],[1,'ordinary',6,8],[0,'cache',9],[3,'old',15],
    [4,'stale',6,262120],[3,'empty'],[0,'other',6,16],
  ]
  const valid=memory(fileRecord(entries))
  assert.equal(launch(t,'LegacyCache',valid),'ok')
  assert.equal(valid.invalidated,false)
  assert.equal(valid.snapshot[0],2)
  assert.ok(valid.snapshot.length<1024)
  assert.equal(launch(t,'LegacyCache',valid),'ok')
  const over=memory(fileRecord([...entries,[0,'overflow',6,1]]))
  assert.equal(launch(t,'Initial',over),'ok')
  assert.equal(over.invalidated,true)
})
