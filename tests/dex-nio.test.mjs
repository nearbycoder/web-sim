import assert from 'node:assert/strict'
import test from 'node:test'
import { byId, metrics } from '../runtime/devices.mjs'
import { compileJava, javaFixture, phone, runtime, sdkTest } from './dex-helpers.mjs'

// Compile identical probes against both the local JDK and Android's SDK.
// In particular javac emits the SDK's covariant Buffer return descriptors.
const imports='import java.nio.*; import java.nio.charset.*; import static java.nio.charset.StandardCharsets.*;'
const checks=`
class Checks {
    static String state(Buffer b){return b.position()+":"+b.limit()+":"+b.capacity()+":"+b.remaining();}
    static String span(byte[] bytes){
        String result="";
        for(byte v:bytes) result+=v+",";
        return result;
    }
    static String Decode() throws Exception {
        byte[] data={0,65,(byte)0xef,(byte)0xbf,(byte)0xbd,(byte)0xf0,(byte)0x9f,(byte)0x98,(byte)0x81,0};
        ByteBuffer input=ByteBuffer.wrap(data,1,8);
        CharsetDecoder decoder=UTF_8.newDecoder();
        CharBuffer c=decoder.decode(input);
        String result="";
        if(decoder.charset()==UTF_8 && decoder.malformedInputAction()==CodingErrorAction.REPORT &&
           decoder.unmappableCharacterAction()==CodingErrorAction.REPORT && !decoder.isAutoDetecting()) result+="D";
        if(c.length()==4 && c.charAt(0)=='A' && c.get(1)==65533 && c.charAt(2)==0xd83d && c.charAt(3)==0xde01) result+="U";
        if(c.position()==0 && c.toString().equals(new String(data,1,8,UTF_8)) && input.position()==9) result+="P";
        c.position(1);
        if(c.toString().length()==3 && c.get()==65533 && c.position()==2) result+="T";
        return result;
    }
    static String issue(Charset charset, int... raw) throws Exception {
        byte[] data=new byte[raw.length+2];
        data[0]=42; data[1]=65;
        for(int i=0;i<raw.length;i++) data[i+2]=(byte)raw[i];
        ByteBuffer in=ByteBuffer.wrap(data,1,data.length-1);
        try { charset.newDecoder().decode(in); return "miss"; }
        catch(MalformedInputException failure){return in.position()+":"+failure.getInputLength()+"/";}
    }
    static String Malformed() throws Exception {
        return issue(UTF_8,0xff)+issue(UTF_8,0xc0,0x80)+issue(UTF_8,0xe2,0x82)+
            issue(UTF_8,0xe0,0x80,0x82)+issue(UTF_8,0xf0,0x9f,0x99)+issue(UTF_8,0xed,0xa0,0x80)+
            issue(UTF_8,0xef,0xbf,0x41)+issue(US_ASCII,0xc0)+issue(UTF_16BE,0x41,0xd8,0,0,65)+
            issue(UTF_16LE,0,0x71);
    }
    static String Actions() throws Exception {
        ByteBuffer in=ByteBuffer.wrap(new byte[]{65,(byte)0xff,66,(byte)0xef,(byte)0xbf,(byte)0xbd});
        CharsetDecoder d=UTF_8.newDecoder();
        String s="";
        try { d.decode(in); } catch(CharacterCodingException e){s+="C";}
        if(in.position()==1) s+="P";
        d.reset().onMalformedInput(CodingErrorAction.REPLACE).onUnmappableCharacter(CodingErrorAction.IGNORE).replaceWith("?");
        if(d.malformedInputAction()==CodingErrorAction.REPLACE && d.unmappableCharacterAction()==CodingErrorAction.IGNORE &&
           d.replacement().equals("?")) s+="A";
        String replaced=d.decode(in).toString();
        if(replaced.length()==3 && replaced.charAt(0)=='?' && replaced.charAt(1)=='B' && replaced.charAt(2)==65533) s+="R";
        in.rewind(); d.onMalformedInput(CodingErrorAction.IGNORE);
        String ignored=d.decode(in).toString();
        if(ignored.length()==3 && ignored.charAt(0)=='A' && ignored.charAt(1)=='B' && ignored.charAt(2)==65533) s+="I";
        in.rewind(); String loose=UTF_8.decode(in).toString();
        if(loose.length()==4 && loose.charAt(1)==65533 && loose.charAt(3)==65533) s+="L";
        try { d.replaceWith(""); }catch(IllegalArgumentException expected){s+="E";}
        try { d.onMalformedInput(null); }catch(IllegalArgumentException expected){s+="N";}
        return s;
    }
    static String Charsets() throws Exception {
        ByteBuffer little=ByteBuffer.wrap(new byte[]{-1,-2,65,0,-3,-1});
        ByteBuffer big=ByteBuffer.wrap(new byte[]{-2,-1,0,66,-1,-3});
        String a=UTF_16.newDecoder().decode(little).toString();
        String b=UTF_16.newDecoder().decode(big).toString();
        String result="";
        if(a.length()==2 && b.length()==2 && a.charAt(0)=='A' && b.charAt(0)=='B' &&
            a.charAt(1)==65533 && b.charAt(1)==65533) result+="B";
        if(ISO_8859_1.newDecoder().decode(ByteBuffer.wrap(new byte[]{-1})).get()==255) result+="L";
        try { US_ASCII.newDecoder().decode(ByteBuffer.wrap(new byte[]{-1})); }
        catch(java.io.IOException expected) { result+="E"; }
        if(UTF_8.newDecoder().decode(ByteBuffer.allocate(0)).toString().equals("")) result+="Z";
        return result;
    }
    static String Chars(){
        CharBuffer chars=CharBuffer.allocate(6);
        chars.put('a').put(new char[]{'b','c','d'}); chars.flip();
        CharSequence seq=chars;
        String out=seq.length()+"/"+seq.charAt(1)+"/"+seq.subSequence(1,3).toString();
        chars.position(1);
        CharBuffer middle=chars.slice(); middle.put(0,'x');
        char[] dst=new char[2]; chars.get(dst);
        if(dst[0]=='x' && dst[1]=='c' && chars.array()[1]=='x') out+="A";
        CharBuffer read=middle.asReadOnlyBuffer();
        try{ read.put('z'); }catch(ReadOnlyBufferException expected){out+="R";}
        return out+"/"+read.toString();
    }
    static String Wrap(){
        byte[] array={1,2,-3,4,-5,6,7,-8};
        ByteBuffer b=ByteBuffer.wrap(array,2,5);
        Buffer base=b;
        String before=state(base);
        array[3]=19;
        b.put(4,(byte)-10);
        byte[] out={1,1,1,1,1};
        b.get(out,1,3);
        return before+"/"+state(base)+"/"+(b.array()==array && base.array()==array)+"/"+
            b.arrayOffset()+"/"+b.get(0)+"/"+span(out)+"/"+array[4];
    }
    static String Orders(){
        ByteBuffer b=ByteBuffer.wrap(new byte[8]);
        String before=b.order().toString();
        b.putShort((short)-32765).putInt(0xf1234567).putShort((short)0xabcd);
        b.flip();
        short s=b.getShort(); int i=b.getInt();
        b.order(ByteOrder.LITTLE_ENDIAN);
        return before+"/"+s+"/"+i+"/"+b.getShort(0)+"/"+b.getInt(2)+"/"+
            (b.order()==ByteOrder.LITTLE_ENDIAN)+"/"+b.getShort()+"/"+b.hasRemaining()+"/"+span(b.array());
    }
    static String Numbers(){
        ByteBuffer b=ByteBuffer.allocate(24).order(ByteOrder.LITTLE_ENDIAN);
        b.putLong(-0x1122334455667788L).putDouble(-0.125).putFloat(2.75f).putChar((char)65535).putShort((short)-2);
        b.flip();
        boolean values=b.getLong()==-0x1122334455667788L && b.getDouble()==-0.125 &&
            b.getFloat()==2.75f && b.getChar()==65535 && b.getShort()==-2;
        b.order(ByteOrder.BIG_ENDIAN);
        b.putLong(0,0xfedcba9876543210L).putDouble(8,1.5).putFloat(16,-0.5f).putChar(20,'Z');
        return values+"/"+b.getLong(0)+"/"+(b.getDouble(8)==1.5 && b.getFloat(16)==-0.5f)+"/"+
            (int)b.getChar(20)+"/"+state(b);
    }
    static String Views(){
        ByteBuffer b=ByteBuffer.wrap(new byte[]{8,9,10,11,12,13},1,4).order(ByteOrder.LITTLE_ENDIAN);
        b.mark(); b.position(2);
        ByteBuffer d=b.duplicate(), s=b.slice(), a=b.slice(1,3);
        d.reset(); s.put((byte)20); a.put(0,(byte)7);
        return (d.order()==ByteOrder.BIG_ENDIAN && s.order()==ByteOrder.BIG_ENDIAN && a.order()==ByteOrder.BIG_ENDIAN)+
            "/"+state(d)+"/"+state(s)+"/"+state(a)+"/"+s.arrayOffset()+"/"+a.arrayOffset()+"/"+span(b.array());
    }
    static String Cursors(){
        Buffer b=ByteBuffer.allocate(16);
        b.mark().position(5).reset(); String start=state(b);
        b.position(9).mark().limit(7);
        try {b.reset();}catch(InvalidMarkException expected){start+="m";}
        b.mark().position(0);
        try {b.reset();}catch(IllegalStateException expected){start+="s";}
        b.clear().position(5).flip();
        b.position(5).mark().rewind();
        try {b.reset();}catch(RuntimeException expected){start+="r";}
        return start+"/"+state(b)+"/"+b.hasRemaining()+"/"+b.isDirect()+"/"+b.hasArray();
    }
    static String Bulk(){
        ByteBuffer b=ByteBuffer.allocate(12);
        byte[] first={-4,-3,-2,-1,0};
        b.put(first,1,4).put(5,first,0,4);
        b.put(8,new byte[]{11,12,13,14});
        byte[] out=new byte[5]; b.get(6,out,1,3);
        byte[] rest=new byte[2]; b.get(10,rest);
        ByteBuffer b2=ByteBuffer.allocate(8);
        b2.put(b.duplicate().slice());
        b2.rewind(); b.put(1,b2,2,5);
        return state(b)+"/"+state(b2)+"/"+span(b.array())+"/"+span(out)+"/"+span(rest);
    }
    static String Overlap(){
        ByteBuffer b=ByteBuffer.wrap(new byte[]{1,2,3,4,5,6});
        ByteBuffer a=b.duplicate(); a.limit(4); b.position(2);
        b.put(a);
        String data=span(b.array());
        b.clear().position(1);
        b.get(b.array(),0,5);
        b.position(2).mark();
        b.compact();
        try { b.reset(); } catch(InvalidMarkException expected){ data+="m"; }
        return data+"/"+span(b.array())+"/"+state(a)+"/"+state(b);
    }
    static String Limits(){
        ByteBuffer b=ByteBuffer.wrap(new byte[]{9,8,7,6});
        byte[] other={1,2,3};
        b.limit(3).position(2);
        String log="";
        try {b.getInt();}catch(BufferUnderflowException expected){log+="u";}
        try {b.putLong(7);}catch(BufferOverflowException expected){log+="o";}
        try {b.getShort(2);}catch(IndexOutOfBoundsException expected){log+="i";}
        try {b.putInt(-1,3);}catch(IndexOutOfBoundsException expected){log+="p";}
        try {b.get(other);}catch(BufferUnderflowException expected){log+="g";}
        try {b.put(other);}catch(BufferOverflowException expected){log+="w";}
        try {b.put(other,2,2);}catch(IndexOutOfBoundsException expected){log+="b";}
        try {b.limit(-1);}catch(IllegalArgumentException expected){log+="l";}
        try {b.position(4);}catch(IllegalArgumentException expected){log+="x";}
        try {b.put(b);}catch(IllegalArgumentException expected){log+="s";}
        try {b.slice(3,1);}catch(IndexOutOfBoundsException expected){log+="a";}
        return log+"/"+state(b)+"/"+span(b.array())+"/"+span(other);
    }
    static String ReadOnly(){
        ByteBuffer b=ByteBuffer.wrap(new byte[]{1,2,3,4});
        ByteBuffer r=b.asReadOnlyBuffer();
        b.putInt(0,0x12345678);
        String s="";
        if(r.isReadOnly() && !r.hasArray() && r.slice().isReadOnly() && r.duplicate().isReadOnly()) s+="r";
        try {r.array();}catch(ReadOnlyBufferException expected){s+="a";}
        try {r.arrayOffset();}catch(UnsupportedOperationException expected){s+="o";}
        try {r.putInt(3);}catch(ReadOnlyBufferException expected){s+="i";}
        try {r.put(new byte[]{9});}catch(ReadOnlyBufferException expected){s+="b";}
        try {r.compact();}catch(ReadOnlyBufferException expected){s+="c";}
        return s+"/"+r.getInt()+"/"+state(b);
    }
    static String Invalid(){
        String s="";
        try {ByteBuffer.wrap(null);}catch(NullPointerException expected){s+="n";}
        try {ByteBuffer.allocate(-1);}catch(IllegalArgumentException expected){s+="a";}
        try {ByteBuffer.wrap(new byte[3],1,3);}catch(IndexOutOfBoundsException expected){s+="w";}
        try {ByteBuffer.wrap(new byte[3],0,Integer.MAX_VALUE);}catch(IndexOutOfBoundsException expected){s+="r";}
        ByteBuffer empty=ByteBuffer.wrap(new byte[0]);
        empty.get(new byte[0]).put(new byte[0]).compact();
        return s+"/"+state(empty)+"/"+empty.hasRemaining();
    }
}
`

