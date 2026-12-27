import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeKotlinLexer from '../runtime/wasm/kotlin-lexer-core.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const engine = makeKotlinLexer({})
const encoder = new TextEncoder()
const bytes = value => encoder.encode(value)
const parse = value => JSON.parse(value)

const KOTLIN = `package com.example.app

import android.os.Bundle
import androidx.compose.runtime.Composable

@Composable
fun Greeting(name: String) {
    val raw = """a "quoted"
line"""
    /* outer /* inner */ still */
    val count = 0x1F_u
    val answer = items?.first() ?: 42
    val label = "Hi $name: \${items[0]}"
}

@Suppress("unused")
class MainActivity : AppCompatActivity() {
    override fun onCreate(saved: Bundle?) {
        super.onCreate(saved)
    }

    companion object {
        fun create() = MainActivity()
    }
}

interface Repo {
    fun load(id: String): Item
}

object Registry {
    fun register(item: Item) {}
}

fun String.trimAll(): String = this.trim()
`

const JAVA = `package com.example.app;

import android.app.Activity;
import android.os.Bundle;
import static java.lang.Math.max;

public class MainActivity extends Activity {
    @Override
    protected void onCreate(Bundle b) {
        long x = 1_000L;
        int h = 0xFF;
        double d = 2.5e-3;
        char c = '\\n';
        x >>>= 2;
        String s = "brace } in string";
        Object o = MainActivity.class;
    }
}

interface Listener {
    void done();
}

public @interface Marker {}
`

const LAYOUT = `<?xml version="1.0" encoding="utf-8"?>
<!-- @+id/ignored_in_comment -->
<LinearLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:layout_width="match_parent"
    android:layout_height="match_parent"
    android:orientation="vertical">
    <TextView
        android:id="@+id/title"
        android:text="Hello &amp; welcome"
        android:layout_width="wrap_content"
        android:layout_height="wrap_content" />
    <Button
        android:id="@+id/action_button"
        android:text="Go"
        android:layout_width="wrap_content"
        android:layout_height="wrap_content" />
    <TextView android:id="@+id/title" android:text="@id/not_a_definition" />
</LinearLayout>
`

const MANIFEST = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="com.example.app">
  <application android:name=".App" android:theme="@style/AppTheme">
    <activity android:name=".MainActivity" android:exported="true">
      <intent-filter>
        <action android:name="android.intent.action.MAIN" />
        <category android:name="android.intent.category.LAUNCHER" />
      </intent-filter>
    </activity>
  </application>
