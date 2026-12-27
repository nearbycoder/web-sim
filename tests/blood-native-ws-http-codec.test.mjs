import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeCodec from '../runtime/wasm/ws-http-codec.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const api = makeCodec({})
const encoder = new TextEncoder()
const decoder = new TextDecoder()
const U64_MAX = Number(0xffffffffffffffffn)
const U64_MAX_ARG = 0xffffffffffffffffn

const INPUT = api.input_base()
const OUTPUT = api.output_base()

// Metadata cell indices mirrored from src/util.blood.
const CELL_ERROR = 0
const CELL_LENGTH = 2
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
const CELL_SSE_EVENT_OFF = 64
const CELL_SSE_EVENT_LEN = 65
const CELL_SSE_ID_OFF = 66
const CELL_SSE_ID_LEN = 67
const CELL_SSE_DATA_OFF = 68
const CELL_SSE_DATA_LEN = 69
const CELL_SSE_RETRY = 70
const CELL_SSE_FLAGS = 71
const CELL_SSE_CONSUMED = 72
const CELL_URL_PORT = 86
const CELL_URL_FLAGS = 93

const ERR_TRUNCATED = 2
const ERR_OUTPUT = 5
const ERR_PERCENT = 7
const ERR_URL = 8
const ERR_PATH = 9
const ERR_WS = 10
const ERR_HTTP = 11
const ERR_NOTFOUND = 12

function write(offset, data) {
  const bytes = typeof data === 'string' ? encoder.encode(data) : data
  api.bytes.set(bytes, offset)
  return bytes.length
}

function readBytes(offset, length) {
  return api.bytes.slice(offset, offset + length)
}

function readText(offset, length) {
  return decoder.decode(readBytes(offset, length))
}

test('ws-http-codec is a zero-import, zero-unsafe pure Blood Wasm package', () => {
  const sourceDir = resolve(root, 'blood/ws-http-codec/src')
  const source = readdirSync(sourceDir)
    .filter(name => name.endsWith('.blood'))
    .map(name => readFileSync(resolve(sourceDir, name), 'utf8'))
    .join('\n')
  const abi = JSON.parse(readFileSync(resolve(root, 'blood/ws-http-codec/abi.json'), 'utf8'))
  const generated = readFileSync(resolve(root, 'runtime/wasm/ws-http-codec.mjs'), 'utf8')

  assert.equal(abi.imports.length, 0)
  assert.equal(abi.ws.kind, 'bytes')
  assert.equal(abi.ws.count, 16 * 1024 * 1024)
  assert.match(generated, /"imports":\[\]/)
  assert.ok(!/std\.Unsafe|\bextern\b|\blet\s+mut\b|\bstatic\b/.test(source),
    'Blood sources must have no unsafe blocks, externs, let mut, or static globals')
  assert.equal(api.blood, true)
  assert.equal(api.workspace_size(), 16 * 1024 * 1024)
  assert.equal(api.workspace_size(), abi.ws.count)
  assert.equal(api.meta_limit(), 65536)
  assert.equal(api.input_base(), 65536)
  assert.equal(api.output_base(), 8388608)
  assert.equal(api.input_base() + api.input_size(), api.output_base())
  assert.equal(api.output_base() + api.output_size(), api.workspace_size())
  assert.equal(api.bytes.length, abi.ws.count)
  assert.ok(abi.exports.some(e => e.name === 'http_parse_request'))
  assert.ok(abi.exports.some(e => e.name === 'http_chunked_decode'))
  assert.ok(abi.exports.some(e => e.name === 'ws_frame_encode'))
  assert.ok(abi.exports.some(e => e.name === 'ws_accept_key'))
  assert.ok(abi.exports.some(e => e.name === 'sse_parse_event'))
  assert.ok(abi.exports.some(e => e.name === 'url_parse'))
  assert.ok(abi.exports.some(e => e.name === 'path_sanitize'))
})

