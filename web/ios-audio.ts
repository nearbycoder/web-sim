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
    }

export type HapticAudioCommand = Extract<AudioCommand, { type: 'haptic' }>

export interface IOSAudioHostOptions {
  createAudioContext?: () => AudioContext | null
  onEnded?: (playerId: number, success: boolean) => void
  onHaptic?: (event: HapticAudioCommand) => void
  vibrate?: (pattern: number | number[]) => boolean | void
  muted?: boolean
  maxCacheEntries?: number
}

interface ActivePlayer {
  playerId: number
  buffer: AudioBuffer
  source: AudioBufferSourceNode | null
  panner: StereoPannerNode | null
  gain: GainNode
  volume: number
  pan: number
  rate: number
  loops: number
  remainingLoops: number
  startedAt: number
  pausedOffset: number
  paused: boolean
  stopped: boolean
}

interface ToneStep {
  freq: number
  endFreq?: number
  delay: number
  duration: number
  gain: number
  wave: OscillatorType
}

const DEFAULT_MAX_CACHE = 64

function clamp(value: number, lo: number, hi: number): number {
  if (!Number.isFinite(value)) return lo
  return value < lo ? lo : value > hi ? hi : value
}

function decodeBase64ToBytes(input: string): Uint8Array {
  const comma = input.indexOf(',')
  const raw = input.startsWith('data:') && comma >= 0 ? input.slice(comma + 1) : input
  const binary = atob(raw.trim())
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

function toAudioBytes(data: Uint8Array | string | undefined): Uint8Array | null {
  if (!data) return null
  if (data instanceof Uint8Array) return data.byteLength > 0 ? data : null
  if (typeof data === 'string' && data.length > 0) {
    try {
      const decoded = decodeBase64ToBytes(data)
      return decoded.byteLength > 0 ? decoded : null
    } catch {
      return null
    }
  }
  return null
}

function fingerprintBytes(bytes: Uint8Array): string {
  let hash = 0x811c9dc5
  const len = bytes.byteLength
  const stride = len > 4096 ? Math.floor(len / 512) : 1
  for (let i = 0; i < len; i += stride) {
    hash ^= bytes[i]
    hash = Math.imul(hash, 0x01000193)
  }
  return `buf:${len}:${(hash >>> 0).toString(16)}`
}

function resolveDefaultAudioContext(): AudioContext | null {
  const g = globalThis as unknown as {
    AudioContext?: new () => AudioContext
    webkitAudioContext?: new () => AudioContext
  }
  const Ctor = g.AudioContext ?? g.webkitAudioContext
  if (typeof Ctor !== 'function') return null
  try {
    return new Ctor()
  } catch {
    return null
  }
}

function systemSoundTones(soundId: number, kind?: string): ToneStep[] {
  const k = kind ?? ''
  if (soundId === 1104 || k === 'keyboardClick') {
    return [{ freq: 1220, endFreq: 760, delay: 0, duration: 0.018, gain: 0.14, wave: 'triangle' }]
  }
  if (soundId === 1105 || k === 'keyboardDelete') {
    return [{ freq: 940, endFreq: 560, delay: 0, duration: 0.02, gain: 0.14, wave: 'triangle' }]
  }
  if (soundId === 1106 || k === 'keyboardModifier') {
    return [{ freq: 1060, endFreq: 680, delay: 0, duration: 0.018, gain: 0.12, wave: 'triangle' }]
  }
  if (soundId === 1306 || k === 'lock') {
    return [
      { freq: 1650, endFreq: 1100, delay: 0, duration: 0.014, gain: 0.16, wave: 'sine' },
      { freq: 920, endFreq: 640, delay: 0.016, duration: 0.018, gain: 0.14, wave: 'triangle' },
    ]
  }
  if (soundId === 1007 || k === 'triTone') {
    return [
      { freq: 1046.5, delay: 0.0, duration: 0.085, gain: 0.18, wave: 'sine' },
      { freq: 1318.5, delay: 0.09, duration: 0.085, gain: 0.18, wave: 'sine' },
      { freq: 1568.0, delay: 0.18, duration: 0.14, gain: 0.18, wave: 'sine' },
    ]
  }
  if (soundId === 1008 || k === 'chime' || soundId === 1009 || k === 'glass') {
    return [
      { freq: 880, delay: 0, duration: 0.09, gain: 0.16, wave: 'sine' },
      { freq: 1318.5, delay: 0.085, duration: 0.16, gain: 0.15, wave: 'sine' },
    ]
  }
  if (soundId === 1108 || k === 'photoShutter') {
    return [
      { freq: 1800, endFreq: 700, delay: 0, duration: 0.016, gain: 0.18, wave: 'sawtooth' },
      { freq: 1100, endFreq: 420, delay: 0.032, duration: 0.022, gain: 0.14, wave: 'triangle' },
    ]
  }
  if (soundId >= 1000 && soundId <= 1004) {
    return [
      { freq: 784, delay: 0, duration: 0.075, gain: 0.15, wave: 'sine' },
      { freq: 1046.5, delay: 0.08, duration: 0.12, gain: 0.15, wave: 'sine' },
    ]
  }
  return [{ freq: 880, endFreq: 660, delay: 0, duration: 0.035, gain: 0.12, wave: 'sine' }]
}

function hapticPatternForCommand(cmd: HapticAudioCommand): number | number[] {
  switch (cmd.style) {
    case 'peek':
    case 'light':
      return 10
    case 'pop':
    case 'medium':
      return 20
    case 'heavy':
      return 30
    case 'nope':
    case 'error':
      return [15, 35, 15, 35, 20]
    case 'vibrate':
      return 200
    case 'pattern': {
      if (cmd.events && cmd.events.length > 0) {
        const ms = Math.round(clamp((cmd.duration ?? 0.02) * 1000, 10, 250))
        return ms
      }
      return 18
    }
    default:
      return 15
  }
}

export class IOSAudioHost {
  private readonly options: IOSAudioHostOptions
  private readonly maxCacheEntries: number
  private ctx: AudioContext | null = null
  private masterGain: GainNode | null = null
  private mixerVolume = 1.0
  private _muted: boolean
  private _disposed = false
  private readonly bufferCache = new Map<string, AudioBuffer>()
  private readonly pendingDecodes = new Map<string, Promise<AudioBuffer | null>>()
  private readonly players = new Map<number, ActivePlayer>()

  constructor(options: IOSAudioHostOptions = {}) {
    this.options = options
    this._muted = Boolean(options.muted)
    this.maxCacheEntries = Math.max(1, options.maxCacheEntries ?? DEFAULT_MAX_CACHE)
  }

  get muted(): boolean {
    return this._muted
  }

  set muted(value: boolean) {
    this.setMuted(value)
  }

  get isUnlocked(): boolean {
    return this.ctx !== null && this.ctx.state === 'running'
  }

  get isDisposed(): boolean {
    return this._disposed
  }

  get cachedBufferCount(): number {
    return this.bufferCache.size
  }

  get activePlayerCount(): number {
    return this.players.size
  }

  setMuted(muted: boolean): void {
    this._muted = Boolean(muted)
    this.syncMasterGain()
  }

  toggleMuted(): boolean {
    this.setMuted(!this._muted)
    return this._muted
  }

  async unlock(): Promise<boolean> {
    if (this._disposed) return false
    const ctx = this.ensureContext()
    if (!ctx) return false
    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      try {
        await ctx.resume()
      } catch {
        return false
      }
    }
    return true
  }

  async handle(cmd: AudioCommand): Promise<void> {
    if (this._disposed) return
    switch (cmd.type) {
      case 'prepare': {
        const ctx = this.ensureContext()
        if (!ctx) return
        await this.decodeCached(ctx, cmd.data, cmd.cacheKey ?? cmd.url)
        return
      }
      case 'play': {
        await this.handlePlay(cmd)
        return
      }
      case 'pause': {
        this.handlePause(cmd.playerId)
        return
      }
      case 'stop': {
        this.handleStop(cmd.playerId)
        return
      }
      case 'volume': {
        const player = this.players.get(cmd.playerId)
        if (!player) return
        player.volume = clamp(cmd.volume, 0, 1)
        const now = this.ctx?.currentTime ?? 0
        if (cmd.fadeDuration && cmd.fadeDuration > 0 && typeof player.gain.gain.linearRampToValueAtTime === 'function') {
          if (typeof player.gain.gain.setValueAtTime === 'function') {
            player.gain.gain.setValueAtTime(player.gain.gain.value, now)
          }
          player.gain.gain.linearRampToValueAtTime(player.volume, now + cmd.fadeDuration)
        } else {
          player.gain.gain.value = player.volume
        }
        return
      }
      case 'pan': {
        const player = this.players.get(cmd.playerId)
        if (!player) return
        player.pan = clamp(cmd.pan, -1, 1)
        if (player.panner) player.panner.pan.value = player.pan
        return
      }
      case 'rate': {
        const player = this.players.get(cmd.playerId)
        if (!player) return
        player.rate = clamp(cmd.rate, 0.5, 2.0)
        if (player.source) player.source.playbackRate.value = player.rate
        return
      }
      case 'mixerVolume': {
        this.mixerVolume = clamp(cmd.volume, 0, 1)
        this.syncMasterGain()
        return
      }
      case 'systemSound': {
        await this.handleSystemSound(cmd)
        return
      }
      case 'haptic': {
        this.handleHaptic(cmd)
        return
      }
      case 'speech': {
        this.handleSpeech(cmd)
        return
      }
      case 'engineStop': {
        for (const id of [...this.players.keys()]) this.handleStop(id)
        return
      }
      case 'engineStart':
      case 'enginePause':
      case 'hapticStop':
        return
    }
  }

  async dispose(): Promise<void> {
    if (this._disposed) return
    this._disposed = true
    for (const id of [...this.players.keys()]) {
      this.handleStop(id)
    }
    this.players.clear()
    this.bufferCache.clear()
    this.pendingDecodes.clear()
    try {
      this.masterGain?.disconnect()
    } catch {
      // ignore disconnect errors during teardown
    }
    const ctx = this.ctx
    this.ctx = null
    this.masterGain = null
    if (ctx && typeof ctx.close === 'function') {
      try {
        await ctx.close()
      } catch {
        // ignore close errors during teardown
      }
    }
  }

  private ensureContext(): AudioContext | null {
    if (this._disposed) return null
    if (this.ctx) return this.ctx
    const ctx = this.options.createAudioContext
      ? this.options.createAudioContext()
      : resolveDefaultAudioContext()
    if (!ctx) return null
    this.ctx = ctx
    const masterGain = ctx.createGain()
    masterGain.gain.value = this._muted ? 0 : this.mixerVolume
    masterGain.connect(ctx.destination)
    this.masterGain = masterGain
    return ctx
  }

  private syncMasterGain(): void {
    if (!this.masterGain) return
    const target = this._muted ? 0 : this.mixerVolume
    if (this.ctx && typeof this.masterGain.gain.setValueAtTime === 'function') {
      this.masterGain.gain.setValueAtTime(target, this.ctx.currentTime)
    }
    this.masterGain.gain.value = target
  }

  private async decodeCached(
    ctx: AudioContext,
    data: Uint8Array | string | undefined,
    preferredKey?: string,
  ): Promise<AudioBuffer | null> {
    const bytes = toAudioBytes(data)
    if (!bytes) return null
    const key = preferredKey || fingerprintBytes(bytes)
    const cached = this.bufferCache.get(key)
    if (cached) {
      // Refresh LRU ordering
      this.bufferCache.delete(key)
      this.bufferCache.set(key, cached)
      return cached
    }
    const inflight = this.pendingDecodes.get(key)
    if (inflight) return inflight

    const job = (async () => {
      try {
        const copy = bytes.slice()
        const decoded = await ctx.decodeAudioData(copy.buffer)
        if (!this._disposed && decoded) {
          if (this.bufferCache.size >= this.maxCacheEntries) {
            const oldest = this.bufferCache.keys().next().value
            if (oldest !== undefined) this.bufferCache.delete(oldest)
          }
          this.bufferCache.set(key, decoded)
        }
        return decoded ?? null
      } catch {
        return null
      } finally {
        this.pendingDecodes.delete(key)
      }
    })()

    this.pendingDecodes.set(key, job)
    return job
  }

  private async handlePlay(cmd: Extract<AudioCommand, { type: 'play' }>): Promise<void> {
    const ctx = this.ensureContext()
    if (!ctx || !this.masterGain) return

    const existing = this.players.get(cmd.playerId)
    const resumeOffset = existing?.paused && cmd.offset === undefined ? existing.pausedOffset : Math.max(0, cmd.offset ?? 0)
    if (existing) this.teardownPlayerNodes(existing)

    const buffer =
      (await this.decodeCached(ctx, cmd.data, cmd.cacheKey ?? cmd.url)) ??
      existing?.buffer ??
      null
    if (!buffer || this._disposed || !this.masterGain) return

    const volume = clamp(cmd.volume ?? existing?.volume ?? 1, 0, 1)
    const pan = clamp(cmd.pan ?? existing?.pan ?? 0, -1, 1)
    const rate = clamp(cmd.rate ?? existing?.rate ?? 1, 0.5, 2.0)
    const loops = typeof cmd.loops === 'number' ? Math.trunc(cmd.loops) : 0

    const gain = ctx.createGain()
    gain.gain.value = volume
    gain.connect(this.masterGain)

    let panner: StereoPannerNode | null = null
    if (typeof ctx.createStereoPanner === 'function') {
      panner = ctx.createStereoPanner()
      panner.pan.value = pan
      panner.connect(gain)
    }

    const player: ActivePlayer = {
      playerId: cmd.playerId,
      buffer,
      source: null,
      panner,
      gain,
      volume,
      pan,
      rate,
      loops,
      remainingLoops: loops > 0 ? loops : 0,
      startedAt: ctx.currentTime,
      pausedOffset: resumeOffset,
      paused: false,
      stopped: false,
    }
    this.players.set(cmd.playerId, player)

    const when = typeof cmd.atTime === 'number' && cmd.atTime > ctx.currentTime ? cmd.atTime : 0
    this.startPlayerSource(ctx, player, when, resumeOffset)
  }

  private startPlayerSource(
    ctx: AudioContext,
    player: ActivePlayer,
    when: number,
    offset: number,
  ): void {
    const source = ctx.createBufferSource()
    source.buffer = player.buffer
    source.playbackRate.value = player.rate
    source.loop = player.loops < 0

    if (player.panner) {
      source.connect(player.panner)
    } else {
      source.connect(player.gain)
    }

    player.source = source
    player.startedAt = ctx.currentTime

    source.onended = () => {
      if (player.source !== source || player.stopped || player.paused || this._disposed) return
      if (player.loops > 0 && player.remainingLoops > 0) {
        player.remainingLoops -= 1
        this.startPlayerSource(ctx, player, 0, 0)
        return
      }
      if (player.loops >= 0) {
        this.teardownPlayerNodes(player)
        this.players.delete(player.playerId)
        this.options.onEnded?.(player.playerId, true)
      }
    }

    const safeOffset = player.buffer.duration > 0
      ? clamp(offset, 0, Math.max(0, player.buffer.duration - 0.001))
      : Math.max(0, offset)
    source.start(when, safeOffset)
  }

  private handlePause(playerId: number): void {
    const player = this.players.get(playerId)
    if (!player || player.paused) return
    const elapsed = this.ctx ? Math.max(0, this.ctx.currentTime - player.startedAt) * player.rate : 0
    const nextOffset = player.pausedOffset + elapsed
    player.pausedOffset = player.buffer.duration > 0 ? nextOffset % player.buffer.duration : nextOffset
    player.paused = true
    if (player.source) {
      const src = player.source
      player.source = null
      src.onended = null
      try { src.stop() } catch { /* ignore already stopped */ }
      try { src.disconnect() } catch { /* ignore */ }
    }
  }

  private handleStop(playerId: number): void {
    const player = this.players.get(playerId)
    if (!player) return
    player.stopped = true
    this.teardownPlayerNodes(player)
    this.players.delete(playerId)
  }

  private teardownPlayerNodes(player: ActivePlayer): void {
    if (player.source) {
      const src = player.source
      player.source = null
      src.onended = null
      try { src.stop() } catch { /* ignore */ }
      try { src.disconnect() } catch { /* ignore */ }
    }
    if (player.panner) {
      try { player.panner.disconnect() } catch { /* ignore */ }
    }
    try { player.gain.disconnect() } catch { /* ignore */ }
  }

  private async handleSystemSound(cmd: Extract<AudioCommand, { type: 'systemSound' }>): Promise<void> {
    if (cmd.soundId === 4095 || cmd.soundId === 1519 || cmd.soundId === 1520 || cmd.soundId === 1521) {
      const styleMap: Record<number, string> = { 1519: 'peek', 1520: 'pop', 1521: 'nope', 4095: 'vibrate' }
      this.handleHaptic({ type: 'haptic', style: styleMap[cmd.soundId] ?? 'vibrate', soundId: cmd.soundId })
      return
    }
    const ctx = this.ensureContext()
    if (!ctx || !this.masterGain) return

    if (cmd.data) {
      const buffer = await this.decodeCached(ctx, cmd.data, cmd.url ?? `sys:${cmd.soundId}`)
      if (buffer && !this._disposed && this.masterGain) {
        const src = ctx.createBufferSource()
        src.buffer = buffer
        src.connect(this.masterGain)
        src.start(0)
        return
      }
    }

    const tones = systemSoundTones(cmd.soundId, cmd.kind)
    const now = ctx.currentTime
    for (const step of tones) {
      const osc = ctx.createOscillator()
      const env = ctx.createGain()
      osc.type = step.wave
      const start = now + step.delay
      const end = start + step.duration
      if (typeof osc.frequency.setValueAtTime === 'function') {
        osc.frequency.setValueAtTime(step.freq, start)
      } else {
        osc.frequency.value = step.freq
      }
      if (step.endFreq !== undefined && typeof osc.frequency.exponentialRampToValueAtTime === 'function') {
        osc.frequency.exponentialRampToValueAtTime(Math.max(20, step.endFreq), end)
      }
      if (typeof env.gain.setValueAtTime === 'function') {
        env.gain.setValueAtTime(0.0001, start)
      }
      if (typeof env.gain.linearRampToValueAtTime === 'function') {
        env.gain.linearRampToValueAtTime(step.gain, start + Math.min(0.004, step.duration * 0.25))
      } else {
        env.gain.value = step.gain
      }
      if (typeof env.gain.exponentialRampToValueAtTime === 'function') {
        env.gain.exponentialRampToValueAtTime(0.0001, end)
      }
      osc.connect(env)
      env.connect(this.masterGain)
      osc.onended = () => {
        try { osc.disconnect() } catch { /* ignore */ }
        try { env.disconnect() } catch { /* ignore */ }
      }
      osc.start(start)
      osc.stop(end + 0.002)
    }
  }

  private handleHaptic(cmd: HapticAudioCommand): void {
    this.options.onHaptic?.(cmd)
    const pattern = hapticPatternForCommand(cmd)
    try {
      if (this.options.vibrate) {
        this.options.vibrate(pattern)
      } else if (typeof globalThis.navigator?.vibrate === 'function') {
        globalThis.navigator.vibrate(pattern)
      }
    } catch {
      // Vibration API is best-effort and may be blocked or absent
    }
  }

  private handleSpeech(cmd: Extract<AudioCommand, { type: 'speech' }>): void {
    const synth = (globalThis as unknown as { speechSynthesis?: SpeechSynthesis }).speechSynthesis
    if (!synth) return
    try {
      if (cmd.action === 'stop') {
        synth.cancel()
      } else if (cmd.action === 'pause') {
        synth.pause()
      } else if (cmd.action === 'continue') {
        synth.resume()
      } else if (cmd.action === 'speak' && typeof globalThis.SpeechSynthesisUtterance === 'function') {
        const utt = new globalThis.SpeechSynthesisUtterance(cmd.text ?? '')
        utt.rate = clamp((cmd.rate ?? 0.5) * 2, 0.1, 2.0)
        utt.pitch = clamp(cmd.pitch ?? 1.0, 0.5, 2.0)
        utt.volume = this._muted ? 0 : clamp(cmd.volume ?? 1.0, 0, 1)
        synth.speak(utt)
      }
    } catch {
      // SpeechSynthesis is optional in headless/sandboxed environments
    }
  }
}
