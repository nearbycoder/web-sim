import { oilRefs } from '../oil-refs.mjs'
import makeAudio from '../wasm/iosaudio.mjs'
import makeAudioDsp from '../wasm/audio-dsp.mjs'
import { invokeGuestBlock, retainGuestBlock } from './services.mjs'

// Commands and guest records keep the actual values. Oil references exist for
// one synchronous entry, including when a host callback re-enters another VM.
const { refs, pin, call, value, access, methods } = oilRefs()
let guest
function enter(g, fn, ...args) {
  const previous = guest, saved = refs.length
  guest = g
  try { return fn(...args) }
  finally { refs.length = saved; guest = previous }
}

function notify(delegate, selector, a, b, deferred) {
  const g = guest
  function invoke() {
    let method
    try { method = g.method(g.ptr(delegate), selector) } catch { return }
    if (method?.imp) g.call(method.imp, { 0: delegate, 1: method.sel, 2: a, 3: b, 21: 0 })
  }
  if (deferred) g.workQueue.push(invoke)
  else invoke()
}

function notifyRange(delegate, selector, synthObj, location, length, utterancePtr) {
  const g = guest
  let method
  try { method = g.method(g.ptr(delegate), selector) } catch { return }
  if (method?.imp) {
    g.call(method.imp, { 0: delegate, 1: method.sel, 2: synthObj, 3: location, 4: length, 5: utterancePtr, 21: 0 })
  }
}

// Existing RIFF parsing/decoding and metering math lives in the zero-import
// Blood audio-dsp Wasm package. Workspace buffers are laid out as:
//   [0, wavLen) WAV bytes | [pcmOff, ...) float32 PCM | [DSP_SCRATCH, ...) metadata/meters
const dsp = makeAudioDsp({})
const DSP_WORKSPACE = dsp.workspace_size()
const DSP_INFO_SIZE = dsp.wav_info_size()
const DSP_SLOT_SIZE = Math.max(128, dsp.meter_output_size())
const DSP_SCRATCH = DSP_WORKSPACE - DSP_SLOT_SIZE

const align8 = n => Math.ceil(n / 8) * 8

function dspDecodeFormat(info) {
  if (info.audioFormat === 1) return true
  return info.audioFormat === 3 && (info.bitsPerSample === 32 || info.bitsPerSample === 64)
}

function dspWavInfo(data) {
  if (!(data instanceof Uint8Array) || data.length < 44 || data.length > DSP_SCRATCH) return null
  const ws = dsp.bytes
  ws.set(data, 0)
  if (!dsp.wav_parse(0, data.length, DSP_SCRATCH)) return null
  const dv = new DataView(ws.buffer, ws.byteOffset + DSP_SCRATCH, DSP_INFO_SIZE)
  const slot = index => Number(dv.getBigUint64(index * 8, true))
  return {
    audioFormat: slot(0),
    numChannels: slot(1),
    sampleRate: slot(2),
    bitsPerSample: slot(3),
    blockAlign: slot(4),
    dataPos: slot(5),
    dataSize: slot(6),
    frameLength: slot(7),
    duration: dv.getFloat64(64, true),
    byteRate: slot(9),
    dataRel: slot(10),
  }
}

function parseWavLayout(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 44) return null
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (dv.getUint32(0, true) !== 0x46464952 || dv.getUint32(8, true) !== 0x45564157) return null
  let offset = 12, fmtPos = 0, dataPos = 0, dataSize = 0
  while (offset + 8 <= bytes.length) {
    const id = dv.getUint32(offset, true)
    const count = dv.getUint32(offset + 4, true)
    const payload = offset + 8
    const available = bytes.length - payload
    if (id === 0x20746d66 && count >= 16 && available >= 16) {
      fmtPos = payload
    } else if (id === 0x61746164) {
      dataPos = payload
      dataSize = count === 0 ? available : Math.min(available, count)
      if (fmtPos) break
    }
    if (count === 0) break
    offset = payload + count + (count & 1)
  }
  if (!fmtPos || !dataPos) return null
  const audioFormat = dv.getUint16(fmtPos, true)
  const numChannels = dv.getUint16(fmtPos + 2, true)
  const sampleRate = dv.getUint32(fmtPos + 4, true)
  const blockAlign = dv.getUint16(fmtPos + 12, true)
  const bitsPerSample = dv.getUint16(fmtPos + 14, true) || 16
  if (!numChannels || !sampleRate) return null
  const sampleBytes = Math.max(1, bitsPerSample >> 3)
  const stride = blockAlign || numChannels * sampleBytes
  return { dv, audioFormat, numChannels, sampleRate, blockAlign: stride, bitsPerSample, dataPos, dataSize, frameLength: Math.floor(dataSize / stride) }
}

