import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { request } from 'node:http'
import { test } from 'node:test'
import { WebSocket } from 'ws'
import { zipSync, unzipSync } from 'fflate'
import { primaryDex, unpackAPK } from '../../runtime/android/package.mjs'
import { unpackIPA } from '../../runtime/ios/package.mjs'
import { startStudio } from '../server.mjs'
import { parseDiagnostics } from '../ui/diagnostics.mjs'

// Use a private port and no agent bridge. Even when testing Host and Origin,
// connections always target this process. No redirects, ADB or remote calls.
async function listen(t) {
  const host = await startStudio({ port: 0, assets: new Map(), agent: false })
  t.after(async () => { await host.close() })
  const origin = 'http://127.0.0.1:' + host.port
  const action = { origin, 'x-studio-action': '1', 'content-type': 'application/json' }
  async function send(path, status = 200, { method = 'GET', headers = {}, body } = {}) {
    const response = await new Promise((resolve, reject) => {
      const req = request({ hostname: '127.0.0.1', port: host.port, method, path, headers,
        signal: t.signal, agent: false }, resolve)
      req.on('error', reject)
      req.end(body)
    })
    const data = []
    for await (const chunk of response) data.push(chunk)
    const bytes = Buffer.concat(data)
    assert.equal(response.statusCode, status, method + ' ' + path + ' ' + bytes.toString('utf8', 0, 600))
    return { headers: response.headers, bytes, json: () => JSON.parse(bytes.toString()) }
  }
  const get = async (path, status) => (await send(path, status)).json()
  const post = (path, data, status) => send(path, status, { method: 'POST', headers: action, body: JSON.stringify(data) })
  const zip = (body, status, query = '') => send('/studio/import/zip' + query, status,
    { method: 'POST', headers: { ...action, 'content-type': 'application/zip' }, body })
  return { send, get, post, zip, action, origin, tools: await get('/studio/tools') }
}

const sha = bytes => createHash('sha256').update(bytes).digest('hex')

test('only a confirmed bundle request produces an AAB, separate from the debug and install routes', {timeout:90000}, async t => {
  const client = await listen(t)
  const project = await client.get('/studio/template/daymark')
  await client.post('/studio/bundle', {project}, 403)
  if (!client.tools.sandbox || !client.tools.android.bundle) {
    await client.post('/studio/bundle', {project,confirm:true}, 503)
    return
  }
  const result = (await client.post('/studio/bundle', {project,confirm:true})).json()
  assert.equal(result.format, 'aab')
  assert.equal(result.platform, 'android')
  assert.match(result.filename, /-unsigned\.aab$/)
  const {headers, bytes} = await client.send('/studio/output/' + result.id)
  assert.equal(headers['content-disposition'], 'attachment; filename="' + result.filename + '"')
  assert.equal(sha(bytes),result.hash)
  const entries = unzipSync(bytes)
  for(const path of ['BundleConfig.pb','base/manifest/AndroidManifest.xml','base/dex/classes.dex','base/resources.pb'])
    assert.ok(entries[path]?.length, path)
  assert.ok(!Object.keys(entries).some(key=>/^META-INF\/.*\.(SF|RSA|EC|DSA)$/i.test(key)))
  const rejected=await client.post('/studio/install',{id:result.id,device:'emulator-5554',confirm:true},400)
  assert.match(rejected.json().error,/debug APK/)
})

async function compile(client, project, platform, format) {
  const result = (await client.post('/studio/build', { project, platform })).json()
  assert.deepEqual(result.app, project.app)
  assert.equal(result.platform, platform)
  assert.equal(result.format, format)
  assert.match(result.id, /^[a-f0-9]{36}$/)
  assert.equal(result.bytes, undefined)
  const path = '/studio/output/' + result.id
  const { headers, bytes } = await client.send(path)
  assert.equal(headers['content-disposition'], 'attachment; filename="' + result.filename + '"')
  assert.equal(headers['cache-control'], 'no-store')
  assert.equal(Number(headers['content-length']), result.size)
  assert.equal(bytes.length, result.size)
  assert.equal(sha(bytes), result.hash)
  const head = await client.send(path, 200, { method: 'HEAD' })
  assert.equal(head.bytes.length, 0)
  assert.equal(head.headers['content-length'], headers['content-length'])
  return { result, path, bytes }
}

