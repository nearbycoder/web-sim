import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeArm64Disasm from '../runtime/wasm/arm64-disasm.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const wasmModuleFile = resolve(root, 'runtime/wasm/arm64-disasm.mjs')
const m = makeArm64Disasm({})
const enc = new TextEncoder()

const CLASS = {
  invalid: 0,
  branch: 1,
  branch_reg: 2,
  branch_cond: 3,
  data_imm: 4,
  data_reg: 5,
  csel: 6,
  load: 7,
  store: 8,
  load_pair: 9,
  store_pair: 10,
  system: 11,
}

test('arm64-disasm is a zero-import zero-unsafe Blood Wasm package', () => {
  const source = readFileSync(resolve(root, 'blood/arm64-disasm/src/lib.blood'), 'utf8')
  const abi = JSON.parse(readFileSync(resolve(root, 'blood/arm64-disasm/abi.json'), 'utf8'))
  assert.equal(abi.imports.length, 0)
  assert.ok(!/std\.Unsafe|\bextern\b/.test(source), 'package must stay zero-unsafe with no externs')
  assert.ok(!/\blet\s+mut\b/.test(source), 'package must not use let mut')
  const generated = readFileSync(wasmModuleFile, 'utf8')
  assert.match(generated, /"imports":\[\]/)
  assert.equal(m.blood, true)
  assert.equal(typeof m.disasm_insn, 'function')
  assert.equal(typeof m.insn_class, 'function')
  assert.equal(typeof m.branch_target, 'function')
  assert.equal(typeof m.uleb128, 'function')
  assert.equal(typeof m.sleb128, 'function')
  assert.equal(typeof m.macho_magic, 'function')
  assert.equal(typeof m.swift_demangle, 'function')
})

test('ARM64 branches, conditions, calls and system instructions decode', () => {
  const cases = [
    ['b forward', 0x14000002, 0x1000, 'b 0x1008', CLASS.branch, 0x1008],
    ['bl backward', 0x97ffffff, 0x1000, 'bl 0xffc', CLASS.branch, 0xffc],
    ['b.eq forward', 0x54000040, 0x1000, 'b.eq 0x1008', CLASS.branch_cond, 0x1008],
    ['b.eq backward', 0x54ffffe0, 0x1000, 'b.eq 0xffc', CLASS.branch_cond, 0xffc],
    ['cbz x0', 0xb4000040, 0x1000, 'cbz x0, 0x1008', CLASS.branch_cond, 0x1008],
    ['cbnz x1', 0xb5000041, 0x1000, 'cbnz x1, 0x1008', CLASS.branch_cond, 0x1008],
    ['tbz x2 #35', 0xb6180042, 0x1000, 'tbz x2, #35, 0x1008', CLASS.branch_cond, 0x1008],
    ['tbnz w3 #5', 0x37280043, 0x1000, 'tbnz w3, #5, 0x1008', CLASS.branch_cond, 0x1008],
    ['br x16', 0xd61f0200, 0x1000, 'br x16', CLASS.branch_reg, 0],
    ['blr x8', 0xd63f0100, 0x1000, 'blr x8', CLASS.branch_reg, 0],
    ['ret', 0xd65f03c0, 0x1000, 'ret', CLASS.branch_reg, 0],
    ['ret x19', 0xd65f0260, 0x1000, 'ret x19', CLASS.branch_reg, 0],
    ['nop', 0xd503201f, 0x1000, 'nop', CLASS.system, 0],
    ['svc #0x80', 0xd4001001, 0x1000, 'svc #0x80', CLASS.system, 0],
    ['brk #1', 0xd4200020, 0x1000, 'brk #0x1', CLASS.system, 0],
  ]
  for (const [label, word, pc, text, cls, target] of cases) {
    assert.equal(m.disasm_insn(word, pc), text, label)
    assert.equal(m.insn_class(word), cls, `${label} class`)
    assert.equal(m.branch_target(word, pc), target, `${label} target`)
    assert.equal(m.class_name(cls), m.class_name(m.insn_class(word)))
  }
  assert.equal(m.class_name(CLASS.system), 'system')
  assert.equal(m.class_name(CLASS.load_pair), 'load_pair')
  assert.equal(m.class_name(CLASS.invalid), 'invalid')
})

