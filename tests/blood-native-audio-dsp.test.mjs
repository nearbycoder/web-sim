import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeAudioDsp from '../runtime/wasm/audio-dsp.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const moduleFile = resolve(root, 'runtime/wasm/audio-dsp.mjs')
const abi = JSON.parse(readFileSync(resolve(root, 'blood/audio-dsp/abi.json'), 'utf8'))
const api = makeAudioDsp({})

const WORKSPACE = 16777216
const PCM = 0
const PCM_OUT = 65536
const WAV = 1048576
const INFO = 2097152
const OUT = 3145728
const INFO2 = OUT + 1572864
const OUT2 = INFO2 + 4096

const f32Bytes = values => new Uint8Array(Float32Array.from(values).buffer)

function writeF32(off, values) {
  api.bytes.set(f32Bytes(values), off)
}

function readF32(off, count) {
  const ws = api.bytes
  return Array.from(new Float32Array(ws.buffer, ws.byteOffset + off, count))
}

function f32View(off, count) {
  const ws = api.bytes
  return new Float32Array(ws.buffer, ws.byteOffset + off, count)
}

function writeU64(off, values) {
  const ws = api.bytes
  const view = new DataView(ws.buffer, ws.byteOffset + off, values.length * 8)
  values.forEach((value, i) => {
    view.setBigUint64(i * 8, BigInt(value), true)
  })
}

function readU64(off, count) {
  const ws = api.bytes
  const view = new DataView(ws.buffer, ws.byteOffset + off, count * 8)
  const out = []
  for (let i = 0; i < count; i++) out.push(view.getBigUint64(i * 8, true))
  return out
}

function readF64Slot(off) {
  const ws = api.bytes
  return new DataView(ws.buffer, ws.byteOffset + off, 8).getFloat64(0, true)
}

function readBytes(off, length) {
  return Buffer.from(api.bytes.subarray(off, off + length))
}

function writeBytes(off, data) {
  api.bytes.set(data, off)
}

function approx(actual, expected, eps = 1e-5, label = '') {
  assert.ok(
    Number.isFinite(actual) && Math.abs(actual - expected) <= eps,
    `${label ? label + ': ' : ''}expected ${expected} +/- ${eps}, got ${actual}`,
  )
}

function makeSine(frames, sampleRate, freq, amplitude = 1) {
  const data = new Float32Array(frames)
  for (let i = 0; i < frames; i++) {
    data[i] = Math.sin((2 * Math.PI * freq * i) / sampleRate) * amplitude
  }
  return data
}

function countUpwardZeroCrossings(samples) {
  let count = 0
  for (let i = 1; i < samples.length; i++) {
    if (samples[i - 1] < 0 && samples[i] >= 0) count++
  }
  return count
}

function rms(samples) {
  let sum = 0
  for (const s of samples) sum += s * s
  return Math.sqrt(sum / Math.max(1, samples.length))
}

test('audio-dsp is a zero-import, zero-unsafe pure Blood Wasm package', () => {
  const source = readFileSync(resolve(root, 'blood/audio-dsp/src/lib.blood'), 'utf8')
  assert.equal(abi.name, 'audio-dsp')
  assert.equal(abi.imports.length, 0)
  assert.deepEqual(abi.ws, { kind: 'bytes', count: WORKSPACE })
  assert.ok(!/std\.Unsafe|\bextern\b|\blet\s+mut\b|\bstatic\b/.test(source),
    'Blood source must stay zero-unsafe, zero-import, without let mut or static globals')
  const generated = readFileSync(moduleFile, 'utf8')
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"ws":\{"kind":"bytes","count":16777216\}/)
  assert.equal(api.blood, true)
  assert.equal(api.workspace_size(), WORKSPACE)
  assert.equal(api.bytes.length, WORKSPACE)
  assert.equal(api.wav_info_size(), 96)
  assert.equal(api.meter_slots(), 8)
  assert.equal(api.meter_output_size(), 128)
  assert.ok(abi.exports.length >= 20)
  for (const exp of abi.exports) {
    assert.equal(typeof api[exp.name], 'function', `missing export ${exp.name}`)
  }
})

