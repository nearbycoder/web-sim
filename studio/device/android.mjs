import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { join } from 'node:path'
import {
  deviceId, deviceWork, installFailure, java, listDevices, packageId, selectedDevice, verifyApk,
} from './android/adb.mjs'
import makeStudioDeviceAdb from '../../runtime/wasm/studio-device-adb.mjs'
import { attach, breakpointArgs } from './android/debugger.mjs'

const deviceAdb = makeStudioDeviceAdb({})

export async function androidDevices() {
  try { return await listDevices() }
  catch (error) {
    if (error.cause?.code === 'ENOENT') return []
    throw error
  }
}

export async function deployAndroid({ device, bytes, app, signal }) {
  signal?.throwIfAborted()
  const id = packageId(app), serial = deviceId(device)
  if (!(bytes instanceof Uint8Array) || !bytes.length) throw new Error('Build an Android APK before deploying.')
  await mkdir(deviceWork, { recursive: true, mode: 0o700 })
  const dir = await mkdtemp(join(deviceWork, 'install-'))
  const file = join(dir, 'studio.apk')
  try {
    // Inspect and install the exact same file, regardless of changes in the editor.
    await writeFile(file, bytes, { flag: 'wx', mode: 0o600, signal })
    const component = await verifyApk(file, id, signal)
    const adb = await selectedDevice(serial, signal)
    try {
      const result = await adb(['install', '-r', '-t', file], { signal, timeout: 120000 })
      if (!/^Success$/m.test(result)) throw new Error(result)
    } catch (error) {
      signal?.throwIfAborted()
      throw installFailure(error.message)
    }
    const launch = await adb(['shell', 'am', 'start', '-W', '-a', 'android.intent.action.MAIN',
      '-c', 'android.intent.category.LAUNCHER', '-n', component], { signal, timeout: 30000 })
    if (!/^Status: ok$/m.test(launch) || /^Error[: ]/m.test(launch))
      throw new Error(`Android installed ${id} but could not open its launcher activity. ${launch.slice(0, 512)}`)
    return { detail: `Installed and opened ${app.name || id} on ${serial}.` }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

async function appProcess(adb, id, signal) {
  // Only the selected package's main process is eligible. Never choose an
  // arbitrary PID from the device-wide JDWP stream.
  let pid
  try {
    pid = await adb(['shell', 'pidof', id], { signal })
  } catch (error) {
    signal?.throwIfAborted()
    throw new Error(`Open ${id} on the selected device before attaching the debugger.`, { cause: error })
  }
  if (!deviceAdb.pid_valid(pid)) throw new Error(`Couldn't identify one running process for ${id}.`)
  try {
    await adb(['shell', 'run-as', id, 'id', '-u'], { signal })
  } catch (error) {
    signal?.throwIfAborted()
    throw new Error(`Android did not allow debugging ${id}. Deploy a debuggable APK from Studio first.`, { cause: error })
  }
  return pid
}

export async function debugAndroid({ device, app, breakpoints = [], signal, onEvent }) {
  signal?.throwIfAborted()
  const id = packageId(app), serial = deviceId(device)
  const args = breakpointArgs(breakpoints)
  if (typeof onEvent !== 'function') throw new Error('Expected a debugger event handler.')
  await access(java, constants.X_OK).catch(() => { throw new Error('Install JDK 21 to debug Android apps.') })
  await mkdir(deviceWork, { recursive: true, mode: 0o700 })
  const adb = await selectedDevice(serial, signal)
  const pid = await appProcess(adb, id, signal)
  signal?.throwIfAborted()
  // Let ADB allocate a new port atomically. Finish reading its answer even
  // during cancellation so that we can always remove our own listener.
  const port = await adb(['forward', '--no-rebind', 'tcp:0', deviceAdb.jdwp_target(pid)])
  if (!deviceAdb.port_valid(port))
    throw new Error('ADB did not allocate a local debugger port.')
  let session, pending = []
  try {
    signal?.throwIfAborted()
    session = await attach({ id, port, args, signal,
      onEvent: event => pending ? pending.push(event) : onEvent(event) })
  } finally {
    // Removing a forward closes the listener, leaving the attached JDWP socket
    // intact. No other local client needs access while the debugger runs.
    await adb(['forward', '--remove', 'tcp:' + port], { timeout: 5000 }).catch(() => {
      pending.push({ type: 'log', message: 'ADB could not confirm removal of the debugger listener on port ' + port + '.' })
    })
  }
  // Finish all asynchronous setup before publishing ready. A client can send
  // a command as soon as that event reaches it.
  try {
    signal?.throwIfAborted()
    for (const event of pending) onEvent(event)
    pending = null
    return session
  } catch (error) {
    session.close()
    throw error
  }
}
