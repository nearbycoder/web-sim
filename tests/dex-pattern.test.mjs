import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { compileJava, runtime, sdkTest } from './dex-helpers.mjs'

// The same small Java methods run in OpenJDK and in actual D8 activities.
// Keep the oracle independent of browser regex syntax and UTF-16 behavior.
const examples = {
  ReplaceClasses: `
    Matcher tags = Pattern.compile("<[^>]+>").matcher("<p>Alpha</p> and <i>beta</i>!");
    Matcher digits = Pattern.compile("[0-9]+").matcher("A12:34:56z");
    return tags.replaceAll("") + "/" + digits.replaceAll("#") + "/" + digits.replaceFirst("first");`,
  ReplaceBoundaries: `
    Matcher empty = Pattern.compile("[a]*").matcher("aab");
    Matcher faces = Pattern.compile("[📝]").matcher("x📝📝y📝");
    return empty.replaceAll("!") + "/" + faces.replaceAll("/") + "/" + faces.reset("untouched").replaceAll("");`,
  Scan: String.raw`return scan("([A-Za-z]+)(?:-(\\d+))?", "A-12, south, z-7");`,
  Bounds: `
    Matcher m = Pattern.compile("ab").matcher("abXab");
    return m.matches()+"/"+m.lookingAt()+"/"+m.group()+"/"+m.find()+"/"+m.start()+"/"+m.end()
        +"/"+m.find()+"/"+m.reset().find()+"/"+m.start();`,
  Region: `
    Pattern p = Pattern.compile("^([a-c]+)$");
    Matcher m = p.matcher("xyabcxy").region(2,5);
    String before = m.regionStart()+"/"+m.regionEnd()+"/"+m.hasAnchoringBounds()+"/"+m.hasTransparentBounds()
        +"/"+m.matches()+"/"+describe(m);
    m.useAnchoringBounds(false).useTransparentBounds(true);
    return before+"/"+m.lookingAt()+"/"+m.find()+"/"+m.reset().regionStart()+"/"+m.regionEnd()
        +"/"+m.hasAnchoringBounds()+"/"+m.hasTransparentBounds();`,
  Alternative: `
    Matcher m = Pattern.compile("((a)|(ab))c").matcher("abc");
    return m.matches()+":"+describe(m)+"/"+scan("a|ab|cd", "abcdab");`,
  Captures: `return scan("(x)?(a(b)?)+", "xaba a ab");`,
  Classes: String.raw`return scan("([a-zA-Z_]+)([^a-zA-Z_]+)", "red_15. Blue-") + scan("[]a-c-]+", "]-abc?");`,
  Shorthand: String.raw`return scan("(\\w+)\\s+(\\d+)", "_Hi 12 b\t23") + scan("[\\W\\d]+", "a!7bc?0");`,
  ClassHyphen: String.raw`return scan("[\\d-x]+","a-5xyz") + scan("[\\d-\\w]+", "a-09!");`,
  Escapes: String.raw`return scan("\\((a\\+b)\\)\\?\\[x\\]\\.\\\\", "(a+b)?[x].\\");`,
  Case: `
    Pattern p = Pattern.compile("[a-c]+XYZ", Pattern.CASE_INSENSITIVE);
    Matcher m = p.matcher("ABcxyZ");
    return (m.pattern() == p)+"/"+p.pattern()+"/"+p.toString()+"/"+p.flags()+"/"+m.matches()+"/"+m.group();`,
  Literal: String.raw`
    Pattern p = Pattern.compile("a.*(b)?[c]+^$|\\", Pattern.LITERAL | Pattern.CASE_INSENSITIVE);
    Matcher m = p.matcher("_A.*(B)?[C]+^$|\\!");
    return m.find()+"/"+describe(m);`,
  Lines: String.raw`
    String lines = "a\nb";
    Matcher m = Pattern.compile("a$").matcher("a\r\n");
    return Pattern.compile("a.b").matcher(lines).matches()+"/"+Pattern.compile("a.b", Pattern.DOTALL).matcher(lines).matches()
        +"/"+m.find()+"/"+m.end()+"/"+m.matches();`,
  Star: `return scan("(a*)a","aaaa") + scan("(a*?)a","aaaa");`,
  Plus: `return scan("(a+)a","aaaa") + scan("(a+?)a","aaaa");`,
  Optional: `return scan("(a?)a","aaaa") + scan("(a??)a","aaaa");`,
  Possessive: `
    return scan("a*+a", "aaab") + scan("a++a", "aaa") + scan("a?+a", "aaa")
        + scan("a{1,3}+a", "aaa aaaa") + scan("(?:(?:ab|a)++b|a)", "ab aab aaab");`,
  PossessiveGroups: `
    return scan("(ab|a)++b","ab abb aabbb") + scan("(a){1,2}+a|b", "aaa ab aaaa")
        + scan("(?:(?!z)[bc])++a","bca bba") + scan("(?:a{1,2}+b)++c","ababc aabc");`,
  PossessiveSuffix: String.raw`
    return scan("^[a-z]+(?:\\.[a-z](?:[a-z-]{0,6}[a-z])?)*+$","one.xy.a-b")
        + scan("^[a-z]+(?:\\.[a-z](?:[a-z-]{0,6}[a-z])?)*+$","one.a-");`,
  Behind: `
    return scan("(?<=abc)d", "d abcd abcd") + scan("(?<![0-9_])a", "a0a_a a")
        + scan("(?<=^|[.!?][)]?) +(?=[A-Z])", " A. B!) C? d");`,
  BehindCount: `
    return scan("(?<=(?:^|[ ])[-]{0,3}(?:[ab]|cd))!", "a! --cd! --b! z-b! ----a!")
        + scan("(?<!ab|c{1,3})!", "ab! ac! !")
        + scan("(?<=a{0,2})b", "b ab aab");`,
  BehindUnicode: String.raw`
    return scan("(?<=🙂)x", "🙂x x") + scan("(?<=[🙂])x", "🙂x")
        + scan("(?<![\\p{L}\\p{N}_])\\p{Lu}\\p{Ll}+", "Æon 1Az Élan")
        + scan("(?<=\\p{Cs})x", "🙂x ax");`,
  BehindRegion: `
    Matcher m=Pattern.compile("(?<=ab)c").matcher("abc").region(1,3);
    return m.find()+"/"+m.useAnchoringBounds(false).region(1,3).find()+"/"
        +m.useTransparentBounds(true).region(1,3).find()+"/"+m.start();`,
  BehindRetry: `
    return scan("a(?:(?<=x)b|(?<!z)b)","ab") + scan("(?:(?!x)(?<!y)a)+", "aaaaaaaaaaaaaaaaaaaa")
        + scan("(?!b(?<!ab))b","ab bb") + scan("(?<=a{64})b", "a".repeat(64)+"b");`,
  Backrefs: String.raw`
    return scan("(a|bb)\\1", "aabbbbaa") + scan("(a)?b\\1", "b aba")
        + scan("(ab|a)\\1b", "aab ababb") + scan("()(.)\\2\\1", "🙂🙂aa")
        + scan("(__|_)([a-z]+?)\\1|(~~)([a-z]+?)\\3", "__abc__ ~~def~~ _g_");`,
  CountExact: String.raw`return scan("([a-z]{2})(\\d{3})","xy123z ab007 bc01") + scan("a{002}?","aaaaa");`,
  CountRange: `return scan("([a-z]{2,4})([a-z]{1,2})","abcdefg ab abcde");`,
  CountOpen: `return scan("(ab){2,}a","abababa aba ababa") + scan("(x{0,})y","xxy y");`,
  CountLazy: `return scan("(x{1,4}?)(x{2,}?)","xxxxxx xxx") + scan("(a{0,2}?)b","aaab bab");`,
  CountZero: `return scan("(a){0}(b{0,0})","ab") + scan("(ab){0,1}","aba") + scan("((a)b){0,1}a","ab");`,
  CountAlternatives: `return scan("((a)|(bb)){2,4}b","aabbb babbbaab") + scan("((?:a|ab){2,3})c","ababc aaac");`,
  CountBacktrack: `return scan("((ab|a){1,3}?)(b{1,2})","abab abbb") + scan("(a{1,3}){2,3}ab","aaaaaab");`,
  CountNested: `return scan("((a{1,3}?b){1,2}){2}!","abaaabab! aaaabaaabab!");`,
  CountCaptureRestore: `
    return scan("((a){1}){1,2}a","abaab ab") + scan("(?:(a)){1,2}a","aa")
        + scan("((a)a){0,}a","aab") + scan("((a)){1}x|a","aab");`,
  CountGreedyRecursion: `
    return scan("((a){1,2}){1,2}a","aaaa") + scan("((a){0,2}){2,3}?a","aaaa")
        + scan("((a){1,2}?){1,2}a","aaaa") + scan("((a)+){2,3}a","aaaa");`,
  CountUnicode: `return scan("(.{2})","🙂aβ🙂z") + scan("(🙂{1,2})🙂","🙂🙂🙂");`,
  CountEscapes: String.raw`
    return scan("\\{\\d{1,2}\\}", "{7} {23} {999}") + scan("[{}]{2}","a{}{{")
        + "/" + Pattern.compile("a{3}", Pattern.LITERAL).matcher("a{3}").matches();`,
  CountRegion: `
    Matcher m = Pattern.compile("^((?:ab){2,3}?)$").matcher("-ababab-").region(1,7);
    return m.matches()+"/"+describe(m)+"/"+m.region(1,5).lookingAt()+"/"+describe(m);`,
  CountEmpty: `return scan("(a?){2}b","aab ab b") + scan("(?:a?){1,}b","aab ab b");`,
  CountSize: `
    String s = "x";
    for (int i=0; i<15; i++) s += s;
    return Pattern.compile("x{32768}").matcher(s).matches()+"/"
        + Pattern.compile("(x){32768}").matcher(s).matches()+"/"
        + Pattern.compile("x{0,32768}x").matcher(s).matches()+"/"
        + Pattern.compile("x{2147483647}").matcher("x").matches()+"/"
        + Pattern.compile("(?:x{1000}){2000000}").matcher("xx").matches();`,
  Empty: `return scan("a*", "aba") + scan("x*?", "ab") + scan("^|$", "xy");`,
  Unicode: String.raw`
    return scan("(.)", "🙂a") + scan("(\\D)", "🙂7") + scan("[^a]", "🙂a")
        + scan("[\\S]", "🙂 ") + scan("\\W", "🙂a") + scan("🙂+?", "🙂🙂");`,
  SurrogateRegion: String.raw`
    Matcher m = Pattern.compile(".").matcher("🙂");
    return m.region(0,1).find()+"/"+m.region(1,2).find()+"/"+m.start()+"/"+m.end()
        +"/"+Pattern.compile("\\D").matcher("a🙂").region(1,2).find();`,
}
const methods = `
class Checks {
  static String describe(Matcher m) {
    String s = m.start()+":"+m.end()+"="+m.group();
    for (int i=0; i<=m.groupCount(); i++) s += ","+m.start(i)+":"+m.end(i)+"="+m.group(i);
    return s;
  }
  static String scan(String regex, String text) {
    Matcher m = Pattern.compile(regex).matcher(text);
    String s = "";
    for (int i=0; i<=text.length() && m.find(); i++) s += "["+describe(m)+"]";
    return s + (m.find() ? "extra" : ".");
  }
  ${Object.entries(examples).map(([name,body])=>`static String ${name}() { ${body} }`).join('\n')}
}`

