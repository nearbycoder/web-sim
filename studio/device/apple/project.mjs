import { iosProject } from '../../export/native/ios.mjs'
import { checkedProject } from '../../host/project.mjs'

export const maxRequest = 4 * 1024 * 1024
export const maxHeader = 64 * 1024
export const maxIPA = 128 * 1024 * 1024

export function validDevice(id) {
  return typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/.test(id)
}

export function signing(device, team) {
  if (device == null) return {}
  if (!validDevice(device)) throw new Error('Choose a connected iPhone by its device ID.')
  if (team == null || team === '') return { device }
  if (typeof team !== 'string' || !/^[A-Z0-9]{10}$/.test(team))
    throw new Error('STUDIO_APPLE_TEAM must be a 10-character development team ID.')
  return { device, team }
}

// This is the only way to create a build directory's contents. Repeat the
// source validation and regenerate the project on the Mac, even over SSH.
export async function generatedFiles({ app, ios, stem, scheme }) {
  const safe = checkedProject({ app, ios })
  if (!safe.ios || ![stem, scheme].every(s => typeof s === 'string' && /^[A-Za-z]\w{0,66}$/.test(s)))
    throw new Error('Expected a Studio iOS project and shared scheme.')
  const files = new Map()
  await iosProject(safe, stem, (path, data) => files.set(path, Buffer.from(data)))
  if (!files.has(`ios/${stem}.xcodeproj/xcshareddata/xcschemes/${scheme}.xcscheme`))
    throw new Error('The selected Xcode scheme does not match the generated project.')
  return files
}
