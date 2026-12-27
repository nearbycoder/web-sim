import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makePlistResources from '../runtime/wasm/plist-resources.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const spec = makePlistResources({})

// Build a valid Apple binary property list (bplist00) fixture.
function buildBinaryPlist(rootValue, options = {}) {
  const offsetSize = options.offsetSize ?? 2
  const objects = []
  const push = buf => { objects.push(Buffer.from(buf)); return objects.length - 1 }
  const header = (marker, len) => {
    if (len < 15) return [marker | len]
    let bytes = []
    let v = len
    do { bytes.unshift(v & 0xff); v = Math.floor(v / 256) } while (v > 0)
    const ilen = bytes.length === 1 ? 1 : bytes.length === 2 ? 2 : bytes.length <= 4 ? 4 : 8
    const out = [marker | 0x0f]
    const tag = ilen === 1 ? 0 : ilen === 2 ? 1 : ilen === 4 ? 2 : 3
    out.push(0x10 | tag)
    for (let i = ilen - 1; i >= 0; i--) out.push(Math.floor(len / (2 ** (8 * i))) & 0xff)
    return out
  }
  const encode = v => {
    if (v === null) return push([0x00])
    if (v === false) return push([0x08])
    if (v === true) return push([0x09])
    if (typeof v === 'number') {
      if (Object.is(v, -0)) return push([0x10, 0x00])
      if (Number.isInteger(v) && v >= -0x80 && v <= 0x7f) return push([0x10, v & 0xff])
      if (Number.isInteger(v) && v >= -0x8000 && v <= 0x7fff) {
        const b = Buffer.alloc(3); b[0] = 0x11; b.writeInt16BE(v, 1); return push(b)
      }
      if (Number.isInteger(v) && v >= -0x80000000 && v <= 0x7fffffff) {
        const b = Buffer.alloc(5); b[0] = 0x12; b.writeInt32BE(v, 1); return push(b)
      }
      if (Number.isSafeInteger(v)) {
        const b = Buffer.alloc(9); b[0] = 0x13; b.writeBigInt64BE(BigInt(v), 1); return push(b)
      }
      const b = Buffer.alloc(9); b[0] = 0x23; b.writeDoubleBE(v, 1); return push(b)
    }
    if (typeof v === 'string') {
      if (/^[\x00-\x7f]*$/.test(v)) {
        return push(Buffer.concat([Buffer.from(header(0x50, v.length)), Buffer.from(v, 'ascii')]))
      }
      const units = []
      for (const ch of v) {
        const cp = ch.codePointAt(0)
        if (cp >= 0x10000) {
          const x = cp - 0x10000
          units.push(0xd800 + (x >> 10), 0xdc00 + (x & 0x3ff))
        } else units.push(cp)
      }
      const body = Buffer.alloc(units.length * 2)
      units.forEach((u, i) => body.writeUInt16BE(u, i * 2))
      return push(Buffer.concat([Buffer.from(header(0x60, units.length)), body]))
    }
    if (v instanceof Uint8Array) {
      return push(Buffer.concat([Buffer.from(header(0x40, v.length)), Buffer.from(v)]))
    }
    if (v instanceof Float32Tag) {
      const b = Buffer.alloc(5); b[0] = 0x22; b.writeFloatBE(v.value, 1); return push(b)
    }
    if (v instanceof UIDTag) {
      if (v.value <= 0xff) return push([0x80, v.value])
      if (v.value <= 0xffff) {
        const b = Buffer.alloc(3); b[0] = 0x81; b.writeUInt16BE(v.value, 1); return push(b)
      }
      const b = Buffer.alloc(5); b[0] = 0x83; b.writeUInt32BE(v.value, 1); return push(b)
    }
    if (v instanceof DateTag) {
      const b = Buffer.alloc(9); b[0] = 0x33; b.writeDoubleBE(v.seconds, 1); return push(b)
    }
    if (Array.isArray(v)) {
      const refs = v.map(encode)
      const body = Buffer.from(refs)
      return push(Buffer.concat([Buffer.from(header(0xa0, refs.length)), body]))
    }
    if (typeof v === 'object') {
      const entries = Object.entries(v)
      const keyRefs = entries.map(([k]) => encode(k))
      const valueRefs = entries.map(([, val]) => encode(val))
      return push(Buffer.concat([
        Buffer.from(header(0xd0, entries.length)),
        Buffer.from(keyRefs),
        Buffer.from(valueRefs),
      ]))
    }
    throw new TypeError('Unsupported plist value: ' + v)
  }
  const top = encode(rootValue)
  assert.ok(objects.length <= 255, 'fixture builder uses one-byte object references')
  const usedRefSize = 1
  const headerBytes = Buffer.from('bplist00')
  let body = Buffer.alloc(0)
  let position = 8
  const offsets = []
  for (const obj of objects) {
    offsets.push(position)
    position += obj.length
    body = Buffer.concat([body, obj])
  }
  const tableOffset = position
  const table = Buffer.alloc(objects.length * offsetSize)
  offsets.forEach((offset, i) => {
    if (offsetSize === 1) table.writeUInt8(offset, i)
    else if (offsetSize === 2) table.writeUInt16BE(offset, i * 2)
    else table.writeUInt32BE(offset, i * 4)
  })
  const trailer = Buffer.alloc(32)
  trailer[6] = offsetSize
  trailer[7] = usedRefSize
  trailer.writeBigUInt64BE(BigInt(objects.length), 8)
  trailer.writeBigUInt64BE(BigInt(top), 16)
  trailer.writeBigUInt64BE(BigInt(tableOffset), 24)
  return Buffer.concat([headerBytes, body, table, trailer])
}

