import { invokeGuestBlock, retainGuestBlock } from './services.mjs'

const APPLE_EPOCH_SEC = 978307200
const EARTH_RADIUS_M = 6371000

const CL_AUTH_NOT_DETERMINED = 0
const CL_AUTH_RESTRICTED = 1
const CL_AUTH_DENIED = 2
const CL_AUTH_AUTHORIZED_ALWAYS = 3
const CL_AUTH_AUTHORIZED_WHEN_IN_USE = 4

const CL_ERROR_DOMAIN = 'kCLErrorDomain'
const CL_ERROR_DENIED = 1
const CL_ERROR_GEOCODE_NO_RESULT = 8

const LOCATION_CLASSES = new Set([
  'CLLocationManager',
  'CLLocation',
  'CLGeocoder',
  'CLPlacemark',
  'CLHeading',
  'CLRegion',
  'CLCircularRegion',
  'MKPlacemark',
])

export const LOCATION_PRESETS = Object.freeze({
  cupertino: Object.freeze({
    latitude: 37.3346,
    longitude: -122.0090,
    altitude: 72,
    horizontalAccuracy: 5,
    verticalAccuracy: 5,
    speed: 0,
    course: -1,
    name: 'Apple Park',
    thoroughfare: 'One Apple Park Way',
    subThoroughfare: '1',
    locality: 'Cupertino',
    subLocality: 'Cupertino',
    administrativeArea: 'CA',
    subAdministrativeArea: 'Santa Clara County',
    postalCode: '95014',
    country: 'United States',
    ISOcountryCode: 'US',
    timeZone: 'America/Los_Angeles',
  }),
  san_francisco: Object.freeze({
    latitude: 37.7749,
    longitude: -122.4194,
    altitude: 16,
    horizontalAccuracy: 5,
    verticalAccuracy: 5,
    speed: 0,
    course: -1,
    name: 'San Francisco',
    thoroughfare: 'Market St',
    subThoroughfare: '1',
    locality: 'San Francisco',
    subLocality: 'Civic Center',
    administrativeArea: 'CA',
    subAdministrativeArea: 'San Francisco County',
    postalCode: '94102',
    country: 'United States',
    ISOcountryCode: 'US',
    timeZone: 'America/Los_Angeles',
  }),
  new_york: Object.freeze({
    latitude: 40.7128,
    longitude: -74.0060,
    altitude: 10,
    horizontalAccuracy: 5,
    verticalAccuracy: 5,
    speed: 0,
    course: -1,
    name: 'New York',
    thoroughfare: 'Broadway',
    subThoroughfare: '250',
    locality: 'New York',
    subLocality: 'Manhattan',
    administrativeArea: 'NY',
    subAdministrativeArea: 'New York County',
    postalCode: '10007',
    country: 'United States',
    ISOcountryCode: 'US',
    timeZone: 'America/New_York',
  }),
  london: Object.freeze({
    latitude: 51.5074,
    longitude: -0.1278,
    altitude: 11,
    horizontalAccuracy: 5,
    verticalAccuracy: 5,
    speed: 0,
    course: -1,
    name: 'London',
    thoroughfare: 'Whitehall',
    subThoroughfare: '10',
    locality: 'London',
    subLocality: 'Westminster',
    administrativeArea: 'England',
    subAdministrativeArea: 'Greater London',
    postalCode: 'SW1A 2AA',
    country: 'United Kingdom',
    ISOcountryCode: 'GB',
    timeZone: 'Europe/London',
  }),
  tokyo: Object.freeze({
    latitude: 35.6762,
    longitude: 139.6503,
    altitude: 40,
    horizontalAccuracy: 5,
    verticalAccuracy: 5,
    speed: 0,
    course: -1,
    name: 'Tokyo',
    thoroughfare: 'Marunouchi',
    subThoroughfare: '1',
    locality: 'Tokyo',
    subLocality: 'Chiyoda',
    administrativeArea: 'Tokyo',
    subAdministrativeArea: 'Tokyo',
    postalCode: '100-0005',
    country: 'Japan',
    ISOcountryCode: 'JP',
    timeZone: 'Asia/Tokyo',
  }),
})

export const locationHostNames = new Set([
  '_CLLocationCoordinate2DMake',
  '_CLLocationCoordinate2DIsValid',
  '_MKCoordinateSpanMake',
  '_MKCoordinateRegionMake',
  '_MKCoordinateRegionMakeWithDistance',
  '_MKMapPointForCoordinate',
  '_MKMetersBetweenMapPoints',
])

export function isLocationClass(name) {
  return LOCATION_CLASSES.has(name)
}

function nowRefSec() {
  return Date.now() / 1000 - APPLE_EPOCH_SEC
}

function isValidCoordinate(lat, lon) {
  return (
    typeof lat === 'number' &&
    typeof lon === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180
  )
}