test('HTTP/1.1 request parser handles request line, headers, content length and body', () => {
  const raw = 'GET /items/42?sort=asc&limit=5 HTTP/1.1\r\n' +
    'Host: example.com\r\n' +
    'Content-Type: application/json\r\n' +
    'Content-Length: 11\r\n' +
    'X-Empty: \r\n' +
    '\r\nhello world'
  const n = write(INPUT, raw)
  const consumed = api.http_parse_request(INPUT, n)
  assert.equal(Number(consumed), raw.indexOf('\r\n\r\n') + 4)
  assert.equal(api.last_error(), 0)
  assert.equal(api.http_header_count(), 4)
  assert.equal(readText(Number(api.meta(CELL_HTTP_METHOD_OFF)), Number(api.meta(CELL_HTTP_METHOD_LEN))), 'GET')
  assert.equal(readText(Number(api.meta(CELL_HTTP_TARGET_OFF)), Number(api.meta(CELL_HTTP_TARGET_LEN))), '/items/42?sort=asc&limit=5')
  assert.equal(readText(Number(api.meta(CELL_HTTP_PATH_OFF)), Number(api.meta(CELL_HTTP_PATH_LEN))), '/items/42')
  assert.equal(readText(Number(api.meta(CELL_HTTP_QUERY_OFF)), Number(api.meta(CELL_HTTP_QUERY_LEN))), 'sort=asc&limit=5')
  assert.equal(api.meta(CELL_HTTP_VERSION_MAJOR), 1)
  assert.equal(api.meta(CELL_HTTP_VERSION_MINOR), 1)
  assert.equal(api.meta(CELL_HTTP_CONTENT_LENGTH), 11)
  assert.equal(api.meta(CELL_HTTP_FLAGS) & 2, 2)
  assert.equal(Number(api.meta(CELL_HTTP_BODY_OFF)), INPUT + consumed)
  assert.equal(api.meta(CELL_HTTP_BODY_LEN), 11)

  // Case-insensitive header lookup and indexed header extraction.
  const nameAt = 200000
  write(nameAt, 'cOnTeNt-TyPe')
  let vn = api.http_header_get(nameAt, 12, OUTPUT, 256)
  assert.equal(api.last_error(), 0)
  assert.equal(readText(OUTPUT, Number(vn)), 'application/json')
  let hn = api.http_header_name(0, OUTPUT + 512, 64)
  let hv = api.http_header_value(0, OUTPUT + 640, 64)
  assert.equal(readText(OUTPUT + 512, Number(hn)), 'Host')
  assert.equal(readText(OUTPUT + 640, Number(hv)), 'example.com')
  write(nameAt + 32, 'Content')
  assert.equal(api.http_header_get(nameAt + 32, 7, OUTPUT, 256), U64_MAX)
  assert.equal(api.last_error(), ERR_NOTFOUND)

  // Body decode honors Content-Length from the parsed metadata.
  const body = api.http_body_decode(INPUT + consumed, 11, OUTPUT + 1024, 64)
  assert.equal(api.last_error(), 0)
  assert.equal(Number(body), 11)
  assert.equal(readText(OUTPUT + 1024, 11), 'hello world')

  // Header count/name/value sanity through the public wrappers.
  assert.equal(api.http_header_count(), 4)
  assert.equal(Number(api.http_header_name(0, OUTPUT + 2048, 32)), 4)
  assert.equal(readText(OUTPUT + 2048, 4), 'Host')
  assert.equal(Number(api.http_header_value(0, OUTPUT + 2048, 32)), 11)
  assert.equal(readText(OUTPUT + 2048, 11), 'example.com')
})

test('HTTP/1.1 response parser handles status line, reason and headers', () => {
  const raw = 'HTTP/1.1 201 Created\r\n' +
    'Content-Type: text/plain\r\n' +
    'Content-Length: 5\r\n' +
    'Connection: keep-alive\r\n' +
    '\r\nhello'
  const n = write(INPUT, raw)
  const consumed = api.http_parse_response(INPUT, n)
  assert.equal(Number(consumed), raw.indexOf('\r\n\r\n') + 4)
  assert.equal(api.last_error(), 0)
  assert.equal(api.meta(CELL_HTTP_STATUS), 201)
  assert.equal(readText(Number(api.meta(CELL_HTTP_REASON_OFF)), Number(api.meta(CELL_HTTP_REASON_LEN))), 'Created')
  assert.equal(readText(Number(api.meta(CELL_HTTP_METHOD_OFF)), Number(api.meta(CELL_HTTP_METHOD_LEN))), '')
  assert.equal(api.http_header_count(), 3)
  write(200100, 'connection')
  const c = api.http_header_get(200100, 10, OUTPUT, 64)
  assert.equal(api.last_error(), 0)
  assert.equal(readText(OUTPUT, Number(c)), 'keep-alive')
  assert.equal(api.meta(CELL_HTTP_FLAGS) & 8, 8)
  const body = api.http_body_decode(INPUT + consumed, 5, OUTPUT + 100, 32)
  assert.equal(readText(OUTPUT + 100, Number(body)), 'hello')

  // Chunked response detection and body decoding through parsed metadata.
  const chunked = 'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n' +
    '4\r\nWiki\r\n5;ext=1\r\npedia\r\n0\r\nX-Trailer: yes\r\n\r\n'
  const cn = write(INPUT, chunked)
  const cc = api.http_parse_response(INPUT, cn)
  assert.notEqual(cc, U64_MAX)
  assert.equal(api.meta(CELL_HTTP_FLAGS) & 1, 1)
  const bo = Number(api.meta(CELL_HTTP_BODY_OFF))
  const bl = Number(api.meta(CELL_HTTP_BODY_LEN))
  const decoded = api.http_body_decode(bo, bl, OUTPUT + 256, 128)
  assert.equal(api.last_error(), 0)
  assert.equal(Number(decoded), 9)
  assert.equal(readText(OUTPUT + 256, 9), 'Wikipedia')
})