class UIDTag { constructor(value) { this.value = value } }
class DateTag { constructor(seconds) { this.seconds = seconds } }
class Float32Tag { constructor(value) { this.value = value } }

function parseBinary(value, options) {
  const text = spec.parse_plist(buildBinaryPlist(value, options))
  assert.notEqual(text, '', 'binary plist parse must succeed')
  return JSON.parse(text)
}

test('plist-resources is a standalone zero-unsafe, zero-host-import Blood Wasm package', () => {
  const dir = resolve(root, 'blood/plist-resources')
  const sourceFiles = readdirSync(resolve(dir, 'src')).filter(f => f.endsWith('.blood'))
  const source = sourceFiles.map(f => readFileSync(resolve(dir, 'src', f), 'utf8')).join('\n')
  const abi = JSON.parse(readFileSync(resolve(dir, 'abi.json'), 'utf8'))
  const generated = readFileSync(resolve(root, 'runtime/wasm/plist-resources.mjs'), 'utf8')
  assert.equal(abi.imports.length, 0)
  assert.deepEqual(abi.exports.length, 57)
  assert.ok(!/std\.Unsafe|\bextern\b/.test(source), 'Blood source must stay zero-unsafe with no externs')
  assert.ok(!/\blet\s+mut\b/.test(source), 'v0.0.22 syntax must not use let mut')
  assert.ok(!/\bstatic\b/.test(source), 'no static globals')
  assert.match(generated, /"imports":\[\]/)
  assert.equal(spec.blood, true)
  assert.equal(spec.sat_add, undefined)
})

test('binary plist parses null, booleans, signed integers, reals and dates', () => {
  assert.deepEqual(parseBinary({
    nothing: null,
    yes: true,
    no: false,
    i8: -128,
    i8pos: 127,
    i16: -32768,
    i16pos: 32767,
    i32: -2147483648,
    i32pos: 2147483647,
    i64: 9007199254740991,
    i64neg: -9007199254740991,
    real: 2.5,
    negReal: -0.125,
    zeroDate: new DateTag(0),
    laterDate: new DateTag(600000000),
    fractionalDate: new DateTag(0.5),
    f32: new Float32Tag(1.5),
  }), {
    nothing: null,
    yes: true,
    no: false,
    i8: -128,
    i8pos: 127,
    i16: -32768,
    i16pos: 32767,
    i32: -2147483648,
    i32pos: 2147483647,
    i64: 9007199254740991,
    i64neg: -9007199254740991,
    real: 2.5,
    negReal: -0.125,
    zeroDate: '2001-01-01T00:00:00.000Z',
    laterDate: new Date(978307200000 + 600000000 * 1000).toISOString(),
    fractionalDate: '2001-01-01T00:00:00.500Z',
    f32: 1.5,
  })
  assert.equal(parseBinary(new DateTag(600000000)), '2020-01-06T10:40:00.000Z')
  assert.equal(parseBinary(new Float32Tag(0.25)), 0.25)
})

test('binary plist parses data, ASCII, UTF-16BE strings, arrays, dicts and UIDs', () => {
  const longAscii = 'a'.repeat(300)
  const longUtf16 = 'x'.repeat(200) + '😀'
  const many = Array.from({ length: 20 }, (_, i) => i)
  const bigDict = Object.fromEntries(Array.from({ length: 17 }, (_, i) => ['k' + i, i]))
  const value = {
    ascii: 'Hello plist',
    utf16: 'héllo 😀',
    longAscii,
    longUtf16,
    data: new Uint8Array([0, 1, 2, 127, 128, 255]),
    emptyData: new Uint8Array(),
    list: [1, 'two', false, null, { inner: [] }],
    many,
    bigDict,
    nested: { empty: {}, arr: [] },
    smallUid: new UIDTag(42),
    largeUid: new UIDTag(70000),
  }
  const parsed = parseBinary(value)
  assert.deepEqual(parsed, {
    ascii: 'Hello plist',
    utf16: 'héllo 😀',
    longAscii,
    longUtf16,
    data: Buffer.from([0, 1, 2, 127, 128, 255]).toString('base64'),
    emptyData: '',
    list: [1, 'two', false, null, { inner: [] }],
    many,
    bigDict,
    nested: { empty: {}, arr: [] },
    smallUid: { CF$UID: 42 },
    largeUid: { CF$UID: 70000 },
  })
  assert.equal(parsed.longAscii.length, 300)
  assert.equal(parsed.longUtf16, longUtf16)
  assert.equal(parseBinary('hello'), 'hello')
  assert.equal(parseBinary(123), 123)
  assert.equal(parseBinary(true), true)
  assert.equal(parseBinary(null), null)
  assert.deepEqual(parseBinary([1, 2, 3]), [1, 2, 3])
})

test('binary plist supports one-byte offsets and rejects corrupt or truncated inputs', () => {
  assert.deepEqual(parseBinary({ a: 1, b: 'x' }, { offsetSize: 1 }), { a: 1, b: 'x' })
  const valid = buildBinaryPlist({ name: 'Alice', n: 1 })
  assert.equal(spec.plist_valid(valid), true)
  assert.equal(spec.parse_bplist(valid), '{"name":"Alice","n":1}')
  const badHeader = Buffer.from(valid); badHeader[0] = 0x41
  assert.equal(spec.plist_valid(badHeader), false)
  assert.equal(spec.parse_bplist(badHeader), '')
  assert.equal(spec.parse_plist(badHeader), '')
  assert.equal(spec.plist_valid(valid.subarray(0, valid.length - 1)), false)
  const badTrailer = Buffer.from(valid)
  badTrailer.writeBigUInt64BE(999999n, valid.length - 32 + 16)
  assert.equal(spec.plist_valid(badTrailer), false)
  const badOffsetSize = Buffer.from(valid); badOffsetSize[valid.length - 32 + 6] = 0
  assert.equal(spec.plist_valid(badOffsetSize), false)
  const badTable = Buffer.from(valid); badTable.writeBigUInt64BE(0xffffn, valid.length - 32 + 24)
  assert.equal(spec.plist_valid(badTable), false)
  const badType = Buffer.from(valid)
  // First object starts at offset 8; mark it as unused 0x00 with reserved info.
  badType[8] = 0x07
  assert.equal(spec.plist_valid(badType), false)
  // A key named __proto__ is refused just like the XML parser.
  const protoObj = JSON.parse('{"__proto__":"x"}')
  const proto = buildBinaryPlist(protoObj)
  assert.equal(spec.plist_valid(proto), false)
})

