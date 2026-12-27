import makePlatformsCore from './wasm/platforms-core.mjs'
import { byId } from './devices.mjs'

const core = makePlatformsCore({})
const sets = new Map()
const supported = mask => {
  const key = core.supported_platforms(mask)
  if (!sets.has(key)) sets.set(key, Object.freeze(key ? key.split(',') : []))
  return sets.get(key)
}
export const platformMask = app => {
  const policy = Array.isArray(app?.platforms) ? app.platforms : null
  return core.platform_mask(typeof app?.engine === 'string' ? app.engine : '',
    !policy || policy.includes('ios'), !policy || policy.includes('android'))
}
export const supportedPlatforms = app => supported(platformMask(app))
export const supportsPlatform = (app, platform) =>
  typeof platform === 'string' && core.platform_allowed(platformMask(app), platform)
export function defaultDeviceId(app) {
  const model = core.default_model(platformMask(app))
  if (!model) throw new Error(core.missing_device())
  return model
}
export function assertCompatible(app, device) {
  const issue = core.platform_issue(platformMask(app), typeof device?.os === 'string' ? device.os : '')
  if (issue) {
    const label = core.app_label(
      typeof app?.title === 'string' ? app.title : '',
      typeof app?.id === 'string' ? app.id : '')
    throw new Error(label + issue)
  }
}
export function preferredDevice(app, current, storage) {
  const mask = platformMask(app)
  const os = core.restore_platform(mask, typeof current?.os === 'string' ? current.os : '')
  if (!os) return current
  const saved = byId.get(storage.getItem(core.last_device_key(os)))
  const id = core.preferred_model(mask,
    typeof saved?.id === 'string' ? saved.id : '',
    typeof saved?.os === 'string' ? saved.os : '')
  if (!id) throw new Error(core.missing_device())
  return byId.get(id)
}
