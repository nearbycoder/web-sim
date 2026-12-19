import { invokeGuestBlock, retainGuestBlock } from './services.mjs'

const f32Buf = new ArrayBuffer(8)
const f32View = new DataView(f32Buf)

function readFloat32(g, regIndex = 0) {
  const raw = g.reg('D' + regIndex)
  f32View.setBigUint64(0, BigInt.asUintN(64, BigInt(raw ?? 0)), true)
  return f32View.getFloat32(0, true)
}

function retFloat32(g, value, regIndex = 0) {
  f32View.setBigUint64(0, 0n, true)
  f32View.setFloat32(0, Number(value) || 0, true)
  g.reg('D' + regIndex, f32View.getBigUint64(0, true))
}

function clamp(v, lo, hi) {
  const n = Number(v)
  if (!Number.isFinite(n)) return lo
  return n < lo ? lo : n > hi ? hi : n
}

const AUDIO_CLASSES = new Set([
  'AVAudioPlayer',
  'AVAudioEngine',
  'AVAudioNode',
  'AVAudioPlayerNode',
  'AVAudioMixerNode',
  'AVAudioOutputNode',
  'AVAudioInputNode',
  'AVAudioFormat',
  'AVAudioPCMBuffer',
  'AVAudioFile',
  'AVAudioTime',
  'AVSpeechSynthesizer',
  'AVSpeechUtterance',
  'AVSpeechSynthesisVoice',
  'CHHapticEngine',
  'CHHapticDeviceCapability',
  'CHHapticEvent',
  'CHHapticEventParameter',
  'CHHapticPattern',
  'CHHapticPatternPlayer',
  'CHHapticAdvancedPatternPlayer',
])

export const audioHostNames = new Set([
  '_AudioServicesCreateSystemSoundID',
  '_AudioServicesDisposeSystemSoundID',
  '_AudioServicesPlaySystemSound',
  '_AudioServicesPlayAlertSound',
  '_AudioServicesPlaySystemSoundWithCompletion',
  '_AudioServicesPlayAlertSoundWithCompletion',
  '_AudioServicesAddSystemSoundCompletion',
  '_AudioServicesRemoveSystemSoundCompletion',
])

export function isAudioClass(name) {
  return typeof name === 'string' && AUDIO_CLASSES.has(name)
}

const SYSTEM_SOUND_KINDS = Object.freeze({
  1000: 'newMail',
  1001: 'mailSent',
  1002: 'voicemail',
  1003: 'receivedMessage',
  1004: 'sentMessage',
  1005: 'alarm',
  1007: 'triTone',
  1008: 'chime',
  1009: 'glass',
  1010: 'horn',
  1013: 'bell',
  1016: 'tweet',
  1057: 'tink',
  1103: 'tink',
  1104: 'keyboardClick',
  1105: 'keyboardDelete',
  1106: 'keyboardModifier',
  1108: 'photoShutter',
  1109: 'shake',
  1117: 'beginRecording',
  1118: 'endRecording',
  1306: 'lock',
  1519: 'hapticPeek',
  1520: 'hapticPop',
  1521: 'hapticNope',
  4095: 'vibrate',
})

const HAPTIC_SYSTEM_SOUND_STYLES = Object.freeze({
  1519: 'peek',
  1520: 'pop',
  1521: 'nope',
  4095: 'vibrate',
})

const OS_STATUS_OK = 0n
const OS_STATUS_PARAM = BigInt.asUintN(64, -50n)
const OS_STATUS_UNSPECIFIED = BigInt.asUintN(64, -1500n)

function ensureAudioState(g) {
  if (!g._audio) {
    g._audio = {
      nextId: 1,
      players: new Map(),
      engines: new Set(),
      playerNodes: new Set(),
      systemSounds: new Map(),
      nextSystemSoundId: 0x10000,
      synthesizers: new Set(),
      hapticEngines: new Set(),
    }
  }
  return g._audio
}

function emitAudio(g, cmd) {
  if (typeof g.options?.audio === 'function') {
    g.options.audio(cmd)
  }
}

function logAudio(g, kind, fields = {}) {
  g.info?.(kind, fields)
}

function setAudioError(g, errPtr, code, domain = 'NSOSStatusErrorDomain', localizedDescription = '') {
  if (errPtr) {
    g.put(errPtr, g.object('NSError', { domain, code, localizedDescription }))
  }
}

function unwrapString(g, ptr) {
  if (!ptr) return ''
  const val = g.objects.get(ptr)?.value
  return typeof val === 'string' ? val : ''
}

function pathVariants(raw) {
  if (typeof raw !== 'string' || !raw.length) return []
  const out = new Set()
  const add = s => {
    out.add(s)
    if (s.length > 1 && s.endsWith('/')) out.add(s.slice(0, -1))
  }
  add(raw)
  if (raw.startsWith('file://')) {
    const stripped = raw.slice(7)
    add(stripped)
    if (stripped.startsWith('/')) add(stripped.slice(1))
  } else if (raw.startsWith('/')) {
    add('file://' + raw)
    add(raw.slice(1))
  }
  return [...out]
}

function resolveAudioBytes(g, urlPtr) {
  const raw = typeof urlPtr === 'string' ? urlPtr : unwrapString(g, urlPtr)
  if (!raw) return null
  for (const candidate of pathVariants(raw)) {
    if (g.files?.has(candidate)) {
      const val = g.files.get(candidate)
      if (val instanceof Uint8Array) return { url: raw, bytes: val.slice() }
    }
  }
  if (g.bundleResources) {
    for (const candidate of pathVariants(raw)) {
      if (g.bundleResources.contains(candidate) || g.bundleResources.key(candidate)) {
        const data = g.bundleResources.read(candidate)
        if (data instanceof Uint8Array) return { url: raw, bytes: data.slice() }
      }
    }
  }
  return null
}

/**
 * Parses a RIFF/WAVE header to extract sample rate, channel count, frame length,
 * and duration in seconds. Returns null if bytes are not a valid WAV buffer.
 */
