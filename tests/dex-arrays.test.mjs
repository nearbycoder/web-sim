import assert from 'node:assert/strict'
import test from 'node:test'
import { javaFixture, runtime, sdkTest } from './dex-helpers.mjs'

// Exercise the same methods with the desktop JDK and with classes.dex
// built by Android SDK 35. Each DEX entry runs in a fresh Activity task.
const cases = {
  NarrowPrimitives: `
    byte[] b = {8,127,-1,-128,0,-1,31,-7};
    short[] s = {8,32767,-1,-32768,0,20000,2,-9,-7};
    char[] c = {8,65535,0,32768,1,65534,1,17,3,7};
    Arrays.sort(b,1,b.length-1);
    Arrays.sort(s,1,s.length-1);
    Arrays.sort(c,1,c.length-1);
    String result = narrow(b,s,c);
    Arrays.sort(b); Arrays.sort(s); Arrays.sort(c);
    return result + "|" + narrow(b,s,c);`,
  SignedIntegers: `
    int[] a = {6,Integer.MAX_VALUE,-2,0,1,Integer.MIN_VALUE,1,-3,-3,7,-4};
    long[] b = {4,Long.MIN_VALUE,Long.MAX_VALUE,0,-1,1,9007199254740993L,
                -9007199254740992L,9007199254740992L,-9007199254740993L,-2};
    Arrays.sort(a,1,a.length-1);
    Arrays.sort(b,1,b.length-1);
    String result = integers(a,b);
    Arrays.sort(a); Arrays.sort(b);
    return result + "|" + integers(a,b);`,
  FloatOrder: `
    float[] a = {4,Float.NaN,-0f,0f,Float.MIN_VALUE,-Float.MIN_VALUE,
      Float.POSITIVE_INFINITY,Float.intBitsToFloat(0xffc01234),Float.NEGATIVE_INFINITY,0f,-0f,-4};
    Arrays.sort(a,1,a.length-1);
    String result = floats(a);
    Arrays.sort(a);
    return result + "|" + floats(a);`,
  DoubleOrder: `
    double[] a = {7,Double.longBitsToDouble(0xfff8000000004321L),-0.0,0.0,-Double.MIN_VALUE,
      Double.MIN_VALUE,Double.NEGATIVE_INFINITY,1,-5.5,Double.NaN,Double.POSITIVE_INFINITY,-7};
    Arrays.sort(a,1,a.length-1);
    String result = doubles(a);
    Arrays.sort(a);
    return result + "|" + doubles(a);`,
  MergeTails: `
    String result = "";
    for (int n : new int[]{0,1,2,3,4,5,7,8,9,15,16,17,31,32,33,63,64,65,127,128,129,257,513}) {
        int[] a = new int[n+2];
        a[0] = 700; a[n+1] = -800;
        for (int i = 1; i <= n; i++) a[i] = (n-i)*503%71-35;
        Arrays.sort(a,1,n+1);
        int hash = 0;
        for (int v : a) hash = hash*31+v;
        result += hash + ";";
    }
    return result;`,
  LargeMerge: `
    // A 16,385-element run needs one merge level beyond 2^14.
    long[] a = new long[16385];
    a[0] = Long.MAX_VALUE; a[1] = 1; a[8192] = -2; a[16384] = Long.MIN_VALUE;
    Arrays.sort(a);
    return a[0] + "/" + a[1] + "/" + a[2] + "/" + a[8192] + "/" + a[16383] + "/" + a[16384];`,
  ObjectRanges: `
    Row[] a = rows();
    Row left = a[0], right = a[7], first = a[1], second = a[3];
    List<Row> backing = Arrays.asList(a);
    Arrays.sort(a,1,7,new Reverse());
    String result = names(a) + "/" + (left == a[0] && right == a[7]) + "/" +
      (first == backing.get(1) && second == backing.get(2));
    Arrays.sort(a,1,7);
    result += "/" + names(a) + "/" + backing.get(3).name;
    Row old = backing.set(1,new Row(3,"G"));
    Arrays.sort(a,1,7,(Comparator<Row>)null);
    return result + "/" + old.name + "/" + names(a) + "/" + backing.get(6).name;`,
  StableObjects: `
    Row[] a = rows();
    Arrays.sort(a,new Reverse());
    String result = names(a);
    Arrays.sort(a);
    result += "/" + names(a);
    Arrays.sort(a,(Comparator<Row>)null);
    return result + "/" + names(a);`,
  NullAwareComparator: `
    Row[] a = {null,new Row(2,"a"),null,new Row(1,"b"),new Row(1,"c"),null};
    Arrays.sort(a,new Nullable());
    return names(a);`,
  BoxedArrays: `
    Float n1 = Float.valueOf(Float.intBitsToFloat(0x7fc12345)), n2 = Float.valueOf(Float.NaN);
    Float[] fs = {n1,0f,-0f,Float.NEGATIVE_INFINITY,n2,Float.POSITIVE_INFINITY};
    Double[] ds = {Double.NaN,-Double.MIN_VALUE,-0.0,0.0,Double.POSITIVE_INFINITY,-1.5};
    Byte[] bs = {127,0,-1,-128}; Short[] ss = {32767,-32768,1,-1};
    Long[] ls = {9007199254740993L,Long.MIN_VALUE,9007199254740992L,-99L,Long.MAX_VALUE};
    Boolean[] flags = {true,false,true,false};
    Arrays.sort(fs); Arrays.sort(ds); Arrays.sort(bs); Arrays.sort(ss); Arrays.sort(ls); Arrays.sort(flags);
    String result = (fs[4] == n1 && fs[5] == n2) + "|";
    for (float f : fs) result += Float.floatToIntBits(f) + ";";
    for (double d : ds) result += Double.doubleToLongBits(d) + ";";
    for (byte b : bs) result += b + ";";
    for (short s : ss) result += s + ";";
    for (long l : ls) result += l + ";";
    for (boolean b : flags) result += b + ";";
    return result;`,
  Lexical: `
    String[] a = {"left","ab","a","a\\0z","A","🌿","\ue000","","a","right"};
    Arrays.sort(a,1,a.length-1);
    String s = "";
    for (String v : a) s += "[" + v + "]";
    return s;`,
  Nested: `
    Row[] a = rows();
    NestedComparator cmp = new NestedComparator();
    Arrays.sort(a,1,7,cmp);
    return names(a) + "/" + cmp.ran;`,
  EmptyRanges: `
    Row[] a = rows();
    Reject reject = new Reject(1);
    Arrays.sort(new int[0]); Arrays.sort(new Row[0],reject);
    Arrays.sort(a,0,0,reject); Arrays.sort(a,7,8,reject); Arrays.sort(a,8,8,reject);
    Arrays.sort(new Row[]{null});
    return names(a) + "/" + reject.calls;`,
  BadRanges: `
    Row[] a = rows(); int[] ints = {3,1,2};
    Reject reject = new Reject(1);
    String s = "";
    try { Arrays.sort(a,6,2,reject); } catch (IllegalArgumentException e) { s += "A"; }
    try { Arrays.sort(ints,-1,-2); } catch (IllegalArgumentException e) { s += "B"; }
    try { Arrays.sort(a,-1,4,reject); } catch (IndexOutOfBoundsException e) { s += "C"; }
    try { Arrays.sort(ints,0,4); } catch (IndexOutOfBoundsException e) { s += "D"; }
    try { Arrays.sort((Row[])null,reject); } catch (NullPointerException e) { s += "E"; }
    try { Arrays.sort((long[])null); } catch (NullPointerException e) { s += "F"; }
    return s + "/" + reject.calls + "/" + names(a) + "/" + ints[0];`,
  ArrayBounds: `
    Row[] a = rows();
    String s = "";
    try { Arrays.sort(a,2,a.length+1,new Reverse()); }
    catch (ArrayIndexOutOfBoundsException e) { s += "A"; }
    catch (IndexOutOfBoundsException e) { s += "wrong"; }
    try { Arrays.sort(new float[2],-1,2); }
    catch (ArrayIndexOutOfBoundsException e) { s += "B"; }
    catch (IndexOutOfBoundsException e) { s += "wrong"; }
    return s + "/" + names(a);`,
  NaturalNull: `
    String s = "";
    try { Arrays.sort(new String[]{"a",null,"c"}); } catch (NullPointerException e) { s += "A"; }
    try { Arrays.sort(new Row[]{null,new Row(1,"x")},(Comparator<Row>)null); }
    catch (NullPointerException e) { s += "B"; }
    Row[] next = rows(); Arrays.sort(next);
    return s + "/" + names(next);`,
  Heterogeneous: `
    String s = "";
    try { Arrays.sort(new Object[]{Integer.valueOf(2),"two"}); } catch (ClassCastException e) { s += "A"; }
    try { Arrays.sort(new Object[]{"two",Integer.valueOf(2)}); } catch (ClassCastException e) { s += "B"; }
    try { Arrays.sort(new Object[]{Long.valueOf(2),Double.valueOf(2)}); } catch (ClassCastException e) { s += "C"; }
    Object[] a = {Integer.valueOf(0),"b","a",Long.valueOf(9)};
    Arrays.sort(a,1,3);
    return s + "/" + a[1] + a[2];`,
  CaughtComparator: `
    Row[] a = rows();
    Reject reject = new Reject(4);
    String caught = "none";
    try { Arrays.sort(a,1,7,reject); } catch (IllegalArgumentException e) { caught = e.getMessage(); }
    // An exception can escape several nested callback continuations.
    try { Arrays.sort(a,new ThrowNested()); }
    catch (IllegalArgumentException e) { caught += "/" + e.getMessage(); }
    Row[] next = rows();
    Arrays.sort(next,new Reverse());
    return caught + "/" + reject.calls + "/" + names(next);`,
}

