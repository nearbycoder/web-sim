import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'

const bundle = buildSync({
  entryPoints: ['web/ios-audio.ts'], bundle: true, format: 'iife', globalName: 'audio', write: false,
}).outputFiles[0].text

function load(globals = {}) {
  const sandbox = { atob, Uint8Array, ...globals }
  runInNewContext(bundle, sandbox)
  return sandbox.audio.IOSAudioHost
}

// Deliberately omit panner, parameter automation and lock support. The native
// bridge must also work with a partial WebAudio implementation.
function context() {
  const sources = [], tones = [], gains = [], decodes = []
  function createNode(list) {
    const node = {
      connect(target) { this.target = target },
      disconnect() { this.disconnected = true },
      start(when, offset) { this.when = when; this.offset = offset },
      stop(time) { this.end = time },
    }
    list.push(node)
    return node
  }
  const ctx = {
    state: 'running', currentTime: 0, destination: {},
    async close() { ctx.state = 'closed' },
    createGain() { return Object.assign(createNode(gains), { gain: { value: 1 } }) },
    createBufferSource() { return Object.assign(createNode(sources), { playbackRate: {} }) },
    createOscillator() { return Object.assign(createNode(tones), { frequency: {} }) },
    async decodeAudioData(input) {
      decodes.push(new Uint8Array(input))
      return { duration: 0.3 }
    },
  }
  return { ctx, sources, tones, gains, decodes }
}

test('shared in-flight decodes, LRU hits, sampled keys and data URLs preserve buffer ownership', async () => {
  const Host = load()
  const { ctx, decodes } = context()
  const host = new Host({ createAudioContext: () => ctx, maxCacheEntries: 2 })
  const prepare = (data, cacheKey) => host.handle({ type: 'prepare', playerId: 1, data, cacheKey })
  const bytes = new Uint8Array(65537).fill(37)
  await Promise.all([prepare(bytes), prepare(bytes.slice()), prepare(bytes.slice())])
  assert.equal(decodes.length, 1)
  assert.notEqual(decodes[0].buffer, bytes.buffer)
  await prepare('data:audio/wav;base64, AQIDBA== ')
  assert.deepEqual([...decodes[1]], [1, 2, 3, 4])
  await prepare(bytes)
  const changed = bytes.slice()
  changed[128]++
  await prepare(changed)
  assert.equal(host.cachedBufferCount, 2)
  await prepare(bytes)
  assert.equal(decodes.length, 3)
  await prepare('AQIDBA==')
  assert.equal(decodes.length, 4)
  await prepare('invalid base64?')
  await prepare('')
  assert.equal(decodes.length, 4)
  await host.dispose()
})

test('pause and resume follow the playback clock and ignore callbacks from retired sources', async () => {
  const Host = load()
  const { ctx, sources, gains } = context()
  const ended = []
  const host = new Host({ createAudioContext: () => ctx, onEnded: (...args) => ended.push(args) })
  const play = { type: 'play', playerId: 1 }
  const data = new Uint8Array([7])
  for (const elapsed of [0.1, 0.3, 1.3, 2 ** 47 + 0.25, Number.MAX_VALUE]) {
    ctx.currentTime = 0
    await host.handle({ ...play, data, offset: 0.02, rate: 0.75, volume: 0.4, atTime: 2 })
    const first = sources.at(-1)
    const stale = first.onended
    assert.equal(first.when, 2)
    assert.equal(first.target, gains.at(-1))
    ctx.currentTime = elapsed
    await host.handle({ type: 'pause', playerId: 1 })
    assert.equal(first.disconnected, true)
    await host.handle(play)
    const next = sources.at(-1)
    assert.equal(next.offset, Math.min((0.02 + elapsed * 0.75) % 0.3, 0.3 - 0.001))
    assert.equal(next.target.gain.value, 0.4)
    assert.equal(next.playbackRate.value, 0.75)
    stale()
    assert.equal(host.activePlayerCount, 1)
    await host.handle({ type: 'engineStop', engineId: 1 })
  }
  assert.equal(host.activePlayerCount, 0)
  assert.deepEqual(ended, [])
  await host.dispose()
})