test('ARM64 data processing decodes ADRP+ADD, MOVZ/MOVK, logical and arithmetic forms', () => {
  const cases = [
    ['adrp x0, page+1', 0xb0000000, 0x100000000, 'adrp x0, 0x100001000', CLASS.data_imm],
    ['adrp x0, page+2', 0xd0000000, 0x100000000, 'adrp x0, 0x100002000', CLASS.data_imm],
    ['adr x0, pc', 0x10000000, 0x1000, 'adr x0, 0x1000', CLASS.data_imm],
    ['add x0, x1, #5', 0x91001420, 0x1000, 'add x0, x1, #0x5', CLASS.data_imm],
    ['sub x2, x3, #0x10', 0xd1004062, 0x1000, 'sub x2, x3, #0x10', CLASS.data_imm],
    ['add x0, x1, x2', 0x8b020020, 0x1000, 'add x0, x1, x2', CLASS.data_reg],
    ['adds x0, x1, x2', 0xab020020, 0x1000, 'adds x0, x1, x2', CLASS.data_reg],
    ['subs x0, x1, x2', 0xeb020020, 0x1000, 'subs x0, x1, x2', CLASS.data_reg],
    ['movz x0, #0x1234', 0xd2824680, 0x1000, 'movz x0, #0x1234', CLASS.data_imm],
    ['movk x0, #0xabcd, lsl #16', 0xf2b579a0, 0x1000, 'movk x0, #0xabcd, lsl #0x10', CLASS.data_imm],
    ['movn w1, #0', 0x12800001, 0x1000, 'movn w1, #0x0', CLASS.data_imm],
    ['and x0, x1, #0xff', 0x92401c20, 0x1000, 'and x0, x1, #0xff', CLASS.data_imm],
    ['orr x0, x1, x2', 0xaa020020, 0x1000, 'orr x0, x1, x2', CLASS.data_reg],
    ['eor w0, w1, w2', 0x4a020020, 0x1000, 'eor w0, w1, w2', CLASS.data_reg],
    ['lsl x0, x1, #3', 0xd37df020, 0x1000, 'lsl x0, x1, #3', CLASS.data_imm],
    ['lsr x0, x1, #3', 0xd343fc20, 0x1000, 'lsr x0, x1, #3', CLASS.data_imm],
    ['asr w0, w1, #4', 0x13047c20, 0x1000, 'asr w0, w1, #4', CLASS.data_imm],
    ['csel x0, x1, x2, eq', 0x9a820020, 0x1000, 'csel x0, x1, x2, eq', CLASS.csel],
    ['mul x0, x1, x2', 0x9b027c20, 0x1000, 'mul x0, x1, x2', CLASS.data_reg],
    ['udiv x0, x1, x2', 0x9ac20820, 0x1000, 'udiv x0, x1, x2', CLASS.data_reg],
    ['sdiv w0, w1, w2', 0x1ac20c20, 0x1000, 'sdiv w0, w1, w2', CLASS.data_reg],
  ]
  for (const [label, word, pc, text, cls] of cases) {
    assert.equal(m.disasm_insn(word, pc), text, label)
    assert.equal(m.insn_class(word), cls, `${label} class`)
    assert.equal(m.branch_target(word, pc), 0, `${label} is not a branch`)
  }
  // ADRP+ADD pair resolves a page-relative address exactly as runtime/ios/cpu.mjs does.
  const pc = 0x100000000
  assert.equal(m.disasm_insn(0xb0000000, pc), 'adrp x0, 0x100001000')
  assert.equal(m.disasm_insn(0x91001420, pc), 'add x0, x1, #0x5')
})

