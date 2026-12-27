import assert from 'node:assert/strict'
import test from 'node:test'
import makeArm64Disasm from '../runtime/wasm/arm64-disasm.mjs'
import makeCodec from '../runtime/wasm/ws-http-codec.mjs'
import makeCompareTool from '../runtime/wasm/compare-tool.mjs'
import makeSimUiCore from '../runtime/wasm/sim-ui-core.mjs'

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const U64_MAX = Number(0xffffffffffffffffn)

// Deterministic PRNG so every fuzz case is reproducible.
function makeRng(seed) {
  let state = seed >>> 0
  return function next() {
    state = (state + 0x6d2b79f5) | 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const randInt = (rng, n) => Math.floor(rng() * n)
const pick = (rng, list) => list[randInt(rng, list.length)]

function randBytes(rng, length) {
  const out = new Uint8Array(length)
  for (let i = 0; i < length; i++) out[i] = randInt(rng, 256)
  return out
}

function assertBytesEqual(actual, expected, message = '') {
  assert.equal(actual.length, expected.length, `${message} length`)
  for (let i = 0; i < actual.length; i++) {
    assert.equal(actual[i], expected[i], `${message} byte ${i}`)
  }
}

function close(actual, expected, epsilon = 1e-9, message = '') {
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `${message} expected ${expected}, got ${actual} (delta ${Math.abs(actual - expected)})`,
  )
}

function writeU32LE(bytes, off, value) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  view.setUint32(off, value >>> 0, true)
}

function writeU32BE(bytes, off, value) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  view.setUint32(off, value >>> 0, false)
}

function readText(ws, off, len) {
  return decoder.decode(ws.subarray(off, off + len))
}

// ---------------------------------------------------------------------------
// arm64-disasm
// ---------------------------------------------------------------------------

test('arm64-disasm fuzz: 1,000 random 32-bit words decode without traps into valid classes', t => {
  const disasm = makeArm64Disasm({})
  const rng = makeRng(0x9e3779b1)
  const classNames = [
    'invalid', 'branch', 'branch_reg', 'branch_cond', 'data_imm', 'data_reg',
    'csel', 'load', 'store', 'load_pair', 'store_pair', 'system',
  ]
  const counts = new Array(12).fill(0)
  let total = 0
  let branchTargets = 0

  for (let i = 0; i < 1000; i++) {
    let word
    if (i === 0) word = 0
    else if (i === 1) word = 0xffffffff
    else if (i === 2) word = 0xd503201f
    else if (i === 3) word = 0x14000000
    else word = randInt(rng, 0x100000000) >>> 0
    const pc = (0x1000 + randInt(rng, 0x00ffffff)) >>> 0

    // Direct calls: any Wasm trap would fail the test.
    const text = disasm.disasm_insn(word, pc)
    const cls = Number(disasm.insn_class(word))
    const name = disasm.class_name(cls)
    const target = Number(disasm.branch_target(word, pc))

    assert.ok(Number.isInteger(cls) && cls >= 0 && cls < 12, `word 0x${word.toString(16)} class ${cls}`)
    counts[cls] += 1
    assert.equal(name, classNames[cls], `class name for word 0x${word.toString(16)}`)
    assert.equal(typeof text, 'string')
    assert.ok(text.length > 0, `empty disassembly for 0x${word.toString(16)}`)
    assert.match(text, /^[\x20-\x7e]+$/, `non-printable disassembly ${JSON.stringify(text)}`)
    if (cls === 0) {
      assert.equal(text, `.word 0x${word.toString(16).padStart(8, '0')}`)
    } else {
      assert.ok(!text.startsWith('.word '), `valid class ${name} fell back to .word`)
    }
    assert.ok(Number.isFinite(target), `non-finite branch target for 0x${word.toString(16)}`)
    if (cls === 1 || cls === 3) {
      branchTargets++
    } else {
      assert.equal(target, 0, `non-branch class ${name} returned target ${target}`)
    }
    total++
  }

  assert.equal(total, 1000)
  assert.equal(counts.reduce((a, b) => a + b, 0), 1000)
  assert.ok(branchTargets > 0, 'fuzz corpus should include direct branches')
  assert.ok(counts[0] > 0 && counts.reduce((a, b) => a + b, 0) === 1000)
  t.diagnostic(`arm64-disasm fuzz words=${total} classes=${counts.join('/')}`)
})

function encodeUleb(value) {
  let v = BigInt(value)
  const out = []
  do {
    let b = Number(v & 0x7fn)
    v >>= 7n
    if (v !== 0n) b |= 0x80
    out.push(b)
  } while (v !== 0n)
  return Uint8Array.from(out)
}

function encodeSleb(value) {
  let v = BigInt(value)
  const out = []
  for (;;) {
    let b = Number(v & 0x7fn)
    v >>= 7n
    const sign = (b & 0x40) !== 0
    if ((v === 0n && !sign) || (v === -1n && sign)) {
      out.push(b)
      break
    }
    out.push(b | 0x80)
  }
  return Uint8Array.from(out)
}

test('arm64-disasm ULEB128/SLEB128 round-trip across power-of-two boundaries and offsets', t => {
  const disasm = makeArm64Disasm({})

  const ulebValues = new Set([0n, 1n, 2n, 63n, 64n, 127n, 128n, 255n, 256n, (1n << 64n) - 1n, (1n << 64n) - 2n])
  for (let k = 1n; k <= 63n; k++) {
    const p = 1n << k
    for (const d of [-1n, 0n, 1n]) {
      const v = p + d
      if (v >= 0n && v < (1n << 64n)) ulebValues.add(v)
    }
  }
  let ulebCases = 0
  for (const value of ulebValues) {
    const encoded = encodeUleb(value)
    assert.ok(encoded.length >= 1 && encoded.length <= 10, `ULEB length ${encoded.length} for ${value}`)
    assert.equal(encoded[encoded.length - 1] & 0x80, 0)
    const prefix = 3
    const buf = new Uint8Array(prefix + encoded.length + 2)
    buf.set([0xaa, 0xbb, 0xcc], 0)
    buf.set(encoded, prefix)
    buf[buf.length - 1] = 0x55
    assert.equal(disasm.uleb128(buf, prefix), Number(value), `uleb128 ${value}`)
    assert.equal(disasm.uleb128_decode(buf, prefix), Number(value), `uleb128_decode ${value}`)
    assert.equal(Number(disasm.uleb128_len(buf, prefix)), encoded.length, `uleb128_len ${value}`)
    assert.equal(disasm.uleb128(buf, buf.length), 0)
    assert.equal(Number(disasm.uleb128_len(buf, buf.length)), 0)
    ulebCases++
  }
  assert.equal(disasm.uleb128(new Uint8Array(0), 0), 0)
  assert.equal(Number(disasm.uleb128_len(new Uint8Array(0), 0)), 0)
  assert.equal(Number(disasm.uleb128_len(new Uint8Array([0x80]), 0)), 0)
  assert.equal(Number(disasm.uleb128_len(new Uint8Array([0x80, 0x81, 0x82]), 0)), 0)

  const slebValues = new Set([
    0n, 1n, -1n, 2n, -2n, 63n, 64n, -64n, -65n, 127n, 128n, -128n, -129n,
    (1n << 63n) - 1n, -(1n << 63n),
  ])
  for (let k = 1n; k <= 62n; k++) {
    const p = 1n << k
    for (const v of [p - 1n, p, p + 1n, -p, -p - 1n, -(p - 1n)]) {
      if (v >= -(1n << 63n) && v <= (1n << 63n) - 1n) slebValues.add(v)
    }
  }
  let slebCases = 0
  for (const value of slebValues) {
    const encoded = encodeSleb(value)
    assert.ok(encoded.length >= 1 && encoded.length <= 10, `SLEB length ${encoded.length} for ${value}`)
    assert.equal(encoded[encoded.length - 1] & 0x80, 0)
    const prefix = 2
    const buf = new Uint8Array(prefix + encoded.length + 1)
    buf.set([0x7f, 0x80], 0)
    buf.set(encoded, prefix)
    buf[buf.length - 1] = 0x3f
    assert.equal(disasm.sleb128(buf, prefix), Number(value), `sleb128 ${value}`)
    assert.equal(disasm.sleb128_decode(buf, prefix), Number(value), `sleb128_decode ${value}`)
    assert.equal(
      disasm.sleb128_bits(buf, prefix),
      Number(BigInt.asUintN(64, value)),
      `sleb128_bits ${value}`,
    )
    assert.equal(Number(disasm.sleb128_len(buf, prefix)), encoded.length, `sleb128_len ${value}`)
    assert.equal(disasm.sleb128(buf, buf.length), 0)
    assert.equal(Number(disasm.sleb128_len(buf, buf.length)), 0)
    slebCases++
  }
  assert.equal(disasm.sleb128(new Uint8Array(0), 0), 0)
  assert.equal(Number(disasm.sleb128_len(new Uint8Array(0), 0)), 0)
  assert.equal(Number(disasm.sleb128_len(new Uint8Array([0x80]), 0)), 0)
  assert.equal(Number(disasm.sleb128_len(new Uint8Array([0x80, 0x81]), 0)), 0)
  t.diagnostic(`arm64-disasm LEB128 uleb=${ulebCases} sleb=${slebCases}`)
})

function thinMachO({ magic = 0xfeedfacf, cpu = 0x0100000c, fileType = 2, ncmds = 0, sizeofcmds = 0, commands = [] }) {
  const bodyLength = commands.reduce((sum, cmd) => sum + cmd.length, 0)
  const bytes = new Uint8Array(32 + bodyLength)
  writeU32LE(bytes, 0, magic)
  writeU32LE(bytes, 4, cpu)
  writeU32LE(bytes, 8, 0)
  writeU32LE(bytes, 12, fileType)
  writeU32LE(bytes, 16, ncmds)
  writeU32LE(bytes, 20, sizeofcmds)
  writeU32LE(bytes, 24, 0)
  writeU32LE(bytes, 28, 0)
  let at = 32
  for (const cmd of commands) {
    bytes.set(cmd, at)
    at += cmd.length
  }
  return bytes
}

function machoCommand(cmd, size, payload = []) {
  const bytes = new Uint8Array(Math.max(size, 8))
  writeU32LE(bytes, 0, cmd)
  writeU32LE(bytes, 4, size)
  for (let i = 0; i < payload.length && i + 8 < bytes.length; i++) bytes[8 + i] = payload[i]
  return bytes
}

