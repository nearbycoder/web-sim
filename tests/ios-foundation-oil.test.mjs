import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { Foundation } from '../runtime/ios/foundation.mjs'
import { doubleBits, loadOil } from '../runtime/ios/oil.mjs'
import { loadUnicorn } from '../runtime/ios/unicorn.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc = await loadUnicorn(MUnicorn)
const oil = await loadOil(await readFile('public/ios.wasm'))
const bytes = new TextEncoder()
const decode = new TextDecoder()
const index = n => BigInt(n) << 16n | (n ? 7n : 15n)

function fixture(t, options = {}) {
  const image = arm64Fixture(put => {
    // A Swift closure records its optional String and both String.Index ranges,
    // then asks Foundation to stop before calling it a second time.
    put(0x200,
      0xa9000680, // stp x0, x1, [x20]
      0xa9010e82, // stp x2, x3, [x20, #16]
      0xa9021684, // stp x4, x5, [x20, #32]
      0x52800029, // mov w9, #1
      0x390000c9, // strb w9, [x6]
      0xd65f03c0)
    // Objective-C block with a captured pointer at offset 32.
    put(0x240,
      0xf9401009, // ldr x9, [x0, #32]
      0xf940012a, // ldr x10, [x9]
      0x9100054a, // add x10, x10, #1
      0xa900052a, // stp x10, x1, [x9]
      0xd65f03c0)
  })
  const g = new Foundation(uc, image, {oil, locale:'en-US', timeZone:'UTC', ...options})
  t.after(() => g.close())
  const call = (name, regs) => g.call(g.symbol(name), regs)
  const objc = (obj, selector, ...args) => call('_objc_msgSend', [obj, g.cstring(selector), ...args])
  const send = (...args) => Number(objc(...args)[0])
  const value = obj => g.objects.get(obj)?.value
  const str = s => g.object('NSString', s)
  const dict = attrs => g.object('NSDictionary', attrs)
  const slot = obj => {
    const address = g.alloc(8)
    g.put(address, obj)
    return address
  }
  const block = (pc, capture = 0) => {
    const b = g.alloc(40), descriptor = g.alloc(16)
    g.put(descriptor, 0, 40)
    g.put(b, g.symbol('__NSConcreteStackBlock'), 0, pc, descriptor, capture)
    return b
  }
  return {g, call, send, objc, value, str, dict, slot, block}
}

test('Swift inline and indirect strings preserve discriminator bits and UTF-8 boundaries', t => {
  const {g, call, str} = fixture(t)
  assert.deepEqual(g.pair(null), [0n, 0n])
  for (const s of ['', 'a\0b', '123456789012345', 'éééééééa', 'éééééééé', 'a😀b', 'abc'.repeat(28672)]) {
    const [lo, hi] = g.pair(s)
    const n = bytes.encode(s).length
    assert.equal(g.swiftString(lo, hi), s)
    if (n <= 15) assert.equal(Number(hi >> 56n), (n === s.length ? 0xe0 : 0xa0) | n)
    else assert.equal(Number(lo & 0xffffffffffffn), n)
    g.retPair(s)
    assert.equal(g.str(0), s)
    assert.equal(call('_$sSS5countSivg', [lo, hi])[0], BigInt([...s].length))
  }
  assert.equal(g.swiftString(7n, BigInt(str('bridged'))), 'bridged')
  assert.throws(() => g.swiftString(1048577n, 1n), /Unsupported Swift string storage 0x1/)
  assert.throws(() => g.swiftString(7n, 0n), /Unsupported Swift string storage 0x0/)
})

