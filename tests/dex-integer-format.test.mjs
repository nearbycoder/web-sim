import assert from 'node:assert/strict'
import test from 'node:test'
import { javaFixture, runtime, sdkTest } from './dex-helpers.mjs'

const names = ['clock', 'limits', 'grouping', 'boxed', 'longs']
const checks = `
class Checks {
    static NumberFormat printer() { return NumberFormat.getIntegerInstance(Locale.US); }
    static String clock() {
        NumberFormat f = printer();
        f.setGroupingUsed(false);
        f.setMinimumIntegerDigits(2);
        return f.format(0) + "/" + f.format(3) + "/" + f.format(15) + "/" + f.format(-3);
    }
    static String limits() {
        NumberFormat f = printer();
        f.setMinimumIntegerDigits(4);
        f.setMaximumIntegerDigits(2);
        String out = f.getMinimumIntegerDigits() + "/" + f.format(1) + "/" + f.format(-152);
        f.setMaximumIntegerDigits(-2);
        out += "/" + f.getMaximumIntegerDigits() + "/" + f.format(-345) + "/" + f.format(0);
        f.setMinimumIntegerDigits(3);
        return out + "/" + f.getMaximumIntegerDigits() + "/" + f.format(1);
    }
    static String grouping() {
        NumberFormat f = printer();
        f.setMinimumIntegerDigits(5);
        String out = f.format(123) + "/" + f.format(-7);
        f.setGroupingUsed(false);
        return out + "/" + f.format(-12345);
    }
    static String boxed() {
        NumberFormat f = printer();
        f.setMinimumIntegerDigits(3);
        return f.format((Object)Integer.valueOf(-1)) + "/" + f.format((Object)Short.valueOf((short)-2))
            + "/" + f.format((Object)Long.valueOf(-3));
    }
    static String longs() {
        NumberFormat f = printer();
        return f.format(Long.MIN_VALUE) + "/" + f.format(Long.MAX_VALUE);
    }
}
`

let fixture
for (const [i, name] of names.entries()) test('NumberFormat integer digits ' + name + ' agree with the JDK', sdkTest, t => {
  fixture ??= javaFixture({imports: 'import java.text.NumberFormat; import java.util.Locale;', checks, names})
  const {guest, draw} = runtime(fixture.dex, 'Check' + name)
  t.after(() => guest.close())
  assert.deepEqual(draw(), [fixture.expected[i]])
})
