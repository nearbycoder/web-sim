import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const work = fileURLToPath(new URL('../../../.work/', import.meta.url))
export const deviceWork = join(work, 'studio', 'device')
export const sdk = resolve(process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || join(work, 'android-sdk'))
export const java = resolve(process.env.JAVA_HOME || join(work, 'jdk'), 'bin', 'java')
const adb = join(sdk, 'platform-tools', 'adb')

// ADB joins arguments to its remote "shell" command. Validate both the
// application ID and the activity even though execFile uses no host shell.
export function packageId(app) {
  if (typeof app?.id !== 'string' || app.id.length > 255 ||
      !/^[a-zA-Z][a-zA-Z0-9_]*(?:\.[a-zA-Z][a-zA-Z0-9_]*)+$/.test(app.id))
    throw new Error('Expected a valid Android application ID.')
  return app.id
}

const serial = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,254}$/

export function deviceId(device) {
  const id = typeof device === 'string' ? device : device?.id
  if (typeof id !== 'string' || !serial.test(id))
    throw new Error('Choose a connected Android USB device or emulator.')
  return id
}

export function readDevices(output) {
  const found = new Map()
  for (const line of output.split(/\r?\n/)) {
    if (line.startsWith('List of devices attached')) continue
    const [id, state, ...info] = line.trim().split(/\s+/)
    if (!serial.test(id) || !state || id.includes('_adb-tls-')) continue
    // A serial shared by multiple transports is ambiguous, even if one is offline.
    if (state !== 'device' || found.has(id)) {
      found.set(id, null)
      continue
    }
    const model = info.find(token => token.startsWith('model:'))?.slice(6).replaceAll('_', ' ')
    found.set(id, { id, name: model || id, emulator: /^emulator-\d+$/.test(id) })
  }
  return [...found.values()].filter(Boolean)
}

export async function runAdb(args, signal, timeout = 10000) {
  signal?.throwIfAborted()
  try {
    const { stdout } = await exec(adb, args, { signal, timeout, maxBuffer: 1024 * 1024 })
    return stdout.trim()
  } catch (error) {
    signal?.throwIfAborted()
    if (error.code === 'ENOENT') throw new Error('Install Android SDK Platform Tools to use connected devices.', { cause: error })
    if (error.killed) throw new Error('ADB timed out. Check the selected Android device and its USB debugging prompt.')
    const detail = (error.stderr || error.stdout || '').trim()
    throw new Error(detail.slice(0, 2048) || 'ADB command failed.', { cause: error })
  }
}

export async function listDevices(signal) {
  return readDevices(await runAdb(['devices', '-l'], signal))
}

export async function selectedDevice(id, signal) {
  const device = (await listDevices(signal)).find(device => device.id === id)
  if (!device) throw new Error('The selected Android device is unavailable. Reconnect it and authorize USB debugging.')
  return (args, options = {}) => runAdb(['-s', id, ...args], options.signal, options.timeout)
}

export async function verifyApk(file, id, signal) {
  const dir = join(sdk, 'build-tools')
  const versions = (await readdir(dir).catch(() => [])).filter(v => /^\d+\.\d+\.\d+$/.test(v))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
  let aapt
  for (const version of versions) {
    const tool = join(dir, version, 'aapt2')
    try { await access(tool, constants.X_OK); aapt = tool; break } catch {}
  }
  if (!aapt) throw new Error('Install Android SDK Build Tools to verify the APK before deploying.')
  let output
  try {
    const { stdout } = await exec(aapt, ['dump', 'badging', file], { signal, timeout: 10000 })
    output = stdout
  } catch (error) {
    signal?.throwIfAborted()
    throw new Error('Could not read the APK manifest with aapt2. Rebuild the Android app.', { cause: error })
  }
  return checkBadging(output, id)
}

export function checkBadging(output, id) {
  if (/^package: name='([^']+)'/.exec(output)?.[1] !== id)
    throw new Error(`The APK package does not match ${id}. Rebuild the selected project before deploying.`)
  if (!/^application-debuggable$/m.test(output))
    throw new Error('Choose a debuggable Android build from Studio.')
  const activity = /^launchable-activity: name='([^']+)'/m.exec(output)?.[1]
  if (!activity || !/^\.?[a-zA-Z_$][\w$]*(?:\.[a-zA-Z_$][\w$]*)*$/.test(activity))
    throw new Error('The APK needs a valid launcher activity.')
  // Preserve nested Java class names when adbd passes the component to sh.
  return id + '/' + activity.replaceAll('$', '\\$')
}

export function installFailure(message) {
  if (/INSTALL_FAILED_UPDATE_INCOMPATIBLE|signatures? (?:do not|does not|don't) match/i.test(message))
    return new Error('The installed app uses a different signing key. Rebuild with the original key or choose a different application ID. The existing app and its data were left in place.')
  if (/INSTALL_FAILED_VERSION_DOWNGRADE/.test(message))
    return new Error('A newer version is installed. Increase the version code or use a different application ID.')
  return new Error(`Android installation failed. ${message}`)
}
