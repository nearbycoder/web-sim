import makeNetwork from './wasm/network.mjs'
import makeCodec from './wasm/ws-http-codec.mjs'
import { oilRefs } from './oil-refs.mjs'

const { refs, pin, access, call: networkCall, value: networkValue } = oilRefs()
export { networkCall, networkValue }

export const network = makeNetwork({
  ...access,
  invoke: (i, op, a, b) => pin(refs[i][op](refs[a], refs[b])),
  buffer: n => pin(new Uint8Array(n)),
  view: (i, start, end) => pin(refs[i].subarray(start, end)),
  write_bytes: (i, offset, source, count) => refs[i].set(refs[source].subarray(0, count), offset),
  write_word: (i, n) => new DataView(refs[i].buffer, refs[i].byteOffset, 4).setUint32(0, n),
  encode_json: i => pin(encoder.encode(JSON.stringify(refs[i].metadata))),
  decode_json: i => pin(JSON.parse(decoder.decode(refs[i]))),
  reject_packet: (message, limit) => { throw limit ? new RangeError(message) : new SyntaxError(message) },
  read_word: i => new DataView(refs[i].buffer, refs[i].byteOffset, 4).getUint32(0),
  text_index: (i, s, from) => {
    const pos = refs[i].indexOf(s, from)
    return pos < 0 ? refs[i].length : pos
  },
  resolve_url: (i, base) => URL.canParse(refs[i], refs[base]) ? pin(new URL(refs[i], refs[base])) : 0,
})
export const maxBody = network.max_body()
export const maxMetadata = network.max_metadata()
export const maxPacket = network.max_packet()
export const maxPart = network.max_part()
export const maxParts = network.max_parts()
export const methods = new Set(network.methods().split(' '))

// Keep guest headers (including redirects and Set-Cookie) inside the payload.
// Only lengths cross the Wasm boundary. JSON and raw payloads stay in place.
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })

export function pack(metadata, bytes = new Uint8Array()) {
  return networkValue(network.encode_packet, {metadata}, bytes)
}

export function unpack(packet) {
  return networkValue(network.decode_packet, packet)
}

// Stream responses begin with a normal metadata-only packet. Each following
// signed length describes a data part, zero ends the response and a negative
// value is the guest error code. Fetch chunk boundaries need not match these.
export function partLength(n) {
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setInt32(0, n)
  return bytes
}

