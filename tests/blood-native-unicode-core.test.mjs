import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeUnicodeCore from '../runtime/wasm/unicode-core.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const wasmModuleFile = resolve(root, 'runtime/wasm/unicode-core.mjs')
const sourceFile = resolve(root, 'blood/unicode-core/src/lib.blood')
const abiFile = resolve(root, 'blood/unicode-core/abi.json')

const u = makeUnicodeCore({})
const CI = 1
const DIACRITIC = 2
const NUMERIC = 4
const GLOBAL = 8

test('unicode-core is a zero-import, zero-unsafe pure Blood Wasm package', () => {
  assert.ok(existsSync(wasmModuleFile), 'run node scripts/compile-blood.mjs unicode-core first')
  const source = readFileSync(sourceFile, 'utf8')
  const abi = JSON.parse(readFileSync(abiFile, 'utf8'))
  assert.equal(abi.name, 'unicode-core')
  assert.equal(abi.imports.length, 0)
  assert.equal(abi.ws.kind, 'bytes')
  assert.ok(abi.ws.count >= 1048576)
  assert.ok(!/std\.Unsafe|\bextern\b/.test(source), 'unicode-core must stay zero-unsafe with no externs')
  const generated = readFileSync(wasmModuleFile, 'utf8')
  assert.match(generated, /"imports":\[\]/)
  assert.equal(u.blood, true)
  assert.ok(abi.exports.length >= 35)
  for (const name of ['to_upper', 'to_lower', 'case_fold', 'compare_str', 'regex_match', 'regex_find', 'regex_replace', 'glob_match']) {
    assert.equal(typeof u[name], 'function', `missing export ${name}`)
  }
})

test('UTF-8 and UTF-16LE/BE transcoding handles surrogate pairs and supplementary planes', () => {
  const samples = [
    '',
    'hello',
    'A😀B',
    '𝄞 music',
    '𐐷',
    '中文汉字',
    'café naïve',
    '👨‍👩‍👧‍👦 family',
    'a\u0301b',
    '𠀀𠀁',
  ]
  for (const sample of samples) {
    assert.equal(u.utf16_units(sample), sample.length, `utf16 units ${JSON.stringify(sample)}`)
    assert.equal(u.utf8_codepoints(sample), [...sample].length, `codepoints ${JSON.stringify(sample)}`)
    for (let i = 0; i < sample.length; i++) {
      assert.equal(u.utf16_unit_at(sample, i), sample.charCodeAt(i), `unit ${i} of ${JSON.stringify(sample)}`)
    }
    assert.equal(u.utf16_unit_at(sample, sample.length), 0xFFFFFFFF)

    const leLen = u.encode_utf16le(sample)
    const le = Buffer.from(u.bytes.slice(0, leLen))
    assert.deepEqual(le, Buffer.from(sample, 'utf16le'), `UTF-16LE bytes ${JSON.stringify(sample)}`)
    assert.equal(leLen, sample.length * 2)
    assert.equal(u.decode_utf16le(le), sample, `UTF-16LE roundtrip ${JSON.stringify(sample)}`)
    assert.equal(u.decode_utf16(le, false), sample)

    const expectedBe = Buffer.alloc(sample.length * 2)
    for (let i = 0; i < sample.length; i++) {
      expectedBe.writeUInt16BE(sample.charCodeAt(i), i * 2)
    }
    const beLen = u.encode_utf16be(sample)
    const be = Buffer.from(u.bytes.slice(0, beLen))
    assert.deepEqual(be, expectedBe, `UTF-16BE bytes ${JSON.stringify(sample)}`)
    assert.equal(beLen, sample.length * 2)
    assert.equal(u.decode_utf16be(be), sample, `UTF-16BE roundtrip ${JSON.stringify(sample)}`)
    assert.equal(u.decode_utf16(be, true), sample)
  }

  // Exact byte <-> UTF-16 index mapping at scalar boundaries.
  const mixed = 'a😀é中𝄞z'
  let byteOffset = 0
  let unitOffset = 0
  for (const ch of mixed) {
    assert.equal(u.utf16_index_from_byte(mixed, byteOffset), unitOffset)
    assert.equal(u.utf8_index_from_utf16(mixed, unitOffset), byteOffset)
    byteOffset += Buffer.byteLength(ch, 'utf8')
    unitOffset += ch.length
  }
  assert.equal(u.utf16_index_from_byte(mixed, Buffer.byteLength(mixed, 'utf8')), mixed.length)
  assert.equal(u.utf8_index_from_utf16(mixed, mixed.length), Buffer.byteLength(mixed, 'utf8'))
  // Offsets landing inside a surrogate pair clamp to the scalar start.
  assert.equal(u.utf8_index_from_utf16(mixed, 2), 1)
  assert.equal(u.utf16_index_from_byte(mixed, 3), 1)

  // Slice by UTF-16 code units, including halves of surrogate pairs.
  assert.equal(u.utf16_slice('A😀B', 0, 1), 'A')
  assert.equal(u.utf16_slice('A😀B', 1, 3), '😀')
  assert.equal(u.utf16_slice('A😀B', 3, 4), 'B')
  assert.equal(u.utf16_slice('A😀B', 0, 2), 'A\uFFFD')
  assert.equal(u.utf16_slice('A😀B', 2, 3), '\uFFFD')
  assert.equal(u.utf16_slice('A😀B', 3, 1), '')

  // Unpaired surrogates and odd trailing bytes decode to U+FFFD and are ignored.
  const highOnly = Buffer.from([0x00, 0xD8])
  const lowOnly = Buffer.from([0x00, 0xDC])
  const pair = Buffer.from([0x3D, 0xD8, 0x00, 0xDE])
  const reversed = Buffer.from([0x00, 0xDC, 0x3D, 0xD8])
  assert.equal(u.decode_utf16le(highOnly), '\uFFFD')
  assert.equal(u.decode_utf16le(lowOnly), '\uFFFD')
  assert.equal(u.decode_utf16le(pair), '😀')
  assert.equal(u.decode_utf16le(reversed), '\uFFFD\uFFFD')
  assert.equal(u.decode_utf16le(Buffer.from([0x41, 0x00, 0x42])), 'A')
  assert.equal(u.decode_utf16be(Buffer.from([0xD8, 0x3D, 0xDE, 0x00])), '😀')
})

