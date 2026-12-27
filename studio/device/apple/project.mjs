import { iosProject } from '../../export/native/ios.mjs'
import { checkedProject } from '../../host/project.mjs'

// The Mac runner also supports an isolated copy of this module.
let core = null
try {
  const { default: makeStudioDeviceXcode } = await import(
    new URL('../../../runtime/wasm/studio-device-xcode.mjs', import.meta.url))
  core = makeStudioDeviceXcode({})
} catch {
  core = null
}

export const maxRequest = 4 * 1024 * 1024
export const maxHeader = 64 * 1024
export const maxIPA = 128 * 1024 * 1024

function fallbackValidDevice(id) {
  if (typeof id !== 'string' || !id.length || id.length > 128) return false
  for (let i = 0; i < id.length; i++) {
    const c = id.charCodeAt(i)
    const alpha = (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57)
    if (!alpha && (i === 0 || c !== 45)) return false
  }
  return true
}

function fallbackValidTeam(team) {
  if (typeof team !== 'string' || team.length !== 10) return false
  for (let i = 0; i < team.length; i++) {
    const c = team.charCodeAt(i)
    if (!((c >= 65 && c <= 90) || (c >= 48 && c <= 57))) return false
  }
  return true
}

function fallbackValidXcodeName(name) {
  if (typeof name !== 'string' || !name.length || name.length > 67) return false
  for (let i = 0; i < name.length; i++) {
    const c = name.charCodeAt(i)
    const alpha = (c >= 65 && c <= 90) || (c >= 97 && c <= 122)
    const digit = c >= 48 && c <= 57
    if (i === 0 ? !alpha : !(alpha || digit || c === 95)) return false
  }
  return true
}

export function validDevice(id) {
  if (typeof id !== 'string') return false
  return core ? core.valid_device_id(id) : fallbackValidDevice(id)
}

export function signing(device, team) {
  if (device == null) return {}
  if (!validDevice(device)) throw new Error('Choose a connected iPhone by its device ID.')
  if (team == null || team === '') return { device }
  if (typeof team !== 'string' || !(core ? core.valid_team_id(team) : fallbackValidTeam(team)))
    throw new Error('STUDIO_APPLE_TEAM must be a 10-character development team ID.')
  return { device, team }
}

// This is the only way to create a build directory's contents. Repeat the
// source validation and regenerate the project on the Mac, even over SSH.
export async function generatedFiles({ app, ios, stem, scheme }) {
  const safe = checkedProject({ app, ios })
  const validName = s => typeof s === 'string' && (core ? core.valid_xcode_name(s) : fallbackValidXcodeName(s))
  if (!safe.ios || !validName(stem) || !validName(scheme) ||
      (core && !core.valid_bundle_id(safe.app.id)))
    throw new Error('Expected a Studio iOS project and shared scheme.')
  const files = new Map()
  await iosProject(safe, stem, (path, data) => files.set(path, Buffer.from(data)))
  const expected = core
    ? core.expected_scheme_path(stem, scheme)
    : `ios/${stem}.xcodeproj/xcshareddata/xcschemes/${scheme}.xcscheme`
  if (!files.has(expected))
    throw new Error('The selected Xcode scheme does not match the generated project.')
  return files
}
