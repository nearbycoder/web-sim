import { spawn } from 'node:child_process'
import { delimiter, isAbsolute } from 'node:path'

// Never forward the Studio server's environment to the compiler. In
// particular, relative PATH entries must not resolve inside a project.
function environment(command, cwd) {
  const names = ['HOME', 'USER', 'LOGNAME', 'LANG', 'TMPDIR', 'DEVELOPER_DIR']
  if (command === 'ssh') names.push('SSH_AUTH_SOCK')
  const env = Object.fromEntries(names.filter(k => process.env[k]).map(k => [k, process.env[k]]))
  env.PATH = (process.env.PATH || '').split(delimiter).filter(isAbsolute).join(delimiter) || '/usr/bin:/bin'
  if (cwd) env.TMPDIR = cwd
  return env
}

export function run(command, args, { cwd, signal, timeout, maxBytes = 1024 * 1024, request } = {}) {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd, env: environment(command, cwd), detached: true, stdio: [request ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    })
    const out = [], err = []
    let bytes = 0, diagnostics = 0, failure, force
    const label = request ? (command === 'ssh' ? 'Mac SSH connection' : 'Apple runner') : command
    const timer = setTimeout(() => stop(new Error(`${label} timed out.`)), timeout)
    function kill(sig) {
      if (!child.pid) return
      try { process.kill(-child.pid, sig) } catch { /* already exited */ }
    }
    function stop(error) {
      if (failure) return
      failure = error
      // EOF cancels even a remote runner. Give it a chance to remove its
      // temporary directory before forcibly closing the transport.
      if (request) child.stdin.end()
      else kill('SIGTERM')
      force = setTimeout(() => kill('SIGKILL'), request ? 5000 : 1500)
    }
    const cancel = () => stop(signal.reason)
    signal?.addEventListener('abort', cancel, { once: true })
    child.stdout.on('data', chunk => {
      bytes += chunk.length
      if (bytes > maxBytes) stop(new Error(`${label} output exceeds the size limit.`))
      else if (!failure) out.push(chunk)
    })
    child.stderr.on('data', chunk => {
      diagnostics += chunk.length
      if (diagnostics > 256 * 1024) stop(new Error(`${label} diagnostics exceed the size limit.`))
      else if (!failure && !request) err.push(chunk)
    })
    child.on('error', () => stop(new Error(`Could not start ${label}. Check the installation.`)))
    child.on('close', code => {
      clearTimeout(timer)
      clearTimeout(force)
      signal?.removeEventListener('abort', cancel)
      if (failure) return reject(failure)
      if (code === 0) return resolve(Buffer.concat(out))
      if (request) {
        const hint = command === 'ssh' ? 'Check the SSH profile, known host key, public-key login and Mac runner.' :
          'Check the Studio installation and Node.js version.'
        return reject(new Error(`${label} failed. ${hint}`))
      }
      let text = Buffer.concat([...err, ...out]).toString('utf8')
      if (cwd) text = text.replaceAll(cwd + '/ios/Sources/', '').replaceAll(cwd + '/', '')
      if (process.env.HOME) text = text.replaceAll(process.env.HOME + '/', '~/')
      const messages = text.split(/\r?\n/).filter(line => /\berror:|^error\b/i.test(line))
      const detail = (messages.length ? messages.join('\n') : text).trim().slice(0, 4096)
      reject(new Error(`${label} failed. ${detail}`.trim()))
    })
    if (request) {
      // Keep stdin open until the response arrives or the caller cancels.
      child.stdin.on('error', () => { /* process close reports SSH/startup failures */ })
      child.stdin.write(request)
    }
  })
}