test('decode failures fall back to scheduled tones and completed nodes disconnect', async () => {
  const Host = load()
  const { ctx, tones, gains } = context()
  ctx.currentTime = 1.25
  ctx.decodeAudioData = async () => { throw new Error('unsupported format') }
  const host = new Host({ createAudioContext: () => ctx })
  await host.handle({ type: 'systemSound', soundId: 1007, data: Uint8Array.of(9) })
  assert.equal(host.cachedBufferCount, 0)
  assert.deepEqual(tones.map(o => [o.type, o.frequency.value, o.when, o.end]), [
    ['sine', 1046.5, 1.25, 1.25 + 0.085 + 0.002],
    ['sine', 1318.5, 1.25 + 0.09, 1.25 + 0.09 + 0.085 + 0.002],
    ['sine', 1568, 1.25 + 0.18, 1.25 + 0.18 + 0.14 + 0.002],
  ])
  for (const tone of tones) {
    assert.equal(tone.target.target, gains[0])
    assert.equal(tone.target.gain.value, 0.18)
    tone.onended()
    assert.ok(tone.disconnected && tone.target.disconnected)
  }
  await host.dispose()
})

test('late decoder resolutions cannot restart disposed hosts or leak state into another host', async () => {
  const Host = load()
  const first = context(), second = context()
  const outstanding = Promise.withResolvers()
  first.ctx.decodeAudioData = () => outstanding.promise
  const a = new Host({ createAudioContext: () => first.ctx })
  const b = new Host({ createAudioContext: () => second.ctx })
  const cmd = { type: 'play', playerId: 1, data: Uint8Array.of(1, 2), cacheKey: 'one' }
  const pending = a.handle(cmd)
  const sound = a.handle({ type: 'systemSound', soundId: 1, data: cmd.data, url: 'one' })
  await b.handle(cmd)
  await a.dispose()
  outstanding.resolve({ duration: 1 })
  await Promise.all([pending, sound])
  assert.equal(a.cachedBufferCount, 0)
  assert.equal(first.sources.length + first.tones.length, 0)
  assert.equal(await a.unlock(), false)
  assert.equal(b.cachedBufferCount, 1)
  assert.equal(b.activePlayerCount, 1)
  await b.dispose()
})

test('haptics and speech use optional host callbacks without opening an audio context', async () => {
  const speech = [], vibrations = []
  const Host = load({
    SpeechSynthesisUtterance: class { constructor(text) { this.text = text } },
    speechSynthesis: {
      speak(u) { speech.push({ ...u }) }, pause() { speech.push('pause') },
      resume() { speech.push('resume') }, cancel() { speech.push('cancel') },
    },
  })
  const host = new Host({
    createAudioContext: () => assert.fail('unexpected audio context'),
    vibrate: pattern => vibrations.push(structuredClone(pattern)),
    muted: true,
  })
  const text = '音🎼'.repeat(25000)
  for (const action of ['speak', 'pause', 'continue', 'stop']) {
    await host.handle({ type: 'speech', action, synthesizerId: 3, text, rate: 0.625, pitch: 5, volume: 1 })
  }
  assert.deepEqual(speech, [{ text, rate: 1.25, pitch: 2, volume: 0 }, 'pause', 'resume', 'cancel'])
  for (const duration of [undefined, 0.0105, 0.001, 0.3, Infinity]) {
    await host.handle({ type: 'haptic', style: 'pattern', duration, events: [{}] })
  }
  await host.handle({ type: 'systemSound', soundId: 1521 })
  assert.deepEqual(vibrations, [20, 11, 10, 250, 10, [15, 35, 15, 35, 20]])
  await host.dispose()
})
