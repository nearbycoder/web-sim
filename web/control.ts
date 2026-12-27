import { observations } from '../runtime/agent.mjs'
import { agent as oil } from '../agent/rules.mjs'
import makeWebServicesCore from '../runtime/wasm/web-services-core.mjs'
import { delay, FrameMeter, micros } from './performance'
import { getRecordingStatus, renderFramedScreenshot, startRecording, stopRecordingAsync } from './capture'
import type { SamplePhotoId } from './file-picker'
import type { AccessibilityAction, Device, Display, Session, App, Quality } from './types'
import type { Phone } from './system'
import type { SystemPage } from './launcher'
import type { Gestures } from './gestures'
import type { Decision, Hardware, MotionPresetId, MotionState, Payload, Permission } from './services'

function decodeBase64Bytes(b64:string):Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export type Selection = { app?:string, device?:string, fold?:'open'|'closed', orientation?:'landscape'|'portrait' }
type MockRule = {
  id:string, url:string, match:'substring'|'regex', status:number,
  headers:Record<string,unknown>, body:string, delayMs:number, createdAt?:number,
}
type Args = Selection & {
  launch?:boolean,
  units: 'normalized'|'points'|'px', x:number, y:number, toX:number, toY:number, duration:number,
  cx?:number, cy?:number, scale?:number, rotation?:number,
  preset?:MotionPresetId, ax?:number, ay?:number, az?:number, gx?:number, gy?:number, gz?:number,
  roll?:number, pitch?:number, yaw?:number,
  kind?:'all'|'events'|'network',
  sample?:SamplePhotoId, file?:string, fileName?:string, mimeType?:string, dataBase64?:string,
  maxWidth?:number, framed?:boolean, finger?:1|2, code:string, value:string, angle:number, text?:string, label?:string, delay:number,
  timeout:number, width?:number, height?:number, runtime?:string,
  action:'down'|'move'|'up'|'cancel'|'get'|'set'|'start'|'stop'|'status'|'add'|'register'|'list'|'clear'|'replace'|AccessibilityAction,hold:number,screen:SystemPage|'unlock',settings:Partial<Hardware>,mode:Quality,
  decision?:Decision|'request',permission:Permission,payload:Payload,id?:string,after:number,limit:number,
  enrolled?:boolean,match?:boolean,fail?:boolean,cancel?:boolean,url?:string,detailed?:boolean,
  tree?:boolean, bounds?:boolean, count?:number, absent?:string,
  route?:string, gpx?:string, speed?:number, stop?:boolean, regex?:boolean,
  status?:number, headers?:Record<string,unknown>, body?:string, delayMs?:number,
  stopOnError?:boolean, steps?:unknown[], rules?:MockRule[], compare?:string, diffOut?:string,
}
type Bridge = {
  get: () => {app:string,device:Device,display:Display,state:string,runtime:string,angle:number,session?:Session,
    meter:FrameMeter,screen:string, error?:string}
  key:(code:string,up?:boolean)=>void
  select: (next:Selection) => void
  fold: (degrees:number) => void
  restart: () => void
  connected: (id:string)=>void
  shake?: (source?:'ui'|'shortcut'|'agent') => void
  biometrics?: (args:{ enrolled?:boolean, match?:boolean, fail?:boolean, cancel?:boolean }) => unknown
  openURL?: (url:string) => unknown
  clipboard?: (action:'get'|'set', text?:string) => unknown
  clearData?: (appId?:string) => unknown
  motion?: (args:Partial<MotionState>) => unknown
  logs?: (args:{ kind?:'all'|'events'|'network', limit?:number, after?:number }) => unknown
  pickerRespond?: (args:{ sample?:SamplePhotoId, file?:string, fileName?:string, mimeType?:string, dataBase64?:string, cancel?:boolean }) => unknown
  record?: (action:'start'|'stop'|'status') => unknown
  phone:Phone
  gestures:Gestures
  apps:()=>App[]
  install:(id:string)=>Promise<void>
}

const draw = (dst:HTMLCanvasElement, src:HTMLCanvasElement) =>
  dst.getContext('2d')!.drawImage(src,0,0,dst.width,dst.height)

type Snapshot = ReturnType<Bridge['get']>
type Bounds = { x:number, y:number, width:number, height:number }
type InspectControl = Bounds & { label:string, disabled?:boolean, role?:string, actions?:string[] }
type InspectionLike = { text:string[], controls:InspectControl[], description?:string }
type BoundsIssue = {
  type:'zero-size'|'offscreen'|'clipped', index:number, label:string, role?:string,
  bounds:Bounds, reason?:string, parentIndex?:number,
}
type TreeNode = { control:InspectControl, index:number, children:TreeNode[] }
type RoutePoint = { latitude:number, longitude:number }
type RoutePlayback = {
  info:ResolvedRoute, startedAt:number, timer:ReturnType<typeof setInterval>,
  last:SimulatedRouteSample, elapsedMs:number,
}
type SimulatedRouteSample = RoutePoint & { speed:number, bearing:number }
type ResolvedRoute = {
  route:string, source:'preset'|'gpx', points:RoutePoint[], loop:boolean,
  baseSpeed:number, speed:number, speedMps:number, totalMeters:number,
  durationMs:number, segments:number[],
}
type AssertCheck = { type:string, expected:unknown, actual?:unknown, passed:boolean }