function readWavSample(layout, frame, ch) {
  const { dv, audioFormat, bitsPerSample, blockAlign, dataPos } = layout
  const sampleBytes = Math.max(1, bitsPerSample >> 3)
  const off = dataPos + frame * blockAlign + ch * sampleBytes
  if (off + sampleBytes > dv.byteLength) return 0
  if (audioFormat === 3) {
    if (bitsPerSample === 64) return dv.getFloat64(off, true)
    return dv.getFloat32(off, true)
  }
  if (bitsPerSample === 8) return (dv.getUint8(off) - 128) / 128
  if (bitsPerSample === 16) return dv.getInt16(off, true) / 32768
  if (bitsPerSample === 24) {
    let v = dv.getUint8(off) | (dv.getUint8(off + 1) << 8) | (dv.getUint8(off + 2) << 16)
    if (v & 0x800000) v |= ~0xffffff
    return v / 8388608
  }
  if (bitsPerSample === 32) return dv.getInt32(off, true) / 2147483648
  return 0
}

function toDb(amplitude) {
  return dsp.to_db(Number(amplitude))
}

function computeMeters(data, curTime, volume, channels, avgOut, peakOut) {
  const n = Math.max(1, Math.min(8, Number(channels) || 2))
  const gain = Math.max(0, Math.min(1, Number(volume) || 0))
  avgOut.length = 0
  peakOut.length = 0
  const info = dspWavInfo(data)
  if (info && info.frameLength > 0 && dspDecodeFormat(info) && info.numChannels <= 8) {
    const startFrame = Math.min(info.frameLength - 1, Math.max(0, Math.floor((Number(curTime) || 0) * info.sampleRate)))
    const windowFrames = Math.min(512, info.frameLength - startFrame)
    const pcmOff = align8(data.length)
    const framesNeeded = startFrame + windowFrames
    const pcmBytes = framesNeeded * info.numChannels * 4
    if (pcmOff + pcmBytes <= DSP_SCRATCH &&
        dsp.wav_decode(0, data.length, pcmOff, framesNeeded) >= framesNeeded) {
      const base = pcmOff + startFrame * info.numChannels * 4
      if (dsp.meter_levels(base, windowFrames, info.numChannels, info.sampleRate, 0, gain, n, DSP_SCRATCH)) {
        const ws = dsp.bytes
        const dv = new DataView(ws.buffer, ws.byteOffset + DSP_SCRATCH, 128)
        for (let ch = 0; ch < n; ch++) {
          avgOut.push(dv.getFloat64(ch * 8, true))
          peakOut.push(dv.getFloat64(64 + ch * 8, true))
        }
        return
      }
    }
  }
  const layout = parseWavLayout(data)
  if (layout && layout.frameLength > 0) {
    const startFrame = Math.min(layout.frameLength - 1, Math.max(0, Math.floor((Number(curTime) || 0) * layout.sampleRate)))
    const windowFrames = Math.min(512, layout.frameLength - startFrame)
    for (let ch = 0; ch < n; ch++) {
      const srcCh = ch < layout.numChannels ? ch : 0
      let sumSq = 0, peak = 0
      for (let f = 0; f < windowFrames; f++) {
        const s = Math.abs(readWavSample(layout, startFrame + f, srcCh)) * gain
        sumSq += s * s
        if (s > peak) peak = s
      }
      const rms = windowFrames > 0 ? Math.sqrt(sumSq / windowFrames) : 0
      avgOut.push(toDb(rms))
      peakOut.push(toDb(peak))
    }
    return
  }
  for (let ch = 0; ch < n; ch++) {
    avgOut.push(toDb(gain * 0.5))
    peakOut.push(toDb(gain))
  }
}

