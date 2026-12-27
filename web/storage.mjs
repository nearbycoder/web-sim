import { records, call, value, encode, decode } from '../runtime/records.mjs'
import makeWebStorageCore from '../runtime/wasm/web-storage-core.mjs'

const text = new TextEncoder()
let storageCore
const webCore = () => storageCore ??= makeWebStorageCore({})
export const SNAPSHOT_FORMAT = 'web-sim-snapshot'
export const SNAPSHOT_VERSION = 2
export const SNAPSHOT_SCHEMA_VERSION = 2
export const SNAPSHOT_PLATFORM = 'ios'
export const SNAPSHOT_VERSIONS = Object.freeze([1, 2])

let profile
export const profileId = () => profile = value(records.profile_id, profile)

function bytesToBase64(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  return webCore().base64_encode(view)
}

function base64ToBytes(encoded) {
  const core = webCore()
  if (typeof encoded !== 'string' || !core.valid_base64(encoded)) {
    throw new Error('Corrupted snapshot field encoding.')
  }
  const length = core.base64_decode(encoded)
  if (length > core.bytes.length) throw new Error('Corrupted snapshot field encoding.')
  return core.bytes.slice(0, length)
}

function validateFields(names) {
  const core = webCore()
  for (const name of names) {
    if (typeof name !== 'string' || !core.valid_field(name)) {
      throw new Error('Invalid guest storage field.')
    }
  }
}

function scopeIdentity(profile, app) {
  const core = webCore()
  const profileText = typeof profile === 'string' ? profile : ''
  const bundle = typeof app?.bundle === 'string' ? app.bundle : ''
  const revision = typeof app?.revision === 'string' ? app.revision : ''
  if (!core.valid_scope(profileText, bundle, revision)) {
    throw new Error('Guest storage needs a profile, bundle and build revision.')
  }
  return core.scope_identity(profileText, bundle, revision)
}

async function digestSnapshotPayload(canonicalPayload) {
  const digest = await crypto.subtle.digest('SHA-256', text.encode(canonicalPayload))
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
}

function sortedSnapshotFields(fields) {
  const sortedFields = {}
  for (const key of Object.keys(fields).sort()) sortedFields[key] = fields[key]
  return sortedFields
}

// Version 1 canonical form. Keep byte-identical for backward-compatible
// snapshot imports created before the v2 envelope.
function canonicalizeSnapshot(format, version, app, fields) {
  return JSON.stringify({
    format,
    version,
    app: { bundle: app.bundle, revision: app.revision ?? '' },
    fields: sortedSnapshotFields(fields),
  })
}

function canonicalizeSnapshotV2(format, platform, bundleId, createdAt, app, fields) {
  return JSON.stringify({
    format,
    version: 2,
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    platform,
    bundleId,
    createdAt,
    app: { bundle: app.bundle, revision: app.revision ?? '' },
    fields: sortedSnapshotFields(fields),
  })
}

/**
 * Build and digest a v2 snapshot integrity envelope around already encoded
 * field payloads. Exposed so tooling can verify/download snapshots without
 * opening app storage.
 */
export async function createSnapshotEnvelope(fields, options = {}) {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) {
    throw new Error('State snapshot is missing fields map.')
  }
  const names = Object.keys(fields)
  validateFields(names)
  const encoded = {}
  for (const name of names) {
    if (typeof fields[name] !== 'string') throw new Error(`Corrupted snapshot field "${name}".`)
    encoded[name] = fields[name]
  }
  const app = options.app ?? {
    bundle: options.bundleId ?? options.bundle,
    revision: options.revision ?? '',
  }
  if (!app || typeof app !== 'object' || typeof app.bundle !== 'string' || !app.bundle) {
    throw new Error('State snapshot is missing app bundle metadata.')
  }
  const meta = { bundle: app.bundle, revision: app.revision ?? '' }
  const platform = options.platform ?? app.platform ?? SNAPSHOT_PLATFORM
  const bundleId = options.bundleId ?? meta.bundle
  const createdAt = options.createdAt ?? new Date().toISOString()
  const digest = await digestSnapshotPayload(
    canonicalizeSnapshotV2(SNAPSHOT_FORMAT, platform, bundleId, createdAt, meta, encoded))
  const envelope = {
    format: SNAPSHOT_FORMAT,
    version: 2,
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    platform,
    bundleId,
    createdAt,
    exportedAt: createdAt,
    app: meta,
    fields: encoded,
    digest,
    sha256: digest,
  }
  if (options.extra && typeof options.extra === 'object') {
    for (const [key, val] of Object.entries(options.extra)) {
      if (!(key in envelope)) envelope[key] = val
    }
  }
  return envelope
}