test('arm64-disasm rejects malformed and truncated Mach-O headers without trapping', t => {
  const disasm = makeArm64Disasm({})
  let malformedCases = 0

  const assertUnknownMachO = (bytes, label) => {
    assert.equal(disasm.macho_magic(bytes), 0, label)
    assert.equal(disasm.macho_header_size(bytes), 0, label)
    assert.equal(disasm.macho_cpu_type(bytes), 0, label)
    assert.equal(disasm.macho_file_type(bytes), 0, label)
    assert.equal(disasm.macho_ncmds(bytes), 0, label)
    assert.equal(disasm.macho_sizeofcmds(bytes), 0, label)
    assert.equal(disasm.macho_load_command(bytes, 0), 0, label)
    assert.equal(disasm.macho_load_command_offset(bytes, 0), 0, label)
    assert.equal(disasm.macho_find_command(bytes, 0x19), 0, label)
    assert.equal(disasm.macho_has_command(bytes, 0x19), false, label)
    assert.equal(disasm.macho_command_count(bytes, 0x19), 0, label)
    assert.equal(disasm.macho_command_table_valid(bytes), false, label)
    assert.equal(disasm.macho_fat_arch_count(bytes), 0, label)
    assert.equal(disasm.macho_fat_arch_cpu(bytes, 0), 0, label)
    assert.equal(disasm.macho_fat_arm64_offset(bytes), 0, label)
    assert.equal(disasm.macho_fat_arm64_size(bytes), 0, label)
    assert.equal(disasm.macho_summary(bytes), 'unknown', label)
  }

  // Short inputs: fewer than four bytes cannot carry any magic.
  for (let len = 0; len < 4; len++) {
    assertUnknownMachO(new Uint8Array(len), `short ${len}`)
    malformedCases++
  }

  // Random non-Mach-O byte buffers.
  const rng = makeRng(0xbadc0de)
  for (let i = 0; i < 24; i++) {
    const bytes = randBytes(rng, 4 + randInt(rng, 80))
    writeU32BE(bytes, 0, 0x12345678)
    assertUnknownMachO(bytes, `invalid magic ${i}`)
    malformedCases++
  }

  // Truncated thin64 header/commands.
  const headerOnly = thinMachO({ ncmds: 4, sizeofcmds: 160 })
  assert.equal(disasm.macho_magic(headerOnly), 0xfeedfacf)
  assert.equal(disasm.macho_header_size(headerOnly), 32)
  assert.equal(disasm.macho_cpu_type(headerOnly), 0x0100000c)
  assert.equal(disasm.macho_file_type(headerOnly), 2)
  assert.equal(disasm.macho_ncmds(headerOnly), 4)
  assert.equal(disasm.macho_sizeofcmds(headerOnly), 160)
  assert.equal(disasm.macho_command_table_valid(headerOnly), false)
  assert.equal(disasm.macho_load_command(headerOnly, 0), 0)
  assert.equal(disasm.macho_find_command(headerOnly, 0x19), 0)
  assert.equal(disasm.macho_has_command(headerOnly, 0x19), false)
  assert.equal(disasm.macho_command_count(headerOnly, 0x19), 0)
  assert.match(disasm.macho_summary(headerOnly), /Mach-O64 arm64 ncmds=4 .*valid=0/)
  malformedCases++

  // Header count / sizeofcmds bounds and wrapping sizes.
  const tooManyCommands = thinMachO({ ncmds: 0xffffffff, sizeofcmds: 8, commands: [machoCommand(0x19, 8)] })
  assert.equal(disasm.macho_command_table_valid(tooManyCommands), false)
  assert.equal(disasm.macho_load_command(tooManyCommands, 0), 0)
  assert.equal(disasm.macho_find_command(tooManyCommands, 0x19), 0)
  malformedCases++

  const hugeCommands = thinMachO({ ncmds: 1, sizeofcmds: 0xffffffff, commands: [machoCommand(0x19, 8)] })
  assert.equal(disasm.macho_command_table_valid(hugeCommands), false)
  assert.equal(disasm.macho_load_command(hugeCommands, 0), 0)
  assert.equal(disasm.macho_find_command(hugeCommands, 0x19), 0)
  malformedCases++

  // Invalid load-command sizes (<8, zero and extending past table).
  for (const badSize of [0, 4, 7, 12]) {
    const bytes = thinMachO({ ncmds: 1, sizeofcmds: 8, commands: [machoCommand(0x19, badSize)] })
    assert.equal(disasm.macho_command_table_valid(bytes), false, `cmdsize ${badSize}`)
    assert.equal(disasm.macho_load_command(bytes, 0), 0, `cmdsize ${badSize}`)
    assert.equal(disasm.macho_find_command(bytes, 0x19), 0, `cmdsize ${badSize}`)
    assert.equal(disasm.macho_has_command(bytes, 0x19), false, `cmdsize ${badSize}`)
    assert.equal(disasm.macho_command_count(bytes, 0x19), 0, `cmdsize ${badSize}`)
    assert.match(disasm.macho_summary(bytes), /valid=0$/, `cmdsize ${badSize}`)
    malformedCases++
  }

  // Count says two commands but only one is present.
  const countMismatch = thinMachO({ ncmds: 2, sizeofcmds: 8, commands: [machoCommand(0x19, 8)] })
  assert.equal(disasm.macho_command_table_valid(countMismatch), false)
  assert.equal(disasm.macho_load_command(countMismatch, 1), 0)
  assert.match(disasm.macho_summary(countMismatch), /valid=0$/)
  malformedCases++

  // Zero command id inside an otherwise-sized command must not yield a command.
  const zeroCommand = thinMachO({ ncmds: 1, sizeofcmds: 8, commands: [machoCommand(0, 8)] })
  assert.equal(disasm.macho_load_command(zeroCommand, 0), 0)
  assert.equal(disasm.macho_load_command_offset(zeroCommand, 0), 0)
  malformedCases++

  // 32-bit thin header (28-byte header) with no command bytes.
  const thin32 = new Uint8Array(28)
  writeU32LE(thin32, 0, 0xfeedface)
  writeU32LE(thin32, 4, 12)
  writeU32LE(thin32, 12, 2)
  writeU32LE(thin32, 16, 1)
  writeU32LE(thin32, 20, 8)
  assert.equal(disasm.macho_magic(thin32), 0xfeedface)
  assert.equal(disasm.macho_header_size(thin32), 28)
  assert.equal(disasm.macho_command_table_valid(thin32), false)
  assert.equal(disasm.macho_load_command(thin32, 0), 0)
  malformedCases++

  // Malformed FAT32 / FAT64 headers and arch tables.
  const fatTruncated = new Uint8Array(8)
  writeU32BE(fatTruncated, 0, 0xcafebabe)
  writeU32BE(fatTruncated, 4, 2)
  assert.equal(disasm.macho_magic(fatTruncated), 0xcafebabe)
  assert.equal(disasm.macho_header_size(fatTruncated), 8)
  assert.equal(disasm.macho_fat_arch_count(fatTruncated), 2)
  assert.equal(disasm.macho_fat_arch_cpu(fatTruncated, 0), 0)
  assert.equal(disasm.macho_fat_arch_offset(fatTruncated, 0), 0)
  assert.equal(disasm.macho_fat_arch_size(fatTruncated, 0), 0)
  assert.equal(disasm.macho_fat_arm64_offset(fatTruncated), 0)
  assert.equal(disasm.macho_fat_arm64_size(fatTruncated), 0)
  assert.match(disasm.macho_summary(fatTruncated), /^FAT arches=2 arm64=none$/)
  malformedCases++

  const fatHugeCount = new Uint8Array(8)
  writeU32BE(fatHugeCount, 0, 0xcafebabe)
  writeU32BE(fatHugeCount, 4, 0xffffffff)
  assert.equal(disasm.macho_fat_arch_count(fatHugeCount), 0xffffffff)
  assert.equal(disasm.macho_fat_arch_cpu(fatHugeCount, 0), 0)
  assert.equal(disasm.macho_fat_arch_offset(fatHugeCount, 0), 0)
  assert.equal(disasm.macho_fat_arm64_offset(fatHugeCount), 0)
  assert.match(disasm.macho_summary(fatHugeCount), /arm64=none$/)
  malformedCases++

  const fat64Truncated = new Uint8Array(20)
  writeU32BE(fat64Truncated, 0, 0xcafebabf)
  writeU32BE(fat64Truncated, 4, 1)
  assert.equal(disasm.macho_magic(fat64Truncated), 0xcafebabf)
  assert.equal(disasm.macho_header_size(fat64Truncated), 8)
  assert.equal(disasm.macho_fat_arch_count(fat64Truncated), 1)
  assert.equal(disasm.macho_fat_arch_cpu(fat64Truncated, 0), 0)
  assert.equal(disasm.macho_fat_arm64_offset(fat64Truncated), 0)
  assert.match(disasm.macho_summary(fat64Truncated), /^FAT64 arches=1 arm64=none$/)
  malformedCases++

  assert.ok(malformedCases >= 40)
  t.diagnostic(`arm64-disasm malformed Mach-O cases=${malformedCases}`)
})

// ---------------------------------------------------------------------------
// ws-http-codec
// ---------------------------------------------------------------------------

const CELL_ERROR = 0
const CELL_HTTP_STATUS = 16
const CELL_HTTP_METHOD_OFF = 17
const CELL_HTTP_METHOD_LEN = 18
const CELL_HTTP_TARGET_OFF = 19
const CELL_HTTP_TARGET_LEN = 20
const CELL_HTTP_PATH_OFF = 21
const CELL_HTTP_PATH_LEN = 22
const CELL_HTTP_QUERY_OFF = 23
const CELL_HTTP_QUERY_LEN = 24
const CELL_HTTP_VERSION_MAJOR = 27
const CELL_HTTP_VERSION_MINOR = 28
const CELL_HTTP_REASON_OFF = 29
const CELL_HTTP_REASON_LEN = 30
const CELL_HTTP_HEADER_COUNT = 31
const CELL_HTTP_BODY_OFF = 32
const CELL_HTTP_BODY_LEN = 33
const CELL_HTTP_CONTENT_LENGTH = 34
const CELL_HTTP_FLAGS = 36
const CELL_WS_FIN = 48
const CELL_WS_RSV1 = 49
const CELL_WS_OPCODE = 52
const CELL_WS_MASKED = 53
const CELL_WS_MASK_KEY = 54
const CELL_WS_PAYLOAD_LEN = 55
const CELL_WS_HEADER_LEN = 56
const CELL_WS_PAYLOAD_OFF = 57
const CELL_WS_FRAME_LEN = 58
const CELL_URL_PORT = 86
const CELL_URL_FLAGS = 93

const ERR_TRUNCATED = 2
const ERR_OUTPUT = 5
const ERR_PERCENT = 7
const ERR_URL = 8
const ERR_PATH = 9
const ERR_WS = 10
const ERR_HTTP = 11

const codec = makeCodec({})
const INPUT = codec.input_base()
const OUTPUT = codec.output_base()

function wsWrite(offset, data) {
  const bytes = typeof data === 'string' ? encoder.encode(data) : data
  codec.bytes.set(bytes, offset)
  return bytes.length
}

function wsRead(offset, length) {
  return codec.bytes.slice(offset, offset + length)
}

function concatBytes(...pieces) {
  let total = 0
  for (const piece of pieces) total += piece.length
  const out = new Uint8Array(total)
  let at = 0
  for (const piece of pieces) {
    out.set(piece, at)
    at += piece.length
  }
  return out
}

function chunkedWireRef(data, chunkSize) {
  const bytes = typeof data === 'string' ? encoder.encode(data) : data
  if (bytes.length === 0) return encoder.encode('0\r\n\r\n')
  const step = chunkSize > 0 ? chunkSize : bytes.length
  const pieces = []
  for (let at = 0; at < bytes.length; at += step) {
    const chunk = bytes.subarray(at, Math.min(bytes.length, at + step))
    pieces.push(encoder.encode(`${chunk.length.toString(16)}\r\n`))
    pieces.push(chunk)
    pieces.push(encoder.encode('\r\n'))
  }
  pieces.push(encoder.encode('0\r\n\r\n'))
  return concatBytes(...pieces)
}

function randomText(rng, minLength, maxLength, alphabet) {
  const length = minLength + randInt(rng, maxLength - minLength + 1)
  let out = ''
  for (let i = 0; i < length; i++) out += alphabet[randInt(rng, alphabet.length)]
  return out
}

const TOKEN_ALPHA = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
const PATH_ALPHA = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_'
const VALUE_ALPHA = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.:/=,+*@'
const REASON_ALPHA = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_ '

function randomPhrase(rng, maxWords, alphabet) {
  const count = 1 + randInt(rng, maxWords)
  const parts = []
  for (let i = 0; i < count; i++) parts.push(randomText(rng, 1, 8, alphabet))
  return parts.join(' ').trim()
}

function mutateAsciiCase(rng, text) {
  let out = ''
  for (const ch of text) {
    out += rng() < 0.5 ? ch.toUpperCase() : ch.toLowerCase()
  }
  return out
}

function metaText(ws, offCell, lenCell) {
  const off = Number(ws.meta(offCell))
  const len = Number(ws.meta(lenCell))
  return readText(ws.bytes, off, len)
}