function readPcmChannels(tablePtr, channelCount, frameLength, interleaved) {
  const channels = []
  if (interleaved) {
    const basePtr = tablePtr ? guest.ptr(tablePtr) : 0
    let dv = null
    if (basePtr && frameLength > 0) {
      const bytes = guest.read(basePtr, frameLength * channelCount * 4)
      dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    }
    for (let ch = 0; ch < channelCount; ch++) {
      const out = new Float32Array(frameLength)
      if (dv) {
        for (let f = 0; f < frameLength; f++) out[f] = dv.getFloat32((f * channelCount + ch) * 4, true)
      }
      channels.push(out)
    }
    return channels
  }
  for (let ch = 0; ch < channelCount; ch++) {
    const out = new Float32Array(frameLength)
    if (tablePtr) {
      const chPtr = guest.ptr(tablePtr + ch * 8)
      if (chPtr && frameLength > 0) {
        const bytes = guest.read(chPtr, frameLength * 4)
        const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        for (let f = 0; f < frameLength; f++) out[f] = dv.getFloat32(f * 4, true)
      }
    }
    channels.push(out)
  }
  return channels
}

function readWavIntoBuffer(data, framePos, frameCount, tablePtr, bufChannels, interleaved) {
  const info = dspWavInfo(data)
  if (info && info.frameLength > 0 && dspDecodeFormat(info) && info.numChannels <= 8) {
    const available = Math.max(0, info.frameLength - framePos)
    const count = Math.min(available, frameCount)
    if (count <= 0 || !tablePtr) return 0
    const pcmOff = align8(data.length)
    const framesNeeded = framePos + count
    const pcmBytes = framesNeeded * info.numChannels * 4
    if (pcmOff + pcmBytes <= DSP_SCRATCH &&
        dsp.wav_decode(0, data.length, pcmOff, framesNeeded) >= framesNeeded) {
      const ws = dsp.bytes
      const dv = new DataView(ws.buffer, ws.byteOffset, ws.byteLength)
      if (interleaved) {
        const basePtr = guest.ptr(tablePtr)
        if (!basePtr) return 0
        const tmp = new Float32Array(count * bufChannels)
        for (let f = 0; f < count; f++) {
          const srcBase = pcmOff + (framePos + f) * info.numChannels * 4
          for (let ch = 0; ch < bufChannels; ch++) {
            const srcCh = ch < info.numChannels ? ch : 0
            tmp[f * bufChannels + ch] = dv.getFloat32(srcBase + srcCh * 4, true)
          }
        }
        guest.write(basePtr, new Uint8Array(tmp.buffer))
        return count
      }
      for (let ch = 0; ch < bufChannels; ch++) {
        const chPtr = guest.ptr(tablePtr + ch * 8)
        if (!chPtr) continue
        const srcCh = ch < info.numChannels ? ch : 0
        const tmp = new Float32Array(count)
        for (let f = 0; f < count; f++) {
          tmp[f] = dv.getFloat32(pcmOff + ((framePos + f) * info.numChannels + srcCh) * 4, true)
        }
        guest.write(chPtr, new Uint8Array(tmp.buffer))
      }
      return count
    }
  }
  const layout = parseWavLayout(data)
  if (!layout || (layout.audioFormat !== 1 && layout.audioFormat !== 3)) return -1
  const available = Math.max(0, layout.frameLength - framePos)
  const count = Math.min(available, frameCount)
  if (count <= 0 || !tablePtr) return 0
  if (interleaved) {
    const basePtr = guest.ptr(tablePtr)
    if (!basePtr) return 0
    const tmp = new Float32Array(count * bufChannels)
    for (let f = 0; f < count; f++) {
      for (let ch = 0; ch < bufChannels; ch++) {
        const srcCh = ch < layout.numChannels ? ch : 0
        tmp[f * bufChannels + ch] = readWavSample(layout, framePos + f, srcCh)
      }
    }
    guest.write(basePtr, new Uint8Array(tmp.buffer))
    return count
  }
  for (let ch = 0; ch < bufChannels; ch++) {
    const chPtr = guest.ptr(tablePtr + ch * 8)
    if (!chPtr) continue
    const srcCh = ch < layout.numChannels ? ch : 0
    const tmp = new Float32Array(count)
    for (let f = 0; f < count; f++) tmp[f] = readWavSample(layout, framePos + f, srcCh)
    guest.write(chPtr, new Uint8Array(tmp.buffer))
  }
  return count
}

