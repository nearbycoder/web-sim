import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { audioImport, audioMessage, cleanupAudio, finishPlayback, parseWavHeader } from '../runtime/ios/audio.mjs'
import { Foundation } from '../runtime/ios/foundation.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc = await MUnicorn()
const oil = await loadOil(await readFile('public/ios.wasm'))
const image = arm64Fixture(put => {
  // A block appends its captured integer to a guest-owned completion log.
  put(0x200,
    0xf9401009, // ldr x9,[x0,#32]  (log)
    0xf940140a, // ldr x10,[x0,#40] (integer)
    0xf940012b, // ldr x11,[x9]     (count)
    0x9100056b, // add x11,x11,#1
    0xf900012b, // str x11,[x9]
    0xf82b792a, // str x10,[x9,x11,lsl #3]
    0xd65f03c0, // ret
  )
})
function setup(t) {
  const commands = []
  const g = new Foundation(uc, image, { oil, audio: cmd => commands.push(cmd), supportsHaptics: false })
  t.after(() => g.close())
  const value = ptr => g.objects.get(ptr)?.value
  const objc = g.symbol('_objc_msgSend')
  const send = (obj, sel, ...args) => Number(g.call(objc, [obj, g.cstring(sel), ...args])[0])
  const alloc = name => send(g.symbol('_OBJC_CLASS_$_' + name), 'alloc')
  return { g, commands, alloc, send, value }
}

function wave(chunks) {
  const total = chunks.reduce((n, [, data]) => n + 8 + data.length + (data.length & 1), 12)
  const bytes = new Uint8Array(total + 29).subarray(13, 13 + total)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const tag = (pos, text) => bytes.set(Buffer.from(text), pos)
  tag(0, 'RIFF')
  view.setUint32(4, total - 8, true)
  tag(8, 'WAVE')
  let offset = 12
  for (const [id, data, declared = data.length] of chunks) {
    tag(offset, id)
    view.setUint32(offset + 4, declared, true)
    bytes.set(data, offset + 8)
    offset += 8 + data.length + (data.length & 1)
  }
  return bytes
}

test('WAV chunk traversal preserves padding, view offsets, missing fields and clipped lengths', () => {
  const fmt = Buffer.alloc(16)
  fmt.writeUInt16LE(1)
  fmt.writeUInt16LE(2, 2)
  fmt.writeUInt32LE(48000, 4)
  const blocks = [['JUNK', Buffer.alloc(65537)], ['fmt ', fmt], ['data', Buffer.alloc(19), 5000]]
  const bytes = wave(blocks)
  const expected = {
    audioFormat: 1, numChannels: 2, sampleRate: 48000, byteRate: 192000,
    blockAlign: 4, bitsPerSample: 16, dataSize: 20, frameLength: 5, duration: 20 / 192000,
  }
  assert.deepEqual(parseWavHeader(bytes), expected)
  assert.deepEqual(parseWavHeader(wave([['data', Buffer.alloc(20)], ['fmt ', fmt]])), expected)
  assert.deepEqual(parseWavHeader(wave([['fmt ', fmt], ['data', Buffer.alloc(0), 20]])), expected)
  assert.equal(parseWavHeader(bytes.subarray(0, bytes.length - 29)), null)
  assert.equal(parseWavHeader(wave([['JUNK', Buffer.alloc(16), 0xffffffff], ...blocks])), null)
  assert.equal(parseWavHeader(wave([['fmt ', Buffer.alloc(16)], ['data', Buffer.alloc(20)]])), null)
  assert.equal(parseWavHeader(bytes.buffer), null)
})

test('Foundation routes ARM64 audio selectors and stack block completions through the graph', t => {
  const { g, commands, alloc, send, value } = setup(t)
  const engine = send(alloc('AVAudioEngine'), 'init')
  const node = send(alloc('AVAudioPlayerNode'), 'init')
  const mixer = send(engine, 'mainMixerNode')
  const format = send(mixer, 'outputFormatForBus:', 0)
  const pcm = send(alloc('AVAudioPCMBuffer'), 'initWithPCMFormat:frameCapacity:', format, 64)
  const table = send(pcm, 'floatChannelData')
  assert.equal(send(pcm, 'floatChannelData'), table)
  assert.ok(g.ptr(table) && g.ptr(table + 8) >= g.ptr(table) + 64 * 4)
  send(engine, 'attachNode:', node)
  send(engine, 'connect:to:fromBus:toBus:format:', node, mixer, 7, 8, format)
  assert.deepEqual(value(engine).connections.at(-1), { from: node, to: mixer, format })
  const log = g.alloc(32)
  g.put(log, 0, 0, 0, 0)
  const descriptor = g.alloc(16)
  g.put(descriptor, 0, 48)
  const block = g.alloc(48)
  for (const id of [101, 102]) {
    g.put(block, g.symbol('__NSConcreteStackBlock'), 0, g.image.base + 0x200, descriptor, log, id)
    send(node, 'scheduleBuffer:atTime:options:completionHandler:', pcm, 0, 2, block)
  }
  // Stack storage has been reused by the time the engine cancels the queue.
  g.put(block + 40, 999)
  send(engine, 'reset')
  assert.equal(g.word(log), 0n)
  assert.equal(value(node).scheduled.length, 0)
  assert.equal(g.workQueue.length, 2)
  while (g.workQueue.length) g.workQueue.shift()()
  assert.deepEqual([g.word(log), g.word(log + 8), g.word(log + 16)], [2n, 101n, 102n])
  send(engine, 'detachNode:', node)
  assert.equal(send(node, 'engine'), 0)
  assert.equal(value(engine).connections.length, 1)
  assert.deepEqual(commands, [])
})

