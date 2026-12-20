import assert from 'node:assert/strict'
import test from 'node:test'
import { javaFixture, runtime, sdkTest } from './dex-helpers.mjs'

const names = ['name', 'visibility', 'inheritance', 'elements', 'defaults', 'method', 'enumType']
const checks = `
@Retention(RetentionPolicy.RUNTIME) @interface Name { String value(); }
@Retention(RetentionPolicy.CLASS) @interface Hidden {}
@Inherited @Retention(RetentionPolicy.RUNTIME) @interface Parent { String value(); }
@Retention(RetentionPolicy.RUNTIME) @interface Options {
    String[] aliases();
    boolean enabled() default true;
    Class<?> model();
    int number();
    String title() default "default";
    long width();
}
@Name("entry/🌿") @Hidden @Parent("base")
class Base {
    @Name("method") public void sample() {}
}
class Descendant extends Base {}
@Parent("replacement") class OverrideParent extends Descendant {}
@Options(aliases={"one","two"}, model=Base.class, number=-1234, width=123456789012L)
class Config {}
enum Choice { NORMAL, SPECIAL { public String toString() { return "special"; } } }
class Checks {
    static String enumType() {
        return Choice.class.isEnum() + "/" + Choice.SPECIAL.getClass().isEnum() + "/" +
            Enum.class.isEnum() + "/" + Base.class.isEnum() + "/" + java.util.concurrent.TimeUnit.class.isEnum();
    }
    static String name() {
        Name tag = Base.class.getAnnotation(Name.class);
        return tag.value() + "/" + (tag.annotationType() == Name.class) + "/" +
            Base.class.getDeclaredAnnotation(Name.class).value();
    }
    static String visibility() {
        String out = Base.class.getDeclaredAnnotations().length + "/" +
            Base.class.isAnnotationPresent(Hidden.class) + "/" + (Base.class.getAnnotation(Hidden.class) == null);
        try { Base.class.getAnnotation(null); }
        catch (NullPointerException expected) { out += "/null"; }
        return out;
    }
    static String inheritance() {
        return Descendant.class.getAnnotation(Parent.class).value() + "/" +
            Descendant.class.isAnnotationPresent(Name.class) + "/" +
            (Descendant.class.getDeclaredAnnotation(Parent.class) == null) + "/" +
            Descendant.class.getDeclaredAnnotations().length + "/" +
            Descendant.class.getAnnotations().length + "/" + OverrideParent.class.getAnnotations().length + "/" +
            OverrideParent.class.getAnnotation(Parent.class).value();
    }
    static String elements() {
        Options options = Config.class.getAnnotation(Options.class);
        String[] aliases = options.aliases();
        aliases[0] = "changed";
        return options.aliases()[0] + "/" + aliases[1] + "/" + (options.model() == Base.class)
            + "/" + options.number() + "/" + options.width();
    }
    static String defaults() {
        Options options = Config.class.getAnnotation(Options.class);
        return options.enabled() + "/" + options.title();
    }
    static String method() throws Exception {
        return Base.class.getMethod("sample").getAnnotation(Name.class).value();
    }
}
`

let fixture
for (const [i, name] of names.entries()) test('runtime annotation ' + name + ' agrees with the JDK', sdkTest, t => {
  fixture ??= javaFixture({imports:'import java.lang.annotation.*;',checks,names,minApi:26})
  const {guest, draw} = runtime(fixture.dex, 'Check' + name)
  t.after(() => guest.close())
  assert.deepEqual(draw(), [fixture.expected[i]])
})