export async function* responseParts(body) {
  const reader = body.getReader()
  const frame = {}
  try {
    for (;;) {
      if (!frame.pending?.length) {
        const next = await reader.read()
        if (next.done) throw new SyntaxError('Truncated guest response')
        frame.pending = next.value
      }
      switch (networkCall(network.next_record, frame)) {
        case 'more': break
        case 'metadata': yield JSON.parse(decoder.decode(frame.piece)); break
        case 'body': yield { body: frame.piece }; break
        case 'done': return
        case 'error': yield { error: frame.error | 0 }; return
        case 'invalid': throw new RangeError('Invalid stream metadata length')
        case 'overflow': throw new RangeError('Guest response exceeds stream limits')
      }
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

// Pure HTTP/1.1, chunked transfer, WebSocket frame, URL/query and path
// operations live in the zero-import Blood Wasm codec. All bytes stay inside
// its workspace; these helpers stage inputs and return ordinary JS values.
const FAIL = Number(0xffffffffffffffffn)
const codecDecoder = new TextDecoder()
let codecInstance
const codec = () => codecInstance ??= makeCodec({})

function byteInput(input) {
  if (typeof input === 'string') return encoder.encode(input)
  if (input instanceof ArrayBuffer) return new Uint8Array(input)
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
  throw new TypeError('Expected a string or byte view')
}

function stageInput(instance, input) {
  const bytes = byteInput(input)
  if (bytes.length > instance.input_size()) throw new RangeError('Codec input exceeds workspace')
  instance.bytes.set(bytes, instance.input_base())
  return bytes
}

function outputText(instance, length) {
  return codecDecoder.decode(instance.bytes.subarray(instance.output_base(), instance.output_base() + length))
}

function outputBytes(instance, length) {
  return instance.bytes.slice(instance.output_base(), instance.output_base() + length)
}

function succeeded(instance, result) {
  return result !== FAIL && instance.last_error() === 0
}

function storageError(instance, action) {
  return new RangeError(`${action} failed (${instance.last_error()})`)
}

export function parseUrl(input) {
  const instance = codec()
  const bytes = stageInput(instance, input)
  if (!instance.url_parse(instance.input_base(), bytes.length)) return null
  const part = fn => {
    const length = fn(instance.output_base(), instance.output_size())
    return succeeded(instance, length) ? outputText(instance, length) : ''
  }
  const flags = instance.url_flags()
  return {
    scheme: part(instance.url_scheme),
    userinfo: part(instance.url_userinfo),
    host: part(instance.url_host),
    port: instance.url_port(),
    path: part(instance.url_path),
    query: part(instance.url_query),
    fragment: part(instance.url_fragment),
    flags,
    explicitPort: !!(flags & 1),
    authority: !!(flags & 2),
    ipv6: !!(flags & 4),
  }
}

export function parseQuery(input) {
  const instance = codec()
  const bytes = stageInput(instance, input)
  const base = instance.input_base(), out = instance.output_base(), cap = instance.output_size()
  const count = instance.query_parse(base, bytes.length)
  if (count === FAIL) return null
  const pairs = []
  for (let index = 0; index < count; index++) {
    const keyLength = instance.query_key(index, out, cap)
    if (keyLength === FAIL) return null
    const key = outputText(instance, keyLength)
    const valueLength = instance.query_value(index, out, cap)
    if (valueLength === FAIL) return null
    pairs.push({ key, value: outputText(instance, valueLength) })
  }
  return pairs
}

export function queryValue(input, name) {
  const pairs = parseQuery(input)
  if (!pairs) return null
  const key = String(name)
  for (const pair of pairs) if (pair.key === key) return pair.value
  return null
}

export function sanitizePath(input) {
  const instance = codec()
  const bytes = stageInput(instance, input)
  const length = instance.path_sanitize_ws(instance.input_base(), bytes.length,
    instance.output_base(), instance.output_size())
  return succeeded(instance, length) ? outputText(instance, length) : null
}

function parseHttpMessage(input, request) {
  const instance = codec()
  const sourceIsString = typeof input === 'string'
  const bytes = byteInput(input)
  if (bytes.length > instance.input_size()) throw new RangeError('HTTP input exceeds codec workspace')
  const base = instance.input_base()
  instance.bytes.set(bytes, base)
  const consumed = request
    ? instance.http_parse_request(base, bytes.length)
    : instance.http_parse_response(base, bytes.length)
  if (!succeeded(instance, consumed)) return null
  const meta = index => instance.meta(index)
  const sliceText = (offset, length) => length
    ? codecDecoder.decode(instance.bytes.subarray(offset, offset + length))
    : ''
  const field = (offsetCell, lengthCell) => {
    const offset = meta(offsetCell), length = meta(lengthCell)
    return length ? sliceText(offset, length) : ''
  }
  const headers = []
  const count = meta(31)
  for (let index = 0; index < count; index++) {
    const nameLength = instance.http_header_name(index, instance.output_base(), instance.output_size())
    if (nameLength === FAIL) return null
    const name = outputText(instance, nameLength)
    const valueLength = instance.http_header_value(index, instance.output_base(), instance.output_size())
    if (valueLength === FAIL) return null
    headers.push({ name, value: outputText(instance, valueLength) })
  }
  const bodyOffset = meta(32) - base, bodyLength = meta(33)
  const body = bodyLength
    ? (sourceIsString ? sliceText(base + bodyOffset, bodyLength) : instance.bytes.slice(base + bodyOffset, base + bodyOffset + bodyLength))
    : (sourceIsString ? '' : new Uint8Array())
  const flags = meta(36)
  const message = {
    consumed,
    versionMajor: meta(27),
    versionMinor: meta(28),
    headers,
    headerCount: count,
    flags,
    chunked: !!(flags & 1),
    hasContentLength: !!(flags & 2),
    close: !!(flags & 4),
    keepAlive: !!(flags & 8),
    upgrade: !!(flags & 16),
    contentLength: flags & 2 ? meta(34) : null,
    bodyOffset,
    bodyLength,
    body,
  }
  if (request) return {
    ...message,
    method: field(17, 18),
    target: field(19, 20),
    path: field(21, 22),
    query: field(23, 24),
  }
  return { ...message, status: meta(16), reason: field(29, 30) }
}

export function parseHttpRequest(input) {
  return parseHttpMessage(input, true)
}

export function parseHttpResponse(input) {
  return parseHttpMessage(input, false)
}

function headerBlock(headers) {
  if (headers == null) return ''
  if (typeof headers === 'string' || headers instanceof ArrayBuffer || ArrayBuffer.isView(headers)) return headers
  if (Array.isArray(headers)) {
    return headers.map(entry => {
      if (Array.isArray(entry)) return `${entry[0]}: ${entry[1]}\r\n`
      if (entry && typeof entry === 'object') return `${entry.name}: ${entry.value}\r\n`
      throw new TypeError('Unsupported HTTP header entry')
    }).join('')
  }
  if (typeof headers.entries === 'function') {
    return Array.from(headers.entries(), ([name, value]) => `${name}: ${value}\r\n`).join('')
  }
  if (typeof headers === 'object') {
    return Object.entries(headers).map(([name, value]) => `${name}: ${value}\r\n`).join('')
  }
  throw new TypeError('Unsupported HTTP headers')
}

function stageParts(instance, parts) {
  const views = parts.map(byteInput)
  let offset = instance.input_base()
  const limit = instance.input_size()
  let used = 0
  const offsets = []
  for (const view of views) {
    if (view.length > limit - used) throw new RangeError('HTTP message exceeds codec input workspace')
    offsets.push(offset)
    instance.bytes.set(view, offset)
    offset += view.length
    used += view.length
  }
  return { views, offsets }
}

export function serializeHttpRequest({ method = '', target = '', headers = '', body = '' } = {}) {
  const instance = codec()
  const block = headerBlock(headers)
  const parts = stageParts(instance, [method, target, block, body])
  const [m, t, h, b] = parts.views
  const [mOff, tOff, hOff, bOff] = parts.offsets
  const length = instance.http_serialize_request(mOff, m.length, tOff, t.length, hOff, h.length,
    bOff, b.length, instance.output_base(), instance.output_size())
  if (!succeeded(instance, length)) throw storageError(instance, 'HTTP request serialization')
  const text = typeof method === 'string' && typeof target === 'string' &&
    typeof body === 'string' && typeof block === 'string'
  return text ? outputText(instance, length) : outputBytes(instance, length)
}

export function serializeHttpResponse({ status = 0, reason = '', headers = '', body = '' } = {}) {
  if (!Number.isInteger(status)) throw new RangeError('HTTP status must be an integer')
  const instance = codec()
  const block = headerBlock(headers)
  const parts = stageParts(instance, [reason, block, body])
  const [r, h, b] = parts.views
  const [rOff, hOff, bOff] = parts.offsets
  const length = instance.http_serialize_response(status, rOff, r.length, hOff, h.length,
    bOff, b.length, instance.output_base(), instance.output_size())
  if (!succeeded(instance, length)) throw storageError(instance, 'HTTP response serialization')
  const text = typeof reason === 'string' && typeof body === 'string' && typeof block === 'string'
  return text ? outputText(instance, length) : outputBytes(instance, length)
}

export function encodeChunked(input, chunkSize = 0) {
  if (!Number.isSafeInteger(chunkSize) || chunkSize < 0) throw new RangeError('chunkSize must be a non-negative integer')
  const instance = codec()
  const bytes = stageInput(instance, input)
  const length = instance.http_chunked_encode(instance.input_base(), bytes.length, chunkSize,
    instance.output_base(), instance.output_size())
  if (!succeeded(instance, length)) throw storageError(instance, 'HTTP chunked encoding')
  return typeof input === 'string' ? outputText(instance, length) : outputBytes(instance, length)
}

export function decodeChunked(input) {
  const instance = codec()
  const bytes = stageInput(instance, input)
  const length = instance.http_chunked_decode(instance.input_base(), bytes.length,
    instance.output_base(), instance.output_size())
  if (!succeeded(instance, length)) return null
  return typeof input === 'string' ? outputText(instance, length) : outputBytes(instance, length)
}

export function webSocketAcceptKey(key) {
  const instance = codec()
  const bytes = stageInput(instance, key)
  const length = instance.ws_accept_key(instance.input_base(), bytes.length,
    instance.output_base(), instance.output_size())
  return succeeded(instance, length) ? outputText(instance, length) : null
}

export function webSocketMask(payload, maskKey) {
  const key = Number(maskKey)
  if (!Number.isFinite(key)) throw new TypeError('maskKey must be numeric')
  const instance = codec()
  const bytes = stageInput(instance, payload)
  const length = instance.ws_mask(instance.input_base(), bytes.length, key >>> 0)
  if (!succeeded(instance, length)) return null
  return instance.bytes.slice(instance.input_base(), instance.input_base() + bytes.length)
}

export function encodeWebSocketFrame(payload, { fin = true, opcode = 1, masked = false, maskKey = 0 } = {}) {
  const key = Number(maskKey)
  if (!Number.isFinite(key)) throw new TypeError('maskKey must be numeric')
  const instance = codec()
  const bytes = stageInput(instance, payload)
  const length = instance.ws_frame_encode(instance.input_base(), bytes.length,
    fin ? 1 : 0, opcode, masked ? 1 : 0, key >>> 0, instance.output_base(), instance.output_size())
  return succeeded(instance, length) ? outputBytes(instance, length) : null
}

export function decodeWebSocketFrame(input, { unmask = true } = {}) {
  const instance = codec()
  const bytes = stageInput(instance, input)
  const payloadLength = instance.ws_frame_decode_copy(instance.input_base(), bytes.length,
    instance.output_base(), instance.output_size(), unmask ? 1 : 0)
  if (!succeeded(instance, payloadLength)) return null
  const meta = index => instance.meta(index)
  const frameLength = meta(58)
  return {
    fin: !!meta(48),
    rsv1: !!meta(49),
    rsv2: !!meta(50),
    rsv3: !!meta(51),
    opcode: meta(52),
    masked: !!meta(53),
    maskKey: meta(54),
    payloadLength: meta(55),
    headerLength: meta(56),
    frameLength,
    consumed: frameLength,
    payload: outputBytes(instance, payloadLength),
    frame: bytes.slice(0, frameLength),
    remaining: bytes.slice(frameLength),
  }
}