const webCore=makeWebServicesCore({})
const roundValue = (value:number, places=2) => webCore.round_places(value, places)
const screenSize = (snapshot:Snapshot) => {
  const display = snapshot.display as unknown as { px?:number, py?:number, width?:number, height?:number, scale?:number }
  const hasPx = display?.px !== undefined && display?.px !== null
  const hasPy = display?.py !== undefined && display?.py !== null
  const hasScale = display?.scale !== undefined && display?.scale !== null
  return {
    width: webCore.screen_dimension(Number(display?.px ?? 0), Number(display?.width ?? 0), hasPx),
    height: webCore.screen_dimension(Number(display?.py ?? 0), Number(display?.height ?? 0), hasPy),
    scale: webCore.screen_scale(Number(display?.scale ?? 1), hasScale),
  }
}
const boundsOf = (control:InspectControl):Bounds => ({
  x:roundValue(control.x), y:roundValue(control.y),
  width:roundValue(control.width), height:roundValue(control.height),
})
function normalizeInspection(raw:unknown):InspectionLike {
  if (!raw || typeof raw !== 'object') return { text:[], controls:[] }
  const record = raw as { text?:unknown, controls?:unknown, description?:unknown }
  const text = Array.isArray(record.text) ? record.text.map(value => String(value)) : []
  const controls:InspectControl[] = []
  if (Array.isArray(record.controls)) {
    for (const item of record.controls) {
      if (!item || typeof item !== 'object') continue
      const value = item as Partial<InspectControl>
      controls.push({
        label: value.label === undefined ? '' : String(value.label),
        x: Number(value.x) || 0,
        y: Number(value.y) || 0,
        width: Number(value.width) || 0,
        height: Number(value.height) || 0,
        ...(value.disabled ? { disabled:true } : {}),
        ...(value.role !== undefined ? { role:String(value.role) } : {}),
        ...(Array.isArray(value.actions) ? { actions:value.actions.map(action => String(action)) } : {}),
      })
    }
  }
  return {
    text, controls,
    ...(typeof record.description === 'string' ? { description:record.description } : {}),
  }
}
const readInspection = (snapshot:Snapshot) => normalizeInspection(snapshot.session?.inspect?.())
const textContains = (value:string, needle:string) => webCore.text_contains(value, needle)
const matchesControlLabel = (control:InspectControl, wanted:string) =>
  webCore.control_label_matches(String(control.label ?? ''), wanted)
