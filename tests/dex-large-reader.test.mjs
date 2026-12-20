import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, runtime, sdkTest } from './dex-helpers.mjs'

// The Reader.read / Writer.write loop is the Kotlin standard library's
// readText path. Keep the virtual calls through the declared base classes.
const source = String.raw`
import android.app.Activity;
import android.os.Bundle;
import android.view.View;
import android.widget.Button;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

public abstract class Probe extends Activity implements View.OnClickListener {
    Button button;
    int step;
    abstract String run(int step) throws IOException;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        button = new Button(this);
        button.setAllCaps(false);
        button.setText("ready");
        button.setOnClickListener(this);
        setContentView(button);
    }
    public void onClick(View v) {
        try { button.setText(run(step++)); }
        catch (IOException unexpected) { button.setText("unexpected I/O error"); }
    }
    void copyTo(Reader in, Writer out) throws IOException {
        char[] buf = new char[8192];
        int n;
        while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
    }
    String readText(Reader in) throws IOException {
        StringWriter out = new StringWriter();
        copyTo(in,out);
        in.close();
        return out.toString();
    }
}

class CopyFile extends Probe {
    String run(int step) throws IOException {
        File tmp = new File(getCacheDir(),"text.tmp");
        File file = new File(getCacheDir(),"text");
        byte[] data = new byte[866436];
        Arrays.fill(data,(byte)'x');
        byte[] extra = "🌐©\0雪".getBytes(StandardCharsets.UTF_8);
        System.arraycopy(extra,0,data,8191,extra.length);
        System.arraycopy(extra,0,data,data.length-extra.length,extra.length);
        String text = new String(data,StandardCharsets.UTF_8);
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            for (int at=0; at<data.length; at+=8192)
                out.write(data,at,Math.min(8192,data.length-at));
        }
        if (!tmp.renameTo(file)) return "rename";
        FileInputStream in = new FileInputStream(file);
        String result = readText(new InputStreamReader(in,StandardCharsets.UTF_8));
        if (!result.equals(text) || in.getFD().valid()) return "text";
        return "ok";
    }
}

class WriterSnapshot extends Probe {
    StringWriter target;
    String first;
    String run(int step) throws IOException {
        if (step==0) {
            target = new StringWriter(1);
            target.write(0x10041);
            target.append('B').append("Q🌐Z",1,3);
            target.append(null);
            char[] part = new char[8197];
            part[1] = 'Ω';
            part[8195] = '雪';
            for (int i=0; i<16; i++) target.write(part,1,8195);
            first = target.toString();
            if (!first.startsWith("AB🌐nullΩ") || !first.endsWith("雪") || first.length()!=131128) return "first";
            target.close();
            return "saved";
        }
        target.write(first,2,first.length()-2);
        target.flush();
        target.write("after");
        String second = target.toString();
        if (first.length()!=131128 || !first.endsWith("雪") || second.length()!=262259 ||
            !second.startsWith(first) || !second.endsWith("雪after") || second.charAt(first.length())!=first.charAt(2)) return "snapshot";
        StringBuilder normal = new StringBuilder("normal");
        String before = normal.toString();
        normal.append("☺");
        return before.equals("normal") && normal.toString().equals("normal☺") ? "ok" : "builder";
    }
}

class WriterLimit extends Probe {
    StringWriter target = new StringWriter();
    String run(int step) throws IOException {
        if (step!=0) { target.write('x'); return "exceeded"; }
        try { new StringWriter(-1); return "negative"; } catch (IllegalArgumentException expected) {}
        try { target.append("abc",2,1); return "append"; } catch (IndexOutOfBoundsException expected) {}
        try { target.write("abcd",2,3); return "write"; } catch (IndexOutOfBoundsException expected) {}
        char[] chunk = new char[8192];
        chunk[0] = 'y';
        chunk[chunk.length-1] = 'z';
        for (int i=0; i<128; i++) target.write(chunk);
        String text = target.toString();
        if (text.length()!=1048576 || text.charAt(8191)!='z' || text.charAt(8192)!='y' || text.charAt(1048575)!='z') return "limit";
        return "ok";
    }
}

class BufferedText extends Probe {
    String run(int step) throws IOException {
        byte[] data = new byte[85001];
        Arrays.fill(data,(byte)'a');
        data[85000] = 13;
        String longLine = new String(data,0,85000,StandardCharsets.UTF_8);
        BufferedReader line = new BufferedReader(new InputStreamReader(new ByteArrayInputStream(data)));
        if (!longLine.equals(line.readLine()) || line.readLine()!=null) return "line";
        if (!longLine.equals(readText(new StringReader(longLine)))) return "copy";
        byte[] bytes = "A\r🌐0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ".getBytes(StandardCharsets.UTF_8);
        BufferedReader in = new BufferedReader(new InputStreamReader(new ByteArrayInputStream(bytes)));
        if (!"A".equals(in.readLine())) return "cr";
        in.mark(64);
        char[] buffer = new char[24];
        buffer[0] = 'N';
        if (in.read(buffer,1,20)!=20 || buffer[0]!='N' || buffer[21]!=0 ||
            !"🌐0123456789ABCDEFGH".equals(new String(buffer,1,20))) return "pending";
        in.reset();
        if (!"🌐0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ".equals(readText(in))) return "reset";
        bytes[4] = -1;
        bytes[bytes.length-2] = (byte)0xe2;
        bytes[bytes.length-1] = (byte)0x80;
        String malformed = new String(bytes,StandardCharsets.UTF_8);
        return malformed.equals(readText(new InputStreamReader(new ByteArrayInputStream(bytes)))) ? "ok" : "malformed";
    }
}
`

let dex
function launch(t, activity) {
  dex ??= compileJava(source,31)
  const task = runtime(dex,activity)
  t.after(()=>task.guest.close())
  assert.deepEqual(task.draw(),['ready'])
  return task
}

test('Kotlin-style readText preserves a large UTF-8 file with a surrogate pair split between reads',sdkTest,t=>{
  assert.deepEqual(launch(t,'CopyFile').click(),['ok'])
})

test('StringWriter retains packed blocks and immutable snapshots across collection and close',sdkTest,t=>{
  const task = launch(t,'WriterSnapshot')
  assert.deepEqual(task.click(),['saved'])
  assert.deepEqual(task.click(),['ok'])
})

test('StringWriter enforces char ranges and the Java string size bound before growing',sdkTest,t=>{
  const task = launch(t,'WriterLimit')
  assert.deepEqual(task.click(),['ok'])
  assert.throws(()=>task.click(),/DEX string exceeds the maximum length/)
})

test('large buffered reads preserve marks, pushback, lines, malformed UTF-8 and array offsets',sdkTest,t=>{
  assert.deepEqual(launch(t,'BufferedText').click(),['ok'])
})
