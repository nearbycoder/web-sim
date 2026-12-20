import makeRecords from './wasm/records.mjs'
import { oilRefs } from './oil-refs.mjs'
import makeStorage from './wasm/storage.mjs'

const text = new TextEncoder()
const decoder = new TextDecoder()

// Preserve null and undefined separately in the version-1 tagged format.
// The host recognizes built-in values, byte views and browser APIs. Oil
// defines traversal, tags, limits, validation, profile reuse and FIFO state.
const { refs, pin, call, value, access, methods } = oilRefs({ preserveNull: true })
const records = makeRecords({
  ...makeStorage(), ...access, ...methods,
  is_null: i => refs[i] === null,
  is_finite: i => Number.isFinite(refs[i]),
  negative_zero: i => Object.is(refs[i], -0),
  is_object: i => !!refs[i] && typeof refs[i] === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(refs[i])),
  is_map: i => refs[i] instanceof Map,
  is_bytes: i => refs[i] instanceof Uint8Array,
  is_buffer: i => refs[i] instanceof ArrayBuffer,
  is_number: i => typeof refs[i] === 'number',
  is_bigint: i => typeof refs[i] === 'bigint',
  has_slot: (i, j) => j in refs[i],
  null_ref: () => pin(null),
  numeric: i => refs[i],
  date_value: i => pin(new Date(refs[i])),
  bigint_value: i => pin(BigInt(refs[i])),
  number_value: i => pin(Number(refs[i])),
  bytes_view: i => pin(new Uint8Array(refs[i])),
  object_entries: i => pin(Object.entries(refs[i])),
  mark: () => refs.length,
  reset: n => { refs.length = n },
  json_text: i => pin(JSON.stringify(refs[i])),
  utf8_encode: i => pin(text.encode(refs[i])),
  read_header: (i, n) => pin(JSON.parse(decoder.decode(new Uint8Array(refs[i], 4, n)))),
  read_length: i => new DataView(refs[i]).getUint32(0, true),
  allocate: (n, length) => {
    const bytes = new Uint8Array(n)
    new DataView(bytes.buffer).setUint32(0, length, true)
    return pin(bytes)
  },
  write_bytes: (i, offset, source) => refs[i].set(refs[source], offset),
  payload_view: (i, offset) => pin(new Uint8Array(refs[i], offset)),
  fail: (kind, message) => { throw new [Error, TypeError, RangeError][kind](message) },
  session_get: key => pin(sessionStorage.getItem(key)),
  session_set: (key, i) => sessionStorage.setItem(key, refs[i]),
  has_opener: () => !!globalThis.opener,
  navigation_type: () => pin(performance.getEntriesByType('navigation')[0]?.type || ''),
  random_uuid: () => pin(crypto.randomUUID()),
})

// Both browser storage and guest database files use this exact binary format.
// The reference stack only spans synchronous Oil calls.
export { records, call, value }
export const encode = input => value(records.encode, input)
export const decode = buffer => value(records.decode, buffer)