test('Foundation ranges and numeric scans transfer full 64-bit words', t => {
  const {g, call, send, str} = fixture(t)
  const max = (1n << 64n) - 1n, p = max - 8n
  const ranges = [p, 10n, p + 7n, 11n]
  assert.deepEqual(call('_NSIntersectionRange', ranges).slice(0, 2), [p + 7n, 3n])
  assert.deepEqual(call('_NSUnionRange', ranges).slice(0, 2), [p, 18n])
  assert.deepEqual(call('_NSUnionRange', [p, 0n, p + 1n, 3n]).slice(0, 2), [p + 1n, 3n])
  assert.equal(call('_$s10Foundation10NSNotFoundSivg', [])[0], max >> 1n)
  const input = '  0xFEDCBA9876543210ffee -.25e+3?'
  const scanner = send(g.object('NSScanner'), 'initWithString:', str(input)), out = g.alloc(8)
  assert.equal(send(scanner, 'scanHexLongLong:', out), 1)
  assert.equal(g.word(out), 0xfedcba9876543210n)
  assert.equal(send(scanner, 'scanLocation'), input.indexOf(' -'))
  assert.equal(send(scanner, 'scanDouble:', out), 1)
  assert.equal(g.word(out), doubleBits(-250))
  assert.equal(send(scanner, 'scanDouble:', out), 0)
  assert.equal(send(scanner, 'scanLocation'), input.indexOf('?'))
  assert.equal(g.word(out), doubleBits(-250))
})

test('A Unicode scalar, an NSString range and a Swift index use their own units', t => {
  const {g, call, objc, str, slot} = fixture(t)
  const source = g.alloc(16), meta = g.frameworkType('SS')
  const letters = slot(0), numbers = slot(0)
  call('_$s10Foundation12CharacterSetV7lettersACvgZ', {8:letters})
  call('_$s10Foundation12CharacterSetV13decimalDigitsACvgZ', {8:numbers})
  const text = str('🌲𐐀२')
  assert.deepEqual(objc(text, 'rangeOfCharacterFromSet:', g.ptr(letters)).slice(0, 2), [2n, 2n])
  assert.deepEqual(objc(text, 'rangeOfCharacterFromSet:', g.ptr(numbers)).slice(0, 2), [4n, 1n])
  assert.deepEqual(objc(text, 'rangeOfCharacterFromSet:', 0).slice(0, 2), [0x7fffffffffffffffn, 0n])
  const set = slot(g.object('NSCharacterSet', '🌲😀'))
  g.put(source, ...g.pair('🌲😀hi🦊🌲'))
  const regs = {0:set, 1:meta, 20:source}
  const trim = '_$sSy10FoundationE18trimmingCharacters2inSSAA12CharacterSetV_tF'
  const split = '_$sSy10FoundationE10components11separatedBySaySSGAA12CharacterSetV_tF'
  assert.equal(g.swiftString(...call(trim, regs)), 'hi🦊')
  const arr = Number(call(split, regs)[0])
  assert.deepEqual(Array.from({length:g.ptr(arr + 16)}, (_, i) => g.strAt(arr + 32 + i * 16)), ['', '', 'hi🦊', ''])
  const encode = '_$sSy10FoundationE21addingPercentEncoding21withAllowedCharactersSSSgAA12CharacterSetV_tF'
  assert.equal(g.swiftString(...call(encode, regs)), '🌲😀%68%69%F0%9F%A6%8A🌲')
  const lines = str('x\r\ny😀\r\nz')
  assert.deepEqual(objc(lines, 'lineRangeForRange:', 4, 1).slice(0, 2), [3n, 5n])
  assert.deepEqual(objc(lines, 'paragraphRangeForRange:', 3, 5).slice(0, 2), [3n, 5n])
})