const imports = 'import java.util.*;'
const names = Object.keys(cases)
const checks = `
class Row implements Comparable<Row> {
    int key;
    String name;
    Row(int key,String name) { this.key = key; this.name = name; }
    public int compareTo(Row other) { return Integer.compare(key,other.key); }
}
class Reverse implements Comparator<Row> {
    public int compare(Row a, Row b) { return Integer.compare(b.key,a.key); }
}
class Nullable implements Comparator<Row> {
    public int compare(Row a, Row b) {
        return a == b ? 0 : a == null ? -1 : b == null ? 1 : Integer.compare(a.key,b.key);
    }
}
class Reject implements Comparator<Row> {
    int calls,limit;
    Reject(int limit) { this.limit = limit; }
    public int compare(Row a, Row b) {
        if (++calls == limit) throw new IllegalArgumentException("rejected");
        return a.compareTo(b);
    }
}
class ThrowNested implements Comparator<Row> {
    public int compare(Row a, Row b) {
        Arrays.sort(Checks.rows(),1,7,new Reject(2));
        return 0;
    }
}
class NestedComparator implements Comparator<Row> {
    boolean ran;
    public int compare(Row a,Row b) {
        int[] primitive = {17,4,-5,2,-9};
        Arrays.sort(primitive,1,4);
        Row[] nested = Checks.rows();
        Arrays.sort(nested,1,7,new Reverse());
        if (!"XACFBEDY".equals(Checks.names(nested)) || primitive[1] != -5 || primitive[3] != 4)
            throw new IllegalStateException("nested array");
        Collections.sort(Arrays.asList(nested));
        if (!"XDBEACFY".equals(Checks.names(nested))) throw new IllegalStateException("nested list");
        try { Arrays.sort(nested,new Reject(2)); }
        catch (IllegalArgumentException e) { ran = true; }
        return a.compareTo(b);
    }
}
class Checks {
    static Row[] rows() {
        return new Row[]{new Row(-99,"X"),new Row(2,"A"),new Row(1,"B"),new Row(2,"C"),
            new Row(0,"D"),new Row(1,"E"),new Row(2,"F"),new Row(99,"Y")};
    }
    static String names(Row[] rows) {
        String s = "";
        for (Row row : rows) s += row == null ? "_" : row.name;
        return s;
    }
    static String narrow(byte[] b,short[] s,char[] c) {
        String out = "";
        for (byte v : b) out += v + ";";
        for (short v : s) out += v + ";";
        for (char v : c) out += (int)v + ";";
        return out;
    }
    static String integers(int[] a,long[] b) {
        String out = "";
        for (int v : a) out += v + ";";
        for (long v : b) out += v + ";";
        return out;
    }
    static String floats(float[] a) {
        String out = "";
        int bits = 0;
        for (float v : a) { out += Float.floatToIntBits(v) + ";"; bits ^= Float.floatToRawIntBits(v); }
        return out + bits;
    }
    static String doubles(double[] a) {
        String out = "";
        long bits = 0;
        for (double v : a) { out += Double.doubleToLongBits(v) + ";"; bits ^= Double.doubleToRawLongBits(v); }
        return out + bits;
    }
    ${names.map(name=>'static String '+name+'() { '+cases[name]+' }').join('\n')}
}`