test('HTTP chunked transfer bodies encode and decode, including binary data', () => {
  const encoded = api.http_chunked_encode_bytes('abcdefg', 3)
  assert.equal(encoded, '3\r\nabc\r\n3\r\ndef\r\n1\r\ng\r\n0\r\n\r\n')
  const decoded = api.http_chunked_decode_bytes('3\r\nabc\r\n3\r\ndef\r\n1\r\ng\r\n0\r\n\r\n')
  assert.equal(decoded, 'abcdefg')

  // Workspace API supports binary bytes without UTF-8 conversion.
  const binary = new Uint8Array([0, 1, 2, 127, 128, 254, 255, 65, 66, 67])
  write(INPUT, binary)
  const encLen = api.http_chunked_encode(INPUT, binary.length, 4, OUTPUT, 256)
  const expectedWire = Uint8Array.from([
    ...encoder.encode('4\r\n'), 0, 1, 2, 127,
    ...encoder.encode('\r\n4\r\n'), 128, 254, 255, 65,
    ...encoder.encode('\r\n2\r\n'), 66, 67,
    ...encoder.encode('\r\n0\r\n\r\n'),
  ])
  assert.equal(Number(encLen), expectedWire.length)
  assert.deepEqual(Array.from(readBytes(OUTPUT, Number(encLen))), Array.from(expectedWire))

  const out2 = OUTPUT + 4096
  const decLen = api.http_chunked_decode(OUTPUT, Number(encLen), out2, 256)
  assert.equal(api.last_error(), 0)
  assert.equal(Number(decLen), binary.length)
  assert.deepEqual(Array.from(readBytes(out2, Number(decLen))), Array.from(binary))

  // Truncated and malformed chunked bodies fail with the right error codes.
  write(INPUT, '5\r\nhello')
  assert.equal(api.http_chunked_decode(INPUT, 8, OUTPUT, 64), U64_MAX)
  assert.equal(api.last_error(), ERR_TRUNCATED)
  write(INPUT, 'zz\r\nhello\r\n0\r\n\r\n')
  assert.equal(api.http_chunked_decode(INPUT, 15, OUTPUT, 64), U64_MAX)
  assert.equal(api.last_error(), ERR_HTTP)
  assert.equal(api.http_chunked_decode_bytes('4\r\nabc'), '')
  assert.equal(api.last_error(), ERR_TRUNCATED)
})

test('HTTP serializers build parseable requests and responses', () => {
  const request = api.http_serialize_request_bytes(
    'POST', '/api/items?q=1', 'Host: example.com\r\nContent-Type: text/plain\r\n', 'hello')
  assert.equal(request, 'POST /api/items?q=1 HTTP/1.1\r\nHost: example.com\r\nContent-Type: text/plain\r\n\r\nhello')
  const rn = write(INPUT, request)
  const rc = api.http_parse_request(INPUT, rn)
  assert.notEqual(rc, U64_MAX)
  assert.equal(api.last_error(), 0)
  assert.equal(readText(Number(api.meta(CELL_HTTP_PATH_OFF)), Number(api.meta(CELL_HTTP_PATH_LEN))), '/api/items')
  assert.equal(readText(Number(api.meta(CELL_HTTP_QUERY_OFF)), Number(api.meta(CELL_HTTP_QUERY_LEN))), 'q=1')
  assert.equal(Number(api.meta(CELL_HTTP_BODY_LEN)), 5)
  assert.equal(readText(Number(api.meta(CELL_HTTP_BODY_OFF)), 5), 'hello')

  const response = api.http_serialize_response_bytes(
    201, 'Created', 'Content-Type: application/json\r\nContent-Length: 2\r\n', '{}')
  assert.equal(response, 'HTTP/1.1 201 Created\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}')
  const sn = write(INPUT, response)
  api.http_parse_response(INPUT, sn)
  assert.equal(api.last_error(), 0)
  assert.equal(api.meta(CELL_HTTP_STATUS), 201)
  assert.equal(readText(Number(api.meta(CELL_HTTP_REASON_OFF)), Number(api.meta(CELL_HTTP_REASON_LEN))), 'Created')
  assert.equal(api.meta(CELL_HTTP_CONTENT_LENGTH), 2)

  // Workspace serializers preserve binary bodies.
  const body = new Uint8Array([0, 255, 1, 254])
  write(INPUT + 1, body)
  const methodOff = 300000
  const targetOff = 300100
  const headersOff = 300200
  const out = OUTPUT + 8192
  write(methodOff, 'PUT')
  write(targetOff, '/bin')
  write(headersOff, 'Host: h\r\n')
  const n = api.http_serialize_request(methodOff, 3, targetOff, 4, headersOff, 9,
    INPUT + 1, 4, out, 256)
  assert.equal(api.last_error(), 0)
  const prefix = 'PUT /bin HTTP/1.1\r\nHost: h\r\n\r\n'
  assert.equal(readText(out, prefix.length), prefix)
  assert.deepEqual(Array.from(readBytes(out + prefix.length, 4)), [0, 255, 1, 254])
  assert.equal(Number(n), prefix.length + 4)

  // Too-small output fails cleanly.
  assert.equal(api.http_serialize_response(200, targetOff, 0, headersOff, 0,
    INPUT + 1, 4, out, 4), U64_MAX)
  assert.equal(api.last_error(), ERR_OUTPUT)
})