const inspectionHasText = (tree:InspectionLike, needle:string) => {
  if (!needle) return false
  if (tree.text.some(value => textContains(value, needle))) return true
  if (tree.controls.some(control => textContains(control.label, needle))) return true
  return typeof tree.description === 'string' && textContains(tree.description, needle)
}
function buildControlTree(controls:InspectControl[]):TreeNode[] {
  const nodes:TreeNode[] = controls.map((control,index) => ({ control, index, children:[] }))
  const area = (node:TreeNode) => Math.abs(node.control.width * node.control.height)
  const ordered = [...nodes].sort((a,b) => area(b) - area(a) || a.index - b.index)
  const contains = (parent:TreeNode, child:TreeNode) => {
    const p = parent.control, c = child.control
    if (p.width <= 0 || p.height <= 0) return false
    if (p.width * p.height <= c.width * c.height) return false
    if (p.x === c.x && p.y === c.y && p.width === c.width && p.height === c.height) return false
    const cx = c.x + c.width / 2, cy = c.y + c.height / 2
    return p.x <= cx && cx <= p.x + p.width && p.y <= cy && cy <= p.y + p.height
  }
  const roots:TreeNode[] = []
  const deepest = (list:TreeNode[], child:TreeNode):TreeNode|undefined => {
    for (const candidate of list) {
      if (contains(candidate, child)) {
        const nested = deepest(candidate.children, child)
        return nested || candidate
      }
    }
    return undefined
  }
  for (const node of ordered) {
    const parent = deepest(roots, node)
    if (parent) parent.children.push(node)
    else roots.push(node)
  }
  const sortNodes = (list:TreeNode[]) => {
    list.sort((a,b) => a.control.y - b.control.y || a.control.x - b.control.x || a.index - b.index)
    for (const node of list) sortNodes(node.children)
  }
  sortNodes(roots)
  return roots
}
function boundsIssues(controls:InspectControl[], width:number, height:number, roots:TreeNode[]):BoundsIssue[] {
  const issues:BoundsIssue[] = []
  controls.forEach((control,index) => {
    const base = {
      index, label:control.label ?? '',
      ...(control.role ? { role:control.role } : {}),
      bounds:boundsOf(control),
    }
    if (control.width <= 0 || control.height <= 0) {
      issues.push({ type:'zero-size', ...base })
    }
    if (width > 0 && height > 0) {
      const right = control.x + control.width, bottom = control.y + control.height
      if (right <= 0 || bottom <= 0 || control.x >= width || control.y >= height) {
        issues.push({ type:'offscreen', ...base, reason:'viewport' })
      } else if (control.x < 0 || control.y < 0 || right > width || bottom > height) {
        issues.push({ type:'clipped', ...base, reason:'viewport' })
      }
    }
  })
  const visit = (nodes:TreeNode[], parent?:TreeNode) => {
    for (const node of nodes) {
      if (parent) {
        const p = parent.control, c = node.control
        if (c.width > 0 && c.height > 0 &&
            (c.x < p.x - 0.01 || c.y < p.y - 0.01 ||
             c.x + c.width > p.x + p.width + 0.01 || c.y + c.height > p.y + p.height + 0.01)) {
          issues.push({
            type:'clipped', index:node.index, label:c.label ?? '',
            ...(c.role ? { role:c.role } : {}),
            bounds:boundsOf(c), reason:'parent', parentIndex:parent.index,
          })
        }
      }
      visit(node.children, node)
    }
  }
  visit(roots)
  return issues
}
function formatTree(roots:TreeNode[], width:number, height:number, diagnostics:BoundsIssue[]):string {
  const lines = [String(webCore.viewport_header(width, height))]
  const flags = new Map<number,string[]>()
  for (const issue of diagnostics) {
    const label = issue.type === 'zero-size' ? 'zero-size' : issue.reason === 'parent' ? 'clipped(parent)' : issue.type
    const list = flags.get(issue.index) ?? []
    if (!list.includes(label)) list.push(label)
    flags.set(issue.index, list)
  }
  const render = (nodes:TreeNode[], depth:number) => {
    for (const node of nodes) {
      const c = node.control
      const nodeFlags = flags.get(node.index)
      lines.push(String(webCore.control_line(
        depth, c.role || '', c.label || '', c.x, c.y, c.width, c.height,
        nodeFlags && nodeFlags.length ? nodeFlags.join(', ') : '')))
      render(node.children, depth + 1)
    }
  }
  if (roots.length === 0) lines.push('  (no accessible controls)')
  else render(roots, 0)
  return lines.join('\n')
}
function describeInspection(tree:InspectionLike, snapshot:Snapshot, options:{ tree:boolean, bounds:boolean }) {
  const { width, height } = screenSize(snapshot)
  const roots = buildControlTree(tree.controls)
  const result:Record<string,unknown> = {}
  let diagnostics:BoundsIssue[] = []
  if (options.bounds) {
    diagnostics = boundsIssues(tree.controls, width, height, roots)
    const counts = { zeroSize:0, offscreen:0, clipped:0 }
    for (const issue of diagnostics) {
      if (issue.type === 'zero-size') counts.zeroSize++
      else if (issue.type === 'offscreen') counts.offscreen++
      else counts.clipped++
    }
    result.diagnostics = diagnostics
    result.boundsSummary = {
      viewport:{ width:roundValue(width), height:roundValue(height) },
      controls:tree.controls.length,
      zeroSize:counts.zeroSize,
      offscreen:counts.offscreen,
      clipped:counts.clipped,
      total:diagnostics.length,
    }
  }
  if (options.tree) result.tree = formatTree(roots, width, height, options.bounds ? diagnostics : [])
  return result
}
function auditScene(tree:InspectionLike, snapshot:Snapshot) {
  const controls = tree.controls
  const { width, height, scale } = screenSize(snapshot)
  const device = snapshot.device as unknown as { os?:string } | undefined
  const os = String(device?.os || snapshot.runtime || '').toLowerCase()
  const android = os.includes('android') || os === 'apk'
  const unit = android ? 'dp' : 'pt'
  const threshold = android ? 48 : 44
  const minPixels = roundValue(threshold * scale)
  const issues:Record<string,unknown>[] = []
  controls.forEach((control,index) => {
    const label = control.label ?? ''
    const base = {
      index, label,
      ...(control.role ? { role:control.role } : {}),
      bounds:boundsOf(control),
    }
    if (!label.trim()) issues.push({ type:'missing-label', ...base })
    if (control.width <= 0 || control.height <= 0) issues.push({ type:'zero-size', ...base })
    if (!control.disabled && (control.width + 0.01 < minPixels || control.height + 0.01 < minPixels)) {
      issues.push({
        type:'undersized', ...base,
        width:roundValue(control.width), height:roundValue(control.height),
        requiredPixels:minPixels, threshold, unit,
      })
    }
    if (width > 0 && height > 0) {
      const right = control.x + control.width, bottom = control.y + control.height
      if (right <= 0 || bottom <= 0 || control.x >= width || control.y >= height) {
        issues.push({ type:'offscreen', ...base, reason:'viewport' })
      } else if (control.x < 0 || control.y < 0 || right > width || bottom > height) {
        issues.push({ type:'offscreen', ...base, reason:'clipped', partial:true })
      }
    }
  })
  for (let i = 0; i < controls.length; i++) {
    const a = controls[i]
    if (a.disabled || a.width <= 0 || a.height <= 0) continue
    for (let j = i + 1; j < controls.length; j++) {
      const b = controls[j]
      if (b.disabled || b.width <= 0 || b.height <= 0) continue
      const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y)
      const x2 = Math.min(a.x + a.width, b.x + b.width), y2 = Math.min(a.y + a.height, b.y + b.height)
      if (x2 > x1 && y2 > y1) {
        const area = (x2 - x1) * (y2 - y1)
        const smaller = Math.min(a.width * a.height, b.width * b.height)
        issues.push({
          type:'overlap', index:i, otherIndex:j,
          labels:[a.label ?? '', b.label ?? ''],
          bounds:[boundsOf(a), boundsOf(b)],
          overlap:{ x:roundValue(x1), y:roundValue(y1), width:roundValue(x2 - x1), height:roundValue(y2 - y1) },
          overlapRatio:smaller > 0 ? roundValue(area / smaller, 4) : 1,
        })
      }
    }
  }
  const summary = { missingLabels:0, undersized:0, overlaps:0, offscreen:0, clipped:0, zeroSize:0, total:issues.length }
  for (const issue of issues) {
    if (issue.type === 'missing-label') summary.missingLabels++
    else if (issue.type === 'undersized') summary.undersized++
    else if (issue.type === 'overlap') summary.overlaps++
    else if (issue.type === 'offscreen') {
      summary.offscreen++
      if (issue.partial === true) summary.clipped++
    } else if (issue.type === 'zero-size') summary.zeroSize++
  }
  return {
    ok:issues.length === 0,
    passed:issues.length === 0,
    issues,
    summary,
    platform:android ? 'android' : 'ios',
    unit,
    minTouchTarget:{ unit, value:threshold, pixels:minPixels },
    viewport:{ width:roundValue(width), height:roundValue(height), scale },
    inspectable:typeof snapshot.session?.inspect === 'function',
    controlCount:controls.length,
    app:snapshot.app,
    runtime:snapshot.runtime,
  }
}
function evaluateAssert(tree:InspectionLike, snapshot:Snapshot, args:Args) {
  const controls = tree.controls
  const labels = controls.map(control => control.label ?? '')
  const orientation = snapshot.display?.landscape ? 'landscape' : 'portrait'
  const checks:AssertCheck[] = []
  if (args.text !== undefined) {
    const matched = inspectionHasText(tree, args.text)
    checks.push({ type:'text', expected:args.text, actual:matched ? 'present' : 'absent', passed:matched })
  }
  if (args.label !== undefined) {
    const matched = controls.some(control => matchesControlLabel(control, args.label!))
    checks.push({ type:'label', expected:args.label, actual:matched ? 'present' : 'absent', passed:matched })
  }
  if (args.absent !== undefined) {
    const present = inspectionHasText(tree, args.absent)
    checks.push({ type:'absent', expected:args.absent, actual:present ? 'present' : 'absent', passed:!present })
  }
  if (args.count !== undefined) {
    const actual = controls.length
    checks.push({ type:'count', expected:args.count, actual, passed:actual === args.count })
  }
  if (args.runtime !== undefined) {
    checks.push({ type:'runtime', expected:args.runtime, actual:snapshot.runtime, passed:snapshot.runtime === args.runtime })
  }
  if (args.orientation !== undefined) {
    checks.push({ type:'orientation', expected:args.orientation, actual:orientation, passed:orientation === args.orientation })
  }
  const failed = checks.filter(check => !check.passed)
  const device = snapshot.device as unknown as { id?:string } | undefined
  return {
    ok:failed.length === 0,
    passed:failed.length === 0,
    assertions:checks.length,
    checks,
    failed,
    diff:failed.map(check => ({ predicate:check.type, expected:check.expected, actual:check.actual })),
    observed:{
      app:snapshot.app,
      device:device?.id,
      runtime:snapshot.runtime,
      orientation,
      screen:snapshot.screen,
      controlCount:controls.length,
      text:tree.text.slice(0, 50),
      labels:labels.slice(0, 100),
      ...(typeof tree.description === 'string' ? { description:tree.description.slice(0, 500) } : {}),
    },
  }
}
function waitExtraMatches(snapshot:Snapshot, label?:string, absent?:string) {
  if (label === undefined && absent === undefined) return true
  const tree = readInspection(snapshot)
  if (label !== undefined && !tree.controls.some(control => matchesControlLabel(control, label))) return false
  if (absent !== undefined && inspectionHasText(tree, absent)) return false
  return true
}
const LOCATION_PRESETS:Record<string,{ speed:number, loop:boolean, points:RoutePoint[] }> = {
  walk:{ speed:1.4, loop:true, points:[
    { latitude:37.7955, longitude:-122.3937 },
    { latitude:37.8014, longitude:-122.4017 },
    { latitude:37.8087, longitude:-122.4098 },
    { latitude:37.8005, longitude:-122.4091 },
    { latitude:37.7952, longitude:-122.4028 },
  ] },
  run:{ speed:3.2, loop:true, points:[
    { latitude:40.7681, longitude:-73.9819 },
    { latitude:40.7794, longitude:-73.9735 },
    { latitude:40.7851, longitude:-73.9683 },
    { latitude:40.7829, longitude:-73.9590 },
    { latitude:40.7644, longitude:-73.9730 },
  ] },
  drive:{ speed:12.5, loop:true, points:[
    { latitude:35.6595, longitude:139.7004 },
    { latitude:35.6654, longitude:139.7123 },
    { latitude:35.6764, longitude:139.6993 },
    { latitude:35.6895, longitude:139.7004 },
    { latitude:35.6627, longitude:139.7314 },
  ] },
  'city-loop':{ speed:8.0, loop:true, points:[
    { latitude:37.7749, longitude:-122.4194 },
    { latitude:37.7810, longitude:-122.4100 },
    { latitude:37.7860, longitude:-122.4200 },
    { latitude:37.7790, longitude:-122.4310 },
  ] },
}
function parseGpx(xml:string):RoutePoint[] {
  const points:RoutePoint[] = []
  const tag = /<(?:trkpt|rtept|wpt)\b([^>]*)>/gi
  let match:RegExpExecArray | null
  while ((match = tag.exec(xml))) {
    const attrs = match[1]
    const lat = /\blat\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1]
    const lon = /\blon\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1]
    if (lat === undefined || lon === undefined) continue
    const latitude = Number(lat), longitude = Number(lon)
    if (Number.isFinite(latitude) && Number.isFinite(longitude) &&
        Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180) {
      points.push({ latitude, longitude })
    }
  }
  return points
}
function haversineMeters(a:RoutePoint, b:RoutePoint) {
  return webCore.haversine_meters(a.latitude, a.longitude, b.latitude, b.longitude)
}
function bearingDegrees(a:RoutePoint, b:RoutePoint) {
  return webCore.bearing_degrees(a.latitude, a.longitude, b.latitude, b.longitude)
}
function resolveRoute(args:Args):ResolvedRoute {
  const route = typeof args.route === 'string' ? args.route.trim() : ''
  const gpx = typeof args.gpx === 'string' ? args.gpx : ''
  let source:'preset'|'gpx'
  let points:RoutePoint[]
  let loop:boolean
  let baseSpeed:number
  let label:string
  if (gpx.trim() || route.startsWith('<')) {
    source = 'gpx'
    points = parseGpx(gpx.trim() ? gpx : route)
    loop = false
    baseSpeed = 1.4
    label = route && !route.startsWith('<') ? route : 'gpx'
  } else {
    const preset = LOCATION_PRESETS[route]
    if (!preset) throw new Error(`Unknown location route: ${route || '(missing)'}. Use walk, drive, run, city-loop or a GPX file path.`)
    source = 'preset'
    points = preset.points
    loop = preset.loop
    baseSpeed = preset.speed
    label = route
  }
  if (points.length === 0) throw new Error('GPX route contains no track points.')
  const speed = typeof args.speed === 'number' && Number.isFinite(args.speed) && args.speed > 0 ? args.speed : 1
  const segments:number[] = []
  let totalMeters = 0
  const segmentCount = loop ? points.length : Math.max(0, points.length - 1)
  for (let i = 0; i < segmentCount; i++) {
    const length = Math.max(0.01, haversineMeters(points[i], points[(i + 1) % points.length]))
    segments.push(length)
    totalMeters += length
  }
  if (points.length === 1) { totalMeters = 1; segments.push(1) }
  const speedMps = baseSpeed * speed
  return {
    route:label, source, points, loop, baseSpeed, speed, speedMps,
    totalMeters, durationMs:Math.max(1, (totalMeters / speedMps) * 1000), segments,
  }
}
function sampleRoute(route:ResolvedRoute, elapsedMs:number):SimulatedRouteSample {
  const travelled = route.speedMps * Math.max(0, elapsedMs) / 1000
  let remaining = route.loop
    ? ((travelled % route.totalMeters) + route.totalMeters) % route.totalMeters
    : Math.min(travelled, route.totalMeters)
  let segment = 0
  while (segment < route.segments.length - 1 && remaining >= route.segments[segment]) {
    remaining -= route.segments[segment]
    segment++
  }
  const from = route.points[segment] ?? route.points[0]
  const to = route.points[(segment + 1) % route.points.length] ?? from
  const length = route.segments[segment] ?? route.totalMeters
  const ratio = length > 0 ? Math.min(1, Math.max(0, remaining / length)) : 0
  return {
    latitude:roundValue(from.latitude + (to.latitude - from.latitude) * ratio, 7),
    longitude:roundValue(from.longitude + (to.longitude - from.longitude) * ratio, 7),
    speed:roundValue(route.speedMps),
    bearing:bearingDegrees(from, to),
  }
}
function applyRouteLocation(host:Bridge, route:ResolvedRoute, sample:SimulatedRouteSample) {
  const app = host.get().app || 'system'
  const phone = host.phone as unknown as {
    setLocation?: (location:unknown) => unknown,
    services?: { setLocation?: (location:unknown, app?:string) => unknown },
  } | undefined
  const location = {
    preset:route.route, name:route.route,
    latitude:sample.latitude, longitude:sample.longitude,
    speed:sample.speed, bearing:sample.bearing,
  }
  if (typeof phone?.setLocation === 'function') phone.setLocation(location)
  else if (typeof phone?.services?.setLocation === 'function') phone.services.setLocation(location, app)
}
function cloneMockRule(rule:MockRule):MockRule {
  return { ...rule, headers:{ ...(rule.headers || {}) } }
}

