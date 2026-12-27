import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import makeWebUnityCore from '../runtime/wasm/web-unity-core.mjs'
import makeWebResolutionCore from '../runtime/wasm/web-resolution-core.mjs'
import makePerformance from '../runtime/wasm/performance.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const abi = JSON.parse(readFileSync(resolve(root, 'blood/web-unity-core/abi.json'), 'utf8'))
const source = readFileSync(resolve(root, 'blood/web-unity-core/src/lib.blood'), 'utf8')
const tests = readFileSync(resolve(root, 'blood/web-unity-core/src/lib_tests.blood'), 'utf8')
const manifest = readFileSync(resolve(root, 'blood/web-unity-core/package.blood'), 'utf8')
const generatedPath = resolve(root, 'runtime/wasm/web-unity-core.mjs')
const generated = readFileSync(generatedPath, 'utf8')
const wire = (file) => readFileSync(resolve(root, file), 'utf8')

test('web-unity-core is a pure zero-unsafe zero-import Blood Wasm engine', () => {
  assert.ok(existsSync(resolve(root, 'blood/web-unity-core/src/lib.blood')))
  assert.ok(existsSync(resolve(root, 'blood/web-unity-core/src/lib_tests.blood')))
  assert.ok(existsSync(generatedPath))
  assert.match(manifest, /name:\s*"web-unity-core"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  assert.doesNotMatch(source, /std\.Unsafe|@unsafe|\bextern\b|\blet\s+mut\b|\bstatic\b/)
  assert.doesNotMatch(tests, /std\.Unsafe|@unsafe|\bextern\b|\blet\s+mut\b|\bstatic\b/)
  assert.equal(abi.name, 'web-unity-core')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.deepEqual(abi.imports, [])
  assert.deepEqual(abi.ws, { kind: 'cells', count: 1056 })
  assert.equal(abi.exports.length, 59)
  const exported = [...source.matchAll(/@export\("([^"]+)"\)/g)].map((match) => match[1])
  assert.deepEqual(exported.sort(), abi.exports.map((spec) => spec.name).sort())
  assert.equal((tests.match(/^test "/gm) ?? []).length, 6)

  assert.match(generated, /^\/\/ Generated from blood\/web-unity-core\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /bloodModule\('/)
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"opt":"[sz]"/)
  assert.match(generated, /"ws":\{"kind":"cells","count":1056\}/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)[1]
  const binary = Buffer.from(encoded, 'base64')
  const module = new WebAssembly.Module(binary)
  assert.deepEqual(WebAssembly.Module.imports(module), [])
  const wasmExports = new Set(WebAssembly.Module.exports(module).map((entry) => entry.name))
  const core = makeWebUnityCore({})
  assert.equal(core.blood, true)
  assert.equal(typeof core.raw, 'object')
  assert.ok(core.bytes instanceof Uint8Array)
  assert.equal(core.bytes.byteLength, 1056 * 8)
  for (const spec of abi.exports) {
    assert.ok(wasmExports.has(spec.wasm ?? spec.name), `missing Wasm export ${spec.name}`)
    assert.equal(typeof core[spec.name], 'function', `missing JS export ${spec.name}`)
  }
  assert.ok(binary.length > 0 && binary.length < 512 * 1024, `unexpected Wasm size ${binary.length}`)
})

test('Unity governor helpers and state match the performance engine contract', () => {
  const core = makeWebUnityCore({})
  assert.equal(core.governor_mode_code('native'), 1)
  assert.equal(core.governor_mode_code('fast'), 2)
  assert.equal(core.governor_mode_code('auto'), 0)
  assert.equal(core.governor_mode_code('unknown'), 0)
  assert.equal(core.governor_mode_name(0), 'auto')
  assert.equal(core.governor_mode_name(1), 'native')
  assert.equal(core.governor_mode_name(2), 'fast')
  assert.equal(core.governor_mode_name(9), 'auto')

  const budgets = [
    ['native', false, 0], ['native', true, 0],
    ['fast', false, 570000], ['fast', true, 155000],
    ['auto', false, 1650000], ['auto', true, 240000],
  ]
  for (const [mode, software, expected] of budgets) {
    assert.equal(core.governor_mode_budget(mode, software), expected)
  }
  assert.equal(core.governor_goal_us(0, 0), 60000)
  assert.equal(core.governor_goal_us(0, 70001), 120000)
  assert.equal(core.governor_goal_us(40000, 0), 60000)
  assert.equal(core.governor_goal_us(75000, 0), 75000)
  assert.equal(core.governor_goal_us(200000, 0), 120000)
  assert.equal(core.governor_goal_hz(120000, 0), 120)
  assert.equal(core.governor_cadence_hz(0), 0)
  assert.equal(core.governor_cadence_hz(60000), 60)
  assert.equal(core.governor_target_fps(true, 120), 120)
  assert.equal(core.governor_target_fps(false, 120), 0)
  assert.equal(core.governor_target_fps(true, NaN), 0)
  assert.equal(core.governor_micros(12.5), 12500)
  assert.equal(core.governor_micros(NaN), 0)
  assert.equal(core.governor_micros(Infinity), 0)

  assert.equal(core.governor_hold_next(1, 60000, 60000, 60000), 0)
  assert.equal(core.governor_hold_next(2, 40000, 60000, 60000), 3)
  assert.equal(core.governor_hold_next(2, 60000, 60000, 60000), 1)
  assert.equal(core.governor_hold_next(2, 140000, 100000, 200000), 4)
  assert.equal(core.governor_next_budget(1000000, 4000000, 30000, 60000, false), 550000)
  assert.equal(core.governor_next_budget(200000, 4000000, 10000, 60000, true), 150000)
  assert.equal(core.governor_next_budget(1000000, 4000000, 120000, 60000, false), 1180000)
  assert.equal(core.governor_next_budget(1000000, 4000000, 120000, 60000, true), 420000)

  for (const [mode, software] of [['auto', false], ['auto', true], ['fast', false], ['native', false]]) {
    const perf = makePerformance({})
    const pid = perf.allocate(0)
    const cid = core.governor_allocate(0)
    assert.ok(pid && cid)
    perf.quality_setup(pid, mode, software, 0)
    core.governor_setup(cid, mode, software, 0)
    perf.quality_viewport(pid, 2000, 2000, 0)
    core.governor_viewport(cid, 2000, 2000, 0)
    assert.equal(core.governor_budget(cid), perf.quality_budget(pid))
    assert.equal(core.governor_goal(cid), perf.quality_goal(pid))
    assert.equal(core.governor_cadence(cid), perf.quality_cadence(pid))

    let now = 1000000
    assert.equal(core.governor_frame(cid, now, 2000, 2000, false),
      perf.quality_frame(pid, now, 2000, 2000, false))
    for (let i = 0; i < 140; i++) {
      now += 6666
      assert.equal(core.governor_frame(cid, now, 2000, 2000, false),
        perf.quality_frame(pid, now, 2000, 2000, false), `${mode}/${software} frame ${i}`)
      assert.equal(core.governor_budget(cid), perf.quality_budget(pid))
      assert.equal(core.governor_goal(cid), perf.quality_goal(pid))
    }
    for (let i = 0; i < 24; i++) {
      const sample = i * 16667
      const resume = i === 0
      assert.equal(core.governor_step(cid, resume, sample), perf.quality_step(pid, resume, sample))
    }
    assert.equal(core.governor_cadence(cid), perf.quality_cadence(pid))
    assert.equal(core.governor_cadence_hz(core.governor_cadence(cid)), mode === 'auto' ? 60 : 0)

    const perfOut = perf.capture_state(pid, true, true, false, 100, 100, 100, 100)
    const coreOut = core.capture_state(cid, true, true, false, 100, 100, 100, 100)
    assert.equal(coreOut, perfOut)
    for (const args of [
      [false, true, false, 100, 100, 100, 100],
      [true, false, false, 100, 100, 100, 100],
      [true, true, true, 100, 100, 100, 100],
      [true, true, false, 100, 100, 101, 100],
    ]) {
      assert.equal(core.capture_state(cid, ...args), perf.capture_state(pid, ...args))
    }
    assert.equal(core.capture_timeout(), perf.capture_timeout())
    core.governor_release(cid)
    perf.release(pid)
  }
  const spare = core.governor_allocate(0)
  assert.ok(spare > 0)
  core.governor_release(spare)
})

test('WebGL canvas sizing matches the resolution core and CSS viewport rules', () => {
  const core = makeWebUnityCore({})
  const resolution = makeWebResolutionCore({})
  assert.equal(core.canvas_css_width(393), '393px')
  assert.equal(core.canvas_css_height(852.5), '852.5px')
  assert.equal(core.viewport_css_width(430.25), '430.25px')
  assert.equal(core.viewport_css_height(932), '932px')
  assert.equal(core.canvas_css_width(NaN), '0px')
  assert.equal(core.canvas_css_height(Infinity), '0px')
  assert.equal(core.canvas_css_json(393, 852),
    '{"width":393,"height":852,"cssWidth":"393px","cssHeight":"852px"}')
  assert.equal(core.canvas_area(1000, 500), 500000)
  assert.equal(core.canvas_area(70000, 70000), 16777215)

  for (const [px, py, finite, budget] of [
    [0, 100, true, 100000],
    [100, 100, true, 100000],
    [1000, 500, true, 250000],
    [1000, 1000, true, 250000],
    [2853, 2007, true, 1650000],
    [2853, 2007, true, 907500],
    [1000, 500, false, 0],
  ]) {
    const ratio = resolution.render_ratio(px, py, finite, budget)
    assert.equal(core.canvas_render_ratio(px, py, finite, budget), ratio)
    assert.equal(core.canvas_render_edge(px, ratio), resolution.render_edge(px, ratio))
    assert.equal(core.canvas_render_width(px, py, finite, budget),
      resolution.render_edge(px, ratio))
    assert.equal(core.canvas_render_height(px, py, finite, budget),
      resolution.render_edge(py, ratio))
    for (const scale of [1, 2, 2.625, 3]) {
      assert.equal(core.canvas_resolution_scale(scale, ratio),
        resolution.resolution_scale(scale, ratio))
      const expected = JSON.parse(resolution.resolution_json(px, py, scale, finite, finite ? budget : 0))
      assert.deepEqual(JSON.parse(core.canvas_resolution_json(px, py, scale, finite ? budget : Infinity)),
        { w: expected.w, h: expected.h, scale: expected.scale })
    }
  }
  assert.deepEqual(JSON.parse(core.canvas_resolution_json(1000, 500, 2, 250000)),
    { w: 707, h: 354, scale: 1.414212 })
  assert.deepEqual(JSON.parse(core.canvas_resolution_json(1000, 500, 2, Infinity)),
    { w: 1000, h: 500, scale: 2 })
})

test('AsyncImage URL validation, cache keys, retry states and LRU helpers', () => {
  const core = makeWebUnityCore({})
  assert.equal(core.image_url_kind('data:image/png;base64,AA=='), 1)
  assert.equal(core.image_url_kind('DATA:IMAGE/JPEG;base64,AA=='), 1)
  assert.equal(core.image_url_kind('https://img.test/a.png'), 2)
  assert.equal(core.image_url_kind('HTTP://IMG.TEST/a'), 2)
  assert.equal(core.image_url_kind('file:///etc/passwd'), 0)
  assert.equal(core.image_url_kind('data:text/html,hi'), 0)
  assert.equal(core.image_url_kind('https'), 0)
  assert.equal(core.image_url_valid('https://img.test/a.png'), true)
  assert.equal(core.image_url_valid('file:///etc/passwd'), false)
  assert.equal(core.image_url_is_data('data:image/gif;base64,AA=='), true)
  assert.equal(core.image_url_is_remote('https://img.test/a.png'), true)
  assert.equal(core.async_image_url_kind('https://img.test/a.png'), 2)
  assert.equal(core.async_image_url_valid('data:image/png;base64,AA=='), true)

  assert.equal(core.image_cache_key('HTTPS://User:Pass@Img.Test:8443/A/B?Q=One#Frag'),
    'https://User:Pass@img.test:8443/A/B?Q=One#Frag')
  assert.equal(core.async_image_cache_key('http://Example.TEST/Path'),
    'http://example.test/Path')
  assert.equal(core.image_cache_key('DATA:IMAGE/PNG;base64,AbC='),
    'DATA:IMAGE/PNG;base64,AbC=')
  assert.equal(core.image_cache_key('file:///Tmp/A'), 'file:///Tmp/A')
  assert.equal(core.image_cache_key_hash('HTTPS://IMG.TEST/a?X=1'),
    core.image_cache_key_hash('https://img.test/a?X=1'))
  assert.notEqual(core.image_cache_key_hash('https://img.test/a?X=1'),
    core.image_cache_key_hash('https://img.test/a?X=2'))
  assert.equal(core.image_cache_key_equal('HTTPS://IMG.TEST/a', 'https://img.test/a'), true)
  assert.equal(core.image_cache_key_equal('https://img.test/A', 'https://img.test/a'), false)
  assert.equal(core.image_cache_key_equal('data:image/png;base64,AA==', 'data:image/png;base64,aa=='), false)

  assert.equal(core.image_cache_limit(), 64)
  assert.equal(core.image_lru_limit(), 64)
  assert.equal(core.async_image_lru_limit(), 64)
  assert.equal(core.image_retry_ms(), 5000)
  assert.equal(core.image_state_code('loading'), 0)
  assert.equal(core.image_state_code('ready'), 1)
  assert.equal(core.image_state_code('failed'), 2)
  assert.equal(core.image_state_code('other'), 3)
  assert.equal(core.image_state_name(0), 'loading')
  assert.equal(core.image_state_name(1), 'ready')
  assert.equal(core.image_state_name(2), 'failed')
  assert.equal(core.image_state_name(9), 'unknown')
  assert.equal(core.image_retry_due(false, 0, 100000), false)
  assert.equal(core.image_retry_due(true, 1000, 6000), false)
  assert.equal(core.image_retry_due(true, 1000, 6001), true)
  assert.equal(core.image_retry_due(true, 6000, 1000), false)
  assert.equal(core.image_retry_due(true, NaN, 6001), false)
  assert.equal(core.async_image_retry_due(true, 0, 5000.1), true)
  assert.equal(core.image_cache_action(false, false, 0, 0), 0)
  assert.equal(core.image_cache_action(true, false, 1000, 2000), 1)
  assert.equal(core.image_cache_action(true, true, 1000, 6000), 1)
  assert.equal(core.image_cache_action(true, true, 1000, 6001), 2)
  assert.equal(core.image_lru_over_capacity(65, 64), true)
  assert.equal(core.image_lru_over_capacity(64, 64), false)
  assert.equal(core.image_lru_capacity_ok(64, 64), true)
  assert.equal(core.image_lru_excess(70, 64), 6)
  assert.equal(core.image_lru_excess(10, 64), 0)
  assert.equal(core.image_lru_victim(64, 64, 63), 18446744073709551615)
  assert.equal(core.image_lru_victim(65, 64, 3), 0)
  assert.equal(core.image_lru_victim(65, 64, 0), 1)
  assert.equal(core.image_lru_victim(1, 0, 0), 18446744073709551615)
})

test('web/unity.ts and web/ios-async-image.ts wire the Blood core', () => {
  const unity = wire('web/unity.ts')
  const images = wire('web/ios-async-image.ts')
  assert.match(unity, /import makeWebUnityCore from '\.\.\/runtime\/wasm\/web-unity-core\.mjs'/)
  assert.match(unity, /makeWebUnityCore\(\{\}\)/)
  assert.match(unity, /\.governor_allocate\(/)
  assert.match(unity, /\.governor_setup\(/)
  assert.match(unity, /\.governor_frame\(/)
  assert.match(unity, /\.capture_state\(/)
  assert.match(unity, /\.canvas_css_width\(/)
  assert.match(unity, /\.canvas_css_height\(/)
  assert.match(unity, /\.canvas_resolution_json\(/)
  assert.match(unity, /\.governor_target_fps\(/)
  assert.doesNotMatch(unity, /from '\.\/resolution'/)
  assert.doesNotMatch(unity, /oil\.quality_/)

  assert.match(images, /import makeWebUnityCore from '\.\.\/runtime\/wasm\/web-unity-core\.mjs'/)
  assert.match(images, /makeWebUnityCore\(\{\}\)/)
  assert.match(images, /unityCore\.image_url_kind\(/)
  assert.match(images, /unityCore\.image_cache_key\(/)
  assert.match(images, /unityCore\.image_cache_action\(/)
  assert.match(images, /unityCore\.image_lru_over_capacity\(/)
  assert.match(images, /unityCore\.image_cache_limit\(/)
  assert.doesNotMatch(images, /\/\^data:image\\\/\/i/)
})

test('AsyncImage runtime preserves retries, canonical cache keys and blob cleanup through the core', async () => {
  const { outputFiles } = buildSync({
    stdin: {
      contents: `export { asyncPictures } from './web/ios-async-image'`,
      resolveDir: root,
    },
    bundle: true,
    format: 'iife',
    globalName: 'ui',
    write: false,
  })
  const blobs = new Map()
  const images = []
  let serial = 0
  const realm = {
    Blob,
    ArrayBuffer,
    Uint8Array,
    URL: {
      createObjectURL(blob) {
        const url = 'blob:' + ++serial
        blobs.set(url, blob)
        return url
      },
      revokeObjectURL(url) { blobs.delete(url) },
    },
    Image: class {
      naturalWidth = 96
      naturalHeight = 48
      constructor() { images.push(this) }
      set src(value) {
        this._src = value
        this.onload?.()
      }
      get src() { return this._src }
    },
  }
  runInNewContext(outputFiles[0].text, realm)
  const { asyncPictures } = realm.ui
  const tick = () => new Promise((resolve) => setImmediate(resolve))

  let clock = 0
  let repaints = 0
  const asked = []
  const replies = new Map()
  const load = (url) => {
    asked.push(url)
    return replies.get(url) ?? Promise.resolve({ body: new Uint8Array([1, 2]), mime: 'image/png' })
  }
  const cache = asyncPictures(load, () => repaints++, () => clock)

  const first = cache.get('HTTPS://IMG.TEST/A.png')
  assert.equal(first.state, 'loading')
  await tick()
  assert.equal(first.state, 'ready')
  assert.deepEqual(asked, ['HTTPS://IMG.TEST/A.png'])
  assert.equal(repaints, 1)
  const blob = blobs.get(first.image.src)
  assert.equal(blob.type, 'image/png')
  // Equivalent canonical URLs share one cache entry and do not reload.
  assert.equal(cache.get('https://img.test/A.png'), first)
  assert.deepEqual(asked, ['HTTPS://IMG.TEST/A.png'])

  replies.set('https://img.test/bad', Promise.resolve({}))
  const bad = cache.get('https://img.test/bad')
  await tick()
  assert.equal(bad.state, 'failed')
  clock = 4000
  assert.equal(cache.get('https://img.test/bad'), bad, 'no retry while it stays on screen')
  clock = 10001
  replies.set('https://img.test/bad', Promise.resolve({ body: new Uint8Array([1]), mime: 'image/png' }))
  const retried = cache.get('https://img.test/bad')
  assert.notEqual(retried, bad)
  assert.equal(retried.state, 'loading')
  await tick()
  assert.equal(retried.state, 'ready')

  const rejects = replies.set('https://img.test/throw', Promise.reject(new Error('offline')))
  assert.ok(rejects)
  const failed = cache.get('https://img.test/throw')
  await tick()
  assert.equal(failed.state, 'failed')
  const count = asked.length
  const data = cache.get('data:image/png;base64,AA==')
  await tick()
  assert.equal(asked.length, count)
  assert.equal(data.state, 'ready')
  assert.equal(data.image.src, 'data:image/png;base64,AA==')
  const invalid = cache.get('file:///etc/passwd')
  await tick()
  assert.equal(invalid.state, 'failed')
  assert.equal(asked.length, count)

  for (let i = 0; i < 70; i++) {
    cache.get('https://img.test/' + i)
    cache.get('HTTPS://IMG.TEST/A.png')
  }
  await tick()
  assert.ok(blobs.size <= 64, `cache released excess blobs (${blobs.size})`)
  assert.equal(cache.get('https://img.test/A.png'), first, 'active picture stays cached')
  cache.clear()
  assert.equal(blobs.size, 0)
})
