import { oilRefs } from '../runtime/oil-refs.mjs'
import makeAudioHost from '../runtime/wasm/audiohost.mjs'

export interface HapticEventParameterSpec {
  parameterID: string
  value: number
}

export interface HapticEventSpec {
  type: string
  relativeTime: number
  duration: number
  parameters?: ReadonlyArray<HapticEventParameterSpec>
}

export type AudioCommand =
  | {
      type: 'prepare'
      playerId: number
      url?: string
      data?: Uint8Array | string
      cacheKey?: string
    }
  | {
      type: 'play'
      playerId: number
      url?: string
      data?: Uint8Array | string
      cacheKey?: string
      volume?: number
      pan?: number
      rate?: number
      loops?: number
      offset?: number
      atTime?: number
      duration?: number
    }
  | {
      type: 'playBuffer'
      playerId: number
      sampleRate: number
      channels: ReadonlyArray<Float32Array | ArrayLike<number>>
      frameLength?: number
      volume?: number
      pan?: number
      loops?: number
      atTime?: number
      options?: number
    }
  | { type: 'pause'; playerId: number }
  | { type: 'stop'; playerId: number }
  | { type: 'volume'; playerId: number; volume: number; fadeDuration?: number }
  | { type: 'pan'; playerId: number; pan: number }
  | { type: 'rate'; playerId: number; rate: number }
  | { type: 'mixerVolume'; volume: number }
  | { type: 'engineStart'; engineId: number }
  | { type: 'enginePause'; engineId: number }
  | { type: 'engineStop'; engineId: number }
  | {
      type: 'systemSound'
      soundId: number
      kind?: string
      alert?: boolean
      url?: string
      data?: Uint8Array | string
    }
  | {
      type: 'haptic'
      style: string
      soundId?: number
      playerId?: number
      atTime?: number
      intensity?: number
      sharpness?: number
      duration?: number
      events?: ReadonlyArray<HapticEventSpec>
    }
  | { type: 'hapticStop'; playerId: number; atTime?: number }
  | {
      type: 'speech'
      action: 'speak' | 'stop' | 'pause' | 'continue'
      synthesizerId: number
      text?: string
      rate?: number
      pitch?: number
      volume?: number
      boundary?: number
      language?: string
    }

export type HapticAudioCommand = Extract<AudioCommand, { type: 'haptic' }>

export type SpeechEvent =
  | { type: 'end'; synthesizerId: number }
  | { type: 'cancel'; synthesizerId: number }
  | { type: 'boundary'; synthesizerId: number; charIndex: number; charLength: number }

export interface IOSAudioHostOptions {
  createAudioContext?: () => AudioContext | null
  onEnded?: (playerId: number, success: boolean) => void
  onHaptic?: (event: HapticAudioCommand) => void
  onSpeechEvent?: (event: SpeechEvent) => void
  vibrate?: (pattern: number | number[]) => boolean | void
  muted?: boolean
  maxCacheEntries?: number
}

interface HostState {
  muted: boolean
  disposed: boolean
  ctx?: AudioContext | null
  cache: Map<string, AudioBuffer>
  players: Map<number, unknown>
}
interface DecodeRequest {
  result?: AudioBuffer | Promise<AudioBuffer | null>
}

function createContext(options: IOSAudioHostOptions): AudioContext | null {
  if (options.createAudioContext) return options.createAudioContext()
  const legacy = globalThis as typeof globalThis & { webkitAudioContext?: typeof AudioContext }
  const Ctor = globalThis.AudioContext ?? legacy.webkitAudioContext
  if (typeof Ctor !== 'function') return null
  try { return new Ctor() } catch { return null }
}

async function decode(ctx: AudioContext, data: Uint8Array): Promise<AudioBuffer | null> {
  // WebAudio may detach the input during decode.
  try { return await ctx.decodeAudioData(data.slice().buffer) } catch { return null }
}

function quiet(node: AudioNode | AudioBufferSourceNode | undefined, method: 'stop' | 'disconnect') {
  try {
    if (method === 'stop') (node as AudioBufferSourceNode).stop()
    else node?.disconnect()
  } catch { /* The context or source may already have stopped. */ }
}

