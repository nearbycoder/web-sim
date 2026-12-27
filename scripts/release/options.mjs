import { homedir } from 'node:os'
import { resolve } from 'node:path'
import makeReleaseOptions from '../../runtime/wasm/release-options.mjs'

const core = makeReleaseOptions({})

// Use the same directory from Finder/Explorer, an MCP client and a shell.
// The caller's working directory is reserved for files they name explicitly.
export function dataRoot(env = process.env) {
  const home = core.data_root_candidate(
    env.WEB_SIM_HOME || '', env.LOCALAPPDATA || '', env.XDG_DATA_HOME || '',
    homedir(), process.platform)
  if (!core.valid_data_root(home, process.platform === 'win32')) {
    throw new Error('WEB_SIM_HOME must be an absolute local directory.')
  }
  return resolve(home)
}

// Global switches precede CLI commands. Never consume "text", "run" or
// "install" payloads, even when a value happens to look like a switch.
export function options(argv, defaultPort = '4173') {
  const args = [...argv]
  let port = defaultPort, open = true, managed = false
  function flags(mode) {
    while (args.length) {
      const option = args[0]
      const kind = core.option_kind(option, mode === 'mcp')
      if (kind === 1) { args.shift(); port = args.shift() }
      else if (kind === 2) { args.shift(); port = option.slice(7) }
      else if (kind === 3) { args.shift(); open = false }
      else if (kind === 4) { args.shift(); managed = true }
      else break
    }
  }
  flags()
  const name = args[0]
  const mode = core.launch_mode(typeof name === 'string' ? name : '')
  if (mode !== 'cli') {
    if (name === mode) args.shift()
    flags(mode)
    let file
    if (mode === 'serve' && args[0] && core.archive_name(args[0])) file = resolve(args.shift())
    flags(mode)
    if (args.length) throw new Error('Unexpected launch argument. Run web-sim --help for usage.')
    return {mode, open, managed, port: checkPort(port), file}
  }
  if (!open) throw new Error('Use --no-open with web-sim serve or an app path.')
  return {mode:'cli', args, port: checkPort(port)}
}

function checkPort(value) {
  const port = core.port_number(typeof value === 'string' ? value : '')
  if (!port) throw new Error('Choose a port from 1 to 65535 with --port.')
  return port
}
