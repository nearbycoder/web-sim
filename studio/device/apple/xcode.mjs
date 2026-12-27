import { lstat, mkdir, mkdtemp, opendir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { parse } from '@plist/parse'
import { zipSync } from 'fflate'
import { run } from './command.mjs'
import { generatedFiles, maxIPA, signing, validDevice } from './project.mjs'

async function boundedFile(path, limit, signal) {
  const stat = await lstat(path)
  if (!stat.isFile() || stat.size > limit) throw new Error('Invalid or oversized Xcode output file.')
  return readFile(path, { signal })
}

async function deviceCommand(dir, args, timeout, signal) {
  const path = join(dir, args[0] + '.json')
  await run('xcrun', ['devicectl', ...args, '--timeout', String(timeout), '--json-output', path],
    { cwd: dir, signal, timeout: (timeout + 3) * 1000 })
  const data = JSON.parse(await boundedFile(path, 1024 * 1024, signal))
  if (data?.info?.outcome !== 'success') throw new Error('Xcode could not complete the iPhone request.')
  return data.result
}

async function connected(dir, signal) {
  const result = await deviceCommand(dir, ['list', 'devices'], 8, signal)
  if (!Array.isArray(result?.devices)) throw new Error('Unexpected devicectl device list.')
  const phones = new Map()
  for (const device of result.devices) {
    const { identifier: id, hardwareProperties: hardware, connectionProperties: connection } = device ?? {}
    if (!validDevice(id) || hardware?.deviceType !== 'iPhone' || hardware.platform !== 'iOS' ||
        hardware.reality !== 'physical' || connection?.pairingState !== 'paired' ||
        connection.tunnelState !== 'connected') continue
    const name = String(device.deviceProperties?.name || 'iPhone').replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 128)
    phones.set(id, phones.has(id) ? null : { id, name: name || 'iPhone', emulator: false })
  }
  return [...phones.values()].filter(Boolean).slice(0, 64)
}

async function status(dir, signal) {
  const options = { cwd: dir, signal, timeout: 8000, maxBytes: 4096 }
  const version = (await run('xcodebuild', ['-version'], options)).toString().split('\n')[0].trim()
  const sdk = (await run('xcrun', ['--sdk', 'iphoneos', '--show-sdk-version'], options)).toString().trim()
  if (!/^Xcode \d[\d.]*$/.test(version) || !/^\d[\d.]*$/.test(sdk))
    throw new Error('Select a full Xcode installation with the iOS SDK.')
  const detail = `${version} · iOS ${sdk}`
  try { return { detail, devices: await connected(dir, signal) } }
  catch {
    signal.throwIfAborted()
    return { detail: detail + ' · iPhone discovery unavailable', devices: [] }
  }
}

async function verifyProduct(products, id, signal) {
  const apps = (await readdir(products, { withFileTypes: true })).filter(file =>
    file.isDirectory() && file.name.endsWith('.app'))
  if (apps.length !== 1) throw new Error('Expected one Xcode application in the build output.')
  const path = join(products, apps[0].name)
  const info = await boundedFile(join(path, 'Info.plist'), 2 * 1024 * 1024, signal)
  const { CFBundleIdentifier: bundle, CFBundleExecutable: exe } = parse(Uint8Array.from(info).buffer)
  if (bundle !== id || typeof exe !== 'string' || !/^[A-Za-z0-9_][\w. -]*$/.test(exe))
    throw new Error('Xcode produced an unexpected application identifier or executable.')
  const file = await lstat(join(path, exe))
  if (!file.isFile() || !file.size || file.size > maxIPA) throw new Error('Invalid Xcode application executable.')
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
      if (++count > 4096 || key.length > 1024 || /[\\\x00-\x1f]/.test(key))
        throw new Error('Invalid or oversized Xcode application.')
      if (!install && (item.name === '_CodeSignature' || item.name.endsWith('.mobileprovision')))
        throw new Error('Unexpected contents in the unsigned Xcode application.')
      const file = join(dir, item.name)
      if (item.isDirectory()) await visit(file, key + '/')
      else {
        const stat = await lstat(file)
        total += stat.size
        if (!stat.isFile() || total > maxIPA) throw new Error('Invalid or oversized Xcode application.')
        if (install) continue
        const mode = stat.mode & 0o111 ? 0o100755 : 0o100644
        entries[key] = [await readFile(file, { signal }), { os: 3, attrs: mode << 16 }]
      }
    }
  }
  await visit(path, 'Payload/' + name + '/')
  if (install) return
  const bytes = zipSync(entries, { level: 1 })
  if (bytes.length > maxIPA) throw new Error('The IPA exceeds 128 MiB.')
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
  const sign = install ?
    ['CODE_SIGNING_ALLOWED=YES', 'CODE_SIGNING_REQUIRED=YES', 'CODE_SIGN_STYLE=Automatic',
      'CODE_SIGN_IDENTITY=Apple Development'] :
    ['CODE_SIGNING_ALLOWED=NO', 'CODE_SIGNING_REQUIRED=NO', 'CODE_SIGN_IDENTITY=']
  if (target.team) sign.push('DEVELOPMENT_TEAM=' + target.team)
  await run('xcodebuild', [
    '-quiet', '-project', join(dir, 'ios', stem + '.xcodeproj'), '-scheme', scheme,
    '-configuration', install ? 'Debug' : 'Release', '-sdk', 'iphoneos', '-destination', 'generic/platform=iOS',
    '-derivedDataPath', join(dir, 'DerivedData'), '-disableAutomaticPackageResolution', '-skipPackageUpdates',
    'CONFIGURATION_BUILD_DIR=' + products, 'ARCHS=arm64', 'ONLY_ACTIVE_ARCH=NO', 'ENABLE_DEBUG_DYLIB=NO',
    ...sign, 'build',
  ], { cwd: dir, signal, timeout: 300000 })
  const product = await verifyProduct(products, app.id, signal)
  const bytes = await inspectBundle(product, install, signal)
  if (!install) return { detail: `Built an unsigned ${app.name} IPA for Web Sim.`, bytes }
  const result = await deviceCommand(dir, ['device', 'install', 'app', '--device', phone.id, product.path], 90, signal)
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
