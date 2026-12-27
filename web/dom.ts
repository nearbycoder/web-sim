import {
  createElement, Bell, LockKeyhole, PlusSquare, Camera, Check, ChevronLeft, ChevronRight, ChevronsUpDown, Circle, CircleHelp,
  ExternalLink, FoldHorizontal, Keyboard, LayoutGrid, Maximize, Minimize, Minus, Moon, Sun, PanelLeftClose,
  PanelLeftOpen, PanelsLeftRight, Plus, RotateCcw, RotateCwSquare, Search, SlidersHorizontal,
  Smartphone, Square, Tablet, UnfoldHorizontal, Volume2, VolumeX, X,
} from 'lucide'
import type { Device, Display } from './types'
import { byId, deviceRules, metrics } from '../runtime/devices.mjs'
import { windowView } from './presentation'
import type { AppearanceMode, NetworkLogEntry } from './services'

const icons = {
  Bell, LockKeyhole, PlusSquare, Camera, Check, ChevronLeft, ChevronRight, ChevronsUpDown, Circle, CircleHelp, ExternalLink,
  FoldHorizontal, Keyboard, LayoutGrid, Maximize, Minimize, Minus, Moon, Sun, PanelLeftClose, PanelLeftOpen,
  PanelsLeftRight, Plus, RotateCcw, RotateCwSquare, Search, SlidersHorizontal, Smartphone,
  Square, Tablet, UnfoldHorizontal, Volume2, VolumeX, X,
}
export function icon(name: keyof typeof icons, size = 18) {
  return createElement(icons[name], { width: size, height: size, 'aria-hidden':'true','stroke-width':1.8 })
}
export function symbol(device: Device) { return icon(deviceRules.model_icon(!!device.inner,device.family)) }
export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string) {
  const node = document.createElement(tag)
  if (text != null) node.textContent = text
  if (className) node.className = className
  return node
}
export function button(text: string, click: () => void, className = '') {
  const node = el('button', text, className); node.onclick = click; return node
}
export function press(node: HTMLElement, yes: boolean) { node.setAttribute('aria-pressed', String(yes)) }
let toastTimer = 0
export function notice(text: string) {
  $('toast').textContent = text; $('toast').hidden = false
  clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => $('toast').hidden = true, 2500)
}
export function setup() {
  document.querySelectorAll<HTMLElement>('[data-icon]').forEach(node => {
    node.replaceChildren(icon(node.dataset.icon as keyof typeof icons))
  })
  document.querySelectorAll<HTMLDialogElement>('dialog').forEach(dialog => {
    dialog.querySelector<HTMLButtonElement>('[data-close]')!.onclick = () => dialog.close()
    dialog.addEventListener('click', e => {
      const b = dialog.getBoundingClientRect()
      if (e.target === dialog && (e.clientX < b.left || e.clientY < b.top || e.clientX > b.right || e.clientY > b.bottom)) dialog.close()
    })
  })
}
export function appendRow(table:HTMLElement,name:string,value:string|HTMLElement) {
  const div=el('div'), dd=el('dd')
  dd.append(value); div.append(el('dt',name),dd); table.append(div)
  return dd
}
export function describe(rows: string[][], shortcuts = false) {
  const dl = el('dl')
  for (const [name,value] of rows) appendRow(dl,name,shortcuts?el('kbd',value):value)
  return dl
}
export function help(shortcuts: boolean) { windowView.help(shortcuts) }

/* -------------------------------------------------------------------------- */
/* Wave 8 · Accessibility Vision Deficiency Filters                           */
/* -------------------------------------------------------------------------- */

export type VisionFilterMode = 'none' | 'protanopia' | 'deuteranopia' | 'tritanopia' | 'achromatopsia' | 'high-contrast'

export type VisionFilterSpec = {
  id: VisionFilterMode
  label: string
  description: string
  matrix?: string
  css: string
}

const PROTANOPIA_MATRIX = '0.567 0.433 0 0 0 0.558 0.442 0 0 0 0 0.242 0.758 0 0 0 0 0 1 0'
const DEUTERANOPIA_MATRIX = '0.625 0.375 0 0 0 0.7 0.3 0 0 0 0 0.3 0.7 0 0 0 0 0 1 0'
const TRITANOPIA_MATRIX = '0.95 0.05 0 0 0 0 0.433 0.567 0 0 0 0.475 0.525 0 0 0 0 0 1 0'
const ACHROMATOPSIA_MATRIX = '0.299 0.587 0.114 0 0 0.299 0.587 0.114 0 0 0.299 0.587 0.114 0 0 0 0 0 1 0'