test('Unicode case conversion and folding cover Latin, Greek, Cyrillic and expansions', () => {
  assert.equal(u.to_upper('Abc xyz 123'), 'ABC XYZ 123')
  assert.equal(u.to_lower('AbC XYZ 123'), 'abc xyz 123')
  assert.equal(u.to_upper('ÀÉÎÕÜ çñ'), 'ÀÉÎÕÜ ÇÑ')
  assert.equal(u.to_lower('ÀÉÎÕÜ ÇÑ'), 'àéîõü çñ')
  assert.equal(u.to_upper('āēīōū'), 'ĀĒĪŌŪ')
  assert.equal(u.to_lower('ĀĒĪŌŪ'), 'āēīōū')
  assert.equal(u.to_upper('straße'), 'STRASSE')
  assert.equal(u.to_lower('ẞ'), 'ß')
  assert.equal(u.to_lower('İ'), 'i\u0307')
  assert.equal(u.to_upper('ﬁ'), 'FI')
  assert.equal(u.to_upper('αβγς'), 'ΑΒΓΣ')
  assert.equal(u.to_lower('ΑΒΓΣ'), 'αβγσ')
  assert.equal(u.to_upper('Привет ёж'), 'ПРИВЕТ ЁЖ')
  assert.equal(u.to_lower('ПРИВЕТ ЁЖ'), 'привет ёж')
  assert.equal(u.to_upper('arмения'), 'ARМЕНИЯ')

  assert.equal(u.case_fold('Straße'), 'strasse')
  assert.equal(u.case_fold('Σς'), 'σσ')
  assert.equal(u.case_fold('İ'), 'i\u0307')
  assert.equal(u.case_fold('Привет'), 'привет')
  assert.equal(u.case_fold('A\u0301B'), 'a\u0301b')
})