export function parseWavHeader(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 44) return null
  if (
    bytes[0] !== 0x52 || bytes[1] !== 0x49 || bytes[2] !== 0x46 || bytes[3] !== 0x46 || // "RIFF"
    bytes[8] !== 0x57 || bytes[9] !== 0x41 || bytes[10] !== 0x56 || bytes[11] !== 0x45   // "WAVE"
  ) {
    return null
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = 12
  let audioFormat = 0
  let numChannels = 0
  let sampleRate = 0
  let byteRate = 0
  let blockAlign = 0
  let bitsPerSample = 0
  let hasFmt = false
  let dataSize = -1

  while (offset + 8 <= bytes.byteLength) {
    const id = String.fromCharCode(
      bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3],
    )
    const size = view.getUint32(offset + 4, true)
    const payloadStart = offset + 8
    if (id === 'fmt ' && size >= 16 && payloadStart + 16 <= bytes.byteLength) {
      audioFormat = view.getUint16(payloadStart, true)
      numChannels = view.getUint16(payloadStart + 2, true)
      sampleRate = view.getUint32(payloadStart + 4, true)
      byteRate = view.getUint32(payloadStart + 8, true)
      blockAlign = view.getUint16(payloadStart + 12, true)
      bitsPerSample = view.getUint16(payloadStart + 14, true)
      hasFmt = true
    } else if (id === 'data') {
      const avail = Math.max(0, bytes.byteLength - payloadStart)
      dataSize = size > 0 ? Math.min(size, avail || size) : avail
      if (hasFmt) break
    }
    const step = 8 + size + (size & 1)
    if (step <= 8) break
    offset += step
  }

  if (!hasFmt || sampleRate <= 0 || numChannels <= 0) return null
  if (dataSize < 0) dataSize = Math.max(0, bytes.byteLength - 44)
  const effectiveBlockAlign = blockAlign > 0
    ? blockAlign
    : Math.max(1, numChannels * Math.max(1, Math.floor((bitsPerSample || 16) / 8)))
  const effectiveByteRate = byteRate > 0 ? byteRate : sampleRate * effectiveBlockAlign
  const frameLength = Math.floor(dataSize / effectiveBlockAlign)
  const duration = effectiveByteRate > 0 ? dataSize / effectiveByteRate : 0
  return {
    audioFormat,
    numChannels,
    sampleRate,
    byteRate: effectiveByteRate,
    blockAlign: effectiveBlockAlign,
    bitsPerSample: bitsPerSample || 16,
    dataSize,
    frameLength,
    duration,
  }
}

function invokeDelegate(g, delegate, selector, ...args) {
  if (!delegate) return false
  let method
  try { method = g.method(g.ptr(delegate), selector) } catch { method = undefined }
  if (!method?.imp) return false
  const regs = { 0: delegate, 1: method.sel, 21: 0 }
  for (let i = 0; i < args.length; i++) regs[2 + i] = args[i]
  g.call(method.imp, regs)
  return true
}

// ============================================================================
// AVAudioPlayer
// ============================================================================

function initAudioPlayer(g, obj, url, bytes) {
  const st = ensureAudioState(g)
  const wav = parseWavHeader(bytes)
  const id = st.nextId++
  const player = {
    id,
    obj,
    url: url || '',
    data: bytes.slice(),
    prepared: false,
    playing: false,
    volume: 1.0,
    pan: 0.0,
    rate: 1.0,
    enableRate: false,
    numberOfLoops: 0,
    currentTime: 0.0,
    duration: wav ? wav.duration : 0.0,
    numberOfChannels: wav ? wav.numChannels : 2,
    delegate: 0,
    settings: wav
      ? {
          AVSampleRateKey: wav.sampleRate,
          AVNumberOfChannelsKey: wav.numChannels,
          AVLinearPCMBitDepthKey: wav.bitsPerSample,
        }
      : {},
  }
  const rec = g.objects.get(obj)
  if (rec) rec.value = player
  st.players.set(id, player)
  logAudio(g, 'audio.player.init', {
    id,
    url: player.url,
    bytes: player.data.byteLength,
    duration: player.duration,
    channels: player.numberOfChannels,
  })
  return player
}

export function finishPlayback(g, playerId, success = true) {
  const st = g?._audio
  if (!st) return false
  const player = st.players.get(playerId)
  if (!player) return false
  player.playing = false
  player.currentTime = 0
  logAudio(g, 'audio.player.finish', { id: player.id, success: Boolean(success) })
  if (player.delegate) {
    invokeDelegate(g, player.delegate, 'audioPlayerDidFinishPlaying:successfully:', player.obj, success ? 1 : 0)
  }
  return true
}

function audioPlayerMessage(g, obj, selector) {
  switch (selector) {
    case 'initWithContentsOfURL:error:':
    case 'initWithContentsOfURL:fileTypeHint:error:': {
      const urlPtr = g.x(2)
      const errPtr = selector === 'initWithContentsOfURL:error:' ? g.x(3) : g.x(4)
      const resolved = resolveAudioBytes(g, urlPtr)
      if (!resolved) {
        setAudioError(g, errPtr, -43, 'NSOSStatusErrorDomain', 'Audio file not found')
        g.ret(0)
        return true
      }
      initAudioPlayer(g, obj, resolved.url, resolved.bytes)
      g.ret(obj)
      return true
    }
    case 'initWithData:error:':
    case 'initWithData:fileTypeHint:error:': {
      const dataPtr = g.x(2)
      const errPtr = selector === 'initWithData:error:' ? g.x(3) : g.x(4)
      const dataVal = dataPtr ? g.objects.get(dataPtr)?.value : null
      if (!(dataVal instanceof Uint8Array) || dataVal.byteLength === 0) {
        setAudioError(g, errPtr, -50, 'NSOSStatusErrorDomain', 'Invalid audio data')
        g.ret(0)
        return true
      }
      initAudioPlayer(g, obj, '', dataVal)
      g.ret(obj)
      return true
    }
  }
  const player = g.objects.get(obj)?.value
  if (!player || typeof player !== 'object') return false
  switch (selector) {
    case 'prepareToPlay': {
      player.prepared = true
      emitAudio(g, {
        type: 'prepare',
        playerId: player.id,
        url: player.url || undefined,
        data: player.data.slice(),
        cacheKey: player.url || `player:${player.id}`,
      })
      logAudio(g, 'audio.player.prepare', { id: player.id })
      g.ret(1)
      return true
    }
    case 'play': {
      player.prepared = true
      player.playing = true
      const effectiveRate = player.enableRate ? player.rate : 1.0
      emitAudio(g, {
        type: 'play',
        playerId: player.id,
        url: player.url || undefined,
        data: player.data.slice(),
        cacheKey: player.url || `player:${player.id}`,
        volume: player.volume,
        pan: player.pan,
        rate: effectiveRate,
        loops: player.numberOfLoops,
        offset: player.currentTime,
        duration: player.duration,
      })
      logAudio(g, 'audio.player.play', {
        id: player.id,
        volume: player.volume,
        rate: effectiveRate,
        loops: player.numberOfLoops,
      })
      g.ret(1)
      return true
    }
    case 'playAtTime:': {
      const atTime = Math.max(0, Number(g.double(0)) || 0)
      player.prepared = true
      player.playing = true
      const effectiveRate = player.enableRate ? player.rate : 1.0
      emitAudio(g, {
        type: 'play',
        playerId: player.id,
        url: player.url || undefined,
        data: player.data.slice(),
        cacheKey: player.url || `player:${player.id}`,
        volume: player.volume,
        pan: player.pan,
        rate: effectiveRate,
        loops: player.numberOfLoops,
        offset: player.currentTime,
        atTime,
        duration: player.duration,
      })
      logAudio(g, 'audio.player.play', { id: player.id, atTime })
      g.ret(1)
      return true
    }
    case 'pause': {
      player.playing = false
      emitAudio(g, { type: 'pause', playerId: player.id })
      logAudio(g, 'audio.player.pause', { id: player.id })
      return true
    }
    case 'stop': {
      player.playing = false
      player.prepared = false
      emitAudio(g, { type: 'stop', playerId: player.id })
      logAudio(g, 'audio.player.stop', { id: player.id })
      return true
    }
    case 'isPlaying':
      g.ret(player.playing ? 1 : 0)
      return true
    case 'volume':
      retFloat32(g, player.volume)
      return true
    case 'setVolume:': {
      player.volume = clamp(readFloat32(g, 0), 0, 1)
      emitAudio(g, { type: 'volume', playerId: player.id, volume: player.volume })
      logAudio(g, 'audio.player.volume', { id: player.id, volume: player.volume })
      return true
    }
    case 'setVolume:fadeDuration:': {
      player.volume = clamp(readFloat32(g, 0), 0, 1)
      const fadeDuration = Math.max(0, Number(g.double(1)) || 0)
      emitAudio(g, { type: 'volume', playerId: player.id, volume: player.volume, fadeDuration })
      logAudio(g, 'audio.player.volume', { id: player.id, volume: player.volume, fadeDuration })
      return true
    }
    case 'pan':
      retFloat32(g, player.pan)
      return true
    case 'setPan:': {
      player.pan = clamp(readFloat32(g, 0), -1, 1)
      emitAudio(g, { type: 'pan', playerId: player.id, pan: player.pan })
      logAudio(g, 'audio.player.pan', { id: player.id, pan: player.pan })
      return true
    }
    case 'rate':
      retFloat32(g, player.rate)
      return true
    case 'setRate:': {
      player.rate = clamp(readFloat32(g, 0), 0.5, 2.0)
      emitAudio(g, { type: 'rate', playerId: player.id, rate: player.rate })
      logAudio(g, 'audio.player.rate', { id: player.id, rate: player.rate })
      return true
    }
    case 'enableRate':
      g.ret(player.enableRate ? 1 : 0)
      return true
    case 'setEnableRate:':
      player.enableRate = Boolean(g.x(2))
      return true
    case 'numberOfLoops':
      g.ret(BigInt.asUintN(64, BigInt(Math.trunc(player.numberOfLoops))))
      return true
    case 'setNumberOfLoops:':
      player.numberOfLoops = Number(BigInt.asIntN(64, g.reg(2)))
      return true
    case 'currentTime':
      g.double(0, player.currentTime)
      return true
    case 'setCurrentTime:': {
      const next = Math.max(0, Number(g.double(0)) || 0)
      player.currentTime = player.duration > 0 ? Math.min(next, player.duration) : next
      return true
    }
    case 'duration':
      g.double(0, player.duration)
      return true
    case 'numberOfChannels':
      g.ret(player.numberOfChannels)
      return true
    case 'url':
      g.ret(player.url ? g.object('NSURL', player.url) : 0)
      return true
    case 'data':
      g.ret(player.data ? g.object('NSData', player.data.slice()) : 0)
      return true
    case 'delegate':
      g.ret(player.delegate || 0)
      return true
    case 'setDelegate:':
      player.delegate = g.x(2)
      return true
    case 'settings':
      g.ret(g.object('NSDictionary', { ...player.settings }))
      return true
  }
  return false
}