export const VISION_FILTER_MODES: readonly Readonly<VisionFilterSpec>[] = Object.freeze([
  Object.freeze({ id: 'none', label: 'None', description: 'Default simulator rendering', css: 'none' }),
  Object.freeze({ id: 'protanopia', label: 'Protanopia', description: 'Red-blind color vision simulation', matrix: PROTANOPIA_MATRIX, css: 'url(#vision-protanopia)' }),
  Object.freeze({ id: 'deuteranopia', label: 'Deuteranopia', description: 'Green-blind color vision simulation', matrix: DEUTERANOPIA_MATRIX, css: 'url(#vision-deuteranopia)' }),
  Object.freeze({ id: 'tritanopia', label: 'Tritanopia', description: 'Blue-blind color vision simulation', matrix: TRITANOPIA_MATRIX, css: 'url(#vision-tritanopia)' }),
  Object.freeze({ id: 'achromatopsia', label: 'Achromatopsia', description: 'Monochrome color vision simulation', matrix: ACHROMATOPSIA_MATRIX, css: 'url(#vision-achromatopsia)' }),
  Object.freeze({ id: 'high-contrast', label: 'High Contrast', description: 'Boosted contrast with reduced saturation', css: 'url(#vision-high-contrast)' }),
])

export const VISION_FILTERS: Readonly<Record<VisionFilterMode, Readonly<VisionFilterSpec>>> = Object.freeze(
  Object.fromEntries(VISION_FILTER_MODES.map(spec => [spec.id, spec])) as Record<VisionFilterMode, Readonly<VisionFilterSpec>>,
)

export const DEFAULT_VISION_FILTER: VisionFilterMode = 'none'

export function normalizeVisionFilter(value: unknown): VisionFilterMode {
  const raw = String(value ?? '').trim().toLowerCase()
  return VISION_FILTER_MODES.some(spec => spec.id === raw) ? raw as VisionFilterMode : DEFAULT_VISION_FILTER
}

export function visionFilterMatrix(mode: unknown): string | null {
  return VISION_FILTERS[normalizeVisionFilter(mode)].matrix ?? null
}

export function visionFilterCss(mode: unknown): string {
  return VISION_FILTERS[normalizeVisionFilter(mode)].css
}

export function renderVisionFilterDefs(doc: Document | null = typeof document !== 'undefined' ? document : null): SVGSVGElement | null {
  if (!doc?.createElementNS) return null
  const namespace = 'http://www.w3.org/2000/svg'
  const svg = doc.createElementNS(namespace, 'svg') as SVGSVGElement
  svg.setAttribute('id', 'vision-filter-defs')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('width', '0')
  svg.setAttribute('height', '0')
  svg.setAttribute('focusable', 'false')
  if (svg.style) {
    svg.style.position = 'absolute'
    svg.style.width = '0'
    svg.style.height = '0'
    svg.style.overflow = 'hidden'
    svg.style.pointerEvents = 'none'
  }
  const defs = doc.createElementNS(namespace, 'defs')
  svg.appendChild(defs)
  for (const spec of VISION_FILTER_MODES) {
    if (spec.id === 'none') continue
    const filter = doc.createElementNS(namespace, 'filter')
    filter.setAttribute('id', `vision-${spec.id}`)
    filter.setAttribute('color-interpolation-filters', 'sRGB')
    if (spec.matrix) {
      const matrix = doc.createElementNS(namespace, 'feColorMatrix')
      matrix.setAttribute('type', 'matrix')
      matrix.setAttribute('values', spec.matrix)
      filter.appendChild(matrix)
    } else {
      const desaturate = doc.createElementNS(namespace, 'feColorMatrix')
      desaturate.setAttribute('type', 'saturate')
      desaturate.setAttribute('values', '0.18')
      filter.appendChild(desaturate)
      const transfer = doc.createElementNS(namespace, 'feComponentTransfer')
      for (const channel of ['feFuncR', 'feFuncG', 'feFuncB']) {
        const func = doc.createElementNS(namespace, channel)
        func.setAttribute('type', 'linear')
        func.setAttribute('slope', '1.55')
        func.setAttribute('intercept', '-0.24')
        transfer.appendChild(func)
      }
      filter.appendChild(transfer)
    }
    defs.appendChild(filter)
  }
  return svg
}

export function applyVisionFilter(
  target: HTMLElement | null | undefined,
  mode: unknown,
): VisionFilterMode {
  const normalized = normalizeVisionFilter(mode)
  if (!target) return normalized
  target.dataset.visionFilter = normalized
  target.setAttribute('data-vision-filter', normalized)
  if (target.style) target.style.filter = visionFilterCss(normalized)
  return normalized
}

/* -------------------------------------------------------------------------- */
/* Wave 8 · Layout Inspector Crosshair Picker                                 */
/* -------------------------------------------------------------------------- */

export type InspectableControl = {
  role?: string
  label?: string
  x: number
  y: number
  width: number
  height: number
  perform?: () => void
  [key: string]: unknown
}

export type Point = { x: number, y: number }

// Returns the topmost control containing the framebuffer-space point, or -1.
export function hitTestControl(controls: readonly InspectableControl[], x: number, y: number): number {
  if (!Array.isArray(controls) || !Number.isFinite(x) || !Number.isFinite(y)) return -1
  for (let i = controls.length - 1; i >= 0; i--) {
    const c = controls[i]
    if (!c || !Number.isFinite(c.x) || !Number.isFinite(c.y) || !(c.width > 0) || !(c.height > 0)) continue
    if (x >= c.x && y >= c.y && x <= c.x + c.width && y <= c.y + c.height) return i
  }
  return -1
}

export const pickControlAt = hitTestControl