test('A guest closure receives reversed UTF-8 ranges, enclosing line breaks and nil substrings', t => {
  const {g, call} = fixture(t)
  const source = g.alloc(16), range = g.alloc(16), captured = g.alloc(48)
  const name = '_$sSy10FoundationE19enumerateSubstrings2in7options_yqd___So26NSStringEnumerationOptionsVySSSg_SnySS5IndexVGAJSbztctSXRd__AI5BoundRtd__lF'
  const run = flags => {
    call(name, {0:range, 1:flags, 2:g.image.base + 0x200, 3:captured, 4:g.frameworkType('SS'), 20:source})
    return [2, 3, 4, 5].map(i => g.word(captured + 8 * i))
  }
  const input = 'é\r\n🌲\u2028x'
  g.put(source, ...g.pair(input))
  g.put(range, index(0), index(bytes.encode(input).length - 1))
  assert.deepEqual(run(0x100), [4, 8, 4, 11].map(index))
  assert.equal(g.strAt(captured), '🌲')
  assert.deepEqual(run(0x200), [0, 2, 0, 4].map(index))
  assert.equal(g.word(captured) | g.word(captured + 8), 0n)
  const body = 'x café, 🌲 and 👩‍💻'
  g.put(source, ...g.pair(body))
  g.put(range, index(2), index(bytes.encode(body).length))
  assert.deepEqual(run(3), [2, 7, 2, 7].map(index))
  assert.equal(g.strAt(captured), 'café')
  const start = bytes.encode(body.slice(0, body.indexOf('👩'))).length, end = bytes.encode(body).length
  assert.deepEqual(run(0x102), [start, end, start, end].map(index))
  assert.equal(g.strAt(captured), '👩‍💻')
})

test('Attributed text copies retain boxed values and longest ranges cross unrelated edits', t => {
  const {g, send, str, dict, value} = fixture(t)
  const text = g.object('NSMutableAttributedString')
  const font = g.object('UIFont', {name:'system', size:17, traits:{bold:true}})
  const attrs = dict({NSFont:font, enabled:false, colors:['red', 'blue'], weight:0})
  send(text, 'initWithString:attributes:', str('ab🌲cd'), attrs)
  const fontKey = str('NSFont'), bounds = g.alloc(16)
  const original = send(text, 'copy')
  send(text, 'addAttribute:value:range:', str('NSColor'), g.object('UIColor', '#d00'), 2, 2)
  const middle = send(text, 'attributesAtIndex:effectiveRange:', 3, bounds)
  assert.deepEqual([g.ptr(bounds), g.ptr(bounds + 8)], [2, 2])
  assert.equal(send(middle, 'objectForKeyedSubscript:', fontKey), font)
  assert.equal(value(send(middle, 'objectForKey:', str('enabled'))), 0)
  assert.deepEqual(value(send(middle, 'objectForKey:', str('colors'))), ['red', 'blue'])
  assert.equal(send(text, 'attribute:atIndex:longestEffectiveRange:inRange:', fontKey, 3, bounds, 1, 4), font)
  assert.deepEqual([g.ptr(bounds), g.ptr(bounds + 8)], [1, 4])
  assert.equal(send(original, 'isEqualToAttributedString:', text), 0)
  send(text, 'removeAttribute:range:', str('NSColor'), 2, 2)
  assert.equal(send(original, 'isEqualToAttributedString:', text), 1)
  send(text, 'replaceCharactersInRange:withAttributedString:', 2, 2, text)
  assert.equal(value(send(text, 'string')), 'abab🌲cdcd')
  assert.equal(value(send(original, 'string')), 'ab🌲cd')
  const saved = structuredClone(value(text))
  assert.throws(() => send(text, 'setAttributes:range:', 0, 1, 100), /out of bounds for length/)
  assert.throws(() => send(text, 'attributedSubstringFromRange:', 11, 0), /out of bounds for length/)
  assert.deepEqual(value(text), saved)
  assert.equal(send(text, 'length'), 10)
})

