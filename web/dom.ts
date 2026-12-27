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
import makeSiteStudioCore from '../runtime/wasm/site-studio-core.mjs'
import makeSimUiCore from '../runtime/wasm/sim-ui-core.mjs'

const studioCore = makeSiteStudioCore({})
const simUiCore = makeSimUiCore({})

function jsonInput(value: unknown): string {
  if (value === undefined) return 'null'
  try {
    const text = JSON.stringify(value)
    return text === undefined ? 'null' : text
  } catch {
    return 'null'
  }
}

function parseCoreJson<T>(text: string): T {
  return JSON.parse(text) as T
}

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

export const VISION_FILTER_MODES: readonly Readonly<VisionFilterSpec>[] = Object.freeze(
  (parseCoreJson<VisionFilterSpec[]>(studioCore.vision_filter_modes())).map(spec => Object.freeze(spec)),
)

export const VISION_FILTERS: Readonly<Record<VisionFilterMode, Readonly<VisionFilterSpec>>> = Object.freeze(
  Object.fromEntries(VISION_FILTER_MODES.map(spec => [spec.id, spec])) as Record<VisionFilterMode, Readonly<VisionFilterSpec>>,
)

export const DEFAULT_VISION_FILTER: VisionFilterMode = studioCore.default_vision_filter() as VisionFilterMode

export function normalizeVisionFilter(value: unknown): VisionFilterMode {
  return studioCore.normalize_vision_filter(String(value ?? '')) as VisionFilterMode
}

export function visionFilterMatrix(mode: unknown): string | null {
  const matrix = studioCore.vision_filter_matrix(String(mode ?? '')) as string
  return matrix || null
}

export function visionFilterCss(mode: unknown): string {
  return studioCore.vision_filter_css(String(mode ?? ''))
}