const DEFAULT_SPEECH_VOICES = [
  { identifier: 'com.apple.voice.compact.en-US.Samantha', language: 'en-US', name: 'Samantha', quality: 1 },
  { identifier: 'com.apple.voice.compact.en-GB.Daniel', language: 'en-GB', name: 'Daniel', quality: 1 },
  { identifier: 'com.apple.voice.compact.es-ES.Monica', language: 'es-ES', name: 'Monica', quality: 1 },
  { identifier: 'com.apple.voice.compact.fr-FR.Thomas', language: 'fr-FR', name: 'Thomas', quality: 1 },
  { identifier: 'com.apple.voice.compact.de-DE.Anna', language: 'de-DE', name: 'Anna', quality: 1 },
  { identifier: 'com.apple.voice.compact.ja-JP.Kyoko', language: 'ja-JP', name: 'Kyoko', quality: 1 },
]

function availableSpeechVoices() {
  try {
    const nativeVoices = globalThis.speechSynthesis?.getVoices?.()
    if (Array.isArray(nativeVoices) && nativeVoices.length > 0) {
      return nativeVoices.map(v => ({
        identifier: String(v.voiceURI || v.name || v.lang || 'default'),
        language: String(v.lang || 'en-US'),
        name: String(v.name || v.lang || 'Default'),
        quality: 1,
      }))
    }
  } catch { /* SpeechSynthesis may be unavailable. */ }
  return DEFAULT_SPEECH_VOICES.map(v => ({ ...v }))
}