test('Run equality distinguishes null from undefined inside nested attributes', t => {
  const {g, send, str, dict, value} = fixture(t)
  const text = g.object('NSMutableAttributedString')
  const styled = v => dict({style:[{items:[v, NaN, -0]}]})
  send(text, 'initWithString:attributes:', str('abc'), styled(null))
  send(text, 'setAttributes:range:', styled(undefined), 1, 1)
  assert.deepEqual(value(text).runs.map(r => [r.start, r.end]), [[0, 1], [1, 2], [2, 3]])
  send(text, 'setAttributes:range:', styled(null), 1, 1)
  assert.equal(value(text).runs.length, 1)
  const a = {}, b = {}
  a.self = a
  b.self = b
  send(text, 'setAttributes:range:', styled(a), 0, 1)
  send(text, 'setAttributes:range:', styled(b), 1, 2)
  assert.equal(value(text).runs.length, 1)
})

test('A per-unit oracle agrees with mutable attributed text across 256 overlapping UTF-16 edits', t => {
  const {g, send, str, dict, value} = fixture(t)
  const text = g.object('NSMutableAttributedString')
  let seed = 145
  const next = n => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 8) % n
  let content = 'e\u0301 🧑🏾‍💻 🇨🇦'
  const values = Array.from({length:content.length}, () => ({}))
  send(text, 'initWithString:', str(content))
  for (let i = 0; i < 256; i++) {
    const start = next(content.length + 1), count = next(content.length - start + 1)
    const key = ['size', 'border', 'weight'][next(3)], v = next(7)
    const op = next(5)
    if (op === 0 || !content.length) {
      const insert = ['a', '🍁', 'e\u0301', '', 'xyz'][next(5)]
      const inherited = values[Math.min(start, values.length - 1)] ?? {}
      send(text, 'replaceCharactersInRange:withString:', start, count, str(insert))
      content = content.slice(0, start) + insert + content.slice(start + count)
      values.splice(start, count, ...Array.from({length:insert.length}, () => ({...inherited})))
    } else {
      if (op === 1) send(text, 'addAttribute:value:range:', str(key), g.object('NSNumber', v), start, count)
      if (op === 2) send(text, 'removeAttribute:range:', str(key), start, count)
      if (op === 3) send(text, 'setAttributes:range:', dict({[key]:v}), start, count)
      if (op === 4) send(text, 'addAttributes:range:', dict({[key]:v}), start, count)
      for (let j = start; j < start + count; j++) {
        if (op === 2) delete values[j][key]
        else if (op === 3) values[j] = {[key]:v}
        else values[j][key] = v
      }
    }
    const state = value(text)
    assert.equal(state.text, content)
    let cursor = 0, prior
    for (const run of state.runs) {
      assert.equal(run.start, cursor)
      assert.ok(run.end > run.start && run.end <= content.length)
      assert.notDeepEqual(run.attrs, prior)
      prior = run.attrs
      while (cursor < run.end) assert.deepEqual(run.attrs, values[cursor++])
    }
    assert.equal(cursor, content.length)
  }
})

test('NotificationCenter takes a fresh observer snapshot for each nested post', t => {
  const {g, send, value, str, dict, block} = fixture(t)
  const center = send(g.object('NSNotificationCenter'), 'defaultCenter')
  const topic = str('nested'), sender = g.object('NSObject'), payload = dict({fixture:1})
  const add = pc => send(center, 'addObserverForName:object:queue:usingBlock:', topic, sender, 0, block(pc))
  const post = () => send(center, 'postNotificationName:object:userInfo:', topic, sender, payload)
  const first = add(101), second = add(102), events = []
  const call = g.call.bind(g)
  let entered = false
  g.call = (pc, regs, ...rest) => {
    if (pc < 101 || pc > 103) return call(pc, regs, ...rest)
    const note = value(regs[1])
    assert.deepEqual(note, {name:'nested', object:sender, userInfo:payload})
    events.push(pc)
    if (!entered) {
      entered = true
      send(center, 'removeObserver:', second)
      add(103)
      post()
    }
    return [0n]
  }
  post()
  assert.deepEqual(events, [101, 101, 103])
  send(center, 'removeObserver:name:object:', first, topic, sender)
  send(center, 'postNotificationName:object:', topic, 0)
  post()
  assert.deepEqual(events, [101, 101, 103, 103])
})

