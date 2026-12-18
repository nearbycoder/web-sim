// The agent's connection ID changes on reload. A profile belongs to a browser
// tab, and follows it across device changes, app restarts and page reloads.
const slot = 'web-sim.profile'
let profile
export function profileId() {
  if (profile) return profile
  const saved = sessionStorage.getItem(slot)
  // A newly opened child tab can inherit a *copy* of its opener's sessionStorage.
  const copied = globalThis.opener && performance.getEntriesByType('navigation')[0]?.type === 'navigate'
  if (saved && !copied) return profile = saved
  const id = crypto.randomUUID()
  sessionStorage.setItem(slot, id)
  return profile = id
}

const text = new TextEncoder()
const decoder = new TextDecoder()

// A tagged JSON header followed by raw bytes. Keep file/keychain bytes out of
// base64 and copy just the visible slice of a guest memory view. Tags on arrays
// and dictionaries avoid reserving any dictionary keys in the app's data.
function encode(value) {
  const chunks = []
  let size = 0
  function pack(v) {
    if (v === undefined) return ['undefined']
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return v
    if (typeof v === 'number') {
      if (Object.is(v, -0)) return ['number', '-0']
      return Number.isFinite(v) ? v : ['number', String(v)]
    }
    if (typeof v === 'bigint') return ['integer', String(v)]
    if (v instanceof Uint8Array || v instanceof ArrayBuffer) {
      const bytes = v instanceof ArrayBuffer ? new Uint8Array(v) : v
      const offset = size
      chunks.push(bytes)
      size += bytes.byteLength
      return [v instanceof ArrayBuffer ? 'buffer' : 'bytes', offset, size]
    }
    if (Array.isArray(v)) return ['array', v.map(pack)]
    if (v instanceof Date) return ['date', v.toISOString()]
    if (v instanceof Map) return ['map', Array.from(v, ([k, x]) => [pack(k), pack(x)])]
    if (typeof v === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(v))) {
      return ['object', Object.entries(v).map(([k, x]) => [k, pack(x)])]
    }
    throw new TypeError('Unsupported guest storage value.')
  }
  const header = text.encode(JSON.stringify(pack(value)))
  const bytes = new Uint8Array(4 + header.length + size)
  new DataView(bytes.buffer).setUint32(0, header.length, true)
  bytes.set(header, 4)
  let offset = 4 + header.length
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  return bytes
}

function decode(buffer) {
  const length = new DataView(buffer).getUint32(0, true)
  const payload = new Uint8Array(buffer, 4 + length)
  function unpack(v) {
    if (!Array.isArray(v)) return v
    switch (v[0]) {
      case 'undefined': return undefined
      case 'number': return Number(v[1])
      case 'integer': return BigInt(v[1])
      case 'bytes': return payload.slice(v[1], v[2])
      case 'buffer': return payload.slice(v[1], v[2]).buffer
      case 'array': return v[1].map(unpack)
      case 'date': return new Date(v[1])
      case 'map': return new Map(v[1].map(([k, x]) => [unpack(k), unpack(x)]))
      case 'object': return Object.fromEntries(v[1].map(([k, x]) => [k, unpack(x)]))
      default: throw new Error('Unknown guest storage format.')
    }
  }
  return unpack(JSON.parse(decoder.decode(new Uint8Array(buffer, 4, length))))
}

let connection
function database() {
  if (!connection) connection = new Promise((resolve, reject) => {
    const req = indexedDB.open('web-sim-state', 1)
    req.onupgradeneeded = () => req.result.createObjectStore('guest')
    req.onerror = () => { connection = undefined; reject(req.error) }
    req.onsuccess = () => {
      const db = req.result
      db.onversionchange = db.onclose = () => { connection = undefined; db.close() }
      resolve(db)
    }
  })
  return connection
}

