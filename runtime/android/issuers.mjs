import tls from 'node:tls'
import makeAndroidIssuers from '../wasm/android-issuers.mjs'

// The gateway uses node:https with its default CA list. Never export a
// local, enterprise or user-supplied CA to a guest. Even the bytes returned
// on an exact match come from Node's read-only public bundle.
const encoder = new TextEncoder()
let engine
const rules = () => engine ??= makeAndroidIssuers({})

function packList(list) {
  const items = Array.from(list, value => encoder.encode(value))
  let total = 4
  for (const item of items) total += 4 + item.length
  const out = new Uint8Array(total)
  const view = new DataView(out.buffer)
  view.setUint32(0, items.length)
  let at = 4
  for (const item of items) {
    view.setUint32(at, item.length)
    at += 4
    out.set(item, at)
    at += item.length
  }
  return out
}

let cached
export function publicIssuers(current=tls.getCACertificates?.('default')) {
  const bundled=tls.rootCertificates
  if(!current?.length || current.length!==bundled.length || current.length>256)return
  if(!rules().issuers_match(packList(bundled),packList(current)))return
  if(cached)return cached
  const encoded=rules().issuers_encode(packList(bundled))
  if(!encoded)return
  return cached=Object.freeze(encoded.split('\n'))
}
