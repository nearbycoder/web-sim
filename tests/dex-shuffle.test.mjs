import assert from 'node:assert/strict'
import test from 'node:test'
import { javaFixture, runtime, sdkTest } from './dex-helpers.mjs'

const names = ['array', 'slice', 'permutation', 'immutable', 'empty', 'invalid']
const checks = `
class Checks {
    static String array() {
        Random random = new Random(12345L);
        String[] backing = {"a","b","c","d","e","f","g","h","i"};
        List<String> list = Arrays.asList(backing);
        Collections.shuffle(list,random);
        String out = "";
        for (String s : backing) out += s;
        return out + "/" + random.nextInt();
    }
    static String slice() {
        List<Integer> list = new ArrayList<>();
        for (int i = 0; i < 11; i++) list.add(i);
        Iterator<Integer> before = list.iterator();
        Collections.shuffle(list.subList(2,10),new Random(-42L));
        String out = "";
        while (before.hasNext()) out += before.next() + "/";
        return out;
    }
    static String permutation() {
        List<Integer> list = new ArrayList<>();
        for (int i = 0; i < 25; i++) list.add(i);
        Collections.shuffle(list);
        int seen = 0;
        for (int i : list) seen |= 1 << i;
        return list.size() + "/" + seen;
    }
    static String immutable() {
        List<String> list = Collections.unmodifiableList(Arrays.asList("a","b","c","d"));
        Random random = new Random(345L);
        try { Collections.shuffle(list,random); return "oops"; }
        catch (UnsupportedOperationException expected) { return list.get(1) + "/" + random.nextInt(); }
    }
    static String empty() {
        List<Integer> one = Collections.singletonList(5);
        Collections.shuffle(Collections.emptyList(),(Random)null);
        Collections.shuffle(one);
        return one.get(0).toString();
    }
    static String invalid() {
        String out = "";
        try { Collections.shuffle(null); }
        catch (NullPointerException expected) { out += "list"; }
        try { Collections.shuffle(Arrays.asList(1,2),(Random)null); }
        catch (NullPointerException expected) { out += "/random"; }
        return out;
    }
}
`

let fixture
for (const [i, name] of names.entries()) test('Collections.shuffle ' + name + ' agrees with the JDK', sdkTest, t => {
  fixture ??= javaFixture({imports: 'import java.util.*;', checks, names})
  const {guest, draw} = runtime(fixture.dex, 'Check' + name)
  t.after(() => guest.close())
  assert.deepEqual(draw(), [fixture.expected[i]])
})