function bits(number) {
  floats[0] = number
  return oil.cells[0]
}
const oil = makeAudio({
  ...access, ...methods,
  mark: () => refs.length,
  reset: saved => { refs.length = saved },
  guest: () => pin(guest),
  is_object: i => refs[i] !== null && typeof refs[i] === 'object',
  is_bytes: i => refs[i] instanceof Uint8Array,
  is_number: i => typeof refs[i] === 'number',
  as_number: i => Number.isInteger(refs[i]) ? refs[i] : 0,
  new_set: () => pin(new Set()),
  set_add: (i, k) => refs[i].add(refs[k]),
  data_view(i) {
    const data = refs[i]
    return pin(new DataView(data.buffer, data.byteOffset, data.byteLength))
  },
  le16: (i, offset) => refs[i].getUint16(offset, true),
  le32: (i, offset) => refs[i].getUint32(offset, true),
  float_bits: i => bits(Number(refs[i])),
  float_ref: () => pin(floats[0]),
  reg: i => guest.x(i),
  reg_ref: i => pin(guest.x(i)),
  raw_reg: i => guest.reg(i),
  single_bits: () => guest.reg('D0') ?? 0,
  double_bits: i => bits(guest.double(i)),
  set_single: word => guest.reg('D0', BigInt(word)),
  set_double: i => guest.double(0, refs[i]),
  guest_ret: n => guest.ret(n),
  guest_ret_word: () => guest.ret(oil.cells[0]),
  guest_record: address => pin(guest.objects.get(address)),
  class_name: address => pin(guest.objName(address)),
  make_object: (name, i) => guest.object(name, refs[i]),
  shared_object: (name, i) => guest.sharedObject(name, refs[i]),
  alloc: length => guest.alloc(length),
  write_word: (address, n) => guest.put(address, n),
  write32: (address, n) => guest.put32(address, n),
  retain_block: ptr => retainGuestBlock(guest, ptr),
  enqueue_block(ptr, withError) {
    const g = guest
    g.workQueue.push(() => withError ? invokeGuestBlock(g, ptr, 0) : invokeGuestBlock(g, ptr))
  },
  invoke_block(ptr, withError) {
    if (withError) invokeGuestBlock(guest, ptr, 0)
    else invokeGuestBlock(guest, ptr)
  },
  notify,
  notify_range: notifyRange,
  clock_seconds: () => bits(typeof guest?.audioClock === 'function' ? guest.audioClock() : performance.now() / 1000),
  meter_levels: (data, time, volume, channels, avg, peak) =>
    computeMeters(refs[data], refs[time], refs[volume], channels, refs[avg], refs[peak]),
  read_pcm_channels: (table, channels, frames, interleaved) =>
    pin(readPcmChannels(table, channels, frames, interleaved)),
  read_wav_into_buffer: (data, framePos, frameCount, table, channels, interleaved) => {
    const n = readWavIntoBuffer(refs[data], framePos, frameCount, table, channels, interleaved)
    return n < 0 ? 0 : n + 1
  },
  speech_voices: () => pin(availableSpeechVoices()),
  info: (kind, fields) => guest.info?.(kind, refs[fields]),
  emit(i) {
    if (typeof guest.options?.audio === 'function') guest.options.audio(refs[i])
  },
})
const floats = new Float64Array(oil.cells.buffer, oil.cells.byteOffset, 1)

// Keep other frameworks' selectors and imports off the Wasm path.
const classes = new Map(), symbols = new Map()
call(oil.registry, classes, symbols)
export const audioHostNames = new Set(symbols.keys())
export const isAudioClass = name => classes.has(name)
export const parseWavHeader = data => {
  const info = dspWavInfo(data)
  if (!info || info.dataSize === 0) return value(oil.wav_header, data) ?? null
  return {
    audioFormat: info.audioFormat,
    numChannels: info.numChannels,
    sampleRate: info.sampleRate,
    byteRate: info.byteRate,
    blockAlign: info.blockAlign,
    bitsPerSample: info.bitsPerSample,
    dataSize: info.dataSize,
    frameLength: info.frameLength,
    duration: info.duration,
  }
}

export function audioImport(g, name) {
  const op = symbols.get(name)
  return !!op && enter(g, oil.audio_import, op)
}
export function audioMessage(g, obj, nameOrSelector, maybeSelector) {
  const explicit = maybeSelector !== undefined
  const kind = classes.get(explicit ? nameOrSelector : g.objName(obj))
  const selector = explicit ? maybeSelector : nameOrSelector
  return !!kind && typeof selector === 'string' && selector.length < 256 && enter(g, oil.message, obj, kind, selector)
}
export function finishPlayback(g, playerId, success = true) {
  return enter(g, call, oil.finish, playerId, success)
}
export function finishSpeech(g, synthesizerId, cancelled = false) {
  return enter(g, call, oil.finish_speech, synthesizerId, cancelled)
}
export function speechBoundary(g, synthesizerId, location, length) {
  return enter(g, call, oil.speech_boundary, synthesizerId, location, length)
}
export function handleSpeechEvent(g, event) {
  if (!event || event.synthesizerId == null) return false
  if (event.type === 'boundary') return speechBoundary(g, event.synthesizerId, event.charIndex || 0, event.charLength || 0)
  if (event.type === 'cancel') return finishSpeech(g, event.synthesizerId, true)
  if (event.type === 'end') return finishSpeech(g, event.synthesizerId, false)
  return false
}
export function cleanupAudio(g) {
  enter(g, oil.cleanup)
}