// ============================================================================
// AVAudioEngine & Audio Graph
// ============================================================================

function ensureAudioEngine(g, obj) {
  const rec = g.objects.get(obj)
  if (!rec) return null
  if (!rec.value || typeof rec.value !== 'object') {
    const st = ensureAudioState(g)
    const id = st.nextId++
    const mainMixerNode = g.object('AVAudioMixerNode', {
      engine: obj,
      outputVolume: 1.0,
    })
    const outputNode = g.object('AVAudioOutputNode', { engine: obj })
    const inputNode = g.object('AVAudioInputNode', { engine: obj })
    const engine = {
      id,
      obj,
      mainMixerNode,
      outputNode,
      inputNode,
      nodes: new Set([mainMixerNode, outputNode]),
      connections: [{ from: mainMixerNode, to: outputNode, format: 0 }],
      prepared: false,
      running: false,
    }
    rec.value = engine
    st.engines.add(engine)
  }
  return rec.value
}

function ensurePlayerNode(g, obj) {
  const rec = g.objects.get(obj)
  if (!rec) return null
  if (!rec.value || typeof rec.value !== 'object') {
    const st = ensureAudioState(g)
    const node = {
      id: st.nextId++,
      obj,
      engine: 0,
      playing: false,
      volume: 1.0,
      pan: 0.0,
      scheduled: [],
    }
    rec.value = node
    st.playerNodes.add(node)
  }
  return rec.value
}

function flushPlayerNodeScheduled(g, node, cancelled = false) {
  if (!node.scheduled.length) return
  const mixerVol = (() => {
    const eng = node.engine ? g.objects.get(node.engine)?.value : null
    const mixer = eng?.mainMixerNode ? g.objects.get(eng.mainMixerNode)?.value : null
    return typeof mixer?.outputVolume === 'number' ? mixer.outputVolume : 1.0
  })()
  const items = node.scheduled.splice(0)
  for (const item of items) {
    if (!cancelled) {
      if (item.kind === 'file') {
        const file = item.file ? g.objects.get(item.file)?.value : null
        if (file?.data instanceof Uint8Array) {
          emitAudio(g, {
            type: 'play',
            playerId: node.id,
            url: file.url || undefined,
            data: file.data.slice(),
            cacheKey: file.url || `file:${item.file}`,
            volume: clamp(node.volume * mixerVol, 0, 1),
            pan: node.pan,
            rate: 1.0,
            loops: 0,
            duration: file.duration || 0,
          })
        }
      } else if (item.kind === 'buffer') {
        const buf = item.buffer ? g.objects.get(item.buffer)?.value : null
        logAudio(g, 'audio.node.scheduleBuffer', {
          id: node.id,
          frames: buf?.frameLength ?? 0,
          options: item.options || 0,
        })
      }
    }
    if (item.handler) {
      const blk = item.handler
      g.workQueue.push(() => invokeGuestBlock(g, blk))
    }
  }
}