const names=['Decode','Malformed','Actions','Charsets','Chars','Wrap','Orders','Numbers','Views','Cursors','Bulk','Overlap','Limits','ReadOnly','Invalid']
let fixture
for(const [i,name] of names.entries()) test('SDK ByteBuffer matches Java for '+name,sdkTest,t=>{
  fixture ??= javaFixture({imports,checks,names,minApi:26})
  const {guest,draw}=runtime(fixture.dex,'Check'+name)
  t.after(()=>guest.close())
  assert.deepEqual(draw(),[fixture.expected[i]])
})

// D8 need not include either backing array type when the application
// uses only buffers. The guest still has to retain the shared storage.
let buffers
function bufferImage(){
  return buffers ??=compileJava(`
    import android.app.Activity;
    import android.os.Bundle;
    import android.widget.TextView;
    import java.lang.ref.WeakReference;
    import java.nio.ByteBuffer;
    import java.nio.ByteOrder;
    import java.nio.CharBuffer;
    import java.nio.charset.StandardCharsets;
    class Probe extends Activity {
      static ByteOrder nativeOrder;
      static ByteBuffer held;
      static CharBuffer chars;
      static WeakReference<Object> witness;
      Object churn;
      public void onCreate(Bundle state){
        super.onCreate(state);
        String result="bad";
        if(held==null){
          nativeOrder=ByteOrder.nativeOrder();
          ByteBuffer base=ByteBuffer.allocate(13);
          base.putInt(3,0xf1234567);
          base.position(3).limit(10);
          held=base.slice();
          held.mark();
          ByteBuffer input=ByteBuffer.allocate(4);
          input.putInt(0x21414243).rewind();
          CharBuffer decoded=StandardCharsets.UTF_8.decode(input);
          decoded.position(1);
          chars=decoded.slice().asReadOnlyBuffer();
          if(held.hasArray() && held.arrayOffset()==3 && held.capacity()==7 && held.getInt()==0xf1234567 &&
              held.getShort()==0 && nativeOrder==ByteOrder.LITTLE_ENDIAN && chars.toString().equals("ABC")) result="held";
        } else {
          held.reset();
          if(witness.get()==null && held.getInt()==0xf1234567 && nativeOrder==ByteOrder.nativeOrder() &&
              held.order()==ByteOrder.BIG_ENDIAN && held.arrayOffset()==3 &&
              chars.isReadOnly() && chars.toString().equals("ABC")) result="live";
        }
        witness=new WeakReference<>(new Object());
        for(int i=0;i<750;i++) churn=new Object();
        TextView label=new TextView(this); label.setText(result); setContentView(label);
      }
    }
    class Capacity extends Activity {
      public void onCreate(Bundle state) {
        super.onCreate(state);
        ByteBuffer b=ByteBuffer.allocate(1048576);
        b.putLong(1048568,-17L);
        TextView label=new TextView(this);
        if(b.getLong(1048568)==-17L && b.getInt(0)==0) label.setText("full");
        setContentView(label);
      }
    }
    class Oversize extends Activity {
      public void onCreate(Bundle state) { super.onCreate(state); ByteBuffer.allocate(1048577); }
    }
    class TooManyChars extends Activity {
      public void onCreate(Bundle state) { super.onCreate(state); CharBuffer.allocate(32769); }
    }
    class Direct extends Activity {
      public void onCreate(Bundle state) { super.onCreate(state); ByteBuffer.allocateDirect(8); }
    }
    class Incremental extends Activity {
      public void onCreate(Bundle state) {
        super.onCreate(state);
        StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.allocate(2),CharBuffer.allocate(2),false);
      }
    }
  `,26)
}
test('Heap buffers, decoded characters and slices survive collection without byte[] or char[] type IDs',sdkTest,t=>{
  const dex=bufferImage()
  assert.equal(Buffer.from(dex).includes(Buffer.from([2,91,66,0])),false)
  assert.equal(Buffer.from(dex).includes(Buffer.from([2,91,67,0])),false)
  const {guest,draw}=runtime(dex)
  t.after(()=>guest.close())
  assert.deepEqual(draw(),['held'])
  const wide=metrics(byId.get('galaxy-z-fold8'),true,false)
  for(let i=0;i<5;i++){
    assert.equal(guest.configure(i%2?phone:wide,false),true)
    assert.deepEqual(draw(),['live'])
  }
})