export function haversineMeters(lat1, lon1, lat2, lon2) {
  const aLat = Number(lat1), aLon = Number(lon1)
  const bLat = Number(lat2), bLon = Number(lon2)
  if (!Number.isFinite(aLat) || !Number.isFinite(aLon) || !Number.isFinite(bLat) || !Number.isFinite(bLon)) {
    return NaN
  }
  const toRad = deg => (deg * Math.PI) / 180
  const phi1 = toRad(aLat)
  const phi2 = toRad(bLat)
  const dPhi = toRad(bLat - aLat)
  const dLambda = toRad(bLon - aLon)
  const sinDPhi = Math.sin(dPhi / 2)
  const sinDLambda = Math.sin(dLambda / 2)
  const a = sinDPhi * sinDPhi + Math.cos(phi1) * Math.cos(phi2) * sinDLambda * sinDLambda
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)))
  return EARTH_RADIUS_M * c
}

function normalizePresetKey(raw) {
  return String(raw).trim().toLowerCase().replace(/[\s-]+/g, '_')
}

function normalizeLocationInput(loc) {
  if (typeof loc === 'string') {
    const key = normalizePresetKey(loc)
    const preset = LOCATION_PRESETS[key]
    if (!preset) throw new RangeError('Unknown location preset: ' + loc)
    return { ...preset, timestamp: nowRefSec() }
  }
  if (!loc || typeof loc !== 'object') {
    throw new RangeError('Invalid simulated location')
  }
  const latitude = Number(loc.latitude ?? loc.lat)
  const longitude = Number(loc.longitude ?? loc.lon ?? loc.lng)
  if (!isValidCoordinate(latitude, longitude)) {
    throw new RangeError(`Invalid coordinates: (${latitude}, ${longitude})`)
  }
  return {
    latitude,
    longitude,
    altitude: typeof loc.altitude === 'number' && Number.isFinite(loc.altitude) ? loc.altitude : 0,
    horizontalAccuracy: typeof loc.horizontalAccuracy === 'number' && Number.isFinite(loc.horizontalAccuracy) ? loc.horizontalAccuracy : 5,
    verticalAccuracy: typeof loc.verticalAccuracy === 'number' && Number.isFinite(loc.verticalAccuracy) ? loc.verticalAccuracy : 5,
    speed: typeof loc.speed === 'number' && Number.isFinite(loc.speed) ? loc.speed : 0,
    course: typeof loc.course === 'number' && Number.isFinite(loc.course) ? loc.course : -1,
    timestamp: typeof loc.timestamp === 'number' && Number.isFinite(loc.timestamp) ? loc.timestamp : nowRefSec(),
    name: loc.name ?? null,
    thoroughfare: loc.thoroughfare ?? null,
    subThoroughfare: loc.subThoroughfare ?? null,
    locality: loc.locality ?? null,
    subLocality: loc.subLocality ?? null,
    administrativeArea: loc.administrativeArea ?? null,
    subAdministrativeArea: loc.subAdministrativeArea ?? null,
    postalCode: loc.postalCode ?? null,
    country: loc.country ?? null,
    ISOcountryCode: loc.ISOcountryCode ?? null,
    timeZone: loc.timeZone ?? null,
  }
}

function permissionToAuthStatus(perm) {
  if (perm === undefined || perm === null) return null
  if (typeof perm === 'number' && Number.isInteger(perm) && perm >= 0 && perm <= 4) return perm
  const s = String(perm).trim().toLowerCase()
  if (s === 'granted' || s === 'wheninuse' || s === 'authorizedwheninuse') return CL_AUTH_AUTHORIZED_WHEN_IN_USE
  if (s === 'always' || s === 'authorizedalways') return CL_AUTH_AUTHORIZED_ALWAYS
  if (s === 'denied') return CL_AUTH_DENIED
  if (s === 'restricted') return CL_AUTH_RESTRICTED
  if (s === 'notdetermined' || s === 'ask') return CL_AUTH_NOT_DETERMINED
  return null
}

function ensureLocationState(g) {
  if (!g._locationState) {
    const initial = normalizeLocationInput(g.options?.location ?? LOCATION_PRESETS.cupertino)
    const permStatus = permissionToAuthStatus(g.options?.permissions?.location)
    g._locationState = {
      current: initial,
      heading: {
        magneticHeading: 0,
        trueHeading: 0,
        headingAccuracy: 5,
        x: 0,
        y: -1,
        z: 0,
        timestamp: nowRefSec(),
      },
      managers: new Set(),
      authStatus: permStatus ?? CL_AUTH_NOT_DETERMINED,
      requestedStatus: null,
      accuracyAuthorization: g.options?.locationAccuracyAuthorization ?? 0,
    }
  }
  return g._locationState
}

function currentAuthStatus(g, state) {
  const perm = g.options?.permissions?.location
  const mapped = permissionToAuthStatus(perm)
  if (mapped === CL_AUTH_DENIED || mapped === CL_AUTH_RESTRICTED) return mapped
  if (state.requestedStatus !== null) return state.requestedStatus
  if (mapped !== null) return mapped
  return state.authStatus
}

