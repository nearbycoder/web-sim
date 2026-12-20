import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve, win32 } from 'node:path'
import test from 'node:test'
import { controlLocation, localEndpoint, project, socketPath } from '../agent/client.mjs'
import { agent } from '../agent/rules.mjs'
import { observations } from '../runtime/agent.mjs'
import { chromePaths, listenControl } from '../runtime/control.mjs'

const windows = process.platform === 'win32'
const port = 47101

async function temporary(t) {
  const root = await mkdtemp(join(tmpdir(),'web-sim-ipc-'))
  t.after(() => rm(root,{recursive:true,force:true}))
  return root
}

async function close(server) {
  if (!server.listening) return
  const closed = once(server,'close')
  server.close()
  server.closeAllConnections()
  await closed
}

function send(socketPath, authorization) {
  return new Promise((resolve,reject) => {
    const headers = authorization ? {authorization} : {}
    const req = request({socketPath,headers,method:'POST',path:agent.command_endpoint(),agent:false},res => {
      res.resume()
      res.on('end',() => resolve(res.statusCode))
      res.on('error',reject)
    })
    req.on('error',reject)
    req.end('{"name":"sessions","args":{}}')
  })
}

test('private control requests require the current launch credential before dispatch',async t => {
  const root = await temporary(t)
  const loc = controlLocation(port,root,true)
  let dispatches = 0
  const listen = async () => {
    const server = await listenControl(port,(req,res) => { dispatches++; res.writeHead(204).end() },loc)
    t.after(() => close(server))
    return server
  }
  const first = await listen()
  const key = await readFile(loc.credentials,'utf8')
  const path = first.address()
  assert.equal(typeof path,'string')
  assert.match(key,/^[0-9a-f]{64}$/)
  assert.ok(!path.includes(key))
  assert.equal(path,localEndpoint(loc,key))
  if (windows) {
    assert.ok(path.startsWith('\\\\.\\pipe\\web-sim-'))
    assert.equal(win32.dirname(loc.credentials),join(root,'.work','control'))
    // Check the effective DACL, independent of the OS display language.
    execFileSync(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
      ['-NoProfile','-NonInteractive','-Command',`
        $ErrorActionPreference='Stop'
        $acl=[System.IO.File]::GetAccessControl($env:WEB_SIM_TEST_KEY)
        $entries=$acl.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier])
        if (-not $acl.AreAccessRulesProtected -or $entries.Count -ne 1 -or
            $entries[0].IdentityReference.Value -ne [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value) { exit 1 }
      `],{windowsHide:true,env:{...process.env,WEB_SIM_TEST_KEY:loc.credentials}})
  } else {
    const socket = await lstat(path), secret = await lstat(loc.credentials)
    assert.ok(socket.isSocket())
    assert.equal(socket.uid,process.getuid())
    assert.equal(socket.mode & 0o777,0o600)
    assert.equal(secret.mode & 0o777,0o600)
  }
  assert.equal(await send(path),403)
  assert.equal(await send(path,'Bearer wrong'),403)
  assert.equal(await send(path,'Bearer '+'0'.repeat(64)),403)
  assert.equal(await send(path,['Bearer '+key,'Bearer '+key]),403)
  assert.equal(dispatches,0)
  assert.equal(await send(path,'Bearer '+key),204)
  assert.equal(dispatches,1)
  await close(first)
  await assert.rejects(lstat(loc.credentials),{code:'ENOENT'})
  const second = await listen()
  const next = await readFile(loc.credentials,'utf8')
  assert.notEqual(next,key)
  if (windows) assert.notEqual(second.address(),path)
  assert.equal(await send(second.address(),'Bearer '+key),403)
  assert.equal(await send(second.address(),'Bearer '+next),204)
  assert.equal(dispatches,2)
  // A late shutdown must not remove a newer launch's credential.
  await writeFile(loc.credentials,'f'.repeat(64))
  await close(second)
  assert.equal(await readFile(loc.credentials,'utf8'),'f'.repeat(64))
})

test('only disposable macOS browser sessions use an isolated keychain', () => {
  for (const platform of ['win32', 'linux', 'darwin']) {
    const args = observations.command('chrome_args', {
      profile:'/tmp/test profile', port, token:'test', query:'', platform,
    })
    assert.equal(args.includes('--use-mock-keychain'),platform==='darwin')
    assert.ok(args.includes('--user-data-dir=/tmp/test profile'))
    assert.ok(args.includes('--headless'))
  }
})

