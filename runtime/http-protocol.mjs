// Keep guest headers (including redirects and Set-Cookie) inside the payload.
// Both directions are a 4-byte metadata length, UTF-8 JSON, then raw bytes.
export const maxBody = 4 * 1024 * 1024
export const maxMetadata = 64 * 1024
export const maxPacket = 4 + maxMetadata + maxBody
export const methods = new Set(['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS',
  'PROPFIND', 'PROPPATCH', 'MKCOL', 'COPY', 'MOVE', 'LOCK', 'UNLOCK', 'REPORT', 'SEARCH'])

export function pack(metadata, bytes = new Uint8Array()) {
  if (bytes.byteLength > maxBody) throw new RangeError('Request body too large')
  const encoded = new TextEncoder().encode(JSON.stringify(metadata))
  if (encoded.length > maxMetadata) throw new RangeError('HTTP metadata too large')
  const packet = new Uint8Array(4 + encoded.length + bytes.byteLength)
  new DataView(packet.buffer).setUint32(0, encoded.length)
  packet.set(encoded, 4)
  packet.set(bytes, 4 + encoded.length)
  return packet
}

export function unpack(packet) {
  if (packet.length < 4) throw new SyntaxError('Missing HTTP metadata')
  const size = new DataView(packet.buffer, packet.byteOffset, packet.byteLength).getUint32(0)
  if (size + 4 > packet.length) throw new SyntaxError('Truncated HTTP metadata')
  if (size > maxMetadata || packet.length - size - 4 > maxBody)
    throw new RangeError('Invalid HTTP packet length')
  const metadata = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(packet.subarray(4, 4 + size)))
  return { ...metadata, body: packet.subarray(4 + size) }
}