test('ARM64 loads and stores decode single, unscaled and pair forms', () => {
  const cases = [
    ['str x0, [x1, #8]', 0xf9000420, 0x1000, 'str x0, [x1, #0x8]', CLASS.store],
    ['ldr x0, [x1, #8]', 0xf9400420, 0x1000, 'ldr x0, [x1, #0x8]', CLASS.load],
    ['str w0, [sp, #4]', 0xb90007e0, 0x1000, 'str w0, [sp, #0x4]', CLASS.store],
    ['ldrb w0, [x1, #1]', 0x39400420, 0x1000, 'ldrb w0, [x1, #0x1]', CLASS.load],
    ['strb w0, [x1]', 0x39000020, 0x1000, 'strb w0, [x1]', CLASS.store],
    ['ldur x0, [x1, #-4]', 0xf85fc020, 0x1000, 'ldur x0, [x1, #-0x4]', CLASS.load],
    ['stur w0, [x1, #4]', 0xb8004020, 0x1000, 'stur w0, [x1, #0x4]', CLASS.store],
    ['stp x29, x30, [sp, #-16]!', 0xa9bf7bfd, 0x1000, 'stp x29, x30, [sp, #-0x10]!', CLASS.store_pair],
    ['ldp x29, x30, [sp], #16', 0xa8c17bfd, 0x1000, 'ldp x29, x30, [sp], #0x10', CLASS.load_pair],
    ['ldp x0, x1, [x2, #16]', 0xa9410440, 0x1000, 'ldp x0, x1, [x2, #0x10]', CLASS.load_pair],
    ['stp w0, w1, [sp, #-8]', 0x293f07e0, 0x1000, 'stp w0, w1, [sp, #-0x8]', CLASS.store_pair],
  ]
  for (const [label, word, pc, text, cls] of cases) {
    assert.equal(m.disasm_insn(word, pc), text, label)
    assert.equal(m.insn_class(word), cls, `${label} class`)
  }
  assert.equal(m.disasm_insn(0x00000000, 0x1000), '.word 0x00000000')
  assert.equal(m.insn_class(0x00000000), CLASS.invalid)
})

test('ULEB128 and SLEB128 decoders walk multi-byte values and report lengths', () => {
  const stream = new Uint8Array([
    0xe5, 0x8e, 0x26,       // ULEB128 624485 (0x98765)
    0x7f,                   // SLEB128 -1
    0xc0, 0xbb, 0x78,       // SLEB128 -123456
    0x00,                   // zero
  ])
  assert.equal(m.uleb128(stream, 0), 0x98765)
  assert.equal(m.uleb128_len(stream, 0), 3)
  assert.equal(m.uleb128(new Uint8Array([0x00, 0xe5, 0x8e, 0x26]), 1), 0x98765)
  assert.equal(m.uleb128_len(new Uint8Array([0x00, 0xe5, 0x8e, 0x26]), 1), 3)
  assert.equal(m.sleb128(stream, 3), -1)
  assert.equal(m.sleb128_bits(new Uint8Array([0x3f]), 0), 63)
  assert.equal(m.sleb128_bits(stream, 3), Number(BigInt.asUintN(64, -1n)))
  assert.equal(m.sleb128_len(stream, 3), 1)
  assert.equal(m.sleb128(stream, 4), -123456)
  assert.equal(m.sleb128_len(stream, 4), 3)
  assert.equal(m.sleb128(stream, 7), 0)
  assert.equal(m.sleb128_len(stream, 7), 1)

  const maxU = new Uint8Array([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01])
  assert.equal(m.uleb128_len(maxU, 0), 10)
  assert.equal(m.uleb128(maxU, 0), Number(0xffffffffffffffffn))
  assert.equal(m.uleb128_len(new Uint8Array([0x80]), 0), 0)
  assert.equal(m.sleb128_len(new Uint8Array([0x80]), 0), 0)
  assert.equal(m.uleb128_len(new Uint8Array([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01]), 0), 0)
  assert.equal(m.sleb128_len(stream, 99), 0)
  assert.equal(m.uleb128(stream, 99), 0)
  assert.equal(m.sleb128(stream, 99), 0)
  const sleb = new Uint8Array([0x80, 0x7f])
  assert.equal(m.sleb128(sleb, 0), -128)
  assert.equal(m.sleb128_len(sleb, 0), 2)
})