function notifyDelegate(g, delegate, selector, ...args) {
  if (!delegate) return false
  let method
  try {
    const cls = g.ptr(delegate)
    if (cls && typeof g.method === 'function') method = g.method(cls, selector)
  } catch { method = undefined }
  if (!method?.imp) return false
  const selPtr = method.sel || (typeof g.cstring === 'function' ? g.cstring(selector) : 0)
  const regs = { 0: delegate, 1: selPtr, 21: 0 }
  for (let i = 0; i < args.length; i++) regs[2 + i] = args[i]
  g.call(method.imp, regs)
  return true
}

function makeLocationObject(g, loc) {
  return g.object('CLLocation', {
    latitude: loc.latitude,
    longitude: loc.longitude,
    altitude: loc.altitude ?? 0,
    horizontalAccuracy: loc.horizontalAccuracy ?? 5,
    verticalAccuracy: loc.verticalAccuracy ?? 5,
    speed: loc.speed ?? -1,
    course: loc.course ?? -1,
    timestamp: loc.timestamp ?? nowRefSec(),
  })
}

function makeHeadingObject(g, heading) {
  return g.object('CLHeading', {
    magneticHeading: heading.magneticHeading ?? 0,
    trueHeading: heading.trueHeading ?? 0,
    headingAccuracy: heading.headingAccuracy ?? 5,
    x: heading.x ?? 0,
    y: heading.y ?? -1,
    z: heading.z ?? 0,
    timestamp: heading.timestamp ?? nowRefSec(),
  })
}

function makeLocationError(g, code, description) {
  return g.object('NSError', { domain: CL_ERROR_DOMAIN, code, description })
}

function queueLocationDelivery(g, mgr, loc) {
  if (!mgr.delegate) return
  const snapshot = { ...loc, timestamp: loc.timestamp ?? nowRefSec() }
  mgr.lastDelivered = { latitude: snapshot.latitude, longitude: snapshot.longitude }
  g.workQueue.push(() => {
    if (!mgr.delegate) return
    const locObj = makeLocationObject(g, snapshot)
    const arrObj = g.object('NSArray', [locObj])
    notifyDelegate(g, mgr.delegate, 'locationManager:didUpdateLocations:', mgr.obj, arrObj)
  })
}

function queueAuthorizationDelivery(g, mgr, status) {
  if (!mgr.delegate) return
  g.workQueue.push(() => {
    if (!mgr.delegate) return
    notifyDelegate(g, mgr.delegate, 'locationManagerDidChangeAuthorization:', mgr.obj)
    notifyDelegate(g, mgr.delegate, 'locationManager:didChangeAuthorizationStatus:', mgr.obj, status)
  })
}

function queueErrorDelivery(g, mgr, code, description) {
  if (!mgr.delegate) return
  g.workQueue.push(() => {
    if (!mgr.delegate) return
    const err = makeLocationError(g, code, description)
    notifyDelegate(g, mgr.delegate, 'locationManager:didFailWithError:', mgr.obj, err)
  })
}

function initManager(g, obj) {
  const state = ensureLocationState(g)
  const mgr = {
    obj,
    delegate: 0,
    desiredAccuracy: -1, // kCLLocationAccuracyBest
    distanceFilter: -1,  // kCLDistanceFilterNone
    headingFilter: 1,
    allowsBackgroundLocationUpdates: false,
    pausesLocationUpdatesAutomatically: true,
    updatingLocation: false,
    updatingHeading: false,
    lastDelivered: null,
  }
  const rec = g.objects.get(obj)
  if (rec) rec.value = mgr
  state.managers.add(mgr)
  return mgr
}

function ensureManager(g, obj) {
  const rec = g.objects.get(obj)
  if (rec?.value && typeof rec.value === 'object' && rec.value.obj === obj) {
    return rec.value
  }
  return initManager(g, obj)
}

function requestAuthorization(g, mgr, targetStatus) {
  const state = ensureLocationState(g)
  const perm = g.options?.permissions?.location
  const mapped = permissionToAuthStatus(perm)

  if (mapped === CL_AUTH_DENIED || mapped === CL_AUTH_RESTRICTED) {
    state.authStatus = mapped
    state.requestedStatus = mapped
    queueAuthorizationDelivery(g, mgr, mapped)
    return
  }

  if (perm === 'ask' && typeof g.options?.permission === 'function') {
    g.options.permission('location')
    return
  }

  state.authStatus = targetStatus
  state.requestedStatus = targetStatus
  g.info?.('location.authorization', { status: targetStatus })
  queueAuthorizationDelivery(g, mgr, targetStatus)

  if (mgr.updatingLocation) {
    queueLocationDelivery(g, mgr, state.current)
  }
}