test('RFC 6455 Sec-WebSocket-Accept derivation matches the standard vector', () => {
  const key = 'dGhlIHNhbXBsZSBub25jZQ=='
  const expected = 's3pPLMBiTxaQ9kYGzzhZRbK+xOo='
  write(INPUT, key)
  const n = api.ws_accept_key(INPUT, key.length, OUTPUT, 128)
  assert.equal(api.last_error(), 0)
  assert.equal(Number(n), 28)
  assert.equal(readText(OUTPUT, 28), expected)
  assert.equal(api.ws_accept_key_bytes(key), expected)
  write(INPUT, 'bad')
  assert.equal(api.ws_accept_key(INPUT, 3, OUTPUT, 10), U64_MAX)
  assert.equal(api.last_error(), ERR_OUTPUT)
})

test('RFC 6455 WebSocket frames encode/decode short, 126-byte and >65KB payloads', () => {
  // Masked short text frame: RFC 6455 section 5.7 example mask 37 fa 21 3d.
  const hello = encoder.encode('Hello')
  write(INPUT, hello)
  const maskKey = 0x37fa213d
  const n = api.ws_frame_encode(INPUT, hello.length, 1, 1, 1, maskKey, OUTPUT, 256)
  assert.equal(api.last_error(), 0)
  assert.equal(Number(n), 11)
  assert.equal(Array.from(readBytes(OUTPUT, 11)).map(b => b.toString(16).padStart(2, '0')).join(' '),
    '81 85 37 fa 21 3d 7f 9f 4d 51 58')
  assert.equal(api.meta(CELL_WS_FIN), 1)
  assert.equal(api.meta(CELL_WS_OPCODE), 1)
  assert.equal(api.meta(CELL_WS_MASKED), 1)
  assert.equal(api.meta(CELL_WS_MASK_KEY), maskKey)
  assert.equal(api.meta(CELL_WS_PAYLOAD_LEN), 5)
  assert.equal(api.meta(CELL_WS_HEADER_LEN), 6)
  assert.equal(api.meta(CELL_WS_FRAME_LEN), 11)

  // Decode copy unmasks without mutating the wire frame.
  const payloadOut = OUTPUT + 512
  const decoded = api.ws_frame_decode_copy(OUTPUT, 11, payloadOut, 64, 1)
  assert.equal(api.last_error(), 0)
  assert.equal(Number(decoded), 5)
  assert.equal(readText(payloadOut, 5), 'Hello')
  assert.equal(api.meta(CELL_WS_PAYLOAD_OFF), OUTPUT + 6)
  assert.equal(api.meta(CELL_WS_PAYLOAD_LEN), 5)

  // Decode in place unmasks the payload in the original buffer.
  const frame2 = OUTPUT + 1024
  api.bytes.set(readBytes(OUTPUT, 11), frame2)
  const frameLen = api.ws_frame_decode(frame2, 11, 1)
  assert.equal(Number(frameLen), 11)
  const payloadOff = Number(api.meta(CELL_WS_PAYLOAD_OFF))
  assert.equal(readText(payloadOff, 5), 'Hello')
  assert.equal(api.meta(CELL_WS_FIN), 1)
  assert.equal(api.meta(CELL_WS_OPCODE), 1)
  assert.equal(api.meta(CELL_WS_MASKED), 1)
  assert.equal(api.meta(CELL_WS_MASK_KEY), maskKey)

  // Standalone masking/unmasking helper is symmetric.
  write(INPUT, hello)
  assert.equal(api.ws_mask(INPUT, 5, maskKey), 5)
  assert.deepEqual(Array.from(readBytes(INPUT, 5)), [0x7f, 0x9f, 0x4d, 0x51, 0x58])
  assert.equal(api.ws_unmask(INPUT, 5, maskKey), 5)
  assert.equal(readText(INPUT, 5), 'Hello')

  // 126-byte payload uses the 16-bit extended length field.
  const p126 = new Uint8Array(126).map((_, i) => (i * 13) & 255)
  write(INPUT, p126)
  const n126 = api.ws_frame_encode(INPUT, 126, 1, 2, 0, 0, OUTPUT + 2048, 512)
  assert.equal(Number(n126), 130)
  assert.deepEqual(Array.from(readBytes(OUTPUT + 2048, 4)), [0x82, 0x7e, 0x00, 0x7e])
  const d126 = api.ws_frame_decode_copy(OUTPUT + 2048, 130, OUTPUT + 3072, 512, 1)
  assert.equal(api.last_error(), 0)
  assert.equal(Number(d126), 126)
  assert.deepEqual(Array.from(readBytes(OUTPUT + 3072, 126)), Array.from(p126))
  assert.equal(api.meta(CELL_WS_HEADER_LEN), 4)
  assert.equal(api.meta(CELL_WS_PAYLOAD_LEN), 126)

  // 70000-byte payload uses the 64-bit extended length field (and masking).
  const big = new Uint8Array(70000).map((_, i) => (i * 7 + 3) & 255)
  write(INPUT + 4096, big)
  const bigOut = OUTPUT + 200000
  const bigKey = 0x01020304
  const nBig = api.ws_frame_encode(INPUT + 4096, big.length, 1, 2, 1, bigKey, bigOut, 100000)
  assert.equal(api.last_error(), 0)
  assert.equal(Number(nBig), 14 + 70000)
  const header = readBytes(bigOut, 10)
  assert.equal(header[0], 0x82)
  assert.equal(header[1], 0xff)
  let declared = 0n
  for (let i = 2; i < 10; i++) declared = (declared << 8n) | BigInt(header[i])
  assert.equal(declared, 70000n)
  assert.deepEqual(Array.from(readBytes(bigOut + 10, 4)), [1, 2, 3, 4])

  const bigDecodedOut = OUTPUT + 500000
  const nBigDec = api.ws_frame_decode_copy(bigOut, Number(nBig), bigDecodedOut, 80000, 1)
  assert.equal(api.last_error(), 0)
  assert.equal(Number(nBigDec), 70000)
  assert.equal(api.meta(CELL_WS_HEADER_LEN), 14)
  assert.equal(api.meta(CELL_WS_MASKED), 1)
  assert.equal(api.meta(CELL_WS_PAYLOAD_LEN), 70000)
  assert.deepEqual(Array.from(readBytes(bigDecodedOut, 70000)), Array.from(big))

  // Unmasked >65KB frame decodes without XOR too.
  const nBigPlain = api.ws_frame_encode(INPUT + 4096, big.length, 1, 2, 0, 0, bigOut, 100000)
  assert.equal(Number(nBigPlain), 10 + 70000)
  const nBigPlainDec = api.ws_frame_decode_copy(bigOut, Number(nBigPlain), bigDecodedOut, 80000, 1)
  assert.equal(Number(nBigPlainDec), 70000)
  assert.deepEqual(Array.from(readBytes(bigDecodedOut, 70000)), Array.from(big))
})