function audioEngineMessage(g, obj, name, selector) {
  if (name === 'AVAudioEngine') {
    if (selector === 'init') {
      ensureAudioEngine(g, obj)
      g.ret(obj)
      return true
    }
    const engine = ensureAudioEngine(g, obj)
    if (!engine) return false
    switch (selector) {
      case 'mainMixerNode':
        g.ret(engine.mainMixerNode)
        return true
      case 'outputNode':
        g.ret(engine.outputNode)
        return true
      case 'inputNode':
        g.ret(engine.inputNode)
        return true
      case 'attachNode:': {
        const nodePtr = g.x(2)
        if (nodePtr) {
          engine.nodes.add(nodePtr)
          const nodeName = g.objName(nodePtr)
          if (nodeName === 'AVAudioPlayerNode') ensurePlayerNode(g, nodePtr)
          const nodeRec = g.objects.get(nodePtr)
          if (nodeRec) {
            if (!nodeRec.value || typeof nodeRec.value !== 'object') nodeRec.value = {}
            nodeRec.value.engine = obj
          }
          logAudio(g, 'audio.engine.attach', { engineId: engine.id, node: nodeName })
        }
        return true
      }
      case 'detachNode:': {
        const nodePtr = g.x(2)
        if (nodePtr) {
          engine.nodes.delete(nodePtr)
          engine.connections = engine.connections.filter(c => c.from !== nodePtr && c.to !== nodePtr)
          const nodeVal = g.objects.get(nodePtr)?.value
          if (nodeVal && typeof nodeVal === 'object') nodeVal.engine = 0
          logAudio(g, 'audio.engine.detach', { engineId: engine.id })
        }
        return true
      }
      case 'connect:to:format:':
      case 'connect:to:fromBus:toBus:format:': {
        const from = g.x(2)
        const to = g.x(3)
        const format = selector === 'connect:to:format:' ? g.x(4) : g.x(6)
        if (from && to) {
          engine.connections.push({ from, to, format })
          logAudio(g, 'audio.engine.connect', {
            engineId: engine.id,
            from: g.objName(from),
            to: g.objName(to),
          })
        }
        return true
      }
      case 'disconnectNodeInput:':
      case 'disconnectNodeInput:bus:': {
        const nodePtr = g.x(2)
        engine.connections = engine.connections.filter(c => c.to !== nodePtr)
        return true
      }
      case 'disconnectNodeOutput:':
      case 'disconnectNodeOutput:bus:': {
        const nodePtr = g.x(2)
        engine.connections = engine.connections.filter(c => c.from !== nodePtr)
        return true
      }
      case 'prepare':
        engine.prepared = true
        return true
      case 'startAndReturnError:':
        engine.prepared = true
        engine.running = true
        emitAudio(g, { type: 'engineStart', engineId: engine.id })
        logAudio(g, 'audio.engine.start', { engineId: engine.id })
        g.ret(1)
        return true
      case 'pause':
        engine.running = false
        emitAudio(g, { type: 'enginePause', engineId: engine.id })
        logAudio(g, 'audio.engine.pause', { engineId: engine.id })
        return true
      case 'stop':
        engine.running = false
        for (const nodePtr of engine.nodes) {
          const val = g.objects.get(nodePtr)?.value
          if (val && typeof val === 'object' && Array.isArray(val.scheduled)) {
            val.playing = false
            flushPlayerNodeScheduled(g, val, true)
          }
        }
        emitAudio(g, { type: 'engineStop', engineId: engine.id })
        logAudio(g, 'audio.engine.stop', { engineId: engine.id })
        return true
      case 'reset':
        for (const nodePtr of engine.nodes) {
          const val = g.objects.get(nodePtr)?.value
          if (val && typeof val === 'object' && Array.isArray(val.scheduled)) {
            flushPlayerNodeScheduled(g, val, true)
          }
        }
        return true
      case 'isRunning':
        g.ret(engine.running ? 1 : 0)
        return true
    }
    return false
  }

  if (name === 'AVAudioPlayerNode') {
    if (selector === 'init') {
      ensurePlayerNode(g, obj)
      g.ret(obj)
      return true
    }
    const node = ensurePlayerNode(g, obj)
    if (!node) return false
    switch (selector) {
      case 'scheduleBuffer:completionHandler:': {
        const buffer = g.x(2)
        const handler = retainGuestBlock(g, g.x(3))
        node.scheduled.push({ kind: 'buffer', buffer, atTime: 0, options: 0, handler })
        if (node.playing) flushPlayerNodeScheduled(g, node, false)
        return true
      }
      case 'scheduleBuffer:atTime:options:completionHandler:': {
        const buffer = g.x(2)
        const atTime = g.x(3)
        const options = g.x(4)
        const handler = retainGuestBlock(g, g.x(5))
        node.scheduled.push({ kind: 'buffer', buffer, atTime, options, handler })
        if (node.playing) flushPlayerNodeScheduled(g, node, false)
        return true
      }
      case 'scheduleFile:atTime:completionHandler:': {
        const file = g.x(2)
        const atTime = g.x(3)
        const handler = retainGuestBlock(g, g.x(4))
        node.scheduled.push({ kind: 'file', file, atTime, options: 0, handler })
        if (node.playing) flushPlayerNodeScheduled(g, node, false)
        return true
      }
      case 'play':
      case 'playAtTime:':
        node.playing = true
        logAudio(g, 'audio.node.play', { id: node.id })
        flushPlayerNodeScheduled(g, node, false)
        return true
      case 'pause':
        node.playing = false
        emitAudio(g, { type: 'pause', playerId: node.id })
        logAudio(g, 'audio.node.pause', { id: node.id })
        return true
      case 'stop':
        node.playing = false
        emitAudio(g, { type: 'stop', playerId: node.id })
        logAudio(g, 'audio.node.stop', { id: node.id })
        flushPlayerNodeScheduled(g, node, true)
        return true
      case 'isPlaying':
        g.ret(node.playing ? 1 : 0)
        return true
      case 'volume':
        retFloat32(g, node.volume)
        return true
      case 'setVolume:':
        node.volume = clamp(readFloat32(g, 0), 0, 1)
        emitAudio(g, { type: 'volume', playerId: node.id, volume: node.volume })
        return true
      case 'pan':
        retFloat32(g, node.pan)
        return true
      case 'setPan:':
        node.pan = clamp(readFloat32(g, 0), -1, 1)
        emitAudio(g, { type: 'pan', playerId: node.id, pan: node.pan })
        return true
      case 'engine':
        g.ret(node.engine || 0)
        return true
    }
    return false
  }

  if (name === 'AVAudioMixerNode') {
    const rec = g.objects.get(obj)
    if (!rec) return false
    if (!rec.value || typeof rec.value !== 'object') rec.value = { engine: 0, outputVolume: 1.0 }
    const mixer = rec.value
    switch (selector) {
      case 'init':
        g.ret(obj)
        return true
      case 'outputVolume':
      case 'volume':
        retFloat32(g, mixer.outputVolume)
        return true
      case 'setOutputVolume:':
      case 'setVolume:':
        mixer.outputVolume = clamp(readFloat32(g, 0), 0, 1)
        emitAudio(g, { type: 'mixerVolume', volume: mixer.outputVolume })
        logAudio(g, 'audio.mixer.volume', { volume: mixer.outputVolume })
        return true
      case 'engine':
        g.ret(mixer.engine || 0)
        return true
      case 'outputFormatForBus:':
      case 'inputFormatForBus:':
        g.ret(g.object('AVAudioFormat', { sampleRate: 44100, channelCount: 2, interleaved: false, commonFormat: 1 }))
        return true
    }
    return false
  }

  if (name === 'AVAudioOutputNode' || name === 'AVAudioInputNode' || name === 'AVAudioNode') {
    const node = g.objects.get(obj)?.value
    switch (selector) {
      case 'engine':
        g.ret(node?.engine || 0)
        return true
      case 'outputFormatForBus:':
      case 'inputFormatForBus:':
        g.ret(g.object('AVAudioFormat', { sampleRate: 44100, channelCount: 2, interleaved: false, commonFormat: 1 }))
        return true
    }
    return false
  }

  if (name === 'AVAudioFormat') {
    const rec = g.objects.get(obj)
    if (!rec) return false
    switch (selector) {
      case 'initStandardFormatWithSampleRate:channels:': {
        const sampleRate = Number(g.double(0)) || 44100
        const channelCount = Math.max(1, Number(g.x(2)) >>> 0)
        rec.value = { sampleRate, channelCount, interleaved: false, commonFormat: 1 }
        g.ret(obj)
        return true
      }
      case 'initWithCommonFormat:sampleRate:channels:interleaved:': {
        const commonFormat = Number(g.x(2)) || 1
        const sampleRate = Number(g.double(0)) || 44100
        const channelCount = Math.max(1, Number(g.x(3)) >>> 0)
        const interleaved = Boolean(g.x(4))
        rec.value = { sampleRate, channelCount, interleaved, commonFormat }
        g.ret(obj)
        return true
      }
      case 'sampleRate':
        g.double(0, rec.value?.sampleRate ?? 44100)
        return true
      case 'channelCount':
        g.ret(rec.value?.channelCount ?? 2)
        return true
      case 'isInterleaved':
        g.ret(rec.value?.interleaved ? 1 : 0)
        return true
      case 'commonFormat':
        g.ret(rec.value?.commonFormat ?? 1)
        return true
    }
    return false
  }

  if (name === 'AVAudioPCMBuffer') {
    const rec = g.objects.get(obj)
    if (!rec) return false
    switch (selector) {
      case 'initWithPCMFormat:frameCapacity:': {
        const format = g.x(2)
        const frameCapacity = Math.max(0, Number(g.x(3)) >>> 0)
        rec.value = { format, frameCapacity, frameLength: 0, floatChannelDataPtr: 0 }
        g.ret(obj)
        return true
      }
      case 'frameLength':
        g.ret(rec.value?.frameLength ?? 0)
        return true
      case 'setFrameLength:': {
        if (rec.value && typeof rec.value === 'object') {
          const req = Math.max(0, Number(g.x(2)) >>> 0)
          rec.value.frameLength = Math.min(rec.value.frameCapacity, req)
        }
        return true
      }
      case 'frameCapacity':
        g.ret(rec.value?.frameCapacity ?? 0)
        return true
      case 'format':
        g.ret(rec.value?.format || 0)
        return true
      case 'stride':
        g.ret(1)
        return true
      case 'floatChannelData': {
        const buf = rec.value
        if (!buf) { g.ret(0); return true }
        if (!buf.floatChannelDataPtr) {
          const fmt = buf.format ? g.objects.get(buf.format)?.value : null
          const channels = Math.max(1, Math.min(8, fmt?.channelCount ?? 2))
          const frames = Math.min(buf.frameCapacity, 262144)
          const table = g.alloc(channels * 8)
          for (let c = 0; c < channels; c++) {
            const chPtr = g.alloc(Math.max(4, frames * 4))
            g.put(table + c * 8, chPtr)
          }
          buf.floatChannelDataPtr = table
        }
        g.ret(buf.floatChannelDataPtr)
        return true
      }
    }
    return false
  }

  if (name === 'AVAudioFile') {
    const rec = g.objects.get(obj)
    if (!rec) return false
    switch (selector) {
      case 'initForReading:error:':
      case 'initForReading:commonFormat:interleaved:error:': {
        const urlPtr = g.x(2)
        const errPtr = selector === 'initForReading:error:' ? g.x(3) : g.x(5)
        const resolved = resolveAudioBytes(g, urlPtr)
        if (!resolved) {
          setAudioError(g, errPtr, -43, 'NSOSStatusErrorDomain', 'Audio file not found')
          g.ret(0)
          return true
        }
        const wav = parseWavHeader(resolved.bytes)
        const sampleRate = wav ? wav.sampleRate : 44100
        const channelCount = wav ? wav.numChannels : 2
        const length = wav ? wav.frameLength : Math.floor(resolved.bytes.byteLength / 4)
        const duration = wav ? wav.duration : (sampleRate > 0 ? length / sampleRate : 0)
        const processingFormat = g.object('AVAudioFormat', {
          sampleRate,
          channelCount,
          interleaved: false,
          commonFormat: 1,
        })
        rec.value = {
          url: resolved.url,
          data: resolved.bytes,
          processingFormat,
          fileFormat: processingFormat,
          length,
          framePosition: 0,
          duration,
        }
        g.ret(obj)
        return true
      }
      case 'processingFormat':
      case 'fileFormat':
        g.ret(rec.value?.processingFormat || 0)
        return true
      case 'length':
        g.ret(rec.value?.length ?? 0)
        return true
      case 'framePosition':
        g.ret(rec.value?.framePosition ?? 0)
        return true
      case 'setFramePosition:':
        if (rec.value) rec.value.framePosition = Math.max(0, Number(g.x(2)) || 0)
        return true
      case 'url':
        g.ret(rec.value?.url ? g.object('NSURL', rec.value.url) : 0)
        return true
    }
    return false
  }

  return false
}

