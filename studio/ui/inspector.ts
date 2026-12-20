import type { App } from '../../web/types'
import { openAppStorage } from '../../web/storage.mjs'
import { records, value } from '../../runtime/records.mjs'
import { methods } from '../../runtime/http-protocol.mjs'
import { androidSnapshot, databaseTables } from './inspector-data.mjs'

type Row = { key: string, value: string }
type Inspection = { rows: Row[], notes: string[] }
type NetworkEntry = { method: string, url: string, status: string, detail: string }

// Runtime diagnostics deliberately omit URLs. A host that already knows the
// destination can supply a URL, but the inspector keeps at most its origin.
function destination(input: unknown) {
  if (typeof input === 'string' && input.length <= 8192 && /^(https?|wss?):\/\//i.test(input)) {
    try {
      const url = new URL(input)
      if (/^(https?|wss?):$/.test(url.protocol) && !sensitive(url.hostname) &&
          /^[a-z0-9.-]+$/i.test(url.hostname) && !/[a-z0-9]{25}/i.test(url.hostname)) return url.origin
    } catch { /* Do not echo malformed URLs. */ }
  }
  return 'Destination hidden'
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
  if (typeof verb !== 'string' || !/^[A-Za-z]{3,9}$/.test(verb) || !methods.has(verb.toUpperCase())) return null
  const method = verb.toUpperCase(), url = destination(field('url'))
  if (event === 'network.request') {
    const transport = field('transport')
    const status = transport === 'app' ? 'In app' : transport === 'fixture' ? 'Fixture'
      : transport === 'offline' ? 'Offline' : transport === 'pending' ? 'Pending' : 'Request'
    return { method, url, status, detail: 'Request' }
  }
  const status = field('status'), error = field('error'), ms = field('ms'), bytes = field('bytes')
  const detail = []
  if (typeof ms === 'number' && Number.isSafeInteger(ms) && ms >= 0 && ms <= 86400000) detail.push(ms + ' ms')
  if (typeof bytes === 'number' && Number.isSafeInteger(bytes) && bytes >= 0 && bytes <= 2 ** 32) detail.push(bytes + ' B')
  const label = typeof status === 'number' && Number.isInteger(status) && status >= 100 && status < 600 ? String(status)
    : typeof error === 'number' && Number.isInteger(error) && error < 0 && error >= -9999 ? 'Error ' + error : 'Response'
  return { method, url, status: label, detail: detail.join(' · ') }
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

function sensitive(name: string) {
  return /auth|token|pass|pwd|credential|bearer|cookie|session|secret|key|private|encrypt|cipher|vault|login|account|identity|contact|email|phone|address|location|medical|health|wallet|card|payment|pin|otp|jwt|cert|ssn|user(id|name)/i
    .test(name.replace(/[^a-z0-9]/gi, ''))
}

// Only render known settings and counters. A short string could still be a
// password or user content, even if its preference has an innocuous name.
const settings = new Set(('count counter total taps tapcount clicks clickcount launchcount score highscore level progress ' +
  'day streak completed completedcount done minutes seconds enabled active flag muted sound soundenabled music volume ' +
  'notifications notificationsenabled dark isdark darkmode isdarkmode showtips showcompleted onboardingcompleted ' +
  'hasseenwelcome firstrun fontsize fontscale scale zoom speed brightness opacity theme appearance ' +
  'mode language locale sort sortorder order filter color accentcolor selectedtab selectedindex selected page index ' +
  'choice layout view viewmode size units unit haptics vibrations favorites tags colors').split(' '))
const choices = new Set(('true false on off yes no auto system dark light default compact comfortable normal large small ' +
  'grid list asc desc ascending descending date title newest oldest all active completed metric imperial red orange ' +
  'yellow green teal blue indigo purple pink black white gray grey mint').split(' '))

function setting(key: string) {
  if (key.length > 40) return false
  const name = key.replace(/^(?:settings|preferences|app|ui|checklist)[./]/i, '')
  return /^[a-zA-Z][a-zA-Z0-9_. -]*$/.test(name) &&
    (settings.has(name.toLowerCase().replace(/[_. -]/g, '')) || /^day-(?:\d{1,6}|\d{4}-\d{1,2}-\d{1,2})$/.test(name))
}

// File names, table identifiers and preference store names can themselves
// contain private text. Only repeat common, recognizable names in the UI.
const labels = new Set(('app application support library documents files databases database db folder data state default ' +
  'preferences prefs settings config options storage store studio cache code no backup main shared local table ' +
  'test demo sample log logs history records entries item items task tasks todo todos list lists checklist notes note ' +
  'counter counters tally timer daymark day days habit habits progress save saves theme colors tags ' +
  'draft drafts document image images photo photos icon icons thumb thumbnails').split(' '))

function publicName(name: string) {
  return name.length <= 120 && /[a-z]/i.test(name) && /^[a-zA-Z _./-]+$/.test(name) &&
    name.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[ _./-]+/).every(part => !part || labels.has(part))
}

function displayValue(key: string, input: unknown) {
  if (typeof input === 'boolean') return String(input)
  if (typeof input === 'bigint' || typeof input === 'number') {
    if (Math.abs(Number(input)) <= 2147483648) return String(input)
  }
  if (typeof input === 'string' && input.length <= 16) {
    if (choices.has(input.toLowerCase()) || /^-?\d{1,9}(?:\.\d{1,6})?$/.test(input)) return input
    if (/^(language|locale)$/i.test(key) && /^[a-z]{2}([-_][A-Z]{2})?$/.test(input)) return input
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
    if (!(bytes instanceof Uint8Array) || path.length > 160 || sensitive(path) ||
        !/^[a-zA-Z0-9_./ -]+$/.test(path) || /(^|\/)\.|\d{7}|[a-zA-Z0-9]{25}/.test(path)) return
    const extension = path.slice(path.lastIndexOf('.'))
    const database = /^\.(db|sqlite|sqlite3)$/i.test(extension)
    if (!database && !/^\.(txt|json|plist|xml|csv|bin|dat|log|jpg|jpeg|png|webp|gif|pdf|md|data)$/i.test(extension)) return
    const label = publicName(path.slice(0, -extension.length)) ? path : '#' + (++anonymous) + extension
    add((database ? 'Database · ' : 'File · ') + label, bytes.byteLength + ' B')
    if (!database || !bytes.byteLength || rows.length >= limit) return
    if (++databases > 8) { notes.add('Table inspection is limited to eight databases.'); return }
    try {
      const tables = await databaseTables(bytes, engine === 'IPA')
      const names = tables.filter(name => /^[a-zA-Z_][a-zA-Z0-9_]{0,31}$/.test(name) && publicName(name))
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
      if (typeof name !== 'string' || !name || name.length > 160 || name.includes('/') || name.startsWith('.') || sensitive(name)) continue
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
        setting(key) && !sensitive(store) && (publicName(store) || store === build.bundle + '_preferences'))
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
        const path = pair[0].replace(/^(?:file:\/\/(?:localhost)?)?\/guest\//, '')
        if (path !== pair[0]) await file(path.replaceAll('%20', ' '), pair[1])
      }
    }
  } catch { notes.add('Some saved records have an unsupported or invalid format.') }
  notes.add(privacy)
  return { rows, notes: [...notes] }
}
