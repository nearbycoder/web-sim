import assert from 'node:assert/strict'
import test from 'node:test'
import { javaFixture, runtime, sdkTest } from './dex-helpers.mjs'

// Compare the same Java methods on the JDK and in a real D8 Activity.
// The size field of a guest-backed collection belongs to guest bytecode.
const imports = 'import java.io.ByteArrayOutputStream; import java.util.*;'
const checks = `
class Messages extends AbstractList<String> {
    int count = 1, reads;
    public int size() {
        reads++;
        if (count < 0) throw new IllegalStateException("size");
        return count;
    }
    public String get(int index) { return "release"; }
}
class MoreMessages extends Messages {}
class EmptyOverride extends Messages {
    int calls;
    public boolean isEmpty() { calls++; return true; }
}
class SuperCall extends Messages {
    public boolean isEmpty() { return super.isEmpty(); }
}
class Concrete extends ArrayList<String> {
    public int size() { return 9; }
}
class Options extends AbstractSet<String> {
    public int size() { return 3; }
    public Iterator<String> iterator() { throw new AssertionError(); }
}
class Records extends AbstractCollection<String> {
    public int size() { return 2; }
    public Iterator<String> iterator() { throw new AssertionError(); }
}
class Index extends AbstractMap<String,String> {
    public int size() { return 1; }
    public Set<Map.Entry<String,String>> entrySet() { throw new AssertionError(); }
}
class Checks {
    static String encodedList() throws Exception {
        List<String> items = new MoreMessages();
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        // A length-delimited repeated field. Its writer and size calculator
        // must observe the same collection even through a List reference.
        out.write(50);
        out.write(items.size() * 9);
        if (!items.isEmpty()) for (int i = 0; i < items.size(); i++) {
            byte[] item = items.get(i).getBytes("UTF-8");
            out.write(10);
            out.write(item.length);
            out.write(item);
        }
        byte[] data = out.toByteArray();
        return data[1] + "/" + (data.length - 2) + "/" + data[data.length - 1];
    }
    static String liveSize() {
        Messages items = new MoreMessages();
        boolean before = items.isEmpty();
        items.count = 0;
        boolean after = items.isEmpty();
        return before + "/" + after + "/" + items.reads;
    }
    static String failedSize() {
        Messages items = new Messages();
        items.count = -1;
        try { items.isEmpty(); return "missed"; }
        catch (IllegalStateException expected) {
            items.count = 1;
            return expected.getMessage() + "/" + items.isEmpty() + "/" + items.reads;
        }
    }
    static String abstractAndConcrete() {
        Collection<String> set = new Options();
        Collection<String> records = new Records();
        List<String> direct = new Concrete();
        Map<String,String> map = new Index();
        return set.isEmpty() + "/" + records.isEmpty() + "/" + direct.isEmpty() + "/" + map.isEmpty();
    }
    static String overrideAndSuper() {
        EmptyOverride a = new EmptyOverride();
        List<String> list = a;
        SuperCall b = new SuperCall();
        return list.isEmpty() + "/" + a.calls + "/" + a.reads + "/" + b.isEmpty() + "/" + b.reads;
    }
    static String readOnlyView() {
        Messages items = new MoreMessages();
        List<String> view = Collections.unmodifiableList(items);
        boolean before = view.isEmpty();
        int size = view.size();
        items.count = 0;
        boolean after = view.isEmpty();
        EmptyOverride own = new EmptyOverride();
        Collection<String> wrapped = Collections.unmodifiableCollection(own);
        return before + "/" + size + "/" + after + "/" + items.reads + "/" + wrapped.isEmpty() + "/" + own.calls;
    }
}`
const names = ['encodedList', 'liveSize', 'failedSize', 'abstractAndConcrete', 'overrideAndSuper', 'readOnlyView']
let fixture
for (const [index, name] of names.entries()) {
  test(`inherited Java collection isEmpty · ${name}`, sdkTest, t => {
    fixture ??= javaFixture({ imports, checks, names })
    const {guest,draw} = runtime(fixture.dex, 'Check' + name)
    t.after(guest.close)
    assert.deepEqual(draw(), [fixture.expected[index]])
  })
}