async function roundTrip(client, project) {
  const archive = await client.post('/studio/export', { project })
  assert.equal(archive.headers['content-type'], 'application/zip')
  assert.equal(archive.headers['content-disposition'], 'attachment; filename="' + project.app.name + '.zip"')
  const { warnings, ...restored } = (await client.zip(archive.bytes)).json()
  assert.deepEqual(warnings, [])
  assert.deepEqual(restored, project)
  return restored
}

for (const [platform, file, format, broken] of [
  ['ios', 'App.m', 'ipa', '#error Studio compile check'],
  ['android', 'MainActivity.java', 'apk', 'class Broken { ??? }'],
]) {
  test(platform + ' edits survive a compiler error, export, ZIP import and rebuild', { timeout: 90000 }, async t => {
    const client = await listen(t)
    if (!client.tools.sandbox || !client.tools[platform].available) return t.skip('Requires isolated ' + platform + ' tools')
    const project = await client.get('/studio/template/blank')
    const original = await compile(client, project, platform, format)
    const source = project[platform][file]
    const bad = structuredClone(project)
    bad[platform][file] = '\n' + broken + '\n'
    const failure = (await client.post('/studio/build', { project: bad, platform }, 422)).json()
    assert.equal(failure.id, undefined)
    assert.doesNotMatch(failure.diagnostics, /\.work\/studio\/jobs/)
    assert.ok(parseDiagnostics(failure.diagnostics, Object.keys(bad[platform])).some(
      d => d.path === file && d.line === 2 && d.severity === 'error'), failure.diagnostics)
    assert.equal(sha((await client.send(original.path)).bytes), original.result.hash)

    const marker = 'Rebuilt in Studio'
    project[platform][file] = source.replace('"Hello"', '"' + marker + '"')
    assert.notEqual(project[platform][file], source)
    const edited = await compile(client, project, platform, format)
    assert.notEqual(edited.result.hash, original.result.hash)
    const restored = await roundTrip(client, project)
    const rebuilt = await compile(client, restored, platform, format)
    assert.notEqual(rebuilt.result.id, edited.result.id)
    const { app, binary } = await (platform === 'ios' ? unpackIPA : unpackAPK)(rebuilt.bytes)
    assert.equal(app.bundle, restored.app.id)
    const code = platform === 'ios' ? binary : primaryDex(binary)
    assert.ok(Buffer.from(code).includes(marker), 'the downloaded native executable includes the edited text')
    assert.equal((await client.get('/studio/template/blank'))[platform][file], source)
    await client.send('/builds/studio-' + rebuilt.result.id + '/app.wasm', 404)
  })
}

test('SwiftUI preview URLs serve the exact compiled Wasm identified by the manifest', { timeout: 150000 }, async t => {
  const client = await listen(t)
  if (!client.tools.sandbox || !client.tools.ios.swift) return t.skip('Requires the isolated Swift WASI toolchain')
  const project = await client.get('/studio/template/modern')
  const { result } = await compile(client, project, 'ios', 'wasm')
  assert.equal(result.manifest.id, 'studio-' + result.id)
  const { bytes, headers } = await client.send('/builds/' + result.manifest.id + '/app.wasm')
  assert.equal(headers['content-type'], 'application/wasm')
  assert.equal(sha(bytes), result.manifest.hashes['app.wasm'])
  assert.equal(sha(bytes), result.hash)
  assert.ok(WebAssembly.validate(bytes))
})

test('only same-origin Studio requests can perform local operations', async t => {
  const { send, action, origin } = await listen(t)
  const { headers } = await send('/studio/tools')
  assert.equal(headers['x-content-type-options'], 'nosniff')
  assert.equal(headers['cross-origin-resource-policy'], 'same-origin')
  assert.equal(headers['x-frame-options'], 'DENY')
  assert.match(headers['content-security-policy'], /frame-ancestors 'none'/)
  assert.equal(headers['access-control-allow-origin'], undefined)
  await send('/studio/tools', 403, { headers: { host: 'wrong.invalid' } })
  await send('/studio/template/daymark', 403, { headers: { origin: 'https://wrong.invalid' } })
  for (const headers of [
    { 'content-type': 'application/json', origin },
    { 'content-type': 'application/json', 'x-studio-action': '1' },
    { ...action, origin: 'null' },
    { ...action, origin: 'http://127.0.0.1:1' },
    { ...action, origin: origin.replace('127.0.0.1', 'localhost') },
  ]) await send('/studio/export', 403, { method: 'POST', headers, body: '{}' })
  await send('/studio/export', 403, { method: 'PUT', headers: action, body: '{}' })
})