export function devicePointFromClient(
  clientX: number,
  clientY: number,
  rect: { left: number, top: number, width: number, height: number } | null | undefined,
  display: Pick<Display, 'px' | 'py' | 'width' | 'height'> | null | undefined,
): Point | null {
  if (!rect || !display || !(rect.width > 0) || !(rect.height > 0)) return null
  if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return null
  const px = display.px > 0 ? display.px : display.width
  const py = display.py > 0 ? display.py : display.height
  if (!(px > 0) || !(py > 0)) return null
  return {
    x: (clientX - rect.left) * px / rect.width,
    y: (clientY - rect.top) * py / rect.height,
  }
}

export const controlPointFromClient = devicePointFromClient

export function controlAtClientPoint(
  controls: readonly InspectableControl[],
  clientX: number,
  clientY: number,
  rect: { left: number, top: number, width: number, height: number } | null | undefined,
  display: Pick<Display, 'px' | 'py' | 'width' | 'height'> | null | undefined,
): number {
  const point = devicePointFromClient(clientX, clientY, rect, display)
  return point ? hitTestControl(controls, point.x, point.y) : -1
}

/* -------------------------------------------------------------------------- */
/* Wave 8 · Network Inspector Helpers                                         */
/* -------------------------------------------------------------------------- */

export type NetworkEntryLike = Partial<NetworkLogEntry> & {
  requestHeaders?: Record<string, unknown>
  responseHeaders?: Record<string, unknown>
  headers?: Record<string, unknown>
  requestBody?: unknown
  responseBody?: unknown
  body?: unknown
  response?: unknown
  responseText?: string
  contentType?: string
  mimeType?: string
}

export type NetworkRequestFilters = {
  query?: string
  method?: string
  status?: string
}

export type NetworkResponseDetails = {
  id: number | null
  method: string
  url: string
  status: number | null
  statusText: string
  ok: boolean
  error: number | null
  timeMs: number
  bytes: number
  profile: string
  requestHeaders: Record<string, string>
  responseHeaders: Record<string, string>
  contentType: string
  bodyText: string
  formattedBody: string
  isJson: boolean
  curl: string
}

export const NETWORK_METHOD_FILTERS = ['ALL', 'GET', 'POST', 'PUT', 'DELETE'] as const
export const NETWORK_STATUS_FILTERS = ['ALL', '2xx', '3xx', '4xx', '5xx', 'ERR'] as const

export function networkEntryUrl(entry: NetworkEntryLike): string {
  return String(entry.origin ?? '') + String(entry.path ?? '')
}

function normalizeHeaderMap(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  if (!raw || typeof raw !== 'object') return out
  if (Array.isArray(raw)) {
    for (const pair of raw) {
      if (Array.isArray(pair) && pair.length >= 2) out[String(pair[0])] = String(pair[1])
    }
    return out
  }
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (value === undefined || value === null) continue
    out[key] = typeof value === 'string' ? value : JSON.stringify(value)
  }
  return out
}

function requestBodyRaw(entry: NetworkEntryLike): string | null {
  const raw = entry.requestBody !== undefined ? entry.requestBody : entry.body
  if (raw === undefined || raw === null) return null
  if (typeof raw === 'string') return raw
  try { return JSON.stringify(raw) } catch { return String(raw) }
}

export function networkRequestHeaders(entry: NetworkEntryLike): Record<string, string> {
  const headers = normalizeHeaderMap(entry.requestHeaders ?? entry.headers)
  if (!headers.Accept && !headers.accept) headers.Accept = '*/*'
  if (requestBodyRaw(entry) !== null && !headers['Content-Type'] && !headers['content-type']) {
    headers['Content-Type'] = 'application/json'
  }
  return headers
}

function responseBodyRaw(entry: NetworkEntryLike): unknown {
  for (const key of ['responseBody', 'responseText', 'response', 'body'] as const) {
    const value = (entry as Record<string, unknown>)[key]
    if (value !== undefined && value !== null) {
      if (key === 'response' && typeof value === 'object' && !Array.isArray(value)) {
        const record = value as Record<string, unknown>
        if (record.body !== undefined || record.text !== undefined || record.data !== undefined) {
          return record.body ?? record.text ?? record.data
        }
      }
      return value
    }
  }
  return undefined
}

