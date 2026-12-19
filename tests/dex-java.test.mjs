import assert from 'node:assert/strict'
import test from 'node:test'
import { javaFixture, runtime, sdkTest } from './dex-helpers.mjs'

// Run each named method unchanged on the desktop JDK and on a fresh
// Activity in the browser VM. File probes only examine lexical paths.
const cases = {
  WhitespaceAndControls: `
    String s = "";
    for (int c : new int[]{0,8,9,10,11,12,13,14,27,28,29,30,31,32,33,126,127,128,133,159,
        160,161,0x1680,0x180e,0x1fff,0x2000,0x2006,0x2007,0x2008,0x200a,0x200b,0x2028,
        0x2029,0x202f,0x205f,0x3000,0xfeff,0xffff,0x10000,0x110000,-1}) {
      char ch = (char)c;
      s += mask(Character.isWhitespace(c), Character.isSpaceChar(c), Character.isISOControl(c));
      s += mask(Character.isWhitespace(ch), Character.isSpaceChar(ch), Character.isISOControl(ch));
    }
    return s;`,
  CodePointBounds: `
    String s = "";
    for (int c : new int[]{-1,0,0x7f,0xd7ff,0xd800,0xdfff,0xe000,0xffff,0x10000,
        0x10ffff,0x110000,Integer.MAX_VALUE,Integer.MIN_VALUE}) {
      s += Character.isValidCodePoint(c) + "/" + Character.isSupplementaryCodePoint(c)
          + "/" + Character.charCount(c) + ";";
    }
    return s;`,
  SurrogatePairs: `
    String s = "";
    for (char a : new char[]{0,0xd7ff,0xd800,0xd83e,0xdbff,0xdc00,0xdfff,0xe000,0xffff}) {
      s += mask(Character.isHighSurrogate(a), Character.isLowSurrogate(a), Character.isSurrogate(a));
      s += mask(Character.isSurrogatePair(a, (char)0xdc00), Character.isSurrogatePair(a,(char)0xdfff),
                Character.isSurrogatePair((char)0xd800,a));
    }
    return s + "/" + Character.toCodePoint((char)0xd800,(char)0xdc00)
        + "/" + Character.toCodePoint((char)0xdbff,(char)0xdfff)
        + "/" + Character.toCodePoint((char)0xd83e,(char)0xde90) + "/" + Character.toCodePoint('a','z');`,
  PrimitiveArrayTypes: `
    int[][] matrix = {{1,2}, null, {3}};
    Object[] rows = matrix;
    rows[1] = new int[]{4};
    return matrix[1][0] + "/" + types(matrix, int[][].class, int[].class, long[][].class,
        Object.class, Object[].class, Object[][].class, Cloneable[].class, Serializable[].class)
        + types(matrix[0], int[].class, byte[].class, Object[].class, Object.class, Serializable.class,
            Cloneable.class) + "/" + types(new int[][][]{matrix}, Object[][].class, int[][].class,
            int[][][].class, Object[][][].class, Cloneable[][].class);`,
  ReferenceArrayTypes: `
    String[][] rows = {{"a"}, {"b","c"}};
    Object[][] parent = rows;
    parent[1] = new String[]{"updated"};
    return rows[1][0] + "/" + types(rows, String[][].class, String[].class, Object[].class,
        Object[][].class, CharSequence[][].class, Integer[][].class, int[][].class,
        Serializable[][].class) + types(rows[0], Object[].class, Number[].class,
        CharSequence[].class, CharSequence.class, String.class);`,
  EnumArrayTypes: `
    Shade[] shades = {Shade.BLUE,Shade.RED};
    Enum<?>[] copy = Arrays.copyOf(shades,3,Enum[].class);
    Object[] objects = copy;
    objects[2] = Shade.BLUE;
    return copy[1].name() + "/" + copy[2].ordinal() + "/" + types(shades,Shade[].class,
        Enum[].class, Object[].class, String[].class, Other[].class, Enum[][].class)
        + types(copy,Shade[].class,Enum[].class,Object[].class)
        + types(new Shade[][]{shades},Enum[][].class,Enum[].class,Object[][].class);`,
  EnumArrayCopies: `
    Enum<?>[] copy = Shade.values();
    copy[0] = null;
    Shade[] original = Shade.values();
    return original[0].name() + "/" + original[1].name() + "/" + (copy.getClass() == Shade[].class)
        + "/" + (copy != original) + "/" + Enum[].class.isInstance(original);`,
  GuestArrayHierarchy: `
    Child[] elements = {new Child()};
    Base[] parents = elements;
    Role[] roles = elements;
    return types(elements, Role[].class, Child[].class, Base[].class, Object[].class, Other[].class)
        + "/" + (roles[0] == parents[0]) + "/" + (roles instanceof Base[])
        + "/" + (roles instanceof Child[]) + "/" + (elements instanceof Object[]);`,
  ClassResolution: `
    String s = "";
    for (Class<?> t : new Class<?>[]{Child.class, Shade.class, String.class,
        int[][].class, String[].class, Enum[].class, Shade[][].class}) {
      String name = t.getName();
      s += name + "/" + (Class.forName(name) == t) + "/" + t.isArray() + ";";
    }
    return s;`,
  ClassInitialization: `
    ClassLoader loader = Checks.class.getClassLoader();
    Class<?> deferred = Class.forName("Deferred", false, loader);
    String s = initialized + "/" + (loader.loadClass("Deferred") == deferred) + "/" + initialized;
    return s + "/" + (Class.forName("Deferred",true,loader) == deferred)
        + "/" + initialized + "/" + (Class.forName("Deferred") == Deferred.class) + "/" + initialized;`,
  ClassNotFound: `
    String s = "";
    for (String name : new String[]{"", "absent.Widget", "java/lang/String", "[Ljava/lang/String;",
        "java.lang.String[]", "int", "[[Lmissing.Type;"}) {
      try { Class.forName(name); s += "unexpected"; }
      catch (ClassNotFoundException expected) { s += "missing/"; }
    }
    try { Checks.class.getClassLoader().loadClass("absent.Guest"); }
    catch (Exception expected) { s += "caught"; }
    return s;`,
  MissingClassMessage: `
    try { Class.forName("example.absent.Missing"); }
    catch (ClassNotFoundException expected) { return expected.getMessage(); }
    return "unexpected";`,
  NullClassNames: `
    String s = "";
    ClassLoader loader = Checks.class.getClassLoader();
    try { Class.forName(null); } catch (NullPointerException expected) { s += "name/"; }
    try { Class.forName(null,false,loader); } catch (NullPointerException expected) { s += "loader/"; }
    try { loader.loadClass(null); } catch (NullPointerException expected) { s += "load/"; }
    return s;`,
  ConcurrentKeySet: `
    ConcurrentHashMap.KeySetView<String,Boolean> keys = ConcurrentHashMap.newKeySet();
    Set<String> view = keys;
    String s = (keys.getMappedValue() == Boolean.TRUE) + "/" + view.isEmpty() + "/" + keys.add("A")
        + "/" + view.add(new String("A")) + "/" + view.contains("A") + "/" + keys.size()
        + "/" + keys.remove("B") + "/" + view.remove("A") + "/" + keys.isEmpty();
    return s + "/" + keys.add("B") + "/" + keys.contains("A") + "/" + keys.contains("B");`,
  ConcurrentKeySetBulk: `
    Set<String> first = ConcurrentHashMap.newKeySet(0);
    Set<String> second = ConcurrentHashMap.newKeySet(32);
    String s = first.addAll(Arrays.asList("first","second","first")) + "/" + first.addAll(first)
        + "/" + first.size() + "/" + second.isEmpty();
    second.addAll(first);
    first.clear();
    int total = 0;
    for (String key : second) total += key.length();
    return s + "/" + total + "/" + second.toArray(new String[0]).length
        + "/" + first.isEmpty() + "/" + second.contains("second") + "/" + second.contains("first");`,
  ConcurrentKeySetErrors: `
    String s = "";
    try { ConcurrentHashMap.newKeySet(-1); } catch (IllegalArgumentException e) { s += "capacity/"; }
    Set<String> keys = ConcurrentHashMap.newKeySet();
    try { keys.add(null); } catch (NullPointerException e) { s += "add/"; }
    try { keys.remove(null); } catch (NullPointerException e) { s += "remove/"; }
    try { keys.contains(null); } catch (RuntimeException e) { s += "contains/"; }
    return s + keys.size();`,
  ConcurrentKeySetNullBulk: `
    return bulk(Arrays.asList("one",null,"two"));`,
  ConcurrentKeySetCallback: `
    Batch rows = new Batch();
    rows.add("one"); rows.add(null); rows.add("two");
    return bulk(rows);`,
  ConcurrentKeySetNullSource: `return bulk(null);`,
  OrdinaryCollectionNulls: `
    Set<String> set = new HashSet<>();
    Batch source = new Batch();
    source.add(null); source.add("item"); source.add(null);
    boolean changed = set.addAll(source);
    return changed + "/" + set.size() + "/" + set.contains(null) + "/" + set.remove(null)
        + "/" + source.size() + "/" + source.contains(null);`,
  UuidValues: `
    UUID parsed = UUID.fromString("123E4567-e89B-12D3-A456-426614174000");
    UUID bits = new UUID(0x123e4567e89b12d3L,0xa456426614174000L);
    return parsed.toString() + "/" + bits + "/" + parsed.version() + "/" + parsed.variant()
        + "/" + parsed.getMostSignificantBits() + "/" + parsed.getLeastSignificantBits()
        + values(parsed,bits,new UUID(bits.getMostSignificantBits(),bits.getLeastSignificantBits()+1));`,
  RandomUuid: `
    UUID id = UUID.randomUUID();
    String text = id.toString();
    boolean canonical = Pattern.compile("[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
        .matcher(text).matches();
    return id.version() + "/" + id.variant() + "/" + canonical + "/" + UUID.fromString(text).equals(id)
        + "/" + id.equals(new UUID(id.getMostSignificantBits(),id.getLeastSignificantBits()));`,
  MalformedUuid: `
    String s = "";
    try { UUID.fromString("not-a-uuid"); } catch (IllegalArgumentException e) { s += "invalid/"; }
    try { UUID.fromString("123e4567-e89b-12d3-a456-42661417400z"); }
    catch (IllegalArgumentException e) { s += "digit"; }
    return s;`,
  FileAndDateValues: `
    return values(new File("app//π///文/"),new File("app/π","文"),new File("app/π","other"))
        + values(LocalDate.of(2400,2,29),LocalDate.of(2400,3,1).minusDays(1),LocalDate.of(2400,2,28));`,
  ListModifications: `
    Edits edits = new Edits();
    List<String> list = edits;
    String s = edits.revision() + "/" + list.addAll(Arrays.asList("A","B")) + "/" + edits.revision();
    s += "/" + list.set(1,"C") + "/" + edits.revision() + "/" + list.get(1);
    return s + "/" + list.addAll(new ArrayList<String>()) + "/" + edits.revision() + "/" + list.size();`,
  ArrayListRevisions: `
    Batch list = new Batch();
    list.add("A");
    String s = "" + list.revision();
    list.addAll(Arrays.asList("B","C"));
    s += "/" + list.revision() + "/" + list.set(1,"new") + "/" + list.revision();
    list.remove("C");
    s += "/" + list.revision();
    list.clear();
    Batch source = new Batch(Arrays.asList("D","E"));
    s += "/" + list.revision() + "/" + source.revision();
    list.addAll(source);
    return s + "/" + list.revision();`,
  GregorianBounds: `
    return date(LocalDate.of(1,1,1)) + date(LocalDate.of(99,12,31))
        + date(LocalDate.of(1970,1,1)) + date(LocalDate.of(9999,12,31));`,
  LeapAndCentury: `
    return date(LocalDate.of(4,2,28).plusDays(1)) + date(LocalDate.of(1900,2,28).plusDays(1))
        + date(LocalDate.of(2000,3,1).minusDays(1)) + date(LocalDate.of(2100,3,1).minusDays(1))
        + date(LocalDate.of(2400,2,29));`,
  EpochArithmetic: `
    LocalDate start = LocalDate.ofEpochDay(-1);
    return date(start) + date(start.minusDays(-2)) + date(LocalDate.ofEpochDay(1).plusDays(-2))
        + date(LocalDate.of(2000,1,1).minusDays(146097))
        + start.equals(start.plusDays(1)) + "/" + start.equals(null) + "/" + start.equals("1969-12-31");`,
  EpochBoundaries: `
    String s = "";
    for (long day : new long[]{-719162,-719161,-719103,-719102,-719101,-1,0,1,2932895,2932896})
      s += LocalDate.ofEpochDay(day).toString() + "/";
    return s;`,
  FilePathComponents: `
    return path(new File("")) + path(new File("///")) + path(new File("/one"))
        + path(new File("relative")) + path(new File("a//./b/../c///")) + path(new File("///a/π//文/"));`,
  FileParents: `
    return path(new File((String)null,"child")) + path(new File((File)null,"/child"))
        + path(new File("", "child")) + path(new File(new File(""),""))
        + path(new File("/dir//","/child")) + path(new File(new File("dir/"),"/sub///leaf/"))
        + path(new File("dir","")) + path(new File("/", "leaf"));`,
  FileSeparators: `
    return File.separator + "/" + (int)File.separatorChar + "/" + File.pathSeparator + "/"
        + (int)File.pathSeparatorChar + "/" + new File("dir//one/").equals(new File("dir","one"))
        + "/" + new File("/a").equals(new File("/A")) + "/" + new File("").equals(null);`,
  FileNullChild: `
    String s = "";
    try { new File((String)null); } catch (NullPointerException e) { s += "single/"; }
    try { new File("dir",null); } catch (NullPointerException e) { s += "parent/"; }
    try { new File(new File("/"),null); } catch (NullPointerException e) { s += "file/"; }
    return s;`,
}