test('ws-http-codec fuzz: 200 randomized HTTP/1.1 requests and responses parse accurately', t => {
  const rng = makeRng(0x48545450)
  const methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'TRACE']
  const versions = ['1.1', '1.0']
  const headerOutName = OUTPUT + 6_000_000
  const headerOutValue = OUTPUT + 6_001_000
  const headerGetName = OUTPUT + 6_010_000
  const headerGetValue = OUTPUT + 6_011_000
  const bodyOut = OUTPUT + 6_100_000
  let requestCases = 0
  let responseCases = 0
  let chunkedCases = 0

  const verifyHeaders = headers => {
    assert.equal(Number(codec.http_header_count()), headers.length)
    for (let h = 0; h < headers.length; h++) {
      const nameLen = Number(codec.http_header_name(h, headerOutName, 512))
      assert.equal(Number(codec.last_error()), 0)
      assert.equal(readText(codec.bytes, headerOutName, nameLen), headers[h].name)
      const valueLen = Number(codec.http_header_value(h, headerOutValue, 2048))
      assert.equal(Number(codec.last_error()), 0)
      assert.equal(readText(codec.bytes, headerOutValue, valueLen), headers[h].value)
    }
    const chosen = headers[randInt(rng, headers.length)]
    const mutated = mutateAsciiCase(rng, chosen.name)
    wsWrite(headerGetName, mutated)
    const gotLen = Number(codec.http_header_get(headerGetName, mutated.length, headerGetValue, 2048))
    assert.notEqual(gotLen, U64_MAX)
    assert.equal(Number(codec.last_error()), 0)
    assert.equal(readText(codec.bytes, headerGetValue, gotLen), chosen.value)
  }

  const checkBody = (wireBody, expectedBody, chunked) => {
    const bodyOff = Number(codec.meta(CELL_HTTP_BODY_OFF))
    const bodyLen = Number(codec.meta(CELL_HTTP_BODY_LEN))
    assert.equal(bodyLen, wireBody.length)
    const flags = Number(codec.meta(CELL_HTTP_FLAGS))
    if (chunked) {
      assert.equal(flags & 1, 1)
      chunkedCases++
    } else {
      assert.equal(flags & 1, 0)
      assert.equal(flags & 2, 2)
      assert.equal(Number(codec.meta(CELL_HTTP_CONTENT_LENGTH)), expectedBody.length)
    }
    const decLen = Number(codec.http_body_decode(bodyOff, bodyLen, bodyOut, 8192))
    assert.equal(Number(codec.last_error()), 0)
    assert.equal(decLen, expectedBody.length)
    assertBytesEqual(codec.bytes.subarray(bodyOut, bodyOut + decLen), expectedBody)
  }

  for (let i = 0; i < 200; i++) {
    const isRequest = i % 2 === 0
    const version = pick(rng, versions)
    const [major, minor] = version.split('.').map(Number)
    const headers = []
    let wireBody
    let expectedBody
    let headText

    if (isRequest) {
      const method = pick(rng, methods)
      const segs = []
      const segCount = 1 + randInt(rng, 3)
      for (let s = 0; s < segCount; s++) segs.push(randomText(rng, 1, 10, PATH_ALPHA))
      const path = `/${segs.join('/')}`
      const hasQuery = rng() < 0.65
      let query = ''
      if (hasQuery) {
        const pairCount = randInt(rng, 3)
        const pairs = []
        for (let q = 0; q < pairCount; q++) {
          pairs.push(`${randomText(rng, 1, 6, PATH_ALPHA)}=${randomText(rng, 0, 8, PATH_ALPHA)}`)
        }
        query = pairs.join('&')
      }
      const target = path + (hasQuery ? `?${query}` : '')
      expectedBody = randBytes(rng, randInt(rng, 80))
      headers.push({ name: 'Host', value: `host-${randomText(rng, 1, 8, TOKEN_ALPHA.toLowerCase())}.test` })
      const extra = randInt(rng, 4)
      for (let h = 0; h < extra; h++) {
        headers.push({
          name: `X-Fuzz-${i}-${h}-${randomText(rng, 1, 4, TOKEN_ALPHA)}`,
          value: randomPhrase(rng, 2, VALUE_ALPHA),
        })
      }
      const chunked = rng() < 0.25
      if (chunked) {
        headers.push({ name: 'Transfer-Encoding', value: 'chunked' })
        wireBody = chunkedWireRef(expectedBody, 1 + randInt(rng, 17))
      } else {
        headers.push({ name: 'Content-Length', value: String(expectedBody.length) })
        wireBody = expectedBody
      }
      headText = `${method} ${target} HTTP/${version}\r\n` +
        headers.map(h => `${h.name}: ${h.value}\r\n`).join('') + '\r\n'
      const headBytes = encoder.encode(headText)
      const requestBytes = concatBytes(headBytes, wireBody)
      wsWrite(INPUT, requestBytes)
      const consumed = Number(codec.http_parse_request(INPUT, requestBytes.length))
      assert.notEqual(consumed, U64_MAX, `request ${i}`)
      assert.equal(Number(codec.last_error()), 0, `request ${i}`)
      assert.equal(consumed, headBytes.length, `request ${i} consumed`)
      assert.equal(Number(codec.meta(CELL_HTTP_STATUS)), 0)
      const methodOff = Number(codec.meta(CELL_HTTP_METHOD_OFF))
      const methodLen = Number(codec.meta(CELL_HTTP_METHOD_LEN))
      assert.equal(readText(codec.bytes, methodOff, methodLen), method, `request ${i} method`)
      const targetLen = Number(codec.meta(CELL_HTTP_TARGET_LEN))
      const targetOff = Number(codec.meta(CELL_HTTP_TARGET_OFF))
      assert.equal(readText(codec.bytes, targetOff, targetLen), target, `request ${i} target`)
      assert.equal(metaText(codec, CELL_HTTP_PATH_OFF, CELL_HTTP_PATH_LEN), path, `request ${i} path`)
      assert.equal(metaText(codec, CELL_HTTP_QUERY_OFF, CELL_HTTP_QUERY_LEN), query, `request ${i} query`)
      assert.equal(Number(codec.meta(CELL_HTTP_VERSION_MAJOR)), major)
      assert.equal(Number(codec.meta(CELL_HTTP_VERSION_MINOR)), minor)
      const bodyOff = Number(codec.meta(CELL_HTTP_BODY_OFF))
      assert.equal(bodyOff, INPUT + consumed)
      verifyHeaders(headers)
      checkBody(wireBody, expectedBody, chunked)
      requestCases++
    } else {
      const status = 100 + randInt(rng, 900)
      const reason = rng() < 0.15 ? '' : randomPhrase(rng, 2, REASON_ALPHA)
      expectedBody = randBytes(rng, randInt(rng, 100))
      const extra = randInt(rng, 4)
      for (let h = 0; h < extra; h++) {
        headers.push({
          name: `X-Fuzz-Resp-${i}-${h}-${randomText(rng, 1, 4, TOKEN_ALPHA)}`,
          value: randomPhrase(rng, 2, VALUE_ALPHA),
        })
      }
      const chunked = i % 7 === 0
      if (chunked) {
        headers.push({ name: 'Transfer-Encoding', value: 'chunked' })
        wireBody = chunkedWireRef(expectedBody, 1 + randInt(rng, 19))
      } else {
        headers.push({ name: 'Content-Length', value: String(expectedBody.length) })
        wireBody = expectedBody
      }
      const statusLine = `HTTP/${version} ${status}${reason ? ` ${reason}` : ''}`
      headText = `${statusLine}\r\n` +
        headers.map(h => `${h.name}: ${h.value}\r\n`).join('') + '\r\n'
      const headBytes = encoder.encode(headText)
      const responseBytes = concatBytes(headBytes, wireBody)
      wsWrite(INPUT, responseBytes)
      const consumed = Number(codec.http_parse_response(INPUT, responseBytes.length))
      assert.notEqual(consumed, U64_MAX, `response ${i}`)
      assert.equal(Number(codec.last_error()), 0, `response ${i}`)
      assert.equal(consumed, headBytes.length, `response ${i} consumed`)
      assert.equal(Number(codec.meta(CELL_HTTP_STATUS)), status, `response ${i} status`)
      assert.equal(metaText(codec, CELL_HTTP_REASON_OFF, CELL_HTTP_REASON_LEN), reason, `response ${i} reason`)
      assert.equal(metaText(codec, CELL_HTTP_METHOD_OFF, CELL_HTTP_METHOD_LEN), '')
      assert.equal(Number(codec.meta(CELL_HTTP_VERSION_MAJOR)), major)
      assert.equal(Number(codec.meta(CELL_HTTP_VERSION_MINOR)), minor)
      const bodyOff = Number(codec.meta(CELL_HTTP_BODY_OFF))
      assert.equal(bodyOff, INPUT + consumed)
      verifyHeaders(headers)
      checkBody(wireBody, expectedBody, chunked)
      responseCases++
    }
    assert.equal(Number(codec.meta(CELL_HTTP_HEADER_COUNT)), headers.length)
  }

  assert.equal(requestCases, 100)
  assert.equal(responseCases, 100)
  assert.equal(requestCases + responseCases, 200)
  assert.ok(chunkedCases > 0)
  t.diagnostic(`ws-http-codec HTTP fuzz requests=${requestCases} responses=${responseCases} chunked=${chunkedCases}`)
})

test('ws-http-codec rejects malformed HTTP framing without trapping', () => {
  const badRequests = [
    'GET / HTTP/1.1\r\nHost: x\r\nBadHeader\r\n\r\n',
    'GET / HTTP/1.1\r\nContent-Length: 5\r\nContent-Length: 6\r\n\r\nhello',
    'GET / HTTP/1.1\r\nContent-Length: nope\r\n\r\n',
    'GET  HTTP/1.1\r\n\r\n',
    'GET / HTTP/abc\r\n\r\n',
    'GET / HTTP/1.1\r\nHost: x',
  ]
  for (const raw of badRequests) {
    wsWrite(INPUT, raw)
    const consumed = codec.http_parse_request(INPUT, raw.length)
    assert.equal(Number(consumed), U64_MAX, raw)
    assert.ok(Number(codec.last_error()) > 0, raw)
  }
  const badResponses = [
    'HTTP/1.1 99 TooLow\r\n\r\n',
    'HTTP/1.1 2000 Wide\r\n\r\n',
    'HTTP/1.1 20 Short\r\n\r\n',
    'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nzz\r\nhello\r\n0\r\n\r\n',
    'HTTP/1.1 200 OK\r\nContent-Length: 9\r\n\r\nhello',
  ]
  for (const raw of badResponses) {
    wsWrite(INPUT, raw)
    const consumed = codec.http_parse_response(INPUT, raw.length)
    if (raw.includes('chunked') || raw.includes('Content-Length')) {
      assert.notEqual(Number(consumed), U64_MAX, raw)
      const bodyOff = Number(codec.meta(CELL_HTTP_BODY_OFF))
      const bodyLen = Number(codec.meta(CELL_HTTP_BODY_LEN))
      const decoded = codec.http_body_decode(bodyOff, bodyLen, OUTPUT + 4096, 64)
      assert.equal(Number(decoded), U64_MAX, raw)
      assert.ok(Number(codec.last_error()) > 0, raw)
    } else {
      assert.equal(Number(consumed), U64_MAX, raw)
      assert.ok(Number(codec.last_error()) > 0, raw)
    }
  }
})