test('file aliases, transferred audio data and guest error out-parameters remain independent', t => {
  const { g, commands, alloc, send, value } = setup(t)
  const bytes = Uint8Array.of(4, 8, 15, 16, 23, 42)
  g.files.set('/note.aif', bytes)
  g.files.set('note.aif', Uint8Array.of(99))
  const url = g.object('NSURL', 'file:///note.aif/')
  const error = g.alloc(8)
  const player = send(alloc('AVAudioPlayer'), 'initWithContentsOfURL:fileTypeHint:error:', url, 0, error)
  bytes.fill(0)
  send(player, 'prepareToPlay')
  structuredClone(commands[0], { transfer: [commands[0].data.buffer] })
  send(player, 'play')
  assert.deepEqual([...commands[1].data], [4, 8, 15, 16, 23, 42])
  assert.equal(commands[1].cacheKey, 'file:///note.aif/')
  assert.equal(finishPlayback(g, commands[1].playerId, false), true)
  assert.equal(send(player, 'isPlaying'), 0)
  const bad = send(alloc('AVAudioFile'), 'initForReading:commonFormat:interleaved:error:',
    g.object('NSURL', 'file:///missing.aif'), 0, 0, error)
  assert.equal(bad, 0)
  assert.deepEqual(value(g.ptr(error)), {
    code: -43, domain: 'NSOSStatusErrorDomain', localizedDescription: 'Audio file not found',
  })
  const create = g.symbol('_AudioServicesCreateSystemSoundID')
  assert.equal(BigInt.asIntN(64, g.call(create, [url, 0])[0]), -50n)
  cleanupAudio(g)
  assert.equal(finishPlayback(g, commands[1].playerId), false)
})

test('haptic summaries preserve the first zero parameter and deep-copy events on every play', t => {
  const { g, commands, alloc, send } = setup(t)
  const engine = send(alloc('CHHapticEngine'), 'init')
  const caps = send(g.symbol('_OBJC_CLASS_$_CHHapticEngine'), 'capabilitiesForHardware')
  assert.equal(send(caps, 'supportsHaptics'), 0)
  assert.equal(send(caps, 'supportsAudio'), 1)
  const raw = [
    { parameterID: 'HAPTICINTENSITY', value: 0 },
    { parameterID: 'Intensity', value: 0.75 },
    { parameterID: 'Sharpness', value: 2 },
  ]
  const event = send(alloc('CHHapticEvent'), 'initWithEventType:parameters:relativeTime:', 0, g.object('NSArray', raw))
  const pattern = send(alloc('CHHapticPattern'), 'initWithEvents:parameters:error:',
    g.object('NSArray', [event]), 0, 0)
  const player = send(engine, 'createAdvancedPlayerWithPattern:error:', pattern, 0)
  raw[0].value = 0.5
  send(player, 'startAtTime:error:', 0)
  assert.equal(commands[0].intensity, 0)
  assert.equal(commands[0].sharpness, 1)
  commands[0].events[0].parameters[0].value = 1
  send(player, 'startAtTime:error:', 0)
  assert.equal(commands[1].events[0].parameters[0].value, 0)
  send(player, 'cancelAndReturnError:', 0)
  assert.deepEqual(commands[2], { type: 'hapticStop', playerId: commands[0].playerId, atTime: 0 })
})

test('nested audio callbacks and exceptions restore the outer guest and its reference frame', () => {
  const events = []
  const play = '_AudioServicesPlaySystemSound'
  const inner = { x: () => 4095, options: { audio() { throw new Error('nested callback') } } }
  const outer = {
    x: () => 1105,
    info(kind, fields) { events.push([kind, fields]) },
    options: { audio(cmd) {
      assert.equal(cmd.kind, 'keyboardDelete')
      assert.throws(() => audioImport(inner, play), /nested callback/)
    } },
  }
  assert.equal(audioImport(outer, play), true)
  assert.deepEqual(events, [['audio.systemSound.play', { soundId: 1105, kind: 'keyboardDelete', alert: false }]])
  assert.notEqual(outer._audio, inner._audio)
  assert.equal(audioMessage(outer, 1, 'AVAudioPlayer', 'x'.repeat(100000)), false)
  cleanupAudio(inner)
  assert.ok(outer._audio)
  cleanupAudio(outer)
})