test('Unicode properties and block names cover the required scripts', () => {
  for (const cp of [0x41, 0x7A, 0xE9, 0x100, 0x3A9, 0x416, 0x639, 0x5D0, 0x4E2D, 0x3042, 0x30A2, 0xAC00, 0x20000]) {
    assert.equal(u.is_letter(cp), true, `letter U+${cp.toString(16)}`)
  }
  for (const cp of [0x30, 0x20, 0x21, 0x1F600, 0x2603]) {
    assert.equal(u.is_letter(cp), false, `not letter U+${cp.toString(16)}`)
  }
  for (const cp of [0x30, 0x39, 0x660, 0x6F0, 0x966, 0xFF10]) {
    assert.equal(u.is_digit(cp), true, `digit U+${cp.toString(16)}`)
  }
  assert.equal(u.is_digit(0x41), false)
  assert.equal(u.is_digit(0x661), true)

  for (const cp of [0x9, 0xA, 0xD, 0x20, 0x85, 0xA0, 0x1680, 0x2003, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000]) {
    assert.equal(u.is_whitespace(cp), true, `whitespace U+${cp.toString(16)}`)
  }
  for (const cp of [0x41, 0x200B, 0x200C, 0x1F600]) {
    assert.equal(u.is_whitespace(cp), false, `not whitespace U+${cp.toString(16)}`)
  }
  for (const cp of [0x300, 0x301, 0x36F, 0x5B0, 0x64B, 0xFE0F, 0x20D0]) {
    assert.equal(u.is_combining(cp), true, `combining U+${cp.toString(16)}`)
  }
  assert.equal(u.is_combining(0x41), false)
  assert.equal(u.is_combining(0xE9), false)

  assert.equal(u.is_uppercase(0x41), true)
  assert.equal(u.is_lowercase(0x61), true)
  assert.equal(u.is_uppercase(0x3A9), true)
  assert.equal(u.is_lowercase(0x3C9), true)
  assert.equal(u.is_uppercase(0x416), true)
  assert.equal(u.is_lowercase(0x436), true)
  assert.equal(u.is_alphanumeric(0x4E2D), true)
  assert.equal(u.is_punctuation(0x21), true)
  assert.equal(u.is_punctuation(0x41), false)

  assert.equal(u.unicode_block(0x41), 'ASCII')
  assert.equal(u.unicode_block(0xE9), 'Latin-1 Supplement')
  assert.equal(u.unicode_block(0x101), 'Latin Extended-A')
  assert.equal(u.unicode_block(0x180), 'Latin Extended-B')
  assert.equal(u.unicode_block(0x301), 'Combining Diacritical Marks')
  assert.equal(u.unicode_block(0x3A9), 'Greek')
  assert.equal(u.unicode_block(0x416), 'Cyrillic')
  assert.equal(u.unicode_block(0x639), 'Arabic')
  assert.equal(u.unicode_block(0x5D0), 'Hebrew')
  assert.equal(u.unicode_block(0x3042), 'Hiragana')
  assert.equal(u.unicode_block(0x30A2), 'Katakana')
  assert.equal(u.unicode_block(0x4E2D), 'CJK Unified Ideographs')
  assert.equal(u.unicode_block(0x20000), 'CJK Unified Ideographs Extension B')
  assert.equal(u.unicode_block(0xAC00), 'Hangul Syllables')
  assert.equal(u.unicode_block(0x2603), 'Emoji')
  assert.equal(u.unicode_block(0x1F600), 'Emoji')
  assert.equal(u.unicode_block(0x1F680), 'Emoji')
  assert.equal(u.unicode_block(0x10FFFF), 'Unknown')
})