test('HTTP input validation catches malformed, oversized and unsupported requests', { timeout: 20000 }, async t => {
  const { send, get, post, action, zip, tools } = await listen(t)
  const project = await get('/studio/template/blank')
  for (const path of ['/studio/template/missing', '/studio/output/' + '1'.repeat(36), '/.env', '/studio/server.mjs'])
    await send(path, 404)
  await post('/studio/unknown', {}, 404)
  for (const body of ['[1]', 'null', '{', Buffer.from([0xff])]) {
    await send('/studio/export', 400, { method: 'POST', headers: action, body })
  }
  await post('/studio/import/zip', {}, 415)
  await send('/studio/export', 415, { method: 'POST', headers: { ...action, 'content-type': 'text/plain' }, body: '{}' })
  for (const [path, type, limit] of [
    ['/studio/export', 'application/json', 3],
    ['/studio/import/zip', 'application/zip', 16],
  ]) {
    // Reject the declared length up front, before buffering any input.
    await send(path, 413, { method: 'POST', headers: { ...action,
      'content-type': type, 'content-length': (limit << 20) + 1 } })
  }
  // Streaming clients can omit Content-Length. The same cap must still apply.
  await send('/studio/export', 413, { method: 'POST', headers: { ...action, 'transfer-encoding': 'chunked' },
    body: Buffer.alloc((3 << 20) + 1, 0x20) })
  await zip(Buffer.from('invalid archive'), 400)
  const source = data => zipSync({ 'studio.json': Buffer.from(JSON.stringify(data)) })
  await zip(source({ ...project, ios: { '../bad.m': 'x' } }), 400)
  await zip(source(project), 400, '?folder=..%2Fescape')
  for (const ios of [
    { '../outside.m': 'x' }, { '/root.m': 'x' }, { 'Other.m': 'x', 'other.m': 'x' },
    { 'Script.sh': 'x' }, { 'A.m': 'x', 'A.m/B.m': 'x' },
    { 'A.m': 'é'.repeat(131073) },
    Object.fromEntries(Array.from({ length: 97 }, (_, i) => ['F' + i + '.m', 'x'])),
    Object.fromEntries(Array.from({ length: 5 }, (_, i) => ['F' + i + '.m', 'x'.repeat(220000)])),
  ]) await post('/studio/export', { project: { ...project, ios } }, 400)
  if (tools.sandbox) {
    await post('/studio/build', { project, platform: 'desktop' }, 400)
    await post('/studio/build', { project: { ...project, android: null }, platform: 'android' }, 400)
  } else await post('/studio/build', { project, platform: 'ios' }, 503)
})

test('device operations require explicit consent and a debugger needs an install grant', { timeout: 20000 }, async t => {
  const { post, origin } = await listen(t)
  // No project, artifact or physical device is supplied, even if a gate regresses.
  for (const route of ['/studio/install', '/studio/xcode']) {
    for (const confirm of [undefined, false, 'true', 1]) await post(route, { confirm }, 403)
  }
  await post('/studio/install', { confirm: true, id: '0'.repeat(36) }, 404)
  await post('/studio/xcode', { confirm: true, project: null }, 400)
  const socket = new WebSocket(origin.replace('http:', 'ws:') + '/studio/debug', { origin })
  t.after(() => socket.terminate())
  await once(socket, 'open', { signal: t.signal })
  const reply = once(socket, 'message', { signal: t.signal })
  socket.send(JSON.stringify({ action: 'attach', grant: '0'.repeat(48), breakpoints: [] }))
  const [message] = await reply
  const error = JSON.parse(message)
  assert.equal(error.type, 'error')
  assert.match(error.message, /install/i)
})