</manifest>
`

test('kotlin-lexer-core is a pure zero-unsafe zero-import Blood Wasm package', () => {
  const pkg = readFileSync(resolve(root, 'blood/kotlin-lexer-core/package.blood'), 'utf8')
  const source = readFileSync(resolve(root, 'blood/kotlin-lexer-core/src/lib.blood'), 'utf8')
  const bloodTests = readFileSync(resolve(root, 'blood/kotlin-lexer-core/src/lib_tests.blood'), 'utf8')
  const abi = parse(readFileSync(resolve(root, 'blood/kotlin-lexer-core/abi.json'), 'utf8'))
  const generatedPath = resolve(root, 'runtime/wasm/kotlin-lexer-core.mjs')
  assert.ok(existsSync(generatedPath), 'run node scripts/compile-blood.mjs kotlin-lexer-core first')
  assert.match(pkg, /name:\s*"kotlin-lexer-core"/)
  assert.doesNotMatch(pkg, /ld_flags|--allow-undefined|--export-memory/)
  assert.doesNotMatch(source, /std\.Unsafe|@unsafe|\bextern\b/)
  assert.doesNotMatch(bloodTests, /std\.Unsafe|@unsafe|\bextern\b/)
  assert.equal(abi.name, 'kotlin-lexer-core')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.deepEqual(abi.imports, [])
  assert.equal(abi.ws, null)
  assert.ok(abi.scratchBytes >= 1 << 20)
  assert.ok(abi.outBytes >= 1 << 20)
  const exported = [...source.matchAll(/@export\("([^"]+)"\)/g)].map(match => match[1])
  assert.equal(exported.length, abi.exports.length)
  for (const name of exported) assert.ok(abi.exports.some(spec => spec.name === name), `ABI missing ${name}`)
  for (const spec of abi.exports) assert.ok(exported.includes(spec.name), `unexpected export ${spec.name}`)
  assert.ok((bloodTests.match(/^test "/gm) ?? []).length >= 9)

  const generated = readFileSync(generatedPath, 'utf8')
  assert.match(generated, /^\/\/ Generated from blood\/kotlin-lexer-core\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /bloodModule\('/)
  assert.match(generated, /"imports":\[\]/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)[1]
  const binary = Buffer.from(encoded, 'base64')
  assert.ok(binary.length > 0 && binary.length < 512 * 1024, `unexpected Wasm size ${binary.length}`)
  const module = new WebAssembly.Module(binary)
  assert.deepEqual(WebAssembly.Module.imports(module), [])
  const wasmExports = new Set(
    WebAssembly.Module.exports(module).filter(row => row.kind === 'function').map(row => row.name),
  )
  for (const name of [
    'lex_kotlin', 'lex_java', 'lex', 'tokenize', 'token_count', 'lex_error',
    'balance_check', 'balance_check_lang', 'balanced', 'check_balanced', 'is_balanced',
    'balance_line', 'balance_col',
    'outline', 'outline_lang', 'outline_java',
    'xml_check', 'xml_valid', 'xml_validate', 'xml_ids', 'xml_references',
  ]) assert.ok(wasmExports.has(name), `missing Wasm export ${name}`)
  assert.equal(engine.blood, true)
  assert.ok(engine.raw && typeof engine.raw === 'object')
  for (const spec of abi.exports) assert.equal(typeof engine[spec.name], 'function', spec.name)
})

test('Kotlin lexer emits annotations raw strings nested comments numbers operators and spans', () => {
  const tokens = parse(engine.lex_kotlin(KOTLIN))
  assert.ok(Array.isArray(tokens) && tokens.length > 60)
  assert.equal(engine.token_count(KOTLIN, 'kotlin'), tokens.length)
  assert.equal(engine.lex(KOTLIN, 'kotlin'), engine.lex_kotlin(KOTLIN))
  assert.equal(engine.lex(KOTLIN, 'KOTLIN'), engine.lex_kotlin(KOTLIN))
  assert.equal(engine.tokenize(KOTLIN), engine.lex_kotlin(KOTLIN))
  assert.ok(!engine.lex_kotlin(KOTLIN).includes('\n'))

  const pkg = tokens.find(token => token.kind === 'keyword' && token.text === 'package')
  assert.deepEqual(pkg, {
    kind: 'keyword', text: 'package', line: 1, col: 1, endLine: 1, endCol: 8, start: 0, end: 7,
  })
  const annotation = tokens.find(token => token.kind === 'annotation' && token.text === '@Composable')
  assert.equal(annotation.line, 6)
  assert.equal(annotation.col, 1)
  const suppress = tokens.find(token => token.kind === 'annotation' && token.text === '@Suppress')
  assert.equal(suppress.line, 16)
  assert.equal(tokens.filter(token => token.kind === 'annotation').length, 2)

  const raw = tokens.find(token => token.kind === 'raw_string')
  assert.ok(raw.text.startsWith('"""') && raw.text.endsWith('"""'))
  assert.match(raw.text, /"quoted"\nline/)
  assert.equal(raw.line, 8)
  assert.equal(raw.endLine, 9)

  const comments = tokens.filter(token => token.kind === 'block_comment')
  assert.equal(comments.length, 1)
  assert.equal(comments[0].text, '/* outer /* inner */ still */')
  assert.equal(comments[0].line, 10)
  assert.ok(tokens.some(token => token.kind === 'line_comment') === false)

  assert.ok(tokens.some(token => token.kind === 'number' && token.text === '0x1F_u'))
  assert.ok(tokens.some(token => token.kind === 'keyword' && token.text === 'val'))
  assert.ok(tokens.some(token => token.kind === 'keyword' && token.text === 'fun'))
  assert.ok(tokens.some(token => token.kind === 'operator' && token.text === '?.'))
  assert.ok(tokens.some(token => token.kind === 'operator' && token.text === '?:'))
  assert.ok(tokens.some(token => token.kind === 'string' && token.text.includes('${items[0]}')))
  assert.equal(tokens.find(token => token.kind === 'string').line, 13)
  assert.equal(tokens.some(token => token.kind === 'unknown'), false)
  assert.deepEqual(parse(engine.lex_error(KOTLIN, 'kotlin')), { ok: true })
})

test('Java lexer handles keywords annotations numbers chars strings and operators', () => {
  const tokens = parse(engine.lex_java(JAVA))
  assert.ok(tokens.length > 60)
  assert.equal(engine.token_count(JAVA, 'java'), tokens.length)
  assert.equal(engine.lex(JAVA, 'java'), engine.lex_java(JAVA))
  assert.ok(tokens.some(token => token.kind === 'keyword' && token.text === 'public'))
  assert.ok(tokens.some(token => token.kind === 'keyword' && token.text === 'class'))
  assert.ok(tokens.some(token => token.kind === 'keyword' && token.text === 'extends'))
  assert.ok(tokens.some(token => token.kind === 'annotation' && token.text === '@Override'))
  assert.ok(tokens.some(token => token.kind === 'number' && token.text === '1_000L'))
  assert.ok(tokens.some(token => token.kind === 'number' && token.text === '0xFF'))
  assert.ok(tokens.some(token => token.kind === 'number' && token.text === '2.5e-3'))
  assert.ok(tokens.some(token => token.kind === 'char' && token.text === "'\\n'"))
  assert.ok(tokens.some(token => token.kind === 'operator' && token.text === '>>>='))
  assert.ok(tokens.some(token => token.kind === 'string' && token.text === '"brace } in string"'))
  assert.ok(tokens.some(token => token.kind === 'punctuation' && token.text === '.'))
  const annotationDecl = parse(engine.lex_java('public @interface Marker {}'))
  assert.ok(annotationDecl.some(token => token.kind === 'punctuation' && token.text === '@'))
  assert.ok(annotationDecl.some(token => token.kind === 'keyword' && token.text === 'interface'))
  const staticImport = parse(engine.lex_java('import static java.lang.Math.max;'))
  assert.ok(staticImport.some(token => token.kind === 'keyword' && token.text === 'static'))
  const moreNumbers = parse(engine.lex_java('double a = .5; long b = 0xFFUL; int c = 0b1010;'))
  assert.ok(moreNumbers.some(token => token.kind === 'number' && token.text === '.5'))
  assert.ok(moreNumbers.some(token => token.kind === 'number' && token.text === '0xFFUL'))
  assert.ok(moreNumbers.some(token => token.kind === 'number' && token.text === '0b1010'))
  assert.equal(engine.balanced(JAVA), true)
})

test('lexer reports exact positions for unterminated constructs', () => {
  const unterminatedString = parse(engine.lex_error('val x = "oops\nval y = 1', 'kotlin'))
  assert.equal(unterminatedString.ok, false)
  assert.equal(unterminatedString.line, 1)
  assert.equal(unterminatedString.col, 9)
  assert.equal(unterminatedString.message, 'unterminated string')

  const nestedComment = parse(engine.lex_error('/* outer /* inner */', 'kotlin'))
  assert.equal(nestedComment.ok, false)
  assert.equal(nestedComment.line, 1)
  assert.equal(nestedComment.col, 1)
  assert.equal(nestedComment.message, 'unterminated block comment')

  const raw = parse(engine.lex_error('val raw = """never closed', 'kotlin'))
  assert.equal(raw.ok, false)
  assert.equal(raw.col, 11)
  assert.equal(raw.message, 'unterminated raw string')

  const char = parse(engine.lex_error("val c = 'x", 'java'))
  assert.equal(char.ok, false)
  assert.equal(char.col, 9)
  assert.equal(char.message, 'unterminated char literal')
  assert.equal(engine.lex_error('/* plain */', 'java'), '{"ok":true}')
})

test('delimiter checker ignores strings comments and reports exact mismatch spans', () => {
  assert.equal(engine.balanced('fun f() { val s = "}"; /* { ( */ if (true) { g() } }'), true)
  assert.equal(engine.balanced('fun f() { [1, 2] }'), true)
  assert.equal(engine.balanced('val raw = """{ [ ("""'), true)
  assert.equal(engine.balanced('fun f() { /* outer /* inner */ }'), false)
  assert.equal(engine.balanced('fun f() { /* outer /* inner */ */ }'), true)
  assert.deepEqual(parse(engine.balance_check('fun f() { [1] }')), { ok: true })
  assert.equal(engine.check_balanced('fun f() { [1] }'), '{"ok":true}')
  assert.equal(engine.is_balanced('fun f() { [1] }'), true)
  assert.equal(engine.is_balanced('fun f() { [1) }'), false)

  const mismatchSource = 'fun f() {\n    val x = (1 + 2]\n}'
  const mismatch = parse(engine.balance_check(mismatchSource))
  assert.deepEqual(mismatch, {
    ok: false,
    reason: 'mismatch',
    line: 2,
    col: 19,
    expected: ')',
    found: ']',
    openLine: 2,
    openCol: 13,
  })
  assert.equal(engine.balance_line(mismatchSource), 2)
  assert.equal(engine.balance_col(mismatchSource), 19)
  assert.equal(engine.balance_line('()'), 0)
  assert.equal(engine.balance_col('()'), 0)

  assert.deepEqual(parse(engine.balance_check('fun f() { } }')), {
    ok: false,
    reason: 'unexpected_close',
    line: 1,
    col: 13,
    expected: '',
    found: '}',
  })
  assert.deepEqual(parse(engine.balance_check('fun f() {\n  val x = (1\n')), {
    ok: false,
    reason: 'unclosed',
    line: 2,
    col: 11,
    expected: ')',
    found: 'EOF',
  })
  const javaNested = parse(engine.balance_check_lang('fun f() { /* /* */ }', 'java'))
  assert.deepEqual(javaNested, { ok: true })
  const kotlinNested = parse(engine.balance_check_lang('fun f() { /* /* */ }', 'kotlin'))
  assert.equal(kotlinNested.reason, 'unterminated_comment')
})

test('outline emits compact JSON for Kotlin declarations composables activities and extensions', () => {
  const raw = engine.outline(KOTLIN)
  assert.ok(!raw.includes('\n'))
  assert.equal(engine.outline_lang(KOTLIN, 'kotlin'), raw)
  const outline = parse(raw)
  assert.equal(outline.package, 'com.example.app')
  assert.deepEqual(outline.imports, [
    'android.os.Bundle',
    'androidx.compose.runtime.Composable',
  ])
  const byName = name => outline.symbols.find(symbol => symbol.name === name)
  const greeting = byName('Greeting')
  assert.deepEqual(greeting, {
    kind: 'fun',
    name: 'Greeting',
    line: 7,
    col: 1,
    activity: false,
    composable: true,
    annotations: ['Composable'],
  })
  const activity = byName('MainActivity')
  assert.equal(activity.kind, 'class')
  assert.equal(activity.super, 'AppCompatActivity')
  assert.equal(activity.activity, true)
  assert.equal(activity.composable, false)
  assert.deepEqual(activity.annotations, ['Suppress'])
  assert.equal(activity.line, 17)
  assert.equal(activity.col, 1)
  assert.deepEqual(byName('Companion'), {
    kind: 'object',
    name: 'Companion',
    line: 22,
    col: 15,
    activity: false,
    composable: false,
    annotations: [],
  })
  assert.equal(byName('Repo').kind, 'interface')
  assert.equal(byName('Registry').kind, 'object')
  assert.equal(byName('load').kind, 'fun')
  assert.equal(byName('trimAll').kind, 'fun')
  assert.equal(byName('trimAll').receiver, 'String')
  assert.ok(outline.symbols.some(symbol => symbol.name === 'create' && symbol.kind === 'fun'))
  assert.ok(outline.symbols.some(symbol => symbol.name === 'onCreate' && symbol.kind === 'fun'))

  const annotated = parse(engine.outline(
    'package p\n@Composable\n@Preview(showBackground = true, name = "card")\nfun Card() {}\n',
  ))
  assert.deepEqual(annotated.symbols[0].annotations, ['Composable', 'Preview'])
  assert.equal(annotated.symbols[0].composable, true)

  const qualified = parse(engine.outline(
    'package p\nclass Screen : android.app.Activity() {\n  fun show() {}\n}\n',
  ))
  assert.equal(qualified.symbols[0].super, 'android.app.Activity')
  assert.equal(qualified.symbols[0].activity, true)
})

test('outline extracts Java packages imports Activity subclasses and interfaces', () => {
  const raw = engine.outline_java(JAVA)
  assert.ok(!raw.includes('\n'))
  assert.equal(engine.outline_lang(JAVA, 'java'), raw)
  const outline = parse(raw)
  assert.equal(outline.package, 'com.example.app')
  assert.deepEqual(outline.imports, [
    'android.app.Activity',
    'android.os.Bundle',
    'static java.lang.Math.max',
  ])
  const byName = name => outline.symbols.find(symbol => symbol.name === name)
  const activity = byName('MainActivity')
  assert.equal(activity.kind, 'class')
  assert.equal(activity.super, 'Activity')
  assert.equal(activity.activity, true)
  assert.equal(activity.line, 7)
  assert.equal(activity.col, 8)
  assert.equal(byName('Listener').kind, 'interface')
  assert.equal(byName('Marker').kind, 'interface')
  assert.equal(byName('MainActivity.class'), undefined)

  const generic = parse(engine.outline_java(
    'package p;\nclass Outer<T> extends BaseActivity<T> implements Runnable {\n  public static class Inner {}\n}\n',
  ))
  assert.equal(generic.symbols.find(symbol => symbol.name === 'Outer').super, 'BaseActivity')
  assert.equal(generic.symbols.find(symbol => symbol.name === 'Outer').activity, true)
  assert.equal(generic.symbols.find(symbol => symbol.name === 'Inner').kind, 'class')
})

test('Android XML validator checks layouts and manifests and extracts unique @+id references', () => {
  assert.equal(engine.xml_valid(LAYOUT), true)
  assert.deepEqual(parse(engine.xml_check(LAYOUT)), {
    ok: true,
    root: 'LinearLayout',
    elements: 4,
  })
  assert.equal(engine.xml_ids(LAYOUT), '["title","action_button"]')
  assert.equal(engine.xml_validate(LAYOUT), engine.xml_check(LAYOUT))
  assert.equal(engine.xml_references(LAYOUT), engine.xml_ids(LAYOUT))
  assert.ok(!engine.xml_check(LAYOUT).includes('\n'))

  assert.equal(engine.xml_valid(MANIFEST), true)
  assert.deepEqual(parse(engine.xml_check(MANIFEST)), {
    ok: true,
    root: 'manifest',
    elements: 6,
  })
  assert.equal(engine.xml_valid('<LinearLayout><![CDATA[<not a tag>]]><TextView /></LinearLayout>'), true)
  assert.equal(engine.xml_valid('<FrameLayout xmlns:android="http://schemas.android.com/apk/res/android" />'), true)
  assert.equal(engine.xml_ids('<a android:id="@+id/one"/><b android:id="@+id/two"/><c android:id="@+id/one"/>'), '["one","two"]')
  assert.equal(engine.xml_ids('<a><!-- @+id/ignored --><b android:id="@+id/real"/></a>'), '["real"]')
  assert.equal(engine.xml_ids('<a android:id="@id/not_definition" android:next="@+id/after"/>'), '["after"]')
})

test('Android XML validator returns exact line and column for malformed documents', () => {
  const mismatch = parse(engine.xml_check('<LinearLayout>\n  <TextView>\n  </LinearLayout>'))
  assert.deepEqual(mismatch, {
    ok: false,
    reason: 'mismatched_tag',
    line: 3,
    col: 3,
    expected: 'TextView',
    found: 'LinearLayout',
    openLine: 2,
    openCol: 3,
  })
  assert.equal(engine.xml_valid('<LinearLayout>\n  <TextView>\n  </LinearLayout>'), false)

  const unclosed = parse(engine.xml_check('<a>\n <b>\n'))
  assert.equal(unclosed.reason, 'unclosed_tag')
  assert.equal(unclosed.line, 2)
  assert.equal(unclosed.col, 2)
  assert.equal(unclosed.expected, 'b')
  assert.equal(unclosed.found, 'EOF')
  assert.equal(unclosed.openLine, 2)
  assert.equal(unclosed.openCol, 2)

  const mismatched = parse(engine.xml_check('<a></b>'))
  assert.equal(mismatched.reason, 'mismatched_tag')
  assert.equal(mismatched.expected, 'a')
  assert.equal(mismatched.found, 'b')
  assert.equal(mismatched.line, 1)
  assert.equal(mismatched.col, 4)

  const unexpected = parse(engine.xml_check('<a></a></b>'))
  assert.equal(unexpected.reason, 'unexpected_close_tag')
  assert.equal(unexpected.line, 1)
  assert.equal(unexpected.col, 8)
  assert.equal(unexpected.expected, '')
  assert.equal(unexpected.found, 'b')

  const unquoted = parse(engine.xml_check('<a width=10/>'))
  assert.equal(unquoted.reason, 'unquoted_attribute')
  assert.equal(unquoted.line, 1)
  assert.equal(unquoted.col, 10)
  assert.equal(unquoted.expected, '" or \'')
  assert.equal(unquoted.found, '1')

  const entity = parse(engine.xml_check('<a>&unknown;</a>'))
  assert.equal(entity.reason, 'bad_entity')
  assert.equal(entity.line, 1)
  assert.equal(entity.col, 4)

  const duplicate = parse(engine.xml_check('<a id="x" id="y"/>'))
  assert.equal(duplicate.reason, 'duplicate_attribute')
  assert.equal(duplicate.line, 1)
  assert.equal(duplicate.col, 11)
  assert.equal(duplicate.found, 'id')

  const multiple = parse(engine.xml_check('<a/><b/>'))
  assert.equal(multiple.reason, 'multiple_roots')
  assert.equal(multiple.line, 1)
  assert.equal(multiple.col, 5)

  assert.equal(parse(engine.xml_check('   ')).reason, 'no_root')
  const comment = parse(engine.xml_check('<a><!-- never closed'))
  assert.equal(comment.reason, 'unclosed_comment')
  assert.equal(comment.line, 1)
  assert.equal(comment.col, 4)
  const badValue = parse(engine.xml_check('<a x="<"></a>'))
  assert.equal(badValue.reason, 'bad_attribute_value')
  assert.equal(badValue.line, 1)
  assert.equal(badValue.col, 7)
  assert.equal(badValue.found, '<')
})
