import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { unzipSync, zipSync } from 'fflate'
import { unpackIPA } from '../../runtime/ios/package.mjs'
import { arm64Fixture } from '../../tests/arm64-fixture.mjs'
import { appleStatus, buildApple } from '../device/apple.mjs'
import { exportProjects } from '../export/projects.mjs'
import { artifactStore } from '../host/artifacts.mjs'
import { deviceRoutes } from '../host/device.mjs'

const scratch = fileURLToPath(new URL('../../.work/studio/apple-device/', import.meta.url))
const runner = fileURLToPath(new URL('../device/apple/runner.mjs', import.meta.url))
const app = { name: 'Day Mark', id: 'dev.websim.daymark' }
const objc = { 'main.m': '#import "UI/Title.h"\nint main() { return 0; }', 'UI/Title.h': '// Title' }
const swift = { 'ContentView.swift': 'import SwiftUI\nstruct ContentView: View { var body: some View { Text("Hi") } }' }
const archive = await exportProjects({ app, ios: objc })
const phone = 'AB123456-1234-ABCD-1234-123456789DEF'
const program = arm64Fixture(words => words(0x200, 0xd65f03c0))

// The subprocess PATH contains just Node and these stand-ins. A fake SSH
// process loads the installed runner with its real stdin/stdout protocol.
async function tool() {
  const { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, truncateSync, writeFileSync } =
    await import('node:fs')
  const { basename, dirname, join } = await import('node:path')
  const { pathToFileURL } = await import('node:url')
  const { HOME: home } = process.env
  const command = basename(process.argv[1]), args = process.argv.slice(2)
  const mode = readFileSync(join(home, 'mode'), 'utf8')
  const record = data => appendFileSync(join(home, 'calls'), JSON.stringify({ command, args, ...data }) + '\n')
  const after = key => args[args.indexOf(key) + 1]
  if (process.env.UNRELATED_SERVER_VALUE || process.env.STUDIO_APPLE_TEAM) throw new Error('Unexpected environment')
  if (command !== 'ssh' && process.env.TMPDIR !== process.cwd()) throw new Error('Unscoped temporary output')
  if (command === 'ssh') {
    record()
    if (mode === 'failed-ssh') { console.error('private SSH diagnostics'); process.exit(255) }
    if (mode === 'banner') { console.log('Welcome!'); return }
    if (mode === 'truncated') {
      console.log(JSON.stringify({ version: 1, action: 'package', detail: 'done', size: 7000 }))
      return
    }
    if (mode === 'oversized') { process.stdout.write(Buffer.alloc(70000)); return }
    if (args.at(-1) !== 'exec node "$HOME/.web-sim-studio/apple-runner.mjs"') throw new Error('Wrong command')
    await import(pathToFileURL(join(home, '.web-sim-studio', 'apple-runner.mjs')))
  } else if (command === 'xcodebuild' && args[0] === '-version') {
    record()
    console.log(mode === 'no-sdk' ? 'Command Line Tools only' : 'Xcode 16.3\nBuild version 16E140')
  } else if (command === 'xcrun') {
    record()
    if (args[0] === '--sdk') { console.log('18.4'); return }
    if (args[0] !== 'devicectl') throw new Error('Unexpected xcrun tool')
    const device = {
      identifier: 'AB123456-1234-ABCD-1234-123456789DEF', deviceProperties: { name: 'Test iPhone' },
      hardwareProperties: { reality: 'physical', deviceType: 'iPhone', platform: 'iOS' },
      connectionProperties: { tunnelState: 'connected', pairingState: 'paired' },
    }
    const devices = [device,
      { ...device, identifier: 'offline', connectionProperties: { ...device.connectionProperties, tunnelState: 'unavailable' } },
      { ...device, identifier: 'unpaired', connectionProperties: { ...device.connectionProperties, pairingState: 'unpaired' } },
      { ...device, identifier: 'tablet', hardwareProperties: { ...device.hardwareProperties, deviceType: 'iPad' } },
      { ...device, identifier: 'sim', hardwareProperties: { ...device.hardwareProperties, reality: 'simulated' } },
    ]
    if (mode === 'duplicate') devices.push(device)
    const list = args[1] === 'list'
    if (!list && (args.slice(1, 5).join(' ') !== 'device install app --device' ||
        args[5] !== device.identifier || !existsSync(join(args[6], 'Info.plist')))) throw new Error('Wrong install')
    const result = list ? { devices } : { installedApplications: [
      { bundleIdentifier: mode === 'wrong-install' ? 'dev.example.other' : 'dev.websim.daymark' },
    ] }
    const outcome = !list && mode === 'install-error' ? 'failed' : 'success'
    writeFileSync(after('--json-output'), mode === 'bad-list' ? '{' : JSON.stringify({ info: { outcome }, result }))
  } else if (command === 'xcodebuild') {
    const project = after('-project'), scheme = after('-scheme')
    const pbx = readFileSync(join(project, 'project.pbxproj'), 'utf8')
    const sources = readdirSync(join(dirname(project), 'Sources'), { recursive: true }).sort()
    const shared = existsSync(join(project, 'xcshareddata/xcschemes', scheme + '.xcscheme'))
    if (existsSync(join(process.cwd(), 'android')) || existsSync(join(dirname(project), 'ExportOptions.plist')))
      throw new Error('Unrelated export files reached the Mac')
    record({ sources, shared })
    if (mode === 'hang') { setInterval(() => {}, 60000); return }
    if (mode === 'compile-error') {
      console.error(join(dirname(project), 'Sources/main.m') + ':2:5: error: missing value')
      process.exit(65)
    }
    if (mode === 'too-loud') { console.error('x'.repeat(300000)); return }
    const products = args.find(s => s.startsWith('CONFIGURATION_BUILD_DIR=')).split('=')[1]
    const path = join(products, 'Product Name.app')
    mkdirSync(join(path, 'Base.lproj'), { recursive: true })
    const id = mode === 'wrong-app' ? 'dev.example.wrong' : /PRODUCT_BUNDLE_IDENTIFIER = "?([\w.-]+)/.exec(pbx)[1]
    writeFileSync(join(path, 'Info.plist'), '<?xml version="1.0"?><plist version="1.0"><dict>' +
      '<key>CFBundleIdentifier</key><string>' + id + '</string>' +
      '<key>CFBundleExecutable</key><string>Product Name</string></dict></plist>')
    writeFileSync(join(path, 'Product Name'), readFileSync(join(home, 'program')), { mode: 0o755 })
    writeFileSync(join(path, 'Base.lproj', 'Title.strings'), 'test')
    if (mode === 'large') writeFileSync(join(path, 'resource.bin'), (await import('node:crypto')).randomBytes(192 * 1024))
    if (mode === 'huge') truncateSync(join(path, 'Base.lproj', 'Title.strings'), 128 * 1024 * 1024)
    if (mode === 'link') symlinkSync(join(home, 'mode'), join(path, 'bad-link'))
    if (mode === 'ambiguous') mkdirSync(join(products, 'Another.app'))
  } else throw new Error('Unknown fake command')
}

