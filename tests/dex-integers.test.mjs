import assert from 'node:assert/strict'
import test from 'node:test'
import {compileJava,javaFixture,runtime,sdkTest} from './dex-helpers.mjs'

// Use Java itself for every expected value. Nothing in JS converts a long
// to Number, including unsigned values between 2^63 and 2^64-1.
const cases = {}
for (const long of [false,true]) {
  const box = long?'Long':'Integer'
  const type = long?'long':'int'
  const part = long?'Long':'Int'
  const values = long?'0L,1L,-1L,Long.MIN_VALUE,Long.MAX_VALUE,0x123456789abcdef0L,-0x123456789abcdefL,0x80000000L,0x100000000L'
    :'0,1,-1,Integer.MIN_VALUE,Integer.MAX_VALUE,0x12345678,-0x1234567,0x8000,0x10000'
  const out = body => `
    ${type}[] values = {${values}};
    String result = "";
    ${body}
    return result;`
  cases[box+'BitOperations'] = out(`
    for (${type} x : values) {
      result += ${box}.highestOneBit(x) + "/" + ${box}.lowestOneBit(x) + "/" + ${box}.reverse(x)
        + "/" + ${box}.reverseBytes(x) + "/" + ${box}.numberOfLeadingZeros(x) + "/"
        + ${box}.numberOfTrailingZeros(x) + "/" + ${box}.bitCount(x) + "/" + ${box}.signum(x)
        + "/" + ${box}.hashCode(x) + "/" + ${box}.valueOf(x).hashCode() + ";";
    }`)
  cases[box+'Rotations'] = out(`
    for (${type} x : values) {
      ${type} hash = 1;
      for (int n : new int[]{Integer.MIN_VALUE,-127,-65,-64,-33,-32,-1,0,1,16,31,32,33,63,64,65,127,Integer.MAX_VALUE}) {
        hash = hash * 31 + ${box}.rotateLeft(x,n);
        hash = hash * 31 + ${box}.rotateRight(x,n);
      }
      result += hash + ";";
    }`)
  cases[box+'Order'] = out(`
    for (${type} x : values) {
      ${box} a = new ${box}(x);
      for (${type} y : values) {
        ${box} b = ${box}.valueOf(y);
        result += (char)('A' + (${box}.compare(x,y)+1)*9 + (${box}.compareUnsigned(x,y)+1)*3 + a.compareTo(b)+1);
      }
    }
    try { ${box}.valueOf(1).compareTo(null); }
    catch (NullPointerException expected) { result += "null"; }`)
  cases[box+'Arithmetic'] = out(`
    for (${type} x : values) {
      ${type} h = 1;
      for (${type} y : values) {
        h = 31*h + ${box}.min(x,y);
        h = 31*h + ${box}.max(x,y);
        h = 31*h + ${box}.sum(x,y);
      }
      result += h + ";";
    }`)
  cases[box+'BoxIdentity'] = out(`
    for (int n=-128;n<=127;n++) {
      ${box} value = ${box}.valueOf(n);
      if (value != ${box}.valueOf(n) || value != ${box}.valueOf(Integer.toString(n))
          || value == new ${box}(n) || value == ${box}.valueOf(n+256)) return "mismatch " + n;
    }
    result = "" + (${box}.valueOf(10) == ${box}.decode("0xa")) + "/"
      + (${box}.valueOf(-11) == ${box}.get${box}("sim.unspecified",-11));`)
  cases[box+'UnsignedDivision'] = out(`
    for (${type} x : values) {
      for (${type} y : new ${type}[]{1,3,-1,${box}.MIN_VALUE,${box}.MAX_VALUE}) {
        result += ${box}.divideUnsigned(x,y) + "/" + ${box}.remainderUnsigned(x,y) + ";";
      }
    }
    try { result += ${box}.divideUnsigned(1,0); }
    catch (ArithmeticException expected) { result += "div"; }
    try { result += ${box}.remainderUnsigned(-1,0); }
    catch (ArithmeticException expected) { result += "mod"; }`)
  cases[box+'SignedDivision'] = out(`
    ${type} zero = Integer.parseInt("0");
    for (${type} x : values) {
      ${type} q = x;
      try { q /= zero; result += "missed"; }
      catch (ArithmeticException e) { result += q + "/"; }
      try { q %= zero; result += "missed"; }
      catch (RuntimeException e) { result += q + "/"; }
      result += x / -1 + "/" + x % -1 + "/" + x / 7 + "/" + x % 7 + ";";
    }`)
  cases[box+'Strings'] = out(`
    for (${type} x : values) {
      result += ${box}.toBinaryString(x) + "/" + ${box}.toHexString(x) + "/" + ${box}.toOctalString(x)
        + "/" + ${box}.toUnsignedString(x) + "/" + ${box}.toString(x,36) + "/"
        + ${box}.toUnsignedString(x,36) + "/" + ${box}.toString(x,1) + "/" + ${box}.toUnsignedString(x,37) + ";";
    }`)
  cases[box+'Parsing'] = out(`
    for (${type} x : values) {
      String signed = ${box}.toString(x);
      String unsigned = ${box}.toUnsignedString(x);
      result += ${box}.parse${part}(signed) + "/" + ${box}.parseUnsigned${part}(unsigned) + "/"
        + ${box}.parse${part}(${box}.toString(x,36),36) + "/" + ${box}.parseUnsigned${part}(${box}.toHexString(x),16)
        + "/" + new ${box}(signed) + "/" + ${box}.valueOf(signed) + "/" + ${box}.valueOf(${box}.toString(x,7),7) + ";";
    }
    result += ${box}.parse${part}("+123") + "/" + ${box}.parseUnsigned${part}("+001") + "/"
      + ${box}.parse${part}("１２Ｆｂ",16) + "/" + ${box}.parse${part}("०७९") + "/" + ${box}.parse${part}("١٢٣");`)
  cases[box+'Decode'] = out(`
    for (String s : new String[]{"0","-0","0080","-021","010","+0X10","-#7f","+#00","0xabc",
        "${long?'-0x8000000000000000':'-0x80000000'}","0x","0x-10","-#-1","--1"," ","0b10"}) {
      try { result += ${box}.decode(s) + ";"; }
      catch (NumberFormatException bad) { result += "bad;"; }
    }
    try { ${box}.decode(null); } catch (NullPointerException e) { result += "null"; }`)
  cases[box+'BadNumbers'] = out(`
    for (String s : new String[]{null,""," ","1 ","+","-","+0","-0","00","1_0","\u0000","2.0",
        "${long?'-9223372036854775809':'-2147483649'}","${long?'9223372036854775808':'2147483648'}",
        "${long?'18446744073709551615':'4294967295'}","${long?'18446744073709551616':'4294967296'}"}) {
      try { result += ${box}.parse${part}(s) + "/"; } catch (NumberFormatException e) { result += "S"; }
      try { result += ${box}.parseUnsigned${part}(s) + "/"; } catch (NumberFormatException e) { result += "U"; }
    }
    try { ${box}.valueOf("10",-1); } catch (IllegalArgumentException e) { result += "low"; }
    try { ${box}.parse${part}("1",37); } catch (NumberFormatException e) { result += "high"; }
    try { new ${box}("x"); } catch (NumberFormatException e) { result += "ctor"; }`)
}

