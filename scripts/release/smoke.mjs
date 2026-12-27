// Exercise only the published files, from outside the checkout and with an
// empty temporary library. No installed Web Sim instance is used.
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { parseArgs, promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { unzipSync } from 'fflate'
import { commands } from '../../agent/protocol.mjs'

const {version} = JSON.parse(await readFile(new URL('../../package.json',import.meta.url),'utf8'))
const {values} = parseArgs({options:{
  dir:{type:'string',default:'dist/v'+version}, apps:{type:'boolean'}, browser:{type:'boolean'},
}})
const directory = resolve(values.dir)
const sums = (await readFile(join(directory,'SHA256SUMS'),'utf8')).split(/\r?\n/)
const os = {win32:'windows',darwin:'macos',linux:'linux'}[process.platform]
assert.ok(os && ['x64','arm64'].includes(process.arch),'Unsupported host '+process.platform+'-'+process.arch)
const archive = 'web-sim-'+os+'-'+process.arch+'.zip'
const name = os==='windows' ? 'web-sim.exe' : 'web-sim'
// Each example must import from a path outside the source tree. On hosts
// with Chromium, also drive the native buttons used by the quick start.
const counter = ['Tally','Taps recorded','＋ Add one','Tap recorded','1']
const samples = {
  'Tally.apk':counter, 'Tally.ipa':counter,
  'Daylight.ipa':['Daylight','Alpine Lake','Switch to Celsius','20°','°C'],
  'FocusDial.apk':['Focus Dial','Focus timer','Start','IN FOCUS','Pause'],
  'LocalAlerts.apk':['Local alerts'], 'TouchLab.apk':['Touch Lab'],
}
const examples = values.apps || values.browser ? Object.keys(samples) : []
const execute = promisify(execFile)
const info = {name:'web-sim-release-smoke',version}

async function extract(zip, files, dest) {
  const data = await readFile(join(directory,zip))
  const matches = sums.filter(line => line.slice(64)==='  '+zip)
  assert.deepEqual(matches,[createHash('sha256').update(data).digest('hex')+'  '+zip],'SHA-256 for '+zip)
  const missing = new Set(files)
  const contents = unzipSync(data,{filter:entry => {
    if (!files.includes(entry.name)) return false
    assert.ok(missing.delete(entry.name),'Duplicate entry '+entry.name)
    assert.ok(entry.originalSize>0 && entry.originalSize<(entry.name===name ? 512 : 32)*1024*1024)
    return true
  }})
  assert.equal(missing.size,0,'Missing files in '+zip+' '+[...missing])
  await mkdir(dest)
  for (const file of files) await writeFile(join(dest,file),contents[file],{flag:'wx'})
}

async function availablePort(port=0) {
  const server = createServer()
  server.listen({host:'127.0.0.1',port,exclusive:true})
  await once(server,'listening')
  const assigned = server.address().port
  await new Promise(resolve => server.close(resolve))
  return assigned
}

async function checkShell(origin) {
  const get = (path,options) => fetch(origin+path,{redirect:'error',signal:AbortSignal.timeout(15000),...options})
  for (const [path,type] of [['/','text/html'],['/ui/main.js','text/javascript'],
    ['/ui/ios-worker.js','text/javascript'],['/ui/import-worker.js','text/javascript'],
    ['/ios.wasm','application/wasm'],['/lzfse.wasm','application/wasm']]) {
    const response = await get(path)
    const {headers} = response
    assert.equal(response.status,200,path)
    assert.equal(headers.get('content-type').split(';')[0],type,path)
    assert.equal(headers.get('x-content-type-options'),'nosniff')
    assert.equal(headers.get('cross-origin-resource-policy'),'same-origin')
    assert.equal(headers.get('referrer-policy'),'no-referrer')
    const body = Buffer.from(await response.arrayBuffer())
    assert.ok(body.length>0 && body.length===Number(headers.get('content-length')),path)
    if (path==='/') assert.ok(body.includes('/ui/main.js') && body.includes('<title>Web Sim</title>'))
    if (type==='application/wasm') assert.ok(WebAssembly.validate(body),path)
    const tag = headers.get('etag')
    assert.ok(tag)
    assert.equal((await get(path,{headers:{'if-none-match':tag}})).status,304)
  }
  assert.equal((await get('/command',{method:'POST'})).status,403)
}

async function drive(cli, tool, {app, device, file}, cwd) {
  const [title,initial,label,result,also] = samples[file]
  if (!label) return
  const tab = await cli('open',app,device)
  assert.ok(tab.managed && tab.session)
  const session = tab.session
  try {
    const wait = text => tool('sim_wait',{session,screen:'app',text,timeout:30000})
    await wait(initial)
    await tool('sim_tap',{session,label})
    await wait(result)
    const tree = JSON.parse((await tool('sim_inspect',{session}))[0].text)
    assert.equal(tree.app,app)
    assert.equal(tree.device,device)
    assert.ok(tree.text.includes(also) && tree.text.includes(result))
    const image = (await tool('sim_screenshot',{session,maxWidth:320})).find(c => c.type==='image')
    assert.equal(image?.mimeType,'image/png')
    const bytes = Buffer.from(image.data,'base64')
    assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a')
    assert.equal(bytes.readUInt32BE(16),320)
    const capture = join('screenshots',file+'-'+device+'.png')
    await cli('screenshot',capture,'-s',session,'--max-width','320')
    assert.equal((await readFile(join(cwd,capture))).readUInt32BE(16),320)
    console.log(title+' passed on '+device+' with '+bytes.length+' PNG bytes')
  } finally { await cli('close',session) }
}

async function exercise(cli, command, args, options) {
  assert.deepEqual(await cli('sessions'),[])
  assert.deepEqual((await cli('apps')).builds,[])
  assert.ok((await cli('devices','Pixel 7')).some(d => d.id==='pixel-7' && d.os==='android'))
  const devices = {android:'pixel-7',ios:'iphone-18-pro'}
  const apps = []
  for (const file of examples) {
    const receipt = await cli('install',file)
    const platform = file.endsWith('.ipa') ? 'ios' : 'android'
    assert.ok(receipt.installed && !receipt.launched)
    assert.equal(receipt.title,samples[file][0])
    assert.deepEqual(receipt.platforms,[platform])
    apps.push({app:receipt.app,device:devices[platform],file})
  }
  assert.deepEqual((await cli('apps')).builds.map(b => b.id).sort(),apps.map(a => a.app).sort())
  const client = new Client(info)
  try {
    await client.connect(new StdioClientTransport({...options,command,args:[...args,'mcp']}))
    const tools = new Set((await client.listTools()).tools.map(t => t.name))
    assert.equal(tools.size,Object.keys(commands).length)
    for (const expected of [
      'sim_shake','sim_biometrics','sim_open_url','sim_clipboard',
      'sim_clear_data','sim_pinch','sim_motion','sim_logs',
      'sim_picker_respond','sim_record',
    ]) assert.ok(tools.has(expected),'Missing MCP tool '+expected)
    async function tool(name,params) {
      assert.ok(tools.has(name),name)
      const response = await client.callTool({name,arguments:params})
      assert.ok(!response.isError,name+' '+response.content[0]?.text)
      return response.content
    }
    assert.deepEqual(JSON.parse((await tool('sim_sessions',{}))[0].text),[])
    if (values.browser) for (const sample of apps) await drive(cli,tool,sample,options.cwd)
  } finally { await client.close() }
}

async function smoke(root) {
  const bin = join(root,'Web Sim 测试'), cwd = join(root,'caller folder')
  await extract(archive,[name,'LICENSE','THIRD-PARTY-NOTICES.txt','START-HERE.txt'],bin)
  if (examples.length) await extract('web-sim-examples.zip',examples,cwd)
  else await mkdir(cwd)
  const command = join(bin,name)
  await chmod(command,0o755)
  const env = {...getDefaultEnvironment(),WEB_SIM_HOME:join(root,'私有 Library'),HOME:root,
    TMPDIR:root,TMP:root,TEMP:root,NO_PROXY:'127.0.0.1,localhost'}
  if (process.env.WEB_SIM_CHROME) env.WEB_SIM_CHROME=process.env.WEB_SIM_CHROME
  const options = {cwd,env,windowsHide:true}
  const run = async (...args) => (await execute(command,args,{...options,timeout:60000,maxBuffer:16*1024*1024})).stdout
  assert.equal((await run('--version')).trim(),version)
  assert.match(await run('--help'),/web-sim mcp --serve/)
  const notices = await run('licenses')
  for (const file of ['LICENSE','THIRD-PARTY-NOTICES.txt'])
    assert.ok(notices.includes(await readFile(join(bin,file),'utf8')),file)
  assert.ok((await readFile(join(bin,'START-HERE.txt'),'utf8')).includes(version))

  const port = await availablePort(), origin = 'http://127.0.0.1:'+port
  const args = ['--port',String(port)]
  const cli = async (...rest) => JSON.parse(await run(...args,...rest,'--json'))
  async function launch(flags, check) {
    const child = spawn(command,[...args,...flags],{...options,stdio:['pipe','pipe','inherit']})
    const closed = once(child,'close')
    const lines = createInterface({input:child.stdout})
    try {
      const first = once(lines,'line',{signal:AbortSignal.timeout(30000)})
      if (flags[0]==='mcp') child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',
        params:{protocolVersion:'2025-06-18',clientInfo:info,capabilities:{}}})+'\n')
      const [line] = await Promise.race([first,closed.then(([code]) => {throw new Error('Early exit '+code)})])
      await check(line,child)
    } finally {
      lines.close()
      if (child.exitCode===null && child.signalCode===null) child.kill()
      const force = setTimeout(() => child.kill('SIGKILL'),10000)
      try { await closed } finally { clearTimeout(force) }
    }
  }
  await launch(['serve','--no-open'],async line => {
    assert.ok(line.includes(origin),line)
    await checkShell(origin)
    await exercise(cli,command,args,options)
  })

  // The SDK terminates a stuck subprocess when close() times out. Observe
  // a separate managed instance directly so a forced exit cannot pass.
  await launch(['mcp','--serve'],async (line,child) => {
    assert.ok(JSON.parse(line).result?.serverInfo)
    assert.deepEqual(await cli('sessions'),[])
    const ended = once(child,'close',{signal:AbortSignal.timeout(15000)})
    child.stdin.end()
    assert.deepEqual(await ended,[0,null])
  })
  await availablePort(port)
  console.log(archive+' passed CLI, HTTP, MCP and managed shutdown'+(examples.length?' with '+examples.length+' example imports':''))
}

// Chromium creates Unix sockets inside TMPDIR. A second level below
// macOS's per-user temp directory can exceed the socket path length.
const root = await mkdtemp(join(process.platform==='darwin'?'/tmp':tmpdir(),'ws-smoke-'))
try { await smoke(root) }
finally { await rm(root,{recursive:true,force:true,maxRetries:6,retryDelay:200}) }