test('compare_str supports case-insensitive, diacritic-insensitive and numeric-aware collation', () => {
  assert.equal(u.compare_str('Hello', 'hello', 0), -1)
  assert.equal(u.compare_str('Hello', 'hello', CI), 0)
  assert.equal(u.compare_str('apple', 'Banana', CI), -1)
  assert.equal(u.compare_str('banana', 'Apple', CI), 1)
  assert.equal(u.compare_str('same', 'same', 0), 0)

  assert.equal(u.compare_str('café', 'cafe', DIACRITIC), 0)
  assert.equal(u.compare_str('e\u0301', 'é', DIACRITIC), 0)
  assert.equal(u.compare_str('naïve', 'naive', DIACRITIC), 0)
  assert.equal(u.compare_str('ÀÉÎÕÜ', 'AEIOU', DIACRITIC), 0)
  assert.equal(u.compare_str('ά', 'α', DIACRITIC), 0)
  assert.equal(u.compare_str('ё', 'е', DIACRITIC), 0)
  assert.equal(u.compare_str('À', 'a', CI | DIACRITIC), 0)
  assert.equal(u.compare_str('é', 'É', CI), 0)
  assert.notEqual(u.compare_str('é', 'e', CI), 0)
  assert.notEqual(u.compare_str('A', 'a', DIACRITIC), 0)
  assert.equal(u.compare_str('Crème', 'creme', CI | DIACRITIC), 0)
  assert.equal(u.strip_diacritics('Crème brûlée'), 'Creme brulee')
  assert.equal(u.strip_diacritics('e\u0301a\u0300'), 'ea')
  assert.equal(u.strip_diacritics('Άέ'), 'Αε')
  assert.equal(u.strip_diacritics('ёж'), 'еж')

  assert.equal(u.compare_str('file2', 'file10', NUMERIC), -1)
  assert.equal(u.compare_str('file10', 'file2', NUMERIC), 1)
  assert.equal(u.compare_str('file2', 'file2', NUMERIC), 0)
  assert.equal(u.compare_str('a9', 'a10', NUMERIC), -1)
  assert.equal(u.compare_str('item 20', 'item 3', NUMERIC), 1)
  assert.equal(u.compare_str('v1.2.10', 'v1.2.2', NUMERIC), 1)
  assert.equal(u.compare_str('a02', 'a2', NUMERIC), 0)
  assert.equal(u.compare_str('Résumé 2', 'resume 10', CI | DIACRITIC | NUMERIC), -1)
  assert.equal(u.compare_str('RÉSUMÉ 10', 'resume 2', CI | DIACRITIC | NUMERIC), 1)
  assert.equal(u.compare_str('chapter 9', 'chapter 10', NUMERIC), -1)
  assert.equal(u.compare_str('10', '2', NUMERIC), 1)
  assert.equal(u.compare_str('10', '2', 0), -1)
})

test('glob matching handles wildcards, classes, escapes, flags and pathnames', () => {
  assert.equal(u.glob_match('*.js', 'index.js'), true)
  assert.equal(u.glob_match('*.js', 'index.ts'), false)
  assert.equal(u.glob_match('file?.txt', 'file1.txt'), true)
  assert.equal(u.glob_match('file?.txt', 'file10.txt'), false)
  assert.equal(u.glob_match('file?.txt', 'file😀.txt'), true)
  assert.equal(u.glob_match('[a-c]*', 'apple'), true)
  assert.equal(u.glob_match('[a-c]*', 'dog'), false)
  assert.equal(u.glob_match('[!a-c]*', 'dog'), true)
  assert.equal(u.glob_match('[!a-c]*', 'apple'), false)
  assert.equal(u.glob_match('[0-9][a-z]', '3z'), true)
  assert.equal(u.glob_match('[0-9][a-z]', '3Z'), false)
  assert.equal(u.glob_match('a\\*b', 'a*b'), true)
  assert.equal(u.glob_match('a\\*b', 'axb'), false)
  assert.equal(u.glob_match('a\\?b', 'a?b'), true)
  assert.equal(u.glob_match('a\\?b', 'aXb'), false)
  assert.equal(u.glob_match('*a*b*', 'xxaxxb'), true)
  assert.equal(u.glob_match('', ''), true)
  assert.equal(u.glob_match('*', ''), true)
  assert.equal(u.glob_match('?', ''), false)

  assert.equal(u.glob_match_flags('*.TXT', 'notes.txt', 1), true)
  assert.equal(u.glob_match_flags('[A-C]*', 'beta', 1), true)
  assert.equal(u.glob_match_flags('*', 'a/b', 2), false)
  assert.equal(u.glob_match_flags('**', 'a/b', 2), true)
  assert.equal(u.glob_match_flags('src/*/test.js', 'src/lib/test.js', 2), true)
  assert.equal(u.glob_match_flags('src/*/test.js', 'src/lib/deep/test.js', 2), false)
  assert.equal(u.glob_match_flags('src/**/test.js', 'src/lib/deep/test.js', 2), true)
})