test('ws-http-codec fuzz: chunked encode/decode round-trips binary payloads and chunk sizes', t => {
  const rng = makeRng(0x4348554e)
  const decodeOut = OUTPUT + 2_000_000
  let cases = 0

  const payloads = [
    new Uint8Array(0),
    Uint8Array.from([0]),
    Uint8Array.from([0, 255, 1, 254]),
    Uint8Array.from(Array.from({ length: 126 }, (_, i) => (i * 13) & 255)),
    Uint8Array.from(Array.from({ length: 70000 }, (_, i) => (i * 7 + 3) & 255)),
  ]
  for (let i = 0; i < 40; i++) payloads.push(randBytes(rng, randInt(rng, 3000)))

  for (let p = 0; p < payloads.length; p++) {
    const payload = payloads[p]
    const sizeChoices = [0, 1, 2, 3, 7, 17, 125, 126, 127, 1024, payload.length || 1]
    const chunkSize = sizeChoices[(p + randInt(rng, 3)) % sizeChoices.length]
    wsWrite(INPUT, payload)
    const encLen = Number(codec.http_chunked_encode(INPUT, payload.length, chunkSize, OUTPUT, 2_000_000))
    assert.notEqual(encLen, U64_MAX, `encode case ${p}`)
    assert.equal(Number(codec.last_error()), 0, `encode case ${p}`)
    assert.ok(encLen >= 5, `chunked wire too short ${encLen}`)
    const wireEnd = wsRead(OUTPUT + encLen - 5, 5)
    assert.deepEqual(Array.from(wireEnd), [0x30, 0x0d, 0x0a, 0x0d, 0x0a])

    const decLen = Number(codec.http_chunked_decode(OUTPUT, encLen, decodeOut, 2_000_000))
    assert.notEqual(decLen, U64_MAX, `decode case ${p}`)
    assert.equal(Number(codec.last_error()), 0, `decode case ${p}`)
    assert.equal(decLen, payload.length, `decode length case ${p}`)
    assertBytesEqual(wsRead(decodeOut, decLen), payload, `chunk roundtrip ${p}`)
    cases++
  }

  // Reference-format checks and bytes convenience wrappers on UTF-8 text.
  const text = 'The quick brown fox jumps over the lazy dog. 0123456789'
  assert.equal(codec.http_chunked_encode_bytes(text, 5), decoder.decode(chunkedWireRef(text, 5)))
  for (let i = 0; i < 12; i++) {
    const str = randomText(rng, 0, 80, 'abcdefghijklmnopqrstuvwxyz0123456789 _-')
    const chunk = 1 + randInt(rng, 20)
    const encoded = codec.http_chunked_encode_bytes(str, chunk)
    assert.equal(encoded, decoder.decode(chunkedWireRef(str, chunk)), `bytes encode ${i}`)
    assert.equal(codec.http_chunked_decode_bytes(encoded), str, `bytes decode ${i}`)
    cases += 2
  }

  // Malformed chunked bodies and small outputs fail cleanly.
  const malformed = [
    ['5\r\nhello', ERR_TRUNCATED],
    ['5\r\nhelloXX0\r\n\r\n', ERR_HTTP],
    ['zz\r\nhello\r\n0\r\n\r\n', ERR_HTTP],
    ['4\r\nabc\r\n0\r\n\r\n', ERR_HTTP],
    ['4\r\nabcd\r\n0\r\n', ERR_TRUNCATED],
  ]
  for (const [wire, expectedError] of malformed) {
    const n = wsWrite(INPUT, wire)
    const decoded = codec.http_chunked_decode(INPUT, n, decodeOut, 256)
    assert.equal(Number(decoded), U64_MAX, wire)
    assert.equal(Number(codec.last_error()), expectedError, wire)
  }
  wsWrite(INPUT, payloads[1])
  assert.equal(Number(codec.http_chunked_encode(INPUT, 1, 1, OUTPUT, 4)), U64_MAX)
  assert.equal(Number(codec.last_error()), ERR_OUTPUT)

  assert.ok(cases > 48)
  t.diagnostic(`ws-http-codec chunked round-trips=${cases}`)
})

test('ws-http-codec fuzz: WebSocket masking is an involution across 100 payload/key pairs', t => {
  const rng = makeRng(0x4d41534b)
  let cases = 0
  for (let i = 0; i < 100; i++) {
    const lengths = [0, 1, 2, 3, 4, 5, 7, 8, 15, 16, 31, 32, 63, 64, 127, 126, 257]
    const length = i < lengths.length ? lengths[i] : randInt(rng, 513)
    const payload = randBytes(rng, length)
    const key = (1 + randInt(rng, 0xffffffff)) >>> 0
    wsWrite(INPUT, payload)
    const maskedLen = Number(codec.ws_mask(INPUT, length, key))
    assert.equal(maskedLen, length, `mask length ${i}`)
    assert.equal(Number(codec.last_error()), 0)
    const masked = wsRead(INPUT, length)
    if (length > 0 && key !== 0) assert.notDeepEqual(Array.from(masked), Array.from(payload), `not masked ${i}`)
    // Verify bytewise XOR mask layout.
    for (let j = 0; j < length; j++) {
      const keyByte = (key >>> (24 - (j % 4) * 8)) & 255
      assert.equal(masked[j], payload[j] ^ keyByte, `mask byte ${j} case ${i}`)
    }
    const twiceLen = Number(codec.ws_mask(INPUT, length, key))
    assert.equal(twiceLen, length)
    assertBytesEqual(wsRead(INPUT, length), payload, `mask involution ${i}`)
    wsWrite(INPUT + 1024, masked)
    const unmaskLen = Number(codec.ws_unmask(INPUT + 1024, length, key))
    assert.equal(unmaskLen, length)
    assertBytesEqual(wsRead(INPUT + 1024, length), payload, `unmask sym ${i}`)
    cases++
  }
  // Range errors are reported instead of trapping.
  assert.equal(Number(codec.ws_mask(INPUT, codec.bytes.length + 1, 0x12345678)), U64_MAX)
  assert.equal(Number(codec.last_error()) > 0, true)
  assert.ok(cases === 100)
  t.diagnostic(`ws-http-codec mask involution cases=${cases}`)
})

test('ws-http-codec WebSocket frames round-trip small, 126-byte and 70KB payloads', t => {
  const rng = makeRng(0x4652414d)
  const sizes = [0, 1, 2, 3, 4, 7, 8, 125, 126, 127, 128, 255, 256, 1024, 65535, 65536, 70000]
  const opcodes = [0, 1, 2, 8, 9, 10]
  const frameOut = OUTPUT
  const decodeOut = OUTPUT + 200_000
  const frameCopy = OUTPUT + 400_000
  let cases = 0

  for (let si = 0; si < sizes.length; si++) {
    const size = sizes[si]
    const payload = new Uint8Array(size)
    for (let i = 0; i < size; i++) payload[i] = (i * 31 + si * 7) & 255
    wsWrite(INPUT, payload)
    for (const masked of [0, 1]) {
      const opcode = opcodes[(si + masked) % opcodes.length]
      const fin = opcode === 0 ? (si % 2) : 1
      const key = masked ? ((0x37fa213d ^ Math.imul(size + 1, 0x9e3779b1)) >>> 0) : 0
      const encodedLen = Number(codec.ws_frame_encode(INPUT, size, fin, opcode, masked, key, frameOut, 100_000))
      assert.equal(Number(codec.last_error()), 0)
      const ext = size <= 125 ? 0 : size <= 65535 ? 2 : 8
      const headerLen = 2 + ext + (masked ? 4 : 0)
      const frameLen = headerLen + size
      assert.equal(encodedLen, frameLen, `frame length size=${size} masked=${masked}`)
      const lenCode = size <= 125 ? size : size <= 65535 ? 126 : 127
      assert.equal(codec.bytes[frameOut], ((fin ? 1 : 0) << 7) | opcode)
      assert.equal(codec.bytes[frameOut + 1], (masked ? 0x80 : 0) | lenCode)
      assert.equal(Number(codec.meta(CELL_WS_FIN)), fin)
      assert.equal(Number(codec.meta(CELL_WS_OPCODE)), opcode)
      assert.equal(Number(codec.meta(CELL_WS_MASKED)), masked)
      assert.equal(Number(codec.meta(CELL_WS_MASK_KEY)), key)
      assert.equal(Number(codec.meta(CELL_WS_PAYLOAD_LEN)), size)
      assert.equal(Number(codec.meta(CELL_WS_HEADER_LEN)), headerLen)
      assert.equal(Number(codec.meta(CELL_WS_FRAME_LEN)), frameLen)

      const decodedLen = Number(codec.ws_frame_decode_copy(frameOut, frameLen, decodeOut, 100_000, 1))
      assert.equal(Number(codec.last_error()), 0)
      assert.equal(decodedLen, size, `decode copy size=${size} masked=${masked}`)
      assertBytesEqual(wsRead(decodeOut, decodedLen), payload, `frame roundtrip size=${size}`)
      assert.equal(Number(codec.meta(CELL_WS_HEADER_LEN)), headerLen)
      assert.equal(Number(codec.meta(CELL_WS_PAYLOAD_LEN)), size)
      assert.equal(Number(codec.meta(CELL_WS_PAYLOAD_OFF)), frameOut + headerLen)
      assert.equal(Number(codec.meta(CELL_WS_FIN)), fin)
      assert.equal(Number(codec.meta(CELL_WS_MASKED)), masked)

      // In-place decode unmasks the payload and reports metadata.
      codec.bytes.set(wsRead(frameOut, frameLen), frameCopy)
      const inPlaceLen = Number(codec.ws_frame_decode(frameCopy, frameLen, 1))
      assert.equal(Number(codec.last_error()), 0)
      assert.equal(inPlaceLen, frameLen)
      const payloadOff = Number(codec.meta(CELL_WS_PAYLOAD_OFF))
      assert.equal(payloadOff, frameCopy + headerLen)
      assert.equal(Number(codec.meta(CELL_WS_PAYLOAD_LEN)), size)
      assert.equal(Number(codec.meta(CELL_WS_HEADER_LEN)), headerLen)
      assertBytesEqual(wsRead(payloadOff, size), payload, `in-place payload size=${size}`)
      cases++
    }
  }

  // Invalid opcodes, truncation and too-small decode buffers report errors.
  wsWrite(INPUT, 'body')
  assert.equal(Number(codec.ws_frame_encode(INPUT, 4, 1, 3, 0, 0, frameOut, 64)), U64_MAX)
  assert.equal(Number(codec.last_error()), ERR_WS)
  codec.bytes[frameOut] = 0x83
  codec.bytes[frameOut + 1] = 0
  assert.equal(Number(codec.ws_frame_decode(frameOut, 2, 0)), U64_MAX)
  assert.equal(Number(codec.last_error()), ERR_WS)
  codec.bytes[frameOut] = 0x81
  assert.equal(Number(codec.ws_frame_decode(frameOut, 1, 0)), U64_MAX)
  assert.equal(Number(codec.last_error()), ERR_TRUNCATED)
  wsWrite(INPUT, 'hello')
  const n = Number(codec.ws_frame_encode(INPUT, 5, 1, 1, 1, 0x37fa213d, frameOut, 64))
  assert.equal(Number(codec.ws_frame_decode_copy(frameOut, n, decodeOut, 4, 1)), U64_MAX)
  assert.equal(Number(codec.last_error()), ERR_OUTPUT)

  assert.ok(cases >= sizes.length * 2)
  t.diagnostic(`ws-http-codec frame cases=${cases}`)
})

test('ws-http-codec fuzz: percent encoding round-trips raw bytes and malformed escapes fail', t => {
  const rng = makeRng(0x50455243)
  const decodeOut = OUTPUT + 300_000
  let cases = 0

  for (let i = 0; i < 120; i++) {
    const length = i < 4 ? i : randInt(rng, 96)
    const payload = randBytes(rng, length)
    wsWrite(INPUT + 512, payload)
    const encLen = Number(codec.url_percent_encode_ws(INPUT + 512, length, OUTPUT, 1024))
    assert.equal(Number(codec.last_error()), 0, `encode ${i}`)
    const encoded = wsRead(OUTPUT, encLen)
    for (let j = 0; j < encLen; j++) {
      const b = encoded[j]
      const unreserved = (b >= 65 && b <= 90) || (b >= 97 && b <= 122) ||
        (b >= 48 && b <= 57) || b === 45 || b === 46 || b === 95 || b === 126
      if (b === 37) {
        assert.ok(j + 2 < encLen, `truncated percent ${i}`)
        for (const k of [1, 2]) {
          const h = encoded[j + k]
          assert.ok(
            (h >= 48 && h <= 57) || (h >= 65 && h <= 70),
            `non-uppercase hex escape ${i}`,
          )
        }
        j += 2
      } else {
        assert.ok(unreserved, `unreserved byte ${b} case ${i}`)
      }
    }
    const decLen = Number(codec.url_percent_decode_ws(OUTPUT, encLen, decodeOut, 2048))
    assert.equal(Number(codec.last_error()), 0, `decode ${i}`)
    assert.equal(decLen, length, `decode length ${i}`)
    assertBytesEqual(wsRead(decodeOut, decLen), payload, `percent workspace roundtrip ${i}`)
    cases++
  }

  // String wrappers handle Unicode and reserved characters.
  const samples = [
    '', 'AZaz09-_.~', 'a b/c?d=e&f', 'é ñ 日本語 😀', '\u0000\u0001\u007f\u00ff', '%%%', '+ space', '/path?q=1#frag',
  ]
  for (let i = 0; i < 60; i++) {
    samples.push(randomText(rng, 0, 48, 'abcXYZ019 -_.~!*\'();:@&=+$,/?#[]éü中'))
  }
  for (let i = 0; i < samples.length; i++) {
    const text = samples[i]
    const encoded = codec.url_percent_encode(text)
    assert.equal(codec.url_percent_decode(encoded), text, `percent string roundtrip ${i}`)
    assert.equal(codec.url_percent_encode(codec.url_percent_decode(encoded)), encoded)
    cases += 2
  }

  // Malformed escapes and insufficient output capacity return errors.
  for (const [bad, expectedError] of [
    ['%', ERR_PERCENT],
    ['%2', ERR_PERCENT],
    ['%GG', ERR_PERCENT],
    ['%2g', ERR_PERCENT],
    ['abc%', ERR_PERCENT],
  ]) {
    const n = wsWrite(INPUT, bad)
    assert.equal(Number(codec.url_percent_decode_ws(INPUT, n, decodeOut, 64)), U64_MAX, bad)
    assert.equal(Number(codec.last_error()), expectedError, bad)
  }
  const n = wsWrite(INPUT, 'abcd')
  assert.equal(Number(codec.url_percent_decode_ws(INPUT, n, decodeOut, 3)), U64_MAX)
  assert.equal(Number(codec.last_error()), ERR_OUTPUT)
  assert.equal(Number(codec.url_percent_encode_ws(INPUT, n, decodeOut, 3)), U64_MAX)
  assert.equal(Number(codec.last_error()), ERR_OUTPUT)

  assert.ok(cases > 200)
  t.diagnostic(`ws-http-codec percent round-trips=${cases}`)
})