test('Mach-O scanner reads headers, load commands and ARM64 slices', () => {
  const fixture = thinMachO()
  assert.equal(m.macho_magic(fixture), 0xfeedfacf)
  assert.equal(m.macho_header_size(fixture), 32)
  assert.equal(m.macho_cpu_type(fixture), 0x0100000c)
  assert.equal(m.macho_file_type(fixture), 2)
  assert.equal(m.macho_ncmds(fixture), 4)
  assert.equal(m.macho_sizeofcmds(fixture), 160)
  assert.equal(m.macho_command_table_valid(fixture), true)

  assert.deepEqual(
    [0, 1, 2, 3].map(i => m.macho_load_command_offset(fixture, i)),
    [32, 104, 128, 176],
  )
  assert.deepEqual(
    [0, 1, 2, 3].map(i => m.macho_load_command(fixture, i)),
    [0x19, 0x80000028, 0x0c, 0x80000034],
  )
  assert.equal(m.macho_load_command(fixture, 4), 0)
  assert.equal(m.macho_load_command_offset(fixture, 4), 0)
  assert.equal(m.macho_find_command(fixture, 0x80000028), 104)
  assert.equal(m.macho_find_command(fixture, 0x80000034), 176)
  assert.equal(m.macho_find_command(fixture, 0x80000099), 0)
  assert.equal(m.macho_has_command(fixture, 0x0c), true)
  assert.equal(m.macho_has_command(fixture, 0x80000099), false)
  assert.equal(m.macho_command_count(fixture, 0x19), 1)
  assert.equal(m.macho_command_count(fixture, 0x34), 0)
  assert.equal(m.macho_command_name(0x19), 'LC_SEGMENT_64')
  assert.equal(m.macho_command_name(0x80000028), 'LC_MAIN')
  assert.equal(m.macho_command_name(0x0c), 'LC_LOAD_DYLIB')
  assert.equal(m.macho_command_name(0x80000034), 'LC_DYLD_CHAINED_FIXUPS')
  assert.equal(m.macho_command_name(0x1234), 'LC_UNKNOWN')
  assert.equal(m.macho_command_kind(0x19), 1)
  assert.equal(m.macho_command_kind(0x80000028), 2)
  assert.equal(m.macho_command_kind(0x0c), 3)
  assert.equal(m.macho_command_kind(0x80000034), 4)
  assert.equal(
    m.macho_summary(fixture),
    'Mach-O64 arm64 ncmds=4 segments=1 main=1 dylibs=1 fixups=1 valid=1',
  )

  // Truncated and malformed headers/commands are rejected without throwing.
  assert.equal(m.macho_magic(new Uint8Array(3)), 0)
  assert.equal(m.macho_header_size(new Uint8Array(3)), 0)
  assert.equal(m.macho_summary(new Uint8Array(3)), 'unknown')
  assert.equal(m.macho_ncmds(new Uint8Array(8)), 0)
  const truncated = fixture.slice(0, 140)
  assert.equal(m.macho_command_table_valid(truncated), false)
  assert.equal(m.macho_find_command(truncated, 0x80000028), 0)
  const badSize = fixture.slice()
  writeLE(badSize, 32 + 4, 4)
  assert.equal(m.macho_command_table_valid(badSize), false)
  assert.equal(m.macho_load_command(badSize, 1), 0)
  assert.equal(m.macho_has_command(badSize, 0x80000028), false)
})

