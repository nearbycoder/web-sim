import { sep } from 'node:path'
import * as sea from 'node:sea'
import makeZipDeflate from './wasm/zip-deflate.mjs'

// The release contains just the browser build under public/. Keep writable
// app libraries separate and never use the working directory to override a
// missing shell file. Only prepared web companions come from public/builds.
const keys = sea.isSea() ? new Set(sea.getAssetKeys()) : null
const cache = new Map()
let zip, zipInput, zipCapacity

function zipEngine() {
  if (!zip) {
    zip = makeZipDeflate({})
    zipInput = zip.input_base()
    zipCapacity = zip.input_size()
  }
  return zip
}

// Compute a deterministic 48-bit content revision with pure-Blood CRC-32
// and Adler-32 over the workspace in bounded chunks.
function revision(bytes) {
  const engine = zipEngine()
  let crc = 0
  let adlerA = 1
  let adlerB = 0
  for (let at = 0; at < bytes.length; at += zipCapacity) {
    const chunk = bytes.subarray(at, Math.min(at + zipCapacity, bytes.length))
    engine.bytes.set(chunk, zipInput)
    crc = engine.crc32_update(crc, zipInput, chunk.length)
    const sum = engine.adler32(zipInput, chunk.length)
    const a = sum & 0xffff
    const b = sum >>> 16
    const nextA = (adlerA - 1 + a) % 65521
    adlerB = (adlerB + chunk.length * (adlerA - 1) + b) % 65521
    if (adlerB < 0) adlerB += 65521
    adlerA = nextA < 0 ? nextA + 65521 : nextA
  }
  const adler = ((adlerB & 0xffff) << 16) | (adlerA & 0xffff)
  return (adler >>> 16) * 0x100000000 + (crc >>> 0)
}

export function embedded(path) {
  if (!keys) return
  const key = path.split(sep).join('/')
  if (key.startsWith('public/builds/')) return
  if (!key.startsWith('public/') || !keys.has(key)) return null
  if (!cache.has(key)) {
    const bytes = Buffer.from(sea.getRawAsset(key))
    // Supply a content revision in the same integer slot as stat.mtimeMs.
    const contentRevision = revision(bytes)
    cache.set(key, {bytes, revision: contentRevision})
  }
  return cache.get(key)
}