test('project identity stays independent of the command working directory',() => {
  assert.equal(project,resolve(import.meta.dirname,'..'))
  assert.throws(() => controlLocation(Number.NaN),/port/)
  assert.notDeepEqual(controlLocation(port),controlLocation(port+1))
  assert.notDeepEqual(controlLocation(port),controlLocation(port,join(project,'other')))
  if (!windows) assert.equal(socketPath(port),controlLocation(port).path)
})

if (!windows) {
  test('a long UTF-8 project path selects a short owner-only socket directory and cleans it up',async t => {
    const root = join(await temporary(t),'東京'.repeat(25))
    const loc = controlLocation(port,root,true)
    assert.ok(loc.short)
    assert.ok(Buffer.byteLength(loc.path)<=103)
    assert.notEqual(controlLocation(port,root+'x',true).directory,loc.directory)
    const local = await listenControl(port,(req,res) => res.writeHead(204).end(),loc)
    t.after(() => close(local))
    const dir = await lstat(loc.directory)
    assert.equal(dir.uid,process.getuid())
    assert.equal(dir.mode & 0o777,0o700)
    const key = await readFile(loc.credentials,'utf8')
    assert.equal(await send(loc.path,'Bearer '+key),204)
    await close(local)
    await assert.rejects(lstat(loc.directory),{code:'ENOENT'})
  })

  test('an unsafe socket directory, symlink, or ordinary file is never claimed',async t => {
    const dir = await temporary(t)
    const loc = controlLocation(port,join(dir,'x'.repeat(140)),false)
    await symlink(dir,loc.directory)
    t.after(() => rm(loc.directory,{recursive:true,force:true}))
    await assert.rejects(listenControl(port,()=>{},loc),/private control directory/)
    await rm(loc.directory)
    await mkdir(loc.directory,{mode:0o700})
    await chmod(loc.directory,0o755)
    await assert.rejects(listenControl(port,()=>{},loc),/private control directory/)
    await chmod(loc.directory,0o700)
    await writeFile(loc.path,'unrelated data')
    await assert.rejects(listenControl(port,()=>{},loc),/existing Web Sim socket/)
    assert.equal(await readFile(loc.path,'utf8'),'unrelated data')
  })
}

test('browser search covers the two macOS application roots and the Linux executable names',() => {
  const mac = chromePaths('darwin',{PATH:':.:relative:/opt/bin'},'/Users/Test User')
  assert.equal(mac[0],'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
  assert.ok(mac.includes('/Users/Test User/Applications/Chromium.app/Contents/MacOS/Chromium'))
  assert.ok(mac.includes('/opt/bin/google-chrome'))
  assert.ok(mac.every(p => p.startsWith('/')))
  assert.deepEqual(chromePaths('linux',{PATH:'/bin::.:/bin'},'/home/test'),
    ['/bin/google-chrome-stable','/bin/google-chrome','/bin/chromium','/bin/chromium-browser'])
  assert.ok(chromePaths('linux',{},'/home/test').includes('/snap/bin/chromium'))
})

test('Windows search respects account and machine installs, spaces, quotes and the PATH delimiter',() => {
  const paths = chromePaths('win32',{
    ProgramFiles:'C:/Program Files',ProgramW6432:'C:/Program Files',
    'ProgramFiles(x86)':'C:/Program Files (x86)',LOCALAPPDATA:'D:/Local AppData',
    Path:';"C:/Chrome for testing";.;relative;D:/bin;//example.invalid/chrome;/other;',
  },'C:/Users/test')
  assert.equal(paths[0],win32.normalize('C:/Program Files/Google/Chrome/Application/chrome.exe'))
  assert.ok(paths.includes(win32.normalize('C:/Program Files (x86)/Chromium/Application/chrome.exe')))
  assert.ok(paths.includes(win32.normalize('D:/Local AppData/Google/Chrome/Application/chrome.exe')))
  assert.ok(paths.includes(win32.normalize('C:/Chrome for testing/chrome.exe')))
  assert.ok(paths.includes(win32.normalize('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')))
  assert.ok(paths.every(p => /^[CD]:/.test(p) && p.endsWith('.exe')))
  assert.equal(new Set(paths).size,paths.length)
})
