import assert from 'node:assert/strict'
import test from 'node:test'
import {javaFixture,runtime,sdkTest} from './dex-helpers.mjs'

// Compare numeric UTF-16 units to keep unpaired surrogates and NULs intact
// through the desktop oracle's stdout and Android's text display.
const cases = {
  Boxing:`
    Character a = 'A', b = new Character('A'), high = (char)65535;
    Object erased = a;
    return "" + (a == Character.valueOf('A')) + (a != b) + a.equals(b)
      + a.equals(Integer.valueOf(65)) + a.equals(null) + (erased instanceof Comparable)
      + (erased instanceof java.io.Serializable) + (erased instanceof Number)
      + (erased.getClass() == Character.class) + "/" + Character.TYPE.getName() + "/"
      + (int)high.charValue() + "/" + high.hashCode() + "/" + Character.hashCode(high)
      + "/" + a + "/" + erased.toString() + "/" + Character.toString('B');`,
  ValueKeys:`
    Character a = (char)0xd800, b = new Character((char)0xd800);
    HashMap<Character,String> map = new HashMap<>();
    map.put(a,"yes");
    HashSet<Character> set = new HashSet<>();
    set.add(a);
    return map.get(b) + "/" + set.add(b) + "/" + set.size() + "/" + (int)b.toString().charAt(0);`,
  Ordering:`
    Character a = (char)65535, b = (char)0;
    Comparable raw = b;
    String result = "" + a.compareTo(b) + "/" + raw.compareTo(a)
      + "/" + Character.compare(b,a) + "/" + Comparator.<Character>naturalOrder().compare(a,b);
    try { raw.compareTo(7); } catch (ClassCastException expected) { result += "cast"; }
    try { a.compareTo(null); } catch (NullPointerException expected) { result += "null"; }
    Character[] values = {a,'Q',(char)0xd800,b,(char)128};
    Arrays.sort(values);
    for (Character c : values) result += "/" + (int)c.charValue();
    return result;`,
  SurrogateOperations:`
    int hash = 0;
    for (int cp : new int[]{Integer.MIN_VALUE,-1,0,65,0xd800,0xffff,0x10000,0x10ffff,0x110000,Integer.MAX_VALUE}) {
      hash = hash*31 + (Character.isBmpCodePoint(cp) ? 1 : 0);
      hash = hash*31 + Character.highSurrogate(cp);
      hash = hash*31 + Character.lowSurrogate(cp);
      hash = hash*31 + Character.reverseBytes((char)cp);
    }
    return "" + hash;`,
  ToChars:`
    String result = "";
    for (int cp : new int[]{0,65,0xd800,0xdc00,0xffff,0x10000,0x1f603,0x10ffff}) {
      char[] direct = Character.toChars(cp), dest = {'x','y','z','w'};
      int n = Character.toChars(cp,dest,1);
      result += n + ":" + (int)dest[0] + "," + (int)dest[1] + "," + (int)dest[2] + "," + (int)dest[3]
        + "/" + (int)direct[0] + "/" + (int)direct[direct.length-1] + ";";
    }
    return result;`,
  StringConversion:`
    StringBuilder b = new StringBuilder("X");
    b.appendCodePoint(0x10ffff).appendCodePoint(0xd800).appendCodePoint(65);
    String s = b.toString();
    char[] copy = s.toCharArray();
    copy[1] = 0;
    return "" + b.length() + "/" + (int)s.charAt(1) + "/" + s.codePointAt(1)
      + "/" + b.codePointBefore(3) + "/" + b.codePointCount(1,b.length())
      + "/" + b.offsetByCodePoints(4,-2) + "/" + Character.toString(0x1f603).codePointAt(0);`,
  PointLookup:`
    char[] a = mixed();
    String s = new String(a);
    CharSequence b = new StringBuilder(s);
    int h = 0;
    for (int i=0;i<a.length;i++) {
      h = h*31 + Character.codePointAt(a,i);
      h = h*31 + Character.codePointAt(a,i,i+1);
      h = h*31 + Character.codePointBefore(a,i+1);
      h = h*31 + Character.codePointBefore(a,i+1,i);
      h = h*31 + Character.codePointAt(b,i);
      h = h*31 + Character.codePointBefore(b,i+1);
      h = h*31 + s.codePointAt(i);
      h = h*31 + s.codePointBefore(i+1);
    }
    return "" + h;`,
  Counting:`
    char[] a = mixed();
    String s = new String(a);
    int h = 0;
    for (int i=0;i<=a.length;i++) for (int j=i;j<=a.length;j++) {
      h = h*31 + Character.codePointCount(a,i,j-i);
      h = h*31 + Character.codePointCount(s,i,j);
      h = h*31 + s.codePointCount(i,j);
    }
    return "" + h;`,
  Offset:`
    char[] a = mixed();
    String s = new String(a);
    int h = 0;
    for (int i=0;i<=a.length;i++) for (int j=-2;j<=2;j++) {
      try { h = h*31 + Character.offsetByCodePoints(a,1,a.length-2,i,j); }
      catch (IndexOutOfBoundsException expected) { h++; }
      try { h = h*31 + Character.offsetByCodePoints(s,i,j); }
      catch (IndexOutOfBoundsException expected) { h++; }
      try { h = h*31 + s.offsetByCodePoints(i,j); }
      catch (IndexOutOfBoundsException expected) { h++; }
    }
    return "" + h;`,
  BufferSlices:`
    char[] a = mixed();
    java.nio.CharBuffer b = java.nio.CharBuffer.wrap(a,1,6).slice().asReadOnlyBuffer();
    int first = Character.codePointAt(b,0);
    b.position(1);
    return first + "/" + Character.codePointBefore(b,1)
      + "/" + Character.codePointCount(b,0,b.length()) + "/" + Character.offsetByCodePoints(b,0,2)
      + "/" + b.position() + "/" + b.limit();`,
  InvalidRanges:`
    String result = "";
    char[] a = mixed();
    try { Character.codePointAt(a,-1); } catch (IndexOutOfBoundsException e) { result += "a"; }
    try { Character.codePointBefore(a,a.length+1); } catch (IndexOutOfBoundsException e) { result += "b"; }
    try { Character.codePointAt(a,1,1); } catch (IndexOutOfBoundsException e) { result += "c"; }
    try { Character.codePointBefore(a,1,-1); } catch (IndexOutOfBoundsException e) { result += "d"; }
    try { Character.codePointCount(a,2,Integer.MAX_VALUE); } catch (IndexOutOfBoundsException e) { result += "e"; }
    try { Character.codePointCount("xyz",2,1); } catch (IndexOutOfBoundsException e) { result += "f"; }
    try { Character.offsetByCodePoints(a,0,3,3,Integer.MIN_VALUE); } catch (IndexOutOfBoundsException e) { result += "g"; }
    try { Character.offsetByCodePoints("a",0,2); } catch (IndexOutOfBoundsException e) { result += "h"; }
    try { Character.codePointBefore((CharSequence)null,1); } catch (NullPointerException e) { result += "i"; }
    try { Character.codePointAt((char[])null,0); } catch (NullPointerException e) { result += "j"; }
    return result;`,
  InvalidConversion:`
    String result = "";
    char[] dest = {'x','y'};
    try { Character.toChars(-1); } catch (IllegalArgumentException e) { result += "a"; }
    try { Character.toChars(0x110000,dest,0); } catch (IllegalArgumentException e) { result += "b"; }
    try { Character.toChars(0x10000,dest,1); } catch (IndexOutOfBoundsException e) { result += "c"; }
    try { Character.toChars(65,null,0); } catch (NullPointerException e) { result += "d"; }
    try { Character.toChars(65,dest,-1); } catch (IndexOutOfBoundsException e) { result += "e"; }
    StringBuilder b = new StringBuilder("keep");
    try { b.appendCodePoint(-1); } catch (IllegalArgumentException e) { result += "f"; }
    return result + dest[0] + dest[1] + b;`,
  Widening:`
    Character ch = (char)65535;
    Widen x = Widen.class.getConstructor(char.class,int.class,long.class,float.class,double.class)
      .newInstance(ch,ch,ch,ch,ch);
    String result = x.result;
    try { Widen.class.getConstructor(short.class).newInstance(ch); }
    catch (IllegalArgumentException expected) { result += "short"; }
    return result;`,
}