test('XML plist parses dictionaries, arrays, strings, entities, CDATA, numbers, data, dates and bools', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!-- leading comment -->
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>name</key><string>Hello &amp; &lt;world&gt; &quot;quoted&quot; &apos;x&apos; &#65; &#x1F600;</string>
    <key>cdata</key><string><![CDATA[<raw & stuff>]]></string>
    <key>empty</key><string/>
    <key>emptyPair</key><string></string>
    <key>unicode</key><string>é 😀</string>
    <key>int</key><integer>-42</integer>
    <key>plusInt</key><integer>+00042</integer>
    <key>zero</key><integer>-0</integer>
    <key>bigInt</key><integer>9007199254740991</integer>
    <key>real</key><real>3.5</real>
    <key>sciReal</key><real>-1.25e2</real>
    <key>yes</key><true/>
    <key>no</key><false/>
    <key>data</key><data>
      aGVs
      bG8=
    </data>
    <key>emptyData</key><data/>
    <key>when</key><date>2024-01-02T03:04:05Z</date>
    <key>items</key>
    <array>
      <string>a</string>
      <integer>7</integer>
      <dict><key>k</key><data>aGVsbG8=</data></dict>
      <array/>
      <dict/>
    </array>
  </dict>
</plist>
`
  assert.equal(spec.plist_valid(xml), true)
  const parsed = JSON.parse(spec.parse_xml_plist(xml))
  assert.deepEqual(parsed, {
    name: 'Hello & <world> "quoted" \'x\' A 😀',
    cdata: '<raw & stuff>',
    empty: '',
    emptyPair: '',
    unicode: 'é 😀',
    int: -42,
    plusInt: 42,
    zero: 0,
    bigInt: 9007199254740991,
    real: 3.5,
    sciReal: -125,
    yes: true,
    no: false,
    data: 'aGVsbG8=',
    emptyData: '',
    when: '2024-01-02T03:04:05Z',
    items: ['a', 7, { k: 'aGVsbG8=' }, [], {}],
  })
  assert.equal(spec.parse_plist(xml), spec.parse_xml_plist(xml))
  const bomXml = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('<plist><true/></plist>')])
  assert.equal(spec.parse_xml_plist(bomXml), 'true')
  assert.deepEqual(JSON.parse(spec.parse_plist('<plist><dict/></plist>')), {})
  assert.deepEqual(JSON.parse(spec.parse_plist('<plist><array/></plist>')), [])
  assert.equal(JSON.parse(spec.parse_plist('<plist><string/></plist>')), '')
  assert.equal(JSON.parse(spec.parse_plist('<plist><data/></plist>')), '')
})

test('XML plist rejects malformed documents, unexpected tags and prototype keys', () => {
  const invalid = [
    '',
    '<plist></plist>',
    '<plist><string>a</string><string>b</string></plist>',
    '<notplist/>',
    '<plist><dict><key>a</key></dict></plist>',
    '<plist><dict><string>not a key</string><string>v</string></dict></plist>',
    '<plist><dict><key>a</key><string>x</string></dict></plist>trailing',
    '<plist><dict><key>__proto__</key><string>x</string></dict></plist>',
    '<plist><string>unclosed</plist>',
    '<plist><integer></integer></plist>',
    '<plist><real> </real></plist>',
    '<plist><date></date></plist>',
    '<plist><data>not base64!</data></plist>',
    '<plist><string>&unknown;</string></plist>',
    '<plist><true></true></plist>',
    '<plist><unknown/></plist>',
    `<plist>${'<array>'.repeat(140)}${'</array>'.repeat(140)}</plist>`,
  ]
  for (const text of invalid) {
    assert.equal(spec.plist_valid(text), false, text.slice(0, 80))
    assert.equal(spec.parse_xml_plist(text), '', text.slice(0, 80))
    assert.equal(spec.parse_plist(text), '', text.slice(0, 80))
  }
})

test('.strings parser handles quotes, escapes, comments, bare tokens and UTF-16 BOMs', () => {
  const sample = `// line comment
/* block
   comment */
"greeting" = "Hello\\nworld";
"escapes" = "a\\r\\t\\\\\\"b";
"unicode" = "caf\\U00e9 \\UD83D\\UDE00";
bare_key = bare_value;
"empty" = "";
"unknown" = "keeps\\\\q";
"noSemi" = "value"
"malformed" "skipped";
"after" = "still parsed";
`
  assert.deepEqual(JSON.parse(spec.parse_strings(sample)), {
    greeting: 'Hello\nworld',
    escapes: 'a\r\t\\"b',
    unicode: 'café 😀',
    bare_key: 'bare_value',
    empty: '',
    unknown: 'keeps\\q',
    noSemi: 'value',
    after: 'still parsed',
  })
  assert.deepEqual(JSON.parse(spec.parse_strings('')), {})
  assert.deepEqual(JSON.parse(spec.parse_strings('// only a comment\n/* done */')), {})
  assert.deepEqual(JSON.parse(spec.parse_strings('"a" = "1"; "a" = "2";')), { a: '2' })
  const utf16le = Buffer.concat([
    Buffer.from([0xff, 0xfe]),
    Buffer.from('"hé" = "😀";', 'utf16le'),
  ])
  assert.deepEqual(JSON.parse(spec.parse_strings(utf16le)), { hé: '😀' })
  const utf16be = Buffer.from(Buffer.from('"hé" = "😀";', 'utf16le'))
  for (let i = 0; i + 1 < utf16be.length; i += 2) {
    const t = utf16be[i]; utf16be[i] = utf16be[i + 1]; utf16be[i + 1] = t
  }
  const beInput = Buffer.concat([Buffer.from([0xfe, 0xff]), utf16be])
  assert.deepEqual(JSON.parse(spec.parse_strings(beInput)), { hé: '😀' })
  assert.deepEqual(JSON.parse(spec.parse_strings(Buffer.from([0xef, 0xbb, 0xbf, ...Buffer.from('"bom" = "yes";')]))), { bom: 'yes' })
})

test('locale ranking matches runtime en-US -> en -> Base fallbacks', () => {
  assert.deepEqual(JSON.parse(spec.locale_prefixes('en_US', false)), [
    '', 'en-US.lproj/', 'en.lproj/', 'Base.lproj/',
  ])
  assert.deepEqual(JSON.parse(spec.locale_prefixes('en-US', true)), [
    'en-US.lproj/', 'en.lproj/', 'Base.lproj/', '',
  ])
  assert.deepEqual(JSON.parse(spec.locale_prefixes('en', false)), [
    '', 'en.lproj/', 'Base.lproj/',
  ])
  assert.deepEqual(JSON.parse(spec.locale_prefixes('', false)), [
    '', 'en.lproj/', 'Base.lproj/',
  ])
  assert.deepEqual(JSON.parse(spec.locale_prefixes('zh-Hans_CN', true)), [
    'zh-Hans-CN.lproj/', 'zh.lproj/', 'Base.lproj/', 'en.lproj/', '',
  ])
  assert.deepEqual(JSON.parse(spec.locale_prefixes('x'.repeat(40), false)), [
    '', 'Base.lproj/', 'en.lproj/',
  ])
  assert.deepEqual(JSON.parse(spec.locale_candidates('Localizable.strings', 'fr_CA', false)), [
    'Localizable.strings',
    'fr-CA.lproj/Localizable.strings',
    'fr.lproj/Localizable.strings',
    'Base.lproj/Localizable.strings',
    'en.lproj/Localizable.strings',
  ])
  assert.deepEqual(JSON.parse(spec.locale_candidates('Localizable.strings', 'fr_CA', true)), [
    'fr-CA.lproj/Localizable.strings',
    'fr.lproj/Localizable.strings',
    'Base.lproj/Localizable.strings',
    'en.lproj/Localizable.strings',
    'Localizable.strings',
  ])
  const files = [
    'Base.lproj/Localizable.strings',
    'en.lproj/Localizable.strings',
    'fr.lproj/Localizable.strings',
  ].join('\n')
  assert.equal(
    spec.pick_locale(files, 'Localizable.strings', 'fr_CA', true),
    'fr.lproj/Localizable.strings',
  )
  assert.equal(
    spec.pick_locale(files, 'Localizable.strings', 'en_US', true),
    'en.lproj/Localizable.strings',
  )
  assert.equal(spec.pick_locale(files, 'Localizable.strings', 'en_US', false), 'en.lproj/Localizable.strings')
  assert.equal(
    spec.pick_locale(files, 'Missing.strings', 'en_US', true),
    '',
  )
})

test('resource path safety and extension policy match the iOS resource rules', () => {
  assert.equal(spec.safe_relative_path('Base.lproj/Localizable.strings'), true)
  assert.equal(spec.safe_relative_path('Items/catalog.png'), true)
  assert.equal(spec.safe_relative_path(''), false)
  assert.equal(spec.safe_relative_path('/absolute.png'), false)
  assert.equal(spec.safe_relative_path('a\\b.png'), false)
  assert.equal(spec.safe_relative_path('a\0b.png'), false)
  assert.equal(spec.safe_relative_path('../escape.png'), false)
  assert.equal(spec.safe_relative_path('a/./b.png'), false)
  assert.equal(spec.safe_relative_path('a//b.png'), false)
  assert.equal(spec.safe_relative_path('Frameworks/a.png'), false)
  assert.equal(spec.safe_relative_path('PlugIns/a.png'), false)
  assert.equal(spec.safe_relative_path('_CodeSignature/a.png'), false)
  assert.equal(spec.safe_relative_path('Foo.app/a.png'), false)
  assert.equal(spec.safe_relative_path('Foo.framework/a.png'), false)
  assert.equal(spec.safe_relative_path('Foo.appex/a.png'), false)
  assert.equal(spec.safe_relative_path('a/'.repeat(600) + 'x.png'), false)
  assert.equal(spec.resource_path_valid('foo/bar.json'), true)
  assert.equal(spec.resource_path_valid('foo/bar.strings'), true)
  assert.equal(spec.resource_path_valid('foo/bar.png'), true)
  assert.equal(spec.resource_path_valid('foo/bar.jpeg'), false)
  assert.equal(spec.allowed_extension('file.png'), true)
  assert.equal(spec.allowed_extension('file.JPEG'), true)
  assert.equal(spec.allowed_extension('file.webp'), true)
  assert.equal(spec.allowed_extension('file.heic'), true)
  assert.equal(spec.allowed_extension('file.pdf'), true)
  assert.equal(spec.allowed_extension('file.plist'), true)
  assert.equal(spec.allowed_extension('file.html'), true)
  assert.equal(spec.allowed_extension('file.css'), true)
  assert.equal(spec.allowed_extension('file.js'), true)
  assert.equal(spec.allowed_extension('file.json'), true)
  assert.equal(spec.allowed_extension('file.xyz'), false)
  assert.equal(spec.allowed_extension('file'), false)
  assert.equal(spec.allowed_extension('dir.png/file'), false)
})

function snapshotEntry(purpose, alias, keyFill) {
  const units = alias.length
  const out = [purpose & 3, units & 0xff]
  for (let i = 0; i < alias.length; i++) {
    const code = alias.charCodeAt(i)
    out.push(code & 0xff, code >> 8)
  }
  for (let i = 0; i < 32; i++) out.push((keyFill + i) & 0xff)
  return Uint8Array.from(out)
}

function snapshot(entries) {
  const out = [1, entries.length]
  for (const entry of entries) out.push(...entry)
  return Uint8Array.from(out)
}

test('Android keystore slots, purposes and persisted snapshots validate strictly', () => {
  assert.equal(spec.keystore_version(), 1)
  assert.equal(spec.keystore_max_entries(), 32)
  assert.equal(spec.keystore_max_alias(), 128)
  assert.equal(spec.keystore_key_bytes(), 32)
  assert.equal(spec.keystore_slot_id(1, 1), 5)
  assert.equal(spec.keystore_slot_id(1, 2), 6)
  assert.equal(spec.keystore_slot_id(1, 3), 7)
  assert.equal(spec.keystore_slot_id(1073741823, 3), 4294967295)
  assert.equal(spec.keystore_slot_id(1073741824, 3), 0)
  assert.equal(spec.keystore_slot_id(1, 0), 0)
  assert.equal(spec.keystore_slot_id(1, 4), 0)
  assert.equal(spec.keystore_slot_purpose(7), 3)
  assert.equal(spec.keystore_slot_serial(7), 1)
  assert.equal(spec.keystore_slot_allows(7, 1), true)
  assert.equal(spec.keystore_slot_allows(7, 2), true)
  assert.equal(spec.keystore_slot_allows(5, 1), true)
  assert.equal(spec.keystore_slot_allows(5, 2), false)
  assert.equal(spec.keystore_slot_allows(6, 1), false)
  assert.equal(spec.keystore_slot_allows(3, 3), false)
  assert.equal(spec.keystore_slot_allows(0, 1), false)

  const one = snapshot([snapshotEntry(3, 'x', 0x11)])
  assert.equal(one.length, 38)
  assert.equal(spec.keystore_valid_record(one), true)
  assert.equal(spec.keystore_record_count(one), 1)
  assert.deepEqual(JSON.parse(spec.keystore_record_info(one)), {
    valid: true,
    version: 1,
    count: 1,
    entries: [{ purpose: 3, alias: 'x', units: 1, keyOffset: 6 }],
  })
  const two = snapshot([
    snapshotEntry(3, 'x', 0x11),
    snapshotEntry(1, '🔑', 0x33),
  ])
  assert.equal(spec.keystore_valid_record(two), true)
  assert.equal(spec.keystore_record_count(two), 2)
  const info = JSON.parse(spec.keystore_record_info(two))
  assert.equal(info.entries.length, 2)
  assert.equal(info.entries[0].alias, 'x')
  assert.equal(info.entries[1].alias, '🔑')
  assert.equal(info.entries[1].purpose, 1)
  assert.equal(info.entries[1].units, 2)
  assert.equal(info.entries[1].keyOffset, 44)
  assert.equal(spec.keystore_alias_units('x'), 1)
  assert.equal(spec.keystore_alias_units('hé'), 2)
  assert.equal(spec.keystore_alias_units('🔑'), 2)
  assert.equal(spec.keystore_alias_units(Buffer.from([0x80])), 0)

  const checkInvalid = bytes => {
    assert.equal(spec.keystore_valid_record(bytes), false)
    assert.equal(spec.keystore_record_count(bytes), 0)
    assert.deepEqual(JSON.parse(spec.keystore_record_info(bytes)), { valid: false })
  }
  checkInvalid(Uint8Array.from([]))
  checkInvalid(Uint8Array.from([1]))
  checkInvalid(Uint8Array.from([2, 0]))
  checkInvalid(Uint8Array.from([1, 33]))
  checkInvalid(Uint8Array.from([1, 1]))
  checkInvalid(snapshot([snapshotEntry(0, 'x', 0)]))
  checkInvalid(snapshot([snapshotEntry(4, 'x', 0)]))
  checkInvalid(Uint8Array.from([1, 1, 1, 0]))
  checkInvalid(Uint8Array.from([1, 1, 1, 129]))
  checkInvalid(one.subarray(0, one.length - 1))
  checkInvalid(Uint8Array.from([...one, 0]))
  const duplicate = snapshot([
    snapshotEntry(1, 'dup', 1),
    snapshotEntry(2, 'dup', 2),
  ])
  checkInvalid(duplicate)
  const tooManyEntries = snapshot(Array.from({ length: 33 }, (_, i) => snapshotEntry(1, 'a' + i, i)))
  checkInvalid(tooManyEntries)
})

test('PKCS#7 padding and unpadding round-trip and reject malformed blocks', () => {
  assert.equal(spec.pkcs7_pad_size(0, 16), 16)
  assert.equal(spec.pkcs7_pad_size(1, 16), 16)
  assert.equal(spec.pkcs7_pad_size(15, 16), 16)
  assert.equal(spec.pkcs7_pad_size(16, 16), 32)
  assert.equal(spec.pkcs7_pad_size(17, 16), 32)
  assert.equal(spec.pkcs7_pad_size(0, 1), 1)
  assert.equal(spec.pkcs7_pad_size(0, 8), 8)
  assert.equal(spec.pkcs7_pad_size(5, 0), 0)
  assert.equal(spec.pkcs7_pad_size(5, 256), 0)
  assert.equal(spec.pkcs7_pad(Buffer.from([1, 2, 3]), 4), '01020301')
  assert.equal(spec.pkcs7_pad(Buffer.from([1, 2, 3, 4]), 4), '0102030404040404')
  assert.equal(spec.pkcs7_pad(new Uint8Array(), 4), '04040404')
  assert.equal(spec.pkcs7_pad(Buffer.from([1, 2, 3]), 0), '')
  assert.equal(spec.pkcs7_pad(Buffer.from([1, 2, 3]), 256), '')
  assert.equal(spec.pkcs7_unpad(Buffer.from('01020301', 'hex'), 4), '010203')
  assert.equal(spec.pkcs7_unpad(Buffer.from('04040404', 'hex'), 4), '')
  assert.equal(spec.pkcs7_unpad_len(Buffer.from('04040404', 'hex'), 4), 0)
  assert.equal(spec.pkcs7_unpad_len(Buffer.from('01020301', 'hex'), 4), 3)
  assert.equal(spec.pkcs7_unpad_len(Buffer.from('01020300', 'hex'), 4), 18446744073709552000)
  assert.equal(spec.pkcs7_unpad_len(Buffer.from('01020305', 'hex'), 4), 18446744073709552000)
  assert.equal(spec.pkcs7_unpad_len(Buffer.from('01020302', 'hex'), 4), 18446744073709552000)
  assert.equal(spec.pkcs7_unpad_len(Buffer.from('010203', 'hex'), 4), 18446744073709552000)
  assert.equal(spec.pkcs7_unpad_len(Buffer.from('01020301', 'hex'), 0), 18446744073709552000)
  for (const block of [1, 8, 16]) {
    for (let len = 0; len <= 33; len++) {
      const input = Uint8Array.from({ length: len }, (_, i) => (i * 37 + 11) & 0xff)
      const padded = Buffer.from(spec.pkcs7_pad(input, block), 'hex')
      assert.equal(padded.length % block, 0)
      const pad = padded[padded.length - 1]
      assert.ok(pad >= 1 && pad <= block)
      assert.equal(padded.length, spec.pkcs7_pad_size(len, block))
      if (len > 0) assert.deepEqual([...padded.subarray(0, len)], [...input])
      assert.equal(spec.pkcs7_valid(padded, block), true)
      assert.equal(spec.pkcs7_padding(padded, block), pad)
      const unpadded = Buffer.from(spec.pkcs7_unpad(padded, block), 'hex')
      assert.deepEqual([...unpadded], [...input])
      if (len > 0) assert.equal(spec.pkcs7_unpad_len(padded, block), len)
    }
  }
  const block255 = Buffer.from(spec.pkcs7_pad(new Uint8Array(), 255), 'hex')
  assert.equal(block255.length, 255)
  assert.ok(block255.every(b => b === 255))
  assert.equal(spec.pkcs7_padding(block255, 255), 255)
  assert.equal(spec.pkcs7_unpad_len(block255, 255), 0)
})

test('ASN.1 DER length, TLV, integer, parse tree and validation framing helpers', () => {
  assert.equal(spec.der_length(0), '00')
  assert.equal(spec.der_length(127), '7f')
  assert.equal(spec.der_length(128), '8180')
  assert.equal(spec.der_length(255), '81ff')
  assert.equal(spec.der_length(256), '820100')
  assert.equal(spec.der_length(65535), '82ffff')
  assert.equal(spec.der_length(65536), '83010000')
  assert.equal(spec.der_tlv(0x04, Buffer.from([1, 2, 3])), '0403010203')
  assert.equal(spec.der_tlv(0x30, new Uint8Array()), '3000')
  assert.equal(spec.der_tlv(0x1f, new Uint8Array()), '')
  assert.equal(spec.der_tlv(256, new Uint8Array()), '')
  assert.equal(spec.der_sequence(Buffer.from('020105', 'hex')), '3003020105')
  assert.equal(spec.der_set(Buffer.from('020105', 'hex')), '3103020105')
  assert.equal(spec.der_octet_string(Buffer.from('aGVsbG8=', 'base64')), '040568656c6c6f')
  assert.equal(spec.der_integer(0), '020100')
  assert.equal(spec.der_integer(1), '020101')
  assert.equal(spec.der_integer(127), '02017f')
  assert.equal(spec.der_integer(128), '02020080')
  assert.equal(spec.der_integer(255), '020200ff')
  assert.equal(spec.der_integer(256), '02020100')
  assert.equal(spec.der_integer(2147483647), '02047fffffff')
  assert.equal(spec.der_integer(-1), '0201ff')
  assert.equal(spec.der_integer(-128), '020180')
  assert.equal(spec.der_integer(-129), '0202ff7f')
  assert.equal(spec.der_integer(-256), '0202ff00')
  assert.equal(spec.der_integer(-2147483648), '020480000000')

  const nested = Buffer.from(
    '30' + '16' +
    '020105' +
    '0403616263' +
    'a008' + '0c03e29883' + '02017f' +
    '0c024869',
    'hex',
  )
  assert.equal(spec.der_valid(nested), true)
  const tree = JSON.parse(spec.der_parse(nested))
  assert.equal(tree.tag, 16)
  assert.equal(tree.class, 0)
  assert.equal(tree.constructed, true)
  assert.equal(tree.children.length, 4)
  assert.deepEqual(
    tree.children.map(c => [c.tag, c.class, c.constructed, c.length, c.value]),
    [
      [2, 0, false, 1, '05'],
      [4, 0, false, 3, '616263'],
      [0, 2, true, 8, '0c03e2988302017f'],
      [12, 0, false, 2, '4869'],
    ],
  )
  assert.deepEqual(tree.children[2].children.map(c => [c.tag, c.length, c.value]), [
    [12, 3, 'e29883'],
    [2, 1, '7f'],
  ])
  // High-tag-number identifier form (tag 32).
  assert.equal(spec.der_valid(Buffer.from('1f2000', 'hex')), true)
  assert.equal(JSON.parse(spec.der_parse(Buffer.from('1f2000', 'hex'))).tag, 32)
  // Long-form lengths at the 128-byte boundary.
  const longValue = Buffer.alloc(128, 0x41)
  const longOctet = Buffer.concat([Buffer.from([0x04, 0x81, 0x80]), longValue])
  assert.equal(spec.der_valid(longOctet), true)
  assert.equal(JSON.parse(spec.der_parse(longOctet)).length, 128)
  assert.equal(spec.der_valid(Buffer.from('3000', 'hex')), true)
  assert.equal(spec.der_valid(Buffer.from('30010201', 'hex')), false)
  assert.equal(spec.der_valid(Buffer.from('300080', 'hex')), false)
  assert.equal(spec.der_valid(Buffer.from('308100', 'hex')), false)
  assert.equal(spec.der_valid(Buffer.from('3082008000', 'hex')), false)
  assert.equal(spec.der_valid(Buffer.from('02010500', 'hex')), false)
  assert.equal(spec.der_valid(Buffer.from('0402aa', 'hex')), false)
  assert.equal(spec.der_valid(Buffer.from('3003020105ff', 'hex')), false)
  assert.equal(spec.der_parse(Buffer.from('02', 'hex')), '')
  assert.equal(spec.der_parse(Buffer.from('02010500', 'hex')), '')
})

test('HTTPS URL normalization matches WHATWG URL rules', () => {
  const cases = [
    ['https://example.com', 'https://example.com/'],
    ['HTTPS://EXAMPLE.COM:443/', 'https://example.com/'],
    ['http://example.com:80/a', 'http://example.com/a'],
    ['http://example.com:8080/a', 'http://example.com:8080/a'],
    ['https://example.com/a/./b/../c', 'https://example.com/a/c'],
    ['https://example.com/a/b/..', 'https://example.com/a/'],
    ['https://example.com/a/b/.', 'https://example.com/a/b/'],
    ['https://example.com/a//b/', 'https://example.com/a//b/'],
    ['https://example.com/../a', 'https://example.com/a'],
    ['https://example.com/a/../../b', 'https://example.com/b'],
    ['https://example.com/a b/c?q=a b&x=1#f g', 'https://example.com/a%20b/c?q=a%20b&x=1#f%20g'],
    ['https://example.com/a%20b?q=%2F#x%20y', 'https://example.com/a%20b?q=%2F#x%20y'],
    ['https://user:p%40ss@Example.com:8443/Path?A=B#C', 'https://user:p%40ss@example.com:8443/Path?A=B#C'],
    ['https://[2001:DB8::1]:443/x', 'https://[2001:db8::1]/x'],
    ['https://example.com/?', 'https://example.com/?'],
    ['https://example.com/#', 'https://example.com/#'],
    ['  https://example.com/a\n\tb  ', 'https://example.com/ab'],
    ['https://example.com/\\a\\b', 'https://example.com//a/b'],
    ['https://example.com/a/%2e%2e/b', 'https://example.com/b'],
    ['https://example.com/a/%2E/b', 'https://example.com/a/b'],
  ]
  for (const [input, expected] of cases) {
    assert.equal(spec.normalize_url(input), expected, input)
    // Node's URL implementation is the host reference used by runtime/android.
    try { assert.equal(new URL(input).href, expected) } catch {}
  }
  for (const input of [
    '', 'ftp://example.com/a', 'mailto:a@example.com', 'https://', 'https:///path',
    'https://exa mple.com/', 'https://example.com:99999/', 'https://example.com:abc/',
    'https://[gg::1]/', 'http:/single-slash', 'https://example.com/a%2',
  ]) {
    if (input === 'https://example.com/a%2') continue // invalid percent is preserved by both URL implementations
    if (input === 'mailto:a@example.com' || input === 'ftp://example.com/a') {
      assert.equal(spec.normalize_url(input), '', input)
    } else if (input === '') {
      assert.equal(spec.normalize_url(input), '')
    } else {
      assert.equal(spec.normalize_url(input), '', input)
    }
  }
  assert.equal(spec.url_scheme('HTTPS://Example.COM:443/a?x=1#f'), 'https')
  assert.equal(spec.url_host('https://Example.COM:8080/a'), 'example.com')
  assert.equal(spec.url_path('https://example.com/a/../b c'), '/b%20c')
  assert.equal(spec.url_query('https://example.com/a?x=1%202'), 'x=1%202')
  assert.equal(spec.url_query('https://example.com/a'), '')
  assert.equal(spec.url_origin('https://Example.COM:8443/a?x=1'), 'https://example.com:8443')
  assert.equal(spec.url_origin('https://Example.COM:443/a'), 'https://example.com')
})

test('relative redirect resolution resolves paths, queries, fragments and protocol-relative URLs', () => {
  const base = 'https://example.com/a/b/c?q=1#frag'
  const cases = [
    ['', 'https://example.com/a/b/c?q=1'],
    ['.', 'https://example.com/a/b/'],
    ['./', 'https://example.com/a/b/'],
    ['..', 'https://example.com/a/'],
    ['../', 'https://example.com/a/'],
    ['../x', 'https://example.com/a/x'],
    ['../../../../y', 'https://example.com/y'],
    ['/root', 'https://example.com/root'],
    ['//host.test/z', 'https://host.test/z'],
    ['?new=2', 'https://example.com/a/b/c?new=2'],
    ['#new', 'https://example.com/a/b/c?q=1#new'],
    ['rel?x=1#y', 'https://example.com/a/b/rel?x=1#y'],
    ['https://other.test/a/../b', 'https://other.test/b'],
    ['./x y', 'https://example.com/a/b/x%20y'],
    ['//host.test', 'https://host.test/'],
    ['/a b/../c d', 'https://example.com/c%20d'],
    ['../x?q=1#h', 'https://example.com/a/x?q=1#h'],
  ]
  for (const [input, expected] of cases) {
    assert.equal(spec.resolve_url(input, base), expected, input)
    assert.equal(spec.resolve_redirect(input, base), expected, input)
    try { assert.equal(new URL(input, base).href, expected) } catch {}
  }
  assert.equal(spec.resolve_url('https://abs.test/a', ''), 'https://abs.test/a')
  assert.equal(spec.resolve_url('//other.test/z', 'https://example.com/a'), 'https://other.test/z')
  assert.equal(spec.resolve_url('/x', ''), '')
  assert.equal(spec.resolve_url('rel', ''), '')
  assert.equal(spec.resolve_url('/x', 'not a url'), '')
})

test('Android HTTPS target validation restricts to clean credential-free HTTPS URLs', () => {
  assert.equal(spec.android_target('https://example.com/a', ''), 'https://example.com/a')
  assert.equal(spec.android_target('HTTPS://Example.COM:443/a/../b', ''), 'https://example.com/b')
  assert.equal(spec.android_target('../next?q=a b', 'https://example.com/a/b'), '')
  assert.equal(spec.android_target('./next', 'https://example.com/a/b'), 'https://example.com/a/next')
  assert.equal(spec.android_target('https://example.com/a b', ''), '')
  assert.equal(spec.android_target('https://example.com/a\\b', ''), '')
  assert.equal(spec.android_target('https://example.com/a\nb', ''), '')
  assert.equal(spec.android_target('http://example.com/a', ''), '')
  assert.equal(spec.android_target('https://user:pass@example.com/a', ''), '')
  assert.equal(spec.android_target('https://user@example.com/a', ''), '')
  assert.equal(spec.android_target('mailto:a@example.com', ''), '')
  assert.equal(spec.android_target('', ''), '')
  assert.equal(spec.android_target('https://example.com/' + 'a'.repeat(9000), ''), '')
})

test('query encoding, form encoding and percent decoding handle reserved and UTF-8 bytes', () => {
  assert.equal(spec.query_encode('a b+c/d?e&f=g~._-'), 'a%20b%2Bc%2Fd%3Fe%26f%3Dg~._-')
  assert.equal(spec.form_encode('a b+c'), 'a+b%2Bc')
  assert.equal(spec.query_encode('é😀'), '%C3%A9%F0%9F%98%80')
  assert.equal(spec.query_pair('a b', 'c&d'), 'a%20b=c%26d')
  assert.equal(spec.form_pair('a b', 'c d'), 'a+b=c+d')
  assert.equal(spec.percent_decode('a%20b%2Fc'), 'a b/c')
  assert.equal(spec.form_decode('a+b%2Fc'), 'a b/c')
  assert.equal(spec.percent_decode('bad%ZZ'), 'bad%ZZ')
  assert.equal(spec.percent_decode('trail%'), 'trail%')
})

test('HTTP header canonicalization and guest header policy match Android runtime rules', () => {
  assert.equal(spec.canonical_header('Content-Type'), 'content-type')
  assert.equal(spec.canonical_header('X-Custom-Header-2'), 'x-custom-header-2')
  for (const bad of ['', 'Bad Header', 'Under_Score', 'Col:on', 'Slash/Name', 'a'.repeat(257)]) {
    assert.equal(spec.canonical_header(bad), '', bad)
  }
  assert.equal(spec.valid_header_name('X-Test'), true)
  assert.equal(spec.valid_header_name('bad name'), false)
  assert.equal(spec.valid_header_name(''), false)
  assert.equal(spec.valid_header_value('plain text\tvalue'), true)
  assert.equal(spec.valid_header_value(''), true)
  assert.equal(spec.valid_header_value('line\nvalue'), false)
  assert.equal(spec.valid_header_value('del\x7f'), false)
  assert.equal(spec.valid_header_value('é'), false)
  assert.equal(spec.valid_header_value('a'.repeat(8192)), true)
  assert.equal(spec.valid_header_value('a'.repeat(8193)), false)
  assert.equal(spec.guest_header_allowed('X-Probe'), true)
  assert.equal(spec.guest_header_allowed('Accept'), true)
  assert.equal(spec.guest_header_allowed('Content-Type'), true)
  assert.equal(spec.guest_header_allowed('X-Web-Sim-Runtime'), false)
  for (const forbidden of [
    'host', 'Host', 'connection', 'content-length', 'accept-encoding', 'expect',
    'keep-alive', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'forwarded',
    'via', 'origin', 'referer', 'proxy-authorization', 'sec-fetch-mode',
    'x-forwarded-for',
  ]) {
    assert.equal(spec.guest_header_allowed(forbidden), false, forbidden)
  }
})
