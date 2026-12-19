import assert from 'node:assert/strict'
import test from 'node:test'
import { javaFixture, runtime, sdkTest } from './dex-helpers.mjs'

// D8 supplies the system nesting metadata. No matching attributes or
// class names are manufactured by the test harness.
const cases = {
  TopLevel: 'return describe(Plain.class);',
  DollarAndDigits: 'return describe(Top$2026.class) + describe($27.class) + describe(Plain$3Row.class);',
  StaticMember: 'return describe(Owner.Nested.class) + describe(Owner.Role.class);',
  InnerMember: 'return describe(Owner.Inner.class) + describe(Owner.Nested.Inner$4.class);',
  MemberWithDollar: 'return describe(Owner.Label$7.class) + describe(Owner.Label$7.Row$2.class);',
  StaticLocal: 'return Owner.staticLocal();',
  InstanceLocal: 'return new Owner().instanceLocal();',
  ConstructorLocal: 'return new InConstructor().local;',
  AnonymousMethod: 'return new Owner().anonymous();',
  AnonymousConstructor: 'return new InConstructor().anonymous;',
  AnonymousField: 'return FieldOwner.describeFields();',
  InitializerLocals: 'return Initializers.staticLocal + new Initializers().instanceLocal;',
  MixedDeclarations: 'return describe(MixedOwner.Member.class) + new MixedOwner().local;',
  MemberOfLocal: 'return Owner.memberOfLocal();',
  MemberOfAnonymous: 'return Owner.memberOfAnonymous();',
  MetadataOnly: 'return describe(Lazy.Nested.class) + Counter.count;',
}
const names = Object.keys(cases)
const checks = `
class Plain {}
class Top$2026 {}
class $27 {}
class Plain$3Row {}
class Counter { static int count; }
class Lazy {
    static { Counter.count++; }
    static class Nested { static { Counter.count++; } }
}
abstract class Token {
    int number;
    Token(int n) { number = n; }
    String describe() { return number + ":" + Checks.describe(getClass()); }
}
class Owner {
    static class Nested { class Inner$4 {} }
    interface Role {}
    class Inner {}
    static class Label$7 { static class Row$2 {} }
    static String staticLocal() {
        class Row$9 {}
        return Checks.describe(Row$9.class);
    }
    String instanceLocal() {
        class Row {}
        return Checks.describe(new Row().getClass());
    }
    String anonymous() {
        Token value = new Token(11) { { number += 4; } };
        return value.describe();
    }
    static String memberOfLocal() {
        class Local { class Child {} }
        return Checks.describe(Local.class) + Checks.describe(Local.Child.class);
    }
    static String memberOfAnonymous() {
        return new Object() {
            class Detail$8 {}
            String description() { return Checks.describe(Detail$8.class); }
        }.description();
    }
}
class InConstructor {
    String local, anonymous;
    InConstructor() {
        class Detail {}
        local = Checks.describe(Detail.class);
        Token value = new Token(20) { { number += 2; } };
        anonymous = value.describe();
    }
}
class FieldOwner {
    static final Token shared = new Token(30) { { number++; } };
    final Token instance = new Token(40) { { number += 2; } };
    static String describeFields() { return shared.describe() + new FieldOwner().instance.describe(); }
}
class Initializers {
    static String staticLocal;
    String instanceLocal;
    static {
        class StaticBlock {}
        staticLocal = Checks.describe(StaticBlock.class);
    }
    {
        class InstanceBlock {}
        instanceLocal = Checks.describe(InstanceBlock.class);
    }
}
// D8 records block-local classes with EnclosingClass, just as for a
// member. Only the actual member appears in its owner's MemberClasses.
class MixedOwner {
    static class Member {}
    String local;
    {
        class Local$8 {}
        local = Checks.describe(Local$8.class);
    }
}
class Checks {
    static String name(Class<?> type) { return type == null ? "-" : type.getName(); }
    static String describe(Class<?> type) {
        Class<?> owner = type.getEnclosingClass();
        Class<?> declared = type.getDeclaringClass();
        return "[" + type.getName() + "/" + type.getSimpleName() + "/" + type.getCanonicalName()
            + "/" + type.isAnonymousClass()
            + "/" + type.isMemberClass() + "/" + type.isLocalClass() + "/" + name(owner)
            + "/" + name(declared) + "/" + (owner == type.getEnclosingClass())
            + "/" + (declared == type.getDeclaringClass()) + "]";
    }
    ${names.map(name=>`static String ${name}() { ${cases[name]} }`).join('\n')}
}`

let fixture
test.before(()=>{
  if (!sdkTest.skip) fixture = javaFixture({imports:'',checks,names})
})
for (const [index,name] of names.entries()) {
  const label = name.replace(/([a-z0-9])([A-Z])/g,'$1 $2').toLowerCase()
  test('DEX class nesting agrees with the JDK on '+label,sdkTest,t=>{
    const app = runtime(fixture.dex,'Check'+name)
    t.after(()=>app.guest.destroy())
    assert.deepEqual(app.draw(),[fixture.expected[index]])
  })
}
