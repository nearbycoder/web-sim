import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeSimUiCore from '../runtime/wasm/sim-ui-core.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pkgDir = resolve(root, 'blood/sim-ui-core')
const fresh = () => makeSimUiCore({})

const roundValue = (value, places = 2) => {
  const factor = 10 ** places
  return Math.round(value * factor) / factor
}
const close = (actual, expected, epsilon = 1e-9, message = '') => {
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `${message} expected ${expected}, got ${actual} (delta ${Math.abs(actual - expected)})`,
  )
}

// ---- Reference implementations copied from web/control.ts, web/system.ts, web/gestures.ts ----

function parseGpxRef(xml) {
  const points = []
  const tag = /<(?:trkpt|rtept|wpt)\b([^>]*)>/gi
  let match
  while ((match = tag.exec(xml))) {
    const attrs = match[1]
    const lat = /\blat\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1]
    const lon = /\blon\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1]
    if (lat === undefined || lon === undefined) continue
    const latitude = Number(lat)
    const longitude = Number(lon)
    if (
      Number.isFinite(latitude) && Number.isFinite(longitude) &&
      Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180
    ) {
      points.push({ latitude, longitude })
    }
  }
  return points
}
function haversineMetersRef(a, b) {
  const R = 6371000
  const toRad = deg => (deg * Math.PI) / 180
  const dLat = toRad(b.latitude - a.latitude)
  const dLon = toRad(b.longitude - a.longitude)
  const lat1 = toRad(a.latitude)
  const lat2 = toRad(b.latitude)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)))
}
function bearingDegreesRef(a, b) {
  const toRad = deg => (deg * Math.PI) / 180
  const lat1 = toRad(a.latitude)
  const lat2 = toRad(b.latitude)
  const dLon = toRad(b.longitude - a.longitude)
  const y = Math.sin(dLon) * Math.cos(lat2)
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon)
  return roundValue(((Math.atan2(y, x) * 180) / Math.PI + 360) % 360)
}
function resolveRouteRef(xml, loop, baseSpeed, speed) {
  const points = parseGpxRef(xml)
  const segments = []
  let totalMeters = 0
  const segmentCount = loop ? points.length : Math.max(0, points.length - 1)
  for (let i = 0; i < segmentCount; i++) {
    const length = Math.max(0.01, haversineMetersRef(points[i], points[(i + 1) % points.length]))
    segments.push(length)
    totalMeters += length
  }
  if (points.length === 1) {
    totalMeters = 1
    segments.push(1)
  }
  const speedMps = baseSpeed * speed
  return {
    points, loop, baseSpeed, speed, speedMps,
    totalMeters, durationMs: Math.max(1, (totalMeters / speedMps) * 1000), segments,
  }
}
function sampleRouteRef(route, elapsedMs) {
  const travelled = (route.speedMps * Math.max(0, elapsedMs)) / 1000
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
    latitude: roundValue(from.latitude + (to.latitude - from.latitude) * ratio, 7),
    longitude: roundValue(from.longitude + (to.longitude - from.longitude) * ratio, 7),
    speed: roundValue(route.speedMps),
    bearing: bearingDegreesRef(from, to),
  }
}

function scrubSpacebarCaretRef(startCaret, deltaX, width, maxCaret, threshold = 4) {
  const max = Math.max(0, Math.trunc(Number.isFinite(maxCaret) ? maxCaret : 0))
  const start = Math.max(0, Math.min(max, Math.trunc(Number.isFinite(startCaret) ? startCaret : 0)))
  if (max === 0) return 0
  if (!Number.isFinite(deltaX) || Math.abs(deltaX) < threshold) return start
  const span = Number.isFinite(width) && width > 0 ? width : 240
  let delta = Math.round((deltaX / span) * max)
  if (delta === 0) delta = deltaX > 0 ? 1 : -1
  return Math.max(0, Math.min(max, start + delta))
}