export function setSimulatedLocation(g, loc) {
  const state = ensureLocationState(g)
  const next = normalizeLocationInput(loc)
  state.current = next
  g.info?.('location.update', { latitude: next.latitude, longitude: next.longitude })

  const status = currentAuthStatus(g, state)
  if (status === CL_AUTH_DENIED || status === CL_AUTH_RESTRICTED) {
    return next
  }

  for (const mgr of state.managers) {
    if (!mgr.updatingLocation) continue
    if (mgr.distanceFilter > 0 && mgr.lastDelivered) {
      const moved = haversineMeters(
        mgr.lastDelivered.latitude,
        mgr.lastDelivered.longitude,
        next.latitude,
        next.longitude
      )
      if (moved < mgr.distanceFilter) continue
    }
    queueLocationDelivery(g, mgr, next)
  }
  return next
}

// --- Geocoding Helpers ---

const PRESET_ALIASES = {
  cupertino: ['cupertino', 'apple park', 'apple', '95014', 'one apple park way', 'santa clara'],
  san_francisco: ['san francisco', 'sf', '94102', 'market st', 'golden gate'],
  new_york: ['new york', 'nyc', 'manhattan', '10007', 'broadway', 'ny'],
  london: ['london', 'uk', 'united kingdom', 'westminster', 'sw1a', 'england', 'gb'],
  tokyo: ['tokyo', 'japan', 'chiyoda', 'marunouchi', '100-0005', 'jp'],
}

function findNearestPreset(lat, lon, maxMeters = 50000) {
  let best = null
  let bestDist = Infinity
  for (const preset of Object.values(LOCATION_PRESETS)) {
    const d = haversineMeters(lat, lon, preset.latitude, preset.longitude)
    if (d < bestDist) {
      bestDist = d
      best = preset
    }
  }
  return bestDist <= maxMeters ? best : null
}

function buildPlacemarkForLocation(loc) {
  const preset = findNearestPreset(loc.latitude, loc.longitude)
  if (preset) {
    return {
      name: preset.name,
      thoroughfare: preset.thoroughfare,
      subThoroughfare: preset.subThoroughfare,
      locality: preset.locality,
      subLocality: preset.subLocality,
      administrativeArea: preset.administrativeArea,
      subAdministrativeArea: preset.subAdministrativeArea,
      postalCode: preset.postalCode,
      country: preset.country,
      ISOcountryCode: preset.ISOcountryCode,
      timeZone: preset.timeZone,
      latitude: loc.latitude,
      longitude: loc.longitude,
      altitude: loc.altitude ?? preset.altitude,
    }
  }
  return {
    name: `${loc.latitude.toFixed(4)}, ${loc.longitude.toFixed(4)}`,
    thoroughfare: null,
    subThoroughfare: null,
    locality: 'Simulated City',
    subLocality: null,
    administrativeArea: 'Simulated Region',
    subAdministrativeArea: null,
    postalCode: '00000',
    country: 'Simulated Country',
    ISOcountryCode: 'US',
    timeZone: 'UTC',
    latitude: loc.latitude,
    longitude: loc.longitude,
    altitude: loc.altitude ?? 0,
  }
}

function matchAddressString(address) {
  if (typeof address !== 'string') return null
  const trimmed = address.trim()
  if (!trimmed) return null

  // Direct "lat, lon" coordinate string support
  const coordMatch = /^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/.exec(trimmed)
  if (coordMatch) {
    const lat = Number(coordMatch[1])
    const lon = Number(coordMatch[2])
    if (isValidCoordinate(lat, lon)) {
      return buildPlacemarkForLocation({ latitude: lat, longitude: lon, altitude: 0 })
    }
    return null
  }

  const lower = trimmed.toLowerCase()
  for (const [key, aliases] of Object.entries(PRESET_ALIASES)) {
    for (const alias of aliases) {
      if (lower.includes(alias)) {
        const preset = LOCATION_PRESETS[key]
        return { ...preset }
      }
    }
  }
  return null
}

function makePlacemarkObject(g, pm, existingLocObj = 0) {
  const locObj = existingLocObj || makeLocationObject(g, {
    latitude: pm.latitude,
    longitude: pm.longitude,
    altitude: pm.altitude ?? 0,
    horizontalAccuracy: 5,
    verticalAccuracy: 5,
    speed: -1,
    course: -1,
    timestamp: nowRefSec(),
  })
  return g.object('CLPlacemark', { ...pm, locationObj: locObj })
}

// --- C & MapKit Coordinate Imports ---

// MapKit Mercator projection constants (2^28 world size in MapKit)
const MK_WORLD_SIZE = 268435456.0 // 2^28

function mapPointForCoordinate(lat, lon) {
  const x = ((lon + 180.0) / 360.0) * MK_WORLD_SIZE
  const sinLat = Math.sin((lat * Math.PI) / 180.0)
  const clamped = Math.max(-0.9999999, Math.min(0.9999999, sinLat))
  const y = (0.5 - Math.log((1 + clamped) / (1 - clamped)) / (4 * Math.PI)) * MK_WORLD_SIZE
  return { x, y }
}