test('Mach-O FAT32 and FAT64 scanners find ARM64 slices', () => {
  const fat32 = fatFixture(false)
  assert.equal(m.macho_magic(fat32), 0xcafebabe)
  assert.equal(m.macho_header_size(fat32), 8)
  assert.equal(m.macho_ncmds(fat32), 0)
  assert.equal(m.macho_fat_arch_count(fat32), 2)
  assert.equal(m.macho_fat_arch_cpu(fat32, 0), 0x01000007)
  assert.equal(m.macho_fat_arch_cpu(fat32, 1), 0x0100000c)
  assert.equal(m.macho_fat_arch_offset(fat32, 0), 0x100)
  assert.equal(m.macho_fat_arch_size(fat32, 0), 0x80)
  assert.equal(m.macho_fat_arm64_offset(fat32), 0x200)
  assert.equal(m.macho_fat_arm64_size(fat32), 0x100)
  assert.equal(m.macho_summary(fat32), 'FAT arches=2 arm64=0x200:0x100')

  const fat64 = fatFixture(true)
  assert.equal(m.macho_magic(fat64), 0xcafebabf)
  assert.equal(m.macho_fat_arch_count(fat64), 2)
  assert.equal(m.macho_fat_arch_cpu(fat64, 1), 0x0100000c)
  assert.equal(m.macho_fat_arch_offset(fat64, 1), 0x1000)
  assert.equal(m.macho_fat_arch_size(fat64, 1), 0x4000)
  assert.equal(m.macho_fat_arm64_offset(fat64), 0x1000)
  assert.equal(m.macho_fat_arm64_size(fat64), 0x4000)
  assert.equal(m.macho_summary(fat64), 'FAT64 arches=2 arm64=0x1000:0x4000')

  const noArm = new Uint8Array(0x100)
  const dv = new DataView(noArm.buffer)
  dv.setUint32(0, 0xcafebabe, false)
  dv.setUint32(4, 1, false)
  dv.setUint32(8, 0x01000007, false)
  dv.setUint32(12, 3, false)
  dv.setUint32(16, 0x40, false)
  dv.setUint32(20, 0x20, false)
  dv.setUint32(24, 12, false)
  assert.equal(m.macho_fat_arm64_offset(noArm), 0)
  assert.equal(m.macho_summary(noArm), 'FAT arches=1 arm64=none')
  assert.equal(m.macho_fat_arch_offset(fat32, 9), 0)
})

test('Swift mangled symbols extract module, type and function names', () => {
  const symbols = [
    [
      '_$s7SwiftUI4FontV9TextStyleO6system_6design6weightyA2C9TextStyleO_AC6DesignOSgAC6WeightVSgtFZ',
      'SwiftUI', 'Font.TextStyle', 'system', 2, 'SwiftUI.Font.TextStyle.system',
    ],
    [
      '_$s10Foundation4DataV15_RepresentationO6append10contentsOfySW_tF',
      'Foundation', 'Data._Representation', 'append', 2, 'Foundation.Data._Representation.append',
    ],
    [
      '_$sSS9repeating5countS2S_SitcfC',
      'Swift', 'String', 'repeating', 2, 'Swift.String.repeating',
    ],
    [
      '_$ss6HasherV5_hash4seed_S2i_s6UInt64VtFZ',
      'Swift', 'Hasher', '_hash', 2, 'Swift.Hasher._hash',
    ],
    [
      '_$sSo9WKWebViewC6WebKitE19callAsyncJavaScript_9arguments2in12contentWorldypSgSS_SDySSypGSo11WKFrameInfoCSgSo09WKContentL0CtYaKF',
      'WebKit', 'WKWebView', 'callAsyncJavaScript', 2, 'WebKit.WKWebView.callAsyncJavaScript',
    ],
    [
      '_$sSi10FoundationE19_bridgeToObjectiveCSo8NSNumberCyF',
      'Foundation', 'Int', '_bridgeToObjectiveC', 2, 'Foundation.Int._bridgeToObjectiveC',
    ],
    [
      '$s5MyApp3FooV3baryyF',
      'MyApp', 'Foo', 'bar', 2, 'MyApp.Foo.bar',
    ],
    [
      '_$s7SwiftUI4FontVMa',
      'SwiftUI', 'Font', '', 1, 'SwiftUI.Font',
    ],
    [
      '_$sSsySsxcSTRzSJ7ElementRtzlufC',
      'Swift', 'Substring', 'init', 2, 'Swift.Substring.init',
    ],
  ]
  for (const [symbol, module, type, fn, kind, demangled] of symbols) {
    const bytes = enc.encode(symbol)
    assert.equal(m.swift_is_symbol(bytes), true, symbol)
    assert.equal(m.swift_symbol_kind(bytes), kind, `${symbol} kind`)
    assert.equal(m.swift_module(bytes), module, `${symbol} module`)
    assert.equal(m.swift_type(bytes), type, `${symbol} type`)
    assert.equal(m.swift_function(bytes), fn, `${symbol} function`)
    assert.equal(m.swift_demangle(bytes), demangled, `${symbol} demangle`)
  }
  assert.equal(m.swift_is_symbol(enc.encode('main')), false)
  assert.equal(m.swift_symbol_kind(enc.encode('main')), 0)
  assert.equal(m.swift_module(enc.encode('main')), '')
  assert.equal(m.swift_type(enc.encode('main')), '')
  assert.equal(m.swift_function(enc.encode('main')), '')
  assert.equal(m.swift_demangle(enc.encode('main')), '')
  assert.equal(m.swift_is_symbol(enc.encode('_$s')), true)
  assert.equal(m.swift_symbol_kind(enc.encode('_$s')), 1)
})