function parseMaybeJson(raw: unknown): { value: unknown, isJson: boolean } {
  if (raw === undefined || raw === null) return { value: undefined, isJson: false }
  if (typeof raw === 'object') return { value: raw, isJson: true }
  if (typeof raw !== 'string') return { value: raw, isJson: false }
  const text = raw.trim()
  if (!text) return { value: '', isJson: false }
  if (/^[\[{]/.test(text)) {
    try { return { value: JSON.parse(text), isJson: true } } catch {}
  }
  if (text === 'true' || text === 'false' || text === 'null' || /^-?\d+(?:\.\d+)?$/.test(text)) {
    try { return { value: JSON.parse(text), isJson: true } } catch {}
  }
  return { value: raw, isJson: false }
}

function headerLookup(headers: Record<string, string>, name: string): string | undefined {
  const target = name.toLowerCase()
  for (const [key, value] of Object.entries(headers)) if (key.toLowerCase() === target) return value
  return undefined
}

export function networkResponseHeaders(entry: NetworkEntryLike): Record<string, string> {
  const headers = normalizeHeaderMap(entry.responseHeaders)
  const body = responseBodyRaw(entry)
  const parsed = parseMaybeJson(body)
  if (!headerLookup(headers, 'content-type')) {
    const declared = entry.contentType || entry.mimeType
    headers['Content-Type'] = declared || (parsed.isJson ? 'application/json' : body !== undefined ? 'text/plain; charset=utf-8' : 'application/octet-stream')
  }
  if (!headerLookup(headers, 'content-length') && entry.bytes) headers['Content-Length'] = String(entry.bytes)
  if (!headerLookup(headers, 'x-web-sim-profile') && entry.profile) headers['X-Web-Sim-Profile'] = String(entry.profile)
  return headers
}

const STATUS_TEXT: Record<number, string> = {
  200: 'OK', 201: 'Created', 202: 'Accepted', 204: 'No Content', 301: 'Moved Permanently',
  302: 'Found', 304: 'Not Modified', 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden',
  404: 'Not Found', 405: 'Method Not Allowed', 408: 'Request Timeout', 409: 'Conflict',
  429: 'Too Many Requests', 500: 'Internal Server Error', 502: 'Bad Gateway',
  503: 'Service Unavailable', 504: 'Gateway Timeout',
}

export function networkStatusText(entry: NetworkEntryLike): string {
  if (entry.error !== null && entry.error !== undefined) return 'Network Error'
  if (typeof entry.status === 'number') return STATUS_TEXT[entry.status] || (entry.status >= 500 ? 'Server Error' : entry.status >= 400 ? 'Client Error' : entry.status >= 300 ? 'Redirect' : '')
  return 'Pending'
}

export function formatCurlCommand(entry: NetworkEntryLike): string {
  const method = String(entry.method || 'GET').toUpperCase()
  const url = networkEntryUrl(entry)
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`
  const parts = ['curl', '-X', method, quote(url)]
  const headers = networkRequestHeaders(entry)
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === 'accept' && value === '*/*') continue
    parts.push('-H', quote(`${key}: ${value}`))
  }
  const body = requestBodyRaw(entry)
  if (body !== null) parts.push('-d', quote(body))
  return parts.join(' ')
}

export const buildCurlCommand = formatCurlCommand
export const curlForNetworkEntry = formatCurlCommand
export const networkEntryCurl = formatCurlCommand

export function formatNetworkResponsePreview(entry: NetworkEntryLike): string {
  const raw = responseBodyRaw(entry)
  if (raw === undefined || raw === null || raw === '') {
    if (entry.error !== null && entry.error !== undefined) return `Request failed with network error ${entry.error}.`
    if (entry.status === 204) return '(empty response body)'
    return 'No response body captured.'
  }
  const parsed = parseMaybeJson(raw)
  if (parsed.isJson) {
    try { return JSON.stringify(parsed.value, null, 2) } catch { return String(raw) }
  }
  return String(raw)
}

export const formatResponsePreview = formatNetworkResponsePreview

export function networkResponseDetails(entry: NetworkEntryLike): NetworkResponseDetails {
  const url = networkEntryUrl(entry)
  const method = String(entry.method || 'GET').toUpperCase()
  const responseHeaders = networkResponseHeaders(entry)
  const requestHeaders = networkRequestHeaders(entry)
  const contentType = headerLookup(responseHeaders, 'content-type') || 'application/octet-stream'
  const raw = responseBodyRaw(entry)
  const parsed = parseMaybeJson(raw)
  const bodyText = raw === undefined || raw === null ? '' : typeof raw === 'string' ? raw : (() => { try { return JSON.stringify(raw) } catch { return String(raw) } })()
  return {
    id: typeof entry.id === 'number' ? entry.id : null,
    method,
    url,
    status: typeof entry.status === 'number' ? entry.status : null,
    statusText: networkStatusText(entry),
    ok: !!entry.ok,
    error: typeof entry.error === 'number' ? entry.error : null,
    timeMs: typeof entry.ms === 'number' ? entry.ms : 0,
    bytes: typeof entry.bytes === 'number' ? entry.bytes : 0,
    profile: String(entry.profile || 'normal'),
    requestHeaders,
    responseHeaders,
    contentType,
    bodyText,
    formattedBody: formatNetworkResponsePreview(entry),
    isJson: parsed.isJson,
    curl: formatCurlCommand(entry),
  }
}

export const previewNetworkResponse = networkResponseDetails

export function filterNetworkEntries<T extends NetworkEntryLike>(
  entries: readonly T[],
  filters: NetworkRequestFilters | string | null | undefined = {},
  status?: string | null,
): T[] {
  const opts: NetworkRequestFilters = typeof filters === 'string'
    ? (/^(?:ALL|GET|POST|PUT|DELETE|PATCH)$/i.test(filters.trim())
      ? { method: filters, status: status ?? undefined }
      : { query: filters, status: status ?? undefined })
    : (filters ?? {})
  if (status && !opts.status) opts.status = status
  const query = String(opts.query ?? '').trim().toLowerCase()
  const method = String(opts.method ?? 'ALL').trim().toUpperCase()
  const statusFilter = String(opts.status ?? 'ALL').trim().toUpperCase()
  return entries.filter(entry => {
    if (method && method !== 'ALL' && String(entry.method || '').toUpperCase() !== method) return false
    if (statusFilter && statusFilter !== 'ALL') {
      const status = typeof entry.status === 'number' ? entry.status : null
      if (statusFilter === 'ERR' || statusFilter === 'ERROR') {
        if (!(entry.error !== null && entry.error !== undefined) && status !== null && status < 400) return false
        if (entry.error === null || entry.error === undefined) {
          if (status === null || status < 400) return false
        }
      } else if (/^[1-5]xx$/i.test(statusFilter)) {
        const bucket = Number(statusFilter[0]) * 100
        if (status === null || status < bucket || status >= bucket + 100) return false
      } else if (/^\d{3}$/.test(statusFilter)) {
        if (status !== Number(statusFilter)) return false
      }
    }
    if (!query) return true
    const url = networkEntryUrl(entry).toLowerCase()
    const statusText = String(entry.status ?? entry.error ?? '').toLowerCase()
    return url.includes(query) || statusText.includes(query)
  })
}

/* -------------------------------------------------------------------------- */
/* Wave 8 · Console Inspector Helpers                                         */
/* -------------------------------------------------------------------------- */

export type ConsoleEventLike = {
  sequence?: number
  time?: number
  app?: string
  type?: string
  detail?: unknown
  level?: string
  severity?: string
  category?: string
  [key: string]: unknown
}

export type ConsoleEventCategory = 'input' | 'device' | 'network' | 'system'
export type ConsoleEventSeverity = 'error' | 'warning' | 'info'
export type ConsoleFilterChip = 'all' | 'errors' | 'warnings' | 'input' | 'network' | 'system'

export const CONSOLE_FILTER_CHIPS: readonly { id: ConsoleFilterChip, label: string }[] = Object.freeze([
  Object.freeze({ id: 'all', label: 'All' }),
  Object.freeze({ id: 'errors', label: 'Errors' }),
  Object.freeze({ id: 'warnings', label: 'Warnings' }),
  Object.freeze({ id: 'input', label: 'Input' }),
  Object.freeze({ id: 'network', label: 'Network' }),
  Object.freeze({ id: 'system', label: 'System' }),
])

export function consoleEventCategory(event: ConsoleEventLike | string): ConsoleEventCategory {
  const type = typeof event === 'string' ? event : String(event?.type ?? '')
  const explicit = typeof event === 'object' && event ? String(event.category ?? '') : ''
  if (explicit === 'input' || explicit === 'network' || explicit === 'system' || explicit === 'device') return explicit
  if (type === 'gesture' || type === 'pinch' || type.startsWith('gesture') || type.startsWith('pinch') || type.startsWith('input') || type.startsWith('touch')) return 'input'
  if (type === 'motion' || type === 'location' || type.startsWith('device.') || type.startsWith('biometrics')) return 'device'
  if (type.startsWith('network') || type.startsWith('push') || type.startsWith('notification') || type.startsWith('websocket')) return 'network'
  return 'system'
}

export function consoleEventSeverity(event: ConsoleEventLike): ConsoleEventSeverity {
  const declared = String(event?.severity ?? event?.level ?? '').toLowerCase()
  if (declared === 'error' || declared === 'fatal' || declared === 'critical') return 'error'
  if (declared === 'warn' || declared === 'warning') return 'warning'
  const text = `${String(event?.type ?? '')} ${event?.detail == null ? '' : typeof event.detail === 'string' ? event.detail : JSON.stringify(event.detail)}`.toLowerCase()
  if (/\b(error|failed|failure|fault|crash|exception|denied|rejected|unhandled)\b/.test(text) || /\.(error|fail|failed)$/.test(String(event?.type ?? '').toLowerCase())) return 'error'
  if (/\b(warn|warning|deprecated|timeout|timed out|low.?memory|retry|retrying|slow)\b/.test(text) || /\.warn(ing)?$/.test(String(event?.type ?? '').toLowerCase())) return 'warning'
  return 'info'
}

export function filterConsoleEvents<T extends ConsoleEventLike>(
  events: readonly T[],
  filters: { query?: string, category?: string, chip?: string } = {},
): T[] {
  const query = String(filters.query ?? '').trim().toLowerCase()
  const chip = String(filters.chip ?? 'all').trim().toLowerCase() as ConsoleFilterChip | 'all'
  const category = String(filters.category ?? 'all').trim().toLowerCase()
  return events.filter(event => {
    if (chip === 'errors' && consoleEventSeverity(event) !== 'error') return false
    else if (chip === 'warnings' && consoleEventSeverity(event) !== 'warning') return false
    else if (chip === 'input' || chip === 'network' || chip === 'system') {
      const eventCategory = consoleEventCategory(event)
      if (chip === 'system') {
        if (eventCategory !== 'system' && eventCategory !== 'device') return false
      } else if (eventCategory !== chip) return false
    } else if (category !== 'all') {
      if (category === 'input' || category === 'network' || category === 'system' || category === 'device') {
        if (consoleEventCategory(event) !== category) return false
      }
    }
    if (!query) return true
    const detailText = event.detail == null ? '' : typeof event.detail === 'string' ? event.detail : JSON.stringify(event.detail)
    return String(event.app ?? '').toLowerCase().includes(query)
      || String(event.type ?? '').toLowerCase().includes(query)
      || detailText.toLowerCase().includes(query)
  })
}

export function formatConsoleEventLogLine(event: ConsoleEventLike): string {
  const ts = typeof event.time === 'number' && Number.isFinite(event.time)
    ? new Date(event.time).toISOString()
    : ''
  const detail = event.detail == null ? '' : typeof event.detail === 'string' ? event.detail : JSON.stringify(event.detail)
  const severity = consoleEventSeverity(event)
  const prefix = [ts, severity === 'info' ? '' : severity.toUpperCase(), event.app || 'system', event.type || 'event']
    .filter(Boolean).join(' ')
  return detail ? `${prefix} ${detail}` : prefix
}

export function formatConsoleEventsLog(events: readonly ConsoleEventLike[]): string {
  return events.map(formatConsoleEventLogLine).join('\n') + (events.length ? '\n' : '')
}

export function formatConsoleEventsJson(events: readonly ConsoleEventLike[]): string {
  return JSON.stringify(events, null, 2)
}

export const consoleEventsToJson = formatConsoleEventsJson
export const consoleEventsToLog = formatConsoleEventsLog

export function buildConsoleExport(events: readonly ConsoleEventLike[], format: 'json' | 'log' | string) {
  const normalized = String(format).toLowerCase() === 'log' ? 'log' : 'json'
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  return {
    format: normalized,
    filename: `console-events-${stamp}.${normalized}`,
    mimeType: normalized === 'log' ? 'text/plain' : 'application/json',
    content: normalized === 'log' ? formatConsoleEventsLog(events) : formatConsoleEventsJson(events),
  }
}

export const exportConsoleEvents = buildConsoleExport

/* -------------------------------------------------------------------------- */
/* Wave 8 · Quick Multi-Device Comparison Presets                             */
/* -------------------------------------------------------------------------- */

export type DevicePresetId = 'compact-phone' | 'large-phone' | 'tablet' | 'android'

export type DevicePresetSpec = {
  id: DevicePresetId
  label: string
  deviceId: string
  description: string
}

export const DEVICE_PRESETS: readonly Readonly<DevicePresetSpec>[] = Object.freeze([
  Object.freeze({ id: 'compact-phone', label: 'Compact Phone', deviceId: 'iphone-se-3', description: '375×667pt 4.7″ iPhone' }),
  Object.freeze({ id: 'large-phone', label: 'Large Phone', deviceId: 'iphone-15-pro-max', description: '430×932pt 6.7″ iPhone' }),
  Object.freeze({ id: 'tablet', label: 'Tablet', deviceId: 'ipad-air-11', description: '820×1180pt iPad Air' }),
  Object.freeze({ id: 'android', label: 'Android', deviceId: 'pixel-7', description: '412×914dp Pixel 7' }),
])

export const DEVICE_PRESET_MAP: Readonly<Record<DevicePresetId, Readonly<DevicePresetSpec>>> = Object.freeze(
  Object.fromEntries(DEVICE_PRESETS.map(preset => [preset.id, preset])) as Record<DevicePresetId, Readonly<DevicePresetSpec>>,
)

export const QUICK_DEVICE_PRESETS = DEVICE_PRESETS
export const FORM_FACTOR_PRESETS = DEVICE_PRESETS

export function normalizeDevicePresetId(value: unknown): DevicePresetId | null {
  const raw = String(value ?? '').trim().toLowerCase()
  if (Object.hasOwn(DEVICE_PRESET_MAP, raw)) return raw as DevicePresetId
  if (raw === 'compact' || raw === 'small' || raw === 'phone') return 'compact-phone'
  if (raw === 'large' || raw === 'max' || raw === 'large-phone') return 'large-phone'
  if (raw === 'ipad' || raw === 'tablet') return 'tablet'
  if (raw === 'pixel' || raw === 'android') return 'android'
  const byDevice = DEVICE_PRESETS.find(preset => preset.deviceId === raw)
  return byDevice ? byDevice.id : null
}

export function devicePresetForDevice(device: string | Pick<Device, 'id'> | null | undefined): Readonly<DevicePresetSpec> | undefined {
  const id = typeof device === 'string' ? device : device?.id
  if (!id) return undefined
  return DEVICE_PRESETS.find(preset => preset.deviceId === id)
}

export const presetForDevice = devicePresetForDevice

export function deviceForPreset(presetOrDevice: unknown): Device | undefined {
  const raw = String(presetOrDevice ?? '').trim()
  const presetId = normalizeDevicePresetId(raw)
  const deviceId = presetId ? DEVICE_PRESET_MAP[presetId].deviceId : raw
  return byId.get(deviceId) as Device | undefined
}

export function resolveDevicePreset(presetOrDevice: unknown): { preset: Readonly<DevicePresetSpec>, device: Device } | null {
  const raw = String(presetOrDevice ?? '').trim()
  const presetId = normalizeDevicePresetId(raw)
  const preset = presetId ? DEVICE_PRESET_MAP[presetId] : devicePresetForDevice(raw)
  const device = deviceForPreset(raw)
  if (!preset || !device) return null
  return { preset, device }
}

export type DevicePresetDelta = {
  from: { id: string, name: string, os: string, width: number, height: number, px: number, py: number, safe: { top: number, right: number, bottom: number, left: number } }
  to: { id: string, name: string, os: string, width: number, height: number, px: number, py: number, safe: { top: number, right: number, bottom: number, left: number } }
  viewport: { width: number, height: number, px: number, py: number, widthDelta: number, heightDelta: number, pxDelta: number, pyDelta: number }
  safeArea: { top: number, right: number, bottom: number, left: number, topDelta: number, rightDelta: number, bottomDelta: number, leftDelta: number }
  viewportDelta: { width: number, height: number, px: number, py: number }
  safeAreaDelta: { top: number, right: number, bottom: number, left: number }
  unit: 'pt' | 'dp'
  summary: string
}

function signedDelta(value: number): string {
  const rounded = Math.round(value * 10) / 10
  return (rounded > 0 ? '+' : '') + rounded
}

export function computeDevicePresetDelta(
  fromDevice: Pick<Device, 'id' | 'name' | 'os'>,
  fromDisplay: Pick<Display, 'width' | 'height' | 'px' | 'py' | 'top' | 'right' | 'bottom' | 'left'>,
  toDevice: Pick<Device, 'id' | 'name' | 'os'>,
  toDisplay: Pick<Display, 'width' | 'height' | 'px' | 'py' | 'top' | 'right' | 'bottom' | 'left'>,
): DevicePresetDelta {
  const viewport = {
    width: toDisplay.width - fromDisplay.width,
    height: toDisplay.height - fromDisplay.height,
    px: toDisplay.px - fromDisplay.px,
    py: toDisplay.py - fromDisplay.py,
  }
  const safeArea = {
    top: toDisplay.top - fromDisplay.top,
    right: toDisplay.right - fromDisplay.right,
    bottom: toDisplay.bottom - fromDisplay.bottom,
    left: toDisplay.left - fromDisplay.left,
  }
  const unit: 'pt' | 'dp' = toDevice.os === 'ios' ? 'pt' : 'dp'
  const safeParts = [
    ['top', safeArea.top], ['right', safeArea.right], ['bottom', safeArea.bottom], ['left', safeArea.left],
  ].filter(([, value]) => Math.abs(Number(value)) > 0.001)
  const summary = `${fromDevice.name} → ${toDevice.name} · viewport ${signedDelta(viewport.width)}×${signedDelta(viewport.height)}${unit}`
    + (safeParts.length ? ` · safe area ${safeParts.map(([side, value]) => `${side} ${signedDelta(Number(value))}${unit}`).join(', ')}` : ' · safe area unchanged')
  return {
    from: {
      id: fromDevice.id, name: fromDevice.name, os: fromDevice.os,
      width: fromDisplay.width, height: fromDisplay.height, px: fromDisplay.px, py: fromDisplay.py,
      safe: { top: fromDisplay.top, right: fromDisplay.right, bottom: fromDisplay.bottom, left: fromDisplay.left },
    },
    to: {
      id: toDevice.id, name: toDevice.name, os: toDevice.os,
      width: toDisplay.width, height: toDisplay.height, px: toDisplay.px, py: toDisplay.py,
      safe: { top: toDisplay.top, right: toDisplay.right, bottom: toDisplay.bottom, left: toDisplay.left },
    },
    viewport: {
      ...viewport,
      widthDelta: viewport.width,
      heightDelta: viewport.height,
      pxDelta: viewport.px,
      pyDelta: viewport.py,
    },
    safeArea: {
      ...safeArea,
      topDelta: safeArea.top,
      rightDelta: safeArea.right,
      bottomDelta: safeArea.bottom,
      leftDelta: safeArea.left,
    },
    viewportDelta: { ...viewport },
    safeAreaDelta: { ...safeArea },
    unit,
    summary,
  }
}

export const devicePresetDelta = computeDevicePresetDelta
export const presetSwitchDelta = computeDevicePresetDelta
export const compareDevicePresets = computeDevicePresetDelta

export function formatDevicePresetDelta(delta: DevicePresetDelta): string {
  return delta.summary
}

export const formatPresetDelta = formatDevicePresetDelta

export function presetDisplay(device: Pick<Device, 'id' | 'inner'>): Display {
  return metrics(device, false, false) as Display
}

/* -------------------------------------------------------------------------- */
/* Wave 8 · Persistent Workspace Preferences                                  */
/* -------------------------------------------------------------------------- */

export const WORKSPACE_PREFERENCES_KEY = 'web-sim.workspace.v1'
export const WORKSPACE_PREFS_KEY = WORKSPACE_PREFERENCES_KEY

export type WorkspacePreferences = {
  theme: AppearanceMode
  appearance: AppearanceMode
  device: string
  devicePreset: string
  inspectorOpen: boolean
  inspectorTab: 'console' | 'network' | 'layout' | 'performance'
  safeAreaOverlay: boolean
  visionFilter: VisionFilterMode
}

export type WorkspaceStorage = Pick<Storage, 'getItem' | 'setItem'> & { removeItem?: (key: string) => void }

export const DEFAULT_WORKSPACE_PREFERENCES: Readonly<WorkspacePreferences> = Object.freeze({
  theme: 'system',
  appearance: 'system',
  device: '',
  devicePreset: '',
  inspectorOpen: false,
  inspectorTab: 'console',
  safeAreaOverlay: false,
  visionFilter: 'none',
})

export function workspaceStorage(): WorkspaceStorage | null {
  try {
    if (typeof localStorage !== 'undefined' && localStorage) return localStorage
  } catch {}
  return null
}

export function normalizeWorkspacePreferences(input: unknown): WorkspacePreferences {
  const source = input && typeof input === 'object' ? input as Record<string, unknown> : {}
  const rawAppearance = source.appearance ?? source.theme
  const appearance: AppearanceMode = rawAppearance === 'light' || rawAppearance === 'dark' || rawAppearance === 'system'
    ? rawAppearance
    : DEFAULT_WORKSPACE_PREFERENCES.appearance
  const rawTab = String(source.inspectorTab ?? '').toLowerCase()
  const inspectorTab = rawTab === 'console' || rawTab === 'network' || rawTab === 'layout' || rawTab === 'performance'
    ? rawTab
    : DEFAULT_WORKSPACE_PREFERENCES.inspectorTab
  const rawDevice = typeof source.device === 'string' ? source.device.trim() : ''
  const validDevice = rawDevice && byId.has(rawDevice) ? rawDevice : ''
  const rawPreset = String(source.devicePreset ?? '').trim()
  const presetId = normalizeDevicePresetId(rawPreset) || (validDevice ? devicePresetForDevice(validDevice)?.id ?? null : null)
  const device = validDevice || (presetId ? DEVICE_PRESET_MAP[presetId].deviceId : '')
  return {
    theme: appearance,
    appearance,
    device,
    devicePreset: presetId || '',
    inspectorOpen: source.inspectorOpen === true,
    inspectorTab,
    safeAreaOverlay: source.safeAreaOverlay === true,
    visionFilter: normalizeVisionFilter(source.visionFilter),
  }
}

export function loadWorkspacePreferences(storage?: WorkspaceStorage | null): WorkspacePreferences {
  const store = storage === undefined ? workspaceStorage() : storage
  if (!store) return normalizeWorkspacePreferences({})
  try {
    const raw = store.getItem(WORKSPACE_PREFERENCES_KEY)
    if (!raw) return normalizeWorkspacePreferences({})
    return normalizeWorkspacePreferences(JSON.parse(raw))
  } catch {
    return normalizeWorkspacePreferences({})
  }
}

export const readWorkspacePreferences = loadWorkspacePreferences

export function hasWorkspacePreferences(storage?: WorkspaceStorage | null): boolean {
  const store = storage === undefined ? workspaceStorage() : storage
  if (!store) return false
  try {
    const raw = store.getItem(WORKSPACE_PREFERENCES_KEY)
    if (!raw) return false
    const parsed = JSON.parse(raw)
    return !!parsed && typeof parsed === 'object'
  } catch {
    return false
  }
}

export function saveWorkspacePreferences(
  patch: Partial<WorkspacePreferences> = {},
  storage?: WorkspaceStorage | null,
): WorkspacePreferences {
  const store = storage === undefined ? workspaceStorage() : storage
  const current = store ? loadWorkspacePreferences(store) : normalizeWorkspacePreferences({})
  const merged = normalizeWorkspacePreferences({ ...current, ...patch })
  // Keep device/preset aligned when only one of them was supplied in the patch.
  if (patch.device && !patch.devicePreset) {
    merged.devicePreset = devicePresetForDevice(merged.device)?.id ?? ''
  }
  if (patch.devicePreset && !patch.device) {
    const preset = normalizeDevicePresetId(merged.devicePreset)
    if (preset) merged.device = DEVICE_PRESET_MAP[preset].deviceId
  }
  if (!merged.device && merged.devicePreset) {
    const preset = normalizeDevicePresetId(merged.devicePreset)
    if (preset) merged.device = DEVICE_PRESET_MAP[preset].deviceId
  }
  if (store) {
    try { store.setItem(WORKSPACE_PREFERENCES_KEY, JSON.stringify(merged)) } catch {}
  }
  return merged
}

export const updateWorkspacePreferences = saveWorkspacePreferences

export function clearWorkspacePreferences(storage?: WorkspaceStorage | null): void {
  const store = storage === undefined ? workspaceStorage() : storage
  if (!store) return
  try {
    if (typeof store.removeItem === 'function') store.removeItem(WORKSPACE_PREFERENCES_KEY)
    else store.setItem(WORKSPACE_PREFERENCES_KEY, '')
  } catch {}
}

/* -------------------------------------------------------------------------- */
/* Download helper shared by Wave 8 export buttons                            */
/* -------------------------------------------------------------------------- */

export function saveTextFile(filename: string, content: string, mimeType = 'text/plain'): boolean {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return false
  try {
    const blob = new Blob([content], { type: mimeType })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    a.click?.()
    setTimeout(() => URL.revokeObjectURL?.(url), 60000)
    return true
  } catch {
    return false
  }
}

export const downloadTextFile = saveTextFile