// Crypto can span event-loop turns, so do it outside IndexedDB transactions.
// The first record in each scope holds the non-extractable CryptoKey. Checking
// its generation in the same transaction as a write fences off pre-reset workers.
async function transaction(scope, mode, action) {
  const db = await database()
  return new Promise((resolve, reject) => {
    const tx = db.transaction('guest', mode)
    const store = tx.objectStore('guest')
    let finish, error
    tx.onabort = () => reject(error || tx.error || new Error('Guest storage transaction aborted.'))
    tx.oncomplete = () => resolve(finish?.())
    const req = store.get([scope, ''])
    req.onsuccess = () => {
      try { finish = action(store, req.result) }
      catch (reason) { error = reason; tx.abort() }
    }
  })
}

async function newKey() {
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
  return { key, generation: crypto.randomUUID() }
}

function checkField(name) {
  if (typeof name !== 'string' || !/^[a-z][a-zA-Z0-9_]{0,63}$/.test(name)) {
    throw new TypeError('Invalid guest storage field.')
  }
}

// A Compose activity can be closed and reopened while its final asynchronous
// writes are still queued. Give every handle in this realm the same ordering.
const pending = new Map()

/**
 * Open a tab-local sandbox for one immutable guest build.
 * @param {string} profile
 * @param {{bundle:string,revision?:string}} app
 */
export async function openAppStorage(profile, { bundle, revision }) {
  if (![profile, bundle, revision].every(v => typeof v === 'string' && v.length > 0)) {
    throw new TypeError('Guest storage needs a profile, bundle and build revision.')
  }
  const identity = JSON.stringify([profile, bundle, revision])
  const scope = await crypto.subtle.digest('SHA-256', text.encode(identity))
  const candidate = await newKey()

  /** @template T @param {() => Promise<T>} action @returns {Promise<T>} */
  function queue(action) {
    const result = (pending.get(identity) ?? Promise.resolve()).then(action)
    function release() {
      if (pending.get(identity) === tail) pending.delete(identity)
    }
    const tail = result.then(release, release)
    pending.set(identity, tail)
    return result
  }

  let active = await queue(() => transaction(scope, 'readwrite', (store, existing) => {
    if (!existing) store.add(candidate, [scope, ''])
    return () => existing || candidate
  }))
  function check(record) {
    if (record?.generation !== active.generation) throw new Error('Guest storage was reset. Reopen the app.')
  }
  const cipher = (field, iv) => ({ name: 'AES-GCM', iv, additionalData: text.encode(identity + '/' + field) })

  return {
    load(fields = ['preferences', 'files', 'keychain']) {
      const names = Array.from(fields)
      return queue(async () => {
        names.forEach(checkField)
        const records = await transaction(scope, 'readonly', (store, record) => {
          check(record)
          const requests = names.map(name => store.get([scope, name]))
          return () => requests.map(r => r.result)
        })
        return Object.fromEntries(await Promise.all(names.map(async (name, i) => {
          const item = records[i]
          if (!item) return [name, []]
          const bytes = await crypto.subtle.decrypt(cipher(name, item.iv), active.key, item.data)
          return [name, decode(bytes)]
        })))
      })
    },

    async save(patch) {
      // Capture mutable Maps and slices now, even when earlier saves are pending.
      const updates = Object.entries(patch).map(([field, value]) => {
        checkField(field)
        return [field, encode(value)]
      })
      return queue(async () => {
        const records = await Promise.all(updates.map(async ([field, bytes]) => {
          const iv = crypto.getRandomValues(new Uint8Array(12))
          const data = await crypto.subtle.encrypt(cipher(field, iv), active.key, bytes)
          return [field, { iv, data }]
        }))
        await transaction(scope, 'readwrite', (store, record) => {
          check(record)
          for (const [field, value] of records) store.put(value, [scope, field])
        })
      })
    },

    clear() {
      return queue(async () => {
        const replacement = await newKey()
        await transaction(scope, 'readwrite', (store, record) => {
          check(record)
          // Every field name is a string, so it sorts before the array sentinel.
          store.delete(IDBKeyRange.bound([scope], [scope, []]))
          store.add(replacement, [scope, ''])
        })
        active = replacement
      })
    },
  }
}