export function renderVisionFilterDefs(doc: Document | null = typeof document !== 'undefined' ? document : null): SVGSVGElement | null {
  if (!doc?.createElementNS) return null
  const namespace = 'http://www.w3.org/2000/svg'
  const Parser = doc.defaultView?.DOMParser ?? (typeof DOMParser === 'function' ? DOMParser : null)
  if (Parser) {
    try {
      const parsed = new Parser().parseFromString(studioCore.render_vision_filter_defs(), 'image/svg+xml')
      const root = parsed.documentElement as unknown as SVGSVGElement | null
      if (root && String(root.tagName || '').toLowerCase() === 'svg') return root
    } catch {}
  }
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
/* Accessibility · WCAG Contrast & Audit (sim-ui-core Wasm)                   */
/* -------------------------------------------------------------------------- */

export type RgbTuple = readonly [number, number, number]
export type ContrastLevel = 'AAA' | 'AA' | 'AA-large' | 'fail'
export type ContrastCheckResult = { ratio: number, aa: boolean, aaa: boolean, level: ContrastLevel }
export type ContrastHexResult = ContrastCheckResult & { valid: boolean }
export type ContrastResult = ContrastHexResult
export type AuditIssue = { type: string, [key: string]: unknown }
export type AuditSummary = {
  missingLabels: number
  undersized: number
  overlaps: number
  offscreen: number
  clipped: number
  zeroSize: number
  duplicates: number
  duplicateLabels: number
  lowContrast: number
  contrastIssues: number
  total: number
}
export type AccessibilityAuditResult = {
  ok: boolean
  passed: boolean
  issues: AuditIssue[]
  summary: AuditSummary
  platform: string
  unit: string
  minTouchTarget: { unit: string, value: number, pixels: number }
  viewport: { width: number, height: number, scale: number }
  controlCount: number
}
export type AuditResult = AccessibilityAuditResult
export type AuditControlInput = {
  label?: string
  role?: string
  x?: number
  y?: number
  width?: number
  height?: number
  disabled?: boolean
  foreground?: RgbTuple | string
  background?: RgbTuple | string
  fg?: RgbTuple | string
  bg?: RgbTuple | string
  [key: string]: unknown
}

export function relativeLuminance(r: number, g: number, b: number): number {
  return Number(simUiCore.relative_luminance(r, g, b))
}

export function relativeLuminanceU8(r: number, g: number, b: number): number {
  return Number(simUiCore.relative_luminance_u8(r, g, b))
}

export const luminance = relativeLuminance
export const wcagLuminance = relativeLuminance
export const wcagRelativeLuminance = relativeLuminance

export function relativeLuminanceNorm(r: number, g: number, b: number): number {
  return Number(simUiCore.relative_luminance_norm(r, g, b))
}

export function contrastRatio(r1: number, g1: number, b1: number, r2: number, g2: number, b2: number): number {
  return Number(simUiCore.contrast_ratio(r1, g1, b1, r2, g2, b2))
}

export function contrastRatioU8(r1: number, g1: number, b1: number, r2: number, g2: number, b2: number): number {
  return Number(simUiCore.contrast_ratio_u8(r1, g1, b1, r2, g2, b2))
}

export function contrastRatioNorm(r1: number, g1: number, b1: number, r2: number, g2: number, b2: number): number {
  return Number(simUiCore.contrast_ratio_norm(r1, g1, b1, r2, g2, b2))
}

export const contrast = contrastRatio
export const wcagContrast = contrastRatio
export const wcagContrastRatio = contrastRatio

export function contrastLevel(ratio: number): ContrastLevel {
  return simUiCore.contrast_level(ratio) as ContrastLevel
}

export const wcagLevel = contrastLevel

export function contrastAA(ratio: number): boolean {
  return !!simUiCore.contrast_aa(ratio)
}

export function contrastAAA(ratio: number): boolean {
  return !!simUiCore.contrast_aaa(ratio)
}

export const contrastAa = contrastAA
export const contrastAaa = contrastAAA
export const passesAA = contrastAA
export const passesAAA = contrastAAA

function resolveRgb(color: RgbTuple | string | null | undefined): RgbTuple | null {
  if (typeof color === 'string') return hexToRgb(color)
  if (!Array.isArray(color) || color.length < 3) return null
  const r = Number(color[0]), g = Number(color[1]), b = Number(color[2])
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return null
  return [r, g, b]
}

export function contrastCheck(r1: number, g1: number, b1: number, r2: number, g2: number, b2: number): ContrastCheckResult
export function contrastCheck(fg: RgbTuple | string, bg: RgbTuple | string): ContrastCheckResult
export function contrastCheck(
  r1OrFg: number | RgbTuple | string,
  g1OrBg: number | RgbTuple | string,
  b1?: number,
  r2?: number,
  g2?: number,
  b2?: number,
): ContrastCheckResult {
  if (typeof r1OrFg === 'number') {
    return parseCoreJson<ContrastCheckResult>(simUiCore.contrast_check(
      r1OrFg, Number(g1OrBg ?? 0), Number(b1 ?? 0), Number(r2 ?? 0), Number(g2 ?? 0), Number(b2 ?? 0),
    ))
  }
  const fg = resolveRgb(r1OrFg)
  const bg = resolveRgb(g1OrBg as RgbTuple | string)
  if (!fg || !bg) return { ratio: 0, aa: false, aaa: false, level: 'fail' }
  return parseCoreJson<ContrastCheckResult>(simUiCore.contrast_check(fg[0], fg[1], fg[2], bg[0], bg[1], bg[2]))
}

export const checkContrast = contrastCheck
export const wcagCheck = contrastCheck

export function contrastHex(fg: string, bg: string): ContrastHexResult {
  return parseCoreJson<ContrastHexResult>(simUiCore.contrast_hex(String(fg ?? ''), String(bg ?? '')))
}

export const checkContrastHex = contrastHex
export const contrastCheckHex = contrastHex

export function hexToRgb(hex: string): [number, number, number] | null {
  const rgb = parseCoreJson<number[] | null>(simUiCore.hex_to_rgb(String(hex ?? '')))
  if (!rgb || rgb.length < 3) return null
  return [Number(rgb[0]), Number(rgb[1]), Number(rgb[2])]
}

export function auditControls(
  controls: readonly AuditControlInput[] | Record<string, unknown>,
  width = 0,
  height = 0,
  scale = 1,
  android = false,
): AccessibilityAuditResult {
  if (Array.isArray(controls)) {
    return parseCoreJson<AccessibilityAuditResult>(
      simUiCore.audit_controls(jsonInput(controls), width, height, scale, android),
    )
  }
  return auditScene(controls as Record<string, unknown>)
}

export function auditScene(scene: Record<string, unknown> | readonly AuditControlInput[]): AccessibilityAuditResult {
  const input = Array.isArray(scene) ? { controls: scene } : scene
  return parseCoreJson<AccessibilityAuditResult>(simUiCore.audit_scene(jsonInput(input)))
}

export const auditTree = auditScene
export const audit = auditScene
export const accessibilityAudit = auditScene
export const auditAccessibility = auditScene

export function auditJson(scene: Record<string, unknown> | readonly AuditControlInput[]): string {
  const input = Array.isArray(scene) ? { controls: scene } : scene
  return simUiCore.audit_scene(jsonInput(input))
}

export const formatAuditJson = auditJson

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
  return Number(studioCore.hit_test_control(jsonInput(controls), x, y))
}

