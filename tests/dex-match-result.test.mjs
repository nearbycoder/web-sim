import assert from 'node:assert/strict'
import test from 'node:test'
import { javaFixture, runtime, sdkTest } from './dex-helpers.mjs'

const names = ['live', 'snapshot', 'quote']
const checks = `
class Checks {
    static String quote() {
        String raw = "path/a.+(b)[c]{d}\\\\E🌱";
        String quoted = Pattern.quote(raw);
        return quoted + "/" + Pattern.compile("^" + quoted + "$").matcher(raw).matches() + "/" +
            Pattern.compile(Pattern.quote("x?") + "+").matcher("x???").matches() + "/" +
            Pattern.compile(Pattern.quote("")).matcher("").matches();
    }
    static String live() {
        Object ref = Pattern.compile("(a)(b)?").matcher("ab/a");
        MatchResult m = (MatchResult)ref;
        ((Matcher)ref).find();
        String first = m.start() + "/" + m.end() + "/" + m.group(2);
        ((Matcher)ref).find();
        return first + "/" + m.groupCount() + "/" + m.group() + "/" + m.start(1) + "/" +
            m.end(2) + "/" + (m.group(2) == null);
    }
    static String snapshot() {
        Matcher m = Pattern.compile("([a-z]+)").matcher("one two");
        m.find();
        MatchResult first = m.toMatchResult();
        m.find();
        MatchResult second = m.toMatchResult();
        m.reset("third");
        m.find();
        return first.group() + "/" + second.group(1) + "/" + second.start() + "/" +
            m.group() + "/" + (first instanceof Matcher);
    }
}
`

let fixture
for (const [i, name] of names.entries()) test('MatchResult ' + name + ' agrees with the JDK', sdkTest, t => {
  fixture ??= javaFixture({imports:'import java.util.regex.*;',checks,names})
  const {guest, draw} = runtime(fixture.dex, 'Check' + name)
  t.after(() => guest.close())
  assert.deepEqual(draw(), [fixture.expected[i]])
})