test('ws-http-codec fuzz: URL parsing, query decoding and percent-encoded query round-trips', t => {
  const rng = makeRng(0x51554552)
  const out = OUTPUT + 4_000_000
  const out2 = OUTPUT + 4_001_000
  const queryIn = INPUT + 500_000
  let urlCases = 0
  let queryCases = 0

  const schemes = ['http', 'https', 'ws', 'wss']
  const defaultPorts = { http: 80, https: 443, ws: 80, wss: 443 }
  for (let i = 0; i < 100; i++) {
    const scheme = pick(rng, schemes)
    const userinfo = rng() < 0.35 ? `${randomText(rng, 2, 8, TOKEN_ALPHA)}:${randomText(rng, 1, 6, TOKEN_ALPHA)}` : ''
    const useIpv6 = rng() < 0.15
    const host = useIpv6
      ? `[2001:db8::${randInt(rng, 0xffff).toString(16)}]`
      : `${randomText(rng, 2, 8, 'abcdefghijklmnopqrstuvwxyz0123456789')}.${randomText(rng, 2, 6, 'abcdefghijklmnopqrstuvwxyz')}.test`
    const explicitPort = rng() < 0.4
    const port = explicitPort ? 1 + randInt(rng, 65535) : 0
    const segs = Array.from({ length: 1 + randInt(rng, 3) }, () => randomText(rng, 1, 8, PATH_ALPHA))
    const path = `/${segs.join('/')}`
    const hasQuery = rng() < 0.6
    const query = hasQuery ? randomText(rng, 0, 20, 'abcdefghijklmnopqrstuvwxyz0123456789=&_-') : ''
    const hasFragment = rng() < 0.5
    const fragment = hasFragment ? randomText(rng, 1, 12, PATH_ALPHA) : ''
    const authority = `${userinfo ? `${userinfo}@` : ''}${host}${explicitPort ? `:${port}` : ''}`
    const raw = `${scheme}://${authority}${path}${hasQuery ? `?${query}` : ''}${hasFragment ? `#${fragment}` : ''}`
    const n = wsWrite(INPUT, raw)
    assert.equal(codec.url_parse(INPUT, n), 1, raw)
    assert.equal(Number(codec.last_error()), 0, raw)
    const expectPort = explicitPort ? port : defaultPorts[scheme]
    assert.equal(Number(codec.url_port()), expectPort, raw)
    let expectFlags = 2
    if (explicitPort) expectFlags |= 1
    if (useIpv6) expectFlags |= 4
    assert.equal(Number(codec.url_flags()), expectFlags, raw)
    assert.equal(Number(codec.meta(CELL_URL_PORT)), expectPort)
    assert.equal(Number(codec.meta(CELL_URL_FLAGS)), expectFlags)

    const readPart = (fn, expected, label) => {
      const len = Number(fn(out, 512))
      assert.equal(Number(codec.last_error()), 0, `${label} ${raw}`)
      assert.equal(readText(codec.bytes, out, len), expected, `${label} ${raw}`)
    }
    readPart(codec.url_scheme, scheme, 'scheme')
    readPart(codec.url_userinfo, userinfo, 'userinfo')
    readPart(codec.url_host, host, 'host')
    readPart(codec.url_path, path, 'path')
    readPart(codec.url_query, query, 'query')
    readPart(codec.url_fragment, fragment, 'fragment')
    urlCases++
  }

  // Relative and invalid URL references.
  const rel = '/src/app.js?v=3#top'
  const rn = wsWrite(INPUT, rel)
  assert.equal(codec.url_parse(INPUT, rn), 1)
  assert.equal(Number(codec.url_port()), 0)
  assert.equal(Number(codec.url_flags()), 0)
  const rlen = Number(codec.url_path(out, 256))
  assert.equal(readText(codec.bytes, out, rlen), '/src/app.js')
  for (const bad of ['', 'http://', 'http://host:65536/', 'http://host:0/', 'ht tp://x', '1http://x', 'http://[::1', 'http://host:1:2/']) {
    const bn = wsWrite(INPUT, bad)
    assert.equal(codec.url_parse(INPUT, bn), 0, bad)
    assert.equal(Number(codec.last_error()), ERR_URL, bad)
  }
  urlCases += 10

  // Query parsing round-trips percent-encoded keys and values (including UTF-8).
  const valueAlphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 -_.~&=+/?éü中'
  for (let i = 0; i < 60; i++) {
    const pairCount = 1 + randInt(rng, 6)
    const pairs = []
    for (let p = 0; p < pairCount; p++) {
      const key = `${randomText(rng, 1, 6, TOKEN_ALPHA)}-${p}`
      const value = randomText(rng, 0, 16, valueAlphabet)
      pairs.push({ key, value })
    }
    const rawQuery = '?' + pairs.map(pair =>
      `${codec.url_percent_encode(pair.key)}=${codec.url_percent_encode(pair.value)}`).join('&')
    wsWrite(queryIn, rawQuery)
    const parsed = Number(codec.query_parse(queryIn, rawQuery.length))
    assert.equal(parsed, pairCount, rawQuery)
    assert.equal(Number(codec.last_error()), 0, rawQuery)
    assert.equal(Number(codec.query_count()), pairCount)
    for (let p = 0; p < pairCount; p++) {
      const kLen = Number(codec.query_key(p, out, 256))
      assert.equal(Number(codec.last_error()), 0)
      assert.equal(readText(codec.bytes, out, kLen), pairs[p].key, `query key ${i}/${p}`)
      const vLen = Number(codec.query_value(p, out2, 512))
      assert.equal(Number(codec.last_error()), 0)
      assert.equal(readText(codec.bytes, out2, vLen), pairs[p].value, `query value ${i}/${p}`)
      wsWrite(INPUT + 600_000, pairs[p].key)
      const gotLen = Number(codec.query_get(queryIn, rawQuery.length, INPUT + 600_000, pairs[p].key.length, out2, 512))
      assert.equal(Number(codec.last_error()), 0)
      assert.equal(readText(codec.bytes, out2, gotLen), pairs[p].value, `query_get ${i}/${p}`)
      queryCases++
    }
  }
  // '+' decodes to space and malformed percent escapes remain literal.
  const form = 'a=hello+world&b=%2Fpath%3F&c=100%&d=&flag'
  const fn = wsWrite(queryIn, form)
  assert.equal(Number(codec.query_parse(queryIn, fn)), 5)
  const expectedForm = [['a', 'hello world'], ['b', '/path?'], ['c', '100%'], ['d', ''], ['flag', '']]
  for (let p = 0; p < expectedForm.length; p++) {
    const kLen = Number(codec.query_key(p, out, 128))
    const vLen = Number(codec.query_value(p, out2, 128))
    assert.equal(readText(codec.bytes, out, kLen), expectedForm[p][0])
    assert.equal(readText(codec.bytes, out2, vLen), expectedForm[p][1])
    queryCases++
  }
  assert.ok(urlCases >= 110 && queryCases > 100)
  t.diagnostic(`ws-http-codec url cases=${urlCases} query cases=${queryCases}`)
})

test('ws-http-codec path sanitizer blocks traversal across known and fuzzed paths', t => {
  const rng = makeRng(0x50415448)
  const out = OUTPUT + 5_000_000
  const out2 = OUTPUT + 5_001_000
  const known = [
    ['/a/../b/./c', '/b/c'],
    ['/../../etc/passwd', '/etc/passwd'],
    ['/%2e%2e/%2e%2e/etc', '/etc'],
    ['/%2E%2E/%2e%2e/x', '/x'],
    ['/a/%2e%2e/b', '/b'],
    ['/a/..%2f..%2fetc', '/etc'],
    ['//a///b', '/a/b'],
    ['/a\\..\\b', '/b'],
    ['\\..\\..\\secret', '/secret'],
    ['/a/b/', '/a/b/'],
    ['/', '/'],
    ['/..', '/'],
    ['', '/'],
    ['///', '/'],
    ['relative/path', '/relative/path'],
    ['/a/%2Fb', '/a/b'],
    ['/a//../b', '/b'],
    ['/a/../', '/'],
  ]
  for (const [input, expected] of known) {
    assert.equal(codec.path_sanitize(input), expected, input)
    assert.equal(Number(codec.last_error()), 0, input)
  }

  const segmentChoices = [
    'a', 'b', 'users', 'file.txt', '..', '.', '%2e%2e', '%2E.', '%2e', '%2f', '%2F',
    '%5c', '\\', '..%2f', '%2e%2e%2f', '...', '....', 'safe-name', '%61', '',
  ]
  let fuzzCases = 0
  for (let i = 0; i < 120; i++) {
    const pieces = []
    const count = 1 + randInt(rng, 8)
    for (let p = 0; p < count; p++) pieces.push(pick(rng, segmentChoices))
    let raw = pieces.join(pick(rng, ['/', '//', '\\', '/./', '/../']))
    if (rng() < 0.7 && !raw.startsWith('/')) raw = '/' + raw
    if (rng() < 0.25) raw += '/'
    assert.ok(!raw.includes('%00') && !raw.includes('\0'))
    const sanitized = codec.path_sanitize(raw)
    assert.equal(Number(codec.last_error()), 0, `sanitize ${raw}`)
    assert.ok(sanitized.length > 0, `empty sanitized for ${raw}`)
    assert.equal(sanitized[0], '/', `not rooted ${raw} -> ${sanitized}`)
    assert.ok(!sanitized.includes('\\'), `backslash remains ${raw} -> ${sanitized}`)
    assert.ok(!sanitized.includes('%2e') && !sanitized.includes('%2E'), `encoded dot remains ${raw} -> ${sanitized}`)
    assert.ok(!sanitized.includes('%2f') && !sanitized.includes('%2F'), `encoded slash remains ${raw} -> ${sanitized}`)
    const segments = sanitized.split('/').filter((seg, idx, arr) => !(idx === arr.length - 1 && seg === ''))
    for (const seg of segments.slice(1)) {
      assert.ok(seg !== '.' && seg !== '..', `dot segment ${raw} -> ${sanitized}`)
      assert.notEqual(seg, '', `empty internal segment ${raw} -> ${sanitized}`)
    }
    // Workspace form must agree with the convenience string wrapper.
    const rawLen = wsWrite(INPUT + 700_000, raw)
    const wsLen = Number(codec.path_sanitize_ws(INPUT + 700_000, rawLen, out, 2048))
    assert.equal(Number(codec.last_error()), 0)
    assert.equal(readText(codec.bytes, out, wsLen), sanitized, `ws mismatch ${raw}`)
    fuzzCases++
  }

  // NUL bytes (raw or escaped) are rejected as unsafe paths.
  for (const raw of ['/a%00b', '/\0b', '/a\0/b']) {
    const n = wsWrite(INPUT + 800_000, raw)
    assert.equal(Number(codec.path_sanitize_ws(INPUT + 800_000, n, out2, 128)), U64_MAX, JSON.stringify(raw))
    assert.equal(Number(codec.last_error()), ERR_PATH, JSON.stringify(raw))
  }
  assert.equal(codec.path_sanitize('/a%00b'), '')
  assert.equal(Number(codec.last_error()), ERR_PATH)
  const pn = wsWrite(INPUT + 800_000, '/alpha/beta')
  assert.equal(Number(codec.path_sanitize_ws(INPUT + 800_000, pn, out2, 2)), U64_MAX)
  assert.equal(Number(codec.last_error()), ERR_OUTPUT)

  assert.ok(fuzzCases === 120)
  t.diagnostic(`ws-http-codec path sanitizer fuzz cases=${fuzzCases}`)
})