test('Timer waiters root stack-block copies, reject stale resumes and honor queued invalidation', t => {
  const {g, call, send, value, block} = fixture(t)
  const captured = g.alloc(16), original = block(g.image.base + 0x240, captured)
  g.put(captured, 0, 0)
  const cls = g.symbol('_OBJC_CLASS_$_NSTimer')
  const selector = g.cstring('scheduledTimerWithTimeInterval:repeats:block:')
  const timer = Number(call('_objc_msgSend', {0:cls, 1:selector, 2:1, 3:original, D0:doubleBits(1.5)})[0])
  const record = value(timer), waiter = record.waiter
  assert.notEqual(record.block, original)
  assert.deepEqual(waiter.roots, [timer, record.block])
  g.put(original + 16, 0)
  assert.equal(g.resume(waiter), true)
  assert.equal(g.resume(waiter), false)
  g.workQueue.shift()()
  assert.deepEqual([g.ptr(captured), g.ptr(captured + 8)], [1, timer])
  const next = record.waiter
  assert.notEqual(next, waiter)
  assert.equal(g.resume(next), true)
  send(timer, 'invalidate')
  g.workQueue.shift()()
  assert.equal(g.ptr(captured), 1)
  assert.equal(send(timer, 'isValid'), 0)
  assert.equal(record.block, 0)
  assert.equal(g.waiters.includes(next), false)
  assert.equal(g._timers.size, 0)
})

test('An undo handler can register a redo and restores its flag if the guest throws', t => {
  const {g, call, send} = fixture(t)
  const manager = g.object('NSUndoManager'), target = g.object('NSObject')
  const register = pc => call('_$sSo13NSUndoManagerC10FoundationE12registerUndo10withTarget7handleryx_yxctRlzClF',
    {0:target, 1:pc, 2:77, 20:manager})
  const original = g.call.bind(g)
  g.call = (pc, regs, ...rest) => {
    if (pc !== 101 && pc !== 102) return original(pc, regs, ...rest)
    assert.equal(regs[0], target)
    assert.equal(regs[20], 77)
    assert.equal(send(manager, pc === 101 ? 'isUndoing' : 'isRedoing'), 1)
    if (pc === 102) throw new Error('guest redo failed')
    register(102)
    return [0n]
  }
  register(101)
  send(manager, 'undo')
  assert.equal(send(manager, 'isUndoing'), 0)
  assert.equal(send(manager, 'canRedo'), 1)
  assert.throws(() => send(manager, 'redo'), /guest redo failed/)
  assert.equal(send(manager, 'isRedoing'), 0)
  assert.equal(send(manager, 'canRedo'), 0)
})

test('Regular expression callbacks count UTF-16 units and preserve the searched subrange origin', t => {
  const {g, send, objc, value, str, block} = fixture(t)
  const pattern = g.object('NSRegularExpression', /(🌲)|(a)/u)
  const text = str('xxa🌲a!')
  const events = [], run = g.call.bind(g)
  g.call = (pc, regs, ...rest) => {
    if (pc !== 199) return run(pc, regs, ...rest)
    const result = regs[1]
    events.push(objc(result, 'range').slice(0, 2))
    assert.equal(send(result, 'numberOfRanges'), 3)
    if (events.length === 2) {
      assert.deepEqual(objc(result, 'rangeAtIndex:', 2).slice(0, 2), [0x7fffffffffffffffn, 0n])
      g.put8(regs[3], 1)
    }
    return [0n]
  }
  const enumerate = 'enumerateMatchesInString:options:range:usingBlock:'
  send(pattern, enumerate, text, 0, 2, 4, block(199))
  assert.deepEqual(events, [[2n, 1n], [3n, 2n]])
  events.length = 0
  send(pattern, enumerate, text, 4, 1, 5, block(199))
  assert.deepEqual(events, [])
  assert.equal(value(send(pattern, 'stringByReplacingMatchesInString:options:range:withTemplate:',
    text, 0, 2, 3, str('[$&]'))), 'xx[a][🌲]a!')
})