test('WAV 16-bit and IEEE float32 encode/decode roundtrip with metadata', () => {
  const input = [0, 0.5, -0.5, 1, -1]
  writeF32(PCM, input)
  const bytes = api.wav_encode(PCM, input.length, 1, 48000, 16, 1, WAV, 4096)
  assert.equal(bytes, 44 + input.length * 2)
  const head = readBytes(WAV, 44)
  assert.equal(head.toString('ascii', 0, 4), 'RIFF')
  assert.equal(head.readUInt32LE(4), bytes - 8)
  assert.equal(head.toString('ascii', 8, 12), 'WAVE')
  assert.equal(head.toString('ascii', 12, 16), 'fmt ')
  assert.equal(head.readUInt32LE(16), 16)
  assert.equal(head.readUInt16LE(20), 1)
  assert.equal(head.readUInt16LE(22), 1)
  assert.equal(head.readUInt32LE(24), 48000)
  assert.equal(head.readUInt32LE(28), 96000)
  assert.equal(head.readUInt16LE(32), 2)
  assert.equal(head.readUInt16LE(34), 16)
  assert.equal(head.toString('ascii', 36, 40), 'data')
  assert.equal(head.readUInt32LE(40), input.length * 2)

  assert.equal(api.wav_parse(WAV, bytes, INFO), 1)
  const info = readU64(INFO, 12)
  assert.deepEqual(info.slice(0, 8).map(Number), [
    1, 1, 48000, 16, 2, WAV + 44, input.length * 2, input.length,
  ])
  approx(readF64Slot(INFO + 64), input.length / 48000, 1e-12, 'duration slot')
  assert.equal(Number(info[9]), 96000)
  assert.equal(Number(info[10]), 44)
  assert.equal(Number(info[11]), 1)
  approx(api.wav_duration(WAV, bytes), input.length / 48000, 1e-12, 'wav_duration')

  const decodedCount = api.wav_decode(WAV, bytes, PCM_OUT, input.length)
  assert.equal(decodedCount, input.length)
  const expected16 = [0, 0.5, -0.5, 32767 / 32768, -1]
  readF32(PCM_OUT, input.length).forEach((sample, i) => {
    approx(sample, expected16[i], 1e-6, `pcm16 sample ${i}`)
  })

  // Partial decode honors max_frames.
  assert.equal(api.wav_decode(WAV, bytes, PCM_OUT, 2), 2)
  readF32(PCM_OUT, 2).forEach((sample, i) => {
    approx(sample, expected16[i], 1e-6, `partial sample ${i}`)
  })

  // Float32 stereo roundtrip is bit-exact for normal float32 samples.
  const stereoFrames = 128
  const stereo = new Float32Array(stereoFrames * 2)
  for (let i = 0; i < stereo.length; i++) {
    stereo[i] = Math.sin(i * 0.13) * 0.9
  }
  writeF32(PCM, stereo)
  const floatBytes = api.wav_encode(PCM, stereoFrames, 2, 44100, 32, 3, WAV, 8192)
  assert.equal(floatBytes, 44 + stereoFrames * 2 * 4)
  const floatHead = readBytes(WAV, 44)
  assert.equal(floatHead.readUInt16LE(20), 3)
  assert.equal(floatHead.readUInt16LE(22), 2)
  assert.equal(floatHead.readUInt16LE(34), 32)
  assert.equal(floatHead.readUInt32LE(40), stereoFrames * 2 * 4)
  assert.equal(api.wav_parse(WAV, floatBytes, INFO), 1)
  const floatInfo = readU64(INFO, 12)
  assert.deepEqual(floatInfo.slice(0, 8).map(Number), [
    3, 2, 44100, 32, 8, WAV + 44, stereoFrames * 8, stereoFrames,
  ])
  approx(readF64Slot(INFO + 64), stereoFrames / 44100, 1e-12, 'float duration')
  assert.equal(api.wav_decode(WAV, floatBytes, PCM_OUT, stereoFrames), stereoFrames)
  const decodedFloat = f32View(PCM_OUT, stereo.length)
  assert.deepEqual(Array.from(decodedFloat), Array.from(stereo))
})

test('WAV PCM 8/24/32-bit and odd-chunk padding roundtrip', () => {
  // 8-bit mono with odd data size exercises the RIFF pad byte.
  const mono8 = [0, 0.25, -0.5, 1, -1]
  writeF32(PCM, mono8)
  const bytes8 = api.wav_encode(PCM, mono8.length, 1, 8000, 8, 1, WAV, 4096)
  assert.equal(bytes8, 44 + mono8.length + 1)
  const head8 = readBytes(WAV, bytes8)
  assert.equal(head8.readUInt32LE(4), bytes8 - 8)
  assert.equal(head8.readUInt32LE(40), mono8.length)
  assert.equal(head8[bytes8 - 1], 0, 'pad byte must be zero')
  assert.equal(api.wav_parse(WAV, bytes8, INFO), 1)
  const info8 = readU64(INFO, 12)
  assert.deepEqual(info8.slice(0, 8).map(Number), [
    1, 1, 8000, 8, 1, WAV + 44, mono8.length, mono8.length,
  ])
  assert.equal(api.wav_decode(WAV, bytes8, PCM_OUT, mono8.length), mono8.length)
  const expect8 = [0, 0.25, -0.5, 127 / 128, -1]
  readF32(PCM_OUT, mono8.length).forEach((sample, i) => {
    approx(sample, expect8[i], 1e-6, `pcm8 sample ${i}`)
  })

  // 24-bit stereo.
  const stereo24 = [0.123456, -0.654321, 0.999999, -1, 0.000001, 0.5]
  writeF32(PCM, stereo24)
  const frames24 = 3
  const bytes24 = api.wav_encode(PCM, frames24, 2, 96000, 24, 1, WAV, 4096)
  assert.equal(bytes24, 44 + frames24 * 2 * 3)
  assert.equal(api.wav_parse(WAV, bytes24, INFO), 1)
  const info24 = readU64(INFO, 12)
  assert.equal(Number(info24[3]), 24)
  assert.equal(Number(info24[4]), 6)
  assert.equal(Number(info24[7]), frames24)
  assert.equal(api.wav_decode(WAV, bytes24, PCM_OUT, frames24), frames24)
  readF32(PCM_OUT, stereo24.length).forEach((sample, i) => {
    approx(sample, stereo24[i], 1 / 8388608 + 1e-6, `pcm24 sample ${i}`)
  })

  // 32-bit Pcm stereo.
  const stereo32 = [0.123456789, -0.654321098, 0.999999999, -1, 0.000000001, 0.25]
  writeF32(PCM, stereo32)
  const bytes32 = api.wav_encode(PCM, 3, 2, 48000, 32, 1, WAV, 4096)
  assert.equal(bytes32, 44 + 3 * 2 * 4)
  assert.equal(api.wav_parse(WAV, bytes32, INFO), 1)
  assert.equal(Number(readU64(INFO, 12)[3]), 32)
  assert.equal(api.wav_decode(WAV, bytes32, PCM_OUT, 3), 3)
  readF32(PCM_OUT, stereo32.length).forEach((sample, i) => {
    approx(sample, stereo32[i], 1 / 2147483648 + 1e-7, `pcm32 sample ${i}`)
  })

  // Float32 encoding rejects float64 and invalid format/bit combinations.
  assert.equal(api.wav_encode(PCM, 1, 1, 48000, 64, 3, WAV, 4096), 0)
  assert.equal(api.wav_encode(PCM, 1, 1, 48000, 12, 1, WAV, 4096), 0)
  assert.equal(api.wav_encode(PCM, 1, 1, 48000, 16, 2, WAV, 4096), 0)
  assert.equal(api.wav_encode(PCM, 1, 0, 48000, 16, 1, WAV, 4096), 0)
  assert.equal(api.wav_encode(PCM, 1, 1, 0, 16, 1, WAV, 4096), 0)
  assert.equal(api.wav_encode(PCM, 1, 1, 48000, 16, 1, WAV, 45, 4096), 0)
})