function coordinateForMapPoint(x, y) {
  const lon = (x / MK_WORLD_SIZE) * 360.0 - 180.0
  const n = Math.PI - (2 * Math.PI * y) / MK_WORLD_SIZE
  const lat = (180.0 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)))
  return { lat, lon }
}

export function locationImport(g, name) {
  switch (name) {
    case '_CLLocationCoordinate2DMake': {
      const lat = g.double(0)
      const lon = g.double(1)
      g.double(0, lat)
      g.double(1, lon)
      return true
    }
    case '_CLLocationCoordinate2DIsValid': {
      const lat = g.double(0)
      const lon = g.double(1)
      g.ret(isValidCoordinate(lat, lon) ? 1 : 0)
      return true
    }
    case '_MKCoordinateSpanMake': {
      const latDelta = g.double(0)
      const lonDelta = g.double(1)
      g.double(0, latDelta)
      g.double(1, lonDelta)
      return true
    }
    case '_MKCoordinateRegionMake': {
      const lat = g.double(0), lon = g.double(1)
      const latDelta = g.double(2), lonDelta = g.double(3)
      g.double(0, lat)
      g.double(1, lon)
      g.double(2, latDelta)
      g.double(3, lonDelta)
      return true
    }
    case '_MKCoordinateRegionMakeWithDistance': {
      const lat = g.double(0), lon = g.double(1)
      const latMeters = g.double(2), lonMeters = g.double(3)
      const metersPerLatDeg = (Math.PI / 180) * EARTH_RADIUS_M
      const cosLat = Math.max(0.0001, Math.cos((lat * Math.PI) / 180))
      const latDelta = latMeters / metersPerLatDeg
      const lonDelta = lonMeters / (metersPerLatDeg * cosLat)
      g.double(0, lat)
      g.double(1, lon)
      g.double(2, latDelta)
      g.double(3, lonDelta)
      return true
    }
    case '_MKMapPointForCoordinate': {
      const pt = mapPointForCoordinate(g.double(0), g.double(1))
      g.double(0, pt.x)
      g.double(1, pt.y)
      return true
    }
    case '_MKMetersBetweenMapPoints': {
      const c1 = coordinateForMapPoint(g.double(0), g.double(1))
      const c2 = coordinateForMapPoint(g.double(2), g.double(3))
      g.double(0, haversineMeters(c1.lat, c1.lon, c2.lat, c2.lon))
      return true
    }
    default:
      return false
  }
}

// --- Objective-C Message Dispatcher ---