test('URL edits preserve query and fragment while encoding individual path components', t => {
  const {g, call, send, value, slot, str} = fixture(t)
  const url = g.object('NSURL', 'https://EXAMPLE.invalid/a///b/?q=old%20value#frag')
  const normalized = send(url, 'standardizedFileURL')
  const path = 'a:b+c;d=e,@ /🦊.txt/'
  const next = send(normalized, 'URLByAppendingPathComponent:', str(path))
  assert.equal(value(next), 'https://example.invalid/a/b/a:b+c;d=e,@%20/%F0%9F%A6%8A.txt/?q=old%20value#frag')
  assert.equal(value(send(next, 'lastPathComponent')), '🦊.txt')
  assert.equal(value(send(next, 'pathExtension')), 'txt')
  const input = slot(normalized), [lo, hi] = g.pair(path)
  call('_$s10Foundation3URLV19appendPathComponentyySSF', {0:lo, 1:hi, 20:input})
  assert.equal(send(next, 'isEqual:', g.ptr(input)), 1)
  const noExtension = send(next, 'URLByDeletingPathExtension')
  assert.equal(value(send(noExtension, 'path')), '/a/b/a:b+c;d=e,@ /🦊')
  const hidden = g.object('NSURL', 'file:///guest/.profile')
  assert.equal(value(send(hidden, 'URLByDeletingPathExtension')), value(hidden))
  assert.equal(value(send(g.object('NSURL', 'file:///guest/%zz/a%20b'), 'path')), '/guest/%zz/a b')
})

test('File aliases share metadata and overwrite protection while recursive copies own separate bytes', t => {
  const {g, call, send, value, str, slot} = fixture(t)
  const manager = g.sharedObject('NSFileManager'), err = slot(0), isDir = slot(0)
  const raw = '/guest/Documents/Latest Draft', path = str(raw + '/note one.txt')
  const dir = g.object('NSURL', 'file:///guest/Documents/Latest%20Draft/')
  const url = g.object('NSURL', value(dir) + 'note%20one.txt')
  const original = Uint8Array.of(0, 255, 7, 11), data = g.object('NSData', original)
  assert.equal(send(manager, 'createFileAtPath:contents:attributes:', path, data, 0), 1)
  send(manager, 'createFileAtPath:contents:attributes:', str(raw + '/.hidden'), 0, 0)
  original.fill(0)
  assert.equal(send(manager, 'fileExistsAtPath:isDirectory:', dir, isDir), 1)
  assert.equal(g.byte(isDir), 1)
  const list = send(manager, 'contentsOfDirectoryAtURL:includingPropertiesForKeys:options:error:', dir, 0, 4, err)
  assert.deepEqual(value(list).map(value), [value(dir) + 'note one.txt'])
  const destination = slot(url)
  const write = '_$s10Foundation4DataV5write2to7optionsyAA3URLV_So20NSDataWritingOptionsVtKF'
  const [a, b] = g.dataPair(Uint8Array.of(1, 2, 3))
  const r = call(write, {0:destination, 1:2, 2:a, 3:b, 21:0})
  assert.equal(value(Number(r[8])).code, 516)
  assert.deepEqual(value(send(manager, 'contentsAtPath:', url)), Uint8Array.of(0, 255, 7, 11))
  const copy = str('/guest/Documents/Copy'), moved = str('/guest/Documents/Moved')
  assert.equal(send(manager, 'copyItemAtPath:toPath:error:', str(raw), copy, err), 1)
  const copiedKey = value(copy) + '/note one.txt'
  assert.notEqual(g.files.get(copiedKey), g.files.get(value(path)))
  g.fileDates.set(copiedKey, 123456)
  assert.equal(send(manager, 'moveItemAtPath:toPath:error:', copy, moved, err), 1)
  assert.equal(g.files.has(copiedKey), false)
  const item = str(value(moved) + '/note one.txt')
  assert.equal(value(send(manager, 'attributesOfItemAtPath:error:', item, err)).NSFileModificationDate.getTime(), 123456)
  assert.equal(send(manager, 'removeItemAtPath:error:', moved, err), 1)
  assert.equal(send(manager, 'fileExistsAtPath:', item), 0)
  assert.equal(send(manager, 'fileExistsAtPath:', url), 1)
  assert.equal(call(write, {0:destination, 1:0, 2:a, 3:b, 21:0})[8], 0n)
  assert.equal(g.files.has(value(path)), false)
  assert.equal(g.fileDates.has(value(path)), false)
  assert.deepEqual(value(send(manager, 'contentsAtPath:', path)), Uint8Array.of(1, 2, 3))
})

