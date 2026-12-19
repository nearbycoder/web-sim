import assert from 'node:assert/strict'
import test from 'node:test'
import {javaFixture,runtime,sdkTest} from './dex-helpers.mjs'

// Run each operation through both the desktop JDK and a real javac/D8
// Activity. No JS locale or ICU comparator stands in for Java's behavior.
const cases = {
  Identity: `
    Object first = String.CASE_INSENSITIVE_ORDER;
    Comparator<String> second = String.CASE_INSENSITIVE_ORDER;
    return (first == second)+"/"+(first instanceof Comparator)+"/"+(first instanceof java.io.Serializable)
        +"/"+second.equals(first)+"/"+second.equals(null)+"/"+second.compare("word","WoRd");`,
  LongCaseRun: `
    String upper = "Σ", lower = "ς";
    for (int i=0;i<15;i++) { upper += upper; lower += lower; }
    return upper.length()+"/"+upper.equalsIgnoreCase(lower)+"/"+String.CASE_INSENSITIVE_ORDER.compare(upper,lower);`,
  Ascii: `
    return pair("ABC","abc")+"|"+pair("aZ","AB")+"|"+pair("A","aBcd")+"|"+pair("","123")
        +"|"+pair("a\\0bc","a\\0bC")+"|"+pair("!Z","[a");`,
  Unicode: `
    return pair("ÅÉç","åéÇ")+"|"+pair("ŁÓDŹ","łódź")+"|"+pair("Київ","КИЇВ")+"|"+pair("Σ","ς")
        +"|"+pair("µ","Μ")+"|"+pair("K","k")+"|"+pair("İ","i")+"|"+pair("ı","I")+"|"+pair("ſ","S");`,
  SingleLetters: `
    return pair("Straße","STRASSE")+"|"+pair("ß","ẞ")+"|"+pair("ﬃ","FFI")+"|"+pair("ﬂ","ﬀ")
        +"|"+pair("é","é")+"|"+pair("ǆ","ǅ")+"|"+pair("Å","Å")+"|"+pair("xΑ","Xa");`,
  Supplementary: `
    return pair("𐐀","𐐨")+"|"+pair("a𐐁b","A𐐩B")+"|"+pair("🌿A","🌿a")+"|"+pair("😀","👁")
        +"|"+pair("𐐨z","𐐀A")+"|"+pair("𐐨","𐐂")+"|"+pair("𐐨","𐐀x");`,
  MixedWidths: `
    return pair("𐐨","é")+"|"+pair("😀","\\ue000")+"|"+pair("😀","\\ue000x")
        +"|"+pair("éx","𐐨")+"|"+pair("e𐐨","Eé")+"|"+pair("😀!","\\ue000!");`,
  Fragments: `
    String a = "𐐨", b = "𐐀";
    String high = a.substring(0,1), low = a.substring(1);
    return pair(high,a)+"|"+pair(a,high+"Q")+"|"+pair(high,low)
        +"|"+pair(high+"a",high+"A")+"|"+pair(low,b.substring(1))
        +"/"+a.regionMatches(true,0,b,0,1)+"/"+a.regionMatches(true,1,b,1,1);`,
  Regions: `
    String a = "aB𐐀åÉΣ", b = "Xb𐐨ÅéςY";
    return a.regionMatches(1,b,1,6)+"/"+a.regionMatches(true,1,b,1,6)
        +"/"+a.regionMatches(false,1,b,1,6)+"/"+a.regionMatches(true,1,b,1,7)
        +"/"+a.regionMatches(true,2,b,2,2)+"/"+a.regionMatches(true,3,b,3,1)
        +"/"+a.regionMatches(true,0,b,0,2)+"/"+a.regionMatches(-1,b,0,0)
        +"/"+a.regionMatches(true,7,b,8,0)+"/"+a.regionMatches(true,0,b,1,-1)
        +"/"+a.regionMatches(100,b,1,-1)+"/"+a.regionMatches(4,"åÉΣ",0,3);`,
  Nulls: `
    String result = "abc".equalsIgnoreCase(null)+"/";
    Comparator<String> c = String.CASE_INSENSITIVE_ORDER;
    try { c.compare(null,null); } catch (NullPointerException e) { result += "a"; }
    try { c.compare(null,"x"); } catch (NullPointerException e) { result += "b"; }
    try { c.compare("x",null); } catch (NullPointerException e) { result += "c"; }
    try { "word".compareTo(null); } catch (NullPointerException e) { result += "d"; }
    try { "word".compareToIgnoreCase(null); } catch (NullPointerException e) { result += "e"; }
    return result;`,
  Casts: `
    Comparator c = String.CASE_INSENSITIVE_ORDER;
    String result = "";
    try { c.compare(1,"a"); } catch (ClassCastException e) { result += "a"; }
    try { c.compare("x",new Object()); } catch (ClassCastException e) { result += "b"; }
    try { c.compare(null,2); } catch (ClassCastException e) { result += "c"; }
    try { c.compare(1,null); } catch (ClassCastException e) { result += "d"; }
    return result+"/"+c.compare("abc","abd");`,
  ArrayOrder: `
    String[] items = {"anchor","Gamma","beta","ALPHA","gamma","alpha","BETA","tail"};
    Arrays.sort(items,1,7,String.CASE_INSENSITIVE_ORDER);
    String result = display(Arrays.asList(items));
    Arrays.sort(items,String.CASE_INSENSITIVE_ORDER);
    return result+"/"+display(Arrays.asList(items));`,
  ListOrder: `
    Comparator<String> cmp = String.CASE_INSENSITIVE_ORDER;
    List<String> names = new ArrayList<>(Arrays.asList("Ω","é","Z","Alice","å","Å","Α","α","alice","ALICE"));
    names.sort(cmp);
    String result = display(names);
    List<String> sub = names.subList(1,names.size()-1);
    sub.set(1,"B");
    Collections.sort(sub,cmp);
    return result+"/"+display(names)+"/"+display(sub);`,
  TreeOrder: `
    SortedSet<String> sorted = new TreeSet<>(String.CASE_INSENSITIVE_ORDER);
    sorted.addAll(Arrays.asList("Gamma","ALPHA","alpha","beta","Å","å","K","K"));
    NavigableSet<String> copy = new TreeSet<>(sorted);
    String result = (sorted.comparator() == String.CASE_INSENSITIVE_ORDER)+"/"+display(sorted);
    result += "/"+copy.ceiling("BETA")+"/"+copy.lower("Gamma")+"/"+copy.higher("GAMMA")
        +"/"+copy.contains("k")+"/"+copy.add("K")+"/"+copy.remove("BeTa");
    return result+"/"+display(copy)+"/"+display(sorted);`,
  BadElements: `
    TreeSet<String> set = new TreeSet<>(String.CASE_INSENSITIVE_ORDER);
    String result = "";
    try { set.add(null); } catch (NullPointerException e) { result += "a"; }
    set.add("value");
    try { set.remove(null); } catch (NullPointerException e) { result += "b"; }
    try { set.contains(new Object()); } catch (ClassCastException e) { result += "c"; }
    try { Arrays.sort(new String[]{"x",null},String.CASE_INSENSITIVE_ORDER); }
        catch (NullPointerException e) { result += "d"; }
    return result+"/"+set.size()+"/"+set.first();`,
  LetterMatrix: `
    String[] text = {"À","A","Ὀ","ς","Σ","ß","ẞ","ᾈ","ᾀ","İ","µ","K","K","Ź","ź","Ձ","ձ","\u2000","𐐀","𐐨","𠀀","🌿","e","😊","Äa","á","ẛ","ſ","ǈ","æ","π","∑","ﬂ","ſ","𝔄"};
    int exact = 1, order = 1, equal = 1;
    for (String a:text) for (String b:text) {
        exact = exact*31+a.compareTo(b);
        order = order*31+String.CASE_INSENSITIVE_ORDER.compare(a,b);
        equal = equal*31+(a.equalsIgnoreCase(b)?1:0);
    }
    return exact+"/"+order+"/"+equal;`,
  BigIntegerSort: `
    BigInteger big = BigInteger.ONE.shiftLeft(143);
    BigInteger lower = big.or(BigInteger.ONE);
    BigInteger negative = BigInteger.valueOf(-1).shiftLeft(73);
    BigInteger[] values = {lower,big,negative,BigInteger.TEN};
    Arrays.sort(values);
    TreeSet<BigInteger> ordered = new TreeSet<>(Arrays.asList(values));
    return (values[0] == negative)+"/"+(values[2] == big)+"/"+(values[3] == lower)
        +"/"+(ordered.first() == negative)+"/"+(ordered.last() == lower)+"/"+ordered.contains(big);`,
  NullRegion: `
    String result = "";
    try { "abc".regionMatches(true,0,null,0,1); } catch (NullPointerException e) { result += "a"; }
    try { "abc".regionMatches(0,null,0,0); } catch (NullPointerException e) { result += "b"; }
    return result+"/"+("abc".regionMatches(true,-1,null,0,1))+"/"+("abc".regionMatches(0,null,0,4));`,
  Generic: `
    Comparable<String> x = "abc";
    Comparable raw = x;
    String result = ""+x.compareTo("pqr");
    try { raw.compareTo(3); } catch (ClassCastException e) { result += "x"; }
    return result;`,
  Boxed: `
    Comparable<Integer> integer = -8;
    Comparable<Long> wide = Long.MAX_VALUE;
    Comparable<Double> minus = -0.0;
    Comparable<Float> nan = Float.NaN;
    Comparable<BigInteger> big = BigInteger.ONE.shiftLeft(150);
    return integer.compareTo(42)+"/"+wide.compareTo(Long.MIN_VALUE)+"/"+minus.compareTo(0.0)
        +"/"+nan.compareTo(Float.NaN)+"/"+nan.compareTo(42.0f)+"/"+big.compareTo(BigInteger.TEN);`,
  SmallBoxes: `
    Comparable<Byte> b = (byte)-128;
    Comparable<Short> s = (short)4096;
    Comparable<Boolean> flag = false;
    return b.compareTo((byte)127)+"/"+s.compareTo((short)-511)+"/"+flag.compareTo(true)
        +"/"+Byte.valueOf((byte)-5).compareTo((byte)8)+"/"+Short.valueOf((short)128).compareTo((short)-8)
        +"/"+Boolean.TRUE.compareTo(false);`,
  ComparableCasts: `
    String result = "";
    Comparable[] data = {4,-8L,Boolean.FALSE,(byte)2,(short)7,Double.NaN,-0.0f,BigInteger.ZERO};
    for (Comparable item : data) {
        try { item.compareTo("wrong"); } catch (ClassCastException e) { result += "x"; }
        try { item.compareTo(null); } catch (NullPointerException e) { result += "n"; }
    }
    return result+"/"+(Comparable.class.isAssignableFrom(Integer.class))+"/"+(Comparable.class.isAssignableFrom(Number.class));`,
  Enums: `
    Comparable<TimeUnit> duration = TimeUnit.HOURS;
    Comparable<Priority> urgent = Priority.HIGH;
    TreeSet<Priority> jobs = new TreeSet<>(Arrays.asList(Priority.LOW,Priority.HIGH,Priority.MEDIUM));
    String result = duration.compareTo(TimeUnit.NANOSECONDS)+"/"+urgent.compareTo(Priority.LOW)
        +"/"+Priority.MEDIUM.compareTo(Priority.HIGH)+"/"+jobs.first().name()+"/"+jobs.last().name();
    try { ((Comparable)urgent).compareTo(TimeUnit.MINUTES); } catch (ClassCastException e) { result += "x"; }
    return result;`,
  CustomComparable: `
    Comparable<Row> small = new Row(120);
    return small.compareTo(new Row(17))+"/"+small.compareTo(new Row(128));`,
  Guest: `
    Reverse comparator = new Reverse();
    String[] values = {"alpha","BETA","Gamma","ALPHA"};
    Arrays.sort(values,comparator);
    TreeSet<String> set = new TreeSet<>(comparator);
    set.addAll(Arrays.asList(values));
    return display(Arrays.asList(values))+"/"+display(set)+"/"+(comparator.calls>0)+"/"+set.contains("gAMMA");`,
}
const checks = `
enum Priority { LOW, MEDIUM, HIGH { int rank() { return 10; } }; int rank() { return 1; } }
class Row implements Comparable<Row> {
    final int rank;
    Row(int rank) { this.rank = rank; }
    public int compareTo(Row other) { return rank - other.rank; }
}
class Reverse implements Comparator<String> {
    int calls;
    public int compare(String a,String b) {
        calls++;
        return String.CASE_INSENSITIVE_ORDER.compare(b,a);
    }
}
@SuppressWarnings({"unchecked","rawtypes"})
class Checks {
    static String pair(String a,String b) {
        Comparator<String> c = String.CASE_INSENSITIVE_ORDER;
        return a.compareTo(b)+","+a.compareToIgnoreCase(b)+","+c.compare(a,b)+","+c.compare(b,a)+","+a.equalsIgnoreCase(b);
    }
    static String display(Iterable<String> items) {
        String result = "";
        for (String item:items) result += "["+item+"]";
        return result;
    }
    ${Object.entries(cases).map(([name,code])=>'static String '+name+'() {'+code+'}').join('\n')}
}
`
const names = Object.keys(cases)
const android = `
class Retained extends Activity {
    android.widget.Button button;
    Object scratch;
    int changes;
    Comparator<String> retained;
    void update() {
        Comparator<String> order = String.CASE_INSENSITIVE_ORDER;
        android.content.res.Configuration current = getResources().getConfiguration();
        Comparable<android.content.res.Configuration> value = current;
        String state = (retained == null || retained == order)+"/"+order.compare("Σ𐐨","ς𐐀")
            +"/"+value.compareTo(new android.content.res.Configuration(current));
        button.setText(state+"/"+changes);
        retained = changes++ == 1 ? order : null;
        for (int i=0;i<720;i++) scratch = new Object();
    }
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        button = new android.widget.Button(this);
        button.setAllCaps(false);
        button.setOnClickListener(v -> update());
        setContentView(button);
        update();
    }
}
`
let fixture
function load() {
  return fixture ??= javaFixture({imports:'import java.util.*; import java.math.BigInteger; import java.util.concurrent.TimeUnit;',checks,names,android})
}

for (const [index,name] of names.entries()) {
  test('DEX comparator and string behavior matches the JDK for '+name,sdkTest,t=>{
    const {dex,expected} = load()
    const {guest,draw} = runtime(dex,'Check'+name)
    t.after(()=>guest.destroy())
    assert.deepEqual(draw(),[expected[index]])
  })
}

test('case comparator singleton and numeric mappings survive consecutive GC cycles',sdkTest,t=>{
  const {guest,draw,click} = runtime(load().dex,'Retained')
  t.after(()=>guest.destroy())
  assert.deepEqual(draw(),['true/0/0/0'])
  assert.deepEqual(click(),['true/0/0/1'])
  assert.deepEqual(click(),['true/0/0/2'])
  assert.deepEqual(click(),['true/0/0/3'])
})
