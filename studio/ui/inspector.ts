import type { App } from '../../web/types'
import { openAppStorage } from '../../web/storage.mjs'
import { records, value } from '../../runtime/records.mjs'
import makeStudioUiInspector from '../../runtime/wasm/studio-ui-inspector.mjs'
import { androidSnapshot, databaseTables } from './inspector-data.mjs'

const core = makeStudioUiInspector({})

type Row = { key: string, value: string }
type Inspection = { rows: Row[], notes: string[] }
type NetworkEntry = { method: string, url: string, status: string, detail: string }

function text(input: unknown) {
  return typeof input === 'string' ? input : ''
}

// Runtime diagnostics deliberately omit URLs. A host that already knows the
// destination can supply a URL, but the inspector keeps at most its origin.
function destination(input: unknown) {
  return core.destination(text(input))
}

export function networkEntry(kind: string, data: unknown): NetworkEntry | null {
  if (typeof kind !== 'string' || !data || typeof data !== 'object') return null
  const event = kind.replace(/^ios\./, '')
  // Never stringify the log object, walk its headers or call guest accessors.
  function field(key: string): unknown {
    try { return Object.getOwnPropertyDescriptor(data, key)?.value } catch { return undefined }
  }
  if (event === 'websocket.open') {
    return { method: field('protocol') === 'wss:' ? 'WSS' : 'WS', url: destination(field('url')),
      status: 'Opening', detail: 'WebSocket' }
  }
  if (event !== 'network.request' && event !== 'network.response') return null
  const verb = field('method')
  if (typeof verb !== 'string' || !core.method_valid(verb)) return null
  const method = verb.toUpperCase(), url = destination(field('url'))
  if (event === 'network.request') {
    const status = core.transport_status(text(field('transport')))
    return { method, url, status, detail: 'Request' }
  }
  const status = field('status'), error = field('error'), ms = field('ms'), bytes = field('bytes')
  const hasStatus = typeof status === 'number', hasError = typeof error === 'number'
  const label = core.response_status(hasStatus, hasStatus ? status : 0,
    hasError, hasError ? error : 0)
  const hasMs = typeof ms === 'number', hasBytes = typeof bytes === 'number'
  const detail = core.response_detail(hasMs, hasMs ? ms : 0, hasBytes, hasBytes ? bytes : 0)
  return { method, url, status: label, detail }
}

// openAppStorage initializes a scope on first use. Check existence by key
// only, without opening an absent database or reading any record values.
async function savedFields(profile: string, build: Pick<App, 'bundle' | 'revision'>, fields: string[]) {
  const name = 'web-sim-state'
  const database = (await indexedDB.databases()).find(db => db.name === name)
  if (!database) return []
  if (database.version !== 1) throw new Error('Unsupported storage version.')
  const identity = value(records.scope_identity, profile, build)
  const scope = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity))
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name, 1)
    // The database may have been removed since databases() resolved.
    request.onupgradeneeded = () => request.transaction?.abort()
    request.onerror = () => reject(request.error)
    request.onsuccess = () => resolve(request.result)
  })
  try {
    return await new Promise<string[]>((resolve, reject) => {
      const tx = db.transaction('guest', 'readonly'), store = tx.objectStore('guest')
      const [marker, ...keys] = ['', ...fields].map(field => store.getKey([scope, field]))
      tx.onabort = () => reject(tx.error)
      tx.oncomplete = () => resolve(marker.result ? fields.filter((_, i) => keys[i].result) : [])
    })
  } finally { db.close() }
}

// Only render known settings and counters. A short string could still be a
// password or user content, even if its preference has an innocuous name.
const setting = (key: string) => core.setting(key)

// File names, table identifiers and preference store names can themselves
// contain private text. Only repeat common, recognizable names in the UI.
const publicName = (name: string) => core.public_name(name)

function displayValue(key: string, input: unknown) {
  if (typeof input === 'boolean') {
    return core.display_value(key, 0, 0, String(input)) || undefined
  }
  if (typeof input === 'bigint' || typeof input === 'number') {
    return core.display_value(key, 1, Number(input), String(input)) || undefined
  }
  if (typeof input === 'string') {
    return core.display_value(key, 2, 0, input) || undefined
  }
}

const limit = 100
const noData = 'No supported data saved for this build in this tab.'
const unavailable = 'Saved data is unavailable in this browser or tab.'
const privacy = 'Only saved settings and file metadata are shown. Free text and unfamiliar names are hidden.'