// ---------------------------------------------------------------------------
// compare-tool
// ---------------------------------------------------------------------------

function rectBytes(...rects) {
  const bytes = new Uint8Array(rects.length * 16)
  const view = new DataView(bytes.buffer)
  rects.forEach(([x, y, width, height], index) => {
    const at = index * 16
    view.setUint32(at, x >>> 0, true)
    view.setUint32(at + 4, y >>> 0, true)
    view.setUint32(at + 8, width >>> 0, true)
    view.setUint32(at + 12, height >>> 0, true)
  })
  return bytes
}

function rectHits(x, y, rects) {
  return rects.some(([rx, ry, rw, rh]) => rw > 0 && rh > 0 && x >= rx && y >= ry && x - rx < rw && y - ry < rh)
}

function referenceMasked(actual, aw, ah, baseline, bw, bh, rects) {
  const unionW = Math.max(aw, bw)
  const unionH = Math.max(ah, bh)
  const total = unionW * unionH
  let ignored = 0
  let diffPixels = 0
  let sumSquared = 0
  let minX = unionW
  let minY = unionH
  let maxX = -1
  let maxY = -1
  for (let y = 0; y < unionH; y++) {
    for (let x = 0; x < unionW; x++) {
      if (rectHits(x, y, rects)) {
        ignored++
        continue
      }
      const inA = x < aw && y < ah
      const inB = x < bw && y < bh
      let ar = 0, ag = 0, ab = 0, aa = 0
      let br = 0, bg = 0, bb = 0, ba = 0
      if (inA) {
        const ai = (y * aw + x) * 4
        ar = actual[ai]; ag = actual[ai + 1]; ab = actual[ai + 2]; aa = actual[ai + 3]
      }
      if (inB) {
        const bi = (y * bw + x) * 4
        br = baseline[bi]; bg = baseline[bi + 1]; bb = baseline[bi + 2]; ba = baseline[bi + 3]
      }
      const dr = Math.abs(ar - br), dg = Math.abs(ag - bg), db = Math.abs(ab - bb), da = Math.abs(aa - ba)
      sumSquared += dr * dr + dg * dg + db * db + da * da
      const changed = !inA || !inB || dr !== 0 || dg !== 0 || db !== 0 || da !== 0
      if (changed) {
        diffPixels++
        if (x < minX) minX = x
        if (y < minY) minY = y
        if (x > maxX) maxX = x
        if (y > maxY) maxY = y
      }
    }
  }
  const evaluated = total - ignored
  return {
    totalPixels: total,
    ignoredPixels: ignored,
    evaluatedPixels: evaluated,
    diffPixels,
    changedBBox: diffPixels > 0 ? { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 } : null,
    match: diffPixels === 0,
    rmse: evaluated === 0 || sumSquared === 0 ? 0 : Math.sqrt(sumSquared / (evaluated * 4)),
    psnr: evaluated === 0 || sumSquared === 0 ? 100 : Math.min(100, 20 * Math.log10(255 / Math.sqrt(sumSquared / (evaluated * 4)))),
    mismatchRatio: evaluated === 0 ? 0 : diffPixels / evaluated,
  }
}

test('compare-tool fuzz: pixel-diff identity and symmetry across random RGBA pairs', t => {
  const tool = makeCompareTool({})
  const rng = makeRng(0xc0ffee01)
  let pairs = 0
  let diffChecks = 0

  for (let round = 0; round < 32; round++) {
    const aw = 1 + randInt(rng, 6)
    const ah = 1 + randInt(rng, 5)
    const sameDims = round % 3 === 0 || round % 4 === 0
    const bw = sameDims ? aw : 1 + randInt(rng, 6)
    const bh = sameDims ? ah : 1 + randInt(rng, 5)
    const a = randBytes(rng, aw * ah * 4)
    const b = sameDims && round % 6 === 0 ? a.slice() : randBytes(rng, bw * bh * 4)

    // Identity metrics and diff buffer for A against itself.
    const ident = JSON.parse(tool.compare_rgba_exact(a, aw, ah, a, aw, ah))
    assert.equal(ident.width, aw)
    assert.equal(ident.height, ah)
    assert.equal(ident.baselineWidth, aw)
    assert.equal(ident.baselineHeight, ah)
    assert.equal(ident.totalPixels, aw * ah)
    assert.equal(ident.ignoredPixels, 0)
    assert.equal(ident.evaluatedPixels, aw * ah)
    assert.equal(ident.diffPixels, 0)
    assert.equal(ident.diffPercentage, 0)
    assert.equal(ident.mismatchRatio, 0)
    assert.equal(ident.rmse, 0)
    assert.equal(ident.psnr, 100)
    assert.equal(ident.changedBBox, null)
    assert.equal(ident.dimensionMismatch, false)
    assert.equal(ident.match, true)

    const idLen = Number(tool.diff_rgba_exact(a, aw, ah, a, aw, ah))
    assert.equal(idLen, aw * ah * 4)
    const idBuf = tool.bytes.slice(0, idLen)
    for (let p = 0; p < aw * ah; p++) {
      const i = p * 4
      const gray = Math.max(0, Math.min(255, Math.round(
        (a[i] * 0.299 + a[i + 1] * 0.587 + a[i + 2] * 0.114) * 0.35 + 150,
      )))
      assert.deepEqual(Array.from(idBuf.subarray(i, i + 4)), [gray, gray, gray, 255])
    }

    // Metric symmetry between A->B and B->A, including mismatched sizes.
    const ab = JSON.parse(tool.compare_rgba_exact(a, aw, ah, b, bw, bh))
    const ba = JSON.parse(tool.compare_rgba_exact(b, bw, bh, a, aw, ah))
    assert.equal(ab.width, aw)
    assert.equal(ab.height, ah)
    assert.equal(ab.baselineWidth, bw)
    assert.equal(ab.baselineHeight, bh)
    assert.equal(ba.width, bw)
    assert.equal(ba.height, bh)
    assert.equal(ba.baselineWidth, aw)
    assert.equal(ba.baselineHeight, ah)
    for (const field of [
      'unionWidth', 'unionHeight', 'totalPixels', 'ignoredPixels', 'evaluatedPixels',
      'diffPixels', 'diffPercentage', 'dimensionMismatch', 'match',
    ]) {
      assert.equal(ab[field], ba[field], `symmetry field ${field} round ${round}`)
    }
    for (const field of ['mismatchRatio', 'rmse', 'psnr']) {
      close(ab[field], ba[field], 1e-4, `symmetry ${field} round ${round}`)
    }
    assert.deepEqual(ab.changedBBox, ba.changedBBox, `symmetry bbox round ${round}`)

    // Raw unmasked visual diff is exactly symmetric.
    const unionW = Math.max(aw, bw)
    const unionH = Math.max(ah, bh)
    const lenAB = Number(tool.diff_rgba_exact(a, aw, ah, b, bw, bh))
    const bufAB = tool.bytes.slice(0, lenAB)
    const lenBA = Number(tool.diff_rgba_exact(b, bw, bh, a, aw, ah))
    const bufBA = tool.bytes.slice(0, lenBA)
    assert.equal(lenAB, unionW * unionH * 4, `diff buffer dims ${round}`)
    assert.equal(lenBA, unionW * unionH * 4, `diff buffer dims reverse ${round}`)
    assert.deepEqual(Array.from(bufAB), Array.from(bufBA), `diff symmetry round ${round}`)
    for (let p = 0; p < unionW * unionH; p++) {
      assert.equal(bufAB[p * 4 + 3], 255, `diff alpha ${round}/${p}`)
    }
    diffChecks += 2
    pairs++
  }

  // Empty canvases stay safe and symmetric.
  const empty = new Uint8Array(0)
  const zero = JSON.parse(tool.compare_rgba_exact(empty, 0, 0, empty, 0, 0))
  assert.equal(zero.totalPixels, 0)
  assert.equal(zero.diffPixels, 0)
  assert.equal(zero.match, true)
  assert.equal(zero.changedBBox, null)
  assert.equal(Number(tool.diff_rgba_exact(empty, 0, 0, empty, 0, 0)), 0)
  pairs += 4

  assert.equal(pairs, 36)
  t.diagnostic(`compare-tool symmetry pairs=${pairs} diffBuffers=${diffChecks}`)
})

test('compare-tool fuzz: ignore-region masks exclude pixels from metrics, ratios, PSNR and diff dimensions', t => {
  const tool = makeCompareTool({})
  const rng = makeRng(0x1a605e)
  let cases = 0

  for (let round = 0; round < 26; round++) {
    const aw = 1 + randInt(rng, 6)
    const ah = 1 + randInt(rng, 5)
    const bw = round % 3 === 0 ? aw : 1 + randInt(rng, 6)
    const bh = round % 3 === 0 ? ah : 1 + randInt(rng, 5)
    const a = randBytes(rng, aw * ah * 4)
    const b = randBytes(rng, bw * bh * 4)
    const unionW = Math.max(aw, bw)
    const unionH = Math.max(ah, bh)
    const rects = []
    const rectCount = 1 + randInt(rng, 4)
    for (let r = 0; r < rectCount; r++) {
      rects.push([
        randInt(rng, unionW + 1),
        randInt(rng, unionH + 1),
        randInt(rng, unionW + 2),
        randInt(rng, unionH + 2),
      ])
    }
    const mask = rectBytes(...rects)
    const got = JSON.parse(tool.compare_rgba_masked(a, aw, ah, b, bw, bh, 0, 0, 0, 0, mask))
    const ref = referenceMasked(a, aw, ah, b, bw, bh, rects)
    assert.equal(got.totalPixels, ref.totalPixels, `total round ${round}`)
    assert.equal(got.ignoredPixels, ref.ignoredPixels, `ignored round ${round}`)
    assert.equal(got.evaluatedPixels, ref.evaluatedPixels, `evaluated round ${round}`)
    assert.equal(got.diffPixels, ref.diffPixels, `diff round ${round}`)
    assert.deepEqual(got.changedBBox, ref.changedBBox, `bbox round ${round}`)
    assert.equal(got.match, ref.match, `match round ${round}`)
    close(got.rmse, ref.rmse, 1e-5, `rmse round ${round}`)
    close(got.psnr, ref.psnr, 1e-3, `psnr round ${round}`)
    close(got.mismatchRatio, ref.mismatchRatio, 1e-6, `ratio round ${round}`)
    assert.equal(Number(tool.rect_mask_count(mask)), rects.length)
    for (let y = 0; y < unionH; y++) {
      for (let x = 0; x < unionW; x++) {
        assert.equal(tool.rect_mask_hit(x, y, mask), rectHits(x, y, rects), `mask hit ${x},${y} round ${round}`)
      }
    }
    assert.equal(Number(tool.mismatch_count(a, aw, ah, b, bw, bh, 0, 0, 0, 0, mask)), ref.diffPixels)
    close(tool.mismatch_ratio(a, aw, ah, b, bw, bh, 0, 0, 0, 0, mask), ref.mismatchRatio, 1e-9)
    close(tool.rmse(a, aw, ah, b, bw, bh, 0, 0, 0, 0, mask), ref.rmse, 1e-9)
    close(tool.psnr(a, aw, ah, b, bw, bh, 0, 0, 0, 0, mask), ref.psnr, 1e-9)

    const maskedLen = Number(tool.diff_rgba_masked(a, aw, ah, b, bw, bh, 0, 0, 0, 0, mask))
    assert.equal(maskedLen, unionW * unionH * 4, `masked diff dims round ${round}`)
    const maskedBuf = tool.bytes.slice(0, maskedLen)
    for (let p = 0; p < unionW * unionH; p++) {
      assert.equal(maskedBuf[p * 4 + 3], 255)
    }

    // Full-union ignore mask evaluates zero pixels.
    const fullMask = rectBytes([0, 0, unionW, unionH])
    const all = JSON.parse(tool.compare_rgba_masked(a, aw, ah, b, bw, bh, 0, 0, 0, 0, fullMask))
    assert.equal(all.ignoredPixels, unionW * unionH)
    assert.equal(all.evaluatedPixels, 0)
    assert.equal(all.diffPixels, 0)
    assert.equal(all.match, true)
    assert.equal(all.changedBBox, null)
    assert.equal(all.rmse, 0)
    assert.equal(all.psnr, 100)
    assert.equal(all.mismatchRatio, 0)
    assert.equal(Number(tool.diff_rgba_masked(a, aw, ah, b, bw, bh, 0, 0, 0, 0, fullMask)), unionW * unionH * 4)
    cases++
  }

  // Partial trailing mask bytes are ignored safely.
  assert.equal(Number(tool.rect_mask_count(Uint8Array.from([1, 2, 3]))), 0)
  assert.equal(tool.rect_mask_hit(0, 0, Uint8Array.from([1, 2, 3])), false)
  assert.equal(Number(tool.rect_mask_count(new Uint8Array(0))), 0)

  assert.equal(cases, 26)
  t.diagnostic(`compare-tool masked fuzz cases=${cases}`)
})