test('String file I/O honors indirect byte order and guest file handles append at the current offset', t => {
  const {g, call, send, value, str, slot} = fixture(t)
  const address = g.object('NSURL', 'file:///guest/tmp/i%20o.txt'), url = slot(address)
  const input = g.alloc(16), enc = slot(2415919360), out = slot(0)
  g.put(input, ...g.pair('A🌲'))
  const write = '_$sSy10FoundationE5write2to10atomically8encodingyAA3URLV_SbSSAAE8EncodingVtKF'
  const read = '_$sSS10FoundationE10contentsOf8encodingSSAA3URLVh_SSAAE8EncodingVtKcfC'
  call(write, {0:url, 1:1, 2:enc, 3:g.frameworkType('SS'), 20:input, 21:0})
  assert.deepEqual(g.files.get(value(address)), Uint8Array.of(0, 65, 0xd8, 0x3c, 0xdf, 0x32))
  const handle = send(g.object('NSFileHandle'), 'fileHandleForUpdatingURL:error:', address, 0)
  assert.equal(send(handle, 'seekToEndReturningOffset:error:', out, 0), 1)
  assert.equal(g.word(out), 6n)
  assert.equal(send(handle, 'writeData:error:', g.object('NSData', Uint8Array.of(0, 66)), 0), 1)
  assert.equal(send(handle, 'closeAndReturnError:', 0), 1)
  assert.equal(g.swiftString(...call(read, {0:url, 1:enc, 21:0})), 'A🌲B')
  const wrapper = send(g.object('NSFileWrapper'), 'initWithURL:options:error:', address, 0, 0)
  assert.equal(value(send(wrapper, 'filename')), 'i o.txt')
  const snapshot = value(send(wrapper, 'regularFileContents'))
  snapshot.fill(0)
  assert.equal(value(send(wrapper, 'regularFileContents'))[1], 65)
  const missing = slot(str('file:///guest/tmp/missing'))
  assert.equal(value(Number(call(read, {0:missing, 1:4, 21:0})[8])).code, 260)
})