test('regex_match, regex_search and regex_find support the full syntax core', () => {
  assert.equal(u.regex_match('a(b+)c', 'abbbc'), true)
  assert.equal(u.regex_match('a(b+)c', 'abbbcd'), false)
  assert.equal(u.regex_search('b+', 'aaabbbccc'), true)
  assert.equal(u.regex_search('z+', 'aaabbbccc'), false)
  assert.equal(u.regex_find('b+', 'aaabbbccc'), 'bbb')
  assert.equal(u.regex_find('z+', 'aaabbbccc'), '')
  assert.equal(u.regex_find('cat|dog', 'a dog and a cat'), 'dog')
  assert.equal(u.regex_find('^[a-z]+', '123abc'), '')
  assert.equal(u.regex_find('^[a-z]+', 'abc123'), 'abc')
  assert.equal(u.regex_find('[0-9]{2,4}', 'x12345y'), '1234')
  assert.equal(u.regex_find('[^a-z]+', 'abc123def'), '123')
  assert.equal(u.regex_find('[a-z0-9_]+', '!!abc_123!!'), 'abc_123')
  assert.equal(u.regex_find('a{2,}', 'xaaaaay'), 'aaaaa')
  assert.equal(u.regex_match('a{3}', 'aaa'), true)
  assert.equal(u.regex_match('a{3}', 'aa'), false)
  assert.equal(u.regex_match('ab{2,3}c', 'abbc'), true)
  assert.equal(u.regex_match('ab{2,3}c', 'abbbc'), true)
  assert.equal(u.regex_match('ab{2,3}c', 'abc'), false)
  assert.equal(u.regex_match('ab{2,3}c', 'abbbbc'), false)
  assert.equal(u.regex_find('a+?', 'aaa'), 'a')
  assert.equal(u.regex_find('<.*?>', '<a><b>'), '<a>')
  assert.equal(u.regex_find('<.*>', '<a><b>'), '<a><b>')
  assert.equal(u.regex_match('\\d+', '12345'), true)
  assert.equal(u.regex_match('\\d+', '12a45'), false)
  assert.equal(u.regex_match('\\w+', 'hello_1'), true)
  assert.equal(u.regex_match('\\s+', ' \t\n'), true)
  assert.equal(u.regex_match('\\D+', 'abc'), true)
  assert.equal(u.regex_match('\\W+', '!!'), true)
  assert.equal(u.regex_match('\\S+', 'abc'), true)
  assert.equal(u.regex_match('a\\.b', 'a.b'), true)
  assert.equal(u.regex_match('a\\.b', 'axb'), false)
  assert.equal(u.regex_find('a\\+b', 'xxa+bxx'), 'a+b')
  assert.equal(u.regex_find('中.', 'abc中😀def'), '中😀')
  assert.equal(u.regex_match('😀+', '😀😀'), true)
  assert.equal(u.regex_find('[😀🚀]+', 'x😀🚀😀y'), '😀🚀😀')
  assert.equal(u.regex_find('\\bcat\\b', 'scatter cat!'), 'cat')
  assert.equal(u.regex_match('(', 'anything'), false)
  assert.equal(u.regex_match('abc', 'abc'), true)
  assert.equal(u.regex_match('x', 'y'), false)
  assert.equal(u.regex_match('abc', 'abc'), true)
})

test('regex flags support case-insensitive, multiline and dotall matching', () => {
  assert.equal(u.regex_match_flags('hello', 'HeLLo', CI), true)
  assert.equal(u.regex_match('hello', 'HeLLo'), false)
  assert.equal(u.regex_find_flags('caf.', 'xxCAFÉyy', CI), 'CAFÉ')
  assert.equal(u.regex_find_flags('^bar$', 'foo\nbar\nbaz', 2), 'bar')
  assert.equal(u.regex_search_flags('^bar$', 'foo\nbar\nbaz', 0), false)
  assert.equal(u.regex_find_flags('^bar$', 'foo\nbar\nbaz', 2), 'bar')
  assert.equal(u.regex_match('a.b', 'a\nb'), false)
  assert.equal(u.regex_match_flags('a.b', 'a\nb', 4), true)
  assert.equal(u.regex_find_flags('a.b', 'xa\nb', 4), 'a\nb')
})