const imports = `
import java.io.File;
import java.io.Serializable;
import java.time.LocalDate;
import java.util.AbstractList;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Pattern;
import java.util.concurrent.ConcurrentHashMap;`
const names = Object.keys(cases)
const checks = `
enum Shade { RED, BLUE }
enum Other { FIRST }
interface Role {}
class Base {}
class Child extends Base implements Role {}
class Deferred { static { Checks.initialized++; } }
class Batch extends ArrayList<String> {
  Batch() {}
  Batch(Collection<String> items) { super(items); }
  public Object[] toArray() { return super.toArray(); }
  int revision() { return modCount; }
}
class Edits extends AbstractList<String> {
  final ArrayList<String> rows = new ArrayList<>();
  public int size() { return rows.size(); }
  public String get(int i) { return rows.get(i); }
  public String set(int i,String value) { return rows.set(i,value); }
  public boolean addAll(Collection<? extends String> items) {
    if (!rows.addAll(items)) return false;
    modCount++;
    return true;
  }
  int revision() { return modCount; }
}
class Checks {
  static int initialized;
  static int mask(boolean a, boolean b, boolean c) {
    return (a ? 4 : 0) + (b ? 2 : 0) + (c ? 1 : 0);
  }
  static String types(Object value, Class<?>... classes) {
    String s = "";
    for (Class<?> target : classes)
      s += mask(target.isInstance(value),target.isAssignableFrom(value.getClass()),target.isInstance(null));
    return s;
  }
  static String date(LocalDate d) {
    long epoch = d.toEpochDay();
    return d.toString() + "/" + d.getYear() + "/" + d.getMonthValue() + "/" + d.getDayOfMonth()
        + "/" + epoch + "/" + d.equals(LocalDate.ofEpochDay(epoch)) + ";";
  }
  static String values(Object first, Object equal, Object different) {
    Set<Object> set = new HashSet<>();
    List<Object> list = new ArrayList<>();
    list.add(first);
    return "[" + first.hashCode() + "/" + equal.hashCode() + "/" + first.equals(equal)
        + "/" + equal.equals(first) + "/" + first.equals(different) + "/" + first.equals(null)
        + "/" + set.add(first) + "/" + set.add(equal) + "/" + set.contains(equal)
        + "/" + set.contains(different) + "/" + set.remove(equal) + "/" + set.size()
        + "/" + list.indexOf(equal) + "/" + list.remove(equal) + "/" + list.isEmpty() + "]";
  }
  static String bulk(Collection<String> source) {
    Set<String> keys = ConcurrentHashMap.newKeySet();
    String s = "";
    try { keys.addAll(source); }
    catch (NullPointerException e) { s = "rejected/"; }
    return s + keys.size() + "/" + keys.contains("one") + "/" + keys.contains("two");
  }
  static String path(File f) {
    return "[" + f + "|" + f.getPath() + "|" + f.getName() + "|" + f.getParent() + "|"
        + f.getParentFile() + "|" + f.isAbsolute() + "|" + f.getAbsolutePath()
        + "|" + f.getAbsoluteFile().getPath() + "]";
  }
  ${names.map(name=>`static String ${name}() throws Exception { ${cases[name]} }`).join('\n')}
}`

