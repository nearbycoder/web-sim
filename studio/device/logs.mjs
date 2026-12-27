// One explicit snapshot from a Studio-owned emulator. Never stream a device
// log to the browser, or rely on a process ID that can disappear or be reused.
import childProcess from 'node:child_process'
import { join } from 'node:path'
import { packageId, sdk } from './android/adb.mjs'

const adb = join(sdk, 'platform-tools', 'adb')
const maxLines = 120, maxBytes = 64 * 1024
const unavailable = message => Object.assign(new Error(message), { code: 'APP_LOGS_UNAVAILABLE' })
const invalid = () => unavailable('Android could not verify an exclusive app UID. Reinstall the debug build.')
const lost = () => Object.assign(new Error('Studio no longer owns this emulator. Start a new session.'), { code: 'EMULATOR_OWNERSHIP' })
const clean = text => text.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, ' ')

function format(bytes, uid, truncated) {
  // logcat -B supplies a logger_entry header per record. A printed tag,
  // multiline exception or fake timestamp in a message cannot supply a UID.
  const offsets = []
  let count = 0
  const malformed = () => unavailable('Android returned an unsupported log record.')
  for (let at = 0; at < bytes.length;) {
    if (at + 28 > bytes.length || bytes.readUInt16LE(at + 2) !== 28) throw malformed()
    const length = bytes.readUInt16LE(at), end = at + 28 + length
    if (length < 2 || length > 4068 || end > bytes.length) throw malformed()
    const buffer = bytes.readUInt32LE(at + 20)
    if (bytes.readUInt32LE(at + 24) !== uid || (buffer !== 0 && buffer !== 4)) throw invalid()
    offsets[count++ % maxLines] = at
    at = end
  }

  const lines = []
  let size = 0
  for (let i = count - 1; i >= Math.max(0, count - maxLines); i--) {
    const at = offsets[i % maxLines], end = at + 28 + bytes.readUInt16LE(at)
    const tagEnd = bytes.indexOf(0, at + 29)
    if (tagEnd < 0 || tagEnd >= end) throw malformed()
    const pid = bytes.readUInt32LE(at + 4), tid = bytes.readUInt32LE(at + 8)
    const seconds = bytes.readUInt32LE(at + 12), nanos = bytes.readUInt32LE(at + 16)
    if (nanos >= 1e9) throw malformed()
    const time = new Date(seconds * 1000 + Math.floor(nanos / 1e6)).toISOString().slice(11)
    const level = '??VDIWEF'[bytes[at + 28]] || '?'
    const tag = clean(bytes.toString('utf8', at + 29, tagEnd))
    const message = bytes.toString('utf8', tagEnd + 1, end).replace(/\0$/, '')
    const parts = message.split(/\r\n?|\n/)
    for (let j = parts.length - 1; j >= 0; j--) {
      const line = time + ' ' + pid + ':' + tid + ' ' + level + '/' + tag + ': ' + clean(parts[j])
      size += Buffer.byteLength(line) + 1
      if (lines.length === maxLines || size > maxBytes) return { lines: lines.reverse(), truncated: true }
      lines.push(line)
    }
  }
  return { lines: lines.reverse(), truncated: truncated || count > maxLines }
}

export async function applicationLogs({ emulator, app, signal }) {
  signal?.throwIfAborted()
  const id = packageId(app)
  const serial = emulator?.id
  if (typeof serial !== 'string' || !/^emulator-\d{4}$/.test(serial) || typeof emulator.check !== 'function') throw lost()
  const port = Number(serial.slice(9))
  if (port < 5554 || port >= 5586 || port % 2) throw lost()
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
