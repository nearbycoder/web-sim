import assert from 'node:assert/strict'
import test from 'node:test'
import { javaFixture, runtime, sdkTest } from './dex-helpers.mjs'

const names = ['universe','empty','jumbo','platform','edits','copies','errors']
const imports = 'import java.util.*; import java.util.concurrent.TimeUnit;'
const checks = `
class Checks {
    enum Direction { WEST, EAST { int weight() { return 2; } }, SOUTH, NORTH }
    enum Empty {}
    enum Large { ${Array.from({length:73},(_,i)=>'E'+(81-i)).join(', ')} }
    static String order(Collection<? extends Enum<?>> items) {
        String result = "";
        for (Enum<?> item : items) result += item.ordinal();
        return items.size() + ":" + result;
    }
    static String universe() {
        Set<Direction> all = EnumSet.allOf(Direction.class);
        Object reference = all;
        return order(all) + "/" + (reference instanceof HashSet) + "/" + (reference instanceof EnumSet)
            + "/" + (all.iterator().next() == Direction.WEST);
    }
    static String empty() {
        return order(EnumSet.allOf(Empty.class)) + order(EnumSet.noneOf(Direction.class));
    }
    static String jumbo() {
        EnumSet<Large> values = EnumSet.allOf(Large.class);
        values.remove(Large.E17);
        return order(values) + "-" + values.contains(Large.E16);
    }
    static String platform() { return order(EnumSet.allOf(TimeUnit.class)); }
    static String edits() {
        EnumSet<Direction> picked = EnumSet.of(Direction.NORTH, Direction.EAST, Direction.NORTH);
        boolean first = picked.add(Direction.SOUTH), second = picked.add(Direction.EAST);
        Set<Direction> plain = picked;
        plain.add(Direction.WEST);
        String before = order(picked);
        picked.clear();
        plain.addAll(Arrays.asList(Direction.NORTH, Direction.WEST, Direction.WEST));
        return before + "/" + first + "/" + second + "/" + order(plain);
    }
    static String copies() {
        EnumSet<Direction> a = EnumSet.range(Direction.EAST, Direction.SOUTH);
        EnumSet<Direction> b = a.clone();
        a.clear();
        EnumSet<Direction> c = EnumSet.copyOf(Arrays.asList(Direction.NORTH, Direction.WEST));
        return order(EnumSet.complementOf(b)) + "/" + order(EnumSet.copyOf(a)) + "/" + order(c)
            + "/" + order(EnumSet.of(Direction.NORTH,Direction.EAST,Direction.EAST,Direction.WEST,Direction.SOUTH,Direction.NORTH));
    }
    static String errors() {
        String s = "";
        Set raw = EnumSet.noneOf(Direction.class);
        try { raw.add(null); } catch (NullPointerException expected) { s += "A"; }
        try { raw.add(Large.E81); } catch (ClassCastException expected) { s += "B"; }
        try { EnumSet.allOf((Class)String.class); } catch (ClassCastException expected) { s += "C"; }
        try { EnumSet.copyOf(Collections.<Direction>emptyList()); } catch (IllegalArgumentException expected) { s += "D"; }
        try { EnumSet.range(Direction.NORTH,Direction.EAST); } catch (IllegalArgumentException expected) { s += "E"; }
        return s + raw.size();
    }
}`
let fixture
for (const [i,name] of names.entries()) {
  test('EnumSet agrees with the JDK on ' + name, sdkTest, t => {
    const { dex, expected } = fixture ??= javaFixture({ imports, checks, names })
    const { guest, draw } = runtime(dex, 'Check' + name)
    t.after(() => guest.close())
    assert.deepEqual(draw(), [expected[i]])
  })
}
