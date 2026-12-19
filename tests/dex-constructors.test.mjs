import assert from 'node:assert/strict'
import test from 'node:test'
import { javaFixture, runtime, sdkTest } from './dex-helpers.mjs'

// Probe is public and PackageBox lives in the caller's package. These
// reflection calls use normal Java access checks throughout.
const cases = {
  PublicLookup: `
    return metadata(Probe.class.getConstructor()) + metadata(Probe.class.getConstructor(Object.class))
        + metadata(Probe.class.getConstructor(String.class,Label.class));`,
  DeclaredLookup: `
    return metadata(Probe.class.getDeclaredConstructor(Label.class))
        + metadata(Probe.class.getDeclaredConstructor(Label.class,String.class))
        + metadata(Probe.class.getDeclaredConstructor(String.class));`,
  ConstructorLists: `
    return inventory(Probe.class.getConstructors()) + inventory(Probe.class.getDeclaredConstructors())
        + "/" + Child.class.getConstructors().length + "/" + Child.class.getDeclaredConstructors().length;`,
  SamePackageMetadata: `
    return PackageBox.class.getConstructors().length + "/" + PackageBox.class.getDeclaredConstructors().length
        + metadata(PackageBox.class.getDeclaredConstructor())
        + metadata(PackageBox.class.getConstructor(String.class));`,
  VarArgsMetadata: `
    return metadata(VarArgs.class.getDeclaredConstructor(String[].class));`,
  VarArgsInvocation: `
    Constructor<VarArgs> ctor = VarArgs.class.getConstructor(String[].class);
    String[] args = {"first","second"};
    VarArgs box = ctor.newInstance((Object)args);
    String s = (box.values == args) + "/" + box.values[1];
    try { ctor.newInstance("first","second"); return "unexpected"; }
    catch (IllegalArgumentException expected) { return s + "/array required"; }`,
  PrimitiveMetadata: `
    Class<?>[] types = {boolean.class,byte.class,short.class,char.class,int.class,long.class,float.class,double.class};
    Constructor<AllTypes> ctor = AllTypes.class.getConstructor(types);
    String s = metadata(ctor);
    Class<?>[] parameters = ctor.getParameterTypes();
    for (int i=0; i<parameters.length; i++) {
      Class<?> t = parameters[i];
      s += "/" + (t == types[i]) + "/" + t.isPrimitive() + "/" + t.getSimpleName() + "/" + t.getCanonicalName();
    }
    return s;`,
  IndependentArrays: `
    Class<?>[] signature = {String.class,Label.class};
    Constructor<Probe> ctor = Probe.class.getConstructor(signature);
    signature[0] = Object.class;
    Class<?>[] copy = ctor.getParameterTypes();
    copy[1] = String.class;
    Constructor<?>[] list = Probe.class.getDeclaredConstructors();
    list[0] = null;
    return metadata(ctor) + "/" + (copy != ctor.getParameterTypes())
        + "/" + (Probe.class.getDeclaredConstructors()[0] != null);`,
  MissingSignature: `
    String s = "";
    try { Probe.class.getConstructor(String.class); }
    catch (NoSuchMethodException expected) { s += "private/"; }
    try { Probe.class.getDeclaredConstructor(String.class,String.class); }
    catch (NoSuchMethodException expected) { s += "missing/"; }
    try { Probe.class.getConstructor(Label.class,String.class); }
    catch (NoSuchMethodException expected) { s += "package/"; }
    try { Child.class.getDeclaredConstructor(Object.class); }
    catch (NoSuchMethodException expected) { s += "inherited/"; }
    return s;`,
  NoInitialization: `
    Constructor<Cold> ctor = Cold.class.getDeclaredConstructor();
    return Cold.class.getConstructors().length + "/" + Cold.class.getDeclaredConstructors().length
        + metadata(ctor) + "/" + Counters.initialized + "/" + Counters.created;`,
  EmptyArguments: `
    Constructor<Probe> ctor = Probe.class.getConstructor();
    Probe first = ctor.newInstance();
    Probe second = ctor.newInstance(new Object[0]);
    Probe third = Probe.class.getConstructor((Class<?>[]) null).newInstance((Object[])null);
    return first.text + "/" + (first != second) + "/" + (second.getClass() == Probe.class) + "/" + third.text;`,
  ReferenceArguments: `
    Label label = new Label("green");
    Probe first = Probe.class.getConstructor(String.class,Label.class).newInstance("one",label);
    Constructor<Probe> object = Probe.class.getConstructor(Object.class);
    Probe specific = object.newInstance("string");
    Probe empty = object.newInstance((Object)null);
    return first.text + "/" + (first.value == label) + "/" + specific.text + "/"
        + specific.value + "/" + empty.text + "/" + (empty.value == null);`,
  BadArguments: `
    Constructor<Probe> ctor = Probe.class.getConstructor(String.class,Label.class);
    String s = "";
    try { ctor.newInstance("one"); } catch (IllegalArgumentException expected) { s += "arity/"; }
    try { ctor.newInstance("one","two"); } catch (IllegalArgumentException expected) { s += "type/"; }
    try { ctor.newInstance((Object[])null); } catch (IllegalArgumentException expected) { s += "absent/"; }
    return s + ctor.newInstance("valid",new Label("ok")).text;`,
  MemberConstructor: `
    Constructor<Outer.Inner> ctor = Outer.Inner.class.getConstructor(Outer.class,String.class);
    return metadata(ctor) + "/" + ctor.newInstance(new Outer("owner"),"member").text;`,
  Widening: `
    Constructor<Numbers> ctor = Numbers.class.getConstructor(short.class,int.class,long.class,
        float.class,double.class,boolean.class,String.class);
    Numbers a = ctor.newInstance((byte)-7,(short)-333,-123456,12345L,-4.5f,true,"a");
    Numbers b = ctor.newInstance((short)800,(byte)77,8589934593L,-42,8589934593L,false,"b");
    return a.text + "/" + (a.f == 12345f) + "/" + (a.d == -4.5d) + "/"
        + b.text + "/" + (b.f == -42f) + "/" + (b.d == 8589934593d);`,
  PrimitiveMismatch: `
    Constructor<NumberBox> ctor = NumberBox.class.getConstructor(int.class);
    String s = "";
    try { NumberBox.class.getConstructor(Integer.class); } catch (NoSuchMethodException e) { s += "boxed/"; }
    try { ctor.newInstance((Object)null); } catch (IllegalArgumentException e) { s += "null/"; }
    try { ctor.newInstance(1L); } catch (IllegalArgumentException e) { s += "narrow/"; }
    try { ctor.newInstance(true); } catch (IllegalArgumentException e) { s += "boolean/"; }
    return s + ctor.newInstance(42).value;`,
  PackageAccess: `
    Label label = new Label("blue");
    Probe a = Probe.class.getDeclaredConstructor(Label.class).newInstance(label);
    Probe b = Probe.class.getDeclaredConstructor(Label.class,String.class).newInstance(label,"two");
    PackageBox c = PackageBox.class.getDeclaredConstructor().newInstance();
    PackageBox d = PackageBox.class.getConstructor(String.class).newInstance("public");
    return a.text + "/" + b.text + "/" + c.text + "/" + d.text;`,
  PrivateAccess: `
    Constructor<Probe> hidden = Probe.class.getDeclaredConstructor(String.class);
    try { hidden.newInstance("forbidden"); return "unexpected"; }
    catch (IllegalAccessException expected) { return "denied/" + Counters.privateCalls; }`,
  DeniedInitialization: `
    Constructor<PrivateBox> ctor = PrivateBox.class.getDeclaredConstructor();
    try { ctor.newInstance(); return "unexpected"; }
    catch (IllegalAccessException expected) { return "denied/" + Counters.denied; }`,
  AbstractClass: `
    try { AbstractBox.class.getConstructor().newInstance(); return "unexpected"; }
    catch (InstantiationException expected) { return "abstract"; }`,
  InitializeOnce: `
    Constructor<Cold> ctor = Cold.class.getConstructor();
    String s = Counters.initialized + "/" + Counters.created;
    Cold first = ctor.newInstance();
    s += "/" + Counters.initialized + "/" + first.sequence;
    Cold second = ctor.newInstance();
    return s + "/" + Counters.initialized + "/" + second.sequence;`,
  WrappedException: `
    Constructor<Fallible> ctor = Fallible.class.getConstructor(String.class);
    String s = "";
    try { ctor.newInstance("failure"); }
    catch (InvocationTargetException expected) {
      Throwable cause = expected.getCause();
      s = cause.getMessage() + "/" + (cause instanceof IllegalStateException)
          + "/" + (cause == expected.getTargetException());
    }
    Fallible ok = ctor.newInstance("ready");
    return s + "/" + ok.name + "/" + Fallible.attempts;`,
  NestedConstruction: `
    Constructor<Relay> ctor = Relay.class.getConstructor(String.class);
    String s = "";
    try { ctor.newInstance("failure"); }
    catch (InvocationTargetException outer) {
      Throwable inner = outer.getTargetException();
      s = (inner instanceof InvocationTargetException) + "/" + inner.getCause().getMessage();
    }
    return s + "/" + ctor.newInstance("resume").value.name;`,
  GuestValidation: `
    Constructor<Fallible> ctor = Fallible.class.getConstructor(String.class);
    try { ctor.newInstance((Object)null); return "unexpected"; }
    catch (IllegalArgumentException rejected) { return "wrong layer"; }
    catch (InvocationTargetException wrapper) {
      return wrapper.getCause().getMessage() + "/" + (wrapper.getCause() instanceof IllegalArgumentException);
    }`,
}
const names = Object.keys(cases)
const imports = `
import java.lang.reflect.Constructor;
import java.lang.reflect.InvocationTargetException;
import java.util.Arrays;
import java.util.List;`
const checks = `
public class Probe {
    final String text;
    Object value;
    public Probe() { text = "zero"; }
    public Probe(Object o) { text = "object"; value = o; }
    public Probe(String s, Label label) { text = s + "-" + label.name; value = label; }
    protected Probe(Label label) { text = "protected-" + label.name; }
    Probe(Label label, String s) { text = "package-" + label.name + "-" + s; }
    private Probe(String s) { text = s; Counters.privateCalls++; }
}
class Label {
    final String name;
    Label(String s) { name = s; }
}
class Child extends Probe {
    public Child() {}
}
class PackageBox {
    String text;
    PackageBox() { text = "package"; }
    public PackageBox(String s) { text = s; }
}
class VarArgs {
    final String[] values;
    public VarArgs(String... args) { values = args; }
}
abstract class AbstractBox { public AbstractBox() {} }
class Outer {
    final String prefix;
    Outer(String value) { prefix = value; }
    public class Inner {
        final String text;
        public Inner(String name) { text = prefix + "-" + name; }
    }
}
class AllTypes {
    public AllTypes(boolean z,byte b,short s,char c,int i,long l,float f,double d) {}
}
class NumberBox {
    final int value;
    public NumberBox(int i) { value = i; }
}
class Numbers {
    final String text;
    final float f;
    final double d;
    public Numbers(short s,int i,long l,float f,double d,boolean enabled,String label) {
        text = label + "/" + s + "/" + i + "/" + l + "/" + enabled;
        this.f = f;
        this.d = d;
    }
}
class Counters {
    static int initialized, created, privateCalls, denied;
}
class PrivateBox {
    static { Counters.denied++; }
    private PrivateBox() {}
}
class Cold {
    static { Counters.initialized++; }
    final int sequence;
    public Cold() { sequence = ++Counters.created; }
}
class Fallible {
    static int attempts;
    final String name;
    public Fallible(String s) {
        attempts++;
        if (s == null) throw new IllegalArgumentException("missing value");
        if ("failure".equals(s)) throw new IllegalStateException(s);
        name = s;
    }
}
class Relay {
    final Fallible value;
    public Relay(String s) throws Exception {
        value = Fallible.class.getConstructor(String.class).newInstance(s);
    }
}
class Checks {
    static String metadata(Constructor<?> c) {
        String s = c.getName() + "/" + c.getDeclaringClass().getName() + "/" + c.getModifiers()
            + "/" + c.getParameterCount() + "/" + c.isVarArgs() + "/" + c.isSynthetic();
        for (Class<?> t : c.getParameterTypes()) s += "/" + t.getName();
        return "[" + s + "]";
    }
    // Enumeration order is unspecified. Compare the signature set and
    // count without sorting or using any guest constructor's identity.
    static String inventory(Constructor<?>[] constructors) {
        List<Constructor<?>> list = Arrays.asList(constructors);
        int bits = 0;
        for (Constructor<?> c : list) {
            Class<?>[] args = c.getParameterTypes();
            if (c.getDeclaringClass() != Probe.class || c.getParameterCount() != args.length) return "wrong owner";
            if (args.length == 0) bits |= 1;
            else if (args.length == 1 && args[0] == Object.class) bits |= 2;
            else if (args.length == 1 && args[0] == Label.class) bits |= 4;
            else if (args.length == 1 && args[0] == String.class) bits |= 8;
            else if (args.length == 2 && args[0] == String.class && args[1] == Label.class) bits |= 16;
            else if (args.length == 2 && args[0] == Label.class && args[1] == String.class) bits |= 32;
        }
        return "[" + list.size() + "/" + bits + "]";
    }
    ${names.map(name=>`static String ${name}() throws Exception { ${cases[name]} }`).join('\n')}
}`

let fixture
test.before(()=>{
  if (!sdkTest.skip) fixture = javaFixture({imports,checks,names})
})
for (const [index,name] of names.entries()) {
  const label = name.replace(/([a-z0-9])([A-Z])/g,'$1 $2').toLowerCase()
  test('DEX guest constructors agree with the JDK on '+label,sdkTest,t=>{
    const app = runtime(fixture.dex,'Check'+name)
    t.after(()=>app.guest.destroy())
    assert.deepEqual(app.draw(),[fixture.expected[index]])
  })
}