export const pickControlAt = hitTestControl

export function devicePointFromClient(
  clientX: number,
  clientY: number,
  rect: { left: number, top: number, width: number, height: number } | null | undefined,
  display: Pick<Display, 'px' | 'py' | 'width' | 'height'> | null | undefined,
): Point | null {
  const point = parseCoreJson<Point | null>(
    studioCore.device_point_from_client(clientX, clientY, jsonInput(rect ?? null), jsonInput(display ?? null)),
  )
  return point && Number.isFinite(point.x) && Number.isFinite(point.y) ? point : null
}

export const controlPointFromClient = devicePointFromClient

export function controlAtClientPoint(
  controls: readonly InspectableControl[],
  clientX: number,
  clientY: number,
  rect: { left: number, top: number, width: number, height: number } | null | undefined,
  display: Pick<Display, 'px' | 'py' | 'width' | 'height'> | null | undefined,
): number {
  return Number(studioCore.control_at_client_point(
    jsonInput(controls), clientX, clientY, jsonInput(rect ?? null), jsonInput(display ?? null),
  ))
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

function restoreFiltered<T>(source: readonly T[], filtered: readonly unknown[]): T[] {
  const remaining = source.map(value => ({ value, key: jsonInput(value), used: false }))
  const out = source.slice(0, 0)
  for (const item of filtered) {
    const key = jsonInput(item)
    let restored: T | undefined
    for (const entry of remaining) {
      if (!entry.used && entry.key === key) {
        entry.used = true
        restored = entry.value
        break
      }
    }
    out.push(restored !== undefined ? restored : item as T)
  }
  return out
}

export function networkRequestHeaders(entry: NetworkEntryLike): Record<string, string> {
  return parseCoreJson<Record<string, string>>(studioCore.network_request_headers(jsonInput(entry)))
}

export function networkResponseHeaders(entry: NetworkEntryLike): Record<string, string> {
  return parseCoreJson<Record<string, string>>(studioCore.network_response_headers(jsonInput(entry)))
}

export function networkStatusText(entry: NetworkEntryLike): string {
  return studioCore.network_status_text(jsonInput(entry))
}

export function formatCurlCommand(entry: NetworkEntryLike): string {
  return studioCore.format_curl_command(jsonInput(entry))
}

export const buildCurlCommand = formatCurlCommand
export const curlForNetworkEntry = formatCurlCommand
export const networkEntryCurl = formatCurlCommand

export function formatNetworkResponsePreview(entry: NetworkEntryLike): string {
  return studioCore.format_network_response_preview(jsonInput(entry))
}

export const formatResponsePreview = formatNetworkResponsePreview

export function networkResponseDetails(entry: NetworkEntryLike): NetworkResponseDetails {
  return parseCoreJson<NetworkResponseDetails>(studioCore.network_response_details(jsonInput(entry)))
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
  const filterArg = typeof filters === 'string' ? filters : jsonInput(opts)
  const filtered = parseCoreJson<unknown[]>(
    studioCore.filter_network_entries(jsonInput(entries), filterArg, status ?? ''),
  )
  return restoreFiltered(entries, filtered)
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
  return studioCore.console_event_category(jsonInput(event)) as ConsoleEventCategory
}

export function consoleEventSeverity(event: ConsoleEventLike): ConsoleEventSeverity {
  return studioCore.console_event_severity(jsonInput(event)) as ConsoleEventSeverity
}

export function filterConsoleEvents<T extends ConsoleEventLike>(
  events: readonly T[],
  filters: { query?: string, category?: string, chip?: string } = {},
): T[] {
  const filtered = parseCoreJson<unknown[]>(
    studioCore.filter_console_events(jsonInput(events), jsonInput(filters ?? {})),
  )
  return restoreFiltered(events, filtered)
}

export function formatConsoleEventLogLine(event: ConsoleEventLike): string {
  return studioCore.format_console_event_log_line(jsonInput(event))
}

export function formatConsoleEventsLog(events: readonly ConsoleEventLike[]): string {
  return studioCore.format_console_events_log(jsonInput(events))
}

export function formatConsoleEventsJson(events: readonly ConsoleEventLike[]): string {
  return studioCore.format_console_events_json(jsonInput(events))
}

export const consoleEventsToJson = formatConsoleEventsJson
export const consoleEventsToLog = formatConsoleEventsLog

export function buildConsoleExport(events: readonly ConsoleEventLike[], format: 'json' | 'log' | string) {
  return parseCoreJson<{ format: string, filename: string, mimeType: string, content: string }>(
    studioCore.build_console_export(jsonInput(events), String(format ?? ''), Date.now()),
  )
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

export const DEVICE_PRESETS: readonly Readonly<DevicePresetSpec>[] = Object.freeze(
  parseCoreJson<DevicePresetSpec[]>(studioCore.device_presets()).map(preset => Object.freeze(preset)),
)

export const DEVICE_PRESET_MAP: Readonly<Record<DevicePresetId, Readonly<DevicePresetSpec>>> = Object.freeze(
  Object.fromEntries(DEVICE_PRESETS.map(preset => [preset.id, preset])) as Record<DevicePresetId, Readonly<DevicePresetSpec>>,
)

export const QUICK_DEVICE_PRESETS = DEVICE_PRESETS
export const FORM_FACTOR_PRESETS = DEVICE_PRESETS

export function normalizeDevicePresetId(value: unknown): DevicePresetId | null {
  const id = studioCore.normalize_device_preset_id(String(value ?? '')) as string
  return id ? id as DevicePresetId : null
}

export function devicePresetForDevice(device: string | Pick<Device, 'id'> | null | undefined): Readonly<DevicePresetSpec> | undefined {
  if (device === null || device === undefined) return undefined
  const input = typeof device === 'string' ? device : jsonInput(device)
  const preset = parseCoreJson<Readonly<DevicePresetSpec> | null>(studioCore.device_preset_for_device(input))
  return preset ?? undefined
}

export const presetForDevice = devicePresetForDevice

export function deviceForPreset(presetOrDevice: unknown): Device | undefined {
  const raw = String(presetOrDevice ?? '').trim()
  const id = studioCore.device_for_preset(raw) as string
  return id ? byId.get(id) as Device | undefined : undefined
}

export function resolveDevicePreset(presetOrDevice: unknown): { preset: Readonly<DevicePresetSpec>, device: Device } | null {
  const raw = String(presetOrDevice ?? '').trim()
  const resolved = parseCoreJson<{ preset: Readonly<DevicePresetSpec>, device: { id: string } } | null>(
    studioCore.resolve_device_preset(raw),
  )
  if (!resolved) return null
  const device = byId.get(resolved.device.id) as Device | undefined
  if (!device) return null
  const preset = DEVICE_PRESET_MAP[resolved.preset.id as DevicePresetId] ?? resolved.preset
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

export function computeDevicePresetDelta(
  fromDevice: Pick<Device, 'id' | 'name' | 'os'>,
  fromDisplay: Pick<Display, 'width' | 'height' | 'px' | 'py' | 'top' | 'right' | 'bottom' | 'left'>,
  toDevice: Pick<Device, 'id' | 'name' | 'os'>,
  toDisplay: Pick<Display, 'width' | 'height' | 'px' | 'py' | 'top' | 'right' | 'bottom' | 'left'>,
): DevicePresetDelta {
  return parseCoreJson<DevicePresetDelta>(studioCore.compute_device_preset_delta(
    jsonInput(fromDevice), jsonInput(fromDisplay), jsonInput(toDevice), jsonInput(toDisplay),
  ))
}

export const devicePresetDelta = computeDevicePresetDelta
export const presetSwitchDelta = computeDevicePresetDelta
export const compareDevicePresets = computeDevicePresetDelta

export function formatDevicePresetDelta(delta: DevicePresetDelta): string {
  return studioCore.format_device_preset_delta(jsonInput(delta))
}

export const formatPresetDelta = formatDevicePresetDelta

export function presetDisplay(device: Pick<Device, 'id' | 'inner'>): Display {
  const input = typeof device === 'string' ? device : jsonInput(device)
  const display = parseCoreJson<Display | null>(studioCore.preset_display(input))
  return display ?? metrics(device, false, false) as Display
}

/* -------------------------------------------------------------------------- */
/* Wave 8 · Persistent Workspace Preferences                                  */
/* -------------------------------------------------------------------------- */

export const WORKSPACE_PREFERENCES_KEY = studioCore.workspace_preferences_key() as string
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

export const DEFAULT_WORKSPACE_PREFERENCES: Readonly<WorkspacePreferences> = Object.freeze(
  parseCoreJson<WorkspacePreferences>(studioCore.default_workspace_preferences()),
)

export function workspaceStorage(): WorkspaceStorage | null {
  try {
    if (typeof localStorage !== 'undefined' && localStorage) return localStorage
  } catch {}
  return null
}

export function normalizeWorkspacePreferences(input: unknown): WorkspacePreferences {
  return parseCoreJson<WorkspacePreferences>(studioCore.normalize_workspace_preferences(jsonInput(input)))
}

export function loadWorkspacePreferences(storage?: WorkspaceStorage | null): WorkspacePreferences {
  const store = storage === undefined ? workspaceStorage() : storage
  if (!store) return normalizeWorkspacePreferences({})
  try {
    const raw = store.getItem(WORKSPACE_PREFERENCES_KEY)
    if (!raw) return normalizeWorkspacePreferences({})
    return parseCoreJson<WorkspacePreferences>(studioCore.load_workspace_preferences(String(raw)))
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
    return !!studioCore.has_workspace_preferences(String(raw))
  } catch {
    return false
  }
}

export function saveWorkspacePreferences(
  patch: Partial<WorkspacePreferences> = {},
  storage?: WorkspaceStorage | null,
): WorkspacePreferences {
  const store = storage === undefined ? workspaceStorage() : storage
  let currentRaw = ''
  if (store) {
    try {
      const raw = store.getItem(WORKSPACE_PREFERENCES_KEY)
      if (raw) currentRaw = String(raw)
    } catch {}
  }
  const merged = parseCoreJson<WorkspacePreferences>(
    studioCore.save_workspace_preferences(currentRaw, jsonInput(patch ?? {})),
  )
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