/**
 * Validate a state snapshot JSON object or string, checking schema, integrity
 * SHA-256 digest, field names, and decodable guest record payloads.
 * @param {string|object} raw
 * @param {{expectedBundle?:string,force?:boolean}} [options]
 */
export async function validateStateSnapshot(raw, options = {}) {
  let parsed = raw
  if (typeof raw === 'string') {
    try { parsed = JSON.parse(raw) }
    catch { throw new Error('Invalid state snapshot JSON.') }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid state snapshot structure.')
  }
  if (parsed.format !== SNAPSHOT_FORMAT) {
    throw new Error('Unsupported state snapshot format.')
  }
  const version = parsed.version ?? parsed.schemaVersion
  if (version !== 1 && version !== 2) {
    throw new Error('Unsupported state snapshot version.')
  }
  if (!parsed.app || typeof parsed.app !== 'object' || typeof parsed.app.bundle !== 'string' || !parsed.app.bundle) {
    throw new Error('State snapshot is missing app bundle metadata.')
  }
  if (!parsed.fields || typeof parsed.fields !== 'object' || Array.isArray(parsed.fields)) {
    throw new Error('State snapshot is missing fields map.')
  }
  let platform, bundleId, createdAt, digest
  const isV2 = parsed.schemaVersion !== undefined || parsed.digest !== undefined
  if (isV2 && version === 2) {
    if (parsed.schemaVersion !== SNAPSHOT_SCHEMA_VERSION) {
      throw new Error('Unsupported state snapshot schema version.')
    }
    if (typeof parsed.platform !== 'string' || !parsed.platform || parsed.platform.length > 32) {
      throw new Error('State snapshot is missing platform metadata.')
    }
    if (typeof parsed.bundleId !== 'string' || !parsed.bundleId) {
      throw new Error('State snapshot is missing bundleId metadata.')
    }
    if (parsed.bundleId !== parsed.app.bundle) {
      throw new Error('State snapshot bundle metadata does not match bundleId.')
    }
    if (typeof parsed.createdAt !== 'string' || Number.isNaN(Date.parse(parsed.createdAt))) {
      throw new Error('State snapshot is missing a valid createdAt timestamp.')
    }
    if (typeof parsed.digest !== 'string' || !/^[0-9a-f]{64}$/.test(parsed.digest)) {
      throw new Error('State snapshot is missing a valid SHA-256 integrity digest.')
    }
    if (parsed.sha256 !== undefined && parsed.sha256 !== parsed.digest) {
      throw new Error('State snapshot SHA-256 integrity digests do not match.')
    }
    platform = parsed.platform
    bundleId = parsed.bundleId
    createdAt = parsed.createdAt
    digest = parsed.digest
  } else {
    if (parsed.schemaVersion !== undefined && parsed.schemaVersion !== 1) {
      throw new Error('Unsupported state snapshot schema version.')
    }
    if (typeof parsed.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(parsed.sha256)) {
      throw new Error('State snapshot is missing a valid SHA-256 integrity digest.')
    }
    platform = typeof parsed.platform === 'string' && parsed.platform ? parsed.platform : SNAPSHOT_PLATFORM
    bundleId = typeof parsed.bundleId === 'string' && parsed.bundleId ? parsed.bundleId : parsed.app.bundle
    createdAt = typeof parsed.createdAt === 'string'
      ? parsed.createdAt
      : (typeof parsed.exportedAt === 'string' ? parsed.exportedAt : null)
    digest = parsed.sha256
  }
  if (options.expectedBundle && !options.force && parsed.app.bundle !== options.expectedBundle) {
    throw new Error(`State snapshot bundle "${parsed.app.bundle}" does not match target app "${options.expectedBundle}".`)
  }
  const names = Object.keys(parsed.fields)
  validateFields(names)
  for (const name of names) {
    if (typeof parsed.fields[name] !== 'string') {
      throw new Error(`Corrupted snapshot field "${name}".`)
    }
  }
  const canonical = isV2 && version === 2
    ? canonicalizeSnapshotV2(parsed.format, platform, bundleId, createdAt, parsed.app, parsed.fields)
    : canonicalizeSnapshot(parsed.format, version, parsed.app, parsed.fields)
  const expectedSha = await digestSnapshotPayload(canonical)
  if (expectedSha !== digest) {
    throw new Error('State snapshot integrity check failed (SHA-256 mismatch).')
  }
  const decoded = {}
  for (const name of names) {
    const bytes = base64ToBytes(parsed.fields[name])
    // Decode every record packet up front so corrupted payloads fail atomically.
    const val = decode(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
    decoded[name] = val
  }
  return {
    format: SNAPSHOT_FORMAT,
    version,
    schemaVersion: version === 2 ? SNAPSHOT_SCHEMA_VERSION : 1,
    platform,
    bundleId,
    createdAt,
    exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : createdAt,
    app: { bundle: parsed.app.bundle, revision: typeof parsed.app.revision === 'string' ? parsed.app.revision : '' },
    digest,
    sha256: digest,
    fields: decoded,
  }
}

function isQuotaError(reason) {
  if (!reason) return false
  return webCore().quota_error(
    typeof reason.name === 'string' ? reason.name : '',
    typeof reason.code === 'number' ? reason.code : Number.NaN,
    typeof reason.code === 'string' ? reason.code : '',
    String(reason.message ?? ''))
}

function quotaStorageError(cause, operation = 'save app data') {
  const core = webCore()
  const error = new Error(core.quota_message(operation))
  error.name = 'QuotaExceededError'
  error.code = core.quota_code()
  error.quotaExceeded = true
  error.retryable = true
  error.operation = operation
  error.actionable = core.quota_action()
  error.cause = cause
  error.diagnostic = {
    kind: core.quota_diagnostic_kind(),
    database: 'web-sim-state',
    store: 'guest',
    operation,
    action: error.actionable,
  }
  return error
}

function storageError(reason, operation) {
  if (reason?.code === 'STORAGE_QUOTA_EXCEEDED') return reason
  return isQuotaError(reason) ? quotaStorageError(reason, operation) : reason
}

let connection
function database() {
  if (!connection) connection = new Promise((resolve, reject) => {
    const req = indexedDB.open('web-sim-state', 1)
    req.onupgradeneeded = () => req.result.createObjectStore('guest')
    req.onerror = () => {
      connection = undefined
      reject(storageError(req.error, 'open guest storage'))
    }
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
async function transaction(scope, mode, action, operation = 'access guest storage') {
  const db = await database()
  return new Promise((resolve, reject) => {
    const tx = db.transaction('guest', mode)
    const store = tx.objectStore('guest')
    let finish, error
    tx.onabort = () => reject(storageError(
      error || tx.error || new Error('Guest storage transaction aborted.'), operation))
    tx.onerror = () => {
      if (!isQuotaError(tx.error)) return
      error = storageError(tx.error, operation)
    }
    tx.oncomplete = () => resolve(finish?.())
    const req = store.get([scope, ''])
    req.onsuccess = () => {
      try { finish = action(store, req.result) }
      catch (reason) { error = reason; tx.abort() }
    }
  })
}

function byteLength(value) {
  if (value instanceof ArrayBuffer) return value.byteLength
  return ArrayBuffer.isView(value) ? value.byteLength : 0
}

function scopeView(scope) {
  if (scope instanceof ArrayBuffer) return new Uint8Array(scope)
  if (ArrayBuffer.isView(scope)) return new Uint8Array(scope.buffer, scope.byteOffset, scope.byteLength)
  return null
}

function hexScope(scope) {
  const bytes = scopeView(scope)
  if (!bytes) return String(scope ?? '')
  return webCore().scope_hex(bytes)
}

function sameScope(a, b) {
  const left = scopeView(a)
  const right = scopeView(b)
  if (!left || !right || left.length !== right.length) return false
  return webCore().scope_equal(left, right)
}

/**
 * Report encrypted IndexedDB record footprint in bytes without decrypting
 * guest data. Passing a profile/app filters to one app sandbox.
 */
export async function storageFootprint(profile, app) {
  let scopeFilter = null
  if (profile !== undefined) {
    const identity = scopeIdentity(profile, app ?? {})
    scopeFilter = await crypto.subtle.digest('SHA-256', text.encode(identity))
  }
  const db = await database()
  const rows = await new Promise((resolve, reject) => {
    const tx = db.transaction('guest', 'readonly')
    const store = tx.objectStore('guest')
    const keysReq = store.getAllKeys()
    const valsReq = store.getAll()
    tx.onabort = () => reject(storageError(
      tx.error || new Error('Guest storage footprint transaction aborted.'), 'measure storage footprint'))
    tx.onerror = () => {
      if (isQuotaError(tx.error)) reject(storageError(tx.error, 'measure storage footprint'))
    }
    tx.oncomplete = () => {
      const keys = keysReq.result || [], vals = valsReq.result || []
      resolve(keys.map((key, i) => [key, vals[i]]))
    }
  })
  const recordsList = []
  let totalBytes = 0
  for (const [key, item] of rows) {
    const scope = Array.isArray(key) ? key[0] : key
    const field = Array.isArray(key) && typeof key[1] === 'string' ? key[1] : ''
    if (scopeFilter && !sameScope(scope, scopeFilter)) continue
    const keyRecord = field === ''
    const dataBytes = keyRecord ? 0 : byteLength(item?.data)
    const ivBytes = keyRecord ? 0 : byteLength(item?.iv)
    const bytes = webCore().record_footprint(dataBytes, ivBytes)
    recordsList.push({
      scope: hexScope(scope),
      field: keyRecord ? null : field,
      kind: keyRecord ? 'key' : 'field',
      bytes,
      dataBytes,
      ivBytes,
    })
    totalBytes += bytes
  }
  recordsList.sort((a, b) => a.scope.localeCompare(b.scope) || String(a.field ?? '').localeCompare(String(b.field ?? '')))
  return {
    database: 'web-sim-state',
    store: 'guest',
    records: recordsList,
    totalBytes,
    bytes: totalBytes,
    fields: recordsList.filter(record => record.kind === 'field').length,
    keys: recordsList.filter(record => record.kind === 'key').length,
  }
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
  const identity = scopeIdentity(profile, app)
  const scope = await crypto.subtle.digest('SHA-256', text.encode(identity))
  const candidate = await newKey()

  /** @template T @param {() => Promise<T>} action @returns {Promise<T>} */
  const queue = action => schedule(identity, action)

  let active = await queue(() => transaction(scope, 'readwrite', (store, existing) => {
    if (!existing) store.add(candidate, [scope, ''])
    return () => existing || candidate
  }, 'initialize app storage'))

  return {
    load(fields) {
      const names = fields === undefined ? webCore().default_fields().split('\0') : Array.from(fields)
      return queue(async () => {
        validateFields(names)
        const rows = await transaction(scope, 'readonly', (store, record) => {
          call(records.check_generation, record, active)
          const requests = names.map(name => store.get([scope, name]))
          return () => requests.map(r => r.result)
        }, 'load app state')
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
        }, 'save app state')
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
        }, 'clear app storage')
        active = replacement
      })
    },

    exportSnapshot(options = {}) {
      return queue(async () => {
        const entries = await transaction(scope, 'readonly', (store, record) => {
          call(records.check_generation, record, active)
          const keysReq = store.getAllKeys(IDBKeyRange.bound([scope, ''], [scope, []]))
          const valuesReq = store.getAll(IDBKeyRange.bound([scope, ''], [scope, []]))
          return () => {
            const keys = keysReq.result || []
            const vals = valuesReq.result || []
            const out = []
            for (let i = 0; i < keys.length; i++) {
              const name = keys[i]?.[1]
              if (typeof name === 'string' && name.length > 0 && vals[i]) out.push([name, vals[i]])
            }
            return out
          }
        }, 'export snapshot')
        const encodedFields = {}
        const decrypted = await Promise.all(entries.map(async ([name, item]) => {
          const bytes = await crypto.subtle.decrypt(value(records.cipher_params, identity, name, item.iv), active.key, item.data)
          return [name, bytesToBase64(new Uint8Array(bytes))]
        }))
        for (const [name, b64] of decrypted.sort((a, b) => a[0].localeCompare(b[0]))) {
          encodedFields[name] = b64
        }
        const meta = { bundle: app.bundle, revision: app.revision ?? '' }
        const platform = options.platform ?? app.platform ?? SNAPSHOT_PLATFORM
        const createdAt = new Date().toISOString()
        const bundleId = meta.bundle
        const canonical = canonicalizeSnapshotV2(
          SNAPSHOT_FORMAT, platform, bundleId, createdAt, meta, encodedFields)
        const digest = await digestSnapshotPayload(canonical)
        return {
          format: SNAPSHOT_FORMAT,
          version: SNAPSHOT_VERSION,
          schemaVersion: SNAPSHOT_SCHEMA_VERSION,
          platform,
          bundleId,
          createdAt,
          exportedAt: createdAt,
          app: meta,
          fields: encodedFields,
          digest,
          sha256: digest,
        }
      })
    },

    async importSnapshot(raw, options = {}) {
      const validated = await validateStateSnapshot(raw, { expectedBundle: app.bundle, force: options.force })
      const updates = Object.keys(validated.fields).length ? value(records.prepare_save, validated.fields) : []
      return queue(async () => {
        const replacement = await newKey()
        const rows = await Promise.all(updates.map(async ([field, bytes]) => {
          const iv = crypto.getRandomValues(new Uint8Array(12))
          const data = await crypto.subtle.encrypt(value(records.cipher_params, identity, field, iv), replacement.key, bytes)
          return [field, { iv, data }]
        }))
        await transaction(scope, 'readwrite', (store, record) => {
          call(records.check_generation, record, active)
          store.delete(IDBKeyRange.bound([scope], [scope, []]))
          store.add(replacement, [scope, ''])
          for (const [field, row] of rows) store.put(row, [scope, field])
        }, 'import snapshot')
        active = replacement
        return {
          ok: true,
          bundle: validated.app.bundle,
          version: validated.version,
          schemaVersion: validated.schemaVersion,
          platform: validated.platform,
          bundleId: validated.bundleId,
          createdAt: validated.createdAt,
          fieldCount: rows.length,
          fields: rows.map(([field]) => field),
          digest: validated.digest,
          sha256: validated.sha256,
        }
      })
    },
  }
}

export async function exportStateSnapshot(profile, app) {
  const store = await openAppStorage(profile, app)
  return store.exportSnapshot()
}

export async function importStateSnapshot(profile, app, raw, options = {}) {
  const store = await openAppStorage(profile, app)
  return store.importSnapshot(raw, options)
}