const android = `
class Repeated extends Activity {
    final Row[] values = Checks.rows();
    final List<Row> backing = Arrays.asList(values);
    final Reverse reverse = new Reverse();
    final int[] scratch = new int[1025];
    int phase;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        android.widget.Button b = new android.widget.Button(this);
        b.setAllCaps(false);
        b.setText("ready");
        b.setOnClickListener(v->b.setText(step()));
        setContentView(b);
    }
    String step() {
        // A private sort copy should never publish partially sorted values
        // on a guest exception. This is a VM guarantee, outside the JDK API.
        String before = Checks.names(values);
        try { Arrays.sort(values,1,7,new Reject(4)); return "missing throw"; }
        catch (IllegalArgumentException e) {
            if (!Checks.names(values).equals(before)) return "partial update";
        }
        Object[] pressure = new Object[520];
        for (int i=0;i<pressure.length;i++) pressure[i] = new Object();
        if (pressure[0] == pressure[519]) return "identity";
        for (int i=0;i<10;i++) {
            scratch[0] = 99; scratch[1024] = -99;
            scratch[1] = 10; scratch[1023] = -1;
            Arrays.sort(scratch,1,1024);
            if (scratch[0] != 99 || scratch[1024] != -99 || scratch[1] != -1 || scratch[1023] != 10)
                return "primitive";
        }
        phase++;
        Arrays.sort(values,1,7,(phase & 1) == 1 ? reverse : null);
        return phase + "/" + Checks.names(values) + "/" + backing.get(1).name;
    }
}
`

let fixture
test.before(()=>{
  if (!sdkTest.skip) fixture = javaFixture({imports,checks,names,android})
})
for (const [i,name] of names.entries()) {
  const label = name.replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase()
  test('Arrays.sort agrees with the JDK on '+label,sdkTest,t=>{
    const {guest,draw} = runtime(fixture.dex,'Check'+name)
    t.after(()=>guest.close())
    assert.deepEqual(draw(),[fixture.expected[i]])
  })
}

test('Arrays.sort retains backing storage and comparator through exceptions and repeated collection',sdkTest,t=>{
  const {guest,draw,click} = runtime(fixture.dex,'Repeated')
  t.after(()=>guest.close())
  assert.deepEqual(draw(),['ready'])
  for (let i=1;i<=16;i++) assert.deepEqual(click(),[i+(i%2 ? '/XACFBEDY/A' : '/XDBEACFY/D')])
})
