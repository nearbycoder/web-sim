import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadOil } from '../runtime/ios/oil.mjs'
import { Foundation } from '../runtime/ios/foundation.mjs'
import {
  audioImport,
  audioMessage,
  cleanupAudio,
  finishPlayback,
  finishSpeech,
  handleSpeechEvent,
  speechBoundary,
} from '../runtime/ios/audio.mjs'
import {
  dispatchSpriteKitTouch,
  emitSpriteKitScene,
  isSpriteKitClass,
  spriteKitMessage,
  stepSpriteKit,
} from '../runtime/ios/spritekit.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc = await MUnicorn()
const oil = await loadOil(await readFile('public/ios.wasm'))

const audioHostBundle = buildSync({
  stdin: {
    contents: `export { IOSAudioHost } from './web/ios-audio'`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: 'iife',
  globalName: 'iosAudioHost',
  write: false,
}).outputFiles[0].text

function loadIOSAudioHost(globals = {}) {
  const ctx = {
    atob,
    Uint8Array,
    Float32Array,
    ArrayBuffer,
    Map,
    Set,
    Promise,
    Math,
    Number,
    String,
    Boolean,
    Object,
    Array,
    Error,
    console,
    ...globals,
  }
  ctx.globalThis = ctx
  runInNewContext(audioHostBundle, ctx)
  return ctx.iosAudioHost.IOSAudioHost
}

class AudioFoundation extends Foundation {
  dispatch(name) {
    if (audioImport(this, name)) return
    return super.dispatch(name)
  }
  message(superclass = false, obj = superclass ? this.ptr(this.x(0)) : this.x(0), selector = this.string(this.x(1))) {
    if (obj && audioMessage(this, obj, selector)) return
    return super.message(superclass, obj, selector)
  }
  close() {
    cleanupAudio(this)
    super.close()
  }
}

function makeSineWav({ sampleRate = 44100, channels = 2, bitsPerSample = 16, durationSec = 1.0, freq = 440, amplitudes = null, audioFormat = 1 } = {}) {
  const bytesPerSample = bitsPerSample / 8
  const blockAlign = channels * bytesPerSample
  const byteRate = sampleRate * blockAlign
  const frameCount = Math.round(sampleRate * durationSec)
  const dataSize = frameCount * blockAlign
  const buf = new Uint8Array(44 + dataSize)
  const dv = new DataView(buf.buffer)
  const putStr = (off, s) => { for (let i = 0; i < s.length; i++) buf[off + i] = s.charCodeAt(i) }
  putStr(0, 'RIFF')
  dv.setUint32(4, 36 + dataSize, true)
  putStr(8, 'WAVE')
  putStr(12, 'fmt ')
  dv.setUint32(16, 16, true)
  dv.setUint16(20, audioFormat, true)
  dv.setUint16(22, channels, true)
  dv.setUint32(24, sampleRate, true)
  dv.setUint32(28, byteRate, true)
  dv.setUint16(32, blockAlign, true)
  dv.setUint16(34, bitsPerSample, true)
  putStr(36, 'data')
  dv.setUint32(40, dataSize, true)

  for (let f = 0; f < frameCount; f++) {
    const phase = (2 * Math.PI * freq * f) / sampleRate
    const base = Math.sin(phase)
    for (let ch = 0; ch < channels; ch++) {
      const amp = amplitudes ? amplitudes[ch] : 1.0
      const sample = Math.max(-1, Math.min(1, base * amp))
      const off = 44 + f * blockAlign + ch * bytesPerSample
      if (audioFormat === 3 && bitsPerSample === 32) {
        dv.setFloat32(off, sample, true)
      } else if (bitsPerSample === 16) {
        dv.setInt16(off, Math.round(sample * 32767), true)
      } else if (bitsPerSample === 8) {
        dv.setUint8(off, Math.max(0, Math.min(255, Math.round(sample * 127 + 128))))
      }
    }
  }
  return buf
}

function f32Bits(value) {
  const dv = new DataView(new ArrayBuffer(8))
  dv.setFloat32(0, value, true)
  return dv.getBigUint64(0, true)
}

function f64Bits(value) {
  const dv = new DataView(new ArrayBuffer(8))
  dv.setFloat64(0, value, true)
  return dv.getBigUint64(0, true)
}

function decodeF32(bits) {
  const dv = new DataView(new ArrayBuffer(8))
  dv.setBigUint64(0, bits, true)
  return dv.getFloat32(0, true)
}

function decodeF64(bits) {
  const dv = new DataView(new ArrayBuffer(8))
  dv.setBigUint64(0, bits, true)
  return dv.getFloat64(0, true)
}

function audioFixture(t, options = {}) {
  const image = arm64Fixture(put => {
    // 0x200: ObjC block trampoline — records [count, x1, x2] into buf at [x0, #32]
    put(0x200,
      0xf9401009, // ldr x9, [x0, #32]
      0xf940012a, // ldr x10, [x9]
      0x9100054a, // add x10, x10, #1
      0xf900012a, // str x10, [x9]
      0xf9000521, // str x1, [x9, #8]
      0xf9000922, // str x2, [x9, #16]
      0xd65f03c0, // ret
    )
    // 0x240: ObjC delegate trampoline — records [count, x1, x2, x3, x4, x5] into buf at [x0, #16]
    put(0x240,
      0xf9400809, // ldr x9, [x0, #16]
      0xf940012a, // ldr x10, [x9]
      0x9100054a, // add x10, x10, #1
      0xf900012a, // str x10, [x9]
      0xf9000521, // str x1, [x9, #8]
      0xf9000922, // str x2, [x9, #16]
      0xf9000d23, // str x3, [x9, #24]
      0xf9001124, // str x4, [x9, #32]
      0xf9001525, // str x5, [x9, #40]
      0xd65f03c0, // ret
    )
    // 0x280: Call target in x8 and return raw D0 bits in x0 (fmov x0, d0)
    put(0x280,
      0xa9bf7bfd, // stp x29, x30, [sp, #-16]!
      0xd63f0100, // blr x8
      0x9e660000, // fmov x0, d0
      0xa8c17bfd, // ldp x29, x30, [sp], #16
      0xd65f03c0, // ret
    )
  })
  const guest = new AudioFoundation(uc, image, { oil, ...options })
  t.after(() => guest.close())

  const objc = guest.symbol('_objc_msgSend')
  const send = (obj, sel, ...args) => Number(guest.call(objc, [obj, guest.cstring(sel), ...args])[0])
  const sendFloat = (obj, sel, fVal, ...args) => {
    const regs = { 0: obj, 1: guest.cstring(sel), D0: f32Bits(fVal), 21: 0 }
    args.forEach((a, i) => { regs[i + 2] = a })
    return Number(guest.call(objc, regs)[0])
  }
  const sendDouble = (obj, sel, dVal, ...args) => {
    const regs = { 0: obj, 1: guest.cstring(sel), D0: f64Bits(dVal), 21: 0 }
    args.forEach((a, i) => { regs[i + 2] = a })
    return Number(guest.call(objc, regs)[0])
  }
  const sendF32 = (obj, sel, ...args) => {
    const regs = { 0: obj, 1: guest.cstring(sel), 8: objc }
    args.forEach((a, i) => { regs[i + 2] = a })
    return decodeF32(guest.call(guest.image.base + 0x280, regs)[0])
  }
  const sendF64 = (obj, sel, ...args) => {
    const regs = { 0: obj, 1: guest.cstring(sel), 8: objc }
    args.forEach((a, i) => { regs[i + 2] = a })
    return decodeF64(guest.call(guest.image.base + 0x280, regs)[0])
  }

  function makeBlock() {
    const buf = guest.alloc(32)
    guest.put(buf, 0, 0, 0, 0)
    const block = guest.alloc(48)
    guest.put(block, guest.symbol('__NSConcreteGlobalBlock'), 0, guest.image.base + 0x200, 0, buf)
    return { block, count: () => Number(guest.word(buf)) }
  }

  function makeDelegate(selectors) {
    const sels = Array.isArray(selectors) ? selectors : [selectors]
    const cls = guest.alloc(48), ro = guest.alloc(48)
    const list = guest.alloc(8 + sels.length * 24)
    const imp = guest.image.base + 0x240
    guest.put(cls + 32, ro)
    guest.put(ro + 32, list)
    guest.put32(list, 24)
    guest.put32(list + 4, sels.length)
    sels.forEach((selName, idx) => {
      guest.put(list + 8 + idx * 24, guest.cstring(selName), 0, imp)
    })
    const target = guest.object('TestAudioDelegate', {}, cls)
    const buf = guest.alloc(64)
    guest.put(buf, 0, 0, 0, 0, 0, 0)
    guest.put(target + 16, buf)
    return {
      target,
      count: () => Number(guest.word(buf)),
      lastSel: () => { const p = guest.ptr(buf + 8); return p ? guest.string(p) : null },
      arg: i => Number(guest.word(buf + 8 + i * 8)),
    }
  }

  return {
    guest,
    prop: ptr => guest.objects.get(ptr)?.value,
    send,
    sendFloat,
    sendDouble,
    sendF32,
    sendF64,
    makeBlock,
    makeDelegate,
    drainWork() { while (guest.workQueue.length) guest.workQueue.shift()() },
  }
}

function createMockAudioContext() {
  const state = { sources: [], gains: [], panners: [], buffers: [], connections: [] }
  const makeParam = initial => ({
    value: initial,
    setValueAtTime(v) { this.value = v },
    linearRampToValueAtTime(v) { this.value = v },
  })
  const ctx = {
    state: 'running',
    currentTime: 0,
    destination: { kind: 'destination' },
    async resume() { ctx.state = 'running' },
    async close() { ctx.state = 'closed' },
    createBuffer(numChannels, length, sampleRate) {
      const channelData = Array.from({ length: numChannels }, () => new Float32Array(length))
      const buf = {
        numberOfChannels: numChannels,
        length,
        sampleRate,
        duration: length / sampleRate,
        channelData,
        getChannelData(c) { return channelData[c] },
        copyToChannel(src, c) { channelData[c].set(src.subarray(0, length)) },
      }
      state.buffers.push(buf)
      return buf
    },
    async decodeAudioData(ab) {
      return { duration: Math.max(0.1, ab.byteLength / 44100), length: ab.byteLength, sampleRate: 44100, numberOfChannels: 2 }
    },
    createGain() {
      const node = {
        kind: 'gain', gain: makeParam(1), connectedTo: [], disconnected: false,
        connect(t) { this.connectedTo.push(t); state.connections.push([this, t]); return t },
        disconnect() { this.disconnected = true },
      }
      state.gains.push(node)
      return node
    },
    createStereoPanner() {
      const node = {
        kind: 'panner', pan: makeParam(0), connectedTo: [], disconnected: false,
        connect(t) { this.connectedTo.push(t); state.connections.push([this, t]); return t },
        disconnect() { this.disconnected = true },
      }
      state.panners.push(node)
      return node
    },
    createBufferSource() {
      const node = {
        kind: 'source', buffer: null, loop: false, playbackRate: makeParam(1),
        started: null, stopped: false, disconnected: false, onended: null, connectedTo: [],
        connect(t) { this.connectedTo.push(t); state.connections.push([this, t]); return t },
        disconnect() { this.disconnected = true },
        start(when = 0, offset = 0) { this.started = { when, offset } },
        stop() { this.stopped = true },
        triggerEnded() { this.onended?.() },
      }
      state.sources.push(node)
      return node
    },
  }
  return { ctx, state }
}

// ============================================================================
// 1. AVAudioPlayer: Live currentTime, rate, loops, pause/resume, & Metering
// ============================================================================
test('AVAudioPlayer tracks live currentTime across rate, loops, pause/play, deviceCurrentTime, and real PCM metering', async t => {
  const IOSAudioHost = loadIOSAudioHost()
  const { ctx, state } = createMockAudioContext()
  const commands = []
  const pending = []
  let nowSec = 10.0
  let guestRef = null

  const host = new IOSAudioHost({
    createAudioContext: () => ctx,
    onEnded: (id, ok) => { if (guestRef) finishPlayback(guestRef, id, ok) },
  })
  await host.unlock()

  const { guest: g, send, sendFloat, sendDouble, sendF32, sendF64, makeDelegate } = audioFixture(t, {
    audio: cmd => { commands.push(cmd); pending.push(host.handle(cmd)) },
  })
  guestRef = g
  g.audioClock = () => nowSec

  // Stereo WAV: ch0 full-scale 440Hz sine (amp=1.0), ch1 silent (amp=0.0), 1.0s duration
  const wav = makeSineWav({ sampleRate: 44100, channels: 2, bitsPerSample: 16, durationSec: 1.0, freq: 440, amplitudes: [1.0, 0.0] })
  const playerCls = g.symbol('_OBJC_CLASS_$_AVAudioPlayer')
  const player = send(send(playerCls, 'alloc'), 'initWithData:error:', g.object('NSData', wav), 0)
  assert.ok(player > 0)
  assert.ok(Math.abs(sendF64(player, 'deviceCurrentTime') - 10.0) < 1e-6)
  assert.equal(send(player, 'isMeteringEnabled'), 0)

  // Before metering enabled, power is -160 dB
  send(player, 'updateMeters')
  assert.ok(Math.abs(sendF32(player, 'averagePowerForChannel:', 0) - (-160)) < 1e-3)
  assert.ok(Math.abs(sendF32(player, 'peakPowerForChannel:', 0) - (-160)) < 1e-3)

  // Configure rate=2.0, loops=1 (2 total plays), enable metering, play at t=10.0
  send(player, 'setEnableRate:', 1)
  sendFloat(player, 'setRate:', 2.0)
  send(player, 'setNumberOfLoops:', 1)
  send(player, 'setMeteringEnabled:', 1)
  assert.equal(send(player, 'isMeteringEnabled'), 1)

  const del = makeDelegate('audioPlayerDidFinishPlaying:successfully:')
  send(player, 'setDelegate:', del.target)
  send(player, 'play')
  await Promise.all(pending)
  assert.ok(Math.abs(sendF64(player, 'currentTime') - 0.0) < 1e-6)

  // Advance clock by 0.2s at 2x rate -> currentTime = 0.4s
  nowSec = 10.2
  assert.ok(Math.abs(sendF64(player, 'currentTime') - 0.4) < 1e-6)

  // Metering while playing: ch0 sine wave (~-3.01 dB avg, ~0 dB peak), ch1 silent (-160 dB)
  send(player, 'updateMeters')
  const avg0 = sendF32(player, 'averagePowerForChannel:', 0)
  const peak0 = sendF32(player, 'peakPowerForChannel:', 0)
  const avg1 = sendF32(player, 'averagePowerForChannel:', 1)
  assert.ok(avg0 > -4.0 && avg0 < -2.0, `expected sine avg near -3dB, got ${avg0}`)
  assert.ok(peak0 > -0.5 && peak0 <= 0.0, `expected sine peak near 0dB, got ${peak0}`)
  assert.ok(Math.abs(avg1 - (-160)) < 1e-3, `expected silent ch1 -160dB, got ${avg1}`)

  // Lower volume to 0.5 -> drops power by ~6 dB
  sendFloat(player, 'setVolume:', 0.5)
  send(player, 'updateMeters')
  const peakHalf = sendF32(player, 'peakPowerForChannel:', 0)
  assert.ok(peakHalf > -6.5 && peakHalf < -5.5, `expected -6dB peak at half volume, got ${peakHalf}`)

  // Advance across loop boundary: at t=10.6 -> elapsed = 1.2s -> wraps to 0.2s in loop 2
  nowSec = 10.6
  assert.ok(Math.abs(sendF64(player, 'currentTime') - 0.2) < 1e-6)

  // Pause preserves offset across arbitrary wall-clock passage
  send(player, 'pause')
  nowSec = 25.0
  assert.ok(Math.abs(sendF64(player, 'currentTime') - 0.2) < 1e-6)

  // Resume from preserved offset 0.2s, advance 0.15s at 2x rate -> 0.5s
  send(player, 'play')
  await Promise.all(pending)
  assert.ok(Math.abs(commands.filter(c => c.type === 'play').at(-1).offset - 0.2) < 1e-6)
  nowSec = 25.15
  assert.ok(Math.abs(sendF64(player, 'currentTime') - 0.5) < 1e-6)

  // Host onEnded finishes loop 1 -> triggers loop 2 -> finishes playback & resets currentTime to 0
  state.sources.at(-1).triggerEnded()
  assert.equal(send(player, 'isPlaying'), 1)
  state.sources.at(-1).triggerEnded()
  assert.equal(send(player, 'isPlaying'), 0)
  assert.equal(sendF64(player, 'currentTime'), 0)
  assert.equal(del.count(), 1)

  // Metering after stop/finish resets to -160 dB
  send(player, 'updateMeters')
  assert.ok(Math.abs(sendF32(player, 'peakPowerForChannel:', 0) - (-160)) < 1e-3)
  await host.dispose()
})

// ============================================================================
// 2. AVAudioFile.readIntoBuffer:error: & AVAudioPlayerNode PCM Playback
// ============================================================================
test('AVAudioFile.readIntoBuffer:error: decodes WAV PCM into guest memory and AVAudioPlayerNode plays it through IOSAudioHost', async t => {
  const IOSAudioHost = loadIOSAudioHost()
  const { ctx, state } = createMockAudioContext()
  const commands = []
  const pending = []
  let guestRef = null

  const host = new IOSAudioHost({
    createAudioContext: () => ctx,
    onEnded: (id, ok) => { if (guestRef) finishPlayback(guestRef, id, ok) },
  })
  await host.unlock()

  const { guest: g, send, sendFloat, sendDouble, makeBlock } = audioFixture(t, {
    audio: cmd => { commands.push(cmd); pending.push(host.handle(cmd)) },
  })
  guestRef = g

  // Create a 16-bit stereo WAV with distinct channel amplitudes (ch0=0.8, ch1=-0.4)
  const wav = makeSineWav({ sampleRate: 48000, channels: 2, bitsPerSample: 16, durationSec: 0.01, freq: 1000, amplitudes: [0.8, -0.4] })
  g.files.set('/guest/Documents/tone.wav', wav)

  const fileCls = g.symbol('_OBJC_CLASS_$_AVAudioFile')
  const bufCls = g.symbol('_OBJC_CLASS_$_AVAudioPCMBuffer')
  const engineCls = g.symbol('_OBJC_CLASS_$_AVAudioEngine')
  const nodeCls = g.symbol('_OBJC_CLASS_$_AVAudioPlayerNode')

  const file = send(send(fileCls, 'alloc'), 'initForReading:error:', g.object('NSURL', 'file:///guest/Documents/tone.wav'), 0)
  assert.equal(send(file, 'length'), 480)
  const fmt = send(file, 'processingFormat')
  const pcm = send(send(bufCls, 'alloc'), 'initWithPCMFormat:frameCapacity:', fmt, 128)

  // Read first 128 frames via readIntoBuffer:error:
  const errPtr = g.alloc(8)
  g.put(errPtr, 0)
  assert.equal(send(file, 'readIntoBuffer:error:', pcm, errPtr), 1)
  assert.equal(send(pcm, 'frameLength'), 128)
  assert.equal(send(file, 'framePosition'), 128)

  // Verify decoded Float32 samples in guest memory match the WAV sine waves
  const chTable = send(pcm, 'floatChannelData')
  const ch0Ptr = g.ptr(chTable)
  const ch1Ptr = g.ptr(chTable + 8)
  const ch0View = new DataView(g.read(ch0Ptr, 128 * 4).buffer)
  const ch1View = new DataView(g.read(ch1Ptr, 128 * 4).buffer)
  const sampleIdx = 12 // 1000Hz at 48kHz -> 48 samples/cycle -> idx 12 is peak sin(pi/2)=1
  assert.ok(Math.abs(ch0View.getFloat32(sampleIdx * 4, true) - 0.8) < 1e-3)
  assert.ok(Math.abs(ch1View.getFloat32(sampleIdx * 4, true) - (-0.4)) < 1e-3)

  // Pipe buffer into AVAudioPlayerNode -> IOSAudioHost -> WebAudio AudioBuffer -> onended completion
  const engine = send(send(engineCls, 'alloc'), 'init')
  const mixer = send(engine, 'mainMixerNode')
  const playerNode = send(send(nodeCls, 'alloc'), 'init')
  send(engine, 'attachNode:', playerNode)
  send(engine, 'connect:to:format:', playerNode, mixer, fmt)
  send(engine, 'startAndReturnError:', 0)
  sendFloat(playerNode, 'setVolume:', 0.75)
  sendFloat(playerNode, 'setPan:', -0.3)

  const done = makeBlock()
  send(playerNode, 'scheduleBuffer:completionHandler:', pcm, done.block)
  send(playerNode, 'play')
  await Promise.all(pending)

  const playBufCmd = commands.find(c => c.type === 'playBuffer')
  assert.ok(playBufCmd)
  assert.equal(playBufCmd.sampleRate, 48000)
  assert.equal(playBufCmd.frameLength, 128)
  assert.equal(playBufCmd.channels.length, 2)
  assert.ok(Math.abs(playBufCmd.channels[0][sampleIdx] - 0.8) < 1e-3)
  assert.ok(Math.abs(playBufCmd.channels[1][sampleIdx] - (-0.4)) < 1e-3)

  // IOSAudioHost built a real WebAudio AudioBuffer and wired source -> panner -> gain -> master
  assert.equal(state.buffers.length, 1)
  assert.equal(state.buffers[0].sampleRate, 48000)
  assert.equal(state.buffers[0].numberOfChannels, 2)
  assert.equal(state.buffers[0].length, 128)
  assert.ok(Math.abs(state.buffers[0].channelData[0][sampleIdx] - 0.8) < 1e-3)
  assert.ok(Math.abs(state.buffers[0].channelData[1][sampleIdx] - (-0.4)) < 1e-3)
  assert.equal(state.sources.length, 1)
  assert.equal(state.sources[0].buffer, state.buffers[0])
  assert.equal(state.sources[0].connectedTo[0], state.panners[0])
  assert.equal(state.panners[0].connectedTo[0], state.gains[1])
  assert.ok(Math.abs(state.panners[0].pan.value - (-0.3)) < 1e-5)
  assert.ok(Math.abs(state.gains[1].gain.value - 0.75) < 1e-5)

  // Completion handler waits for onended and fires when source completes
  assert.equal(done.count(), 0)
  state.sources[0].triggerEnded()
  assert.equal(done.count(), 1)

  // Invalid non-WAV file sets NSError on readIntoBuffer:error:
  g.files.set('/guest/Documents/raw.bin', Uint8Array.of(1, 2, 3, 4))
  const badFile = send(send(fileCls, 'alloc'), 'initForReading:error:', g.object('NSURL', 'file:///guest/Documents/raw.bin'), 0)
  assert.equal(send(badFile, 'readIntoBuffer:error:', pcm, errPtr), 0)
  assert.ok(g.ptr(errPtr) > 0)

  // Seeking and frameCount read works
  send(file, 'setFramePosition:', 0)
  assert.equal(send(file, 'readIntoBuffer:frameCount:error:', pcm, 64, errPtr), 1)
  assert.equal(send(pcm, 'frameLength'), 64)
  assert.equal(send(file, 'framePosition'), 64)
  await host.dispose()
})

// ============================================================================
// 3. AVSpeechSynthesizer Voices & onboundary / onend / oncancel Callbacks
// ============================================================================
test('AVSpeechSynthesisVoice.speechVoices() populates voices and speech callbacks drive delegate lifecycle', async t => {
  const spoken = []
  const Host = loadIOSAudioHost({
    SpeechSynthesisUtterance: class {
      constructor(text) { this.text = text }
    },
    speechSynthesis: {
      getVoices() { return [{ voiceURI: 'v-en', lang: 'en-US', name: 'TestVoice' }] },
      speak(u) { spoken.push(u) },
      pause() {},
      resume() {},
      cancel() {},
    },
  })

  let guestRef = null
  const host = new Host({
    onSpeechEvent: ev => { if (guestRef) handleSpeechEvent(guestRef, ev) },
  })
  const { guest: g, prop, send, makeDelegate, drainWork } = audioFixture(t, {
    audio: cmd => { host.handle(cmd) },
  })
  guestRef = g

  const voiceCls = g.symbol('_OBJC_CLASS_$_AVSpeechSynthesisVoice')
  const uttCls = g.symbol('_OBJC_CLASS_$_AVSpeechUtterance')
  const synthCls = g.symbol('_OBJC_CLASS_$_AVSpeechSynthesizer')

  // speechVoices returns deterministic fallback voices in headless Node
  const voicesArr = send(voiceCls, 'speechVoices')
  const voices = prop(voicesArr)
  assert.ok(Array.isArray(voices) && voices.length >= 4)
  const firstVoice = voices[0]
  assert.equal(prop(send(firstVoice, 'language')), 'en-US')
  assert.ok(prop(send(firstVoice, 'name')).length > 0)
  assert.ok(prop(send(firstVoice, 'identifier')).length > 0)

  // voiceWithLanguage: matches deterministic catalog
  const gb = send(voiceCls, 'voiceWithLanguage:', g.object('NSString', 'en-GB'))
  assert.equal(prop(send(gb, 'language')), 'en-GB')
  assert.equal(prop(send(gb, 'name')), 'Daniel')

  // Speak utterance with voice & delegate wired through IOSAudioHost
  const utt = send(uttCls, 'speechUtteranceWithString:', g.object('NSString', 'Hello world'))
  send(utt, 'setVoice:', gb)
  const synth = send(send(synthCls, 'alloc'), 'init')
  const del = makeDelegate([
    'speechSynthesizer:didStartSpeechUtterance:',
    'speechSynthesizer:willSpeakRangeOfSpeechString:utterance:',
    'speechSynthesizer:didFinishSpeechUtterance:',
    'speechSynthesizer:didCancelSpeechUtterance:',
  ])
  send(synth, 'setDelegate:', del.target)
  send(synth, 'speakUtterance:', utt)
  drainWork()
  assert.equal(send(synth, 'isSpeaking'), 1)
  assert.equal(del.lastSel(), 'speechSynthesizer:didStartSpeechUtterance:')
  assert.equal(spoken.length, 1)
  assert.equal(spoken[0].lang, 'en-GB')

  // Boundary event delivers NSRange (location=6, length=5) + utterance
  spoken[0].onboundary({ charIndex: 6, charLength: 5 })
  assert.equal(del.lastSel(), 'speechSynthesizer:willSpeakRangeOfSpeechString:utterance:')
  assert.equal(del.arg(1), synth)
  assert.equal(del.arg(2), 6)
  assert.equal(del.arg(3), 5)
  assert.equal(del.arg(4), utt)

  // onend clears isSpeaking and delivers didFinishSpeechUtterance:
  spoken[0].onend()
  assert.equal(send(synth, 'isSpeaking'), 0)
  assert.equal(del.lastSel(), 'speechSynthesizer:didFinishSpeechUtterance:')
  assert.equal(del.arg(1), synth)
  assert.equal(del.arg(2), utt)

  // Second utterance canceled via oncancel clears isSpeaking and delivers didCancelSpeechUtterance:
  send(synth, 'speakUtterance:', utt)
  drainWork()
  assert.equal(send(synth, 'isSpeaking'), 1)
  spoken[1].oncancel()
  assert.equal(send(synth, 'isSpeaking'), 0)
  assert.equal(del.lastSel(), 'speechSynthesizer:didCancelSpeechUtterance:')

  // Direct API helpers also work standalone
  send(synth, 'speakUtterance:', utt)
  drainWork()
  assert.equal(speechBoundary(g, prop(synth).id, 0, 5), true)
  assert.equal(finishSpeech(g, prop(synth).id, false), true)
  assert.equal(send(synth, 'isSpeaking'), 0)
  await host.dispose()
})

// ============================================================================
// SpriteKit Mock Guest Helper
// ============================================================================
function makePngBytes(width, height) {
  const bytes = new Uint8Array(24)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  const dv = new DataView(bytes.buffer)
  dv.setUint32(8, 13, false)
  bytes.set([0x49, 0x48, 0x44, 0x52], 12) // IHDR
  dv.setUint32(16, width, false)
  dv.setUint32(20, height, false)
  return bytes
}

function makeJpegBytes(width, height) {
  // Minimal valid JPEG: SOI (FF D8) + APP0 (FF E0, len 4) + SOF0 (FF C0, len 11, precision 8, h, w) + EOI (FF D9)
  const bytes = new Uint8Array([
    0xff, 0xd8,
    0xff, 0xe0, 0x00, 0x04, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x0b, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x11, 0x00,
    0xff, 0xd9,
  ])
  return bytes
}

function createSpriteKitGuest(resources = {}) {
  let nextAddr = 0x10000
  const mem = new Map(), words = new Map(), objects = new Map(), symbols = new Map(), names = new Map()
  const xRegs = new BigUint64Array(32), dRegs = new Float64Array(32)
  const resourceMap = new Map(Object.entries(resources))

  const g = {
    objects,
    dirty: false,
    bundleResources: { read: name => resourceMap.get(name) ?? null },
    alloc(bytes = 64) {
      const addr = nextAddr
      nextAddr += Math.max(16, (bytes + 15) & ~15)
      return addr
    },
    symbol(name) {
      let p = symbols.get(name)
      if (!p) { p = g.alloc(16); symbols.set(name, p); names.set(p, name) }
      return p
    },
    put(addr, ...vals) { vals.forEach((v, i) => words.set(addr + i * 8, BigInt.asUintN(64, BigInt(v)))) },
    put8(addr, byte) { mem.set(addr, byte & 0xff) },
    read(addr, len) {
      const out = new Uint8Array(len)
      for (let i = 0; i < len; i++) out[i] = mem.get(addr + i) || 0
      return out
    },
    word(addr) { return words.get(addr) ?? 0n },
    ptr(addr) { return Number(words.get(addr) ?? 0n) },
    object(name, value, cls = 0) {
      const addr = g.alloc(64)
      const isa = cls || g.symbol('_OBJC_CLASS_$_' + name)
      g.put(addr, isa)
      objects.set(addr, { name, value, cls: cls || isa })
      return addr
    },
    objName(addr) {
      const rec = objects.get(addr)
      if (rec?.name) return rec.name
      const sym = names.get(addr)
      return sym?.startsWith('_OBJC_CLASS_$_') ? sym.slice(14) : (sym || '')
    },
    cls(name) { return g.symbol('_OBJC_CLASS_$_' + name) },
    reg(index, value) {
      if (value === undefined) return xRegs[index]
      xRegs[index] = BigInt.asUintN(64, BigInt(value))
    },
    x(index) { return Number(xRegs[index]) },
    double(index, value) {
      if (value === undefined) return dRegs[index]
      dRegs[index] = Number(value)
    },
    ret(v = 0) { xRegs[0] = BigInt.asUintN(64, BigInt(v)) },
    nsString(s) { return g.object('NSString', s) },
    nsArray(a) { return g.object('NSArray', a) },
    uiColor(c) { return g.object('UIColor', c) },
    send(target, sel, { x = [], d = [] } = {}) {
      xRegs.fill(0n); dRegs.fill(0)
      xRegs[0] = BigInt(target)
      x.forEach((v, i) => {
        if (typeof v === 'function') { xRegs[i + 2] = 0n; xFnArgs[i + 2] = v }
        else { xRegs[i + 2] = BigInt.asUintN(64, BigInt(v)); delete xFnArgs[i + 2] }
      })
      d.forEach((v, i) => { dRegs[i] = v })
      const ok = spriteKitMessage(g, target, sel)
      assert.equal(ok, true, `spriteKitMessage failed for ${sel}`)
      return Number(xRegs[0])
    },
  }
  const xFnArgs = {}
  const origX = g.x
  g.x = index => (index in xFnArgs ? xFnArgs[index] : origX(index))
  return g
}

// ============================================================================
// 4. SpriteKit Texture Dimensions (PNG & JPEG) & colorBlendFactor Propagation
// ============================================================================
test('SKSpriteNode loads real PNG/JPEG dimensions and propagates colorBlendFactor into emitSpriteKitScene', () => {
  const g = createSpriteKitGuest({
    'hero.png': makePngBytes(128, 96),
    'bg.jpg': makeJpegBytes(320, 180),
  })
  const view = g.send(g.cls('SKView'), 'alloc')
  g.send(view, 'initWithFrame:', { d: [0, 0, 400, 300] })
  const scene = g.send(g.cls('SKScene'), 'sceneWithSize:', { d: [400, 300] })
  g.send(view, 'presentScene:', { x: [scene] })

  // PNG sprite loads real 128x96 dimensions (even without .png extension)
  const hero = g.send(g.cls('SKSpriteNode'), 'spriteNodeWithImageNamed:', { x: [g.nsString('hero')] })
  g.send(hero, 'size')
  assert.equal(g.double(0), 128)
  assert.equal(g.double(1), 96)
  g.send(hero, 'setPosition:', { d: [200, 150] })
  g.send(hero, 'setColor:', { x: [g.uiColor('#ff0000')] })
  g.send(hero, 'setColorBlendFactor:', { d: [0.65] })
  g.send(scene, 'addChild:', { x: [hero] })

  // JPEG sprite loads real 320x180 dimensions
  const bg = g.send(g.cls('SKSpriteNode'), 'spriteNodeWithImageNamed:', { x: [g.nsString('bg.jpg')] })
  g.send(bg, 'size')
  assert.equal(g.double(0), 320)
  assert.equal(g.double(1), 180)
  g.send(bg, 'setPosition:', { d: [200, 150] })
  g.send(scene, 'addChild:', { x: [bg] })

  // Missing image falls back to 64x64
  const missing = g.send(g.cls('SKSpriteNode'), 'spriteNodeWithImageNamed:', { x: [g.nsString('missing.png')] })
  g.send(missing, 'size')
  assert.equal(g.double(0), 64)
  assert.equal(g.double(1), 64)

  // SKTexture.textureWithImageNamed: also parses JPEG
  const jpgTex = g.send(g.cls('SKTexture'), 'textureWithImageNamed:', { x: [g.nsString('bg.jpg')] })
  g.send(jpgTex, 'size')
  assert.equal(g.double(0), 320)
  assert.equal(g.double(1), 180)

  // emitSpriteKitScene propagates real bounds & colorBlendFactor
  const elements = emitSpriteKitScene(g, view)
  const heroEl = elements.find(e => e.node === hero)
  const bgEl = elements.find(e => e.node === bg)
  assert.ok(heroEl && bgEl)
  assert.equal(heroEl.bounds.width, 128)
  assert.equal(heroEl.bounds.height, 96)
  assert.equal(heroEl.background, '#ff0000')
  assert.equal(heroEl.texture, 'hero')
  assert.ok(Math.abs(heroEl.colorBlendFactor - 0.65) < 1e-6)
  assert.equal(bgEl.bounds.width, 320)
  assert.equal(bgEl.bounds.height, 180)
  assert.equal(bgEl.colorBlendFactor, 0)
})

// ============================================================================
// 5. SpriteKit SKCameraNode Inverse Transform (emit & view/scene conversion)
// ============================================================================
test('SKCameraNode applies inverse position, scale, and rotation to emitted nodes and coordinate conversion', () => {
  const g = createSpriteKitGuest()
  const view = g.send(g.cls('SKView'), 'alloc')
  g.send(view, 'initWithFrame:', { d: [0, 0, 400, 300] })
  const scene = g.send(g.cls('SKScene'), 'sceneWithSize:', { d: [400, 300] })
  g.send(view, 'presentScene:', { x: [scene] })

  const cam = g.send(g.cls('SKCameraNode'), 'node')
  g.send(cam, 'setPosition:', { d: [100, 50] })
  g.send(cam, 'setXScale:', { d: [2] })
  g.send(cam, 'setYScale:', { d: [2] })
  g.send(cam, 'setZRotation:', { d: [Math.PI / 2] })
  g.send(scene, 'addChild:', { x: [cam] })
  g.send(scene, 'setCamera:', { x: [cam] })

  // World sprite at camera center (100, 50) with size (40, 20)
  const centerSprite = g.send(g.cls('SKSpriteNode'), 'spriteNodeWithColor:size:', { x: [g.uiColor('#00ff00')], d: [40, 20] })
  g.send(centerSprite, 'setPosition:', { d: [100, 50] })
  g.send(scene, 'addChild:', { x: [centerSprite] })

  // Offset sprite at (120, 50) -> dx=20, dy=0 -> rotated by -90deg -> (0, -20) -> scaled by 1/2 -> (0, -10) in cam space
  const offsetSprite = g.send(g.cls('SKSpriteNode'), 'spriteNodeWithColor:size:', { x: [g.uiColor('#0000ff')], d: [20, 20] })
  g.send(offsetSprite, 'setPosition:', { d: [120, 50] })
  g.send(scene, 'addChild:', { x: [offsetSprite] })

  // HUD child parented directly to SKCameraNode stays pinned at camera-local offset (0, 100)
  const hud = g.send(g.cls('SKSpriteNode'), 'spriteNodeWithColor:size:', { x: [g.uiColor('#ffffff')], d: [20, 10] })
  g.send(hud, 'setPosition:', { d: [0, 100] })
  g.send(cam, 'addChild:', { x: [hud] })

  const elements = emitSpriteKitScene(g, view)
  const cEl = elements.find(e => e.node === centerSprite)
  const oEl = elements.find(e => e.node === offsetSprite)
  const hEl = elements.find(e => e.node === hud)

  // Center sprite appears centered in 400x300 view, halved in size (20x10), rotated by -pi/2
  assert.ok(Math.abs(cEl.bounds.x - 190) < 1e-4)
  assert.ok(Math.abs(cEl.bounds.y - 145) < 1e-4)
  assert.ok(Math.abs(cEl.bounds.width - 20) < 1e-4)
  assert.ok(Math.abs(cEl.bounds.height - 10) < 1e-4)
  assert.ok(Math.abs(cEl.rotation - (-Math.PI / 2)) < 1e-5)

  // Offset sprite at camLocal (0, -10) -> view center (200, 150 + 10) = (200, 160), size 10x10
  assert.ok(Math.abs(oEl.bounds.x - 195) < 1e-4)
  assert.ok(Math.abs(oEl.bounds.y - 155) < 1e-4)

  // HUD child stays unscaled (20x10) and unrotated at view (200, 150 - 100) = (200, 50)
  assert.ok(Math.abs(hEl.bounds.x - 190) < 1e-4)
  assert.ok(Math.abs(hEl.bounds.y - 45) < 1e-4)
  assert.ok(Math.abs(hEl.bounds.width - 20) < 1e-4)
  assert.ok(Math.abs(hEl.bounds.height - 10) < 1e-4)
  assert.ok(Math.abs((hEl.rotation || 0)) < 1e-5)

  // convertPoint:toScene: & convertPoint:fromScene: roundtrip through camera inverse
  g.send(view, 'convertPoint:toScene:', { x: [scene], d: [200, 150] })
  assert.ok(Math.abs(g.double(0) - 100) < 1e-4)
  assert.ok(Math.abs(g.double(1) - 50) < 1e-4)

  g.send(view, 'convertPoint:fromScene:', { x: [scene], d: [120, 50] })
  assert.ok(Math.abs(g.double(0) - 200) < 1e-4)
  assert.ok(Math.abs(g.double(1) - 160) < 1e-4)

  // Touch at view (200, 160) maps to scene (120, 50)
  const touchRes = dispatchSpriteKitTouch(g, view, 'began', 200, 160)
  assert.ok(Math.abs(touchRes.scenePoint.x - 120) < 1e-4)
  assert.ok(Math.abs(touchRes.scenePoint.y - 50) < 1e-4)
})

// ============================================================================
// 6. SpriteKit New SKActions: customAction, animateWithTextures, setTexture, colorize
// ============================================================================
test('SKAction supports customActionWithDuration:actionBlock:, animateWithTextures:timePerFrame:, setTexture:, and colorizeWithColor:colorBlendFactor:duration:', () => {
  const g = createSpriteKitGuest({
    'f0.png': makePngBytes(32, 32),
    'f1.png': makePngBytes(48, 48),
    'f2.png': makePngBytes(64, 64),
  })
  const view = g.send(g.cls('SKView'), 'alloc')
  g.send(view, 'initWithFrame:', { d: [0, 0, 300, 300] })
  const scene = g.send(g.cls('SKScene'), 'sceneWithSize:', { d: [300, 300] })
  g.send(view, 'presentScene:', { x: [scene] })

  const sprite = g.send(g.cls('SKSpriteNode'), 'spriteNodeWithColor:size:', { x: [g.uiColor('#000000')], d: [20, 20] })
  g.send(sprite, 'setColorBlendFactor:', { d: [0] })
  g.send(scene, 'addChild:', { x: [sprite] })

  const t0 = g.send(g.cls('SKTexture'), 'textureWithImageNamed:', { x: [g.nsString('f0.png')] })
  const t1 = g.send(g.cls('SKTexture'), 'textureWithImageNamed:', { x: [g.nsString('f1.png')] })
  const t2 = g.send(g.cls('SKTexture'), 'textureWithImageNamed:', { x: [g.nsString('f2.png')] })

  // 1. setTexture:resize:
  const setTex = g.send(g.cls('SKAction'), 'setTexture:resize:', { x: [t0, 1] })
  g.send(sprite, 'runAction:', { x: [setTex] })
  stepSpriteKit(g, 0.016)
  assert.equal(g.send(sprite, 'texture'), t0)
  g.send(sprite, 'size')
  assert.equal(g.double(0), 32)
  assert.equal(g.double(1), 32)

  // 2. customActionWithDuration:actionBlock:
  const customCalls = []
  const custom = g.send(g.cls('SKAction'), 'customActionWithDuration:actionBlock:', {
    x: [(node, elapsed) => customCalls.push({ node, elapsed })],
    d: [0.5],
  })
  let customDone = 0
  g.send(sprite, 'runAction:completion:', { x: [custom, () => { customDone++ }] })
  stepSpriteKit(g, 0.2)
  stepSpriteKit(g, 0.2)
  assert.equal(customDone, 0)
  stepSpriteKit(g, 0.2)
  assert.equal(customDone, 1)
  assert.equal(customCalls.length, 3)
  assert.equal(customCalls[0].node, sprite)
  assert.ok(Math.abs(customCalls[0].elapsed - 0.2) < 1e-6)
  assert.ok(Math.abs(customCalls[1].elapsed - 0.4) < 1e-6)
  assert.ok(Math.abs(customCalls[2].elapsed - 0.5) < 1e-6)

  // 3. animateWithTextures:timePerFrame:
  const anim = g.send(g.cls('SKAction'), 'animateWithTextures:timePerFrame:', { x: [g.nsArray([t0, t1, t2])], d: [0.1] })
  g.send(anim, 'duration')
  assert.ok(Math.abs(g.double(0) - 0.3) < 1e-6)
  g.send(sprite, 'runAction:', { x: [anim] })
  stepSpriteKit(g, 0.05)
  assert.equal(g.send(sprite, 'texture'), t0)
  stepSpriteKit(g, 0.1) // elapsed=0.15 -> frame 1
  assert.equal(g.send(sprite, 'texture'), t1)
  stepSpriteKit(g, 0.1) // elapsed=0.25 -> frame 2
  assert.equal(g.send(sprite, 'texture'), t2)
  stepSpriteKit(g, 0.1) // finished
  assert.equal(g.send(sprite, 'hasActions'), 0)

  // Reversed animateWithTextures cycles t2 -> t1 -> t0
  const revAnim = g.send(anim, 'reversedAction')
  g.send(sprite, 'runAction:', { x: [revAnim] })
  stepSpriteKit(g, 0.05)
  assert.equal(g.send(sprite, 'texture'), t2)
  stepSpriteKit(g, 0.1)
  assert.equal(g.send(sprite, 'texture'), t1)
  stepSpriteKit(g, 0.2)
  assert.equal(g.send(sprite, 'texture'), t0)

  // 4. colorizeWithColor:colorBlendFactor:duration:
  const targetColor = g.uiColor('#ff8000')
  const colorize = g.send(g.cls('SKAction'), 'colorizeWithColor:colorBlendFactor:duration:', {
    x: [targetColor],
    d: [0.8, 0.4],
  })
  g.send(sprite, 'runAction:', { x: [colorize] })
  stepSpriteKit(g, 0.2) // halfway -> blend = 0.4, interpolated color #804000
  g.send(sprite, 'colorBlendFactor')
  assert.ok(Math.abs(g.double(0) - 0.4) < 1e-5)
  const midColorPtr = g.send(sprite, 'color')
  assert.equal(g.objects.get(midColorPtr).value, '#804000')
  stepSpriteKit(g, 0.2) // done -> blend = 0.8, exact targetColor pointer
  g.send(sprite, 'colorBlendFactor')
  assert.ok(Math.abs(g.double(0) - 0.8) < 1e-5)
  assert.equal(g.send(sprite, 'color'), targetColor)
})

// ============================================================================
// 7. SKPhysicsWorld Spatial Queries (point, rect, raycast)
// ============================================================================
test('SKPhysicsWorld supports bodyAtPoint:, enumerateBodiesAtPoint:usingBlock:, enumerateBodiesInRect:usingBlock:, and bodyAlongRayStart:end:', () => {
  const g = createSpriteKitGuest()
  const scene = g.send(g.cls('SKScene'), 'sceneWithSize:', { d: [400, 400] })
  const world = g.send(scene, 'physicsWorld')

  const makeBox = (x, y, w, h) => {
    const n = g.send(g.cls('SKNode'), 'node')
    g.send(n, 'setPosition:', { d: [x, y] })
    const b = g.send(g.cls('SKPhysicsBody'), 'bodyWithRectangleOfSize:', { d: [w, h] })
    g.send(n, 'setPhysicsBody:', { x: [b] })
    g.send(scene, 'addChild:', { x: [n] })
    return { n, b }
  }
  const makeCircle = (x, y, r) => {
    const n = g.send(g.cls('SKNode'), 'node')
    g.send(n, 'setPosition:', { d: [x, y] })
    const b = g.send(g.cls('SKPhysicsBody'), 'bodyWithCircleOfRadius:', { d: [r] })
    g.send(n, 'setPhysicsBody:', { x: [b] })
    g.send(scene, 'addChild:', { x: [n] })
    return { n, b }
  }

  const boxNear = makeBox(100, 100, 40, 40)
  const circleOverlap = makeCircle(110, 100, 20)
  const boxFar = makeBox(250, 100, 40, 40)

  // bodyAtPoint: hits boxNear at (90, 100) and returns 0 in empty space
  assert.equal(g.send(world, 'bodyAtPoint:', { d: [85, 100] }), boxNear.b)
  assert.equal(g.send(world, 'bodyAtPoint:', { d: [10, 10] }), 0)

  // enumerateBodiesAtPoint:usingBlock: finds both overlapping bodies at (105, 100)
  const atOverlap = []
  g.send(world, 'enumerateBodiesAtPoint:usingBlock:', {
    x: [body => atOverlap.push(body)],
    d: [105, 100],
  })
  assert.deepEqual(atOverlap, [boxNear.b, circleOverlap.b])

  // Stop flag halts enumeration early
  const stoppedEarly = []
  g.send(world, 'enumerateBodiesAtPoint:usingBlock:', {
    x: [(body, stopPtr) => { stoppedEarly.push(body); g.put8(stopPtr, 1) }],
    d: [105, 100],
  })
  assert.deepEqual(stoppedEarly, [boxNear.b])

  // enumerateBodiesInRect:usingBlock: finds circleOverlap + boxFar in [115..260, 80..120]
  const inRect = []
  g.send(world, 'enumerateBodiesInRect:usingBlock:', {
    x: [body => inRect.push(body)],
    d: [125, 80, 140, 40],
  })
  assert.deepEqual(inRect, [circleOverlap.b, boxFar.b])

  // bodyAlongRayStart:end: returns closest hit along the ray direction
  assert.equal(g.send(world, 'bodyAlongRayStart:end:', { d: [0, 100, 300, 100] }), boxNear.b)
  assert.equal(g.send(world, 'bodyAlongRayStart:end:', { d: [350, 100, 0, 100] }), boxFar.b)
  assert.equal(g.send(world, 'bodyAlongRayStart:end:', { d: [0, 300, 350, 300] }), 0)

  // enumerateBodiesAlongRayStart:end:usingBlock: returns hits ordered by distance with hit point & normal
  const rayHits = []
  g.send(world, 'enumerateBodiesAlongRayStart:end:usingBlock:', {
    x: [(body, pt, normal) => rayHits.push({ body, pt, normal })],
    d: [0, 100, 300, 100],
  })
  assert.equal(rayHits.length, 3)
  assert.equal(rayHits[0].body, boxNear.b)
  assert.ok(Math.abs(rayHits[0].pt.x - 80) < 1e-4)
  assert.equal(rayHits[0].normal.dx, -1)
  assert.equal(rayHits[2].body, boxFar.b)
})

// ============================================================================
// 8. SKPhysicsJointPin & SKPhysicsJointSpring Constraints
// ============================================================================
test('SKPhysicsJointPin and SKPhysicsJointSpring constrain rigid bodies during physics simulation', () => {
  assert.equal(isSpriteKitClass('SKPhysicsJointPin'), true)
  assert.equal(isSpriteKitClass('SKPhysicsJointSpring'), true)

  const g = createSpriteKitGuest()
  const view = g.send(g.cls('SKView'), 'alloc')
  g.send(view, 'initWithFrame:', { d: [0, 0, 400, 400] })
  const scene = g.send(g.cls('SKScene'), 'sceneWithSize:', { d: [400, 400] })
  g.send(view, 'presentScene:', { x: [scene] })
  const world = g.send(scene, 'physicsWorld')

  // --- Pin joint: pendulum bob offset by 50 from static anchor swings while keeping radius = 50 ---
  const pivot = g.send(g.cls('SKNode'), 'node')
  g.send(pivot, 'setPosition:', { d: [100, 200] })
  const pivotBody = g.send(g.cls('SKPhysicsBody'), 'bodyWithCircleOfRadius:', { d: [5] })
  g.send(pivotBody, 'setDynamic:', { x: [0] })
  g.send(pivot, 'setPhysicsBody:', { x: [pivotBody] })
  g.send(scene, 'addChild:', { x: [pivot] })

  const bob = g.send(g.cls('SKNode'), 'node')
  g.send(bob, 'setPosition:', { d: [150, 200] })
  const bobBody = g.send(g.cls('SKPhysicsBody'), 'bodyWithCircleOfRadius:', { d: [10] })
  g.send(bobBody, 'setLinearDamping:', { d: [0] })
  g.send(bobBody, 'setAngularDamping:', { d: [0] })
  g.send(bob, 'setPhysicsBody:', { x: [bobBody] })
  g.send(scene, 'addChild:', { x: [bob] })

  const pin = g.send(g.cls('SKPhysicsJointPin'), 'jointWithBodyA:bodyB:anchor:', {
    x: [pivotBody, bobBody],
    d: [100, 200],
  })
  g.send(pin, 'setShouldEnableLimits:', { x: [1] })
  g.send(pin, 'setLowerAngleLimit:', { d: [-0.5] })
  g.send(pin, 'setUpperAngleLimit:', { d: [0.5] })
  assert.equal(g.send(pin, 'shouldEnableLimits'), 1)
  g.send(world, 'addJoint:', { x: [pin] })

  for (let i = 0; i < 30; i++) stepSpriteKit(g, 1 / 60)

  g.send(bob, 'position')
  const bx = g.double(0), by = g.double(1)
  const distFromPivot = Math.hypot(bx - 100, by - 200)
  assert.ok(Math.abs(distFromPivot - 50) < 1.5, `pin should preserve arm length ~50, got ${distFromPivot}`)
  assert.ok(by < 200, `gravity should swing bob downward, got y=${by}`)
  g.send(bob, 'zRotation')
  assert.ok(g.double(0) >= -0.51 && g.double(0) <= 0.51, `pin angle limit should clamp rotation, got ${g.double(0)}`)

  // --- Spring joint: stretched dynamic body is pulled back toward static anchor ---
  g.send(world, 'removeAllJoints')
  g.send(world, 'setGravity:', { d: [0, 0] })

  const wall = g.send(g.cls('SKNode'), 'node')
  g.send(wall, 'setPosition:', { d: [200, 200] })
  const wallBody = g.send(g.cls('SKPhysicsBody'), 'bodyWithCircleOfRadius:', { d: [5] })
  g.send(wallBody, 'setDynamic:', { x: [0] })
  g.send(wall, 'setPhysicsBody:', { x: [wallBody] })
  g.send(scene, 'addChild:', { x: [wall] })

  const weight = g.send(g.cls('SKNode'), 'node')
  g.send(weight, 'setPosition:', { d: [300, 200] })
  const weightBody = g.send(g.cls('SKPhysicsBody'), 'bodyWithCircleOfRadius:', { d: [10] })
  g.send(weightBody, 'setLinearDamping:', { d: [0] })
  g.send(weight, 'setPhysicsBody:', { x: [weightBody] })
  g.send(scene, 'addChild:', { x: [weight] })

  // Anchors at (200, 200) and (200, 200) -> restLength = 0, initial stretch = 100
  const spring = g.send(g.cls('SKPhysicsJointSpring'), 'jointWithBodyA:bodyB:anchorA:anchorB:', {
    x: [wallBody, weightBody],
    d: [200, 200, 200, 200],
  })
  // Attach localAnchorB at weight's center by creating at current rest then displacing weight
  g.send(world, 'removeAllJoints')
  g.send(weight, 'setPosition:', { d: [200, 200] })
  const spring2 = g.send(g.cls('SKPhysicsJointSpring'), 'jointWithBodyA:bodyB:anchorA:anchorB:', {
    x: [wallBody, weightBody],
    d: [200, 200, 200, 200],
  })
  g.send(spring2, 'setFrequency:', { d: [2.0] })
  g.send(spring2, 'setDamping:', { d: [0.6] })
  g.send(world, 'addJoint:', { x: [spring2] })
  // Now stretch weight to x=300 and simulate!
  g.send(weight, 'setPosition:', { d: [300, 200] })

  for (let i = 0; i < 45; i++) stepSpriteKit(g, 1 / 60)

  g.send(weight, 'position')
  const wx = g.double(0)
  assert.ok(wx < 240 && wx > 160, `damped spring should pull weight back near x=200, got ${wx}`)
  assert.equal(g.send(spring, 'bodyA'), wallBody)
  assert.equal(g.send(spring2, 'bodyB'), weightBody)
})