// These diagnostics include a deliberate work-limit check on a short,
// deterministic, empty-width repeat. They never run in the JDK oracle.
const rejected = [
  ['Unclosed', 'Pattern.compile("(abc")', /Unclosed Java pattern group/],
  ['ExtraClose', 'Pattern.compile("abc)")', /Unmatched Java pattern close/],
  ['BadEscape', String.raw`Pattern.compile("\\")`, /Incomplete Java pattern/],
  ['BadClass', 'Pattern.compile("[abc")', /Incomplete Java pattern/],
  ['BadRange', 'Pattern.compile("[z-a]")', /Invalid Java pattern range/],
  ['ClassEndpoint', String.raw`Pattern.compile("[a-\\d]")`, /Invalid Java pattern range/],
  ['Backref', String.raw`Pattern.compile("(a)\\2")`, /Unsupported Java pattern escape/],
  ['LookbehindLong', 'Pattern.compile("(?<=x{65})")', /Java pattern lookbehind length limit/],
  ['LookbehindOpen', 'Pattern.compile("(?<!ab+)")', /Java pattern lookbehind length limit/],
  ['LookbehindCapture', 'Pattern.compile("(?<=(abc))")', /Unsupported Java pattern lookbehind capture/],
  ['LookbehindNested', 'Pattern.compile("(?<=(?<!abc))")', /Nested Java pattern lookbehind/],
  ['LookbehindBudget', 'Pattern.compile("(?<=(?:a|a){19}z)x").matcher("aaaaaaaaaaaaaaaaaaaax").find()', /DEX work limit exceeded/],
  ['NoCount', 'Pattern.compile("a{}")', /Invalid Java pattern count/],
  ['MissingMin', 'Pattern.compile("a{,2}")', /Invalid Java pattern count/],
  ['NegativeCount', 'Pattern.compile("a{-2}")', /Invalid Java pattern count/],
  ['UnclosedCount', 'Pattern.compile("a{3")', /Unclosed Java pattern count/],
  ['InvalidMax', 'Pattern.compile("a{2,3,4}")', /Unclosed Java pattern count/],
  ['ReverseCount', 'Pattern.compile("a{7,2}")', /Invalid Java pattern count range/],
  ['CountOverflow', 'Pattern.compile("a{2147483648}")', /Java pattern count overflow/],
  ['MaxOverflow', 'Pattern.compile("a{1,9999999999999999999}")', /Java pattern count overflow/],
  ['Possessive', 'Pattern.compile("a{1,3}++")', /Unsupported Java pattern quantifier/],
  ['PossessiveBudget', 'Pattern.compile("(?:a|a){22}+z").matcher("aaaaaaaaaaaaaaaaaaaa").matches()', /DEX work limit exceeded/],
  ['NoAtom', 'Pattern.compile("{2}a")', /Unsupported Java pattern quantifier/],
  ['DoubleCount', 'Pattern.compile("a{2}{3}")', /Unsupported Java pattern quantifier/],
  ['NullableOuter', 'Pattern.compile("(?:a{0,2})*")', /Unsupported empty Java pattern repeat/],
  ['CountBudget', 'Pattern.compile("(?:){500001}").matcher("").matches()', /DEX work limit exceeded/],
  ['CountStack', `String text="x"; for (int i=0; i<14; i++) text+=text;
    Pattern.compile("(x){0,}").matcher(text).matches()`, /Java pattern backtracking limit/],
  ['EmptyLoop', 'Pattern.compile("(a?)*")', /Unsupported empty Java pattern repeat/],
  ['Flags', 'Pattern.compile("a", Pattern.CANON_EQ)', /Unsupported Java pattern flags/],
  ['TooLong', `Pattern.compile("${'a'.repeat(4097)}")`, /Java pattern length limit/],
  ['TooDeep', `Pattern.compile("${'(?:'.repeat(63)}a${')'.repeat(63)}")`, /Java pattern nesting limit/],
  ['TooMany', `Pattern.compile("${'(a)'.repeat(25)}")`, /Java pattern capture limit/],
  ['Region', 'Pattern.compile("a").matcher("ab").region(2,1)', /Invalid Java matcher region/],
  ['NoMatch', 'Pattern.compile("a").matcher("b").start()', /No successful Java match/],
  ['Cleared', 'Matcher m=Pattern.compile("a").matcher("a"); m.matches(); m.reset(); m.group()', /No successful Java match/],
  ['MissingGroup', 'Matcher m=Pattern.compile("a").matcher("a"); m.matches(); m.group(1)', /Invalid Java match group/],
]