function writeLE(bytes, at, value) {
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).setUint32(at, value >>> 0, true)
}

function thinMachO() {
  const segment = 72
  const main = 24
  const dylib = 48
  const fixups = 16
  const commands = segment + main + dylib + fixups
  const bytes = new Uint8Array(32 + commands)
  writeLE(bytes, 0, 0xfeedfacf)
  writeLE(bytes, 4, 0x0100000c)
  writeLE(bytes, 8, 0)
  writeLE(bytes, 12, 2)
  writeLE(bytes, 16, 4)
  writeLE(bytes, 20, commands)
  writeLE(bytes, 24, 0)
  writeLE(bytes, 28, 0)
  let p = 32
  writeLE(bytes, p, 0x19)
  writeLE(bytes, p + 4, segment)
  p += segment
  writeLE(bytes, p, 0x80000028)
  writeLE(bytes, p + 4, main)
  writeLE(bytes, p + 8, 0x1000)
  p += main
  writeLE(bytes, p, 0x0c)
  writeLE(bytes, p + 4, dylib)
  writeLE(bytes, p + 8, 24)
  writeLE(bytes, p + 12, 2)
  writeLE(bytes, p + 16, 0x10000)
  writeLE(bytes, p + 20, 0x10000)
  bytes.set(enc.encode('Example.dylib\0'), p + 24)
  p += dylib
  writeLE(bytes, p, 0x80000034)
  writeLE(bytes, p + 4, fixups)
  writeLE(bytes, p + 8, 0x2000)
  writeLE(bytes, p + 12, 28)
  return bytes
}

function fatFixture(wide) {
  const bytes = new Uint8Array(wide ? 0x5000 : 0x300)
  const dv = new DataView(bytes.buffer)
  dv.setUint32(0, wide ? 0xcafebabf : 0xcafebabe, false)
  dv.setUint32(4, 2, false)
  const stride = wide ? 32 : 20
  const first = 8
  const second = 8 + stride
  dv.setUint32(first, 0x01000007, false)
  dv.setUint32(first + 4, 3, false)
  dv.setUint32(second, 0x0100000c, false)
  dv.setUint32(second + 4, 0, false)
  if (wide) {
    dv.setBigUint64(first + 8, 0x80n, false)
    dv.setBigUint64(first + 16, 0x40n, false)
    dv.setBigUint64(second + 8, 0x1000n, false)
    dv.setBigUint64(second + 16, 0x4000n, false)
  } else {
    dv.setUint32(first + 8, 0x100, false)
    dv.setUint32(first + 12, 0x80, false)
    dv.setUint32(second + 8, 0x200, false)
    dv.setUint32(second + 12, 0x100, false)
  }
  dv.setUint32(first + (wide ? 24 : 16), 12, false)
  dv.setUint32(second + (wide ? 24 : 16), 14, false)
  return bytes
}
