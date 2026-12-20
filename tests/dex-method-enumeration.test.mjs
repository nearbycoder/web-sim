import assert from 'node:assert/strict'
import test from 'node:test'
import { javaFixture, runtime, sdkTest } from './dex-helpers.mjs'

const names = ['declared', 'visible', 'invoke']
const checks = `
interface Greeting {
    default String greet() { return "hello"; }
    static String utility() { return "static"; }
}
class Parent {
    public String inherited() { return "base"; }
    public String value() { return "old"; }
    private void hidden() {}
}
class Child extends Parent implements Greeting {
    public Child() {}
    public String value() { return "new"; }
    public String value(String s) { return s; }
    private static int secret() { return 5; }
}
class Checks {
    static String declared() {
        Method[] list = Child.class.getDeclaredMethods();
        int visible = 0, hidden = 0;
        for (Method m : list) {
            if (m.getDeclaringClass() != Child.class) return "inherited";
            if (Modifier.isPublic(m.getModifiers())) visible++;
            if (Modifier.isPrivate(m.getModifiers())) hidden++;
        }
        return list.length + "/" + visible + "/" + hidden;
    }
    static String visible() {
        int inherited = 0, overrides = 0, overloads = 0, defaults = 0;
        for (Method m : Child.class.getMethods()) {
            String name = m.getName();
            if (name.equals("inherited") && m.getDeclaringClass() == Parent.class) inherited++;
            if (name.equals("value")) {
                if (m.getParameterTypes().length == 0) overrides++; else overloads++;
            }
            if (name.equals("greet")) defaults++;
            if (name.equals("utility") || name.equals("secret") || name.equals("hidden")) return "wrong visibility";
        }
        return inherited + "/" + overrides + "/" + overloads + "/" + defaults;
    }
    static String invoke() throws Exception {
        for (Method m : Child.class.getMethods()) {
            if (m.getName().equals("value") && m.getParameterTypes().length == 0 &&
                m.getReturnType() == String.class) {
                m.setAccessible(true);
                return (String)m.invoke(new Child());
            }
        }
        return "missing";
    }
}
`

let fixture
for (const [i, name] of names.entries()) test('Class method enumeration ' + name + ' agrees with the JDK', sdkTest, t => {
  fixture ??= javaFixture({imports:'import java.lang.reflect.*;',checks,names,minApi:26})
  const {guest, draw} = runtime(fixture.dex, 'Check' + name)
  t.after(() => guest.close())
  assert.deepEqual(draw(), [fixture.expected[i]])
})
