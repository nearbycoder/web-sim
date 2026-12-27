// Only the server's disposable emulator handle is accepted. Never discover a
// device, change ADB's default target or let callers supply ADB command words.
import childProcess from 'node:child_process'
import { join } from 'node:path'
import { crc32 } from 'node:zlib'
import { packageId, sdk } from './android/adb.mjs'

const adb = join(sdk, 'platform-tools', 'adb')
const maxFrame = 16 * 1024 * 1024
const signature = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
const failure = (code, message) => Object.assign(new Error(message), { code })
const invalidFrame = () => failure('INVALID_FRAME', 'The Studio emulator returned an invalid or oversized PNG frame.')

// Verify the capture without inflating it. ADB can return text on stdout when
// screencap fails. Never retain dimensions from a partial or failed capture.
function dimensions(png) {
  if (!Buffer.isBuffer(png) || png.length > maxFrame || png.length < 57 ||
      !png.subarray(0, signature.length).equals(signature)) throw invalidFrame()
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20)
  if (!width || !height || width > 8192 || height > 8192 || width * height > 16777216) throw invalidFrame()
  let pixels = false
  for (let at = 8; at + 12 <= png.length;) {
    const size = png.readUInt32BE(at), end = at + 8 + size
    if (end + 4 > png.length || crc32(png.subarray(at + 4, end)) !== png.readUInt32BE(end)) throw invalidFrame()
    const kind = png.toString('latin1', at + 4, at + 8)
    if (kind === 'IHDR' && at !== 8) throw invalidFrame()
    if (kind === 'IDAT' && size) pixels = true
    if (kind === 'IEND') {
      if (pixels && !size && end + 4 === png.length) return { width, height }
      throw invalidFrame()
    }
    at = end + 4
  }
  throw invalidFrame()
}

function foreground(dump, id) {
  const lines = dump.toString('utf8').split(/\r?\n/).map(line => line.trim())
  function field(...names) {
    const found = lines.filter(line => names.some(name => line.startsWith(name + '=')))
    return found.length === 1 ? found[0].slice(found[0].indexOf('=') + 1) : ''
  }
  const windowName = value => /^Window\{[a-f0-9]+ u0 ([^{}]+)\}$/i.exec(value)?.[1]
  const owns = component => component?.startsWith(id + '/') && /^[.a-zA-Z_$][\w.$]*$/.test(component.slice(id.length + 1))
  const activity = /^ActivityRecord\{[a-f0-9]+ u0 (\S+) t\d+\}$/i.exec(field('mFocusedApp'))?.[1]
  if (!owns(activity)) return false
  const current = windowName(field('mCurrentFocus'))
  if (owns(current)) return true
  // The IME can have its own focused window. A background activity alone is
  // insufficient evidence that the keyboard is editing this app.
  return current === 'InputMethod' && owns(windowName(field('imeInputTarget', 'mImeInputTarget')))
}

const keys = new Map(Object.entries({
  Back: 4, ArrowUp: 19, ArrowDown: 20, ArrowLeft: 21, ArrowRight: 22,
  Tab: 61, ' ': 62, Enter: 66, Backspace: 67, Delete: 112,
  '*': 17, '#': 18, ',': 55, '.': 56, '-': 69, '=': 70, '[': 71, ']': 72,
  ';': 74, "'": 75, '/': 76, '@': 77, '+': 81,
}))
for (let i = 0; i < 26; i++) keys.set(String.fromCharCode(97 + i), 29 + i)
for (let i = 0; i < 10; i++) keys.set(String(i), 7 + i)

function inputArgs(action, screen) {
  const invalid = () => failure('INVALID_INPUT', 'Expected a supported emulator key, normalized tap or swipe.')
  if (!action || ![Object.prototype, null].includes(Object.getPrototypeOf(action))) throw invalid()
  const { type, key, x, y, toX, toY, duration } = action
  const count = Object.keys(action).length
  if (type === 'key' && count === 2 && keys.has(key)) return ['keyevent', String(keys.get(key))]
  const swipe = type === 'swipe'
  const coordinates = swipe ? [x, y, toX, toY] : [x, y]
  if ((swipe ? count !== 6 || !Number.isInteger(duration) || duration < 1 || duration > 2000 :
    type !== 'tap' || count !== 3) || !coordinates.every(n => Number.isFinite(n) && n >= 0 && n <= 1)) throw invalid()
  if (!screen) throw failure('FRAME_REQUIRED', 'Wait for the next emulator frame before sending a gesture.')
  const pixels = coordinates.map((n, i) => String(Math.round(n * ((i % 2 ? screen.height : screen.width) - 1))))
  return swipe ? ['swipe', ...pixels, String(duration)] : ['tap', ...pixels]
}

export function emulatorDisplay({ emulator, app, signal }) {
  const id = packageId(app)
  const serial = emulator?.id
  const lost = () => failure('EMULATOR_OWNERSHIP', 'Studio no longer owns this emulator. Start a new session.')
  if (typeof serial !== 'string' || !/^emulator-[1-9]\d{0,4}$/.test(serial) ||
      Number(serial.slice(9)) > 65535 || typeof emulator.check !== 'function') throw lost()
  let screen, closed = false
  function revoked() {
    if (emulator.id !== serial) closed = true
    return closed
  }

  async function verify() {
    signal?.throwIfAborted()
    if (revoked()) throw lost()
    const limit = AbortSignal.timeout(5000)
    const stop = signal ? AbortSignal.any([signal, limit]) : limit
    let abort
    try {
      const result = await Promise.race([
        new Promise((_, reject) => {
          abort = () => reject(stop.reason)
          stop.addEventListener('abort', abort, { once: true })
        }),
        emulator.check(),
      ])
      if (result === false) throw lost()
      stop.throwIfAborted()
    } catch {
      closed = true
      signal?.throwIfAborted()
      throw lost()
    } finally {
      if (abort) stop.removeEventListener('abort', abort)
    }
  }

  async function run(args, capture = false) {
    await verify()
    signal?.throwIfAborted()
    if (revoked()) throw lost()
    return new Promise((resolve, reject) => {
      childProcess.execFile(adb, ['-s', serial, ...args], {
        encoding: 'buffer', signal, timeout: 5000, killSignal: 'SIGKILL',
        maxBuffer: capture ? maxFrame : 1024 * 1024,
      }, (error, stdout) => {
        if (signal?.aborted) return reject(signal.reason)
        if (revoked()) return reject(lost())
        if (!error) return resolve(stdout)
        if (capture && error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return reject(invalidFrame())
        if (error.killed) return reject(failure('ADB_TIMEOUT', 'The Studio emulator did not respond in time.'))
        reject(failure('ADB_ERROR', 'Could not communicate with the Studio emulator.'))
      })
    })
  }
  async function requireApp() {
    const dump = await run(['shell', 'dumpsys', 'window', 'displays'])
    if (!foreground(dump, id)) throw failure('APP_NOT_FOREGROUND', 'The app is not in the foreground on the Studio emulator.')
  }

  return {
    async frame() {
      try {
        await requireApp()
        const png = await run(['exec-out', 'screencap', '-p'], true)
        const size = dimensions(png)
        // Discard frames captured during an app switch.
        await requireApp()
        screen = size
        return png
      } catch (error) {
        screen = undefined
        throw error
      }
    },
    async input(action) {
      signal?.throwIfAborted()
      if (revoked()) throw lost()
      const args = inputArgs(action, screen)
      try {
        await requireApp()
        await run(['shell', 'input', ...args])
      } catch (error) {
        screen = undefined
        throw error
      }
    },
  }
}