test('WAV parser scans extra RIFF chunks, handles data-before-fmt and rejects malformed input', () => {
  // Build a 16-bit mono WAV with a padded JUNK chunk before fmt and a LIST chunk after fmt.
  const samples = [0, 0.25, -0.25]
  const pcmBytes = Buffer.alloc(samples.length * 2)
  samples.forEach((sample, i) => {
    pcmBytes.writeInt16LE(Math.round(sample * 32767), i * 2)
  })
  const junk = Buffer.from([1, 2, 3])
  const list = Buffer.from('INFOhello')
  const fmt = Buffer.alloc(24)
  fmt.write('fmt ', 0, 'ascii')
  fmt.writeUInt32LE(16, 4)
  fmt.writeUInt16LE(1, 8)
  fmt.writeUInt16LE(1, 10)
  fmt.writeUInt32LE(22050, 12)
  fmt.writeUInt32LE(44100, 16)
  fmt.writeUInt16LE(2, 20)
  fmt.writeUInt16LE(16, 22)
  const junkChunk = Buffer.concat([Buffer.from('JUNK'), Buffer.alloc(4), junk, Buffer.alloc(1)])
  junkChunk.writeUInt32LE(junk.length, 4)
  const listChunk = Buffer.concat([Buffer.from('LIST'), Buffer.alloc(4), list, Buffer.alloc(1)])
  listChunk.writeUInt32LE(list.length, 4)
  const dataChunk = Buffer.concat([Buffer.from('data'), Buffer.alloc(4), pcmBytes])
  dataChunk.writeUInt32LE(pcmBytes.length, 4)
  const body = Buffer.concat([Buffer.from('WAVE', 'ascii'), junkChunk, fmt, listChunk, dataChunk])
  const riff = Buffer.concat([Buffer.from('RIFF', 'ascii'), Buffer.alloc(4), body])
  riff.writeUInt32LE(body.length, 4)
  writeBytes(WAV, riff)
  assert.equal(api.wav_parse(WAV, riff.length, INFO), 1)
  const info = readU64(INFO, 12)
  assert.equal(Number(info[1]), 1)
  assert.equal(Number(info[2]), 22050)
  assert.equal(Number(info[3]), 16)
  assert.equal(Number(info[4]), 2)
  assert.equal(Number(info[6]), pcmBytes.length)
  assert.equal(Number(info[7]), samples.length)
  assert.equal(Number(info[10]), riff.length - pcmBytes.length)
  assert.equal(Number(info[5]), WAV + Number(info[10]))
  assert.equal(api.wav_decode(WAV, riff.length, PCM_OUT, samples.length), samples.length)
  readF32(PCM_OUT, samples.length).forEach((sample, i) => {
    approx(sample, samples[i], 1e-4, `chunked wav sample ${i}`)
  })

  // Data chunk before fmt is still found by scanning the whole RIFF body.
  const dataFirstBody = Buffer.concat([Buffer.from('WAVE', 'ascii'), dataChunk, fmt])
  const dataFirst = Buffer.concat([Buffer.from('RIFF', 'ascii'), Buffer.alloc(4), dataFirstBody])
  dataFirst.writeUInt32LE(dataFirstBody.length, 4)
  writeBytes(WAV, dataFirst)
  assert.equal(api.wav_parse(WAV, dataFirst.length, INFO2), 1)
  assert.equal(Number(readU64(INFO2, 12)[7]), samples.length)

  // Truncated, bad magic, missing fmt, missing data, and zero channels fail cleanly.
  writeBytes(WAV, riff.subarray(0, riff.length - 1))
  assert.equal(api.wav_parse(WAV, 42, INFO), 0)
  assert.equal(api.wav_duration(WAV, 42), 0)
  assert.equal(api.wav_decode(WAV, 42, PCM_OUT, 10), 0)
  const badMagic = Buffer.from(riff)
  badMagic.write('RIFX', 0, 'ascii')
  writeBytes(WAV, badMagic)
  assert.equal(api.wav_parse(WAV, badMagic.length, INFO), 0)
  writeBytes(WAV, Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE'), dataChunk]))
  api.bytes.set(riff.subarray(4, 8), WAV + 4)
  assert.equal(api.wav_parse(WAV, 12 + dataChunk.length, INFO), 0)
  const noData = Buffer.from(riff.subarray(0, 8 + 4 + junkChunk.length + fmt.length))
  noData.writeUInt32LE(noData.length - 8, 4)
  writeBytes(WAV, noData)
  assert.equal(api.wav_parse(WAV, noData.length, INFO), 0)
  const zeroChannels = Buffer.from(fmt)
  zeroChannels.writeUInt16LE(0, 10)
  const zeroBody = Buffer.concat([Buffer.from('WAVE', 'ascii'), zeroChannels, dataChunk])
  const zeroWav = Buffer.concat([Buffer.from('RIFF', 'ascii'), Buffer.alloc(4), zeroBody])
  zeroWav.writeUInt32LE(zeroBody.length, 4)
  writeBytes(WAV, zeroWav)
  assert.equal(api.wav_parse(WAV, zeroWav.length, INFO), 0)

  // Encoder rejects overlapping source and destination workspace ranges.
  writeF32(PCM, [0.1, 0.2, 0.3, 0.4])
  assert.equal(api.wav_encode(PCM, 4, 1, 44100, 16, 1, PCM + 4, 4096), 0)
})

test('constant-power stereo panner, soft clipping and gain mixer', () => {
  assert.equal(api.pan_gain_l(-1), 1)
  assert.equal(api.pan_gain_r(-1), 0)
  assert.equal(api.pan_gain_l(1), 0)
  assert.equal(api.pan_gain_r(1), 1)
  approx(api.pan_gain_l(0), Math.SQRT1_2, 1e-12, 'center left')
  approx(api.pan_gain_r(0), Math.SQRT1_2, 1e-12, 'center right')
  approx(api.pan_gain_l(-5), 1, 1e-12, 'pan clamped left')
  approx(api.pan_gain_r(5), 1, 1e-12, 'pan clamped right')
  for (const pan of [-0.9, -0.5, -0.1, 0, 0.2, 0.7, 1]) {
    const l = api.pan_gain_l(pan)
    const r = api.pan_gain_r(pan)
    approx(l * l + r * r, 1, 1e-12, `constant power pan ${pan}`)
  }
  assert.ok(api.pan_gain_l(-0.4) > api.pan_gain_l(0.4))
  assert.ok(api.pan_gain_r(-0.4) < api.pan_gain_r(0.4))

  approx(api.soft_clip(1), Math.SQRT1_2, 1e-12, 'soft clip 1')
  approx(api.soft_clip(-1), -Math.SQRT1_2, 1e-12, 'soft clip -1')
  approx(api.soft_clip(0.1), 0.1 / Math.sqrt(1.01), 1e-12, 'soft clip small')
  assert.ok(api.soft_clip(100) < 1 && api.soft_clip(100) > 0.999)
  assert.ok(api.soft_clip(-100) > -1 && api.soft_clip(-100) < -0.999)
  assert.equal(api.soft_clip(Number.NaN), 0)

  // pan_mono: left, center, right and gain.
  const mono = [0.25, -0.5, 1, -1]
  writeF32(PCM, mono)
  assert.equal(api.pan_mono(PCM, OUT, 4, 1, -1, false), 4)
  let stereo = readF32(OUT, 8)
  mono.forEach((s, i) => {
    approx(stereo[i * 2], s, 1e-7, `pan left L ${i}`)
    approx(stereo[i * 2 + 1], 0, 1e-7, `pan left R ${i}`)
  })
  assert.equal(api.pan_mono(PCM, OUT, 4, 1, 1, false), 4)
  stereo = readF32(OUT, 8)
  mono.forEach((s, i) => {
    approx(stereo[i * 2], 0, 1e-7, `pan right L ${i}`)
    approx(stereo[i * 2 + 1], s, 1e-7, `pan right R ${i}`)
  })
  assert.equal(api.pan_mono(PCM, OUT, 4, 1, 0, false), 4)
  stereo = readF32(OUT, 8)
  mono.forEach((s, i) => {
    approx(stereo[i * 2], s * Math.SQRT1_2, 1e-7, `pan center L ${i}`)
    approx(stereo[i * 2 + 1], s * Math.SQRT1_2, 1e-7, `pan center R ${i}`)
  })
  assert.equal(api.pan_mono(PCM, OUT, 4, 0.5, 0, false), 4)
  stereo = readF32(OUT, 8)
  approx(stereo[0], 0.25 * 0.5 * Math.SQRT1_2, 1e-7, 'pan gain')

  // Hard vs soft clipping in pan_mono.
  writeF32(PCM, [2, -2, 0.5, 0])
  assert.equal(api.pan_mono(PCM, OUT, 4, 1, -1, false), 4)
  stereo = readF32(OUT, 8)
  assert.equal(stereo[0], 1)
  assert.equal(stereo[2], -1)
  approx(stereo[4], 0.5, 1e-7, 'unclipped')
  assert.equal(api.pan_mono(PCM, OUT, 4, 1, -1, true), 4)
  stereo = readF32(OUT, 8)
  approx(stereo[0], 2 / Math.sqrt(5), 1e-7, 'soft clipped 2')
  approx(stereo[2], -2 / Math.sqrt(5), 1e-7, 'soft clipped -2')
  approx(stereo[4], 0.5 / Math.sqrt(1.25), 1e-7, 'soft clipped 0.5')

  // mixer_clear / mixer_add mono accumulation across pans.
  writeF32(PCM, [0.5, 0.5])
  assert.equal(api.mixer_clear(OUT, 2), 2)
  assert.deepEqual(readF32(OUT, 4), [0, 0, 0, 0])
  assert.equal(api.mixer_add(OUT, PCM, 2, 1, 0.5, -1, false), 2)
  assert.deepEqual(readF32(OUT, 4), [0.25, 0, 0.25, 0])
  assert.equal(api.mixer_add(OUT, PCM, 2, 1, 0.5, 1, false), 2)
  assert.deepEqual(readF32(OUT, 4), [0.25, 0.25, 0.25, 0.25])

  // Stereo source uses equal-power balance with unity center.
  writeF32(PCM, [0.8, -0.4, 0.2, 0.6])
  assert.equal(api.mixer_clear(OUT, 2), 2)
  assert.equal(api.mixer_add(OUT, PCM, 2, 2, 1, -0.5, false), 2)
  stereo = readF32(OUT, 4)
  approx(stereo[0], 0.8, 1e-6, 'stereo balance L0')
  approx(stereo[1], -0.4 * Math.cos(Math.PI / 4), 1e-6, 'stereo balance R0')
  approx(stereo[2], 0.2, 1e-6, 'stereo balance L1')
  approx(stereo[3], 0.6 * Math.cos(Math.PI / 4), 1e-6, 'stereo balance R1')
  // Stereo balance at center leaves both channels unchanged.
  assert.equal(api.mixer_clear(OUT, 2), 2)
  assert.equal(api.mixer_add(OUT, PCM, 2, 2, 1, 0, false), 2)
  stereo = readF32(OUT, 4)
  ;[0.8, -0.4, 0.2, 0.6].forEach((expected, i) => {
    approx(stereo[i], expected, 1e-6, `stereo center balance ${i}`)
  })

  // Multi-channel downmix maps channels 0/1 to L/R and folds the rest to both.
  writeF32(PCM, [0.5, -0.25, 0.1, 0.1])
  const expectedL = 0.5 + 0.2 * Math.SQRT1_2
  const expectedR = -0.25 + 0.2 * Math.SQRT1_2
  assert.equal(api.mixer_clear(OUT, 1), 1)
  assert.equal(api.mixer_add(OUT, PCM, 1, 4, 1, 0, false), 1)
  stereo = readF32(OUT, 2)
  approx(stereo[0], expectedL, 1e-6, 'multichannel L')
  approx(stereo[1], expectedR, 1e-6, 'multichannel R')

  // Hard vs soft clip on mixer accumulation.
  writeF32(PCM, [1])
  assert.equal(api.mixer_clear(OUT, 1), 1)
  assert.equal(api.mixer_add(OUT, PCM, 1, 1, 2, -1, false), 1)
  stereo = readF32(OUT, 2)
  assert.equal(stereo[0], 1)
  assert.equal(stereo[1], 0)
  assert.equal(api.mixer_clear(OUT, 1), 1)
  assert.equal(api.mixer_add(OUT, PCM, 1, 1, 2, -1, true), 1)
  stereo = readF32(OUT, 2)
  approx(stereo[0], 2 / Math.sqrt(5), 1e-6, 'mixer soft clip')

  // mixer_gain in place with hard and soft clipping.
  writeF32(OUT, [0.25, -0.75])
  assert.equal(api.mixer_gain(OUT, 1, 2, false), 1)
  assert.deepEqual(readF32(OUT, 2), [0.5, -1])
  writeF32(OUT, [0.25, -0.75])
  assert.equal(api.mixer_gain(OUT, 1, 2, true), 1)
  stereo = readF32(OUT, 2)
  approx(stereo[0], 0.5 / Math.sqrt(1.25), 1e-6, 'gain soft clip L')
  approx(stereo[1], -1.5 / Math.sqrt(3.25), 1e-6, 'gain soft clip R')

  // Invalid and overlapping mixer operations fail cleanly.
  assert.equal(api.mixer_add(OUT, PCM, 1, 0, 0, 0, false), 0)
  assert.equal(api.mixer_add(OUT, PCM, 1, 9, 0, 0, false), 0)
  assert.equal(api.mixer_add(OUT, OUT + 4, 1, 1, 0, 0, false), 0)
  assert.equal(api.pan_mono(PCM, PCM + 4, 4, 1, 0, false), 0)
  assert.equal(api.mixer_clear(WORKSPACE - 4, 2), 0)
})

test('linear resampler preserves length ratios, interpolation and pitch', () => {
  assert.equal(api.resample_length(0, 48000, 44100), 0)
  assert.equal(api.resample_length(100, 0, 44100), 0)
  assert.equal(api.resample_length(100, 44100, 0), 0)
  assert.equal(api.resample_length(48000, 48000, 48000), 48000)
  assert.equal(api.resample_length(48000, 48000, 24000), 24000)
  assert.equal(api.resample_length(44100, 44100, 48000), 48000)
  assert.equal(api.resample_length(1000, 8000, 44100), 5513)

  // Exact linear interpolation: 2x upsample of [0,1,2,3].
  writeF32(PCM, [0, 1, 2, 3])
  assert.equal(api.resample_linear(PCM, 4, 1, 2, 4, OUT, 16), 8)
  let out = readF32(OUT, 8)
  ;[0, 0.5, 1, 1.5, 2, 2.5, 3, 3].forEach((expected, i) => {
    approx(out[i], expected, 1e-6, `upsample ${i}`)
  })

  // Stereo channels interpolate independently.
  writeF32(PCM, [0, 10, 2, 12])
  assert.equal(api.resample_linear(PCM, 2, 2, 1, 2, OUT, 16), 4)
  out = readF32(OUT, 8)
  ;[0, 10, 1, 11, 2, 12, 2, 12].forEach((expected, i) => {
    approx(out[i], expected, 1e-6, `stereo resample ${i}`)
  })

  // Identity rate copies exact samples up to dst_cap.
  const identity = Array.from({ length: 128 }, (_, i) => Math.sin(i * 0.31) * 0.7)
  writeF32(PCM, identity)
  assert.equal(api.resample_linear(PCM, 128, 1, 48000, 48000, OUT, 128), 128)
  assert.deepEqual(readF32(OUT, 128), identity.map(Math.fround))
  assert.equal(api.resample_linear(PCM, 128, 1, 48000, 48000, OUT, 64), 64)
  assert.deepEqual(readF32(OUT, 64), identity.slice(0, 64).map(Math.fround))
  assert.equal(api.resample_linear(PCM, 128, 1, 48000, 48000, OUT, 0), 0)

  // 440 Hz full-scale sine at 48 kHz, downsampled to 24 kHz, keeps 440 Hz pitch.
  const source = makeSine(48000, 48000, 440, 0.8)
  writeF32(PCM, source)
  const downFrames = api.resample_linear(PCM, 48000, 1, 48000, 24000, OUT, 24000)
  assert.equal(downFrames, 24000)
  const down = readF32(OUT, downFrames)
  const downCrossings = countUpwardZeroCrossings(down)
  assert.ok(downCrossings >= 438 && downCrossings <= 442, `downsampled crossings ${downCrossings}`)
  approx(rms(down), 0.8 / Math.SQRT2, 0.004, 'downsampled rms')
  assert.ok(Math.max(...down.map(Math.abs)) <= 0.81)

  // Resample 24 kHz back to 48 kHz and confirm the pitch is still 440 Hz.
  writeF32(PCM, down)
  const upFrames = api.resample_linear(PCM, 24000, 1, 24000, 48000, OUT2, 48000)
  assert.equal(upFrames, 48000)
  const up = readF32(OUT2, upFrames)
  const upCrossings = countUpwardZeroCrossings(up)
  assert.ok(upCrossings >= 438 && upCrossings <= 442, `upsampled crossings ${upCrossings}`)
  approx(rms(up), 0.8 / Math.SQRT2, 0.004, 'upsampled rms')

  // Output cap limits frames; overlap and invalid arguments return 0.
  writeF32(PCM, source)
  assert.equal(api.resample_linear(PCM, 48000, 1, 48000, 24000, OUT, 1000), 1000)
  assert.equal(api.resample_linear(PCM, 48000, 1, 48000, 0, OUT, 24000), 0)
  assert.equal(api.resample_linear(PCM, 48000, 1, 48000, 24000, PCM + 4, 24000), 0)
  assert.equal(api.resample_linear(PCM, 48000, 0, 48000, 24000, OUT, 24000), 0)
  assert.equal(api.resample_linear(PCM, 48000, 9, 48000, 24000, OUT, 24000), 0)
})

test('peak and RMS dBFS metering match AVAudioPlayer power semantics', () => {
  assert.equal(api.to_db(0), -160)
  assert.equal(api.to_db(1e-9), -160)
  assert.equal(api.to_db(Number.NaN), -160)
  assert.equal(api.to_db(2), 0)
  assert.equal(api.to_db(1), 0)
  approx(api.to_db(Math.SQRT1_2), -3.010299956639812, 1e-9, 'to_db half power')
  approx(api.to_db(0.5), -6.020599913279624, 1e-9, 'to_db 0.5')
  approx(api.to_db(0.1), -20, 1e-9, 'to_db 0.1')

  // Full-scale 1 kHz stereo buffer: left sine, right silence.
  const frames = 4800
  const stereo = new Float32Array(frames * 2)
  for (let f = 0; f < frames; f++) {
    stereo[f * 2] = Math.sin((2 * Math.PI * 1000 * f) / 48000)
  }
  writeF32(PCM, stereo)
  assert.equal(api.meter_channel(PCM, frames, 2, 0, 0, frames, 1, OUT), 1)
  approx(readF64Slot(OUT), -3.0102999566, 2e-4, 'full-scale sine rms')
  approx(readF64Slot(OUT + 8), 0, 1e-4, 'full-scale sine peak')
  assert.equal(api.meter_channel(PCM, frames, 2, 1, 0, frames, 1, OUT), 1)
  assert.equal(readF64Slot(OUT), -160)
  assert.equal(readF64Slot(OUT + 8), -160)

  // Volume is clamped to [0, 1] and scales both RMS and peak.
  assert.equal(api.meter_channel(PCM, frames, 2, 0, 0, frames, 0.5, OUT), 1)
  approx(readF64Slot(OUT), -9.0308998699, 2e-4, 'half volume rms')
  approx(readF64Slot(OUT + 8), -6.0205999133, 1e-4, 'half volume peak')
  assert.equal(api.meter_channel(PCM, frames, 2, 0, 0, frames, 2, OUT), 1)
  approx(readF64Slot(OUT), -3.0102999566, 2e-4, 'over-unity volume clamps')
  approx(readF64Slot(OUT + 8), 0, 1e-4, 'over-unity volume peak clamps')
  assert.equal(api.meter_channel(PCM, frames, 2, 0, 0, frames, 0, OUT), 1)
  assert.equal(readF64Slot(OUT), -160)
  assert.equal(readF64Slot(OUT + 8), -160)

  // Constant buffer windowing: silence window vs active window via meter_levels.
  const windowed = new Float32Array(1024 * 2)
  for (let f = 512; f < 1024; f++) {
    windowed[f * 2] = 0.5
    windowed[f * 2 + 1] = 0.25
  }
  writeF32(PCM, windowed)
  assert.equal(api.meter_levels(PCM, 1024, 2, 48000, 0, 1, 4, OUT), 4)
  for (let ch = 0; ch < 4; ch++) {
    assert.equal(readF64Slot(OUT + ch * 8), -160, `silence window avg ch${ch}`)
    assert.equal(readF64Slot(OUT + 64 + ch * 8), -160, `silence window peak ch${ch}`)
  }
  for (let ch = 4; ch < 8; ch++) {
    assert.equal(readF64Slot(OUT + ch * 8), -160, `unused slot avg ch${ch}`)
    assert.equal(readF64Slot(OUT + 64 + ch * 8), -160, `unused slot peak ch${ch}`)
  }

  assert.equal(api.meter_levels(PCM, 1024, 2, 48000, 512 / 48000, 1, 4, OUT), 4)
  approx(readF64Slot(OUT), -6.0205999133, 1e-4, 'window left avg')
  approx(readF64Slot(OUT + 64), -6.0205999133, 1e-4, 'window left peak')
  approx(readF64Slot(OUT + 8), -12.0411998266, 1e-4, 'window right avg')
  approx(readF64Slot(OUT + 72), -12.0411998266, 1e-4, 'window right peak')
  // Out channels beyond buffer channels fall back to source channel 0.
  approx(readF64Slot(OUT + 16), -6.0205999133, 1e-4, 'duplicate ch2 avg')
  approx(readF64Slot(OUT + 24), -6.0205999133, 1e-4, 'duplicate ch3 avg')
  approx(readF64Slot(OUT + 80), -6.0205999133, 1e-4, 'duplicate ch2 peak')
  approx(readF64Slot(OUT + 88), -6.0205999133, 1e-4, 'duplicate ch3 peak')

  // Default out_channels (0 -> 2) and clamping above 8.
  assert.equal(api.meter_levels(PCM, 1024, 2, 48000, 512 / 48000, 0.5, 0, OUT), 2)
  approx(readF64Slot(OUT), -12.0411998266, 1e-4, 'default channels ch0 avg')
  approx(readF64Slot(OUT + 8), -18.0617997399, 1e-4, 'default channels ch1 avg')
  assert.equal(readF64Slot(OUT + 16), -160)
  assert.equal(api.meter_levels(PCM, 1024, 2, 48000, 512 / 48000, 1, 99, OUT), 8)

  // Zero-length buffer reports -160 dB, partial windows and invalid arguments.
  assert.equal(api.meter_levels(PCM, 0, 2, 48000, 0, 1, 2, OUT), 2)
  assert.equal(readF64Slot(OUT), -160)
  assert.equal(readF64Slot(OUT + 64), -160)
  assert.equal(api.meter_channel(PCM, 1024, 2, 0, 512, 100, 1, OUT), 1)
  approx(readF64Slot(OUT), -6.0205999133, 1e-4, 'meter_channel const rms')
  approx(readF64Slot(OUT + 8), -6.0205999133, 1e-4, 'meter_channel const peak')
  assert.equal(api.meter_channel(PCM, 1024, 2, 0, 2000, 50, 1, OUT), 1)
  assert.equal(readF64Slot(OUT), -160)
  assert.equal(readF64Slot(OUT + 8), -160)
  assert.equal(api.meter_channel(PCM, 1024, 2, 0, 0, 0, 1, OUT), 1)
  assert.equal(readF64Slot(OUT), -160)
  assert.equal(api.meter_channel(PCM, 1024, 2, 2, 0, 100, 1, OUT), 0)
  assert.equal(api.meter_channel(PCM, 1024, 0, 0, 0, 100, 1, OUT), 0)
  assert.equal(api.meter_levels(PCM, 1024, 0, 48000, 0, 1, 2, OUT), 0)
  assert.equal(api.meter_levels(PCM, 1024, 2, 0, 0, 1, 2, OUT), 0)
  assert.equal(api.meter_channel(PCM, 1024, 2, 0, 0, 100, 1, WORKSPACE - 8), 0)
})

test('ADSR tone synthesis generates sine, square, triangle and deterministic noise', () => {
  // Envelope check with a square wave panned hard left (|wave| == 1).
  const frames = api.synth_tone(OUT, 2000, 10000, 100, 1, 1, 10, 20, 0.5, 20, 100, -1, 123)
  assert.equal(frames, 1000)
  const tv = f32View(OUT, frames * 2)
  assert.equal(tv[0], 0)
  approx(tv[1], 0, 1e-7, 'right channel silent for hard-left pan')
  const leftAt = f => Math.abs(tv[f * 2])
  approx(leftAt(50), 0.5, 0.005, 'attack midpoint')
  approx(leftAt(100), 1, 0.01, 'attack end')
  approx(leftAt(200), 0.75, 0.01, 'decay midpoint')
  approx(leftAt(300), 0.5, 0.01, 'decay end / sustain')
  approx(leftAt(500), 0.5, 0.01, 'sustain')
  approx(leftAt(799), 0.5, 0.01, 'gate end')
  approx(leftAt(800), 0.5, 0.01, 'release start')
  approx(leftAt(900), (0.5 * (999 - 900)) / 199, 0.01, 'release midpoint')
  approx(tv[999 * 2], 0, 1e-7, 'release tail ends at zero')
  approx(tv[999 * 2 + 1], 0, 1e-7, 'release right tail ends at zero')

  // Center pan is equal-power: identical channels at sqrt(1/2) amplitude.
  assert.equal(api.synth_tone(OUT, 5000, 48000, 440, 0, 1, 0, 0, 1, 0, 10, 0, 7), 480)
  const center = f32View(OUT, 480 * 2)
  let peakL = 0
  for (let f = 0; f < 480; f++) {
    approx(center[f * 2], center[f * 2 + 1], 1e-6, `center channel parity ${f}`)
    peakL = Math.max(peakL, Math.abs(center[f * 2]))
  }
  approx(peakL, Math.SQRT1_2, 0.003, 'center pan peak amplitude')
  assert.equal(center[0], 0, 'sine starts at zero phase')

  // Waveform identities at eighth-cycle phases (8 frames at 125 Hz / 1 kHz).
  const synthWave = (waveform, seed = 9) => {
    assert.equal(api.synth_tone(OUT, 100, 1000, 125, waveform, 1, 0, 0, 1, 0, 8, -1, seed), 8)
    return readF32(OUT, 16).filter((_, i) => i % 2 === 0)
  }
  const sine = synthWave(0)
  const square = synthWave(1)
  const triangle = synthWave(2)
  const noise = synthWave(3, 42)
  const noiseAgain = synthWave(3, 42)
  const noiseOther = synthWave(3, 43)
  const fracs = [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875]
  fracs.forEach((frac, i) => {
    approx(sine[i], Math.sin(2 * Math.PI * frac), 1e-5, `sine frame ${i}`)
    assert.equal(square[i], frac < 0.5 ? 1 : -1, `square frame ${i}`)
    const tri = frac < 0.25 ? frac * 4 : frac < 0.75 ? 2 - frac * 4 : frac * 4 - 4
    approx(triangle[i], tri, 1e-5, `triangle frame ${i}`)
  })
  assert.deepEqual(noise, noiseAgain, 'noise must be deterministic for a seed')
  assert.notDeepEqual(noise, noiseOther, 'different seeds must change noise')
  assert.ok(noise.every(v => Number.isFinite(v) && Math.abs(v) <= 1))
  assert.ok(noise.some(v => v !== 0))
  assert.notDeepEqual(noise, sine)
  assert.notDeepEqual(noise, square)
  assert.notDeepEqual(noise, triangle)

  // max_frames cap and invalid arguments.
  assert.equal(api.synth_tone(OUT, 10, 1000, 440, 0, 1, 0, 0, 1, 0, 100, 0, 1), 10)
  assert.equal(api.synth_tone(OUT, 10, 1000, 440, 4, 1, 0, 0, 1, 0, 100, 0, 1), 0)
  assert.equal(api.synth_tone(OUT, 10, 0, 440, 0, 1, 0, 0, 1, 0, 100, 0, 1), 0)
  assert.equal(api.synth_tone(OUT, 10, 1000, 440, 0, 1, 0, 0, 1, 0, 0, 0, 1), 0)
  assert.equal(api.synth_tone(OUT, 10, 1000, Number.NaN, 0, 1, 0, 0, 1, 0, 100, 0, 1), 0)
  assert.equal(api.synth_tone(WORKSPACE - 4, 10, 1000, 440, 0, 1, 0, 0, 1, 0, 100, 0, 1), 0)
})

test('haptic transient synthesis produces bounded deterministic stereo bursts', () => {
  const frames = api.synth_haptic(OUT, 10000, 48000, 1, 0.8, 0.5, 30)
  assert.equal(frames, 1440)
  const hv = f32View(OUT, frames * 2)
  let peak = 0
  for (let f = 0; f < frames; f++) {
    assert.equal(hv[f * 2], hv[f * 2 + 1], `haptic stereo parity ${f}`)
    peak = Math.max(peak, Math.abs(hv[f * 2]))
  }
  approx(hv[0], 0, 1e-7, 'haptic attack starts at zero')
  assert.ok(peak > 0.2 && peak <= 0.8, `haptic peak ${peak}`)
  assert.ok(Math.abs(hv[(frames - 1) * 2]) < 1e-4, 'haptic tail decays to silence')
  const first = Array.from(hv.subarray(0, 400)).filter((_, i) => i % 2 === 0)
  const last = Array.from(hv.subarray((frames - 200) * 2)).filter((_, i) => i % 2 === 0)
  assert.ok(rms(first) > 5 * rms(last), 'haptic energy decays over duration')

  // Deterministic across repeated calls and distinct across styles/sharpness.
  const snapshot = Array.from(hv)
  assert.equal(api.synth_haptic(OUT2, 10000, 48000, 1, 0.8, 0.5, 30), 1440)
  assert.deepEqual(Array.from(f32View(OUT2, frames * 2)), snapshot)
  assert.equal(api.synth_haptic(OUT2, 10000, 48000, 2, 0.8, 0.5, 30), 1440)
  assert.notDeepEqual(readF32(OUT2, frames * 2), snapshot)
  assert.equal(api.synth_haptic(OUT2, 10000, 48000, 1, 0.8, 1, 30), 1440)
  assert.notDeepEqual(readF32(OUT2, frames * 2), snapshot)

  // Zero intensity yields a silent burst of the correct length.
  assert.equal(api.synth_haptic(OUT2, 10000, 48000, 1, 0, 0.5, 30), 1440)
  assert.ok(readF32(OUT2, frames * 2).every(v => v === 0))

  // max_frames caps output; invalid durations and rates fail cleanly.
  assert.equal(api.synth_haptic(OUT2, 100, 48000, 1, 1, 0.5, 30), 100)
  assert.equal(api.synth_haptic(OUT2, 100, 48000, 1, 1, 0.5, 0), 0)
  assert.equal(api.synth_haptic(OUT2, 100, 0, 1, 1, 0.5, 30), 0)
  assert.equal(api.synth_haptic(WORKSPACE - 4, 100, 48000, 1, 1, 0.5, 30), 0)
})

test('end-to-end: synthesized tone encodes to WAV and decodes identically', () => {
  const toneFrames = 960
  const frames = api.synth_tone(OUT, 2000, 48000, 440, 0, 0.5, 2, 4, 0.6, 5, 20, 0, 99)
  assert.equal(frames, toneFrames)
  const stereo = readF32(OUT, frames * 2)
  const wavBytes = api.wav_encode(OUT, frames, 2, 48000, 32, 3, WAV, 16384)
  assert.equal(wavBytes, 44 + frames * 8)
  assert.equal(api.wav_parse(WAV, wavBytes, INFO), 1)
  const info = readU64(INFO, 12)
  assert.equal(Number(info[0]), 3)
  assert.equal(Number(info[1]), 2)
  assert.equal(Number(info[2]), 48000)
  assert.equal(Number(info[7]), frames)
  approx(readF64Slot(INFO + 64), frames / 48000, 1e-12, 'synthesized wav duration')
  assert.equal(api.wav_decode(WAV, wavBytes, PCM_OUT, frames), frames)
  assert.deepEqual(readF32(PCM_OUT, frames * 2), stereo)
})
