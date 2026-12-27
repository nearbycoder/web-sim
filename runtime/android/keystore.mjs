// Synchronous software keys private to one DEX VM. Oil checks the Java
// API and key policy. Only the encrypted app storage adapter ever receives
// a snapshot. Neither that snapshot nor key bytes enter Wasm memory.
import { gcm } from '@noble/ciphers/aes.js'
import makePlistResources from '../wasm/plist-resources.mjs'

const plist = makePlistResources({})
const maxEntries = plist.keystore_max_entries(), maxAlias = plist.keystore_max_alias(), keyBytes = plist.keystore_key_bytes()
const version = plist.keystore_version()
const maxRecordBytes = 2 + maxEntries * (2 + maxAlias * 2 + keyBytes)
const badKey = 0, success = 1, badTag = 2, unavailable = 3

// Version, count, then purpose mask, alias length in Java UTF-16 units,
// little-endian alias and AES-256 bytes. Preserve all code units exactly.
function persist(storage, entries) {
  if (!storage) return
  let length = 2
  for (const {alias} of entries) length += 2 + alias.length * 2 + keyBytes
  const bytes = new Uint8Array(length)
  try {
    bytes[0] = version
    bytes[1] = entries.length
    let at = 2
    for (const {alias,id,key} of entries) {
      bytes[at++] = id & 3
      bytes[at++] = alias.length
      for (let i=0; i<alias.length; i++) {
        const c = alias.charCodeAt(i)
        bytes[at++] = c
        bytes[at++] = c >> 8
      }
      bytes.set(key,at)
      at += keyBytes
    }
    storage.save(bytes)
  } finally { bytes.fill(0) }
}

export function androidKeyStore(oil, storage) {
  let entries = [], serial = 0, closed = false
  function clear() {
    for (const {key} of entries) key.fill(0)
    entries = []
  }
  function restore(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.length > maxRecordBytes || !plist.keystore_valid_record(bytes)) return false
    const count = plist.keystore_record_count(bytes)
    let at = 2
    for (let i=0; i<count; i++) {
      const purpose = bytes[at++], length = bytes[at++]
      let alias = ''
      for (let j=0; j<length; j++) alias += String.fromCharCode(bytes[at++] | bytes[at++] << 8)
      if (entries.some(row=>row.alias === alias)) return false
      const key = Uint8Array.from(bytes.subarray(at,at+keyBytes))
      entries.push({alias,id:plist.keystore_slot_id(++serial,purpose),key})
      at += keyBytes
    }
    return at === bytes.length
  }
  const source = storage?.snapshot
  if (source !== undefined && !restore(source)) {
    clear()
    storage.invalid()
  }
  function lookup(id,mode) {
    if (closed || typeof id !== 'number' || !Number.isSafeInteger(id) ||
        (mode !== 1 && mode !== 2) || !plist.keystore_slot_allows(id, mode)) return
    return entries.find(row=>row.id === id)?.key
  }
  return {
    entry(alias,operation) {
      if (closed || typeof alias !== 'string' || !alias.length || alias.length > maxAlias) return 0
      if (plist.keystore_alias_units(alias) !== alias.length) return 0
      const old = entries.find(row=>row.alias === alias)
      if (operation === 0) return old?.id ?? 0
      if (operation === 4 && !old) return 1
      const next = entries.filter(row=>row !== old)
      let id = 1, key
      try {
        if (operation !== 4) {
          if (operation !== 1 && operation !== 2 && operation !== 3) return 0
          if (next.length >= maxEntries) return 0
          const nextSerial = serial + 1
          const slot = plist.keystore_entry_id(nextSerial, operation)
          if (!slot) return 0
          serial = nextSerial
          key = new Uint8Array(keyBytes)
          crypto.getRandomValues(key)
          id = slot
          next.push({alias,id,key})
        }
        persist(storage,next)
      } catch {
        key?.fill(0)
        return 0
      }
      old?.key.fill(0)
      entries = next
      return id
    },
    init(id,mode,iv) {
      if (!lookup(id,mode)) return badKey
      const bytes = oil.bytes
      if (iv <= 0 || iv + 12 > bytes.length) return unavailable
      if (mode === 1) {
        try { crypto.getRandomValues(bytes.subarray(iv,iv+12)) }
        catch { return unavailable }
      }
      return success
    },
    finish(id,mode,iv,src,n,dest) {
      const key = lookup(id,mode)
      if (!key) return badKey
      const bytes = oil.bytes, size = mode === 1 ? n + 16 : n - 16
      if (iv <= 0 || iv+12 > bytes.length || n < 0 || n > 1048576 || size < 0 || size > 1048576 ||
          src < 0 || src+n > bytes.length || dest <= 0 || dest+size > bytes.length) return unavailable
      let output
      try {
        const cipher = gcm(key,bytes.subarray(iv,iv+12))
        const input = bytes.subarray(src,src+n)
        output = mode === 1 ? cipher.encrypt(input) : cipher.decrypt(input)
        // Authenticated decryption succeeds before any bytes are published.
        bytes.set(output,dest)
        return success
      } catch (error) {
        return mode === 2 && error?.message === 'aes-gcm: invalid tag' ? badTag : unavailable
      } finally { output?.fill(0) }
    },
    close() {
      closed = true
      clear()
    },
  }
}
