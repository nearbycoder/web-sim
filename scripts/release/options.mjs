import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'

// Use the same directory from Finder/Explorer, an MCP client and a shell.
// The caller's working directory is reserved for files they name explicitly.
export function dataRoot(env = process.env) {
  const home = env.WEB_SIM_HOME || (process.platform === 'win32'
    ? join(env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'Web Sim')
    : process.platform === 'darwin'
      ? join(homedir(), 'Library', 'Application Support', 'Web Sim')
      : join(env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'web-sim'))
  if (!isAbsolute(home) || (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(home))) {
    throw new Error('WEB_SIM_HOME must be an absolute local directory.')
  }
  return resolve(home)
}

const archive = /\.(?:apk|ipa|app\.zip)$|-ios-unsigned\.zip$/i

// Global switches precede CLI commands. Never consume "text", "run" or
// "install" payloads, even when a value happens to look like a switch.
export function options(argv, defaultPort = '4173') {
  const args = [...argv]
  let port = defaultPort, open = true, managed = false
  function flags(mode) {
    while (args.length) {
      const option = args[0]
      if (option === '--port') { args.shift(); port = args.shift() }
      else if (option.startsWith('--port=')) { args.shift(); port = option.slice(7) }
      else if (option === '--no-open' && mode !== 'mcp') { args.shift(); open = false }
      else if (option === '--serve' && mode === 'mcp') { args.shift(); managed = true }
      else break
    }
  }
  flags()
  const name = args[0]
  if (!name || name === 'serve' || name === 'mcp' || archive.test(name)) {
    const mode = name === 'mcp' ? 'mcp' : 'serve'
    if (name === mode) args.shift()
    flags(mode)
    let file
    if (mode === 'serve' && args[0] && archive.test(args[0])) file = resolve(args.shift())
    flags(mode)
    if (args.length) throw new Error('Unexpected launch argument. Run web-sim --help for usage.')
    return {mode, open, managed, port: checkPort(port), file}
  }
  if (!open) throw new Error('Use --no-open with web-sim serve or an app path.')
  return {mode:'cli', args, port: checkPort(port)}
}

function checkPort(value) {
  if (!/^[0-9]{1,5}$/.test(value) || +value < 1 || +value > 65535)
    throw new Error('Choose a port from 1 to 65535 with --port.')
  return Number(value)
}