// The Wasm instance is shared across hosts. Only ordinary objects cross an
// asynchronous boundary. A native callback always enters a fresh Oil frame.
const { refs, pin, call, value, access, methods } = oilRefs()
const oil = makeAudioHost({
  ...access, ...methods,
  mark: () => refs.length,
  reset: (saved: number) => { refs.length = saved },
  is_function: (i: number) => typeof refs[i] === 'function',
  is_number: (i: number) => typeof refs[i] === 'number',
  is_bytes: (i: number) => refs[i] instanceof Uint8Array,
  byte_at: (i: number, offset: number) => refs[i][offset],
  oldest: (i: number) => pin(refs[i].keys().next().value),
  float_bits(i: number): bigint {
    floats[0] = Number(refs[i])
    return oil.cells[0]
  },
  float_ref: (): number => pin(floats[0]),
  create_context: (i: number) => pin(createContext(refs[i])),
  decode: (ctx: number, data: number) => pin(decode(refs[ctx], refs[data])),
  create_audio_buffer(ctxRef: number, channelsRef: number, rateRef: number, lengthRef: number) {
    const ctx: AudioContext | undefined = refs[ctxRef]
    const channels: ReadonlyArray<ArrayLike<number>> | undefined = refs[channelsRef]
    const sampleRate = Number(refs[rateRef]) || 44100
    const numChannels = Array.isArray(channels) ? channels.length : 0
    const frameLength = Number(refs[lengthRef]) || (numChannels > 0 ? channels![0]?.length || 0 : 0)
    if (!ctx || typeof ctx.createBuffer !== 'function' || numChannels <= 0 || frameLength <= 0) return 0
    const audioBuf = ctx.createBuffer(numChannels, frameLength, sampleRate)
    for (let c = 0; c < numChannels; c++) {
      const src = channels![c]
      const samples = new Float32Array(frameLength)
      if (src) {
        const n = Math.min(frameLength, src.length)
        for (let f = 0; f < n; f++) samples[f] = src[f]
      }
      if (typeof audioBuf.copyToChannel === 'function') audioBuf.copyToChannel(samples, c)
      else if (typeof audioBuf.getChannelData === 'function') audioBuf.getChannelData(c).set(samples)
    }
    return pin(audioBuf)
  },
  base64(i: number) {
    try { return pin(Uint8Array.from(atob(refs[i]), ch => ch.charCodeAt(0))) } catch { return 0 }
  },
  quiet: (node: number, method: 'stop' | 'disconnect') => quiet(refs[node], method),
  ended_callback(st: number, p: number, src: number): number {
    const state = refs[st], player = refs[p], source = refs[src]
    return pin(() => call(oil.ended, state, player, source))
  },
  tone_ended(osc: number, env: number) {
    const oscillator = refs[osc], envelope = refs[env]
    return pin(() => {
      quiet(oscillator, 'disconnect')
      quiet(envelope, 'disconnect')
    })
  },
  vibrate(i: number, pattern: number) {
    try {
      const options: IOSAudioHostOptions = refs[i]
      if (options.vibrate) options.vibrate(refs[pattern])
      else globalThis.navigator?.vibrate?.(refs[pattern])
    } catch { /* The Vibration API may be blocked or absent. */ }
  },
  speech_control(action: 'cancel' | 'pause' | 'resume') {
    try { globalThis.speechSynthesis?.[action]() } catch { /* Speech is optional. */ }
  },
  speak(optionsRef: number, synthIdRef: number, text: number, rate: number, pitch: number, volume: number, languageRef: number) {
    try {
      if (!globalThis.speechSynthesis || typeof globalThis.SpeechSynthesisUtterance !== 'function') return
      const options: IOSAudioHostOptions = refs[optionsRef] ?? {}
      const synthesizerId = Number(refs[synthIdRef]) || 0
      const utterance = new globalThis.SpeechSynthesisUtterance(refs[text])
      utterance.rate = refs[rate]
      utterance.pitch = refs[pitch]
      utterance.volume = refs[volume]
      const language = refs[languageRef]
      if (typeof language === 'string' && language.length > 0) {
        utterance.lang = language
        const voices = globalThis.speechSynthesis.getVoices?.()
        if (Array.isArray(voices)) {
          const match = voices.find(v => v.lang?.toLowerCase() === language.toLowerCase())
          if (match) utterance.voice = match
        }
      }
      const onSpeechEvent = options.onSpeechEvent
      let done = false
      const attach = (prop: string, fn: (...args: any[]) => void) => {
        if (prop in utterance) (utterance as unknown as Record<string, unknown>)[prop] = fn
        else Object.defineProperty(utterance, prop, { value: fn, writable: true, configurable: true, enumerable: false })
      }
      attach('onend', () => {
        if (done) return
        done = true
        onSpeechEvent?.({ type: 'end', synthesizerId })
      })
      attach('oncancel', () => {
        if (done) return
        done = true
        onSpeechEvent?.({ type: 'cancel', synthesizerId })
      })
      attach('onerror', (ev?: { error?: string }) => {
        if (done) return
        done = true
        const cancelled = ev?.error === 'canceled' || ev?.error === 'interrupted'
        onSpeechEvent?.({ type: cancelled ? 'cancel' : 'end', synthesizerId })
      })
      attach('onboundary', (ev?: { charIndex?: number; charLength?: number }) => {
        if (done) return
        onSpeechEvent?.({
          type: 'boundary',
          synthesizerId,
          charIndex: Number(ev?.charIndex) || 0,
          charLength: Number(ev?.charLength) || 0,
        })
      })
      globalThis.speechSynthesis.speak(utterance)
    } catch { /* Some sandboxed browsers expose a disabled speech API. */ }
  },
})
const floats = new Float64Array(oil.cells.buffer, oil.cells.byteOffset, 1)

export class IOSAudioHost {
  private readonly state: HostState

  constructor(options: IOSAudioHostOptions = {}) {
    this.state = value(oil.create, options)
  }

  get muted(): boolean { return this.state.muted }
  set muted(value: boolean) { this.setMuted(value) }
  get isUnlocked(): boolean { return this.state.ctx?.state === 'running' }
  get isDisposed(): boolean { return this.state.disposed }
  get cachedBufferCount(): number { return this.state.cache.size }
  get activePlayerCount(): number { return this.state.players.size }

  setMuted(muted: boolean): void { call(oil.mute, this.state, muted) }
  toggleMuted(): boolean {
    this.setMuted(!this.muted)
    return this.muted
  }

  async unlock(): Promise<boolean> {
    const ctx: AudioContext | undefined = value(oil.context, this.state)
    if (!ctx) return false
    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      try { await ctx.resume() } catch { return false }
    }
    return true
  }

  async handle(cmd: AudioCommand): Promise<void> {
    const request: DecodeRequest | undefined = value(oil.handle, this.state, cmd)
    if (request) call(oil.decoded, this.state, request, await request.result)
  }

  async dispose(): Promise<void> {
    const ctx: AudioContext | undefined = value(oil.dispose, this.state)
    try { await ctx?.close?.() } catch { /* Best-effort teardown. */ }
  }
}
