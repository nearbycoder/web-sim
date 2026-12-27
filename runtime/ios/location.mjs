import { services, serviceFamily, serviceValue, locationPresets } from './iosservices.mjs'
import makeLocationCore from '../wasm/ios-location-core.mjs'

// Pure CoreLocation coordinate geometry, region containment and location
// filters live in the zero-import Blood Wasm engine. Guest object dispatch
// and simulated-location delivery remain in iosservices.
const core=makeLocationCore({})

export const EARTH_RADIUS_METERS=core.earth_radius_meters()
export const earthRadiusMeters=()=>EARTH_RADIUS_METERS

const number=value=>Number(value)

export function isValidLatitude(lat) {
  return core.valid_latitude(number(lat))
}
export function isValidLongitude(lon) {
  return core.valid_longitude(number(lon))
}
export function isValidCoordinate(lat, lon) {
  return core.is_valid_coordinate(number(lat), number(lon))
}
export function clampLatitude(lat) {
  return core.clamp_latitude(number(lat))
}
export function clampLongitude(lon) {
  return core.clamp_longitude(number(lon))
}
export function wrapLongitude(lon) {
  return core.wrap_longitude(number(lon))
}
export const normalizeLongitude=wrapLongitude
export function clampCoordinate(lat, lon) {
  return {latitude:clampLatitude(lat), longitude:clampLongitude(lon)}
}

export function haversineMeters(lat1, lon1, lat2, lon2) {
  return core.haversine_meters(number(lat1), number(lon1), number(lat2), number(lon2))
}
export const haversineDistance=haversineMeters
export const distanceMeters=haversineMeters

export function bearingDegrees(lat1, lon1, lat2, lon2) {
  return core.bearing_degrees(number(lat1), number(lon1), number(lat2), number(lon2))
}
export const initialBearing=bearingDegrees
export const computeBearing=bearingDegrees
export const courseDegrees=bearingDegrees

export function normalizeCourse(course) {
  return core.normalize_course(number(course))
}
export function normalizeHeading(heading) {
  return core.normalize_heading(number(heading))
}
export function headingDifference(from, to) {
  return core.heading_difference(number(from), number(to))
}
export function headingPassesFilter(previous, next, filter) {
  return core.heading_passes_filter(number(previous), number(next), number(filter))
}

export function circularRegionContains(centerLat, centerLon, radius, lat, lon) {
  return core.circular_region_contains(
    number(centerLat), number(centerLon), number(radius), number(lat), number(lon)
  )
}
export const regionContains=circularRegionContains
export const containsCoordinate=circularRegionContains

export function validHorizontalAccuracy(accuracy) {
  return core.valid_horizontal_accuracy(number(accuracy))
}
export const isValidHorizontalAccuracy=validHorizontalAccuracy
export function validSpeed(speed) {
  return core.valid_speed(number(speed))
}
export const isValidSpeed=validSpeed
export function passesAccuracyFilter(accuracy, desiredAccuracy=-1) {
  return core.passes_accuracy_filter(number(accuracy), number(desiredAccuracy))
}
export const accuracyPassesFilter=passesAccuracyFilter
export function passesDistanceFilter(distance, distanceFilter) {
  return core.passes_distance_filter(number(distance), number(distanceFilter))
}
export const distanceFilterPasses=passesDistanceFilter
export function passesSpeedFilter(speed, minSpeed=0, maxSpeed=-1) {
  return core.passes_speed_filter(number(speed), number(minSpeed), number(maxSpeed))
}
export const speedPassesFilter=passesSpeedFilter
export function shouldDeliverLocation(previousLat, previousLon, lat, lon, options={}) {
  const {
    distanceFilter=-1,
    horizontalAccuracy=0,
    desiredAccuracy=-1,
    speed=0,
    minSpeed=0,
    maxSpeed=-1,
  }=options
  return core.should_deliver(
    number(previousLat), number(previousLon), number(lat), number(lon),
    number(distanceFilter), number(horizontalAccuracy), number(desiredAccuracy),
    number(speed), number(minSpeed), number(maxSpeed)
  )
}

export const locationCore=core

const location = serviceFamily(services.location_registry, services.location_message, services.location_import)
export const LOCATION_PRESETS = locationPresets
export const locationHostNames = location.hostNames
export const isLocationClass = location.isClass
export const locationImport = location.dispatch
export const locationMessage = location.message

export function setSimulatedLocation(g, loc) {
  return serviceValue(g, services.set_location, loc)
}