const names = Object.keys(cases)
const checks = `
@SuppressWarnings({"deprecation","removal","unchecked"})
class Checks {
  static char[] mixed() { return new char[]{'A',0xd83d,0xde03,0xd800,'x',0xdc00,0xdbff,0xdfff}; }
  ${names.map(name=>'static String '+name+'() throws Exception { '+cases[name]+' }').join('\n')}
}
class Widen {
  String result;
  public Widen(short s) {}
  public Widen(char c,int i,long l,float f,double d) {
    result = "" + (int)c + "/" + i + "/" + l + "/" + (int)f + "/" + (int)d;
  }
}`

const android = `
class Styled extends Activity {
  public void onCreate(Bundle state) {
    super.onCreate(state);
    CharSequence s = new android.text.SpannableString(new String(Checks.mixed()));
    TextView v = new TextView(this);
    v.setText("" + Character.codePointAt(s,1) + "/" + Character.codePointBefore(s,3)
      + "/" + Character.codePointCount(s,0,s.length()) + "/" + Character.offsetByCodePoints(s,3,-1));
    setContentView(v);
  }
}
class Cached extends Activity {
  Object garbage;
  java.lang.ref.WeakReference<Character> first = new java.lang.ref.WeakReference<>(Character.valueOf((char)0));
  java.lang.ref.WeakReference<Character> last = new java.lang.ref.WeakReference<>(Character.valueOf((char)127));
  public void onCreate(Bundle state) {
    super.onCreate(state);
    android.widget.Button b = new android.widget.Button(this);
    b.setAllCaps(false);
    b.setText("check");
    b.setOnClickListener(v -> {
      Bundle args = new Bundle();
      args.putChar("key",'Q');
      b.setText("" + (first.get() == Character.valueOf((char)0))
        + (last.get() == Character.valueOf((char)127)) + (args.get("key") == Character.valueOf('Q'))
        + "/" + (int)args.getChar("key"));
      for (int i=0;i<750;i++) garbage = new Object();
    });
    setContentView(b);
  }
}`

let fixture
test.before(()=>{
  if (!sdkTest.skip) fixture = javaFixture({imports:'import java.util.*;',checks,names,android,minApi:35})
})
for (const [i,name] of names.entries()) {
  const label = name.replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase()
  test('DEX Character matches the JDK on '+label,sdkTest,()=>{
    const {guest,draw} = runtime(fixture.dex,'Check'+name)
    try { assert.deepEqual(draw(),[fixture.expected[i]]) }
    finally { guest.close() }
  })
}

test('Character traverses Android Spanned input without losing UTF-16 boundaries',sdkTest,()=>{
  const {guest,draw} = runtime(fixture.dex,'Styled')
  try { assert.deepEqual(draw(),['128515/128515/6/1']) }
  finally { guest.close() }
})

test('ASCII Character cache retains weak referents and shares Bundle boxing across collections',sdkTest,()=>{
  const {guest,draw,click} = runtime(fixture.dex,'Cached')
  try {
    draw()
    for (let i=0;i<8;i++) assert.deepEqual(click(),['truetruetrue/81'])
  } finally { guest.close() }
})