test('compare-tool RMSE is monotonic and PSNR is inversely monotonic with error magnitude', t => {
  const tool = makeCompareTool({})
  const width = 3
  const height = 2
  const base = new Uint8Array(width * height * 4)
  for (let p = 0; p < width * height; p++) {
    const i = p * 4
    base[i] = 80 + (p * 7) % 20
    base[i + 1] = 100 + (p * 11) % 20
    base[i + 2] = 120 + (p * 13) % 20
    base[i + 3] = 255
  }
  const deltas = [0, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89]
  let previousRmse = -1
  let previousPsnr = Infinity
  let steps = 0
  for (const delta of deltas) {
    const actual = base.slice()
    for (let i = 0; i < actual.length; i += 4) {
      actual[i] = base[i] + delta
      actual[i + 1] = base[i + 1] + delta
      actual[i + 2] = base[i + 2] + delta
    }
    const got = JSON.parse(tool.compare_rgba_exact(actual, width, height, base, width, height))
    const expectedRmse = delta * Math.sqrt(3 / 4)
    const expectedPsnr = delta === 0 ? 100 : Math.min(100, 20 * Math.log10(255 / expectedRmse))
    close(got.rmse, expectedRmse, 1e-4, `rmse delta ${delta}`)
    close(got.psnr, expectedPsnr, 5e-3, `psnr delta ${delta}`)
    assert.ok(got.rmse >= previousRmse - 1e-9, `rmse monotonic delta ${delta}`)
    assert.ok(got.psnr <= previousPsnr + 1e-9, `psnr monotonic delta ${delta}`)
    assert.equal(got.match, delta === 0)
    if (delta > 0) assert.ok(got.rmse > previousRmse, `rmse strictly grows delta ${delta}`)
    close(tool.rmse(actual, width, height, base, width, height, 0, 0, 0, 0, new Uint8Array(0)), expectedRmse, 1e-9)
    close(tool.psnr(actual, width, height, base, width, height, 0, 0, 0, 0, new Uint8Array(0)), expectedPsnr, 1e-9)
    assert.ok(got.psnr >= 0 && got.psnr <= 100)
    previousRmse = got.rmse
    previousPsnr = got.psnr
    steps++
  }
  assert.ok(steps === deltas.length)
  t.diagnostic(`compare-tool RMSE/PSNR monotonic steps=${steps}`)
})

// ---------------------------------------------------------------------------
// sim-ui-core
// ---------------------------------------------------------------------------

test('sim-ui-core fuzz: WCAG luminance stays in [0,1] and contrast in [1,21] with symmetry', t => {
  const core = makeSimUiCore({})
  const rng = makeRng(0x57434147)
  let cases = 0

  assert.equal(core.relative_luminance(0, 0, 0), 0)
  close(core.relative_luminance(255, 255, 255), 1, 1e-12)
  close(core.relative_luminance_norm(0, 0, 0), 0, 1e-12)
  close(core.relative_luminance_norm(1, 1, 1), 1, 1e-12)
  close(core.contrast_ratio(255, 255, 255, 0, 0, 0), 21, 1e-9)
  close(core.contrast_ratio(0, 0, 0, 255, 255, 255), 21, 1e-9)
  close(core.contrast_ratio(42, 42, 42, 42, 42, 42), 1, 1e-12)
  close(core.contrast_ratio_u8(255, 255, 255, 0, 0, 0), 21, 1e-9)
  close(core.contrast_ratio_norm(1, 1, 1, 0, 0, 0), 21, 1e-9)

  const edgeChannels = [-50, -1, 0, 0.5, 1, 127, 254.5, 255, 256, 500]
  for (let i = 0; i < 250; i++) {
    const useEdge = i < 40
    const c1 = useEdge
      ? [pick(rng, edgeChannels), pick(rng, edgeChannels), pick(rng, edgeChannels)]
      : [rng() * 255, rng() * 255, rng() * 255]
    const c2 = useEdge
      ? [pick(rng, edgeChannels), pick(rng, edgeChannels), pick(rng, edgeChannels)]
      : [rng() * 255, rng() * 255, rng() * 255]
    const l1 = core.relative_luminance(c1[0], c1[1], c1[2])
    const l2 = core.relative_luminance(c2[0], c2[1], c2[2])
    assert.ok(Number.isFinite(l1) && l1 >= 0 && l1 <= 1, `luminance ${l1}`)
    assert.ok(Number.isFinite(l2) && l2 >= 0 && l2 <= 1, `luminance ${l2}`)
    const u1 = c1.map(v => Math.max(0, Math.min(255, Math.round(v))))
    const u2 = c2.map(v => Math.max(0, Math.min(255, Math.round(v))))
    close(core.relative_luminance_u8(...u1), core.relative_luminance(...u1), 1e-12)
    close(core.wcag_relative_luminance(c1[0], c1[1], c1[2]), l1, 1e-12)

    const ratio = core.contrast_ratio(c1[0], c1[1], c1[2], c2[0], c2[1], c2[2])
    const reverse = core.contrast_ratio(c2[0], c2[1], c2[2], c1[0], c1[1], c1[2])
    assert.ok(Number.isFinite(ratio) && ratio >= 1 && ratio <= 21, `contrast ${ratio}`)
    close(ratio, reverse, 1e-12, `contrast symmetry ${i}`)
    close(core.wcag_contrast(c1[0], c1[1], c1[2], c2[0], c2[1], c2[2]), ratio, 1e-12)
    close(core.wcag_contrast_ratio(c1[0], c1[1], c1[2], c2[0], c2[1], c2[2]), ratio, 1e-12)
    if (i < 120) {
      const ur = core.contrast_ratio_u8(u1[0], u1[1], u1[2], u2[0], u2[1], u2[2])
      const urReverse = core.contrast_ratio_u8(u2[0], u2[1], u2[2], u1[0], u1[1], u1[2])
      assert.ok(ur >= 1 && ur <= 21, `u8 contrast ${ur}`)
      close(ur, urReverse, 1e-12)
    }

    const n1 = [rng() * 1.4 - 0.2, rng() * 1.4 - 0.2, rng() * 1.4 - 0.2]
    const n2 = [rng() * 1.4 - 0.2, rng() * 1.4 - 0.2, rng() * 1.4 - 0.2]
    const nl = core.relative_luminance_norm(n1[0], n1[1], n1[2])
    assert.ok(nl >= 0 && nl <= 1, `norm luminance ${nl}`)
    const nr = core.contrast_ratio_norm(n1[0], n1[1], n1[2], n2[0], n2[1], n2[2])
    const nrr = core.contrast_ratio_norm(n2[0], n2[1], n2[2], n1[0], n1[1], n1[2])
    assert.ok(nr >= 1 && nr <= 21, `norm contrast ${nr}`)
    close(nr, nrr, 1e-12)
    cases++
  }

  assert.equal(cases, 250)
  t.diagnostic(`sim-ui-core WCAG color pairs=${cases}`)
})

