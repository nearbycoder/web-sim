import assert from 'node:assert/strict'
import test from 'node:test'
import {javaFixture,runtime,sdkTest} from './dex-helpers.mjs'

// Compare D8's guest results with a stock JDK, including method overrides,
// null and exception paths which a bytewise array comparison would miss.
const imports=`
import java.util.*;
import java.lang.reflect.*;
import java.security.*;
import java.io.IOException;
`
const cases={
  Primitives:`
    int[] a={-1,2,4};
    boolean[] b={true,false,false};
    short[] s={0,-1,-88};
    byte[] t={-128,127,-1,0};
    char[] c={'x',0,65535};
    long[] d={-1L,0x1bdef00475353a12L,Long.MIN_VALUE};
    if (!Arrays.equals(a,new int[]{-1,2,4}) || !Arrays.equals(b,new boolean[]{true,false,false})
        || Arrays.equals(s,new short[]{0,-1,88}) || Arrays.equals(t,(byte[])null)
        || !Arrays.equals(c,Arrays.copyOfRange(c,0,c.length)) ||
        !Arrays.equals(d,new long[]{-1L,0x1bdef00475353a12L,Long.MIN_VALUE})) return "equality";
    return Arrays.hashCode(a)+"/"+Arrays.hashCode(b)+"/"+Arrays.hashCode(s)+"/"+Arrays.hashCode(t)+"/"+
        Arrays.hashCode(c)+"/"+Arrays.hashCode(d)+"/"+Arrays.hashCode((byte[])null);`,
  Floating:`
    float[] a={Float.intBitsToFloat(0x7fc00002),-0.0f,4.5f};
    float[] b={Float.NaN,-0.0f,4.5f};
    double[] x={Double.longBitsToDouble(0x7ff0000000000001L),-0.0,3.25};
    double[] y={Double.NaN,-0.0,3.25};
    if (!Arrays.equals(a,b) || !Arrays.equals(x,y)) return "nan";
    b[1]=0.0f; y[1]=0.0;
    return Arrays.equals(a,b)+"/"+Arrays.equals(x,y)+"/"+Arrays.hashCode(a)+"/"+Arrays.hashCode(x);`,
  Slices:`
    int[] x=Arrays.copyOfRange(new int[]{4,5,6},2,6);
    Arrays.fill(x,1,3,23);
    if (!Arrays.equals(x,new int[]{6,23,23,0})) return "fill";
    String[] s=Arrays.copyOfRange(new Object[]{"hello",null},0,3,String[].class);
    if (s[2]!=null || !"hello".equals(s[0]) || s.getClass()!=String[].class) return "typed";
    int count=0;
    try { Arrays.copyOfRange(x,1,0); } catch(IllegalArgumentException expected){count++;}
    try { Arrays.copyOfRange(x,-1,4); } catch(IndexOutOfBoundsException expected){count++;}
    try { Arrays.copyOfRange(x,5,7); } catch(IndexOutOfBoundsException expected){count++;}
    try { Arrays.copyOfRange(new Object[]{new Object()},0,1,String[].class); }
    catch(ArrayStoreException expected){count++;}
    return ""+count;`,
  Overrides:`
    trace=0;
    Box[] a={new Box(1),null,new Box(2),new Box(9)};
    Object[] b={new Box(1),null,new Box(3),new Box(9)};
    if (Arrays.equals(a,b) || trace!=12) return "short"+trace;
    b[2]=new Box(2); trace=0;
    try { Arrays.equals(a,b); return "no failure"; }
    catch (IllegalArgumentException expected) { if(trace!=129)return "order"; }
    a[3]=null; b[3]=null;
    return Arrays.equals(a,b)+"/"+Arrays.hashCode(a)+"/"+Arrays.hashCode(b);`,
  Text:`
    String word="p🌠q";
    char[] dst={'-','-','-','-','-'};
    word.getChars(1,3,dst,2);
    new StringBuilder(word).getChars(0,1,dst,0);
    int n=0;
    try { word.getChars(-1,1,dst,1); } catch(IndexOutOfBoundsException e){n++;}
    try { word.getChars(0,3,dst,4); } catch(IndexOutOfBoundsException e){n++;}
    try { word.charAt(10); } catch(IndexOutOfBoundsException e){n++;}
    return new String(dst)+"/"+n;`,
  Categories:`
    int result=1;
    int[] codes={0,32,35,39,40,41,46,48,57,58,64,65,90,97,126,127,233,0x2160,0x345,0x66a,
        0x3000,0xd801,0x10000,0x10400,0x1d7ce,0x1f308,0x110000,-1};
    for (int c:codes) result=31*result+Character.getType(c)
      +(Character.isLetterOrDigit(c)?32:0)+(Character.isDigit(c)?64:0)
      +(Character.isUpperCase(c)?128:0)+(Character.isLowerCase(c)?256:0);
    return result+"/"+Character.isLetter('水')+"/"+Character.isLetterOrDigit('Σ')+"/"+
        (int)Character.toUpperCase('é')+"/"+(int)Character.toLowerCase('T');`,
  Capacity:`
    ArrayList<String> values=new ArrayList<>();
    values.add("hello");
    Iterator<String> first=values.iterator();
    values.ensureCapacity(3);
    if(!first.next().equals("hello"))return "no growth";
    Iterator<String> second=values.iterator();
    values.ensureCapacity(64);
    try{second.next(); return "not invalidated";}catch(ConcurrentModificationException ok){}
    Iterator<String> third=values.iterator();
    values.trimToSize();
    try{third.next(); return "not trimmed";}catch(ConcurrentModificationException ok){}
    return Collections.EMPTY_LIST==Collections.emptyList() && Collections.EMPTY_MAP==Collections.emptyMap()
       && Collections.EMPTY_SET==Collections.emptySet() ? values.get(0) : "identity";`,
  Causes:`
    Exception cause=new Exception("original");
    Exception top=new Exception("wrapped");
    if(top.initCause(cause)!=top || top.getCause()!=cause) return "cause";
    int count=0;
    try{top.initCause(null);}catch(IllegalStateException expected){count++;}
    try{cause.initCause(cause);}catch(IllegalArgumentException expected){count++;}
    cause.initCause(null);
    try{cause.initCause(top);}catch(IllegalStateException expected){count++;}
    return ""+count+"/"+top.toString()+"/"+cause;`,
  ClassCast:`
    Object o="ok";
    if (String.class.cast(o)!=o || String.class.cast(null)!=null) return "cast";
    try { String.class.cast(new Object()); return "accepted"; }
    catch(ClassCastException expected) { return "ok"; }`,
  Actions:`
    String result=AccessController.doPrivileged(new PrivilegedAction<String>(){
        public String run(){return "ran";}
    });
    try{AccessController.doPrivileged(new PrivilegedExceptionAction<Object>(){
      public Object run() throws IOException {throw new IOException("test");}
    });return "lost checked";}catch(PrivilegedActionException expected){
      result+="/"+(expected.getCause()==expected.getException())+"/"+expected.getException().getMessage();
    }
    try{AccessController.doPrivileged(new PrivilegedExceptionAction<Object>(){
      public Object run(){throw new IllegalArgumentException("stop");}
    });return "lost unchecked";}catch(IllegalArgumentException expected){return result+"/ok";}`,
}
const names=Object.keys(cases)
const checks=`
@SuppressWarnings({"deprecation","removal","unchecked"})
class Checks {
  static int trace;
  static class Box {
    final int n;
    Box(int n){this.n=n;}
    public int hashCode(){return n*17;}
    public boolean equals(Object other){
      trace=trace*10+n;
      if (n==9) throw new IllegalArgumentException("stop");
      return other instanceof Box && Arrays.equals(new Object[]{"a",Integer.valueOf(n)},new Object[]{"a",Integer.valueOf(((Box)other).n)});
    }
  }
  ${Object.entries(cases).map(([name,body])=>'static String '+name+'() throws Exception {'+body+'}').join('\n')}
}
`
let fixture
for (const [index,name] of names.entries()) test('DEX matches Java for '+name,sdkTest,t=>{
  fixture ??= javaFixture({imports,checks,names,minApi:26})
  const vm=runtime(fixture.dex,'Check'+name)
  t.after(()=>vm.guest.destroy())
  assert.deepEqual(vm.draw(),[fixture.expected[index]])
})

