import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import makeStudioDeviceAdb from '../../../runtime/wasm/studio-device-adb.mjs'
import { deviceWork, java } from './adb.mjs'

const deviceAdb = makeStudioDeviceAdb({})

const bridge = fileURLToPath(new URL('./AndroidDebugger.java', import.meta.url))

export function breakpointArgs(breakpoints) {
  if (!Array.isArray(breakpoints) || breakpoints.length > 256)
    throw new Error('Expected up to 256 Android breakpoints.')
  const locations = new Map()
  for (const point of breakpoints) {
    const { path, line } = point || {}
    if (typeof path !== 'string' || typeof line !== 'number')
      throw new Error('A breakpoint needs an Android source path and a positive line number.')
    const key = deviceAdb.breakpoint_key(path, line)
    if (!key)
      throw new Error('A breakpoint needs an Android source path and a positive line number.')
    locations.set(key, [path, key.slice(path.length + 1)])
  }
  return [...locations.values()].flat()
}

// JDK source-file mode compiles the fixed adapter in memory. Breakpoint paths
// are program arguments, never compiler inputs or classpath entries.
export function attach({ id, port, args, signal, onEvent }) {
  const child = spawn(java, [
    '-Xmx256m', '-XX:TieredStopAtLevel=1', '-XX:-UsePerfData', '-Dfile.encoding=UTF-8',
    '-Djava.io.tmpdir=' + deviceWork, '--add-modules', 'jdk.jdi', '--source', '21',
    bridge, port, id, ...args,
  ], { cwd: deviceWork, stdio: ['pipe', 'pipe', 'pipe'] })
  const ready = Promise.withResolvers(), done = Promise.withResolvers()
  let attached = false, closing = false, failure, killTimer, diagnostics = ''
  const timeout = setTimeout(() => fail(new Error('Debugger attach timed out. Check that the debug build is running and close any other debugger.')), 20000)

  function close() {
    if (closing) return
    closing = true
    clearTimeout(timeout)
    child.stdin.end('stop\n')
    killTimer = setTimeout(() => child.kill('SIGKILL'), 3000).unref()
  }

  async function command(action) {
    if (action === 'stop') {
      close()
      return done.promise
    }
    if (!['pause', 'resume', 'step'].includes(action)) throw new Error('Unknown Android debugger command.')
    if (closing) throw new Error('The Android debugger is disconnected.')
    await new Promise((resolve, reject) => {
      child.stdin.write(action + '\n', error => error ? reject(error) : resolve())
    })
  }

  function fail(error) {
    if (closing) return
    failure = error
    close()
  }

  function emit(event) {
    try { onEvent(event) }
    catch (error) { fail(error) }
  }

  signal?.addEventListener('abort', close, { once: true })
  child.on('error', fail)
  child.stdin.on('error', fail)
  child.stderr.setEncoding('utf8').on('data', data => { diagnostics = (diagnostics + data).slice(-2048) })
  createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', line => {
    if (closing) return
    let event
    try { event = JSON.parse(line) }
    catch { return fail(new Error('Invalid response from the JDK debugger.')) }
    if (event.type === 'error') return fail(new Error(event.message))
    if (event.type === 'ready') {
      clearTimeout(timeout)
      attached = true
      ready.resolve({ command, close })
    }
    emit(event)
  })
  child.once('close', code => {
    clearTimeout(timeout)
    clearTimeout(killTimer)
    signal?.removeEventListener('abort', close)
    if (!closing && code !== 0) failure ??= new Error(diagnostics.trim() || 'The JDK debugger exited unexpectedly.')
    closing = true
    if (!attached) ready.reject(signal?.reason || failure || new Error('Could not attach to the Android app.'))
    else {
      if (failure) emit({ type: 'error', message: failure.message })
      emit({ type: 'end', message: 'Android debugger disconnected.' })
    }
    done.resolve()
  })
  return ready.promise
}