const systemSource = readFileSync(resolve(root, 'web/system.ts'), 'utf8')
const sourceSlice = (startMarker, endMarker) => {
  const start = systemSource.indexOf(startMarker)
  const end = systemSource.indexOf(endMarker, start)
  assert.ok(start >= 0 && end > start, `source markers ${startMarker} .. ${endMarker}`)
  return systemSource.slice(start, end)
}
const predictiveDictionary = [
  ...sourceSlice('const PREDICTIVE_DICTIONARY', 'const CONTRACTION_ALIASES')
    .matchAll(/'([^']*)'|"([^"]*)"/g),
].map(match => match[1] ?? match[2])
const contractionAliases = Object.fromEntries(
  [...sourceSlice('const CONTRACTION_ALIASES', 'const NEXT_WORD_MAP').matchAll(/([A-Za-z]+)\s*:\s*"([^"]+)"/g)]
    .map(match => [match[1], match[2]]),
)
const nextWordMap = Object.fromEntries(
  [...sourceSlice('const NEXT_WORD_MAP', 'function matchWordCasing').matchAll(/(?:"([^"]+)"|([A-Za-z]+))\s*:\s*\[([^\]]+)\]/g)]
    .map(match => [
      match[1] ?? match[2],
      [...match[3].matchAll(/"([^"]+)"/g)].map(item => item[1]),
    ]),
)
function matchWordCasingRef(word, typed) {
  if (!typed) return word
  if (typed.length > 1 && typed === typed.toUpperCase() && /[A-Z]/.test(typed)) return word.toUpperCase()
  if (typed[0] >= 'A' && typed[0] <= 'Z') return word[0].toUpperCase() + word.slice(1)
  return word
}
function predictWordsRef(text, caret = text.length) {
  const safeCaret = Math.max(0, Math.min(text.length, Number.isFinite(caret) ? Math.trunc(caret) : text.length))
  const before = text.slice(0, safeCaret)
  const partialMatch = before.match(/([A-Za-z']+)$/)
  if (!partialMatch) {
    const trimmed = before.trimEnd()
    if (!trimmed || /[.!?]\s*$/.test(before)) return ['I', 'The', 'Hey']
    const prevWordMatch = trimmed.match(/([A-Za-z']+)$/)
    if (prevWordMatch) {
      const prev = prevWordMatch[1].toLowerCase()
      const next = nextWordMap[prev]
      if (next) return [next[0], next[1], next[2]]
    }
    return ['the', 'to', 'and']
  }
  const raw = partialMatch[1]
  const lower = raw.toLowerCase()
  const compact = lower.replace(/'/g, '')
  const picks = []
  const seen = new Set()
  const push = candidate => {
    const formatted = matchWordCasingRef(candidate, raw)
    const key = formatted.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    picks.push(formatted)
  }
  if (Object.hasOwn(contractionAliases, compact)) push(contractionAliases[compact])
  for (const entry of predictiveDictionary) {
    if (picks.length >= 3) break
    const el = entry.toLowerCase()
    if (el.startsWith(lower) || (compact.length >= 2 && el.replace(/'/g, '').startsWith(compact))) push(entry)
  }
  if (picks.length < 3) push(raw)
  const quickSuffixes = [raw + '!', raw + '?', "don't", 'the', 'to']
  for (const fallback of quickSuffixes) {
    if (picks.length >= 3) break
    push(fallback)
  }
  return [picks[0] ?? 'I', picks[1] ?? 'the', picks[2] ?? 'to']
}

function pinchPointsRef(center, radius, angleRad, display) {
  const dx = Math.cos(angleRad) * radius
  const dy = Math.sin(angleRad) * radius
  const clamp = (value, low, high) => Math.min(high, Math.max(low, value))
  return [
    { x: clamp(center.x + dx, 0, display.px), y: clamp(center.y + dy, 0, display.py) },
    { x: clamp(center.x - dx, 0, display.px), y: clamp(center.y - dy, 0, display.py) },
  ]
}
function computePinchSequenceRef(opts) {
  const clamp = (value, low, high) => Math.min(high, Math.max(low, value))
  const scale = clamp(Number.isFinite(opts.scale) ? opts.scale : 1, 0.1, 10)
  const steps = Math.max(2, Math.min(60, Math.round(opts.steps ?? 12)))
  const rotationRad = ((Number.isFinite(opts.rotationDeg) ? opts.rotationDeg : 0) * Math.PI) / 180
  const minDim = Math.max(40, Math.min(opts.display.px, opts.display.py))
  const edgeRoom = Math.min(opts.center.x, opts.display.px - opts.center.x, opts.center.y, opts.display.py - opts.center.y)
  const maxR = Math.max(24, Math.min(minDim * 0.44, edgeRoom > 20 ? edgeRoom - 2 : minDim * 0.38))
  const startRadius = scale >= 1
    ? Math.max(14, Math.min(minDim * 0.16, maxR / Math.min(scale, 3.5)))
    : Math.max(24, Math.min(minDim * 0.30, maxR))
  const endRadius = clamp(startRadius * scale, 10, maxR)
  const baseAngle = -Math.PI / 4
  const out = []
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    const r = startRadius + (endRadius - startRadius) * t
    const curScale = 1 + (scale - 1) * t
    const curRot = rotationRad * t
    const [p1, p2] = pinchPointsRef(opts.center, r, baseAngle + curRot, opts.display)
    out.push({ t, scale: curScale, rotation: curRot, p1, p2 })
  }
  return out
}

// ---- Package properties ----------------------------------------------------

test('sim-ui-core is a zero-unsafe zero-host-import standalone Blood Wasm package', () => {
  assert.ok(existsSync(resolve(root, 'runtime/wasm/sim-ui-core.mjs')), 'compile sim-ui-core first')
  const abi = JSON.parse(readFileSync(resolve(pkgDir, 'abi.json'), 'utf8'))
  assert.equal(abi.name, 'sim-ui-core')
  assert.equal(abi.ws.kind, 'bytes')
  assert.equal(abi.imports.length, 0)
  assert.ok(abi.exports.length >= 100, `expected broad pure export surface, got ${abi.exports.length}`)
  const names = new Set(abi.exports.map(item => item.name))
  for (const mandatory of [
    'parse_gpx', 'haversine_meters', 'bearing_degrees', 'load_route', 'route_sample',
    'mock_add', 'mock_remove', 'mock_clear', 'mock_list', 'mock_match',
    'audit_controls', 'audit_scene', 'contrast_ratio', 'contrast_level',
    'predict_words', 'emoji_count', 'accents_for', 'scrub_spacebar_caret',
    'pinch_centroid', 'pinch_distance', 'pinch_scale', 'pinch_rotation',
  ]) assert.ok(names.has(mandatory), `missing export ${mandatory}`)
  const files = readdirSync(resolve(pkgDir, 'src')).filter(file => file.endsWith('.blood'))
  assert.ok(files.length >= 6)
  for (const file of files) {
    const source = readFileSync(resolve(pkgDir, 'src', file), 'utf8')
    assert.ok(!/std\.Unsafe|\bextern\b/.test(source), `${file} must stay zero-unsafe and host-free`)
    assert.ok(!/\blet\s+mut\b/.test(source), `${file} must not use let mut`)
    assert.ok(!/^\s*static\b/m.test(source), `${file} must not use static globals`)
  }
  const generated = readFileSync(resolve(root, 'runtime/wasm/sim-ui-core.mjs'), 'utf8')
  assert.match(generated, /"imports":\[\]/)
  const core = fresh()
  assert.equal(core.blood, true)
})

// ---- GPX route engine ------------------------------------------------------

test('GPX parser handles trkpt/rtept/wpt, quoting, casing, invalid coordinates and metadata', () => {
  const core = fresh()
  const xml = [
    '<gpx><trk><trkpt lat="37.7955" lon="-122.3937"/>',
    '<trkpt lat = \'37.8014\' lon = \'-122.4017\'></trkpt>',
    '<TRKPT LAT="1.25e1" LON="-3.5E-1">',
    '</trk><rte><rtept lon="3" lat="-4"/></rte>',
    '<wpt lat="bad" lon="1"/><wpt lat="91" lon="0"/><wpt lat="0" lon="181"/>',
    '<wpt lat="0" lon="0" note="lat=5" />',
    '<trkptx lat="2" lon="2"/></gpx>',
  ].join('')
  const parsed = JSON.parse(core.parse_gpx(xml))
  assert.deepEqual(parsed, parseGpxRef(xml))
  assert.deepEqual(parsed.map(p => [p.latitude, p.longitude]), [
    [37.7955, -122.3937], [37.8014, -122.4017], [12.5, -0.35],
    [-4, 3], [0, 0],
  ])
  assert.equal(core.gpx_point_count(xml), parsed.length)
  assert.equal(core.gpx_points_pipe(xml), '37.7955,-122.3937|37.8014,-122.4017|12.5,-0.35|-4,3|0,0')
  assert.equal(core.gpx_point_count('<gpx></gpx>'), 0)
  assert.equal(core.parse_gpx('<gpx></gpx>'), '[]')
  assert.equal(core.gpx_parse(xml), JSON.stringify(parsed))
  assert.equal(core.gpx_points(xml), JSON.stringify(parsed))
})

test('Haversine distance and initial bearing match web/control.ts across earth geometry', () => {
  const core = fresh()
  const points = [
    { latitude: 37.7955, longitude: -122.3937 },
    { latitude: 37.8014, longitude: -122.4017 },
    { latitude: 40.7681, longitude: -73.9819 },
    { latitude: 35.6595, longitude: 139.7004 },
    { latitude: 0, longitude: 0 },
    { latitude: 0, longitude: 1 },
    { latitude: 90, longitude: 0 },
  ]
  for (const a of points) {
    for (const b of points) {
      const expected = haversineMetersRef(a, b)
      close(core.haversine_meters(a.latitude, a.longitude, b.latitude, b.longitude), expected, 1e-6, `haversine ${JSON.stringify([a, b])}`)
      close(core.haversine(a.latitude, a.longitude, b.latitude, b.longitude), expected, 1e-6)
      close(core.haversine_distance_meters(a.latitude, a.longitude, b.latitude, b.longitude), expected, 1e-6)
      const wantBearing = bearingDegreesRef(a, b)
      const gotBearing = core.bearing_degrees(a.latitude, a.longitude, b.latitude, b.longitude)
      close(gotBearing, wantBearing, 1e-9, `bearing ${JSON.stringify([a, b])}`)
      assert.ok(gotBearing >= 0 && gotBearing < 360)
      assert.equal(core.initial_bearing(a.latitude, a.longitude, b.latitude, b.longitude), gotBearing)
      assert.equal(core.bearing(a.latitude, a.longitude, b.latitude, b.longitude), gotBearing)
    }
  }
  close(core.haversine_meters(0, 0, 0, 1), 111194.92664455873, 1e-6)
  assert.equal(core.bearing_degrees(0, 0, 1, 0), 0)
  assert.equal(core.bearing_degrees(0, 0, 0, 1), 90)
  assert.equal(core.bearing_degrees(0, 0, -1, 0), 180)
  assert.equal(core.bearing_degrees(0, 0, 0, -1), 270)
  assert.equal(core.speed_mps(1.4, 2), 2.8)
  assert.equal(core.speed_mps(-1, 2), 2.8)
})

test('route playback resolves segments, speed, duration and interpolates looping/non-looping samples', () => {
  const core = fresh()
  const xml = '<gpx>' + [
    [37.7955, -122.3937], [37.8014, -122.4017], [37.8087, -122.4098],
  ].map(([lat, lon]) => `<trkpt lat="${lat}" lon="${lon}"/>`).join('') + '</gpx>'
  for (const loop of [false, true]) {
    for (const speedMul of [0.5, 1, 2.5]) {
      for (const base of [1.4, 5]) {
        const route = resolveRouteRef(xml, loop, base, speedMul)
        assert.equal(core.load_route_with_base(xml, loop, base, speedMul), route.points.length)
        const info = JSON.parse(core.route_info())
        assert.equal(info.pointCount, route.points.length)
        assert.equal(info.segmentCount, route.segments.length)
        assert.equal(info.loop, loop)
        assert.equal(info.baseSpeed, base)
        assert.equal(info.speed, speedMul)
        close(info.speedMps, route.speedMps, 1e-9)
        close(info.totalMeters, roundValue(route.totalMeters), 1e-9)
        close(info.durationMs, route.durationMs, 0.51)
        close(core.route_total_meters(), route.totalMeters, 1e-6)
        close(core.route_duration_ms(), route.durationMs, 1e-6)
        close(core.route_speed_mps(), route.speedMps, 1e-9)
        assert.equal(core.route_point_count(), route.points.length)
        assert.equal(core.route_segment_count(), route.segments.length)
        for (const elapsed of [0, 1, 100, 500, 1000, 5000, 15000, 100000, -50]) {
          const got = JSON.parse(core.route_sample(elapsed))
          const expected = sampleRouteRef(route, elapsed)
          close(got.latitude, expected.latitude, 1e-7, `lat loop=${loop} t=${elapsed}`)
          close(got.longitude, expected.longitude, 1e-7, `lon loop=${loop} t=${elapsed}`)
          close(got.speed, expected.speed, 1e-9)
          close(got.bearing, expected.bearing, 1e-9)
          const alias = JSON.parse(core.sample_route(elapsed))
          assert.deepEqual(alias, got)
        }
      }
    }
  }
  // Default GPX route uses base 1.4 m/s.
  assert.equal(core.load_route(xml, false, 2), 3)
  close(JSON.parse(core.route_sample(1000)).speed, 2.8, 1e-9)
  // Stateless convenience exports load and sample in one call.
  const direct = JSON.parse(core.interpolate_route(xml, 5000, 1, false))
  const expectedDirect = sampleRouteRef(resolveRouteRef(xml, false, 1.4, 1), 5000)
  close(direct.latitude, expectedDirect.latitude, 1e-7)
  close(direct.longitude, expectedDirect.longitude, 1e-7)
  assert.deepEqual(JSON.parse(core.route_at(xml, 5000, 1, false)), direct)
  assert.deepEqual(JSON.parse(core.route_interpolate(xml, 5000, 1, false)), direct)
  const defaulted = JSON.parse(core.interpolate_route_default(xml, 1000))
  close(defaulted.latitude, JSON.parse(core.route_sample(1000)).latitude, 1e-9)
  // Point lookup and empty route handling.
  const point = JSON.parse(core.route_point_json(0))
  assert.equal(point.latitude, 37.7955)
  assert.equal(core.route_point_json(99), 'null')
  assert.equal(core.load_route('<gpx/>', false, 1), 0)
  assert.equal(core.route_sample(100), 'null')
  const resolved = JSON.parse(core.resolve_route(xml, false, 1))
  assert.equal(resolved.pointCount, 3)
  // Single-point routes still yield a usable 1 meter segment.
  const single = '<wpt lat="10" lon="20"/>'
  assert.equal(core.load_route(single, false, 1), 1)
  const singleInfo = JSON.parse(core.route_info())
  assert.equal(singleInfo.totalMeters, 1)
  const singleSample = JSON.parse(core.route_sample(100000))
  assert.equal(singleSample.latitude, 10)
  assert.equal(singleSample.longitude, 20)
})

// ---- Network mock matcher --------------------------------------------------

test('network mock URL/method matching supports substring, prefix, wildcard, exact and regex modes', () => {
  const core = fresh()
  assert.equal(core.mock_url_match('/users', 'substring', 'https://api.test/users/1'), true)
  assert.equal(core.mock_url_match('/users', '', 'https://api.test/users/1'), true)
  assert.equal(core.mock_url_match('/users', 'substring', 'https://api.test/posts'), false)
  assert.equal(core.mock_url_match('/api', 'prefix', '/api/users'), true)
  assert.equal(core.mock_url_match('/api', 'prefix', '/v1/api/users'), false)
  assert.equal(core.mock_url_match('/api', 'exact', '/api'), true)
  assert.equal(core.mock_url_match('/api', 'exact', '/api/users'), false)
  assert.equal(core.mock_url_match('https://*.test/v?/users*', 'wildcard', 'https://api.test/v1/users/42'), true)
  assert.equal(core.mock_url_match('https://*.test/v?/users*', 'wildcard', 'http://api.test/v1/users/42'), false)
  assert.equal(core.mock_url_match('a*c', 'glob', 'ac'), true)
  assert.equal(core.mock_url_match('a*c', 'glob', 'abbbc'), true)
  assert.equal(core.mock_url_match('^https://regex\\.test/', 'regex', 'https://regex.test/a'), true)
  assert.equal(core.mock_url_match('^https://regex\\.test/', 'regex', 'xhttps://regex.test/a'), false)
  assert.equal(core.mock_url_match('^https://api\\.test/v[0-9]+/users$', 'regex', 'https://api.test/v12/users'), true)
  assert.equal(core.mock_url_match('^https://api\\.test/v[0-9]+/users$', 'regex', 'https://api.test/v12/users/1'), false)
  assert.equal(core.mock_url_match('^colou?r$', 'regex', 'color'), true)
  assert.equal(core.mock_url_match('ab+c', 'regex', 'abbbc'), true)
  assert.equal(core.mock_url_match('^[^0-9]+$', 'regex', 'abc'), true)
  assert.equal(core.mock_url_match('^[^0-9]+$', 'regex', 'ab1'), false)
  assert.equal(core.mock_url_match('a\\.b', 'regex', 'a.b'), true)
  assert.equal(core.mock_url_match('a\\.b', 'regex', 'axb'), false)
  assert.equal(core.mock_regex_valid('['), false)
  assert.equal(core.mock_url_match('[', 'regex', 'anything'), false)
  assert.equal(core.mock_method_match('', 'GET'), true)
  assert.equal(core.mock_method_match('*', 'POST'), true)
  assert.equal(core.mock_method_match('get', 'GET'), true)
  assert.equal(core.mock_method_match('GET', 'POST'), false)
  assert.equal(core.http_method_match('POST', 'post'), true)
  assert.equal(core.mock_rule_matches('/v1', 'prefix', 'GET', '/v1/items', 'get'), true)
  assert.equal(core.mock_rule_matches('/v1', 'prefix', 'GET', '/v1/items', 'POST'), false)
  assert.equal(core.mock_mode_name('wildcard'), 'wildcard')
  assert.equal(core.mock_mode_name('starts_with'), 'prefix')
})

test('network mock rules add/replace/remove/list/clear in workspace with method and priority selection', () => {
  const core = fresh()
  assert.equal(core.mock_clear(), 0)
  assert.equal(core.mock_add('', '', 'substring', 'GET', 500, 0), false)
  assert.equal(core.mock_add('bad regex', '[', 'regex', 'GET', 200, 0), false)
  assert.equal(core.mock_register('a', 'https://api.test/v1/users', 'prefix', 'GET', 201, 1), true)
  assert.equal(core.mock_add('b', 'https://api.test/*', 'wildcard', '*', 202, 2), true)
  assert.equal(core.mock_add('c', 'users', 'substring', 'GET', 203, 10), true)
  assert.equal(core.mock_add('d', 'https://api.test/v1/users', 'exact', 'POST', 204, 3), true)
  assert.equal(core.network_mock_count(), 4)
  const listed = JSON.parse(core.mock_list())
  assert.equal(listed.length, 4)
  assert.deepEqual(listed.map(rule => rule.id), ['a', 'b', 'c', 'd'])
  assert.deepEqual(listed[0], {
    index: 0, id: 'a', url: 'https://api.test/v1/users', match: 'prefix',
    method: 'GET', status: 201, priority: 1,
  })
  // Priority wins over insertion order; method filters candidates.
  assert.equal(core.mock_match_index('https://api.test/v1/users', 'GET'), 3)
  assert.equal(core.mock_match_status('https://api.test/v1/users', 'GET'), 203)
  assert.equal(core.mock_match_id('https://api.test/v1/users', 'GET'), 'c')
  assert.equal(core.mock_match_status('https://api.test/v1/users', 'POST'), 204)
  assert.equal(core.mock_match_status('https://api.test/v1/users', 'DELETE'), 202)
  assert.equal(core.mock_matches('https://other.test/x', 'GET'), false)
  assert.equal(core.mock_match_index('https://other.test/x', 'GET'), 0)
  assert.equal(core.mock_match('https://other.test/x', 'GET'), 'null')
  assert.deepEqual(JSON.parse(core.mock_match_result('https://other.test/x', 'GET')).matched, false)
  const matched = JSON.parse(core.mock_match('https://api.test/v1/users', 'GET'))
  assert.equal(matched.id, 'c')
  assert.equal(matched.status, 203)
  const detailed = JSON.parse(core.mock_match_result('https://api.test/v1/users', 'GET'))
  assert.equal(detailed.matched, true)
  assert.equal(detailed.id, 'c')
  // Replacing by id keeps the workspace slot order.
  assert.equal(core.mock_add('b', 'https://api.test/*', 'wildcard', 'GET', 500, 0), true)
  assert.equal(core.mock_count(), 4)
  assert.equal(JSON.parse(core.mock_get(1)).status, 500)
  assert.equal(core.mock_match_status('https://api.test/other', 'GET'), 500)
  assert.equal(core.mock_remove('b'), true)
  assert.equal(core.mock_remove('missing'), false)
  assert.equal(core.network_mock_remove('a'), true)
  assert.equal(core.mock_count(), 2)
  assert.deepEqual(JSON.parse(core.mock_list()).map(rule => rule.id), ['c', 'd'])
  // Generated id when id is blank.
  assert.equal(core.mock_add('', '/generated', 'exact', 'GET', 200, 0), true)
  assert.ok(JSON.parse(core.mock_list()).some(rule => rule.id === 'mock-3'))
  assert.equal(core.mock_clear(), 3)
  assert.equal(core.mock_count(), 0)
  assert.equal(core.mock_clear(), 0)
  assert.equal(core.network_mock_list(), '[]')
})

// ---- Accessibility audit and contrast --------------------------------------

test('WCAG relative luminance, contrast ratio and AA/AAA levels match sRGB math', () => {
  const core = fresh()
  const linear = channel => {
    const c = Math.min(1, Math.max(0, channel / 255))
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  const luminance = (r, g, b) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
  const ratio = (r1, g1, b1, r2, g2, b2) => {
    const a = luminance(r1, g1, b1), b = luminance(r2, g2, b2)
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
  }
  assert.equal(core.relative_luminance(0, 0, 0), 0)
  close(core.relative_luminance(255, 255, 255), 1, 1e-12)
  close(core.relative_luminance(255, 0, 0), luminance(255, 0, 0), 1e-12)
  close(core.relative_luminance(0, 255, 0), luminance(0, 255, 0), 1e-12)
  close(core.relative_luminance(0, 0, 255), luminance(0, 0, 255), 1e-12)
  close(core.relative_luminance_u8(119, 119, 119), luminance(119, 119, 119), 1e-12)
  close(core.contrast_ratio(255, 255, 255, 0, 0, 0), 21, 1e-9)
  close(core.contrast_ratio(0, 0, 0, 255, 255, 255), 21, 1e-9)
  close(core.contrast_ratio(42, 42, 42, 42, 42, 42), 1, 1e-12)
  for (const colors of [
    [119, 119, 119, 255, 255, 255],
    [25, 25, 112, 245, 245, 220],
    [255, 99, 71, 17, 34, 51],
  ]) {
    close(core.contrast_ratio(...colors), ratio(...colors), 1e-9)
    close(core.contrast_ratio_u8(...colors), ratio(...colors), 1e-9)
    close(core.wcag_contrast(...colors), ratio(...colors), 1e-9)
  }
  close(core.relative_luminance_norm(1, 1, 1), 1, 1e-12)
  close(core.contrast_ratio_norm(1, 1, 1, 0, 0, 0), 21, 1e-9)
  assert.equal(core.contrast_level(21), 'AAA')
  assert.equal(core.contrast_level(7), 'AAA')
  assert.equal(core.contrast_level(4.5), 'AA')
  assert.equal(core.contrast_level(4.49), 'AA-large')
  assert.equal(core.contrast_level(1.2), 'fail')
  assert.equal(core.contrast_aa(4.5), true)
  assert.equal(core.contrast_aa(4.49), false)
  assert.equal(core.contrast_aaa(7), true)
  assert.equal(core.contrast_aaa(6.99), false)
  const check = JSON.parse(core.contrast_check(255, 255, 255, 0, 0, 0))
  assert.equal(check.aa, true)
  assert.equal(check.aaa, true)
  assert.equal(check.level, 'AAA')
  close(check.ratio, 21, 1e-9)
  const hex = JSON.parse(core.contrast_hex('#ffffff', '#000000'))
  assert.equal(hex.valid, true)
  assert.equal(hex.aaa, true)
  close(hex.ratio, 21, 1e-9)
  assert.deepEqual(JSON.parse(core.hex_to_rgb('#777')), [119, 119, 119])
  assert.deepEqual(JSON.parse(core.hex_to_rgb('00ff0080')), null)
  assert.equal(JSON.parse(core.contrast_hex('zzz', '#fff')).valid, false)
})

test('accessibility auditor reports missing labels, tap targets, overlaps, duplicates, bounds and low contrast', () => {
  const core = fresh()
  const controls = [
    { label: 'OK', x: 0, y: 0, width: 100, height: 100 },
    { label: '   ', x: 10, y: 10, width: 20, height: 20 },
    { label: 'OK', x: 20, y: 20, width: 40, height: 40, foreground: [255, 255, 255], background: [200, 200, 200] },
    { label: 'Disabled small', x: 200, y: 10, width: 10, height: 10, disabled: true },
    { label: 'Offscreen', x: 400, y: 10, width: 30, height: 30 },
    { label: 'Clipped', x: 300, y: 10, width: 30, height: 30 },
    { label: 'Zero', x: 40, y: 200, width: 0, height: 0 },
  ]
  const audit = JSON.parse(core.audit_controls(JSON.stringify(controls), 320, 640, 2, false))
  assert.equal(audit.ok, false)
  assert.equal(audit.passed, false)
  assert.equal(audit.platform, 'ios')
  assert.equal(audit.unit, 'pt')
  assert.deepEqual(audit.minTouchTarget, { unit: 'pt', value: 44, pixels: 88 })
  assert.deepEqual(audit.viewport, { width: 320, height: 640, scale: 2 })
  assert.equal(audit.controlCount, controls.length)
  assert.equal(audit.summary.missingLabels, 1)
  assert.equal(audit.summary.undersized, 5) // index 1,2,4,5,6; disabled index 3 excluded
  assert.equal(audit.summary.overlaps, 3) // 0x1, 0x2, 1x2
  assert.equal(audit.summary.offscreen, 2)
  assert.equal(audit.summary.clipped, 1)
  assert.equal(audit.summary.zeroSize, 1)
  assert.equal(audit.summary.duplicates, 1)
  assert.equal(audit.summary.lowContrast, 1)
  assert.equal(audit.summary.total, audit.issues.length)
  const types = audit.issues.map(issue => issue.type)
  for (const type of ['missing-label', 'undersized', 'overlap', 'offscreen', 'zero-size', 'duplicate-label', 'low-contrast']) {
    assert.ok(types.includes(type), `missing issue type ${type}`)
  }
  const missing = audit.issues.find(issue => issue.type === 'missing-label')
  assert.equal(missing.index, 1)
  assert.equal(missing.label, '   ')
  const undersized = audit.issues.find(issue => issue.type === 'undersized' && issue.index === 1)
  assert.equal(undersized.requiredPixels, 88)
  assert.equal(undersized.threshold, 44)
  assert.equal(undersized.unit, 'pt')
  const overlap = audit.issues.find(issue => issue.type === 'overlap' && issue.index === 1 && issue.otherIndex === 2)
  assert.equal(overlap.overlapRatio, 0.25)
  assert.deepEqual(overlap.overlap, { x: 20, y: 20, width: 10, height: 10 })
  const viewportIssue = audit.issues.find(issue => issue.type === 'offscreen' && issue.index === 4)
  assert.equal(viewportIssue.reason, 'viewport')
  const clippedIssue = audit.issues.find(issue => issue.type === 'offscreen' && issue.index === 5)
  assert.equal(clippedIssue.reason, 'clipped')
  assert.equal(clippedIssue.partial, true)
  const duplicate = audit.issues.find(issue => issue.type === 'duplicate-label')
  assert.equal(duplicate.index, 0)
  assert.equal(duplicate.otherIndex, 2)
  assert.equal(duplicate.label, 'OK')
  const contrast = audit.issues.find(issue => issue.type === 'low-contrast')
  assert.equal(contrast.index, 2)
  assert.equal(contrast.passesAA, false)
  assert.ok(contrast.ratio < 4.5)
  // Android uses 48dp, while a passing scene reports ok.
  const android = JSON.parse(core.audit_scene(JSON.stringify({
    viewport: { width: 320, height: 640, scale: 1 },
    platform: 'Android',
    controls: [{ label: 'Go', x: 0, y: 0, width: 48, height: 48 }],
  })))
  assert.equal(android.ok, true)
  assert.equal(android.passed, true)
  assert.equal(android.platform, 'android')
  assert.equal(android.unit, 'dp')
  assert.deepEqual(android.minTouchTarget, { unit: 'dp', value: 48, pixels: 48 })
  const androidSmall = JSON.parse(core.audit_scene(JSON.stringify({
    viewport: { width: 320, height: 640, scale: 1 },
    runtime: 'apk',
    controls: [{ label: 'Go', x: 0, y: 0, width: 47, height: 48 }],
  })))
  assert.equal(androidSmall.summary.undersized, 1)
  assert.equal(androidSmall.platform, 'android')
  // Hex-contrast controls and the audit alias exports.
  const scene = JSON.stringify({
    width: 320, height: 640, scale: 1,
    controls: [{ label: 'Hex', x: 0, y: 0, width: 60, height: 60, foreground: '#777777', background: '#ffffff' }],
  })
  const audited = JSON.parse(core.audit(scene))
  assert.equal(audited.summary.lowContrast, 1)
  assert.equal(core.audit_tree(scene), JSON.stringify(audited))
  assert.equal(core.accessibility_audit(scene), JSON.stringify(audited))
})

// ---- SoftKeyboard engine ---------------------------------------------------

test('SoftKeyboard predictive suggestions match web/system.ts for prefixes, next words, contractions and casing', () => {
  const core = fresh()
  assert.equal(predictiveDictionary.length, 319)
  const inputs = [
    '', ' ', '.', 'Hi. ', 'h', 'he', 'hel', 'hello', 'hello ', 'hello w',
    'Hel', 'HEL', 'HELLO', 'HELLO ', 'im', 'Im', 'IM', "I'm", "I'm ",
    'dont', "don't", 'dont ', 'what ', 'running ', 'good ', 'thank ', 'thanks ',
    'sounds ', "let's ", 'see ', 'on ', 'i ', 'I ', 'hi ', 'hey ', 'abc',
    'zzz', 'x', 'Can you help', 'Can you help', 'test', "I'll ",
  ]
  for (const input of inputs) {
    for (const caret of [input.length, 0, 1, Math.min(2, input.length), -3, input.length + 4]) {
      const got = JSON.parse(core.predict_words_json(input, caret))
      const expected = predictWordsRef(input, caret)
      assert.deepEqual(got, expected, `predict ${JSON.stringify(input)} @ ${caret}`)
      assert.equal(core.predict_words(input, caret), expected.join('|'))
      assert.equal(core.predictive_words(input, caret), expected.join('|'))
      assert.equal(core.suggestions(input, caret), expected.join('|'))
      assert.equal(core.predict_slot(input, caret, 0), expected[0])
      assert.equal(core.predict_slot(input, caret, 1), expected[1])
      assert.equal(core.predict_slot(input, caret, 2), expected[2])
    }
  }
  assert.deepEqual(JSON.parse(core.predict_words_json('', 0)), ['I', 'The', 'Hey'])
  assert.deepEqual(JSON.parse(core.predict_words_json('hel', 3)), ['hello', 'help', 'helpful'])
  assert.deepEqual(JSON.parse(core.predict_words_json('hello ', 6)), ['there', 'world', 'everyone'])
  assert.deepEqual(JSON.parse(core.predict_words_json('Hel', 3)), ['Hello', 'Help', 'Helpful'])
  assert.deepEqual(JSON.parse(core.predict_words_json('im', 2)), ["I'm", 'important', 'im'])
  assert.equal(core.match_word_casing('hello', 'HELLO'), 'HELLO')
  assert.equal(core.match_word_casing('hello', 'Hello'), 'Hello')
  assert.equal(core.match_word_casing('hello', 'hello'), 'hello')
  assert.equal(core.apply_suggestion('hel', 3, 'hello'), 'hello ')
  assert.equal(core.apply_suggestion('say hel world', 7, 'hello'), 'say hello world')
  assert.equal(core.apply_suggestion('say hel', 7, 'hello'), 'say hello ')
})

test('SoftKeyboard 40-emoji categorized catalog matches web/system.ts and accents include extended keys', () => {
  const core = fresh()
  const categories = [
    {
      id: 'smileys', label: 'Smileys', icon: '😀',
      emojis: ['😀', '😂', '😊', '😍', '🥳', '😎', '🤔', '😭', '🤩', '😴'],
    },
    {
      id: 'gestures', label: 'Gestures', icon: '👋',
      emojis: ['👋', '👍', '👎', '👏', '🙌', '🙏', '🤝', '💪', '👌', '🤞'],
    },
    {
      id: 'objects', label: 'Objects', icon: '🚀',
      emojis: ['🚀', '📱', '💻', '🎧', '📷', '☕', '🍕', '🎉', '🎁', '💡'],
    },
    {
      id: 'symbols', label: 'Symbols', icon: '✨',
      emojis: ['💖', '🔥', '✨', '⭐', '✅', '❌', '💯', '⚡', '🔔', '🌈'],
    },
  ]
  assert.equal(core.emoji_count(), 40)
  assert.equal(core.emoji_category_count(), 4)
  assert.equal(core.emoji_categories(), 'smileys|gestures|objects|symbols')
  assert.equal(core.emoji_all(), categories.flatMap(category => category.emojis).join('|'))
  const catalog = JSON.parse(core.emoji_catalog_json())
  assert.deepEqual(catalog, categories)
  assert.equal(core.emoji_catalog(), JSON.stringify(categories))
  for (let cat = 0; cat < 4; cat++) {
    const expected = categories[cat]
    assert.equal(core.emoji_category_size(cat), 10)
    assert.equal(core.emoji_category_id(cat), expected.id)
    assert.equal(core.emoji_category_label(cat), expected.label)
    assert.equal(core.emoji_category_icon(cat), expected.icon)
    assert.equal(core.emoji_category_index(expected.id), cat)
    assert.equal(core.emoji_category_find(expected.id), cat + 1)
    assert.equal(core.emoji_category(expected.id), expected.emojis.join('|'))
    for (let index = 0; index < 10; index++) {
      const flat = cat * 10 + index
      assert.equal(core.emoji(flat), expected.emojis[index])
      assert.equal(core.emoji_at(cat, index), expected.emojis[index])
      assert.equal(core.emoji_by_category(expected.id, index), expected.emojis[index])
      assert.equal(core.emoji_lookup(expected.id, index), expected.emojis[index])
      assert.equal(core.emoji_find(expected.emojis[index]), flat)
    }
  }
  assert.equal(core.emoji_at(4, 0), '')
  assert.equal(core.emoji_at(0, 10), '')
  assert.equal(core.emoji_category('all'), core.emoji_all())
  assert.equal(core.emoji_category('unknown'), '')
  assert.equal(core.emoji_category_index('unknown'), 4)
  assert.ok(core.emoji_find('nope') > 1000)
  assert.equal(core.emoji_find('not-an-emoji'), core.emoji_find('nope'))

  const accentTables = {
    a: ['ä', 'á', 'à', 'â', 'ã', 'å', 'æ'],
    e: ['é', 'è', 'ê', 'ë', 'ē', 'ė', 'ę'],
    i: ['î', 'ï', 'í', 'ì', 'ī', 'į'],
    o: ['ô', 'ö', 'ò', 'ó', 'õ', 'ø', 'œ'],
    u: ['ü', 'û', 'ú', 'ù', 'ū', 'ů'],
    c: ['ç', 'ć', 'č', 'ĉ', 'ċ'],
    n: ['ñ', 'ń', 'ň', 'ņ'],
  }
  const letters = ['a', 'e', 'i', 'o', 'u', 'c', 'n', 's', 'y', 'z']
  assert.equal(core.accent_letters(), letters.join('|'))
  for (const key of letters) {
    const count = core.accent_count(key)
    assert.ok(count >= 4, `${key} needs >=4 accents`)
    assert.equal(core.accent_count(key.toUpperCase()), count)
    const list = core.accents_for(key).split('|')
    assert.equal(list.length, count)
    assert.deepEqual(JSON.parse(core.accents_json(key)), list)
    for (let i = 0; i < count; i++) {
      assert.equal(core.accent_at(key, i), list[i])
      assert.equal(core.accent_for(key, i), list[i])
    }
    if (accentTables[key]) assert.deepEqual(list, accentTables[key])
  }
  assert.equal(core.accents_for('b'), '')
  assert.equal(core.accents_json('b'), '[]')
  assert.equal(core.accent_count('b'), 0)
  assert.equal(core.accent_at('a', 99), '')
  assert.ok(core.accents_for('S').includes('ß'))
  assert.ok(core.accents_for('Y').includes('ý'))
  assert.ok(core.accents_for('z').includes('ž'))
})

test('spacebar caret scrubbing and timing constants match web/system.ts', () => {
  const core = fresh()
  assert.equal(core.long_press_accent_delay_ms(), 400)
  assert.equal(core.long_press_delay_ms(), 400)
  assert.equal(core.backspace_repeat_delay_ms(), 380)
  assert.equal(core.backspace_repeat_interval_ms(), 65)
  assert.equal(core.spacebar_scrub_threshold_px(), 4)
  assert.equal(core.spacebar_scrub_threshold(), 4)
  const cases = [
    [5, 0, 240, 10, 4],
    [5, 48, 240, 10, 4],
    [5, -48, 240, 10, 4],
    [5, 10, 240, 1, 4],
    [5, -1000, 240, 10, 4],
    [0, 500, 240, 10, 4],
    [10, -500, 240, 10, 4],
    [3, 3, 240, 10, 4],
    [3, -3, 240, 10, 4],
    [3, 4, 240, 10, 4],
    [3, 0.5, 0, 10, 4],
    [3, 12, 0, 10, 2],
    [5, 100, 240, 0, 4],
    [-2, 48, 240, 10, 4],
    [20, 48, 240, 10, 4],
    [5, 48, 240, 10, 2],
  ]
  for (const [start, delta, width, max, threshold] of cases) {
    const expected = scrubSpacebarCaretRef(start, delta, width, max, threshold)
    assert.equal(core.scrub_caret(start, delta, width, max), expected, `scrub ${start},${delta},${width},${max}`)
    assert.equal(core.scrub_spacebar(start, delta, width, max), expected)
    assert.equal(core.scrub_spacebar_caret(start, delta, width, max, threshold), expected, `threshold ${threshold}`)
    assert.equal(core.spacebar_scrub_caret(start, delta, width, max, threshold), expected)
  }
  assert.equal(core.scrub_caret(5, 0, 240, 10), 5)
  assert.equal(core.scrub_caret(5, 48, 240, 10), 7)
  assert.equal(core.scrub_caret(5, -48, 240, 10), 3)
  assert.equal(core.scrub_caret(5, 10, 240, 1), 1)
  assert.equal(core.scrub_caret(5, -1000, 240, 10), 0)
  // Calling the 5-arg export with only 4 JS args behaves like the default threshold.
  assert.equal(core.scrub_spacebar_caret(5, 0, 240, 10), 5)
})

// ---- Multi-touch pinch / rotation geometry ---------------------------------

test('pinch geometry computes centroid, distance, scale, angle and rotation matching web/gestures.ts', () => {
  const core = fresh()
  assert.equal(core.pinch_centroid_x(0, 10), 5)
  assert.equal(core.pinch_centroid_y(2, 6), 4)
  assert.equal(core.pinch_distance(0, 0, 3, 4), 5)
  assert.equal(core.point_distance(0, 0, 3, 4), 5)
  close(core.pinch_angle(1, 1, -1, -1), Math.PI / 4, 1e-12)
  close(core.pinch_angle(0, 0, 1, 0), Math.PI, 1e-12)
  close(core.pinch_scale(0, 0, 3, 4, 10), 0.5, 1e-12)
  close(core.pinch_scale(0, 0, 3, 4, 1000), 0.05, 1e-12)
  close(core.pinch_scale_ratio(0, 0, 3, 4, 0), 1, 1e-12)
  close(core.pinch_rotation(0, 0, 1, 1, 0), -Math.PI * 0.75, 1e-12)
  close(core.pinch_rotation_deg(0, 0, 1, 1, 0), -135, 1e-9)
  assert.deepEqual(JSON.parse(core.pinch_centroid(0, 0, 10, 20)), { x: 5, y: 10 })
  assert.deepEqual(JSON.parse(core.touch_centroid(0, 0, 10, 20)), { x: 5, y: 10 })
  // Symmetric pinch points at 30 degrees: distance doubles and rotation is +30deg.
  const angle = Math.PI / 6
  const radius = 50
  const cx = 100, cy = 150
  const p1 = { x: cx + Math.cos(angle) * radius, y: cy + Math.sin(angle) * radius }
  const p2 = { x: cx - Math.cos(angle) * radius, y: cy - Math.sin(angle) * radius }
  const q1 = { x: cx + Math.cos(angle + Math.PI / 6) * radius * 2, y: cy + Math.sin(angle + Math.PI / 6) * radius * 2 }
  const q2 = { x: cx - Math.cos(angle + Math.PI / 6) * radius * 2, y: cy - Math.sin(angle + Math.PI / 6) * radius * 2 }
  const startDist = Math.hypot(p1.x - p2.x, p1.y - p2.y)
  const startAngle = Math.atan2(p1.y - p2.y, p1.x - p2.x)
  const geometry = JSON.parse(core.pinch_geometry(q1.x, q1.y, q2.x, q2.y, startDist, startAngle))
  close(geometry.x, cx, 1e-9)
  close(geometry.y, cy, 1e-9)
  close(geometry.distance, startDist * 2, 1e-9)
  close(geometry.scale, 2, 1e-12)
  close(geometry.angle, angle + Math.PI / 6, 1e-12)
  close(geometry.rotation, Math.PI / 6, 1e-12)
  close(geometry.rotationDeg, 30, 1e-9)
  assert.deepEqual(JSON.parse(core.multi_touch_geometry(q1.x, q1.y, q2.x, q2.y, startDist, startAngle)), geometry)
  close(core.touch_distance(q1.x, q1.y, q2.x, q2.y), startDist * 2, 1e-9)
  close(core.touch_scale(q1.x, q1.y, q2.x, q2.y, startDist), 2, 1e-12)
  close(core.touch_rotation(q1.x, q1.y, q2.x, q2.y, startAngle), Math.PI / 6, 1e-12)
  // Mirror and clamp helpers.
  assert.equal(core.mirror_point_x(20, 100, 300), 180)
  assert.equal(core.mirror_point_x(0, 100, 150), 150)
  assert.equal(core.mirror_point_y(500, 100, 300), 0)
  const points = JSON.parse(core.pinch_points(100, 100, 50, 0, 320, 640))
  assert.deepEqual(points, [{ x: 150, y: 100 }, { x: 50, y: 100 }])
  const clamped = JSON.parse(core.pinch_points(5, 5, 50, 0, 320, 640))
  assert.deepEqual(clamped, [{ x: 55, y: 5 }, { x: 0, y: 5 }])
})

test('compute_pinch_sequence matches programmatic pinch interpolation and clamping', () => {
  const core = fresh()
  const options = [
    { scale: 2, center: { x: 160, y: 320 }, display: { px: 320, py: 640 }, steps: 6, rotationDeg: 30 },
    { scale: 0.5, center: { x: 50, y: 50 }, display: { px: 320, py: 640 }, steps: 4, rotationDeg: -45 },
    { scale: 10, center: { x: 160, y: 320 }, display: { px: 320, py: 640 }, steps: 3 },
    { scale: 0.01, center: { x: 100, y: 100 }, display: { px: 320, py: 640 }, steps: 80, rotationDeg: 360 },
  ]
  for (const opts of options) {
    const expected = computePinchSequenceRef(opts)
    const got = JSON.parse(core.compute_pinch_sequence(
      opts.scale, opts.center.x, opts.center.y,
      opts.display.px, opts.display.py,
      opts.steps ?? 12, opts.rotationDeg ?? 0,
    ))
    assert.equal(got.length, expected.length)
    for (let i = 0; i < got.length; i++) {
      close(got[i].t, expected[i].t, 1e-12)
      close(got[i].scale, expected[i].scale, 1e-12)
      close(got[i].rotation, expected[i].rotation, 1e-12)
      close(got[i].p1.x, expected[i].p1.x, 1e-9)
      close(got[i].p1.y, expected[i].p1.y, 1e-9)
      close(got[i].p2.x, expected[i].p2.x, 1e-9)
      close(got[i].p2.y, expected[i].p2.y, 1e-9)
    }
  }
  close(JSON.parse(core.compute_pinch_sequence(2, 160, 320, 320, 640, 4, 90)).at(-1).scale, 2, 1e-9)
})