async function fixture(t, { local = false } = {}) {
  await mkdir(scratch, { recursive: true })
  const home = await mkdtemp(join(scratch, 'Mac home with spaces '))
  const bin = join(home, 'Fake tools'), tmp = join(home, 'Temporary files')
  const keys = ['HOME', 'PATH', 'TMPDIR', 'STUDIO_MAC_HOST', 'STUDIO_APPLE_TEAM', 'UNRELATED_SERVER_VALUE', 'SSH_AUTH_SOCK']
  const env = Object.fromEntries(keys.map(key => [key, process.env[key]]))
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')
  t.after(async () => {
    Object.defineProperty(process, 'platform', platform)
    for (const name of keys) {
      if (env[name] === undefined) delete process.env[name]
      else process.env[name] = env[name]
    }
    await rm(home, { recursive: true, force: true })
  })
  for (const dir of [bin, tmp, join(home, '.web-sim-studio')]) await mkdir(dir)
  await symlink(runner, join(home, '.web-sim-studio', 'apple-runner.mjs'))
  await symlink(process.execPath, join(bin, 'node'))
  await writeFile(join(bin, 'tool.mjs'), '#!/usr/bin/env node\nawait (' + tool + ')()\n', { mode: 0o700 })
  for (const name of ['ssh', 'xcrun', 'xcodebuild']) await symlink('tool.mjs', join(bin, name))
  const mode = value => writeFile(join(home, 'mode'), value)
  await mode('')
  await writeFile(join(home, 'program'), program)
  await writeFile(join(home, 'calls'), '')
  Object.assign(process.env, { HOME: home, TMPDIR: tmp, PATH: bin, UNRELATED_SERVER_VALUE: 'server-only' })
  delete process.env.STUDIO_APPLE_TEAM
  delete process.env.SSH_AUTH_SOCK
  if (local) {
    delete process.env.STUDIO_MAC_HOST
    Object.defineProperty(process, 'platform', { value: 'darwin' })
  } else process.env.STUDIO_MAC_HOST = 'studio-mac'
  return {
    mode, tmp,
    async calls() { return (await readFile(join(home, 'calls'), 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse) },
    async clean() { assert.deepEqual(await readdir(tmp), []) },
  }
}

test('non-Mac hosts stay idle by default and reject SSH options or targets outside an operator profile', async t => {
  const f = await fixture(t)
  Object.defineProperty(process, 'platform', { value: 'linux' })
  delete process.env.STUDIO_MAC_HOST
  const status = await appleStatus()
  assert.equal(status.available, false)
  assert.match(status.detail, /STUDIO_MAC_HOST/)
  assert.deepEqual(status.devices, [])
  await assert.rejects(buildApple({ app, archive, host: 'client-mac' }), /STUDIO_MAC_HOST/)
  for (const host of ['-Fconfig', 'user@mac', 'mac:22', 'mac 2', 'mac;whoami', 'mac\narg']) {
    process.env.STUDIO_MAC_HOST = host
    await assert.rejects(buildApple({ app, archive }), /SSH profile/)
  }
  assert.deepEqual(await f.calls(), [])
})

test('status uses noninteractive SSH and returns only connected paired physical iPhones', async t => {
  const f = await fixture(t)
  assert.deepEqual(await appleStatus(), { available: true, detail: 'Xcode 16.3 · iOS 18.4',
    devices: [{ id: phone, name: 'Test iPhone', emulator: false }] })
  const calls = await f.calls()
  assert.deepEqual(calls.map(c => c.command), ['ssh', 'xcodebuild', 'xcrun', 'xcrun'])
  const ssh = calls[0].args
  for (const flag of ['-T', '-a', '-x', 'BatchMode=yes', 'PreferredAuthentications=publickey',
    'PasswordAuthentication=no', 'KbdInteractiveAuthentication=no', 'VerifyHostKeyDNS=no',
    'StrictHostKeyChecking=yes', 'UpdateHostKeys=no', 'ClearAllForwardings=yes', 'ControlPath=none']) {
    assert.ok(ssh.includes(flag), flag)
  }
  assert.equal(ssh.at(-2), 'studio-mac')
  assert.deepEqual(calls.at(-1).args.slice(0, 3), ['devicectl', 'list', 'devices'])
  await f.mode('bad-list')
  const partial = await appleStatus()
  assert.equal(partial.available, true)
  assert.deepEqual(partial.devices, [])
  assert.match(partial.detail, /discovery unavailable/)
  await f.mode('no-sdk')
  assert.equal((await appleStatus()).available, false)
  await f.clean()
})

test('local Mac builds only an unsigned iOS ARM64 package and retains bundle paths and executable mode', async t => {
  const f = await fixture(t, { local: true })
  process.env.STUDIO_APPLE_TEAM = 'ABCDE12345'
  const output = await buildApple({ archive, app, host: 'ignored', args: ['-allowProvisioningUpdates'] })
  assert.equal(output.filename, 'DayMark.ipa')
  assert.match(output.detail, /unsigned/)
  const modes = {}
  const raw = unzipSync(output.bytes, { filter({ name, attrs }) { modes[name] = attrs >>> 16; return true } })
  const root = 'Payload/Product Name.app/'
  assert.deepEqual(raw[root + 'Product Name'], program)
  assert.equal(modes[root + 'Product Name'], 0o100755)
  assert.equal(Buffer.from(raw[root + 'Base.lproj/Title.strings']).toString(), 'test')
  const calls = await f.calls()
  assert.equal(calls.length, 1)
  const [{ args, command, sources, shared }] = calls
  assert.equal(command, 'xcodebuild')
  assert.ok(shared)
  assert.deepEqual(sources, ['UI', 'UI/Title.h', 'main.m'])
  assert.ok(args[args.indexOf('-project') + 1].startsWith(f.tmp + '/'))
  assert.ok(args[args.indexOf('-project') + 1].endsWith('/ios/DayMark.xcodeproj'))
  assert.equal(args[args.indexOf('-scheme') + 1], 'DayMark')
  for (const arg of ['build', 'Release', 'iphoneos', 'generic/platform=iOS', 'ARCHS=arm64',
    'ENABLE_DEBUG_DYLIB=NO', 'CODE_SIGNING_ALLOWED=NO', 'CODE_SIGNING_REQUIRED=NO']) assert.ok(args.includes(arg))
  assert.doesNotMatch(args.join(' '), /DEVELOPMENT_TEAM|ProvisioningUpdates|exportArchive|upload/)
  await f.clean()
})

test('the Studio route stores an explicitly requested SSH package that Web Sim can import', async t => {
  const f = await fixture(t)
  const store = artifactStore(), routes = deviceRoutes(store)
  t.after(() => { routes.close(); store.close() })
  const project = { app: { name: 'Weather Desk', id: 'dev.websim.weather' }, ios: swift }
  await assert.rejects(routes.execute('/studio/xcode', { project }), /explicitly/)
  assert.deepEqual(await f.calls(), [])
  const { build } = await routes.execute('/studio/xcode', { project, confirm: true })
  assert.equal(build.platform, 'ios')
  assert.equal(build.format, 'ipa')
  assert.equal(build.filename, 'WeatherDesk.ipa')
  assert.equal(build.bytes, undefined)
  const { app: info, binary } = await unpackIPA(store.get(build.id).bytes)
  assert.equal(info.bundle, project.app.id)
  assert.deepEqual(binary, program)
  assert.deepEqual((await f.calls()).map(c => c.command), ['ssh', 'xcodebuild'])
  await f.clean()
})

test('concurrent builds keep multi-chunk requests, IPA responses and temporary directories separate', async t => {
  const f = await fixture(t)
  await f.mode('large')
  const apps = [app, { name: 'Morning List', id: 'dev.websim.morning' }]
  await Promise.all(apps.map(async identity => {
    const ios = { ...objc, 'UI/Title.h': '// A large source file\n'.repeat(9000) }
    const archive = await exportProjects({ app: identity, ios })
    const output = await buildApple({ app: identity, archive })
    assert.ok(output.bytes.length > 128 * 1024)
    assert.equal((await unpackIPA(output.bytes)).app.bundle, identity.id)
  }))
  const builds = (await f.calls()).filter(c => c.command === 'xcodebuild')
  assert.equal(new Set(builds.map(c => c.args[c.args.indexOf('-derivedDataPath') + 1])).size, 2)
  await f.clean()
})

test('SwiftUI deployment signs for development and installs only on the selected iPhone', async t => {
  const f = await fixture(t)
  process.env.STUDIO_APPLE_TEAM = 'ABCDE12345'
  const archive = await exportProjects({ app, ios: swift })
  const output = await buildApple({ archive, app, device: phone, team: 'INJECT0000', host: 'client' })
  assert.deepEqual(output, { detail: 'Installed Day Mark on Test iPhone.' })
  const calls = await f.calls()
  assert.deepEqual(calls.map(c => c.command), ['ssh', 'xcrun', 'xcodebuild', 'xcrun'])
  assert.equal(calls[0].args.at(-2), 'studio-mac')
  assert.doesNotMatch(calls[0].args.join(' '), /Day|AB123456|ABCDE12345|client/)
  assert.deepEqual(calls[2].sources, ['ContentView.swift', 'DayMarkApp.swift'])
  assert.ok(calls[2].shared)
  for (const arg of ['Debug', 'CODE_SIGNING_ALLOWED=YES', 'CODE_SIGN_IDENTITY=Apple Development',
    'DEVELOPMENT_TEAM=ABCDE12345']) assert.ok(calls[2].args.includes(arg))
  assert.doesNotMatch(calls[2].args.join(' '), /INJECT|ProvisioningUpdates|upload|archive/)
  const install = calls[3].args
  assert.deepEqual(install.slice(0, 6), ['devicectl', 'device', 'install', 'app', '--device', phone])
  assert.match(install[6], /Temporary files\/.*\/Products\/Product Name\.app$/)
  await f.clean()
})

test('tampered PBX, schemes, scripts, mismatched apps, unsafe paths and oversized inputs stop before SSH', async t => {
  const f = await fixture(t)
  const entries = unzipSync(archive)
  const project = 'ios/DayMark.xcodeproj/'
  const pbx = project + 'project.pbxproj', scheme = project + 'xcshareddata/xcschemes/DayMark.xcscheme'
  const change = fields => zipSync({ ...entries, ...fields })
  for (const bytes of [
    change({ [pbx]: Buffer.from('isa = PBXShellScriptBuildPhase;') }),
    change({ [scheme]: Buffer.from('<PreActions/>') }),
    change({ 'ios/Sources/main.m': Buffer.from('not the supplied source') }),
    change({ 'ios/prebuild.sh': Buffer.from('exit 1') }),
    change({ 'ios/Other.xcodeproj/project.pbxproj': entries[pbx] }),
    change({ [project + 'xcshareddata/xcschemes/Other.xcscheme']: entries[scheme] }),
    change({ 'ios/../outside': Buffer.alloc(0) }),
    change({ 'ios/Sources/link.m': [Buffer.from('../target'), { os: 3, attrs: 0o120777 << 16 }] }),
    change({ 'ios/huge.bin': Buffer.alloc(4 * 1024 * 1024) }),
    zipSync({ 'studio.json': entries['studio.json'] }),
    Buffer.from('no ZIP'), new Uint8Array(4 * 1024 * 1024 + 1),
  ]) await assert.rejects(buildApple({ app, archive: bytes }), /generated|project|ZIP|scheme|path|MiB/i)
  await assert.rejects(buildApple({ app: { ...app, id: 'dev.other.test' }, archive }), /does not match/)
  await assert.rejects(buildApple({ app, archive, signal: AbortSignal.abort() }), { name: 'AbortError' })
  assert.deepEqual(await f.calls(), [])
  await f.clean()
})

test('the client cannot override development signing when the operator leaves the team to Xcode', async t => {
  const f = await fixture(t)
  const result = await buildApple({ app, archive, device: phone, team: 'ABCDE12345' })
  assert.match(result.detail, /Installed/)
  const build = (await f.calls()).find(c => c.command === 'xcodebuild')
  assert.ok(build.args.includes('CODE_SIGN_STYLE=Automatic'))
  assert.doesNotMatch(build.args.join(' '), /DEVELOPMENT_TEAM/)
  await f.clean()
})

test('deployment validates configured teams and requires one matching, unambiguous device ID', async t => {
  const f = await fixture(t)
  for (const device of ['', false, { id: phone }, '-help', 'phone;exit', 'Test iPhone', 'abc\n123']) {
    await assert.rejects(buildApple({ app, archive, device }), /device ID/)
  }
  process.env.STUDIO_APPLE_TEAM = 'ABCDE12345 CODE_SIGNING_ALLOWED=NO'
  await assert.rejects(buildApple({ app, archive, device: phone }), /STUDIO_APPLE_TEAM/)
  assert.deepEqual(await f.calls(), [])
  process.env.STUDIO_APPLE_TEAM = 'ABCDE12345'
  await assert.rejects(buildApple({ app, archive, device: 'offline' }), /unavailable/)
  await f.mode('duplicate')
  await assert.rejects(buildApple({ app, archive, device: phone }), /unavailable/)
  assert.deepEqual((await f.calls()).map(c => c.command), ['ssh', 'xcrun', 'ssh', 'xcrun'])
  await f.clean()
})

test('SSH errors and malformed, oversized or incomplete responses fail closed', async t => {
  const f = await fixture(t)
  for (const [mode, expected] of [
    ['failed-ssh', /known host key/], ['banner', /Invalid or incomplete/], ['oversized', /size limit/],
  ]) {
    await f.mode(mode)
    const result = await appleStatus()
    assert.equal(result.available, false)
    assert.match(result.detail, expected)
    assert.doesNotMatch(result.detail, /private SSH diagnostics/)
    assert.deepEqual(result.devices, [])
  }
  await f.mode('truncated')
  await assert.rejects(buildApple({ app, archive }), /incomplete response/)
  process.env.PATH = f.tmp
  assert.match((await appleStatus()).detail, /Could not start Mac SSH/)
  await f.clean()
})

test('bounded compiler diagnostics, invalid products and failed installs are reported and cleaned up', async t => {
  const f = await fixture(t)
  process.env.STUDIO_APPLE_TEAM = 'ABCDE12345'
  for (const [mode, expected, device] of [
    ['compile-error', /xcodebuild failed\. main\.m:2:5: error: missing value/],
    ['too-loud', /diagnostics exceed/],
    ['wrong-app', /unexpected application identifier/, phone],
    ['ambiguous', /one Xcode application/],
    ['link', /Invalid or oversized/],
    ['link', /Invalid or oversized/, phone],
    ['huge', /Invalid or oversized/, phone],
    ['wrong-install', /did not confirm installation/, phone],
    ['install-error', /could not complete/, phone],
  ]) {
    await f.mode(mode)
    await assert.rejects(buildApple({ app, archive, device }), expected)
    await f.clean()
  }
  assert.equal((await f.calls()).filter(c => c.args.includes('install')).length, 2)
})

test('closing the request pipe cancels an in-flight build before installation and removes its workspace', async t => {
  const f = await fixture(t)
  process.env.STUDIO_APPLE_TEAM = 'ABCDE12345'
  await f.mode('hang')
  const controller = new AbortController()
  const pending = buildApple({ app, archive, device: phone, signal: controller.signal })
  const rejected = assert.rejects(pending, { name: 'AbortError' })
  try {
    for (let i = 0; i < 250 && !(await f.calls()).some(c => c.command === 'xcodebuild'); i++) await delay(20)
    assert.ok((await f.calls()).some(c => c.command === 'xcodebuild'))
  } finally {
    controller.abort()
    await rejected
  }
  assert.equal((await f.calls()).some(c => c.args.includes('install')), false)
  await f.clean()
})
