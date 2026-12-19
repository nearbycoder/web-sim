import { byId, deviceRules as r } from './devices.mjs'

const sets = [[], ['ios'], ['android'], ['ios', 'android']].map(values => Object.freeze(values))
export const platformMask = app => {
  const policy = Array.isArray(app?.platforms) ? app.platforms : null
  return r.platforms(typeof app?.engine === 'string' ? app.engine : '',
    !policy || policy.includes('ios'), !policy || policy.includes('android'))
}
export const supportedPlatforms = app => sets[platformMask(app)]
export const supportsPlatform = (app, platform) => typeof platform === 'string' && r.platform_allowed(platformMask(app), platform)
export function defaultDeviceId(app) {
  const model = r.default_model(platformMask(app))
  if (!model) throw new Error(r.missing_device())
  return model
}
export function assertCompatible(app, device) {
  const issue = r.platform_issue(platformMask(app), typeof device?.os === 'string' ? device.os : '')
  if (issue) throw new Error((app?.title || app?.id || r.fallback_app()) + issue)
}
export function preferredDevice(app, current, storage) {
  const mask = platformMask(app), os = r.restore_platform(mask, current.os)
  if (!os) return current
  const saved = byId.get(storage.getItem(r.last_device_key(os)))
  const id = r.preferred_model(mask, saved?.id || '', saved?.os || '')
  if (!id) throw new Error(r.missing_device())
  return byId.get(id)
}
