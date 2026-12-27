import { fileURLToPath } from 'node:url'
import { unzipSync } from 'fflate'
import makeStudioDeviceXcode from '../../runtime/wasm/studio-device-xcode.mjs'
import { importArchive } from '../import/projects.mjs'
import { run } from './apple/command.mjs'
import { generatedFiles, maxHeader, maxIPA, maxRequest, signing } from './apple/project.mjs'

const core = makeStudioDeviceXcode({})
const runner = fileURLToPath(new URL('./apple/runner.mjs', import.meta.url))
const remote = core.runner_remote()

function transport() {
  const host = process.env.STUDIO_MAC_HOST
  if (host) {
    if (!core.valid_host(host))
      throw new Error('STUDIO_MAC_HOST must be a single SSH profile name.')
    return ['ssh', JSON.parse(core.ssh_transport_args(host, remote))]
  }
  if (process.platform !== 'darwin')
    throw new Error('Run Studio on a Mac with Xcode or set STUDIO_MAC_HOST to a trusted Mac SSH profile.')
  return [process.execPath, [runner]]
}

async function projectInput(archive, app) {
  if (!(archive instanceof Uint8Array) || archive.length > maxRequest)
    throw new Error('Expected a generated Studio project ZIP up to 4 MiB.')
  const project = importArchive(archive)
  if (!project.ios || project.app.name !== app?.name || project.app.id !== app?.id)
    throw new Error('The Studio iOS export does not match the selected app.')

  // Discover the scheme separately from the display name. Never extract a
  // supplied project onto disk, or send unrelated Android files to the Mac.
  let expanded = 0
  const entries = unzipSync(archive, { filter({ name, originalSize }) {
    if (!name.startsWith('ios/')) return false
    if (!core.valid_ios_archive_entry(name))
      throw new Error('Invalid iOS project path.')
    expanded += originalSize
    if (expanded > maxRequest) throw new Error('The iOS project exceeds 4 MiB.')
    return true
  } })
  const paths = Object.keys(entries)
  const projects = paths.filter(p => core.xcode_project_entry(p))
  const schemes = paths.filter(p => core.xcode_scheme_entry(p))
  if (projects.length !== 1 || schemes.length !== 1)
    throw new Error('Expected one generated Xcode project and shared scheme.')
  const stem = core.project_stem(projects[0])
  const scheme = core.scheme_name(schemes[0])
  const input = { app: project.app, ios: project.ios, stem, scheme }
  const expected = await generatedFiles(input)
  if (paths.length !== expected.size || paths.some(p => !expected.get(p)?.equals(entries[p])))
    throw new Error('The iOS files differ from the generated Studio project. Export it again.')
  return input
}

function invalidResponse() { throw new Error('Invalid or incomplete response from the Apple runner.') }

async function invoke([command, args], job, signal) {
  const request = Buffer.from(JSON.stringify({ version: 1, ...job }) + '\n')
  if (request.length > maxRequest) throw new Error('Apple build request exceeds 4 MiB.')
  const output = await run(command, args, {
    request, signal, timeout: job.action === 'status' ? 40000 : 480000,
    maxBytes: maxHeader + (job.action === 'package' ? maxIPA : 0),
  })
  const end = output.indexOf(10)
  if (end < 0 || end >= maxHeader) invalidResponse()
  const headerText = output.toString('utf8', 0, end)
  let header
  try { header = JSON.parse(headerText) } catch { invalidResponse() }
  const bytes = output.subarray(end + 1)
  if (!core.runner_header_valid(headerText, job.action, bytes.length)) invalidResponse()
  if (typeof header.error === 'string') throw new Error(header.error.slice(0, 4096))
  const { detail, devices } = header
  if (job.action === 'package') {
    if (bytes.length < 22 || !core.valid_ipa_size(bytes.length) ||
        bytes.readUInt32LE() !== 0x04034b50 ||
        bytes.readUInt32LE(bytes.length - 22) !== 0x06054b50) invalidResponse()
    return { detail, bytes, filename: job.stem + '.ipa' }
  }
  if (bytes.length) invalidResponse()
  if (job.action === 'install') return { detail }
  return { available: true, detail, devices: devices.map(({ id, name }) => ({ id, name, emulator: false })) }
}

export async function appleStatus() {
  try { return await invoke(transport(), { action: 'status' }) }
  catch (error) { return { available: false, detail: error.message, devices: [] } }
}

export async function buildApple({ archive, app, device, signal }) {
  signal?.throwIfAborted()
  const connection = transport()
  const target = signing(device, process.env.STUDIO_APPLE_TEAM)
  const project = await projectInput(archive, app)
  return invoke(connection, { action: target.device ? 'install' : 'package', ...project, ...target }, signal)
}
