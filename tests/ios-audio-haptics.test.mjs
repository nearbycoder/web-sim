import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadOil } from '../runtime/ios/oil.mjs'
import { Foundation } from '../runtime/ios/foundation.mjs'
import {
  audioHostNames,
  audioImport,
  audioMessage,
  cleanupAudio,
  finishPlayback,
  isAudioClass,
  parseWavHeader,
} from '../runtime/ios/audio.mjs'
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

function makeWavBytes({ sampleRate = 44100, channels = 2, bitsPerSample = 16, durationSec = 1.0, extraChunk = false } = {}) {
  const bytesPerSample = bitsPerSample / 8
  const blockAlign = channels * bytesPerSample
  const byteRate = sampleRate * blockAlign
  const frameCount = Math.round(sampleRate * durationSec)
  const dataSize = frameCount * blockAlign
  const junkChunkSize = extraChunk ? 16 : 0 // 8-byte header + 8-byte payload
  const totalSize = 44 + junkChunkSize + dataSize
  const buf = new Uint8Array(totalSize)
  const dv = new DataView(buf.buffer)
  const putStr = (off, s) => { for (let i = 0; i < s.length; i++) buf[off + i] = s.charCodeAt(i) }

  putStr(0, 'RIFF')
  dv.setUint32(4, totalSize - 8, true)
  putStr(8, 'WAVE')
  putStr(12, 'fmt ')
  dv.setUint32(16, 16, true)
  dv.setUint16(20, 1, true) // PCM
  dv.setUint16(22, channels, true)
  dv.setUint32(24, sampleRate, true)
  dv.setUint32(28, byteRate, true)
  dv.setUint16(32, blockAlign, true)
  dv.setUint16(34, bitsPerSample, true)

  let off = 36
  if (extraChunk) {
    putStr(off, 'JUNK')
    dv.setUint32(off + 4, 8, true)
    off += 16
  }
  putStr(off, 'data')
  dv.setUint32(off + 4, dataSize, true)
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

function fixture(t, options = {}) {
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
    // 0x240: ObjC delegate trampoline — records [count, x1(sel), x2(arg1), x3(arg2)] into buf at [x0, #16]
    put(0x240,
      0xf9400809, // ldr x9, [x0, #16]
      0xf940012a, // ldr x10, [x9]
      0x9100054a, // add x10, x10, #1
      0xf900012a, // str x10, [x9]
      0xf9000521, // str x1, [x9, #8]
      0xf9000922, // str x2, [x9, #16]
      0xf9000d23, // str x3, [x9, #24]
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
  const prop = ptr => guest.objects.get(ptr)?.value
  const call = (name, ...args) => guest.call(guest.symbol(name), args)
  const sendRaw = (obj, selector, ...args) => call('_objc_msgSend', obj, guest.cstring(selector), ...args)[0]
  const send = (obj, selector, ...args) => Number(sendRaw(obj, selector, ...args))
  const sendFloat = (obj, selector, f32, ...args) => {
    const regs = { 0: obj, 1: guest.cstring(selector), D0: f32Bits(f32) }
    args.forEach((v, i) => { regs[i + 2] = v })
    return Number(guest.call(guest.symbol('_objc_msgSend'), regs)[0])
  }
  const sendDouble = (obj, selector, d0, ...args) => {
    const regs = { 0: obj, 1: guest.cstring(selector), D0: f64Bits(d0) }
    args.forEach((v, i) => { regs[i + 2] = v })
    return Number(guest.call(guest.symbol('_objc_msgSend'), regs)[0])
  }
  const sendTwoDoubles = (obj, selector, d0, d1, ...args) => {
    const regs = { 0: obj, 1: guest.cstring(selector), D0: f64Bits(d0), D1: f64Bits(d1) }
    args.forEach((v, i) => { regs[i + 2] = v })
    return Number(guest.call(guest.symbol('_objc_msgSend'), regs)[0])
  }
  const sendF32 = (obj, selector, ...args) => {
    const regs = { 0: obj, 1: guest.cstring(selector), 8: guest.symbol('_objc_msgSend') }
    args.forEach((v, i) => { regs[i + 2] = v })
    return decodeF32(guest.call(guest.image.base + 0x280, regs)[0])
  }
  const sendF64 = (obj, selector, ...args) => {
    const regs = { 0: obj, 1: guest.cstring(selector), 8: guest.symbol('_objc_msgSend') }
    args.forEach((v, i) => { regs[i + 2] = v })
    return decodeF64(guest.call(guest.image.base + 0x280, regs)[0])
  }
  const makeBlock = (stack = false) => {
    const buf = guest.alloc(32)
    guest.put(buf, 0, 0, 0)
    const block = guest.alloc(40)
    const desc = guest.alloc(16)
    guest.put(desc, 0, 40)
    const isa = guest.symbol(stack ? '__NSConcreteStackBlock' : '__NSConcreteGlobalBlock')
    guest.put(block, isa, 0, guest.image.base + 0x200, desc, buf)
    return {
      block,
      count: () => Number(guest.word(buf)),
      arg1: () => guest.ptr(buf + 8),
      arg2: () => guest.ptr(buf + 16),
    }
  }
  const makeDelegate = (selectorNames) => {
    const sels = Array.isArray(selectorNames) ? selectorNames : [selectorNames]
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
    const buf = guest.alloc(32)
    guest.put(buf, 0, 0, 0, 0)
    guest.put(target + 16, buf)
    return {
      target,
      count: () => Number(guest.word(buf)),
      lastSel: () => guest.string(guest.ptr(buf + 8)),
      arg1: () => guest.ptr(buf + 16),
      arg2: () => guest.ptr(buf + 24),
    }
  }
  const drainWork = () => {
    let steps = 0
    while (guest.workQueue.length && steps++ < 100) {
      const item = guest.workQueue.shift()
      if (typeof item === 'function') item()
      else guest.call(guest.ptr(item + 16), { 0: item, 21: 0 })
    }
  }
  return {
    guest,
    prop,
    call,
    send,
    sendRaw,
    sendFloat,
    sendDouble,
    sendTwoDoubles,
    sendF32,
    sendF64,
    makeBlock,
    makeDelegate,
    drainWork,
  }
}

// ============================================================================
// 1. Metadata & WAV Header Parsing
// ============================================================================
test('isAudioClass, audioHostNames, and parseWavHeader cover audio runtime exports', () => {
  assert.equal(isAudioClass('AVAudioPlayer'), true)
  assert.equal(isAudioClass('AVAudioEngine'), true)
  assert.equal(isAudioClass('AVAudioPlayerNode'), true)
  assert.equal(isAudioClass('AVAudioMixerNode'), true)
  assert.equal(isAudioClass('AVSpeechSynthesizer'), true)
  assert.equal(isAudioClass('AVSpeechUtterance'), true)
  assert.equal(isAudioClass('CHHapticEngine'), true)
  assert.equal(isAudioClass('CHHapticPatternPlayer'), true)
  assert.equal(isAudioClass('NSString'), false)
  assert.equal(isAudioClass(null), false)

  assert.equal(audioHostNames.has('_AudioServicesCreateSystemSoundID'), true)
  assert.equal(audioHostNames.has('_AudioServicesDisposeSystemSoundID'), true)
  assert.equal(audioHostNames.has('_AudioServicesPlaySystemSound'), true)
  assert.equal(audioHostNames.has('_AudioServicesPlayAlertSound'), true)
  assert.equal(audioHostNames.has('_AudioServicesPlaySystemSoundWithCompletion'), true)

  const wav = makeWavBytes({ sampleRate: 44100, channels: 2, bitsPerSample: 16, durationSec: 1.5, extraChunk: true })
  const info = parseWavHeader(wav)
  assert.ok(info)
  assert.equal(info.sampleRate, 44100)
  assert.equal(info.numChannels, 2)
  assert.equal(info.bitsPerSample, 16)
  assert.equal(info.frameLength, 66150)
  assert.ok(Math.abs(info.duration - 1.5) < 1e-6)
  assert.equal(parseWavHeader(new Uint8Array([1, 2, 3, 4])), null)
})

// ============================================================================
// 2. AVAudioPlayer
// ============================================================================
test('AVAudioPlayer supports URL/Data init, WAV duration, volume/pan/rate/loops, commands, and delegate finish', t => {
  const commands = []
  const events = []
  const { guest: g, prop, send, sendRaw, sendFloat, sendDouble, sendF32, sendF64, makeDelegate } = fixture(t, {
    audio: cmd => commands.push(cmd),
    event: ev => events.push(ev),
  })

  const wav2s = makeWavBytes({ sampleRate: 22050, channels: 1, bitsPerSample: 16, durationSec: 2.0 })
  g.files.set('/guest/Documents/chime.wav', wav2s)

  const playerCls = g.symbol('_OBJC_CLASS_$_AVAudioPlayer')
  const errSlot = g.alloc(8)

  // Missing file sets NSError and returns nil
  const missing = send(send(playerCls, 'alloc'), 'initWithContentsOfURL:error:', g.object('NSURL', 'file:///guest/Documents/missing.wav'), errSlot)
  assert.equal(missing, 0)
  assert.equal(prop(g.ptr(errSlot)).code, -43)

  // Empty data sets NSError and returns nil
  const empty = send(send(playerCls, 'alloc'), 'initWithData:error:', g.object('NSData', new Uint8Array(0)), errSlot)
  assert.equal(empty, 0)
  assert.equal(prop(g.ptr(errSlot)).code, -50)

  // Valid URL init parses WAV header duration and channel count
  const player = send(send(playerCls, 'alloc'), 'initWithContentsOfURL:error:', g.object('NSURL', 'file:///guest/Documents/chime.wav'), errSlot)
  assert.ok(player > 0)
  assert.ok(Math.abs(sendF64(player, 'duration') - 2.0) < 1e-6)
  assert.equal(send(player, 'numberOfChannels'), 1)
  assert.equal(send(player, 'isPlaying'), 0)

  // Float properties (S0): volume, pan, rate + enableRate
  assert.ok(Math.abs(sendF32(player, 'volume') - 1.0) < 1e-5)
  sendFloat(player, 'setVolume:', 0.4)
  assert.ok(Math.abs(sendF32(player, 'volume') - 0.4) < 1e-5)

  sendFloat(player, 'setPan:', -0.5)
  assert.ok(Math.abs(sendF32(player, 'pan') - (-0.5)) < 1e-5)

  sendFloat(player, 'setRate:', 1.5)
  assert.ok(Math.abs(sendF32(player, 'rate') - 1.5) < 1e-5)
  assert.equal(send(player, 'enableRate'), 0)

  // Loops (signed integer including -1 for infinite)
  send(player, 'setNumberOfLoops:', BigInt.asUintN(64, -1n))
  assert.equal(BigInt.asIntN(64, sendRaw(player, 'numberOfLoops')), -1n)
  send(player, 'setNumberOfLoops:', 2)
  assert.equal(send(player, 'numberOfLoops'), 2)

  // currentTime (double D0)
  sendDouble(player, 'setCurrentTime:', 0.75)
  assert.ok(Math.abs(sendF64(player, 'currentTime') - 0.75) < 1e-6)

  // prepareToPlay & play (rate should be 1.0 until enableRate is true)
  assert.equal(send(player, 'prepareToPlay'), 1)
  assert.equal(send(player, 'play'), 1)
  assert.equal(send(player, 'isPlaying'), 1)
  const playCmd1 = commands.find(c => c.type === 'play')
  assert.ok(playCmd1)
  assert.ok(Math.abs(playCmd1.volume - 0.4) < 1e-5)
  assert.ok(Math.abs(playCmd1.pan - (-0.5)) < 1e-5)
  assert.equal(playCmd1.rate, 1.0)
  assert.equal(playCmd1.loops, 2)
  assert.ok(Math.abs(playCmd1.offset - 0.75) < 1e-6)

  // Enable rate -> playAtTime: emits configured rate and atTime
  send(player, 'setEnableRate:', 1)
  assert.equal(send(player, 'enableRate'), 1)
  assert.equal(sendDouble(player, 'playAtTime:', 3.25), 1)
  const playCmd2 = commands.filter(c => c.type === 'play').at(-1)
  assert.ok(Math.abs(playCmd2.rate - 1.5) < 1e-5)
  assert.ok(Math.abs(playCmd2.atTime - 3.25) < 1e-6)

  // Pause & Stop
  send(player, 'pause')
  assert.equal(send(player, 'isPlaying'), 0)
  assert.ok(commands.some(c => c.type === 'pause' && c.playerId === playCmd1.playerId))

  send(player, 'play')
  assert.equal(send(player, 'isPlaying'), 1)

  // Delegate callback via finishPlayback
  const del = makeDelegate('audioPlayerDidFinishPlaying:successfully:')
  send(player, 'setDelegate:', del.target)
  assert.equal(send(player, 'delegate'), del.target)
  assert.equal(finishPlayback(g, playCmd1.playerId, true), true)
  assert.equal(send(player, 'isPlaying'), 0)
  assert.equal(del.count(), 1)
  assert.equal(del.lastSel(), 'audioPlayerDidFinishPlaying:successfully:')
  assert.equal(del.arg1(), player)
  assert.equal(del.arg2(), 1)

  // initWithData:error: with stereo WAV
  const wavStereo = makeWavBytes({ sampleRate: 48000, channels: 2, bitsPerSample: 16, durationSec: 0.5 })
  const dataPlayer = send(send(playerCls, 'alloc'), 'initWithData:error:', g.object('NSData', wavStereo), errSlot)
  assert.ok(dataPlayer > 0)
  assert.ok(Math.abs(sendF64(dataPlayer, 'duration') - 0.5) < 1e-6)
  assert.equal(send(dataPlayer, 'numberOfChannels'), 2)
  send(dataPlayer, 'stop')
  assert.ok(commands.some(c => c.type === 'stop'))
  assert.ok(events.some(e => e.kind === 'audio.player.init'))
  assert.ok(events.some(e => e.kind === 'audio.player.play'))
  assert.ok(events.some(e => e.kind === 'audio.player.finish'))
})

// ============================================================================
// 3. AVAudioEngine & Audio Graph
// ============================================================================
test('AVAudioEngine graph manages nodes, connections, formats, PCM buffers, files, and completions', t => {
  const commands = []
  const { guest: g, prop, send, sendFloat, sendDouble, sendF32, sendF64, makeBlock, drainWork } = fixture(t, {
    audio: cmd => commands.push(cmd),
  })

  const engineCls = g.symbol('_OBJC_CLASS_$_AVAudioEngine')
  const nodeCls = g.symbol('_OBJC_CLASS_$_AVAudioPlayerNode')
  const fmtCls = g.symbol('_OBJC_CLASS_$_AVAudioFormat')
  const bufCls = g.symbol('_OBJC_CLASS_$_AVAudioPCMBuffer')
  const fileCls = g.symbol('_OBJC_CLASS_$_AVAudioFile')

  const engine = send(send(engineCls, 'alloc'), 'init')
  const mixer = send(engine, 'mainMixerNode')
  const output = send(engine, 'outputNode')
  assert.ok(mixer > 0 && output > 0)
  assert.equal(send(engine, 'mainMixerNode'), mixer)

  // Mixer outputVolume (float32 S0)
  assert.ok(Math.abs(sendF32(mixer, 'outputVolume') - 1.0) < 1e-5)
  sendFloat(mixer, 'setOutputVolume:', 0.75)
  assert.ok(Math.abs(sendF32(mixer, 'outputVolume') - 0.75) < 1e-5)
  assert.ok(commands.some(c => c.type === 'mixerVolume' && Math.abs(c.volume - 0.75) < 1e-5))

  // Format & PCM Buffer
  const fmt = sendDouble(send(fmtCls, 'alloc'), 'initStandardFormatWithSampleRate:channels:', 48000, 2)
  assert.equal(sendF64(fmt, 'sampleRate'), 48000)
  assert.equal(send(fmt, 'channelCount'), 2)

  const pcm = send(send(bufCls, 'alloc'), 'initWithPCMFormat:frameCapacity:', fmt, 1024)
  assert.equal(send(pcm, 'frameCapacity'), 1024)
  send(pcm, 'setFrameLength:', 512)
  assert.equal(send(pcm, 'frameLength'), 512)
  send(pcm, 'setFrameLength:', 9999)
  assert.equal(send(pcm, 'frameLength'), 1024) // clamped to frameCapacity

  // AVAudioFile
  const wav = makeWavBytes({ sampleRate: 44100, channels: 2, bitsPerSample: 16, durationSec: 0.25 })
  g.files.set('/guest/Documents/fx.wav', wav)
  const file = send(send(fileCls, 'alloc'), 'initForReading:error:', g.object('NSURL', 'file:///guest/Documents/fx.wav'), 0)
  assert.ok(file > 0)
  assert.equal(send(file, 'length'), 11025)
  const procFmt = send(file, 'processingFormat')
  assert.equal(sendF64(procFmt, 'sampleRate'), 44100)
  assert.equal(send(procFmt, 'channelCount'), 2)

  // Attach, connect, prepare, start engine
  const playerNode = send(send(nodeCls, 'alloc'), 'init')
  send(engine, 'attachNode:', playerNode)
  send(engine, 'connect:to:format:', playerNode, mixer, fmt)
  send(engine, 'prepare')
  assert.equal(send(engine, 'isRunning'), 0)
  assert.equal(send(engine, 'startAndReturnError:', 0), 1)
  assert.equal(send(engine, 'isRunning'), 1)
  assert.ok(commands.some(c => c.type === 'engineStart'))

  // Schedule buffer + file with stack block completion handlers
  const bufDone = makeBlock(true)
  const fileDone = makeBlock(true)
  sendFloat(playerNode, 'setVolume:', 0.8)
  assert.ok(Math.abs(sendF32(playerNode, 'volume') - 0.8) < 1e-5)

  send(playerNode, 'scheduleBuffer:completionHandler:', pcm, bufDone.block)
  send(playerNode, 'scheduleFile:atTime:completionHandler:', file, 0, fileDone.block)
  assert.equal(send(playerNode, 'isPlaying'), 0)

  send(playerNode, 'play')
  assert.equal(send(playerNode, 'isPlaying'), 1)
  drainWork()
  const bufPlayCmd = commands.find(c => c.type === 'playBuffer')
  assert.ok(bufPlayCmd)
  assert.equal(bufPlayCmd.frameLength, 1024)
  assert.equal(bufDone.count(), 0)
  assert.equal(finishPlayback(g, bufPlayCmd.playerId, true), true)
  assert.equal(bufDone.count(), 1)
  assert.equal(fileDone.count(), 1)
  const filePlayCmd = commands.find(c => c.type === 'play' && c.url === 'file:///guest/Documents/fx.wav')
  assert.ok(filePlayCmd)
  assert.ok(Math.abs(filePlayCmd.volume - 0.6) < 1e-5) // 0.8 * 0.75 mixerVolume

  // scheduleBuffer:atTime:options:completionHandler: while already playing
  const bufDone2 = makeBlock()
  send(playerNode, 'scheduleBuffer:atTime:options:completionHandler:', pcm, 0, 1, bufDone2.block)
  assert.equal(finishPlayback(g, bufPlayCmd.playerId, true), true)
  assert.equal(bufDone2.count(), 1)

  // Pause & stop node, pause & stop engine, detach node
  send(playerNode, 'pause')
  assert.equal(send(playerNode, 'isPlaying'), 0)
  send(playerNode, 'stop')
  send(engine, 'pause')
  assert.equal(send(engine, 'isRunning'), 0)
  send(engine, 'stop')
  send(engine, 'detachNode:', playerNode)
  assert.equal(prop(engine).nodes.has(playerNode), false)
})

// ============================================================================
// 4. AudioToolbox System Sounds
// ============================================================================
test('AudioToolbox system sounds support create/dispose, standard iOS sound IDs, Taptic, vibrate, and completion', t => {
  const commands = []
  const { guest: g, call, makeBlock, drainWork } = fixture(t, {
    audio: cmd => commands.push(cmd),
  })

  const wav = makeWavBytes({ sampleRate: 22050, channels: 1, durationSec: 0.1 })
  g.files.set('/guest/Documents/click.wav', wav)

  const idSlot = g.alloc(8)
  const url = g.object('NSURL', 'file:///guest/Documents/click.wav')

  // Create custom system sound ID
  const createStatus = Number(BigInt.asIntN(64, call('_AudioServicesCreateSystemSoundID', url, idSlot)[0]))
  assert.equal(createStatus, 0)
  const customId = Number(g.word(idSlot) & 0xffffffffn)
  assert.ok(customId >= 0x10000)

  // Missing file returns error -1500
  const missingStatus = Number(BigInt.asIntN(64, call('_AudioServicesCreateSystemSoundID', g.object('NSURL', 'file:///nope.wav'), idSlot)[0]))
  assert.equal(missingStatus, -1500)

  // Play custom sound + standard IDs
  call('_AudioServicesPlaySystemSound', customId)
  call('_AudioServicesPlaySystemSound', 1104)
  call('_AudioServicesPlaySystemSound', 1105)
  call('_AudioServicesPlayAlertSound', 1007)
  call('_AudioServicesPlaySystemSound', 1306)
  call('_AudioServicesPlaySystemSound', 1519)
  call('_AudioServicesPlaySystemSound', 1520)
  call('_AudioServicesPlaySystemSound', 1521)
  call('_AudioServicesPlaySystemSound', 4095)

  assert.equal(commands[0].type, 'systemSound')
  assert.equal(commands[0].soundId, customId)
  assert.ok(commands[0].data instanceof Uint8Array)
  assert.equal(commands[1].kind, 'keyboardClick')
  assert.equal(commands[2].kind, 'keyboardDelete')
  assert.equal(commands[3].kind, 'triTone')
  assert.equal(commands[3].alert, true)
  assert.equal(commands[4].kind, 'lock')
  assert.deepEqual(commands[5], { type: 'haptic', style: 'peek', soundId: 1519 })
  assert.deepEqual(commands[6], { type: 'haptic', style: 'pop', soundId: 1520 })
  assert.deepEqual(commands[7], { type: 'haptic', style: 'nope', soundId: 1521 })
  assert.deepEqual(commands[8], { type: 'haptic', style: 'vibrate', soundId: 4095 })

  // Completion callback
  const blk = makeBlock(true)
  call('_AudioServicesPlaySystemSoundWithCompletion', 1104, blk.block)
  drainWork()
  assert.equal(blk.count(), 1)

  // Dispose custom system sound ID
  const disposeStatus = Number(BigInt.asIntN(64, call('_AudioServicesDisposeSystemSoundID', customId)[0]))
  assert.equal(disposeStatus, 0)
})

// ============================================================================
// 5. AVSpeechSynthesizer & AVSpeechUtterance
// ============================================================================
test('AVSpeechSynthesizer and AVSpeechUtterance manage speech lifecycle, parameters, and delegate callbacks', t => {
  const commands = []
  const { guest: g, prop, send, sendFloat, sendF32, makeDelegate, drainWork } = fixture(t, {
    audio: cmd => commands.push(cmd),
  })

  const uttCls = g.symbol('_OBJC_CLASS_$_AVSpeechUtterance')
  const synthCls = g.symbol('_OBJC_CLASS_$_AVSpeechSynthesizer')

  const utt = send(uttCls, 'speechUtteranceWithString:', g.object('NSString', 'Hello simulator'))
  assert.equal(prop(send(utt, 'speechString')), 'Hello simulator')
  sendFloat(utt, 'setRate:', 0.6)
  sendFloat(utt, 'setPitchMultiplier:', 1.2)
  sendFloat(utt, 'setVolume:', 0.9)
  assert.ok(Math.abs(sendF32(utt, 'rate') - 0.6) < 1e-5)
  assert.ok(Math.abs(sendF32(utt, 'pitchMultiplier') - 1.2) < 1e-5)
  assert.ok(Math.abs(sendF32(utt, 'volume') - 0.9) < 1e-5)

  const utt2 = send(send(uttCls, 'alloc'), 'initWithString:', g.object('NSString', 'Second line'))
  assert.equal(prop(send(utt2, 'speechString')), 'Second line')

  const synth = send(send(synthCls, 'alloc'), 'init')
  const del = makeDelegate([
    'speechSynthesizer:didStartSpeechUtterance:',
    'speechSynthesizer:didPauseSpeechUtterance:',
    'speechSynthesizer:didContinueSpeechUtterance:',
    'speechSynthesizer:didCancelSpeechUtterance:',
  ])
  send(synth, 'setDelegate:', del.target)
  assert.equal(send(synth, 'delegate'), del.target)

  assert.equal(send(synth, 'isSpeaking'), 0)
  send(synth, 'speakUtterance:', utt)
  assert.equal(send(synth, 'isSpeaking'), 1)
  drainWork()
  assert.equal(del.count(), 1)
  assert.equal(del.lastSel(), 'speechSynthesizer:didStartSpeechUtterance:')
  assert.equal(del.arg2(), utt)

  assert.equal(send(synth, 'pauseSpeakingAtBoundary:', 0), 1)
  drainWork()
  assert.equal(del.lastSel(), 'speechSynthesizer:didPauseSpeechUtterance:')

  assert.equal(send(synth, 'continueSpeaking'), 1)
  drainWork()
  assert.equal(del.lastSel(), 'speechSynthesizer:didContinueSpeechUtterance:')

  assert.equal(send(synth, 'stopSpeakingAtBoundary:', 0), 1)
  assert.equal(send(synth, 'isSpeaking'), 0)
  drainWork()
  assert.equal(del.lastSel(), 'speechSynthesizer:didCancelSpeechUtterance:')

  const speakCmd = commands.find(c => c.type === 'speech' && c.action === 'speak')
  assert.ok(speakCmd)
  assert.equal(speakCmd.text, 'Hello simulator')
  assert.ok(Math.abs(speakCmd.rate - 0.6) < 1e-5)
  assert.ok(Math.abs(speakCmd.pitch - 1.2) < 1e-5)
  assert.ok(Math.abs(speakCmd.volume - 0.9) < 1e-5)
})

// ============================================================================
// 6. CoreHaptics
// ============================================================================
test('CoreHaptics supports capabilities, engine lifecycle, events, patterns, and pattern player playback', t => {
  const commands = []
  const { guest: g, send, sendFloat, sendDouble, sendTwoDoubles, sendF32, sendF64, makeBlock, drainWork } = fixture(t, {
    audio: cmd => commands.push(cmd),
  })

  const engineCls = g.symbol('_OBJC_CLASS_$_CHHapticEngine')
  const paramCls = g.symbol('_OBJC_CLASS_$_CHHapticEventParameter')
  const eventCls = g.symbol('_OBJC_CLASS_$_CHHapticEvent')
  const patternCls = g.symbol('_OBJC_CLASS_$_CHHapticPattern')

  const caps = send(engineCls, 'capabilitiesForHardware')
  assert.equal(send(caps, 'supportsHaptics'), 1)

  const engine = send(send(engineCls, 'alloc'), 'initAndReturnError:', 0)
  assert.ok(engine > 0)
  assert.equal(send(engine, 'startAndReturnError:', 0), 1)

  const startBlk = makeBlock(true)
  send(engine, 'startWithCompletionHandler:', startBlk.block)
  drainWork()
  assert.equal(startBlk.count(), 1)
  assert.equal(startBlk.arg1(), 0) // nil error

  const intensity = sendFloat(
    send(paramCls, 'alloc'),
    'initWithParameterID:value:',
    0.85,
    g.object('NSString', 'HapticIntensity'),
  )
  const sharpness = sendFloat(
    send(paramCls, 'alloc'),
    'initWithParameterID:value:',
    0.6,
    g.object('NSString', 'HapticSharpness'),
  )
  assert.ok(Math.abs(sendF32(intensity, 'value') - 0.85) < 1e-5)

  const paramsArr = g.object('NSArray', [intensity, sharpness])
  const ev1 = sendDouble(
    send(eventCls, 'alloc'),
    'initWithEventType:parameters:relativeTime:',
    0.0,
    g.object('NSString', 'HapticTransient'),
    paramsArr,
  )
  const ev2 = sendTwoDoubles(
    send(eventCls, 'alloc'),
    'initWithEventType:parameters:relativeTime:duration:',
    0.05,
    0.15,
    g.object('NSString', 'HapticContinuous'),
    paramsArr,
  )
  assert.ok(Math.abs(sendF64(ev2, 'relativeTime') - 0.05) < 1e-6)
  assert.ok(Math.abs(sendF64(ev2, 'duration') - 0.15) < 1e-6)

  const pattern = send(
    send(patternCls, 'alloc'),
    'initWithEvents:parameters:error:',
    g.object('NSArray', [ev1, ev2]),
    g.object('NSArray', []),
    0,
  )
  assert.ok(Math.abs(sendF64(pattern, 'duration') - 0.2) < 1e-6)

  const player = send(engine, 'makePlayerWithPattern:error:', pattern, 0)
  assert.ok(player > 0)
  assert.equal(sendDouble(player, 'startAtTime:error:', 0.0, 0), 1)

  const hapticCmd = commands.find(c => c.type === 'haptic' && c.style === 'pattern')
  assert.ok(hapticCmd)
  assert.equal(hapticCmd.events.length, 2)
  assert.ok(Math.abs(hapticCmd.intensity - 0.85) < 1e-5)
  assert.ok(Math.abs(hapticCmd.sharpness - 0.6) < 1e-5)
  assert.ok(Math.abs(hapticCmd.duration - 0.2) < 1e-6)

  assert.equal(sendDouble(player, 'stopAtTime:error:', 0.1, 0), 1)
  assert.ok(commands.some(c => c.type === 'hapticStop' && c.playerId === hapticCmd.playerId))

  const stopBlk = makeBlock()
  send(engine, 'stopWithCompletionHandler:', stopBlk.block)
  drainWork()
  assert.equal(stopBlk.count(), 1)
  assert.equal(stopBlk.arg1(), 0)
})

// ============================================================================
// 7. IOSAudioHost (WebAudio playback, buffer cache, synth, haptics, dispose)
// ============================================================================
function createMockAudioContext() {
  const state = {
    resumed: 0,
    closed: 0,
    decodeCalls: 0,
    sources: [],
    gains: [],
    panners: [],
    oscillators: [],
    connections: [],
  }

  function makeParam(initial) {
    return {
      value: initial,
      events: [],
      setValueAtTime(v, t) { this.value = v; this.events.push(['set', v, t]) },
      linearRampToValueAtTime(v, t) { this.value = v; this.events.push(['linear', v, t]) },
      exponentialRampToValueAtTime(v, t) { this.value = v; this.events.push(['exp', v, t]) },
    }
  }

  const destination = { kind: 'destination' }

  const ctx = {
    state: 'suspended',
    currentTime: 0,
    destination,
    async resume() {
      state.resumed += 1
      ctx.state = 'running'
    },
    async close() {
      state.closed += 1
      ctx.state = 'closed'
    },
    async decodeAudioData(arrayBuffer) {
      state.decodeCalls += 1
      return {
        duration: Math.max(0.1, arrayBuffer.byteLength / 44100),
        length: arrayBuffer.byteLength,
        sampleRate: 44100,
        numberOfChannels: 2,
      }
    },
    createGain() {
      const node = {
        kind: 'gain',
        gain: makeParam(1),
        connectedTo: [],
        disconnected: false,
        connect(target) { this.connectedTo.push(target); state.connections.push([this, target]); return target },
        disconnect() { this.disconnected = true },
      }
      state.gains.push(node)
      return node
    },
    createStereoPanner() {
      const node = {
        kind: 'panner',
        pan: makeParam(0),
        connectedTo: [],
        disconnected: false,
        connect(target) { this.connectedTo.push(target); state.connections.push([this, target]); return target },
        disconnect() { this.disconnected = true },
      }
      state.panners.push(node)
      return node
    },
    createBufferSource() {
      const node = {
        kind: 'source',
        buffer: null,
        loop: false,
        playbackRate: makeParam(1),
        started: null,
        stopped: false,
        disconnected: false,
        onended: null,
        connectedTo: [],
        connect(target) { this.connectedTo.push(target); state.connections.push([this, target]); return target },
        disconnect() { this.disconnected = true },
        start(when = 0, offset = 0) { this.started = { when, offset } },
        stop() { this.stopped = true },
        triggerEnded() { this.onended?.() },
      }
      state.sources.push(node)
      return node
    },
    createOscillator() {
      const node = {
        kind: 'oscillator',
        type: 'sine',
        frequency: makeParam(440),
        startedAt: null,
        stoppedAt: null,
        disconnected: false,
        onended: null,
        connectedTo: [],
        connect(target) { this.connectedTo.push(target); state.connections.push([this, target]); return target },
        disconnect() { this.disconnected = true },
        start(t = 0) { this.startedAt = t },
        stop(t = 0) { this.stoppedAt = t },
      }
      state.oscillators.push(node)
      return node
    },
  }

  return { ctx, state }
}

test('IOSAudioHost gracefully no-ops without AudioContext in headless environments', async () => {
  const IOSAudioHost = loadIOSAudioHost({ AudioContext: undefined, webkitAudioContext: undefined })
  const haptics = []
  const host = new IOSAudioHost({ onHaptic: e => haptics.push(e) })
  assert.equal(await host.unlock(), false)
  assert.equal(host.isUnlocked, false)
  await host.handle({ type: 'play', playerId: 1, data: new Uint8Array([1, 2, 3, 4]) })
  await host.handle({ type: 'systemSound', soundId: 1104 })
  await host.handle({ type: 'haptic', style: 'peek' })
  assert.equal(haptics.length, 1)
  await host.dispose()
  assert.equal(host.isDisposed, true)
})

test('IOSAudioHost unlocks, decodes with cache, wires audio graph, handles loops/mute/synth/haptics/dispose', async () => {
  const IOSAudioHost = loadIOSAudioHost()
  const { ctx, state } = createMockAudioContext()
  const ended = []
  const haptics = []
  const vibrations = []

  const host = new IOSAudioHost({
    createAudioContext: () => ctx,
    onEnded: (id, ok) => ended.push([id, ok]),
    onHaptic: ev => haptics.push(ev),
    vibrate: pattern => vibrations.push(Array.isArray(pattern) ? Array.from(pattern) : pattern),
  })

  // Lazy unlock resumes suspended AudioContext
  assert.equal(host.isUnlocked, false)
  assert.equal(await host.unlock(), true)
  assert.equal(state.resumed, 1)
  assert.equal(host.isUnlocked, true)
  const masterGain = state.gains[0]
  assert.equal(masterGain.connectedTo[0], ctx.destination)

  // Play with Uint8Array -> decodes once & caches
  const sampleBytes = makeWavBytes({ sampleRate: 44100, channels: 2, durationSec: 0.5 })
  await host.handle({
    type: 'play',
    playerId: 10,
    data: sampleBytes,
    cacheKey: 'chime.wav',
    volume: 0.6,
    pan: -0.25,
    rate: 1.25,
    loops: 1,
    offset: 0.1,
  })
  assert.equal(state.decodeCalls, 1)
  assert.equal(host.cachedBufferCount, 1)
  const src1 = state.sources[0]
  const panner1 = state.panners[0]
  const gain1 = state.gains[1]
  // Graph: BufferSource -> StereoPanner -> Gain -> masterGain
  assert.equal(src1.connectedTo[0], panner1)
  assert.equal(panner1.connectedTo[0], gain1)
  assert.equal(gain1.connectedTo[0], masterGain)
  assert.equal(gain1.gain.value, 0.6)
  assert.equal(panner1.pan.value, -0.25)
  assert.equal(src1.playbackRate.value, 1.25)
  assert.equal(src1.loop, false)
  assert.ok(Math.abs(src1.started.offset - 0.1) < 1e-6)

  // Live volume, pan, rate updates
  await host.handle({ type: 'volume', playerId: 10, volume: 0.3, fadeDuration: 0.2 })
  assert.equal(gain1.gain.value, 0.3)
  await host.handle({ type: 'pan', playerId: 10, pan: 0.5 })
  assert.equal(panner1.pan.value, 0.5)
  await host.handle({ type: 'rate', playerId: 10, rate: 1.5 })
  assert.equal(src1.playbackRate.value, 1.5)

  // First end replays loop (loops: 1 => 1 repeat => 2 total plays), second end fires onEnded
  src1.triggerEnded()
  assert.equal(ended.length, 0)
  assert.equal(state.sources.length, 2)
  state.sources[1].triggerEnded()
  assert.deepEqual(ended, [[10, true]])

  // Playing again with same cacheKey hits bufferCache without re-decoding
  await host.handle({ type: 'play', playerId: 11, data: sampleBytes, cacheKey: 'chime.wav', loops: -1 })
  assert.equal(state.decodeCalls, 1)
  assert.equal(state.sources[2].loop, true)

  // Base64 decoding path
  const b64 = Buffer.from(sampleBytes).toString('base64')
  await host.handle({ type: 'play', playerId: 12, data: `data:audio/wav;base64,${b64}`, cacheKey: 'chime-b64' })
  assert.equal(state.decodeCalls, 2)

  // Pause & Stop do not fire spurious onEnded
  ctx.currentTime = 0.2
  await host.handle({ type: 'pause', playerId: 12 })
  await host.handle({ type: 'stop', playerId: 11 })
  assert.equal(ended.length, 1)

  // Muted toggle controls masterGain
  assert.equal(host.muted, false)
  assert.equal(host.toggleMuted(), true)
  assert.equal(masterGain.gain.value, 0)
  host.setMuted(false)
  assert.equal(masterGain.gain.value, 1)

  // System sound oscillator synthesis
  const oscBefore = state.oscillators.length
  await host.handle({ type: 'systemSound', soundId: 1104, kind: 'keyboardClick' })
  assert.equal(state.oscillators.length, oscBefore + 1)
  await host.handle({ type: 'systemSound', soundId: 1007, kind: 'triTone' })
  assert.equal(state.oscillators.length, oscBefore + 4) // 3 notes for tri-tone
  await host.handle({ type: 'systemSound', soundId: 1306, kind: 'lock' })
  assert.equal(state.oscillators.length, oscBefore + 6) // 2 transients for lock

  // Haptics & vibrate via systemSound and haptic commands
  await host.handle({ type: 'systemSound', soundId: 4095 })
  await host.handle({ type: 'haptic', style: 'nope' })
  assert.equal(haptics.length, 2)
  assert.deepEqual(vibrations, [200, [15, 35, 15, 35, 20]])

  // Dispose stops active players, clears cache, closes context
  await host.dispose()
  assert.equal(host.isDisposed, true)
  assert.equal(host.cachedBufferCount, 0)
  assert.equal(host.activePlayerCount, 0)
  assert.equal(state.closed, 1)
})

// ============================================================================
// 8. End-to-end Guest -> IOSAudioHost -> finishPlayback Delegate Roundtrip
// ============================================================================
test('AVAudioPlayer pipes cleanly into IOSAudioHost and calls guest delegate on playback end', async t => {
  const IOSAudioHost = loadIOSAudioHost()
  const { ctx, state } = createMockAudioContext()
  const pending = []
  let guestRef = null

  const host = new IOSAudioHost({
    createAudioContext: () => ctx,
    onEnded: (playerId, success) => {
      if (guestRef) finishPlayback(guestRef, playerId, success)
    },
  })
  await host.unlock()

  const { guest: g, send, makeDelegate } = fixture(t, {
    audio: cmd => { pending.push(host.handle(cmd)) },
  })
  guestRef = g

  const playerCls = g.symbol('_OBJC_CLASS_$_AVAudioPlayer')
  const wav = makeWavBytes({ sampleRate: 44100, channels: 2, durationSec: 0.25 })
  const player = send(send(playerCls, 'alloc'), 'initWithData:error:', g.object('NSData', wav), 0)
  const del = makeDelegate('audioPlayerDidFinishPlaying:successfully:')
  send(player, 'setDelegate:', del.target)
  send(player, 'play')
  await Promise.all(pending)

  assert.equal(send(player, 'isPlaying'), 1)
  assert.equal(state.sources.length, 1)
  state.sources[0].triggerEnded()

  assert.equal(send(player, 'isPlaying'), 0)
  assert.equal(del.count(), 1)
  assert.equal(del.arg1(), player)
  assert.equal(del.arg2(), 1)
  await host.dispose()
})

// ============================================================================
// 9. cleanupAudio & 4-argument audioMessage compatibility
// ============================================================================
test('cleanupAudio stops active players, engines, and speech synthesizers; audioMessage supports 3-arg and 4-arg calls', t => {
  const commands = []
  const { guest: g, send } = fixture(t, { audio: cmd => commands.push(cmd) })

  const wav = makeWavBytes({ sampleRate: 44100, channels: 1, durationSec: 0.5 })
  const player = send(send(g.symbol('_OBJC_CLASS_$_AVAudioPlayer'), 'alloc'), 'initWithData:error:', g.object('NSData', wav), 0)
  send(player, 'play')

  const engine = send(send(g.symbol('_OBJC_CLASS_$_AVAudioEngine'), 'alloc'), 'init')
  send(engine, 'startAndReturnError:', 0)

  const synth = send(send(g.symbol('_OBJC_CLASS_$_AVSpeechSynthesizer'), 'alloc'), 'init')
  const utt = send(g.symbol('_OBJC_CLASS_$_AVSpeechUtterance'), 'speechUtteranceWithString:', g.object('NSString', 'hi'))
  send(synth, 'speakUtterance:', utt)

  // Verify 4-argument audioMessage(g, obj, name, selector) signature works identically
  assert.equal(audioMessage(g, player, 'AVAudioPlayer', 'isPlaying'), true)
  assert.equal(g.x(0), 1)
  assert.equal(audioMessage(g, player, 'NSString', 'isPlaying'), false)

  commands.length = 0
  cleanupAudio(g)
  assert.ok(commands.some(c => c.type === 'stop'))
  assert.ok(commands.some(c => c.type === 'engineStop'))
  assert.ok(commands.some(c => c.type === 'speech' && c.action === 'stop'))
  assert.equal(g._audio, undefined)
})