test('SecItem aliases, legacy rows and conflicting updates stay local to one guest', t => {
  const legacy = ['["genp","fixture","first"]', Uint8Array.of(1)]
  const {g, call, value, dict, str, slot} = fixture(t, {storage:{keychain:[legacy, ['invalid', 42]]}})
  const result = slot(0)
  const item = (op, attrs, next) => BigInt.asIntN(64, call('_SecItem' + op,
    {0:dict(attrs), 1:next ? dict(next) : result})[0])
  const query = {class:'kSecClassGenericPassword', svce:str('fixture')}
  assert.equal(item('CopyMatching', query), 0n)
  value(g.ptr(result))[0] = 77
  assert.equal(legacy[1][0], 1)
  const row = {...query, acct:'second', v_Data:g.object('NSData', Uint8Array.of(2)), rank:3}
  assert.equal(item('Add', row), 0n)
  const before = structuredClone(g.keychain)
  assert.equal(item('Update', query, {acct:'collision'}), -25299n)
  assert.equal(item('Update', query, {v_Data:'bad'}), -50n)
  assert.deepEqual(g.keychain, before)
  assert.equal(item('Update', {...query, acct:'second'}, {srvr:'test.invalid', agrp:'group'}), 0n)
  assert.ok(g.keychain.has('["genp","fixture","second","test.invalid","group"]'))
  const all = {...query, m_Limit:'m_LimitAll', r_Attributes:true, r_Data:'kCFBooleanTrue'}
  assert.equal(item('CopyMatching', all), 0n)
  const rows = value(g.ptr(result)).map(value)
  assert.deepEqual(rows.map(row => [row.kSecAttrAccount, ...row.kSecValueData]), [['first', 1], ['second', 2]])
  assert.equal(rows[1].rank, 3)
  assert.equal(item('CopyMatching', {...query, r_Data:'kCFBooleanFalse'}), 0n)
  assert.equal(g.ptr(result), 0)
  assert.equal(item('Delete', query), 0n)
  assert.equal(item('CopyMatching', query), -25300n)
  assert.deepEqual([...g.keychain], [['invalid', 42]])
})

test('Sorted, pretty JSON handles shared nested values and null without mutating the source', t => {
  const {g, call} = fixture(t)
  const nested = {z:1, a:null, ['__proto__']:{k:7, b:false}}
  const doc = {z:null, items:[nested, null, nested], a:'a/b'}
  const sorted = {['__proto__']:{b:false, k:7}, a:null, z:1}
  const expected = {a:'a/b', items:[sorted, null, sorted], z:null}
  const encoder = g.object('JSONEncoder', {})
  g.encodable = () => doc
  const encoded = flags => {
    call('_$s10Foundation11JSONEncoderC16outputFormattingAC06OutputD0VvsTj', {0:flags, 20:encoder})
    const [lo, hi] = call('_$s10Foundation11JSONEncoderC6encodeyAA4DataVxKSERzlFTj', {20:encoder})
    return decode.decode(g.data(lo, hi))
  }
  assert.equal(encoded(3), JSON.stringify(expected, null, 2))
  assert.equal(encoded(0), JSON.stringify(doc))
  assert.deepEqual(Object.keys(nested), ['z', 'a', '__proto__'])
  assert.deepEqual(Object.keys(doc), ['z', 'items', 'a'])
})

test('Repeated C string and UUID imports publish exact byte counts and clear rejected UUIDs', t => {
  const {g, call} = fixture(t)
  const cString = '_$sSS11utf8CStrings15ContiguousArrayVys4Int8VGvg'
  for (const input of ['', 'A\0B', '日本語🍁', 'x'.repeat(66000)]) {
    const arr = Number(call(cString, g.pair(input))[0])
    const expected = bytes.encode(input + '\0')
    assert.equal(g.ptr(arr + 16), expected.length)
    assert.deepEqual(g.read(arr + 32, expected.length), expected)
  }
  const dest = g.alloc(24)
  const parse = s => {
    const [a, b] = g.pair(s)
    call('_$s10Foundation4UUIDV10uuidStringACSgSSh_tcfC', {0:a, 1:b, 8:dest})
    return [...g.read(dest, 17)]
  }
  assert.deepEqual(parse('00010203-0405-0607-0809-0A0b0C0d0E0f'), [...Array.from({length:16}, (_, i) => i), 0])
  assert.deepEqual(parse('00010203-0405-0607-0809-0A0b0C0d0E0x'), [...Array(16).fill(0), 1])
  assert.deepEqual(parse('00010203_0405-0607-0809-0A0b0C0d0E0f'), [...Array(16).fill(0), 1])
})