test('regex capture groups track alternation, optional groups and nested groups', () => {
  assert.equal(u.regex_capture('a(b+)(c?)', 'xxabbbcyy', 0), 'abbbc')
  assert.equal(u.regex_capture('a(b+)(c?)', 'xxabbbcyy', 1), 'bbb')
  assert.equal(u.regex_capture('a(b+)(c?)', 'xxabbbcyy', 2), 'c')
  assert.equal(u.regex_capture('(a|ab)c', 'xxabc', 1), 'ab')
  assert.equal(u.regex_capture('(foo|bar)+', 'xxfoobarfoo yy', 0), 'foobarfoo')
  assert.equal(u.regex_capture('(foo|bar)+', 'xxfoobarfoo yy', 1), 'foo')
  assert.equal(u.regex_capture('(\\d+)-(\\w+)', 'id=123-abc45', 0), '123-abc45')
  assert.equal(u.regex_capture('(\\d+)-(\\w+)', 'id=123-abc45', 1), '123')
  assert.equal(u.regex_capture('(\\d+)-(\\w+)', 'id=123-abc45', 2), 'abc45')
  assert.equal(u.regex_capture('(\\d+)-(\\w+)', 'id=123-abc45', 3), '')
  assert.equal(u.regex_capture('((ab)(c))', 'xxabcyy', 0), 'abc')
  assert.equal(u.regex_capture('((ab)(c))', 'xxabcyy', 1), 'abc')
  assert.equal(u.regex_capture('((ab)(c))', 'xxabcyy', 2), 'ab')
  assert.equal(u.regex_capture('((ab)(c))', 'xxabcyy', 3), 'c')
  assert.equal(u.regex_capture('(?:ab)+(cd)', 'abababcd', 1), 'cd')
  assert.equal(u.regex_capture_flags('(hello) (world)', 'say HELLO WORLD', 2, CI), 'WORLD')
  assert.equal(u.regex_capture('(a)|(b)', 'xxbyy', 1), '')
  assert.equal(u.regex_capture('(a)|(b)', 'xxbyy', 2), 'b')
})

test('regex_replace and regex_count support replacement templates and global matching', () => {
  assert.equal(u.regex_replace('(\\d+)', 'a1 b22 c333', '<$1>'), 'a<1> b<22> c<333>')
  assert.equal(u.regex_replace_first('\\d+', 'a1 b22 c333', 'X'), 'aX b22 c333')
  assert.equal(u.regex_replace_flags('\\d+', 'a1 b22', 'X', GLOBAL), 'aX bX')
  assert.equal(u.regex_replace_flags('\\d+', 'a1 b22', 'X', 0), 'aX b22')
  assert.equal(u.regex_replace('world', 'hello world', '$0!'), 'hello world!')
  assert.equal(u.regex_replace('world', 'hello world', '$&!'), 'hello world!')
  assert.equal(u.regex_replace('(.)(.)', 'ab', '$2$1'), 'ba')
  assert.equal(u.regex_replace('x', 'axb', '$$'), 'a$b')
  assert.equal(u.regex_replace('x', 'axb', '\\n'), 'a\nb')
  assert.equal(u.regex_replace('(a)|(b)', 'b', '[$1$2]'), '[b]')
  assert.equal(u.regex_replace('', 'ab', '-'), '-a-b-')
  assert.equal(u.regex_replace_first('', 'ab', '-'), '-ab')
  assert.equal(u.regex_replace('a*', 'baaac', 'X'), 'XbXXcX')
  assert.equal(u.regex_replace_flags('hello', 'Hello HELLO', 'hi', CI | GLOBAL), 'hi hi')
  assert.equal(u.regex_replace('中', '我爱中文', '❤️'), '我爱❤️文')

  assert.equal(u.regex_count('\\d+', 'a1 b22 c333'), 3)
  assert.equal(u.regex_count('', 'ab'), 3)
  assert.equal(u.regex_count('a*', 'baaac'), 4)
  assert.equal(u.regex_count_flags('x', 'XxX', CI), 3)
  assert.equal(u.regex_count('z+', 'abc'), 0)
})