test('RFC 6455 control frames, continuation, RSV flags and frame errors', () => {
  // Ping control frame (opcode 9).
  write(INPUT, 'ping')
  let n = api.ws_frame_encode(INPUT, 4, 1, 9, 0, 0, OUTPUT, 64)
  assert.equal(Number(n), 6)
  assert.deepEqual(Array.from(readBytes(OUTPUT, 2)), [0x89, 0x04])
  let d = api.ws_frame_decode_copy(OUTPUT, Number(n), OUTPUT + 128, 32, 1)
  assert.equal(Number(d), 4)
  assert.equal(readText(OUTPUT + 128, 4), 'ping')
  assert.equal(api.meta(CELL_WS_OPCODE), 9)
  assert.equal(api.meta(CELL_WS_FIN), 1)

  // Close (8), pong (10) and continuation (0, FIN=0).
  for (const opcode of [8, 10, 0]) {
    const fin = opcode === 0 ? 0 : 1
    n = api.ws_frame_encode(INPUT, 4, fin, opcode, 0, 0, OUTPUT + 256, 64)
    assert.equal(api.last_error(), 0)
    d = api.ws_frame_decode_copy(OUTPUT + 256, Number(n), OUTPUT + 384, 32, 1)
    assert.equal(Number(d), 4)
    assert.equal(api.meta(CELL_WS_OPCODE), opcode)
    assert.equal(api.meta(CELL_WS_FIN), fin)
  }

  // Raw encoder can set RSV bits; decoder exposes them.
  write(INPUT, 'body')
  n = api.ws_frame_encode_raw(INPUT, 4, 0xc2, 0, 0, OUTPUT + 512, 64)
  assert.equal(Number(n), 6)
  assert.equal(api.bytes[OUTPUT + 512], 0xc2)
  d = api.ws_frame_decode_copy(OUTPUT + 512, Number(n), OUTPUT + 640, 32, 1)
  assert.equal(Number(d), 4)
  assert.equal(api.meta(CELL_WS_FIN), 1)
  assert.equal(api.meta(CELL_WS_RSV1), 1)
  assert.equal(api.meta(CELL_WS_OPCODE), 2)

  // Truncated header/payload and reserved opcodes fail.
  api.bytes[OUTPUT + 700] = 0x81
  assert.equal(api.ws_frame_decode(OUTPUT + 700, 1, 0), U64_MAX)
  assert.equal(api.last_error(), ERR_TRUNCATED)
  api.bytes[OUTPUT + 700] = 0x81
  api.bytes[OUTPUT + 701] = 0x7e
  api.bytes[OUTPUT + 702] = 0
  assert.equal(api.ws_frame_decode(OUTPUT + 700, 3, 0), U64_MAX)
  assert.equal(api.last_error(), ERR_TRUNCATED)
  api.bytes[OUTPUT + 710] = 0x83
  api.bytes[OUTPUT + 711] = 0
  assert.equal(api.ws_frame_decode(OUTPUT + 710, 2, 0), U64_MAX)
  assert.equal(api.last_error(), ERR_WS)
  // Output buffer too small on copy decode.
  write(INPUT, 'Hello')
  n = api.ws_frame_encode(INPUT, 5, 1, 1, 1, maskKey(), OUTPUT + 800, 64)
  assert.equal(api.ws_frame_decode_copy(OUTPUT + 800, Number(n), OUTPUT + 900, 4, 1), U64_MAX)
  assert.equal(api.last_error(), ERR_OUTPUT)
})