cases.UnsignedWidening = `
    String result = "";
    for (int i : new int[]{0,1,-1,Integer.MIN_VALUE,Integer.MAX_VALUE,0x81234567})
      result += Integer.toUnsignedLong(i) + ";";
    return result;`

cases.FloorDivisionAndModulo = `
    StringBuilder out = new StringBuilder();
    for (long x : new long[]{Long.MIN_VALUE,Long.MAX_VALUE,Integer.MIN_VALUE,-86400001L,-1L,0L,1L,86400001L}) {
        for (int y : new int[]{Integer.MIN_VALUE,-7,-1,1,7,86400000}) {
            out.append(Math.floorDiv(x,y)).append(':').append(Math.floorMod(x,y)).append('/');
            out.append(Math.floorDiv((int)x,y)).append(':').append(Math.floorMod((int)x,y)).append('/');
        }
        for (long y : new long[]{Long.MIN_VALUE,-1L,86400000L,Long.MAX_VALUE}) {
            out.append(Math.floorDiv(x,y)).append(':').append(Math.floorMod(x,y)).append('/');
        }
    }
    try { Math.floorDiv(1,0); } catch (ArithmeticException e) { out.append('a'); }
    try { Math.floorDiv(1L,0); } catch (ArithmeticException e) { out.append('b'); }
    try { Math.floorDiv(1L,0L); } catch (ArithmeticException e) { out.append('c'); }
    try { Math.floorMod(1,0); } catch (ArithmeticException e) { out.append('d'); }
    try { Math.floorMod(1L,0); } catch (ArithmeticException e) { out.append('e'); }
    try { Math.floorMod(1L,0L); } catch (ArithmeticException e) { out.append('f'); }
    return out.toString();`

cases.LiteralDivision = `
    int x = Integer.parseInt("-123456");
    String result = "";
    try { x /= 0; } catch (ArithmeticException e) { result += x + "/"; }
    try { x %= 0; } catch (ArithmeticException e) { result += x + "/"; }
    return result + x / 7 + "/" + x % 7 + "/" + x / 1000 + "/" + x % 1000;`

cases.CallerCatchesDivision = `
    int old = 0x12345678;
    long wide = 0x123456789abcdef0L;
    String result = "";
    try { old = quotient(old,0); } catch (ArithmeticException e) { result += e.getMessage() + "/" + old; }
    try { wide = remainder(wide,0); } catch (ArithmeticException e) { result += "/" + wide; }
    // Execution resumes in the caller and successful operations still work.
    return result + "/" + quotient(old,17) + "/" + remainder(wide,17);`