export async function inspectStorage(app: App, profile?: string): Promise<Inspection> {
  const rows: Row[] = [], notes = new Set<string>()
  const engine = app.engine, build = { bundle: app.bundle, revision: app.revision }
  const fields = engine === 'APK' ? ['dexPreferences'] : engine === 'IPA' ? ['preferences', 'files']
    : engine === 'Swift' ? ['files'] : engine === 'Compose' ? ['preferences'] : []
  if (!fields.length) return { rows, notes: ['Storage inspection is unavailable for this runtime.'] }
  if (!build.bundle || !build.revision) return { rows, notes: ['This build has no saved storage identity.'] }

  let saved: Record<string, unknown>
  try {
    // profileId() may write to sessionStorage. Only reuse an existing ID.
    const id = profile ?? sessionStorage.getItem('web-sim.profile')
    if (!id) return { rows, notes: [noData] }
    const names = await savedFields(id, build, fields)
    if (!names.length) return { rows, notes: [noData] }
    const store = await openAppStorage(id, build)
    saved = await store.load(names)
  } catch { return { rows, notes: [unavailable] } }

  function full() {
    if (rows.length < limit) return false
    notes.add('Showing the first ' + limit + ' entries.')
    return true
  }
  function add(key: string, value: string) {
    if (!full()) rows.push({ key, value })
  }
  function preference(key: unknown, input: unknown, store = '') {
    if (typeof key !== 'string' || !setting(key)) return
    const result = displayValue(key, input)
    if (result !== undefined) add(store ? store + ' / ' + key : key, result)
  }

  let databases = 0, anonymous = 0
  async function file(path: string, bytes: Uint8Array) {
    if (!(bytes instanceof Uint8Array) || !core.file_path_allowed(path)) return
    const extension = core.file_extension(path)
    const database = core.database_extension(extension)
    if (!database && !core.supported_file_extension(extension)) return
    const label = publicName(path.slice(0, -extension.length)) ? path : '#' + (++anonymous) + extension
    add((database ? 'Database · ' : 'File · ') + label, bytes.byteLength + ' B')
    if (!database || !bytes.byteLength || rows.length >= limit) return
    if (++databases > 8) { notes.add('Table inspection is limited to eight databases.'); return }
    try {
      const tables = await databaseTables(bytes, engine === 'IPA')
      const names = tables.filter(name => core.table_name_valid(name))
      if (names.length) add('Tables · ' + label.split('/').pop(), names.slice(0, 16).join(', '))
      if (names.length > 16) notes.add('Showing up to 16 table names per database.')
    } catch { notes.add('Table names are unavailable for some databases.') }
  }

  // StudioStorage.swift writes [String: Data] here. Each value is a
  // separate JSON scalar encoded as base64. Do not decode arbitrary keys.
  function swiftPreferences(bytes: Uint8Array) {
    if (bytes.length > 262144) { notes.add('This Swift preferences file is too large to inspect.'); return }
    try {
      const dict = JSON.parse(new TextDecoder().decode(bytes))
      if (!dict || typeof dict !== 'object' || Array.isArray(dict)) throw new Error()
      for (const key of Object.keys(dict)) {
        if (full()) break
        if (!setting(key)) continue
        const encoded = dict[key]
        if (typeof encoded !== 'string' || encoded.length > 48) continue
        try { preference(key, JSON.parse(atob(encoded)), 'AppStorage') }
        catch { /* Ignore an invalid value without exposing it. */ }
      }
    } catch { notes.add('Swift preferences could not be read.') }
  }

  async function swiftFiles(directory: Map<unknown, unknown>, parent = '/data', depth = 0) {
    if (depth > 12) { notes.add('Deep folders are hidden.'); return }
    for (const [name, content] of directory) {
      if (full()) break
      if (typeof name !== 'string' || !core.swift_entry_name(name)) continue
      const path = parent + '/' + name
      if (content instanceof Map) await swiftFiles(content, path, depth + 1)
      else if (content instanceof Uint8Array) {
        if (path === '/data/studio-preferences.json') swiftPreferences(content)
        await file(path, content)
      }
    }
  }

  try {
    if (saved.dexPreferences instanceof Uint8Array) {
      const snapshot = androidSnapshot(saved.dexPreferences, build.bundle, (key, store) =>
        setting(key) && !core.sensitive(store) && (publicName(store) || store === build.bundle + '_preferences'))
      for (const { store, key, input } of snapshot.preferences) {
        if (full()) break
        const group = store === build.bundle + '_preferences' ? 'Default' : store
        if (input && typeof input === 'object' && 'count' in input) add(group + ' / ' + key, input.count + (input.count === 1 ? ' item' : ' items'))
        else preference(key, input, group)
      }
      for (const { path, bytes } of snapshot.files) {
        if (full()) break
        await file(path, bytes)
      }
    }
    if (Array.isArray(saved.preferences)) {
      for (const pair of saved.preferences) {
        if (full()) break
        if (Array.isArray(pair)) preference(pair[0], pair[1])
      }
    }
    if (engine === 'Swift' && saved.files instanceof Map) await swiftFiles(saved.files)
    if (engine === 'IPA' && Array.isArray(saved.files)) {
      for (const pair of saved.files) {
        if (full()) break
        if (!Array.isArray(pair) || typeof pair[0] !== 'string' || pair[0].length > 512) continue
        const path = core.guest_path(pair[0])
        if (path) await file(path, pair[1])
      }
    }
  } catch { notes.add('Some saved records have an unsupported or invalid format.') }
  notes.add(privacy)
  return { rows, notes: [...notes] }
}