// ============================================================================
// AVSpeechSynthesizer & AVSpeechUtterance
// ============================================================================

function makeUtteranceValue(str) {
  return {
    speechString: typeof str === 'string' ? str : '',
    rate: 0.5,
    pitchMultiplier: 1.0,
    volume: 1.0,
    preUtteranceDelay: 0.0,
    postUtteranceDelay: 0.0,
    voice: 0,
  }
}

function ensureSynthesizer(g, obj) {
  const rec = g.objects.get(obj)
  if (!rec) return null
  if (!rec.value || typeof rec.value !== 'object') {
    const st = ensureAudioState(g)
    const synth = {
      id: st.nextId++,
      obj,
      speaking: false,
      paused: false,
      delegate: 0,
      currentUtterance: 0,
    }
    rec.value = synth
    st.synthesizers.add(synth)
  }
  return rec.value
}

function speechMessage(g, obj, name, selector) {
  if (name === 'AVSpeechSynthesisVoice') {
    if (selector === 'voiceWithLanguage:' || selector === 'voiceWithIdentifier:') {
      const str = unwrapString(g, g.x(2))
      g.ret(g.object('AVSpeechSynthesisVoice', { language: str || 'en-US', identifier: str || 'en-US' }))
      return true
    }
    if (selector === 'speechVoices') {
      g.ret(g.object('NSArray', []))
      return true
    }
    const voice = g.objects.get(obj)?.value
    if (selector === 'language') {
      g.ret(g.object('NSString', voice?.language ?? 'en-US'))
      return true
    }
    if (selector === 'identifier') {
      g.ret(g.object('NSString', voice?.identifier ?? 'en-US'))
      return true
    }
    return false
  }

  if (name === 'AVSpeechUtterance') {
    if (selector === 'speechUtteranceWithString:') {
      const str = unwrapString(g, g.x(2))
      g.ret(g.object('AVSpeechUtterance', makeUtteranceValue(str)))
      return true
    }
    const rec = g.objects.get(obj)
    if (!rec) return false
    if (selector === 'initWithString:') {
      rec.value = makeUtteranceValue(unwrapString(g, g.x(2)))
      g.ret(obj)
      return true
    }
    if (!rec.value || typeof rec.value !== 'object') rec.value = makeUtteranceValue('')
    const utt = rec.value
    switch (selector) {
      case 'speechString':
        g.ret(g.object('NSString', utt.speechString))
        return true
      case 'rate':
        retFloat32(g, utt.rate)
        return true
      case 'setRate:':
        utt.rate = clamp(readFloat32(g, 0), 0.0, 1.0)
        return true
      case 'pitchMultiplier':
        retFloat32(g, utt.pitchMultiplier)
        return true
      case 'setPitchMultiplier:':
        utt.pitchMultiplier = clamp(readFloat32(g, 0), 0.5, 2.0)
        return true
      case 'volume':
        retFloat32(g, utt.volume)
        return true
      case 'setVolume:':
        utt.volume = clamp(readFloat32(g, 0), 0.0, 1.0)
        return true
      case 'preUtteranceDelay':
        g.double(0, utt.preUtteranceDelay)
        return true
      case 'setPreUtteranceDelay:':
        utt.preUtteranceDelay = Math.max(0, Number(g.double(0)) || 0)
        return true
      case 'postUtteranceDelay':
        g.double(0, utt.postUtteranceDelay)
        return true
      case 'setPostUtteranceDelay:':
        utt.postUtteranceDelay = Math.max(0, Number(g.double(0)) || 0)
        return true
      case 'voice':
        g.ret(utt.voice || 0)
        return true
      case 'setVoice:':
        utt.voice = g.x(2)
        return true
    }
    return false
  }

  if (name === 'AVSpeechSynthesizer') {
    if (selector === 'init') {
      ensureSynthesizer(g, obj)
      g.ret(obj)
      return true
    }
    const synth = ensureSynthesizer(g, obj)
    if (!synth) return false
    switch (selector) {
      case 'speakUtterance:': {
        const uttPtr = g.x(2)
        const utt = uttPtr ? g.objects.get(uttPtr)?.value : null
        synth.speaking = true
        synth.paused = false
        synth.currentUtterance = uttPtr
        emitAudio(g, {
          type: 'speech',
          action: 'speak',
          synthesizerId: synth.id,
          text: utt?.speechString ?? '',
          rate: utt?.rate ?? 0.5,
          pitch: utt?.pitchMultiplier ?? 1.0,
          volume: utt?.volume ?? 1.0,
        })
        logAudio(g, 'audio.speech.speak', {
          id: synth.id,
          length: (utt?.speechString ?? '').length,
        })
        if (synth.delegate && uttPtr) {
          const delegate = synth.delegate
          g.workQueue.push(() =>
            invokeDelegate(g, delegate, 'speechSynthesizer:didStartSpeechUtterance:', obj, uttPtr),
          )
        }
        return true
      }
      case 'stopSpeakingAtBoundary:': {
        const boundary = g.x(2)
        const wasActive = synth.speaking || synth.paused
        const prevUtt = synth.currentUtterance
        synth.speaking = false
        synth.paused = false
        synth.currentUtterance = 0
        emitAudio(g, {
          type: 'speech',
          action: 'stop',
          synthesizerId: synth.id,
          boundary,
        })
        logAudio(g, 'audio.speech.stop', { id: synth.id })
        if (wasActive && synth.delegate && prevUtt) {
          const delegate = synth.delegate
          g.workQueue.push(() =>
            invokeDelegate(g, delegate, 'speechSynthesizer:didCancelSpeechUtterance:', obj, prevUtt),
          )
        }
        g.ret(wasActive ? 1 : 0)
        return true
      }
      case 'pauseSpeakingAtBoundary:': {
        const boundary = g.x(2)
        if (!synth.speaking || synth.paused) {
          g.ret(0)
          return true
        }
        synth.paused = true
        emitAudio(g, {
          type: 'speech',
          action: 'pause',
          synthesizerId: synth.id,
          boundary,
        })
        logAudio(g, 'audio.speech.pause', { id: synth.id })
        if (synth.delegate && synth.currentUtterance) {
          const delegate = synth.delegate
          const uttPtr = synth.currentUtterance
          g.workQueue.push(() =>
            invokeDelegate(g, delegate, 'speechSynthesizer:didPauseSpeechUtterance:', obj, uttPtr),
          )
        }
        g.ret(1)
        return true
      }
      case 'continueSpeaking': {
        if (!synth.paused) {
          g.ret(0)
          return true
        }
        synth.paused = false
        synth.speaking = true
        emitAudio(g, {
          type: 'speech',
          action: 'continue',
          synthesizerId: synth.id,
        })
        logAudio(g, 'audio.speech.continue', { id: synth.id })
        if (synth.delegate && synth.currentUtterance) {
          const delegate = synth.delegate
          const uttPtr = synth.currentUtterance
          g.workQueue.push(() =>
            invokeDelegate(g, delegate, 'speechSynthesizer:didContinueSpeechUtterance:', obj, uttPtr),
          )
        }
        g.ret(1)
        return true
      }
      case 'isSpeaking':
        g.ret(synth.speaking ? 1 : 0)
        return true
      case 'isPaused':
        g.ret(synth.paused ? 1 : 0)
        return true
      case 'delegate':
        g.ret(synth.delegate || 0)
        return true
      case 'setDelegate:':
        synth.delegate = g.x(2)
        return true
    }
    return false
  }

  return false
}

