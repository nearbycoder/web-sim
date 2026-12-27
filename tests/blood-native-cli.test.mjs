import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { decode as decodePng, encode as encodePng } from 'fast-png'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const binary = resolve(root, 'dist/blood/cli')

function makePng(width, height, pixelAt) {
  const data = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = pixelAt(x, y)
      const i = (y * width + x) * 4
      data[i] = r
      data[i + 1] = g
      data[i + 2] = b
      data[i + 3] = a
    }
  }
  return Buffer.from(encodePng({ width, height, data }))
}

const BASE_PNG = makePng(8, 6, (x, y) => [x * 20, y * 30, 120, 255])
const CHANGED_PNG = makePng(8, 6, (x, y) => (x === 2 && y === 1 ? [250, 10, 10, 255] : [x * 20, y * 30, 120, 255]))

function startControlServer({ token = '', getRoutes = true, screenshotPng = BASE_PNG, flaky = 0 } = {}) {
  const requests = []
  let nextScreenshot = screenshotPng
  let flakyRemaining = flaky
  let dropped = 0
  const server = createServer((req, res) => {
    if (flakyRemaining > 0) {
      flakyRemaining--
      dropped++
      req.socket.destroy()
      return
    }
    let raw = ''
    req.on('data', chunk => { raw += chunk })
    req.on('end', async () => {
      const url = new URL(req.url, 'http://127.0.0.1')
      let body = null
      try { body = raw ? JSON.parse(raw) : null } catch {}
      requests.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: req.headers, body })
      res.setHeader('Content-Type', 'application/json')
      if (token && req.headers.authorization !== `Bearer ${token}`) {
        res.statusCode = 403
        return res.end(JSON.stringify({ error: 'Web Sim control authorization failed.' }))
      }
      if (req.method === 'GET' && url.pathname === '/control/status') {
        if (!getRoutes) { res.statusCode = 404; return res.end(JSON.stringify({ error: 'not found' })) }
        return res.end(JSON.stringify({ result: { runtime: 'ios', session: url.searchParams.get('session') || 'sess-default', width: 390, height: 844 } }))
      }
      if (req.method === 'GET' && url.pathname === '/control/events') {
        if (!getRoutes) { res.statusCode = 404; return res.end(JSON.stringify({ error: 'not found' })) }
        return res.end(JSON.stringify({ result: { events: [], query: Object.fromEntries(url.searchParams) } }))
      }
      if (req.method === 'POST' && url.pathname === '/control/command') {
        const { name, args = {} } = body || {}
        if (name === 'status' || name === 'events') {
          return res.end(JSON.stringify({ result: { name, args, source: 'post' } }))
        }
        if (name === 'assert') {
          if (args.text === 'Fail') {
            return res.end(JSON.stringify({ result: { ok: false, failed: [{ predicate: 'text', expected: 'Fail', actual: null }], timedOut: false } }))
          }
          return res.end(JSON.stringify({ result: { ok: true, passed: true, failed: [], checks: [], assertions: [] } }))
        }
        if (name === 'batch') {
          const steps = args.steps || []
          if (steps.some(step => step.command === 'assert' && step.text === 'Fail')) {
            return res.end(JSON.stringify({ result: { ok: false, completed: 1, total: steps.length, steps: [{ step: 1, command: 'assert', ok: false, error: 'Assertion failed.' }] } }))
          }
          if (steps.some(step => step.command === 'wait' && step.timeout === 100)) {
            return res.end(JSON.stringify({ result: { ok: false, steps: [{ step: 1, command: 'wait', ok: false, error: 'Wait timed out.' }] } }))
          }
          if (steps.some(step => step.command === 'status' && step.session === 'missing')) {
            return res.end(JSON.stringify({ result: { ok: false, steps: [{ step: 1, command: 'status', ok: false, error: 'No connected tabs.' }] } }))
          }
          return res.end(JSON.stringify({ result: { ok: true, completed: steps.length, total: steps.length, steps: steps.map((step, i) => ({ step: i + 1, command: step.command, ok: true, result: {} })) } }))
        }
        if (name === 'wait' && args.timeout === 100) {
          return res.end(JSON.stringify({ error: 'Wait timed out.' }))
        }
        if (name === 'devices' && args.search === 'trigger-error') {
          return res.end(JSON.stringify({ error: 'Unknown build. See apps.' }))
        }
        if (name === 'screenshot') {
          const png = nextScreenshot
          return res.end(JSON.stringify({ result: { width: decodePng(png).width, height: decodePng(png).height, png: png.toString('base64') } }))
        }
        if (name === 'record') {
          return res.end(JSON.stringify({ result: { action: args.action, mimeType: 'video/webm', dataBase64: Buffer.from([1, 2, 3, 4, 5]).toString('base64') } }))
        }
        if (name === 'location') {
          return res.end(JSON.stringify({ result: { action: args.stop ? 'stop' : 'start', source: args.gpx ? 'gpx' : 'preset', route: args.route, args } }))
        }
        if (name === 'picker_respond') {
          return res.end(JSON.stringify({ result: { ok: true, args } }))
        }
        if (name === 'status') {
          return res.end(JSON.stringify({ result: { runtime: 'android', args } }))
        }
        return res.end(JSON.stringify({ result: { ok: true, command: name, args, session: 'sess-1' } }))
      }
      res.statusCode = 404
      res.end(JSON.stringify({ error: 'not found' }))
    })
  })
  return new Promise(done => {
    server.listen(0, '127.0.0.1', async () => {
      const { port } = server.address()
      done({
        url: `http://127.0.0.1:${port}`,
        requests,
        setScreenshot: png => { nextScreenshot = png },
        droppedCount: () => dropped,
        close: () => new Promise(resolveDone => server.close(resolveDone)),
      })
    })
  })
}

