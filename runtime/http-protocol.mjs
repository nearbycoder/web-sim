// Keep guest headers (including redirects and Set-Cookie) inside the payload.
// Both directions are a 4-byte metadata length, UTF-8 JSON, then raw bytes.
export const maxBody = 4 * 1024 * 1024
export const maxMetadata = 64 * 1024
export const maxPacket = 4 + maxMetadata + maxBody
export const maxPart = 64 * 1024
export const maxParts = 16384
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
  let pending = new Uint8Array()
  async function take(n) {
    if (pending.length >= n) {
      const result = pending.subarray(0, n)
      pending = pending.subarray(n)
      return result
    }
    const result = new Uint8Array(n)
    for (let offset = 0; offset < n;) {
      if (!pending.length) {
        const next = await reader.read()
        if (next.done) throw new SyntaxError('Truncated guest response')
        pending = next.value
      }
      const count = Math.min(n - offset, pending.length)
      result.set(pending.subarray(0, count), offset)
      pending = pending.subarray(count)
      offset += count
    }
    return result
  }
  async function length() {
    const bytes = await take(4)
    return new DataView(bytes.buffer, bytes.byteOffset, 4).getInt32(0)
  }
  try {
    const size = await length()
    if (size <= 0 || size > maxMetadata) throw new RangeError('Invalid stream metadata length')
    yield JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await take(size)))
    let count = 0, total = 0
    for (;;) {
      const n = await length()
      if (n <= 0) {
        if (n < 0) yield { error: n }
        return
      }
      if (n > maxPart || ++count > maxParts || (total += n) > maxBody)
        throw new RangeError('Guest response exceeds stream limits')
      yield { body: await take(n) }
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