test('sim-ui-core fuzz: GPX route sampling stays continuous, bounded and periodic when looping', t => {
  const core = makeSimUiCore({})
  const rng = makeRng(0x47505821)
  let routeCases = 0
  let samples = 0

  for (let round = 0; round < 6; round++) {
    const pointCount = 3 + randInt(rng, 5)
    // Realistic local GPX tracks: nearby points avoid antimeridian/polar wrap
    // and make linear interpolation consistent with haversine segment lengths.
    const baseLat = -55 + rng() * 110
    const baseLon = -150 + rng() * 300
    const points = []
    for (let p = 0; p < pointCount; p++) {
      points.push({
        latitude: Math.max(-85, Math.min(85, baseLat + (rng() - 0.5) * 0.05)),
        longitude: Math.max(-170, Math.min(170, baseLon + (rng() - 0.5) * 0.05)),
      })
    }
    const xml = '<gpx><trk>' + points.map(p =>
      `<trkpt lat="${p.latitude}" lon="${p.longitude}"/>`).join('') + '</trk></gpx>'
    const looping = round % 2 === 1
    const base = 0.7 + rng() * 4
    const speedMul = 0.5 + rng() * 2.5
    const loaded = core.load_route_with_base(xml, looping, base, speedMul)
    assert.equal(loaded, pointCount, `route point count round ${round}`)
    assert.equal(core.route_point_count(), pointCount)
    const info = JSON.parse(core.route_info())
    assert.equal(info.pointCount, pointCount)
    assert.equal(info.segmentCount, looping ? pointCount : pointCount - 1)
    assert.equal(info.loop, looping)
    close(info.baseSpeed, base, 1e-12)
    close(info.speed, speedMul, 1e-12)
    const speedMps = base * speedMul
    close(info.speedMps, speedMps, 1e-9)
    close(core.route_speed_mps(), speedMps, 1e-9)
    assert.ok(info.totalMeters > 0)
    assert.ok(info.durationMs > 0)
    const segmentLengths = []
    for (let s = 0; s < info.segmentCount; s++) {
      const from = points[s]
      const to = points[(s + 1) % points.length]
      segmentLengths.push(Math.max(0.01, core.haversine_meters(from.latitude, from.longitude, to.latitude, to.longitude)))
    }
    const exactTotal = segmentLengths.reduce((sum, length) => sum + length, 0)
    const exactDuration = (exactTotal / speedMps) * 1000
    close(info.totalMeters, exactTotal, 0.011, `total approximation round ${round}`)
    close(info.durationMs, exactDuration, 1.01, `duration approximation round ${round}`)
    assert.equal(core.route_segment_count(), info.segmentCount)

    const duration = exactDuration
    const evalTimes = [0, -50, duration * 0.001, duration * 0.07, duration * 0.25,
      duration * 0.5, duration * 0.75, duration * 0.999, duration, duration + 1, duration * 1.5, duration * 2]
    const parsed = evalTimes.map(elapsed => {
      const sample = JSON.parse(core.route_sample(elapsed))
      assert.ok(Number.isFinite(sample.latitude) && Number.isFinite(sample.longitude), 'finite coordinates')
      assert.ok(sample.latitude >= -90 && sample.latitude <= 90, `latitude bounds ${sample.latitude}`)
      assert.ok(sample.longitude >= -180 && sample.longitude <= 180, `longitude bounds ${sample.longitude}`)
      assert.ok(Number.isFinite(sample.speed) && sample.speed > 0)
      const roundedSpeed = Math.round(speedMps * 100) / 100
      close(sample.speed, roundedSpeed, 1e-9)
      assert.ok(Number.isFinite(sample.bearing) && sample.bearing >= 0 && sample.bearing <= 360)
      assert.deepEqual(JSON.parse(core.sample_route(elapsed)), sample)
      samples++
      return sample
    })
    assert.deepEqual(parsed[1], parsed[0], 'negative elapsed clamps to zero')
    if (!looping) {
      const lastPoint = parsed[8]
      for (const sample of [parsed[9], parsed[10], parsed[11]]) {
        assert.deepEqual(sample, lastPoint, 'non-loop route clamps at end')
      }
    }

    // Adjacent sorted samples: coordinate movement cannot exceed speed * dt.
    const sortedTimes = evalTimes.filter(t => t >= 0).sort((a, b) => a - b)
    const sortedSamples = sortedTimes.map(t => JSON.parse(core.route_sample(t)))
    for (let i = 1; i < sortedTimes.length; i++) {
      const dt = sortedTimes[i] - sortedTimes[i - 1]
      if (dt <= 0) continue
      const a = sortedSamples[i - 1]
      const b = sortedSamples[i]
      const moved = core.haversine_meters(a.latitude, a.longitude, b.latitude, b.longitude)
      const expectedMove = info.speedMps * dt / 1000
      assert.ok(
        moved <= expectedMove * 1.001 + 0.5,
        `continuity jump ${moved}m over ${dt}ms (max ${expectedMove}) round ${round}`,
      )
    }

    // Sample at every approximate segment boundary from both sides.
    let cumulative = 0
    for (let s = 0; s < segmentLengths.length; s++) {
      cumulative += segmentLengths[s]
      const boundaryTime = (cumulative / speedMps) * 1000
      const before = JSON.parse(core.route_sample(Math.max(0, boundaryTime - 0.05)))
      const at = JSON.parse(core.route_sample(boundaryTime))
      const after = JSON.parse(core.route_sample(boundaryTime + 0.05))
      const jumpBefore = core.haversine_meters(before.latitude, before.longitude, at.latitude, at.longitude)
      const jumpAfter = core.haversine_meters(at.latitude, at.longitude, after.latitude, after.longitude)
      assert.ok(jumpBefore <= speedMps * 0.00005 + 0.3, `boundary before ${s} jump=${jumpBefore}`)
      assert.ok(jumpAfter <= speedMps * 0.00005 + 0.3, `boundary after ${s} jump=${jumpAfter}`)
      const target = points[(s + 1) % points.length]
      close(at.latitude, target.latitude, 1e-4, `boundary lat ${s}`)
      close(at.longitude, target.longitude, 1e-4, `boundary lon ${s}`)
      samples += 3
    }

    // Looping routes repeat after one full traversal.
    if (looping) {
      const period = (exactTotal / speedMps) * 1000
      for (const elapsed of [1234.5, duration * 0.23, duration * 0.61]) {
        const a = JSON.parse(core.route_sample(elapsed))
        const b = JSON.parse(core.route_sample(elapsed + period))
        const drift = core.haversine_meters(a.latitude, a.longitude, b.latitude, b.longitude)
        assert.ok(drift <= 0.15, `loop periodic drift ${drift}m at ${elapsed}ms`)
        samples++
      }
    }
    routeCases++
  }

  assert.equal(routeCases, 6)
  assert.ok(samples >= 120)
  t.diagnostic(`sim-ui-core route cases=${routeCases} samples=${samples}`)
})

test('sim-ui-core fuzz: Haversine distance is symmetric, zero on self and satisfies triangle inequality', t => {
  const core = makeSimUiCore({})
  const rng = makeRng(0x48415645)
  const points = [
    { lat: 0, lon: 0 },
    { lat: 90, lon: 0 },
    { lat: -90, lon: 0 },
    { lat: 0, lon: 180 },
    { lat: 0, lon: -180 },
    { lat: 37.7955, lon: -122.3937 },
  ]
  for (let i = 0; i < 500; i++) {
    points.push({ lat: rng() * 180 - 90, lon: rng() * 360 - 180 })
  }
  let triples = 0
  const triplesToCheck = 600
  for (let i = 0; i < triplesToCheck; i++) {
    const a = i < points.length ? points[i] : points[randInt(rng, points.length)]
    const b = points[randInt(rng, points.length)]
    const c = points[randInt(rng, points.length)]
    const dab = core.haversine_meters(a.lat, a.lon, b.lat, b.lon)
    const dba = core.haversine_meters(b.lat, b.lon, a.lat, a.lon)
    const dbc = core.haversine_meters(b.lat, b.lon, c.lat, c.lon)
    const dac = core.haversine_meters(a.lat, a.lon, c.lat, c.lon)
    assert.ok(Number.isFinite(dab) && dab >= 0)
    close(dab, dba, 1e-6, `haversine symmetry ${i}`)
    close(core.haversine(a.lat, a.lon, b.lat, b.lon), dab, 1e-6)
    close(core.haversine_distance(a.lat, a.lon, b.lat, b.lon), dab, 1e-6)
    close(core.haversine_distance_meters(a.lat, a.lon, b.lat, b.lon), dab, 1e-6)
    const self = core.haversine_meters(a.lat, a.lon, a.lat, a.lon)
    assert.ok(self <= 1e-9, `self distance ${self}`)
    assert.ok(dac <= dab + dbc + 1e-6, `triangle inequality ${i}: ${dac} > ${dab} + ${dbc}`)
    assert.ok(dab <= dac + dbc + 1e-6)
    assert.ok(dbc <= dab + dac + 1e-6)
    assert.ok(dab <= 2 * Math.PI * 6371000 + 1e-6)
    triples++
  }

  // Bearing stays in [0, 360) across the same geometry corpus.
  for (let i = 0; i < 300; i++) {
    const a = points[randInt(rng, points.length)]
    const b = points[randInt(rng, points.length)]
    const bearing = core.bearing_degrees(a.lat, a.lon, b.lat, b.lon)
    assert.ok(Number.isFinite(bearing) && bearing >= 0 && bearing <= 360, `bearing ${bearing}`)
  }
  assert.equal(triples, 600)
  t.diagnostic(`sim-ui-core haversine triples=${triples} points=${points.length}`)
})

test('sim-ui-core fuzz: network-mock priority selection is deterministic and respects method filters', t => {
  const rng = makeRng(0x4d4f434b)
  const url = '/api/items'
  const methods = ['GET', 'POST', 'PUT', 'DELETE']
  const ruleMethods = ['GET', 'POST', 'DELETE', '*']
  let scenarios = 0
  let selections = 0

  for (let round = 0; round < 30; round++) {
    const core = makeSimUiCore({})
    assert.equal(core.mock_clear(), 0)
    const ruleCount = 1 + randInt(rng, 12)
    const rules = []
    for (let r = 0; r < ruleCount; r++) {
      const rule = {
        id: `r-${round}-${r}`,
        url,
        mode: 'exact',
        method: pick(rng, ruleMethods),
        status: 200 + randInt(rng, 200),
        priority: randInt(rng, 21) - 5,
      }
      // Occasionally include a distractor that must never match the URL.
      if (rng() < 0.25) {
        const distractor = {
          id: `d-${round}-${r}`, url: `/other/${r}`, mode: 'exact',
          method: 'GET', status: 299, priority: 1000,
        }
        assert.equal(core.mock_add(distractor.id, distractor.url, distractor.mode, distractor.method, distractor.status, distractor.priority), true)
      }
      rules.push(rule)
      assert.equal(core.mock_add(rule.id, rule.url, rule.mode, rule.method, rule.status, rule.priority), true)
    }
    const listed = JSON.parse(core.mock_list())
    assert.equal(listed.length, Number(core.mock_count()))
    const liveRules = listed.filter(rule => rule.url === url)

    for (const queryMethod of methods) {
      const candidates = liveRules.filter(rule => rule.method === '*' || rule.method.toUpperCase() === queryMethod)
      let expected = null
      for (const rule of candidates) {
        if (expected === null || rule.priority > expected.priority) expected = rule
      }
      const calls = () => ({
        index: Number(core.mock_match_index(url, queryMethod)),
        matches: core.mock_matches(url, queryMethod),
        status: Number(core.mock_match_status(url, queryMethod)),
        id: core.mock_match_id(url, queryMethod),
        json: core.mock_match(url, queryMethod),
        result: JSON.parse(core.mock_match_result(url, queryMethod)),
      })
      const first = calls()
      const second = calls()
      assert.deepEqual(second, first, `match calls deterministic round ${round} ${queryMethod}`)
      if (expected === null) {
        assert.equal(first.index, 0)
        assert.equal(first.matches, false)
        assert.equal(first.status, 0)
        assert.equal(first.id, '')
        assert.equal(first.json, 'null')
        assert.equal(first.result.matched, false)
      } else {
        assert.equal(first.index, expected.index + 1, `winner index round ${round} ${queryMethod}`)
        assert.equal(first.matches, true)
        assert.equal(first.status, expected.status)
        assert.equal(first.id, expected.id)
        const parsed = JSON.parse(first.json)
        assert.equal(parsed.id, expected.id)
        assert.equal(parsed.index, expected.index)
        assert.equal(parsed.url, url)
        assert.equal(parsed.status, expected.status)
        assert.equal(parsed.priority, expected.priority)
        assert.equal(parsed.match, 'exact')
        assert.equal(first.result.matched, true)
        assert.equal(first.result.id, expected.id)
        assert.equal(first.result.status, expected.status)
      }
      // URL filters at the matcher layer.
      assert.equal(core.mock_match_index('/definitely/other', queryMethod), 0)
      assert.equal(core.mock_matches('/definitely/other', queryMethod), false)
      assert.equal(core.mock_match('/definitely/other', queryMethod), 'null')
      selections++
    }

    // Removing the current winner must deterministically reveal the next candidate.
    if (rules.length > 0) {
      const removal = rules[randInt(rng, rules.length)]
      assert.equal(core.mock_remove(removal.id), true)
      assert.equal(core.mock_remove(removal.id), false)
      const remaining = JSON.parse(core.mock_list()).filter(rule => rule.url === url)
      for (const queryMethod of methods) {
        const candidates = remaining.filter(rule => rule.method === '*' || rule.method.toUpperCase() === queryMethod)
        let expected = null
        for (const rule of candidates) {
          if (expected === null || rule.priority > expected.priority) expected = rule
        }
        const gotIndex = Number(core.mock_match_index(url, queryMethod))
        assert.equal(gotIndex, expected === null ? 0 : expected.index + 1, `after removal round ${round} ${queryMethod}`)
        if (expected !== null) assert.equal(core.mock_match_id(url, queryMethod), expected.id)
      }
    }
    scenarios++
  }

  // Explicit tie-break: equal priorities keep insertion order; higher priority wins.
  const tie = makeSimUiCore({})
  assert.equal(tie.mock_add('a', '/tie', 'exact', 'GET', 201, 5), true)
  assert.equal(tie.mock_add('b', '/tie', 'exact', 'GET', 202, 5), true)
  assert.equal(tie.mock_add('c', '/tie', 'exact', 'GET', 203, 9), true)
  assert.equal(tie.mock_add('d', '/tie', 'exact', 'GET', 204, 9), true)
  assert.equal(tie.mock_match_id('/tie', 'GET'), 'c')
  assert.equal(tie.mock_match_status('/tie', 'GET'), 203)
  assert.equal(tie.mock_remove('c'), true)
  assert.equal(tie.mock_match_id('/tie', 'GET'), 'd')
  assert.equal(tie.mock_remove('d'), true)
  assert.equal(tie.mock_match_id('/tie', 'GET'), 'a')
  assert.equal(tie.mock_remove('a'), true)
  assert.equal(tie.mock_match_id('/tie', 'GET'), 'b')
  selections += 6

  assert.equal(scenarios, 30)
  t.diagnostic(`sim-ui-core mock scenarios=${scenarios} method selections=${selections}`)
})
