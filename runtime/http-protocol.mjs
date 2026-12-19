import makeNetwork from './wasm/network.mjs'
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
