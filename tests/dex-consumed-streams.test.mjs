import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, runtime, sdkTest } from './dex-helpers.mjs'

// Class resources and HTTP responses use the same packed InputStream.
// Keep the wrapper and the source alive across an input event and a GC.
// The size leaves enough room to distinguish the backing bytes from
// the overhead of the Activity, button and listener themselves.
const size=262144
const bytes=Uint8Array.from({length:size},(_,i)=>65+(i%26))
const cases={
  Scalar: `
    source.skip(length-1);
    require(source.read()==last);`,
  Bulk: `
    source.skip(length-3);
    require(source.read(small,1,6)==3);
    require(small[0]==0 && small[1]==last-2 && small[3]==last && small[4]==0);`,
  Skip: `
    require(source.skip(length+20L)==length);`,
  Data: `
    source.skip(length-4);
    DataInputStream data=new DataInputStream(source);
    data.readFully(small,0,4);
    require(small[0]==last-3 && small[3]==last);
    try { data.readInt(); throw new IOException(); } catch (EOFException expected) {}`,
  Partial: `
    require(source.skip(length-4)==length-4);
    require(source.skip(-1)==0 && source.read(small,2,0)==0 && source.available()==4);`,
  Buffered: `
    source.skip(length-4);
    buffer=new BufferedInputStream(new DataInputStream(source));
    buffer.mark(32);
    require(buffer.read()==last-3);
    require(source.read(small)==3 && buffer.read()==-1);`,
  Reader: `
    source.skip(length-4);
    reader=new BufferedReader(new InputStreamReader(source,"UTF-8"));
    reader.mark(32);
    require(reader.read()==last-3);
    require(source.skip(3)==3 && reader.read()==-1);`,
}
const program=`
import android.app.Activity;
import android.os.Bundle;
import android.widget.Button;
import java.io.*;

abstract class Source extends Activity {
    InputStream source;
    BufferedInputStream buffer;
    BufferedReader reader;
    int length, last;
    byte[] small=new byte[8];
    long before;
    abstract void consume() throws IOException;
    void require(boolean value) throws IOException {
        if(!value)throw new IOException();
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Button button=new Button(this);
        button.setAllCaps(false);
        button.setOnClickListener(v -> {
            try { button.setText(check()); }
            catch(IOException e){button.setText("wrong contents");}
        });
        setContentView(button);
        before=Runtime.getRuntime().freeMemory();
        try {
            source=Source.class.getResourceAsStream("/sample.txt");
            length=source.available();
            last=65+((length-1)%26);
            consume();
            button.setText("ready");
        } catch(IOException e){button.setText("initial read failed");}
    }
    String check() throws IOException {
        long retained=before-Runtime.getRuntime().freeMemory();
        if(buffer!=null){
            buffer.reset();
            require(buffer.read()==last-3 && buffer.read(small)==3 && small[2]==last);
        } else if(reader!=null){
            reader.reset();
            require(reader.read()==last-3 && reader.read()==last-2 && reader.read()==last-1 && reader.read()==last);
        } else if(source.available()!=0){
            require(source.available()==4 && source.read(small)==4 && small[3]==last);
        }
        require(source.available()==0 && source.read()==-1 && source.read(small)==-1);
        require(source.read(small,1,0)==0 && source.skip(7)==0);
        BufferedInputStream late=new BufferedInputStream(source);
        late.mark(8);
        require(late.read()==-1);
        late.reset();
        require(late.available()==0 && late.read()==-1);
        BufferedReader text=new BufferedReader(new InputStreamReader(source,"UTF-8"));
        text.mark(8);
        require(text.read()==-1);
        text.reset();
        require(!text.ready() && text.read()==-1);
        source.close();
        try { source.read(); return "read after close"; } catch(IOException expected) {}
        return retained<length/4?"released":retained>3*length/4?"retained":"partial";
    }
}
${Object.entries(cases).map(([name,body])=>`class ${name} extends Source {
    void consume() throws IOException { ${body} }
}`).join('\n')}
`

let dex
for(const name of Object.keys(cases)){
  test('packed stream ownership across a collection · '+name,sdkTest,t=>{
    dex??=compileJava(program)
    const {guest,draw,click}=runtime(dex,name,{classResource:path=>{
      assert.equal(path,'sample.txt')
      return bytes
    }})
    t.after(()=>guest.destroy())
    assert.deepEqual(draw(),['ready'])
    const keep=['Partial','Buffered','Reader'].includes(name)
    assert.deepEqual(click(),[keep?'retained':'released'])
  })
}
