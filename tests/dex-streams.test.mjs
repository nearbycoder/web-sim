import assert from 'node:assert/strict'
import test from 'node:test'
import {javaFixture,runtime,sdkTest} from './dex-helpers.mjs'

// The exact same source is exercised as a desktop Java program and as
// SDK-built Activity bytecode. No files or sockets back these streams.
const imports='import java.io.*;'
const cases={
  SignedBytes:`
    Sink sink=new Sink();
    OutputStream out=sink;
    out.write(new byte[]{0,127,-128,-1});
    out.write(new byte[]{1,2,3,4},1,2);
    out.write(new byte[0]); out.flush(); out.close();
    out.write(255);
    return sink.log;`,
  ReadIntoRange:`
    Source source=new Source();
    InputStream in=source;
    byte[] bytes={12,13,14,15,16,17};
    int count=in.read(bytes,1,4);
    int rest=in.read(bytes);
    int empty=in.read(bytes,6,0);
    return count+":"+rest+":"+empty+":"+source.calls+":"+values(bytes);`,
  Bounds:`
    Sink out=new Sink(); Source in=new Source();
    String result="";
    try { out.write((byte[])null); } catch(NullPointerException expected){ result+="a"; }
    try { in.read(null,0,0); } catch(NullPointerException expected){ result+="b"; }
    try { out.write(new byte[1],-1,1); } catch(IndexOutOfBoundsException expected){ result+="c"; }
    try { in.read(new byte[1],1,Integer.MAX_VALUE); } catch(IndexOutOfBoundsException expected){ result+="d"; }
    try { out.write(new byte[1],2,0); } catch(IndexOutOfBoundsException expected){ result+="e"; }
    try { in.read(new byte[1],0,-1); } catch(IndexOutOfBoundsException expected){ result+="f"; }
    return result+":"+in.calls+":"+out.log;`,
  StreamDefaults:`
    Source source=new Source();
    source.mark(8);
    String result=source.markSupported()+":"+source.available();
    try { source.reset(); } catch(IOException expected){ result+=":reset"; }
    source.close();
    return result+":"+source.skip(-2)+":"+source.skip(2)+":"+source.read()+":"+source.skip(99)+":"+source.read();`,
  OverrideRange:`
    RangeSource input=new RangeSource(); RangeSink output=new RangeSink();
    byte[] data=new byte[4];
    int n=input.read(data);
    output.write(data);
    input.read(new byte[0]); output.write(new byte[0]);
    return input.ranges+":"+n+":"+input.calls+":"+output.ranges+":"+output.log;`,
  InterruptedRead:`
    Fails stream=new Fails(2,false);
    byte[] bytes={9,8,7,6};
    int count=stream.read(bytes,1,3);
    String result=count+":"+values(bytes)+":"+stream.cleanup;
    try { stream.read(bytes); } catch(IOException expected){ result+=":first"; }
    return result+":"+stream.cleanup;`,
  RuntimeRead:`
    Fails stream=new Fails(1,true);
    byte[] bytes={9,8,7,6};
    try { stream.read(bytes); } catch(IllegalStateException expected){ return values(bytes)+":"+stream.cleanup; }
    return "swallowed";`,
  FailedWrite:`
    Sink sink=new Sink(){
        public void write(int b) throws IOException {
            if(b==2) throw new IOException();
            super.write(b);
        }
    };
    try { sink.write(new byte[]{1,2,3}); } catch(IOException expected){ sink.write(new byte[]{4}); return sink.log; }
    return "swallowed";`,
  NestedStreams:`
    Sink relay=new Sink(){
        public void write(int b) throws IOException {
            Sink inner=new Sink();
            inner.write(new byte[]{(byte)b,(byte)(b+1)});
            log+="["+inner.log+"]";
        }
    };
    relay.write(new byte[]{1,-2,127});
    return relay.log;`,
  SkipInterrupted:`
    InputStream stream=new InputStream() {
        int next;
        public int read() throws IOException {
            int index=next++;
            if(index==1 || index==4) throw new IOException();
            return index<7 ? index : -1;
        }
    };
    return stream.skip(4)+":"+stream.read()+":"+stream.read();`,
  SkipFailure:`
    Fails source=new Fails(2,false);
    try { source.skip(5); } catch(IOException expected){ return "caught:"+source.cleanup; }
    return "swallowed";`,
  SkipRange:`
    InputStream stream=new InputStream(){
        int left=4100;
        public int read(){ throw new IllegalStateException(); }
        public int read(byte[] b,int off,int len){
            if(left==0) return -1;
            int n=Math.min(left,len); left-=n; return n;
        }
    };
    return stream.skip(3000L)+":"+stream.skip(1L<<34)+":"+stream.skip(1);`,
}
const names=Object.keys(cases)
const checks=`
class Source extends InputStream {
    int calls;
    public int read() throws IOException {
        int i=calls++;
        return i==0?0:i==1?128:i==2?255:-1;
    }
}
class Sink extends OutputStream {
    String log="";
    public void write(int b) throws IOException { log+=b+","; }
}
class RangeSink extends Sink {
    int ranges;
    public void write(byte[] b,int off,int count) throws IOException {
        ranges++;
        super.write(b,off,count);
    }
}
class RangeSource extends Source {
    int ranges;
    public int read(byte[] b,int off,int count) throws IOException {
        ranges++;
        return super.read(b,off,count);
    }
}
class Fails extends InputStream {
    int left,cleanup;
    boolean runtime;
    Fails(int before,boolean fatal){ left=before; runtime=fatal; }
    public int read() throws IOException {
        try {
            if(left>0) return left--;
            if(runtime) throw new IllegalStateException();
            throw new FileNotFoundException();
        } finally { cleanup++; }
    }
}
class Checks {
    static String values(byte[] data){
        String s=""; for(byte b:data) s+=b+",";
        return s;
    }
    ${names.map(name=>'static String '+name+'() throws Exception {'+cases[name]+'}').join('\n')}
}
`

let fixture
test.before(()=>{
  if(!sdkTest.skip) fixture=javaFixture({imports,checks,names,minApi:31})
})
for(const [index,name] of names.entries()){
  test('Guest stream agrees with the JDK on '+name.replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase(),sdkTest,t=>{
    const {guest,draw}=runtime(fixture.dex,'Check'+name)
    t.after(()=>guest.close())
    assert.deepEqual(draw(),[fixture.expected[index]])
  })
}
