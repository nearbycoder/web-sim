// Bundled as an ES module into the standalone Node executable.
import { spawn } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { getAsset } from 'node:sea'
import { dataRoot, options } from './options.mjs'
import { version } from '../../package.json'

function showHelp() {
  console.log(`Web Sim ${version}  •  Local iOS and Android testing

  web-sim                         Open the simulator in your browser
  web-sim MyApp.apk               Install a build and open it in a new tab
  web-sim MyApp.ipa               Run an unencrypted ARM64 iOS device build
  web-sim serve --no-open         Run in the foreground without opening a tab
  web-sim --port 4400 sessions    Target another local port (default 4173)
  web-sim install MyApp.apk --launch
                                  Install in a running simulator and launch
  web-sim mcp                     Connect an MCP client over standard I/O
  web-sim mcp --serve             Start a local server if needed for MCP
  web-sim licenses                Print Web Sim and third-party license texts
  web-sim --version               Print the Web Sim version

Set WEB_SIM_HOME to an absolute directory to keep another local library.
Use a recent Chromium browser. Run only builds you trust.

CLI commands`)
}

function openBrowser(url) {
  const [exe, ...args] = process.platform === 'win32'
    ? [join(process.env.SystemRoot || 'C:\\Windows','System32','rundll32.exe'), 'url.dll,FileProtocolHandler', url]
    : process.platform === 'darwin' ? ['/usr/bin/open', url] : ['xdg-open', url]
  const child = spawn(exe, args, {stdio:'ignore', windowsHide:true})
  const fallback = () => console.error('Open ' + url + ' in a Chromium browser.')
  child.once('error', fallback)
  child.once('exit', code => { if (code) fallback() })
  child.unref()
}

async function localServer(port) {
  const cwd = process.cwd()
  await mkdir(process.env.WEB_SIM_HOME, {recursive:true, mode:0o700})
  process.chdir(process.env.WEB_SIM_HOME)
  try {
    return await import('../../runtime/server.mjs')
  } catch (error) {
    if (error.code !== 'EADDRINUSE') throw error
    // A second launch may reuse our own server. Never open a browser or
    // hand an app path to an unrelated listener which owns the same port.
    try {
      const { run } = await import('../../agent/client.mjs')
      await run('sessions', {}, {signal:AbortSignal.timeout(2500)})
    } catch {
      throw new Error(`Port ${port} is in use. Choose another with web-sim --port ${port === 65535 ? 4173 : port + 1}.`)
    }
    process.chdir(cwd)
  }
}

async function main() {
  const argv = process.argv.slice(2)
  if (argv.length === 1) {
    if (['--version', '-v', 'version'].includes(argv[0])) return console.log(version)
    if (argv[0] === 'licenses') {
      for (const name of ['LICENSE', 'THIRD-PARTY-NOTICES.txt']) process.stdout.write(getAsset(name, 'utf8') + '\n')
      return
    }
    if (['-h', '--help', 'help'].includes(argv[0])) {
      showHelp()
      const { cliHelp } = await import('../../agent/protocol.mjs')
      return console.log(cliHelp())
    }
  }
  const opts = options(argv, process.env.PORT || '4173')
  process.env.WEB_SIM_HOME = dataRoot()
  process.env.PORT = String(opts.port)
  if (process.platform !== 'win32') process.umask(0o077)
  if (opts.mode === 'cli') {
    process.argv.splice(2, argv.length, ...opts.args)
    await import('../../agent/cli.mjs')
    return
  }
  const server = (opts.mode === 'serve' || opts.managed) && await localServer(opts.port)
  try {
    if (opts.mode === 'mcp') {
      if (server) process.stdin.once('end', server.shutdown)
      await import('../../agent/mcp.mjs')
      return
    }
    const url = new URL('http://127.0.0.1:' + opts.port)
    if (opts.file) {
      const { run } = await import('../../agent/client.mjs')
      const { app } = await run('install', {path:opts.file})
      url.searchParams.set('app', app)
    }
    console.log('Web Sim ' + version + '  ' + url.href)
    if (server) console.log('Press Ctrl+C to stop the local server.')
    if (opts.open) openBrowser(url.href)
  } catch (error) {
    if (server) server.shutdown()
    throw error
  }
}

process.stdout.on('error', error => {
  if (error.code !== 'EPIPE') throw error
})
try { await main() }
catch (error) { console.error('Web Sim: ' + error.message); process.exitCode = 1 }