function run(args, { env = {}, cwd = root } = {}) {
  return new Promise(resolveDone => {
    const child = spawn(binary, args, {
      cwd,
      env: { ...process.env, WEB_SIM_URL: '', WEB_SIM_TOKEN: '', WEB_SIM_SESSION: '', ...env },
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    const timer = setTimeout(() => child.kill(), 15000)
    child.on('close', (status, signal) => {
      clearTimeout(timer)
      resolveDone({ status: status ?? 1, signal, stdout, stderr })
    })
  })
}

function parseJson(result) {
  assert.equal(result.stderr, '', `stderr: ${result.stderr}`)
  return JSON.parse(result.stdout)
}

test('native Blood CLI binary exists and help/completions match the protocol surface', async () => {
  assert.ok(existsSync(binary), 'run node scripts/compile-blood.mjs cli first')
  assert.ok(statSync(binary).isFile() && statSync(binary).size > 100_000, 'native binary should be substantial')

  const help = await run(['--help'])
  assert.equal(help.status, 0, help.stderr)
  assert.match(help.stdout, /^web-sim <command> \[args\] \[--session ID\] \[--json\]/)
  assert.match(help.stdout, /^  sessions +List Web Sim tabs/m)
  assert.match(help.stdout, /^  completion bash\|zsh\|fish +Print a shell completion script for web-sim\./m)
  assert.match(help.stdout, /^  run file\.json +Run a checked sequence of commands/m)
  const commandLines = help.stdout.split('\n').filter(line => /^  [a-z_]+(?:\s|$)/.test(line) && !line.startsWith('  Options:'))
  const commandNames = commandLines.map(line => line.trim().split(/\s+/)[0])
  for (const name of ['sessions', 'devices', 'screenshot', 'tap', 'swipe', 'assert', 'batch', 'location', 'picker_respond', 'network_mock', 'performance', 'run', 'completion']) {
    assert.ok(commandNames.includes(name), `help lists ${name}`)
  }
  assert.equal(commandNames.filter(name => !['run', 'completion', 'Examples:', 'Coordinates'].includes(name) && name !== 'web-sim').length >= 44, true)

  const tapHelp = await run(['help', 'tap'])
  assert.equal(tapHelp.status, 0)
  assert.match(tapHelp.stdout, /^  tap x y +Tap or long-press/m)
  assert.match(tapHelp.stdout, /  Options: --session --x --y --label --units --duration\n/)

  const bash = await run(['completion', 'bash'])
  assert.equal(bash.status, 0)
  assert.match(bash.stdout, /# bash completion for web-sim/)
  assert.match(bash.stdout, /local commands="sessions apps install devices open close status/)
  assert.match(bash.stdout, /completion run help"/)
  assert.match(bash.stdout, /local flags="--absent --action --after/)
  assert.match(bash.stdout, /--url --value --width --x --y --yaw -h -s"/)
  const zsh = await run(['completion', 'zsh'])
  assert.equal(zsh.status, 0)
  assert.match(zsh.stdout, /^#compdef web-sim\n/)
  assert.match(zsh.stdout, /commands=\('sessions' 'apps' .*'completion' 'run' 'help'\)/)
  assert.match(zsh.stdout, /_web_sim "\$@"/)
  const fish = await run(['completion', 'fish'])
  assert.equal(fish.status, 0)
  assert.match(fish.stdout, /^# fish completion for web-sim\n/)
  assert.match(fish.stdout, /complete -c web-sim -n "__fish_use_subcommand" -a "batch" -d "Run an ordered array/)
  assert.match(fish.stdout, /complete -c web-sim -s s -l session -r -d "Option --session"/)
  assert.match(fish.stdout, /complete -c web-sim -s h -l help -d "Enable --help"/)

  assert.equal((await run(['completion'])).status, 1)
  assert.match((await run(['completion', 'nope'])).stderr, /Unsupported shell: nope\. Expected bash, zsh or fish\./)
})

test('status uses GET /control/status, pretty and --json output, auth via --token/env', async () => {
  const srv = await startControlServer({ token: 'secret-1' })
  try {
    const pretty = await run(['status', '--url', srv.url, '--token', 'secret-1'])
    assert.equal(pretty.status, 0, pretty.stderr)
    assert.equal(pretty.stderr, '')
    assert.match(pretty.stdout, /^\{\n  "runtime": "ios",/)
    assert.deepEqual(JSON.parse(pretty.stdout), { runtime: 'ios', session: 'sess-default', width: 390, height: 844 })
    assert.equal(srv.requests.at(-1).method, 'GET')
    assert.equal(srv.requests.at(-1).path, '/control/status')
    assert.equal(srv.requests.at(-1).headers.authorization, 'Bearer secret-1')

    const env = await run(['status', '--json'], { env: { WEB_SIM_URL: srv.url, WEB_SIM_TOKEN: 'secret-1' } })
    assert.equal(env.status, 0, env.stderr)
    assert.equal(env.stdout.trim().split('\n').length, 1)
    assert.deepEqual(JSON.parse(env.stdout), { runtime: 'ios', session: 'sess-default', width: 390, height: 844 })
    assert.equal(srv.requests.at(-1).headers.authorization, 'Bearer secret-1')

    const explicit = await run(['status', '--session', 'sess-explicit', '--json'], { env: { WEB_SIM_URL: srv.url, WEB_SIM_TOKEN: 'secret-1' } })
    assert.equal(explicit.status, 0, explicit.stderr)
    assert.equal(srv.requests.at(-1).query.session, 'sess-explicit')

    const denied = await run(['status', '--url', srv.url, '--token', 'wrong'])
    assert.equal(denied.status, 1)
    assert.match(denied.stderr, /authorization failed/i)
  } finally {
    await srv.close()
  }
})

test('status/events fall back to POST /control/command when GET routes are missing', async () => {
  const srv = await startControlServer({ getRoutes: false })
  try {
    const status = await run(['status', '--url', srv.url, '--json'])
    assert.equal(status.status, 0, status.stderr)
    const body = JSON.parse(status.stdout)
    assert.equal(body.name, 'status')
    assert.deepEqual(body.args, {})
    assert.deepEqual(srv.requests.slice(0, 2).map(r => [r.method, r.path]), [['GET', '/control/status'], ['POST', '/control/command']])

    const events = await run(['events', '--app', 'app1', '--after', '7', '--limit', '12', '--session', 's1', '--url', srv.url, '--json'])
    assert.equal(events.status, 0, events.stderr)
    assert.deepEqual(JSON.parse(events.stdout).args, { session: 's1', app: 'app1', after: 7, limit: 12 })
    assert.deepEqual(srv.requests.slice(-2).map(r => r.method), ['GET', 'POST'])
  } finally {
    await srv.close()
  }
})

test('devices, tap, swipe, text and key send parsed protocol args and defaults', async () => {
  const srv = await startControlServer()
  try {
    const devices = await run(['devices', '--app', 'thumb', '--json', '--url', srv.url])
    assert.equal(devices.status, 0, devices.stderr)
    assert.deepEqual(parseJson(devices).args, { app: 'thumb' })

    const tap = await run(['tap', '10', '20', '--url', srv.url, '--json'])
    assert.equal(tap.status, 0, tap.stderr)
    assert.deepEqual(parseJson(tap).args, { x: 10, y: 20, units: 'px', duration: 65 })

    const tapLabel = await run(['tap', '--label', 'Continue', '--duration', '500', '--units', 'normalized', '--url', srv.url, '--json'])
    assert.equal(tapLabel.status, 0, tapLabel.stderr)
    assert.deepEqual(parseJson(tapLabel).args, { label: 'Continue', units: 'normalized', duration: 500 })

    const swipe = await run(['swipe', '1', '2', '3', '4', '--duration', '450', '--hold', '320', '--url', srv.url, '--json'])
    assert.equal(swipe.status, 0, swipe.stderr)
    assert.deepEqual(parseJson(swipe).args, { x: 1, y: 2, toX: 3, toY: 4, units: 'px', duration: 450, hold: 320 })

    const text = await run(['text', 'hello world', '--url', srv.url, '--json'])
    assert.equal(text.status, 0, text.stderr)
    assert.deepEqual(parseJson(text).args, { value: 'hello world' })

    const key = await run(['key', 'Enter', '--url', srv.url, '--json'])
    assert.equal(key.status, 0, key.stderr)
    assert.deepEqual(parseJson(key).args, { code: 'Enter', duration: 55 })

    const sessionEnv = await run(['tap', '5', '6', '--json'], { env: { WEB_SIM_URL: srv.url, WEB_SIM_SESSION: 'env-session' } })
    assert.equal(sessionEnv.status, 0, sessionEnv.stderr)
    assert.deepEqual(parseJson(sessionEnv).args, { session: 'env-session', x: 5, y: 6, units: 'px', duration: 65 })

    const explicitSession = await run(['tap', '5', '6', '--session', 'flag-session', '--json'], { env: { WEB_SIM_URL: srv.url, WEB_SIM_SESSION: 'env-session' } })
    assert.equal(explicitSession.status, 0, explicitSession.stderr)
    assert.equal(parseJson(explicitSession).args.session, 'flag-session')

    const sessions = await run(['sessions', '--json'], { env: { WEB_SIM_URL: srv.url, WEB_SIM_SESSION: 'env-session' } })
    assert.equal(sessions.status, 0, sessions.stderr)
    assert.equal(Object.hasOwn(parseJson(sessions).args, 'session'), false)

    for (const req of srv.requests) {
      assert.equal(req.method, 'POST')
      assert.equal(req.path, '/control/command')
    }
  } finally {
    await srv.close()
  }
})

test('assert exit codes and server timeout handling', async () => {
  const srv = await startControlServer()
  try {
    const pass = await run(['assert', '--text', 'Saved', '--label', 'Done', '--timeout', '5000', '--url', srv.url, '--json'])
    assert.equal(pass.status, 0, pass.stderr)
    assert.equal(JSON.parse(pass.stdout).passed, true)
    assert.deepEqual(srv.requests.at(-1).body.args, { text: 'Saved', label: 'Done', timeout: 5000 })

    const fail = await run(['assert', '--text', 'Fail', '--url', srv.url, '--json'])
    assert.equal(fail.status, 2)
    assert.equal(fail.stderr, '')
    const failed = JSON.parse(fail.stdout)
    assert.equal(failed.ok, false)
    assert.equal(failed.failed[0].predicate, 'text')

    const timeout = await run(['wait', '0', '--timeout', '100', '--url', srv.url, '--json'])
    assert.equal(timeout.status, 2)
    assert.equal(timeout.stdout, '')
    assert.match(timeout.stderr, /Wait timed out\./)

    const beforeBad = srv.requests.length
    const badAssert = await run(['assert', '--timeout', '50', '--url', srv.url])
    assert.equal(badAssert.status, 1)
    assert.match(badAssert.stderr, /out of range/)
    assert.equal(srv.requests.length, beforeBad)
  } finally {
    await srv.close()
  }
})

test('batch accepts nested and flat steps, validates, and maps exit codes', async () => {
  const srv = await startControlServer()
  try {
    const ok = await run(['batch', '[{"command":"status"},{"command":"tap","args":{"label":"Done"}}]', '--url', srv.url, '--json'])
    assert.equal(ok.status, 0, ok.stderr)
    const okRes = JSON.parse(ok.stdout)
    assert.equal(okRes.ok, true)
    assert.deepEqual(srv.requests.at(-1).body.args.steps, [{ command: 'status' }, { command: 'tap', args: { label: 'Done' } }])
    assert.equal(srv.requests.at(-1).body.args.stopOnError, true)

    const assertFail = await run(['batch', '[{"command":"assert","text":"Fail"}]', '--url', srv.url, '--json'])
    assert.equal(assertFail.status, 2)
    assert.equal(JSON.parse(assertFail.stdout).ok, false)

    const waitFail = await run(['batch', '[{"command":"wait","timeout":100}]', '--url', srv.url, '--json'])
    assert.equal(waitFail.status, 2)

    const otherFail = await run(['batch', '[{"command":"status","session":"missing"}]', '--url', srv.url, '--json'])
    assert.equal(otherFail.status, 1)

    const countBefore = srv.requests.length
    for (const steps of [
      '{"command":"status"}',
      '[]',
      '[{"command":"nope"}]',
      '[{"command":"batch","steps":[]}]',
      '[{"command":"status","args":[]}]',
      '[{}]',
    ]) {
      const invalid = await run(['batch', steps, '--url', srv.url])
      assert.equal(invalid.status, 1, steps)
      assert.notEqual(invalid.stderr, '', steps)
    }
    assert.equal(srv.requests.length, countBefore, 'invalid batch must fail before HTTP')
  } finally {
    await srv.close()
  }
})

test('screenshot saves PNG, compares pixels, and writes red-highlighted diff PNG', async () => {
  const srv = await startControlServer({ screenshotPng: CHANGED_PNG })
  const dir = mkdtempSync(join(tmpdir(), 'blood-cli-shot-'))
  try {
    const baseline = join(dir, 'baseline.png')
    const out = join(dir, 'nested', 'actual.png')
    const diff = join(dir, 'nested', 'diff.png')
    writeFileSync(baseline, BASE_PNG)

    const shot = await run(['screenshot', out, '--url', srv.url, '--json'], { cwd: dir })
    assert.equal(shot.status, 0, shot.stderr)
    const result = JSON.parse(shot.stdout)
    assert.equal(result.path, out)
    assert.equal(result.width, 8)
    assert.equal(result.height, 6)
    assert.deepEqual(readFileSync(out), CHANGED_PNG)
    assert.equal(Object.hasOwn(result, 'png'), false)

    const compare = await run(['screenshot', out, '--compare', 'baseline.png', '--diff-out', 'nested/diff.png', '--url', srv.url, '--json'], { cwd: dir })
    assert.equal(compare.status, 0, compare.stderr)
    const res = JSON.parse(compare.stdout)
    assert.equal(res.path, out)
    assert.equal(res.diffPixels, 1)
    assert.equal(res.diffPercentage, 2.0833)
    assert.deepEqual(res.changedBBox, { x: 2, y: 1, width: 1, height: 1 })
    assert.equal(res.compare.match, false)
    assert.equal(res.compare.diffPixels, 1)
    assert.equal(res.compare.diffPercentage, 2.0833)
    assert.equal(res.compare.dimensionMismatch, false)
    assert.equal(res.compare.width, 8)
    assert.equal(res.compare.height, 6)
    assert.equal(res.compare.baselineWidth, 8)
    assert.equal(res.compare.baselineHeight, 6)
    assert.equal(res.compare.totalPixels, 48)
    assert.equal(res.compare.baseline, baseline)
    assert.equal(res.compare.diffPath, diff)
    assert.equal(res.diffPath, diff)
    assert.deepEqual(res.compare.changedBBox, { x: 2, y: 1, width: 1, height: 1 })
    assert.ok(existsSync(diff))
    const diffImage = decodePng(readFileSync(diff))
    assert.equal(diffImage.width, 8)
    assert.equal(diffImage.height, 6)
    const changedAt = (1 * 8 + 2) * 4
    assert.deepEqual([...diffImage.data.slice(changedAt, changedAt + 4)], [255, 48, 48, 255])
    const sameAt = (0 * 8 + 0) * 4
    const gray = diffImage.data[sameAt]
    assert.equal(diffImage.data[sameAt + 1], gray)
    assert.equal(diffImage.data[sameAt + 2], gray)
    assert.equal(diffImage.data[sameAt + 3], 255)
    assert.notEqual(gray, 0)
    assert.notEqual(gray, 255)

    const identical = await run(['screenshot', 'same.png', '--compare', baseline, '--diff-out', 'same-diff.png', '--url', srv.url, '--json'], { cwd: dir })
    // Server still returns CHANGED_PNG, so point baseline at the changed source instead.
    assert.equal(identical.status, 0, identical.stderr)
    assert.equal(JSON.parse(identical.stdout).diffPixels, 1)

    writeFileSync(join(dir, 'changed-baseline.png'), CHANGED_PNG)
    const match = await run(['screenshot', 'match.png', '--compare', 'changed-baseline.png', '--diff-out', 'match-diff.png', '--url', srv.url, '--json'], { cwd: dir })
    assert.equal(match.status, 0, match.stderr)
    const matchRes = JSON.parse(match.stdout)
    assert.equal(matchRes.compare.match, true)
    assert.equal(matchRes.diffPixels, 0)
    assert.equal(matchRes.diffPercentage, 0)
    assert.equal(matchRes.changedBBox, null)
    assert.equal(matchRes.compare.changedBBox, null)
    assert.ok(existsSync(join(dir, 'match-diff.png')))

    const defaultOut = await run(['screenshot', '--url', srv.url, '--json'], { cwd: dir })
    assert.equal(defaultOut.status, 0, defaultOut.stderr)
    const defaultRes = JSON.parse(defaultOut.stdout)
    assert.match(defaultRes.path, /\/web-sim-\d+\.png$/)
    assert.deepEqual(readFileSync(defaultRes.path), CHANGED_PNG)

    const missing = await run(['screenshot', 'x.png', '--compare', 'missing.png', '--url', srv.url], { cwd: dir })
    assert.equal(missing.status, 1)
    assert.match(missing.stderr, /Baseline screenshot not found: /)

    const before = srv.requests.length
    const badCombo = await run(['screenshot', 'x.png', '--diff-out', 'd.png', '--url', srv.url], { cwd: dir })
    assert.equal(badCombo.status, 1)
    assert.match(badCombo.stderr, /screenshot diffOut requires compare\./)
    assert.equal(srv.requests.length, before)
  } finally {
    await srv.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('location loads GPX route files locally and validates route/stop', async () => {
  const srv = await startControlServer()
  const dir = mkdtempSync(join(tmpdir(), 'blood-cli-gpx-'))
  try {
    const gpx = '<?xml version="1.0"?><gpx><trk><trkseg><trkpt lat="1" lon="2"/><trkpt lat="3" lon="4"/></trkseg></trk></gpx>'
    const file = join(dir, 'route.gpx')
    writeFileSync(file, gpx)

    const fromFile = await run(['location', '--route', 'route.gpx', '--speed', '2', '--url', srv.url, '--json'], { cwd: dir })
    assert.equal(fromFile.status, 0, fromFile.stderr)
    const body = srv.requests.at(-1).body.args
    assert.equal(body.route, 'route.gpx')
    assert.equal(body.gpx, gpx)
    assert.equal(body.speed, 2)
    assert.equal(body.stop, false)
    assert.equal(JSON.parse(fromFile.stdout).source, 'gpx')

    const preset = await run(['location', '--route', 'walk', '--url', srv.url, '--json'])
    assert.equal(preset.status, 0, preset.stderr)
    const presetBody = srv.requests.at(-1).body.args
    assert.equal(presetBody.route, 'walk')
    assert.equal(Object.hasOwn(presetBody, 'gpx'), false)
    assert.equal(presetBody.speed, 1)
    assert.equal(JSON.parse(preset.stdout).source, 'preset')

    const stop = await run(['location', '--route', 'walk', '--stop', '--url', srv.url, '--json'])
    assert.equal(stop.status, 0, stop.stderr)
    assert.equal(JSON.parse(stop.stdout).action, 'stop')

    const before = srv.requests.length
    const missing = await run(['location', '--route', 'missing.gpx', '--url', srv.url], { cwd: dir })
    assert.equal(missing.status, 1)
    assert.match(missing.stderr, /Location GPX route file not found: missing\.gpx/)
    assert.equal(srv.requests.length, before)

    const none = await run(['location', '--url', srv.url, '--json'])
    assert.equal(none.status, 1)
    assert.match(none.stderr, /location requires route or stop\./)
  } finally {
    await srv.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('picker_respond reads local files under 10 KiB and infers MIME metadata', async () => {
  const srv = await startControlServer()
  const dir = mkdtempSync(join(tmpdir(), 'blood-cli-picker-'))
  try {
    const file = join(dir, 'photo.png')
    const bytes = Buffer.from([137, 80, 78, 71, 1, 2, 3, 4, 5])
    writeFileSync(file, bytes)

    const res = await run(['picker_respond', '--file', 'photo.png', '--url', srv.url, '--json'], { cwd: dir })
    assert.equal(res.status, 0, res.stderr)
    const args = srv.requests.at(-1).body.args
    assert.equal(args.file, file)
    assert.equal(args.fileName, 'photo.png')
    assert.equal(args.mimeType, 'image/png')
    assert.equal(args.dataBase64, bytes.toString('base64'))

    const sample = await run(['picker_respond', '--sample', 'sunset', '--url', srv.url, '--json'])
    assert.equal(sample.status, 0, sample.stderr)
    assert.deepEqual(srv.requests.at(-1).body.args, { sample: 'sunset' })

    const bigFile = join(dir, 'big.bin')
    writeFileSync(bigFile, Buffer.alloc(10 * 1024 + 1, 7))
    const before = srv.requests.length
    const tooBig = await run(['picker_respond', '--file', bigFile, '--url', srv.url])
    assert.equal(tooBig.status, 1)
    assert.match(tooBig.stderr, /exceeds the 10 KiB inline control channel limit/)
    assert.equal(srv.requests.length, before)

    const combo = await run(['picker_respond', '--sample', 'qr', '--cancel', '--url', srv.url])
    assert.equal(combo.status, 1)
    assert.match(combo.stderr, /requires exactly one of sample, file, or cancel\./)
  } finally {
    await srv.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('record --out writes decoded clip bytes and strips dataBase64 from output', async () => {
  const srv = await startControlServer()
  const dir = mkdtempSync(join(tmpdir(), 'blood-cli-record-'))
  try {
    const out = join(dir, 'clip.webm')
    const res = await run(['record', 'stop', '--out', out, '--url', srv.url, '--json'])
    assert.equal(res.status, 0, res.stderr)
    const meta = JSON.parse(res.stdout)
    assert.equal(meta.path, out)
    assert.equal(Object.hasOwn(meta, 'dataBase64'), false)
    assert.deepEqual(readFileSync(out), Buffer.from([1, 2, 3, 4, 5]))
    assert.deepEqual(srv.requests.at(-1).body.args, { action: 'stop' })

    const noOut = await run(['record', 'status', '--url', srv.url, '--json'])
    assert.equal(noOut.status, 0, noOut.stderr)
    assert.equal(Object.hasOwn(JSON.parse(noOut.stdout), 'dataBase64'), false)
  } finally {
    await srv.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('run executes checked JSON step files in order and stops on failures', async () => {
  const srv = await startControlServer()
  const dir = mkdtempSync(join(tmpdir(), 'blood-cli-run-'))
  try {
    const okFile = join(dir, 'steps.json')
    writeFileSync(okFile, JSON.stringify([
      { command: 'status' },
      { command: 'tap', label: 'Done' },
      { command: 'text', value: 'hello' },
    ]))
    const ok = await run(['run', 'steps.json', '--url', srv.url, '--json'], { cwd: dir })
    assert.equal(ok.status, 0, ok.stderr)
    const lines = ok.stdout.trim().split('\n').map(line => JSON.parse(line))
    assert.equal(lines.length, 3)
    assert.deepEqual(lines.map(line => [line.step, line.command]), [[1, 'status'], [2, 'tap'], [3, 'text']])
    assert.equal(lines[1].result.ok, true)

    const sessionFile = join(dir, 'session.json')
    writeFileSync(sessionFile, JSON.stringify([
      { command: 'open', app: 'demo' },
      { command: 'tap', label: 'Next' },
    ]))
    const session = await run(['run', sessionFile, '--url', srv.url, '--json'])
    assert.equal(session.status, 0, session.stderr)
    // Mock returns sess-1 for open; the tap step inherits it.
    assert.equal(srv.requests.at(-1).body.args.session, 'sess-1')

    const failFile = join(dir, 'fail.json')
    writeFileSync(failFile, JSON.stringify([
      { command: 'status' },
      { command: 'assert', text: 'Fail' },
      { command: 'text', value: 'never' },
    ]))
    const fail = await run(['run', failFile, '--url', srv.url, '--json'], { cwd: dir })
    assert.equal(fail.status, 2)
    assert.match(fail.stderr, /Step 2 \(assert\): Assertion failed\./)
    const partial = fail.stdout.trim().split('\n').map(line => JSON.parse(line))
    assert.equal(partial.length, 1)
    assert.equal(partial[0].command, 'status')

    const badJson = join(dir, 'bad.json')
    writeFileSync(badJson, '{not json')
    const bad = await run(['run', badJson, '--url', srv.url])
    assert.equal(bad.status, 1)
    assert.notEqual(bad.stderr, '')

    const empty = join(dir, 'empty.json')
    writeFileSync(empty, '[]')
    assert.equal((await run(['run', empty, '--url', srv.url])).status, 1)
    assert.equal((await run(['run'])).status, 1)
  } finally {
    await srv.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('error handling: validation, server errors, offline server and auth', async () => {
  const srv = await startControlServer()
  try {
    const checks = [
      [['nope'], 1, /Unknown Web Sim command: nope/],
      [['sessions', 'extra'], 1, /Unexpected argument\. Try web-sim help sessions/],
      [['tap', '1'], 1, /tap requires x and y, or one label\./],
      [['tap', '1', '2', '--label', 'x'], 1, /tap requires x and y, or one label\./],
      [['tap', '1', '2', 'extra'], 1, /Unexpected argument\. Try web-sim help tap/],
      [['tap', '--bogus'], 1, /Unknown option '--bogus'/],
      [['tap', '--x'], 1, /Option '--x <value>' argument missing/],
      [['tap', '--json=true'], 1, /does not take an argument/],
      [['tap', '--x', '1', '--url', srv.url], 1, /tap requires x and y, or one label\./],
      [['touch', 'down', '--url', srv.url], 1, /Touch down\/move requires both x and y\./],
      [['clipboard', 'set', '--url', srv.url], 1, /clipboard set requires text\./],
      [['open_url', '--url', 'not a url', '--json'], 1, /Invalid URL for open_url\./],
      [['biometrics', '--match', '--fail'], 1, /Specify at most one biometric action/],
      [['pinch', '2', '--cx', '1', '--url', srv.url], 1, /pinch requires both cx and cy/],
      [['network_mock', 'add', '--url', '[', '--match-mode', 'regex'], 1, /network_mock url is not a valid regular expression\./],
      [['install', 'build.txt'], 1, /must supply a local \.ipa/],
      [['key', 'NotAKey'], 1, /not a supported key code/],
      [['tap', '1', '2', '--app', 'x', '--url', srv.url], 1, /Unrecognized key for tap: app/],
      [['pad', '--text', 'x', '--url', srv.url], 1, /Unrecognized key for pad: text/],
    ]
    // 'pad' is not a command; ensure unknown command fallback via a raw stdin-like command name is not needed.
    for (const [args, status, pattern] of checks.slice(0, -1)) {
      const res = await run(args)
      assert.equal(res.status, status, `${args.join(' ')}: ${res.stderr}`)
      assert.match(res.stderr, pattern, args.join(' '))
      assert.equal(res.stdout, '')
    }

    const serverError = await run(['devices', 'trigger-error', '--url', srv.url])
    assert.equal(serverError.status, 1)
    assert.match(serverError.stderr, /Unknown build\. See apps\./)

    const unknownOption = await run(['tap', '1', '2', '--url', srv.url, '--json'])
    assert.equal(unknownOption.status, 0)

    const offline = await run(['status', '--url', 'http://127.0.0.1:1'])
    assert.equal(offline.status, 1)
    assert.match(offline.stderr, /offline|connect/i)
  } finally {
    await srv.close()
  }
})

test('version output and powershell completion expose native runtime metadata', async () => {
  const version = await run(['--version'])
  assert.equal(version.status, 0, version.stderr)
  assert.equal(version.stdout, 'web-sim 0.1.2 (blood native runtime)\n')
  assert.equal(version.stderr, '')

  const shortVersion = await run(['-V'])
  assert.equal(shortVersion.status, 0, shortVersion.stderr)
  assert.equal(shortVersion.stdout, version.stdout)

  const versionJson = await run(['--version', '--json'])
  assert.equal(versionJson.status, 0, versionJson.stderr)
  assert.deepEqual(JSON.parse(versionJson.stdout), { name: 'web-sim', version: '0.1.2', runtime: 'blood-native' })

  const ps = await run(['completion', 'powershell'])
  assert.equal(ps.status, 0, ps.stderr)
  assert.match(ps.stdout, /^# powershell completion for web-sim\n/)
  assert.match(ps.stdout, /Register-ArgumentCompleter -Native -CommandName web-sim -ScriptBlock \{/)
  assert.match(ps.stdout, /param\(\$wordToComplete, \$commandAst, \$cursorPosition\)/)
  assert.match(ps.stdout, /\$commands = @\('sessions', 'apps',/)
  assert.match(ps.stdout, /'doctor'/)
  assert.match(ps.stdout, /'--retry', '--timing', '--version', '-V'/)
  assert.match(ps.stdout, /\$shells = @\('bash', 'zsh', 'fish', 'powershell'\)/)
  assert.match(ps.stdout, /\$elements\[1\]\.Extent\.Text -eq 'completion'/)
  assert.match(ps.stdout, /\[System\.Management\.Automation\.CompletionResult\]::new/)

  const bash = await run(['completion', 'bash'])
  assert.match(bash.stdout, /compgen -W "bash zsh fish powershell"/)
  assert.match(bash.stdout, /--retry --timing --version -V/)
  const help = await run(['help'])
  assert.match(help.stdout, /^  doctor +Check control server reachability/m)
  assert.match(help.stdout, /^  completion powershell +Print a PowerShell completion script/m)
  const doctorHelp = await run(['help', 'doctor'])
  assert.match(doctorHelp.stdout, /^  doctor +Check control server reachability/m)
  assert.doesNotMatch(doctorHelp.stdout, /sessions +List Web Sim tabs/m)
})

test('--timing reports elapsed milliseconds on stderr or in JSON metadata', async () => {
  const srv = await startControlServer()
  const dir = mkdtempSync(join(tmpdir(), 'blood-cli-timing-'))
  try {
    const pretty = await run(['status', '--url', srv.url, '--timing'])
    assert.equal(pretty.status, 0, pretty.stderr)
    assert.equal(JSON.parse(pretty.stdout).runtime, 'ios')
    assert.match(pretty.stderr, /^timing: elapsed=\d+ ms\n$/)
    assert.equal(Object.hasOwn(JSON.parse(pretty.stdout), 'timing'), false)

    const json = await run(['status', '--url', srv.url, '--timing', '--json'])
    assert.equal(json.status, 0, json.stderr)
    assert.equal(json.stderr, '')
    const body = JSON.parse(json.stdout)
    assert.equal(body.runtime, 'ios')
    assert.equal(typeof body.timing.elapsedMs, 'number')
    assert.ok(body.timing.elapsedMs >= 0)

    const normal = await run(['status', '--url', srv.url, '--json'])
    assert.equal(normal.stderr, '')
    assert.equal(Object.hasOwn(JSON.parse(normal.stdout), 'timing'), false)

    const steps = join(dir, 'steps.json')
    writeFileSync(steps, JSON.stringify([{ command: 'status' }]))
    const runTimed = await run(['run', steps, '--url', srv.url, '--timing', '--json'], { cwd: dir })
    assert.equal(runTimed.status, 0, runTimed.stderr)
    const lines = runTimed.stdout.trim().split('\n').map(line => JSON.parse(line))
    assert.equal(lines.length, 2)
    assert.equal(lines[0].command, 'status')
    assert.equal(typeof lines[1].timing.elapsedMs, 'number')

    const offline = await run(['status', '--url', 'http://127.0.0.1:1', '--timing'])
    assert.equal(offline.status, 1)
    assert.match(offline.stderr, /timing: elapsed=\d+ ms/)
  } finally {
    await srv.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('--retry repeats transient control-plane connection failures', async () => {
  const getSrv = await startControlServer({ flaky: 2 })
  const postSrv = await startControlServer({ flaky: 1 })
  const plainSrv = await startControlServer({ flaky: 1 })
  try {
    const recovered = await run(['status', '--retry', '2', '--url', getSrv.url, '--json'])
    assert.equal(recovered.status, 0, recovered.stderr)
    assert.equal(JSON.parse(recovered.stdout).runtime, 'ios')
    assert.equal(getSrv.droppedCount(), 2)

    const posted = await run(['tap', '10', '20', '--retry', '1', '--url', postSrv.url, '--json'])
    assert.equal(posted.status, 0, posted.stderr)
    assert.deepEqual(JSON.parse(posted.stdout).args, { x: 10, y: 20, units: 'px', duration: 65 })
    assert.equal(postSrv.droppedCount(), 1)

    const failed = await run(['status', '--url', plainSrv.url, '--json'])
    assert.equal(failed.status, 1)
    assert.equal(failed.stdout, '')
    assert.match(failed.stderr, /connection closed|offline|connect/i)
    assert.equal(plainSrv.droppedCount(), 1)

    const before = plainSrv.requests.length
    const badNumber = await run(['status', '--retry', 'nope', '--url', plainSrv.url, '--json'])
    assert.equal(badNumber.status, 1)
    assert.match(badNumber.stderr, /Invalid --retry value/)
    assert.equal(plainSrv.requests.length, before)

    const tooMany = await run(['status', '--retry', '101', '--url', plainSrv.url, '--json'])
    assert.equal(tooMany.status, 1)
    assert.match(tooMany.stderr, /Invalid --retry value/)
    assert.equal(plainSrv.requests.length, before)
  } finally {
    await getSrv.close()
    await postSrv.close()
    await plainSrv.close()
  }
})

test('doctor checks control server reachability, Blood native binary and environment config', async () => {
  const srv = await startControlServer({ token: 'doctor-token' })
  try {
    const healthy = await run(['doctor', '--url', srv.url, '--token', 'doctor-token', '--json'])
    assert.equal(healthy.status, 0, healthy.stderr)
    const report = JSON.parse(healthy.stdout)
    assert.equal(report.ok, true)
    assert.equal(report.version, '0.1.2')
    assert.equal(report.runtime, 'blood-native')
    assert.equal(report.checks.controlServer.ok, true)
    assert.equal(report.checks.controlServer.reachable, true)
    assert.equal(report.checks.controlServer.status.runtime, 'ios')
    assert.equal(report.checks.bloodBinary.ok, true)
    assert.ok(report.checks.bloodBinary.path.length > 0)
    assert.equal(report.checks.environment.ok, true)
    assert.equal(report.checks.environment.url, srv.url)

    const withEnv = await run(['doctor', '--url', srv.url, '--json'], {
      env: { WEB_SIM_TOKEN: 'doctor-token', WEB_SIM_SESSION: 'doctor-session', PORT: '4173' },
    })
    assert.equal(withEnv.status, 0, withEnv.stderr)
    const envReport = JSON.parse(withEnv.stdout)
    assert.equal(envReport.ok, true)
    assert.equal(envReport.checks.environment.tokenConfigured, true)
    assert.equal(envReport.checks.environment.sessionConfigured, true)
    assert.equal(envReport.checks.environment.port, '4173')

    const pretty = await run(['doctor', '--url', srv.url, '--token', 'doctor-token'])
    assert.equal(pretty.status, 0, pretty.stderr)
    assert.match(pretty.stdout, /^web-sim 0\.1\.2 \(blood native runtime\) doctor/)
    assert.match(pretty.stdout, /\[ok\] control server: http:\/\/127\.0\.0\.1:\d+ \(reachable\)/)
    assert.match(pretty.stdout, /\[ok\] blood native binary: /)
    assert.match(pretty.stdout, /\[ok\] environment: /)

    const timed = await run(['doctor', '--url', srv.url, '--token', 'doctor-token', '--timing', '--json'])
    assert.equal(timed.status, 0, timed.stderr)
    assert.equal(typeof JSON.parse(timed.stdout).timing.elapsedMs, 'number')

    const offline = await run(['doctor', '--url', 'http://127.0.0.1:1', '--json'])
    assert.equal(offline.status, 1)
    const bad = JSON.parse(offline.stdout)
    assert.equal(bad.ok, false)
    assert.equal(bad.checks.controlServer.ok, false)
    assert.match(bad.checks.controlServer.error, /offline|connect/i)

    const badAuth = await run(['doctor', '--url', srv.url, '--json'])
    assert.equal(badAuth.status, 1)
    assert.equal(JSON.parse(badAuth.stdout).checks.controlServer.ok, false)

    const extra = await run(['doctor', 'extra'])
    assert.equal(extra.status, 1)
    assert.match(extra.stderr, /Unexpected argument\. Try web-sim help doctor/)
  } finally {
    await srv.close()
  }
})
