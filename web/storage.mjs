import { records, call, value, encode, decode } from '../runtime/records.mjs'

const text = new TextEncoder()
let profile
export const profileId = () => profile = value(records.profile_id, profile)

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

const queues = new Map()
/** @template T @param {string|symbol} scope @param {() => Promise<T>} action @returns {Promise<T>} */
export async function schedule(scope, action) {
  const ticket = call(records.queue_enter, queues, scope)
  if (ticket) await new Promise(resolve => call(records.queue_wait, queues, scope, ticket, resolve))
  else await Promise.resolve()
  try { return await action() }
  finally {
    const wake = value(records.queue_leave, queues, scope)
    if (wake) Promise.resolve().then(wake)
  }
}

/**
 * Open a tab-local sandbox for one immutable guest build.
 * @param {string} profile
 * @param {{bundle:string,revision?:string}} app
 */
export async function openAppStorage(profile, app) {
  const identity = value(records.scope_identity, profile, app)
  const scope = await crypto.subtle.digest('SHA-256', text.encode(identity))
  const candidate = await newKey()

  /** @template T @param {() => Promise<T>} action @returns {Promise<T>} */
  const queue = action => schedule(identity, action)

  let active = await queue(() => transaction(scope, 'readwrite', (store, existing) => {
    if (!existing) store.add(candidate, [scope, ''])
    return () => existing || candidate
  }))

  return {
    load(fields) {
      const names = fields === undefined ? value(records.default_fields) : Array.from(fields)
      return queue(async () => {
        call(records.validate_fields, names)
        const rows = await transaction(scope, 'readonly', (store, record) => {
          call(records.check_generation, record, active)
          const requests = names.map(name => store.get([scope, name]))
          return () => requests.map(r => r.result)
        })
        return Object.fromEntries(await Promise.all(names.map(async (name, i) => {
          const item = rows[i]
          if (!item) return [name, []]
          const bytes = await crypto.subtle.decrypt(value(records.cipher_params, identity, name, item.iv), active.key, item.data)
          return [name, decode(bytes)]
        })))
      })
    },

    async save(patch) {
      // Capture mutable Maps and slices now, even when earlier saves are pending.
      const updates = value(records.prepare_save, patch)
      return queue(async () => {
        const rows = await Promise.all(updates.map(async ([field, bytes]) => {
          const iv = crypto.getRandomValues(new Uint8Array(12))
          const data = await crypto.subtle.encrypt(value(records.cipher_params, identity, field, iv), active.key, bytes)
          return [field, { iv, data }]
        }))
        await transaction(scope, 'readwrite', (store, record) => {
          call(records.check_generation, record, active)
          for (const [field, value] of rows) store.put(value, [scope, field])
        })
      })
    },

    clear() {
      return queue(async () => {
        const replacement = await newKey()
        await transaction(scope, 'readwrite', (store, record) => {
          call(records.check_generation, record, active)
          // Every field name is a string, so it sorts before the array sentinel.
          store.delete(IDBKeyRange.bound([scope], [scope, []]))
          store.add(replacement, [scope, ''])
        })
        active = replacement
      })
    },
  }
}
