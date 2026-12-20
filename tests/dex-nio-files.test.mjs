import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, runtime, sdkTest } from './dex-helpers.mjs'

const source = String.raw`
import android.app.Activity;
import android.os.Bundle;
import android.widget.TextView;
import java.io.*;
import java.nio.file.*;
import java.nio.file.attribute.*;

abstract class FileProbe extends Activity {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        TextView message = new TextView(this);
        try { message.setText(check(getCacheDir())); }
        catch (IOException e) { message.setText("unexpected file error"); }
        setContentView(message);
    }
    abstract String check(File dir) throws IOException;
}
class Names extends FileProbe {
    String check(File dir) {
        Path path = Paths.get(dir.getPath(),"","/中//","./../","leaf///");
        if (!path.isAbsolute() || !path.toFile().equals(new File(dir,"中/./../leaf"))) return "join";
        if (!path.equals(path.toFile().toPath()) || !path.getParent().toString().endsWith("/中/./..")
            || !path.getFileName().toString().equals("leaf")) return "parts";
        if (!Paths.get("", "", "a", "", "b").toString().equals("a/b")
            || !Paths.get("", "").toString().equals("")
            || !Paths.get("////", "///").toString().equals("/")) return "empty";
        try { Paths.get("one","a\0b"); return "nul"; }
        catch (InvalidPathException expected) {}
        try { Paths.get("one","\ud800"); return "surrogate"; }
        catch (IllegalArgumentException expected) {}
        try { Paths.get("one",(String[])null); return "null array"; }
        catch (NullPointerException expected) {}
        try { Paths.get("one","two",null); return "null name"; }
        catch (NullPointerException expected) {}
        return "ok";
    }
}
class Snapshot extends FileProbe {
    String check(File dir) throws IOException {
        BasicFileAttributes folder = Files.readAttributes(dir.toPath(),BasicFileAttributes.class);
        if (!folder.isDirectory() || folder.isRegularFile() || folder.isSymbolicLink()
            || folder.isOther() || folder.fileKey() != null) return "directory";
        Path path = Paths.get(dir.getPath(),"tmp");
        File file = path.toFile();
        try (OutputStream out = new FileOutputStream(file)) { out.write(new byte[]{1,2,3}); }
        if (!file.setLastModified(1701234567890L)) return "time";
        BasicFileAttributes saved = Files.readAttributes(path,BasicFileAttributes.class,LinkOption.NOFOLLOW_LINKS);
        if (!saved.isRegularFile() || saved.isDirectory() || saved.isSymbolicLink() || saved.isOther()
            || saved.size()!=3 || saved.lastModifiedTime().toMillis()!=1701234567890L) return "file";
        if (saved.creationTime()==null || saved.lastAccessTime()==null
            || !Files.getLastModifiedTime(path).equals(FileTime.fromMillis(1701234567890L))
            || saved.lastModifiedTime().compareTo(FileTime.fromMillis(-1L)) <= 0) return "timestamps";
        if (!Files.isRegularFile(path) || Files.isSymbolicLink(path) || !Files.isDirectory(dir.toPath())
            || Files.size(path)!=file.length()) return "queries";
        Path moved = Paths.get(dir.getPath(),"renamed");
        Files.move(path,moved);
        if (Files.exists(path) || !Files.notExists(path) || !Files.exists(moved)) return "move";
        try (OutputStream out = new FileOutputStream(moved.toFile())) { out.write(4); }
        if (Files.size(moved)!=1 || saved.size()!=3 || saved.lastModifiedTime().toMillis()!=1701234567890L)
            return "changed snapshot";
        return "ok";
    }
}
class Missing extends FileProbe {
    String check(File dir) throws IOException {
        Path path = Paths.get(dir.getPath(),"missing","..");
        if (Files.exists(path) || !Files.notExists(path)) return "lexical escape";
        try { Files.readAttributes(path,BasicFileAttributes.class,LinkOption.NOFOLLOW_LINKS); return "read"; }
        catch (NoSuchFileException expected) {}
        try { Files.size(path); return "size"; }
        catch (IOException expected) {}
        try { Files.readAttributes(dir.toPath(),BasicFileAttributes.class,(LinkOption)null); return "null"; }
        catch (NullPointerException expected) {}
        if (Files.exists(Paths.get("/data/user/0/other.package/cache"))) return "outside";
        return "ok";
    }
}
class Journal extends FileProbe {
    String check(File dir) throws IOException {
        File file = new File(dir,"journal");
        try (OutputStream out = new FileOutputStream(file)) { out.write(65); }
        String result = "";
        try (DataInputStream in = new DataInputStream(new FileInputStream(file))) {
            if (in.read() != 65) return "first byte";
            try { in.readInt(); }
            catch (EOFException end) { result += "stream"; }
        }
        try { throw new EOFException("no more records"); }
        catch (IOException error) {
            if (error instanceof EOFException && error.getMessage().equals("no more records")) result += "/typed";
        }
        try { throw new IOException(); }
        catch (EOFException wrong) { return "matched parent"; }
        catch (IOException expected) { result += "/parent"; }
        return result.equals("stream/typed/parent") ? "ok" : result;
    }
}
`

let dex
for (const [activity,name] of [
  ['Names','joins and validates lexical paths without resolving dots'],
  ['Snapshot','takes immutable attribute snapshots of the same nodes used by File and streams'],
  ['Missing','reports missing guest nodes and rejects null link options'],
  ['Journal','preserves distinct EOFException handlers for streams and guest-created errors'],
]) {
  test('NIO ' + name, sdkTest, t => {
    dex ??= compileJava(source,26)
    const {guest,draw} = runtime(dex,activity)
    t.after(() => guest.close())
    assert.deepEqual(draw(),['ok'])
  })
}