function maskKey() {
  return 0x37fa213d
}

test('SSE parser handles comments, event/id/retry fields and multiline data', () => {
  const raw = ': keepalive\r\nevent: update\r\nid: 42\r\ndata: line one\r\ndata: line two\r\nretry: 1500\r\n\r\n'
  const n = write(INPUT, raw)
  const consumed = api.sse_parse_event(INPUT, n, OUTPUT, 256)
  assert.equal(api.last_error(), 0)
  assert.equal(Number(consumed), raw.length)
  assert.equal(api.sse_consumed(), raw.length)
  assert.equal(Number(api.meta(CELL_SSE_DATA_LEN)), 17)
  assert.equal(readText(OUTPUT, 17), 'line one\nline two')
  assert.equal(api.meta(CELL_SSE_RETRY), 1500)
  assert.equal(api.meta(CELL_SSE_FLAGS), 15)
  const typeLen = api.sse_event_type(OUTPUT + 512, 64)
  assert.equal(readText(OUTPUT + 512, Number(typeLen)), 'update')
  const idLen = api.sse_event_id(OUTPUT + 640, 64)
  assert.equal(readText(OUTPUT + 640, Number(idLen)), '42')
  const dataLen = api.sse_event_data(OUTPUT + 768, 64)
  assert.equal(readText(OUTPUT + 768, Number(dataLen)), 'line one\nline two')

  // LF-only event without a trailing blank line is dispatched at EOF.
  const tail = 'data: tail\n'
  const tn = write(INPUT, tail)
  const tc = api.sse_parse_event(INPUT, tn, OUTPUT + 1024, 128)
  assert.equal(Number(tc), tail.length)
  assert.equal(api.meta(CELL_SSE_FLAGS), 4)
  assert.equal(readText(OUTPUT + 1024, Number(api.meta(CELL_SSE_DATA_LEN))), 'tail')

  // Comment-only block consumes bytes with no event fields.
  const comment = ': just a comment\n\n'
  const cn = write(INPUT, comment)
  const cc = api.sse_parse_event(INPUT, cn, OUTPUT + 1280, 128)
  assert.equal(Number(cc), comment.length)
  assert.equal(api.meta(CELL_SSE_FLAGS), 0)
  assert.equal(api.last_error(), 0)
})

test('SSE formatter emits event/id/retry/data lines and round-trips through the parser', () => {
  const evOff = 320000
  const dataOff = 320100
  const idOff = 320300
  write(evOff, 'update')
  write(dataOff, 'line1\nline2')
  write(idOff, '42')
  const n = api.sse_format_event(evOff, 6, dataOff, 11, idOff, 2, 1500, OUTPUT, 256)
  assert.equal(api.last_error(), 0)
  const expected = 'event: update\nid: 42\nretry: 1500\ndata: line1\ndata: line2\n\n'
  assert.equal(readText(OUTPUT, Number(n)), expected)
  assert.equal(api.sse_format_event_bytes('update', 'line1\nline2', '42', 1500), expected)

  const roundTrip = write(INPUT, expected)
  const consumed = api.sse_parse_event(INPUT, roundTrip, OUTPUT + 1024, 256)
  assert.equal(Number(consumed), expected.length)
  assert.equal(api.sse_consumed(), expected.length)
  assert.equal(api.meta(CELL_SSE_RETRY), 1500)
  assert.equal(readText(OUTPUT + 1024, Number(api.meta(CELL_SSE_DATA_LEN))), 'line1\nline2')
  assert.equal(api.sse_event_type(OUTPUT + 1536, 64) > 0, true)
  assert.equal(readText(OUTPUT + 1536, 6), 'update')

  assert.equal(api.sse_format_data_bytes('a\nb'), 'data: a\ndata: b\n\n')
  const dataOnly = api.sse_format_data_bytes('hello')
  assert.equal(dataOnly, 'data: hello\n\n')
  assert.equal(api.sse_format_event_bytes('', 'hello', '', U64_MAX_ARG), dataOnly)
  assert.equal(api.sse_format_event_bytes('', '', '', U64_MAX_ARG), 'data: \n\n')

  // Empty output buffer fails with ERR_OUTPUT.
  assert.equal(api.sse_format_event(evOff, 6, dataOff, 11, idOff, 2, U64_MAX_ARG, OUTPUT, 2), U64_MAX)
  assert.equal(api.last_error(), ERR_OUTPUT)
})