const activity = (name,body)=>`
class ${name} extends Activity {
  protected void onCreate(Bundle state) {
    super.onCreate(state);
    TextView label = new TextView(this);
    ${body};
    setContentView(label);
  }
}`
let dex
function start(name) {
  dex ??= compileJava(`
    import android.app.Activity;
    import android.os.Bundle;
    import android.widget.Button;
    import android.widget.TextView;
    import java.util.regex.*;
    ${methods}
    class Cursor extends Activity {
      protected void onCreate(Bundle state) {
        super.onCreate(state);
        Pattern p = Pattern.compile("([0-9]+)");
        Matcher one = p.matcher("a12b07");
        Matcher two = p.matcher("xyz9");
        Button next = new Button(this);
        next.setText("Read");
        next.setAllCaps(false);
        next.setOnClickListener(v -> {
          if (!one.find()) one.reset().find();
          two.reset().find();
          next.setText(one.group(1)+":"+one.start()+"/"+two.group());
        });
        setContentView(next);
      }
    }
    ${Object.keys(examples).map(id=>activity('Check'+id,`label.setText(Checks.${id}())`)).join('\n')}
    ${rejected.map(([id,body])=>activity('Bad'+id,body)).join('\n')}
  `)
  return runtime(dex,name)
}

function oracle() {
  const path = mkdtempSync(join(tmpdir(),'web-sim-pattern-'))
  try {
    const home = process.env.JAVA_HOME || (existsSync('.work/jdk/bin/java') ? resolve('.work/jdk') : '')
    const file = join(path,'Oracle.java')
    writeFileSync(file,`import java.util.regex.*;
      class Oracle {
        public static void main(String[] args) {
          ${Object.keys(examples).map(id=>`System.out.println(Checks.${id}());`).join('\n')}
        }
      }
      ${methods}
    `)
    const text = execFileSync(home ? join(home,'bin','java') : 'java',
      ['-Dfile.encoding=UTF-8',file],{encoding:'utf8',timeout:30000})
    return text.replaceAll('\r\n','\n').trimEnd().split('\n')
  } finally {rmSync(path,{recursive:true,force:true})}
}

test('DEX Pattern and Matcher agree with the JDK on repeats, lookbehind, backreferences and UTF-16 positions',sdkTest,()=>{
  const expected=oracle()
  const names=Object.keys(examples)
  assert.equal(expected.length,names.length)
  for(const [index,id] of names.entries()){
    const app=start('Check'+id)
    try {assert.deepEqual(app.draw(),[expected[index]],id)} finally {app.guest.destroy()}
  }
})

test('two matchers keep separate captures and find cursors between Android button presses',sdkTest,()=>{
  const a=start('Cursor'),b=start('Cursor')
  assert.deepEqual(a.draw(),['Read'])
  assert.deepEqual(a.click(),['12:1/9'])
  assert.deepEqual(a.click(),['07:4/9'])
  assert.deepEqual(b.draw(),['Read'])
  assert.deepEqual(b.click(),['12:1/9'])
  assert.deepEqual(a.click(),['12:1/9'])
})

test('DEX rejects malformed and unsupported patterns, oversized inputs and invalid matcher state',sdkTest,()=>{
  for(const [name,,error] of rejected)assert.throws(()=>start('Bad'+name),error,name)
})
