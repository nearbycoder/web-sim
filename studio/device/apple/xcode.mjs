import { lstat, mkdir, mkdtemp, opendir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { parse } from '@plist/parse'
import { zipSync } from 'fflate'
import makeStudioDeviceXcode from '../../../runtime/wasm/studio-device-xcode.mjs'
import { run } from './command.mjs'
import { generatedFiles, signing } from './project.mjs'

const core = makeStudioDeviceXcode({})

async function boundedFile(path, limit, signal) {
  const stat = await lstat(path)
  if (!stat.isFile() || stat.size > limit) throw new Error('Invalid or oversized Xcode output file.')
  return readFile(path, { signal })
}

async function deviceCommand(dir, args, timeout, signal) {
  const path = join(dir, args[0] + '.json')
  const tail = JSON.parse(core.devicectl_timeout_args(timeout, path))
  await run('xcrun', ['devicectl', ...args, ...tail],
    { cwd: dir, signal, timeout: (timeout + 3) * 1000 })
  const data = JSON.parse(await boundedFile(path, 1024 * 1024, signal))
  if (data?.info?.outcome !== 'success') throw new Error('Xcode could not complete the iPhone request.')
  return data.result
}

async function connected(dir, signal) {
  const result = await deviceCommand(dir, ['list', 'devices'], 8, signal)
  const raw = JSON.stringify(result)
  const parsed = raw === undefined ? '' : core.parse_devicectl_devices(raw)
  if (!parsed) throw new Error('Unexpected devicectl device list.')
  return JSON.parse(parsed)
}

async function status(dir, signal) {
  const options = { cwd: dir, signal, timeout: 8000, maxBytes: 4096 }
  const version = core.first_line_trimmed((await run('xcodebuild', ['-version'], options)).toString())
  const sdk = core.trimmed_text((await run('xcrun', ['--sdk', 'iphoneos', '--show-sdk-version'], options)).toString())
  if (!core.valid_xcode_version(version) || !core.valid_ios_sdk(sdk))
    throw new Error('Select a full Xcode installation with the iOS SDK.')
  const detail = core.status_detail(version, sdk)
  try { return { detail, devices: await connected(dir, signal) } }
  catch {
    signal.throwIfAborted()
    return { detail: core.status_unavailable_detail(detail), devices: [] }
  }
}

async function verifyProduct(products, id, signal) {
  const apps = (await readdir(products, { withFileTypes: true })).filter(file =>
    file.isDirectory() && core.app_bundle_name(file.name))
  if (apps.length !== 1) throw new Error('Expected one Xcode application in the build output.')
  const path = join(products, apps[0].name)
  const info = await boundedFile(join(path, 'Info.plist'), 2 * 1024 * 1024, signal)
  const { CFBundleIdentifier: bundle, CFBundleExecutable: exe } = parse(Uint8Array.from(info).buffer)
  if (bundle !== id || typeof exe !== 'string' || !core.valid_executable_name(exe))
    throw new Error('Xcode produced an unexpected application identifier or executable.')
  const file = await lstat(join(path, exe))
  if (!file.isFile() || !core.valid_bundle_file_size(file.size))
    throw new Error('Invalid Xcode application executable.')
  return { path, name: apps[0].name }
}

// Apply the same bounds before sending a bundle to devicectl or wrapping it
// in an IPA. For installs, leave all signing material on the Mac.
async function inspectBundle({ path, name }, install, signal) {
  const entries = Object.create(null)
  let count = 0, total = 0
  async function visit(dir, prefix) {
    for await (const item of await opendir(dir)) {
      signal.throwIfAborted()
      const key = prefix + item.name
      count += 1
      if (!core.valid_bundle_entry_count(count) || !core.valid_bundle_entry_key(key))
        throw new Error('Invalid or oversized Xcode application.')
      if (!install && core.is_signing_artifact(item.name))
        throw new Error('Unexpected contents in the unsigned Xcode application.')
      const file = join(dir, item.name)
      if (item.isDirectory()) await visit(file, key + '/')
      else {
        const stat = await lstat(file)
        total += stat.size
        if (!stat.isFile() || !core.valid_ipa_size(total))
          throw new Error('Invalid or oversized Xcode application.')
        if (install) continue
        const mode = stat.mode & 0o111 ? 0o100755 : 0o100644
        entries[key] = [await readFile(file, { signal }), { os: 3, attrs: mode << 16 }]
      }
    }
  }
  await visit(path, 'Payload/' + name + '/')
  if (install) return
  const bytes = zipSync(entries, { level: 1 })
  if (!core.valid_ipa_size(bytes.length)) throw new Error('The IPA exceeds 128 MiB.')
  return bytes
}

async function build(dir, job, signal) {
  const { action, app, stem, scheme } = job
  const install = action === 'install'
  const target = install ? signing(job.device, job.team) : {}
  if (install && !target.device) throw new Error('Choose a connected iPhone.')
  const files = await generatedFiles(job)
  const phone = install && (await connected(dir, signal)).find(d => d.id === target.device)
  if (install && !phone) throw new Error('The selected iPhone is unavailable. Connect, unlock and pair it with this Mac.')
  for (const [name, data] of files) {
    if (name === 'ios/ExportOptions.plist') continue
    const file = join(dir, name)
    await mkdir(dirname(file), { recursive: true, mode: 0o700 })
    await writeFile(file, data, { flag: 'wx', mode: 0o600, signal })
  }
  const products = join(dir, 'Products')
  const args = JSON.parse(core.xcode_build_args(
    join(dir, 'ios', stem + '.xcodeproj'), scheme, install, target.team || '',
    join(dir, 'DerivedData'), products))
  await run('xcodebuild', args, { cwd: dir, signal, timeout: 300000 })
  const product = await verifyProduct(products, app.id, signal)
  const bytes = await inspectBundle(product, install, signal)
  if (!install) return { detail: `Built an unsigned ${app.name} IPA for Web Sim.`, bytes }
  const installArgs = JSON.parse(core.devicectl_install_args(phone.id, product.path))
  const result = await deviceCommand(dir, installArgs, 90, signal)
  if (!result?.installedApplications?.some(item => item.bundleIdentifier === app.id))
    throw new Error('Xcode did not confirm installation of the selected application.')
  return { detail: `Installed ${app.name} on ${phone.name}.` }
}

export async function runJob(job, signal) {
  if (job?.version !== 1 || !['status', 'package', 'install'].includes(job.action))
    throw new Error('Unsupported Studio Apple runner request.')
  signal.throwIfAborted()
  const dir = await mkdtemp(join(tmpdir(), 'web-sim-apple-'))
  try {
    return job.action === 'status' ? await status(dir, signal) : await build(dir, job, signal)
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}