// ============================================================================
// CoreHaptics
// ============================================================================

function ensureHapticEngine(g, obj) {
  const rec = g.objects.get(obj)
  if (!rec) return null
  if (!rec.value || typeof rec.value !== 'object') {
    const st = ensureAudioState(g)
    const engine = {
      id: st.nextId++,
      obj,
      running: false,
      muted: false,
      stoppedHandler: 0,
      resetHandler: 0,
    }
    rec.value = engine
    st.hapticEngines.add(engine)
  }
  return rec.value
}

function unwrapArray(g, ptr) {
  if (!ptr) return []
  const arr = g.objects.get(ptr)?.value
  return Array.isArray(arr) ? arr : []
}

function extractPatternSummary(events) {
  let intensity = 0.7
  let sharpness = 0.5
  let foundIntensity = false
  let foundSharpness = false
  for (const ev of events) {
    for (const p of ev.parameters ?? []) {
      const id = String(p.parameterID || '').toLowerCase()
      if (!foundIntensity && id.includes('intensity')) {
        intensity = clamp(p.value, 0, 1)
        foundIntensity = true
      } else if (!foundSharpness && id.includes('sharpness')) {
        sharpness = clamp(p.value, 0, 1)
        foundSharpness = true
      }
    }
  }
  return { intensity, sharpness }
}