cases.RadixCharacters = `
    String result = "";
    for (int base : new int[]{1,2,10,16,36,37}) {
      for (int c : new int[]{'0','9','a','Z','+','９','Ｆ','８','९','٣',0x104a3,0x11068,0x1d7ed,-1,0x110000}) {
        result += Character.digit(c,base) + "/";
        if (c >= 0 && c < 65536) result += Character.digit((char)c,base) + ";";
      }
      for (int d : new int[]{-1,0,1,8,10,15,35,36}) result += (int) Character.forDigit(d,base) + "/";
    }
    return result;`

const names = Object.keys(cases)
const checks = `
@SuppressWarnings({"deprecation","removal"})
class Checks {
    static int quotient(int x,int y) { return x/y; }
    static long remainder(long x,long y) { return x%y; }
    ${names.map(name=>'static String '+name+'() { '+cases[name]+' }').join('\n')}
}`

const android = `
class BoxLifetime extends Activity {
    Object garbage;
    java.lang.ref.WeakReference<Integer> small = new java.lang.ref.WeakReference<>(Integer.valueOf(-128));
    java.lang.ref.WeakReference<Long> wide = new java.lang.ref.WeakReference<>(Long.valueOf(127));
    public void onCreate(Bundle state) {
        super.onCreate(state);
        android.widget.Button b = new android.widget.Button(this);
        b.setAllCaps(false);
        b.setText("check");
        b.setOnClickListener(v -> {
            b.setText("" + (small.get() == Integer.valueOf(-128)) + "/" + (wide.get() == Long.valueOf(127)));
            for (int n=0;n<750;n++) garbage = new Object();
        });
        setContentView(b);
    }
}
class WorkerArithmetic extends Activity {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        TextView result = new TextView(this);
        setContentView(result);
        android.os.Handler ui = new android.os.Handler(android.os.Looper.getMainLooper());
        Thread.setDefaultUncaughtExceptionHandler((thread,error) -> {
            if (error instanceof ArithmeticException) {
                String name = thread.getName();
                ui.post(() -> result.setText(name + "/" + Thread.currentThread().getName()));
            }
        });
        new Thread(() -> result.setText("unexpected " + Checks.remainder(9999999999L,0)),"worker").start();
    }
}`

let fixture
test.before(()=>{
  // D8 backports several unsigned APIs to helper classes at older API
  // levels. Keep direct calls to Integer and Long in this DEX image.
  if (!sdkTest.skip) fixture = javaFixture({imports:'',checks,names,android,minApi:33})
})

for (const [i,name] of names.entries()) {
  const label = name.replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase()
  test('DEX matches the JDK on '+label,sdkTest,()=>{
    const {guest,draw} = runtime(fixture.dex,'Check'+name)
    try { assert.deepEqual(draw(),[fixture.expected[i]]) }
    finally { guest.close() }
  })
}

test('a weak reference to a cached number remains valid across guest heap compaction',sdkTest,()=>{
  const {guest,draw,click} = runtime(fixture.dex,'BoxLifetime')
  try {
    draw()
    for (let n=0;n<5;n++) assert.deepEqual(click(),['true/true'])
  } finally { guest.close() }
})

test('uncaught division on a worker hands the exception to its Java handler',sdkTest,()=>{
  const {guest,draw} = runtime(fixture.dex,'WorkerArithmetic')
  try { assert.deepEqual(draw(),['worker/main']) }
  finally { guest.close() }
})

test('uncaught numeric exceptions identify their class absent from the guest type table',sdkTest,()=>{
  // These two classes deliberately have no catch, cast or class literal
  // that would introduce the exception types into this DEX image.
  const unhandled = compileJava(`
    import android.app.Activity;
    import android.os.Bundle;
    class Divide extends Activity {
        public void onCreate(Bundle state) { setTitle("x" + (123 / Integer.parseInt("0"))); }
    }
    class Parse extends Activity {
        public void onCreate(Bundle state) { setTitle("y" + Long.parseLong("no")); }
    }`,33)
  assert.throws(()=>runtime(unhandled,'Divide'),/Uncaught Java ArithmeticException/)
  assert.throws(()=>runtime(unhandled,'Parse'),/Uncaught Java NumberFormatException/)
})

test('D8 unsigned backports also work for an older min SDK',sdkTest,()=>{
  // Unlike the main fixture this compiles with the harness default API 23.
  const backport = compileJava(`
    import android.app.Activity;
    import android.os.Bundle;
    import android.widget.TextView;
    public class Probe extends Activity {
        public void onCreate(Bundle saved) {
            super.onCreate(saved);
            TextView label = new TextView(this);
            label.setText(Checks.LongStrings() + "/" + Checks.LongParsing() + "/"
                + Checks.IntegerUnsignedDivision() + "/" + Checks.LongUnsignedDivision());
            setContentView(label);
        }
    }
    ${checks}`)
  const {guest,draw} = runtime(backport)
  try {
    const expected = name=>fixture.expected[names.indexOf(name)]
    assert.deepEqual(draw(),[['LongStrings','LongParsing','IntegerUnsignedDivision','LongUnsignedDivision']
      .map(expected).join('/')])
  } finally { guest.close() }
})
