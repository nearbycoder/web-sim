// One explicit snapshot from a Studio-owned emulator. Never stream a device
// log to the browser, or rely on a process ID that can disappear or be reused.
import childProcess from 'node:child_process'
import { join } from 'node:path'
import makeStudioDeviceEmulator from '../../runtime/wasm/studio-device-emulator.mjs'
import { packageId, sdk } from './android/adb.mjs'

const core = makeStudioDeviceEmulator({})
const adb = join(sdk, 'platform-tools', 'adb')
const maxLines = core.log_max_lines()
const unavailable = message => Object.assign(new Error(message), { code: 'APP_LOGS_UNAVAILABLE' })
const malformed = () => unavailable('Android returned an unsupported log record.')
const invalid = () => unavailable('Android could not verify an exclusive app UID. Reinstall the debug build.')
const lost = () => Object.assign(new Error('Studio no longer owns this emulator. Start a new session.'), { code: 'EMULATOR_OWNERSHIP' })

function format(bytes, uid, truncated) {
  // logcat -B supplies a logger_entry header per record. A printed tag,
  // multiline exception or fake timestamp in a message cannot supply a UID.
  if (!Buffer.isBuffer(bytes)) throw malformed()
  const result = core.format_logs(bytes, uid, !!truncated)
  const status = result[0]
  if (status === 'U') throw invalid()
  if (status !== 'O' || result.length < 2) throw malformed()
  const text = result.slice(2)
  return { lines: text ? text.split('\n') : [], truncated: result[1] === '1' }
}

export async function applicationLogs({ emulator, app, signal }) {
  signal?.throwIfAborted()
  const id = packageId(app)
  const serial = emulator?.id
  if (typeof serial !== 'string' || typeof emulator.check !== 'function' || !core.logs_serial_port(serial))
    throw lost()
  const timeout = AbortSignal.timeout(10000)
  const stop = signal ? AbortSignal.any([signal, timeout]) : timeout
  const cancelled = Promise.withResolvers()
  const abort = () => cancelled.reject(stop.reason)
  stop.addEventListener('abort', abort, { once: true })

  async function verify() {
    stop.throwIfAborted()
    if (emulator.id !== serial) throw lost()
    try {
      if (await emulator.check() === false || emulator.id !== serial) throw lost()
    } catch { throw lost() }
    stop.throwIfAborted()
  }
  function read(args, binary = false) {
    stop.throwIfAborted()
    if (emulator.id !== serial) throw lost()
    const maxBuffer = binary ? 1024 * 1024 : 65536
    return new Promise((resolve, reject) => {
      childProcess.execFile(adb, ['-s', serial, ...args], {
        timeout: 3500, maxBuffer, signal: stop, encoding: 'buffer',
      }, (error, stdout, stderr) => {
        // Never propagate raw diagnostics, command output or partial logs.
        if (binary && error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return resolve(null)
        if (error || stderr?.length || !Buffer.isBuffer(stdout) || stdout.length > maxBuffer)
          return reject(unavailable('Could not read Android app logs. Check the installed debug build.'))
        resolve(binary ? stdout : stdout.toString('utf8').trim())
      })
    })
  }
  async function applicationUid() {
    // Package Manager's name filter is a substring. Match exactly, require a
    // third-party debug app on user 0, then check all owners without -3.
    const list = ['shell', 'cmd', 'package', 'list', 'packages', '-U', '--user', '0']
    const records = (await read([...list, '-3', id])).split(/\r?\n/)
    const matches = records.filter(row => row.startsWith('package:' + id + ' '))
    const uid = / uid:(1\d{4})$/.exec(matches[0] || '')?.[1]
    if (matches.length !== 1 || !uid || matches[0] !== 'package:' + id + ' uid:' + uid) throw invalid()
    if (records.some(row => row !== matches[0] && row.endsWith(' uid:' + uid))) throw invalid()
    if (await read([...list, '--uid', uid]) !== matches[0]) throw invalid()
    if (await read(['shell', 'run-as', id, 'id', '-u']) !== uid) throw invalid()
    return uid
  }
  async function snapshot() {
    await verify()
    const uid = await applicationUid()
    // Android applies -t before UID filtering, so unrelated emulator traffic
    // can make a quiet app appear to have no logs. Limit the filtered dump
    // to 1 MiB and use a bounded tail only if that app exceeds the limit.
    const args = ['exec-out', 'logcat', '-b', 'main', '-b', 'crash', '--uid=' + uid, '-B']
    const recent = await read([...args, '-d'], true)
    const bytes = recent ?? await read([...args, '-t', String(maxLines + 1)], true)
    if (!bytes || await applicationUid() !== uid) throw invalid()
    await verify()
    return format(bytes, Number(uid), recent === null)
  }
  try {
    return await Promise.race([snapshot(), cancelled.promise])
  } catch (error) {
    signal?.throwIfAborted()
    if (timeout.aborted) throw unavailable('Android app log collection timed out.')
    if (error.code === 'EMULATOR_OWNERSHIP' || error.code === 'APP_LOGS_UNAVAILABLE') throw error
    throw unavailable('Could not read Android app logs.')
  } finally { stop.removeEventListener('abort', abort) }
}