function hapticsMessage(g, obj, name, selector) {
  if (name === 'CHHapticDeviceCapability') {
    const cap = g.objects.get(obj)?.value
    if (selector === 'supportsHaptics') {
      g.ret(cap?.supportsHaptics === false ? 0 : 1)
      return true
    }
    if (selector === 'supportsAudio') {
      g.ret(cap?.supportsAudio === false ? 0 : 1)
      return true
    }
    return false
  }

  if (name === 'CHHapticEngine') {
    if (selector === 'capabilitiesForHardware') {
      const supportsHaptics = g.options?.supportsHaptics !== false
      const cap = g.sharedObject('CHHapticDeviceCapability', { supportsHaptics, supportsAudio: true })
      const rec = g.objects.get(cap)
      if (rec) rec.value = { supportsHaptics, supportsAudio: true }
      g.ret(cap)
      return true
    }
    if (selector === 'initAndReturnError:' || selector === 'init') {
      const engine = ensureHapticEngine(g, obj)
      logAudio(g, 'audio.haptics.init', { id: engine?.id ?? 0 })
      g.ret(obj)
      return true
    }
    const engine = ensureHapticEngine(g, obj)
    if (!engine) return false
    switch (selector) {
      case 'startAndReturnError:':
        engine.running = true
        logAudio(g, 'audio.haptics.start', { id: engine.id })
        g.ret(1)
        return true
      case 'startWithCompletionHandler:': {
        const handler = retainGuestBlock(g, g.x(2))
        engine.running = true
        logAudio(g, 'audio.haptics.start', { id: engine.id })
        if (handler) g.workQueue.push(() => invokeGuestBlock(g, handler, 0))
        return true
      }
      case 'stopWithCompletionHandler:': {
        const handler = retainGuestBlock(g, g.x(2))
        engine.running = false
        logAudio(g, 'audio.haptics.stop', { id: engine.id })
        if (handler) g.workQueue.push(() => invokeGuestBlock(g, handler, 0))
        return true
      }
      case 'makePlayerWithPattern:error:':
      case 'createPlayerWithPattern:error:':
      case 'createAdvancedPlayerWithPattern:error:': {
        const patternPtr = g.x(2)
        const errPtr = g.x(3)
        const patternData = patternPtr ? g.objects.get(patternPtr)?.value : null
        if (!patternData || !Array.isArray(patternData.events)) {
          setAudioError(g, errPtr, -4809, 'com.apple.CoreHaptics', 'Invalid haptic pattern')
          g.ret(0)
          return true
        }
        const st = ensureAudioState(g)
        const clsName = selector === 'createAdvancedPlayerWithPattern:error:'
          ? 'CHHapticAdvancedPatternPlayer'
          : 'CHHapticPatternPlayer'
        const player = g.object(clsName, {
          id: st.nextId++,
          engine: obj,
          pattern: patternPtr,
          patternData,
          playing: false,
        })
        g.ret(player)
        return true
      }
      case 'isMutedForHaptics':
        g.ret(engine.muted ? 1 : 0)
        return true
      case 'setIsMutedForHaptics:':
        engine.muted = Boolean(g.x(2))
        return true
      case 'stoppedHandler':
        g.ret(engine.stoppedHandler || 0)
        return true
      case 'setStoppedHandler:':
        engine.stoppedHandler = retainGuestBlock(g, g.x(2))
        return true
      case 'resetHandler':
        g.ret(engine.resetHandler || 0)
        return true
      case 'setResetHandler:':
        engine.resetHandler = retainGuestBlock(g, g.x(2))
        return true
      case 'notifyWhenPlayersFinished:': {
        const handler = retainGuestBlock(g, g.x(2))
        if (handler) g.workQueue.push(() => invokeGuestBlock(g, handler, 0))
        return true
      }
    }
    return false
  }

  if (name === 'CHHapticEventParameter') {
    const rec = g.objects.get(obj)
    if (!rec) return false
    switch (selector) {
      case 'initWithParameterID:value:': {
        const parameterID = unwrapString(g, g.x(2))
        const value = readFloat32(g, 0)
        rec.value = { parameterID, value }
        g.ret(obj)
        return true
      }
      case 'parameterID':
        g.ret(g.object('NSString', rec.value?.parameterID ?? ''))
        return true
      case 'value':
        retFloat32(g, rec.value?.value ?? 0)
        return true
      case 'setValue:':
        if (rec.value) rec.value.value = readFloat32(g, 0)
        return true
    }
    return false
  }

  if (name === 'CHHapticEvent') {
    const rec = g.objects.get(obj)
    if (!rec) return false
    switch (selector) {
      case 'initWithEventType:parameters:relativeTime:':
      case 'initWithEventType:parameters:relativeTime:duration:': {
        const type = unwrapString(g, g.x(2)) || 'HapticTransient'
        const rawParams = unwrapArray(g, g.x(3))
        const parameters = rawParams
          .map(p => (typeof p === 'number' ? g.objects.get(p)?.value : p))
          .filter(p => p && typeof p === 'object')
          .map(p => ({ parameterID: String(p.parameterID ?? ''), value: Number(p.value) || 0 }))
        const relativeTime = Math.max(0, Number(g.double(0)) || 0)
        const duration = selector === 'initWithEventType:parameters:relativeTime:duration:'
          ? Math.max(0, Number(g.double(1)) || 0)
          : 0
        rec.value = { type, parameters, rawParamPtrs: rawParams.slice(), relativeTime, duration }
        g.ret(obj)
        return true
      }
      case 'type':
        g.ret(g.object('NSString', rec.value?.type ?? 'HapticTransient'))
        return true
      case 'relativeTime':
        g.double(0, rec.value?.relativeTime ?? 0)
        return true
      case 'setRelativeTime:':
        if (rec.value) rec.value.relativeTime = Math.max(0, Number(g.double(0)) || 0)
        return true
      case 'duration':
        g.double(0, rec.value?.duration ?? 0)
        return true
      case 'setDuration:':
        if (rec.value) rec.value.duration = Math.max(0, Number(g.double(0)) || 0)
        return true
      case 'eventParameters':
        g.ret(g.object('NSArray', rec.value?.rawParamPtrs ?? []))
        return true
    }
    return false
  }

  if (name === 'CHHapticPattern') {
    const rec = g.objects.get(obj)
    if (!rec) return false
    switch (selector) {
      case 'initWithEvents:parameters:error:': {
        const rawEvents = unwrapArray(g, g.x(2))
        const rawParams = unwrapArray(g, g.x(3))
        const events = rawEvents
          .map(e => (typeof e === 'number' ? g.objects.get(e)?.value : e))
          .filter(e => e && typeof e === 'object')
          .map(e => ({
            type: String(e.type ?? 'HapticTransient'),
            relativeTime: Number(e.relativeTime) || 0,
            duration: Number(e.duration) || 0,
            parameters: Array.isArray(e.parameters) ? e.parameters.map(p => ({ ...p })) : [],
          }))
        const duration = events.reduce((max, ev) => Math.max(max, ev.relativeTime + ev.duration), 0)
        rec.value = { events, parameters: rawParams.slice(), duration }
        g.ret(obj)
        return true
      }
      case 'duration':
        g.double(0, rec.value?.duration ?? 0)
        return true
    }
    return false
  }

  if (name === 'CHHapticPatternPlayer' || name === 'CHHapticAdvancedPatternPlayer') {
    const player = g.objects.get(obj)?.value
    if (!player || typeof player !== 'object') return false
    switch (selector) {
      case 'startAtTime:error:': {
        const atTime = Math.max(0, Number(g.double(0)) || 0)
        player.playing = true
        const events = player.patternData?.events ?? []
        const duration = player.patternData?.duration ?? 0
        const { intensity, sharpness } = extractPatternSummary(events)
        emitAudio(g, {
          type: 'haptic',
          style: 'pattern',
          playerId: player.id,
          atTime,
          intensity,
          sharpness,
          duration,
          events: events.map(e => ({
            type: e.type,
            relativeTime: e.relativeTime,
            duration: e.duration,
            parameters: e.parameters.map(p => ({ ...p })),
          })),
        })
        logAudio(g, 'audio.haptics.play', {
          id: player.id,
          events: events.length,
          duration,
        })
        g.ret(1)
        return true
      }
      case 'stopAtTime:error:': {
        const atTime = Math.max(0, Number(g.double(0)) || 0)
        player.playing = false
        emitAudio(g, { type: 'hapticStop', playerId: player.id, atTime })
        logAudio(g, 'audio.haptics.stop', { id: player.id })
        g.ret(1)
        return true
      }
      case 'cancelAndReturnError:':
        player.playing = false
        emitAudio(g, { type: 'hapticStop', playerId: player.id, atTime: 0 })
        g.ret(1)
        return true
    }
    return false
  }

  return false
}