// The VM reports unsupported ranges and invalid storage with bounded
// diagnostics. These statements are only run in the guest.
const rejected = [
  ['PrimitiveRows','Object[] rows = new int[1][]; rows[0] = new long[1];',/Incompatible Java array element/],
  ['EnumRows','Object[] rows = new Enum[1]; rows[0] = "no";',/Incompatible Java array element/],
  ['DifferentEnum','Enum<?>[] rows = Shade.values(); rows[0] = Other.FIRST;',/Incompatible Java array element/],
  ['CopyWrongType','Arrays.copyOf(new Object[]{"bad"},1,Enum[].class);',/Incompatible Java array element/],
  ['CovariantWrite','Object[] rows = new String[1]; rows[0] = new Object();',/Incompatible Java array element/],
  ['InvalidRank','Object v = new int[1][]; Object[][] a = (Object[][])v; v = a[0];',/DEX check-cast failed/],
  ['BeforeYearOne','LocalDate.of(1,1,1).minusDays(1);',/Date outside supported years/],
  ['AfterYear9999','LocalDate.of(9999,12,31).plusDays(1);',/Date outside supported years/],
  ['LongEpoch','LocalDate.ofEpochDay(Long.MIN_VALUE);',/Date outside supported years/],
  ['CenturyLeap','LocalDate.of(1900,2,29);',/Invalid Java date/],
  ['MonthDay','LocalDate.of(2001,4,31);',/Invalid Java date/],
  ['MonthZero','LocalDate.of(2001,0,1);',/Invalid Java date/],
  ['PathLimit','String s="a"; for(int i=0;i<13;i++)s+=s; new File(s);',/Android filename exceeds path limit/],
]
const activity = (name,body)=>`
class ${name} extends Activity {
  public void onCreate(Bundle state) {
    super.onCreate(state);
    TextView output = new TextView(this);
    ${body}
    setContentView(output);
  }
}`
const android = [
  activity('Directories',`
    File files = getFilesDir();
    output.setText(getDataDir() + "|" + files + "|" + getCacheDir() + "|" + getNoBackupFilesDir()
        + "|" + getCodeCacheDir() + "|" + new File(files,"a//item") + "|"
        + files.getParentFile().equals(getDataDir()) + "|" + files.equals(getApplicationContext().getFilesDir())
        + "|" + getCacheDir().equals(getApplication().getCacheDir()));`),
  activity('WallTime',`output.setText(System.currentTimeMillis() + "/" + LocalDate.now());`),
  ...rejected.map(([name,body])=>activity('Bad'+name,body)),
].join('\n')