test('Buffer capacity follows the guest array bound and direct or incremental APIs fail explicitly',sdkTest,t=>{
  const dex=bufferImage()
  const {guest,draw}=runtime(dex,'Capacity')
  t.after(()=>guest.close())
  assert.deepEqual(draw(),['full'])
  assert.throws(()=>runtime(dex,'Oversize'),/capacity exceeds the guest array limit/)
  assert.throws(()=>runtime(dex,'TooManyChars'),/capacity exceeds the guest array limit/)
  assert.throws(()=>runtime(dex,'Direct'),/ByteBuffer.*allocateDirect/)
  assert.throws(()=>runtime(dex,'Incremental'),/CharsetDecoder.*decode/)
})

test('ByteBuffer.wrap keeps a shared real byte[] through relocation and supplies its current contents',sdkTest,t=>{
  const dex=compileJava(`
    import android.app.Activity;
    import android.os.Bundle;
    import android.widget.TextView;
    import java.nio.ByteBuffer;
    class Probe extends Activity {
      static ByteBuffer base,view;
      static byte[] data;
      Object churn;
      public void onCreate(Bundle state){
        super.onCreate(state);
        if(base==null){
          data=new byte[]{1,2,3,4,5};
          base=ByteBuffer.wrap(data);
          base.position(1);
          view=base.slice();
        }
        data[1]++;
        view.put(1,(byte)(view.get(0)+10));
        TextView label=new TextView(this);
        if(view.array()==data && base.get(2)==view.get(1)) label.setText(""+base.get(2));
        setContentView(label);
        for(int i=0;i<750;i++) churn=new Object();
      }
    }
  `,26)
  const {guest,draw}=runtime(dex)
  t.after(()=>guest.close())
  assert.deepEqual(draw(),['13'])
  assert.equal(guest.configure(metrics(byId.get('galaxy-z-fold8'),true,false),false),true)
  assert.deepEqual(draw(),['14'])
  assert.equal(guest.configure(phone,false),true)
  assert.deepEqual(draw(),['15'])
})