export function control(host: Bridge) {
  let ws: WebSocket | undefined, stopped = false
  const touch: {held?: object, second?: object} = {}
  const networkMockRules:MockRule[] = []
  let routePlayback:RoutePlayback | undefined
  const clean = observations.command('owner',new URLSearchParams(location.hash.slice(1)),sessionStorage,location)
  if (clean) history.replaceState(null,'',clean)
  const announce = () => {
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(observations.command('announce',host,sessionStorage)))
  }

  async function execute(name:string, a:Args) {
    name = String(webCore.command_name(name))
    const snapshot = {...host.get()}, {display,session,meter} = snapshot
    if (name === 'shake') {
      if (host.shake) host.shake('agent')
      else if (typeof host.phone?.triggerShake === 'function') host.phone.triggerShake('agent')
      else {
        host.phone?.services?.log?.(snapshot.app || 'system', 'device.shake', { source:'agent' })
        session?.event?.('device.shake', JSON.stringify({ source:'agent' }))
      }
      session?.shake?.()
      return { ok:true, event:'device.shake' }
    }
    if (name === 'biometrics') {
      if (host.biometrics) return host.biometrics({ enrolled:a?.enrolled, match:a?.match, fail:a?.fail, cancel:a?.cancel })
      const services = host.phone?.services
      if (typeof a?.enrolled === 'boolean') services?.setBiometricsEnrolled?.(a.enrolled, host.phone?.biometricKind?.())
      const mode = Number(webCore.biometric_mode(a?.cancel === true, a?.fail === true, typeof a?.match === 'boolean'))
      if (mode === 1) {
        if (typeof host.phone?.cancelBiometrics === 'function') return host.phone.cancelBiometrics()
        return { ok:false, cancelled:true, result:'cancelled', biometrics:services?.biometrics }
      }
      if (mode === 2) {
        const matched = Boolean(webCore.biometric_matched(a?.fail === true, !!a?.match))
        if (typeof host.phone?.triggerBiometrics === 'function') return host.phone.triggerBiometrics(matched)
        return services?.authenticateBiometrics?.(matched, snapshot.app || 'system')
      }
      return { ok:true, biometrics:services?.biometrics }
    }
    if (name === 'open_url') {
      const url = String(a?.url ?? '')
      if (host.openURL) return await host.openURL(url)
      host.phone?.services?.log?.(snapshot.app || 'system', 'device.open_url', { url })
      let handled = false
      if (typeof session?.openURL === 'function') {
        handled = (await session.openURL(url)) !== false
      } else {
        session?.event?.('open_url', JSON.stringify({ url }))
      }
      return { ok:true, url, handled }
    }
    if (name === 'clipboard') {
      const action = String(webCore.clipboard_action(typeof a?.action === 'string' ? a.action : '')) as 'get'|'set'
      if (host.clipboard) return await host.clipboard(action, a?.text)
      const services = host.phone?.services
      if (action === 'set') {
        const text = String(a?.text ?? '')
        services?.setClipboard?.(text)
        if (typeof session?.clipboard === 'function') await session.clipboard('set', text)
        else session?.event?.('clipboard', JSON.stringify({ action:'set', text }))
        return { ok:true, action:'set', text }
      }
      let text = services?.clipboardText ?? ''
      if (typeof session?.clipboard === 'function') {
        const guestText = await session.clipboard('get')
        if (typeof guestText === 'string') {
          text = guestText
          services?.setClipboard?.(guestText, false)
        }
      }
      return { ok:true, action:'get', text }
    }
    if (name === 'clear_data') {
      if (host.clearData) return await host.clearData(a?.app)
      await session?.clearData?.()
      host.phone?.services?.log?.(a?.app || snapshot.app || 'system', 'app.clear_data', {})
      return { ok:true, app:a?.app || snapshot.app || 'system' }
    }
    if (name === 'pinch') {
      if (!session || !display) throw new Error('No live framebuffer available for pinch.')
      const units = a?.units ?? 'px'
      if (!webCore.valid_coordinate_units(units)) throw new Error('Invalid coordinate units: ' + String(units))
      const unitsCode = Number(webCore.coordinate_units_code(units))
      const toPx = (val:number, pts:number, px:number) => webCore.scale_coordinate(val, pts, px, unitsCode)
      const center = typeof a?.cx === 'number' && typeof a?.cy === 'number'
        ? { x: toPx(a.cx, display.width, display.px), y: toPx(a.cy, display.height, display.py) }
        : { x: display.px / 2, y: display.py / 2 }
      const hasScale = typeof a?.scale === 'number'
      const hasDuration = typeof a?.duration === 'number'
      const hasRotation = typeof a?.rotation === 'number'
      const result = await host.gestures.pinch({
        scale: webCore.pinch_scale(hasScale ? a.scale! : NaN, hasScale),
        center,
        duration: webCore.pinch_duration(hasDuration ? a.duration : NaN, hasDuration),
        rotation: webCore.pinch_rotation(hasRotation ? a.rotation! : NaN, hasRotation),
      })
      const response = JSON.parse(String(webCore.pinch_response(
        result.scale, result.rotation, result.center.x, result.center.y,
        typeof result.mode === 'string' ? result.mode : ''))) as Record<string,unknown>
      if (result.mode === undefined) response.mode = undefined
      return response
    }
    if (name === 'motion') {
      const patch:Partial<MotionState> = {}
      if (a?.preset) patch.preset = a.preset
      for (const k of ['ax','ay','az','gx','gy','gz','roll','pitch','yaw'] as const) {
        if (typeof a?.[k] === 'number' && Number.isFinite(a[k])) patch[k] = a[k]
      }
      if (host.motion) return await host.motion(patch)
      const services = host.phone?.services
      const hasUpdate = Object.keys(patch).length > 0
      const next = hasUpdate
        ? services?.setMotion?.(patch, snapshot.app || 'system')
        : services?.motion
      if (hasUpdate && next) session?.event?.('motion', JSON.stringify(next))
      return { ok: true, motion: next }
    }
    if (name === 'logs') {
      const kind = String(webCore.log_kind(typeof a?.kind === 'string' ? a.kind : 'all')) as 'all'|'events'|'network'
      const hasLimit = typeof a?.limit === 'number'
      const hasAfter = typeof a?.after === 'number'
      const limit = Number(webCore.log_limit(hasLimit ? a.limit! : NaN, hasLimit))
      const after = Number(webCore.log_cursor(hasAfter ? a.after : NaN, hasAfter))
      if (host.logs) return await host.logs({ kind, limit, after })
      const data = host.phone?.services?.getLogs?.(kind, limit, after) ?? { kind, events: [], network: [] }
      return { ok: true, ...data }
    }
    if (name === 'picker_respond') {
      if (host.pickerRespond) {
        return await host.pickerRespond({
          sample: a?.sample,
          file: a?.file,
          fileName: a?.fileName,
          mimeType: a?.mimeType,
          dataBase64: a?.dataBase64,
          cancel: a?.cancel,
        })
      }
      const { respondToActivePicker } = await import('./file-picker')
      if (a?.cancel === true) return await respondToActivePicker({ cancel: true })
      if (a?.sample) return await respondToActivePicker({ sample: a.sample })
      if (typeof a?.dataBase64 === 'string') {
        const bytes = decodeBase64Bytes(a.dataBase64)
        const namePart = a.fileName || (a.file ? a.file.split(/[/\\]/).pop() : undefined) || 'file.bin'
        const mimeType = a.mimeType || 'application/octet-stream'
        return await respondToActivePicker({ file: { name: namePart, type: mimeType, bytes } })
      }
      throw new Error('picker_respond requires sample, file data, or cancel.')
    }
    if (name === 'record') {
      const action = String(webCore.record_action(typeof a?.action === 'string' ? a.action : '')) as 'start'|'stop'|'status'
      if (host.record) return await host.record(action)
      if (action === 'status') return { ok: true, ...getRecordingStatus() }
      if (action === 'start') {
        const clipName = `${snapshot.app || 'web-sim'}-${Date.now()}`
        return startRecording(() => host.get().session?.capture(), clipName, { autoDownload: false })
      }
      return await stopRecordingAsync()
    }
    if (name === 'assert') {
      const started = Date.now()
      const timeout = typeof a?.timeout === 'number' ? a.timeout : 15000
      let attempts = 0
      for (;;) {
        attempts++
        const live = host.get()
        const tree = readInspection(live)
        const check = evaluateAssert(tree, live, a)
        const elapsed = Date.now() - started
        if (check.ok) return { ...check, attempts, timeoutMs:timeout, elapsedMs:elapsed, timedOut:false }
        if (elapsed >= timeout) {
          return { ...check, attempts, timeoutMs:timeout, elapsedMs:elapsed, timedOut:true, error:String(webCore.assert_timeout_error(timeout)) }
        }
        await delay(Math.min(50, Math.max(1, timeout - elapsed)))
      }
    }
    if (name === 'audit') {
      const live = host.get()
      return auditScene(readInspection(live), live)
    }
    if (name === 'network_mock') {
      const action = String(webCore.mock_action(typeof a?.action === 'string' ? a.action : ''))
      const currentRules = () => networkMockRules.map(cloneMockRule)
      if (action === 'replace') {
        networkMockRules.length = 0
        if (Array.isArray(a?.rules)) {
          for (const raw of a.rules) if (raw && typeof raw === 'object') networkMockRules.push(cloneMockRule(raw))
        }
        return { ok:true, action:'replace', rules:currentRules(), count:networkMockRules.length }
      }
      if (action === 'add' || action === 'register') {
        const url = String(a?.url ?? '').trim()
        if (!url) throw new Error('network_mock add requires url.')
        const rawMatch = (a as unknown as { matchMode?:unknown })?.matchMode
        const mode = String(webCore.mock_match_mode(typeof rawMatch === 'string' ? rawMatch : '', a?.regex === true)) as 'regex'|'substring'
        if (mode === 'regex') {
          try { new RegExp(url) }
          catch { throw new Error('network_mock url is not a valid regular expression.') }
        }
        const id = a?.id || `mock-${Date.now()}`
        const hasStatus = typeof a?.status === 'number'
        const hasDelay = typeof a?.delayMs === 'number'
        const rule:MockRule = {
          id, url, match:mode,
          status: webCore.mock_rule_status(hasStatus, hasStatus ? a.status! : 0),
          headers:typeof a?.headers === 'object' && a.headers ? { ...a.headers } : {},
          body:typeof a?.body === 'string' ? a.body : '',
          delayMs: webCore.mock_rule_delay(hasDelay, hasDelay ? a.delayMs! : 0),
          createdAt:Date.now(),
        }
        const index = networkMockRules.findIndex(item => item.id === id)
        if (index >= 0) networkMockRules.splice(index, 1, rule)
        else networkMockRules.push(rule)
        return { ok:true, action, rule:cloneMockRule(rule), rules:currentRules(), count:networkMockRules.length }
      }
      if (action === 'clear') {
        const before = networkMockRules.length
        if (a?.id) {
          const kept = networkMockRules.filter(item => item.id !== a.id)
          networkMockRules.length = 0
          networkMockRules.push(...kept)
        } else {
          networkMockRules.length = 0
        }
        return { ok:true, action:'clear', removed:before - networkMockRules.length, rules:currentRules(), count:networkMockRules.length }
      }
      return { ok:true, action:'list', rules:currentRules(), count:networkMockRules.length }
    }
    if (name === 'location') return locationCommand(a)
    const {op,needs,size,canvas} = observations.prepare(name,a,snapshot)
    if (op === 'wait') {
      if (a.delay) await delay(a.delay)
      const nowMs = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now())
      const startedAt = nowMs()
      const wallStart = Date.now()
      const timeout = typeof a.timeout === 'number' ? a.timeout : 15000
      const { label:waitLabel, absent:waitAbsent, ...baseQuery } = a
      const needsUi = waitLabel !== undefined || waitAbsent !== undefined
      for (;;) {
        const perfElapsed = nowMs() - startedAt
        const elapsed = perfElapsed > 0 ? perfElapsed : (Date.now() - wallStart)
        const {done,pause} = observations.command('wait_poll',host,baseQuery,{start:0,now:micros(elapsed),json:JSON},!document.hidden)
        const extraOk = !needsUi || waitExtraMatches(host.get(),waitLabel,waitAbsent)
        if (done && extraOk) return done
        if (elapsed >= timeout) throw new Error('Wait timed out. Last observation ' + JSON.stringify(done ?? host.get()))
        await delay(done ? Math.min(55, Math.max(1, timeout - elapsed)) : pause)
      }
    }
    if (oil.install_op(op)) await host.install(a.app!)
    const ctx = {snapshot,size,touch}
    if (!needs || oil.sync_frame_op(op)) {
      const result = observations.command(op,host,a,ctx,!document.hidden)
      if (op === 'accessibility' && (a.tree || a.bounds)) {
        return {
          ...result,
          ...describeInspection(normalizeInspection(result), snapshot, { tree:!!a.tree, bounds:!!a.bounds }),
        }
      }
      return result
    }
    if (!session || !size) throw new Error(op)
    if (op === 'capture') {
      const raw = await session.snapshot?.(a.framed ? undefined : a.maxWidth) || canvas || session.capture()
      let image = raw
      if (a.framed && raw && snapshot.device && snapshot.display) {
        const dark = !!host.phone?.services?.state?.hardware?.dark
        image = renderFramedScreenshot(raw, snapshot.device, snapshot.display, dark)
      }
      const result = observations.command('finish_capture',host,a,image,{snapshot,doc:document,draw})
      if (a.framed && result && typeof result === 'object') {
        ;(result as Record<string,unknown>).framed = true
      }
      return result
    }
    if (op === 'sample') {
      const sample = await meter.sample(
        a.duration,
        a.detailed ? { detailed: true, session: host.get().session ?? session, runtime: snapshot.runtime } : undefined,
      )
      return observations.command('finish_sample', host, sample, ctx, !document.hidden)
    }
    if (op === 'key') {
      const code = String(a.code ?? '')
      if (!webCore.valid_key_code(code)) throw new Error('Unsupported key code: ' + code)
      const hasDuration = typeof a.duration === 'number'
      host.key(code)
      try { await delay(webCore.key_duration(hasDuration ? a.duration : NaN, hasDuration)) } finally { host.key(code,true) }
      return {ok:true}
    }
    if (op === 'press' || op === 'drag') {
      if (!webCore.valid_coordinate_units(a?.units ?? 'px')) throw new Error('Invalid coordinate units: ' + String(a?.units))
      const {from,to,id} = observations.command('begin_gesture',host,a,ctx,op === 'drag')
      const owner = touch.held, start = performance.now()
      try {
        for (;;) {
          const pause = oil.path_delay(id)
          if (pause) await delay(pause)
          const live = host.get()
          const action = oil.path_step(id,Math.round((performance.now()-start)*1000),
            !!owner && host.gestures.contact === owner && session === live.session && display === live.display)
          if (action === 'cancel') throw new Error(oil.tab_error('gesture_changed'))
          host.gestures.touch(action,{x:oil.path_x()/1e6,y:oil.path_y()/1e6})
          if (action === 'up') break
        }
      } finally { observations.command('cancel_touch',host,touch,owner) }
      return {from,to,units:'px'}
    }
    throw new Error(op)
  }

  function stopLocationPlayback() {
    if (!routePlayback) return null
    clearInterval(routePlayback.timer)
    const previous = routePlayback
    routePlayback = undefined
    return previous
  }
  function locationCommand(args:Args) {
    if (args.stop === true) {
      const previous = stopLocationPlayback()
      if (!previous) return JSON.parse(String(webCore.location_stop_idle()))
      return JSON.parse(String(webCore.location_stop_response(
        previous.info.route, previous.info.source, previous.info.speed, previous.elapsedMs,
        previous.last.latitude, previous.last.longitude, previous.last.speed, previous.last.bearing)))
    }
    const info = resolveRoute(args)
    stopLocationPlayback()
    const first = sampleRoute(info, 0)
    const playback:RoutePlayback = {
      info, startedAt:Date.now(), timer:0 as unknown as ReturnType<typeof setInterval>,
      last:first, elapsedMs:0,
    }
    applyRouteLocation(host, info, first)
    const tick = () => {
      if (routePlayback !== playback) return
      const elapsed = Date.now() - playback.startedAt
      const sample = sampleRoute(info, elapsed)
      playback.last = sample
      playback.elapsedMs = elapsed
      applyRouteLocation(host, info, sample)
      if (!info.loop && elapsed >= info.durationMs) stopLocationPlayback()
    }
    playback.timer = setInterval(tick, 100)
    routePlayback = playback
    return JSON.parse(String(webCore.location_start_response(
      info.route, info.source, info.speed, info.baseSpeed, info.speedMps, info.points.length, info.loop,
      info.totalMeters, info.durationMs, first.latitude, first.longitude, first.speed, first.bearing)))
  }

  function connect() {
    if (stopped) return
    const client = ws = new WebSocket('ws://' + location.host + '/control')
    client.onopen = announce
    client.onmessage = async event => {
      const {id,name,args,type,session} = JSON.parse(event.data)
      if (type === 'connected') return host.connected(session)
      let reply: unknown
      try { reply = {id,result:await execute(name,args)} }
      catch (error) { reply = {id,error:String(error)} }
      if (client.readyState === 1) client.send(JSON.stringify(reply))
    }
    client.onclose = () => {
      if (touch.second) observations.command('cancel_second',host,touch,touch.second)
      observations.command('cancel_touch',host,touch,touch.held)
      host.connected('')
      if (!stopped) setTimeout(connect,oil.reconnect_ms())
    }
  }
  connect()
  window.addEventListener('pagehide',()=>{ stopped=true; stopLocationPlayback(); ws?.close() },{once:true})
  return announce
}