let fixture
test.before(()=>{
  if (!sdkTest.skip) fixture = javaFixture({imports,checks,names,android,javaOptions:['-Duser.dir=/','-Duser.timezone=UTC']})
})

function draw(name) {
  const app = runtime(fixture.dex,name)
  try { return app.draw() } finally { app.guest.destroy() }
}

const label = name=>name.replace(/([a-z0-9])([A-Z])/g,'$1 $2').toLowerCase().replace('uuid','UUID')

for (const [i,name] of names.entries()) {
  test('DEX agrees with the JDK on '+label(name),sdkTest,()=>{
    assert.deepEqual(draw('Check'+name),[fixture.expected[i]])
  })
}

test('private app directory names use the guest package on Android',sdkTest,()=>{
  const root = '/data/user/0/example.probe'
  assert.deepEqual(draw('Directories'),[['','/files','/cache','/no_backup','/code_cache','/files/a/item']
    .map(suffix=>root+suffix).join('|')+'|true|true|true'])
})

test('System and LocalDate share the simulated wall clock across a UTC leap-day boundary',sdkTest,t=>{
  const before = Date.UTC(2024,1,29,23,59,59,999)
  let now = before
  t.mock.method(Date,'now',()=>now)
  assert.deepEqual(draw('WallTime'),[before+'/2024-02-29'])
  now++
  assert.deepEqual(draw('WallTime'),[now+'/2024-03-01'])
})

for (const [name,,error] of rejected) {
  test('DEX rejects '+label(name),sdkTest,()=>{
    assert.throws(()=>draw('Bad'+name),error)
  })
}
