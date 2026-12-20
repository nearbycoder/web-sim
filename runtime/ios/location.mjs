import { services, serviceFamily, serviceValue, locationPresets } from './iosservices.mjs'

const location = serviceFamily(services.location_registry, services.location_message, services.location_import)
export const LOCATION_PRESETS = locationPresets
export const locationHostNames = location.hostNames
export const isLocationClass = location.isClass
export const locationImport = location.dispatch
export const locationMessage = location.message

export function haversineMeters(lat1, lon1, lat2, lon2) {
  return serviceValue(null, services.haversine, lat1, lon1, lat2, lon2)
}
export function setSimulatedLocation(g, loc) {
  return serviceValue(g, services.set_location, loc)
}
