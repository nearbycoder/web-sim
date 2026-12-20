import assert from 'node:assert/strict'
import test from 'node:test'
import { runtime, sdkTest } from './dex-helpers.mjs'
import { compileWindowProbe } from './dex-window-helpers.mjs'

// The compile-time signature is excluded from DEX, just as it is when an
// Android library compiles against a hidden SDK type.
const sdk = {'sun.misc':{Unsafe:`final class Unsafe {
  public native int arrayBaseOffset(Class<?> array);
  public native int arrayIndexScale(Class<?> array);
  public native byte getByte(Object a, long off);
  public native void putByte(Object a, long off, byte value);
  public native int getInt(Object a, long off);
  public native boolean compareAndSwapInt(Object a, long off, int expect, int value);
  public native void putLong(Object a, long off, long value);
  public native long getLong(Object a, long off);
  public native void putObject(Object a, long off, Object value);
  public native Object getObject(Object a, long off);
  public native long objectFieldOffset(java.lang.reflect.Field f);
}`}}

const source = `
import android.app.Activity;
import android.widget.TextView;
import java.lang.reflect.Field;
import sun.misc.Unsafe;
interface Marker {}
class Data implements Marker { int number=41; }
class Probe extends Activity {
  String check(Unsafe u) throws Exception {
    Field member=Data.class.getDeclaredField("number");
    Data obj=new Data();
    long handle=u.objectFieldOffset(member);
    if(u.getInt(obj,handle)!=41) return "field";
    long b=u.arrayBaseOffset(byte[].class);
    byte[] bytes={1,2,3};
    u.putByte(bytes,b+1,(byte)-2);
    if(bytes[0]!=1 || bytes[2]!=3 || u.getByte(bytes,b+1)!=-2) return "byte";
    int[] ints={1,3};
    long i=u.arrayBaseOffset(int[].class)+u.arrayIndexScale(int[].class);
    if(u.compareAndSwapInt(ints,i,2,5) || !u.compareAndSwapInt(ints,i,3,9) ||
       u.getInt(ints,i)!=9 || ints[0]!=1) return "int";
    long[] longs={4,5};
    long l=u.arrayBaseOffset(long[].class)+u.arrayIndexScale(long[].class);
    u.putLong(longs,l,0x100000002L);
    if(u.getLong(longs,l)!=0x100000002L || longs[0]!=4) return "long";
    String[] strings={"one",null};
    long o=u.arrayBaseOffset(String[].class)+u.arrayIndexScale(String[].class);
    u.putObject(strings,o,"two");
    if(!"two".equals(u.getObject(strings,o)) || !"one".equals(strings[0]))return "object";
    try { u.putObject(strings,o,obj);return "type"; } catch(ArrayStoreException expected) {}
    try { u.getInt(bytes,b);return "cast"; } catch(IllegalArgumentException expected) {}
    try { u.getInt(ints,i-1);return "alignment"; } catch(IllegalArgumentException expected) {}
    try { u.getByte(null,b);return "null"; } catch(NullPointerException expected) {}
    try { u.getByte(bytes,b-1);return "negative"; } catch(IndexOutOfBoundsException expected) {}
    try { u.putByte(bytes,b+3,(byte)1);return "length"; } catch(IndexOutOfBoundsException expected) {}
    try { u.getInt(ints,i+0x100000000L);return "high"; } catch(IndexOutOfBoundsException expected) {}
    try { u.getInt(ints,handle);return "member"; } catch(IndexOutOfBoundsException expected) {}
    try { u.arrayIndexScale(null);return "null-class"; } catch(NullPointerException expected) {}
    try { u.arrayBaseOffset(String.class);return "class"; } catch(IllegalArgumentException expected) {}
    if(!"two".equals(strings[1]) || obj.number!=41 || ints[1]!=9) return "integrity";
    if(Unsafe.class.getMethod("arrayBaseOffset",Class.class).getReturnType()!=int.class) return "signature";
    return "ok";
  }
  protected void onCreate(android.os.Bundle saved) {
    super.onCreate(saved);
    try {
      Field f=Unsafe.class.getDeclaredField("theUnsafe");
      f.setAccessible(true);
      TextView t=new TextView(this);
      t.setText(check((Unsafe)f.get(null)));
      setContentView(t);
    } catch(Exception e){throw new RuntimeException(e);}
  }
}
class Metadata extends Activity {
  protected void onCreate(android.os.Bundle saved) {
    super.onCreate(saved);
    boolean absent=false;
    try { String.class.getMethod("encodedLength",java.nio.charset.Charset.class); }
    catch(ReflectiveOperationException expected) { absent=true; }
    Class<?> type=Data.class;
    TextView t=new TextView(this);
    t.setText(absent && !type.isInterface() && type.equals(new Data().getClass()) &&
      type.hashCode()==System.identityHashCode(type) && !type.equals(Marker.class) &&
      Marker.class.isInterface() && java.util.List.class.isInterface() && !int[].class.isInterface() &&
      !int.class.isInterface() && !android.os.Bundle.class.isInterface() ? "ok":"metadata");
    setContentView(t);
    reportFullyDrawn();
  }
}
`
let image
for (const [activity,name] of [
  ['Probe','Typed guest arrays reject misaligned offsets, out-of-bounds accesses and mismatched types'],
  ['Metadata','Class identity, interfaces, optional String reflection and Activity draw reporting'],
]) test(name, sdkTest, t => {
  image ??= compileWindowProbe(source, sdk)
  const {guest,draw} = runtime(image,activity)
  t.after(()=>guest.close())
  assert.deepEqual(draw(),['ok'])
})