test('URL parser handles scheme, userinfo, host, port, IPv6, path, query and fragment', () => {
  const url = 'https://user:pass@example.com:8443/a/b?x=1&y=2#frag'
  const n = write(INPUT, url)
  assert.equal(api.url_parse(INPUT, n), 1)
  assert.equal(api.last_error(), 0)
  assert.equal(api.url_port(), 8443)
  assert.equal(api.meta(CELL_URL_PORT), 8443)
  assert.equal(api.meta(CELL_URL_FLAGS), 3)
  const parts = [
    ['scheme', 'https'],
    ['userinfo', 'user:pass'],
    ['host', 'example.com'],
    ['path', '/a/b'],
    ['query', 'x=1&y=2'],
    ['fragment', 'frag'],
  ]
  for (const [name, expected] of parts) {
    const len = api['url_' + name](OUTPUT, 128)
    assert.equal(api.last_error(), 0, name)
    assert.equal(readText(OUTPUT, Number(len)), expected, name)
  }

  // Default ports for http/https/ws/wss and relative references.
  for (const [raw, port, flags, path] of [
    ['http://127.0.0.1/hello', 80, 2, '/hello'],
    ['https://example.com/', 443, 2, '/'],
    ['ws://example.com/socket', 80, 2, '/socket'],
    ['wss://example.com/socket', 443, 2, '/socket'],
    ['/src/app.js?v=3#top', 0, 0, '/src/app.js'],
  ]) {
    const un = write(INPUT, raw)
    assert.equal(api.url_parse(INPUT, un), 1, raw)
    assert.equal(api.url_port(), port, raw)
    assert.equal(api.url_flags(), flags, raw)
    const plen = api.url_path(OUTPUT, 128)
    assert.equal(readText(OUTPUT, Number(plen)), path, raw)
  }

  // IPv6 authority and default fragment/query absent handling.
  const ipv6 = 'http://[2001:db8::1]:8080/x?y=z'
  const in6 = write(INPUT, ipv6)
  assert.equal(api.url_parse(INPUT, in6), 1)
  assert.equal(api.url_port(), 8080)
  assert.equal(api.url_flags(), 7)
  let len = api.url_host(OUTPUT, 128)
  assert.equal(readText(OUTPUT, Number(len)), '[2001:db8::1]')
  len = api.url_query(OUTPUT, 128)
  assert.equal(readText(OUTPUT, Number(len)), 'y=z')
  len = api.url_fragment(OUTPUT, 128)
  assert.equal(Number(len), 0)

  // Invalid URLs are rejected with ERR_URL.
  for (const bad of ['', 'http://', 'http://host:99999/', 'http://host:0/', 'ht tp://x', '1http://x']) {
    const bn = write(INPUT, bad)
    assert.equal(api.url_parse(INPUT, bn), 0, bad)
    assert.equal(api.last_error(), ERR_URL, bad)
  }
})

test('percent encoding/decoding handles reserved bytes and malformed escapes', () => {
  const text = 'AZaz09-_.~ a/b?c=é'
  assert.equal(api.url_percent_encode(text), 'AZaz09-_.~%20a%2Fb%3Fc%3D%C3%A9')
  assert.equal(api.url_percent_decode('AZaz09-_.~%20a%2Fb%3Fc%3D%C3%A9'), text)
  assert.equal(api.url_percent_decode(api.url_percent_encode(text)), text)

  // Workspace APIs decode raw bytes including NUL and high bytes.
  const encoded = write(INPUT, '%00%ff%41')
  const n = api.url_percent_decode_ws(INPUT, encoded, OUTPUT, 64)
  assert.equal(api.last_error(), 0)
  assert.equal(Number(n), 3)
  assert.deepEqual(Array.from(readBytes(OUTPUT, 3)), [0, 255, 65])
  write(OUTPUT + 128, new Uint8Array([0, 255, 65]))
  const enc = api.url_percent_encode_ws(OUTPUT + 128, 3, OUTPUT + 256, 64)
  assert.equal(api.last_error(), 0)
  assert.equal(readText(OUTPUT + 256, Number(enc)), '%00%FFA')

  // Truncated or non-hex escapes fail with ERR_PERCENT.
  const bad = write(INPUT + 128, '%2')
  assert.equal(api.url_percent_decode_ws(INPUT + 128, bad, OUTPUT, 64), U64_MAX)
  assert.equal(api.last_error(), ERR_PERCENT)
  const badHex = write(INPUT + 256, '%GG')
  assert.equal(api.url_percent_decode_ws(INPUT + 256, badHex, OUTPUT, 64), U64_MAX)
  assert.equal(api.last_error(), ERR_PERCENT)
  const tooSmall = api.url_percent_decode_ws(INPUT, encoded, OUTPUT, 1)
  assert.equal(tooSmall, U64_MAX)
  assert.equal(api.last_error(), ERR_OUTPUT)
})