export function locationMessage(g, obj, nameOrSelector, maybeSelector) {
  const hasName = typeof maybeSelector === 'string'
  const name = hasName ? nameOrSelector : g.objName(obj)
  const selector = hasName ? maybeSelector : nameOrSelector
  if (!LOCATION_CLASSES.has(name)) return false

  if (selector === 'alloc') {
    g.ret(g.object(name, null, obj))
    return true
  }

  // --- CLLocationManager ---
  if (name === 'CLLocationManager') {
    if (selector === 'new') {
      const inst = g.object('CLLocationManager', null, obj)
      initManager(g, inst)
      g.ret(inst)
      return true
    }
    if (selector === 'init') {
      initManager(g, obj)
      g.ret(obj)
      return true
    }
    if (selector === 'locationServicesEnabled') {
      g.ret(g.options?.locationServicesEnabled === false ? 0 : 1)
      return true
    }
    if (selector === 'headingAvailable' || selector === 'significantLocationChangeMonitoringAvailable') {
      g.ret(1)
      return true
    }
    if (selector === 'authorizationStatus') {
      const state = ensureLocationState(g)
      g.ret(currentAuthStatus(g, state))
      return true
    }
    if (selector === 'dealloc') {
      const rec = g.objects.get(obj)?.value
      if (rec && g._locationState) g._locationState.managers.delete(rec)
      return true
    }

    const state = ensureLocationState(g)
    const mgr = ensureManager(g, obj)
    switch (selector) {
      case 'accuracyAuthorization':
        g.ret(state.accuracyAuthorization ?? 0)
        return true
      case 'delegate':
        g.ret(mgr.delegate || 0)
        return true
      case 'setDelegate:':
        mgr.delegate = g.x(2) || 0
        return true
      case 'desiredAccuracy':
        g.double(0, mgr.desiredAccuracy)
        return true
      case 'setDesiredAccuracy:':
        mgr.desiredAccuracy = g.double(0)
        return true
      case 'distanceFilter':
        g.double(0, mgr.distanceFilter)
        return true
      case 'setDistanceFilter:':
        mgr.distanceFilter = g.double(0)
        return true
      case 'headingFilter':
        g.double(0, mgr.headingFilter)
        return true
      case 'setHeadingFilter:':
        mgr.headingFilter = g.double(0)
        return true
      case 'allowsBackgroundLocationUpdates':
        g.ret(mgr.allowsBackgroundLocationUpdates ? 1 : 0)
        return true
      case 'setAllowsBackgroundLocationUpdates:':
        mgr.allowsBackgroundLocationUpdates = Boolean(g.x(2))
        return true
      case 'pausesLocationUpdatesAutomatically':
        g.ret(mgr.pausesLocationUpdatesAutomatically ? 1 : 0)
        return true
      case 'setPausesLocationUpdatesAutomatically:':
        mgr.pausesLocationUpdatesAutomatically = Boolean(g.x(2))
        return true
      case 'requestWhenInUseAuthorization':
        requestAuthorization(g, mgr, CL_AUTH_AUTHORIZED_WHEN_IN_USE)
        return true
      case 'requestAlwaysAuthorization':
        requestAuthorization(g, mgr, CL_AUTH_AUTHORIZED_ALWAYS)
        return true
      case 'startUpdatingLocation': {
        mgr.updatingLocation = true
        const status = currentAuthStatus(g, state)
        if (status === CL_AUTH_DENIED || status === CL_AUTH_RESTRICTED) {
          queueErrorDelivery(g, mgr, CL_ERROR_DENIED, 'Location services denied.')
        } else if (status === CL_AUTH_AUTHORIZED_WHEN_IN_USE || status === CL_AUTH_AUTHORIZED_ALWAYS) {
          queueLocationDelivery(g, mgr, state.current)
        }
        return true
      }
      case 'stopUpdatingLocation':
        mgr.updatingLocation = false
        return true
      case 'requestLocation': {
        const status = currentAuthStatus(g, state)
        if (status === CL_AUTH_DENIED || status === CL_AUTH_RESTRICTED) {
          queueErrorDelivery(g, mgr, CL_ERROR_DENIED, 'Location services denied.')
        } else {
          queueLocationDelivery(g, mgr, state.current)
        }
        return true
      }
      case 'location': {
        const status = currentAuthStatus(g, state)
        if (status === CL_AUTH_DENIED || status === CL_AUTH_RESTRICTED) {
          g.ret(0)
        } else {
          g.ret(makeLocationObject(g, state.current))
        }
        return true
      }
      case 'startUpdatingHeading':
        mgr.updatingHeading = true
        if (mgr.delegate) {
          g.workQueue.push(() => {
            if (!mgr.delegate || !mgr.updatingHeading) return
            const hObj = makeHeadingObject(g, state.heading)
            notifyDelegate(g, mgr.delegate, 'locationManager:didUpdateHeading:', mgr.obj, hObj)
          })
        }
        return true
      case 'stopUpdatingHeading':
        mgr.updatingHeading = false
        return true
      case 'heading':
        g.ret(makeHeadingObject(g, state.heading))
        return true
      default:
        return false
    }
  }

  // --- CLLocation ---
  if (name === 'CLLocation') {
    if (selector === 'new' || selector === 'init') {
      const val = {
        latitude: 0, longitude: 0, altitude: 0,
        horizontalAccuracy: 0, verticalAccuracy: -1,
        speed: -1, course: -1, timestamp: nowRefSec(),
      }
      if (selector === 'new') {
        g.ret(g.object('CLLocation', val, obj))
      } else {
        const rec = g.objects.get(obj)
        if (rec) rec.value = val
        g.ret(obj)
      }
      return true
    }
    if (selector === 'initWithLatitude:longitude:') {
      const rec = g.objects.get(obj)
      if (rec) {
        rec.value = {
          latitude: g.double(0),
          longitude: g.double(1),
          altitude: 0,
          horizontalAccuracy: 0,
          verticalAccuracy: -1,
          speed: -1,
          course: -1,
          timestamp: nowRefSec(),
        }
      }
      g.ret(obj)
      return true
    }
    if (selector === 'initWithCoordinate:altitude:horizontalAccuracy:verticalAccuracy:timestamp:') {
      const tsPtr = g.x(2)
      const tsVal = tsPtr ? g.objects.get(tsPtr)?.value : undefined
      const rec = g.objects.get(obj)
      if (rec) {
        rec.value = {
          latitude: g.double(0),
          longitude: g.double(1),
          altitude: g.double(2),
          horizontalAccuracy: g.double(3),
          verticalAccuracy: g.double(4),
          speed: -1,
          course: -1,
          timestamp: typeof tsVal === 'number' && Number.isFinite(tsVal) ? tsVal : nowRefSec(),
        }
      }
      g.ret(obj)
      return true
    }
    if (selector === 'initWithCoordinate:altitude:horizontalAccuracy:verticalAccuracy:course:speed:timestamp:') {
      const tsPtr = g.x(2)
      const tsVal = tsPtr ? g.objects.get(tsPtr)?.value : undefined
      const rec = g.objects.get(obj)
      if (rec) {
        rec.value = {
          latitude: g.double(0),
          longitude: g.double(1),
          altitude: g.double(2),
          horizontalAccuracy: g.double(3),
          verticalAccuracy: g.double(4),
          course: g.double(5),
          speed: g.double(6),
          timestamp: typeof tsVal === 'number' && Number.isFinite(tsVal) ? tsVal : nowRefSec(),
        }
      }
      g.ret(obj)
      return true
    }

    const loc = g.objects.get(obj)?.value || {
      latitude: 0, longitude: 0, altitude: 0,
      horizontalAccuracy: 0, verticalAccuracy: -1,
      speed: -1, course: -1, timestamp: nowRefSec(),
    }
    switch (selector) {
      case 'coordinate':
        g.double(0, Number(loc.latitude) || 0)
        g.double(1, Number(loc.longitude) || 0)
        return true
      case 'altitude':
        g.double(0, Number(loc.altitude) || 0)
        return true
      case 'horizontalAccuracy':
        g.double(0, Number(loc.horizontalAccuracy ?? 0))
        return true
      case 'verticalAccuracy':
        g.double(0, Number(loc.verticalAccuracy ?? -1))
        return true
      case 'speed':
        g.double(0, Number(loc.speed ?? -1))
        return true
      case 'course':
        g.double(0, Number(loc.course ?? -1))
        return true
      case 'timestamp':
        g.ret(g.object('NSDate', typeof loc.timestamp === 'number' ? loc.timestamp : nowRefSec()))
        return true
      case 'distanceFromLocation:': {
        const other = g.objects.get(g.x(2))?.value
        if (!other || typeof other !== 'object') {
          g.double(0, NaN)
        } else {
          g.double(0, haversineMeters(loc.latitude, loc.longitude, other.latitude, other.longitude))
        }
        return true
      }
      case 'description': {
        const latNum = Number(loc.latitude) || 0
        const lonNum = Number(loc.longitude) || 0
        const lat = latNum.toFixed(8)
        const lon = lonNum.toFixed(8)
        const acc = (Number(loc.horizontalAccuracy) || 0).toFixed(2)
        g.ret(g.object('NSString', `<${latNum >= 0 ? '+' : ''}${lat},${lonNum >= 0 ? '+' : ''}${lon}> +/- ${acc}m`))
        return true
      }
      default:
        return false
    }
  }

  // --- CLHeading ---
  if (name === 'CLHeading') {
    const h = g.objects.get(obj)?.value || {
      magneticHeading: 0, trueHeading: 0, headingAccuracy: 5, x: 0, y: -1, z: 0, timestamp: nowRefSec(),
    }
    switch (selector) {
      case 'magneticHeading': g.double(0, h.magneticHeading ?? 0); return true
      case 'trueHeading': g.double(0, h.trueHeading ?? 0); return true
      case 'headingAccuracy': g.double(0, h.headingAccuracy ?? 5); return true
      case 'x': g.double(0, h.x ?? 0); return true
      case 'y': g.double(0, h.y ?? -1); return true
      case 'z': g.double(0, h.z ?? 0); return true
      case 'timestamp': g.ret(g.object('NSDate', h.timestamp ?? nowRefSec())); return true
      default: return false
    }
  }

  // --- CLGeocoder ---
  if (name === 'CLGeocoder') {
    if (selector === 'new' || selector === 'init') {
      const val = { geocoding: false, cancelled: false }
      if (selector === 'new') {
        g.ret(g.object('CLGeocoder', val, obj))
      } else {
        const rec = g.objects.get(obj)
        if (rec) rec.value = val
        g.ret(obj)
      }
      return true
    }
    const geo = g.objects.get(obj)?.value || { geocoding: false, cancelled: false }
    switch (selector) {
      case 'isGeocoding':
        g.ret(geo.geocoding ? 1 : 0)
        return true
      case 'cancelGeocode':
        geo.geocoding = false
        geo.cancelled = true
        return true
      case 'reverseGeocodeLocation:completionHandler:':
      case 'reverseGeocodeLocation:preferredLocale:completionHandler:': {
        const locPtr = g.x(2)
        const locVal = locPtr ? g.objects.get(locPtr)?.value : null
        const blockReg = selector === 'reverseGeocodeLocation:preferredLocale:completionHandler:' ? 4 : 3
        const block = retainGuestBlock(g, g.x(blockReg))
        geo.geocoding = true
        geo.cancelled = false
        g.workQueue.push(() => {
          geo.geocoding = false
          if (geo.cancelled || !block) return
          if (!locVal || !isValidCoordinate(locVal.latitude, locVal.longitude)) {
            const err = makeLocationError(g, CL_ERROR_GEOCODE_NO_RESULT, 'Reverse geocode found no result.')
            invokeGuestBlock(g, block, 0, err)
            return
          }
          const pm = buildPlacemarkForLocation(locVal)
          const pmObj = makePlacemarkObject(g, pm, locPtr)
          invokeGuestBlock(g, block, g.object('NSArray', [pmObj]), 0)
        })
        return true
      }
      case 'geocodeAddressString:completionHandler:':
      case 'geocodeAddressString:inRegion:completionHandler:':
      case 'geocodeAddressString:inRegion:preferredLocale:completionHandler:': {
        const addrPtr = g.x(2)
        const addrStr = addrPtr ? g.objects.get(addrPtr)?.value : ''
        const blockReg = selector === 'geocodeAddressString:completionHandler:'
          ? 3
          : selector === 'geocodeAddressString:inRegion:completionHandler:'
            ? 4
            : 5
        const block = retainGuestBlock(g, g.x(blockReg))
        geo.geocoding = true
        geo.cancelled = false
        g.workQueue.push(() => {
          geo.geocoding = false
          if (geo.cancelled || !block) return
          const matched = matchAddressString(addrStr)
          if (!matched) {
            const err = makeLocationError(g, CL_ERROR_GEOCODE_NO_RESULT, 'Geocode found no result.')
            invokeGuestBlock(g, block, 0, err)
            return
          }
          const pmObj = makePlacemarkObject(g, matched)
          invokeGuestBlock(g, block, g.object('NSArray', [pmObj]), 0)
        })
        return true
      }
      default:
        return false
    }
  }

  // --- CLPlacemark & MKPlacemark ---
  if (name === 'CLPlacemark' || name === 'MKPlacemark') {
    if (name === 'MKPlacemark' && selector === 'initWithCoordinate:') {
      const lat = g.double(0), lon = g.double(1)
      const pm = buildPlacemarkForLocation({ latitude: lat, longitude: lon, altitude: 0 })
      const rec = g.objects.get(obj)
      if (rec) rec.value = { ...pm, locationObj: makeLocationObject(g, { latitude: lat, longitude: lon, altitude: 0 }) }
      g.ret(obj)
      return true
    }
    const pm = g.objects.get(obj)?.value || {}
    switch (selector) {
      case 'name': g.ret(pm.name ? g.object('NSString', pm.name) : 0); return true
      case 'thoroughfare': g.ret(pm.thoroughfare ? g.object('NSString', pm.thoroughfare) : 0); return true
      case 'subThoroughfare': g.ret(pm.subThoroughfare ? g.object('NSString', pm.subThoroughfare) : 0); return true
      case 'locality': g.ret(pm.locality ? g.object('NSString', pm.locality) : 0); return true
      case 'subLocality': g.ret(pm.subLocality ? g.object('NSString', pm.subLocality) : 0); return true
      case 'administrativeArea': g.ret(pm.administrativeArea ? g.object('NSString', pm.administrativeArea) : 0); return true
      case 'subAdministrativeArea': g.ret(pm.subAdministrativeArea ? g.object('NSString', pm.subAdministrativeArea) : 0); return true
      case 'country': g.ret(pm.country ? g.object('NSString', pm.country) : 0); return true
      case 'ISOcountryCode': g.ret(pm.ISOcountryCode ? g.object('NSString', pm.ISOcountryCode) : 0); return true
      case 'postalCode': g.ret(pm.postalCode ? g.object('NSString', pm.postalCode) : 0); return true
      case 'timeZone': g.ret(pm.timeZone ? g.object('NSTimeZone', pm.timeZone) : 0); return true
      case 'location': {
        if (pm.locationObj) {
          g.ret(pm.locationObj)
        } else if (isValidCoordinate(pm.latitude, pm.longitude)) {
          const locObj = makeLocationObject(g, { latitude: pm.latitude, longitude: pm.longitude, altitude: pm.altitude ?? 0 })
          pm.locationObj = locObj
          g.ret(locObj)
        } else {
          g.ret(0)
        }
        return true
      }
      case 'coordinate':
        g.double(0, Number(pm.latitude) || 0)
        g.double(1, Number(pm.longitude) || 0)
        return true
      default:
        return false
    }
  }

  // --- CLRegion / CLCircularRegion ---
  if (name === 'CLRegion' || name === 'CLCircularRegion') {
    if (selector === 'initWithCenter:radius:identifier:') {
      const id = g.x(2) ? g.objects.get(g.x(2))?.value : ''
      const rec = g.objects.get(obj)
      if (rec) {
        rec.value = {
          latitude: g.double(0),
          longitude: g.double(1),
          radius: g.double(2),
          identifier: typeof id === 'string' ? id : '',
        }
      }
      g.ret(obj)
      return true
    }
    const region = g.objects.get(obj)?.value || { latitude: 0, longitude: 0, radius: 0, identifier: '' }
    switch (selector) {
      case 'center':
        g.double(0, region.latitude || 0)
        g.double(1, region.longitude || 0)
        return true
      case 'radius':
        g.double(0, region.radius || 0)
        return true
      case 'identifier':
        g.ret(g.object('NSString', region.identifier || ''))
        return true
      case 'containsCoordinate:': {
        const dist = haversineMeters(region.latitude, region.longitude, g.double(0), g.double(1))
        g.ret(dist <= (region.radius || 0) ? 1 : 0)
        return true
      }
      default:
        return false
    }
  }

  return false
}