// ============================================================================
// AudioToolbox System Sounds (C imports)
// ============================================================================

function playSystemSound(g, soundId, alert, completionBlock) {
  const st = ensureAudioState(g)
  const custom = st.systemSounds.get(soundId)
  const kind = SYSTEM_SOUND_KINDS[soundId]
  const hapticStyle = HAPTIC_SYSTEM_SOUND_STYLES[soundId]

  if (hapticStyle) {
    emitAudio(g, {
      type: 'haptic',
      style: hapticStyle,
      soundId,
    })
  } else {
    emitAudio(g, {
      type: 'systemSound',
      soundId,
      kind: kind ?? (custom ? 'custom' : 'default'),
      alert: Boolean(alert),
      ...(custom ? { url: custom.url || undefined, data: custom.data.slice() } : {}),
    })
  }
  logAudio(g, 'audio.systemSound.play', {
    soundId,
    kind: kind ?? (custom ? 'custom' : 'default'),
    alert: Boolean(alert),
  })
  if (completionBlock) {
    const retained = retainGuestBlock(g, completionBlock)
    if (retained) g.workQueue.push(() => invokeGuestBlock(g, retained))
  }
}

export function audioImport(g, name) {
  switch (name) {
    case '_AudioServicesCreateSystemSoundID': {
      const urlPtr = g.x(0)
      const outPtr = g.x(1)
      if (!urlPtr || !outPtr) {
        g.ret(OS_STATUS_PARAM)
        return true
      }
      const resolved = resolveAudioBytes(g, urlPtr)
      if (!resolved) {
        g.ret(OS_STATUS_UNSPECIFIED)
        return true
      }
      const st = ensureAudioState(g)
      const soundId = st.nextSystemSoundId++
      st.systemSounds.set(soundId, { id: soundId, url: resolved.url, data: resolved.bytes })
      g.put32(outPtr, soundId)
      logAudio(g, 'audio.systemSound.create', { soundId, url: resolved.url })
      g.ret(OS_STATUS_OK)
      return true
    }
    case '_AudioServicesDisposeSystemSoundID': {
      const soundId = Number(g.x(0)) >>> 0
      const st = ensureAudioState(g)
      st.systemSounds.delete(soundId)
      logAudio(g, 'audio.systemSound.dispose', { soundId })
      g.ret(OS_STATUS_OK)
      return true
    }
    case '_AudioServicesPlaySystemSound': {
      const soundId = Number(g.x(0)) >>> 0
      playSystemSound(g, soundId, false, 0)
      return true
    }
    case '_AudioServicesPlayAlertSound': {
      const soundId = Number(g.x(0)) >>> 0
      playSystemSound(g, soundId, true, 0)
      return true
    }
    case '_AudioServicesPlaySystemSoundWithCompletion': {
      const soundId = Number(g.x(0)) >>> 0
      const block = g.x(1)
      playSystemSound(g, soundId, false, block)
      return true
    }
    case '_AudioServicesPlayAlertSoundWithCompletion': {
      const soundId = Number(g.x(0)) >>> 0
      const block = g.x(1)
      playSystemSound(g, soundId, true, block)
      return true
    }
    case '_AudioServicesAddSystemSoundCompletion':
    case '_AudioServicesRemoveSystemSoundCompletion':
      g.ret(OS_STATUS_OK)
      return true
  }
  return false
}

// ============================================================================
// Public Dispatch & Cleanup
// ============================================================================

export function audioMessage(g, obj, nameOrSelector, maybeSelector) {
  let name
  let selector
  if (maybeSelector !== undefined) {
    name = nameOrSelector
    selector = maybeSelector
  } else {
    selector = nameOrSelector
    name = g.objName(obj)
  }
  if (!isAudioClass(name)) return false
  if (name === 'AVAudioPlayer') return audioPlayerMessage(g, obj, selector)
  if (
    name === 'AVAudioEngine' ||
    name === 'AVAudioPlayerNode' ||
    name === 'AVAudioMixerNode' ||
    name === 'AVAudioOutputNode' ||
    name === 'AVAudioInputNode' ||
    name === 'AVAudioNode' ||
    name === 'AVAudioFormat' ||
    name === 'AVAudioPCMBuffer' ||
    name === 'AVAudioFile'
  ) {
    return audioEngineMessage(g, obj, name, selector)
  }
  if (
    name === 'AVSpeechSynthesizer' ||
    name === 'AVSpeechUtterance' ||
    name === 'AVSpeechSynthesisVoice'
  ) {
    return speechMessage(g, obj, name, selector)
  }
  return hapticsMessage(g, obj, name, selector)
}

export function cleanupAudio(g) {
  const st = g?._audio
  if (!st) return
  for (const player of st.players.values()) {
    if (player.playing) {
      player.playing = false
      emitAudio(g, { type: 'stop', playerId: player.id })
    }
  }
  st.players.clear()
  for (const node of st.playerNodes) {
    if (node.playing) {
      node.playing = false
      emitAudio(g, { type: 'stop', playerId: node.id })
    }
    node.scheduled.length = 0
  }
  st.playerNodes.clear()
  for (const engine of st.engines) {
    if (engine.running) {
      engine.running = false
      emitAudio(g, { type: 'engineStop', engineId: engine.id })
    }
  }
  st.engines.clear()
  for (const synth of st.synthesizers) {
    if (synth.speaking || synth.paused) {
      synth.speaking = false
      synth.paused = false
      emitAudio(g, { type: 'speech', action: 'stop', synthesizerId: synth.id })
    }
  }
  st.synthesizers.clear()
  for (const hapticEngine of st.hapticEngines) {
    hapticEngine.running = false
  }
  st.hapticEngines.clear()
  st.systemSounds.clear()
  delete g._audio
}