test('path sanitizer strips traversal, dot segments, backslashes and encoded escapes', () => {
  const cases = [
    ['/a/../b/./c', '/b/c'],
    ['/../../etc/passwd', '/etc/passwd'],
    ['/%2e%2e/%2e%2e/etc', '/etc'],
    ['/a/%2e%2e/b', '/b'],
    ['//a///b', '/a/b'],
    ['/a\\..\\b', '/b'],
    ['/a/b/', '/a/b/'],
    ['/', '/'],
    ['/..', '/'],
    ['', '/'],
    ['relative/path', '/relative/path'],
    ['/a/%2Fb', '/a/b'],
  ]
  for (const [input, expected] of cases) {
    assert.equal(api.path_sanitize(input), expected, input)
    assert.equal(api.last_error(), 0, input)
  }

  // NUL escapes and raw NUL are rejected as unsafe paths.
  const nulInput = write(INPUT + 4096, '/a%00b')
  assert.equal(api.path_sanitize_ws(INPUT + 4096, nulInput, OUTPUT + 4096, 64), U64_MAX)
  assert.equal(api.last_error(), ERR_PATH)
  const rawNul = write(INPUT + 4096, new Uint8Array([47, 97, 0, 98]))
  assert.equal(api.path_sanitize_ws(INPUT + 4096, rawNul, OUTPUT + 4096, 64), U64_MAX)
  assert.equal(api.last_error(), ERR_PATH)

  // Workspace API handles percent-decoded binary paths with enough capacity.
  const pathIn = write(INPUT + 8192, '/alpha/./beta/../gamma/')
  const plen = api.path_sanitize_ws(INPUT + 8192, pathIn, OUTPUT + 8192, 256)
  assert.equal(api.last_error(), 0)
  assert.equal(readText(OUTPUT + 8192, Number(plen)), '/alpha/gamma/')
  // Too-small output buffer fails without truncation.
  assert.equal(api.path_sanitize_ws(INPUT + 8192, pathIn, OUTPUT + 8192, 2), U64_MAX)
  assert.equal(api.last_error(), ERR_OUTPUT)
})

test('query-string parser decodes keys and values and supports lookup', () => {
  const raw = '?a=1&b=hello+world&c=%2Fpath%3F&empty=&flag'
  const qOff = 400000
  const qLen = write(qOff, raw)
  assert.equal(api.query_parse(qOff, qLen), 5)
  assert.equal(api.last_error(), 0)
  assert.equal(api.query_count(), 5)

  const expected = [
    ['a', '1'],
    ['b', 'hello world'],
    ['c', '/path?'],
    ['empty', ''],
    ['flag', ''],
  ]
  for (let i = 0; i < expected.length; i++) {
    const kLen = api.query_key(i, OUTPUT, 128)
    assert.equal(api.last_error(), 0)
    assert.equal(readText(OUTPUT, Number(kLen)), expected[i][0])
    const vLen = api.query_value(i, OUTPUT + 256, 128)
    assert.equal(api.last_error(), 0)
    assert.equal(readText(OUTPUT + 256, Number(vLen)), expected[i][1])
  }

  // query_get matches against decoded keys and returns the decoded value.
  const key = 'b'
  const keyOff = 400600
  write(keyOff, key)
  const vlen = api.query_get(qOff, qLen, keyOff, key.length, OUTPUT + 512, 128)
  assert.equal(api.last_error(), 0)
  assert.equal(readText(OUTPUT + 512, Number(vlen)), 'hello world')
  write(keyOff, 'c')
  const cv = api.query_get(qOff, qLen, keyOff, 1, OUTPUT + 512, 128)
  assert.equal(readText(OUTPUT + 512, Number(cv)), '/path?')
  write(keyOff, 'zzz')
  assert.equal(api.query_get(qOff, qLen, keyOff, 3, OUTPUT + 512, 128), U64_MAX)
  assert.equal(api.last_error(), ERR_NOTFOUND)

  // Leading '?' is optional and empty query has zero pairs.
  const noQ = write(qOff, 'x=10&y=20')
  assert.equal(api.query_parse(qOff, noQ), 2)
  assert.equal(api.query_parse(qOff, 0), 0)
  assert.equal(api.query_get(qOff, noQ, keyOff, 0, OUTPUT + 512, 128), U64_MAX)
  assert.equal(api.last_error(), ERR_NOTFOUND)
})
